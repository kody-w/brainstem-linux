# Brainstem in a tab

**Your AI lives on.** A real Brainstem on a real Linux machine, running inside a browser tab. Nothing to install, and no Python needed on the device.

**Open it: https://kody-w.github.io/brainstem-linux/**  
For work: [the work link](https://kody-w.github.io/brainstem-linux/?company) asks for a passphrase first, and [a page for your IT team](https://kody-w.github.io/brainstem-linux/it.html) says what leaves the browser and checks your network.

It is not a lookalike. The page runs Alpine Linux in an emulator, and Linux runs the [Brainstem](https://github.com/kody-w/rapp-installer) exactly as committed, not one line changed. The machine ships already started, so it resumes instead of booting.

- **Memories and agents save themselves** in your browser. **Backups** keeps earlier versions you can go back to, and in Chrome and Edge copies itself to a folder you pick. "Save a copy" puts it all in one file you can open on another device.
- **Add a lock** and everything is saved encrypted with your passphrase, your sign-in included, so you stay signed in. You get a recovery key in case you forget the passphrase; without either, nobody can open it. Without a lock, closing the tab signs you out.
- **Terminal** is a root shell on the machine. The Brainstem and its agents run without admin rights.
- **Agents** load as usual: drop a `.py` on the page. Each one you add runs in a box of its own.
- **Activity** lists everything that left the tab, or was stopped.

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

## As one file

`node build_onefile.mjs brainstem.html --relay wss://your-relay` packs everything, Linux included, into a single `.html` of about 62 MB. Double-click it: no server, no install, no other files, and nothing is fetched to start. Thinking still needs the network, because the model runs at GitHub.

The backup folder has not been tried in this version yet; saving a copy by hand has.

Browsers may let other local `.html` files read what this one saves, so keep to files you trust in the same browser. Mail filters often block large `.html` attachments; share it from a file site instead.

## What protects you

None of this edits the Brainstem. It is all placed around it.

- **Your real GitHub and Copilot tokens never enter Linux.** The page holds them; programs inside get stand-ins that only work for signing in and for Copilot, and are worthless anywhere else.
- **New sites need your yes.** When an agent wants to contact a site for the first time, you see its name and choose. Your computer and local network are always out of reach.
- **An added agent runs in a box.** Its own user, its own folder, a process that ends with the call. It can't read memories, the sign-in or other agents, can't use the Brainstem's address and can't change its files. You can trust one, by the exact contents of its file. Nothing is installed automatically.
- **One way out.** The machine and the chat page both send through the tab, and Activity shows each request.
- **"Get help" shows every word first.** Nothing leaves until you press the button.
- **Every part is pinned.** `parts.lock.json` lists the hash of each part the disk is built from, and the page refuses a machine that doesn't match its own.

What it does not do: a boxed agent can still send what you tell it, or its own files, to a site you allowed, and a site allowed for one agent is allowed for all. An agent you trust can read and change memories and use Copilot while you are signed in. Pages on the same web address share browser storage, so use a lock, or host it on an address of its own. Nobody outside the project has reviewed it yet.

## Settings for a company

Host the `gh-pages` files on your own address and edit `config.json`, or pack your settings into one file with `node build_onefile.mjs brainstem.html --config yours.json`.

| Setting | What it does |
|---|---|
| `"relay"` | The `wss://` address of your own sign-in relay (see below). |
| `"sites"` | Sites agents may contact without asking, such as `["api.contoso.com"]`. |
| `"askAboutOtherSites": false` | Don't ask people. Anything not in `sites` is blocked, apart from GitHub sign-in and Copilot. Add `raw.githubusercontent.com` to keep the agent catalog working. |
| `"lockAfterMinutes": 30` | Lock after that long without use. Needs a passphrase. |
| `"allowTrust": false` | Added agents always stay in their box. |
| `"privateHelp": true` | "Get help" is copied, never offered to a public page. |
| `"requirePassphrase": true` | Everyone must set a lock before they can use it. |

These settings guide the page; someone who can edit their own copy can change them. Block sites on your network too if you need that enforced.

## Signing in without trusting anyone in the middle

GitHub's sign-in pages refuse calls from a browser tab, so something has to carry the connection. `relay/` does that blind: a second, throwaway Linux machine in the tab, with no agents or memories in it, makes the encrypted connection itself, all the way to GitHub, and checks GitHub's certificate. The relay passes ciphertext to `github.com` and nowhere else. It cannot read a token or pose as GitHub, whoever runs it.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kody-w/brainstem-linux/tree/main/relay)

Or run it on your own server: `workerd serve relay/local.capnp`. Put its `wss://` address in `site/config.json`. With no address set, the page uses an older helper that does see the token on its way back.

`test_relay.mjs` checks this against the real GitHub: a code arrives, nothing readable crosses the relay, and a relay posing as GitHub is refused.

## Limits

- A tab can only reach sites that accept requests from browsers. GitHub's API, Copilot, RAR and Hacker News do. Many others don't, and an agent that calls one gets a clear error.
- For the same reason `pip install` and `curl https://…` don't work in the terminal, and there is no `git`. The installer's one-liner can't run there either; the files it would install are already in place.
- It cannot reach your computer or local network, on purpose.
- Agents that need desktop programs (Blender, a browser, Office) can't run here.

## How it works

| Part | What it does |
|---|---|
| `build_disk.py` | Builds the disk from Alpine packages and a clone of the Brainstem. No Docker, no root. |
| `build_snapshot.mjs` | Starts it once, waits for the Brainstem to answer, saves the running machine. |
| `build_warm.mjs` | Puts the few hundred small files a first command needs into one download. |
| `guest/` | Added around the Brainstem: start script, the launcher that drops admin rights, the box each added agent runs in, save/restore helper, and the hook that sends Python's https requests through the browser. |
| `site/machine.js` | The machine, its web access and its clock. |
| `site/guard.js` | Holds the real tokens and decides what may leave. |
| `site/lock.js`, `site/store.js` | The passphrase lock and recovery key; versions and the backup folder. |
| `site/shim.js` | Connects the Brainstem's own page, in a sealed frame, to the machine. |

```sh
git clone https://github.com/kody-w/rapp-installer.git grail
git clone --depth 1 https://github.com/copy/v86.git v86
gh release download latest -R copy/v86 -D site -p libv86.js -p libv86.mjs -p v86.wasm
cp v86/bios/seabios.bin v86/bios/vgabios.bin site/
python3 build_disk.py && node build_snapshot.mjs && node build_warm.mjs && node test.mjs
./publish.sh          # packs the one-file version when a relay is set, and updates the live site
```

`build_disk.py --update` records new part hashes when you mean to upgrade. The built site is on the `gh-pages` branch. `./ptest.sh` runs the page in a real browser, and `test_catalogue.mjs` loads forty agents from RAR.

## The deck

[The deck](https://kody-w.github.io/brainstem-linux/deck/) is how this gets better. Forty cards in three stages: early ones see what is true, middle ones change it, late ones prove it. Most run something real. After each game the deck changes by what happened, and a deck that isn't fair is never kept. `python3 deck/play.py` shows how. It is built on [Ghost Deck](https://github.com/kody-w/RAR/tree/main/stacks/ghost-deck) from RAR.

## Built on

[v86](https://github.com/copy/v86) (BSD-2-Clause), [SeaBIOS](https://www.seabios.org) (LGPL-3.0), [xterm.js](https://github.com/xtermjs/xterm.js) (MIT), and [Alpine Linux 3.25](https://alpinelinux.org) packages under their own licenses, including the Linux kernel (GPL-2.0). They are unmodified; sources and build recipes are in [aports](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.25-stable).
