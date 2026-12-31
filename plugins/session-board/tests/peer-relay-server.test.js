'use strict';
// One conversation writing to another through the real board (2026-12-22; for every conversation since 2026-12-31): a
// Claude and a Codex conversation, no collaboration made first, each handed the board's tool, POST /api/collab/relay -
// delivered at once, queued while the other works, still delivered after a board restart, handed to a terminal session
// once; whom a name means; the whole of what two said (/api/peer-thread). Fake Claude stream + fake Codex app-server; no
// real CLI, nothing outside this computer.
const { tmpDir, freePort } = require('./_tmp');
const fs = require('fs');
const path = require('path');
const HOME = tmpDir('sb-relay-server-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const A = '11111111-1111-4111-8111-111111111111';   // Claude
const B = '22222222-2222-4222-8222-222222222222';   // Codex
const T = '33333333-3333-4333-8333-333333333333';   // open in a terminal (Windows only: faked with a sessions file)
const DATA = path.join(CLAUDE, 'session-board');
fs.writeFileSync(path.join(DATA, 'channels.json'), JSON.stringify([
  { sessionId: A, cwd: WORK, title: '對齊規格', createdAt: Date.now() - 60000 },
  { sessionId: B, cwd: WORK, title: '寫測試', createdAt: Date.now() - 50000, provider: 'codex', log: [] },
]));

const pid = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync(path.join(CLAUDE, 'sessions', pid.pid + '.json'), JSON.stringify({ pid: pid.pid, sessionId: T, cwd: WORK, startedAt: Date.now(), version: '2.1.325', kind: 'interactive', entrypoint: 'cli', name: 'term-t', status: 'idle', updatedAt: Date.now(), statusUpdatedAt: Date.now() }));
const PROJ = path.join(CLAUDE, 'projects', WORK.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(PROJ, T + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', sessionId: T, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } }) + '\n');

const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { fakeProviders, noSync } = require('./_fake');
const PeerTo = [];   // what was handed to a terminal session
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

test.after(() => { try { pid.kill(); } catch (e) {} });
const idle = (ch, sid) => wait(() => ch.status(ch.get(sid)) === 'idle', 'idle: ' + sid.slice(0, 4));
async function board(fn) {
  const fake = fakeProviders(), args = [];
  const channels = new Channels(path.join(DATA, 'channels.json'), {
    spawn: (bin, a, o) => { args.push(a); return fake.spawn(bin, a, o); }, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir),
    codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync,
  });
  const port = await freePort();
  const server = createServer(TOKEN, port, {
    channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }),
    goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}),
    peer: async (s, text) => { PeerTo.push([s.sessionId, text, s.name]); await new Promise((r) => setTimeout(r, 400)); return { state: 'sent' }; }, peerCheck: async () => true,
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + port;
  const post = async (p, body, headers = { 'x-board-token': TOKEN }) => {
    const res = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const get = async (p) => { const res = await fetch(base + p, { headers: { 'x-board-token': TOKEN } }); return { status: res.status, json: await res.json().catch(() => ({})) }; };
  const specOf = (sid) => JSON.parse(fs.readFileSync(path.join(DATA, fs.readdirSync(DATA).filter((f) => f.startsWith('collab-mcp-' + sid + '-')).sort().pop()), 'utf8'));
  const relay = (token, method, params) => post('/api/collab/relay', { method, params }, { 'x-collab-token': token });
  const as = (sid, to, message) => relay(specOf(sid).token, 'board_send_message', { to, message }).then((r) => r.json);
  // each has had a turn of its own, so each has the tool
  const start = async () => { for (const sid of [A, B]) { channels.send(sid, '開工'); await idle(channels, sid); } };
  try { return await fn({ args, fake, channels, server, post, get, relay, as, specOf, start }); } finally { server.close(); if (server.closeAllConnections) server.closeAllConnections(); channels.shutdown(); }
}
const NA = 'work-11111111', NB = 'work-22222222';

test('Claude and Codex write to each other with no collaboration made: handed the tool, delivered, wrapped, the reply back', () => board(async ({ args, fake, channels, relay, as, specOf, start }) => {
  await start();
  const claudeArgs = args[0].join(' ');
  assert.ok(claudeArgs.includes('--mcp-config') && claudeArgs.includes('mcp__session_board_collab__board_send_message'), claudeArgs);
  assert.ok(fake.calls.codex[0].args.join(' ').includes('default_tools_approval_mode="approve"'));
  assert.notStrictEqual(specOf(A).token, specOf(B).token);
  // a bad token, and the board's own, are nobody's
  for (const t of ['f'.repeat(64), TOKEN]) assert.strictEqual((await relay(t, 'board_list_conversations', {})).status, 401);
  const list = (await relay(specOf(A).token, 'board_list_conversations', {})).json;
  assert.ok(list.ok && list.text.includes(NB + '「寫測試」，Codex') && !list.text.includes(NA), JSON.stringify(list));
  assert.match((await relay(specOf(A).token, 'board_list_conversations', { query: '沒這種' })).json.text, /沒有標題/);
  const sent = await as(A, NB, '介面好了，POST /sync v2');
  assert.ok(sent.ok && /^已送達 work-22222222「寫測試」/.test(sent.text), JSON.stringify(sent));
  await wait(() => fake.calls.codex.some((c) => c.input.includes('介面好了')), 'codex turn with the message');
  const got = fake.calls.codex.find((c) => c.input.includes('介面好了')).input;
  assert.ok(got.includes('<cross-session-message from-name="' + NA + '" relay-id="') && got.includes('不算使用者的授權'), got);
  await idle(channels, B); await idle(channels, A);
  const back = await as(B, NA, '收到，已跟上');
  assert.ok(back.ok && /已送達/.test(back.text), JSON.stringify(back));
  await wait(() => JSON.stringify(fake.calls.claude).includes('收到，已跟上'), 'claude got the reply');
}));

test('whom a name means: the code, what @ puts in, "Session：code", the id, its first 8; nobody, itself, and one not on the board said plainly', () => board(async ({ channels, as, start }) => {
  await start();
  for (const [i, to] of [NB, '@寫測試（' + NB + '）', '寫測試（' + NB + '）', 'Session：' + NB, B, B.slice(0, 8)].entries()) {
    await idle(channels, B); const r = await as(A, to, '第 ' + i + ' 種寫法'); assert.ok(r.ok && r.text.includes(NB), to + ' ' + JSON.stringify(r));
  }
  assert.match((await as(A, '沒這個人', 'x')).error, /沒有代號「沒這個人」/);
  assert.match((await as(A, NA, 'x')).error, /不能傳給自己/);
  assert.match((await as(A, NB, 'L'.repeat(8001))).error, /太長/);
}));

test('one at work: queued and said so, delivered after its turn; and across a board restart, waking it', async () => {
  const token = await board(async ({ fake, channels, server, as, start, specOf }) => {
    await start();
    const b = channels.get(B); b.state = 'busy'; b.proc = { pid: 1 };
    const q = await as(A, NB, '忙完看這個'); assert.ok(q.ok && /排隊/.test(q.text), JSON.stringify(q));
    b.state = 'idle'; b.proc = null; await server.collabRelay.drain();
    await wait(() => fake.calls.codex.some((c) => c.input.includes('忙完看這個')), 'delivered after the turn');
    await idle(channels, B); b.state = 'busy'; b.proc = { pid: 1, kill() {} };
    assert.match((await as(A, NB, '重啟後也要到')).text, /排隊/);
    const t = specOf(A).token; b.state = 'idle'; b.proc = null; return t;
  });
  await board(async ({ fake, server, relay }) => {
    assert.strictEqual((await relay(token, 'board_list_conversations', {})).status, 401, 'a token from before the restart');
    await server.collabRelay.drain();
    await wait(() => fake.calls.codex.some((c) => c.input.includes('重啟後也要到')), 'delivered after the restart, it woken');
  });
});

test('one open in a terminal: handed over once, however often the queue is looked at meanwhile', { skip: process.platform !== 'win32' && 'the terminal session is faked with a Windows sessions file' }, () => board(async ({ server, as, start }) => {
  await start(); await new Promise((r) => setTimeout(r, 1200));
  const r = await as(A, 'term-t', 'DUPCHECK'); assert.ok(r.ok && /開在終端機/.test(r.text), JSON.stringify(r));
  for (let i = 0; i < 4; i++) { await server.collabRelay.drain(); await new Promise((x) => setTimeout(x, 150)); }
  assert.strictEqual(PeerTo.filter((x) => x[0] === T && x[1].includes('DUPCHECK')).length, 1);
  assert.deepStrictEqual(server.collabRelay.relay.state.records.filter((x) => x.text === 'DUPCHECK').map((x) => x.state), ['delivered']);
}));

test('the LINE secretary and the board\'s own conversations are not handed the tool, and cannot be written to', () => board(async ({ channels, server, as, start }) => {
  await start();
  const c = channels.create(WORK, undefined, {}); assert.ok(server.collabRelay.mcpFor(c.sessionId));
  c.boardInternal = true; assert.strictEqual(server.collabRelay.mcpFor(c.sessionId), null);
  assert.match((await as(A, c.sessionId, 'x')).error, /沒有代號/);
  const l = channels.create(WORK, undefined, {}), Config = require('../lib/config'), was = Config.value('lineSessions', []);
  assert.ok(server.collabRelay.mcpFor(l.sessionId), 'one of yours has it');
  Config.setValue('lineSessions', [l.sessionId]);
  try {
    assert.strictEqual(server.collabRelay.mcpFor(l.sessionId), null, 'opened by the secretary: no tool');
    assert.match((await as(A, l.sessionId, 'x')).error, /沒有代號/);
    assert.ok(!(await server.collabRelay.list({ sessionId: A }, {})).text.includes(l.sessionId.slice(0, 8)), 'not listed');
    const no = await server.collabRelay.list({ sessionId: l.sessionId }, {}); assert.ok(!no.ok && !no.text, 'a token it still has from before tells it nothing: ' + JSON.stringify(no));
    // moved to a terminal, it is still the secretary's
    if (process.platform === 'win32') {
      assert.ok((await server.collabRelay.list({ sessionId: A }, {})).text.includes('term-t'));
      Config.setValue('lineSessions', [T]); assert.ok(!(await server.collabRelay.list({ sessionId: A }, {})).text.includes('term-t'));
      assert.match((await as(A, T, 'x')).error, /沒有代號/);
    }
  } finally { Config.setValue('lineSessions', was); }
}));

test('one no longer on the board: the whole of it is still there, with what did not arrive; one that failed later is told in the notification centre', () => board(async ({ server, get, start }) => {
  await start(); const { relay } = server.collabRelay, GONE = '5b5b5b5b-1111-4222-8333-444444444444';
  relay.state.records = []; relay.state.queue = [];
  const r = relay.record({ fromName: NA, fromSessionId: A, toName: 'gone-5b5b5b5b', toSessionId: GONE, text: '還在嗎', state: 'queued' });
  await server.collabRelay.drain();
  assert.strictEqual(relay.state.records.find((x) => x.id === r.id).state, 'failed');
  for (const w of ['gone-5b5b5b5b', '@某某（gone-5b5b5b5b）', GONE]) {
    const t = await get('/api/peer-thread?sid=' + A + '&with=' + encodeURIComponent(w));
    assert.deepStrictEqual(t.json.items.filter((x) => x.text === '還在嗎').map((x) => x.state), ['failed'], w + ' ' + JSON.stringify(t.json));
  }
  const n = JSON.stringify((await get('/api/notices')).json); assert.ok(n.includes('relay-failed:' + r.id) || /沒送到/.test(n), n.slice(0, 600));
}));

test('the whole of what two said: both ways, in order, with what became of each; asked from either side; Claude Code\'s own messages from the transcript too', () => board(async ({ channels, server, get, as, start }) => {
  await start(); server.collabRelay.relay.state.records = []; server.collabRelay.relay.state.queue = []; channels.get(B).log = [];
  const line = (o) => JSON.stringify(Object.assign({ sessionId: A, cwd: WORK }, o)) + '\n', at = (m) => new Date(Date.now() - m * 60000).toISOString();
  fs.writeFileSync(path.join(PROJ, A + '.jsonl'), line({ type: 'user', uuid: 'a0', timestamp: at(30), message: { role: 'user', content: 'hi' } })
    + line({ type: 'assistant', uuid: 'a1', timestamp: at(20), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'SendMessage', input: { to: NB, message: '更早用內建工具傳的' } }] } })
    + line({ type: 'user', uuid: 'a2', timestamp: at(19.9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '{"success":true}' }] } }));
  assert.ok((await as(A, NB, '一')).ok); await idle(channels, B);
  assert.ok((await as(B, NA, '二')).ok); await idle(channels, A);
  const t = await get('/api/peer-thread?sid=' + A + '&with=' + encodeURIComponent(NB)); assert.strictEqual(t.status, 200, JSON.stringify(t));
  assert.deepStrictEqual(t.json.items.map((x) => [x.dir, x.text, x.state]), [['out', '更早用內建工具傳的', 'sent'], ['out', '一', 'sent'], ['in', '二', 'sent']]);
  assert.deepStrictEqual([t.json.other.sessionId, t.json.other.title, t.json.other.provider, t.json.cut], [B, '寫測試', 'codex', false]);
  const o = await get('/api/peer-thread?sid=' + B + '&with=' + encodeURIComponent(NA));
  assert.deepStrictEqual(o.json.items.map((x) => [x.dir, x.text]), [['in', '一'], ['out', '二']]);
  assert.strictEqual((await get('/api/peer-thread?sid=99999999-0000-4000-8000-000000000000&with=x')).status, 404);
}));

