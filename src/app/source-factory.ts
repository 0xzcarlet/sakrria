import { browserPolicy } from '../modules/browser/policy.js';
import { ExtensionBrowser } from '../modules/browser/extension/extension.browser.js';
import { VisibleBrowser } from '../modules/browser/playwright.browser.js';
import { SakuraSource } from '../modules/sources/sakuranovel/source.js';
import type { JobCheckpoint } from '../modules/jobs/ports.js';
import type { Log } from '../shared/logging.js';
export interface BrowserOptions {
  browser: 'extension' | 'playwright';
  delayMs: number;
  assetHost: string[];
}
/** Infrastructure composition for the website adapter. The caller owns close(). */
export async function openWebsiteSource(
  url: string,
  home: string,
  root: string,
  options: BrowserOptions,
  checkpoint: JobCheckpoint,
  log: Log,
  signal: AbortSignal,
) {
  const browser = createBrowserSession(url, home, options, checkpoint, log, signal);
  const source = new SakuraSource(url, browser, root);
  try {
    await browser.open();
    return source;
  } catch (error) {
    await source.close().catch(() => {});
    throw error;
  }
}

export function createBrowserSession(
  url: string,
  home: string,
  options: BrowserOptions,
  checkpoint: JobCheckpoint,
  log: Log,
  signal: AbortSignal,
) {
  const access = browserPolicy(url, options.assetHost);
  access.minDelayMs = Math.min(access.minDelayMs, options.delayMs);
  let previous = checkpoint.state;
  const Browser = options.browser === 'extension' ? ExtensionBrowser : VisibleBrowser;
  const browser = new Browser(
    home,
    access,
    options.delayMs,
    log,
    async (waiting) => {
      if (waiting) {
        previous = checkpoint.state;
        await checkpoint.set('WAITING_VERIFICATION');
      } else await checkpoint.set(previous);
    },
    signal,
  );
  return browser;
}
