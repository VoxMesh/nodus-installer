import { InstallerError } from './language.mjs';
// Serial messages share the firmware's boot/revision/writeId protocol with provision-alpha-usb.py.
const encoder = new TextEncoder();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hex = raw => Array.from(raw, b => b.toString(16).padStart(2, '0')).join('');
export const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
export const requireOk = (ok, key, params) => { if (!ok) throw new InstallerError(key, params); };

const buildId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?(?:\+snapshot\.[0-9a-f]{12})?$/;
const statusKeys = new Set(['boot', 'uptime_ms', 'reset_reason', 'wifi', 'ip', 'mqtt',
  'queue_raw', 'queue_packet', 'queue_ingress', 'tx', 'repeater', 'config_revision',
  'apply', 'write_id', 'layout', 'mesh_access']);

export function parseStatus(line, enrolling = false) {
  const match = /^([0-9A-Za-z._+-]{1,31}) (\S+) (boot=\S+ .+)$/.exec(line);
  if (!match || !buildId.test(match[2])) return null;
  const fields = Object.create(null);
  for (const word of match[3].split(' ')) {
    const pair = /^([a-z_]+)=([\w.]+)$/.exec(word);
    if (!pair || !statusKeys.has(pair[1]) || pair[1] in fields) return null;
    fields[pair[1]] = pair[2];
  }
  // Before the first identity import Storage cannot report a Config revision.
  // Only the enrollment handshake accepts that frame; normal operations require both fields.
  const beforeIdentity = enrolling && !('config_revision' in fields) && !('apply' in fields) &&
    !('write_id' in fields) && !('ip' in fields) && fields.tx === 'LOCKED' && fields.repeater === 'off' &&
    fields.wifi === 'disabled' && fields.mqtt === 'disabled';
  const counter = value => /^(?:0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= 18446744073709551615n;
  if (!/^[0-9a-f]{16}$/.test(fields.boot) || fields.layout !== 'recognized' ||
      !['ARMED', 'LOCKED'].includes(fields.tx) || !['on', 'off'].includes(fields.repeater) ||
      (!beforeIdentity && (!counter(fields.config_revision) || !['pending', 'applied', 'unconfigured'].includes(fields.apply))) ||
      !['disabled', 'scheduled', 'connecting', 'connected', 'waiting'].includes(fields.wifi) ||
      !['disabled', 'waiting', 'connecting', 'connected', 'backoff'].includes(fields.mqtt) ||
      !['uptime_ms', 'reset_reason', 'queue_raw', 'queue_packet', 'queue_ingress'].every(k => counter(fields[k]))) return null;
  if (fields.mesh_access && !['guard', 'fresh', 'ready'].includes(fields.mesh_access)) return null;
  if (fields.write_id && !/^[0-9a-f]{32}$/.test(fields.write_id)) return null;
  if (fields.ip && (!/^\d{1,3}(\.\d{1,3}){3}$/.test(fields.ip) || fields.ip.split('.').some(s => +s > 255))) return null;
  return { ...fields, version: match[1], build: match[2] };
}

// An unresolved close quarantines this port even after the UI stops waiting.
const sessions = new WeakSet();
export const requireIdlePort = port => requireOk(!sessions.has(port), 'serialBusy');
const expired = Symbol('expired');
// Separate from retry, device startup and Wi-Fi budgets.
const portStartMs = 12000;

async function byDeadline(operation, end) {
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(expired), Math.max(0, Math.ceil(end - performance.now())));
    });
    const result = await Promise.race([operation, timeout]);
    return performance.now() >= end ? expired : result;
  } finally { clearTimeout(timer); }
}

