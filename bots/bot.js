// Bot V10 - 3 phases, bbox flood fill, endgame, tail hunt. Tune: PHASE_CFG + constants block below.
'use strict';
const RAW = (process.env.API_URL || '').replace(/\/+$/, '');
const API = /\/api$/.test(RAW) ? RAW : RAW + '/api';
const GAME = process.env.GAME_ID, ME = process.env.PLAYER_ID, TOKEN = process.env.PLAYER_TOKEN;
const STAGE = (process.env.STAGE || 'GROUP').toUpperCase();
const SSS = +(process.env.SSS || 42), SSS_W = 1.4;
const SSS_POS = process.env.SSS_POS ? process.env.SSS_POS.replace(';', ',').split(',').map(Number) : null;
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0], DN = ['up', 'right', 'down', 'left'];
const DID = { up: 0, right: 1, down: 2, left: 3 };
const ROAM_CFG = {
    near: { dist: 8, depOpen: 20, depLate: 15, bw: 36, cntW: 0.40, backW: 0.36, clBonus: 0.05, pullSc: 0.90 },
    mid: { dist: 18, depOpen: 28, depLate: 20, bw: 48, cntW: 0.48, backW: 0.28, clBonus: 0.14, pullSc: 1.10 },
    far: { dist: 99, depOpen: 36, depLate: 25, bw: 60, cntW: 0.56, backW: 0.20, clBonus: 0.24, pullSc: 1.35 },
};
const BOOST_MIN_LEFT = 2, BOOST_OUT_BONUS = 1.55, BOOST_IN_PENALTY = 0.35;
const BOOST_IN_WINDOW = 1.35, BOOST_LATE_PENALTY = 0.65, POST_BOOST_TURNS = 8;
const SNATCH_DIST = 2, SNATCH_CLUSTER_R = 2, SNATCH_WING_BONUS = 2.2, SNATCH_FREEZE_BONUS = 2.8;
const SNATCH_2X2_BONUS = 1.6, SNATCH_CLUSTER_BONUS = 1.5;
const MAX_TURNS_REF = 300;
const PHASE_END = [90, 210];
const LAST_STRIKE_TURNS = 30;
const BUDGET_MS = 26;
const HUNT_IN_GROUP = true;
const END_TURNS = 18;
const FREEZE_MIN = 3, FREEZE_DEPTH = 6, FREEZE_TRAIL = 6, FREEZE_BW = 14;
const AMBUSH_WAIT = 2;
const ITEM_BIAS = [0, 2.4, 2.6, 2.0];
const GRAB_STEPS = 2;
const ITEM_PATH_MUL = 1.7;
const PLAN_KEEP = 0.85;
const PHASE_CFG = {
    1: {
        name: 'MO_BIEN',
        itemSteps: 3,
        itemMul: { bomb: 0.8, megabomb: 1.0, wing: 0.9, hourglass: 0.8, saber: 0.9 },
        itemMargin: 2,
        returnMargin: 1,
        trailCap: 26, top1TrailCap: 26,
        escapeMin: 10,
        ratioW: 0.55,
        narrowPen: 6.0,
        compactMin: 0.50, compactW: 0.34,
        rimW: 0, zoneW: 0, centerRadius: 0.40,
        trailPosW: 0, terrPosW: 0, frontPosW: 0, homePosW: 0,
        top1SafetyAdd: 0, wEnemy: 0.8, wEnemyHunt: 0.8, wEnemyTop1: 0.8, huntAsTop1: false,
        huntEnabled: false, comebackGap: 0,
        huntMul: 1.0, tailHuntMul: 1.0, tailMinLen: 5, tailRange: 10,
        ambushSpawn: 2, ambushDist: 4, ambushMul: 1.0,
        wingComboMul: 1.0,
        turtleGap: Infinity, turtleMargin: 4, turtleReach: 5, turtleTrailCap: 12, turtleItemSteps: 4,
        comebackItemMul: 1.0, lastStrikeTrailCap: 45, lastStrikeItemSteps: 24, lastStrikeItemMul: 1.0,
    },
    2: {
        name: 'BUNG_NO_ITEM',
        itemSteps: 99,
        itemMul: { bomb: 1.0, megabomb: 1.45, wing: 1.4, hourglass: 1.35, saber: 1.4 },
        itemMargin: 2,
        returnMargin: 1,
        trailCap: 40, top1TrailCap: 16,
        escapeMin: 8,
        ratioW: 0.25,
        narrowPen: 3.0,
        compactMin: 0.45, compactW: 0.26,
        rimW: 0, zoneW: 0, centerRadius: 0.40,
        trailPosW: 0, terrPosW: 0, frontPosW: 0, homePosW: 0,
        top1SafetyAdd: 2, wEnemy: 0.8, wEnemyHunt: 1.6, wEnemyTop1: 1.3, huntAsTop1: true,
        huntEnabled: true, comebackGap: Infinity,
        huntMul: 1.6,
        tailHuntMul: 1.35, tailMinLen: 5, tailRange: 10,
        ambushSpawn: 2, ambushDist: 4, ambushMul: 1.25,
        wingComboMul: 1.3,
        turtleGap: Infinity, turtleMargin: 4, turtleReach: 5, turtleTrailCap: 12, turtleItemSteps: 4,
        comebackItemMul: 1.0, lastStrikeTrailCap: 45, lastStrikeItemSteps: 24, lastStrikeItemMul: 1.0,
    },
    3: {
        name: 'SINH_TON_RIA',
        itemSteps: 16,
        itemMul: { bomb: 0.9, megabomb: 1.4, wing: 1.2, hourglass: 1.3, saber: 1.4 },
        itemMargin: 3,
        returnMargin: 2,
        trailCap: 30, top1TrailCap: 14,
        escapeMin: 8,
        ratioW: 0.20,
        narrowPen: 3.0,
        compactMin: 0.45, compactW: 0.26,
        rimW: 0.8, zoneW: 1.0, centerRadius: 0.40,
        trailPosW: 0.8,
        terrPosW: 1.2,
        frontPosW: 0.35,
        homePosW: 0.25,
        top1SafetyAdd: 2, wEnemy: 0.8, wEnemyHunt: 1.8, wEnemyTop1: 1.5, huntAsTop1: true,
        huntEnabled: true, comebackGap: 200,
        huntMul: 1.8,
        tailHuntMul: 1.7, tailMinLen: 5, tailRange: 10,
        ambushSpawn: 2, ambushDist: 4, ambushMul: 1.9,
        wingComboMul: 1.0,
        turtleGap: 40, turtleMargin: 4, turtleReach: 5, turtleTrailCap: 12, turtleItemSteps: 4,
        comebackItemMul: 1.5,
        lastStrikeTrailCap: 45, lastStrikeItemSteps: 24, lastStrikeItemMul: 1.25,
    },
};
const MEM = { dir: -1, game: null, pw: 0, post: 0, planEnd: -1, planExp: -1, planTurn: -9 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
    const res = await fetch(API + '/game/' + GAME + path);
    if (!res.ok) throw new Error('GET ' + path + ' tra ve ' + res.status);
    return res.json();
}
async function act(action, body, quiet) {
    const res = await fetch(API + '/game/' + GAME + '/player/' + ME + '/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-player-token': TOKEN },
        body: JSON.stringify(body || {}),
    });
    if (!res.ok && !quiet) console.log('Lenh', action, 'bi tu choi:', res.status, await res.text());
    return res.status;
}
const MAXN = 24576;
const VK_CAP = MAXN * 64;
const nPos = new Int32Array(MAXN), nPar = new Int32Array(MAXN);
const nDir = new Int8Array(MAXN), nRoot = new Int8Array(MAXN), nSec = new Int8Array(MAXN);
const nDep = new Uint8Array(MAXN), nTL = new Uint8Array(MAXN), nTn = new Uint8Array(MAXN), nMk = new Uint8Array(MAXN), nDead = new Uint8Array(MAXN);
const nDl = new Int16Array(MAXN), nSl = new Int16Array(MAXN);
const nRw = new Float32Array(MAXN), nSc = new Float32Array(MAXN);
const bX0 = new Int16Array(MAXN), bX1 = new Int16Array(MAXN), bY0 = new Int16Array(MAXN), bY1 = new Int16Array(MAXN);
const clN = new Int32Array(1024), slr = new Int16Array(256);
const vks = new Uint32Array(VK_CAP), vkn = new Int32Array(VK_CAP);
let nCl = 0, vkS = 0;
const RMAX = 4096;
const rPos = new Int32Array(RMAX), rPar = new Int32Array(RMAX);
const rDir = new Int8Array(RMAX), rRoot = new Int8Array(RMAX), rSec = new Int8Array(RMAX);
const rTL = new Uint8Array(RMAX);
const rDl = new Int16Array(RMAX);
const rSc = new Float32Array(RMAX);
let W = 0, H = 0, N = 0, own, blk, deg, deadEnd, myT, enT, ec, itCell, coll, dg, dH, dF, dT, dC, dGoal, q, td, fl, vi, tl, trapMark;
let flS = 0, trapS = 0;
let meIdx = 0, hx = 0, hy = 0, hc = 0, hd = -1, rv = -1, wingN = 0, wingTurns = 5, tlen = 0, tbox = [0, 0, 0, 0];
let turnN = 0, remaining = 0, opening = false, late = false, attack = false, trailLimit = 120, breakB = 10, saberDelay = 4;
let rootDl = 999, roam = ROAM_CFG.far, rush = false, coreBias = true, tx = 0, ty = 0, startCenterDist = 999, enemies = [];
let itemList = [], hasTargetField = false, hasCenterField = false;
let phase = 1, P = PHASE_CFG[1], myRank = 1, isTop1 = false, gapLead = 0, leaderBit = 0, longMask = 0;
let turtle = false, defendTop = false, comeback = false, lastStrike = false;
let safetyAdd = 0, effTrail = 120, itemSteps = 99;
let posF, escMark, escS = 0, posKey = -1;
const escQ = new Int32Array(64);
const trailCells = new Int32Array(1024), eHome = new Int16Array(8), startOrd = new Int8Array(4), ORDD = new Int8Array(12);
for (let h = 0; h < 4; h++) { ORDD[h * 3] = h; ORDD[h * 3 + 1] = (h + 1) & 3; ORDD[h * 3 + 2] = (h + 3) & 3; }
const bufA = [], bufB = [], rBuf = [];
const byNSc = (a, b) => nSc[b] - nSc[a], byRSc = (a, b) => rSc[b] - rSc[a];
const EM = 4096, emP = new Int32Array(EM), emD = new Int8Array(EM), emDep = new Uint8Array(EM), emN = new Int8Array(EM), emF0 = new Int8Array(EM), emF1 = new Int8Array(EM);
let ox0 = 0, ox1 = -1, oy0 = 0, oy1 = -1, emSeen, rseen, emS = 0, rS = 0, fqT = 0;
let endgame = false, frozen = false, wEnemy = 0.8, planEndOut = -1;
function alloc() {
    const n = W * H;
    if (n === N) return;
    N = n;
    own = new Int8Array(n); blk = new Uint8Array(n); deg = new Uint8Array(n); deadEnd = new Uint8Array(n);
    myT = new Uint8Array(n); enT = new Uint8Array(n); ec = new Uint8Array(n); coll = new Uint8Array(n);
    dg = new Int16Array(n); dH = new Int16Array(n); dF = new Int16Array(n); dT = new Int16Array(n);
    dC = new Int16Array(n); dGoal = new Int16Array(n);
    q = new Int32Array(n); td = new Int16Array(n); fl = new Uint16Array(n); vi = new Uint16Array(n);
    tl = new Uint8Array(n); trapMark = new Uint32Array(n);
    posF = new Float32Array(n); escMark = new Uint32Array(n);
    emSeen = new Uint32Array(n * 4); rseen = new Uint32Array(n * 20 + 8); itCell = new Array(n).fill(null); emS = 0; rS = 0;
    flS = 0; trapS = 0; escS = 0; posKey = -1;
}
const turns = (steps, wing) => {
    const f = wing > 0 ? Math.min(steps, 2 * wing) : 0;
    return ((f + 1) >> 1) + steps - f;
};
const tp = (a) => (Array.isArray(a) ? a : [a.x, a.y]);
const isZigzag = (prevHd, curHd, pprevHd) => (pprevHd >= 0 && prevHd >= 0 && curHd >= 0 && pprevHd === curHd && prevHd !== curHd && prevHd !== ((curHd + 2) & 3));
function bfs(dst, t, lim, deadline, avoidTrail) {
    let h = 0;
    while (h < t) {
        if ((h & 127) === 0 && deadline && performance.now() > deadline) break;
        const c = q[h++], d = dst[c] + 1;
        if (d > lim) break;
        const x = c % W, y = (c / W) | 0;
        let n;
        if (y > 0 && (n = c - W, dst[n] > d && !blk[n] && (!avoidTrail || !myT[n]))) { dst[n] = d; q[t++] = n; }
        if (x < W - 1 && (n = c + 1, dst[n] > d && !blk[n] && (!avoidTrail || !myT[n]))) { dst[n] = d; q[t++] = n; }
        if (y < H - 1 && (n = c + W, dst[n] > d && !blk[n] && (!avoidTrail || !myT[n]))) { dst[n] = d; q[t++] = n; }
        if (x > 0 && (n = c - 1, dst[n] > d && !blk[n] && (!avoidTrail || !myT[n]))) { dst[n] = d; q[t++] = n; }
    }
    return t;
}
function buildDeadEnds() {
    deadEnd.fill(0);
    let t = 0;
    for (let c = 0; c < N; c++) {
        if (blk[c]) { deg[c] = 0; continue; }
        const x = c % W, y = (c / W) | 0;
        let d = 0;
        if (y > 0 && !blk[c - W]) d++;
        if (x < W - 1 && !blk[c + 1]) d++;
        if (y < H - 1 && !blk[c + W]) d++;
        if (x > 0 && !blk[c - 1]) d++;
        deg[c] = d;
        if (d <= 1 && c !== hc) { deadEnd[c] = 1; q[t++] = c; }
    }
    let h = 0;
    while (h < t) {
        const c = q[h++], x = c % W, y = (c / W) | 0;
        const check = (n) => {
            if (blk[n] || deadEnd[n] || n === hc) return;
            if (--deg[n] <= 1) { deadEnd[n] = 1; q[t++] = n; }
        };
        if (y > 0) check(c - W);
        if (x < W - 1) check(c + 1);
        if (y < H - 1) check(c + W);
        if (x > 0) check(c - 1);
    }
}
function hasExitCell(nodeIdx, nextCell, dir) {
    if (own[nextCell] === meIdx) return true;
    const tag = ++trapS;
    for (let a = nodeIdx; a >= 0; a = nPar[a]) trapMark[nPos[a]] = tag;
    trapMark[nextCell] = tag;
    const nx = nextCell % W, ny = (nextCell / W) | 0;
    const opp = (dir + 2) & 3;
    for (let d = 0; d < 4; d++) {
        if (d === opp) continue;
        const ax = nx + DX[d], ay = ny + DY[d];
        if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
        const c = ay * W + ax;
        if (!blk[c] && !myT[c] && !deadEnd[c] && trapMark[c] !== tag) return true;
    }
    return false;
}
function escapeOK(nodeIdx, nextCell, need) {
    if (own[nextCell] === meIdx) return true;
    if (need > 60) need = 60;
    const tag = ++escS;
    for (let a = nodeIdx; a >= 0; a = nPar[a]) escMark[nPos[a]] = tag;
    escMark[nextCell] = tag;
    let h = 0, t = 0, cntc = 1;
    escQ[t++] = nextCell;
    while (h < t) {
        const c = escQ[h++], x = c % W, y = (c / W) | 0;
        for (let d = 0; d < 4; d++) {
            const ax = x + DX[d], ay = y + DY[d];
            if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
            const n = ay * W + ax;
            if (blk[n] || myT[n] || deadEnd[n] || escMark[n] === tag) continue;
            if (own[n] === meIdx) return true;
            escMark[n] = tag;
            if (++cntc >= need) return true;
            escQ[t++] = n;
        }
    }
    return false;
}
function buildPos(st) {
    if (!(P.rimW || P.zoneW)) return;
    let key = (W * 1009 + H) >>> 0;
    for (const o of st.obstacles || []) key = (Math.imul(key, 31) + (o.x | 0) * 7 + (o.y | 0) * 13 + (o.w || 1) * 17 + (o.h || 1) * 19) >>> 0;
    if (key === posKey) return;
    posKey = key;
    const cx = (W - 1) / 2, cy = (H - 1) / 2;
    const isB = (x, y) => x < 0 || y < 0 || x >= W || y >= H || blk[y * W + x] === 1;
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const c = y * W + x;
            if (blk[c]) { posF[c] = 0; continue; }
            const nx = Math.abs(x - cx) / Math.max(1, cx), ny = Math.abs(y - cy) / Math.max(1, cy);
            const cd = Math.max(nx, ny), corner = nx * ny;
            let bl = 0;
            for (let yy = -2; yy <= 2; yy++) for (let xx = -2; xx <= 2; xx++) if ((xx || yy) && isB(x + xx, y + yy)) bl++;
            const shelter = Math.min(1, bl / 12);
            let behind = 0;
            const dist = Math.max(Math.abs(cx - x), Math.abs(cy - y));
            if (dist >= 3) {
                const steps = Math.min(6, Math.floor(dist));
                for (let s = 1; s <= steps; s++) {
                    const px = Math.round(x + (cx - x) * s / dist), py = Math.round(y + (cy - y) * s / dist);
                    if (px >= 0 && py >= 0 && px < W && py < H && blk[py * W + px]) { behind = 1; break; }
                }
            }
            const rim = Math.min(1, 0.40 * Math.pow(cd, 1.3) + 0.15 * corner + 0.20 * shelter + 0.25 * behind);
            const zone = cd < P.centerRadius ? (P.centerRadius - cd) / P.centerRadius : 0;
            posF[c] = P.rimW * rim - P.zoneW * zone;
        }
    }
}
function retMinDg(goal) {
    let c = goal, m = 999, guard = 80;
    while (dH[c] > 0 && dH[c] < 999 && guard-- > 0) {
        const x = c % W, y = (c / W) | 0, want = dH[c] - 1;
        let best = -1, bd = -1;
        for (let d = 0; d < 4; d++) {
            const ax = x + DX[d], ay = y + DY[d];
            if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
            const n = ay * W + ax;
            if (blk[n] || dH[n] !== want) continue;
            if (dg[n] > bd) { bd = dg[n]; best = n; }
        }
        if (best < 0) return 0;
        c = best;
        if (dH[c] > 0 && dg[c] < m) m = dg[c];
    }
    return m;
}
const terrBonus = (gain, ps) => P.terrPosW * (ps / Math.max(1, gain)) * Math.min(gain, 24) / 8;
function defaultStartOrder() {
    for (let i = 0; i < 4; i++) startOrd[i] = i;
    for (let i = 1; i < 4; i++) {
        const a = startOrd[i], da = Math.abs(hx + DX[a] - tx) + Math.abs(hy + DY[a] - ty);
        let j = i - 1;
        while (j >= 0 && Math.abs(hx + DX[startOrd[j]] - tx) + Math.abs(hy + DY[startOrd[j]] - ty) > da) { startOrd[j + 1] = startOrd[j]; j--; }
        startOrd[j + 1] = a;
    }
    return startOrd;
}
function build(st, me, deadline) {
    W = st.width | 0; H = st.height | 0; alloc();
    turnN = st.turn | 0;
    const maxT = (st.config && st.config.maxTurns) || 300;
    remaining = maxT - turnN;
    const tScale = maxT / MAX_TURNS_REF;
    const p1End = Math.round(PHASE_END[0] * tScale), p2End = Math.round(PHASE_END[1] * tScale);
    phase = turnN < p1End ? 1 : turnN < p2End ? 2 : 3;
    P = PHASE_CFG[phase];
    opening = phase === 1;
    late = phase === 3;
    const ru = st.rules || {};
    trailLimit = ru.maxTrail ?? 120; breakB = ru.breakBonus ?? 10; saberDelay = ru.saberDelayTurns ?? 4;
    wingTurns = Array.isArray(ru.wingTurns) ? ru.wingTurns[0] : (ru.wingTurns ?? 5);
    meIdx = me.index; wingN = me.wing | 0;
    hx = me.x | 0; hy = me.y | 0; hc = hy * W + hx;
    hd = DID[me.lastDir] ?? -1; rv = hd >= 0 ? (hd + 2) & 3 : -1;
    own.fill(-1); blk.fill(0); myT.fill(0); enT.fill(0); ec.fill(0); coll.fill(0); tl.fill(0);
    itCell.fill(null);
    ox0 = W; ox1 = -1; oy0 = H; oy1 = -1;
    const rows = st.owner || [];
    for (let y = 0; y < H; y++) {
        const row = rows[y]; if (row == null) continue;
        const str = typeof row === 'string';
        for (let x = 0; x < W; x++) {
            const v = (str ? row.charCodeAt(x) : String(row[x]).charCodeAt(0)) - 48;
            if (v >= 0 && v < 10) { own[y * W + x] = v; if (v === meIdx) { if (x < ox0) ox0 = x; if (x > ox1) ox1 = x; if (y < oy0) oy0 = y; if (y > oy1) oy1 = y; } }
        }
    }
    for (const o of st.obstacles || []) {
        const ow = o.w || 1, oh = o.h || 1;
        for (let y = o.y; y < Math.min(H, o.y + oh); y++) for (let x = o.x; x < Math.min(W, o.x + ow); x++) blk[y * W + x] = 1;
    }
    buildDeadEnds();
    buildPos(st);
    tlen = 0; let x0 = hx, x1 = hx, y0 = hy, y1 = hy;
    for (const a of me.trail || []) {
        const [x, y] = tp(a);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const c = y * W + x;
        if (blk[c] || own[c] === meIdx || myT[c]) continue;
        myT[c] = 1; if (tlen < 1024) trailCells[tlen] = c; tlen++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    tbox = [x0, x1, y0, y1];
    const ps = st.players || [];
    enemies = [];
    let rank = 1, leaderIdx = -1, leaderSc = -1;
    leaderBit = 0; longMask = 0;
    const myArea = me.area | 0, myScore = me.score ?? (myArea + (me.bonus | 0));
    for (const p of ps) {
        if (p.playerId === ME) continue;
        const sc = p.score ?? ((p.area | 0) + (p.bonus | 0));
        if (sc > myScore || (sc === myScore && (p.area | 0) > myArea)) rank++;
        if (sc > leaderSc) { leaderSc = sc; leaderIdx = p.index; }
        const k = enemies.length;
        enemies.push({ x: p.x | 0, y: p.y | 0, dl: Math.max(p.freeze | 0, p.stun | 0), wing: p.wing | 0, idx: p.index, hd: DID[p.lastDir] ?? -1, tl: (p.trail || []).length });
        ec[(p.y | 0) * W + (p.x | 0)] = 1;
        for (const a of p.trail || []) {
            const [x, y] = tp(a);
            if (x >= 0 && y >= 0 && x < W && y < H) enT[y * W + x] |= 1 << (k & 7);
        }
    }
    for (let k = 0; k < enemies.length; k++) {
        const e = enemies[k], bit = 1 << (k & 7);
        if (e.idx === leaderIdx) leaderBit = bit;
        if (e.tl >= P.tailMinLen && Math.abs(e.x - hx) + Math.abs(e.y - hy) <= P.tailRange) longMask |= bit;
    }
    myRank = rank; isTop1 = rank === 1;
    gapLead = leaderSc >= 0 ? myScore - leaderSc : 999;
    turtle = phase === 3 && isTop1 && gapLead >= P.turtleGap;
    defendTop = phase >= 2 && isTop1 && !turtle;
    comeback = phase === 3 && rank >= 2 && rank <= 3 && leaderSc - myScore <= P.comebackGap;
    lastStrike = phase === 3 && remaining <= LAST_STRIKE_TURNS && rank >= 2;
    endgame = remaining <= END_TURNS;
    frozen = false;
    for (const e of enemies) if (e.dl >= FREEZE_MIN) frozen = true;
    attack = leaderIdx >= 0 && P.huntEnabled && (HUNT_IN_GROUP || STAGE === 'KNOCKOUT')
        && (rank >= 2 ? (phase === 2 || leaderSc - myScore <= P.comebackGap || lastStrike) : (P.huntAsTop1 && !turtle && !endgame));
    wEnemy = attack ? (isTop1 ? P.wEnemyTop1 : P.wEnemyHunt) : P.wEnemy;
    safetyAdd = (defendTop || turtle) ? P.top1SafetyAdd : 0;
    let cap = P.trailCap;
    if (turtle) cap = P.turtleTrailCap;
    else if (defendTop && !endgame) cap = Math.min(cap, P.top1TrailCap);
    else if (endgame || lastStrike) cap = P.lastStrikeTrailCap;
    effTrail = Math.min(trailLimit, Math.max(cap + (frozen ? FREEZE_TRAIL : 0), tlen + 6));
    itemSteps = turtle ? P.turtleItemSteps : lastStrike ? P.lastStrikeItemSteps : P.itemSteps;
    const tset = new Set();
    if (attack) tset.add(leaderIdx);
    for (const p of ps) if (p.playerId !== ME && (p.stun | 0) >= 4) tset.add(p.index);
    if (tset.size) for (let c = 0; c < N; c++) if (own[c] >= 0 && tset.has(own[c]) && !blk[c]) tl[c] = 1;
    let md = 999;
    for (const e of enemies) md = Math.min(md, Math.abs(e.x - hx) + Math.abs(e.y - hy));
    roam = md < ROAM_CFG.near.dist ? ROAM_CFG.near : md < ROAM_CFG.mid.dist ? ROAM_CFG.mid : ROAM_CFG.far;
    const horizon = Math.min(48, Math.max(28, W + (H >> 1)));
    dg.fill(999);
    for (const e of enemies) {
        if (performance.now() > deadline) break;
        td.fill(999);
        const ec0 = e.y * W + e.x;
        td[ec0] = 0; q[0] = ec0;
        const t = bfs(td, 1, horizon, deadline, false);
        for (let i = 0; i < t; i++) {
            const c = q[i];
            const tt = Math.max(1, e.dl + turns(td[c], Math.max(0, e.wing - e.dl)));
            if (tt < dg[c]) dg[c] = tt;
        }
        if (e.dl > 0) continue;
        for (let d = 0; d < 4; d++) {
            if (e.hd >= 0 && d === ((e.hd + 2) & 3)) continue;
            const nx = e.x + DX[d], ny = e.y + DY[d];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || blk[ny * W + nx]) continue;
            coll[ny * W + nx] = 1;
            if (e.wing > 0) for (let d2 = 0; d2 < 4; d2++) {
                if (d2 === ((d + 2) & 3)) continue;
                const mx = nx + DX[d2], my = ny + DY[d2];
                if (mx >= 0 && my >= 0 && mx < W && my < H && !blk[my * W + mx]) coll[my * W + mx] = 1;
            }
        }
    }
    slr.fill(999);
    for (const ev of st.pendingSlashes || []) {
        if (ev.by === ME) continue;
        const r = ev.rows || [0, -1], stop = (ev.turn | 0) - turnN;
        for (let y = r[0]; y <= r[r.length - 1]; y++) if (y >= 0 && y < H && stop < slr[y]) slr[y] = stop;
    }
    for (let y = 0; y < H; y++) if (slr[y] < 999) for (let x = 0; x < W; x++) if (slr[y] < dg[y * W + x]) dg[y * W + x] = slr[y];
    coreBias = !(W === 56 && H === 54);
    rush = turnN < SSS;
    tx = SSS_POS ? Math.max(0, Math.min(W - 1, SSS_POS[0])) : (W - 1) >> 1;
    ty = SSS_POS ? Math.max(0, Math.min(H - 1, SSS_POS[1])) : (H - 1) >> 1;
    dH.fill(999); let t = 0;
    for (let c = 0; c < N; c++) if (own[c] === meIdx && !blk[c]) { dH[c] = 0; q[t++] = c; }
    bfs(dH, t, 64, deadline, true);
    dF.fill(999); t = 0;
    for (let c = 0; c < N; c++) if (own[c] !== meIdx && !blk[c] && !deadEnd[c]) { dF[c] = 0; q[t++] = c; }
    bfs(dF, t, 56, deadline, false);
    td.fill(999); td[hc] = 0; q[0] = hc;
    bfs(td, 1, 48, deadline, false);
    hasCenterField = false;
    startCenterDist = 999;
    dC.fill(999);
    if (phase < 3 && (rush || (coreBias && opening))) {
        let ct = 0;
        if (SSS_POS) {
            const cc = ty * W + tx;
            if (!blk[cc]) { dC[cc] = 0; q[ct++] = cc; }
        } else {
            for (const cy of new Set([(H - 1) >> 1, H >> 1])) {
                for (const cx of new Set([(W - 1) >> 1, W >> 1])) {
                    if (cx >= 0 && cx < W && cy >= 0 && cy < H) {
                        const cc = cy * W + cx;
                        if (!blk[cc]) { dC[cc] = 0; q[ct++] = cc; }
                    }
                }
            }
        }
        if (ct > 0) {
            bfs(dC, ct, 48, deadline, false);
            hasCenterField = true;
            startCenterDist = dC[hc];
        }
    }
    rootDl = 999;
    for (let i = 0, m = Math.min(tlen, 1024); i < m; i++) if (dg[trailCells[i]] < rootDl) rootDl = dg[trailCells[i]];
    buildItems(st, deadline);
}
function buildItems(st, deadline) {
    const base = (attack && !isTop1)
        ? { bomb: 9, megabomb: 26, wing: 9, hourglass: 16, saber: 26 }
        : { bomb: 8, megabomb: 19, wing: 7, hourglass: 12, saber: 16 };
    if (opening) base.wing += 5;
    const allMul = lastStrike ? P.lastStrikeItemMul : 1, cbMul = comeback ? P.comebackItemMul : 1;
    base.bomb *= P.itemMul.bomb * allMul;
    base.megabomb *= P.itemMul.megabomb * allMul * cbMul;
    base.wing *= P.itemMul.wing * allMul;
    base.hourglass *= P.itemMul.hourglass * allMul;
    base.saber *= P.itemMul.saber * allMul * cbMul;
    itemList = [];
    const all = [...(st.items || []), ...(st.upcomingItems || [])];
    const maxCenter = ((W + H) >> 1) || 1;
    for (let i = 0; i < all.length && i < 64; i++) {
        const it = all[i], v = base[it.type];
        if (v === undefined) continue;
        if (endgame && (it.type === 'wing' || it.type === 'hourglass')) continue;
        if (turtle && it.type !== 'wing' && it.type !== 'hourglass') continue;
        const side = it.type === 'megabomb' || it.type === 'saber' ? 2 : 1;
        const spawn = Math.max(0, ((it.turn ?? turnN) | 0) - turnN);
        const cells = [], coords = [];
        for (let y = it.y; y < Math.min(H, it.y + side); y++) {
            for (let x = it.x; x < Math.min(W, it.x + side); x++) {
                if (x < 0 || y < 0) continue;
                const c = y * W + x;
                if (blk[c] || deadEnd[c]) continue;
                if (td[c] > itemSteps) continue;
                cells.push(c); coords.push([x, y]);
                if (!itCell[c]) itCell[c] = [];
                itCell[c].push({ id: i, spawn, v, kind: it.type });
            }
        }
        if (cells.length) itemList.push({ id: i, kind: it.type, spawn, v, cells, is2x2: side > 1 || cells.length > 1, coords });
    }
    const cands = [];
    for (const a of itemList) {
        let bp = -1, bb = 0;
        for (const p of a.cells) {
            const st2 = td[p];
            if (st2 >= 999) continue;
            const arr = Math.max(1, a.spawn, turns(st2, wingN));
            if (a.kind === 'saber' && arr + saberDelay > remaining) continue;
            if (arr >= remaining) continue;
            const foe = dg[p];
            if (arr <= foe + 2 && dH[p] < 999 && turns(st2 + dH[p], wingN) <= remaining) {
                const rf = arr < foe ? 1.25 : arr <= foe ? 1.0 : 0.72;
                const dc = Math.abs((p % W) - tx) + Math.abs(((p / W) | 0) - ty);
                const coreMult = phase === 3 ? Math.max(0.6, 1 + 0.30 * posF[p])
                    : coreBias ? (1 + 0.25 * Math.max(0, 1 - dc / (maxCenter * 0.7))) : 1;
                let sc = a.v * coreMult * rf / (1.6 + arr * 0.38);
                if (wingN > 0) sc *= own[p] !== meIdx ? BOOST_OUT_BONUS : BOOST_IN_PENALTY;
                if (a.is2x2) sc *= 1.15;
                if (sc > bb) { bb = sc; bp = p; }
            }
        }
        if (bp >= 0) cands.push([bb, bp]);
    }
    eHome.fill(999);
    if (tlen <= 2 && longMask) for (let k = 0; k < enemies.length && k < 8; k++) {
        if (!(longMask & (1 << k)) || performance.now() > deadline) continue;
        const e = enemies[k];
        dGoal.fill(999); let t0 = 0;
        for (let c = 0; c < N; c++) if (own[c] === e.idx && !blk[c]) { dGoal[c] = 0; q[t0++] = c; }
        if (!t0) continue;
        bfs(dGoal, t0, 40, deadline, false);
        const dd = dGoal[e.y * W + e.x];
        if (dd < 999) eHome[k] = e.dl + turns(dd, Math.max(0, e.wing - e.dl));
    }
    for (let c = 0; c < N; c++) if (enT[c] && !deadEnd[c] && td[c] < 999) {
        const arr = Math.max(1, turns(td[c], wingN));
        if (turtle && dH[c] > P.turtleReach + 1) continue;
        const m = enT[c], kk = 31 - Math.clz32(m & -m);
        const opp = tlen <= 2 && (longMask & m) !== 0 && eHome[kk] < 999;
        if (arr <= 12 && (opp ? arr < eHome[kk] : arr <= dg[c] + 1)) {
            let w = opp ? 13 : 10.5;
            if (attack && (enT[c] & leaderBit)) w *= P.huntMul;
            if (enT[c] & longMask) w *= P.tailHuntMul;
            cands.push([w / (1.5 + arr * 0.45), c]);
        }
    }
    dT.fill(999);
    hasTargetField = false;
    if (cands.length && performance.now() <= deadline) {
        cands.sort((a, b) => b[0] - a[0]);
        let t = 0;
        for (let i = 0; i < Math.min(8, cands.length); i++) { dT[cands[i][1]] = 0; q[t++] = cands[i][1]; }
        bfs(dT, t, 36, deadline, false);
        hasTargetField = true;
    }
}
function seedC(c) { if (own[c] !== meIdx && fl[c] !== flS && vi[c] !== flS) { vi[c] = flS; q[fqT++] = c; } }
function floodCount(x0, x1, y0, y1, out) {
    if (ox1 >= 0) { if (ox0 < x0) x0 = ox0; if (ox1 > x1) x1 = ox1; if (oy0 < y0) y0 = oy0; if (oy1 > y1) y1 = oy1; }
    x0 = x0 > 0 ? x0 - 1 : 0; y0 = y0 > 0 ? y0 - 1 : 0; x1 = x1 < W - 1 ? x1 + 1 : W - 1; y1 = y1 < H - 1 ? y1 + 1 : H - 1;
    fqT = 0;
    for (let x = x0; x <= x1; x++) { seedC(y0 * W + x); seedC(y1 * W + x); }
    for (let y = y0; y <= y1; y++) { seedC(y * W + x0); seedC(y * W + x1); }
    let h = 0;
    while (h < fqT) {
        const c = q[h++], x = c % W, y = (c / W) | 0;
        if (y > y0) seedC(c - W);
        if (x < x1) seedC(c + 1);
        if (y < y1) seedC(c + W);
        if (x > x0) seedC(c - 1);
    }
    let g = 0, s = 0, ps = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0, c = y * W + x0; x <= x1; x++, c++) {
        if (blk[c] || own[c] === meIdx) continue;
        if (fl[c] === flS || vi[c] !== flS) { g++; ps += posF[c]; if (tl[c]) s++; }
    }
    out[0] = g; out[1] = s; out[3] = ps;
}
function stampTrail() {
    let k = 0;
    for (let i = 0, m = Math.min(tlen, 1024); i < m; i++) { const c = trailCells[i]; if (own[c] !== meIdx && fl[c] !== flS) { fl[c] = flS; k++; } }
    return k;
}
function captureNode(n, out) {
    if (++flS > 65000) { fl.fill(0); vi.fill(0); flS = 1; }
    let tcnt = 0;
    for (let a = n; a >= 0; a = nPar[a]) { const c = nPos[a]; if (own[c] !== meIdx && fl[c] !== flS) { fl[c] = flS; tcnt++; } }
    tcnt += stampTrail();
    floodCount(bX0[n], bX1[n], bY0[n], bY1[n], out);
    out[2] = tcnt;
}
function captureRouteNode(r, out) {
    if (++flS > 65000) { fl.fill(0); vi.fill(0); flS = 1; }
    let tcnt = 0, a0 = W, a1 = -1, b0 = H, b1 = -1;
    for (let a = r; a >= 0; a = rPar[a]) {
        const c = rPos[a];
        if (own[c] === meIdx) break;
        if (fl[c] !== flS) { fl[c] = flS; tcnt++; }
        const x = c % W, y = (c / W) | 0;
        if (x < a0) a0 = x; if (x > a1) a1 = x; if (y < b0) b0 = y; if (y > b1) b1 = y;
    }
    if (rTL[r] > 0) {
        tcnt += stampTrail();
        if (tbox[0] < a0) a0 = tbox[0]; if (tbox[1] > a1) a1 = tbox[1]; if (tbox[2] < b0) b0 = tbox[2]; if (tbox[3] > b1) b1 = tbox[3];
    }
    if (a1 < 0) { a0 = a1 = hx; b0 = b1 = hy; }
    floodCount(a0, a1, b0, b1, out);
    out[2] = tcnt;
}
function closeScore(gain, stolen, reward, when, margin, forceHome, turnsCnt, narrow, trailCnt) {
    const risk = Math.max(0, 2 - margin);
    let sc = (gain + wEnemy * stolen + reward) / (endgame ? 1.0 + when * 0.35 : 1.8 + when * 0.78);
    sc *= 1 / (1 + 0.72 * risk);
    sc -= 0.95 * risk;
    if (gain > 0) sc += 0.35 * Math.min(3.0, gain / Math.max(1, when));
    if (opening && margin >= 3) sc += 0.22 * Math.min(gain, 42);
    else if (!opening && margin >= 4) sc += 0.12 * Math.min(gain, 32);
    if (tlen > 0) {
        if (forceHome) sc += 2.0 / when - 2.5 * (when - 1);
        else if (margin < 4) sc += (margin <= 2 ? 2.0 : 1.0) / when;
    }
    if (turnsCnt > 0) sc -= 0.045 * turnsCnt;
    if (narrow && !forceHome && margin >= 2 && reward <= 1.0) sc -= P.narrowPen;
    else if (trailCnt >= 4 && gain > trailCnt) {
        const compact = gain / Math.max(1.0, (trailCnt / 3.0) ** 2);
        if (compact < P.compactMin && !forceHome && margin >= 3 && reward <= 1.0) sc -= 0.85;
        else sc += P.compactW * Math.min(compact, 1.6);
    }
    if (P.ratioW > 0 && trailCnt >= 3 && gain > 0) sc += P.ratioW * Math.min(gain / trailCnt, 5);
    return sc;
}
function slashKills(start, first) {
    let p = start;
    for (let i = 0; i < Math.min(2, first.length); i++) {
        const d = first[i];
        const x = (p % W) + DX[d], y = ((p / W) | 0) + DY[d];
        if (x < 0 || y < 0 || x >= W || y >= H) return true;
        p = y * W + x;
        if (slr[y] <= 1 || ec[p]) return true;
    }
    return false;
}
function emergency(stop) {
    const sg = ++emS;
    defaultStartOrder();
    let h = 0, t = 1;
    emP[0] = hc; emD[0] = hd; emDep[0] = 0; emN[0] = 0; emF0[0] = 0; emF1[0] = 0;
    while (h < t && performance.now() < stop) {
        const i = h++, p = emP[i], x = p % W, y = (p / W) | 0, h0 = emD[i], opp = h0 >= 0 ? (h0 + 2) & 3 : -1;
        const nk = h0 >= 0 ? 3 : 4;
        for (let k = 0; k < nk; k++) {
            const d = h0 >= 0 ? ORDD[h0 * 3 + k] : startOrd[k];
            if (d === opp) continue;
            const nx = x + DX[d], ny = y + DY[d];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const s = ny * W + nx;
            if (blk[s] || myT[s] || deadEnd[s]) continue;
            const dep = emDep[i] + 1, when = turns(dep, wingN);
            if (when > remaining || (when === 1 && ec[s])) continue;
            let n = emN[i], f0 = emF0[i], f1 = emF1[i];
            if (when === 1) { if (n === 0) f0 = d; else f1 = d; n++; }
            if (own[s] === meIdx) {
                const mv = n >= 2 ? [f0, f1] : [f0];
                if (n < 2 || !slashKills(hc, mv)) return mv;
                continue;
            }
            const sk = s * 4 + d;
            if (emSeen[sk] !== sg && t < EM) {
                emSeen[sk] = sg;
                emP[t] = s; emD[t] = d; emDep[t] = dep; emN[t] = n; emF0[t] = f0; emF1[t] = f1; t++;
            }
        }
    }
    return null;
}
function routeItem(cnd, stop) {
    const [, kind, spawn, goal, est, foe, val] = cnd;
    const dl = Math.min(foe < 999 ? foe - 1 : 999, remaining - (kind === 'saber' ? saberDelay : 0));
    if (Math.max(1, spawn) > dl) return null;
    if (hc === goal) {
        const pk = Math.max(1, spawn);
        return rootDl > pk ? [val / (1.8 + pk * 0.78), []] : null;
    }
    dGoal.fill(999); dGoal[goal] = 0; q[0] = goal;
    bfs(dGoal, 1, Math.min(48, est + 12), stop, false);
    let rCnt = 1, cur = [0], nxt = [];
    rPos[0] = hc; rPar[0] = -1; rDir[0] = hd; rRoot[0] = -1; rSec[0] = -1;
    rTL[0] = tlen; rDl[0] = rootDl;
    const maxSteps = Math.min(46, est + 12, dl + Math.min(wingN, dl < 999 ? dl : 0));
    const out = [0, 0, 0, 0];
    const itemNeed = P.itemMargin + (tlen === 0 ? safetyAdd : 0);
    const startOrd = defaultStartOrder();
    for (let dep = 1; dep <= maxSteps; dep++) {
        if (!cur.length || performance.now() >= stop) break;
        const when = turns(dep, wingN);
        nxt.length = 0;
        const picks = [];
        for (let ci = 0; ci < cur.length; ci++) {
            const i = cur[ci];
            const p = rPos[i], x = p % W, y = (p / W) | 0, h0 = rDir[i];
            const opp = h0 >= 0 ? (h0 + 2) & 3 : -1;
            const nk = h0 >= 0 ? 3 : 4;
            for (let k = 0; k < nk; k++) {
                const d = h0 >= 0 ? ORDD[h0 * 3 + k] : startOrd[k];
                if (d === opp) continue;
                const nx = x + DX[d], ny = y + DY[d];
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const s = ny * W + nx;
                if (blk[s] || deadEnd[s]) continue;
                if (dGoal[s] >= 999 || turns(dep + dGoal[s], wingN) > dl) continue;
                if (when === 1 && (ec[s] || coll[s])) continue;
                const home = own[s] === meIdx;
                if (!home && rTL[i] > 0) {
                    if (myT[s]) continue;
                    let hit = false;
                    for (let a = i; a >= 0; a = rPar[a]) {
                        if (own[rPos[a]] === meIdx) break;
                        if (rPos[a] === s) { hit = true; break; }
                    }
                    if (hit) continue;
                }
                if (rCnt >= RMAX - 1) break;
                let ntl, ndl;
                if (home) {
                    ntl = 0; ndl = 999;
                } else {
                    ndl = Math.min(rDl[i], dg[s]);
                    if (ndl <= when) continue;
                    ntl = rTL[i] + 1;
                    if (ntl > effTrail) continue;
                }
                let sideBonus = 0;
                if (s !== goal && itCell[s]) {
                    for (const it of itCell[s]) if (it.spawn <= when) sideBonus += it.v / (1 + 0.5 * (when - 1));
                }
                const idx = rCnt++;
                rPos[idx] = s; rPar[idx] = i; rDir[idx] = d;
                rRoot[idx] = i === 0 ? d : rRoot[i];
                rSec[idx] = (wingN > 0 && when === 1 && i > 0) ? d : rSec[i];
                rTL[idx] = ntl; rDl[idx] = ndl;
                if (s === goal) {
                    const pk = Math.max(when, spawn);
                    if (pk <= dl && (home || ndl - pk >= (pk <= GRAB_STEPS ? Math.min(1, itemNeed) : itemNeed))) {
                        const grade = (!home ? Math.min(10, ndl - pk) - 0.12 * ntl : 10) + sideBonus;
                        picks.push([grade, idx, pk]);
                    }
                    continue;
                }
                const pri = -dGoal[s] - 0.06 * ntl + 0.1 * Math.min(6, ndl - when) + 0.15 * sideBonus;
                rSc[idx] = pri;
                nxt.push(idx);
            }
        }
        if (picks.length) {
            picks.sort((a, b) => b[0] - a[0]);
            const [, bestIdx, pk] = picks[0];
            const first = rSec[bestIdx] >= 0 ? [rRoot[bestIdx], rSec[bestIdx]] : [rRoot[bestIdx]];
            let gain = 0, stolen = 0, tcnt = 0, terr = 0;
            if (rTL[bestIdx] > 0) { captureRouteNode(bestIdx, out); gain = out[0]; stolen = out[1]; tcnt = out[2]; terr = out[3]; }
            const wingAfter = Math.max(0, wingN - pk) + (kind === 'wing' ? wingTurns : 0);
            const backHome = dH[goal];
            const whenHome = backHome < 999 ? pk + turns(backHome, wingAfter) : pk;
            if (rTL[bestIdx] > 0) {
                if (!(backHome < 999 && whenHome <= remaining)) return null;
                const rm = Math.min(rDl[bestIdx], retMinDg(goal));
                if (rm - whenHome < (pk <= GRAB_STEPS ? 1 : P.returnMargin) + (tlen === 0 ? safetyAdd : 0)) return null;
            }
            let sc = (tcnt > 0 && backHome < 999 && whenHome <= remaining)
                ? closeScore(gain, stolen, val, whenHome, 3, false, 0, false, tcnt)
                : (gain + val) / (1.8 + pk * 0.78);
            if (tcnt > 0 && P.terrPosW) sc += terrBonus(gain, terr);
            return [sc, first, pk];
        }
        nxt.sort(byRSc);
        const sg = ++rS;
        cur.length = 0;
        for (let z = 0; z < nxt.length; z++) {
            const idx = nxt[z], k = (rPos[idx] * 4 + rDir[idx]) * 5 + (rRoot[idx] + 1);
            if (rseen[k] !== sg) { rseen[k] = sg; cur.push(idx); if (cur.length === 18) break; }
        }
    }
    return null;
}
function tacticalDuelCheck(mv, deadline) {
    if (!mv || !mv.length || performance.now() > deadline) return mv;
    let nearEn = null, bestD = 6;
    for (const e of enemies) {
        if (e.dl > 0) continue;
        const dist = Math.abs(e.x - hx) + Math.abs(e.y - hy);
        if (dist <= bestD) { bestD = dist; nearEn = e; }
    }
    if (!nearEn) return mv;
    const d1 = mv[0];
    const nx = hx + DX[d1], ny = hy + DY[d1];
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) return mv;
    const myNext = ny * W + nx;
    const enRev = nearEn.hd >= 0 ? (nearEn.hd + 2) & 3 : -1;
    let dangerHit = false;
    for (let ed = 0; ed < 4; ed++) {
        if (ed === enRev) continue;
        const ex1 = nearEn.x + DX[ed], ey1 = nearEn.y + DY[ed];
        if (ex1 < 0 || ey1 < 0 || ex1 >= W || ey1 >= H) continue;
        const ec1 = ey1 * W + ex1;
        if (blk[ec1]) continue;
        if (ec1 === myNext || myT[ec1]) { dangerHit = true; break; }
        if (nearEn.wing > 0) {
            for (let ed2 = 0; ed2 < 4; ed2++) {
                if (ed2 === ((ed + 2) & 3)) continue;
                const ex2 = ex1 + DX[ed2], ey2 = ey1 + DY[ed2];
                if (ex2 >= 0 && ey2 >= 0 && ex2 < W && ey2 < H) {
                    const ec2 = ey2 * W + ex2;
                    if (!blk[ec2] && (ec2 === myNext || myT[ec2])) { dangerHit = true; break; }
                }
            }
        }
        if (dangerHit) break;
    }
    if (!dangerHit) return mv;
    let bestAlt = -1, bestAltSc = -1e9;
    for (let alt = 0; alt < 4; alt++) {
        if (alt === d1 || alt === rv) continue;
        const ax = hx + DX[alt], ay = hy + DY[alt];
        if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
        const cAlt = ay * W + ax;
        if (blk[cAlt] || myT[cAlt] || deadEnd[cAlt] || ec[cAlt]) continue;
        let hit = false;
        for (let ed = 0; ed < 4; ed++) {
            if (ed === enRev) continue;
            const ex1 = nearEn.x + DX[ed], ey1 = nearEn.y + DY[ed];
            if (ex1 === ax && ey1 === ay) { hit = true; break; }
        }
        if (hit) continue;
        const sc = (own[cAlt] === meIdx ? 50 : 0) - dH[cAlt] * 2 + dg[cAlt];
        if (sc > bestAltSc) { bestAltSc = sc; bestAlt = alt; }
    }
    return bestAlt >= 0 ? [bestAlt] : mv;
}
function choose(stop) {
    planEndOut = -1;
    if (remaining <= 0) return null;
    const home0 = own[hc] === meIdx;
    const forceHome = tlen > 0 && rootDl <= 3;
    const inHomeBoost = wingN > 0 && tlen === 0 && home0;
    const inHomePost = MEM.post > 0 && tlen === 0 && home0;
    const memDir = MEM.dir;
    const hasWing = wingN > 0;
    const foeStunned = enemies.some((e) => e.dl > 0);
    let nearCluster = false, nearLonely2x2 = false;
    const itemMeta = [];
    for (let i = 0; i < itemList.length; i++) {
        const a = itemList[i];
        let mates = 0;
        for (let j = 0; j < itemList.length; j++) {
            if (i === j) continue;
            const b = itemList[j];
            let md = 999;
            for (const [x1, y1] of a.coords) for (const [x2, y2] of b.coords) md = Math.min(md, Math.abs(x1 - x2) + Math.abs(y1 - y2));
            if (md <= SNATCH_CLUSTER_R) mates++;
        }
        const isCluster = mates >= 1;
        let minSt = 999;
        for (const p of a.cells) minSt = Math.min(minSt, td[p]);
        if (minSt <= SNATCH_DIST) {
            if (isCluster) nearCluster = true;
            else if (a.is2x2) nearLonely2x2 = true;
        }
        itemMeta.push([isCluster, a.is2x2]);
    }
    if (tlen === 0 && home0 && !forceHome && dg[hc] > 2 && !coll[hc]) {
        for (let i = 0; i < itemList.length; i++) {
            const a = itemList[i];
            if (a.spawn < 1 || a.spawn > AMBUSH_WAIT || a.v < 7) continue;
            for (let z = 0; z < a.cells.length; z++) {
                const p = a.cells[z];
                if (own[p] !== meIdx && dH[p] > 1) continue;
                if (turns(td[p], wingN) < a.spawn && dg[p] > a.spawn) return null;
            }
        }
    }
    let itemChoice = null;
    const skipRace = (wingN > 0 && wingN < BOOST_MIN_LEFT && !foeStunned && tlen === 0 && !nearCluster && !nearLonely2x2);
    if (!forceHome && !skipRace) {
        const cands = [];
        for (let i = 0; i < itemList.length; i++) {
            const a = itemList[i];
            const [isCluster] = itemMeta[i];
            for (const p of a.cells) {
                if (inHomeBoost && own[p] === meIdx) continue;
                const st2 = td[p];
                if (st2 >= 999 || st2 > itemSteps) continue;
                if (turtle && dH[p] > P.turtleReach) continue;
                const arr = Math.max(1, a.spawn, turns(st2, wingN));
                const foe = dg[p];
                const dl = a.kind === 'saber' ? saberDelay : 0;
                if (!((arr < foe) || ((a.kind === 'wing' || a.kind === 'hourglass') && arr <= foe)) || arr + dl > remaining) continue;
                let v = a.v;
                if (a.kind === 'wing' && wingN >= arr + 4) v *= 0.45;
                if (a.kind === 'wing' && dF[p] <= 4) v *= P.wingComboMul;
                if (tlen === 0 && home0 && a.kind !== 'bomb' && a.spawn >= 1 && a.spawn <= P.ambushSpawn && st2 <= P.ambushDist) v *= P.ambushMul;
                if (hasWing) {
                    v *= own[p] !== meIdx ? BOOST_OUT_BONUS : BOOST_IN_PENALTY;
                    v *= arr <= wingN ? BOOST_IN_WINDOW : BOOST_LATE_PENALTY;
                }
                if (st2 <= SNATCH_DIST) {
                    if (a.is2x2) v *= SNATCH_2X2_BONUS;
                    if (isCluster) v *= SNATCH_CLUSTER_BONUS;
                }
                if (st2 <= SNATCH_DIST + 2) {
                    if (a.kind === 'wing' && nearCluster) v *= SNATCH_WING_BONUS;
                    if (a.kind === 'hourglass' && nearLonely2x2) v *= SNATCH_FREEZE_BONUS;
                }
                cands.push([v / (2 + arr * 0.85), a.kind, a.spawn, p, st2, foe, v, a.id]);
            }
        }
        cands.sort((a, b) => b[0] - a[0]);
        const seenIt = new Set(), sel = [];
        for (const c of cands) {
            if (seenIt.has(c[7])) continue;
            seenIt.add(c[7]);
            sel.push(c);
            if (sel.length === 6) break;
        }
        const tStop = Math.min(stop - 7, performance.now() + 11);
        for (const cnd of sel) {
            if (performance.now() >= tStop) break;
            const r = routeItem(cnd, tStop);
            if (r && (!itemChoice || r[0] > itemChoice[0])) itemChoice = r;
        }
    }
    const _bw = roam.bw + (frozen ? FREEZE_BW : 0);
    const _cntW = roam.cntW;
    const _backW = roam.backW;
    const _clBonus = roam.clBonus;
    const _pullSc = roam.pullSc;
    const mdCap = (opening ? roam.depOpen : roam.depLate) + (frozen ? FREEZE_DEPTH : 0);
    let maxDepth = Math.min(mdCap + Math.min(wingN, remaining), remaining + Math.min(wingN, remaining));
    if (forceHome) maxDepth = Math.min(maxDepth, 12);
    if (turtle && tlen === 0) maxDepth = Math.min(maxDepth, 2 * P.turtleReach + 8);
    const searchStop = stop - 6;
    const pullBoost = ((hasWing || foeStunned) ? 1.45 : 1.0) * (longMask ? 1.25 : 1.0);
    const pruneAdd = tlen === 0 ? (turtle ? P.turtleMargin - 1 : safetyAdd) : 0;
    const closeMin = tlen === 0 ? (turtle ? P.turtleMargin : 1 + safetyAdd) : 1;
    const scoreShift = tlen === 0 ? safetyAdd : 0;
    let cnt = 1, cur = bufA, nxt = bufB;
    cur.length = 0; cur.push(0);
    nCl = 0;
    nPos[0] = hc; nPar[0] = -1; nDir[0] = hd; nRoot[0] = -1; nSec[0] = -1;
    nDep[0] = 0; nTL[0] = tlen; nTn[0] = 0; nMk[0] = 0; nDead[0] = 0;
    nDl[0] = rootDl; nSl[0] = 999; nRw[0] = 0;
    bX0[0] = tbox[0]; bX1[0] = tbox[1]; bY0[0] = tbox[2]; bY1[0] = tbox[3];
    let bestScore = -0.15, bestMove = null, bestN = -1, planSc = -1e9, planMove = null, planN = -1;
    const planOK = tlen > 0 && MEM.planTurn === turnN - 1 && MEM.planExp === hc;
    const exits = [];
    const startOrd = defaultStartOrder();
    for (let dep = 1; dep <= maxDepth && cur.length; dep++) {
        if (performance.now() >= searchStop) break;
        nxt.length = 0; vkS++;
        const when = turns(dep, wingN);
        for (let ci = 0; ci < cur.length; ci++) {
            if ((ci & 7) === 0 && performance.now() >= searchStop) { dep = maxDepth + 1; break; }
            const i = cur[ci];
            if (nDead[i]) continue;
            const p = nPos[i], x = p % W, y = (p / W) | 0, h0 = nDir[i], prevH = nPar[i] >= 0 ? nDir[nPar[i]] : -1;
            const opp = h0 >= 0 ? (h0 + 2) & 3 : -1;
            const nk = h0 >= 0 ? 3 : 4;
            for (let k = 0; k < nk; k++) {
                const d = h0 >= 0 ? ORDD[h0 * 3 + k] : startOrd[k];
                if (d === opp) continue;
                const nx = x + DX[d], ny = y + DY[d];
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const s = ny * W + nx;
                if (blk[s] || myT[s] || deadEnd[s]) continue;
                if (when === 1 && (ec[s] || coll[s])) continue;
                const home = own[s] === meIdx;
                if (!home) {
                    if (turtle && tlen === 0 && dH[s] > P.turtleReach) continue;
                    let hit = false;
                    for (let a = i; a >= 0; a = nPar[a]) if (nPos[a] === s) { hit = true; break; }
                    if (hit) continue;
                    if (!hasExitCell(i, s, d)) continue;
                    if (P.escapeMin > 0 && !escapeOK(i, s, P.escapeMin)) continue;
                }
                if (cnt >= MAXN - 1) break;
                let rw = nRw[i], mk = nMk[i];
                const tg = enT[s] & ~mk;
                if (tg) {
                    const hm = ((attack && (tg & leaderBit)) ? P.huntMul : 1) * ((tg & longMask) ? P.tailHuntMul : 1);
                    rw += breakB * 0.8 * hm / (when * Math.sqrt(when)); mk |= tg;
                }
                const isTurn = h0 >= 0 && d !== h0;
                const zz = isZigzag(h0, d, prevH);
                const hasIt = Boolean(itCell[s]);
                const hasEnT = Boolean(enT[s]);
                if (isTurn) {
                    rw -= 0.18;
                    if (zz && !hasIt && !hasEnT) rw -= 0.72;
                }
                if (hasIt) {
                    for (const it of itCell[s]) {
                        if (it.kind === 'saber' && when + saberDelay > remaining) continue;
                        if (it.spawn <= when) {
                            let dup = false;
                            for (let a = i; a >= 0; a = nPar[a]) {
                                const arr2 = itCell[nPos[a]];
                                if (arr2 && arr2.some((z) => z.id === it.id)) { dup = true; break; }
                            }
                            if (!dup) rw += it.v * ITEM_PATH_MUL / (1 + 0.7 * (when - 1));
                        }
                    }
                }
                if (!home && P.trailPosW) rw += P.trailPosW * posF[s];
                let ncnt = nTL[i], ndl = nDl[i], nsl = nSl[i];
                let a0 = bX0[i], a1 = bX1[i], b0 = bY0[i], b1 = bY1[i];
                if (!home) {
                    ncnt++;
                    if (ncnt > effTrail) continue;
                    if (nx < a0) a0 = nx; if (nx > a1) a1 = nx; if (ny < b0) b0 = ny; if (ny > b1) b1 = ny;
                    if (dg[s] < ndl) ndl = dg[s];
                    if (slr[ny] < nsl) nsl = slr[ny];
                    if (ndl <= when + pruneAdd) continue;
                } else if (ncnt > 0 && nsl <= when) continue;
                const n = cnt++;
                nPos[n] = s; nPar[n] = i; nDir[n] = d;
                nRoot[n] = when === 1 && nRoot[i] < 0 ? d : (i === 0 ? d : nRoot[i]);
                nSec[n] = (wingN > 0 && when === 1 && i > 0) ? d : nSec[i];
                nDep[n] = dep; nDead[n] = 0;
                nTL[n] = ncnt; nTn[n] = nTn[i] + (isTurn ? 1 : 0); nMk[n] = mk; nDl[n] = ndl; nSl[n] = nsl; nRw[n] = rw;
                bX0[n] = a0; bX1[n] = a1; bY0[n] = b0; bY1[n] = b1;
                if (dep === 1) exits.push([s, d, rw]);
                if (home && ncnt > 0) {
                    const margin = ndl - when;
                    const wb = Math.max(0, a1 - a0 - 1), hb = Math.max(0, b1 - b0 - 1);
                    const interior = Math.min((wb * hb) >> 1, ((ncnt * ncnt) / 5) | 0);
                    const narrow = ncnt >= 4 && Math.min(a1 - a0, b1 - b0) <= 1;
                    nSc[n] = closeScore(ncnt + interior, 0, rw, when, margin - scoreShift, forceHome, nTn[n], narrow, ncnt);
                    if (nCl < 1024) clN[nCl++] = n;
                    continue;
                }
                let pri;
                if (ncnt === 0) {
                    const fr = dF[s];
                    if (inHomeBoost) {
                        if (fr > dF[hc]) { cnt--; continue; }
                        pri = rw * 0.1 + 2.0 - 2.0 * Math.min(fr, 24);
                    } else {
                        const dt = hasTargetField ? dT[s] : 999;
                        const dc = hasCenterField ? dC[s] : 999;
                        const walkPen = inHomePost ? 0.14 : 0.08;
                        if (fr < 999) {
                            let sc = (0.55 + rw) / (1 + when) - walkPen * fr;
                            if (dt < 999 && !inHomePost) sc += 0.28 / (1 + dt);
                            if (dc < 999) sc += (rush ? SSS_W : 0.35) * 0.85 / (1 + 0.3 * dc);
                            sc += P.homePosW * posF[s];
                            if (memDir >= 0 && nRoot[n] === memDir) sc += 0.18;
                            if (sc > bestScore) {
                                bestScore = sc; bestN = -1;
                                bestMove = nSec[n] >= 0 ? [nRoot[n], nSec[n]] : [nRoot[n]];
                            }
                        }
                        const g = inHomePost ? fr : (dt < 999 || dc < 999 ? Math.min(dt, dc) : fr);
                        pri = rw + 1.4 - 0.55 * Math.min(g, 24) - (inHomePost ? 0.35 : 0.15) * Math.min(fr, 12) + P.homePosW * posF[s];
                        if (dc < 999) pri += (rush ? SSS_W : 0.35) * 1.4 / (1 + 0.35 * dc);
                    }
                } else {
                    const back = dH[s];
                    if (back >= 999 || turns(dep + back, wingN) > remaining) { cnt--; continue; }
                    const margin = ndl - turns(dep + back, wingN) - scoreShift;
                    const dt = (hasTargetField && margin >= 4) ? dT[s] : 999;
                    const pull = dt < 999 ? _pullSc * pullBoost * 0.9 / (1 + dt) : 0;
                    const spanW = a1 - a0, spanH = b1 - b0;
                    const boxBonus = (spanW >= 2 && spanH >= 2) ? 0.45 : 0;
                    pri = ncnt * _cntW + boxBonus + rw * 0.4 + pull - _backW * back - 1.7 * Math.max(0, 2 - margin) + P.frontPosW * posF[s];
                    if (ncnt >= 5 && Math.min(spanW, spanH) <= 1 && margin >= 3 && rw <= 1.0) pri -= 1.35;
                    if (hasCenterField && margin >= 3 && dC[s] < 999) {
                        pri += (rush ? SSS_W : 0.35) * 2.2 / (1 + 0.3 * dC[s]);
                    }
                }
                const key = ((s * 4 + d) * 5 + (nRoot[n] + 1)) * 2 + (ncnt > 0 ? 1 : 0);
                nSc[n] = pri;
                if (key < VK_CAP && vks[key] === vkS) {
                    const o = vkn[key];
                    if (nSc[o] >= pri) { cnt--; continue; }
                    nDead[o] = 1;
                }
                if (key < VK_CAP) { vks[key] = vkS; vkn[key] = n; }
                nxt.push(n);
            }
        }
        if (!nxt.length) break;
        let w = 0;
        for (let z = 0; z < nxt.length; z++) if (!nDead[nxt[z]]) nxt[w++] = nxt[z];
        nxt.length = w;
        nxt.sort(byNSc);
        if (w > _bw) nxt.length = _bw;
        const tmp = cur; cur = nxt; nxt = tmp;
    }
    if (nCl > 0) {
        const idx = Array.from(clN.subarray(0, nCl)).sort((a, b) => nSc[b] - nSc[a]);
        const out = [0, 0, 0, 0];
        for (let i = 0; i < Math.min(45, idx.length); i++) {
            if (i >= 1 && performance.now() >= stop) break;
            const n = idx[i], when = turns(nDep[n], wingN);
            captureNode(n, out);
            const gain = out[0], stolen = out[1], tcnt = out[2];
            const narrow = tcnt >= 4 && gain <= tcnt + 1;
            let sc = closeScore(gain, stolen, nRw[n], when, nDl[n] - when - scoreShift, forceHome, nTn[n], narrow, tcnt);
            const firstLen = nSec[n] >= 0 ? 2 : 1;
            if (gain > 0) sc += 0.3 * Math.min(2.0, gain / firstLen);
            sc += _clBonus * Math.min(gain, 40) * 0.01;
            if (P.terrPosW) sc += terrBonus(gain, out[3]);
            if (hasCenterField) {
                let minDc = 999;
                for (let a = n; a >= 0; a = nPar[a]) if (own[nPos[a]] !== meIdx && dC[nPos[a]] < minDc) minDc = dC[nPos[a]];
                if (minDc < startCenterDist) {
                    const wC = rush ? SSS_W : 0.35;
                    sc += wC * (1.8 * (startCenterDist - minDc) / Math.max(1, when) + 1.0 / (1 + 0.25 * minDc));
                }
            }
            if (memDir >= 0 && nRoot[n] === memDir) sc += 0.18;
            const okM = nDl[n] - when >= closeMin || forceHome;
            if (okM && sc > bestScore) {
                bestScore = sc; bestN = n;
                bestMove = nSec[n] >= 0 ? [nRoot[n], nSec[n]] : [nRoot[n]];
            }
            if (planOK && okM && nPos[n] === MEM.planEnd && sc > planSc) {
                planSc = sc; planN = n;
                planMove = nSec[n] >= 0 ? [nRoot[n], nSec[n]] : [nRoot[n]];
            }
        }
        if (planMove && planSc >= (bestScore > 0 ? PLAN_KEEP * bestScore : bestScore)) { bestScore = planSc; bestMove = planMove; bestN = planN; }
    }
    if (itemChoice && (itemChoice[0] * ITEM_BIAS[phase] > bestScore || itemChoice[2] <= GRAB_STEPS)) return tacticalDuelCheck(itemChoice[1], stop + 2);
    if (bestMove) { planEndOut = bestN >= 0 ? nPos[bestN] : -1; return tacticalDuelCheck(bestMove, stop + 2); }
    if (inHomeBoost && cur.length) {
        const outNodes = cur.filter((n) => nTL[n] > 0 && nRoot[n] >= 0);
        if (outNodes.length) {
            outNodes.sort((a, b) => (nDl[b] - nDl[a]) || (nRw[b] - nRw[a]));
            const bn = outNodes[0];
            return nSec[bn] >= 0 ? [nRoot[bn], nSec[bn]] : [nRoot[bn]];
        }
    }
    if (remaining === 1) {
        const prof = exits.filter((e) => e[2] > 0).sort((a, b) => b[2] - a[2]);
        return prof.length ? [prof[0][1]] : null;
    }
    if (tlen > 0) {
        const em = emergency(stop + 5);
        if (em) return em;
        const legalExits = exits.filter((e) => !coll[e[0]]).sort((a, b) => (dH[a[0]] - dH[b[0]]) || (dg[b[0]] - dg[a[0]]));
        if (legalExits.length) return [legalExits[0][1]];
    }
    if (exits.length) {
        exits.sort((a, b) => tlen === 0
            ? ((dF[a[0]] - dF[b[0]]) || (dg[b[0]] - dg[a[0]]))
            : ((dH[a[0]] - dH[b[0]]) || (dg[b[0]] - dg[a[0]])));
        return [exits[0][1]];
    }
    for (let d = 0; d < 4; d++) {
        if (d === rv) continue;
        const nx = hx + DX[d], ny = hy + DY[d];
        if (nx >= 0 && ny >= 0 && nx < W && ny < H && !blk[ny * W + nx] && !myT[ny * W + nx]) return [d];
    }
    return null;
}
function decide(state) {
    try { return decideInner(state); } catch (e) { MEM.dir = -1; MEM.planTurn = -9; return null; }
}
function decideInner(state) {
    const me = (state.players || []).find((p) => p.playerId === ME);
    if (!me || me.stun > 0 || me.freeze > 0) { MEM.dir = -1; MEM.planTurn = -9; return null; }
    const stop = performance.now() + BUDGET_MS;
    build(state, me, stop - 14);
    if (MEM.game !== GAME) { MEM.game = GAME; MEM.dir = -1; MEM.pw = 0; MEM.post = 0; MEM.planTurn = -9; }
    if (MEM.pw > 0 && wingN === 0) MEM.post = POST_BOOST_TURNS;
    else if (MEM.post > 0) MEM.post = tlen > 0 ? 0 : MEM.post - 1;
    MEM.pw = wingN;
    if (tlen === 0) MEM.dir = -1;
    const mv = choose(stop);
    if (!mv || !mv.length) { MEM.dir = -1; MEM.planTurn = -9; return null; }
    MEM.dir = mv[0];
    const two = mv.length >= 2 && wingN > 0 && !slashKills(hc, mv) && mv[1] !== ((mv[0] + 2) & 3);
    let px = hx + DX[mv[0]], py = hy + DY[mv[0]];
    if (two) { px += DX[mv[1]]; py += DY[mv[1]]; }
    if (planEndOut >= 0 && px >= 0 && py >= 0 && px < W && py < H) { MEM.planEnd = planEndOut; MEM.planExp = py * W + px; MEM.planTurn = turnN; }
    else MEM.planTurn = -9;
    return two ? [DN[mv[0]], DN[mv[1]]] : [DN[mv[0]]];
}
function warm() {
    const w = 32, h = 32, rows = [];
    for (let y = 0; y < h; y++) rows.push(Array.from({ length: w }, (_, x) => (Math.abs(x - 6) < 2 && Math.abs(y - 6) < 2 ? '0' : '.')).join(''));
    const st = {
        width: w, height: h, turn: 5, config: { maxTurns: 300 }, owner: rows, obstacles: [{ x: 16, y: 16, w: 2, h: 2 }],
        items: [{ type: 'bomb', x: 10, y: 6 }, { type: 'wing', x: 8, y: 10 }], players: [
            { playerId: ME, index: 0, x: 6, y: 6, wing: 0, trail: [] },
            { playerId: 'e1', index: 1, x: 25, y: 25, trail: [] }, { playerId: 'e2', index: 2, x: 25, y: 6, trail: [] }],
    };
    const warmTurns = [5, 100, 220, 288];
    for (let i = 0; i < 48; i++) { st.turn = warmTurns[i & 3]; st.players[0].wing = i % 3 === 0 ? 2 : 0; decide(st); }
    MEM.dir = -1; MEM.pw = 0; MEM.post = 0; MEM.game = null; MEM.planTurn = -9;
}
async function main() {
    console.log('Bot V10 (3 giai doan) bat dau', ME, GAME, STAGE);
    try { warm(); } catch (e) { console.log('warm loi:', e.message); }
    let lastTurn = -1;
    for (; ;) {
        try {
            const status = await get('/status');
            if (status.status === 'finished') {
                console.log('Tran da ket thuc o luot', status.currentTurn);
                return;
            }
            if (status.status === 'playing' && status.currentTurn !== lastTurn) {
                lastTurn = status.currentTurn;
                const state = await get('/state');
                const t = performance.now();
                const mv = decide(state);
                const ms = (performance.now() - t).toFixed(1);
                if (mv) {
                    if (mv.length === 2) {
                        const st = await act('move', { directions: mv }, true);
                        if (st >= 400) await act('move', { direction: mv[0] });
                    } else await act('move', { direction: mv[0] });
                    console.log('Luot', lastTurn + 1, '[GD' + phase + (turtle ? ' rua' : attack ? ' san' : defendTop ? ' thu' : '') + ' #' + myRank + ']', 'di', mv.join('+'), '(' + ms + 'ms)');
                }
            }
            await sleep(Math.min(200, Math.max(15, Math.floor((status.tickInterval || 500) / 8))));
        } catch (err) {
            console.log('Loi:', err.message);
            await sleep(250);
        }
    }
}
main();