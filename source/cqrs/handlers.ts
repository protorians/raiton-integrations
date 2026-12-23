import "reflect-metadata"
import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {IntegrationsRuntime, type IntegrationsKernel} from "../kernel.ts"
import {integrationsHealth} from "../plugin.ts"
import type {IntegrationsContext} from "../types.ts"
import * as C from "./contracts.ts"

function kernel(): IntegrationsKernel {
  return IntegrationsRuntime.require()
}

function ctxOf(payload: Record<string, any>): IntegrationsContext {
  return {
    actorId: payload.actorId ?? null,
    tenantId: payload.tenantId ?? null,
    organizationId: payload.organizationId ?? null,
    correlationId: payload.correlationId ?? payload.requestId ?? null,
    requestId: payload.requestId ?? null,
  }
}

@Hookable()
@CommandHandler(C.RegisterConnectorCommand)
export class RegisterConnectorHandler {
  async handle(message: any) {
    const {actorId, tenantId, organizationId, correlationId, requestId, ...input} = message.payload
    return kernel().connectors.declare(input, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListConnectorsQuery)
export class ListConnectorsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().connectors.list({
      ...(p.enabled !== undefined ? {enabled: p.enabled} : {}),
      ...(p.provider ? {provider: p.provider} : {}),
      ...(p.environment ? {environment: p.environment} : {}),
      ...(p.status ? {status: p.status} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.DisableConnectorCommand)
export class DisableConnectorHandler {
  async handle(message: any) {
    return kernel().connectors.disable(message.payload.connectorId, message.payload.reason, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.AuthorizeOAuthCommand)
export class AuthorizeOAuthHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().oauth.authorize({
      connectorId: p.connectorId,
      redirectUri: p.redirectUri,
      scopes: p.scopes,
      state: p.state,
      nonce: p.nonce,
      codeVerifier: p.codeVerifier,
      environment: p.environment,
      organizationId: p.organizationId,
      metadata: p.metadata,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.OAuthCallbackCommand)
export class OAuthCallbackHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().oauth.callback({
      state: p.state,
      code: p.code,
      connectorId: p.connectorId,
      redirectUri: p.redirectUri,
      organizationId: p.organizationId,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.RevokeConnectionCommand)
export class RevokeConnectionHandler {
  async handle(message: any) {
    return kernel().oauth.revoke(message.payload.connectionId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListConnectionsQuery)
export class ListConnectionsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().oauth.listConnections({
      ...(p.connectorId ? {connectorId: p.connectorId} : {}),
      ...(p.status ? {status: p.status} : {}),
    } as any, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.GetConnectionQuery)
export class GetConnectionHandler {
  async handle(message: any) {
    return kernel().oauth.getConnection(message.payload.connectionId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.RotateCredentialCommand)
export class RotateCredentialHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().credentials.rotate({
      credentialId: p.credentialId,
      connectionId: p.connectionId,
      secret: p.secret,
      scopes: p.scopes,
      expiresAt: p.expiresAt,
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.VerifyCredentialQuery)
export class VerifyCredentialHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().credentials.verify({
      credentialId: p.credentialId,
      connectionId: p.connectionId,
      requiredScopes: p.requiredScopes,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.InvokeClientCommand)
export class InvokeClientHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().clients.invoke({
      connectorId: p.connectorId,
      connectionId: p.connectionId,
      operation: p.operation,
      input: p.input,
      params: p.params,
      headers: p.headers,
      method: p.method,
      path: p.path,
      idempotencyKey: p.idempotencyKey,
      organizationId: p.organizationId,
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ClientMetadataQuery)
export class ClientMetadataHandler {
  async handle(message: any) {
    return kernel().clients.metadata(message.payload.connectorId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.StartSyncCommand)
export class StartSyncHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().sync.start({
      connectorId: p.connectorId,
      connectionId: p.connectionId,
      mode: p.mode,
      operation: p.operation,
      params: p.params,
      batchSize: p.batchSize,
      maxPages: p.maxPages,
      idempotencyKey: p.idempotencyKey,
      cursor: p.cursor,
      organizationId: p.organizationId,
    } as any, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ResumeSyncCommand)
export class ResumeSyncHandler {
  async handle(message: any) {
    return kernel().sync.resume(message.payload.jobId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.ReplaySyncCommand)
export class ReplaySyncHandler {
  async handle(message: any) {
    return kernel().sync.replay(message.payload.jobId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.SyncStatusQuery)
export class SyncStatusHandler {
  async handle(message: any) {
    return kernel().sync.status(message.payload.jobId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSyncsQuery)
export class ListSyncsHandler {
  async handle(message: any) {
    const p = message.payload
    const jobs = await kernel().sync.list({
      ...(p.connectorId ? {connectorId: p.connectorId} : {}),
      ...(p.connectionId ? {connectionId: p.connectionId} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.mode ? {mode: p.mode} : {}),
    } as any, ctxOf(p))
    const offset = Math.max(0, p.offset ?? 0)
    const limit = Math.min(200, Math.max(1, p.limit ?? 50))
    return {items: jobs.slice(offset, offset + limit), total: jobs.length, limit, offset}
  }
}

@Hookable()
@QueryHandler(C.RateLimitStatusQuery)
export class RateLimitStatusHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().rateLimits.status(p.connectorId, p.connectionId ?? null, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ProcessRetriesCommand)
export class ProcessRetriesHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().retries.processDlq({
      entryId: p.entryId,
      limit: p.limit,
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.IntegrationsHealthQuery)
export class IntegrationsHealthHandler {
  async handle(message: any) {
    return integrationsHealth(kernel())
  }
}

export const INTEGRATIONS_HANDLERS = [
  RegisterConnectorHandler,
  ListConnectorsHandler,
  DisableConnectorHandler,
  AuthorizeOAuthHandler,
  OAuthCallbackHandler,
  RevokeConnectionHandler,
  ListConnectionsHandler,
  GetConnectionHandler,
  RotateCredentialHandler,
  VerifyCredentialHandler,
  InvokeClientHandler,
  ClientMetadataHandler,
  StartSyncHandler,
  ResumeSyncHandler,
  ReplaySyncHandler,
  SyncStatusHandler,
  ListSyncsHandler,
  RateLimitStatusHandler,
  ProcessRetriesHandler,
  IntegrationsHealthHandler,
] as const
