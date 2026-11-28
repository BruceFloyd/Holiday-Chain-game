// Holiday Chain rules (src/engine.js). Pure engine tests: fixed layouts, fixed seeds,
// and an injected clock (`now`), so nothing here depends on wall-clock time, randomness, or
// the physics. Layout boards put marbles one diameter apart in a square arrangement, so
// "next to" is exact: side neighbours are 1 apart (linked), diagonals are 1.41 apart (not).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, submitChain, activateBooster, evaluateChain, validateChain, areLinked,
  chainScore, hasValidChain, ensurePlayable, findChain, isStarActive,
} from '../src/engine.js';
import { CONFIG } from '../src/config.js';
import { loadBest, recordScore } from '../src/storage.js';
import { TEST_BOARDS } from '../src/testBoards.js';

const SNAKE = TEST_BOARDS.snake;

/** A layout game plus helpers that address pieces by (row, column). */
function board(layout, opts = {}) {
  const game = createGame({ seed: 1, layout, ...opts });
  const pos = game.layoutPositions;
  const at = (r, c) => {
    for (const [id, p] of pos) if (p.x === c + 0.5 && p.y === r + 0.5 + CONFIG.layoutHeadroom) return id;
    throw new Error(`no piece at ${r},${c}`);
  };
  return { game, pos, at, ids: (cells) => cells.map(([r, c]) => at(r, c)) };
}

/** A boustrophedon path of `n` cells across an 8-wide layout: every step is to a side neighbour. */
function snakeCells(n, cols = 8, rowOffset = 0) {
  const cells = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const k = i % cols;
    cells.push([r + rowOffset, r % 2 === 0 ? k : cols - 1 - k]);
  }
  return cells;
}
const all = (game) => [...game.pieces.values()];
const count = (game, pred) => all(game).filter(pred).length;
const fakeStore = () => {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
};

test('config: 15 moves, 8-second Star, four tile types, and a link distance that excludes diagonals', () => {
  assert.equal(CONFIG.startMoves, 15);
  assert.equal(CONFIG.starDurationMs, 8000);
  assert.deepEqual(CONFIG.tileTypes, ['snowflake', 'tree', 'cane', 'stocking']);
  assert.ok(CONFIG.linkDistance >= 1, 'touching marbles link');
  assert.ok(CONFIG.linkDistance < Math.SQRT2, 'corner-to-corner marbles do not');
  const game = createGame({ seed: 7 });
  assert.equal(game.moves, 15);
  assert.equal(game.score, 0);
  assert.equal(game.pieces.size, CONFIG.pieceCount);
  assert.ok(all(game).every((p) => p.kind === 'tile'), 'a new board holds regular tiles only');
});

test('scoring formula: n(n+1)/2', () => {
  assert.equal(chainScore(3), 6);
  assert.equal(chainScore(4), 10);
  assert.equal(chainScore(5), 15);
  assert.equal(chainScore(10), 55);
});

test('same seed gives the same tiles', () => {
  const types = (seed) => all(createGame({ seed })).map((p) => p.type);
  assert.deepEqual(types(42), types(42));
  assert.notDeepEqual(types(42), types(43));
});

test('linking: touching and near-touching marbles link; a gap or a diagonal does not', () => {
  const a = { x: 0, y: 0 };
  assert.equal(areLinked(a, { x: 1, y: 0 }), true, 'touching');
  assert.equal(areLinked(a, { x: 0.5, y: 0.866 }), true, 'touching at an angle, as in a real pile');
  assert.equal(areLinked(a, { x: 1.2, y: 0 }), true, 'a small gap');
  assert.equal(areLinked(a, { x: 1, y: 1 }), false, 'diagonal in a square arrangement');
  assert.equal(areLinked(a, { x: 2, y: 0 }), false, 'one marble between them');
  assert.equal(areLinked(a, undefined), false, 'a marble that is not on the board');
});

