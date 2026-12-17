import { load } from 'cheerio';
import { AppError, type ChapterRef, type RawChapter, type OrderReview } from '../types.js';
import { assert, canonical, hash, sourceUrl } from '../util.js';
import { chapterRef, manifest, inventoryHash, approve } from '../order.js';
import type { VisibleBrowser } from '../browser.js';
import { parseEvidence } from '../inspection.js';
import { savePageDiagnostics } from '../diagnostics.js';
import type { Source } from './source.js';
export function parseSeries(html: string, url: string, offset = 0) {
  const $ = load(html);
  const scope = $('.series-chapter');
  assert(
    scope.length === 1 && scope.find('ul.series-chapterlists').length > 0,
    'Daftar resmi seri tidak dikenal.',
  );
  assert(
    /chapter list|daftar (?:chapter|bab)/i.test(scope.text()),
    'Identitas daftar chapter tidak dikenal.',
  );
  // Observed live: SakuraNovel places series titles in .series-title h2.
  // Responsive copies are accepted only when they agree.
  const scopedTitles = $('.series-title h1, .series-title h2');
  const titleNodes = scopedTitles.length ? scopedTitles : $('h1');
  const titles = [
    ...new Set(
      titleNodes
        .toArray()
        .map((el) => $(el).text().replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    ),
  ];
  assert(titles.length > 0, 'Judul seri tidak ditemukan.');
  assert(titles.length === 1, 'Judul seri ambigu: heading berbeda.');
  const title = titles[0]!;
  const refs: ChapterRef[] = [];
  for (const a of scope.find('ul.series-chapterlists a[href]').toArray()) {
    const href = sourceUrl(new URL($(a).attr('href')!, url).href);
    assert(!new URL(href).pathname.startsWith('/series/'), 'Tautan daftar bukan chapter.');
    const labelNode = $(a).clone();
    labelNode.find('.date,time').remove();
    const label = labelNode.text().replace(/\s+/g, ' ').trim();
    assert(label, 'Label chapter kosong.');
    refs.push(chapterRef(href, label, offset + refs.length));
  }
  assert(refs.length > 0, 'Inventory kosong.');
  const pagination = $(
    '.series-chapter .pagination, .series-chapter .page-numbers, .series-pagination',
  );
  const nexts = $('.series-chapter a[rel="next"], .series-pagination a[rel="next"]').toArray();
  assert(nexts.length <= 1, 'Pagination ambigu.');
  const next = nexts[0] ? sourceUrl(new URL($(nexts[0]).attr('href')!, url).href) : undefined;
  if (pagination.length && !next)
    assert(
      pagination.find('.current').last().text().trim() ===
        pagination.find('a,span').last().text().trim(),
      'Akhir pagination tidak terkonfirmasi.',
    );
  assert(
    !scope.find('button.load-more,[data-load-more],.load-more').length,
    'Inventory dinamis belum terverifikasi; tidak boleh parsial.',
  );
  const author = $('[itemprop="author"]').first().text().trim() || null;
  const language = $('html').attr('lang')?.split('-')[0] ?? 'id';
  const cover =
    $('.series-thumb img').first().attr('data-src') || $('.series-thumb img').first().attr('src');
  const sourceStatus =
    $('[itemprop="creativeWorkStatus"], .series-info .status').first().text().trim() || null;
  return {
    title,
    author,
    language,
    sourceStatus,
    cover: cover ? new URL(cover, url).href : undefined,
    refs,
    next,
  };
}
const normalizedHeading = (s: string) =>
  s
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+Bahasa Indonesia$/i, '');
export function parseChapter(html: string, ref: ChapterRef, aliases: string[] = []): RawChapter {
  const $ = load(html),
    title = $('h2.title-chapter'),
    content = $('#chapter-content');
  assert(
    title.length === 1 &&
      [ref.rawLabel, ...aliases].some(
        (value) => normalizedHeading(value) === normalizedHeading(title.text()),
      ),
    'Identitas judul chapter berbeda; review diperlukan.',
    3,
  );
  assert(content.length === 1, 'Kontainer chapter tidak dikenal.');
  const canonicalTag = $('link[rel="canonical"]').attr('href');
  if (canonicalTag)
    assert(
      canonical(new URL(canonicalTag, ref.url).href) === ref.url,
      'Canonical halaman berbeda.',
      3,
    );
  assert(
    !$(
      '.page-links,.chapter-pagination,[data-truncated="true"],[data-preview="true"],.locked,.preview-only',
    ).length,
    'Chapter terpotong/preview/locked atau pagination belum terverifikasi.',
  );
  const text = content.text().trim();
  assert(
    text &&
      !/^(?:error|not found|access denied|chapter (?:locked|not found)|preview)\b/i.test(text),
    'Chapter kosong/error/preview.',
  );
  const nav = (rel: string) => {
    const urls = [
      ...new Set(
        $(`a[rel="${rel}"]`)
          .toArray()
          .map((a) => sourceUrl(new URL($(a).attr('href')!, ref.url).href)),
      ),
    ];
    assert(urls.length <= 1, 'Navigasi chapter ambigu.', 3);
    return urls[0];
  };
  return { html: content.html()!, next: nav('next'), prev: nav('prev') };
}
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
    private browser: Pick<VisibleBrowser, 'navigate' | 'asset' | 'close'>,
    private diagnosticsRoot?: string,
  ) {}
  async discover() {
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
      const page: ReturnType<typeof parseSeries> = await this.readPage(next, 'series', (h) =>
        parseSeries(h, next!, refs.length),
      );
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
    return approve(m);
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
  private async readPage<T>(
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
      return parse(html);
    } catch (e) {
      if (e instanceof AppError && [4, 130].includes(e.exitCode)) throw e;
      if (!observed) throw e;
      const original = failure instanceof AppError ? failure : e;
      const reason = original instanceof AppError ? original.message : 'Parsing halaman gagal.';
      const path = this.diagnosticsRoot
        ? await savePageDiagnostics(this.diagnosticsRoot, observed, url, stage, reason)
        : undefined;
      throw new AppError(
        `${stage === 'series' ? 'Parser seri' : 'Parser chapter'}: ${reason}${path ? ` Diagnostik: ${path}` : ''}`,
        original instanceof AppError ? original.exitCode : 1,
      );
    }
  }

  asset(url: string) {
    return this.browser.asset(url);
  }
  close() {
    return this.browser.close();
  }
}
