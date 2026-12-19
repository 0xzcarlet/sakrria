import test from 'node:test';
import a from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { writeFile, stat, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { FrameDecoder, frame, MAX_FRAME } from '../src/modules/browser/extension/protocol.js';
import { ExtensionTransport, bridgePath } from '../src/modules/browser/extension/transport.js';
import { ExtensionBrowser } from '../src/modules/browser/extension/extension.browser.js';
import type { BrowserPolicy } from '../src/modules/browser/policy.js';
import { temp } from './helpers.js';
const silent = () => {};
test('native framing handles split UTF-8, multiple frames, malformed sizes and JSON', () => {
  const d = new FrameDecoder(),
    packet = Buffer.concat([frame({ html: '日本語 é' }), frame({ ok: true })]);
  const out: unknown[] = [];
  for (const byte of packet) out.push(...d.push(Buffer.from([byte])));
  a.deepEqual(out, [{ html: '日本語 é' }, { ok: true }]);
  const huge = Buffer.alloc(4);
  huge.writeUInt32LE(MAX_FRAME + 1);
  a.throws(() => new FrameDecoder().push(huge), /Ukuran/);
  a.throws(() => new FrameDecoder().push(Buffer.from([1, 0, 0, 0, 123])), /JSON/);
});
test('real native host bridges Chrome stdio frames and local CLI; disconnect rejects pending work', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Unix native host transport');
    return;
  }
  const root = await temp(t);
  await writeFile(join(root, 'extension-token'), 'a'.repeat(64));
  let listening!: () => void;
  const ready = new Promise<void>((r) => (listening = r));
  const bridge = new ExtensionTransport(root, () => listening());
  const opening = bridge.open();
  await ready;
  const child = spawn(process.execPath, ['--import', 'tsx', resolve('src/native-host.ts'), root], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(async () => {
    child.kill();
    await bridge.close();
  });
  const decoder = new FrameDecoder();
  const messages: any[] = [];
  child.stdout.on('data', (chunk) => {
    for (const m of decoder.push(chunk)) {
      const message = m as any;
      messages.push(message);
      if (message.method === 'rate-limit')
        child.stdin.write(frame({ id: message.id, ok: false, status: 429, retryAfter: '70' }));
      if (message.method === 'ping') {
        const bytes = frame({
          id: message.id,
          ok: true,
          result: { version: 1, unicode: '日本語' },
        });
        child.stdin.write(bytes.subarray(0, 3));
        child.stdin.write(bytes.subarray(3));
      }
    }
  });
  await opening;
  const result = await bridge.request('ping');
  a.equal(result.unicode, '日本語');
  await a.rejects(
    bridge.request('rate-limit'),
    (error: any) => error.retryable === true && error.retryAfter === 70000,
  );
  a.ok(messages.some((m) => m.type === 'ready'));
  a.equal((await stat(bridgePath(root))).mode & 0o777, 0o600);
  const pending = bridge.request('snapshot');
  const failure = a.rejects(pending, /terputus/);
  child.stdin.end();
  await failure;
});
test('wrong bridge token rejected; closing an unopened bridge preserves another socket', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Unix transport');
    return;
  }
  const root = await temp(t);
  await writeFile(join(root, 'extension-token'), 'b'.repeat(64));
  let listening!: () => void;
  const ready = new Promise<void>((r) => (listening = r));
  const bridge = new ExtensionTransport(root, () => listening());
  const opening = bridge.open();
  const rejection = a.rejects(opening, /dihentikan/);
  await ready;
  t.after(() => bridge.close());
  const stranger = net.createConnection(bridgePath(root));
  await once(stranger, 'connect');
  stranger.write(frame({ type: 'hello', token: 'c'.repeat(64) }));
  await once(stranger, 'close');
  const other = new ExtensionTransport(root, silent);
  await other.close();
  a.ok(await stat(bridgePath(root)));
  await bridge.close();
  await rejection;
});
test('extension browser polls challenge DOM without second navigation; off-target and unauthorized asset denied', async () => {
  const policy = {
    minDelayMs: 3000,
    assets: { allowed: false, hosts: [] },
  } as unknown as BrowserPolicy;
  const states: boolean[] = [],
    methods: string[] = [];
  const url = 'https://sakuranovel.id/synthetic/';
  const browser = new ExtensionBrowser('/tmp/unused', policy, 3000, silent, async (state) => {
    states.push(state);
  });
  browser.transport.request = async (method) => {
    methods.push(method);
    return method === 'navigate'
      ? { url, html: '<title>Just a moment</title>' }
      : { url, html: '<main id="ready">Synthetic</main>' };
  };
  const html = await browser.navigate(url, (h) => h.includes('id="ready"'));
  a.match(html, /Synthetic/);
  a.deepEqual(states, [true, false]);
  a.deepEqual(methods, ['navigate', 'snapshot']);
  await a.rejects(browser.asset('https://sakuranovel.id/image.png'), /belum diizinkan/);
  const wrong = new ExtensionBrowser('/tmp/unused', policy, 3000, silent, async () => {});
  wrong.transport.request = async () => ({ url: 'https://evil.example/', html: '<p>Wrong</p>' });
  await a.rejects(
    wrong.navigate(url, () => true),
    /Identitas/,
  );
});
test('extension manifest permissions and URL guards restrict browser access', async () => {
  const manifest = JSON.parse(await readFile('ekstensi/manifest.json', 'utf8'));
  a.equal(manifest.manifest_version, 3);
  a.deepEqual(manifest.host_permissions, ['https://sakuranovel.id/*']);
  a.ok(!manifest.permissions.includes('cookies'));
  a.ok(!manifest.permissions.includes('debugger'));
  const path = new URL('../ekstensi/core.js', import.meta.url).href;
  const core = await import(path);
  for (const url of [
    'https://evil.example/',
    'file:///private',
    'https://sakuranovel.id/wp-admin/',
    'https://u:p@sakuranovel.id/x',
  ])
    a.throws(() => core.siteUrl(url));
  for (const url of [
    'http://cdn.example.com/a.png',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
  ])
    a.throws(() => core.assetUrl(url));
  a.equal(core.base64(Uint8Array.from([1, 2, 3])), Buffer.from([1, 2, 3]).toString('base64'));
});

