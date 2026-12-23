import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {Application, PluginScope, RaitonConfig} from "raiton/core"
import {
  CAPABILITIES,
  CAPABILITY_DEFINITIONS,
  CONFIG_FILE,
  DEFAULT_INTEGRATIONS_CONFIG,
  INTEGRATIONS_ERRORS,
  IntegrationsError,
  IntegrationsPlugin,
  MemoryIntegrationsAdapter,
  capabilityCode,
  createIntegrationsKernel,
  integrationsHealth,
  normalizeCapability,
  resolveCapabilities,
  resolveIntegrationsConfig,
  validateIntegrationsAdapter,
  validateIntegrationsSecrets,
} from "../source/index.ts"
import {setIntegrationsAdapter, IntegrationsRuntime} from "../source/kernel.ts"
import {ALL_CAPABILITIES, clean, createClock, ctx, setupKernel} from "./helpers.ts"

afterEach(() => {
  clean()
  setIntegrationsAdapter(null)
  RaitonConfig.reset()
})

describe("configuration and capabilities", () => {
  it("resolves safe defaults and preserves all implemented capabilities", () => {
    const config = resolveIntegrationsConfig({})
    expect(config.capabilities).toEqual([...CAPABILITIES])
    expect(config.multiTenant).toBe(false)
    expect(config.environments).toContain("production")
    expect(config.defaultEnvironment).toBe("production")
    expect(config.retries.maxAttempts).toBe(3)
    expect(config.circuitBreaker.failureThreshold).toBe(5)
    expect(config.sync.batchSize).toBe(100)
    expect(config.secrets.encryptionKeyEnv).toBe("INTEGRATIONS_ENCRYPTION_KEY")
    expect(config.encryption.algorithm).toBe("aes-256-gcm")
    expect(config.persistence.tablePrefix).toBe("integrations_")
    expect(config.quotas.maxConnections).toBeGreaterThan(0)
    expect(DEFAULT_INTEGRATIONS_CONFIG.configVersion).toBe(1)
    expect(CAPABILITIES.length).toBe(8)
  })

  it("normalizes aliases, codes and 3-digit capability codes", () => {
    expect(normalizeCapability("001")).toBe("foundation")
    expect(normalizeCapability("002")).toBe("connectors")
    expect(normalizeCapability("003")).toBe("oauth")
    expect(normalizeCapability("004")).toBe("credentials")
    expect(normalizeCapability("005")).toBe("rate-limit")
    expect(normalizeCapability("006")).toBe("retries")
    expect(normalizeCapability("007")).toBe("clients")
    expect(normalizeCapability("008")).toBe("sync")
    expect(normalizeCapability("oauth2")).toBe("oauth")
    expect(normalizeCapability("synchronisation")).toBe("sync")
    expect(capabilityCode("oauth2")).toBe("003")
    expect(resolveCapabilities(["005", "oauth2", "connectors"])).toEqual(["foundation", "connectors", "oauth", "rate-limit"])
    expect(resolveCapabilities("002,003,004,005,006,007,008")).toEqual([...CAPABILITIES])
  })

  it("fails closed on missing dependencies and unknown capabilities", () => {
    expect(() => resolveCapabilities(["oauth"])).toThrow(/INTEGRATIONS_CAPABILITY_DEPENDENCY|dépendance/i)
    try {
      resolveCapabilities(["oauth"])
    } catch (error) {
      expect(error).toBeInstanceOf(IntegrationsError)
      expect((error as IntegrationsError).code).toBe(INTEGRATIONS_ERRORS.CAPABILITY_DEPENDENCY.code)
    }
    for (const capability of ["credentials", "rate-limit", "retries", "clients", "sync"] as const) {
      // Each capability requires at least one prerequisite that is not implicitly enabled.
      expect(() => resolveCapabilities([capability])).toThrow()
    }
    expect(() => resolveCapabilities(["nope"])).toThrow()
    try {
      resolveIntegrationsConfig({capabilities: ["nope"]})
    } catch (error) {
      expect((error as IntegrationsError).code).toBe(INTEGRATIONS_ERRORS.CAPABILITY_UNKNOWN.code)
    }
  })

  it("rejects out-of-bounds and invalid configuration values", () => {
    expect(() => resolveIntegrationsConfig({retries: {maxAttempts: 0}})).toThrow()
    expect(() => resolveIntegrationsConfig({retries: {maxAttempts: 25}})).toThrow()
    expect(() => resolveIntegrationsConfig({circuitBreaker: {failureThreshold: 0}})).toThrow()
    expect(() => resolveIntegrationsConfig({sync: {batchSize: 0}})).toThrow()
    expect(() => resolveIntegrationsConfig({persistence: {dialect: "oracle" as any}})).toThrow()
    expect(() => resolveIntegrationsConfig({environments: []})).toThrow()
    expect(() => resolveIntegrationsConfig({defaultEnvironment: "unknown"})).toThrow()
    expect(() => resolveIntegrationsConfig({quotas: {maxConnections: 0}})).toThrow()
  })

  it("validates secrets fail-closed", () => {
    const config = resolveIntegrationsConfig({})
    expect(() => validateIntegrationsSecrets(config, {})).toThrow()
    try {
      validateIntegrationsSecrets(config, {})
    } catch (error) {
      expect((error as IntegrationsError).code).toBe(INTEGRATIONS_ERRORS.SECRET_MISSING.code)
    }
    expect(() => validateIntegrationsSecrets(config, {INTEGRATIONS_ENCRYPTION_KEY: "secret"})).not.toThrow()
    expect(() => createIntegrationsKernel({capabilities: ["connectors"]}, {
      adapter: new MemoryIntegrationsAdapter(),
      validateSecrets: true,
      encryptionKey: undefined,
    })).not.toThrow()
  })

  it("declares routes, commands, MCP tools and events per capability", () => {
    for (const definition of CAPABILITY_DEFINITIONS) {
      expect(definition.routes.length).toBeGreaterThan(0)
      expect(definition.commands.length).toBeGreaterThan(0)
      expect(Array.isArray(definition.mcpTools)).toBe(true)
      expect(definition.events.length).toBeGreaterThan(0)
    }
    expect(CAPABILITY_DEFINITIONS.find(item => item.id === "oauth")?.mcpTools).toEqual(["integrations.connect"])
    expect(CAPABILITY_DEFINITIONS.find(item => item.id === "sync")?.requires).toEqual(["foundation", "connectors", "clients"])
  })
})

