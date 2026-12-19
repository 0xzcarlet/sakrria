import type { Asset } from '../novel/models.js';
export interface ContentAssets {
  add(url: string): Promise<Asset>;
}
export type ContentAssetsFactory = (load: (url: string) => Promise<Uint8Array>) => ContentAssets;
