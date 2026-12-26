'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/launcher.test.js
// What the keep-alive task and the start-at-login entry run (lib/launcher.js): the start.js of the version installed
// now, and - the plugin removed, which nobody cleans up after (asked 2026-12-25) - taking themselves away. All of it in
// made-up folders, with stand-ins for schtasks / launchctl and for starting node: nothing of this computer is touched.
const fs = require('fs'), path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/launcher');
const KA = require('../lib/keepalive');
const AS = require('../lib/autostart');
const Mac = require('../lib/mac');

// A made-up home: the board's data folder, Claude Code's record with the given installs, each with a start.js.
function home(installs, id = 'session-board@fulin-plugins') {
  const h = tmpDir('sb-launcher-');
  const dir = path.join(h, '.claude', 'session-board'); fs.mkdirSync(dir, { recursive: true });
  const rec = path.join(h, '.claude', 'plugins', 'installed_plugins.json'); fs.mkdirSync(path.dirname(rec), { recursive: true });
  const list = installs.map((v) => { const p = path.join(h, '.claude', 'plugins', 'cache', 'fulin-plugins', 'session-board', v); fs.mkdirSync(path.join(p, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(p, 'scripts', 'start.js'), ''); return { scope: 'user', installPath: p, version: v }; });
  const write = (plugins) => fs.writeFileSync(rec, JSON.stringify({ version: 2, plugins }));
  write(list.length ? { [id]: list, 'other@fulin-plugins': [{ installPath: h, version: '1.0.0' }] } : {});
  const appdata = path.join(h, 'AppData'); const startup = path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'); fs.mkdirSync(startup, { recursive: true });
  const ran = [], sh = [];
  const o = (extra) => Object.assign({ home: h, dir, platform: 'win32', appdata, spawnSync: (node, args) => { ran.push(args); return { status: 0 }; }, exec: (f, a) => { sh.push([f].concat(a).join(' ')); return ''; } }, extra);
  return { h, dir, rec, list, write, startup, ran, sh, o, start: (v) => path.join(list.find((x) => x.version === v).installPath, 'scripts', 'start.js') };
}
const MIN = 60000;

test('runs the start.js written down; the folder gone after an update: the one installed now, and that is written down', () => {
  const H = home(['0.104.0']);
  const copy = L.install(H.start('0.104.0'), H.dir, [H.rec]);
  assert.strictEqual(copy, path.join(H.dir, 'launcher.js'));
  assert.strictEqual(fs.readFileSync(copy, 'utf8'), fs.readFileSync(path.join(__dirname, '..', 'lib', 'launcher.js'), 'utf8'), 'the copy is this file');
  assert.deepStrictEqual(L.run('keep', H.o()), { ran: H.start('0.104.0') });
  assert.deepStrictEqual(L.run('login', H.o()), { ran: H.start('0.104.0') });
  assert.deepStrictEqual(H.ran, [[H.start('0.104.0'), '--keepalive'], [H.start('0.104.0')]]);
  // updated: 0.104.0 is gone from disk and from the record, 0.105.0 and an older one are there
  const old = H.start('0.104.0');
  const H2 = home(['0.9.0', '0.105.0']);
  fs.writeFileSync(path.join(H2.dir, L.STATE), JSON.stringify({ startJs: old.replace(H.h, H2.h), plugins: [H2.rec] }));
  assert.deepStrictEqual(L.run('keep', H2.o()), { ran: H2.start('0.105.0') }, 'the newest of what is installed');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(H2.dir, L.STATE), 'utf8')).startJs, H2.start('0.105.0'));
});

