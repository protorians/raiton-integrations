import crypto from "node:crypto"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"
import type {EncryptedSecret, JSONSchema} from "../types.ts"

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex")
}

export function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url")
}

export function fromBase64url(value: string): Buffer {
  return Buffer.from(value, "base64url")
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/**
 * Deterministic AES-256-GCM + HMAC cipher used as the dependency-free fallback
 * when no @raiton/vault hook is injected. The key is derived from the
 * configured encryption secret; the IV is derived from key + AAD + plaintext
 * so tests stay deterministic without storing plaintext anywhere.
 */
export class SecretCipher {
  private readonly key: Buffer

  constructor(secret: string, private readonly keyVersion = 1) {
    if (!secret || !secret.trim()) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.SECRET_MISSING, {
        hint: "Fournissez une clé de chiffrement non vide via INTEGRATIONS_ENCRYPTION_KEY.",
      })
    }
    this.key = crypto.createHash("sha256").update(secret, "utf8").digest()
  }

  encrypt(value: unknown, aad = ""): EncryptedSecret {
    const plaintext = JSON.stringify(value ?? null)
    const iv = crypto.createHmac("sha256", this.key).update(`${aad}\u0000${plaintext}`).digest().subarray(0, 12)
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv)
    if (aad) cipher.setAAD(Buffer.from(aad, "utf8"))
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      provider: "local",
      algorithm: "aes-256-gcm",
      iv: base64url(iv),
      tag: base64url(tag),
      aad: aad || undefined,
      ciphertext: base64url(ciphertext),
      keyVersion: this.keyVersion,
    }
  }

  decrypt<T = unknown>(encrypted: EncryptedSecret): T {
    try {
      const iv = fromBase64url(encrypted.iv ?? "")
      const tag = fromBase64url(encrypted.tag ?? "")
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.key, iv)
      if (encrypted.aad) decipher.setAAD(Buffer.from(encrypted.aad, "utf8"))
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([
        decipher.update(fromBase64url(encrypted.ciphertext)),
        decipher.final(),
      ]).toString("utf8")
      return JSON.parse(plaintext) as T
    } catch {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CREDENTIAL_DECRYPTION_FAILED, {
        hint: "Vérifiez la clé de chiffrement ou reconnectez le fournisseur.",
      })
    }
  }

  sign(value: unknown, purpose = "integrity"): string {
    return crypto.createHmac("sha256", this.key)
      .update(`${purpose}\u0000${JSON.stringify(value ?? null)}`)
      .digest("hex")
  }

  fingerprint(value: unknown): string {
    return crypto.createHmac("sha256", this.key).update(JSON.stringify(value ?? null)).digest("hex").slice(0, 32)
  }

  deriveToken(label: string): string {
    return crypto.createHmac("sha256", this.key).update(label).digest("base64url")
  }
}

const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"])

/** Validate the shape of a declared JSON-schema-like connector schema. */
export function validateSchemaDefinition(schema: unknown, field: string): JSONSchema {
  const issues: string[] = []
  const visit = (value: unknown, path: string): void => {
    if (!isPlainObject(value)) {
      issues.push(`${path}: un objet schéma est requis`)
      return
    }
    if (value.type !== undefined) {
      if (Array.isArray(value.type)) {
        if (!value.type.length || value.type.some(type => typeof type !== "string" || !SCHEMA_TYPES.has(type))) {
          issues.push(`${path}.type: type de schéma inconnu`)
        }
      } else if (typeof value.type !== "string" || !SCHEMA_TYPES.has(value.type)) {
        issues.push(`${path}.type: type de schéma inconnu`)
      }
    } else if (value.properties !== undefined || value.required !== undefined) {
      issues.push(`${path}.type: "object" est requis lorsque properties ou required est déclaré`)
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required) || value.required.some(item => typeof item !== "string")) {
        issues.push(`${path}.required: une liste de chaînes est requise`)
      }
    }
    if (value.properties !== undefined) {
      if (!isPlainObject(value.properties)) {
        issues.push(`${path}.properties: un objet est requis`)
      } else {
        for (const [key, child] of Object.entries(value.properties)) visit(child, `${path}.properties.${key}`)
      }
    }
    if (value.items !== undefined) {
      if (Array.isArray(value.items)) value.items.forEach((child, index) => visit(child, `${path}.items[${index}]`))
      else visit(value.items, `${path}.items`)
    }
  }
  visit(schema, field)
  if (issues.length) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONNECTOR_INVALID, {
      field,
      issues,
      hint: "Déclarez un schéma JSON valide (type, properties, required, items).",
    })
  }
  return schema as JSONSchema
}

function typeMatches(value: unknown, expected: string): boolean {
  switch (expected) {
    case "object": return isPlainObject(value)
    case "array": return Array.isArray(value)
    case "string": return typeof value === "string"
    case "number": return typeof value === "number" && Number.isFinite(value)
    case "integer": return typeof value === "number" && Number.isInteger(value)
    case "boolean": return typeof value === "boolean"
    case "null": return value === null
    default: return true
  }
}

/** Validate a runtime value against a declared connector schema. */
export function validateSchemaValue(value: unknown, schema: JSONSchema | undefined, path = "$"): string[] {
  if (!schema) return []
  const issues: string[] = []
  if (value === null && schema.nullable === true) return issues
  const declared = schema.type
  if (declared !== undefined) {
    const types = Array.isArray(declared) ? declared.map(String) : [String(declared)]
    if (!types.some(type => typeMatches(value, type))) {
      issues.push(`${path}: type attendu ${types.join("|")}`)
      return issues
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(candidate => Object.is(candidate, value))) {
    issues.push(`${path}: valeur hors enum`)
  }
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value) || value[key] === undefined) issues.push(`${path}.${key}: champ requis`)
      }
    }
    if (isPlainObject(schema.properties)) {
      for (const [key, child] of Object.entries(schema.properties)) {
        if (value[key] !== undefined) issues.push(...validateSchemaValue(value[key], child as JSONSchema, `${path}.${key}`))
      }
    }
    if (schema.additionalProperties === false && isPlainObject(schema.properties)) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) issues.push(`${path}.${key}: champ non déclaré`)
      }
    }
  }
  if (Array.isArray(value) && schema.items && !Array.isArray(schema.items)) {
    value.forEach((item, index) => issues.push(...validateSchemaValue(item, schema.items as JSONSchema, `${path}[${index}]`)))
  }
  return issues
}

export function parseScopeString(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean)
  if (typeof value === "string") return value.split(/[\s,]+/).map(item => item.trim()).filter(Boolean)
  return []
}

export function headerValue(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

const SECRET_PATTERN = /(bearer\s+[a-z0-9._~+/=-]+|token["'=:\s]+[^\s"',}]+|secret["'=:\s]+[^\s"',}]+|authorization["'=:\s]+[^\s"',}]+)/gi

export function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(SECRET_PATTERN, "[redacted]").slice(0, 300)
}

export function networkErrorCode(error: unknown): string {
  const candidate = error as any
  return String(candidate?.code ?? candidate?.name ?? "NETWORK_ERROR")
}
