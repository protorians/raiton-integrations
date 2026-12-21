import {defineTool} from "raiton/framework"
import {IntegrationsRuntime} from "../kernel.ts"
import type {IntegrationsContext} from "../types.ts"

function kernel() {
  return IntegrationsRuntime.require()
}

function ctx(input: Record<string, unknown>): IntegrationsContext {
  return {
    actorId: (input.actorId as string | undefined) ?? "agent",
    tenantId: (input.tenantId as string | undefined) ?? null,
    organizationId: (input.organizationId as string | undefined) ?? null,
    correlationId: (input.correlationId as string | undefined) ?? null,
  }
}

/**
 * Agent tools exposed when @raiton/agents or @raiton/ai is active.
 * Thin adapters over the same kernel services as REST/GraphQL/MCP/CLI.
 */
export const integrationsConnectTool = defineTool({
  name: "integrations.connect",
  description: "Démarre ou révoque une connexion OAuth, ou connecte une clé API.",
  scopes: ["integrations:connect"],
  destructive: true,
  inputSchema: {
    type: "object",
    required: ["action"],
    properties: {
      action: {type: "string", enum: ["authorize", "revoke", "apiKey"]},
      connectorId: {type: "string"},
      connectionId: {type: "string"},
      redirectUri: {type: "string"},
      scopes: {type: "array", items: {type: "string"}},
      apiKey: {type: "string"},
      state: {type: "string"},
      tenantId: {type: "string"},
      organizationId: {type: "string"},
    },
  },
  async execute(input) {
    const context = ctx(input)
    const action = String(input.action ?? "authorize")
    if (action === "revoke") {
      return kernel().oauth.revoke(String(input.connectionId), context)
    }
    if (action === "apiKey") {
      return kernel().oauth.connectApiKey({
        connectorId: String(input.connectorId),
        apiKey: String(input.apiKey ?? ""),
        scopes: input.scopes as string[] | undefined,
        organizationId: (input.organizationId as string | undefined) ?? null,
      }, context)
    }
    return kernel().oauth.authorize({
      connectorId: String(input.connectorId),
      redirectUri: String(input.redirectUri ?? ""),
      scopes: input.scopes as string[] | undefined,
      state: input.state as string | undefined,
      organizationId: (input.organizationId as string | undefined) ?? null,
    }, context)
  },
})

export const integrationsSyncTool = defineTool({
  name: "integrations.sync",
  description: "Lance, reprend ou rejoue une synchronisation, ou lit son état.",
  scopes: ["integrations:sync"],
  inputSchema: {
    type: "object",
    required: ["action"],
    properties: {
      action: {type: "string", enum: ["start", "resume", "replay", "status"]},
      connectorId: {type: "string"},
      connectionId: {type: "string"},
      jobId: {type: "string"},
      mode: {type: "string", enum: ["full", "incremental"]},
      operation: {type: "string"},
      batchSize: {type: "number"},
      params: {type: "object"},
      tenantId: {type: "string"},
      organizationId: {type: "string"},
    },
  },
  async execute(input) {
    const context = ctx(input)
    const action = String(input.action ?? "start")
    if (action === "status") return kernel().sync.status(String(input.jobId), context)
    if (action === "resume") return kernel().sync.resume(String(input.jobId), context)
    if (action === "replay") return kernel().sync.replay(String(input.jobId), context)
    return kernel().sync.start({
      connectorId: String(input.connectorId),
      connectionId: String(input.connectionId),
      mode: input.mode as any,
      operation: input.operation as string | undefined,
      batchSize: input.batchSize as number | undefined,
      params: input.params as Record<string, unknown> | undefined,
      organizationId: (input.organizationId as string | undefined) ?? null,
    }, context)
  },
})

export const integrationsStatusTool = defineTool({
  name: "integrations.status",
  description: "Lit l'état des connexions, syncs, quotas et erreurs d'intégration.",
  scopes: ["integrations:read"],
  inputSchema: {
    type: "object",
    properties: {
      connectionId: {type: "string"},
      connectorId: {type: "string"},
      jobId: {type: "string"},
      tenantId: {type: "string"},
      organizationId: {type: "string"},
    },
  },
  async execute(input) {
    const context = ctx(input)
    if (input.jobId) return kernel().sync.status(String(input.jobId), context)
    return kernel().status.report({
      ...(input.connectionId ? {connectionId: String(input.connectionId)} : {}),
      ...(input.connectorId ? {connectorId: String(input.connectorId)} : {}),
    }, context)
  },
})

export const INTEGRATIONS_AGENT_TOOLS = [
  integrationsConnectTool,
  integrationsSyncTool,
  integrationsStatusTool,
] as const
