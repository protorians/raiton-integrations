import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import {
  CANONICAL_ENTITIES,
  DEFAULT_ARTIFACTS,
  GENERATOR_VERSION,
  MODEL_VERSION,
  entityForCapabilities,
  type CanonicalEntity,
  type CanonicalField,
  type EntityArtifact,
  type FieldType,
  type GeneratedFilePlan,
  type GenerationOptions,
  type GenerationPlan,
} from "./model.ts"
import {MANIFEST_FILE, resolveCapabilities} from "../config.ts"
import {INTEGRATIONS_ERRORS, IntegrationsError} from "../errors.ts"

export {MANIFEST_FILE}

const GENERATED_MARKER = "@raiton-integrations-generated"
const GENERATED_START = "/* @raiton-integrations-generated:start */"
const GENERATED_END = "/* @raiton-integrations-generated:end */"
const EXTENSION_START = "// @raiton-integrations-extension:start"
const EXTENSION_END = "// @raiton-integrations-extension:end"

export interface PersistenceManifest {
  schemaVersion: number
  generatorVersion: string
  orm: GenerationOptions["orm"]
  dialect: GenerationOptions["dialect"]
  tablePrefix: string
  tenantStrategy: string
  capabilities: string[]
  entities: Array<{
    name: string
    table: string
    artifacts: EntityArtifact[]
    files: Array<{path: string; hash: string}>
  }>
  generatedAt: string
}

export interface ManifestReadResult {
  manifest: PersistenceManifest | null
  error?: string
}

function sha256(value: string): string {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`
}

function snake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase()
}

function tableName(entity: CanonicalEntity, prefix: string): string {
  return `${prefix}${entity.table.replace(/^integrations_/, "")}`
}

function sqlType(field: CanonicalField, dialect: GenerationOptions["dialect"]): string {
  const map: Record<FieldType, Record<GenerationOptions["dialect"], string>> = {
    uuid: {postgres: "uuid", mysql: "char(36)", sqlite: "text"},
    string: {postgres: "varchar(255)", mysql: "varchar(255)", sqlite: "text"},
    text: {postgres: "text", mysql: "text", sqlite: "text"},
    number: {postgres: "numeric", mysql: "decimal", sqlite: "numeric"},
    boolean: {postgres: "boolean", mysql: "boolean", sqlite: "integer"},
    timestamp: {postgres: "timestamptz", mysql: "datetime(3)", sqlite: "text"},
    json: {postgres: "jsonb", mysql: "json", sqlite: "text"},
    enum: {postgres: "varchar(64)", mysql: "varchar(64)", sqlite: "text"},
  }
  return map[field.type][dialect]
}

function tsType(field: CanonicalField): string {
  switch (field.type) {
    case "number": return "number"
    case "boolean": return "boolean"
    case "json": return "unknown"
    default: return "string"
  }
}

export function entitySql(
  entity: CanonicalEntity,
  options: {dialect: GenerationOptions["dialect"]; tablePrefix?: string},
): string {
  const prefix = options.tablePrefix ?? "integrations_"
  const columns = entity.fields.map(field => {
    const sql = sqlType(field, options.dialect)
    const parts = [
      `  ${snake(field.name)} ${sql}`,
      field.name === "id" ? "PRIMARY KEY" : "",
      field.nullable ? "" : "NOT NULL",
      field.unique && field.name !== "id" ? "UNIQUE" : "",
    ].filter(Boolean)
    return parts.join(" ")
  })
  if (entity.constraints.length) {
    for (const constraint of entity.constraints) {
      const match = /^uq\(([^)]+)\)$/.exec(constraint)
      if (match) columns.push(`  UNIQUE (${match[1].split(",").map(part => snake(part.trim())).join(", ")})`)
    }
  }
  return `CREATE TABLE IF NOT EXISTS ${tableName(entity, prefix)} (\n${columns.join(",\n")}\n);`
}

export function generateSql(
  dialect: GenerationOptions["dialect"],
  options: {tablePrefix?: string; capabilities?: string[]; entities?: string[]} = {},
): string {
  const capabilities = resolveCapabilities(options.capabilities ?? ["foundation"])
  let entities = entityForCapabilities(capabilities)
  if (options.entities?.length) {
    const wanted = new Set(options.entities)
    entities = entities.filter(entity => wanted.has(entity.name))
  }
  const header = [
    "-- @raiton-integrations-generated",
    `-- dialect: ${dialect}`,
    `-- schema-version: ${MODEL_VERSION}`,
    `-- generator-version: ${GENERATOR_VERSION}`,
  ].join("\n")
  return `${header}\n\n${entities.map(entity => entitySql(entity, {dialect, tablePrefix: options.tablePrefix})).join("\n\n")}\n`
}

function header(entity: string, artifact: EntityArtifact, options: GenerationOptions): string {
  return [
    "/**",
    ` * ${GENERATED_MARKER}`,
    ` * artifact: ${artifact}`,
    ` * entity: ${entity}`,
    ` * orm: ${options.orm}`,
    ` * dialect: ${options.dialect}`,
    ` * schema-version: ${MODEL_VERSION}`,
    ` * generator-version: ${GENERATOR_VERSION}`,
    " */",
  ].join("\n")
}

function wrap(content: string): string {
  return `${content}\n${GENERATED_START}\n${EXTENSION_START}\n// Zone d'extension conservée lors des régénérations.\n${EXTENSION_END}\n${GENERATED_END}\n`
}

