import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import {sanitizeSecrets} from "../events.ts"
import {isPlainObject, safeErrorMessage, sha256Hex} from "./shared.ts"
import type {
  Connection,
  Integration,
  IntegrationsContext,
  Mapping,
  SyncCursor,
  SyncError,
  SyncHistoryEntry,
  SyncJob,
  SyncJobInput,
  SyncMode,
  SyncRunResult,
  WebhookEventInput,
  WebhookEventRecord,
  WebhookSubscription,
} from "../types.ts"

function extractPage(data: unknown): {items: unknown[]; nextCursor: string | null} {
  if (Array.isArray(data)) return {items: data, nextCursor: null}
  if (!isPlainObject(data)) return {items: [], nextCursor: null}
  const items = Array.isArray(data.items)
    ? data.items
    : Array.isArray(data.records)
      ? data.records
      : Array.isArray(data.data)
        ? data.data
        : []
  const rawCursor = data.nextCursor ?? data.next_cursor ?? data.cursor ?? data.next ?? null
  const nextCursor = rawCursor === null || rawCursor === undefined || rawCursor === ""
    ? null
    : String(rawCursor)
  return {items, nextCursor}
}

function externalIdOf(item: unknown, index: number): string {
  if (isPlainObject(item)) {
    for (const key of ["id", "externalId", "external_id", "key", "slug"]) {
      if (item[key] !== undefined && item[key] !== null && String(item[key]).length) return String(item[key])
    }
  }
  return `anon_${sha256Hex(`${JSON.stringify(item ?? null)}:${index}`).slice(0, 16)}`
}

