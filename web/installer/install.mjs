import { initLanguage, InstallerError, t } from './language.mjs';
import { digest, freshMaterial, pending, remember, recover, forget } from './factory.mjs';
import { FS_SIZE, FLASH, withLoader, update, confirmInstall, firstInstall, readBackup, eraseForInstall, restoreBackup } from './flash.mjs';
import { inspectFlash } from './analysis.mjs';
import { checkPassphrase, openBackup, sealBackup } from './backup.mjs';
import { requireOk, requireIdlePort, withConsole as rawConsole, awaitState, publicIdentity, certifiedPanelName, wifi, randomHex, checkAdmin, accessState, saveAdmin } from './serial.mjs';

function withConsole(port, ...args) {
  return navigator.locks.request('nodus-transport', { ifAvailable: true }, lock => {
    requireOk(lock, 'otherTab');
    return rawConsole(port, ...args);
  });
}
function manualStep(key) {
  requireOk(confirm(t(key)), 'cancelled');
}
const $ = id => document.getElementById(id);
for (let minutes = -720; minutes <= 840; minutes += 15) {
  const absolute = Math.abs(minutes);
  const hh = String(Math.floor(absolute / 60)).padStart(2, '0');
  const mm = String(absolute % 60).padStart(2, '0');
  $('offset').add(new Option('UTC' + (minutes < 0 ? '−' : '+') + hh + ':' + mm, String(minutes)));
}
const usbAvailable = isSecureContext && !!navigator.serial && !!crypto.subtle && !!navigator.locks;
let release, selected, active = false, certifiedHost = '', codeTimer;
const setupOnly = typeof __SETUP_ONLY__ !== 'undefined' && __SETUP_ONLY__;
let lifetime = 0, pendingPassword, pendingNetwork, boundBoard;
// One transport lock spans both forms. Release completes only after USB cleanup.
let link;
async function closeLink() {
  const prior = link;
  if (!prior) return;
  link = undefined;
  clearTimeout(prior.timer);
  prior.release();
  await prior.finished;
}
function expireLater() {
  if (!link) return;
  clearTimeout(link.timer);
  link.timer = setTimeout(() => {
    if (active) return;
    clearDevice();
    message('stateTimeout', true);
    refresh();
  }, 300000);
}
async function setupConsole(port, work, retain, diagnosis, limit = 0) {
  if (link) {
    requireOk(link.port === port, 'usbChanged');
    const { session } = link;
    clearTimeout(link.timer);
    const result = await (limit ? session.bounded(() => work(session), limit) : work(session));
    if (!retain) await closeLink();
    return result;
  }
  if (route() !== 'setup') return withConsole(port, work, 0, limit, !!diagnosis);
  let deliver;
  const ready = new Promise(resolve => { deliver = resolve; });
  const held = { port };
  held.finished = withConsole(port, async session => {
    const result = await work(session);
    if (retain && result?.panel?.state.config_revision === '0' && result.current && selected === port) {
      const idle = new Promise(resolve => { held.release = resolve; });
      held.session = session;
      link = held;
      deliver(result);
      await idle;
    }
    return result;
  }, 0, limit, !!diagnosis, true);
  return Promise.race([ready, held.finished]);
}
const wifiIntent = 'nodus-pending-wifi';
let pendingReceipt;
function equalsReceipt(value, board, id) {
  return !!value && value.id === id &&
    ['mac','key','leaf','boot','revision','source'].every(k => value[k] === board[k]);
}
function readWifiIntent() {
  try {
    const raw = localStorage.getItem(wifiIntent);
    if (raw === null) return pendingReceipt;
    const value = JSON.parse(raw);
    if (pendingReceipt && !equalsReceipt(value, pendingReceipt, pendingReceipt.id)) throw new InstallerError('wifiStorage');
    if (value && /^[0-9a-f]{12}$/.test(value.mac) && /^[a-f0-9]{64}$/.test(value.key) &&
        /^[a-f0-9]{64}$/.test(value.leaf) && value.source === release.sourceId && /^[a-f0-9]{16}$/.test(value.boot) &&
        /^[0-9a-f]{32}$/.test(value.id) && /^\d{1,20}$/.test(value.revision)) return value;
  } catch { /* No implicit success if storage is unavailable. */ }
  throw new InstallerError('wifiStorage');
}
function sameIntent(board, id) {
  return equalsReceipt(readWifiIntent(), board, id);
}
function releaseWifi(id) {
  requireOk(readWifiIntent()?.id === id, 'wifiUnknown');
  localStorage.removeItem(wifiIntent);
  pendingReceipt = undefined;
  requireOk(!readWifiIntent(), 'wifiUnknown');
}
function networkDelivery(port, board, currentPage) {
  return {
    stage: 'BEFORE_SEND',
    check() {
      requireOk(currentPage() && selected === port && board === boundBoard, 'wifiBefore');
    },
    begin() {
      this.check();
      const previous = readWifiIntent();
      requireOk(!previous && !this.saved, 'wifiUnknown');
      const id = this.id;
      requireOk(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id), 'wifiBefore');
      try {
        const item = { ...board, id };
        localStorage.setItem(wifiIntent, JSON.stringify(item));
        // Read storage itself, never the in-memory fallback, before the first byte.
        requireOk(equalsReceipt(JSON.parse(localStorage.getItem(wifiIntent)), board, id), 'wifiStorage');
        pendingReceipt = item;
      } catch { throw new InstallerError('wifiStorage'); }
      this.saved = id;
    },
    refused() { this.check(); releaseWifi(this.saved); this.stage = 'REFUSED'; }
  };
}
if (setupOnly) {
  for (const element of document.querySelectorAll('[data-task]:not([data-task="setup"]), #files, [data-i18n="landingHardware"]')) element.hidden = true;
}
const freshHosts = new Map();
let lastState, currentLeaf = '', task = '';
let adminBoard, unconfirmedAdmin, accessReady = false;
let analysis, facts = {}, bootCheck, completed = false, verificationOnly = false;
let feedback, releaseError = '';
initLanguage(() => {
  renderMessage();
  if (releaseError) $('release').textContent = t('noRelease');
  if (lastState) {
    $('fingerprint').textContent = currentLeaf || t('noCert');
    readout(lastState);
  }
  if (analysis || Object.keys(facts).length) drawAnalysis();
  if (release) refresh();
});
// Opening native USB CDC on Windows can restart a Heltec before it has a complete status.
const bootStatusTimeoutMs = 45000;
function certifiedName(leaf) {
  let name = freshHosts.get(leaf);
  try { name ||= localStorage.getItem('nodus-usb-host-' + leaf); } catch { /* Storage is optional. */ }
  return localHost(name) ? name : '';
}
function localHost(name) {
  return typeof name === 'string' && name.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local$/i.test(name);
}
function renderMessage() {
  const { key, params, prefix, suffix, code, failed } = feedback || {};
  const phrases = [prefix && t(prefix), key && t(key, params), suffix && t(suffix)];
  $('result').textContent = phrases.filter(Boolean).join(' ');
  $('result').dataset.error = String(!!failed);
  $('support').hidden = !code;
  $('support-code').textContent = code ? '[' + code + ']' : '';
  $('feedback').hidden = !key;
}

