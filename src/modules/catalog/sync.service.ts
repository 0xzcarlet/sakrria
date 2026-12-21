import { load } from 'cheerio';
import { plainText } from '../content/plain-text.js';
import { xml } from '../../shared/xml.js';
import { sanitize, contentHash } from '../content/sanitizer.js';
import { audit, manifest, ordered } from '../novel/order.js';
import { AppError } from '../../shared/errors.js';
import type { Log } from '../../shared/logging.js';
import type { CatalogRepository, CatalogSource, CatalogAssetStore } from './ports.js';
import type { CatalogChapter, StoredContent, MissingChapterInventory } from './models.js';
import type { SyncResult } from './sync-state.js';
import { validateSnapshot, validateStoredContent } from './validation.js';
import { PageParseError } from '../sources/errors.js';
import { EmptyChapterError, TerminalChapterError, fatalCrawlError } from './errors.js';
export interface SyncOptions {
  refresh?: boolean;
  metadataOnly?: boolean;
  limitChapters?: number;
  signal?: AbortSignal;
  chapterUrls?: Set<string>;
  onProgress?: (progress: {
    saved: number;
    failed?: number;
    skipped: number;
    pending: number;
    needed: number;
  }) => Promise<void>;
}
export class CatalogSyncService {
  constructor(
    private readonly repository: CatalogRepository,
    private readonly source: CatalogSource,
    private readonly assets: CatalogAssetStore,
    private readonly log: Log,
  ) {}
  async sync(url: string, options: SyncOptions = {}): Promise<SyncResult> {
    const check = () => {
      if (options.signal?.aborted)
        throw new AppError('Scraping diinterupsi; jalankan ulang untuk resume.', 130);
    };
    check();
    const snapshot = await this.source.discover(url);
    validateSnapshot(snapshot);
    const previous = await this.repository.getSyncState(snapshot.novel.id);
    const known = new Map(previous?.chapters.map((c) => [c.id, c]) ?? []);
    const currentIds = new Set(previous?.chapters.filter((c) => c.current).map((c) => c.id) ?? []);
    const sourceIds = new Set(snapshot.chapters.map((c) => c.id));
    const changedIds = new Set(
      snapshot.chapters
        .filter((ref) => {
          const old = known.get(ref.id);
          return (
            old &&
            (old.url !== ref.url ||
              old.rawLabel !== ref.rawLabel ||
              old.listedDate !== ref.listed_published_date)
          );
        })
        .map((c) => c.id),
    );
    const added = snapshot.chapters.filter((c) => !currentIds.has(c.id)).length;
    const removed = [...currentIds].filter((id) => !sourceIds.has(id)).length;
    const needsFetch = (id: string) =>
      !known.get(id)?.terminalFailure &&
      (options.refresh ||
        !known.get(id)?.complete ||
        known.get(id)?.retryRequired ||
        changedIds.has(id));
    const pendingIds = new Set(
      snapshot.chapters
        .filter((c) => !known.get(c.id)?.complete && !known.get(c.id)?.terminalFailure)
        .map((c) => c.id),
    );
    const retryCount = snapshot.chapters.filter((c) => known.get(c.id)?.retryRequired).length;
    this.log(
      `[DIFF] source ${snapshot.chapters.length} | stored ${currentIds.size} | added ${added} | changed ${changedIds.size} | removed ${removed} | pending ${pendingIds.size} | retry ${retryCount}`,
    );
    // Reuse the existing sanitizer; synopsis has no dependency on external images.
    if (snapshot.novel.description_text) {
      const synopsis = await sanitize(
        snapshot.novel.description_html ?? `<p>${xml(snapshot.novel.description_text)}</p>`,
        url,
        {
          add: async () => {
            throw new AppError('Gambar sinopsis tidak diharapkan.');
          },
        },
      );
      snapshot.novel.description_html = synopsis.content;
    }
    let cover = null;
    if (snapshot.novel.cover_source_url) {
      try {
        cover =
          previous?.coverSourceUrl === snapshot.novel.cover_source_url &&
          previous.cover &&
          (await this.assets.verify(previous.cover))
            ? previous.cover
            : await this.assets.put(snapshot.novel.cover_source_url);
        if (this.assets.prepare) cover = await this.assets.prepare(cover);
      } catch (error) {
        check();
        if (
          fatalCrawlError(error, options.signal) ||
          (error instanceof Error && 'workerTabClosed' in error)
        )
          throw error;
        this.log(
          `[WARNING] Cover tidak tersimpan${error instanceof AppError ? `: ${error.message}` : '; gambar gagal diproses/disimpan'}. Metadata tetap diambil.`,
        );
      }
    }
    check();
    await this.repository.saveInventory(snapshot, cover);
    this.log(
      `[CATALOG] ${snapshot.chapters.length} chapter | ${snapshot.novel.genres.length} genre | ${snapshot.novel.tags.length} tag`,
    );
    const result = {
      discovered: snapshot.chapters.length,
      saved: 0,
      failed: 0,
      skipped: 0,
      added,
      changed: changedIds.size,
      removed,
      pending: pendingIds.size,
      remaining: 0,
    };
    if (options.metadataOnly) return { ...result, status: 'metadata_only' };
    const selected = snapshot.chapters.filter(
      (ref) => !options.chapterUrls || options.chapterUrls.has(ref.url),
    );
    const work = new Set(selected.filter((c) => needsFetch(c.id)).map((c) => c.id));
    result.skipped = selected.length - work.size;
    if (!work.size) {
      const unchanged = previous && !added && !removed && !changedIds.size && !pendingIds.size;
      this.log(
        unchanged
          ? '[SKIP SERIES] Inventory identik dan seluruh chapter selesai; lanjut judul berikutnya.'
          : '[CACHE] Tidak ada chapter terpilih yang perlu diunduh.',
      );
      return {
        ...result,
        status: unchanged ? 'unchanged' : pendingIds.size ? 'partial' : 'complete',
      };
    }
    // Use source-derived reading candidates even when metadata/order needs further review.
    const m = manifest({ sourceUrl: url, title: snapshot.novel.title }, snapshot.chapters);
    const candidates = snapshot.orderVerified ? ordered(m) : audit(m).candidate;
    const refs = new Map(snapshot.chapters.map((ref) => [ref.id, ref]));
    for (const [position, candidate] of candidates.entries()) {
      check();
      const ref = refs.get(candidate.id)!;
      if (!work.has(ref.id)) continue;
      if (
        options.limitChapters !== undefined &&
        result.saved + result.failed >= options.limitChapters
      )
        break;
      const reason = options.refresh
        ? 'refresh'
        : !known.has(ref.id)
          ? 'new'
          : changedIds.has(ref.id)
            ? 'metadata_changed'
            : known.get(ref.id)?.retryRequired
              ? 'retry'
              : 'pending';
      this.log(`[FETCH] ${ref.id.slice(0, 12)} | reading position ${position + 1} | ${reason}`);
      try {
        const content = await this.readChapter(ref);
        check();
        validateStoredContent(content);
        await this.repository.saveContent(snapshot.novel.id, ref, content);
        result.saved++;
        pendingIds.delete(ref.id);
        this.log(`[SAVED] ${result.saved}/${work.size} needed | ${result.skipped} cached`);
      } catch (error) {
        const message =
          error instanceof AppError ? error.message : 'Pengambilan/validasi chapter gagal.';
        check();
        if (error instanceof TerminalChapterError) {
          await this.repository.recordFailure(ref.id, message, true);
          result.failed++;
          pendingIds.delete(ref.id);
          this.log(`[FAILED DONE] ${ref.rawLabel} | ${message}`);
        } else {
          await this.repository.recordFailure(ref.id, message).catch(() => {});
          throw error;
        }
      }
      await options.onProgress?.({
        saved: result.saved,
        failed: result.failed,
        skipped: result.skipped,
        pending: pendingIds.size,
        needed: work.size,
      });
    }
    return {
      ...result,
      pending: pendingIds.size,
      remaining: work.size - result.saved - result.failed,
      status: pendingIds.size || work.size > result.saved + result.failed ? 'partial' : 'complete',
    };
  }
  async syncMissing(
    inventory: MissingChapterInventory,
    options: SyncOptions = {},
  ): Promise<SyncResult> {
    const { novelId, title, chapters } = inventory;
    let saved = 0,
      failed = 0;
    const check = () => {
      if (options.signal?.aborted) throw new AppError('Sync chapter kosong diinterupsi.', 130);
    };
    check();
    this.log(`[TITLE] ${title} | sisa ${chapters.length} chapter kosong`);
    for (const ref of chapters) {
      check();
      if (options.limitChapters !== undefined && saved + failed >= options.limitChapters) break;
      this.log(
        `[FETCH] ${title} | ${ref.rawLabel} | sisa ${chapters.length - saved - failed} | ${ref.url}`,
      );
      try {
        const content = await this.readChapter(ref);
        check();
        validateStoredContent(content);
        await this.repository.saveContent(novelId, ref, content);
        saved++;
        this.log(
          `[SAVED] ${title} | ${ref.rawLabel} | ${saved}/${chapters.length} | sisa ${chapters.length - saved - failed}`,
        );
      } catch (error) {
        check();
        const message =
          error instanceof AppError ? error.message : 'Pengambilan/validasi chapter gagal.';
        if (error instanceof TerminalChapterError) {
          await this.repository.recordFailure(ref.id, message, true);
          failed++;
          this.log(
            `[FAILED DONE] ${title} | ${ref.rawLabel} | sisa ${chapters.length - saved - failed} | ${message}`,
          );
        } else {
          await this.repository.recordFailure(ref.id, message).catch(() => {});
          throw error;
        }
      }
      await options.onProgress?.({
        saved,
        failed,
        skipped: 0,
        pending: chapters.length - saved - failed,
        needed: chapters.length,
      });
    }
    return {
      status: saved + failed === chapters.length ? 'complete' : 'partial',
      discovered: chapters.length,
      saved,
      failed,
      skipped: 0,
      added: 0,
      changed: 0,
      removed: 0,
      pending: chapters.length - saved - failed,
      remaining: chapters.length - saved - failed,
    };
  }
  private async readChapter(ref: CatalogChapter): Promise<StoredContent> {
    let page;
    try {
      page = await this.source.chapter(ref);
    } catch (error) {
      if (error instanceof PageParseError && error.stage === 'chapter')
        throw new TerminalChapterError(error.message, error.exitCode);
      throw error;
    }
    const $ = load(page.raw.html, {}, false);
    // Catalog content is text-only. Remove illustrations before URL validation or fetching.
    $('img,picture').remove();
    let normalized: Awaited<ReturnType<typeof sanitize>>;
    try {
      normalized = await sanitize($.html(), ref.url, {
        add: async () => {
          throw new AppError('Gambar chapter tidak boleh diunduh oleh katalog.');
        },
      });
    } catch (error) {
      if (
        error instanceof AppError &&
        ['Chapter kosong.', 'Chapter tanpa teks.'].includes(error.message)
      )
        throw new EmptyChapterError();
      throw error;
    }
    return {
      title: page.title,
      content_html: normalized.content,
      content_text: plainText(normalized.content),
      content_hash: contentHash(normalized.content, normalized.assets),
      source_published_at: page.source_published_at,
      source_updated_at: page.source_updated_at,
      uploader_name: page.uploader_name,
      source_prev_url: page.raw.prev ?? null,
      source_next_url: page.raw.next ?? null,
      images: [],
    };
  }
}
