// node test.mjs : resume the shipped snapshot and use the Brainstem end to end. The model's replies are canned.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import zlib from 'node:zlib';
import { boot, serial, SITE } from './boot_node.mjs';
import { outside } from './site/machine.js';
const asked = [];
const J = (o, h = {}) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json', ...h } });
async function world(url, opts) {
  asked.push({ url, method: opts.method, headers: opts.headers, body: opts.body && new TextDecoder().decode(opts.body) });
  if (url === 'https://github.com/login/device/code') return J({ device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 });
  if (url === 'https://github.com/login/oauth/access_token') return J({ access_token: 'ghu_test', token_type: 'bearer' });
  if (url.endsWith('/copilot_internal/v2/token')) return J({ token: 'tid=test', expires_at: Date.now() / 1000 + 1500, endpoints: { api: 'https://api.individual.githubcopilot.com' } });
  if (url.endsWith('/models')) return J({ data: [{ id: 'gpt-4o', name: 'GPT-4o', capabilities: { type: 'chat', supports: { tool_calls: true } }, model_picker_enabled: true }] });
  if (url.endsWith('/chat/completions')) {
    const b = JSON.parse(asked.at(-1).body), last = b.messages.at(-1), used = last.role === 'tool';
    const message = used ? { role: 'assistant', content: 'Done: ' + last.content.slice(0, 80) }
      : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ManageMemory', arguments: JSON.stringify({ memory_type: 'fact', content: 'Kody likes lanterns', importance: 3 }) } }] };
    if (b.stream) {
      const delta = used ? { content: message.content } : { tool_calls: message.tool_calls.map(c => ({ index: 0, ...c })) };
      const ev = o => 'data: ' + JSON.stringify(o) + '\n\n';
      return new Response(ev({ choices: [{ index: 0, delta }] }) + ev({ choices: [{ index: 0, delta: {}, finish_reason: used ? 'stop' : 'tool_calls' }] }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    return J({ choices: [{ index: 0, message, finish_reason: used ? 'stop' : 'tool_calls' }] });
  }
  return new Response('no', { status: 404 });
}
const state = zlib.zstdDecompressSync(fs.readFileSync(SITE + '/state.bin.zst'), { params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } });
const resume = async () => {
  const t = Date.now(), m = boot({ initial_state: { buffer: state.buffer.slice(state.byteOffset, state.byteOffset + state.length) } }, { fetch: world });
  await m.ready; await m.wake(); assert.equal((await (await m.request('/version')).json()).version, fs.readFileSync('grail/rapp_brainstem/VERSION', 'utf8').trim());
  return [m, Date.now() - t];
};
const test = async (name, fn) => { const t = Date.now(); try { const r = await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)${r ? ' ' + r : ''}`); } catch (e) { console.log(`FAIL ${name}\n${e.stack}`); process.exitCode = 1; } };
const post = (m, p, o) => m.request(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o || {}) });
let a, b, saved;
await test('resumes and answers', async () => { let ms; [a, ms] = await resume(); return ms + ' ms to first answer'; });
await test('clock is right and random numbers are its own', async () => {
  let ms; [b, ms] = await resume(); const look = async m => (await serial(m.vm).sh('date +%s; head -c 16 /dev/urandom | base64')).out.trim().split('\n').slice(-2);
  const [x, y] = [await look(a), await look(b)];
  assert.ok(Math.abs(+x[0] - Date.now() / 1000) < 5, x[0]); assert.notEqual(x[1], y[1]);
});
await test('signs in with a GitHub code', async () => {
  const d = await (await post(a, '/login')).json(); assert.equal(d.user_code, 'ABCD-1234');
  for (let i = 0; i < 30; i++) { const s = await (await post(a, '/login/poll')).json(); if (s.status === 'ok' || s.authenticated) return JSON.stringify(s).slice(0, 90); await new Promise(r => setTimeout(r, 700)); }
  throw new Error('never signed in: ' + JSON.stringify(await (await a.request('/login/status')).json()));
});
await test('chats, and the agent really runs', async () => {
  const r = await (await post(a, '/chat', { user_input: 'Remember that I like lanterns' })).json();
  assert.match(r.response, /Done:/); assert.match(JSON.stringify(r.agent_logs), /ManageMemory/i); return r.response;
});
await test('streams a chat', async () => { const r = await post(a, '/chat/stream', { user_input: 'again' }); assert.equal(r.status, 200); const t = await r.text(); assert.match(t, /Done:/); assert.doesNotMatch(t, /"type": "error"/); });
await test('imports an agent', async () => {
  const f = new FormData(); f.append('file', new Blob(['from agents.basic_agent import BasicAgent\nclass HelloAgent(BasicAgent):\n    def __init__(self):\n        self.name="Hello"; self.metadata={"name":"Hello","description":"says hi","parameters":{"type":"object","properties":{}}}\n        super().__init__(self.name,self.metadata)\n    def perform(self, **k): return "hi"\n']), 'hello_agent.py');
  const q = new Request('http://x/', { method: 'POST', body: f });
  const r = await a.request('/agents/import', { method: 'POST', headers: Object.fromEntries(q.headers), body: new Uint8Array(await q.arrayBuffer()) });
  assert.equal(r.status, 200, await r.clone().text()); assert.match(await (await a.request('/agents')).text(), /hello_agent/);
});
await test('memory, agents and sign-in move to a fresh machine', async () => {
  saved = await a.changes(); assert.ok(saved); saved.done(); assert.equal(await a.changes(), null, 'nothing new to save');
  const got = await b.restore(saved.bytes); assert.equal(await b.changes(), null, 'a restored machine has nothing new to save');
  assert.match(await (await b.request('/agents')).text(), /hello_agent/);
  assert.equal((await serial(b.vm).sh('grep -rq "likes lanterns" /root/.brainstem/src/rapp_brainstem/.brainstem_data')).code, 0);
  const s = await (await b.request('/health')).json(); assert.notEqual(s.status, 'unauthenticated'); return `${got.files} files, ${(saved.bytes.length / 1024).toFixed(0)} KB`;
});
await test('cannot reach your computer or network', async () => {
  for (const u of ['http://localhost:7071/', 'http://7071.external/', 'http://127.0.0.1/', 'http://192.168.1.1/', 'http://[::1]/', 'http://2130706433/']) assert.equal((await outside(u)).status, 403, u);
});
process.exit();
