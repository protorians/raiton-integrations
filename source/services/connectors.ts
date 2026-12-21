import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"
import {sanitizeSecrets} from "../events.ts"
import {
  validateSchemaDefinition,
  isPlainObject,
  sha256Hex,
} from "./shared.ts"
import type {
  AuthType,
  Connection,
  ConnectionView,
  ConnectorAuthConfig,
  ConnectorAuthInput,
  ConnectorDefinitionInput,
  ConnectorOperation,
  ConnectionStatus,
  Integration,
  IntegrationsContext,
  MappingDefinition,
  RateLimitPolicy,
} from "../types.ts"

const AUTH_TYPES: AuthType[] = ["oauth2", "oidc", "apiKey"]
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field, hint: "Une liste de chaînes non vides est attendue."})
  }
  return [...new Set(value.map(item => String(item).trim()))]
}

export class ConnectorsService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("connectors")
  }

  publicIntegration(integration: Integration): Omit<Integration, "auth"> & {auth: Omit<ConnectorAuthConfig, "clientSecretEncrypted">} {
    const {clientSecretEncrypted: _secret, ...auth} = integration.auth
    return {...integration, auth}
  }

  async declare(input: ConnectorDefinitionInput, ctx: IntegrationsContext = {}): Promise<Omit<Integration, "auth"> & {auth: Omit<ConnectorAuthConfig, "clientSecretEncrypted">}> {
    this.assert()
    if (!isPlainObject(input)) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {hint: "Une déclaration de connecteur objet est requise."})
    }
    const name = typeof input.name === "string" ? input.name.trim() : ""
    if (!name) throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "name"})
    const connectorId = typeof (input.connectorId ?? input.id) === "string" && String(input.connectorId ?? input.id).trim()
      ? String(input.connectorId ?? input.id).trim()
      : slug(name)
    if (!connectorId) throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "id"})
    const tenantId = this.kernel.tenantOf(ctx)
    const existing = (await this.kernel.adapter.integrations.findMany({connectorId}))
      .find(record => (record.tenantId ?? null) === tenantId)
    if (existing) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_CONFLICT, {
        connectorId,
        hint: "Choisissez un identifiant de connecteur unique.",
      })
    }

    const authInput: ConnectorAuthInput = isPlainObject(input.auth) ? input.auth : {}
    const authType = (input.authType ?? authInput.type ?? "apiKey") as AuthType
    if (!AUTH_TYPES.includes(authType)) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
        field: "authType",
        value: authType,
        allowed: AUTH_TYPES,
      })
    }
    for (const key of ["authorizationUrl", "tokenUrl", "revokeUrl", "userinfoUrl", "issuer", "audience", "clientId", "clientSecretEnv", "headerName", "baseUrl"] as const) {
      if (authInput[key] !== undefined && typeof authInput[key] !== "string") {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: `auth.${key}`})
      }
    }
    let clientSecretEncrypted: string | undefined
    if (typeof authInput.clientSecret === "string" && authInput.clientSecret.length) {
      clientSecretEncrypted = JSON.stringify(
        this.kernel.cipher.encrypt({clientSecret: authInput.clientSecret}, `connector:${connectorId}`),
      )
    }
    const scopes = stringList([...(input.scopes ?? []), ...(authInput.scopes ?? [])], "scopes")
    const environments = input.environments === undefined
      ? [...this.kernel.config.environments]
      : stringList(input.environments, "environments")
    if (!environments.length) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "environments"})
    }

    const schemasInput = isPlainObject(input.schemas) ? input.schemas : {}
    const rawInputSchema = (schemasInput as any).type ? {type: "object"} : ((schemasInput as any).input ?? {type: "object"})
    const rawOutputSchema = (schemasInput as any).type ? schemasInput : ((schemasInput as any).output ?? {type: "object"})
    const schemas = {
      input: validateSchemaDefinition(rawInputSchema, "schemas.input"),
      output: validateSchemaDefinition(rawOutputSchema, "schemas.output"),
    }

    const operations: ConnectorOperation[] = []
    if (input.operations !== undefined) {
      if (!Array.isArray(input.operations)) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "operations"})
      }
      const names = new Set<string>()
      for (const raw of input.operations) {
        if (!isPlainObject(raw) || typeof raw.name !== "string" || !raw.name.trim()) {
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "operations.name"})
        }
        if (names.has(raw.name)) {
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
            field: "operations",
            message: `Opération dupliquée: ${raw.name}`,
          })
        }
        names.add(raw.name)
        const method = String(raw.method ?? "GET").toUpperCase()
        if (!(METHODS as readonly string[]).includes(method)) {
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: `operations.${raw.name}.method`})
        }
        const path = typeof (raw.path ?? raw.url) === "string" ? String(raw.path ?? raw.url) : `/${raw.name}`
        const inputSchema = validateSchemaDefinition(raw.inputSchema ?? raw.input ?? {type: "object"}, `operations.${raw.name}.input`)
        const outputSchema = validateSchemaDefinition(raw.outputSchema ?? raw.output ?? {type: "object"}, `operations.${raw.name}.output`)
        operations.push({
          name: raw.name,
          method: method as ConnectorOperation["method"],
          path,
          description: typeof raw.description === "string" ? raw.description : undefined,
          inputSchema,
          outputSchema,
          scopes: stringList(raw.scopes, `operations.${raw.name}.scopes`),
          idempotent: raw.idempotent ?? (method === "GET" || method === "DELETE"),
        })
      }
    }

    const rateInput = {...(input.rateLimit ?? {}), ...(input.rateLimits ?? {})}
    const rateLimit: RateLimitPolicy = {
      limit: Number(rateInput.limit ?? this.kernel.config.rateLimit.defaultLimit),
      windowSeconds: Number(rateInput.windowSeconds ?? this.kernel.config.rateLimit.defaultWindowSeconds),
      burst: rateInput.burst === undefined ? undefined : Number(rateInput.burst),
      backoffMs: Number(rateInput.backoffMs ?? this.kernel.config.rateLimit.defaultBackoffMs),
      backoffMultiplier: Number(rateInput.backoffMultiplier ?? 2),
      maxBackoffMs: Number(rateInput.maxBackoffMs ?? this.kernel.config.rateLimit.maxBackoffMs),
      maxQueue: Number(rateInput.maxQueue ?? this.kernel.config.rateLimit.maxQueue),
      respectHeaders: rateInput.respectHeaders ?? true,
    }
    if (!Number.isFinite(rateLimit.limit) || rateLimit.limit <= 0
      || !Number.isFinite(rateLimit.windowSeconds) || rateLimit.windowSeconds <= 0
      || !Number.isFinite(rateLimit.maxQueue) || rateLimit.maxQueue <= 0) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "rateLimit"})
    }

    const webhookEvents = stringList(input.webhookEvents, "webhookEvents")
    const mappings: MappingDefinition[] = []
    if (input.mappings !== undefined) {
      if (!Array.isArray(input.mappings)) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "mappings"})
      }
      for (const mapping of input.mappings) {
        if (!isPlainObject(mapping) || typeof mapping.source !== "string" || typeof mapping.target !== "string"
          || !mapping.source.trim() || !mapping.target.trim()) {
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "mappings"})
        }
        mappings.push({
          source: mapping.source,
          target: mapping.target,
          transform: typeof mapping.transform === "string" ? mapping.transform : undefined,
          required: mapping.required === true,
        })
      }
    }
    if (input.metadata !== undefined && !isPlainObject(input.metadata)) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {field: "metadata"})
    }

    const now = this.kernel.iso()
    const integration = await this.kernel.adapter.integrations.create({
      connectorId,
      name,
      provider: typeof input.provider === "string" && input.provider.trim() ? input.provider.trim() : connectorId,
      version: typeof input.version === "string" ? input.version : "1.0.0",
      capabilities: stringList(input.capabilities, "capabilities"),
      authType,
      auth: {
        type: authType,
        authorizationUrl: authInput.authorizationUrl,
        tokenUrl: authInput.tokenUrl,
        revokeUrl: authInput.revokeUrl,
        userinfoUrl: authInput.userinfoUrl,
        issuer: authInput.issuer,
        audience: authInput.audience,
        clientId: authInput.clientId,
        clientSecretEnv: authInput.clientSecretEnv,
        clientSecretEncrypted,
        scopes,
        headerName: authInput.headerName,
        baseUrl: authInput.baseUrl,
      },
      schemas,
      operations,
      scopes,
      environments,
      rateLimit,
      webhookEvents,
      mappings,
      status: "active",
      enabled: true,
      compatible: true,
      registeredAt: now,
      metadata: input.metadata ? sanitizeSecrets(input.metadata) as Record<string, unknown> : undefined,
      tenantId,
      organizationId: null,
    })
    for (const mapping of mappings) {
      await this.kernel.adapter.mappings.create({
        connectorId,
        kind: "field",
        source: mapping.source,
        target: mapping.target,
        sourceField: mapping.source,
        targetField: mapping.target,
        transform: mapping.transform ?? null,
        tenantId: integration.tenantId ?? null,
        organizationId: null,
      })
    }
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectorRegistered, {
      eventId: this.kernel.newId(),
      connectorId,
      provider: integration.provider,
      authType,
    }, ctx)
    await this.kernel.recordAudit("connector", connectorId, "connector.register", "allowed", ctx, {
      provider: integration.provider,
      authType,
      environments,
    })
    return this.publicIntegration(integration)
  }

  /** Return the raw record (including encrypted client secret) for internal services. */
  async requireConnector(connectorId: string, ctx: IntegrationsContext = {}): Promise<Integration> {
    const tenantId = this.kernel.tenantOf(ctx)
    const records = await this.kernel.adapter.integrations.findMany({connectorId})
    const found = records.find(record => (record.tenantId ?? null) === tenantId)
    if (!found) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_NOT_FOUND, {connectorId})
    }
    return found
  }

  async get(connectorId: string, ctx: IntegrationsContext = {}) {
    this.assert()
    return this.publicIntegration(await this.requireConnector(connectorId, ctx))
  }

  async list(filter: {enabled?: boolean; provider?: string; environment?: string; status?: string} = {}, ctx: IntegrationsContext = {}) {
    this.assert()
    const tenantId = this.kernel.tenantOf(ctx)
    let records = await this.kernel.adapter.integrations.findMany()
    records = records.filter(record => (record.tenantId ?? null) === tenantId)
    if (filter.enabled !== undefined) records = records.filter(record => record.enabled === filter.enabled)
    if (filter.provider) records = records.filter(record => record.provider === filter.provider)
    if (filter.status) records = records.filter(record => record.status === filter.status)
    if (filter.environment) records = records.filter(record => record.environments.includes(String(filter.environment)))
    return records.map(record => this.publicIntegration(record))
  }

  async enable(connectorId: string, ctx: IntegrationsContext = {}) {
    this.assert()
    const record = await this.requireConnector(connectorId, ctx)
    const updated = await this.kernel.adapter.integrations.update(record.id, {
      status: "active",
      enabled: true,
      disabledReason: null,
      disabledAt: null,
    })
    await this.kernel.recordAudit("connector", connectorId, "connector.enable", "allowed", ctx)
    return this.publicIntegration(updated!)
  }

  async disable(connectorId: string, reason = "disabled", ctx: IntegrationsContext = {}) {
    this.assert()
    const record = await this.requireConnector(connectorId, ctx)
    const now = this.kernel.iso()
    const updated = await this.kernel.adapter.integrations.update(record.id, {
      status: "disabled",
      enabled: false,
      disabledReason: reason,
      disabledAt: now,
    })
    const jobs = await this.kernel.adapter.syncJobs.findMany({connectorId})
    for (const job of jobs) {
      if (job.tenantId !== (record.tenantId ?? null)) continue
      if (job.status !== "running" && job.status !== "paused" && job.status !== "pending") continue
      const error = {
        code: INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.code,
        message: INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.message,
        cause: "connector_disabled",
        connectorId,
        connectionId: job.connectionId,
        remediation: "Réactivez le connecteur puis reprenez la synchronisation.",
        retryable: true,
        at: now,
      }
      await this.kernel.adapter.syncJobs.update(job.id, {
        status: "paused",
        pauseReason: "CONNECTOR_DISABLED",
        pausedAt: now,
        error,
        history: [...job.history, {
          at: now,
          page: job.page,
          status: "paused",
          processed: 0,
          created: 0,
          updated: 0,
          skipped: 0,
          cursor: job.cursor,
          errorCode: error.code,
          message: "Connecteur désactivé",
        }],
      })
    }
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectorDisabled, {
      eventId: this.kernel.newId(),
      connectorId,
      reason,
    }, ctx)
    await this.kernel.recordAudit("connector", connectorId, "connector.disable", "allowed", ctx, {reason})
    return this.publicIntegration(updated!)
  }

  async resolveClientSecret(integration: Integration): Promise<string | undefined> {
    if (integration.auth.clientSecretEnv) {
      const value = process.env[integration.auth.clientSecretEnv]
      if (value) return value
    }
    if (integration.auth.clientSecretEncrypted) {
      try {
        const encrypted = JSON.parse(integration.auth.clientSecretEncrypted)
        const payload = this.kernel.cipher.decrypt<{clientSecret?: string}>(encrypted)
        return payload?.clientSecret
      } catch {
        return undefined
      }
    }
    return undefined
  }

  /** Internal connection creation used by the OAuth service and tests. */
  async createConnectionInternal(
    input: {
      connectorId: string
      status?: ConnectionStatus
      scopes?: string[]
      grantedScopes?: string[]
      environment?: string
      ownerId?: string | null
      metadata?: Record<string, unknown>
    },
    ctx: IntegrationsContext = {},
  ): Promise<Connection> {
    const connector = await this.requireConnector(input.connectorId, ctx)
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const used = await this.kernel.adapter.connections.count()
    this.kernel.assertQuota("connections", used, this.kernel.config.quotas.maxConnections, ctx)
    if (this.kernel.config.multiTenant && this.kernel.config.quotas.maxConnectionsPerTenant !== null) {
      const tenantUsed = await this.kernel.adapter.connections.count({tenantId})
      this.kernel.assertQuota("connectionsPerTenant", tenantUsed, this.kernel.config.quotas.maxConnectionsPerTenant, ctx)
    }
    const now = this.kernel.iso()
    return this.kernel.adapter.connections.create({
      connectorId: connector.connectorId,
      provider: connector.provider,
      status: input.status ?? "pending",
      scopes: input.scopes ?? connector.scopes,
      grantedScopes: input.grantedScopes ?? [],
      environment: input.environment ?? this.kernel.config.defaultEnvironment,
      credentialId: null,
      ownerId: input.ownerId ?? ctx.actorId ?? null,
      lastError: null,
      reconnectReason: null,
      metadata: input.metadata,
      tenantId,
      organizationId,
    })
  }

  async lookupConnection(id: string, ctx: IntegrationsContext = {}): Promise<Connection | null> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const record = await this.kernel.adapter.connections.findById(id)
    if (!record) return null
    if ((record.tenantId ?? null) !== tenantId) return null
    if ((record.organizationId ?? null) !== organizationId) return null
    return record
  }

  async requireConnection(id: string, ctx: IntegrationsContext = {}): Promise<Connection> {
    const connection = await this.lookupConnection(id, ctx)
    if (!connection) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND, {connectionId: id})
    }
    return connection
  }

  connectionView(connection: Connection): ConnectionView {
    const {metadata, ...rest} = connection
    if (!metadata) return {...rest}
    const safeMetadata = {...metadata}
    if (isPlainObject(safeMetadata.oauth)) {
      const {stateHash: _s, codeVerifier: _v, ...oauth} = safeMetadata.oauth as Record<string, unknown>
      safeMetadata.oauth = oauth
    }
    return {...rest, metadata: safeMetadata}
  }

  async listConnectionsInternal(
    filter: {connectorId?: string; status?: ConnectionStatus} = {},
    ctx: IntegrationsContext = {},
  ): Promise<Connection[]> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    let records = await this.kernel.adapter.connections.findMany()
    records = records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    if (filter.connectorId) records = records.filter(record => record.connectorId === filter.connectorId)
    if (filter.status) records = records.filter(record => record.status === filter.status)
    return records
  }

  async listConnections(filter: {connectorId?: string; status?: ConnectionStatus} = {}, ctx: IntegrationsContext = {}) {
    this.assert()
    const records = await this.listConnectionsInternal(filter, ctx)
    return records.map(record => this.connectionView(record))
  }

  async getConnection(id: string, ctx: IntegrationsContext = {}) {
    this.assert()
    const connection = await this.requireConnection(id, ctx)
    return this.connectionView(connection)
  }

  /** Explicit connection creation surface (useful for API-key and test flows). */
  async createConnection(
    input: {connectorId: string; status?: ConnectionStatus; scopes?: string[]; grantedScopes?: string[]; environment?: string; metadata?: Record<string, unknown>},
    ctx: IntegrationsContext = {},
  ) {
    this.assert()
    const connection = await this.createConnectionInternal(input, ctx)
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionCreated, {
      eventId: this.kernel.newId(),
      connectionId: connection.id,
      connectorId: connection.connectorId,
      status: connection.status,
    }, ctx)
    await this.kernel.recordAudit("connection", connection.id, "connection.create", "allowed", ctx, {
      connectorId: connection.connectorId,
      status: connection.status,
    })
    return this.connectionView(connection)
  }

  /** Deterministic fingerprint used for drift/idempotency traces (never a secret). */
  fingerprint(value: unknown): string {
    return sha256Hex(typeof value === "string" ? value : JSON.stringify(value ?? null))
  }
}
