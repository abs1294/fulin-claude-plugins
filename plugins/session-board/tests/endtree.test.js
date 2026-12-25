'use strict';
const { tmpDir, until } = require('./_tmp');
// lib/endtree.js: a process and everything it started, ended on Windows (2026-12-25: Windows called taskkill's own question off, and a
// sign-in ran on).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const { endNow, endSoon, noted, together } = require('../lib/endtree');

const win = { skip: process.platform !== 'win32' && 'Windows only' };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const idle = 'setInterval(() => {}, 1000)';
const roots = []; test.after(() => { for (const p of roots) { try { p.kill(); } catch (e) {} } });   // (what they started goes with them)
const run = (code, stdio) => { const p = noted(spawn)(process.execPath, ['-e', code], { windowsHide: true, stdio }); roots.push(p); return p; };
const pair = async () => { const p = run(`console.log(require('child_process').spawn(process.execPath, ['-e', '${idle}'], { windowsHide: true, stdio: 'ignore' }).pid); ${idle}`, 'pipe'); const child = Number(await new Promise((r) => p.stdout.once('data', r))); assert.ok(alive(child), 'started: ' + child); return [p, child]; };

test('waited for: several at once, without taskkill; one not theirs is left', win, async () => {
  const other = run(idle, 'ignore'), [a, a1] = await pair(), [b, b1] = await pair(), asked = [];
  endNow([a, b], (cmd, args, o) => { const r = spawnSync(cmd, args, Object.assign({}, o, { stdio: 'pipe', encoding: 'utf8' })); asked.push(cmd + ' ' + r.status + r.stderr); return r; });
  assert.deepStrictEqual(asked, ['powershell.exe 0']);
  assert.deepStrictEqual([a1, b1].filter(alive), [], 'what they started still runs'); assert.ok(alive(other.pid), 'one they did not start');
});

test('not waited for: ended as well, said once; taskkill where the list did not work', win, async () => {
  for (const works of [true, false]) {
    const [p, child] = await pair(), asked = []; let said = 0;
    await new Promise((r) => endSoon(p, (cmd, args, o) => { asked.push(cmd); return cmd === 'taskkill.exe' || works ? spawn(cmd, args, o) : spawn(process.execPath, ['-e', 'process.exit(1)'], { windowsHide: true }); }, () => { said++; r(); }));
    assert.deepStrictEqual(asked, works ? ['powershell.exe'] : ['powershell.exe', 'taskkill.exe']); assert.strictEqual(said, 1);
    if (works) assert.ok(!alive(child), 'what it started still runs');   // (taskkill may miss it: that is why it is second)
  }
});

test('a number that is another\'s by now is not ended, with either', win, async () => {
  const [p, child] = await pair();
  const script = path.join(__dirname, '..', 'scripts', 'end-tree.ps1');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', String(p.pid), '-By', String(Date.now() - 60000)], { windowsHide: true, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr); assert.ok(alive(p.pid) && alive(child), 'it began after the one meant was to be ended');
  // the one meant left before it was asked for, another got the number at once: that one and what it started are left (review 2026-12-25)
  const now = Date.now(), r3 = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', p.pid + ':' + (p._since - 60000) + ':' + p._since, '-By', String(now)], { windowsHide: true, encoding: 'utf8' });
  assert.strictEqual(r3.status, 0, r3.stderr); assert.ok(alive(p.pid) && alive(child), 'another has the number by now');
  const calls = []; const left = { pid: 4242, exitCode: 0, _since: 5, _left: 9 }, no = (cmd, args) => { calls.push(cmd + ' ' + args[args.indexOf('-Root') + 1]); return { status: 1 }; };
  endNow([left, { pid: 4243, exitCode: 0 }], no); assert.deepStrictEqual(calls, ['powershell.exe 4242:5:9'], 'said to have left; one not known when it ran is not asked for; no taskkill on either');
  // it ended by itself while the list was asked for: its number is not handed to taskkill
  const gone = { pid: 4242, exitCode: null }, asked = []; let said = 0;
  endSoon(gone, (cmd) => { asked.push(cmd); const k = new EventEmitter(); setImmediate(() => { gone.exitCode = 0; k.emit('exit', 1); }); return k; }, () => { said++; });
  await until(() => said); assert.deepStrictEqual(asked, ['powershell.exe']); assert.strictEqual(said, 1);
});

