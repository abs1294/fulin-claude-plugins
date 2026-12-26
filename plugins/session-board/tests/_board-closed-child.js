'use strict';
// Run by tests/board-closed.test.js as a program of its own, HOME already a made-up folder: a board started the whole
// way and closed after its start-up steps, then a second one, still running when the first one's next round of looking
// at the sessions would have come (every 10 s), and closed too. What it prints: how often the folder of notes of ended
// sessions was watched - by the first board alone, and by both. Then nothing holds it: it ends by itself, or the test
// that started it says it did not.
const fs = require('fs'), path = require('path');
const HOME = process.env.HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const ENDED = path.join(CLAUDE, 'session-board', 'ended');
const opened = [];   // each time the folder of notes is watched: when
const watch0 = fs.watch;
fs.watch = function (p) { if (path.resolve(String(p)) === ENDED) opened.push(Date.now()); return watch0.apply(fs, arguments); };
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { Keeper } = require('../lib/keep');
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true, on: false }), refresh: () => {}, EVERY_MIN: 10 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const board = async (keepFile) => {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const server = createServer('cd'.repeat(24), 0, { channels, keeper: new Keeper(path.join(CLAUDE, 'session-board', keepFile)), noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { close: () => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } };
};
(async () => {
  const t0 = Date.now();
  const first = await board('keep.json');
  for (let i = 0; i < 80 && !opened.length; i++) await sleep(100);   // (its start-up steps run 3 s after it starts: the first look at the sessions is one of them)
  await sleep(1000);
  first.close();
  const one = opened.length;
  const second = await board('keep2.json');   // as a test file with two tests does: the next board, in the same program
  await sleep(11000 - (Date.now() - t0));   // past the round the first board would have had 10 s after it started
  second.close();
  process.stdout.write(JSON.stringify({ first: one, both: opened.length }) + '\n');
})();
