// node test_catalogue.mjs : forty agents from the public catalogue, spread evenly over it, loaded into one machine. Needs kody-w/RAR beside this folder.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { boot, SITE } from './boot_node.mjs';
const all = [], walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/_agent\.py$/.test(e.name) && e.name !== 'basic_agent.py') all.push(p); } }; walk('../RAR/agents');
const step = Math.ceil(all.length / 40), pick = all.sort().filter((_, i) => i % step === (+process.argv[2] || 0));
const st = zlib.zstdDecompressSync(fs.readFileSync(SITE + '/state.bin.zst'), { params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } });
const m = boot({ initial_state: { buffer: st.buffer.slice(st.byteOffset, st.byteOffset + st.length) } }, { fetch: async () => new Response('', { status: 403 }) }); await m.ready; await m.wake();
const bad = [];
for (const f of pick) {
  const d = new FormData(); d.append('file', new Blob([fs.readFileSync(f)]), path.basename(f)); const q = new Request('http://x/', { method: 'POST', body: d });
  const r = await m.request('/agents/import', { method: 'POST', headers: Object.fromEntries(q.headers), body: new Uint8Array(await q.arrayBuffer()) }), t = await r.text(); if (r.status !== 200 || /"error"/.test(t)) bad.push(path.basename(f) + ': ' + t.slice(0, 200).replace(/\s+/g, ' '));
}
const t = Date.now(), h = await (await m.request('/health')).json(); console.log(bad.join('\n')); console.log(`${pick.length - bad.length} of ${pick.length} loaded, and all ${h.agents.length} are listed in ${Date.now() - t} ms.${bad.length ? ' Not loaded: ' + bad.map(b => b.split(':')[0]).join(', ') : ''}`);
process.exit(bad.length ? 1 : 0);
