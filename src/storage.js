// Personal best. `store` is any localStorage-like object, so tests can pass a fake.
// Every access is guarded: Safari private mode and blocked storage must not break the game.

import { CONFIG } from './config.js';

export function loadBest(store, key = CONFIG.bestScoreKey) {
  try {
    const value = Number(store.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** Save `score` if it beats the stored best. Returns { best, isNew }. */
export function recordScore(store, score, key = CONFIG.bestScoreKey) {
  const previous = loadBest(store, key);
  if (score <= previous) return { best: previous, isNew: false };
  try {
    store.setItem(key, String(score));
  } catch {
    // Storage unavailable: the best still shows for this round.
  }
  return { best: score, isNew: true };
}
