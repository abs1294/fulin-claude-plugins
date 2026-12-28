'use strict';
// node --test plugins/session-board/tests/provider-parity.test.js
// What a Codex/Copilot/Gemini conversation was offered and could not do (asked 2026-12-22: 「ui 上有些地方沒有聯動，
// 你全部的地方都有掃過嗎」): a role chosen and never used, 編輯重送 and /btw answered from a Claude transcript those
// conversations do not have, schedules always opening Claude, the LINE secretary reading every reply as Claude's.
// Fake provider processes (tests/_fake.js); the real Codex CLI was run by hand the same day (role, thread/revert, /btw).
const { tmpDir } = require('./_tmp');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Channels } = require('../lib/chat');
const Aside = require('../lib/aside');
const { Secretary } = require('../lib/line');
const { Schedules, clean } = require('../lib/schedule');
const { Runner } = require('../lib/schedrun');
const { said, fakeCodexRpc, codexHandshake, fakeCopilotRpc, fakeGeminiRpc, lines, noSync } = require('./_fake');

const made = [];
const tmp = () => { const d = tmpDir('sb-parity-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const ticks = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const ROLE = '---\nname: pirate\ndescription: 海盜船長\ntools: Read\n---\n你是海盜船長巴博，每句話用「啊哈！」開頭。\n';
const withRole = (d) => { fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'agents', 'pirate.md'), ROLE); };
const turnDone = (p) => lines(p, [{ method: 'turn/completed', params: { turn: { id: 'x', status: 'completed', error: null } } }]);

test('a role on Codex: its file (frontmatter left out) goes as developer instructions on every thread start and resume', async () => {
  const d = tmp(); withRole(d);
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') { lines(p, [{ method: 'item/completed', params: { item: { id: 'a' + n, type: 'agentMessage', text: 'ok' } } }]); turnDone(p); }
  });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.deepStrictEqual(ch.setAgent(c.sessionId, 'pirate'), { ok: true, agent: 'pirate' });
  ch.send(c.sessionId, '你是誰', undefined, '', undefined, { yours: true }); await ticks(8);
  ch.send(c.sessionId, '再說一次'); await ticks(8);
  const start = fake.calls[0].sent.find((m) => m.method === 'thread/start').params, resume = fake.calls[1].sent.find((m) => m.method === 'thread/resume').params;
  for (const tp of [start, resume]) {
    assert.match(tp.developerInstructions, /角色是「pirate」（海盜船長）/);
    assert.match(tp.developerInstructions, /你是海盜船長巴博/);
    assert.doesNotMatch(tp.developerInstructions, /tools: Read/, 'frontmatter not carried');
  }
  assert.strictEqual(said(fake.calls[0].input), '你是誰', 'Codex: not put into the message itself');
  // no role: nothing sent
  const c2 = ch.create(d, undefined, { provider: 'codex' }); ch.send(c2.sessionId, 'hi'); await ticks(8);
  assert.ok(!('developerInstructions' in fake.calls[2].sent.find((m) => /^thread\//.test(m.method)).params));
});

for (const [prov, mk, bin, end] of [
  ['copilot', fakeCopilotRpc, 'copilotBin', (p, n) => { lines(p, [{ type: 'session.start', data: { sessionId: 'cp-1' } }, { type: 'assistant.message', data: { content: 'ok' } }, { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0); }],
  ['gemini', fakeGeminiRpc, 'geminiBin', (p, n) => { lines(p, [{ type: 'init', session_id: 'gm-1', model: 'g' }, { type: 'message', role: 'assistant', content: 'ok' }, { type: 'result', status: 'success', stats: {} }]); p.emit('exit', 0); }],
]) {
  test('a role on ' + prov + ': given once, ahead of the first message (the log shows only what you wrote)', async () => {
    const d = tmp(); withRole(d);
    const fake = mk(end, 7000);
    const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, [bin]: () => '/fake/' + prov, [prov + 'Sync']: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: prov });
    ch.setAgent(c.sessionId, 'pirate');
    ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }); await ticks(10);
    ch.send(c.sessionId, '第二問'); await ticks(10);
    assert.match(fake.calls[0].input, /<agent-role>\n你在這個對話裡的角色是「pirate」[\s\S]*你是海盜船長巴博[\s\S]*<\/agent-role>[\s\S]*第一問$/);
    assert.strictEqual(fake.calls[1].input, '第二問', 'once only');
    assert.deepStrictEqual(c.log.filter((x) => x.role === 'user').map((x) => x.text), ['第一問', '第二問']);
  });
}

