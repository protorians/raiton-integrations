import type {CapabilityId} from "../types.ts"

export const MODEL_VERSION = 1
export const GENERATOR_VERSION = "0.1.0-beta.1"

export type EntityArtifact = "schema" | "model" | "repository" | "migration" | "adapter"
export const DEFAULT_ARTIFACTS: EntityArtifact[] = ["schema", "model", "repository", "migration", "adapter"]

export type FieldType = "uuid" | "string" | "text" | "number" | "boolean" | "timestamp" | "json" | "enum"

export interface CanonicalField {
  name: string
  type: FieldType
  nullable?: boolean
  unique?: boolean
  index?: boolean
  reference?: string
  sensitivity?: "public" | "personal" | "encrypted"
}

export interface CanonicalEntity {
  name: string
  table: string
  capability: CapabilityId
  fields: CanonicalField[]
  constraints: string[]
  indexes: string[]
  dependencies: string[]
}

export interface GenerationOptions {
  workdir: string
  orm: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"
  dialect: "postgres" | "mysql" | "sqlite"
  capabilities?: string[]
  entities?: string[]
  artifacts?: EntityArtifact[]
  tablePrefix?: string
  directory?: string
  tenantStrategy?: "row" | "schema" | "database"
  mode?: "create" | "patch"
  force?: boolean
}

export interface GeneratedFilePlan {
  path: string
  artifact: EntityArtifact
  capability: CapabilityId
  entity: string
  content: string
  hash: string
  status?: "create" | "update" | "conflict"
}

export interface GenerationPlan {
  orm: GenerationOptions["orm"]
  dialect: GenerationOptions["dialect"]
  tablePrefix: string
  directory: string
  capabilities: string[]
  entities: string[]
  files: GeneratedFilePlan[]
}

