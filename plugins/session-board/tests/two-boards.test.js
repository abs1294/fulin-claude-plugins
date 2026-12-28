'use strict';
// Two boards on the same data (reported 2026-12-28: the brief of a collaboration sent about 1,000 times to one
// conversation, each board taking the other's conversations for terminal ones). Real servers, a fake Claude, a home
// folder of its own.
const { tmpDir, freePort } = require('./_tmp');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('sb-two-boards-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude'), DATA = path.join(CLAUDE, 'session-board'), WORK = path.join(HOME, 'work');
for (const d of [DATA, path.join(CLAUDE, 'sessions'), path.join(CLAUDE, 'projects'), WORK]) fs.mkdirSync(d, { recursive: true });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

const test = require('node:test'), assert = require('node:assert');
const { spawn } = require('node:child_process');
const { createServer } = require(process.env.SB_TEST_SERVER || '../server');   // (another version's, to see this fail there)
const config = require('../lib/config'), S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { Notices } = require('../lib/notices');
const { fakeProviders, noSync } = require('./_fake');
const TOKEN = 'ab'.repeat(24), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
async function board(name, chans) {
  const file = path.join(DATA, name + '.json'); fs.writeFileSync(file, JSON.stringify(chans));
  const fake = fakeProviders();
  const channels = new Channels(file, { spawn: fake.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir), codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync });
  const sent = [], real = channels.send.bind(channels);
  channels.send = (sid, text, ...x) => { if (String(text).includes('你加入了一個合作')) sent.push(sid); return real(sid, text, ...x); };
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ask = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
  return { sent, channels, port, ask, server, close: () => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } };
}
const chan = (id) => ({ sessionId: id, cwd: WORK, title: id.slice(0, 4), createdAt: Date.now() - 60000 });
// what Claude Code registers for the process a board runs a conversation in: no window of its own
fs.writeFileSync(path.join(CLAUDE, 'sessions', process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: A, cwd: WORK, kind: 'interactive', entrypoint: 'sdk-cli', name: 'x', status: 'idle', startedAt: Date.now() - 5000 }));
const ownerOfA = () => config.value('collabs', [])[0].members.find((m) => m.sessionId === A).owner;
const setOwner = (v) => { const all = config.value('collabs', []); all[0].members.find((m) => m.sessionId === A).owner = v; config.setValue('collabs', all); };
const openKeys = () => new Notices().openList().map((n) => n.key);

test('two boards on the same data: the brief is sent once, the second does nothing by itself and says so', async () => {
  const one = await board('one', [chan(A), chan(B)]), two = await board('two', []);
  let id;
  try {
    const made = await one.ask('/api/collab/create', { goal: 'g', bypass: false, members: [{ sessionId: A, role: 'ALPHA' }, { sessionId: B, role: 'BETA' }] });
    assert.strictEqual(made.status, 200, JSON.stringify(made.json)); id = made.json.id;
    const first = one.sent.filter((x) => x === A).length; assert.strictEqual(first, 1);
    for (let i = 0; i < 6; i++) { await sleep(1050); await two.ask('/api/sessions'); await one.ask('/api/sessions'); }
    assert.strictEqual(one.sent.filter((x) => x === A).length, 1, 'sent again: ' + (one.sent.length - 2) + ' times');
    assert.strictEqual(ownerOfA(), 'board', 'the other board does not write it down as a terminal one');
    assert.ok(openKeys().some((k) => k.startsWith('board-double:' + two.port + ':')), openKeys().join());
    const no = await two.ask('/api/collab/create', { goal: 'g', members: [{ sessionId: A }, { sessionId: B }] });
    assert.strictEqual(no.status, 409); assert.ok(no.json.error.includes('連接埠 ' + one.port), no.json.error);

    // an old board, which knows nothing of all this, writing `terminal` back at every look
    for (let i = 0; i < 6; i++) { if (ownerOfA() === 'board') setOwner('terminal'); await sleep(1050); await one.ask('/api/sessions'); }
    assert.strictEqual(one.sent.filter((x) => x === A).length, 1, 'held within ten minutes of the last');
    assert.strictEqual(ownerOfA(), 'terminal', 'not written back: that is what would set the old board off again');
    const key = 'collab-brief:' + id + ':' + A, n = new Notices().openList().filter((x) => x.key === key);
    assert.strictEqual(n.length, 1, 'told once'); assert.ok(n[0].text.includes('已停止自動送給它'));
    // still reached through the board, whatever is written down
    const m = (await one.ask('/api/collab?id=' + id)).json; assert.strictEqual(m.members.find((x) => x.sessionId === A).owner, 'board');
    assert.ok(!m.renameCommands.some((x) => x.sessionId === A));
    // the notice put away: goes on, once
    new Notices().close(key, 'dismissed'); await sleep(1050); await one.ask('/api/sessions'); await sleep(1050); await one.ask('/api/sessions');
    assert.deepStrictEqual([one.sent.filter((x) => x === A).length, ownerOfA()], [2, 'board']);
  } finally {
    one.close(); await sleep(50);
    // the first gone: the second takes over, and its notice is over
    await sleep(5100); await two.ask('/api/sessions'); await sleep(50);
    const left = openKeys(); two.close();
    assert.ok(!left.some((k) => k.startsWith('board-double:')), left.join());
  }
});

