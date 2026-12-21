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

describe("connectors", () => {
  it("declares, lists, enables and disables connectors with schema validation", async () => {
    const {kernel} = setupKernel()
    const declared = await kernel.connectors.declare(oauthConnector(), ctx())
    expect(declared.connectorId).toBe("acme")
    expect(declared.authType).toBe("oauth2")
    expect(declared.scopes).toEqual(["read", "write"])
    expect(declared.operations.map(operation => operation.name)).toEqual(["list", "create"])
    expect(declared.mappings.length).toBe(2)
    expect(JSON.stringify(declared)).not.toContain("acme-client-secret")
    expect((await kernel.connectors.list({}, ctx())).length).toBe(1)
    expect((await kernel.connectors.get("acme", ctx())).provider).toBe("acme")

    await expect(kernel.connectors.declare(oauthConnector(), ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTOR_CONFLICT.code,
    })
    await expect(kernel.connectors.declare({
      id: "bad",
      name: "Bad",
      schemas: {output: {type: "weird"}},
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.CONNECTOR_INVALID.code})
    await expect(kernel.connectors.declare({
      id: "bad2",
      name: "Bad2",
      schemas: {output: {type: "object", properties: {x: {type: 42}}}},
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.CONNECTOR_INVALID.code})
    await expect(kernel.connectors.declare({id: "bad3", name: ""}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.CONNECTOR_INVALID.code,
    })
    await expect(kernel.connectors.declare({
      ...oauthConnector({id: "bad4"}),
      operations: [{name: "a"}, {name: "a"}],
    }, ctx())).rejects.toMatchObject({code: INTEGRATIONS_ERRORS.CONNECTOR_INVALID.code})

    const disabled = await kernel.connectors.disable("acme", "maintenance", ctx())
    expect(disabled.enabled).toBe(false)
    expect(disabled.status).toBe("disabled")
    expect(disabled.disabledReason).toBe("maintenance")
    const enabled = await kernel.connectors.enable("acme", ctx())
    expect(enabled.enabled).toBe(true)
  })
})

describe("OAuth lifecycle", () => {
  it("builds a deterministic authorization URL with state and PKCE", async () => {
    const {kernel} = setupKernel({transport: createFakeTransport(() => tokenResponse())})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const first = await kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/callback",
      scopes: ["read"],
    }, ctx())
    const second = await kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/callback",
      scopes: ["read"],
    }, ctx())
    expect(first.state).toBe(second.state)
    expect(first.codeChallenge).toBe(second.codeChallenge)
    expect(first.state).toStartWith("st_")
    const url = new URL(first.url)
    expect(url.origin + url.pathname).toBe("https://acme.test/oauth/authorize")
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("client_id")).toBe("acme-client")
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.test/callback")
    expect(url.searchParams.get("scope")).toBe("read")
    expect(url.searchParams.get("state")).toBe(first.state)
    expect(url.searchParams.get("code_challenge")).toBe(first.codeChallenge)
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(first.connectionId).toBe(second.connectionId)
    const connection = await kernel.oauth.getConnection(first.connectionId, ctx())
    expect(connection.status).toBe("pending")
    expect(JSON.stringify(connection)).not.toContain(first.codeVerifier)
  })

  it("exchanges the code, verifies scopes and stores encrypted credentials", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const authorized = await kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/callback",
    }, ctx())
    const result = await kernel.oauth.callback({
      state: authorized.state,
      code: "auth-code-secret",
    }, ctx())
    expect(result.connection.status).toBe("active")
    expect(result.connection.grantedScopes).toEqual(["read", "write"])
    expect(result.credential.hasAccessToken).toBe(true)
    expect(result.credential.hasRefreshToken).toBe(true)
    expect((result.credential as any).accessToken).toBeUndefined()
    expect((result.credential as any).encrypted).toBeUndefined()

    const exchange = transport.calls.find(call => call.url.endsWith("/oauth/token"))!
    expect(exchange.body).toMatchObject({
      grant_type: "authorization_code",
      code: "auth-code-secret",
      client_id: "acme-client",
      client_secret: "acme-client-secret",
      code_verifier: authorized.codeVerifier,
    })

    const rawCredentials = await adapter.credentials.findMany()
    expect(rawCredentials.length).toBe(1)
    expect(rawCredentials[0].encrypted.provider).toBe("local")
    const rawJSON = JSON.stringify(rawCredentials)
    expect(rawJSON).not.toContain("access-token-1")
    expect(rawJSON).not.toContain("refresh-token-1")
    expect(JSON.stringify(await adapter.integrations.findMany())).not.toContain("acme-client-secret")
    const evidence = JSON.stringify({
      events: kernel.events.published(),
      audits: await adapter.audits.findMany(),
    })
    expect(evidence).not.toContain("access-token-1")
    expect(evidence).not.toContain("refresh-token-1")
    expect(evidence).not.toContain("acme-client-secret")

    const verified = await kernel.credentials.verify({
      credentialId: result.credential.id,
      requiredScopes: ["read"],
    }, ctx())
    expect(verified.valid).toBe(true)
    const missing = await kernel.credentials.verify({
      credentialId: result.credential.id,
      requiredScopes: ["admin"],
    }, ctx())
    expect(missing.valid).toBe(false)
    expect(missing.missingScopes).toEqual(["admin"])
  })

  it("rejects an invalid state and insufficient scopes", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse({scope: "read"})
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const authorized = await kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/callback",
    }, ctx())
    await expect(kernel.oauth.callback({state: "wrong-state", code: "abc"}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID.code,
    })
    await expect(kernel.oauth.callback({state: authorized.state, code: "abc"}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code,
    })
    expect(await adapter.credentials.count()).toBe(0)
    const connection = await kernel.oauth.getConnection(authorized.connectionId, ctx())
    expect(connection.status).toBe("error")
    expect(connection.lastError?.code).toBe(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code)
  })

  it("expires an OAuth state after its TTL", async () => {
    const {kernel, clock} = setupKernel({transport: createFakeTransport(() => tokenResponse())})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const authorized = await kernel.oauth.authorize({
      connectorId: "acme",
      redirectUri: "https://app.test/callback",
    }, ctx())
    clock.advance(11 * 60 * 1000)
    await expect(kernel.oauth.callback({state: authorized.state, code: "abc"}, ctx())).rejects.toMatchObject({
      code: INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID.code,
    })
  })

  it("revokes a connection and its credentials idempotently", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.endsWith("/oauth/revoke")) return {status: 200, data: {revoked: true}}
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId, credentialId} = await connectOAuth(kernel, ctx())
    const revoked = await kernel.oauth.revoke(connectionId, ctx())
    expect(revoked.status).toBe("revoked")
    const rawCredential = await adapter.credentials.findById(credentialId)
    expect(rawCredential?.status).toBe("revoked")
    const revokeCall = transport.calls.find(call => call.url.endsWith("/oauth/revoke"))!
    expect(revokeCall.body).toMatchObject({token: "refresh-token-1"})
    expect(revokeCall.body).not.toHaveProperty("access_token")
    expect(kernel.events.published().some(event => event.name === "integrations.connection.revoked")).toBe(true)
    expect((await kernel.oauth.revoke(connectionId, ctx())).status).toBe("revoked")
  })

  it("connects an API key connector with encrypted storage", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.includes("/invoice")) return {status: 200, data: {id: "inv-1", total: 42}}
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(apiKeyConnector(), ctx())
    const connected = await kernel.oauth.connectApiKey({
      connectorId: "billing",
      apiKey: "billing-secret-key",
    }, ctx())
    expect(connected.connection.status).toBe("active")
    expect(JSON.stringify(await adapter.credentials.findMany())).not.toContain("billing-secret-key")
    const result = await kernel.clients.invoke({
      connectorId: "billing",
      connectionId: connected.connection.id,
      operation: "getInvoice",
      input: {id: "inv-1"},
    }, ctx())
    expect(result.data).toEqual({id: "inv-1", total: 42})
    const call = transport.calls[0]
    expect(call.headers?.["X-Billing-Key"]).toBe("billing-secret-key")
    expect(call.url).toContain("https://billing.test/invoice")
  })

  it("uses vault hooks to encrypt and decrypt credential secrets", async () => {
    const encryptCalls: unknown[] = []
    const decryptCalls: unknown[] = []
    const signatureCalls: unknown[] = []
    const transport = createFakeTransport(req => {
      if (req.url.includes("/items")) return {status: 200, data: {items: [], nextCursor: null}}
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({
      transport,
      hooks: {
        vault: {
          encrypt(value) {
            encryptCalls.push(value)
            return {cipher: Buffer.from(JSON.stringify(value)).toString("base64")}
          },
          decrypt(value) {
            decryptCalls.push(value)
            const sealed = (value as any).cipher as string
            return JSON.parse(Buffer.from(sealed, "base64").toString("utf-8"))
          },
          sign(value) {
            signatureCalls.push(value)
            return "signed-evidence"
          },
        },
      },
    })
    await kernel.connectors.declare(apiKeyConnector(), ctx())
    const connected = await kernel.oauth.connectApiKey({connectorId: "billing", apiKey: "vault-secret-key"}, ctx())
    expect(encryptCalls.length).toBe(1)
    const raw = await adapter.credentials.findById(connected.credential.id)
    expect(raw?.encrypted.provider).toBe("vault")
    expect(JSON.stringify(raw)).not.toContain("vault-secret-key")
    expect(decryptCalls.length).toBeGreaterThan(0)
    expect(signatureCalls.length).toBeGreaterThan(0)
    const audit = await adapter.audits.findOne({action: "connection.connect"})
    expect(audit?.metadata?.signature).toBe("signed-evidence")
  })
})

