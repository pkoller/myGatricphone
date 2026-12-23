// Game logic for one room. Shared by the Node server (server.js) and the
// Cloudflare Worker (worker/index.js). A "socket" here is any object with
// send(string) and close().

const MAX_PLAYERS = 16;
const MIN_PLAYERS = 2;
const GRACE_MS = 4000; // extra time for clients to auto-submit after the timer ends
const MAX_TEXT = 120;
const MAX_ROUNDS = 10;
// Cloudflare WebSockets allow 1 MiB per message, so keep drawings below that.
const MAX_IMAGE = 950 * 1024;

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export function randomInt(n) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % n;
}

export function makeCode() {
  return Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
}

export function isValidCode(code) {
  return /^[A-Z]{5}$/.test(code);
}

function roundType(r) {
  if (r === 0) return 'prompt';
  return r % 2 === 1 ? 'draw' : 'guess';
}

function cleanName(name) {
  const n = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 20) : '';
  return n || 'Player';
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

function send(socket, msg) {
  if (!socket) return;
  try {
    socket.send(JSON.stringify(msg));
  } catch {
    // socket already closed
  }
}

export class Room {
  constructor(code, { onEmpty } = {}) {
    this.code = code;
    this.onEmpty = onEmpty || (() => {});
    this.created = false;
    this.hostId = null;
    this.players = []; // { id, name, socket, connected }
    this.phase = 'lobby'; // lobby | playing | reveal
    this.settings = { drawTime: 90, guessTime: 45, rounds: 0 };
    this.game = null;
    this.reveal = null;
  }

  get isEmpty() {
    return this.players.every((p) => !p.connected);
  }

  // Attach a new connection. Returns handlers to call on message / close.
  connect(socket) {
    let player = null;

    const onMessage = (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === 'create' || msg.type === 'join') {
        if (!player) player = this.handleJoin(socket, msg);
        return;
      }
      if (player) this.handleMessage(player, msg);
    };

    const onClose = () => {
      if (player && player.socket === socket) this.handleLeave(player);
    };

