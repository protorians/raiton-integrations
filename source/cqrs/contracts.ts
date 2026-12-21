import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
  requestId: t.optional(t.string()),
}

export const RegisterConnectorCommand = defineCommand({
  name: "integrations.connector.register",
  version: 1,
  description: "Déclarer un connecteur avec ses schémas, scopes, rate-limits et environnements.",
  payload: t.object({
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
  }),
})

export const ListConnectorsQuery = defineQuery({
  name: "integrations.connector.list",
  version: 1,
  payload: t.object({
    enabled: t.optional(t.boolean()),
    provider: t.optional(t.string()),
    environment: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const DisableConnectorCommand = defineCommand({
  name: "integrations.connector.disable",
  version: 1,
  payload: t.object({
    connectorId: t.string().min(1),
    reason: t.optional(t.string()),
    ...ctx,
  }),
})

export const AuthorizeOAuthCommand = defineCommand({
  name: "integrations.oauth.authorize",
  version: 1,
  description: "Construire l'URL d'autorisation OAuth2/OIDC avec état et PKCE.",
  payload: t.object({
    connectorId: t.string().min(1),
    redirectUri: t.string().min(1),
    scopes: t.optional(t.array(t.string())),
    state: t.optional(t.string()),
    nonce: t.optional(t.string()),
    codeVerifier: t.optional(t.string()),
    environment: t.optional(t.string()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const OAuthCallbackCommand = defineCommand({
  name: "integrations.oauth.callback",
  version: 1,
  description: "Valider l'état OAuth, échanger le code et stocker le credential chiffré.",
  payload: t.object({
    state: t.string().min(1),
    code: t.string().min(1),
    connectorId: t.optional(t.string()),
    redirectUri: t.optional(t.string()),
    ...ctx,
  }),
})

export const RevokeConnectionCommand = defineCommand({
  name: "integrations.oauth.revoke",
  version: 1,
  payload: t.object({
    connectionId: t.string().min(1),
    ...ctx,
  }),
})

export const ListConnectionsQuery = defineQuery({
  name: "integrations.connection.list",
  version: 1,
  payload: t.object({
    connectorId: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const GetConnectionQuery = defineQuery({
  name: "integrations.connection.get",
  version: 1,
  payload: t.object({connectionId: t.string().min(1), ...ctx}),
})

export const RotateCredentialCommand = defineCommand({
  name: "integrations.credential.rotate",
  version: 1,
  description: "Faire tourner un credential : nouveau secret actif, ancien révoqué.",
  payload: t.object({
    credentialId: t.optional(t.string()),
    connectionId: t.optional(t.string()),
    secret: t.any(),
    scopes: t.optional(t.array(t.string())),
    expiresAt: t.optional(t.string()),
    ...ctx,
  }),
})

export const VerifyCredentialQuery = defineQuery({
  name: "integrations.credential.verify",
  version: 1,
  payload: t.object({
    credentialId: t.optional(t.string()),
    connectionId: t.optional(t.string()),
    requiredScopes: t.optional(t.array(t.string())),
    ...ctx,
  }),
})

export const InvokeClientCommand = defineCommand({
  name: "integrations.client.invoke",
  version: 1,
  description: "Invoquer une opération de connecteur via le client typé.",
  payload: t.object({
    connectorId: t.string().min(1),
    connectionId: t.string().min(1),
    operation: t.string().min(1),
    input: t.optional(t.any()),
    params: t.optional(t.any()),
    headers: t.optional(t.any()),
    method: t.optional(t.string()),
    path: t.optional(t.string()),
    idempotencyKey: t.optional(t.string()),
    ...ctx,
  }),
})

export const ClientMetadataQuery = defineQuery({
  name: "integrations.client.metadata",
  version: 1,
  payload: t.object({connectorId: t.string().min(1), ...ctx}),
})

export const StartSyncCommand = defineCommand({
  name: "integrations.sync.start",
  version: 1,
  description: "Démarrer une synchronisation complète ou incrémentale.",
  payload: t.object({
    connectorId: t.string().min(1),
    connectionId: t.string().min(1),
    mode: t.optional(t.string()),
    operation: t.optional(t.string()),
    params: t.optional(t.any()),
    batchSize: t.optional(t.number()),
    maxPages: t.optional(t.number()),
    idempotencyKey: t.optional(t.string()),
    cursor: t.optional(t.string()),
    ...ctx,
  }),
})

export const ResumeSyncCommand = defineCommand({
  name: "integrations.sync.resume",
  version: 1,
  payload: t.object({jobId: t.string().min(1), ...ctx}),
})

export const ReplaySyncCommand = defineCommand({
  name: "integrations.sync.replay",
  version: 1,
  payload: t.object({jobId: t.string().min(1), ...ctx}),
})

export const SyncStatusQuery = defineQuery({
  name: "integrations.sync.status",
  version: 1,
  payload: t.object({jobId: t.string().min(1), ...ctx}),
})

export const ListSyncsQuery = defineQuery({
  name: "integrations.sync.list",
  version: 1,
  payload: t.object({
    connectorId: t.optional(t.string()),
    connectionId: t.optional(t.string()),
    status: t.optional(t.string()),
    mode: t.optional(t.string()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    ...ctx,
  }),
})

export const RateLimitStatusQuery = defineQuery({
  name: "integrations.rate-limit.status",
  version: 1,
  payload: t.object({
    connectorId: t.optional(t.string()),
    connectionId: t.optional(t.string()),
    ...ctx,
  }),
})

export const ProcessRetriesCommand = defineCommand({
  name: "integrations.retry.process",
  version: 1,
  description: "Traiter la DLQ des retries épuisés.",
  payload: t.object({
    entryId: t.optional(t.string()),
    limit: t.optional(t.number()),
    ...ctx,
  }),
})

export const ProcessDlqCommand = ProcessRetriesCommand

export const IntegrationsHealthQuery = defineQuery({
  name: "integrations.health",
  version: 1,
  payload: t.object({...ctx}),
})

export const INTEGRATIONS_CQRS_CONTRACTS = [
  RegisterConnectorCommand,
  ListConnectorsQuery,
  DisableConnectorCommand,
  AuthorizeOAuthCommand,
  OAuthCallbackCommand,
  RevokeConnectionCommand,
  ListConnectionsQuery,
  GetConnectionQuery,
  RotateCredentialCommand,
  VerifyCredentialQuery,
  InvokeClientCommand,
  ClientMetadataQuery,
  StartSyncCommand,
  ResumeSyncCommand,
  ReplaySyncCommand,
  SyncStatusQuery,
  ListSyncsQuery,
  RateLimitStatusQuery,
  ProcessRetriesCommand,
  IntegrationsHealthQuery,
] as const
