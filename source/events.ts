import {defineEvent, t} from "raiton/contracts"
import type {EventListener, PublishedIntegrationsEvent} from "./events.types.ts"

export type {EventListener, PublishedIntegrationsEvent}

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.string()),
  actorId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const IntegrationsInstallationCompleted = defineEvent({
  name: "integrations.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const IntegrationsStarted = defineEvent({
  name: "integrations.started",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const IntegrationsConnectorRegistered = defineEvent({
  name: "integrations.connector.registered",
  version: 1,
  payload: t.object({
    ...envelope,
    connectorId: t.string(),
    provider: t.string(),
    authType: t.string(),
  }),
})

export const IntegrationsConnectorDisabled = defineEvent({
  name: "integrations.connector.disabled",
  version: 1,
  payload: t.object({
    ...envelope,
    connectorId: t.string(),
    reason: t.optional(t.string()),
  }),
})

export const IntegrationsConnectionCreated = defineEvent({
  name: "integrations.connection.created",
  version: 1,
  payload: t.object({
    ...envelope,
    connectionId: t.string(),
    connectorId: t.string(),
    status: t.string(),
  }),
})

export const IntegrationsConnectionActivated = defineEvent({
  name: "integrations.connection.activated",
  version: 1,
  payload: t.object({
    ...envelope,
    connectionId: t.string(),
    connectorId: t.string(),
    scopes: t.array(t.string()),
  }),
})

export const IntegrationsConnectionError = defineEvent({
  name: "integrations.connection.error",
  version: 1,
  payload: t.object({
    ...envelope,
    connectionId: t.string(),
    connectorId: t.string(),
    errorCode: t.string(),
    status: t.string(),
    reconnectRequired: t.optional(t.boolean()),
  }),
})

export const IntegrationsConnectionRevoked = defineEvent({
  name: "integrations.connection.revoked",
  version: 1,
  payload: t.object({
    ...envelope,
    connectionId: t.string(),
    connectorId: t.string(),
  }),
})

export const IntegrationsCredentialRotated = defineEvent({
  name: "integrations.credential.rotated",
  version: 1,
  payload: t.object({
    ...envelope,
    credentialId: t.string(),
    connectionId: t.string(),
    version: t.number(),
    revokedCredentialId: t.optional(t.string()),
  }),
})

export const IntegrationsSyncStarted = defineEvent({
  name: "integrations.sync.started",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    connectorId: t.string(),
    connectionId: t.string(),
    mode: t.string(),
  }),
})

export const IntegrationsSyncCompleted = defineEvent({
  name: "integrations.sync.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    connectorId: t.string(),
    connectionId: t.string(),
    processed: t.number(),
    created: t.number(),
    updated: t.number(),
    skipped: t.number(),
    cursor: t.optional(t.string()),
  }),
})

export const IntegrationsSyncFailed = defineEvent({
  name: "integrations.sync.failed",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    connectorId: t.string(),
    connectionId: t.string(),
    errorCode: t.string(),
    status: t.string(),
    retryable: t.optional(t.boolean()),
  }),
})

export const IntegrationsSyncResumed = defineEvent({
  name: "integrations.sync.resumed",
  version: 1,
  payload: t.object({
    ...envelope,
    jobId: t.string(),
    connectorId: t.string(),
    connectionId: t.string(),
    cursor: t.optional(t.string()),
  }),
})

export const IntegrationsRateLimitHit = defineEvent({
  name: "integrations.rate-limit.hit",
  version: 1,
  payload: t.object({
    ...envelope,
    connectorId: t.string(),
    connectionId: t.optional(t.string()),
    scope: t.string(),
    retryAfterMs: t.number(),
    limit: t.number(),
    windowSeconds: t.number(),
  }),
})

export const IntegrationsCircuitOpened = defineEvent({
  name: "integrations.circuit.opened",
  version: 1,
  payload: t.object({
    ...envelope,
    circuitKey: t.string(),
    connectorId: t.optional(t.string()),
    failures: t.number(),
    openUntil: t.string(),
  }),
})

export const IntegrationsSchemaDriftDetected = defineEvent({
  name: "integrations.schema-drift.detected",
  version: 1,
  payload: t.object({
    ...envelope,
    connectorId: t.string(),
    operation: t.string(),
    issueCount: t.number(),
    issues: t.array(t.string()),
  }),
})

export const IntegrationsAuditRecorded = defineEvent({
  name: "integrations.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    resourceType: t.string(),
    resourceId: t.string(),
    action: t.string(),
    decision: t.string(),
  }),
})