function modelBody(entity: CanonicalEntity): string {
  const fields = entity.fields.map(field =>
    `  ${snake(field.name).replace(/_([a-z])/g, (_, char) => char.toUpperCase())}${field.nullable ? "?" : ""}: ${tsType(field)}`,
  ).join("\n")
  return `export interface ${entity.name}Record {\n${fields}\n}`
}

function repositoryBody(entity: CanonicalEntity): string {
  const type = `${entity.name}Record`
  return [
    `import type {${type}} from "../model.ts"`,
    "",
    `export interface ${entity.name}Repository {`,
    `  findById(id: string): Promise<${type} | null>`,
    `  findOne(where: Partial<${type}>): Promise<${type} | null>`,
    `  findMany(where?: Partial<${type}>): Promise<${type}[]>`,
    `  count(where?: Partial<${type}>): Promise<number>`,
    `  create(data: Omit<${type}, "id" | "createdAt" | "updatedAt">): Promise<${type}>`,
    `  update(id: string, patch: Partial<${type}>): Promise<${type} | null>`,
    `  delete(id: string): Promise<boolean>`,
    `}`,
  ].join("\n")
}

function ormSkeleton(options: GenerationOptions, entities: CanonicalEntity[]): string {
  const capabilities = JSON.stringify(resolveCapabilities(options.capabilities ?? ["foundation"]))
  const names = entities.map(entity => entity.name)
  const lines = [
    header("all", "adapter", options),
    "/**",
    " * Generated adapter skeleton. Bind each repository to your ORM client.",
    ` * ORM: ${options.orm} — dialect: ${options.dialect} — strategy: ${options.tenantStrategy ?? "row"}`,
    ` * Entities: ${names.join(", ")}`,
    " */",
  ]
  if (options.orm === "prisma") {
    lines.push(
      "// Prisma: wrap prisma.$transaction and map each delegate (prisma.integration, prisma.connection, ...).",
      "export function createIntegrationsAdapter(prisma: any) {",
      "  if (!prisma || typeof prisma.$transaction !== \"function\") {",
      "    throw new Error(\"Un client Prisma transactionnel est requis pour @raiton/integrations.\")",
      "  }",
    )
  } else if (options.orm === "drizzle") {
    lines.push(
      "// Drizzle: wrap db.transaction and map each table repository to drizzle query builders.",
      "export function createIntegrationsAdapter(db: any) {",
      "  if (!db || typeof db.transaction !== \"function\") {",
      "    throw new Error(\"Un client Drizzle transactionnel est requis pour @raiton/integrations.\")",
      "  }",
    )
  } else if (options.orm === "typeorm") {
    lines.push(
      "// TypeORM: wrap dataSource.transaction and map each entity repository.",
      "export function createIntegrationsAdapter(dataSource: any) {",
      "  if (!dataSource || typeof dataSource.transaction !== \"function\") {",
      "    throw new Error(\"Un DataSource TypeORM transactionnel est requis pour @raiton/integrations.\")",
      "  }",
    )
  } else if (options.orm === "kysely") {
    lines.push(
      "// Kysely: wrap db.transaction().execute and map each table repository.",
      "export function createIntegrationsAdapter(db: any) {",
      "  if (!db || typeof db.transaction !== \"function\") {",
      "    throw new Error(\"Un client Kysely transactionnel est requis pour @raiton/integrations.\")",
      "  }",
    )
  } else if (options.orm === "sequelize") {
    lines.push(
      "// Sequelize: wrap sequelize.transaction and map each model repository.",
      "export function createIntegrationsAdapter(db: any) {",
      "  if (!db || typeof db.transaction !== \"function\") {",
      "    throw new Error(\"Un client Sequelize transactionnel est requis pour @raiton/integrations.\")",
      "  }",
    )
  } else {
    lines.push(
      "// Generic: bind db.query/db.execute and implement Repository<T> for each collection.",
      "export function createIntegrationsAdapter(db: any) {",
      "  if (!db || typeof db.transaction !== \"function\") {",
      "    throw new Error(\"Un client transactionnel est requis pour l'adaptateur @raiton/integrations.\")",
      "  }",
    )
  }
  lines.push(
    "  return {",
    "    name: \"generated\",",
    `    version: ${JSON.stringify(GENERATOR_VERSION)},`,
    `    capabilities: ${capabilities},`,
    "    transaction: (fn: any) => db.transaction(fn),",
    "  } as any",
    "}",
  )
  return wrap(lines.join("\n"))
}

