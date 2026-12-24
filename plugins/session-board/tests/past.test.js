'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Past = require('../lib/past');
const K = require('../lib/keep');

const made = [];
const tmp = () => { const d = tmpDir('sb-past-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

const user = (text, extra) => JSON.stringify(Object.assign({ type: 'user', cwd: 'C:\\w\\proj', timestamp: '2026-11-10T03:00:00.000Z', message: { role: 'user', content: text } }, extra));
const SID = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;

test('past: what you said is read from the two ends of a transcript, however long the middle is', () => {
  const d = tmp(), proj = path.join(d, 'C--w-proj');
  fs.mkdirSync(proj, { recursive: true });
  const big = path.join(proj, SID(1) + '.jsonl');
  const filler = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(4000) }] } });
  fs.writeFileSync(big, [
    JSON.stringify({ type: 'summary', cwd: 'C:\\w\\proj' }),
    user('<command-name>/clear</command-name>'),                           // put there by Claude Code, not said by you
    user([{ type: 'text', text: '第一句  [Image #1]\n問延長線' }]),
    ...Array.from({ length: 300 }, () => filler),                          // 1.2 MB in the middle, never read
    user('中間說的話'),
    ...Array.from({ length: 300 }, () => filler),
    user([{ type: 'tool_result', content: 'not text' }]),
    user('最後一句', { timestamp: '2026-11-12T03:00:00.000Z' }),
    JSON.stringify({ type: 'ai-title', aiTitle: '買延長線', sessionId: SID(1) }),
    user('subagent 說的', { isSidechain: true }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, SID(2) + '.jsonl'), user('只有一句 redcap') + '\n');
  fs.writeFileSync(path.join(proj, SID(3) + '.jsonl'), JSON.stringify({ type: 'summary', cwd: 'C:\\w\\proj' }) + '\n');   // nothing said: left out
  fs.writeFileSync(path.join(proj, 'agent-abc.jsonl'), user('a subagent record') + '\n');                                 // cannot be resumed: left out
  const old = path.join(proj, SID(4) + '.jsonl');
  fs.writeFileSync(old, user('兩個月前') + '\n');
  fs.utimesSync(old, new Date(Date.now() - 60 * 86400000), new Date(Date.now() - 60 * 86400000));

  assert.ok(fs.statSync(big).size > 2 * 1024 * 1024);
  assert.deepStrictEqual(Past.ends(big), { cwd: 'C:\\w\\proj', first: '第一句 問延長線', last: '最後一句', lastAt: Date.parse('2026-11-12T03:00:00.000Z'), entry: '', src: '', blocks: false });
  assert.strictEqual(Past.lastSaid(big), '最後一句');

  const all = Past.list({ projectsDir: d });
  assert.deepStrictEqual(all.items.map((x) => [x.sessionId, x.title, x.folder, x.last]).sort(), [[SID(1), '買延長線', 'proj', '最後一句'], [SID(2), '只有一句 redcap', 'proj', '只有一句 redcap']]);
  assert.strictEqual(all.total, 3);                                         // the 60-day-old one and the subagent file are not even counted
  assert.deepStrictEqual(Past.list({ projectsDir: d, q: 'REDCAP' }).items.map((x) => x.sessionId), [SID(2)]);
  assert.deepStrictEqual(Past.list({ projectsDir: d, q: '延長線' }).items.map((x) => x.sessionId), [SID(1)]);   // title and first sentence
  assert.strictEqual(Past.list({ projectsDir: d, q: '中間說的話' }).matched, 0);                               // the middle is not searched
  // a name given on the board finds it too (it is not in the transcript)
  assert.deepStrictEqual(Past.list({ projectsDir: d, q: '我的專案名', names: { [SID(2)]: '我的專案名 X' } }).items.map((x) => x.sessionId), [SID(2)]);
  assert.strictEqual(Past.list({ projectsDir: d, q: '我的專案名' }).matched, 0, 'without the names it is not found');
  assert.deepStrictEqual(Past.list({ projectsDir: d, exclude: new Set([SID(1)]) }).items.map((x) => x.sessionId), [SID(2)]);
  assert.strictEqual(Past.find(d, SID(4)).first, '兩個月前');                 // by id, whatever its age
  assert.strictEqual(Past.find(d, '..\\x'), null);
});

