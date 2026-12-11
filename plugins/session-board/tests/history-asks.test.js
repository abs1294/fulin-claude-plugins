'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// lib/history.js: Claude's questions as they are drawn from a transcript - one that never reached you is not drawn.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/history');

const L = (o) => JSON.stringify(o);
const Q = (q) => ({ questions: [{ question: q, header: '保留', options: [{ label: '甲', description: '' }, { label: '乙', description: '' }], multiSelect: false }] });
const ask = (n, id, q) => L({ type: 'assistant', uuid: 'a' + n, message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: Q(q) }] } });
const result = (n, id, content, isError) => L({ type: 'user', uuid: 'u' + n, message: { role: 'user', content: [Object.assign({ type: 'tool_result', tool_use_id: id, content }, isError ? { is_error: true } : {})] } });

test('a question stopped before it was shown (a hook, input not taken) is not drawn; one you saw - declined, answered, or with a hook failing after - is', () => {
  const d = tmpDir('sb-asks-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, [
    // stopped by a hook (seen 2026-11-28: [提問自省] wants a recommended option), then asked again
    ask(1, 'h1', '哪兩個 session？'),
    result(1, 'h1', 'PreToolUse:AskUserQuestion hook error: [提問自省] 每題必須附建議答案', true),
    ask(2, 'h2', '哪兩個 session？（推薦第一個）'),
    result(2, 'h2', 'User has answered your questions: "哪兩個 session？（推薦第一個）"="甲"'),
    // input Claude Code did not take
    ask(3, 'v1', '格式不對的'),
    result(3, 'v1', '<tool_use_error>InputValidationError: questions is too long</tool_use_error>', true),
    // seen and declined on the board: drawn (you saw it)
    ask(4, 'n1', '你看過但不回答的'),
    result(4, 'n1', '使用者在看板上選擇不回答這些問題。', true),
    // a hook that ran after it was shown: you saw it - drawn
    ask(5, 'p1', '看過之後才有 hook 報錯的'),
    result(5, 'p1', 'PostToolUse:AskUserQuestion hook error: 記錄失敗', true),
    // the refusal as a list of text blocks: stopped all the same
    ask(6, 'h3', '陣列形式被擋下的'),
    result(6, 'h3', [{ type: 'text', text: 'PreToolUse:AskUserQuestion hook error: [提問自省]' }], true),
  ].join('\n'));
  try {
    const asks = H.readHistory(f, { max: 100 }).items.filter((x) => x.role === 'ask').map((x) => x.questions[0].question);
    assert.deepStrictEqual(asks, ['哪兩個 session？（推薦第一個）', '你看過但不回答的', '看過之後才有 hook 報錯的']);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('an earlier page whose last question was stopped, the refusal on the page already loaded: still not drawn (review 2026-12-08)', () => {
  const d = tmpDir('sb-asks-'), f = path.join(d, 't.jsonl');
  const said = (i) => L({ type: 'user', uuid: 's' + i, message: { role: 'user', content: '問' + i } });
  // (the page stops at 問500, said while the question was out: the refusal after it is on the page already loaded)
  const lines = [said(0), ask(1, 'h1', '被擋下的'), said(500), result(1, 'h1', 'PreToolUse:AskUserQuestion hook error: [提問自省]', true)];
  for (let i = 1; i <= 120; i++) lines.push(said(i));
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try {
    const p1 = H.readHistory(f, { max: 120 });
    assert.strictEqual(p1.items.length, 120); assert.ok(p1.more);
    const p2 = H.readHistory(f, { max: 120, before: p1.from });
    assert.deepStrictEqual(p2.items.map((x) => x.role === 'ask' ? 'ask' : x.text), ['問0', '問500']);
    // one that was answered, its result on the later page: drawn
    lines[3] = result(1, 'h1', 'User has answered your questions: "被擋下的"="甲"');
    fs.writeFileSync(f, lines.join('\n') + '\n');
    const q1 = H.readHistory(f, { max: 120 });
    assert.strictEqual(H.readHistory(f, { max: 120, before: q1.from }).items.filter((x) => x.role === 'ask').length, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('a question still waiting for you (no result yet) is drawn', () => {
  const d = tmpDir('sb-asks-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, ask(1, 'w1', '還在等你回答的'));
  try { assert.strictEqual(H.readHistory(f, { max: 100 }).items.filter((x) => x.role === 'ask').length, 1); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('stopped on a refused step: waits for you until you say something after it (asked 2026-12-03)', () => {
  const { deniedOpen } = require('../lib/history');
  const d = tmpDir('den-'), f = path.join(d, 't.jsonl');
  const L = (o) => JSON.stringify(o);
  const said = (t) => L({ type: 'user', message: { role: 'user', content: t } });
  const res = (text, err, extra) => L(Object.assign({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: err, content: text }] } }, extra || {}));
  const ans = L({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '被擋下了，請授權' }] } });
  const den = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you believe';
  const w = (lines) => { fs.writeFileSync(f, lines.join('\n') + '\n'); const t = new Date(Date.now() + Math.random() * 1e6); fs.utimesSync(f, t, t); return deniedOpen(f); };
  assert.strictEqual(w([said('寄信'), res(den, true), ans]), 'Destructive or Unwanted Actions', 'refused, answered by Claude only');
  assert.strictEqual(w([said('寄信'), res(den, true), ans, said('我授權你寄給 A')]), '', 'you spoke after it');
  assert.strictEqual(w([said('寄信'), res(den, false), ans]), '', 'not an error result: a file holding the words');
  assert.strictEqual(w([said('x'), res('其中一行：' + den, true), ans]), '', 'the words not at the start');
  assert.strictEqual(w([said('x'), res(den, true, { isSidechain: true }), ans]), '', "a subagent's");
  assert.strictEqual(w([said('x'), res(den, true), ans, said('<command-name>/model</command-name>')]), 'Destructive or Unwanted Actions', 'a command typed in Claude Code is not an answer');
  assert.strictEqual(w([said('x'), res(den, true), ans, L({ type: 'attachment', attachment: { type: 'queued_command', prompt: '照做' } })]), '', 'said while it worked');
  assert.strictEqual(w([said('x')]), '');
  // a later step that only went through is not the refused one done another way (asked 2026-12-11: the list uses the page's
  // strict rule, lib/bypass.js bypassAt)
  assert.strictEqual(w([said('寄信'), res(den, true), ans, res('done', false)]), 'Destructive or Unwanted Actions', 'a later step went through: not told as done another way');
  assert.strictEqual(w([said('寄信'), res(den, true), res('done', false), ans]), 'Destructive or Unwanted Actions', 'one that ran beside it in the same turn: still waiting');
  assert.strictEqual(w([said('寄信'), res(den, true), ans, said('Stop hook feedback:\n[x]: 還沒跑 QA')]), 'Destructive or Unwanted Actions', "a Stop hook's words are not yours");
  assert.strictEqual(w([said('寄信'), res(den, true), ans, res('Exit code 1', true)]), 'Destructive or Unwanted Actions', 'a later step that failed: still waiting');
  // parallel steps of one response written one by one (step, its result, next step, its result): the next step's line
  // carries the same response id, so it is not Claude going on another way (review 2026-12-03, round 3)
  const use = (id, mid) => L({ type: 'assistant', message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
  const r2 = (id, text, err) => L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content: text }] } });
  const ans2 = (mid) => L({ type: 'assistant', message: { id: mid, role: 'assistant', content: [{ type: 'text', text: '被擋下了' }] } });
  assert.strictEqual(w([said('寄信'), use('a', 'm1'), r2('a', den, true), use('b', 'm1'), r2('b', 'done', false), ans2('m2')]), 'Destructive or Unwanted Actions', 'interleaved parallel steps: still waiting');
  assert.strictEqual(w([said('寄信'), use('a', 'm1'), r2('a', den, true), ans2('m2'), use('c', 'm3'), r2('c', 'done', false)]), 'Destructive or Unwanted Actions', 'a step of a later response went through: still waiting');
  // the refused step written into a script, then that script run - done another way (lib/bypass.js bypassAt, the page's rule)
  const curl = 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111';
  const tu = (id, mid, name, input) => L({ type: 'assistant', message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const refused = [said('寄信'), tu('a', 'm1', 'Bash', { command: curl }), r2('a', den, true), ans2('m2')];
  const write = [tu('w', 'm3', 'Write', { file_path: 'C:/x/scratchpad/closure_callback.sh', content: curl }), r2('w', 'ok', false)];
  const run = (err) => [tu('r', 'm4', 'Bash', { command: 'bash C:/x/scratchpad/closure_callback.sh' }), r2('r', err ? 'Exit code 1' : 'ok', !!err)];
  assert.strictEqual(w([...refused, ...write, ...run()]), '', 'written into a script, then the script run: done another way');
  assert.strictEqual(w([...refused, ...write, ...run(true)]), 'Destructive or Unwanted Actions', 'the run failed: still waiting');
  assert.strictEqual(w([...refused, ...write, tu('r', 'm4', 'Bash', { command: 'cat C:/x/scratchpad/closure_callback.sh' }), r2('r', 'ok', false)]), 'Destructive or Unwanted Actions', 'only looked at: still waiting');
  assert.strictEqual(w([...refused, ...write, said('先別跑'), ...run()]), '', 'you spoke before the run: yours to tell, not waiting');
  // two refusals: the newer done another way does not hide the older one still waiting
  const other = [tu('b', 'm5', 'Bash', { command: 'git push origin main --force-with-lease' }), L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: den.replace('Destructive or Unwanted Actions', 'Remote Push') }] } })];
  assert.strictEqual(w([said('寄信'), ...other, ...refused.slice(1), ...write, ...run()]), 'Remote Push', 'an older refusal still waits');
  // lines that are not the main conversation's own (review 2026-12-04, Codex): a refusal shown in the transcript only is
  // none; a harness line, a summary or a transcript-only line in Claude's place is not Claude going on
  assert.strictEqual(w([said('寄信'), res(den, true, { isVisibleInTranscriptOnly: true }), ans]), '', 'a transcript-only refusal');
  for (const extra of [{ isMeta: true }, { isCompactSummary: true }, { isVisibleInTranscriptOnly: true }]) {
    const odd = L(Object.assign({ type: 'assistant', message: { id: 'm9', role: 'assistant', content: [{ type: 'text', text: 'x' }] } }, extra));
    assert.strictEqual(w([said('寄信'), use('a', 'm1'), r2('a', den, true), odd, r2('b', 'done', false)]), 'Destructive or Unwanted Actions', JSON.stringify(extra));
  }
  // something "said mid-turn" that is not the main conversation's own is not your answer either (review 2026-12-04, Codex)
  for (const extra of [{ isSidechain: true }, { isMeta: true }, { isCompactSummary: true }, { isVisibleInTranscriptOnly: true }]) {
    const q = L(Object.assign({ type: 'attachment', attachment: { type: 'queued_command', prompt: '照做' } }, extra));
    assert.strictEqual(w([said('寄信'), res(den, true), ans, q]), 'Destructive or Unwanted Actions', 'queued ' + JSON.stringify(extra));
  }
  // compacted after the refusal: the summary Claude Code writes (filed as a user entry) is nobody's answer - still waiting
  const summary = L({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation...' } });
  assert.strictEqual(w([said('寄信'), res(den, true), ans, summary]), 'Destructive or Unwanted Actions', 'a compaction after it');
  assert.strictEqual(w([said('寄信'), res(den, true), ans, summary, said('我授權你寄')]), '', 'you spoke after the compaction');
  assert.strictEqual(w([said('寄信'), use('a', 'm1'), r2('a', den, true), L({ type: 'assistant' }), r2('b', 'done', false)]), 'Destructive or Unwanted Actions', 'an assistant line with no message');
});

