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
const { num, ymOf, walk, collect, main, addCall, split } = require('./lib-tool-usage');
const FIELDS = [['in', 'input_tokens'], ['cached', 'cached_input_tokens'], ['out', 'output_tokens'], ['reason', 'reasoning_output_tokens']];
const homeOf = () => require('../hooks/codex-limits.js').codexHome();   // ($CODEX_HOME read as the limits read it: ~, a relative one)
const sourceOf = (m) => {
  const o = String(m.originator || '').toLowerCase();
  return o === 'session-board' ? 'board' : o === 'claude code' ? 'claude' : m.source === 'exec' || o === 'codex_exec' ? 'exec' : m.source === 'cli' || /^codex(_cli_rs|-tui|_tui)/.test(o) ? 'terminal' : 'other';
};

// One run's log -> {id, dir, src, last, months: {ym: {turns, in, cached, out, reason}}}, or null (no beginning yet).
// total_token_usage is the thread's running total and is told again with nothing new: what it grew by is counted. The first
// one, and one counted from the start again, count their own reply only: a run carried on from another may begin with the other's
// total. From the start again (each time a run is resumed): less than the one before, or all of it that one reply's own - which can
// be more than what the one before came to (2026-12-24: 7 of 4 597 logs were short by all but the difference).
const WANTED = /"type":"(?:session_meta|turn_context|task_started|token_count|compacted)"/;
function readRun(file, size) {
  const buf = fs.readFileSync(file).subarray(0, size);
  let meta = null, before = null, last = 0; const months = {}, contexts = [];
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = { turns: 0, noTokens: 0, in: 0, cached: 0, out: 0, reason: 0, last: 0 }); m.last = Math.max(m.last, ts); return m; };
  const stat = { compacts: 0, context: 0, window: 0 };
  let model = '', role = '';   // role: a subagent's, out of the run's beginning
  let started = 0, open = 0, ctx = null;   // open: when the turn going on began, while no count has come for it
  for (let at = 0; at < buf.length;) {
    let end = buf.indexOf(10, at); if (end < 0) end = buf.length;
    const head = buf.toString('latin1', at, Math.min(end, at + 220)), from = at; at = end + 1;   // (its type stands at the beginning: long lines are not read whole)
    if (!WANTED.test(head)) continue;
    let j; try { j = JSON.parse(buf.toString('utf8', from, end)); } catch (e) { continue; }
    const p = j.payload || {}, ts = Date.parse(j.timestamp);
    if (j.type === 'session_meta') { if (!meta) { meta = p; const sub = p.source && typeof p.source === 'object' && p.source.subagent; if (sub) role = String(p.agent_role || (sub.thread_spawn && sub.thread_spawn.agent_role) || '?').slice(0, 80); } continue; }
    if (!(ts > 0)) continue;
    if (j.type === 'compacted') { stat.compacts++; continue; }
    if (j.type === 'turn_context') { if (typeof p.model === 'string') model = p.model.slice(0, 80); contexts.push(ctx = { ts, got: false }); continue; }
    if (j.type !== 'event_msg') continue;
    if (p.type === 'task_started') { if (open) month(open).noTokens++; open = ts; started++; month(ts).turns++; last = Math.max(last, ts); continue; }
    if (p.type !== 'token_count' || !p.info || !p.info.total_token_usage) continue;
    const total = p.info.total_token_usage, one = p.info.last_token_usage || total, b = month(ts);
    const again = !before || num(total.total_tokens) < num(before.total_tokens) || (num(total.total_tokens) > num(before.total_tokens) && num(total.total_tokens) === num(one.total_tokens));
    const grew = (f) => (again ? num(one[f]) : num(num(total[f]) - num(before[f]))), d = {};
    for (const [k, f] of FIELDS) b[k] += d[k] = grew(f);
    if (d.in + d.out > 0) addCall(b, ts, model, role, Object.assign({ out: d.out }, split(d.in, d.cached, grew('cache_write_input_tokens'))));   // (told again with nothing new: no call)
    if (num(one.input_tokens)) { stat.context = num(one.input_tokens); stat.window = num(p.info.model_context_window); }
    before = total; last = Math.max(last, ts); open = 0; if (ctx) ctx.got = true;
  }
  if (open) month(open).noTokens++;
  if (!meta || !(meta.id || meta.session_id)) return null;
  if (!started) for (const c of contexts) { const m = month(c.ts); m.turns++; if (!c.got) m.noTokens++; }   // (an older Codex that did not write task_started)
  return { id: String(meta.id || meta.session_id), dir: path.win32.basename(String(meta.cwd || '')).slice(0, 120), src: sourceOf(meta), last, months, stat };
}

const TOOL = { name: 'codex', v: 4, fields: FIELDS.map((f) => f[0]), read: readRun, home: homeOf,
  // (by name: archived, it is the same run)
  files: (home = homeOf()) => ['sessions', 'archived_sessions'].flatMap((d) => walk(path.join(home, d), /^rollout-.*\.jsonl$/)).map((p) => [path.basename(p), p]),
  // The other way to the same figure (tool-check.js): what each call gave for itself, one told again with the same total left out
  recount: (lines) => {
    const sum = { in: 0, out: 0 }; let was = '', last = 0;
    for (const l of lines('"token_count"')) {
      let j; try { j = JSON.parse(l); } catch (e) { continue; }
      const i = j.type === 'event_msg' && j.payload && j.payload.type === 'token_count' && j.payload.info, t = i && i.total_token_usage; if (!t || !(Date.parse(j.timestamp) > 0)) continue;
      const one = i.last_token_usage || t, now = JSON.stringify(t); if (now === was) continue;
      was = now; sum.in += num(one.input_tokens); sum.out += num(one.output_tokens); last = Date.parse(j.timestamp);
    }
    return { last, sum };
  } };
const refresh = (o) => collect(TOOL, o);

if (require.main === module) main('codex-usage.js', refresh, '--refresh');   // (the word has to be in this file: session-board 0.96.0 to 0.97.1 knows by it that this can be asked)
module.exports = { refresh, readRun, TOOL, DIR: require('./lib-tool-usage').dirOf('codex') };
