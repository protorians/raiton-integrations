import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  MANIFEST_FILE,
  normalizeCapability,
  resolveIntegrationsConfig,
  validateCapabilityComposition,
  validateIntegrationsSecrets,
} from "./config.ts"
import {MemoryIntegrationsAdapter, validateIntegrationsAdapter} from "./adapters/memory.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "./errors.ts"
import * as eventsModule from "./events.ts"
import {IntegrationsEventPublisher, sanitizeSecrets} from "./events.ts"
import {SecretCipher} from "./services/shared.ts"
import {ConnectorsService} from "./services/connectors.ts"
import {CredentialsService} from "./services/credentials.ts"
import {OAuthService} from "./services/oauth.ts"
import {RateLimitService} from "./services/rate-limit.ts"
import {RetryService} from "./services/retries.ts"
import {ClientsService} from "./services/clients.ts"
import {SyncService} from "./services/sync.ts"
import {StatusService} from "./services/status.ts"
import {AuditService} from "./services/audit.ts"
import type {
  Audit,
  CapabilityId,
  IntegrationsAdapter,
  IntegrationsContext,
  IntegrationsHealthCheck,
  IntegrationsHealthReport,
  IntegrationsHooks,
  IntegrationsModuleConfig,
  IntegrationsModuleConfigInput,
  IntegrationsQuotaReport,
  IntegrationsTransport,
} from "./types.ts"

let providedAdapter: IntegrationsAdapter | (() => IntegrationsAdapter) | null = null
let lastKernel: IntegrationsKernel | null = null

export function setIntegrationsAdapter(adapter: IntegrationsAdapter | (() => IntegrationsAdapter) | null): void {
  providedAdapter = adapter
}

