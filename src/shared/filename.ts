export const safeTitle = (v: string) =>
  Array.from(
    v
      .normalize('NFC')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
      .replace(/^[. ]+|[. ]+$/g, ''),
  )
    .slice(0, 100)
    .join('') || 'Novel';
