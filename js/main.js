/**
 * main.js — App controller.
 *
 * Flow:  home → (create | join) → lobby → game → winner → (host: new game → lobby)
 *
 * The room snapshot (owned by the host) is the single source of truth. Every change
 * is applied by the host; every client re-renders from the same snapshot, so all
 * players always see the same called numbers, player list and winner.
 */

import * as db from './db.js';
import * as G from './game.js';
import * as ui from './ui.js';
import { sound } from './sound.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'bingo.session';
const NAME_KEY = 'bingo.name';
const AUTO_MARK_KEY = 'bingo.autoMark';

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  uid: null,
  name: '',
  roomId: null,
  room: null,            // latest snapshot from the host
  unsubRoom: null,
  stopPresence: null,

  // Per-round bookkeeping (reset when the round number changes)
  round: null,
  boardKey: null,
  seenCalls: null,       // null = "first render of this round" (don't animate)
  shownWinKey: null,
  verifiedKey: null,

  // Action guards
  claiming: false,
  claimBlockedUntil: 0,
  calling: false,
  autoTimer: null,

  autoMark: (() => { try { return localStorage.getItem(AUTO_MARK_KEY) !== '0'; } catch { return true; } })(),
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const cleanName = (s) => s.replace(/\s+/g, ' ').trim().slice(0, 20);
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const load = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const drop = (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

/** Turns thrown errors into short, friendly messages. */
function friendly(err) {
  if (err instanceof db.AppError) return err.message;
  if (!navigator.onLine) return 'You appear to be offline. Check your connection and try again.';
  return err?.message || 'Something went wrong. Please try again.';
}

/** Snapshots may give arrays or objects; normalise a board to a 25-length array or null. */
function toBoard(raw) {
  if (!raw) return null;
  return Array.from({ length: 25 }, (_, i) => Number(raw[i] ?? 0));
}

/** Players as a clean array, ordered by join time. */
function playersOf(room) {
  return Object.entries(room.players || {})
    .filter(([, p]) => p && p.name)
    .map(([uid, p]) => ({
      uid,
      name: p.name,
      connected: p.connected === true,
      joinedAt: p.joinedAt || 0,
      board: toBoard(p.board),
      marks: p.marks || {},
    }))
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

const callsOf = (room) => (room.calls ? Object.values(room.calls) : []);

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  ui.setSoundIcon(sound.isMuted());
  ui.buildTracker();
  $('toggle-auto').checked = state.autoMark;
  wireEvents();

  // Pre-fill name + room code (invite links look like  ?room=ABC123)
  $('player-name').value = load(NAME_KEY) || '';
  const invited = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  if (G.isValidRoomId(invited)) $('room-code-input').value = invited;

  ui.showScreen('loading');
  try {
    state.uid = await db.connect();
  } catch (err) {
    ui.showScreen('home');
    ui.setHomeError(friendly(err));
    return;
  }
  db.watchConnection((online) => ui.setOffline(!online));

  // Reconnect to the room we were in before a refresh / crash.
  const saved = load(SESSION_KEY);
  if (saved) {
    try {
      const { roomId, name } = JSON.parse(saved);
      await enterRoom(roomId, name, { rejoin: true });
      return;
    } catch (err) {
      drop(SESSION_KEY);
      if (err?.code !== 'ROOM_NOT_FOUND') ui.toast(friendly(err), 'error');
    }
  }
  ui.showScreen('home');
  if (invited) $('player-name').focus();
}

/* ------------------------------------------------------------------ */
/* Home actions                                                        */
/* ------------------------------------------------------------------ */

function readName() {
  const name = cleanName($('player-name').value);
  if (!name) {
    ui.setHomeError('Please enter your name first.');
    $('player-name').focus();
    return null;
  }
  save(NAME_KEY, name);
  return name;
}

async function onCreate() {
  ui.setHomeError('');
  const name = readName();
  if (!name) return;
  const btn = $('btn-create');
  ui.setBusy(btn, true);
  try {
    const roomId = await db.createRoom(name);
    await enterRoom(roomId, name, { alreadyJoined: true });
  } catch (err) {
    sound.error();
    ui.setHomeError(friendly(err));
  } finally {
    ui.setBusy(btn, false);
  }
}

async function onJoin() {
  ui.setHomeError('');
  const name = readName();
  if (!name) return;
  const roomId = $('room-code-input').value.trim().toUpperCase();
  if (!G.isValidRoomId(roomId)) {
    ui.setHomeError('Enter the 6-character Room ID shared by the host.');
    $('room-code-input').focus();
    return;
  }
  const btn = $('btn-join');
  ui.setBusy(btn, true);
  try {
    await enterRoom(roomId, name);
  } catch (err) {
    sound.error();
    ui.setHomeError(friendly(err));
  } finally {
    ui.setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ */
/* Entering / leaving a room                                           */
/* ------------------------------------------------------------------ */

async function enterRoom(roomId, name, { alreadyJoined = false, rejoin = false } = {}) {
  if (!alreadyJoined) await db.joinRoom(roomId, name);

  state.roomId = roomId;
  state.name = name;
  save(SESSION_KEY, JSON.stringify({ roomId, name }));
  history.replaceState(null, '', `?room=${roomId}`);

  state.stopPresence = db.startPresence(roomId);
  ui.showScreen('loading');

  // Wait for the first snapshot so we never render an empty room.
  await new Promise((resolve, reject) => {
    let first = true;
    state.unsubRoom = db.subscribeRoom(roomId, (room) => {
      onRoomData(room);
      if (first) { first = false; resolve(); }
    }, reject);
  });
  if (!rejoin) sound.join();
}

async function leaveRoom({ silent = false } = {}) {
  stopAutoCall();
  const { roomId, room } = state;
  state.unsubRoom?.();
  state.stopPresence?.();
  state.unsubRoom = null;
  state.stopPresence = null;
  if (roomId) await db.leaveRoom(roomId, room?.status);

  Object.assign(state, {
    roomId: null, room: null, round: null, boardKey: null, seenCalls: null,
    shownWinKey: null, verifiedKey: null, claiming: false,
  });
  drop(SESSION_KEY);
  history.replaceState(null, '', location.pathname);
  ui.hideWinner();
  ui.showScreen('home');
  if (!silent) ui.toast('You left the room.');
}

/* ------------------------------------------------------------------ */
/* Rendering from the room snapshot                                    */
/* ------------------------------------------------------------------ */

function onRoomData(room) {
  if (!state.roomId) return;
  if (!room) {
    // The room vanished from the database.
    leaveRoom({ silent: true });
    ui.toast('The host left, so this room has closed.', 'error');
    return;
  }
  state.room = room;

  const players = playersOf(room);
  if (!players.some((p) => p.uid === state.uid)) {
    // We were removed (e.g. data cleared). Go back home cleanly.
    leaveRoom({ silent: true });
    ui.toast('You are no longer in this room.', 'error');
    return;
  }

  if (room.status === 'lobby') renderLobby(room, players);
  else renderGame(room, players);
}

function renderLobby(room, players) {
  stopAutoCall();
  ui.hideWinner();
  state.round = null; // next game starts fresh
  ui.showScreen('lobby');
  ui.renderLobby({
    roomId: state.roomId,
    players,
    hostId: room.hostId,
    uid: state.uid,
    minPlayers: G.SETTINGS.MIN_PLAYERS,
  });
}

function renderGame(room, players) {
  const calls = callsOf(room);
  const calledSet = new Set(calls);
  const latest = calls.length ? calls[calls.length - 1] : null;
  const isHost = room.hostId === state.uid;
  const me = players.find((p) => p.uid === state.uid);
  const winner = room.winner || null;

  ui.showScreen('game');
  ui.setGameHeader(state.roomId, room.round || 1);

  // New round → reset per-round bookkeeping.
  if (state.round !== room.round) {
    state.round = room.round;
    state.boardKey = null;
    state.seenCalls = null;
    state.shownWinKey = null;
    state.verifiedKey = null;
    stopAutoCall();
    ui.hideWinner();
  }

  /* ---- My board ---- */
  let marked = null;
  if (me && me.board) {
    ui.showSpectator(false);
    const key = `${room.round}:${me.board.join(',')}`;
    if (state.boardKey !== key) { ui.buildBoard(me.board); state.boardKey = key; }

    marked = G.effectiveMarks(me.board, calledSet, me.marks, state.autoMark);
    const myWinLine = winner && winner.uid === state.uid ? winner.line : null;
    ui.updateBoard(me.board, marked, calledSet, state.autoMark, myWinLine);

    const toGo = G.minToGo(marked);
    if (winner) ui.setBoardStatus(winner.uid === state.uid ? '🏆 You got BINGO!' : 'Game over');
    else if (!calls.length) ui.setBoardStatus('Waiting for the first number…');
    else if (toGo === 1) ui.setBoardStatus('🔥 One number away from Bingo!', true);
    else ui.setBoardStatus(`${toGo} more cells to complete a line`);
  } else {
    ui.showSpectator(true);
  }

  /* ---- Called numbers ---- */
  ui.renderBall(latest, calls.length);
  ui.renderHistory(calls);
  ui.updateTracker(calledSet, latest);
  if (state.seenCalls !== null && calls.length > state.seenCalls && latest) {
    ui.animateBall();
    sound.call();
    sound.speak(`${G.letterFor(latest)} ${latest}`);
  }
  state.seenCalls = calls.length;

  /* ---- Players ---- */
  ui.renderGamePlayers({
    rows: players.map((p) => ({ ...p, away: p.board ? G.distanceToBingo(p.board, calledSet) : null })),
    hostId: room.hostId,
    uid: state.uid,
    winnerUid: winner?.uid || null,
  });

  /* ---- Host controls ---- */
  const canCall = !winner && calls.length < G.TOTAL_NUMBERS;
  ui.setHostControls({ isHost, canCall, calling: state.calling });
  if (!isHost || !canCall) stopAutoCall();

  /* ---- Win detection (me) ---- */
  if (!winner && marked && !state.claiming && Date.now() > state.claimBlockedUntil) {
    const line = G.findWinningLine(marked);
    if (line) claimBingo(line);
  }

  /* ---- Winner overlay ---- */
  if (winner) {
    const key = `${room.round}:${winner.uid}`;
    if (state.shownWinKey !== key) {
      state.shownWinKey = key;
      ui.showWinner({
        winnerName: winner.name,
        isMe: winner.uid === state.uid,
        detail: `Completed ${G.lineLabel(winner.line)} after ${calls.length} numbers.`,
      });
      sound.win();
    }
    ui.setWinnerControls(isHost);
  } else {
    ui.hideWinner();
  }
}

/* ------------------------------------------------------------------ */
/* Game actions                                                        */
/* ------------------------------------------------------------------ */

async function claimBingo(line) {
  state.claiming = true;
  try {
    // The host verifies the line and accepts only the first valid claim.
    await db.claimWin(state.roomId, state.name, line);
  } catch (err) {
    state.claimBlockedUntil = Date.now() + 4000; // avoid a retry loop
    ui.toast(friendly(err), 'error');
  } finally {
    state.claiming = false;
  }
}

async function onCallNumber() {
  if (state.calling) return;
  state.calling = true;
  try {
    const n = await db.callNumber(state.roomId);
    if (n === null && (state.room && callsOf(state.room).length >= G.TOTAL_NUMBERS)) {
      ui.toast('All 75 numbers have been called.');
    }
  } catch (err) {
    sound.error();
    ui.toast(friendly(err), 'error');
    stopAutoCall();
  } finally {
    state.calling = false;
    if (state.room) renderGame(state.room, playersOf(state.room));
  }
}

function startAutoCall() {
  stopAutoCall(false);
  const seconds = Number($('auto-speed').value) || 5;
  ui.setAutoCallChecked(true);
  state.autoTimer = setInterval(onCallNumber, seconds * 1000);
  onCallNumber();
}

function stopAutoCall(updateToggle = true) {
  if (state.autoTimer) clearInterval(state.autoTimer);
  state.autoTimer = null;
  if (updateToggle) ui.setAutoCallChecked(false);
}

async function onStartGame() {
  const { room } = state;
  if (!room || room.hostId !== state.uid) return;
  const players = playersOf(room);
  if (players.length < G.SETTINGS.MIN_PLAYERS) {
    ui.toast(`You need at least ${G.SETTINGS.MIN_PLAYERS} players to start.`, 'error');
    return;
  }
  const btn = $('btn-start');
  ui.setBusy(btn, true);
  try {
    await db.startGame(state.roomId, room.round, players.map((p) => p.uid));
  } catch (err) {
    ui.toast(friendly(err), 'error');
  } finally {
    ui.setBusy(btn, false);
  }
}

async function onNewGame() {
  const { room } = state;
  if (!room || room.hostId !== state.uid) return;
  const btn = $('btn-new-game');
  ui.setBusy(btn, true);
  try {
    await db.resetToLobby(state.roomId, playersOf(room).map((p) => p.uid));
  } catch (err) {
    ui.toast(friendly(err), 'error');
  } finally {
    ui.setBusy(btn, false);
  }
}

/** Player clicked a cell on their card. */
async function onCellClick(index) {
  const room = state.room;
  const me = room && playersOf(room).find((p) => p.uid === state.uid);
  if (!me || !me.board || room.winner || index === G.FREE_INDEX) return;

  const calledSet = new Set(callsOf(room));
  const number = me.board[index];

  // Rule: a number that has not been called cannot be marked.
  if (!calledSet.has(number)) {
    sound.error();
    ui.shakeCell(index);
    ui.toast('That number has not been called yet.', 'error', 1800);
    return;
  }
  if (state.autoMark) return; // already marked automatically

  sound.mark();
  try {
    await db.setMark(state.roomId, index, !me.marks[index]);
  } catch (err) {
    ui.toast(friendly(err), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Clipboard                                                           */
/* ------------------------------------------------------------------ */

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback for older browsers / non-secure contexts.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  ui.toast(okMessage, 'success', 2000);
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                        */
/* ------------------------------------------------------------------ */

function wireEvents() {
  // Browsers only allow audio after a user gesture.
  document.addEventListener('pointerdown', () => sound.unlock(), { once: true });

  $('btn-sound').addEventListener('click', () => {
    ui.setSoundIcon(sound.toggle());
    sound.click();
  });

  $('btn-create').addEventListener('click', () => { sound.click(); onCreate(); });
  $('btn-join').addEventListener('click', () => { sound.click(); onJoin(); });
  $('player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') ($('room-code-input').value ? onJoin() : onCreate()); });
  $('room-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') onJoin(); });
  $('room-code-input').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });

  $('btn-copy-code').addEventListener('click', () => copyText(state.roomId, 'Room ID copied!'));
  $('btn-copy-link').addEventListener('click', () => {
    copyText(`${location.origin}${location.pathname}?room=${state.roomId}`, 'Invite link copied!');
  });

  $('btn-start').addEventListener('click', () => { sound.click(); onStartGame(); });
  $('btn-leave-lobby').addEventListener('click', () => leaveRoom());
  $('btn-leave-game').addEventListener('click', () => {
    if (confirm('Leave the game? You can rejoin later with the same Room ID.')) leaveRoom();
  });
  $('btn-leave-win').addEventListener('click', () => leaveRoom());
  $('btn-new-game').addEventListener('click', onNewGame);

  $('btn-call').addEventListener('click', onCallNumber);
  $('toggle-autocall').addEventListener('change', (e) => (e.target.checked ? startAutoCall() : stopAutoCall()));
  $('auto-speed').addEventListener('change', () => { if ($('toggle-autocall').checked) startAutoCall(); });

  $('toggle-auto').addEventListener('change', (e) => {
    state.autoMark = e.target.checked;
    save(AUTO_MARK_KEY, state.autoMark ? '1' : '0');
    if (state.room?.status === 'playing') renderGame(state.room, playersOf(state.room));
  });

  // One delegated listener for all 25 cells.
  $('board').addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) onCellClick(Number(cell.dataset.index));
  });
}

boot();
