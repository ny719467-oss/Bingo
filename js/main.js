/**
 * main.js — App controller.
 *
 * Flow:  home → (create | join) → lobby (fill card + Ready) → game (turns) → results → lobby
 *
 * The room snapshot (owned by the host) is the single source of truth. Every change
 * is applied by the host; every client re-renders from the same snapshot, so all
 * players always see the same picks, turns and standings.
 */

import * as db from './db.js';
import * as G from './game.js';
import * as ui from './ui.js';
import { sound } from './sound.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'bingo.session';
const NAME_KEY = 'bingo.name';
const ordinal = (n) => ['1st', '2nd', '3rd'][n - 1] || `${n}th`;
const emptyDraft = () => Array(G.CELLS).fill(0);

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

  draft: emptyDraft(),   // the card being filled in the lobby (0 = empty square)
  draftKey: null,

  round: null,
  boardKey: null,
  seenCalls: null,       // null = "first render of this round" (don't animate)
  prevTurn: null,
  lastPickText: null,
  shownResultKey: null,
  picking: false,
  viewUid: null,         // whose card is shown in the centre (null = mine)
  rankSeen: null,        // how many finishers we have already celebrated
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

/** Snapshots may give arrays or objects; normalise a card to a 25-length array or null. */
function toBoard(raw) {
  if (!raw) return null;
  return Array.from({ length: G.CELLS }, (_, i) => Number(raw[i] ?? 0));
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
      ready: p.ready === true,
      lines: p.lines || 0,
      board: toBoard(p.board),
    }))
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

const callsOf = (room) => (room.calls ? Object.values(room.calls) : []);
const arr = (v) => (v ? Object.values(v) : []);

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  ui.setSoundIcon(sound.isMuted());
  ui.buildSetupBoard();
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
  db.watchConnection((online) => ui.setOffline(!online && !!state.roomId));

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
  const { roomId } = state;
  state.unsubRoom?.();
  state.stopPresence?.();
  state.unsubRoom = null;
  state.stopPresence = null;
  if (roomId) await db.leaveRoom(roomId);

  Object.assign(state, {
    roomId: null, room: null, round: null, boardKey: null, seenCalls: null,
    prevTurn: null, lastPickText: null, shownResultKey: null, draft: emptyDraft(), draftKey: null,
    viewUid: null, rankSeen: null,
  });
  drop(SESSION_KEY);
  history.replaceState(null, '', location.pathname);
  ui.hideResults();
  ui.setOffline(false);
  ui.showScreen('home');
  if (!silent) ui.toast('You left the room.');
}

/* ------------------------------------------------------------------ */
/* Rendering from the room snapshot                                    */
/* ------------------------------------------------------------------ */

function onRoomData(room) {
  if (!state.roomId) return;
  if (!room) {
    // The host closed the room (or became unreachable).
    leaveRoom({ silent: true });
    ui.toast('The host left, so this room has closed.', 'error');
    return;
  }
  state.room = room;

  const players = playersOf(room);
  if (!players.some((p) => p.uid === state.uid)) {
    leaveRoom({ silent: true });
    ui.toast('You are no longer in this room.', 'error');
    return;
  }

  if (room.status === 'lobby') renderLobby(room, players);
  else renderGame(room, players);
}

/* ---------- Lobby: fill the card, press Ready ---------- */

const draftStorageKey = (room) => `bingo.draft.${room.id}.${room.round}`;

function renderLobby(room, players) {
  ui.hideResults();
  state.round = null; // next game starts fresh
  ui.showScreen('lobby');

  const me = players.find((p) => p.uid === state.uid);

  // Load the saved draft once per round (survives a page refresh).
  const key = draftStorageKey(room);
  if (state.draftKey !== key) {
    state.draftKey = key;
    let saved = null;
    try { saved = JSON.parse(load(key)); } catch { /* ignore */ }
    state.draft = Array.isArray(saved) && saved.length === G.CELLS ? saved.map(Number) : emptyDraft();
  }
  if (me.ready && me.board) state.draft = me.board.slice(); // the locked card from the host

  ui.renderLobby({
    roomId: state.roomId,
    players,
    hostId: room.hostId,
    uid: state.uid,
    minPlayers: G.SETTINGS.MIN_PLAYERS,
  });
  ui.renderSetup({ draft: state.draft, ready: me.ready });
}

