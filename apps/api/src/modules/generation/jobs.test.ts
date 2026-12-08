import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startGenerationWorker } from './jobs.js';
import { ProviderError } from './providers.js';

const { jobs, generate } = vi.hoisted(() => ({
  jobs: { findFirst: vi.fn(), updateMany: vi.fn() },
  generate: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { ai_generation_jobs: jobs } }));
vi.mock('./providers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./providers.js')>()),
  configuredProvider: () => ({ name: 'gemini', generate }),
}));

const job = {
  id: 8n,
  workspace_id: 1n,
  status: 'WAITING',
  attempts: 0,
  next_check_at: new Date(0),
  image_key: null,
  options: { prompt: 'Buat sebuah kubus kecil' },
};

beforeEach(() => {
  vi.resetAllMocks();
  jobs.findFirst.mockResolvedValue(job);
  jobs.updateMany.mockResolvedValue({ count: 1 });
});

describe('Gemini queue on provider failure', () => {
  it.each([
    [0, 15_000],
    [1, 45_000],
  ])('requeues explicit capacity rejection after attempt %s', async (attempts, delay) => {
    jobs.findFirst.mockResolvedValue({ ...job, attempts });
    generate.mockRejectedValue(new ProviderError('Gemini penuh', 'availability', true, 503));
    const start = Date.now();
    const stop = startGenerationWorker();
    try {
      await vi.waitFor(() => expect(jobs.updateMany).toHaveBeenCalledTimes(2));
      const [{ where, data }] = jobs.updateMany.mock.calls[1]!;
      expect(where).toMatchObject({ id: 8n, status: 'PROCESSING' });
      expect(data).toMatchObject({
        status: 'WAITING',
        retryable: false,
        next_check_at: expect.any(Date),
      });
      expect(data.next_check_at.valueOf()).toBeGreaterThanOrEqual(start + delay - 1_000);
      expect(data.next_check_at.valueOf()).toBeLessThanOrEqual(Date.now() + delay);
    } finally {
      stop();
    }
  });

  it.each([
    [2, new ProviderError('Gemini penuh', 'availability', true, 503), false],
    [0, new ProviderError('Koneksi terputus', 'availability'), false],
    [0, new ProviderError('Kuota tercapai', 'availability', true), true],
  ])('does not requeue other failures or exhausted jobs', async (attempts, error, retryable) => {
    jobs.findFirst.mockResolvedValue({ ...job, attempts });
    generate.mockRejectedValue(error);
    const stop = startGenerationWorker();
    try {
      await vi.waitFor(() => expect(jobs.updateMany).toHaveBeenCalledTimes(2));
      expect(jobs.updateMany.mock.calls[1]![0].data).toMatchObject({
        status: 'FAILED',
        retryable,
        error: error.message,
      });
    } finally {
      stop();
    }
  });
});