test('extension worker binds one tab, rejects off-domain navigation and ignores messages after disconnect', async (t) => {
  const previous = (globalThis as any).chrome;
  let popupHandler: any, portHandler: any, disconnectHandler: any;
  let updates = 0,
    reads = 0;
  const replies: any[] = [];
  let responseObserver: any;
  const listeners = { addListener: () => {}, removeListener: () => {} };
  const port = {
    onMessage: {
      addListener: (fn: any) => {
        portHandler = fn;
      },
    },
    onDisconnect: {
      addListener: (fn: any) => {
        disconnectHandler = fn;
      },
    },
    postMessage: (m: any) => {
      replies.push(m);
    },
    disconnect: () => {
      disconnectHandler?.();
    },
  };
  let url = 'https://sakuranovel.id/series/synthetic/';
  (globalThis as any).chrome = {
    webRequest: {
      onHeadersReceived: {
        addListener: (fn: any) => {
          responseObserver = fn;
        },
      },
    },
    runtime: {
      id: 'fixture-id',
      onMessage: {
        addListener: (fn: any) => {
          popupHandler = fn;
        },
      },
      connectNative: () => port,
    },
    tabs: {
      query: async () => [{ id: 7, url }],
      get: async (id: number) => {
        a.equal(id, 7);
        return { id: 7, url, status: 'complete' };
      },
      update: async (id: number, opts: any) => {
        a.equal(id, 7);
        url = opts.url;
        updates++;
        responseObserver?.({
          tabId: id,
          type: 'main_frame',
          url,
          statusCode: 429,
          responseHeaders: [
            { name: 'Retry-After', value: '70' },
            { name: 'Set-Cookie', value: 'SECRET_COOKIE' },
          ],
        });
      },
      onUpdated: listeners,
      onRemoved: listeners,
    },
    permissions: { contains: async () => true },
    scripting: {
      executeScript: async (opts: any) => {
        a.equal(opts.target.tabId, 7);
        if (opts.func?.name === 'downloadAsset') {
          a.equal(opts.world, 'ISOLATED');
          a.deepEqual(opts.args.slice(0, 2), ['https://sakuranovel.id/cover.png', 'same-origin']);
          a.equal(typeof opts.args[2], 'string');
          return [{ result: { ok: true, mime: 'image/png', base64: 'AQID' } }];
        }
        reads++;
        return [{ result: { url, html: '<main>Fixture only</main>' } }];
      },
    },
  };
  t.after(() => {
    (globalThis as any).chrome = previous;
  });
  const modulePath = new URL('../ekstensi/background.js', import.meta.url).href + '?fixture=worker';
  await import(modulePath);
  const popup = (type: string) =>
    new Promise<any>((resolve) => popupHandler({ type }, { id: 'fixture-id' }, resolve));
  const connected = await popup('connect');
  a.equal(connected.connected, true);
  const request = async (m: any) => {
    const before = replies.length;
    portHandler(m);
    for (let i = 0; i < 50 && replies.length === before; i++)
      await new Promise((r) => setTimeout(r, 2));
    a.equal(replies.length, before + 1);
    return replies.at(-1);
  };
  a.equal((await request({ id: 1, method: 'ping' })).result.version, 1);
  a.equal(reads, 0);
  a.equal(
    (await request({ id: 2, method: 'navigate', params: { url: 'https://evil.example/' } })).code,
    4,
  );
  a.equal(updates, 0);
  a.equal(
    (
      await request({
        id: 3,
        method: 'navigate',
        params: { url: 'https://sakuranovel.id/synthetic-0/' },
      })
    ).ok,
    true,
  );
  a.equal(updates, 1);
  a.equal(reads, 1);
  a.equal(replies.at(-1).result.http.status, 429);
  a.equal(replies.at(-1).result.http.retryAfter, '70');
  const image = await request({
    id: 4,
    method: 'asset',
    params: { url: 'https://sakuranovel.id/cover.png' },
  });
  a.equal(image.ok, true);
  a.equal(image.result.base64, 'AQID');
  a.equal(reads, 1);
  a.ok(!JSON.stringify(replies).includes('SECRET_COOKIE'));
  await popup('disconnect');
  portHandler({
    id: 4,
    method: 'navigate',
    params: { url: 'https://sakuranovel.id/synthetic-1/' },
  });
  await new Promise((r) => setTimeout(r, 10));
  a.equal(updates, 1);
});