test('a 3-tile chain scores 6 and spends 1 move', () => {
  const { game, pos, ids } = board(SNAKE);
  const res = submitChain(game, ids(snakeCells(3)), pos);
  assert.equal(res.valid, true);
  assert.equal(res.points, 6);
  assert.equal(game.score, 6);
  assert.equal(game.moves, 14);
  assert.equal(res.booster, null);
  assert.equal(res.removed.length, 3);
  assert.equal(res.spawned.length, 3, 'three new tiles replace them');
  assert.equal(game.pieces.size, 64, 'the piece count is constant');
  assert.ok(res.spawned.every((id) => game.pieces.get(id).kind === 'tile'));
});

test('a chain may turn corners', () => {
  const { game, pos, ids } = board(SNAKE);
  const res = submitChain(game, ids([[0, 0], [0, 1], [1, 1], [1, 2]]), pos);
  assert.equal(res.valid, true);
  assert.equal(res.points, 10);
});

test('invalid chains spend nothing: 2 tiles, diagonal, repeat, mixed types, booster in path', () => {
  const { game, pos, ids } = board(['TTTT', 'TSTT', 'TT*T', 'TTTT']);
  const before = JSON.stringify([...game.pieces]);
  const bad = {
    'too-short': [[0, 0], [0, 1]],
    'not-adjacent': [[0, 0], [1, 0], [2, 1]], // last step is diagonal
    'repeated-tile': [[0, 0], [0, 1], [0, 0]],
    'mixed-types': [[0, 1], [1, 1], [2, 1]],
    'not-a-tile': [[2, 1], [2, 2], [2, 3]],
  };
  for (const [reason, cells] of Object.entries(bad)) {
    const res = submitChain(game, ids(cells), pos);
    assert.equal(res.valid, false, reason);
    assert.equal(res.reason, reason);
  }
  assert.equal(game.moves, 15);
  assert.equal(game.score, 0);
  assert.equal(JSON.stringify([...game.pieces]), before, 'the board is untouched');
  // A pure diagonal line of 3 is also rejected.
  assert.equal(validateChain(game, ids([[0, 0], [1, 1], [2, 2]]), pos).valid, false);
});

test('an 8-tile chain earns a Star where the chain ended', () => {
  const { game, pos, ids } = board(SNAKE);
  const res = submitChain(game, ids(snakeCells(8)), pos);
  assert.equal(res.points, 36);
  assert.equal(game.moves, 14);
  assert.equal(res.bonusMoves, 0);
  assert.equal(res.booster.kind, 'star');
  assert.deepEqual([res.booster.x, res.booster.y], [7.5, 0.5 + CONFIG.layoutHeadroom], 'the place of the last tile in the chain');
  assert.equal(game.pieces.get(res.booster.id).kind, 'star');
  assert.equal(res.spawned.length, 7, 'the Star takes one of the eight places');
  assert.equal(game.pieces.size, 64);
});

test('a 9-tile chain also earns a Star', () => {
  const { game, pos, ids } = board(SNAKE);
  assert.equal(submitChain(game, ids(snakeCells(9)), pos).booster.kind, 'star');
});

test('no second Star while a Star is on the board', () => {
  const { game, pos, ids } = board(['TTTTTTTT', 'TTTTTTTT', 'TTT*TTTT', 'TTTTTTTT']);
  const res = submitChain(game, ids(snakeCells(8)), pos);
  assert.equal(res.valid, true);
  assert.equal(res.points, 36);
  assert.equal(res.booster, null);
  assert.equal(count(game, (p) => p.kind === 'star'), 1);
});

test('no Star when the 8-tile chain is the final move', () => {
  const { game, pos, ids } = board(SNAKE, { moves: 1 });
  const res = submitChain(game, ids(snakeCells(8)), pos);
  assert.equal(res.points, 36);
  assert.equal(res.booster, null);
  assert.equal(game.moves, 0);
  assert.equal(game.over, true);
  assert.equal(res.gameOver, true);
  assert.equal(count(game, (p) => p.kind === 'star'), 0);
});

