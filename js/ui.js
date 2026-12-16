/**
 * ui.js — All DOM rendering. No networking, no game rules.
 * main.js decides *what* to show; this file decides *how* it looks.
 */

import { SIZE, CELLS, MAX_NUMBER, BINGO } from './game.js';

const $ = (id) => document.getElementById(id);
const colOf = (i) => i % SIZE; // column of a cell index → picks the colour

/** Escapes text before it is placed into innerHTML (player names are user input). */
export function esc(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** Stable colour for a player's avatar, derived from their uid. */
function hue(uid) {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) % 360;
  return h;
}

const ordinal = (n) => ['1st', '2nd', '3rd'][n - 1] || `${n}th`;
const MEDALS = ['🥇', '🥈', '🥉'];

/* ------------------------------------------------------------------ */
/* Screens, banners, toasts, buttons                                   */
/* ------------------------------------------------------------------ */

export function showScreen(name) {
  ['loading', 'home', 'lobby', 'game'].forEach((s) => { $(`screen-${s}`).hidden = s !== name; });
}

export function toast(message, type = 'info', ms = 3600) {
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = message;
  $('toasts').appendChild(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 260);
  }, ms);
}

export const setOffline = (offline) => { $('offline-banner').hidden = !offline; };

export function setBusy(btn, busy) {
  btn.classList.toggle('busy', busy);
  btn.disabled = busy;
}

export function setHomeError(message) {
  const el = $('home-error');
  el.textContent = message || '';
  el.hidden = !message;
}

export function setSoundIcon(muted) {
  $('btn-sound').textContent = muted ? '🔇' : '🔊';
}

/* ------------------------------------------------------------------ */
/* Players list (shared by lobby and game)                             */
/* ------------------------------------------------------------------ */

function playerRow(p, { hostId, uid, extra = '' }) {
  const initial = esc([...p.name][0] || '?').toUpperCase();
  return `
    <li class="player-item ${p.connected ? '' : 'offline'} ${p.rank === 1 ? 'winner' : ''} ${p.selected ? 'selected' : ''}" data-uid="${esc(p.uid)}">
      <span class="avatar" style="--h:${hue(p.uid)}" aria-hidden="true">${initial}</span>
      <span class="pname">${esc(p.name)}</span>
      ${p.uid === hostId ? '<span class="tag host">HOST</span>' : ''}
      ${p.uid === uid ? '<span class="tag you">YOU</span>' : ''}
      ${extra}
      <span class="dot ${p.connected ? 'on' : ''}" title="${p.connected ? 'Online' : 'Offline'}"></span>
    </li>`;
}

/* ------------------------------------------------------------------ */
/* Lobby: room info + players                                          */
/* ------------------------------------------------------------------ */

export function renderLobby({ roomId, players, hostId, uid, minPlayers }) {
  const isHost = hostId === uid;
  const readyCount = players.filter((p) => p.ready).length;
  const allReady = players.length > 0 && readyCount === players.length;
  const enough = players.length >= minPlayers;

  $('lobby-room-id').textContent = roomId;
  $('lobby-count').textContent = `${players.length} player${players.length === 1 ? '' : 's'}`;
  $('lobby-players').innerHTML = players.map((p) => playerRow(p, {
    hostId, uid,
    extra: `<span class="status ${p.ready ? 'ok' : ''}">${p.ready ? '✅ READY' : '✏️ Filling card'}</span>`,
  })).join('');

  const startBtn = $('btn-start');
  startBtn.hidden = !isHost;
  startBtn.disabled = !(allReady && enough);

  let hint;
  if (!enough) hint = `Waiting for at least ${minPlayers} players to join…`;
  else if (!allReady) hint = `${readyCount} of ${players.length} ready. Everyone must press Ready.`;
  else hint = isHost ? 'Everyone is ready! Start the game. Keep this tab open: you are hosting.' : 'Everyone is ready! Waiting for the host to start…';
  $('lobby-hint').textContent = hint;
}

/* ------------------------------------------------------------------ */
/* Lobby: the card the player fills in                                 */
/* ------------------------------------------------------------------ */

export function buildSetupBoard() {
  const el = $('setup-board');
  el.innerHTML = '';
  for (let i = 0; i < CELLS; i++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cell empty';
    b.dataset.index = i;
    b.dataset.col = colOf(i);
    b.setAttribute('role', 'gridcell');
    el.appendChild(b);
  }
}

