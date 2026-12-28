'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/account-follow.test.js
// My account -> another one -> my account: every Claude the board starts is then mine again (asked 2026-12-23). A real
// board server in a home folder of its own, the programs it starts replaced by one that notes the account it was given
// (tests/_accountwalk.js). Both ways a board can have started: under my account, and again while the other one was in use
// (it inherits that account's folder - 11 kinds stayed on the other one then, for good).
const fs = require('fs'), path = require('path'), test = require('node:test'), assert = require('node:assert');
const { execFile } = require('child_process');
const { tmpDir } = require('./_tmp');

const walk = (start) => new Promise((resolve, reject) => {
  const home = tmpDir('sb-follow-'); fs.writeFileSync(path.join(home, 'WALK-HOME'), '');
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home });
  for (const k of ['CLAUDE_CONFIG_DIR', 'SESSION_BOARD_CLAUDE']) delete env[k];
  if (start === 'other') env.CLAUDE_CONFIG_DIR = path.join(home, '.claude', 'session-board', 'accounts', 'account-2');
  execFile(process.execPath, [path.join(__dirname, '_accountwalk.js'), path.join(__dirname, '..'), start], { env, encoding: 'utf8', timeout: 180000, windowsHide: true },
    (e, out, err) => (e ? reject(new Error(String(err || e).slice(-3000))) : resolve(JSON.parse(out.split('\n@').pop()))));
});
const KINDS = ['btw', 'commands list', 'conversation: new', 'conversation: opened at the start', 'decide', 'explain', 'goal2 run', 'LINE, daily, digest', 'quota', 'rule parser', 'tidy', 'triage'];
const all = (o, who) => { for (const [k, v] of Object.entries(o)) assert.deepStrictEqual(v, [k === 'terminal' ? 'me' : who], k); for (const k of KINDS) assert.ok(o[k], k + ' was tried'); };

for (const start of ['me', 'other']) test('switched away and back, the board started under ' + (start === 'me' ? 'my account' : 'the other account'), async () => {
  const r = await walk(start);
  all(r.first, start); all(r.other, 'other'); all(r.back, 'me');   // (a terminal window is always yours: server.js withBootConfig)
  assert.strictEqual(r.keptProc, 'me', 'kept running for a schedule: taken over at the switch, nothing sent');
  assert.deepStrictEqual(r.busyWhileWorking, ['other', 'busy'], 'a turn under way is not cut off');
  assert.strictEqual(r.busyProc, 'me', '...and is taken over once it is done');
  assert.deepStrictEqual([r.dueProc, r.dueProcAfter], ['other', 'me'], 'not while its one-time schedule is about to run');
  assert.strictEqual(r.defaultWho.email, 'me@x.test', 'the email shown for the default account');
});

test('a goal is carried out under the account it was made under, switched meanwhile', async () => {
  const { Goal2 } = require('../lib/goal2'); let now = 'me'; const seen = [];
  const g = new Goal2({ root: __dirname, env: () => ({ who: now }),
    run: (bin, args, o, cb) => { seen.push(o.env.who); now = 'other'; cb(null, JSON.stringify({ ok: true, run_dir: 'd', run_id: 'r' })); },
    spawn: (bin, args, o) => { seen.push(o.env.who); return { on() {}, unref() {} }; } });
  assert.strictEqual((await g.start('t', 'c', __dirname)).ok, true);
  assert.deepStrictEqual(seen, ['me', 'me']);
  await g.claim('d'); assert.strictEqual(seen[2], 'other', 'the next thing asked follows the switch');
  // a run made under one account is still listed and stoppable under the
  // other (review 2026-12-24: untested) - list/stop ask with the account
  // in use now, the run itself keeps the one it was made under
  const g2 = new Goal2({ root: __dirname, env: () => ({ who: now }),
    run: (bin, args, o, cb) => { seen.push(args[1] + ':' + o.env.who);
      cb(null, JSON.stringify(args[1] === '--list'
        ? { ok: true, runs: [{ runId: 'r1', skill: 'x', status: 'scheduled', alive: true, runDir: 'd1' }] }
        : { ok: true })); } });
  now = 'other';
  const listed = await g2.list();
  assert.strictEqual(listed.runs.length, 1, 'listed under the other account');
  assert.strictEqual((await g2.stop('r1')).ok, true, 'stoppable under the other account');
  assert.deepStrictEqual(seen.slice(-2), ['--list:other', '--stop:other']);
});

