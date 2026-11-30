// Bot "Hành trình chinh phục đại dương" (JavaScript, Node 22, chỉ thư viện chuẩn)
// Hệ thống tự đặt các biến môi trường: API_URL, GAME_ID, PLAYER_ID, PLAYER_TOKEN.
//
// Mỗi lượt: đọc state -> BFS "thời gian tới" của đối thủ -> sinh nhiều kế hoạch
// (vòng chữ nhật / săn đường vẽ / nhặt vật phẩm / về nhà) -> loại kế hoạch không an toàn
// (slack) -> chấm điểm (ô chiếm + thưởng) / số lượt -> gửi bước đầu của kế hoạch tốt nhất.
// get / act / main giữ như code mẫu; khối lượt mới trong main đã sửa theo mục 7.3.

const API = process.env.API_URL;
const GAME = process.env.GAME_ID;
const ME = process.env.PLAYER_ID;
const TOKEN = process.env.PLAYER_TOKEN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path) {
  const res = await fetch(API + '/game/' + GAME + path);
  if (!res.ok) throw new Error('GET ' + path + ' trả về ' + res.status);
  return res.json();
}

async function act(action, body) {
  const res = await fetch(API + '/game/' + GAME + '/player/' + ME + '/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-player-token': TOKEN },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) console.log('Lệnh', action, 'bị từ chối:', res.status, await res.text());
}

// ============================================================================
// 1. CHỌN BẢN – chỉ cần đổi dòng PROFILE
//   'antoan'    : An toàn – vòng nhỏ, gần như không bị cắt        (mục 6.1)
//   'canbang'   : Cân bằng – vòng vừa, săn khi chắc thắng          (mục 6.2)
//   'tancong'   : Tấn công – vòng lớn, cướp đất, săn xa            (mục 6.3)
//   'tudong'    : Tự động – tự đổi 3 kiểu trên theo điểm số        (mục 6.4)
//   '3giaidoan' : Vẽ ô -> Săn item -> Bảo toàn (chiến thuật coach cho trận 500 lượt)
// ============================================================================
const PROFILE = 'tancong';

// Bộ tham số (mục 6 tài liệu coach + phần vật phẩm)
//  maxOut/maxSide: kích thước vòng tối đa   margin: khoảng dư an toàn (lượt)
//  wEnemy: trọng số ô đối thủ               huntR: bán kính săn đường vẽ   cutVal: giá trị 1 lần cắt
//  itemK: hệ số giá trị vật phẩm            itemR: bán kính nhặt            trip: đi đường riêng tới item tối đa
//  avoidAdj: né ô đối thủ có thể bước vào   invade: thưởng thêm khi cắt tàu đang vẽ vào đất mình
const MODES = {
  safe:     { maxOut: 5,  maxSide: 8,  margin: 3, wEnemy: 1.3, huntR: 2,  cutVal: 12, itemK: 0.8, itemR: 6,  trip: 6,  avoidAdj: true,  invade: 8 },
  balanced: { maxOut: 8,  maxSide: 10, margin: 2, wEnemy: 1.8, huntR: 7,  cutVal: 16, itemK: 1.0, itemR: 12, trip: 12, avoidAdj: true,  invade: 8 },
  attack:   { maxOut: 11, maxSide: 13, margin: 1, wEnemy: 2.6, huntR: 14, cutVal: 22, itemK: 1.4, itemR: 20, trip: 20, avoidAdj: false, invade: 8 },
  // 3 giai đoạn
  ve:       { maxOut: 10, maxSide: 12, margin: 2, wEnemy: 1.8, huntR: 6,  cutVal: 16, itemK: 1.0, itemR: 12, trip: 10, avoidAdj: true,  invade: 8 },
  item:     { maxOut: 8,  maxSide: 10, margin: 2, wEnemy: 1.8, huntR: 7,  cutVal: 16, itemK: 1.5, itemR: 15, trip: 15, avoidAdj: true,  invade: 10 },
  giu:      { maxOut: 6,  maxSide: 10, margin: 3, wEnemy: 1.5, huntR: 10, cutVal: 20, itemK: 1.3, itemR: 10, trip: 10, avoidAdj: true,  invade: 20 },
};
// Mốc 3 giai đoạn, tính theo tỉ lệ trận (500 lượt: 100 / 300)
const PHASE1_END = 0.2;     // hết giai đoạn vẽ ô (sớm hơn nếu vật phẩm đã xuất hiện, nhưng không trước 0.1)
const PHASE2_END = 0.6;     // bắt đầu bảo toàn
const LEAD_ITEM_BOOST = 1.3; // đang dẫn đầu ở giai đoạn săn item: item quý hơn (bom nhắm vào đội dẫn đầu)