/** draft: array of 25 (0 = empty). ready: card is locked in. */
export function renderSetup({ draft, ready }) {
  const placed = draft.filter(Boolean).length;
  const cells = $('setup-board').children;
  for (let i = 0; i < CELLS; i++) {
    const c = cells[i];
    const n = draft[i];
    c.textContent = n || '';
    c.classList.toggle('empty', !n);
    c.classList.toggle('filled', !!n);
    c.classList.toggle('last', n === placed && placed > 0 && !ready);
    c.classList.toggle('locked', ready);
    c.setAttribute('aria-label', n ? `Square ${i + 1}: number ${n}` : `Square ${i + 1}: empty`);
  }
  $('setup-progress').textContent = ready ? '✅ Card locked' : `${placed} / ${CELLS}`;
  $('btn-undo').disabled = ready || placed === 0;
  $('btn-clear').disabled = ready || placed === 0;
  $('btn-autofill').disabled = ready || placed === CELLS;
  const btn = $('btn-ready');
  btn.disabled = ready || placed !== CELLS;
  btn.textContent = ready ? '✅ READY — card locked' : (placed === CELLS ? '✅ Ready to Go' : `Fill ${CELLS - placed} more square${CELLS - placed === 1 ? '' : 's'}`);
  btn.classList.toggle('btn-primary', !ready);
  btn.classList.toggle('btn-ghost', ready);
}

export function popCell(index) {
  const c = $('setup-board').children[index];
  if (!c) return;
  c.classList.remove('pop');
  void c.offsetWidth;
  c.classList.add('pop');
}

/* ------------------------------------------------------------------ */
/* Game: header, turn bar                                              */
/* ------------------------------------------------------------------ */

export function setGameHeader(roomId, round) {
  $('game-room-id').textContent = roomId;
  $('game-round').textContent = `Round ${round}`;
}

/**
 * entries: [{ uid, name, isMe, current, rank|null }] in turn order.
 * banner: text; myTurn highlights the banner.
 */
export function renderTurnBar({ entries, banner, myTurn }) {
  const b = $('turn-banner');
  b.textContent = banner;
  b.classList.toggle('mine', myTurn);
  $('turn-order').innerHTML = entries.map((e, i) => `
    <li class="turn-chip ${e.current ? 'current' : ''} ${e.rank ? 'done' : ''} ${e.isMe ? 'me' : ''}">
      <span class="turn-no">${e.rank ? MEDALS[e.rank - 1] || e.rank : i + 1}</span>
      <span class="turn-name">${esc(e.name)}${e.isMe ? ' (you)' : ''}</span>
    </li>`).join('');
}

/** Top-3 strip: entries = completed finishers in order. */
export function renderTopRanks(entries) {
  $('top-ranks').innerHTML = [0, 1, 2].map((i) => {
    const e = entries[i];
    return `<li class="rank-slot ${e ? 'filled' : ''}"><span class="medal">${MEDALS[i]}</span><span class="rank-name">${e ? esc(e.name) : '—'}</span></li>`;
  }).join('');
}

/* ------------------------------------------------------------------ */
/* Game: the grid in the centre (mine, or another player's)            */
/* ------------------------------------------------------------------ */

/** Title above the centre grid; shows "Back to my card" when looking at someone else. */
export function setBoardOwner({ name, isMe }) {
  $('board-title').textContent = isMe ? 'Your card' : `${name}'s card`;
  $('btn-my-card').hidden = isMe;
}

