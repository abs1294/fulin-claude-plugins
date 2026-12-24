'use strict';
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
