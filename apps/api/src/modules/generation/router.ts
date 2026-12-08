import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Prisma, type ai_generation_jobs } from '@prisma/client';
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { authorize, hasPermission, parseId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.js';
import { validateUpload } from '../../services/storage.js';
import { createProductFromDesign } from '../workflows/operations.js';
import { modelStorage, publicJob } from './jobs.js';
import { exportModel, type MeshReport } from './mesh.js';
import {
  configuredProvider,
  generationImageMime,
  generationOptions,
  providerName,
  ProviderError,
  type GenerationProvider,
} from './providers.js';

export const generationRouter = Router();
generationRouter.use(authorize('generate_model'));
const maxImage = Math.min(env.MAX_UPLOAD_SIZE, 6 * 1024 * 1024);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: maxImage, fields: 3, fieldSize: 8000, parts: 5 },
});
const submitInput = generationOptions
  .extend({
    name: z
      .string()
      .trim()
      .min(1)
      .max(180)
      .refine(
        (name) => !/\p{Cc}/u.test(name),
        'Nama model mengandung karakter yang tidak didukung.',
      ),
    orderId: z.string().optional(),
  })
  .strict();
const emptyInput = z.object({}).strict();
const providerRequired = () =>
  new AppError(503, 'Kunci API Gemini belum dikonfigurasi.', 'PROVIDER_CONFIGURATION_REQUIRED');
const notFound = () => new AppError(404, 'Pekerjaan model tidak ditemukan.', 'MODEL_JOB_NOT_FOUND');
const permissions = (req: Request) => ({
  canDesign: hasPermission(req.workspace!.role, 'design'),
  canPrepare:
    hasPermission(req.workspace!.role, 'sales') && hasPermission(req.workspace!.role, 'production'),
  canCalculate: hasPermission(req.workspace!.role, 'calculate_hpp'),
});
const contextFor = (req: Request) => ({ workspaceId: req.workspace!.id, userId: req.auth!.userId });
const jobScope = (req: Request) => ({
  workspace_id: req.workspace!.id,
  ...(hasPermission(req.workspace!.role, 'design') ? {} : { created_by_id: req.auth!.userId }),
});
const canManage = (req: Request, job: { created_by_id: bigint | null }) =>
  job.created_by_id === req.auth!.userId || hasPermission(req.workspace!.role, 'sales');

function requireManager(req: Request, job: { created_by_id: bigint | null }) {
  if (!canManage(req, job))
    throw new AppError(403, 'Anda tidak dapat mengubah pekerjaan model ini.');
}

async function readJob(req: Request) {
  const job = await prisma.ai_generation_jobs.findFirst({
    where: { id: parseId(req.params.id), ...jobScope(req) },
  });
  if (!job) throw notFound();
  return job;
}

async function lockJob(tx: Prisma.TransactionClient, req: Request) {
  const id = parseId(req.params.id);
  const { workspace_id: workspaceId, created_by_id: ownerId } = jobScope(req);
  const ownerFilter =
    ownerId === undefined ? Prisma.empty : Prisma.sql`AND created_by_id = ${ownerId}`;
  const [locked] = await tx.$queryRaw<Array<{ id: bigint }>>`
    SELECT id FROM ai_generation_jobs WHERE id = ${id} AND workspace_id = ${workspaceId}
    ${ownerFilter} FOR UPDATE
  `;
  if (!locked) throw notFound();
  const job = await tx.ai_generation_jobs.findUniqueOrThrow({ where: { id } });
  requireManager(req, job);
  return job;
}

async function designAsset(tx: Prisma.TransactionClient, job: ai_generation_jobs, userId: bigint) {
  if (job.status !== 'COMPLETED' || !job.model_key?.startsWith(String(job.workspace_id) + '/'))
    throw new AppError(409, 'Model GLB belum tersedia.');
  if (job.design_asset_id) return job.design_asset_id;
  const order = job.order_id
    ? await tx.orders.findFirst({
        where: { id: job.order_id, workspace_id: job.workspace_id },
        select: { custom_request_id: true },
      })
    : null;
  const asset = await tx.design_assets.create({
    data: {
      workspace_id: job.workspace_id,
      custom_request_id: order?.custom_request_id,
      file_name: job.name + '.glb',
      asset_type: 'MODEL_3D',
      mime_type: 'model/gltf-binary',
      storage_provider: 'LOCAL',
      object_key: job.model_key,
      file_size_bytes: job.model_size == null ? null : BigInt(job.model_size),
      uploaded_by_user_id: userId,
    },
  });
  await tx.ai_generation_jobs.update({
    where: { id: job.id },
    data: { design_asset_id: asset.id, updated_at: new Date() },
  });
  await audit(
    tx,
    { workspaceId: job.workspace_id, userId },
    'AI_DESIGN_SAVED',
    'design_assets',
    asset.id,
    undefined,
    { generation_id: job.id },
  );
  return asset.id;
}