test('a 10-tile chain with 1 move left scores 55, earns Holly, and leaves 1 move', () => {
  const { game, pos, ids } = board(SNAKE, { moves: 1 });
  const res = submitChain(game, ids(snakeCells(10)), pos);
  assert.equal(res.points, 55);
  assert.equal(game.score, 55);
  assert.equal(res.bonusMoves, 1);
  assert.equal(res.booster.kind, 'holly');
  assert.equal(game.moves, 1);
  assert.equal(game.over, false);
  assert.equal(count(game, (p) => p.kind === 'holly'), 1);
});

test('a 14-tile chain earns Holly, not a Bell; a Holly chain ignores the one-Star limit', () => {
  const { game, pos, ids } = board(SNAKE);
  submitChain(game, ids(snakeCells(8)), pos);
  assert.equal(count(game, (p) => p.kind === 'star'), 1);
  const res = submitChain(game, ids(snakeCells(14, 8, 1)), pos);
  assert.equal(res.booster.kind, 'holly');
  assert.equal(res.points, 105);
});

test('the round ends when moves reach 0, and nothing works afterwards', () => {
  const { game, pos, ids } = board(SNAKE, { moves: 1 });
  submitChain(game, ids(snakeCells(3)), pos);
  assert.equal(game.over, true);
  const again = evaluateChain(game, ids(snakeCells(3, 8, 1)), pos);
  assert.equal(again.valid, false);
  assert.equal(again.reason, 'round-over');
  assert.equal(game.score, 6);
});

test('Star: activation is free, doubles chain points, and makes chains cost no move', () => {
  const { game, pos, at, ids } = board(['*TTTTTTT', ...Array(7).fill('TTTTTTTT')]);
  const tap = activateBooster(game, at(0, 0), pos, 1000);
  assert.equal(tap.valid, true);
  assert.equal(tap.kind, 'star');
  assert.equal(tap.points, 0);
  assert.equal(tap.cleared, 0);
  assert.equal(game.moves, 15, 'activating a booster costs no move');
  assert.equal(game.starUntil, 9000);
  assert.equal(isStarActive(game, 8999), true);
  assert.equal(isStarActive(game, 9000), false);
  assert.equal(tap.spawned.length, 1, 'one tile replaces the used Star');

  const res = submitChain(game, ids([[7, 1], [7, 2], [7, 3]]), pos, 2000);
  assert.equal(res.points, 12, 'a 3-tile chain during the Star scores 12');
  assert.equal(res.moveCost, 0);
  assert.equal(game.moves, 15, 'and spends no move');
  assert.equal(game.score, 12);
});

test('Star: after the countdown ends, chains score and cost as normal', () => {
  const { game, pos, at, ids } = board(['*TTTTTTT', ...Array(7).fill('TTTTTTTT')]);
  activateBooster(game, at(0, 0), pos, 0);
  const res = submitChain(game, ids([[7, 1], [7, 2], [7, 3]]), pos, CONFIG.starDurationMs);
  assert.equal(res.points, 6);
  assert.equal(game.moves, 14);
});

test('Star: a Bell that clears 4 tiles during the Star scores 80', () => {
  // Exactly 4 cane tiles on the board; the Bell (c) shows cane.
  const { game, pos, at } = board(['*cTTTTTT', 'CTTTTTTT', 'TTCTTTTT', 'TTTTCTTT', 'TTTTTTCT']);
  game.starUntil = CONFIG.starDurationMs; // the tiles that refill could be canes, so do not tap the Star here
  const res = activateBooster(game, at(0, 1), pos, 500);
  assert.equal(res.cleared, 4);
  assert.equal(res.points, 80);
  assert.equal(game.score, 80);
  assert.equal(game.moves, 15);
});