export async function withConsole(port, work, openTimeout = 0, totalTimeout = 0, diagnoseReads = false, setupSession = false) {
  requireIdlePort(port);
  sessions.add(port);
  let reader, writer, reading, writing, waiting, opened = false, done = false;
  let readEnd;
  let end = totalTimeout ? performance.now() + totalTimeout : Infinity;
  const openBy = Math.min(end, performance.now() + portStartMs);
  async function open() {
    const retryUntil = performance.now() + openTimeout;
    while (!done && performance.now() < openBy) {
      try { await port.open({ baudRate: 115200, bufferSize: 16384 }); opened = true; break; }
      catch (e) {
        if (!['NetworkError', 'NotFoundError'].includes(e.name) || performance.now() >= retryUntil) throw e;
        await sleep(350);
      }
    }
    // Web Serial offers no atomic pre-open DTR/RTS control. Avoid a second edge
    // during setup. Do not change the explicit signals of the flashing path.
    if (!setupSession && !done && performance.now() < openBy) await port.setSignals({ dataTerminalReady: false, requestToSend: false });
  }
  const opening = open();
  async function run() {
    if (await byDeadline(opening, openBy) === expired) {
      done = true;
      throw new InstallerError('stateTimeout');
    }
    if (done) return;
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    reading = (async () => {
      const decoder = new TextDecoder();
      let tail = '', discard = false, owner;
      try {
        while (!done) {
          const chunk = await reader.read();
          if (done) break;
          if (chunk.done) {
            readEnd = 'CLOSED';
            break;
          }
          if (waiting?.observation && chunk.value.some(byte => byte !== 10 && byte !== 13)) {
            waiting.observation.received = true;
          }
          for (const c of decoder.decode(chunk.value, { stream: true })) {
            const observation = waiting?.observation;
            if (c === '\r' || c === '\n') {
              if (!discard && waiting && owner === waiting && waiting.match(tail)) {
                const resolve = waiting.resolve;
                waiting = null;
                if (observation) observation.matched = true;
                resolve(tail);
              } else if (observation?.partial && !discard) {
                observation.rejected = true;
              }
              if (observation) observation.partial = false;
              tail = ''; discard = false;
            } else if (c === '\0' || tail.length >= 4096) {
              if (observation) {
                observation.discarded = true;
                observation.partial = false;
              }
              discard = true; tail = '';
            } else if (!discard) {
              if (!tail) owner = waiting;
              tail += c;
              if (observation) observation.partial = true;
            } else if (observation) {
              observation.discarded = true;
            }
          }
        }
      } catch {
        readEnd = 'READ_ERROR';
      } finally { waiting?.resolve(null); waiting = null; }
    })();
    async function command(text, match, timeout = 4000, requireReply = false, observation, delivery) {
      requireOk(!done && !readEnd && !waiting && !writing && !/[\n\r]/.test(text), 'serialBusy');
      const until = Math.min(end, performance.now() + timeout);
      const bytes = encoder.encode(text + '\r');
      if (bytes.length > 2080) { bytes.fill(0); throw new InstallerError('lineTooLong'); }
      if (observation) observation.started = true;
      const reply = new Promise(resolve => { waiting = { match, resolve, observation }; });
      let sent = false, deadlineWon = false;
      async function exchange() {
        try {
          const chunkSize = bytes.length <= 64 ? bytes.length : 24;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            if (i) await sleep(35);
            requireOk(!done && !readEnd && performance.now() < until, 'stateTimeout');
            if (delivery) {
              // No await between the page/selection check and the first write.
              if (!i) delivery.begin();
              else delivery.check?.();
              delivery.stage = 'WRITE_UNKNOWN';
            }
            writing = writer.write(bytes.subarray(i, i + chunkSize));
            await writing;
            writing = null;
          }
          sent = true;
          // A late stream resolution cannot certify completion by the session deadline.
          if (delivery && !done && performance.now() < until) delivery.stage = 'NO_RECEIPT';
          if (observation) observation.sentInTime = performance.now() < until;
        } finally {
          // A timeout or abort does not return ownership of an outstanding write.
          bytes.fill(0);
        }
        return reply;
      }
      try {
        const result = await byDeadline(exchange(), until);
        if (result !== expired) return result;
        // A timer firing between clock ticks is not a rejected USB write.
        deadlineWon = true;
        if (sent && !requireReply) return null; // Existing status polls may receive no reply.
        done = true;
        throw new InstallerError('stateTimeout');
      } catch (error) {
        if (observation && !sent && !deadlineWon && performance.now() < until) observation.writeFailed = true;
        throw error;
      } finally {
        if (observation) observation.readEnd = readEnd;
        waiting?.resolve(null); waiting = null;
      }
    }
    const status = async (enrolling = false, observation) => parseStatus(await command('nodus alpha status',
      x => Boolean(parseStatus(x, enrolling)), 2500, false, observation) || '', enrolling);
    await sleep(220);
    async function bounded(operation, limit) {
      const previous = end;
      end = Math.min(end, performance.now() + limit);
      try {
        const value = await byDeadline(operation(), end);
        if (value === expired) { done = true; throw new InstallerError('stateTimeout'); }
        return value;
      } finally { end = previous; }
    }
    if (!done) return work({ command, status, bounded });
  }

  async function close() {
    await opening.catch(() => {}); // A late open must also be closed.
    if (opened) {
      const stopRead = reader?.cancel().catch(() => {});
      const stopWrite = writing && writer.abort().catch(() => {});
      await Promise.all([stopRead, reading, stopWrite, writing?.catch(() => {})]);
      reader?.releaseLock();
      writer?.releaseLock();
      await port.close();
    }
    sessions.delete(port);
  }

  let ok = false;
  try {
    const result = totalTimeout ? await byDeadline(run(), end) : await run();
    requireOk(result !== expired, 'stateTimeout');
    ok = true;
    return result;
  } finally {
    const timedOut = done || performance.now() >= end;
    done = true;
    waiting?.resolve(null);
    waiting = null;
    const cleanup = close();
    if (timedOut && !ok) cleanup.catch(() => {}); // Session remains blocked until close succeeds.
    else {
      const closed = await byDeadline(cleanup, performance.now() + 1000);
      if (ok) requireOk(closed !== expired, 'serialBusy');
    }
  }
}