const saveDraft = () => state.room && save(draftStorageKey(state.room), JSON.stringify(state.draft));

function refreshSetup() {
  const room = state.room;
  const me = room && playersOf(room).find((p) => p.uid === state.uid);
  ui.renderSetup({ draft: state.draft, ready: !!me?.ready });
}

function myPlayer() {
  return state.room && playersOf(state.room).find((p) => p.uid === state.uid);
}

/** Tap a square: the next number (1, 2, 3 …) goes into it. */
function onSetupCell(i) {
  const me = myPlayer();
  if (!me || me.ready) return;
  const placed = state.draft.filter(Boolean).length;
  if (state.draft[i]) {
    if (state.draft[i] === placed) onUndo(); // tapping the latest number removes it
    else ui.toast('Use Undo to remove numbers, newest first.', 'info', 1800);
    return;
  }
  state.draft[i] = placed + 1;
  saveDraft();
  sound.mark();
  refreshSetup();
  ui.popCell(i);
}

function onUndo() {
  const me = myPlayer();
  if (!me || me.ready) return;
  const placed = state.draft.filter(Boolean).length;
  if (!placed) return;
  state.draft[state.draft.indexOf(placed)] = 0;
  saveDraft();
  sound.click();
  refreshSetup();
}

function onClear() {
  const me = myPlayer();
  if (!me || me.ready) return;
  state.draft = emptyDraft();
  saveDraft();
  sound.click();
  refreshSetup();
}

/** Fills the remaining empty squares with the remaining numbers in random order. */
function onAutoFill() {
  const me = myPlayer();
  if (!me || me.ready) return;
  const used = new Set(state.draft.filter(Boolean));
  const left = G.shuffle(Array.from({ length: G.MAX_NUMBER }, (_, k) => k + 1).filter((n) => !used.has(n)));
  state.draft = state.draft.map((n) => n || left.pop());
  saveDraft();
  sound.mark();
  refreshSetup();
}

/** "Ready to Go": sends the card to the host and locks it for good. */
async function onReadyToggle() {
  const me = myPlayer();
  if (!me || me.ready) return;
  if (state.draft.filter(Boolean).length !== G.CELLS) return;
  const btn = $('btn-ready');
  ui.setBusy(btn, true);
  try {
    await db.setReady(state.draft);
    sound.click();
  } catch (err) {
    sound.error();
    ui.toast(friendly(err), 'error');
  } finally {
    ui.setBusy(btn, false);
    refreshSetup();
  }
}

/* ---------- Game ---------- */