test('past: the latest 30 days by default, the earlier ones counted by folder and listed when asked; a search is never limited in time', () => {
  const d = tmp(), a = path.join(d, 'C--w-old'), b = path.join(d, 'C--w-new');
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
  const now = Date.now(), put = (dir, n, text, cwd, daysAgo) => { const f = path.join(dir, SID(n) + '.jsonl'); fs.writeFileSync(f, user(text, { cwd }) + '\n'); const t = (now - daysAgo * 86400000) / 1000; fs.utimesSync(f, t, t); };
  put(a, 1, '四個月前的範本研究', 'C:\\w\\old', 120);
  put(a, 2, '兩個月前的報表', 'C:\\w\\old', 60);
  put(b, 3, '昨天的', 'C:\\w\\new', 1);
  const recent = Past.list({ projectsDir: d, now });
  assert.deepStrictEqual([recent.items.map((x) => x.sessionId), recent.days, recent.older, recent.olderDirs], [[SID(3)], 30, 2, { 'c--w-old': 2 }]);
  assert.strictEqual(Past.dirKey('C:\\w\\OLD\\'), 'c--w-old', "a folder's key: Claude Code's name for it, any case, a slash at the end or not");
  const every = Past.list({ projectsDir: d, now, days: 0 });
  assert.deepStrictEqual([every.items.map((x) => x.sessionId), every.older], [[SID(3), SID(2), SID(1)], 0], 'asked for: all of them, newest first');
  const found = Past.list({ projectsDir: d, now, q: '範本研究' });
  assert.deepStrictEqual([found.items.map((x) => x.sessionId), found.days], [[SID(1)], 0], 'a search looks at every one, however old');
  return Past.listAsync({ projectsDir: d, now, days: 0 }).then((x) => assert.deepStrictEqual(x, every, 'the same, a few at a time'));
});

test('keep: a session you ended yourself is known at once, also when the board was not running', () => {
  const d = tmp(), file = path.join(d, 'keep.json');
  const A = { sessionId: SID(1), cwd: 'C:\\w\\x', title: 'A', pid: 1 }, B = { sessionId: SID(2), cwd: 'C:\\w\\b', title: 'B', pid: 2 }, C = { sessionId: SID(3), cwd: 'C:\\w\\a', title: 'C', pid: 3 };
  const k = new K.Keeper(file);
  k.observe([A, B], 99000);
  k.observe([A, B, C], 100000);                                             // C is the one seen open last in its folder
  k.setCommand(A.sessionId, 'claude --a'); k.setCommand(C.sessionId, 'claude --c'); k.setCommand(B.sessionId, 'claude --c');
  // The board stops. Then A is exited by hand, B is killed with the machine ("other"), C's note is from before it was last seen.
  const ended = new Map([[A.sessionId, { reason: 'prompt_input_exit', at: 200000 }], [B.sessionId, { reason: 'other', at: 200000 }], [C.sessionId, { reason: 'logout', at: 100000 - 3600000 }]]);
  const next = new K.Keeper(file);
  next.observe([], 300000, ended);
  assert.deepStrictEqual(next.restorable().map((x) => x.title).sort(), ['B', 'C']);
  assert.deepStrictEqual(next.recentlyClosed().map((x) => [x.title, x.closedAt]), [['A', 200000]]);
  // A note about a session that is open is not acted on.
  const live = new K.Keeper(path.join(d, 'k2.json'));
  live.observe([A], 100000, new Map([[A.sessionId, { reason: 'prompt_input_exit', at: 100000 }]]));
  assert.strictEqual(live.isKept(A.sessionId), true);
  // Ended from the board.
  live.markClosed(A.sessionId, 150000);
  assert.strictEqual(live.isKept(A.sessionId), false);
  live.markClosed(B.sessionId, 160000, { cwd: B.cwd, title: 'B' });         // ended before the board had noted it down
  assert.deepStrictEqual(live.recentlyClosed().map((x) => x.title), ['B']);   // A is not listed until the board sees it gone
  // The command for a conversation with none on record.
  assert.strictEqual(next.defaultCommand('C:\\w\\a'), 'claude --c');       // the one last used in that folder
  assert.strictEqual(next.defaultCommand('C:\\elsewhere'), 'claude --c');   // most used overall
  assert.strictEqual(new K.Keeper(path.join(d, 'empty.json')).defaultCommand('C:\\x'), 'claude');
});

