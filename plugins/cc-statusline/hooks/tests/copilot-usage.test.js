#!/usr/bin/env node
// Copilot's use on this computer (scripts/copilot-usage.js), in a made-up home folder.
// Run: node hooks/tests/copilot-usage.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const TOOL = path.resolve(__dirname, '..', '..', 'scripts', 'copilot-usage.js'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cp-'));
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H, COPILOT_HOME: '' });
const go = () => { const r = spawnSync(process.execPath, [TOOL, '--refresh'], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout); } catch (e) { return r.stderr; } };
const U = path.join(H, '.claude', 'usage-data', 'copilot'), month = (m) => JSON.parse(fs.readFileSync(path.join(U, m + '.json'), 'utf8'));
const L = (t, type, data) => JSON.stringify({ type, data, id: 'x', timestamp: t.toISOString() }) + '\n';
const start = (t, id) => L(t, 'session.start', { sessionId: id, context: { cwd: 'C:\\w\\proj' } }), said = (t) => L(t, 'user.message', { content: '秘密' });
const used = (t, id, inn, out, o) => L(t, 'session.usage_record', { usage: Object.assign({ inputTokens: inn, outputTokens: out, cacheReadTokens: inn / 2, cacheWriteTokens: 1, reasoningTokens: 2, cost: 3, initiator: 'user', accounting: { usageId: id }, copilotUsage: { totalNanoAiu: 1.5e9 } }, o) });
const put = (home, id, text) => { const d = path.join(home, 'session-state', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'events.jsonl'), text); return d; };
const whole = (m) => JSON.stringify(m.cells.reduce((s, c) => [s[0] + c[4] + c[6] + c[7], s[1] + c[5]], [0, 0])) === JSON.stringify([m.in, m.out]);   // (the parts by day come to the month's own figures)
const nov = new Date(2026, 10, 30, 23, 50), dec = new Date(2026, 11, 1, 0, 10), C = path.join(H, '.copilot');
try {
  let r = go(); check(r.ok === true && r.files === 0, 'Copilot not here: nothing, no error', r);
  // a call told twice counts once; only the call a message began is a premium one; over midnight each month has its own
  const a = put(C, 'a', start(nov, 'a') + said(nov) + used(nov, 'u1', 100, 10) + used(nov, 'u1', 100, 10) + used(nov, 'u2', 200, 20, { initiator: 'agent' }) + said(dec) + used(dec, 'u3', 40, 4) + '{broken\n');
  // a message nothing came for, one Copilot gave no credits for, one still open
  put(C, 'b', start(dec, 'b') + said(dec) + said(dec) + used(dec, 'u4', 60, 6, { copilotUsage: undefined }) + said(dec));
  fs.mkdirSync(path.join(C, 'session-state', 'empty'), { recursive: true });
  r = go(); check(r.ok === true && r.files === 2 && r.read === 2, 'read', r);
  const n = month('2026-11'), d = month('2026-12');
  check(JSON.stringify([n.turns, n.noTokens, n.tokens, n.in, n.out, n.cached, n.written, n.reason, n.credits, n.premiumRequests, n.runs]) === JSON.stringify([1, 0, 330, 300, 30, 150, 2, 4, 3, 3, 1]), 'the month before', n);
  check(JSON.stringify([d.turns, d.noTokens, d.tokens, d.credits, d.noCredits, d.premiumRequests, d.runs]) === JSON.stringify([4, 2, 110, 1.5, 1, 6, 2]), 'this month', d);
  check(JSON.stringify(d.sessions) === JSON.stringify([['b', 'proj', '', 66, 3, dec.getTime(), 2, 0, 3], ['a', 'proj', '', 44, 1, dec.getTime(), 0, 1.5, 3]]), 'by conversation', d.sessions);
  check(whole(n) && whole(d) && n.cells.reduce((s, c) => s + c[8], 0) === 0.03 && d.cells.reduce((s, c) => s + c[8], 0) === 0.015 && JSON.stringify(d.models) === '[["",0,0],["",1,1]]', 'money: the credits Copilot itself counted, at a cent each; the call it gave none for has no price', [n.cells, d.cells, d.models]);
  check(JSON.stringify(d.stats) === '[[0,60,null,3],[0,40,null,2]]', 'never compacted, the last call, no window told, messages over all months', d.stats);
  check(!('nano' in d) && !('premium' in d), 'only the names written down', Object.keys(d));
  check(!fs.readdirSync(U).some((f) => fs.readFileSync(path.join(U, f), 'utf8').includes('秘密')), 'no conversation text');
  // a model with a price and no credits told: by the price; compacted, and one that failed
  const c = put(C, 'c', start(dec, 'c') + said(dec) + used(dec, 'u8', 1000, 100, { model: 'gpt-6-luna', copilotUsage: undefined, maxPromptTokens: 128000 }) + L(dec, 'session.compaction_complete', { success: true }) + L(dec, 'session.compaction_complete', { success: false }));
  go(); { const m = month('2026-12'), i = m.sessions.findIndex((s) => s[0] === 'c'), x = m.cells.find((y) => y[1] === i); check(JSON.stringify([m.models[x[2]], ...x.slice(4)]) === JSON.stringify([['gpt-6-luna', 1, 1], 499, 100, 1, 500, 0.00010503, 1]) && JSON.stringify(m.stats[i]) === '[1,1000,128000,1]', 'by the price list where Copilot gives no credits', [x, m.models, m.stats[i]]); }
  // the same model with credits told for one call and not for the next at the same certainty is one row; where a list's price is only the nearest, two
  put(C, 'c', start(dec, 'c') + said(dec) + used(dec, 'u8', 1000, 100, { model: 'gpt-6-luna', copilotUsage: undefined }) + used(dec, 'u8b', 1000, 100, { model: 'gpt-6-luna' })
    + used(dec, 'u8c', 1000, 100, { model: 'gpt-6.4-sol', copilotUsage: undefined }) + used(dec, 'u8d', 1000, 100, { model: 'gpt-6.4-sol' }));
  go(); { const m = month('2026-12'), l = m.models.filter((x) => x[0] === 'gpt-6-luna'); check(JSON.stringify(l) === '[["gpt-6-luna",1,1]]' && whole(m), 'one model told both ways is one row', m.models); check(JSON.stringify(m.models.filter((x) => x[0] === 'gpt-6.4-sol').map((x) => x[1]).sort()) === '[0,1]', 'told for one call, the nearest price for the next: two', m.models); check(m.home === path.join(H, '.copilot'), 'the folder it was read from', m.home); }
  fs.rmSync(c, { recursive: true }); { const f = path.join(U, '.own.json'), j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const k of Object.keys(j.files)) if (j.files[k].id === 'c') delete j.files[k]; fs.writeFileSync(f, JSON.stringify(j)); } go();
  r = go(); check(r.read === 0, 'nothing new: nothing read', r);
  fs.rmSync(a, { recursive: true }); go(); check(month('2026-12').tokens === 110, 'a log deleted: what it used stays');
  put(path.join(H, 'cx'), 'c', start(dec, 'c') + said(dec) + used(dec, 'u9', 30, 3)); env.COPILOT_HOME = '~/cx';
  r = go(); check(r.files === 1 && month('2026-12').tokens === 143, 'COPILOT_HOME', r);
} finally { fs.rmSync(H, { recursive: true, force: true }); }
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
