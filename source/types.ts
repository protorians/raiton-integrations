/**
 * Public domain types of @raiton/integrations.
 *
 * The package is ORM agnostic: these types are the canonical model consumed by
 * the core, the memory adapter and every generated adapter.
 */

export const CAPABILITIES = [
  "foundation",
  "connectors",
  "oauth",
  "credentials",
  "rate-limit",
  "retries",
  "clients",
  "sync",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  connectors: "002",
  oauth: "003",
  credentials: "004",
  "rate-limit": "005",
  retries: "006",
  clients: "007",
  sync: "008",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]

/** Anything accepted on input: canonical name, legacy code, or alias. */
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration, adaptateur, plugin Raiton, diagnostic, audit et CLI.",
    requires: [],
    aliases: ["core", "socle", "base"],
    routes: ["/integrations/health"],
    commands: [
      "raiton integrations init",
      "raiton integrations doctor",
      "raiton integrations capabilities",
      "raiton integrations generate",
    ],
    mcpTools: [],
    events: ["integrations.installation.completed", "integrations.started", "integrations.audit.recorded"],
  },
  {
    id: "connectors",
    code: "002",
    label: "Connecteurs",
    summary: "Déclaration des connecteurs, capacités, schémas, scopes et environnements.",
    requires: ["foundation"],
    aliases: ["connector", "connecteurs", "providers"],
    routes: ["/integrations/connectors"],
    commands: ["raiton integrations capabilities"],
    mcpTools: [],
    events: ["integrations.connector.registered", "integrations.connector.disabled"],
  },
  {
    id: "oauth",
    code: "003",
    label: "OAuth2 / OIDC",
    summary: "Autorisation PKCE, callback, échange, refresh, révocation et cycle de vie des connexions.",
    requires: ["foundation", "connectors"],
    aliases: ["oauth2", "oidc", "authorization"],
    routes: ["/integrations/oauth/authorize", "/integrations/oauth/callback", "/integrations/connections"],
    commands: ["raiton integrations connect"],
    mcpTools: ["integrations.connect"],
    events: [
      "integrations.connection.created",
      "integrations.connection.activated",
      "integrations.connection.error",
      "integrations.connection.revoked",
    ],
  },
  {
    id: "credentials",
    code: "004",
    label: "Credentials",
    summary: "Stockage chiffré, versioning, rotation, expiration, scopes et vérification.",
    requires: ["foundation", "connectors", "oauth"],
    aliases: ["credential", "tokens", "secrets"],
    routes: ["/integrations/credentials"],
    commands: ["raiton integrations connect"],
    mcpTools: [],
    events: ["integrations.credential.rotated"],
  },
  {
    id: "rate-limit",
    code: "005",
    label: "Rate limiting",
    summary: "Quotas fournisseur, fenêtres, en-têtes, backoff, files et métriques.",
    requires: ["foundation", "connectors"],
    aliases: ["ratelimit", "rate_limit", "quotas", "limits"],
    routes: ["/integrations/rate-limits"],
    commands: ["raiton integrations doctor"],
    mcpTools: ["integrations.status"],
    events: ["integrations.rate-limit.hit"],
  },
  {
    id: "retries",
    code: "006",
    label: "Retries et circuit breaker",
    summary: "Retries idempotents, classification transitoire/permanent, DLQ et circuit breaker.",
    requires: ["foundation", "connectors", "rate-limit"],
    aliases: ["retry", "dlq", "circuit-breaker", "circuitbreaker"],
    routes: ["/integrations/retries"],
    commands: ["raiton integrations doctor"],
    mcpTools: [],
    events: ["integrations.circuit.opened"],
  },
  {
    id: "clients",
    code: "007",
    label: "Clients typés",
    summary: "Contrats clients générés depuis les schémas, invocation, en-têtes et détection de dérive.",
    requires: ["foundation", "connectors"],
    aliases: ["client", "typed-clients", "sdk"],
    routes: ["/integrations/clients"],
    commands: ["raiton integrations sync"],
    mcpTools: ["integrations.sync"],
    events: ["integrations.schema-drift.detected"],
  },
  {
    id: "sync",
    code: "008",
    label: "Synchronisations",
    summary: "Sync complète ou incrémentale, curseurs, verrou, reprise, conflits et webhooks.",
    requires: ["foundation", "connectors", "clients"],
    aliases: ["synchronization", "synchronisation", "syncs"],
    routes: ["/integrations/sync"],
    commands: ["raiton integrations sync"],
    mcpTools: ["integrations.sync", "integrations.status"],
    events: [
      "integrations.sync.started",
      "integrations.sync.completed",
      "integrations.sync.failed",
      "integrations.sync.resumed",
    ],
  },
] as const

