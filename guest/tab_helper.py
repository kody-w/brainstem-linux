"""The tab's side door into the machine. Runs next to the Brainstem and never touches its code.

:7071 on the network card  ->  the Brainstem on loopback, so to the Brainstem the tab is a local browser
:7000 on the network card  ->  wake (clock + fresh randomness), save and restore of the Brainstem's own files
Both answer the browser tab only: a program inside the machine that tries them is refused.
"""
import fcntl, hashlib, http.client, io, json, os, posixpath, socket, struct, tarfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CARD, TAB = "192.168.86.100", "192.168.86.1"
HOME, BOXES, OLD_HOME = "/home/brainstem", "/home/agents", "root/"
APP = HOME + "/.brainstem/src/rapp_brainstem"
USER = 1000
SKIP = {"__pycache__", ".cache", ".ash_history", ".bash_history", ".copilot_session", ".copilot_pending"}
baseline, core = {}, set()                      # core: the Brainstem's own files, never saved over or restored over


def pump(src, dst):
    try:
        while data := src.recv(65536):
            dst.sendall(data)
    except OSError:
        pass
    try:
        dst.shutdown(socket.SHUT_WR)
    except OSError:
        pass


def join(client):
    with client:
        try:
            server = socket.create_connection(("127.0.0.1", 7071), 10)
        except OSError:
            return
        with server:
            server.settimeout(None)
            threading.Thread(target=pump, args=(client, server), daemon=True).start()
            pump(server, client)


def relay():
    door = socket.create_server((CARD, 7071), backlog=32)
    while True:
        client, address = door.accept()
        if address[0] != TAB:
            client.close(); continue
        threading.Thread(target=join, args=(client,), daemon=True).start()


def scan():
    seen = {}
    for folder, dirs, files in (step for top in (HOME, BOXES) for step in os.walk(top)):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for name in files:
            path = os.path.join(folder, name)
            if name in SKIP or path in core or os.path.islink(path):
                continue
            try:
                st = os.stat(path)
                seen[path] = (st.st_size, st.st_mtime_ns)
            except OSError:
                pass
    return seen


def changes():
    now = scan()
    changed = sorted(p for p, v in now.items() if baseline.get(p) != v)
    gone = sorted(p for p in baseline if p not in now)
    mark = hashlib.sha256(json.dumps([[(p, now[p]) for p in changed], gone]).encode()).hexdigest()[:16]
    return changed, gone, mark


def place(name):
    """Where a saved file goes, or None when it may not go there."""
    if name.startswith(OLD_HOME):
        name = HOME[1:] + "/" + name[len(OLD_HOME):]
    path = posixpath.normpath("/" + name)
    return path if path.startswith((HOME + "/", BOXES + "/")) and path not in core and not SKIP & set(path.split("/")) else None


def restore(raw, standin):
    put, real = 0, None
    with tarfile.open(fileobj=io.BytesIO(raw)) as t:
        gone = json.loads(t.extractfile("gone.json").read())
        for m in t:
            path = place(m.name)
            if not m.isfile() or not path:
                continue
            data = t.extractfile(m).read()
            if path == APP + "/.copilot_token":            # an older save may hold the real sign-in: hand it to the tab
                try: saved = json.loads(data)
                except ValueError: continue
                if "_tab_" in str(saved.get("access_token")) and saved["access_token"] not in standin["known"]:
                    continue                                   # its sign-in is gone, so start signed out
                if "_tab_" not in str(saved.get("access_token")):
                    real = {k: saved.get(k) for k in ("access_token", "refresh_token")}
                    saved.update(access_token=standin["access"], refresh_token=standin["refresh"] if saved.get("refresh_token") else None)
                    data = json.dumps(saved).encode()
            folder = os.path.dirname(path); made = []
            while not os.path.isdir(folder):
                made.append(folder); folder = os.path.dirname(folder)
            for d in reversed(made):
                os.mkdir(d, 0o700); os.chown(d, USER, USER)
            with open(path, "wb") as f:
                f.write(data)
            os.chown(path, USER, USER); os.chmod(path, 0o600 | (m.mode & 0o100))
            os.utime(path, ns=(int(float(m.pax_headers.get("mtime", m.mtime)) * 1e9),) * 2); put += 1
        for p in gone:
            path = place(str(p).lstrip("/"))
            if path and os.path.isfile(path):
                os.remove(path)
    return put, real


class Door(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def reply(self, code, body=b"", **headers):
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k.replace("_", "-"), v)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def parse_request(self):
        if not super().parse_request():
            return False
        if self.client_address[0] != TAB:
            self.reply(403, b"only the browser tab may use this"); return False
        return True

    def do_POST(self):
        if self.path == "/baseline":
            core.clear()
            for folder, _, files in os.walk(HOME):
                core.update(os.path.join(folder, n) for n in files if os.lstat(os.path.join(folder, n)).st_uid == 0)
            baseline.clear(); baseline.update(scan()); return self.reply(200, str(len(baseline)).encode())
        if self.path == "/wake":
            m = json.loads(self.body())
            time.clock_settime(time.CLOCK_REALTIME, m["time"])
            if m.get("sealed"):
                open("/run/sealed", "w").close()
            seed = bytes.fromhex(m["seed"])
            with open("/dev/urandom", "wb") as f:
                fcntl.ioctl(f, 0x40085203, struct.pack("ii", len(seed) * 8, len(seed)) + seed)   # RNDADDENTROPY
                fcntl.ioctl(f, 0x5207)                                                             # RNDRESEEDCRNG
            return self.reply(200)
        if self.path == "/trust":                      # the agents you chose to trust, by the hash of their contents
            with open("/run/trusted.new", "w") as f:
                json.dump([str(s) for s in json.loads(self.body())], f)
            os.chmod("/run/trusted.new", 0o644); os.replace("/run/trusted.new", "/run/trusted"); return self.reply(200)
        if self.path == "/restore":
            put, real = restore(self.body(), json.loads(self.headers["X-Standin"]))
            model = None
            try: model = json.load(open(APP + "/.brainstem_model")).get("model")
            except (OSError, ValueError): pass
            return self.reply(200, json.dumps({"files": put, "model": model, "mark": changes()[2], "real": real}).encode())
        if self.path == "/github" and os.path.exists("/run/sealed"):          # only in the separate sign-in machine
            m = json.loads(self.body())
            c = http.client.HTTPSConnection("github.com", timeout=20)
            c.request("POST", m["path"], m["form"], {"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"})
            r = c.getresponse()
            return self.reply(r.status, r.read(), Content_Type="application/json")
        self.reply(404)

    def do_GET(self):
        if self.path.startswith("/save"):
            changed, gone, mark = changes()
            if self.path.endswith("=" + mark) or not (changed or gone):
                return self.reply(204, X_Mark=mark)
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=1) as t:
                info = tarfile.TarInfo("gone.json"); data = json.dumps(gone).encode(); info.size = len(data)
                t.addfile(info, io.BytesIO(data))
                for p in changed:
                    try:
                        if os.path.realpath(p) == p: t.add(p, recursive=False)
                    except OSError: pass
            return self.reply(200, buf.getvalue(), X_Mark=mark)
        self.reply(200, b"ok") if self.path == "/" else self.reply(404)


if __name__ == "__main__":
    os.umask(0o077)
    threading.Thread(target=relay, daemon=True).start()
    ThreadingHTTPServer((CARD, 7000), Door).serve_forever()
