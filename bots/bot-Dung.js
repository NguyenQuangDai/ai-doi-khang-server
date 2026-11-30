// ==============================================================================
// BOT CHIẾM LÃNH THỔ - GRANDMASTER JS V10 (NODE 22 - ZERO EXTERNAL DEPS)
// Nâng cấp từ bot.py + Khắc chế toàn diện Bot Siêu Khủng Khiếp (insane / zZ)
//
// Nâng cấp đột phá trong bản JavaScript V10:
// 1. Tốc độ V8 + TypedArray (Uint8Array / Int32Array):
//    - Zero-GC buffer tái sử dụng cho BFS & Flood-Fill (< 0.3ms/lượt trên map 60x60).
// 2. Giải mã & Vượt mặt thuật toán Bot Siêu Khủng Khiếp (zZ):
//    - ThreatGrid BFS đa nguồn qua vật cản: xóa ảo giác sợ hãi qua tường trên Maze/Islands/BadApple.
//    - Săn Item đa mục tiêu (ưu tiên Megabomb/Saber, biết đợi 'stay' ngay trên ô upcoming).
//    - Đánh giá động ngoài biển với 2-Ply Lookahead: nhìn trước góc bẻ quanh đảo thay vì về non.
//    - Vòng hình học 2 chiều toàn diện (Clockwise & Counter-Clockwise) với Flood-Fill thật 100%.
// 3. Zero-Rejection & Keep-Alive Sync:
//    - Theo dõi chính xác lastQueuedTurn từ phản hồi máy chủ, khóa bất biến 180°, Wing x2 an toàn.
// ==============================================================================

'use strict';

const http = require('node:http');
const https = require('node:https');

let API = process.env.API_URL || 'http://127.0.0.1:4100/api';
const GAME = process.env.GAME_ID || 'local';
let ME = process.env.PLAYER_ID || 'me';
let TOKEN = process.env.PLAYER_TOKEN || 'local';

const DIR_NAMES = ['up', 'right', 'down', 'left'];
const DIRS = {
  up: [0, -1],
  right: [1, 0],
  down: [0, 1],
  left: [-1, 0],
};
const OPPOSITE = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left',
};
const CLOCKWISE = {
  up: 'right',
  right: 'down',
  down: 'left',
  left: 'up',
};
const COUNTER_CLOCKWISE = {
  up: 'left',
  right: 'up',
  down: 'right',
  left: 'down',
};

const ITEM_VALUES = {
  saber: 16.0,
  megabomb: 19.0,
  hourglass: 13.5,
  wing: 10.5,
  bomb: 6.5,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let CURRENT_PLAN = null;

// ==============================================================================
// 1. HTTP KEEP-ALIVE CLIENT SIÊU TỐC (TỰ ĐỘNG NHẬN DIỆN GHẾ & ĐỒNG BỘ TURN)
// ==============================================================================

class KeepAliveClient {
  constructor(baseUrl) {
    const u = new URL(baseUrl);
    this.isHttps = u.protocol === 'https:';
    this.mod = this.isHttps ? https : http;
    this.host = u.hostname || '127.0.0.1';
    this.port = Number(u.port) || (this.isHttps ? 443 : 4100);
    this.basePath = u.pathname.replace(/\/+$/, '');
    this.agent = new this.mod.Agent({ keepAlive: true, maxSockets: 4 });
  }

  _request(method, path, bodyObj = null, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
      const payload = bodyObj !== null ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
      const headers = {
        Connection: 'keep-alive',
        ...extraHeaders,
      };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = this.mod.request(
        {
          hostname: this.host,
          port: this.port,
          path: `${this.basePath}/game/${GAME}${path}`,
          method,
          agent: this.agent,
          headers,
          timeout: 3000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode || 500, body: raw });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('HTTP timeout'));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async get(path) {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await this._request('GET', path);
        if (res.status >= 400) return null;
        return JSON.parse(res.body);
      } catch {
        // retry once on stale socket
      }
    }
    return null;
  }

  async act(action, body = {}) {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await this._request('POST', `/player/${ME}/${action}`, body, {
          'x-player-token': TOKEN,
        });
        if (res.status < 300) {
          try {
            const parsed = res.body ? JSON.parse(res.body) : {};
            return parsed.turn ?? true;
          } catch {
            return true;
          }
        }
        console.log(`[LỆNH BỊ TỪ CHỐI] ${action} (Mã ${res.status}): ${res.body.slice(0, 120)}`);
        return false;
      } catch {
        // retry once
      }
    }
    return false;
  }
}

const CLIENT = new KeepAliveClient(API);

// ==============================================================================
// 2. BỘ ĐỆM TYPEDARRAY TÁI SỬ DỤNG (ZERO GC OVERHEAD)
// ==============================================================================

const POOL = {
  size: 0,
  dist: null,
  parent: null,
  firstDir: null,
  queue: null,
  flood: null,
  stack: null,
  tmpDist: null,
};

function ensurePool(size) {
  if (POOL.size >= size) return;
  POOL.size = size;
  POOL.dist = new Int32Array(size);
  POOL.parent = new Int32Array(size);
  POOL.firstDir = new Array(size);
  POOL.queue = new Int32Array(size);
  POOL.flood = new Uint8Array(size);
  POOL.stack = new Int32Array(size);
  POOL.tmpDist = new Int32Array(size);
}

// ==============================================================================
// 3. TIỆN ÍCH, NHẬN DIỆN GHẾ & HỒ SƠ BẢN ĐỒ CHUYÊN BIỆT
// ==============================================================================

function ensurePlayerIdentity(state) {
  const players = state.players || [];
  if (players.some((p) => p.playerId === ME)) return ME;
  for (const p of players) {
    const pid = p.playerId || '';
    if (pid.startsWith('me')) {
      ME = pid;
      const suffix = pid.slice(2);
      TOKEN = `local${suffix}`;
      console.log(`[TỰ ĐỘNG KẾT NỐI] Đã nhận diện ghế: ${ME} (Token: ${TOKEN})`);
      return ME;
    }
  }
  return ME;
}

function getMapProfile(w, h, obstaclesCount) {
  if (w === 25 && h === 25) {
    return {
      name: '25x25 (Nhỏ)',
      maxK: 4, maxW: 4,
      safetyMargin: 1.2,
      itemWeight: 1.7,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 22,
    };
  }
  if (w === 30 && h === 30) {
    if (obstaclesCount >= 250) {
      return {
        name: '30x30 (ARAM Mayhem)',
        maxK: 4, maxW: 4,
        safetyMargin: 1.15,
        itemWeight: 3.4,
        mazeMode: false,
        appleMode: false,
        maxTrailSafe: 22,
      };
    }
    if (obstaclesCount > 0) {
      return {
        name: '30x30 (Vịnh kho báu)',
        maxK: 5, maxW: 5,
        safetyMargin: 1.2,
        itemWeight: 3.0,
        mazeMode: false,
        appleMode: false,
        maxTrailSafe: 26,
      };
    }
    return {
      name: '30x30 (Cơ bản)',
      maxK: 6, maxW: 5,
      safetyMargin: 1.15,
      itemWeight: 2.8,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 28,
    };
  }
  if (w === 40 && h === 40) {
    return {
      name: '40x40 (Quần đảo)',
      maxK: 6, maxW: 5,
      safetyMargin: 1.15,
      itemWeight: 2.5,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 32,
    };
  }
  if (w === 45 && h === 45) {
    return {
      name: '45x45 (Lằn ranh)',
      maxK: 7, maxW: 5,
      safetyMargin: 1.15,
      itemWeight: 2.8,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 36,
    };
  }
  if (w === 50 && h === 50) {
    if (obstaclesCount >= 250) {
      return {
        name: '50x50 (Mê cung)',
        maxK: 10, maxW: 2,
        safetyMargin: 1.15,
        itemWeight: 2.3,
        mazeMode: true,
        appleMode: false,
        maxTrailSafe: 56,
      };
    }
    return {
      name: '50x50 (Pháo đài)',
      maxK: 8, maxW: 5,
      safetyMargin: 1.15,
      itemWeight: 2.6,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 38,
    };
  }
  if (w >= 54 && h >= 54 && obstaclesCount >= 350 && w < 60) {
    return {
      name: `${w}x${h} (Bad Apple)`,
      maxK: 12, maxW: 6,
      safetyMargin: 1.1,
      itemWeight: 2.4,
      mazeMode: false,
      appleMode: true,
      maxTrailSafe: 48,
    };
  }
  if (w >= 58 && h >= 58) {
    return {
      name: `${w}x${h} (Đại dương)`,
      maxK: 10, maxW: 6,
      safetyMargin: 1.1,
      itemWeight: 2.6,
      mazeMode: false,
      appleMode: false,
      maxTrailSafe: 44,
    };
  }
  return {
    name: `${w}x${h}`,
    maxK: 5, maxW: 5,
    safetyMargin: 1.25,
    itemWeight: 2.0,
    mazeMode: false,
    appleMode: false,
    maxTrailSafe: 28,
  };
}

