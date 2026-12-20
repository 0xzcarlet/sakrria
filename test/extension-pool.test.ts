import test from 'node:test';
import a from 'node:assert/strict';
import net from 'node:net';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ExtensionTransport,
  bridgePath,
  WorkerTabClosedError,
} from '../src/modules/browser/extension/transport.js';
import { frame, FrameDecoder } from '../src/modules/browser/extension/protocol.js';
import { temp } from './helpers.js';
test('tab pool accepts env-provided limits above five, reuses tabs and closes only owned tabs', async () => {
  const { WorkerTabs } = await import(
    new URL('../ekstensi/worker-router.js', import.meta.url).href
  );
  const pages = new Map<number, any>([
    [1, { id: 1, url: 'https://sakuranovel.id/series/test/', windowId: 9 }],
    [99, { id: 99, url: 'https://unrelated.example/' }],
  ]);
  let sequence = 100,
    stored: number[] = [88];
  const removed: number[] = [];
  const api = {
    tabs: {
      get: async (id: number) => {
        if (!pages.has(id)) throw new Error('closed');
        return pages.get(id);
      },
      create: async (opts: any) => {
        a.equal(opts.url, 'about:blank');
        a.equal(opts.active, false);
        const page = { id: ++sequence, ...opts };
        pages.set(page.id, page);
        return page;
      },
      remove: async (id: number) => {
        removed.push(id);
        pages.delete(id);
      },
    },
    storage: {
      session: {
        get: async () => ({ sakuraOwnedTabs: stored }),
        set: async (o: any) => {
          stored = o.sakuraOwnedTabs;
        },
      },
    },
    scripting: { executeScript: async () => [] },
  };
  const pool = new WorkerTabs(api);
  await pool.bind(1);
  a.deepEqual(removed, [88]);
  await a.rejects(pool.init(9, 8));
  await pool.init(6, 8);
  a.equal(pool.status().length, 6);
  a.equal(stored.length, 5);
  const second = pool.slot('worker-2').tabId;
  await pool.assign('worker-2', 'job-a', '1');
  a.equal(pool.slot('worker-2').tabId, second);
  a.equal(pool.matches(pool.slot('worker-2'), { jobId: 'job-a', leaseVersion: '1' }), true);
  a.equal(pool.matches(pool.slot('worker-2'), { jobId: 'job-a', leaseVersion: '2' }), false);
  await pool.cancel('worker-2', false);
  await pool.assign('worker-2', 'job-b', '2');
  a.equal(pool.slot('worker-2').tabId, second);
  pages.delete(second);
  await pool.reset('worker-2');
  a.notEqual(pool.slot('worker-2').tabId, second);
  // Closing original tab turns its replacement into a pool-owned tab.
  pages.delete(1);
  await pool.reset('worker-1');
  a.equal(pool.slot('worker-1').created, true);
  await pool.shutdown();
  a.equal(pages.size, 1);
  a.ok(pages.has(99));
  a.deepEqual(stored, []);
  a.ok(!removed.includes(1));
  a.ok(!removed.includes(99));
});
test('native transport routes out-of-order worker responses and rejects mismatched leases', async (t) => {
  const root = await temp(t),
    token = 'f'.repeat(64);
  await writeFile(join(root, 'extension-token'), token);
  let listening!: () => void;
  const ready = new Promise<void>((r) => {
    listening = r;
  });
  const transport = new ExtensionTransport(root, listening);
  const opening = transport.open();
  await ready;
  const peer = net.createConnection(bridgePath(root));
  t.after(async () => {
    peer.destroy();
    await transport.close();
  });
  const decoder = new FrameDecoder();
  const messages: any[] = [];
  peer.on('connect', () => peer.write(frame({ type: 'hello', token })));
  peer.on('data', (chunk) => {
    for (const value of decoder.push(chunk)) {
      const m = value as any;
      if (!m.id) continue;
      messages.push(m);
      if (messages.length === 2) {
        for (const req of [...messages].reverse())
          peer.write(frame({ ...req, ok: true, result: req.workerId }));
      } else if (m.method === 'closed')
        peer.write(frame({ ...m, ok: false, kind: 'tab_closed', code: 130 }));
      else if (m.method === 'wrong')
        peer.write(frame({ ...m, leaseVersion: '999', ok: true, result: 'wrong' }));
    }
  });
  await opening;
  const scope = (id: string) => ({ workerId: id, jobId: `job-${id}`, leaseVersion: '1' });
  a.deepEqual(
    await Promise.all([
      transport.request('snapshot', {}, scope('worker-1')),
      transport.request('snapshot', {}, scope('worker-2')),
    ]),
    ['worker-1', 'worker-2'],
  );
  await a.rejects(transport.request('closed', {}, scope('worker-2')), WorkerTabClosedError);
  await a.rejects(transport.request('wrong', {}, scope('worker-1')), /terputus/);
});

