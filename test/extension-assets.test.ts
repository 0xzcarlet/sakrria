import test from 'node:test';
import a from 'node:assert/strict';
test('serialized page asset download uses same-origin session only for its own origin, retains HTTP status and never returns cookies', async (t) => {
  const modulePath = new URL('../ekstensi/core.js', import.meta.url).href;
  const core = await import(modulePath);
  const download = Function(`return (${core.downloadAsset.toString()})`)();
  const previousFetch = globalThis.fetch;
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    value: { origin: 'https://sakuranovel.id' },
    configurable: true,
  });
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (location) Object.defineProperty(globalThis, 'location', location);
    else Reflect.deleteProperty(globalThis, 'location');
  });
  const modes: string[] = [];
  globalThis.fetch = async (_input, options) => {
    modes.push(String(options?.credentials));
    return new Response(Uint8Array.from([1, 2, 3]), {
      headers: { 'content-type': 'image/png', 'set-cookie': 'SECRET_COOKIE' },
    });
  };
  const result = await download('https://sakuranovel.id/cover.png', 'same-origin');
  a.equal(result.ok, true);
  a.equal(result.base64, 'AQID');
  a.deepEqual(modes, ['same-origin']);
  a.doesNotMatch(JSON.stringify(result), /SECRET_COOKIE/);
  a.equal((await download('https://cdn.example.com/cover.png', 'same-origin')).code, 4);
  a.equal(modes.length, 1);
  a.equal((await download('https://cdn.example.com/cover.png', 'omit')).ok, true);
  a.equal(modes.at(-1), 'omit');
  globalThis.fetch = async () =>
    new Response('', { status: 429, headers: { 'retry-after': '10' } });
  const retry = await download('https://sakuranovel.id/cover.png', 'same-origin');
  a.equal(retry.status, 429);
  a.equal(retry.retryAfter, '10');
  globalThis.fetch = async () =>
    new Response('<html>not image</html>', { headers: { 'content-type': 'text/html' } });
  a.equal((await download('https://sakuranovel.id/cover.png', 'same-origin')).ok, false);
});
