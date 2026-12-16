/**
 * ui.js — All DOM rendering. No networking, no game rules.
 * main.js decides *what* to show; this file decides *how* it looks.
 */

import { COLUMNS, FREE_INDEX, TOTAL_NUMBERS, RANGES, letterFor, columnFor } from './game.js';

const $ = (id) => document.getElementById(id);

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
/* Lobby                                                               */
/* ------------------------------------------------------------------ */

function playerRow(p, { hostId, uid, extra = '', winnerUid = null }) {
  const initial = esc([...p.name][0] || '?').toUpperCase();
  return `
    <li class="player-item ${p.connected ? '' : 'offline'} ${winnerUid === p.uid ? 'winner' : ''}">
      <span class="avatar" style="--h:${hue(p.uid)}" aria-hidden="true">${initial}</span>
      <span class="pname">${esc(p.name)}</span>
      ${p.uid === hostId ? '<span class="tag host">HOST</span>' : ''}
      ${p.uid === uid ? '<span class="tag you">YOU</span>' : ''}
      ${extra}
      <span class="dot ${p.connected ? 'on' : ''}" title="${p.connected ? 'Online' : 'Offline'}"></span>
    </li>`;
}

export function renderLobby({ roomId, players, hostId, uid, minPlayers }) {
  const isHost = hostId === uid;
  const enough = players.length >= minPlayers;

  $('lobby-room-id').textContent = roomId;
  $('lobby-count').textContent = `${players.length} player${players.length === 1 ? '' : 's'}`;
  $('lobby-players').innerHTML = players.map((p) => playerRow(p, { hostId, uid })).join('');

  $('btn-start').hidden = !isHost;
  $('btn-start').disabled = !enough;
  $('lobby-hint').textContent = isHost
    ? (enough ? 'Everyone in? Start the game. Keep this tab open: you are hosting the game.' : `Waiting for at least ${minPlayers} players to join…`)
    : 'Waiting for the host to start the game…';
}

/* ------------------------------------------------------------------ */
/* Game: header, ball, history, tracker                                */
/* ------------------------------------------------------------------ */

export function setGameHeader(roomId, round) {
  $('game-room-id').textContent = roomId;
  $('game-round').textContent = `Round ${round}`;
}

export function renderBall(latest, count) {
  const ball = $('current-ball');
  ball.classList.toggle('empty', latest == null);
  ball.dataset.col = latest == null ? 0 : columnFor(latest);
  $('ball-letter').textContent = latest == null ? '–' : letterFor(latest);
  $('ball-number').textContent = latest == null ? '?' : latest;
  $('call-count').textContent = count;
}

export function animateBall() {
  const ball = $('current-ball');
  ball.classList.remove('drop');
  void ball.offsetWidth; // restart the CSS animation
  ball.classList.add('drop');
}

export function renderHistory(calls) {
  const box = $('history-list');
  if (!calls.length) {
    box.innerHTML = '<span class="none">No numbers called yet.</span>';
    return;
  }
  // Newest first. The very latest is highlighted.
  box.innerHTML = calls.slice().reverse().map((n, i) =>
    `<span class="chip ${i === 0 ? 'latest' : ''}" data-col="${columnFor(n)}">${letterFor(n)}${n}</span>`).join('');
}

/** Builds the static 75-number board (B I N G O rows × 15 numbers). */
export function buildTracker() {
  $('tracker').innerHTML = RANGES.map(([lo, hi], col) => {
    let cells = '';
    for (let n = lo; n <= hi; n++) cells += `<span class="tcell" data-n="${n}">${n}</span>`;
    return `<div class="tracker-row" data-col="${col}"><b>${COLUMNS[col]}</b>${cells}</div>`;
  }).join('');
}

export function updateTracker(calledSet, latest) {
  $('tracker').querySelectorAll('.tcell').forEach((c) => {
    const n = Number(c.dataset.n);
    c.classList.toggle('called', calledSet.has(n));
    c.classList.toggle('latest', n === latest);
  });
}

/* ------------------------------------------------------------------ */
/* Game: my board                                                      */
/* ------------------------------------------------------------------ */

