import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS} from "../errors.ts"
import type {
  IntegrationsDiagnosticError,
  IntegrationsQuotaReport,
  IntegrationsStatusOptions,
  IntegrationsStatusReport,
  IntegrationsContext,
} from "../types.ts"

function remediationFor(code: string, status?: string): string {
  switch (code) {
    case INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code:
    case INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code:
    case INTEGRATIONS_ERRORS.CREDENTIAL_EXPIRED.code:
      return "Reconnectez le fournisseur via integrations.connect (action: authorize)."
    case INTEGRATIONS_ERRORS.RATE_LIMITED.code:
      return "Attendez la fin de la fenêtre puis reprenez la synchronisation."
    case INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.code:
      return "Réactivez le connecteur puis reprenez les synchronisations en pause."
    case INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE.code:
    case INTEGRATIONS_ERRORS.SCHEMA_DRIFT.code:
      return "Vérifiez le schéma fournisseur et régénérez le client typé."
    case INTEGRATIONS_ERRORS.CIRCUIT_OPEN.code:
      return "Attendez la fin de la fenêtre du circuit breaker ou sondez avec integrations.retry.process."
    default:
      if (status === "reconnect_required") return "Reconnectez le fournisseur via integrations.connect."
      if (status === "paused") return "Reprenez la synchronisation via integrations.sync (action: resume)."
      if (status === "failed") return "Rejouez la synchronisation via integrations.sync (action: replay)."
      return "Consultez raiton integrations doctor pour plus de détails."
  }
}