const KEEP_RATIO = 0.85;     // giữ kế hoạch cũ nếu đạt >= 85% kế hoạch mới tốt nhất
const TIME_FRACTION = 0.3;   // dùng tối đa 30% tickInterval để tìm kế hoạch
const MAX_STARTS = 8;        // số điểm xuất phát trên mép lãnh thổ được thử
const OUT_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12];
const SIDE_STEPS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 14];
const ITEM_EXTRA_MARGIN = 1; // đi nhặt item phải an toàn hơn kế hoạch thường 1 lượt
const LOG = true;

// Hướng: 0 up, 1 down, 2 left, 3 right
const DN = ['up', 'down', 'left', 'right'];
const DX = [0, 0, -1, 1];
const DY = [-1, 1, 0, 0];
const OPP = [1, 0, 3, 2];
const PERP = [[2, 3], [2, 3], [0, 1], [0, 1]];
const DIDX = { up: 0, down: 1, left: 2, right: 3 };
const INF = 1e9;
let TICK = 500;

const mem = { expect: -1, dirs: [], turn: 0 };   // biến nhớ duy nhất: kế hoạch cũ + vị trí dự kiến

// Ô kề: NB[c*4+d] = ô kề theo hướng d, -1 nếu ra ngoài. Tính 1 lần cho mỗi kích thước bản đồ
let NBW = 0, NBH = 0, NB = null;
function neighbors(W, H) {
  if (W === NBW && H === NBH) return NB;
  NB = new Int32Array(W * H * 4).fill(-1);
  for (let c = 0; c < W * H; c++) {
    const x = c % W, y = (c / W) | 0;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d], ny = y + DY[d];
      if (nx >= 0 && ny >= 0 && nx < W && ny < H) NB[c * 4 + d] = ny * W + nx;
    }
  }
  NBW = W; NBH = H;
  return NB;
}

// ============================================================================
// 2. CHỌN THAM SỐ THEO BẢN / GIAI ĐOẠN
// ============================================================================
function autoMode(state, me) {      // mục 6.4
  const N = state.width * state.height;
  const maxTurns = (state.config && state.config.maxTurns) || 300;
  const frac = state.turn / maxTurns;
  let best = 0;
  for (const p of state.players) if (p.playerId !== ME) best = Math.max(best, p.score);
  const diff = me.score - best;
  if (frac < 0.12) return 'balanced';
  if (frac > 0.8) return diff > 0 ? 'safe' : (diff < -0.03 * N ? 'attack' : 'balanced');
  if (diff > 0.08 * N) return 'safe';
  if (diff < -0.06 * N) return 'attack';
  return 'balanced';
}

function phaseMode(state, me) {     // 3 giai đoạn
  const N = state.width * state.height;
  const maxTurns = (state.config && state.config.maxTurns) || 300;
  const frac = state.turn / maxTurns;
  const hasItems = (state.items && state.items.length) || (state.upcomingItems && state.upcomingItems.length);
  let best = 0;
  for (const p of state.players) if (p.playerId !== ME) best = Math.max(best, p.score);
  const diff = me.score - best;
  if (frac >= PHASE2_END) return diff > 0 ? 'giu' : 'balanced';   // đang dẫn: giữ; đang thua: vẫn phải chiếm thêm
  if (frac < PHASE1_END && !(hasItems && frac >= 0.1)) return 've';
  return 'item';
}

function chooseMode(state, me) {
  switch (PROFILE) {
    case 'antoan': return 'safe';
    case 'canbang': return 'balanced';
    case 'tancong': return 'attack';
    case 'tudong': return autoMode(state, me);
    default: return phaseMode(state, me);
  }
}

// ============================================================================
// 3. GIÁ TRỊ VẬT PHẨM (quy ra số ô) = lợi cho mình + thiệt hại tránh được nếu đối thủ nhặt
// ============================================================================
function itemGain(t, state, me, enemies, leaderArea) {
  const W = state.width;
  const rows = (state.rules && state.rules.saberRows) || 2;
  if (t === 'saber') return 0.8 * rows * W;
  if (t === 'megabomb') {
    let s = 0; for (const p of enemies) s += p.area;
    const avg = enemies.length ? s / enemies.length : 0;
    return 0.5 * enemies.length * Math.min(avg, 25);
  }
  if (t === 'hourglass') return leaderArea > me.area ? 25 : 15;
  if (t === 'bomb') return 0.6 * Math.min(leaderArea, 16);
  if (t === 'wing') return 9;
  return 3;
}
function itemDenial(t, state, me, leaderArea) {
  const a = me.area;
  const rows = (state.rules && state.rules.saberRows) || 2;
  if (t === 'bomb') return a >= leaderArea ? 0.8 * Math.min(a, 16) : 0.2 * Math.min(a, 16);
  if (t === 'megabomb') return 0.8 * Math.min(a, 25);
  if (t === 'hourglass') {
    const areas = state.players.map((p) => p.area).sort((x, y) => y - x);
    return a >= (areas[1] || 0) ? 12 : 4;
  }
  if (t === 'saber') return 0.3 * rows * state.width;
  return 3;
}

