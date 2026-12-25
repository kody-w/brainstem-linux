// PLAYWRIGHT=<playwright-core> CHROME=<chromium> node test_page.mjs [url] : the page in a real browser. Model replies are canned.
import assert from 'node:assert/strict'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const root = path.resolve('site'), shots = process.env.SHOTS;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
const srv = http.createServer((q, a) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p === '/host.html') { a.writeHead(200, { 'content-type': 'text/html' }); return a.end('<body style="margin:0"><div id="b" style="height:100vh"></div>'); }
  const f = path.join(root, p.endsWith('/') ? p + 'index.html' : p);
  if (!f.startsWith(root) || !fs.existsSync(f)) { a.writeHead(404); return a.end(); }
  a.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'content-length': fs.statSync(f).size, 'access-control-allow-origin': '*' }); fs.createReadStream(f).pipe(a);
});
await new Promise(r => srv.listen(0, r)); const PORT = srv.address().port, URL_ = process.argv[2] || `http://127.0.0.1:${PORT}/`, ALONE = URL_.startsWith('file:');
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': '*' };
const J = (r, o) => r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(o) });
async function world(ctx) {
  await ctx.route(/rapp-auth\..*\/device$/, r => J(r, { device_code: 'd', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 }));
  await ctx.route(/rapp-auth\..*\/poll$/, r => J(r, { access_token: 'ghu_test' }));
  await ctx.route(/api\.github\.com/, r => J(r, r.request().url().includes('/v2/token') ? { token: 'tid=x', expires_at: Date.now() / 1000 + 1500, endpoints: { api: 'https://api.individual.githubcopilot.com' } } : { login: 'tester' }));
  await ctx.route(/githubcopilot\.com/, r => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: cors });
    if (r.request().url().endsWith('/models')) return J(r, { data: [{ id: 'gpt-4o', name: 'GPT-4o', capabilities: { type: 'chat', supports: { tool_calls: true } }, model_picker_enabled: true }] });
    const b = JSON.parse(r.request().postData()), last = b.messages.at(-1), used = last.role === 'tool';
    const call = { id: 'c1', type: 'function', function: { name: 'ManageMemory', arguments: '{"memory_type":"fact","content":"The lantern is in the attic","importance":3}' } };
    const say = used ? 'Remembered. The lantern is in the attic.' : null, plain = !/remember/i.test(String(last.content));
    const text = say || (plain ? 'Hello from inside Linux.' : null);
    if (!b.stream) return J(r, { choices: [{ index: 0, message: text ? { role: 'assistant', content: text } : { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: text ? 'stop' : 'tool_calls' }] });
    const ev = o => 'data: ' + JSON.stringify(o) + '\n\n';
    r.fulfill({ status: 200, headers: cors, contentType: 'text/event-stream', body: ev({ choices: [{ index: 0, delta: text ? { content: text } : { tool_calls: [{ index: 0, ...call }] } }] }) + ev({ choices: [{ index: 0, delta: {}, finish_reason: text ? 'stop' : 'tool_calls' }] }) + 'data: [DONE]\n\n' });
  });
}
const br = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await br.newContext({ viewport: { width: 1180, height: 760 } }); await world(ctx);
const watch = p => { p.bad = []; p.on('pageerror', e => p.bad.push(e.message)); p.on('console', c => c.type() === 'error' && p.bad.push(c.text())); return p; };
const shot = (p, n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
const up = p => p.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 90000 });
const test = async (n, fn) => { const t = Date.now(); try { const r = await fn(); console.log(`ok   ${n} (${((Date.now() - t) / 1000).toFixed(1)}s) ${r || ''}`); } catch (e) { process.exitCode = 1; console.log(`FAIL ${n}\n${e.stack.split('\n').slice(0, 8).join('\n')}`); } };
const say = async (f, text) => { const box = f.locator('textarea, input[type=text]').filter({ visible: true }).last(); await box.fill(text); await box.press('Enter'); };
const page = watch(await ctx.newPage()), chat = page.frameLocator('#chat');
const asked = []; page.on('request', q => /^(https?|wss?):/.test(q.url()) && asked.push(q.url()));
await test('opens', async () => { await page.goto(URL_); await up(page); await chat.locator('header').first().waitFor(); await page.waitForTimeout(1500); await shot(page, '1-open'); if (ALONE) assert.deepEqual(asked, [], 'a file on its own should ask the network for nothing'); });
await test('the chat page cannot see this browser’s storage for the site', async () => {
  const f = page.frames().find(x => x.parentFrame() === page.mainFrame()); await page.evaluate(() => localStorage.setItem('vb_gh_token', 'fake'));
  assert.equal(await f.evaluate(() => { try { return parent.localStorage.getItem('vb_gh_token'); } catch (e) { return 'blocked'; } }), 'blocked'); assert.equal(await f.evaluate(() => localStorage.getItem('vb_gh_token')), null); });
