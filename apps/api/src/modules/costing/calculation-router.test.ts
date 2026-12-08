import { calculationSchema } from '@uni-nexus/shared';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../lib/errors.js';
import { jsonReplacer } from '../../lib/serialization.js';
import { calculationRouter } from './calculation-router.js';

const { db, transaction } = vi.hoisted(() => ({
  db: {
    products: { findMany: vi.fn(), findFirst: vi.fn() },
    materials: { findMany: vi.fn() },
    printers: { findMany: vi.fn() },
    print_profiles: { findMany: vi.fn() },
    filament_spools: { findMany: vi.fn() },
    pricing_rules: { findMany: vi.fn() },
    workspace_settings: { findUnique: vi.fn() },
    ai_generation_jobs: { findFirst: vi.fn() },
    cost_calculations: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    audit_logs: { create: vi.fn() },
  },
  transaction: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { ...db, $transaction: transaction } }));

const product = {
  id: 20n,
  name: 'Kotak Filamen',
  product_code: 'BOX-20',
  default_material_id: null,
};
const input = calculationSchema.parse({
  name: product.name,
  productId: '20',
  mode: 'actual',
  produced: 5,
  sellable: 4,
  filaments: [{ purchase: '100000', weight: '1000', model: '300' }],
  electricity: { minutes: 0, hours: '1', watts: '1000', tariff: '1500' },
  costs: { overhead: '10000', purchase: '2000000', usefulHours: '1000' },
  labor: [{ kind: 'design', fixed: '25000' }],
  pricing: { strategy: 'margin', sellingPrice: null, monthlyUnits: 0 },
});

function apiFor(role: string) {
  const app = express();
  app.set('json replacer', jsonReplacer);
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 5n, sessionId: 'test' };
    req.workspace = { id: 2n, role };
    next();
  });
  app.use('/calculations', calculationRouter);
  app.use(errorHandler);
  return request(app);
}

beforeEach(() => {
  vi.clearAllMocks();
  db.products.findMany.mockResolvedValue([product]);
  db.products.findFirst.mockResolvedValue(product);
  db.materials.findMany.mockResolvedValue([]);
  db.printers.findMany.mockResolvedValue([]);
  db.print_profiles.findMany.mockResolvedValue([]);
  db.filament_spools.findMany.mockResolvedValue([]);
  db.pricing_rules.findMany.mockResolvedValue([{ id: 10n, name: 'Tarif' }]);
  db.workspace_settings.findUnique.mockResolvedValue(null);
  db.ai_generation_jobs.findFirst.mockResolvedValue(null);
  db.cost_calculations.findMany.mockResolvedValue([]);
  db.cost_calculations.count.mockResolvedValue(0);
  db.cost_calculations.create.mockImplementation(({ data }) => ({ id: 100n, ...data }));
  transaction.mockImplementation((callback) => callback(db));
});

describe('product HPP access', () => {
  it('lets Staff of Specialty calculate and save unit HPP against a workspace product', async () => {
    const api = apiFor('STAFF_OF_SPECIALTY');
    const options = await api.get('/calculations/options?generation=10').expect(200);
    expect(options.body.data).toMatchObject({
      products: [{ id: '20', product_code: 'BOX-20' }],
      rules: [],
      canViewFinance: false,
      canApply: false,
    });
    expect(db.ai_generation_jobs.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10n, workspace_id: 2n, status: 'COMPLETED', created_by_id: 5n },
      }),
    );
    const preview = await api.post('/calculations/preview').send(input).expect(200);
    expect(preview.body.data.result).toMatchObject({
      material: '30000.00',
      manufacturing: '40000.00',
      expectedUnits: '4',
      hpp: '10000.00',
    });
    expect(preview.body.data.input.painting).toBeNull();
    const painted = { ...input, painting: '20000' };
    const paintedPreview = await api.post('/calculations/preview').send(painted).expect(200);
    const saved = await api.post('/calculations').send(painted).expect(201);
    expect(saved.body.data).toMatchObject({
      product_id: '20',
      workspace_id: '2',
      created_by_id: '5',
      input_snapshot: {
        labels: { product: 'Kotak Filamen' },
        input: {
          painting: '20000',
          labor: [],
          electricity: { watts: '0', tariff: '0' },
          costs: { purchase: '0', overhead: '10000' },
        },
      },
      result_snapshot: { material: '30000.00', labor: '20000.00', hpp: '15000.00' },
    });
    expect(saved.body.data.result_snapshot).toEqual(paintedPreview.body.data.result);
    expect(db.products.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 20n, workspace_id: 2n },
      }),
    );
  });

  it('filters history by product and restricts Staff of Specialty to their own records', async () => {
    const api = apiFor('STAFF_OF_SPECIALTY');
    await api.get('/calculations?product=20').expect(200);
    expect(db.cost_calculations.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 2n, product_id: 20n, created_by_id: 5n },
      }),
    );
    await api
      .post('/calculations/preview')
      .send({ ...input, ruleId: '10' })
      .expect(403);
    await api
      .post('/calculations/100/apply-price')
      .send({ confirmed: true, price: '10000.00' })
      .expect(403);
    await apiFor('STAFF').get('/calculations/options').expect(403);
  });

  it('preserves access to finance options and workspace-wide history for executives', async () => {
    const api = apiFor('CEO');
    const options = await api.get('/calculations/options').expect(200);
    expect(options.body.data).toMatchObject({
      canApply: true,
      canViewFinance: true,
      rules: [{ id: '10' }],
    });
    await api.get('/calculations?product=20').expect(200);
    expect(db.cost_calculations.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 2n, product_id: 20n },
      }),
    );
  });
});
