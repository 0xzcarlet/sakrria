import { strToU8, zipSync } from 'fflate';
import { mkdir, writeFile, readFile, rename, link, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChapterCache, Manifest } from './types.js';
import { assert, safeTitle, xml } from './util.js';
import { ordered, validateManifest } from './order.js';
import { validateCache } from './cache.js';
import { assetBytes } from './assets.js';
import { validateEpub } from './validate.js';
const doc = (title: string, body: string, lang: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${xml(lang)}" xml:lang="${xml(lang)}"><head><title>${xml(title)}</title><link href="style.css" rel="stylesheet" type="text/css" /></head><body>${body}</body></html>`;
export const chapterName = (i: number) => `chapter-${String(i + 1).padStart(6, '0')}.xhtml`;
export function outputPath(m: Manifest, output?: string) {
  const gap = m.sourceCompleteness === 'confirmed_gaps';
  let path = output ?? `output/${safeTitle(m.title)}${gap ? '-source-incomplete' : ''}.epub`;
  assert(/\.epub$/i.test(path), 'Output wajib berekstensi .epub.');
  if (gap && !/-source-incomplete\.epub$/i.test(path))
    path = path.slice(0, -5) + '-source-incomplete.epub';
  return resolve(path);
}
export async function buildEpub(
  m: Manifest,
  caches: ChapterCache[],
  root: string,
  cover?: import('./types.js').Asset,
) {
  validateManifest(m);
  const chapters = ordered(m);
  assert(caches.length === chapters.length, 'Jumlah chapter tidak lengkap.', 5);
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml" /></rootfiles></container>',
    ),
    'OEBPS/style.css': strToU8(
      'body{line-height:1.5;margin:5%;overflow-wrap:break-word}p{margin:.7em 0}img{max-width:100%;height:auto}h1,h2,h3{page-break-after:avoid}pre{white-space:pre-wrap}hr{width:35%}',
    ),
  };
  const items = [
    '<item id="css" href="style.css" media-type="text/css" />',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '<item id="title" href="title.xhtml" media-type="application/xhtml+xml" />',
  ];
  const spine = ['<itemref idref="title" />', '<itemref idref="nav" />'];
  const toc: string[] = [];
  const assets = new Map<string, import('./types.js').Asset>();
  if (cover) assets.set(cover.path, cover);
  const gap =
    m.sourceCompleteness === 'confirmed_gaps'
      ? `<section><h2>Sumber tidak lengkap</h2><p>Gap berikut dikonfirmasi berasal dari sumber. Buku ini tidak mengklaim seri lengkap.</p><ul>${m.review!.acceptedSourceGaps.map((g) => `<li>${xml(g.label)}: ${xml(g.evidence)}</li>`).join('')}</ul></section>`
      : '';
  files['OEBPS/title.xhtml'] = strToU8(
    doc(
      m.title,
      `<h1>${xml(m.title)}</h1>${m.author ? `<p>${xml(m.author)}</p>` : ''}${cover ? `<p><img src="${cover.path}" alt="Cover" /></p>` : ''}<p>Sumber: ${xml(m.sourceUrl)}</p><p>Snapshot: ${xml(m.discoveredAt)}. Konsisten dengan inventory tersedia; bukan jaminan kelengkapan karya atau versi situs terkini.</p>${gap}`,
      m.language,
    ),
  );
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i]!,
      cache = caches[i]!;
    await validateCache(root, m, c, cache);
    const name = chapterName(i);
    files[`OEBPS/${name}`] = strToU8(
      doc(c.rawLabel, `<h1>${xml(c.rawLabel)}</h1>${cache.content}`, m.language),
    );
    items.push(`<item id="c${i}" href="${name}" media-type="application/xhtml+xml" />`);
    spine.push(`<itemref idref="c${i}" />`);
    toc.push(`<li><a href="${name}">${xml(c.rawLabel)}</a></li>`);
    for (const a of cache.assets) assets.set(a.path, a);
  }
  let index = 0;
  for (const a of assets.values()) {
    files[`OEBPS/${a.path}`] = await assetBytes(root, a);
    items.push(
      `<item id="a${index++}" href="${a.path}" media-type="${a.mime}"${cover?.path === a.path ? ' properties="cover-image"' : ''} />`,
    );
  }
  files['OEBPS/nav.xhtml'] = strToU8(
    doc(
      'Daftar isi',
      `<nav epub:type="toc" id="toc"><h1>Daftar isi</h1><ol>${toc.join('')}</ol></nav>`,
      m.language,
    ),
  );
  files['OEBPS/package.opf'] = strToU8(
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${xml(m.language)}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:sakuranovel-epub:${m.seriesId}</dc:identifier><dc:title>${xml(m.title)}</dc:title>${m.author ? `<dc:creator>${xml(m.author)}</dc:creator>` : ''}<dc:language>${xml(m.language)}</dc:language><dc:source>${xml(m.sourceUrl)}</dc:source><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}</meta></metadata><manifest>${items.join('')}</manifest><spine>${spine.join('')}</spine></package>`,
  );
  const bytes = zipSync(
    {
      mimetype: [files.mimetype!, { level: 0 }],
      ...Object.fromEntries(Object.entries(files).filter(([n]) => n !== 'mimetype')),
    },
    { level: 6 },
  );
  validateEpub(
    bytes,
    chapters.map((_, i) => chapterName(i)),
  );
  return bytes;
}
export async function publishEpub(output: string, bytes: Uint8Array, overwrite = false) {
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  const temp = `${output}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    validateEpub(await readFile(temp));
    if (overwrite) await rename(temp, output);
    else await link(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
}
