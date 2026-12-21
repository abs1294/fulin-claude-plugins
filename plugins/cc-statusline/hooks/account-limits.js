#!/usr/bin/env node
// The account's usage limits (5-hour and 7-day), asked of Claude Code itself
// after a conversation answered, and kept in state/account-limits.json: for the
// status line, and THE place every other plugin reads the limits from
// (session-board, goal2 -- nobody else gathers them). Fields are added to it,
// never changed, and adding one does not raise v (readers ignore unknown
// fields; v only marks the file shape's generation -- data-boundary.md's
// one rule, the same as codex-limits.js; unified 2026-12-21 after this
// header said the opposite). A rewrite carries fields it does not know
// and never lowers v, so an older gatherer does not strip a newer one's.
//
// Why: rate-limit-snapshots.json holds what each terminal session was LAST TOLD.
// A session rewrites that figure every 30s with the time of the writing, so an
// old one looks new (2026-11-24: a Mac showed 3% while the account was at 34%),
// and a conversation without a terminal (session-board, the desktop app) never
// writes there at all.
//
// How: a `get_usage` control request to `claude -p` -- no message is sent, no
// model runs, no transcript is written (measured on 2.1.330: 0 tokens, about 2s).
// None of the user's settings are loaded, so no hook and no plugin runs in it.
//
//   kick()                      called by the Stop hook: returns at once; starts
//                               this file with --ask when the last asking is
//                               older than EVERY_MS
//   node account-limits.js --ask   does the asking (detached, nobody waits for it)
//   node account-limits.js --refresh   asked for by hand (session-board's button, 1.11.0 on): asks now, not
//                               waiting out EVERY_MS - unless an asking began less than REFRESH_MIN_MS ago,
//                               then that one's answer is it; waits for an asking under way. Prints one
//                               line: {ok, asked (whether this one asked), at, tried, error?, note?} --
//                               the same contract as codex-limits.js / provider-limits.js: ok with a
//                               note when this asking got no answer but older figures stand, ok:false
//                               when there are no figures at all or they could not be written
//
// File: { v: 1, at, five_hour, seven_day, tried, none }
//       our own: none_at, when it was last said that there are no limits (gone once there are);
//                next, not asked before (written before asking: an asking that fails keeps to it);
//                kick_at, when kick() claimed an asking not yet done
//   at     ms, when Claude Code answered with these figures
//   a window: { used_percentage, resets_at (seconds) };
//             { used_percentage, resets_at: null } -- the account has this limit
//             and no window of it is running now: nothing to wait for;
//             null -- the account does not have this limit
//   tried  ms, the last asking, answered or not
//   none   true: the account has no such limits (an API key)
//   A window whose resets_at has passed is over: the reader tells.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { atomicWrite, acquireLock, releaseLock, sleepMs, STATE_DIR } = require('./lib-state');

// One file per account profile (2026-12-10, session-board's account queue): a conversation run under another
// CLAUDE_CONFIG_DIR is another account, and its figures belong in that profile's own state folder, not over
// the default account's. No CLAUDE_CONFIG_DIR = the file it always was. Only this file is per profile; the
// rest of the state stays where it was (the transcripts are shared between profiles, so per-session figures
// are the same whoever ran them).
const FILE = process.env.CLAUDE_CONFIG_DIR
  ? path.join(process.env.CLAUDE_CONFIG_DIR, 'cc-statusline', 'state', 'account-limits.json')
  : path.join(STATE_DIR, 'account-limits.json');
const EVERY_MS = 5 * 60000;          // not more often than this, failures included
const NONE_EVERY_MS = 3600000;       // an account without limits: not so often
const KEEP_MS = 24 * 3600000;        // figures this young are not given up for a "no limits"
const GIVE_UP_MS = 20000;
const END_MS = 3000;                 // let it end by itself: killed, it leaves its session files behind
const GUARD = 'CC_STATUSLINE_ASKING';
const REFRESH_MIN_MS = 30000;        // asked for by hand: not asked again within this (a button pressed three times is one asking)

const read = () => {
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) && j.v >= 1 ? j : {}; } catch (e) { return {}; }
};
const vOf = (j) => { const v = Number(j && j.v); return Number.isFinite(v) && v > 1 ? v : 1; };   // never lowered, never raised for a field added (codex-limits.js vOf)
const every = (j) => (Number.isFinite(j.none_at) ? NONE_EVERY_MS : EVERY_MS);
// A time further ahead than it can be (the clock was set back) does not hold the asking off.
const due = (j, now = Date.now()) => !(Number.isFinite(j.next) && j.next > now && j.next - now <= every(j));

