import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import {sanitizeSecrets} from "../events.ts"
import {
  headerValue,
  isPlainObject,
  validateSchemaValue,
} from "./shared.ts"
import type {
  ClientCallResult,
  ClientContractMetadata,
  ClientInvokeInput,
  ConnectorOperation,
  Connection,
  Integration,
  IntegrationsContext,
  TransportRequest,
  TransportResponse,
} from "../types.ts"

function buildQuery(url: string, params: Record<string, unknown> | undefined): string {
  if (!params) return url
  const pairs: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (const item of value) pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`)
    } else if (typeof value === "object") {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(value))}`)
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    }
  }
  if (!pairs.length) return url
  return `${url}${url.includes("?") ? "&" : "?"}${pairs.join("&")}`
}

export class ClientsService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("clients")
  }

  private operationFor(connector: Integration, name: string): ConnectorOperation | undefined {
    return connector.operations.find(operation => operation.name === name)
  }

  private syntheticOperation(input: ClientInvokeInput): ConnectorOperation {
    const method = String(input.method ?? "POST").toUpperCase() as ConnectorOperation["method"]
    return {
      name: input.operation,
      method,
      path: input.path ?? `/${input.operation}`,
      inputSchema: {type: "object"},
      outputSchema: {type: "object"},
      scopes: [],
      idempotent: method === "GET" || method === "DELETE",
    }
  }

  async metadata(connectorId: string, ctx: IntegrationsContext = {}): Promise<ClientContractMetadata> {
    this.assert()
    const connector = await this.kernel.connectors.requireConnector(connectorId, ctx)
    const numericVersion = Number(connector.version)
    return {
      connectorId: connector.connectorId,
      provider: connector.provider,
      version: Number.isFinite(numericVersion) ? numericVersion : 1,
      compatible: connector.compatible,
      authType: connector.authType,
      scopes: [...connector.scopes],
      operations: connector.operations.map(operation => ({
        name: operation.name,
        method: operation.method,
        path: operation.path,
        description: operation.description,
        inputSchema: structuredClone(operation.inputSchema),
        outputSchema: structuredClone(operation.outputSchema),
        scopes: [...operation.scopes],
        idempotent: operation.idempotent,
      })),
      schemas: {
        input: structuredClone(connector.schemas.input),
        output: structuredClone(connector.schemas.output),
      },
    }
  }

  async generateClientContract(connectorId: string, ctx: IntegrationsContext = {}): Promise<ClientContractMetadata> {
    return this.metadata(connectorId, ctx)
  }

  async contract(connectorId: string, ctx: IntegrationsContext = {}): Promise<ClientContractMetadata> {
    return this.metadata(connectorId, ctx)
  }

  private async credentialSecret(connection: Connection, ctx: IntegrationsContext): Promise<Record<string, any> | null> {
    if (!connection.credentialId) {
      const latest = await this.kernel.credentials.latestForConnectionInternal(connection.id, ctx)
      if (!latest) return null
      return this.kernel.credentials.reveal(latest.id, ctx, {internal: true}) as Promise<Record<string, any>>
    }
    return this.kernel.credentials.reveal(connection.credentialId, ctx, {internal: true}) as Promise<Record<string, any>>
  }

  private async authHeaders(
    connection: Connection,
    connector: Integration,
    ctx: IntegrationsContext,
    extra: Record<string, string> | undefined,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {...(extra ?? {})}
    const secret = await this.credentialSecret(connection, ctx)
    if (!secret) return headers
    if (typeof secret.apiKey === "string" && secret.apiKey) {
      headers[connector.auth.headerName ?? "X-API-Key"] = secret.apiKey
    } else if (typeof secret.accessToken === "string" && secret.accessToken) {
      headers.authorization = `${typeof secret.tokenType === "string" ? secret.tokenType : "Bearer"} ${secret.accessToken}`
    }
    return headers
  }

  private async markConnectionDrift(connector: Integration, operation: string, issues: string[], ctx: IntegrationsContext): Promise<void> {
    await this.kernel.adapter.integrations.update(connector.id, {compatible: false})
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsSchemaDriftDetected, {
      eventId: this.kernel.newId(),
      connectorId: connector.connectorId,
      operation,
      issueCount: issues.length,
      issues: issues.slice(0, 10),
    }, ctx)
    await this.kernel.recordAudit("connector", connector.connectorId, "connector.schema_drift", "denied", ctx, {
      operation,
      issueCount: issues.length,
      issues: issues.slice(0, 10),
    })
  }

  async invoke(input: ClientInvokeInput, ctx: IntegrationsContext = {}): Promise<ClientCallResult> {
    this.assert()
    const scopedCtx: IntegrationsContext = input.organizationId !== undefined
      ? {...ctx, organizationId: input.organizationId}
      : ctx
    const connector = await this.kernel.connectors.requireConnector(input.connectorId, scopedCtx)
    if (!connector.enabled || connector.status !== "active") {
      await this.kernel.recordAudit("connector", connector.connectorId, "client.invoke", "denied", scopedCtx, {
        operation: input.operation,
        reason: "connector_disabled",
      })
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_DISABLED, {
        connectorId: connector.connectorId,
        operation: input.operation,
      })
    }
    if (!connector.compatible) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INCOMPATIBLE, {
        connectorId: connector.connectorId,
        operation: input.operation,
      })
    }
    const connection = await this.kernel.connectors.requireConnection(input.connectionId, scopedCtx)
    if (connection.status === "revoked") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_REVOKED, {connectionId: connection.id})
    }
    if (connection.status === "reconnect_required") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {connectionId: connection.id})
    }
    if (connection.status !== "active") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_ACTIVE, {
        connectionId: connection.id,
        status: connection.status,
      })
    }
    if (connection.connectorId !== connector.connectorId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_NOT_FOUND, {connectionId: connection.id})
    }

    const operation = this.operationFor(connector, input.operation)
      ?? (input.path || input.method ? this.syntheticOperation(input) : undefined)
    if (!operation) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
        field: "operation",
        operation: input.operation,
        available: connector.operations.map(item => item.name),
      })
    }
    if (input.input !== undefined) {
      const issues = validateSchemaValue(input.input, operation.inputSchema)
      if (issues.length) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
          field: "input",
          issues,
          operation: operation.name,
        })
      }
    }
    if (operation.scopes.length) {
      const credential = connection.credentialId
        ? await this.kernel.credentials.findScoped({id: connection.credentialId}, scopedCtx)
        : await this.kernel.credentials.latestForConnectionInternal(connection.id, scopedCtx)
      const granted = credential?.scopes ?? connection.grantedScopes
      const missing = operation.scopes.filter(scope => !granted.includes(scope))
      if (missing.length) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.OAUTH_SCOPE_MISMATCH, {
          connectorId: connector.connectorId,
          connectionId: connection.id,
          operation: operation.name,
          missingScopes: missing,
          requiredScopes: operation.scopes,
        })
      }
    }

    const method = String(input.method ?? operation.method).toUpperCase()
    const base = connector.auth.baseUrl
      ?? (typeof connector.metadata?.baseUrl === "string" ? connector.metadata.baseUrl : "")
    const path = input.path ?? operation.path ?? ""
    let url = /^https?:\/\//i.test(path)
      ? path
      : base
        ? `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`
        : path
    const querySource = input.params ?? (method === "GET" || method === "DELETE" ? (isPlainObject(input.input) ? input.input : undefined) : undefined)
    url = buildQuery(url, querySource)

    const circuitKey = connector.connectorId
    let attempts = 0
    let refreshed = false
    let response: TransportResponse

    const runTransport = async (attempt: number): Promise<TransportResponse> => {
      attempts = attempt
      const transport = this.kernel.transport
      if (!transport) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
          connectorId: connector.connectorId,
          connectionId: connection.id,
          hint: "Injectez un transport (options.transport) pour appeler un fournisseur.",
        })
      }
      const headers = await this.authHeaders(connection, connector, scopedCtx, input.headers)
      if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey
      if (!headers["content-type"] && !headers["Content-Type"] && method !== "GET" && method !== "DELETE") {
        headers["content-type"] = "application/json"
      }
      const request: TransportRequest = {
        method,
        url,
        headers,
        ...(method !== "GET" && method !== "DELETE" && input.input !== undefined ? {body: input.input} : {}),
        connectorId: connector.connectorId,
        connectionId: connection.id,
        operation: operation.name,
        attempt,
        idempotencyKey: input.idempotencyKey,
      }
      let current: TransportResponse
      try {
        current = await transport.request(request)
      } catch (error) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
          cause: (error as any)?.code ?? (error as any)?.name ?? "TRANSPORT_ERROR",
          connectorId: connector.connectorId,
          connectionId: connection.id,
          operation: operation.name,
          retryable: true,
        })
      }
      if (this.kernel.config.capabilities.includes("rate-limit")) {
        await this.kernel.rateLimits.applyHeaders(connector.connectorId, connection.id, current.headers, scopedCtx)
      }
      if (current.status === 401) {
        if (refreshed) {
          await this.kernel.oauth.markReconnectRequired(connection.id, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "unauthorized_after_refresh", scopedCtx)
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {connectionId: connection.id})
        }
        if (this.kernel.config.capabilities.includes("oauth")) {
          refreshed = true
          try {
            await this.kernel.oauth.refresh(connection.id, scopedCtx)
          } catch (error) {
            const latest = await this.kernel.adapter.connections.findById(connection.id)
            if (latest && latest.status !== "reconnect_required") {
              await this.kernel.oauth.markReconnectRequired(connection.id, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "refresh_failed", scopedCtx)
            }
            throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {
              connectionId: connection.id,
              reconnectRequired: true,
              originalCode: isIntegrationsError(error) ? error.code : "REFRESH_FAILED",
            })
          }
          const refreshedConnection = await this.kernel.connectors.requireConnection(connection.id, scopedCtx)
          const freshHeaders = await this.authHeaders(refreshedConnection, connector, scopedCtx, input.headers)
          if (input.idempotencyKey) freshHeaders["idempotency-key"] = input.idempotencyKey
          let second: TransportResponse
          try {
            second = await transport.request({...request, headers: freshHeaders, attempt})
          } catch (error) {
            throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
              cause: (error as any)?.code ?? (error as any)?.name ?? "TRANSPORT_ERROR",
              connectorId: connector.connectorId,
              connectionId: connection.id,
              retryable: true,
            })
          }
          if (this.kernel.config.capabilities.includes("rate-limit")) {
            await this.kernel.rateLimits.applyHeaders(connector.connectorId, connection.id, second.headers, scopedCtx)
          }
          if (second.status === 401) {
            await this.kernel.oauth.markReconnectRequired(connection.id, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "unauthorized_after_refresh", scopedCtx)
            throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {connectionId: connection.id})
          }
          current = second
        } else {
          await this.kernel.oauth.markReconnectRequired(connection.id, INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED.code, "unauthorized", scopedCtx)
          throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_RECONNECT_REQUIRED, {connectionId: connection.id})
        }
      }
      if (current.status === 429) {
        const retryAfterMs = this.kernel.config.capabilities.includes("rate-limit")
          ? (this.kernel.rateLimits.retryAfterFromHeaders(current.headers) ?? this.kernel.config.rateLimit.defaultBackoffMs)
          : this.kernel.config.rateLimit.defaultBackoffMs
        throw new IntegrationsError(INTEGRATIONS_ERRORS.RATE_LIMITED, {
          connectorId: connector.connectorId,
          connectionId: connection.id,
          status: 429,
          retryAfterMs,
        })
      }
      if (current.status >= 500) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.PROVIDER_UNAVAILABLE, {
          connectorId: connector.connectorId,
          connectionId: connection.id,
          operation: operation.name,
          status: current.status,
          retryable: true,
        })
      }
      if (current.status < 200 || current.status >= 300) {
        const code = current.status === 403
          ? INTEGRATIONS_ERRORS.PERMISSION_DENIED
          : INTEGRATIONS_ERRORS.VALIDATION_FAILED
        throw new IntegrationsError(code, {
          connectorId: connector.connectorId,
          connectionId: connection.id,
          operation: operation.name,
          status: current.status,
          retryable: false,
        })
      }
      return current
    }

    if (this.kernel.config.capabilities.includes("rate-limit")) {
      await this.kernel.rateLimits.enforce({
        connectorId: connector.connectorId,
        connectionId: connection.id,
        kind: "request",
      }, scopedCtx)
    }

    if (this.kernel.config.capabilities.includes("retries")) {
      response = await this.kernel.retries.execute({
        connectorId: connector.connectorId,
        connectionId: connection.id,
        circuitKey,
        operation: operation.name,
        idempotencyKey: input.idempotencyKey,
        payload: {operation: operation.name, method, path},
        ctx: scopedCtx,
      }, async attempt => runTransport(attempt))
    } else {
      response = await runTransport(1)
    }

    const issues = validateSchemaValue(response.data, operation.outputSchema)
    if (issues.length) {
      await this.markConnectionDrift(connector, operation.name, issues, scopedCtx)
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SCHEMA_DRIFT, {
        connectorId: connector.connectorId,
        connectionId: connection.id,
        operation: operation.name,
        issues: issues.slice(0, 10),
        ...(sanitizeSecrets({issues}) as object),
      })
    }
    await this.kernel.recordAudit("client", `${connector.connectorId}:${operation.name}`, "client.invoke", "allowed", scopedCtx, {
      connectorId: connector.connectorId,
      connectionId: connection.id,
      operation: operation.name,
      attempts,
      refreshed,
      status: response.status,
    })
    return {
      connectorId: connector.connectorId,
      connectionId: connection.id,
      operation: operation.name,
      status: response.status,
      data: response.data,
      attempts,
      refreshed,
      requestId: headerValue(response.headers, "x-request-id") ?? this.kernel.newId(),
    }
  }

  async call(input: ClientInvokeInput, ctx: IntegrationsContext = {}): Promise<ClientCallResult> {
    return this.invoke(input, ctx)
  }
}