describe("credential rotation", () => {
  it("uses the new secret after rotation and revokes the old credential", async () => {
    const seenAuth: Array<string | undefined> = []
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse()
      if (req.url.includes("/items")) {
        seenAuth.push(req.headers?.authorization)
        return {status: 200, data: {items: [], nextCursor: null}}
      }
      return {status: 200, data: {}}
    })
    const {kernel, adapter} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {connectionId, credentialId} = await connectOAuth(kernel, ctx())
    const rotated = await kernel.credentials.rotate({
      connectionId,
      secret: {accessToken: "rotated-access-token", refreshToken: "rotated-refresh-token"},
      scopes: ["read", "write"],
    }, ctx())
    expect(rotated.version).toBe(2)
    expect(rotated.status).toBe("active")
    const old = await adapter.credentials.findById(credentialId)
    expect(old?.status).toBe("revoked")
    const newRaw = await adapter.credentials.findById(rotated.id)
    expect(newRaw?.status).toBe("active")
    const connection = await kernel.oauth.getConnection(connectionId, ctx())
    expect(connection.credentialId).toBe(rotated.id)

    await kernel.clients.invoke({
      connectorId: "acme",
      connectionId,
      operation: "list",
    }, ctx())
    expect(seenAuth[0]).toBe("Bearer rotated-access-token")
    expect(kernel.events.published().some(event =>
      event.name === "integrations.credential.rotated"
      && (event.payload as any).credentialId === rotated.id,
    )).toBe(true)
    const auditJSON = JSON.stringify(await adapter.audits.findMany())
    expect(auditJSON).not.toContain("rotated-access-token")
    expect(auditJSON).not.toContain("access-token-1")
  })

  it("detects expired credentials during verification and reveal", async () => {
    const transport = createFakeTransport(req => {
      if (req.url.endsWith("/oauth/token")) return tokenResponse({expires_in: 60})
      return {status: 200, data: {}}
    })
    const {kernel, clock} = setupKernel({transport})
    await kernel.connectors.declare(oauthConnector(), ctx())
    const {credentialId} = await connectOAuth(kernel, ctx())
    clock.advance(61_000)
    const verification = await kernel.credentials.verify({credentialId}, ctx())
    expect(verification.valid).toBe(false)
    expect(verification.expired).toBe(true)
    expect(verification.reason).toBe("expired")
    const status = await kernel.credentials.status(credentialId, ctx())
    expect(status.expired).toBe(true)
  })
})