// (review 2026-12-25: its input closed first, it left before the list was there, and what it started ran on)
test('it left by itself before the list was taken: what it started is ended all the same, by when it ran', win, async () => {
  const script = path.join(__dirname, '..', 'scripts', 'end-tree.ps1');
  // detached: else what it started goes with it
  const code = `const c = require('child_process').spawn(process.execPath, ['-e', '${idle}'], { windowsHide: true, detached: true, stdio: 'ignore' }); console.log(c.pid); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));`;
  const start = async () => { const p = noted(spawn)(process.execPath, ['-e', code], { windowsHide: true, stdio: 'pipe' }); roots.push(p); const child = Number(await new Promise((r) => p.stdout.once('data', r))); await new Promise((r) => setTimeout(r, 100)); return [p, child]; };
  const kids = [];
  try {
    // as a conversation set to another model: input closed, then ended - it is gone well before the list
    const [p, child] = await start(); kids.push(child); const out = new Promise((r) => p.once('exit', r)); p.stdin.end();
    const slow = (cmd, args, o) => spawn(process.execPath, ['-e', `setTimeout(() => process.exit(require('child_process').spawnSync(process.argv[1], process.argv.slice(2), { windowsHide: true }).status), 800)`, cmd, ...args], o);
    await new Promise((r) => endSoon(p, slow, r)); await out;
    assert.ok(!alive(child), 'what it started still runs');
    // the same number, begun when it did not run: another's
    const [q, other] = await start(); kids.push(other); const gone = new Promise((r) => q.once('exit', r)), by = Date.now(); q.stdin.end(); await gone; await new Promise((r) => setTimeout(r, 200));
    const ask = (root, till) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', root, '-By', String(till)], { windowsHide: true, encoding: 'utf8' });
    for (const [root, till, what] of [[q.pid + ':' + by, by + 5000, 'begun before it'], [q.pid + ':' + (q._since - 60000), q._since - 30000, 'begun after it'], [String(q.pid), by, 'not known when it ran']]) {
      const r = ask(root, till); assert.strictEqual(r.status, 0, r.stderr); assert.ok(alive(other), what);
    }
    assert.ok(q._left >= by, 'when it left is kept'); endNow(q); assert.ok(!alive(other), 'its own, asked for once it had left');
  } finally { for (const k of kids) { try { process.kill(k); } catch (e) {} } }
});

// (review 2026-12-25: begun while spawn was still at it, the number may have been another's a moment before - what that one started is not ours)
test('when it was begun: once spawn is back, not when it was asked', () => {
  let back = 0; const p = noted(() => { const t = Date.now() + 30; while (Date.now() < t); back = Date.now(); return new EventEmitter(); })();
  assert.ok(p._since >= back); assert.strictEqual(p._left, undefined); p.emit('exit', 0); assert.ok(p._left >= p._since);
});

test('neither can be started: said all the same, nothing thrown', () => {
  let said = 0; endSoon({ pid: 4242, exitCode: null }, () => { throw new Error('no'); }, () => { said++; }); assert.strictEqual(said, 1);
  endNow([{ pid: 4242 }], () => { throw new Error('no'); }); const none = []; endNow([undefined, {}], (cmd) => { none.push(cmd); return { status: 0 }; }); assert.deepStrictEqual(none, [], 'asked for nothing');
});

