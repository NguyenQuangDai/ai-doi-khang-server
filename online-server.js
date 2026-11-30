"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const express = require("express");
const { Server } = require("socket.io");

const ROOT = __dirname;
const CORE_DIR = path.join(ROOT, "app");
const CORE_WEB_DIR = path.join(CORE_DIR, "web");
const PUBLIC_DIR = path.join(ROOT, "public");
const BOT_TMP_DIR = path.join(ROOT, "tmp_bots");
const CORE_PORT = Number(process.env.GAME_PORT) || 4100;
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const ROOM_CAPACITY = 4;
const ROOM_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_BYTES = 64 * 1024;
const MAX_CHAT_LENGTH = 500;
const CORE_URL = `http://127.0.0.1:${CORE_PORT}`;
const BOT_UPLOADS_LOCAL = !IS_PRODUCTION;

const rooms = new Map();
const sessions = new Map();
let activeRoomId = null;
let startInProgress = false;
let coreProcess = null;
let io;
let pollBusy = false;
let coreInfoCache;
let coreInfoCacheAt = 0;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes) => crypto.randomBytes(bytes).toString("hex");

function isLoopback(req) {
  const address = req.socket.remoteAddress || "";
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
}

function getToken(req) {
  const authorization = req.get("authorization") || "";
  return authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : req.get("x-room-token");
}

function requireSession(req, res, next) {
  const session = sessions.get(getToken(req));
  if (!session) {
    res.status(401).json({ error: "Phiên phòng không hợp lệ hoặc đã hết hạn." });
    return;
  }
  req.session = session;
  next();
}

