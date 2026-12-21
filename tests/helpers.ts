import "reflect-metadata"
import {CAPABILITIES, type CapabilityId} from "../source/types.ts"
import {MemoryIntegrationsAdapter} from "../source/adapters/memory.ts"
import {createIntegrationsKernel, IntegrationsKernel, IntegrationsRuntime} from "../source/kernel.ts"
import type {
  ConnectorDefinitionInput,
  IntegrationsContext,
  IntegrationsHooks,
  IntegrationsModuleConfigInput,
  IntegrationsTransport,
  TransportRequest,
  TransportResponse,
} from "../source/types.ts"

process.env.INTEGRATIONS_ENCRYPTION_KEY = process.env.INTEGRATIONS_ENCRYPTION_KEY ?? "test-integrations-encryption-key"
process.env.INTEGRATIONS_SIGNING_KEY = process.env.INTEGRATIONS_SIGNING_KEY ?? "test-integrations-signing-key"

export const ALL_CAPABILITIES = [...CAPABILITIES] as CapabilityId[]

export class TestClock {
  current: number

  constructor(start = Date.parse("2026-01-01T00:00:00.000Z")) {
    this.current = start
  }

  now = (): number => this.current

  advance(ms: number): number {
    this.current += ms
    return this.current
  }
}

export function createClock(start?: number): TestClock {
  return new TestClock(start)
}

export function ctx(overrides: IntegrationsContext = {}): IntegrationsContext {
  return {
    actorId: "actor-1",
    tenantId: null,
    organizationId: null,
    correlationId: "corr-1",
    ...overrides,
  }
}

export interface TransportCall extends TransportRequest {
  body?: any
}

export interface FakeTransport extends IntegrationsTransport {
  calls: TransportCall[]
}

export function createFakeTransport(
  handler: (request: TransportCall, index: number) => TransportResponse | Promise<TransportResponse>,
): FakeTransport {
  const calls: TransportCall[] = []
  return {
    calls,
    async request(request) {
      const call = structuredClone(request) as TransportCall
      calls.push(call)
      return handler(call, calls.length - 1)
    },
  }
}

export interface KernelHarness {
  kernel: IntegrationsKernel
  adapter: MemoryIntegrationsAdapter
  clock: TestClock
}

export function setupKernel(options: {
  config?: IntegrationsModuleConfigInput
  adapter?: MemoryIntegrationsAdapter
  clock?: TestClock
  transport?: IntegrationsTransport
  hooks?: IntegrationsHooks
  validateSecrets?: boolean
} = {}): KernelHarness {
  IntegrationsRuntime.reset()
  const adapter = options.adapter ?? new MemoryIntegrationsAdapter()
  const clock = options.clock ?? createClock()
  const kernel = createIntegrationsKernel({
    capabilities: ALL_CAPABILITIES,
    retries: {maxAttempts: 1, backoffMs: 0, maxBackoffMs: 1, multiplier: 1, jitter: 0},
    rateLimit: {defaultLimit: 1000, defaultWindowSeconds: 60, defaultBackoffMs: 0, maxBackoffMs: 60_000, maxQueue: 100},
    circuitBreaker: {failureThreshold: 5, successThreshold: 2, openMs: 30_000, halfOpenMaxCalls: 1},
    ...options.config,
  }, {
    adapter,
    now: clock.now,
    validateSecrets: options.validateSecrets ?? false,
    transport: options.transport,
    hooks: options.hooks,
    sleep: async () => {},
  })
  IntegrationsRuntime.use(kernel)
  return {kernel, adapter, clock}
}

export function oauthConnector(overrides: Partial<ConnectorDefinitionInput> = {}): ConnectorDefinitionInput {
  return {
    id: "acme",
    name: "Acme",
    provider: "acme",
    version: "1.0.0",
    capabilities: ["sync", "webhooks"],
    auth: {
      type: "oauth2",
      authorizationUrl: "https://acme.test/oauth/authorize",
      tokenUrl: "https://acme.test/oauth/token",
      revokeUrl: "https://acme.test/oauth/revoke",
      clientId: "acme-client",
      clientSecret: "acme-client-secret",
      scopes: ["read", "write"],
    },
    scopes: ["read", "write"],
    environments: ["development", "staging", "production"],
    schemas: {
      input: {type: "object"},
      output: {type: "object"},
    },
    operations: [
      {
        name: "list",
        method: "GET",
        path: "/items",
        input: {type: "object"},
        output: {
          type: "object",
          required: ["items"],
          properties: {
            items: {type: "array"},
            nextCursor: {type: ["string", "null"]},
          },
        },
        scopes: ["read"],
      },
      {
        name: "create",
        method: "POST",
        path: "/items",
        input: {type: "object", required: ["name"], properties: {name: {type: "string"}}},
        output: {type: "object", required: ["id"], properties: {id: {type: "string"}}},
        scopes: ["write"],
      },
    ],
    rateLimit: {limit: 1000, windowSeconds: 60, maxQueue: 100},
    webhookEvents: ["item.created", "item.updated"],
    mappings: [{source: "id", target: "externalId"}, {source: "name", target: "title"}],
    ...overrides,
  }
}

export function apiKeyConnector(overrides: Partial<ConnectorDefinitionInput> = {}): ConnectorDefinitionInput {
  return {
    id: "billing",
    name: "Billing",
    provider: "billing",
    auth: {type: "apiKey", headerName: "X-Billing-Key", baseUrl: "https://billing.test"},
    scopes: ["billing:read"],
    environments: ["development", "staging", "production"],
    schemas: {input: {type: "object"}, output: {type: "object"}},
    operations: [
      {
        name: "getInvoice",
        method: "GET",
        path: "/invoice",
        input: {type: "object", required: ["id"], properties: {id: {type: "string"}}},
        output: {type: "object", required: ["id"], properties: {id: {type: "string"}, total: {type: "number"}}},
        scopes: ["billing:read"],
      },
    ],
    rateLimit: {limit: 1000, windowSeconds: 60},
    ...overrides,
  }
}

export function tokenResponse(overrides: Record<string, unknown> = {}): TransportResponse {
  return {
    status: 200,
    headers: {"content-type": "application/json"},
    data: {
      access_token: "access-token-1",
      refresh_token: "refresh-token-1",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "read write",
      ...overrides,
    },
  }
}

/** Connect an OAuth connector end-to-end using the provided transport. */
export async function connectOAuth(
  kernel: IntegrationsKernel,
  context: IntegrationsContext,
  options: {connectorId?: string; redirectUri?: string; scopes?: string[]; code?: string} = {},
): Promise<{connectionId: string; credentialId: string}> {
  const connectorId = options.connectorId ?? "acme"
  const authorized = await kernel.oauth.authorize({
    connectorId,
    redirectUri: options.redirectUri ?? "https://app.test/callback",
    scopes: options.scopes,
  }, context)
  const result = await kernel.oauth.callback({
    state: authorized.state,
    code: options.code ?? "auth-code-1",
  }, context)
  if (!result.connection.credentialId) throw new Error("Credential not stored")
  return {connectionId: result.connection.id, credentialId: result.connection.credentialId}
}

export function clean(): void {
  IntegrationsRuntime.reset()
}
