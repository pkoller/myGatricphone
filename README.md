# Doodle Relay

A multiplayer draw-and-guess "telephone" game that runs in the browser.

## How a game goes

1. Everyone writes a sentence (or rolls the 🎲 for an idea).
2. Each sentence goes to the next player, who **draws** it.
3. That drawing goes to the next player, who **guesses** what it is.
4. Drawing and guessing take turns until every chain has gone around the group.
5. The host reveals each chain step by step, so everyone sees how the idea changed.

## Run it

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000, create a room and send friends the link.

## Publish on Cloudflare

The game runs on **Cloudflare Workers** with a Durable Object per room. The free plan is enough.
Use Workers, not Pages: Pages can't host the live game server.

**From GitHub (deploys again on every push):**

1. In the Cloudflare dashboard go to **Workers & Pages → Create → Import a repository** and pick this repo.
2. Settings:
   - **Build command:** leave empty
   - **Deploy command:** `npx wrangler deploy`
   - **Root directory:** `/`
3. Save and deploy. The game will be at `https://doodle-relay.<your-subdomain>.workers.dev`.

**From your computer instead:**

```bash
npx wrangler login
```

```bash
npm run deploy
```

To try the Cloudflare version locally, run `npm run dev` and open http://localhost:8787.

## How the code is laid out

- `src/room.js` holds the game rules. Both servers use it.
- `server.js` is the plain Node server (`npm start`).
- `worker/index.js` is the Cloudflare Worker and Durable Object (`wrangler.jsonc` configures it).
- `public/` holds the page, styles and drawing tools.

## Features

- Rooms with 5-letter codes and share links, for 2–16 players
- Drawing tools: pen, fill bucket, eraser, 4 brush sizes, 16 colours, undo, clear
- A **Rounds** setting: "Auto" gives one turn per player; or pick a number of rounds, where each round is a text turn plus a drawing turn (e.g. 4 players × 3 rounds = 6 turns, so chains go around the group more than once)
- Timers the host can change; if time runs out, whatever you have is sent automatically
- If you refresh the page, you rejoin the same room
- The host controls the reveal; anyone can save a finished chain as an image