// The timers the server sets, run by hand, on a board that leads and on one that does not. Counted: those that send, tell,
// fetch or change what is shared. Not counted: figures and indexes of this computer's own files, the same made twice
test('what is done unasked is done by the leading board only: every timer', async () => {
  const count = {}, hit = (k) => () => { count[k] = (count[k] || 0) + 1; return Promise.resolve([]); };
  const { Runner } = require('../lib/schedrun'), { Watchdog } = require('../lib/watchdog'), { Auto } = require('../lib/auto'), { Machine } = require('../lib/machine'), Workdays = require('../lib/workdays'), Budget = require('../lib/budget');
  const swap = [[Runner.prototype, 'tick', 'schedules'], [Watchdog.prototype, 'tick', 'watchdog'], [Auto.prototype, 'tick', 'auto'], [Machine.prototype, 'tick', 'machine'], [Workdays, 'refresh', 'workdays'], [require('../lib/accounts').Accounts.prototype, 'clearRecoveredSnoozes', 'snoozes']].map(([o, k, n]) => { const was = o[k]; o[k] = hit(n); return () => { o[k] = was; }; });
  { const was = Budget.clean; Budget.clean = (...a) => { hit('budget')(); return Object.assign(was(...a), { monthly: 0 }); }; swap.push(() => { Budget.clean = was; }); }
  const ms = Machine.prototype.look; Machine.prototype.look = () => {}; swap.push(() => { Machine.prototype.look = ms; });
  const list = [{ enabled: true, kind: 'custom', rule: { workday: true, cron: '' }, target: 'x' }];
  const run = async (leads) => {
    for (const k of Object.keys(count)) delete count[k];
    const { Schedules } = require('../lib/schedule'), schedules = new Schedules(); schedules.list = () => list; schedules.endStale = hit('endStale');
    const timers = [], si = global.setInterval, st = global.setTimeout, fake = (fn) => { timers.push(fn); return { unref() {}, ref() {} }; };
    const relay = new (require('../lib/collabrelay').Relay)({}); relay.queued = () => { hit('relay')(); return []; };
    const fk = fakeProviders(), file = path.join(DATA, 'timers.json'); fs.writeFileSync(file, '[]');
    const channels = new Channels(file, { spawn: fk.spawn, transcriptOf: () => null, codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync });
    let server; global.setInterval = fake; global.setTimeout = fake;
    try {
      server = createServer(TOKEN, 1, { channels, schedules, out, collabRelay: relay, lead: { mine: () => leads, look: () => leads, beat() {}, release() {}, o: {}, holder: null },
        inbox: { tick: hit('inbox'), enabled: () => false }, pusher: { tick: hit('push') }, saidIndex: { refresh: async () => {}, dbFile: '', close() {} }, who: { claude: () => null, codex: () => null, gemini: () => null, copilot: () => null, antigravity: () => null, settle: async () => {}, forget() {}, forgetClaude() {} },
        refreshProviderQuota: () => {}, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: { pending: async () => { hit('goal2')(); return []; }, isInstalled: () => true, root: () => HOME }, pluginsInstalled: () => ({ goal2: { root: HOME, installs: [] } }) });
      for (const f of timers.slice()) { try { await Promise.race([f(), new Promise((r) => setImmediate(() => setImmediate(r)))]); } catch (e) {} }
    } finally { global.setInterval = si; global.setTimeout = st; if (server) server.emit('close'); }
    return Object.assign({}, count);
  };
  try {
    assert.deepStrictEqual(await run(false), {}, 'the board that does not lead');
    const did = await run(true); for (const k of ['schedules', 'watchdog', 'auto', 'machine', 'workdays', 'budget', 'endStale', 'relay', 'inbox', 'push', 'goal2', 'snoozes']) assert.ok(did[k], k + ' is not run by the leading board either: ' + JSON.stringify(did));
  } finally { for (const f of swap) f(); }
});

test('taking over: the queue is read as the other board left it before anything in it is sent; not leading, nothing is relayed', async () => {
  const one = await board('t1', [chan(A), chan(B)]);
  const file = path.join(DATA, 'collab-relay.json');
  const two = await board('t2', []);   // holds the queue as it is now
  try {
    const id = (await one.ask('/api/collab/create', { goal: 'g', bypass: false, members: [{ sessionId: A, role: 'ALPHA' }, { sessionId: B, role: 'BETA' }] })).json.id;
    const m = config.value('collabs', []).find((c) => c.id === id).members;
    const no = await two.server.collabRelay.send({ sessionId: A, memberships: [{ collabId: id, name: m[0].name }] }, { to: m[1].name, message: 'x' });
    assert.ok(!no.ok && no.error.includes('訊息沒有送出'), JSON.stringify(no));
    one.close(); await sleep(50);
    const rec = { id: '33333333-3333-4333-8333-333333333333', collabId: 99999, fromName: 'a', toName: 'b', toSessionId: B, text: 'left behind', state: 'queued', at: Date.now() };
    fs.writeFileSync(file, JSON.stringify({ queue: [rec.id], records: [rec] }));
    await sleep(5100); await two.server.collabRelay.drain();
    assert.ok(two.server.collabRelay.relay.state.records.some((r) => r.id === rec.id && r.state === 'failed'), 'seen in the very first round (its collaboration is gone: failed, not lost)');
  } finally { two.close(); }
});

