import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"

const packageRoot = path.join(import.meta.dir, "..")
const packageJson = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf-8"))

describe("@raiton/integrations public surface", () => {
  it("exposes the package barrel and core classes", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/integrations")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.1")
    expect(pkg.IntegrationsKernel).toBeDefined()
    expect(pkg.IntegrationsRuntime).toBeDefined()
    expect(pkg.createIntegrationsKernel).toBeDefined()
    expect(pkg.MemoryIntegrationsAdapter).toBeDefined()
    expect(pkg.validateIntegrationsAdapter).toBeDefined()
    expect(pkg.IntegrationsError).toBeDefined()
    expect(pkg.IntegrationsPlugin).toBeDefined()
    expect(pkg.integrationsHealth).toBeDefined()
    expect(pkg.ConnectorsService).toBeDefined()
    expect(pkg.CredentialsService).toBeDefined()
    expect(pkg.OAuthService).toBeDefined()
    expect(pkg.RateLimitService).toBeDefined()
    expect(pkg.RetryService).toBeDefined()
    expect(pkg.ClientsService).toBeDefined()
    expect(pkg.SyncService).toBeDefined()
    expect(pkg.StatusService).toBeDefined()
    expect(pkg.AuditService).toBeDefined()
    expect(pkg.INTEGRATIONS_ERRORS.CONFIG_INVALID.code).toBe("INTEGRATIONS_CONFIG_INVALID")
    expect(pkg.INTEGRATIONS_ERRORS.SYNC_LOCKED.code).toBe("INTEGRATIONS_SYNC_LOCKED")
    expect(pkg.INTEGRATIONS_ERRORS.QUOTA_EXCEEDED.code).toBe("INTEGRATIONS_QUOTA_EXCEEDED")
    expect(pkg.INTEGRATIONS_ERRORS.CAPABILITY_DISABLED.code).toBe("INTEGRATIONS_CAPABILITY_DISABLED")
  })

  it("declares package metadata, bin, exports, raiton bridge and optional peers", () => {
    expect(packageJson.name).toBe("@raiton/integrations")
    expect(packageJson.version).toBe("0.1.0-beta.1")
    expect(packageJson.main).toBe("./source/index.ts")
    expect(packageJson.types).toBe("./source/index.ts")
    expect(packageJson.bin["raiton-integrations"]).toBe("source/bin/index.ts")
    expect(packageJson.raiton).toEqual({
      cli: "./main.console.ts",
      artifacts: "./source/artifacts.ts",
    })
    expect(packageJson.dependencies.commander).toBe("^14.0.2")
    expect(packageJson.devDependencies["@types/bun"]).toBeDefined()
    expect(packageJson.devDependencies.raiton).toBeDefined()
    expect(packageJson.devDependencies.typescript).toBeDefined()
    for (const peer of [
      "@raiton/vault",
      "@raiton/compliance",
      "@raiton/auth",
      "@raiton/notify",
      "@raiton/webhooks",
      "@raiton/studio",
      "@raiton/agents",
      "@raiton/ai",
      "@raiton/workflow",
    ]) {
      expect(packageJson.peerDependencies[peer]).toBeDefined()
      expect(packageJson.peerDependenciesMeta[peer]?.optional).toBe(true)
    }
    for (const required of ["source", "main.console.ts", "README.md", "README.fr.md", "docs", "CHANGELOG.md", "llms.txt", "AGENTS.md"]) {
      expect(packageJson.files).toContain(required)
    }
  })

  it("resolves every declared export path to an existing source file", () => {
    for (const [key, target] of Object.entries(packageJson.exports as Record<string, string>)) {
      if (key.includes("*")) continue
      expect(fs.existsSync(path.join(packageRoot, target))).toBe(true)
    }
    expect(fs.existsSync(path.join(packageRoot, "main.console.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "source/bin/index.ts"))).toBe(true)
  })

  it("does not declare local, workspace or git dependencies", () => {
    const raw = JSON.stringify(packageJson)
    expect(raw).not.toContain("workspace:")
    expect(raw).not.toContain("file:")
    expect(raw).not.toContain("link:")
    expect(raw).not.toContain("portal:")
  })

  it("exposes the artifact bridge and is mountable by the Raiton classifier", () => {
    expect(artifacts.IntegrationsPlugin).toBeDefined()
    expect(typeof artifacts.integrationsHealth).toBe("function")
    expect(artifacts.IntegrationsController).toBeDefined()
    expect(artifacts.IntegrationsMcpServer).toBeDefined()
    expect(artifacts.IntegrationsGraphQLResolver).toBeDefined()
    expect(artifacts.IntegrationsRuntime).toBeDefined()
    expect(artifacts.INTEGRATIONS_EVENTS.SyncCompleted).toBeDefined()
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "IntegrationsPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "IntegrationsMcpServer")?.kind).toBe("mcp")
    expect(resolved.find(artifact => artifact.name === "IntegrationsController")?.kind).toBeTruthy()
  })

  it("exports canonical persistence entities and events", () => {
    expect(pkg.CANONICAL_ENTITIES.map(entity => entity.name)).toEqual([
      "Integration", "Connection", "Credential", "SyncJob", "SyncCursor",
      "RateLimit", "WebhookSubscription", "Mapping", "Audit",
    ])
    expect(Object.keys(pkg.INTEGRATIONS_EVENTS).length).toBeGreaterThanOrEqual(17)
    expect(pkg.INTEGRATIONS_EVENTS.InstallationCompleted.name).toBe("integrations.installation.completed")
    expect(pkg.INTEGRATIONS_EVENTS.CircuitOpened.name).toBe("integrations.circuit.opened")
    expect(pkg.INTEGRATIONS_AGENT_TOOLS.map(tool => tool.name)).toEqual([
      "integrations.connect", "integrations.sync", "integrations.status",
    ])
    expect(pkg.INTEGRATIONS_STUDIO_RESOURCES.length).toBeGreaterThan(0)
  })
})
