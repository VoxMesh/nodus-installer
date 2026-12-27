import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const names = ['factory.bin', 'firmware.bin', 'partitions.bin', 'fresh-fs.gz', 'usb-kit.zip'];
const digest = /^[a-f0-9]{64}$/;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function fromDirectory(directory) {
  return async (name, limit) => {
    const path = join(directory, name);
    const info = await lstat(path);
    if (!info.isFile() || info.size > limit) throw Error('Invalid input: ' + name);
    return readFile(path);
  };
}

// The sample never writes a manifest or a firmware image to disk.
export function sample() {
  const buffers = new Map();
  const files = {};
  for (const name of names) {
    const bytes = Buffer.from('TEST ONLY: ' + name + '\n');
    buffers.set(name, bytes);
    files[name] = { bytes: bytes.length, sha256: sha256(bytes) };
  }
  const manifest = { schema: 1, version: 'test-only', sourceId: '0'.repeat(64), files };
  buffers.set('release.json', Buffer.from(JSON.stringify(manifest)));
  return buffers;
}

export const sampleSha = '9743d453891840aee828a01df83cdfb061df5185b9cf343f48278bf197b52bcb';

export async function verify(read, expected) {
  if (typeof expected !== 'string' || !digest.test(expected)) throw Error('Expected a trusted SHA-256');
  const raw = await read('release.json', 16384);
  if (raw.length > 16384 || sha256(raw) !== expected) throw Error('Manifest mismatch');
  const { schema, files, version, sourceId } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  if (schema !== 1 || !files || Object.keys(files).length !== names.length ||
      typeof version !== 'string' || !/^[0-9A-Za-z._+-]{1,31}$/.test(version) ||
      typeof sourceId !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?(?:\+snapshot\.[0-9a-f]{12})?$/.test(sourceId)) {
    throw Error('Invalid manifest');
  }
  // Paths are fixed here. A manifest entry can never select an arbitrary file.
  for (const name of names) {
    const entry = files[name];
    if (!Number.isSafeInteger(entry?.bytes) || entry.bytes <= 0 || entry.bytes > 0x1000000 ||
        typeof entry.sha256 !== 'string' || !digest.test(entry.sha256)) throw Error('Invalid entry: ' + name);
    const data = await read(name, entry.bytes);
    if (data.length !== entry.bytes || sha256(data) !== entry.sha256) throw Error('File mismatch: ' + name);
  }
  return expected;
}
