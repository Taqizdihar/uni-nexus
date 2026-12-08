import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { fillSlicingDraft, linkDesignAsset, linkRequestDesign } from './design-links.js';

const context = { workspaceId: 1n, userId: 7n };
const asset = {
  id: 2n,
  workspace_id: 1n,
  custom_request_id: null,
  design_tasks: { custom_request_id: 2n, workspace_id: 1n },
  file_name: 'contoh.stl',
  asset_type: 'STL',
  storage_provider: 'LOCAL',
  bucket_name: null,
  object_key: '1/a.dat',
  external_url: null,
  version_label: null,
};

function fixture() {
  const db = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 2n }]),
    design_assets: { findFirst: vi.fn().mockResolvedValue(asset), findMany: vi.fn() },
    custom_requests: { findFirst: vi.fn().mockResolvedValue({ id: 2n, existing_product_id: 9n }) },
    orders: { findMany: vi.fn().mockResolvedValue([]) },
    order_items: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    products: { findMany: vi.fn().mockResolvedValue([{ id: 9n }]) },
    product_assets: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 10n }),
      update: vi.fn(),
    },
    production_jobs: {
      findMany: vi.fn().mockResolvedValue([{ id: 21n }]),
      findFirst: vi
        .fn()
        .mockResolvedValue({ order_items: { design_assets: asset }, slicing_results: [] }),
    },
    slicing_results: {
      create: vi.fn().mockResolvedValue({ id: 22n }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    audit_logs: { create: vi.fn() },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}

describe('automatic design links', () => {
  it('copies the file reference to the requested product before an order exists', async () => {
    const { db, tx } = fixture();
    await linkDesignAsset(tx, asset.id, context);
    expect(db.product_assets.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        product_id: 9n,
        source_design_asset_id: 2n,
        file_name: 'contoh.stl',
        object_key: asset.object_key,
        is_internal_only: true,
      }),
    });
    expect(db.order_items.updateMany).not.toHaveBeenCalled();
    expect(db.slicing_results.create).not.toHaveBeenCalled();
  });

  it('links matching items, keeps other designs and creates one unselected slicing draft per job', async () => {
    const { db, tx } = fixture();
    const eligible = {
      id: 30n,
      item_name: 'Produk',
      product_id: 9n,
      product_variant_id: null,
      design_asset_id: null,
    };
    const others = [
      { ...eligible, id: 31n, design_asset_id: 17n },
      { ...eligible, id: 32n, product_id: 23n },
    ];
    db.orders.findMany.mockResolvedValue([
      { id: 3n, custom_request_id: 2n, order_items: [eligible, ...others] },
    ]);
    await linkDesignAsset(tx, asset.id, context);
    expect(db.order_items.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: expect.objectContaining({
        id: 30n,
        design_asset_id: null,
        orders: expect.objectContaining({ workspace_id: 1n }),
      }),
      data: expect.objectContaining({ design_asset_id: 2n }),
    });
    const draft = db.slicing_results.create.mock.calls[0]?.[0].data;
    expect(draft).toMatchObject({
      production_job_id: 21n,
      design_asset_id: 2n,
      is_selected: false,
    });
    expect(draft).not.toHaveProperty('total_weight_gram');
    expect(draft).not.toHaveProperty('estimated_print_minutes');

    db.orders.findMany.mockResolvedValue([
      {
        id: 3n,
        custom_request_id: 2n,
        order_items: [{ ...eligible, design_asset_id: asset.id }, ...others],
      },
    ]);
    db.production_jobs.findFirst.mockResolvedValue({
      order_items: { design_assets: asset },
      slicing_results: [{ id: 22n, design_asset_id: 2n }],
    });
    db.product_assets.findFirst.mockResolvedValue({ ...asset, id: 10n });
    await linkDesignAsset(tx, asset.id, context);
    expect(db.slicing_results.create).toHaveBeenCalledTimes(1);
    expect(db.product_assets.create).toHaveBeenCalledTimes(1);
    expect(db.product_assets.update).not.toHaveBeenCalled();
  });

  it('connects an existing slicing result without changing measurements', async () => {
    const { db, tx } = fixture();
    db.production_jobs.findFirst.mockResolvedValue({
      order_items: { design_assets: asset },
      slicing_results: [{ id: 22n, design_asset_id: null }],
    });
    await fillSlicingDraft(tx, 21n, context);
    expect(db.slicing_results.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 22n, workspace_id: 1n, design_asset_id: null },
      data: { design_asset_id: 2n },
    });
    expect(db.slicing_results.create).not.toHaveBeenCalled();
  });

  it('selects a model from the same request when a new order gets its items', async () => {
    const { db, tx } = fixture();
    db.design_assets.findMany.mockResolvedValue([
      { ...asset, id: 3n, file_name: 'preview.png' },
      asset,
    ]);
    await linkRequestDesign(tx, 2n, context);
    expect(db.design_assets.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspace_id: 1n }),
        orderBy: [{ is_final: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(db.design_assets.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 2n, workspace_id: 1n },
      }),
    );
  });
});
