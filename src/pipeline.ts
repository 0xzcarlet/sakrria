import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from 'cheerio';
import type { Manifest, OrderReview, ChapterCache, ChapterRef, Log, State } from './types.js';
import { AppError } from './types.js';
import { assert, atomicJson, exists, readJson, hash } from './util.js';
import { approve, issue, ordered, reviewTemplate, validateManifest } from './order.js';
import type { Source } from './sources/source.js';
import { Assets } from './assets.js';
import { contentHash, sanitize } from './content.js';
import { loadCache, saveCache } from './cache.js';
import { checkWithEpubCheck } from './epubcheck.js';
import { buildEpub, outputPath, publishEpub } from './epub.js';
export class Checkpoint {
  state: State = 'PREFLIGHT';
  count = 0;
  constructor(readonly root: string) {}
  async set(state: State, extra: Record<string, unknown> = {}) {
    this.state = state;
    await atomicJson(join(this.root, 'checkpoint.json'), {
      schemaVersion: 1,
      state,
      validCount: this.count,
      updatedAt: new Date().toISOString(),
      ...extra,
    });
  }
}
export async function saveManifest(root: string, m: Manifest) {
  await atomicJson(join(root, 'manifest.json'), m);
  await atomicJson(join(root, 'order-audit.json'), {
    inventoryFingerprint: m.inventoryFingerprint,
    discovery: m.discovery ?? null,
    issues: m.issues,
    rawIds: m.chapters.map((c) => c.id),
    orderedIds: ordered(m).map((c) => c.id),
  });
}
export async function requireOrder(root: string, m: Manifest, checkpoint: Checkpoint) {
  if (m.orderStatus === 'verified') return;
  await atomicJson(join(root, 'order-review.json'), reviewTemplate(m));
  await checkpoint.set('NEEDS_REVIEW');
  throw new AppError(
    `Review diperlukan: ${m.issues.length} konflik. Edit ${join(root, 'order-review.json')} dan jalankan ulang dengan --review.`,
    3,
  );
}
export async function prepare(
  source: Source,
  root: string,
  options: { refresh?: boolean; review?: OrderReview },
  checkpoint: Checkpoint,
) {
  let m: Manifest;
  if (!options.refresh && (await exists(join(root, 'manifest.json')))) {
    m = await readJson<Manifest>(join(root, 'manifest.json'));
    assert(m.schemaVersion === 1, 'Manifest cache rusak; jalankan --refresh.');
    const { inventoryHash } = await import('./order.js');
    assert(
      m.inventoryFingerprint === inventoryHash(m),
      'Inventory cache rusak; jalankan --refresh.',
    );
  } else {
    await checkpoint.set('DISCOVERING');
    m = await source.discover();
  }
  await checkpoint.set('AUDITING');
  approve(m, options.review ?? m.review ?? undefined);
  await saveManifest(root, m);
  return m;
}
export function collectionIssues(m: Manifest, caches: ChapterCache[]) {
  const refs = ordered(m),
    issues: import('./types.js').Issue[] = [];
  const digests = new Map<string, string[]>();
  // Compare normalized narrative as well as exact XHTML+asset digests.
  for (const c of caches) {
    const key = load(c.content, {}, false).root().text().replace(/\s+/g, ' ').trim();
    digests.set(key, [...(digests.get(key) ?? []), c.chapterId]);
  }
  for (const ids of digests.values())
    if (ids.length > 1)
      issues.push(
        issue('duplicate_content', ids, 'Isi identik pada ID/URL berbeda; review wajib.'),
      );
  for (const c of caches) issues.push(...navigationIssues(m, c));
  return issues;
}
export function navigationIssues(m: Manifest, cache: ChapterCache) {
  const refs = ordered(m),
    i = refs.findIndex((c) => c.id === cache.chapterId);
  assert(i >= 0, 'Cache tidak termasuk manifest.', 5);
  const ref = refs[i]!,
    found: import('./types.js').Issue[] = [];
  if (cache.next && (i + 1 >= refs.length || cache.next !== refs[i + 1]!.url))
    found.push(issue('navigation', [ref.id], 'Link next bertentangan dengan manifest.'));
  if (cache.prev && (i === 0 || cache.prev !== refs[i - 1]!.url))
    found.push(issue('navigation', [ref.id], 'Link prev bertentangan dengan manifest.'));
  return found;
}
export async function obtainChapter(
  source: Source,
  root: string,
  m: Manifest,
  ref: ChapterRef,
  manager: Assets,
  signal?: AbortSignal,
): Promise<ChapterCache> {
  if (signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
  const previous = await loadCache(root, m, ref);
  if (previous) return previous;
  const raw = await source.chapter(ref),
    normalized = await sanitize(raw.html, ref.url, manager);
  const cached: ChapterCache = {
    schemaVersion: 1,
    chapterId: ref.id,
    sourceUrl: ref.url,
    inventoryFingerprint: m.inventoryFingerprint,
    snapshotAt: m.discoveredAt,
    contentHash: contentHash(normalized.content, normalized.assets),
    fetchedAt: new Date().toISOString(),
    status: 'complete',
    ...normalized,
    ...(raw.next ? { next: raw.next } : {}),
    ...(raw.prev ? { prev: raw.prev } : {}),
    ...(raw.sourceRevision ? { sourceRevision: raw.sourceRevision } : {}),
  };
  if (signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
  await saveCache(root, cached);
  return cached;
}
async function enforceNewIssues(
  root: string,
  m: Manifest,
  found: import('./types.js').Issue[],
  checkpoint: Checkpoint,
) {
  const unresolved = found.filter(
    (i) => !m.review?.conflictResolutions.some((r) => r.issueId === i.id),
  );
  if (!unresolved.length) return;
  for (const i of unresolved) if (!m.issues.some((x) => x.id === i.id)) m.issues.push(i);
  // Do not silently invalidate existing decisions: save the old review separately.
  if (m.review) await atomicJson(join(root, 'order-review.previous.json'), m.review);
  m.review = null;
  approve(m);
  await saveManifest(root, m);
  await requireOrder(root, m, checkpoint);
}
export async function smokeCollect(
  source: Source,
  root: string,
  m: Manifest,
  checkpoint: Checkpoint,
  log: Log,
  signal?: AbortSignal,
) {
  validateManifest(m);
  const refs = ordered(m),
    selected = new Set([0, 1, Math.floor(refs.length / 2), refs.length - 1]);
  const multi = refs.findIndex((c) => c.numberCandidates.length > 1);
  if (multi >= 0) selected.add(multi);
  for (let i = 1; i < refs.length; i++)
    if (refs[i]!.kind !== refs[i - 1]!.kind) {
      selected.add(i - 1);
      selected.add(i);
    }
  for (const issue of m.issues.filter((i) => i.type === 'duplicate_number').slice(0, 1))
    for (const id of issue.ids) {
      const index = refs.findIndex((c) => c.id === id);
      if (index >= 0) selected.add(index);
    }
  const manager = new Assets(root, (url) => source.asset(url));
  const done: ChapterCache[] = [];
  for (const i of [...selected].sort((a, b) => a - b)) {
    const c = await obtainChapter(source, root, m, refs[i]!, manager, signal);
    await enforceNewIssues(root, m, navigationIssues(m, c), checkpoint);
    done.push(c);
    log(`[SMOKE] ${done.length}/${selected.size} valid`);
  }
  await atomicJson(join(root, 'smoke-report.json'), {
    inventoryFingerprint: m.inventoryFingerprint,
    orderFingerprint: m.orderFingerprint,
    checkedAt: new Date().toISOString(),
    chapters: done.map((c) => ({
      id: c.chapterId,
      contentHash: c.contentHash,
      assets: c.assets.length,
    })),
  });
}
export async function verifyCollection(
  root: string,
  m: Manifest,
  caches: ChapterCache[],
  checkpoint: Checkpoint,
) {
  const found = collectionIssues(m, caches);
  let changed = false;
  for (const i of found)
    if (!m.issues.some((x) => x.id === i.id)) {
      m.issues.push(i);
      changed = true;
    }
  if (changed) m.review = null;
  approve(m, m.review ?? undefined);
  await saveManifest(root, m);
  await requireOrder(root, m, checkpoint);
  validateManifest(m);
}
export async function cachedChapters(root: string, m: Manifest) {
  validateManifest(m);
  const caches: ChapterCache[] = [];
  for (const c of ordered(m)) {
    const cache = await loadCache(root, m, c);
    assert(
      cache,
      `Cache tidak valid/hilang untuk ID ${c.id}. Jalankan run/import untuk melanjutkan.`,
      5,
    );
    caches.push(cache);
  }
  return caches;
}
export async function offlineBuild(
  root: string,
  m: Manifest,
  checkpoint: Checkpoint,
  log: Log,
  options: { output?: string; overwrite?: boolean; epubcheck?: string },
) {
  const caches = await cachedChapters(root, m);
  await checkpoint.set('VALIDATING');
  await verifyCollection(root, m, caches, checkpoint);
  const output = outputPath(m, options.output);
  assert(
    options.overwrite || !(await exists(output)),
    'File output sudah ada; gunakan --overwrite.',
  );
  let cover: import('./types.js').Asset | undefined;
  try {
    const stored = await readJson<{ snapshotAt: string; asset: import('./types.js').Asset }>(
      join(root, 'cover.json'),
    );
    assert(stored.snapshotAt === m.discoveredAt, 'Cover berbeda snapshot.');
    cover = stored.asset;
    const { assetBytes } = await import('./assets.js');
    await assetBytes(root, cover!);
  } catch {
    cover = undefined;
  }
  await checkpoint.set('BUILDING');
  const bytes = await buildEpub(m, caches, root, cover);
  if (options.epubcheck) {
    log('[EPUBCHECK] Memvalidasi kandidat sebelum publish…');
    await checkWithEpubCheck(bytes, options.epubcheck, root);
  }
  await publishEpub(output, bytes, options.overwrite);
  checkpoint.count = caches.length;
  await atomicJson(join(root, 'report.json'), {
    schemaVersion: 1,
    snapshotAt: m.discoveredAt,
    inventoryFingerprint: m.inventoryFingerprint,
    orderFingerprint: m.orderFingerprint,
    sourceCompleteness: m.sourceCompleteness,
    acceptedSourceGaps: m.review?.acceptedSourceGaps ?? [],
    required: caches.length,
    valid: caches.length,
    output,
    websiteFreshness: 'not_claimed',
  });
  await checkpoint.set('COMPLETE', {
    snapshotAt: m.discoveredAt,
    inventoryFingerprint: m.inventoryFingerprint,
    orderFingerprint: m.orderFingerprint,
    output,
    outputHash: hash(bytes),
  });
  log(`[CHECK] ${caches.length} valid / ${caches.length} required; nav dan spine cocok.`);
  log(`[DONE] ${output}`);
  return output;
}
export async function collect(
  source: Source,
  root: string,
  m: Manifest,
  checkpoint: Checkpoint,
  log: Log,
  options: { output?: string; overwrite?: boolean; epubcheck?: string; signal?: AbortSignal },
) {
  await requireOrder(root, m, checkpoint);
  validateManifest(m);
  const manager = new Assets(root, (url) => source.asset(url));
  await checkpoint.set('COLLECTING');
  const refs = ordered(m);
  checkpoint.count = 0;
  for (const ref of refs) {
    if (options.signal?.aborted) throw new AppError('Proses diinterupsi.', 130);
    let cached: ChapterCache;
    try {
      cached = await obtainChapter(source, root, m, ref, manager, options.signal);
    } catch (e) {
      await checkpoint.set(
        e instanceof AppError && e.exitCode === 4
          ? 'BLOCKED'
          : e instanceof AppError && e.exitCode === 130
            ? 'PAUSED'
            : 'FAILED',
        { failedIds: [ref.id] },
      );
      throw e;
    }
    await enforceNewIssues(root, m, navigationIssues(m, cached), checkpoint);
    checkpoint.count++;
    await checkpoint.set('COLLECTING');
    log(`[PROGRESS] ${checkpoint.count}/${refs.length} verified | sequence ${checkpoint.count}`);
  }
  // A new snapshot must not be silently mixed into a run already in progress.
  await checkpoint.set('VALIDATING');
  const latest = await source.discover();
  assert(
    latest.inventoryFingerprint === m.inventoryFingerprint,
    'Inventory berubah selama snapshot. Jalankan --refresh; output tidak diterbitkan.',
    3,
  );
  if (m.cover) {
    try {
      await atomicJson(join(root, 'cover.json'), {
        snapshotAt: m.discoveredAt,
        asset: await manager.add(m.cover),
      });
    } catch {
      log('[WARNING] Cover dihilangkan: tidak berizin/tidak tersedia/invalid.');
    }
  }
  return offlineBuild(root, m, checkpoint, log, options);
}
export async function status(root: string) {
  assert(
    await exists(join(root, 'manifest.json')),
    'Belum ada snapshot lokal untuk sumber ini.',
    2,
  );
  const m = await readJson<Manifest>(join(root, 'manifest.json'));
  let valid = 0;
  let verified = true;
  try {
    validateManifest(m);
  } catch {
    verified = false;
  }
  const refs = verified ? ordered(m) : m.chapters;
  for (const c of refs) if (await loadCache(root, m, c)) valid++;
  let checkpoint: {
    state: State;
    snapshotAt?: string;
    inventoryFingerprint?: string;
    orderFingerprint?: string;
    output?: string;
    outputHash?: string;
  } | null = null;
  try {
    checkpoint = await readJson(join(root, 'checkpoint.json'));
  } catch {}
  let outputValid = false;
  try {
    outputValid = Boolean(
      checkpoint?.output && checkpoint?.outputHash === hash(await readFile(checkpoint.output)),
    );
  } catch {}
  const complete =
    verified &&
    valid === refs.length &&
    checkpoint?.state === 'COMPLETE' &&
    checkpoint.snapshotAt === m.discoveredAt &&
    checkpoint.inventoryFingerprint === m.inventoryFingerprint &&
    checkpoint.orderFingerprint === m.orderFingerprint &&
    outputValid;
  return {
    snapshotAt: m.discoveredAt,
    orderStatus: verified ? 'verified' : 'needs_review',
    sourceCompleteness: m.sourceCompleteness,
    valid,
    required: refs.length,
    state: complete
      ? 'COMPLETE'
      : !verified
        ? 'NEEDS_REVIEW'
        : checkpoint?.state === 'COMPLETE'
          ? 'INCOMPLETE'
          : (checkpoint?.state ?? 'PAUSED'),
    freshness: 'snapshot_only',
  };
}
