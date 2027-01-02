'use strict';
// The temporary folders a test file makes, taken away when its process ends (asked 2026-12-06: tens of thousands of them
// were left in the temporary folder - every run of the tests left its own). Taken away at the end, not after each test:
// a folder may be used to the last line of the file, by a server or a child process it started.
require('./_nocli');   // first: no test starts a real AI program
const fs = require('fs');
const os = require('os');
const path = require('path');

// All of them lie in one folder of this process, right in the temporary folder, by its number and when it began: no other
// process, earlier or later, has the same. (Not in one folder for all: on a shared machine that is the first user's only.)
// So one renamed or copied beside itself goes too, and what a process that was stopped half way left (its end never ran -
// measured 2027-01-02: 326 from one run, 60,993 in the temporary folder) is the whole folder of a process that is gone:
// the next test process takes it away.
const TMP = path.resolve(os.tmpdir()), HOME = path.join(TMP, 'sb-t-' + process.pid + '-' + Date.now().toString(36));
const MARK = '.session-board-test';   // (a file in it with its own name: says it is ours)
// Those of processes that are gone
function stopped(tmp) {
  const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };
  return require('fs').readdirSync(tmp).filter((n) => { const m = /^sb-t-(\d+)-[0-9a-z]+$/.exec(n); return m && gone(Number(m[1])); });
}
// One taken away, only if it is ours: its mark looked at, and what is in it deleted, from inside it - another put in its
// place meanwhile is not the one we are in. What was looked at and what was gone into, or opened, is the same one (ino).
// The mark after all else, so one with something still held keeps it and goes at a later run. The folder itself only when
// empty: one left so (itself held) goes at a later run too, mark or no mark. -> false when something of it is left
function away(d, mark, tries) {
  const fs = require('fs'), path = require('path'), big = { bigint: true };
  const same = (a, b) => a.ino === b.ino && (a.dev === b.dev || !a.dev || !b.dev);   // (on Windows a path's dev is 0, an open file's is not: node 22.16)
  let all = true, was; try { was = process.cwd(); } catch (e) {}
  const ours = () => {
    let f; try {
      const at = fs.lstatSync(mark, big); if (!at.isFile()) return false;
      f = fs.openSync(mark, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
      return same(at, fs.fstatSync(f, big)) && fs.readFileSync(f, 'utf8') === path.basename(d);
    } catch (e) { return false; } finally { if (f !== undefined) fs.closeSync(f); }
  };
  try {
    const at = fs.lstatSync(d, big); if (!at.isDirectory()) return true;
    process.chdir(d);
    if (same(at, fs.statSync('.', big)) && ours()) {
      for (const n of fs.readdirSync('.')) if (n !== mark) { try { fs.rmSync(n, { recursive: true, force: true, maxRetries: tries, retryDelay: 200 }); } catch (e) { all = false; } }
      if (all) fs.unlinkSync(mark);
    }
  } catch (e) { all = false; } finally { process.chdir(path.dirname(d)); try { process.chdir(was); } catch (e) {} }
  if (all) try { fs.rmdirSync(d); } catch (e) { all = false; }
  return all;
}
// In a process of its own, a moment later: nobody waits, and this process is gone by then
const LATER = stopped + ';' + away + ";const [tmp,mark]=process.argv.slice(1);setTimeout(()=>{process.chdir(tmp);for(const n of stopped(tmp))try{away(require('path').join(tmp,n),mark,5)}catch(e){}},1000)";
const later = () => { try { require('child_process').spawn(process.execPath, ['-e', LATER, TMP, MARK], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref(); } catch (e) {} };
try { if (stopped(TMP).length) later(); } catch (e) {}
// -> a new empty folder in the one of this process, its name starting with prefix (fs.mkdtempSync)
let made = false;
function tmpDir(prefix) {
  if (!made) { fs.mkdirSync(HOME); made = true; fs.writeFileSync(path.join(HOME, MARK), path.basename(HOME)); }
  return fs.mkdtempSync(path.join(HOME, prefix));
}
// One still held by this process as it ends (a database it did not close: Windows will not delete it - seen 2026-12-06,
// 19 of a whole run's folders) is taken away a moment later, once this one is gone.
process.on('exit', () => { let all = true; try { all = !made || away(HOME, MARK, 0); } catch (e) { all = false; } if (!all) later(); });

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

module.exports = { until, away, tmpDir, inTmpDir, freePort, listenUsable, BAD_PORTS };