// ============================================================================
// 4. HÀM decide – luôn tự bắt lỗi: lỗi thì đứng yên chứ không làm sập bot
// ============================================================================
function decide(state) {
  const t0 = performance.now();
  try {
    return decideInner(state, t0);
  } catch (err) {
    console.log('Lỗi decide:', err && err.stack ? err.stack.split('\n').slice(0, 2).join(' | ') : err);
    return null;
  }
}

function decideInner(state, t0) {
  const W = state.width, H = state.height, N = W * H;
  const nb = neighbors(W, H);
  const me = state.players.find((p) => p.playerId === ME);
  if (!me || me.stun > 0 || me.freeze > 0) { mem.expect = -1; return null; }

  const rules = state.rules || {};
  const maxTrail = rules.maxTrail || 120;
  const turn = state.turn;
  const maxTurns = (state.config && state.config.maxTurns) || 300;
  const remaining = maxTurns - turn;
  const budget = TIME_FRACTION * TICK;
  const mode = chooseMode(state, me);
  const P = Object.assign({}, MODES[mode]);
  mem.turn = turn + 1;

  // ---------- Đọc bản đồ thành mảng 1 chiều (ô = y*W + x) ----------
  const mine = String(me.index);
  const own = new Uint8Array(N);
  const team = new Int8Array(N).fill(-1);       // chỉ số đội đối thủ sở hữu ô, -1 nếu trống/của mình
  for (let y = 0; y < H; y++) {
    const row = state.owner[y], b = y * W;
    for (let x = 0; x < W; x++) {
      const ch = row[x];
      if (ch === mine) own[b + x] = 1;
      else if (ch !== '.') team[b + x] = ch.charCodeAt(0) - 48;
    }
  }
  const blocked = new Uint8Array(N);
  for (const o of state.obstacles || []) blocked[o.y * W + o.x] = 1;

  const pos = me.y * W + me.x;
  const last = me.lastDir in DIDX ? DIDX[me.lastDir] : -1;
  const myTrail = me.trail.map(([x, y]) => y * W + x);
  const tset = new Uint8Array(N);
  for (const c of myTrail) tset[c] = 1;
  const outside = myTrail.length > 0;

  // ---------- Đối thủ: bản đồ thời gian tới, thời điểm khép vòng ----------
  const enemies = state.players.filter((p) => p.playerId !== ME);
  const enemyT = new Int32Array(N).fill(INF);
  const ship = new Uint8Array(N);
  const forbid1 = new Uint8Array(N);
  const enemyTrail = new Int32Array(N).fill(-1);   // ô -> thời điểm đối thủ đó khép vòng
  const invading = new Uint8Array(N);              // ô đường vẽ của tàu đang vẽ sát/vào đất mình
  let leader = null;
  for (const e of enemies) if (!leader || e.score > leader.score) leader = e;
  const leaderIdx = leader ? leader.index : -1;
  let leaderArea = 0;
  for (const e of enemies) leaderArea = Math.max(leaderArea, e.area);
  let bestOther = 0;
  for (const e of enemies) bestOther = Math.max(bestOther, e.score);
  const leading = me.score >= bestOther;
  if (mode === 'item' && leading) P.itemK *= LEAD_ITEM_BOOST;

  const dist = new Int32Array(N);
  for (const e of enemies) {
    const ec = e.y * W + e.x;
    ship[ec] = 1; forbid1[ec] = 1;
    const delay = (e.stun || 0) + (e.freeze || 0);
    const wing = e.wing || 0;
    if (delay === 0 && P.avoidAdj) for (let d = 0; d < 4; d++) { const n = nb[ec * 4 + d]; if (n >= 0) forbid1[n] = 1; }
    bfsDist(ec, nb, blocked, null, N, dist);
    for (let c = 0; c < N; c++) {
      let d = dist[c];
      if (d >= INF) continue;
      if (wing > 0) d = d <= 2 * wing ? (d + 1) >> 1 : wing + (d - 2 * wing);
      const t = d + delay;
      if (t < enemyT[c]) enemyT[c] = t;
    }
    if (e.trail && e.trail.length) {
      const etr = new Uint8Array(N);
      let inv = false;
      for (const [tx, ty] of e.trail) {
        const c = ty * W + tx; etr[c] = 1;
        if (own[c]) inv = true;
        for (let d = 0; d < 4 && !inv; d++) { const n = nb[c * 4 + d]; if (n >= 0 && own[n]) inv = true; }
      }
      const close = bfsToTeam(ec, nb, blocked, etr, state.owner, String(e.index), W, N) + delay;
      for (const [tx, ty] of e.trail) {
        const c = ty * W + tx;
        if (c !== ec) { enemyTrail[c] = close; if (inv) invading[c] = 1; }
      }
    }
  }

  // ---------- Cảnh báo đồng minh của đối thủ ----------
  const slashes = (state.pendingSlashes || []).filter((s) => s.by !== ME)
    .map((s) => [s.rows[0], s.rows[s.rows.length - 1], s.turn]);

  // ---------- Vật phẩm: ô -> {giá trị, lượt xuất hiện, id} ----------
  const itemAt = new Map();
  const itemList = [];
  const allItems = (state.items || []).map((i) => [i, 0]).concat((state.upcomingItems || []).map((i) => [i, i.turn || 0]));
  let iid = 0;
  for (const [it, appear] of allItems) {
    const v = (itemGain(it.type, state, me, enemies, leaderArea) + itemDenial(it.type, state, me, leaderArea)) * P.itemK;
    const n = it.type === 'megabomb' || it.type === 'saber' ? 2 : 1;
    const rec = { v, appear, id: iid++, cells: [] };
    for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) {
      const x = it.x + dx, y = it.y + dy;
      if (x < W && y < H) { const c = y * W + x; rec.cells.push(c); itemAt.set(c, rec); }
    }
    itemList.push(rec);
  }

  // ---------- Luật cứng: cắt ngay đường vẽ đối thủ khi chỉ cách 1 bước ----------
  for (let d = 0; d < 4; d++) {
    if (last >= 0 && d === OPP[last]) continue;
    const n = nb[pos * 4 + d];
    if (n < 0 || blocked[n] || tset[n] || ship[n]) continue;
    if (enemyTrail[n] >= 0) return send([d], pos, W, me, mode, 'CẮT', t0);
  }

  // ======================================================================
  // Đánh giá một kế hoạch. Trả về điểm hoặc -1 nếu không hợp lệ / không an toàn.
  // ======================================================================
  const wLeader = P.wEnemy * (mode === 'attack' ? 1.6 : 1.0);
  const nmark = new Int32Array(N); let nstamp = 0;   // đánh dấu đường vẽ dự kiến (tránh tạo Set mới)
  const newTrail = new Int32Array(N);

  function evaluate(dirs, extra) {
    nstamp++;
    let c = pos, ld = last, nt = 0, T = -1, cut = 0, itemBonus = 0;
    const got = [];
    for (let k = 1; k <= dirs.length; k++) {
      const d = dirs[k - 1];
      if (ld >= 0 && d === OPP[ld]) return -1;
      const n = nb[c * 4 + d];
      if (n < 0 || blocked[n] || tset[n] || nmark[n] === nstamp) return -1;
      if (k === 1 && forbid1[n]) return -1;
      c = n; ld = d;
      const rec = itemAt.get(n);
      if (rec && got.indexOf(rec.id) < 0 && k <= P.itemR && turn + k >= rec.appear && k < enemyT[n]) {
        got.push(rec.id); itemBonus += rec.v;
      }
      if (cut === 0 && enemyTrail[n] >= 0 && k < enemyTrail[n] && (k <= P.huntR || invading[n])) {
        cut = P.cutVal + (invading[n] ? P.invade : 0);
      }
      if (own[n]) {
        if (outside || nt > 0) { T = k; break; }
      } else {
        newTrail[nt++] = n; nmark[n] = nstamp;
      }
    }
    if (T < 0) {
      if (outside || nt > 0 || itemBonus <= 0) return -1;
      T = dirs.length;                                   // nhặt item ngay trong lãnh thổ
    }
    if (T > remaining - 1) return -1;                    // phải về trước khi hết trận
    if (myTrail.length + nt >= maxTrail) return -1;
    let m = INF;
    for (const tc of myTrail) if (enemyT[tc] < m) m = enemyT[tc];
    for (let i = 0; i < nt; i++) if (enemyT[newTrail[i]] < m) m = enemyT[newTrail[i]];
    if (m - T < P.margin + (extra || 0)) return -1;      // khoảng dư an toàn (slack)
    for (const [r0, r1, st] of slashes) {                // né hàng sắp bị đồng minh đối thủ quét
      if (st > turn && st <= turn + T) {
        for (const tc of myTrail) { const r = (tc / W) | 0; if (r >= r0 && r <= r1) return -1; }
        for (let i = 0; i < nt; i++) { const r = (newTrail[i] / W) | 0; if (r >= r0 && r <= r1) return -1; }
      }
    }
    const gain = nt + myTrail.length > 0
      ? floodGain(myTrail, newTrail, nt, own, blocked, team, W, H, P.wEnemy, leaderIdx, wLeader)
      : 0;
    return (gain + cut + itemBonus) / T;
  }

  // Đi theo prefix: trả về {c, ld, tr(Set), closed} hoặc null
  function simulatePrefix(prefix) {
    let c = pos, ld = last;
    const tr = new Set();
    for (const d of prefix) {
      if (ld >= 0 && d === OPP[ld]) return null;
      const n = nb[c * 4 + d];
      if (n < 0 || blocked[n] || tset[n] || tr.has(n)) return null;
      c = n; ld = d;
      if (own[n]) { if (outside || tr.size) return { c, ld, tr, closed: true }; }
      else tr.add(n);
    }
    return { c, ld, tr, closed: false };
  }

  // Nối prefix với đường về nhà (thử đi thẳng về trước, sau đó BFS)
  function complete(prefix, straightBack) {
    const r = simulatePrefix(prefix);
    if (!r) return null;
    if (r.closed || (!outside && r.tr.size === 0)) return prefix;
    if (straightBack !== undefined) {
      const seq = [];
      let cc = r.c;
      for (let i = 0; i < W + H; i++) {
        const n = nb[cc * 4 + straightBack];
        if (n < 0 || blocked[n] || tset[n] || r.tr.has(n)) break;
        seq.push(straightBack); cc = n;
        if (own[n]) return prefix.concat(seq);
      }
    }
    const tail = bfsPathHome(r.c, r.ld, nb, blocked, tset, r.tr, own, N);
    return tail ? prefix.concat(tail) : null;
  }

  let best = null, bestScore = -1, nPlans = 0;
  function consider(dirs, extra) {
    if (!dirs || !dirs.length) return;
    nPlans++;
    const s = evaluate(dirs, extra || 0);
    if (s > bestScore) { bestScore = s; best = dirs; }
  }
  const outOfTime = () => performance.now() - t0 > budget;

  // ---------- A: về nhà ngắn nhất ----------
  let home = null;
  if (outside) { home = bfsPathHome(pos, last, nb, blocked, tset, null, own, N); consider(home); }

  // BFS từ tàu mình (tránh đường vẽ mình, vật cản, tàu khác)
  const { dist: dme, par } = bfsTree(pos, last, nb, blocked, tset, ship, N);

  // ---------- B: săn đường vẽ đối thủ (ưu tiên tàu đang vẽ vào đất mình) ----------
  const targets = [];
  for (let c = 0; c < N; c++) {
    if (enemyTrail[c] < 0 || dme[c] >= enemyTrail[c]) continue;
    if (dme[c] <= P.huntR || (invading[c] && dme[c] <= P.huntR + 6)) targets.push(c);
  }
  targets.sort((a, b) => dme[a] - dme[b]);
  for (const c of targets.slice(0, 4)) { const p = rebuild(par, pos, c, nb); if (p) consider(complete(p)); }

  // ---------- D: nhặt vật phẩm / đứng chờ vật phẩm sắp xuất hiện ----------
  let wait = null, waitScore = -1;
  for (const rec of itemList) {
    let c = -1;
    for (const q of rec.cells) if (dme[q] < INF && (c < 0 || dme[q] < dme[c])) c = q;
    if (c < 0) continue;
    const d = dme[c];
    if (d > P.itemR || d >= enemyT[c]) continue;          // quá xa hoặc đối thủ tới trước
    const path = d > 0 ? rebuild(par, pos, c, nb) : [];
    if (!path) continue;
    if (rec.appear && turn + d < rec.appear) {
      // chưa xuất hiện: chỉ đứng chờ nếu đường đi và chỗ chờ đều trong đất mình
      if (!outside && own[c] && pathAllOwn(pos, path, nb, own)) {
        const sc = rec.v / Math.max(1, rec.appear - turn);
        if (sc > waitScore) { waitScore = sc; wait = path; }
      }
      continue;
    }
    if (path.length && d <= P.trip) {
      consider(complete(path), ITEM_EXTRA_MARGIN);
      const ld = path[path.length - 1];
      for (const d2 of PERP[ld]) for (const b of [2, 4, 6]) {   // vòng qua item: vừa nhặt vừa chiếm đất
        if (outOfTime()) break;
        const pre = path.concat(Array(b).fill(d2));
        if (!simulatePrefix(pre)) break;
        consider(complete(pre), ITEM_EXTRA_MARGIN);
      }
    }
  }

  // ---------- C: vòng chữ nhật / kéo dài khi đang ở ngoài ----------
  if (!outside) {
    const starts = borderStarts(pos, last, nb, blocked, own, ship, N, MAX_STARTS);
    outer:
    for (const [spath, sld] of starts) {
      for (let d1 = 0; d1 < 4; d1++) {
        if (sld >= 0 && d1 === OPP[sld]) continue;
        for (const a of OUT_STEPS) {
          if (a > P.maxOut) break;
          if (outOfTime()) break outer;
          const base = spath.concat(Array(a).fill(d1));
          if (!simulatePrefix(base)) break;                  // a lớn hơn cũng hỏng
          for (const d2 of PERP[d1]) for (const b of SIDE_STEPS) {
            if (b > P.maxSide) break;
            const pre = base.concat(Array(b).fill(d2));
            if (!simulatePrefix(pre)) break;
            consider(complete(pre, OPP[d1]));
          }
        }
      }
    }
  } else {
    for (let d1 = 0; d1 < 4; d1++) {
      if (last >= 0 && d1 === OPP[last]) continue;
      for (const a of OUT_STEPS) {
        if (a > P.maxOut || outOfTime()) break;
        const pre = Array(a).fill(d1);
        if (!simulatePrefix(pre)) break;
        consider(complete(pre));
        for (const d2 of PERP[d1]) for (const b of [2, 4]) {
          const p2 = pre.concat(Array(b).fill(d2));
          if (!simulatePrefix(p2)) break;
          consider(complete(p2));
        }
      }
    }
  }

  // ---------- Giữ kế hoạch cũ nếu vẫn tốt ----------
  if (mem.expect === pos && mem.dirs.length) {
    const s = evaluate(mem.dirs, 0);
    if (s >= 0 && (bestScore < 0 || s >= KEEP_RATIO * bestScore)) { bestScore = s; best = mem.dirs; }
  }

  if (wait && waitScore > bestScore) {
    if (!wait.length) { mem.expect = -1; if (LOG) console.log('L' + mem.turn, mode, 'CHỜ ITEM'); return null; }
    return send(wait, pos, W, me, mode, 'TỚI CHỖ CHỜ ITEM', t0);
  }
  if (best) return send(best, pos, W, me, mode, nPlans + 'kh', t0);

  // ---------- Không có kế hoạch an toàn ----------
  if (outside) {
    if (home) return send(home, pos, W, me, mode, 'VỀ GẤP', t0);
    for (let d = 0; d < 4; d++) {
      if (last >= 0 && d === OPP[last]) continue;
      const n = nb[pos * 4 + d];
      if (n >= 0 && !blocked[n] && !tset[n] && !ship[n]) return send([d], pos, W, me, mode, 'KẸT', t0);
    }
  }
  mem.expect = -1;
  return null;                       // trong lãnh thổ: đứng chờ an toàn
}

