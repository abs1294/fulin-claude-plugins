#!/usr/bin/env node
// Codex's usage limits (the 5-hour and 7-day windows), gathered from Codex's own
// session logs and kept in state/codex-limits.json: THE place every other plugin
// reads Codex's limits from (docs/data-boundary.md, 2026-12-19; session-board's
// quota card). Fields are added, never changed, and adding one does not
// raise v (readers ignore unknown fields; v only marks the file shape's
// generation -- the same rule data-boundary.md states, unified
// 2026-12-21 after this header and the `source` note disagreed).
//
// Asked first, logs as the fallback (2026-12-21): the codex provider module
// (hooks/limits/codex.js) asks Codex's own app-server
// (account/rateLimits/read) for live figures -- no turn run, no quota spent,
// no credentials read; Codex's own process answers. When that cannot be
// asked (old CLI, not installed, silent), the newest rate_limits snapshot
// Codex wrote into its session logs after a reply
// (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, $CODEX_HOME replaces ~/.codex)
// is the figure, and `at` is when that reply came back. Either way the
// shapes are not documented by OpenAI; parsing is defensive and an
// unrecognized shape yields nothing rather than a wrong number.
//
// Only the rate_limits object is read out of a log line: no conversation text,
// no token counts, nothing else leaves the file (data-boundary: content is not
// usage). A snapshot whose limit_id is not "codex" is a separate bucket (one
// model's own limit, e.g. Spark) and is skipped: it can read 0% while the
// account's general limit does not.
//
//   kick()                      called by the Stop hook beside account-limits:
//                               returns at once; claims the next gathering
//                               (writes `next` under a lock, so a burst of
//                               hooks spawns one gatherer, not one each) and
//                               starts this file with --ask when the last
//                               gathering is older than EVERY_MS
//   node codex-limits.js --ask     gathers (detached, nobody waits for it)
//   node codex-limits.js --refresh asked for by hand (session-board's button,
//                               and its Codex turn ending): gathers now unless
//                               one began less than REFRESH_MIN_MS ago. Prints
//                               one line: {ok, asked, at, tried, error?, note?}
//                               -- the same contract as account-limits.js:
//                               ok with a note when this gathering found
//                               nothing new but older figures stand; ok:false
//                               with error when there are no figures at all,
//                               or the figures could not be written.
//
// File: { v: 1, at, plan, five_hour, seven_day, windows, reached, credits, source, tried }
//       our own: next, not gathered before (written before gathering);
//                kick_at, when kick() claimed a gathering not yet done;
//                ask_fails/ask_next, the app-server asking backoff
//   at      ms, when the reply carrying these figures came back
//   a window: { used_percentage, resets_at (seconds), window_minutes };
//             null -- the plan has no such window (or Codex did not report one)
//   windows every window reported, as [{window_minutes, used_percentage,
//           resets_at}], shortest first: five_hour/seven_day are the 300- and
//           10080-minute ones picked out of it; a plan with other lengths is
//           still shown truthfully from this list
//   plan    plan_type as Codex wrote it ("plus", "pro", ...), '' when absent
//   reached rate_limit_reached_type, null when no limit is hit
//   credits {has_credits, unlimited, balance} as reported, or null;
//           has_credits false with balance null -- or balance "0" beside
//           windows that have all reset/idle -- is an account that never
//           bought add-on credits (the ordinary state), kept as null
//   source  'asked' (app-server answer) or 'log' (session-log snapshot);
//           added 2026-12-21 without a v bump: readers ignore unknown
//           fields, and v>=1 readers already accept the file as-is
//   tried   ms, the last gathering, found or not
//   A window whose resets_at has passed is over: the reader tells.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { atomicWrite, acquireLock, releaseLock, sleepMs, STATE_DIR } = require('./lib-state');

const FILE = path.join(STATE_DIR, 'codex-limits.json');
const EVERY_MS = 5 * 60000;          // not more often than this, failures included
const REFRESH_MIN_MS = 30000;        // asked for by hand: not gathered again within this
const TAIL_BYTES = 256 * 1024;       // first segment of a log's end: a snapshot follows every reply, so the
                                     // newest one is almost always in this much (review 2026-12-20: 48 logs
                                     // at 2 MB a tail was up to 96 MB read per gathering; segments double
                                     // from here only while a log's tail has no snapshot)
const TAIL_MAX_BYTES = 8 * 1024 * 1024;   // segments are read backwards up to this when a log's tail has no snapshot
const MAX_FILES = 48;                // newest logs (by mtime) looked at, all of them: the newest snapshot by `at` wins.
                                     // A snapshot only in an older log than those 48 is not seen (docs say so).
const LOG_DAYS = 31;                 // date folders this recent are scanned: a monthly window's last snapshot
                                     // can be weeks old and still running (14 days missed it, second review)