// (measured 2026-12-25: 5 of 5 ran on - the end was only begun, and the board exited)
test('the board closing: what a conversation and its monitor run is gone, though it does not leave when its input closes', win, () => {
  const dir = tmpDir('session-board-endall-'), lib = JSON.stringify(path.join(__dirname, '..', 'lib') + path.sep);
  fs.writeFileSync(path.join(dir, 'fake.js'), "require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);");
  fs.writeFileSync(path.join(dir, 'fake.cmd'), '@echo off\r\n"' + process.execPath + '" "%~dp0fake.js" %1\r\n');
  fs.writeFileSync(path.join(dir, 'board.js'), `const fs = require('fs'), path = require('path'), { spawn } = require('child_process'), { Channels } = require(${lib} + 'chat');
    const start = (n) => spawn('cmd.exe', ['/d', '/s', '/c', '""' + path.join(__dirname, 'fake.cmd') + '" "' + path.join(__dirname, n) + '""'], { windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const ch = new Channels(path.join(__dirname, 'c.json'), { transcriptOf: () => null }), files = ['proc', 'monitor'];
    ch.map.set('x', { sessionId: 'x', proc: start('proc'), _monitors: [start('monitor')] });
    const there = (n) => { try { return !!fs.readFileSync(path.join(__dirname, n), 'utf8'); } catch (e) { return false; } };
    const t = setInterval(() => { if (!files.every(there)) return; clearInterval(t); ch.shutdown(); process.exit(0); }, 50);`);
  const r = spawnSync(process.execPath, [path.join(dir, 'board.js')], { env: Object.assign({}, process.env, { USERPROFILE: dir, HOME: dir }), timeout: 30000, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const left = ['proc', 'monitor'].filter((n) => { const pid = Number(fs.readFileSync(path.join(dir, n), 'utf8')); if (!alive(pid)) return false; process.kill(pid); return true; });
  assert.deepStrictEqual(left, [], 'still running after the board went');
});

// (0.104.2: what one started after the list was taken was not on it, and ran on)
test('what it starts while it is being ended is ended as well', win, async () => {
  const f = path.join(tmpDir('session-board-late-'), 'pids');
  const p = run(`const fs = require('fs'), { spawn } = require('child_process'); for (let i = 0; i < 80; i++) { const c = spawn('ping.exe', ['-n', '40', '127.0.0.1'], { windowsHide: true, detached: true, stdio: 'ignore' }); fs.appendFileSync(${JSON.stringify(f)}, c.pid + '\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } ${idle}`, 'ignore');
  const pids = () => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number); } catch (e) { return []; } };
  await until(() => pids().length > 1);
  try { endNow(p); assert.ok(pids().length > 1); assert.deepStrictEqual(pids().filter(alive), [], 'of ' + pids().length); }
  finally { for (const k of pids()) { try { process.kill(k); } catch (e) {} } }
});

test('the board closing: all of it in one go, with what was only just being ended', win, async () => {
  const [a, a1] = await pair(), [b, b1] = await pair(), [c, c1] = await pair(), asked = []; let said = 0;
  endSoon(c, noted(spawn), () => { said++; });
  together(() => { endNow(a); endNow([b]); assert.ok(alive(a1), 'gathered first'); }, (cmd, args, o) => { asked.push(cmd + ' ' + args[args.indexOf('-Root') + 1].split(',').length); return spawnSync(cmd, args, o); });
  assert.deepStrictEqual(asked, ['powershell.exe 3']); assert.deepStrictEqual([a1, b1, c1].filter(alive), []);
  await until(() => said); assert.strictEqual(said, 1);
  const none = []; together(() => {}, (cmd) => { none.push(cmd); return { status: 0 }; }); assert.deepStrictEqual(none, [], 'nothing to end');   // (one that throws is caught: counted)
  // known by its number alone (left by an earlier board): being ended, it is not taken along - the number may be another's by then
  const [d, d1] = await pair(); let over = 0; endSoon({ pid: d.pid }, noted(spawn), () => { over++; });
  together(() => {}, (cmd) => { none.push(cmd); return { status: 0 }; }); assert.deepStrictEqual(none, [], 'its number may be another\'s');
  await until(() => over); assert.ok(!alive(d1));
});

test('neither way worked: said in the log, which', () => {
  const log = [], was = console.error; console.error = (x) => log.push(x);
  try { endNow([{ pid: 4242 }], () => ({ status: 1 })); endNow([{ pid: 4243 }], (cmd) => ({ status: cmd === 'taskkill.exe' ? 0 : 1 })); } finally { console.error = was; }
  assert.strictEqual(log.length, 1); assert.match(log[0], /could not make sure .*: 4242$/);
});