// Gửi 1 bước (hoặc 2 bước khi có Động cơ tăng tốc) và nhớ phần còn lại
function send(dirs, pos, W, me, mode, note, t0) {
  const k = (me.wing || 0) > 0 && dirs.length >= 2 ? 2 : 1;
  let c = pos;
  for (let i = 0; i < k; i++) c = (((c / W) | 0) + DY[dirs[i]]) * W + (c % W) + DX[dirs[i]];
  mem.expect = c;
  mem.dirs = dirs.slice(k);
  if (LOG) console.log('L' + mem.turn, mode, dirs.slice(0, k).map((d) => DN[d]).join('/'), note,
    Math.round(performance.now() - t0) + 'ms');
  return k === 2 ? [DN[dirs[0]], DN[dirs[1]]] : DN[dirs[0]];
}

// ============================================================================
// 5. THUẬT TOÁN NỀN TẢNG
// ============================================================================
let QBUF = new Int32Array(0);
function queue(N) { if (QBUF.length < N) QBUF = new Int32Array(N); return QBUF; }

// BFS khoảng cách từ src tới mọi ô (tránh vật cản và ô avoid)
function bfsDist(src, nb, blocked, avoid, N, dist) {
  dist.fill(INF);
  const q = queue(N); let h = 0, t = 0;
  dist[src] = 0; q[t++] = src;
  while (h < t) {
    const c = q[h++], nd = dist[c] + 1;
    for (let d = 0; d < 4; d++) {
      const n = nb[c * 4 + d];
      if (n >= 0 && dist[n] === INF && !blocked[n] && !(avoid && avoid[n])) { dist[n] = nd; q[t++] = n; }
    }
  }
  return dist;
}

