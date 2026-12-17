#!/usr/bin/env node
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { bridgePath } from './extension-transport.js';
import { frame } from './extension-protocol.js';
// stdout is reserved exclusively for Chrome's length-prefixed native protocol.
try {
  const home = resolve(process.argv[2] ?? '');
  const token = (await readFile(join(home, 'extension-token'), 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Config');
  const socket = net.createConnection(bridgePath(home));
  socket.once('connect', () => {
    socket.write(frame({ type: 'hello', token }));
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
  socket.on('error', () => {
    process.stderr.write(
      'Bridge CLI tidak tersedia. Jalankan extension-check atau run --browser extension.\n',
    );
    process.exitCode = 1;
    process.stdin.destroy();
    socket.destroy();
  });
  socket.on('close', () => {
    process.stdin.destroy();
  });
  process.stdin.on('error', () => socket.destroy());
  process.stdout.on('error', () => socket.destroy());
} catch {
  process.stderr.write('Konfigurasi native host tidak tersedia. Jalankan extension:setup.\n');
  process.exitCode = 1;
}