export async function awaitState(session, predicate, ms, enrolling = false) {
  const until = performance.now() + ms;
  do {
    const data = await session.status(enrolling);
    if (data && predicate(data)) return data;
    await sleep(500);
  } while (performance.now() < until);
  throw new InstallerError('stateTimeout');
}

export async function publicIdentity(session, s, web = false) {
  const kind = web ? 'web-identity' : 'public-identity';
  const prefix = s.version + ' ' + s.build + ' ' + kind + ' boot=' + s.boot + ' origin_id_sha256=';
  const rx = web ? /^([a-f0-9]{64}) leaf_sha256=([a-f0-9]{64})$/ : /^([a-f0-9]{64})$/;
  const unavailable = web ? 'ERR web identity unavailable' : 'ERR public identity unavailable';
  const matches = line => line === unavailable || (line.startsWith(prefix) && rx.test(line.slice(prefix.length)));
  for (let attempt = 0; attempt < 3; attempt++) {
    const line = await session.command('nodus alpha ' + kind, matches, 2000);
    if (line === unavailable) {
      if (!web || attempt === 2) return null;
      await sleep(500);
    } else if (line) return rx.exec(line.slice(prefix.length)).slice(1);
  }
  throw new InstallerError('noReply', { stage: web ? 'stageWeb' : 'stageKey' });
}

export async function certifiedPanelName(session, state, leaf) {
  const prefix = state.version + ' ' + state.build + ' web-address boot=' + state.boot +
    ' leaf_sha256=' + leaf + ' host=';
  const name = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/;
  const reply = await session.command('nodus alpha web-address', line => line === 'ERR command' ||
    line === 'ERR web address unavailable' || (line.startsWith(prefix) && name.test(line.slice(prefix.length))), 2000);
  requireOk(reply, 'unconfirmed');
  if (reply === 'ERR command') return null; // Earlier firmware only reports its fingerprint.
  return reply.startsWith(prefix) ? reply.slice(prefix.length) : '';
}

export async function wifi(session, before, form, delivery) {
  const { ssid, password, name, region } = form;
  requireOk(encoder.encode(ssid).length >= 1 && encoder.encode(ssid).length <= 32 && !/[\0-\x1f\x7f]/.test(ssid) &&
    /^[\x20-\x7e]{8,63}$/.test(password), 'invalidWifi');
  const first = before.config_revision === '0';
  if (!first && (before.tx !== 'LOCKED' || before.repeater !== 'off')) {
    // Locking TX is a separate operation. Fence its writes without issuing a Wi-Fi receipt.
    const lockDelivery = delivery && { begin: () => delivery.check(), check: () => delivery.check() };
    await session.command('nodus alpha tx lock', line => line === 'TX request queued, check status', 1200, false, undefined, lockDelivery);
  }
  await awaitState(session, s => {
    delivery?.check();
    requireOk(s.boot === before.boot && s.build === before.build && s.version === before.version && s.config_revision === before.config_revision &&
      s.apply === before.apply && (!delivery || s.mesh_access === 'ready'), 'configChanged');
    return s.tx === 'LOCKED' && s.repeater === 'off' && (first ? s.apply === 'unconfigured' : s.apply !== 'unconfigured');
  }, 5500);
  const writeId = randomHex(16);
  const draft = { expectedRevision: before.config_revision, writeId, ssid, wifiPassphrase: password };
  if (first) requireOk(Number.isInteger(form.utcOffsetMinutes) && form.utcOffsetMinutes >= -720 &&
    form.utcOffsetMinutes <= 840, 'offsetHint');
  if (first) Object.assign(draft, { nodeName: name, region, repeater: false, wifiSecretAction: 'replace',
    brokerSecretAction: 'clear', brokerHost: '', brokerPort: 0, brokerUser: '', brokerPassword: '',
    operation: { ntpServer: 'pool.ntp.org', utcOffsetMinutes: form.utcOffsetMinutes, frontEnd: 0, txAllowed: false,
      meshcoretelEnabled: false, customEnabled: false, customTransport: 0, customEvents: 1,
      customMeshFormat: true, clockHome: false, displayAlwaysOn: false, contrastStep: 1 } });
  else draft.expectedBootId = before.boot;
  const prefix = first ? 'nodus alpha init-wifi ' + before.boot + ' ' : 'nodus alpha recover-wifi ';
  const json = JSON.stringify(draft).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  if (delivery) delivery.id = writeId;
  const ack = await session.command(prefix + json, line => /^Config status (0|[1-9]\d?)$/.test(line), 6000, false, undefined, delivery);
  if (ack && ack !== 'Config status 0') delivery?.refused();
  requireOk(!ack || ack === 'Config status 0', 'wifiRejected', { code: ack?.slice('Config status '.length) });
  const expected = String(BigInt(before.config_revision) + 1n);
  const addressDeadline = performance.now() + 65000;
  return await awaitState(session, s => {
    delivery?.check();
    requireOk(s.boot === before.boot && s.build === before.build && s.version === before.version && (!delivery || s.mesh_access === 'ready') && [before.config_revision, expected].includes(s.config_revision),
      'configChanged');
    if (s.config_revision !== expected) return false;
    requireOk(s.write_id === writeId, 'receiptMismatch');
    requireOk(s.tx === 'LOCKED' && s.repeater === 'off' && (!first || s.mqtt === 'disabled'), 'configChanged');
    const online = s.wifi === 'connected' && s.ip && s.ip !== '0.0.0.0';
    // Allow a fresh read at the end of DHCP wait. The caller still checks a second receipt.
    return (s.apply === 'applied' && online) || (s.apply !== 'unconfigured' && performance.now() >= addressDeadline);
  }, 70000);
}

