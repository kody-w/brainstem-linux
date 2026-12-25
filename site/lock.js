// The passphrase lock. What this browser keeps, and copies made while locked, are unreadable without the passphrase.
const ROUNDS = 600000, MAGIC = new TextEncoder().encode('BRAINSTEM-LOCK-1');
const random = n => crypto.getRandomValues(new Uint8Array(n));

export async function openLock(passphrase, salt = random(16), rounds = ROUNDS) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const named = name => new TextEncoder().encode(name);
  return {
    salt, rounds,
    async seal(name, bytes) { const iv = random(12); return new Blob([iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: named(name) }, key, bytes)]).arrayBuffer().then(b => new Uint8Array(b)); },
    async open(name, sealed) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: named(name) }, key, sealed.slice(12))); },   // throws when the passphrase is wrong
  };
}

// A locked copy: marker, salt, then everything sealed (a length, the small settings as JSON, the files).
export const isLocked = b => MAGIC.every((v, i) => b[i] === v);
export async function pack(lock, info, files) {
  const head = new TextEncoder().encode(JSON.stringify(info)), size = new Uint8Array(4); new DataView(size.buffer).setUint32(0, head.length);
  return new Blob([MAGIC, lock.salt, await lock.seal('copy', await new Blob([size, head, files]).arrayBuffer())]);
}
export async function unpack(bytes, passphrase) {
  const lock = await openLock(passphrase, bytes.slice(16, 32)), all = await lock.open('copy', bytes.slice(32)), n = new DataView(all.buffer).getUint32(0);
  return { lock, info: JSON.parse(new TextDecoder().decode(all.slice(4, 4 + n))), files: all.slice(4 + n) };
}
