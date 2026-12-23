import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {IntegrationsCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      process.stdout.write(JSON.stringify({
        code: result.code,
        ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data}),
      }) + "\n")
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(JSON.stringify(result.data, null, 2) + "\n")
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(JSON.stringify({code: result.code, message: result.message}) + "\n")
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class IntegrationsDomainCommand extends RaitonCommand {
  protected readonly service: IntegrationsCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new IntegrationsCliService(workdir)
  }

  protected get integrationsParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "integrations")
    if (existing) return existing
    return this.cli
      .command("integrations")
      .description("Intégrations tierces : connecteurs, OAuth, credentials, rate-limit, retries, clients et sync (@raiton/integrations)")
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export class InitCommand extends IntegrationsDomainCommand {
  readonly name = "init"
  readonly description = "Configure @raiton/integrations dans une application Raiton"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("init")
      .description(this.description)
      .option("--yes", "Mode non interactif")
      .option("--capabilities <liste>", "Capacités séparées par des virgules (foundation, connectors, oauth, credentials, rate-limit, retries, clients, sync)")
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--directory <directory>", "Répertoire de persistance")
      .option("--environments <liste>", "Environnements séparés par des virgules")
      .option("--connectors <fichier|json>", "Connecteurs JSON à déclarer")
      .option("--multi-tenant", "Active le mode multi-tenant")
      .option("--with-persistence", "Génère le plan de persistance")
      .option("--dry-run", "Aucune écriture")
      .option("--force", "Remplace la configuration existante")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.init(this.options(command)), this.options(command)))
  }
}

export class ConnectCommand extends IntegrationsDomainCommand {
  readonly name = "connect"
  readonly description = "Connecte un service via OAuth ou clé API"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("connect")
      .description(this.description)
      .option("--action <action>", "authorize, revoke, apiKey")
      .option("--connector-id <id>", "Identifiant du connecteur")
      .option("--connector <id>", "Alias de --connector-id")
      .option("--connection-id <id>", "Connexion existante")
      .option("--connection <id>", "Alias de --connection-id")
      .option("--redirect-uri <uri>", "URI de redirection OAuth")
      .option("--scopes <liste>", "Scopes séparés par des virgules")
      .option("--api-key <clé>", "Clé API (jamais journalisée)")
      .option("--state <état>", "État OAuth optionnel")
      .option("--revoke", "Révoque la connexion")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--organization-id <organisation>", "Organisation")
      .option("--correlation-id <id>", "Corrélation")
      .option("--yes", "Confirme une opération destructive")
      .option("--dry-run", "Aucune écriture")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.connect(this.options(command)), this.options(command)))
  }
}

export class SyncCommand extends IntegrationsDomainCommand {
  readonly name = "sync"
  readonly description = "Lance, reprend ou rejoue une synchronisation"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("sync")
      .description(this.description)
      .option("--action <action>", "start, resume, replay, status")
      .option("--connector-id <id>", "Connecteur")
      .option("--connector <id>", "Alias de --connector-id")
      .option("--connection-id <id>", "Connexion")
      .option("--connection <id>", "Alias de --connection-id")
      .option("--job-id <id>", "Synchronisation existante")
      .option("--job <id>", "Alias de --job-id")
      .option("--mode <mode>", "full ou incremental", "incremental")
      .option("--operation <nom>", "Opération cliente")
      .option("--batch-size <taille>", "Taille de page")
      .option("--max-pages <nombre>", "Nombre maximal de pages")
      .option("--params <json>", "Paramètres JSON additionnels")
      .option("--cursor <curseur>", "Curseur de départ")
      .option("--idempotency-key <clé>", "Clé d'idempotence")
      .option("--replay", "Rejoue la synchronisation")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--organization-id <organisation>", "Organisation")
      .option("--correlation-id <id>", "Corrélation")
      .option("--yes", "Confirme une opération destructive")
      .option("--dry-run", "Aucune écriture")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.sync(this.options(command)), this.options(command)))
  }
}

export class DoctorCommand extends IntegrationsDomainCommand {
  readonly name = "doctor"
  readonly description = "Diagnostique les connexions, tokens, quotas et migrations"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("doctor")
      .description(this.description)
      .option("--json", "Sortie JSON")
      .option("--ci", "Sortie CI")
      .action((command: Command) => this.done(this.service.doctor(this.options(command)), this.options(command)))
  }
}

export class CapabilitiesCommand extends IntegrationsDomainCommand {
  readonly name = "capabilities"
  readonly description = "Liste les capacités d'intégration et leur activation"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("capabilities")
      .description(this.description)
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.capabilities(this.options(command)), this.options(command)))
  }
}

export class GenerateCommand extends IntegrationsDomainCommand {
  readonly name = "generate"
  readonly description = "Génère le schéma SQL, les modèles et le squelette d'adaptateur"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("generate")
      .description(this.description)
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--out <dir>", "Répertoire de sortie")
      .option("--prefix <prefix>", "Préfixe des tables")
      .option("--entity <nom>", "Entité(s) à générer")
      .option("--artifact <nom>", "Artefact(s) à générer")
      .option("--patch", "Met à jour les fichiers générés en préservant la zone d'extension")
      .option("--force", "Remplace les fichiers existants")
      .option("--dry-run", "Aucune écriture")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.generate(this.options(command)), this.options(command)))
  }
}

const DOMAIN_COMMANDS = [
  InitCommand,
  ConnectCommand,
  SyncCommand,
  DoctorCommand,
  CapabilitiesCommand,
  GenerateCommand,
]

export default class IntegrationsCommand extends IntegrationsDomainCommand {
  readonly name = "integrations"
  readonly description = "Intégrations tierces (@raiton/integrations)"
  readonly version = "0.1.0-beta.2"

  register(): void {
    const integrations = this.integrationsParent
    for (const CommandClass of DOMAIN_COMMANDS) {
      const command = new CommandClass(integrations, this.workdir, this.appdir)
      command.register()
    }
  }
}

export {IntegrationsCommand}
