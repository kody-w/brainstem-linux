# Brainstem in a tab

**Your AI lives on.** A real Brainstem on a real Linux machine, running inside a browser tab. Nothing to install, and no Python needed on the device.

**Open it: https://kody-w.github.io/brainstem-linux/**

It is not a lookalike. The page runs Alpine Linux in an emulator, and Linux runs the [Brainstem](https://github.com/kody-w/rapp-installer) exactly as committed, not one line changed. The machine ships already started, so it resumes instead of booting.

- **Everything saves itself** in your browser: memory, agents and sign-in. "Keep a copy" puts it all in one file you can open on another device.
- **Terminal** is a root shell on the machine.
- **Agents** load as usual: drop a `.py` on the page.

## Put one in your own page

```html
<div id="b" style="height:600px"></div>
<script type="module">
  import { brainstem } from 'https://kody-w.github.io/brainstem-linux/embed.js';
  const b = await brainstem(document.getElementById('b'));
  console.log(await b.ask('What can you do?'));   // the person is asked once to allow your page
</script>
```

A plain `<iframe src="https://kody-w.github.io/brainstem-linux/">` works too.

## Limits

- A tab can only reach sites that accept requests from browsers. GitHub's API, Copilot, RAR and Hacker News do. Many others don't, and an agent that calls one gets a clear error.
- For the same reason `git clone`, `pip install` and `curl https://…` don't work in the terminal. The installer's one-liner can't run there either; the files it would install are already in place.
- It cannot reach your computer or local network, on purpose.
- Agents that need desktop programs (Blender, a browser, Office) can't run here.

## How it works

| Part | What it does |
|---|---|
| `build_disk.py` | Builds the disk from Alpine packages and a clone of the Brainstem. No Docker, no root. |
| `build_snapshot.mjs` | Starts it once, waits for the Brainstem to answer, saves the running machine. |
| `guest/` | Added around the Brainstem: start script, save/restore helper, and the hook that sends Python's https requests through the browser. |
| `site/machine.js` | The machine, its web access and its clock. |
| `site/shim.js` | Connects the Brainstem's own page, in a sealed frame, to the machine. |

```sh
git clone https://github.com/kody-w/rapp-installer.git grail
git clone --depth 1 https://github.com/copy/v86.git v86
gh release download latest -R copy/v86 -D site -p libv86.js -p libv86.mjs -p v86.wasm
cp v86/bios/seabios.bin v86/bios/vgabios.bin site/
python3 build_disk.py && node build_snapshot.mjs && node test.mjs
```

The built site is on the `gh-pages` branch. `test_page.mjs` runs the page in a real browser.

## Built on

[v86](https://github.com/copy/v86) (BSD-2-Clause), [SeaBIOS](https://www.seabios.org) (LGPL-3.0), [xterm.js](https://github.com/xtermjs/xterm.js) (MIT), and [Alpine Linux 3.25](https://alpinelinux.org) packages under their own licenses, including the Linux kernel (GPL-2.0). They are unmodified; sources and build recipes are in [aports](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.25-stable).
