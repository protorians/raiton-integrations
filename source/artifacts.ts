/**
 * Artifact Bridge barrel for `@raiton/integrations`.
 *
 * Exposes the plugin, health report, controller, MCP server, GraphQL resolver,
 * jobs, events and runtime so the Raiton bridge can discover and mount them
 * without manual registration. Disabled capabilities are filtered by the
 * bridge from the plugin configuration and declare no artefact of their own.
 */
export {IntegrationsPlugin, integrationsHealth} from "./plugin.ts"
export * from "./cqrs/handlers.ts"
export * from "./events.ts"
export * from "./http/contracts.ts"
export * from "./controllers/integrations.controller.ts"
export * from "./mcp/server.ts"
export * from "./agents/tools.ts"
export * from "./studio/resources.ts"
export * from "./graphql/resolvers.ts"
export * from "./jobs.ts"
export {
  IntegrationsRuntime,
  IntegrationsKernel,
  createIntegrationsKernel,
  setIntegrationsAdapter,
  getIntegrationsAdapter,
} from "./kernel.ts"