generationRouter.get('/provider', async (req, res) => {
  const provider = configuredProvider();
  let state: 'configuration_required' | 'authentication_required' | 'unavailable' | 'configured' =
    'configuration_required';
  let detail: string | undefined;
  if (provider) {
    try {
      await provider.check();
      state = 'configured';
    } catch (error) {
      if (error instanceof ProviderError) detail = error.message;
      state =
        error instanceof ProviderError && error.kind === 'credentials'
          ? 'authentication_required'
          : 'unavailable';
    }
  }
  res.json({
    data: {
      provider: providerName,
      state,
      model: provider?.model ?? null,
      detail,
      maxImage,
      ...permissions(req),
    },
  });
});

async function checkProvider(provider: GenerationProvider) {
  try {
    await provider.check();
  } catch (error) {
    if (error instanceof ProviderError)
      throw new AppError(503, error.message, 'PROVIDER_UNAVAILABLE');
    throw error;
  }
}

generationRouter.get('/order-options', authorize('design'), async (req, res) => {
  const search = z.string().trim().max(150).default('').parse(req.query.search);
  const id = req.query.id === undefined ? undefined : parseId(req.query.id);
  const data = await prisma.orders.findMany({
    where: {
      workspace_id: req.workspace!.id,
      status: { not: 'CANCELLED' },
      ...(id ? { id } : {}),
      ...(search
        ? {
            OR: [
              { order_number: { contains: search } },
              { customers: { full_name: { contains: search } } },
            ],
          }
        : {}),
    },
    orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
    take: 75,
    select: {
      id: true,
      order_number: true,
      customers: { select: { full_name: true } },
      order_items: { select: { id: true, item_name: true } },
    },
  });
  res.json({ data });
});

