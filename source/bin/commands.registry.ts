import IntegrationsCommand from "../commands/definitions.ts"

/**
 * Fallback registry used by the standalone `raiton-integrations` binary in
 * packaged builds where the command directory cannot be scanned.
 */
export const IntegrationsCommandsRegistry = [IntegrationsCommand]
export default IntegrationsCommandsRegistry