export type JSONSchema = Record<string, unknown>

export type AuthType = "oauth2" | "oidc" | "apiKey"

export interface ConnectorAuthInput {
  type?: AuthType
  authorizationUrl?: string
  tokenUrl?: string
  revokeUrl?: string
  userinfoUrl?: string
  issuer?: string
  audience?: string
  clientId?: string
  clientSecret?: string
  clientSecretEnv?: string
  scopes?: string[]
  headerName?: string
  baseUrl?: string
}

export interface ConnectorAuthConfig {
  type: AuthType
  authorizationUrl?: string
  tokenUrl?: string
  revokeUrl?: string
  userinfoUrl?: string
  issuer?: string
  audience?: string
  clientId?: string
  clientSecretEnv?: string
  /** Client secret is never stored in plaintext when supplied inline. */
  clientSecretEncrypted?: string
  scopes: string[]
  headerName?: string
  baseUrl?: string
}

export interface ConnectorOperationInput {
  name: string
  method?: string
  path?: string
  url?: string
  description?: string
  input?: JSONSchema
  output?: JSONSchema
  inputSchema?: JSONSchema
  outputSchema?: JSONSchema
  scopes?: string[]
  idempotent?: boolean
}

export interface ConnectorOperation {
  name: string
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  path: string
  description?: string
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  scopes: string[]
  idempotent: boolean
}

export interface MappingDefinition {
  source: string
  target: string
  transform?: string
  required?: boolean
}

export interface RateLimitPolicy {
  limit: number
  windowSeconds: number
  burst?: number
  backoffMs: number
  backoffMultiplier: number
  maxBackoffMs: number
  maxQueue: number
  respectHeaders: boolean
}

export interface ConnectorDefinitionInput {
  id?: string
  connectorId?: string
  name: string
  provider?: string
  version?: string
  capabilities?: string[]
  operations?: ConnectorOperationInput[]
  schemas?: {
    input?: JSONSchema
    output?: JSONSchema
  }
  auth?: ConnectorAuthInput
  authType?: AuthType
  scopes?: string[]
  environments?: string[]
  rateLimit?: Partial<RateLimitPolicy>
  rateLimits?: Partial<RateLimitPolicy>
  webhookEvents?: string[]
  mappings?: MappingDefinition[]
  metadata?: Record<string, unknown>
  [key: string]: unknown
}

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
  organizationId?: string | null
}

/** Declared connector (canonical entity Integration). */
export interface Integration extends BaseRecord {
  connectorId: string
  name: string
  provider: string
  version: string
  capabilities: string[]
  authType: AuthType
  auth: ConnectorAuthConfig
  schemas: {input: JSONSchema; output: JSONSchema}
  operations: ConnectorOperation[]
  scopes: string[]
  environments: string[]
  rateLimit: RateLimitPolicy
  webhookEvents: string[]
  mappings: MappingDefinition[]
  status: "active" | "disabled"
  enabled: boolean
  compatible: boolean
  disabledReason?: string | null
  disabledAt?: string | null
  registeredAt?: string
  metadata?: Record<string, unknown>
}

/** Alias matching the Raiton specification entity name. */
export type Connector = Integration

export type ConnectionStatus =
  | "pending"
  | "active"
  | "error"
  | "reconnect_required"
  | "revoked"

export interface IntegrationErrorInfo {
  code: string
  message: string
  cause?: string
  connectorId?: string | null
  connectionId?: string | null
  scope?: string | null
  remediation?: string | null
  retryable?: boolean
  at?: string
}