test('the plugin removed: nothing taken away before three runs over twenty minutes; then the task, both files and the launcher go, the data stays', () => {
  const H = home(['0.104.0']);
  L.install(H.start('0.104.0'), H.dir, [H.rec]);
  fs.writeFileSync(path.join(H.dir, 'keepalive.vbs'), 'x'); fs.writeFileSync(path.join(H.startup, 'session-board.vbs'), 'x');
  fs.writeFileSync(path.join(H.dir, 'board.db'), 'the data'); fs.writeFileSync(path.join(H.startup, 'another.vbs'), 'not ours');
  H.write({ 'other@fulin-plugins': [{ installPath: H.h, version: '1.0.0' }] });   // removed from the record; its folder still in the cache
  const t0 = 1e12;
  assert.deepStrictEqual(L.run('keep', H.o({ now: t0 })), { missing: 1 });
  assert.deepStrictEqual(L.run('keep', H.o({ now: t0 + 10 * MIN })), { missing: 2 });
  assert.deepStrictEqual(H.ran, [], 'the start.js left in the cache is not run');
  assert.deepStrictEqual(H.sh, []);
  // (three runs, but within twenty minutes - signing in three times in a row: not yet)
  const quick = home(['0.104.0']); L.install(quick.start('0.104.0'), quick.dir, [quick.rec]); quick.write({});
  for (let i = 0; i < 4; i++) assert.deepStrictEqual(L.run('login', quick.o({ now: t0 + i * MIN })), { missing: i + 1 });
  assert.deepStrictEqual(L.run('login', quick.o({ now: t0 + 20 * MIN })).removed.keep, true);
  // the third run, twenty minutes after the first
  const r = L.run('keep', H.o({ now: t0 + 20 * MIN }));
  assert.deepStrictEqual(r, { removed: { keep: true, start: true, at: t0 + 20 * MIN } });
  assert.deepStrictEqual(H.sh, ['schtasks.exe /Query /TN SessionBoardKeepAlive', 'schtasks.exe /Delete /TN SessionBoardKeepAlive /F']);
  assert.deepStrictEqual(fs.readdirSync(H.dir).sort(), ['board.db', 'launcher-removed.json'], 'only the note is new; the data is there');
  assert.deepStrictEqual(fs.readdirSync(H.startup), ['another.vbs']);
  assert.strictEqual(L.TASK, KA.TASK); assert.strictEqual(L.STARTUP_NAME, AS.NAME); assert.strictEqual(L.VBS_NAME, path.basename(KA.VBS));
  assert.deepStrictEqual([L.LABEL.login, L.LABEL.keep], [Mac.LABEL.start, Mac.LABEL.keep]);
});

test('the task that Windows does not delete: its files stay and it is tried again at the next run', () => {
  const H = home(['0.104.0']); L.install(H.start('0.104.0'), H.dir, [H.rec]); H.write({});
  fs.writeFileSync(path.join(H.dir, 'keepalive.vbs'), 'x'); fs.writeFileSync(path.join(H.startup, 'session-board.vbs'), 'x');
  const no = (f, a) => { H.sh.push(a[0]); if (a[0] === '/Delete') throw new Error('denied'); return ''; };
  L.run('keep', H.o({ now: 1e12, exec: no })); L.run('keep', H.o({ now: 1e12 + 10 * MIN, exec: no }));
  assert.strictEqual(L.run('keep', H.o({ now: 1e12 + 20 * MIN, exec: no })).removed.failed, true);
  assert.deepStrictEqual(fs.readdirSync(H.dir).sort(), ['keepalive.vbs', 'launcher-removed.json', 'launcher.js', 'launcher.json']);
  // asking whether the task is there goes wrong (not the answer 'it is not'): nothing of the task's is taken away
  const lost = (f, a) => { const x = new Error('timed out'); x.code = 'ETIMEDOUT'; throw x; };
  assert.strictEqual(L.run('keep', H.o({ now: 1e12 + 25 * MIN, exec: lost })).removed.failed, true);
  assert.deepStrictEqual(fs.readdirSync(H.dir).sort(), ['keepalive.vbs', 'launcher-removed.json', 'launcher.js', 'launcher.json']);
  assert.deepStrictEqual(L.run('keep', H.o({ now: 1e12 + 30 * MIN })).removed, { keep: true, start: true, at: 1e12 + 30 * MIN }, 'deleted at the next run; the start-at-login entry the first try took away is still written down as on');
  assert.deepStrictEqual(fs.readdirSync(H.dir), ['launcher-removed.json']);
  // the answer 'it is not there' (schtasks ends with 1): no task to delete, the rest goes
  const N = home(['0.104.0']); L.install(N.start('0.104.0'), N.dir, [N.rec]); N.write({});
  const none = (f, a) => { N.sh.push(a[0]); const x = new Error('not found'); x.status = 1; throw x; };
  L.run('login', N.o({ now: 1e12, exec: none })); L.run('login', N.o({ now: 1e12 + 10 * MIN, exec: none }));
  assert.deepStrictEqual(L.run('login', N.o({ now: 1e12 + 20 * MIN, exec: none })).removed, { keep: false, start: false, at: 1e12 + 20 * MIN });
  assert.deepStrictEqual([N.sh, fs.readdirSync(N.dir)], [['/Query'], ['launcher-removed.json']]);
});

