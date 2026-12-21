import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import {sanitizeSecrets} from "../events.ts"
import {
  networkErrorCode,
  safeErrorMessage,
  sha256Hex,
} from "./shared.ts"
import type {
  CircuitState,
  DeadLetterEntry,
  IntegrationErrorInfo,
  IntegrationsContext,
  RetryClassification,
} from "../types.ts"

export interface RetryRequest {
  key?: string
  circuitKey?: string
  connectorId?: string
  connectionId?: string
  operation?: string
  idempotencyKey?: string
  maxAttempts?: number
  payload?: unknown
  ctx?: IntegrationsContext
}

export interface ProcessDlqInput {
  entryId?: string
  limit?: number
  handler?: (entry: DeadLetterEntry) => Promise<unknown> | unknown
}

export class RetryService {
  private readonly circuitStates = new Map<string, CircuitState>()

  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("retries")
  }

  classify(input: unknown): RetryClassification {
    if (typeof input === "number") {
      if (input === 408 || input === 425 || input === 429 || input >= 500) return "transient"
      if (input >= 400) return "permanent"
      return "transient"
    }
    if (input && typeof input === "object") {
      const candidate = input as any
      if (typeof candidate.status === "number") return this.classify(candidate.status)
      if (typeof candidate.statusCode === "number") return this.classify(candidate.statusCode)
      if (isIntegrationsError(input)) {
        if (candidate.code === INTEGRATIONS_ERRORS.RATE_LIMITED.code
          || candidate.code === INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE.code
          || candidate.code === INTEGRATIONS_ERRORS.CIRCUIT_OPEN.code) {
          return "transient"
        }
        return this.classify(candidate.status)
      }
      if (typeof candidate.code === "string" && /TIMEOUT|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|NETWORK/i.test(candidate.code)) {
        return "transient"
      }
    }
    return "transient"
  }

  isTransient(input: unknown): boolean {
    return this.classify(input) === "transient"
  }

  /** Deterministic exponential backoff with deterministic jitter. */
  backoff(attempt: number, key = ""): number {
    const config = this.kernel.config.retries
    const exponent = Math.max(0, Math.max(1, attempt) - 1)
    const base = Math.min(config.maxBackoffMs, config.backoffMs * Math.pow(config.multiplier, exponent))
    if (!config.jitter || base === 0) return Math.round(base)
    const hash = sha256Hex(`${key}:${attempt}`)
    const fraction = parseInt(hash.slice(0, 8), 16) / 0xffffffff
    const jittered = base * (1 + config.jitter * (fraction * 2 - 1))
    return Math.max(0, Math.min(config.maxBackoffMs, Math.round(jittered)))
  }

  private circuit(key: string): CircuitState {
    let state = this.circuitStates.get(key)
    if (!state) {
      state = {
        key,
        state: "closed",
        failures: 0,
        successes: 0,
        openedAt: null,
        openUntil: null,
        halfOpenCalls: 0,
        lastFailureAt: null,
        lastSuccessAt: null,
      }
      this.circuitStates.set(key, state)
    }
    return state
  }

  private evaluateCircuit(key: string): CircuitState {
    const state = this.circuit(key)
    const now = this.kernel.now()
    if (state.state === "open" && state.openUntil && Date.parse(state.openUntil) <= now) {
      const halfOpen: CircuitState = {
        ...state,
        state: "half-open",
        halfOpenCalls: 0,
        successes: 0,
      }
      this.circuitStates.set(key, halfOpen)
      return halfOpen
    }
    return state
  }

  circuitState(key: string): CircuitState {
    return structuredClone(this.evaluateCircuit(key))
  }

  circuits(): CircuitState[] {
    const keys = new Set<string>([...this.circuitStates.keys()])
    return [...keys].map(key => this.circuitState(key))
  }

  isCircuitOpen(key: string): boolean {
    return this.evaluateCircuit(key).state === "open"
  }

  resetCircuit(key?: string): void {
    if (key) this.circuitStates.delete(key)
    else this.circuitStates.clear()
  }

  async recordFailure(key: string, ctx: IntegrationsContext = {}): Promise<CircuitState> {
    return this.registerFailure(key, ctx)
  }

  async recordSuccess(key: string): Promise<CircuitState> {
    return this.registerSuccess(key)
  }

  private async registerFailure(key: string, ctx: IntegrationsContext): Promise<CircuitState> {
    const config = this.kernel.config.circuitBreaker
    const now = this.kernel.now()
    const state = this.evaluateCircuit(key)
    const failures = state.failures + 1
    const shouldOpen = state.state === "half-open" || failures >= config.failureThreshold
    const next: CircuitState = {
      ...state,
      failures,
      lastFailureAt: this.kernel.iso(now),
      ...(shouldOpen
        ? {
            state: "open" as const,
            openedAt: this.kernel.iso(now),
            openUntil: this.kernel.iso(now + config.openMs),
            halfOpenCalls: 0,
            successes: 0,
          }
        : {}),
    }
    this.circuitStates.set(key, next)
    if (shouldOpen) {
      const connectorId = key.includes(":") ? key.split(":")[0] : key
      await this.kernel.publish(this.kernel.eventsModule.IntegrationsCircuitOpened, {
        eventId: this.kernel.newId(),
        circuitKey: key,
        connectorId,
        failures,
        openUntil: next.openUntil!,
      }, ctx)
      await this.kernel.recordAudit("circuit", key, "circuit.open", "denied", ctx, {
        failures,
        openUntil: next.openUntil,
      })
    }
    return structuredClone(next)
  }

  private async registerSuccess(key: string): Promise<CircuitState> {
    const config = this.kernel.config.circuitBreaker
    const now = this.kernel.now()
    const state = this.evaluateCircuit(key)
    if (state.state === "half-open") {
      const successes = state.successes + 1
      const next: CircuitState = successes >= config.successThreshold
        ? {
            ...state,
            state: "closed",
            failures: 0,
            successes: 0,
            openedAt: null,
            openUntil: null,
            halfOpenCalls: 0,
            lastSuccessAt: this.kernel.iso(now),
          }
        : {...state, successes, halfOpenCalls: Math.max(0, state.halfOpenCalls - 1), lastSuccessAt: this.kernel.iso(now)}
      this.circuitStates.set(key, next)
      return structuredClone(next)
    }
    const next: CircuitState = {
      ...state,
      failures: 0,
      lastSuccessAt: this.kernel.iso(now),
    }
    this.circuitStates.set(key, next)
    return structuredClone(next)
  }

  private toIntegrationsError(error: unknown, request: RetryRequest): IntegrationsError {
    if (isIntegrationsError(error)) return error
    return new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
      cause: networkErrorCode(error),
      connectorId: request.connectorId,
      connectionId: request.connectionId,
      operation: request.operation,
      retryable: true,
      ...(error instanceof Error && safeErrorMessage(error) ? {detail: safeErrorMessage(error)} : {}),
    })
  }

  private async createDeadLetter(
    request: RetryRequest,
    error: IntegrationsError,
    attempts: number,
    ctx: IntegrationsContext,
  ): Promise<DeadLetterEntry> {
    const now = this.kernel.iso()
    const info: IntegrationErrorInfo = {
      code: error.code,
      message: error.message,
      cause: typeof (error.details as any)?.cause === "string" ? (error.details as any).cause : "retry_exhausted",
      connectorId: request.connectorId ?? null,
      connectionId: request.connectionId ?? null,
      remediation: "Inspectez la DLQ puis rejouez avec integrations.retry.process.",
      retryable: this.isTransient(error),
      at: now,
    }
    const key = request.idempotencyKey ?? request.key ?? `${request.operation ?? "operation"}:${request.circuitKey ?? request.connectorId ?? request.connectionId ?? "default"}`
    const entry = await this.kernel.adapter.deadLetters.create({
      key,
      connectorId: request.connectorId ?? null,
      connectionId: request.connectionId ?? null,
      operation: request.operation ?? "operation",
      idempotencyKey: request.idempotencyKey ?? null,
      attempts,
      error: info,
      payload: request.payload === undefined ? undefined : sanitizeSecrets(request.payload),
      status: "dead-letter",
      lastAttemptAt: now,
      replayedAt: null,
      tenantId: this.kernel.tenantOf(ctx),
      organizationId: this.kernel.organizationOf(ctx),
    })
    await this.kernel.recordAudit("dlq", entry.id, "retry.dead_letter", "denied", ctx, {
      operation: entry.operation,
      attempts,
      errorCode: error.code,
    })
    return entry
  }

  async execute<T>(
    request: RetryRequest,
    fn: (attempt: number) => Promise<T> | T,
  ): Promise<T> {
    this.assert()
    const ctx = request.ctx ?? {}
    const circuitKey = request.circuitKey
      ?? request.connectorId
      ?? request.connectionId
      ?? request.key
      ?? request.operation
      ?? "default"
    const maxAttempts = Math.max(1, request.maxAttempts ?? this.kernel.config.retries.maxAttempts)
    let lastError: IntegrationsError | null = null
    let attempts = 0
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const state = this.evaluateCircuit(circuitKey)
      if (state.state === "open") {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CIRCUIT_OPEN, {
          circuitKey,
          openUntil: state.openUntil,
          connectorId: request.connectorId,
        })
      }
      if (state.state === "half-open"
        && state.halfOpenCalls >= this.kernel.config.circuitBreaker.halfOpenMaxCalls) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CIRCUIT_OPEN, {
          circuitKey,
          halfOpen: true,
          openUntil: state.openUntil,
        })
      }
      if (state.state === "half-open") {
        this.circuitStates.set(circuitKey, {...state, halfOpenCalls: state.halfOpenCalls + 1})
      }
      attempts = attempt
      try {
        const result = await fn(attempt)
        await this.registerSuccess(circuitKey)
        return result
      } catch (rawError) {
        const error = this.toIntegrationsError(rawError, request)
        lastError = error
        const classification = this.classify(error)
        if (classification === "transient") {
          const stateAfter = await this.registerFailure(circuitKey, ctx)
          if (stateAfter.state === "open") {
            // The circuit just opened: stop retrying and surface the refusal.
            await this.createDeadLetter(request, error, attempts, ctx)
            throw new IntegrationsError(INTEGRATIONS_ERRORS.CIRCUIT_OPEN, {
              circuitKey,
              openUntil: stateAfter.openUntil,
              failures: stateAfter.failures,
              connectorId: request.connectorId,
              cause: error.code,
            })
          }
        }
        if (classification === "transient" && attempt < maxAttempts) {
          const retryAfter = Number((error.details as any)?.retryAfterMs)
          const delay = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(this.kernel.config.retries.maxBackoffMs, retryAfter)
            : this.backoff(attempt, circuitKey)
          await this.kernel.sleep(delay)
          continue
        }
        await this.createDeadLetter(request, error, attempts, ctx)
        throw error
      }
    }
    if (lastError) throw lastError
    throw new IntegrationsError(INTEGRATIONS_ERRORS.NOT_IMPLEMENTED, {operation: request.operation})
  }

  async retry<T>(request: RetryRequest, fn: (attempt: number) => Promise<T> | T): Promise<T> {
    return this.execute(request, fn)
  }

  async listDlq(
    filter: {status?: DeadLetterEntry["status"]; connectorId?: string; connectionId?: string; operation?: string} = {},
    ctx: IntegrationsContext = {},
  ): Promise<DeadLetterEntry[]> {
    this.assert()
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.deadLetters.findMany()
    return records.filter(record => {
      if ((record.tenantId ?? null) !== tenantId) return false
      if ((record.organizationId ?? null) !== organizationId) return false
      if (filter.status && record.status !== filter.status) return false
      if (filter.connectorId && record.connectorId !== filter.connectorId) return false
      if (filter.connectionId && record.connectionId !== filter.connectionId) return false
      if (filter.operation && record.operation !== filter.operation) return false
      return true
    })
  }

  async replayDlq(
    entryId: string,
    handler?: (entry: DeadLetterEntry) => Promise<unknown> | unknown,
    ctx: IntegrationsContext = {},
  ): Promise<DeadLetterEntry> {
    this.assert()
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const entry = await this.kernel.adapter.deadLetters.findById(entryId)
    if (!entry || (entry.tenantId ?? null) !== tenantId || (entry.organizationId ?? null) !== organizationId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {entryId, hint: "Entrée DLQ introuvable."})
    }
    if (entry.status === "replayed") return entry
    if (handler) await handler(entry)
    const updated = (await this.kernel.adapter.deadLetters.update(entry.id, {
      status: "replayed",
      replayedAt: this.kernel.iso(),
    }))!
    await this.kernel.recordAudit("dlq", entry.id, "retry.replay", "allowed", ctx, {
      operation: entry.operation,
      attempts: entry.attempts,
    })
    return updated
  }

  async processDlq(
    input: ProcessDlqInput = {},
    ctx: IntegrationsContext = {},
  ): Promise<{processed: number; entries: DeadLetterEntry[]}> {
    this.assert()
    const scopeCtx = {...ctx}
    const tenantId = this.kernel.tenantOf(scopeCtx)
    const organizationId = this.kernel.organizationOf(scopeCtx)
    let entries: DeadLetterEntry[]
    if (input.entryId) {
      const entry = await this.kernel.adapter.deadLetters.findById(input.entryId)
      if (!entry || (entry.tenantId ?? null) !== tenantId || (entry.organizationId ?? null) !== organizationId) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {entryId: input.entryId})
      }
      entries = [entry]
    } else {
      const records = await this.kernel.adapter.deadLetters.findMany({status: "dead-letter"})
      entries = records
        .filter(record => (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
        .slice(0, Math.max(1, input.limit ?? 100))
    }
    const processed: DeadLetterEntry[] = []
    for (const entry of entries) {
      if (entry.status !== "dead-letter") continue
      processed.push(await this.replayDlq(entry.id, input.handler, scopeCtx))
    }
    return {processed: processed.length, entries: processed}
  }
}
