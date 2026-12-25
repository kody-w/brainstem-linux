import { Machine } from './machine.js';
const $ = id => document.getElementById(id), here = new URL('.', import.meta.url).href;
// Where the parts come from: files next to this page, or, in the one-file version, the page itself.
const parts = window.onefile || { url: n => here + n, disk: here + 'disk/', text: n => fetch(here + n, { cache: 'no-cache' }).then(r => r.text()) };
const embedded = window.top !== window, note = (t, c = '') => { $('note').textContent = t; $('note').className = c; };

// ── Small store in this browser: your changed files, and the chat page's own settings ──
const db = new Promise((ok, no) => { const r = indexedDB.open('brainstem-tab', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (mode, fn) => { const t = (await db).transaction('kv', mode), r = fn(t.objectStore('kv')); return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };
const load = k => kv('readonly', s => s.get(k)).catch(() => undefined);

function ask(text, ...choices) {                              // resolves with the label pressed, or null
  const d = $('ask'); d.querySelector('p').textContent = text; const row = d.querySelector('div'); row.replaceChildren();
  return new Promise(ok => {
    choices.forEach((c, i) => { const b = document.createElement('button'); b.textContent = c; if (i === choices.length - 1) b.className = 'main'; b.onclick = () => { d.close(); ok(c); }; row.append(b); });
    d.oncancel = () => ok(null); d.showModal();
  });
}

// Only one tab may save, or two tabs would overwrite each other.
const saver = new Promise(ok => navigator.locks ? navigator.locks.request('brainstem-tab', { ifAvailable: true }, l => { ok(!!l); return l && new Promise(() => {}); }).catch(() => ok(true)) : ok(true));

let m, ui = {}, saving = null, stopped = false;
async function download(build) {
  if (parts.state) return parts.state();
  const url = here + 'state.bin.zst?v=' + build.state, cache = await caches.open('brainstem-tab').catch(() => null);
  let r = await cache?.match(url);
  if (!r) {
    r = await fetch(url); if (!r.ok) throw new Error('the machine could not be downloaded');
    let got = 0; const parts = [], reader = r.body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; $('bar').firstChild.style.width = Math.min(100, got / build.bytes * 100) + '%'; }
    const blob = new Blob(parts); if (blob.size !== build.bytes) throw new Error('the download was cut short');
    if (cache) { for (const k of await cache.keys()) if (k.url !== url) await cache.delete(k); await cache.put(url, new Response(blob)).catch(() => {}); }
    return blob.arrayBuffer();
  }
  $('bar').firstChild.style.width = '100%';
  return r.arrayBuffer();
}

async function start() {
  const [build, config] = (await Promise.all(['build.json', 'config.json'].map(parts.text))).map(JSON.parse);
  if ($('b-file')) $('b-file').hidden = !config.relay;        // without a relay that file has no way to sign in
  const state = await download(build);
  $('step').textContent = 'Starting it…';
  m = new Machine(window.V86, { wasm_path: parts.url('v86.wasm'), bios: { url: parts.url('seabios.bin') }, vga_bios: { url: parts.url('vgabios.bin') },
    filesystem: { baseurl: parts.disk, basefs: parts.url('fs.json') }, initial_state: { buffer: state } }, { relay: config.relay });
  await m.ready; await m.wake();
  const files = await load('files'); ui = (await load('ui')) || {};
  if (files) {
    try { await m.restore(files.bytes); }
    catch (e) {
      stopped = true;                                          // never save over a copy we could not read
      ask('Your saved Brainstem could not be opened, so this is a fresh one. The saved copy is untouched. Use Keep a copy before starting over.', 'OK');
    }
  }
  await show();
  $('splash').hidden = true; document.querySelector('footer').hidden = false;
  if (!await saver) { stopped = true; note('Already open in another tab, so this one won’t be saved', 'bad'); }
  else if (!stopped) note(files ? 'Welcome back. Everything saves itself.' : 'Running on Linux in this tab. Everything saves itself.');
  setInterval(() => document.hidden || save(), 20000);
  addEventListener('visibilitychange', () => document.hidden && save());
  document.documentElement.dataset.ready = '1'; tellHost({ ready: true });
}

async function show() {
  const [page, shim] = await Promise.all([m.request('/').then(r => r.text()), parts.text('shim.js')]);
  const first = JSON.stringify({ storage: ui }).replace(/</g, '\\u003c');
  const shown = new Promise(ok => $('chat').addEventListener('load', ok, { once: true }));
  $('chat').srcdoc = page.replace(/<head[^>]*>/i, h => `${h}<script>window.__tab=${first};\n${shim}<\/script>`);
  await shown;
}

function save() {
  if (stopped || !m) return Promise.resolve();
  return saving ??= (async () => {
    try {
      const c = await m.changes();
      if (c) { note('Saving…', 'busy'); await kv('readwrite', s => s.put({ bytes: c.bytes, at: Date.now() }, 'files')); c.done(); navigator.storage?.persist?.(); note('Saved in this browser'); }
    } catch (e) { note('Could not save: ' + e.message, 'bad'); }
    saving = null;
  })();
}
let soon; const saveSoon = () => { clearTimeout(soon); soon = setTimeout(save, 800); };

// ── The chat page's requests ──
addEventListener('message', async e => {
  if (e.source !== $('chat').contentWindow || !e.data) return;
  if (e.data.tab === 'storage') { ui = e.data.all; if (!stopped) kv('readwrite', s => s.put(ui, 'ui')).catch(() => {}); return; }
  if (e.data.tab !== 'fetch') return;
  const port = e.ports[0], stop = new AbortController(); port.onmessage = () => stop.abort();
  try {
    const r = await m.request(e.data.path, { method: e.data.method, headers: Object.fromEntries(e.data.headers), body: e.data.body, signal: stop.signal });
    port.postMessage({ head: { status: r.status, headers: [...r.headers] } });
    if (r.body) for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; port.postMessage({ chunk: value }); }
    port.postMessage({ end: true });
  } catch (err) { port.postMessage({ error: err.message }); }
  if (e.data.method !== 'GET' || /^\/login/.test(e.data.path)) saveSoon();
});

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
$('b-keep').onclick = async () => {
  const c = await m.helper('/save?since=').then(async r => r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : null);
  const bytes = stopped && (await load('files'))?.bytes || c; if (!bytes) return note('Nothing to copy yet');
  if (await ask('This file holds your whole Brainstem: memory, agents and your GitHub sign-in. Keep it private.', 'Cancel', 'Save the file') !== 'Save the file') return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes])); a.download = `my-${new Date().toISOString().slice(0, 10)}.brainstem`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('b-load').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = ''; if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return note('That is not a Brainstem copy', 'bad');
  if (await ask('Replace the Brainstem in this tab with the one in that file? Its agents run as part of your Brainstem, so only open a copy you trust.', 'Cancel', 'Replace') !== 'Replace') return;
  await saving; stopped = true; await kv('readwrite', s => { s.put({ bytes, at: Date.now() }, 'files'); }); location.reload();
};
$('b-over').onclick = async () => {
  if (await ask('Start over with a new Brainstem? This erases the memory, agents and sign-in saved in this browser.', 'Cancel', 'Erase and start over') !== 'Erase and start over') return;
  await saving; stopped = true; await kv('readwrite', s => s.clear()); location.reload();
};

$('retry').onclick = () => location.reload();
start().catch(e => { console.error(e); $('step').textContent = 'It didn’t start: ' + e.message; $('retry').hidden = false; tellHost({ error: e.message }); });
window.brainstem = { get machine() { return m; }, save };
