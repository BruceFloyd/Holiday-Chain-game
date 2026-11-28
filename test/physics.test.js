// Holiday Chain marble physics (src/physics.js). Seeded, no wall clock.
// The pile is free: these tests check that it behaves like a pile of marbles and that the
// rules can play on whatever arrangement results. They do NOT expect a grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '../src/physics.js';
import {
  createGame, createRng, submitChain, activateBooster, ensurePlayable, findChain, hasValidChain, validateChain,
  addTiles, discardPieces,
} from '../src/engine.js';
import { CONFIG } from '../src/config.js';
import { TEST_BOARDS } from '../src/testBoards.js';

const P = CONFIG.physics;
const MAX_POKE = 0.45; // marble diameters
let worstPoke = -Infinity;

function deal(seed) {
  const game = createGame({ seed });
  const world = createWorld({ width: game.width, height: game.height, physics: P, random: createRng(seed + 1000) });
  world.pour([...game.pieces.keys()]);
  return { game, world };
}

/**
 * Let the pile rest, then keep the board full the way the app does: top up while there is
 * room, and take away a marble stuck above the top edge. Returns the simulated seconds.
 */
function settleAndFill(world, game) {
  let t = world.settle(12);
  for (let round = 0; round < 12; round++) {
    const plan = world.fillPlan();
    if (!plan.add && !plan.cull.length) return t;
    discardPieces(game, plan.cull);
    plan.cull.forEach((id) => world.remove(id));
    if (plan.add) world.pour(addTiles(game, plan.add));
    t += world.settle(12);
  }
  throw new Error('the fill level never settled');
}

/** Apply an engine result to the world, the way the UI does. */
function apply(world, res) {
  for (const id of res.removed) world.remove(id);
  if (res.booster) world.add(res.booster.id, res.booster.x, res.booster.y);
  world.pour(res.spawned, { delay: P.clearDelayS });
}

function deepestOverlap(world) {
  const list = [...world.bodies.values()];
  let worst = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      worst = Math.max(worst, list[i].r + list[j].r - Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y));
    }
  }
  return worst;
}

function assertPile(world, game, label = '') {
  assert.equal(world.isAwake(), false, `${label} at rest`);
  assert.equal(world.bodies.size, game.pieces.size, `${label} one marble per piece`);
  for (const id of game.pieces.keys()) assert.ok(world.bodies.has(id), `${label} piece ${id} has a marble`);
  for (const b of world.bodies.values()) {
    assert.ok(b.x >= b.r - 1e-6 && b.x <= world.width - b.r + 1e-6, `${label} inside the side walls`);
    assert.ok(b.y <= world.height - b.r + 1e-6, `${label} above the floor`);
    // The pile is filled close to the top, so its highest marble may be clipped a little by the
    // top edge. Its centre must stay on the board, or it could not be linked or tapped.
    assert.ok(b.y - b.r >= -MAX_POKE, `${label} marble ${b.id} pokes out of the top (y=${b.y.toFixed(2)})`);
    worstPoke = Math.max(worstPoke, b.r - b.y);
    assert.ok(Math.abs(b.angle) <= P.restTilt + 1e-9, `${label} icon is close to upright`);
  }
  assert.ok(deepestOverlap(world) < 0.08, `${label} marbles overlap by ${deepestOverlap(world).toFixed(3)}`);
  assert.equal(world.positions().size, game.pieces.size, `${label} every marble is on the board`);
}

test('opening pour: all marbles come to rest inside the board, without overlapping (30 seeds)', () => {
  let slowest = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const { game, world } = deal(seed);
    const t = settleAndFill(world, game);
    slowest = Math.max(slowest, t);
    assertPile(world, game, `seed ${seed}:`);
  }
  assert.ok(slowest < 7, `slowest pour, top-ups included, took ${slowest.toFixed(2)}s`);
});