test('which board leads: free, gone, silent, the usual port, never', () => {
  const { Lead, STALE_MS } = require('../lib/lead'); const file = path.join(HOME, 'lead.db'); config.setValue('x', 1, file, path.join(HOME, 'none.json'));
  let now = 1e6; const dead = new Set(), mk = (port, pid, more) => new Lead(Object.assign({ file, port, pid, usualPort: 4317, now: () => now, pidAlive: (p) => !dead.has(p) }, more));
  const a = mk(5000, 1), b = mk(5001, 2), never = mk(4317, 3, { allowed: false });
  assert.deepStrictEqual([never.mine(), a.mine(), b.mine(), never.mine()], [false, true, false, false]);
  dead.add(1); now += 6000; assert.strictEqual(b.mine(), true, 'its process gone');
  dead.clear(); now += 6000; assert.strictEqual(a.mine(), false, 'and it stays there');
  now += STALE_MS + 1; assert.strictEqual(a.mine(), true, 'not heard from'); assert.strictEqual(b.mine(), false);
  const usual = mk(4317, 4); assert.deepStrictEqual([usual.mine(), a.look()], [true, false], 'the usual port');
  usual.release(); assert.deepStrictEqual([a.look(), usual.mine()], [true, false], 'let go');
  // its own record is not written at every look; the database not answering: as it was, not for ever
  const at = () => config.value('autoBoard', {}, file).at; now += 6000; a.look(); const w = at(); now += 6000; a.look(); assert.strictEqual(at(), w); now += 6000; a.look(); assert.ok(at() > w);
  const DB = require('../lib/db'), open = DB.open; DB.open = () => { throw new Error('held'); };
  try { now += 6000; assert.strictEqual(a.mine(), true); now += STALE_MS; assert.strictEqual(a.mine(), false); } finally { DB.open = open; }
  now += 6000; assert.strictEqual(a.mine(), true);
  require('../lib/db').close(file);
});

test('the brief guard: same kind held, back and forth allowed up to a number, then stopped and told once', () => {
  const { BriefGuard, SAME_MS, HOUR_MS, MAX_SENT } = require('../lib/briefguard');
  let kept = {}, now = 1e9, stops = 0, open = false; const g = () => new BriefGuard({ read: () => JSON.parse(JSON.stringify(kept)), write: (v) => { kept = v; return true; }, now: () => now, stop: () => { stops++; open = true; }, stopped: () => open });
  assert.ok(g().allow('k', 'board')); assert.ok(!g().allow('k', 'board')); now += SAME_MS + 1; assert.ok(g().allow('k', 'board'), 'later it may');
  now += HOUR_MS + 1; let n = 0; for (let i = 0; i < 1000; i++) { now += 1000; if (g().allow('k', i % 2 ? 'board' : 'terminal')) n++; }
  assert.deepStrictEqual([n, stops], [MAX_SENT, 1]);
  open = false; assert.ok(g().allow('k', 'board'), 'the notice put away');
  assert.ok(!new BriefGuard({ read: () => ({}), write: () => false, stop() {}, stopped: () => false }).allow('k', 'board'), 'could not be counted: not sent');
});

test('scripts/preview.js: its own data, and not on the real home folder', async () => {
  const home = path.join(HOME, 'pv'), js = path.join(__dirname, '..', 'scripts', 'preview.js'), port = await freePort();
  const run = (args) => { const p = spawn(process.execPath, [js, ...args], { windowsHide: true, env: Object.assign({}, process.env) }); p.text = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { p.text += d; }); return p; };
  const p = run(['--port', String(port), '--home', home]);
  try {
    for (let i = 0; i < 150 && !/on http/.test(p.text) && p.exitCode === null; i++) await sleep(100);
    const url = (/http:\S+/.exec(p.text) || [''])[0]; assert.ok(url, p.text);
    const r = await (await fetch(url.replace(/\/\?t=.*/, '/api/sessions'), { headers: { 'x-board-token': url.split('t=')[1] } })).json();
    assert.deepStrictEqual(r.sessions, [], 'sees none of the sessions of the home folder it was started from');
    const c = await (await fetch(url.replace(/\/\?t=.*/, '/api/config'), { headers: { 'x-board-token': url.split('t=')[1] } })).json();
    assert.strictEqual(path.resolve(c.file), path.join(home, '.claude', 'session-board', 'board.db'));
  } finally { p.kill(); await new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.once('exit', r))); }
  for (const args of [['--home', HOME], ['--port', '4317']]) { const q = run(args); const code = await new Promise((r) => q.once('exit', r)); assert.strictEqual(code, 1, args.join(' ') + ': ' + q.text); }
});
