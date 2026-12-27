import { digest } from './factory.mjs';
import { FLASH, otaState, read, tableSha } from './flash.mjs';
import { md5 } from '@noble/hashes/legacy';
import { hex } from './factory.mjs';

const decoder = new TextDecoder('ascii');
const legacySha = 'bd0f7954aca2ef7d925ee21aaa1f3dc8822d1d6ce5cbbd26a135e5886bfff6ce';
// Official V4 application assets, excluding merged headers and filesystem images.
const releases = [
  ['meshcore', '1.19.0', 1185872, '7b247dee8f8a616afda14cb13e90cdcf99be4f4a14a3e6c86a212cd5442aa31b'],
  ['meshtastic', '2.7.26.54e0d8d', 2117408, 'ea2c9dd5c14f215b634dacbf1abbe2d17e77b96140e290901652e4c9c63e94ab'],
];

function ascii(raw) {
  const end = raw.indexOf(0);
  const s = decoder.decode(raw.subarray(0, end < 0 ? raw.length : end));
  return /^[\x20-\x7e]{1,48}$/.test(s) ? s : '';
}

export function partitions(bytes) {
  const entries = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    const tag = view.getUint16(at, true);
    if (tag === 0xffff || tag === 0xebeb) break;
    if (tag !== 0x50aa) return [];
    const start = view.getUint32(at + 4, true), size = view.getUint32(at + 8, true);
    if (start < 0x9000 || start % 4096 || !size || size % 4096 || start + size > FLASH ||
        entries.some(e => e.start < start + size && start < e.start + e.size)) return [];
    entries.push({ type: bytes[at + 2], sub: bytes[at + 3], start, size, label: ascii(bytes.subarray(at + 12, at + 28)) });
  }
  return entries;
}

export async function inspectFlash(rom, mac, manifest, progress = () => {}) {
  const result = { mac, family: 'unknown', confidence: 'unknown', version: '', layout: '', entries: [], active: '' };
  const table = await read(rom, 0x8000, 0xc00);
  // A populated table rules out a blank chip. Check apparent blanks on the chip
  // in uniform ranges so the owner can see how much has actually been checked.
  if (table.every(byte => byte === 255)) {
    const blockSize = 1024 * 1024;
    const erased = hex(md5(new Uint8Array(blockSize).fill(255)));
    let checked = 0;
    while (checked < FLASH && await rom.flashMd5sum(checked, blockSize) === erased) {
      checked += blockSize;
      progress(checked / FLASH, 'checkingEmpty');
    }
    if (checked === FLASH) return { ...result, family: 'empty', confidence: 'confirmed' };
  }
  const sum = await digest(table);
  result.tableSha256 = sum;
  result.layout = sum === tableSha ? 'nodus-ab-v1' : sum === legacySha ? 'MeshCore V4' : '';
  result.entries = partitions(table);
  const apps = result.entries.filter(p => p.type === 0);
  const ota = result.entries.find(p => p.type === 1 && p.sub === 0 && p.size >= 8192);
  let slot;
  if (ota) {
    const states = [];
    for (const address of [ota.start, ota.start + 4096]) {
      const state = otaState(await read(rom, address, 32), true);
      if (state) states.push(state);
    }
    const numbered = apps.filter(p => p.sub >= 16 && p.sub < 32);
    if (states.length && numbered.length) {
      const seq = Math.max(...states.map(s => s.seq));
      slot = numbered.find(p => p.sub === 16 + (seq - 1) % numbered.length);
    }
  }
  slot ??= apps.find(p => p.sub === 0) ?? apps.find(p => p.sub === 16);
  if (!slot) return result;
  result.active = slot.label || '0x' + slot.start.toString(16);
  const header = await read(rom, slot.start, 256);
  result.headerSha256 = await digest(header);
  if (header[0] !== 0xe9) return result;
  const meta = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const descriptor = meta.getUint32(32, true) === 0xabcd5432;
  const project = descriptor ? ascii(header.subarray(80, 112)) : '';
  const app = manifest.files['firmware.bin'];
  const candidates = [['nodus', manifest.version, app.bytes, app.sha256], ...releases].filter(v => v[2] <= slot.size);
  if (candidates.length) {
    const data = await read(rom, slot.start, Math.max(...candidates.map(v => v[2])), p => progress(p, 'checkingInstalled'));
    let nodusApp = false;
    try {
      for (const [family, version, length, sha] of candidates) {
        if (await digest(data.subarray(0, length)) === sha) return { ...result, family, version, confidence: 'confirmed' };
      }
      if (sum === tableSha) {
        const body = decoder.decode(data);
        nodusApp = body.includes('nodus alpha public-identity') && body.includes('nodus alpha status');
      }
    } finally { data.fill(0); }
    if (nodusApp) {
      result.family = 'nodus';
      result.confidence = 'inferred';
      return result;
    }
  }
  result.family = /nodus/i.test(project) ? 'nodus' : /meshtastic/i.test(project) ? 'meshtastic' :
    /meshcore/i.test(project) ? 'meshcore' : /(?:wifi.?lora.*factory|heltec.*factory)/i.test(project) ? 'heltec' : 'unknown';
  if (result.family !== 'unknown') result.confidence = 'inferred';
  if (descriptor) result.version = ascii(header.subarray(48, 80));
  return result;
}
