// Holiday Chain — every tunable number lives here.
// Values marked "prototype default" are assumptions, not verified details of any other game.

export const CONFIG = {
  // Board (prototype defaults). All distances are in marble diameters.
  // The board is a box of loose marbles, not a grid. A width that is not a whole number of
  // marbles stops them from packing into tidy rows.
  boardWidth: 7.6,
  boardHeight: 8.8,
  pieceCount: 62, // marbles in the opening pour; the board is then topped up to the fill level
  // Two marbles link when their centres are this close. Touching = 1. Keep it below 1.41.
  linkDistance: 1.25,
  layoutHeadroom: 1.5, // empty space above a fixed test board, so its refill has somewhere to land

  // Round
  startMoves: 15,
  minChain: 3,
  tileTypes: ['snowflake', 'tree', 'cane', 'stocking'],

  // Booster thresholds (chain length)
  starMin: 8, // 8..hollyMin-1 earns a Star
  hollyMin: 10, // hollyMin..bellMin-1 earns a Holly
  bellMin: 15, // bellMin+ earns a Bell
  bonusMoveMin: 10, // chains this long earn bonus moves
  bonusMoves: 1,

  // Booster effects
  starDurationMs: 8000, // prototype default
  starMultiplier: 2,
  hollyRadius: 1.6, // clears tiles whose centres are this close; 1.6 is a 3x3 block on a square layout (prototype default)
  boosterPointsPerTile: 10,

  // Reshuffle safety limit
  reshuffleAttempts: 100,

  // UI
  dragHitScale: 0.85, // while dragging, the pointer must be inside this fraction of a marble's radius to add it
  resultsDelayMs: 900,

  // Marble physics (see physics.js). Units: marble diameters and seconds.
  physics: {
    hz: 120, // simulation steps per second
    iterations: 10, // overlap-solving passes per step; more = a firmer pile
    gravity: 70,
    maxSpeed: 32,
    drag: 0.15, // air resistance
    restitution: 0.38, // bounciness: 0 = clay, 1 = superball
    bounceMinSpeed: 2, // slower knocks do not bounce, so the pile comes to rest
    contactDamping: 5, // how fast rubbing marbles lose speed
    sizeVariation: 0.05, // marbles differ in size by up to this fraction, so they do not pack in rows
    // Entry
    spawnSpacing: 1.08, // gap between marbles queued above the board
    spawnJitter: 0.25,
    spawnSpeed: 3, // downward speed at release
    tossSpeed: 3.5, // random sideways speed at release
    tossOffset: 0.3, // random sideways start offset
    tossSpin: 8, // random spin at release, radians per second
    rowDelayS: 0.02, // each queued row is released this much later than the one below
    clearDelayS: 0.07, // cleared pieces pop before new marbles are released
    // Spin
    maxSpin: 18,
    spinGrip: 0.2, // how fast contact turns sliding into rolling
    spinAirDamping: 0.4,
    rightingSpeed: 1.2, // below this speed a marble swings its icon to rest
    restTilt: 0.3, // icons rest tilted by up to this many radians (0.3 is about 17 degrees)
    uprightStiffness: 220,
    uprightDamping: 13,
    // Coming to rest
    sleepWindowS: 0.12, // the pile is at rest when no marble has moved more than...
    sleepDrift: 0.02, // ...this far within one window...
    sleepWindows: 3, // ...for this many windows in a row
    // Fill level. The marble count is not fixed: after each rest the board is topped up while
    // there is room, and a marble stuck above the top edge is taken away (see fillPlan).
    fillHeadroom: 0.5, // average free height to leave above the pile; lower = fuller
    fillMinBatch: 2, // do not top up for less than this many marbles
    maxPoke: 0.45, // a resting marble may be clipped by the top edge by this much at most
    calmSpeed: 2.5, // the opening pour unlocks input once every marble is slower than this
    maxAwakeS: 4, // hard limit, so a slow creep cannot keep the board busy
  },
  bestScoreKey: 'holidayChain.bestScore',
};
