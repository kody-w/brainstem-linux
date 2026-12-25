// The files a first command needs, as one download. Without it each new browser fetches some 300 small files, one after another.
import fs from 'node:fs'; import fsp from 'node:fs/promises'; import path from 'node:path'; import zlib from 'node:zlib'; import { syncBuiltinESMExports } from 'node:module'; import { createHash } from 'node:crypto';
const used = new Set(), readFile = fsp.readFile; fsp.readFile = (f, ...more) => { if (path.basename(path.dirname(String(f))) === 'disk') used.add(path.basename(String(f))); return readFile(f, ...more); }; syncBuiltinESMExports();
const { boot, serial, SITE } = await import('./boot_node.mjs');
const st = zlib.zstdDecompressSync(fs.readFileSync(SITE + '/state.bin.zst'), { params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } });
const m = boot({ initial_state: { buffer: st.buffer.slice(st.byteOffset, st.byteOffset + st.length) } }, { fetch: async () => new Response('', { status: 503 }) }), s = serial(m.vm); await m.ready; await m.wake();
for (const c of ['python3 -c "import requests, urllib.request, json, sqlite3, csv, subprocess, bs4, yaml"', 'sh -lc "ls -la /; ps; df; grep x /etc/hosts"', 'curl --version', 'bash -c true']) await s.sh(c + ' >/dev/null 2>&1', 120000);
await (await m.request('/agents')).text();
const names = [...used].sort(), parts = names.map(n => fs.readFileSync(path.join(SITE, 'disk', n))), all = Buffer.concat(parts), table = {}; let at = 0; names.forEach((n, i) => { table[n] = [at, parts[i].length]; at += parts[i].length; });
if (names.length < 100) throw new Error('only ' + names.length + ' files were seen');
fs.writeFileSync(SITE + '/warm.bin', all); const b = JSON.parse(fs.readFileSync(SITE + '/build.json')); b.warm = { hash: createHash('sha256').update(all).digest('hex'), files: table }; fs.writeFileSync(SITE + '/build.json', JSON.stringify(b) + '\n');
console.log(`${names.length} files in one, ${(all.length / 1e6).toFixed(1)} MB`); process.exit();
