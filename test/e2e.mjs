/**
 * Browser test for the Holiday Chain game. Serves this repository's root (the game is plain static files, with no build step)
 * and plays it in Chromium: with a mouse at desktop size, and with real touch events in an
 * iPhone-sized viewport. Chromium is NOT iPhone Safari; this checks layout and Pointer Events
 * logic, not WebKit behaviour.
 *
 * The board is a loose pile, so the test never assumes where a marble is. It asks the page for
 * a valid chain (window.__holidayChain.findChain) and drags through the marbles' real positions.
 *
 * Run: npm run test:e2e
 * Optional: SHOTS=<dir> saves screenshots. CHROMIUM_PATH=<binary> uses another browser build.
 */
import { chromium, devices } from 'playwright';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const DIST = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const SHOTS = process.env.SHOTS;
const NBSP = ' ';

function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(req.url.split('?')[0]);
      if (path.endsWith('/')) path += 'index.html';
      const filePath = normalize(join(DIST, path));
      if (!filePath.startsWith(DIST)) { res.statusCode = 403; return res.end(); }
      const body = await readFile(filePath);
      res.setHeader('content-type', MIME[filePath.slice(filePath.lastIndexOf('.'))] ?? 'application/octet-stream');
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

const hud = (page) => page.evaluate(() => ({
  score: Number(document.getElementById('hud-score').textContent),
  moves: Number(document.getElementById('hud-moves').textContent),
  starShown: !document.getElementById('hud-star').hidden,
  preview: document.getElementById('preview').textContent,
}));

/** Press Play (or Play Again) and wait until the pile is at rest, top-ups included. */
async function play(page, selector) {
  await page.click(selector);
  await rest(page);
}
// At rest AND nothing left to top up or take away (the app does that just after the pile stops).
const rest = (page) => page.waitForFunction(() => {
  const { world, state } = window.__holidayChain;
  if (world.isAwake()) return false;
  if (state.layoutPositions || state.over) return true;
  const plan = world.fillPlan();
  return !plan.add && !plan.cull.length;
});

/** Screen points for board positions [{x, y}] given in marble diameters. */
const toScreen = (page, points) => page.evaluate((pts) => {
  const { state } = window.__holidayChain;
  const r = document.getElementById('board').getBoundingClientRect();
  return pts.map((p) => ({ x: r.left + (p.x / state.width) * r.width, y: r.top + (p.y / state.height) * r.height }));
}, points);

/** Screen points of a valid chain of `n` tiles, found by the game's own link rule. */
async function chain(page, n) {
  await rest(page);
  const pts = await page.evaluate((len) => window.__holidayChain.findChain(len), n);
  assert.ok(pts, `the board has a chain of ${n}`);
  return toScreen(page, pts);
}

/** Screen points of cells on a fixed test board that has not been played yet. */
const cells = (page, list) => page.evaluate((cellList) => {
  const { state, CONFIG } = window.__holidayChain;
  return cellList.map(([r, c]) => ({ x: c + 0.5, y: r + 0.5 + CONFIG.layoutHeadroom, width: state.width }));
}, list).then((pts) => toScreen(page, pts));

/** Screen point of the first piece of a kind, plus how many tiles a Holly there would clear. */
async function find(page, kind) {
  await rest(page);
  const info = await page.evaluate((k) => {
    const { state, world, CONFIG } = window.__holidayChain;
    const piece = [...state.pieces.values()].find((p) => p.kind === k);
    if (!piece) return null;
    const pos = world.positions();
    const at = pos.get(piece.id);
    const tiles = [...state.pieces.values()].filter((p) => p.kind === 'tile');
    return {
      at,
      type: piece.type ?? null,
      inBlast: tiles.filter((t) => Math.hypot(pos.get(t.id).x - at.x, pos.get(t.id).y - at.y) <= CONFIG.hollyRadius).length,
      ofType: tiles.filter((t) => t.type === piece.type).length,
    };
  }, kind);
  if (!info) return null;
  return { ...info, point: (await toScreen(page, [info.at]))[0] };
}

async function mouseDrag(page, pts, { release = true } = {}) {
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 6 });
  if (release) await page.mouse.up();
}

