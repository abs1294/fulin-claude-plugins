#!/usr/bin/env node
// The quota-provider runner: gathers every registered provider's limits
// (hooks/limits/index.js) into state/<id>-limits.json, the public interface
// other plugins read (docs/data-boundary.md, 2026-12-19). Claude and Codex
// have their own gatherers and files (account-limits.js, codex-limits.js);
// this runner covers the rest and is the one entry a reader asks by hand:
//
//   node provider-limits.js --refresh [provider-id]
//
// With an id: gather that provider now (Codex re-reads its logs; a provider
// with no gatherable source writes its unknownReason, so the board can say
// why instead of a bare "unknown"). Without: all of them. Prints one line:
// {ok, asked, at, tried, error} for the one asked, or {ok, providers: {...}}.
//
// File per provider: {v:1, at, plan, five_hour, seven_day, windows, reached,
// credits, tried} when figures exist; {v:1, tried, unknown} when they do not.
// five_hour/seven_day are the 300-/10080-minute windows picked out of windows.
'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, STATE_DIR } = require('./lib-state');
const providers = require('./limits');

const fileFor = (id, dir = STATE_DIR) => path.join(dir, id + '-limits.json');
const byId = (id) => providers.find((p) => p.id === id) || null;

function shape(p, f, tried) {
  if (!f) return { v: 1, tried, unknown: p.unknownReason || '額度查不到' };
  const windows = (f.windows || []).slice().sort((a, b) => a.window_minutes - b.window_minutes);
  const pick = (mins) => windows.find((w) => w.window_minutes === mins) || null;
  return { v: 1, at: f.at, plan: f.plan || '', five_hour: pick(300), seven_day: pick(10080), windows, reached: f.reached || null, credits: f.credits || null, tried };
}

// Gather one provider and write its file. Claude/Codex keep their own files
// and gatherers; asking for them here delegates (Codex) or just reports the
// figures already gathered (Claude: account-limits asks on its own schedule).
async function refreshProvider(id, o = {}) {
  const p = byId(id);
  if (!p) return { ok: false, asked: false, error: '不認得的 provider：' + id };
  if (id === 'codex') return require('./codex-limits').refresh(o);
  const tried = Date.now(), file = o.file || fileFor(id, o.dir);
  let f = null; try { f = p.collect(o); } catch (e) {}
  if (id !== 'claude') atomicWrite(file, JSON.stringify(shape(p, f, tried)));
  return f
    ? { ok: true, asked: true, at: f.at, tried }
    : { ok: false, asked: true, at: 0, tried, error: p.unknownReason || '額度查不到' };
}

async function refreshAll(o = {}) {
  const out = {};
  for (const p of providers) out[p.id] = await refreshProvider(p.id, o);
  return { ok: Object.values(out).some((r) => r.ok), providers: out };
}

module.exports = { providers, byId, fileFor, shape, refreshProvider, refreshAll };
if (require.main === module && process.argv[2] === '--refresh') {
  const id = process.argv[3];
  (id ? refreshProvider(id) : refreshAll())
    .catch((e) => ({ ok: false, asked: false, error: String((e && e.message) || e).slice(0, 200) }))
    .then((r) => { process.stdout.write(JSON.stringify(r) + '\n', () => process.exit(0)); });
}
