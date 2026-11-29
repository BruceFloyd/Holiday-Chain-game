// Holiday Chain — festive sounds, synthesized with Web Audio. No audio files to load.
// Every function is safe to call at any time: with sound off, or with no Web Audio, it does nothing.

const KEY = 'holidayChain.sound';
const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
const VOLUME = 0.5;

let ctx = null;
let out = null; // master gain: everything passes through it, so muting is one ramp
let music = null; // gain for the results tune, so a new round can cut it short
let noise = null;
let on = true;

/** Read the saved on/off choice. Returns true when sound is on. */
export function loadSound(store) {
  try {
    on = store.getItem(KEY) !== 'off';
  } catch {
    on = true;
  }
  return on;
}

export function setSound(store, value) {
  on = Boolean(value);
  try {
    store.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // Storage unavailable: the choice still holds for this visit.
  }
  if (ctx) out.gain.setTargetAtTime(on ? VOLUME : 0, ctx.currentTime, 0.015);
  return on;
}

/** The audio context, created on first use. Browsers only allow that inside a tap or click. */
function audio() {
  if (!on || !AudioCtx) return null;
  if (!ctx) {
    try {
      ctx = new AudioCtx();
    } catch {
      return null;
    }
    const limiter = ctx.createDynamicsCompressor();
    out = ctx.createGain();
    out.gain.value = VOLUME;
    out.connect(limiter).connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}

/** Call from a tap or click so the browser lets sound start. */
export function unlock() {
  audio();
}

// --- Instruments ---------------------------------------------------------------------------

/** Semitones above C5 to a frequency in hertz. */
const hz = (semitones) => 523.25 * 2 ** (semitones / 12);

function envelope(t, peak, dur, dest) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(dest);
  return g;
}

