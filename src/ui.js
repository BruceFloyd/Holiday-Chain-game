// Holiday Chain — rendering and input. All rules live in engine.js; all motion in physics.js.
import { CONFIG } from './config.js';
import {
  createGame, submitChain, activateBooster, evaluateChain, ensurePlayable, areLinked, findChain,
  addTiles, discardPieces,
  isStarActive, starRemainingMs,
} from './engine.js';
import { loadBest, recordScore } from './storage.js';
import { createWorld } from './physics.js';
import { TEST_BOARDS } from './testBoards.js';
import * as sound from './sound.js';
import * as board from './leaderboard.js';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const screens = { start: $('screen-start'), game: $('screen-game'), results: $('screen-results'), scores: $('screen-scores') };
const boardEl = $('board');
const piecesEl = $('pieces');
const lineEl = $('chain-line');
const polyline = lineEl.querySelector('polyline');
const previewEl = $('preview');
const toastsEl = $('toasts');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const params = new URLSearchParams(location.search);
const BOOSTER_NAMES = { star: 'Star', holly: 'Holly', bell: 'Bell' };

let state = null;
let world = null; // marble physics for the current round
// A chain in progress: { pointerId, ids, snap }. `snap` maps each id to where the marble was
// when it was linked, so marbles that roll on afterwards do not break a chain already drawn.
// A booster tap in progress: { pointerId, booster: id }.
let drag = null;
let resultsTimer = 0;
let frame = 0; // requestAnimationFrame handle, 0 when the loop is idle
let lastFrame = 0;
let restPending = false; // the pile moved and its "came to rest" work has not run yet
const els = new Map(); // piece id -> element

// --- Clock: monotonic, and paused while the tab is hidden so the Star does not run out unseen.
// It also stops while the round is set aside for the menu. Each reason holds the clock on its own.
let pausedTotal = 0;
let heldAt = null;
const holds = new Set();
const now = () => (heldAt ?? performance.now()) - pausedTotal;
function holdClock(why) {
  if (!holds.size) heldAt = performance.now();
  holds.add(why);
}
function releaseClock(why) {
  if (!holds.delete(why) || holds.size) return;
  pausedTotal += performance.now() - heldAt;
  heldAt = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    holdClock('hidden');
    cancelDrag();
  } else {
    releaseClock('hidden');
  }
});

function storage() {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}

function show(name) {
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
}

// --- Round setup ---------------------------------------------------------------------------

function newGame() {
  clearTimeout(resultsTimer);
  // Test hooks: ?seed=7 fixes the tile sequence, ?board=snake loads a test board, ?moves=2 shortens a round.
  const seedParam = Number(params.get('seed'));
  const seed = params.has('seed') && Number.isFinite(seedParam) ? seedParam : (Math.random() * 2 ** 32) >>> 0;
  const movesParam = parseInt(params.get('moves'), 10);
  state = createGame({
    seed,
    // Own keys only: ?board=constructor must not reach an inherited property and break the round.
    layout: Object.hasOwn(TEST_BOARDS, params.get('board') ?? '') ? TEST_BOARDS[params.get('board')] : undefined,
    moves: movesParam > 0 ? movesParam : undefined,
  });

  drag = null;
  for (const el of els.values()) el.remove();
  els.clear();
  toastsEl.textContent = '';
  document.documentElement.style.setProperty('--cols', state.width);
  document.documentElement.style.setProperty('--rows', state.height);
  lineEl.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  updateSelection();
  updateHud();
  show('game');

  if (state.layoutPositions) {
    // A fixed test board: equal marbles, placed exactly, at rest.
    world = createWorld({ width: state.width, height: state.height, physics: { ...state.config.physics, sizeVariation: 0 } });
    for (const [id, p] of state.layoutPositions) world.add(id, p.x, p.y, { upright: true });
  } else {
    // A normal round: pour every marble in from above. Input waits until the pile is at rest.
    world = createWorld({ width: state.width, height: state.height, physics: state.config.physics });
    world.pour([...state.pieces.keys()]);
  }
  document.body.classList.toggle('dealing', !reduceMotion.matches && world.isMoving());
  run();
}

