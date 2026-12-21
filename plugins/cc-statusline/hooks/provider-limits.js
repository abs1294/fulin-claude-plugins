#!/usr/bin/env node
// The quota-provider runner: gathers every registered provider's limits
// (hooks/limits/index.js) into state/<id>-limits.json, the public interface
// other plugins read (docs/data-boundary.md, 2026-12-19). Claude and Codex
// have their own gatherers and files (account-limits.js, codex-limits.js);
// this runner covers the rest and is the one entry a reader asks by hand:
//
//   node provider-limits.js --refresh [provider-id]
//
// With an id: gather that provider now (Codex asks its app-server, logs as fallback; a provider
// with no gatherable source writes its unknownReason, so the board can say
// why instead of a bare "unknown"). Without: all of them. Prints one line:
// {ok, asked, at, tried, error?, note?} for the one asked -- the same
// contract as account-limits.js / codex-limits.js -- or {ok, providers: {...}}.
// Asked again within REFRESH_MIN_MS of the last gathering, nobody gathers
// again: that one's answer is it (asked: false). Older figures standing when
// a gathering finds nothing new are ok with a note saying so, never wiped
// out by an "unknown"; figures that could not be written are ok: false.
// Claude is the one exception, said plainly: its figures are asked for
// through account-limits.js --refresh (per account profile), so asking here
// only reports what stands (asked: false) and writes nothing.
//
// File per provider: {v:1, at, plan, five_hour, seven_day, windows, reached,
// credits, tried} when figures exist; {v:1, tried, unknown} when they do not.
// five_hour/seven_day are the 300-/10080-minute windows picked out of windows.
'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, acquireLock, releaseLock, STATE_DIR } = require('./lib-state');
const providers = require('./limits');
const { cleanCredits, shortStr, throttled, futureAt, dedupeWindows, normPlan, vOf, REFRESH_MIN_MS, FUTURE_MS, FIVE_HOUR_MINUTES, SEVEN_DAY_MINUTES } = require('./codex-limits');

const ID_OK = /^[a-z][a-z0-9-]{0,31}$/;
const fileFor = (id, dir = STATE_DIR) => ID_OK.test(String(id || '')) ? path.join(dir, id + '-limits.json') : null;
const byId = (id) => providers.find((p) => p.id === id) || null;
const read = (file) => {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) && j.v >= 1 ? j : {}; } catch (e) { return {}; }
};
const writeKept = (file, j) => {
  if (!atomicWrite(file, JSON.stringify(j))) return false;
  const back = read(file);
  return back.tried === j.tried && (j.at === undefined || back.at === j.at);
};

// The collect() contract, enforced here so a provider module cannot write a
// broken interface file (2026-12-19 second review): collect is synchronous
// and returns null (unknownReason says why) or {at, plan, windows, reached,
// credits} -- at a real past time, windows an array of sane
// {window_minutes, used_percentage, resets_at}. Anything else (a Promise, a
// future at, pct out of range, windows not an array) is treated as "found
// nothing": older figures stand, or unknownReason is written. Windows with
// no valid entry count only beside credits/reached (a credits-only plan).
function validateCollect(f, t) {
  if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.then === 'function') return null;
  if (!Number.isFinite(f.at) || f.at <= 0 || f.at > t + FUTURE_MS) return null;
  if (!Array.isArray(f.windows)) return null;
  const windows = [];
  for (const w of f.windows) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
    const mins = w.window_minutes, pct = w.used_percentage;
    if (!Number.isFinite(mins) || mins <= 0 || mins > 366 * 1440) continue;
    if (!Number.isFinite(pct) || pct < 0 || pct > 1000) continue;
    let resets = null;
    if (w.resets_at !== null && w.resets_at !== undefined) {
      if (!Number.isFinite(w.resets_at) || w.resets_at <= 0 || w.resets_at - f.at / 1000 > mins * 60 + 86400) continue;
      resets = Math.round(w.resets_at);
    }
    // a window kept from an older gathering carries its own `at`; an
    // unsane one (not a past time, ahead of these figures) is these
    // figures' time, never a future the row would age backwards from
    const wat = Number.isFinite(w.at) && w.at > 0 && w.at <= f.at + FUTURE_MS ? w.at : f.at;
    windows.push({ used_percentage: pct, resets_at: resets, window_minutes: mins, at: wat });
  }
  // cleanCredits drops an empty shell (no credits flag, no balance -- an
  // account that never bought add-on credits) to null, and a
  // reached of nothing but whitespace names no limit: neither is figures a
  // windows-less collect can stand on (2026-12-19 third review)
  const credits = cleanCredits(f.credits,
    windows.length > 0 && !windows.some((w) => w.resets_at !== null && w.resets_at * 1000 > f.at));
  const reached = shortStr(f.reached, 80).trim() || null;
  if (!windows.length && !credits && !reached) return null;
  return { at: f.at, plan: normPlan(f.plan), windows: dedupeWindows(windows, f.at), reached, credits };
}

