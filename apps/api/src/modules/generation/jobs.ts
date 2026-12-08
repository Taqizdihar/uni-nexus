import type { Prisma, ai_generation_jobs } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { safeJson } from '../../services/audit.js';
import { LocalStorageService } from '../../services/storage.js';
import { inspectModel, validateGlb } from './mesh.js';
import {
  configuredProvider,
  generationImageMime,
  generationOptions,
  ProviderError,
  type GenerationImage,
  type GenerationProvider,
} from './providers.js';

export const modelStorage = new LocalStorageService(env.LOCAL_STORAGE_PATH);
const secondsNow = () => new Date(Math.floor(Date.now() / 1000) * 1000);
const future = (time: number) => new Date(secondsNow().getTime() + time);
const capacityRetryDelays = [15_000, 45_000] as const;

export const publicJob = {
  id: true,
  name: true,
  provider: true,
  status: true,
  order_id: true,
  design_asset_id: true,
  product_id: true,
  created_by_id: true,
  retryable: true,
  error: true,
  mesh_report: true,
  created_at: true,
  updated_at: true,
  users: { select: { full_name: true } },
  orders: { select: { order_number: true } },
} as const satisfies Prisma.ai_generation_jobsSelect;

async function storeResult(
  job: ai_generation_jobs,
  claim: Prisma.ai_generation_jobsWhereInput,
  model: Buffer,
) {
  validateGlb(model);
  let mesh = null;
  try {
    mesh = await inspectModel(model);
  } catch {
    /* The original GLB remains available. */
  }
  const saved = await modelStorage.save(job.workspace_id, model);
  try {
    const updated = await prisma.ai_generation_jobs.updateMany({
      where: claim,
      data: {
        status: 'COMPLETED',
        model_key: saved.key,
        model_size: saved.size,
        ...(mesh
          ? { mesh_report: safeJson(mesh) }
          : {
              error:
                'Analisis mesh tidak tersedia untuk format geometri ini. Unduh GLB untuk memeriksanya.',
            }),
        updated_at: secondsNow(),
      },
    });
    if (!updated.count) await modelStorage.remove(saved.key);
  } catch (error) {
    await modelStorage.remove(saved.key);
    throw error;
  }
}

async function runOne(provider: GenerationProvider) {
  const now = secondsNow();
  const job = await prisma.ai_generation_jobs.findFirst({
    where: {
      provider: provider.name,
      status: { in: ['WAITING', 'PROCESSING'] },
      next_check_at: { lte: now },
    },
    orderBy: [{ next_check_at: 'asc' }, { id: 'asc' }],
  });
  if (!job) return;
  const previous = { id: job.id, status: job.status, next_check_at: job.next_check_at };
  if (job.status === 'PROCESSING') {
    await prisma.ai_generation_jobs.updateMany({
      where: previous,
      data: {
        status: 'FAILED',
        retryable: false,
        updated_at: now,
        error:
          'Proses terhenti sebelum hasil diterima. Buat permintaan baru jika masih diperlukan.',
      },
    });
    return;
  }
  const claim = { id: job.id, status: 'PROCESSING', next_check_at: future(120_000) };
  const claimed = await prisma.ai_generation_jobs.updateMany({
    where: previous,
    data: {
      status: claim.status,
      next_check_at: claim.next_check_at,
      provider_started_at: now,
      attempts: { increment: 1 },
      error: null,
      updated_at: now,
    },
  });
  if (!claimed.count) return;
  try {
    const { prompt } = generationOptions.parse(job.options);
    let image: GenerationImage | undefined;
    if (job.image_key) {
      const mime = generationImageMime.safeParse(job.image_mime);
      if (!mime.success || !job.image_key.startsWith(String(job.workspace_id) + '/'))
        throw new ProviderError('Gambar referensi tidak tersedia.');
      const bytes = await readFile(modelStorage.absolutePath(job.image_key));
      image = { bytes, mime: mime.data };
    }
    if (!image && prompt.length < 3)
      throw new ProviderError('Deskripsi model atau gambar referensi tidak tersedia.');
    await storeResult(job, claim, await provider.generate(prompt, image));
  } catch (error) {
    const providerError = error instanceof ProviderError ? error : null;
    const wait =
      providerError?.upstreamStatus === 503 ? capacityRetryDelays[job.attempts] : undefined;
    await prisma.ai_generation_jobs.updateMany({
      where: claim,
      data:
        wait === undefined
          ? {
              status: 'FAILED',
              retryable: Boolean(providerError?.retryable && job.attempts < 2),
              error:
                providerError?.message ??
                (error instanceof AppError ? error.message : 'Pekerjaan model gagal diproses.'),
              updated_at: secondsNow(),
            }
          : {
              status: 'WAITING',
              retryable: false,
              next_check_at: future(wait),
              error: 'Gemini sedang penuh. Sistem akan mencoba lagi secara otomatis.',
              updated_at: secondsNow(),
            },
    });
  }
}

export function startGenerationWorker() {
  const provider = configuredProvider();
  if (!provider) return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runOne(provider)
      .catch(() => {
        console.error('Pemeriksaan antrean Gemini gagal.');
      })
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 5000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