// --- Rendering -----------------------------------------------------------------------------

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function makePiece(piece, body) {
  const el = document.createElement('div');
  const face = document.createElement('div');
  face.className = 'face';
  if (piece.kind === 'tile') {
    el.className = 'piece tile';
    face.append(icon(piece.type));
  } else {
    el.className = `piece booster b-${piece.kind}`;
    face.append(icon(piece.kind));
    if (piece.kind === 'bell') {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.append(icon(piece.type));
      face.append(badge);
    }
  }
  el.dataset.kind = piece.kind;
  if (piece.type) el.dataset.type = piece.type;
  // Marbles differ slightly in size, so each element is sized from its own radius.
  el.style.width = `${((2 * body.r) / state.width) * 100}%`;
  el.style.height = `${((2 * body.r) / state.height) * 100}%`;
  const spin = document.createElement('div');
  spin.className = 'spin';
  spin.append(face);
  el.append(spin);
  el._spin = spin;
  el._face = face;
  return el;
}

/** Make the DOM hold exactly one element per marble in the world, then keep the loop running. */
function run() {
  restPending = true;
  if (reduceMotion.matches) world.settle(); // no animation: jump straight to the resting pile
  for (const body of world.bodies.values()) {
    if (els.has(body.id)) continue;
    const el = makePiece(state.pieces.get(body.id), body);
    els.set(body.id, el);
    piecesEl.append(el);
  }
  draw();
  if (!world.isMoving()) cameToRest();
  if (world.isAwake() && !frame) {
    lastFrame = performance.now();
    frame = requestAnimationFrame(tick);
  }
}

function removePiece(id) {
  world.remove(id);
  const el = els.get(id);
  if (!el) return;
  els.delete(id);
  el.classList.add('out');
  setTimeout(() => el.remove(), reduceMotion.matches ? 0 : 260);
}

/** Write marble positions and angles to the DOM. Only marbles that moved are touched. */
function draw() {
  for (const body of world.bodies.values()) {
    if (!body.dirty) continue;
    body.dirty = false;
    const el = els.get(body.id);
    if (!el) continue;
    const d = 2 * body.r;
    el.style.transform = `translate(${((body.x - body.r) / d) * 100}%, ${((body.y - body.r) / d) * 100}%)`;
    el._spin.style.transform = body.angle ? `rotate(${body.angle}rad)` : '';
  }
  if (drag?.ids) drawLine();
}

function tick(t) {
  const awake = world.step((t - lastFrame) / 1000);
  lastFrame = t;
  draw();
  if (world.isCalm()) document.body.classList.remove('dealing');
  if (!world.isMoving()) cameToRest();
  // Ask again: coming to rest can top the board up, which wakes the pile.
  frame = awake || world.isAwake() ? requestAnimationFrame(tick) : 0;
}

/** Runs once each time the pile stops moving: unlock the opening, and reshuffle a dead board. */
function cameToRest() {
  if (!restPending) return;
  restPending = false;
  document.body.classList.remove('dealing');
  if (state.over) return;

  // Keep the board full to just under the top edge. Fixed test boards are left as designed.
  if (!state.layoutPositions) {
    const plan = world.fillPlan();
    if (plan.cull.length) {
      discardPieces(state, plan.cull);
      for (const id of plan.cull) removePiece(id);
      if (drag?.ids?.some((id) => plan.cull.includes(id))) cancelDrag();
    }
    if (plan.add) world.pour(addTiles(state, plan.add));
    if (plan.add || plan.cull.length) {
      run(); // this function runs again when the pile has settled once more
      return;
    }
  }

  if (!ensurePlayable(state, world.positions())) return;
  // The reshuffle swaps tile types in place; the marbles themselves do not move.
  for (const piece of state.pieces.values()) {
    const el = els.get(piece.id);
    if (!el || piece.kind !== 'tile' || el.dataset.type === piece.type) continue;
    el.dataset.type = piece.type;
    el._face.replaceChildren(icon(piece.type));
    el.classList.remove('flip');
    void el.offsetWidth;
    el.classList.add('flip');
  }
  cancelDrag();
  toast('No chains left. Board reshuffled.', 'info');
  sound.reshuffle();
  announce('No chains left. Board reshuffled.');
}

function updateHud() {
  $('hud-score').textContent = state.score;
  $('hud-moves').textContent = state.moves;
  updateStar();
}

function updateStar() {
  if (!state) return;
  const t = now();
  const active = isStarActive(state, t);
  $('hud-star').hidden = !active;
  document.body.classList.toggle('star-on', active);
  if (active) {
    const left = starRemainingMs(state, t);
    $('hud-star-time').textContent = `${(left / 1000).toFixed(1)}s`;
    $('hud-star-bar').style.transform = `scaleX(${left / state.config.starDurationMs})`;
  }
  if (drag?.ids) updatePreview();
}
setInterval(updateStar, 100);

