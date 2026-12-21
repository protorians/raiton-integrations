import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_CODES,
  CAPABILITY_DEFINITIONS,
  type CapabilityCode,
  type CapabilityId,
  type CapabilityInput,
  type IntegrationsModuleConfig,
  type IntegrationsModuleConfigInput,
} from "./types.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "./errors.ts"

export const CONFIG_VERSION = 1
export const CONTRACT_VERSION = "1.0.0"
export const IMPLEMENTED_CAPABILITIES: readonly CapabilityId[] = CAPABILITIES
export const CONFIG_FILE = "raiton-integrations.config.json"
export const MODULE_CONFIG_STEMS = [CONFIG_FILE, "raiton-integrations.config.mjs", "raiton-integrations.config.js"]
export const MANIFEST_FILE = "raiton-integrations.persistence.json"

const DEPENDENCIES: Record<CapabilityId, CapabilityId[]> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, [...definition.requires]]),
) as Record<CapabilityId, CapabilityId[]>

const CAPABILITY_ALIASES: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.flatMap(definition => [
    [definition.id, definition.id],
    ...definition.aliases.map(alias => [alias.toLowerCase(), definition.id]),
  ]),
) as Record<string, CapabilityId>

const CAPABILITY_BY_CODE: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition.id]),
) as Record<string, CapabilityId>

export const DEFAULT_INTEGRATIONS_CONFIG: IntegrationsModuleConfig = {
  configVersion: CONFIG_VERSION,
  capabilities: [...CAPABILITIES],
  multiTenant: false,
  environments: ["development", "staging", "production"],
  defaultEnvironment: "production",
  retries: {
    maxAttempts: 3,
    backoffMs: 100,
    maxBackoffMs: 30_000,
    multiplier: 2,
    jitter: 0.2,
  },
  circuitBreaker: {
    failureThreshold: 5,
    successThreshold: 2,
    openMs: 30_000,
    halfOpenMaxCalls: 1,
  },
  rateLimit: {
    defaultLimit: 60,
    defaultWindowSeconds: 60,
    defaultBackoffMs: 1_000,
    maxBackoffMs: 300_000,
    maxQueue: 1_000,
  },
  sync: {
    batchSize: 100,
    maxPages: 1_000,
    lockTtlSeconds: 900,
    pageTimeoutMs: 30_000,
  },
  secrets: {
    encryptionKeyEnv: "INTEGRATIONS_ENCRYPTION_KEY",
    signingKeyEnv: "INTEGRATIONS_SIGNING_KEY",
  },
  encryption: {
    algorithm: "aes-256-gcm",
    keyVersion: 1,
    keyEnv: "INTEGRATIONS_ENCRYPTION_KEY",
  },
  persistence: {
    orm: null,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "integrations_",
    strategy: "row",
    manifest: MANIFEST_FILE,
  },
  quotas: {
    maxConnections: 1_000,
    maxConnectionsPerTenant: 100,
    maxSyncJobs: 10_000,
    maxSyncJobsPerTenant: 1_000,
    maxCredentials: 10_000,
    maxCredentialsPerTenant: 1_000,
  },
  observability: {
    logLevel: "info",
    metrics: true,
    traces: false,
  },
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Record<string, any>): T {
  if (!patch) return {...base}
  const result: Record<string, any> = {...base}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(base[key])) {
      result[key] = mergeDefined(base[key], value)
    } else {
      result[key] = value
    }
  }
  return result as T
}

/** Normalize a capability spelling (canonical name, legacy code or alias). */
export function normalizeCapability(value: CapabilityInput): CapabilityId {
  const raw = String(value ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-")
  if (!raw) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_UNKNOWN, {
      capability: value,
      available: CAPABILITIES,
    })
  }
  if ((CAPABILITIES as readonly string[]).includes(raw)) return raw as CapabilityId
  const alias = CAPABILITY_ALIASES[raw]
  if (alias) return alias
  const padded = /^[0-9]$/.test(raw) ? raw.padStart(3, "0") : raw
  const legacy = CAPABILITY_BY_CODE[padded as CapabilityCode]
  if (legacy) return legacy
  throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_UNKNOWN, {
    capability: value,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): CapabilityCode {
  return CAPABILITY_CODES[normalizeCapability(capability)]
}

export function capabilityDefinition(capability: CapabilityInput) {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!
}

