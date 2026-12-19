import test from 'node:test';
import a from 'node:assert/strict';
import {
  waitForPage,
  pageState,
  type VerificationPage,
} from '../src/modules/browser/verification.js';
import { AppError } from '../src/shared/errors.js';
const url = 'https://sakuranovel.id/synthetic/';
for (const stage of ['discovery', 'collection'])
  test(`AC07 ${stage}: challenge pauses with no navigation then resumes same identity`, async () => {
    const pages = [
      '<title>Just a moment</title>',
      '<div data-human-verification>Human verification</div>',
      '<main id="ready">Ready</main>',
    ];
    let i = 0,
      waiting = 0,
      resume = 0;
    const p: VerificationPage = {
      content: async () => pages[i]!,
      url: () => url,
      isClosed: () => false,
    };
    const html = await waitForPage(
      p,
      url,
      (h) => h.includes('id="ready"'),
      async () => {
        waiting++;
      },
      async () => {
        resume++;
      },
      async () => {
        i++;
      },
    );
    a.match(html, /Ready/);
    a.equal(i, 2);
    a.equal(waiting, 1);
    a.equal(resume, 1);
    a.equal('goto' in p, false);
  });
test('AC08 explicit denial / verification failure stops without retry', async () => {
  for (const html of ['<p>Automation is prohibited</p>', '<p>Verification failed</p>']) {
    a.equal(pageState(html), 'denied');
    await a.rejects(
      waitForPage(
        { content: async () => html, url: () => url, isClosed: () => false },
        url,
        () => true,
        async () => {},
        async () => {},
      ),
      (e) => e instanceof AppError && e.exitCode === 4,
    );
  }
});
test('AC10 closed browser and interruption preserve safe stop; wrong target cannot resume', async () => {
  await a.rejects(
    waitForPage(
      { content: async () => '', url: () => url, isClosed: () => true },
      url,
      () => true,
      async () => {},
      async () => {},
    ),
    /ditutup/,
  );
  await a.rejects(
    waitForPage(
      {
        content: async () => '<main>Ready</main>',
        url: () => url + 'wrong',
        isClosed: () => false,
      },
      url,
      () => true,
      async () => {},
      async () => {},
    ),
    /Identitas/,
  );
});

test('verification waits through partial DOM and resumes only when ready', async () => {
  const pages = [
    '<title>Just a moment</title>',
    '<title>Loading</title><main></main>',
    '<main id="ready">Ready</main>',
  ];
  let i = 0,
    resumed = false;
  await waitForPage(
    { content: async () => pages[i]!, url: () => url, isClosed: () => false },
    url,
    (h) => h.includes('id="ready"'),
    async () => {},
    async () => {
      resumed = true;
    },
    async () => {
      i++;
    },
  );
  a.ok(resumed);
  a.equal(i, 2);
});