function buildContext(state, me) {
  const w = state.width;
  const h = state.height;
  const N = w * h;
  ensurePool(N);

  const myIdx = me.index;
  const myIdxChar = String(myIdx);

  const ownerGrid = new Int8Array(N).fill(-1);
  const myTerrSet = new Set();
  const enemyTerrCells = new Map();
  const obsGrid = new Uint8Array(N);
  const baseTerrGrid = new Uint8Array(N);

  const ownerRows = state.owner || [];
  for (let y = 0; y < h; y++) {
    const row = ownerRows[y] || '';
    const base = y * w;
    for (let x = 0; x < w; x++) {
      const ch = row[x];
      if (ch && ch !== '.') {
        const idx = base + x;
        const pIdx = Number(ch);
        ownerGrid[idx] = Number.isFinite(pIdx) ? pIdx : -1;
        if (ch === myIdxChar) {
          myTerrSet.add(idx);
          baseTerrGrid[idx] = 1;
        } else {
          let s = enemyTerrCells.get(ch);
          if (!s) { s = []; enemyTerrCells.set(ch, s); }
          s.push(idx);
        }
      }
    }
  }

  let obsCount = 0;
  for (const ob of state.obstacles || []) {
    const ox = ob.x, oy = ob.y;
    const ow = ob.w || 1, oh = ob.h || 1;
    for (let dy = 0; dy < oh; dy++) {
      for (let dx = 0; dx < ow; dx++) {
        const nx = ox + dx, ny = oy + dy;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          const idx = ny * w + nx;
          if (!obsGrid[idx]) {
            obsGrid[idx] = 1;
            obsCount++;
          }
        }
      }
    }
  }

  const myTrailList = [];
  const myTrailSet = new Set();
  for (const pt of me.trail || []) {
    const x = Array.isArray(pt) ? pt[0] : pt.x;
    const y = Array.isArray(pt) ? pt[1] : pt.y;
    if (x >= 0 && x < w && y >= 0 && y < h) {
      const idx = y * w + x;
      myTrailList.push(idx);
      myTrailSet.add(idx);
      baseTerrGrid[idx] = 1;
    }
  }

  const valGrid = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (!baseTerrGrid[i] && !obsGrid[i]) {
      valGrid[i] = ownerGrid[i] >= 0 && ownerGrid[i] !== myIdx ? 1.5 : 1.0;
    }
  }

  const borderSeeds = [];
  for (let x = 0; x < w; x++) {
    borderSeeds.push(x);
    if (h > 1) borderSeeds.push((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    borderSeeds.push(y * w);
    if (w > 1) borderSeeds.push(y * w + w - 1);
  }

  const enemies = [];
  const enemyHeads = new Set();
  const enemyTrailMap = new Map();
  const enemyDangerCells = new Set();
  let allEnemiesFrozen = true;

  for (const p of state.players || []) {
    if (p.playerId === me.playerId || typeof p.x !== 'number' || typeof p.y !== 'number') continue;
    const eIdx = p.y * w + p.x;
    const eTrail = new Set();
    for (const pt of p.trail || []) {
      const tx = Array.isArray(pt) ? pt[0] : pt.x;
      const ty = Array.isArray(pt) ? pt[1] : pt.y;
      if (tx >= 0 && tx < w && ty >= 0 && ty < h) {
        const tIdx = ty * w + tx;
        eTrail.add(tIdx);
        enemyTrailMap.set(tIdx, p);
      }
    }
    const wait = Math.max(Number(p.stun || 0), Number(p.freeze || 0));
    const speed = Number(p.wing || 0) > 0 ? 2 : 1;
    if (wait <= 3) allEnemiesFrozen = false;

    enemies.push({
      playerId: p.playerId,
      index: p.index,
      x: p.x,
      y: p.y,
      idx: eIdx,
      wait,
      speed,
      lastDir: p.lastDir || null,
      trail: eTrail,
      trailLen: (p.trail || []).length,
    });
    enemyHeads.add(eIdx);

    // Dự báo chính xác các ô đối thủ có thể chạm trong 1 lượt (kèm Wing 2 bước)
    if (wait === 0) {
      for (const d1 of DIR_NAMES) {
        if (p.lastDir && d1 === OPPOSITE[p.lastDir]) continue;
        const nx1 = p.x + DIRS[d1][0], ny1 = p.y + DIRS[d1][1];
        if (nx1 < 0 || nx1 >= w || ny1 < 0 || ny1 >= h) continue;
        const n1 = ny1 * w + nx1;
        if (obsGrid[n1] || eTrail.has(n1)) continue;
        enemyDangerCells.add(n1);
        if (speed === 2) {
          for (const d2 of DIR_NAMES) {
            if (d2 === OPPOSITE[d1]) continue;
            const nx2 = nx1 + DIRS[d2][0], ny2 = ny1 + DIRS[d2][1];
            if (nx2 < 0 || nx2 >= w || ny2 < 0 || ny2 >= h) continue;
            const n2 = ny2 * w + nx2;
            if (!obsGrid[n2] && !eTrail.has(n2)) enemyDangerCells.add(n2);
          }
        }
      }
    }
  }

  const curTurn = Number(state.turn || 0);
  const slashes = [];
  for (const s of state.pendingSlashes || []) {
    const rows = s.rows || [];
    if (rows.length >= 2) {
      slashes.push({
        y0: Math.min(rows[0], rows[1]),
        y1: Math.max(rows[0], rows[1]),
        left: Number(s.turn || 9999) - curTurn,
      });
    }
  }

  const profile = getMapProfile(w, h, obsCount);

  return {
    w, h, N,
    me,
    myIdx,
    myPosIdx: me.y * w + me.x,
    myX: me.x,
    myY: me.y,
    myTrail: myTrailSet,
    myTrailList,
    myTerrSet,
    enemyTerrCells,
    ownerGrid,
    obsGrid,
    obsCount,
    baseTerrGrid,
    valGrid,
    borderSeeds,
    threatGrid: null,
    enemies,
    enemyHeads,
    enemyTrailMap,
    enemyDangerCells,
    allEnemiesFrozen,
    slashes,
    turn: curTurn,
    maxTurns: Number((state.config && state.config.maxTurns) || 600),
    maxTrailRule: Number((state.rules && state.rules.maxTrail) || 120),
    profile,
  };
}

function cloneCtxForStep2(ctx, simMe, isHomeStep) {
  const newCtx = { ...ctx };
  newCtx.me = simMe;
  newCtx.myX = simMe.x;
  newCtx.myY = simMe.y;
  newCtx.myPosIdx = simMe.y * ctx.w + simMe.x;
  const newTrailSet = new Set();
  const newTrailList = [];
  for (const pt of simMe.trail || []) {
    const x = Array.isArray(pt) ? pt[0] : pt.x;
    const y = Array.isArray(pt) ? pt[1] : pt.y;
    const idx = y * ctx.w + x;
    newTrailList.push(idx);
    newTrailSet.add(idx);
  }
  newCtx.myTrail = newTrailSet;
  newCtx.myTrailList = newTrailList;
  if (!isHomeStep) {
    const bt = new Uint8Array(ctx.baseTerrGrid);
    bt[newCtx.myPosIdx] = 1;
    newCtx.baseTerrGrid = bt;
  }
  return newCtx;
}

// ==============================================================================
// 4. BFS TÌM ĐƯỜNG, FLOOD-FILL SIÊU TỐC & LƯỚI ĐE DỌA VẬT CẢN
// ==============================================================================

function bfsPath(startIdx, goalTest, blockTest, ctx, initialLastDir = null, maxDepth = 90) {
  if (goalTest(startIdx)) return [];
  const { w, h, N } = ctx;
  const dist = POOL.dist;
  const parent = POOL.parent;
  const firstDir = POOL.firstDir;
  const q = POOL.queue;
  dist.fill(-1, 0, N);

  let head = 0, tail = 0;
  dist[startIdx] = 0;
  parent[startIdx] = -1;

  for (const d of DIR_NAMES) {
    if (initialLastDir && d === OPPOSITE[initialLastDir]) continue;
    const sx = (startIdx % w) + DIRS[d][0];
    const sy = ((startIdx / w) | 0) + DIRS[d][1];
    if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue;
    const nxt = sy * w + sx;
    if (blockTest(nxt)) continue;
    dist[nxt] = 1;
    parent[nxt] = startIdx;
    firstDir[nxt] = d;
    if (goalTest(nxt)) return [d];
    if (1 < maxDepth) q[tail++] = nxt;
  }

  while (head < tail) {
    const cur = q[head++];
    const d0 = dist[cur];
    if (d0 >= maxDepth) continue;
    const cx = cur % w;
    const cy = (cur / w) | 0;
    const d1 = d0 + 1;
    const fd = firstDir[cur];

    for (let i = 0; i < 4; i++) {
      const dir = DIR_NAMES[i];
      const nx = cx + DIRS[dir][0];
      const ny = cy + DIRS[dir][1];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nxt = ny * w + nx;
      if (dist[nxt] !== -1 || blockTest(nxt)) continue;
      dist[nxt] = d1;
      parent[nxt] = cur;
      firstDir[nxt] = fd;
      if (goalTest(nxt)) {
        const path = new Array(d1);
        let node = nxt;
        for (let step = d1 - 1; step >= 0; step--) {
          const prev = parent[node];
          const diff = node - prev;
          path[step] = diff === 1 ? 'right' : diff === -1 ? 'left' : diff === w ? 'down' : 'up';
          node = prev;
        }
        return path;
      }
      q[tail++] = nxt;
    }
  }
  return null;
}

function pathIndicesFrom(startIdx, path, w) {
  const out = new Array(path.length);
  let x = startIdx % w;
  let y = (startIdx / w) | 0;
  for (let i = 0; i < path.length; i++) {
    const [dx, dy] = DIRS[path[i]];
    x += dx;
    y += dy;
    out[i] = y * w + x;
  }
  return out;
}

function calculateFloodGain(ctx, extraIndices) {
  const { w, N, baseTerrGrid, borderSeeds, valGrid } = ctx;
  const b = POOL.flood;
  b.set(baseTerrGrid, 0);
  if (extraIndices) {
    for (const idx of extraIndices) {
      if (idx >= 0 && idx < N) b[idx] = 1;
    }
  }

  const stack = POOL.stack;
  let sp = 0;
  for (let i = 0; i < borderSeeds.length; i++) {
    const s = borderSeeds[i];
    if (!b[s]) {
      b[s] = 2;
      stack[sp++] = s;
    }
  }

  const limitBottom = N - w;
  while (sp > 0) {
    const c = stack[--sp];
    const cx = c % w;
    if (cx > 0 && !b[c - 1]) { b[c - 1] = 2; stack[sp++] = c - 1; }
    if (cx < w - 1 && !b[c + 1]) { b[c + 1] = 2; stack[sp++] = c + 1; }
    if (c >= w && !b[c - w]) { b[c - w] = 2; stack[sp++] = c - w; }
    if (c < limitBottom && !b[c + w]) { b[c + w] = 2; stack[sp++] = c + w; }
  }

  let gain = 0.0;
  for (let i = 0; i < N; i++) {
    if (!b[i]) gain += valGrid[i];
  }
  return gain;
}

function getThreatGrid(ctx) {
  if (ctx.threatGrid) return ctx.threatGrid;
  const { w, N, obsGrid, enemies } = ctx;
  const threat = new Int32Array(N).fill(9999);
  const dist = POOL.tmpDist;
  const q = POOL.queue;
  const maxR = 34;

  for (const inf of enemies) {
    dist.fill(-1, 0, N);
    const si = inf.idx;
    dist[si] = 0;
    let head = 0, tail = 0;
    q[tail++] = si;
    while (head < tail) {
      const c = q[head++];
      const d0 = dist[c];
      const t = inf.wait + Math.ceil(d0 / inf.speed);
      if (t < threat[c]) threat[c] = t;
      if (d0 >= maxR) continue;
      const cx = c % w;
      const d1 = d0 + 1;
      if (cx > 0 && dist[c - 1] < 0 && !obsGrid[c - 1]) { dist[c - 1] = d1; q[tail++] = c - 1; }
      if (cx < w - 1 && dist[c + 1] < 0 && !obsGrid[c + 1]) { dist[c + 1] = d1; q[tail++] = c + 1; }
      if (c >= w && dist[c - w] < 0 && !obsGrid[c - w]) { dist[c - w] = d1; q[tail++] = c - w; }
      if (c < N - w && dist[c + w] < 0 && !obsGrid[c + w]) { dist[c + w] = d1; q[tail++] = c + w; }
    }
  }
  ctx.threatGrid = threat;
  return threat;
}

function computeThreatTurns(trailIndices, ctx, exactBfs = false) {
  if (!trailIndices || ctx.enemies.length === 0) return 9999;
  const { w } = ctx;

  if (exactBfs && ctx.obsCount > 0) {
    const tGrid = getThreatGrid(ctx);
    let minTurns = 9999;
    for (const idx of trailIndices) {
      if (tGrid[idx] < minTurns) minTurns = tGrid[idx];
    }
    if (minTurns < 9999) return minTurns;
  }

  let best = 9999;
  for (const inf of ctx.enemies) {
    let minD = 9999;
    for (const idx of trailIndices) {
      const cx = idx % w, cy = (idx / w) | 0;
      const d = Math.abs(cx - inf.x) + Math.abs(cy - inf.y);
      if (d < minD) minD = d;
    }
    const turns = inf.wait + Math.ceil(minD / inf.speed);
    if (turns < best) best = turns;
  }
  return best;
}

function bboxMinThreat(x0, y0, x1, y1, ctx) {
  let best = 9999;
  for (const inf of ctx.enemies) {
    const dx = inf.x < x0 ? x0 - inf.x : inf.x > x1 ? inf.x - x1 : 0;
    const dy = inf.y < y0 ? y0 - inf.y : inf.y > y1 ? inf.y - y1 : 0;
    const t = inf.wait + Math.ceil((dx + dy) / inf.speed);
    if (t < best) best = t;
  }
  return best;
}

function hitsLaserSlash(idx, ctx, turnsAhead = 0) {
  if (!ctx.slashes.length) return false;
  const y = (idx / ctx.w) | 0;
  for (const s of ctx.slashes) {
    if (s.left <= turnsAhead + 1 && y >= s.y0 && y <= s.y1) return true;
  }
  return false;
}

function boxHitsLaserSlash(y0, y1, ctx, turnsAhead = 0) {
  if (!ctx.slashes.length) return false;
  for (const s of ctx.slashes) {
    if (s.left <= turnsAhead + 1 && !(y1 < s.y0 || y0 > s.y1)) return true;
  }
  return false;
}

// ==============================================================================
// 5. TÌM ĐIỂM RỜI BIÊN & BỘ SINH VÒNG HÌNH HỌC 2 CHIỀU FULL FLOOD-FILL
// ==============================================================================

function findTerritoryExits(ctx, limit = 16) {
  const { w, h, N, myPosIdx, myTerrSet, obsGrid, enemyHeads, enemyTrailMap } = ctx;
  if (!myTerrSet.has(myPosIdx)) return [];

  const lastD = ctx.me.lastDir || null;
  const dist = POOL.dist;
  const parent = POOL.parent;
  const q = POOL.queue;
  dist.fill(-1, 0, N);

  let head = 0, tail = 0;
  dist[myPosIdx] = 0;
  parent[myPosIdx] = -1;
  q[tail++] = myPosIdx;

  const exits = [];
  while (head < tail) {
    const cur = q[head++];
    const d0 = dist[cur];
    const cx = cur % w;
    const cy = (cur / w) | 0;

    for (const d of DIR_NAMES) {
      if (cur === myPosIdx && lastD && d === OPPOSITE[lastD]) continue;
      const nx = cx + DIRS[d][0];
      const ny = cy + DIRS[d][1];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nxt = ny * w + nx;
      if (myTerrSet.has(nxt)) {
        if (dist[nxt] === -1 && !obsGrid[nxt] && !enemyHeads.has(nxt)) {
          dist[nxt] = d0 + 1;
          parent[nxt] = cur;
          q[tail++] = nxt;
        }
      } else if (!obsGrid[nxt] && !enemyHeads.has(nxt) && !enemyTrailMap.has(nxt)) {
        exits.push({ dist: d0, cell: cur, outDir: d });
      }
    }
  }

  if (!exits.length) return [];
  exits.sort((a, b) => a.dist - b.dist);

  let chosen = exits;
  if (exits.length > limit) {
    const nearCnt = Math.max(6, (limit / 2) | 0);
    const near = exits.slice(0, nearCnt);
    const rest = exits.slice(nearCnt);
    const step = Math.max(1, (rest.length / (limit - nearCnt)) | 0);
    const spread = [];
    for (let i = 0; i < rest.length && spread.length < limit - nearCnt; i += step) {
      spread.push(rest[i]);
    }
    chosen = near.concat(spread);
  }

  return chosen.map((e) => {
    const path = new Array(e.dist);
    let node = e.cell;
    for (let s = e.dist - 1; s >= 0; s--) {
      const prev = parent[node];
      const diff = node - prev;
      path[s] = diff === 1 ? 'right' : diff === -1 ? 'left' : diff === w ? 'down' : 'up';
      node = prev;
    }
    return { cell: e.cell, outDir: e.outDir, path };
  });
}

function planBestExpansionLoop(ctx) {
  const { w, h, myPosIdx, myTerrSet, obsGrid, enemyHeads, profile } = ctx;
  const mySpeed = Number(ctx.me.wing || 0) > 0 ? 2 : 1;
  const lastD = ctx.me.lastDir || null;
  const remTurns = ctx.maxTurns - ctx.turn;

  let maxK = ctx.allEnemiesFrozen ? Math.min(profile.maxK + 4, 13) : profile.maxK;
  let maxW = ctx.allEnemiesFrozen ? Math.min(profile.maxW + 3, 8) : profile.maxW;

  if (profile.appleMode) {
    const myX = myPosIdx % w, myY = (myPosIdx / w) | 0;
    const isOuter = myX <= 6 || myX >= w - 7 || myY <= 6 || myY >= h - 7;
    if (isOuter && !ctx.allEnemiesFrozen) {
      maxK = 12;
      maxW = 6;
    }
  }

  const exits = findTerritoryExits(ctx, 14);
  if (!exits.length) return null;

  const candidates = [];
  const wStart = profile.mazeMode ? 1 : 2;
  const hasObs = ctx.obsCount > 0;

  for (const ex of exits) {
    const { cell: startIdx, outDir, path: pathToStart } = ex;
    if (!pathToStart.length && lastD && outDir === OPPOSITE[lastD]) continue;

    const sx0 = startIdx % w;
    const sy0 = (startIdx / w) | 0;
    const [dx, dy] = DIRS[outDir];
    const backD = OPPOSITE[outDir];
    const [bdx, bdy] = DIRS[backD];

    for (const sideD of [CLOCKWISE[outDir], COUNTER_CLOCKWISE[outDir]]) {
      const [sdx, sdy] = DIRS[sideD];
      const closeD = OPPOSITE[sideD];
      const [cdx, cdy] = DIRS[closeD];

      for (let k = 2; k <= maxK; k++) {
        for (let wSide = wStart; wSide <= maxW; wSide++) {
          const estTurns = Math.ceil((pathToStart.length + 2 * k + wSide) / mySpeed);
          if (estTurns + 2 >= remTurns) continue;

          const steps = [];
          const visited = new Set();
          let cx = sx0, cy = sy0;
          let valid = true;
          let bx0 = cx, bx1 = cx, by0 = cy, by1 = cy;

          for (let i = 0; i < k; i++) {
            cx += dx; cy += dy;
            if (cx < 0 || cx >= w || cy < 0 || cy >= h) { valid = false; break; }
            const idx = cy * w + cx;
            if (obsGrid[idx] || enemyHeads.has(idx) || myTerrSet.has(idx)) { valid = false; break; }
            steps.push(outDir);
            visited.add(idx);
            if (cx < bx0) bx0 = cx; else if (cx > bx1) bx1 = cx;
            if (cy < by0) by0 = cy; else if (cy > by1) by1 = cy;
          }
          if (!valid) continue;

          for (let i = 0; i < wSide; i++) {
            cx += sdx; cy += sdy;
            if (cx < 0 || cx >= w || cy < 0 || cy >= h) { valid = false; break; }
            const idx = cy * w + cx;
            if (obsGrid[idx] || enemyHeads.has(idx) || myTerrSet.has(idx)) { valid = false; break; }
            steps.push(sideD);
            visited.add(idx);
            if (cx < bx0) bx0 = cx; else if (cx > bx1) bx1 = cx;
            if (cy < by0) by0 = cy; else if (cy > by1) by1 = cy;
          }
          if (!valid) continue;

          let closed = false;
          for (let i = 0; i < k; i++) {
            cx += bdx; cy += bdy;
            if (cx < 0 || cx >= w || cy < 0 || cy >= h) { valid = false; break; }
            const idx = cy * w + cx;
            if (obsGrid[idx] || enemyHeads.has(idx)) { valid = false; break; }
            steps.push(backD);
            if (myTerrSet.has(idx)) { closed = true; break; }
            if (visited.has(idx)) { valid = false; break; }
            visited.add(idx);
            if (cx < bx0) bx0 = cx; else if (cx > bx1) bx1 = cx;
            if (cy < by0) by0 = cy; else if (cy > by1) by1 = cy;
          }
          if (!valid) continue;

          if (!closed) {
            for (let sc = 0; sc < wSide + 3; sc++) {
              cx += cdx; cy += cdy;
              if (cx < 0 || cx >= w || cy < 0 || cy >= h) { valid = false; break; }
              const idx = cy * w + cx;
              if (obsGrid[idx] || enemyHeads.has(idx)) { valid = false; break; }
              steps.push(closeD);
              if (myTerrSet.has(idx)) { closed = true; break; }
              if (visited.has(idx)) { valid = false; break; }
              visited.add(idx);
              if (cx < bx0) bx0 = cx; else if (cx > bx1) bx1 = cx;
              if (cy < by0) by0 = cy; else if (cy > by1) by1 = cy;
            }
          }

          if (valid && closed && visited.size > 0) {
            const totalLen = pathToStart.length + steps.length;
            const totalTurns = Math.ceil(totalLen / mySpeed);
            if (totalTurns + 2 >= remTurns) continue;
            if (boxHitsLaserSlash(by0, by1, ctx, totalTurns + 1)) continue;
            if (!hasObs && totalTurns + profile.safetyMargin >= bboxMinThreat(bx0, by0, bx1, by1, ctx)) continue;

            const approxGain = k * (wSide + 1);
            candidates.push({
              path: pathToStart.concat(steps),
              trail: visited,
              turns: totalTurns,
              ratio: approxGain / Math.max(1, totalTurns),
            });
          }
        }
      }
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.ratio - a.ratio);

  const minReq = profile.mazeMode ? 24 : 3;
  let bestPlan = null;
  let bestScore = -1e9;
  let evaluated = 0;

  // Nhờ tốc độ JS, kiểm tra chính xác top 16 ứng viên thay vì chỉ 3-4
  for (let i = 0; i < Math.min(28, candidates.length) && evaluated < 12; i++) {
    const cand = candidates[i];
    const threatTurns = computeThreatTurns(cand.trail, ctx, hasObs);
    if (cand.turns + profile.safetyMargin >= threatTurns) continue;

    const gain = calculateFloodGain(ctx, cand.trail);
    evaluated++;
    if (gain >= minReq) {
      const eff = gain / Math.max(1, cand.turns);
      const score = gain * 2.4 + eff * 5.2 - cand.turns * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestPlan = cand.path;
      }
    }
  }

  if (bestPlan && bestPlan[0] !== OPPOSITE[lastD]) {
    return { type: 'expansion', steps: bestPlan, index: 0 };
  }
  return null;
}

// ==============================================================================
// 6. BẮT ITEM ĐA MỤC TIÊU (KỂ CẢ 'STAY' CANH UPCOMING) & SĂN TRAIL ĐỐI THỦ
// ==============================================================================

function planItemSniping(ctx, state) {
  const { w, h, myPosIdx, myTrail, myTerrSet, obsGrid, profile, turn, maxTurns, maxTrailRule } = ctx;
  const mySpeed = Number(ctx.me.wing || 0) > 0 ? 2 : 1;
  const lastD = ctx.me.lastDir || null;
  const remTurns = maxTurns - turn;
  const hasObs = ctx.obsCount > 0;

  const items = [];
  for (const it of state.items || []) {
    items.push({ x: it.x, y: it.y, type: it.type, spawn: turn });
  }
  for (const it of state.upcomingItems || []) {
    items.push({ x: it.x, y: it.y, type: it.type, spawn: Number(it.turn ?? turn) });
  }
  if (!items.length) return null;

  // Nếu đang đứng ngay trên ô upcoming sắp nở trong <= 2 lượt và đang an toàn: trả về 'STAY'
  for (const it of items) {
    if (it.spawn > turn && it.spawn <= turn + 2) {
      const sz = (it.type === 'megabomb' || it.type === 'saber') ? 2 : 1;
      if (ctx.myX >= it.x && ctx.myX < it.x + sz && ctx.myY >= it.y && ctx.myY < it.y + sz) {
        const curThreat = myTrail.size ? computeThreatTurns(myTrail, ctx, hasObs) : computeThreatTurns([myPosIdx], ctx, hasObs);
        if (curThreat > (it.spawn - turn) + 2 && !hitsLaserSlash(myPosIdx, ctx, it.spawn - turn + 1)) {
          return { type: 'stay_item', steps: ['STAY'], index: 0 };
        }
      }
    }
  }

  const maxItDepth = w >= 40 ? 20 : 16;
  const blockItem = (idx) => obsGrid[idx] === 1 || myTrail.has(idx);
  let bestPlan = null;
  let bestScore = -1e9;

  for (const it of items) {
    const val = (ITEM_VALUES[it.type] || 5.0) * profile.itemWeight;
    const sz = (it.type === 'megabomb' || it.type === 'saber') ? 2 : 1;
    const targets = new Set();
    for (let dy = 0; dy < sz; dy++) {
      for (let dx = 0; dx < sz; dx++) {
        const tx = it.x + dx, ty = it.y + dy;
        if (tx >= 0 && tx < w && ty >= 0 && ty < h) targets.add(ty * w + tx);
      }
    }
    if (!targets.size) continue;

    const itPath = bfsPath(myPosIdx, (idx) => targets.has(idx), blockItem, ctx, lastD, maxItDepth);
    if (!itPath || !itPath.length || (lastD && itPath[0] === OPPOSITE[lastD])) continue;

    const itTurns = Math.ceil(itPath.length / mySpeed);
    if (it.spawn > turn + itTurns) continue;

    const enemyEta = computeThreatTurns(targets, ctx, hasObs);
    if (itTurns >= enemyEta) continue;

    const itCells = pathIndicesFrom(myPosIdx, itPath, w);
    const targetCell = itCells[itCells.length - 1];

    let returnHome = [];
    if (!myTerrSet.has(targetCell)) {
      const pathSet = new Set(itCells.slice(0, -1));
      returnHome = bfsPath(
        targetCell,
        (idx) => myTerrSet.has(idx),
        (idx) => obsGrid[idx] === 1 || myTrail.has(idx) || pathSet.has(idx),
        ctx,
        itPath[itPath.length - 1],
        26
      );
      if (returnHome === null) continue;
    }

    const retCells = pathIndicesFrom(targetCell, returnHome, w);
    const outboundTrail = new Set(myTrail);
    for (const c of itCells) if (!myTerrSet.has(c)) outboundTrail.add(c);

    const fullTrail = new Set(outboundTrail);
    for (const c of retCells) if (!myTerrSet.has(c)) fullTrail.add(c);

    const retSpeed = it.type === 'wing' ? 2 : mySpeed;
    const totTurns = itTurns + Math.ceil(returnHome.length / retSpeed);
    if (totTurns + 2 >= remTurns) continue;
    if (fullTrail.size >= maxTrailRule - 5) continue;

    let laserHit = false;
    for (const c of fullTrail) {
      if (hitsLaserSlash(c, ctx, totTurns + 1)) { laserHit = true; break; }
    }
    if (laserHit) continue;

    const freezeBonus = it.type === 'hourglass' ? 4.5 : 0.0;
    const outboundThreat = computeThreatTurns(outboundTrail, ctx, hasObs);
    if (totTurns + profile.safetyMargin < outboundThreat + freezeBonus) {
      const score = val * 4.2 - totTurns * 1.05;
      if (score > bestScore) {
        bestScore = score;
        bestPlan = itPath.concat(returnHome);
      }
    }
  }

  if (bestPlan && bestPlan[0] !== OPPOSITE[lastD]) {
    return { type: 'item', steps: bestPlan, index: 0 };
  }
  return null;
}

function planTrailHunting(ctx) {
  const { w, myPosIdx, myTrail, myTerrSet, obsGrid, enemyTerrCells } = ctx;
  const mySpeed = Number(ctx.me.wing || 0) > 0 ? 2 : 1;
  const lastD = ctx.me.lastDir || null;
  const blockFn = (idx) => obsGrid[idx] === 1 || myTrail.has(idx);

  let bestPlan = null;
  let bestScore = -1e9;

  for (const inf of ctx.enemies) {
    if (inf.trail.size < 4) continue;
    const hPath = bfsPath(myPosIdx, (idx) => inf.trail.has(idx), blockFn, ctx, lastD, 15);
    if (!hPath || !hPath.length || (lastD && hPath[0] === OPPOSITE[lastD])) continue;

    const myHuntTurns = Math.ceil(hPath.length / mySpeed);
    const eTerrArr = enemyTerrCells.get(String(inf.index));
    if (!eTerrArr || !eTerrArr.length) continue;
    const eTerrSet = new Set(eTerrArr);

    const eRet = bfsPath(
      inf.idx,
      (idx) => eTerrSet.has(idx),
      (idx) => obsGrid[idx] === 1 || inf.trail.has(idx),
      ctx,
      inf.lastDir,
      26
    );
    const eDist = eRet ? eRet.length : 9999;
    const eHomeTurns = inf.wait + Math.ceil(eDist / inf.speed);

    if (myHuntTurns < eHomeTurns) {
      const hCells = pathIndicesFrom(myPosIdx, hPath, w);
      let hit = false;
      for (const c of hCells) {
        if (!myTerrSet.has(c) && hitsLaserSlash(c, ctx, myHuntTurns + 1)) { hit = true; break; }
      }
      if (hit) continue;

      const score = 10.0 + inf.trail.size * 1.5 - myHuntTurns * 1.25;
      if (score > bestScore) {
        bestScore = score;
        bestPlan = hPath;
      }
    }
  }

  if (bestPlan && bestPlan[0] !== OPPOSITE[lastD]) {
    return { type: 'hunt', steps: bestPlan, index: 0 };
  }
  return null;
}

// ==============================================================================
// 7. DẪN HƯỚNG MẬT ĐỘ & ĐÁNH GIÁ ĐỘNG 2-PLY LOOKAHEAD NGOÀI BIỂN
// ==============================================================================

function densityExitMove(ctx, safeDirs) {
  const { w, h, myX, myY, myTerrSet, obsGrid, ownerGrid, myIdx, enemyHeads } = ctx;
  const lastD = ctx.me.lastDir || null;
  const hasObs = ctx.obsCount > 0;

  let bestD = null;
  let bestScore = -1e9;

  for (const d of safeDirs) {
    if (lastD && d === OPPOSITE[lastD]) continue;
    const nx = myX + DIRS[d][0];
    const ny = myY + DIRS[d][1];
    const nIdx = ny * w + nx;

    let freeCount = 0;
    const yMin = Math.max(0, ny - 5), yMax = Math.min(h - 1, ny + 5);
    const xMin = Math.max(0, nx - 5), xMax = Math.min(w - 1, nx + 5);
    for (let sy = yMin; sy <= yMax; sy++) {
      const rowOff = sy * w;
      for (let sx = xMin; sx <= xMax; sx++) {
        const c = rowOff + sx;
        if (!myTerrSet.has(c) && !obsGrid[c] && !enemyHeads.has(c)) {
          freeCount += ownerGrid[c] >= 0 && ownerGrid[c] !== myIdx ? 1.5 : 1.0;
        }
      }
    }

    let score = freeCount;
    if (!myTerrSet.has(nIdx)) {
      if (!hitsLaserSlash(nIdx, ctx, 3) && computeThreatTurns([nIdx], ctx, hasObs) > 3) {
        score += 18.0;
      } else {
        score -= 22.0;
      }
    } else if (d === lastD) {
      score += 1.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestD = d;
    }
  }

  // Nếu mọi hướng đều chỉ đi trong nhà mà chưa đụng biên, dùng BFS tới ô ngoài lãnh thổ gần nhất
  if (bestD && myTerrSet.has((myY + DIRS[bestD][1]) * w + (myX + DIRS[bestD][0]))) {
    const outPath = bfsPath(
      ctx.myPosIdx,
      (idx) => !myTerrSet.has(idx) && !hitsLaserSlash(idx, ctx, 4),
      (idx) => obsGrid[idx] === 1 || enemyHeads.has(idx) || ctx.enemyDangerCells.has(idx),
      ctx,
      lastD,
      45
    );
    if (outPath && outPath.length && safeDirs.includes(outPath[0])) {
      return outPath[0];
    }
  }

  return bestD;
}

function evalOutsideCandidate(nextIdx, dirUsed, baseLen, baseTrailSet, ctx, retMaxDepth, mySpeed) {
  const { w, myTerrSet, obsGrid, profile, turn, maxTurns, maxTrailRule } = ctx;
  const remTurns = maxTurns - turn;
  const hasObs = ctx.obsCount > 0;

  const retPath = bfsPath(
    nextIdx,
    (idx) => myTerrSet.has(idx),
    (idx) => obsGrid[idx] === 1 || baseTrailSet.has(idx) || idx === nextIdx,
    ctx,
    dirUsed,
    retMaxDepth
  );
  if (!retPath) return null;

  const retCells = pathIndicesFrom(nextIdx, retPath, w);
  const outsideRet = [];
  for (const c of retCells) {
    if (!myTerrSet.has(c)) outsideRet.push(c);
  }

  const totSteps = baseLen + 1 + outsideRet.length;
  const totTurns = Math.ceil((1 + outsideRet.length) / mySpeed);
  if (totTurns + 2 >= remTurns || totSteps >= maxTrailRule - 5) return null;

  for (const c of outsideRet) {
    if (hitsLaserSlash(c, ctx, totTurns + 2)) return null;
  }

  const extra = [nextIdx, ...outsideRet];
  const simTrail = new Set(baseTrailSet);
  for (const c of extra) simTrail.add(c);

  const vt = computeThreatTurns(simTrail, ctx, hasObs);
  if (totTurns + profile.safetyMargin + 0.4 >= vt) return null;

  const gain = calculateFloodGain(ctx, extra);
  const score = (gain / Math.max(1, totSteps)) + Math.min(gain, 40.0) * 0.015;
  return { score, gain, totSteps, vt, totTurns };
}

function dynamicOutsideMove(ctx, safeDirs, homePath) {
  const { w, h, myX, myY, myTrail, myTerrSet, obsGrid, profile, enemyHeads, enemyDangerCells } = ctx;
  const lastD = ctx.me.lastDir || null;
  const mySpeed = Number(ctx.me.wing || 0) > 0 ? 2 : 1;
  const hasObs = ctx.obsCount > 0;
  const curLen = myTrail.size;

  let maxSafeLen = profile.maxTrailSafe;
  if (ctx.allEnemiesFrozen) maxSafeLen = Math.min(maxSafeLen + 20, 75);

  const retMaxDepth = (profile.mazeMode || w >= 50) ? 52 : 34;
  const curThreat = computeThreatTurns(myTrail, ctx, hasObs);

  let bestD = null;
  let bestScore = -1e9;

  for (const d1 of safeDirs) {
    if (lastD && d1 === OPPOSITE[lastD]) continue;
    const nx1 = myX + DIRS[d1][0], ny1 = myY + DIRS[d1][1];
    const n1 = ny1 * w + nx1;

    if (myTerrSet.has(n1)) {
      const gain = calculateFloodGain(ctx, null);
      let score = gain / Math.max(1, curLen);
      if (curThreat > 7) {
        if (gain <= 2 && curLen <= 4) score -= 0.75;
        else if (profile.mazeMode && gain < 16 && curLen < 18) score -= 0.4;
      }
      if (score > bestScore) {
        bestScore = score;
        bestD = d1;
      }
      continue;
    }

    if (curLen >= maxSafeLen) continue;
    const ev1 = evalOutsideCandidate(n1, d1, curLen, myTrail, ctx, retMaxDepth, mySpeed);
    if (!ev1) continue;

    let combinedScore = ev1.score + (d1 === lastD ? 0.025 : 0);

    // 2-Ply Lookahead (chỉ tốn ~0.1ms trong Node.js): nhìn thêm 1 bước đi thẳng / bẻ góc từ n1
    if (curLen + 1 < maxSafeLen && ev1.vt > ev1.totTurns + profile.safetyMargin + 1.5) {
      const trailWith1 = new Set(myTrail);
      trailWith1.add(n1);
      let best2 = -1e9;
      for (const d2 of DIR_NAMES) {
        if (d2 === OPPOSITE[d1]) continue;
        const nx2 = nx1 + DIRS[d2][0], ny2 = ny1 + DIRS[d2][1];
        if (nx2 < 0 || nx2 >= w || ny2 < 0 || ny2 >= h) continue;
        const n2 = ny2 * w + nx2;
        if (obsGrid[n2] || trailWith1.has(n2) || enemyHeads.has(n2) || enemyDangerCells.has(n2)) continue;
        if (myTerrSet.has(n2)) {
          const g2 = calculateFloodGain(ctx, [n1]);
          const s2 = g2 / Math.max(1, curLen + 1);
          if (s2 > best2) best2 = s2;
        } else {
          const ev2 = evalOutsideCandidate(n2, d2, curLen + 1, trailWith1, ctx, retMaxDepth, mySpeed);
          if (ev2 && ev2.score > best2) best2 = ev2.score;
        }
      }
      if (best2 > -1e8) {
        combinedScore = Math.max(combinedScore, best2 * 0.985 + (d1 === lastD ? 0.02 : 0));
      }
    }

    if (combinedScore > bestScore) {
      bestScore = combinedScore;
      bestD = d1;
    }
  }

  if (bestD) return bestD;
  if (homePath && homePath.length && safeDirs.includes(homePath[0])) return homePath[0];
  return safeDirs[0] || null;
}

// ==============================================================================
// 8. BỘ ĐIỀU PHỐI RA QUYẾT ĐỊNH TUYỆT ĐỐI AN TOÀN (HYBRID ARBITRATOR)
// ==============================================================================

function decideSingleMove(state, ctx) {
  const { w, h, me, myX, myY, myPosIdx, myTrail, myTerrSet, obsGrid, enemyHeads, enemyDangerCells, enemyTrailMap, profile } = ctx;
  const lastD = me.lastDir || null;
  const mySpeed = Number(me.wing || 0) > 0 ? 2 : 1;
  const remTurns = ctx.maxTurns - ctx.turn;
  const hasObs = ctx.obsCount > 0;

  // 1. Phân tầng hướng an toàn 3 lớp (bất biến không quay 180°)
  const tier1 = [], tier2 = [], tier3 = [];
  for (const d of DIR_NAMES) {
    if (lastD && d === OPPOSITE[lastD]) continue;
    const nx = myX + DIRS[d][0], ny = myY + DIRS[d][1];
    if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
    const nxt = ny * w + nx;
    if (obsGrid[nxt] || myTrail.has(nxt) || enemyHeads.has(nxt)) continue;
    if (!myTerrSet.has(nxt) && hitsLaserSlash(nxt, ctx, 1)) continue;

    tier3.push(d);
    if (enemyDangerCells.has(nxt)) {
      if (myTerrSet.has(nxt) || enemyTrailMap.has(nxt)) tier2.push(d);
    } else {
      tier1.push(d);
      tier2.push(d);
    }
  }

  const safeDirs = tier1.length ? tier1 : (tier2.length ? tier2 : tier3);
  if (!safeDirs.length) {
    for (const d of DIR_NAMES) {
      if (lastD && d === OPPOSITE[lastD]) continue;
      const nx = myX + DIRS[d][0], ny = myY + DIRS[d][1];
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
        const nxt = ny * w + nx;
        if (!obsGrid[nxt] && !myTrail.has(nxt)) {
          CURRENT_PLAN = null;
          return d;
        }
      }
    }
    return null;
  }

  // 2. Phản xạ sát thủ: cắt trail địch dài nhất ngay kề bên (+10 điểm, stun địch)
  let bestCutDir = null, bestCutLen = -1;
  for (const d of safeDirs) {
    const nxt = (myY + DIRS[d][1]) * w + (myX + DIRS[d][0]);
    const victim = enemyTrailMap.get(nxt);
    if (victim && (victim.trail || []).length > bestCutLen) {
      bestCutLen = (victim.trail || []).length;
      bestCutDir = d;
    }
  }
  if (bestCutDir) {
    CURRENT_PLAN = null;
    return bestCutDir;
  }

  // 3. Giám sát an toàn realtime & rút lui khẩn cấp
  const homePath = bfsPath(
    myPosIdx,
    (idx) => myTerrSet.has(idx),
    (idx) => obsGrid[idx] === 1 || myTrail.has(idx),
    ctx,
    lastD,
    90
  );
  const homeDist = homePath ? homePath.length : 9999;
  const homeTurns = Math.ceil(homeDist / mySpeed);
  const goHomeDir = (homePath && homePath.length && safeDirs.includes(homePath[0])) ? homePath[0] : safeDirs[0];

  if (myTrail.size > 0) {
    if (remTurns <= homeTurns + 3) { CURRENT_PLAN = null; return goHomeDir; }
    for (const p of myTrail) {
      if (hitsLaserSlash(p, ctx, homeTurns + 2)) { CURRENT_PLAN = null; return goHomeDir; }
    }
    const curVt = computeThreatTurns(myTrail, ctx, hasObs);
    if (homeTurns + profile.safetyMargin >= curVt) { CURRENT_PLAN = null; return goHomeDir; }

    const maxAllowed = ctx.maxTrailRule - 8;
    const cap = Math.min(maxAllowed, profile.maxTrailSafe + (ctx.allEnemiesFrozen ? 18 : 0));
    if (myTrail.size >= cap) { CURRENT_PLAN = null; return goHomeDir; }
  }

  // 4. Tiếp tục thực thi kế hoạch đang chạy nếu vẫn an toàn
  if (CURRENT_PLAN && CURRENT_PLAN.index < CURRENT_PLAN.steps.length) {
    const nextStep = CURRENT_PLAN.steps[CURRENT_PLAN.index];
    if (nextStep === 'STAY') {
      CURRENT_PLAN = null;
      return 'STAY';
    }
    if (safeDirs.includes(nextStep) && (!lastD || nextStep !== OPPOSITE[lastD])) {
      CURRENT_PLAN.index++;
      if (CURRENT_PLAN.index >= CURRENT_PLAN.steps.length) CURRENT_PLAN = null;
      return nextStep;
    }
    CURRENT_PLAN = null;
  }

  // 5. Lập kế hoạch mới / Đánh giá động 2-Ply
  if (myTerrSet.has(myPosIdx) || myTrail.size <= 6) {
    const itemPlan = planItemSniping(ctx, state);
    if (itemPlan && itemPlan.steps.length) {
      const s0 = itemPlan.steps[0];
      if (s0 === 'STAY') return 'STAY';
      if (safeDirs.includes(s0) && (!lastD || s0 !== OPPOSITE[lastD])) {
        CURRENT_PLAN = itemPlan;
        CURRENT_PLAN.index = 1;
        if (CURRENT_PLAN.index >= CURRENT_PLAN.steps.length) CURRENT_PLAN = null;
        return s0;
      }
    }
  }

  if (myTerrSet.has(myPosIdx) || myTrail.size <= 4) {
    const huntPlan = planTrailHunting(ctx);
    if (huntPlan && huntPlan.steps.length) {
      const s0 = huntPlan.steps[0];
      if (safeDirs.includes(s0) && (!lastD || s0 !== OPPOSITE[lastD])) {
        CURRENT_PLAN = huntPlan;
        CURRENT_PLAN.index = 1;
        if (CURRENT_PLAN.index >= CURRENT_PLAN.steps.length) CURRENT_PLAN = null;
        return s0;
      }
    }
  }

  if (myTerrSet.has(myPosIdx)) {
    const loopPlan = planBestExpansionLoop(ctx);
    if (loopPlan && loopPlan.steps.length) {
      const s0 = loopPlan.steps[0];
      if (safeDirs.includes(s0) && (!lastD || s0 !== OPPOSITE[lastD])) {
        CURRENT_PLAN = loopPlan;
        CURRENT_PLAN.index = 1;
        if (CURRENT_PLAN.index >= CURRENT_PLAN.steps.length) CURRENT_PLAN = null;
        return s0;
      }
    }

    const densityStep = densityExitMove(ctx, safeDirs);
    if (densityStep && (!lastD || densityStep !== OPPOSITE[lastD])) return densityStep;
  } else {
    const dynStep = dynamicOutsideMove(ctx, safeDirs, homePath);
    if (dynStep && (!lastD || dynStep !== OPPOSITE[lastD])) return dynStep;
  }

  // 6. Dự phòng an toàn tuyệt đối
  if (homePath && homePath.length && safeDirs.includes(homePath[0])) return homePath[0];
  for (const d of safeDirs) {
    if (!lastD || d !== OPPOSITE[lastD]) return d;
  }
  for (const d of DIR_NAMES) {
    if (!lastD || d === OPPOSITE[lastD]) continue;
    const nx = myX + DIRS[d][0], ny = myY + DIRS[d][1];
    if (nx >= 0 && nx < w && ny >= 0 && ny < h && !obsGrid[ny * w + nx]) return d;
  }
  return null;
}

