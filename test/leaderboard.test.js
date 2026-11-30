import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanInitials, qualifies } from '../src/leaderboard.js';

const list = (n, top = 1000) => Array.from({ length: n }, (_, i) => ({ name: 'AAA', score: top - i * 10 }));

test('cleanInitials keeps three upper-case letters or digits', () => {
  assert.equal(cleanInitials('abc'), 'ABC');
  assert.equal(cleanInitials(' b-f! 2x'), 'BF2');
  assert.equal(cleanInitials('<b>'), 'B');
  assert.equal(cleanInitials(null), '');
});

test('qualifies: any real score makes a list that is not full', () => {
  assert.equal(qualifies([], 10), true);
  assert.equal(qualifies(list(9), 1), true);
  assert.equal(qualifies([], 0), false);
});

test('qualifies: a full list needs a score above tenth place', () => {
  const full = list(10); // tenth place is 910
  assert.equal(qualifies(full, 911), true);
  assert.equal(qualifies(full, 910), false);
  assert.equal(qualifies(full, 5), false);
});
