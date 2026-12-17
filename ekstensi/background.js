import { HOST, siteUrl, assetUrl, base64 } from './core.js';
let port = null,
  tabId = null,
  queue = Promise.resolve(),
  status = 'Belum terhubung.';
let lastResponse = null;
chrome.webRequest?.onHeadersReceived.addListener(
  (details) => {
    if (port && details.tabId === tabId && details.type === 'main_frame') {
      lastResponse = {
        url: details.url,
        status: details.statusCode,
        retryAfter: details.responseHeaders?.find((h) => h.name.toLowerCase() === 'retry-after')
          ?.value,
      };
    }
  },
  { urls: ['https://sakuranovel.id/*'], types: ['main_frame'] },
  ['responseHeaders'],
);
async function tab() {
  if (tabId === null) throw Object.assign(new Error('Tab belum dipilih.'), { code: 130 });
  let t;
  try {
    t = await chrome.tabs.get(tabId);
  } catch {
    throw Object.assign(new Error('Tab ditutup.'), { code: 130 });
  }
  siteUrl(t.url);
  return t;
}
async function snapshot() {
  const t = await tab();
  const results = await chrome.scripting.executeScript({
    target: { tabId: t.id },
    func: () => ({ url: location.href, html: document.documentElement.outerHTML }),
  });
  const value = results[0]?.result;
  siteUrl(value?.url);
  if (
    typeof value?.html !== 'string' ||
    new TextEncoder().encode(value.html).length > 16 * 1024 * 1024
  )
    throw new Error('Halaman kosong atau terlalu besar.');
  return {
    ...value,
    ...(lastResponse?.url === value.url
      ? { http: { status: lastResponse.status, retryAfter: lastResponse.retryAfter } }
      : {}),
  };
}
async function loaded(id) {
  if ((await chrome.tabs.get(id)).status === 'complete') return;
  await new Promise((resolve, reject) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(update);
      chrome.tabs.onRemoved.removeListener(removed);
      clearTimeout(timer);
    };
    const update = (tid, change) => {
      if (tid === id && change.status === 'complete') {
        done();
        resolve();
      }
    };
    const removed = (tid) => {
      if (tid === id) {
        done();
        reject(Object.assign(new Error('Tab ditutup.'), { code: 130 }));
      }
    };
    // Timeout reads the existing page; never reload a challenge.
    const timer = setTimeout(() => {
      done();
      resolve();
    }, 45000);
    chrome.tabs.onUpdated.addListener(update);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(id).then(
      (t) => {
        if (t.status === 'complete') {
          done();
          resolve();
        }
      },
      () => {
        done();
        reject(Object.assign(new Error('Tab ditutup.'), { code: 130 }));
      },
    );
  });
}
async function asset(input) {
  await tab();
  const u = assetUrl(input);
  if (!(await chrome.permissions.contains({ origins: [`${u.origin}/*`] })))
    throw Object.assign(new Error('Izin host ilustrasi belum diberikan melalui popup.'), {
      code: 4,
    });
  const abort = new AbortController(),
    timer = setTimeout(() => abort.abort(), 45000);
  try {
    const response = await fetch(u.href, {
      credentials: 'omit',
      redirect: 'error',
      signal: abort.signal,
    });
    if (!response.ok)
      throw Object.assign(new Error('Ilustrasi tidak tersedia.'), {
        status: response.status,
        retryAfter: response.headers.get('retry-after') ?? undefined,
      });
    const mime = response.headers.get('content-type') ?? '';
    if (!/^image\/(png|jpeg|webp|gif|avif)(;|$)/i.test(mime))
      throw new Error('MIME ilustrasi tidak valid.');
    const reader = response.body.getReader(),
      chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 20 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Ilustrasi terlalu besar.');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    return { mime, base64: base64(bytes) };
  } finally {
    clearTimeout(timer);
  }
}
async function execute(message, connection) {
  if (!connection || port !== connection) return;
  if (!Number.isSafeInteger(message?.id) || message.id < 1) return;
  const active = connection;
  try {
    let result;
    if (message.method === 'ping') {
      await tab();
      result = { version: 1, capabilities: ['http-status'] };
    } else if (message.method === 'snapshot') result = await snapshot();
    else if (message.method === 'navigate') {
      await tab();
      const url = siteUrl(message.params?.url);
      const t = await chrome.tabs.get(tabId);
      if (active !== port) return;
      if (t.url !== url || message.params?.reload === true) {
        lastResponse = null;
        if (t.url === url) await chrome.tabs.reload(tabId);
        else await chrome.tabs.update(tabId, { url });
        await loaded(tabId);
      }
      if (active !== port) return;
      result = await snapshot();
    } else if (message.method === 'asset') result = await asset(message.params?.url);
    else throw new Error('Perintah tidak dikenal.');
    if (active === port) active?.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    if (active === port)
      active?.postMessage({
        id: message.id,
        ok: false,
        code: error.code === 4 ? 4 : error.code === 130 ? 130 : 1,
        ...(Number.isInteger(error.status)
          ? { status: error.status, retryAfter: error.retryAfter }
          : {}),
      });
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  (async () => {
    if (message.type === 'status') return { connected: !!port, status };
    if (message.type === 'disconnect') {
      port?.disconnect();
      port = null;
      tabId = null;
      status = 'Diputuskan.';
      return { connected: false, status };
    }
    if (message.type !== 'connect') throw new Error('Perintah popup tidak dikenal.');
    if (port) throw new Error('Sudah terhubung. Putuskan koneksi sebelum mengganti tab.');
    await queue;
    if (port) throw new Error('Koneksi lain sedang aktif.');
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    siteUrl(t?.url);
    tabId = t.id;
    port = chrome.runtime.connectNative(HOST);
    const current = port;
    lastResponse = null;
    status = 'Menunggu CLI…';
    current.onMessage.addListener((m) => {
      if (m?.type === 'ready') {
        status = 'Terhubung ke CLI.';
        return;
      }
      queue = queue.then(() => execute(m, current)).catch(() => {});
    });
    current.onDisconnect.addListener(() => {
      if (port === current) {
        status = chrome.runtime.lastError
          ? 'Native host terputus. Jalankan CLI dan periksa instalasi host.'
          : 'CLI menutup koneksi.';
        port = null;
        tabId = null;
      }
    });
    return { connected: true, status };
  })().then(reply, (error) => reply({ connected: false, status: error.message }));
  return true;
});
