#!/usr/bin/env node
// Codex's use on this computer (scripts/codex-usage.js), in a made-up home folder.
// Run: node hooks/tests/codex-usage.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const TOOL = path.resolve(__dirname, '..', '..', 'scripts', 'codex-usage.js'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cx-'));
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H, CODEX_HOME: '' });
const go = () => { const r = spawnSync(process.execPath, [TOOL, '--refresh'], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout); } catch (e) { return r.stderr; } };
const month = (m) => JSON.parse(fs.readFileSync(path.join(H, '.claude', 'usage-data', 'codex', m + '.json'), 'utf8'));
const D = path.join(H, '.codex', 'sessions', '2026', '11', '30'); fs.mkdirSync(D, { recursive: true });
const L = (t, type, payload) => JSON.stringify({ timestamp: new Date(t).toISOString(), type, payload }) + '\n';
const T = (n) => ({ input_tokens: n, cached_input_tokens: n / 2, output_tokens: 10, reasoning_output_tokens: 5, total_tokens: n + 10 });
const start = (t) => L(t, 'event_msg', { type: 'task_started' }), count = (t, total, last) => L(t, 'event_msg', { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } });
const meta = (id, originator, source) => L(new Date(2026, 10, 30, 12), 'session_meta', { id, cwd: 'C:\\w\\proj', originator, source });
const nov = new Date(2026, 10, 30, 23, 50), dec = new Date(2026, 11, 1, 0, 10);
try {
  const a = path.join(D, 'rollout-a.jsonl');
  // the running total told twice counts once; over midnight each month has its own; no words of the conversation kept
  fs.writeFileSync(a, meta('a', 'Claude Code', 'vscode') + start(nov) + L(nov, 'response_item', { type: 'message', content: '秘密' }) + count(nov, T(100), T(100)) + count(nov, T(100), T(100)) + start(dec) + count(dec, { input_tokens: 300, cached_input_tokens: 150, output_tokens: 20, reasoning_output_tokens: 10, total_tokens: 320 }, T(200)));
  // carried on from another run: its total begins with the other's - only its own reply counts
  fs.writeFileSync(path.join(D, 'rollout-b.jsonl'), meta('b', 'codex_exec', 'exec') + start(dec) + count(dec, T(9000), T(50)) + '{broken\n');
  fs.writeFileSync(path.join(D, 'rollout-c.jsonl'), meta('c', 'session-board', 'vscode') + L(dec, 'turn_context', {}) + count(dec, T(20), T(20)));
  let r = go(); check(r.ok === true && r.read === 3, 'read', r);
  const n = month('2026-11'), d = month('2026-12');
  check(n.turns === 1 && n.tokens === 110 && n.cached === 50 && n.runs === 1, 'the month before', n);
  check(d.turns === 3 && d.tokens === 210 + 60 + 30 && d.runs === 3, 'this month', d);
  check(JSON.stringify(d.sessions.map((s) => s.slice(0, 5))) === JSON.stringify([['a', 'proj', 'claude', 210, 1], ['b', 'proj', 'exec', 60, 1], ['c', 'proj', 'board', 30, 1]]), 'by run', d.sessions);
  check(n.sessions[0][5] === nov.getTime() && d.sessions[0][5] === dec.getTime(), 'the last time is that month\'s own', [n.sessions, d.sessions]);
  check(!fs.readFileSync(path.join(H, '.claude', 'usage-data', 'codex', '.own.json'), 'utf8').includes('秘密'), 'no conversation text');
  r = go(); check(r.read === 0, 'nothing new: nothing read', r);
  fs.unlinkSync(a); go(); check(month('2026-12').tokens === 300, 'a log deleted: what it used stays');
  // turns no token count came for are told apart, and a store of the version before is read again - without losing the log that is gone
  check(d.noTokens === 0, 'all with their count', d.noTokens);
  const own = path.join(H, '.claude', 'usage-data', 'codex', '.own.json'), was = JSON.parse(fs.readFileSync(own, 'utf8'));
  check(was.v === 1 && was.read === 3, 'an older version still running takes the store for its own (another v it would start over, without the log that is gone)', [was.v, was.read]); delete was.read;
  for (const f of Object.values(was.files)) for (const m of Object.values(f.months)) delete m.noTokens;
  fs.writeFileSync(own, JSON.stringify(was)); fs.appendFileSync(path.join(D, 'rollout-c.jsonl'), start(dec) + start(dec));
  r = go(); { const m = month('2026-12'); check(r.read === 2 && m.tokens === 300 && m.noTokens === 2 && m.sessions.find((s) => s[0] === 'c')[6] === 2, 'turns without a count', [r, m]); }
  // resumed: the total starts again, at more than it had come to before - all of it counts, not the difference; told again, once
  fs.writeFileSync(path.join(D, 'rollout-r.jsonl'), meta('r', 'codex_exec', 'exec') + start(dec) + count(dec, T(100), T(100)) + start(dec) + count(dec, T(150), T(150)) + count(dec, T(150), T(150)) + count(dec, { input_tokens: 170, cached_input_tokens: 85, output_tokens: 20, reasoning_output_tokens: 10, total_tokens: 190 }, T(20)));
  go(); { const m = month('2026-12'), x = m.sessions.find((s) => s[0] === 'r'); check(x[3] === 300, 'counted from the start again', x); }
  fs.unlinkSync(path.join(D, 'rollout-r.jsonl')); { const j = JSON.parse(fs.readFileSync(own, 'utf8')); delete j.files['rollout-r.jsonl']; fs.writeFileSync(own, JSON.stringify(j)); }
  // $CODEX_HOME as ~/..., and a relative one: both from the home folder
  for (const [v, id, sum] of [['~/cx', 'd', 340], ['cy', 'e', 380]]) {
    const at = path.join(H, v.replace('~/', ''), 'sessions'); fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'rollout-' + id + '.jsonl'), meta(id, 'codex_exec', 'exec') + start(dec) + count(dec, T(30), T(30)));
    env.CODEX_HOME = v; r = go(); check(r.files === 1 && month('2026-12').tokens === sum, 'CODEX_HOME ' + v, [r, month('2026-12').tokens]);
  }
} finally { fs.rmSync(H, { recursive: true, force: true }); }
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
