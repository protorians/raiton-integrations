import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {INTEGRATIONS_ERRORS} from "../source/errors.ts"
import type {KernelHarness} from "./helpers.ts"
import {
  clean,
  connectOAuth,
  createFakeTransport,
  ctx,
  oauthConnector,
  setupKernel,
  tokenResponse,
} from "./helpers.ts"

function queryOf(url: string): URLSearchParams {
  return new URL(url, "https://transport.test").searchParams
}

describe("synchronisations", () => {
  it("runs a full sync, updates the cursor once and stores idempotent mappings", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        const cursor = queryOf(req.url).get("cursor")
        if (!cursor) {
          return {status: 200, data: {items: [{id: "a", version: 1, name: "A"}, {id: "b", version: 1, name: "B"}], nextCursor: "c1"}}
        }
        return {status: 200, data: {items: [{id: "c", version: 1, name: "C"}], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())

    const started = await kernel.sync.start({connectorId: "acme", connectionId, mode: "full"}, ctx())
    expect(started.job.status).toBe("completed")
    expect(started.job.mode).toBe("full")
    expect(started.job.pagesProcessed).toBe(2)
    expect(started.job.processed).toBe(3)
    expect(started.job.created).toBe(3)
    expect(started.job.updated).toBe(0)
    expect(started.job.skipped).toBe(0)
    expect(started.job.cursor).toBe("c1")
    expect(started.job.completeCursor).toBe("c1")
    expect(started.job.history.length).toBe(3)
    expect(started.cursor?.position).toBe("c1")
    expect(started.cursor?.version).toBe(1)
    expect(started.cursor?.lastJobId).toBe(started.job.id)
    expect(await adapter.mappings.findMany({kind: "record"})).toHaveLength(3)
    expect(await adapter.syncCursors.count()).toBe(1)
    const events = kernel.events.published().map(event => event.name)
    expect(events).toContain("integrations.sync.started")
    expect(events).toContain("integrations.sync.completed")
    expect(await adapter.audits.findOne({action: "sync.complete"})).toBeTruthy()
    const status = await kernel.sync.status(started.job.id, ctx())
    expect(status.job.status).toBe("completed")
    expect(status.error).toBeNull()
    expect((await kernel.sync.list({connectionId}, ctx())).length).toBe(1)
  })

  it("reads the cursor for incremental sync and skips duplicate/older records", async () => {
    let incremental = false
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        const cursor = queryOf(req.url).get("cursor")
        if (!cursor) return {status: 200, data: {items: [{id: "a", version: 1}], nextCursor: "c1"}}
        if (!incremental) return {status: 200, data: {items: [{id: "c", version: 1}], nextCursor: null}}
        if (cursor === "c1") {
          return {
            status: 200,
            data: {
              items: [
                {id: "c", version: 1},
                {id: "c", version: 0},
                {id: "d", version: 2},
              ],
              nextCursor: "c2",
            },
          }
        }
        return {status: 200, data: {items: [], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const full = await kernel.sync.start({connectorId: "acme", connectionId, mode: "full"}, ctx())
    expect(full.job.status).toBe("completed")
    expect(full.cursor?.position).toBe("c1")
    incremental = true
    const incrementalResult = await kernel.sync.start({connectorId: "acme", connectionId, mode: "incremental"}, ctx())
    expect(incrementalResult.job.status).toBe("completed")
    expect(incrementalResult.job.startCursor).toBe("c1")
    expect(incrementalResult.job.created).toBe(1)
    expect(incrementalResult.job.skipped).toBe(2)
    expect(incrementalResult.cursor?.position).toBe("c2")
    expect(incrementalResult.cursor?.version).toBe(2)
    expect(await adapter.mappings.findMany({kind: "record"})).toHaveLength(3)
    const listCall = transport.calls.find(call => call.url.includes("cursor=c1"))
    expect(listCall).toBeTruthy()
  })

  it("prevents concurrent sync with a per-connection lock", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) return {status: 200, data: {items: [], nextCursor: null}}
      return {status: 200, data: {}}
    })
    const {kernel} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const started = await kernel.sync.start({connectorId: "acme", connectionId}, ctx())
    expect(started.job.status).toBe("completed")
    // Simulate a concurrent running job holding the connection lock.
    await kernel.adapter.syncJobs.create({
      connectorId: "acme",
      connectionId,
      mode: "incremental",
      status: "running",
      operation: "list",
      cursor: null,
      startCursor: null,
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
      idempotencyKey: null,
      params: {},
      batchSize: 10,
      maxPages: 10,
      startedAt: kernel.iso(),
      completedAt: null,
      failedAt: null,
      pausedAt: null,
      history: [],
      tenantId: null,
      organizationId: null,
    })
    await expect(kernel.sync.start({connectorId: "acme", connectionId}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.SYNC_LOCKED.code,
    })
  })

  it("does not advance the cursor on failure and replays idempotently", async () => {
    let failPageTwo = true
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        const cursor = queryOf(req.url).get("cursor")
        if (!cursor) {
          return {status: 200, data: {items: [{id: "a", version: 1}], nextCursor: "c1"}}
        }
        if (failPageTwo) return {status: 400, data: {error: "bad_page"}}
        return {
          status: 200,
          data: {items: [{id: "a", version: 1}, {id: "b", version: 1}], nextCursor: null},
        }
      }
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const failed = await kernel.sync.start({connectorId: "acme", connectionId, mode: "full"}, ctx())
    expect(failed.job.status).toBe("failed")
    expect(failed.job.error?.code).toBe(INTEGRATIONS_ERRORS.VALIDATION_FAILED.code)
    expect(failed.job.history.some(entry => entry.status === "failed")).toBe(true)
    expect(await adapter.syncCursors.count()).toBe(0)
    expect(failed.cursor).toBeNull()
    expect(await adapter.mappings.findMany({kind: "record"})).toHaveLength(1)
    expect(kernel.events.published().some(event => event.name === "integrations.sync.failed")).toBe(true)

    failPageTwo = false
    const replayed = await kernel.sync.replay(failed.job.id, ctx())
    expect(replayed.job.status).toBe("completed")
    expect(replayed.job.attempts).toBe(2)
    expect(replayed.cursor?.position).toBe("c1")
    expect(await adapter.mappings.findMany({kind: "record"})).toHaveLength(2)
    expect(replayed.job.created).toBe(2)
    expect(kernel.events.published().some(event => event.name === "integrations.sync.resumed")).toBe(true)
    const cursorReads = await adapter.syncCursors.findMany()
    expect(cursorReads.length).toBe(1)
    expect(replayed.cursor?.position).toBe("c1")
  })

  it("pauses a sync when rate-limited without losing the cursor and resumes later", async () => {
    let limited = true
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        if (limited) return {status: 429, headers: {"retry-after": "30"}, data: {error: "slow_down"}}
        return {status: 200, data: {items: [{id: "a", version: 1}], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    const {kernel, adapter, clock} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector({rateLimit: {limit: 10, windowSeconds: 60}}), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const paused = await kernel.sync.start({connectorId: "acme", connectionId, mode: "full"}, ctx())
    expect(paused.job.status).toBe("paused")
    expect(paused.job.pauseReason).toBe("RATE_LIMITED")
    expect(paused.job.retryAt).toBeTruthy()
    expect(paused.job.cursor).toBeNull()
    expect(await adapter.syncCursors.count()).toBe(0)
    const rate = await kernel.rateLimits.status("acme", connectionId, ctx()) as any
    expect(rate.queue.length).toBe(1)
    expect(rate.backoffUntil).toBeTruthy()

    limited = false
    clock.advance(61_000)
    const resumed = await kernel.sync.resume(paused.job.id, ctx())
    expect(resumed.job.status).toBe("completed")
    expect(resumed.cursor?.position).toBeNull()
    expect(await adapter.mappings.findMany({kind: "record"})).toHaveLength(1)
  })

  it("buffers provider webhooks during a sync and applies them in declared order", async () => {
    let harness: KernelHarness
    const transport = createFakeTransport(async req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        await harness.kernel.sync.bufferWebhook({
          connectorId: "acme",
          connectionId: req.connectionId!,
          event: "item.updated",
          order: 2,
          payload: {id: "second"},
        }, ctx())
        await harness.kernel.sync.bufferWebhook({
          connectorId: "acme",
          connectionId: req.connectionId!,
          event: "item.created",
          order: 1,
          payload: {id: "first"},
        }, ctx())
        return {status: 200, data: {items: [{id: "a", version: 1}], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    harness = setupKernel({transport})
    const {kernel, adapter} = harness
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const bufferedDuringRun: string[] = []
    const subscription = await kernel.sync.subscribeWebhook({connectorId: "acme", connectionId, events: ["item.created", "item.updated"]}, ctx())
    expect(subscription.status).toBe("active")
    const result = await kernel.sync.start({connectorId: "acme", connectionId}, ctx())
    expect(result.job.status).toBe("completed")
    const events = await kernel.sync.webhookEvents(connectionId, ctx())
    expect(events.map(event => event.event)).toEqual(["item.created", "item.updated"])
    expect(events.map(event => event.payload)).toEqual([{id: "first"}, {id: "second"}])
    expect(events.every(event => event.status === "applied")).toBe(true)
    expect(events.every(event => event.appliedAt)).toBe(true)
    expect(await adapter.webhookEvents.count({status: "buffered"})).toBe(0)
    expect(bufferedDuringRun).toEqual([])
  })

  it("refuses and pauses jobs when the connector is disabled", async () => {
    let harness: KernelHarness
    let disableDuringPage = true
    const transport = createFakeTransport(async req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        if (disableDuringPage) {
          disableDuringPage = false
          await harness.kernel.connectors.disable("acme", "maintenance", ctx())
          return {status: 200, data: {items: [{id: "a", version: 1}], nextCursor: "c1"}}
        }
        return {status: 200, data: {items: [], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    harness = setupKernel({transport})
    const {kernel} = harness
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    const paused = await kernel.sync.start({connectorId: "acme", connectionId}, ctx())
    expect(paused.job.status).toBe("paused")
    expect(paused.job.pauseReason).toBe("CONNECTOR_DISABLED")
    expect(paused.job.history.some(entry => entry.errorCode === INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.code)).toBe(true)
    await expect(kernel.sync.start({connectorId: "acme", connectionId}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTOR_DISABLED.code,
    })
    await kernel.connectors.enable("acme", ctx())
    disableDuringPage = false
    const resumed = await kernel.sync.resume(paused.job.id, ctx())
    expect(resumed.job.status).toBe("completed")
  })
})

describe("diagnostics and quotas", () => {
  it("reports connection errors, token expiry, quotas, syncs and compatibility", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) {
        if (req.body?.grant_type === "refresh_token") return {status: 400, data: {error: "invalid_grant"}}
        return tokenResponse({expires_in: 60})
      }
      if (req.url.includes("/items")) return {status: 401, data: {error: "expired"}}
      return {status: 200, data: {}}
    })
    const {kernel, clock} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(kernel, ctx())
    await expect(kernel.clients.invoke({connectorId: "acme", connectionId, operation: "list"}, ctx())).rejects.toBeTruthy()
    await expect(kernel.sync.start({connectorId: "acme", connectionId}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code,
    })
    clock.advance(120_000)
    const report = await kernel.status.report({}, ctx())
    expect(report.connections.length).toBe(1)
    expect(report.errors.some(error => error.cause === "refresh_rejected" || error.code === INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code)).toBe(true)
    expect(report.errors.every(error => Boolean(error.remediation))).toBe(true)
    expect(report.tokens.reconnectRequired).toBe(1)
    expect(report.tokens.expired).toBe(1)
    expect(report.quotas.map(quota => quota.dimension)).toEqual(["connections", "syncJobs", "credentials"])
    expect(report.compatibility.compatible).toEqual(["acme"])
    expect(report.syncs.total).toBe(0)
    expect(report.status).not.toBe("healthy")
  })

  it("enforces connection quotas with INTEGRATIONS_QUOTA_EXCEEDED", async () => {
    const {kernel} = setupKernel({
      config: {quotas: {maxConnections: 1}},
      transport: createFakeTransport(() => tokenResponse()),
    })
    await kernel.connectors.declare(oauthConnector(), ctx())
    await connectOAuth(kernel, ctx())
    await expect(kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/other-callback",
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.QUOTA_EXCEEDED.code})
  })

  it("supports status queries through the CQRS handler contract", async () => {
    const {kernel} = setupKernel()
    await kernel.connectors.declare(oauthConnector(), ctx())
    const report = await kernel.status.report({connectorId: "acme"}, ctx())
    expect(report.connectors[0].connectorId).toBe("acme")
    expect(report.capabilities).toContain("sync")
  })
})
