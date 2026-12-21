import type {IntegrationsKernel} from "../kernel.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"
import {sanitizeSecrets} from "../events.ts"
import {
  CredentialView,
  type Credential,
  type CredentialRotateInput,
  type CredentialSecretInput,
  type CredentialStoreInput,
  type CredentialVerificationInput,
  type CredentialVerificationResult,
  type EncryptedSecret,
  type IntegrationsContext,
} from "../types.ts"

interface InternalOptions {
  internal?: boolean
  reason?: string
}

function hasSecret(secret: CredentialSecretInput | undefined): boolean {
  if (!secret || typeof secret !== "object") return false
  return Object.entries(secret).some(([key, value]) =>
    key !== "tokenType" && typeof value === "string" && value.length > 0,
  ) || Object.keys(secret).some(key => key !== "tokenType" && secret[key] !== undefined && secret[key] !== null)
}

function normalizeSecret(secret: unknown): CredentialSecretInput {
  if (!secret || typeof secret !== "object" || Array.isArray(secret)) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
      field: "secret",
      hint: "Un objet secret (accessToken, refreshToken ou apiKey) est requis.",
    })
  }
  if (!hasSecret(secret as CredentialSecretInput)) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
      field: "secret",
      hint: "Le secret ne contient aucun jeton ou clé exploitable.",
    })
  }
  return {...(secret as CredentialSecretInput)}
}