const FUTURE_MS = 60000;             // a snapshot stamped further ahead than this is not believed (clock moved)
const LOCK_HARD_MS = 180000;         // a gathering lock older than this is orphaned (a live scan is far quicker)
const FIVE_HOUR_MINUTES = 300, SEVEN_DAY_MINUTES = 7 * 24 * 60;   // the two windows by length, in minutes

// $CODEX_HOME as the gatherer resolves it (2026-12-19 review, second review
// for the honest part): '~' is the home folder; a relative path is taken
// from there too, never from wherever the asker happened to stand, so every
// gathering (Stop hook, board refresh) looks in the same folder. That is
// NOT a promise about Codex itself: the CLI may resolve a relative
// CODEX_HOME against its own working folder, so turns run that way can
// write logs somewhere the gatherer does not look. An absolute CODEX_HOME
// (or ~) is the only setting where both certainly agree -- docs say so.
// Windows forms are handled as Windows forms on any platform: C:\cx and
// \\server\share\cx are absolute; C:cx is drive-relative (relative to that
// drive's current folder, which the gatherer cannot know) and \cx is
// root-relative -- both are taken from the home folder on that drive
// rather than joined onto home as a literal "C:cx" folder name.
const codexHome = (env = process.env, home = os.homedir()) => {
  const raw = env && typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  if (!raw) return path.join(home, '.codex');
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(home, raw.slice(2));
  const drive = /^([a-zA-Z]:)(?![\\/])/.exec(raw);   // C:cx -- drive-relative
  if (drive) {
    const rest = raw.slice(2);
    const homeDrive = /^([a-zA-Z]:)/.exec(home);
    return homeDrive && homeDrive[1].toLowerCase() === drive[1].toLowerCase()
      ? path.win32.join(home, rest) : path.win32.join(drive[1] + '\\', rest);
  }
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\')) return raw;   // C:\cx, UNC: absolute
  if (raw.startsWith('\\')) {   // \cx -- root-relative: the home folder's drive, its root
    const homeDrive = /^([a-zA-Z]:)/.exec(home);
    return homeDrive ? path.win32.join(homeDrive[1] + '\\', raw.slice(1)) : raw;
  }
  return path.isAbsolute(raw) ? raw : path.join(home, raw);
};

// o.file names the interface file outright; o.dir is the state folder it sits
// in (provider-limits refreshAll hands every provider the same dir, never the
// same file)
const fileOf = (o = {}) => o.file || (o.dir ? path.join(o.dir, 'codex-limits.json') : FILE);
const read = (file = FILE) => {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) && j.v >= 1 ? j : {}; } catch (e) { return {}; }
};
// The v a rewrite carries: never lowered (a newer gatherer's shape
// generation is not this one's to take back), never raised for a field
// added (data-boundary's one rule, the same in every gatherer).
const vOf = (j) => { const v = Number(j && j.v); return Number.isFinite(v) && v > 1 ? v : 1; };
const due = (j, now = Date.now()) => !(Number.isFinite(j.next) && j.next > now && j.next - now <= EVERY_MS);
// Written and read back: a gathering that cannot land its figures must say so,
// not report success over a file that still holds the old ones.
const writeKept = (file, j) => {
  if (!atomicWrite(file, JSON.stringify(j))) return false;
  const back = read(file);
  return back.tried === j.tried && (j.at === undefined || back.at === j.at);
};
// Asked again too soon? A `tried` in the future (the clock was set back, or the
// file was copied from a machine ahead) is still a gathering that just
// happened for throttle purposes -- it does not let every press gather again.
// Only a tried absurdly far ahead is garbage a fresh gathering may repair.
const throttled = (j, t) => Number.isFinite(j.tried)
  && (j.tried <= t ? t - j.tried < REFRESH_MIN_MS : j.tried - t <= EVERY_MS);

// The claim lock is held only for a read-modify-write; a burst of hooks
// contends for milliseconds. Retry briefly instead of giving up at the
// first busy lock (the holder may be about to release, or its lock orphaned
// and reclaimable on the next try). The window is a full second, not the
// 200 ms it was: on a loaded machine (or Windows, where the holder's atomic
// write can crawl) 200 ms ran out while the holder was still finishing, and
// the gathering was silently skipped (2026-12-19 third review, K).
const acquireRetry = (lock) => {
  for (let i = 0; i < 50; i++) {
    if (acquireLock(lock, LOCK_HARD_MS)) return true;
    sleepMs(20);
  }
  return false;
};

