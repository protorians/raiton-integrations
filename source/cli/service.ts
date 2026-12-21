import fs from "node:fs"
import path from "node:path"
import {MemoryIntegrationsAdapter} from "../adapters/memory.ts"
import {
  CONFIG_FILE,
  MANIFEST_FILE,
  configPath,
  loadModuleConfig,
  resolveCapabilities,
  resolveIntegrationsConfig,
  writeModuleConfig,
} from "../config.ts"
import {
  CAPABILITY_DEFINITIONS,
  type ConnectorDefinitionInput,
  type IntegrationsModuleConfigInput,
} from "../types.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError, isIntegrationsError} from "../errors.ts"
import {createIntegrationsKernel, IntegrationsKernel, IntegrationsRuntime} from "../kernel.ts"
import {buildPlan, applyPlan, checkAgainstManifest} from "../persistence/generator.ts"

export interface CliResult {
  code: number
  data?: unknown
  message?: string
}

const EXIT = {success: 0, refused: 1, diagnostic: 2}

function result(code: number, data?: unknown, message?: string): CliResult {
  return {code, data, message}
}

function boolean(value: unknown): boolean {
  return value === true || value === "true" || value === "1"
}

function list(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value !== "string" || !value.trim()) return undefined
  return value.split(",").map(item => item.trim()).filter(Boolean)
}