export class CredentialsService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  private assert(): void {
    this.kernel.assertCapability("credentials")
  }

  private async encryptSecret(
    secret: CredentialSecretInput,
    connection: {id: string; connectorId: string; tenantId?: string | null},
    credentialId?: string,
  ): Promise<EncryptedSecret> {
    const vault = this.kernel.hooks.vault
    if (vault?.encrypt) {
      const sealed = await vault.encrypt(secret, {
        tenantId: connection.tenantId ?? null,
        purpose: "credential",
        connectionId: connection.id,
        credentialId,
      })
      return {
        provider: "vault",
        algorithm: "vault-hook",
        ciphertext: JSON.stringify(sealed ?? null),
        keyVersion: this.kernel.config.encryption.keyVersion,
      }
    }
    return this.kernel.cipher.encrypt(secret, `credential:${connection.id}:${connection.connectorId}`)
  }

  private async decryptSecret(credential: Credential, connection?: {id: string; connectorId: string; tenantId?: string | null} | null): Promise<CredentialSecretInput> {
    const encrypted = credential.encrypted
    if (!encrypted) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_DECRYPTION_FAILED, {credentialId: credential.id})
    }
    if (encrypted.provider === "vault") {
      const vault = this.kernel.hooks.vault
      if (!vault?.decrypt) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_DECRYPTION_FAILED, {
          credentialId: credential.id,
          hint: "Le hook vault.decrypt est requis pour lire ce credential scellé par vault.",
        })
      }
      let parsed: unknown = null
      try {
        parsed = JSON.parse(encrypted.ciphertext)
      } catch {
        parsed = encrypted.ciphertext
      }
      const value = await vault.decrypt(parsed, {
        tenantId: connection?.tenantId ?? credential.tenantId ?? null,
        purpose: "credential",
        connectionId: credential.connectionId,
        credentialId: credential.id,
      })
      if (typeof value === "string") {
        try {
          const decoded = JSON.parse(value)
          if (decoded && typeof decoded === "object") return decoded as CredentialSecretInput
        } catch {
          return {accessToken: value}
        }
        return {accessToken: value}
      }
      if (value && typeof value === "object") return {...(value as CredentialSecretInput)}
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_DECRYPTION_FAILED, {credentialId: credential.id})
    }
    try {
      return this.kernel.cipher.decrypt<CredentialSecretInput>(encrypted)
    } catch (error) {
      if (error instanceof IntegrationsError) throw error
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_DECRYPTION_FAILED, {credentialId: credential.id})
    }
  }

  async toView(credential: Credential): Promise<CredentialView> {
    let flags = {access: credential.kind === "oauth2", refresh: false, apiKey: credential.kind === "apiKey"}
    try {
      const secret = await this.decryptSecret(credential)
      flags = {
        access: Boolean(secret.accessToken),
        refresh: Boolean(secret.refreshToken),
        apiKey: Boolean(secret.apiKey),
      }
    } catch {
      // A masked view stays safe even when the decryptor is temporarily unavailable.
    }
    return {
      id: credential.id,
      connectionId: credential.connectionId,
      connectorId: credential.connectorId,
      kind: credential.kind,
      version: credential.version,
      status: credential.status,
      scopes: [...credential.scopes],
      expiresAt: credential.expiresAt ?? null,
      rotatedAt: credential.rotatedAt ?? null,
      revokedAt: credential.revokedAt ?? null,
      lastUsedAt: credential.lastUsedAt ?? null,
      fingerprint: credential.fingerprint,
      hasAccessToken: flags.access,
      hasRefreshToken: flags.refresh,
      hasApiKey: flags.apiKey,
      createdAt: credential.createdAt,
      updatedAt: credential.updatedAt,
      tenantId: credential.tenantId ?? null,
      organizationId: credential.organizationId ?? null,
    }
  }

  async findScoped(where: Partial<Credential>, ctx: IntegrationsContext = {}): Promise<Credential | null> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const candidates = await this.kernel.adapter.credentials.findMany(where)
    return candidates.find(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    ) ?? null
  }

  async latestForConnectionInternal(connectionId: string, ctx: IntegrationsContext = {}): Promise<Credential | null> {
    const records = await this.findManyScoped({connectionId}, ctx)
    return records
      .filter(record => record.status === "active")
      .sort((left, right) => right.version - left.version)[0] ?? null
  }

  private async findManyScoped(where: Partial<Credential>, ctx: IntegrationsContext): Promise<Credential[]> {
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.credentials.findMany(where)
    return records.filter(record =>
      (record.tenantId ?? null) === tenantId && (record.organizationId ?? null) === organizationId,
    )
  }

  private async revokeRecord(credential: Credential, now: string): Promise<Credential> {
    return (await this.kernel.adapter.credentials.update(credential.id, {
      status: "revoked",
      revokedAt: now,
    }))!
  }

  async store(input: CredentialStoreInput, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<CredentialView> {
    if (!options.internal) this.assert()
    const connection = await this.kernel.connectors.requireConnection(input.connectionId, ctx)
    if (connection.status === "revoked") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_REVOKED, {connectionId: connection.id})
    }
    if (input.connectorId && input.connectorId !== connection.connectorId) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
        field: "connectorId",
        hint: "Le connecteur ne correspond pas à la connexion.",
      })
    }
    const secret = normalizeSecret(input.secret)
    const used = await this.kernel.adapter.credentials.count()
    this.kernel.assertQuota("credentials", used, this.kernel.config.quotas.maxCredentials, ctx)
    if (this.kernel.config.multiTenant && this.kernel.config.quotas.maxCredentialsPerTenant !== null) {
      const tenantUsed = await this.kernel.adapter.credentials.count({tenantId: connection.tenantId ?? null})
      this.kernel.assertQuota("credentialsPerTenant", tenantUsed, this.kernel.config.quotas.maxCredentialsPerTenant, ctx)
    }
    const existing = await this.findManyScoped({connectionId: connection.id}, ctx)
    const now = this.kernel.iso()
    let revokedCredentialId: string | undefined
    for (const candidate of existing.filter(item => item.status === "active")) {
      await this.revokeRecord(candidate, now)
      revokedCredentialId = candidate.id
    }
    const version = input.version ?? (existing.reduce((max, item) => Math.max(max, item.version), 0) + 1)
    const kind = input.kind ?? (secret.apiKey ? "apiKey" : "oauth2")
    const encrypted = await this.encryptSecret(secret, connection)
    const fingerprint = this.kernel.cipher.fingerprint(secret)
    const credential = await this.kernel.adapter.credentials.create({
      connectionId: connection.id,
      connectorId: connection.connectorId,
      kind,
      version,
      status: "active",
      scopes: input.scopes ?? connection.scopes,
      expiresAt: input.expiresAt ?? null,
      rotatedAt: version > 1 ? now : null,
      revokedAt: null,
      lastUsedAt: null,
      encrypted,
      fingerprint,
      metadata: input.metadata ? sanitizeSecrets(input.metadata) as Record<string, unknown> : undefined,
      tenantId: connection.tenantId ?? null,
      organizationId: connection.organizationId ?? null,
    })
    await this.kernel.adapter.connections.update(connection.id, {credentialId: credential.id})
    await this.kernel.recordAudit("credential", credential.id, "credential.store", "allowed", ctx, {
      connectionId: connection.id,
      connectorId: connection.connectorId,
      version,
      revokedCredentialId,
    })
    return this.toView(credential)
  }

  async get(credentialId: string, ctx: IntegrationsContext = {}): Promise<CredentialView> {
    this.assert()
    const credential = await this.findScoped({id: credentialId}, ctx)
    if (!credential) throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {credentialId})
    return this.toView(credential)
  }

  async list(filter: {connectionId?: string; connectorId?: string; status?: Credential["status"]} = {}, ctx: IntegrationsContext = {}): Promise<CredentialView[]> {
    this.assert()
    const records = await this.findManyScoped(
      {
        ...(filter.connectionId ? {connectionId: filter.connectionId} : {}),
        ...(filter.connectorId ? {connectorId: filter.connectorId} : {}),
        ...(filter.status ? {status: filter.status} : {}),
      },
      ctx,
    )
    return Promise.all(records.map(record => this.toView(record)))
  }

  /** Internal decryption for clients/oauth. Never expose this result on public surfaces. */
  async reveal(credentialId: string, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<CredentialSecretInput> {
    if (!options.internal) this.assert()
    const credential = await this.findScoped({id: credentialId}, ctx)
    if (!credential) throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {credentialId})
    if (credential.status === "revoked") throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_REVOKED, {credentialId})
    if (credential.expiresAt && Date.parse(credential.expiresAt) <= this.kernel.now()) {
      await this.kernel.adapter.credentials.update(credential.id, {status: "expired"})
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_EXPIRED, {credentialId, expiresAt: credential.expiresAt})
    }
    const connection = await this.kernel.adapter.connections.findById(credential.connectionId)
    return this.decryptSecret(credential, connection)
  }

  async resolveSecret(connectionId: string, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<CredentialSecretInput> {
    if (!options.internal) this.assert()
    const credential = await this.latestForConnectionInternal(connectionId, ctx)
    if (!credential) throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {connectionId})
    return this.reveal(credential.id, ctx, options)
  }

  async rotate(input: CredentialRotateInput, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<CredentialView> {
    if (!options.internal) this.assert()
    let current: Credential | null = null
    if (input.credentialId) {
      current = await this.findScoped({id: input.credentialId}, ctx)
    } else if (input.connectionId) {
      current = await this.latestForConnectionInternal(input.connectionId, ctx)
      if (!current) {
        const candidates = await this.findManyScoped({connectionId: input.connectionId}, ctx)
        current = candidates.sort((left, right) => right.version - left.version)[0] ?? null
      }
    }
    if (!current) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {
        credentialId: input.credentialId,
        connectionId: input.connectionId,
      })
    }
    const connection = await this.kernel.connectors.requireConnection(current.connectionId, ctx)
    if (connection.status === "revoked") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTION_REVOKED, {connectionId: connection.id})
    }
    const secret = normalizeSecret(input.secret)
    const now = this.kernel.iso()
    const nextVersion = current.version + 1
    const existing = await this.findManyScoped({connectionId: connection.id}, ctx)
    for (const candidate of existing.filter(item => item.status === "active")) {
      await this.revokeRecord(candidate, now)
    }
    const encrypted = await this.encryptSecret(secret, connection)
    const credential = await this.kernel.adapter.credentials.create({
      connectionId: connection.id,
      connectorId: connection.connectorId,
      kind: current.kind,
      version: nextVersion,
      status: "active",
      scopes: input.scopes ?? current.scopes,
      expiresAt: input.expiresAt === undefined ? null : input.expiresAt,
      rotatedAt: now,
      revokedAt: null,
      lastUsedAt: null,
      encrypted,
      fingerprint: this.kernel.cipher.fingerprint(secret),
      metadata: {reason: options.reason ?? "rotation"},
      tenantId: connection.tenantId ?? null,
      organizationId: connection.organizationId ?? null,
    })
    await this.kernel.adapter.connections.update(connection.id, {
      credentialId: credential.id,
      status: connection.status === "reconnect_required" ? "active" : connection.status,
      lastError: connection.status === "reconnect_required" ? null : connection.lastError,
      reconnectReason: connection.status === "reconnect_required" ? null : connection.reconnectReason,
    })
    await this.kernel.publish(this.kernel.eventsModule.IntegrationsCredentialRotated, {
      eventId: this.kernel.newId(),
      credentialId: credential.id,
      connectionId: connection.id,
      version: nextVersion,
      revokedCredentialId: current.id,
    }, ctx)
    await this.kernel.recordAudit("credential", credential.id, "credential.rotate", "allowed", ctx, {
      connectionId: connection.id,
      previousCredentialId: current.id,
      version: nextVersion,
      reason: options.reason ?? "rotation",
    })
    return this.toView(credential)
  }

  async updateSecretForConnection(
    connectionId: string,
    secret: CredentialSecretInput,
    ctx: IntegrationsContext = {},
    options: InternalOptions = {},
  ): Promise<CredentialView> {
    return this.rotate({connectionId, secret}, ctx, options)
  }

  async verify(
    input: string | CredentialVerificationInput,
    second?: string[] | IntegrationsContext,
    third?: IntegrationsContext,
  ): Promise<CredentialVerificationResult> {
    this.assert()
    let requiredScopes: string[] = []
    let ctx: IntegrationsContext = {}
    let target: CredentialVerificationInput
    if (typeof input === "string") {
      target = {credentialId: input}
      if (Array.isArray(second)) {
        requiredScopes = second
        ctx = third ?? {}
      } else {
        ctx = (second as IntegrationsContext) ?? {}
      }
    } else {
      target = input
      requiredScopes = input.requiredScopes ?? []
      ctx = (second as IntegrationsContext) ?? {}
    }
    let credential: Credential | null = null
    if (target.credentialId) {
      credential = await this.findScoped({id: target.credentialId}, ctx)
    } else if (target.connectionId) {
      credential = await this.latestForConnectionInternal(target.connectionId, ctx)
    }
    if (!credential) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {
        credentialId: target.credentialId,
        connectionId: target.connectionId,
      })
    }
    const now = this.kernel.now()
    const expired = Boolean(credential.expiresAt && Date.parse(credential.expiresAt) <= now)
    if (expired && credential.status === "active") {
      await this.kernel.adapter.credentials.update(credential.id, {status: "expired"})
      credential = {...credential, status: "expired"}
    }
    const connection = await this.kernel.adapter.connections.findById(credential.connectionId)
    const missingScopes = requiredScopes.filter(scope => !credential!.scopes.includes(scope))
    let reason: string | undefined
    if (credential.status !== "active") reason = credential.status
    else if (connection?.status === "revoked") reason = "connection_revoked"
    else if (connection?.status === "reconnect_required") reason = "connection_reconnect_required"
    else if (expired) reason = "expired"
    else if (missingScopes.length) reason = "scope_mismatch"
    const valid = !reason
    return {
      valid,
      status: credential.status,
      credentialId: credential.id,
      connectionId: credential.connectionId,
      scopes: [...credential.scopes],
      missingScopes,
      expiresAt: credential.expiresAt ?? null,
      expired,
      ...(reason && !valid ? {reason} : {}),
    }
  }

  async verifyScopes(credentialId: string, requiredScopes: string[], ctx: IntegrationsContext = {}): Promise<CredentialVerificationResult> {
    return this.verify({credentialId, requiredScopes}, ctx)
  }

  async status(credentialId: string, ctx: IntegrationsContext = {}): Promise<CredentialView & {expired: boolean}> {
    const view = await this.get(credentialId, ctx)
    return {...view, expired: Boolean(view.expiresAt && Date.parse(view.expiresAt) <= this.kernel.now())}
  }

  async revoke(credentialId: string, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<CredentialView> {
    if (!options.internal) this.assert()
    const credential = await this.findScoped({id: credentialId}, ctx)
    if (!credential) throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_NOT_FOUND, {credentialId})
    const updated = credential.status === "revoked" ? credential : await this.revokeRecord(credential, this.kernel.iso())
    await this.kernel.recordAudit("credential", credentialId, "credential.revoke", "allowed", ctx, {
      connectionId: credential.connectionId,
      reason: options.reason ?? "revoke",
    })
    return this.toView(updated)
  }

  async revokeConnection(connectionId: string, ctx: IntegrationsContext = {}, options: InternalOptions = {}): Promise<number> {
    if (!options.internal) this.assert()
    const connection = await this.kernel.connectors.requireConnection(connectionId, ctx)
    const records = await this.findManyScoped({connectionId: connection.id}, ctx)
    const now = this.kernel.iso()
    let revoked = 0
    for (const record of records.filter(item => item.status === "active")) {
      await this.revokeRecord(record, now)
      revoked += 1
    }
    return revoked
  }

  async expiring(withinMs: number, ctx: IntegrationsContext = {}): Promise<CredentialView[]> {
    this.assert()
    const now = this.kernel.now()
    const records = await this.findManyScoped({status: "active"}, ctx)
    const selected = records.filter(record => {
      if (!record.expiresAt) return false
      const at = Date.parse(record.expiresAt)
      return at <= now + withinMs
    })
    return Promise.all(selected.map(record => this.toView(record)))
  }

  /** List credentials (scoped) with expired flag, used by diagnostics. */
  async expirations(ctx: IntegrationsContext = {}): Promise<{
    active: number
    expired: number
    expiringSoon: number
    expiring: Array<{credentialId: string; connectionId: string; expiresAt: string}>
  }> {
    const records = await this.findManyScoped({}, ctx)
    const now = this.kernel.now()
    const horizon = now + 24 * 60 * 60 * 1000
    const active = records.filter(record => record.status === "active")
    const expired = records.filter(record =>
      record.status === "expired" || Boolean(record.expiresAt && Date.parse(record.expiresAt) <= now),
    )
    const expiring = active
      .filter(record => record.expiresAt && Date.parse(record.expiresAt) > now && Date.parse(record.expiresAt) <= horizon)
      .map(record => ({
        credentialId: record.id,
        connectionId: record.connectionId,
        expiresAt: record.expiresAt!,
      }))
    return {
      active: active.length,
      expired: expired.length,
      expiringSoon: expiring.length,
      expiring,
    }
  }
}