test('the board is full: the pile reaches close to the top edge on every seed (40 seeds)', () => {
  const gaps = [];
  const counts = [];
  for (let seed = 1; seed <= 40; seed++) {
    const { game, world } = deal(seed);
    settleAndFill(world, game);
    gaps.push(world.surface().mean);
    counts.push(game.pieces.size);
    assert.equal(world.bodies.size, game.pieces.size);
  }
  gaps.sort((a, b) => a - b);
  counts.sort((a, b) => a - b);
  console.log(`free height above the pile: median ${gaps[20].toFixed(2)}, most ${gaps[39].toFixed(2)}; marbles ${counts[0]}-${counts[39]}`);
  // Less than one marble of free space on average, on the emptiest board of the 40.
  assert.ok(gaps[39] < P.fillHeadroom + P.fillMinBatch / 7.6 + 0.05, `the emptiest board leaves ${gaps[39].toFixed(2)} diameters free`);
  assert.ok(gaps[39] < 1);
});

test('fillPlan: asks for marbles when the board is low, and culls only a marble stuck above the edge', () => {
  const world = createWorld({ width: 7.6, height: 8.8, physics: P, random: createRng(1) });
  world.add(1, 0.5, 8.3);
  assert.ok(world.fillPlan().add > 40, 'a nearly empty board has room for a lot');
  assert.deepEqual(world.fillPlan().cull, []);
  world.add(2, 3, 0.2); // clipped by 0.3: allowed
  assert.deepEqual(world.fillPlan().cull, []);
  world.add(3, 5, -0.1); // centre above the edge: unreachable
  assert.deepEqual(world.fillPlan(), { cull: [3], add: 0 });
});

test('the pile is NOT a grid: marbles do not line up in rows and columns', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { world } = deal(seed);
    world.settle(12);
    const list = [...world.bodies.values()];
    // On a grid every marble would share its exact x with a whole column and its y with a whole row.
    const distinct = (values) => new Set(values.map((v) => v.toFixed(2))).size;
    assert.ok(distinct(list.map((b) => b.x)) > list.length * 0.6, `seed ${seed}: x positions fall into columns`);
    assert.ok(distinct(list.map((b) => b.y)) > list.length * 0.6, `seed ${seed}: y positions fall into rows`);
    // Marbles rest in the hollows between the marbles below, so many touching pairs sit at an angle.
    let angled = 0;
    let touching = 0;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const dx = Math.abs(list[i].x - list[j].x);
        const dy = Math.abs(list[i].y - list[j].y);
        if (Math.hypot(dx, dy) > list[i].r + list[j].r + 0.03) continue;
        touching++;
        if (dx > 0.2 && dy > 0.2) angled++;
      }
    }
    assert.ok(angled / touching > 0.25, `seed ${seed}: only ${angled} of ${touching} touching pairs sit at an angle`);
    assert.ok(new Set(list.map((b) => b.r.toFixed(3))).size > 10, 'marble sizes vary');
    assert.ok(list.some((b) => Math.abs(b.angle) > 0.05), 'icons rest at slightly different tilts');
  }
});

test('marbles tumble: they bounce, spin, and travel sideways on the way down', () => {
  const { world } = deal(7);
  const start = new Map([...world.bodies.values()].map((b) => [b.id, b.x]));
  let maxSpin = 0;
  let bounced = false;
  let t = 0;
  while (world.isAwake() && t < 12) {
    world.step(1 / 60);
    t += 1 / 60;
    for (const b of world.bodies.values()) {
      maxSpin = Math.max(maxSpin, Math.abs(b.spin));
      if (b.delay <= 0 && b.y > 1 && b.py - b.y > 0.01) bounced = true;
    }
  }
  const travel = [...world.bodies.values()].map((b) => Math.abs(b.x - start.get(b.id)));
  assert.ok(Math.max(...travel) > 1, `the farthest sideways travel was ${Math.max(...travel).toFixed(2)} diameters`);
  assert.ok(maxSpin > 4, `peak spin was only ${maxSpin.toFixed(1)} rad/s`);
  assert.ok(bounced, 'at least one marble moved upward after landing');
});

test('same seed, same pile', () => {
  const run = () => {
    const { world } = deal(9);
    world.settle(12);
    return [...world.bodies.values()].map((b) => [b.x, b.y, b.r]);
  };
  assert.deepEqual(run(), run());
});

test('a fresh pile always offers a chain, straight away or after the free reshuffle', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { game, world } = deal(seed);
    world.settle(12);
    const pos = world.positions();
    ensurePlayable(game, pos);
    assert.equal(hasValidChain(game, pos), true, `seed ${seed}`);
    assert.equal(validateChain(game, findChain(game, pos, 3), pos).valid, true);
  }
});