test('extension routes concurrent tabs independently and navigates owned blank tabs without broad tabs permission', async (t) => {
  const previous = (globalThis as any).chrome;
  let popupHandler: any,
    nativeHandler: any,
    disconnectHandler: any,
    sequence = 1;
  const pages = new Map([[1, 'https://sakuranovel.id/series/original/']]);
  const waiting = new Map<number, (value: any) => void>();
  let releaseSnapshot: (() => void) | undefined;
  let snapshotStarted: (() => void) | undefined;
  let holdSnapshot = false;
  let parallelNavigations = 0;
  const navigationReplies: Array<() => void> = [];

  const listeners = { addListener: () => {}, removeListener: () => {} };
  const port = {
    onMessage: {
      addListener: (f: any) => {
        nativeHandler = f;
      },
    },
    onDisconnect: {
      addListener: (f: any) => {
        disconnectHandler = f;
      },
    },
    postMessage: (m: any) => waiting.get(m.id)?.(m),
    disconnect: () => disconnectHandler?.(),
  };
  (globalThis as any).chrome = {
    runtime: {
      id: 'pool-fixture',
      onMessage: {
        addListener: (f: any) => {
          popupHandler = f;
        },
      },
      connectNative: () => port,
    },
    storage: { session: { get: async () => ({}), set: async () => {} } },
    tabs: {
      query: async () => [{ id: 1, url: pages.get(1) }],
      get: async (id: number) => {
        if (!pages.has(id)) throw Error('closed');
        const url = pages.get(id);
        return { id, status: 'complete', ...(url === 'about:blank' ? {} : { url }) };
      },
      create: async (o: any) => {
        const id = ++sequence;
        pages.set(id, o.url);
        return { id };
      },
      update: async (id: number, o: any) => {
        pages.set(id, o.url);
        return { id, url: o.url };
      },
      remove: async (id: number) => {
        pages.delete(id);
      },
      onUpdated: listeners,
      onRemoved: listeners,
    },
    scripting: {
      executeScript: async (o: any) => {
        if (holdSnapshot && o.target.tabId === 1) {
          snapshotStarted?.();
          await new Promise<void>((resolve) => {
            releaseSnapshot = resolve;
          });
        } else if (parallelNavigations < 3) {
          parallelNavigations++;
          await new Promise<void>((resolve) => {
            navigationReplies.push(resolve);
            if (parallelNavigations === 3) navigationReplies.splice(0).forEach((reply) => reply());
          });
        }
        return [
          {
            result: { url: pages.get(o.target.tabId), html: `<main>Tab ${o.target.tabId}</main>` },
          },
        ];
      },
    },
  };
  t.after(() => {
    (globalThis as any).chrome = previous;
  });
  await import(new URL('../ekstensi/background.js', import.meta.url).href + '?fixture=pool');
  const popup = (type: string) =>
    new Promise<any>((resolve) => popupHandler({ type }, { id: 'pool-fixture' }, resolve));
  a.equal((await popup('connect')).connected, true);
  let id = 0;
  const request = (message: any) =>
    new Promise<any>((resolve, reject) => {
      const n = ++id,
        timer = setTimeout(() => reject(Error('extension response timeout')), 1000);
      waiting.set(n, (value) => {
        clearTimeout(timer);
        waiting.delete(n);
        resolve(value);
      });
      nativeHandler({ id: n, ...message });
    });
  a.equal((await request({ method: 'workers:init', params: { count: 3, limit: 8 } })).ok, true);
  for (const n of [1, 2, 3])
    a.equal(
      (
        await request({
          method: 'worker:assign',
          params: { workerId: `worker-${n}`, jobId: `job-${n}`, leaseVersion: '1' },
        })
      ).ok,
      true,
    );
  const responses = await Promise.all(
    [1, 2, 3].map((n) =>
      request({
        method: 'navigate',
        workerId: `worker-${n}`,
        jobId: `job-${n}`,
        leaseVersion: '1',
        params: { url: `https://sakuranovel.id/series/novel-${n}/` },
      }),
    ),
  );
  for (const [i, response] of responses.entries()) {
    a.equal(response.ok, true);
    a.equal(response.result.url, `https://sakuranovel.id/series/novel-${i + 1}/`);
    a.equal(response.workerId, `worker-${i + 1}`);
    a.match(response.result.html, new RegExp(`Tab ${i + 1}`));
  }
  a.equal(parallelNavigations, 3, 'All three workers must navigate before any response finishes');
  // A slow snapshot keeps worker-1's release waiting. Worker-2 must still be
  // assigned its next novel without waiting for that release to complete.
  holdSnapshot = true;
  const entered = new Promise<void>((resolve) => {
    snapshotStarted = resolve;
  });
  const slowSnapshot = request({
    method: 'snapshot',
    workerId: 'worker-1',
    jobId: 'job-1',
    leaseVersion: '1',
  });
  await entered;
  const releasing = request({ method: 'worker:release', params: { workerId: 'worker-1' } });
  const assigned = await request({
    method: 'worker:assign',
    params: { workerId: 'worker-2', jobId: 'job-2', leaseVersion: '2' },
  });
  a.equal(assigned.ok, true, 'Worker-2 assignment must not wait for worker-1');
  holdSnapshot = false;
  releaseSnapshot!();
  await slowSnapshot;
  a.equal((await releasing).ok, true);
  const stale = await request({
    method: 'snapshot',
    workerId: 'worker-2',
    jobId: 'job-2',
    leaseVersion: '0',
  });
  a.equal(stale.kind, 'lease_lost');
  const unknown = await request({
    method: 'snapshot',
    workerId: 'worker-99',
    jobId: 'job-99',
    leaseVersion: '1',
  });
  a.equal(unknown.ok, false);
  a.equal(unknown.kind, 'lease_lost');
  await popup('disconnect');
  a.equal(pages.size, 1);
  a.ok(pages.has(1));
});
