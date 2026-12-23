import "reflect-metadata"
import {Every, Hookable, Scheduler} from "raiton/framework"
import {Process, Processor, QUEUE_PROCESSOR_METADATA} from "raiton/queues"
import type {ProcessorMetadataInterface} from "raiton/types"
import {IntegrationsRuntime} from "./kernel.ts"
import type {IntegrationsModuleConfig} from "./types.ts"

export interface IntegrationsJobDefinition {
  name: string
  queue: string
  capability: "oauth" | "credentials" | "sync" | "retries" | "rate-limit" | "clients" | "connectors"
  description: string
  deduplicationKey: string
  retry: {attempts: number; backoffMs: number; multiplier?: number; jitter?: number}
  dlq: boolean
  timeoutMs: number
  schedule: string | null
}

/**
 * Job descriptors consumed by the host Raiton queue. The module never
 * implements a queue: it declares names, deduplication keys, retry policy and
 * DLQ semantics, and the host applies its outbox and retry policy.
 */
export const INTEGRATIONS_JOBS: readonly IntegrationsJobDefinition[] = [
  {
    name: "integrations.token.refresh",
    queue: "integrations-oauth",
    capability: "oauth",
    description: "Rafraîchit les tokens expirant et marque à reconnecter en cas de refus.",
    deduplicationKey: "integrations:token:refresh:{tenantId}:{connectionId}",
    retry: {attempts: 3, backoffMs: 30_000, multiplier: 2, jitter: 0.2},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/5 * * * *",
  },
  {
    name: "integrations.sync.page",
    queue: "integrations-sync",
    capability: "sync",
    description: "Traite la page suivante d'une synchronisation en conservant son curseur.",
    deduplicationKey: "integrations:sync:{jobId}:{page}",
    retry: {attempts: 5, backoffMs: 5_000, multiplier: 2, jitter: 0.2},
    dlq: true,
    timeoutMs: 120_000,
    schedule: null,
  },
  {
    name: "integrations.retry.dlq",
    queue: "integrations-retries",
    capability: "retries",
    description: "Rejoue ou acquitte les entrées de la DLQ après la fenêtre de backoff.",
    deduplicationKey: "integrations:retry:dlq:{tenantId}:{entryId}",
    retry: {attempts: 3, backoffMs: 60_000, multiplier: 2, jitter: 0},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/10 * * * *",
  },
  {
    name: "integrations.webhook.drain",
    queue: "integrations-webhooks",
    capability: "sync",
    description: "Applique dans l'ordre les webhooks mis en file pendant une synchronisation.",
    deduplicationKey: "integrations:webhook:drain:{tenantId}:{connectionId}",
    retry: {attempts: 3, backoffMs: 10_000, multiplier: 2, jitter: 0.1},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/1 * * * *",
  },
  {
    name: "integrations.quota.reset",
    queue: "integrations-rate-limit",
    capability: "rate-limit",
    description: "Réinitialise les fenêtres de quota expirées et expose les métriques.",
    deduplicationKey: "integrations:quota:reset:{tenantId}:{window}",
    retry: {attempts: 2, backoffMs: 15_000, multiplier: 2, jitter: 0},
    dlq: false,
    timeoutMs: 30_000,
    schedule: "0 * * * *",
  },
  {
    name: "integrations.circuit.probe",
    queue: "integrations-retries",
    capability: "retries",
    description: "Sonde les circuits half-open et referme ceux qui répondent correctement.",
    deduplicationKey: "integrations:circuit:probe:{tenantId}:{circuitKey}",
    retry: {attempts: 2, backoffMs: 15_000, multiplier: 2, jitter: 0},
    dlq: false,
    timeoutMs: 30_000,
    schedule: "*/1 * * * *",
  },
]

export interface IntegrationsJobPlan {
  jobs: IntegrationsJobDefinition[]
  queues: string[]
  deduplicationKeys: string[]
  dlq: boolean
  outbox: boolean
}

export function planIntegrationsJobs(config: Pick<IntegrationsModuleConfig, "capabilities">): IntegrationsJobPlan {
  const enabled = new Set(config.capabilities)
  const seen = new Set<string>()
  const jobs = INTEGRATIONS_JOBS
    .filter(job => enabled.has(job.capability) && !seen.has(job.name) && Boolean(seen.add(job.name)))
    .map(job => ({...job, retry: {...job.retry}}))
  return {
    jobs,
    queues: [...new Set(jobs.map(job => job.queue))],
    deduplicationKeys: jobs.map(job => job.deduplicationKey),
    dlq: jobs.some(job => job.dlq),
    outbox: enabled.has("sync") || enabled.has("oauth") || enabled.has("credentials"),
  }
}

