// Doodle Relay — a multiplayer draw-and-guess telephone game.
// Run with: npm install && npm start, then open http://localhost:3000

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PLAYERS = 16;
const MIN_PLAYERS = 2;
const GRACE_MS = 4000; // extra time for clients to auto-submit after the timer ends
const MAX_TEXT = 120;
const MAX_IMAGE = 3 * 1024 * 1024;

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- rooms ----------
const rooms = new Map(); // code -> room

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newRoom() {
  const room = {
    code: makeCode(),
    hostId: null,
    players: [], // { id, name, ws, connected }
    phase: 'lobby', // lobby | playing | reveal
    settings: { drawTime: 90, guessTime: 45 },
    game: null,
    reveal: null,
  };
  rooms.set(room.code, room);
  return room;
}

function roundType(r) {
  if (r === 0) return 'prompt';
  return r % 2 === 1 ? 'draw' : 'guess';
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function findPlayer(room, id) {
  return room.players.find((p) => p.id === id);
}

function publicState(room, player) {
  const state = {
    type: 'state',
    you: player.id,
    room: {
      code: room.code,
      hostId: room.hostId,
      phase: room.phase,
      settings: room.settings,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        done: !!(room.game && room.phase === 'playing' && room.game.submitted.has(p.id)),
      })),
    },
  };

  if (room.phase === 'playing') {
    const g = room.game;
    const idx = g.order.indexOf(player.id);
    const type = roundType(g.round);
    const task = {
      round: g.round,
      totalRounds: g.totalRounds,
      type,
      timeLeft: Math.max(0, g.deadline - Date.now()),
      submitted: g.submitted.has(player.id),
      prev: null,
    };
    if (idx >= 0 && g.round > 0) {
      const chainIdx = (idx + g.round) % g.order.length;
      const prevEntry = g.chains[chainIdx][g.round - 1];
      task.prev = { type: prevEntry.type, content: prevEntry.content };
    }
    if (idx < 0) task.spectating = true;
    state.task = task;
  }

  if (room.phase === 'reveal') {
    state.reveal = {
      chain: room.reveal.chain,
      step: room.reveal.step,
      totalChains: room.game.chains.length,
    };
  }
  return state;
}

function broadcastState(room) {
  for (const p of room.players) if (p.connected) send(p.ws, publicState(room, p));
}

function sendRevealChain(room, target) {
  const chain = room.game.chains[room.reveal.chain];
  const msg = {
    type: 'revealChain',
    chain: room.reveal.chain,
    ownerName: chain[0].authorName,
    entries: chain.map((e) => ({ type: e.type, authorName: e.authorName, content: e.content })),
  };
  if (target) send(target.ws, msg);
  else for (const p of room.players) if (p.connected) send(p.ws, msg);
}

// ---------- game flow ----------
function startGame(room) {
  const active = room.players.filter((p) => p.connected);
  // shuffle so neighbours are random
  const order = active.map((p) => p.id);
  for (let i = order.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  room.game = {
    order,
    names: Object.fromEntries(active.map((p) => [p.id, p.name])),
    round: -1,
    totalRounds: order.length,
    chains: order.map(() => []),
    submitted: new Set(),
    deadline: 0,
    timer: null,
  };
  room.phase = 'playing';
  room.reveal = null;
  nextRound(room);
}

function nextRound(room) {
  const g = room.game;
  clearTimeout(g.timer);
  g.round += 1;
  if (g.round >= g.totalRounds) return startReveal(room);
  g.submitted = new Set();
  const secs = roundType(g.round) === 'draw' ? room.settings.drawTime : room.settings.guessTime;
  g.deadline = Date.now() + secs * 1000;
  g.timer = setTimeout(() => finishRound(room), secs * 1000 + GRACE_MS);
  // players who left the game get an empty entry immediately
  for (const id of g.order) {
    const p = findPlayer(room, id);
    if (!p || !p.connected) submitEntry(room, id, null, true);
  }
  broadcastState(room);
  checkRoundComplete(room);
}

function submitEntry(room, playerId, content, silent) {
  const g = room.game;
  if (!g || room.phase !== 'playing') return;
  const idx = g.order.indexOf(playerId);
  if (idx < 0 || g.submitted.has(playerId)) return;
  const type = roundType(g.round);
  const chainIdx = (idx + g.round) % g.order.length;

  let value = content;
  if (type === 'draw') {
    if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,') || value.length > MAX_IMAGE) value = null;
  } else {
    value = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
    if (!value) value = null;
  }

  g.chains[chainIdx][g.round] = {
    type: type === 'draw' ? 'drawing' : 'text',
    authorId: playerId,
    authorName: g.names[playerId] || '???',
    content: value, // null means "nothing submitted"
  };
  g.submitted.add(playerId);
  if (!silent) {
    broadcastState(room);
    checkRoundComplete(room);
  }
}

function checkRoundComplete(room) {
  const g = room.game;
  if (room.phase === 'playing' && g.order.every((id) => g.submitted.has(id))) nextRound(room);
}

function finishRound(room) {
  const g = room.game;
  if (!g || room.phase !== 'playing') return;
  for (const id of g.order) if (!g.submitted.has(id)) submitEntry(room, id, null, true);
  nextRound(room);
}

function startReveal(room) {
  clearTimeout(room.game.timer);
  room.phase = 'reveal';
  room.reveal = { chain: 0, step: 0 };
  sendRevealChain(room);
  broadcastState(room);
}

function revealNext(room) {
  const r = room.reveal;
  const len = room.game.chains[r.chain].length;
  if (r.step < len - 1) {
    r.step += 1;
  } else if (r.chain < room.game.chains.length - 1) {
    r.chain += 1;
    r.step = 0;
    sendRevealChain(room);
  } else {
    return;
  }
  broadcastState(room);
}

function revealPrev(room) {
  const r = room.reveal;
  if (r.step > 0) r.step -= 1;
  else if (r.chain > 0) {
    r.chain -= 1;
    r.step = room.game.chains[r.chain].length - 1;
    sendRevealChain(room);
  } else return;
  broadcastState(room);
}

function backToLobby(room) {
  if (room.game) clearTimeout(room.game.timer);
  room.phase = 'lobby';
  room.game = null;
  room.reveal = null;
  // drop players who left
  room.players = room.players.filter((p) => p.connected);
  ensureHost(room);
  broadcastState(room);
}

function ensureHost(room) {
  const host = findPlayer(room, room.hostId);
  if (!host || !host.connected) {
    const next = room.players.find((p) => p.connected);
    room.hostId = next ? next.id : null;
  }
}

function removeRoomIfEmpty(room) {
  if (room.players.every((p) => !p.connected)) {
    if (room.game) clearTimeout(room.game.timer);
    rooms.delete(room.code);
  }
}

// ---------- websocket ----------
const wss = new WebSocketServer({ server, maxPayload: 5 * 1024 * 1024 });

function cleanName(name) {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 20) : '';
  return n || 'Player';
}

