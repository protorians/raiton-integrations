import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {IntegrationsRuntime} from "../kernel.ts"
import {requestContext} from "../controllers/integrations.controller.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"

function kernel() {
  return IntegrationsRuntime.require()
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) {
    throw Object.assign(
      new IntegrationsError(INTEGRATIONS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
      {status: 401},
    )
  }
  return principal
}

export const INTEGRATIONS_GRAPHQL_FIELDS = [
  {field: "integrationsStatus", type: "IntegrationsStatus", contract: "integrations.health", args: []},
  {field: "integrationsConnectors", type: "ConnectorPage", contract: "integrations.connector.list", args: ["enabled", "provider"]},
  {field: "integrationsConnections", type: "ConnectionPage", contract: "integrations.connection.list", args: ["connectorId", "status"]},
  {field: "integrationsConnection", type: "Connection", contract: "integrations.connection.get", args: ["connectionId"]},
  {field: "integrationsMetadata", type: "ClientMetadata", contract: "integrations.client.metadata", args: ["connectorId"]},
  {field: "integrationsSync", type: "SyncStatus", contract: "integrations.sync.status", args: ["jobId"]},
  {field: "integrationsSyncs", type: "SyncPage", contract: "integrations.sync.list", args: ["connectorId", "connectionId", "status"]},
  {field: "integrationsRateLimits", type: "RateLimitPage", contract: "integrations.rate-limit.status", args: ["connectorId", "connectionId"]},
] as const

/**
 * Optional GraphQL surface. Every field delegates to the same service and
 * guards as REST, MCP and CLI, without duplicating business rules.
 */
@Hookable()
@Resolver("IntegrationsQuery")
@Authenticate("jwt")
export class IntegrationsGraphQLResolver {
  @Query("integrationsStatus", {result: t.any()})
  status(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalOrFail(principal)
    return kernel().status.report({}, requestContext(context, principal))
  }

  @Query("integrationsConnectors", {result: t.array(t.any())})
  connectors(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("enabled", t.optional(t.boolean())) enabled: boolean | undefined,
    @Arg("provider", t.optional(t.string())) provider: string | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().connectors.list({...(enabled !== undefined ? {enabled} : {}), ...(provider ? {provider} : {})}, requestContext(context, principal))
  }

  @Query("integrationsConnections", {result: t.array(t.any())})
  connections(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.optional(t.string())) connectorId: string | undefined,
    @Arg("status", t.optional(t.string())) status: string | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().oauth.listConnections({
      ...(connectorId ? {connectorId} : {}),
      ...(status ? {status} : {}),
    } as any, requestContext(context, principal))
  }

  @Query("integrationsConnection", {result: t.any()})
  connection(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectionId", t.string()) connectionId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().oauth.getConnection(connectionId, requestContext(context, principal))
  }

  @Query("integrationsMetadata", {result: t.any()})
  metadata(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.string()) connectorId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().clients.metadata(connectorId, requestContext(context, principal))
  }

  @Query("integrationsSync", {result: t.any()})
  syncStatus(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().sync.status(jobId, requestContext(context, principal))
  }

  @Query("integrationsSyncs", {result: t.array(t.any())})
  syncs(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.optional(t.string())) connectorId: string | undefined,
    @Arg("connectionId", t.optional(t.string())) connectionId: string | undefined,
    @Arg("status", t.optional(t.string())) status: string | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().sync.list({
      ...(connectorId ? {connectorId} : {}),
      ...(connectionId ? {connectionId} : {}),
      ...(status ? {status} : {}),
    } as any, requestContext(context, principal))
  }

  @Query("integrationsRateLimits", {result: t.any()})
  rateLimits(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.optional(t.string())) connectorId: string | undefined,
    @Arg("connectionId", t.optional(t.string())) connectionId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().rateLimits.status(connectorId, connectionId ?? null, requestContext(context, principal))
  }

  @Mutation("integrationsAuthorizeOAuth", {result: t.any()})
  authorize(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.string()) connectorId: string,
    @Arg("redirectUri", t.string()) redirectUri: string,
    @Arg("scopes", t.optional(t.array(t.string()))) scopes: string[] | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().oauth.authorize({connectorId, redirectUri, scopes}, requestContext(context, principal))
  }

  @Mutation("integrationsOAuthCallback", {result: t.any()})
  callback(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("state", t.string()) state: string,
    @Arg("code", t.string()) code: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().oauth.callback({state, code}, requestContext(context, principal))
  }

  @Mutation("integrationsRevokeConnection", {result: t.any()})
  revoke(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectionId", t.string()) connectionId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().oauth.revoke(connectionId, requestContext(context, principal))
  }

  @Mutation("integrationsRotateCredential", {result: t.any()})
  rotateCredential(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectionId", t.string()) connectionId: string,
    @Arg("secret", t.any()) secret: Record<string, unknown>,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().credentials.rotate({connectionId, secret}, requestContext(context, principal))
  }

  @Mutation("integrationsInvokeClient", {result: t.any()})
  invokeClient(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.string()) connectorId: string,
    @Arg("connectionId", t.string()) connectionId: string,
    @Arg("operation", t.string()) operation: string,
    @Arg("input", t.optional(t.any())) input: unknown,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().clients.invoke({connectorId, connectionId, operation, input}, requestContext(context, principal))
  }

  @Mutation("integrationsStartSync", {result: t.any()})
  startSync(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("connectorId", t.string()) connectorId: string,
    @Arg("connectionId", t.string()) connectionId: string,
    @Arg("mode", t.optional(t.string())) mode: string | undefined,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().sync.start({connectorId, connectionId, mode: mode as any}, requestContext(context, principal))
  }

  @Mutation("integrationsResumeSync", {result: t.any()})
  resumeSync(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().sync.resume(jobId, requestContext(context, principal))
  }

  @Mutation("integrationsReplaySync", {result: t.any()})
  replaySync(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("jobId", t.string()) jobId: string,
    @GqlContext() context: any,
  ) {
    principalOrFail(principal)
    return kernel().sync.replay(jobId, requestContext(context, principal))
  }
}
