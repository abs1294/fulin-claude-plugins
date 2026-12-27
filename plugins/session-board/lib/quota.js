'use strict';
// How much of the account's usage limits is used: the 5-hour and 7-day windows. Global to the account, not per session.
//
// Gathered by cc-statusline (1.9.0 and later), only read here (2026-11-24: 蒐集資料讓 cc-statusline 做，看板只讀), from the one
// file it keeps for everybody: ~/.claude/cc-statusline/state/account-limits.json, what Claude Code answered when asked, after
// an answer of a conversation in a terminal or on the board -
//   {v (1; without it: too old), at (ms), five_hour, seven_day, none}; a window {used_percentage, resets_at (s)}, resets_at null: none running now;
//   null: the account has no such limit; none: true: it has none at all (an API key)
// What each session was last told (rate-limit-snapshots.json) is cc-statusline's own: how old that is nobody can tell.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FILE = path.join(os.homedir(), '.claude', 'cc-statusline', 'state', 'account-limits.json');
const FIVE_HOUR_MINUTES = 300, SEVEN_DAY_MINUTES = 7 * 24 * 60;   // the two windows by length, in minutes
// One file per account profile (2026-12-10, lib/accounts.js): cc-statusline keeps the figures for the account
// a conversation ran under in that profile's own cc-statusline/state. No config dir = the default account,
// the file it always was.
const fileFor = (configDir) => configDir ? path.join(configDir, 'cc-statusline', 'state', 'account-limits.json') : FILE;

// What a window says now, as cc-statusline tells it: none (the account has no such limit), idle (none running), running, over
// (its time has passed), '' (not a window, or one absurdly far ahead).
function stateOf(w, nowSec) {
  if (w === null || w === undefined) return 'none';
  if (typeof w !== 'object' || typeof w.used_percentage !== 'number' || !Number.isFinite(w.used_percentage)
    || w.used_percentage < 0 || w.used_percentage > 1000) return '';
  if (w.resets_at === null) return 'idle';
  if (typeof w.resets_at !== 'number' || w.resets_at - nowSec > 8 * 86400) return '';
  return w.resets_at > nowSec ? 'running' : 'over';
}
// The parsed interface file, kept by size+mtime (review 2026-12-21): one
// /api/quota poll asked for the same few small files over twenty times
// (relayDue, quota, waitFor, accountsView's view/queue/sources each
// re-reading every account's and provider's file), and every open page
// polls it every 15 seconds. Only the parse is kept -- running/over/
// future are still judged against `now` on every look, and a rewritten
// file (new size or mtime; the gatherers write atomically) is re-read.
// A file gone or unreadable clears its entry, never serves the old parse.
const parsedCache = new Map();
const parseFile = (file) => {
  let st; try { st = fs.statSync(file); } catch (e) { parsedCache.delete(file); return null; }
  const tag = st.ino + ':' + st.size + ':' + st.mtimeMs, seen = parsedCache.get(file);
  // a file changed in the last moments is read again: rewritten in place with the same
  // size within one mtime tick, its tag is unchanged though its figures are not (measured
  // 2026-12-21: 88 of 200 such rewrites read the old parse)
  if (seen && seen.tag === tag && Date.now() - st.mtimeMs > 2000) return seen.j;
  let j = null; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  if (parsedCache.size > 64) parsedCache.clear();
  parsedCache.set(file, { tag, j });
  return j;
};
const load = (file, now) => {
  const a = parseFile(file);
  if (!a || typeof a !== 'object' || Array.isArray(a) || !(a.v >= 1)) return null;   // (no v: of before cc-statusline 1.9.0, not kept up to date)
  if (a.none === true) return { none: true };
  if (!Number.isFinite(a.at) || a.at <= 0 || a.at > now + 60000) return null;
  return { at: a.at, w5: a.five_hour, w7: a.seven_day, s5: stateOf(a.five_hour, now / 1000), s7: stateOf(a.seven_day, now / 1000) };
};
// -> {fiveHour, sevenDay: {pct, resetsAt (ms)} | null (none, or not running, or over),
//     fiveHourState: 'running' | 'idle' | 'over' | 'none' | '' -- whether the account has a
//     5-hour window at all, so the card keeps its row (marked reset/idle) instead of the
//     row vanishing and reading as "no 5-hour quota" (2026-12-21); 'none' invents no row,
//     seenAt: when Claude Code said so (ms, 0: never), from: 'asked' | 'none' | ''}
function readQuota(file = FILE, now = Date.now()) {
  const a = load(file, now); if (!a || a.none) return { fiveHour: null, sevenDay: null, fiveHourState: a ? 'none' : '', sevenDayState: a ? 'none' : '', seenAt: 0, from: a ? 'none' : '' };
  // pct is what is shown (rounded, never over 100); rawPct is what is judged
  // by (99.6% shows 100% but is not used up, 2026-12-19 review)
  const win = (w, st) => (st === 'running' ? { pct: Math.min(100, Math.max(0, Math.round(w.used_percentage))), rawPct: w.used_percentage, resetsAt: w.resets_at * 1000 } : null);
  return { fiveHour: win(a.w5, a.s5), sevenDay: win(a.w7, a.s7), fiveHourState: a.s5, sevenDayState: a.s7, seenAt: a.at, from: 'asked' };
}

