'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/collab-relay-fixes.test.js
// Review 2026-12-22 of the collaboration relay (0.92.0): a terminal member's
// message is not handed over again while it lands, the queue is bounded at
// the door, spec files whose token is dead are swept at the end.
const test = require('node:test');
const assert = require('node:assert');
const WIN_ONLY = { skip: process.platform !== 'win32' && 'Windows only: the terminal session is faked with a Windows sessions file' };
const R = require('../lib/collabrelay');
const { tmpDir, freePort } = require('./_tmp');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const HOME = tmpDir('sb-relayfix-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const A = '11111111-1111-4111-8111-111111111111';
const T = '33333333-3333-4333-8333-333333333333';
const DATA = path.join(CLAUDE, 'session-board');
fs.writeFileSync(path.join(DATA, 'channels.json'), JSON.stringify([{ sessionId: A, cwd: WORK, title: 'claude member', createdAt: Date.now() - 60000 }]));
const sl = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync(path.join(CLAUDE, 'sessions', sl.pid + '.json'), JSON.stringify({ pid: sl.pid, sessionId: T, cwd: WORK, startedAt: Date.now(), version: '2.1.325', kind: 'interactive', entrypoint: 'cli', name: 'term T', status: 'idle', updatedAt: Date.now(), statusUpdatedAt: Date.now() }));
const enc = WORK.replace(/[^A-Za-z0-9]/g, '-'); fs.mkdirSync(path.join(CLAUDE, 'projects', enc), { recursive: true });
fs.writeFileSync(path.join(CLAUDE, 'projects', enc, T + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', sessionId: T, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hi' } }) + '\n');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { fakeProviders, noSync } = require('./_fake');
const TOKEN = 'ab'.repeat(24);
const out = { spawn: () => { throw new Error('x'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [], openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' }, Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 }, Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false }, shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }) };
const peerCalls = [];
test.after(() => { try { sl.kill(); } catch (e) {} try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {} });
test('a message to a terminal member is handed to peer delivery once, however often the drain runs meanwhile; the end sweeps dead spec files', WIN_ONLY, async () => {
  const fake = fakeProviders();
  const channels = new Channels(path.join(DATA, 'channels.json'), { spawn: fake.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir), codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}),
    peer: async (s, text) => { peerCalls.push(text); await new Promise((r) => setTimeout(r, 2000)); return { state: 'sent' }; }, peerCheck: async () => true });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
  const base = 'http://127.0.0.1:' + port;
  const post = async (p, body, h = {}) => { const res = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, h), body: JSON.stringify(body) }); return { status: res.status, json: await res.json().catch(() => ({})) }; };
  await new Promise((r) => setTimeout(r, 1200));
  const created = await post('/api/collab/create', { goal: 'g', bypass: false, members: [{ sessionId: A, role: 'ALPHA' }, { sessionId: T, role: 'BETA' }] }, { 'x-board-token': TOKEN });
  assert.strictEqual(created.status, 200);
  const nameT = created.json.results.find((x) => x.role === 'BETA').name;
  await new Promise((r) => setTimeout(r, 2500));
  const before = peerCalls.length;
  const spec = JSON.parse(fs.readFileSync(path.join(DATA, fs.readdirSync(DATA).filter((f) => f.startsWith('collab-mcp-' + A + '-')).pop()), 'utf8'));
  const sent = await post('/api/collab/relay', { method: 'board_send_message', params: { to: nameT, message: 'DUPCHECK' } }, { 'x-collab-token': spec.token });
  assert.ok(sent.json.ok, JSON.stringify(sent.json));
  for (let i = 0; i < 4; i++) { await server.collabRelay.drain(); await new Promise((r) => setTimeout(r, 300)); }
  await new Promise((r) => setTimeout(r, 2500));
  const dup = peerCalls.slice(before).filter((t) => t.includes('DUPCHECK')).length;
  assert.strictEqual(dup, 1, 'handed to peer delivery ' + dup + ' times');
  const rec = server.collabRelay.relay.state.records.filter((r) => r.text === 'DUPCHECK');
  assert.deepStrictEqual(rec.map((r) => r.state), ['delivered']);
  // a spec file left under an id no token answers to any more (a /clear moved the conversation on): gone at the end
  fs.writeFileSync(path.join(DATA, 'collab-mcp-99999999-9999-4999-8999-999999999999-dead.json'), JSON.stringify({ url: 'http://127.0.0.1:1/api/collab/relay', token: 'f'.repeat(64) }));
  // one whose token still works (a member of another collaboration still going): kept
  const live = server.collabRelay.relay.issueToken({ sessionId: '88888888-8888-4888-8888-888888888888', memberships: [{ collabId: 99, name: 'x' }] });
  fs.writeFileSync(path.join(DATA, 'collab-mcp-88888888-8888-4888-8888-888888888888-live.json'), JSON.stringify({ url: 'http://127.0.0.1:1/api/collab/relay', token: live }));
  // a message over the limit is refused as a whole, not cut short and sent
  const long = await post('/api/collab/relay', { method: 'board_send_message', params: { to: nameT, message: 'L'.repeat(8001) } }, { 'x-collab-token': spec.token });
  assert.ok(!long.json.ok && /太長/.test(long.json.error), JSON.stringify(long.json));
  assert.strictEqual((await post('/api/collab/end', { id: created.json.id }, { 'x-board-token': TOKEN })).status, 200);
  assert.deepStrictEqual(fs.readdirSync(DATA).filter((f) => f.startsWith('collab-mcp-')), ['collab-mcp-88888888-8888-4888-8888-888888888888-live.json']);
  } finally { server.close(); if (server.closeAllConnections) server.closeAllConnections(); }
});

