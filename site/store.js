// What this browser keeps: the changed files, earlier versions of them, and small settings. With a lock, all of it is sealed.
const small = v => new TextEncoder().encode(JSON.stringify(v)), big = b => JSON.parse(new TextDecoder().decode(b));
const OPEN = new Set(['lock', 'folder', 'backup']);           // the lock's own doors, the chosen folder, when it last got a copy
const isFiles = k => k === 'files' || k.startsWith('v:'), label = k => isFiles(k) ? 'files' : k;
const versionKey = at => 'v:' + String(at).padStart(15, '0'), DAY = 86400000, APART = 10 * 60000;

export class Store {
  lock = null; line = Promise.resolve();
  db = new Promise((ok, no) => { const r = indexedDB.open('brainstem-tab', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async tx(mode, fn) { const t = (await this.db).transaction('kv', mode), r = fn(t.objectStore('kv')); return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); }
  raw(k) { return this.tx('readonly', s => s.get(k)).catch(() => undefined); }
  keys() { return this.tx('readonly', s => s.getAllKeys()); }
  // Writes go in order, so nothing unsealed can land after a lock is added.
  inLine(fn) { const r = this.line.then(fn); this.line = r.catch(() => {}); return r; }

  async load(k) {
    const v = await this.raw(k); if (!v?.sealed) return v;
    if (!this.lock) throw new Error('locked');
    const b = await this.lock.open(label(k), v.sealed); return isFiles(k) ? { bytes: b, at: v.at } : big(b);
  }
  async wrap(k, v) {
    if (!this.lock || OPEN.has(k)) return v;
    return isFiles(k) ? { sealed: await this.lock.seal('files', v.bytes), at: v.at } : { sealed: await this.lock.seal(k, small(v)) };
  }
  put(k, v) { return this.inLine(async () => { const w = await this.wrap(k, v); return this.tx('readwrite', s => s.put(w, k)); }); }

  // The new save and the version it replaces go in together: a full disk or a closed tab leaves the old one whole.
  // `alone` keeps no version: the save it replaces held something that must not stay.
  save(bytes, alone) {
    return this.inLine(async () => {
      const at = Date.now(), now = await this.wrap('files', { bytes, at }), was = await this.raw('files'), had = await this.versions();
      const keep = !alone && was && (!had.length || was.at - had[0].at > APART) ? was : null, drop = tooMany([...(keep ? [keep.at] : []), ...had.map(v => v.at)]);
      await this.tx('readwrite', s => { if (keep) s.put(keep, versionKey(keep.at)); s.put(now, 'files'); for (const at of drop) s.delete(versionKey(at)); });
    });
  }
  async versions() { return (await this.keys()).filter(k => k.startsWith('v:')).map(k => ({ key: k, at: +k.slice(2) })).sort((a, b) => b.at - a.at); }
  goBack(key) {                                                // what is there now becomes a version, so this can be undone
    return this.inLine(async () => { const then = await this.raw(key), now = await this.raw('files'); await this.tx('readwrite', s => { if (now) s.put(now, versionKey(now.at)); s.put({ ...then, at: Date.now() }, 'files'); }); });
  }

  // Everything under another lock (or none), in one step, so a failure leaves the old one whole. `change` replaces records on the way.
  reseal(next, change = {}) {
    return this.inLine(async () => {
      const was = this.lock, all = new Map(); for (const k of await this.keys()) if (!OPEN.has(k)) all.set(k, await this.load(k));
      if (change.files && all.get('files')) all.set(versionKey(all.get('files').at || Date.now() - 1), all.get('files'));
      for (const [k, v] of Object.entries(change)) v === null ? all.delete(k) : all.set(k, v);
      this.lock = next;
      try {
        const done = await Promise.all([...all].map(async ([k, v]) => [k, await this.wrap(k, v)]));
        await this.tx('readwrite', s => { s.getAllKeys().onsuccess = e => { for (const k of e.target.result) if (!OPEN.has(k)) s.delete(k); for (const [k, v] of done) s.put(v, k); next ? s.put(next.head, 'lock') : s.delete('lock'); }; });
      } catch (e) { this.lock = was; throw e; }
    });
  }
  erase() { return this.inLine(() => this.tx('readwrite', s => s.clear())); }
}

// Keep the newest 12, then the newest of each day for a month.
function tooMany(times) {
  const seen = new Set(), now = Date.now();
  return times.sort((a, b) => b - a).filter((at, i) => { const day = Math.floor(at / DAY), first = !seen.has(day); seen.add(day); return i >= 12 && !(first && now - at < 30 * DAY); });
}

// ── A folder the person chose. The day's first copy is never written over, so one bad save can't replace a good one. ──
const tag = () => Array.from(crypto.getRandomValues(new Uint8Array(2)), b => b.toString(16).padStart(2, '0')).join('');
export const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const bytesOf = async (dir, name) => new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
export class Folder {
  constructor(store) { this.store = store; }
  async state() {
    const dir = await this.store.raw('folder'), last = await this.store.raw('backup'); if (!dir) return { on: false };
    return { on: true, paused: await dir.queryPermission({ mode: 'readwrite' }) !== 'granted', name: dir.name, ...last };
  }
  async choose() { const dir = await showDirectoryPicker({ id: 'brainstem', mode: 'readwrite' }); await this.store.put('folder', dir); await this.store.put('backup', { tag: tag(), at: 0 }); }
  async resume() { return await (await this.store.raw('folder')).requestPermission({ mode: 'readwrite' }) === 'granted'; }
  stop() { return this.store.inLine(() => this.store.tx('readwrite', s => { s.delete('folder'); s.delete('backup'); })); }

  // make(bytes) gives the copy as a Blob, locked when there is a lock; whole(bytes, files) says whether a copy reads back.
  async copy({ make, whole, locked, isLocked, force }) {
    const s = await this.state(); if (!s.on || s.paused || (!force && Date.now() - s.at < APART / 2)) return;
    const files = (await this.store.load('files'))?.bytes; if (!files) return;
    const dir = await this.store.raw('folder'), day = new Date().toLocaleDateString('sv'), first = `brainstem-${day}-${s.tag}.brainstem`, mine = [];
    const write = async (name, bytes) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(await make(bytes)); await w.close(); if (!await whole(await bytesOf(dir, name), bytes)) throw new Error('the copy could not be read back'); };
    for await (const name of dir.keys()) if (name.endsWith(`-${s.tag}.brainstem`)) mine.push(name);
    if (locked) for (const name of mine) { const b = await bytesOf(dir, name); if (!isLocked(b)) await write(name, b); }      // made before there was a lock
    await write(`brainstem-latest-${s.tag}.brainstem`, files); if (!mine.includes(first)) await write(first, files);
    for (const name of mine.filter(n => /-\d{4}-\d\d-\d\d-/.test(n)).sort().slice(0, -30)) await dir.removeEntry(name);
    await this.store.put('backup', { tag: s.tag, at: Date.now() });
  }
}

