/**
 * game.js — Pure game rules. No DOM, no networking.
 *
 * THE GAME
 *   • Every player fills their own 5×5 card by tapping squares: the 1st tap puts 1,
 *     the 2nd tap puts 2 … the 25th puts 25.
 *   • Players press Ready. When everyone is ready the host starts the game.
 *   • Turns go in a random order. On your turn you pick a number 1–25 that nobody has
 *     picked yet; it is crossed off on EVERY player's card.
 *   • Each completed row, column or diagonal is one line. The first player to reach
 *     5 lines (B-I-N-G-O) is 1st, the next is 2nd, then 3rd.
 *
 * Board layout: flat array of 25 numbers, row-major: index = row * 5 + col.
 */

export const SIZE = 5;
export const CELLS = 25;
export const MAX_NUMBER = 25;
export const LINES_TO_WIN = 5;
export const PODIUM = 3;
export const BINGO = ['B', 'I', 'N', 'G', 'O'];

export const SETTINGS = {
  MIN_PLAYERS: 2, // host needs at least this many ready players. Set to 1 for solo testing.
  MAX_PLAYERS: 10,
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

/** A random complete card (used by the "Auto-fill" button). */
export function randomBoard() {
  return shuffle(Array.from({ length: CELLS }, (_, i) => i + 1));
}

/** A card is valid if it contains each of 1..25 exactly once. */
export function isValidBoard(board) {
  if (!Array.isArray(board) || board.length !== CELLS) return false;
  const seen = new Set();
  for (const n of board) {
    if (!Number.isInteger(n) || n < 1 || n > MAX_NUMBER || seen.has(n)) return false;
    seen.add(n);
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

/** All 12 lines: 5 rows, 5 columns, 2 diagonals (as cell indices). */
export const LINES = (() => {
  const lines = [];
  for (let r = 0; r < SIZE; r++) lines.push([0, 1, 2, 3, 4].map((c) => r * SIZE + c));
  for (let c = 0; c < SIZE; c++) lines.push([0, 1, 2, 3, 4].map((r) => r * SIZE + c));
  lines.push([0, 6, 12, 18, 24]);
  lines.push([4, 8, 12, 16, 20]);
  return lines;
})();

/** The lines whose five numbers have all been picked. */
export function completedLines(board, calledSet) {
  if (!board) return [];
  return LINES.filter((line) => line.every((i) => calledSet.has(board[i])));
}

export const hasWon = (lineCount) => lineCount >= LINES_TO_WIN;