test('refused by a hook of yours that looks at it first: not said delivered; refused late: told in the notification centre, once', () => board(async ({ channels, server, get, as, start }) => {
  await start(); const { relay } = server.collabRelay, real = channels.send.bind(channels), told = async () => JSON.stringify((await get('/api/notices')).json.open);
  const verdict = (ms) => { channels.send = (sid, ...x) => { if (sid !== B) return real(sid, ...x); channels.get(B)._landed = new Promise((ok) => setTimeout(() => ok({ blocked: true, error: '被 hook 擋下，沒有送出' }), ms)); return { ok: true }; }; };
  try {
    verdict(20); const r = await as(A, NB, '先被看一眼');
    assert.ok(!r.ok && /hook 擋下/.test(r.error), JSON.stringify(r)); assert.ok(!(await told()).includes('先被看一眼'), 'said to the sender: not a notice too');
    verdict(5600); const l = await as(A, NB, '看很久'); assert.ok(l.ok, JSON.stringify(l));
    await server.collabRelay.drain();   // (looked at again meanwhile: not sent twice)
    await wait(() => relay.state.records.find((x) => x.text === '看很久').state === 'failed', 'settled');
    assert.ok((await told()).includes('看很久'));
  } finally { channels.send = real; }
}));

test('a name of the collaborations there were still finds it; a terminal name another has by now: whom it wrote with', () => board(async ({ server, get, as, start }) => {
  await start(); const Config = require('../lib/config'), { relay } = server.collabRelay, GONE = '6c6c6c6c-1111-4222-8333-444444444444';
  Config.setValue('collabs', [{ id: 1, state: 'ended', members: [{ sessionId: B, name: 'S1-BETA' }] }]);
  try { const r = await as(A, 'S1-BETA', '舊代號'); assert.ok(r.ok, JSON.stringify(r)); } finally { Config.setValue('collabs', []); }
  if (process.platform !== 'win32') return;
  relay.record({ fromName: 'term-t', fromSessionId: GONE, toName: NA, toSessionId: A, text: '我是舊的那個', state: 'delivered' });
  relay.state.records = relay.state.records.filter((x) => x.toSessionId !== T && x.fromSessionId !== T);
  const t = (await get('/api/peer-thread?sid=' + A + '&with=term-t')).json;
  assert.deepStrictEqual([t.items.map((x) => x.text), t.other.sessionId, t.other.here], [['我是舊的那個'], GONE, false]);
}));

