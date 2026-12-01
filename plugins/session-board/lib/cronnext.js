'use strict';
// When a 5-field cron expression (minute hour day-of-month month day-of-week, local time - as Claude Code's CronCreate takes
// it) next matches after a moment. The board keeps a conversation of its own running while a schedule it made is still to
// come (lib/crons.js, server.js keptForCrons); Claude Code runs the schedule itself.

// one field -> the set of numbers it allows, or null when it cannot be read
function field(text, lo, hi) {
  const out = new Set();
  for (const part of String(text).split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) return null;
    let a = lo, b = hi;
    if (m[1] !== '*') { a = Number(m[2]); b = m[3] !== undefined ? Number(m[3]) : (m[4] ? hi : a); }
    const step = m[4] ? Number(m[4]) : 1;
    if (!(a >= lo && b <= hi && a <= b && step >= 1)) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

// -> { min, hour, dom, mon, dow, domAny, dowAny } or null
function parse(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = field(f[0], 0, 59), hour = field(f[1], 0, 23), dom = field(f[2], 1, 31), mon = field(f[3], 1, 12), dow0 = field(f[4], 0, 7);
  if (!min || !hour || !dom || !mon || !dow0) return null;
  const dow = new Set([...dow0].map((d) => d % 7));   // (7 is Sunday as 0 is)
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}

// The first minute strictly after `after` (ms) that the expression matches, as ms; 0 when there is none (31 February) or it
// cannot be read. Day of month and day of week: either matches when both are restricted (as cron has it).
// Looked for over 8 years and a bit: 29 February can be 8 years off (2096 -> 2104), and with a day of week it is still
// within that (review 2026-12-02: within ~400 days, "0 9 29 2 *" made on 1 March 2026 had no time - its conversation was
// not kept running for it). A day that does not match is passed over at once, so this is ~3000 steps at most.
const SPAN = (8 * 366 + 2) * 86400000;
function next(expr, after = Date.now()) {
  const c = parse(expr); if (!c) return 0;
  // (the next whole minute counted in ms, not by setting the clock fields: in the hour that comes twice when summer time
  // ends, setting them gave a time in the first of the two - before `after` - review 2026-12-02)
  const d = new Date(Math.floor(after / 60000) * 60000 + 60000);
  const end = after + SPAN;
  // Every step goes on, never back: a jump to the next day or hour set by the clock fields can land in the earlier of a
  // twice-come time (Chatham's clocks go back from 03:45 to 02:45: the next "03:00" from the second 02:50 is the first one,
  // before it) - such a step is a minute instead (review 2026-12-02: going back and forth there never ended).
  const on = (was) => { if (d.getTime() <= was) d.setTime(was + 60000); };
  while (d.getTime() <= end) {
    const dayOk = c.mon.has(d.getMonth() + 1) && (c.domAny && c.dowAny ? true : c.domAny ? c.dow.has(d.getDay()) : c.dowAny ? c.dom.has(d.getDate()) : c.dom.has(d.getDate()) || c.dow.has(d.getDay()));
    if (!dayOk) { const was = d.getTime(); d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); on(was); continue; }
    // (to the next o'clock in ms, not by the clock fields - and a minute at a time when the clocks change on the way: a time
    // that comes twice is gone through both times. Chatham's go back at 03:45 to 02:45: by the fields, or an hour at once,
    // the second 02:45 was passed over)
    if (!c.hour.has(d.getHours())) {
      const was = d.getTime(), to = was + (60 - d.getMinutes()) * 60000;
      d.setTime(new Date(to).getTimezoneOffset() === d.getTimezoneOffset() ? to : was + 60000); on(was); continue;
    }
    if (!c.min.has(d.getMinutes())) { d.setTime(d.getTime() + 60000); continue; }   // (in ms: see above)
    return d.getTime();
  }
  return 0;
}

module.exports = { parse, next };
