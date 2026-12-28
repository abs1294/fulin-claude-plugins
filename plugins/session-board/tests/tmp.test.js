'use strict';
require('./_nocli');
// tests/_tmp.js: the temporary folders the tests make go when the test process ends (asked 2026-12-06), and inTmpDir
// points the temporary folder at one of them for one piece of work at a time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { inTmpDir } = require('./_tmp');

const env = () => JSON.stringify(['TEMP', 'TMP', 'TMPDIR'].map((k) => process.env[k]));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('tmpDir: made, then taken away when the process ends', () => {
  const out = execFileSync(process.execPath, ['-e', "const d=require(process.argv[1]).tmpDir('sb-tmptest-');require('fs').writeFileSync(require('path').join(d,'x.txt'),'x');console.log(d)", path.join(__dirname, '_tmp.js')], { encoding: 'utf8', windowsHide: true }).trim();
  assert.ok(path.basename(out).startsWith('sb-tmptest-'), out);
  assert.strictEqual(fs.existsSync(out), false, 'gone once that process ended');
});

test('inTmpDir: one at a time - each sees only its own folder for all of its run, the one asked second waiting (review 2026-12-06)', async () => {
  const was = env(), seenA = [], seenB = [];
  const a = inTmpDir('sb-tmptest-a-', async () => { for (let i = 0; i < 5; i++) { seenA.push(os.tmpdir()); await wait(30); } });
  await wait(10);
  const b = inTmpDir('sb-tmptest-b-', async () => { seenB.push(os.tmpdir()); await wait(10); seenB.push(os.tmpdir()); });
  await Promise.all([a, b]);
  assert.ok(seenA.every((d) => d === seenA[0]) && path.basename(seenA[0]).startsWith('sb-tmptest-a-'), JSON.stringify(seenA));
  assert.ok(seenB.every((d) => d === seenB[0]) && path.basename(seenB[0]).startsWith('sb-tmptest-b-'), JSON.stringify(seenB));
  assert.strictEqual(env(), was, 'put back as it was');
});

test('inTmpDir: one inside another refused (it would wait for itself); one that throws puts it back and the next runs', async () => {
  const was = env();
  await assert.rejects(inTmpDir('sb-tmptest-n-', () => inTmpDir('sb-tmptest-m-', async () => 1)), /not supported/);
  assert.strictEqual(env(), was);
  await assert.rejects(inTmpDir('sb-tmptest-t-', async () => { throw new Error('x'); }), /x/);
  assert.strictEqual(env(), was);
  assert.strictEqual(await inTmpDir('sb-tmptest-u-', async () => path.basename(os.tmpdir()).startsWith('sb-tmptest-u-')), true);
  assert.strictEqual(env(), was);
});