test('a role on copilot: a first turn that failed has not given it - the next one gives it again; a role file gone is said', async () => {
  const d = tmp(); withRole(d);
  const fake = fakeCopilotRpc((p, n) => {
    if (n === 1) { p.emit('exit', 1); return; }   // died with no result
    lines(p, [{ type: 'session.start', data: { sessionId: 'cp-1' } }, { type: 'assistant.message', data: { content: 'ok' } }, { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0);
  }, 7000);
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  ch.setAgent(c.sessionId, 'pirate');
  ch.send(c.sessionId, '第一問'); await ticks(10);
  ch.send(c.sessionId, '第二問'); await ticks(10);
  ch.send(c.sessionId, '第三問'); await ticks(10);
  assert.match(fake.calls[0].input, /<agent-role>/);
  assert.match(fake.calls[1].input, /<agent-role>[\s\S]*第二問$/, 'given again: the first did not get through');
  assert.strictEqual(fake.calls[2].input, '第三問');
  fs.rmSync(path.join(d, '.claude', 'agents', 'pirate.md'));
  const c2 = ch.create(d, undefined, { provider: 'copilot' }); ch.setAgent(c2.sessionId, 'pirate');
  // the role list no longer has it: setAgent refuses, so the role is set by hand as a restart would bring it back
  c2.agent = 'pirate';
  ch.send(c2.sessionId, 'hi'); await ticks(10);
  assert.ok(c2.log.some((x) => x.role === 'notice' && /角色「pirate」找不到設定檔/.test(x.text)), 'said, not silent');
});

// A Codex app-server that numbers its turns and answers thread/revert (or refuses it).
function codexServer(o = {}) {
  let turns = 0;
  return fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'thread/revert') { if (o.onRevert) o.onRevert(); if (o.refuse) lines(p, [{ id: msg.id, error: { code: -32600, message: 'cannot revert' } }]); else lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]); return; }
    if (msg.method === 'turn/start') { turns++; lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }, { method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); return; }
    codexHandshake(p, msg, call, n, { threadId: 'th-1' });
  });
}
// what /api/rewind does for a Codex conversation (server.js): the turn to go back to, and the message the log is cut at
// once Codex has gone back - the log itself is not touched until then
const rewind = (c, item) => { c.revertBefore = { turnId: item.turnId, atId: item.id }; };

test('編輯重送 on Codex: each message knows its turn; the thread goes back before it (thread/revert), then the edited words go', async () => {
  const d = tmp(), fake = codexServer();
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  const users = c.log.filter((x) => x.role === 'user');
  assert.deepStrictEqual(users.map((x) => x.turnId), ['T1', 'T2']);
  rewind(c, users[1]);
  ch.send(c.sessionId, '二改'); await ticks(10);
  const sent = fake.calls[2].sent.map((m) => m.method);
  assert.deepStrictEqual(sent.slice(-3), ['thread/resume', 'thread/revert', 'turn/start'], 'back first, then the turn');
  assert.deepStrictEqual(fake.calls[2].sent.find((m) => m.method === 'thread/revert').params, { threadId: 'th-1', beforeTurnId: 'T2' });
  assert.strictEqual(said(fake.calls[2].input), '二改');
  assert.deepStrictEqual(c.log.filter((x) => x.role !== 'tool').map((x) => x.text), ['一', '答1', '二改', '答3']);
  assert.strictEqual(c.revertBefore, undefined);
});

test('編輯重送 on Codex refused by Codex: the log is put back, the edited words are not sent, and it says so', async () => {
  const d = tmp(), fake = codexServer({ refuse: true });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  ch.send(c.sessionId, '二改'); await ticks(10);
  assert.ok(!fake.calls[2].sent.some((m) => m.method === 'turn/start'), 'not sent');
  assert.deepStrictEqual(c.log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text), ['一', '答1', '二', '答2'], 'the log as it was; the edited words not left in it');
  assert.match(c.log[c.log.length - 1].text, /Codex 沒能退回到你改的那一則，改過的訊息沒有送出[\s\S]*你改的字：二改/);
  assert.strictEqual(c.revertBefore, undefined);
});