function versionOf(item: unknown): number {
  if (isPlainObject(item)) {
    const numeric = Number(item.version)
    if (Number.isFinite(numeric) && numeric > 0) return numeric
    if (typeof item.updatedAt === "string") {
      const parsed = Date.parse(item.updatedAt)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return 0
}

export class SyncService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("sync")
  }

  private scopedContext(ctx: IntegrationsContext, organizationId?: string | null): IntegrationsContext {
    if (organizationId === undefined || organizationId === null) return ctx
    return {...ctx, organizationId}
  }

  private async findJob(jobId: string, ctx: IntegrationsContext): Promise<SyncJob | null> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const job = await this.kernel.adapter.syncJobs.findById(jobId)
    if (!job) return null
    if ((job.tenantId ?? null) !== tenantId) return null
    if ((job.organizationId ?? null) !== organizationId) return null
    return job
  }

  private async requireJob(jobId: string, ctx: IntegrationsContext): Promise<SyncJob> {
    const job = await this.findJob(jobId, ctx)
    if (!job) throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_NOT_FOUND, {jobId})
    return job
  }

  private async scopedJobs(ctx: IntegrationsContext): Promise<SyncJob[]> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.syncJobs.findMany()
    return records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
  }

  private async activeJobForConnection(connectionId: string, ctx: IntegrationsContext, excludeJobId?: string): Promise<SyncJob | null> {
    const jobs = await this.scopedJobs(ctx)
    return jobs.find(job =>
      job.connectionId === connectionId
      && job.id !== excludeJobId
      && (job.status === "running" || job.status === "paused"),
    ) ?? null
  }

  async findCursorInternal(connectionId: string, ctx: IntegrationsContext): Promise<SyncCursor | null> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.syncCursors.findMany({connectionId})
    const scoped = records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    return scoped.sort((left, right) => right.version - left.version)[0] ?? null
  }

  async getCursor(connectionId: string, ctx: IntegrationsContext = {}): Promise<SyncCursor | null> {
    this.assert()
    return this.findCursorInternal(connectionId, ctx)
  }

  private async upsertCursor(job: SyncJob, connector: Integration, ctx: IntegrationsContext): Promise<SyncCursor> {
    const existing = await this.findCursorInternal(job.connectionId, ctx)
    const now = this.kernel.iso()
    const position = job.cursor ?? existing?.position ?? null
    const version = (existing?.version ?? 0) + 1
    if (existing) {
      return (await this.kernel.adapter.syncCursors.update(existing.id, {
        position,
        version,
        schemaVersion: connector.version,
        mode: job.mode,
        lastSyncAt: now,
        lastJobId: job.id,
      }))!
    }
    return this.kernel.adapter.syncCursors.create({
      connectorId: job.connectorId,
      connectionId: job.connectionId,
      position,
      version,
      schemaVersion: connector.version,
      mode: job.mode,
      lastSyncAt: now,
      lastJobId: job.id,
      tenantId: job.tenantId ?? null,
      organizationId: job.organizationId ?? null,
    })
  }

  private async applyItems(
    job: SyncJob,
    items: unknown[],
    ctx: IntegrationsContext,
  ): Promise<{created: number; updated: number; skipped: number}> {
    let created = 0
    let updated = 0
    let skipped = 0
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const now = this.kernel.iso()
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      const externalId = externalIdOf(item, index)
      const checksum = sha256Hex(JSON.stringify(item ?? null))
      const version = versionOf(item)
      const candidates = await this.kernel.adapter.mappings.findMany({
        connectionId: job.connectionId,
        kind: "record",
        externalId,
      })
      const existing = candidates.find(mapping =>
        (mapping.tenantId ?? null) === tenantId && (mapping.organizationId ?? null) === organizationId,
      )
      if (existing) {
        if (existing.checksum === checksum || version < (existing.version ?? 0)) {
          skipped += 1
          continue
        }
        await this.kernel.adapter.mappings.update(existing.id, {
          version,
          checksum,
          jobId: job.id,
          appliedAt: now,
          data: sanitizeSecrets(item ?? null),
        })
        updated += 1
        continue
      }
      await this.kernel.adapter.mappings.create({
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        kind: "record",
        source: "provider",
        target: "sync-record",
        externalId,
        version,
        checksum,
        jobId: job.id,
        appliedAt: now,
        data: sanitizeSecrets(item ?? null),
        tenantId,
        organizationId,
      } satisfies Omit<Mapping, "id" | "createdAt" | "updatedAt">)
      created += 1
    }
    return {created, updated, skipped}
  }

  private errorInfo(error: unknown, connectorId: string, connectionId: string, ctx: IntegrationsContext): SyncError {
    const now = this.kernel.iso()
    if (isIntegrationsError(error)) {
      const details = error.details ?? {}
      return {
        code: error.code,
        message: error.message,
        cause: typeof (details as any).cause === "string" ? (details as any).cause : error.code,
        connectorId,
        connectionId,
        scope: typeof (details as any).scope === "string" ? (details as any).scope : "sync",
        remediation: "Relancez ou rejouez la synchronisation via integrations.sync.",
        retryable: error.code === INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE.code
          || error.code === INTEGRATIONS_ERRORS.RATE_LIMITED.code,
        at: now,
      }
    }
    return {
      code: INTEGRATIONS_ERRORS.SYNC_FAILED.code,
      message: INTEGRATIONS_ERRORS.SYNC_FAILED.message,
      cause: `${safeErrorMessage(error)}` || "sync_error",
      connectorId,
      connectionId,
      scope: "sync",
      remediation: "Rejouez la synchronisation via integrations.sync.",
      retryable: true,
      at: now,
    }
  }

  private async runJob(initial: SyncJob, connector: Integration, connection: Connection, ctx: IntegrationsContext): Promise<SyncRunResult> {
    let job = initial
    const nowIso = () => this.kernel.iso()
    try {
      for (let iteration = 0; iteration < job.maxPages; iteration += 1) {
        const operationName = job.operation
        const declared = connector.operations.some(operation => operation.name === operationName)
        const pageInput = {
          ...(job.params ?? {}),
          cursor: job.cursor,
          batchSize: job.batchSize,
          limit: job.batchSize,
          page: job.page + 1,
        }
        let response
        try {
          response = await this.kernel.clients.invoke({
            connectorId: job.connectorId,
            connectionId: job.connectionId,
            operation: operationName,
            input: pageInput,
            ...(declared ? {} : {method: "GET", path: "/sync"}),
            idempotencyKey: `${job.id}:${job.page + 1}`,
          }, ctx)
        } catch (error) {
          if (isIntegrationsError(error) && error.code === INTEGRATIONS_ERRORS.RATE_LIMITED.code) {
            const retryAfterMs = Math.max(1, Number((error.details as any)?.retryAfterMs ?? this.kernel.config.rateLimit.defaultBackoffMs))
            const at = nowIso()
            const syncError: SyncError = {
              code: error.code,
              message: error.message,
              cause: "rate_limited",
              connectorId: job.connectorId,
              connectionId: job.connectionId,
              scope: "sync",
              remediation: "Reprenez la synchronisation après la fenêtre de rate-limit.",
              retryable: true,
              at,
            }
            const history: SyncHistoryEntry = {
              at,
              page: job.page + 1,
              status: "paused",
              processed: 0,
              created: 0,
              updated: 0,
              skipped: 0,
              cursor: job.cursor,
              errorCode: syncError.code,
              message: syncError.message,
            }
            job = (await this.kernel.adapter.syncJobs.update(job.id, {
              status: "paused",
              pauseReason: "RATE_LIMITED",
              pausedAt: at,
              retryAt: this.kernel.iso(this.kernel.now() + retryAfterMs),
              error: syncError,
              history: [...job.history, history],
            }))!
            if (this.kernel.config.capabilities.includes("rate-limit")) {
              try {
                await this.kernel.rateLimits.enqueue(job.connectorId, job.connectionId, {
                  kind: "sync",
                  jobId: job.id,
                  payload: {page: job.page + 1, cursor: job.cursor},
                }, ctx)
              } catch {
                // Queue saturation must not drop the sync job or its checkpoint.
              }
            }
            await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncFailed, {
              eventId: this.kernel.newId(),
              jobId: job.id,
              connectorId: job.connectorId,
              connectionId: job.connectionId,
              errorCode: syncError.code,
              status: "paused",
              retryable: true,
            }, ctx)
            await this.kernel.recordAudit("sync", job.id, "sync.pause", "throttled", ctx, {
              connectorId: job.connectorId,
              connectionId: job.connectionId,
              retryAfterMs,
            })
            return {job, cursor: await this.findCursorInternal(job.connectionId, ctx)}
          }
          if (isIntegrationsError(error) && error.code === INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.code) {
            const at = nowIso()
            const syncError: SyncError = {
              code: error.code,
              message: error.message,
              cause: "connector_disabled",
              connectorId: job.connectorId,
              connectionId: job.connectionId,
              scope: "sync",
              remediation: "Réactivez le connecteur puis reprenez la synchronisation.",
              retryable: true,
              at,
            }
            job = (await this.kernel.adapter.syncJobs.update(job.id, {
              status: "paused",
              pauseReason: "CONNECTOR_DISABLED",
              pausedAt: at,
              error: syncError,
              history: [...job.history, {
                at,
                page: job.page + 1,
                status: "paused",
                processed: 0,
                created: 0,
                updated: 0,
                skipped: 0,
                cursor: job.cursor,
                errorCode: syncError.code,
                message: syncError.message,
              }],
            }))!
            await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncFailed, {
              eventId: this.kernel.newId(),
              jobId: job.id,
              connectorId: job.connectorId,
              connectionId: job.connectionId,
              errorCode: syncError.code,
              status: "paused",
              retryable: true,
            }, ctx)
            await this.kernel.recordAudit("sync", job.id, "sync.pause", "denied", ctx, {
              connectorId: job.connectorId,
              reason: "connector_disabled",
            })
            return {job, cursor: await this.findCursorInternal(job.connectionId, ctx)}
          }
          throw error
        }

        const page = extractPage(response.data)
        const applied = await this.applyItems(job, page.items, ctx)
        const previousCursor = job.cursor
        const nextCursor = page.nextCursor ?? job.cursor ?? null
        const pageNumber = job.page + 1
        const at = nowIso()
        const sameCursor = page.nextCursor !== null && nextCursor === previousCursor
        const history: SyncHistoryEntry = {
          at,
          page: pageNumber,
          status: "running",
          processed: page.items.length,
          created: applied.created,
          updated: applied.updated,
          skipped: applied.skipped,
          cursor: nextCursor,
        }
        job = (await this.kernel.adapter.syncJobs.update(job.id, {
          cursor: nextCursor,
          page: pageNumber,
          pagesProcessed: job.pagesProcessed + 1,
          processed: job.processed + page.items.length,
          created: job.created + applied.created,
          updated: job.updated + applied.updated,
          skipped: job.skipped + applied.skipped,
          history: [...job.history, history],
        }))!
        const hasMore = page.nextCursor !== null && !sameCursor
        if (!hasMore) {
          const completedAt = nowIso()
          const finalJob = (await this.kernel.adapter.syncJobs.update(job.id, {
            status: "completed",
            completedAt,
            completeCursor: job.cursor,
            error: null,
            retryAt: null,
            pauseReason: null,
            history: [...job.history, {
              at: completedAt,
              page: pageNumber,
              status: "completed",
              processed: 0,
              created: 0,
              updated: 0,
              skipped: 0,
              cursor: job.cursor,
            }],
          }))!
          job = finalJob
          const cursor = await this.upsertCursor(finalJob, connector, ctx)
          await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncCompleted, {
            eventId: this.kernel.newId(),
            jobId: finalJob.id,
            connectorId: finalJob.connectorId,
            connectionId: finalJob.connectionId,
            processed: finalJob.processed,
            created: finalJob.created,
            updated: finalJob.updated,
            skipped: finalJob.skipped,
            cursor: finalJob.cursor ?? undefined,
          }, ctx)
          await this.kernel.recordAudit("sync", finalJob.id, "sync.complete", "allowed", ctx, {
            connectorId: finalJob.connectorId,
            connectionId: finalJob.connectionId,
            processed: finalJob.processed,
            created: finalJob.created,
            updated: finalJob.updated,
            skipped: finalJob.skipped,
            cursor: finalJob.cursor,
          })
          await this.drainWebhooksInternal(finalJob.connectionId, ctx)
          await this.kernel.triggerWorkflow("sync.completed", {
            jobId: finalJob.id,
            connectorId: finalJob.connectorId,
            connectionId: finalJob.connectionId,
            processed: finalJob.processed,
            cursor: finalJob.cursor,
          }, ctx)
          return {job: finalJob, cursor}
        }
      }
      // maxPages reached without completion
      const at = nowIso()
      const syncError: SyncError = {
        code: INTEGRATIONS_ERRORS.SYNC_FAILED.code,
        message: "Le nombre maximal de pages de synchronisation est dépassé.",
        cause: "max_pages",
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        scope: "sync",
        remediation: "Reprenez la synchronisation avec un curseur plus récent ou augmentez sync.maxPages.",
        retryable: false,
        at,
      }
      job = (await this.kernel.adapter.syncJobs.update(job.id, {
        status: "failed",
        failedAt: at,
        error: syncError,
        history: [...job.history, {
          at,
          page: job.page,
          status: "failed",
          processed: 0,
          created: 0,
          updated: 0,
          skipped: 0,
          cursor: job.cursor,
          errorCode: syncError.code,
          message: syncError.message,
        }],
      }))!
      await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncFailed, {
        eventId: this.kernel.newId(),
        jobId: job.id,
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        errorCode: syncError.code,
        status: "failed",
        retryable: false,
      }, ctx)
      await this.kernel.recordAudit("sync", job.id, "sync.failed", "denied", ctx, {
        connectorId: job.connectorId,
        errorCode: syncError.code,
      })
      await this.kernel.notify({
        type: "integration.sync.failed",
        title: "Synchronisation en échec",
        message: syncError.message,
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        metadata: {jobId: job.id, errorCode: syncError.code, cause: syncError.cause},
      }, ctx)
      return {job, cursor: await this.findCursorInternal(job.connectionId, ctx)}
    } catch (error) {
      const at = nowIso()
      const syncError = this.errorInfo(error, job.connectorId, job.connectionId, ctx)
      job = (await this.kernel.adapter.syncJobs.update(job.id, {
        status: "failed",
        failedAt: at,
        error: syncError,
        history: [...job.history, {
          at,
          page: job.page + 1,
          status: "failed",
          processed: 0,
          created: 0,
          updated: 0,
          skipped: 0,
          cursor: job.cursor,
          errorCode: syncError.code,
          message: syncError.message,
        }],
      }))!
      await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncFailed, {
        eventId: this.kernel.newId(),
        jobId: job.id,
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        errorCode: syncError.code,
        status: "failed",
        retryable: syncError.retryable === true,
      }, ctx)
      await this.kernel.recordAudit("sync", job.id, "sync.failed", "denied", ctx, {
        connectorId: job.connectorId,
        errorCode: syncError.code,
        cause: syncError.cause,
      })
      await this.kernel.notify({
        type: "integration.sync.failed",
        title: "Synchronisation en échec",
        message: syncError.message,
        connectorId: job.connectorId,
        connectionId: job.connectionId,
        metadata: {jobId: job.id, errorCode: syncError.code, cause: syncError.cause},
      }, ctx)
      return {job, cursor: await this.findCursorInternal(job.connectionId, ctx)}
    }
  }

  async start(input: SyncJobInput, ctx: IntegrationsContext = {}): Promise<SyncRunResult> {
    this.assert()
    const scopedCtx = this.scopedContext(ctx, input.organizationId)
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, scopedCtx)
    if (!connector.enabled || connector.status !== "active") {
      await this.kernel.recordAudit("sync", input.connectorId, "sync.start", "denied", scopedCtx, {
        reason: "connector_disabled",
      })
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {
        connectorId: connector.connectorId,
        paused: true,
      })
    }
    if (!connector.compatible) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE, {connectorId: connector.connectorId})
    }
    const connection = await this.kernel.connectors.requireConnection(input.connectionId, scopedCtx)
    if (connection.status === "revoked") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_REVOKED, {connectionId: connection.id})
    }
    if (connection.status === "reconnect_required") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {connectionId: connection.id})
    }
    if (connection.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_ACTIVE, {connectionId: connection.id})
    }
    if (connection.connectorId !== connector.connectorId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND, {connectionId: connection.id})
    }
    if (input.idempotencyKey) {
      const existing = (await this.scopedJobs(scopedCtx)).find(job =>
        job.idempotencyKey === input.idempotencyKey && job.connectionId === connection.id,
      )
      if (existing) {
        return {job: existing, cursor: await this.findCursorInternal(existing.connectionId, scopedCtx)}
      }
    }
    const active = await this.activeJobForConnection(connection.id, scopedCtx)
    if (active) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_LOCKED, {
        connectionId: connection.id,
        jobId: active.id,
        status: active.status,
        hint: "Une synchronisation est déjà active pour cette connexion.",
      })
    }
    const used = await this.kernel.adapter.syncJobs.count()
    this.kernel.assertQuota("syncJobs", used, this.kernel.config.quotas.maxSyncJobs, scopedCtx)
    if (this.kernel.config.multiTenant && this.kernel.config.quotas.maxSyncJobsPerTenant !== null) {
      const tenantId = this.kernel.tenantOf(scopedCtx)
      const tenantUsed = await this.kernel.adapter.syncJobs.count({tenantId})
      this.kernel.assertQuota("syncJobsPerTenant", tenantUsed, this.kernel.config.quotas.maxSyncJobsPerTenant, scopedCtx)
    }
    const mode: SyncMode = input.mode ?? "incremental"
    const storedCursor = await this.findCursorInternal(connection.id, scopedCtx)
    const startCursor: string | null = input.cursor !== undefined
      ? input.cursor
      : mode === "full"
        ? null
        : storedCursor?.position ?? null
    const now = this.kernel.iso()
    const job = await this.kernel.adapter.syncJobs.create({
      connectorId: connector.connectorId,
      connectionId: connection.id,
      mode,
      status: "running",
      operation: input.operation ?? connector.operations[0]?.name ?? "sync",
      cursor: startCursor,
      startCursor,
      page: 0,
      pagesProcessed: 0,
      processed: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      attempts: 1,
      error: null,
      retryAt: null,
      pauseReason: null,
      idempotencyKey: input.idempotencyKey ?? null,
      params: input.params ?? {},
      batchSize: Math.max(1, input.batchSize ?? this.kernel.config.sync.batchSize),
      maxPages: Math.max(1, input.maxPages ?? this.kernel.config.sync.maxPages),
      startedAt: now,
      completedAt: null,
      failedAt: null,
      pausedAt: null,
      history: [],
      tenantId: this.kernel.tenantOf(scopedCtx),
      organizationId: this.kernel.organizationOf(scopedCtx),
    })
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncStarted, {
      eventId: this.kernel.newId(),
      jobId: job.id,
      connectorId: job.connectorId,
      connectionId: job.connectionId,
      mode,
    }, scopedCtx)
    await this.kernel.recordAudit("sync", job.id, "sync.start", "allowed", scopedCtx, {
      connectorId: job.connectorId,
      connectionId: job.connectionId,
      mode,
      cursor: startCursor,
    })
    return this.runJob(job, connector, connection, scopedCtx)
  }

  async resume(jobId: string, ctx: IntegrationsContext = {}): Promise<SyncRunResult> {
    return this.replay(jobId, ctx)
  }

  async replay(jobId: string, ctx: IntegrationsContext = {}): Promise<SyncRunResult> {
    this.assert()
    const job = await this.requireJob(jobId, ctx)
    if (job.status === "completed") {
      return {job, cursor: await this.findCursorInternal(job.connectionId, ctx)}
    }
    if (job.status === "running") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_LOCKED, {jobId: job.id, connectionId: job.connectionId})
    }
    if (job.status === "cancelled") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_NOT_RESUMABLE, {jobId: job.id, status: job.status})
    }
    if (job.status !== "failed" && job.status !== "paused" && job.status !== "pending") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_NOT_RESUMABLE, {jobId: job.id, status: job.status})
    }
    const active = await this.activeJobForConnection(job.connectionId, ctx, job.id)
    if (active) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_LOCKED, {
        connectionId: job.connectionId,
        jobId: active.id,
      })
    }
    const connector = await this.kernel.connectors.requireConnector(job.connectorId, ctx)
    if (!connector.enabled || connector.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {connectorId: connector.connectorId})
    }
    if (!connector.compatible) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE, {connectorId: connector.connectorId})
    }
    const connection = await this.kernel.connectors.requireConnection(job.connectionId, ctx)
    if (connection.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_ACTIVE, {connectionId: connection.id})
    }
    const now = this.kernel.iso()
    const resumed = (await this.kernel.adapter.syncJobs.update(job.id, {
      status: "running",
      attempts: job.attempts + 1,
      error: null,
      retryAt: null,
      pauseReason: null,
      failedAt: null,
      pausedAt: null,
      startedAt: job.startedAt ?? now,
    }))!
    if (this.kernel.config.capabilities.includes("rate-limit")) {
      await this.kernel.rateLimits.drainQueue(job.connectorId, job.connectionId, ctx)
    }
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsSyncResumed, {
      eventId: this.kernel.newId(),
      jobId: resumed.id,
      connectorId: resumed.connectorId,
      connectionId: resumed.connectionId,
      cursor: resumed.cursor ?? undefined,
    }, ctx)
    await this.kernel.recordAudit("sync", resumed.id, "sync.resume", "allowed", ctx, {
      connectorId: resumed.connectorId,
      connectionId: resumed.connectionId,
      cursor: resumed.cursor,
      attempt: resumed.attempts,
    })
    return this.runJob(resumed, connector, connection, ctx)
  }

  async status(jobId: string, ctx: IntegrationsContext = {}) {
    this.assert()
    const job = await this.requireJob(jobId, ctx)
    const cursor = await this.findCursorInternal(job.connectionId, ctx)
    return {
      job,
      cursor,
      history: job.history,
      error: job.error ?? null,
      errors: job.error ? [job.error] : [],
    }
  }

  async list(
    filter: {connectorId?: string; connectionId?: string; status?: SyncJob["status"]; mode?: SyncMode} = {},
    ctx: IntegrationsContext = {},
  ): Promise<SyncJob[]> {
    this.assert()
    let jobs = await this.scopedJobs(ctx)
    if (filter.connectorId) jobs = jobs.filter(job => job.connectorId === filter.connectorId)
    if (filter.connectionId) jobs = jobs.filter(job => job.connectionId === filter.connectionId)
    if (filter.status) jobs = jobs.filter(job => job.status === filter.status)
    if (filter.mode) jobs = jobs.filter(job => job.mode === filter.mode)
    return jobs.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  async cancel(jobId: string, reason = "cancelled", ctx: IntegrationsContext = {}): Promise<SyncJob> {
    this.assert()
    const job = await this.requireJob(jobId, ctx)
    if (job.status === "completed" || job.status === "cancelled") return job
    const updated = (await this.kernel.adapter.syncJobs.update(job.id, {
      status: "cancelled",
      pauseReason: reason,
      history: [...job.history, {
        at: this.kernel.iso(),
        page: job.page,
        status: "cancelled",
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        cursor: job.cursor,
        message: reason,
      }],
    }))!
    await this.kernel.recordAudit("sync", job.id, "sync.cancel", "allowed", ctx, {reason})
    return updated
  }

  async subscribeWebhook(
    input: {
      connectorId: string
      connectionId?: string | null
      events: string[]
      route?: string
      callbackUrl?: string
      secretRef?: string
      metadata?: Record<string, unknown>
    },
    ctx: IntegrationsContext = {},
  ): Promise<WebhookSubscription> {
    this.assert()
    if (!Array.isArray(input.events) || !input.events.length || input.events.some(event => typeof event !== "string" || !event.trim())) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "events"})
    }
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, ctx)
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const subscription = await this.kernel.adapter.webhookSubscriptions.create({
      connectorId: connector.connectorId,
      connectionId: input.connectionId ?? null,
      events: [...new Set(input.events.map(String))],
      status: "active",
      route: input.route ?? null,
      callbackUrl: input.callbackUrl ?? null,
      secretRef: input.secretRef ?? null,
      lastDeliveryAt: null,
      metadata: input.metadata ? sanitizeSecrets(input.metadata) as Record<string, unknown> : undefined,
      tenantId,
      organizationId,
    })
    await this.kernel.recordAudit("webhook", subscription.id, "webhook.subscribe", "allowed", ctx, {
      connectorId: connector.connectorId,
      events: subscription.events,
    })
    return subscription
  }

  async listSubscriptions(connectorId?: string, ctx: IntegrationsContext = {}): Promise<WebhookSubscription[]> {
    this.assert()
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.webhookSubscriptions.findMany(
      connectorId ? {connectorId} : {},
    )
    return records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
  }

  async bufferWebhook(input: WebhookEventInput, ctx: IntegrationsContext = {}): Promise<WebhookEventRecord> {
    this.assert()
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, ctx)
    const connection = await this.kernel.connectors.requireConnection(input.connectionId, ctx)
    if (connection.connectorId !== connector.connectorId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND, {connectionId: connection.id})
    }
    if (typeof input.event !== "string" || !input.event.trim()) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "event"})
    }
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const existing = (await this.kernel.adapter.webhookEvents.findMany({connectionId: connection.id}))
      .filter(record => (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId)
    const active = await this.activeJobForConnection(connection.id, ctx)
    const running = active && active.status === "running"
    const sequence = existing.length + 1
    const order = input.order ?? sequence
    const now = this.kernel.iso()
    const record = await this.kernel.adapter.webhookEvents.create({
      ...(input.id ? {id: input.id} : {}),
      connectorId: connector.connectorId,
      connectionId: connection.id,
      subscriptionId: input.subscriptionId ?? null,
      event: input.event,
      payload: sanitizeSecrets(input.payload ?? null),
      status: running ? "buffered" : "applied",
      sequence,
      order,
      receivedAt: now,
      appliedAt: running ? null : now,
      error: null,
      tenantId,
      organizationId,
    })
    await this.kernel.recordAudit("webhook", record.id, "webhook.receive", "allowed", ctx, {
      connectorId: connector.connectorId,
      connectionId: connection.id,
      event: record.event,
      status: record.status,
      order,
    })
    return record
  }

  private async drainWebhooksInternal(connectionId: string, ctx: IntegrationsContext): Promise<WebhookEventRecord[]> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = (await this.kernel.adapter.webhookEvents.findMany({connectionId, status: "buffered"}))
      .filter(record => (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId)
      .sort((left, right) => left.order - right.order || left.sequence - right.sequence)
    const applied: WebhookEventRecord[] = []
    const now = this.kernel.iso()
    for (const record of records) {
      const updated = await this.kernel.adapter.webhookEvents.update(record.id, {
        status: "applied",
        appliedAt: now,
      })
      if (updated) applied.push(updated)
    }
    return applied
  }

  async drainWebhooks(connectionId: string, ctx: IntegrationsContext = {}): Promise<WebhookEventRecord[]> {
    this.assert()
    return this.drainWebhooksInternal(connectionId, ctx)
  }

  async webhookEvents(connectionId: string, ctx: IntegrationsContext = {}): Promise<WebhookEventRecord[]> {
    this.assert()
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.webhookEvents.findMany({connectionId})
    return records
      .filter(record => (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId)
      .sort((left, right) => left.order - right.order || left.sequence - right.sequence)
  }
}
