import { AppError } from '../../../shared/errors.js';
/** Only known service codes/statuses enter logs; SDK messages may contain request details. */
export function r2Error(error: unknown, operation: 'HEAD' | 'PUT'): AppError {
  if (error instanceof AppError) return error;
  const value =
    error && typeof error === 'object'
      ? (error as { name?: string; $metadata?: { httpStatusCode?: number } })
      : {};
  const status = value.$metadata?.httpStatusCode;
  const label =
    Number.isInteger(status) && status! >= 400 && status! <= 599 ? ` (HTTP ${status})` : '';
  if (value.name === 'AbortError')
    return new AppError('Upload/verifikasi cover R2 dibatalkan.', 130);
  if (
    ['SignatureDoesNotMatch', 'InvalidAccessKeyId', 'InvalidToken', 'ExpiredToken'].includes(
      value.name ?? '',
    )
  )
    return new AppError(
      `Autentikasi R2 ${operation} gagal${label}. Periksa Account ID, pasangan Access Key ID/Secret Access Key dan masa berlaku token.`,
      130,
    );
  if (status === 403 || value.name === 'AccessDenied')
    return new AppError(
      `R2 ${operation} ditolak${label}: AccessDenied. Token harus memiliki izin Object Read & Write untuk bucket pada R2_BUCKET. Periksa permission dan scope bucket token R2.`,
      130,
    );
  if (value.name === 'NoSuchBucket')
    return new AppError(
      `Bucket R2 tidak ditemukan${label}. Cocokkan R2_BUCKET, Account ID dan jurisdiction bucket.`,
      130,
    );
  return new AppError(
    `Upload/verifikasi cover R2 ${operation} gagal${label}. Periksa konfigurasi, izin bucket dan koneksi; jalankan ulang untuk resume.`,
    130,
  );
}
