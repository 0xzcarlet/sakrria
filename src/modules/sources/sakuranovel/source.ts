import { AppError } from '../../../shared/errors.js';
import { type ChapterRef, type OrderReview } from '../../novel/models.js';
import { assert } from '../../../shared/errors.js';
import { manifest, inventoryHash, approve } from '../../novel/order.js';
import type { BrowserSession } from '../../browser/ports.js';
import { parseSeries, parseChapter, parseEvidence } from './parser.js';
import { parseNovelMetadata, parseDate } from './catalog-parser.js';
import { load } from 'cheerio';
import { sourceUrl } from './url.js';
import type { NovelMetadata } from '../../catalog/models.js';
import { savePageDiagnostics } from '../diagnostics.js';
import { PageParseError } from '../errors.js';
import type { Source } from '../ports.js';
export class SakuraSource implements Source {
  private review: OrderReview | null = null;
  setReview(review: OrderReview | null) {
    this.review = review;
  }
  async inspect(ref: ChapterRef, fingerprint: string) {
    return this.readPage(ref.url, 'chapter', (html) => parseEvidence(html, ref, fingerprint));
  }
  async inspectAndRead(ref: ChapterRef, fingerprint: string) {
    return this.readPage(ref.url, 'chapter', (html) => {
      const evidence = parseEvidence(html, ref, fingerprint);
      return { evidence, raw: parseChapter(html, ref, [evidence.heading]) };
    });
  }
  constructor(
    private url: string,
    private browser: Pick<BrowserSession, 'navigate' | 'asset' | 'close'>,
    private diagnosticsRoot?: string,
  ) {}
  async discover() {
    return (await this.discoverDetails()).manifest;
  }
  async discoverDetails(catalog = false) {
    let metadata: NovelMetadata | undefined;
    const dates = new Map<
      string,
      { listed_published_raw: string | null; listed_published_date: string | null }
    >();
    let next: string | undefined = this.url;
    const seen = new Set<string>(),
      ids = new Set<string>(),
      refs: ChapterRef[] = [];
    let meta: ReturnType<typeof parseSeries> | undefined;
    let duplicateUrls = 0;
    while (next) {
      assert(
        seen.size < 1000 && !seen.has(next),
        'Pagination berulang/melewati safety limit; inventory incomplete.',
      );
      seen.add(next);
      const page: ReturnType<typeof parseSeries> = await this.readPage(next, 'series', (h) => {
        const parsed = parseSeries(h, next!, refs.length);
        if (catalog) {
          if (!metadata) metadata = parseNovelMetadata(h, this.url);
          const $ = load(h);
          $('.series-chapterlists a[href]').each((_, n) => {
            const raw = $(n).find('.date').text().trim() || null;
            dates.set(sourceUrl(new URL($(n).attr('href')!, next!).href), {
              listed_published_raw: raw,
              listed_published_date: parseDate(raw),
            });
          });
        }
        return parsed;
      });
      if (meta)
        assert(
          meta.title === page.title && meta.author === page.author,
          'Metadata pagination berubah.',
        );
      else meta = page;
      let added = 0;
      for (const c of page.refs) {
        if (ids.has(c.id)) {
          duplicateUrls++;
          continue;
        }
        ids.add(c.id);
        c.rawIndex = refs.length;
        refs.push(c);
        added++;
      }
      assert(added > 0, 'Pagination tidak menambah inventory; akhir tidak terkonfirmasi.');
      if (page.next) {
        const u = new URL(page.next),
          base = new URL(this.url);
        assert(
          u.pathname === base.pathname || u.pathname.startsWith(`${base.pathname}page/`),
          'Pagination keluar dari seri.',
        );
      }
      next = page.next;
    }
    assert(meta, 'Metadata seri kosong.');
    const m = manifest(
      {
        sourceUrl: this.url,
        title: meta.title,
        author: meta.author,
        language: meta.language,
        cover: meta.cover,
      },
      refs,
    );
    this.lastDiscovery = { duplicateUrls, pages: seen.size };
    m.discovery = this.lastDiscovery;
    m.sourceStatus = meta.sourceStatus;
    m.inventoryFingerprint = inventoryHash(m);
    return { manifest: approve(m), metadata, dates };
  }
  lastDiscovery = { duplicateUrls: 0, pages: 0 };
  async chapter(ref: ChapterRef) {
    return this.readPage(ref.url, 'chapter', (h) =>
      parseChapter(
        h,
        ref,
        this.review?.headingAliases?.filter((a) => a.id === ref.id).map((a) => a.heading) ?? [],
      ),
    );
  }
  async readPage<T>(
    url: string,
    stage: 'series' | 'chapter',
    parse: (html: string) => T,
  ): Promise<T> {
    let observed: string | undefined;
    let failure: unknown;
    try {
      const html = await this.browser.navigate(url, (h) => {
        observed = h;
        try {
          parse(h);
          failure = undefined;
          return true;
        } catch (e) {
          failure = e;
          return false;
        }
      });
      observed = html;
      try {
        return parse(html);
      } catch (error) {
        failure = error;
        throw error;
      }
    } catch (e) {
      if (
        e instanceof AppError &&
        ([4, 130].includes(e.exitCode) || e.retryable || 'workerTabClosed' in e)
      )
        throw e;
      if (!observed) throw e;
      const original = failure instanceof AppError ? failure : e;
      const reason = original instanceof AppError ? original.message : 'Parsing halaman gagal.';
      const path = this.diagnosticsRoot
        ? await savePageDiagnostics(this.diagnosticsRoot, observed, url, stage, reason)
        : undefined;
      const message = `${stage === 'series' ? 'Parser seri' : 'Parser chapter'}: ${reason}${path ? ` Diagnostik: ${path}` : ''}`;
      if (failure instanceof AppError) throw new PageParseError(message, failure.exitCode, stage);
      throw new AppError(message, original instanceof AppError ? original.exitCode : 1);
    }
  }

  asset(url: string) {
    return this.browser.asset(url);
  }
  close() {
    return this.browser.close();
  }
}
