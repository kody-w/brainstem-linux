"""The tab's side door into the machine. Runs next to the Brainstem and never touches its code.

:7071 on the network card  ->  the Brainstem on loopback, so to the Brainstem the tab is a local browser
:7000 on the network card  ->  wake (clock + fresh randomness), save and restore of everything under /root
Only the browser tab is on the other end of the network card.
"""
import fcntl, hashlib, io, json, os, socket, struct, tarfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CARD = "192.168.86.100"
HOME = "/root"
MODEL_FILE = "/root/.brainstem/src/rapp_brainstem/.brainstem_model"
SKIP = {"__pycache__", ".cache", ".ash_history"}
baseline = {}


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
            t = threading.Thread(target=pump, args=(client, server), daemon=True); t.start()
            pump(server, client)


def relay():
    door = socket.create_server((CARD, 7071), backlog=32)
    while True:
        threading.Thread(target=join, args=(door.accept()[0],), daemon=True).start()


def scan():
    seen = {}
    for folder, dirs, files in os.walk(HOME):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for name in files:
            path = os.path.join(folder, name)
            if name in SKIP or os.path.islink(path):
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


class Door(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def reply(self, code, body=b"", **headers):
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k.replace("_", "-"), v)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def do_POST(self):
        if self.path == "/baseline":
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
        if self.path == "/restore":
            with tarfile.open(fileobj=io.BytesIO(self.body())) as t:
                gone = json.loads(t.extractfile("gone.json").read())
                files = [m for m in t.getmembers() if m.isfile() and m.name.startswith("root/")]
                t.extractall("/", members=files, filter="tar")
            for m in files:
                os.utime("/" + m.name, ns=(int(float(m.pax_headers.get("mtime", m.mtime)) * 1e9),) * 2)
            for p in gone:
                if p.startswith(HOME + "/") and os.path.isfile(p):
                    os.remove(p)
            model = None
            try: model = json.load(open(MODEL_FILE)).get("model")
            except (OSError, ValueError): pass
            return self.reply(200, json.dumps({"files": len(files), "model": model, "mark": changes()[2]}).encode())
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
                    try: t.add(p, recursive=False)
                    except OSError: pass
            return self.reply(200, buf.getvalue(), X_Mark=mark)
        self.reply(200, b"ok") if self.path == "/" else self.reply(404)


if __name__ == "__main__":
    threading.Thread(target=relay, daemon=True).start()
    ThreadingHTTPServer((CARD, 7000), Door).serve_forever()
