import { digest, hex } from './factory.mjs';
import { InstallerError } from './language.mjs';
import { requireOk } from './serial.mjs';
import { md5 } from '@noble/hashes/legacy';

// Fixed format: magic/version, random salt and IV, then an authenticated envelope.
// The board ID and flash digests stay inside the encrypted part of the file.
const encoder = new TextEncoder();
const magic = encoder.encode('NODUSFC1');
const headerSize = 36, metaSize = 6 + 4 + 32 + 16, tagSize = 16;
const bytesFromHex = s => Uint8Array.from(s.match(/../g), p => parseInt(p, 16));

export function checkPassphrase(password) {
  const length = Array.from(password).length;
  requireOk(length >= 12 && length <= 128, 'phraseLength');
}

async function archiveKey(password, header, usage) {
  checkPassphrase(password);
  const phrase = encoder.encode(password);
  try {
    const material = await crypto.subtle.importKey('raw', phrase, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000,
      salt: header.subarray(8, 24) }, material, { name: 'AES-GCM', length: 256 }, false, [usage]);
  } finally { phrase.fill(0); }
}

function cipher(header) {
  return { name: 'AES-GCM', iv: header.subarray(24), additionalData: header, tagLength: 128 };
}

export async function sealBackup(bytes, mac, romMd5, password) {
  requireOk(/^[a-f0-9]{12}$/.test(mac) && hex(md5(bytes)) === romMd5, 'backupMismatch');
  const header = crypto.getRandomValues(new Uint8Array(headerSize));
  header.set(magic);
  const raw = new Uint8Array(metaSize + bytes.length);
  try {
    raw.set(bytesFromHex(mac));
    new DataView(raw.buffer).setUint32(6, bytes.length, true);
    raw.set(bytesFromHex(await digest(bytes)), 10);
    raw.set(bytesFromHex(romMd5), 42);
    raw.set(bytes, metaSize);
    const key = await archiveKey(password, header, 'encrypt');
    const encrypted = await crypto.subtle.encrypt(cipher(header), key, raw);
    return new Blob([header, encrypted], { type: 'application/octet-stream' });
  } finally { raw.fill(0); }
}

export async function openBackup(file, mac, capacity, password) {
  requireOk(file?.size === headerSize + metaSize + capacity + tagSize, 'archiveInvalid');
  const header = new Uint8Array(await file.slice(0, headerSize).arrayBuffer());
  requireOk(magic.every((b, i) => b === header[i]), 'archiveInvalid');
  const key = await archiveKey(password, header, 'decrypt');
  let clear;
  try {
    clear = await crypto.subtle.decrypt(cipher(header), key, await file.slice(headerSize).arrayBuffer());
  } catch (error) {
    if (error.name === 'OperationError') throw new InstallerError('archiveInvalid');
    throw error;
  }
  const raw = new Uint8Array(clear);
  try {
    const bytes = raw.subarray(metaSize);
    const sha256 = hex(raw.subarray(10, 42)), romMd5 = hex(raw.subarray(42, 58));
    requireOk(hex(raw.subarray(0, 6)) === mac && new DataView(clear).getUint32(6, true) === capacity,
      'backupMismatch');
    requireOk(await digest(bytes) === sha256 && hex(md5(bytes)) === romMd5, 'archiveInvalid');
    raw.fill(0, 0, metaSize);
    return { bytes, sha256, romMd5, mac };
  } catch (error) {
    raw.fill(0);
    throw error;
  }
}
