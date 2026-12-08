import { hasPermission, resources } from '@uni-nexus/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { save } from './service.js';

const { tx, transaction, audit } = vi.hoisted(() => ({
  tx: {
    customers: { create: vi.fn(), findFirst: vi.fn() },
    products: { create: vi.fn() },
    custom_requests: { create: vi.fn() },
  },
  transaction: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));
vi.mock('../../services/audit.js', () => ({ audit }));
vi.mock('../../services/domain.js', () => ({
  beforeWrite: vi.fn(async (_tx, _table, data) => data),
  afterWrite: vi.fn(),
}));

const request = resources.find((resource) => resource.key === 'custom-requests')!;
const staff = { workspaceId: 5n, userId: 7n, role: 'STAFF' };

beforeEach(() => {
  vi.resetAllMocks();
  transaction.mockImplementation((callback) => callback(tx));
  tx.customers.create.mockResolvedValue({ id: 21n });
  tx.customers.findFirst.mockResolvedValue({ id: 21n });
  tx.products.create.mockResolvedValue({ id: 22n });
  tx.custom_requests.create.mockImplementation(async ({ data }) => ({ ...data, id: 23n }));
});

describe('Koneksi permintaan kustom', () => {
  it('attaches new customer and product records inside the request transaction', async () => {
    const result = await save(request, {
      title: 'Pesanan purwarupa',
      new_customer_name: '  Pelanggan Baru  ',
      new_product_name: ' Produk Baru ',
    }, staff);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(tx.customers.create).toHaveBeenCalledWith({ data: { full_name: 'Pelanggan Baru' } });
    expect(tx.products.create).toHaveBeenCalledWith({
      data: {
        name: 'Produk Baru', product_type: 'CUSTOM', workspace_id: 5n, created_by_user_id: 7n,
      },
    });
    expect(result).toMatchObject({ customer_id: 21n, existing_product_id: 22n, workspace_id: 5n });
    expect(audit.mock.calls.map((call) => call[3])).toEqual(['customers', 'products', 'custom_requests']);
  });

  it('supports the existing customer ID and an optional product', async () => {
    const result = await save(request, { customer_id: '21' }, staff);
    expect(result).toMatchObject({ customer_id: 21n });
    expect(tx.customers.create).not.toHaveBeenCalled();
    expect(tx.products.create).not.toHaveBeenCalled();
  });

  it('rejects ambiguous, empty and unauthorized intake data before writing', async () => {
    await expect(save(request, { customer_id: '21', new_customer_name: 'Duplikat' }, staff))
      .rejects.toMatchObject({ status: 422 });
    await expect(save(request, { new_customer_name: ' ' }, staff)).rejects.toThrow();
    await expect(save(request, { new_customer_name: 'Baru', status: 'ACCEPTED' }, staff))
      .rejects.toMatchObject({ status: 403 });
    await expect(save(request, { new_customer_name: 'Baru', assigned_designer_id: '8' }, staff))
      .rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
    expect(hasPermission('STAFF', 'create_custom_request')).toBe(true);
    expect(hasPermission('STAFF', 'sales')).toBe(false);
    expect(hasPermission('UNKNOWN', 'create_custom_request')).toBe(false);
  });
});
