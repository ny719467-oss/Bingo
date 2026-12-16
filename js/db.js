/**
 * db.js — Networking layer. No server, no database, no login.
 *
 * How multiplayer works without a backend:
 *   • The HOST's browser runs the game (host.js).
 *   • Players connect straight to the host over WebRTC data channels, using the free
 *     public PeerJS signalling service only to introduce the browsers to each other.
 *   • The Room ID is the host's peer ID (prefixed), so joining = connecting to that ID.
 *   • Player identity = a random ID kept in localStorage.
 *
 * main.js talks to this file exactly as if it were a normal server API:
 *   requests  → {t, rid, ...}      answered by   {t:'ack', rid, ok, data|error}
 *   snapshots ← {t:'room', roomId, room}  pushed whenever anything changes
 */

import { HostRoom } from './host.js';
import { generateRoomId } from './game.js';

export class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const PREFIX = 'bingo-party-v1-';
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

/* ---------- Player identity ---------- */

const UID_KEY = 'bingo.uid';

function makeUid() {
  try { if (crypto.randomUUID) return crypto.randomUUID(); } catch { /* insecure context */ }
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let uid = null;
try { uid = localStorage.getItem(UID_KEY); } catch { /* ignore */ }
if (!uid || !/^[\w-]{8,64}$/.test(uid)) {
  uid = makeUid();
  try { localStorage.setItem(UID_KEY, uid); } catch { /* ignore */ }
}
export const currentUid = () => uid;

/* ---------- Module state ---------- */

let mode = null;            // 'host' | 'guest' | null
let peer = null;            // PeerJS Peer
let hostRoom = null;        // HostRoom (host only)
let loopSession = null;     // host's in-process link to its own HostRoom
let conn = null;            // DataConnection to the host (guest only)
let leaving = false;
let reconnecting = false;
let connectReject = null;   // rejects the in-flight guest connect on "peer-unavailable"

let seq = 0;
const pending = new Map();  // rid → { resolve, reject, timer }
const connListeners = new Set();

let currentRoom = null;     // { roomId, name } — used to re-join after a dropped link
let latestRoom = null;
let roomSub = null;         // { roomId, cb }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notifyConn = (online) => connListeners.forEach((cb) => cb(online));

/* ---------- Request / response plumbing ---------- */

const linkUp = () => (mode === 'host' ? !!hostRoom : !!(conn && conn.open));

function request(type, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!linkUp()) { reject(new AppError('OFFLINE', 'Not connected to the host. Reconnecting…')); return; }
    const rid = ++seq;
    const timer = setTimeout(() => {
      pending.delete(rid);
      reject(new AppError('TIMEOUT', 'The host took too long to respond. Please try again.'));
    }, 10000);
    pending.set(rid, { resolve, reject, timer });
    const msg = { t: type, rid, ...payload };
    if (mode === 'host') hostRoom.handle(loopSession, msg);
    else conn.send(msg);
  });
}

function rejectPending(err) {
  for (const [rid, p] of pending) { clearTimeout(p.timer); p.reject(err); pending.delete(rid); }
}

function setLatest(room) {
  latestRoom = room;
  if (roomSub && (!room || room.id === roomSub.roomId)) roomSub.cb(room);
}

/** Handles anything arriving from the host (or from the in-process HostRoom). */
function receive(m) {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ack') {
    const p = pending.get(m.rid);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(m.rid);
    if (m.ok) p.resolve(m.data);
    else p.reject(new AppError(m.error.code, m.error.message));
  } else if (m.t === 'room') {
    if (currentRoom && m.roomId === currentRoom.roomId) setLatest(m.room);
  }
}

/* ---------- PeerJS helpers ---------- */

