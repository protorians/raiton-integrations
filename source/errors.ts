/**
 * Stable public error catalogue.
 *
 * Codes are stable across releases and safe to expose to API clients. Messages
 * are French by default and every error carries an actionable docs URL.
 */
export interface IntegrationsErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-integrations/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): IntegrationsErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const INTEGRATIONS_ERRORS = {
  CONFIG_INVALID: define("INTEGRATIONS_CONFIG_INVALID", 500, "La configuration d'intégrations est invalide."),
  CONFIG_EXISTS: define("INTEGRATIONS_CONFIG_EXISTS", 409, "Une configuration d'intégrations existe déjà."),
  CONTRACT_INCOMPATIBLE: define("INTEGRATIONS_CONTRACT_INCOMPATIBLE", 500, "Le contrat du module est incompatible avec cette version du framework."),
  CAPABILITY_UNKNOWN: define("INTEGRATIONS_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("INTEGRATIONS_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("INTEGRATIONS_CAPABILITY_DISABLED", 403, "Cette capacité d'intégration est désactivée."),
  SECRET_MISSING: define("INTEGRATIONS_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("INTEGRATIONS_ADAPTER_MISSING", 500, "Aucun adaptateur de persistance n'est configuré."),
  ADAPTER_INCOMPLETE: define("INTEGRATIONS_ADAPTER_INCOMPLETE", 500, "L'adaptateur de persistance est incomplet."),
  CONNECTOR_INVALID: define("INTEGRATIONS_CONNECTOR_INVALID", 422, "La déclaration du connecteur est invalide."),
  CONNECTOR_NOT_FOUND: define("INTEGRATIONS_CONNECTOR_NOT_FOUND", 404, "Connecteur introuvable."),
  CONNECTOR_CONFLICT: define("INTEGRATIONS_CONNECTOR_CONFLICT", 409, "Un connecteur avec cet identifiant existe déjà."),
  CONNECTOR_DISABLED: define("INTEGRATIONS_CONNECTOR_DISABLED", 409, "Ce connecteur est désactivé ; le job est refusé ou mis en pause."),
  CONNECTOR_INCOMPATIBLE: define("INTEGRATIONS_CONNECTOR_INCOMPATIBLE", 409, "Le connecteur est marqué incompatible après détection de dérive de schéma."),
  CONNECTION_NOT_FOUND: define("INTEGRATIONS_CONNECTION_NOT_FOUND", 404, "Connexion introuvable."),
  CONNECTION_NOT_ACTIVE: define("INTEGRATIONS_CONNECTION_NOT_ACTIVE", 409, "Cette connexion n'est pas active."),
  CONNECTION_RECONNECT_REQUIRED: define("INTEGRATIONS_CONNECTION_RECONNECT_REQUIRED", 401, "La connexion doit être renouvelée."),
  CONNECTION_REVOKED: define("INTEGRATIONS_CONNECTION_REVOKED", 410, "Cette connexion a été révoquée."),
  OAUTH_STATE_INVALID: define("INTEGRATIONS_OAUTH_STATE_INVALID", 422, "L'état OAuth est absent, expiré ou invalide."),
  OAUTH_EXCHANGE_FAILED: define("INTEGRATIONS_OAUTH_EXCHANGE_FAILED", 502, "L'échange de jeton OAuth a échoué."),
  OAUTH_SCOPE_MISMATCH: define("INTEGRATIONS_OAUTH_SCOPE_MISMATCH", 403, "Les scopes accordés sont insuffisants."),
  CREDENTIAL_NOT_FOUND: define("INTEGRATIONS_CREDENTIAL_NOT_FOUND", 404, "Credential introuvable."),
  CREDENTIAL_EXPIRED: define("INTEGRATIONS_CREDENTIAL_EXPIRED", 401, "Le credential a expiré."),
  CREDENTIAL_REVOKED: define("INTEGRATIONS_CREDENTIAL_REVOKED", 410, "Le credential a été révoqué."),
  CREDENTIAL_DECRYPTION_FAILED: define("INTEGRATIONS_CREDENTIAL_DECRYPTION_FAILED", 500, "Le credential n'a pas pu être déchiffré."),
  SYNC_NOT_FOUND: define("INTEGRATIONS_SYNC_NOT_FOUND", 404, "Synchronisation introuvable."),
  SYNC_LOCKED: define("INTEGRATIONS_SYNC_LOCKED", 409, "Une synchronisation est déjà en cours pour cette connexion."),
  SYNC_FAILED: define("INTEGRATIONS_SYNC_FAILED", 422, "La synchronisation a échoué."),
  SYNC_NOT_RESUMABLE: define("INTEGRATIONS_SYNC_NOT_RESUMABLE", 409, "Cette synchronisation ne peut pas être reprise."),
  RATE_LIMITED: define("INTEGRATIONS_RATE_LIMITED", 429, "La limite de débit du fournisseur est atteinte."),
  CIRCUIT_OPEN: define("INTEGRATIONS_CIRCUIT_OPEN", 503, "Le circuit breaker est ouvert pour ce fournisseur."),
  SCHEMA_DRIFT: define("INTEGRATIONS_SCHEMA_DRIFT", 409, "La réponse du fournisseur ne correspond plus au schéma déclaré."),
  PROVIDER_UNAVAILABLE: define("INTEGRATIONS_PROVIDER_UNAVAILABLE", 503, "Le fournisseur externe est indisponible."),
  TENANT_REQUIRED: define("INTEGRATIONS_TENANT_REQUIRED", 403, "Un tenant résolu côté serveur est requis."),
  TENANT_FORBIDDEN: define("INTEGRATIONS_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("INTEGRATIONS_PERMISSION_DENIED", 403, "Permission refusée."),
  QUOTA_EXCEEDED: define("INTEGRATIONS_QUOTA_EXCEEDED", 429, "Le quota d'intégrations est dépassé."),
  VALIDATION_FAILED: define("INTEGRATIONS_VALIDATION_FAILED", 422, "La requête est invalide."),
  DESTRUCTIVE_CONFIRMATION_REQUIRED: define("INTEGRATIONS_DESTRUCTIVE_CONFIRMATION_REQUIRED", 409, "Cette opération destructive exige une confirmation explicite."),
  IDEMPOTENCY_CONFLICT: define("INTEGRATIONS_IDEMPOTENCY_CONFLICT", 409, "Cette opération a déjà été traitée avec un autre contenu."),
  NOT_IMPLEMENTED: define("INTEGRATIONS_NOT_IMPLEMENTED", 501, "Cette opération n'est pas implémentée."),
} as const

export type IntegrationsErrorCode = (typeof INTEGRATIONS_ERRORS)[keyof typeof INTEGRATIONS_ERRORS]["code"]

export class IntegrationsError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: Record<string, unknown>
  readonly docsUrl: string

  constructor(
    definition: IntegrationsErrorDefinition | string,
    details?: Record<string, unknown>,
    message?: string,
  ) {
    const resolved = typeof definition === "string"
      ? Object.values(INTEGRATIONS_ERRORS).find(error => error.code === definition) ?? INTEGRATIONS_ERRORS.NOT_IMPLEMENTED
      : definition
    super(message ?? resolved.message)
    this.name = "IntegrationsError"
    this.code = resolved.code
    this.status = resolved.status
    this.details = details
    this.docsUrl = resolved.docsUrl ?? DOCS
  }

  toJSON(): Record<string, unknown> {
    return {
      error: true,
      code: this.code,
      status: this.status,
      message: this.message,
      ...(this.details ? {details: this.details} : {}),
      docsUrl: this.docsUrl,
    }
  }
}

export function isIntegrationsError(error: unknown): error is IntegrationsError {
  return error instanceof IntegrationsError
    || Boolean(error && typeof error === "object" && (error as any).name === "IntegrationsError" && typeof (error as any).code === "string")
}

export function integrationsErrorFor(code: string): IntegrationsErrorDefinition {
  return Object.values(INTEGRATIONS_ERRORS).find(error => error.code === code) ?? INTEGRATIONS_ERRORS.NOT_IMPLEMENTED
}