test('the queue is bounded at the door: per recipient and in all, and the sender is told why', () => {
  const r = new R.Relay({ file: path.join(HOME, 'q.json') });
  for (let i = 0; i < 50; i++) r.record({ collabId: 1, fromName: 'F' + (i % 10), toName: 'B', toSessionId: 'sid-b', text: 'm' + i, state: 'queued' });
  const bad = r.guard({ collabId: 1, fromName: 'X', toName: 'B', toSessionId: 'sid-b', text: 'one more', hop: 1 });
  assert.match(bad, /還有 50 則訊息沒收到/);
  assert.strictEqual(r.guard({ collabId: 1, fromName: 'X', toName: 'C', toSessionId: 'sid-c', text: 'to another', hop: 1 }), '');
  for (let i = 0; i < 250; i++) r.record({ collabId: 1, fromName: 'G', toName: 'M' + i, toSessionId: 'sid-m' + i, text: 'n' + i, state: 'queued' });
  assert.match(r.guard({ collabId: 1, fromName: 'X', toName: 'C', toSessionId: 'sid-c', text: 'to another', hop: 1 }), /已經排了 300 則/);
  assert.strictEqual(r.queued().length, 300, 'nothing queued was dropped');
});

test('the length limit counts a CRLF as the one line break it is sent as', () => {
  const r = new R.Relay({ file: path.join(HOME, 'len.json') });
  assert.strictEqual(r.guard({ collabId: 1, fromName: 'a', toName: 'b', text: 'a'.repeat(7000) + '\r\n'.repeat(500) + 'b'.repeat(500), hop: 1 }), '');
  assert.match(r.guard({ collabId: 1, fromName: 'a', toName: 'b', text: 'a'.repeat(8001), hop: 1 }), /最多 8000 字，這則 8001 字/);
});

test('the loop guard counts a member across collaborations: alternating between two does not reset it', () => {
  const r = new R.Relay({ file: path.join(HOME, 'hop.json') });
  let from = 'A', to = 'B';
  for (let i = 0; i < 8; i++) {
    const c = i % 2 ? 2 : 1, hop = r.hopFor(c, from, undefined, to);
    assert.strictEqual(r.guard({ collabId: c, fromName: from, toName: to, text: 'm' + i, hop }), '', 'hop ' + hop);
    const rec = r.record({ collabId: c, fromName: from, toName: to, toSessionId: 'sid-' + to, text: 'm' + i, state: 'queued', hop });
    r.setState(rec.id, 'delivered'); [from, to] = [to, from];
  }
  const hop = r.hopFor(1, from, undefined, to);
  assert.strictEqual(hop, 9);
  assert.match(r.guard({ collabId: 1, fromName: from, toName: to, text: 'again', hop }), /來回傳了 8 次以上/);
  // and the same text to the same member through the other collaboration is still a repeat
  assert.match(r.guard({ collabId: 2, fromName: 'B', toName: 'A', text: 'm7', hop: 1 }), /重複/);
});

