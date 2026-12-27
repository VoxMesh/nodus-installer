import { InstallerError } from './language.mjs';
import 'reflect-metadata';
import { BasicConstraintsExtension, ExtendedKeyUsage, ExtendedKeyUsageExtension, KeyUsageFlags, KeyUsagesExtension,
  SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509';

const encoder = new TextEncoder();
const day = 86400000;
export const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
export const digest = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
const fromBase64Url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function freshIdentity() {
  for (let attempt = 0; attempt < 16; attempt++) {
    const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    if (pub[0] === 0 || pub[0] === 255) continue;
    const seed = fromBase64Url((await crypto.subtle.exportKey('jwk', pair.privateKey)).d);
    const expanded = new Uint8Array(await crypto.subtle.digest('SHA-512', seed));
    seed.fill(0);
    expanded[0] &= 248;
    expanded[31] = (expanded[31] & 63) | 64;
    const bytes = new Uint8Array(96);
    bytes.set(pub);
    bytes.set(expanded, 32);
    expanded.fill(0);
    return bytes;
  }
  throw new InstallerError('identityCreate');
}

async function certificates(host) {
  const alg = { name: 'ECDSA', namedCurve: 'P-256' };
  const root = await crypto.subtle.generateKey(alg, false, ['sign', 'verify']);
  const device = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const issuer = 'CN=' + host + ' owner CA';
  const common = { notBefore: new Date(Date.now() - day), signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' } };
  const ca = await X509CertificateGenerator.createSelfSigned({ ...common, name: issuer, keys: root,
    notAfter: new Date(Date.now() + 3650 * day), extensions: [new BasicConstraintsExtension(true, 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true)] });
  const leaf = await X509CertificateGenerator.create({ ...common, issuer, subject: 'CN=' + host,
    publicKey: device.publicKey, signingKey: root.privateKey, notAfter: new Date(Date.now() + 365 * day),
    extensions: [new BasicConstraintsExtension(false, undefined, true),
      new SubjectAlternativeNameExtension([{ type: 'dns', value: host }]),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)] });
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', device.privateKey));
  const body = btoa(String.fromCharCode(...der)).match(/.{1,64}/g).join('\n');
  der.fill(0);
  return { ca: ca.toString('pem'), leafSha: await digest(leaf.rawData), cert: encoder.encode(leaf.toString('pem') + '\n'),
    key: encoder.encode('-----BEGIN PRIVATE KEY-----\n' + body + '\n-----END PRIVATE KEY-----\n') };
}

export async function freshMaterial(mac, template, fields) {
  const host = 'nodus-' + mac + '.local';
  const identity = await freshIdentity();
  const pub = hex(identity.slice(0, 32));
  const { ca, leafSha, cert, key } = await certificates(host);
  const bytes = template.slice();
  for (const [name, value] of Object.entries({ identity, cert, key })) {
    const spans = fields[name];
    const capacity = spans.reduce((total, [, length]) => total + length, 0);
    if (value.length > capacity || (name === 'identity' && capacity !== value.length)) throw new InstallerError('fsSize');
    let offset = 0;
    for (const [start, length] of spans) {
      if (start < 0 || start + length > bytes.length || bytes.subarray(start, start + length).some(x => x !== 0))
        throw new InstallerError('fsDamaged');
      bytes.fill(10, start, start + length);
      bytes.set(value.subarray(offset, offset + length), start);
      offset += length;
    }
    value.fill(0);
  }
  return { host, pub, ca, leafSha, bytes };
}

// Keep the pending first write bound to its origin, board and release across an unplug.
// Delete the encrypted filesystem after physical USB proves the same identity and TLS leaf.
async function withStore(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('nodus-usb-first-install', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('boards');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new InstallerError('browserStorage'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('boards', mode);
      const req = operation(tx.objectStore('boards'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(new InstallerError('browserStorage'));
    });
  } finally { db.close(); }
}

export const pending = id => withStore('readonly', s => s.get(id));
export const forget = id => withStore('readwrite', s => s.delete(id));

export async function remember(id, material) {
  const { bytes, ...publicInfo } = material;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(id) }, key, bytes);
  await withStore('readwrite', s => s.add({ ...publicInfo, ciphertext, key, iv }, id));
  return await pending(id);
}

export async function recover(id, saved) {
  const { ciphertext, key, iv, ...publicInfo } = saved;
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(id) }, key, ciphertext);
  return { ...publicInfo, bytes: new Uint8Array(bytes) };
}