const base: CanonicalField[] = [
  {name: "id", type: "uuid", unique: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
  {name: "tenant_id", type: "uuid", nullable: true, index: true},
  {name: "organization_id", type: "uuid", nullable: true, index: true},
]

function entity(
  name: string,
  table: string,
  capability: CapabilityId,
  fields: CanonicalField[],
  options: Partial<Pick<CanonicalEntity, "constraints" | "indexes" | "dependencies">> = {},
): CanonicalEntity {
  return {
    name,
    table,
    capability,
    fields: [...base, ...fields],
    constraints: options.constraints ?? [],
    indexes: options.indexes ?? [],
    dependencies: options.dependencies ?? [],
  }
}

export const CANONICAL_ENTITIES: CanonicalEntity[] = [
  entity("Integration", "integration", "connectors", [
    {name: "connector_id", type: "string", unique: true},
    {name: "name", type: "string"},
    {name: "provider", type: "string", index: true},
    {name: "version", type: "string"},
    {name: "capabilities", type: "json"},
    {name: "auth_type", type: "enum"},
    {name: "auth", type: "json", sensitivity: "encrypted"},
    {name: "schemas", type: "json"},
    {name: "operations", type: "json"},
    {name: "scopes", type: "json"},
    {name: "environments", type: "json"},
    {name: "rate_limit", type: "json"},
    {name: "webhook_events", type: "json"},
    {name: "mappings", type: "json"},
    {name: "status", type: "enum", index: true},
    {name: "enabled", type: "boolean"},
    {name: "compatible", type: "boolean"},
    {name: "disabled_reason", type: "string", nullable: true},
    {name: "disabled_at", type: "timestamp", nullable: true},
    {name: "registered_at", type: "timestamp", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Mapping"]}),
  entity("Connection", "connection", "oauth", [
    {name: "connector_id", type: "string", index: true},
    {name: "provider", type: "string"},
    {name: "status", type: "enum", index: true},
    {name: "scopes", type: "json"},
    {name: "granted_scopes", type: "json"},
    {name: "environment", type: "enum"},
    {name: "credential_id", type: "uuid", nullable: true},
    {name: "owner_id", type: "string", nullable: true, index: true},
    {name: "last_error", type: "json", nullable: true},
    {name: "reconnect_reason", type: "string", nullable: true},
    {name: "connected_at", type: "timestamp", nullable: true},
    {name: "revoked_at", type: "timestamp", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Integration", "Credential"]}),
  entity("Credential", "credential", "credentials", [
    {name: "connection_id", type: "uuid", reference: "Connection", index: true},
    {name: "connector_id", type: "string", index: true},
    {name: "kind", type: "enum"},
    {name: "version", type: "number"},
    {name: "status", type: "enum", index: true},
    {name: "scopes", type: "json"},
    {name: "expires_at", type: "timestamp", nullable: true, index: true},
    {name: "rotated_at", type: "timestamp", nullable: true},
    {name: "revoked_at", type: "timestamp", nullable: true},
    {name: "last_used_at", type: "timestamp", nullable: true},
    {name: "encrypted", type: "json", sensitivity: "encrypted"},
    {name: "fingerprint", type: "string"},
    {name: "metadata", type: "json", nullable: true},
  ], {constraints: ["uq(connection_id, version)"], dependencies: ["Connection"]}),
  entity("SyncJob", "sync_job", "sync", [
    {name: "connector_id", type: "string", index: true},
    {name: "connection_id", type: "uuid", reference: "Connection", index: true},
    {name: "mode", type: "enum"},
    {name: "status", type: "enum", index: true},
    {name: "operation", type: "string"},
    {name: "cursor", type: "string", nullable: true},
    {name: "start_cursor", type: "string", nullable: true},
    {name: "complete_cursor", type: "string", nullable: true},
    {name: "page", type: "number"},
    {name: "pages_processed", type: "number"},
    {name: "processed", type: "number"},
    {name: "created", type: "number"},
    {name: "updated", type: "number"},
    {name: "skipped", type: "number"},
    {name: "attempts", type: "number"},
    {name: "error", type: "json", nullable: true},
    {name: "retry_at", type: "timestamp", nullable: true},
    {name: "pause_reason", type: "string", nullable: true},
    {name: "idempotency_key", type: "string", nullable: true, unique: true},
    {name: "params", type: "json", nullable: true},
    {name: "batch_size", type: "number"},
    {name: "max_pages", type: "number"},
    {name: "started_at", type: "timestamp", nullable: true},
    {name: "completed_at", type: "timestamp", nullable: true},
    {name: "failed_at", type: "timestamp", nullable: true},
    {name: "paused_at", type: "timestamp", nullable: true},
    {name: "history", type: "json"},
    {name: "metadata", type: "json", nullable: true},
  ], {indexes: ["idx_sync_job_status_connection(status, connection_id)"], dependencies: ["Connection"]}),
  entity("SyncCursor", "sync_cursor", "sync", [
    {name: "connector_id", type: "string", index: true},
    {name: "connection_id", type: "uuid", reference: "Connection", unique: true},
    {name: "position", type: "string", nullable: true},
    {name: "version", type: "number"},
    {name: "schema_version", type: "string", nullable: true},
    {name: "mode", type: "enum", nullable: true},
    {name: "last_sync_at", type: "timestamp", nullable: true},
    {name: "last_job_id", type: "uuid", nullable: true, reference: "SyncJob"},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Connection", "SyncJob"]}),
  entity("RateLimit", "rate_limit", "rate-limit", [
    {name: "scope", type: "enum"},
    {name: "connector_id", type: "string", nullable: true, index: true},
    {name: "connection_id", type: "uuid", nullable: true, index: true},
    {name: "limit", type: "number"},
    {name: "window_seconds", type: "number"},
    {name: "window_start", type: "timestamp"},
    {name: "reset_at", type: "timestamp"},
    {name: "used", type: "number"},
    {name: "remaining", type: "number"},
    {name: "backoff_until", type: "timestamp", nullable: true},
    {name: "backoff_ms", type: "number", nullable: true},
    {name: "hits", type: "number"},
    {name: "policy", type: "json"},
    {name: "queue", type: "json"},
    {name: "last_headers", type: "json", nullable: true},
  ], {constraints: ["uq(connector_id, connection_id, scope)"], dependencies: ["Integration"]}),
  entity("WebhookSubscription", "webhook_subscription", "sync", [
    {name: "connector_id", type: "string", index: true},
    {name: "connection_id", type: "uuid", nullable: true, reference: "Connection"},
    {name: "events", type: "json"},
    {name: "status", type: "enum"},
    {name: "route", type: "string", nullable: true},
    {name: "callback_url", type: "string", nullable: true},
    {name: "secret_ref", type: "string", nullable: true},
    {name: "last_delivery_at", type: "timestamp", nullable: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: ["Integration", "Connection"]}),
  entity("Mapping", "mapping", "connectors", [
    {name: "connector_id", type: "string", index: true},
    {name: "connection_id", type: "uuid", nullable: true, reference: "Connection", index: true},
    {name: "kind", type: "enum"},
    {name: "source", type: "string", nullable: true},
    {name: "target", type: "string", nullable: true},
    {name: "source_field", type: "string", nullable: true},
    {name: "target_field", type: "string", nullable: true},
    {name: "transform", type: "string", nullable: true},
    {name: "external_id", type: "string", nullable: true, index: true},
    {name: "version", type: "number", nullable: true},
    {name: "checksum", type: "string", nullable: true},
    {name: "job_id", type: "uuid", nullable: true, reference: "SyncJob"},
    {name: "applied_at", type: "timestamp", nullable: true},
    {name: "data", type: "json", nullable: true, sensitivity: "personal"},
  ], {constraints: ["uq(connection_id, kind, external_id)"], dependencies: ["Integration", "SyncJob"]}),
  entity("Audit", "audit", "foundation", [
    {name: "actor_id", type: "string", nullable: true},
    {name: "resource_type", type: "string"},
    {name: "resource_id", type: "string"},
    {name: "action", type: "string"},
    {name: "decision", type: "string"},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "request_id", type: "string", nullable: true},
    {name: "at", type: "timestamp", index: true},
    {name: "metadata", type: "json", nullable: true},
  ], {dependencies: []}),
]

export function entityForCapabilities(capabilities: string[]): CanonicalEntity[] {
  const set = new Set(capabilities)
  return CANONICAL_ENTITIES.filter(item => set.has(item.capability))
}
