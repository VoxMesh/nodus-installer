import { InstallerError, t } from './language.mjs';
import { ESPLoader, Transport } from 'esptool-js/bundle.js';
import { digest } from './factory.mjs';
import { requireOk } from './serial.mjs';

export const APP = 0x10000, SLOT = 0x640000, FS = 0xd60000, FS_SIZE = 0x290000, FLASH = 0x1000000;
export const tableSha = 'd53a34170677cfed8ab278aea3c925fd7842ba6829428c1f6743df895a4bc475';
const quiet = { clean() {}, writeLine() {}, write() {} };
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
export function padded(bytes) {
  const block = new Uint8Array(Math.ceil(bytes.length / 4096) * 4096).fill(255);
  block.set(bytes);
  return block;
}

// Called only under the origin's transport lock and the board's MAC lock.
// Resolve only after a strict transaction commits. No retry or age-based unlock.
const sessions = new WeakMap();
async function journal(mac, edit) {
  const db = await new Promise((ok, fail) => {
    const req = indexedDB.open('nodus-write-1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('incomplete');
    req.onerror = req.onblocked = () => fail(new InstallerError('writeInterrupted'));
    req.onsuccess = () => ok(req.result);
  });
  try {
    return await new Promise((ok, fail) => {
      const tx = db.transaction('incomplete', edit ? 'readwrite' : 'readonly',
        edit ? { durability: 'strict' } : {});
      const store = tx.objectStore('incomplete');
      const get = store.get(mac);
      tx.onabort = () => fail(new InstallerError('writeInterrupted'));
      tx.oncomplete = () => ok(get.result);
      if (edit) get.onsuccess = () => {
        if (tx.durability !== 'strict' || !edit(store, get.result)) tx.abort();
      };
    });
  } finally { db.close(); }
}

function alive(rom, mac) {
  const state = sessions.get(rom);
  requireOk(state?.open() && (!mac || mac === state.mac), 'usbChanged');
  return state;
}
async function begin(rom, kind, mac, sha) {
  const state = alive(rom, mac);
  requireOk(!state.claim && !state.pending, 'writeInterrupted');
  const claim = { kind, id: crypto.randomUUID(), sha };
  await journal(state.mac, (store, old) => !old && store.add(claim, state.mac));
  state.claim = claim;
  await fence(rom);
}
async function fence(rom) {
  const state = alive(rom);
  const old = await journal(state.mac);
  requireOk(state.claim && old?.id === state.claim.id && old.kind === state.claim.kind && old.sha === state.claim.sha, 'writeInterrupted');
  alive(rom);
}
async function complete(state) {
  await journal(state.mac, (store, old) => state.open() && old?.id === state.claim.id &&
    old.kind === state.claim.kind && old.sha === state.claim.sha && store.delete(state.mac));
}

export async function withLoader(port, work, showFacts = () => {}, expected, mayInspect = false) {
  const info = port.getInfo();
  requireOk(info.usbVendorId === 0x303a && info.usbProductId === 0x1001, 'nativeUsb');
  let active = true;
  const leave = () => { active = false; };
  window.addEventListener('pagehide', leave);
  try {
    return await navigator.locks.request('nodus-transport', { ifAvailable: true }, async owner => {
      requireOk(owner && active, 'otherTab');
      requireOk(!port.readable && !port.writable, 'portBusy');
      if (expected) {
        requireOk(confirm(t('enterRom')), 'cancelled');
        requireOk(active && !port.readable && !port.writable, 'portBusy');
      }
      const transport = new Transport(port, false);
      const rom = new ESPLoader({ transport, baudrate: 115200, serialOptions: { bufferSize: 65536 }, terminal: quiet });
      const facts = {};
      let closed = false;
      async function close() {
        if (closed) return;
        closed = true;
        if (port.readable || port.writable) await transport.disconnect();
      }
      try {
        await rom.detectChip('no_reset', 1);
        const c = rom.chip;
        facts.chip = c?.CHIP_NAME;
        if (rom.secureDownloadMode) facts.protected = true;
        showFacts(facts);
        requireOk(c?.CHIP_NAME === 'ESP32-S3' && !rom.secureDownloadMode && !rom.syncStubDetected,
          'normalRom');
        const security = await rom.getSecurityInfo();
        facts.protected = security.flags !== 0 || security.flashCryptCnt !== 0;
        showFacts(facts);
        requireOk(security.chipId === 9 && security.flags === 0 && security.flashCryptCnt === 0,
          'romProtection');
        // On ESP32-S3 esptool 4.11.0 identifies ROM port 4 as USB Serial/JTAG and 3 as USB-OTG.
        // The S3 helper in esptool-js 0.7.1 tests for 3.
        requireOk(((await rom.readReg(c.UARTDEV_BUF_NO)) & 0xff) === 4, 'jtagUsb');
        const major = await c.getMajorChipVersion(rom), minor = await c.getMinorChipVersion(rom);
        facts.revision = major + '.' + minor;
        const psram = await c.getPsramCap(rom);
        facts.psramMiB = psram;
        showFacts(facts);
        const mac = (await c.readMac(rom)).replaceAll(':', '').toLowerCase();
        requireOk(/^[a-f0-9]{12}$/.test(mac), 'noBoardId');
        requireOk(active && (!expected || expected === mac), 'usbChanged');
        return await navigator.locks.request('nodus-usb-' + mac, { ifAvailable: true }, async lock => {
          requireOk(lock && active, 'otherTab');
          try {
            const state = { mac, open: () => active, pending: await journal(mac) };
            requireOk(!state.pending || mayInspect === true ||
              (mayInspect === 'resume' && state.pending.kind === 'install'), 'writeInterrupted');
            requireOk(active, 'usbChanged');
            sessions.set(rom, state);
            await rom.flashSpiAttach(0);
            const jedec = await rom.readFlashId(), capacityCode = (jedec >>> 16) & 255;
            if (capacityCode >= 16 && capacityCode <= 28) facts.flashBytes = 2 ** capacityCode;
            showFacts(facts);
            requireOk(major === 0 && minor === 2 && psram === 2, 'chipMismatch');
            requireOk([0x184068, 0x1840ef].includes(jedec), 'flashType');
            alive(rom);
            await rom.runStub();
            requireOk(rom.IS_STUB, 'writeUnavailable');
            alive(rom);
            const result = await work(rom, mac);
            await close();
            alive(rom);
            if (state.claim) {
              requireOk(state.verified, 'writeInterrupted');
              await complete(state);
            }
            return result;
          } finally { sessions.delete(rom); await close(); }
        });
      } finally { await close(); }
    });
  } finally { active = false; window.removeEventListener('pagehide', leave); }
}

export async function read(rom, start, size, progress = () => {}) {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 0x8000) {
    const n = Math.min(0x8000, size - i);
    try {
      const part = await rom.readFlash(start + i, n);
      // The pinned esptool-js returns the bytes before consuming the stub's final MD5 frame.
      const trailer = await rom.transport.read(rom.DEFAULT_TIMEOUT);
      requireOk(part.length === n && trailer.length === 16, 'shortRead');
      out.set(part, i);
      part.fill(0);
      progress((i + n) / size);
    } catch {
      out.fill(0);
      throw new InstallerError('flashRead', { address: '0x' + (start + i).toString(16) });
    }
  }
  return out;
}

