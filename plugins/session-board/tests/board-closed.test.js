'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/board-closed.test.js
// A board that has closed does nothing more. Found 2026-12-26: its look at the sessions every 10 s went on after it
// closed, and the look opened the watch on the notes of ended sessions again - which nobody closed after that. A test
// file that started a later board (so it was still running when that round came) did not end when its tests had -
// tests/keep-default.test.js, with its three boards, is where that shows. Here what a closed board still does is
// counted: two boards one after the other in a program of its own (tests/_board-closed-child.js), which says how often
// the folder of notes was watched, and ends by itself.
const path = require('path');
const { spawn } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

test('closed: no more rounds of looking at the sessions, the notes folder not watched again, and the program ends by itself', async () => {
  const HOME = tmpDir('session-board-closed-');
  const env = Object.assign({}, process.env, { HOME, USERPROFILE: HOME, NODE_OPTIONS: '' });
  const child = spawn(process.execPath, [path.join(__dirname, '_board-closed-child.js')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let so = '', se = '';
  child.stdout.on('data', (d) => { so += d; }); child.stderr.on('data', (d) => { se += d; });
  const t0 = Date.now();
  const code = await new Promise((done) => {
    const t = setTimeout(() => { child.kill(); done('still running'); }, 25000);
    child.on('exit', (c) => { clearTimeout(t); done(c); });
  });
  assert.strictEqual(code, 0, 'the program ended by itself, ' + (Date.now() - t0) + ' ms after it started (it prints at 11 s). stderr: ' + se.slice(-600));
  const line = so.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, 'it said what happened: ' + so.slice(-300));
  const got = JSON.parse(line);
  // the folder of notes is watched once by each board, when it first looks at the sessions - and not a third time, by the
  // first board's next round, which came after it had closed (before the change: {first:1, both:3})
  assert.deepStrictEqual(got, { first: 1, both: 2 }, line);
});