export function buildBoard(board) {
  const el = $('board');
  el.innerHTML = '';
  board.forEach((n, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `cell${i === FREE_INDEX ? ' free' : ''}`;
    b.dataset.index = i;
    b.dataset.col = i % 5;
    b.setAttribute('role', 'gridcell');
    b.setAttribute('aria-label', i === FREE_INDEX ? 'Free space' : `${letterFor(n)} ${n}`);
    b.innerHTML = i === FREE_INDEX ? '<span>FREE</span>' : `<span>${n}</span>`;
    el.appendChild(b);
  });
}

export function updateBoard(board, marked, calledSet, autoMark, winLine) {
  const cells = $('board').children;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const isMarked = marked[i];
    c.classList.toggle('marked', isMarked);
    c.classList.toggle('ready', !isMarked && !autoMark && i !== FREE_INDEX && calledSet.has(board[i]));
    c.classList.toggle('win', !!winLine && winLine.includes(i));
    c.setAttribute('aria-pressed', String(isMarked));
  }
}

export function shakeCell(index) {
  const c = $('board').children[index];
  if (!c) return;
  c.classList.remove('shake');
  void c.offsetWidth;
  c.classList.add('shake');
}

export function setBoardStatus(text, hot = false) {
  const el = $('board-status');
  el.textContent = text;
  el.classList.toggle('hot', hot);
}

export function showSpectator(isSpectator) {
  $('board-wrap').hidden = isSpectator;
  $('spectator-note').hidden = !isSpectator;
}

/* ------------------------------------------------------------------ */
/* Game: players & host controls                                       */
/* ------------------------------------------------------------------ */

export function renderGamePlayers({ rows, hostId, uid, winnerUid }) {
  $('game-count').textContent = rows.length;
  $('game-players').innerHTML = rows.map((r) => {
    let extra = '';
    if (r.away !== null) {
      extra = r.away === 0
        ? '<span class="away hot">BINGO!</span>'
        : `<span class="away ${r.away <= 1 ? 'hot' : ''}">${r.away} to go</span>`;
    }
    return playerRow(r, { hostId, uid, extra, winnerUid });
  }).join('');
}

export function setHostControls({ isHost, canCall, calling }) {
  $('host-controls').hidden = !isHost;
  $('guest-note').hidden = isHost;
  const btn = $('btn-call');
  btn.disabled = !canCall || calling;
  btn.textContent = canCall ? '🎱 Call next number' : 'No more calls';
}

export function setAutoCallChecked(on) {
  $('toggle-autocall').checked = on;
}

/* ------------------------------------------------------------------ */
/* Winner overlay + confetti                                           */
/* ------------------------------------------------------------------ */

let confettiRaf = null;

export function showWinner({ winnerName, isMe, detail }) {
  $('win-title').textContent = isMe ? '🎉 BINGO! You won!' : '🎉 BINGO!';
  $('win-name').textContent = isMe ? 'Congratulations!' : `${winnerName} wins!`;
  $('win-detail').textContent = detail;
  $('win-overlay').hidden = false;
  startConfetti();
}

export function setWinnerControls(isHost) {
  $('btn-new-game').hidden = !isHost;
  $('win-wait').hidden = isHost;
}

export function hideWinner() {
  $('win-overlay').hidden = true;
  stopConfetti();
}

function startConfetti() {
  stopConfetti();
  const canvas = $('confetti');
  const ctx = canvas.getContext('2d');
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  resize();
  const colors = ['#3b82f6', '#ef4444', '#f59e0b', '#22c55e', '#a855f7', '#ffd166', '#ff6b9d'];
  const pieces = Array.from({ length: 140 }, () => ({
    x: Math.random() * canvas.width,
    y: -Math.random() * canvas.height,
    w: 6 + Math.random() * 8,
    h: 8 + Math.random() * 10,
    vy: 2 + Math.random() * 4,
    vx: -1.5 + Math.random() * 3,
    rot: Math.random() * Math.PI,
    vr: -0.2 + Math.random() * 0.4,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));
  const start = performance.now();
  const frame = (now) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of pieces) {
      p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      if (p.y > canvas.height + 20 && now - start < 6000) { p.y = -20; p.x = Math.random() * canvas.width; }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    // Keep going for ~9s, then stop on its own.
    if (now - start < 9000) confettiRaf = requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  confettiRaf = requestAnimationFrame(frame);
}

function stopConfetti() {
  if (confettiRaf) cancelAnimationFrame(confettiRaf);
  confettiRaf = null;
}

export { TOTAL_NUMBERS };
