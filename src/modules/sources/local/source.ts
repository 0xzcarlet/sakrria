import { readFile, realpath } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { assert } from '../../../shared/errors.js';
import { readJson } from '../../../shared/filesystem.js';
import { hash } from '../../../shared/hash.js';
import { chapterRef, manifest } from '../../novel/order.js';
import type { ChapterRef, RawChapter } from '../../novel/models.js';
import type { Source } from '../ports.js';
interface LocalInput {
  version: 1;
  id: string;
  title: string;
  author?: string;
  language?: string;
  rights?: { statement: string };
  cover?: string;
  chapters: { id: string; label: string; file: string; selector?: string }[];
}
export class LocalSource implements Source {
  private constructor(
    private base: string,
    private input: LocalInput,
  ) {}
  static async open(path: string) {
    const input = await readJson<LocalInput>(path);
    assert(
      input.version === 1 &&
        /^[A-Za-z0-9_-]{1,128}$/.test(input.id) &&
        typeof input.title === 'string' &&
        input.title.trim(),
      'Manifest lokal memerlukan version, id dan title.',
    );
    assert(
      Array.isArray(input.chapters) &&
        input.chapters.length > 0 &&
        new Set(input.chapters.map((c) => c.id)).size === input.chapters.length,
      'Chapter lokal kosong atau ID ganda.',
    );
    assert(
      input.chapters.every(
        (c) =>
          /^[A-Za-z0-9_-]{1,128}$/.test(c.id) &&
          typeof c.label === 'string' &&
          c.label.trim() &&
          typeof c.file === 'string',
      ),
      'Chapter lokal tidak valid.',
    );
    return new LocalSource(await realpath(dirname(resolve(path))), input);
  }
  private async path(file: string) {
    const path = await realpath(resolve(this.base, file)),
      rel = relative(this.base, path);
    assert(
      !rel.startsWith('..') && !isAbsolute(rel),
      'File lokal wajib di dalam direktori manifest (termasuk symlink).',
    );
    return path;
  }
  async discover() {
    const refs: ChapterRef[] = [];
    for (const [i, c] of this.input.chapters.entries()) {
      const path = await this.path(c.file);
      const ref = chapterRef(pathToFileURL(path).href, c.label, i, c.id);
      ref.sourceRevision = hash(await readFile(path));
      refs.push(ref);
    }
    return manifest(
      {
        sourceUrl: `urn:local:${this.input.id}`,
        title: this.input.title,
        author: this.input.author,
        language: this.input.language,
        cover: this.input.cover ? pathToFileURL(await this.path(this.input.cover)).href : undefined,
      },
      refs,
    );
  }
  async chapter(ref: ChapterRef): Promise<RawChapter> {
    const item = this.input.chapters.find((c) => c.id === ref.id)!;
    const html = await readFile(await this.path(item.file), 'utf8');
    assert(
      !ref.sourceRevision || ref.sourceRevision === hash(html),
      'File lokal berubah di dalam snapshot; gunakan --refresh.',
      3,
    );
    const $ = load(html);
    assert(
      !$('[data-truncated="true"], [data-preview="true"], .pagination, .page-links').length,
      'Konten lokal terpotong/preview/pagination belum digabung.',
    );
    const selector = item.selector ?? '#chapter-content';
    const content = $(selector);
    assert(
      content.length === 1,
      'Kontainer chapter lokal wajib unik; tetapkan selector pada manifest.',
    );
    return { html: content.html()!, sourceRevision: hash(html) };
  }
  async asset(url: string) {
    assert(url.startsWith('file:'), 'Importer lokal tidak mengakses jaringan.');
    return readFile(await this.path(fileURLToPath(url)));
  }
}
