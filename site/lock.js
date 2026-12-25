// The passphrase lock. One random key seals everything this browser keeps; the passphrase and the recovery key each open
// a door to it. Neither is stored, and neither is the key inside once it is in use.
const ROUNDS = 600000, enc = new TextEncoder(), dec = new TextDecoder();
const MAGIC = 'BRAINSTEM-LOCK-', LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const random = n => crypto.getRandomValues(new Uint8Array(n));
const seal = async (key, name, bytes) => { const iv = random(12); return new Uint8Array(await new Blob([iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, key, bytes)]).arrayBuffer()); };
const unseal = async (key, name, b) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12), additionalData: enc.encode(name) }, key, b.slice(12)));   // throws when the key is wrong
async function derive(words, salt, rounds) {
  const raw = await crypto.subtle.importKey('raw', enc.encode(words.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const inner = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const using = (key, head) => ({ head, seal: (name, bytes) => seal(key, name, bytes), open: (name, b) => unseal(key, name, b) });
const plain = code => code.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');

export async function newLock(words) {
  const raw = random(32), code = Array.from(random(32), b => LETTERS[b & 31]).join('').replace(/.{4}(?=.)/g, '$&-'), doors = [];
  for (const w of [words, plain(code)]) { const salt = random(16); doors.push({ salt, rounds: ROUNDS, sealed: await seal(await derive(w, salt, ROUNDS), 'door', raw) }); }
  const key = await inner(raw); raw.fill(0); return { lock: using(key, { doors }), code };
}

// Resolves with the lock and which door it was. The first kind of lock had one door and no recovery key ("old").
export async function openLock(head, words) {
  if (!head.doors) return { lock: using(await derive(words, head.salt, head.rounds), head), door: 'old' };
  for (const [i, w] of [words, plain(words)].entries()) {
    const d = head.doors[i]; if (!w) continue;
    try { const raw = await unseal(await derive(w, d.salt, d.rounds), 'door', d.sealed), key = await inner(raw); raw.fill(0); return { lock: using(key, head), door: i ? 'recovery' : 'passphrase' }; } catch (e) {}
  }
  throw new Error('neither fits');
}

// A locked copy: marker, the doors, then everything sealed (a length, the small settings as JSON, the files).
const kind = b => { const s = dec.decode(b.slice(0, 16)); return s.startsWith(MAGIC) ? +s[15] : 0; };
export const isLocked = b => kind(b) > 0;
const hex = u => Array.from(u, b => b.toString(16).padStart(2, '0')).join(''), unhex = s => Uint8Array.from(s.match(/../g), x => parseInt(x, 16));
const long = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; }, size = (b, at) => new DataView(b.buffer, b.byteOffset).getUint32(at);
export async function pack(lock, info, files) {
  const head = enc.encode(JSON.stringify(lock.head, (k, v) => v instanceof Uint8Array ? hex(v) : v)), small = enc.encode(JSON.stringify(info));
  return new Blob([MAGIC + '2', long(head.length), head, await lock.seal('copy', await new Blob([long(small.length), small, files]).arrayBuffer())]);
}
const parse = b => { if (kind(b) === 1) return [{ salt: b.slice(16, 32), rounds: ROUNDS }, b.slice(32)]; const n = size(b, 16); return [JSON.parse(dec.decode(b.slice(20, 20 + n)), (k, v) => k === 'salt' || k === 'sealed' ? unhex(v) : v), b.slice(20 + n)]; };
const read = all => { const n = size(all, 0); return { info: JSON.parse(dec.decode(all.slice(4, 4 + n))), files: all.slice(4 + n) }; };
export async function unpack(bytes, words) { const [head, body] = parse(bytes), got = await openLock(head, words); return { ...got, ...read(await got.lock.open('copy', body)) }; }
export async function reread(lock, bytes) { return read(await lock.open('copy', parse(bytes)[1])); }         // is a copy we just wrote whole?