export interface Connection extends BaseRecord {
  connectorId: string
  provider: string
  status: ConnectionStatus
  scopes: string[]
  grantedScopes: string[]
  environment: string
  credentialId?: string | null
  ownerId?: string | null
  lastError?: IntegrationErrorInfo | null
  reconnectReason?: string | null
  connectedAt?: string | null
  revokedAt?: string | null
  metadata?: Record<string, unknown>
}

export type ConnectionView = Omit<Connection, "metadata"> & {metadata?: Record<string, unknown>}

export type CredentialStatus = "active" | "revoked" | "expired" | "error"

export interface CredentialSecretInput {
  accessToken?: string
  refreshToken?: string
  apiKey?: string
  clientSecret?: string
  tokenType?: string
  [key: string]: unknown
}

export interface EncryptedSecret {
  provider: "local" | "vault"
  algorithm: string
  iv?: string
  tag?: string
  aad?: string
  ciphertext: string
  keyVersion?: number
}

export interface Credential extends BaseRecord {
  connectionId: string
  connectorId: string
  kind: "oauth2" | "apiKey" | "secret"
  version: number
  status: CredentialStatus
  scopes: string[]
  expiresAt?: string | null
  rotatedAt?: string | null
  revokedAt?: string | null
  lastUsedAt?: string | null
  encrypted: EncryptedSecret
  fingerprint: string
  metadata?: Record<string, unknown>
}

export interface CredentialView {
  id: string
  connectionId: string
  connectorId: string
  kind: Credential["kind"]
  version: number
  status: CredentialStatus
  scopes: string[]
  expiresAt?: string | null
  rotatedAt?: string | null
  revokedAt?: string | null
  lastUsedAt?: string | null
  fingerprint: string
  hasAccessToken: boolean
  hasRefreshToken: boolean
  hasApiKey: boolean
  createdAt: string
  updatedAt: string
  tenantId?: string | null
  organizationId?: string | null
}

export interface RateLimitQueueEntry {
  id: string
  kind: "sync" | "request" | "webhook"
  jobId?: string | null
  at: string
  payload?: Record<string, unknown>
}

export interface RateLimit extends BaseRecord {
  scope: "provider" | "connection"
  connectorId?: string | null
  connectionId?: string | null
  limit: number
  windowSeconds: number
  windowStart: string
  resetAt: string
  used: number
  remaining: number
  backoffUntil?: string | null
  backoffMs?: number
  hits: number
  policy: RateLimitPolicy
  queue: RateLimitQueueEntry[]
  lastHeaders?: Record<string, string> | null
}

export type SyncMode = "full" | "incremental"
export type SyncStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled"

export interface SyncError extends IntegrationErrorInfo {
  retryable?: boolean
}

export interface SyncHistoryEntry {
  at: string
  page: number
  status: SyncStatus
  processed: number
  created: number
  updated: number
  skipped: number
  cursor?: string | null
  errorCode?: string
  message?: string
}

export interface SyncJob extends BaseRecord {
  connectorId: string
  connectionId: string
  mode: SyncMode
  status: SyncStatus
  operation: string
  cursor: string | null
  startCursor: string | null
  completeCursor?: string | null
  page: number
  pagesProcessed: number
  processed: number
  created: number
  updated: number
  skipped: number
  attempts: number
  error?: SyncError | null
  retryAt?: string | null
  pauseReason?: string | null
  idempotencyKey?: string | null
  params?: Record<string, unknown>
  batchSize: number
  maxPages: number
  startedAt?: string | null
  completedAt?: string | null
  failedAt?: string | null
  pausedAt?: string | null
  history: SyncHistoryEntry[]
  metadata?: Record<string, unknown>
}

export interface SyncJobInput {
  connectorId: string
  connectionId: string
  organizationId?: string | null
  mode?: SyncMode
  operation?: string
  params?: Record<string, unknown>
  batchSize?: number
  maxPages?: number
  idempotencyKey?: string
  cursor?: string | null
}

export interface SyncCursor extends BaseRecord {
  connectorId: string
  connectionId: string
  position: string | null
  version: number
  schemaVersion?: string | null
  mode?: SyncMode
  lastSyncAt?: string | null
  lastJobId?: string | null
  metadata?: Record<string, unknown>
}