test('Holly: clears the regular tiles around it, 10 points each, and leaves other boosters intact', () => {
  // Holly on the top edge: 5 neighbours, one of which is a Bell. So 4 regular tiles clear.
  const { game, pos, at } = board(['TTHsTTTT', 'TTSSTTTT', 'TTTTTTTT', 'TTTTTTTT']);
  const bellId = at(0, 3);
  const blast = new Set([at(0, 1), at(1, 1), at(1, 2), at(1, 3)]);
  const outside = all(game).map((p) => p.id).filter((id) => !blast.has(id) && id !== at(0, 2));

  const res = activateBooster(game, at(0, 2), pos, 0);
  assert.equal(res.kind, 'holly');
  assert.equal(res.cleared, 4);
  assert.deepEqual(new Set(res.clearedPieces.map((p) => p.id)), blast);
  assert.equal(res.points, 40);
  assert.equal(game.score, 40);
  assert.equal(game.moves, 15);
  assert.ok(game.pieces.has(bellId), 'the Bell next to the Holly survives');
  assert.ok(outside.every((id) => game.pieces.has(id)), 'tiles outside the blast survive');
  assert.equal(count(game, (p) => p.kind === 'holly'), 0, 'the Holly is used up');
  assert.equal(res.spawned.length, 5, 'four tiles and the Holly are replaced');
  assert.equal(game.pieces.size, 32);
});

test('Holly: the default blast is a 3x3 block on a square layout, and the size is configurable', () => {
  const layout = Array(8).fill('TTTTTTTT').map((row, r) => (r === 3 ? 'TTTHTTTT' : row));
  const small = board(layout);
  assert.equal(activateBooster(small.game, small.at(3, 3), small.pos).cleared, 8);
  const big = board(layout, { config: { hollyRadius: 2.9 } });
  assert.equal(activateBooster(big.game, big.at(3, 3), big.pos).cleared, 24, 'a 5x5 block');
});

test('Holly in a real pile clears by distance, whatever the arrangement', () => {
  const game = createGame({ seed: 1, layout: ['H'] });
  const [hollyId] = game.pieces.keys();
  const pos = new Map([[hollyId, { x: 4, y: 4 }]]);
  const near = [[5, 4], [4.5, 4.87], [3.5, 3.13], [2.9, 4.6]]; // 1.0, 1.0, 1.0, 1.25 away
  const far = [[6, 4], [4, 6.2], [5.5, 5.5]]; // 2.0, 2.2, 2.12 away
  const add = ([x, y]) => {
    const piece = { id: game.nextId++, kind: 'tile', type: 'tree' };
    game.pieces.set(piece.id, piece);
    pos.set(piece.id, { x, y });
    return piece.id;
  };
  const nearIds = near.map(add);
  const farIds = far.map(add);
  const res = activateBooster(game, hollyId, pos);
  assert.equal(res.cleared, 4);
  assert.ok(nearIds.every((id) => !game.pieces.has(id)));
  assert.ok(farIds.every((id) => game.pieces.has(id)));
});

test('a 15-tile chain earns a Bell that shows one of the four tile types, plus a bonus move', () => {
  const { game, pos, ids } = board(SNAKE);
  const res = submitChain(game, ids(snakeCells(15)), pos);
  assert.equal(res.points, 120);
  assert.equal(res.booster.kind, 'bell');
  assert.ok(CONFIG.tileTypes.includes(res.booster.type));
  assert.equal(res.bonusMoves, 1);
  assert.equal(game.moves, 15, '15 - 1 + 1');
  assert.equal(game.pieces.get(res.booster.id).type, res.booster.type);
});

test('the Bell clears every tile of its displayed type and nothing else', () => {
  for (const bellChar of ['s', 't', 'c', 'k']) {
    const { game, pos, at } = board(['TSCKTSCK', `${bellChar}*HKCSTT`, 'CCKKSSTT', 'KTSCKTSC']);
    const bell = game.pieces.get(at(1, 0));
    const target = all(game).filter((p) => p.kind === 'tile' && p.type === bell.type);
    const others = all(game).filter((p) => p.id !== bell.id && !target.includes(p));
    assert.ok(target.length >= 6 && others.length >= 20);

    const res = activateBooster(game, bell.id, pos, 0);
    assert.equal(res.cleared, target.length, `${bell.type}: clears every tile of that type`);
    assert.ok(res.clearedPieces.every((p) => p.type === bell.type));
    assert.equal(res.points, target.length * 10);
    assert.equal(game.score, target.length * 10);
    assert.equal(game.moves, 15);
    assert.ok(target.every((p) => !game.pieces.has(p.id)), 'no targeted tile remains');
    assert.ok(others.every((p) => game.pieces.has(p.id)), 'every other piece remains, boosters included');
  }
});