function filePath(entity: CanonicalEntity, artifact: EntityArtifact, options: GenerationOptions): string {
  const directory = options.directory ?? path.join("source", "integrations", "persistence")
  const base = path.join(directory, options.orm)
  switch (artifact) {
    case "schema": return path.join(base, "schema", `${snake(entity.name)}.ts`)
    case "model": return path.join(base, "model", `${snake(entity.name)}.ts`)
    case "repository": return path.join(base, "repositories", `${snake(entity.name)}.repository.ts`)
    case "migration": return path.join(base, "migrations", `${snake(entity.name)}.sql`)
    case "adapter": return path.join(base, "adapter.ts")
  }
}

function contentFor(entity: CanonicalEntity, artifact: EntityArtifact, options: GenerationOptions, entities: CanonicalEntity[]): string {
  const head = header(entity.name, artifact, options)
  switch (artifact) {
    case "schema": return wrap(`${head}\nexport const table = "${tableName(entity, options.tablePrefix ?? "integrations_")}"\nexport type Columns = typeof columns\nexport const columns = ${JSON.stringify(Object.fromEntries(entity.fields.map(field => [snake(field.name), {type: field.type, nullable: field.nullable === true, unique: field.unique === true, reference: field.reference}])), null, 2)}`)
    case "model": return wrap(`${head}\n${modelBody(entity)}`)
    case "repository": return wrap(`${head}\n${repositoryBody(entity)}`)
    case "migration": return `-- ${GENERATED_MARKER}\n-- entity: ${entity.name} / capability: ${entity.capability} / dialect: ${options.dialect}\n${entitySql(entity, {dialect: options.dialect, tablePrefix: options.tablePrefix})}\n`
    case "adapter": return ormSkeleton(options, entities)
  }
}

export function generationCatalog(capabilities?: string[], entityName?: string): Array<{
  capability: string
  entities: Array<{name: string; table: string; artifacts: EntityArtifact[]; dependencies: string[]}>
}> {
  const resolved = resolveCapabilities(capabilities ?? [...CANONICAL_ENTITIES.map(item => item.capability).filter((value, index, all) => all.indexOf(value) === index)])
  let entities = entityForCapabilities(resolved)
  if (entityName) entities = entities.filter(entity => entity.name === entityName)
  const groups = new Map<string, Array<{name: string; table: string; artifacts: EntityArtifact[]; dependencies: string[]}>>()
  for (const entity of entities) {
    const list = groups.get(entity.capability) ?? []
    list.push({name: entity.name, table: entity.table, artifacts: [...DEFAULT_ARTIFACTS], dependencies: [...entity.dependencies]})
    groups.set(entity.capability, list)
  }
  return [...groups.entries()].map(([capability, list]) => ({capability, entities: list}))
}

