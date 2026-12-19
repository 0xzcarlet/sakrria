import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { R2Config } from './config.js';
import type { StoredAsset } from '../../catalog/models.js';
import { validateAsset } from '../../catalog/validation.js';
import { hash } from '../../../shared/hash.js';
import { AppError, assert } from '../../../shared/errors.js';
import { r2Error } from './errors.js';
export interface R2ObjectInfo {
  length?: number;
  type?: string;
  hash?: string;
}
export interface R2ObjectClient {
  head(key: string, signal?: AbortSignal): Promise<R2ObjectInfo | null>;
  put(key: string, bytes: Uint8Array, asset: StoredAsset, signal?: AbortSignal): Promise<void>;
  close(): void;
}
const requestSignal = (signal?: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]);
export function createR2Client(
  config: R2Config,
  client = new S3Client({
    region: 'auto',
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
    retryMode: 'standard',
    requestHandler: { connectionTimeout: 10000, requestTimeout: 30000 },
  }),
): R2ObjectClient {
  return {
    head: async (key, signal) => {
      try {
        const result = await client.send(
          new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
          { abortSignal: requestSignal(signal) },
        );
        return {
          length: result.ContentLength,
          type: result.ContentType,
          hash: result.Metadata?.sha256,
        };
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          '$metadata' in error &&
          (error.$metadata as { httpStatusCode?: number })?.httpStatusCode === 404
        )
          return null;
        throw error;
      }
    },
    put: async (key, bytes, asset, signal) => {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: 'image/webp',
          CacheControl: 'public, max-age=31536000, immutable',
          Metadata: { sha256: asset.id },
        }),
        { abortSignal: requestSignal(signal) },
      );
    },
    close: () => client.destroy(),
  };
}
export class R2Publisher {
  private readonly pending = new Map<string, Promise<StoredAsset>>();
  constructor(
    readonly config: R2Config,
    private readonly client: R2ObjectClient = createR2Client(config),
  ) {}
  private key(asset: StoredAsset) {
    validateAsset(asset);
    return `${this.config.prefix ? this.config.prefix + '/' : ''}${asset.id}.webp`;
  }
  private async exists(asset: StoredAsset, signal?: AbortSignal) {
    try {
      const info = await this.client.head(this.key(asset), signal);
      return (
        !!info &&
        info.length === asset.byte_size &&
        info.type === asset.mime_type &&
        info.hash === asset.id
      );
    } catch (error) {
      throw r2Error(error, 'HEAD');
    }
  }
  verify(asset: StoredAsset, signal?: AbortSignal) {
    return this.exists(asset, signal);
  }
  async prepare(
    asset: StoredAsset,
    read: () => Promise<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<StoredAsset> {
    const key = this.key(asset);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = (async () => {
        if (signal?.aborted) throw new AppError('Upload cover dibatalkan.', 130);
        try {
          if (!(await this.exists(asset, signal))) {
            const bytes = await read();
            assert(
              bytes.length === asset.byte_size && hash(bytes) === asset.id,
              'File cover lokal rusak atau tidak sesuai metadata.',
              3,
            );
            await this.client.put(key, bytes, asset, signal);
          }
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw r2Error(error, 'PUT');
        }
        return {
          ...asset,
          publication: {
            provider: 'r2' as const,
            bucket: this.config.bucket,
            object_key: key,
            public_url: `${this.config.publicBaseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`,
          },
        };
      })();
      this.pending.set(key, pending);
      pending.catch(() => this.pending.delete(key));
    }
    return pending;
  }
  close() {
    this.client.close();
  }
}
