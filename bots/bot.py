#!/usr/bin/env python3
# Territory Capture bot: CZ ("Sieu khung khiep") core + rectangle planner (a x b),
# BFS enemy-arrival map, auto modes, plan stickiness.
# Python 3.12, chi dung thu vien chuan (http.client Keep-Alive).
import copy
import http.client
import json
import os
import sys
import time
import traceback
from urllib.parse import urlsplit

API = os.environ.get("API_URL", "").rstrip("/")
GAME = os.environ.get("GAME_ID", "")
ME = os.environ.get("PLAYER_ID", "")
TOKEN = os.environ.get("PLAYER_TOKEN", "")

DIRS = ("up", "right", "down", "left")
DIDX = {d: i for i, d in enumerate(DIRS)}
OPPOSITE = {"up": "down", "down": "up", "left": "right", "right": "left"}
ITEM_SIZE = {"megabomb": 2, "saber": 2}
ITEM_WEIGHT = {"saber": 6, "megabomb": 5, "hourglass": 4, "wing": 3, "bomb": 3}
INF = 999
TCAP = 30
BUDGET = 0.033

MODES = {
    "balanced": dict(maxOut=8, maxSide=10, margin=2, wEnemy=1.8, itemMult=1.0, hunt=10),
    "safe": dict(maxOut=5, maxSide=8, margin=3, wEnemy=1.3, itemMult=0.5, hunt=3),
    "attack": dict(maxOut=11, maxSide=13, margin=1, wEnemy=2.6, itemMult=1.7, hunt=16),
}

CACHE = {"path": [], "pos": -1}
NBC = {"key": None, "nb": None}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ----------------------------------------------------------------- HTTP ----
class Http:
    def __init__(self):
        u = urlsplit(API)
        self.https = u.scheme == "https"
        self.host = u.hostname
        self.port = u.port or (443 if self.https else 80)
        self.base = u.path.rstrip("/")
        self.conn = None

    def _new(self):
        cls = http.client.HTTPSConnection if self.https else http.client.HTTPConnection
        return cls(self.host, self.port, timeout=4)

    def call(self, method, path, body=None):
        headers = {"x-player-token": TOKEN}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        for attempt in (0, 1):
            try:
                if self.conn is None:
                    self.conn = self._new()
                self.conn.request(method, self.base + path, body=data, headers=headers)
                r = self.conn.getresponse()
                raw = r.read()
                return r.status, raw
            except Exception:
                try:
                    if self.conn:
                        self.conn.close()
                except Exception:
                    pass
                self.conn = None
                if attempt == 1:
                    raise

    def get_json(self, path):
        st, raw = self.call("GET", f"/game/{GAME}{path}")
        if st != 200:
            raise RuntimeError(f"GET {path} -> {st}")
        return json.loads(raw)

    def move(self, payload):
        st, raw = self.call("POST", f"/game/{GAME}/player/{ME}/move", payload)
        if st >= 400:
            print("Move bi tu choi:", st, raw[:120], flush=True)
        return st


# -------------------------------------------------------------- helpers ----
def xy(pt):
    try:
        if isinstance(pt, dict):
            return int(pt["x"]), int(pt["y"])
        return int(pt[0]), int(pt[1])
    except Exception:
        return None


def num(v, default=0):
    try:
        return int(v)
    except Exception:
        return default


# ----------------------------------------------------------------------------
# Context building
# ----------------------------------------------------------------------------
class Ctx:
    pass


