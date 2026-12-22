'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/codex-rewind-collab.test.js
// 編輯重送 on a Codex member of a collaboration (2026-12-22): going back past the collaboration's notice cuts it from
// Codex's memory (thread/revert) and from the board's log, so the notice is sent again after the edited words - as a
// Claude conversation's edit does (Rewind.told). One edited after the notice keeps it: not sent again.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-cxcollab-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(path.join(WORK, '.claude', 'collab'), { recursive: true });
const CX = '66666666-7777-8888-9999-0000000000c1', PEER = '66666666-7777-8888-9999-0000000000c2';
const U1 = 'bbbbbbbb-0000-0000-0000-000000000001', UB = 'bbbbbbbb-0000-0000-0000-00000000000b', U2 = 'bbbbbbbb-0000-0000-0000-000000000002';
const now = Date.now();
const NOTICE = '（看板自動送出）【合作 #1】你加入了一個合作，跟其他 session 一起完成同一個目標。';
const codexLog = () => [{ id: U1, role: 'user', text: '一', ts: now - 50000, turnId: 'T1' }, { id: 'a1', role: 'assistant', text: '答一', ts: now - 49000 },
  { id: UB, role: 'user', text: NOTICE, ts: now - 40000, turnId: 'TB' }, { id: 'ab', role: 'assistant', text: '收到', ts: now - 39000 },
  { id: U2, role: 'user', text: '二：照【合作 #1】的分工做', ts: now - 30000, turnId: 'T2' }, { id: 'a2', role: 'assistant', text: '答二', ts: now - 29000 }];
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: CX, cwd: WORK, title: 'codex member', provider: 'codex', threadId: 'th-1', compactCount: 0, msgCount: 6, createdAt: now - 60000, log: codexLog() }]));
const LEDGER = path.join(WORK, '.claude', 'collab', '1.md');
fs.writeFileSync(LEDGER, '# 合作 #1\n\n## 目標\n一起做完\n');
const config = require(SB + '/lib/config');
config.setValue('collabs', [{ id: 1, goal: '一起做完', createdAt: now - 60000, folder: WORK, ledger: LEDGER, state: 'active', bypass: false, relayBriefV: 2,
  members: [
    { sessionId: CX, cwd: WORK, owner: 'board', provider: 'codex', role: 'ALPHA', short: 'ALPHA', does: '一半', name: '合作1-ALPHA' },
    { sessionId: PEER, cwd: WORK, owner: 'terminal', role: 'BETA', short: 'BETA', does: '另一半', name: '合作1-BETA' },
  ] }]);
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');
const TOKEN = 'ce'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const fake = fakeCodexRpc((p, msg, call, n) => {
  if (msg.method === 'thread/revert') return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]);
  if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') lines(p, [{ method: 'item/completed', params: { item: { id: 'z' + n, type: 'agentMessage', text: '新答' + n } } }, { method: 'turn/completed', params: { turn: { id: 'x' + n, status: 'completed', error: null } } }]);
});
const said = (channels) => channels.get(CX).log.filter((x) => x.role === 'user').map((x) => x.text.slice(0, 20));
const turnTexts = () => fake.calls.map((c) => (c.sent || []).filter((m) => m.method === 'turn/start').map((m) => JSON.stringify(m.params.input || m.params))).flat();

test('a Codex member edited back past the collaboration notice is told of it again; edited after it, not', async () => {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p + '?t=' + TOKEN, { method: 'POST', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; };
  const idle = async () => { for (let i = 0; i < 200; i++) { const c = channels.get(CX); if (!c.proc && !(c.turnQueue || []).length) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error('never idle'); };
  try {
    // edited after the notice (a message of yours that quotes its tag - not the notice itself): it stays in Codex's memory and the log - not sent again
    const before = fake.calls.length;
    const [s1, j1] = await call('/api/rewind', { sessionId: CX, at: U2, text: '二改' });
    assert.deepStrictEqual([s1, j1.ok], [200, true]);
    await idle();
    assert.deepStrictEqual(said(channels), ['一', NOTICE.slice(0, 20), '二改']);
    assert.strictEqual(fake.calls.length - before, 1, 'one turn: the edit only');

    // edited back past the notice: gone from the log after the revert, then sent again after the edited words
    const lastTurn = channels.get(CX).log.find((x) => x.role === 'user' && x.text === '一');
    const before2 = fake.calls.length;
    const [s2, j2] = await call('/api/rewind', { sessionId: CX, at: lastTurn.id, text: '一改' });
    assert.deepStrictEqual([s2, j2.ok], [200, true]);
    await idle();
    const users = said(channels);
    assert.strictEqual(users[0], '一改');
    assert.strictEqual(users.length, 2, 'the edit, then the notice again: ' + JSON.stringify(users));
    assert.match(channels.get(CX).log.filter((x) => x.role === 'user')[1].text, /【合作 #1】/);
    assert.strictEqual(fake.calls.length - before2, 2, 'two turns: the edit, then the notice');
  } finally { await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
