#!/usr/bin/env node
// Codex's, Copilot's and Gemini's figures against their own logs (scripts/tool-check.js), in a made-up home folder.
// Run: node hooks/tests/tool-check.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const TOOL = path.resolve(__dirname, '..', '..', 'scripts', 'tool-check.js'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-tc-'));
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H, CODEX_HOME: '', COPILOT_HOME: '', GEMINI_CLI_HOME: '', ANTIGRAVITY_CLI_HOME: '' });
const go = (now = true) => { const r = spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(' + JSON.stringify(TOOL) + ').checkTools({ now: ' + now + ' })))'], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout); } catch (e) { return r.stderr; } };
const U = (...p) => path.join(H, '.claude', 'usage-data', ...p), read = (f) => JSON.parse(fs.readFileSync(f, 'utf8')), put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return f; };
const t = new Date(2026, 11, 1, 12).toISOString(), L = (j) => JSON.stringify(j) + '\n', M = '2026-12';
const T = (i, o) => ({ input_tokens: i, cached_input_tokens: 0, output_tokens: o, reasoning_output_tokens: 0, total_tokens: i + o });
const count = (total, last) => L({ timestamp: t, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
const codex = (id, body) => put(path.join(H, '.codex', 'sessions', '2026', '12', '01', 'rollout-' + id + '.jsonl'), L({ timestamp: t, type: 'session_meta', payload: { id, cwd: 'C:\\w\\proj', originator: 'codex_exec', source: 'exec' } }) + L({ timestamp: t, type: 'event_msg', payload: { type: 'task_started' } }) + body);
const cp = (type, data) => L({ type, data, id: 'x', timestamp: t });
const LOG = {
  codex: () => codex('a', count(T(100, 10), T(100, 10)) + count(T(300, 30), T(200, 20)) + count(T(300, 30), T(200, 20))),
  copilot: () => put(path.join(H, '.copilot', 'session-state', 'a', 'events.jsonl'), cp('session.start', { sessionId: 'a', context: { cwd: 'C:\\w\\proj' } }) + cp('user.message', { content: 'x' }) + cp('session.usage_record', { usage: { inputTokens: 300, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, cost: 1, initiator: 'user', accounting: { usageId: 'u1' }, copilotUsage: { totalNanoAiu: 1e9 } } })),
  gemini: () => put(path.join(H, '.gemini', 'tmp', 'work', 'chats', 'session-a.jsonl'), L({ sessionId: 'a', kind: 'main' }) + L({ id: '1', timestamp: t, type: 'user', content: [{ text: 'x' }] }) + L({ id: '2', timestamp: t, type: 'gemini', content: 'y', tokens: { input: 300, output: 30, cached: 0, thoughts: 0, tool: 0, total: 330 } })),
};
const NAMES = Object.keys(LOG), mon = (n) => read(U(n, 'check.json')).months[M];
try {
  let r = go(); check(NAMES.every((n) => r[n] && r[n].none) && !fs.existsSync(U()), 'none of them used here: nothing written', r);
  for (const n of NAMES) LOG[n]();
  r = go(); for (const n of NAMES) check(r[n].ok && r[n].bad === 0 && JSON.stringify(mon(n)) === JSON.stringify({ runs: 1, compared: 1, gone: 0, off: 0, tok: 0 }) && read(U(n, M + '.json')).tokens === 330, n + ': agrees', [r[n], mon(n)]);
  r = go(false); check(NAMES.every((n) => r[n].fresh), 'once a day', r);
  r = go(); check(NAMES.every((n) => r[n].read === 0), 'a log that did not change is not read again', r);
  // figures that went wrong (an older version, a file half written) are put right by themselves
  for (const n of NAMES) { const f = U(n, '.own.json'), j = read(f); Object.values(j.files)[0].months[M].in = 7; fs.writeFileSync(f, JSON.stringify(j)); }
  r = go(); for (const n of NAMES) check(r[n].fixed === 1 && r[n].bad === 0 && mon(n).off === 0 && read(U(n, M + '.json')).tokens === 330, n + ': put right', [r[n], mon(n)]);
  // a log the two ways make different figures of: told, by how much, and not read again for it every time
  codex('b', count(T(100, 10), T(100, 10)) + count(T(400, 40), T(200, 20)));
  r = go(); check(r.codex.bad === 1 && r.codex.fixed === 0 && mon('codex').off === 1 && mon('codex').tok > 0 && mon('codex').runs === 2, 'still off: told', [r.codex, mon('codex')]);
  const own = U('codex', '.own.json'), was = fs.statSync(own).mtimeMs; r = go(); check(r.codex.bad === 1 && fs.statSync(own).mtimeMs === was, 'the same again: told, not read again', r.codex);
  check(r.copilot.bad === 0 && r.gemini.bad === 0, 'the others are not touched by it', r);
  // one over two months that is off: neither month says it agrees
  { const t0 = new Date(2026, 10, 30, 12).toISOString(); fs.writeFileSync(codex('c', ''), L({ timestamp: t0, type: 'session_meta', payload: { id: 'c', cwd: 'C:\\w\\proj', originator: 'codex_exec', source: 'exec' } }) + L({ timestamp: t0, type: 'event_msg', payload: { type: 'task_started' } }) + count(T(100, 10), T(100, 10)).split(t).join(t0) + count(T(400, 40), T(200, 20)));
    go(); const c = read(U('codex', 'check.json')).months; check(c['2026-11'].off === 1 && c['2026-11'].runs === 1 && c[M].off === 2 && c['2026-11'].tok === 110, 'off over two months', c); }
  // cleared away since: nothing to compare with, its figures stay
  fs.rmSync(path.join(H, '.gemini', 'tmp', 'work', 'chats', 'session-a.jsonl')); r = go();
  check(JSON.stringify(mon('gemini')) === JSON.stringify({ runs: 1, compared: 0, gone: 1, off: 0, tok: 0 }) && read(U('gemini', M + '.json')).tokens === 330, 'a log that is gone', mon('gemini'));
  // one that cannot be read just now (a folder of its name here) is told, and not said to agree
  { const f = path.join(H, '.copilot', 'session-state', 'a', 'events.jsonl'), k = U('copilot', '.check.json'), j = read(k); j.files = {}; fs.writeFileSync(k, JSON.stringify(j)); fs.rmSync(f); fs.mkdirSync(f); }
  { const s = spawnSync(process.execPath, ['-e', 'const T = require(' + JSON.stringify(path.resolve(TOOL, '..', 'copilot-usage.js')) + ').TOOL, f = ' + JSON.stringify(path.join(H, '.copilot', 'session-state', 'a', 'events.jsonl')) + '; const own = require("fs"), was = T.files; T.files = () => [[Object.keys(JSON.parse(own.readFileSync(' + JSON.stringify(U('copilot', '.own.json')) + ')).files)[0], f]]; console.log(JSON.stringify(require(' + JSON.stringify(TOOL) + ').checkTool("copilot", { now: true })))'], { env, encoding: 'utf8' }); const c = read(U('copilot', 'check.json')); check(c.unread === 1 && c.months[M].compared === 0 && c.months[M].gone === 0 && c.months[M].runs === 1, 'cannot be read now', [s.stdout, s.stderr, c]); }
  // one that fails does not stop the others
  fs.rmSync(U('codex'), { recursive: true }); fs.writeFileSync(U('codex'), 'x'); r = go(); check(r.codex.ok === false && !!r.codex.error && r.copilot.ok && r.gemini.ok, 'one failing', r);
} finally { fs.rmSync(H, { recursive: true, force: true }); }
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