function kick(o = {}) {
  // No Codex on this machine (no session logs to gather from): the Stop
  // hook starts no node process at all (review 2026-12-20) -- not a claim
  // written, not a gatherer spawned every five minutes to find nothing.
  // o.home is the Codex home outright (tests); otherwise $CODEX_HOME/~/.codex.
  const home = o.home || codexHome(o.env || process.env, o.homeDir);
  try { if (!fs.statSync(path.join(home, 'sessions')).isDirectory()) return false; } catch (e) { return false; }
  const file = fileOf(o), now = o.now ? o.now() : Date.now();
  const lock = file + '.kick';
  let was = null;
  // A claim whose gatherer never started must not hold the gathering off
  // for five minutes: put back what was there before the claim (only if
  // this claim is still the one on disk).
  const clearClaim = () => {
    try {
      if (!acquireRetry(lock)) return;
      try {
        const cur = read(file);
        if (cur.kick_at !== now) return;
        const back = Object.assign({}, cur, { v: vOf(cur), tried: Number.isFinite(cur.tried) ? cur.tried : 0 });
        if (was && Number.isFinite(was.next)) back.next = was.next; else delete back.next;
        if (was && Number.isFinite(was.kick_at)) back.kick_at = was.kick_at; else delete back.kick_at;
        writeKept(file, back);
      } finally { releaseLock(lock); }
    } catch (e) {}
  };
  try {
    if (!acquireRetry(lock)) return false;   // another hook is claiming this gathering
    try {
      was = read(file);
      if (!due(was, now) && !(Number.isFinite(was.at) && was.at > now + FUTURE_MS)) return false;   // future figures: kick to repair
      // Claim before spawning: `next` (and kick_at, so --ask knows this claim
      // is its to gather, not a gathering already done) is on disk first, so
      // the next hook in the burst sees it and spawns nothing.
      if (!writeKept(file, Object.assign({}, was, { v: vOf(was), tried: Number.isFinite(was.tried) ? was.tried : 0, next: now + EVERY_MS, kick_at: now }))) return false;
    } finally { releaseLock(lock); }
    let child;
    try {
      child = (o.spawn || spawn)(process.execPath, [__filename, '--ask'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.homedir(), env: process.env });
    } catch (e) { clearClaim(); return false; }
    if (child && typeof child.on === 'function') child.on('error', clearClaim);
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  } catch (e) { return false; }
}

// One window of a snapshot -> {used_percentage, resets_at, window_minutes} or null.
// Older Codex wrote resets_in_seconds (from the event's time) instead of resets_at.
function win(w, atMs) {
  if (!w || typeof w !== 'object') return null;
  const pct = w.used_percent, mins = w.window_minutes;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 1000) return null;
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0 || mins > 366 * 1440) return null;
  let resets = null;
  if (typeof w.resets_at === 'number' && Number.isFinite(w.resets_at)) {
    resets = Math.round(w.resets_at);
    // a resets_at in milliseconds (a shape other Codex surfaces write):
    // as seconds it is absurdly far out and the window was dropped whole;
    // divided, it lands inside the window it names (review 2026-12-20)
    if (resets - atMs / 1000 > mins * 60 + 86400 && resets / 1000 - atMs / 1000 <= mins * 60 + 86400 && resets / 1000 > atMs / 1000 - mins * 60 - 86400) resets = Math.round(resets / 1000);
  }
  else if (typeof w.resets_in_seconds === 'number' && Number.isFinite(w.resets_in_seconds)) resets = Math.round(atMs / 1000 + w.resets_in_seconds);
  // a reset further out than the window itself (plus a day's slack) is not a
  // window anyone can plan by; the reader would only have to drop it
  if (resets !== null && (resets <= 0 || resets - atMs / 1000 > mins * 60 + 86400)) return null;
  return { used_percentage: pct, resets_at: resets, window_minutes: mins };
}

// plan / reached / credits as kept: strings are capped, balance is a short
// string or a number, the flags are booleans -- a log line is not trusted to
// keep the interface file small or the reader's types straight.
const shortStr = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n) : '';
function cleanCredits(c, resetWindows) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const b = c.balance;
  // a balance that is not a number (or a numeric string) was not reported:
  // null, never a string nobody can judge (2026-12-19 third review)
  // one type out, whatever came in (review 2026-12-21): a balance said
  // as the string "0" and one said as the number 0 are the same figure,
  // and keeping the string form let the two be judged differently
  // downstream. A numeric string is kept as its number.
  const balance = typeof b === 'number' && Number.isFinite(b) ? b
    : typeof b === 'string' && b.trim() !== '' && Number.isFinite(Number(b)) ? Number(b) : null;
  const out = { has_credits: !!c.has_credits, unlimited: !!c.unlimited, balance };
  // has_credits:false with no balance is an account that never bought
  // add-on credits -- the ordinary state of a plan account, not
  // exhaustion (review 2026-12-21: keeping it as a signal judged such
  // accounts used up once their windows went idle). An empty shell like
  // that is no figures at all; a numeric balance at zero is kept.
  if (!out.has_credits && !out.unlimited && out.balance === null) return null;
  // The same account may report that state as balance:"0" (a string zero)
  // instead of null. Beside windows that have all reset or gone idle that
  // is still just "no add-on credits", never exhaustion -- the plan quota
  // is back, so the shell is dropped like the null form (and like a
  // reached limit from a reset snapshot). Only a credits-only plan (no
  // windows reported at all) keeps a zero balance as figures.
  if (resetWindows && !out.has_credits && !out.unlimited && Number(out.balance) <= 0) return null;
  return out;
}

