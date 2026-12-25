import { Machine, sealedSignIn } from './machine.js';
import { guard, helperSignIn, Vault } from './guard.js';
import { openLock, isLocked, pack, unpack } from './lock.js';
const $ = id => document.getElementById(id), here = new URL('.', import.meta.url).href;
// Where the parts come from: files next to this page, or, in the one-file version, the page itself.
const parts = window.onefile || { url: n => here + n, disk: here + 'disk/', text: n => fetch(here + n, { cache: 'no-cache' }).then(r => r.text()) };
const embedded = window.top !== window, note = (t, c = '') => { $('note').textContent = t; $('note').className = c; };

// ── Small store in this browser: your changed files, and the chat page's own settings ──
const db = new Promise((ok, no) => { const r = indexedDB.open('brainstem-tab', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (mode, fn) => { const t = (await db).transaction('kv', mode), r = fn(t.objectStore('kv')); return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };
const raw = k => kv('readonly', s => s.get(k)).catch(() => undefined);

// With a lock, every record is sealed before it is stored. Without one, the sign-in is never stored: it lasts as long as this tab.
let lock = null, config = {}, vault = new Vault(), sites = [];
const session = { get: () => { try { return JSON.parse(sessionStorage.getItem('brainstem-vault')) || []; } catch (e) { return []; } }, set: v => { try { v ? sessionStorage.setItem('brainstem-vault', JSON.stringify(v)) : sessionStorage.removeItem('brainstem-vault'); } catch (e) {} } };
const small = v => new TextEncoder().encode(JSON.stringify(v)), big = b => JSON.parse(new TextDecoder().decode(b));
async function load(k) {
  const v = await raw(k); if (!v) return v;
  if (v.sealed) { if (!lock) throw new Error('locked'); const b = await lock.open(k, v.sealed); return k === 'files' ? { bytes: b } : big(b); }
  return v;
}
const wrap = async (k, v) => lock ? { sealed: await lock.seal(k, k === 'files' ? v.bytes : small(v)) } : v;
let line = Promise.resolve();                                 // writes go in order, so nothing unsealed can land after a lock is added
const inLine = fn => { const r = line.then(fn); line = r.catch(() => {}); return r; };
const store = (k, v) => inLine(async () => { const w = await wrap(k, v); return kv('readwrite', s => s.put(w, k)); });
const keepVault = () => { if (stopped) return; if (lock) store('vault', vault.save()).catch(() => {}); else session.set(vault.save()); };
const replaceAll = (next, { files, ui: u = {}, sites: list = [], vault: v = [] }) => inLine(async () => {   // everything in one step, so a failure leaves the old copy whole
  const was = lock; if (files === 'same') files = (await load('files'))?.bytes; lock = next;
  try {
    const all = { ui: u, sites: list, ...(files && { files: { bytes: files } }), ...(next && { vault: v }) }, sealed = await Promise.all(Object.entries(all).map(async ([k, x]) => [k, await wrap(k, x)]));
    await kv('readwrite', s => { s.clear(); for (const [k, x] of sealed) s.put(x, k); if (next) s.put({ salt: next.salt, rounds: next.rounds }, 'lock'); });
    session.set(next ? null : v);
  } catch (e) { lock = was; throw e; }
});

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
  const kept = await raw('lock'); if (!kept) return;
  for (let wrong = ''; ;) {
    const words = await secret('This Brainstem is locked. Enter your passphrase.', { other: 'I forgot it', wrong });
    if (words === null) { if (await ask('A forgotten passphrase can’t be recovered. You can erase this Brainstem and start a new one.', 'Erase and start over', 'Go back') === 'Erase and start over') { await kv('readwrite', s => s.clear()); session.set(null); return; } continue; }
    const tried = await openLock(words, kept.salt, kept.rounds);
    try { await tried.open('ui', (await raw('ui')).sealed); lock = tried; return; } catch (e) { wrong = 'That isn’t it. Try again.'; }
  }
}
async function newLock(other) {
  const words = await secret('Choose a passphrase. Your memories, agents and sign-in will be unreadable without it, and nobody can reset it.', { fresh: true, other });
  if (!words) return false;
  await replaceAll(await openLock(words), { files: 'same', ui, sites, vault: vault.save() }); return true;
}

// Only one tab may save, or two tabs would overwrite each other.
const saver = new Promise(ok => navigator.locks ? navigator.locks.request('brainstem-tab', { ifAvailable: true }, l => { ok(!!l); return l && new Promise(() => {}); }).catch(() => ok(true)) : ok(true));

let m, ui = {}, saving = null, stopped = false;
async function download(build) {
  if (parts.state) return checked(await parts.state(), build);
  const url = here + 'state.bin.zst?v=' + build.state, cache = await caches.open('brainstem-tab').catch(() => null);
  const kept = await cache?.match(url);
  if (kept) { try { const b = await checked(await kept.blob(), build); $('bar').firstChild.style.width = '100%'; return b; } catch (e) { await cache.delete(url); } }
  const r = await fetch(url); if (!r.ok) throw new Error('the machine could not be downloaded');
  let got = 0; const pieces = [], reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; pieces.push(value); got += value.length; $('bar').firstChild.style.width = Math.min(100, got / build.bytes * 100) + '%'; }
  const blob = await checked(new Blob(pieces), build);
  if (cache) { for (const k of await cache.keys()) if (k.url !== url) await cache.delete(k); await cache.put(url, new Response(blob)).catch(() => {}); }
  return blob;
}
async function checked(blob, build) {
  const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
  if (sum !== build.state) throw new Error('the machine arrived damaged'); return blob;
}

async function start() {
  let build; [build, config] = (await Promise.all(['build.json', 'config.json'].map(parts.text))).map(JSON.parse);
  if ($('b-file')) $('b-file').hidden = !config.relay;        // without a relay that file has no way to sign in
  const mine = saver.then(yes => { if (!yes) stopped = true; });
  const [state] = await Promise.all([download(build), mine.then(unlock)]);
  vault = new Vault((lock ? await load('vault') : session.get()) || []); vault.changed = keepVault; sites = (await load('sites')) || [];
  $('step').textContent = 'Starting it…';
  const make = async opts => new Machine(window.V86, { wasm_path: parts.url('v86.wasm'), bios: { url: parts.url('seabios.bin') }, vga_bios: { url: parts.url('vgabios.bin') },
    filesystem: { baseurl: parts.disk, basefs: parts.url('fs.json') }, initial_state: { buffer: await state.arrayBuffer() } }, opts);
  const signIn = config.relay ? sealedSignIn(() => make({ relay: config.relay, fetch: async () => new Response('', { status: 403 }) })) : helperSignIn;
  m = await make({ fetch: guard({ vault, signIn, ask: askSite, policy: { ...config, sites: [...(config.sites || []), ...(config.askAboutOtherSites === false ? [] : sites)] } }) });
  await m.ready; await m.wake();
  const files = await load('files'); ui = (await load('ui')) || {};
  if (files) {
    try { await m.restore(files.bytes, vault); }
    catch (e) {
      stopped = true;                                          // never save over a copy we could not read
      ask('Your saved Brainstem could not be opened, so this is a fresh one. The saved copy is untouched. Use Keep a copy before starting over.', 'OK');
    }
  }
  await show();
  $('splash').hidden = true; document.querySelector('footer').hidden = false;
  if (!await saver) { note('Already open in another tab, so this one won’t be saved', 'bad'); }
  else if (!stopped) note((files ? 'Welcome back. ' : 'Running on Linux in this tab. ') + (lock ? 'Everything saves itself, locked.' : 'Memories and agents save themselves.'));
  if (config.requirePassphrase && !lock && !stopped) await newLock('');
  lockLabel(); if (!m.mark) save();
  setInterval(() => document.hidden || save(), 20000);
  addEventListener('visibilitychange', () => document.hidden && save());
  document.documentElement.dataset.ready = '1'; tellHost({ ready: true });
}

async function askSite(host, how) {
  const a = await ask(`Something in your Brainstem wants to contact ${host}. ${how === 'read' ? 'It says it only wants to read, but what it asks for could carry your memories.' : 'It wants to send something there, which could include your memories.'}`, 'Block', 'Always allow', 'Allow for now');
  if (a === 'Always allow') { sites.push(host); if (!stopped) store('sites', sites).catch(() => {}); return 'always'; }
  return a === 'Allow for now' ? 'once' : 'no';
}

// The chat page comes from this site, not from the machine, so nothing running in there can alter it.
async function show() {
  const [page, shim] = await Promise.all(['page.html', 'shim.js'].map(parts.text));
  const listOnly = config.askAboutOtherSites === false, may = listOnly ? (config.sites || []).map(s => 'https://' + s) : ['https://raw.githubusercontent.com/kody-w/RAR/', 'https://cdn.jsdelivr.net/gh/kody-w/', 'https://api.elevenlabs.io', 'https://*.tts.speech.microsoft.com'];
  const rules = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src ${may.join(' ') || "'none'"}; form-action 'none'; base-uri 'none'`;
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
      if (c) { note('Saving…', 'busy'); await store('files', { bytes: c.bytes, at: Date.now() }); c.done(); navigator.storage?.persist?.(); note('Saved in this browser'); }
    } catch (e) { note('Could not save: ' + e.message, 'bad'); }
    saving = null;
  })();
}
let soon; const saveSoon = () => { clearTimeout(soon); soon = setTimeout(save, 800); };

// ── The chat page's requests ──
addEventListener('message', async e => {
  if (e.source !== $('chat').contentWindow || !e.data) return;
  if (e.data.tab === 'storage') { ui = e.data.all; if (!stopped) store('ui', ui).catch(() => {}); return; }
  if (e.data.tab === 'help') return help(e.data);
  if (e.data.tab !== 'fetch') return;
  if (/^\/login\/switch\b/.test(e.data.path)) vault.clear();
  const port = e.ports[0], stop = new AbortController(); port.onmessage = () => stop.abort();
  try {
    const r = await m.request(e.data.path, { method: e.data.method, headers: Object.fromEntries(e.data.headers), body: e.data.body, signal: stop.signal });
    port.postMessage({ head: { status: r.status, headers: [...r.headers] } });
    if (r.body) for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; port.postMessage({ chunk: value }); }
    port.postMessage({ end: true });
  } catch (err) { port.postMessage({ error: err.message }); }
  if (e.data.method !== 'GET' || /^\/login/.test(e.data.path)) saveSoon();
});

// "Get help" prepares a public GitHub issue. Show every word first; nothing leaves until the button is pressed.
async function help({ path, body }) {
  try {
    const r = await m.request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }), to = new URL(r.headers.get('location'));
    if (to.origin !== 'https://github.com' || !/^\/[^/]+\/[^/]+\/issues\/new$/.test(to.pathname)) throw new Error('unexpected address');
    const d = $('help'), title = d.querySelector('input'), text = d.querySelector('textarea'), [no, go] = d.querySelectorAll('button');
    title.value = to.searchParams.get('title') || ''; text.value = to.searchParams.get('body') || '';
    no.onclick = () => d.close();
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
    term.onData(d => m.vm.serial0_send(d));
    let bytes = []; m.vm.add_listener('serial0-output-byte', b => { if (!bytes.length) queueMicrotask(() => setTimeout(() => { term.write(new Uint8Array(bytes)); bytes = []; }, 0)); bytes.push(b); });
    const cell = box.querySelector('.xterm-char-measure-element')?.getBoundingClientRect(), w = (cell?.width || 250) / 32, h = cell?.height || 16;
    const cols = Math.max(40, Math.floor((box.clientWidth - 30) / w)), rows = Math.max(6, Math.floor((box.clientHeight - 16) / h));
    term.resize(cols, rows); m.vm.serial0_send(`stty cols ${cols} rows ${rows}; clear\n`);
  }
  term.focus();
};
const today = () => new Date().toISOString().slice(0, 10);
$('b-keep').onclick = async () => {
  const c = stopped ? (await load('files').catch(() => null))?.bytes : await m.helper('/save?since=').then(async r => r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : null);
  if (!c) return note('Nothing to copy yet');
  if (await ask(lock ? 'This file holds your whole Brainstem: memory, agents and your GitHub sign-in. It only opens with your passphrase.' : 'This file holds your memory and agents, readable by anyone who has it. Your sign-in is left out.', 'Cancel', 'Save the file') !== 'Save the file') return;
  const file = lock ? await pack(lock, { ui, sites, vault: vault.save() }, c) : new Blob([c]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = `my-${today()}.brainstem`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('b-load').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = ''; if (!f) return;
  if (!await saver) return note('Close the other Brainstem tab first', 'bad');
  let bytes = new Uint8Array(await f.arrayBuffer()), got = null;
  if (isLocked(bytes)) {
    for (let wrong = ''; !got;) {
      const words = await secret('That copy is locked. Enter the passphrase it was made with.', { wrong }); if (words === null) return;
      try { got = await unpack(bytes, words); } catch (e) { wrong = 'That isn’t it, or the file is damaged.'; }
    }
    bytes = got.files;
  } else if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return note('That is not a Brainstem copy', 'bad');
  if (await ask('Replace the Brainstem in this tab with the one in that file? Its agents run as part of your Brainstem, so only open a copy you trust.', 'Cancel', 'Replace') !== 'Replace') return;
  await saving; stopped = true; await replaceAll(got ? got.lock : lock, { files: bytes, ...got?.info }); location.reload();
};
$('b-over').onclick = async () => {
  if (!await saver) return note('Close the other Brainstem tab first', 'bad');
  if (await ask('Start over with a new Brainstem? This erases the memory, agents and sign-in saved in this browser.', 'Cancel', 'Erase and start over') !== 'Erase and start over') return;
  await saving; stopped = true; session.set(null); await kv('readwrite', s => s.clear()); location.reload();
};
const lockLabel = () => { $('b-lock').textContent = lock ? 'Lock now' : 'Add a lock'; $('b-lock').hidden = stopped; $('b-unlock').hidden = !lock || stopped || !!config.requirePassphrase; };
$('b-lock').onclick = async () => {
  if (lock) { await save(); location.reload(); return; }
  await save(); if (await newLock('Cancel')) { lockLabel(); note('Locked with your passphrase. You’ll be asked for it next time.'); }
};
$('b-unlock').onclick = async () => {
  if (await ask('Take the passphrase off? Your memories and agents will be saved unprotected in this browser, and you’ll sign in again each time.', 'Cancel', 'Take it off') !== 'Take it off') return;
  await save(); await replaceAll(null, { files: 'same', ui, sites, vault: vault.save() }); lockLabel(); note('The passphrase is off');
};

$('retry').onclick = () => location.reload();
start().catch(e => { console.error(e); $('step').textContent = 'It didn’t start: ' + e.message; $('retry').hidden = false; tellHost({ error: e.message }); });
window.brainstem = { get machine() { return m; }, save };
