#!/usr/bin/env node
// What Codex used on this computer, every run of it (asked 2026-12-24: the war room said 5 turns in a month with 1 485):
// opened on the board, called from Claude Code (reviews), `codex exec`, a terminal. Out of Codex's own run logs
// ($CODEX_HOME or ~/.codex, sessions/ and archived_sessions/, rollout-*.jsonl), a public file a month:
//   ~/.claude/usage-data/codex/<yyyy-mm>.json   {v:1, at, month, turns, tokens, in, cached, out, reason, runs,
//                                                noTokens, sessions: [[id, project folder, source, tokens, turns, last(ms), noTokens], ...]}
//   month: local time, by when each reply came. tokens: in + out (cached is part of in, reason part of out).
//   noTokens: how many of the turns Codex wrote no token count for (stopped, or it failed): what they used is in no figure.
//   source: board | claude | exec | terminal | other - who started the run. No price: Codex reports none.
// No conversation text. A run whose log was deleted keeps what was counted of it (.own.json, ours, may change).
//   node codex-usage.js --refresh   brings it up to date and prints one line {ok, at, files, read, error?}
'use strict';
const fs = require('fs'), path = require('path');
const { num, ymOf, walk, collect, main } = require('./lib-tool-usage');
const FIELDS = [['in', 'input_tokens'], ['cached', 'cached_input_tokens'], ['out', 'output_tokens'], ['reason', 'reasoning_output_tokens']];
const homeOf = () => require('../hooks/codex-limits.js').codexHome();   // ($CODEX_HOME read as the limits read it: ~, a relative one)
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
  let meta = null, before = null, last = 0; const months = {}, contexts = [];
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = { turns: 0, noTokens: 0, in: 0, cached: 0, out: 0, reason: 0, last: 0 }); m.last = Math.max(m.last, ts); return m; };
  let started = 0, open = 0, ctx = null;   // open: when the turn going on began, while no count has come for it
  for (let at = 0; at < buf.length;) {
    let end = buf.indexOf(10, at); if (end < 0) end = buf.length;
    const head = buf.toString('latin1', at, Math.min(end, at + 220)), from = at; at = end + 1;   // (its type stands at the beginning: long lines are not read whole)
    if (!WANTED.test(head)) continue;
    let j; try { j = JSON.parse(buf.toString('utf8', from, end)); } catch (e) { continue; }
    const p = j.payload || {}, ts = Date.parse(j.timestamp);
    if (j.type === 'session_meta') { if (!meta) meta = p; continue; }
    if (!(ts > 0)) continue;
    if (j.type === 'turn_context') { contexts.push(ctx = { ts, got: false }); continue; }
    if (j.type !== 'event_msg') continue;
    if (p.type === 'task_started') { if (open) month(open).noTokens++; open = ts; started++; month(ts).turns++; last = Math.max(last, ts); continue; }
    if (p.type !== 'token_count' || !p.info || !p.info.total_token_usage) continue;
    const total = p.info.total_token_usage, one = p.info.last_token_usage || total, b = month(ts);
    const again = !before || num(total.total_tokens) < num(before.total_tokens);
    for (const [k, f] of FIELDS) b[k] += again ? num(one[f]) : num(num(total[f]) - num(before[f]));
    before = total; last = Math.max(last, ts); open = 0; if (ctx) ctx.got = true;
  }
  if (open) month(open).noTokens++;
  if (!meta || !(meta.id || meta.session_id)) return null;
  if (!started) for (const c of contexts) { const m = month(c.ts); m.turns++; if (!c.got) m.noTokens++; }   // (an older Codex that did not write task_started)
  return { id: String(meta.id || meta.session_id), dir: path.win32.basename(String(meta.cwd || '')).slice(0, 120), src: sourceOf(meta), last, months };
}

const refresh = (home = homeOf()) => collect({ name: 'codex', v: 2, fields: FIELDS.map((f) => f[0]), read: readRun,
  // (by name: archived, it is the same run)
  files: () => ['sessions', 'archived_sessions'].flatMap((d) => walk(path.join(home, d), /^rollout-.*\.jsonl$/)).map((p) => [path.basename(p), p]) });

if (require.main === module) main('codex-usage.js', refresh);
module.exports = { refresh, readRun, DIR: require('./lib-tool-usage').dirOf('codex') };