test('編輯重送 on Codex stopped before it went back: the log is whole, and the next message is an ordinary one (nothing left to go back with)', async () => {
  const d = tmp(); let hang = false;
  // codexServer's answers, hanging on thread/resume on demand
  let turns = 0;
  const f2 = fakeCodexRpc((p, msg, call, n) => {
    if (hang && msg.method === 'thread/resume') return;
    if (msg.method === 'thread/revert') { lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]); return; }
    if (msg.method === 'turn/start') { turns++; lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }, { method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); return; }
    codexHandshake(p, msg, call, n, { threadId: 'th-1' });
  });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: f2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  hang = true;
  ch.send(c.sessionId, '二改'); await ticks(10);
  assert.strictEqual(c.revertBefore, undefined, 'taken by the turn that carries the edit');
  assert.ok(c._revertBusy, 'a second edit is kept out meanwhile');
  ch.stop(c.sessionId); await ticks(10);
  assert.deepStrictEqual(c.log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text), ['一', '答1', '二', '答2'], 'nothing was cut, the edited words not left in');
  assert.match(c.log[c.log.length - 1].text, /還沒退回到你改的那一則這一輪就結束了[\s\S]*你改的字：二改/);
  assert.strictEqual(c._revertBusy, false);
  hang = false;
  ch.send(c.sessionId, '三'); await ticks(10);
  const last = f2.calls[f2.calls.length - 1].sent.map((m) => m.method);
  assert.ok(!last.includes('thread/revert'), 'the next message does not go back');
  assert.strictEqual(f2.calls[f2.calls.length - 1].input, '三');
});

test('a Codex message long enough to be cut in the log still gets its turn id: trimLog makes a new object of it on every later log write (a notice during the handshake), so it is looked up by id', async () => {
  const d = tmp(); let ch, c, turns = 0;
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'thread/start') ch._turnLog(c, { role: 'notice', text: '握手時的提示' });   // as a hook-trust or authorization notice does
    if (msg.method === 'turn/start') { turns++; lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }, { method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); return; }
    codexHandshake(p, msg, call, n, { threadId: 'th-1' });
  });
  ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '長'.repeat(30000)); await ticks(10);
  const u = c.log.filter((x) => x.role === 'user');
  assert.strictEqual(u.length, 1);
  assert.strictEqual(u[0].turnId, 'T1');
});

// Every other way the edit's turn can end before Codex answers the revert: the edited words out, handed back
for (const [name, how, said] of [
  ['the resume fails', 'resumeError', /還沒退回到你改的那一則這一輪就結束了[\s\S]*你改的字：二改/],
  ['the revert is sent and never answered, then stopped', 'revertHang', /現在還不知道 Codex 那邊有沒有退回[\s\S]*下一次這個對話開始時，看板會先向 Codex 確認[\s\S]*你改的字：二改/],
  ['the process dies before the revert', 'resumeDie', /還沒退回到你改的那一則這一輪就結束了[\s\S]*你改的字：二改/],
]) {
  test('編輯重送 on Codex, ' + name + ': the log as it was, the edited words handed back', async () => {
    const d = tmp(); let mode = '', turns = 0;
    const f = fakeCodexRpc((p, msg, call, n) => {
      if (mode === 'resumeError' && msg.method === 'thread/resume') return lines(p, [{ id: msg.id, error: { code: -32000, message: 'boom' } }]);
      if (mode === 'resumeDie' && msg.method === 'thread/resume') return void setImmediate(() => p.emit('exit', 1));
      if (msg.method === 'thread/revert') { if (mode === 'revertHang') return; return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]); }
      if (msg.method === 'turn/start') { turns++; lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }, { method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); return; }
      codexHandshake(p, msg, call, n, { threadId: 'th-1' });
    });
    const ch = new Channels(path.join(d, 'channels.json'), { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
    rewind(c, c.log.filter((x) => x.role === 'user')[1]);
    mode = how;
    ch.send(c.sessionId, '二改'); await ticks(12);
    if (how === 'revertHang') { assert.ok(f.calls[2].sent.some((m) => m.method === 'thread/revert')); ch.stop(c.sessionId); await ticks(10); }
    assert.ok(!f.calls[2].sent.some((m) => m.method === 'turn/start'), 'not sent');
    assert.deepStrictEqual(c.log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text), ['一', '答1', '二', '答2']);
    assert.ok(c.log.some((x) => x.role === 'error' && said.test(x.text)), JSON.stringify(c.log.map((x) => x.role + ':' + x.text)));
    assert.strictEqual(c.log.filter((x) => x.role === 'error' && /你改的字/.test(x.text)).length, 1, 'said once');
    assert.strictEqual(c._revertBusy, false);
    // only a revert sent and not answered leaves something to ask next time
    if (how === 'revertHang') assert.deepStrictEqual(Object.keys(c.revertUnsure || {}).sort(), ['atId', 'turnId', 'upToId']);
    else assert.strictEqual(c.revertUnsure, undefined);
  });
}