function parseJsonOption(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value === "object") return value as Record<string, unknown>
  try {
    const parsed = JSON.parse(String(value))
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function errorResult(error: unknown): CliResult {
  if (isIntegrationsError(error)) {
    const diagnostic = error.code === INTEGRATIONS_ERRORS.CONFIG_INVALID.code
      || error.code === INTEGRATIONS_ERRORS.SECRET_MISSING.code
      || error.code === INTEGRATIONS_ERRORS.ADAPTER_MISSING.code
      || error.code === INTEGRATIONS_ERRORS.ADAPTER_INCOMPLETE.code
      || error.code === INTEGRATIONS_ERRORS.CAPABILITY_UNKNOWN.code
      || error.code === INTEGRATIONS_ERRORS.CAPABILITY_DEPENDENCY.code
      || error.code === INTEGRATIONS_ERRORS.CONTRACT_INCOMPATIBLE.code
    return result(diagnostic ? EXIT.diagnostic : EXIT.refused, {error: true, ...error.toJSON()}, error.message)
  }
  const anyError = error as any
  return result(EXIT.diagnostic, {
    error: true,
    code: "INTEGRATIONS_INTERNAL_ERROR",
    message: anyError?.message ?? String(error),
  }, anyError?.message)
}

export class IntegrationsCliService {
  private kernelInstance: IntegrationsKernel | null = null

  constructor(private readonly workdir: string = process.cwd()) {}

  useKernel(kernel: IntegrationsKernel): this {
    this.kernelInstance = kernel
    IntegrationsRuntime.use(kernel)
    return this
  }

  reset(): void {
    this.kernelInstance = null
    IntegrationsRuntime.reset()
  }

  private async input(): Promise<IntegrationsModuleConfigInput> {
    return (await loadModuleConfig(this.workdir)) ?? {}
  }

  private async kernel(options: {fresh?: boolean} = {}): Promise<IntegrationsKernel> {
    if (!options.fresh && this.kernelInstance) return this.kernelInstance
    const config = resolveIntegrationsConfig(await this.input())
    const kernel = createIntegrationsKernel(config, {
      adapter: new MemoryIntegrationsAdapter(),
      validateSecrets: false,
    })
    if (config.capabilities.includes("connectors")) {
      const declared = ((await this.input()).connectors ?? []) as ConnectorDefinitionInput[]
      for (const connector of declared) {
        try {
          await kernel.connectors.declare(connector, {actorId: "cli"})
        } catch (error) {
          if (!isIntegrationsError(error) || error.code !== INTEGRATIONS_ERRORS.CONNECTOR_CONFLICT.code) throw error
        }
      }
    }
    this.kernelInstance = kernel
    IntegrationsRuntime.use(kernel)
    return kernel
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const existingFile = configPath(this.workdir)
      if (existingFile && !boolean(options.force) && !boolean(options.yes)) {
        return result(EXIT.refused, {
          error: true,
          code: INTEGRATIONS_ERRORS.CONFIG_EXISTS.code,
          file: path.relative(this.workdir, existingFile),
          hint: "Utilisez --force ou --yes pour remplacer la configuration existante.",
        }, "Une configuration existe déjà. Relancez avec --force pour la remplacer.")
      }
      const current = existingFile ? await this.input() : {}
      const capabilities = resolveCapabilities(
        options.capabilities ? list(options.capabilities)
          : current.capabilities ? current.capabilities : undefined,
      )
      const orm = options.orm ?? current.persistence?.orm ?? undefined
      const dialect = options.dialect ?? current.persistence?.dialect ?? "postgres"
      const directory = options.directory ?? current.persistence?.directory ?? "source/database"
      const projectInput: IntegrationsModuleConfigInput = {
        ...current,
        configVersion: 1,
        capabilities,
        multiTenant: options.multiTenant !== undefined ? boolean(options.multiTenant) : current.multiTenant ?? false,
        ...(options.environments ? {environments: list(options.environments)} : {}),
        persistence: {
          ...(current.persistence ?? {}),
          ...(orm ? {orm: orm as any} : {}),
          dialect: dialect as any,
          directory,
          tablePrefix: current.persistence?.tablePrefix ?? "integrations_",
          strategy: "row",
          manifest: MANIFEST_FILE,
        },
      }
      if (options.connectors) {
        const raw = fs.existsSync(path.resolve(this.workdir, String(options.connectors)))
          ? fs.readFileSync(path.resolve(this.workdir, String(options.connectors)), "utf-8")
          : String(options.connectors)
        const parsed = JSON.parse(raw)
        projectInput.connectors = Array.isArray(parsed) ? parsed : [parsed]
      }
      const resolved = resolveIntegrationsConfig(projectInput)
      const files: string[] = []
      const dryRun = boolean(options.dryRun)
      if (!dryRun) {
        writeModuleConfig(this.workdir, projectInput, true)
        files.push(CONFIG_FILE)
        const consoleFile = path.join(this.workdir, "main.console.ts")
        if (!fs.existsSync(consoleFile)) {
          fs.writeFileSync(consoleFile, [
            "import {defineCli} from \"raiton/core\"",
            "import IntegrationsCommand from \"@raiton/integrations/commands/definitions\"",
            "",
            "export default defineCli({",
            "  packages: [],",
            "  commands: [IntegrationsCommand],",
            "})",
            "",
          ].join("\n"), "utf-8")
          files.push("main.console.ts")
        }
      }
      if (boolean(options.withPersistence) || orm) {
        const plan = buildPlan({
          workdir: this.workdir,
          orm: (orm ?? "generic") as any,
          dialect: dialect as any,
          capabilities: resolved.capabilities,
          directory: path.join(directory, "integrations", "persistence"),
          tablePrefix: resolved.persistence.tablePrefix,
          mode: "patch",
          force: boolean(options.force),
        })
        const applied = applyPlan({
          workdir: this.workdir,
          orm: (orm ?? "generic") as any,
          dialect: dialect as any,
          capabilities: resolved.capabilities,
          directory: path.join(directory, "integrations", "persistence"),
          tablePrefix: resolved.persistence.tablePrefix,
          mode: "patch",
          force: boolean(options.force),
        }, plan, dryRun)
        if (applied.conflicts.length) {
          return result(EXIT.refused, {conflicts: applied.conflicts}, "Conflits de génération détectés.")
        }
        files.push(...applied.applied.map(file => file.path), MANIFEST_FILE)
      }
      this.reset()
      return result(EXIT.success, {
        config: CONFIG_FILE,
        capabilities: resolved.capabilities,
        adapter: "memory",
        orm: orm ?? null,
        dialect,
        files,
        dryRun,
      }, `Initialisation terminée. Capacités actives: ${resolved.capabilities.join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async connect(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? (boolean(options.revoke) || options.connection ? "revoke" : "authorize"))
      const dryRun = boolean(options.dryRun)
      const ctx = {
        actorId: options.actorId ?? "cli",
        tenantId: options.tenantId ?? options.tenant ?? null,
        organizationId: options.organizationId ?? null,
        correlationId: options.correlationId ?? null,
      }
      if (action === "revoke" && !boolean(options.yes)) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.DESTRUCTIVE_CONFIRMATION_REQUIRED, {
          operation: "revoke",
          hint: "Ajoutez --yes pour confirmer la révocation de la connexion.",
        })
      }
      const kernel = await this.kernel()
      const connectorId = options.connectorId ?? options.connector
      const connectionId = options.connectionId ?? options.connection
      if (dryRun) {
        if (action === "revoke") {
          if (!connectionId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "connectionId"})
          await kernel.connectors.requireConnection(String(connectionId), ctx)
          return result(EXIT.success, {dryRun: true, action, connectionId, connectorId: connectorId ?? null}, "Révocation simulée.")
        }
        if (!connectorId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "connectorId"})
        await kernel.connectors.requireConnector(String(connectorId), ctx)
        return result(EXIT.success, {
          dryRun: true,
          action,
          connectorId,
          redirectUri: options.redirectUri ?? "http://localhost/callback",
          scopes: list(options.scopes) ?? null,
          connections: (await kernel.adapter.connections.findMany()).length,
        }, "Connexion simulée, aucune écriture.")
      }
      if (action === "revoke") {
        if (!connectionId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "connectionId"})
        const connection = await kernel.oauth.revoke(String(connectionId), ctx)
        return result(EXIT.success, {action, connection}, `Connexion ${connection.id} révoquée.`)
      }
      if (!connectorId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "connectorId"})
      if (options.apiKey) {
        const connected = await kernel.oauth.connectApiKey({
          connectorId: String(connectorId),
          apiKey: String(options.apiKey),
          scopes: list(options.scopes),
          organizationId: ctx.organizationId,
        }, ctx)
        return result(EXIT.success, {action: "apiKey", ...connected}, `Connexion ${connected.connection.id} active.`)
      }
      const authorized = await kernel.oauth.authorize({
        connectorId: String(connectorId),
        redirectUri: String(options.redirectUri ?? "http://localhost/callback"),
        scopes: list(options.scopes),
        state: options.state,
        nonce: options.nonce,
        organizationId: ctx.organizationId,
      }, ctx)
      return result(EXIT.success, {action: "authorize", ...authorized}, `Autorisation OAuth prête pour ${connectorId}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async sync(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const dryRun = boolean(options.dryRun)
      const jobId = options.jobId ?? options.job
      const action = String(options.action ?? (boolean(options.replay) ? "replay" : jobId ? "resume" : "start"))
      const ctx = {
        actorId: options.actorId ?? "cli",
        tenantId: options.tenantId ?? options.tenant ?? null,
        organizationId: options.organizationId ?? null,
        correlationId: options.correlationId ?? null,
      }
      const kernel = await this.kernel()
      if (action === "status") {
        if (!jobId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "jobId"})
        const status = await kernel.sync.status(String(jobId), ctx)
        return result(EXIT.success, {action, ...status}, `Synchronisation ${jobId}: ${status.job.status}.`)
      }
      if (action === "resume" || action === "replay") {
        if (!jobId) throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {field: "jobId"})
        if (dryRun) {
          const jobs = await kernel.sync.list({}, ctx)
          const job = jobs.find(item => item.id === String(jobId))
          if (!job) throw new IntegrationsError(INTEGRATIONS_ERRORS.SYNC_NOT_FOUND, {jobId})
          return result(EXIT.success, {dryRun: true, action, jobId, status: job.status, cursor: job.cursor}, "Reprise simulée, aucune écriture.")
        }
        const resumed = action === "replay"
          ? await kernel.sync.replay(String(jobId), ctx)
          : await kernel.sync.resume(String(jobId), ctx)
        return result(EXIT.success, {action, ...resumed}, `Synchronisation ${resumed.job.id}: ${resumed.job.status}.`)
      }
      const connectorId = options.connectorId ?? options.connector
      const connectionId = options.connectionId ?? options.connection
      if (!connectorId || !connectionId) {
        throw new IntegrationsError(INTEGRATIONS_ERRORS.VALIDATION_FAILED, {
          field: !connectorId ? "connectorId" : "connectionId",
          hint: "Indiquez --connector-id et --connection-id.",
        })
      }
      if (dryRun) {
        await kernel.connectors.requireConnector(String(connectorId), ctx)
        await kernel.connectors.requireConnection(String(connectionId), ctx)
        return result(EXIT.success, {
          dryRun: true,
          action: "start",
          connectorId,
          connectionId,
          mode: options.mode ?? "incremental",
          operation: options.operation ?? null,
        }, "Synchronisation simulée, aucune écriture.")
      }
      const started = await kernel.sync.start({
        connectorId: String(connectorId),
        connectionId: String(connectionId),
        mode: (options.mode ?? "incremental") as any,
        operation: options.operation,
        batchSize: options.batchSize !== undefined ? Number(options.batchSize) : undefined,
        maxPages: options.maxPages !== undefined ? Number(options.maxPages) : undefined,
        idempotencyKey: options.idempotencyKey,
        params: parseJsonOption(options.params),
        cursor: options.cursor,
        organizationId: ctx.organizationId,
      }, ctx)
      return result(EXIT.success, {action: "start", ...started}, `Synchronisation ${started.job.id}: ${started.job.status}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async doctor(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel({fresh: true})
      const health = await kernel.health()
      const failed = health.checks.filter(check => check.status === "fail")
      const code = failed.length === 0 ? EXIT.success : EXIT.diagnostic
      return result(code, health, failed.length === 0
        ? `Diagnostic @raiton/integrations: ${health.status}.`
        : `Diagnostic en échec: ${failed.map(check => check.name).join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async capabilities(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const input = await this.input()
      const config = resolveIntegrationsConfig(input)
      const enabled = new Set(config.capabilities)
      const data = CAPABILITY_DEFINITIONS.map(definition => ({
        id: definition.id,
        code: definition.code,
        label: definition.label,
        summary: definition.summary,
        requires: [...definition.requires],
        aliases: [...definition.aliases],
        routes: [...definition.routes],
        commands: [...definition.commands],
        mcpTools: [...definition.mcpTools],
        events: [...definition.events],
        implemented: true,
        enabled: enabled.has(definition.id),
      }))
      return result(EXIT.success, data)
    } catch (error) {
      return errorResult(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = resolveIntegrationsConfig(await this.input())
      const orm = (options.orm ?? config.persistence.orm ?? "generic") as any
      const dialect = (options.dialect ?? config.persistence.dialect ?? "postgres") as any
      checkAgainstManifest(this.workdir, orm)
      const directory = options.out ?? options.directory ?? config.persistence.directory
      const prefix = options.prefix ?? config.persistence.tablePrefix
      const planOptions = {
        workdir: this.workdir,
        orm,
        dialect,
        capabilities: config.capabilities,
        entities: options.entity ? list(options.entity) : undefined,
        artifacts: options.artifact ? list(options.artifact) as any : undefined,
        tablePrefix: prefix,
        directory,
        mode: (options.patch ? "patch" : "patch") as "create" | "patch",
        force: boolean(options.force),
      }
      const plan = buildPlan(planOptions)
      const applied = applyPlan(planOptions, plan, boolean(options.dryRun))
      if (applied.conflicts.length) {
        return result(EXIT.refused, {
          conflicts: applied.conflicts,
          applied: applied.applied,
          dryRun: boolean(options.dryRun),
        }, "Conflits de génération détectés.")
      }
      return result(EXIT.success, {
        orm,
        dialect,
        entities: plan.entities,
        capabilities: plan.capabilities,
        files: applied.applied.map(file => file.path),
        manifest: MANIFEST_FILE,
        dryRun: boolean(options.dryRun),
      }, `${applied.applied.length} fichier(s) ${boolean(options.dryRun) ? "planifié(s)" : "généré(s)"}.`)
    } catch (error) {
      return errorResult(error)
    }
  }
}