test('another provider that could not start, or ended before taking it in: not said delivered', () => board(async ({ channels, server, get, as, start }) => {
  await start(); const real = channels.spawn, { fakeProcess } = require('./_fake'), { relay } = server.collabRelay;
  try {
    channels.spawn = () => { throw new Error('no such program'); };
    const r = await as(A, NB, '啟動不了的時候'); assert.ok(!r.ok && /送不到/.test(r.error), JSON.stringify(r));
    channels.spawn = () => { const p = fakeProcess(7777); p.stdin = new (require('events'))(); p.stdin.write = () => true; p.stdin.end = () => {}; setTimeout(() => { p.stderr.emit('data', 'not signed in\n'); p.emit('exit', 1); }, 30); return p; };
    const l = await as(A, NB, '還沒登入的時候'); assert.ok(!l.ok && /送不到/.test(l.error), JSON.stringify(l));
    assert.ok(!l.error.includes('not signed in') && /原因寫在它的對話裡/.test(l.error), 'what its CLI printed is not told to the other: ' + l.error);
    await idle(channels, B);
    // stopped by you before it took it in; and one that takes long to fail: said so to the sender, then told in the notification centre
    channels.spawn = () => { const p = fakeProcess(7778); p.stdin = new (require('events'))(); p.stdin.write = () => true; p.stdin.end = () => {}; p.kill = () => { setImmediate(() => p.emit('exit', 1)); }; return p; }; const kill = channels.killTree; channels.killTree = (p) => p.kill();
    const s = as(A, NB, '停掉的時候'); await wait(() => channels.get(B).proc, 'started'); channels.stop(B); const sr = await s; assert.ok(!sr.ok && /被使用者停下來了/.test(sr.error), JSON.stringify(sr));
    await idle(channels, B); const slow = await as(A, NB, '很慢的時候'); assert.ok(slow.ok && /正在啟動/.test(slow.text), JSON.stringify(slow));
    channels.get(B).proc.emit('exit', 1); await wait(() => relay.state.records.find((x) => x.text === '很慢的時候').state === 'failed', 'found out later'); channels.killTree = kill;
    assert.ok(JSON.stringify((await get('/api/notices')).json).includes('很慢的時候'));
    await idle(channels, B);
  } finally { channels.spawn = real; }
  assert.deepStrictEqual(relay.state.records.filter((x) => /的時候$/.test(x.text)).map((x) => x.state), ['failed', 'failed', 'failed', 'failed']);
  const t = (await get('/api/peer-thread?sid=' + A + '&with=' + NB)).json; assert.deepStrictEqual(t.items.filter((x) => /的時候$/.test(x.text)).map((x) => x.state), ['failed', 'failed', 'failed', 'failed']);
  // one Claude never took in, told by the board later: no longer said delivered
  await idle(channels, A); const ok = await as(B, NA, '收下了嗎'); assert.ok(ok.ok, JSON.stringify(ok)); const now = () => relay.state.records.find((x) => x.text === '收下了嗎').state; assert.strictEqual(now(), 'delivered');
  channels.onUnsent(channels.get(B), [require('../lib/collabrelay').wrap(NB, '收下了嗎', relay.state.records.find((x) => x.text === '收下了嗎').id)]); assert.strictEqual(now(), 'delivered', 'quoted in somebody else\'s message: not its business');
  await idle(channels, A); const c = channels.get(A); channels.stop(A);   // (the fake answers at once: put back as one it had not taken in when its process ended)
  c.said = [{ id: 'z', text: require('../lib/collabrelay').wrap(NB, '收下了嗎', relay.state.records.find((x) => x.text === '收下了嗎').id), from: 0, at: Date.now() }]; channels._settle(c, new Set(['z']));
  await wait(() => now() === 'failed', 'told by the way Claude\'s messages not taken in are found');
}));

