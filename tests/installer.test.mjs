import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { sample, sampleSha, sha256, verify } from '../tools/inputs.mjs';
import { accessState, parseStatus } from '../web/installer/serial.mjs';

test('verify the entire sample and reject an untrusted manifest before reading any payload', async () => {
  const files = sample();
  const read = name => files.get(name);
  assert.equal(await verify(read, sampleSha), sampleSha);
  for (const pin of [null, '', '0'.repeat(63)]) {
    await assert.rejects(verify(read, pin), /trusted SHA-256/);
  }
  files.set('release.json', Buffer.concat([read('release.json'), Buffer.from('\n')]));
  await assert.rejects(verify(name => {
    assert.equal(name, 'release.json');
    return read(name);
  }, sampleSha), /Manifest mismatch/);
});

test('reject a changed byte in each file, including the USB archive', async () => {
  for (const [name, data] of sample()) {
    if (name === 'release.json') continue;
    const files = sample();
    files.get(name)[data.length - 1] ^= 1;
    await assert.rejects(verify(key => files.get(key), sampleSha), { message: 'File mismatch: ' + name });
  }
});

test('a matching digest cannot authorize a different file list, bad size or incompatible schema', async () => {
  const files = sample();
  for (const change of [
    m => { m.schema = 2; },
    m => { delete m.files['firmware.bin']; },
    m => { m.files['../other'] = m.files['factory.bin']; delete m.files['factory.bin']; },
    m => { m.files['factory.bin'].bytes = 0x1000001; },
    m => { m.files['factory.bin'].bytes--; },
    m => { m.files['factory.bin'].sha256 = ''; }
  ]) {
    const manifest = JSON.parse(files.get('release.json'));
    change(manifest);
    const raw = Buffer.from(JSON.stringify(manifest));
    await assert.rejects(verify(name => {
      assert.ok(files.has(name));
      return name === 'release.json' ? raw : files.get(name);
    }, sha256(raw)), /Invalid manifest|Invalid entry|File mismatch/);
  }
});

const build = '0'.repeat(64);
const boot = '1'.repeat(16);
const frame = 'test-only ' + build + ' boot=' + boot + ' uptime_ms=1 reset_reason=1 wifi=disabled mqtt=disabled ' +
  'queue_raw=0 queue_packet=0 queue_ingress=0 tx=LOCKED repeater=off layout=recognized';
const ready = frame + ' config_revision=1 apply=applied mesh_access=ready';

test('accept a status without a configuration revision only during initial enrollment', () => {
  assert.equal(parseStatus(frame), null);
  assert.equal(parseStatus(frame, true).boot, boot);
  assert.equal(parseStatus(frame.replace('LOCKED', 'ARMED'), true), null);
  assert.equal(parseStatus(ready + ' boot=' + boot), null);
  assert.equal(parseStatus(ready + ' unknown=1'), null);
  assert.equal(parseStatus(ready).config_revision, '1');
});

test('bind USB access to the expected device, identity, certificate and boot', async () => {
  const state = parseStatus(ready);
  const mac = '0'.repeat(12), key = '2'.repeat(64), leaf = '3'.repeat(64);
  const release = { version: state.version, sourceId: build };
  const expected = { mac, key, leaf, boot };
  const port = {
    async command(request, accepts) {
      const reply = ['@N1', request.split(' ')[1], 'W', mac, state.version, build, boot, key, leaf, '-'].join(' ');
      assert.ok(accepts(reply));
      return reply;
    }
  };
  const check = changes => accessState(port, state, [key, leaf], release, { ...expected, ...changes });
  assert.equal((await check({})).mode, 'W');
  for (const [name, value] of Object.entries(expected)) {
    await assert.rejects(check({ [name]: 'f'.repeat(value.length) }), { key: 'usbChanged' });
  }
});

test('the page has five translations for each label and preserves message placeholders', async () => {
  const read = name => readFile(new URL('../web/installer/' + name, import.meta.url), 'utf8');
  const html = await read('index.html');
  const source = await read('language.mjs');
  const rows = new Map();
  for (const [, key, values] of source.matchAll(/^\s*(\w+): (\[.*\]),?\s*$/gm)) {
    assert.ok(!rows.has(key), key);
    const texts = JSON.parse(values);
    assert.equal(texts.length, 5, key);
    const slots = text => (text.match(/\{\w+\}/g) || []).sort();
    for (const text of texts) {
      assert.ok(text.trim(), key);
      assert.deepEqual(slots(text), slots(texts[0]), key);
    }
    rows.set(key, texts);
  }
  for (const [, key] of html.matchAll(/data-i18n(?:-label)?="(\w+)"/g)) assert.ok(rows.has(key), key);
  for (const key of ['eraseVerified', 'freshOnly', 'interruptedDiffers', 'noRelease']) assert.ok(rows.has(key), key);
});
