import { Machine, sealedSignIn } from './machine.js';
import { guard, helperSignIn, Vault } from './guard.js';
import { newLock, openLock, isLocked, pack, unpack, reread } from './lock.js';
import { Store, Folder, same } from './store.js';
const $ = id => document.getElementById(id), here = new URL('.', import.meta.url).href;
// Where the parts come from: files next to this page, or, in the one-file version, the page itself.
const parts = window.onefile || { url: n => here + n, disk: here + 'disk/', text: n => fetch(here + n, { cache: 'no-cache' }).then(r => r.text()) };
const embedded = window.top !== window, note = (t, c = '') => { $('note').textContent = t; $('note').className = c; };

// Without a lock, the sign-in is never stored: it lasts as long as this tab.
const store = new Store(), folder = new Folder(store);
let config = {}, vault = new Vault(), sites = [], trusted = [], log = [], logged = true;
const session = { get: () => { try { return JSON.parse(sessionStorage.getItem('brainstem-vault')) || []; } catch (e) { return []; } }, set: v => { try { v ? sessionStorage.setItem('brainstem-vault', JSON.stringify(v)) : sessionStorage.removeItem('brainstem-vault'); } catch (e) {} } };
const keepVault = () => { if (stopped) return; if (store.lock) store.put('vault', vault.save()).catch(() => {}); else session.set(vault.save()); };
const relock = async (next, change = {}) => { await store.reseal(next, { ui, sites, trusted, ...change, vault: next ? change.vault || vault.save() : null }); session.set(next ? null : change.vault || vault.save()); };
const settings = () => ({ ui, sites, trusted, vault: vault.save() });

let turn = Promise.resolve();                                // one question at a time
const ask = (...q) => turn = turn.then(() => askNow(...q));
function askNow(text, ...choices) {                           // resolves with the label pressed, or null
  const d = $('ask'); d.querySelector('p').textContent = text; const row = d.querySelector('div'); row.replaceChildren();
  return new Promise(ok => {
    choices.forEach((c, i) => { const b = document.createElement('button'); b.textContent = c; if (i === choices.length - 1) b.className = 'main'; b.onclick = () => { d.close(); ok(c); }; row.append(b); });
    d.oncancel = () => ok(null); d.showModal();
  });
}

// Asks for a passphrase. Resolves with it, or null.
const secret = (text, { fresh = false, other = 'Cancel', wrong = '' } = {}) => turn = turn.then(() => new Promise(ok => {
  const d = $('secret'), [one, two] = d.querySelectorAll('input'), [no] = d.querySelectorAll('button'), bad = d.querySelector('b');
  d.querySelector('p').textContent = text; bad.textContent = wrong; one.value = two.value = ''; two.hidden = !fresh; no.textContent = other; no.hidden = !other; one.autocomplete = fresh ? 'new-password' : 'current-password';
  let answer = null; const done = v => { answer = v; d.close(); };
  no.onclick = () => done(null); d.onclose = () => { if (answer === null && !other) return d.showModal(); one.value = two.value = ''; ok(answer); };
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (fresh && one.value.length < 12) { bad.textContent = 'Use at least 12 characters. A few words work well.'; return; }
    if (fresh && one.value !== two.value) { bad.textContent = 'Those two don’t match.'; return; }
    if (one.value) done(one.value);
  };
  one.oninput = two.oninput = () => { bad.textContent = ''; };
  d.showModal(); one.focus();
}));

