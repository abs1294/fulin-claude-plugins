'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const K = require('../lib/keep');
const autostart = require('../lib/autostart');
const config = require('../lib/config');

const tmp = () => tmpDir('sb-keep-');
const A = { sessionId: 'aaaaaaaa-0000-0000-0000-000000000001', cwd: 'C:\\w\\a', title: 'A', pid: 11 };
const B = { sessionId: 'bbbbbbbb-0000-0000-0000-000000000002', cwd: 'C:\\w\\b', title: 'B', pid: 22 };
const GRACE = 90000;

test('a session closed while the board keeps running stops being kept', () => {
  const dir = tmp(), file = path.join(dir, 'keep.json');
  const k = new K.Keeper(file);
  k.observe([A, B], 1000);
  assert.strictEqual(k.isKept(A.sessionId), true);
  k.observe([B], 2000);                       // A is gone
  assert.strictEqual(k.isKept(A.sessionId), true, 'not decided yet: the machine may be going down');
  k.observe([B], 2000 + GRACE);               // the board is still here a grace period later
  assert.strictEqual(k.isKept(A.sessionId), false);
  assert.deepStrictEqual(k.recentlyClosed().map((x) => x.title), ['A']);
  // After a restart it is not offered for restoring.
  const next = new K.Keeper(file);
  next.observe([B], 500000);
  assert.deepStrictEqual(next.restorable(), []);
  assert.deepStrictEqual(next.recentlyClosed().map((x) => x.title), ['A']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sessions that were open when the board stopped are offered after a restart', () => {
  const dir = tmp(), file = path.join(dir, 'keep.json');
  const k = new K.Keeper(file);
  k.observe([A, B], 1000);
  k.setCommand(A.sessionId, 'claude -c --dangerously-skip-permissions --append-system-prompt "use; this & that"');
  // Shutdown: the terminals go a few seconds before the board does.
  k.observe([], 5000);
  k.observe([], 9000);
  // ... the board is gone. Next start:
  const next = new K.Keeper(file);
  assert.deepStrictEqual(next.restorable(), []);                                 // before its first look it offers nothing: it cannot yet tell open from not open
  next.observe([], 900000);
  const r = next.restorable();
  assert.deepStrictEqual(r.map((x) => x.title).sort(), ['A', 'B']);
  assert.strictEqual(r.find((x) => x.title === 'A').command, 'claude --dangerously-skip-permissions --append-system-prompt "use; this & that"');
  assert.strictEqual(r.find((x) => x.title === 'B').command, 'claude');
  // Still offered however long the board then runs: it never saw them alive, so it cannot call them "closed".
  next.observe([], 900000 + 10 * GRACE);
  assert.strictEqual(next.restorable().length, 2);
  // One comes back (restored): no longer offered. The other is dismissed.
  next.markRestoring(A.sessionId);
  assert.deepStrictEqual(next.restorable().map((x) => x.title), ['B']);
  assert.strictEqual(next.forget([B.sessionId]), 1);
  assert.deepStrictEqual(next.restorable(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the switch: off stays off while the session is open, and on brings a closed one back', () => {
  const dir = tmp(), file = path.join(dir, 'keep.json');
  const k = new K.Keeper(file);
  k.observe([A], 1000);
  assert.strictEqual(k.setKeep(A.sessionId, false), true);
  k.observe([A], 2000);
  assert.strictEqual(k.isKept(A.sessionId), false, 'observing an open session does not undo the user\'s choice');
  const next = new K.Keeper(file);
  assert.deepStrictEqual(next.restorable(), [], 'switched off: not restored');
  k.setKeep(A.sessionId, true);
  assert.strictEqual(k.isKept(A.sessionId), true);
  assert.strictEqual(k.setKeep('nope', true), false);
  // Closed, then opened again by hand: kept again, by the default rule.
  k.observe([], 3000); k.observe([], 3000 + GRACE);
  assert.strictEqual(k.isKept(A.sessionId), false);
  k.observe([A], 3000 + GRACE + 1000);
  assert.strictEqual(k.isKept(A.sessionId), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('observe asks for the command line only of sessions it has none for', () => {
  const dir = tmp();
  const k = new K.Keeper(path.join(dir, 'keep.json'));
  assert.deepStrictEqual(k.observe([A, B], 1000).map((n) => n.pid), [11, 22]);
  k.setCommand(A.sessionId, 'C:\\bin\\claude.exe --resume ' + A.sessionId + ' --model opus');
  assert.deepStrictEqual(k.observe([A, B], 2000).map((n) => n.pid), [22]);
  assert.strictEqual(k.get(A.sessionId).command, 'C:\\bin\\claude.exe --model opus');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('withName: the fixed name in place of the one it was started with, everything else as it was', () => {
  assert.strictEqual(K.withName('claude --model opus', 'S1-x'), 'claude --model opus --name S1-x');
  const known = new Set(['S1-x', 'S2-y', 'old name']);
  assert.strictEqual(K.withName('claude -n "old name" --model opus', 'S1-x', known), 'claude --model opus --name S1-x');
  assert.strictEqual(K.withName('claude --name=S2-y --x', 'S1-x', known), 'claude --x --name S1-x');
  assert.strictEqual(K.withName('claude --name S2-y --x', '', known), 'claude --x', 'another session\'s: not carried over to one without a name');
  assert.strictEqual(K.withName('claude --name mine', '', known), 'claude --name mine', 'your own: as typed');
  assert.strictEqual(K.withName('claude --append-system-prompt 用 -n 選項 做', 'S1-x', known), 'claude --append-system-prompt 用 -n 選項 做 --name S1-x', 'a Mac\'s ps gives no quotes');
  assert.strictEqual(K.withName('node cli.js', 'S1-x', known), 'claude --name S1-x', 'not claude: what the launchers fall back to, with the name');
  assert.strictEqual(K.withName('claude --append-system-prompt "a -n b"', 'S1-x'), 'claude --append-system-prompt "a -n b" --name S1-x');
  assert.strictEqual(K.withName(K.withName('claude', 'S1-x', known), 'S1-x', known), 'claude --name S1-x', 'kept and restored again: once');
  assert.strictEqual(K.withName('', 'S1-x'), 'claude --name S1-x');
  assert.ok(K.launcherText('claude --name 合作1-x', '11111111-2222-3333-4444-555555555555', true).includes('claude --name 合作1-x --resume'));
});

test('launchCommand drops what chose the conversation and keeps everything else as typed', () => {
  assert.strictEqual(K.launchCommand('claude -c --x'), 'claude --x');
  assert.strictEqual(K.launchCommand('claude --resume'), 'claude');
  assert.strictEqual(K.launchCommand('claude -r abc --session-id=zz --fork-session --append-system-prompt "a  b -c"'), 'claude --append-system-prompt "a  b -c"');
  assert.strictEqual(K.launchCommand('"C:\\Program Files\\c\\claude.exe" --continue'), '"C:\\Program Files\\c\\claude.exe"');
  assert.strictEqual(K.launchCommand(''), 'claude');
});

test('the launcher file: one safe line, and never a program other than claude', () => {
  const sid = A.sessionId;
  assert.strictEqual(K.batchLine('claude --p "100% a & b" x&y\nz'), 'claude --p "100%% a & b" x^&y z');
  assert.match(K.launcherText('claude --p "q"', sid, true), /^@echo off\r\nchcp 65001 >nul\r\nclaude --p "q" --resume aaaaaaaa-0000-0000-0000-000000000001\r\n$/);
  assert.match(K.launcherText('calc.exe --p', sid, false), /\r\nclaude --session-id aaaaaaaa/);
  assert.throws(() => K.writeLauncher(os.tmpdir(), '..\\evil', 'claude', true));
});

test('cleanEnv removes the "inside a session" variables and nothing else', () => {
  const out = K.cleanEnv({ PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_PID: '1', CLAUDE_JOB_DIR: 'd', CLAUDE_CODE_NO_FLICKER: '1', CLAUDE_CODE_GIT_BASH_PATH: 'g', ANTHROPIC_API_KEY: 'k' });
  assert.deepStrictEqual(Object.keys(out).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_NO_FLICKER', 'PATH']);
});

test('autostart writes and removes one file in the given startup folder', () => {
  const dir = tmp(), data = tmp();   // (data: where the launcher it runs is kept - lib/launcher.js, tests/launcher.test.js)
  const launcher = path.join(data, 'launcher.js');
  assert.strictEqual(autostart.isOn(dir), false);
  const r = autostart.set(true, 'C:\\p q\\start.js', dir, 'C:\\node\\node.exe', data);
  assert.strictEqual(r.on, true);
  const text = fs.readFileSync(path.join(dir, autostart.NAME), 'utf16le');
  assert.strictEqual(text, '\ufeffCreateObject("WScript.Shell").Run """C:\\node\\node.exe"" ""' + launcher + '"" login", 0, False\r\n');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data, 'launcher.json'), 'utf8')).startJs, 'C:\\p q\\start.js');
  assert.strictEqual(autostart.refresh('C:\\new\\start.js', dir, data).on, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data, 'launcher.json'), 'utf8')).startJs, 'C:\\new\\start.js', 'the start.js to run is the new one');
  assert.ok(fs.readFileSync(path.join(dir, autostart.NAME), 'utf16le').includes(launcher));
  assert.strictEqual(autostart.set(false, 'x', dir).on, false);
  assert.strictEqual(autostart.refresh('x', dir).on, false);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true });
});