// Số bước ngắn nhất từ src tới lãnh thổ đội ch (tránh avoid)
function bfsToTeam(src, nb, blocked, avoid, owner, ch, W, N) {
  const seen = new Uint8Array(N);
  const dd = new Int32Array(N);
  const q = new Int32Array(N); let h = 0, t = 0;
  seen[src] = 1; q[t++] = src;
  while (h < t) {
    const c = q[h++];
    for (let d = 0; d < 4; d++) {
      const n = nb[c * 4 + d];
      if (n < 0 || seen[n] || blocked[n] || avoid[n]) continue;
      if (owner[(n / W) | 0][n % W] === ch) return dd[c] + 1;
      seen[n] = 1; dd[n] = dd[c] + 1; q[t++] = n;
    }
  }
  return INF;
}

// Đường ngắn nhất (danh sách hướng) về lãnh thổ; bước đầu không quay đầu
function bfsPathHome(src, ld, nb, blocked, tset, extraAvoid, own, N) {
  const par = new Int32Array(N).fill(-1);
  const pd = new Int8Array(N);
  const q = queue(N); let h = 0, t = 0;
  par[src] = src; q[t++] = src;
  while (h < t) {
    const c = q[h++];
    for (let d = 0; d < 4; d++) {
      if (c === src && ld >= 0 && d === OPP[ld]) continue;
      const n = nb[c * 4 + d];
      if (n < 0 || par[n] >= 0 || blocked[n] || tset[n] || (extraAvoid && extraAvoid.has(n))) continue;
      par[n] = c; pd[n] = d;
      if (own[n]) {
        const path = [];
        let x = n;
        while (x !== src) { path.push(pd[x]); x = par[x]; }
        return path.reverse();
      }
      q[t++] = n;
    }
  }
  return null;
}