function ProcessCompat(name: string) {
  return (target: any, propertyKey: string): void => {
    const construct = target.constructor
    let metadata = Reflect.getMetadata(QUEUE_PROCESSOR_METADATA, construct) as ProcessorMetadataInterface | undefined
    if (!metadata) {
      metadata = {name: construct.name, queue: "default", processes: [], events: []}
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, construct)
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, target)
    }
    metadata.processes.push({name, propertyKey, options: {}})
  }
}

@Hookable()
@Scheduler({name: "raiton-integrations-maintenance"})
export class IntegrationsMaintenanceScheduler {
  @Every("1m", {name: "integrations:token-refresh"})
  async refreshTokens(): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("oauth")) return
    const connections = await kernel.adapter.connections.findMany({status: "active"})
    const horizon = kernel.now() + 60_000
    for (const connection of connections) {
      const credential = await kernel.credentials.latestForConnectionInternal(connection.id, {
        tenantId: connection.tenantId ?? null,
        organizationId: connection.organizationId ?? null,
      })
      if (!credential?.expiresAt) continue
      if (Date.parse(credential.expiresAt) > horizon) continue
      try {
        await kernel.oauth.refresh(connection.id, {
          tenantId: connection.tenantId ?? null,
          organizationId: connection.organizationId ?? null,
          actorId: "scheduler",
        })
      } catch {
        // Reconnect-required transitions and notifications are emitted by oauth.refresh.
      }
    }
  }

  @Every("1m", {name: "integrations:quota-reset"})
  async resetWindows(): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("rate-limit")) return
    const records = await kernel.adapter.rateLimits.findMany()
    const now = kernel.now()
    for (const record of records) {
      if (Date.parse(record.resetAt) > now) continue
      await kernel.rateLimits.reset(record.connectorId ?? "", record.connectionId ?? null, {
        tenantId: record.tenantId ?? null,
        organizationId: record.organizationId ?? null,
        actorId: "scheduler",
      })
    }
  }

  @Every("5m", {name: "integrations:circuit-probe"})
  async probeCircuits(): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("retries")) return
    for (const circuit of kernel.retries.circuits()) {
      if (circuit.state !== "open") continue
      kernel.retries.circuitState(circuit.key)
    }
  }
}

@Hookable()
@Processor("integrations-sync", {concurrency: 5, timeoutMs: 120_000})
export class IntegrationsSyncProcessor {
  @ProcessCompat("sync-page")
  async page(job: any): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("sync")) return
    if (!job?.data?.jobId) return
    await kernel.sync.resume(job.data.jobId, {
      actorId: job.data.actorId ?? "queue",
      tenantId: job.data.tenantId ?? null,
      organizationId: job.data.organizationId ?? null,
      correlationId: job.data.correlationId ?? null,
    })
  }
}

@Hookable()
@Processor("integrations-webhooks", {concurrency: 5, timeoutMs: 60_000})
export class IntegrationsWebhookProcessor {
  @ProcessCompat("webhook-drain")
  async drain(job: any): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("sync")) return
    if (!job?.data?.connectionId) return
    await kernel.sync.drainWebhooks(job.data.connectionId, {
      actorId: job.data.actorId ?? "queue",
      tenantId: job.data.tenantId ?? null,
      organizationId: job.data.organizationId ?? null,
      correlationId: job.data.correlationId ?? null,
    })
  }
}

@Hookable()
@Processor("integrations-retries", {concurrency: 3, timeoutMs: 60_000})
export class IntegrationsRetryProcessor {
  @ProcessCompat("retry-dlq")
  async process(job: any): Promise<void> {
    const kernel = IntegrationsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("retries")) return
    await kernel.retries.processDlq({entryId: job?.data?.entryId, limit: job?.data?.limit}, {
      actorId: job?.data?.actorId ?? "queue",
      tenantId: job?.data?.tenantId ?? null,
      organizationId: job?.data?.organizationId ?? null,
    })
  }
}

export const INTEGRATIONS_QUEUE_NAMES = [
  "integrations-oauth",
  "integrations-sync",
  "integrations-retries",
  "integrations-webhooks",
  "integrations-rate-limit",
] as const

export type IntegrationsProcessDecorator = ReturnType<typeof Process>