export function getIntegrationsAdapter(): IntegrationsAdapter {
  if (!providedAdapter) return new MemoryIntegrationsAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getIntegrationsKernel(): IntegrationsKernel | null {
  return lastKernel
}

export interface IntegrationsKernelOptions {
  adapter?: IntegrationsAdapter
  now?: () => number
  validateSecrets?: boolean
  hooks?: IntegrationsHooks
  transport?: IntegrationsTransport
  encryptionKey?: string
  sleep?: (ms: number) => Promise<void>
}

function isResolvedConfig(value: unknown): value is IntegrationsModuleConfig {
  const candidate = value as IntegrationsModuleConfig | undefined
  return Boolean(candidate
    && Array.isArray(candidate.capabilities)
    && candidate.retries
    && candidate.circuitBreaker
    && candidate.rateLimit
    && candidate.sync
    && candidate.secrets
    && candidate.encryption
    && candidate.persistence
    && candidate.quotas
    && candidate.observability)
}

export class IntegrationsKernel {
  readonly config: IntegrationsModuleConfig
  readonly adapter: IntegrationsAdapter
  readonly events: IntegrationsEventPublisher
  readonly hooks: IntegrationsHooks
  readonly eventsModule = eventsModule
  readonly cipher: SecretCipher
  readonly transport?: IntegrationsTransport
  readonly connectors: ConnectorsService
  readonly credentials: CredentialsService
  readonly oauth: OAuthService
  readonly rateLimits: RateLimitService
  readonly retries: RetryService
  readonly clients: ClientsService
  readonly sync: SyncService
  readonly status: StatusService
  readonly audit: AuditService

  private readonly clock: () => number
  private readonly sleeper: (ms: number) => Promise<void>

  constructor(
    config: IntegrationsModuleConfig,
    adapter: IntegrationsAdapter,
    options: Omit<IntegrationsKernelOptions, "adapter" | "validateSecrets"> = {},
  ) {
    validateIntegrationsAdapter(adapter)
    validateCapabilityComposition(config)
    const supported = new Set<CapabilityId>()
    for (const capability of adapter.capabilities) {
      try {
        supported.add(normalizeCapability(capability))
      } catch {
        // Ignore unknown adapter capabilities; configured ones are checked below.
      }
    }
    const missingCapabilities = config.capabilities.filter(capability => !supported.has(capability))
    if (missingCapabilities.length) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.ADAPTER_INCOMPLETE, {
        adapter: adapter.name,
        missingCapabilities,
        supported: adapter.capabilities,
        hint: "Activez uniquement les capacités prises en charge ou régénérez l'adaptateur.",
      })
    }
    this.config = config
    this.adapter = adapter
    this.hooks = options.hooks ?? {}
    this.clock = options.now ?? (() => Date.now())
    this.sleeper = options.sleep ?? (async (ms: number) => {
      if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms))
    })
    this.transport = options.transport
    const envKey = process.env[config.secrets.encryptionKeyEnv] ?? process.env[config.encryption.keyEnv]
    this.cipher = new SecretCipher(
      options.encryptionKey ?? envKey ?? "raiton-integrations:test-fallback-key",
      config.encryption.keyVersion,
    )
    this.events = new IntegrationsEventPublisher(undefined, this.clock)
    this.connectors = new ConnectorsService(this)
    this.credentials = new CredentialsService(this)
    this.oauth = new OAuthService(this)
    this.rateLimits = new RateLimitService(this)
    this.retries = new RetryService(this)
    this.clients = new ClientsService(this)
    this.sync = new SyncService(this)
    this.status = new StatusService(this)
    this.audit = new AuditService(this)
  }

  newId(): string {
    return crypto.randomUUID()
  }

  now(): number {
    return this.clock()
  }

  iso(at?: number): string {
    return new Date(at ?? this.now()).toISOString()
  }

  async sleep(ms: number): Promise<void> {
    await this.sleeper(ms)
  }

  /** Effective tenant boundary. Mono-tenant installations store tenantId = null. */
  tenantOf(ctx: IntegrationsContext = {}): string | null {
    if (!this.config.multiTenant) return null
    const tenantId = typeof ctx.tenantId === "string" ? ctx.tenantId.trim() : ""
    if (!tenantId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.TENANT_REQUIRED, {
        hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
      })
    }
    return tenantId
  }

  organizationOf(ctx: IntegrationsContext = {}): string | null {
    const organizationId = ctx.organizationId
    return typeof organizationId === "string" && organizationId.trim() ? organizationId.trim() : null
  }

  assertCapability(capability: CapabilityId): void {
    if (!this.config.capabilities.includes(capability)) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_DISABLED, {
        capability,
        active: this.config.capabilities,
        hint: "Activez la capacité dans la configuration ou exécutez `raiton integrations init`.",
      })
    }
  }

  assertQuota(dimension: string, used: number, limit: number | null, ctx: IntegrationsContext = {}): void {
    if (limit === null) return
    if (used >= limit) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.QUOTA_EXCEEDED, {
        dimension,
        limit,
        used,
        tenantId: ctx.tenantId ?? null,
        organizationId: ctx.organizationId ?? null,
        remediation: "Augmentez quotas dans raiton-integrations.config.json ou supprimez des ressources.",
        hint: `Le quota ${dimension} est atteint (${used}/${limit}).`,
      })
    }
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    ctx: IntegrationsContext = {},
  ): Promise<eventsModule.PublishedIntegrationsEvent> {
    return this.events.publish(definition, {
      eventId: this.newId(),
      occurredAt: this.iso(),
      tenantId: ctx.tenantId ?? undefined,
      organizationId: ctx.organizationId ?? undefined,
      actorId: ctx.actorId ?? undefined,
      correlationId: ctx.correlationId ?? undefined,
      ...payload,
    }, {
      actorId: ctx.actorId ?? null,
      tenantId: this.config.multiTenant ? (ctx.tenantId ?? null) : null,
      organizationId: ctx.organizationId ?? null,
      correlationId: ctx.correlationId ?? null,
    })
  }

  async recordAudit(
    resourceType: string,
    resourceId: string,
    action: string,
    decision: string,
    ctx: IntegrationsContext = {},
    metadata?: Record<string, unknown>,
  ): Promise<Audit> {
    const tenantId = this.tenantOf(ctx)
    const organizationId = this.organizationOf(ctx)
    let safeMetadata = metadata ? sanitizeSecrets(metadata) as Record<string, unknown> : undefined
    if (this.hooks.vault?.sign) {
      try {
        const signature = await this.hooks.vault.sign(
          {resourceType, resourceId, action, decision, actorId: ctx.actorId ?? null, tenantId},
          {purpose: "audit"},
        )
        if (typeof signature === "string" && signature.length) {
          safeMetadata = {...(safeMetadata ?? {}), signature}
        }
      } catch {
        // A failing signer must not break the audited transition.
      }
    }
    const audit = await this.adapter.audits.create({
      actorId: ctx.actorId ?? null,
      tenantId,
      organizationId,
      resourceType,
      resourceId,
      action,
      decision,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      requestId: ctx.requestId ?? null,
      at: this.iso(),
      metadata: safeMetadata,
    })
    await this.publish(this.eventsModule.IntegrationsAuditRecorded, {
      eventId: this.newId(),
      auditId: audit.id,
      resourceType,
      resourceId,
      action,
      decision,
    }, ctx)
    if (this.hooks.compliance?.evidence) {
      try {
        await this.hooks.compliance.evidence({
          resourceType,
          resourceId,
          action,
          decision,
          actorId: audit.actorId ?? null,
          tenantId: audit.tenantId ?? null,
          organizationId: audit.organizationId ?? null,
          correlationId: audit.correlationId ?? null,
          metadata: audit.metadata,
        })
      } catch {
        // Compliance hook failures are observable by the host without corrupting transitions.
      }
    }
    return audit
  }

  async notify(
    entry: {
      type: string
      title: string
      message: string
      connectorId?: string | null
      connectionId?: string | null
      metadata?: Record<string, unknown>
    },
    ctx: IntegrationsContext = {},
  ): Promise<void> {
    if (!this.hooks.notify?.send) return
    try {
      await this.hooks.notify.send({
        ...entry,
        metadata: entry.metadata ? sanitizeSecrets(entry.metadata) as Record<string, unknown> : undefined,
        tenantId: this.config.multiTenant ? (ctx.tenantId ?? null) : null,
        organizationId: ctx.organizationId ?? null,
      })
    } catch {
      // Optional notification hooks never break the integration transition.
    }
  }

  async triggerWorkflow(name: string, payload: Record<string, unknown>, ctx: IntegrationsContext = {}): Promise<void> {
    if (!this.hooks.workflow?.trigger) return
    try {
      await this.hooks.workflow.trigger({
        name,
        payload: sanitizeSecrets(payload) as Record<string, unknown>,
        tenantId: this.config.multiTenant ? (ctx.tenantId ?? null) : null,
        organizationId: ctx.organizationId ?? null,
        correlationId: ctx.correlationId ?? null,
      })
    } catch {
      // Optional workflow hooks never break the integration transition.
    }
  }

  registerHooks(hooks: IntegrationsHooks): this {
    for (const key of Object.keys(hooks) as Array<keyof IntegrationsHooks>) {
      const existing = (this.hooks as any)[key]
      ;(this.hooks as any)[key] = {...(existing ?? {}), ...((hooks as any)[key] ?? {})}
    }
    return this
  }

  agentResources(): unknown[] {
    const hookResources = this.hooks.agents?.resources?.() ?? []
    const hookTools = this.hooks.agents?.tools?.() ?? []
    return [
      {
        name: "@raiton/integrations",
        capabilities: [...this.config.capabilities],
        mcpTools: ["integrations.connect", "integrations.sync", "integrations.status"],
        scopes: ["integrations:connect", "integrations:sync", "integrations:read", "integrations:write"],
      },
      ...hookResources,
      ...hookTools,
    ]
  }

  private pendingMigrations(): string[] {
    const orm = this.config.persistence.orm
    if (!orm) return []
    const manifestPath = path.join(process.cwd(), this.config.persistence.manifest || MANIFEST_FILE)
    if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
      const capabilities: string[] = Array.isArray(manifest.capabilities) ? manifest.capabilities : []
      return this.config.capabilities
        .filter(capability => !capabilities.includes(capability))
        .map(capability => `${orm}:${capability}`)
    } catch {
      return [`${orm}:manifest-invalid`]
    }
  }

  private quotaReports(): IntegrationsQuotaReport[] {
    const config = this.config.quotas
    return [
      {dimension: "connections", limit: config.maxConnections, used: 0, remaining: config.maxConnections, exceeded: false},
      {dimension: "syncJobs", limit: config.maxSyncJobs, used: 0, remaining: config.maxSyncJobs, exceeded: false},
      {dimension: "credentials", limit: config.maxCredentials, used: 0, remaining: config.maxCredentials, exceeded: false},
    ]
  }

  async health(): Promise<IntegrationsHealthReport> {
    const checks: IntegrationsHealthCheck[] = []
    const supported = new Set<CapabilityId>()
    for (const capability of this.adapter.capabilities) {
      try {
        supported.add(normalizeCapability(capability))
      } catch {
        // ignore unknown adapter capabilities
      }
    }
    checks.push({
      name: "adapter",
      status: this.adapter.name ? "pass" : "fail",
      message: `Adaptateur ${this.adapter.name} ${this.adapter.version}`,
      remediation: this.adapter.name ? undefined : "Configurez un adaptateur de persistance.",
    })
    for (const capability of this.config.capabilities) {
      if (!supported.has(capability)) {
        checks.push({
          name: `capability:${capability}`,
          status: "fail",
          message: "Capacité non prise en charge par l'adaptateur",
          remediation: "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
        })
      } else {
        checks.push({name: `capability:${capability}`, status: "pass"})
      }
    }
    const secretName = this.config.secrets.encryptionKeyEnv || this.config.encryption.keyEnv
    checks.push(process.env[secretName]
      ? {name: `secret:${secretName}`, status: "pass"}
      : {
        name: `secret:${secretName}`,
        status: "fail",
        message: "Clé de chiffrement des credentials absente",
        remediation: `Définissez ${secretName} dans l'environnement.`,
      })

    const [integrations, connections, credentials, jobs] = [
      await this.adapter.integrations.findMany(),
      await this.adapter.connections.findMany(),
      await this.adapter.credentials.findMany(),
      await this.adapter.syncJobs.findMany(),
    ]
    const brokenConnections = connections.filter(connection =>
      connection.status === "error" || connection.status === "reconnect_required",
    )
    if (brokenConnections.length) {
      checks.push({
        name: "connections:errors",
        status: "warn",
        message: `${brokenConnections.length} connexion(s) en erreur ou à reconnecter`,
        remediation: "Inspectez `raiton integrations doctor` puis reconnectez ou faites tourner les credentials.",
      })
    } else {
      checks.push({name: "connections:errors", status: "pass"})
    }
    const incompatible = integrations.filter(integration => !integration.compatible)
    if (incompatible.length) {
      checks.push({
        name: "connectors:drift",
        status: "fail",
        message: `${incompatible.length} connecteur(s) incompatible(s) après dérive de schéma`,
        remediation: "Alignez le schéma fournisseur et régénérez le client typé.",
      })
    } else {
      checks.push({name: "connectors:drift", status: "pass"})
    }
    const failedJobs = jobs.filter(job => job.status === "failed" || job.status === "paused")
    if (failedJobs.length) {
      checks.push({
        name: "syncs:failed",
        status: "warn",
        message: `${failedJobs.length} synchronisation(s) en échec ou en pause`,
        remediation: "Rejouez ou reprenez via integrations.sync (action: replay/resume).",
      })
    } else {
      checks.push({name: "syncs:failed", status: "pass"})
    }
    const quotas = this.quotaReports()
    const exceeded = quotas.filter(quota => quota.exceeded)
    if (exceeded.length) {
      checks.push({
        name: "quotas",
        status: "warn",
        message: `Quota atteint: ${exceeded.map(quota => quota.dimension).join(", ")}`,
        remediation: "Augmentez quotas dans raiton-integrations.config.json.",
      })
    } else {
      checks.push({name: "quotas", status: "pass"})
    }
    const pendingMigrations = this.pendingMigrations()
    if (pendingMigrations.length) {
      checks.push({
        name: "migrations",
        status: "warn",
        message: `Migrations en attente: ${pendingMigrations.join(", ")}`,
        remediation: `Exécutez \`raiton integrations generate --orm ${this.config.persistence.orm ?? "generic"}\` (aucune application automatique en production).`,
      })
    } else if (this.config.persistence.orm) {
      checks.push({name: "migrations", status: "pass"})
    }
    const status = checks.some(check => check.status === "fail")
      ? "unhealthy"
      : checks.some(check => check.status === "warn")
        ? "degraded"
        : "healthy"
    return {
      status,
      adapter: this.adapter.name,
      adapterVersion: this.adapter.version,
      capabilities: [...this.config.capabilities],
      pendingMigrations,
      checks,
      counts: {
        integrations: integrations.length,
        connections: connections.length,
        credentials: credentials.length,
        syncJobs: jobs.length,
      },
      quotas,
    }
  }
}

