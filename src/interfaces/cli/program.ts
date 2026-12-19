#!/usr/bin/env node
import { registerCatalogCommands } from './catalog.js';
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { mkdir, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { AppError } from '../../shared/errors.js';
import type { OrderReview } from '../../modules/novel/models.js';
import { defaultHome } from '../../app/config.js';
import { acquireLock } from '../../modules/storage/filesystem/process-lock.js';
import { sourceUrl } from '../../modules/sources/sakuranovel/url.js';
import { readJson } from '../../shared/filesystem.js';
import { ExtensionTransport } from '../../modules/browser/extension/transport.js';
import { LocalSource } from '../../modules/sources/local/source.js';
import { seriesDir } from '../../modules/storage/filesystem/chapter-cache.js';
import { createFileServices } from '../../app/composition.js';
import {
  NovelWorkflow,
  type NovelCommand,
  type WorkflowOptions,
} from '../../app/novel-workflow.js';
import { openWebsiteSource, type BrowserOptions } from '../../app/source-factory.js';
import type { JobCheckpoint } from '../../modules/jobs/ports.js';
import type { Source } from '../../modules/sources/ports.js';
interface CliOptions extends BrowserOptions, Omit<WorkflowOptions, 'review'> {
  dataDir: string;
  review?: string;
}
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
async function execute(kind: NovelCommand, input: string, opts: CliOptions) {
  const home = resolve(opts.dataDir);
  let release: (() => Promise<void>) | undefined,
    source: Source | undefined,
    checkpoint: JobCheckpoint | undefined;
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
    const services = createFileServices(root);
    checkpoint = services.checkpoint;
    if (!['status', 'build'].includes(kind)) {
      await checkpoint.set('PREFLIGHT');
      if (kind !== 'import')
        source = await openWebsiteSource(
          url,
          home,
          root,
          opts,
          checkpoint,
          console.log,
          abort.signal,
        );
    }
    const review = opts.review ? await readJson<OrderReview>(resolve(opts.review)) : undefined;
    await new NovelWorkflow(services, console.log).run(
      kind,
      source,
      { ...opts, review },
      abort.signal,
    );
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
registerCatalogCommands(cli);
try {
  await cli.parseAsync();
} catch (e: unknown) {
  process.exitCode = e instanceof CommanderError && e.exitCode === 0 ? 0 : 2;
}