// "After the limit resets": which one that is (2026-11-24: 帳號沒有 5 小時額度時也改等 7 天; the same in goal2's delaylocal).
// -> {window: '5h' | '7d', at (ms), pct, full: the 7-day one is used up} or {error}
function waitFor(file = FILE, now = Date.now()) {
  const a = load(file, now), used = (w, st) => (st === 'running' || st === 'idle') && w.used_percentage >= 100;
  if (!a) return { error: '沒有額度資料，不知道什麼時候重置：需要 cc-statusline（1.9.0 以上），裝好或更新之後，下一次問答結束就會有' };
  if (a.none) return { error: '這個帳號沒有額度限制，不用等，直接選一個時間就好' };
  if (!a.s5 || !a.s7) return { error: '額度資料的格式不認得，請更新看板或 cc-statusline；先直接選一個時間' };
  if (a.s5 === 'none' && a.s7 === 'none') return { error: '查到的額度裡沒有可以等的，請直接選一個時間' };
  const five = { window: '5h', w: a.w5, st: a.s5, word: '5 小時' }, seven = { window: '7d', w: a.w7, st: a.s7, word: '7 天' };
  // which one: the 7-day one when it is used up (nothing runs before it resets, whatever the 5-hour one does); else the 5-hour
  // one, or where the account does not have that, the 7-day one
  const it = used(a.w7, a.s7) || a.s5 === 'none' ? seven : five, other = it === seven ? five : seven, full = it === seven && used(a.w7, a.s7);
  // what it says: running - wait; used up and not known until when; none running or just over - no need, if told within a day
  const of = (x, more) => Object.assign({ window: x.window, at: x.w.resets_at * 1000, pct: Math.round(x.w.used_percentage) }, more);
  if (it.st === 'running') return full && other.st === 'running' && other.w.resets_at > it.w.resets_at ? of(other) : of(it, full ? { full: true } : {});
  if (used(it.w, it.st)) return { error: it.word + '額度用完了，但查不到什麼時候重置。請直接選一個時間' };
  if (now - a.at < 86400000) return { error: '現在沒有 ' + it.word + '額度在計時（沒用到，或已經重置了），不用等，直接選一個時間就好' };
  return { error: '額度資料太舊，不知道現在的額度（有問答結束時 cc-statusline 才會再查）。請直接選一個時間' };
}

