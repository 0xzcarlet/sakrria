import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { waitForPage } from '../src/modules/browser/verification.js';
const root = await mkdtemp(join(tmpdir(), 'sakura-browser-fixture-'));
const context = await chromium.launchPersistentContext(root, {
  channel: 'chrome',
  headless: false,
  serviceWorkers: 'block',
});
try {
  const page = context.pages()[0] ?? (await context.newPage());
  let requests = 0;
  await context.route('**/*', async (route) => {
    requests++;
    assert.equal(new URL(route.request().url()).hostname, 'fixture.invalid');
    await route.fulfill({
      contentType: 'text/html',
      body: '<title>Human verification fixture</title><div data-human-verification>Human verification sintetis — bukan CAPTCHA produksi</div><button id="manual">Selesaikan simulasi</button><script>document.getElementById("manual").onclick=()=>{document.title="Ready";document.body.innerHTML="<main id=ready>Konten sintetis yang diizinkan.</main>"}</script>',
    });
  });
  for (const stage of ['discovery', 'collection']) {
    const target = `https://fixture.invalid/${stage}`;
    await page.goto(target);
    let waiting = false,
      resumed = false;
    const pending = waitForPage(
      page,
      target,
      (h) => h.includes('id="ready"'),
      async () => {
        waiting = true;
      },
      async () => {
        resumed = true;
      },
    );
    // Only the synthetic fixture button is clicked by this test. Never a production challenge.
    while (!waiting) await new Promise((r) => setTimeout(r, 20));
    const before = requests;
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(requests, before, 'Tidak boleh ada request selama WAITING_VERIFICATION');
    await page.locator('#manual').click();
    await pending;
    assert.ok(resumed);
    assert.equal(requests, before);
    console.log(`PASS headed browser fixture: ${stage}; waiting/resume tanpa request tambahan.`);
  }
  const closedTarget = 'https://fixture.invalid/closed';
  await page.goto(closedTarget);
  let paused = false;
  const stopped = waitForPage(
    page,
    closedTarget,
    () => false,
    async () => {
      paused = true;
    },
    async () => {},
  );
  while (!paused) await new Promise((r) => setTimeout(r, 20));
  await page.close();
  await assert.rejects(stopped, /Browser ditutup/);
  console.log('PASS real browser close produces safe stop.');
  console.log(
    `PASS ${requests} document requests seluruhnya diintersep lokal; tidak ada akses live.`,
  );
} finally {
  await context.close();
  await rm(root, { recursive: true, force: true });
}