async function unlock() {
  const head = await store.raw('lock'); if (!head) return;
  for (let wrong = ''; ;) {
    const words = await secret('This Brainstem is locked. Enter your passphrase, or your recovery key.', { other: 'I have neither', wrong });
    if (words === null) { if (await ask('Without either, nobody can open it. You can erase this Brainstem and start a new one, or open a copy you kept.', 'Erase and start over', 'Go back') === 'Erase and start over') { await store.erase(); session.set(null); return; } continue; }
    try { const got = await openLock(head, words); await got.lock.open('ui', (await store.raw('ui')).sealed); store.lock = got.lock; return { words, door: got.door }; } catch (e) { wrong = 'That isn’t it. Try again.'; }
  }
}
// A new lock always comes with a new recovery key, and everything kept here is sealed again under it.
async function addLock(text, other, words, change) {
  words ??= await secret(text, { fresh: true, other }); if (!words) return false;
  const { lock, code } = await newLock(words);
  try { await relock(lock, change); } catch (e) { note('Could not add the lock, so nothing changed: ' + e.message, 'bad'); return false; }
  await showCode(code); return true;
}
const CHOOSE = 'Your memories, agents and sign-in will be unreadable without it. Next you’ll get a recovery key, in case you forget it.';
const showCode = code => turn = turn.then(() => new Promise(ok => {
  const d = $('code'), [copy, file, done] = d.querySelectorAll('button'), box = d.querySelector('code'); box.textContent = code; copy.textContent = 'Copy';
  copy.onclick = () => navigator.clipboard.writeText(code).then(() => { copy.textContent = 'Copied'; }, () => getSelection().selectAllChildren(box));
  file.onclick = () => give(new Blob([`Recovery key for a Brainstem locked on ${today()}\n\n${code}\n\nIt opens the lock if the passphrase is forgotten. Keep it away from the computer the Brainstem is on.\n`]), 'brainstem-recovery-key.txt');
  done.onclick = () => d.close(); d.onclose = () => { box.textContent = ''; ok(); }; d.showModal(); done.focus();
}));
const today = () => new Date().toLocaleDateString('sv');
const give = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); };

// Only one tab may save, or two tabs would overwrite each other.
const saver = new Promise(ok => navigator.locks ? navigator.locks.request('brainstem-tab', { ifAvailable: true }, l => { ok(!!l); return l && new Promise(() => {}); }).catch(() => ok(true)) : ok(true));

let m, ui = {}, saving = null, stopped = false, cleaned = false, shipped = new Set();
// The machine, and the small files its first commands need. Both are kept by the browser and checked each time.
async function download(name, hash, bytes, keep) {
  const url = here + name + '?v=' + hash, cache = await caches.open('brainstem-tab').catch(() => null);
  const kept = await cache?.match(url);
  if (kept) { try { const b = await checked(await kept.blob(), hash); if (bytes) $('bar').firstChild.style.width = '100%'; return b; } catch (e) { await cache.delete(url); } }
  const r = await fetch(url); if (!r.ok) throw new Error('the machine could not be downloaded');
  let got = 0; const pieces = [], reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; pieces.push(value); got += value.length; if (bytes) $('bar').firstChild.style.width = Math.min(100, got / bytes * 100) + '%'; }
  const blob = await checked(new Blob(pieces), hash);
  if (cache) { for (const k of await cache.keys()) if (!keep.some(h => k.url.endsWith(h))) await cache.delete(k); await cache.put(url, new Response(blob)).catch(() => {}); }
  return blob;
}
async function checked(blob, hash) {
  const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
  if (sum !== hash) throw new Error('the machine arrived damaged'); return blob;
}

async function machineParts(build) {
  if (parts.state) return checked(await parts.state(), build.state);
  const keep = [build.state, build.warm.hash], state = await download('state.bin.zst', build.state, build.bytes, keep), open = XMLHttpRequest.prototype.open;
  let warm = null; download('warm.bin', build.warm.hash, 0, keep).then(b => { warm = b; }, () => {});      // nobody waits for it
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const at = warm && String(url).startsWith(parts.disk) && build.warm.files[String(url).slice(parts.disk.length)];
    if (at) { const u = URL.createObjectURL(warm.slice(at[0], at[0] + at[1])); this.addEventListener('loadend', () => URL.revokeObjectURL(u)); url = u; }
    return open.call(this, method, url, ...rest);          // the emulator asks for disk files by address
  };
  return state;
}

