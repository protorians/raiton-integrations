import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {INTEGRATIONS_ERRORS} from "../source/errors.ts"
import {
  apiKeyConnector,
  clean,
  connectOAuth,
  createFakeTransport,
  ctx,
  oauthConnector,
  setupKernel,
  tokenResponse,
} from "./helpers.ts"

describe("rate limiting", () => {
  it("enforces the provider window, applies headers and queues paused work", async () => {
    const {kernel, adapter, clock} = setupKernel({
      config: {
        rateLimit: {defaultLimit: 2, defaultWindowSeconds: 60, defaultBackoffMs: 500, maxBackoffMs: 10_000, maxQueue: 5},
      },
    })
    await kernel.connectors.declare(oauthConnector({rateLimit: {limit: 2, windowSeconds: 60}}), ctx())
    const first = await kernel.rateLimits.enforce({connectorId: "acme"}, ctx())
    expect(first.remaining).toBe(1)
    const second = await kernel.rateLimits.enforce({connectorId: "acme"}, ctx())
    expect(second.remaining).toBe(0)
    await expect(kernel.rateLimits.enforce({connectorId: "acme"}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.RATE_LIMITED.code,
    })
    const record = await kernel.rateLimits.status("acme", null, ctx()) as any
    expect(record.hits).toBe(1)
    expect(record.backoffUntil).toBeTruthy()
    expect(kernel.events.published().some(event => event.name === "integrations.rate-limit.hit")).toBe(true)

    const queued = await kernel.rateLimits.enqueue("acme", null, {kind: "sync", jobId: "job-1"}, ctx())
    expect(queued.jobId).toBe("job-1")
    expect((await kernel.rateLimits.status("acme", null, ctx()) as any).queue.length).toBe(1)
    const drained = await kernel.rateLimits.drainQueue("acme", null, ctx())
    expect(drained.map(entry => entry.jobId)).toEqual(["job-1"])

    clock.advance(1000)
    await expect(kernel.rateLimits.enforce({connectorId: "acme"}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.RATE_LIMITED.code,
    })
    clock.advance(60_000)
    const afterWindow = await kernel.rateLimits.enforce({connectorId: "acme"}, ctx())
    expect(afterWindow.remaining).toBe(1)
    expect(adapter).toBeTruthy()
  })

  it("honours retry-after and rate-limit headers from provider responses", async () => {
    const {kernel, clock} = setupKernel()
    await kernel.connectors.declare(oauthConnector(), ctx())
    const updated = await kernel.rateLimits.applyHeaders("acme", null, {
      "Retry-After": "5",
      "X-RateLimit-Limit": "10",
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(Math.floor((clock.now() + 5_000) / 1000)),
    }, ctx())
    expect(updated?.limit).toBe(10)
    expect(updated?.remaining).toBe(0)
    expect(kernel.rateLimits.retryAfterFromHeaders({"retry-after": "2"})).toBe(2000)
    expect(kernel.rateLimits.retryAfterFromHeaders({"x-ratelimit-remaining": "0"})).toBe(1000)
    const decision = await kernel.rateLimits.check({connectorId: "acme"}, ctx())
    expect(decision.allowed).toBe(false)
    expect(decision.retryAfterMs).toBeGreaterThan(0)
    const metrics = await kernel.rateLimits.metrics(ctx())
    expect(metrics.records).toBe(1)
  })
})

