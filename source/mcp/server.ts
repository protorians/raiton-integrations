import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {IntegrationsRuntime} from "../kernel.ts"
import type {IntegrationsContext} from "../types.ts"

function kernel() {
  return IntegrationsRuntime.require()
}

function ctxOf(
  actorId?: string,
  tenantId?: string,
  organizationId?: string,
  correlationId?: string,
): IntegrationsContext {
  return {
    actorId: actorId ?? null,
    tenantId: tenantId ?? null,
    organizationId: organizationId ?? null,
    correlationId: correlationId ?? null,
  }
}

/**
 * MCP tools of @raiton/integrations. Every tool delegates to the exact same
 * service as the REST, GraphQL, CQRS and CLI surfaces. Scopes, audit and rate
 * limiting are enforced by Raiton before the method runs.
 */
@Hookable()
@McpServer({
  name: "integrations",
  version: "0.1.0-beta.2",
  description: "Intégrations tierces : connecteurs, OAuth, credentials, rate-limit, retries, clients et synchronisations.",
  path: "/mcp/integrations",
  exposeDestructive: false,
  rateLimitPerMinute: 120,
})
export class IntegrationsMcpServer {
  @McpTool({
    name: "integrations.connect",
    description: "Démarrer ou révoquer une connexion OAuth, ou connecter une clé API.",
    scopes: ["integrations:connect"],
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
  })
  async connect(
    @McpArg({name: "connectorId", description: "Connecteur", required: false}) connectorId?: string,
    @McpArg({name: "action", description: "authorize, revoke ou apiKey", required: false}) action?: string,
    @McpArg({name: "connectionId", description: "Connexion à révoquer", required: false}) connectionId?: string,
    @McpArg({name: "redirectUri", description: "URI de redirection OAuth", required: false}) redirectUri?: string,
    @McpArg({name: "scopes", description: "Scopes demandés", required: false}) scopes?: string[],
    @McpArg({name: "apiKey", description: "Clé API (jamais journalisée)", required: false}) apiKey?: string,
    @McpArg({name: "state", description: "État OAuth optionnel", required: false}) state?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const ctx = ctxOf(actorId, tenantId, organizationId, correlationId)
    if (action === "revoke" || (connectionId && !connectorId)) {
      if (!connectionId) throw new Error("connectionId requis pour révoquer une connexion.")
      return kernel().oauth.revoke(connectionId, ctx)
    }
    if (!connectorId) throw new Error("connectorId requis.")
    if (action === "apiKey" || apiKey) {
      return kernel().oauth.connectApiKey({
        connectorId,
        apiKey: String(apiKey ?? ""),
        scopes,
        organizationId: organizationId ?? null,
      }, ctx)
    }
    return kernel().oauth.authorize({
      connectorId,
      redirectUri: String(redirectUri ?? ""),
      scopes,
      state,
      organizationId: organizationId ?? null,
    }, ctx)
  }

  @McpTool({
    name: "integrations.sync",
    description: "Lancer, reprendre ou rejouer une synchronisation, ou lire son état.",
    scopes: ["integrations:sync"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true},
  })
  async sync(
    @McpArg({name: "action", description: "start, resume, replay ou status", required: false}) action?: string,
    @McpArg({name: "connectorId", description: "Connecteur", required: false}) connectorId?: string,
    @McpArg({name: "connectionId", description: "Connexion", required: false}) connectionId?: string,
    @McpArg({name: "jobId", description: "Synchronisation existante", required: false}) jobId?: string,
    @McpArg({name: "mode", description: "full ou incremental", required: false}) mode?: string,
    @McpArg({name: "operation", description: "Opération cliente", required: false}) operation?: string,
    @McpArg({name: "batchSize", description: "Taille de page", required: false}) batchSize?: number,
    @McpArg({name: "params", description: "Paramètres additionnels", required: false}) params?: Record<string, unknown>,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const ctx = ctxOf(actorId, tenantId, organizationId, correlationId)
    const verb = action ?? (jobId ? "status" : "start")
    if (verb === "status") {
      if (!jobId) throw new Error("jobId requis pour lire le statut.")
      return kernel().sync.status(jobId, ctx)
    }
    if (verb === "resume") {
      if (!jobId) throw new Error("jobId requis pour reprendre une synchronisation.")
      return kernel().sync.resume(jobId, ctx)
    }
    if (verb === "replay") {
      if (!jobId) throw new Error("jobId requis pour rejouer une synchronisation.")
      return kernel().sync.replay(jobId, ctx)
    }
    if (!connectorId || !connectionId) throw new Error("connectorId et connectionId requis pour démarrer une synchronisation.")
    return kernel().sync.start({
      connectorId,
      connectionId,
      mode: mode as any,
      operation,
      params,
      batchSize,
      organizationId: organizationId ?? null,
    }, ctx)
  }

  @McpTool({
    name: "integrations.status",
    description: "Lire l'état des connexions, des synchronisations, des quotas et des erreurs.",
    scopes: ["integrations:read"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  async status(
    @McpArg({name: "connectionId", description: "Filtrer sur une connexion", required: false}) connectionId?: string,
    @McpArg({name: "connectorId", description: "Filtrer sur un connecteur", required: false}) connectorId?: string,
    @McpArg({name: "jobId", description: "Détail d'une synchronisation", required: false}) jobId?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const ctx = ctxOf(actorId, tenantId, organizationId, correlationId)
    if (jobId) return kernel().sync.status(jobId, ctx)
    return kernel().status.report({
      ...(connectionId ? {connectionId} : {}),
      ...(connectorId ? {connectorId} : {}),
    }, ctx)
  }
}

export const INTEGRATIONS_MCP_TOOLS = [
  {name: "integrations.connect", scope: "integrations:connect"},
  {name: "integrations.sync", scope: "integrations:sync"},
  {name: "integrations.status", scope: "integrations:read"},
] as const

export const INTEGRATIONS_MCP_DEFINITIONS = INTEGRATIONS_MCP_TOOLS.map(tool => ({
  ...tool,
  scopes: [tool.scope],
  audit: true,
  rateLimitPerMinute: 120,
  inputSchema: {type: "object"},
  outputSchema: {type: "object"},
}))
