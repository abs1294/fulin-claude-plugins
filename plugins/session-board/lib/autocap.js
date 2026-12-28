'use strict';
// How many messages the board may send to one conversation by itself in an hour, whatever the reason (2026-12-28: "別人
// 如果要來幫我開發看板的話，你有這些問題去浪費他的額度，是很沒有道德的行為"). Each reason has its own rule for when to
// send; this is the net under all of them, for the fault nobody thought of: lib/chat.js send() and server.js peer() ask
// here for every message that was not sent by you. Over the number: nothing more is sent to that conversation and you are
// told, once, until you put the notice away.
// Counted in the database, so that starting the board again does not begin the count anew - and here as well, so that a
// database that takes nothing does not let everything through.
const HOUR_MS = 3600000;
// messages between members of a collaboration have limits of their own (lib/collabrelay.js) and may be many; a schedule
// may be set to every minute; a collaboration's brief is not counted here, it has its own (lib/briefguard.js); anything else is a handful a day
const MAX = { relay: 60, schedule: 70, other: 20 };
const kindOf = (k) => (Object.prototype.hasOwnProperty.call(MAX, k) ? k : 'other');

class AutoCap {
  // o: {read() -> {sid: {sent: [[at, kind]], stop, n, told}}, write(all) -> false when not written, now,
  //     stop(sid, n, again) opens the notice (throws: it could not be opened, asked again later), stopped(sid) -> whether it is open}
  constructor(o) { this.o = Object.assign({ now: () => Date.now() }, o); this.mem = new Map(); }
  _all() { let v; try { v = this.o.read(); } catch (e) {} v = v && typeof v === 'object' && !Array.isArray(v) ? Object.assign({}, v) : {}; for (const [k, r] of this.mem) v[k] = r; return v; }
  _put(sid, r) {
    this.mem.set(sid, r); const all = this._all(), now = this.o.now();
    for (const [k, x] of Object.entries(all)) if (!x || !Array.isArray(x.sent) || !x.stop && !x.sent.some((s) => now - s[0] < HOUR_MS)) { delete all[k]; this.mem.delete(k); }
    let ok = false; try { ok = this.o.write(all) !== false; } catch (e) {}
    if (ok) this.mem.clear();
  }
  _tell(sid, r, again) { try { this.o.stop(sid, r.n, again); } catch (e) { return; } this._put(sid, Object.assign({}, r, { told: true })); }
  // Whether it is stopped (nothing counted). Its notice put away: begins anew - only one that was there: a database that
  // took no notice is not you putting it away.
  held(sid) {
    const r = this._all()[sid]; if (!r || !r.stop) return false;
    if (!r.told) { this._tell(sid, r, true); return true; }
    let open = true; try { open = !!this.o.stopped(sid); } catch (e) {}
    if (!open) this._put(sid, { sent: [] });
    return open;
  }
  // -> '' when it may be sent (then it is counted), or why not
  take(sid, kind) {
    const k = kindOf(kind), now = this.o.now();
    if (!this.held(sid)) {
      const r = this._all()[sid], sent = ((r && r.sent) || []).filter((s) => now - s[0] < HOUR_MS), n = sent.filter((s) => s[1] === k).length;
      if (n < MAX[k]) { this._put(sid, { sent: sent.concat([[now, k]]) }); return ''; }
      const x = { sent, stop: now, n }; this._put(sid, x); this._tell(sid, x, false);
    }
    return '看板一小時內自動送給這個對話的訊息太多，已經停下來；把鈴鐺裡的那則通知按掉就會恢復';
  }
}

module.exports = { AutoCap, MAX, HOUR_MS };
