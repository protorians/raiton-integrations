import {
  ClientMetadataQuery,
  DisableConnectorCommand,
  GetConnectionQuery,
  IntegrationsHealthQuery,
  InvokeClientCommand,
  ListConnectionsQuery,
  ListConnectorsQuery,
  ListSyncsQuery,
  OAuthCallbackCommand,
  ProcessRetriesCommand,
  RateLimitStatusQuery,
  RegisterConnectorCommand,
  ReplaySyncCommand,
  ResumeSyncCommand,
  RotateCredentialCommand,
  StartSyncCommand,
  SyncStatusQuery,
  VerifyCredentialQuery,
  AuthorizeOAuthCommand,
  RevokeConnectionCommand,
} from "../cqrs/contracts.ts"

export interface IntegrationsStudioResource {
  id: string
  label: string
  capability: string
  list?: unknown
  detail?: unknown
  inspect?: unknown
  actions: readonly unknown[]
  sensitive?: boolean
}

/**
 * Studio resources generated from the same CQRS contracts as REST, GraphQL,
 * MCP and CLI. No second admin UI and no second source of truth.
 */
export const INTEGRATIONS_STUDIO_RESOURCES: readonly IntegrationsStudioResource[] = [
  {
    id: "integrations-connectors",
    label: "Connecteurs",
    capability: "connectors",
    list: ListConnectorsQuery,
    actions: [RegisterConnectorCommand, DisableConnectorCommand],
  },
  {
    id: "integrations-connections",
    label: "Connexions",
    capability: "oauth",
    list: ListConnectionsQuery,
    detail: GetConnectionQuery,
    actions: [AuthorizeOAuthCommand, OAuthCallbackCommand, RevokeConnectionCommand],
    sensitive: true,
  },
  {
    id: "integrations-credentials",
    label: "Credentials",
    capability: "credentials",
    actions: [RotateCredentialCommand, VerifyCredentialQuery],
    sensitive: true,
  },
  {
    id: "integrations-clients",
    label: "Clients typés",
    capability: "clients",
    detail: ClientMetadataQuery,
    actions: [InvokeClientCommand],
  },
  {
    id: "integrations-syncs",
    label: "Synchronisations",
    capability: "sync",
    list: ListSyncsQuery,
    detail: SyncStatusQuery,
    actions: [StartSyncCommand, ResumeSyncCommand, ReplaySyncCommand],
  },
  {
    id: "integrations-rate-limits",
    label: "Rate limits",
    capability: "rate-limit",
    list: RateLimitStatusQuery,
    actions: [],
  },
  {
    id: "integrations-retries",
    label: "Retries et DLQ",
    capability: "retries",
    actions: [ProcessRetriesCommand],
  },
  {
    id: "integrations-health",
    label: "Diagnostic",
    capability: "foundation",
    detail: IntegrationsHealthQuery,
    actions: [],
  },
] as const
