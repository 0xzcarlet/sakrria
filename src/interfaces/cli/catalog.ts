import { Command, Option, InvalidArgumentError } from 'commander';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { defaultHome } from '../../app/config.js';
import { createBrowserSession, type BrowserOptions } from '../../app/source-factory.js';
import { loadConfiguration, connectDatabase } from '../../modules/catalog/postgres/database.js';
import { migrate, requireSchema } from '../../modules/catalog/postgres/migrate.js';
import { PostgresCatalogRepository } from '../../modules/catalog/postgres/catalog.repository.js';
import { atomicJson } from '../../shared/filesystem.js';
import { CatalogCrawlService } from '../../modules/catalog/crawl.service.js';
import { catalogErrorMessage } from '../../modules/catalog/errors.js';
import { CatalogSyncService } from '../../modules/catalog/sync.service.js';
import { WebpAssets } from '../../modules/catalog/webp-assets.js';
import { SakuraCatalogSource } from '../../modules/sources/sakuranovel/catalog.source.js';
import { SavedPagesBrowser } from '../../modules/sources/saved-pages.browser.js';
import { parseCatalogList } from '../../modules/sources/sakuranovel/catalog-list.js';
import { SakuraSource } from '../../modules/sources/sakuranovel/source.js';
import { sourceUrl } from '../../modules/sources/sakuranovel/url.js';
import type { BrowserSession } from '../../modules/browser/ports.js';
import type { Pool } from 'pg';
import { CheckpointService } from '../../modules/jobs/checkpoint.service.js';
import { FileJobRepository } from '../../modules/storage/filesystem/job.repository.js';
import { acquireLock } from '../../modules/storage/filesystem/process-lock.js';
import { AppError, assert } from '../../shared/errors.js';
interface CatalogOptions extends BrowserOptions {
  dataDir: string;
  storageDir?: string;
  refresh: boolean;
  metadataOnly: boolean;
  limitChapters?: number;
  limitNovels?: number;
}
const positive = (v: string) => {
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < 1)
    throw new InvalidArgumentError('Harus bilangan bulat positif.');
  return Number(v);
};
function options(cmd: Command) {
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
      'Jeda minimum 3000 ms',
      (v: string) => {
        const n = positive(v);
        if (n < 3000) throw new InvalidArgumentError('Minimal 3000 ms.');
        return n;
      },
      3000,
    )
    .option(
      '--asset-host <hostname>',
      'Tambahan host CDN',
      (h: string, all: string[]) => [...all, h],
      [] as string[],
    )
    .option('--refresh', 'Ambil ulang isi chapter yang sudah complete', false)
    .option('--metadata-only', 'Ambil metadata/inventory tanpa isi chapter', false)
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
  options(
    cli
      .command('catalog:sync <url>')
      .description('Simpan satu seri dan isi chapter ke PostgreSQL.'),
  ).action((url: string, opts: CatalogOptions) => execute('sync', url, [], opts));
  options(
    cli
      .command('catalog:crawl [url]')
      .description('Jelajahi daftar novel dan sinkronkan setiap seri ke PostgreSQL.'),
  )
    .option('--limit-novels <n>', 'Batas seri untuk percobaan crawl', positive)
    .action((url: string | undefined, opts: CatalogOptions) =>
      execute('crawl', url ?? 'https://sakuranovel.id/daftar-novel/', [], opts),
    );
  options(
    cli
      .command('catalog:import <series-html> [chapter-html...]')
      .description('Import HTML tersimpan ke PostgreSQL tanpa jaringan.'),
  ).action((file: string, chapters: string[], opts: CatalogOptions) =>
    execute('import', file, chapters, opts),
  );
}
async function execute(
  kind: 'sync' | 'crawl' | 'import',
  input: string,
  files: string[],
  opts: CatalogOptions,
) {
  let pool: Pool | undefined,
    browser: BrowserSession | undefined,
    release: (() => Promise<void>) | undefined;
  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    void browser?.close().catch(() => {});
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    loadConfiguration();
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
    if (kind === 'import') {
      const saved = await SavedPagesBrowser.openFiles([input, ...files]);
      browser = saved;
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
      const checkpoint = new CheckpointService(new FileJobRepository(join(storage, 'job')));
      browser = createBrowserSession(url, home, opts, checkpoint, console.log, abort.signal);
      await browser.open();
    }
    const source = new SakuraCatalogSource(browser, join(storage, 'diagnostics'));
    const assets = new WebpAssets(storage, (u) => source.asset(u));
    const service = new CatalogSyncService(
      new PostgresCatalogRepository(pool),
      source,
      assets,
      console.log,
    );
    if (kind !== 'crawl') {
      const result = await service.sync(url, { ...opts, signal: abort.signal, chapterUrls });
      console.log(
        `[DONE] ${result.status} | Discovered ${result.discovered}; saved ${result.saved}; skipped ${result.skipped}; pending ${result.pending}.`,
      );
      if (kind === 'import')
        console.log(
          '[INFO] Chapter yang HTML-nya belum disertakan tetap pending. Lanjutkan dengan catalog:sync untuk mengambil sisanya.',
        );
      return;
    }
    const reportPath = join(storage, 'crawl-report.json');
    const reader = new SakuraSource(url, browser, join(storage, 'diagnostics'));
    const crawl = new CatalogCrawlService(
      {
        page: (pageUrl) =>
          reader.readPage(pageUrl, 'series', (html) => parseCatalogList(html, pageUrl)),
      },
      service,
      console.log,
      async (report) => {
        await atomicJson(
          join(storage, 'crawl-reports', `${report.startedAt.replace(/[:.]/g, '-')}.json`),
          report,
        );
        await atomicJson(reportPath, report);
      },
    );
    const report = await crawl.run(url, { ...opts, signal: abort.signal });
    console.log(
      `[DONE] ${report.attempted} attempted | ${report.completed} complete | ${report.unchanged} unchanged | ${report.partial} partial | ${report.metadataOnly} metadata-only | ${report.failures.length} failed | ${report.state}`,
    );
    console.log(`[REPORT] ${reportPath}`);
    if (report.failures.length) process.exitCode = 1;
  } catch (error) {
    reportError(error, abort.signal.aborted);
  } finally {
    await browser?.close().catch(() => {});
    await release?.();
    await pool?.end();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
