import { AppError } from '../../../shared/errors.js';
export const MAX_FRAME = 32 * 1024 * 1024;
export function frame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > MAX_FRAME) throw new AppError('Pesan ekstensi terlalu besar.');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}
export class FrameDecoder {
  private buffer = Buffer.alloc(0);
  push(chunk: Uint8Array): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32LE();
      if (size === 0 || size > MAX_FRAME) throw new AppError('Ukuran pesan ekstensi tidak valid.');
      if (this.buffer.length < 4 + size) break;
      try {
        messages.push(JSON.parse(this.buffer.subarray(4, 4 + size).toString('utf8')));
      } catch {
        throw new AppError('JSON ekstensi tidak valid.');
      }
      this.buffer = this.buffer.subarray(4 + size);
    }
    return messages;
  }
}