// Duplicate window lengths: a running one first, then idle, then over --
// an over duplicate at 100% must not shadow the running 40% of the same
// length, or the reader drops the over one and the window vanishes
// (2026-12-19 second review). Among equals, the highest reading.
// atMs: when the figures were said (running is judged from then).
function dedupeWindows(list, atMs) {
  const rank = (w) => (typeof w.resets_at === 'number' && w.resets_at * 1000 > atMs ? 2 : w.resets_at === null ? 1 : 0);
  const byMins = new Map();
  for (const w of list || []) {
    if (!w) continue;
    const had = byMins.get(w.window_minutes);
    if (!had || rank(w) > rank(had) || (rank(w) === rank(had) && w.used_percentage > had.used_percentage)) {
      byMins.set(w.window_minutes, w);
    }
  }
  return [...byMins.values()].sort((a, b) => a.window_minutes - b.window_minutes);
}
const normPlan = (v) => shortStr(v, 40).trim().toLowerCase().replace(/_/g, '-');

// A rate_limits object -> the figures, or null (not the account's general limit,
// or nothing in it that can be read). atMs: when the reply came back.
function figures(rl, atMs) {
  if (!rl || typeof rl !== 'object' || Array.isArray(rl)) return null;
  if (rl.limit_id !== undefined && rl.limit_id !== null && rl.limit_id !== 'codex') return null;   // one model's own bucket
  // each window carries when it was said (review 2026-12-21): a merge
  // that keeps an old window beside a fresh answer must age each row by
  // its own time -- the fresh 5-hour figure wore the kept weekly
  // window's "6 hours ago" when only the merged figures had one `at`.
  const windows = dedupeWindows([win(rl.primary, atMs), win(rl.secondary, atMs)], atMs)
    .map((w) => Object.assign({}, w, { at: atMs }));
  const reached = shortStr(rl.rate_limit_reached_type, 80).trim() || null;
  const credits = cleanCredits(rl.credits,
    windows.length > 0 && !windows.some((w) => typeof w.resets_at === 'number' && w.resets_at * 1000 > atMs));
  // No windows is still figures when credits or a reached limit say so (a
  // credits-only plan, primary/secondary null): the runner's validateCollect
  // and the board's reader both already stand on that shape, and dropping
  // the snapshot here made the gatherer the one place that called it
  // nothing (review 2026-12-20). An empty credits shell is already null.
  if (!windows.length && !credits && !reached) return null;
  const pick = (mins) => windows.find((w) => w.window_minutes === mins) || null;
  return {
    at: atMs,
    plan: normPlan(rl.plan_type),
    five_hour: pick(FIVE_HOUR_MINUTES), seven_day: pick(SEVEN_DAY_MINUTES), windows,
    reached, credits,
  };
}

// The app-server's answer (camelCase) -> the same figures, through the one
// judgment figures() makes. atMs: when the answer came back -- live figures,
// so the gathering's own time.
function figuresFromAppServer(rl, atMs) {
  if (!rl || typeof rl !== 'object' || Array.isArray(rl)) return null;
  // the whole account/rateLimits/read response, or a bare snapshot: the
  // multi-bucket view's codex bucket wins over the single-bucket mirror,
  // and ordinaryUsageAllowed=false is a reached limit in its own right
  let snap = rl, ordinary = null;
  if (rl.rateLimits && typeof rl.rateLimits === 'object') {
    snap = rl.rateLimits;
    const byId = rl.rateLimitsByLimitId;
    if (byId && typeof byId === 'object' && byId.codex && typeof byId.codex === 'object') snap = byId.codex;
    if (typeof rl.ordinaryUsageAllowed === 'boolean') ordinary = rl.ordinaryUsageAllowed;
  }
  const w = (x) => x && typeof x === 'object' ? {
    used_percent: x.usedPercent, window_minutes: x.windowDurationMins,
    resets_at: x.resetsAt === undefined ? null : x.resetsAt,
  } : null;
  const c = snap.credits && typeof snap.credits === 'object' ? {
    has_credits: snap.credits.hasCredits, unlimited: snap.credits.unlimited, balance: snap.credits.balance,
  } : null;
  const reached = snap.rateLimitReachedType
    || (snap.spendControlReached === true ? 'spend_control_reached' : null)
    || (ordinary === false ? 'ordinary_usage_not_allowed' : null);
  return figures({
    limit_id: snap.limitId, plan_type: snap.planType,
    primary: w(snap.primary), secondary: w(snap.secondary),
    credits: c, rate_limit_reached_type: reached,
  }, atMs);
}

// The event time as an ISO string (what Codex writes), or as epoch
// milliseconds/seconds in a number - Date.parse of a number is NaN, and
// the snapshot was skipped for its stamp alone (review 2026-12-20).
const stampMs = (v) => typeof v === 'number' && Number.isFinite(v)
  ? (v > 1e12 ? v : v * 1000)
  : Date.parse(v);