// Asked again too soon? A `tried` in the future (the clock was set back) is
// still an asking that just happened for throttle purposes -- it does not let
// every press ask again. Only a tried absurdly far ahead may be repaired by
// a fresh asking. (The same rule as codex-limits.js throttled().)
const throttled = (j, t) => Number.isFinite(j.tried)
  && (j.tried <= t ? t - j.tried < REFRESH_MIN_MS : j.tried - t <= EVERY_MS);
// Written and read back: an asking that cannot land its figures must say so.
const writeKept = (j) => {
  if (!atomicWrite(FILE, JSON.stringify(j))) return false;
  const back = read();
  return back.tried === j.tried && (j.at === undefined || back.at === j.at);
};

// The claim lock is held only for a read-modify-write; retry briefly
// instead of giving up at the first busy lock.
const acquireRetry = (lock) => {
  for (let i = 0; i < 50; i++) {
    if (acquireLock(lock, 180000)) return true;
    sleepMs(20);
  }
  return false;
};
const futureAt = (j, t) => Number.isFinite(j.at) && j.at > t + 60000;

function kick(o = {}) {
  const now = o.now ? o.now() : Date.now(), lock = FILE + '.kick';
  let was = null;
  // A claim whose asker never started must not hold the asking off: put
  // back what was there before the claim (only if it is still this claim).
  const clearClaim = () => {
    try {
      if (!acquireRetry(lock)) return;
      try {
        const cur = read();
        if (cur.kick_at !== now) return;
        const back = Object.assign({}, cur, { v: vOf(cur), tried: Number.isFinite(cur.tried) ? cur.tried : 0 });
        if (was && Number.isFinite(was.next)) back.next = was.next; else delete back.next;
        if (was && Number.isFinite(was.kick_at)) back.kick_at = was.kick_at; else delete back.kick_at;
        writeKept(back);
      } finally { releaseLock(lock); }
    } catch (e) {}
  };
  try {
    if (process.env[GUARD]) return false;
    if (!acquireRetry(lock)) return false;   // another hook is claiming this asking
    try {
      was = read();
      if (!due(was, now) && !futureAt(was, now)) return false;
      // Claim before spawning (next + kick_at on disk first), so a burst of
      // Stop hooks spawns one asker, not one each (2026-12-19 review).
      if (!writeKept(Object.assign({}, was, { v: vOf(was), tried: Number.isFinite(was.tried) ? was.tried : 0, next: now + every(was), kick_at: now }))) return false;
    } finally { releaseLock(lock); }
    let child;
    try {
      child = (o.spawn || spawn)(process.execPath, [__filename, '--ask'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.homedir(), env: Object.assign({}, process.env, { [GUARD]: '1' }) });
    } catch (e) { clearClaim(); return false; }
    if (child && typeof child.on === 'function') child.on('error', clearClaim);
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  } catch (e) { return false; }
}

// The answer -> {five_hour, seven_day}, or {none: true}, or null (not an answer: also one with
// a window that cannot be read, which is not the same as an account without it).
// Its times carry fractions of a second that the status line's do not: to the
// minute, so both count as the same window.
function windows(r) {
  if (!r || typeof r !== 'object') return null;
  if (r.rate_limits_available === false) return { none: true };
  const u = r.rate_limits;
  if (!u || typeof u !== 'object') return null;
  const win = (w) => {
    if (w === null || w === undefined) return null;
    if (typeof w !== 'object' || !('utilization' in w) || !('resets_at' in w)) return undefined;
    const pct = w.utilization === null || w.utilization === undefined ? 0 : w.utilization;
    if (w.resets_at === null || w.resets_at === undefined) return typeof pct === 'number' ? { used_percentage: pct, resets_at: null } : undefined;
    const at = Math.round(Date.parse(w.resets_at) / 60000) * 60;
    return Number.isFinite(at) && typeof w.utilization === 'number' ? { used_percentage: w.utilization, resets_at: at } : undefined;
  };
  const out = { five_hour: win(u.five_hour), seven_day: win(u.seven_day) };
  return out.five_hour === undefined || out.seven_day === undefined || !(out.five_hour || out.seven_day) ? null : out;
}

