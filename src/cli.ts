#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from 'commander';
import { mkdir, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { AppError, type Manifest, type OrderReview } from './types.js';
import { defaultHome } from './config.js';
import { acquireLock } from './lock.js';
import { sourceUrl, readJson, exists } from './util.js';
import { browserPolicy } from './policy.js';
import { ExtensionBrowser } from './extension-browser.js';
import { ExtensionTransport } from './extension-transport.js';
import { VisibleBrowser } from './browser.js';
import { SakuraSource } from './sources/sakuranovel.js';
import { LocalSource } from './sources/local.js';
import { seriesDir } from './cache.js';
import {
  Checkpoint,
  prepare,
  requireOrder,
  collect,
  offlineBuild,
  status,
  saveManifest,
} from './pipeline.js';
import { inspectOrder } from './inspection.js';
import { approve } from './order.js';
import type { Source } from './sources/source.js';
const cli = new Command()
  .exitOverride()
  .name('sakuranovel-epub')
  .description('Satu seri yang diizinkan menjadi satu EPUB offline.')
  .version('0.1.0');
function command(name: string, description: string) {
  return cli
    .command(name)
    .description(description)
    .option('--data-dir <dir>', 'Direktori data privat', defaultHome())
    .option('-o, --output <path>', 'File EPUB')
    .option('--review <file>', 'Review untuk fingerprint inventory')
    .option('--refresh', 'Snapshot baru, ambil ulang semua chapter', false)
    .option('--epubcheck <jar>', 'Validasi EPUBCheck sebelum publish', process.env.EPUBCHECK_JAR)
    .option('--overwrite', 'Ganti output secara atomik', false)
    .option(
      '--delay-ms <n>',
      'Jeda minimum 3000 ms',
      (v: string) => {
        if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < 3000)
          throw new InvalidArgumentError('Minimal 3000 ms.');
        return Number(v);
      },
      3000,
    )
    .addOption(
      new Option('--browser <mode>', 'Browser pengumpul')
        .choices(['playwright', 'extension'])
        .default('playwright'),
    )
    .option(
      '--asset-host <hostname>',
      'Hostname CDN ilustrasi tambahan (dapat diulang)',
      (host: string, hosts: string[]) => [...hosts, host],
      [] as string[],
    )
    .option('--verbose', 'Log teknis tanpa isi/cookies', false);
}
async function execute(kind: string, input: string, opts: any) {
  const home = resolve(opts.dataDir);
  let release: (() => Promise<void>) | undefined,
    source: Source | undefined,
    checkpoint: Checkpoint | undefined;
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    void source?.close?.().catch(() => {});
  };
  try {
    await mkdir(home, { recursive: true, mode: 0o700 });
    await chmod(home, 0o700);
    release = await acquireLock(join(home, 'process.lock'));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    let url: string;
    if (kind === 'import') {
      source = await LocalSource.open(resolve(input));
      url = (await source.discover()).sourceUrl;
    } else url = sourceUrl(input, true);
    const root = seriesDir(home, url);
    checkpoint = new Checkpoint(root);
    if (kind === 'status') {
      console.log(JSON.stringify(await status(root), null, 2));
      return;
    }
    if (kind === 'build') {
      if (!(await exists(join(root, 'manifest.json'))))
        throw new AppError('Belum ada snapshot lokal untuk build.', 5);
      const m = await readJson<Manifest>(join(root, 'manifest.json'));
      if (opts.review) {
        approve(m, await readJson<OrderReview>(resolve(opts.review)));
        await saveManifest(root, m);
      }
      await offlineBuild(root, m, checkpoint, console.log, opts);
      return;
    }
    await checkpoint.set('PREFLIGHT');
    if (kind !== 'import') {
      const access = browserPolicy(url, opts.assetHost);
      let previous = checkpoint.state;
      const Browser = opts.browser === 'extension' ? ExtensionBrowser : VisibleBrowser;
      const browser = new Browser(
        home,
        access,
        opts.delayMs,
        console.log,
        async (waiting) => {
          if (waiting) {
            previous = checkpoint!.state;
            await checkpoint!.set('WAITING_VERIFICATION');
          } else await checkpoint!.set(previous);
        },
        abort.signal,
      );
      source = new SakuraSource(url, browser, root);
      await browser.open();
    }
    const review = opts.review ? await readJson<OrderReview>(resolve(opts.review)) : undefined;
    const m = await prepare(source!, root, { refresh: opts.refresh, review }, checkpoint);
    if (kind === 'inspect-order' || (kind === 'finish' && m.orderStatus !== 'verified')) {
      if (!(source instanceof SakuraSource))
        throw new AppError('Inspeksi memerlukan adapter SakuraNovel.', 2);
      await inspectOrder(source, root, m, checkpoint, console.log, abort.signal, {
        cacheContent: kind === 'finish',
      });
      source.setReview(m.review);
      if (kind === 'inspect-order') return;
    }
    if (source instanceof SakuraSource) source.setReview(m.review);
    if (kind === 'plan') {
      console.log(
        `[PLAN] ${m.chapters.length} entries | ${m.issues.length} konflik audit | snapshot ${m.discoveredAt}`,
      );
      await requireOrder(root, m, checkpoint);
      return;
    }
    await collect(source!, root, m, checkpoint, console.log, { ...opts, signal: abort.signal });
  } catch (e) {
    const code = abort.signal.aborted ? 130 : e instanceof AppError ? e.exitCode : 1;
    if (checkpoint && !['FAILED', 'BLOCKED', 'PAUSED', 'NEEDS_REVIEW'].includes(checkpoint.state))
      await checkpoint
        .set(
          code === 130 ? 'PAUSED' : code === 4 ? 'BLOCKED' : code === 3 ? 'NEEDS_REVIEW' : 'FAILED',
        )
        .catch(() => {});
    // Do not expose raw browser/network errors, content or signed URLs.
    console.error(
      `[ERROR] ${e instanceof AppError ? e.message : 'Operasi gagal. Periksa input, file, dependency dan akses direktori.'}`,
    );
    process.exitCode = code;
  } finally {
    await source?.close?.().catch(() => {});
    await release?.();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
for (const [kind, description] of [
  ['inspect-order', 'Periksa konflik order melalui metadata next/prev.'],
  ['finish', 'Scan chapter berurutan, validasi order dan buat EPUB.'],
  ['plan', 'Discovery dan audit metadata tanpa collection.'],
  ['run', 'Kumpulkan, resume snapshot, dan buat EPUB.'],
  ['status', 'Periksa cache lokal tanpa jaringan.'],
  ['build', 'Bangun EPUB offline dari cache valid.'],
] as const)
  command(`${kind} <url>`, description).action((url, opts) => execute(kind, url, opts));
command(
  'import <manifest>',
  'Import HTML/XHTML lokal yang berhak digunakan tanpa jaringan.',
).action((file, opts) => execute('import', file, opts));
cli
  .command('extension-check')
  .description('Uji koneksi Chrome extension tanpa membaca halaman atau mengakses jaringan.')
  .option('--data-dir <dir>', 'Direktori native host', defaultHome())
  .action(async (opts) => {
    const home = resolve(opts.dataDir);
    await mkdir(home, { recursive: true, mode: 0o700 });
    let release: (() => Promise<void>) | undefined;
    const abort = new AbortController();
    const bridge = new ExtensionTransport(home, console.log, abort.signal);
    const stop = () => abort.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      release = await acquireLock(join(home, 'process.lock'));
      await bridge.open();
      const result = await bridge.request('ping');
      if (result?.version !== 1) throw new AppError('Versi ekstensi tidak cocok.', 2);
      console.log('[OK] Native Messaging terhubung. Tidak ada konten halaman diambil.');
    } catch (e) {
      console.error(e instanceof AppError ? e.message : 'Koneksi ekstensi gagal.');
      process.exitCode = e instanceof AppError ? e.exitCode : 1;
    } finally {
      await bridge.close();
      await release?.();
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  });
try {
  await cli.parseAsync();
} catch (e: any) {
  process.exitCode = e?.exitCode === 0 ? 0 : 2;
}