// 編輯重送 whose revert is never answered (2026-12-22: 「Codex 還原顯示不確定，該修就修」): Codex's own thread/reverted
// notification counts as gone back; otherwise the next turn asks Codex (thread/turns/list) and the log follows the answer.
// o.revert: 'hang' (no answer), 'notifyDie' (thread/reverted, then the process dies before any answer);
// o.list: what thread/turns/list answers - an array of turn ids, or 'error'.
function unsureServer() {
  const o = { revert: '', list: null }, f = { o };
  let turns = 0;
  Object.assign(f, fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'thread/revert') {
      if (o.revert === 'hang') return;
      if (o.revert === 'notifyDie') { lines(p, [{ method: 'thread/reverted', params: { threadId: 'th-1' } }]); setImmediate(() => setImmediate(() => p.emit('exit', 1))); return; }
      return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]);
    }
    if (msg.method === 'thread/turns/list') {
      if (o.list === 'error') return lines(p, [{ id: msg.id, error: { code: -32601, message: 'method not found' } }]);
      return lines(p, [{ id: msg.id, result: { data: (o.list || []).map((id) => ({ id, items: [], itemsView: 'notLoaded', status: 'completed' })), nextCursor: null, backwardsCursor: null } }]);
    }
    if (msg.method === 'turn/start') {
      turns++;
      lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }]);
      if (o.revert !== 'notifyDie') { lines(p, [{ method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); }
      return;
    }
    codexHandshake(p, msg, call, n, { threadId: 'th-1' });
  }));
  return f;
}
// two messages, then an edit of the second whose revert goes out and is never answered, stopped: c.revertUnsure
async function unsureStart(f) {
  const d = tmp();
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  f.o.revert = 'hang'; ch.send(c.sessionId, '二改'); await ticks(12);
  ch.stop(c.sessionId); await ticks(10);
  f.o.revert = '';
  assert.ok(c.revertUnsure && c.revertUnsure.turnId === 'T2', 'not known: remembered for the next turn');
  return { ch, c };
}
const talk = (c) => c.log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text);

test('編輯重送 on Codex: thread/reverted came and the process died before the answer - gone back, the log cut, nothing left unsure', async () => {
  const f = unsureServer(), d = tmp();
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  f.o.revert = 'notifyDie'; ch.send(c.sessionId, '二改'); await ticks(20);
  assert.deepStrictEqual(f.calls[2].sent.map((m) => m.method).slice(-2), ['thread/revert', 'turn/start'], 'the edited words went on the notification');
  assert.strictEqual(said(f.calls[2].input), '二改');
  assert.deepStrictEqual(talk(c), ['一', '答1', '二改'], 'the part gone back from is out of the log');
  assert.ok(!c.log.some((x) => /不知道 Codex 那邊有沒有退回|不確定/.test(String(x.text))), JSON.stringify(c.log.map((x) => x.role + ':' + x.text)));
  assert.strictEqual(c.revertUnsure, undefined);
  assert.strictEqual(c._revertBusy, false);
});

test('編輯重送 on Codex left unsure, and Codex had gone back: the next turn asks first, cuts the log and says so plainly', async () => {
  const f = unsureServer(); const { ch, c } = await unsureStart(f);
  f.o.list = ['T1'];   // T2 gone, the turn before it still there
  ch.send(c.sessionId, '三'); await ticks(12);
  const last = f.calls[f.calls.length - 1];
  assert.deepStrictEqual(last.sent.map((m) => m.method).filter((m) => m !== 'hooks/list').slice(-3), ['thread/resume', 'thread/turns/list', 'turn/start'], 'asked before the turn');
  assert.deepStrictEqual(Object.assign({}, last.sent.find((m) => m.method === 'thread/turns/list').params), { threadId: 'th-1', limit: 100, sortDirection: 'desc', itemsView: 'notLoaded' });
  assert.strictEqual(last.input, '三', 'the new message goes on');
  assert.deepStrictEqual(talk(c), ['一', '答1', '三', '答3'], 'the edited message and what came after it are out');
  assert.ok(c.log.some((x) => x.role === 'notice' && /Codex 已經退回到你上次改的那一則之前[\s\S]*上次改過的字沒有送出，要送請再送一次/.test(x.text)));
  assert.ok(c.log.some((x) => x.role === 'error' && /你改的字：二改/.test(x.text)), 'the words handed back last time are not cut with it');
  assert.strictEqual(c.revertUnsure, undefined, 'asked once');
  ch.send(c.sessionId, '四'); await ticks(12);
  assert.ok(!f.calls[f.calls.length - 1].sent.some((m) => m.method === 'thread/turns/list'), 'not asked again');
});