generationRouter.get('/', async (req, res) => {
  const page = z.coerce.number().int().min(1).max(10_000).default(1).parse(req.query.page);
  const pageSize = 15;
  const where = jobScope(req);
  const [jobs, total] = await Promise.all([
    prisma.ai_generation_jobs.findMany({
      where,
      select: publicJob,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.ai_generation_jobs.count({ where }),
  ]);
  res.json({
    data: jobs.map((job) => ({ ...job, canManage: canManage(req, job) })),
    meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  });
});

generationRouter.post('/', upload.single('image'), async (req, res) => {
  const provider = configuredProvider();
  if (!provider) throw providerRequired();
  const input = submitInput.parse(req.body);
  const image = req.file;
  if (!image && req.is('multipart/form-data'))
    throw new AppError(422, 'Pilih satu gambar referensi untuk membuat model.');
  if (!image && input.prompt.length < 3)
    throw new AppError(422, 'Masukkan deskripsi model minimal 3 karakter.');
  let imageMime: string | undefined;
  if (image) {
    imageMime = validateUpload(image, maxImage, true).mime;
    if (!generationImageMime.safeParse(imageMime).success)
      throw new AppError(422, 'Gunakan gambar PNG, JPG, atau WebP.');
  }
  if (input.orderId && !hasPermission(req.workspace!.role, 'design'))
    throw new AppError(
      403,
      'Izin desain diperlukan untuk menautkan model ke pesanan.',
      'FORBIDDEN',
    );
  const options = { prompt: input.prompt };
  const { workspaceId, userId } = contextFor(req);
  const orderId = input.orderId ? parseId(input.orderId) : null;
  const hash = createHash('sha256').update(
    JSON.stringify([String(userId), provider.name, input.name, options]),
  );
  if (image && imageMime) hash.update(imageMime).update(image.buffer);
  const fingerprint = hash.digest('hex');
  const unique = {
    workspace_id_dedupe_key: { workspace_id: workspaceId, dedupe_key: fingerprint },
  };
  const previous = await prisma.ai_generation_jobs.findUnique({ where: unique, select: publicJob });
  if (previous) {
    res.json({ data: { ...previous, canManage: true } });
    return;
  }
  await checkProvider(provider);
  const stored = image ? await modelStorage.save(workspaceId, image.buffer) : null;
  try {
    const job = await prisma.$transaction(
      async (tx) => {
        if (
          orderId &&
          !(await tx.orders.findFirst({
            where: { id: orderId, workspace_id: workspaceId, status: { not: 'CANCELLED' } },
            select: { id: true },
          }))
        )
          throw new AppError(422, 'Pesanan tidak tersedia di ruang kerja ini.');
        const row = await tx.ai_generation_jobs.create({
          data: {
            workspace_id: workspaceId,
            created_by_id: userId,
            order_id: orderId,
            name: input.name,
            provider: provider.name,
            dedupe_key: fingerprint,
            status: 'WAITING',
            options,
            image_key: stored?.key,
            image_mime: imageMime,
          },
          select: publicJob,
        });
        await audit(
          tx,
          { workspaceId, userId },
          'AI_GENERATION_QUEUED',
          'ai_generation_jobs',
          row.id,
          undefined,
          { provider: provider.name, order_id: orderId },
        );
        return row;
      },
      { isolationLevel: 'Serializable' },
    );
    res.status(202).json({ data: { ...job, canManage: true } });
  } catch (error) {
    if (stored) await modelStorage.remove(stored.key);
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2002', 'P2034'].includes(error.code)
    ) {
      const existing = await prisma.ai_generation_jobs.findUnique({
        where: unique,
        select: publicJob,
      });
      if (existing) {
        res.json({ data: { ...existing, canManage: true } });
        return;
      }
    }
    throw error;
  }
});

generationRouter.get('/:id', async (req, res) => {
  const job = await prisma.ai_generation_jobs.findFirst({
    where: { id: parseId(req.params.id), ...jobScope(req) },
    select: publicJob,
  });
  if (!job) throw notFound();
  res.json({ data: { ...job, canManage: canManage(req, job) } });
});

generationRouter.post('/:id/retry', async (req, res) => {
  emptyInput.parse(req.body);
  const provider = configuredProvider();
  if (!provider) throw providerRequired();
  await checkProvider(provider);
  const data = await prisma.$transaction(
    async (tx) => {
      const job = await lockJob(tx, req);
      if (
        job.status !== 'FAILED' ||
        !job.retryable ||
        job.provider !== provider.name ||
        job.attempts >= 3
      )
        throw new AppError(409, 'Pekerjaan ini tidak dapat dikirim ulang dengan aman.');
      return tx.ai_generation_jobs.update({
        where: { id: job.id },
        data: {
          status: 'WAITING',
          error: null,
          retryable: false,
          provider_started_at: null,
          provider_job_id: null,
          next_check_at: new Date(),
          updated_at: new Date(),
        },
        select: publicJob,
      });
    },
    { isolationLevel: 'Serializable' },
  );
  res.status(202).json({ data });
});

generationRouter.patch('/:id/order', authorize('design'), async (req, res) => {
  const input = z.object({ orderId: z.string().nullable() }).strict().parse(req.body);
  const orderId = input.orderId === null ? null : parseId(input.orderId);
  const data = await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, req);
    const context = contextFor(req);
    const order = orderId
      ? await tx.orders.findFirst({
          where: { id: orderId, workspace_id: context.workspaceId, status: { not: 'CANCELLED' } },
          select: { id: true, custom_request_id: true },
        })
      : null;
    if (orderId && !order) throw new AppError(422, 'Pesanan tidak tersedia di ruang kerja ini.');
    if (job.order_id !== orderId && job.design_asset_id) {
      const used = await tx.order_items.findFirst({
        where: { design_asset_id: job.design_asset_id },
        select: { id: true },
      });
      if (used)
        throw new AppError(
          409,
          'Model sudah dipakai pada item pesanan. Tautan tidak dapat dipindah.',
        );
      await tx.design_assets.update({
        where: { id: job.design_asset_id },
        data: { custom_request_id: order?.custom_request_id ?? null },
      });
    }
    const updated = await tx.ai_generation_jobs.update({
      where: { id: job.id },
      data: { order_id: orderId, updated_at: new Date() },
      select: publicJob,
    });
    await audit(
      tx,
      context,
      'AI_ORDER_LINK_UPDATED',
      'ai_generation_jobs',
      job.id,
      { order_id: job.order_id },
      { order_id: orderId },
    );
    return updated;
  });
  res.json({ data });
});

generationRouter.post('/:id/design', authorize('design'), async (req, res) => {
  emptyInput.parse(req.body);
  const data = await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, req);
    return { id: await designAsset(tx, job, req.auth!.userId) };
  });
  res.json({ data });
});

generationRouter.post('/:id/product', authorize('design'), async (req, res) => {
  emptyInput.parse(req.body);
  const data = await prisma.$transaction(async (tx) => {
    const job = await lockJob(tx, req);
    if (job.product_id) return { id: job.product_id };
    const id = await designAsset(tx, job, req.auth!.userId);
    const product = await createProductFromDesign(tx, id, job.name, contextFor(req));
    await tx.ai_generation_jobs.update({
      where: { id: job.id },
      data: { product_id: product.id, updated_at: new Date() },
    });
    return { id: product.id };
  });
  res.json({ data });
});