test('config keeps autoRestore as a strict on/off', () => {
  const dir = tmp(), file = path.join(dir, 'board.db');
  assert.strictEqual(config.load(file, path.join(dir, 'none.json')).autoRestore, false);
  assert.strictEqual(config.save({ autoRestore: 'yes' }, file).ok, false);
  assert.strictEqual(config.save({ autoRestore: true }, file).config.autoRestore, true);
  assert.strictEqual(config.save({ pickerStartDir: '' }, file).config.autoRestore, true, 'saving another setting leaves it alone');
  assert.strictEqual(config.save({ autoRestore: false }, file).config.autoRestore, false);
  require('../lib/db').close(file);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a command line that already carries a fixed name of the board: it is taken out, not given a second one', () => {
  const K = require('../lib/keep'), assert = require('node:assert');
  assert.strictEqual(K.withName('claude --name proj-20e5fceb --model opus', 'proj-20e5fceb'), 'claude --model opus --name proj-20e5fceb');
  assert.strictEqual(K.withName('claude --name=proj-20e5fceb-old-1a2b3c4d', 'proj-9f8e7d6c', new Set(['proj-20e5fceb-old-1a2b3c4d'])), 'claude --name proj-9f8e7d6c', 'one written down: taken out');
  assert.strictEqual(K.withName('claude --name release-1a2b3c4d', 'proj-9f8e7d6c'), 'claude --name release-1a2b3c4d --name proj-9f8e7d6c', 'one of yours that only looks like it: left (as any name of yours)');
  assert.strictEqual(K.withName('claude -n "my own name"', 'proj-20e5fceb'), 'claude -n "my own name" --name proj-20e5fceb', 'a name of your own is left (as before)');
});

