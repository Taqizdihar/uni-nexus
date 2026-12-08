import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../lib/errors.js';
import { jsonReplacer } from '../../lib/serialization.js';
import { ProviderError } from './providers.js';
import { generationRouter } from './router.js';

const {
  findMany,
  count,
  findFirst,
  findUnique,
  createJob,
  transaction,
  saveImage,
  configuredProvider,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  createJob: vi.fn(),
  transaction: vi.fn(),
  saveImage: vi.fn(),
  configuredProvider: vi.fn(),
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    ai_generation_jobs: { findMany, count, findFirst, findUnique },
    $transaction: transaction,
  },
}));
vi.mock('./jobs.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./jobs.js')>()),
  modelStorage: { save: saveImage },
}));
vi.mock('./providers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./providers.js')>()),
  configuredProvider,
}));

function appFor(role: string) {
  const app = express();
  app.set('json replacer', jsonReplacer);
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 5n, sessionId: 'test-session' };
    req.workspace = { id: 2n, role };
    next();
  });
  app.use('/generation', generationRouter);
  app.use(errorHandler);
  return request(app);
}

const jobs = [
  { id: 10n, created_by_id: 5n, workspace_id: 2n },
  { id: 11n, created_by_id: 6n, workspace_id: 2n },
  { id: 12n, created_by_id: 5n, workspace_id: 3n },
];
type Scope = Partial<(typeof jobs)[number]>;
const matches = (job: (typeof jobs)[number], where: Scope) =>
  Object.entries(where).every(([key, value]) => job[key as keyof Scope] === value);

beforeEach(() => {
  vi.clearAllMocks();
  configuredProvider.mockReturnValue(null);
  findMany.mockImplementation(async ({ where }: { where: Scope }) =>
    jobs.filter((job) => matches(job, where)),
  );
  count.mockImplementation(
    async ({ where }: { where: Scope }) => jobs.filter((job) => matches(job, where)).length,
  );
  findFirst.mockImplementation(async ({ where }: { where: Scope }) =>
    jobs.find((job) => matches(job, where)),
  );
});

describe('3D generation access', () => {
  it('reports when the Gemini credentials are rejected', async () => {
    configuredProvider.mockReturnValue({
      name: 'gemini',
      check: vi.fn().mockRejectedValue(new ProviderError('Kunci ditolak.', 'credentials')),
    });
    const provider = await appFor('STAFF_OF_SPECIALTY').get('/generation/provider').expect(200);
    expect(provider.body.data).toMatchObject({
      provider: 'gemini',
      state: 'authentication_required',
    });
  });

  it('lets Staff of Specialty reach the provider and their own generation history', async () => {
    const api = appFor('STAFF_OF_SPECIALTY');
    const provider = await api.get('/generation/provider').expect(200);
    expect(provider.body.data).toMatchObject({ state: 'configuration_required', canDesign: false });
    await api.post('/generation').send({ name: 'Model' }).expect(503);

    const history = await api.get('/generation').expect(200);
    expect(history.body.data.map((job: { id: string }) => job.id)).toEqual(['10']);
    expect(history.body.meta.total).toBe(1);
    await api.get('/generation/10').expect(200);
  });

  it('protects other models, source images, and design or order actions', async () => {
    const api = appFor('STAFF_OF_SPECIALTY');
    for (const path of ['/11', '/12', '/11/image', '/11/model', '/12/model'])
      await api.get('/generation' + path).expect(404);
    await api.post('/generation/10/design').send({}).expect(403);
    await api.post('/generation/10/product').send({}).expect(403);
    await api.patch('/generation/10/order').send({ orderId: null }).expect(403);
    await api.get('/generation/order-options').expect(403);
  });

  it('queues a multipart image with workspace storage and optional notes', async () => {
    const check = vi.fn().mockResolvedValue(undefined);
    configuredProvider.mockReturnValue({ name: 'gemini', check });
    findUnique.mockResolvedValue(null);
    createJob.mockResolvedValue({ id: 20n, status: 'WAITING' });
    transaction.mockImplementation(async (run) =>
      run({
        ai_generation_jobs: { create: createJob },
        audit_logs: { create: vi.fn() },
      }),
    );
    const key = '2/2da9eff1-3028-4f10-9d44-f2177396d62d';
    saveImage.mockResolvedValue({ key });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH1sAAAAASUVORK5CYII=',
      'base64',
    );
    const api = appFor('STAFF_OF_SPECIALTY');
    await api
      .post('/generation')
      .field('name', 'Referensi')
      .field('prompt', '20 cm')
      .attach('image', png, { filename: 'referensi.png', contentType: 'image/png' })
      .expect(202);
    expect(saveImage).toHaveBeenCalledWith(2n, png);
    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspace_id: 2n,
          image_key: key,
          image_mime: 'image/png',
          options: { prompt: '20 cm' },
        }),
      }),
    );
    await api.post('/generation').field('name', 'Tanpa gambar').expect(422);
    await api
      .post('/generation')
      .field('name', 'Berkas salah')
      .attach('image', Buffer.from('not an image'), {
        filename: 'referensi.png',
        contentType: 'image/png',
      })
      .expect(422);
    expect(saveImage).toHaveBeenCalledTimes(1);
  });

  it('keeps workspace history available to designers and denies plain Staff', async () => {
    const designers = await appFor('3D_DESIGNER').get('/generation').expect(200);
    expect(designers.body.data.map((job: { id: string }) => job.id)).toEqual(['10', '11']);
    await appFor('STAFF').get('/generation/provider').expect(403);
  });
});
