/**
 * sound.js — Sound effects synthesised with the Web Audio API (no audio files needed)
 * plus optional voice announcement of called numbers.
 */

const KEY = 'bingo.muted';
let ctx = null;
let muted = false;
try { muted = localStorage.getItem(KEY) === '1'; } catch { /* storage unavailable */ }

/** Must be called from a user gesture at least once so browsers allow audio. */
function unlock() {
  try {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
  } catch { /* audio not supported */ }
}

function tone(freq, start, dur, type = 'sine', vol = 0.15) {
  if (muted || !ctx) return;
  try {
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  } catch { /* ignore */ }
}

export const sound = {
  unlock,
  isMuted: () => muted,
  toggle() {
    muted = !muted;
    try { localStorage.setItem(KEY, muted ? '1' : '0'); } catch { /* ignore */ }
    if (muted && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    return muted;
  },
  click() { tone(520, 0, 0.07, 'triangle', 0.08); },
  join() { tone(660, 0, 0.1, 'sine', 0.1); tone(880, 0.09, 0.12, 'sine', 0.1); },
  call() { tone(392, 0, 0.12, 'triangle'); tone(587, 0.1, 0.12, 'triangle'); tone(784, 0.2, 0.22, 'triangle'); },
  mark() { tone(880, 0, 0.08, 'square', 0.06); tone(1175, 0.06, 0.1, 'square', 0.06); },
  error() { tone(200, 0, 0.15, 'sawtooth', 0.08); tone(150, 0.12, 0.18, 'sawtooth', 0.08); },
  win() {
    [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.12, 0.25, 'triangle', 0.16));
  },
  /** Reads the called number aloud (e.g. "B 12") if the browser supports it. */
  speak(text) {
    if (muted || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  },
};
