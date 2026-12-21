import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../source/errors.ts"
import {sanitizeSecrets} from "../source/events.ts"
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

describe("multi-tenant and organization isolation", () => {
  it("requires a resolved tenant in multi-tenant mode", async () => {
    const {kernel} = setupKernel({config: {multiTenant: true}})
    await expect(kernel.connectors.declare(oauthConnector(), {})).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.TENANT_REQUIRED.code,
    })
    await expect(kernel.status.report({}, {})).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.TENANT_REQUIRED.code,
    })
  })

  it("isolates connections, credentials and syncs per tenant and organization", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) return {status: 200, data: {items: [], nextCursor: null}}
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({config: {multiTenant: true}, transport})
    const alpha = ctx({tenantId: "alpha", organizationId: "org-a"})
    const alphaOther = ctx({tenantId: "alpha", organizationId: "org-b"})
    const beta = ctx({tenantId: "beta", organizationId: "org-c"})
    await kernel.connectors.declare(oauthConnector(), alpha)
    await kernel.connectors.declare(oauthConnector(), beta)
    const first = await connectOAuth(kernel, alpha)
    const second = await connectOAuth(kernel, beta)

    expect((await kernel.oauth.listConnections({}, alpha)).map(connection => connection.id)).toEqual([first.connectionId])
    expect((await kernel.oauth.listConnections({}, beta)).map(connection => connection.id)).toEqual([second.connectionId])
    expect(await kernel.oauth.listConnections({}, alphaOther)).toEqual([])

    // Foreign/absent resources return the exact same not-found refusal.
    await expect(kernel.oauth.getConnection(first.connectionId, beta)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND.code,
    })
    await expect(kernel.oauth.getConnection("missing", beta)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND.code,
    })
    await expect(kernel.oauth.getConnection(first.connectionId, alphaOther)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND.code,
    })
    await expect(kernel.credentials.get(first.credentialId, beta)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND.code,
    })
    await expect(kernel.credentials.verify({credentialId: first.credentialId}, beta)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND.code,
    })
    const sync = await kernel.sync.start({connectorId: "acme", connectionId: first.connectionId}, alpha)
    expect(sync.job.status).toBe("completed")
    await expect(kernel.sync.status(sync.job.id, beta)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.SYNC_NOT_FOUND.code,
    })
    await expect(kernel.sync.status(sync.job.id, alphaOther)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.SYNC_NOT_FOUND.code,
    })
    expect((await kernel.sync.list({}, beta)).length).toBe(0)
    expect((await kernel.sync.list({}, alpha)).length).toBe(1)
    await expect(kernel.sync.start({connectorId: "acme", connectionId: second.connectionId}, alpha)).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND.code,
    })
    const auditCount = await adapter.audits.count()
    expect(auditCount).toBeGreaterThan(0)
    const betaAudits = await kernel.audit.list({}, beta)
    expect(betaAudits.every(audit => audit.tenantId === "beta")).toBe(true)
  })
})

describe("capability gating", () => {
  it("fails disabled capabilities with INTEGRATIONS_CAPABILITY_DISABLED and writes nothing", async () => {
    const {kernel, adapter} = setupKernel({
      config: {capabilities: ["foundation", "connectors"]},
      transport: createFakeTransport(() => tokenResponse()),
    })
    await kernel.connectors.declare(oauthConnector(), ctx())
    const expected = INTEGRATIONS_ERRORS.CAPABILITY_DISABLED.code
    await expect(kernel.oauth.authorize({connectorId: "acme", redirectUri: "https://app.test/cb"}, ctx()))
      .rejects.toMatchObject({code: expected})
    await expect(kernel.credentials.store({
      connectionId: "missing",
      secret: {accessToken: "token"},
    }, ctx())).rejects.toMatchObject({code: expected})
    await expect(kernel.rateLimits.enforce({connectorId: "acme"}, ctx())).rejects.toMatchObject({code: expected})
    await expect(kernel.retries.execute({connectorId: "acme"}, async () => "ok")).rejects.toMatchObject({code: expected})
    await expect(kernel.clients.metadata("acme", ctx())).rejects.toMatchObject({code: expected})
    await expect(kernel.sync.start({connectorId: "acme", connectionId: "x"}, ctx())).rejects.toMatchObject({code: expected})
    expect(await adapter.connections.count()).toBe(0)
    expect(await adapter.credentials.count()).toBe(0)
    expect(await adapter.syncJobs.count()).toBe(0)
  })

  it("keeps data intact but closes routes when a capability is disabled after use", async () => {
    const adapter = new (await import("../source/adapters/memory.ts")).MemoryIntegrationsAdapter()
    const first = setupKernel({
      adapter,
      config: {capabilities: ["foundation", "connectors", "oauth", "credentials"]},
      transport: createFakeTransport(req => req.url.endsWith("/oauth/token") ? tokenResponse() : {status: 200, data: {}}),
    })
    await first.kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(first.kernel, ctx())
    const second = setupKernel({adapter, config: {capabilities: ["foundation", "connectors"]}})
    await expect(second.kernel.oauth.getConnection(connectionId, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CAPABILITY_DISABLED.code,
    })
    expect(await adapter.connections.count()).toBe(1)
    expect((await second.kernel.connectors.list({}, ctx())).length).toBe(1)
  })
})