test('編輯重送 on Codex left unsure: kept across a board restart, so the check still happens', async () => {
  const f = unsureServer(); const { ch, c } = await unsureStart(f);
  ch._save();
  const again = new Channels(ch.file, { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: c.cwd });
  assert.deepStrictEqual(again.get(c.sessionId).revertUnsure, c.revertUnsure);
});

test('編輯重送 on Codex left unsure, and Codex had not gone back: the log stays, and it says so plainly', async () => {
  const f = unsureServer(); const { ch, c } = await unsureStart(f);
  f.o.list = ['T2', 'T1'];
  ch.send(c.sessionId, '三'); await ticks(12);
  assert.deepStrictEqual(talk(c), ['一', '答1', '二', '答2', '三', '答3']);
  assert.ok(c.log.some((x) => x.role === 'notice' && /Codex 確認上次的編輯沒有退回[\s\S]*看板紀錄也維持原樣/.test(x.text)));
  assert.strictEqual(c.revertUnsure, undefined);
});

test('編輯重送 on Codex left unsure, and Codex cannot be asked (an error, or both turns missing): said as it is, the log whole, the turn goes on', async () => {
  for (const list of ['error', []]) {
    const f = unsureServer(); const { ch, c } = await unsureStart(f);
    f.o.list = list;
    ch.send(c.sessionId, '三'); await ticks(12);
    assert.strictEqual(f.calls[f.calls.length - 1].input, '三', 'the turn is not held up by it');
    assert.deepStrictEqual(talk(c), ['一', '答1', '二', '答2', '三', '答3'], 'never a guess that cuts the log');
    assert.ok(c.log.some((x) => x.role === 'notice' && /看板沒辦法向 Codex 確認上次的編輯有沒有退回[\s\S]*codex resume/.test(x.text)), JSON.stringify(list));
    assert.strictEqual(c.revertUnsure, undefined, 'not asked every turn');
  }
});

test('編輯重送 on Codex left unsure, gone back, while the next edit is of a message that went with it: that edit is not sent', async () => {
  const f = unsureServer(); const { ch, c } = await unsureStart(f);
  f.o.list = ['T1'];
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);   // 二 again: Codex dropped it with the earlier revert
  ch.send(c.sessionId, '二再改'); await ticks(12);
  const last = f.calls[f.calls.length - 1];
  assert.ok(!last.sent.some((m) => m.method === 'thread/revert' || m.method === 'turn/start'), 'nothing goes back to a turn that is gone');
  assert.deepStrictEqual(talk(c), ['一', '答1']);
  assert.ok(c.log.some((x) => x.role === 'error' && /你這次改的那一則已經不在對話裡[\s\S]*你改的字：二再改/.test(x.text)));
  assert.strictEqual(c._revertBusy, false);
});

test('編輯重送 on Codex: going back waits REVERT_WAIT_MS (60 s), not the handshake\'s 180 s, then remembers it as unsure', async (t) => {
  const { REVERT_WAIT_MS } = require('../lib/chat');
  assert.strictEqual(REVERT_WAIT_MS, 60000);
  const f = unsureServer(), d = tmp();
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.o.revert = 'hang'; ch.send(c.sessionId, '二改'); await ticks(12);
  assert.ok(f.calls[2].sent.some((m) => m.method === 'thread/revert'));
  t.mock.timers.tick(REVERT_WAIT_MS - 1); await ticks(5);
  assert.ok(!c.log.some((x) => x.role === 'error'), 'still waiting');
  t.mock.timers.tick(1); await ticks(10);
  assert.ok(c.log.some((x) => x.role === 'error' && /Codex 60 秒沒有回覆退回的要求/.test(x.text)), JSON.stringify(c.log.map((x) => x.role + ':' + x.text)));
  t.mock.timers.tick(5000); await ticks(10);
  assert.ok(c.log.some((x) => x.role === 'error' && /現在還不知道 Codex 那邊有沒有退回[\s\S]*你改的字：二改/.test(x.text)));
  assert.strictEqual(c.revertUnsure && c.revertUnsure.turnId, 'T2');
});