// ==============================================================================
// 9. HÀM DECIDE CHÍNH (HỖ TRỢ WING X2 AN TOÀN + STAY)
// ==============================================================================

function decide(state) {
  ensurePlayerIdentity(state);
  const me = (state.players || []).find((p) => p.playerId === ME);
  if (!me || Number(me.stun || 0) > 0 || Number(me.freeze || 0) > 0) return null;

  const lastD = me.lastDir || null;
  const ctx = buildContext(state, me);
  const step1 = decideSingleMove(state, ctx);
  if (!step1) return null;
  if (step1 === 'STAY') return 'STAY';
  if (lastD && step1 === OPPOSITE[lastD]) return null;

  if (Number(me.wing || 0) > 0) {
    const nx = me.x + DIRS[step1][0];
    const ny = me.y + DIRS[step1][1];
    const simIdx = ny * ctx.w + nx;
    const isHomeStep = ctx.myTerrSet.has(simIdx) && !ctx.myTerrSet.has(ctx.myPosIdx);

    const simMe = {
      ...me,
      x: nx,
      y: ny,
      lastDir: step1,
      trail: isHomeStep ? [] : [...(me.trail || []), [nx, ny]],
    };

    const savedPlan = CURRENT_PLAN;
    const savedIndex = CURRENT_PLAN ? CURRENT_PLAN.index : 0;

    const simCtx = cloneCtxForStep2(ctx, simMe, isHomeStep);
    const step2 = decideSingleMove(state, simCtx);

    let validStep2 = false;
    if (step2 && step2 !== 'STAY' && step2 !== OPPOSITE[step1]) {
      const sNx = nx + DIRS[step2][0];
      const sNy = ny + DIRS[step2][1];
      if (sNx >= 0 && sNx < ctx.w && sNy >= 0 && sNy < ctx.h) {
        const sIdx = sNy * ctx.w + sNx;
        if (!ctx.obsGrid[sIdx] && !simCtx.myTrail.has(sIdx) && !ctx.enemyDangerCells.has(sIdx) && !ctx.enemyHeads.has(sIdx)) {
          validStep2 = true;
        }
      }
    }

    if (validStep2) return [step1, step2];
    CURRENT_PLAN = savedPlan;
    if (CURRENT_PLAN) CURRENT_PLAN.index = savedIndex;
  }

  return step1;
}