describe("retries, DLQ and circuit breaker", () => {
  it("retries transient failures and succeeds", async () => {
    const {kernel} = setupKernel({
      config: {retries: {maxAttempts: 3, backoffMs: 10, maxBackoffMs: 100, multiplier: 2, jitter: 0}},
    })
    const delays: number[] = []
    const kernelWithSleep = setupKernel({
      config: {retries: {maxAttempts: 3, backoffMs: 10, maxBackoffMs: 100, multiplier: 2, jitter: 0}},
    }).kernel
    void kernelWithSleep
    let attempts = 0
    const result = await kernel.retries.execute({connectorId: "acme", operation: "list"}, async attempt => {
      attempts = attempt
      if (attempt < 3) {
        const error = new (await import("../source/errors.ts")).IntegrationsError("INTEGRATIONS_PROVIDER_UNAVAILABLE", {status: 503})
        throw error
      }
      return {ok: true}
    })
    expect(result).toEqual({ok: true})
    expect(attempts).toBe(3)
    expect(await kernel.adapter.deadLetters.count()).toBe(0)
    expect(delays).toEqual([])
  })

  it("classifies permanent 4xx errors and does not retry them", async () => {
    const {kernel} = setupKernel({
      config: {retries: {maxAttempts: 4, backoffMs: 0, maxBackoffMs: 1, multiplier: 1, jitter: 0}},
    })
    expect(kernel.retries.classify(429)).toBe("transient")
    expect(kernel.retries.classify(500)).toBe("transient")
    expect(kernel.retries.classify(503)).toBe("transient")
    expect(kernel.retries.classify(400)).toBe("permanent")
    expect(kernel.retries.classify(404)).toBe("permanent")
    expect(kernel.retries.classify(new Error("network"))).toBe("transient")
    let attempts = 0
    await expect(kernel.retries.execute({connectorId: "acme", operation: "create"}, async () => {
      attempts += 1
      throw new (await import("../source/errors.ts")).IntegrationsError("INTEGRATIONS_VALIDATION_FAILED", {status: 422})
    })).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.VALIDATION_FAILED.code})
    expect(attempts).toBe(1)
    expect(await kernel.adapter.deadLetters.count()).toBe(1)
  })

  it("moves exhausted retries to the DLQ and can replay them", async () => {
    const {kernel} = setupKernel({
      config: {retries: {maxAttempts: 2, backoffMs: 0, maxBackoffMs: 1, multiplier: 1, jitter: 0}},
    })
    let attempts = 0
    await expect(kernel.retries.execute({
      connectorId: "acme",
      connectionId: "conn-1",
      operation: "sync",
      idempotencyKey: "idem-1",
      payload: {token: "raw-token", safe: "ok"},
    }, async () => {
      attempts += 1
      throw new (await import("../source/errors.ts")).IntegrationsError("INTEGRATIONS_PROVIDER_UNAVAILABLE", {status: 503, cause: "timeout"})
    })).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE.code})
    expect(attempts).toBe(2)
    const entries = await kernel.retries.listDlq({}, ctx())
    expect(entries.length).toBe(1)
    expect(entries[0].attempts).toBe(2)
    expect(entries[0].key).toBe("idem-1")
    expect(entries[0].payload).toEqual({token: "[redacted]", safe: "ok"})
    let replayed = 0
    const processed = await kernel.retries.processDlq({
      entryId: entries[0].id,
      handler: () => {
        replayed += 1
      },
    }, ctx())
    expect(replayed).toBe(1)
    expect(processed.processed).toBe(1)
    expect(processed.entries[0].status).toBe("replayed")
  })

  it("opens, half-opens and closes the circuit breaker with an injected clock", async () => {
    const {kernel, clock} = setupKernel({
      config: {
        retries: {maxAttempts: 3, backoffMs: 0, maxBackoffMs: 1, multiplier: 1, jitter: 0},
        circuitBreaker: {failureThreshold: 2, successThreshold: 2, openMs: 1000, halfOpenMaxCalls: 1},
      },
    })
    const fail = async () => {
      throw new (await import("../source/errors.ts")).IntegrationsError("INTEGRATIONS_PROVIDER_UNAVAILABLE", {status: 503})
    }
    await expect(kernel.retries.execute({connectorId: "acme", operation: "a"}, fail)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CIRCUIT_OPEN.code,
    })
    const opened = kernel.retries.circuitState("acme")
    expect(opened.state).toBe("open")
    expect(opened.failures).toBe(2)
    expect(kernel.events.published().some(event => event.name === "integrations.circuit.opened")).toBe(true)
    await expect(kernel.retries.execute({connectorId: "acme", operation: "a"}, async () => "never")).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CIRCUIT_OPEN.code,
    })
    clock.advance(1001)
    expect(kernel.retries.circuitState("acme").state).toBe("half-open")
    const probe = await kernel.retries.execute({connectorId: "acme", operation: "a"}, async () => "ok")
    expect(probe).toBe("ok")
    expect(kernel.retries.circuitState("acme").state).toBe("half-open")
    const probe2 = await kernel.retries.execute({connectorId: "acme", operation: "a"}, async () => "ok")
    expect(probe2).toBe("ok")
    expect(kernel.retries.circuitState("acme").state).toBe("closed")
  })

  it("computes deterministic backoff with jitter", () => {
    const {kernel} = setupKernel({
      config: {retries: {maxAttempts: 5, backoffMs: 100, maxBackoffMs: 1000, multiplier: 2, jitter: 0.5}},
    })
    const first = kernel.retries.backoff(1, "key")
    const second = kernel.retries.backoff(1, "key")
    expect(first).toBe(second)
    expect(first).toBeGreaterThanOrEqual(50)
    expect(first).toBeLessThanOrEqual(150)
    expect(kernel.retries.backoff(2, "key")).toBeLessThanOrEqual(1000)
  })
})