function renderGame(room, players) {
  const calls = callsOf(room);
  const calledSet = new Set(calls);
  const finished = room.status === 'finished';
  const isHost = room.hostId === state.uid;
  const byUid = new Map(players.map((p) => [p.uid, p]));
  const ranking = arr(room.ranking);
  const order = arr(room.order);
  const rankOf = (uid) => { const i = ranking.findIndex((r) => r.uid === uid); return i < 0 ? null : i + 1; };
  const myRank = rankOf(state.uid);
  const turnPlayer = room.turn ? byUid.get(room.turn) : null;
  const myTurn = !finished && room.turn === state.uid;

  ui.showScreen('game');
  ui.setGameHeader(state.roomId, room.round || 1);

  // New round → reset per-round bookkeeping.
  if (state.round !== room.round) {
    state.round = room.round;
    state.boardKey = null;
    state.seenCalls = null;
    state.prevTurn = null;
    state.lastPickText = null;
    state.shownResultKey = null;
    state.rankSeen = null;
    state.viewUid = null;
    ui.hideResults();
  }

  /* ---- Centre card: mine, or the player I tapped ---- */
  const viewUid = state.viewUid && byUid.get(state.viewUid)?.board ? state.viewUid : state.uid;
  const viewed = byUid.get(viewUid);
  if (viewed && viewed.board) {
    const key = `${room.round}:${viewUid}:${viewed.board.join(',')}`;
    if (state.boardKey !== key) { ui.buildBoard(viewed.board); state.boardKey = key; }
    const done = G.completedLines(viewed.board, calledSet);
    ui.updateBoard(viewed.board, calledSet, new Set(done.flat()), myTurn && viewUid === state.uid);
    ui.renderProgress(done.length);
    ui.setBoardOwner({ name: viewed.name, isMe: viewUid === state.uid });
  }

  /* ---- Turn bar ---- */
  let banner;
  if (finished) banner = '🏁 Game over!';
  else if (myTurn) banner = '🎯 Your turn! Tap a number on your card.';
  else if (myRank) banner = `🏅 You are ${ordinal(myRank)}! ${turnPlayer ? `${turnPlayer.name} is choosing…` : ''}`;
  else banner = turnPlayer ? `⏳ ${turnPlayer.name} is choosing a number…` : 'Waiting…';

  ui.renderTurnBar({
    entries: order.map((uid) => ({
      uid,
      name: byUid.get(uid)?.name || '?',
      isMe: uid === state.uid,
      current: uid === room.turn,
      rank: rankOf(uid),
    })),
    banner,
    myTurn,
  });
  ui.renderTopRanks(ranking.filter((r) => r.completed));

  /* ---- Hint under the card + host-only skip button ---- */
  ui.setBoardHint(
    finished ? '' : myTurn ? (viewUid === state.uid ? '👆 Tap any number on your card that is not picked yet.' : 'Tap "Back to my card" to make your pick.') : 'Wait for your turn.',
    myTurn && !finished,
  );
  ui.setRandomPick({
    visible: isHost && !finished && !!turnPlayer,
    label: turnPlayer ? `🎲 Skip ${turnPlayer.name}'s turn` : null,
  });

  /* ---- New pick: sound + message + turn alert ---- */
  const lp = room.lastPick;
  if (state.seenCalls !== null && calls.length > state.seenCalls && lp) {
    sound.call();
    sound.speak(String(lp.number));
  }
  const text = lp ? `${lp.uid === state.uid ? 'You' : lp.name} picked ${lp.number}` : 'Waiting for the first pick…';
  if (text !== state.lastPickText) { ui.renderLastPick(text); state.lastPickText = text; }
  state.seenCalls = calls.length;

  if (myTurn && state.prevTurn !== state.uid && state.prevTurn !== null) {
    ui.toast('It is your turn: pick a number!', 'success', 2500);
    sound.join();
  }
  state.prevTurn = room.turn || '';

  /* ---- Someone just reached 5 lines: announce their position ---- */
  const finishers = ranking.filter((r) => r.completed);
  if (state.rankSeen !== null && !finished) {
    finishers.slice(state.rankSeen).forEach((r) => {
      const pos = ranking.indexOf(r) + 1;
      if (r.uid === state.uid) {
        ui.showCheer(`🎉 Congratulations! You are ${ordinal(pos)}!`);
        sound.win();
      } else {
        ui.toast(`${['🥇', '🥈', '🥉'][pos - 1] || '🏅'} ${r.name} completed 5 lines and is ${ordinal(pos)}!`, 'success', 4000);
      }
    });
  }
  state.rankSeen = finishers.length;

  /* ---- History + standings ---- */
  ui.renderHistory(calls);
  const rows = players
    .map((p) => ({ ...p, rank: rankOf(p.uid), selected: p.uid === viewUid }))
    .sort((a, b) => (a.rank && b.rank ? a.rank - b.rank : a.rank ? -1 : b.rank ? 1 : b.lines - a.lines || a.joinedAt - b.joinedAt));
  ui.renderStandings({ rows, hostId: room.hostId, uid: state.uid });

  /* ---- Results ---- */
  if (finished) {
    const key = `${room.round}`;
    if (state.shownResultKey !== key) {
      state.shownResultKey = key;
      ui.showResults({
        standings: ranking,
        myRank,
        detail: `Decided after ${calls.length} picks. The first to complete 5 lines wins.`,
      });
      sound.win();
    }
    ui.setResultControls(isHost);
  } else {
    ui.hideResults();
  }
}

/* ------------------------------------------------------------------ */
/* Game actions                                                        */
/* ------------------------------------------------------------------ */