export function buildPlan(options: GenerationOptions): GenerationPlan {
  const defaultCapabilities = ["foundation", "connectors", "oauth", "credentials", "rate-limit", "retries", "clients", "sync"]
  const capabilities = resolveCapabilities(options.capabilities ?? defaultCapabilities)
  let entities = entityForCapabilities(capabilities)
  if (options.entities?.length) {
    const wanted = new Set(options.entities)
    entities = entities.filter(entity => wanted.has(entity.name))
  }
  const artifacts = options.artifacts?.length ? options.artifacts : DEFAULT_ARTIFACTS
  const tablePrefix = options.tablePrefix ?? "integrations_"
  const directory = options.directory ?? path.join("source", "integrations", "persistence")
  const effectiveOptions: GenerationOptions = {...options, tablePrefix, directory}
  const files: GeneratedFilePlan[] = []
  const generatedAt = new Date().toISOString()
  void generatedAt
  const add = (relativePath: string, artifact: EntityArtifact, capability: CanonicalEntity["capability"], entity: string, content: string) => {
    files.push({
      path: relativePath,
      artifact,
      capability,
      entity,
      content,
      hash: sha256(content),
      status: "create",
    })
  }
  const baseDir = path.join(directory, options.orm)
  if (artifacts.includes("schema") && entities.length) {
    const sql = generateSql(options.dialect, {tablePrefix, capabilities})
    add(path.join(baseDir, "schema.sql"), "schema", "foundation", "all", `-- ${GENERATED_MARKER}\n${sql}`)
  }
  if (artifacts.includes("model") && entities.length) {
    const body = [
      header("all", "model", effectiveOptions),
      ...entities.map(entity => modelBody(entity)),
    ].join("\n\n")
    add(path.join(baseDir, "model.ts"), "model", "foundation", "all", wrap(body))
  }
  if (artifacts.includes("adapter") && entities.length) {
    add(path.join(baseDir, "adapter.ts"), "adapter", "foundation", "all", ormSkeleton(effectiveOptions, entities))
  }
  for (const entity of entities) {
    if (artifacts.includes("schema")) {
      add(filePath(entity, "schema", effectiveOptions), "schema", entity.capability, entity.name, contentFor(entity, "schema", effectiveOptions, entities))
    }
    if (artifacts.includes("model")) {
      add(filePath(entity, "model", effectiveOptions), "model", entity.capability, entity.name, contentFor(entity, "model", effectiveOptions, entities))
    }
    if (artifacts.includes("repository")) {
      add(filePath(entity, "repository", effectiveOptions), "repository", entity.capability, entity.name, contentFor(entity, "repository", effectiveOptions, entities))
    }
    if (artifacts.includes("migration")) {
      add(filePath(entity, "migration", effectiveOptions), "migration", entity.capability, entity.name, contentFor(entity, "migration", effectiveOptions, entities))
    }
  }
  return {
    orm: options.orm,
    dialect: options.dialect,
    tablePrefix,
    directory,
    capabilities,
    entities: entities.map(entity => entity.name),
    files,
  }
}

function mergeExtension(existing: string, next: string): string {
  const start = existing.indexOf(EXTENSION_START)
  const end = existing.indexOf(EXTENSION_END)
  if (start < 0 || end < 0 || end < start) return next
  const zone = existing.slice(start, end + EXTENSION_END.length)
  const nextStart = next.indexOf(EXTENSION_START)
  const nextEnd = next.indexOf(EXTENSION_END)
  if (nextStart < 0 || nextEnd < 0) return next
  return `${next.slice(0, nextStart)}${zone}${next.slice(nextEnd + EXTENSION_END.length)}`
}