// A candidate line's stamp without parsing the whole line (a rollout line
// can carry a whole reply): the timestamp is the first field Codex writes,
// so an anchored match reads it cheaply. No match -> null, and the line is
// parsed in full as before; the parsed stamp is what figures() is judged
// by either way, so a stamp this misses costs a parse, never a snapshot.
const stampOfLine = (line) => {
  const m = /^\{\s*"timestamp"\s*:\s*(?:"([^"]*)"|(-?[\d.]+(?:[eE][+-]?\d+)?))/.exec(line);
  return m ? stampMs(m[1] !== undefined ? m[1] : Number(m[2])) : null;
};

// The newest snapshot in one log's text, or null. Only lines carrying a
// token_count event are parsed; of those, only rate_limits is taken. A
// snapshot stamped in the future is refused: it would win every comparison
// and freeze the figures at whatever it claims.
// Cost (review 2026-12-20): gathering looks at 48 logs, and parsing every
// token_count line in every tail was the bulk of it. Lines are scanned
// newest first; once a valid snapshot is found, a line whose stamp cannot
// beat it (or `floor`, the best `at` another log already gave) is skipped
// by its stamp alone, unparsed. The newest-by-`at` result is unchanged:
// an out-of-order line stamped newer than the best is still parsed.
// -> {best: the newest snapshot newer than floor, or null,
//     found: any valid snapshot in the text at all} -- fromFile stops
//     reading backwards on `found`: earlier segments are older still.
function scanText(text, now, floor) {
  let best = null, found = false;
  const lines = String(text).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"token_count"')) continue;
    const hinted = stampOfLine(line);
    // Only a stamp that plainly cannot win skips the parse; an unreadable
    // or future hint falls through to the full parse and its judgment.
    if (found && hinted !== null && Number.isFinite(hinted) && hinted > 0
      && hinted <= Math.max(floor, best ? best.at : 0)) continue;
    if (!line.includes('"rate_limits"')) continue;
    let e; try { e = JSON.parse(line); } catch (x) { continue; }
    const p = e && e.payload;
    if (!p || p.type !== 'token_count') continue;
    const atMs = stampMs(e.timestamp);
    if (!Number.isFinite(atMs) || atMs <= 0 || atMs > now + FUTURE_MS) continue;
    const f = figures(p.rate_limits, atMs);
    if (!f) continue;
    found = true;
    if (f.at > floor && (!best || f.at > best.at)) best = f;
  }
  return { best, found };
}
function fromText(text, now = Date.now()) { return scanText(text, now, 0).best; }

// The newest snapshot in one log, reading backwards in segments: a small
// tail first (a snapshot follows every reply, so it is almost always
// there), then earlier segments -- each twice the last -- only while none
// has been found, up to TAIL_MAX_BYTES in all. Only the segment just read
// is scanned, plus the first line of the part already read: a segment
// boundary can split a line, and that line is whole again with the earlier
// segment in front of it (the rest was scanned when it was read; scanning
// the accumulated text again each time was quadratic, review 2026-12-20).
// o.floor: a snapshot no newer than this cannot win the gathering, so
// lines that cannot beat it are not parsed (scanText); a valid snapshot
// at or under the floor still ends the backward read -- earlier segments
// are older -- and answers null, "nothing here beats the floor".
function fromFile(file, now = Date.now(), o = {}) {
  let seg = o.tailBytes || TAIL_BYTES;
  const max = o.tailMaxBytes || TAIL_MAX_BYTES, floor = o.floor || 0;
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    if (!size) return null;
    fd = fs.openSync(file, 'r');
    let end = size, head = '';   // first line of the part already read (possibly split at its start)
    while (end > 0 && size - end < max) {
      const len = Math.min(seg, end, max - (size - end));
      const b = Buffer.allocUnsafe(len);
      // readSync may return fewer bytes than asked (the file shrank under
      // us): only the bytes actually read are text, never the uninitialized
      // rest of the buffer
      let gotBytes = 0;
      while (gotBytes < len) {
        const n = fs.readSync(fd, b, gotBytes, len - gotBytes, end - len + gotBytes);
        if (n <= 0) break;
        gotBytes += n;
      }
      if (!gotBytes) break;
      const text = b.toString('utf8', 0, gotBytes) + head;
      end -= len;
      seg *= 2;
      const { best, found } = scanText(text, now, floor);
      if (best) return best;
      if (found) return null;   // a valid snapshot, none newer than the floor: earlier is older
      const nl = text.indexOf('\n');
      head = nl === -1 ? text : text.slice(0, nl);
    }
    return null;
  } catch (e) { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch (e) {} }
}

