import { Prisma } from '@prisma/client';
import { audit, type WorkspaceContext } from './audit.js';

const modelExtensions = /\.(stl|3mf|obj|blend|glb)$/i;
const editableOrderStatuses = ['CONFIRMED', 'IN_PRODUCTION'];
const editableJobStatuses = ['WAITING', 'QUEUED'];

function hasModel(asset: {
  file_name: string;
  object_key: string | null;
  external_url: string | null;
}) {
  return modelExtensions.test(asset.file_name) && Boolean(asset.object_key || asset.external_url);
}

export async function fillSlicingDraft(
  tx: Prisma.TransactionClient,
  jobId: bigint,
  context: WorkspaceContext,
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM production_jobs WHERE id = ${jobId} AND workspace_id = ${context.workspaceId} FOR UPDATE`,
  );
  const job = await tx.production_jobs.findFirst({
    where: {
      id: jobId,
      workspace_id: context.workspaceId,
      status: { in: editableJobStatuses },
      order_items: {
        orders: { workspace_id: context.workspaceId, status: { in: editableOrderStatuses } },
      },
    },
    select: {
      order_items: {
        select: {
          design_assets: {
            select: {
              id: true,
              workspace_id: true,
              file_name: true,
              object_key: true,
              external_url: true,
            },
          },
        },
      },
      slicing_results: {
        where: { workspace_id: context.workspaceId },
        select: { id: true, design_asset_id: true },
        take: 2,
      },
    },
  });
  const asset = job?.order_items.design_assets;
  if (!job || !asset || asset.workspace_id !== context.workspaceId || !hasModel(asset)) return;
  const [existing] = job.slicing_results;
  const data = { design_asset_id: asset.id };
  if (existing) {
    if (job.slicing_results.length !== 1 || existing.design_asset_id != null) return;
    const changed = await tx.slicing_results.updateMany({
      where: { id: existing.id, workspace_id: context.workspaceId, design_asset_id: null },
      data,
    });
    if (changed.count)
      await audit(tx, context, 'DESIGN_LINKED', 'slicing_results', existing.id, undefined, data);
    return;
  }
  const draft = await tx.slicing_results.create({
    data: {
      ...data,
      workspace_id: context.workspaceId,
      production_job_id: jobId,
      created_by_user_id: context.userId,
      is_selected: false,
      notes: 'Draf otomatis. Isi berat dan estimasi waktu setelah model diproses di slicer.',
    },
  });
  await audit(tx, context, 'DESIGN_DRAFT_CREATED', 'slicing_results', draft.id, undefined, data);
}

export async function linkDesignAsset(
  tx: Prisma.TransactionClient,
  assetId: bigint,
  context: WorkspaceContext,
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM design_assets WHERE id = ${assetId} AND workspace_id = ${context.workspaceId} FOR UPDATE`,
  );
  const asset = await tx.design_assets.findFirst({
    where: { id: assetId, workspace_id: context.workspaceId },
    include: { design_tasks: { select: { custom_request_id: true, workspace_id: true } } },
  });
  if (!asset || !hasModel(asset)) return;
  const taskRequestId =
    asset.design_tasks?.workspace_id === context.workspaceId
      ? asset.design_tasks.custom_request_id
      : null;
  const requestId = asset.custom_request_id ?? taskRequestId;
  const request =
    requestId == null
      ? null
      : await tx.custom_requests.findFirst({
          where: {
            id: requestId,
            workspace_id: context.workspaceId,
            OR: [{ existing_product_id: null }, { products: { workspace_id: context.workspaceId } }],
          },
          select: { id: true, existing_product_id: true },
        });
  const productIds = new Set<bigint>();
  if (request?.existing_product_id) productIds.add(request.existing_product_id);

  const orders = await tx.orders.findMany({
    where: {
      workspace_id: context.workspaceId,
      status: { in: editableOrderStatuses },
      OR: [
        { order_items: { some: { design_asset_id: asset.id } } },
        ...(request ? [{ custom_request_id: request.id }] : []),
      ],
    },
    select: {
      id: true,
      custom_request_id: true,
      order_items: {
        select: {
          id: true,
          item_name: true,
          product_id: true,
          product_variant_id: true,
          design_asset_id: true,
        },
      },
    },
  });
  for (const order of orders) {
    const items = order.order_items.filter(
      (item) => item.item_name !== 'Quotation additional cost',
    );
    for (const item of items) {
      if (item.design_asset_id !== asset.id) {
        if (
          !request ||
          order.custom_request_id !== request.id ||
          item.design_asset_id != null ||
          item.product_variant_id != null
        )
          continue;
        const sameProduct =
          request.existing_product_id != null && item.product_id === request.existing_product_id;
        const singleCompatibleItem =
          items.length === 1 && (item.product_id == null || request.existing_product_id == null);
        if (!sameProduct && !singleCompatibleItem) continue;
        const data = {
          design_asset_id: asset.id,
          ...(item.product_id == null && request.existing_product_id != null
            ? { product_id: request.existing_product_id }
            : {}),
          updated_at: new Date(),
        };
        const changed = await tx.order_items.updateMany({
          where: {
            id: item.id,
            design_asset_id: null,
            product_id: item.product_id,
            product_variant_id: null,
            orders: { workspace_id: context.workspaceId, status: { in: editableOrderStatuses } },
            production_jobs: { none: { status: { notIn: [...editableJobStatuses, 'CANCELLED'] } } },
          },
          data,
        });
        if (!changed.count) continue;
        await audit(tx, context, 'DESIGN_LINKED', 'order_items', item.id, undefined, data);
      }
      if (item.product_id) productIds.add(item.product_id);
      const jobs = await tx.production_jobs.findMany({
        where: {
          workspace_id: context.workspaceId,
          order_item_id: item.id,
          status: { in: editableJobStatuses },
        },
        select: { id: true },
      });
      for (const job of jobs) await fillSlicingDraft(tx, job.id, context);
    }
  }
  if (!productIds.size) return;
  const products = await tx.products.findMany({
    where: { id: { in: [...productIds] }, workspace_id: context.workspaceId },
    select: { id: true },
  });
  const file = {
    asset_type: asset.asset_type,
    file_name: asset.file_name,
    storage_provider: asset.storage_provider,
    bucket_name: asset.bucket_name,
    object_key: asset.object_key,
    external_url: asset.external_url,
    version_label: asset.version_label,
  };
  for (const product of products) {
    const existing = await tx.product_assets.findFirst({
      where: { product_id: product.id, source_design_asset_id: asset.id },
    });
    if (existing) {
      if (
        Object.entries(file).some(([key, value]) => existing[key as keyof typeof file] !== value)
      ) {
        await tx.product_assets.update({ where: { id: existing.id }, data: file });
        await audit(tx, context, 'DESIGN_FILE_SYNCED', 'product_assets', existing.id, undefined, {
          design_asset_id: asset.id,
        });
      }
      continue;
    }
    const attachment = await tx.product_assets.create({
      data: {
        ...file,
        product_id: product.id,
        source_design_asset_id: asset.id,
        uploaded_by_user_id: context.userId,
        is_internal_only: true,
      },
    });
    await audit(tx, context, 'DESIGN_LINKED', 'product_assets', attachment.id, undefined, {
      design_asset_id: asset.id,
    });
  }
}

export async function linkRequestDesign(
  tx: Prisma.TransactionClient,
  requestId: bigint,
  context: WorkspaceContext,
) {
  const assets = await tx.design_assets.findMany({
    where: {
      workspace_id: context.workspaceId,
      OR: [
        { custom_request_id: requestId },
        {
          custom_request_id: null,
          design_tasks: { workspace_id: context.workspaceId, custom_request_id: requestId },
        },
      ],
    },
    select: { id: true, file_name: true, object_key: true, external_url: true },
    orderBy: [{ is_final: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
  });
  const asset = assets.find(hasModel);
  if (asset) await linkDesignAsset(tx, asset.id, context);
}
