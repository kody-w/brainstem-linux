#!/usr/bin/env python3
"""The Brainstem in a Tab deck: rounds of making it better, and a deck that changes after each one.

  play.py                    the forty cards by stage, what is open, and this game so far
  play.py CARD [words]       play a card. Most run something real, and what came out is kept
  play.py note CARD held|caught "what came out"     a card that was played by hand
  play.py slip ID "Name" "what goes wrong" "what really happened" [effect]     a new mistake. Ghost gets it as a card
  play.py end "what this game was about"            close the game and change the deck by what happened in it
  play.py wrong CARD         the last play of this card blamed the project for a fault in the check: don't count it
  play.py undo               take back the last change of the deck
  play.py check              is the deck still fair?     play.py page: write what the web page shows     play.py match: one match to watch
  play.py press              the whole deck, its rules and its history as one RAR card. Needs a copy of kody-w/RAR (RAR=folder)

A game is one round of real work: look (early), change (middle), prove (late). `end` moves at most two copies: a card that caught
something gets one more, taken from a card of the same stage that did nothing. New mistakes join Ghost. Closed work leaves the
table and the next worst thing joins. The last copy of a project card always stays: it may be waiting for a person. Then the numbers are fitted again, and a deck that isn't fair is never kept."""
import concurrent.futures as cf, copy, datetime as dt, json, os, re, shutil, subprocess, sys, tempfile, time
from pathlib import Path
sys.dont_write_bytecode = True
H = Path(__file__).resolve().parent; ROOT = H.parent; KIT = H / "kit"; LIVE = "https://kody-w.github.io/brainstem-linux/"
STAGES = [("early", "See what is true"), ("mid", "Change it safely"), ("late", "Prove it and let it out")]
NAMES = {"early": "Early", "mid": "Middle", "late": "Late"}
read = lambda n: json.loads((H / n).read_text(encoding="utf-8")) if (H / n).exists() else None
def put(n, x): t = H / f"{n}.{os.getpid()}.part"; t.parent.mkdir(exist_ok=True); t.write_text(json.dumps(x, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"); os.replace(t, H / n)
stage = lambda c: "early" if c["cost"] < 4 else "mid" if c["cost"] < 7 else "late"
today = lambda: dt.date.today().isoformat()
def sh(*a, t=900, **env):
    try: r = subprocess.run([str(x) for x in a], cwd=ROOT, env={**os.environ, **env}, capture_output=True, text=True, timeout=t)
    except subprocess.TimeoutExpired: return 1, f"no answer in {t} seconds"
    return r.returncode, (r.stdout + r.stderr).strip()
git = lambda *a: sh("git", *a)[1]
opened = lambda d: [c for c in d["improve"] if not c.get("done") and not c.get("cleared")]
BROKE = "The check itself broke, or checked nothing."
def tests(out):
    if not re.search(r"^(ok|FAIL) ", out, re.M): return f"{BROKE}\n{out[-700:]}"
    return "\n".join(l for l in out.splitlines() if re.match(r"FAIL|Assert|page errors: (?!none)|no check", l)) or f"{len(re.findall(r'^ok ', out, re.M))} of {len(re.findall(r'^(?:ok|FAIL) ', out, re.M))} held"

# ── What each card really does. Each gives back (0 when all is well, what came out) ──
def next_(*_): return sh(sys.executable, KIT / "ghostdeck.py", "next", H)
def since(*_):
    pub = git("ls-remote", "origin", "gh-pages")[:40]; said = sh("gh", "api", f"repos/kody-w/brainstem-linux/commits/{pub}", "--jq", ".commit.message")[1]; at = (re.search(r"Site for (\w+)", said) or [0, "HEAD"])[1]
    return 0, f"The public page was built from {at}.\n" + (git("log", "--oneline", at + "..HEAD") or "Nothing new is saved since then.") + "\n" + (git("status", "--short") or "Nothing is waiting to be saved.")
def goal(*_): return 0, "\n".join(f"“{x}”" for x in read("deck.json")["asked"])
def heard(*w):
    k = read("heard.json") or []
    if w: k.append({"said": w[0], "who": " ".join(w[1:]) or "a tester", "on": today(), "version": git("rev-parse", "--short", "HEAD")}); put("heard.json", k)
    return 0, "\n".join(f"{x['on']} {x['who']}: “{x['said']}”" for x in k) or "No tester has been written down yet."
def grail(*_):
    dirty = git("-C", "grail", "status", "--porcelain"); a = git("-C", "grail", "rev-parse", "HEAD"); b = json.loads((ROOT / "site/build.json").read_text())["commit"]
    return int(bool(dirty) or a != b), f"Brainstem {a[:8]}, " + ("with local edits: " + dirty if dirty else "not one letter changed") + ("" if a == b else f", but the machine holds {b[:8]}")
def live(*_):
    bad = [f for f in ("app.js", "guard.js", "lock.js", "machine.js", "shim.js", "index.html", "page.html", "build.json") if subprocess.run(["curl", "-sL", f"{LIVE}{f}?{time.time()}"], capture_output=True).stdout != (ROOT / "site" / f).read_bytes()]
    return int(bool(bad)), "The public page is this one." if not bad else "Different from the public page: " + ", ".join(bad)
def machine(only=""):
    c, o = sh("node", "test.mjs", **({"ONLY": only} if only else {})); return c, tests(o)
def wake(*_): return machine("clock is right")
def waiting(*_):
    d = read("deck.json"); k = read("worked.json") or []
    return 0, "\n".join([f"{c['mark']} {c['name']}: {c['fix']}" for c in opened(d) if c["who"] == "ask"] + [f"To try: {x['try']}" for x in k if not x["said"]]) or "Nobody is waiting."
def look(*_):
    s = Path(tempfile.gettempdir()) / f"tab-{dt.datetime.now():%m%d-%H%M%S}"; s.mkdir(); c, o = sh("./ptest.sh", SHOTS=str(s)); return c, tests(o) + f"\nScreens: {s}"
def doubt(*_):
    c, o = sh(sys.executable, KIT / "ghostdeck.py", "attack", H, GHOST_CMD=os.environ.get("GHOST_CMD", "claude -p")); return c, o
def forty(*_):
    if not (ROOT / "../RAR/agents").is_dir(): return 1, "This needs a copy of kody-w/RAR beside this folder."
    c, o = sh("node", "test_catalogue.mjs"); return c, o.splitlines()[-1] if o else ""
def relay(*_): c, o = sh("node", "test_relay.mjs"); return c, tests(o)
def clicks(*_): c, o = sh("./ptest.sh"); return c, tests(o)
def file(*_):
    with tempfile.TemporaryDirectory() as t: c, o = sh("node", "build_onefile.mjs", t + "/one.html"); c2, o2 = sh("./ptest.sh", "", f"file://{t}/one.html"); return c or c2, tests(o2)
def out(*_): c, o = sh("./ptest.sh", "", LIVE); return c, tests(o)
def worked(*w):
    k = read("worked.json") or []
    if w[:1] == ("add",) and len(w) > 1: k.append({"try": w[1], "version": git("rev-parse", "--short", "HEAD"), "said": ""}); put("worked.json", k)
    elif w[:1] == ("yes",) and len(w) > 2 and w[1].isdigit() and 0 < int(w[1]) <= len(k): k[int(w[1]) - 1]["said"] = w[2]; put("worked.json", k)
    return 0, "\n".join(f"{i}. {x['try']}" + (f" They said: “{x['said']}”" if x["said"] else " (nobody has said yes yet)") for i, x in enumerate(k, 1)) or 'worked add "what to try", then worked yes 1 "what they said"'
DOES = {"next": next_, "since": since, "goal": goal, "heard": heard, "grail": grail, "live": live, "wake": wake, "waiting": waiting, "look": look, "doubt": doubt, "attack": lambda *_: machine(), "forty": forty, "relay": relay, "clicks": clicks, "file": file, "out": out, "worked": worked}

# ── The game so far ──
def game(): return read("game.json") or {"game": len(list((H / "games").glob("*.json"))) + 1, "began": today(), "deck": read("hand.json")["version"], "plays": [], "slips": [], "open": [c["id"] for c in opened(read("deck.json"))]}
def record(card, held, said, secs=0, hand=False):
    g = game(); g["plays"].append({"card": card["id"], "held": held, "said": said[-500:], "secs": round(secs), "on": today(), "at": git("rev-parse", "--short", "HEAD"), **({"by_hand": True} if hand else {})}); put("game.json", g)
def find(h, w): return next((c for c in h["cards"] if w.lower() in (c["id"], c["id"][2:], c["name"].lower(), c.get("run"))), None)

# ── Fair or not ──
def table(h, d):
    """What the match is played with: the open work that matters most, not all from one part, and Ghost's side."""
    todo, pick = opened(d), []; order = [g["id"] for g in d["groups"]]
    while todo and len(pick) < 6: c = min(todo, key=lambda c: (sum(x["part"] == c["part"] for x in pick), order.index(c["who"]), -c["harm"], c["size"])); todo.remove(c); pick.append({**c, "weight": h["base"] + h["step"] * int(c["size"])})
    return {**{k: d[k] for k in ("deck", "title", "mark", "about", "groups", "final")}, "parts": [{**q, "weight": round((3 + q["size"]) * h["parts"])} for q in d["parts"]], "final_weight": h["final"], "days": h["days"], "improve": pick, "mistakes": [m for m in d["mistakes"] if not m.get("resting")]}
def judged(h, d, n=1500):
    with tempfile.TemporaryDirectory() as t:
        t = Path(t); [shutil.copy(KIT / f, t) for f in ("ghostdeck.py", "engine.js", "table.js", "check.js")]
        (t / "helpers.json").write_text(json.dumps([c for c in h["cards"] if c["copies"]])); (t / "d").mkdir(); (t / "d/deck.json").write_text(json.dumps(table(h, d)))
        code = f"import sys,json;sys.path.insert(0,{str(t)!r});import ghostdeck as G;from pathlib import Path;k=G.read(Path({str(t / 'd')!r}));b=G.wrong(k);assert not b,b;print(json.dumps(G.cards(k)))"
        c, o = sh(sys.executable, "-c", code); assert not c, o
        D = json.loads(o); D["days"] = h["days"]; D.pop("trust", None); (t / "cards.json").write_text(json.dumps(D)); r = subprocess.run(["node", t / "check.js", t / "cards.json", str(n)], capture_output=True, text=True); return r.returncode == 0, r.stdout.strip()
def fit(h, d):
    """The same cards with slightly different numbers, nearest first, until the deck is fair. None when it can't be."""
    tries = sorted(((b, f, p) for b in range(-6, 7, 2) for f in range(-20, 21, 5) for p in (0, -.1, .1)), key=lambda x: abs(x[0]) / 2 + abs(x[1]) / 5 + abs(x[2]) * 10)
    make = lambda x: {**copy.deepcopy(h), "base": h["base"] + x[0], "final": h["final"] + x[1], "parts": round(h["parts"] + x[2], 3)}
    with cf.ThreadPoolExecutor(os.cpu_count() or 4) as ex:
        for i in range(0, len(tries), 12):
            for x, (ok, said) in zip(tries[i:i + 12], ex.map(lambda x: judged(make(x), d), tries[i:i + 12])):
                if ok: return make(x), said
    return None, "no numbers made it fair"

# ── After a game, the deck changes ──
def changes(h, d, g):
    past = [json.loads(p.read_text()) for p in sorted((H / "games").glob("*.json"))][-2:] + [g]
    did = lambda c, gs: sum(p["card"] == c["id"] for q in gs for p in q["plays"]); caught = lambda c, gs: sum(p["card"] == c["id"] and not p["held"] for q in gs for p in q["plays"]); mine = [c for c in h["cards"] if not c.get("base")]
    out = []
    for up in sorted((c for c in mine if caught(c, [g]) and c["copies"] < 3), key=lambda c: -caught(c, [g])):
        idle = [c for c in h["cards"] if c is not up and stage(c) == stage(up) and c["copies"] and (c.get("base") or c["copies"] > 1) and not caught(c, past) and c["id"] not in [x[1] for x in out] and c["id"] not in [x[0] for x in out] and (not c.get("base") or sum(b["copies"] for b in h["cards"] if b.get("base")) > 10) and not (up["cost"] != 1 and c["cost"] == 1 and sum(b["copies"] for b in h["cards"] if b["cost"] == 1) <= 9)]
        if idle: down = min(idle, key=lambda c: (did(c, past) if c.get("run") or not c.get("base") else 1, -c["copies"], abs(c["cost"] - up["cost"]))); out.append((up["id"], down["id"], caught(up, [g])))
        if len(out) == 2: break
    return out
def end(words):
    g, h, d = game(), read("hand.json"), read("deck.json")
    if not g["plays"]: return 1, "Nothing was played yet, so there is nothing to learn from."
    g.update(ended=today(), about=words, closed=[i for i in g["open"] if i not in {c["id"] for c in opened(d)}]); put("before.json", {"hand": h, "deck": d, "game": g["game"]}); C = {c["id"]: c for c in h["cards"]}; why = []
    keep = [m for m in d["mistakes"] if not m.get("resting")]                                   # Ghost holds sixteen: the newest, and any that came back
    for m in sorted((m for m in keep if m["id"] not in g["slips"]), key=lambda m: (m.get("again", 0), m.get("game", 0)))[:max(0, len(keep) - 16)]: m["resting"] = True; why.append(f"“{m['name']}” hasn't come back, so Ghost puts it away.")
    why = [f"Ghost gets “{m['name']}”: it happened in this game." if not m.get("again") else f"“{m['name']}” happened again, so it is heavier now." for m in d["mistakes"] if m["id"] in g["slips"]] + why
    moves = changes(h, d, g); new = said = None
    for n in range(len(moves), -1, -1):                                                          # give up one change at a time before giving up fairness
        t = copy.deepcopy(h); T = {c["id"]: c for c in t["cards"]}
        for up, down, _ in moves[:n]: T[up]["copies"] += 1; T[down]["copies"] -= 1
        new, said = fit(t, d)
        if new: moves = moves[:n]; break
    if not new: return 1, "The game is still open: no version of the deck was fair afterwards. " + said
    why += [f"One more “{C[u]['name']}”: it caught something" + (f" {k} times" if k > 1 else "") + f". One less “{C[v]['name']}”, which didn't." for u, v, k in moves]
    why += [f"“{next(c['name'] for c in d['improve'] if c['id'] == i)}” is closed and leaves the table." for i in g["closed"]]
    moved = [f"{n} {h[k]} to {new[k]}" for k, n in (("base", "work"), ("final", "last card"), ("parts", "parts")) if h[k] != new[k]]
    if moved: why.append("Numbers fitted again so it stays fair: " + ", ".join(moved) + ".")
    new["version"] = h["version"] + 1; new["changes"] = h["changes"] + [{"after": g["game"], "version": new["version"], "on": today(), "why": why or ["Nothing needed to change."]}]; new["fair"] = said
    (H / "games").mkdir(exist_ok=True); put(f"games/{g['game']:03d}.json", g); put("hand.json", new); put("deck.json", d); (H / "game.json").unlink(missing_ok=True); page()
    return 0, f"Game {g['game']} is over. The deck is version {new['version']}:\n- " + "\n- ".join(new["changes"][-1]["why"])
def undo():
    b = read("before.json")
    if not b: return 1, "There is nothing to take back."
    g = f"games/{b['game']:03d}.json"
    if not (H / "game.json").exists() and (H / g).exists(): put("game.json", {k: v for k, v in read(g).items() if k not in ("ended", "about", "closed")})
    (H / g).unlink(missing_ok=True); put("hand.json", b["hand"]); put("deck.json", b["deck"]); (H / "before.json").unlink(); page(); return 0, f"The deck is version {b['hand']['version']} again, and game {b['game']} is open."
def page():
    h, d = read("hand.json"), read("deck.json"); games = [json.loads(p.read_text()) for p in sorted((H / "games").glob("*.json"))]
    put("show.json", {"title": d["title"], "about": d["about"], "head": d["head"], "version": h["version"], "fair": h.get("fair", ""), "stages": [{"id": s, "name": NAMES[s], "line": l, "cards": [{k: c.get(k) for k in ("id", "name", "mark", "cost", "power", "copies", "what", "kind", "trust", "base")} | {"real": bool(c.get("run"))} for c in h["cards"] if stage(c) == s and c["copies"]]} for s, l in STAGES],
        "ghost": [{k: m[k] for k in ("name", "mark", "size", "what", "seen")} for m in d["mistakes"] if not m.get("resting")], "groups": d["groups"], "improve": [{k: c.get(k) for k in ("id", "name", "mark", "who", "wrong", "better", "test", "done", "size", "ghost")} for c in d["improve"]], "names": {c["id"]: c["name"] for c in h["cards"]}, "changes": h["changes"], "games": [{"game": g["game"], "ended": g["ended"], "about": g["about"], "closed": g["closed"], "plays": [{k: p.get(k) for k in ("card", "held", "said")} for p in g["plays"]]} for g in games]}); return 0, "show.json is written"
def match(*_):
    """A whole match with today's deck, played by the plain player. GHOST_CMD gives Ghost a voice; without it he plays in silence."""
    with tempfile.TemporaryDirectory() as t:
        t = Path(t); d = t / "tab"; d.mkdir(); [shutil.copy(KIT / f, t) for f in ("ghostdeck.py", "engine.js", "table.js", "helpers.json")]; T = table(read("hand.json"), read("deck.json")); (d / "deck.json").write_text(json.dumps(T, ensure_ascii=False)); G = [sys.executable, t / "ghostdeck.py"]
        c, o = sh(*G, "deal", d); print(o)
        for day in range(1, T["days"] + 1):
            c, o = sh(*G, "day", d, ("See what is true before touching anything." if day < 6 else "One change at a time, each with its own check." if day < 12 else "Prove it, then let it out.") if day in (1, 6, 12) else ""); print(f"day {day}: " + o.replace("\n", " | ")[:300])
            if c or "over" in o.lower(): break
        c, o = sh(*G, "page", d)
        if c: return c, o
        shutil.copy(d / "match.json", H / "match.json"); m = json.loads((d / "match.json").read_text()); return 0, ("Won. " if m["won"] else "Lost. ") + m["end"] + ". Watch it at match.html."
def press():
    rar = Path(os.environ.get("RAR", ROOT / "../RAR")); maker = rar / "cards/press/card_maker_agent.py"
    if not maker.is_file() or "def keep(" not in maker.read_text(): return 1, "This needs a newer copy of kody-w/RAR. Set RAR to its folder."
    h, d = read("hand.json"), read("deck.json"); line = lambda t: t if len(t) < 235 else t[:232].rsplit(" ", 1)[0] + "…"
    say = lambda *x: [{"keyword": k, "text": line(t)} for k, t in x if t]
    cards = [{"title": c["name"], "what": c["what"], "type": f"{NAMES[stage(c)]} — {c['mark']}", "text": say(("Does", c["what"]), ("Costs", f"{c['cost']} Focus. {c['copies']} in the deck."), ("Plays", f"python3 play.py {c['id'][2:]}" if c.get("run") else "By hand. Write down what came out."))} for c in h["cards"] if c["copies"]]
    cards += [{"title": m["name"], "what": m["what"], "type": f"Ghost — {m['mark']}", "text": say(("It happened", m["seen"]), ("Does", m["what"]))} for m in d["mistakes"] if not m.get("resting")]
    cards += [{"title": c["name"], "what": c["wrong"], "type": f"To improve — {c['mark']}", "text": say(("Wrong", c["wrong"]), ("Fix", c["fix"]), ("Done when", c["test"]))} for c in d["improve"] if not c.get("done")]
    files = [p for p in sorted([*H.glob("*.py"), *H.glob("*.json"), H / "index.html", *KIT.glob("*"), *(H / "games").glob("*.json")]) if p.is_file() and p.name not in ("before.json", "game.json", "match.json") and p.suffix != ".part"]
    k = {"title": d["title"] + ": the deck", "what": d["about"], "by": d["by"], "made": today(), "private": False, "text": say(("Early", STAGES[0][1] + "."), ("Middle", STAGES[1][1] + "."), ("Late", STAGES[2][1] + "."), ("After each game", "The deck changes by what happened. Version " + str(h["version"]) + ".")), "cards": cards, "files": {str(p.relative_to(H)): str(p) for p in files}}
    with tempfile.TemporaryDirectory() as t:
        (Path(t) / "deck.json").write_text(json.dumps(k, ensure_ascii=False)); c, o = sh(sys.executable, "-c", f"import sys;sys.path.insert(0,{str(maker.parent)!r});import card_maker_agent as M,json;r=M.keep({t + '/deck.json'!r},{t!r});M.check(r['file']);print(json.dumps(r['file']))")
        if c: return c, o[-600:]
        out = ROOT / "build/deck.card.html"; out.parent.mkdir(exist_ok=True); shutil.copy(json.loads(o.splitlines()[-1]), out); return 0, f"{len(cards)} cards and {len(files)} files in {out.relative_to(ROOT)}, {out.stat().st_size / 1e6:.1f} MB. Read back and whole."
def show():
    h, d, g = read("hand.json"), read("deck.json"), game(); print(f"{d['title']}, deck version {h['version']}, game {g['game']}\n")
    for s, l in STAGES: print(f"{NAMES[s].upper()}: {l}\n" + "\n".join(f"  {c['copies']}x {c['mark']} {c['name']} ({c['id'][2:]}, {c['cost']}){'' if c.get('run') else ' by hand'}" for c in h["cards"] if stage(c) == s and c["copies"]))
    print(f"\n{len(opened(d))} of {len(d['improve'])} things to improve are open.\nThis game: " + (", ".join(f"{p['card'][2:]} {'held' if p['held'] else 'CAUGHT'}" for p in g["plays"]) or "nothing played yet")); return 0
def main(a):
    h = read("hand.json"); put("kit/helpers.json", [c for c in h["cards"] if c["copies"]])          # the kit reads the cards from here
    if not a: return show()
    do, w = a[0], a[1:]
    if do == "end": c, o = end(" ".join(w))
    elif do == "undo": c, o = undo()
    elif do == "page": c, o = page()
    elif do == "match": c, o = match()
    elif do == "press": c, o = press()
    elif do == "check": ok, o = judged(h, read("deck.json")); c = int(not ok)
    elif do == "note":
        card = find(h, w[0]) if len(w) > 2 else None
        if not card or w[1] not in ("held", "caught"): print('note CARD held|caught "what came out"'); return 1
        record(card, w[1] == "held", w[2], hand=True); c, o = 0, "Written down."
    elif do == "wrong":
        g, card = game(), find(h, w[0]) if w else None; at = [i for i, p in enumerate(g["plays"]) if card and p["card"] == card["id"]]
        if not at: print("wrong CARD, for one played in this game"); return 1
        g["plays"].pop(at[-1]); put("game.json", g); c, o = 0, "Not counted."
    elif do == "slip":
        g, d = game(), read("deck.json"); old = next((m for m in d["mistakes"] if w and m["id"] == w[0]), None)
        if old: old["again"] = old.get("again", 0) + 1; old["weight"] += 1; old.pop("resting", None); old["seen"] = w[1] if len(w) > 1 else old["seen"]; put("deck.json", d); c, o = 0, "It happened again. Its card is heavier."
        else:
            c, o = sh(sys.executable, KIT / "ghostdeck.py", "slip", H, *w)
            if not c: d = read("deck.json"); d["mistakes"][-1].update(size=4, weight=5, drain=2, game=g["game"]); put("deck.json", d)
        if not c: g["slips"].append(w[0]); put("game.json", g)
    else:
        card = find(h, do)
        if not card: print(__doc__); return 1
        if not card.get("run"): print(f"{card['mark']} {card['name']}: {card['what']}\nThis one is played by hand. Write down what came out: play.py note {card['id'][2:]} held|caught \"...\""); return 0
        print(f"{card['mark']} {card['name']}: {card['what']}"); t = time.time(); c, o = DOES[card["run"]](*w)
        if "Traceback (most recent call last)" in o or BROKE in o: print(o[-900:] + "\nThis says nothing about the project, so it isn't counted."); return 1
        record(card, not c, o, time.time() - t)
    print(o); return c
if __name__ == "__main__": sys.exit(main(sys.argv[1:]))