export function applyPlan(
  options: GenerationOptions,
  plan: GenerationPlan,
  dryRun = false,
): {applied: Array<{path: string; artifact: EntityArtifact}>; conflicts: Array<{path: string; reason: string}>} {
  const applied: Array<{path: string; artifact: EntityArtifact}> = []
  const conflicts: Array<{path: string; reason: string}> = []
  const manifestEntities = new Map<string, PersistenceManifest["entities"][number]>()
  for (const file of plan.files) {
    const absolute = path.join(options.workdir, file.path)
    let content = file.content
    if (fs.existsSync(absolute)) {
      const existing = fs.readFileSync(absolute, "utf-8")
      if (existing === content) {
        file.status = "update"
      } else if (!existing.includes(GENERATED_MARKER) && !options.force) {
        conflicts.push({path: file.path, reason: "Fichier non marqué comme généré."})
        file.status = "conflict"
        continue
      } else if (options.force) {
        file.status = "update"
      } else if (options.mode === "create") {
        conflicts.push({path: file.path, reason: "Le fichier existe déjà."})
        file.status = "conflict"
        continue
      } else {
        content = mergeExtension(existing, content)
        file.status = "update"
      }
    } else {
      file.status = "create"
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(absolute), {recursive: true})
      fs.writeFileSync(absolute, content, "utf-8")
    }
    applied.push({path: file.path, artifact: file.artifact})
    if (file.entity === "all") continue
    const table = tableName(
      CANONICAL_ENTITIES.find(entity => entity.name === file.entity)!,
      plan.tablePrefix,
    )
    const entry = manifestEntities.get(file.entity) ?? {
      name: file.entity,
      table,
      artifacts: [],
      files: [],
    }
    if (!entry.artifacts.includes(file.artifact)) entry.artifacts.push(file.artifact)
    entry.files.push({path: file.path, hash: file.hash})
    manifestEntities.set(file.entity, entry)
  }
  if (!dryRun) {
    const manifest: PersistenceManifest = {
      schemaVersion: MODEL_VERSION,
      generatorVersion: GENERATOR_VERSION,
      orm: plan.orm,
      dialect: plan.dialect,
      tablePrefix: plan.tablePrefix,
      tenantStrategy: options.tenantStrategy ?? "row",
      capabilities: plan.capabilities,
      entities: [...manifestEntities.values()],
      generatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(options.workdir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n", "utf-8")
  }
  return {applied, conflicts}
}

export function readManifest(workdir: string): ManifestReadResult {
  const file = path.join(workdir, MANIFEST_FILE)
  if (!fs.existsSync(file)) return {manifest: null}
  try {
    return {manifest: JSON.parse(fs.readFileSync(file, "utf-8")) as PersistenceManifest}
  } catch (error: any) {
    return {manifest: null, error: error?.message ?? String(error)}
  }
}

export function checkAgainstManifest(workdir: string, orm: string): void {
  const {manifest, error} = readManifest(workdir)
  if (error) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_INVALID, {manifest: MANIFEST_FILE, message: error})
  }
  if (manifest && manifest.orm !== orm) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_INVALID, {
      field: "persistence.orm",
      configured: orm,
      manifest: manifest.orm,
      hint: "Alignez la configuration et le manifeste de persistance.",
    })
  }
}

export interface PersistencePlanOptions {
  workdir?: string
  orm?: GenerationOptions["orm"]
  dialect?: GenerationOptions["dialect"]
  directory?: string
  prefix?: string
  tablePrefix?: string
  capabilities?: string[]
  entities?: string[]
  artifacts?: EntityArtifact[]
  mode?: GenerationOptions["mode"]
  tenantStrategy?: GenerationOptions["tenantStrategy"]
}

/** Convenience plan helper used by the CLI and init flow. */
export function planPersistence(options: PersistencePlanOptions = {}): GenerationPlan {
  const workdir = options.workdir ?? process.cwd()
  const directory = options.directory ?? path.join("source", "database")
  return buildPlan({
    workdir,
    orm: options.orm ?? "generic",
    dialect: options.dialect ?? "postgres",
    capabilities: options.capabilities,
    entities: options.entities,
    artifacts: options.artifacts,
    tablePrefix: options.tablePrefix ?? options.prefix ?? "integrations_",
    directory,
    mode: options.mode ?? "patch",
    tenantStrategy: options.tenantStrategy ?? "row",
  })
}

/** Convenience write helper: applies a plan and returns the written file paths. */
export function writePersistence(plan: GenerationPlan, workdir: string, dryRun = false): string[] {
  const applied = applyPlan({
    workdir,
    orm: plan.orm,
    dialect: plan.dialect,
    capabilities: plan.capabilities,
    entities: plan.entities,
    tablePrefix: plan.tablePrefix,
    directory: plan.directory,
    mode: "patch",
    tenantStrategy: "row",
  }, plan, dryRun)
  if (applied.conflicts.length) {
    throw new IntegrationsError(INTEGRATIONS_ERRORS.CONFIG_INVALID, {
      conflicts: applied.conflicts,
      hint: "Utilisez --force ou déplacez les fichiers non générés.",
    })
  }
  return applied.applied.map(file => file.path)
}
