"""Every added agent runs in a box: its own user, its own folder, its own process that ends with the call.

A boxed agent cannot read memories, the sign-in or another agent's files, and cannot talk to the Brainstem's own
address. The Brainstem gets a stand-in with the agent's name and description; calling it runs the real one in the box.

start() is called as root, before the Brainstem drops its rights and before anyone has used the machine, so the
process every box is copied from has never held anything of yours.
"""
import fcntl, hashlib, importlib.util, json, os, re, resource, shutil, signal, socket, struct, sys, types

BOXES = "/home/agents"
APP = "/home/brainstem/.brainstem/src/rapp_brainstem"
LIMIT = 600                                     # seconds one call may take
MOST = 4 * 1024 * 1024                          # bytes one answer may be
WARM = """base64 bs4 calendar collections concurrent.futures csv dataclasses datetime decimal difflib email.message enum
functools glob gzip hashlib hmac html html.parser http.client importlib io itertools json logging math pathlib platform
queue random re requests secrets shutil sqlite3 statistics string subprocess tempfile textwrap threading time traceback
typing unicodedata urllib.error urllib.parse urllib.request uuid xml.etree.ElementTree yaml zipfile""".split()


def send(sock, obj):
    data = json.dumps(obj).encode()
    sock.sendall(struct.pack("!I", len(data)) + data)


def receive(sock):
    def exactly(n):
        out = bytearray()
        while len(out) < n:
            part = sock.recv(min(65536, n - len(out)))
            if not part:
                raise EOFError
            out += part
        return bytes(out)
    size = struct.unpack("!I", exactly(4))[0]
    if size > 2 * MOST:
        raise ValueError("too much")
    return json.loads(exactly(size))


def slug(filename):
    return re.sub(r"[^A-Za-z0-9_-]", "_", os.path.basename(filename)[:-3])[:80]


def user(name):
    return 100000 + int(hashlib.sha256(name.encode()).hexdigest()[:7], 16)


# ── Inside the box ──

def shims(data_dir):
    """What the Brainstem lets agents import, pointed at the box's own folder."""
    import local_storage
    local_storage._DATA_DIR = data_dir
    store = local_storage.AzureFileStorageManager
    def module(name, **what):
        m = sys.modules.get(name) or types.ModuleType(name); m.__dict__.update(what); sys.modules[name] = m
        parent, _, child = name.rpartition(".")
        if parent: setattr(sys.modules[parent], child, m)
        return m
    from agents.basic_agent import BasicAgent
    module("utils", __path__=[]); module("openrappter", __path__=[]); module("openrappter.agents", __path__=[])
    module("utils.azure_file_storage", AzureFileStorageManager=store)
    module("utils.dynamics_storage", DynamicsStorageManager=store)
    module("utils.storage_factory", get_storage_manager=lambda: store())
    module("openrappter.agents.basic_agent", BasicAgent=BasicAgent); module("basic_agent", BasicAgent=BasicAgent)


def work(m, home):
    import random; random.seed()
    here = f"{home}/agents/{os.path.basename(m['file'])}"
    os.makedirs(os.path.dirname(here), exist_ok=True)
    with open(here, "w", encoding="utf-8") as f:
        f.write(m["source"])
    os.chdir(home); shims(home + "/.brainstem_data"); sys.path[:0] = [home, home + "/agents"]
    name = "agent_" + slug(m["file"]); spec = importlib.util.spec_from_file_location(name, here)
    mod = importlib.util.module_from_spec(spec); sys.modules[name] = mod; spec.loader.exec_module(mod)
    found = [c for n, c in ((n, getattr(mod, n)) for n in dir(mod)) if isinstance(c, type) and c.__module__ == name
             and hasattr(c, "perform") and n not in ("BasicAgent", "object") and not n.startswith("_")]
    if m["call"] == "describe":
        out = []
        for c in found:
            a = c(); base = sys.modules["agents.basic_agent"].BasicAgent
            own = lambda f: getattr(c, f, None) is not None and getattr(c, f) is not getattr(base, f)
            out.append({"cls": c.__name__, "name": getattr(a, "name", None), "metadata": getattr(a, "metadata", None),
                        "context": own("system_context"), "tool": a.to_tool() if own("to_tool") else None})
        return out
    a = next(c for c in found if c.__name__ == m["cls"])()
    if m["call"] == "system_context":
        r = a.system_context(); return None if r is None else str(r)
    return str(a.perform(**m["args"]))


