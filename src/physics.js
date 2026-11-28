// Holiday Chain — marble physics. No DOM and no timers, so it runs in Node tests.
// Units: marble diameters and seconds. The board is a box, open at the top.
//
// This is a free pile: marbles fall, collide, roll, and come to rest wherever they land.
// Nothing guides them to a grid. The rules in engine.js read the resulting positions
// (see `positions()`) to decide which marbles are linked.
//
// Method: position-based dynamics. Each step moves every marble by its last displacement
// plus gravity, then pushes overlapping marbles apart and back inside the walls. It is
// simple and it keeps a tall pile stable, which impulse solvers struggle with.

const TAU = Math.PI * 2;
const wrapAngle = (a) => {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a <= -Math.PI) a += TAU;
  return a;
};
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * @param {object} opts
 * @param {number} opts.width   board width in marble diameters
 * @param {number} opts.height  board height
 * @param {object} opts.physics CONFIG.physics (or an override of it)
 * @param {() => number} [opts.random] 0..1; pass a seeded generator for repeatable runs
 */
export function createWorld({ width, height, physics: P, random = Math.random }) {
  const bodies = new Map();
  const h = 1 / P.hz;
  let list = [];
  let listDirty = true;
  let acc = 0;
  let asleep = true;
  let quiet = 0;
  let awakeFor = 0;
  let calm = true;
  let stillWindows = 0;
  const sym = () => random() * 2 - 1;

  const world = {
    bodies, width, height,
    add, pour, remove, wake, step, settle, isMoving, isCalm, isAwake, positions, bodyAt, surface, fillPlan,
  };

  function make(id, x, y, r) {
    const b = {
      id, x, y, px: x, py: y, r,
      angle: 0, spin: 0, tilt: sym() * P.restTilt, turning: false,
      delay: 0, touching: false, nx: 0, ny: -1, cvx: 0, cvy: 0, dirty: true,
    };
    bodies.set(id, b);
    listDirty = true;
    return b;
  }

  /** Put a marble on the board at rest. */
  function add(id, x, y, { r = 0.5, upright = false } = {}) {
    const b = make(id, x, y, r);
    if (upright) b.tilt = 0;
    b.angle = b.tilt;
    return b;
  }

  /**
   * Drop new marbles in from above the board, in loose rows, each with a random sideways
   * push and spin. `delay` (seconds) holds them back, for example while cleared pieces pop.
   */
  function pour(ids, { delay = 0 } = {}) {
    const perRow = Math.max(1, Math.floor(width / P.spawnSpacing));
    const slot = width / perRow;
    // Start above anything that is still queued or falling in from an earlier pour.
    let top = 0;
    for (const b of bodies.values()) top = Math.min(top, b.y - b.r);
    let order = [];
    ids.forEach((id, i) => {
      if (i % perRow === 0) {
        order = Array.from({ length: perRow }, (_, k) => k);
        for (let k = perRow - 1; k > 0; k--) {
          const j = Math.floor(random() * (k + 1));
          [order[k], order[j]] = [order[j], order[k]];
        }
      }
      const r = 0.5 * (1 + sym() * P.sizeVariation);
      const row = Math.floor(i / perRow);
      const x = clamp((order[i % perRow] + 0.5) * slot + sym() * P.tossOffset, r, width - r);
      const y = top - 0.6 - row * P.spawnSpacing - random() * P.spawnJitter;
      const b = make(id, x, y, r);
      b.px = x - sym() * P.tossSpeed * h;
      b.py = y - P.spawnSpeed * h;
      b.angle = sym() * Math.PI;
      b.spin = sym() * P.tossSpin;
      b.turning = true;
      b.delay = delay + row * P.rowDelayS;
    });
    wake();
  }

  function remove(id) {
    if (bodies.delete(id)) {
      listDirty = true;
      wake();
    }
  }

  function wake() {
    asleep = false;
    calm = false;
    stillWindows = 0;
    quiet = 0;
    awakeFor = 0;
    for (const b of bodies.values()) b.ax = undefined;
  }

  /** True while marbles are still travelling. */
  function isMoving() {
    return !asleep;
  }

  /** True once every marble has entered and slowed to a crawl, a little before full rest. */
  function isCalm() {
    return asleep || calm;
  }

  /** True while anything is animating: travelling, or an icon still turning to rest. */
  function isAwake() {
    if (!asleep) return true;
    for (const b of bodies.values()) if (b.turning) return true;
    return false;
  }

  /** Where every marble on the board is: Map id -> { x, y }. Marbles still above the top edge are left out. */
  function positions() {
    const map = new Map();
    for (const b of bodies.values()) if (b.delay <= 0 && b.y > 0) map.set(b.id, { x: b.x, y: b.y });
    return map;
  }

  /** The marble under a point, or null. `scale` shrinks or grows the hit circle. */
  function bodyAt(x, y, scale = 1) {
    let best = null;
    let bestD = Infinity;
    for (const b of bodies.values()) {
      const d = Math.hypot(b.x - x, b.y - y);
      if (d <= b.r * scale && d < bestD) {
        best = b;
        bestD = d;
      }
    }
    return best;
  }

  /**
   * The shape of the top of the pile: `mean` and `min` free height above it, in diameters,
   * sampled across the width. `min` is negative when a marble pokes out of the top.
   */
  function surface() {
    let sum = 0;
    let n = 0;
    let min = height;
    for (let x = 0.25; x < width; x += 0.25) {
      let top = height;
      for (const b of bodies.values()) {
        const dx = Math.abs(b.x - x);
        if (dx < b.r) top = Math.min(top, b.y - Math.sqrt(b.r * b.r - dx * dx));
      }
      sum += top;
      n++;
      min = Math.min(min, top);
    }
    return { mean: sum / n, min };
  }

  /**
   * Keep the board full to just under the top edge. Call it when the pile is at rest.
   * A fixed marble count cannot do this: how tightly a pile packs varies from pour to pour.
   * Returns { cull, add }: ids of marbles stuck too far above the top edge to be played, and
   * how many more marbles there is room for. The caller applies both to the game state.
   */
  function fillPlan() {
    const cull = [];
    for (const b of bodies.values()) if (b.y - b.r < -P.maxPoke) cull.push(b.id);
    if (cull.length) return { cull, add: 0 };
    const room = Math.floor((surface().mean - P.fillHeadroom) * width);
    return { cull, add: room >= P.fillMinBatch ? room : 0 };
  }

  /** Advance by `dt` seconds of real time. Returns true while anything is still animating. */
  function step(dt) {
    acc += Math.min(dt, 0.05); // a long pause (hidden tab) must not become one giant step
    while (acc >= h) {
      substep();
      acc -= h;
    }
    return isAwake();
  }

  /** Run until everything is at rest, without drawing. Returns the simulated seconds. */
  function settle(limitS = 10) {
    let t = 0;
    while (isAwake() && t < limitS) {
      step(1 / 60);
      t += 1 / 60;
    }
    return t;
  }

  function substep() {
    if (listDirty) {
      list = [...bodies.values()];
      listDirty = false;
    }
    if (!asleep) move();
    turn();
  }

  function move() {
    const drag = 1 - P.drag * h;
    const maxStep = P.maxSpeed * h;
    let waiting = false;

    for (const b of list) {
      if (b.delay > 0) {
        b.delay -= h;
        waiting = true;
        continue;
      }
      let dx = (b.x - b.px) * drag;
      let dy = (b.y - b.py) * drag + P.gravity * h * h;
      const len = Math.hypot(dx, dy);
      if (len > maxStep) {
        dx *= maxStep / len;
        dy *= maxStep / len;
      }
      b.px = b.x;
      b.py = b.y;
      b.x += dx;
      b.y += dy;
      b.touching = false;
      b.dirty = true;
    }

    for (let pass = 0; pass < P.iterations; pass++) {
      const first = pass === 0;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        if (a.delay > 0) continue;

        for (let j = i + 1; j < list.length; j++) {
          const b = list[j];
          if (b.delay > 0) continue;
          const min = a.r + b.r;
          const dx = a.x - b.x;
          if (dx >= min || dx <= -min) continue;
          const dy = a.y - b.y;
          if (dy >= min || dy <= -min) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 >= min * min || d2 === 0) continue;
          const d = Math.sqrt(d2);
          const nx = dx / d; // from b to a
          const ny = dy / d;

          // Speeds along the contact line, before the push changes them.
          const van = ((a.x - a.px) * nx + (a.y - a.py) * ny) / h;
          const vbn = ((b.x - b.px) * nx + (b.y - b.py) * ny) / h;
          const closing = van - vbn;

          if (first) {
            contact(a, nx, ny, b);
            contact(b, -nx, -ny, a);
          }

          const push = (min - d) / 2;
          a.x += nx * push;
          a.y += ny * push;
          b.x -= nx * push;
          b.y -= ny * push;

          if (first && closing < -P.bounceMinSpeed) {
            // A real knock: share the momentum, then part at `restitution` times the closing speed.
            const mean = (van + vbn) / 2;
            const part = (-closing * P.restitution) / 2;
            setNormalSpeed(a, nx, ny, mean + part);
            setNormalSpeed(b, nx, ny, mean - part);
          }
        }

        // Side walls.
        if (a.x < a.r) wall(a, a.r, 1, first);
        else if (a.x > width - a.r) wall(a, width - a.r, -1, first);
        // Floor.
        if (a.y > height - a.r) {
          const v = (a.y - a.py) / h;
          a.y = height - a.r;
          if (first) {
            a.touching = true;
            a.nx = 0;
            a.ny = -1;
            a.cvx = 0;
            a.cvy = 0;
            a.py = v > P.bounceMinSpeed ? a.y + v * P.restitution * h : a.y;
          }
        }
      }
    }

    const grip = 1 - P.contactDamping * h;
    let fastest = 0;
    for (const b of list) {
      if (b.delay > 0) continue;
      if (b.touching) {
        // Rubbing contact bleeds speed, so the pile comes to rest instead of creeping.
        b.px = b.x - (b.x - b.px) * grip;
        b.py = b.y - (b.y - b.py) * grip;
      }
      fastest = Math.max(fastest, Math.hypot(b.x - b.px, b.y - b.py) / h);
    }
    calm = !waiting && fastest < P.calmSpeed;

    // Rest test: has any marble actually gone anywhere in the last window? A packed pile
    // trembles by tiny amounts for ever, so instantaneous speed is the wrong thing to measure.
    awakeFor += h;
    quiet += h;
    if (quiet >= P.sleepWindowS) {
      quiet = 0;
      let drift = waiting ? Infinity : 0;
      for (const b of list) {
        if (b.delay > 0) continue;
        if (b.ax !== undefined) drift = Math.max(drift, Math.hypot(b.x - b.ax, b.y - b.ay));
        else drift = Infinity;
        b.ax = b.x;
        b.ay = b.y;
      }
      // Several still windows in a row: a marble balanced on top of another starts to roll
      // off very slowly, and one window is too short to notice.
      stillWindows = drift < P.sleepDrift ? stillWindows + 1 : 0;
      if (stillWindows >= P.sleepWindows || (!waiting && awakeFor > P.maxAwakeS)) {
        asleep = true;
        for (const b of list) {
          b.px = b.x;
          b.py = b.y;
        }
      }
    }
  }

  function contact(b, nx, ny, other) {
    b.touching = true;
    b.nx = nx;
    b.ny = ny;
    b.cvx = (other.x - other.px) / h;
    b.cvy = (other.y - other.py) / h;
  }

  /** Change a marble's speed along a direction by moving its remembered previous position. */
  function setNormalSpeed(b, nx, ny, speed) {
    const now = (b.x - b.px) * nx + (b.y - b.py) * ny;
    const fix = now - speed * h;
    b.px += nx * fix;
    b.py += ny * fix;
  }

  function wall(b, x, nx, first) {
    const v = ((b.x - b.px) / h) * -nx; // speed into the wall
    b.x = x;
    if (first) {
      b.touching = true;
      b.nx = nx;
      b.ny = 0;
      b.cvx = 0;
      b.cvy = 0;
      b.px = v > P.bounceMinSpeed ? b.x - nx * v * P.restitution * h : b.x;
    }
  }

  /** Spin: roll against whatever a marble touches, and at rest swing the icon to its resting tilt. */
  function turn() {
    for (const b of list) {
      if (b.delay > 0 || !b.turning) continue;
      const vx = (b.x - b.px) / h;
      const vy = (b.y - b.py) / h;
      const slow = asleep || (b.touching && Math.hypot(vx, vy) < P.rightingSpeed);
      if (slow) {
        const off = wrapAngle(b.angle - b.tilt);
        b.spin += (-P.uprightStiffness * off - P.uprightDamping * b.spin) * h;
        if (asleep && Math.abs(off) < 0.03 && Math.abs(b.spin) < 0.3) {
          b.angle = b.tilt;
          b.spin = 0;
          b.turning = false;
          b.dirty = true;
          continue;
        }
      } else if (b.touching) {
        // Rolling without slipping: surface speed matches the speed along the contact.
        const rolling = clamp(((vx - b.cvx) * -b.ny + (vy - b.cvy) * b.nx) / b.r, -P.maxSpin, P.maxSpin);
        b.spin += (rolling - b.spin) * P.spinGrip;
      } else {
        b.spin *= 1 - P.spinAirDamping * h;
      }
      b.angle += b.spin * h;
      b.dirty = true;
    }
    // Anything that moved must be allowed to turn back to rest afterwards.
    if (!asleep) for (const b of list) if (b.delay <= 0 && !b.turning && b.x !== b.px) b.turning = true;
  }

  return world;
}
