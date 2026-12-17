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