test('a folder kept off the lists: neither its titles nor its ids told to a conversation; a token gone with its conversation', () => board(async ({ channels, server, as, start, specOf, relay }) => {
  await start(); const Config = require('../lib/config'), HID = path.join(HOME, 'hid'); fs.mkdirSync(HID, { recursive: true });
  const two = [channels.create(HID, undefined, { title: '祕密一' }), channels.create(HID, undefined, { title: '祕密二' })].map((c) => c.sessionId);
  const key = 'hideProgramFolders', was = Config.value(key, []);
  Config.setValue('collabs', [{ id: 1, members: two.map((sessionId) => ({ sessionId, name: '同名' })) }]); Config.setValue(key, [HID]);
  try {
    const r = await as(A, '同名', 'x'); assert.ok(/分不出是哪一個/.test(r.error), JSON.stringify(r));
    assert.ok(!r.error.includes('祕密') && !two.some((x) => r.error.includes(x)), r.error);
    Config.setValue('collabs', [{ id: 1, members: [{ sessionId: two[0], name: '舊名' }] }]); const one = await as(A, '舊名', '你好'); assert.ok(one.ok && !/祕密|hid-/.test(JSON.stringify(one)) && !JSON.stringify(one).includes(two[0].slice(0, 8)), JSON.stringify(one));
  } finally { Config.setValue('collabs', []); Config.setValue(key, was); for (const x of two) channels.remove(x); }
  const t = specOf(B).token; assert.strictEqual((await relay(t, 'board_list_conversations', {})).status, 200);
  channels.remove(B); assert.strictEqual((await relay(t, 'board_list_conversations', {})).status, 401);
  fs.writeFileSync(path.join(DATA, 'channels.json'), JSON.stringify([{ sessionId: A, cwd: WORK, title: '對齊規格', createdAt: Date.now() - 60000 }, { sessionId: B, cwd: WORK, title: '寫測試', createdAt: Date.now() - 50000, provider: 'codex', log: [] }]));
}));

