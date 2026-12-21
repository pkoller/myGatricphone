// Doodle Relay — Cloudflare Worker.
// Static files in /public are served by Cloudflare directly (see wrangler.jsonc).
// WebSocket connections on /ws go to one Durable Object per room, which runs the game.

import { DurableObject } from 'cloudflare:workers';
import { Room, makeCode, isValidCode } from '../src/room.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/ws') return env.ASSETS.fetch(request);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket connection', { status: 426 });
    }
    let code = (url.searchParams.get('code') || '').toUpperCase();
    if (!code) code = makeCode();
    else if (!isValidCode(code)) return new Response('Bad room code', { status: 400 });

    url.searchParams.set('code', code);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    return stub.fetch(new Request(url, request));
  },
};

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
  }

  async fetch(request) {
    const code = new URL(request.url).searchParams.get('code');
    if (!this.room) this.room = new Room(code);

    const [client, server] = Object.values(new WebSocketPair());
    // Plain accept() (not hibernation) keeps this object, and the game held in
    // its memory, alive for as long as anyone is connected.
    server.accept();
    const { onMessage, onClose } = this.room.connect(server);
    server.addEventListener('message', (e) => onMessage(typeof e.data === 'string' ? e.data : ''));
    server.addEventListener('close', () => onClose());
    server.addEventListener('error', () => onClose());

    return new Response(null, { status: 101, webSocket: client });
  }
}