test('interrupted: a transcript that stops in the middle of a turn, and one that does not', () => {
  const d = tmp();
  const write = (name, lines) => { const f = path.join(d, name); fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); return f; };
  const you = (text, extra) => Object.assign({ type: 'user', message: { role: 'user', content: text } }, extra);
  const claude = (content, stop) => ({ type: 'assistant', message: { role: 'assistant', content, stop_reason: stop === undefined ? 'end_turn' : stop } });
  const say = [{ type: 'text', text: '做完了' }], call = [{ type: 'text', text: '我來跑測試' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }];
  const result = you([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]);
  assert.strictEqual(Past.interrupted(write('done.jsonl', [you('幫我改'), claude(say)])), false);                       // Claude had the last word
  assert.strictEqual(Past.interrupted(write('asked.jsonl', [you('幫我改'), claude(say), you('再改一下')])), true);       // you asked, no answer yet
  assert.strictEqual(Past.interrupted(write('tool.jsonl', [you('跑測試'), claude(call, 'tool_use')])), true);           // a tool was called and never came back
  assert.strictEqual(Past.interrupted(write('result.jsonl', [you('跑測試'), claude(call, 'tool_use'), result])), true); // the tool came back, Claude had not gone on
  assert.strictEqual(Past.interrupted(write('partial.jsonl', [you('寫報告'), claude([{ type: 'text', text: '第一段' }], null)])), true);   // cut off while writing
  assert.strictEqual(Past.interrupted(write('stopped.jsonl', [you('跑很久'), claude(call, 'tool_use'), you([{ type: 'text', text: '[Request interrupted by user for tool use]' }])])), false);   // you stopped it yourself
  // What a subagent or Claude Code itself wrote after the end does not change the answer.
  assert.strictEqual(Past.interrupted(write('side.jsonl', [you('幫我改'), claude(say), you('子代理的提示', { isSidechain: true }), you('<meta>', { isMeta: true }), { type: 'system', subtype: 'x' }])), false);
  assert.strictEqual(Past.interrupted(path.join(d, 'missing.jsonl')), false);
  assert.strictEqual(Past.interrupted(write('empty.jsonl', [{ type: 'summary' }])), false);
});

test('the launcher can open a conversation with something to say, as one quoted argument', () => {
  const sid = '11111111-2222-3333-4444-555555555555';
  assert.match(K.launcherText('claude --x "a b"', sid, true, '請接著把"被中斷"的工作\n做完 100%'), /\r\nclaude --x "a b" --resume 11111111-2222-3333-4444-555555555555 "請接著把 被中斷 的工作 做完 100%%"\r\n$/);
  assert.match(K.launcherText('claude', sid, true), /\r\nclaude --resume 11111111-2222-3333-4444-555555555555\r\n$/);   // nothing to say: as before
});

