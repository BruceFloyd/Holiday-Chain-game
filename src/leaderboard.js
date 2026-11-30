// Holiday Chain — the shared high score list, kept by api/scores.php on the server.
// Every call fails quietly: where there is no server (a plain file host, no connection)
// the game simply plays without a list.

const URL = 'api/scores.php';
export const PLACES = 10;
const NAME_KEY = 'holidayChain.initials';

/** Keep letters and digits only, upper case, three at most. */
export function cleanInitials(text) {
  return String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
}

/** Would `score` earn a place on `scores` (highest first)? An equal score does not pass an earlier one. */
export function qualifies(scores, score, places = PLACES) {
  if (!(score > 0)) return false;
  return scores.length < places || score > scores[places - 1].score;
}

async function request(options) {
  const res = await fetch(URL, { cache: 'no-store', ...options });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || !Array.isArray(body.scores)) {
    throw new Error(body?.error || 'The high score list could not be reached.');
  }
  return body;
}

/** The current list, or null when it cannot be reached. */
export async function fetchScores() {
  try {
    return (await request()).scores;
  } catch {
    return null;
  }
}

/** Save a score. Resolves to { scores, rank }; rejects with a message fit to show the player. */
export function submitScore(name, score) {
  return request({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: cleanInitials(name), score }),
  });
}

export function loadInitials(store) {
  try {
    return cleanInitials(store.getItem(NAME_KEY));
  } catch {
    return '';
  }
}

export function saveInitials(store, name) {
  try {
    store.setItem(NAME_KEY, cleanInitials(name));
  } catch {
    // Storage unavailable: the player types them again next time.
  }
}
