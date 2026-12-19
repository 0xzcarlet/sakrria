import { unzipSync, strFromU8 } from 'fflate';
import { XMLValidator } from 'fast-xml-parser';
import { load } from 'cheerio';
import { posix } from 'node:path';
import { assert } from '../../shared/errors.js';
export function validateEpub(bytes: Uint8Array, expected?: string[]) {
  assert(bytes.length > 30, 'ZIP terlalu pendek.', 5);
  const h = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert(
    h.getUint32(0, true) === 0x04034b50 &&
      h.getUint16(8, true) === 0 &&
      h.getUint16(28, true) === 0 &&
      strFromU8(bytes.slice(30, 38)) === 'mimetype',
    'mimetype harus pertama dan stored tanpa extra.',
    5,
  );
  const files = unzipSync(bytes);
  assert(strFromU8(files.mimetype!) === 'application/epub+zip', 'Mimetype tidak valid.', 5);
  assert(files['META-INF/container.xml'] && files['OEBPS/package.opf'], 'Package hilang.', 5);
  for (const [name, data] of Object.entries(files)) {
    assert(!name.startsWith('/') && !name.split('/').includes('..'), 'Path ZIP tidak aman.', 5);
    if (!/\.(xhtml|xml|opf)$/.test(name)) continue;
    const text = strFromU8(data);
    assert(
      !/<!DOCTYPE|<!ENTITY/i.test(text) && XMLValidator.validate(text) === true,
      `XML tidak valid: ${name}`,
      5,
    );
    const $ = load(text, { xml: true });
    const ids = new Set<string>();
    for (const el of $('[id]').toArray()) {
      const id = $(el).attr('id')!;
      assert(!ids.has(id), 'ID XML ganda.', 5);
      ids.add(id);
    }
    for (const el of $('[href],[src],[full-path]').toArray()) {
      const attr =
        $(el).attr('src') !== undefined
          ? 'src'
          : $(el).attr('href') !== undefined
            ? 'href'
            : 'full-path';
      const value = $(el).attr(attr)!;
      assert(!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(value), 'Referensi eksternal tidak diizinkan.', 5);
      const [path, fragment] = value.split('#');
      const target =
        attr === 'full-path'
          ? path!
          : posix.normalize(posix.join(posix.dirname(name), path || posix.basename(name)));
      assert(files[target], `Referensi hilang: ${target}`, 5);
      if (fragment) {
        const dest = load(strFromU8(files[target]!), { xml: true });
        assert(
          dest('[id]')
            .toArray()
            .some((e) => dest(e).attr('id') === fragment),
          'Fragment referensi hilang.',
          5,
        );
      }
    }
    assert(!$('script,iframe,form').length, 'Konten EPUB tidak aman.', 5);
  }
  const $ = load(strFromU8(files['OEBPS/package.opf']!), { xml: true });
  assert(
    $('package').attr('version') === '3.0' && $('metadata > dc\\:identifier').length === 1,
    'Metadata EPUB tidak valid.',
    5,
  );
  const items = new Map<string, string>();
  for (const el of $('manifest > item').toArray())
    items.set($(el).attr('id')!, $(el).attr('href')!);
  const spine = $('spine > itemref')
    .toArray()
    .map((e) => {
      const name = items.get($(e).attr('idref')!);
      assert(name, 'Spine idref tidak ditemukan.', 5);
      return name;
    });
  const nav = load(strFromU8(files['OEBPS/nav.xhtml']!), { xml: true });
  const toc = nav('nav > ol > li > a')
    .toArray()
    .map((e) => nav(e).attr('href')!);
  const chapters = spine.filter((n) => /^chapter-/.test(n));
  assert(JSON.stringify(chapters) === JSON.stringify(toc), 'Urutan nav/spine berbeda.', 5);
  if (expected)
    assert(
      JSON.stringify(chapters) === JSON.stringify(expected),
      'Urutan manifest/spine berbeda.',
      5,
    );
  assert(
    Object.keys(files).filter((n) => /^OEBPS\/chapter-.*\.xhtml$/.test(n)).length ===
      chapters.length,
    'Jumlah file chapter tidak cocok.',
    5,
  );
  return files;
}
