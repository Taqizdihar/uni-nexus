import type { ErrorRequestHandler } from 'express';
import { z, ZodError } from 'zod';
import { id as indonesian } from 'zod/locales';

z.config(indonesian());

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'REQUEST_FAILED',
    public details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  if (error instanceof AppError) {
    response
      .status(error.status)
      .json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      });
    return;
  }
  if (error instanceof ZodError) {
    response
      .status(422)
      .json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Periksa kembali kolom yang diisi.',
          details: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
    return;
  }
  const known =
    typeof error === 'object' && error !== null
      ? (error as { code?: string; type?: string; status?: number; name?: string })
      : {};
  if (known.code === 'P2002') {
    response
      .status(409)
      .json({
        error: { code: 'CONFLICT', message: 'Data dengan nilai unik yang sama sudah ada.' },
      });
    return;
  }
  if (known.code === 'P2003') {
    response
      .status(409)
      .json({
        error: {
          code: 'REFERENCE_CONFLICT',
          message: 'Tindakan ini bertentangan dengan data terkait.',
        },
      });
    return;
  }
  if (known.code === 'P2025') {
    response
      .status(404)
      .json({ error: { code: 'NOT_FOUND', message: 'Data yang diminta tidak ditemukan.' } });
    return;
  }
  if (known.code === 'P2034') {
    response
      .status(409)
      .json({
        error: {
          code: 'CONCURRENT_CHANGE',
          message: 'Data baru saja berubah. Muat ulang dan coba lagi.',
        },
      });
    return;
  }
  if (known.type === 'entity.parse.failed') {
    response
      .status(400)
      .json({ error: { code: 'INVALID_JSON', message: 'Isi permintaan harus berupa JSON yang valid.' } });
    return;
  }
  if (known.type === 'entity.too.large' || known.code === 'LIMIT_FILE_SIZE') {
    response
      .status(413)
      .json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Ukuran data yang dikirim melampaui batas.',
        },
      });
    return;
  }
  if (known.name === 'MulterError') {
    response
      .status(400)
      .json({ error: { code: 'UPLOAD_ERROR', message: 'Berkas yang diunggah tidak valid.' } });
    return;
  }
  // Logging only the classification avoids exposing SQL parameters, secrets, or local paths.
  console.error('Unhandled API error', known.name ?? 'Error', known.code ?? 'UNKNOWN');
  response
    .status(500)
    .json({
      error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan. Silakan coba lagi.' },
    });
};
