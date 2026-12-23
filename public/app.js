// Doodle Relay — browser client
(() => {
  const $ = (id) => document.getElementById(id);

  const IDEAS = [
    'A cat running for mayor', 'Grandma surfing a tidal wave', 'A sandwich that is afraid of the dark',
    'A robot learning to knit', 'The moon going to the dentist', 'A giraffe stuck in an elevator',
    'Two snails having a race', 'A wizard who lost his hat', 'A cactus giving hugs', 'Dinosaur birthday party',
    'A penguin on vacation in the desert', 'A volcano that erupts spaghetti', 'Ghost doing laundry',
    'A dog driving a bus', 'An octopus playing drums', 'The sun wearing sunglasses', 'A haunted toaster',
    'A knight fighting a giant rubber duck', 'Aliens visiting a supermarket', 'A tree growing pizzas',
    'A fish riding a bicycle', 'A pirate afraid of water', 'A snowman at the beach', 'Banana in a tuxedo',
    'A cloud raining cats', 'A shark at a job interview', 'A chicken crossing a very busy road',
    'Elephant hiding behind a lamp post', 'A bee with a tiny briefcase', 'The world’s smallest castle',
  ];
  const COLORS = [
    '#000000', '#ffffff', '#7f7f7f', '#c3c3c3', '#e53935', '#ff7a45', '#fdd835', '#8bc34a',
    '#2e7d32', '#26c6da', '#1e88e5', '#3949ab', '#8e24aa', '#f06292', '#8d6e63', '#ffccbc',
  ];
  const SIZES = [3, 7, 14, 28];

  // ---------- connection ----------
  let ws = null;
  let me = { id: sessionStorage.getItem('dr-id'), code: sessionStorage.getItem('dr-code') };
  let state = null;
  let revealData = null;
  let roundKey = null;
  let deadline = 0;
  let autoSubmitted = false;
  let wantReconnect = false;

  // /ws creates a new room; /ws?code=ABCDE joins one
  function connect(code, onOpen) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws${code ? `?code=${code}` : ''}`);
    ws.onopen = onOpen;
    ws.onmessage = (e) => handle(JSON.parse(e.data));
    ws.onclose = () => {
      if (wantReconnect && me.code) {
        toast('Connection lost, reconnecting…');
        setTimeout(() => connect(me.code, () => send({ type: 'join', code: me.code, playerId: me.id, name: myName() })), 1500);
      }
    };
  }

  function send(msg) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function handle(msg) {
    switch (msg.type) {
      case 'joined':
        me = { id: msg.playerId, code: msg.code };
        sessionStorage.setItem('dr-id', me.id);
        sessionStorage.setItem('dr-code', me.code);
        wantReconnect = true;
        history.replaceState(null, '', `?room=${me.code}`);
        break;
      case 'state':
        state = msg;
        render();
        break;
      case 'revealChain':
        revealData = { chain: msg.chain, ownerName: msg.ownerName, length: msg.length, entries: [] };
        break;
      case 'revealEntry':
        if (revealData && revealData.chain === msg.chain) {
          revealData.entries[msg.index] = msg.entry;
          renderReveal();
        }
        break;
      case 'error':
        toast(msg.message);
        if (!state) { wantReconnect = false; sessionStorage.removeItem('dr-code'); }
        break;
      case 'kicked':
        wantReconnect = false;
        sessionStorage.removeItem('dr-code');
        toast('You were removed from the room.');
        setTimeout(() => (location.href = location.pathname), 1500);
        break;
    }
  }

  // ---------- home ----------
  const myName = () => $('nameInput').value.trim() || localStorage.getItem('dr-name') || 'Player';
  $('nameInput').value = localStorage.getItem('dr-name') || '';
  const params = new URLSearchParams(location.search);
  if (params.get('room')) $('codeInput').value = params.get('room').toUpperCase();

  function needName() {
    const n = $('nameInput').value.trim();
    if (!n) { toast('Pick a name first'); $('nameInput').focus(); return null; }
    localStorage.setItem('dr-name', n);
    return n;
  }

  $('createBtn').onclick = () => {
    const name = needName(); if (!name) return;
    connect(null, () => send({ type: 'create', name }));
  };
  $('joinBtn').onclick = () => {
    const name = needName(); if (!name) return;
    const code = $('codeInput').value.trim().toUpperCase();
    if (code.length !== 5) return toast('Room codes have 5 letters');
    // reuse our id if we're rejoining the same room in this tab (e.g. after a refresh)
    const playerId = me.code === code ? me.id : null;
    connect(code, () => send({ type: 'join', code, name, playerId }));
  };
  $('codeInput').addEventListener('keydown', (e) => e.key === 'Enter' && $('joinBtn').click());
  $('nameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') ($('codeInput').value ? $('joinBtn') : $('createBtn')).click();
  });

  // auto-rejoin after a page refresh
  if (me.code && me.id && params.get('room') === me.code && localStorage.getItem('dr-name')) {
    connect(me.code, () => send({ type: 'join', code: me.code, playerId: me.id, name: myName() }));
  }

  // ---------- rendering ----------
  const SCREENS = ['home', 'lobby', 'text', 'draw', 'wait', 'reveal'];
  function show(name) {
    for (const s of SCREENS) $(`screen-${s}`).classList.toggle('hidden', s !== name);
  }

  function colorFor(str) {
    let h = 0;
    for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360;
    return `hsl(${h}, 60%, 50%)`;
  }

  function playerItem(p, opts = {}) {
    const li = document.createElement('li');
    const av = document.createElement('span');
    av.className = 'avatar';
    av.style.background = colorFor(p.name + p.id);
    av.textContent = p.name[0].toUpperCase();
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.textContent = p.name;
    li.append(av, nm);
    if (p.id === state.room.hostId) li.append(tag('host'));
    if (p.id === me.id) li.append(tag('you', 'you'));
    if (opts.done && p.done) li.classList.add('done');
    if (!p.connected) li.classList.add('gone');
    if (opts.kick && p.id !== me.id) {
      const k = document.createElement('button');
      k.className = 'kick'; k.title = 'Remove'; k.textContent = '✖';
      k.onclick = () => send({ type: 'kick', playerId: p.id });
      li.append(k);
    }
    return li;
  }
  function tag(text, cls = '') {
    const t = document.createElement('span');
    t.className = `tag ${cls}`; t.textContent = text;
    return t;
  }

  function render() {
    const { room, task } = state;
    const isHost = room.hostId === me.id;
    $('timer').classList.toggle('hidden', room.phase !== 'playing');
    $('roundInfo').textContent = '';

    if (room.phase === 'lobby') {
      roundKey = null;
      show('lobby');
      $('roomCode').textContent = room.code;
      $('shareLink').value = `${location.origin}${location.pathname}?room=${room.code}`;
      const list = $('playerList');
      list.replaceChildren(...room.players.map((p) => playerItem(p, { kick: isHost })));
      $('playerCount').textContent = `${room.players.length}`;
      $('drawTime').value = room.settings.drawTime;
      $('guessTime').value = room.settings.guessTime;
      $('rounds').value = room.settings.rounds || 0;
      $('drawTime').disabled = $('guessTime').disabled = $('rounds').disabled = !isHost;
      const n = room.players.length;
      const turns = room.settings.rounds ? room.settings.rounds * 2 : n;
      $('roundsHint').textContent = `Each chain gets ${turns} turns` +
        (turns > n ? ', so chains go around the group more than once.' : '.');
      $('startBtn').classList.toggle('hidden', !isHost);
      const host = room.players.find((p) => p.id === room.hostId);
      $('lobbyHint').textContent = isHost
        ? (room.players.length < 2 ? 'Waiting for at least one more player…' : 'Everyone in? Hit start!')
        : `Waiting for ${host ? host.name : 'the host'} to start…`;
      return;
    }

    if (room.phase === 'playing') {
      const key = `${room.code}-${task.round}`;
      if (key !== roundKey) {
        roundKey = key;
        autoSubmitted = false;
        deadline = Date.now() + task.timeLeft;
        setupTask(task);
      }
      $('roundInfo').textContent = `Turn ${task.round + 1} of ${task.totalRounds}`;
      if (task.spectating || task.submitted) {
        show('wait');
        $('waitList').replaceChildren(...room.players.filter((p) => p.connected).map((p) => playerItem(p, { done: true })));
      } else {
        show(task.type === 'draw' ? 'draw' : 'text');
      }
      return;
    }

    if (room.phase === 'reveal') {
      show('reveal');
      renderReveal();
    }
  }

  function setupTask(task) {
    if (task.type === 'prompt') {
      $('textTitle').textContent = 'Write a sentence for someone to draw';
      $('guessImage').classList.add('hidden');
      $('textInput').placeholder = 'Something funny, weird or tricky…';
      $('diceBtn').classList.remove('hidden');
      $('textInput').value = '';
    } else if (task.type === 'guess') {
      $('textTitle').textContent = 'What is this drawing?';
      const img = $('guessImage');
      img.classList.remove('hidden');
      img.src = task.prev && task.prev.content ? task.prev.content : blankImage('(they didn’t draw anything)');
      $('textInput').placeholder = 'Your guess…';
      $('diceBtn').classList.add('hidden');
      $('textInput').value = '';
    } else {
      $('drawPrompt').textContent = task.prev && task.prev.content ? task.prev.content : 'anything you like!';
      canvasReset();
    }
    if (task.type !== 'draw') setTimeout(() => $('textInput').focus(), 50);
  }

  function blankImage(text) {
    const c = document.createElement('canvas');
    c.width = 800; c.height = 500;
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, 800, 500);
    x.fillStyle = '#999'; x.font = 'italic 32px sans-serif'; x.textAlign = 'center';
    x.fillText(text, 400, 260);
    return c.toDataURL();
  }

  // ---------- lobby controls ----------
  $('copyBtn').onclick = async () => {
    try { await navigator.clipboard.writeText($('shareLink').value); toast('Link copied!'); }
    catch { $('shareLink').select(); toast('Press Ctrl+C to copy'); }
  };
  const sendSettings = () => send({ type: 'settings', drawTime: +$('drawTime').value, guessTime: +$('guessTime').value, rounds: +$('rounds').value });
  $('drawTime').onchange = sendSettings;
  $('guessTime').onchange = sendSettings;
  $('rounds').onchange = sendSettings;
  $('startBtn').onclick = () => send({ type: 'start' });

  // ---------- text submit ----------
  function submitText(auto) {
    let text = $('textInput').value.trim();
    if (!text && !auto) {
      if (state.task.type === 'prompt') { $('diceBtn').click(); return; }
      toast('Type a guess first'); return;
    }
    if (!text && auto && state.task.type === 'prompt') text = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    send({ type: 'submit', round: state.task.round, content: text });
  }
  $('textSubmit').onclick = () => submitText(false);
  $('textInput').addEventListener('keydown', (e) => e.key === 'Enter' && submitText(false));
  $('diceBtn').onclick = () => {
    $('textInput').value = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    $('textInput').focus();
  };

  // ---------- timer ----------
  setInterval(() => {
    if (!state || state.room.phase !== 'playing') return;
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const t = $('timer');
    t.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    t.classList.toggle('low', left <= 10);
    const task = state.task;
    if (left === 0 && !autoSubmitted && !task.submitted && !task.spectating) {
      autoSubmitted = true;
      if (task.type === 'draw') submitDrawing();
      else submitText(true);
    }
  }, 250);

  // ---------- drawing ----------
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const W = canvas.width, H = canvas.height;
  let tool = 'pen', color = '#000000', size = SIZES[1];
  let undoStack = [];
  let drawing = false, last = null;

  function canvasReset() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    undoStack = [];
  }
  canvasReset();

  // build toolbar
  for (const s of SIZES) {
    const b = document.createElement('button');
    b.className = 'size' + (s === size ? ' active' : '');
    b.title = `Size ${s}`;
    const dot = document.createElement('i');
    const d = Math.min(20, Math.max(4, s * 0.7));
    dot.style.width = dot.style.height = `${d}px`;
    b.append(dot);
    b.onclick = () => {
      size = s;
      document.querySelectorAll('.size').forEach((x) => x.classList.toggle('active', x === b));
    };
    $('sizes').append(b);
  }
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch' + (c === color ? ' active' : '');
    b.style.background = c;
    b.title = c;
    b.onclick = () => {
      color = c;
      document.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === b));
      if (tool === 'eraser') setTool('pen');
    };
    $('palette').append(b);
  }
  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === t));
  }
  document.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));

  function pushUndo() {
    undoStack.push(ctx.getImageData(0, 0, W, H));
    if (undoStack.length > 40) undoStack.shift();
  }
  function undo() {
    const img = undoStack.pop();
    if (img) ctx.putImageData(img, 0, 0);
  }
  $('undoBtn').onclick = undo;
  $('clearBtn').onclick = () => { pushUndo(); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); };

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }

  function stroke(a, b) {
    ctx.strokeStyle = tool === 'eraser' ? '#ffffff' : color;
    ctx.lineWidth = tool === 'eraser' ? size * 1.8 : size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const p = pos(e);
    pushUndo();
    if (tool === 'fill') {
      floodFill(Math.floor(p.x), Math.floor(p.y), color);
      return;
    }
    drawing = true;
    last = p;
    canvas.setPointerCapture(e.pointerId);
    stroke(p, { x: p.x + 0.01, y: p.y });
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events) {
      const p = pos(ev);
      stroke(last, p);
      last = p;
    }
  });
  const end = () => { drawing = false; last = null; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function floodFill(x, y, hex) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    const [r, g, b] = hexToRgb(hex);
    const i0 = (y * W + x) * 4;
    const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2];
    if (Math.abs(tr - r) + Math.abs(tg - g) + Math.abs(tb - b) < 10) return;
    const tol = 90; // tolerate anti-aliased edges
    const match = (i) => Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) <= tol;
    const seen = new Uint8Array(W * H);
    const stack = [x, y];
    while (stack.length) {
      const cy = stack.pop(), cx0 = stack.pop();
      let cx = cx0;
      while (cx >= 0 && !seen[cy * W + cx] && match((cy * W + cx) * 4)) cx--;
      cx++;
      let up = false, down = false;
      while (cx < W && !seen[cy * W + cx] && match((cy * W + cx) * 4)) {
        const k = cy * W + cx, i = k * 4;
        seen[k] = 1;
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
        if (cy > 0) {
          const ok = !seen[k - W] && match(i - W * 4);
          if (ok && !up) { stack.push(cx, cy - 1); up = true; } else if (!ok) up = false;
        }
        if (cy < H - 1) {
          const ok = !seen[k + W] && match(i + W * 4);
          if (ok && !down) { stack.push(cx, cy + 1); down = true; } else if (!ok) down = false;
        }
        cx++;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function submitDrawing() {
    // PNG is sharpest, but very busy drawings can get large: fall back to JPEG to stay under the 1 MB message limit
    let data = canvas.toDataURL('image/png');
    for (const q of [0.92, 0.8, 0.6, 0.4]) {
      if (data.length <= 900 * 1024) break;
      data = canvas.toDataURL('image/jpeg', q);
    }
    send({ type: 'submit', round: state.task.round, content: data });
  }
  $('drawSubmit').onclick = submitDrawing;

  document.addEventListener('keydown', (e) => {
    if ($('screen-draw').classList.contains('hidden')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    const map = { p: 'pen', b: 'pen', f: 'fill', e: 'eraser' };
    if (map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
  });

  // ---------- reveal ----------
  function renderReveal() {
    if (!state || state.room.phase !== 'reveal' || !revealData) return;
    const r = state.reveal;
    if (revealData.chain !== r.chain) return; // wait for the right chain to arrive
    const isHost = state.room.hostId === me.id;
    $('revealTitle').textContent = `${revealData.ownerName}’s chain (${r.chain + 1} of ${r.totalChains})`;
    const list = $('revealList');
    const shown = list.children.length;
    const key = `${state.room.code}-${r.chain}`;
    if (list.dataset.key !== key || shown > r.step + 1) {
      list.replaceChildren();
      list.dataset.key = key;
    }
    for (let i = list.children.length; i <= r.step && revealData.entries[i]; i++) list.append(entryEl(revealData.entries[i], i));
    list.lastElementChild && list.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const atEnd = r.chain === r.totalChains - 1 && r.step === revealData.length - 1;
    $('nextBtn').classList.toggle('hidden', !isHost || atEnd);
    $('prevBtn').classList.toggle('hidden', !isHost || (r.chain === 0 && r.step === 0));
    $('lobbyBtn').classList.toggle('hidden', !isHost);
    $('saveBtn').classList.toggle('hidden', r.step !== revealData.length - 1 || revealData.entries.filter(Boolean).length < revealData.length);
    const host = state.room.players.find((p) => p.id === state.room.hostId);
    $('revealHint').textContent = isHost
      ? (atEnd ? 'That’s everything! Start a new game when you’re ready.' : 'You control the show — press Next (or →).')
      : `${host ? host.name : 'The host'} is revealing the chains…`;
  }

  function entryEl(e, i) {
    const wrap = document.createElement('div');
    wrap.className = 'entry' + (i % 2 ? ' right' : '');
    const av = document.createElement('span');
    av.className = 'avatar';
    av.style.background = colorFor(e.authorName);
    av.textContent = e.authorName[0].toUpperCase();
    const bubble = document.createElement('div');
    bubble.className = 'bubble' + (e.type === 'drawing' ? ' drawing' : '');
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = i === 0 ? `${e.authorName} wrote` : e.type === 'drawing' ? `${e.authorName} drew` : `${e.authorName} guessed`;
    bubble.append(who);
    if (e.type === 'drawing') {
      if (e.content) { const img = document.createElement('img'); img.src = e.content; bubble.append(img); }
      else bubble.append(Object.assign(document.createElement('div'), { className: 'empty', textContent: '(nothing drawn)' }));
    } else {
      const t = document.createElement('div');
      t.className = e.content ? 'text' : 'empty';
      t.textContent = e.content || '(no answer)';
      bubble.append(t);
    }
    wrap.append(av, bubble);
    return wrap;
  }

  $('nextBtn').onclick = () => send({ type: 'revealNext' });
  $('prevBtn').onclick = () => send({ type: 'revealPrev' });
  $('lobbyBtn').onclick = () => send({ type: 'lobby' });
  document.addEventListener('keydown', (e) => {
    if (!state || state.room.phase !== 'reveal' || state.room.hostId !== me.id) return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); send({ type: 'revealNext' }); }
    if (e.key === 'ArrowLeft') send({ type: 'revealPrev' });
  });

  // save the whole chain as one tall PNG
  $('saveBtn').onclick = async () => {
    const entries = revealData.entries;
    const imgs = await Promise.all(entries.map((e) => new Promise((res) => {
      if (e.type !== 'drawing' || !e.content) return res(null);
      const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = e.content;
    })));
    const PAD = 30, IW = 800, IH = 500, TH = 90;
    const height = PAD + entries.reduce((h, e, i) => h + (imgs[i] ? IH + 50 : TH) + PAD, 60);
    const c = document.createElement('canvas');
    c.width = IW + PAD * 2; c.height = height;
    const x = c.getContext('2d');
    x.fillStyle = '#1f3a3d'; x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#fdf8ef'; x.font = 'bold 30px sans-serif';
    x.fillText(`Doodle Relay — ${revealData.ownerName}’s chain`, PAD, 50);
    let y = 60 + PAD;
    entries.forEach((e, i) => {
      x.fillStyle = '#fdf8ef'; x.font = '18px sans-serif';
      const verb = i === 0 ? 'wrote' : e.type === 'drawing' ? 'drew' : 'guessed';
      x.fillText(`${e.authorName} ${verb}:`, PAD, y + 20);
      if (imgs[i]) {
        x.drawImage(imgs[i], PAD, y + 35, IW, IH);
        y += IH + 50 + PAD;
      } else {
        x.font = 'bold 30px sans-serif';
        x.fillText(e.content || (e.type === 'drawing' ? '(nothing drawn)' : '(no answer)'), PAD, y + 65);
        y += TH + PAD;
      }
    });
    const a = document.createElement('a');
    a.download = `doodle-relay-${revealData.ownerName}.png`;
    a.href = c.toDataURL('image/png');
    a.click();
  };

  // ---------- toast ----------
  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2500);
  }
})();
