// The same machine outside a browser: builds the ready-to-run snapshot, and backs the tests.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { Machine } from './site/machine.js';
export const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'site');
const BUILD = path.join(SITE, '../build');
const f = n => path.join(SITE, n);
const { V86 } = await import(f('libv86.mjs'));
const read = (n, dir = SITE) => { const b = fs.readFileSync(path.join(dir, n)); return { buffer: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; };
export function boot(extra = {}, opts) {
  const cold = extra.initial_state ? {} : { bzimage: read('vmlinuz', BUILD), initrd: read('initramfs', BUILD) };
  return new Machine(V86, { wasm_path: f('v86.wasm'), bios: read('seabios.bin'), vga_bios: read('vgabios.bin'),
    filesystem: { baseurl: f('disk') + '/', basefs: f('fs.json') }, ...cold, ...extra }, opts);
}
export function serial(vm) {
  let text = '', n = 0;
  vm.add_listener('serial0-output-byte', b => { text += String.fromCharCode(b); });
  const wait = async (re, ms = 120000) => { for (const t = Date.now(); ;) { const m = text.match(re); if (m) return m; if (Date.now() - t > ms) throw new Error(`waited for ${re}\n${text.slice(-1500)}`); await new Promise(r => setTimeout(r, 30)); } };
  return { wait, text: () => text, async sh(cmd, ms) { const k = `K${++n}K`; vm.serial0_send(`${cmd}; echo "${k}"$?:\n`); const m = await wait(new RegExp(`\\n([\\s\\S]*?)${k}(\\d+):`), ms); text = text.slice(m.index + m[0].length); return { out: m[1].replace(/\x1b\[[?0-9;]*[a-zA-Z]|\r/g, ''), code: +m[2] }; } };
}