// What a window in the file says now: 'none' (the account does not have it), 'idle' (has it, none
// running), 'running', 'over' (its time has passed: nothing is known any more), or '' (not a window;
// one that far ahead is garbage).
const MAX_FUTURE_SEC = 8 * 86400;
function stateOf(w, nowSec = Math.floor(Date.now() / 1000)) {
  if (w === null || w === undefined) return 'none';
  if (typeof w !== 'object' || typeof w.used_percentage !== 'number') return '';
  if (w.resets_at === null) return 'idle';
  if (typeof w.resets_at !== 'number' || w.resets_at - nowSec > MAX_FUTURE_SEC) return '';
  return w.resets_at > nowSec ? 'running' : 'over';
}
// The answer to go by, or null: one that was given, and of which at least one window still says something
// - or that there are none on this account (then it has neither window).
function current(now = Date.now()) {
  const a = read();
  if (a.none === true && Number.isFinite(a.none_at) && a.none_at <= now + 60000) return { at: a.none_at, five_hour: null, seven_day: null };
  const says = (w) => ['idle', 'running'].includes(stateOf(w, Math.floor(now / 1000)));
  return Number.isFinite(a.at) && a.at <= now + 60000 && (says(a.five_hour) || says(a.seven_day)) ? a : null;
}

// The Claude Code to ask: the one whose hook this is, then the usual place, then PATH.
function claude() {
  const win = process.platform === 'win32', bin = path.join(os.homedir(), '.local', 'bin');
  const runs = (f) => { try { return !!f && fs.statSync(f).isFile() && !(win && !/\.exe$/i.test(f)); } catch (e) { return false; } };
  const exec = process.env.CLAUDE_CODE_EXECPATH;
  if (runs(exec) && /claude/i.test(path.basename(exec))) return { file: exec, shell: false };
  const own = path.join(bin, win ? 'claude.exe' : 'claude');
  if (runs(own)) return { file: own, shell: false };
  return { file: 'claude', shell: win };   // (Windows: an npm install is claude.cmd, which only a shell runs)
}

// -> Promise of the response, or null
function ask() {
  return new Promise((resolve) => {
    let p = null, buf = '', done = false;
    const finish = (v) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (!p || p.exitCode !== null || p.signalCode !== null) return resolve(v);
      // Resolves only after the process is reaped (review 2026-12-21, the
      // codex asking's rule): resolving right after kill() let the
      // gatherer's process.exit(0) run first, and a claude that ignored
      // SIGTERM was left orphaned. The timers are ref'd on purpose --
      // unref'd, beside a silent child they can be the only handles left
      // and the process exits before they fire.
      let hard = null, harder = null;
      const settle = () => { clearTimeout(hard); clearTimeout(harder); resolve(v); };
      hard = setTimeout(() => {
        if (p.exitCode !== null || p.signalCode !== null) return settle();
        try {
          if (process.platform === 'win32' && p.pid) {
            require('child_process').spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
            return settle();
          }
          p.kill();
        } catch (e) { return settle(); }
        harder = setTimeout(() => {
          try { if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); } catch (e) {}
          harder = setTimeout(settle, 500);   // wait for the death itself, bounded (the exit listener settles sooner)
        }, 500);
      }, END_MS);
      p.once('exit', settle);
      try { p.stdin.end(); } catch (e) {}
    };
    const timer = setTimeout(() => finish(null), GIVE_UP_MS);
    const c = claude(), args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--tools', ''];
    // What ties a process to the conversation this hook ran in is not handed on.
    const env = Object.assign({}, process.env, { [GUARD]: '1' });
    // Nor is what makes one conversation pay another way (an API key, Bedrock, Vertex...): what is
    // asked about is the account signed in to this profile (CLAUDE_CONFIG_DIR stays: it says which).
    for (const k of Object.keys(env)) if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_USE_[A-Z_]+|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(SESSION_ID|SESSION_ATTENDED|ENTRYPOINT|CHILD_SESSION|CHILD_NOTES_DIR|BRIDGE_SESSION_ID|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH))$/i.test(k)) delete env[k];   // (i: Windows does not tell case)
    try { p = spawn(c.file, c.shell ? args.map((a) => a || '""') : args, { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env, shell: c.shell }); } catch (e) { return finish(null); }
    p.on('error', () => finish(null));
    p.on('exit', () => finish(null));
    p.stdin.on('error', () => {});
    p.stdout.on('data', (d) => {
      buf += d;
      for (let k; (k = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        let e; try { e = JSON.parse(line); } catch (x) { continue; }
        if (e && e.type === 'control_response') { const r = e.response; return finish(r && r.subtype === 'success' && r.response ? r.response : null); }
      }
    });
    p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}

