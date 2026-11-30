"use strict";

const $ = (selector) => document.querySelector(selector);
const dialog = $("#room-dialog");
const tokenKey = "ai-doi-khang-room-token";
const roomKey = "ai-doi-khang-room-id";
const state = {
  token: localStorage.getItem(tokenKey),
  room: null,
  maps: [],
  bots: [],
  socket: null,
  lobby: [],
  chat: [],
  localUploads: true,
  toastTimer: null,
};

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const authHeaders = () => state.token ? { authorization: `Bearer ${state.token}` } : {};
const request = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    headers: { "content-type": "application/json", ...authHeaders(), ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Lỗi ${response.status}`);
  return body;
};

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => element.classList.remove("visible"), 2800);
}

function addChatMessage(message) {
  if (!state.chat.some((item) => item.id === message.id)) {
    state.chat.push(message);
    if (state.chat.length > 100) state.chat.shift();
  }
  renderChat();
  renderChatPreview();
}

function showError(message) {
  const error = $("#dialog-error");
  error.textContent = message;
  error.hidden = false;
  error.scrollIntoView({ behavior: "smooth", block: "nearest" });
  toast(message);
}

function clearError() {
  const error = $("#dialog-error");
  error.textContent = "";
  error.hidden = true;
}

function openDialog(tab = "online") {
  clearError();
  dialog.showModal();
  setTab(tab);
  loadLobby();
}

function setTab(tab) {
  document.querySelectorAll(".tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    const selected = panel.id === `tab-${tab}`;
    panel.hidden = !selected;
    panel.classList.toggle("active", selected);
  });
}

function connectSocket() {
  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }
  const socket = io({ auth: state.token ? { token: state.token } : {} });
  state.socket = socket;
  socket.on("connect", () => {
    const connection = $("#connection");
    connection.className = "connection connected";
    connection.lastElementChild.textContent = "Đã kết nối";
    socket.emit("watch");
  });
  socket.on("disconnect", () => {
    const connection = $("#connection");
    connection.className = "connection disconnected";
    connection.lastElementChild.textContent = "Mất kết nối";
  });
  socket.on("connect_error", (error) => toast(error.message || "Không thể kết nối Socket."));
  socket.on("lobby:update", (rooms) => {
    state.lobby = rooms || [];
    renderLobby();
  });
  socket.on("room:update", (payload) => {
    if (state.room && payload.roomId === state.room.roomId) {
      state.room = { ...state.room, ...payload };
      renderRoom();
    }
  });
  socket.on("room:chat:history", (messages) => {
    state.chat = messages || [];
    renderChat();
  });
  socket.on("room:chat", (message) => {
    addChatMessage(message);
  });
  socket.on("room:output", (output) => {
    if (state.room?.runnerOutput) state.room.runnerOutput.push(output);
  });
  socket.on("game:tick:complete", refreshGame);
  socket.on("game:end", refreshGame);
}

function renderRoom() {
  const room = state.room;
  const inRoom = Boolean(room);
  $("#room-banner").hidden = !inRoom;
  $("#entry-panel").hidden = inRoom;
  $("#room-controls").hidden = !inRoom;
  $("#chat-tab").hidden = !inRoom;
  $("#room-title").textContent = inRoom ? `Phòng ${room.roomId}` : "Chưa vào phòng";
  $("#room-count").textContent = `${room?.playerCount || 0}/4`;
  $("#dialog-room-id").textContent = room?.roomId || "";
  $("#close-room").hidden = !room?.members?.some((member) => member.playerId === room.hostPlayerId && member.isHost);
  updateRoomCountdown();
  $("#ready-count").textContent = `${room?.members?.filter((member) => member.ready).length || 0}/${room?.members?.length || 0} sẵn sàng`;
  const members = room?.members || [];
  $("#member-list").innerHTML = members.length ? members.map((member, index) => `
    <li class="member">
      <span class="avatar" style="background:${["#8fb8ee", "#f5b87d", "#86ddc6", "#d5a5ef"][index % 4]}">${esc(member.displayName.slice(0, 1).toUpperCase())}</span>
      <span class="member-info"><span class="member-name">${esc(member.displayName)}${member.isHost ? " · Chủ phòng" : ""}</span><span class="member-sub">${esc(member.botType === "builtin" ? `Bot tích hợp ${member.botLevel || ""}` : member.botType ? member.botType.toUpperCase() : "Chưa chọn bot")}</span></span>
      <span class="ready-tag ${member.ready ? "ready" : ""}">${esc(member.status)}</span>
    </li>`).join("") : '<li class="empty-row">Chưa có người chơi</li>';
  renderGameSummary();
  updateControls();
  renderScores(room?.game?.leaderboard || room?.result?.finalScores || []);
  renderChatPreview();
}

function updateRoomCountdown() {
  const room = state.room;
  if (!room) {
    $("#room-summary").textContent = "Tạo phòng mới hoặc vào phòng từ sảnh chờ.";
    return;
  }
  const remaining = Math.max(0, (room.expiresAt || Date.now()) - Date.now());
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000).toString().padStart(2, "0");
  const status = room.status === "playing" ? "Đang thi đấu" : room.status === "finished" ? "Đã kết thúc" : "Đang chờ";
  $("#room-summary").textContent = `${status} · Tự đóng sau ${minutes}:${seconds} không hoạt động`;
}

function renderGameSummary() {
  const room = state.room;
  const active = room?.game?.status?.status === "playing" || room?.gameStatus === "playing";
  const finished = room?.gameStatus === "finished" || room?.game?.status?.status === "finished";
  $("#game-placeholder").classList.toggle("hidden", Boolean(active || finished));
  $("#turn").textContent = room?.game?.status?.currentTurn ?? 0;
  $("#max-turns").textContent = room?.settings?.maxTurns ?? 200;
  const status = $("#game-status");
  status.textContent = active ? "Đang diễn ra" : finished ? "Đã kết thúc" : room ? "Đang chờ bắt đầu" : "Đang chờ phòng";
  status.className = `status-pill${active ? " playing" : finished ? " finished" : ""}`;
  const map = state.maps.find((item) => item.id === room?.settings?.mapId);
  $("#map-name").textContent = map?.name || "Chưa chọn bản đồ";
  $("#replay").hidden = !finished || !room?.isHost;
}

function renderScores(scores) {
  const list = $("#score-list");
  if (!scores?.length) {
    list.innerHTML = '<li class="empty-row">Bảng điểm sẽ xuất hiện khi trận bắt đầu.</li>';
    return;
  }
  list.innerHTML = [...scores].sort((a, b) => (a.rank || 99) - (b.rank || 99)).map((item, index) => `
    <li class="score-row"><span class="rank">${esc(item.rank || index + 1)}</span><span class="score-name">${esc(item.name || item.playerId)}</span><span class="score-value">${esc(item.score ?? 0)}</span></li>`).join("");
}

function updateControls() {
  const room = state.room;
  if (!room) return;
  const me = room.members.find((member) => member.playerId === room.currentPlayerId);
  const isHost = Boolean(room.isHost || me?.isHost);
  const inMatch = room.status === "playing" || room.status === "starting";

  $("#local-code-panel").hidden = !state.localUploads;
  $("#close-room").hidden = !isHost;
  $("#start-game").disabled = !isHost ||
    inMatch ||
    room.members.length < 2 ||
    room.members.some((member) => !member.ready);
  $("#start-note").textContent = !isHost
    ? "Chỉ chủ phòng có thể thiết lập và bắt đầu trận."
    : room.members.length < 2
      ? "Cần ít nhất 2 người chơi."
      : room.members.some((member) => !member.ready)
        ? "Chờ mọi người nộp bot."
        : room.status === "playing"
          ? "Trận đang diễn ra."
          : "";
  $("#map-select").disabled = !isHost;
  $("#tick-interval").disabled = !isHost;
  $("#max-turns-input").disabled = !isHost;
  $("#copy-invite").disabled = false;

  $("#builtin-bot").disabled = inMatch;
  $("#select-bot").disabled = inMatch;
  $("#language").disabled = inMatch;
  $("#bot-code").disabled = inMatch;
  $("#bot-file").disabled = inMatch;
  $("#upload-bot").disabled = inMatch;

  if (room.settings?.mapId) $("#map-select").value = room.settings.mapId;
  if (room.settings?.tickInterval) $("#tick-interval").value = room.settings.tickInterval;
  if (room.settings?.maxTurns) $("#max-turns-input").value = room.settings.maxTurns;
}

function renderLobby() {
  const target = $("#lobby-list");
  if (!state.lobby.length) {
    target.innerHTML = '<p class="empty-row">Chưa có phòng nào đang mở.</p>';
    return;
  }
  target.innerHTML = state.lobby.map((room) => `
    <div class="lobby-room">
      <div class="lobby-room-info"><strong>${esc(room.roomId)}</strong><span>${esc(room.hostName)} · ${room.playerCount}/${room.capacity} người · ${esc(room.status === "playing" ? "Đang đấu" : "Đang chờ")}</span></div>
      <button class="button secondary" data-join-room="${esc(room.roomId)}">Vào phòng</button>
    </div>`).join("");
  target.querySelectorAll("[data-join-room]").forEach((button) => {
    button.addEventListener("click", () => {
      $("#join-room-id").value = button.dataset.joinRoom;
      setTab("online");
      $("#join-room-id").focus();
    });
  });
}

function renderChat() {
  const target = $("#chat-messages");
  if (!state.chat.length) {
    target.innerHTML = '<p class="empty-row">Chưa có tin nhắn.</p>';
    return;
  }
  target.innerHTML = state.chat.map((message) => `
    <div class="chat-message"><strong>${esc(message.displayName)}</strong><time>${new Date(message.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</time><br><span>${esc(message.text)}</span></div>`).join("");
  target.scrollTop = target.scrollHeight;
}

function renderChatPreview() {
  const last = state.chat[state.chat.length - 1];
  $("#chat-preview").textContent = last
    ? `${last.displayName}: ${last.text}`
    : state.room ? "Chưa có tin nhắn. Mở chat để bắt đầu." : "Vào phòng để trò chuyện với mọi người.";
}

async function loadLobby() {
  try {
    const result = await request("/api/rooms");
    state.lobby = result.rooms || [];
    renderLobby();
  } catch (error) {
    showError(error.message);
  }
}

async function loadRoom(roomId) {
  const result = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
  state.room = result.room;
  renderRoom();
  const messages = await request(`/api/rooms/${encodeURIComponent(roomId)}/chat`);
  state.chat = messages.messages || [];
  renderChat();
  if (state.socket) state.socket.disconnect();
  connectSocket();
}

async function refreshGame() {
  if (!state.room) return;
  try {
    const result = await request(`/api/rooms/${encodeURIComponent(state.room.roomId)}`);
    state.room = { ...state.room, ...result.room };
    renderRoom();
  } catch (error) {
    if (/Phiên phòng|Không tìm thấy phòng|không thuộc phòng/i.test(error.message)) leaveRoom();
  }
}

function fillSettings() {
  $("#map-select").innerHTML = state.maps.map((map) =>
    `<option value="${esc(map.id)}">${esc(map.name)}</option>`,
  ).join("");
  $("#builtin-bot").innerHTML = state.bots.map((bot) =>
    `<option value="${esc(bot.id)}">${esc(bot.name)}</option>`,
  ).join("");
  if (state.maps.length) $("#map-select").value = state.maps[0].id;
  if (state.bots.length) $("#builtin-bot").value = state.bots[0].id;
}

async function initialize() {
  const [config, maps] = await Promise.all([request("/api/config"), request("/api/maps")]);
  state.localUploads = Boolean(config.allowCustomJsBot ?? config.botUploadsLocalOnly);
  state.maps = maps.maps || [];
  state.bots = maps.botLevels || [];
  fillSettings();
  connectSocket();
  const roomIdFromUrl = new URLSearchParams(location.search).get("phong");
  if (roomIdFromUrl) $("#join-room-id").value = roomIdFromUrl;
  if (state.token) {
    try {
      const roomId = localStorage.getItem(roomKey);
      if (!roomId) throw new Error("Missing stored room id.");
      const validation = await request(`/api/rooms/${encodeURIComponent(roomId)}`);
      state.room = validation.room;
    } catch {
      state.token = null;
      localStorage.removeItem(tokenKey);
      localStorage.removeItem(roomKey);
    }
  }
  if (state.token) {
    const roomId = roomIdFromUrl || localStorage.getItem(roomKey);
    if (state.room?.roomId || roomId) {
      try {
        await loadRoom(state.room?.roomId || roomId);
      } catch (error) {
        leaveRoom();
        toast(error.message);
      }
    }
  }
  if (roomIdFromUrl) openDialog("online");
  setInterval(() => {
    updateRoomCountdown();
    if (state.room) void refreshGame();
  }, 2000);
}

function leaveRoom() {
  state.token = null;
  state.room = null;
  state.chat = [];
  localStorage.removeItem(tokenKey);
  localStorage.removeItem(roomKey);
  if (state.socket) state.socket.disconnect();
  connectSocket();
  renderRoom();
}

async function enterRoom(response) {
  state.token = response.sessionToken;
  localStorage.setItem(tokenKey, state.token);
  localStorage.setItem(roomKey, response.room.roomId);
  state.room = response.room;
  await loadRoom(response.room.roomId);
  clearError();
  setTab("online");
  toast(`Đã vào phòng ${response.room.roomId}.`);
}

document.querySelectorAll("[data-open-room]").forEach((button) => button.addEventListener("click", () => openDialog("online")));
document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => dialog.close()));
document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => setTab(button.dataset.tab)));
$("#lobby-shortcut").addEventListener("click", () => openDialog("lobby"));
$("#chat-open").addEventListener("click", () => openDialog("chat"));
$("#refresh-lobby").addEventListener("click", loadLobby);

$("#create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await enterRoom(await request("/api/rooms", { method: "POST", body: JSON.stringify(data) }));
  } catch (error) {
    showError(error.message);
  }
});

$("#join-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const roomId = String(data.roomId || "").trim();
  delete data.roomId;
  try {
    await enterRoom(await request(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
      method: "POST",
      body: JSON.stringify(data),
    }));
  } catch (error) {
    showError(error.message);
  }
});

$("#select-bot").addEventListener("click", async () => {
  if (!state.room) return;
  clearError();
  try {
    const result = await request(`/api/rooms/${state.room.roomId}/bot`, {
      method: "POST",
      body: JSON.stringify({ botLevel: $("#builtin-bot").value }),
    });
    state.room = { ...state.room, ...result.room };
    renderRoom();
    toast("Đã chọn bot tích hợp.");
  } catch (error) {
    showError(error.message);
  }
});

$("#upload-bot").addEventListener("click", async () => {
  if (!state.room) return;
  clearError();
  let code = $("#bot-code").value;
  const file = $("#bot-file").files[0];
  if (file) {
    if (file.size >= 64 * 1024) return showError("Code bot phải nhỏ hơn 64 KB.");
    try {
      code = await file.text();
    } catch (error) {
      return showError(`Không đọc được tệp: ${error.message}`);
    }
  }
  try {
    const result = await request(`/api/rooms/${state.room.roomId}/submit`, {
      method: "POST",
      body: JSON.stringify({
        code,
        language: "js",
        fileName: file?.name || "",
      }),
    });
    state.room = { ...state.room, ...result.room };
    renderRoom();
    toast("Đã nộp bot JavaScript.");
  } catch (error) {
    showError(error.message);
  }
});

$("#start-game").addEventListener("click", async () => {
  if (!state.room) return;
  clearError();
  try {
    const result = await request(`/api/rooms/${state.room.roomId}/start`, {
      method: "POST",
      body: JSON.stringify({
        mapId: $("#map-select").value,
        tickInterval: Number($("#tick-interval").value),
        maxTurns: Number($("#max-turns-input").value),
      }),
    });
    state.room = { ...state.room, ...result.room };
    renderRoom();
    toast("Trận đấu đã bắt đầu.");
    dialog.close();
  } catch (error) {
    showError(error.message);
  }
});

$("#replay").addEventListener("click", async () => {
  if (!state.room) return;
  try {
    await request(`/api/rooms/${state.room.roomId}/replay`, { method: "POST", body: "{}" });
    openDialog("online");
  } catch (error) {
    toast(error.message);
  }
});

$("#close-room").addEventListener("click", async () => {
  if (!state.room || !confirm("Đóng phòng và xóa dữ liệu phòng?")) return;
  try {
    await request(`/api/rooms/${state.room.roomId}/close`, { method: "POST", body: "{}" });
    leaveRoom();
    dialog.close();
    toast("Đã đóng phòng.");
  } catch (error) {
    showError(error.message);
  }
});

$("#copy-invite").addEventListener("click", async () => {
  if (!state.room) return;
  const url = new URL(location.href);
  url.searchParams.set("phong", state.room.roomId);
  try {
    await navigator.clipboard.writeText(url.toString());
    toast("Đã chép liên kết mời.");
  } catch {
    toast(url.toString());
  }
});

$("#chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.room) return showError("Hãy vào phòng trước khi chat.");
  const input = $("#chat-input");
  try {
    const result = await request(`/api/rooms/${state.room.roomId}/chat`, {
      method: "POST",
      body: JSON.stringify({ text: input.value }),
    });
    addChatMessage(result.message);
    input.value = "";
  } catch (error) {
    showError(error.message);
  }
});

dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});

$("#game-frame").addEventListener("load", () => {
  try {
    const frameDocument = $("#game-frame").contentDocument;
    const style = frameDocument.createElement("style");
    style.textContent = `
      html, body, #app { width:100%!important; height:100%!important; margin:0!important; overflow:hidden!important; }
      body * { visibility:hidden!important; }
      .territory, .territory * { visibility:visible!important; }
      .territory { position:fixed!important; inset:0!important; width:100vw!important; height:100vh!important; overflow:auto!important; background:#071827!important; }
    `;
    frameDocument.head.append(style);
  } catch (error) {
    console.error("Could not isolate the existing game renderer:", error);
  }
});

initialize().catch((error) => {
  console.error(error);
  toast(`Không thể khởi động giao diện: ${error.message}`);
});