// (asked 2026-12-25: 「看板沒在跑時自動把它開回來」 on from the start where the board was never run; what is set on a
// computer that had the board stays as it is)
test('a new install: the keep-alive task is turned on at the board\'s first start, once; no mark, nothing done', () => {
  const KA = require('../lib/keepalive');
  const dir = tmp(), mark = path.join(dir, 'new-install');
  const stub = (on, ok) => { const s = { calls: [], isOn: () => on, set: (v, js) => { s.calls.push([v, js]); if (ok) on = v; return ok ? { ok: true, on } : { ok: false, error: 'Windows 不讓這個程序建立工作排程' }; } }; return s; };
  // no mark (a computer that had the board, or a start after the first): nothing asked
  let k = stub(false, true);
  assert.strictEqual(KA.firstStart('C:\\p\\start.js', k, mark), null);
  assert.deepStrictEqual(k.calls, []);
  // the mark: turned on, and the mark gone - the next start does nothing
  KA.markNew(mark); k = stub(false, true);
  assert.strictEqual(KA.firstStart('C:\\p\\start.js', k, mark), 'on');
  assert.deepStrictEqual(k.calls, [[true, 'C:\\p\\start.js']]);
  assert.strictEqual(fs.existsSync(mark), false);
  assert.strictEqual(KA.firstStart('C:\\p\\start.js', k, mark), null);
  assert.strictEqual(k.calls.length, 1, 'once');
  // on already: left, the mark gone
  KA.markNew(mark); k = stub(true, true);
  assert.strictEqual(KA.firstStart('C:\\p\\start.js', k, mark), 'already');
  assert.deepStrictEqual([k.calls.length, fs.existsSync(mark)], [0, false]);
  // not turned on (refused): said, the mark stays for the next start; the switch pressed takes it away
  KA.markNew(mark); k = stub(false, false);
  assert.match(KA.firstStart('C:\\p\\start.js', k, mark), /^failed: Windows 不讓/);
  assert.strictEqual(fs.existsSync(mark), true);
  KA.forgetNew(mark);
  assert.strictEqual(KA.firstStart('C:\\p\\start.js', k, mark), null);
});
test('the mark is left only where the board was never run: its key first made with no board data there', () => {
  const { spawnSync } = require('child_process');
  const key = (home) => spawnSync(process.execPath, ['-e', "require(process.argv[1]).getToken()", path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const fresh = tmp(), data = path.join(fresh, '.claude', 'session-board');
  let r = key(fresh); assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual([/^[0-9a-f]{48}$/.test(fs.readFileSync(path.join(data, 'token'), 'utf8').trim()), fs.existsSync(path.join(data, 'new-install'))], [true, true], 'never run: its key made, and marked');
  fs.unlinkSync(path.join(data, 'new-install'));
  r = key(fresh); assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(data, 'new-install')), false, 'its key is there: not a new install');
  // the board was run here (its data is there), its key lost and made again: not marked
  const had = tmp(), d2 = path.join(had, '.claude', 'session-board'); fs.mkdirSync(d2, { recursive: true }); fs.writeFileSync(path.join(d2, 'channels.json'), '[]');
  r = key(had); assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.existsSync(path.join(d2, 'new-install')), false);
});