test('a compaction summary at the end of a transcript is not a message left unanswered', () => {
  const d = tmpDir('sb-past-');
  const line = (o) => JSON.stringify(Object.assign({ sessionId: 's', timestamp: '2026-11-13T12:00:00.000Z', isSidechain: false }, o));
  const reply = line({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '做完了' }] } });
  const summary = (flags) => line(Object.assign({ type: 'user', message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } }, flags));
  const write = (name, lines) => { const f = path.join(d, name); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
  // An idle session whose transcript ends with the summary Claude Code wrote while compacting: not cut off.
  assert.strictEqual(Past.interrupted(write('a.jsonl', [reply, line({ type: 'system', subtype: 'compact_boundary' }), summary({ isCompactSummary: true, isVisibleInTranscriptOnly: true }), line({ type: 'attachment' })])), false);
  assert.strictEqual(Past.interrupted(write('b.jsonl', [reply, summary({ isVisibleInTranscriptOnly: true })])), false);
  // The same text typed by you, with no such mark, is a message still owed an answer.
  assert.strictEqual(Past.interrupted(write('c.jsonl', [reply, summary({})])), true);
  // And a summary followed by real unfinished work is still cut off.
  assert.strictEqual(Past.interrupted(write('e.jsonl', [summary({ isCompactSummary: true }), line({ type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } })])), true);
  fs.rmSync(d, { recursive: true, force: true });
});

test('what a tool call did: the command, the content written, the change made; found again by the id of its line', () => {
  const H = require('../lib/history');
  assert.strictEqual(H.toolDetail('Bash', { command: 'echo hi > a.txt', description: 'Write a note' }), '# Write a note\necho hi > a.txt');
  assert.strictEqual(H.toolDetail('Write', { file_path: 'C:/x/a.txt', content: 'hello' }), 'C:/x/a.txt\n\nhello');
  assert.strictEqual(H.toolDetail('Edit', { file_path: 'C:/x/a.txt', old_string: 'a', new_string: 'b' }), 'C:/x/a.txt\n\n－ 原本\na\n\n＋ 改成\nb');
  assert.strictEqual(H.toolDetail('Grep', { pattern: 'foo', path: 'src', '-n': true, extra: { nested: 1 } }), 'pattern: foo\npath: src\n-n: true');
  assert.ok(H.toolDetail('Write', { file_path: 'a', content: 'x'.repeat(9000) }).includes('個字沒有顯示'));          // a large file is cut, and says so
  assert.strictEqual(H.toolDetail('Bash', null), '');
  const d = tmpDir('sb-tool-'), f = path.join(d, 't.jsonl');
  const uuid = '11111111-2222-3333-4444-555555555555';
  fs.writeFileSync(f, [JSON.stringify({ type: 'user', uuid: 'aaaaaaaa-0000-0000-0000-000000000000', message: { content: 'do it' } }),
    JSON.stringify({ type: 'assistant', uuid, message: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', name: 'Bash', input: { command: 'dir' } }] } })].join('\n') + '\n');
  assert.deepStrictEqual(H.toolDetailAt(f, uuid + ':1'), { tool: 'Bash', detail: 'dir' });
  assert.deepStrictEqual([H.toolDetailAt(f, uuid + ':0'), H.toolDetailAt(f, 'nope'), H.toolDetailAt(f, 'bbbbbbbb-0000-0000-0000-000000000000:0')], [null, null, null]);   // a text block, a bad id, a line that is not there
});

test('the pictures of a message: the transcript says which blocks they are, and one is read back by the entry and the block', () => {
  const H = require('../lib/history');
  const d = tmpDir('sb-pic-'), f = path.join(d, 't.jsonl');
  const uuid = '22222222-3333-4444-5555-666666666666', png = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
  const entry = { type: 'user', uuid, timestamp: '2026-11-16T03:00:00Z', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }, { type: 'text', text: '這張圖是什麼' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }] } };
  const items = H.itemsOf(entry);
  assert.deepStrictEqual([items.length, items[0].role, items[0].text, items[0].images, items[0].imgAt, JSON.stringify(items).includes(png.toString('base64'))], [1, 'user', '這張圖是什麼', 2, [0, 2], false]);   // counted and located, not carried
  assert.strictEqual(H.itemsOf({ type: 'user', uuid, message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } })[0].imgAt.length, 1);   // a message that is only a picture is still a message
  assert.strictEqual(H.itemsOf({ type: 'user', uuid, message: { content: [{ type: 'text', text: '只有字' }] } })[0].imgAt, undefined);
  fs.writeFileSync(f, [JSON.stringify({ type: 'user', uuid: 'aaaaaaaa-0000-0000-0000-000000000000', message: { content: 'x' } }), JSON.stringify(entry), JSON.stringify({ type: 'assistant', uuid: 'bbbbbbbb-0000-0000-0000-000000000000', message: { content: [{ type: 'text', text: 'ok' }] } })].join('\n') + '\n');
  const a = H.imageAt(f, uuid, 0);
  assert.deepStrictEqual([a.mime, a.bytes.equals(png), H.imageAt(f, uuid, 2).mime], ['image/png', true, 'image/jpeg']);
  assert.deepStrictEqual([H.imageAt(f, uuid, 1), H.imageAt(f, uuid, 9), H.imageAt(f, 'cccccccc-0000-0000-0000-000000000000', 0), H.imageAt(f, '../x', 0), H.imageAt(f, uuid, -1)], [null, null, null, null, null]);   // a text block, no such block, no such entry, a bad id
  // a block that claims to be a picture of a kind not shown is not served
  fs.appendFileSync(f, JSON.stringify({ type: 'user', uuid: 'dddddddd-0000-0000-0000-000000000000', message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'text/html', data: 'PGI+' } }] } }) + '\n');
  assert.strictEqual(H.imageAt(f, 'dddddddd-0000-0000-0000-000000000000', 0), null);
});