test('a recycle for the switch is not a stop: monitors and queued messages survive; a due schedule wakes past the backoff (review 2026-12-24)', () => {
  const { Channels } = require('../lib/chat');
  const d = tmpDir('sb-recycle-');
  const ch = new Channels(path.join(d, 'channels.json'), { homeDir: d, spawn: () => { throw new Error('no spawn'); } });
  try {
    const c = ch.create(d, undefined, {});
    c.log = [{ role: 'user', text: 'hi', ts: Date.now() }]; c.title = 'hi';   // not empty: wake may start it
    let killed = 0, monitorKilled = 0;
    const proc = { pid: 424242, stdin: { end() {}, write() {}, on() {} }, stdout: { on() {} }, stderr: { on() {} }, on() {}, once(ev, fn) { this._exit = fn; } };
    c.proc = proc; c.state = 'idle'; c.accountId = 'other';
    c._monitors = [{ pid: 424243, exitCode: null }];
    ch.killTree = (p) => { if (p === proc) killed++; else monitorKilled++; };
    ch.keepAlive = () => true; ch.dueSoon = () => false;
    ch.accountEnv = () => ({ id: 'me', env: {} });
    c.turnQueue = [{ id: 'q1', text: 'queued', at: Date.now() }];
    ch._reap();
    assert.strictEqual(killed, 0, 'queued: the switch waits, the process is not ended under the queue');
    assert.deepStrictEqual(c.turnQueue.map((x) => x.text), ['queued'], 'still queued, not unsent');
    assert.ok(c.log.some((x) => x.role === 'notice' && /舊帳號/.test(x.text)), 'the delay is said in the conversation');
    c.turnQueue = [];
    ch._reap();
    assert.strictEqual(killed, 1, 'idle and nothing queued: recycled');
    assert.strictEqual(monitorKilled, 0, 'monitors are not killed by a recycle');
    assert.ok(c._monitors && c._monitors.length === 1, 'monitors still there');
    assert.ok(!c.unsent || !c.unsent.length, 'nothing became unsent');
    // wake backoff: a schedule about to fire forces it
    let started = 0; ch._start = () => { started++; c.proc = proc; };
    c.proc = null; c.wokenAt = Date.now(); c.wakeFails = 2; c.lastResultAt = 0;
    assert.strictEqual(ch.wake(c.sessionId), false, 'backoff holds an ordinary wake');
    assert.strictEqual(ch.wake(c.sessionId, Date.now(), true), true, 'a due schedule wakes anyway');
    assert.strictEqual(started, 1);
  } finally { ch.shutdown(); }
});

