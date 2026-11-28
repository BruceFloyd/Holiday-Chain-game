// Seeded test boards. Each is a fixed, square arrangement of equal marbles, one diameter apart,
// placed at rest. After the first move the refill falls freely, like any other round.
// Load one in the browser with ?board=<name>&seed=<n>&moves=<n>.
// Characters: S snowflake, T tree, C cane, K stocking (regular tiles);
// s t c k = Bell of that type; * = Star; H = Holly.

export const TEST_BOARDS = {
  // One tile type everywhere: a chain of any length (8, 10, 15, 64) is one drag away.
  snake: Array(8).fill('TTTTTTTT'),

  // Two long lanes plus one of each booster, ready to tap.
  boosters: [
    'TTTTTTTT',
    'TSSSSSST',
    'TSCCCCST',
    'TSC*HCST',
    'TSCkKCST',
    'TSCCCCST',
    'TSSSSSST',
    'TTTTTTTT',
  ],

  // No two matching tiles touch, so no chain exists. The game reshuffles the tile types
  // as soon as it loads, at no move cost.
  deadlock: [
    'TSTSTSTS',
    'CKCKCKCK',
    'STSTSTST',
    'KCKCKCKC',
    'TSTSTSTS',
    'CKCKCKCK',
    'STSTSTST',
    'KCKCKCKC',
  ],
};
