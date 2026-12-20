import { HOST, siteUrl, assetUrl, downloadAsset } from './core.js';
import { WorkerTabs } from './worker-router.js';
let port = null,
  queue = Promise.resolve(),
  cleanup = Promise.resolve(),
  status = 'Belum terhubung.';
const tabs = new WorkerTabs(chrome);
chrome.webRequest?.onHeadersReceived.addListener(
  (details) => {
    if (!port || details.type !== 'main_frame') return;
    for (const slot of new Set(tabs.slots.values()))
      if (slot.tabId === details.tabId)
        slot.lastResponse = {
          url: details.url,
          status: details.statusCode,
          retryAfter: details.responseHeaders?.find((h) => h.name.toLowerCase() === 'retry-after')
            ?.value,
        };
  },
  { urls: ['https://sakuranovel.id/*'], types: ['main_frame'] },
  ['responseHeaders'],
);
function tabClosed() {
  return Object.assign(new Error('Tab worker ditutup.'), { code: 130, kind: 'tab_closed' });
}
async function tab(slot, blank = false) {
  let t;
  try {
    t = await chrome.tabs.get(slot.tabId);
  } catch {
    throw tabClosed();
  }
  // Chrome may hide about:blank URL without the broad tabs permission.
  // Only a pool-created, never-navigated tab may proceed to its first site navigation.
  if (!(
    blank &&
    slot.created &&
    !slot.initialized &&
    (t.url === undefined || t.url === 'about:blank')
  ))
    siteUrl(t.url);
  return t;
}
async function snapshot(slot) {
  const t = await tab(slot);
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
    ...(slot.lastResponse?.url === value.url
      ? { http: { status: slot.lastResponse.status, retryAfter: slot.lastResponse.retryAfter } }
      : {}),
  };
}
async function loaded(id, signal) {
  if (signal.aborted)
    throw Object.assign(new Error('Worker dibatalkan.'), { code: 130, kind: 'lease_lost' });
  if ((await chrome.tabs.get(id)).status === 'complete') return;
  await new Promise((resolve, reject) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(update);
      chrome.tabs.onRemoved.removeListener(removed);
      signal.removeEventListener('abort', aborted);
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
        reject(tabClosed());
      }
    };
    const aborted = () => {
      done();
      reject(Object.assign(new Error('Worker dibatalkan.'), { code: 130, kind: 'lease_lost' }));
    };
    const timer = setTimeout(() => {
      done();
      resolve();
    }, 45000);
    chrome.tabs.onUpdated.addListener(update);
    chrome.tabs.onRemoved.addListener(removed);
    signal.addEventListener('abort', aborted, { once: true });
    chrome.tabs.get(id).then(
      (t) => {
        if (t.status === 'complete') {
          done();
          resolve();
        }
      },
      () => {
        done();
        reject(tabClosed());
      },
    );
    if (signal.aborted) aborted();
  });
}
async function asset(input, slot) {
  const activeTab = await tab(slot),
    u = assetUrl(input);
  if (!(await chrome.permissions.contains({ origins: [`${u.origin}/*`] })))
    throw Object.assign(new Error('Izin host ilustrasi belum diberikan melalui popup.'), {
      code: 4,
    });
  const key = `${slot.id}:${slot.assignment?.jobId ?? 'legacy'}:${slot.assignment?.leaseVersion ?? '0'}`;
  slot.assetKey = key;
  try {
    let result;
    if (u.origin === new URL(activeTab.url).origin) {
      const injected = await chrome.scripting.executeScript({
        target: { tabId: slot.tabId },
        world: 'ISOLATED',
        func: downloadAsset,
        args: [u.href, 'same-origin', key],
      });
      result = injected[0]?.result;
    } else result = await downloadAsset(u.href, 'omit', key);
    await tab(slot);
    if (!result?.ok)
      throw Object.assign(new Error('Ilustrasi tidak tersedia atau tidak valid.'), {
        code: result?.code ?? 1,
        status: result?.status,
        retryAfter: result?.retryAfter,
      });
    return { mime: result.mime, base64: result.base64 };
  } finally {
    slot.assetKey = null;
  }
}
async function execute(message, connection, slot) {
  if (!connection || port !== connection || !Number.isSafeInteger(message?.id) || message.id < 1)
    return;
  const scope = message.workerId
    ? { workerId: message.workerId, jobId: message.jobId, leaseVersion: message.leaseVersion }
    : {};
  const matches = () => !message.workerId || (!!slot && tabs.matches(slot, message));
  const checkLease = () => {
    if (!matches())
      throw Object.assign(new Error('Lease lama.'), { code: 130, kind: 'lease_lost' });
  };
  try {
    checkLease();
    let result;
    if (message.method === 'ping') {
      await tab(tabs.slot());
      result = { version: 1, capabilities: ['http-status', 'worker-pool-v1'] };
    } else if (message.method === 'workers:init')
      result = await tabs.init(message.params?.count, message.params?.limit);
    else if (message.method === 'worker:assign') {
      await tabs.prepare(message.params.workerId);
      result = await tabs.assign(
        message.params.workerId,
        message.params.jobId,
        message.params.leaseVersion,
      );
    } else if (message.method === 'worker:release')
      result = await tabs.cancel(message.params.workerId, false);
    else if (message.method === 'worker:cancel')
      result = await tabs.cancel(message.params.workerId);
    else if (message.method === 'worker:reset') result = await tabs.reset(message.params.workerId);
    else if (message.method === 'workers:close') {
      await tabs.shutdown();
      result = { closed: true };
    } else if (message.method === 'worker:status') {
      const target = tabs.slot(message.params.workerId);
      target.phase = message.params.waiting ? 'verification' : 'running';
      result = { updated: true };
    } else if (message.method === 'snapshot') result = await snapshot(slot);
    else if (message.method === 'navigate') {
      const t = await tab(slot, true),
        url = siteUrl(message.params?.url);
      if (port !== connection) return;
      checkLease();
      if (t.url !== url || message.params?.reload === true) {
        slot.lastResponse = null;
        slot.phase = 'loading';
        if (t.url === url) await chrome.tabs.reload(slot.tabId);
        else await chrome.tabs.update(slot.tabId, { url });
        slot.initialized = true;
        await loaded(slot.tabId, slot.controller.signal);
      }
      if (port !== connection) return;
      checkLease();
      result = await snapshot(slot);
      slot.phase = 'running';
    } else if (message.method === 'asset') result = await asset(message.params?.url, slot);
    else throw new Error('Perintah tidak dikenal.');
    checkLease();
    if (port === connection) connection.postMessage({ id: message.id, ...scope, ok: true, result });
  } catch (error) {
    if (message.workerId && slot && !error.kind) {
      try {
        await chrome.tabs.get(slot.tabId);
      } catch {
        error = tabClosed();
      }
    }
    if (port === connection)
      connection.postMessage({
        id: message.id,
        ...scope,
        ok: false,
        code: error.code === 4 ? 4 : error.code === 130 ? 130 : 1,
        kind: error.kind,
        ...(Number.isInteger(error.status)
          ? { status: error.status, retryAfter: error.retryAfter }
          : {}),
      });
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  (async () => {
    if (message.type === 'status') return { connected: !!port, status, workers: tabs.status() };
    if (message.type === 'focus-worker') {
      const slot = tabs.slot(message.workerId);
      await chrome.tabs.update(slot.tabId, { active: true });
      return { connected: !!port, status };
    }
    if (message.type === 'disconnect') {
      const previous = port;
      port = null;
      await tabs.shutdown();
      previous?.disconnect();
      status = 'Diputuskan.';
      return { connected: false, status };
    }
    if (message.type !== 'connect') throw new Error('Perintah popup tidak dikenal.');
    if (port) throw new Error('Sudah terhubung. Putuskan koneksi sebelum mengganti tab.');
    await cleanup;
    await queue;
    if (port) throw new Error('Koneksi lain sedang aktif.');
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    siteUrl(t?.url);
    await tabs.bind(t.id);
    port = chrome.runtime.connectNative(HOST);
    const current = port;
    status = 'Menunggu CLI…';
    current.onMessage.addListener((m) => {
      if (m?.type === 'ready') {
        status = 'Terhubung ke CLI.';
        return;
      }
      if (m?.workerId) {
        let slot;
        try {
          slot = tabs.slot(m.workerId);
        } catch {
          void execute(m, current, undefined);
          return;
        }
        slot.queue = slot.queue.then(() => execute(m, current, slot)).catch(() => {});
      } else {
        const control = /^(?:workers:|worker:)/.test(m?.method ?? '');
        if (/^worker:/.test(m?.method ?? '')) {
          let target;
          try {
            target = tabs.slot(m.params?.workerId);
          } catch {
            void execute(m, current, tabs.slots.get('legacy'));
            return;
          }
          // A release/cancel can wait for its tab's in-flight request. Keep that
          // wait on this worker so assignments for other workers can proceed.
          target.controlQueue = target.controlQueue
            .then(() => execute(m, current, tabs.slots.get('legacy')))
            .catch(() => {});
        } else if (control)
          queue = queue.then(() => execute(m, current, tabs.slots.get('legacy'))).catch(() => {});
        else {
          const slot = tabs.slots.get('legacy');
          if (slot) slot.queue = slot.queue.then(() => execute(m, current, slot)).catch(() => {});
        }
      }
    });
    current.onDisconnect.addListener(() => {
      if (port === current) {
        status = chrome.runtime.lastError ? 'Native host terputus.' : 'CLI menutup koneksi.';
        port = null;
        cleanup = tabs.shutdown().catch(() => {});
      }
    });
    return { connected: true, status };
  })().then(reply, (error) => reply({ connected: false, status: error.message }));
  return true;
});