def build_nb(w, h, blocked):
    key = (w, h, bytes(blocked))
    if NBC["key"] == key:
        return NBC["nb"]
    nb = []
    for y in range(h):
        for x in range(w):
            k = y * w + x
            if blocked[k]:
                nb.append((-1, -1, -1, -1))
                continue
            r = []
            for dx, dy in ((0, -1), (1, 0), (0, 1), (-1, 0)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h and not blocked[ny * w + nx]:
                    r.append(ny * w + nx)
                else:
                    r.append(-1)
            nb.append(tuple(r))
    NBC["key"] = key
    NBC["nb"] = nb
    return nb


def build(state):
    c = Ctx()
    w = num(state.get("width"))
    h = num(state.get("height"))
    if w <= 0 or h <= 0:
        raise ValueError("bad size")
    c.w, c.h, c.n = w, h, w * h
    n = w * h
    owner = state.get("owner")
    if not isinstance(owner, list):
        raise ValueError("bad owner")
    grid = [-2] * n
    for y in range(h):
        row = str(owner[y]) if y < len(owner) else ""
        row = row.ljust(w, "#")[:w]
        for x in range(w):
            ch = row[x]
            if ch == ".":
                v = -1
            elif "0" <= ch <= "9":
                v = ord(ch) - 48
            else:
                v = -2
            grid[y * w + x] = v
    blocked = bytearray(n)
    for i, v in enumerate(grid):
        if v == -2:
            blocked[i] = 1
    for o in state.get("obstacles") or []:
        p = xy(o)
        if not p:
            continue
        ow = num(o.get("w", 1), 1) if isinstance(o, dict) else 1
        oh = num(o.get("h", 1), 1) if isinstance(o, dict) else 1
        for yy in range(p[1], p[1] + max(1, ow if False else oh)):
            for xx in range(p[0], p[0] + max(1, ow)):
                if 0 <= xx < w and 0 <= yy < h:
                    k = yy * w + xx
                    blocked[k] = 1
                    grid[k] = -2
    c.grid = grid
    c.blocked = blocked
    c.nb = build_nb(w, h, blocked)

    players = state.get("players")
    if not isinstance(players, list):
        raise ValueError("no players")

    def norm(p, pos):
        q = dict(p)
        for k in ("stun", "freeze", "wing", "area", "score"):
            q[k] = num(q.get(k), 0)
        q["x"], q["y"] = num(q.get("x"), -1), num(q.get("y"), -1)
        q["index"] = num(q.get("index"), pos)
        tr = []
        for pt in q.get("trail") or []:
            t = xy(pt)
            if t and 0 <= t[0] < w and 0 <= t[1] < h:
                tr.append(t)
        q["trail"] = tr
        return q

    me = None
    plist = []
    for i, p in enumerate(players):
        if not isinstance(p, dict):
            continue
        q = norm(p, i)
        if str(p.get("playerId")) == str(ME):
            me = q
        else:
            plist.append(q)
    if me is None:
        raise ValueError("me not found")
    if not (0 <= me["x"] < w and 0 <= me["y"] < h):
        raise ValueError("me out of map")

    c.me = me
    c.idx = me["index"]
    c.e = me["y"] * w + me["x"]
    c.lastd = DIDX.get(me.get("lastDir"), -1)
    c.speed = 2 if me["wing"] > 0 else 1
    tl_ = []
    seen_t = set()
    for x, y in me["trail"]:
        k = y * w + x
        if k != c.e and k not in seen_t:
            seen_t.add(k)
            tl_.append(k)
    c.trail = tl_
    c.myTrail = set(tl_)
    c.others = []
    for p in plist:
        if 0 <= p["x"] < w and 0 <= p["y"] < h:
            p["cell"] = p["y"] * w + p["x"]
            c.others.append(p)
    c.ebody = {p["cell"] for p in c.others}
    c.etrail = {}
    for p in plist:
        for x, y in p["trail"]:
            c.etrail[y * w + x] = p

    c.turn = num(state.get("currentTurn"), num(state.get("turn"), 0))
    cfg = state.get("config") if isinstance(state.get("config"), dict) else {}
    c.maxTurns = num(cfg.get("maxTurns"), num(state.get("maxTurns"), 300)) or 300
    c.turns_left = c.maxTurns - c.turn
    rules = {"maxTrail": 120, "breakBonus": 10, "saberRows": 2}
    if isinstance(state.get("rules"), dict):
        rules.update(state["rules"])
    c.rules = rules
    c.maxTrail = num(rules.get("maxTrail"), 120)

    # slashes by others only (rows = [y0, y1])
    c.slashes = []
    for s in state.get("pendingSlashes") or state.get("slashes") or []:
        try:
            by = s.get("by")
            if by is not None and str(by) in (str(c.idx), str(ME)):
                continue
            rows = s["rows"]
            y0, y1 = int(rows[0]), int(rows[-1])
            if y0 > y1:
                y0, y1 = y1, y0
            left = int(s["turn"]) - c.turn + 1
            if left < 0:
                continue
            c.slashes.append((y0, y1, left))
        except Exception:
            continue

    # enemy arrival map (BFS, only blocked stops)
    arr = [INF] * n
    nb = c.nb
    for p in c.others:
        off = max(p["stun"], p["freeze"])
        sp = 2 if p["wing"] > 0 else 1
        s0 = p["cell"]
        dist = {s0: 0}
        q = [s0]
        i = 0
        if off < arr[s0]:
            arr[s0] = off
        cap = TCAP * sp
        while i < len(q):
            cur = q[i]
            i += 1
            dd = dist[cur]
            if dd >= cap:
                continue
            for nc in nb[cur]:
                if nc >= 0 and nc not in dist:
                    dist[nc] = dd + 1
                    q.append(nc)
                    t = off + (dd + sp) // sp
                    if t < arr[nc]:
                        arr[nc] = t
    c.arr = arr
    c.trail_min_arr = min((arr[k] for k in c.trail), default=INF)

    # mode
    me_score = me["score"]
    top = max(c.others, key=lambda p: p["score"], default=None)
    c.top = top
    c.leader = top["index"] if top else -5
    diff = me_score - (top["score"] if top else 0)
    N = c.n
    frac = c.turn / max(1, c.maxTurns)
    if not top or frac < 0.12:
        mode = "balanced"
    elif frac >= 0.80:
        mode = "safe" if diff > 0 else ("attack" if diff < -0.03 * N else "balanced")
    else:
        mode = "safe" if diff > 0.08 * N else ("attack" if diff < -0.06 * N else "balanced")
    c.mode_name = mode
    c.mode = MODES[mode]

    # items
    behind = diff < 0
    areas = [p["area"] for p in c.others]
    avg_area = sum(areas) / len(areas) if areas else 0
    leader_area = top["area"] if top else 0
    srows = num(rules.get("saberRows"), 2)

    def ival(t):
        if t == "saber":
            return 0.55 * srows * w
        if t == "megabomb":
            return 0.5 * len(c.others) * min(avg_area, 25)
        if t == "hourglass":
            return 22.0 if behind else 12.0
        if t == "bomb":
            return 0.6 * min(leader_area, 16)
        if t == "wing":
            return 7.0
        return 3.0

    c.imap = {}
    c.upmap = {}
    c.pitems = {}
    for it in state.get("items") or []:
        pt = xy(it)
        if not pt:
            continue
        t = it.get("type") if isinstance(it, dict) else None
        sz = ITEM_SIZE.get(t, 1)
        key = ("i", pt[0], pt[1], t)
        for dy in range(sz):
            for dx in range(sz):
                x, y = pt[0] + dx, pt[1] + dy
                if 0 <= x < w and 0 <= y < h:
                    k = y * w + x
                    c.imap[k] = ITEM_WEIGHT.get(t, 2)
                    c.pitems[k] = (key, ival(t), 0)
    for up in state.get("upcomingItems") or state.get("upcoming") or []:
        pt = xy(up)
        if not pt:
            continue
        t = up.get("type")
        sz = ITEM_SIZE.get(t, 1)
        ut = num(up.get("turn"), c.turn)
        key = ("u", pt[0], pt[1], t)
        for dy in range(sz):
            for dx in range(sz):
                x, y = pt[0] + dx, pt[1] + dy
                if 0 <= x < w and 0 <= y < h:
                    k = y * w + x
                    c.imap[k] = ITEM_WEIGHT.get(t, 2) * 0.9
                    c.upmap[k] = ut
                    c.pitems[k] = (key, ival(t), ut)
    c.deadline = time.perf_counter() + BUDGET
    return c


# ----------------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------------
def dir_to(c, a, b):
    d = b - a
    if d == -c.w:
        return 0
    if d == 1:
        return 1
    if d == c.w:
        return 2
    if d == -1:
        return 3
    return -1


def can_move(c, d):
    return (c.lastd < 0 or (d + 2) % 4 != c.lastd) and c.nb[c.e][d] >= 0


def threat(c, k):
    w = c.w
    x, y = k % w, k // w
    for p in c.others:
        if p["stun"] == 0 and p["freeze"] == 0 and abs(x - p["x"]) + abs(y - p["y"]) <= (2 if p["wing"] > 0 else 1):
            return True
    return False


def min_arr(c, cells):
    arr = c.arr
    return min((arr[k] for k in cells), default=INF)


def bfs(c, start, lastd, isgoal, ispass, maxr=None):
    w = c.w
    if lastd is None:
        lastd = -1
    nb = c.nb
    par = {start: -1}
    fd = {}
    q = []
    for d in range(4):
        if lastd >= 0 and (d + 2) % 4 == lastd:
            continue
        nc = nb[start][d]
        if nc >= 0 and nc not in par and ispass(nc):
            par[nc] = start
            fd[nc] = d
            q.append(nc)
    sx, sy = start % w, start // w
    i = 0
    while i < len(q):
        cur = q[i]
        i += 1
        if isgoal(cur):
            path = []
            k = cur
            while k != start:
                path.append(k)
                k = par[k]
            path.reverse()
            return (fd[cur], len(path), path, cur)
        if maxr is not None and abs(cur % w - sx) + abs(cur // w - sy) >= maxr:
            continue
        f = fd[cur]
        for nc in nb[cur]:
            if nc >= 0 and nc not in par and ispass(nc):
                par[nc] = cur
                fd[nc] = f
                q.append(nc)
    return None


def find_home(c, start, lastd, extra=None, avoid=False):
    g, idx, mt, eb = c.grid, c.idx, c.myTrail, c.ebody
    return bfs(
        c, start, lastd,
        lambda k: g[k] == idx,
        lambda k: k not in mt and (extra is None or k not in extra) and k not in eb and (not avoid or not threat(c, k)),
    )


def enclosed(c, cells):
    """Flood-fill tu 4 bien (xuyen vat can & dat dich) de tinh o khep kin."""
    n, w, h, g, idx = c.n, c.w, c.h, c.grid, c.idx
    wall = bytearray(n)
    for k in range(n):
        if g[k] == idx:
            wall[k] = 1
    for k in cells:
        wall[k] = 1

    seen = bytearray(n)
    st = []
    for x in range(w):
        if not wall[x] and not seen[x]:
            seen[x] = 1
            st.append(x)
        b = (h - 1) * w + x
        if not wall[b] and not seen[b]:
            seen[b] = 1
            st.append(b)
    for y in range(h):
        l = y * w
        if not wall[l] and not seen[l]:
            seen[l] = 1
            st.append(l)
        r = l + w - 1
        if not wall[r] and not seen[r]:
            seen[r] = 1
            st.append(r)

    while st:
        k = st.pop()
        x = k % w
        if x > 0 and not wall[k - 1] and not seen[k - 1]:
            seen[k - 1] = 1
            st.append(k - 1)
        if x < w - 1 and not wall[k + 1] and not seen[k + 1]:
            seen[k + 1] = 1
            st.append(k + 1)
        if k >= w and not wall[k - w] and not seen[k - w]:
            seen[k - w] = 1
            st.append(k - w)
        if k < n - w and not wall[k + w] and not seen[k + w]:
            seen[k + w] = 1
            st.append(k + w)

    blocked = c.blocked
    return [k for k in range(n) if not seen[k] and not wall[k] and not blocked[k]]


def cell_val(c, k):
    v = c.grid[k]
    if v == -1:
        return 1.0
    if v >= 0 and v != c.idx:
        return c.mode["wEnemy"] * (1.6 if v == c.leader else 1.0)
    return 0.0


def eval_path(c, path):
    """Score (value per turn) of a full closing path starting next to me, or None if unsafe."""
    if not path:
        return None
    e, g, idx, sp, M = c.e, c.grid, c.idx, c.speed, c.mode
    d = dir_to(c, e, path[0])
    if d < 0 or not can_move(c, d):
        return None
    if g[path[-1]] != idx:
        return None
    T = (len(path) + sp - 1) // sp
    if T > c.turns_left - 2:
        return None
    mt, eb = c.myTrail, c.ebody
    out = []
    seen = set()
    for k in path:
        if k in seen or k in mt or k in eb or c.blocked[k]:
            return None
        seen.add(k)
        if g[k] != idx:
            out.append(k)
    if not out and not c.trail:
        return None
    if len(c.trail) + len(out) >= c.maxTrail - 4:
        return None
    cells = set(mt)
    cells.update(out)
    if g[e] != idx:
        cells.add(e)
    arr = c.arr
    margin = M["margin"]
    for k in cells:
        if arr[k] - T < margin:
            return None
    w = c.w
    for y0, y1, left in c.slashes:
        if left <= T + 1:
            for k in cells:
                if y0 <= k // w <= y1:
                    return None
    cap = 0.0
    for k in enclosed(c, cells):
        cap += cell_val(c, k)
    for k in out:
        cap += cell_val(c, k)
    iv = 0.0
    got = set()
    for i, k in enumerate(path):
        it = c.pitems.get(k)
        if it and it[0] not in got and it[2] <= c.turn + (i + sp) // sp:
            got.add(it[0])
            iv += it[1]
    return (cap + iv * M["itemMult"]) / T


def sample(m, k=5):
    if m <= 0:
        return []
    if m <= k:
        return list(range(1, m + 1))
    return sorted({1 + int(round(i * (m - 1) / (k - 1))) for i in range(k)})


def plan_best(c):
    e, g, idx, nb, M, sp = c.e, c.grid, c.idx, c.nb, c.mode, c.speed
    mt, eb, arr = c.myTrail, c.ebody, c.arr
    starts = []
    inhome = g[e] == idx and not c.trail
    if inhome:
        starts.append(((), e, c.lastd))
        par = {e: -1}
        dist = {e: 0}
        q = [e]
        i = 0
        while i < len(q) and len(starts) < 5:
            cur = q[i]
            i += 1
            if dist[cur] >= 8:
                continue
            for d in range(4):
                if cur == e and not can_move(c, d):
                    continue
                nc = nb[cur][d]
                if nc < 0 or nc in par or g[nc] != idx or nc in eb:
                    continue
                par[nc] = cur
                dist[nc] = dist[cur] + 1
                q.append(nc)
                if any(m >= 0 and g[m] != idx and m not in eb for m in nb[nc]):
                    pre = []
                    k = nc
                    while k != e:
                        pre.append(k)
                        k = par[k]
                    pre.reverse()
                    prev = pre[-2] if len(pre) > 1 else e
                    starts.append((tuple(pre), nc, dir_to(c, prev, nc)))
    else:
        starts.append(((), e, c.lastd))

    cands = []
    tm = c.trail_min_arr
    plen = len(c.trail)
    margin = M["margin"]
    for pre, s, ld in starts:
        used0 = set(pre)
        used0.add(s)
        for d in range(4):
            if ld >= 0 and (d + 2) % 4 == ld:
                continue
            st, sm = [], []
            cur = s
            mn = INF
            for _ in range(M["maxOut"]):
                nc = nb[cur][d]
                if nc < 0 or nc in eb or nc in mt or g[nc] == idx or nc in used0:
                    break
                st.append(nc)
                if arr[nc] < mn:
                    mn = arr[nc]
                sm.append(mn)
                cur = nc
            if not st:
                continue
            for a in sample(len(st)):
                corner = st[a - 1]
                used = used0 | set(st[:a])
                for pd in ((d + 1) % 4, (d + 3) % 4):
                    sd, sm2 = [], []
                    cur = corner
                    mn2 = sm[a - 1]
                    for _ in range(M["maxSide"]):
                        nc = nb[cur][pd]
                        if nc < 0 or nc in eb or nc in mt or g[nc] == idx or nc in used:
                            break
                        sd.append(nc)
                        if arr[nc] < mn2:
                            mn2 = arr[nc]
                        sm2.append(mn2)
                        cur = nc
                    for b in sample(len(sd)):
                        tl = len(pre) + 2 * a + b
                        T = (tl + sp - 1) // sp
                        if T > c.turns_left - 2 or plen + 2 * a + b >= c.maxTrail - 4:
                            continue
                        if sm2[b - 1] - T < margin or tm - T < margin:
                            continue
                        cands.append((a * b / tl, pre, st[:a], sd[:b], pd))
    cands.sort(key=lambda x: -x[0])

    best, bs, cnt = None, -1.0, 0
    if c.trail or g[e] != idx:
        r = find_home(c, e, c.lastd)
        if r:
            s = eval_path(c, r[2])
            if s is not None:
                best, bs = r[2], s
    for est, pre, st, sd, pd in cands:
        if time.perf_counter() > c.deadline or cnt >= 30:
            break
        cnt += 1
        chosen = list(pre) + st + sd
        blk = set(chosen)
        r = bfs(c, chosen[-1], pd, lambda k: g[k] == idx,
                lambda k: k not in mt and k not in blk and k not in eb)
        if not r:
            continue
        path = chosen + r[2]
        s = eval_path(c, path)
        if s is not None and s > bs:
            bs, best = s, path

    cp = CACHE["path"]
    if cp and CACHE["pos"] == e:
        s = eval_path(c, cp)
        if s is not None and s >= 0.85 * bs:
            return cp
    return best


# ----------------------------------------------------------------------------
# Decision (CZ core + planner)
# ----------------------------------------------------------------------------
def pick(c):
    e, me, idx, sp, M = c.e, c.me, c.idx, c.speed, c.mode
    g, nb, w = c.grid, c.nb, c.w
    mt, eb = c.myTrail, c.ebody
    tl = c.turns_left
    trail_len = len(c.trail)
    ceil = lambda a, b: -(-a // b)

    def slash_danger(cell, hor):
        y = cell // w
        for y0, y1, left in c.slashes:
            if left <= hor and y0 <= y <= y1:
                return True
        return False

    def is_safe(d):
        if not can_move(c, d):
            return False
        nc = nb[e][d]
        return not (nc in mt or nc in eb or threat(c, nc) or (g[nc] != idx and slash_danger(nc, 8)))

    safe = [d for d in range(4) if is_safe(d)]
    if not safe:
        for d in range(4):
            if can_move(c, d) and nb[e][d] not in mt:
                return d
        return None

    home = find_home(c, e, c.lastd, None, True) or find_home(c, e, c.lastd)
    hd = home[1] if home else 0

    def go_home():
        if home and (home[0] in safe or can_move(c, home[0])):
            return home[0]
        return safe[0]

    in_home = g[e] == idx

    # 2. endgame
    if trail_len and tl <= ceil(hd, sp) + 3:
        return go_home()
    if not trail_len and in_home and tl <= 4:
        return None

    # 3. dodge incoming laser
    if trail_len:
        ret = ceil(home[1] if home else 99, sp)
        if any(slash_danger(k, ret + 2) for k in mt):
            return go_home()

    # 4. cut adjacent enemy trail
    cuts = []
    for d in safe:
        v = c.etrail.get(nb[e][d])
        if v:
            cuts.append((len(v["trail"]), d))
    if cuts:
        cuts.sort(reverse=True)
        return cuts[0][1]

    # 5. items
    if c.imap:
        if e in c.upmap and c.upmap[e] >= c.turn and min_arr(c, mt) >= M["margin"] + 1:
            return None
        ip = bfs(
            c, e, c.lastd,
            lambda k: k in c.imap,
            lambda k: k not in mt and k not in eb and not threat(c, k) and (g[k] == idx or not slash_danger(k, 8)),
            12,
        )
        if ip and ip[0] in safe:
            target = ip[3]
            weight = c.imap[target] * M["itemMult"]
            walk = ceil(ip[1], sp)
            spawn = c.upmap[target] - c.turn + 1 if target in c.upmap else 0
            wait = max(0, spawn - walk)
            reach = walk + wait < c.arr[target]
            outc = [k for k in ip[2] if g[k] != idx]
            if g[target] == idx:
                retd = 0
            else:
                rr = find_home(c, target, -1, set(ip[2]))
                retd = rr[1] if rr else INF
            total_len = trail_len + len(outc) + retd
            total_turns = ceil(ip[1] + retd, sp) + wait if retd < INF else INF
            safe_ret = (not outc) or total_turns + 2 < min_arr(c, list(mt) + outc)
            if (reach and safe_ret and total_len < min(c.maxTrail - 5, 60) and wait <= 3
                    and weight / (walk + wait + 1) >= 0.35):
                return ip[0]

    # 6. hunt long enemy trails
    if trail_len <= 2 and c.etrail:
        hunt = bfs(
            c, e, c.lastd,
            lambda k: (k in c.etrail) and len(c.etrail[k]["trail"]) >= 5,
            lambda k: k not in mt and k not in eb and not threat(c, k),
            M["hunt"],
        )
        if hunt and hunt[0] in safe:
            victim = c.etrail[hunt[3]]
            et = {y * w + x for x, y in victim["trail"]}
            r = bfs(c, victim["cell"], DIDX.get(victim.get("lastDir"), -1),
                    lambda k: g[k] == victim["index"], lambda k: k not in et)
            eh = (r[1] if r else INF) + max(victim["stun"], victim["freeze"])
            if ceil(hunt[1], sp) < eh:
                return hunt[0]

    # 7/8. rectangle planner
    if not trail_len and not in_home:
        return go_home()
    if trail_len:
        threat_t = min_arr(c, mt)
        maxlen = min(c.maxTrail - 5, 80 if me["wing"] > 0 else 60)
        if not home or ceil(home[1], sp) + M["margin"] >= threat_t or trail_len + home[1] >= maxlen:
            return go_home()

    path = plan_best(c)
    if path:
        d = dir_to(c, e, path[0])
        if d in safe:
            CACHE["path"] = path[1:]
            CACHE["pos"] = path[0]
            return d
    CACHE["path"] = []
    CACHE["pos"] = -1
    if trail_len:
        return go_home()

    # fallback exit from home (CZ step 7)
    def eval_exit(cell):
        cx, cy = cell % w, cell // w
        sc = 0.0
        for yy in range(max(0, cy - 5), min(c.h - 1, cy + 5) + 1):
            for xx in range(max(0, cx - 5), min(w - 1, cx + 5) + 1):
                k = yy * w + xx
                v = g[k]
                if v != idx and not c.blocked[k] and not slash_danger(k, 8):
                    sc += 1.5 if v >= 0 else 1.0
        return sc - 8 / max(1, c.arr[cell])

    import random
    exits = []
    for d in safe:
        nc = nb[e][d]
        if g[nc] != idx:
            exits.append((eval_exit(nc) + random.random() * 0.5, d))
    if exits:
        exits.sort(reverse=True)
        if exits[0][0] > 0:
            return exits[0][1]
    r = bfs(c, e, c.lastd, lambda k: g[k] != idx, lambda k: k not in eb)
    return r[0] if r else safe[0]


def simulate(c, d):
    nc = c.nb[c.e][d]
    if nc < 0:
        return None
    n = copy.copy(c)
    n.grid = list(c.grid)
    me = dict(c.me)
    me["x"], me["y"] = nc % c.w, nc // c.w
    me["lastDir"] = DIRS[d]
    n.me = me
    n.e = nc
    n.lastd = d
    n.trail = list(c.trail)
    n.myTrail = set(c.myTrail)
    if nc in c.myTrail:
        n.trail, n.myTrail = [], set()
    elif c.grid[nc] == c.idx:
        if n.trail:
            cells = set(n.trail)
            if c.grid[c.e] != c.idx:
                cells.add(c.e)
            cap = enclosed(n, cells)
            for k in list(cells) + cap:
                n.grid[k] = c.idx
            n.trail, n.myTrail = [], set()
    else:
        if c.grid[c.e] != c.idx and c.e not in n.myTrail:
            n.trail.append(c.e)
        n.myTrail = set(n.trail)
    n.trail_min_arr = min((c.arr[k] for k in n.trail), default=INF)
    return n


def safe_move(state):
    """Phuong an du phong toi thieu khi decide() gap loi bat ngo."""
    try:
        me = next(p for p in state["players"] if str(p.get("playerId")) == str(ME))
        if num(me.get("stun")) > 0 or num(me.get("freeze")) > 0:
            return None
        W, H = int(state["width"]), int(state["height"])
        owner = state["owner"]
        mx, my = int(me["x"]), int(me["y"])
        forb = OPPOSITE.get(me.get("lastDir"))
        trail = {xy(t) for t in (me.get("trail") or [])}
        my_char = str(me.get("index", 0))
        best, bs = None, -1
        for d, (dx, dy) in (("up", (0, -1)), ("right", (1, 0)), ("down", (0, 1)), ("left", (-1, 0))):
            nx, ny = mx + dx, my + dy
            if d == forb or not (0 <= nx < W and 0 <= ny < H) or (nx, ny) in trail:
                continue
            ch = str(owner[ny])[nx]
            if ch != "." and not ch.isdigit():
                continue
            s = 2 if ch == my_char else 1
            if s > bs:
                bs, best = s, d
        return best or me.get("lastDir")
    except Exception:
        return None


def decide(state):
    try:
        t0 = time.perf_counter()
        c = build(state)
        if c.me["stun"] > 0 or c.me["freeze"] > 0:
            CACHE["path"] = []
            CACHE["pos"] = -1
            return None
        wing = c.me["wing"] > 0
        c.deadline = t0 + (BUDGET * 0.5 if wing else BUDGET)
        d1 = pick(c)
        if d1 is None:
            return None
        if wing:
            c2 = simulate(c, d1)
            if c2 is not None:
                c2.deadline = t0 + BUDGET
                d2 = pick(c2)
                if d2 is not None and (d2 + 2) % 4 != d1:
                    return {"directions": [DIRS[d1], DIRS[d2]]}
        return {"direction": DIRS[d1]}
    except Exception:
        log("decide error:\n" + traceback.format_exc())
        CACHE["path"] = []
        CACHE["pos"] = -1
        d = safe_move(state)
        return {"direction": d} if d else None


# ----------------------------------------------------------------------------
# Runner
# ----------------------------------------------------------------------------
def send(http_c, mv):
    st = http_c.move(mv)
    # Neu server khong nhan "directions" thi gui lai 1 buoc
    if st >= 400 and "directions" in mv:
        http_c.move({"direction": mv["directions"][0]})


def main():
    print("Bot", ME, "bat dau tran", GAME, flush=True)
    http_c = Http()
    last = -1
    while True:
        try:
            st = http_c.get_json("/status")
            status = st.get("status")
            if status == "finished":
                print("Tran ket thuc o luot", st.get("currentTurn"), flush=True)
                return
            if status == "playing" and st.get("currentTurn") != last:
                last = st.get("currentTurn")
                state = http_c.get_json("/state")
                mv = decide(state)
                if mv:
                    send(http_c, mv)
            ti = num(st.get("tickInterval"), 500)
            time.sleep(min(0.1, max(0.02, ti / 10000.0)))
        except Exception as err:
            print("Loi:", err, flush=True)
            time.sleep(0.5)


if __name__ == "__main__":
    main()