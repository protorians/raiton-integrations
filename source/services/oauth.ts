import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import {
  base64url,
  networkErrorCode,
  parseScopeString,
  safeErrorMessage,
  sha256Hex,
} from "./shared.ts"
import type {
  ApiKeyConnectInput,
  Connection,
  ConnectionStatus,
  ConnectionView,
  CredentialView,
  Integration,
  IntegrationsContext,
  OAuthAuthorizeInput,
  OAuthAuthorizeResult,
  OAuthCallbackInput,
  TransportResponse,
} from "../types.ts"

const STATE_TTL_MS = 10 * 60 * 1000

function scopeList(value: unknown, fallback: string[] = []): string[] {
  const parsed = parseScopeString(value)
  return parsed.length ? parsed : [...fallback]
}

export class OAuthService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("oauth")
  }

  private scopedContext(ctx: IntegrationsContext, organizationId?: string | null): IntegrationsContext {
    if (organizationId === undefined || organizationId === null) return ctx
    return {...ctx, organizationId}
  }

  private async tokenRequest(
    connector: Integration,
    connectionId: string,
    body: Record<string, unknown>,
    caller: string,
  ): Promise<TransportResponse> {
    const url = connector.auth.tokenUrl
    if (!url) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
        connectorId: connector.connectorId,
        field: "auth.tokenUrl",
        hint: "Déclarez auth.tokenUrl pour ce connecteur OAuth.",
      })
    }
    const transport = this.kernel.transport
    if (!transport) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
        connectorId: connector.connectorId,
        connectionId,
        hint: "Injectez un transport (options.transport) pour les appels OAuth.",
      })
    }
    try {
      return await transport.request({
        method: "POST",
        url,
        headers: {"content-type": "application/json", accept: "application/json"},
        body,
        connectorId: connector.connectorId,
        connectionId,
        operation: caller,
      })
    } catch (error) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
        cause: networkErrorCode(error),
        connectorId: connector.connectorId,
        connectionId,
        retryable: true,
        hint: "Le fournisseur OAuth est injoignable.",
      })
    }
  }

  private async clientCredentials(connector: Integration): Promise<{clientId: string; clientSecret?: string}> {
    const clientId = connector.auth.clientId ?? connector.connectorId
    const clientSecret = await this.kernel.connectors.resolveClientSecret(connector)
    return {clientId, clientSecret}
  }

  async authorize(input: OAuthAuthorizeInput, ctx: IntegrationsContext = {}): Promise<OAuthAuthorizeResult> {
    this.assert()
    const scopedCtx = this.scopedContext(ctx, input.organizationId)
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, scopedCtx)
    if (!connector.enabled || connector.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {connectorId: connector.connectorId})
    }
    if (connector.authType !== "oauth2" && connector.authType !== "oidc") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
        connectorId: connector.connectorId,
        hint: "Ce connecteur n'utilise pas OAuth2/OIDC ; utilisez une connexion par clé API.",
      })
    }
    if (!connector.auth.authorizationUrl) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
        connectorId: connector.connectorId,
        field: "auth.authorizationUrl",
      })
    }
    if (typeof input.redirectUri !== "string" || !input.redirectUri.trim()) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "redirectUri"})
    }
    const requestedScopes = input.scopes?.length ? [...new Set(input.scopes)] : [...connector.scopes]
    if (connector.scopes.length) {
      const disallowed = requestedScopes.filter(scope => !connector.scopes.includes(scope))
      if (disallowed.length) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH, {
          connectorId: connector.connectorId,
          missingScopes: [],
          disallowedScopes: disallowed,
          allowedScopes: connector.scopes,
        })
      }
    }
    const now = this.kernel.now()
    const seed = [
      connector.connectorId,
      input.redirectUri,
      requestedScopes.join(","),
      this.kernel.tenantOf(scopedCtx) ?? "",
      this.kernel.organizationOf(scopedCtx) ?? "",
      input.nonce ?? "",
      String(now),
    ].join("|")
    const state = input.state ?? `st_${sha256Hex(seed).slice(0, 32)}`
    const stateHash = sha256Hex(state)
    const codeVerifier = input.codeVerifier ?? `cv_${sha256Hex(`${state}|${connector.connectorId}|pkce`).slice(0, 48)}`
    const codeChallenge = base64url(sha256Hex(codeVerifier))
    const expiresAt = this.kernel.iso(now + STATE_TTL_MS)

    const pending = (await this.kernel.connectors.listConnectionsInternal({connectorId: connector.connectorId, status: "pending"}, scopedCtx))
      .find(connection => (connection.metadata?.oauth as any)?.stateHash === stateHash)
    const oauthMetadata = {
      stateHash,
      codeVerifier,
      redirectUri: input.redirectUri,
      requestedScopes,
      expiresAt,
      nonce: input.nonce ?? stateHash.slice(0, 16),
    }
    let connection: Connection
    if (pending) {
      connection = (await this.kernel.adapter.connections.update(pending.id, {
        scopes: requestedScopes,
        metadata: {...(pending.metadata ?? {}), ...(input.metadata ?? {}), oauth: oauthMetadata},
      }))!
    } else {
      connection = await this.kernel.connectors.createConnectionInternal({
        connectorId: connector.connectorId,
        status: "pending",
        scopes: requestedScopes,
        grantedScopes: [],
        environment: input.environment ?? this.kernel.config.defaultEnvironment,
        metadata: {...(input.metadata ?? {}), oauth: oauthMetadata},
      }, scopedCtx)
      await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionCreated, {
        eventId: this.kernel.newId(),
        connectionId: connection.id,
        connectorId: connector.connectorId,
        status: "pending",
      }, scopedCtx)
      await this.kernel.recordAudit("connection", connection.id, "oauth.authorize", "allowed", scopedCtx, {
        connectorId: connector.connectorId,
        scopes: requestedScopes,
      })
    }

    const url = new URL(connector.auth.authorizationUrl)
    const {clientId} = await this.clientCredentials(connector)
    url.searchParams.set("response_type", "code")
    url.searchParams.set("client_id", clientId)
    url.searchParams.set("redirect_uri", input.redirectUri)
    if (requestedScopes.length) url.searchParams.set("scope", requestedScopes.join(" "))
    url.searchParams.set("state", state)
    url.searchParams.set("code_challenge", codeChallenge)
    url.searchParams.set("code_challenge_method", "S256")
    if (connector.authType === "oidc") url.searchParams.set("nonce", oauthMetadata.nonce)
    if (connector.auth.audience) url.searchParams.set("audience", connector.auth.audience)

    return {
      connectionId: connection.id,
      connectorId: connector.connectorId,
      url: url.toString(),
      state,
      codeChallenge,
      codeVerifier,
      scopes: requestedScopes,
      redirectUri: input.redirectUri,
      expiresAt,
    }
  }

  async callback(input: OAuthCallbackInput, ctx: IntegrationsContext = {}) {
    this.assert()
    if (!input || typeof input.state !== "string" || !input.state) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID, {field: "state"})
    }
    if (typeof input.code !== "string" || !input.code) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "code"})
    }
    const scopedCtx = this.scopedContext(ctx, input.organizationId)
    const stateHash = sha256Hex(input.state)
    const candidates = await this.kernel.connectors.listConnectionsInternal(
      {...(input.connectorId ? {connectorId: input.connectorId} : {}), status: "pending"},
      scopedCtx,
    )
    const connection = candidates.find(item => (item.metadata?.oauth as any)?.stateHash === stateHash)
    if (!connection) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID, {reason: "state_not_found"})
    }
    const oauth = (connection.metadata?.oauth ?? {}) as Record<string, any>
    if (oauth.expiresAt && Date.parse(oauth.expiresAt) <= this.kernel.now()) {
      await this.kernel.adapter.connections.update(connection.id, {
        status: "error",
        lastError: {
          code: INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID.code,
          message: "L'état OAuth a expiré.",
          cause: "state_expired",
          connectorId: connection.connectorId,
          connectionId: connection.id,
          scope: (oauth.requestedScopes ?? connection.scopes).join(" "),
          remediation: "Relancez l'autorisation via integrations.connect.",
          retryable: false,
          at: this.kernel.iso(),
        },
      })
      await this.kernel.recordAudit("connection", connection.id, "oauth.callback", "denied", scopedCtx, {reason: "state_expired"})
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_STATE_INVALID, {reason: "state_expired"})
    }
    const connector = await this.kernel.connectors.requireConnector(connection.connectorId, scopedCtx)
    if (!connector.enabled || connector.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {connectorId: connector.connectorId})
    }
    const {clientId, clientSecret} = await this.clientCredentials(connector)
    const body: Record<string, unknown> = {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: oauth.redirectUri ?? input.redirectUri,
      client_id: clientId,
      code_verifier: oauth.codeVerifier,
    }
    if (clientSecret) body.client_secret = clientSecret
    let response: TransportResponse
    try {
      response = await this.tokenRequest(connector, connection.id, body, "oauth.token")
    } catch (error) {
      await this.markConnectionError(connection, INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED.code, "token_exchange_unreachable", "error", scopedCtx)
      throw error
    }
    const data = (response.data && typeof response.data === "object" ? response.data : {}) as Record<string, any>
    if (response.status < 200 || response.status >= 300 || typeof data.access_token !== "string" || !data.access_token) {
      await this.markConnectionError(connection, INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED.code, "token_exchange_failed", "error", scopedCtx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED, {
        connectorId: connector.connectorId,
        connectionId: connection.id,
        status: response.status,
      })
    }
    const requestedScopes: string[] = Array.isArray(oauth.requestedScopes) ? oauth.requestedScopes : connection.scopes
    const grantedScopes = data.scope !== undefined
      ? scopeList(data.scope, requestedScopes)
      : [...requestedScopes]
    const missingScopes = requestedScopes.filter(scope => !grantedScopes.includes(scope))
    if (missingScopes.length) {
      await this.markConnectionError(connection, INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code, "scope_mismatch", "error", scopedCtx, requestedScopes.join(" "))
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH, {
        connectorId: connector.connectorId,
        connectionId: connection.id,
        missingScopes,
        requiredScopes: requestedScopes,
        grantedScopes,
      })
    }
    const expiresIn = Number(data.expires_in)
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0
      ? this.kernel.iso(this.kernel.now() + expiresIn * 1000)
      : null
    const secret = {
      accessToken: data.access_token as string,
      ...(typeof data.refresh_token === "string" && data.refresh_token ? {refreshToken: data.refresh_token} : {}),
      tokenType: typeof data.token_type === "string" ? data.token_type : "Bearer",
    }
    const credential = await this.kernel.credentials.store({
      connectionId: connection.id,
      connectorId: connector.connectorId,
      kind: "oauth2",
      secret,
      scopes: grantedScopes,
      expiresAt,
    }, scopedCtx, {internal: true})
    const {oauth: _discard, ...restMetadata} = connection.metadata ?? {}
    const activated = (await this.kernel.adapter.connections.update(connection.id, {
      status: "active",
      credentialId: credential.id,
      scopes: requestedScopes,
      grantedScopes,
      connectedAt: this.kernel.iso(),
      lastError: null,
      reconnectReason: null,
      metadata: restMetadata,
    }))!
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionActivated, {
      eventId: this.kernel.newId(),
      connectionId: activated.id,
      connectorId: activated.connectorId,
      scopes: grantedScopes,
    }, scopedCtx)
    await this.kernel.recordAudit("connection", activated.id, "oauth.callback", "allowed", scopedCtx, {
      connectorId: connector.connectorId,
      scopes: grantedScopes,
    })
    await this.kernel.triggerWorkflow("connection.activated", {
      connectionId: activated.id,
      connectorId: connector.connectorId,
      scopes: grantedScopes,
    }, scopedCtx)
    return {
      connection: this.kernel.connectors.connectionView(activated),
      credential,
    }
  }

  async refresh(connectionId: string, ctx: IntegrationsContext = {}): Promise<{connection: ConnectionView; credential: CredentialView}> {
    this.assert()
    const connection = await this.kernel.connectors.requireConnection(connectionId, ctx)
    if (connection.status === "revoked") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_REVOKED, {connectionId})
    }
    const connector = await this.kernel.connectors.requireConnector(connection.connectorId, ctx)
    if (!connector.enabled || connector.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {connectorId: connector.connectorId})
    }
    const credential = await this.kernel.credentials.latestForConnectionInternal(connection.id, ctx)
    if (!credential) {
      await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "missing_credential", ctx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED, {
        connectionId,
        reconnectRequired: true,
        reason: "missing_credential",
      })
    }
    let oldSecret: Record<string, any>
    try {
      oldSecret = await this.kernel.credentials.reveal(credential.id, ctx, {internal: true}) as Record<string, any>
    } catch (error) {
      await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "credential_unreadable", ctx)
      throw error
    }
    if (typeof oldSecret.refreshToken !== "string" || !oldSecret.refreshToken) {
      await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "missing_refresh_token", ctx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED, {
        connectionId,
        reconnectRequired: true,
        reason: "missing_refresh_token",
      })
    }
    const {clientId, clientSecret} = await this.clientCredentials(connector)
    const body: Record<string, unknown> = {
      grant_type: "refresh_token",
      refresh_token: oldSecret.refreshToken,
      client_id: clientId,
    }
    if (clientSecret) body.client_secret = clientSecret
    let response: TransportResponse
    try {
      response = await this.tokenRequest(connector, connection.id, body, "oauth.refresh")
    } catch (error) {
      const status = isIntegrationsError(error) && typeof (error.details as any)?.status === "number"
        ? (error.details as any).status
        : undefined
      if (status === 400 || status === 401 || status === 403) {
        await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "refresh_rejected", ctx)
        throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED, {
          connectionId,
          status,
          reconnectRequired: true,
        })
      }
      throw error
    }
    const data = (response.data && typeof response.data === "object" ? response.data : {}) as Record<string, any>
    if (response.status < 200 || response.status >= 300 || typeof data.access_token !== "string" || !data.access_token) {
      const rejected = response.status >= 400 && response.status < 500
      if (rejected) {
        await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "refresh_rejected", ctx)
      }
      // Token endpoint errors cannot embed any response body or token.
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_EXCHANGE_FAILED, {
        connectionId,
        status: response.status,
        reconnectRequired: rejected,
      }, rejected ? undefined : undefined)
    }
    const requiredScopes = connection.scopes
    const grantedScopes = data.scope !== undefined
      ? scopeList(data.scope, connection.grantedScopes.length ? connection.grantedScopes : requiredScopes)
      : (connection.grantedScopes.length ? connection.grantedScopes : requiredScopes)
    const missingScopes = requiredScopes.filter(scope => !grantedScopes.includes(scope))
    if (missingScopes.length) {
      await this.markReconnectRequired(connection, INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code, "scope_mismatch", ctx, requiredScopes.join(" "))
      throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH, {
        connectionId,
        missingScopes,
        requiredScopes,
        grantedScopes,
      })
    }
    const expiresIn = Number(data.expires_in)
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0
      ? this.kernel.iso(this.kernel.now() + expiresIn * 1000)
      : null
    const rotatedSecret = {
      accessToken: data.access_token as string,
      refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : oldSecret.refreshToken,
      tokenType: typeof data.token_type === "string" ? data.token_type : (oldSecret.tokenType ?? "Bearer"),
    }
    const newCredential = await this.kernel.credentials.rotate({
      connectionId: connection.id,
      secret: rotatedSecret,
      scopes: grantedScopes,
      expiresAt,
    }, ctx, {internal: true, reason: "oauth.refresh"})
    const updated = (await this.kernel.adapter.connections.update(connection.id, {
      status: "active",
      credentialId: newCredential.id,
      grantedScopes,
      lastError: null,
      reconnectReason: null,
    }))!
    await this.kernel.recordAudit("connection", connection.id, "oauth.refresh", "allowed", ctx, {
      connectorId: connection.connectorId,
      credentialId: newCredential.id,
      version: newCredential.version,
    })
    return {connection: this.kernel.connectors.connectionView(updated), credential: newCredential}
  }

  async revoke(connectionId: string, ctx: IntegrationsContext = {}): Promise<ConnectionView> {
    this.assert()
    const connection = await this.kernel.connectors.requireConnection(connectionId, ctx)
    if (connection.status === "revoked") {
      return this.kernel.connectors.connectionView(connection)
    }
    const connector = await this.kernel.connectors.requireConnector(connection.connectorId, ctx)
    const credential = await this.kernel.credentials.latestForConnectionInternal(connection.id, ctx)
    if (credential && connector.auth.revokeUrl && this.kernel.transport) {
      try {
        const secret = await this.kernel.credentials.reveal(credential.id, ctx, {internal: true}) as Record<string, any>
        const token = secret.refreshToken ?? secret.accessToken
        if (typeof token === "string" && token) {
          const {clientId, clientSecret} = await this.clientCredentials(connector)
          await this.kernel.transport.request({
            method: "POST",
            url: connector.auth.revokeUrl,
            headers: {"content-type": "application/json", accept: "application/json"},
            body: {
              token,
              token_type_hint: secret.refreshToken ? "refresh_token" : "access_token",
              client_id: clientId,
              ...(clientSecret ? {client_secret: clientSecret} : {}),
            },
            connectorId: connector.connectorId,
            connectionId: connection.id,
            operation: "oauth.revoke",
          })
        }
      } catch {
        // Remote revocation is best effort; local revocation always wins.
      }
    }
    await this.kernel.credentials.revokeConnection(connection.id, ctx, {internal: true, reason: "connection_revoked"})
    const now = this.kernel.iso()
    const revoked = (await this.kernel.adapter.connections.update(connection.id, {
      status: "revoked",
      revokedAt: now,
      reconnectReason: null,
      lastError: null,
      credentialId: null,
    }))!
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionRevoked, {
      eventId: this.kernel.newId(),
      connectionId: revoked.id,
      connectorId: revoked.connectorId,
    }, ctx)
    await this.kernel.recordAudit("connection", revoked.id, "oauth.revoke", "allowed", ctx, {
      connectorId: revoked.connectorId,
    })
    return this.kernel.connectors.connectionView(revoked)
  }

  async connectApiKey(input: ApiKeyConnectInput, ctx: IntegrationsContext = {}) {
    this.kernel.assertCapability("connectors")
    const scopedCtx = this.scopedContext(ctx, input.organizationId)
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, scopedCtx)
    if (!connector.enabled || connector.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {connectorId: connector.connectorId})
    }
    if (connector.authType !== "apiKey") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
        connectorId: connector.connectorId,
        hint: "Ce connecteur attend un flux OAuth2/OIDC.",
      })
    }
    if (typeof input.apiKey !== "string" || !input.apiKey) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "apiKey"})
    }
    const scopes = input.scopes?.length ? [...new Set(input.scopes)] : [...connector.scopes]
    if (connector.scopes.length) {
      const disallowed = scopes.filter(scope => !connector.scopes.includes(scope))
      if (disallowed.length) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH, {
          connectorId: connector.connectorId,
          disallowedScopes: disallowed,
          allowedScopes: connector.scopes,
        })
      }
    }
    const connection = await this.kernel.connectors.createConnectionInternal({
      connectorId: connector.connectorId,
      status: "active",
      scopes,
      grantedScopes: scopes,
      environment: input.environment ?? this.kernel.config.defaultEnvironment,
      ownerId: input.ownerId ?? ctx.actorId ?? undefined,
    }, scopedCtx)
    const credential = await this.kernel.credentials.store({
      connectionId: connection.id,
      connectorId: connector.connectorId,
      kind: "apiKey",
      secret: {apiKey: input.apiKey},
      scopes,
    }, scopedCtx, {internal: true})
    const connectedAt = this.kernel.iso()
    const active = (await this.kernel.adapter.connections.update(connection.id, {
      credentialId: credential.id,
      status: "active",
      connectedAt,
    }))!
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionCreated, {
      eventId: this.kernel.newId(),
      connectionId: active.id,
      connectorId: connector.connectorId,
      status: "active",
    }, scopedCtx)
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionActivated, {
      eventId: this.kernel.newId(),
      connectionId: active.id,
      connectorId: connector.connectorId,
      scopes,
    }, scopedCtx)
    await this.kernel.recordAudit("connection", active.id, "connection.connect", "allowed", scopedCtx, {
      connectorId: connector.connectorId,
      authType: "apiKey",
      scopes,
    })
    await this.kernel.triggerWorkflow("connection.activated", {
      connectionId: active.id,
      connectorId: connector.connectorId,
      scopes,
    }, scopedCtx)
    return {connection: this.kernel.connectors.connectionView(active), credential}
  }

  async markConnectionError(
    connection: Connection,
    code: string,
    cause: string,
    status: ConnectionStatus,
    ctx: IntegrationsContext = {},
    scope?: string,
  ): Promise<Connection> {
    const now = this.kernel.iso()
    const definition = Object.values(INTEGRATIONS_ERRORS).find(item => item.code === code)
    const error = {
      code,
      message: definition?.message ?? "Erreur d'intégration.",
      cause,
      connectorId: connection.connectorId,
      connectionId: connection.id,
      scope: scope ?? connection.scopes.join(" "),
      remediation: code === INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH.code
        ? "Accordez les scopes requis puis reconnectez le fournisseur."
        : "Vérifiez la configuration du connecteur puis reconnectez le fournisseur.",
      retryable: false,
      at: now,
    }
    const updated = (await this.kernel.adapter.connections.update(connection.id, {
      status,
      lastError: error,
      ...(status === "reconnect_required" ? {reconnectReason: cause} : {}),
    }))!
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsConnectionError, {
      eventId: this.kernel.newId(),
      connectionId: connection.id,
      connectorId: connection.connectorId,
      errorCode: code,
      status,
      reconnectRequired: status === "reconnect_required",
    }, ctx)
    await this.kernel.recordAudit("connection", connection.id, "connection.error", "denied", ctx, {
      connectorId: connection.connectorId,
      errorCode: code,
      cause,
      status,
    })
    await this.kernel.notify({
      type: "integration.connection.error",
      title: "Connexion d'intégration en erreur",
      message: error.message,
      connectorId: connection.connectorId,
      connectionId: connection.id,
      metadata: {errorCode: code, cause, status},
    }, ctx)
    return updated
  }

  async markReconnectRequired(
    connectionOrId: string | Connection,
    code: string,
    reason: string,
    ctx: IntegrationsContext = {},
    scope?: string,
  ): Promise<Connection> {
    const connection = typeof connectionOrId === "string"
      ? await this.kernel.connectors.requireConnection(connectionOrId, ctx)
      : connectionOrId
    const current = (await this.kernel.adapter.connections.findById(connection.id)) ?? connection
    return this.markConnectionError(current, code, reason, "reconnect_required", ctx, scope)
  }

  async listConnections(filter: {connectorId?: string; status?: ConnectionStatus} = {}, ctx: IntegrationsContext = {}) {
    this.assert()
    const records = await this.kernel.connectors.listConnectionsInternal(filter, ctx)
    return records.map(record => this.kernel.connectors.connectionView(record))
  }

  async getConnection(id: string, ctx: IntegrationsContext = {}) {
    this.assert()
    const connection = await this.kernel.connectors.requireConnection(id, ctx)
    return this.kernel.connectors.connectionView(connection)
  }

  safeError(error: unknown): string {
    return safeErrorMessage(error)
  }
}
