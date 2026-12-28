'use strict';
// How often a collaboration's brief may be sent to one member by the board itself (2026-12-28: one brief went out about
// 1,000 times in four hours, each waking the conversation to read it all again). Whatever the reason it is asked for
// again, every such send passes here:
//   - the same kind as the last one (`board` / `terminal`: which way to reach the others it tells) within SAME_MS: not sent
//   - refused MAX_REFUSED times, or MAX_SENT sent within HOUR_MS: stopped, and you are told - once
// Stopped until you put the notice away. Kept in the database: starting the board again does not begin the count anew.
const SAME_MS = 10 * 60000, HOUR_MS = 3600000, MAX_SENT = 5, MAX_REFUSED = 3, KEEP_MS = 7 * 86400000;

class BriefGuard {
  // o: {read() -> {key: record}, write(all), stop(key), stopped(key) -> whether its notice is still open, now}
  constructor(o) { this.o = Object.assign({ now: () => Date.now() }, o); }
  _all() { const v = this.o.read(); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  _put(all) { const now = this.o.now(); for (const [k, r] of Object.entries(all)) if (!r || now - (r.at || 0) > KEEP_MS && !r.stop) delete all[k]; return this.o.write(all) !== false; }
  // The collaboration has ended
  forget(key) { const all = this._all(); if (all[key] || all[key + ':relay']) { delete all[key]; delete all[key + ':relay']; this._put(all); } }
  // One that was sent (or is about to be) whatever this says: counted
  note(key, kind) { const all = this._all(), now = this.o.now(), r = all[key] || {}; all[key] = { kind, at: now, sent: (r.sent || []).filter((t) => now - t < HOUR_MS).concat(now), refused: 0 }; return this._put(all); }
  // -> whether it may be sent now (then it is counted as sent)
  allow(key, kind) {
    const all = this._all(), now = this.o.now(); let r = all[key];
    if (r && r.stop) { if (this.o.stopped(key)) return false; delete all[key]; r = null; }
    if (r) {
      const same = r.kind === kind && now - r.at < SAME_MS, many = (r.sent || []).filter((t) => now - t < HOUR_MS).length >= MAX_SENT;
      if (same || many) {
        r.refused = (r.refused || 0) + 1;
        if (many || r.refused >= MAX_REFUSED) { r.stop = now; this.o.stop(key); }
        this._put(all); return false;
      }
    }
    if (r) all[key] = r;
    return this.note(key, kind);   // (not written down: not sent - it could not be counted)
  }
}

module.exports = { BriefGuard, SAME_MS, HOUR_MS, MAX_SENT, MAX_REFUSED };
