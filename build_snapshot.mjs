// Start the machine once, wait until the Brainstem answers, and save it running. The page resumes from here.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { createHash } from 'node:crypto'; import { execFileSync } from 'node:child_process';
import { boot, serial, SITE } from './boot_node.mjs';
const t = Date.now(), say = m => console.log(((Date.now() - t) / 1000).toFixed(1) + 's', m);
const m = boot({}, { fetch: async () => new Response('offline while building', { status: 503 }) }), s = serial(m.vm);
await m.ready; await s.wait(/# /); say('shell');
const up = async (path, opts) => { for (let i = 0; i < 240; i++) { const r = await Promise.race([m.request(path, opts).catch(() => null), new Promise(r => setTimeout(r, 4000))]); if (r?.ok) return r; await new Promise(r => setTimeout(r, 500)); } throw new Error(path + ' never answered\n' + (await s.sh('cat /tmp/*.log')).out); };
await up('/version'); say('Brainstem answers');
for (const p of ['/', '/health', '/agents', '/models', '/login/status', '/voice']) { const r = await up(p); await r.arrayBuffer(); }
const left = (await s.sh('ls -A /home/brainstem/.brainstem/src/rapp_brainstem | grep "^\\."')).out; say('dotfiles in image: ' + left.trim().split('\n').slice(1).join(' '));
if (/secret|token/.test(left.split('\n').slice(1).join())) throw new Error('a secret would be baked into the snapshot');
await s.sh('find /home/brainstem -name __pycache__ -prune -o -type f -print >/dev/null; sync; echo 3 > /proc/sys/vm/drop_caches; clear');
await (await up('/baseline', { port: 7000, method: 'POST' })).text(); await up('/', { port: 7000 });
await new Promise(r => setTimeout(r, 1500));
const state = new Uint8Array(await m.vm.save_state());
const packed = zlib.zstdCompressSync(state, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19, [zlib.constants.ZSTD_c_windowLog]: 27 }, pledgedSrcSize: state.length });
fs.writeFileSync(path.join(SITE, 'state.bin.zst'), packed);
const sha = createHash('sha256').update(packed).digest('hex');
fs.writeFileSync(path.join(SITE, 'build.json'), JSON.stringify({ state: sha, bytes: packed.length, brainstem: fs.readFileSync(new URL('./grail/rapp_brainstem/VERSION', import.meta.url), 'utf8').trim(), commit: execFileSync('git', ['-C', 'grail', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  shipped: ['context_memory', 'hacker_news', 'manage_memory'].map(n => createHash('sha256').update(fs.readFileSync(new URL(`./grail/rapp_brainstem/agents/${n}_agent.py`, import.meta.url))).digest('hex')) }) + '\n');
say(`snapshot ${(state.length / 1e6).toFixed(0)} MB -> ${(packed.length / 1e6).toFixed(1)} MB`);
process.exit(0);