test('what you said while a turn was running is read as yours: shown, counted as the latest thing you said, and its pictures found', () => {
  const H = require('../lib/history'), Past = require('../lib/past'), W = require('../lib/watchdog');
  const d = tmpDir('sb-mid-'), f = path.join(d, 't.jsonl');
  const att = (uuid, prompt, extra) => ({ type: 'attachment', uuid, timestamp: '2026-11-16T04:00:00Z', attachment: Object.assign({ type: 'queued_command', prompt, commandMode: 'prompt' }, extra || {}) });
  const said = att('33333333-0000-0000-0000-000000000001', [{ type: 'text', text: '剩下的不要跑了' }]);
  assert.deepStrictEqual(H.itemsOf(said), [{ id: '33333333-0000-0000-0000-000000000001', role: 'user', text: '剩下的不要跑了', mid: true, ts: Date.parse('2026-11-16T04:00:00Z') }]);
  assert.deepStrictEqual(H.itemsOf(att('u2', '純文字也算')).map((x) => x.text), ['純文字也算']);
  const pic = att('33333333-0000-0000-0000-000000000002', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw==' } }, { type: 'text', text: '看圖' }]);
  assert.deepStrictEqual([H.itemsOf(pic)[0].imgAt, H.itemsOf(pic)[0].images], [[0], 1]);
  // the same record is used for things nobody typed: left out
  for (const e of [att('n1', '<task-notification>\n<task-id>x</task-id>'), att('n2', [{ type: 'text', text: '<agent-message from="a">hi</agent-message>' }]), att('n3', '<cross-session-message>x'), att('n4', '背景回報', { commandMode: 'task-notification' }),
    Object.assign(att('n5', '子代理裡的'), { isSidechain: true }), { type: 'attachment', uuid: 'n6', attachment: { type: 'skill_listing' } }]) assert.deepStrictEqual(H.itemsOf(e), [], JSON.stringify(e).slice(0, 60));
  const user = (t, ts) => ({ type: 'user', uuid: 'aaaaaaaa-0000-0000-0000-00000000000' + ts, timestamp: '2026-11-16T03:5' + ts + ':00Z', cwd: 'C:\\w', message: { content: t } });
  const asst = (t) => ({ type: 'assistant', uuid: 'bbbbbbbb-0000-0000-0000-000000000000', timestamp: '2026-11-16T04:01:00Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: t }] } });
  fs.writeFileSync(f, [user('第一句', 1), said, pic, asst('好')].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.deepStrictEqual(H.readHistory(f).items.map((x) => x.role + ':' + x.text), ['user:第一句', 'user:剩下的不要跑了', 'user:看圖', 'assistant:好']);   // in the order they happened
  assert.deepStrictEqual([Past.ends(f).first, Past.ends(f).last], ['第一句', '看圖']);
  assert.strictEqual(H.imageAt(f, '33333333-0000-0000-0000-000000000002', 0).mime, 'image/png');
  // cut off: said mid-turn and never answered counts as owed an answer; an error line with something said after it is not an ending
  const g = path.join(d, 'g.jsonl');
  fs.writeFileSync(g, [user('做事', 1), { type: 'assistant', timestamp: '2026-11-16T04:00:30Z', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 529 Overloaded.' }] } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.strictEqual(W.ending(g).kind, 'error');
  fs.appendFileSync(g, JSON.stringify(said) + '\n');
  assert.deepStrictEqual([W.ending(g), Past.interrupted(g)], [null, true]);
});

test('a slash command that started a turn is the latest thing you said, as the conversation shows it: "/x args" (asked 2026-12-07)', () => {
  const d = tmp(), proj = path.join(d, 'C--w-proj'); fs.mkdirSync(proj, { recursive: true });
  const f = path.join(proj, SID(7) + '.jsonl');
  const at = (t, ts, extra) => user(t, Object.assign({ timestamp: ts }, extra));
  const SKILL = '<command-message>deliver-report:deliver-report</command-message>\n<command-name>/deliver-report:deliver-report</command-name>\n<command-args>交付 HTML</command-args>';
  fs.writeFileSync(f, [
    at('<command-name>/clear</command-name>\n<command-message>clear</command-message>', '2026-12-05T01:00:00.000Z'),   // a fresh one starts with it
    at('我不是指那個i', '2026-12-05T02:00:00.000Z'),
    at(SKILL, '2026-12-07T08:00:04.121Z', { turnOrigin: 'sdk' }),
  ].join('\n') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f)], ['/deliver-report:deliver-report 交付 HTML', Date.parse('2026-12-07T08:00:04.121Z')]);
  assert.deepStrictEqual([Past.ends(f).first, Past.ends(f).last], ['我不是指那個i', '/deliver-report:deliver-report 交付 HTML']);
  // Claude Code's own commands start no turn (no turnOrigin): not said - the latest stays the one before
  fs.appendFileSync(f, [at('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>', '2026-12-07T09:00:00.000Z'),
    at('<local-command-stdout>Set model to opus</local-command-stdout>', '2026-12-07T09:00:00.500Z'),
    at('<command-name>/exit</command-name>\n<command-message>exit</command-message>', '2026-12-07T09:01:00.000Z')].join('\n') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f)], ['/deliver-report:deliver-report 交付 HTML', Date.parse('2026-12-07T08:00:04.121Z')]);
  // a conversation of Claude Code's commands only: nothing said, not listed; one begun with a skill: titled by it
  fs.writeFileSync(path.join(proj, SID(8) + '.jsonl'), [at('<command-name>/usage</command-name>\n<command-message>usage</command-message>', '2026-12-07T09:00:00.000Z'),
    at('<command-name>/exit</command-name>', '2026-12-07T09:00:05.000Z')].join('\n') + '\n');
  const sk = path.join(proj, SID(9) + '.jsonl');
  fs.writeFileSync(sk, [at('<command-name>/model</command-name><command-args>opus</command-args>', '2026-12-07T09:00:00.000Z'), at(SKILL, '2026-12-07T09:00:10.000Z', { turnOrigin: 'human' })].join('\n') + '\n');
  const listed = Past.list({ projectsDir: d }).items.map((x) => [x.sessionId, x.title]);
  assert.ok(!listed.some(([s]) => s === SID(8)), 'commands of its own only: ' + JSON.stringify(listed));
  assert.deepStrictEqual(listed.find(([s]) => s === SID(9)), [SID(9), '/deliver-report:deliver-report 交付 HTML']);
  // the form: either order, no args, args over lines; the board's /rename and the fresh starts not, even with a turn
  const turn = { turnOrigin: 'human' };
  assert.strictEqual(Past.said('<command-name>/goal2:goal</command-name><command-message>goal2:goal</command-message><command-args></command-args>', 200, turn), '/goal2:goal');
  assert.strictEqual(Past.said('<command-args>只看\n  A 檔</command-args><command-name>/harness:review</command-name>', 200, turn), '/harness:review 只看 A 檔');
  assert.strictEqual(Past.said([{ type: 'text', text: '<command-message>x</command-message>\n<command-name>/x</command-name>' }], 200, turn), '/x');
  assert.strictEqual(Past.said('<command-name>/x</command-name>'), '', 'no entry given: not one');
  for (const n of ['rename', 'clear', 'reset', 'new']) assert.strictEqual(Past.said('<command-name>/' + n + '</command-name><command-args>合作3</command-args>', 200, turn), '', n);
  assert.strictEqual(Past.said('<command-message>x</command-message>', 200, turn), '', 'no name: not a command');
  assert.strictEqual(Past.said('<local-command-stdout>Set model</local-command-stdout>', 200, turn), '');
  assert.strictEqual(Past.said('<task-notification>x</task-notification>', 200, turn), '');
  assert.strictEqual(Past.said('請看 <command-name>/x</command-name> 這段'), '請看 <command-name>/x</command-name> 這段');   // mentioned in a sentence
  // what you say after it is the latest again (read as the transcript grows)
  fs.appendFileSync(f, at('再說一句', '2026-12-07T10:00:00.000Z') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f)], ['再說一句', Date.parse('2026-12-07T10:00:00.000Z')]);
});

test('a slash command sent while a turn runs is recorded as typed, "/x args": said, as any message then (review 2026-12-07)', () => {
  const d = tmp(), f = path.join(d, SID(5) + '.jsonl');
  // as Claude Code 2.1.307 wrote one (the only one in 2 242 messages sent mid-turn on this computer): plain text, no tags, no turnOrigin
  const mid = (prompt, ts) => JSON.stringify({ type: 'attachment', timestamp: ts, attachment: { type: 'queued_command', prompt, commandMode: 'prompt' } });
  fs.writeFileSync(f, [user('先做這個', { timestamp: '2026-12-07T01:00:00.000Z' }), mid('/deliver-report:test-report-docx 完成之後幫我製作', '2026-12-07T01:05:00.000Z')].join('\n') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f), Past.ends(f).last], ['/deliver-report:test-report-docx 完成之後幫我製作', Date.parse('2026-12-07T01:05:00.000Z'), '/deliver-report:test-report-docx 完成之後幫我製作']);
  // the tags never come this way as yours (lib/history.js NOT_SAID_MID): left out, as before
  fs.appendFileSync(f, mid('<command-name>/model</command-name>', '2026-12-07T01:06:00.000Z') + '\n');
  assert.strictEqual(Past.lastSaid(f), '/deliver-report:test-report-docx 完成之後幫我製作');
});