test('編輯重送 on Codex: an earlier edit turn whose stop lands late does not free the lock a later edit holds (review 2026-12-22)', async () => {
  const d = tmp(); let turns = 0, mode = '';
  const f = fakeCodexRpc((p, msg, call, n) => {
    if (mode === 'hangResume' && msg.method === 'thread/resume') return;
    if (msg.method === 'thread/revert') return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]);
    if (msg.method === 'turn/start') { turns++; lines(p, [{ id: msg.id, result: { turn: { id: 'T' + turns, status: 'inProgress', items: [] } } }]); if (mode !== 'hangTurn') { lines(p, [{ method: 'item/completed', params: { item: { id: 'a' + turns, type: 'agentMessage', text: '答' + turns } } }]); turnDone(p); } return; }
    codexHandshake(p, msg, call, n, { threadId: 'th-1' });
  });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: f.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d, killTree: () => {} });   // a kill that lands later
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  mode = 'hangTurn'; ch.send(c.sessionId, '二改'); await ticks(12);
  assert.strictEqual(c._revertBusy, false, 'went back: the first edit is done with the lock');
  const first = c.proc;
  ch.stop(c.sessionId); await ticks(3);
  rewind(c, c.log.filter((x) => x.role === 'user')[1]);
  mode = 'hangResume'; ch.send(c.sessionId, '再改'); await ticks(8);
  assert.ok(c._revertBusy, 'the second edit holds it');
  first.emit('exit', null); await ticks(3);
  assert.ok(c._revertBusy, 'the first turn ending late leaves it held');
});

// A fake CLI for /btw: records argv and stdin, prints what it is told to.
function oneShot(stdout) {
  const calls = [];
  const spawn = (file, args, opts) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    let input = ''; p.stdin = new EventEmitter(); p.stdin.write = (s) => { input += s; return true; }; p.stdin.end = () => { calls.push({ file, args, input, env: opts.env }); setImmediate(() => { p.stdout.emit('data', stdout); p.emit('close', 0); }); };
    return p;
  };
  return { spawn, calls };
}
const LOG = [{ role: 'user', text: '連接埠改成 5544' }, { role: 'tool', tool: 'edit', text: 'config/db.json' }, { role: 'assistant', text: '改好了' }, { role: 'notice', text: '不給模型看' }];

test('/btw in a Codex conversation: the same provider answers from the board log, read-only, nothing left behind', async () => {
  const f = oneShot(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '5544，在 config/db.json' } }) + '\n');
  const r = await Aside.askLog('codex', '.', LOG, '改成多少？', { spawn: f.spawn, bin: '/fake/codex' });
  assert.deepStrictEqual([r.ok, r.answer], [true, '5544，在 config/db.json']);
  assert.deepStrictEqual(f.calls[0].args, ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-']);
  assert.match(f.calls[0].input, /使用者："連接埠改成 5544"\n（你用過工具：edit config\/db.json）\n你："改好了"/);
  assert.doesNotMatch(f.calls[0].input, /不給模型看/, 'notices are not the conversation');
  assert.match(f.calls[0].input, /使用者順便問：改成多少？$/);
  assert.strictEqual(f.calls[0].env.SESSION_BOARD_HOOK_JUDGE, '1', 'converted hooks do not fire inside it');
  // printed something, but no reply in it (a login prompt, an error): not an answer
  const bad = await Aside.askLog('codex', '.', LOG, 'x', { spawn: oneShot('Please log in\n').spawn, bin: '/fake/codex' });
  assert.deepStrictEqual([bad.ok, bad.error], [false, 'Please log in']);
  // copilot / gemini: their own reply events
  const cp = await Aside.askLog('copilot', '.', LOG, 'x', { spawn: oneShot(JSON.stringify({ type: 'assistant.message', data: { content: 'C' } }) + '\n').spawn, bin: '/fake/copilot' });
  const gm = await Aside.askLog('gemini', '.', LOG, 'x', { spawn: oneShot(JSON.stringify({ type: 'message', role: 'assistant', content: 'G' }) + '\n').spawn, bin: '/fake/gemini' });
  assert.deepStrictEqual([cp.answer, gm.answer], ['C', 'G']);
  // a long log: the newest part
  const long = Array.from({ length: 400 }, (_, i) => ({ role: 'user', text: 'm' + i + ' ' + 'x'.repeat(1000) }));
  const p = Aside.logPrompt(long, 'q');
  assert.ok(p.includes('m399') && !p.includes('"m0 ') && p.includes('更早的內容太長，省略'));
});

