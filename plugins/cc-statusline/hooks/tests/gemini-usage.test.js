#!/usr/bin/env node
// Gemini CLI's use on this computer (scripts/gemini-usage.js), in a made-up home folder; the lines are as Gemini CLI 0.74.1 writes them.
// Run: node hooks/tests/gemini-usage.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const TOOL = path.resolve(__dirname, '..', '..', 'scripts', 'gemini-usage.js'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-gm-'));
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H, GEMINI_CLI_HOME: '' });
const go = () => { const r = spawnSync(process.execPath, [TOOL, '--refresh'], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout); } catch (e) { return r.stderr; } };
const U = path.join(H, '.claude', 'usage-data', 'gemini'), month = (m) => JSON.parse(fs.readFileSync(path.join(U, m + '.json'), 'utf8'));
const L = (j) => JSON.stringify(j) + '\n', set = () => L({ $set: { lastUpdated: 'x' } });
const head = (id) => ({ sessionId: id, projectHash: 'h', startTime: 'x', kind: 'main' });
const user = (id, t, text) => ({ id, timestamp: t.toISOString(), type: 'user', content: [{ text }] });
const said = (id, t, n, o) => Object.assign({ id, timestamp: t.toISOString(), type: 'gemini', content: '秘密', tokens: { input: n, output: 10, cached: n / 2, thoughts: 1, tool: 0, total: n + 11 }, model: 'gemini-2.5-flash' }, o);
const put = (home, name, text) => { const f = path.join(home, '.gemini', 'tmp', 'work', 'chats', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.writeFileSync(path.join(home, '.gemini', 'tmp', 'work', '.project_root'), 'C:\\w\\proj'); return f; };
const whole = (m) => JSON.stringify(m.cells.reduce((s, c) => [s[0] + c[4] + c[6] + c[7], s[1] + c[5]], [0, 0])) === JSON.stringify([m.in, m.out]);   // (the parts by day come to the month's own figures)
const nov = new Date(2026, 10, 30, 23, 50), dec = new Date(2026, 11, 1, 0, 10);
try {
  let r = go(); check(r.ok === true && r.files === 0, 'Gemini not here: nothing, no error', r);
  // a reply written again with its tool counts once; what it says itself, a command and a tool's result are no turns; over midnight each month has its own
  const a = put(H, 'session-a.jsonl', L(head('A')) + L(user('0', nov, '<session_context>\nx')) + set() + L(user('1', nov, '秘密 one')) + L(said('2', nov, 100)) + L(said('2', nov, 100, { toolCalls: [{ name: 'x' }] }))
    + L({ id: '3', timestamp: nov.toISOString(), type: 'user', content: [{ functionResponse: { id: 'x' } }] }) + L(said('4', nov, 200)) + L({ $set: { sessionId: 'A' } }) + L({ $patch: { updates: [{ id: '2', content: [] }] } }) + L(user('5', dec, '/stats')) + L(user('6', dec, 'two')) + L(said('7', dec, 40, { tokens: { input: 40, output: 4, cached: 0, thoughts: 0, tool: 6, total: 50 } })) + '{broken\n');
  // its subagent: tokens of the same conversation, no turn of its own
  put(H, 'A/sub.jsonl', L(head('sub')) + L(user('s1', dec, 'do it')) + L(said('s2', dec, 20)));
  // stopped before a reply came, twice; a picture alone is a message
  put(H, 'session-b.jsonl', L(head('B')) + L(user('1', dec, '/Users/me/a.txt 這是什麼')) + L(user('0', dec, '?')) + L(Object.assign(user('2', dec, ''), { content: [{ inlineData: {} }] })));
  // an older version's: one whole file; carried on as .jsonl, both stay: once
  put(H, 'session-c.json', JSON.stringify(Object.assign(head('C'), { messages: [user('1', dec, 'x'), said('2', dec, 60)] }), null, 2));
  put(H, 'session-d.json', JSON.stringify(Object.assign(head('D'), { messages: [user('1', dec, 'x'), said('2', dec, 80)] }), null, 2));
  put(H, 'session-d.jsonl', L(head('D')) + L({ $set: { messages: [user('1', dec, 'x'), said('2', dec, 80)] } }) + L(user('3', dec, 'y')) + L(said('4', dec, 90)));
  r = go(); check(r.ok === true && r.files === 5 && r.read === 5, 'read', r);
  const n = month('2026-11'), d = month('2026-12'), of = (m, id) => { const s = m.sessions.find((x) => x[0] === id); return s && [s[1], s[3], s[4], s[6]]; };
  check(JSON.stringify([n.turns, n.noTokens, n.tokens, n.in, n.cached, n.out, n.reason, n.runs]) === JSON.stringify([1, 0, 322, 300, 150, 22, 2, 1]), 'the month before', n);
  check(JSON.stringify(of(d, 'A')) === JSON.stringify(['proj', 50 + 31, 1, 0]), 'a tool\'s part is in, the subagent\'s tokens too', d.sessions);
  check(JSON.stringify(of(d, 'B')) === JSON.stringify(['proj', 0, 2, 2]), 'no reply', d.sessions);
  check(JSON.stringify([of(d, 'C'), of(d, 'D')]) === JSON.stringify([['proj', 71, 1, 0], ['proj', 91 + 101, 2, 0]]), 'an older version\'s file', d.sessions);
  check(d.runs === 4 && d.tokens === 81 + 71 + 192 && d.tokens === d.in + d.out, 'this month', d);
  { const i = d.sessions.findIndex((s) => s[0] === 'A'), c = d.cells.filter((x) => x[1] === i).map((x) => [d.models[x[2]][0], d.roles[x[3]], ...x.slice(4)]).sort((x, y) => (x[1] < y[1] ? -1 : 1));
    check(whole(n) && whole(d) && JSON.stringify(c) === JSON.stringify([['gemini-2.5-flash', '', 46, 4, 0, 0, c[0][6], 1], ['gemini-2.5-flash', '?', 10, 11, 0, 10, c[1][6], 1]]) && c.every((x) => x[6] > 0) && d.models[0][1] === 0 && d.models[0][2] === 1, 'by model, the subagent apart, at the nearest price and said so', [c, d.models]);
    check(JSON.stringify(d.stats[i]) === '[null,46,null,2]', 'how often compacted is not told; the last call of the conversation itself', d.stats[i]); }
  check(!fs.readdirSync(U).some((f) => fs.readFileSync(path.join(U, f), 'utf8').includes('秘密')), 'no conversation text');
  // the second way comes to the same, for every kind of file
  { const { readRun, TOOL: T } = require(TOOL); for (const f of ['session-a.jsonl', 'A/sub.jsonl', 'session-b.jsonl', 'session-c.json', 'session-d.jsonl']) {
    const p = path.join(H, '.gemini', 'tmp', 'work', 'chats', f), b = fs.readFileSync(p, 'utf8'), x = T.recount(function* (w) { for (const l of b.split('\n')) if (l.includes(w)) yield l; }, () => b);
    const mine = Object.values(readRun(p, fs.statSync(p).size).months).reduce((s, m) => s + m.in + m.out, 0); check(x.sum.tokens === mine, 'counted a second way: ' + f, [x, mine]); } }
  r = go(); check(r.read === 0, 'nothing new: nothing read', r);
  // a second subagent of it is one more in `roles`, of the same name; a log counted before calls were told apart and gone since still
  // comes to the month's figures, beside one that was read again
  { put(H, 'A/sub2.jsonl', L(head('sub2')) + L(user('t1', dec, 'do it')) + L(said('t2', dec, 20))); go(); const m = month('2026-12'), i = m.sessions.findIndex((s) => s[0] === 'A');
    check(whole(m) && m.cells.filter((c) => c[1] === i && m.roles[c[3]] === '?').length === 2 && m.roles.filter((x) => x === '?').length === 2, 'two subagents of one name are two', [m.roles, m.cells]);
    const own = path.join(U, '.own.json'), j = JSON.parse(fs.readFileSync(own, 'utf8')), k = Object.keys(j.files).find((x) => /sub2/.test(x)); for (const x of Object.values(j.files[k].months)) delete x.cells; fs.writeFileSync(own, JSON.stringify(j));
    fs.rmSync(path.join(H, '.gemini', 'tmp', 'work', 'chats', 'A', 'sub2.jsonl')); go(); const o = month('2026-12');
    check(whole(o) && o.tokens === m.tokens && o.models.some((x) => x[0] === '' && !x[2]) && o.cells.some((c) => o.models[c[2]][0] === '' && o.roles[c[3]] === '?'), 'one log of a conversation without its calls: still in, with no model, and a subagent\'s still', [o.models, o.cells]); }
  fs.rmSync(a); go(); check(month('2026-11').tokens === 322, 'a log cleared away: what it used stays');
  put(path.join(H, 'gh'), 'session-e.jsonl', L(head('E')) + L(user('1', dec, 'x')) + L(said('2', dec, 30))); env.GEMINI_CLI_HOME = path.join(H, 'gh');
  r = go(); check(r.files === 1 && of(month('2026-12'), 'E')[1] === 41, 'GEMINI_CLI_HOME', r);
} finally { fs.rmSync(H, { recursive: true, force: true }); }
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