test('a member talking with two others, each pair answering more than 10 minutes apart, is never stopped however long it goes on; a quick-fire hub still is', () => {
  let now = 9000000;
  const r = new R.Relay({ file: path.join(HOME, 'hub.json'), now: () => now });
  const send = (c, from, to, text) => {
    const hop = r.hopFor(c, from, undefined, to), chain = r.hopFor(c, from), bad = r.guard({ collabId: c, fromName: from, toName: to, text, hop, chain });
    if (bad) return bad;
    r.setState(r.record({ collabId: c, fromName: from, toName: to, toSessionId: 'sid-' + to, text, state: 'queued', hop, chain }).id, 'delivered'); return '';
  };
  // L asks W1 (collaboration 1) and W2 (collaboration 2), each answers, a message every 4 minutes: 40 messages
  for (let k = 0; k < 10; k++) {
    for (const [c, a, b, t] of [[1, 'L', 'W1', 'q1-'], [1, 'W1', 'L', 'a1-'], [2, 'L', 'W2', 'q2-'], [2, 'W2', 'L', 'a2-']]) {
      now += 4 * 60000; assert.strictEqual(send(c, a, b, t + k), '', t + k);
    }
  }
  // the same, answering at once: the pair limit and the chain limit both stop it in the end
  let stop = '';
  for (let k = 0; k < 20 && !stop; k++) for (const [c, a, b, t] of [[1, 'L', 'W1', 'Q1-'], [1, 'W1', 'L', 'A1-'], [2, 'L', 'W2', 'Q2-'], [2, 'W2', 'L', 'A2-']]) { if (!stop) { now += 1000; stop = send(c, a, b, t + k); } }
  assert.ok(/來回傳了 8 次以上|轉了 24 手以上/.test(stop), stop);
});

test('the timeline hides the relayed copy a recipient transcript shows, one for one and only near its delivery', () => {
  const recs = [{ collabId: 1, at: 1000, deliveredAt: 2000, fromName: 'S-A', fromRole: 'A', toName: 'S-B', toRole: 'B', text: '好了', state: 'delivered' }];
  const tr = [
    { at: 2500, member: 'B', dir: 'in', peer: 'S-A', text: '好了' },               // the relayed copy
    { at: 2600, member: 'B', dir: 'in', peer: 'S-A', text: '好了' },               // a second one: a native message of the same words
    { at: 2000 + 3600000, member: 'B', dir: 'in', peer: 'S-A', text: '好了' },    // an hour later: native
  ];
  const out = R.mergeTimeline(recs, tr, []);
  assert.strictEqual(out.filter((x) => x.relay).length, 1);
  assert.strictEqual(out.filter((x) => !x.relay && x.dir === 'in').length, 2);
  // a record still queued (a terminal member's delivery landing) or said failed that the transcript shows: one row, not two
  for (const state of ['queued', 'failed']) {
    const o2 = R.mergeTimeline([Object.assign({}, recs[0], { state, deliveredAt: undefined })], [tr[0]], []);
    assert.strictEqual(o2.length, 1, state);
  }
  // ...but not a native message of the same words hours after a send that failed
  const late = R.mergeTimeline([Object.assign({}, recs[0], { state: 'failed', deliveredAt: undefined })], [tr[2]], []);
  assert.strictEqual(late.length, 2);
  // an old failed send and its delivered retry: the retry takes its own copy, the native one of the same words stays
  const both = R.mergeTimeline([
    Object.assign({}, recs[0], { at: 1000, state: 'failed', deliveredAt: undefined }),
    Object.assign({}, recs[0], { at: 5000 + 3600000, deliveredAt: 6000 + 3600000 }),
  ], [{ at: 6500 + 3600000, member: 'B', dir: 'in', peer: 'S-A', text: '好了' }, { at: 7000 + 3600000 + 700000, member: 'B', dir: 'in', peer: 'S-A', text: '好了' }], []);
  assert.strictEqual(both.filter((x) => !x.relay).length, 1);
  assert.strictEqual(both.filter((x) => !x.relay)[0].at, 7000 + 3600000 + 700000);
});

