/**
 * game.js — Pure Bingo logic.
 * No DOM and no Firebase in here, so it is easy to read and to unit-test.
 *
 * Board layout: a flat array of 25 numbers in row-major order
 *   index = row * 5 + col      (col 0..4 = B I N G O)
 * The centre cell (index 12) is the FREE space and is stored as 0.
 */

export const COLUMNS = ['B', 'I', 'N', 'G', 'O'];
export const RANGES = [[1, 15], [16, 30], [31, 45], [46, 60], [61, 75]];
export const TOTAL_NUMBERS = 75;
export const FREE_INDEX = 12;
export const SIZE = 5;

/** Room limits (the database rules enforce MAX_PLAYERS too). */
export const SETTINGS = {
  MIN_PLAYERS: 2, // host needs at least this many players to start. Set to 1 for solo testing.
  MAX_PLAYERS: 20,
};

/* ------------------------------------------------------------------ */
/* Randomness                                                          */
/* ------------------------------------------------------------------ */

/** Unbiased random integer in [0, max) using the Web Crypto API. */
export function randInt(max) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do {
    crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return x % max;
}

/** Fisher–Yates shuffle (returns a new array). */
export function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

/** 6-character room code, e.g. "K7M2QX". */
export function generateRoomId() {
  let id = '';
  for (let i = 0; i < 6; i++) id += ROOM_ALPHABET[randInt(ROOM_ALPHABET.length)];
  return id;
}

export const isValidRoomId = (id) => /^[A-Z0-9]{6}$/.test(id);

/* ------------------------------------------------------------------ */
/* Boards                                                              */
/* ------------------------------------------------------------------ */

/** Which BINGO letter a number belongs to. */
export function letterFor(n) {
  return COLUMNS[Math.min(4, Math.floor((n - 1) / 15))];
}

/** Column index (0..4) for a number. */
export function columnFor(n) {
  return Math.min(4, Math.floor((n - 1) / 15));
}

/** Generates a fresh random 5×5 board following standard Bingo ranges. */
export function generateBoard() {
  const columns = RANGES.map(([lo, hi]) => {
    const pool = [];
    for (let n = lo; n <= hi; n++) pool.push(n);
    return shuffle(pool).slice(0, SIZE);
  });
  const board = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) board.push(columns[c][r]);
  board[FREE_INDEX] = 0; // FREE
  return board;
}

/* ------------------------------------------------------------------ */
/* Lines & winning                                                     */
/* ------------------------------------------------------------------ */

/** All 12 winning lines: 5 rows, 5 columns, 2 diagonals (as cell indices). */
export const LINES = (() => {
  const lines = [];
  for (let r = 0; r < SIZE; r++) lines.push([0, 1, 2, 3, 4].map((c) => r * SIZE + c));
  for (let c = 0; c < SIZE; c++) lines.push([0, 1, 2, 3, 4].map((r) => r * SIZE + c));
  lines.push([0, 6, 12, 18, 24]);
  lines.push([4, 8, 12, 16, 20]);
  return lines;
})();

/** Human-readable name for a winning line. */
export function lineLabel(cells) {
  const idx = LINES.findIndex((l) => cells && l.every((v, i) => v === cells[i]));
  if (idx < 0) return 'Bingo';
  if (idx < 5) return `Row ${idx + 1}`;
  if (idx < 10) return `Column ${COLUMNS[idx - 5]}`;
  return idx === 10 ? 'Diagonal ↘' : 'Diagonal ↙';
}

/**
 * Which cells count as marked.
 * A cell is marked if it is FREE, or its number has been called AND the player
 * either has auto-mark on or has manually marked it.
 * (Uncalled numbers can never be marked.)
 */
export function effectiveMarks(board, calledSet, manual, autoMark) {
  return board.map((n, i) => {
    if (i === FREE_INDEX) return true;
    if (!calledSet.has(n)) return false;
    return autoMark || !!(manual && manual[i]);
  });
}

/** First complete line (array of cell indices) or null. */
export function findWinningLine(marked) {
  return LINES.find((line) => line.every((i) => marked[i])) || null;
}

/** Fewest cells still needed to complete any line (0 = Bingo). */
export function minToGo(marked) {
  return Math.min(...LINES.map((line) => line.filter((i) => !marked[i]).length));
}

/** "How far from Bingo" for any player, assuming everything called is marked. */
export function distanceToBingo(board, calledSet) {
  return minToGo(effectiveMarks(board, calledSet, null, true));
}

/**
 * Independent check of a Bingo claim: the line must be a real line and every
 * cell on it must be FREE or a number that really was called.
 */
export function verifyLine(board, calledSet, line) {
  if (!board || !Array.isArray(line)) return false;
  const isRealLine = LINES.some((l) => l.length === line.length && l.every((v, i) => v === line[i]));
  if (!isRealLine) return false;
  return line.every((i) => i === FREE_INDEX || calledSet.has(board[i]));
}
