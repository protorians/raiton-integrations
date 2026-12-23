import "reflect-metadata"
import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Get, HealthCheck, Hookable, Param, Post, Req} from "raiton/framework"
import {Input, Output} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {IntegrationsRuntime} from "../kernel.ts"
import {integrationsHealth} from "../plugin.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import type {IntegrationsContext} from "../types.ts"
import {
  ClientInvokeBody,
  ConnectorRegisterBody,
  DisableConnectorBody,
  OAuthAuthorizeBody,
  OAuthCallbackBody,
  ProcessRetriesBody,
  RotateCredentialBody,
  StartSyncBody,
  VerifyCredentialBody,
  View,
} from "../http/contracts.ts"

function kernel() {
  return IntegrationsRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isIntegrationsError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(error.details ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): IntegrationsContext {
  const attributes = (principal?.attributes ?? {}) as Record<string, any>
  const tenantHeader = header(req, "x-tenant-id")
  const organizationHeader = header(req, "x-organization-id")
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? attributes.tenantId ?? null,
    organizationId: organizationHeader ?? attributes.organizationId ?? null,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
    requestId: req?.state?.requestId ?? null,
    ip: req?.ip ?? header(req, "x-forwarded-for") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new IntegrationsError(INTEGRATIONS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal!
}

@Hookable()
@Controllable("/integrations")
export class IntegrationsController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/integrations"})
  @Output(View)
  health() {
    return run(() => integrationsHealth())
  }

  @Get("/status")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  status(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().status.report({}, requestContext(req, principal)))
  }

  @Post("/connectors")
  @Authenticate("jwt")
  @Scopes("integrations:write")
  @Input(ConnectorRegisterBody)
  @Output(View)
  registerConnector(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().connectors.declare(body, requestContext(req, principal)))
  }

  @Get("/connectors")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  listConnectors(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => kernel().connectors.list({
      ...(q.enabled !== undefined ? {enabled: q.enabled === true || q.enabled === "true"} : {}),
      ...(q.provider ? {provider: q.provider} : {}),
      ...(q.environment ? {environment: q.environment} : {}),
      ...(q.status ? {status: q.status} : {}),
    }, requestContext(req, principal)))
  }

  @Post("/connectors/:id/disable")
  @Authenticate("jwt")
  @Scopes("integrations:write")
  @Input(DisableConnectorBody)
  @Output(View)
  disableConnector(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().connectors.disable(id, body?.reason ?? "disabled", requestContext(req, principal)))
  }

  @Post("/oauth/authorize")
  @Authenticate("jwt")
  @Scopes("integrations:connect")
  @Input(OAuthAuthorizeBody)
  @Output(View)
  authorizeOAuth(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().oauth.authorize(body, requestContext(req, principal)))
  }

  @Post("/oauth/callback")
  @Authenticate("jwt")
  @Scopes("integrations:connect")
  @Input(OAuthCallbackBody)
  @Output(View)
  oauthCallback(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().oauth.callback(body, requestContext(req, principal)))
  }

  @Post("/connections/:id/revoke")
  @Authenticate("jwt")
  @Scopes("integrations:connect")
  @Output(View)
  revokeConnection(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().oauth.revoke(id, requestContext(req, principal)))
  }

  @Get("/connections")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  listConnections(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => kernel().oauth.listConnections({
      ...(q.connectorId ? {connectorId: q.connectorId} : {}),
      ...(q.status ? {status: q.status} : {}),
    } as any, requestContext(req, principal)))
  }

  @Get("/connections/:id")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  getConnection(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().oauth.getConnection(id, requestContext(req, principal)))
  }

  @Post("/credentials/:id/rotate")
  @Authenticate("jwt")
  @Scopes("integrations:write")
  @Input(RotateCredentialBody)
  @Output(View)
  rotateCredential(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().credentials.rotate({
      credentialId: body.credentialId ?? id,
      connectionId: body.connectionId,
      secret: body.secret,
      scopes: body.scopes,
      expiresAt: body.expiresAt,
    }, requestContext(req, principal)))
  }

  @Post("/credentials/verify")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Input(VerifyCredentialBody)
  @Output(View)
  verifyCredential(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().credentials.verify({
      credentialId: body.credentialId,
      connectionId: body.connectionId,
      requiredScopes: body.requiredScopes,
    }, requestContext(req, principal)))
  }

  @Post("/clients/:connectorId/invoke")
  @Authenticate("jwt")
  @Scopes("integrations:write")
  @Input(ClientInvokeBody)
  @Output(View)
  invokeClient(@CurrentUser() principal: AuthPrincipal | null, @Param("connectorId") connectorId: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().clients.invoke({
      ...body,
      connectorId,
    }, requestContext(req, principal)))
  }

  @Get("/clients/:connectorId/metadata")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  clientMetadata(@CurrentUser() principal: AuthPrincipal | null, @Param("connectorId") connectorId: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().clients.metadata(connectorId, requestContext(req, principal)))
  }

  @Post("/sync")
  @Authenticate("jwt")
  @Scopes("integrations:sync")
  @Input(StartSyncBody)
  @Output(View)
  startSync(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().sync.start(body, requestContext(req, principal)))
  }

  @Get("/sync")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  listSyncs(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => kernel().sync.list({
      ...(q.connectorId ? {connectorId: q.connectorId} : {}),
      ...(q.connectionId ? {connectionId: q.connectionId} : {}),
      ...(q.status ? {status: q.status} : {}),
      ...(q.mode ? {mode: q.mode} : {}),
    } as any, requestContext(req, principal)))
  }

  @Get("/sync/:id")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  syncStatus(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().sync.status(id, requestContext(req, principal)))
  }

  @Post("/sync/:id/resume")
  @Authenticate("jwt")
  @Scopes("integrations:sync")
  @Output(View)
  resumeSync(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().sync.resume(id, requestContext(req, principal)))
  }

  @Post("/sync/:id/replay")
  @Authenticate("jwt")
  @Scopes("integrations:sync")
  @Output(View)
  replaySync(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().sync.replay(id, requestContext(req, principal)))
  }

  @Get("/rate-limits")
  @Authenticate("jwt")
  @Scopes("integrations:read")
  @Output(View)
  rateLimits(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => kernel().rateLimits.status(q.connectorId, q.connectionId ?? null, requestContext(req, principal)))
  }

  @Post("/retries/process")
  @Authenticate("jwt")
  @Scopes("integrations:write")
  @Input(ProcessRetriesBody)
  @Output(View)
  processRetries(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => kernel().retries.processDlq({
      entryId: body?.entryId,
      limit: body?.limit,
    }, requestContext(req, principal)))
  }
}