async function start() {
  let build; [build, config] = (await Promise.all(['build.json', 'config.json'].map(parts.text))).map(JSON.parse);
  shipped = new Set(build.shipped);
  if (new URLSearchParams(location.search).has('company')) config = { lockAfterMinutes: 30, ...config, requirePassphrase: true, privateHelp: true };   // a link can only make it stricter
  if ($('b-file')) $('b-file').hidden = !config.relay;        // without a relay that file has no way to sign in
  const mine = saver.then(yes => { if (!yes) stopped = true; });
  const [state, opened] = await Promise.all([machineParts(build), mine.then(unlock)]);
  vault = new Vault((store.lock ? await store.load('vault') : session.get()) || []);
  [ui, sites, trusted, log] = await Promise.all([['ui', {}], ['sites', []], ['trusted', []], ['log', []]].map(async ([k, none]) => (await store.load(k)) || none));
  if (!stopped && opened?.door === 'recovery') await addLock('Choose a new passphrase. ' + CHOOSE + ' The old one, and the key you just used, will stop working here. Copies you made before still open with them.', '');
  if (!stopped && opened?.door === 'old') await addLock('', '', opened.words);
  vault.changed = keepVault;
  $('step').textContent = 'Starting it…';
  const make = async opts => new Machine(window.V86, { wasm_path: parts.url('v86.wasm'), bios: { url: parts.url('seabios.bin') }, vga_bios: { url: parts.url('vgabios.bin') },
    filesystem: { baseurl: parts.disk, basefs: parts.url('fs.json') }, initial_state: { buffer: await state.arrayBuffer() } }, opts);
  const signIn = config.relay ? sealedSignIn(() => make({ relay: config.relay, fetch: async () => new Response('', { status: 403 }) })) : helperSignIn;
  m = await make({ fetch: guard({ vault, signIn, signInBy: config.relay ? 'github.com' : 'rapp-auth.kwildfeuer.workers.dev', log: record, ask: askSite, policy: { ...config, sites: [...(config.sites || []), ...(config.askAboutOtherSites === false ? [] : sites)] } }) });
  await m.ready; await m.wake();
  const files = await store.load('files');
  if (files) {
    try { cleaned = (await m.restore(files.bytes, vault)).held; }
    catch (e) {
      stopped = true;                                          // never save over a copy we could not read
      ask('Your saved Brainstem could not be opened, so this is a fresh one. The saved copy is untouched. Save a copy of it, in Backups, before starting over.', 'OK');
    }
  }
  await m.trust(trusted.map(t => t.sha));
  await show();
  $('splash').hidden = true; document.querySelector('footer').hidden = false;
  if (!await saver) { note('Already open in another tab, so this one won’t be saved', 'bad'); }
  else if (!stopped) note((files ? 'Welcome back. ' : 'Running on Linux in this tab. ') + (store.lock ? 'Everything saves itself, locked.' : 'Memories and agents save themselves.'));
  if (config.requirePassphrase && !store.lock && !stopped) await addLock('Choose a passphrase. ' + CHOOSE, '');
  await labels(); if (!m.mark) save(); else backup();
  setInterval(() => document.hidden || save(), 20000);
  if (config.lockAfterMinutes) setInterval(async () => { if (store.lock && !stopped && !busy && Date.now() - used > config.lockAfterMinutes * 60000) { used = Infinity; await save(); location.reload(); } }, 1000);
  addEventListener('visibilitychange', () => document.hidden && save());
  document.documentElement.dataset.ready = '1'; tellHost({ ready: true });
}

async function askSite(host, how) {
  const a = await ask(`Something in your Brainstem wants to contact ${host}. ${how === 'read' ? 'It says it only wants to read, but what it asks for could carry your memories.' : 'It wants to send something there, which could include your memories.'}`, 'Block', 'Always allow', 'Allow for now');
  if (a === 'Always allow') { sites.push(host); if (!stopped) store.put('sites', sites).catch(() => {}); return 'always'; }
  return a === 'Allow for now' ? 'once' : 'no';
}