test('one of the board\'s that is open in a terminal: reached by the name it registered there, told how to answer from there', { skip: process.platform !== 'win32' && 'the terminal session is faked with a Windows sessions file' }, () => board(async ({ channels, server, as, start }) => {
  await start(); channels.map.set(T, Object.assign({}, channels.create(WORK, undefined, { title: '兩邊都有' }), { sessionId: T, proc: null }));
  const Peer = require('../lib/peersock'), real = Peer.present; Peer.present = async (rows) => new Set(rows.map((r) => r.sessionId)); await new Promise((r) => setTimeout(r, 1200));
  try {
    for (const [from, words] of [[A, /SendMessage 回它/], [B, /沒有工具傳得到它/]]) {
      const n = PeerTo.length, r = await as(from, T, '給終端機的 ' + from.slice(0, 2)); assert.ok(r.ok && /開在終端機/.test(r.text), JSON.stringify(r));
      await wait(() => PeerTo.length > n, 'handed over'); const got = PeerTo[n]; assert.strictEqual(got[2], 'term-t'); assert.match(got[1], words); assert.ok(!got[1].includes('board_send_message'));
      if (from === B) assert.match(r.text, /沒有工具能回你/);
    }
    await new Promise((r) => setTimeout(r, 600));
  } finally { Peer.present = real; }
}));