export interface WebhookSubscription extends BaseRecord {
  connectorId: string
  connectionId?: string | null
  events: string[]
  status: "active" | "disabled"
  route?: string | null
  callbackUrl?: string | null
  secretRef?: string | null
  lastDeliveryAt?: string | null
  metadata?: Record<string, unknown>
}

export interface WebhookEventInput {
  id?: string
  connectorId: string
  connectionId: string
  subscriptionId?: string
  event: string
  payload?: unknown
  order?: number
}

export interface WebhookEventRecord extends BaseRecord {
  connectorId: string
  connectionId: string
  subscriptionId?: string | null
  event: string
  payload: unknown
  status: "buffered" | "applied" | "failed"
  sequence: number
  order: number
  receivedAt: string
  appliedAt?: string | null
  error?: string | null
}

export interface Mapping extends BaseRecord {
  connectorId: string
  connectionId?: string | null
  kind: "field" | "record"
  source?: string | null
  target?: string | null
  sourceField?: string | null
  targetField?: string | null
  transform?: string | null
  externalId?: string | null
  version?: number
  checksum?: string | null
  jobId?: string | null
  appliedAt?: string | null
  data?: unknown
}

export interface Audit extends BaseRecord {
  actorId?: string | null
  resourceType: string
  resourceId: string
  action: string
  decision: string
  correlationId?: string | null
  requestId?: string | null
  at: string
  metadata?: Record<string, unknown>
}

export interface DeadLetterEntry extends BaseRecord {
  key: string
  connectorId?: string | null
  connectionId?: string | null
  operation: string
  idempotencyKey?: string | null
  attempts: number
  error: IntegrationErrorInfo
  payload?: unknown
  status: "dead-letter" | "replayed" | "discarded"
  lastAttemptAt: string
  replayedAt?: string | null
  metadata?: Record<string, unknown>
}

export type RetryClassification = "transient" | "permanent"

export interface CircuitState {
  key: string
  state: "closed" | "open" | "half-open"
  failures: number
  successes: number
  openedAt?: string | null
  openUntil?: string | null
  halfOpenCalls: number
  lastFailureAt?: string | null
  lastSuccessAt?: string | null
}

export interface IntegrationsContext {
  actorId?: string | null
  tenantId?: string | null
  organizationId?: string | null
  correlationId?: string | null
  requestId?: string | null
  ip?: string | null
  scopes?: string[]
  metadata?: Record<string, unknown>
}

export interface RepositoryQuery {
  limit?: number
  offset?: number
  orderBy?: string
  order?: "asc" | "desc"
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
  clear(): Promise<void>
}

export interface IntegrationsAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: CapabilityId[]
  integrations: Repository<Integration>
  connections: Repository<Connection>
  credentials: Repository<Credential>
  syncJobs: Repository<SyncJob>
  syncCursors: Repository<SyncCursor>
  rateLimits: Repository<RateLimit>
  webhookSubscriptions: Repository<WebhookSubscription>
  webhookEvents: Repository<WebhookEventRecord>
  mappings: Repository<Mapping>
  audits: Repository<Audit>
  deadLetters: Repository<DeadLetterEntry>
  transaction<T>(fn: (adapter: IntegrationsAdapter) => Promise<T>): Promise<T>
}

export interface IntegrationsRetryConfig {
  maxAttempts: number
  backoffMs: number
  maxBackoffMs: number
  multiplier: number
  jitter: number
}

export interface IntegrationsCircuitBreakerConfig {
  failureThreshold: number
  successThreshold: number
  openMs: number
  halfOpenMaxCalls: number
}

export interface IntegrationsRateLimitConfig {
  defaultLimit: number
  defaultWindowSeconds: number
  defaultBackoffMs: number
  maxBackoffMs: number
  maxQueue: number
}

export interface IntegrationsSyncConfig {
  batchSize: number
  maxPages: number
  lockTtlSeconds: number
  pageTimeoutMs: number
}

export interface IntegrationsSecretsConfig {
  encryptionKeyEnv: string
  signingKeyEnv: string
}

export interface IntegrationsEncryptionConfig {
  algorithm: "aes-256-gcm"
  keyVersion: number
  keyEnv: string
}

export interface IntegrationsPersistenceConfig {
  orm?: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic" | null
  dialect: "postgres" | "mysql" | "sqlite"
  directory: string
  tablePrefix: string
  strategy: "row" | "schema" | "database"
  manifest: string
}