function shape(p, f, tried, was = {}) {
  const v = validateCollect(f, tried);
  // fields a newer gatherer added ride along, v never lowered (the one
  // v rule, codex-limits.js vOf); the known fields are this shape's own
  const KNOWN = new Set(['v', 'at', 'plan', 'five_hour', 'seven_day', 'windows', 'reached', 'credits', 'tried', 'unknown', 'source', 'next', 'kick_at', 'ask_fails', 'ask_next']);
  const carried = {}; for (const k of Object.keys(was)) if (!KNOWN.has(k)) carried[k] = was[k];
  if (!v) return Object.assign(carried, { v: vOf(was), tried, unknown: p.unknownReason || '額度查不到' });
  const pick = (mins) => v.windows.find((w) => w.window_minutes === mins) || null;
  return Object.assign(carried, { v: vOf(was), at: v.at, plan: v.plan, five_hour: pick(FIVE_HOUR_MINUTES), seven_day: pick(SEVEN_DAY_MINUTES), windows: v.windows,
    reached: v.reached, credits: v.credits, tried });
}

// Gather one provider and write its file. Claude/Codex keep their own files
// and gatherers; asking for them here delegates (Codex) or just reports the
// figures already gathered (Claude: account-limits asks on its own schedule,
// and by hand through its own --refresh, per profile).
async function refreshProvider(id, o = {}) {
  const p = byId(id);
  if (!p) return { ok: false, asked: false, error: '不認得的 provider：' + String(id).slice(0, 40) };
  if (id === 'codex') return require('./codex-limits').refresh(o);
  const now = o.now || (() => Date.now());
  if (id === 'claude') {
    let f = null; try { f = validateCollect(p.collect(o), now()); } catch (e) {}
    const was = require('./account-limits').read();
    return f
      ? { ok: true, asked: false, at: f.at, tried: Number.isFinite(was.tried) ? was.tried : 0, note: 'Claude 額度由 account-limits 蒐集，這裡只回報現有的數字' }
      : { ok: false, asked: false, at: 0, tried: Number.isFinite(was.tried) ? was.tried : 0, error: p.unknownReason || '額度查不到' };
  }
  const file = o.file || fileFor(id, o.dir);
  if (!file) return { ok: false, asked: false, error: '不認得的 provider：' + String(id).slice(0, 40) };
  const lock = file + '.gathering', start = now();
  while (!acquireLock(lock, 180000)) {
    if (now() - start > 60000) return { ok: false, asked: false, error: '另一次蒐集一直沒有結束' };
    await new Promise((r) => setTimeout(r, 250));
  }
  try {
    const was = read(file), t = now();
    const of = (j, asked, error, note) => Object.assign(
      { ok: !error, asked, at: Number.isFinite(j.at) ? j.at : 0, tried: Number.isFinite(j.tried) ? j.tried : 0 },
      error ? { error } : {}, note ? { note } : {});
    // future-stamped figures are repaired by gathering, not throttled over
    if (throttled(was, t) && !futureAt(was, t)) {
      const stale = Number.isFinite(was.at) && Number.isFinite(was.tried) && was.at < was.tried - REFRESH_MIN_MS;
      return of(was, false, Number.isFinite(was.at) ? '' : (typeof was.unknown === 'string' && was.unknown ? was.unknown : p.unknownReason || '額度查不到'),
        stale ? '30 秒內剛蒐集過，這次沒有再蒐集；顯示的是上次的數字' : '');
    }
    let f = null; try { f = validateCollect((o.collect || p.collect)(o), t); } catch (e) {}
    const wasFigures = Number.isFinite(was.at) && !futureAt(was, t);
    if (wasFigures && (!f || f.at <= was.at)) {
      // nothing newer, but older figures stand: keep them, stamp the trying,
      // and say they are the old ones
      const kept = Object.assign({}, was, { v: vOf(was), tried: t });
      delete kept.unknown;
      if (!writeKept(file, kept)) return of(was, true, p.label + ' 額度寫不進去（' + file + '），顯示的還是舊數字');
      return of(kept, true, '', '這次沒有查到更新的 ' + p.label + ' 額度，顯示的是上次的數字');
    }
    const j = shape(p, f, t, was);
    if (!writeKept(file, j)) return of(wasFigures ? was : {}, true, p.label + ' 額度蒐集到了但寫不進去（' + file + '）');
    return f ? of(j, true, '') : of(j, true, p.unknownReason || '額度查不到');
  } finally { releaseLock(lock); }
}

async function refreshAll(o = {}) {
  const out = {};
  // o.file names ONE provider's file; it is never shared across all of them
  // (each would overwrite the last one's figures). o.dir is the shared part.
  const rest = Object.assign({}, o); delete rest.file;
  for (const p of providers) out[p.id] = await refreshProvider(p.id, rest);
  return { ok: Object.values(out).some((r) => r.ok), providers: out };
}

module.exports = { providers, byId, fileFor, shape, validateCollect, refreshProvider, refreshAll, REFRESH_MIN_MS };
if (require.main === module && process.argv[2] === '--refresh') {
  const id = process.argv[3];
  (id ? refreshProvider(id) : refreshAll())
    .catch((e) => ({ ok: false, asked: false, error: String((e && e.message) || e).slice(0, 200) }))
    .then((r) => { process.stdout.write(JSON.stringify(r) + '\n', () => process.exit(0)); });
}
