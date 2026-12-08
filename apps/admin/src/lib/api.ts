export type Row = Record<string, unknown> & { id: string };
export type Envelope<T> = { data: T };
export type Page<T = Row> = Envelope<T[]> & {
  meta: { page: number; pageSize: number; total: number; totalPages: number };
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

const origin = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const base = `${origin}/api/v1`;
const apiMessages: Record<string, string> = {
  UNAUTHENTICATED: 'Masuk untuk melanjutkan.',
  SESSION_EXPIRED: 'Sesi Anda berakhir. Silakan masuk kembali.',
  FORBIDDEN: 'Jabatan Anda tidak memiliki izin untuk tindakan ini.',
  WORKSPACE_FORBIDDEN: 'Anda tidak memiliki akses ke ruang kerja ini.',
  ORIGIN_REJECTED: 'Alamat aplikasi ini tidak diizinkan untuk mengirim perubahan.',
};

/** Backend asset paths already include the /api/v1 prefix, so only the origin is prepended. */
export function assetUrl(path: string | null | undefined): string | undefined {
  return path ? `${origin}${path}` : undefined;
}

export async function api<T>(path: string, options: RequestInit & { workspace?: string } = {}): Promise<T> {
  const { workspace, ...init } = options;
  const headers = new Headers(init.headers);
  if (workspace) headers.set('X-Workspace-Id', workspace);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${base}${path}`, { ...init, credentials: 'include', headers });
  const payload = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/') && !path.startsWith('/setup')) {
      window.dispatchEvent(new Event('session-expired'));
    }
    const code = payload?.error?.code || 'REQUEST_FAILED';
    throw new ApiError(response.status, code, apiMessages[code] ?? payload?.error?.message ?? 'Tidak dapat menyelesaikan permintaan ini. Silakan coba lagi.', payload?.error?.details);
  }
  return payload as T;
}

export function body(value: unknown) { return JSON.stringify(value); }

export async function fetchAsset(path: string, workspace: string, signal?: AbortSignal) {
  const response = await fetch(base + path, { credentials: 'include', headers: { 'X-Workspace-Id': workspace }, signal });
  if (!response.ok) {
    const result = await response.json().catch(() => undefined);
    throw new Error(result?.error?.message || 'Tidak dapat mengunduh berkas ini.');
  }
  return response.blob();
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function download(resource: string, record: Row, workspace: string) {
  const file = await fetchAsset(`/files/${resource}/${record.id}`, workspace);
  downloadBlob(file, String(record.original_filename || record.file_name || record.name || 'download'));
}

export function message(error: unknown) { return error instanceof Error ? error.message : 'Terjadi kesalahan. Silakan coba lagi.'; }
