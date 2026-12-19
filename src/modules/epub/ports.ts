import type { Asset } from '../novel/models.js';
import type { JobRepository } from '../storage/ports.js';
export interface AssetReader {
  readAsset(asset: Asset): Promise<Uint8Array>;
}
export interface BookOutput {
  exists(path: string): Promise<boolean>;
  publish(path: string, bytes: Uint8Array, overwrite?: boolean): Promise<void>;
  digest(path: string): Promise<string | null>;
  check(bytes: Uint8Array, jar: string, repository: JobRepository): Promise<void>;
}
export interface ExportOptions {
  output?: string;
  overwrite?: boolean;
  epubcheck?: string;
}
