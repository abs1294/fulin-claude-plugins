'use strict';
const { tmpDir, until } = require('./_tmp');
// node --test plugins/session-board/tests/codexlogin.test.js
// Signing Codex in from the board (lib/codexlogin.js, 2026-12-14): `codex login --device-auth` prints a link
// and a one-time code; the board shows both and waits for Codex to finish. A fake process stands in.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { CodexLogin, killTree } = require('../lib/codexlogin');
const { Accounts } = require('../lib/accounts');

// what codex-cli 0.153.4 printed (2026-12-14), colours and all; the code here is made up
const DEVICE_OUT = '\nWelcome to Codex [v\u001b[90m0.153.4\u001b[0m]\n\u001b[90mOpenAI\'s command-line coding agent\u001b[0m\n\n'
  + 'Follow these steps to sign in with ChatGPT using device code authorization:\n\n'
  + '1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n'
  + '2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mAB12-CD3EF\u001b[0m\n\n'
  + '\u001b[90mDevice codes are a common phishing target. Never share this code.\u001b[0m\n\n';

function fakeProc() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { write() {}, end() {} };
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
  const L = new CodexLogin(Object.assign({
    codexBin: () => 'C:/x/codex.cmd',
    spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/d', '/s', '/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }),
    spawn, platform: 'win32', onSignedIn: (id) => { signed++; ids.push(id); },
  }, o));
  return { L, calls, procs, signed: () => signed, ids };
}

test('start: runs codex login --device-auth through the spawn plan, then reads the link and the code', () => {
  const { L, calls, procs } = make();
  const r = L.start();
  assert.ok(r.ok);
  assert.strictEqual(r.job.state, 'waiting');
  assert.strictEqual(calls[0].file, 'cmd.exe');
  assert.deepStrictEqual(calls[0].args.slice(-2), ['login', '--device-auth']);
  assert.strictEqual(calls[0].opts.windowsVerbatimArguments, true, 'the plan\'s own options are kept');
  // the output comes in pieces, colours in it
  procs[0].stdout.emit('data', Buffer.from(DEVICE_OUT.slice(0, 200)));
  procs[0].stdout.emit('data', Buffer.from(DEVICE_OUT.slice(200)));
  const v = L.view(r.job.id);
  assert.strictEqual(v.url, 'https://auth.openai.com/codex/device');
  assert.strictEqual(v.code, 'AB12-CD3EF');
  assert.strictEqual(v.provider, 'codex');
  assert.ok(!/\u001b/.test(v.url + v.code), 'no colour codes left');
});

test('one sign-in at a time: a second start hands back the one waiting', () => {
  const { L, calls } = make();
  const a = L.start(), b = L.start();
  assert.strictEqual(b.job.id, a.job.id);
  assert.ok(b.already);
  assert.strictEqual(calls.length, 1);
});

test('exit 0: done, and who is told to ask Codex again', () => {
  const { L, procs, signed, ids } = make();
  const r = L.start();
  procs[0].stdout.emit('data', DEVICE_OUT);
  procs[0].emit('exit', 0);
  assert.strictEqual(L.view(r.job.id).state, 'done');
  assert.strictEqual(signed(), 1);
  assert.deepStrictEqual(ids, [r.job.id], 'told which sign-in it was');
  assert.strictEqual(L.active(), null);
});

test('a failure says Codex\'s own words, without its warning lines', () => {
  const { L, procs, signed } = make();
  const r = L.start();
  procs[0].stderr.emit('data', 'WARNING: proceeding, even though we could not update PATH: Refusing to create helper binaries under temporary dir\n');
  procs[0].stderr.emit('data', 'Error logging in with device code: device code expired\n');
  procs[0].emit('exit', 1);
  const v = L.view(r.job.id);
  assert.strictEqual(v.state, 'failed');
  assert.match(v.error, /device code expired/);
  assert.doesNotMatch(v.error, /WARNING/);
  assert.strictEqual(signed(), 0);
});

