"""Build the disk for the Brainstem-in-a-tab: Alpine Linux (x86) + Python + an unmodified Brainstem.

Needs only Python and the network (Alpine's own mirror and GitHub). No Docker, no root.
Writes build/rootfs.tar, then site/fs.json and site/disk/ (files named by content hash, fetched on demand).
"""
import gzip, hashlib, io, json, re, subprocess, sys, tarfile, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE, BUILD, SITE = HERE / "cache", HERE / "build", HERE / "site"
ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.25"
MINIROOT = ("alpine-minirootfs-3.25.1-x86.tar.gz", "791a9ba30055c227a16aa05a0a21fc8c5c25c148861b0ce238c6082ca892d17e")
PACKAGES = ["linux-virt", "python3", "python3-pyc", "py3-flask", "py3-flask-cors", "py3-requests", "py3-dotenv",
            "py3-pycryptodomex", "py3-yaml", "py3-beautifulsoup4", "bash", "curl", "ca-certificates-bundle"]
SKIP = {"initramfs-generator"}                     # we write our own
PYZIPPER = "https://github.com/danifus/pyzipper/archive/refs/tags/v0.3.6.tar.gz"
APP_ROOT = "home/brainstem/.brainstem/src/"
GRAIL = HERE / "grail"                             # a clone of kody-w/rapp-installer
MODULES = ["virtio_pci", "9pnet_virtio", "9p", "virtio_net", "af_packet"]


LOCK = HERE / "parts.lock.json"
pins, used, UPDATE = json.loads(LOCK.read_text()) if LOCK.exists() else {}, {}, "--update" in sys.argv


def pin(name, data):
    """Every outside part must be the exact one recorded in parts.lock.json. --update records new ones."""
    got = data if isinstance(data, str) else hashlib.sha256(data).hexdigest()
    if not UPDATE and pins.get(name) != got:
        sys.exit(f"{name} is not the part recorded in parts.lock.json")
    used[name] = got
    return data


def get(url, name=None):
    path = CACHE / (name or url.rsplit("/", 1)[1])
    if not path.exists():
        CACHE.mkdir(exist_ok=True)
        with urllib.request.urlopen(url, timeout=120) as r:
            path.write_bytes(r.read())
    return pin(path.name, path.read_bytes())


def index():
    pkgs, provides = {}, {}
    for repo in ("main", "community"):
        raw = get(f"{ALPINE}/{repo}/x86/APKINDEX.tar.gz", f"APKINDEX-{repo}.tar.gz")
        text = tarfile.open(fileobj=io.BytesIO(raw)).extractfile("APKINDEX").read().decode()
        for block in text.split("\n\n"):
            f = dict(line.split(":", 1) for line in block.splitlines() if ":" in line)
            if "P" not in f:
                continue
            f["repo"] = repo
            pkgs.setdefault(f["P"], f)
            for p in f.get("p", "").split():
                provides.setdefault(re.split(r"[<>=~]", p)[0], f["P"])
    return pkgs, provides


def resolve(names):
    pkgs, provides = index()
    todo, done = list(names), {}
    while todo:
        want = re.split(r"[<>=~]", todo.pop())[0]
        if want.startswith("!") or want in SKIP:
            continue
        name = want if want in pkgs else provides.get(want)
        if not name:
            sys.exit(f"no package provides {want}")
        if name not in done:
            done[name] = pkgs[name]
            todo += pkgs[name].get("D", "").split()
    return done


