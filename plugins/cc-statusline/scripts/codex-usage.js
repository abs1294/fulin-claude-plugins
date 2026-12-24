#!/usr/bin/env node
// What Codex used on this computer, every run of it (asked 2026-12-24: the war room said 5 turns in a month with 1 485):
// opened on the board, called from Claude Code (reviews), `codex exec`, a terminal. Out of Codex's own run logs
// ($CODEX_HOME or ~/.codex, sessions/ and archived_sessions/, rollout-*.jsonl), a public file a month:
//   ~/.claude/usage-data/codex/<yyyy-mm>.json   {v:1, at, month, turns, tokens, in, cached, out, reason, runs,
//                                                sessions: [[id, project folder, source, tokens, turns, last(ms)], ...]}
//   month: local time, by when each reply came. tokens: in + out (cached is part of in, reason part of out).
//   source: board | claude | exec | terminal | other - who started the run. No price: Codex reports none.
// No conversation text. A run whose log was deleted keeps what was counted of it (.own.json, ours, may change).
//   node codex-usage.js --refresh   brings it up to date and prints one line {ok, at, files, read, error?}
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const priceLib = require('./lib-price');
const DIR = path.join(os.homedir(), '.claude', 'usage-data', 'codex'), OWN = path.join(DIR, '.own.json'), LOCK = path.join(DIR, '.lock');
const V = 1, LOCK_STALE_MS = 3 * 60000;
const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
const FIELDS = [['in', 'input_tokens'], ['cached', 'cached_input_tokens'], ['out', 'output_tokens'], ['reason', 'reasoning_output_tokens']];
const homeOf = () => require('../hooks/codex-limits.js').codexHome();   // ($CODEX_HOME read as the limits read it: ~, a relative one)
const ymOf = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const writeWhole = (f, text) => { const tmp = f + '.' + process.pid + '.tmp'; try { fs.writeFileSync(tmp, text); for (let n = 0; ; n++) { try { fs.renameSync(tmp, f); return; } catch (e) { if (n >= 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } } } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; } };
const sourceOf = (m) => {
  const o = String(m.originator || '').toLowerCase();
  return o === 'session-board' ? 'board' : o === 'claude code' ? 'claude' : m.source === 'exec' || o === 'codex_exec' ? 'exec' : m.source === 'cli' || /^codex(_cli_rs|-tui|_tui)/.test(o) ? 'terminal' : 'other';
};

// One run's log -> {id, dir, src, last, months: {ym: {turns, in, cached, out, reason}}}, or null (no beginning yet).
// total_token_usage is the thread's running total and is told again with nothing new: what it grew by is counted. The first
// one, and one that is less than the one before (counted from the start again), count their own reply only: a run carried on
// from another may begin with the other's total.
const WANTED = /"type":"(?:session_meta|turn_context|task_started|token_count)"/;
function readRun(file) {
  const buf = fs.readFileSync(file);
  let meta = null, before = null, last = 0; const months = {}, contexts = {};
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = { turns: 0, in: 0, cached: 0, out: 0, reason: 0, last: 0 }); m.last = Math.max(m.last, ts); return m; };
  let started = 0;
  for (let at = 0; at < buf.length;) {
    let end = buf.indexOf(10, at); if (end < 0) end = buf.length;
    const head = buf.toString('latin1', at, Math.min(end, at + 220)), from = at; at = end + 1;   // (its type stands at the beginning: long lines are not read whole)
    if (!WANTED.test(head)) continue;
    let j; try { j = JSON.parse(buf.toString('utf8', from, end)); } catch (e) { continue; }
    const p = j.payload || {}, ts = Date.parse(j.timestamp);
    if (j.type === 'session_meta') { if (!meta) meta = p; continue; }
    if (!(ts > 0)) continue;
    if (j.type === 'turn_context') { const k = ymOf(ts); contexts[k] = (contexts[k] || 0) + 1; continue; }
    if (j.type !== 'event_msg') continue;
    if (p.type === 'task_started') { started++; month(ts).turns++; last = Math.max(last, ts); continue; }
    if (p.type !== 'token_count' || !p.info || !p.info.total_token_usage) continue;
    const total = p.info.total_token_usage, one = p.info.last_token_usage || total, b = month(ts);
    const again = !before || num(total.total_tokens) < num(before.total_tokens);
    for (const [k, f] of FIELDS) b[k] += again ? num(one[f]) : num(num(total[f]) - num(before[f]));
    before = total; last = Math.max(last, ts);
  }
  if (!meta || !(meta.id || meta.session_id)) return null;
  if (!started) for (const [k, n] of Object.entries(contexts)) (months[k] || (months[k] = { turns: 0, in: 0, cached: 0, out: 0, reason: 0 })).turns += n;   // (an older Codex that did not write task_started)
  return { id: String(meta.id || meta.session_id), dir: path.win32.basename(String(meta.cwd || '')).slice(0, 120), src: sourceOf(meta), last, months };
}

