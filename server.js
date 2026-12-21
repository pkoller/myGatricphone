// Doodle Relay — local Node server (for playing on your own machine or any Node host).
// Run with: npm install && npm start, then open http://localhost:3000
// For Cloudflare, see worker/index.js instead.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room, makeCode, isValidCode } from './src/room.js';

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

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

const rooms = new Map(); // code -> Room

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = new Room(code, { onEmpty: () => rooms.delete(code) });
    rooms.set(code, room);
  }
  return room;
}

// Same URL scheme as the Cloudflare Worker: /ws to create a room, /ws?code=ABCDE to join one.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') return socket.destroy();
  let code = (url.searchParams.get('code') || '').toUpperCase();
  if (!code) {
    do code = makeCode(); while (rooms.has(code));
  } else if (!isValidCode(code)) {
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const room = getRoom(code);
    const { onMessage, onClose } = room.connect(ws);
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (data) => onMessage(data.toString()));
    ws.on('close', () => {
      onClose();
      // drop rooms nobody ever joined (e.g. a mistyped code)
      if (room.isEmpty && rooms.get(code) === room) rooms.delete(code);
    });
  });
});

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