generationRouter.post(
  '/:id/prepare',
  authorize('design'),
  authorize('sales'),
  authorize('production'),
  async (req, res) => {
    const input = z.object({ orderItemId: z.string() }).strict().parse(req.body);
    const itemId = parseId(input.orderItemId);
    const context = contextFor(req);
    const data = await prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, req);
      const [row] = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.id = ${itemId} AND o.workspace_id = ${context.workspaceId} FOR UPDATE
    `;
      if (!row) throw new AppError(404, 'Item pesanan tidak ditemukan.');
      const item = await tx.order_items.findUniqueOrThrow({
        where: { id: itemId },
        include: {
          orders: true,
          production_jobs: { orderBy: { id: 'desc' }, select: { id: true, status: true } },
        },
      });
      if (job.order_id && job.order_id !== item.order_id)
        throw new AppError(422, 'Pilih item dari pesanan yang ditautkan.');
      if (item.design_asset_id && item.design_asset_id === job.design_asset_id)
        return { id: item.id, productionJobId: item.production_jobs[0]?.id ?? null };
      if (
        !['CONFIRMED', 'IN_PRODUCTION'].includes(item.orders.status) ||
        item.production_jobs.some(
          (production) => !['WAITING', 'CANCELLED'].includes(production.status),
        )
      )
        throw new AppError(409, 'Item ini sudah melewati tahap persiapan produksi.');
      if (
        item.design_asset_id ||
        (item.product_id && job.product_id && item.product_id !== job.product_id)
      )
        throw new AppError(409, 'Item sudah memiliki desain atau produk lain.');
      const id = await designAsset(tx, { ...job, order_id: item.order_id }, context.userId);
      await tx.ai_generation_jobs.update({
        where: { id: job.id },
        data: { order_id: item.order_id, updated_at: new Date() },
      });
      if (item.orders.custom_request_id)
        await tx.design_assets.update({
          where: { id },
          data: { custom_request_id: item.orders.custom_request_id },
        });
      await tx.order_items.update({
        where: { id: itemId },
        data: {
          design_asset_id: id,
          ...(!item.product_id && !item.product_variant_id && job.product_id
            ? { product_id: job.product_id }
            : {}),
          updated_at: new Date(),
        },
      });
      await audit(tx, context, 'AI_MODEL_PREPARED', 'order_items', item.id, undefined, {
        generation_id: job.id,
        design_asset_id: id,
      });
      return {
        id: item.id,
        productionJobId:
          item.production_jobs.find((production) => production.status === 'WAITING')?.id ?? null,
      };
    });
    res.json({ data });
  },
);

generationRouter.get('/:id/image', async (req, res) => {
  const job = await readJob(req);
  const mime = generationImageMime.safeParse(job.image_mime);
  if (
    !job.image_key?.startsWith(String(job.workspace_id) + '/') ||
    !mime.success ||
    !(await modelStorage.exists(job.image_key))
  )
    throw new AppError(404, 'Gambar sumber tidak ditemukan.');
  res.type(mime.data).sendFile(modelStorage.absolutePath(job.image_key), { cacheControl: false });
});

generationRouter.get('/:id/model', async (req, res) => {
  const job = await readJob(req);
  if (
    job.status !== 'COMPLETED' ||
    !job.model_key?.startsWith(String(job.workspace_id) + '/') ||
    !(await modelStorage.exists(job.model_key))
  )
    throw new AppError(404, 'Berkas model tidak ditemukan.');
  const input = z
    .object({
      format: z.enum(['glb', 'obj', 'stl']).default('glb'),
      axis: z.enum(['height', 'width', 'depth']).optional(),
      size: z.coerce.number().finite().gt(0).max(100_000).optional(),
    })
    .strict()
    .refine((value) => Boolean(value.axis) === Boolean(value.size), 'Pilih dimensi dan ukurannya.')
    .parse(req.query);
  const mesh = job.mesh_report as MeshReport | null;
  if (
    (input.format !== 'glb' || input.axis) &&
    (!mesh || (input.format !== 'glb' && (!mesh.faces || mesh.invalidFaces)))
  )
    throw new AppError(
      422,
      'Geometri ini perlu diperiksa secara manual sebelum ukuran atau formatnya dapat diubah.',
    );
  const dimension = input.axis && mesh ? mesh[input.axis] : null;
  if (dimension !== null && dimension <= 0) throw new AppError(422, 'Dimensi acuan bernilai nol.');
  const scale = dimension && input.size ? input.size / dimension : 1;
  const file = await readFile(modelStorage.absolutePath(job.model_key));
  const model = await exportModel(file, input.format, scale);
  // eslint-disable-next-line no-control-regex -- strip control characters from download names
  const name = job.name.replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_');
  res
    .attachment(name + '.' + input.format)
    .type(
      input.format === 'glb'
        ? 'model/gltf-binary'
        : input.format === 'obj'
          ? 'text/plain'
          : 'model/stl',
    )
    .send(model);
});