// The chat page comes from this site, not from the machine, so nothing running in there can alter it.
async function show() {
  const [page, shim] = await Promise.all(['page.html', 'shim.js'].map(parts.text));
  const rules = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src blob: data:; form-action 'none'; base-uri 'none'`;
  const first = JSON.stringify({ storage: ui }).replace(/</g, '\\u003c');
  const shown = new Promise(ok => $('chat').addEventListener('load', ok, { once: true }));
  $('chat').srcdoc = page.replace(/<head[^>]*>/i, h => `${h}<meta http-equiv="Content-Security-Policy" content="${rules}"><script>window.__tab=${first};\n${shim}<\/script>`);
  await shown;
}

function save() {
  if (stopped || !m) return Promise.resolve();
  return saving ??= (async () => {
    try {
      const c = await m.changes();
      if (c) { note('Saving…', 'busy'); await store.save(c.bytes, cleaned); cleaned = false; c.done(); navigator.storage?.persist?.(); note('Saved in this browser'); }
      if (!logged) { logged = true; await store.put('log', log); }
      if (c) await backup();
    } catch (e) { note('Could not save: ' + e.message, 'bad'); }
    saving = null;
  })();
}
async function backup(force) {
  try { await folder.copy({ force, isLocked, locked: !!store.lock, make: async b => store.lock ? pack(store.lock, settings(), b) : new Blob([b]), whole: async (got, b) => same(store.lock ? (await reread(store.lock, got)).files : got, b) }); }
  catch (e) { note('Could not write to your backup folder: ' + e.message, 'bad'); }
  await labels();
}

// ── What left the tab ──
function record(e) { log.push(e); if (log.length > 500) log = log.slice(-400); logged = false; if ($('activity').open) activity(); }
// The chat page's own requests: the agent catalogue, and a voice if the person set one up. Nothing else.
const PAGE = [/^https:\/\/raw\.githubusercontent\.com\/kody-w\/RAR\//, /^https:\/\/cdn\.jsdelivr\.net\/gh\/kody-w\//, /^https:\/\/api\.elevenlabs\.io\//, /^https:\/\/[a-z0-9-]+\.tts\.speech\.microsoft\.com\//];
async function web({ url, method, headers, body, signal }) {
  const site = new URL(url).hostname, listed = (config.sites || []).includes(site), e = { at: Date.now(), site, what: 'The chat page', bytes: body?.length || 0, result: 'Blocked' };
  try {
    if (!listed && (config.askAboutOtherSites === false || !PAGE.some(p => p.test(url)))) throw new Error(site + ' is not allowed');
    e.result = 'Failed'; const r = await fetch(url, { method, headers, body, signal, credentials: 'omit' }); e.result = 'Sent'; return r;
  } finally { record(e); }
}

let used = Date.now(), busy = 0; for (const n of ['pointerdown', 'keydown']) addEventListener(n, () => { used = Date.now(); }, true);
let soon; const saveSoon = () => { clearTimeout(soon); soon = setTimeout(save, 800); };

// ── The chat page's requests ──
addEventListener('message', async e => {
  if (e.source !== $('chat').contentWindow || !e.data) return;
  if (e.data.tab === 'storage') { ui = e.data.all; if (!stopped) store.put('ui', ui).catch(() => {}); return; }
  if (e.data.tab === 'active') { used = Date.now(); return; }
  if (e.data.tab === 'link') { record({ at: Date.now(), site: new URL(e.data.url).hostname, what: 'A link you pressed', bytes: 0, result: 'Sent' }); return; }
  if (e.data.tab === 'help') return help(e.data);
  if (e.data.tab !== 'fetch' && e.data.tab !== 'web') return;
  const inside = e.data.tab === 'fetch'; if (inside && /^\/login\/switch\b/.test(e.data.path)) vault.clear();
  if (inside && e.data.method !== 'GET' && !/^\/login/.test(e.data.path)) { used = Date.now(); busy++; }
  const port = e.ports[0], stop = new AbortController(); port.onmessage = () => stop.abort();
  try {
    const o = { method: e.data.method, headers: Object.fromEntries(e.data.headers), body: e.data.body, signal: stop.signal }, r = await (inside ? m.request(e.data.path, o) : web({ url: e.data.url, ...o }));
    port.postMessage({ head: { status: r.status, headers: [...r.headers] } });
    if (r.body) for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; port.postMessage({ chunk: value }); }
    port.postMessage({ end: true });
  } catch (err) { port.postMessage({ error: err.message }); }
  if (!inside) return;
  if (e.data.method !== 'GET' && !/^\/login/.test(e.data.path)) { used = Date.now(); busy--; }
  if (e.data.method !== 'GET' || /^\/login/.test(e.data.path)) saveSoon();
});

// "Get help" prepares a public GitHub issue. Show every word first; nothing leaves until the button is pressed.
async function help({ path, body }) {
  try {
    const r = await m.request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }), to = new URL(r.headers.get('location'));
    if (to.origin !== 'https://github.com' || !/^\/[^/]+\/[^/]+\/issues\/new$/.test(to.pathname)) throw new Error('unexpected address');
    const d = $('help'), title = d.querySelector('input'), text = d.querySelector('textarea'), [no, copy, go] = d.querySelectorAll('button');
    title.value = to.searchParams.get('title') || ''; text.value = to.searchParams.get('body') || '';
    const [open, quiet] = d.querySelectorAll('p'); go.hidden = open.hidden = !!config.privateHelp; quiet.hidden = !config.privateHelp; copy.textContent = 'Copy';
    no.onclick = () => d.close();
    copy.onclick = () => navigator.clipboard.writeText(title.value + '\n\n' + text.value).then(() => { copy.textContent = 'Copied'; }, () => text.select());
    go.onclick = () => { to.searchParams.set('title', title.value); to.searchParams.set('body', text.value); window.open(to.href, '_blank', 'noopener'); d.close(); };
    d.showModal();
  } catch (e) { note('The help report could not be prepared', 'bad'); }
}

// ── Pages that embed this one can ask it things, once you allow that page ──
let host = null, allowed = null, talk = Promise.resolve(), history = [];
function tellHost(msg) { if (embedded) window.parent.postMessage({ brainstem: 1, ...msg }, host || '*'); }
addEventListener('message', e => {
  if (!embedded || e.source !== window.parent || e.data?.brainstem !== 1 || typeof e.data.ask !== 'string') return;
  const { id, ask: text } = e.data, reply = x => e.source.postMessage({ brainstem: 1, id, ...x }, e.origin === 'null' ? '*' : e.origin);
  talk = talk.then(async () => {
    if (!m) return reply({ error: 'still starting' });
    if (allowed !== e.origin) {
      if (await ask(`Let ${e.origin === 'null' ? 'the page around this one' : new URL(e.origin).host} send messages to this Brainstem and read the replies?`, 'Don’t allow', 'Allow') !== 'Allow') return reply({ error: 'not allowed' });
      allowed = e.origin; history = [];
    }
    const r = await m.request('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_input: text, conversation_history: history }) });
    const d = await r.json(); saveSoon();
    if (!r.ok || d.error) return reply({ error: d.error || 'the Brainstem could not answer' });
    history.push({ role: 'user', content: text }, { role: 'assistant', content: d.response }); history = history.slice(-20);
    reply({ response: d.response });
  }).catch(err => reply({ error: err.message }));
});

// ── Buttons ──
let term;
$('b-term').onclick = async () => {
  const box = $('terminal'); box.hidden = !box.hidden; $('b-term').setAttribute('aria-expanded', !box.hidden);
  if (box.hidden) return;
  if (!term) {
    if (!window.Terminal) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = parts.url('xterm.js'); s.onload = ok; s.onerror = no; document.head.append(s); });
    term = new window.Terminal({ fontSize: 13, cursorBlink: true, theme: { background: '#000' } }); term.open(box);
    // Linux is told the size first, and loses what is typed meanwhile. So early keys wait for the prompt.
    let held = '', seen = '', open = false; const ready = () => { if (open) return; open = true; if (held) m.vm.serial0_send(held); };
    term.onData(d => { if (open) m.vm.serial0_send(d); else held += d; });
    let bytes = []; m.vm.add_listener('serial0-output-byte', b => { if (!bytes.length) queueMicrotask(() => setTimeout(() => { term.write(new Uint8Array(bytes)); bytes = []; }, 0)); bytes.push(b); if (!open) { seen += String.fromCharCode(b); if (/\x1b\[H\x1b\[J[\s\S]*# (\x1b\[[?0-9;]*[a-zA-Z])*$/.test(seen)) setTimeout(ready, 50); } });
    const cell = box.querySelector('.xterm-char-measure-element')?.getBoundingClientRect(), w = (cell?.width || 250) / 32, h = cell?.height || 16;
    const cols = Math.max(40, Math.floor((box.clientWidth - 30) / w)), rows = Math.max(6, Math.floor((box.clientHeight - 16) / h));
    term.resize(cols, rows); m.vm.serial0_send(`stty cols ${cols} rows ${rows}; clear\n`); setTimeout(ready, 8000);
  }
  term.focus();
};
for (const d of document.querySelectorAll('dialog.wide')) d.querySelector('.close').onclick = () => d.close();
const shut = () => document.querySelectorAll('dialog.wide[open]').forEach(d => d.close());      // a question comes after the box it was asked in
const el = (tag, text, more = {}) => Object.assign(document.createElement(tag), { textContent: text }, more);
const when = at => new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function labels() {
  const { lock } = store, f = await folder.state().catch(() => ({ on: false })), can = 'showDirectoryPicker' in window && !embedded;
  $('b-lock').textContent = lock ? 'Lock now' : 'Add a lock'; $('b-lock').hidden = stopped; $('b-unlock').hidden = !lock || stopped || !!config.requirePassphrase;
  $('b-backups').textContent = f.paused ? 'Backups paused' : 'Backups'; $('b-folder').hidden = !can || stopped; $('b-nofolder').hidden = !f.on || stopped;
  $('b-folder').textContent = f.paused ? 'Turn it back on' : f.on ? 'Choose another folder' : 'Choose a folder';
  $('folder-line').textContent = f.paused ? `Backups to “${f.name}” have stopped until you allow it again.` : f.on ? `A copy goes to the folder “${f.name}” by itself.${f.at ? ` Last copy: ${when(f.at)}, read back and whole.` : ''}${lock ? '' : ' Anyone who can open that folder can read it, because there is no lock.'}`
    : can ? 'Clearing this browser’s data erases your Brainstem. Pick a folder and a copy goes there by itself, for the last 30 days you used it.' : 'Clearing this browser’s data erases your Brainstem. This browser can’t write to a folder by itself, so save a copy now and then. Chrome and Edge can, in a tab of their own.';
}
$('b-backups').onclick = async () => {
  await labels(); const list = $('versions'), all = stopped ? [] : await store.versions(); list.replaceChildren();
  for (const v of all) { const li = el('li', ''), b = el('button', 'Go back'); b.onclick = () => goBack(v); li.append(el('span', when(v.at)), b); list.append(li); }
  if (!all.length) list.append(el('li', 'None yet. They appear as you use it.')); $('backups').showModal();
};
async function goBack(v) {
  shut(); if (await ask(`Go back to how it was on ${when(v.at)}? What you have now is kept as a version too, so you can return.`, 'Cancel', 'Go back to it') !== 'Go back to it') return;
  await save(); stopped = true; await store.goBack(v.key); location.reload();
}
$('b-folder').onclick = async () => {
  try { const f = await folder.state(); if (f.paused) { if (!await folder.resume()) return; } else await folder.choose(); } catch (e) { if (e.name !== 'AbortError') note('That folder can’t be used: ' + e.message, 'bad'); return; }
  await save(); await backup(true);
};
$('b-nofolder').onclick = async () => { await folder.stop(); await labels(); };
$('b-keep').onclick = async () => {
  shut(); const c = stopped ? (await store.load('files').catch(() => null))?.bytes : await m.helper('/save?since=').then(async r => r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : null), { lock } = store;
  if (!c) return note('Nothing to copy yet');
  if (await ask(lock ? 'This file holds your whole Brainstem: memory, agents and your GitHub sign-in. It only opens with your passphrase or recovery key.' : 'This file holds your memory and agents, readable by anyone who has it. Your sign-in is left out.', 'Cancel', 'Save the file') !== 'Save the file') return;
  give(lock ? await pack(lock, settings(), c) : new Blob([c]), `my-${today()}.brainstem`);
};
$('b-load').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = ''; if (!f) return; shut();
  if (!await saver) return note('Close the other Brainstem tab first', 'bad');
  let bytes = new Uint8Array(await f.arrayBuffer()), got = null, words;
  if (isLocked(bytes)) {
    for (let wrong = ''; !got;) {
      words = await secret('That copy is locked. Enter its passphrase or recovery key.', { wrong }); if (words === null) return;
      try { got = await unpack(bytes, words); } catch (e) { wrong = 'That isn’t it, or the file is damaged.'; }
    }
    bytes = got.files;
  } else if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return note('That is not a Brainstem copy', 'bad');
  if (await ask('Replace the Brainstem in this tab with the one in that file? What you have now is kept as an earlier version. Agents you trusted in that copy stay trusted, so only open one you made.', 'Cancel', 'Replace') !== 'Replace') return;
  await save(); stopped = true; const change = { files: { bytes, at: Date.now() }, ui: {}, sites: [], trusted: [], vault: [], ...got?.info };
  if (got?.door === 'old') await addLock('', '', words, change); else await relock(got ? got.lock : store.lock, change);
  location.reload();
};
$('b-over').onclick = async () => {
  shut(); if (!await saver) return note('Close the other Brainstem tab first', 'bad');
  if (await ask('Start over with a new Brainstem? This erases the memory, agents, earlier versions and sign-in in this browser. Copies in your backup folder stay.', 'Cancel', 'Erase and start over') !== 'Erase and start over') return;
  await saving; stopped = true; session.set(null); await store.erase(); location.reload();
};
$('b-lock').onclick = async () => {
  if (store.lock) { await save(); location.reload(); return; }
  await save(); if (await addLock('Choose a passphrase. ' + CHOOSE, 'Cancel')) { await backup(true); note('Locked with your passphrase. You’ll be asked for it next time.'); }
};
$('b-unlock').onclick = async () => {
  shut(); if (await ask('Take the lock off? Your memories and agents will be saved unprotected in this browser, and you’ll sign in again each time.', 'Cancel', 'Take it off') !== 'Take it off') return;
  await save(); await relock(null); await labels(); note('The passphrase is off');
};

// Agents: boxed unless trusted, and trust goes by the exact contents of the file.
$('b-agents').onclick = async () => { await agents(); $('agents').showModal(); };
async function agents() {
  const list = $('agents').querySelector('ul'), all = (await (await m.request('/agents')).json()).files.filter(f => f.filename !== 'basic_agent.py').sort((a, b) => a.filename.localeCompare(b.filename)), rows = [];
  for (const f of all) {
    const src = await (await m.request('/agents/export/' + encodeURIComponent(f.filename))).arrayBuffer(), sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', src)), b => b.toString(16).padStart(2, '0')).join('');
    const own = shipped.has(sha), yes = trusted.some(t => t.sha === sha), li = el('li', ''), name = el('span', f.agents.join(', ') || f.filename); name.append(document.createElement('br'), el('small', f.filename)); li.append(name, el('small', own ? 'Part of the Brainstem' : yes ? 'Trusted' : 'Boxed'));
    if (!own && !stopped && (yes || config.allowTrust !== false)) {
      const b = el('button', yes ? 'Box it' : 'Trust'); li.append(b);
      b.onclick = async () => {
        if (!yes) { shut(); const a = await ask(`Trust ${f.filename}? It will run as part of your Brainstem: it can read and change your memories and use Copilot as you. So can anything it downloads later. If the file changes, it goes back in its box.`, 'Cancel', 'Trust it'); $('agents').showModal(); if (a !== 'Trust it') return; }
        trusted = trusted.filter(t => t.sha !== sha && t.file !== f.filename); if (!yes) trusted.push({ file: f.filename, sha }); await m.trust(trusted.map(t => t.sha)); await store.put('trusted', trusted); await agents();
      };
    }
    rows.push(li);
  }
  list.replaceChildren(...rows);
}

// Activity
const size = n => n ? n < 1000 ? n + ' B' : (n / 1000).toFixed(n < 10000 ? 1 : 0) + ' KB' : '';
function activity() {
  $('activity').querySelector('tbody').replaceChildren(...log.slice(-300).reverse().map(e => { const tr = document.createElement('tr'); tr.append(el('td', when(e.at)), el('td', e.site), el('td', e.what), el('td', size(e.bytes)), el('td', e.result, { className: e.result === 'Sent' ? '' : 'no' })); return tr; }));
}
$('b-log').onclick = () => { activity(); $('activity').showModal(); };
$('b-log-save').onclick = () => give(new Blob([['when', 'where', 'what for', 'bytes', 'result'], ...log.map(e => [new Date(e.at).toISOString(), e.site, e.what, e.bytes, e.result])].map(r => r.map(x => `"${String(x).replaceAll('"', '""').replace(/^[=+@-]/, "'$&")}"`).join(',') + '\n')), `brainstem-activity-${today()}.csv`);

$('retry').onclick = () => location.reload();
start().catch(e => { console.error(e); $('step').textContent = 'It didn’t start: ' + e.message; $('retry').hidden = false; tellHost({ error: e.message }); });
window.brainstem = { get machine() { return m; }, save };