def main():
    BUILD.mkdir(exist_ok=True); SITE.mkdir(exist_ok=True)
    files = {}                                      # path -> (TarInfo, bytes)

    def add(ti, data=b""):
        ti.name = ti.name.removeprefix("./").strip("/")
        for parent in list(Path(ti.name).parents)[-2::-1]:
            if str(parent) not in files:
                d = tarfile.TarInfo(str(parent)); d.type, d.mode = tarfile.DIRTYPE, 0o755
                files[d.name] = (d, b"")
        if ti.name:
            files[ti.name] = (ti, data)

    def put(path, data, mode=0o644):
        ti = tarfile.TarInfo(path); data = data.encode() if isinstance(data, str) else data
        ti.size, ti.mode = len(data), mode
        add(ti, data)

    def merge(raw, keep=lambda n: True, rename=lambda n: n):
        with tarfile.open(fileobj=io.BytesIO(raw), ignore_zeros=True) as t:
            for ti in t:
                if not keep(ti.name) or (ti.islnk() and ti.linkname not in files):
                    continue
                data = files[ti.linkname][1] if ti.islnk() else t.extractfile(ti).read() if ti.isfile() else b""
                if ti.islnk():
                    ti.type, ti.linkname, ti.size = tarfile.REGTYPE, "", len(data)
                ti.name = rename(ti.name); ti.uid = ti.gid = 0; ti.uname = ti.gname = "root"
                add(ti, data)

    root = get(f"{ALPINE}/releases/x86/{MINIROOT[0]}")
    if hashlib.sha256(root).hexdigest() != MINIROOT[1]:
        sys.exit("Alpine base image does not match its published fingerprint")
    merge(root)
    chosen = resolve(PACKAGES)
    for name, p in sorted(chosen.items()):
        merge(get(f"{ALPINE}/{p['repo']}/x86/{name}-{p['V']}.apk"), keep=lambda n: not n.startswith("."))
    print(len(chosen), "packages:", " ".join(sorted(chosen)))

    site = next(n for n in files if re.fullmatch(r"usr/lib/python3\.\d+/site-packages", n))
    merge(get(PYZIPPER, "pyzipper-0.3.6.tar.gz"), keep=lambda n: re.match(r"[^/]+/pyzipper(/|$)", n),
          rename=lambda n: site + "/" + n.split("/", 1)[1])

    # The Brainstem itself, exactly as committed, where its own installer puts it.
    raw = subprocess.run(["git", "-C", GRAIL, "archive", "--format=tar", "HEAD"], check=True, capture_output=True).stdout
    merge(raw, rename=lambda n: APP_ROOT + n)
    commit = subprocess.run(["git", "-C", GRAIL, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    put("home/brainstem/.brainstem/COMMIT", commit + "\n")
    # The Brainstem runs as user 1000. Its own code belongs to root; memory, agents and settings belong to the user.
    for line, name in (("brainstem:x:1000:1000::/home/brainstem:/bin/sh\n", "etc/passwd"), ("brainstem:x:1000:\n", "etc/group")):
        ti, data = files[name]; data += line.encode(); ti.size = len(data); files[name] = (ti, data)
    app = APP_ROOT + "rapp_brainstem"
    for name in ("home/brainstem", app + "/soul.md", *(f"{app}/agents/{a}_agent.py" for a in ("context_memory", "manage_memory", "hacker_news"))):
        files[name][0].uid = files[name][0].gid = 1000
    files["home/brainstem"][0].mode = 0o700              # added agents run as other users and cannot look in here
    for name in (app, app + "/agents"):
        files[name][0].gid, files[name][0].mode = 1000, 0o1775      # sticky: the Brainstem may add files, only the owner may replace one
    (SITE / "page.html").write_bytes(files[app + "/index.html"][1])

    put(f"{site}/sitecustomize.py", (HERE / "guest/sitecustomize.py").read_bytes())
    put("usr/lib/run_brainstem.py", (HERE / "guest/run_brainstem.py").read_bytes())
    put("usr/lib/agent_box.py", (HERE / "guest/agent_box.py").read_bytes())
    put("usr/lib/tab_helper.py", (HERE / "guest/tab_helper.py").read_bytes())
    put("sbin/start-tab", (HERE / "guest/start-tab").read_bytes(), 0o755)
    put("etc/hostname", "brainstem\n"); put("etc/resolv.conf", "nameserver 192.168.86.1\n")

    pin("Brainstem commit", commit)
    if subprocess.run(["git", "-C", GRAIL, "status", "--porcelain"], capture_output=True, text=True).stdout:
        sys.exit("the Brainstem clone has local edits; it must be exactly as committed")
    for n in ("libv86.js", "libv86.mjs", "v86.wasm", "seabios.bin", "vgabios.bin", "xterm.js", "xterm.css"):
        pin("site/" + n, (SITE / n).read_bytes())

    # Kernel + a tiny initramfs that mounts the 9p disk.
    kver = next(m[1] for n in files if (m := re.match(r"(?:usr/)?lib/modules/([^/]+)/modules\.dep$", n)))
    base = next(n for n in files if n.endswith(f"lib/modules/{kver}/modules.dep")).rsplit("/", 1)[0]
    deps = dict(l.split(":", 1) for l in files[f"{base}/modules.dep"][1].decode().splitlines())
    byname = {re.sub(r"\.ko.*", "", d.rsplit("/", 1)[1]).replace("-", "_"): d for d in deps}
    order = []
    def need(path):
        for d in reversed(deps[path].split()):
            need(d)
        if path not in order:
            order.append(path)
    builtin = files.get(f"{base}/modules.builtin", (0, b""))[1].decode().replace("-", "_")
    for m in MODULES:
        if m in byname: need(byname[m])
        elif f"/{m}.ko" not in builtin: sys.exit(f"kernel has no {m}")
    cpio = io.BytesIO(); ino = [0]
    def entry(name, data=b"", mode=0o100644):
        ino[0] += 1; n = name.encode() + b"\0"
        cpio.write(("070701" + "".join(f"{v:08x}" for v in (ino[0], mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(n), 0))).encode() + n)
        cpio.write(b"\0" * (-cpio.tell() % 4)); cpio.write(data); cpio.write(b"\0" * (-cpio.tell() % 4))
    for d in ("bin", "lib", "mods", "proc", "sys", "dev", "root"): entry(d, mode=0o40755)
    real = lambda n: files[n][1] or files[str((Path("/") / n).parent / files[n][0].linkname).strip("/")][1]
    musl = next(n for n in files if re.fullmatch(r"(usr/)?lib/ld-musl-i386\.so\.1", n))
    entry("bin/busybox", files.get("bin/busybox", files.get("usr/bin/busybox"))[1], 0o100755)
    entry("lib/ld-musl-i386.so.1", real(musl), 0o100755)
    for i, m in enumerate(order):
        data = files[f"{base}/{m}"][1]
        entry(f"mods/{i:02d}.ko", gzip.decompress(data) if m.endswith(".gz") else data)
    entry("init", "#!/bin/busybox sh\nb=/bin/busybox\n$b mount -t proc proc /proc; $b mount -t devtmpfs dev /dev\n"
          "for m in /mods/*.ko; do $b insmod $m || echo \"module $m failed\"; done\n"
          "$b mount -t 9p -o trans=virtio,version=9p2000.L,cache=loose,msize=262144 host9p /root || exec $b sh\n"
          "$b mount --move /dev /root/dev; $b umount /proc\nexec $b switch_root /root /sbin/start-tab\n".encode(), 0o100755)
    entry("TRAILER!!!")
    kernel = next(n for n in files if re.fullmatch(r"boot/vmlinuz.*", n))
    (BUILD / "vmlinuz").write_bytes(files[kernel][1]); (BUILD / "initramfs").write_bytes(gzip.compress(cpio.getvalue(), 9))
    drop = re.compile(r"boot/|(usr/)?lib/modules/|usr/share/(man|doc)/|usr/lib/python3[^/]+/(test|idlelib|tkinter|turtledemo|ensurepip)/")
    with tarfile.open(BUILD / "rootfs.tar", "w") as out:
        for n in sorted(files):
            ti, data = files[n]
            if not drop.match(n):
                out.addfile(ti, io.BytesIO(data) if ti.isfile() else None)
    print("kernel", kver, "| modules", [m.rsplit("/", 1)[1] for m in order], "| Brainstem", commit[:8])
    tools = HERE / "v86/tools"
    subprocess.run(["rm", "-rf", SITE / "disk"]); (SITE / "disk").mkdir()
    subprocess.run([sys.executable, tools / "fs2json.py", "--out", SITE / "fs.json", BUILD / "rootfs.tar"], check=True, stderr=subprocess.DEVNULL)
    fs = json.loads((SITE / "fs.json").read_text())
    def lengths(nodes):                             # recent kernels read a symlink by its size; the tool writes 0
        for n in nodes:
            if isinstance(n[-1], list): lengths(n[-1])
            elif n[3] & 0xF000 == 0xA000: n[1] = len(n[6].encode())
            elif n[3] & 0xF000 == 0x8000 and n[1]: n[6] += '.zst'
    lengths(fs["fsroot"]); (SITE / "fs.json").write_text(json.dumps(fs, separators=(",", ":")))
    subprocess.run([sys.executable, tools / "copy-to-sha256.py", BUILD / "rootfs.tar", SITE / "disk"], check=True, stderr=subprocess.DEVNULL)
    subprocess.run(["node", "-e", """const fs=require('fs'),z=require('zlib'),d=process.argv[1]+'/';
for(const f of fs.readdirSync(d)){const b=fs.readFileSync(d+f);if(!b.length)continue;fs.writeFileSync(d+f+'.zst',z.zstdCompressSync(b,{params:{[z.constants.ZSTD_c_compressionLevel]:19},pledgedSrcSize:b.length}));fs.unlinkSync(d+f);}""", SITE / "disk"], check=True)

    if UPDATE:
        LOCK.write_text(json.dumps(dict(sorted(used.items())), indent=1) + "\n")


if __name__ == "__main__":
    main()