// The newest rollout logs under <codexHome>/sessions, newest first. Only the
// recent date folders (YYYY/MM/DD within LOG_DAYS -- 31, so a monthly
// window's last snapshot is still reached) are walked, and only the newest
// MAX_FILES of them by mtime: a machine with years of logs is not scanned
// whole, and a snapshot only in an older log than those 48 is not seen.
// A folder a day ahead (another timezone's today) still counts.
function logs(home, now = Date.now()) {
  const root = path.join(home, 'sessions'), out = [];
  const dayMs = 86400000, today = Math.floor(now / dayMs);
  const dateOk = (y, m, d) => {
    if (!/^\d{4}$/.test(y) || !/^\d{2}$/.test(m) || !/^\d{2}$/.test(d)) return false;
    const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
    if (!Number.isFinite(t)) return false;
    const days = Math.floor(t / dayMs);
    return days <= today + 1 && days >= today - LOG_DAYS;
  };
  let years; try { years = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return []; }
  for (const y of years) {
    if (!y.isDirectory() || !/^\d{4}$/.test(y.name)) continue;
    let months; try { months = fs.readdirSync(path.join(root, y.name), { withFileTypes: true }); } catch (e) { continue; }
    for (const m of months) {
      if (!m.isDirectory() || !/^\d{2}$/.test(m.name)) continue;
      let days; try { days = fs.readdirSync(path.join(root, y.name, m.name), { withFileTypes: true }); } catch (e) { continue; }
      for (const d of days) {
        if (!d.isDirectory() || !dateOk(y.name, m.name, d.name)) continue;
        const dir = path.join(root, y.name, m.name, d.name);
        let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
        for (const n of names) {
          if (n.isDirectory() || !/^rollout-.*\.jsonl$/.test(n.name)) continue;
          const p = path.join(dir, n.name);
          try { out.push({ p, m: fs.statSync(p).mtimeMs }); } catch (e) {}
        }
      }
    }
  }
  return out.sort((a, b) => b.m - a.m).slice(0, MAX_FILES).map((x) => x.p);
}

// -> the newest figures across the recent logs, or null (Codex never ran here,
// or no log carries a snapshot yet: a session with no reply has none). Every
// candidate log is looked at: file mtimes do not order snapshots (a copied or
// clock-shifted log can hold the newest reply), so there is no early break --
// the newest `at` across all of them wins. The best `at` so far rides along
// as a floor (review 2026-12-20): each later log is still opened and its
// tail read, but snapshot lines that cannot beat the floor are skipped by
// their stamp instead of parsed, which was most of the cost of 48 logs.
function gather(o = {}) {
  const home = o.home || codexHome(o.env);
  const now = o.now ? o.now() : Date.now();
  let best = null;
  for (const f of (o.files || logs(home, now))) {
    const got = fromFile(f, now, Object.assign({}, o, { floor: best ? best.at : 0 }));
    if (got && (!best || got.at > best.at)) best = got;
  }
  return best;
}

const futureAt = (j, t) => Number.isFinite(j.at) && j.at > t + FUTURE_MS;