test('a message with a quotation: the line about it is your words, not the marks the page wraps it in (2026-12-24)', () => {
  // the page's own wrapping, so that a change there is met here
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const quoteWrap = new Function(/const Q_END = .*/.exec(html)[0] + '\n' + /const quoteWrap = .*/.exec(html)[0] + '\nreturn quoteWrap;')();
  const q = { source: '這段對話', title: 'Claude 的回覆', text: '第一段\n\n第二段 ⟦原文裡的括號⟧' }, d = tmp(), f = path.join(d, SID(6) + '.jsonl');
  fs.writeFileSync(f, user(quoteWrap('照建議', q), { timestamp: '2026-12-07T01:00:00.000Z' }) + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.ends(f).first, Past.ends(f).last], ['照建議（附引用）', '照建議（附引用）', '照建議（附引用）']);
  assert.strictEqual(Past.said(quoteWrap('', q)), '（引用）Claude 的回覆');
  assert.strictEqual(Past.said(quoteWrap('看這個', q).slice(0, 90)), '看這個（附引用）', 'its end cut off');
  assert.match(Past.said(quoteWrap('照建議', q), 5000), /第二段/, 'whole, for the search: the quoted words are still found');
  assert.strictEqual(Past.said('說明 ⟦引用⟧ 是什麼'), '說明 ⟦引用⟧ 是什麼');
});
