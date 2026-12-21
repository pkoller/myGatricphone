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
For friends on other networks, host it somewhere public (any Node host works) or use a tunnel.

## Features

- Rooms with 5-letter codes and share links, for 2–16 players
- Drawing tools: pen, fill bucket, eraser, 4 brush sizes, 16 colours, undo, clear
- Timers the host can change; if time runs out, whatever you have is sent automatically
- If you refresh the page, you rejoin the same room
- The host controls the reveal; anyone can save a finished chain as an image