// -> {found, wrote, kept}: found = figures are on disk (new, or newer ones
// already there); wrote = the file could be written at all; kept = the
// figures on disk are the older ones already there, not this gathering's.
async function gatherAndKeep(was, o = {}) {
  const tried = o.now ? o.now() : Date.now(), file = fileOf(o);
  // Figures stamped in the future are garbage a gathering repairs, not a
  // newer snapshot to keep forever (second review: they won every comparison
  // and froze the file). They are dropped before gathering, so even finding
  // nothing leaves an honest empty file, not future figures.
  const base = futureAt(was, tried) ? {} : was;
  // first: a failure is not retried at once. The claim kick() left is spent.
  const claimed = Object.assign({}, base, { v: vOf(base), tried, next: tried + EVERY_MS });
  delete claimed.kick_at;
  if (!writeKept(file, claimed)) return { found: false, wrote: false };
  // asked live first (the provider module asks Codex's app-server); the logs
  // are the fallback, and a failed asking never loses the log snapshot.
  // Asked by hand (o.live: ↻, a board Codex turn ending) always; the
  // periodic kick asks only when the figures standing are missing or stale,
  // so a Claude reply every five minutes does not spawn Codex each time.
  let f = null, source = 'log', askTried = false;
  const stale = !Number.isFinite(base.at) || tried - base.at > 30 * 60000;
  // Asking backoff (review 2026-12-21): not signed in (or an old CLI),
  // every 5-minute kick spawned an app-server that failed the same way.
  // Consecutive failures push the next periodic asking out (10, 20, 40,
  // then 60 minutes); the log fallback still gathers on schedule, and a
  // hand-asked refresh (o.live) always asks. A usable answer clears it.
  const askBackedOff = !o.live && Number.isFinite(base.ask_next) && base.ask_next > tried;
  if ((o.live || stale) && !askBackedOff) {
    askTried = true;
    try {
      const ask = o.askRateLimits || require('./limits/codex').askRateLimits;
      f = figuresFromAppServer(await ask(Object.assign({}, o, { home: o.home || codexHome(o.env) })), o.now ? o.now() : Date.now());
      if (f) source = 'asked';
    } catch (e) { f = null; }
  }
  // an answer with no windows while windows stand (or the logs have them)
  // is a shape drifted, not a credits-only plan discovered: never wash the
  // windows away with it (red-blue 2026-12-21)
  if (f && !f.windows.length) {
    const log = gather(o);
    if ((log && log.windows.length) || (Array.isArray(base.windows) && base.windows.length)) { f = log; source = 'log'; }
  }
  if (!f) { f = gather(o); source = 'log'; }
  // Partial shape drift (red-blue 2026-12-21, narrowed by review the same
  // day): an asked answer carrying only some window lengths must not wash
  // away a still-running window it failed to report (the 5-hour row
  // vanishing). Only a window still running is kept, from the log snapshot
  // or the figures standing. The donor must not be another account's:
  // a donor naming a different plan never carries, and an asked answer
  // with no planType cannot prove any donor is its own account, so it
  // carries no old window at all (planType missing must not bring
  // another account's window in). A donor with no plan named -- figures
  // gathered before the plan was recorded -- may carry when the answer
  // names its plan (review 2026-12-21): requiring both sides to name it
  // meant such a record could never give its 5-hour window back and the
  // row vanished for good. An idle old window kept forever invented a
  // 5-hour row for a weekly-only plan and rode across an account switch,
  // and an over window is history. A kept window is an old figure: it
  // keeps its donor's `at` (its row ages by that), and the merged
  // figures carry the oldest donor's `at` too -- data-boundary rule 3:
  // old numbers never wear a new timestamp (a 6-hour-old 40% read 剛剛),
  // and a fresh window never wears the old one's age either.
  if (f && source === 'asked' && f.windows.length) {
    const have = new Set(f.windows.map((w) => w.window_minutes));
    const log = gather(o);
    const donors = [
      log && { windows: log.windows, at: log.at, plan: log.plan },
      { windows: base.windows, at: base.at, plan: base.plan },
    ].filter((d) => d && Array.isArray(d.windows) && Number.isFinite(d.at)
      && f.plan && (!d.plan || normPlan(d.plan) === f.plan));
    const kept = [];
    let keptAt = f.at;
    for (const d of donors) for (const w of d.windows) {
      if (!w || have.has(w.window_minutes)) continue;
      if (!(typeof w.resets_at === 'number' && w.resets_at * 1000 > tried)) continue;   // running only
      if (!Number.isFinite(w.used_percentage) || w.used_percentage < 0 || w.used_percentage > 1000) continue;
      if (!Number.isFinite(w.window_minutes) || w.window_minutes <= 0) continue;
      have.add(w.window_minutes);
      // the kept window's own time: the donor's, unless it already
      // carries an earlier one of its own (kept once before)
      const wat = Number.isFinite(w.at) && w.at > 0 && w.at <= d.at ? w.at : d.at;
      kept.push(Object.assign({}, w, { at: wat }));
      if (wat < keptAt) keptAt = wat;
    }
    if (kept.length) {
      f.windows = dedupeWindows(f.windows.concat(kept), f.at);
      const pick = (mins) => f.windows.find((w) => w.window_minutes === mins) || null;
      f.five_hour = pick(FIVE_HOUR_MINUTES); f.seven_day = pick(SEVEN_DAY_MINUTES);
      f.at = keptAt;   // the oldest figure in the merge is the figures' age
    }
  }
  // an asked answer with no planType does not inherit the old plan: the
  // account may have changed under it (red-blue 2026-12-21). A log
  // snapshot's missing plan still inherits - same logs, same account.
  if (f && source === 'log' && !f.plan && base.plan) f.plan = base.plan;
  // persist the backoff state on the paths that keep the claimed file:
  // a failed asking counts, a usable answer clears, no asking changes
  // nothing (the claimed write already carries base's fields)
  const askState = () => {
    if (!askTried) return null;
    if (source === 'asked') return { ask_fails: 0, ask_next: 0 };
    const fails = (Number.isFinite(base.ask_fails) ? base.ask_fails : 0) + 1;
    return { ask_fails: fails, ask_next: tried + Math.min(3600000, EVERY_MS * Math.pow(2, fails)) };
  };
  const keepClaimed = (r) => {
    const s = askState();
    if (s) writeKept(file, Object.assign({}, claimed, s));
    return r;
  };
  if (!f) return keepClaimed({ found: false, wrote: true });
  // an older snapshot never replaces a newer one (logs pruned, clock moved);
  // an asked answer is live knowledge even when a kept old window pulled
  // its `at` back to the donor's, so it still lands
  if (source !== 'asked' && Number.isFinite(base.at) && base.at >= f.at)
    return keepClaimed({ found: true, wrote: true, kept: true });
  // Fields a newer gatherer added ride along and v is never lowered
  // (data-boundary: fields are only added, adding one does not raise v --
  // an older gatherer rewriting the file must not strip what it does not
  // know, or the next newer reader loses it for good).
  const KNOWN = new Set(['v', 'at', 'plan', 'five_hour', 'seven_day', 'windows', 'reached', 'credits', 'source', 'tried', 'next', 'kick_at', 'ask_fails', 'ask_next']);
  const carried = {};
  for (const k of Object.keys(base)) if (!KNOWN.has(k)) carried[k] = base[k];
  const out = Object.assign(carried, { v: vOf(base) }, f, { source, tried, next: tried + EVERY_MS });
  const s = askState();
  if (s && s.ask_fails) { out.ask_fails = s.ask_fails; out.ask_next = s.ask_next; }
  // No asking this time (backed off, or the figures standing were fresh):
  // the backoff state stands too. Dropping it here let a newer log
  // snapshot wipe the backoff, so the failures never accumulated past
  // the first step and a not-signed-in app-server was spawned again at
  // the next stale kick (review 2026-12-21).
  else if (!askTried && Number.isFinite(base.ask_fails) && base.ask_fails > 0) {
    out.ask_fails = base.ask_fails;
    if (Number.isFinite(base.ask_next)) out.ask_next = base.ask_next;
  }
  return { found: true, wrote: writeKept(file, out) };
}