function toast(text, kind, iconName) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  if (iconName) el.append(icon(iconName));
  el.append(text);
  toastsEl.append(el);
  setTimeout(() => el.remove(), 1500);
  while (toastsEl.children.length > 4) toastsEl.firstChild.remove();
}

function announce(text) {
  $('announcer').textContent = text;
}

function pulse(el) {
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

// --- Chain selection -----------------------------------------------------------------------

function updateSelection() {
  const selected = new Set(drag?.ids || []);
  for (const [id, el] of els) el.classList.toggle('sel', selected.has(id));
  drawLine();
  updatePreview();
}

/** The chain line follows the marbles where they are now, even if they are still rolling. */
function drawLine() {
  const points = (drag?.ids || []).map((id) => world.bodies.get(id)).filter(Boolean)
    .map((b) => `${b.x.toFixed(3)},${b.y.toFixed(3)}`);
  polyline.setAttribute('points', points.join(' '));
}

function updatePreview() {
  if (!drag?.ids) {
    previewEl.textContent = ' ';
    previewEl.className = 'preview';
    return;
  }
  const outcome = evaluateChain(state, drag.ids, drag.snap, now());
  if (!outcome.valid) {
    previewEl.textContent = `${drag.ids.length} of ${state.config.minChain} tiles`;
    previewEl.className = 'preview short';
    return;
  }
  const parts = [`${outcome.n} tiles`, `+${outcome.points} points`];
  if (outcome.starActive) parts.push('free move');
  if (outcome.booster) parts.push(BOOSTER_NAMES[outcome.booster]);
  if (outcome.bonusMoves) parts.push(`+${outcome.bonusMoves} move`);
  previewEl.textContent = parts.join(' · ');
  previewEl.className = 'preview';
}

// --- Input (Pointer Events: touch, mouse, and pen share one code path) ----------------------

/** The marble under the pointer, or null. `scale` shrinks the hit circle while dragging, so a
 *  finger sliding past the edge of a marble does not pick it up by accident. */
function marbleAt(ev, scale) {
  const rect = boardEl.getBoundingClientRect();
  const x = ((ev.clientX - rect.left) / rect.width) * state.width;
  const y = ((ev.clientY - rect.top) / rect.height) * state.height;
  return world.bodyAt(x, y, scale);
}

function extendChain(body) {
  if (!body) return false;
  const { ids, snap } = drag;
  const lastId = ids[ids.length - 1];
  if (body.id === lastId) return false;
  if (ids.length >= 2 && body.id === ids[ids.length - 2]) {
    snap.delete(ids.pop()); // retrace one step to undo the last tile
    return true;
  }
  const piece = state.pieces.get(body.id);
  const first = state.pieces.get(ids[0]);
  const last = world.bodies.get(lastId);
  if (!piece || !last || piece.kind !== 'tile' || piece.type !== first.type || ids.includes(body.id)) return false;
  if (!areLinked(last, body, state.config)) return false;
  // Record the new marble relative to the previous one as they are right now.
  const anchor = snap.get(lastId);
  snap.set(body.id, { x: anchor.x + (body.x - last.x), y: anchor.y + (body.y - last.y) });
  ids.push(body.id);
  return true;
}

boardEl.addEventListener('pointerdown', (ev) => {
  if (!state || state.over || drag || document.body.classList.contains('dealing')) return;
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  const body = marbleAt(ev, 1);
  const piece = body && state.pieces.get(body.id);
  if (!piece) return;
  ev.preventDefault();
  try {
    boardEl.setPointerCapture(ev.pointerId);
  } catch {
    // Capture is a convenience; the drag still works inside the board without it.
  }
  if (piece.kind === 'tile') {
    drag = { pointerId: ev.pointerId, ids: [body.id], snap: new Map([[body.id, { x: body.x, y: body.y }]]) };
    updateSelection();
    sound.link(1);
  } else {
    drag = { pointerId: ev.pointerId, booster: body.id };
    els.get(body.id)?.classList.add('pressed');
    sound.unlock();
  }
});

boardEl.addEventListener('pointermove', (ev) => {
  if (!drag?.ids || ev.pointerId !== drag.pointerId) return;
  // Coalesced events keep fast swipes from skipping marbles.
  const events = ev.getCoalescedEvents?.() ?? [];
  let changed = false;
  for (const e of events.length ? events : [ev]) {
    changed = extendChain(marbleAt(e, state.config.dragHitScale)) || changed;
  }
  if (changed) {
    updateSelection();
    sound.link(drag.ids.length);
  }
});

boardEl.addEventListener('pointerup', (ev) => {
  if (!drag || ev.pointerId !== drag.pointerId) return;
  const current = drag;
  drag = null;
  if (current.booster) {
    els.get(current.booster)?.classList.remove('pressed');
    if (marbleAt(ev, 1.15)?.id === current.booster) useBooster(current.booster);
  } else {
    playChain(current.ids, current.snap);
  }
});

boardEl.addEventListener('pointercancel', cancelDrag);
// Fallbacks for browsers that ignore touch-action: the board must never scroll the page.
boardEl.addEventListener('touchmove', (ev) => ev.preventDefault(), { passive: false });
boardEl.addEventListener('contextmenu', (ev) => ev.preventDefault());
boardEl.addEventListener('dragstart', (ev) => ev.preventDefault());

function cancelDrag() {
  if (!drag) return;
  drag = null;
  for (const el of els.values()) el.classList.remove('pressed');
  updateSelection();
}

// --- Actions -------------------------------------------------------------------------------

/** Take cleared pieces off the board, add a new booster where the chain ended, and pour the refill. */
function applyChanges(res) {
  for (const id of res.removed) removePiece(id);
  if (res.booster) world.add(res.booster.id, res.booster.x, res.booster.y, { upright: true });
  world.pour(res.spawned, { delay: state.config.physics.clearDelayS });
  run();
}

function playChain(ids, snap) {
  const res = submitChain(state, ids, snap, now());
  updateSelection();
  if (!res.valid) return; // an invalid chain costs nothing

  applyChanges(res);
  updateHud();
  toast(`+${res.points}`, 'points');
  sound.chain(res.n);
  const spoken = [`${res.n} tiles, ${res.points} points.`];
  if (res.bonusMoves) {
    toast(`+${res.bonusMoves} Move`, 'move');
    pulse($('hud-moves-box'));
    spoken.push(`Plus ${res.bonusMoves} move.`);
  }
  if (res.booster) {
    toast(`${BOOSTER_NAMES[res.booster.kind]} earned!`, 'booster', res.booster.kind);
    els.get(res.booster.id)?.classList.add('born');
    sound.earned();
    spoken.push(`${BOOSTER_NAMES[res.booster.kind]} earned. Tap it to use it.`);
  }
  afterAction(spoken);
}

function useBooster(id) {
  const res = activateBooster(state, id, world.positions(), now());
  if (!res.valid) return;
  applyChanges(res);
  updateHud();
  sound.booster(res.kind);
  const spoken = [];
  if (res.kind === 'star') {
    toast('Double points! Chains are free.', 'booster', 'star');
    spoken.push(`Star active for ${state.config.starDurationMs / 1000} seconds. Double points and free chains.`);
  } else {
    toast(`+${res.points}`, 'points');
    spoken.push(`${BOOSTER_NAMES[res.kind]} cleared ${res.cleared} tiles for ${res.points} points.`);
  }
  afterAction(spoken);
}

function afterAction(spoken) {
  spoken.push(`${state.moves} moves left.`);
  announce(spoken.join(' '));
  if (state.over) resultsTimer = setTimeout(showResults, state.config.resultsDelayMs);
}

function showResults() {
  const { best, isNew } = recordScore(storage(), state.score);
  $('res-score').textContent = state.score;
  $('res-best').textContent = best;
  $('res-new').hidden = !isNew;
  document.body.classList.remove('star-on');
  show('results');
  sound.results(isNew);
  $('btn-again').focus();
  offerPlace(state);
}

// --- High scores (shared, kept on the server) -------------------------------------------------
const initialsForm = $('initials-form');
const initialsInput = $('initials-input');
const initialsNote = $('initials-note');

/** Fill a list element with the scores. `rank` (1-based) marks the player's own row. */
function renderScores(listEl, scores, rank = null) {
  listEl.textContent = '';
  if (!scores.length) {
    const li = document.createElement('li');
    li.className = 'none';
    li.textContent = 'No scores yet. Be the first!';
    listEl.append(li);
    return;
  }
  scores.forEach((entry, i) => {
    const li = document.createElement('li');
    if (i + 1 === rank) li.className = 'you';
    for (const [cls, text] of [['place', `${i + 1}.`], ['who', entry.name], ['pts', entry.score]]) {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = text;
      li.append(span);
    }
    listEl.append(li);
  });
}

/** On the results card: show the list, and ask for initials when this round earned a place. */
async function offerPlace(round) {
  initialsForm.hidden = true;
  $('res-board').hidden = true;
  initialsNote.textContent = '';
  const scores = await board.fetchScores();
  // The player may have started another round, or left, while the list was on its way.
  if (!scores || round !== state || screens.results.hidden) return;
  renderScores($('res-list'), scores);
  $('res-board').hidden = false;
  if (round.scoreSaved || !board.qualifies(scores, round.score)) return;
  initialsInput.value = board.loadInitials(storage());
  $('btn-save').disabled = false;
  initialsForm.hidden = false;
}

initialsInput.addEventListener('input', () => {
  initialsInput.value = board.cleanInitials(initialsInput.value);
});

initialsForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const round = state;
  const name = board.cleanInitials(initialsInput.value);
  if (!name) {
    initialsNote.textContent = 'Type 1 to 3 letters.';
    initialsInput.focus();
    return;
  }
  if (round.scoreSaved) return;
  $('btn-save').disabled = true;
  initialsNote.textContent = 'Saving…';
  try {
    const saved = await board.submitScore(name, round.score);
    round.scoreSaved = true;
    board.saveInitials(storage(), name);
    if (round !== state) return;
    initialsForm.hidden = true;
    renderScores($('res-list'), saved.scores, saved.rank);
    announce(saved.rank ? `Saved. You are number ${saved.rank} on the high score list.` : 'Score saved.');
    $('btn-again').focus();
  } catch (err) {
    $('btn-save').disabled = false;
    initialsNote.textContent = err.message;
  }
});

