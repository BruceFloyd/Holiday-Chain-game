# Holiday Chain

A mobile-first marble-chain game for the browser. Drag through 3 or more matching icons. Make longer chains to earn boosters.

Plain HTML, CSS, and ES modules. No dependencies, no build step, no backend. Original artwork.

## Run it

The game is the static files at the root of this repository: `index.html`, `styles.css`, and `src/`.

- **Host it:** upload those files to any static web host, or serve the repository root.
- **Locally:** `npm run serve`, then open the address it prints. Opening `index.html` straight from disk does not work, because browsers block ES modules on `file://`.

## Rules

- Each round starts with 15 moves and 0 points.
- The board is a loose pile of marbles, not a grid. Marbles pour in from the top and rest where they land.
- A chain is 3 or more identical tiles, each **linked** to the next. Two marbles link when they touch or nearly touch (centres within 1.25 marble diameters).
- A chain of N tiles scores N × (N + 1) / 2. Examples: 3 = 6, 4 = 10, 5 = 15, 10 = 55.
- A valid chain costs 1 move. An invalid chain costs nothing.
- A chain of 10 or more returns 1 bonus move. Cost and bonus apply before the game-over check.
- The round ends when moves reach 0.
- Cleared marbles are replaced from the top. A refill never scores by itself.
- If the pile comes to rest with no chain available, the tile types are shuffled for free.

### Boosters

A booster appears where the chain ended. It acts only when tapped, and tapping never costs a move.

| Chain | Booster | Effect |
|---|---|---|
| 8–9 | Star | For 8 seconds, points are doubled and chains cost no move. Not awarded if a Star is already on the board or the move ends the round. |
| 10–14 | Holly | Clears the regular tiles around it. 10 points each. |
| 15+ | Bell | Clears every regular tile of the type shown on it. 10 points each. |

## Code layout

| File | Role |
|---|---|
| `src/config.js` | Every tunable number |
| `src/engine.js` | The rules. Pure: no DOM, no timers; time and marble positions are passed in |
| `src/physics.js` | The marble pile. Pure and seedable |
| `src/ui.js` | Rendering and Pointer Events input |
| `src/storage.js` | Personal best in `localStorage`, guarded |
| `src/testBoards.js` | Fixed boards for testing |

The engine owns what each piece is, the score, and the moves. The physics owns where each piece is. That split lets the rules be tested on fixed layouts with no physics at all.

## Tests

- `npm test` runs the rule tests and the seeded physics tests. No install needed.
- `npm run test:e2e` plays the game in Chromium with mouse and touch. It needs `npm install` first (Playwright). Set `CHROMIUM_PATH` to use a different browser binary.

Test hooks in the browser: `?board=snake`, `?board=boosters`, `?board=deadlock`, `?seed=7`, `?moves=2`.

## Known limits

- Not yet verified on a real iPhone in Safari. Only Chromium, including a 390 px touch emulation, has been tested.
- The board is drag-only, so it cannot be played from a keyboard.
- Long chains are rare with four tile types in a random pile, so boosters are scarce. Not tuned yet.
- Board size, Star duration, Holly radius, link distance, and all physics values are prototype defaults.
