'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/bootconfig.test.js
// The board started while another account was in use (from one of its conversations, or restarted by itself) inherits
// that account's CLAUDE_CONFIG_DIR: it is not the default account's (2026-12-23: 預設帳號 showed the other one's email).
const path = require('path'), test = require('node:test'), assert = require('node:assert');
const { execFileSync } = require('child_process');
const { tmpDir } = require('./_tmp');
const SERVER = path.join(__dirname, '..', 'server.js');

test('a board started in one of its own account folders: the default account is not that one', () => {
  const home = tmpDir('sb-bootconfig-'), data = path.join(home, '.claude', 'session-board');
  const run = (dir) => {
    const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });
    delete env.CLAUDE_CONFIG_DIR; if (dir) env.CLAUDE_CONFIG_DIR = dir;
    return JSON.parse(execFileSync(process.execPath, ['-e',
      'const s=require(' + JSON.stringify(SERVER) + ');const a=process.env.CLAUDE_CONFIG_DIR||"";process.stdout.write("\\n@"+JSON.stringify([a,s.withBootConfig({CLAUDE_CONFIG_DIR:"other"}).CLAUDE_CONFIG_DIR||""]));process.exit(0)'],
      { env, encoding: 'utf8', timeout: 30000 }).split('\n@').pop());
  };
  assert.deepStrictEqual(run(path.join(data, 'accounts', 'account-2')), ['', ''], 'an account folder of the board: let go');
  assert.deepStrictEqual(run(''), ['', '']);
  const own = path.join(home, 'my-claude');
  assert.deepStrictEqual(run(own), [own, own], 'a folder the user chose: kept');
  const { bootConfigDir } = require('../server');
  const near = path.join(data, 'accounts-mine');
  assert.strictEqual(bootConfigDir(near, data), near, 'only what is inside the accounts folder');
  if (process.platform === 'win32') assert.strictEqual(bootConfigDir(path.join(data, 'accounts', 'account-2').toUpperCase().replace(/\\/g, '/'), data), undefined, 'case and slashes');
  assert.strictEqual(bootConfigDir(path.join(data, 'accounts'), data), undefined, 'the accounts folder itself (review 2026-12-24)');
  const fs = require('fs');
  fs.mkdirSync(path.join(data, 'accounts', 'account-2'), { recursive: true });
  const link = path.join(home, 'link-to-account');
  try { fs.symlinkSync(path.join(data, 'accounts', 'account-2'), link, 'junction'); assert.strictEqual(bootConfigDir(link, data), undefined, 'through a link'); } catch (e) {}
});

// The whole way a board starts: scripts/start.js run for real, its spawn of server.js caught, and what that was given
// handed to server.js - once more through a restart asked for while another account is in use. (PR #60 review: tested
// against server.js alone, the setting looked kept and start.js had lost it)
test('what the board was started with reaches it through start.js, and again through a restart', () => {
  const fs = require('fs'), home = tmpDir('sb-bootkeep-'), mine = path.join(home, '.claude', 'session-board', 'accounts', 'account-2'), own = path.join(home, 'my-claude');
  const START = path.join(__dirname, '..', 'scripts', 'start.js'), hook = path.join(home, 'hook.js'), KEYS = ['CLAUDE_CONFIG_DIR', 'SESSION_BOARD_KEEP_BOOT_CONFIG', 'CLAUDECODE'];
  fs.writeFileSync(hook, 'const cp=require("child_process");cp.spawn=(f,a,o)=>{const e=(o&&o.env)||process.env;require("fs").writeSync(1,"\\n@"+JSON.stringify([a[0],Object.fromEntries(' + JSON.stringify(KEYS) + '.filter((k)=>e[k]).map((k)=>[k,e[k]]))]));process.exit(0)};');
  const clean = (extra) => { const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home }); for (const k of KEYS) delete env[k]; return Object.assign(env, extra); };
  const out = (args, extra) => JSON.parse(execFileSync(process.execPath, args, { env: clean(extra), encoding: 'utf8', timeout: 30000, windowsHide: true }).split('\n@').pop());
  const start = (extra) => { const [file, env] = out(['-r', hook, START, '--port', '1'], extra); assert.strictEqual(path.basename(file), 'server.js'); return env; };
  // a board given env: the folder it uses for the default account, and what it hands on restarting with account-9 in use
  const board = (extra) => out(['-e', 'const s=require(' + JSON.stringify(SERVER) + ');const dir=process.env.CLAUDE_CONFIG_DIR||"",mark=process.env.SESSION_BOARD_KEEP_BOOT_CONFIG||"";process.env.CLAUDE_CONFIG_DIR="account-9";const n=s.boardEnv(process.env);process.stdout.write("\\n@"+JSON.stringify({dir,mark,next:Object.fromEntries(' + JSON.stringify(KEYS) + '.filter((k)=>n[k]).map((k)=>[k,n[k]]))}));process.exit(0)'], extra);
  const twice = (extra) => { const a = board(start(extra)), b = board(start(a.next)); assert.deepStrictEqual(b, a, 'restarted: the same'); assert.strictEqual(a.mark, '', 'the mark is not passed on to what the board starts'); return a; };
  const KEEP = { SESSION_BOARD_KEEP_BOOT_CONFIG: '1' };
  assert.strictEqual(twice({ CLAUDE_CONFIG_DIR: mine, ...KEEP }).dir, mine, 'an account folder kept on purpose');
  assert.strictEqual(twice({ CLAUDE_CONFIG_DIR: own }).dir, own, 'a folder of the user\'s own');
  assert.deepStrictEqual(twice({}), { dir: '', mark: '', next: {} });
  assert.strictEqual(twice({ CLAUDE_CONFIG_DIR: mine }).dir, '', 'an account folder, not marked: let go');
  assert.deepStrictEqual(start({ CLAUDE_CONFIG_DIR: mine }), { CLAUDE_CONFIG_DIR: mine }, '... and the board gets to know, to say so');
  // marked only after the board is up: a restart keeps to what it was started with, so the notice says to stop it first
  const up = board(start({ CLAUDE_CONFIG_DIR: mine }));
  assert.strictEqual(up.next.SESSION_BOARD_KEEP_BOOT_CONFIG, undefined);
  assert.match(fs.readFileSync(SERVER, 'utf8'), /key: 'boot-config', kind: 'limit'[^\n]*--stop[^\n]*SESSION_BOARD_KEEP_BOOT_CONFIG=1/);
  // restarted by a board from before 0.104.1 (no --boot-env): the folder is the account in use, asked for by nobody
  const again = (args, extra) => out(['-r', hook, START, '--port', '1', '--after', '0', ...args], extra)[1];
  assert.deepStrictEqual(again([], { CLAUDE_CONFIG_DIR: mine }), {});
  assert.deepStrictEqual(again(['--boot-env'], { CLAUDE_CONFIG_DIR: mine }), { CLAUDE_CONFIG_DIR: mine });
  assert.deepStrictEqual(start({ CLAUDE_CONFIG_DIR: mine, CLAUDECODE: '1' }), { CLAUDECODE: '1' }, 'started from a conversation: its account, asked for by nobody - nothing to say');
});