async function touchDrag(cdp, pts) {
  const send = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
  await send('touchStart', pts[0]);
  for (let i = 1; i < pts.length; i++) {
    for (let s = 1; s <= 5; s++) {
      await send('touchMove', { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * s) / 5, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * s) / 5 });
    }
  }
  await send('touchEnd');
}

/** Every marble drawn on screen is inside the board, matches the physics, and overlaps nothing. */
async function assertPile(page) {
  await rest(page);
  const report = await page.evaluate(() => {
    const { state, world } = window.__holidayChain;
    const board = document.getElementById('board').getBoundingClientRect();
    const unit = board.width / state.width;
    const marbles = [...document.querySelectorAll('.piece:not(.out)')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: (r.left + r.width / 2 - board.left) / unit, y: (r.top + r.height / 2 - board.top) / unit, r: r.width / 2 / unit };
    });
    let outside = 0;
    let overlap = 0;
    let offModel = 0;
    const bodies = [...world.bodies.values()];
    marbles.forEach((m, i) => {
      if (m.x - m.r < -0.02 || m.x + m.r > state.width + 0.02 || m.y + m.r > state.height + 0.02 || m.y - m.r < -0.45) outside++;
      if (!bodies.some((b) => Math.hypot(b.x - m.x, b.y - m.y) < 0.02)) offModel++;
      for (let j = i + 1; j < marbles.length; j++) {
        overlap = Math.max(overlap, m.r + marbles[j].r - Math.hypot(m.x - marbles[j].x, m.y - marbles[j].y));
      }
    });
    return { drawn: marbles.length, pieces: state.pieces.size, bodies: bodies.length, outside, overlap, offModel };
  });
  assert.equal(report.drawn, report.pieces, 'one marble drawn per piece');
  assert.equal(report.bodies, report.pieces);
  assert.equal(report.outside, 0, 'no marble outside the board');
  assert.equal(report.offModel, 0, 'every drawn marble is where the physics says');
  assert.ok(report.overlap < 0.08, `marbles overlap by ${report.overlap.toFixed(3)} diameters`);
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

