export interface PublishedIntegrationsEvent {
  name: string
  version: number
  occurredAt: string
  payload: Record<string, unknown>
  metadata: {
    actorId?: string | null
    tenantId?: string | null
    organizationId?: string | null
    correlationId?: string | null
  }
}

export type EventListener = (event: PublishedIntegrationsEvent) => void | Promise<void>