    return { onMessage, onClose };
  }

  // ---------- connection handling ----------
  handleJoin(socket, msg) {
    if (msg.type === 'create') {
      if (this.created && !this.isEmpty) {
        send(socket, { type: 'error', message: 'Could not create a room, please try again.' });
        return null;
      }
      this.reset();
      this.created = true;
    } else if (!this.created || this.isEmpty) {
      send(socket, { type: 'error', message: 'Room not found. Check the code.' });
      return null;
    }

    let player = msg.playerId && this.findPlayer(msg.playerId);
    if (player && !player.connected) {
      player.socket = socket;
      player.connected = true;
    } else {
      if (this.players.filter((p) => p.connected).length >= MAX_PLAYERS) {
        send(socket, { type: 'error', message: 'That room is full.' });
        return null;
      }
      player = { id: crypto.randomUUID(), name: cleanName(msg.name), socket, connected: true };
      this.players.push(player);
    }
    this.ensureHost();
    send(socket, { type: 'joined', playerId: player.id, code: this.code });
    this.broadcastState();
    if (this.phase === 'reveal') this.sendRevealChain(player);
    return player;
  }

  handleLeave(player) {
    player.connected = false;
    if (this.phase === 'lobby') this.players = this.players.filter((p) => p !== player);
    this.ensureHost();
    if (this.phase === 'playing') {
      // a player who leaves mid-round counts as done (with an empty entry)
      this.submitEntry(player.id, null, true);
      this.checkRoundComplete();
    }
    if (this.isEmpty) {
      if (this.game) clearTimeout(this.game.timer);
      this.onEmpty();
    } else {
      this.broadcastState();
    }
  }

  handleMessage(player, msg) {
    const isHost = this.hostId === player.id;
    switch (msg.type) {
      case 'settings':
        if (!isHost || this.phase !== 'lobby') return;
        this.settings.drawTime = clamp(Number(msg.drawTime) || 90, 20, 300);
        this.settings.guessTime = clamp(Number(msg.guessTime) || 45, 10, 180);
        // rounds: 0 = auto (one turn per player); otherwise pairs of text + drawing turns
        this.settings.rounds = clamp(Number(msg.rounds) || 0, 0, MAX_ROUNDS);
        this.broadcastState();
        break;
      case 'start':
        if (!isHost || this.phase !== 'lobby') return;
        if (this.players.filter((p) => p.connected).length < MIN_PLAYERS) {
          return send(player.socket, { type: 'error', message: `You need at least ${MIN_PLAYERS} players.` });
        }
        this.startGame();
        break;
      case 'submit':
        if (this.phase !== 'playing' || msg.round !== this.game.round) return;
        this.submitEntry(player.id, msg.content);
        break;
      case 'revealNext':
        if (isHost && this.phase === 'reveal') this.revealNext();
        break;
      case 'revealPrev':
        if (isHost && this.phase === 'reveal') this.revealPrev();
        break;
      case 'lobby':
        if (isHost && this.phase === 'reveal') this.backToLobby();
        break;
      case 'kick': {
        if (!isHost || this.phase !== 'lobby' || msg.playerId === player.id) return;
        const target = this.findPlayer(msg.playerId);
        if (!target) return;
        send(target.socket, { type: 'kicked' });
        this.players = this.players.filter((p) => p !== target);
        try { target.socket.close(); } catch {}
        this.broadcastState();
        break;
      }
    }
  }

  // ---------- helpers ----------
  reset() {
    if (this.game) clearTimeout(this.game.timer);
    this.hostId = null;
    this.players = [];
    this.phase = 'lobby';
    this.settings = { drawTime: 90, guessTime: 45, rounds: 0 };
    this.game = null;
    this.reveal = null;
  }

  findPlayer(id) {
    return this.players.find((p) => p.id === id);
  }

  ensureHost() {
    const host = this.findPlayer(this.hostId);
    if (!host || !host.connected) {
      const next = this.players.find((p) => p.connected);
      this.hostId = next ? next.id : null;
    }
  }

  publicState(player) {
    const state = {
      type: 'state',
      you: player.id,
      room: {
        code: this.code,
        hostId: this.hostId,
        phase: this.phase,
        settings: this.settings,
        players: this.players.map((p) => ({
          id: p.id,
          name: p.name,
          connected: p.connected,
          done: !!(this.game && this.phase === 'playing' && this.game.submitted.has(p.id)),
        })),
      },
    };

    if (this.phase === 'playing') {
      const g = this.game;
      const idx = g.order.indexOf(player.id);
      const task = {
        round: g.round,
        totalRounds: g.totalRounds,
        type: roundType(g.round),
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

    if (this.phase === 'reveal') {
      state.reveal = {
        chain: this.reveal.chain,
        step: this.reveal.step,
        totalChains: this.game.chains.length,
      };
    }
    return state;
  }

  broadcastState() {
    for (const p of this.players) if (p.connected) send(p.socket, this.publicState(p));
  }

  // Each entry goes in its own message so no single message gets too big.
  sendRevealChain(target) {
    const chain = this.game.chains[this.reveal.chain];
    const msgs = [
      { type: 'revealChain', chain: this.reveal.chain, ownerName: chain[0].authorName, length: chain.length },
      ...chain.map((e, index) => ({
        type: 'revealEntry',
        chain: this.reveal.chain,
        index,
        entry: { type: e.type, authorName: e.authorName, content: e.content },
      })),
    ];
    const targets = target ? [target] : this.players.filter((p) => p.connected);
    for (const p of targets) for (const m of msgs) send(p.socket, m);
  }

  // ---------- game flow ----------
  startGame() {
    const active = this.players.filter((p) => p.connected);
    const order = active.map((p) => p.id);
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    this.game = {
      order,
      names: Object.fromEntries(active.map((p) => [p.id, p.name])),
      round: -1,
      // Each turn moves every chain to the next player. With more turns than
      // players, chains simply keep going around the circle.
      totalRounds: this.settings.rounds ? this.settings.rounds * 2 : order.length,
      chains: order.map(() => []),
      submitted: new Set(),
      deadline: 0,
      timer: null,
    };
    this.phase = 'playing';
    this.reveal = null;
    this.nextRound();
  }

  nextRound() {
    const g = this.game;
    clearTimeout(g.timer);
    g.round += 1;
    if (g.round >= g.totalRounds) return this.startReveal();
    g.submitted = new Set();
    const secs = roundType(g.round) === 'draw' ? this.settings.drawTime : this.settings.guessTime;
    g.deadline = Date.now() + secs * 1000;
    g.timer = setTimeout(() => this.finishRound(), secs * 1000 + GRACE_MS);
    // players who left the game get an empty entry straight away
    for (const id of g.order) {
      const p = this.findPlayer(id);
      if (!p || !p.connected) this.submitEntry(id, null, true);
    }
    this.broadcastState();
    this.checkRoundComplete();
  }

  submitEntry(playerId, content, silent) {
    const g = this.game;
    if (!g || this.phase !== 'playing') return;
    const idx = g.order.indexOf(playerId);
    if (idx < 0 || g.submitted.has(playerId)) return;
    const type = roundType(g.round);
    const chainIdx = (idx + g.round) % g.order.length;

    let value = content;
    if (type === 'draw') {
      const okImage = typeof value === 'string' &&
        (value.startsWith('data:image/png;base64,') || value.startsWith('data:image/jpeg;base64,'));
      if (!okImage || value.length > MAX_IMAGE) value = null;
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
      this.broadcastState();
      this.checkRoundComplete();
    }
  }

  checkRoundComplete() {
    const g = this.game;
    if (this.phase === 'playing' && g.order.every((id) => g.submitted.has(id))) this.nextRound();
  }

  finishRound() {
    const g = this.game;
    if (!g || this.phase !== 'playing') return;
    for (const id of g.order) if (!g.submitted.has(id)) this.submitEntry(id, null, true);
    this.nextRound();
  }

  startReveal() {
    clearTimeout(this.game.timer);
    this.phase = 'reveal';
    this.reveal = { chain: 0, step: 0 };
    this.sendRevealChain();
    this.broadcastState();
  }

  revealNext() {
    const r = this.reveal;
    const len = this.game.chains[r.chain].length;
    if (r.step < len - 1) {
      r.step += 1;
    } else if (r.chain < this.game.chains.length - 1) {
      r.chain += 1;
      r.step = 0;
      this.sendRevealChain();
    } else {
      return;
    }
    this.broadcastState();
  }

  revealPrev() {
    const r = this.reveal;
    if (r.step > 0) r.step -= 1;
    else if (r.chain > 0) {
      r.chain -= 1;
      r.step = this.game.chains[r.chain].length - 1;
      this.sendRevealChain();
    } else return;
    this.broadcastState();
  }

  backToLobby() {
    if (this.game) clearTimeout(this.game.timer);
    this.phase = 'lobby';
    this.game = null;
    this.reveal = null;
    this.players = this.players.filter((p) => p.connected);
    this.ensureHost();
    this.broadcastState();
  }
}