test('a schedule on a folder opens its conversation on the relay queue\x27s current item; one it carries on keeps what it was', async () => {
  const d = tmp(); const S = new Schedules(path.join(d, 'b.db'));
  const made = [];
  const channels = { create(cwd, sid, o) { const c = { sessionId: sid || 'new-' + (made.length + 1), cwd, title: '', provider: o && o.provider }; made.push([c.sessionId, o || {}]); return c; }, get: () => null, send: () => ({ ok: true }), status: () => 'busy' };
  const R = new Runner(S, { sessions: () => [], channels, isDir: (p) => p === d, newId: () => 'copy-1', tell: () => {}, opened: () => {}, newProvider: () => 'codex' });
  const at = (h, n) => new Date(2026, 10, 14, h, n, 0, 0).getTime();
  S.save(clean({ kind: 'daily', at: '09:00', name: '晨報', target: 'folder', cwd: d, prompt: '整理' }, () => true).value, null, at(8, 0));
  await R.tick(at(9, 0) + 20000);
  assert.deepStrictEqual(made, [['new-1', { provider: 'codex' }]]);
  const SID = 'fcddb7be-012a-460b-bb6e-4ca9c9f93b75';
  S.save(clean({ kind: 'daily', at: '10:00', name: '接著做', target: 'session', sessionId: SID, sessionTitle: 't', cwd: d, prompt: '繼續' }, () => true).value, null, at(8, 0));
  await R.tick(at(10, 0) + 20000);
  assert.deepStrictEqual(made[1], [SID, {}], 'a session carried on is not handed to another provider');
});

test('the LINE secretary reads a reply as said by the one that runs the conversation', () => {
  assert.deepStrictEqual(['codex', 'copilot', 'gemini', undefined, 'claude'].map((p) => Secretary.who({ provider: p })), ['Codex', 'Copilot', 'Gemini', 'Claude', 'Claude']);
  const sec = Object.create(Secretary.prototype);
  const out = sec.describe({ now: Date.now(), list: [{ n: 1, title: 'a', cwd: 'C:/x', status: 'idle', provider: 'codex', lastAssistant: '好了', activeAt: Date.now() }], places: [], asks: [], found: [] });
  assert.match(out, /Codex 最後說：好了/);
  assert.doesNotMatch(out, /Claude 最後說/);
});

// ---- CLAUDE.local.md's part: once a session (2026-12-28) -----------------------------------------------------------
// Until then it was once a conversation (c.localInjected): a new session under the same conversation never got it.
const withLocal = async (run) => { const P = require('../lib/portability'), was = P.localInjection; P.localInjection = () => 'LOCAL-NOTE'; try { await run(); } finally { P.localInjection = was; } };
const LOCAL = /<claude-local>\nLOCAL-NOTE\n<\/claude-local>/;
test('CLAUDE.local.md\'s part on Codex: with the first prompt of the thread, and again when 編輯重送 takes the turn that carried it', () => withLocal(async () => {
  const d = tmp(), o = {}, fake = codexServer(o);
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const users = () => c.log.filter((x) => x.role === 'user');
  ch.send(c.sessionId, '一'); await ticks(8); ch.send(c.sessionId, '二'); await ticks(8);
  assert.match(fake.calls[0].input, LOCAL);
  assert.doesNotMatch(fake.calls[1].input, /claude-local/, 'once a thread');
  assert.deepStrictEqual([c.localFor, c.localAt, c.localInjected], ['th-1', users()[0].id, undefined]);
  rewind(c, users()[1]); ch.send(c.sessionId, '二改'); await ticks(10);
  assert.doesNotMatch(fake.calls[2].input, /claude-local/, 'the first turn is still in the thread: not again');
  rewind(c, users()[0]); ch.send(c.sessionId, '一改'); await ticks(10);
  assert.match(fake.calls[3].input, LOCAL, 'the turn that carried it is gone back from: again, with the edited words');
  assert.match(fake.calls[3].input, /一改$/);
  assert.deepStrictEqual([c.localFor, c.localAt], ['th-1', users()[0].id]);
  ch.send(c.sessionId, '下一則'); await ticks(8);
  assert.doesNotMatch(fake.calls[4].input, /claude-local/);
  // a conversation from before: only that it was given - to the thread it has; an edit then gives it again (where it rode is not known)
  c.localFor = undefined; c.localAt = undefined; c.localInjected = true;
  ch.send(c.sessionId, '再一則'); await ticks(8);
  assert.doesNotMatch(fake.calls[5].input, /claude-local/);
  assert.deepStrictEqual([c.localFor, c.localInjected], ['th-1', undefined]);
  rewind(c, users().slice(-1)[0]); ch.send(c.sessionId, '再改'); await ticks(10);
  assert.match(fake.calls[6].input, LOCAL, 'twice rather than not at all');
  // the edited message fell out of the board's log while the thread went back: what rode in that part is not known - again
  assert.ok(c.localAt);
  ch.send(c.sessionId, '又一則'); await ticks(8);
  const gone = users().slice(-1)[0];
  o.onRevert = () => { c.log.splice(c.log.findIndex((x) => x.id === gone.id), 1); };
  rewind(c, gone); ch.send(c.sessionId, '改又一則'); await ticks(10);
  assert.doesNotMatch(fake.calls[7].input, /claude-local/);
  assert.match(fake.calls[8].input, LOCAL);
  assert.ok(c.log.some((x) => /舊的那幾則已經不在看板紀錄裡/.test(x.text || '')));
  ch.shutdown();
}));