async function showScores() {
  $('scores-list').textContent = '';
  $('scores-note').textContent = 'Loading…';
  show('scores');
  $('btn-back').focus();
  const scores = await board.fetchScores();
  if (screens.scores.hidden) return;
  $('scores-note').textContent = scores ? '' : 'The high score list is not available right now.';
  if (scores) renderScores($('scores-list'), scores);
}
$('btn-scores').addEventListener('click', showScores);
$('btn-back').addEventListener('click', () => showMenu());

function startRound() {
  sound.start();
  newGame();
}

// --- Menu: Escape sets the round aside and shows the start card, which says how to play -------
let setAside = false; // a round is waiting behind the start card
const playBtn = $('btn-play');

function showMenu() {
  playBtn.textContent = setAside ? 'Resume' : 'Play';
  $('btn-new').hidden = !setAside;
  show('start');
  playBtn.focus();
}

function openMenu() {
  if (!screens.game.hidden) {
    if (state.over) return; // the round has ended and its results are on their way
    cancelDrag();
    holdClock('menu');
    setAside = true;
  } else if (!screens.results.hidden) {
    sound.start(); // cuts the results tune short
  } else if (!screens.scores.hidden) {
    // back to the menu
  } else {
    if (setAside) resumeRound(); // Escape on the menu goes back to the round
    return;
  }
  showMenu();
}

