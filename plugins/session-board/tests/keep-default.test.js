'use strict';
const { tmpDir, freePort } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/keep-default.test.js
// 「看板沒在跑時自動把它開回來」 on from the start on a computer where the board was never run (asked 2026-12-25). Here
// the board itself, started with the mark of a new install there (lib/keepalive.js markNew): a moment after it starts
// it turns the task on - asked of the stand-in handed to it, never of this computer's task scheduler - and the mark is
// gone; the switch in the settings pressed takes the mark away too. The rule itself: tests/keep.test.js.
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-keepdef-');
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
const TOKEN = 'cf'.repeat(24);
const did = [];
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => !!out._keep, set: (on, js) => { did.push([on, path.basename(js)]); out._keep = on; return { ok: true, on }; }, refresh: () => {}, EVERY_MIN: 10 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a new install: a moment after the board starts the keep-alive task is on, the mark gone; the settings say so', async (t) => {
  assert.ok(KA.NEW_MARK.startsWith(HOME), 'the mark is in the made-up home: ' + KA.NEW_MARK);
  KA.markNew();
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, keeper: new Keeper(path.join(CLAUDE, 'session-board', 'keep.json')), noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  for (let i = 0; i < 100 && !did.length; i++) await sleep(100);   // (its start-up steps run 3 s after it starts)
  assert.deepStrictEqual(did, [[true, 'start.js']], 'turned on, once, with this plugin\'s start.js');
  assert.strictEqual(fs.existsSync(KA.NEW_MARK), false, 'the mark is gone: not done again');
  const cfg = await (await fetch('http://127.0.0.1:' + port + '/api/config', { headers: { 'x-board-token': TOKEN } })).json();
  assert.strictEqual(cfg.keepAlive, true, 'the settings page shows it on');
  // switched off by you, with a mark there again (as if the first try had not gone through): the mark goes, yours stays
  KA.markNew();
  const r = await fetch('http://127.0.0.1:' + port + '/api/config', { method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', origin: 'http://127.0.0.1:' + port }, body: JSON.stringify({ keepAlive: false }) });
  assert.strictEqual(r.status, 200, await r.text());
  assert.deepStrictEqual([did.length, did[1] && did[1][0], fs.existsSync(KA.NEW_MARK)], [2, false, false]);
});
// a computer that had the board (no mark): started, nothing is turned on - what is set there stays
test('no mark (the board was run here before): started, the keep-alive task is not touched', async (t) => {
  KA.forgetNew(); out._keep = false; const before = did.length;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, keeper: new Keeper(path.join(CLAUDE, 'session-board', 'keep2.json')), noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  await sleep(5000);   // (its start-up steps run 3 s after it starts)
  assert.strictEqual(did.length, before, 'not asked to turn anything on');
  const cfg = await (await fetch('http://127.0.0.1:' + port + '/api/config', { headers: { 'x-board-token': TOKEN } })).json();
  assert.strictEqual(cfg.keepAlive, false, 'still off');
});
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