function message(key, failed = false, { params, prefix, suffix, code } = {}) {
  feedback = { key, failed, params, prefix, suffix, code };
  renderMessage();
}
function stopProgress() {
  $('percent').hidden = $('progress').hidden = true;
  $('progress').removeAttribute('value');
}
function working(key) {
  message(key);
  stopProgress();
  $('progress').hidden = false;
}
function progress(fraction, label) {
  if (label && feedback?.key !== label) message(label);
  $('percent').hidden = $('progress').hidden = false;
  $('progress').value = fraction;
  $('percent').textContent = Math.floor(fraction * 100) + '%';
}
function route() {
  return task === 'recovery' ? $('recovery').value : task;
}
function installMode() {
  const step = route();
  if (verificationOnly && ['first', 'update'].includes(step)) return 'enroll';
  return ['first', 'update'].includes(step) && analysis ? (analysis.family === 'nodus' ? 'update' : 'first') : step;
}
function needsArchive() {
  return analysis && analysis.family !== 'empty' && !(analysis.family === 'nodus' && analysis.confidence === 'confirmed') &&
    ['first', 'update'].includes(installMode());
}
function drawAnalysis() {
  const list = $('facts');
  list.replaceChildren();
  const add = (name, value) => {
    const row = document.createElement('div'), label = document.createElement('dt'), content = document.createElement('dd');
    label.textContent = name; content.textContent = value || t('unknownFact'); row.append(label, content); list.append(row);
  };
  add(t('chip'), [facts.chip, facts.revision].filter(Boolean).join(' · '));
  add(t('memory'), facts.flashBytes ? (facts.flashBytes / 1048576) + ' MiB' : '');
  if (Number.isInteger(facts.psramMiB)) add('PSRAM', facts.psramMiB + ' MiB');
  add(t('protection'), facts.protected == null ? '' : t(facts.protected ? 'protectedFlash' : 'normalFlash'));
  add(t('profile'), t('confirmHardware'));
  if (analysis) {
    add(t('macLabel'), analysis.mac);
    add(t('version'), [analysis.family === 'unknown' ? '' : t('family_' + analysis.family), analysis.version,
      t(analysis.confidence)].filter(Boolean).join(' · '));
    add(t('layoutLabel'), [analysis.layout, analysis.active].filter(Boolean).join(' · '));
    for (const p of analysis.entries) add(p.label || '0x' + p.sub.toString(16), '0x' + p.start.toString(16) + ' · ' + (p.size / 1024) + ' KiB');
    const key = route() === 'restore' ? 'recommendRestore' : installMode() === 'enroll' ? (verificationOnly ? 'resumeFound' : 'checkKeyOnly') : analysis.family === 'empty' ? 'recommendEmpty' :
      analysis.family === 'nodus' ? 'recommendUpdate' : analysis.family === 'meshcore' ? 'recommendMesh' : 'recommendClean';
    $('recommendation').textContent = t(key);
  }
  $('analysis-result').hidden = !analysis;
  $('flash-details').hidden = false;
}
function refresh() {
  const step = installMode();
  const flash = ['first', 'update', 'enroll', 'restore'].includes(step);
  const connect = ['setup', 'wifi', 'access'].includes(step);
  const ready = Boolean(usbAvailable && release && !active);
  $('choices').hidden = !!task;
  $('workflow').hidden = !task;
  const place = task ? $('workflow-status') : $('choices');
  if ($('feedback').parentElement !== place) place.append($('feedback'));
  $('recovery-choice').hidden = task !== 'recovery';
  $('journey').hidden = !flash;
  const stage = completed || bootCheck || step === 'enroll' && analysis ? 2 : analysis ? 1 : 0;
  const stepNames = ['phaseBoard', step === 'restore' ? 'phaseRestore' : step === 'update' ? 'taskUpdate' : 'phaseInstall',
    step === 'restore' ? 'phaseCompare' : 'phaseBoot'];
  Array.from($('journey').children).forEach((item, index) => {
    item.textContent = t(stepNames[index]);
    item.classList.toggle('complete', completed || index < stage);
    if (index === stage && !completed) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  $('analysis-step').hidden = !flash || !!bootCheck || completed || (active && !!analysis);
  $('connect-prompt').hidden = !!analysis;
  $('analyze').disabled = !(ready && flash);
  $('flash-fields').hidden = !flash || !analysis || active || completed || !!bootCheck;
  $('boot-actions').hidden = !bootCheck || active;
  $('retry-boot').disabled = !ready || !bootCheck;
  $('return-files').hidden = step !== 'update' || !analysis;
  $('resume-note').hidden = step !== 'enroll' || completed || !!bootCheck;
  $('restore-help').hidden = step !== 'restore';
  const restoring = step === 'restore', archive = needsArchive();
  $('archive-fields').hidden = !(restoring || archive);
  $('archive-choice').hidden = !restoring && (!archive || typeof window.showSaveFilePicker === 'function');
  $('archive-confirm').hidden = restoring;
  $('archive-instruction').textContent = t(restoring ? 'restoreHint' : 'backupHint');
  $('install').textContent = t(restoring ? 'restoreAction' : step === 'update' ? 'updateAction' : step === 'enroll' ? 'recoverEnroll' : 'installAction');
  $('connect-fields').hidden = !connect;
  $('connect-hint').hidden = !!lastState;
  $('status').dataset.i18n = unconfirmedAdmin ? 'statusCheck' : lastState ? 'changeDevice' : 'connectDevice';
  $('status').textContent = t($('status').dataset.i18n);
  $('connect-hint').textContent = t('connectHint', { connectDevice: $('status').textContent });
  $('admin-form').hidden = !adminBoard;
  $('admin-save').disabled = !ready || !adminBoard;
  $('wireless').hidden = !accessReady || !lastState || lastState.build !== release?.sourceId || !['setup', 'wifi'].includes(step);
  $('wifi-recovery-hint').hidden = !lastState || lastState.config_revision === '0';
  $('access-fields').hidden = step !== 'access' || !lastState || !accessReady;
  const excluded = analysis && !['restore', 'enroll'].includes(installMode()) && analysis.family !== 'empty';
  if (excluded) {
    $('recommendation').textContent = t('freshOnly');
    $('flash-fields').hidden = true;
  }
  $('install').disabled = !(ready && flash && analysis && !completed && !bootCheck && !excluded && $('profile').checked);
  $('status').disabled = !(ready && connect);
  $('refresh-address').disabled = !(ready && connect && selected && !unconfirmedAdmin);
  $('code').disabled = !(accessReady && ready && step === 'access' && !$('panel').hidden && currentLeaf && lastState?.build === release.sourceId);
  if (setupOnly && lastState?.config_revision !== '0') $('wireless').hidden = true;
  $('wifi').disabled = !(ready && !$('wireless').hidden);
  if (lastState) addressHint(lastState);
  for (const id of ['back', 'next-setup', 'profile', 'recovery', 'receipt', 'admin-value', 'admin-repeat']) $(id).disabled = active;
}
function clearCode() {
  clearTimeout(codeTimer);
  $('owner-code').value = '';
  $('code-label').hidden = $('copy').hidden = true;
}

async function bytes(url, limit) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  requireOk(r.ok && !r.headers.get('content-type')?.includes('text/html') && r.body, 'fileMissing');
  const reader = r.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      requireOk(size <= limit, 'fileTooLarge');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const data = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { data.set(chunk, at); at += chunk.length; }
  return data;
}

async function file(name) {
  const info = release.files[name];
  requireOk(Number.isSafeInteger(info?.bytes) && info.bytes > 0 && info.bytes <= FLASH && /^[a-f0-9]{64}$/.test(info.sha256),
    'badManifestEntry');
  const data = await bytes(name, info.bytes);
  requireOk(data.length === info.bytes && await digest(data) === info.sha256, 'checksumFile', { name });
  return data;
}

function addressHint(state) {
  const hint = $('address-hint');
  let key = '';
  if (!$('panel').hidden || state.build !== release?.sourceId || unconfirmedAdmin) {
    hint.hidden = true;
    return;
  }
  if (adminBoard) key = 'noPasswordHint';
  else if (accessReady) {
    if (state.wifi === 'disabled') key = $('wireless').hidden ? 'wifiEntryElsewhere' : 'wifiEntryHint';
    else key = state.wifi === 'connecting' ? 'joiningHint' : 'addressHint';
  }
  hint.hidden = !key;
  hint.textContent = key ? t(key) : '';
}

function readout(s) {
  lastState = s;
  $('readings').hidden = false;
  $('version').textContent = s.version;
  $('build').textContent = s.build;
  $('network').textContent = ({ connected: t('connected'), connecting: t('connecting'), waiting: t('waitingWifi'),
    scheduled: t('scheduledWifi'), disabled: t('disabled') })[s.wifi];
  const address = s.wifi === 'connected' && s.ip && s.ip !== '0.0.0.0' ? s.ip : '';
  $('address').textContent = address || t('noAddress');
  $('initial').hidden = s.config_revision !== '0';
  $('panel').hidden = !address;
  addressHint(s);
  $('local').removeAttribute('href');
  $('local').hidden = true;
  if (!$('panel').hidden) {
    $('panel-name-label').hidden = Boolean(certifiedHost);
    const input = $('panel-name').value.trim().toLowerCase();
    const host = certifiedHost || (localHost(input) || input === s.ip ? input : '');
    $('local').hidden = !host;
    if (host) {
      $('local').href = 'https://' + host + '/';
      $('local').textContent = t('openLocal');
      $('local-host').textContent = host;
    }
    $('local-host').hidden = !host;
  }
}
function offerCA(material) {
  const a = $('ca');
  if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
  a.href = URL.createObjectURL(new Blob([material.ca], { type: 'application/x-pem-file' }));
  a.download = material.host + '-ca.pem'; a.hidden = false;
}

function serialOutcome(observation) {
  if (!observation.sentInTime) return observation.writeFailed ? 'WRITE_FAILED' : 'WRITE_TIMEOUT';
  const outcomes = [];
  if (observation.matched) outcomes.push('LATE_REPLY');
  if (observation.readEnd) outcomes.push(observation.readEnd);
  if (observation.discarded) outcomes.push('DISCARDED');
  if (observation.rejected) outcomes.push('REJECTED');
  if (observation.partial || (!outcomes.length && observation.received)) outcomes.push('INCOMPLETE');
  return outcomes.length ? outcomes.join(' / ') : 'NO_DATA';
}

async function readPanelAddress(session, state, identity, diagnosis) {
  const leaf = identity?.[1] || '';
  if (diagnosis) diagnosis.stage = 'ADDRESS';
  const name = leaf ? await certifiedPanelName(session, state, leaf) : '';
  const observation = diagnosis ? {} : undefined;
  if (diagnosis) diagnosis.stage = 'S2';
  let current;
  try { current = await session.status(false, observation); }
  finally {
    if (observation?.started && !current) diagnosis.outcome = serialOutcome(observation);
  }
  requireOk(current, 'stateTimeout');
  requireOk(current.boot === state.boot, 'configChanged');
  requireOk(current.build === state.build && current.version === state.version, 'buildDiffers');
  return { state: current, leaf, host: name ?? certifiedName(leaf) };
}

function showPanelAddress({ state, leaf, host }) {
  currentLeaf = leaf;
  certifiedHost = host;
  $('fingerprint').textContent = leaf || t('noCert');
  readout(state);
}

async function verifyBoot(port, expectedIdentity, expectedLeaf, oldBoot, enrolling = false) {
  return await withConsole(port, async session => {
    const s = await awaitState(session, x => x.build === release.sourceId && (!oldBoot || x.boot !== oldBoot), bootStatusTimeoutMs, enrolling);
    requireOk(s.version === release.version, 'buildDiffers');
    const identity = await publicIdentity(session, s, true);
    requireOk(identity && (!expectedIdentity || identity[0] === expectedIdentity) && (!expectedLeaf || identity[1] === expectedLeaf),
      'identityUnconfirmed');
    return readPanelAddress(session, s, identity);
  }, 8000);
}

async function enroll(port, id, material) {
  const pub = Uint8Array.from(material.pub.match(/../g), v => parseInt(v, 16));
  const expectedIdentity = await digest(pub);
  let before, verified;
  await withConsole(port, async session => {
    before = await awaitState(session, s => s.build === release.sourceId, bootStatusTimeoutMs, true);
    requireOk(before.version === release.version, 'buildDiffers');
    working('identifying');
    const current = await publicIdentity(session, before);
    if (current) {
      requireOk(current[0] === expectedIdentity, 'differentIdentity');
      const identity = await publicIdentity(session, before, true);
      requireOk(identity && identity[0] === expectedIdentity && identity[1] === material.leafSha, 'identityUnconfirmed');
      verified = await readPanelAddress(session, before, identity);
      return;
    }
    const empty = before.config_revision === '0' && before.apply === 'unconfigured';
    const notInitialized = before.config_revision === undefined && before.apply === undefined;
    requireOk((empty || notInitialized) && before.tx === 'LOCKED' && before.repeater === 'off',
      'freshConfig');
    // A reply may be lost after a successful import. The next boot is the authority;
    // never issue a second import to resolve an ambiguous acknowledgement.
    await session.command('nodus alpha import-identity ' + material.pub.toUpperCase(),
      x => x === 'OK identity copied, restart required' || x === 'ERR identity retained', 7000);
  }, 8000);
  if (!verified) {
    await withLoader(port, async () => {}, undefined, id.slice(0, 12));
    manualStep('startBoard');
    verified = await verifyBoot(port, expectedIdentity, material.leafSha, before.boot, true);
  }
  freshHosts.set(material.leafSha, material.host);
  try { localStorage.setItem('nodus-usb-host-' + material.leafSha, material.host); } catch { /* The open tab still knows the name. */ }
  verified.host = material.host;
  offerCA(material);
  const receipt = { mac: id.slice(0, 12), key: expectedIdentity, leaf: material.leafSha, source: release.sourceId };
  try { localStorage.setItem('nodus-board-' + receipt.mac, JSON.stringify(receipt)); } catch { /* Reconfirm on reconnect. */ }
  await forget(id);
  showPanelAddress(verified);
  return receipt;
}

async function install(port) {
  const mode = installMode();
  requireOk(mode === 'restore' || mode === 'enroll' || (mode === 'first' && analysis?.family === 'empty'), 'freshOnly');
  requireOk(['first', 'update', 'enroll', 'restore'].includes(mode) && analysis, 'chooseTask');
  const phrase = $('archive-phrase').value;
  const archiveNeeded = needsArchive();
  if (archiveNeeded || mode === 'restore') {
    checkPassphrase(phrase);
    if (archiveNeeded) requireOk(phrase === $('repeat-phrase').value, 'phraseMismatch');
  }
  requireOk($('profile').checked, 'chooseBoard');
  const warning = mode === 'restore' ? 'confirmRestore' : mode === 'update' ? 'confirmUpdate' :
    mode === 'enroll' ? 'confirmEnroll' : analysis.family === 'empty' ? 'confirmFresh' : 'confirmErase';
  requireOk(confirm(t('selectedBoard', { question: t(warning) })), 'cancelled');
  if (mode === 'restore') {
    const copy = await openBackup($('archive-file').files[0], analysis.mac, FLASH, phrase);
    try {
      working('restoring');
      await withLoader(port, async (rom, mac) => restoreBackup(rom, mac, copy, progress), undefined, analysis.mac, true);
      completed = true;
      message('restored');
    } finally { copy.bytes.fill(0); }
    return;
  }
  let backupHandle;
  if (archiveNeeded && window.showSaveFilePicker) {
    backupHandle = await window.showSaveFilePicker({ suggestedName: 'Nodus-' + analysis.mac + '.nodus-backup',
      types: [{ description: t('archiveFile'), accept: { 'application/octet-stream': ['.nodus-backup'] } }] });
  }
  let receipt, prior;
  if (mode === 'update') {
    const receiptFile = $('receipt').files[0];
    if (receiptFile) {
      requireOk(receiptFile.size <= 4096, 'receiptTooLarge');
      receipt = JSON.parse(await receiptFile.text());
    }
    prior = await withConsole(port, async session => {
      const state = await awaitState(session, () => true, bootStatusTimeoutMs);
      const identity = await publicIdentity(session, state, true);
      requireOk(identity && (!receipt || identity[0] === receipt.publicIdentitySha256), 'receiptIdentity');
      return { boot: state.boot, identity: identity[0], leaf: identity[1] };
    });
  }
  working('checkingFiles');
  const app = mode === 'enroll' ? null : await file('firmware.bin');
  const table = mode === 'enroll' ? null : await file('partitions.bin');
  const factory = mode === 'first' ? await file('factory.bin') : null;
  let freshId, prepared, changed;
  working('checkingBoard');
  await withLoader(port, async (rom, mac) => {
    requireOk(mac === analysis.mac, 'usbChanged');
    const current = await inspectFlash(rom, mac, release, progress);
    requireOk(['family', 'confidence', 'version', 'tableSha256', 'headerSha256', 'active'].every(key => current[key] === analysis[key]),
      'analyzeAgain');
    const id = mac + ':' + release.files['firmware.bin'].sha256;
    let copy;
    try {
      if (archiveNeeded) {
        working('readingBackup');
        const acquired = await readBackup(rom, progress);
        try {
          let selectedFile;
          if (backupHandle) {
            selectedFile = await backupHandle.getFile();
            if (selectedFile.size === 0) {
              const archive = await sealBackup(acquired.bytes, mac, acquired.romMd5, phrase);
              const stream = await backupHandle.createWritable();
              try { await stream.write(archive); await stream.close(); }
              catch (error) { await stream.abort().catch(() => {}); throw error; }
              selectedFile = await backupHandle.getFile();
            }
          } else if ($('archive-file').files.length) selectedFile = $('archive-file').files[0];
          else {
            const archive = await sealBackup(acquired.bytes, mac, acquired.romMd5, phrase);
            const a = document.createElement('a');
            a.href = URL.createObjectURL(archive); a.download = 'Nodus-' + mac + '.nodus-backup'; a.click();
            const url = a.href; setTimeout(() => URL.revokeObjectURL(url), 30000);
            throw new InstallerError('reopenArchive');
          }
          working('backupVerify');
          copy = await openBackup(selectedFile, mac, FLASH, phrase);
          requireOk(copy.sha256 === await digest(acquired.bytes) && copy.romMd5 === acquired.romMd5, 'flashChanged');
        } finally { acquired.bytes.fill(0); }
      }
      if (mode === 'update') {
        working('checkingFlash');
        changed = await update(rom, mac, app, table, receipt, progress, copy);
        return;
      }
      freshId = id;
      let saved = await pending(id);
      if (mode === 'enroll') {
        requireOk(saved, 'noPending');
        // A stored key envelope does not prove that the matching image booted.
        // Repeat the ROM check even after a previous write journal has closed.
        requireOk(current.family === 'nodus' && current.confidence === 'confirmed' &&
          current.version === release.version && current.active === 'app0' &&
          current.tableSha256 === release.files['partitions.bin'].sha256, 'interruptedDiffers');
        await confirmInstall(rom, mac, release.files['firmware.bin'].sha256, async () => {
          const factory = await file('factory.bin');
          const { bytes } = await recover(id, saved);
          return { factory, bytes };
        }, progress);
        prepared = saved;
        return;
      }
      let blank = current.family === 'empty';
      requireOk(blank || saved || copy, 'useUpdate');
      if (!saved) {
        const packed = await file('fresh-fs.gz');
        const template = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
        requireOk(template.length === FS_SIZE && await digest(template) === release.template.sha256, 'badTemplate');
        const material = await freshMaterial(mac, template, release.template.fields);
        try { saved = await remember(id, material); } finally { material.bytes.fill(0); }
      }
      const material = await recover(id, saved);
      try {
        if (!blank && copy) {
          requireOk(confirm(t('eraseVerified')), 'cancelled');
          working('erasing');
          await eraseForInstall(rom, mac, copy, progress);
          blank = true;
        }
        working('writing');
        await firstInstall(rom, release, factory, app, table, material.bytes, blank, progress);
        prepared = saved;
      } finally { material.bytes.fill(0); }
    } finally { copy?.bytes.fill(0); }
  }, undefined, analysis.mac, mode === 'enroll' ? 'resume' : false);
  bootCheck = { mode, prior, changed, freshId, prepared };
  manualStep('startBoard');
  await finishBoot(port);
}

async function finishBoot(port) {
  const { mode, prior, changed, freshId, prepared } = bootCheck;
  refresh();
  working('awaitBoot');
  if (mode === 'update') {
    showPanelAddress(await verifyBoot(port, prior.identity, prior.leaf, prior.boot));
    message(changed ? 'updated' : 'alreadyCurrent');
  } else {
    const receipt = await enroll(port, freshId, prepared);
    bootCheck = null;
    completed = true;
    // Enrollment is committed. A failed read can only resume against this receipt.
    unconfirmedAdmin = receipt;
    const current = await withConsole(port, session => inspectAccess(session, receipt));
    unconfirmedAdmin = null;
    presentAccess(current);
    return;
  }
  bootCheck = null;
  completed = true;
  $('next-setup').hidden = false;
}

function presentAccess({ mac, key, leaf, mode, boot }) {
  boundBoard = { mac, key, leaf, boot, source: release.sourceId, revision: lastState?.config_revision };
  accessReady = mode !== 'F';
  adminBoard = accessReady ? null : { mac, key, leaf, boot };
  $('next-setup').hidden = !accessReady || route() === 'setup';
  message(accessReady ? 'adminExists' : 'adminStep');
  refresh();
}

async function inspectAccess(session, expected, delivery) {
  if (delivery) delivery.step = 'STATUS';
  const state = await awaitState(session, () => true, bootStatusTimeoutMs);
  requireOk(state.build === release.sourceId, 'identityUnconfirmed');
  if (delivery) delivery.step = 'IDENTITY';
  const identity = await publicIdentity(session, state, true);
  if (delivery) delivery.step = 'ACCESS';
  return accessState(session, state, identity, release, expected);
}

async function assignAdmin(port, currentPage) {
  const value = $('admin-value').value, repeat = $('admin-repeat').value;
  $('admin-form').reset();
  checkAdmin(value, repeat);
  const expected = adminBoard;
  const delivery = { stage: 'BEFORE_SEND', step: 'OPEN', begin() {
    requireOk(currentPage() && selected === port && !unconfirmedAdmin, 'adminBefore');
    unconfirmedAdmin = expected;
  } };
  pendingPassword = delivery;
  adminBoard = null;
  try {
    requireOk(port && expected && !unconfirmedAdmin, 'adminUnknown');
    if (!link) requireIdlePort(port);
    const existing = await navigator.locks.request('nodus-usb-' + expected.mac, { ifAvailable: true }, lock => {
      requireOk(lock, 'otherTab');
      requireOk(currentPage() && selected === port, 'adminBefore');
      return setupConsole(port, async session => {
        const current = await inspectAccess(session, expected, delivery);
        requireOk(currentPage() && selected === port, 'adminBefore');
        if (current.mode !== 'F') return current;
        await saveAdmin(session, current, value, delivery);
        if (link) {
          const check = await inspectAccess(session, expected, delivery);
          requireOk(check.mode === 'W' || check.mode === 'S', 'adminUnknown');
        }
        return null;
      }, true, false, 12000);
    });
    if (!currentPage()) return;
    // A retained session also checks the changed mode with a new challenge.
    unconfirmedAdmin = null;
    if (existing) { presentAccess(existing); return; }
    accessReady = true;
    $('next-setup').hidden = route() === 'setup';
    if (route() === 'setup') $('wireless').open = true;
    message('adminSaved');
  } catch (error) {
    if (!currentPage()) return;
    clearAccess();
    // Only fixed messages may cross the boundary of the secret operation.
    const { stage, step } = delivery;
    if (stage === 'BEFORE_SEND') {
      const known = ['usbChanged', 'adminBlocked', 'otherTab', 'identityUnconfirmed', 'accessNoResponse',
        'accessMalformed', 'accessMissing', 'accessConflict', 'accessInitial', 'serialBusy'];
      const reason = error instanceof InstallerError && known.includes(error.key) ? error.key : '';
      throw new InstallerError('adminBefore', {}, step + ' / BEFORE_SEND', reason);
    }
    const label = { BLOCKED: 'adminGeneral', REFUSED: 'adminRefusal', WRITE_UNKNOWN: 'adminTransfer',
      NO_RECEIPT: 'adminNoReceipt', CLOSE_AFTER_RECEIPT: 'adminReceiptClose' }[stage];
    throw new InstallerError(label, {}, stage, '', 'adminInspect');
  } finally {
    if (pendingPassword === delivery) pendingPassword = undefined;
  }
}

async function setup(port, action, diagnosis, currentPage) {
  const board = boundBoard;
  if (action !== 'wifi') return inspectSetup(port, action, diagnosis, currentPage);
  requireOk(board && board.source === release.sourceId, 'usbChanged');
  const delivery = networkDelivery(port, board, currentPage);
  pendingNetwork = delivery;
  try {
    await navigator.locks.request('nodus-usb-' + board.mac, { ifAvailable: true }, async lock => {
      requireOk(lock, 'otherTab');
      delivery.check();
      requireOk(!readWifiIntent(), 'wifiUnknown');
      await inspectSetup(port, action, diagnosis, currentPage, delivery);
    });
  } catch (error) {
    if (delivery.saved && delivery.stage !== 'REFUSED') throw new InstallerError('wifiUnknown');
    throw error;
  } finally { if (pendingNetwork === delivery) pendingNetwork = null; }
}

async function inspectSetup(port, action, diagnosis, currentPage, delivery) {
  const uncertain = readWifiIntent();
  const expected = uncertain || unconfirmedAdmin || boundBoard;
  const result = await setupConsole(port, async session => {
    if (diagnosis) diagnosis.stage = 'S1';
    const before = await awaitState(session, () => true, bootStatusTimeoutMs);
    if (diagnosis) diagnosis.stage = 'IDENTITY';
    const identity = await publicIdentity(session, before, true);
    if (action !== 'status') requireOk(!currentLeaf || currentLeaf === identity?.[1], 'usbChanged');
    const panel = await readPanelAddress(session, before, identity, diagnosis);
    const { state } = panel;
    if (diagnosis) diagnosis.stage = 'ACCESS';
    if (expected) requireOk(state.build === release.sourceId, 'usbChanged');
    if (delivery) {
      delivery.check();
      if (setupOnly || state.config_revision === '0') requireOk(state.config_revision === '0' && state.apply === 'unconfigured' &&
        state.wifi === 'disabled' && state.mqtt === 'disabled' && !state.ip && !state.write_id &&
        state.tx === 'LOCKED' && state.repeater === 'off', 'configChanged');
      requireOk(state.config_revision === boundBoard.revision && state.config_revision === before.config_revision &&
        state.apply === before.apply && state.mesh_access === before.mesh_access && state.mesh_access === 'ready' &&
        state.tx === before.tx && state.repeater === before.repeater, 'configChanged');
    }
    const observation = diagnosis ? {} : undefined;
    let current = null;
    try {
      if (state.build === release.sourceId) {
        current = await accessState(session, state, identity, release, expected, observation);
      }
    } catch (error) {
      if (observation?.started) {
        if (!observation.sentInTime || (error instanceof InstallerError && error.key === 'accessNoResponse')) {
          diagnosis.outcome = serialOutcome(observation);
        } else if (error instanceof InstallerError && error.key === 'accessMalformed') {
          diagnosis.outcome = 'INVALID_FRAME';
        } else if (error instanceof InstallerError && error.key === 'adminBlocked') {
          diagnosis.outcome = 'DENIED';
        }
      }
      throw error;
    }
    requireOk(currentPage() && selected === port, 'usbChanged');
    if (diagnosis) diagnosis.stage = 'CLOSE';
    if (uncertain) {
      requireOk(action === 'status' || action === 'refresh-address', 'wifiUnknown');
      const matches = s => s.boot === uncertain.boot && s.build === uncertain.source &&
        s.write_id === uncertain.id && s.apply !== 'unconfigured' && s.mesh_access === 'ready' &&
        s.tx === 'LOCKED' && s.repeater === 'off' &&
        (uncertain.revision !== '0' || s.mqtt === 'disabled') &&
        BigInt(s.config_revision) === BigInt(uncertain.revision) + 1n;
      requireOk(matches(before) && matches(state) && state.apply === 'applied' &&
        BigInt(state.uptime_ms) > BigInt(before.uptime_ms), 'wifiUnknown');
    }
    if (current?.mode === 'F' || action === 'status' || action === 'refresh-address') return { panel, current };
    requireOk(current, 'buildDiffers');
    if (action === 'wifi') {
      const shift = $('offset').value;
      const form = { utcOffsetMinutes: shift === 'auto' ? -new Date().getTimezoneOffset() : Number(shift), ssid: $('ssid').value, password: $('password').value, name: $('name').value, region: $('region').value.toUpperCase() };
      requireOk(state.config_revision !== '0' || (form.name.trim() && /^[A-Z]{3}$/.test(form.region)), 'enterNameRegion');
      if (state.config_revision !== '0') requireOk(confirm(t('confirmWifi')), 'cancelled');
      $('password').value = '';
      message('waitWifi');
      const s = await wifi(session, state, form, delivery);
      delivery.check();
      const afterIdentity = await publicIdentity(session, s, true);
      requireOk(afterIdentity?.[0] === current.key && afterIdentity[1] === current.leaf, 'usbChanged');
      const final = await readPanelAddress(session, s, afterIdentity);
      delivery.check();
      requireOk(BigInt(final.state.uptime_ms) > BigInt(s.uptime_ms) &&
        final.state.config_revision === s.config_revision && final.state.write_id === delivery.id &&
        final.state.mesh_access === 'ready' && final.state.apply === 'applied' &&
        final.state.tx === 'LOCKED' && final.state.repeater === 'off' &&
        (state.config_revision !== '0' || final.state.mqtt === 'disabled'), 'configChanged');
      return { panel: final, current };
    } else {
      requireOk(state.wifi === 'connected' && state.ip && identity, 'needWifi');
      const token = randomHex(32);
      requireOk(await session.command('nodus alpha token ' + state.boot + ' ' + token, x => x === 'OK edit window' || x === 'ERR token') === 'OK edit window',
        'codeFailed');
      return { panel, current, token };
    }
  }, action === 'status' && !uncertain, diagnosis);

  if (!currentPage() || selected !== port) return;
  // Keep the recovery binding until transport cleanup and all checks succeed.
  const { current, panel, token } = result;
  const { state } = panel;
  if (diagnosis) diagnosis.stage = 'BINDING';
  if (current && !delivery && action === 'status') {
    let receipt;
    try { receipt = JSON.parse(localStorage.getItem('nodus-board-' + current.mac)); } catch { /* Check manually. */ }
    if (receipt) {
      requireOk(receipt.mac === current.mac && receipt.source === release.sourceId &&
        receipt.key === current.key && receipt.leaf === current.leaf, 'usbChanged');
    } else {
      requireOk(confirm([t('adminCheck'), '', t('macLabel'), current.mac, t('keyLabel'), current.key,
        t('fingerprint'), current.leaf].join('\n')), 'cancelled');
    }
  }
  if (uncertain) {
    requireOk(current && current.mode !== 'F' && state.apply === 'applied' &&
      state.write_id === uncertain.id && BigInt(state.config_revision) === BigInt(uncertain.revision) + 1n, 'wifiUnknown');
    await navigator.locks.request('nodus-usb-' + uncertain.mac, { ifAvailable: true }, lock => {
      requireOk(lock && currentPage() && selected === port, 'wifiUnknown');
      requireOk(sameIntent(uncertain, uncertain.id), 'wifiUnknown');
      releaseWifi(uncertain.id);
    });
    if (!currentPage() || selected !== port) return;
  }
  if (delivery) {
    delivery.check();
    requireOk(sameIntent(boundBoard, delivery.id), 'wifiUnknown');
    releaseWifi(delivery.id);
  }
  if (current) boundBoard = { mac: current.mac, key: current.key, leaf: current.leaf,
    source: state.build, boot: state.boot, revision: state.config_revision };
  if (diagnosis) diagnosis.stage = '';
  showPanelAddress(panel);
  unconfirmedAdmin = null;
  if (current?.mode === 'F') return presentAccess(current);
  accessReady = !!current;
  adminBoard = null;
  if (current?.mode === 'W' && action === 'status' && state.config_revision === '0') {
    presentAccess(current);
    $('wireless').open = true;
  } else if (action === 'status' || action === 'refresh-address') {
    $('wireless').open = route() === 'wifi' || (route() === 'setup' && state.wifi !== 'connected');
    let status = uncertain && $('panel').hidden ? 'wifiSavedOffline' : 'stateRead';
    if (!current) status = 'buildDiffers';
    else if (route() === 'access' && $('panel').hidden) status = 'needWifi';
    message(status);
  } else if (action === 'wifi') {
    message(state.wifi === 'connected' && state.ip && state.ip !== '0.0.0.0' ? 'wifiDone' : 'wifiSavedOffline');
  } else {
    $('owner-code').value = token; $('code-label').hidden = $('copy').hidden = false;
    codeTimer = setTimeout(clearCode, 600000);
    message('codeReady');
  }
}

async function action(kind) {
  if (setupOnly && (route() !== 'setup' || !['admin-save','status','refresh-address','wifi'].includes(kind))) return;
  const epoch = lifetime;
  const currentPage = () => epoch === lifetime;
  if (active || $(kind).disabled) {
    if (kind === 'admin-save') $('admin-form').reset();
    return;
  }
  // A reconnect starts an independent read. Retain only the stage and outcome.
  const diagnosis = kind === 'status' && route() === 'setup' ? { stage: 'PORT' } : undefined;
  active = true;
  if (kind === 'status' && lastState && !unconfirmedAdmin) boundBoard = null;
  if (kind === 'analyze' || kind === 'status') clearDevice();
  if (kind === 'refresh-address') {
    clearAccess();
    lastState = null;
    $('readings').hidden = $('panel').hidden = true;
    $('local').removeAttribute('href');
  }
  refresh(); clearCode(); stopProgress();
  try {
    if (kind === 'admin-save') {
      await assignAdmin(selected, currentPage);
      return;
    }
    if (!selected || ['analyze', 'status'].includes(kind)) {
      const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x303a, usbProductId: 0x1001 }] });
      if (!currentPage()) return;
      selected = port;
    }
    if (!link) requireIdlePort(selected);
    requireOk(!unconfirmedAdmin || kind === 'status', 'adminUnknown');
    if (kind === 'analyze') {
      working('analyzing');
      analysis = await withLoader(selected, (rom, mac) => inspectFlash(rom, mac, release, progress), current => {
        facts = { ...current }; drawAnalysis();
      }, undefined, route() === 'enroll' ? 'resume' : route() === 'restore');
      verificationOnly = analysis.family === 'nodus' && analysis.confidence === 'confirmed' &&
        !!(await pending(analysis.mac + ':' + release.files['firmware.bin'].sha256));
      drawAnalysis(); message('');
    } else if (kind === 'install') {
      await install(selected);
      $('archive-phrase').value = $('repeat-phrase').value = '';
    } else if (kind === 'retry-boot') {
      working('checkingBoard');
      // Reconfirm the MAC before a retry that may still enroll the key.
      if (bootCheck.mode !== 'update') {
        await withLoader(selected, async () => {}, undefined, analysis.mac);
        manualStep('startBoard');
      }
      await finishBoot(selected);
    } else {
      if (diagnosis) diagnosis.stage = 'OPEN';
      await setup(selected, kind, diagnosis, currentPage);
    }
  } catch (e) {
    // A client-side validation error has not touched the stream or the board.
    if (!(kind === 'admin-save' && e instanceof InstallerError && ['adminRules','adminMismatch'].includes(e.key))) {
      await closeLink().catch(() => {}); // Failed close leaves the port quarantined.
    }
    if (!currentPage()) return;
    if (kind === 'code' || kind === 'wifi') clearAccess();
    if (kind === 'wifi') $('password').value = '';
    if (kind === 'install') $('archive-phrase').value = $('repeat-phrase').value = '';
    const hint = ({ NotFoundError: 'portCancelled', NetworkError: 'portBusy', SecurityError: 'needPermission' })[e.name];
    const problem = e instanceof InstallerError ? e : new InstallerError(hint || 'unconfirmed');
    if (route() === 'update' && ['needReceipt', 'receiptIdentity'].includes(problem.key)) $('return-files').open = true;
    if (diagnosis?.stage) problem.code = [diagnosis.stage, diagnosis.outcome].filter(Boolean).join(' / ');
    if (bootCheck) problem.prefix = bootCheck.mode === 'first' ? 'saveRecorded' : 'bootFailed';
    else if (kind === 'install' && ['writing', 'verifyingWrite', 'restoring'].includes(feedback?.key)) {
      if (problem.key !== 'writeInterrupted') problem.prefix = 'writeInterrupted';
      if (!setupOnly) {
        clearDevice();
        $('profile').checked = false;
      }
    }
    else if (['install', 'retry-boot'].includes(kind) && completed && unconfirmedAdmin) problem.suffix = 'verifyByUSB';
    message(problem.key, true, problem);
  } finally {
    stopProgress();
    active = false;
    expireLater();
    refresh();
    if (currentPage() && !$('feedback').hidden && ['install', 'retry-boot'].includes(kind)) $('result').focus();
    else if (kind === 'analyze' && analysis) $('profile').focus();
    else if (adminBoard) $('admin-value').focus();
  }
}