await test('signs in from the page', async () => {
  const f = page.frames().find(x => x.parentFrame() === page.mainFrame());
  await chat.getByRole('button', { name: 'Sign in with GitHub' }).click(); await chat.getByText('ABCD-1234').first().waitFor();
  for (let i = 0; ; i++) { const s = await f.evaluate(() => fetch('/health').then(r => r.json())); if (!/unauth/.test(s.status)) break; if (i > 20) throw new Error(JSON.stringify(s)); await page.waitForTimeout(500); } });
await test('chats in the real page and runs an agent', async () => { await say(chat, 'Please remember where the lantern is'); await chat.getByText('Remembered. The lantern is in the attic.').first().waitFor({ timeout: 30000 }); await page.waitForTimeout(600); await shot(page, '2-chat'); });
await test('a real terminal', async () => { await page.click('#b-term'); await page.waitForTimeout(1200); await page.keyboard.type('uname -srm; cat ~/.brainstem/COMMIT; echo "typed here" > ~/note.txt\n'); await page.waitForTimeout(1500); await shot(page, '3-terminal'); assert.match(await page.locator('#terminal').innerText(), /Linux 7/); await page.click('#b-term'); });
await test('memory, files and sign-in survive a reload', async () => {
  await page.waitForTimeout(1500); await page.evaluate(() => brainstem.save()); const t = Date.now(); await page.reload(); await up(page); const ms = Date.now() - t;
  const f = page.frames().find(x => x.parentFrame() === page.mainFrame()); const s = await f.evaluate(() => fetch('/health').then(r => r.json())); assert.doesNotMatch(s.status, /unauth/);
  await page.click('#b-term'); await page.waitForTimeout(1000); await page.keyboard.type('cat ~/note.txt; cat ~/.brainstem/src/rapp_brainstem/.brainstem_data/*/*.json ~/.brainstem/src/rapp_brainstem/.brainstem_data/*.json 2>/dev/null | grep -o "The lantern is in the attic"\n'); await page.waitForTimeout(1500);
  const text = await page.locator('#terminal').innerText(); assert.match(text, /typed here\s*\n/); assert.match(text, /\n\s*The lantern is in the attic/); return `back in ${(ms / 1000).toFixed(1)}s`; });
await test('a second tab does not overwrite the first', async () => { const p = await ctx.newPage(); await p.goto(URL_); await up(p); assert.match(await p.textContent('#note'), /another tab/); await p.close(); });
if (!ALONE) await test('works inside another site, after being allowed', async () => {
  const p = watch(await ctx.newPage()); await p.goto(`http://localhost:${PORT}/host.html`);
  await p.evaluate(async u => { const { brainstem } = await import(u + 'embed.js'); window.b = await brainstem(document.getElementById('b')); }, URL_);
  const inner = p.frameLocator('#b iframe'); const chatIn = p.frames().find(f => f.url().startsWith(URL_)).childFrames()[0];
  await chatIn.evaluate(() => fetch('/login', { method: 'POST' })); await p.waitForTimeout(3500);
  const no = p.evaluate(() => b.ask('hi').catch(e => e.message)); await inner.getByRole('button', { name: 'Don’t allow' }).click(); assert.equal(await no, 'not allowed');
  const yes = p.evaluate(() => b.ask('hi')); await inner.getByRole('button', { name: 'Allow', exact: true }).click(); assert.equal(await yes, 'Hello from inside Linux.'); await shot(p, '4-embedded'); await p.close(); });
await test('fits a phone', async () => { const c = await br.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await world(c); const p = await c.newPage(); await p.goto(URL_); await up(p); await p.waitForTimeout(1200); await shot(p, '5-phone'); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await c.close(); });
console.log('page errors:', page.bad.length ? page.bad : 'none');
await br.close(); process.exit();