describe("hooks, quotas and sanitization", () => {
  it("invokes compliance, notify, workflow and agents hooks with sanitized payloads", async () => {
    const evidence: any[] = []
    const notifications: any[] = []
    const workflowEvents: any[] = []
    const {kernel} = setupKernel({
      hooks: {
        compliance: {evidence: entry => { evidence.push(entry) }},
        notify: {send: entry => { notifications.push(entry) }},
        workflow: {trigger: entry => { workflowEvents.push(entry) }},
        agents: {resources: () => [{name: "custom-resource"}]},
      },
    })
    await kernel.connectors.declare(apiKeyConnector(), ctx())
    await kernel.oauth.connectApiKey({connectorId: "billing", apiKey: "secret-api-key-123"}, ctx())
    expect(evidence.length).toBeGreaterThan(0)
    expect(evidence.every(entry => typeof entry.action === "string" && Boolean(entry.decision))).toBe(true)
    expect(workflowEvents.some(entry => entry.name === "connection.activated")).toBe(true)
    expect(JSON.stringify({evidence, workflowEvents})).not.toContain("secret-api-key-123")
    expect(kernel.agentResources().some((resource: any) => resource.name === "@raiton/integrations")).toBe(true)
    expect(kernel.agentResources().some((resource: any) => resource.name === "custom-resource")).toBe(true)

    // Trigger a connection error so notify is called with a sanitized message.
    const failing = setupKernel({
      hooks: {notify: {send: entry => { notifications.push(entry) }}},
      transport: createFakeTransport(req => req.url.endsWith("/oauth/token") ? tokenResponse({scope: "read"}) : {status: 200, data: {}}),
    })
    await failing.kernel.connectors.declare(oauthConnector(), ctx())
    const authorized = await failing.kernel.oauth.authorize({connectorId: "acme", redirectUri: "https://app.test/cb"}, ctx())
    await expect(failing.kernel.oauth.callback({state: authorized.state, code: "oauth-code-secret"}, ctx())).rejects.toBeTruthy()
    expect(notifications.length).toBe(1)
    expect(notifications[0].type).toBe("integration.connection.error")
    expect(JSON.stringify(notifications)).not.toContain("oauth-code-secret")
    clean()
  })

  it("redacts token, authorization, code and secret keys recursively", () => {
    const sanitized = sanitizeSecrets({
      accessToken: "a",
      refresh_token: "b",
      authorization: "Bearer xyz",
      code: "auth-code",
      clientSecret: "c",
      credential: {nested: "d"},
      headers: {Authorization: "Bearer xyz"},
      safe: {visible: true, items: [{token: "t", name: "ok"}]},
    }) as any
    expect(sanitized.accessToken).toBe("[redacted]")
    expect(sanitized.refresh_token).toBe("[redacted]")
    expect(sanitized.authorization).toBe("[redacted]")
    expect(sanitized.code).toBe("[redacted]")
    expect(sanitized.clientSecret).toBe("[redacted]")
    expect(sanitized.credential).toBe("[redacted]")
    expect(sanitized.headers.Authorization).toBe("[redacted]")
    expect(sanitized.safe.visible).toBe(true)
    expect(sanitized.safe.items[0]).toEqual({token: "[redacted]", name: "ok"})
  })

  it("enforces credential and sync job quotas", async () => {
    const credentialsHarness = setupKernel({
      config: {quotas: {maxCredentials: 1}},
      transport: createFakeTransport(req => req.url.endsWith("/oauth/token") ? tokenResponse() : {status: 200, data: {}}),
    })
    await credentialsHarness.kernel.connectors.declare(apiKeyConnector(), ctx())
    const connected = await credentialsHarness.kernel.oauth.connectApiKey({connectorId: "billing", apiKey: "key-1"}, ctx())
    await expect(credentialsHarness.kernel.credentials.store({
      connectionId: connected.connection.id,
      secret: {apiKey: "key-2"},
      kind: "apiKey",
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.QUOTA_EXCEEDED.code})

    const syncHarness = setupKernel({
      config: {quotas: {maxSyncJobs: 1}},
      transport: createFakeTransport(req => req.url.endsWith("/oauth/token") ? tokenResponse() : {status: 200, data: {items: [], nextCursor: null}}),
    })
    await syncHarness.kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId} = await connectOAuth(syncHarness.kernel, ctx())
    const started = await syncHarness.kernel.sync.start({connectorId: "acme", connectionId}, ctx())
    expect(started.job.status).toBe("completed")
    await expect(syncHarness.kernel.sync.start({connectorId: "acme", connectionId}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.QUOTA_EXCEEDED.code,
    })
  })
})
