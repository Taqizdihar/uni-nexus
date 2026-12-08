import type { Prisma } from '@prisma/client';
import { audit, type WorkspaceContext } from './audit.js';

export const latestManufacturingEvidence = {
  print_jobs: {
    where: { status: { not: 'CANCELLED' } },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { id: true, status: true, completed_at: true },
  },
  qc_inspections: {
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { result: true, print_job_id: true, created_at: true, inspected_at: true },
  },
} as const satisfies Prisma.production_jobsSelect;

type Evidence = Prisma.production_jobsGetPayload<{ select: typeof latestManufacturingEvidence }>;

export function passedManufacturing(job: Evidence): boolean {
  const [print] = job.print_jobs;
  const [qc] = job.qc_inspections;
  if (print?.status !== 'SUCCESS' || qc?.result !== 'PASS') return false;
  if (qc.print_job_id != null && qc.print_job_id !== print.id) return false;
  return !print.completed_at || (qc.inspected_at ?? qc.created_at) >= print.completed_at;
}

export async function activateManufacturedProduct(
  tx: Prisma.TransactionClient,
  jobId: bigint,
  context: WorkspaceContext,
) {
  const job = await tx.production_jobs.findFirst({
    where: {
      id: jobId,
      workspace_id: context.workspaceId,
      status: 'COMPLETED',
      order_items: { orders: { status: { not: 'CANCELLED' }, workspace_id: context.workspaceId } },
    },
    select: {
      ...latestManufacturingEvidence,
      completed_quantity: true,
      order_items: {
        select: { product_id: true, product_variants: { select: { product_id: true } } },
      },
    },
  });
  if (!job || job.completed_quantity === 0 || !passedManufacturing(job)) return;
  const productId = job.order_items.product_id ?? job.order_items.product_variants?.product_id;
  if (!productId) return;
  const { count } = await tx.products.updateMany({
    where: { id: productId, workspace_id: context.workspaceId, status: 'DRAFT', is_active: true },
    data: { status: 'ACTIVE', updated_at: new Date() },
  });
  if (count)
    await audit(
      tx,
      context,
      'PRODUCT_MANUFACTURED',
      'products',
      productId,
      { status: 'DRAFT' },
      { status: 'ACTIVE', production_job_id: jobId },
    );
}
