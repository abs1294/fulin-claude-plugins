'use strict';
// The whole relay through the real board (2026-12-22): a Claude member and a
// Codex member join a collaboration, each is handed the board's messaging
// tool, and messages cross between them through POST /api/collab/relay -
// delivered at once, queued while the recipient works, and still delivered
// after a board restart. Fake Claude stream + fake Codex app-server; no
// real CLI, nothing outside this computer.
const { tmpDir, freePort } = require('./_tmp');
const fs = require('fs');
const path = require('path');
const HOME = tmpDir('sb-relay-server-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const A = '11111111-1111-4111-8111-111111111111';   // Claude member
const B = '22222222-2222-4222-8222-222222222222';   // Codex member
const DATA = path.join(CLAUDE, 'session-board');
fs.writeFileSync(path.join(DATA, 'channels.json'), JSON.stringify([
  { sessionId: A, cwd: WORK, title: 'claude member', createdAt: Date.now() - 60000 },
  { sessionId: B, cwd: WORK, title: 'codex member', createdAt: Date.now() - 50000, provider: 'codex', log: [] },
]));

const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { fakeProviders, noSync } = require('./_fake');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no real process in this test'); },
  focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME,
  openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const wait = async (fn, what) => {
  for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail('timed out: ' + what);
};

test('claude <-> codex through the board tool: briefs, delivery, queue, restart', async () => {
  const fake = fakeProviders();
  const channels = new Channels(path.join(DATA, 'channels.json'), {
    spawn: fake.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir),
    codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync,
  });
  const port = await freePort();
  const server = createServer(TOKEN, port, {
    channels, noTimers: true, noSchedules: true, out,
    remoteInfo: async () => ({ ok: false, why: 'test' }),
    goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}),
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + port;
  const post = async (p, body, headers = {}) => {
    const res = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  try {
    const created = await post('/api/collab/create', { goal: '對齊介面', bypass: false, members: [{ sessionId: A, role: 'ALPHA' }, { sessionId: B, role: 'BETA' }] }, { 'x-board-token': TOKEN });
    assert.strictEqual(created.status, 200, JSON.stringify(created.json));
    const nameA = created.json.results.find((x) => x.role === 'ALPHA').name;
    const nameB = created.json.results.find((x) => x.role === 'BETA').name;
    // both briefs name the board tool; the Codex turn carries the overrides
    await wait(() => fake.calls.codex.length >= 1 && fake.calls.codex[0].input, 'codex brief turn');
    const claudeBrief = JSON.stringify(fake.calls.claude.map((c) => c.input || c.sent || ''));
    assert.ok(JSON.stringify(fake.calls.claude).includes('board_send_message'), 'claude brief: ' + JSON.stringify(fake.calls.claude).slice(0, 400));
    assert.ok(fake.calls.codex[0].input.includes('board_send_message'), 'codex brief: ' + fake.calls.codex[0].input.slice(0, 300));
    assert.ok(fake.calls.codex[0].args.join(' ').includes('default_tools_approval_mode="approve"'), 'codex argv: ' + fake.calls.codex[0].args.join(' '));
    assert.ok(!fake.calls.codex[0].input.includes('用 SendMessage，'), 'codex is not told to use a tool it does not have');
    void claudeBrief;
    // tokens from the spec files the member processes were handed
    const specOf = (sid) => JSON.parse(fs.readFileSync(path.join(DATA, fs.readdirSync(DATA).filter((f) => f.startsWith('collab-mcp-' + sid + '-')).sort().pop()), 'utf8'));
    const specA = specOf(A);
    const specB = specOf(B);
    assert.ok(specA.token && specB.token && specA.token !== specB.token);
    const relay = (token, method, params) => post('/api/collab/relay', { method, params }, { 'x-collab-token': token });
    // a bad token, and the board's own token, are not member tokens
    assert.strictEqual((await relay('f'.repeat(64), 'board_list_members', {})).status, 401);
    assert.strictEqual((await relay(TOKEN, 'board_list_members', {})).status, 401);
    const list = await relay(specA.token, 'board_list_members', {});
    assert.ok(list.json.ok && list.json.text.includes(nameB) && list.json.text.includes('Codex'), JSON.stringify(list.json));
    // unknown recipient: said plainly, with the real names
    const unknown = await relay(specA.token, 'board_send_message', { to: '沒這個人', message: 'hi' });
    assert.strictEqual(unknown.json.ok, false);
    assert.ok(unknown.json.error.includes(nameB), unknown.json.error);
    // Claude -> Codex, idle: delivered into a Codex turn, wrapped as Claude's own
    await wait(() => channels.status(channels.get(B)) === 'idle', 'codex idle after brief');
    const codexTurns = fake.calls.codex.length;
    const sent = await relay(specA.token, 'board_send_message', { to: nameB, message: '介面好了，POST /sync v2' });
    assert.ok(sent.json.ok && /已送達/.test(sent.json.text), JSON.stringify(sent.json));
    await wait(() => fake.calls.codex.length > codexTurns && fake.calls.codex[fake.calls.codex.length - 1].input.includes('介面好了'), 'codex turn with the message');
    const got = fake.calls.codex[fake.calls.codex.length - 1].input;
    assert.ok(/<cross-session-message from-name="[^"]*" relay-id="[0-9a-f-]{36}">/.test(got) && got.includes('<cross-session-message from-name="' + nameA + '" ') && got.includes('介面好了'), got);
    // Codex -> Claude (its token is re-issued each turn; read the current spec)
    await wait(() => channels.status(channels.get(A)) === 'idle', 'claude idle');
    const specB2 = specOf(B);
    const back = await relay(specB2.token, 'board_send_message', { to: nameA, message: '收到，已跟上' });
    assert.ok(back.json.ok && /已送達/.test(back.json.text), JSON.stringify(back.json));
    await wait(() => JSON.stringify(fake.calls.claude).includes('收到，已跟上'), 'claude got the reply');
    assert.ok(JSON.stringify(fake.calls.claude).includes('cross-session-message'), 'wrapped for claude too');
    // busy recipient: queued, said so, delivered by the drain once idle
    await wait(() => channels.status(channels.get(B)) === 'idle', 'codex idle again');
    const chB = channels.get(B);
    chB.state = 'busy'; chB.proc = chB.proc || { pid: 1 };
    const queued = await relay(specA.token, 'board_send_message', { to: nameB, message: '忙完看這個' });
    assert.ok(queued.json.ok && /排隊/.test(queued.json.text), JSON.stringify(queued.json));
    const detail = await (await fetch(base + '/api/collab?id=' + created.json.id, { headers: { 'x-board-token': TOKEN } })).json();
    const tl = detail.timeline.filter((x) => x.text === '忙完看這個');
    assert.strictEqual(tl.length, 1, JSON.stringify(detail.timeline));
    assert.strictEqual(tl[0].queued, true);
    chB.state = 'idle'; chB.proc = null;
    await server.collabRelay.drain();
    await wait(() => fake.calls.codex.some((c) => c.input.includes('忙完看這個')), 'queued message delivered after the turn');
    // queued across a board restart: the record is on disk, the token is not
    await wait(() => channels.status(channels.get(B)) === 'idle', 'codex idle before restart');
    chB.state = 'busy'; chB.proc = { pid: 1 };
    const held = await relay(specA.token, 'board_send_message', { to: nameB, message: '重啟後也要到' });
    assert.ok(/排隊/.test(held.json.text), JSON.stringify(held.json));
    server.close(); if (server.closeAllConnections) server.closeAllConnections();
    const fake2 = fakeProviders();
    const channels2 = new Channels(path.join(DATA, 'channels.json'), {
      spawn: fake2.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir),
      codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync,
    });
    const port2 = await freePort();
    const server2 = createServer(TOKEN, port2, {
      channels: channels2, noTimers: true, noSchedules: true, out,
      remoteInfo: async () => ({ ok: false, why: 'test' }),
      goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}),
    });
    await new Promise((r) => server2.listen(port2, '127.0.0.1', r));
    try {
      const stale = await fetch('http://127.0.0.1:' + port2 + '/api/collab/relay', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-collab-token': specA.token },
        body: JSON.stringify({ method: 'board_list_members', params: {} }),
      });
      assert.strictEqual(stale.status, 401, 'a token from before the restart is refused');
      await server2.collabRelay.drain();
      await wait(() => fake2.calls.codex.some((c) => c.input.includes('重啟後也要到')), 'queued message delivered after restart, member woken');
    } finally {
      server2.close(); if (server2.closeAllConnections) server2.closeAllConnections();
    }
  } finally {
    try { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } catch (e) {}
  }
});