// BFS từ tàu mình (tránh đường vẽ mình, vật cản, tàu khác) – dùng để săn và nhặt item
function bfsTree(src, ld, nb, blocked, tset, ship, N) {
  const dist = new Int32Array(N).fill(INF);
  const par = new Int32Array(N).fill(-1);
  const pd = new Int8Array(N);
  const q = queue(N); let h = 0, t = 0;
  dist[src] = 0; q[t++] = src;
  while (h < t) {
    const c = q[h++];
    for (let d = 0; d < 4; d++) {
      if (c === src && ld >= 0 && d === OPP[ld]) continue;
      const n = nb[c * 4 + d];
      if (n < 0 || dist[n] !== INF || blocked[n] || tset[n] || ship[n]) continue;
      dist[n] = dist[c] + 1; par[n] = c; pd[n] = d; q[t++] = n;
    }
  }
  return { dist, par: { par, pd } };
}

function rebuild(tree, src, dst) {
  const path = [];
  let c = dst;
  while (c !== src) {
    if (tree.par[c] < 0) return null;
    path.push(tree.pd[c]); c = tree.par[c];
  }
  return path.reverse();
}

function pathAllOwn(src, path, nb, own) {
  let c = src;
  for (const d of path) { c = nb[c * 4 + d]; if (c < 0 || !own[c]) return false; }
  return true;
}