function clearAccess() {
  $('admin-form').reset();
  adminBoard = null; accessReady = false;
  $('next-setup').hidden = true;
}

function clearDevice() {
  closeLink().catch(() => {});
  $('offset').value = 'auto';
  clearAccess();
  selected = lastState = null;
  analysis = bootCheck = null; facts = {}; verificationOnly = completed = false;
  $('flash-details').hidden = true; $('flash-details').open = false;
  $('analysis-result').hidden = true; $('recommendation').textContent = '';
  $('archive-phrase').value = $('repeat-phrase').value = $('archive-file').value = '';
  certifiedHost = currentLeaf = '';
  clearCode();
  for (const id of ['ssid', 'password', 'name', 'region', 'panel-name']) $(id).value = '';
  for (const id of ['panel', 'readings', 'ca', 'progress']) $(id).hidden = true;
  if ($('ca').href.startsWith('blob:')) URL.revokeObjectURL($('ca').href);
  $('ca').removeAttribute('href');
  $('local').removeAttribute('href');
  $('wireless').open = $('usb-details').open = false;
}
function resetStep() {
  clearDevice();
  $('profile').checked = false;
  $('receipt').value = '';
  $('return-files').open = false;
  message('');
  refresh();
}
const titles = { first: 'taskFirst', update: 'taskUpdate', setup: 'taskSetup', recovery: 'taskRecovery' };
function chooseTask(next, keepDevice = false) {
  if (active || (setupOnly && next && next !== 'setup')) return;
  const previous = task;
  task = next;
  $('recovery').value = '';
  if (keepDevice && next === 'setup' && selected && lastState && currentLeaf) {
    $('flash-details').hidden = true;
    $('receipt').value = '';
    $('next-setup').hidden = $('progress').hidden = true;
    $('wireless').open = lastState.wifi !== 'connected';
    message('');
    refresh();
  } else resetStep();
  if (next) {
    $('task-title').dataset.i18n = titles[next];
    $('task-title').textContent = t(titles[next]);
    $('task-title').focus();
  } else {
    document.querySelector('[data-task="' + previous + '"]').focus();
  }
  showAvailability();
}
document.querySelectorAll('[data-task]').forEach(button => {
  button.onclick = () => chooseTask(button.dataset.task);
});
$('back').onclick = () => chooseTask('');
$('next-setup').onclick = () => chooseTask('setup', true);
$('recovery').onchange = () => { resetStep(); showAvailability(); };
for (const id of ['analyze', 'install', 'retry-boot', 'status', 'refresh-address', 'code']) $(id).onclick = () => void action(id);
$('admin-form').onsubmit = event => {
  event.preventDefault();
  void action('admin-save');
};
$('wifi-form').onsubmit = event => {
  event.preventDefault();
  void action('wifi');
};
$('receipt').onchange = refresh;
$('profile').onchange = () => {
  $('receipt').value = '';
  message('');
  refresh();
  showAvailability();
};
$('panel-name').oninput = () => { if (lastState) readout(lastState); };
$('local').addEventListener('click', () => {
  const name = $('panel-name').value.trim().toLowerCase();
  if (currentLeaf && !certifiedHost && localHost(name)) {
    try { localStorage.setItem('nodus-usb-host-' + currentLeaf, name); } catch { /* Optional preference. */ }
  }
});
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('owner-code').value); message('copied'); }
  catch { $('owner-code').select(); message('copyManually'); }
};
function showAvailability() {
  if (!release) message(releaseError || 'loading', !!releaseError);
  else if (!usbAvailable) message('desktopUsb');
}
window.addEventListener('pagehide', () => {
  ++lifetime;
  const interrupted = pendingPassword;
  clearDevice();
  if (interrupted) {
    const { step, stage } = interrupted;
    if (stage === 'BEFORE_SEND') message('adminBefore', true, {code: step + ' / BEFORE_SEND'});
    else {
      const key = { WRITE_UNKNOWN: 'adminTransfer', NO_RECEIPT: 'adminPageUnknown',
        BLOCKED: 'adminGeneral', REFUSED: 'adminRefusal', CLOSE_AFTER_RECEIPT: 'adminPageSaved' }[stage];
      message(key, true, {code:stage, suffix:'adminInspect'});
    }
  } else if (pendingNetwork) message(pendingNetwork.saved ? 'wifiUnknown' : 'wifiBefore', true);
  else if (unconfirmedAdmin) message('adminUnknown', true);
  else message('');
  refresh();
});
window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
try {
  requireOk(isSecureContext && crypto.subtle, 'desktopUsb');
  const raw = await bytes('release.json', 16384);
  requireOk(await digest(raw) === __RELEASE_SHA__, 'badManifest');
  release = JSON.parse(new TextDecoder().decode(raw));
  requireOk(release.schema === 1, 'badSchema');
  $('release').removeAttribute('data-i18n');
  $('release').textContent = release.version;
  refresh();
  message('');
  showAvailability();
} catch (e) {
  release = null; releaseError = e instanceof InstallerError ? e.key : 'fileMissing';
  $('release').removeAttribute('data-i18n'); $('release').textContent = t('noRelease');
  refresh(); showAvailability();
}