function runs(home) {
  const out = [];
  const walk = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/^rollout-.*\.jsonl$/.test(e.name)) out.push(p); } };
  walk(path.join(home, 'sessions')); walk(path.join(home, 'archived_sessions'));
  return out;
}

function refresh(home = homeOf()) {
  fs.mkdirSync(DIR, { recursive: true });
  for (let n = 0; !priceLib.acquireRunLock(LOCK, LOCK_STALE_MS); n++) { if (n >= 100) return { ok: false, error: '另一次蒐集還沒做完' }; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); }
  try {
    let own = null; try { own = JSON.parse(fs.readFileSync(OWN, 'utf8')); } catch (e) {}
    const seen = own && own.v === V && own.files && typeof own.files === 'object' ? own.files : {}, list = runs(home);
    let read = 0, failed = 0;
    for (const p of list) {
      const k = path.basename(p); let st; try { st = fs.statSync(p); } catch (e) { continue; }   // (by name: archived, it is the same run)
      if (seen[k] && seen[k].size === st.size && seen[k].mtime === st.mtimeMs) continue;
      try { const r = readRun(p); if (r) { seen[k] = Object.assign({ size: st.size, mtime: st.mtimeMs }, r); read++; } } catch (e) { failed++; }   // (could not be read now: next time)
    }
    const at = Date.now(), months = new Map();
    for (const r of Object.values(seen)) for (const [ym, m] of Object.entries(r.months)) {
      if (!months.has(ym)) months.set(ym, { v: 1, at, month: ym, turns: 0, tokens: 0, in: 0, cached: 0, out: 0, reason: 0, runs: 0, by: new Map() });
      const o = months.get(ym), tok = m.in + m.out;
      o.turns += m.turns; o.tokens += tok; for (const [k] of FIELDS) o[k] += m[k];
      const s = o.by.get(r.id) || [r.id, r.dir, r.src, 0, 0, 0]; s[3] += tok; s[4] += m.turns; s[5] = Math.max(s[5], m.last || r.last); o.by.set(r.id, s);
    }
    if (read) writeWhole(OWN, JSON.stringify({ v: V, files: seen }));
    const now = ymOf(at);
    if (!months.has(now)) months.set(now, { v: 1, at, month: now, turns: 0, tokens: 0, in: 0, cached: 0, out: 0, reason: 0, runs: 0, by: new Map() });   // (none this month is a figure: 0)
    for (const [ym, o] of months) { const { by, ...rest } = o; rest.runs = by.size; rest.sessions = [...by.values()].sort((a, b) => b[3] - a[3]); writeWhole(path.join(DIR, ym + '.json'), JSON.stringify(rest)); }
    return Object.assign({ ok: true, at, files: list.length, read }, failed ? { failed } : {});
  } finally { priceLib.releaseRunLock(LOCK); }
}

if (require.main === module) {
  if (process.argv[2] !== '--refresh') { console.log('node codex-usage.js --refresh'); process.exit(2); }
  let r; try { r = refresh(); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}
module.exports = { refresh, readRun, DIR };