test('PR #60 review: a schedule every minute does not hold the old account for ever; a message sent meanwhile is no failure; a due wake is never held longer than an ordinary one', () => {
  const { Channels } = require('../lib/chat');
  const d = tmpDir('sb-recycle2-'), ch = new Channels(path.join(d, 'channels.json'), { homeDir: d, spawn: () => { throw new Error('no spawn'); } });
  const real = Date.now;
  try {
    const c = ch.create(d, undefined, {});
    c.log = [{ role: 'user', text: 'hi', ts: Date.now() }]; c.title = 'hi';
    let killed = 0, exit = null;
    const mk = () => ({ pid: 424242, exitCode: null, signalCode: null, stdin: { end() {}, write() {}, on() {} }, on() {}, once(ev, fn) { exit = fn; } });
    ch.killTree = () => { killed++; }; ch.keepAlive = () => true; ch.accountEnv = () => ({ id: 'me', env: {} });
    let oneShot = true; ch.dueSoon = (sid, onceOnly) => !onceOnly || oneShot;   // about to fire at every look
    const old = mk(); c.proc = old; c.state = 'idle'; c.accountId = 'other';
    let now = real(); Date.now = () => now;
    for (let i = 0; i < 10; i++) { now += 60000; ch._reap(); }
    assert.strictEqual(killed, 0, 'a one-shot is waited for');
    // back to its own account and away again: the five minutes start over
    ch.accountEnv = () => ({ id: 'other', env: {} }); ch._reap(); ch.accountEnv = () => ({ id: 'me', env: {} });
    oneShot = false; ch._reap();
    assert.strictEqual(killed, 0, 'a new switch, held anew');
    now += 5 * 60000; ch._reap();
    assert.strictEqual(killed, 1, 'a repeating one only for five minutes');
    // a message sent before the old process is gone started a new one
    c.proc = mk(); old.exitCode = 0; exit();
    assert.ok(!c.log.some((x) => /沒能自己重新啟動/.test(x.text || '')), 'nothing failed');
    // ended by hand a minute after a forced wake, a schedule due: started
    let started = 0; ch._start = () => { started++; };
    c.proc = null; c.lastResultAt = 0; c._forcedWakeAt = now - 60000; ch._endedByHand(c);
    assert.strictEqual(ch.wake(c.sessionId, now, true), true);
    c.wokenAt = now; c.wakeFails = 2;
    assert.strictEqual(ch.wake(c.sessionId, now + 60000, true), false, 'one that keeps ending is still not forced every minute');
    assert.strictEqual(started, 1);
  } finally { Date.now = real; ch.shutdown(); }
});

test('PR #60 review: stopped, or the board closed, between the old process and the new one', () => {
  const { Channels } = require('../lib/chat');
  const make = () => {
    const d = tmpDir('sb-recycle3-'), ch = new Channels(path.join(d, 'channels.json'), { homeDir: d, spawn: () => { throw new Error('no spawn'); } });
    const c = ch.create(d, undefined, {}), ended = []; let exit = null, started = 0;
    c.log = [{ role: 'user', text: 'hi', ts: Date.now() }]; c.title = 'hi';
    const old = { pid: 424242, exitCode: null, signalCode: null, stdin: { end() {}, write() {}, on() {} }, on() {}, once(ev, fn) { exit = fn; } }, monitor = { pid: 424243, exitCode: null };
    ch.killTree = (p) => { ended.push(p); }; ch.keepAlive = () => true; ch.dueSoon = () => false; ch.accountEnv = () => ({ id: 'me', env: {} }); ch._start = () => { started++; };
    c.proc = old; c.state = 'idle'; c.accountId = 'other'; c._monitors = [monitor];
    ch._reap();
    assert.deepStrictEqual([c.proc, c._recycling === old, ended.length], [null, true, 1], 'the old one is being ended, not gone yet');
    ended.length = 0;
    return { ch, c, old, monitor, ended, gone: () => { old.exitCode = 0; exit(); }, started: () => started };
  };
  const a = make();
  try {
    assert.strictEqual(a.ch.stop(a.c.sessionId), true);
    assert.deepStrictEqual(a.ended, [a.monitor], 'its monitors are stopped with it');
    a.gone(); assert.strictEqual(a.started(), 0, 'the old one gone: not started again');
  } finally { a.ch.shutdown(); }
  const b = make();
  b.gone(); assert.strictEqual(b.started(), 1, 'not stopped: started again');
  b.ch.shutdown();
  const e = make(); e.ch.shutdown();
  assert.ok(e.ended.includes(e.old) && e.ended.includes(e.monitor), 'the board closing ends the old one too');
  const w = make(), all = []; w.ch.endAll = (ps) => all.push(...ps); w.ch.shutdown();
  assert.ok(all.includes(w.old) && all.includes(w.monitor), '... and waits for it on Windows');
});