async function onStartGame() {
  const btn = $('btn-start');
  ui.setBusy(btn, true);
  try {
    await db.startGame();
    sound.call();
  } catch (err) {
    sound.error();
    ui.toast(friendly(err), 'error');
  } finally {
    ui.setBusy(btn, false);
  }
}

/** Tapping a number on the card: picks it if it is my turn, my card and the number is still free. */
function onCardTap(n, index) {
  const room = state.room;
  if (!room || room.status !== 'playing') return;
  const called = new Set(callsOf(room));
  const viewingOther = state.viewUid && state.viewUid !== state.uid;
  if (viewingOther) { ui.toast('That is another player\'s card. Go back to your card to pick.', 'info', 2200); return; }
  if (called.has(n)) { sound.error(); ui.shakeCell(index); ui.toast('That number is already picked.', 'error', 1600); return; }
  if (room.turn !== state.uid) { sound.error(); ui.shakeCell(index); ui.toast('Wait for your turn.', 'error', 1600); return; }
  onPick(n);
}

/** The player whose turn it is picks a number. */
async function onPick(n) {
  if (state.picking) return;
  state.picking = true;
  try {
    await db.pickNumber(n);
  } catch (err) {
    sound.error();
    ui.toast(friendly(err), 'error', 2200);
  } finally {
    state.picking = false;
  }
}

async function onRandomPick() {
  try { await db.randomPick(); } catch (err) { ui.toast(friendly(err), 'error'); }
}

async function onNewGame() {
  const btn = $('btn-new-game');
  ui.setBusy(btn, true);
  try {
    await db.resetToLobby();
  } catch (err) {
    ui.toast(friendly(err), 'error');
  } finally {
    ui.setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ */
/* Clipboard                                                           */
/* ------------------------------------------------------------------ */

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea'); // fallback for older browsers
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
  document.addEventListener('pointerdown', () => sound.unlock(), { once: true }); // audio needs a gesture

  $('btn-sound').addEventListener('click', () => { ui.setSoundIcon(sound.toggle()); sound.click(); });

  // Home
  $('btn-create').addEventListener('click', () => { sound.click(); onCreate(); });
  $('btn-join').addEventListener('click', () => { sound.click(); onJoin(); });
  $('player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') ($('room-code-input').value ? onJoin() : onCreate()); });
  $('room-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') onJoin(); });
  $('room-code-input').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });

  // Lobby
  $('setup-board').addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) onSetupCell(Number(cell.dataset.index));
  });
  $('btn-undo').addEventListener('click', onUndo);
  $('btn-clear').addEventListener('click', onClear);
  $('btn-autofill').addEventListener('click', onAutoFill);
  $('btn-ready').addEventListener('click', onReadyToggle);
  $('btn-copy-code').addEventListener('click', () => copyText(state.roomId, 'Room ID copied!'));
  $('btn-copy-link').addEventListener('click', () => {
    copyText(`${location.origin}${location.pathname}?room=${state.roomId}`, 'Invite link copied!');
  });
  $('btn-start').addEventListener('click', onStartGame);
  $('btn-leave-lobby').addEventListener('click', () => leaveRoom());

  // Game
  // Game: on your turn, tap a number on your own card to pick it.
  $('board').addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) onCardTap(Number(cell.dataset.n), Number(cell.dataset.index));
  });
  $('btn-random-pick').addEventListener('click', onRandomPick);
  $('game-players').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-uid]');
    if (!li || !state.room) return;
    state.viewUid = li.dataset.uid === state.uid ? null : li.dataset.uid; // tap again to go back
    renderGame(state.room, playersOf(state.room));
  });
  $('btn-my-card').addEventListener('click', () => {
    state.viewUid = null;
    if (state.room) renderGame(state.room, playersOf(state.room));
  });
  $('btn-leave-game').addEventListener('click', () => {
    if (confirm('Leave the game? You can rejoin later with the same Room ID.')) leaveRoom();
  });
  $('btn-leave-win').addEventListener('click', () => leaveRoom());
  $('btn-new-game').addEventListener('click', onNewGame);
}

boot();
