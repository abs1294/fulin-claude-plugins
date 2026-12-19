#!/usr/bin/env node
// Codex's usage limits (the 5-hour and 7-day windows), gathered from Codex's own
// session logs and kept in state/codex-limits.json: THE place every other plugin
// reads Codex's limits from (docs/data-boundary.md, 2026-12-19; session-board's
// quota card). Fields are added, never changed; v goes up when one is added.
//
// Why from the logs: Codex learns the numbers from the server's reply headers
// and writes a rate_limits snapshot into every session's rollout file
// (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, $CODEX_HOME replaces ~/.codex)
// after each reply, as a token_count event. There is no local command that
// prints them without running a turn, and running one to ask would spend the
// very quota being measured. So the newest snapshot in the newest logs is the
// figure, and `at` is when that reply came back -- as fresh as the last Codex
// reply on this machine, said as such wherever it is shown. The format is not
// documented by OpenAI; parsing is defensive and an unrecognized shape yields
// nothing rather than a wrong number.
//
// Only the rate_limits object is read out of a log line: no conversation text,
// no token counts, nothing else leaves the file (data-boundary: content is not
// usage). A snapshot whose limit_id is not "codex" is a separate bucket (one
// model's own limit, e.g. Spark) and is skipped: it can read 0% while the
// account's general limit does not.
//
//   kick()                      called by the Stop hook beside account-limits:
//                               returns at once; starts this file with --ask
//                               when the last gathering is older than EVERY_MS
//   node codex-limits.js --ask     gathers (detached, nobody waits for it)
//   node codex-limits.js --refresh asked for by hand (session-board's button):
//                               gathers now unless one began less than
//                               REFRESH_MIN_MS ago. Prints one line:
//                               {ok, asked, at, tried, error}
//
// File: { v: 1, at, plan, five_hour, seven_day, windows, reached, credits, tried }
//       our own: next, not gathered before (written before gathering)
//   at      ms, when the reply carrying these figures came back
//   a window: { used_percentage, resets_at (seconds), window_minutes };
//             null -- the plan has no such window (or Codex did not report one)
//   windows every window reported, as [{window_minutes, used_percentage,
//           resets_at}], shortest first: five_hour/seven_day are the 300- and
//           10080-minute ones picked out of it; a plan with other lengths is
//           still shown truthfully from this list
//   plan    plan_type as Codex wrote it ("plus", "pro", ...), '' when absent
//   reached rate_limit_reached_type, null when no limit is hit
//   credits {has_credits, unlimited, balance} as reported, or null
//   tried   ms, the last gathering, found or not
//   A window whose resets_at has passed is over: the reader tells.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { atomicWrite, acquireLock, releaseLock, STATE_DIR } = require('./lib-state');

const FILE = path.join(STATE_DIR, 'codex-limits.json');
const EVERY_MS = 5 * 60000;          // not more often than this, failures included
const REFRESH_MIN_MS = 30000;        // asked for by hand: not gathered again within this
const TAIL_BYTES = 2 * 1024 * 1024;  // how much of a log's end is read: snapshots come after every reply
const MAX_FILES = 24;                // newest logs looked at: the newest with a snapshot wins

const codexHome = (env = process.env) => env.CODEX_HOME || path.join(os.homedir(), '.codex');

const read = (file = FILE) => {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) && j.v >= 1 ? j : {}; } catch (e) { return {}; }
};
const due = (j, now = Date.now()) => !(Number.isFinite(j.next) && j.next > now && j.next - now <= EVERY_MS);

function kick() {
  try {
    if (!due(read())) return false;
    spawn(process.execPath, [__filename, '--ask'], { detached: true, stdio: 'ignore', windowsHide: true, cwd: os.homedir(), env: process.env })
      .on('error', () => {}).unref();
    return true;
  } catch (e) { return false; }
}

// One window of a snapshot -> {used_percentage, resets_at, window_minutes} or null.
// Older Codex wrote resets_in_seconds (from the event's time) instead of resets_at.
function win(w, atMs) {
  if (!w || typeof w !== 'object') return null;
  const pct = w.used_percent, mins = w.window_minutes;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 1000) return null;
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return null;
  let resets = null;
  if (typeof w.resets_at === 'number' && Number.isFinite(w.resets_at)) resets = Math.round(w.resets_at);
  else if (typeof w.resets_in_seconds === 'number' && Number.isFinite(w.resets_in_seconds)) resets = Math.round(atMs / 1000 + w.resets_in_seconds);
  return { used_percentage: pct, resets_at: resets, window_minutes: mins };
}

// A rate_limits object -> the figures, or null (not the account's general limit,
// or nothing in it that can be read). atMs: when the reply came back.
function figures(rl, atMs) {
  if (!rl || typeof rl !== 'object' || Array.isArray(rl)) return null;
  if (rl.limit_id !== undefined && rl.limit_id !== null && rl.limit_id !== 'codex') return null;   // one model's own bucket
  const windows = [win(rl.primary, atMs), win(rl.secondary, atMs)].filter(Boolean)
    .sort((a, b) => a.window_minutes - b.window_minutes);
  if (!windows.length) return null;
  const pick = (mins) => windows.find((w) => w.window_minutes === mins) || null;
  const c = rl.credits && typeof rl.credits === 'object' ? rl.credits : null;
  return {
    at: atMs,
    plan: typeof rl.plan_type === 'string' ? rl.plan_type : '',
    five_hour: pick(300), seven_day: pick(10080), windows,
    reached: typeof rl.rate_limit_reached_type === 'string' ? rl.rate_limit_reached_type : null,
    credits: c ? { has_credits: !!c.has_credits, unlimited: !!c.unlimited, balance: c.balance === undefined ? null : c.balance } : null,
  };
}