wss.on('connection', (ws) => {
  let room = null;
  let player = null;

  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'create' || msg.type === 'join') {
      if (player) return;
      if (msg.type === 'create') {
        room = newRoom();
      } else {
        room = rooms.get(String(msg.code || '').toUpperCase().trim());
        if (!room) return send(ws, { type: 'error', message: 'Room not found. Check the code.' });
      }

      // reconnect with the same id?
      const existing = msg.playerId && findPlayer(room, msg.playerId);
      if (existing && !existing.connected) {
        player = existing;
        player.ws = ws;
        player.connected = true;
      } else {
        if (room.players.filter((p) => p.connected).length >= MAX_PLAYERS) {
          room = null;
          return send(ws, { type: 'error', message: 'That room is full.' });
        }
        player = { id: crypto.randomUUID(), name: cleanName(msg.name), ws, connected: true };
        room.players.push(player);
      }
      ensureHost(room);
      send(ws, { type: 'joined', playerId: player.id, code: room.code });
      broadcastState(room);
      if (room.phase === 'reveal') sendRevealChain(room, player);
      return;
    }

    if (!room || !player) return;
    const isHost = room.hostId === player.id;

    switch (msg.type) {
      case 'settings':
        if (!isHost || room.phase !== 'lobby') return;
        room.settings.drawTime = clamp(Number(msg.drawTime) || 90, 20, 300);
        room.settings.guessTime = clamp(Number(msg.guessTime) || 45, 10, 180);
        broadcastState(room);
        break;
      case 'start':
        if (!isHost || room.phase !== 'lobby') return;
        if (room.players.filter((p) => p.connected).length < MIN_PLAYERS) {
          return send(ws, { type: 'error', message: `You need at least ${MIN_PLAYERS} players.` });
        }
        startGame(room);
        break;
      case 'submit':
        if (room.phase !== 'playing' || msg.round !== room.game.round) return;
        submitEntry(room, player.id, msg.content);
        break;
      case 'revealNext':
        if (isHost && room.phase === 'reveal') revealNext(room);
        break;
      case 'revealPrev':
        if (isHost && room.phase === 'reveal') revealPrev(room);
        break;
      case 'lobby':
        if (isHost && room.phase === 'reveal') backToLobby(room);
        break;
      case 'kick': {
        if (!isHost || room.phase !== 'lobby' || msg.playerId === player.id) return;
        const target = findPlayer(room, msg.playerId);
        if (!target) return;
        send(target.ws, { type: 'kicked' });
        room.players = room.players.filter((p) => p !== target);
        try { target.ws.close(); } catch {}
        broadcastState(room);
        break;
      }
    }
  });

  ws.on('close', () => {
    if (!room || !player || player.ws !== ws) return;
    player.connected = false;
    if (room.phase === 'lobby') room.players = room.players.filter((p) => p !== player);
    ensureHost(room);
    if (room.phase === 'playing') {
      // a player who leaves mid-round counts as done (with an empty entry)
      submitEntry(room, player.id, null, true);
      checkRoundComplete(room);
    }
    if (rooms.has(room.code)) broadcastState(room);
    removeRoomIfEmpty(room);
  });
});

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

// drop dead connections
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => {
  console.log(`Doodle Relay running at http://localhost:${PORT}`);
});