test('plan extension works without access-records and issues only metadata navigation', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Unix transport');
    return;
  }
  const root = await temp(t);
  const token = 'd'.repeat(64);
  await writeFile(join(root, 'extension-token'), token);
  const url = 'https://sakuranovel.id/series/synthetic/';
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      resolve('src/cli.ts'),
      'plan',
      url,
      '--browser',
      'extension',
      '--data-dir',
      root,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  t.after(() => {
    child.kill();
  });
  let output = '',
    errors = '';
  child.stderr.on('data', (c) => {
    errors += c.toString();
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CLI tidak membuka bridge: ' + errors)), 10000);
    child.stdout.on('data', (c) => {
      output += c.toString();
      if (output.includes('[CONNECT]')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const socket = net.createConnection(bridgePath(root));
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  socket.write(frame({ type: 'hello', token }));
  const methods: string[] = [],
    decoder = new FrameDecoder();
  socket.on('data', (chunk) => {
    for (const raw of decoder.push(chunk)) {
      const m = raw as any;
      if (m.type === 'ready') continue;
      methods.push(m.method);
      socket.write(
        frame({
          id: m.id,
          ok: true,
          result:
            m.method === 'ping'
              ? { version: 1 }
              : {
                  url,
                  html: '<html lang="id"><h1>Synthetic</h1><div class="series-chapter"><h2>Chapter List</h2><ul class="series-chapterlists"><li><a href="/synthetic-0/">Chapter 0</a></li><li><a href="/synthetic-1/">Chapter 1</a></li></ul></div></html>',
                },
        }),
      );
    }
  });
  a.equal(await exit, 0, errors);
  a.match(output, /\[PLAN\] 2 entries/);
  a.deepEqual(methods, ['ping', 'navigate']);
});