test('tapping a regular tile is not a booster activation', () => {
  const { game, pos, at } = board(SNAKE);
  const res = activateBooster(game, at(0, 0), pos);
  assert.equal(res.valid, false);
  assert.equal(game.score, 0);
});

test('incidental matches after a refill score nothing', () => {
  // The refill is new tiles of random types. Whatever they form, the score is the chain only.
  for (const seed of [11, 12, 13, 14, 15]) {
    const game = createGame({ seed, layout: SNAKE });
    const pos = game.layoutPositions;
    const res = submitChain(game, findChain(game, pos, 3), pos);
    assert.equal(game.score, 6, `seed ${seed}`);
    assert.equal(res.points, 6);
    assert.equal(game.moves, 14);
  }
});

test('hasValidChain and findChain agree, and findChain returns real chains', () => {
  const dead = board(TEST_BOARDS.deadlock);
  assert.equal(hasValidChain(dead.game, dead.pos), false);
  assert.equal(findChain(dead.game, dead.pos, 3), null);

  const live = board(['TTK', 'KTS', 'SKS']); // one L-shaped group of three trees
  assert.equal(hasValidChain(live.game, live.pos), true);
  const chain = findChain(live.game, live.pos, 3);
  assert.equal(validateChain(live.game, chain, live.pos).valid, true);
  assert.equal(findChain(live.game, live.pos, 4), null);

  const snake = board(SNAKE);
  for (const n of [8, 10, 15]) {
    assert.equal(validateChain(snake.game, findChain(snake.game, snake.pos, n), snake.pos).valid, true, `chain of ${n}`);
  }
});

test('reshuffle: a board with no chain gets its tile types shuffled for free; boosters and places stay', () => {
  const layout = [...TEST_BOARDS.deadlock];
  layout[3] = 'KCK*HCKt';
  const { game, pos, at } = board(layout, { seed: 5 });
  assert.equal(hasValidChain(game, pos), false);
  const typeCount = (type) => count(game, (p) => p.kind === 'tile' && p.type === type);
  const before = CONFIG.tileTypes.map(typeCount);
  const boosters = [[3, 3], [3, 4], [3, 7]].map(([r, c]) => ({ ...game.pieces.get(at(r, c)) }));
  const idsBefore = [...game.pieces.keys()];

  assert.equal(ensurePlayable(game, pos), true);
  assert.equal(hasValidChain(game, pos), true);
  assert.equal(game.moves, 15);
  assert.equal(game.score, 0);
  assert.deepEqual([...game.pieces.keys()], idsBefore, 'no piece is added or removed');
  assert.deepEqual(boosters.map((b) => game.pieces.get(b.id)), boosters, 'boosters are untouched');
  assert.deepEqual(CONFIG.tileTypes.map(typeCount), before, 'the same tiles, in different places');
  assert.equal(ensurePlayable(game, pos), false, 'a playable board is left alone');
});

test('personal best: saved locally, kept across Play Again, and only replaced by a higher score', () => {
  const store = fakeStore();
  assert.equal(loadBest(store), 0);

  const { game, pos, ids } = board(SNAKE, { moves: 1 });
  submitChain(game, ids(snakeCells(9)), pos); // 45 points, round over
  assert.equal(game.over, true);
  assert.deepEqual(recordScore(store, game.score), { best: 45, isNew: true });

  const next = createGame({ seed: 2 }); // Play Again
  assert.equal(next.score, 0);
  assert.equal(next.moves, 15);
  assert.equal(next.over, false);
  assert.equal(next.starUntil, 0);
  assert.equal(loadBest(store), 45, 'the best survives the reset');

  assert.deepEqual(recordScore(store, 6), { best: 45, isNew: false });
  assert.deepEqual(recordScore(store, 120), { best: 120, isNew: true });
});

test('personal best: broken storage never throws', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(loadBest(broken), 0);
  assert.deepEqual(recordScore(broken, 30), { best: 30, isNew: true });
});
