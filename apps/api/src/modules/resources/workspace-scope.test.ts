import { beforeEach, describe, expect, it, vi } from 'vitest';
import { definition, scopeFor, verifyReferences } from './repository.js';
import { detail, list } from './service.js';

const { orderItems } = vi.hoisted(() => ({
  orderItems: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { order_items: orderItems } }));

const context = { workspaceId: 5n, userId: 7n };

describe('workspace scope for related resources', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    ['order_items', 'orders'],
    ['quotation_items', 'quotations'],
    ['product_variants', 'products'],
    ['product_images', 'products'],
    ['product_assets', 'products'],
    ['product_sales_channels', 'products'],
    ['request_files', 'custom_requests'],
    ['request_notes', 'custom_requests'],
    ['experiment_measurements', 'experiments'],
    ['qc_check_items', 'qc_inspections'],
    ['ip_review_checklists', 'ip_reviews'],
  ])('scopes %s to its owning %s relation using the generated client', (table, relation) => {
    expect(scopeFor(table, context.workspaceId, context.userId)).toEqual({
      [relation]: { workspace_id: 5n },
    });
  });

  it('filters the asset tab by both asset ID and the workspace that owns the order', async () => {
    const item = { id: 9n, order_id: 2n, design_asset_id: 42n };
    orderItems.findMany.mockResolvedValue([item]);
    orderItems.count.mockResolvedValue(1);
    const result = await list(definition('order-items'), { design_asset_id: '42' }, context);

    const where = { design_asset_id: 42n, orders: { workspace_id: 5n } };
    expect(orderItems.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(orderItems.count).toHaveBeenCalledWith({ where });
    expect(result.data).toEqual([item]);
    expect(result.meta.total).toBe(1);
  });

  it('scopes direct reads and foreign keys to an order owned by the workspace', async () => {
    orderItems.findFirst.mockResolvedValue(null);
    await expect(detail(definition('order-items'), 9n, context)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      verifyReferences(
        { order_items: orderItems } as never,
        definition('production-jobs'),
        { order_item_id: 9n },
        context.workspaceId,
        context.userId,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    expect(orderItems.findFirst.mock.calls).toEqual([
      [{ where: { id: 9n, orders: { workspace_id: 5n } } }],
      [{ where: { id: 9n, orders: { workspace_id: 5n } } }],
    ]);
  });

  it('keeps notification scoping and rejects tables without a workspace policy', () => {
    expect(scopeFor('notifications', context.workspaceId, context.userId)).toEqual({
      workspace_id: 5n,
      recipient_user_id: 7n,
    });
    expect(() => scopeFor('roles', context.workspaceId, context.userId)).toThrow(
      'This resource has no authorized workspace scope.',
    );
  });
});