// The newest snapshot in one log's tail, or null. Only lines carrying a
// token_count event are parsed; of those, only rate_limits is taken.
function fromText(text) {
  let best = null;
  for (const line of String(text).split('\n')) {
    if (!line.includes('"rate_limits"') || !line.includes('"token_count"')) continue;
    let e; try { e = JSON.parse(line); } catch (x) { continue; }
    const p = e && e.payload;
    if (!p || p.type !== 'token_count') continue;
    const atMs = Date.parse(e.timestamp);
    if (!Number.isFinite(atMs)) continue;
    const f = figures(p.rate_limits, atMs);
    if (f && (!best || f.at > best.at)) best = f;
  }
  return best;
}

function tail(file) {
  let fd = null;
  try {
    const size = fs.statSync(file).size, len = Math.min(size, TAIL_BYTES);
    if (!len) return '';
    fd = fs.openSync(file, 'r');
    const b = Buffer.allocUnsafe(len);
    fs.readSync(fd, b, 0, len, size - len);
    return b.toString('utf8');
  } catch (e) { return ''; } finally { if (fd !== null) try { fs.closeSync(fd); } catch (e) {} }
}

// The newest rollout logs under <codexHome>/sessions (YYYY/MM/DD), newest first.
function logs(home) {
  const root = path.join(home, 'sessions'), out = [];
  const walk = (dir, depth) => {
    let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (n.isDirectory()) { if (depth < 4) walk(p, depth + 1); }
      else if (/^rollout-.*\.jsonl$/.test(n.name)) { try { out.push({ p, m: fs.statSync(p).mtimeMs }); } catch (e) {} }
    }
  };
  walk(root, 0);
  return out.sort((a, b) => b.m - a.m).slice(0, MAX_FILES).map((x) => x.p);
}

// -> the newest figures across the recent logs, or null (Codex never ran here,
// or no log carries a snapshot yet: a session with no reply has none)
function gather(o = {}) {
  const home = o.home || codexHome(o.env);
  let best = null;
  for (const f of (o.files || logs(home))) {
    const got = fromText(tail(f));
    if (got && (!best || got.at > best.at)) best = got;
    // a snapshot from the newest log is the account's latest word; older logs
    // are only for when the newest sessions have had no reply yet
    if (best && Date.now() - best.at < EVERY_MS) break;
  }
  return best;
}

async function gatherAndKeep(was, o = {}) {
  const tried = Date.now(), file = o.file || FILE;
  atomicWrite(file, JSON.stringify(Object.assign({}, was, { v: 1, tried, next: tried + EVERY_MS })));   // first: a failure is not retried at once
  const f = gather(o);
  if (!f) return false;
  // an older snapshot never replaces a newer one (logs pruned, clock moved)
  if (Number.isFinite(was.at) && was.at > f.at) return true;
  atomicWrite(file, JSON.stringify(Object.assign({ v: 1 }, f, { tried, next: tried + EVERY_MS })));
  return true;
}

async function main() {
  const lock = FILE + '.gathering';
  if (!acquireLock(lock, 60000)) return;
  try { const was = read(); if (due(was)) await gatherAndKeep(was); } finally { releaseLock(lock); }
}

// Asked for by hand. -> {ok, asked, at, tried, error}
async function refresh(o = {}) {
  const file = o.file || FILE, lock = file + '.gathering', now = o.now || (() => Date.now()), start = now();
  while (!acquireLock(lock, 60000)) {
    if (now() - start > 30000) return { ok: false, asked: false, error: '另一次蒐集一直沒有結束' };
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    const was = read(file), t = now();
    const of = (j, asked, error) => Object.assign({ ok: !error, asked, at: Number.isFinite(j.at) ? j.at : 0, tried: Number.isFinite(j.tried) ? j.tried : 0 }, error ? { error } : {});
    if (Number.isFinite(was.tried) && was.tried <= t && t - was.tried < REFRESH_MIN_MS) {
      return of(was, false, Number.isFinite(was.at) ? '' : '剛剛查過但找不到 Codex 的額度紀錄（這台電腦還沒有 Codex 回覆過），30 秒後再試');
    }
    const got = await gatherAndKeep(was, o);
    return of(read(file), true, got ? '' : '找不到 Codex 的額度紀錄：這台電腦的 Codex 還沒有回覆過，或紀錄格式變了');
  } finally { releaseLock(lock); }
}

module.exports = { kick, read, due, figures, fromText, gather, refresh, codexHome, FILE, EVERY_MS, REFRESH_MIN_MS };
if (require.main === module && process.argv[2] === '--ask') main().catch(() => {}).then(() => process.exit(0));
if (require.main === module && process.argv[2] === '--refresh') {
  refresh().catch((e) => ({ ok: false, asked: false, error: String((e && e.message) || e).slice(0, 200) }))
    .then((r) => { process.stdout.write(JSON.stringify(r) + '\n', () => process.exit(0)); });
}
