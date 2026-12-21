import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig, type PluginScope} from "raiton/core"
import {
  loadModuleConfig,
  resolveIntegrationsConfig,
  validateCapabilityComposition,
  validateIntegrationsSecrets,
} from "./config.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "./errors.ts"
import {
  getIntegrationsAdapter,
  getIntegrationsKernel,
  IntegrationsKernel,
  IntegrationsRuntime,
  setIntegrationsAdapter,
} from "./kernel.ts"
import type {
  IntegrationsAdapter,
  IntegrationsHealthReport,
  IntegrationsModuleConfig,
  IntegrationsModuleConfigInput,
} from "./types.ts"

let lastKernel: IntegrationsKernel | null = getIntegrationsKernel()

async function generatedAdapter(
  config: IntegrationsModuleConfig,
  project: Record<string, any>,
): Promise<IntegrationsAdapter | undefined> {
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "integrations", "persistence", String(orm), "adapter.ts"),
    path.join(config.persistence.directory, "integrations", "persistence", String(orm), "adapter.ts"),
    path.join(config.persistence.directory, String(orm), "adapter.ts"),
    path.join(config.persistence.directory, "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*IntegrationsAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && Array.isArray(module.default.capabilities)) return module.default as IntegrationsAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        const adapter = module[factoryName](db)
        if (adapter && Array.isArray(adapter.capabilities)) return adapter as IntegrationsAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez l'adaptateur ORM et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

async function moduleConfig(project: Record<string, any>): Promise<IntegrationsModuleConfigInput> {
  const integrations = project.integrations ?? {}
  const nested = integrations.module ?? project.integrationsModule ?? {}
  const adapter = integrations.adapter
  if (adapter && typeof adapter === "object" && typeof adapter.transaction === "function") {
    setIntegrationsAdapter(adapter as IntegrationsAdapter)
  }
  let fileConfig: IntegrationsModuleConfigInput | null = null
  try {
    fileConfig = await loadModuleConfig(process.cwd())
  } catch {
    fileConfig = null
  }
  return {...(fileConfig ?? {}), ...nested} as IntegrationsModuleConfigInput
}

/**
 * Idempotent module plugin. It configures the integrations runtime, exposes
 * the health report and publishes lifecycle events. It creates no second
 * router, no second scheduler and no second event bus.
 */
@Plugin({name: "raiton-integrations"})
export class IntegrationsPlugin {
  async setup(scope: PluginScope): Promise<void> {
    const project = RaitonConfig.toObject() as Record<string, any>
    const input = await moduleConfig(project)
    const config = resolveIntegrationsConfig(input)
    validateCapabilityComposition(config)
    const enabled = Boolean(project.integrations?.enabled)
    if (enabled) validateIntegrationsSecrets(config)

    const configuredAdapter = await generatedAdapter(config, project)
    if (!configuredAdapter && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new IntegrationsError(INTEGRATIONS_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via integrations.adapter / setIntegrationsAdapter().",
      })
    }
    const adapter = configuredAdapter ?? getIntegrationsAdapter()
    const kernel = new IntegrationsKernel(config, adapter, {
      hooks: project.integrations?.hooks ?? {},
      transport: project.integrations?.transport,
    })
    try {
      kernel.events.setHost((definition, payload, metadata) => EventBus.current.publish(definition, payload, metadata) as any)
    } catch {
      // The host event bus may not be configured outside a full Raiton app.
    }
    lastKernel = kernel
    IntegrationsRuntime.use(kernel)

    if (typeof (scope as any).use === "function") {
      ;(scope as any).use(async ({context, next}: any) => {
        context.state.integrationsModule = {
          name: "@raiton/integrations",
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
        }
        return next()
      })
    }
    await kernel.publish(kernel.eventsModule.IntegrationsInstallationCompleted, {
      eventId: kernel.newId(),
      capabilities: config.capabilities,
      adapter: kernel.adapter.name,
    }, {})
    scope.addHook("onStart", async () => {
      await kernel.publish(kernel.eventsModule.IntegrationsStarted, {
        eventId: kernel.newId(),
        capabilities: config.capabilities,
        adapter: kernel.adapter.name,
      }, {})
    })
  }
}

export async function integrationsHealth(
  kernel: IntegrationsKernel | null = IntegrationsRuntime.current ?? lastKernel,
): Promise<IntegrationsHealthReport> {
  if (!kernel) {
    return {
      status: "unhealthy",
      adapter: "none",
      adapterVersion: "none",
      capabilities: [],
      pendingMigrations: [],
      checks: [{
        name: "kernel",
        status: "fail",
        message: "Kernel non configuré",
        remediation: "Montez IntegrationsPlugin ou appelez IntegrationsRuntime.configure().",
      }],
    }
  }
  return kernel.health()
}

export {setIntegrationsAdapter}
