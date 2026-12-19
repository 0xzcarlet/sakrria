import { join } from 'node:path';
import type { ChapterCache, ChapterRef, Manifest } from '../../novel/models.js';
import { atomicJson, readJson } from '../../../shared/filesystem.js';
import { hash } from '../../../shared/hash.js';
import { assetBytes } from '../../content/filesystem-assets.js';
import { validateChapterRecord } from '../chapter-validation.js';
export const seriesDir = (home: string, url: string) => join(home, 'series', hash(url));
export async function loadCache(
  root: string,
  m: Manifest,
  c: ChapterRef,
): Promise<ChapterCache | null> {
  try {
    const stored = await readJson<ChapterCache>(join(root, 'chapters', `${c.id}.json`));
    await validateCache(root, m, c, stored);
    return stored;
  } catch {
    return null;
  }
}
export async function validateCache(root: string, m: Manifest, c: ChapterRef, v: ChapterCache) {
  validateChapterRecord(m, c, v);
  for (const a of v.assets) await assetBytes(root, a);
}
export async function saveCache(root: string, cache: ChapterCache) {
  await atomicJson(join(root, 'chapters', `${cache.chapterId}.json`), cache);
}
