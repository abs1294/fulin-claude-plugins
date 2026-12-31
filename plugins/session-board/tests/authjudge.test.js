'use strict';
const { tmpDir } = require('./_tmp');
// 「永久授權」 pressed on a stopped step: made into one general rule by sonnet, or not kept - it costs money, it cannot be
// undone (lib/authjudge.js). Claude itself is made up here; what it answers was measured on the real one (see CHANGELOG 0.113.0).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { EventEmitter } = require('events');
const J = require('../lib/authjudge');

const fake = (answers, log) => (bin, args, opt) => {
  const p = new EventEmitter(); p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} }); p.stderr = new EventEmitter(); p.kill = () => {};
  p.stdin = Object.assign(new EventEmitter(), { end(x) { log.push({ args, input: JSON.parse(x) }); const a = answers.shift(); setImmediate(() => { if (a !== undefined) p.stdout.emit('data', typeof a === 'string' ? a : JSON.stringify({ result: JSON.stringify(a) })); p.emit('close', 0); }); } });
  return p;
};

test('asked of sonnet, no tools, the whole step as data; a rule comes back with the limits said by the board itself', async () => {
  const log = [], r = await J.judge({ tool: 'Bash', detail: 'git push origin dev' }, { spawn: fake([{ rule: '**把 demo 專案的功能分支推送到 origin**；不含 main。' }], log), reason: 'r', folder: 'C:/x', kept: ['甲'] });
  assert.deepStrictEqual(r, { ok: true, rule: '把 demo 專案的功能分支推送到 origin；不含 main' + J.LIMITS });
  assert.match(J.LIMITS, /會花錢的/); assert.match(J.LIMITS, /救不回來/); assert.match(J.LIMITS, /要登入的網站或系統、資料庫、遠端主機、含密碼金鑰的檔，沒有寫明是哪一個的不算在內/);
  // looking is not tied to a site (2027-01-01); what looking may lay bare, and what changes or sends, is named
  assert.match(J.SYSTEM, /不要寫網域、網址、專案、資料夾或檔名/); assert.match(J.SYSTEM, /例外：看的是資料庫、遠端主機、要登入的網站或系統/); assert.match(J.SYSTEM, /不可以放寬成任何一個/); assert.match(J.SYSTEM, /只有一種要寫檔名：讀含密碼金鑰的檔/); assert.match(J.SYSTEM, /沒有寫明是這一個的，不算涵蓋/);
  const a = log[0].args; assert.strictEqual(a[a.indexOf('--model') + 1], 'sonnet'); assert.strictEqual(a[a.indexOf('--tools') + 1], ''); assert.strictEqual(a[a.indexOf('--setting-sources') + 1], '');
  assert.deepStrictEqual(log[0].input, { step: { tool: 'Bash', detail: 'git push origin dev' }, reason: 'r', folder: 'C:/x', kept: ['0. 甲'] });
});

test('not kept: money, not to be undone, or a reason it does not know; one kept already is not written again', () => {
  assert.deepStrictEqual(J.read('{"no":"money","why":"會買網域"}', []), { ok: false, no: 'money', why: '會買網域' });
  assert.deepStrictEqual(J.read('{"no":"gone"}', []), { ok: false, no: 'gone', why: '這一步做了救不回來' });
  assert.strictEqual(J.read('{"no":"x","rule":"把所有東西都放行掉"}', []).no, 'gone', 'a no with a rule beside it is a no');
  assert.deepStrictEqual(J.read('{"same":0}', ['甲']), { ok: true, same: 0 });
  assert.strictEqual(J.read('{"same":3}', ['甲']).ok, false, 'none of that number');
  for (const x of ['', '好的', '{"rule":"短"}', '{"rule":"推送到 origin 的 \u202emain 分支"}', '{"rule":' + JSON.stringify('長'.repeat(301)) + '}', '{"rule":["a"]}']) assert.strictEqual(J.read(x, []).ok, false, x.slice(0, 40));
});

test('an answer that cannot be read is asked for once more, not for ever; one that never comes ends', async () => {
  const log = []; assert.strictEqual((await J.judge({ detail: 'x' }, { spawn: fake(['壞的', { rule: '把 demo 推送到 origin' }], log) })).ok, true); assert.strictEqual(log.length, 2);
  const two = []; const r = await J.judge({ detail: 'x' }, { spawn: fake(['壞的', '壞的'], two) }); assert.ok(!r.ok && r.error && !r.no); assert.strictEqual(two.length, 2);
  const never = () => { const p = new EventEmitter(); p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} }); p.stderr = new EventEmitter(); p.stdin = Object.assign(new EventEmitter(), { end() {} }); p.kill = () => {}; return p; };
  assert.match((await J.judge({ detail: 'x' }, { spawn: never, timeoutMs: 30 })).error, /沒有完成/);
});

test('the step is read whole from the transcript by its id - lists too - and only one the classifier stopped', () => {
  const f = path.join(tmpDir('sb-judge-'), 't.jsonl'), NO = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [x].';
  fs.writeFileSync(f, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'tool_use', id: 'toolu_a1', name: 'Bash', input: { command: 'echo 1\nrm -rf /srv/data', description: 'Say one' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a1', is_error: true, content: NO }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_b2', name: 'mcp__x__batch', input: { operations: [{ op: 'delete', table: 'Orders' }], to: ['amy@example.com'] } }, { type: 'tool_use', id: 'toolu_c3', name: 'Bash', input: { command: 'ls' } }, { type: 'tool_use', id: 'toolu_d4', name: 'Write', input: { content: 'x'.repeat(40000) } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b2', is_error: true, content: [{ type: 'text', text: NO }] }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_c3', content: 'a.txt' }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_d4', is_error: true, content: NO }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const a = J.stepIn(f, 'toolu_a1'), b = J.stepIn(f, 'toolu_b2');
  assert.strictEqual(a.tool, 'Bash'); assert.deepStrictEqual(JSON.parse(a.detail), { command: 'echo 1\nrm -rf /srv/data', description: 'Say one' });
  assert.deepStrictEqual(JSON.parse(b.detail), { operations: [{ op: 'delete', table: 'Orders' }], to: ['amy@example.com'] });
  assert.strictEqual(J.stepIn(f, 'toolu_c3'), null, 'one that ran was not stopped');
  assert.match(J.stepIn(f, 'toolu_d4').detail, /內容被截斷，還有 \d+ 個字沒有顯示/); assert.match(J.SYSTEM, /內容被截斷沒有顯示完/);
  assert.strictEqual(J.stepIn(f, 'toolu_zz'), null); assert.strictEqual(J.stepIn(f, '"x'), null); assert.strictEqual(J.stepIn(null, 'toolu_a1'), null);
});
