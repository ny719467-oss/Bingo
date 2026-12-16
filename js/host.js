/**
 * host.js — The game "server", running inside the HOST's browser.
 *
 * There is no backend: whoever creates a room runs this class, and every other
 * player talks to it over a WebRTC data channel (see db.js). It is the single
 * source of truth: boards are dealt here, numbers are called here, wins are verified here.
 *
 * It knows nothing about the network. A "session" is just { uid, send(obj) }.
 */

import * as G from './game.js';

class Fail extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
const validUid = (s) => typeof s === 'string' && /^[\w-]{8,64}$/.test(s);
const LOBBY_GRACE_MS = 30_000; // how long an offline player is kept in the lobby

export class HostRoom {
  constructor(id, hostUid, hostName) {
    this.id = id;
    this.hostId = hostUid;
    this.status = 'lobby';          // 'lobby' | 'playing'
    this.round = 0;
    this.calls = [];
    this.winner = null;
    this.players = new Map();       // uid → { name, joinedAt, conns:Set, board, marks, offlineSince }
    this.sessions = new Set();
    this.closed = false;
    this.addPlayer(hostUid, hostName);
    this.timer = setInterval(() => this.sweep(), 5000);
  }

  /* ---------- sessions ---------- */

  /** Registers a new link to a client. `send` delivers an object to that client. */
  openSession(send) {
    const s = { uid: null, send };
    this.sessions.add(s);
    return s;
  }

  /** Seats the host's own (in-process) session on the host player. */
  seatHost(session) {
    session.uid = this.hostId;
    this.attach(session, this.players.get(this.hostId));
  }

  closeSession(s) {
    this.sessions.delete(s);
    if (this.closed || !s.uid) return;
    const p = this.players.get(s.uid);
    if (!p) return;
    p.conns.delete(s);
    if (p.conns.size === 0) p.offlineSince = Date.now();
    this.broadcast();
  }

  attach(s, p) {
    p.conns.add(s);
    p.offlineSince = null;
  }

  /* ---------- state out ---------- */

  snapshot() {
    const players = {};
    for (const [uid, p] of this.players) {
      players[uid] = { name: p.name, joinedAt: p.joinedAt, connected: p.conns.size > 0, board: p.board, marks: p.marks };
    }
    return {
      id: this.id, hostId: this.hostId, status: this.status, round: this.round,
      calls: this.calls, winner: this.winner, players,
    };
  }

  broadcast() {
    if (this.closed) return;
    const msg = { t: 'room', roomId: this.id, room: this.snapshot() };
    for (const p of this.players.values()) for (const s of p.conns) s.send(msg);
  }

  addPlayer(uid, name) {
    const p = { name, joinedAt: Date.now(), conns: new Set(), board: null, marks: {}, offlineSince: null };
    this.players.set(uid, p);
    return p;
  }