test('cancel on Windows stops the whole tree (lib/endtree.js), not only the cmd.exe wrapper', async () => {
  const { L, calls, procs } = make();
  const r = L.start();
  const c = L.cancel(r.job.id);
  assert.strictEqual(c.job.state, 'cancelled');
  await until(() => calls.length > 2);
  assert.deepStrictEqual(calls.slice(1).map((x) => x.file), ['powershell.exe', 'taskkill.exe']);
  assert.ok(/end-tree\.ps1 -Root 4242:\d+ /.test(calls[1].args.join(' ')), calls[1].args.join(' ')); assert.deepStrictEqual(calls[2].args, ['/PID', '4242', '/T', '/F']);
  assert.strictEqual(procs[0].killed, 0, 'not the plain kill that leaves codex.exe running');
  procs[0].emit('exit', 1);   // the tree going down afterwards changes nothing
  assert.strictEqual(L.view(r.job.id).state, 'cancelled');
});

test('cancel elsewhere (mac / linux): the process itself is killed', () => {
  const { L, calls, procs } = make({ platform: 'darwin', spawnPlan: (bin, args) => ({ file: bin, args, opts: {} }) });
  const r = L.start();
  L.cancel(r.job.id);
  assert.strictEqual(procs[0].killed, 1);
  assert.strictEqual(calls.length, 1, 'neither the list nor taskkill');
  assert.strictEqual(calls[0].file, 'C:/x/codex.cmd');
});

test('no Codex installed: refused in words, nothing started', () => {
  const { L, calls } = make({ codexBin: () => null });
  const r = L.start();
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /還沒裝 Codex/);
  assert.strictEqual(calls.length, 0);
});

test('spawn error (ENOENT): failed, said in words', () => {
  const { L, procs } = make();
  const r = L.start();
  const e = new Error('spawn codex ENOENT'); e.code = 'ENOENT';
  procs[0].emit('error', e);
  assert.strictEqual(L.view(r.job.id).state, 'failed');
  assert.match(L.view(r.job.id).error, /找不到 codex/);
});

test('killTree with no process does nothing', () => {
  killTree(null);
});

// the relay side: a Codex known to be signed out is not usable; not known stays usable, as before (2026-12-14)
test('accounts: Codex availability follows its sign-in when known', () => {
  const home = tmpDir('session-board-cxlogin-'), data = path.join(home, '.claude', 'session-board');
  let signedIn = null;
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, codexInstalled: () => true, codexSignedIn: () => signedIn });
  const item = { id: 'codex', provider: 'codex', enabled: true };
  assert.strictEqual(acc.availability(item).usable, true, 'not known: usable');
  signedIn = true;
  assert.strictEqual(acc.availability(item).usable, true);
  signedIn = false;
  const av = acc.availability(item);
  assert.strictEqual(av.usable, false);
  assert.strictEqual(av.status, '未登入');
  assert.strictEqual(av.installed, true, 'installed, so the page does not say to install it');
  // not installed wins: the sign-in is not even asked
  const acc2 = new Accounts(path.join(data, 'accounts2.json'), { homeDir: home, dataDir: data, codexInstalled: () => false, codexSignedIn: () => { throw new Error('asked'); } });
  assert.strictEqual(acc2.availability(item).status, '未安裝');
});

test('accounts: switching to a signed-out Codex says to sign in, not to install', () => {
  const home = tmpDir('session-board-cxlogin-'), data = path.join(home, '.claude', 'session-board');
  let signedIn = false;
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, codexInstalled: () => true, codexSignedIn: () => signedIn });
  // signed out: not added by hand - adding it is signing it in (2026-12-26)
  const no = acc.setQueue(acc.state.queue.concat([{ provider: 'codex', enabled: true }]));
  assert.ok(!no.ok && /Codex 還沒登入：.*按「登入並加入」/.test(no.error), JSON.stringify(no));
  assert.ok(!acc.state.queue.some((x) => x.provider === 'codex'), 'nothing added');
  signedIn = true;   // (signed in when added; signed out since)
  const r0 = acc.setQueue(acc.state.queue.concat([{ provider: 'codex', enabled: true }]));
  assert.ok(r0.ok, r0.error);
  signedIn = false;
  const cx = acc.state.queue.find((x) => x.provider === 'codex');
  const r = acc.switchItem(cx.id);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Codex 還沒登入/);
  assert.strictEqual(acc.nextItem(), null, 'not relayed to either');
});