// Các ô mép lãnh thổ gần tàu nhất (đi bên trong lãnh thổ): [[đường đi, hướng cuối], ...]
function borderStarts(pos, last, nb, blocked, own, ship, N, limit) {
  const par = new Int32Array(N).fill(-1);
  const pd = new Int8Array(N);
  const q = new Int32Array(N); let h = 0, t = 0;
  par[pos] = pos; q[t++] = pos;
  const res = [];
  while (h < t && res.length < limit) {
    const c = q[h++];
    let border = false;
    for (let d = 0; d < 4; d++) { const n = nb[c * 4 + d]; if (n >= 0 && !own[n] && !blocked[n]) border = true; }
    if (border) {
      const path = [];
      let x = c;
      while (x !== pos) { path.push(pd[x]); x = par[x]; }
      path.reverse();
      res.push([path, path.length ? path[path.length - 1] : last]);
    }
    for (let d = 0; d < 4; d++) {
      if (c === pos && last >= 0 && d === OPP[last]) continue;
      const n = nb[c * 4 + d];
      if (n < 0 || par[n] >= 0 || !own[n] || blocked[n] || ship[n]) continue;
      par[n] = c; pd[n] = d; q[t++] = n;
    }
  }
  return res;
}

// Flood Fill trong khung chữ nhật bao đường vẽ (nới 1 ô):
// tường = đất mình + đường vẽ; loang xuyên vật cản và đất đối thủ.
// Ô không loang tới (trừ vật cản, đất mình) = ô sẽ chiếm được.
const FF = { wall: new Uint8Array(0), seen: new Uint8Array(0), q: new Int32Array(0) };
function floodGain(myTrail, newTrail, nt, own, blocked, team, W, H, wE, leaderIdx, wLeader) {
  let x0 = W, x1 = -1, y0 = H, y1 = -1;
  const upd = (c) => { const x = c % W, y = (c / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
  for (const c of myTrail) upd(c);
  for (let i = 0; i < nt; i++) upd(newTrail[i]);
  x0 = Math.max(0, x0 - 1); x1 = Math.min(W - 1, x1 + 1); y0 = Math.max(0, y0 - 1); y1 = Math.min(H - 1, y1 + 1);
  const rw = x1 - x0 + 1, rh = y1 - y0 + 1, R = rw * rh;
  if (FF.wall.length < R) { FF.wall = new Uint8Array(R); FF.seen = new Uint8Array(R); FF.q = new Int32Array(R); }
  const wall = FF.wall, seen = FF.seen, q = FF.q;
  for (let yy = 0; yy < rh; yy++) for (let xx = 0; xx < rw; xx++) {
    const i = yy * rw + xx;
    wall[i] = own[(yy + y0) * W + xx + x0]; seen[i] = 0;
  }
  const mark = (c) => { const x = c % W - x0, y = ((c / W) | 0) - y0; wall[y * rw + x] = 2; };
  for (const c of myTrail) mark(c);
  for (let i = 0; i < nt; i++) mark(newTrail[i]);
  let h = 0, t = 0;
  for (let yy = 0; yy < rh; yy++) for (let xx = 0; xx < rw; xx++) {
    if (yy === 0 || yy === rh - 1 || xx === 0 || xx === rw - 1) {
      const i = yy * rw + xx;
      if (!wall[i] && !seen[i]) { seen[i] = 1; q[t++] = i; }
    }
  }
  while (h < t) {
    const i = q[h++], xx = i % rw, yy = (i / rw) | 0;
    if (xx > 0 && !seen[i - 1] && !wall[i - 1]) { seen[i - 1] = 1; q[t++] = i - 1; }
    if (xx < rw - 1 && !seen[i + 1] && !wall[i + 1]) { seen[i + 1] = 1; q[t++] = i + 1; }
    if (yy > 0 && !seen[i - rw] && !wall[i - rw]) { seen[i - rw] = 1; q[t++] = i - rw; }
    if (yy < rh - 1 && !seen[i + rw] && !wall[i + rw]) { seen[i + rw] = 1; q[t++] = i + rw; }
  }
  let gain = 0;
  for (let yy = 0; yy < rh; yy++) for (let xx = 0; xx < rw; xx++) {
    const i = yy * rw + xx;
    if (wall[i] === 1 || seen[i]) continue;
    const c = (yy + y0) * W + xx + x0;
    if (blocked[c]) continue;
    const tm = team[c];
    gain += tm < 0 ? 1 : (tm === leaderIdx ? wLeader : wE);
  }
  return gain;
}

// ============================================================================
// 6. VÒNG LẶP CHÍNH (giữ như code mẫu, khối lượt mới sửa theo mục 7.3)
// ============================================================================
async function main() {
  console.log('Bot', ME, 'bắt đầu trận', GAME, '| bản', PROFILE);
  let lastTurn = -1;
  for (;;) {
    try {
      const status = await get('/status');
      if (status.status === 'finished') {
        console.log('Trận đã kết thúc ở lượt', status.currentTurn);
        return;
      }
      if (status.status === 'playing' && status.currentTurn !== lastTurn) {
        lastTurn = status.currentTurn;                 // GIỮ: mỗi lượt quyết định một lần
        TICK = status.tickInterval || 500;
        const state = await get('/state');
        const move = decide(state);                    // 'up' | ['up', 'right'] | null
        if (Array.isArray(move)) await act('move', { directions: move });
        else if (move) await act('move', { direction: move });
      }
      // Hỏi lại vài lần trong mỗi lượt (tối đa 250ms một lần) để không lỡ lượt
      await sleep(Math.min(250, Math.max(50, Math.floor((status.tickInterval || 500) / 4))));
    } catch (err) {
      console.log('Lỗi:', err.message);
      await sleep(1000);
    }
  }
}

if (!process.env.BOT_TEST) main();                       // chạy bình thường: luôn gọi main()
if (typeof module !== 'undefined') module.exports = { decide, mem, floodGain };   // chỉ dùng khi kiểm thử
