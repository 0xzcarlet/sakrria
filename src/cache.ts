import { join } from 'node:path';
import type { ChapterCache, ChapterRef, Manifest } from './types.js';
import { assert, atomicJson, hash, readJson } from './util.js';
import { contentHash, validateContent } from './content.js';
import { assetBytes } from './assets.js';
import { load } from 'cheerio';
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
  assert(
    v.schemaVersion === 1 &&
      v.status === 'complete' &&
      v.chapterId === c.id &&
      v.sourceUrl === c.url &&
      v.inventoryFingerprint === m.inventoryFingerprint &&
      v.snapshotAt === m.discoveredAt &&
      Array.isArray(v.assets) &&
      Number.isFinite(Date.parse(v.fetchedAt)),
    'Cache identity/schema tidak valid.',
    5,
  );
  validateContent(v.content);
  assert(v.contentHash === contentHash(v.content, v.assets), 'Cache digest tidak valid.', 5);
  for (const a of v.assets) await assetBytes(root, a);
  const $ = load(v.content, {}, false);
  for (const img of $('img').toArray())
    assert(
      v.assets.some((a) => a.path === $(img).attr('src')),
      'Aset cache hilang.',
      5,
    );
}
export async function saveCache(root: string, cache: ChapterCache) {
  await atomicJson(join(root, 'chapters', `${cache.chapterId}.json`), cache);
}