test('installed again in between: the count starts over', () => {
  const H = home(['0.104.0']); L.install(H.start('0.104.0'), H.dir, [H.rec]);
  const all = JSON.parse(fs.readFileSync(H.rec, 'utf8')).plugins;
  H.write({}); const t0 = 1e12;
  L.run('keep', H.o({ now: t0 })); L.run('keep', H.o({ now: t0 + 10 * MIN }));
  H.write(all);
  assert.deepStrictEqual(L.run('keep', H.o({ now: t0 + 20 * MIN })), { ran: H.start('0.104.0') });
  H.write({});
  assert.deepStrictEqual(L.run('keep', H.o({ now: t0 + 30 * MIN })), { missing: 1 });
});

test('not counted as removed: a record that cannot be read, one that still has the plugin, a checkout that is still there, another marketplace', () => {
  const H = home(['0.104.0']); L.install(H.start('0.104.0'), H.dir, [H.rec]);
  fs.writeFileSync(H.rec, '{"version": 2, "plug');   // half written
  for (let i = 0; i < 5; i++) assert.deepStrictEqual(L.run('keep', H.o({ now: 1e12 + i * 30 * MIN })), { unknown: true });
  // in the record, its folder gone (an install that broke): not ours to take away
  fs.rmSync(path.dirname(path.dirname(H.start('0.104.0'))), { recursive: true, force: true });
  H.write({ 'session-board@fulin-plugins': H.list });
  for (let i = 0; i < 5; i++) assert.deepStrictEqual(L.run('keep', H.o({ now: 1e12 + i * 30 * MIN })), { unknown: true });
  assert.deepStrictEqual(H.sh, []); assert.deepStrictEqual(H.ran, []);
  // a checkout of the repo, never installed by Claude Code: run for as long as it is there
  const D = home([]); const dev = path.join(D.h, 'repo', 'plugins', 'session-board', 'scripts', 'start.js'); fs.mkdirSync(path.dirname(dev), { recursive: true }); fs.writeFileSync(dev, '');
  L.install(dev, D.dir, [D.rec]);
  for (let i = 0; i < 5; i++) assert.deepStrictEqual(L.run('keep', D.o({ now: 1e12 + i * 30 * MIN })), { ran: dev });
  fs.rmSync(path.join(D.h, 'repo'), { recursive: true, force: true });
  assert.deepStrictEqual(L.run('keep', D.o({ now: 2e12 })), { missing: 1 });
  // a checkout with a version installed beside it: the checkout is what is run, and stays written down
  const B = home(['0.104.1']); const dev2 = path.join(B.h, 'repo', 'scripts', 'start.js'); fs.mkdirSync(path.dirname(dev2), { recursive: true }); fs.writeFileSync(dev2, '');
  L.install(dev2, B.dir, [B.rec]);
  assert.deepStrictEqual(L.run('keep', B.o()), { ran: dev2 });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(B.dir, L.STATE), 'utf8')).startJs, dev2);
  // installed under another configuration folder, the board then started with no CLAUDE_CONFIG_DIR (by this launcher):
  // the record beside that cache is still looked in
  const C = home(['0.104.1']); const other = path.join(C.h, 'no-such', 'installed_plugins.json');
  L.install(C.start('0.104.1'), C.dir, [C.rec]); L.install(C.start('0.104.1'), C.dir, [other]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(C.dir, L.STATE), 'utf8')).plugins, [other, C.rec], 'the records written down before are kept');
  fs.writeFileSync(path.join(C.dir, L.STATE), JSON.stringify({ startJs: C.start('0.104.1'), plugins: [other] }));
  assert.strictEqual(L.recordOf(C.start('0.104.1')), C.rec);
  for (let i = 0; i < 4; i++) assert.deepStrictEqual(L.run('keep', C.o({ now: 1e12 + i * 30 * MIN })), { ran: C.start('0.104.1') });
  // installed from a marketplace of another name
  const M = home(['1.0.0'], 'session-board@team-plugins'); L.install(path.join(M.h, 'gone', 'plugins', 'cache', 'x', 'scripts', 'start.js'), M.dir, [M.rec]);
  assert.deepStrictEqual(L.run('login', M.o()), { ran: M.start('1.0.0') });
});

