// Everything the machine sends to the outside passes through here. Two promises:
//  - the real GitHub and Copilot tokens never enter the machine; programs there only ever hold stand-ins
//  - nothing goes to a site you, or your company's list, have not agreed to
const dec = new TextDecoder();
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const text = (t, status) => new Response(t, { status, headers: { 'content-type': 'text/plain' } });
const CLIENT = 'Iv1.b507a08c87ecfe98';                          // the app the Brainstem itself signs in as
const READ_ONLY = new Set(['raw.githubusercontent.com', 'api.github.com', 'kody-w.github.io', 'hacker-news.firebaseio.com']);
const PRIVATE = /^(localhost|.*\.localhost|.*\.external|.*\.local|.*\.internal|[^.]+|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\..*|\[.*\])$/i;
export const isPrivate = host => PRIVATE.test(host.replace(/\.$/, ''));

export class Vault {
  constructor(saved = []) { this.items = new Map(saved); this.changed = () => {}; }     // stand-in -> { real, kind }
  hide(real, kind) {
    if (!real) return real;
    for (const [s, v] of this.items) if (v.real === real) return s;
    const s = (kind === 'session' ? 'tid' : String(real).slice(0, 3)) + '_tab_' + Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('');
    this.items.set(s, { real, kind });
    const same = [...this.items].filter(([, v]) => v.kind === kind); if (same.length > 4) this.items.delete(same[0][0]);
    this.changed(); return s;
  }
  real(standin, kind) { const v = this.items.get(standin); return v?.kind === kind ? v.real : null; }
  clear() { this.items.clear(); this.changed(); }
  save() { return [...this.items]; }
}

export function guard({ vault, signIn, ask = async () => 'no', policy = {}, log = () => {}, signInBy = 'github.com', fetch = globalThis.fetch.bind(globalThis) }) {
  const listOnly = policy.askAboutOtherSites === false, once = new Map(), always = new Set((policy.sites || []).map(s => s.toLowerCase()));
  const send = async (e, url, method, headers, body) => {
    for (const h of ['connection', 'user-agent', 'accept-encoding']) headers.delete(h);
    try {
      const r = await fetch(url, { method, headers, body, credentials: 'omit' });
      if (r.url && isPrivate(new URL(r.url).hostname)) return stop(e, 'That address leads to a private network.', 403);
      return r;
    } catch (err) { e.result = 'Failed'; return text(`${new URL(url).hostname} does not accept requests from a browser tab, or the network is down.`, 502); }
  };
  const stop = (e, why, status = 403) => { e.result = 'Blocked'; return text(why, status); };
  const bearer = (headers, kind) => vault.real((headers.get('authorization') || '').replace(/^(token|bearer)\s+/i, ''), kind);

  // Every request leaves one line behind: where, what for, how much, and whether it went.
  return async (url, opts = {}) => {
    const e = { at: Date.now(), site: new URL(url).hostname, what: 'An agent', bytes: opts.body?.length || 0, result: 'Sent' };
    try { return await handle(e, url, opts); } finally { log(e); }
  };
  async function handle(e, url, opts) {
    const u = new URL(url), headers = new Headers(opts.headers), method = (opts.method || 'GET').toUpperCase(), host = u.hostname.toLowerCase();
    if (!/^https?:$/.test(u.protocol) || isPrivate(host)) return stop(e, 'The machine in this tab cannot reach your computer or your local network.');

    if (host === 'github.com' && u.pathname.startsWith('/login/')) {
      e.what = 'Sign-in'; e.site = signInBy;
      const f = Object.fromEntries(new URLSearchParams(dec.decode(opts.body || new Uint8Array()))), device = u.pathname === '/login/device/code';
      if (!device && u.pathname !== '/login/oauth/access_token') return stop(e, 'Not part of signing in.');
      const form = { client_id: CLIENT };
      if (!device && f.grant_type === 'refresh_token') { const real = vault.real(f.refresh_token, 'refresh'); if (!real) return json({ error: 'bad_refresh_token' }); Object.assign(form, { grant_type: f.grant_type, refresh_token: real }); }
      else if (!device) Object.assign(form, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: f.device_code || '' });
      const { status, data } = await signIn(u.pathname, form);
      if (device) return json(data, status);
      if (data.access_token) return json({ ...data, access_token: vault.hide(data.access_token, 'github'), refresh_token: vault.hide(data.refresh_token, 'refresh') });
      return json({ error: data.error || (status === 429 ? 'slow_down' : 'authorization_pending') });
    }

    if (host === 'api.github.com' && u.pathname === '/copilot_internal/v2/token') {
      e.what = 'Sign-in';
      const real = bearer(headers, 'github'); if (!real || method !== 'GET') return json({ message: 'Bad credentials' }, 401);
      const r = await send(e, url, 'GET', new Headers({ authorization: 'token ' + real, accept: 'application/json' }));
      const data = await r.json().catch(() => ({}));
      return json(data.token ? { ...data, token: vault.hide(data.token, 'session') } : data, r.status);
    }
    if (/^([a-z0-9-]+\.)+githubcopilot\.com$/.test(host)) {
      e.what = 'Copilot';
      const real = bearer(headers, 'session'); if (!real) { e.result = 'Blocked'; return json({ error: { message: 'Not signed in' } }, 401); }
      headers.set('authorization', 'Bearer ' + real); return send(e, url, method, headers, opts.body);
    }

    const reading = /^(GET|HEAD)$/.test(method) && !headers.has('authorization') && u.href.length < 2000;
    if (!(!listOnly && READ_ONLY.has(host) && reading) && !always.has(host)) {
      if (listOnly) return stop(e, `${host} is not on your company's list of allowed sites.`);
      if (!once.has(host)) once.set(host, ask(host, reading ? 'read' : 'send').finally(() => setTimeout(() => once.delete(host), 60000)));
      const answer = await once.get(host);
      if (answer === 'always') always.add(host); else if (answer !== 'once') return stop(e, `You did not allow this Brainstem to contact ${host}.`);
    }
    return send(e, url, method, headers, opts.body);
  }
}

// The older helper, used only when no relay is set. It sees the token on its way back.
export async function helperSignIn(path, form) {
  const device = path === '/login/device/code';
  if (form.grant_type === 'refresh_token') return { status: 200, data: { error: 'unsupported_grant_type' } };
  const r = await fetch('https://rapp-auth.kwildfeuer.workers.dev' + (device ? '/api/auth/device' : '/api/auth/device/poll'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit', body: JSON.stringify(device ? {} : { device_code: form.device_code }) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