export interface IntegrationsQuotasConfig {
  maxConnections: number
  maxConnectionsPerTenant: number | null
  maxSyncJobs: number
  maxSyncJobsPerTenant: number | null
  maxCredentials: number
  maxCredentialsPerTenant: number | null
}

export interface IntegrationsObservabilityConfig {
  logLevel: "debug" | "info" | "warn" | "error" | "silent"
  metrics: boolean
  traces: boolean
}

export interface IntegrationsModuleConfig {
  configVersion: number
  capabilities: CapabilityId[]
  multiTenant: boolean
  environments: string[]
  defaultEnvironment: string
  retries: IntegrationsRetryConfig
  circuitBreaker: IntegrationsCircuitBreakerConfig
  rateLimit: IntegrationsRateLimitConfig
  sync: IntegrationsSyncConfig
  secrets: IntegrationsSecretsConfig
  encryption: IntegrationsEncryptionConfig
  persistence: IntegrationsPersistenceConfig
  quotas: IntegrationsQuotasConfig
  observability: IntegrationsObservabilityConfig
}

export interface IntegrationsModuleConfigInput {
  configVersion?: number
  capabilities?: CapabilityInput[] | string
  multiTenant?: boolean
  environments?: string[]
  defaultEnvironment?: string
  retries?: Partial<IntegrationsRetryConfig>
  circuitBreaker?: Partial<IntegrationsCircuitBreakerConfig>
  rateLimit?: Partial<IntegrationsRateLimitConfig>
  sync?: Partial<IntegrationsSyncConfig>
  secrets?: Partial<IntegrationsSecretsConfig>
  encryption?: Partial<IntegrationsEncryptionConfig>
  persistence?: Partial<IntegrationsPersistenceConfig>
  quotas?: Partial<IntegrationsQuotasConfig>
  observability?: Partial<IntegrationsObservabilityConfig>
  adapter?: unknown
  connectors?: ConnectorDefinitionInput[]
  [key: string]: unknown
}

export interface IntegrationsHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message?: string
  remediation?: string
}

export interface IntegrationsQuotaReport {
  dimension: string
  limit: number | null
  used: number
  remaining: number | null
  exceeded: boolean
}

export interface IntegrationsHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  adapter: string
  adapterVersion: string
  capabilities: CapabilityId[]
  pendingMigrations: string[]
  checks: IntegrationsHealthCheck[]
  counts?: Record<string, number>
  quotas?: IntegrationsQuotaReport[]
}

export interface IntegrationsDiagnosticError {
  cause: string
  code: string
  message: string
  connectorId?: string | null
  connectionId?: string | null
  scope?: string | null
  remediation: string
  at?: string
}

export interface IntegrationsStatusReport {
  status: "healthy" | "degraded" | "unhealthy"
  capabilities: CapabilityId[]
  connections: ConnectionView[]
  connectors: Array<{
    connectorId: string
    provider: string
    enabled: boolean
    compatible: boolean
    status: Integration["status"]
    environments: string[]
  }>
  errors: IntegrationsDiagnosticError[]
  quotas: IntegrationsQuotaReport[]
  syncs: {
    total: number
    running: number
    paused: number
    failed: number
    completed: number
    recent: SyncJob[]
  }
  tokens: {
    active: number
    expired: number
    expiringSoon: number
    reconnectRequired: number
    expiring: Array<{credentialId: string; connectionId: string; expiresAt: string}>
  }
  compatibility: {
    compatible: string[]
    incompatible: string[]
  }
}