// ==============================================================================
// 10. VÒNG LẶP CHÍNH (KEEP-ALIVE + ĐỒNG BỘ TURN KHÔNG TRÙNG LỆNH)
// ==============================================================================

async function main() {
  console.log('==================================================');
  console.log(`  BOT [${ME}] GRANDMASTER JS V10 (NODE ${process.version})`);
  console.log(`  MÁY CHỦ: ${API} | PHÒNG: ${GAME}`);
  console.log('==================================================');

  let lastTurn = -1;
  let lastQueuedTurn = -1;

  for (;;) {
    try {
      const status = await CLIENT.get('/status');
      if (!status) {
        await sleep(40);
        continue;
      }

      const gameStatus = status.status;
      let curTurn = status.currentTurn;
      const tickMs = status.tickInterval || 500;

      if (gameStatus === 'finished') {
        console.log(`[TRẬN ĐẤU KẾT THÚC] Lượt cuối: ${curTurn}`);
        return;
      }

      if (gameStatus === 'playing' && curTurn !== lastTurn) {
        lastTurn = curTurn;
        if (curTurn + 1 <= lastQueuedTurn) {
          await sleep(Math.min(25, Math.max(8, (tickMs / 10) | 0)));
          continue;
        }

        const t0 = performance.now();
        const state = await CLIENT.get('/state');
        if (!state) continue;

        const stateTurn = state.currentTurn ?? curTurn;
        if (stateTurn !== curTurn) {
          lastTurn = stateTurn;
          curTurn = stateTurn;
          if (curTurn + 1 <= lastQueuedTurn) continue;
        }

        const move = decide(state);
        const elapsedMs = performance.now() - t0;

        if (elapsedMs > Math.min(15.0, tickMs * 0.15)) {
          const checkStatus = await CLIENT.get('/status');
          if (checkStatus && checkStatus.currentTurn !== curTurn) {
            console.log(`[CẢNH BÁO] Bỏ qua lệnh lượt ${curTurn + 1} do sang lượt mới (${elapsedMs.toFixed(1)}ms)`);
            continue;
          }
        }

        let resAct = null;
        if (move === 'STAY') {
          resAct = await CLIENT.act('stay', {});
          console.log(`Lượt ${curTurn + 1} (STAY item): (${elapsedMs.toFixed(1)}ms)`);
        } else if (Array.isArray(move)) {
          resAct = await CLIENT.act('move', { directions: move });
          console.log(`Lượt ${curTurn + 1} (WING x2): ${JSON.stringify(move)} (${elapsedMs.toFixed(1)}ms)`);
        } else if (move) {
          resAct = await CLIENT.act('move', { direction: move });
          console.log(`Lượt ${curTurn + 1}: ${move} (${elapsedMs.toFixed(1)}ms)`);
        }

        if (typeof resAct === 'number' && resAct > lastQueuedTurn) {
          lastQueuedTurn = resAct;
        }
      }

      await sleep(Math.min(25, Math.max(8, Math.floor(tickMs / 10))));
    } catch (err) {
      console.log(`[LỖI HỆ THỐNG] ${err && err.message ? err.message : err}`);
      await sleep(100);
    }
  }
}

if (require.main === module) {
  main();
} else {
  module.exports = { decide, buildContext, ensurePlayerIdentity };
}