export function createIntegrationsKernel(
  input: IntegrationsModuleConfigInput | IntegrationsModuleConfig = {},
  options: IntegrationsKernelOptions = {},
): IntegrationsKernel {
  const config = isResolvedConfig(input) ? input : resolveIntegrationsConfig(input)
  if (options.validateSecrets !== false) validateIntegrationsSecrets(config)
  const adapter = options.adapter ?? getIntegrationsAdapter()
  return new IntegrationsKernel(config, adapter, {
    now: options.now,
    hooks: options.hooks,
    transport: options.transport,
    encryptionKey: options.encryptionKey,
    sleep: options.sleep,
  })
}

/** Process-wide runtime consumed by handlers, controllers, MCP tools and CLI. */
export class IntegrationsRuntime {
  private static _instance: IntegrationsKernel | null = null

  static get current(): IntegrationsKernel | null {
    return this._instance
  }

  static configure(input: IntegrationsModuleConfigInput | IntegrationsModuleConfig, options: IntegrationsKernelOptions = {}): IntegrationsKernel {
    const kernel = createIntegrationsKernel(input, options)
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static use(kernel: IntegrationsKernel | null): IntegrationsKernel | null {
    this._instance = kernel
    if (kernel) lastKernel = kernel
    return kernel
  }

  static require(): IntegrationsKernel {
    if (!this._instance) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.ADAPTER_MISSING, {
        hint: "Montez IntegrationsPlugin ou appelez IntegrationsRuntime.configure() avant d'utiliser @raiton/integrations.",
      })
    }
    return this._instance
  }

  static reset(): void {
    this._instance = null
  }
}
