import type {IntegrationsKernel} from "../kernel.ts"
import type {Audit, IntegrationsContext} from "../types.ts"

export class AuditService {
  constructor(private readonly kernel: IntegrationsKernel) {}

  async record(
    resourceType: string,
    resourceId: string,
    action: string,
    decision: string,
    ctx: IntegrationsContext = {},
    metadata?: Record<string, unknown>,
  ): Promise<Audit> {
    return this.kernel.recordAudit(resourceType, resourceId, action, decision, ctx, metadata)
  }

  async list(
    filter: {resourceType?: string; resourceId?: string; action?: string; decision?: string; limit?: number} = {},
    ctx: IntegrationsContext = {},
  ): Promise<Audit[]> {
    this.kernel.assertCapability("foundation")
    const tenantId = this.kernel.tenantOf(ctx)
    const organizationId = this.kernel.organizationOf(ctx)
    const records = await this.kernel.adapter.audits.findMany()
    return records
      .filter(record =>
        (record.tenantId ?? null) === tenantId
        && (record.organizationId ?? null) === organizationId
        && (!filter.resourceType || record.resourceType === filter.resourceType)
        && (!filter.resourceId || record.resourceId === filter.resourceId)
        && (!filter.action || record.action === filter.action)
        && (!filter.decision || record.decision === filter.decision),
      )
      .sort((left, right) => right.at.localeCompare(left.at))
      .slice(0, Math.max(1, filter.limit ?? 200))
  }
}
