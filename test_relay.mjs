// WORKERD=<path to workerd> node test_relay.mjs : sign-in through the blind relay, against the real GitHub.
// It asks GitHub for a sign-in code, which nobody approves, so no account is used.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import tls from 'node:tls'; import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process'; import { boot, serial, SITE } from './boot_node.mjs'; import { sealedSignIn } from './site/machine.js'; import { guard, Vault } from './site/guard.js';
const free = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); }), [ONE, TWO, FAKE] = [await free(), await free(), await free()];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')), kids = [], seen = { up: [], down: [] };
const Real = globalThis.WebSocket;
globalThis.WebSocket = class extends Real { constructor(u) { super(u); this.addEventListener('message', e => seen.down.push(Buffer.from(e.data))); } send(d) { seen.up.push(Buffer.from(d)); super.send(d); } };
async function relay(port, edit = s => s) {
  const at = path.join(dir, String(port)); fs.mkdirSync(at);
  fs.writeFileSync(at + '/worker.js', edit(fs.readFileSync('relay/worker.js', 'utf8')));
  fs.writeFileSync(at + '/c.capnp', fs.readFileSync('relay/local.capnp', 'utf8').replace('8787', String(port)).replace('services = [', 'services = [(name = "internet", network = (allow = ["public", "private"], tlsOptions = (trustBrowserCas = true))), '));
  kids.push(spawn(process.env.WORKERD || 'cache/workerd-darwin-arm64', ['serve', at + '/c.capnp'], { stdio: 'inherit' }));
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/`); return `ws://127.0.0.1:${port}/`; } catch (e) { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('relay did not start');
}
const st = zlib.zstdDecompressSync(fs.readFileSync(SITE + '/state.bin.zst'), { params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } });
const plain = [];
const make = opts => boot({ initial_state: { buffer: st.buffer.slice(st.byteOffset, st.byteOffset + st.length) } }, opts), nowhere = async u => { plain.push(u); return new Response('no', { status: 503 }); };
let rooms = 0; const start = async (url, vault = new Vault()) => { const m = make({ fetch: guard({ vault, fetch: nowhere, signIn: sealedSignIn(() => { rooms++; return make({ relay: url, fetch: nowhere }); }) }) }); await m.ready; await m.wake(); return m; };
const test = async (n, fn) => { const t = Date.now(); try { console.log(`ok   ${n} (${Date.now() - t + (await fn(), Date.now() - t)} ms)`); } catch (e) { process.exitCode = 1; console.log(`FAIL ${n}\n${e.stack}`); } };
const login = m => m.request('/login', { method: 'POST' });

await test('a real GitHub code arrives, and the relay saw only ciphertext', async () => {
  const m = await start(await relay(ONE)), r = await login(m), d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.match(d.user_code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const pending = (await serial(m.vm).sh('cat /home/brainstem/.brainstem/src/rapp_brainstem/.copilot_pending')).out, device = /"device_code": "([^"]+)"/.exec(pending)[1];
  await new Promise(r => setTimeout(r, 7000));                                     // let it poll for the token too
  const up = Buffer.concat(seen.up), down = Buffer.concat(seen.down); assert.ok(up.length > 500 && down.length > 3000);
  for (const secret of [d.user_code, device, 'device_code', 'client_id', 'access_token', '/login', 'HTTP/1.1']) assert.ok(!up.includes(secret) && !down.includes(secret), 'relay could read: ' + secret);
  assert.ok(up.includes('github.com'), 'the site name is the one thing visible'); assert.ok(!plain.some(u => u.includes('github.com/login')), 'nothing went the old way');
});
await test('a relay that poses as GitHub is refused', async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=github.com', '-addext', 'subjectAltName=DNS:github.com', '-keyout', dir + '/k', '-out', dir + '/c'], { stdio: 'ignore' });
  let stolen = ''; const fake = tls.createServer({ key: fs.readFileSync(dir + '/k'), cert: fs.readFileSync(dir + '/c') }, s => s.on('data', d => { stolen += d; }).on('error', () => {})); fake.on('tlsClientError', () => {});
  await new Promise(r => fake.listen(FAKE, '127.0.0.1', r));
  const m = await start(await relay(TWO, s => s.replace("hostname: 'github.com', port: 443", `hostname: '127.0.0.1', port: ${FAKE}`)));
  const r = await login(m); assert.ok(r.status >= 400, 'login should fail'); assert.doesNotMatch(await r.text(), /user_code/); assert.equal(stolen, '');
});
await test('the tunnel carries github.com only, and the Brainstem’s own machine has no tunnel', async () => {
  assert.equal(rooms, 2, 'one separate sign-in machine each');
  const own = await start(`ws://127.0.0.1:${ONE}/`), quiet = seen.up.length; assert.notEqual((await serial(own.vm).sh('curl -sS -m 5 https://github.com', 20000)).code, 0); assert.equal(seen.up.length, quiet);
  const m = make({ relay: `ws://127.0.0.1:${ONE}/`, fetch: nowhere }); await m.ready; await m.wake(); const before = seen.up.length;
  const r = await serial(m.vm).sh('curl -sS -m 10 https://example.com', 20000); assert.notEqual(r.code, 0); assert.equal(seen.up.length, before);
});
kids.forEach(k => k.kill()); fs.rmSync(dir, { recursive: true }); process.exit();