test('CLAUDE.local.md\'s part on a conversation from before whose first turn failed before there was a session: the first message of the new one carries it', () => withLocal(async () => {
  for (const [provider, mk, idF, bin] of [['codex', codexServer, 'threadId', 'codexBin'], ['copilot', () => fakeCopilotRpc((p) => { lines(p, [{ type: 'assistant.message', content: '答' }, { type: 'result', exitCode: 0 }]); p.emit('exit', 0); }), 'copilotSessionId', 'copilotBin']]) {
    const d = tmp(), fake = mk();
    const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, [bin]: () => '/fake/' + provider, [provider + 'Sync']: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider });
    c.localInjected = true;   // as the board before 2026-12-28 left it: taken as given when it was sent
    assert.ok(!c[idF], provider);
    ch.send(c.sessionId, '一'); await ticks(12);
    assert.match(fake.calls[0].input, LOCAL, provider);
    assert.strictEqual(c.localFor, c[idF], provider);
    ch.shutdown();
  }
}));

test('CLAUDE.local.md\'s part on Copilot and Gemini: again when the stored session is gone and the message starts a new one', () => withLocal(async () => {
  for (const [provider, mk, idF, opts, events] of [
    ['copilot', fakeCopilotRpc, 'copilotSessionId', { copilotBin: () => '/fake/copilot', copilotSync: noSync }, [{ type: 'assistant.message', content: '答' }, { type: 'result', exitCode: 0 }]],
    ['gemini', fakeGeminiRpc, 'geminiSessionId', { geminiBin: () => '/fake/gemini', geminiSync: noSync }, [{ type: 'message', role: 'assistant', content: '答' }, { type: 'result', status: 'success' }]]]) {
    const d = tmp();
    const script = (p) => { lines(p, events); p.emit('exit', 0); };
    const fake = mk(script);
    const ch = new Channels(path.join(d, 'channels.json'), Object.assign({ spawn: fake.spawn, homeDir: d }, opts));
    const c = ch.create(d, undefined, { provider });
    const idle = async () => { for (let i = 0; i < 200 && ch.status(c) !== 'idle'; i++) await ticks(1); await ticks(2); };
    ch.send(c.sessionId, '一'); await idle(); ch.send(c.sessionId, '二'); await idle();
    const S1 = c[idF];
    assert.ok(S1, provider + ': a session');
    assert.match(fake.calls[0].input, LOCAL, provider);
    assert.doesNotMatch(fake.calls[1].input, /claude-local/, provider + ': once a session');
    assert.strictEqual(c.localFor, S1, provider);
    script.sessionError = 'session not found';   // the provider no longer has it
    ch.send(c.sessionId, '三'); await idle();
    assert.ok(c.log.some((x) => /接不回來了/.test(x.text || '')), provider + ': said');
    assert.ok(c[idF] && c[idF] !== S1, provider + ': a new session');
    assert.match(fake.calls[2].input, LOCAL, provider + ': the new session has nothing in it - given again');
    assert.strictEqual(c.localFor, c[idF], provider);
    script.sessionError = '';
    ch.send(c.sessionId, '四'); await idle();
    assert.doesNotMatch(fake.calls[3].input, /claude-local/, provider + ': once there');
    ch.shutdown();
  }
}));