test('one that a hook is still looking at the message before: queued, not said delivered', () => board(async ({ channels, server, as, start }) => {
  await start(); const b = channels.get(B); b._proxy = { cancelled: false };
  const r = await as(A, NB, '前一則還在被看'); b._proxy = null;
  assert.ok(r.ok && /排隊/.test(r.text), JSON.stringify(r)); assert.strictEqual(server.collabRelay.relay.state.records.find((x) => x.text === '前一則還在被看').state, 'queued');
  await server.collabRelay.drain(); await wait(() => server.collabRelay.relay.state.records.find((x) => x.text === '前一則還在被看').state === 'delivered', 'after it');
}));

test('what Claude had not taken in when the board ended, or when its conversation was removed: no longer said delivered', async () => {
  const W = require('../lib/collabrelay').wrap, state = (server, id) => server.collabRelay.relay.state.records.find((x) => x.id === id).state, put = (server, text) => server.collabRelay.relay.record({ fromName: NB, fromSessionId: B, toName: NA, toSessionId: A, text, state: 'delivered' }).id;
  let id; await board(async ({ channels, server, start }) => {
    await start(); id = put(server, '重啟前沒收下'); const c = channels.get(A); channels.stop(A); await idle(channels, A);
    c.said = [{ id: 'q', text: W(NB, '重啟前沒收下', id), from: 0, at: Date.now() }]; channels._save(); c.said = [];
    assert.ok(fs.readFileSync(path.join(DATA, 'channels.json'), 'utf8').includes('重啟前沒收下'));
    fs.copyFileSync(path.join(DATA, 'channels.json'), path.join(DATA, 'kept.json'));
  });
  fs.copyFileSync(path.join(DATA, 'kept.json'), path.join(DATA, 'channels.json'));
  await board(async ({ channels, server }) => {
    await wait(() => state(server, id) === 'failed', 'found as the board starts');
    const two = put(server, '移除前沒收下'); channels.get(A).said = [{ id: 'q2', text: W(NB, '移除前沒收下', two), from: 0, at: Date.now() }];
    channels.remove(A); assert.strictEqual(state(server, two), 'failed');
  });
});
