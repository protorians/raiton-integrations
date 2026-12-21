import {t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const ConnectorRegisterBody = t.object({
  id: t.optional(t.string()),
  connectorId: t.optional(t.string()),
  name: t.string().min(1),
  provider: t.optional(t.string()),
  version: t.optional(t.string()),
  capabilities: t.optional(t.array(t.string())),
  operations: t.optional(t.any()),
  schemas: t.optional(t.any()),
  auth: t.optional(t.any()),
  authType: t.optional(t.string()),
  scopes: t.optional(t.array(t.string())),
  environments: t.optional(t.array(t.string())),
  rateLimit: t.optional(t.any()),
  webhookEvents: t.optional(t.array(t.string())),
  mappings: t.optional(t.any()),
  metadata: t.optional(t.any()),
  ...ctx,
})

export const ConnectorListQuery = t.object({
  enabled: t.optional(t.boolean()),
  provider: t.optional(t.string()),
  environment: t.optional(t.string()),
  status: t.optional(t.string()),
})

export const DisableConnectorBody = t.object({
  reason: t.optional(t.string()),
})

export const OAuthAuthorizeBody = t.object({
  connectorId: t.string().min(1),
  redirectUri: t.string().min(1),
  scopes: t.optional(t.array(t.string())),
  state: t.optional(t.string()),
  nonce: t.optional(t.string()),
  codeVerifier: t.optional(t.string()),
  environment: t.optional(t.string()),
  metadata: t.optional(t.any()),
  ...ctx,
})

export const OAuthCallbackBody = t.object({
  state: t.string().min(1),
  code: t.string().min(1),
  connectorId: t.optional(t.string()),
  redirectUri: t.optional(t.string()),
  organizationId: t.optional(t.string()),
})

export const ConnectionListQuery = t.object({
  connectorId: t.optional(t.string()),
  status: t.optional(t.string()),
})

export const RotateCredentialBody = t.object({
  credentialId: t.optional(t.string()),
  connectionId: t.optional(t.string()),
  secret: t.any(),
  scopes: t.optional(t.array(t.string())),
  expiresAt: t.optional(t.string()),
})

export const VerifyCredentialBody = t.object({
  credentialId: t.optional(t.string()),
  connectionId: t.optional(t.string()),
  requiredScopes: t.optional(t.array(t.string())),
})

export const ClientInvokeBody = t.object({
  connectionId: t.string().min(1),
  operation: t.string().min(1),
  input: t.optional(t.any()),
  params: t.optional(t.any()),
  headers: t.optional(t.any()),
  method: t.optional(t.string()),
  path: t.optional(t.string()),
  idempotencyKey: t.optional(t.string()),
  organizationId: t.optional(t.string()),
})

export const StartSyncBody = t.object({
  connectorId: t.string().min(1),
  connectionId: t.string().min(1),
  mode: t.optional(t.string()),
  operation: t.optional(t.string()),
  params: t.optional(t.any()),
  batchSize: t.optional(t.number()),
  maxPages: t.optional(t.number()),
  idempotencyKey: t.optional(t.string()),
  cursor: t.optional(t.string()),
  organizationId: t.optional(t.string()),
})

export const ResumeSyncBody = t.object({})
export const ReplaySyncBody = t.object({})
export const SyncListQuery = t.object({
  connectorId: t.optional(t.string()),
  connectionId: t.optional(t.string()),
  status: t.optional(t.string()),
  mode: t.optional(t.string()),
  limit: t.optional(t.number()),
  offset: t.optional(t.number()),
})

export const RateLimitQuery = t.object({
  connectorId: t.optional(t.string()),
  connectionId: t.optional(t.string()),
})

export const ProcessRetriesBody = t.object({
  entryId: t.optional(t.string()),
  limit: t.optional(t.number()),
})

export const View = t.any()
export const RequestContextSchema = t.object(ctx)

export const ConnectorOutput = t.object({
  id: t.string(),
  connectorId: t.string(),
  name: t.string(),
  provider: t.string(),
  version: t.string(),
  authType: t.string(),
  scopes: t.array(t.string()),
  environments: t.array(t.string()),
  status: t.string(),
  enabled: t.boolean(),
  compatible: t.boolean(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const ConnectionOutput = t.object({
  id: t.string(),
  connectorId: t.string(),
  provider: t.string(),
  status: t.string(),
  scopes: t.array(t.string()),
  grantedScopes: t.array(t.string()),
  environment: t.string(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const CredentialOutput = t.object({
  id: t.string(),
  connectionId: t.string(),
  connectorId: t.string(),
  kind: t.string(),
  version: t.number(),
  status: t.string(),
  scopes: t.array(t.string()),
  fingerprint: t.string(),
  hasAccessToken: t.boolean(),
  hasRefreshToken: t.boolean(),
  hasApiKey: t.boolean(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const SyncJobOutput = t.object({
  id: t.string(),
  connectorId: t.string(),
  connectionId: t.string(),
  mode: t.string(),
  status: t.string(),
  cursor: t.optional(t.string()),
  processed: t.number(),
  created: t.number(),
  updated: t.number(),
  skipped: t.number(),
  attempts: t.number(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const HealthOutput = t.object({
  status: t.string(),
  adapter: t.string(),
  adapterVersion: t.string(),
  capabilities: t.array(t.string()),
  pendingMigrations: t.array(t.string()),
  checks: t.array(t.any()),
})

export interface IntegrationsHttpContract {
  method: "GET" | "POST" | "DELETE"
  path: string
  scopes: readonly string[]
  body?: unknown
  output?: unknown
}

export const INTEGRATIONS_HTTP_CONTRACTS = {
  health: {method: "GET", path: "/integrations/health", scopes: ["integrations:read"], output: HealthOutput},
  status: {method: "GET", path: "/integrations/status", scopes: ["integrations:read"], output: View},
  registerConnector: {method: "POST", path: "/integrations/connectors", scopes: ["integrations:write"], body: ConnectorRegisterBody, output: ConnectorOutput},
  listConnectors: {method: "GET", path: "/integrations/connectors", scopes: ["integrations:read"], output: t.array(ConnectorOutput)},
  disableConnector: {method: "POST", path: "/integrations/connectors/:id/disable", scopes: ["integrations:write"], body: DisableConnectorBody, output: ConnectorOutput},
  authorizeOAuth: {method: "POST", path: "/integrations/oauth/authorize", scopes: ["integrations:connect"], body: OAuthAuthorizeBody, output: View},
  oauthCallback: {method: "POST", path: "/integrations/oauth/callback", scopes: ["integrations:connect"], body: OAuthCallbackBody, output: View},
  revokeConnection: {method: "POST", path: "/integrations/connections/:id/revoke", scopes: ["integrations:connect"], output: ConnectionOutput},
  listConnections: {method: "GET", path: "/integrations/connections", scopes: ["integrations:read"], output: t.array(ConnectionOutput)},
  getConnection: {method: "GET", path: "/integrations/connections/:id", scopes: ["integrations:read"], output: ConnectionOutput},
  rotateCredential: {method: "POST", path: "/integrations/credentials/:id/rotate", scopes: ["integrations:write"], body: RotateCredentialBody, output: CredentialOutput},
  verifyCredential: {method: "POST", path: "/integrations/credentials/verify", scopes: ["integrations:read"], body: VerifyCredentialBody, output: View},
  invokeClient: {method: "POST", path: "/integrations/clients/:connectorId/invoke", scopes: ["integrations:write"], body: ClientInvokeBody, output: View},
  clientMetadata: {method: "GET", path: "/integrations/clients/:connectorId/metadata", scopes: ["integrations:read"], output: View},
  startSync: {method: "POST", path: "/integrations/sync", scopes: ["integrations:sync"], body: StartSyncBody, output: View},
  listSyncs: {method: "GET", path: "/integrations/sync", scopes: ["integrations:read"], output: View},
  syncStatus: {method: "GET", path: "/integrations/sync/:id", scopes: ["integrations:read"], output: View},
  resumeSync: {method: "POST", path: "/integrations/sync/:id/resume", scopes: ["integrations:sync"], body: ResumeSyncBody, output: View},
  replaySync: {method: "POST", path: "/integrations/sync/:id/replay", scopes: ["integrations:sync"], body: ReplaySyncBody, output: View},
  rateLimits: {method: "GET", path: "/integrations/rate-limits", scopes: ["integrations:read"], output: View},
  processRetries: {method: "POST", path: "/integrations/retries/process", scopes: ["integrations:write"], body: ProcessRetriesBody, output: View},
} as const satisfies Record<string, IntegrationsHttpContract>