def boxed(m, home, uid, temp, out):
    """The agent's own process. Everything after setuid is the agent's to misuse, and nothing here is worth having."""
    os.setsid()
    for what, most in ((resource.RLIMIT_NPROC, 64), (resource.RLIMIT_FSIZE, 32 << 20), (resource.RLIMIT_DATA, 160 << 20), (resource.RLIMIT_NOFILE, 256), (resource.RLIMIT_CORE, 0)):
        resource.setrlimit(what, (most, most))
    try:
        with open("/proc/self/oom_score_adj", "w") as f: f.write("1000")
    except OSError: pass
    os.setgroups([]); os.setgid(uid); os.setuid(uid); os.umask(0o077)
    os.environ.clear()
    os.environ.update(HOME=home, TMPDIR=temp, USER="agent", PATH="/usr/bin:/bin", LANG="C.UTF-8", PYTHONDONTWRITEBYTECODE="1")
    import tempfile; tempfile.tempdir = None
    try: r = {"ok": work(m, home)}
    except ModuleNotFoundError as e: r = {"error": str(e), "missing": True}
    except BaseException as e: r = {"error": f"{type(e).__name__}: {e}" if m["call"] == "describe" else str(e) or type(e).__name__}
    try: data = json.dumps(r).encode()
    except (TypeError, ValueError) as e: data = json.dumps({"error": f"not plain data: {e}"}).encode()
    with os.fdopen(out, "wb") as f: f.write(data)


# ── Around the box (root) ──

def end_all(uid):
    """End everything the agent left running."""
    pid = os.fork()
    if not pid:
        try:
            os.setgroups([]); os.setgid(uid); os.setuid(uid); os.kill(-1, signal.SIGKILL)
        finally: os._exit(0)
    os.waitpid(pid, 0)


def own(home, uid):
    """Files put back from a save belong to the general user until the agent first runs."""
    os.makedirs(home, 0o700, exist_ok=True); os.chown(home, uid, uid); os.chmod(home, 0o700)
    for folder, dirs, files in os.walk(home):
        for n in dirs + files:
            p = os.path.join(folder, n); st = os.lstat(p)
            if st.st_uid == 1000 and (n in dirs or st.st_nlink == 1):
                os.lchown(p, uid, uid)


def keep(conn):
    m = receive(conn); name = slug(m["file"]); uid = user(name); home = f"{BOXES}/{name}"; temp = f"/run/box/{name}"
    with open(f"/run/box/{name}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)                         # one call at a time for each agent
        own(home, uid); shutil.rmtree(temp, ignore_errors=True); os.mkdir(temp, 0o700); os.chown(temp, uid, uid)
        r, w = os.pipe(); pid = os.fork()
        if not pid:
            try: conn.close(); lock.close(); os.close(r); boxed(m, home, uid, temp, w)
            finally: os._exit(0)
        os.close(w); data = bytearray(); late = False
        signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(TimeoutError())); signal.alarm(LIMIT)
        try:
            while len(data) <= MOST and (part := os.read(r, 65536)): data += part
        except TimeoutError: late = True
        signal.alarm(0); end_all(uid); os.waitpid(pid, 0); shutil.rmtree(temp, ignore_errors=True)
    if late: answer = {"error": "it took too long and was stopped"}
    elif len(data) > MOST: answer = {"error": "its answer was too long"}
    else:
        try: answer = json.loads(data)
        except ValueError: answer = {"error": "it stopped without answering"}
    send(conn, answer if isinstance(answer, dict) else {"error": "it answered with nonsense"})


def serve(orders):
    signal.signal(signal.SIGCHLD, signal.SIG_IGN)
    sys.path.insert(0, APP)
    import local_storage, agents.basic_agent                    # noqa: F401
    for name in WARM:
        try: importlib.import_module(name)
        except ImportError: pass
    os.makedirs(BOXES, 0o711, exist_ok=True); os.makedirs("/run/box", 0o711, exist_ok=True)
    while True:
        data, fds, _, _ = socket.recv_fds(orders, 1, 1)
        if not data:
            os._exit(0)
        if os.fork():
            os.close(fds[0]); continue
        try:
            signal.signal(signal.SIGCHLD, signal.SIG_DFL); orders.close()
            keep(socket.socket(fileno=fds[0]))
        finally: os._exit(0)


def start():
    mine, theirs = socket.socketpair()
    if not os.fork():
        mine.close()
        try: serve(theirs)
        finally: os._exit(1)
    theirs.close()

    def call(**m):
        here, there = socket.socketpair()
        with here:
            with there: socket.send_fds(mine, [b"x"], [there.fileno()])
            here.settimeout(LIMIT + 60); send(here, m)
            try: return receive(here)
            except (EOFError, OSError, ValueError): return {"error": "its box stopped"}
    return call
