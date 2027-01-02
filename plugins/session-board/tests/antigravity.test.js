'use strict';
require('./_nocli');
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/antigravity.test.js
// Antigravity's CLI (lib/antigravity.js, 2026-12-27): where `agy` is found, and what `agy login --status` says.
// What the fake output reads is what agy 1.6.4 printed on Windows.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const A = require('../lib/antigravity');

const tmp = () => tmpDir('sb-agy-');
const put = (dir, name) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, ''); fs.chmodSync(f, 0o755); return f; };

test('agy is found in the installer\'s own folder on Windows, which is not on PATH', () => {
  const home = tmp(), local = path.join(home, 'AppData', 'Local');
  const env = { PATH: path.join(home, 'nothing'), PATHEXT: '.EXE;.CMD', LOCALAPPDATA: local };
  assert.strictEqual(A.findAgy(env, 'win32', home, 'agy'), '', 'not installed: nothing');
  const f = put(path.join(local, 'agy', 'bin'), 'agy.exe');
  assert.strictEqual(A.findAgy(env, 'win32', home, 'agy'), f);
  // no LOCALAPPDATA in the environment the board was started in: the usual place under the home folder
  assert.strictEqual(A.findAgy({ PATH: path.join(home, 'nothing'), PATHEXT: '.EXE;.CMD' }, 'win32', home, 'agy'), f);
  // off Windows that folder means nothing
  assert.strictEqual(A.findAgy({ PATH: path.join(home, 'nothing') }, 'linux', tmp(), 'agy'), '');
});

test('agy on PATH comes first; off Windows the installer\'s ~/.local/bin is looked in though PATH lacks it', () => {
  const home = tmp(), bin = path.join(home, 'bin'), local = path.join(home, 'AppData', 'Local');
  put(path.join(local, 'agy', 'bin'), 'agy.exe');
  const onPath = put(bin, 'agy.exe');
  assert.strictEqual(A.findAgy({ PATH: bin, PATHEXT: '.EXE', LOCALAPPDATA: local }, 'win32', home, 'agy'), onPath);
  if (process.platform !== 'win32') {
    const h2 = tmp(), f = put(path.join(h2, '.local', 'bin'), 'agy');
    assert.strictEqual(A.findAgy({ PATH: path.join(h2, 'nothing') }, process.platform, h2, 'agy'), f);
  }
});

test('a path given for agy is that file or nothing: the installer\'s folder is not a second guess', () => {
  const home = tmp(), local = path.join(home, 'AppData', 'Local');
  put(path.join(local, 'agy', 'bin'), 'agy.exe');
  const given = path.join(home, 'elsewhere', 'agy.exe');
  assert.strictEqual(A.findAgy({ PATH: '', LOCALAPPDATA: local }, 'win32', home, given), '');
  put(path.dirname(given), 'agy.exe');
  assert.strictEqual(A.findAgy({ PATH: '', LOCALAPPDATA: local }, 'win32', home, given), given);
});

test('login --status: 0 is signed in, 1 with its own words is signed out, anything else is not known', () => {
  assert.deepStrictEqual(A.STATUS_ARGS, ['login', '--status']);
  assert.deepStrictEqual(A.LOGOUT_ARGS, ['logout']);
  assert.strictEqual(A.signedIn(0, ''), true);
  assert.strictEqual(A.signedIn(1, 'Error: not signed in; run \'agy.exe login\' to sign in\n'), false);
  assert.strictEqual(A.signedIn(1, 'Error: could not reach the server'), null, 'ended 1 for another reason: not read as signed out');
  assert.strictEqual(A.signedIn(null, ''), null, 'it never ran');
  assert.strictEqual(A.signedIn(2, 'not signed in'), null);
});

test('who is signed in: the address in agy\'s own line, whole', () => {
  assert.deepStrictEqual(A.whoFrom(0, 'Signed in as someone@example.com (Google OAuth).\n'), { loggedIn: true, email: 'someone@example.com' });
  assert.deepStrictEqual(A.whoFrom(0, 'Signed in as a.b@x.co.'), { loggedIn: true, email: 'a.b@x.co' });
  assert.deepStrictEqual(A.whoFrom(0, ''), { loggedIn: true, email: '' }, 'signed in, the line not understood: still signed in');
  assert.deepStrictEqual(A.whoFrom(1, 'Error: not signed in; run \'agy.exe login\' to sign in'), { loggedIn: false, email: '' });
  assert.strictEqual(A.whoFrom(1, 'Error: something else'), null);
});
