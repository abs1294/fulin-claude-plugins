'use strict';
// Two boards on the same data (reported 2026-12-28: the brief of a collaboration, gone since, sent about 1,000 times to
// one conversation, each board taking the other's conversations for terminal ones). Real servers, a fake Claude, a home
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
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ask = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
  return { channels, port, ask, server, close: () => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } };
}
const chan = (id) => ({ sessionId: id, cwd: WORK, title: id.slice(0, 4), createdAt: Date.now() - 60000 });
// what Claude Code registers for the process a board runs a conversation in: no window of its own
fs.writeFileSync(path.join(CLAUDE, 'sessions', process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: A, cwd: WORK, kind: 'interactive', entrypoint: 'sdk-cli', name: 'x', status: 'idle', startedAt: Date.now() - 5000 }));
const openKeys = () => new Notices().openList().map((n) => n.key);

test('two boards on the same data: the second does nothing by itself and says so, and takes over when the first is gone', async () => {
  const one = await board('one', [chan(A), chan(B)]), two = await board('two', []);
  try {
    for (let i = 0; i < 6; i++) { await sleep(1050); await two.ask('/api/sessions'); await one.ask('/api/sessions'); }
    assert.ok(openKeys().some((k) => k.startsWith('board-double:' + two.port + ':')), openKeys().join());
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
  // a session kept from before a restart
  const { Keeper } = require('../lib/keep'), was = { autoRestore: config.load().autoRestore };
  swap.push(() => config.save({ autoRestore: was.autoRestore }));
  config.save({ autoRestore: true });
  const run = async (leads) => {
    for (const k of Object.keys(count)) delete count[k];
    const keeper = new Keeper(path.join(DATA, 'timers-keep.json')); keeper.restorable = () => { hit('autoRestore')(); return []; };
    const { Schedules } = require('../lib/schedule'), schedules = new Schedules(); schedules.list = () => list; schedules.endStale = hit('endStale');
    const timers = [], si = global.setInterval, st = global.setTimeout, fake = (fn) => { timers.push(fn); return { unref() {}, ref() {} }; };
    const relay = new (require('../lib/collabrelay').Relay)({}); relay.queued = () => { hit('relay')(); return []; };
    const fk = fakeProviders(), file = path.join(DATA, 'timers.json'); fs.writeFileSync(file, JSON.stringify([chan(A)]));
    const channels = new Channels(file, { spawn: fk.spawn, transcriptOf: () => null, codexBin: () => 'codex', codexSync: noSync, claudeSync: noSync });
    channels.send = () => { hit('a message')(); return { ok: true }; };
    let server; global.setInterval = fake; global.setTimeout = fake;
    try {
      server = createServer(TOKEN, 1, { channels, keeper, schedules, out, collabRelay: relay, lead: { mine: () => leads, look: () => leads, beat() {}, release() {}, o: {}, holder: null },
        inbox: { tick: hit('inbox'), enabled: () => false }, pusher: { tick: hit('push') }, saidIndex: { refresh: async () => {}, dbFile: '', close() {} }, who: { claude: () => null, codex: () => null, gemini: () => null, copilot: () => null, antigravity: () => null, settle: async () => {}, forget() {}, forgetClaude() {} },
        refreshProviderQuota: () => {}, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: { pending: async () => { hit('goal2')(); return []; }, isInstalled: () => true, root: () => HOME }, pluginsInstalled: () => ({ goal2: { root: HOME, installs: [] } }) });
      for (const f of timers.slice()) { try { await Promise.race([f(), new Promise((r) => st(r, 150))]); } catch (e) {} }
    } finally { global.setInterval = si; global.setTimeout = st; if (server) server.emit('close'); }
    return Object.assign({}, count);
  };
  try {
    assert.deepStrictEqual(await run(false), {}, 'the board that does not lead');
    const did = await run(true); for (const k of ['schedules', 'watchdog', 'auto', 'machine', 'workdays', 'budget', 'endStale', 'relay', 'inbox', 'push', 'goal2', 'snoozes', 'autoRestore']) assert.ok(did[k], k + ' is not run by the leading board either: ' + JSON.stringify(did));
  } finally { for (const f of swap) f(); }
});

test('taking over: the queue is read as the other board left it before anything in it is sent; not leading, nothing is relayed', async () => {
  const one = await board('t1', [chan(A), chan(B)]);
  const file = path.join(DATA, 'collab-relay.json');
  const two = await board('t2', []);   // holds the queue as it is now
  try {
    await one.ask('/api/sessions'); await two.ask('/api/sessions');
    const no = await two.server.collabRelay.send({ sessionId: A }, { to: 'work-22222222', message: 'x' });
    assert.ok(!no.ok && no.error.includes('連接埠 ' + one.port), JSON.stringify(no));
    one.close(); await sleep(50);
    const rec = { id: '33333333-3333-4333-8333-333333333333', fromName: 'a', fromSessionId: A, toName: 'b', toSessionId: B, text: 'left behind', state: 'queued', at: Date.now() };
    fs.writeFileSync(file, JSON.stringify({ queue: [rec.id], records: [rec] }));
    await sleep(5100); await two.server.collabRelay.drain();
    assert.ok(two.server.collabRelay.relay.state.records.some((r) => r.id === rec.id && r.state === 'failed'), 'seen in the very first round (nobody by that id here: failed, not lost)');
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

test('the net under everything the board sends by itself: so many an hour to one conversation, then stopped and told once', async () => {
  const { AutoCap, MAX, HOUR_MS } = require('../lib/autocap');
  let kept = {}, now = 1e9, stops = 0, open = false, writes = true;
  const g = () => new AutoCap({ read: () => JSON.parse(JSON.stringify(kept)), write: (v) => { if (writes) kept = JSON.parse(JSON.stringify(v)); return writes; }, now: () => now, stop: (s, n, again) => { if (!again) stops++; if (!writes) throw new Error('held'); open = true; }, stopped: () => open });
  let n = 0; for (let i = 0; i < 500; i++) { now += 1000; if (!g().take('a')) n++; }   // (a new one each time: a board started again)
  assert.deepStrictEqual([n, stops, g().take('b')], [MAX.other, 1, ''], 'another conversation is not held');
  now += 2 * HOUR_MS; assert.ok(g().take('a'), 'stopped until the notice is put away, however long');
  open = false; assert.strictEqual(g().take('a'), '');
  now += HOUR_MS + 1; const r = g(); for (let i = 0; i < MAX.relay; i++) assert.strictEqual(r.take('c', 'relay'), ''); assert.strictEqual(r.take('c', 'schedule'), '', 'each kind its own number'); assert.ok(r.take('c', 'relay'));
  open = false; stops = 0; writes = false; const m = g(); n = 0; for (let i = 0; i < 500; i++) if (!m.take('d')) n++; assert.deepStrictEqual([n, stops], [MAX.other, 1], 'the database takes nothing, the notice neither: counted and held all the same');
  writes = true; assert.ok(m.take('d')); assert.ok(open, 'the notice opened once it can be'); open = false; assert.strictEqual(m.take('d'), '');

  // through a real board: what it sends is held, what you send is not
  config.setValue('autoSends', {});   // (what the tests above had sent)
  const one = await board('cap', [chan(A), chan(B)]);
  try {
    let ok = 0, last; for (let i = 0; i < MAX.other + 10; i++) { last = one.channels.send(A, 'by itself ' + i); if (last.ok) ok++; }
    assert.deepStrictEqual([ok, last.capped], [MAX.other, true]);
    assert.strictEqual(openKeys().filter((k) => k === 'auto-cap:' + A).length, 1);
    assert.ok(one.channels.send(A, 'by you', undefined, '', undefined, { yours: true }).ok); assert.ok(one.channels.send(A, 'pressed', undefined, '', undefined, { hand: true }).ok);
    new Notices().closeSession(A, 'ended'); assert.ok(!one.channels.send(A, 'x').ok, 'the session ended: still stopped');
    new Notices().close('auto-cap:' + A, 'dismissed'); assert.ok(one.channels.send(A, 'again').ok);
  } finally { one.close(); }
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
