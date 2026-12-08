import type { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../../lib/errors.js';
import { hasPermission } from '../../middleware/auth.js';
import { audit, type WorkspaceContext } from '../../services/audit.js';
import { activateManufacturedProduct } from '../../services/catalog-eligibility.js';

type Db = PrismaClient | Prisma.TransactionClient;

export async function productionPersonnel(db: Db, workspaceId: bigint) {
  const memberships = await db.workspace_members.findMany({
    where: {
      workspace_id: workspaceId,
      membership_status: 'ACTIVE',
      roles: { is_active: true },
      users: { is_active: true, account_status: 'ACTIVE' },
    },
    select: { users: { select: { id: true, full_name: true } }, roles: { select: { code: true } } },
    orderBy: { users: { full_name: 'asc' } },
  });
  return memberships
    .filter(({ roles }) => roles && hasPermission(roles.code, 'production'))
    .map(({ users }) => users);
}

export async function createProductFromDesign(
  tx: Prisma.TransactionClient,
  assetId: bigint,
  name: string | undefined,
  context: WorkspaceContext,
) {
  const design = await tx.design_assets.findFirst({
    where: { id: assetId, workspace_id: context.workspaceId },
  });
  if (!design) throw new AppError(404, 'Aset desain tidak ditemukan.');
  if (!design.object_key && !design.external_url)
    throw new AppError(422, 'Unggah berkas desain atau isi tautan berkas.');
  const product = await tx.products.create({
    data: {
      workspace_id: context.workspaceId,
      name: name ?? design.file_name.replace(/\.[^.]+$/, '').slice(0, 180),
      product_type: 'READY_MODEL',
      status: 'DRAFT',
      catalog_visibility: 'INTERNAL',
      created_by_user_id: context.userId,
      product_assets: {
        create: {
          source_design_asset_id: design.id,
          asset_type: design.asset_type,
          file_name: design.file_name,
          storage_provider: design.storage_provider,
          bucket_name: design.bucket_name,
          object_key: design.object_key,
          external_url: design.external_url,
          version_label: design.version_label,
          is_primary: true,
          is_internal_only: true,
          uploaded_by_user_id: context.userId,
          notes: design.notes,
        },
      },
    },
  });
  await audit(
    tx,
    context,
    'CREATED_FROM_DESIGN',
    'products',
    product.id,
    { design_asset_id: design.id },
    product,
  );
  return product;
}

export async function updateProductionAssignment(
  tx: Prisma.TransactionClient,
  context: WorkspaceContext,
  id: bigint,
  input: { qcId?: bigint | null; completedQuantity?: number | null },
) {
  const [locked] = await tx.$queryRaw<Array<{ id: bigint }>>`
    SELECT id FROM production_jobs WHERE id = ${id} AND workspace_id = ${context.workspaceId} FOR UPDATE
  `;
  if (!locked) throw new AppError(404, 'Pekerjaan produksi tidak ditemukan.');
  const previous = await tx.production_jobs.findUniqueOrThrow({ where: { id } });
  if (input.qcId != null) {
    const eligible = await productionPersonnel(tx, context.workspaceId);
    if (!eligible.some((person) => person.id === input.qcId))
      throw new AppError(422, 'Pilih petugas QC yang aktif dan memiliki izin produksi.');
  }
  if (
    input.completedQuantity != null &&
    !['QC', 'PACKAGING', 'COMPLETED'].includes(previous.status)
  )
    throw new AppError(422, 'Catat unit layak setelah pekerjaan mencapai tahap QC.');
  const row = await tx.production_jobs.update({
    where: { id },
    data: {
      assigned_qc_id: input.qcId,
      completed_quantity: input.completedQuantity,
      updated_at: new Date(),
    },
  });
  await audit(
    tx,
    context,
    'PRODUCTION_ASSIGNMENT_UPDATED',
    'production_jobs',
    id,
    {
      assigned_qc_id: previous.assigned_qc_id,
      completed_quantity: previous.completed_quantity,
    },
    { assigned_qc_id: row.assigned_qc_id, completed_quantity: row.completed_quantity },
  );
  if (input.completedQuantity != null && row.status === 'COMPLETED')
    await activateManufacturedProduct(tx, id, context);
  return {
    id: row.id,
    assigned_qc_id: row.assigned_qc_id,
    completed_quantity: row.completed_quantity,
  };
}