  /** Host closed the room: tell everyone, then stop. */
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const s of this.sessions) s.send({ t: 'room', roomId: this.id, room: null });
    this.sessions.clear();
  }

  /** Every 5 s: drop players who stayed offline in the lobby. */
  sweep() {
    if (this.status !== 'lobby') return;
    const now = Date.now();
    let changed = false;
    for (const [uid, p] of this.players) {
      if (uid !== this.hostId && p.conns.size === 0 && p.offlineSince && now - p.offlineSince > LOBBY_GRACE_MS) {
        this.players.delete(uid);
        changed = true;
      }
    }
    if (changed) this.broadcast();
  }

  /* ---------- requests in ---------- */

  handle(s, m) {
    const reply = (obj) => s.send({ t: 'ack', rid: m.rid, ...obj });
    try {
      if (this.closed) throw new Fail('ROOM_NOT_FOUND', 'This room has closed.');
      if (m.t === 'hello') {
        if (!validUid(m.uid)) throw new Fail('BAD_UID', 'Invalid player ID.');
        s.uid = m.uid;
        reply({ ok: true, data: {} });
        return;
      }
      if (!s.uid) throw new Fail('NO_HELLO', 'Not identified.');

      // The host leaving closes the whole room.
      if (m.t === 'leave' && s.uid === this.hostId) {
        reply({ ok: true, data: {} });
        this.close();
        return;
      }
      const fn = this.handlers[m.t];
      if (!fn) throw new Fail('UNKNOWN', 'Unknown request.');
      reply({ ok: true, data: fn.call(this, s, m) });
    } catch (e) {
      if (e instanceof Fail) reply({ ok: false, error: { code: e.code, message: e.message } });
      else { console.error(e); reply({ ok: false, error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } }); }
    }
  }

  me(s) {
    const p = this.players.get(s.uid);
    if (!p) throw new Fail('NOT_IN_ROOM', 'You are not in this room.');
    return p;
  }

  requireHost(s) {
    if (this.hostId !== s.uid) throw new Fail('NOT_HOST', 'Only the host can do that.');
  }

  get handlers() {
    return {
      join(s, m) {
        const name = cleanName(m.name);
        if (!name) throw new Fail('BAD_NAME', 'Please enter your name.');
        if (String(m.roomId || '').toUpperCase() !== this.id) throw new Fail('ROOM_NOT_FOUND', 'Room not found. Check the Room ID and try again.');
        let p = this.players.get(s.uid);
        if (!p) {
          if (this.status !== 'lobby') throw new Fail('IN_PROGRESS', 'That game has already started. Ask the host for a new round.');
          if (this.players.size >= G.SETTINGS.MAX_PLAYERS) throw new Fail('ROOM_FULL', `This room is full (${G.SETTINGS.MAX_PLAYERS} players max).`);
          p = this.addPlayer(s.uid, name);
        } else {
          p.name = name;
        }
        this.attach(s, p);
        this.broadcast();
        return { roomId: this.id, room: this.snapshot() };
      },

      leave(s) {
        const p = this.players.get(s.uid);
        if (!p) return {};
        p.conns.delete(s);
        if (this.status === 'lobby') this.players.delete(s.uid); // mid-game they stay on the roster
        else if (p.conns.size === 0) p.offlineSince = Date.now();
        this.broadcast();
        return {};
      },

      start(s) {
        this.requireHost(s);
        if (this.status !== 'lobby') throw new Fail('BAD_STATE', 'The game has already started.');
        if (this.players.size < G.SETTINGS.MIN_PLAYERS) {
          throw new Fail('NOT_ENOUGH', `You need at least ${G.SETTINGS.MIN_PLAYERS} players to start.`);
        }
        this.status = 'playing';
        this.round += 1;
        this.calls = [];
        this.winner = null;
        for (const p of this.players.values()) { p.board = G.generateBoard(); p.marks = {}; }
        this.broadcast();
        return {};
      },

      call(s) {
        this.requireHost(s);
        if (this.status !== 'playing') throw new Fail('BAD_STATE', 'The game is not running.');
        if (this.winner) throw new Fail('BAD_STATE', 'The game is over.');
        if (this.calls.length >= G.TOTAL_NUMBERS) return { number: null };
        const taken = new Set(this.calls);
        const remaining = [];
        for (let n = 1; n <= G.TOTAL_NUMBERS; n++) if (!taken.has(n)) remaining.push(n);
        const number = remaining[G.randInt(remaining.length)];
        this.calls.push(number); // single-threaded: duplicates are impossible
        this.broadcast();
        return { number };
      },

      mark(s, m) {
        const p = this.me(s);
        const i = Number(m.index);
        if (this.status !== 'playing' || this.winner || !p.board) return {};
        if (!Number.isInteger(i) || i < 0 || i > 24 || i === G.FREE_INDEX) return {};
        if (!this.calls.includes(p.board[i])) throw new Fail('NOT_CALLED', 'That number has not been called yet.');
        if (m.on) p.marks[i] = true; else delete p.marks[i];
        this.broadcast();
        return {};
      },

      claim(s, m) {
        const p = this.me(s);
        if (this.status !== 'playing' || !p.board) throw new Fail('BAD_STATE', 'No game running.');
        if (this.winner) return { won: false }; // someone was first
        const line = Array.isArray(m.line) ? m.line.map(Number) : null;
        // Independent check: a real line, every cell FREE or actually called.
        if (!G.verifyLine(p.board, new Set(this.calls), line)) throw new Fail('INVALID_BINGO', 'That is not a valid Bingo.');
        this.winner = { uid: s.uid, name: p.name, line, at: Date.now() };
        this.broadcast();
        return { won: true };
      },

      newgame(s) {
        this.requireHost(s);
        this.status = 'lobby';
        this.calls = [];
        this.winner = null;
        for (const p of this.players.values()) { p.board = null; p.marks = {}; }
        for (const [uid, p] of this.players) if (uid !== this.hostId && p.conns.size === 0) this.players.delete(uid);
        this.broadcast();
        return {};
      },
    };
  }
}