describe("typed clients", () => {
  it("generates client metadata and invokes operations with auth, rate-limit and retries", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        return {status: 200, headers: {"x-ratelimit-remaining": "99", "x-request-id": "req-42"}, data: {items: [{id: "1"}], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    const {kernel} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const metadata = await kernel.clients.metadata("acme", ctx())
    expect(metadata.connectorId).toBe("acme")
    expect(metadata.operations.map(operation => operation.name)).toEqual(["list", "create"])
    expect(metadata.operations[0].outputSchema.required).toEqual(["items"])
    const {connectionId} = await connectOAuth(kernel, ctx())
    const result = await kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
      input: {limit: 10},
      idempotencyKey: "idem-list-1",
    }, ctx())
    expect(result.status).toBe(200)
    expect(result.data).toEqual({items: [{id: "1"}], nextCursor: null})
    expect(result.requestId).toBe("req-42")
    expect(result.refreshed).toBe(false)
    const listCall = transport.calls.find(call => call.url.includes("/items"))!
    expect(listCall.headers?.authorization).toBe("Bearer access-token-1")
    expect(listCall.headers?.["idempotency-key"]).toBe("idem-list-1")
    const rate = await kernel.rateLimits.status("acme", connectionId, ctx()) as any
    expect(rate.used).toBeGreaterThanOrEqual(1)
  })

  it("refreshes once on 401 and retries with the new token", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) {
        if (req.body?.grant_type === "refresh_token") {
          return tokenResponse({access_token: "access-token-2", refresh_token: "refresh-token-2"})
        }
        return tokenResponse()
      }
      if (req.url.includes("/items")) {
        if (req.headers?.authorization === "Bearer access-token-1") return {status: 401, data: {error: "expired"}}
        if (req.headers?.authorization === "Bearer access-token-2") {
          return {status: 200, data: {items: [], nextCursor: null}}
        }
      }
      return {status: 200, data: {}}
    })
    const {kernel, clock} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const result = await kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
    }, ctx())
    expect(result.refreshed).toBe(true)
    expect(result.data).toEqual({items: [], nextCursor: null})
    const refreshCalls = transport.calls.filter(call => call.url.endsWith("/oauth/token") && call.body?.grant_type === "refresh_token")
    expect(refreshCalls.length).toBe(1)
    const connection = await kernel.oauth.getConnection(connectionId, ctx())
    expect(connection.status).toBe("active")
    expect(clock.now()).toBeGreaterThan(0)
  })

  it("marks reconnect_required when the refresh fails", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) {
        if (req.body?.grant_type === "refresh_token") return {status: 400, data: {error: "invalid_grant"}}
        return tokenResponse()
      }
      if (req.url.includes("/items")) return {status: 401, data: {error: "expired"}}
      return {status: 200, data: {}}
    })
    const {kernel} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    await expect(kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code})
    const connection = await kernel.oauth.getConnection(connectionId, ctx())
    expect(connection.status).toBe("reconnect_required")
    expect(connection.reconnectReason).toBe("refresh_rejected")
    const refreshCalls = transport.calls.filter(call => call.body?.grant_type === "refresh_token")
    expect(refreshCalls.length).toBe(1)
    expect(kernel.events.published().some(event =>
      event.name === "integrations.connection.error" && (event.payload as any).reconnectRequired === true,
    )).toBe(true)
  })

  it("detects schema drift, marks the connector incompatible and never leaks secrets in errors", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) return {status: 200, data: {unexpected: true}}
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    await expect(kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.SCHEMA_DRIFT.code})
    const integration = await adapter.integrations.findOne({connectorId: "acme"})
    expect(integration?.compatible).toBe(false)
    expect(kernel.events.published().some(event => event.name === "integrations.schema-drift.detected")).toBe(true)
    const errorEvidence = JSON.stringify(await adapter.audits.findMany())
    expect(errorEvidence).not.toContain("access-token-1")
    expect(errorEvidence).not.toContain("refresh-token-1")
    await expect(kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE.code})
  })

  it("validates client input against the declared schema", async () => {
    const {kernel} = setupKernel({transport: createFakeTransport(() => tokenResponse())})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    await expect(kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "create",
      input: {},
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.VALIDATION_FAILED.code})
  })

  it("refuses client calls when queries exceed the customer rate window", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) return {status: 200, data: {items: [], nextCursor: null}}
      return {status: 200, data: {}}
    })
    const {kernel} = setupKernel({
      transport,
      config: {rateLimit: {defaultLimit: 1, defaultWindowSeconds: 60, defaultBackoffMs: 1000, maxBackoffMs: 60_000, maxQueue: 10}},
    })
    await kernel.connectors.declare(oauthConnector({rateLimit: {limit: 1, windowSeconds: 60}}), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    await kernel.clients.invoke({connectorId: "acme", connectionId, operation: "list"}, ctx())
    await expect(kernel.clients.invoke({connectorId: "acme", connectionId, operation: "list"}, ctx()))
      .rejects.toMatchObject({code: INTEGRATIONS_ERRORS.RATE_LIMITED.code})
  })
})
