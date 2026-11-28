// Holiday Chain — game rules. No DOM, no timers, no globals.
//
// The board is a loose pile of marbles, not a grid. The engine owns WHAT the pieces are
// (kind, type), the score, and the moves. It does not own WHERE they are: every function
// that needs geometry takes `positions`, a Map of piece id -> { x, y }, measured in marble
// diameters. The caller (the physics in the app, a fixed layout in tests) supplies it.
// Time is passed in as `now` (milliseconds on any monotonic clock), so tests control it.
//
// Piece shapes (state.pieces: Map id -> piece):
//   { id, kind: 'tile',  type }
//   { id, kind: 'star' }
//   { id, kind: 'holly' }
//   { id, kind: 'bell',  type }   // `type` = the tile type the Bell clears

import { CONFIG } from './config.js';

/** Seeded PRNG (mulberry32). Same seed, same sequence. */
export function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Layout characters for seeded test boards.
// Upper case = regular tile. Lower case = Bell of that type. '*' = Star. 'H' = Holly.
const TILE_CHARS = { S: 'snowflake', T: 'tree', C: 'cane', K: 'stocking' };
const BELL_CHARS = { s: 'snowflake', t: 'tree', c: 'cane', k: 'stocking' };

/**
 * @param {object} [opts]
 * @param {number} [opts.seed]     PRNG seed for tile types.
 * @param {string[]} [opts.layout] Fixed test board, one string per row. Pieces sit one marble
 *                                 diameter apart; their places are returned in state.layoutPositions.
 * @param {number} [opts.moves]    Override the starting move count.
 * @param {object} [opts.config]   Config overrides.
 */
export function createGame(opts = {}) {
  const config = { ...CONFIG, ...(opts.config || {}) };
  const state = {
    config,
    rng: createRng(opts.seed ?? 1),
    nextId: 1,
    pieces: new Map(),
    width: config.boardWidth,
    height: config.boardHeight,
    layoutPositions: null,
    score: 0,
    moves: opts.moves ?? config.startMoves,
    starUntil: 0,
    over: false,
  };

  if (opts.layout) {
    state.width = opts.layout[0].length;
    state.height = opts.layout.length + config.layoutHeadroom;
    state.layoutPositions = new Map();
    opts.layout.forEach((row, r) => [...row].forEach((ch, c) => {
      let piece;
      if (TILE_CHARS[ch]) piece = { kind: 'tile', type: TILE_CHARS[ch] };
      else if (BELL_CHARS[ch]) piece = { kind: 'bell', type: BELL_CHARS[ch] };
      else if (ch === '*') piece = { kind: 'star' };
      else if (ch === 'H') piece = { kind: 'holly' };
      else if (ch === '.') return; // empty space
      else throw new Error(`Unknown layout character "${ch}"`);
      piece.id = state.nextId++;
      state.pieces.set(piece.id, piece);
      state.layoutPositions.set(piece.id, { x: c + 0.5, y: r + 0.5 + config.layoutHeadroom });
    }));
  } else {
    for (let i = 0; i < config.pieceCount; i++) addTile(state);
  }
  return state;
}

function randomType(state) {
  const types = state.config.tileTypes;
  return types[Math.floor(state.rng() * types.length)];
}

function addTile(state) {
  const piece = { id: state.nextId++, kind: 'tile', type: randomType(state) };
  state.pieces.set(piece.id, piece);
  return piece;
}

/**
 * Board upkeep, not a move: add `n` new regular tiles. The app calls this when the settled
 * pile has room for more marbles. Returns the new ids. Never changes score or moves.
 */
export function addTiles(state, n) {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(addTile(state).id);
  return ids;
}

/**
 * Board upkeep, not a move: take pieces off the board with no score. The app calls this for
 * a marble that came to rest above the top edge, where it could never be reached.
 */
export function discardPieces(state, ids) {
  for (const id of ids) state.pieces.delete(id);
}

/** Points for a chain of n tiles: n(n+1)/2. */
export function chainScore(n) {
  return (n * (n + 1)) / 2;
}

export function isStarActive(state, now) {
  return now < state.starUntil;
}

export function starRemainingMs(state, now) {
  return Math.max(0, state.starUntil - now);
}

/**
 * Two marbles link when their centres are within `linkDistance` diameters. Touching marbles
 * are 1 apart. The limit must stay below 1.41, or marbles that only meet corner to corner in
 * a square arrangement (a diagonal) would link.
 */
