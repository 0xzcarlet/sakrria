import type { SyncOptions } from './sync.service.js';
import type { SyncResult } from './sync-state.js';
import type { Log } from '../../shared/logging.js';
import { AppError, assert } from '../../shared/errors.js';
import { catalogErrorMessage, fatalCrawlError } from './errors.js';
export interface CrawlReport {
  startedAt: string;
  finishedAt: string | null;
  startUrl: string;
  state: 'running' | 'complete' | 'limited' | 'partial' | 'with_errors' | 'interrupted' | 'failed';
  pages: number;
  attempted: number;
  completed: number;
  unchanged: number;
  partial: number;
  metadataOnly: number;
  savedChapters: number;
  currentSeries?: {
    url: string;
    saved: number;
    skipped: number;
    pending: number;
    needed: number;
    status: string;
  };
  failures: { url: string; error: string; at: string }[];
  fatalError?: string;
}
export interface CrawlOptions extends SyncOptions {
  limitNovels?: number;
}
export class CatalogCrawlService {
  constructor(
    private readonly listing: {
      page(url: string): Promise<{ links: string[]; next: string | null }>;
    },
    private readonly sync: { sync(url: string, options: SyncOptions): Promise<SyncResult> },
    private readonly log: Log,
    private readonly persist: (report: CrawlReport) => Promise<void> = async () => {},
  ) {}
  async run(startUrl: string, options: CrawlOptions = {}): Promise<CrawlReport> {
    const report: CrawlReport = {
      startedAt: new Date().toISOString(),
      finishedAt: null,
      startUrl,
      state: 'running',
      pages: 0,
      attempted: 0,
      completed: 0,
      unchanged: 0,
      partial: 0,
      metadataOnly: 0,
      savedChapters: 0,
      failures: [],
    };
    const seenPages = new Set<string>(),
      seenSeries = new Set<string>();
    let next: string | null = startUrl;
    const check = () => {
      if (options.signal?.aborted) throw new AppError('Crawl diinterupsi.', 130);
    };
    await this.persist(report);
    try {
      while (next) {
        check();
        assert(
          !seenPages.has(next) && seenPages.size < 10000,
          'Pagination katalog berulang/melewati batas; crawl belum lengkap.',
          3,
        );
        seenPages.add(next);
        const page = await this.listing.page(next);
        report.pages++;
        this.log(`[DISCOVERY] ${page.links.length} URL seri pada halaman katalog.`);
        for (const url of page.links) {
          check();
          if (seenSeries.has(url)) continue;
          seenSeries.add(url);
          report.attempted++;
          this.log(`[SERIES START] ${report.attempted} | ${url}`);
          const savedBefore = report.savedChapters;
          report.currentSeries = {
            url,
            saved: 0,
            skipped: 0,
            pending: 0,
            needed: 0,
            status: 'running',
          };
          await this.persist(report);
          try {
            const result = await this.sync.sync(url, {
              ...options,
              onProgress: async (progress) => {
                report.savedChapters = savedBefore + progress.saved;
                report.currentSeries = { url, ...progress, status: 'running' };
                await this.persist(report);
                await options.onProgress?.(progress);
              },
            });
            check();
            report.savedChapters = savedBefore + result.saved;
            report.currentSeries = {
              url,
              saved: result.saved,
              skipped: result.skipped,
              pending: result.pending,
              needed: result.saved + result.remaining,
              status: result.status,
            };
            if (result.status === 'unchanged') report.unchanged++;
            else if (result.status === 'partial') report.partial++;
            else if (result.status === 'metadata_only') report.metadataOnly++;
            else report.completed++;
            this.log(
              `[SERIES ${result.status.toUpperCase()}] ${report.attempted} | saved ${result.saved} | cached ${result.skipped} | pending ${result.pending}`,
            );
          } catch (error) {
            if (fatalCrawlError(error, options.signal)) throw error;
            const message = catalogErrorMessage(error);
            if (report.currentSeries) report.currentSeries.status = 'failed';
            report.failures.push({ url, error: message, at: new Date().toISOString() });
            this.log(`[SERIES FAILED] ${report.attempted} | ${message} | lanjut judul berikutnya.`);
          }
          await this.persist(report);
          if (options.limitNovels && report.attempted >= options.limitNovels) {
            report.state = report.failures.length ? 'with_errors' : 'limited';
            report.finishedAt = new Date().toISOString();
            await this.persist(report);
            return report;
          }
        }
        next = page.next;
      }
      report.state = report.failures.length
        ? 'with_errors'
        : report.partial
          ? 'partial'
          : 'complete';
      report.finishedAt = new Date().toISOString();
      await this.persist(report);
      return report;
    } catch (error) {
      report.state =
        options.signal?.aborted || (error instanceof AppError && error.exitCode === 130)
          ? 'interrupted'
          : 'failed';
      if (report.currentSeries) report.currentSeries.status = report.state;
      report.fatalError = catalogErrorMessage(error);
      report.finishedAt = new Date().toISOString();
      await this.persist(report);
      throw error;
    }
  }
}
