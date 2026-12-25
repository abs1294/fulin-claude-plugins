'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// lib/history.js: what a command you ran yourself printed (asked 2026-12-23: 「我打的本機指令（例 /auto-mode-setup …）跑完的
// 輸出，看板完全不顯示」) - drawn on Claude's side, once, the caveat and an empty output left out. The lines are written as
// Claude Code wrote them in real transcripts (2026-12-23 Supplier_Code /auto-mode-setup; /plugin, /model, /goal).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const H = require('../lib/history');

const L = (o) => JSON.stringify(o);
const T = (s) => '2026-12-23T03:52:' + String(s).padStart(2, '0') + '.000Z';
const caveat = (u, s) => L({ type: 'user', isMeta: true, uuid: u, timestamp: T(s), message: { role: 'user', content: '<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It\'s recorded here as context for later messages.</local-command-caveat>' } });
const cmd = (u, s, name, args) => L({ type: 'user', uuid: u, timestamp: T(s), message: { role: 'user', content: '<command-name>' + name + '</command-name>\n            <command-message>' + name.slice(1) + '</command-message>\n            <command-args>' + (args || '') + '</command-args>' } });
const sysOut = (u, s, out, extra) => L(Object.assign({ type: 'system', subtype: 'local_command', level: 'info', uuid: u, timestamp: T(s), content: '<local-command-stdout>' + out + '</local-command-stdout>', isMeta: false }, extra || {}));
const userOut = (u, s, out) => L({ type: 'user', uuid: u, timestamp: T(s), message: { role: 'user', content: '<local-command-stdout>' + out + '</local-command-stdout>' } });
const said = (u, s, text) => L({ type: 'user', uuid: u, timestamp: T(s), message: { role: 'user', content: [{ type: 'text', text }] } });
const reply = (u, s, text) => L({ type: 'assistant', uuid: u, timestamp: T(s), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const read = (lines, o) => {
  const d = tmpDir('sb-cmdout-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try { return H.readHistory(f, Object.assign({ max: 100 }, o || {})).items; } finally { fs.rmSync(d, { recursive: true, force: true }); }
};
const shape = (items) => items.map((x) => x.role + ':' + x.text);

const JSONOUT = '{\n  "ok": true,\n  "filePath": "C:\\\\Users\\\\User\\\\.claude\\\\settings.json"\n}';

test('the output written as a "system" line (/auto-mode-setup) is drawn after the command, as Claude\'s; the caveat is not', () => {
  const items = read([
    caveat('c1', 2), cmd('k1', 2, '/auto-mode-setup', '--apply-target project'), sysOut('o1', 3, JSONOUT),
    said('u1', 8, '好像成功'),
  ]);
  assert.deepStrictEqual(shape(items), ['user:/auto-mode-setup --apply-target project', 'cmdout:' + JSONOUT, 'user:好像成功']);
  assert.strictEqual(items[1].id, 'o1');
});

test('the output written as the "user" line after the command (/plugin, /goal) is drawn as Claude\'s, not as what you said', () => {
  const items = read([
    caveat('c1', 1), cmd('k1', 1, '/plugin'), userOut('o1', 1, '✓ Installed goal2. Plugin is now active.'),
    caveat('c2', 5), cmd('k2', 5, '/goal', '#26 都推了'), userOut('o2', 5, 'Goal set: #26 都推了'),
  ]);
  assert.deepStrictEqual(shape(items), ['user:/plugin', 'cmdout:✓ Installed goal2. Plugin is now active.', 'user:/goal #26 都推了', 'cmdout:Goal set: #26 都推了']);
  assert.ok(!items.some((x) => x.role === 'user' && /local-command/.test(x.text)));
});

test('an empty output, (no content), is not drawn - in either way of writing it', () => {
  const items = read([
    cmd('k1', 1, '/plugin'), userOut('o1', 1, '(no content)'),
    cmd('k2', 4, '/reload-plugins'), sysOut('o2', 4, '(no content)'),
    cmd('k3', 6, '/x'), sysOut('o3', 6, '  \n'),
  ]);
  assert.deepStrictEqual(shape(items), ['user:/plugin', 'user:/reload-plugins', 'user:/x']);
});

test('terminal colours are taken out; what it printed is kept as it was otherwise - a leading arrow too', () => {
  const items = read([
    cmd('k1', 1, '/model'), userOut('o1', 1, 'Set model to \u001b[1mOpus 5 (1M context)\u001b[22m and saved'),
    cmd('k2', 3, '/compact'), userOut('o2', 3, '\u001b[2mCompacted (ctrl+o to see full summary)\u001b[22m\n\u001b[2mPreCompact completed\u001b[22m'),
    cmd('k3', 5, '/y'), sysOut('o3', 5, '→ 下一步\n  縮排保留'),
  ]);
  assert.deepStrictEqual(items.filter((x) => x.role === 'cmdout').map((x) => x.text), [
    'Set model to Opus 5 (1M context) and saved', 'Compacted (ctrl+o to see full summary)\nPreCompact completed', '→ 下一步\n  縮排保留',
  ]);
});

test('one output written both ways - a "system" line and again at the start of the next entry - is drawn once', () => {
  const items = read([
    cmd('k1', 2, '/auto-mode-setup'), sysOut('o1', 2, JSONOUT),
    // the next entry carries it again, with what you typed after it
    L({ type: 'user', uuid: 'u1', timestamp: T(8), message: { role: 'user', content: [{ type: 'text', text: '<local-command-stdout>' + JSONOUT + '</local-command-stdout>' }, { type: 'text', text: '好像成功' }] } }),
  ]);
  assert.deepStrictEqual(shape(items), ['user:/auto-mode-setup', 'cmdout:' + JSONOUT, 'user:好像成功']);
});

test('the same output from two runs minutes apart is drawn twice - it is not one output written twice', () => {
  const lines = [cmd('k1', 0, '/plugin'), userOut('o1', 0, '✓ Installed wtf.')];
  const later = L({ type: 'user', uuid: 'o2', timestamp: '2026-12-23T04:10:00.000Z', message: { role: 'user', content: '<local-command-stdout>✓ Installed wtf.</local-command-stdout>' } });
  const items = read(lines.concat([L({ type: 'user', uuid: 'k2', timestamp: '2026-12-23T04:10:00.000Z', message: { role: 'user', content: '<command-name>/plugin</command-name><command-message>plugin</command-message><command-args></command-args>' } }), later]));
  assert.deepStrictEqual(shape(items), ['user:/plugin', 'cmdout:✓ Installed wtf.', 'user:/plugin', 'cmdout:✓ Installed wtf.']);
  // back to back with no command between them, but minutes apart: twice all the same
  const two = read([userOut('o1', 0, 'same'), L({ type: 'user', uuid: 'o2', timestamp: '2026-12-23T04:10:00.000Z', message: { role: 'user', content: '<local-command-stdout>same</local-command-stdout>' } })]);
  assert.strictEqual(two.filter((x) => x.role === 'cmdout').length, 2);
});

test('a subagent\'s or harness line of that kind is not drawn; stderr is shown like stdout; a long one is cut with a note', () => {
  const big = 'x'.repeat(60000);
  const items = read([
    sysOut('s1', 1, 'from a subagent', { isSidechain: true }),
    sysOut('s2', 2, 'meta', { isMeta: true }),
    sysOut('s3', 2, 'from a subagent, marked by its tool call', { parent_tool_use_id: 'toolu_1' }),
    sysOut('s4', 2, 'transcript only', { isVisibleInTranscriptOnly: true }),
    L({ type: 'system', subtype: 'local_command', uuid: 'e1', timestamp: T(3), content: '<local-command-stderr>Error: no such file</local-command-stderr>' }),
    sysOut('b1', 4, big),
    reply('a1', 5, '好的'),
  ]);
  assert.deepStrictEqual(items.map((x) => x.role), ['cmdout', 'cmdout', 'assistant']);
  assert.strictEqual(items[0].text, 'Error: no such file');
  assert.ok(items[1].text.length < 51000 && /只顯示前 50000 字/.test(items[1].text));
});

test('other "system" lines are still not drawn, and a page holds outputs among its items', () => {
  const lines = [
    L({ type: 'system', subtype: 'turn_duration', uuid: 'd1', timestamp: T(0), durationMs: 5 }),
    L({ type: 'system', subtype: 'away_summary', uuid: 'd2', timestamp: T(0), content: '<local-command-stdout>not this</local-command-stdout>' }),
  ];
  for (let i = 0; i < 6; i++) lines.push(cmd('k' + i, i * 2, '/c' + i), sysOut('o' + i, i * 2 + 1, 'out ' + i));
  const items = read(lines, { max: 5 });
  assert.deepStrictEqual(shape(items), ['cmdout:out 3', 'user:/c4', 'cmdout:out 4', 'user:/c5', 'cmdout:out 5']);
  assert.ok(!shape(read(lines)).some((x) => /not this/.test(x)));
});

test('what reads a conversation besides the page counts a command\'s output as the answer: the war room and the LINE secretary', () => {
  const items = read([cmd('k1', 1, '/auto-mode-setup'), sysOut('o1', 2, JSONOUT)]);
  const W = require('../lib/warroom');
  const turns = W.turnsOf(items);
  assert.strictEqual(turns.length, 1);
  assert.strictEqual(turns[0].replies, 1, 'a turn answered by a command\'s output has an answer');
  const L2 = require('../lib/line');
  const part = L2.Secretary.prototype.replyTo.call({}, items, '/auto-mode-setup');
  assert.deepStrictEqual(part.map((i) => i.role), ['cmdout']);
});

test('review 2026-12-24: closing tag inside the output, OSC escapes, several blocks, and no duplicate across a page boundary', () => {
  const items = read([
    cmd('k1', 1, '/x'),
    sysOut('o1', 2, 'before </local-command-stdout> after'),
    L({ type: 'user', uuid: 'o2', timestamp: T(3), message: { role: 'user', content: '<local-command-stdout>' + String.fromCharCode(27) + ']0;title' + String.fromCharCode(7) + String.fromCharCode(27) + ']8;;https://x' + String.fromCharCode(27) + '\\link' + String.fromCharCode(27) + ']8;;' + String.fromCharCode(27) + '\\ done</local-command-stdout><local-command-stderr>warn</local-command-stderr>' } }),
  ]);
  assert.deepStrictEqual(items.filter((x) => x.role === 'cmdout').map((x) => x.text),
    ['before </local-command-stdout> after', 'link done\nwarn']);
  // the same output written both ways, split by a page boundary: once
  const lines = [cmd('k1', 2, '/auto-mode-setup'), sysOut('o1', 2, JSONOUT),
    L({ type: 'user', uuid: 'u1', timestamp: T(8), message: { role: 'user', content: [{ type: 'text', text: '<local-command-stdout>' + JSONOUT + '</local-command-stdout>' }, { type: 'text', text: '好像成功' }] } }),
    said('u2', 9, 'next')];
  const d = tmpDir('sb-cmdout-page-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try {
    const page1 = H.readHistory(f, { max: 1 });
    assert.deepStrictEqual(shape(page1.items), ['user:next']);
    const page2 = H.readHistory(f, { max: 10, before: page1.from });
    assert.deepStrictEqual(shape(page2.items), ['user:/auto-mode-setup', 'cmdout:' + JSONOUT, 'user:好像成功'], 'the output once, not again from the system line');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('red-blue 2026-12-24: the page boundary falls between the two writings of one output', () => {
  const lines = [cmd('k1', 2, '/auto-mode-setup'), sysOut('o1', 2, JSONOUT),
    L({ type: 'user', uuid: 'u1', timestamp: T(8), message: { role: 'user', content: [{ type: 'text', text: '<local-command-stdout>' + JSONOUT + '</local-command-stdout>' }, { type: 'text', text: '好像成功' }] } }),
    said('u2', 9, 'next')];
  const d = tmpDir('sb-cmdout-page2-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try {
    const page1 = H.readHistory(f, { max: 2 });
    assert.deepStrictEqual(shape(page1.items), ['cmdout:' + JSONOUT, 'user:好像成功', 'user:next']);
    const page2 = H.readHistory(f, { max: 10, before: page1.from });
    assert.deepStrictEqual(shape(page2.items), ['user:/auto-mode-setup'], 'the system-line copy is not drawn again');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('PR #60 review: a line that draws nothing between the two writings does not bring the output back', () => {
  const meta = L({ type: 'user', isMeta: true, uuid: 'm1', timestamp: T(3), message: { role: 'user', content: '<local-command-caveat>Caveat: x</local-command-caveat>' } });
  const lines = [cmd('k1', 2, '/auto-mode-setup'), sysOut('o1', 2, JSONOUT), meta,
    L({ type: 'user', uuid: 'u1', timestamp: T(8), message: { role: 'user', content: '<local-command-stdout>' + JSONOUT + '</local-command-stdout>' } }), said('u2', 9, 'next')];
  const d = tmpDir('sb-cmdout-meta-'), f = path.join(d, 't.jsonl');
  fs.writeFileSync(f, lines.join('\n') + '\n');
  try {
    const want = ['user:/auto-mode-setup', 'cmdout:' + JSONOUT, 'user:next'];
    assert.deepStrictEqual(shape(H.readHistory(f, { max: 50 }).items), want, 'one page');
    const page1 = H.readHistory(f, { max: 2 }), page2 = H.readHistory(f, { max: 50, before: page1.from });
    assert.deepStrictEqual(shape(page2.items.concat(page1.items)), want, 'two pages');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