/** Creates a Peer and waits until it is registered with the signalling service. */
function makePeer(id) {
  return new Promise((resolve, reject) => {
    if (!window.Peer) {
      reject(new AppError('NO_PEERJS', 'Could not load the connection library. Check your internet and refresh.'));
      return;
    }
    const opts = { config: { iceServers: ICE_SERVERS } };
    const p = id ? new window.Peer(id, opts) : new window.Peer(opts);
    const timer = setTimeout(() => {
      p.destroy();
      reject(new AppError('NO_SIGNAL', 'Could not reach the connection service. Check your internet and try again.'));
    }, 15000);
    p.on('open', () => { clearTimeout(timer); resolve(p); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function destroyPeer() {
  try { peer?.destroy(); } catch { /* ignore */ }
  peer = null;
}

/** Opens a data channel from this (guest) browser to the host of `roomId`. */
async function openGuestConn(roomId) {
  if (!peer || peer.destroyed) {
    peer = await makePeer();
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable' && connectReject) {
        connectReject(new AppError('ROOM_NOT_FOUND', 'Room not found. Check the Room ID, and make sure the host still has the game open.'));
      }
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch { /* ignore */ } });
  } else if (peer.disconnected) {
    peer.reconnect();
    await sleep(800);
  }

  return new Promise((resolve, reject) => {
    const c = peer.connect(PREFIX + roomId, { reliable: true, serialization: 'json' });
    const timer = setTimeout(() => {
      connectReject = null;
      try { c.close(); } catch { /* ignore */ }
      reject(new AppError('HOST_UNREACHABLE', 'Could not reach the host. Check the Room ID, or ask the host to keep the page open.'));
    }, 15000);
    connectReject = (err) => { clearTimeout(timer); connectReject = null; reject(err); };
    c.on('open', () => {
      clearTimeout(timer);
      connectReject = null;
      conn = c;
      c.on('data', receive);
      c.on('close', () => onGuestClosed(c));
      c.on('error', () => {});
      resolve(c);
    });
  });
}

/** The link to the host dropped: try to get back in for ~30 s, then give up. */
function onGuestClosed(c) {
  if (c !== conn || leaving || !currentRoom) return;
  conn = null;
  rejectPending(new AppError('OFFLINE', 'Connection lost.'));
  notifyConn(false);
  reconnectLoop();
}

async function reconnectLoop() {
  if (reconnecting) return;
  reconnecting = true;
  for (let i = 0; i < 20 && currentRoom && !leaving; i++) {
    await sleep(1500);
    if (!currentRoom || leaving) break;
    try {
      await openGuestConn(currentRoom.roomId);
      await request('hello', { uid });
      const data = await request('join', currentRoom);
      setLatest(data.room);
      notifyConn(true);
      reconnecting = false;
      return;
    } catch (e) {
      if (e.code === 'IN_PROGRESS') break;
    }
  }
  reconnecting = false;
  if (currentRoom && !leaving) { currentRoom = null; setLatest(null); } // tells the UI the room is gone
}

/** Host side: a player opened a channel to us. */
function acceptGuest(c) {
  if (!hostRoom) { c.close(); return; }
  const s = hostRoom.openSession((obj) => { if (c.open) c.send(obj); });
  c.on('data', (m) => { if (m && typeof m === 'object' && typeof m.t === 'string' && hostRoom) hostRoom.handle(s, m); });
  c.on('close', () => hostRoom?.closeSession(s));
  c.on('error', () => {});
}

function cleanup() {
  leaving = true;
  try { conn?.close(); } catch { /* ignore */ }
  conn = null;
  destroyPeer();
  hostRoom = null;
  loopSession = null;
  mode = null;
  currentRoom = null;
  latestRoom = null;
  connectReject = null;
  leaving = false;
}

/* ---------- Public API (used by main.js) ---------- */

/** Nothing to connect until a room is created or joined. Resolves with the player ID. */
export async function connect() {
  return uid;
}

/** Calls cb(true/false) whenever the link to the host goes up or down. */
export function watchConnection(cb) {
  connListeners.add(cb);
  return () => connListeners.delete(cb);
}

/** Creates a room: this browser becomes the host (and the game server). */
export async function createRoom(name) {
  if (mode) cleanup();
  let lastErr = null;
  for (let i = 0; i < 6; i++) {
    const roomId = generateRoomId();
    try {
      peer = await makePeer(PREFIX + roomId);
    } catch (e) {
      lastErr = e;
      if (e.type === 'unavailable-id') continue; // someone else has that ID: try another
      destroyPeer();
      if (e instanceof AppError) throw e;
      throw new AppError('NO_SIGNAL', 'Could not reach the connection service. Check your internet and try again.');
    }
    mode = 'host';
    hostRoom = new HostRoom(roomId, uid, name);
    currentRoom = { roomId, name };
    loopSession = hostRoom.openSession((obj) => queueMicrotask(() => receive(obj)));
    hostRoom.seatHost(loopSession);
    latestRoom = hostRoom.snapshot();

    peer.on('connection', acceptGuest);
    peer.on('disconnected', () => { try { peer.reconnect(); } catch { /* ignore */ } });
    peer.on('error', () => {});
    notifyConn(true);
    return roomId;
  }
  throw lastErr instanceof AppError ? lastErr : new AppError('ID_FAILED', 'Could not allocate a room ID. Please try again.');
}

/** Joins a room by connecting to its host. */
export async function joinRoom(roomId, name) {
  if (mode === 'host' && currentRoom?.roomId === roomId) return; // already hosting this room
  if (mode) cleanup();
  mode = 'guest';
  try {
    await openGuestConn(roomId);
    await request('hello', { uid });
    const data = await request('join', { roomId, name });
    currentRoom = { roomId, name };
    latestRoom = data.room;
    notifyConn(true);
  } catch (err) {
    cleanup();
    if (err instanceof AppError) throw err;
    throw new AppError('NO_SIGNAL', 'Could not reach the connection service. Check your internet and try again.');
  }
}

/** Subscribes to snapshots of the room. Fires immediately with the latest one. */
export function subscribeRoom(roomId, onData) {
  roomSub = { roomId, cb: onData };
  if (latestRoom && latestRoom.id === roomId) onData(latestRoom);
  return () => { if (roomSub && roomSub.roomId === roomId) roomSub = null; };
}

/** Presence is automatic (the host sees the channel close). Kept for API symmetry. */
export function startPresence() {
  return () => {};
}

export async function leaveRoom() {
  leaving = true;
  try { await request('leave'); } catch { /* best effort */ }
  roomSub = null;
  cleanup();
}

/* ---------- Game actions ---------- */

/** Sends my finished 5x5 card (numbers 1-25 each once) and marks me ready. */
export const setReady = (board) => request('ready', { board });
export const setNotReady = () => request('unready');
export const startGame = () => request('start');
/** On my turn: pick a number 1-25 that has not been picked yet. */
export const pickNumber = (number) => request('pick', { number });
/** Host only: pick a random free number for whoever's turn it is. */
export const randomPick = () => request('randompick');
export const resetToLobby = () => request('newgame');