export function areLinked(a, b, config = CONFIG) {
  return Boolean(a && b) && Math.hypot(a.x - b.x, a.y - b.y) <= config.linkDistance;
}

/** A chain is valid when it has enough identical regular tiles, each linked to the next, with no repeats. */
export function validateChain(state, ids, positions) {
  const cfg = state.config;
  if (!Array.isArray(ids) || ids.length < cfg.minChain) return { valid: false, reason: 'too-short' };
  const seen = new Set();
  let type = null;
  for (let i = 0; i < ids.length; i++) {
    const piece = state.pieces.get(ids[i]);
    if (!piece || piece.kind !== 'tile') return { valid: false, reason: 'not-a-tile' };
    if (type === null) type = piece.type;
    else if (piece.type !== type) return { valid: false, reason: 'mixed-types' };
    if (seen.has(piece.id)) return { valid: false, reason: 'repeated-tile' };
    seen.add(piece.id);
    if (i > 0 && !areLinked(positions.get(ids[i - 1]), positions.get(ids[i]), cfg)) {
      return { valid: false, reason: 'not-adjacent' };
    }
  }
  return { valid: true, type };
}

function hasStarOnBoard(state) {
  for (const piece of state.pieces.values()) if (piece.kind === 'star') return true;
  return false;
}

/**
 * Work out what a chain would do, without changing the state.
 * The UI uses this for the drag preview; submitChain uses it for the real move.
 */
export function evaluateChain(state, ids, positions, now = 0) {
  const cfg = state.config;
  if (state.over) return { valid: false, reason: 'round-over', points: 0, moveCost: 0 };
  const check = validateChain(state, ids, positions);
  if (!check.valid) return { valid: false, reason: check.reason, points: 0, moveCost: 0 };

  const n = ids.length;
  const starActive = isStarActive(state, now);
  const points = chainScore(n) * (starActive ? cfg.starMultiplier : 1);
  const moveCost = starActive ? 0 : 1;
  const bonusMoves = n >= cfg.bonusMoveMin ? cfg.bonusMoves : 0;
  // Cost and bonus are applied together, before the game-over check.
  const movesAfter = state.moves - moveCost + bonusMoves;

  let booster = null;
  if (n >= cfg.bellMin) booster = 'bell';
  else if (n >= cfg.hollyMin) booster = 'holly';
  else if (n >= cfg.starMin && !hasStarOnBoard(state) && movesAfter > 0) booster = 'star';

  return { valid: true, n, type: check.type, starActive, points, moveCost, bonusMoves, movesAfter, booster };
}

function refill(state, count) {
  const spawned = [];
  for (let i = 0; i < count; i++) spawned.push(addTile(state).id);
  return spawned;
}

/**
 * Submit a chain. Changes the state only when the chain is valid.
 * Returns the outcome plus:
 *   removed  ids taken off the board
 *   booster  the new booster piece, with the x, y of the last tile in the chain, or null
 *   spawned  ids of new tiles; the caller drops them in from the top
 * Each cleared piece is replaced one for one. No points are ever awarded for what the refill happens to form.
 */
export function submitChain(state, ids, positions, now = 0) {
  const outcome = evaluateChain(state, ids, positions, now);
  if (!outcome.valid) return outcome;

  for (const id of ids) state.pieces.delete(id);

  let booster = null;
  if (outcome.booster) {
    const at = positions.get(ids[ids.length - 1]);
    booster = { id: state.nextId++, kind: outcome.booster };
    if (booster.kind === 'bell') booster.type = randomType(state);
    state.pieces.set(booster.id, booster);
    booster = { ...booster, x: at.x, y: at.y };
  }

  state.score += outcome.points;
  state.moves = outcome.movesAfter;
  state.over = state.moves <= 0;

  const spawned = refill(state, ids.length - (booster ? 1 : 0));
  return { ...outcome, removed: [...ids], booster, spawned, gameOver: state.over };
}

