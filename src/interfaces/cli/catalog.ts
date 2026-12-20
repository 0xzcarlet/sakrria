import { Command, Option, InvalidArgumentError } from 'commander';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { defaultHome } from '../../app/config.js';
import { executeCatalogRun, summarizeCatalogRun } from '../../app/catalog-run.js';
import type { BrowserOptions } from '../../app/source-factory.js';
import { loadConfiguration, connectDatabase } from '../../modules/catalog/postgres/database.js';
import { migrate, requireSchema } from '../../modules/catalog/postgres/migrate.js';
import { PostgresCrawlQueue } from '../../modules/catalog/postgres/queue.repository.js';
import { workerConfiguration } from '../../modules/catalog/worker-config.js';
import { catalogErrorMessage } from '../../modules/catalog/errors.js';
import { SavedPagesBrowser } from '../../modules/sources/saved-pages.browser.js';
import { sourceUrl } from '../../modules/sources/sakuranovel/url.js';
import type { Pool } from 'pg';
import { acquireLock } from '../../modules/storage/filesystem/process-lock.js';
import { AppError, assert } from '../../shared/errors.js';
import { assetStorageConfig } from '../../modules/storage/r2/config.js';
import { R2Publisher } from '../../modules/storage/r2/publisher.js';
import { publishExistingCovers } from '../../app/publish-covers.js';
interface CatalogOptions extends BrowserOptions {
  dataDir: string;
  storageDir?: string;
  refresh: boolean;
  metadataOnly: boolean;
  limitChapters?: number;
  limitNovels?: number;
  workers?: number;
  newRun?: boolean;
  resume?: boolean;
}
const positive = (v: string) => {
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < 1)
    throw new InvalidArgumentError('Harus bilangan bulat positif.');
  return Number(v);
};
function options(cmd: Command, immediate = false, defaultDelay = immediate ? 0 : 3000) {
  return cmd
    .option('--data-dir <dir>', 'Direktori bridge Chrome', defaultHome())
    .option('--storage-dir <dir>', 'Override CATALOG_STORAGE_DIR untuk file WebP')
    .addOption(
      new Option('--browser <mode>', 'Adapter browser')
        .choices(['extension', 'playwright'])
        .default('extension'),
    )
    .option(
      '--delay-ms <n>',
      immediate ? 'Jeda opsional per worker dalam ms' : 'Jeda minimum 3000 ms per worker',
      (v: string) => {
        if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)))
          throw new InvalidArgumentError('Harus bilangan bulat nonnegatif.');
        const n = Number(v);
        if (!immediate && n < 3000) throw new InvalidArgumentError('Minimal 3000 ms.');
        return n;
      },
      defaultDelay,
    )
    .option(
      '--asset-host <hostname>',
      'Tambahan host CDN',
      (h: string, all: string[]) => [...all, h],
      [] as string[],
    )
    .option('--refresh', 'Ambil ulang isi chapter yang sudah complete', false)
    .option('--metadata-only', 'Ambil metadata/inventory tanpa isi chapter', false)
    .option('--resume', 'Lanjutkan sesi sebelumnya beserta opsi dan antreannya', false)
    .option('--new-run', 'Ganti run tidak aktif yang belum selesai', false)
    .option(
      '--limit-chapters <n>',
      'Batas chapter baru/refresh per seri untuk percobaan',
      positive,
    );
}
function reportError(error: unknown, aborted = false) {
  const message = catalogErrorMessage(error);
  console.error(
    `[ERROR] ${aborted ? 'Proses dihentikan; data chapter yang sudah complete tersimpan.' : message}`,
  );
  process.exitCode = aborted ? 130 : error instanceof AppError ? error.exitCode : 1;
}
export function registerCatalogCommands(cli: Command) {
  for (const kind of ['check', 'migrate'] as const)
    cli
      .command(`db:${kind}`)
      .description(
        kind === 'check' ? 'Periksa koneksi PostgreSQL.' : 'Pasang migrasi database katalog.',
      )
      .action(async () => {
        let pool: Pool | undefined;
        try {
          loadConfiguration();
          pool = await connectDatabase();
          if (kind === 'migrate') {
            await migrate(pool);
            console.log('[OK] Migrasi katalog selesai.');
          } else {
            await pool.query('SELECT 1');
            console.log('[OK] PostgreSQL terhubung.');
          }
        } catch (error) {
          reportError(error);
        } finally {
          await pool?.end();
        }
      });
  cli
    .command('catalog:upload-covers')
    .description(
      'Upload/verifikasi cover yang sudah tersimpan ke R2, tanpa Chrome atau scraping ulang.',
    )
    .option('--data-dir <dir>', 'Direktori process lock', defaultHome())
    .option('--storage-dir <dir>', 'Override CATALOG_STORAGE_DIR')
    .option('--limit <n>', 'Batas cover unik untuk percobaan', positive)
    .action(async (opts: { dataDir: string; storageDir?: string; limit?: number }) => {
      let pool: Pool | undefined,
        publisher: R2Publisher | undefined,
        release: (() => Promise<void>) | undefined;
      const abort = new AbortController();
      const stop = () => abort.abort();
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      try {
        loadConfiguration();
        const config = assetStorageConfig();
        assert(config.mode === 'r2', 'Atur CATALOG_ASSET_STORAGE=r2 untuk upload cover.');
        pool = await connectDatabase();
        await requireSchema(pool);
        const home = resolve(opts.dataDir);
        await mkdir(home, { recursive: true, mode: 0o700 });
        release = await acquireLock(join(home, 'process.lock'));
        publisher = new R2Publisher(config);
        const result = await publishExistingCovers(
          pool,
          resolve(
            opts.storageDir ?? process.env.CATALOG_STORAGE_DIR ?? '.sakuranovel-epub/catalog',
          ),
          publisher,
          console.log,
          abort.signal,
          opts.limit,
        );
        console.log(`[DONE] ${result.processed} cover siap; ${result.missing} file hilang/rusak.`);
        if (result.missing) process.exitCode = 1;
      } catch (error) {
        reportError(error, abort.signal.aborted);
      } finally {
        publisher?.close();
        await release?.();
        await pool?.end();
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
      }
    });
  options(
    cli
      .command('catalog:sync <url>')
      .description('Simpan satu seri dan isi chapter ke PostgreSQL.'),
  ).action((url: string, opts: CatalogOptions) => execute('sync', url, [], opts));
  options(
    cli
      .command('catalog:crawl [url]')
      .description('Jelajahi daftar novel dan sinkronkan setiap seri ke PostgreSQL.'),
    true,
    10,
  )
    .option('--workers <n>', 'Jumlah worker, maksimal CATALOG_MAX_WORKERS', positive, 1)
    .option('--limit-novels <n>', 'Batas seri untuk percobaan crawl', positive)
    .action((url: string | undefined, opts: CatalogOptions) =>
      execute('crawl', url ?? 'https://sakuranovel.id/daftar-novel/', [], opts),
    );
  options(
    cli
      .command('catalog:sync-empty')
      .description('Isi chapter kosong dari URL database melalui extension (default 3 worker).'),
    true,
  )
    .option('--workers <n>', 'Jumlah worker extension, maksimal CATALOG_MAX_WORKERS', positive, 3)
    .action((opts: CatalogOptions) => execute('empty', 'https://sakuranovel.id/', [], opts));
  cli
    .command('catalog:clean-session')
    .description(
      'Bersihkan sesi antrean SakuraNovel yang tidak aktif; chapter tersimpan tetap aman.',
    )
    .action(async () => {
      let pool: Pool | undefined;
      try {
        loadConfiguration();
        pool = await connectDatabase();
        await requireSchema(pool);
        const result = await new PostgresCrawlQueue(pool).cleanSession('sakuranovel');
        console.log(
          result
            ? `[OK] Sesi ${result.runId} dibersihkan | ${result.cancelledJobs} job dibatalkan. Data novel/chapter tetap tersimpan.`
            : '[OK] Tidak ada sesi yang perlu dibersihkan.',
        );
        console.log('[NEXT] Jalankan npm run catalog:sync-empty.');
      } catch (error) {
        reportError(error);
      } finally {
        await pool?.end();
      }
    });
  cli
    .command('catalog:status')
    .description('Lihat progres antrean tanpa Chrome.')
    .option('--run <id>', 'ID run')
    .action(async (opts: { run?: string }) => {
      let pool: Pool | undefined;
      try {
        loadConfiguration();
        pool = await connectDatabase();
        await requireSchema(pool);
        console.log(JSON.stringify(await new PostgresCrawlQueue(pool).status(opts.run), null, 2));
      } catch (error) {
        reportError(error);
      } finally {
        await pool?.end();
      }
    });
  options(
    cli
      .command('catalog:import <series-html> [chapter-html...]')
      .description('Import HTML tersimpan ke PostgreSQL tanpa jaringan.'),
  ).action((file: string, chapters: string[], opts: CatalogOptions) =>
    execute('import', file, chapters, opts),
  );
}
async function execute(
  kind: 'sync' | 'crawl' | 'import' | 'empty',
  input: string,
  files: string[],
  opts: CatalogOptions,
) {
  let pool: Pool | undefined, release: (() => Promise<void>) | undefined;
  const abort = new AbortController();
  const stop = () => {
    if (abort.signal.aborted) return;
    console.log('[STOP] Menghentikan worker dan melepas lease; tunggu sampai proses selesai.');
    abort.abort();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    loadConfiguration();
    assert(
      !opts.resume || (!opts.newRun && (kind === 'crawl' || kind === 'empty')),
      '--resume untuk crawl/sync-empty dan tidak digabung --new-run.',
    );
    assert(
      kind !== 'empty' || opts.browser === 'extension',
      'Sync chapter kosong menggunakan --browser extension.',
    );
    assert(
      kind !== 'empty' || (!opts.refresh && !opts.metadataOnly),
      'Sync chapter kosong tidak memakai --refresh atau --metadata-only.',
    );
    const config = workerConfiguration(
      kind === 'crawl' || kind === 'empty' ? (opts.workers ?? 1) : 1,
    );
    assert(
      kind !== 'crawl' || opts.browser === 'extension' || config.workers === 1,
      'Playwright hanya mendukung satu worker.',
    );
    pool = await connectDatabase();
    await requireSchema(pool);
    const home = resolve(opts.dataDir),
      storage = resolve(
        opts.storageDir ?? process.env.CATALOG_STORAGE_DIR ?? '.sakuranovel-epub/catalog',
      );
    await mkdir(home, { recursive: true, mode: 0o700 });
    release = await acquireLock(join(home, 'process.lock'));
    let url: string;
    let chapterUrls: Set<string> | undefined;
    let savedBrowser: SavedPagesBrowser | undefined;
    if (kind === 'import') {
      const saved = await SavedPagesBrowser.openFiles([input, ...files]);
      savedBrowser = saved;
      url =
        [...saved.pages.keys()].find((u) => /^\/series\/[a-z0-9-]+\/$/.test(new URL(u).pathname)) ??
        '';
      assert(url, 'File pertama harus halaman seri.');
      chapterUrls = new Set([...saved.pages.keys()].filter((u) => u !== url));
    } else {
      url = sourceUrl(input, kind === 'sync');
      if (kind === 'crawl')
        assert(
          /^\/daftar-novel\/(?:page\/\d+\/)?$/.test(new URL(url).pathname),
          'Gunakan halaman katalog /daftar-novel/ atau pagination-nya.',
        );
    }
    const status = await executeCatalogRun({
      kind,
      url,
      home,
      storage,
      pool,
      options: {
        ...opts,
        workers: config.workers,
        maxWorkers: config.maxWorkers,
        maxConcurrentRequests: config.maxConcurrentRequests,
        chapterUrls,
      },
      signal: abort.signal,
      log: console.log,
      savedBrowser,
    });
    summarizeCatalogRun(status, console.log);
    if (status.state === 'with_errors') process.exitCode = 1;
  } catch (error) {
    reportError(error, abort.signal.aborted);
  } finally {
    await release?.();
    await pool?.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