export function otaState(raw, allowPending = false) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const seq = view.getUint32(0, true), state = view.getUint32(24, true);
  requireOk(allowPending || state !== 1, 'otaPending');
  let crc = 0;
  for (const byte of raw.subarray(0, 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return seq && seq !== 0xffffffff && ![3, 4].includes(state) && (~crc >>> 0) === view.getUint32(28, true) ? { seq, state } : null;
}

async function write(rom, address, data, progress) {
  await fence(rom);
  await rom.writeFlash({ fileArray: [{ address, data }], flashMode: 'keep', flashSize: 'keep', flashFreq: 'keep',
    eraseAll: false, compress: true, reportProgress: (_file, written, total) => progress(written / total / 2, 'writing') });
  const result = await read(rom, address, data.length, portion => progress((1 + portion) / 2, 'verifyingWrite'));
  try { requireOk(await digest(result) === await digest(data), 'readbackSha'); }
  finally { result.fill(0); }
}

export async function update(rom, mac, app, table, receipt, progress, backup) {
  requireOk(app[0] === 0xe9 && app.length <= SLOT && await digest(table) === tableSha &&
    equal(await read(rom, 0x8000, 4096), padded(table)), 'wrongLayout');
  const states = [];
  for (const address of [0xe000, 0xf000]) {
    const s = otaState(await read(rom, address, 32));
    if (s) states.push(s);
  }
  const active = states.sort((a, b) => b.seq - a.seq)[0];
  requireOk(active && [2, 0xffffffff].includes(active.state), 'wrongSlot');
  const address = APP + ((active.seq - 1) % 2) * SLOT;
  const data = padded(app);
  const current = await read(rom, address, data.length);
  if (equal(current, data)) return false;
  if (backup) await verifyPreimage(rom, mac, backup);
  else requireOk(((receipt?.schema === 1 && address === APP) || (receipt?.schema === 2 && receipt.appOffset === address)) &&
    receipt.device === mac && receipt.targetSha256 === await digest(app) &&
    receipt.appBytes === data.length && ['appCapsuleSha256', 'configCapsuleSha256', 'publicIdentitySha256'].every(k => /^[a-f0-9]{64}$/.test(receipt[k])) &&
    receipt.appMd5 === await rom.flashMd5sum(address, data.length) && receipt.configMd5 === await rom.flashMd5sum(0xcb0000, 0x40000),
    'needReceipt');
  const outside = async () => [await rom.flashMd5sum(0, address), await rom.flashMd5sum(address + data.length, FLASH - address - data.length)];
  const before = await outside();
  await begin(rom, 'update', mac, backup?.sha256);
  await write(rom, address, data, progress);
  requireOk((await outside()).every((v, i) => v === before[i]), 'outsideChanged');
  alive(rom).verified = true;
  return true;
}

export async function readBackup(rom, progress) {
  const romMd5 = await rom.flashMd5sum(0, FLASH);
  const bytes = await read(rom, 0, FLASH, p => progress(p / 2));
  try {
    const second = await read(rom, 0, FLASH, p => progress((1 + p) / 2));
    try {
      requireOk(await digest(bytes) === await digest(second) && await rom.flashMd5sum(0, FLASH) === romMd5,
        'flashChanged');
    } finally { second.fill(0); }
    return { bytes, romMd5 };
  } catch (error) { bytes.fill(0); throw error; }
}

export async function verifyPreimage(rom, mac, backup, progress = () => {}) {
  requireOk(backup?.mac === mac && backup.bytes.length === FLASH &&
    await rom.flashMd5sum(0, FLASH) === backup.romMd5, 'flashChanged');
  const current = await read(rom, 0, FLASH, p => progress(p, 'verifyingWrite'));
  try { requireOk(await digest(current) === backup.sha256, 'flashChanged'); }
  finally { current.fill(0); }
}

export async function eraseForInstall(rom, mac, backup, progress) {
  await verifyPreimage(rom, mac, backup);
  await begin(rom, 'erase', mac, backup.sha256);
  await rom.eraseFlash();
  const erased = await read(rom, 0, FLASH, progress);
  try { requireOk(erased.every(b => b === 255), 'eraseUnverified'); }
  finally { erased.fill(0); }
}

export async function restoreBackup(rom, mac, backup, progress) {
  requireOk(backup?.mac === mac && backup.bytes.length === FLASH &&
    await digest(backup.bytes) === backup.sha256, 'backupMismatch');
  const state = alive(rom, mac);
  if (state.pending) {
    // The owner selected the same file for recovery. Never retry a partial write.
    requireOk(state.pending.kind === 'restore' && state.pending.sha === backup.sha256, 'writeInterrupted');
    await verifyPreimage(rom, mac, backup, progress);
    state.claim = state.pending;
    state.verified = true;
    return;
  }
  await begin(rom, 'restore', mac, backup.sha256);
  let restored = 0;
  // Whole sectors, with the original partition table committed last.
  for (const [start, end] of [[0x9000, FLASH], [0, 0x8000], [0x8000, 0x9000]]) {
    for (let at = start; at < end; at += 0x40000) {
      const desired = backup.bytes.subarray(at, Math.min(end, at + 0x40000));
      const before = await read(rom, at, desired.length);
      try {
        if (!equal(before, desired)) await write(rom, at, desired, (p, label) => progress((restored + p * desired.length) / FLASH, label));
      } finally { before.fill(0); }
      restored += desired.length;
      progress(restored / FLASH);
    }
  }
  await verifyPreimage(rom, mac, backup, progress);
  alive(rom).verified = true;
}

// Only settle a lost final acknowledgement. No write, erase, partial match or cross-version resume.
export async function confirmInstall(rom, mac, appSha, expected, progress) {
  const state = alive(rom, mac);
  if (!state.pending) return;
  requireOk(state.pending.kind === 'install' && state.pending.sha === appSha, 'writeInterrupted');
  const { factory, bytes } = await expected();
  try {
    requireOk(bytes.length === FS_SIZE && factory.length > APP && factory.length <= APP + SLOT &&
      await digest(factory.subarray(APP)) === appSha, 'imageGeometry');
    for (let at = 0; at < FLASH; at += 0x40000) {
      alive(rom, mac);
      const block = await read(rom, at, 0x40000);
      try {
        requireOk(block.every((value, i) => {
          const addr = at + i;
          if (addr < factory.length) return value === factory[addr];
          if (addr >= FS && addr < FS + FS_SIZE) return value === bytes[addr - FS];
          return value === 255;
        }), 'interruptedDiffers');
      } finally { block.fill(0); }
      progress((at + 0x40000) / FLASH, 'verifyingWrite');
    }
    state.claim = state.pending;
    await fence(rom);
    state.verified = true;
  } finally { bytes.fill(0); }
}

export async function firstInstall(rom, meta, factory, app, table, fs, blank, progress) {
  const state = alive(rom);
  requireOk(!state.pending && (!state.claim || state.claim.kind === 'erase' && !state.installing), 'writeInterrupted');
  state.installing = true;
  requireOk(factory[0] === 0xe9 && app[0] === 0xe9 && app.length <= SLOT && equal(factory.subarray(APP), app) &&
    await digest(table) === tableSha && equal(factory.subarray(0x8000, 0x8000 + table.length), table) && fs.length === FS_SIZE,
    'imageGeometry');
  const image = padded(factory);
  if (!blank) {
    for (const [start, length, expected] of meta.freshGaps) {
      requireOk(await rom.flashMd5sum(start, length) === expected, 'alreadyData');
    }
    // Only resume this origin's board-bound provisioning. Check BOTH regions before changing either.
    for (const [addr, block] of [[FS, fs], [0, image]]) {
      const current = await read(rom, addr, block.length);
      const matches = current.every((b, i) => b === 255 || b === block[i]);
      current.fill(0);
      requireOk(matches, 'interruptedDiffers');
    }
  }
  if (!state.claim) await begin(rom, 'install', state.mac, await digest(app));
  const total = fs.length + image.length;
  await write(rom, FS, fs, (p, label) => progress(fs.length * p / total, label));
  await write(rom, 0, image, (p, label) => progress((fs.length + image.length * p) / total, label));
  alive(rom).verified = true;
}
