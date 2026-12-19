export const HOST = 'id.sakuranovel.epub';
export function siteUrl(input) {
  const u = new URL(input);
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'sakuranovel.id' ||
    u.username ||
    u.password ||
    u.port ||
    /^\/(?:wp-admin|wp-login|login|account)(?:[/.]|$)/i.test(u.pathname)
  )
    throw Object.assign(new Error('Tab harus berada di SakuraNovel.'), { code: 4 });
  return u.href;
}
export function assetUrl(input) {
  const u = new URL(input);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.port ||
    !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) ||
    /(^|\.)(localhost|local|internal)$/.test(u.hostname)
  )
    throw Object.assign(new Error('Host ilustrasi tidak diizinkan.'), { code: 4 });
  return u;
}
export function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

// Self-contained so Chrome can serialize this function into the bound page's isolated world.
export async function downloadAsset(input, credentials = 'omit', cancelKey) {
  const abort = new AbortController();
  if (cancelKey) {
    globalThis.__sakuraAssetRequests ??= new Map();
    globalThis.__sakuraAssetRequests.set(cancelKey, abort);
  }
  const timer = setTimeout(() => abort.abort(), 45000);
  try {
    const url = new URL(input);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      (credentials === 'same-origin' && url.origin !== globalThis.location?.origin)
    )
      return { ok: false, code: 4 };
    const response = await fetch(url.href, {
      credentials,
      redirect: 'error',
      signal: abort.signal,
    });
    if (!response.ok)
      return {
        ok: false,
        status: response.status,
        retryAfter: response.headers.get('retry-after') ?? undefined,
      };
    const mime = response.headers.get('content-type') ?? '';
    if (!/^image\/(png|jpeg|webp|gif|avif)(;|$)/i.test(mime)) return { ok: false, code: 1 };
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 20 * 1024 * 1024) {
        await reader.cancel();
        return { ok: false, code: 1 };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { ok: true, mime, base64: btoa(binary) };
  } catch {
    return { ok: false, code: 1 };
  } finally {
    clearTimeout(timer);
    if (cancelKey) globalThis.__sakuraAssetRequests?.delete(cancelKey);
  }
}