test('on a Mac: both LaunchAgents unloaded and their files gone, the one this run belongs to last', () => {
  const H = home(['0.104.0']); L.install(H.start('0.104.0'), H.dir, [H.rec]); H.write({});
  const agents = path.join(H.h, 'Library', 'LaunchAgents'); fs.mkdirSync(agents, { recursive: true });
  const keep = path.join(agents, 'com.fulin.session-board.keepalive.plist'), login = path.join(agents, 'com.fulin.session-board.plist');
  fs.writeFileSync(keep, 'x'); fs.writeFileSync(login, 'x'); fs.writeFileSync(path.join(agents, 'com.other.plist'), 'x');
  const o = (now) => H.o({ platform: 'darwin', now });
  L.run('keep', o(1e12)); L.run('keep', o(1e12 + 10 * MIN));
  assert.deepStrictEqual(L.run('keep', o(1e12 + 20 * MIN)).removed, { keep: true, start: true, at: 1e12 + 20 * MIN });
  assert.deepStrictEqual(H.sh, ['launchctl unload ' + login, 'launchctl remove com.fulin.session-board.keepalive']);
  assert.deepStrictEqual(fs.readdirSync(agents), ['com.other.plist']);
  assert.deepStrictEqual(fs.readdirSync(H.dir), ['launcher-removed.json']);
});

test('the copy in the data folder runs by itself, with nothing of the plugin beside it', () => {
  const H = home(['0.104.0']);
  // a start.js that leaves a line behind, so that it is seen to have been run - by a real node, from the copy
  fs.writeFileSync(H.start('0.104.0'), 'require("fs").writeFileSync(require("path").join(__dirname, "ran.txt"), process.argv.slice(2).join(" "));');
  const copy = L.install(H.start('0.104.0'), H.dir, [H.rec]);
  require('child_process').execFileSync(process.execPath, [copy, 'keep'], { env: Object.assign({}, process.env, { HOME: H.h, USERPROFILE: H.h }), timeout: 30000 });
  assert.strictEqual(fs.readFileSync(path.join(path.dirname(H.start('0.104.0')), 'ran.txt'), 'utf8'), '--keepalive');
});

