// A real Linux machine running a real Brainstem, inside this page. Used by the page, the builder and the tests.
const AUTH = 'https://rapp-auth.kwildfeuer.workers.dev';      // the older sign-in helper, used only when no relay is set (see relay/)
const enc = new TextEncoder(), dec = new TextDecoder();
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

// Every web request made inside the machine comes out here.
export async function outside(url, opts = {}) {
  const u = new URL(url), headers = new Headers(opts.headers);
  if (/^(localhost|.*\.localhost|.*\.external|0\.0\.0\.0|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\]|.*\.local)$/i.test(u.hostname))
    return new Response('The machine in this tab cannot reach your computer or your local network.', { status: 403 });
  if (u.hostname === 'github.com' && u.pathname.startsWith('/login/')) {
    const form = Object.fromEntries(new URLSearchParams(dec.decode(opts.body || new Uint8Array())));
    if (form.grant_type === 'refresh_token') return json({ error: 'unsupported_grant_type' });
    const device = u.pathname === '/login/device/code';
    const r = await fetch(AUTH + (device ? '/api/auth/device' : '/api/auth/device/poll'), {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit',
      body: JSON.stringify(device ? {} : { device_code: form.device_code }) });
    const data = await r.json().catch(() => ({}));
    if (device) return json(data, r.status);
    return json(data.access_token || data.error ? data : { error: r.status === 429 ? 'slow_down' : 'authorization_pending' });
  }
  if (u.hostname === 'api.github.com') for (const h of [...headers.keys()]) if (/^editor-/i.test(h)) headers.delete(h);
  headers.delete('connection'); headers.delete('user-agent'); headers.delete('accept-encoding');
  try {
    return await fetch(url, { method: opts.method, headers, body: opts.body, credentials: 'omit' });
  } catch (e) {
    return new Response(`${u.hostname} does not accept requests from a browser tab, or the network is down.`, { status: 502 });
  }
}

export class Machine {
  constructor(V86, config, { fetch = outside, relay = '' } = {}) {
    this.relay = relay;
    this.vm = new V86({
      memory_size: 256 * 1024 * 1024, vga_memory_size: 2 * 1024 * 1024,
      cmdline: 'console=ttyS0 tsc=reliable mitigations=off random.trust_cpu=on init_on_free=1 quiet',
      net_device: { type: 'virtio', relay_url: 'fetch' }, preserve_mac_from_state_image: true,
      disable_keyboard: true, disable_mouse: true, disable_speaker: true, autostart: true, ...config });
    this.ready = new Promise(r => this.vm.add_listener('emulator-ready', () => {
      this.vm.network_adapter.fetch = (url, opts) => fetch(url, opts); r(); }));
    this.vm.add_listener('tcp-connection', conn => { if (conn.sport === 443 && relay) tunnel(conn, relay); });
  }