// Asked for by hand (the ↻ beside 「N 分鐘前」, asked 2026-11-28): cc-statusline asks Claude Code now - the board does
// not ask itself (usage is gathered only by cc-statusline: its `hooks/account-limits.js --refresh`, 1.11.0 on). That one
// does not ask again within 30 seconds of the last asking, and waits for one under way; here, presses while one is under
// way are that one.
const TOOL = path.join('hooks', 'account-limits.js');
const PROVIDER_TOOL = path.join('hooks', 'provider-limits.js');
// One limits file per quota provider (cc-statusline hooks/limits/, 2026-12-19):
// state/<id>-limits.json, same window shape whoever gathered it. Claude's is
// account-limits.json (per account profile); the rest sit beside it. The id
// is a file name, so it is checked against the same whitelist cc-statusline
// writes by -- anything else names no file at all.
const PROVIDER_ID_OK = /^[a-z][a-z0-9-]{0,31}$/;
const providerFile = (id) => PROVIDER_ID_OK.test(String(id || ''))
  ? path.join(os.homedir(), '.claude', 'cc-statusline', 'state', id + '-limits.json') : null;
// A provider window's state, by its own length: stateOf's 8-day ceiling is
// Claude's (its longest window is 7 days); a provider with a monthly window
// resets legitimately up to a month out, and dropping it would hide the very
// limit that binds (2026-12-19 review). The ceiling is the window's own
// length plus a day, and a window length itself must be sane.
function providerStateOf(w, nowSec) {
  if (w === null || w === undefined) return 'none';
  // a pct outside 0..1000 is not a reading (the gatherer's own bound)
  if (typeof w !== 'object' || typeof w.used_percentage !== 'number' || !Number.isFinite(w.used_percentage)
    || w.used_percentage < 0 || w.used_percentage > 1000) return '';
  if (typeof w.window_minutes !== 'number' || !Number.isFinite(w.window_minutes) || w.window_minutes <= 0 || w.window_minutes > 366 * 1440) return '';
  if (w.resets_at === null) return 'idle';
  if (typeof w.resets_at !== 'number' || !Number.isFinite(w.resets_at) || w.resets_at - nowSec > w.window_minutes * 60 + 86400) return '';
  return w.resets_at > nowSec ? 'running' : 'over';
}
const shortStr = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n) : '';
function cleanCredits(c, resetWindows) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const b = c.balance;
  // as the gatherer keeps it (cc-statusline cleanCredits): a balance that is
  // not numeric was not reported, and an empty shell -- no flag, no balance
  // -- is no figures at all, not a credits-only plan (2026-12-19 third review)
  // one type out, whatever came in (review 2026-12-21): a balance said
  // as the string "0" and one said as the number 0 are the same figure,
  // and keeping the string form let the two be judged differently
  // downstream. A numeric string is kept as its number.
  const balance = typeof b === 'number' && Number.isFinite(b) ? b
    : typeof b === 'string' && b.trim() !== '' && Number.isFinite(Number(b)) ? Number(b) : null;
  const out = { has_credits: !!c.has_credits, unlimited: !!c.unlimited, balance };
  // has_credits:false with no balance is an account that never bought
  // add-on credits -- the ordinary state, not exhaustion (review
  // 2026-12-21); an empty shell like that is no figures at all. The same
  // state reported as balance:"0" beside windows that have all reset or
  // gone idle is that shell too (an old file written while a window still
  // ran reaches here exactly so) -- dropped, never judged used up; only
  // a credits-only plan (no windows reported) keeps a zero balance.
  if (!out.has_credits && !out.unlimited && out.balance === null) return null;
  if (resetWindows && !out.has_credits && !out.unlimited && Number(out.balance) <= 0) return null;
  return out;
}
// A non-Claude provider's figures, read the same way as Claude's: running
// windows only (every length reported, duplicates keeping the highest
// reading), seenAt is when the provider last said so, unknown carries the
// gatherer's reason in words when there are no figures. Figures stamped in
// the future are not believed, and an unknown reason is only carried from a
// file that holds no figures -- never pasted over real ones.
// A provider nothing gathers figures for in this version, and why, in the words shown: its quota is unknown, said
// with this reason - no file is read for it (a file of that name could only be something else's) and nothing is
// asked of cc-statusline (which has no module for it). None in this version: Antigravity's are gathered by
// cc-statusline (hooks/limits/antigravity.js asks `agy usage`, 1.21.0 on) and read here as every other provider's.
const NOT_GATHERED = {};
function readProviderQuota(id, file = providerFile(id), now = Date.now()) {
  // Copilot before cc-statusline ever gathered: no file yet, but the reason
  // there are no figures is already known and said from the first look, not
  // only after a ↻ writes it (2026-12-19 second review). The gatherer's own
  // unknown, once written, is the one carried.
  // (the words cc-statusline's limits/<id>.js would say, before anything was gathered)
  const notGathered = Object.prototype.hasOwnProperty.call(NOT_GATHERED, id) ? NOT_GATHERED[id] : '';
  const firstUnknown = id === 'copilot' ? 'GitHub 沒有公開的本機額度來源，剩餘 AI Credits 查不到'
    : id === 'gemini' ? 'Gemini 額度要向 Google 查、需要它的登入憑證，看板不讀別人的憑證'
    // (Antigravity's are asked for, not gathered in the background: until the first asking there is no file)
    : id === 'antigravity' ? 'Antigravity 的額度還沒查過，按 ↻ 查一次' : notGathered;
  const none = { fiveHour: null, sevenDay: null, fiveHourState: '', sevenDayState: '', fiveHourSeenAt: 0, sevenDaySeenAt: 0, windows: [], seenAt: 0, from: '', source: '', plan: '', reached: null, credits: null, unknown: firstUnknown };
  if (!file || notGathered) return none;
  const a = parseFile(file);
  if (!a || typeof a !== 'object' || Array.isArray(a) || !(a.v >= 1)) return none;
  if (!Number.isFinite(a.at) || a.at <= 0) {
    return Object.assign({}, none, { unknown: shortStr(a.unknown, 300) || firstUnknown });
  }
  // stamped ahead of this clock: not figures to plan by, and no unknown
  // reason pasted over them -- but Copilot's standing reason (no local
  // source at all) is still the answer, not a bare unknown (2026-12-19
  // third review: a future-stamped copilot file lost the reason)
  if (a.at > now + 60000) return Object.assign({}, none, { unknown: firstUnknown });
  const byMins = new Map();
  // windows[] and the five_hour/seven_day picks together: an empty windows
  // list falls back to the picks (second review), and duplicates of one
  // length keep a running one first, then the highest running reading --
  // an over/idle duplicate never shadows the running one.
  const reported = (Array.isArray(a.windows) ? a.windows : []).concat([
    a.five_hour && Object.assign({}, a.five_hour, { window_minutes: FIVE_HOUR_MINUTES }),
    a.seven_day && Object.assign({}, a.seven_day, { window_minutes: SEVEN_DAY_MINUTES }),
  ]);
  let reportedValid = 0, fiveHourState = 'none', sevenDayState = 'none';
  // each window's own time (a kept old window beside a fresh answer ages
  // by its own, review 2026-12-21); a window with no sane `at` of its own
  // is as old as the figures. The idle 5-hour row ages by its window too.
  let fiveHourSeenAt = 0, sevenDaySeenAt = 0;
  const seenAtOf = (w) => Number.isFinite(w.at) && w.at > 0 && w.at <= now + 60000 ? w.at : a.at;
  for (const w of reported) {
    const st = providerStateOf(w, now / 1000);
    if (st !== 'running' && st !== 'over' && st !== 'idle') continue;
    reportedValid++;
    // the 5-hour window was reported, running or not: its row stays on the
    // card (2026-12-21). A running one wins over an over/idle duplicate;
    // never reported at all (a weekly-only plan) stays 'none', no fake row.
    if (w.window_minutes === FIVE_HOUR_MINUTES && (fiveHourState === 'none' || st === 'running' || (st === 'idle' && fiveHourState === 'over'))) { fiveHourState = st; fiveHourSeenAt = seenAtOf(w); }
    if (w.window_minutes === SEVEN_DAY_MINUTES && (sevenDayState === 'none' || st === 'running' || (st === 'idle' && sevenDayState === 'over'))) { sevenDayState = st; sevenDaySeenAt = seenAtOf(w); }
    const running = st === 'running';
    const had = byMins.get(w.window_minutes);
    if (!had || (running && !had._running) || (running === had._running && w.used_percentage > had.rawPct)) {
      byMins.set(w.window_minutes, {
        pct: Math.min(100, Math.max(0, Math.round(w.used_percentage))),
        rawPct: w.used_percentage, resetsAt: w.resets_at === null ? null : w.resets_at * 1000,
        minutes: w.window_minutes, seenAt: seenAtOf(w), _running: running,
      });
    }
  }
  const windows = [...byMins.values()].filter((w) => w._running)
    .map(({ _running, ...w }) => w).sort((x, y) => x.minutes - y.minutes);
  return { fiveHour: windows.find((w) => w.minutes === FIVE_HOUR_MINUTES) || null, sevenDay: windows.find((w) => w.minutes === SEVEN_DAY_MINUTES) || null,
    fiveHourState, sevenDayState, fiveHourSeenAt, sevenDaySeenAt, windows, seenAt: a.at, from: id, source: shortStr(a.source, 20),
    plan: shortStr(a.plan, 40).trim().toLowerCase().replace(/_/g, '-'),
    // reached stands only while a window runs, or when the provider
    // reports no windows at all (a reached-only plan, judged fresh in
    // accounts.js): a snapshot whose windows have all reset/idle is
    // history, and its reached must not judge the account used up for
    // up to a day after the reset while the card says 已重置 (the
    // 2026-12-19 rule, restored 2026-12-21 after a red-blue change
    // dropped it). Whitespace names no limit.
    reached: reportedValid && !windows.length ? null : shortStr(a.reached, 80).trim() || null,
    // credits-gone beside reset/idle windows is the same history (above)
    credits: cleanCredits(a.credits, reportedValid > 0 && !windows.length), unknown: '' };
}
const vnum = (v) => String(v || '0').split('.').map((x) => Number(x) || 0).reduce((a, x) => a * 1000 + x, 0);
// Where a cc-statusline that has it is: beside this plugin (the plugins' own folder) or wherever Claude Code installed it,
// the newest first. -> its account-limits.js, or null
function findLimits(o = {}) { return findTool(TOOL, o); }
function findTool(tool, o = {}) {
  const has = o.has || ((f) => { try { return fs.readFileSync(f, 'utf8').includes("'--refresh'"); } catch (e) { return false; } });
  const cands = [path.join(o.here || path.join(__dirname, '..'), '..', 'cc-statusline')];
  try {
    const j = JSON.parse(fs.readFileSync(o.installed || path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    const list = ((j && j.plugins) || {})['cc-statusline@fulin-plugins'] || [];
    for (const e of list.slice().sort((a, b) => vnum(b.version) - vnum(a.version))) if (e && e.installPath) cands.push(e.installPath);
  } catch (e) {}
  for (const c of cands) if (has(path.join(c, tool))) return path.normalize(path.join(c, tool));
  return null;
}
// (70 seconds: cc-statusline waits up to about 28 for an asking under way, and its own takes up to about 23)
// One asking per account profile: o.configDir says which account is asked about (2026-12-10) - it is handed
// to cc-statusline as CLAUDE_CONFIG_DIR, which is also where it keeps that account's figures.
const busy = new Map();
function refreshQuota(o = {}) {
  const key = o.configDir || '';
  if (busy.has(key)) return busy.get(key);
  const tool = o.tool !== undefined ? o.tool : findLimits(o);
  if (!tool) return Promise.resolve({ ok: false, asked: false, error: '這台電腦的 cc-statusline 沒有「立即重查」，需要更新到 1.11.0 以上' });
  const env = o.env || (o.configDir ? Object.assign({}, process.env, { CLAUDE_CONFIG_DIR: o.configDir }) : process.env);
  const job = new Promise((resolve) => {
    const failed = (e) => resolve({ ok: false, asked: false, error: 'cc-statusline 沒有啟動：' + String((e && e.message) || e).slice(0, 160) });
    try { (o.run || execFile)(process.execPath, [tool, '--refresh'], { windowsHide: true, timeout: 70000, encoding: 'utf8', env }, (err, stdout) => {
      let j = null; try { j = JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop()); } catch (e) {}
      resolve(j && typeof j === 'object' && typeof j.ok === 'boolean' ? j : { ok: false, asked: false, error: 'cc-statusline 沒有回應' + (err && err.killed ? '（超過 70 秒）' : '') });
    }); } catch (e) { failed(e); }   // could not even be started: an answer all the same, never a thrown one
  }).finally(() => { busy.delete(key); });
  busy.set(key, job);
  return job;
}

// The same ↻ for a non-Claude provider: cc-statusline's provider runner
// gathers that provider now (Codex asks its app-server, logs as fallback; Copilot answers with
// why there are no figures; Gemini the same). One asking per provider at a
// time.
function refreshProviderQuota(id, o = {}) {
  if (!PROVIDER_ID_OK.test(String(id || ''))) return Promise.resolve({ ok: false, asked: false, error: '不認得的 provider：' + String(id).slice(0, 40) });
  // nothing gathers it (NOT_GATHERED above): said, and cc-statusline is not started to be asked what it cannot answer
  if (Object.prototype.hasOwnProperty.call(NOT_GATHERED, id)) return Promise.resolve({ ok: false, asked: false, error: NOT_GATHERED[id] });
  const key = 'provider:' + id;
  if (busy.has(key)) return busy.get(key);
  const tool = o.tool !== undefined ? o.tool : findTool(PROVIDER_TOOL, o);
  if (!tool) return Promise.resolve({ ok: false, asked: false, error: '這台電腦的 cc-statusline 還不會查 ' + id + ' 的額度，需要更新到 1.17.0 以上' });
  const job = new Promise((resolve) => {
    // the board's own env goes with it, so an absolute CODEX_HOME names the
    // same folder the board's Codex turns use; a relative one is resolved
    // by cc-statusline from the home folder, which Codex itself may not do
    // (docs/data-boundary.md says so plainly)
    try { (o.run || execFile)(process.execPath, [tool, '--refresh', id], { windowsHide: true, timeout: 70000, encoding: 'utf8', env: o.env || process.env }, (err, stdout) => {
      let j = null; try { j = JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop()); } catch (e) {}
      // a cc-statusline older than this provider's module answers that it does not know the id (its own words,
      // hooks/provider-limits.js): said as what to do about it, not as a provider the board made up
      if (j && j.ok === false && /^不認得的 provider/.test(String(j.error || ''))) j = Object.assign({}, j, { error: '這台電腦的 cc-statusline 還不會查 ' + id + ' 的額度，更新 cc-statusline 後再按一次' });
      resolve(j && typeof j === 'object' && typeof j.ok === 'boolean' ? j : { ok: false, asked: false, error: 'cc-statusline 沒有回應' });
    }); } catch (e) { resolve({ ok: false, asked: false, error: 'cc-statusline 沒有啟動：' + String((e && e.message) || e).slice(0, 160) }); }
  }).finally(() => { busy.delete(key); });
  busy.set(key, job);
  return job;
}

module.exports = { NOT_GATHERED, readQuota, readProviderQuota, providerFile, providerStateOf, waitFor, stateOf, refreshQuota, refreshProviderQuota, findLimits, findTool, FILE, fileFor };