async function main(o = {}) {
  const file = fileOf(o), lock = file + '.gathering';
  if (!acquireLock(lock, LOCK_HARD_MS)) return false;
  try {
    const was = read(file), now = o.now ? o.now() : Date.now();
    // due, or a kick() claim not yet gathered (kick_at after the last tried)
    const claimed = Number.isFinite(was.kick_at) && was.kick_at <= now + FUTURE_MS
      && (!Number.isFinite(was.tried) || was.tried < was.kick_at);
    if (!due(was, now) && !claimed && !futureAt(was, now)) return false;   // future figures: gather to repair
    await gatherAndKeep(was, o);
    return true;
  } finally { releaseLock(lock); }
}

// Asked for by hand. -> {ok, asked, at, tried, error?, note?}
async function refresh(o = {}) {
  const file = fileOf(o), lock = file + '.gathering', now = o.now || (() => Date.now()), start = now();
  while (!acquireLock(lock, LOCK_HARD_MS)) {
    if (now() - start > 60000) return { ok: false, asked: false, error: '另一次蒐集一直沒有結束' };
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    const was = read(file), t = now();
    const of = (j, asked, error, note) => Object.assign(
      { ok: !error, asked, at: Number.isFinite(j.at) ? j.at : 0, tried: Number.isFinite(j.tried) ? j.tried : 0 },
      error ? { error } : {}, note ? { note } : {});
    if (throttled(was, t) && !futureAt(was, t)) {
      // throttled, and the figures may be older than that gathering: say so
      // instead of implying this press found them
      const stale = Number.isFinite(was.at) && Number.isFinite(was.tried) && was.at < was.tried - REFRESH_MIN_MS;
      return of(was, false, Number.isFinite(was.at) ? '' : '剛剛查過但找不到 Codex 的額度紀錄（這台電腦還沒有 Codex 回覆過），30 秒後再試',
        stale ? '30 秒內剛蒐集過，這次沒有再蒐集；顯示的是上次的數字' : '');
    }
    const got = await gatherAndKeep(was, Object.assign({}, o, { live: true }));
    const after = read(file);
    if (!got.wrote) return of(after, true, 'Codex 額度蒐集到了但寫不進去（' + file + '），顯示的還是舊數字');
    if (got.found) return of(after, true, '', got.kept ? '這次沒有找到比現有更新的 Codex 額度紀錄，顯示的是上次的數字' : '');
    // nothing new found, but older figures stand: that is an answer, said as one
    if (Number.isFinite(after.at)) return of(after, true, '', '這次沒有找到更新的 Codex 額度紀錄，顯示的是上次的數字');
    return of(after, true, '找不到 Codex 的額度紀錄：這台電腦的 Codex 還沒有回覆過，或紀錄格式變了');
  } finally { releaseLock(lock); }
}

module.exports = { kick, read, vOf, due, throttled, futureAt, fileOf, figures, figuresFromAppServer, dedupeWindows, normPlan, fromText, fromFile, logs, gather, gatherAndKeep, main, refresh, codexHome, cleanCredits, shortStr, FILE, EVERY_MS, REFRESH_MIN_MS, MAX_FILES, TAIL_BYTES, TAIL_MAX_BYTES, LOG_DAYS, FUTURE_MS, FIVE_HOUR_MINUTES, SEVEN_DAY_MINUTES };
if (require.main === module && process.argv[2] === '--ask') main().catch(() => {}).then(() => process.exit(0));
if (require.main === module && process.argv[2] === '--refresh') {
  refresh().catch((e) => ({ ok: false, asked: false, error: String((e && e.message) || e).slice(0, 200) }))
    .then((r) => { process.stdout.write(JSON.stringify(r) + '\n', () => process.exit(0)); });
}