  // One HTTP request into the machine. Resolves at the headers; the body streams.
  request(path, { method = 'GET', headers = {}, body = null, port = 7071, signal } = {}) {
    if (typeof body === 'string') body = enc.encode(body);
    return new Promise((resolve, reject) => {
      const conn = this.vm.network_adapter.connect(port);
      let head = null, held = new Uint8Array(), out, left = Infinity, chunked = false, over = false;
      const finish = err => {
        if (over) return; over = true;
        if (!head) reject(err || new Error('the machine closed the connection'));
        else if (err) out.error(err); else out.close();
        try { conn.close(); } catch (e) {}
      };
      signal?.addEventListener('abort', () => finish(new DOMException('Aborted', 'AbortError')));
      const feed = data => {
        if (!chunked) { out.enqueue(data); left -= data.length; if (left <= 0) finish(); return; }
        held = join(held, data);
        for (;;) {
          const i = find(held, '\r\n'); if (i < 0) return;
          const size = parseInt(dec.decode(held.subarray(0, i)), 16);
          if (!size) return finish();
          if (held.length < i + 2 + size + 2) return;
          out.enqueue(held.slice(i + 2, i + 2 + size)); held = held.slice(i + 4 + size);
        }
      };
      conn.on('connect', () => {
        const lines = [`${method} ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Connection: close', `Content-Length: ${body ? body.length : 0}`];
        for (const [k, v] of Object.entries(headers)) if (!/^(host|connection|content-length|origin|referer)$/i.test(k)) lines.push(`${k}: ${String(v).replace(/[\r\n]/g, ' ')}`);
        conn.write(enc.encode(lines.join('\r\n') + '\r\n\r\n'));
        if (body) conn.write(body);
      });
      conn.on('data', data => {
        if (over) return;
        data = new Uint8Array(data);
        if (head) return feed(data);
        held = join(held, data);
        const i = find(held, '\r\n\r\n'); if (i < 0) return;
        const [first, ...rest] = dec.decode(held.subarray(0, i)).split('\r\n');
        head = new Headers(rest.map(l => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
        const status = +first.split(' ')[1], extra = held.slice(i + 4), none = status === 204 || status === 304 || method === 'HEAD';
        held = new Uint8Array(); chunked = /chunked/i.test(head.get('transfer-encoding') || '');
        if (head.has('content-length')) left = +head.get('content-length');
        const stream = new ReadableStream({ start(c) { out = c; }, cancel() { finish(); } });
        resolve(new Response(none ? null : stream, { status, headers: head }));
        if (none || left === 0) return finish();
        if (extra.length) feed(extra);
      });
      conn.on('shutdown', () => finish()); conn.on('close', () => finish());
    });
  }

  helper(path, opts) { return this.request(path, { port: 7000, ...opts }); }

  // A resumed machine wakes with an old clock and everyone else's random numbers. Fix both before anything runs.
  async wake() {
    const seed = Array.from(crypto.getRandomValues(new Uint8Array(64)), b => b.toString(16).padStart(2, '0')).join('');
    const r = await this.helper('/wake', { method: 'POST', body: JSON.stringify({ time: Date.now() / 1000, seed, sealed: !!this.relay }) });
    if (!r.ok) throw new Error('the machine did not wake up');
  }

  async restore(bytes) {
    const r = await this.helper('/restore', { method: 'POST', body: bytes });
    if (!r.ok) throw new Error('your saved files could not be put back');
    const got = await r.json();
    if (got.model) await this.request('/models/set', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: got.model }) });
    this.mark = got.mark;
    return got;
  }

  // Everything changed since the machine was built, or null when nothing changed since the last save.
  async changes() {
    const r = await this.helper('/save?since=' + (this.mark || ''));
    if (r.status !== 200) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { bytes, done: () => { this.mark = r.headers.get('x-mark'); } };
  }
}

// Carry a connection the machine has already encrypted. Only github.com, and the relay goes nowhere else either.
function tunnel(conn, relay) {
  let held = new Uint8Array(), ws = null, over = false; const waiting = [];
  const end = () => { if (over) return; over = true; try { conn.close(); } catch (e) {} try { ws?.close(); } catch (e) {} };
  conn.on('data', data => {
    data = new Uint8Array(data).slice(); if (over) return;
    if (ws) return ws.readyState === 1 ? ws.send(data) : void waiting.push(data);
    held = join(held, data);
    if (held.length < 5 || held.length < 5 + (held[3] << 8 | held[4])) return held.length > 20000 && end();
    if (serverName(held) !== 'github.com') return end();
    waiting.push(held);
    ws = new WebSocket(relay); ws.binaryType = 'arraybuffer';
    ws.onopen = () => { for (const d of waiting.splice(0)) ws.send(d); };
    ws.onmessage = e => over || conn.write(new Uint8Array(e.data));
    ws.onclose = ws.onerror = end;
  });
  conn.on('shutdown', end); conn.on('close', end);
  conn.accept();
}

// The site named in a TLS ClientHello.
function serverName(b) {
  try {
    if (b[0] !== 22 || b[5] !== 1) return null;
    const u16 = i => b[i] << 8 | b[i + 1];
    let i = 43; i += 1 + b[i]; i += 2 + u16(i); i += 1 + b[i];
    for (const end = i + 2 + u16(i), _ = i += 2; i + 4 <= end; i += 4 + u16(i + 2)) if (u16(i) === 0) return dec.decode(b.subarray(i + 9, i + 9 + u16(i + 7)));
  } catch (e) {}
  return null;
}

function join(a, b) { if (!a.length) return b; const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }
function find(h, s) { const n = enc.encode(s); outer: for (let i = 0; i + n.length <= h.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; }