describe("adapter and kernel", () => {
  it("validates adapters fail-closed and names every missing operation", () => {
    expect(() => validateIntegrationsAdapter(null)).toThrow(/INTEGRATIONS_ADAPTER_MISSING|adaptateur/i)
    try {
      validateIntegrationsAdapter({})
    } catch (error) {
      expect((error as IntegrationsError).code).toBe(INTEGRATIONS_ERRORS.ADAPTER_INCOMPLETE.code)
      expect((error as IntegrationsError).details?.missing as string[]).toContain("integrations.findById")
      expect((error as IntegrationsError).details?.missing as string[]).toContain("credentials.update")
    }
    const adapter = new MemoryIntegrationsAdapter()
    ;(adapter as any).capabilities = ["foundation", "connectors"]
    expect(() => setupKernel({config: {capabilities: [...ALL_CAPABILITIES]}, adapter})).toThrow(/ADAPTER_INCOMPLETE|incomplet/i)
  })

  it("rolls back a memory transaction snapshot on failure", async () => {
    const adapter = new MemoryIntegrationsAdapter()
    await adapter.audits.create({
      actorId: null,
      resourceType: "x",
      resourceId: "1",
      action: "test",
      decision: "allowed",
      at: new Date().toISOString(),
    })
    await expect(adapter.transaction(async tx => {
      await tx.audits.create({
        actorId: null,
        resourceType: "x",
        resourceId: "2",
        action: "test",
        decision: "allowed",
        at: new Date().toISOString(),
      })
      throw new Error("boom")
    })).rejects.toThrow("boom")
    expect(await adapter.audits.count()).toBe(1)
  })

  it("builds a healthy diagnostic report with remediations", async () => {
    const {kernel} = setupKernel()
    const health = await kernel.health()
    expect(health.status).toBe("healthy")
    expect(health.adapter).toBe("memory")
    expect(health.adapterVersion).toBe("0.1.0-beta.2")
    expect(health.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(health.checks.some(check => check.name === "adapter")).toBe(true)
    expect(health.checks.some(check => check.name === "secret:INTEGRATIONS_ENCRYPTION_KEY")).toBe(true)
    expect(health.checks.every(check => check.status !== "fail")).toBe(true)
    expect(health.pendingMigrations).toEqual([])
  })

  it("returns an actionable unhealthy diagnostic without a kernel", async () => {
    IntegrationsRuntime.reset()
    const health = await integrationsHealth(null)
    expect(health.status).toBe("unhealthy")
    expect(health.checks[0].remediation).toContain("IntegrationsPlugin")
  })

  it("creates credentials with deterministic clock and kernel context helpers", async () => {
    const clock = createClock()
    const {kernel} = setupKernel({clock})
    expect(kernel.iso()).toBe("2026-01-01T00:00:00.000Z")
    clock.advance(5000)
    expect(kernel.iso()).toBe("2026-01-01T00:00:05.000Z")
    expect(kernel.tenantOf(ctx())).toBeNull()
  })

  it("records audit entries and publishes sanitized events", async () => {
    const {kernel, adapter} = setupKernel()
    const events: string[] = []
    kernel.events.on(event => {
      events.push(event.name)
    })
    const audit = await kernel.recordAudit("connection", "c1", "connection.test", "allowed", ctx(), {
      accessToken: "raw-secret-token",
      code: "raw-oauth-code",
      safe: "visible",
    })
    expect(audit.metadata).toEqual({accessToken: "[redacted]", code: "[redacted]", safe: "visible"})
    expect(events).toContain("integrations.audit.recorded")
    expect((await adapter.audits.count())).toBe(1)
    const listed = await kernel.audit.list({resourceType: "connection"}, ctx())
    expect(listed.length).toBe(1)
    expect(JSON.stringify(kernel.events.published())).not.toContain("raw-secret-token")
  })
})

describe("plugin", () => {
  it("configures the runtime, publishes lifecycle events and reports health", async () => {
    const adapter = new MemoryIntegrationsAdapter()
    ;(RaitonConfig.current as any).set("integrations", {
      enabled: true,
      module: {
        capabilities: [...ALL_CAPABILITIES],
        retries: {maxAttempts: 1, backoffMs: 0},
      },
    })
    setIntegrationsAdapter(adapter)
    const scope = new PluginScope()
    await new IntegrationsPlugin().setup(scope)
    const kernel = IntegrationsRuntime.current!
    expect(kernel).toBeTruthy()
    expect(kernel.adapter.name).toBe("memory")
    const health = await integrationsHealth(kernel)
    expect(health.status).toBe("healthy")
    const names = kernel.events.published().map(event => event.name)
    expect(names).toContain("integrations.installation.completed")
    await scope.hooks.run("onStart" as any, {})
    const after = kernel.events.published().map(event => event.name)
    expect(after.length).toBeGreaterThanOrEqual(names.length)
  })

  it("refuses missing secrets when the module is enabled (fail-closed)", async () => {
    const previous = process.env.INTEGRATIONS_ENCRYPTION_KEY
    delete process.env.INTEGRATIONS_ENCRYPTION_KEY
    try {
      ;(RaitonConfig.current as any).set("integrations", {
        enabled: true,
        module: {capabilities: ["connectors"]},
      })
      await expect(new IntegrationsPlugin().setup(new PluginScope())).rejects.toMatchObject({
        code: "INTEGRATIONS_SECRET_MISSING",
      })
    } finally {
      process.env.INTEGRATIONS_ENCRYPTION_KEY = previous
    }
  })

  it("uses config file configuration when no nested project config exists", async () => {
    const fs = await import("node:fs")
    const os = await import("node:os")
    const path = await import("node:path")
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-integrations-plugin-"))
    const previous = process.cwd()
    try {
      fs.writeFileSync(path.join(dir, CONFIG_FILE), JSON.stringify({capabilities: ["foundation", "connectors"]}))
      process.chdir(dir)
      await new IntegrationsPlugin().setup(new PluginScope())
      expect(IntegrationsRuntime.current?.config.capabilities).toEqual(["foundation", "connectors"])
    } finally {
      process.chdir(previous)
      fs.rmSync(dir, {recursive: true, force: true})
    }
  })
})
