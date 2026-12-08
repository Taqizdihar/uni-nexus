import type { PrismaClient } from '@prisma/client';
import {
  latestManufacturingEvidence,
  passedManufacturing,
} from '../../services/catalog-eligibility.js';
import { isHppFilamentUsage } from '../../services/costing.js';
import { decimal, sumMoney } from '../../services/money.js';

export function manufacturedQuantity(orderQuantity: number, recorded: Array<number | null>) {
  const actual = recorded.reduce<number>((total, quantity) => total + (quantity ?? 0), 0);
  return recorded.includes(null) ? Math.max(orderQuantity, actual) : actual;
}

export async function listManufacturedProducts(
  db: PrismaClient,
  workspaceId: bigint,
  { page, pageSize, search }: { page: number; pageSize: number; search?: string },
  canSeeFinance: boolean,
) {
  const products = await db.products.findMany({
    where: {
      workspace_id: workspaceId,
      status: { in: ['ACTIVE', 'ARCHIVED'] },
      ...(search
        ? { OR: [{ name: { contains: search } }, { product_code: { contains: search } }] }
        : {}),
    },
    select: {
      id: true,
      name: true,
      product_code: true,
      is_active: true,
      status: true,
      base_price: true,
      currency_code: true,
      materials: { select: { name: true } },
      product_images: {
        orderBy: [{ is_primary: 'desc' }, { sort_order: 'asc' }, { id: 'asc' }],
        take: 1,
        select: { id: true, public_url: true, object_key: true },
      },
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  if (!products.length) return { data: [], meta: { page, pageSize, total: 0, totalPages: 1 } };
  const ids = products.map((product) => product.id);
  const jobs = await db.production_jobs.findMany({
    where: {
      workspace_id: workspaceId,
      status: 'COMPLETED',
      order_items: {
        orders: { workspace_id: workspaceId, status: { not: 'CANCELLED' } },
        OR: [
          { product_id: { in: ids } },
          { product_id: null, product_variants: { product_id: { in: ids } } },
        ],
      },
    },
    select: {
      ...latestManufacturingEvidence,
      id: true,
      actual_end: true,
      completed_quantity: true,
      order_items: {
        select: {
          id: true,
          quantity: true,
          product_id: true,
          product_variants: { select: { product_id: true } },
        },
      },
    },
  });
  const provenJobs = jobs.filter((job) => job.completed_quantity !== 0 && passedManufacturing(job));
  const byProduct = new Map<bigint, typeof provenJobs>();
  for (const job of provenJobs) {
    const productId = job.order_items.product_id ?? job.order_items.product_variants?.product_id;
    if (productId == null) continue;
    const related = byProduct.get(productId) ?? [];
    related.push(job);
    byProduct.set(productId, related);
  }
  const eligible = products.filter((product) => byProduct.has(product.id));
  const start = (page - 1) * pageSize;
  const visible = eligible.slice(start, start + pageSize);
  const jobIds = visible.flatMap((product) => byProduct.get(product.id)!.map((job) => job.id));
  const [costs, usages] =
    canSeeFinance && jobIds.length
      ? await Promise.all([
          db.production_costs.findMany({
            where: {
              workspace_id: workspaceId,
              cost_type: 'ACTUAL',
              cost_components: { code: { in: ['HPP_DESIGN', 'HPP_PAINT'] } },
              OR: [
                { production_job_id: { in: jobIds } },
                { production_job_id: null, print_jobs: { production_job_id: { in: jobIds } } },
              ],
            },
            select: {
              production_job_id: true,
              total_cost: true,
              print_jobs: { select: { production_job_id: true } },
            },
          }),
          db.material_usages.findMany({
            where: { workspace_id: workspaceId, print_jobs: { production_job_id: { in: jobIds } } },
            select: {
              total_cost: true,
              usage_type: true,
              print_jobs: { select: { production_job_id: true } },
            },
          }),
        ])
      : [[], []];
  const data = visible.map((product) => {
    const runs = byProduct.get(product.id)!;
    const jobSet = new Set(runs.map((run) => run.id));
    const items = new Map<bigint, { quantity: number; recorded: Array<number | null> }>();
    for (const run of runs) {
      const item = items.get(run.order_items.id) ?? {
        quantity: run.order_items.quantity,
        recorded: [],
      };
      item.recorded.push(run.completed_quantity);
      items.set(run.order_items.id, item);
    }
    const quantity = [...items.values()].reduce(
      (total, item) => total + manufacturedQuantity(item.quantity, item.recorded),
      0,
    );
    const latest = runs
      .map(
        (run) =>
          run.actual_end ??
          run.qc_inspections[0]!.inspected_at ??
          run.qc_inspections[0]!.created_at,
      )
      .sort((left, right) => right.getTime() - left.getTime())[0];
    const amounts = [
      ...costs.filter((cost) =>
        jobSet.has(cost.production_job_id ?? cost.print_jobs?.production_job_id ?? 0n),
      ),
      ...usages.filter(
        (usage) =>
          jobSet.has(usage.print_jobs.production_job_id) && isHppFilamentUsage(usage.usage_type),
      ),
    ].map((record) => record.total_cost);
    const thumbnail = product.product_images[0];
    return {
      id: product.id,
      name: product.name,
      code: product.product_code,
      material: product.materials?.name ?? null,
      unit_cost:
        amounts.length && quantity ? decimal(sumMoney(amounts)).div(quantity).toFixed(2) : null,
      price: product.base_price,
      currency: product.currency_code,
      quantity,
      latest_production_at: latest,
      available: product.is_active && product.status === 'ACTIVE',
      thumbnail_url: thumbnail?.public_url?.startsWith('https://') ? thumbnail.public_url : null,
      thumbnail_file: thumbnail?.object_key ? thumbnail.id : null,
    };
  });
  return {
    data,
    meta: {
      page,
      pageSize,
      total: eligible.length,
      totalPages: Math.max(1, Math.ceil(eligible.length / pageSize)),
    },
  };
}