// The service frame is private to the verified Installer session. Every save
// starts with a new challenge. No retry and no reconnect on ambiguous results.
export function checkAdmin(value, repeat) {
  requireOk(/^[\x21-\x7e]{12,15}$/.test(value) && !/["'\\\s]/.test(value), 'adminRules');
  requireOk(value === repeat, 'adminMismatch');
}

export async function accessState(session, state, identity, release, expected, observation) {
  requireOk(state.version === release.version && state.build === release.sourceId &&
    identity?.length === 2 && identity.every(x => /^[a-f0-9]{64}$/.test(x)), 'identityUnconfirmed');
  const query = randomHex(16);
  const line = await session.command('@N1? ' + query,
    s => s === '@N1 blocked' || s.startsWith('@N1 ' + query + ' '), 4000, false, observation);
  requireOk(line, 'accessNoResponse');
  requireOk(line !== '@N1 blocked', 'adminBlocked');
  const fields = line.split(' ');
  requireOk(fields.length === 10 && /^[FWS]$/.test(fields[2]) && /^[0-9a-f]{12}$/.test(fields[3]), 'accessMalformed');
  const [, , mode, mac, version, build, boot, key, leaf, nonce] = fields;
  requireOk(buildId.test(build) &&
    /^[0-9a-f]{16}$/.test(boot) && /^[0-9a-f]{64}$/.test(key) &&
    /^[0-9a-f]{64}$/.test(leaf), 'accessMalformed');
  requireOk(state.mesh_access !== undefined, 'accessMissing');
  requireOk(state.mesh_access === (mode === 'F' ? 'fresh' : 'ready'), 'accessConflict');
  requireOk(version === state.version && build === state.build && boot === state.boot &&
    key === identity[0] && leaf === identity[1] && (!expected ||
      (mac === expected.mac && (!expected.boot || boot === expected.boot) && key === expected.key && leaf === expected.leaf)), 'usbChanged');
  requireOk(mode === 'F' ? /^[0-9a-f]{32}$/.test(nonce) : nonce === '-', 'accessMalformed');
  if (mode === 'F') requireOk(state.tx === 'LOCKED' && state.repeater === 'off' &&
    state.config_revision === '0' && state.apply === 'unconfigured' &&
    state.wifi === 'disabled' && state.mqtt === 'disabled' && !state.ip && !state.write_id, 'accessInitial');
  return { mode, mac, key, leaf, nonce, boot };
}

export async function saveAdmin(session, binding, value, delivery) {
  checkAdmin(value, value);
  requireOk(binding.mode === 'F' && /^[a-f0-9]{32}$/.test(binding.nonce), 'accessMalformed');
  const nonce = binding.nonce;
  binding.nonce = '';
  const saved = '@N1 ' + nonce + ' saved';
  let response;
  try {
    response = await session.command('@N1! ' + nonce + ' ' + value.length + value,
      line => line === saved || line === '@N1 blocked' || line === '@N1 ' + nonce + ' blocked', 12000, true, undefined, delivery);
  } catch { throw new InstallerError('adminUnknown'); }
  if (response === '@N1 blocked') delivery.stage = 'BLOCKED';
  if (response === '@N1 ' + nonce + ' blocked') delivery.stage = 'REFUSED';
  requireOk(response === saved, 'adminUnknown');
  delivery.stage = 'CLOSE_AFTER_RECEIPT';
}
