'use strict';
const { tmpDir, freePort } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/keep-restore.test.js
// The plugin was removed for a while: the launcher took the keep-alive task and the start-at-login entry away and wrote
// down what was on (lib/launcher.js, tests/launcher.test.js). Installed again, the board itself started here with that
// note there: a moment after it starts both are put back - asked of the stand-ins handed to it, never of this computer -
// and the note is gone. (A file of its own: a second board started in one process after another that ran its start-up
// steps to the end leaves the process running when the tests are over - seen with tests/keep-default.test.js.)
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-keeprest-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { Keeper } = require('../lib/keep');
const KA = require('../lib/keepalive');
const TOKEN = 'ce'.repeat(24);
const did = [], started = [];
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: (on, js) => { started.push([on, path.basename(js || '')]); return { ok: true }; }, refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => !!out._keep, set: (on, js) => { did.push([on, path.basename(js)]); out._keep = on; return { ok: true, on }; }, refresh: () => {}, EVERY_MIN: 10 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('started with the note of what was taken away while the plugin was not installed: both are turned on again, the note gone', async (t) => {
  const note = path.join(CLAUDE, 'session-board', require('../lib/launcher').REMOVED);
  fs.writeFileSync(note, JSON.stringify({ keep: true, start: true, at: Date.now() }));
  KA.forgetNew(); out._keep = false; const before = did.length; started.length = 0;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, keeper: new Keeper(path.join(CLAUDE, 'session-board', 'keep3.json')), noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  for (let i = 0; i < 100 && fs.existsSync(note); i++) await sleep(100);   // (its start-up steps run 3 s after it starts)
  await sleep(2000);   // (the steps after this one run to their end before the board is closed: closed in the middle of them, this file did not end)
  assert.deepStrictEqual([did.slice(before), started, fs.existsSync(note)], [[[true, 'start.js']], [[true, 'start.js']], false]);
  const cfg = await (await fetch('http://127.0.0.1:' + port + '/api/config', { headers: { 'x-board-token': TOKEN } })).json();
  assert.strictEqual(cfg.keepAlive, true, 'the settings page shows it on');
});
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
