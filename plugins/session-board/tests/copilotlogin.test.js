'use strict';
const { until } = require('./_tmp');
// node --test plugins/session-board/tests/copilotlogin.test.js
// Signing Copilot in from the board (lib/copilotlogin.js, 2026-12-27): `copilot login --device-code` prints a link
// and a one-time code; the board shows both and waits for Copilot to finish. A fake process stands in.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { CopilotLogin, LOGIN_MS } = require('../lib/copilotlogin');

// what GitHub Copilot CLI 1.0.129 printed with no terminal (2026-12-27); the code here is made up
const DEVICE_OUT = 'To authenticate, visit https://github.com/login/device and enter code AB12-CD34\n';
const WAIT_OUT = 'Waiting for authorization...\n';

function fakeProc() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { write() {}, end() {}, on() {} };
  p.pid = 4242; p.killed = 0; p.kill = () => { p.killed++; };
  return p;
}
function make(o = {}) {
  const calls = [], procs = [];
  const spawn = (file, args, opts) => {
    calls.push({ file, args, opts });
    if (file === 'powershell.exe' || file === 'taskkill.exe') { const k = new EventEmitter(); setImmediate(() => k.emit('exit', 1)); return k; }
    const p = fakeProc(); procs.push(p); return p;
  };
  let signed = 0; const ids = [];
  const L = new CopilotLogin(Object.assign({
    copilotBin: () => 'C:/x/copilot.cmd',
    spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/d', '/s', '/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }),
    spawn, platform: 'win32', env: () => ({ PATH: 'p', COPILOT_GH_HOST: 'ghe.example.test' }), onSignedIn: (id) => { signed++; ids.push(id); },
  }, o));
  return { L, calls, procs, signed: () => signed, ids };
}

test('start: runs copilot login --device-code through the spawn plan, then reads the link and the code', () => {
  const { L, calls, procs } = make();
  const r = L.start();
  assert.ok(r.ok);
  assert.strictEqual(r.job.state, 'waiting');
  assert.strictEqual(r.job.provider, 'copilot');
  assert.strictEqual(calls[0].file, 'cmd.exe');
  assert.deepStrictEqual(calls[0].args.slice(-2), ['login', '--device-code'], 'the device code, not the browser sign-in a phone cannot reach');
  assert.strictEqual(calls[0].opts.windowsVerbatimArguments, true, 'the plan\'s own options are kept');
  assert.strictEqual(calls[0].opts.env.COPILOT_GH_HOST, 'ghe.example.test', 'in the board\'s environment: another GitHub host set there is the one signed in to');
  assert.strictEqual(calls[0].opts.env.NO_COLOR, '1');
  assert.strictEqual(L.view(r.job.id).code, '', 'no code yet');
  // the line comes in pieces
  procs[0].stdout.emit('data', Buffer.from(DEVICE_OUT.slice(0, 40)));
  assert.strictEqual(L.view(r.job.id).url, '', 'half a link is not a link');
  procs[0].stdout.emit('data', Buffer.from(DEVICE_OUT.slice(40)));
  procs[0].stdout.emit('data', Buffer.from(WAIT_OUT));
  const v = L.view(r.job.id);
  assert.strictEqual(v.url, 'https://github.com/login/device');
  assert.strictEqual(v.code, 'AB12-CD34');
  assert.strictEqual(v.state, 'waiting');
  assert.deepStrictEqual(Object.keys(v).sort(), ['code', 'error', 'id', 'provider', 'state', 'url'], 'what Copilot printed is not handed to the page whole');
});

test('another GitHub host: its own /login/device page is the link; colour codes are taken out', () => {
  const { L, procs } = make();
  const r = L.start();
  procs[0].stderr.emit('data', '\u001b[1mTo authenticate, visit \u001b[94mhttps://ghe.example.test/login/device\u001b[0m and enter code \u001b[1mZ9Y8-X7W6\u001b[0m\n');
  const v = L.view(r.job.id);
  assert.strictEqual(v.url, 'https://ghe.example.test/login/device');
  assert.strictEqual(v.code, 'Z9Y8-X7W6');
  assert.ok(!/\u001b/.test(v.url + v.code));
});

test('one sign-in at a time: a second start hands back the one waiting', () => {
  const { L, calls } = make();
  const a = L.start(), b = L.start();
  assert.strictEqual(b.job.id, a.job.id);
  assert.ok(b.already);
  assert.strictEqual(calls.length, 1);
});

test('exit 0: done, and the board is told which sign-in it was (it then asks Copilot whether it is signed in)', () => {
  const { L, procs, signed, ids } = make();
  const r = L.start();
  procs[0].stdout.emit('data', DEVICE_OUT + WAIT_OUT);
  procs[0].emit('exit', 0);
  assert.strictEqual(L.view(r.job.id).state, 'done');
  assert.strictEqual(signed(), 1);
  assert.deepStrictEqual(ids, [r.job.id]);
  assert.strictEqual(L.active(), null);
});