export interface IntegrationsHooks {
  vault?: {
    encrypt?(
      value: unknown,
      input: {tenantId?: string | null; purpose: string; connectionId?: string; credentialId?: string},
    ): Promise<unknown> | unknown
    decrypt?(
      value: unknown,
      input: {tenantId?: string | null; purpose: string; connectionId?: string; credentialId?: string},
    ): Promise<unknown> | unknown
    sign?(value: unknown, input?: {purpose?: string}): Promise<string> | string
  }
  compliance?: {
    evidence?(entry: {
      resourceType: string
      resourceId: string
      action: string
      decision: string
      actorId?: string | null
      tenantId?: string | null
      organizationId?: string | null
      correlationId?: string | null
      metadata?: Record<string, unknown>
    }): Promise<void> | void
    retention?(entry: {
      resourceType: string
      resourceId: string
      tenantId?: string | null
      organizationId?: string | null
    }): Promise<unknown> | unknown
  }
  notify?: {
    send?(entry: {
      type: string
      title: string
      message: string
      connectorId?: string | null
      connectionId?: string | null
      tenantId?: string | null
      organizationId?: string | null
      metadata?: Record<string, unknown>
    }): Promise<void> | void
  }
  workflow?: {
    trigger?(entry: {
      name: string
      payload: Record<string, unknown>
      tenantId?: string | null
      organizationId?: string | null
      correlationId?: string | null
    }): Promise<void> | void
  }
  agents?: {
    resources?(): unknown[]
    tools?(): unknown[]
  }
}

export interface TransportRequest {
  method: string
  url: string
  headers?: Record<string, string>
  body?: unknown
  query?: Record<string, unknown>
  connectorId?: string
  connectionId?: string
  operation?: string
  attempt?: number
  idempotencyKey?: string
}

export interface TransportResponse {
  status: number
  headers?: Record<string, string>
  data?: unknown
}

export interface IntegrationsTransport {
  request(request: TransportRequest): Promise<TransportResponse>
}

export interface OAuthAuthorizeInput {
  connectorId: string
  redirectUri: string
  scopes?: string[]
  state?: string
  nonce?: string
  codeVerifier?: string
  environment?: string
  organizationId?: string | null
  metadata?: Record<string, unknown>
}

export interface OAuthAuthorizeResult {
  connectionId: string
  connectorId: string
  url: string
  state: string
  codeChallenge: string
  codeVerifier: string
  scopes: string[]
  redirectUri: string
  expiresAt: string
}

export interface OAuthCallbackInput {
  connectorId?: string
  state: string
  code: string
  redirectUri?: string
  organizationId?: string | null
}

export interface OAuthTokenResponse {
  access_token: string
  refresh_token?: string
  token_type?: string
  expires_in?: number
  scope?: string
}

export interface ApiKeyConnectInput {
  connectorId: string
  apiKey: string
  scopes?: string[]
  environment?: string
  ownerId?: string
  organizationId?: string | null
}

export interface CredentialStoreInput {
  connectionId: string
  connectorId?: string
  kind?: Credential["kind"]
  secret: CredentialSecretInput
  scopes?: string[]
  expiresAt?: string | null
  version?: number
  metadata?: Record<string, unknown>
}

export interface CredentialRotateInput {
  credentialId?: string
  connectionId?: string
  secret: CredentialSecretInput
  scopes?: string[]
  expiresAt?: string | null
}

export interface CredentialVerificationInput {
  credentialId?: string
  connectionId?: string
  requiredScopes?: string[]
}

export interface CredentialVerificationResult {
  valid: boolean
  status: Credential["status"]
  credentialId?: string
  connectionId?: string
  scopes: string[]
  missingScopes: string[]
  expiresAt?: string | null
  expired: boolean
  reason?: string
}

export interface ClientInvokeInput {
  connectorId: string
  connectionId: string
  operation: string
  input?: unknown
  params?: Record<string, unknown>
  headers?: Record<string, string>
  method?: string
  path?: string
  idempotencyKey?: string
  organizationId?: string | null
}

export interface ClientCallResult {
  connectorId: string
  connectionId: string
  operation: string
  status: number
  data: unknown
  attempts: number
  refreshed: boolean
  requestId?: string
}

export interface ClientOperationMetadata {
  name: string
  method: string
  path: string
  description?: string
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  scopes: string[]
  idempotent: boolean
}

export interface ClientContractMetadata {
  connectorId: string
  provider: string
  version: number
  compatible: boolean
  authType: AuthType
  scopes: string[]
  operations: ClientOperationMetadata[]
  schemas: {input: JSONSchema; output: JSONSchema}
}

export interface SyncRunResult {
  job: SyncJob
  cursor: SyncCursor | null
}

export interface IntegrationsStatusOptions {
  connectionId?: string
  connectorId?: string
}