/** Tap a booster. Never costs a move. */
export function activateBooster(state, id, positions, now = 0) {
  const cfg = state.config;
  const piece = state.pieces.get(id);
  if (state.over || !piece || piece.kind === 'tile') return { valid: false, reason: 'not-a-booster', points: 0 };

  const starActive = isStarActive(state, now);
  const cleared = [];

  if (piece.kind === 'star') {
    state.starUntil = now + cfg.starDurationMs;
  } else if (piece.kind === 'holly') {
    const centre = positions.get(id);
    for (const other of state.pieces.values()) {
      if (other.kind !== 'tile') continue; // other boosters stay
      const p = positions.get(other.id);
      if (p && Math.hypot(p.x - centre.x, p.y - centre.y) <= cfg.hollyRadius) cleared.push(other);
    }
  } else if (piece.kind === 'bell') {
    for (const other of state.pieces.values()) {
      if (other.kind === 'tile' && other.type === piece.type) cleared.push(other);
    }
  }

  for (const other of cleared) state.pieces.delete(other.id);
  state.pieces.delete(id);

  const points = cleared.length * cfg.boosterPointsPerTile * (starActive ? cfg.starMultiplier : 1);
  state.score += points;

  return {
    valid: true,
    kind: piece.kind,
    type: piece.type ?? null,
    starActive,
    cleared: cleared.length,
    clearedPieces: cleared,
    points,
    removed: [...cleared.map((p) => p.id), id],
    spawned: refill(state, cleared.length + 1),
  };
}

/** Linked same-type neighbours of every regular tile. */
function linkGraph(state, positions) {
  const tiles = [...state.pieces.values()].filter((p) => p.kind === 'tile' && positions.has(p.id));
  const links = new Map(tiles.map((t) => [t.id, []]));
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      if (tiles[i].type !== tiles[j].type) continue;
      if (!areLinked(positions.get(tiles[i].id), positions.get(tiles[j].id), state.config)) continue;
      links.get(tiles[i].id).push(tiles[j].id);
      links.get(tiles[j].id).push(tiles[i].id);
    }
  }
  return links;
}

/** True when at least `minChain` identical regular tiles form a linked group somewhere. */
export function hasValidChain(state, positions) {
  const links = linkGraph(state, positions);
  const seen = new Set();
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    // A linked group of n tiles always contains a path of 3 when n >= 3. For a larger
    // minChain this is a necessary check, not a sufficient one.
    let size = 0;
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const id = stack.pop();
      size++;
      for (const next of links.get(id)) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    if (size >= state.config.minChain) return true;
  }
  return false;
}

/**
 * Find some valid chain of exactly `n` tiles, or null. Depth-first with a work limit, so it
 * can miss a chain on a hard board. Used by tests and the test hooks, not by the rules.
 */
export function findChain(state, positions, n, budget = 200000) {
  const links = linkGraph(state, positions);
  let work = 0;
  const walk = (path, used) => {
    if (path.length === n) return path;
    if (++work > budget) return null;
    // Try the least-connected neighbour first: it hugs the edge and leaves room to continue.
    const next = links.get(path[path.length - 1]).filter((id) => !used.has(id))
      .sort((a, b) => links.get(a).length - links.get(b).length);
    for (const id of next) {
      used.add(id);
      path.push(id);
      const found = walk(path, used);
      if (found) return found;
      path.pop();
      used.delete(id);
    }
    return null;
  };
  for (const start of links.keys()) {
    const found = walk([start], new Set([start]));
    if (found) return [...found];
    if (work > budget) return null;
  }
  return null;
}

/**
 * If no chain is possible, shuffle the tile types among the regular tiles. Pieces do not
 * move and boosters are untouched. Never costs a move. Returns true when a reshuffle happened.
 */
export function ensurePlayable(state, positions) {
  if (hasValidChain(state, positions)) return false;
  const tiles = [...state.pieces.values()].filter((p) => p.kind === 'tile');
  const types = tiles.map((t) => t.type);

  for (let attempt = 0; attempt < state.config.reshuffleAttempts; attempt++) {
    for (let i = types.length - 1; i > 0; i--) {
      const j = Math.floor(state.rng() * (i + 1));
      [types[i], types[j]] = [types[j], types[i]];
    }
    tiles.forEach((t, i) => (t.type = types[i]));
    if (hasValidChain(state, positions)) return true;
  }
  // Last resort: the tile mix itself cannot form a chain, so re-roll the types.
  for (let attempt = 0; attempt < state.config.reshuffleAttempts; attempt++) {
    for (const t of tiles) t.type = randomType(state);
    if (hasValidChain(state, positions)) return true;
  }
  return true;
}