test('play: 40 moves with boosters on a real pile; the pile settles and stays playable (5 seeds)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { game, world } = deal(seed);
    game.moves = 1000;
    settleAndFill(world, game);
    let boostersUsed = 0;
    for (let i = 0; i < 40; i++) {
      let pos = world.positions();
      ensurePlayable(game, pos);
      let chain = null;
      for (const n of [15, 10, 8, 5, 4, 3]) if ((chain = findChain(game, pos, n, 20000))) break;
      const res = submitChain(game, chain, pos, 0);
      assert.equal(res.valid, true, `seed ${seed} move ${i}`);
      apply(world, res);
      settleAndFill(world, game);
      assertPile(world, game, `seed ${seed} move ${i}:`);

      const booster = [...game.pieces.values()].find((p) => p.kind !== 'tile');
      if (booster) {
        pos = world.positions();
        const used = activateBooster(game, booster.id, pos, 0);
        assert.equal(used.valid, true);
        apply(world, used);
        settleAndFill(world, game);
        assertPile(world, game, `seed ${seed} booster ${i}:`);
        boostersUsed++;
      }
    }
    assert.ok(Math.abs(game.pieces.size - CONFIG.pieceCount) <= 8, `the marble count stays near the opening pour (${game.pieces.size})`);
    assert.ok(world.surface().mean < 1, 'and the board is still full after 40 moves');
  }
});

test('play without waiting: chains made while marbles are still falling', () => {
  for (const seed of [11, 12, 13]) {
    const { game, world } = deal(seed);
    game.moves = 1000;
    world.settle(12);
    for (let i = 0; i < 30; i++) {
      const pos = world.positions();
      const chain = findChain(game, pos, 3);
      if (chain) apply(world, submitChain(game, chain, pos, 0));
      for (let f = 0; f < 6; f++) world.step(1 / 60); // only 0.1s between moves
    }
    settleAndFill(world, game);
    assertPile(world, game, `seed ${seed}:`);
  }
});

test('a new booster sits where the chain ended', () => {
  const game = createGame({ seed: 1, layout: TEST_BOARDS.snake });
  const world = createWorld({ width: game.width, height: game.height, physics: { ...P, sizeVariation: 0 }, random: createRng(3) });
  for (const [id, p] of game.layoutPositions) world.add(id, p.x, p.y, { upright: true });
  assert.equal(world.isAwake(), false, 'a placed board starts at rest');
  const pos = world.positions();
  const chain = findChain(game, pos, 8);
  const end = pos.get(chain[chain.length - 1]);
  const res = submitChain(game, chain, pos, 0);
  apply(world, res);
  const star = world.bodies.get(res.booster.id);
  assert.deepEqual([star.x, star.y], [end.x, end.y]);
  world.settle(12);
  assertPile(world, game);
});

test('marbles above the top edge are not on the board yet: they cannot be linked', () => {
  const { game, world } = deal(4);
  assert.equal(world.positions().size, 0, 'nothing has entered at the start of the pour');
  for (let f = 0; f < 12; f++) world.step(1 / 60);
  const some = world.positions().size;
  assert.ok(some > 0 && some < game.pieces.size, 'part of the pour is on the board after 0.2s');
});

test('bodyAt finds the marble under a point, and nothing in a gap', () => {
  const world = createWorld({ width: 8, height: 8, physics: P, random: createRng(1) });
  world.add(1, 2, 7.5);
  world.add(2, 3, 7.5);
  assert.equal(world.bodyAt(2.1, 7.4).id, 1);
  assert.equal(world.bodyAt(2.9, 7.6).id, 2);
  assert.equal(world.bodyAt(2.5, 7.05), null, 'the hollow above two touching marbles');
  assert.equal(world.bodyAt(2.45, 7.5, 0.85), null, 'a reduced hit circle leaves the edges alone');
  assert.equal(world.bodyAt(6, 2), null);
});

test('a long pause between frames does not explode the simulation', () => {
  const { game, world } = deal(2);
  world.step(0.3);
  world.step(30); // tab hidden for 30 seconds
  settleAndFill(world, game);
  assertPile(world, game);
});

test('report: deepest poke above the top edge across every pile checked in this file', () => {
  assert.ok(worstPoke <= MAX_POKE);
  console.log(`deepest poke: ${worstPoke.toFixed(2)} diameters`);
});