function normalizeName(value) {
  if (typeof value !== "string") throw new HttpError(400, "Tên hiển thị không hợp lệ.");
  const name = value.trim().replace(/\s+/g, " ");
  if (!name || name.length > 24) {
    throw new HttpError(400, "Tên hiển thị phải có từ 1 đến 24 ký tự.");
  }
  return name;
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const key = crypto.scryptSync(password, salt, 32);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

function verifyPassword(password, storedHash) {
  const [saltHex, keyHex] = storedHash.split(":");
  const expected = Buffer.from(keyHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), 32);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function coreRequest(route, options = {}) {
  const response = await fetch(`${CORE_URL}${route}`, {
    method: options.method || "GET",
    headers: options.body
      ? { "content-type": "application/json" }
      : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout || 5000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new HttpError(
      response.status,
      body.error || `Game core trả về lỗi ${response.status}.`,
    );
  }
  return body;
}

async function getCoreInfo() {
  if (coreInfoCache && Date.now() - coreInfoCacheAt < 5000) return coreInfoCache;
  coreInfoCache = await coreRequest("/api/kit/info");
  coreInfoCacheAt = Date.now();
  return coreInfoCache;
}

function publicCoreInfo(info) {
  return {
    gameId: info.gameId,
    maps: info.maps || [],
    botLevels: info.botLevels || [],
    defaults: info.defaults || {},
    codeEditor: false,
  };
}

function touchRoom(room) {
  room.lastActiveAt = Date.now();
  if (room.expiryTimer) clearTimeout(room.expiryTimer);
  room.expiryTimer = setTimeout(() => {
    if (activeRoomId === room.id && room.gameStatus === "playing") {
      touchRoom(room);
      return;
    }
    void deleteRoom(room.id);
  }, ROOM_TTL_MS);
  room.expiryTimer.unref?.();
}

function roomSnapshot(room, includePrivate = false) {
  return {
    roomId: room.id,
    hostPlayerId: room.hostPlayerId,
    playerCount: room.members.length,
    capacity: ROOM_CAPACITY,
    createdAt: room.createdAt,
    lastActiveAt: room.lastActiveAt,
    expiresAt: room.lastActiveAt + ROOM_TTL_MS,
    status: room.gameStatus,
    settings: room.settings,
    members: room.members.map((member) => ({
      playerId: member.id,
      displayName: member.displayName,
      isHost: member.id === room.hostPlayerId,
      ready: member.ready,
      botType: member.customBot ? member.customBot.language : member.botLevel ? "builtin" : null,
      botLevel: member.botLevel,
      status: member.ready ? "Đã nộp bot" : "Chờ bot",
    })),
    result: room.result,
    game: room.gameState,
    submissionLog: room.submissionLog,
    runnerOutput: includePrivate ? room.runnerOutput : undefined,
  };
}

function lobbySnapshot() {
  return [...rooms.values()]
    .filter((room) => room.gameStatus !== "closed")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((room) => ({
      roomId: room.id,
      playerCount: room.members.length,
      capacity: ROOM_CAPACITY,
      status: room.gameStatus,
      hostName: room.members.find((member) => member.id === room.hostPlayerId)?.displayName || "Chủ phòng",
      createdAt: room.createdAt,
    }));
}

function emitLobby() {
  io?.emit("lobby:update", lobbySnapshot());
}

function emitRoom(room) {
  if (!io || !room) return;
  io.to(`room:${room.id}`).emit("room:update", roomSnapshot(room));
  emitLobby();
}

function getMember(room, playerId) {
  return room.members.find((member) => member.id === playerId);
}

function requireRoomSession(req, roomId) {
  const room = rooms.get(roomId);
  if (!room) throw new HttpError(404, "Không tìm thấy phòng.");
  if (req.session.roomId !== roomId || !getMember(room, req.session.playerId)) {
    throw new HttpError(403, "Bạn không thuộc phòng này.");
  }
  return room;
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new HttpError(400, "Mật khẩu phòng phải có ít nhất 8 ký tự.");
  }
}

function createSession(room, member) {
  const token = randomHex(32);
  sessions.set(token, {
    token,
    roomId: room.id,
    playerId: member.id,
    isHost: member.id === room.hostPlayerId,
  });
  return token;
}

function createRoomState(id, passwordHash, member) {
  const now = Date.now();
  return {
    id,
    passwordHash,
    hostPlayerId: member.id,
    members: [member],
    createdAt: now,
    lastActiveAt: now,
    expiryTimer: null,
    gameStatus: "waiting",
    gameState: null,
    result: null,
    settings: { mapId: null, tickInterval: 750, maxTurns: 200 },
    submissionLog: [],
    runnerOutput: [],
    botProcess: null,
    botFile: null,
    seatMap: [],
    lastTurn: -1,
  };
}

async function deleteRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  if (room.expiryTimer) clearTimeout(room.expiryTimer);
  if (activeRoomId === roomId) {
    if (room.botProcess) stopBot(room);
    await coreRequest("/api/kit/stop", { method: "POST" }).catch((error) =>
      console.error("Could not stop game core while closing room:", error.message),
    );
    activeRoomId = null;
  }
  try {
    await fs.promises.rm(path.join(BOT_TMP_DIR, roomId), { recursive: true, force: true });
  } catch (error) {
    console.error("Could not remove temporary room bot files:", error.message);
  }
  for (const [token, session] of sessions) {
    if (session.roomId === roomId) sessions.delete(token);
  }
  room.gameStatus = "closed";
  rooms.delete(roomId);
  emitLobby();
}

function appendOutput(room, stream, chunk) {
  const text = chunk.toString("utf8");
  room.runnerOutput.push({ stream, text: text.slice(0, 4000), at: Date.now() });
  if (room.runnerOutput.length > 100) room.runnerOutput.splice(0, room.runnerOutput.length - 100);
  io?.to(`player:${room.hostPlayerId}`).emit("room:output", room.runnerOutput.slice(-1)[0]);
}

function stopBot(room) {
  const child = room.botProcess;
  if (!child) return;
  room.botProcess = null;
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const killTimer = setTimeout(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  }, 2000);
  killTimer.unref?.();
}

