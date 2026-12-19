import { createHash } from 'node:crypto';
export const hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