// One asking, the lock held: the file brought up to date.
// -> {answered, wrote}: answered = Claude Code answered; wrote = the file
// could be written at all (a success nobody can read back is not a success).
async function askAndKeep(was) {
    const tried = Date.now();
    // Future-stamped figures are garbage an asking repairs, not figures to
    // keep (they would win every comparison and freeze the file).
    const base = futureAt(was, tried) ? {} : was;
    const claimed = Object.assign({}, base, { v: vOf(base), tried, next: tried + every(base) });   // first: one that fails is not tried again at once
    delete claimed.kick_at;   // the claim kick() left is spent
    if (!writeKept(claimed)) return { answered: false, wrote: false };
    const w = windows(await ask());
    if (!w) return { answered: false, wrote: true };
    const at = Date.now();
    // "No limits" is also what is said while nobody is signed in: it does not wipe out figures of today.
    if (w.none && Number.isFinite(base.at) && at - base.at < KEEP_MS) {
      const kept = Object.assign({}, base, { v: vOf(base), tried, none_at: at, next: tried + NONE_EVERY_MS });
      delete kept.kick_at;
      return { answered: true, wrote: writeKept(kept), kept: true };
    }
    const KNOWN = new Set(['v', 'at', 'five_hour', 'seven_day', 'tried', 'none', 'none_at', 'next', 'kick_at']);
    const carried = {}; for (const k of Object.keys(base)) if (!KNOWN.has(k)) carried[k] = base[k];
    return { answered: true, wrote: writeKept(w.none
      ? Object.assign(carried, { v: vOf(base), none: true, none_at: at, tried, next: tried + NONE_EVERY_MS })
      : Object.assign(carried, { v: vOf(base), at, five_hour: w.five_hour, seven_day: w.seven_day, tried, next: tried + EVERY_MS })) };
}

async function main() {
  const lock = FILE + '.asking';
  if (!acquireLock(lock, 180000)) return;   // another is asking
  try {
    const was = read(), now = Date.now();
    // due, or a kick() claim not yet asked (kick_at after the last tried)
    const claimed = Number.isFinite(was.kick_at) && was.kick_at <= now + 60000
      && (!Number.isFinite(was.tried) || was.tried < was.kick_at);
    if (!due(was, now) && !claimed && !futureAt(was, now)) return;   // future figures: ask to repair
    await askAndKeep(was);
  } finally { releaseLock(lock); }
}

// Asked for by hand. -> {ok, asked, at, tried, error?, note?}
async function refresh(now = () => Date.now()) {
  const lock = FILE + '.asking', start = now();
  // another asking under way (a conversation just answered, or the button pressed a moment ago): its answer is awaited
  while (!acquireLock(lock, 180000)) {
    if (now() - start > GIVE_UP_MS + END_MS + 5000) return { ok: false, asked: false, error: '另一次查詢一直沒有結束' };
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    const was = read(), t = now();
    const of = (j, asked, error, note) => Object.assign({ ok: !error, asked, at: Number.isFinite(j.at) ? j.at : 0, tried: Number.isFinite(j.tried) ? j.tried : 0 }, j.none === true ? { none: true } : {}, error ? { error } : {}, note ? { note } : {});
    if (throttled(was, t) && !futureAt(was, t)) {   // asked just now: not again
      // ... and answered then? (an answer is written after its asking: at, or none_at for "no limits", not before tried)
      const answered = (Number.isFinite(was.at) && was.at >= was.tried) || (Number.isFinite(was.none_at) && was.none_at >= was.tried);
      if (answered) return of(was, false, '');
      // no answer then, but older figures stand: ok, said as the old figures
      if (Number.isFinite(was.at) || was.none === true) return of(was, false, '', '30 秒內剛查過但 Claude Code 沒有回答，顯示的是上次的數字');
      return of(was, false, '剛剛查過但 Claude Code 沒有回答，30 秒後再試');
    }
    const got = await askAndKeep(was), after = read();
    if (!got.wrote) return of(after, true, 'Claude 額度查到了但寫不進去（' + FILE + '），顯示的還是舊數字');
    if (got.answered) return of(after, true, '', got.kept ? '這次查到的是「沒有這種額度」，顯示的還是上次的數字' : '');
    if (Number.isFinite(after.at) || after.none === true) return of(after, true, '', '這次 Claude Code 沒有回答，顯示的是上次的數字');
    return of(after, true, 'Claude Code 沒有回答（沒有登入、沒有網路，或太久沒回應）');
  } finally { releaseLock(lock); }
}

module.exports = { kick, read, current, stateOf, due, throttled, futureAt, windows, refresh, FILE, EVERY_MS, NONE_EVERY_MS, REFRESH_MIN_MS };
if (require.main === module && process.argv[2] === '--ask') main().catch(() => {}).then(() => process.exit(0));
if (require.main === module && process.argv[2] === '--refresh') {
  refresh().catch((e) => ({ ok: false, asked: false, error: String((e && e.message) || e).slice(0, 200) }))
    .then((r) => { process.stdout.write(JSON.stringify(r) + '\n', () => process.exit(0)); });
}