test('files written by a version before the launcher are made to run it when a session ends, with no board running', () => {
  const H = home(['0.105.0']);
  const old = (tail) => '\ufeffCreateObject("WScript.Shell").Run """C:\\node\\node.exe"" ""C:\\gone\\0.104.0\\scripts\\start.js""' + tail + '", 0, False\r\n';
  const vbs = path.join(H.dir, 'keepalive.vbs'), login = path.join(H.startup, 'session-board.vbs');
  // nothing there (both switched off): nothing written, no launcher put down
  assert.deepStrictEqual(KA.migrate(H.start('0.105.0'), { dir: H.dir, startup: login }), []);
  assert.deepStrictEqual(fs.readdirSync(H.dir), []);
  fs.writeFileSync(vbs, old(' --keepalive'), 'utf16le'); fs.writeFileSync(login, old(''), 'utf16le');
  assert.deepStrictEqual(KA.migrate(H.start('0.105.0'), { dir: H.dir, startup: login }), ['keepalive.vbs', 'session-board.vbs']);
  const launcher = path.join(H.dir, 'launcher.js');
  assert.strictEqual(fs.readFileSync(vbs, 'utf16le'), '\ufeff' + KA.script(process.execPath, launcher));
  assert.strictEqual(fs.readFileSync(login, 'utf16le'), '\ufeff' + AS.script(process.execPath, launcher));
  assert.deepStrictEqual(L.run('keep', H.o()), { ran: H.start('0.105.0') }, 'and the launcher finds the version installed now');
  assert.deepStrictEqual(KA.migrate(H.start('0.105.0'), { dir: H.dir, startup: login }), [], 'done once');
  // the hook itself, with a made-up home: the old task file there is written again; the Startup folder of this computer
  // (APPDATA is not inside the made-up home) is not looked at
  const X = home(['0.105.0']); const xv = path.join(X.dir, 'keepalive.vbs'); fs.writeFileSync(xv, old(' --keepalive'), 'utf16le');
  const real = process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'session-board.vbs') : '';
  const before = real && fs.existsSync(real) ? fs.readFileSync(real) : null;
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'session-end-hook.js')], { input: JSON.stringify({ session_id: 'abcdef12-0000-0000-0000-000000000000', reason: 'other' }), env: Object.assign({}, process.env, { HOME: X.h, USERPROFILE: X.h }), timeout: 30000 });
  if (process.platform === 'win32') assert.ok(fs.readFileSync(xv, 'utf16le').includes(path.join(X.dir, 'launcher.js') + '"" keep'), fs.readFileSync(xv, 'utf16le'));
  if (before) assert.ok(before.equals(fs.readFileSync(real)), 'the real start-at-login file is as it was');
});

test('what the files run: the launcher, with keep / login; a board started again puts back what was taken away', () => {
  assert.strictEqual(KA.script('C:\\node\\node.exe', 'C:\\d\\launcher.js'), 'CreateObject("WScript.Shell").Run """C:\\node\\node.exe"" ""C:\\d\\launcher.js"" keep", 0, False\r\n');
  const H = home(['0.104.0']);
  const note = path.join(H.dir, L.REMOVED);
  const stand = (on) => { const s = { on, did: [], isOn: () => s.on, set: (v, js) => { s.did.push([v, js]); s.on = v; return { ok: true, on: v }; } }; return s; };
  const yes = () => true;
  assert.strictEqual(KA.restoreRemoved('s.js', stand(false), stand(false), note, yes), null, 'no note: nothing done');
  fs.writeFileSync(note, JSON.stringify({ keep: true, start: false, at: 1 }));
  const K = stand(false), A = stand(false);
  assert.strictEqual(KA.restoreRemoved('s.js', K, A, note, () => false), null, 'a board of a plugin that is not installed: nothing put back');
  assert.deepStrictEqual([K.did, fs.existsSync(note)], [[], true]);
  assert.strictEqual(KA.restoreRemoved('s.js', K, A, note, yes), 'keep-alive on again');
  assert.deepStrictEqual([K.did, A.did, fs.existsSync(note)], [[[true, 's.js']], [], false]);
  // could not be put back: tried once, the note goes all the same (nothing turned on later over what you set)
  fs.writeFileSync(note, JSON.stringify({ keep: true, start: true, at: 1 }));
  const bad = { isOn: () => false, set: () => ({ ok: false, error: 'no' }) }; const A2 = stand(false);
  assert.match(KA.restoreRemoved('s.js', bad, A2, note, yes), /keep-alive not put back: no; start at login on again/);
  assert.strictEqual(fs.existsSync(note), false);
});
