import type { BrowserSession } from '../../browser/ports.js';
import type { CatalogSource } from '../../catalog/ports.js';
import type { CatalogChapter } from '../../catalog/models.js';
import { assert } from '../../../shared/errors.js';
import { SakuraSource } from './source.js';
import { parseChapter } from './parser.js';
import { pagePublication } from './catalog-parser.js';
import { load } from 'cheerio';
export const SAKURA_CATALOG_SOURCE = {
  id: 'sakuranovel',
  name: 'SakuraNovel',
  base_url: 'https://sakuranovel.id/',
};
export class SakuraCatalogSource implements CatalogSource {
  private current?: SakuraSource;
  constructor(
    private readonly browser: BrowserSession,
    private readonly diagnosticsRoot?: string,
  ) {}
  async discover(url: string) {
    const source = new SakuraSource(url, this.browser, this.diagnosticsRoot);
    this.current = source;
    const { manifest, metadata, dates } = await source.discoverDetails(true);
    assert(metadata, 'Metadata katalog tidak tersedia.');
    const chapters = manifest.chapters.map((c) => ({
      ...c,
      ...(dates.get(c.url) ?? { listed_published_date: null, listed_published_raw: null }),
    }));
    return {
      source: SAKURA_CATALOG_SOURCE,
      novel: metadata,
      chapters,
      orderVerified: manifest.orderStatus === 'verified',
    };
  }
  async chapter(ref: CatalogChapter) {
    const reader = this.current ?? new SakuraSource(ref.url, this.browser, this.diagnosticsRoot);
    return reader.readPage(ref.url, 'chapter', (html) => {
      const raw = parseChapter(html, ref, [], true);
      const $ = load(html);
      return { raw, title: $('h2.title-chapter').text().trim(), ...pagePublication(html, ref.url) };
    });
  }
  asset(url: string) {
    return this.browser.asset(url);
  }
}
