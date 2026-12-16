/**
 * host.js — The game "server", running inside the HOST's browser.
 *
 * There is no backend: whoever creates a room runs this class, and every other
 * player talks to it over a WebRTC data channel (see db.js). It is the single
 * source of truth: it checks cards, shuffles the turn order, validates picks and
 * decides the ranking.
 *
 * It knows nothing about the network. A "session" is just { uid, send(obj) }.
 *
 * status:  'lobby'    players fill their cards and press Ready
 *          'playing'  turn by turn number picking
 *          'finished' ranking decided
 */

import * as G from './game.js';

class Fail extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
const validUid = (s) => typeof s === 'string' && /^[\w-]{8,64}$/.test(s);
const LOBBY_GRACE_MS = 30_000; // how long an offline player is kept in the lobby
const TURN_GRACE_MS = 10_000;  // an offline player's turn is skipped after this long

export class HostRoom {
  constructor(id, hostUid, hostName) {
    this.id = id;
    this.hostId = hostUid;
    this.status = 'lobby';
    this.round = 0;
    this.calls = [];                // numbers picked so far, in order
    this.order = [];                // uids in (random) turn order
    this.turn = null;               // uid whose turn it is
    this.ranking = [];              // [{ uid, name, lines, completed }] 1st, 2nd, 3rd …
    this.lastPick = null;           // { uid, name, number }
    this.players = new Map();       // uid → { name, joinedAt, conns:Set, board, ready, offlineSince }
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

  addPlayer(uid, name) {
    const p = { name, joinedAt: Date.now(), conns: new Set(), board: null, ready: false, offlineSince: null };
    this.players.set(uid, p);
    return p;
  }

  /* ---------- state out ---------- */

  /** What one player is allowed to see. Other players' cards stay secret. */
  snapshot(forUid) {
    const called = new Set(this.calls);
    const players = {};
    for (const [uid, p] of this.players) {
      players[uid] = {
        name: p.name,
        joinedAt: p.joinedAt,
        connected: p.conns.size > 0,
        ready: p.ready,
        lines: G.completedLines(p.board, called).length,
        board: uid === forUid ? p.board : null,
      };
    }
    return {
      id: this.id, hostId: this.hostId, status: this.status, round: this.round,
      calls: this.calls, order: this.order, turn: this.turn,
      ranking: this.ranking, lastPick: this.lastPick, players,
    };
  }

  broadcast() {
    if (this.closed) return;
    for (const [uid, p] of this.players) {
      if (!p.conns.size) continue;
      const msg = { t: 'room', roomId: this.id, room: this.snapshot(uid) };
      for (const s of p.conns) s.send(msg);
    }
  }

  /** Host closed the room: tell everyone, then stop. */
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    for (const s of this.sessions) s.send({ t: 'room', roomId: this.id, room: null });
    this.sessions.clear();
  }

  /* ---------- turns ---------- */

  isRanked(uid) { return this.ranking.some((r) => r.uid === uid); }

  /** Moves the turn to the next player who has not finished (online players first). */
  advanceTurn() {
    const order = this.order;
    const waiting = order.filter((u) => !this.isRanked(u));
    if (!waiting.length) { this.turn = null; return; }
    const at = order.indexOf(this.turn);
    for (const requireOnline of [true, false]) {
      for (let k = 1; k <= order.length; k++) {
        const uid = order[(at + k + order.length) % order.length];
        if (this.isRanked(uid)) continue;
        if (requireOnline && this.players.get(uid).conns.size === 0) continue;
        this.turn = uid;
        return;
      }
    }
  }

  /** Every 5 s: drop players who stayed offline in the lobby; skip an offline picker. */
  sweep() {
    const now = Date.now();
    let changed = false;
    if (this.status === 'lobby') {
      for (const [uid, p] of this.players) {
        if (uid !== this.hostId && p.conns.size === 0 && p.offlineSince && now - p.offlineSince > LOBBY_GRACE_MS) {
          this.players.delete(uid);
          changed = true;
        }
      }
    } else if (this.status === 'playing' && this.turn) {
      const p = this.players.get(this.turn);
      if (!p || (p.conns.size === 0 && p.offlineSince && now - p.offlineSince > TURN_GRACE_MS)) {
        this.advanceTurn();
        changed = true;
      }
    }
    if (changed) this.broadcast();
  }