function resumeRound() {
  setAside = false;
  releaseClock('menu');
  sound.unlock();
  show('game');
}

function freshRound() {
  setAside = false;
  releaseClock('menu');
  startRound();
}

playBtn.addEventListener('click', () => (setAside ? resumeRound() : freshRound()));
$('btn-new').addEventListener('click', freshRound);
$('btn-again').addEventListener('click', freshRound);
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || ev.repeat || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  ev.preventDefault();
  openMenu();
});

// --- Sound on/off (the choice is remembered) -------------------------------------------------
const soundBtn = $('btn-sound');
soundBtn.setAttribute('aria-pressed', String(sound.loadSound(storage())));
soundBtn.addEventListener('click', () => {
  const on = sound.setSound(storage(), soundBtn.getAttribute('aria-pressed') !== 'true');
  soundBtn.setAttribute('aria-pressed', String(on));
  if (on) sound.link(3);
});

// Exposed for the browser test only.
window.__holidayChain = {
  get state() { return state; },
  get world() { return world; },
  CONFIG,
  loadBest: () => loadBest(storage()),
  /** Board positions of some valid chain of `n` tiles, in drag order, or null. */
  findChain(n) {
    const ids = findChain(state, world.positions(), n);
    return ids && ids.map((id) => ({ id, x: world.bodies.get(id).x, y: world.bodies.get(id).y }));
  },
};