function tone(t, freq, dur, peak, dest = out) {
  const osc = ctx.createOscillator();
  osc.frequency.value = freq;
  osc.connect(envelope(t, peak, dur, dest));
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

/** A glockenspiel note: a pure tone with two short, bright, out-of-tune overtones. */
function chime(t, semitones, peak = 0.2, dur = 0.8, dest = out) {
  const f = hz(semitones);
  tone(t, f, dur, peak, dest);
  tone(t, f * 2.76, dur * 0.45, peak * 0.3, dest);
  tone(t, f * 5.4, dur * 0.2, peak * 0.12, dest);
}

/** One shake of sleigh bells: a hiss of noise and a handful of tiny bells ringing just apart. */
function shake(t, peak = 0.2, dest = out) {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = 7500;
  band.Q.value = 1.2;
  src.connect(band).connect(envelope(t, peak * 0.6, 0.09, dest));
  src.start(t, Math.random() * 0.5);
  src.stop(t + 0.12);
  for (let i = 0; i < 7; i++) {
    tone(t + Math.random() * 0.045, 2400 + Math.random() * 4600, 0.1 + Math.random() * 0.22, peak * 0.22, dest);
  }
}

/** A large bell: low, long, with the clashing overtones of cast metal. */
function toll(t, semitones, peak = 0.3) {
  const f = hz(semitones);
  const partials = [[0.5, 0.5, 2.4], [1, 1, 2.2], [1.19, 0.6, 1.6], [1.5, 0.45, 1.3], [2, 0.5, 1.1], [2.74, 0.3, 0.7], [4.07, 0.15, 0.4]];
  for (const [ratio, level, dur] of partials) tone(t, f * ratio, dur, peak * level);
}

// --- Game sounds ---------------------------------------------------------------------------

const PENTATONIC = [0, 2, 4, 7, 9];
const ARPEGGIO = [0, 4, 7, 12, 16, 19, 24];

/** A tile joined the chain (or the chain was retraced): one note, higher the longer the chain. */
export function link(n) {
  if (!audio()) return;
  const i = Math.max(0, n - 1);
  chime(ctx.currentTime, Math.min(PENTATONIC[i % 5] + 12 * Math.floor(i / 5), 31), 0.14, 0.45);
}

/** A chain scored: sleigh bells and a rising run of chimes. Longer chains get more of both. */
export function chain(n) {
  if (!audio()) return;
  const t = ctx.currentTime;
  const shakes = Math.min(2 + Math.floor(n / 4), 5);
  for (let i = 0; i < shakes; i++) shake(t + i * 0.11, 0.2);
  const notes = Math.min(3 + Math.floor((n - 3) / 2), ARPEGGIO.length);
  for (let i = 0; i < notes; i++) chime(t + i * 0.07, ARPEGGIO[i], 0.18, 0.7);
}

/** A booster was earned: a quick sparkle after the chain's own sound. */
export function earned() {
  if (!audio()) return;
  const t = ctx.currentTime + 0.5;
  [12, 16, 19, 24, 28, 31].forEach((s, i) => chime(t + i * 0.05, s, 0.14, 0.5));
  shake(t + 0.3, 0.22);
  shake(t + 0.42, 0.22);
}

/** A booster was used. */
export function booster(kind) {
  if (!audio()) return;
  const t = ctx.currentTime;
  if (kind === 'star') {
    for (let i = 0; i < 11; i++) chime(t + i * 0.045, PENTATONIC[i % 5] + 12 * Math.floor(i / 5), 0.13, 0.6);
    for (let i = 0; i < 4; i++) shake(t + 0.1 + i * 0.1, 0.16);
  } else if (kind === 'bell') {
    toll(t, -5);
    toll(t + 0.5, 0, 0.24);
    for (let i = 0; i < 4; i++) shake(t + i * 0.12, 0.18);
  } else {
    for (const s of [0, 4, 7, 12]) chime(t, s, 0.14, 0.7);
    for (let i = 0; i < 3; i++) shake(t + i * 0.09, 0.22);
  }
}

/** The board was reshuffled: a run down and back up. */
export function reshuffle() {
  if (!audio()) return;
  const t = ctx.currentTime;
  [12, 9, 7, 4, 7, 9, 12].forEach((s, i) => chime(t + i * 0.06, s, 0.12, 0.35));
  shake(t, 0.14);
  shake(t + 0.2, 0.14);
}

/** A round begins. Also cuts short a results tune that is still playing. */
export function start() {
  if (!audio()) return;
  const t = ctx.currentTime;
  if (music) {
    music.gain.setTargetAtTime(0, t, 0.03);
    music = null;
  }
  shake(t, 0.2);
  shake(t + 0.13, 0.2);
  chime(t, 7, 0.16, 0.6);
  chime(t + 0.13, 12, 0.16, 0.8);
}

/** The round is over: the first line of "Jingle Bells" (1857, public domain) with sleigh bells
 *  on the beat, and a flourish on top for a new personal best. */
export function results(isNewBest) {
  if (!audio()) return;
  const beat = 0.19;
  const tune = [[4, 1], [4, 1], [4, 2], [4, 1], [4, 1], [4, 2], [4, 1], [7, 1], [0, 1.5], [2, 0.5], [4, 4]];
  music = ctx.createGain();
  music.connect(out);
  let t = ctx.currentTime + 0.05;
  const begin = t;
  for (const [semitones, beats] of tune) {
    chime(t, semitones, 0.2, Math.max(0.5, beats * beat * 1.6), music);
    chime(t, semitones + 12, 0.07, 0.4, music);
    t += beats * beat;
  }
  for (let i = 0; i < 13; i++) shake(begin + i * beat, i % 2 ? 0.1 : 0.17, music);
  if (isNewBest) {
    const end = begin + 12 * beat;
    [12, 16, 19, 24, 28, 31, 36].forEach((s, i) => chime(end + i * 0.05, s, 0.14, 0.9, music));
    for (let i = 0; i < 5; i++) shake(end + 0.1 + i * 0.09, 0.2, music);
  }
}