function safeChildEnvironment(bot, playerId, playerToken, gameId) {
  const env = {
    API_URL: `${CORE_URL}/api`,
    GAME_ID: gameId,
    PLAYER_ID: playerId,
    PLAYER_TOKEN: playerToken,
    PATH: process.env.PATH || "",
  };
  for (const key of ["SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (bot.language === "py") {
    env.PYTHONIOENCODING = "utf-8";
    env.PYTHONUNBUFFERED = "1";
  }
  return env;
}

function getRuntime(language) {
  if (process.platform === "win32") {
    const candidate =
      language === "js"
        ? path.join(ROOT, "runtime", "node.exe")
        : path.join(ROOT, "runtime", "python", "python.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return language === "js" ? "node" : "python3";
}

function startBot(room, member, coreInfo) {
  const bot = member.customBot;
  if (!bot || !room.botFile) return;
  const human = (coreInfo.humans || []).find((player) => player.code === "me");
  if (!human) throw new Error("Game core did not provide the host player token.");
  const executable = getRuntime(bot.language);
  const args = bot.language === "js" ? [room.botFile] : [room.botFile];
  const child = spawn(executable, args, {
    cwd: ROOT,
    env: safeChildEnvironment(bot, "me", human.token, coreInfo.gameId),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  room.botProcess = child;
  child.stdout.on("data", (chunk) => appendOutput(room, "stdout", chunk));
  child.stderr.on("data", (chunk) => appendOutput(room, "stderr", chunk));
  child.on("error", (error) => appendOutput(room, "system", `Không chạy được bot: ${error.message}`));
  child.on("exit", (code, signal) => {
    if (room.botProcess === child) room.botProcess = null;
    appendOutput(room, "system", `Bot kết thúc (code=${code}, signal=${signal || "none"}).`);
  });
}

async function finishActiveRoom(room, status) {
  stopBot(room);
  if (room.botFile) {
    try {
      await fs.promises.unlink(room.botFile);
    } catch (error) {
      if (error.code !== "ENOENT") console.error("Could not remove bot source after match:", error.message);
    }
    room.botFile = null;
  }
  let result = null;
  try {
    result = await coreRequest("/api/game/local/result");
    const names = new Map(
      room.seatMap.map((seat) => [
        seat.gamePlayerId,
        getMember(room, seat.playerId)?.displayName || seat.gamePlayerId,
      ]),
    );
    result.finalScores?.forEach((score) => {
      if (names.has(score.playerId)) score.name = names.get(score.playerId);
    });
  } catch (error) {
    console.error("Could not load finished game result:", error.message);
  }
  room.result = result;
  room.gameStatus = "finished";
  room.gameState = { status, state: null, leaderboard: result?.finalScores || [] };
  room.members.forEach((member) => {
    member.ready = false;
    member.botLevel = null;
    member.customBot = null;
  });
  activeRoomId = null;
  room.lastTurn = -1;
  room.submissionLog.push({ event: "finished", at: Date.now(), result });
  touchRoom(room);
  emitRoom(room);
  io?.emit("game:end", { gameId: "local", result });
}

async function pollGame() {
  if (pollBusy || !activeRoomId) return;
  const room = rooms.get(activeRoomId);
  if (!room) {
    activeRoomId = null;
    return;
  }
  pollBusy = true;
  try {
    const [status, state, leaderboard] = await Promise.all([
      coreRequest("/api/game/local/status"),
      coreRequest("/api/game/local/state"),
      coreRequest("/api/game/local/leaderboard"),
    ]);
    room.gameStatus = status.status;
    const names = new Map(
      room.seatMap.map((seat) => [
        seat.gamePlayerId,
        getMember(room, seat.playerId)?.displayName || seat.gamePlayerId,
      ]),
    );
    const scores = leaderboard.leaderboard || [];
    scores.forEach((score) => {
      if (names.has(score.playerId)) score.name = names.get(score.playerId);
    });
    room.gameState = { status, state, leaderboard: scores };
    if (status.currentTurn > room.lastTurn) {
      room.lastTurn = status.currentTurn;
      io?.emit("game:tick:complete", {
        gameId: "local",
        turn: status.currentTurn,
        message: "Lượt game đã cập nhật.",
      });
    }
    if (status.currentTurn >= 1 && room.botFile) {
      try {
        await fs.promises.unlink(room.botFile);
        room.botFile = null;
        room.submissionLog.push({ event: "source-deleted", turn: status.currentTurn, at: Date.now() });
        appendOutput(room, "system", "Đã xóa file mã nguồn sau lượt 1.");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        room.botFile = null;
      }
    }
    if (status.status === "finished") {
      await finishActiveRoom(room, status);
    } else {
      emitRoom(room);
    }
  } finally {
    pollBusy = false;
  }
}

async function startRoom(room, settings) {
  if (activeRoomId || startInProgress) {
    throw new HttpError(409, "Đang có một trận khác; phòng này có thể bắt đầu khi trận đó kết thúc.");
  }
  startInProgress = true;
  let matchCreated = false;
  try {
    if (room.gameStatus === "playing" || room.gameStatus === "starting") {
      throw new HttpError(409, "Phòng đang có trận đấu.");
    }
    if (room.members.length < 2) throw new HttpError(400, "Cần ít nhất 2 người chơi để bắt đầu.");
    if (room.members.some((member) => !member.ready)) {
      throw new HttpError(400, "Mọi người chơi cần chọn bot trước khi bắt đầu.");
    }
    const info = await getCoreInfo();
    const mapId = settings.mapId || info.maps?.[0]?.id;
    if (!info.maps?.some((map) => map.id === mapId)) {
      throw new HttpError(400, "Bản đồ không hợp lệ.");
    }
    const tickInterval = Number(settings.tickInterval);
    const maxTurns = Number(settings.maxTurns);
    if (!Number.isInteger(tickInterval) || tickInterval < 50 || tickInterval > 60000) {
      throw new HttpError(400, "Thời gian mỗi lượt phải từ 50 đến 60000 ms.");
    }
    if (!Number.isInteger(maxTurns) || maxTurns < 10 || maxTurns > 5000) {
      throw new HttpError(400, "Số lượt tối đa phải từ 10 đến 5000.");
    }
    const customMember = room.members.find((member) => member.customBot);
    if (customMember && (IS_PRODUCTION || customMember.id !== room.hostPlayerId)) {
      throw new HttpError(403, "Bot tải lên chỉ chạy bởi chủ phòng trên máy local.");
    }
    const seats = room.members.map((member) =>
      member.customBot ? "me" : `bot:${member.botLevel}`,
    );
    room.settings = { mapId, tickInterval, maxTurns };
    room.result = null;
    room.runnerOutput = [];
    room.gameStatus = "starting";
    room.lastTurn = -1;
    room.seatMap = room.members.map((member, index) => ({
      playerId: member.id,
      gamePlayerId: member.customBot ? "me" : `bot-${index + 1}`,
    }));
    activeRoomId = room.id;
    touchRoom(room);
    emitRoom(room);
    await coreRequest("/api/kit/match", {
      method: "POST",
      body: { seats, preset: mapId, tickInterval, maxTurns },
    });
    matchCreated = true;
    await coreRequest("/api/kit/start", { method: "POST" });
    room.gameStatus = "playing";
    if (customMember) {
      room.botFile = customMember.customBot.filePath;
      startBot(room, customMember, info);
    }
    emitRoom(room);
    io?.emit("kit:match", { gameId: info.gameId });
  } catch (error) {
    if (room.botProcess) stopBot(room);
    if (activeRoomId === room.id) {
      activeRoomId = null;
      room.gameStatus = "waiting";
      emitRoom(room);
    }
    if (matchCreated) {
      await coreRequest("/api/kit/stop", { method: "POST" }).catch((stopError) =>
        console.error("Could not stop a failed match start:", stopError.message),
      );
    }
    throw error;
  } finally {
    startInProgress = false;
  }
}

function pythonExecutable() {
  if (process.platform === "win32") {
    const candidate = path.join(ROOT, "runtime", "python", "python.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "python3";
}

function validateBotCode(code, language) {
  if (language === "js") {
    try {
      new vm.Script(code, { filename: "submitted-bot.js" });
    } catch (error) {
      throw new HttpError(400, `JavaScript không hợp lệ: ${error.message}`);
    }
    return;
  }
  const result = spawnSync(
    pythonExecutable(),
    ["-I", "-c", "import ast,sys; ast.parse(sys.stdin.read())"],
    { input: code, encoding: "utf8", timeout: 3000, windowsHide: true },
  );
  if (result.error) {
    throw new HttpError(503, `Không kiểm tra được cú pháp Python: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new HttpError(400, `Python không hợp lệ: ${(result.stderr || "lỗi cú pháp").trim()}`);
  }
}

async function saveBotSubmission(req, room) {
  if (!BOT_UPLOADS_LOCAL || !isLoopback(req)) {
    throw new HttpError(403, "Tải code JS/Python chỉ bật trên máy local và không hỗ trợ trên Render.");
  }
  const member = getMember(room, req.session.playerId);
  if (!member || member.id !== room.hostPlayerId) {
    throw new HttpError(403, "Chỉ chủ phòng local được chạy code bot tải lên.");
  }
  if (room.gameStatus === "playing" || room.gameStatus === "starting") {
    throw new HttpError(409, "Không thể thay bot khi trận đang chạy.");
  }
  if (typeof req.body.code !== "string" || !req.body.code.trim()) {
    throw new HttpError(400, "Hãy dán code bot hoặc chọn tệp.");
  }
  const code = req.body.code;
  const size = Buffer.byteLength(code, "utf8");
  if (size >= MAX_CODE_BYTES) throw new HttpError(413, "Code bot phải nhỏ hơn 64 KB.");
  const languageOption = req.body.language || "auto";
  let language = languageOption;
  if (language === "auto") {
    const fileName = String(req.body.fileName || "");
    const hasPythonSyntax =
      /^\s*def\s+\w+\s*\(/m.test(code) ||
      /^\s*from\s+[\w.]+\s+import\b/m.test(code) ||
      /^\s*import\s+[\w.]+(?:\s*,\s*[\w.]+)*\s*$/m.test(code);
    if (/\.py$/i.test(fileName) || hasPythonSyntax) {
      language = "py";
    } else {
      language = "js";
    }
  }
  if (!["js", "py"].includes(language)) {
    throw new HttpError(400, "Ngôn ngữ phải là JavaScript, Python hoặc Tự nhận diện.");
  }
  const fileName = String(req.body.fileName || "");
  if (fileName && !new RegExp(`\\.${language}$`, "i").test(fileName)) {
    throw new HttpError(400, `Tệp phải có phần mở rộng .${language}.`);
  }
  validateBotCode(code, language);
  const roomDir = path.join(BOT_TMP_DIR, room.id);
  await fs.promises.mkdir(roomDir, { recursive: true });
  const filePath = path.join(roomDir, `${member.id}.${language}`);
  await fs.promises.writeFile(filePath, code, { encoding: "utf8", mode: 0o600 });
  member.customBot = { language, filePath, size };
  member.botLevel = null;
  member.ready = true;
  room.submissionLog.push({
    playerId: member.id,
    displayName: member.displayName,
    language: language === "js" ? "JavaScript" : "Python",
    size,
    at: Date.now(),
  });
  touchRoom(room);
  emitRoom(room);
  return { language, size };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function ensureCore() {
  const entry = path.join(CORE_DIR, "server.js");
  coreProcess = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(CORE_PORT),
      START_COUNTDOWN_MS: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  coreProcess.stdout.on("data", (data) => process.stdout.write(`[game-core] ${data}`));
  coreProcess.stderr.on("data", (data) => process.stderr.write(`[game-core] ${data}`));
  coreProcess.on("error", (error) => console.error("Could not start game core:", error));
  coreProcess.on("exit", (code, signal) => {
    console.error(`Game core exited (code=${code}, signal=${signal || "none"}).`);
    coreProcess = null;
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (!coreProcess || coreProcess.exitCode !== null) {
      throw new Error(`Game core exited before becoming ready. Port ${CORE_PORT} may already be in use.`);
    }
    try {
      await coreRequest("/api/kit/info", { timeout: 1000 });
      return;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      await delay(200);
    }
  }
  throw new Error(`Game core did not become ready on 127.0.0.1:${CORE_PORT}.`);
}

function createApp() {
  const app = express();
  const server = http.createServer(app);
  io = new Server(server, { serveClient: true });
  app.use(express.json({ limit: "70kb" }));

  app.get("/api/config", (req, res) => {
    res.json({
      botUploadsLocalOnly: BOT_UPLOADS_LOCAL,
      roomCapacity: ROOM_CAPACITY,
      roomTtlMs: ROOM_TTL_MS,
    });
  });
  app.get("/api/maps", asyncRoute(async (req, res) => {
    res.json(publicCoreInfo(await getCoreInfo()));
  }));
  app.get("/api/rooms", (req, res) => res.json({ rooms: lobbySnapshot() }));
  app.post("/api/rooms", asyncRoute(async (req, res) => {
    const displayName = normalizeName(req.body?.displayName);
    validatePassword(req.body?.password);
    if (rooms.size >= 200) throw new HttpError(503, "Đã đạt giới hạn phòng hiện tại.");
    let id = randomHex(8);
    while (rooms.has(id)) id = randomHex(8);
    const member = { id: randomHex(8), displayName, ready: false, botLevel: null, customBot: null };
    const room = createRoomState(id, hashPassword(req.body.password), member);
    rooms.set(id, room);
    const token = createSession(room, member);
    touchRoom(room);
    emitRoom(room);
    res.status(201).json({
      room: { ...roomSnapshot(room), currentPlayerId: member.id, isHost: true },
      sessionToken: token,
    });
  }));
  app.post("/api/rooms/:roomId/join", asyncRoute(async (req, res) => {
    const room = rooms.get(req.params.roomId);
    if (!room) throw new HttpError(404, "Không tìm thấy phòng.");
    if (room.gameStatus === "playing" || room.gameStatus === "starting") {
      throw new HttpError(409, "Trận đang diễn ra; hiện không thể vào thêm người chơi.");
    }
    if (room.members.length >= ROOM_CAPACITY) throw new HttpError(409, "Phòng đã đủ 4 người.");
    if (typeof req.body?.password !== "string" || !verifyPassword(req.body.password, room.passwordHash)) {
      throw new HttpError(403, "Mật khẩu phòng không chính xác.");
    }
    const member = {
      id: randomHex(8),
      displayName: normalizeName(req.body?.displayName),
      ready: false,
      botLevel: null,
      customBot: null,
    };
    room.members.push(member);
    const token = createSession(room, member);
    touchRoom(room);
    emitRoom(room);
    res.status(201).json({
      room: { ...roomSnapshot(room), currentPlayerId: member.id, isHost: false },
      sessionToken: token,
    });
  }));
  app.get("/api/rooms/:roomId", requireSession, (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    res.json({
      room: {
        ...roomSnapshot(room, req.session.isHost),
        currentPlayerId: req.session.playerId,
        isHost: req.session.playerId === room.hostPlayerId,
      },
    });
  });
  app.post("/api/rooms/:roomId/bot", requireSession, asyncRoute(async (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    const member = getMember(room, req.session.playerId);
    if (room.gameStatus === "playing" || room.gameStatus === "starting") {
      throw new HttpError(409, "Trận đang diễn ra.");
    }
    const levels = (await getCoreInfo()).botLevels || [];
    if (!levels.some((level) => level.id === req.body?.botLevel)) {
      throw new HttpError(400, "Bot tích hợp không hợp lệ.");
    }
    if (member.customBot) {
      try {
        await fs.promises.unlink(member.customBot.filePath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    member.customBot = null;
    member.botLevel = req.body.botLevel;
    member.ready = true;
    room.submissionLog.push({
      playerId: member.id,
      displayName: member.displayName,
      language: `Bot tích hợp: ${req.body.botLevel}`,
      at: Date.now(),
    });
    touchRoom(room);
    emitRoom(room);
    res.json({ room: roomSnapshot(room) });
  }));
  app.post("/api/rooms/:roomId/submit", requireSession, asyncRoute(async (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    const submission = await saveBotSubmission(req, room);
    res.json({ success: true, ...submission, room: roomSnapshot(room, true) });
  }));
  app.post("/api/rooms/:roomId/start", requireSession, asyncRoute(async (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    if (req.session.playerId !== room.hostPlayerId) {
      throw new HttpError(403, "Chỉ chủ phòng được bắt đầu trận.");
    }
    await startRoom(room, req.body || {});
    res.json({ success: true, room: roomSnapshot(room, true) });
  }));
  app.post("/api/rooms/:roomId/replay", requireSession, (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    if (req.session.playerId !== room.hostPlayerId) {
      throw new HttpError(403, "Chỉ chủ phòng được khởi tạo lượt chơi lại.");
    }
    touchRoom(room);
    res.json({ success: true, room: roomSnapshot(room, true) });
  });
  app.post("/api/rooms/:roomId/chat", requireSession, (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > MAX_CHAT_LENGTH) {
      throw new HttpError(400, "Tin nhắn phải có từ 1 đến 500 ký tự.");
    }
    const message = {
      id: randomHex(8),
      playerId: req.session.playerId,
      displayName: getMember(room, req.session.playerId).displayName,
      text,
      at: Date.now(),
    };
    room.chat ||= [];
    room.chat.push(message);
    if (room.chat.length > 100) room.chat.shift();
    touchRoom(room);
    io.to(`room:${room.id}`).emit("room:chat", message);
    res.status(201).json({ message });
  });
  app.get("/api/rooms/:roomId/chat", requireSession, (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    res.json({ messages: room.chat || [] });
  });
  app.post("/api/rooms/:roomId/close", requireSession, asyncRoute(async (req, res) => {
    const room = requireRoomSession(req, req.params.roomId);
    if (req.session.playerId !== room.hostPlayerId) {
      throw new HttpError(403, "Chỉ chủ phòng được đóng phòng.");
    }
    await deleteRoom(room.id);
    res.json({ success: true });
  }));

  app.get("/api/kit/info", asyncRoute(async (req, res) => {
    res.json(publicCoreInfo(await getCoreInfo()));
  }));
  app.get("/api/kit/actions", asyncRoute(async (req, res) => {
    const player = String(req.query.player || "me").replace(/[^a-zA-Z0-9_-]/g, "");
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    res.json(await coreRequest(`/api/kit/actions?player=${encodeURIComponent(player)}&limit=${limit}`));
  }));
  app.get("/api/game/local/:view", asyncRoute(async (req, res) => {
    if (!["status", "state", "players", "leaderboard", "history", "result"].includes(req.params.view)) {
      throw new HttpError(404, "Game endpoint không tồn tại.");
    }
    const data = await coreRequest(`/api/game/local/${req.params.view}`);
    const room = activeRoomId ? rooms.get(activeRoomId) : null;
    if (room && room.seatMap.length) {
      const names = new Map(
        room.seatMap.map((seat) => [
          seat.gamePlayerId,
          getMember(room, seat.playerId)?.displayName || seat.gamePlayerId,
        ]),
      );
      if (req.params.view === "state" && Array.isArray(data.players)) {
        data.players.forEach((player) => {
          if (names.has(player.playerId)) player.name = names.get(player.playerId);
        });
      } else if (req.params.view === "players" && Array.isArray(data.players)) {
        data.players.forEach((player) => {
          if (names.has(player.playerId)) player.name = names.get(player.playerId);
        });
      } else if (req.params.view === "leaderboard" && Array.isArray(data.leaderboard)) {
        data.leaderboard.forEach((player) => {
          if (names.has(player.playerId)) player.name = names.get(player.playerId);
        });
      } else if (req.params.view === "result" && Array.isArray(data.finalScores)) {
        data.finalScores.forEach((player) => {
          if (names.has(player.playerId)) player.name = names.get(player.playerId);
        });
      }
    }
    res.json(data);
  }));
  app.use("/api", (req, res) => {
    res.status(404).json({ error: "API endpoint không được công khai." });
  });

  app.use("/game-view", express.static(CORE_WEB_DIR, { index: "index.html" }));
  app.use("/sprites", express.static(path.join(CORE_WEB_DIR, "sprites"), { fallthrough: false }));
  app.use("/game-assets", express.static(path.join(CORE_WEB_DIR, "assets"), { fallthrough: false }));
  app.get("/bg.webp", (req, res) => res.sendFile(path.join(CORE_WEB_DIR, "bg.webp")));
  app.get("/icon.svg", (req, res) => res.sendFile(path.join(CORE_WEB_DIR, "icon.svg")));
  app.get("/samples/bot.js", (req, res) => res.sendFile(path.join(ROOT, "bots", "bot.js")));
  app.get("/samples/bot.py", (req, res) => res.sendFile(path.join(ROOT, "bots", "bot.py")));
  app.use(express.static(PUBLIC_DIR));

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next();
    const session = sessions.get(token);
    if (!session) return next(new Error("Phiên phòng không hợp lệ."));
    socket.data.session = session;
    next();
  });
  io.on("connection", (socket) => {
    socket.emit("connection:status", { connected: true });
    socket.emit("lobby:update", lobbySnapshot());
    const session = socket.data.session;
    if (session) {
      const room = rooms.get(session.roomId);
      if (room && getMember(room, session.playerId)) {
        socket.join(`room:${room.id}`);
        socket.join(`player:${session.playerId}`);
        socket.emit("room:update", roomSnapshot(room, session.isHost));
        socket.emit("room:chat:history", room.chat || []);
      }
    }
    socket.on("watch", () => {
      const room = activeRoomId ? rooms.get(activeRoomId) : null;
      if (room && session?.roomId === room.id) {
        socket.emit("room:update", roomSnapshot(room, session.isHost));
      }
    });
    socket.on("disconnect", () => socket.emit("connection:status", { connected: false }));
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) console.error(error);
    res.status(status).json({
      error: status >= 500 ? "Lỗi máy chủ nội bộ." : error.message,
    });
  });
  return { app, io, server };
}

async function main() {
  await fs.promises.mkdir(BOT_TMP_DIR, { recursive: true });
  await ensureCore();
  const { io: socketServer, server } = createApp();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, resolve);
  });
  console.log(`Online Arena listening on http://${HOST}:${PORT}`);
  console.log(`Game core listening internally on ${CORE_URL}`);
  if (IS_PRODUCTION) console.log("Custom JS/Python bot uploads are disabled in production.");
  const pollTimer = setInterval(() => {
    void pollGame().catch((error) => console.error("Game polling failed:", error.message));
  }, 400);
  pollTimer.unref?.();

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    clearInterval(pollTimer);
    for (const room of rooms.values()) {
      if (room.expiryTimer) clearTimeout(room.expiryTimer);
      stopBot(room);
    }
    await new Promise((resolve) => socketServer.close(resolve));
    await fs.promises.rm(BOT_TMP_DIR, { recursive: true, force: true });
    if (coreProcess && coreProcess.exitCode === null) {
      coreProcess.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => coreProcess?.once("exit", resolve)),
        delay(3000),
      ]);
      if (coreProcess && coreProcess.exitCode === null) coreProcess.kill("SIGKILL");
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      void close().finally(() => process.exit(0));
    });
  }
}

main().catch((error) => {
  console.error("Online Arena startup failed:", error);
  if (coreProcess && coreProcess.exitCode === null) coreProcess.kill("SIGTERM");
  process.exitCode = 1;
});