  /**
   * Applies a picked number to the game: marks it for everybody, ranks anyone who
   * just reached 5 lines, ends the game when the podium is decided, else passes the turn.
   */
  applyPick(uid, number) {
    this.calls.push(number);
    this.lastPick = { uid, name: this.players.get(uid).name, number };
    const called = new Set(this.calls);

    // Everyone who reached 5 lines on THIS pick. More lines first, then turn order.
    const finishers = this.order
      .filter((u) => !this.isRanked(u))
      .map((u, idx) => ({ u, idx, lines: G.completedLines(this.players.get(u).board, called).length }))
      .filter((x) => G.hasWon(x.lines))
      .sort((a, b) => b.lines - a.lines || a.idx - b.idx);
    for (const f of finishers) {
      this.ranking.push({ uid: f.u, name: this.players.get(f.u).name, lines: f.lines, completed: true });
    }

    const podiumSize = Math.min(G.PODIUM, this.order.length - 1);
    if (this.ranking.length >= podiumSize || this.calls.length >= G.MAX_NUMBER) this.finish(called);
    else this.advanceTurn();
  }

  /** Locks the result. Anyone not yet ranked is listed after the finishers, most lines first. */
  finish(called) {
    const rest = this.order
      .filter((u) => !this.isRanked(u))
      .map((u, idx) => ({ u, idx, lines: G.completedLines(this.players.get(u).board, called).length }))
      .sort((a, b) => b.lines - a.lines || a.idx - b.idx);
    for (const r of rest) {
      this.ranking.push({ uid: r.u, name: this.players.get(r.u).name, lines: r.lines, completed: false });
    }
    this.status = 'finished';
    this.turn = null;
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

  /** Validates "number" and applies it for `uid`. */
  takePick(uid, number) {
    if (this.status !== 'playing') throw new Fail('BAD_STATE', 'The game is not running.');
    if (this.turn !== uid) throw new Fail('NOT_YOUR_TURN', 'It is not your turn.');
    if (!Number.isInteger(number) || number < 1 || number > G.MAX_NUMBER) throw new Fail('BAD_NUMBER', `Pick a number from 1 to ${G.MAX_NUMBER}.`);
    if (this.calls.includes(number)) throw new Fail('ALREADY_CALLED', 'That number was already picked.');
    this.applyPick(uid, number);
    this.broadcast();
    return { number };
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
        return { roomId: this.id, room: this.snapshot(s.uid) };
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

      /** Player finished filling their card and is ready to go. */
      ready(s, m) {
        const p = this.me(s);
        if (this.status !== 'lobby') throw new Fail('BAD_STATE', 'The game has already started.');
        if (!G.isValidBoard(m.board)) throw new Fail('BAD_BOARD', 'Fill all 25 squares first.');
        p.board = m.board.map(Number);
        p.ready = true;
        this.broadcast();
        return {};
      },

      /** Player wants to change their card again. */
      unready(s) {
        const p = this.me(s);
        if (this.status !== 'lobby') throw new Fail('BAD_STATE', 'The game has already started.');
        p.ready = false;
        p.board = null;
        this.broadcast();
        return {};
      },

      start(s) {
        this.requireHost(s);
        if (this.status !== 'lobby') throw new Fail('BAD_STATE', 'The game has already started.');
        const players = [...this.players.entries()];
        if (players.length < G.SETTINGS.MIN_PLAYERS) throw new Fail('NOT_ENOUGH', `You need at least ${G.SETTINGS.MIN_PLAYERS} players to start.`);
        if (!players.every(([, p]) => p.ready && p.board)) throw new Fail('NOT_READY', 'Everyone must be ready first.');
        this.status = 'playing';
        this.round += 1;
        this.calls = [];
        this.ranking = [];
        this.lastPick = null;
        this.order = G.shuffle(players.map(([uid]) => uid)); // random: who is 1st, 2nd, 3rd …
        this.turn = this.order[0];
        this.broadcast();
        return { order: this.order };
      },

      /** The player whose turn it is picks a number. */
      pick(s, m) {
        this.me(s);
        return this.takePick(s.uid, Number(m.number));
      },

      /** Host: picks a random free number for the current player (when someone is away). */
      randompick(s) {
        this.requireHost(s);
        if (this.status !== 'playing' || !this.turn) throw new Fail('BAD_STATE', 'The game is not running.');
        const free = [];
        for (let n = 1; n <= G.MAX_NUMBER; n++) if (!this.calls.includes(n)) free.push(n);
        return this.takePick(this.turn, free[G.randInt(free.length)]);
      },

      /** Host: back to the lobby for another round. Everyone fills a fresh card. */
      newgame(s) {
        this.requireHost(s);
        this.status = 'lobby';
        this.calls = [];
        this.order = [];
        this.turn = null;
        this.ranking = [];
        this.lastPick = null;
        for (const p of this.players.values()) { p.board = null; p.ready = false; }
        for (const [uid, p] of this.players) if (uid !== this.hostId && p.conns.size === 0) this.players.delete(uid);
        this.broadcast();
        return {};
      },
    };
  }
}