// the board stopping: what it started is gone even though it exits at once (2026-12-15: a taskkill only started was not)
test('a sign-in waiting ends with the board, which exits right after (Codex, and Claude as a .cmd)', { skip: process.platform !== 'win32' && 'a .cmd is Windows only' }, async () => {
  const fs = require('fs'), { spawnSync } = require('child_process');
  const dir = tmpDir('session-board-stop-');
  fs.writeFileSync(path.join(dir, 'fake.js'), "require('fs').writeFileSync(process.env.PIDFILE, String(process.pid)); setInterval(() => {}, 1000);");
  const bin = path.join(dir, 'fake.cmd'); fs.writeFileSync(bin, '@echo off\r\n"' + process.execPath + '" "%~dp0fake.js" %*\r\n');
  const lib = JSON.stringify(path.join(__dirname, '..', 'lib') + path.sep);
  fs.writeFileSync(path.join(dir, 'board.js'), `const fs = require('fs'), path = require('path'), lib = ${lib};
    const Codex = require(lib + 'codex'), { CodexLogin } = require(lib + 'codexlogin'), { AccountLogin } = require(lib + 'acctlogin'), { Accounts } = require(lib + 'accounts');
    const bin = path.join(__dirname, 'fake.cmd'), plan = (b, a) => Codex.spawnPlan(b, a), home = path.join(__dirname, 'home');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const acc = new Accounts(path.join(home, 'accounts.json'), { homeDir: home, dataDir: path.join(home, 'd') });
    const L = process.argv[2] === 'codex' ? new CodexLogin({ codexBin: () => bin, spawnPlan: plan }) : new AccountLogin({ accounts: acc, bin, plan, env: () => process.env });
    const id = L.start({}).job.id, t = setInterval(() => { if (!fs.existsSync(process.env.PIDFILE) || !fs.readFileSync(process.env.PIDFILE, 'utf8')) return; clearInterval(t); L.cancel(id, true); process.exit(0); }, 50);`);
  for (const which of ['codex', 'claude']) {
    const pidFile = path.join(dir, which + '.pid');
    const r = spawnSync(process.execPath, [path.join(dir, 'board.js'), which], { env: Object.assign({}, process.env, { PIDFILE: pidFile }), timeout: 30000, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true; try { process.kill(pid, 0); } catch (e) { alive = false; }
    if (alive) { try { process.kill(pid); } catch (e) {} }
    assert.strictEqual(alive, false, which + ': still running after the board went');
  }
});

test('Codex is started as it always was: its input a pipe left open, in the board\'s own environment unless one is handed in (the sign-in is shared with Copilot - lib/copilotlogin.js)', () => {
  const a = make();
  a.L.start();
  assert.deepStrictEqual(a.calls[0].opts.stdio, ['pipe', 'pipe', 'pipe']);
  assert.ok(!('env' in a.calls[0].opts), 'no env named: the board\'s own');
  assert.ok(!a.calls[0].opts.detached);
  const b = make({ env: () => ({ PATH: 'p', CODEX_HOME: 'C:/made-up/codex' }) });
  b.L.start();
  assert.deepStrictEqual(b.calls[0].opts.env, { PATH: 'p', CODEX_HOME: 'C:/made-up/codex' }, 'the one handed in (server.js cliEnv: what its conversations start with)');
});

test('what Codex prints is read without the escapes of the colours\' kind that are not colours (ESC [ ... and a letter: the cursor, clearing a line)', () => {
  const { L, procs } = make();
  const r = L.start();
  // the link and the code, each with one of them right behind it
  procs[0].stdout.emit('data', 'Open this link in your browser\n\u001b[2Khttps://auth.openai.com/codex/device\u001b[K\n\nEnter this one-time code (expires in 15 minutes)\n\u001b[2K   AB12-CD3EF\u001b[K\n');
  assert.deepStrictEqual([L.view(r.job.id).url, L.view(r.job.id).code], ['https://auth.openai.com/codex/device', 'AB12-CD3EF']);
  // and the line given as the reason
  procs[0].stderr.emit('data', '\u001b[?25l\u001b[2K\u001b[1;31mError logging in with device code: device code expired\u001b[0m\u001b[?25h\n');
  procs[0].emit('exit', 1);
  assert.strictEqual(L.view(r.job.id).error, 'Codex 沒登入成功：Error logging in with device code: device code expired');
});
