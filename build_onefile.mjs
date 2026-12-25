// Pack the whole site into one .html that runs from a double-click: no server, no other files.
//   node build_onefile.mjs [out.html] [--relay wss://your-relay] [--config your-settings.json]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), S = n => path.join(HERE, 'site', n), read = n => fs.readFileSync(S(n), 'utf8');
const args = process.argv.slice(2), flag = n => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, 2)[1]; };
const given = flag('--config'), config = JSON.parse(given ? fs.readFileSync(given, 'utf8') : read('config.json')), relay = config.relay = flag('--relay') ?? config.relay ?? '';
const out = args[0] || S('brainstem.html');

const names = fs.readdirSync(S('disk')), table = {}, blobs = []; let pos = 0;
for (const n of names) { const b = fs.readFileSync(S('disk/' + n)); table[n] = [pos, b.length]; pos += b.length; blobs.push(b); }
const safe = s => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const data = (id, buf) => `<script type="text/plain" id="part-${id}">${buf.toString('base64')}</script>\n`;
const text = (id, s) => data(id, Buffer.from(s));

// Each file keeps its own scope and hands over what it exports.
const module = n => { const s = read(n), names = [...s.matchAll(/^export (?:async )?(?:const|class|function) (\w+)/gm)].map(m => m[1]); return `const { ${names.join(', ')} } = (() => {\n${safe(s.replace(/^export /gm, ''))}\nreturn { ${names.join(', ')} };\n})();`; };
const loader = `
const PARTS = ${JSON.stringify(table)};
const bytes = async id => { const el = document.getElementById('part-' + id), r = await fetch('data:application/octet-stream;base64,' + el.textContent); el.remove(); return r.blob(); };
const files = {}, texts = {};
window.onefileReady = (async () => {
  for (const n of ['v86.wasm', 'seabios.bin', 'vgabios.bin', 'fs.json', 'xterm.js']) files[n] = URL.createObjectURL(await bytes(n));
  for (const n of ['build.json', 'config.json', 'shim.js', 'page.html']) texts[n] = await (await bytes(n)).text();
  const disk = await bytes('disk'), DISK = 'https://disk.invalid/', open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {            // the emulator asks for disk pieces by address
    if (String(url).startsWith(DISK)) {
      const [at, size] = PARTS[String(url).slice(DISK.length)], u = URL.createObjectURL(disk.slice(at, at + size));
      this.addEventListener('loadend', () => URL.revokeObjectURL(u)); url = u;
    }
    return open.call(this, method, url, ...rest);
  };
  window.onefile = { url: n => files[n], disk: DISK, text: async n => texts[n], state: () => bytes('state') };
})();`;

let html = read('index.html');
const swap = (from, to) => { if (html.split(from).length !== 2) throw new Error('page changed: ' + from); html = html.replace(from, () => to); };
swap('<link rel="stylesheet" href="xterm.css">', `<style>${read('xterm.css')}</style>`);
swap('  <a id="b-file" href="brainstem.html" download>Get it as one file</a>\n', '');
swap('Fetching your Brainstem…', 'Opening your Brainstem…');
swap('<script src="libv86.js"></script>\n<script type="module" src="app.js"></script>\n', [
  text('config.json', JSON.stringify(config)), text('build.json', read('build.json')), text('shim.js', read('shim.js')), text('page.html', read('page.html')), text('fs.json', read('fs.json')), text('xterm.js', read('xterm.js')),
  data('v86.wasm', fs.readFileSync(S('v86.wasm'))), data('seabios.bin', fs.readFileSync(S('seabios.bin'))), data('vgabios.bin', fs.readFileSync(S('vgabios.bin'))),
  data('disk', Buffer.concat(blobs)), data('state', fs.readFileSync(S('state.bin.zst'))),
  `<script>${safe(read('libv86.js'))}</script>\n<script>${safe(loader)}</script>\n`,
  `<script type="module">\nawait window.onefileReady;\n${['machine.js', 'guard.js', 'lock.js', 'store.js'].map(module).join('\n')}\n{\n${safe(read('app.js').replace(/^import .*\n/gm, ''))}\n}\n</script>\n`].join(''));
fs.writeFileSync(out, html);
console.log(`${out}: ${(fs.statSync(out).size / 1e6).toFixed(1)} MB, one file${relay ? ', signs in through ' + relay : ', no relay set: sign-in needs one'}`);