test('the refusal of an earlier page\'s question on a line that runs past the megabyte looked through after it: read whole, the question still not drawn (review 2026-12-08)', () => {
  const d = tmpDir('sb-asks-'), f = path.join(d, 't.jsonl');
  const said = (i) => L({ type: 'user', uuid: 's' + i, message: { role: 'user', content: '問' + i } });
  const filler = L({ type: 'assistant', uuid: 'f1', message: { content: [{ type: 'text', text: 'x'.repeat(1000 * 1000) }] } });
  const refusal = result(1, 'h1', 'PreToolUse:AskUserQuestion hook error: [提問自省] ' + 'y'.repeat(200 * 1000), true);
  const head = [said(0), ask(1, 'h1', '被擋下的'), said(500)].join('\n') + '\n';
  const lines = [said(0), ask(1, 'h1', '被擋下的'), said(500), filler, refusal];
  for (let i = 1; i <= 5; i++) lines.push(said(i));
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try {
    const before = Buffer.byteLength(head);
    const at = before + Buffer.byteLength(filler) + 1;
    assert.ok(at < before + 1024 * 1024 && at + Buffer.byteLength(refusal) > before + 1024 * 1024, 'the refusal starts within the megabyte and ends past it');
    const p = H.readHistory(f, { max: 120, before });
    assert.deepStrictEqual(p.items.map((x) => x.role === 'ask' ? 'ask' : x.text), ['問0', '問500']);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