export const INTEGRATIONS_EVENTS = {
  InstallationCompleted: IntegrationsInstallationCompleted,
  Started: IntegrationsStarted,
  ConnectorRegistered: IntegrationsConnectorRegistered,
  ConnectorDisabled: IntegrationsConnectorDisabled,
  ConnectionCreated: IntegrationsConnectionCreated,
  ConnectionActivated: IntegrationsConnectionActivated,
  ConnectionError: IntegrationsConnectionError,
  ConnectionRevoked: IntegrationsConnectionRevoked,
  CredentialRotated: IntegrationsCredentialRotated,
  SyncStarted: IntegrationsSyncStarted,
  SyncCompleted: IntegrationsSyncCompleted,
  SyncFailed: IntegrationsSyncFailed,
  SyncResumed: IntegrationsSyncResumed,
  RateLimitHit: IntegrationsRateLimitHit,
  CircuitOpened: IntegrationsCircuitOpened,
  SchemaDriftDetected: IntegrationsSchemaDriftDetected,
  AuditRecorded: IntegrationsAuditRecorded,
} as const

// Short aliases matching the lifecycle event names used in the specification.
export const InstallationCompleted = IntegrationsInstallationCompleted
export const Started = IntegrationsStarted
export const ConnectorRegistered = IntegrationsConnectorRegistered
export const ConnectorDisabled = IntegrationsConnectorDisabled
export const ConnectionCreated = IntegrationsConnectionCreated
export const ConnectionActivated = IntegrationsConnectionActivated
export const ConnectionError = IntegrationsConnectionError
export const ConnectionRevoked = IntegrationsConnectionRevoked
export const CredentialRotated = IntegrationsCredentialRotated
export const SyncStarted = IntegrationsSyncStarted
export const SyncCompleted = IntegrationsSyncCompleted
export const SyncFailed = IntegrationsSyncFailed
export const SyncResumed = IntegrationsSyncResumed
export const RateLimitHit = IntegrationsRateLimitHit
export const CircuitOpened = IntegrationsCircuitOpened
export const SchemaDriftDetected = IntegrationsSchemaDriftDetected
export const AuditRecorded = IntegrationsAuditRecorded

/**
 * Lifecycle event publisher. It publishes typed, timestamped envelopes to
 * local subscribers and never fails when no listener is registered. An
 * optional host publisher (for example Raiton's EventBus) receives the same
 * contract definition and sanitized payload.
 */
export class IntegrationsEventPublisher {
  private readonly listeners = new Set<EventListener>()
  private readonly history: PublishedIntegrationsEvent[] = []
  private host?: (definition: any, payload: any, metadata: any) => Promise<unknown>

  constructor(host?: (definition: any, payload: any, metadata: any) => Promise<unknown>, private readonly now: () => number = () => Date.now()) {
    this.host = host
  }

  setHost(host: ((definition: any, payload: any, metadata: any) => Promise<unknown>) | undefined): this {
    this.host = host
    return this
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  published(): PublishedIntegrationsEvent[] {
    return this.history.map(event => structuredClone(event))
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    metadata: {
      actorId?: string | null
      tenantId?: string | null
      organizationId?: string | null
      correlationId?: string | null
    } = {},
  ): Promise<PublishedIntegrationsEvent> {
    const occurredAt = typeof payload.occurredAt === "string"
      ? payload.occurredAt
      : new Date(this.now()).toISOString()
    const safePayload = sanitizeSecrets({...payload, occurredAt}) as Record<string, unknown>
    const event: PublishedIntegrationsEvent = {
      name: definition.name,
      version: definition.version ?? 1,
      occurredAt,
      payload: safePayload,
      metadata: {...metadata},
    }
    this.history.push(event)
    for (const listener of this.listeners) {
      try {
        await listener(event)
      } catch {
        // A failing consumer never breaks an integration transition.
      }
    }
    if (this.host) {
      try {
        await this.host(definition, event.payload, metadata)
      } catch {
        // The host bus outage is retried by the host; local consistency remains.
      }
    }
    return event
  }
}

const SECRET_EXACT = new Set([
  "code",
  "authcode",
  "authorization",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "secret",
  "clientsecret",
  "apikey",
  "password",
  "passwd",
  "pin",
  "cookie",
  "credential",
  "credentials",
  "ciphertext",
  "encrypted",
  "codeverifier",
  "setcookie",
])

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "")
}

export function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key)
  if (normalized.endsWith("id") || normalized.endsWith("ids")) return false
  if (SECRET_EXACT.has(normalized)) return true
  return normalized.includes("token")
    || normalized.includes("secret")
    || normalized.includes("password")
    || normalized.includes("credential")
    || normalized.includes("apikey")
    || normalized.includes("authorization")
    || normalized.includes("ciphertext")
}

export function sanitizeSecrets<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => sanitizeSecrets(item)) as unknown as T
  if (typeof value !== "object") return value
  if (value instanceof Date) return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSecretKey(key)) output[key] = "[redacted]"
    else output[key] = sanitizeSecrets(entry)
  }
  return output as T
}