test('a failure says Copilot\'s own words - not the line that gave the code', () => {
  const { L, procs, signed } = make();
  let r = L.start();
  procs[0].stdout.emit('data', DEVICE_OUT + WAIT_OUT);
  procs[0].stderr.emit('data', 'Error: the device code expired before it was authorized\n');
  procs[0].emit('exit', 1);
  let v = L.view(r.job.id);
  assert.strictEqual(v.state, 'failed');
  assert.match(v.error, /^Copilot 沒登入成功：Error: the device code expired/);
  assert.doesNotMatch(v.error, /AB12-CD34|To authenticate/, 'the one-time code is not repeated in the reason');
  assert.strictEqual(signed(), 0);
  // nowhere to keep the sign-in and no terminal to ask in (copilot login --help): it ends with status 1, its last line is the reason
  r = L.start();
  procs[1].stdout.emit('data', DEVICE_OUT + WAIT_OUT + 'No system keychain is available to store the token\n');
  procs[1].emit('exit', 1);
  assert.match(L.view(r.job.id).error, /No system keychain is available/);
  // it said nothing at all
  r = L.start();
  procs[2].emit('exit', 1);
  assert.strictEqual(L.view(r.job.id).error, 'Copilot 沒登入成功');
  r = L.start();
  procs[3].stdout.emit('data', DEVICE_OUT + WAIT_OUT);
  procs[3].emit('exit', 1);
  assert.strictEqual(L.view(r.job.id).error, 'Copilot 沒登入成功', 'only the lines that gave the code: no reason is made of them');
});

test('the code\'s life is up: stopped, and said', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { L, calls } = make();
  const r = L.start();
  t.mock.timers.tick(LOGIN_MS - 1);
  assert.strictEqual(L.view(r.job.id).state, 'waiting');
  t.mock.timers.tick(2);
  assert.strictEqual(L.view(r.job.id).state, 'failed');
  assert.match(L.view(r.job.id).error, /代碼過期了（15 分鐘）/);
  // and it is stopped, the whole tree (on Windows: looked up, then taskkill - lib/endtree.js), not left to wait
  t.mock.timers.reset();
  await until(() => calls.length > 2);
  assert.deepStrictEqual(calls.slice(1).map((x) => x.file), ['powershell.exe', 'taskkill.exe']);
});

test('cancel on Windows stops the whole tree (lib/endtree.js), not only the cmd.exe wrapper', async () => {
  const { L, calls, procs } = make();
  const r = L.start();
  const c = L.cancel(r.job.id);
  assert.strictEqual(c.job.state, 'cancelled');
  await until(() => calls.length > 2);
  assert.deepStrictEqual(calls.slice(1).map((x) => x.file), ['powershell.exe', 'taskkill.exe']);
  assert.strictEqual(procs[0].killed, 0, 'not the plain kill that leaves the program under the wrapper running');
  procs[0].emit('exit', 1);   // the tree going down afterwards changes nothing
  assert.strictEqual(L.view(r.job.id).state, 'cancelled');
  assert.strictEqual(L.cancel('nope').ok, false);
});

test('cancel elsewhere (mac / linux): the process itself is killed; a made-up process is never ended by number', () => {
  const { L, calls, procs } = make({ platform: 'darwin', spawnPlan: (bin, args) => ({ file: bin, args, opts: {} }) });
  const r = L.start();
  assert.ok(!calls[0].opts.detached, 'a test\'s spawn: no group of its own');
  L.cancel(r.job.id);
  assert.strictEqual(procs[0].killed, 1);
  assert.strictEqual(calls.length, 1, 'neither the list nor taskkill');
  assert.strictEqual(calls[0].file, 'C:/x/copilot.cmd');
});

test('no Copilot installed: refused in words, nothing started; a spawn error is said in words', () => {
  const none = make({ copilotBin: () => null });
  const r = none.L.start();
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /還沒裝 Copilot/);
  assert.strictEqual(none.calls.length, 0);
  const { L, procs } = make();
  const s = L.start();
  const e = new Error('spawn copilot ENOENT'); e.code = 'ENOENT';
  procs[0].emit('error', e);
  assert.strictEqual(L.view(s.job.id).state, 'failed');
  assert.match(L.view(s.job.id).error, /找不到 copilot/);
  const thrown = make({ spawn: () => { throw new Error('boom'); } });
  const t2 = thrown.L.start();
  assert.strictEqual(t2.job.state, 'failed');
  assert.match(t2.job.error, /開不了 Copilot 登入：boom/);
});

test('it is given no input to wait on, and is started in a group of its own where that is how it is ended with what it started', () => {
  const win = make();
  win.L.start();
  assert.deepStrictEqual(win.calls[0].opts.stdio, ['ignore', 'pipe', 'pipe'], 'a question asked in a terminal gets no answer here: it ends, not waits out the code\'s life');
  // (a real spawn off Windows: the group is asked for - lib/codexlogin.js grouped)
  const real = (file, args, opts) => { real.opts = opts; const p = fakeProc(); return p; }; real._real = true;
  const mac = new CopilotLogin({ copilotBin: () => '/usr/local/bin/copilot', spawn: real, platform: 'darwin' });
  mac.start();
  assert.strictEqual(real.opts.detached, true);
  assert.strictEqual(real.opts.env.NO_COLOR, '1', 'with no env handed in: the board\'s own, and no colours');
});
