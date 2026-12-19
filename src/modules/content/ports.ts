import type { Asset } from '../novel/models.js';
export interface ContentAssets {
  add(url: string, context?: { altText: string | null }): Promise<Asset>;
}
export type ContentAssetsFactory = (load: (url: string) => Promise<Uint8Array>) => ContentAssets;