/**
 * Resolve a capability list to canonical names in declaration order.
 * `foundation` is always included; missing dependencies are a configuration
 * error, never silently inferred.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [...DEFAULT_INTEGRATIONS_CONFIG.capabilities]
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!selected.has(dependency)) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          missing: dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

export function validateCapabilityComposition(config: Pick<IntegrationsModuleConfig, "capabilities">): void {
  const active = new Set(config.capabilities)
  for (const capability of config.capabilities) {
    if (!CAPABILITIES.includes(capability)) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_UNKNOWN, {capability})
    }
    for (const dependency of DEPENDENCIES[capability]) {
      if (!active.has(dependency)) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          missing: dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
}

function validateConfigValues(config: IntegrationsModuleConfig): void {
  const issues: Array<{field: string; message: string}> = []
  const positive = (value: number, field: string, integer = false) => {
    if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
      issues.push({field, message: integer ? "Doit être un entier positif." : "Doit être un nombre positif."})
    }
  }
  const nonNegative = (value: number, field: string) => {
    if (!Number.isFinite(value) || value < 0) issues.push({field, message: "Doit être un nombre positif ou nul."})
  }
  if (!Array.isArray(config.environments) || !config.environments.length
    || config.environments.some(env => typeof env !== "string" || !env.trim())) {
    issues.push({field: "environments", message: "Doit contenir au moins un environnement nommé."})
  }
  if (!config.environments.includes(config.defaultEnvironment)) {
    issues.push({field: "defaultEnvironment", message: "Doit figurer dans environments."})
  }
  positive(config.retries.maxAttempts, "retries.maxAttempts", true)
  if (config.retries.maxAttempts > 20) issues.push({field: "retries.maxAttempts", message: "Doit être inférieur ou égal à 20."})
  nonNegative(config.retries.backoffMs, "retries.backoffMs")
  positive(config.retries.maxBackoffMs, "retries.maxBackoffMs")
  if (config.retries.maxBackoffMs < config.retries.backoffMs) {
    issues.push({field: "retries.maxBackoffMs", message: "Doit être supérieur ou égal à retries.backoffMs."})
  }
  positive(config.retries.multiplier, "retries.multiplier")
  if (!Number.isFinite(config.retries.jitter) || config.retries.jitter < 0 || config.retries.jitter > 1) {
    issues.push({field: "retries.jitter", message: "Doit être compris entre 0 et 1."})
  }
  positive(config.circuitBreaker.failureThreshold, "circuitBreaker.failureThreshold", true)
  positive(config.circuitBreaker.successThreshold, "circuitBreaker.successThreshold", true)
  positive(config.circuitBreaker.openMs, "circuitBreaker.openMs")
  positive(config.circuitBreaker.halfOpenMaxCalls, "circuitBreaker.halfOpenMaxCalls", true)
  positive(config.rateLimit.defaultLimit, "rateLimit.defaultLimit", true)
  positive(config.rateLimit.defaultWindowSeconds, "rateLimit.defaultWindowSeconds")
  nonNegative(config.rateLimit.defaultBackoffMs, "rateLimit.defaultBackoffMs")
  positive(config.rateLimit.maxBackoffMs, "rateLimit.maxBackoffMs")
  positive(config.rateLimit.maxQueue, "rateLimit.maxQueue", true)
  positive(config.sync.batchSize, "sync.batchSize", true)
  if (config.sync.batchSize > 10_000) issues.push({field: "sync.batchSize", message: "Doit être inférieur ou égal à 10000."})
  positive(config.sync.maxPages, "sync.maxPages", true)
  positive(config.sync.lockTtlSeconds, "sync.lockTtlSeconds", true)
  positive(config.sync.pageTimeoutMs, "sync.pageTimeoutMs", true)
  if (!["aes-256-gcm"].includes(config.encryption.algorithm)) {
    issues.push({field: "encryption.algorithm", message: "Valeur attendue: aes-256-gcm."})
  }
  positive(config.encryption.keyVersion, "encryption.keyVersion", true)
  if (!config.secrets.encryptionKeyEnv) issues.push({field: "secrets.encryptionKeyEnv", message: "Nom de variable requis."})
  if (!["postgres", "mysql", "sqlite"].includes(config.persistence.dialect)) {
    issues.push({field: "persistence.dialect", message: "Valeur attendue: postgres, mysql ou sqlite."})
  }
  if (!["row", "schema", "database"].includes(config.persistence.strategy)) {
    issues.push({field: "persistence.strategy", message: "Valeur attendue: row, schema ou database."})
  }
  if (!config.persistence.directory || !config.persistence.tablePrefix) {
    issues.push({field: "persistence", message: "directory et tablePrefix sont requis."})
  }
  for (const key of ["maxConnections", "maxSyncJobs", "maxCredentials"] as const) {
    positive(config.quotas[key], `quotas.${key}`, true)
  }
  for (const key of ["maxConnectionsPerTenant", "maxSyncJobsPerTenant", "maxCredentialsPerTenant"] as const) {
    const value = config.quotas[key]
    if (value !== null && (!Number.isInteger(value) || value <= 0)) {
      issues.push({field: `quotas.${key}`, message: "Doit être un entier positif ou null."})
    }
  }
  if (!["debug", "info", "warn", "error", "silent"].includes(config.observability.logLevel)) {
    issues.push({field: "observability.logLevel", message: "Niveau de log invalide."})
  }
  if (issues.length) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_INVALID, {
      issues,
      hint: "Corrigez les champs signalés dans raiton-integrations.config.json.",
    })
  }
}

export function resolveIntegrationsConfig(input: IntegrationsModuleConfigInput = {}): IntegrationsModuleConfig {
  const rawCapabilities = input.capabilities ?? DEFAULT_INTEGRATIONS_CONFIG.capabilities
  const capabilities = resolveCapabilities(rawCapabilities as CapabilityInput[] | string)
  const config = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG as any, input as any) as IntegrationsModuleConfig
  config.configVersion = input.configVersion ?? CONFIG_VERSION
  config.capabilities = capabilities
  config.multiTenant = input.multiTenant ?? false
  config.environments = [...new Set((input.environments ?? DEFAULT_INTEGRATIONS_CONFIG.environments).map(String))]
  config.defaultEnvironment = input.defaultEnvironment ?? DEFAULT_INTEGRATIONS_CONFIG.defaultEnvironment
  config.secrets = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.secrets, input.secrets)
  config.encryption = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.encryption, input.encryption)
  if (input.secrets?.encryptionKeyEnv && !input.encryption?.keyEnv) {
    config.encryption.keyEnv = input.secrets.encryptionKeyEnv
  }
  if (input.encryption?.keyEnv && !input.secrets?.encryptionKeyEnv) {
    config.secrets.encryptionKeyEnv = input.encryption.keyEnv
  }
  config.persistence = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.persistence, input.persistence)
  if (config.persistence.orm === undefined) config.persistence.orm = null
  config.quotas = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.quotas, input.quotas)
  config.retries = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.retries, input.retries)
  config.circuitBreaker = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.circuitBreaker, input.circuitBreaker)
  config.rateLimit = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.rateLimit, input.rateLimit)
  config.sync = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.sync, input.sync)
  config.observability = mergeDefined(DEFAULT_INTEGRATIONS_CONFIG.observability, input.observability)
  validateCapabilityComposition(config)
  validateConfigValues(config)
  return config
}

export function validateIntegrationsSecrets(
  config: Pick<IntegrationsModuleConfig, "secrets" | "encryption">,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const names = [...new Set([config.secrets.encryptionKeyEnv, config.encryption.keyEnv].filter(Boolean))]
  const missing: Array<{name: string; description: string}> = []
  for (const name of names) {
    if (!env[name]) {
      missing.push({name, description: "Clé de chiffrement des tokens et secrets de connecteurs."})
    }
  }
  if (missing.length) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

export function configPath(workdir: string): string | null {
  for (const stem of MODULE_CONFIG_STEMS) {
    const target = path.join(workdir, stem)
    if (fs.existsSync(target)) return target
  }
  return null
}

export async function loadModuleConfig(workdir: string): Promise<IntegrationsModuleConfigInput | null> {
  const file = configPath(workdir)
  if (!file) return null
  if (file.endsWith(".json")) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8")) as IntegrationsModuleConfigInput
    } catch (error: any) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_INVALID, {
        file: path.basename(file),
        message: error?.message ?? String(error),
        hint: `Corrigez le JSON de ${path.basename(file)}.`,
      })
    }
  }
  const module = await import(pathToFileURL(file).href)
  const value = module?.default ?? module
  return value && typeof value === "object" ? value as IntegrationsModuleConfigInput : null
}

export function writeModuleConfig(workdir: string, config: IntegrationsModuleConfigInput, force = false): string {
  const existing = configPath(workdir)
  if (existing && !force) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_EXISTS, {
      file: path.relative(workdir, existing),
      hint: "Utilisez --force ou --yes pour remplacer la configuration existante.",
    })
  }
  const target = path.join(workdir, CONFIG_FILE)
  fs.writeFileSync(target, JSON.stringify(config, null, 2) + "\n", "utf-8")
  return target
}

export const loadIntegrationsConfig = loadModuleConfig
export const writeIntegrationsConfig = writeModuleConfig
