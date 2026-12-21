import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"
import {headerValue} from "./shared.ts"
import type {
  IntegrationsContext,
  RateLimit,
  RateLimitPolicy,
  RateLimitQueueEntry,
} from "../types.ts"

export interface RateLimitDecision {
  allowed: boolean
  retryAfterMs: number
  limit: number
  remaining: number
  resetAt: string
  scope: "provider" | "connection"
  record?: RateLimit
}

export interface RateLimitEnforceInput {
  connectorId: string
  connectionId?: string | null
  cost?: number
  kind?: RateLimitQueueEntry["kind"]
}

function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - now)
  return undefined
}

export class RateLimitService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("rate-limit")
  }

  private scopedKey(ctx: IntegrationsContext): {tenantId: string | null; organizationId: string | null} {
    return {
      tenantId: this.kernel.tenantOf(ctx),
      organizationId: this.kernel.organizationOf(ctx),
    }
  }

  private async connectorPolicy(connectorId: string, ctx: IntegrationsContext): Promise<RateLimitPolicy> {
    try {
      const connector = await this.kernel.connectors.requireConnector(connectorId, ctx)
      return connector.rateLimit
    } catch {
      const config = this.kernel.config.rateLimit
      return {
        limit: config.defaultLimit,
        windowSeconds: config.defaultWindowSeconds,
        backoffMs: config.defaultBackoffMs,
        backoffMultiplier: 2,
        maxBackoffMs: config.maxBackoffMs,
        maxQueue: config.maxQueue,
        respectHeaders: true,
      }
    }
  }

  private async findByKey(connectorId: string, connectionId: string | null, ctx: IntegrationsContext): Promise<RateLimit | null> {
    const {tenantId, organizationId} = this.scopedKey(ctx)
    const scope = connectionId ? "connection" : "provider"
    const records = await this.kernel.adapter.rateLimits.findMany({
      connectorId,
      connectionId,
      scope,
    })
    return records.find(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    ) ?? null
  }

  private async getOrCreate(connectorId: string, connectionId: string | null, ctx: IntegrationsContext): Promise<RateLimit> {
    const existing = await this.findByKey(connectorId, connectionId, ctx)
    if (existing) return existing
    const policy = await this.connectorPolicy(connectorId, ctx)
    const now = this.kernel.now()
    const nowIso = this.kernel.iso(now)
    const resetAt = this.kernel.iso(now + policy.windowSeconds * 1000)
    const {tenantId, organizationId} = this.scopedKey(ctx)
    return this.kernel.adapter.rateLimits.create({
      scope: connectionId ? "connection" : "provider",
      connectorId,
      connectionId,
      limit: policy.limit,
      windowSeconds: policy.windowSeconds,
      windowStart: nowIso,
      resetAt,
      used: 0,
      remaining: policy.limit,
      backoffUntil: null,
      backoffMs: 0,
      hits: 0,
      policy,
      queue: [],
      lastHeaders: null,
      tenantId,
      organizationId,
    })
  }

  private refreshWindow(record: RateLimit, now: number): RateLimit {
    const resetAt = Date.parse(record.resetAt)
    if (Number.isFinite(resetAt) && now >= resetAt) {
      return {
        ...record,
        windowStart: this.kernel.iso(now),
        resetAt: this.kernel.iso(now + record.windowSeconds * 1000),
        used: 0,
        remaining: record.limit,
        backoffUntil: record.backoffUntil && Date.parse(record.backoffUntil) > now ? record.backoffUntil : null,
      }
    }
    return record
  }

  async check(input: RateLimitEnforceInput, ctx: IntegrationsContext = {}): Promise<RateLimitDecision> {
    this.assert()
    const connectionId = input.connectionId ?? null
    let record = await this.getOrCreate(input.connectorId, connectionId, ctx)
    const now = this.kernel.now()
    record = this.refreshWindow(record, now)
    const cost = input.cost ?? 1
    const backoffUntil = record.backoffUntil ? Date.parse(record.backoffUntil) : 0
    if (backoffUntil > now) {
      return {
        allowed: false,
        retryAfterMs: backoffUntil - now,
        limit: record.limit,
        remaining: record.remaining,
        resetAt: record.resetAt,
        scope: record.scope,
        record,
      }
    }
    const resetAt = Date.parse(record.resetAt)
    if (record.remaining < cost) {
      return {
        allowed: false,
        retryAfterMs: Math.max(1, resetAt > now ? resetAt - now : record.policy.backoffMs),
        limit: record.limit,
        remaining: record.remaining,
        resetAt: record.resetAt,
        scope: record.scope,
        record,
      }
    }
    return {
      allowed: true,
      retryAfterMs: 0,
      limit: record.limit,
      remaining: record.remaining,
      resetAt: record.resetAt,
      scope: record.scope,
      record,
    }
  }

  async enforce(input: RateLimitEnforceInput, ctx: IntegrationsContext = {}): Promise<RateLimitDecision> {
    this.assert()
    const connectionId = input.connectionId ?? null
    const now = this.kernel.now()
    let record = await this.getOrCreate(input.connectorId, connectionId, ctx)
    record = this.refreshWindow(record, now)
    const cost = Math.max(1, input.cost ?? 1)
    const backoffUntil = record.backoffUntil ? Date.parse(record.backoffUntil) : 0
    if (backoffUntil > now) {
      const retryAfterMs = backoffUntil - now
      await this.recordHit(record, retryAfterMs, ctx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.RATE_LIMITED, {
        connectorId: input.connectorId,
        connectionId,
        scope: record.scope,
        limit: record.limit,
        windowSeconds: record.windowSeconds,
        retryAfterMs,
        reason: "backoff",
      })
    }
    if (record.remaining < cost) {
      const resetAt = Date.parse(record.resetAt)
      const baseRetry = resetAt > now ? resetAt - now : record.policy.backoffMs
      const retryAfterMs = Math.min(record.policy.maxBackoffMs, Math.max(1, baseRetry))
      const backoffUntilIso = this.kernel.iso(now + retryAfterMs)
      record = (await this.kernel.adapter.rateLimits.update(record.id, {
        backoffUntil: backoffUntilIso,
        backoffMs: retryAfterMs,
        lastHeaders: record.lastHeaders ?? null,
      }))!
      await this.recordHit(record, retryAfterMs, ctx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.RATE_LIMITED, {
        connectorId: input.connectorId,
        connectionId,
        scope: record.scope,
        limit: record.limit,
        windowSeconds: record.windowSeconds,
        retryAfterMs,
        reason: "window_exceeded",
      })
    }
    const used = record.used + cost
    const remaining = Math.max(0, record.limit - used)
    record = (await this.kernel.adapter.rateLimits.update(record.id, {
      used,
      remaining,
    }))!
    return {
      allowed: true,
      retryAfterMs: 0,
      limit: record.limit,
      remaining: record.remaining,
      resetAt: record.resetAt,
      scope: record.scope,
      record,
    }
  }

  async consume(input: RateLimitEnforceInput, ctx: IntegrationsContext = {}): Promise<RateLimitDecision> {
    return this.enforce(input, ctx)
  }

  private async recordHit(record: RateLimit, retryAfterMs: number, ctx: IntegrationsContext): Promise<RateLimit> {
    const updated = (await this.kernel.adapter.rateLimits.update(record.id, {
      hits: record.hits + 1,
      backoffUntil: this.kernel.iso(this.kernel.now() + Math.max(1, retryAfterMs)),
      backoffMs: Math.max(1, retryAfterMs),
    }))!
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsRateLimitHit, {
      eventId: this.kernel.newId(),
      connectorId: record.connectorId ?? "unknown",
      connectionId: record.connectionId ?? undefined,
      scope: record.scope,
      retryAfterMs: Math.max(1, retryAfterMs),
      limit: record.limit,
      windowSeconds: record.windowSeconds,
    }, ctx)
    await this.kernel.recordAudit("rate-limit", record.id, "rate_limit.hit", "throttled", ctx, {
      connectorId: record.connectorId,
      connectionId: record.connectionId,
      retryAfterMs: Math.max(1, retryAfterMs),
    })
    return updated
  }

  retryAfterFromHeaders(headers: Record<string, string> | undefined): number | undefined {
    if (!headers) return undefined
    const now = this.kernel.now()
    const retryAfter = parseRetryAfter(headerValue(headers, "retry-after"), now)
    if (retryAfter !== undefined) return retryAfter
    const resetRaw = headerValue(headers, "x-ratelimit-reset")
    if (resetRaw) {
      const seconds = Number(resetRaw)
      if (Number.isFinite(seconds)) {
        const target = seconds > 1e12 ? seconds : seconds > 1e10 ? seconds : seconds * 1000
        return Math.max(0, Math.round(target - now))
      }
      const date = Date.parse(resetRaw)
      if (Number.isFinite(date)) return Math.max(0, date - now)
    }
    const remaining = headerValue(headers, "x-ratelimit-remaining")
    if (remaining !== undefined && Number(remaining) <= 0) return 1000
    return undefined
  }

  async applyHeaders(
    connectorId: string,
    connectionId: string | null,
    headers: Record<string, string> | undefined,
    ctx: IntegrationsContext = {},
  ): Promise<RateLimit | null> {
    if (!headers || !Object.keys(headers).length) return null
    if (!this.kernel.config.capabilities.includes("rate-limit")) return null
    const record = await this.getOrCreate(connectorId, connectionId, ctx)
    const now = this.kernel.now()
    const patch: Partial<RateLimit> = {lastHeaders: {...headers}}
    const limitHeader = headerValue(headers, "x-ratelimit-limit")
    const remainingHeader = headerValue(headers, "x-ratelimit-remaining")
    const resetHeader = headerValue(headers, "x-ratelimit-reset")
    if (limitHeader !== undefined && Number.isFinite(Number(limitHeader)) && Number(limitHeader) > 0) {
      patch.limit = Number(limitHeader)
    }
    if (remainingHeader !== undefined && Number.isFinite(Number(remainingHeader))) {
      patch.remaining = Math.max(0, Number(remainingHeader))
      patch.used = Math.max(0, (patch.limit ?? record.limit) - patch.remaining)
    }
    if (resetHeader !== undefined) {
      const numeric = Number(resetHeader)
      if (Number.isFinite(numeric)) {
        const ms = numeric > 1e12 ? numeric : numeric * 1000
        if (ms > now) patch.resetAt = this.kernel.iso(ms)
      } else {
        const date = Date.parse(resetHeader)
        if (Number.isFinite(date) && date > now) patch.resetAt = this.kernel.iso(date)
      }
    }
    const retryAfter = parseRetryAfter(headerValue(headers, "retry-after"), now)
    if (retryAfter !== undefined && retryAfter > 0) {
      patch.backoffUntil = this.kernel.iso(now + retryAfter)
      patch.backoffMs = retryAfter
    } else if (patch.remaining === 0 && (patch.resetAt || record.resetAt)) {
      const resetAt = Date.parse(patch.resetAt ?? record.resetAt)
      const retry = resetAt > now ? resetAt - now : record.policy.backoffMs
      patch.backoffUntil = this.kernel.iso(now + retry)
      patch.backoffMs = retry
    }
    return this.kernel.adapter.rateLimits.update(record.id, patch)
  }

  async status(connectorId?: string, connectionId?: string | null, ctx: IntegrationsContext = {}): Promise<RateLimit | RateLimit[]> {
    this.assert()
    if (connectorId) {
      return this.getOrCreate(connectorId, connectionId ?? null, ctx)
    }
    const {tenantId, organizationId} = this.scopedKey(ctx)
    const records = await this.kernel.adapter.rateLimits.findMany()
    return records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
  }

  async enqueue(
    connectorId: string,
    connectionId: string | null,
    entry: Omit<RateLimitQueueEntry, "id" | "at">,
    ctx: IntegrationsContext = {},
  ): Promise<RateLimitQueueEntry> {
    if (!this.kernel.config.capabilities.includes("rate-limit")) {
      return {id: this.kernel.newId(), at: this.kernel.iso(), ...entry}
    }
    const record = await this.getOrCreate(connectorId, connectionId, ctx)
    if (record.queue.length >= record.policy.maxQueue) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "rateLimitQueue",
        limit: record.policy.maxQueue,
        connectorId,
        connectionId,
      })
    }
    const queued: RateLimitQueueEntry = {
      id: this.kernel.newId(),
      at: this.kernel.iso(),
      ...entry,
    }
    await this.kernel.adapter.rateLimits.update(record.id, {queue: [...record.queue, queued]})
    return queued
  }

  async drainQueue(connectorId: string, connectionId: string | null, ctx: IntegrationsContext = {}): Promise<RateLimitQueueEntry[]> {
    if (!this.kernel.config.capabilities.includes("rate-limit")) return []
    const record = await this.findByKey(connectorId, connectionId, ctx)
    if (!record || !record.queue.length) return []
    await this.kernel.adapter.rateLimits.update(record.id, {queue: []})
    return record.queue
  }

  async reset(connectorId: string, connectionId: string | null, ctx: IntegrationsContext = {}): Promise<RateLimit | null> {
    const record = await this.findByKey(connectorId, connectionId, ctx)
    if (!record) return null
    const now = this.kernel.now()
    return this.kernel.adapter.rateLimits.update(record.id, {
      used: 0,
      remaining: record.limit,
      windowStart: this.kernel.iso(now),
      resetAt: this.kernel.iso(now + record.windowSeconds * 1000),
      backoffUntil: null,
      backoffMs: 0,
      hits: 0,
    })
  }

  async metrics(ctx: IntegrationsContext = {}) {
    const records = await this.kernel.adapter.rateLimits.findMany()
    const {tenantId, organizationId} = this.scopedKey(ctx)
    const scoped = records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
    return {
      records: scoped.length,
      hits: scoped.reduce((sum, record) => sum + record.hits, 0),
      queued: scoped.reduce((sum, record) => sum + record.queue.length, 0),
      used: scoped.reduce((sum, record) => sum + record.used, 0),
      limited: scoped.filter(record => record.hits > 0).length,
    }
  }
}