async function main() {
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  // CHROMIUM_PATH lets a machine with a different Playwright browser build run this test.
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  let failures = 0;
  const errors = [];

  // ---------- Desktop, mouse ----------
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await desktop.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  check('start screen shows the instruction and Play', async () => {
    await page.goto(`${base}/?seed=1`);
    assert.equal(
      (await page.textContent('.instruction')).trim(),
      'Drag through 3 or more matching icons. Make longer chains to earn boosters.',
    );
    assert.equal(await page.isVisible('#screen-game'), false);
  });

  check('opening pour: marbles drop in, input is locked meanwhile, and they settle as a loose pile', async () => {
    await page.click('#btn-play');
    assert.equal(await page.evaluate(() => document.body.classList.contains('dealing')), true, 'the pour is running');
    const box = await page.locator('#board').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 20);
    await page.mouse.down();
    assert.equal(await page.locator('.piece.sel').count(), 0, 'input is locked during the pour');
    await page.mouse.up();
    await page.waitForFunction(() => !document.body.classList.contains('dealing'));
    assert.deepEqual(await hud(page), { score: 0, moves: 15, starShown: false, preview: NBSP });
    await assertPile(page);
    const shape = await page.evaluate(() => {
      const list = [...window.__holidayChain.world.bodies.values()];
      const distinct = (values) => new Set(values.map((v) => v.toFixed(2))).size;
      return { n: list.length, xs: distinct(list.map((b) => b.x)), ys: distinct(list.map((b) => b.y)), expected: window.__holidayChain.CONFIG.pieceCount };
    });
    assert.ok(shape.n >= shape.expected - 3 && shape.n <= shape.expected + 8, `the board holds ${shape.n} marbles`);
    assert.ok(shape.xs > shape.n * 0.6 && shape.ys > shape.n * 0.6, 'marbles do not sit in rows and columns');
    const free = await page.evaluate(() => window.__holidayChain.world.surface().mean);
    assert.ok(free < 1, `the pile reaches close to the top: ${free.toFixed(2)} diameters free on average`);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'desktop-pile.png') });
  });

  check('on a real pile: a 3-marble drag previews, draws a line, then scores 6 for 1 move and refills', async () => {
    const pts = await chain(page, 3);
    await mouseDrag(page, pts, { release: false });
    assert.equal((await hud(page)).preview, '3 tiles · +6 points');
    assert.equal(await page.locator('.piece.sel').count(), 3);
    assert.equal((await page.getAttribute('#chain-line polyline', 'points')).split(' ').length, 3);
    await page.mouse.up();
    const after = await hud(page);
    assert.equal(after.score, 6);
    assert.equal(after.moves, 14);
    assert.equal(await page.getAttribute('#chain-line polyline', 'points'), '');
    await assertPile(page);
  });

  check('a 2-tile drag and a diagonal drag spend nothing', async () => {
    await page.goto(`${base}/?board=snake&seed=1`);
    await play(page, '#btn-play');
    assert.equal(await page.locator('.piece').count(), 64);
    await mouseDrag(page, await cells(page, [[7, 0], [7, 1]]));
    await mouseDrag(page, await cells(page, [[7, 0], [6, 1], [5, 2]]));
    const h = await hud(page);
    assert.equal(h.score, 0);
    assert.equal(h.moves, 15);
  });

  check('retracing one step removes the last tile', async () => {
    await mouseDrag(page, await cells(page, [[7, 0], [7, 1], [7, 2], [7, 3], [7, 2]]), { release: false });
    assert.equal(await page.locator('.piece.sel').count(), 3);
    await page.mouse.up();
    const h = await hud(page);
    assert.equal(h.score, 6);
    assert.equal(h.moves, 14);
  });

  check('an 8-tile chain creates a Star where the chain ended; tapping it starts the countdown', async () => {
    const pts = await chain(page, 8);
    await mouseDrag(page, pts);
    let h = await hud(page);
    assert.equal(h.score, 42);
    assert.equal(h.moves, 13);
    assert.equal(await page.locator('.piece.booster.b-star').count(), 1);
    assert.equal(h.starShown, false, 'the Star does not start by itself');
    assert.match(await page.textContent('#toasts'), /Star earned!/);
    const born = await page.evaluate(() => {
      const { state, world } = window.__holidayChain;
      const star = [...state.pieces.values()].find((p) => p.kind === 'star');
      const b = world.bodies.get(star.id);
      const r = document.getElementById('board').getBoundingClientRect();
      return { x: r.left + (b.x / state.width) * r.width, y: r.top + (b.y / state.height) * r.height };
    });
    assert.ok(Math.hypot(born.x - pts[7].x, born.y - pts[7].y) < 30, 'the Star appears at the end of the chain');
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'desktop-star-earned.png') });

    const star = await find(page, 'star');
    await page.mouse.click(star.point.x, star.point.y);
    h = await hud(page);
    assert.equal(h.starShown, true);
    assert.equal(h.moves, 13, 'tapping a booster costs no move');
    assert.match(await page.textContent('#hud-star-time'), /^[78]\.\ds$/);
  });

  check('during the Star a 3-tile chain scores 12 and spends no move', async () => {
    // Do not wait for the pile to rest: the Star lasts 8 seconds and play continues while marbles fall.
    const pts = await page.evaluate(() => window.__holidayChain.findChain(3));
    await mouseDrag(page, await toScreen(page, pts));
    const h = await hud(page);
    assert.equal(h.starShown, true);
    assert.equal(h.score, 54);
    assert.equal(h.moves, 13);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'desktop-star-active.png') });
    await assertPile(page);
  });

  check('the round ends at 0 moves; results show score and best; Play Again resets but keeps the best', async () => {
    await page.goto(`${base}/?board=snake&seed=1&moves=1`);
    await page.evaluate(() => localStorage.clear());
    await play(page, '#btn-play');
    await mouseDrag(page, await chain(page, 4)); // 4 tiles = 10
    await page.waitForSelector('#screen-results:not([hidden])');
    assert.equal(await page.textContent('#res-score'), '10');
    assert.equal(await page.textContent('#res-best'), '10');
    assert.equal(await page.isVisible('#res-new'), true);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'desktop-results.png') });

    await play(page, '#btn-again');
    assert.deepEqual(await hud(page), { score: 0, moves: 1, starShown: false, preview: NBSP });
    await mouseDrag(page, await chain(page, 3)); // 3 tiles = 6, lower than the best
    await page.waitForSelector('#screen-results:not([hidden])');
    assert.equal(await page.textContent('#res-score'), '6');
    assert.equal(await page.textContent('#res-best'), '10');
    assert.equal(await page.isVisible('#res-new'), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('holidayChain.bestScore')), '10');

    await page.reload();
    await play(page, '#btn-play');
    assert.equal(await page.evaluate(() => window.__holidayChain.loadBest()), 10, 'the best survives a reload');
  });

  check('Holly and Bell: tap to use, no move cost, Bell clears only its tile type', async () => {
    await page.goto(`${base}/?board=boosters&seed=3`);
    await play(page, '#btn-play');
    assert.equal(await page.locator('.piece.b-bell .badge').count(), 1, 'the Bell shows its tile type');
    const holly = await find(page, 'holly');
    assert.equal(holly.inBlast, 6, 'eight neighbours, minus the Star and the Bell');
    await page.mouse.click(holly.point.x, holly.point.y);
    let h = await hud(page);
    assert.equal(h.score, 60);
    assert.equal(h.moves, 15);
    assert.equal(await page.locator('.piece.b-star').count(), 1, 'the Star beside the Holly survives');

    const bell = await find(page, 'bell');
    assert.equal(bell.type, 'stocking');
    const others = await page.evaluate(() => [...window.__holidayChain.state.pieces.values()]
      .filter((p) => !(p.kind === 'tile' && p.type === 'stocking') && p.kind !== 'bell').map((p) => p.id));
    await page.mouse.click(bell.point.x, bell.point.y);
    h = await hud(page);
    assert.equal(h.score, 60 + bell.ofType * 10);
    assert.equal(h.moves, 15);
    const left = await page.evaluate((ids) => ids.filter((id) => window.__holidayChain.state.pieces.has(id)).length, others);
    assert.equal(left, others.length, 'every other piece is still on the board');
    await assertPile(page);
  });

  check('a board with no chain is reshuffled for free', async () => {
    await page.goto(`${base}/?board=deadlock&seed=4`);
    await page.click('#btn-play');
    assert.match(await page.textContent('#toasts'), /reshuffled/);
    assert.deepEqual(await hud(page), { score: 0, moves: 15, starShown: false, preview: NBSP });
    assert.ok(await page.evaluate(() => window.__holidayChain.findChain(3)), 'a chain exists after the reshuffle');
    const mismatched = await page.evaluate(() => {
      const { state } = window.__holidayChain;
      const drawn = [...document.querySelectorAll('.piece.tile')].map((el) => el.dataset.type).sort().join();
      const real = [...state.pieces.values()].filter((p) => p.kind === 'tile').map((p) => p.type).sort().join();
      return drawn !== real;
    });
    assert.equal(mismatched, false, 'the icons on screen match the reshuffled tiles');
  });

  // ---------- iPhone-sized viewport, touch ----------
  const phone = await browser.newContext({ ...devices['iPhone 13'] }); // 390 x 664 CSS px
  const m = await phone.newPage();
  m.on('pageerror', (e) => errors.push(String(e)));
  const cdp = await phone.newCDPSession(m);

  check('390px: no horizontal scroll and the whole board is on screen', async () => {
    await m.goto(`${base}/?seed=2`);
    if (SHOTS) await m.screenshot({ path: join(SHOTS, 'phone-start.png') });
    await play(m, '#btn-play');
    const box = await m.evaluate(() => {
      const r = document.getElementById('board').getBoundingClientRect();
      const piece = document.querySelector('.piece').getBoundingClientRect();
      return {
        vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
        scrollH: document.documentElement.scrollHeight, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        touchAction: getComputedStyle(document.getElementById('board')).touchAction,
        bodyTouchAction: getComputedStyle(document.body).touchAction,
        marble: piece.width,
      };
    });
    assert.equal(box.vw, 390);
    assert.ok(box.scrollW <= 390, `page is ${box.scrollW}px wide`);
    assert.ok(box.left >= 0 && box.right <= 390, 'board fits the width');
    assert.ok(box.top >= 0 && box.bottom <= box.vh, 'board fits the height');
    assert.ok(box.scrollH <= box.vh, 'the game screen needs no vertical scroll');
    assert.equal(box.touchAction, 'none', 'scrolling is blocked on the board');
    assert.notEqual(box.bodyTouchAction, 'none', 'and only on the board');
    assert.ok(box.marble >= 44, `marbles are ${box.marble.toFixed(1)}px wide`);
    await assertPile(m);
    if (SHOTS) await m.screenshot({ path: join(SHOTS, 'phone-pile.png') });
  });

  check('touch on a real pile: a chain scores n(n+1)/2', async () => {
    let pts = null;
    let n = 0;
    for (n of [5, 4, 3]) {
      pts = await m.evaluate((len) => window.__holidayChain.findChain(len), n);
      if (pts) break;
    }
    await touchDrag(cdp, await toScreen(m, pts));
    const h = await hud(m);
    assert.equal(h.score, (n * (n + 1)) / 2);
    assert.equal(h.moves, 14);
    await assertPile(m);
  });

  check('touch: a 10-tile chain on the last move scores 55, earns Holly and +1 Move, and keeps the round alive', async () => {
    await m.goto(`${base}/?board=snake&seed=2&moves=1`);
    await play(m, '#btn-play');
    await touchDrag(cdp, await chain(m, 10));
    const h = await hud(m);
    assert.equal(h.score, 55);
    assert.equal(h.moves, 1);
    const toasts = await m.textContent('#toasts');
    assert.match(toasts, /\+1 Move/);
    assert.match(toasts, /Holly earned!/);
    assert.equal(await m.locator('.piece.b-holly').count(), 1);
    assert.equal(await m.isVisible('#screen-game'), true);
    if (SHOTS) await m.screenshot({ path: join(SHOTS, 'phone-holly.png') });
  });

  check('touch: tapping the Holly clears the tiles around it for 10 points each', async () => {
    const holly = await find(m, 'holly');
    assert.ok(holly.inBlast >= 2, 'the Holly has tiles around it');
    await m.touchscreen.tap(holly.point.x, holly.point.y);
    const h = await hud(m);
    assert.equal(h.score, 55 + holly.inBlast * 10);
    assert.equal(h.moves, 1);
    await assertPile(m);
  });

  check('touch: a 15-tile chain earns a Bell with a tile badge', async () => {
    await m.goto(`${base}/?board=snake&seed=2`);
    await play(m, '#btn-play');
    await touchDrag(cdp, await chain(m, 15));
    const h = await hud(m);
    assert.equal(h.score, 120);
    assert.equal(h.moves, 15);
    assert.equal(await m.locator('.piece.b-bell .badge').count(), 1);
    await assertPile(m);
    if (SHOTS) await m.screenshot({ path: join(SHOTS, 'phone-bell.png') });
  });

  // ---------- Reduced motion ----------
  const calm = await browser.newContext({ viewport: { width: 390, height: 664 }, reducedMotion: 'reduce' });
  const q = await calm.newPage();
  q.on('pageerror', (e) => errors.push(String(e)));
  check('reduced motion: the pile appears at rest, nothing animates, and the game still plays', async () => {
    await q.goto(`${base}/?seed=3`);
    await q.click('#btn-play');
    const start = await q.evaluate(() => ({
      awake: window.__holidayChain.world.isAwake(),
      dealing: document.body.classList.contains('dealing'),
      transition: getComputedStyle(document.querySelector('.piece')).transitionDuration,
    }));
    assert.deepEqual({ awake: start.awake, dealing: start.dealing }, { awake: false, dealing: false });
    assert.match(start.transition, /^0s(, 0s)*$/);
    await assertPile(q);
    await mouseDrag(q, await chain(q, 3));
    assert.equal((await hud(q)).score, 6);
    assert.equal(await q.evaluate(() => window.__holidayChain.world.isAwake()), false, 'the refill lands at once');
    await assertPile(q);
  });

  for (const { name, fn } of checks) {
    try {
      await fn();
      console.log(`✔ ${name}`);
    } catch (err) {
      failures++;
      console.error(`✖ ${name}\n  ${err.message}`);
    }
  }
  if (errors.length) {
    failures++;
    console.error(`✖ page errors:\n  ${errors.join('\n  ')}`);
  }

  await browser.close();
  server.close();
  console.log(failures ? `\n${failures} failure(s)` : `\nAll ${checks.length} Holiday Chain browser checks passed.`);
  process.exit(failures ? 1 : 0);
}

main();
