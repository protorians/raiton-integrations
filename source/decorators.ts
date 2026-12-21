import "reflect-metadata"
import type {CapabilityId} from "./types.ts"

const CONNECTED = Symbol.for("@raiton/integrations:connected")
const SCOPES = Symbol.for("@raiton/integrations:requires-scopes")
const CAPABILITY = Symbol.for("@raiton/integrations:requires-capability")

export interface ConnectedOptions {
  connectorId?: string
  required?: boolean
  scopes?: string[]
}

export interface ConnectedMetadata extends ConnectedOptions {
  property: string
}

/** Declare a property or method that depends on a connected integration. Metadata only. */
export function Connected(options: ConnectedOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = connectedFields(target.constructor)
    fields[propertyKey] = {required: true, ...options, property: propertyKey}
    Reflect.defineMetadata(CONNECTED, fields, target.constructor)
  }
}

export function connectedFields(target: Function): Record<string, ConnectedMetadata> {
  return {...(Reflect.getMetadata(CONNECTED, target) ?? {})}
}

export interface RequiresScopeMetadata {
  scopes: string[]
  property?: string
}

/** Declare required integration scopes on a property, method or class. */
export function RequiresScope(...scopes: Array<string | string[]>): PropertyDecorator & ClassDecorator {
  const flattened = scopes.flat().filter(scope => typeof scope === "string" && scope.length)
  return ((target: object, propertyKey?: string | symbol) => {
    if (propertyKey === undefined) {
      const existing = (Reflect.getMetadata(SCOPES, target) ?? {scopes: []}) as RequiresScopeMetadata
      Reflect.defineMetadata(SCOPES, {scopes: [...new Set([...existing.scopes, ...flattened])]}, target)
      return
    }
    if (typeof propertyKey !== "string") return
    const existing = (Reflect.getMetadata(SCOPES, target.constructor) ?? {scopes: []}) as RequiresScopeMetadata
    Reflect.defineMetadata(SCOPES, {
      scopes: [...new Set([...existing.scopes, ...flattened])],
      property: propertyKey,
    }, target.constructor)
  }) as PropertyDecorator & ClassDecorator
}

export function requiredScopes(target: Function): string[] {
  const metadata = Reflect.getMetadata(SCOPES, target) as RequiresScopeMetadata | undefined
  return metadata ? [...metadata.scopes] : []
}

export interface RequiresCapabilityMetadata {
  capability: CapabilityId
  property?: string
}

/** Declare that a surface requires an integrations capability. Metadata only. */
export function RequiresCapability(capability: CapabilityId): PropertyDecorator & ClassDecorator {
  return ((target: object, propertyKey?: string | symbol) => {
    const metadata: RequiresCapabilityMetadata = {capability}
    if (propertyKey !== undefined && typeof propertyKey === "string") metadata.property = propertyKey
    Reflect.defineMetadata(CAPABILITY, metadata, propertyKey === undefined ? target : target.constructor)
  }) as PropertyDecorator & ClassDecorator
}

export function requiredCapability(target: Function): CapabilityId | undefined {
  return (Reflect.getMetadata(CAPABILITY, target) as RequiresCapabilityMetadata | undefined)?.capability
}