test('the board copy is known by its relay id: a native message of the same words is never hidden by a queued or failed record', () => {
  const Collab = require('../lib/collab');
  const r = new R.Relay({ file: path.join(HOME, 'tag.json') });
  const rec = r.record({ collabId: 1, fromName: 'S-A', fromRole: 'A', toName: 'S-B', toRole: 'B', toSessionId: 'sid-B', text: '好了', state: 'queued' });
  assert.strictEqual(rec.tagged, true);
  // what the recipient is given carries the id, and the transcript reader keeps it
  const given = R.wrap(rec.fromName, rec.text, rec.id);
  assert.ok(given.includes('relay-id="' + rec.id + '"'));
  const file = path.join(HOME, 'tag-b.jsonl'), at = (ms) => new Date(rec.at + ms).toISOString();
  const native = '<cross-session-message from-name="S-A">\n好了\n</cross-session-message>';
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', timestamp: at(1000), message: { role: 'user', content: given } }),
    JSON.stringify({ type: 'user', timestamp: at(120000), message: { role: 'user', content: native } }),   // a native resend, 2 minutes on
  ].join('\n') + '\n');
  const tr = Collab.timeline([{ role: 'B', name: 'S-B', file }]);
  assert.strictEqual(tr.filter((x) => x.dir === 'in').length, 2);
  for (const state of ['queued', 'failed', 'delivered']) {
    const out = R.mergeTimeline([Object.assign({}, rec, { state, deliveredAt: state === 'delivered' ? rec.at + 1000 : undefined })], tr, []);
    assert.strictEqual(out.filter((x) => x.relay).length, 1, state);
    const left = out.filter((x) => !x.relay);
    assert.strictEqual(left.length, 1, state);
    assert.ok(!left[0].relayId, state);   // the native one stays, the board copy is the one hidden
  }
});

test('relay ids: a terminal member gets it through a helper, an old queued record delivered now, an id typed into another message', () => {
  const Collab = require('../lib/collab');
  const r = new R.Relay({ file: path.join(HOME, 'tag2.json') });
  const rec = r.record({ collabId: 1, fromName: 'S-A', fromRole: 'A', toName: 'S-B', toRole: 'B', toSessionId: 'sid-B', text: '好了', state: 'queued' });
  const at = (ms) => new Date(rec.at + ms).toISOString(), given = R.wrap(rec.fromName, rec.text, rec.id);
  const read = (name, lines) => { const f = path.join(HOME, name + '.jsonl'); fs.writeFileSync(f, lines.map((x) => JSON.stringify(x)).join('\n') + '\n'); return Collab.timeline([{ role: 'B', name: 'S-B', file: f }]); };
  // a terminal member: the helper session's own SendMessage wraps the board's tag (and the mark after it)
  const term = read('term', [{ type: 'user', timestamp: at(5000), message: { content: 'Another Claude session sent a message:\n<cross-session-message from="uds:h" from-name="helper-xyz">\n' + given + '\n〔合作 abc〕\n</cross-session-message>' } }]);
  assert.deepStrictEqual(term.map((x) => [x.peer, x.text, x.relayId]), [['S-A', '好了', rec.id]]);
  assert.strictEqual(R.mergeTimeline([rec], term, []).length, 1);
  // a record from before ids (no tagged flag), delivered by this version with its id: hidden by id, and a native
  // message of the same words two minutes on is not then guessed to be its copy
  const native = { type: 'user', timestamp: at(120000), message: { content: '<cross-session-message from="uds:a" from-name="S-A">好了</cross-session-message>' } };
  const both = read('legacy', [{ type: 'user', timestamp: at(1000), message: { content: given } }, native]);
  const old = Object.assign({}, rec, { tagged: undefined, state: 'delivered', deliveredAt: rec.at + 1000 });
  const merged = R.mergeTimeline([old], both, []);
  assert.strictEqual(merged.filter((x) => !x.relay).length, 1);
  assert.ok(!merged.find((x) => !x.relay).relayId);
  // an id typed into another message with other words hides nothing
  const forged = read('forged', [{ type: 'user', timestamp: at(9000), message: { content: '<cross-session-message from-name="S-A" relay-id="' + rec.id + '">別的話</cross-session-message>' } }]);
  assert.strictEqual(R.mergeTimeline([rec], forged, []).filter((x) => !x.relay).length, 1);
});

test('a loop over three members is still stopped, by the looser chain limit', () => {
  const r = new R.Relay({ file: path.join(HOME, 'tri.json') });
  const ring = ['A', 'B', 'C']; let stopped = '';
  for (let i = 0; i < 40 && !stopped; i++) {
    const from = ring[i % 3], to = ring[(i + 1) % 3];
    const hop = r.hopFor(1, from, undefined, to), chain = r.hopFor(1, from);
    stopped = r.guard({ collabId: 1, fromName: from, toName: to, text: 'fwd ' + i, hop, chain });
    if (!stopped) r.setState(r.record({ collabId: 1, fromName: from, toName: to, toSessionId: 'sid-' + to, text: 'fwd ' + i, state: 'queued', hop, chain }).id, 'delivered');
  }
  assert.match(stopped, /轉了 24 手以上/);
});