/** A big celebratory banner + confetti burst (auto-hides). */
let cheerTimer = null;
export function showCheer(text) {
  const el = $('cheer');
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('in');
  void el.offsetWidth;
  el.classList.add('in');
  startConfetti(3500);
  clearTimeout(cheerTimer);
  cheerTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

export function buildBoard(board) {
  const el = $('board');
  el.innerHTML = '';
  board.forEach((n, i) => {
    const d = document.createElement('div');
    d.className = 'cell filled';
    d.dataset.col = colOf(i);
    d.setAttribute('role', 'gridcell');
    d.innerHTML = `<span>${n}</span>`;
    el.appendChild(d);
  });
}

/** Marks every picked number; gold-highlights cells that belong to a completed line. */
export function updateBoard(board, calledSet, lineCells) {
  const cells = $('board').children;
  for (let i = 0; i < cells.length; i++) {
    const marked = calledSet.has(board[i]);
    cells[i].classList.toggle('marked', marked);
    cells[i].classList.toggle('line', lineCells.has(i));
    cells[i].setAttribute('aria-label', `${board[i]}${marked ? ', picked' : ''}`);
  }
}

export function renderProgress(lineCount) {
  const letters = $('bingo-progress').children;
  for (let i = 0; i < letters.length; i++) letters[i].classList.toggle('lit', i < lineCount);
  $('lines-count').textContent = `${lineCount} line${lineCount === 1 ? '' : 's'}`;
}

export function renderLastPick(text) {
  const el = $('last-pick');
  el.textContent = text;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

/* ------------------------------------------------------------------ */
/* Game: number picker (left)                                          */
/* ------------------------------------------------------------------ */

/** 25 buttons laid out 5 per row, in numeric order. */
export function buildPicker() {
  let html = '';
  for (let n = 1; n <= MAX_NUMBER; n++) {
    html += `<button type="button" class="pick" data-n="${n}" data-col="${(n - 1) % SIZE}" aria-label="Pick ${n}">${n}</button>`;
  }
  $('picker-grid').innerHTML = html;
}

export function renderPicker({ calledSet, canPick, turnLabel, note }) {
  const turn = $('picker-turn');
  turn.textContent = turnLabel;
  turn.classList.toggle('mine', canPick);
  $('picker-note').textContent = note;
  $('picker-grid').querySelectorAll('.pick').forEach((b) => {
    const called = calledSet.has(Number(b.dataset.n));
    b.classList.toggle('called', called);
    b.disabled = called || !canPick;
  });
}

export function renderHistory(calls) {
  const box = $('history-list');
  if (!calls.length) { box.innerHTML = '<span class="none">No numbers picked yet.</span>'; return; }
  box.innerHTML = calls.slice().reverse().map((n, i) =>
    `<span class="chip ${i === 0 ? 'latest' : ''}" data-col="${(n - 1) % SIZE}">${n}</span>`).join('');
}

export function setRandomPick({ visible, label }) {
  const b = $('btn-random-pick');
  b.hidden = !visible;
  if (label) b.textContent = label;
}

/* ------------------------------------------------------------------ */
/* Game: standings                                                     */
/* ------------------------------------------------------------------ */

/** rows: [{ uid, name, connected, lines, rank|null }] already sorted. */
export function renderStandings({ rows, hostId, uid }) {
  $('game-count').textContent = rows.length;
  $('game-players').innerHTML = rows.map((r) => {
    const lit = Math.min(5, r.lines);
    const letters = BINGO.map((l, i) => `<i class="${i < lit ? 'lit' : ''}">${l}</i>`).join('');
    const rank = r.rank ? `<span class="rank">${MEDALS[r.rank - 1] || ordinal(r.rank)}</span>` : '';
    return playerRow(r, { hostId, uid, extra: `<span class="mini-bingo" title="${r.lines} lines">${letters}</span><span class="lines-num"><b>${r.lines}</b> line${r.lines === 1 ? '' : 's'}</span>${rank}` });
  }).join('');
}

/* ------------------------------------------------------------------ */
/* Results overlay + confetti                                          */
/* ------------------------------------------------------------------ */

let confettiRaf = null;

/** standings: [{ name, uid, lines, completed }] in final order. */
export function showResults({ standings, myRank, detail }) {
  $('win-title').textContent = myRank && myRank <= 3 ? `🎉 You finished ${ordinal(myRank)}!` : '🎉 Game over!';
  $('win-detail').textContent = detail;
  $('podium').innerHTML = standings.map((s, i) => `
    <li class="podium-row place-${i + 1}">
      <span class="medal">${MEDALS[i] || (s.completed ? i + 1 : '–')}</span>
      <span class="pname">${esc(s.name)}</span>
      <span class="away ${s.completed ? 'hot' : ''}">${s.completed ? `${s.lines} lines ✔` : `${s.lines} line${s.lines === 1 ? '' : 's'} · not ranked`}</span>
    </li>`).join('');
  $('win-overlay').hidden = false;
  startConfetti();
}

export function setResultControls(isHost) {
  $('btn-new-game').hidden = !isHost;
  $('win-wait').hidden = isHost;
}

export function hideResults() {
  $('win-overlay').hidden = true;
  stopConfetti();
}

function startConfetti(duration = 9000) {
  stopConfetti();
  const canvas = $('confetti');
  const ctx = canvas.getContext('2d');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const colors = ['#3b82f6', '#ef4444', '#f59e0b', '#22c55e', '#a855f7', '#ffd166', '#ff6b9d'];
  const pieces = Array.from({ length: 140 }, () => ({
    x: Math.random() * canvas.width, y: -Math.random() * canvas.height,
    w: 6 + Math.random() * 8, h: 8 + Math.random() * 10,
    vy: 2 + Math.random() * 4, vx: -1.5 + Math.random() * 3,
    rot: Math.random() * Math.PI, vr: -0.2 + Math.random() * 0.4,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const start = performance.now();
  const frame = (now) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of pieces) {
      p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      if (p.y > canvas.height + 20 && now - start < duration * 0.66) { p.y = -20; p.x = Math.random() * canvas.width; }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (now - start < duration) confettiRaf = requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  confettiRaf = requestAnimationFrame(frame);
}

function stopConfetti() {
  if (confettiRaf) cancelAnimationFrame(confettiRaf);
  confettiRaf = null;
}
