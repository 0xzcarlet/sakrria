export function canonical(input: string, base?: string) {
  const u = new URL(input, base);
  u.hash = '';
  for (const key of [...u.searchParams.keys()])
    if (/^utm_|^(fbclid|gclid)$/.test(key)) u.searchParams.delete(key);
  return u.href;
}
