import { AppError } from '../../shared/errors.js';
export class TerminalChapterError extends AppError {}
export class EmptyChapterError extends TerminalChapterError {
  constructor() {
    super(
      'Chapter tanpa teks (kosong atau hanya gambar); selesai dengan status failed, tidak di-retry.',
      5,
    );
  }
}
export function catalogErrorCode(error: unknown): string | null {
  if (error instanceof AggregateError) {
    for (const item of error.errors) {
      const code = catalogErrorCode(item);
      if (code) return code;
    }
  }
  return error instanceof Error && 'code' in error ? String(error.code) : null;
}
export function catalogErrorMessage(error: unknown): string {
  if (error instanceof AppError) return error.message;
  const code = catalogErrorCode(error);
  if (code && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT'].includes(code))
    return 'PostgreSQL tidak dapat dihubungi. Periksa DATABASE_URL dan server database.';
  if (code === '28P01') return 'Autentikasi PostgreSQL gagal. Periksa user/password DATABASE_URL.';
  if (code === '3D000') return 'Database belum ada. Buat database sesuai DATABASE_URL.';
  if (code === '22001') return 'Metadata melebihi batas varchar; periksa panjang field sumber.';
  if (code?.startsWith('23'))
    return 'Constraint database menolak data; periksa struktur/relasi metadata.';
  return 'Operasi katalog gagal. Periksa koneksi database, schema, parser dan file aset.';
}
export function fatalCrawlError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof AppError) return error.retryable || [4, 130].includes(error.exitCode);
  const code = catalogErrorCode(error);
  if (!code)
    return (
      error instanceof Error &&
      /Connection terminated|Connection closed|timeout exceeded when trying to connect/i.test(
        error.message,
      )
    );
  if (/^[0-9A-Z]{5}$/.test(code)) return !['22', '23', '40'].includes(code.slice(0, 2));
  return /^(?:ECONN|ENET|EHOST|ENOTFOUND|ETIMEDOUT|EPIPE)/.test(code);
}