export class StatusService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  async report(options: IntegrationsStatusOptions = {}, ctx: IntegrationsContext = {}): Promise<IntegrationsStatusReport> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const [allConnections, allConnectors, allJobs, allCredentials, allMappings] = [
      await this.kernel.adapter.connections.findMany(),
      await this.kernel.adapter.integrations.findMany(),
      await this.kernel.adapter.syncJobs.findMany(),
      await this.kernel.adapter.credentials.findMany(),
      await this.kernel.adapter.mappings.findMany(),
    ]
    let connections = allConnections.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    if (options.connectionId) connections = connections.filter(record => record.id === options.connectionId)
    if (options.connectorId) connections = connections.filter(record => record.connectorId === options.connectorId)
    const connectors = allConnectors.filter(record => (record.tenantId ?? null) === tenantId)
    const jobs = allJobs.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    const credentials = allCredentials.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    void allMappings

    const now = this.kernel.now()
    const horizon = now + 24 * 60 * 60 * 1000
    const errors: IntegrationsDiagnosticError[] = []
    for (const connection of connections) {
      if (connection.status === "error" || connection.status === "reconnect_required") {
        const last = connection.lastError
        const code = last?.code ?? INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code
        errors.push({
          cause: last?.cause ?? connection.status,
          code,
          message: last?.message ?? "La connexion nécessite une intervention.",
          connectorId: connection.connectorId,
          connectionId: connection.id,
          scope: last?.scope ?? connection.scopes.join(" "),
          remediation: last?.remediation ?? remediationFor(code, connection.status),
          at: last?.at,
        })
      }
    }
    for (const connector of connectors) {
      if (!connector.compatible) {
        errors.push({
          cause: "schema_drift",
          code: INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE.code,
          message: `Le connecteur ${connector.connectorId} est incompatible avec le schéma fournisseur.`,
          connectorId: connector.connectorId,
          scope: connector.scopes.join(" "),
          remediation: remediationFor(INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE.code),
        })
      }
    }
    for (const job of jobs) {
      if (job.status === "failed" || job.status === "paused") {
        const code = job.error?.code ?? INTEGRATIONS_ERRORS.SYNC_FAILED.code
        errors.push({
          cause: job.error?.cause ?? job.pauseReason ?? job.status,
          code,
          message: job.error?.message ?? "Synchronisation interrompue.",
          connectorId: job.connectorId,
          connectionId: job.connectionId,
          scope: job.error?.scope ?? "sync",
          remediation: remediationFor(code, job.status),
          at: job.error?.at ?? (job.failedAt ?? job.pausedAt ?? undefined),
        })
      }
    }
    for (const credential of credentials) {
      if (credential.expiresAt && Date.parse(credential.expiresAt) <= now && credential.status === "active") {
        errors.push({
          cause: "token_expired",
          code: INTEGRATIONS_ERRORS.CREDENTIAL_EXPIRED.code,
          message: "Un credential actif est expiré.",
          connectorId: credential.connectorId,
          connectionId: credential.connectionId,
          scope: credential.scopes.join(" "),
          remediation: remediationFor(INTEGRATIONS_ERRORS.CREDENTIAL_EXPIRED.code),
          at: credential.expiresAt,
        })
      }
    }

    const connectionUsed = connections.length
    const jobUsed = jobs.length
    const credentialUsed = credentials.length
    const quotasConfig = this.kernel.config.quotas
    const connectionLimit = this.kernel.config.multiTenant && quotasConfig.maxConnectionsPerTenant !== null
      ? quotasConfig.maxConnectionsPerTenant
      : quotasConfig.maxConnections
    const jobLimit = this.kernel.config.multiTenant && quotasConfig.maxSyncJobsPerTenant !== null
      ? quotasConfig.maxSyncJobsPerTenant
      : quotasConfig.maxSyncJobs
    const credentialLimit = this.kernel.config.multiTenant && quotasConfig.maxCredentialsPerTenant !== null
      ? quotasConfig.maxCredentialsPerTenant
      : quotasConfig.maxCredentials
    const quotaReport = (dimension: string, used: number, limit: number | null): IntegrationsQuotaReport => ({
      dimension,
      limit,
      used,
      remaining: limit === null ? null : Math.max(0, limit - used),
      exceeded: limit !== null && used >= limit,
    })
    const quotas = [
      quotaReport("connections", connectionUsed, connectionLimit),
      quotaReport("syncJobs", jobUsed, jobLimit),
      quotaReport("credentials", credentialUsed, credentialLimit),
    ]

    const activeConnections = connections.filter(connection => connection.status === "active").length
    const reconnectRequired = connections.filter(connection => connection.status === "reconnect_required").length
    const expired = credentials.filter(credential =>
      credential.status === "expired" || Boolean(credential.expiresAt && Date.parse(credential.expiresAt) <= now),
    ).length
    const activeCredentials = credentials.filter(credential => credential.status === "active").length
    const expiring = credentials
      .filter(credential =>
        credential.status === "active"
        && credential.expiresAt
        && Date.parse(credential.expiresAt) > now
        && Date.parse(credential.expiresAt) <= horizon,
      )
      .map(credential => ({
        credentialId: credential.id,
        connectionId: credential.connectionId,
        expiresAt: credential.expiresAt!,
      }))

    const compatible = connectors.filter(connector => connector.compatible).map(connector => connector.connectorId)
    const incompatible = connectors.filter(connector => !connector.compatible).map(connector => connector.connectorId)
    const status: IntegrationsStatusReport["status"] = errors.length
      ? (incompatible.length || reconnectRequired > 0 || jobs.some(job => job.status === "failed") ? "unhealthy" : "degraded")
      : "healthy"

    return {
      status,
      capabilities: [...this.kernel.config.capabilities],
      connections: connections.map(connection => this.kernel.connectors.connectionView(connection)),
      connectors: connectors.map(connector => ({
        connectorId: connector.connectorId,
        provider: connector.provider,
        enabled: connector.enabled,
        compatible: connector.compatible,
        status: connector.status,
        environments: [...connector.environments],
      })),
      errors,
      quotas,
      syncs: {
        total: jobs.length,
        running: jobs.filter(job => job.status === "running").length,
        paused: jobs.filter(job => job.status === "paused").length,
        failed: jobs.filter(job => job.status === "failed").length,
        completed: jobs.filter(job => job.status === "completed").length,
        recent: jobs
          .slice()
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
          .slice(0, 10),
      },
      tokens: {
        active: activeCredentials,
        expired,
        expiringSoon: expiring.length,
        reconnectRequired,
        expiring,
      },
      compatibility: {compatible, incompatible},
    }
  }

  async diagnostics(options: IntegrationsStatusOptions = {}, ctx: IntegrationsContext = {}): Promise<IntegrationsStatusReport> {
    return this.report(options, ctx)
  }

  async connections(ctx: IntegrationsContext = {}) {
    const connections = await this.kernel.connectors.listConnectionsInternal({}, ctx)
    return connections.map(connection => this.kernel.connectors.connectionView(connection))
  }
}
