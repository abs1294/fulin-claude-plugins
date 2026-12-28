'use strict';
// Which board sends by itself, when several run on the same data (2026-12-28).
//
// Two boards on one ~/.claude/session-board (the usual one on 4317 and a development copy left running for a month) each
// took the other's conversations for terminal ones and told their members so, over and over: about 1,000 times each in
// four hours. Whatever a board does unasked - briefs, queued messages, schedules, carrying stopped sessions on - is
// done by ONE of them: the one written down here, in the database they share. The others only do what is clicked.
//
//   - none written down, its process gone, or not heard from for STALE_MS: taken by whoever asks next
//   - the board on the usual port takes it from one on another port; otherwise who has it keeps it
//   - allowed: false (a board started by something other than server.js on the real data): never
// A board from before this (0.111.2 and older) writes nothing here and cannot be seen: lib/briefguard.js holds then.
const crypto = require('crypto');
const DB = require('./db');

const KEY = 'autoBoard', STALE_MS = 90000, LOOK_MS = 5000, BEAT_MS = 15000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

class Lead {
  // o: {file, port, usualPort, version, root, allowed, pid, pidAlive, now, onChange(mine, holder), onBeat()}
  constructor(o = {}) {
    this.o = Object.assign({ file: DB.DB_FILE, port: 0, usualPort: 0, version: '', root: '', allowed: true, pid: process.pid, pidAlive: alive, now: () => Date.now(), onChange: () => {} }, o);
    this.id = crypto.randomUUID(); this.at = 0; this.okAt = 0; this.leads = false; this.has = null; this.holder = null; this.off = false;
  }
  _read(db) { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY); try { const j = r && JSON.parse(r.value); return j && typeof j.id === 'string' ? j : null; } catch (e) { return null; } }
  _free(h, now) {
    if (!h || h.id === this.id) return true;
    if (!this.o.pidAlive(h.pid) || !(now - h.at < STALE_MS)) return true;
    return this.o.port === this.o.usualPort && h.port !== this.o.usualPort;
  }
  // Looked at in the database now, and taken when it is free. -> whether it is this board. Its own record is written
  // again only every BEAT_MS: looked at every few seconds, a board left alone would write to the disk all day.
  look() {
    if (this.off) return false;
    const now = this.o.now(); let mine = false, holder = null;
    try {
      const db = DB.open(this.o.file);
      holder = this._read(db);
      if (this.o.allowed && holder && holder.id === this.id && now - holder.at < BEAT_MS) mine = true;
      else if (this.o.allowed && this._free(holder, now)) {
        db.exec('BEGIN IMMEDIATE');   // read and written as one: two boards starting together do not both get it
        try {
          holder = this._read(db);
          if (this._free(holder, now)) {
            holder = { id: this.id, pid: this.o.pid, port: this.o.port, version: this.o.version, root: this.o.root, at: now };
            db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(KEY, JSON.stringify(holder), now);
            mine = true;
          }
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; }
      }
    } catch (e) { this.at = now; this.leads = this.leads && now - this.okAt < STALE_MS / 2; return this.leads; }   // the database held: as it was, for a while; not asked again at once (each ask waits for it)
    this.at = this.okAt = now; this.leads = mine; this.holder = holder;
    if (mine !== this.has) { this.has = mine; try { this.o.onChange(mine, holder); } catch (e) {} }
    return mine;
  }
  mine() { return this.at && this.o.now() - this.at < LOOK_MS && !this.off ? this.leads : this.look(); }
  beat() { const t = setInterval(() => { if (this.look() && this.o.onBeat) try { this.o.onBeat(); } catch (e) {} }, BEAT_MS); if (t.unref) t.unref(); this.timer = t; }
  // This board ends: the next one need not wait
  release() {
    if (this.off) return; this.off = true; clearInterval(this.timer);
    try { const db = DB.open(this.o.file), h = this._read(db); if (h && h.id === this.id) db.prepare('DELETE FROM settings WHERE key = ?').run(KEY); } catch (e) {}
  }
}

module.exports = { Lead, KEY, STALE_MS, LOOK_MS, BEAT_MS };
