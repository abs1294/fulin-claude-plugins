'use strict';
// The temporary folders a test file makes, taken away when its process ends (asked 2026-12-06: tens of thousands of them
// were left in the temporary folder - every run of the tests left its own). Taken away at the end, not after each test:
// a folder may be used to the last line of the file, by a server or a child process it started.
require('./_nocli');   // first: no test starts a real AI program
const fs = require('fs');
const os = require('os');
const path = require('path');

const made = [];
// -> a new empty folder in the temporary folder, its name starting with prefix (fs.mkdtempSync)
function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(d);
  return d;
}
// One still held by this process as it ends (a database it did not close: Windows will not delete it - seen 2026-12-06,
// 19 of a whole run's folders) is taken away a moment later by a small detached process, once this one is gone. Only
// the folders made here are named to it.
const LATER = "const fs=require('fs');setTimeout(()=>{for(const d of process.argv.slice(1)){try{fs.rmSync(d,{recursive:true,force:true,maxRetries:5,retryDelay:200})}catch(e){}}},500)";
process.on('exit', () => {
  const left = [];
  for (const d of made.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { left.push(d); } }
  if (!left.length) return;
  try { require('child_process').spawn(process.execPath, ['-e', LATER, ...left], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (e) {}
});

// fn run with the temporary folder pointed at a new folder of ours, so what it makes there goes with it, then pointed
// back. For a browser started by Playwright: its profile and artifacts folders (playwright_chromiumdev_profile-*,
// playwright-artifacts-*) are made in the temporary folder as it starts, and on Windows the closing browser still
// holds them when Playwright takes them away - two left by each test that started one (seen 2026-12-06).
// One at a time: the temporary folder is one setting of the whole process, so two overlapping in time could not each have
// their own (review 2026-12-06) - a second one asked for waits for the first to end. One asked for inside another's fn
// would wait for itself: refused, said.
const { AsyncLocalStorage } = require('async_hooks');
const KEYS = ['TEMP', 'TMP', 'TMPDIR'];
const inside = new AsyncLocalStorage();
let turn = Promise.resolve();
function inTmpDir(prefix, fn) {
  if (inside.getStore()) return Promise.reject(new Error('inTmpDir inside inTmpDir: not supported (it would wait for itself)'));
  const run = turn.then(() => inside.run(true, async () => {
    const d = tmpDir(prefix), before = KEYS.map((k) => process.env[k]);
    for (const k of KEYS) process.env[k] = d;
    try { return await fn(); } finally { KEYS.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }); }
  }));
  turn = run.catch(() => {});
  return run;
}

// A free port a browser and fetch will actually connect to: a page.goto failed with net::ERR_UNSAFE_PORT on 6669,
// twice in one day (2026-12-22) - see lib/ports.js.
const { BAD_PORTS, freePort, listenUsable } = require('../lib/ports');   // the same as the board's own

// Waits until it is so, up to 5 s: on a busy machine a fixed 50 ms was over before what was waited for had its turn (2026-12-25)
async function until(so) { const end = Date.now() + 5000; while (!so() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); }

module.exports = { until, tmpDir, inTmpDir, freePort, listenUsable, BAD_PORTS };
