import sharp from 'sharp';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chapterRef, manifest } from '../src/modules/novel/order.js';
import { Checkpoint, collect, prepare } from '../src/app/workflows.js';
import type { Source } from '../src/modules/sources/ports.js';
const jar = process.env.EPUBCHECK_JAR;
if (!jar) throw new Error('Set EPUBCHECK_JAR ke epubcheck.jar resmi (Java 11+).');
const root = await mkdtemp(join(tmpdir(), 'sakura-epubcheck-'));
try {
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'navy' } })
    .png()
    .toBuffer();
  const m = manifest(
    {
      sourceUrl: 'urn:local:epubcheck-synthetic',
      title: 'Buku Sintetis 1.200 Chapter',
      author: 'Penulis Fixture',
      language: 'id',
      cover: 'file:///synthetic/cover.png',
    },
    Array.from({ length: 1200 }, (_, i) =>
      chapterRef(
        `file:///synthetic/chapter-${1199 - i}.html`,
        `Chapter ${1199 - i}`,
        i,
        `c${1199 - i}`,
      ),
    ),
  );
  const source: Source = {
    discover: async () => structuredClone(m),
    chapter: async (c) => ({
      html: `<p>Paragraf orisinal untuk ${c.id}, menguji Unicode 日本語 dan &amp;.</p><p>Paragraf kedua <em>miring</em> dan <strong>tebal</strong>.</p>${c.id === 'c0' ? '<img src="file:///synthetic/image.png" alt="Ilustrasi sintetis" />' : ''}`,
    }),
    asset: async () => image,
  };
  const cp = new Checkpoint(root),
    ready = await prepare(source, root, {}, cp),
    output = await collect(source, root, ready, cp, () => {}, {
      output: join(root, 'synthetic.epub'),
    });
  const result = spawnSync('java', ['-jar', resolve(jar), output, '--failonwarnings'], {
    encoding: 'utf8',
  });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  else console.log('EPUBCheck: 1.200 chapter sintetis; 0 error / 0 warning.');
} finally {
  await rm(root, { recursive: true, force: true });
}
