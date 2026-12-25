'use strict';
// Windows: end processes and everything they started.
//
// taskkill /T asks Windows (WMI) what a process started, and now and then Windows calls that question off, half answered
// (2026-12-25: 36 times in two minutes) - it does not tell what it left running. So the system's own list of processes first
// (scripts/end-tree.ps1), and taskkill where that did not work.
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'end-tree.ps1');
// spawn, with when it was begun and when it left kept on what it gives. Gone before the list is there (its input was closed first),
// what it started is still found: by its number, begun while it ran. Both times are taken while node holds the
// process (spawn is back, 'exit' is only just told): its number was nobody else's between them, before or after it may have been.
const noted = (spawn) => (...a) => {
  const p = spawn(...a);
  if (p && typeof p === 'object') { p._since = Date.now(); if (p.once) p.once('exit', () => { p._left = Date.now(); }); }
  return p;
};
const gone = (p) => (p.exitCode !== null && p.exitCode !== undefined) || !!p.signalCode;   // its number may be another's by now

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
// -By: now, in the same breath as asking whether it is gone
const root = (p) => p.pid + (p._since ? ':' + p._since : '') + (p._since && gone(p) ? ':' + (p._left || p._since) : '');
const listed = (ps) => ['powershell.exe', PS.concat('-Root', ps.map(root).join(','), '-By', String(Date.now()))];
const taskkill = (ps) => ['taskkill.exe', [].concat(...ps.map((p) => ['/PID', String(p.pid)]), ['/T', '/F'])];
const LIST_MS = 8000, KILL_MS = 5000;

// Waited for: the board is about to exit, and what it only just started ends with it, undone (measured 2026-12-15: 8 of 8 left running)
function endNow(procs, run = spawnSync) {
  const ps = [].concat(procs).filter((p) => p && Number.isInteger(p.pid) && p.pid > 0 && (p._since || !gone(p))); if (!ps.length) return;
  const go = ([file, args], timeout) => { try { return run(file, args, { windowsHide: true, stdio: 'ignore', timeout }); } catch (e) { return null; } };
  const r = go(listed(ps), LIST_MS);
  const left = ps.filter((p) => !gone(p)); if ((!r || r.status !== 0) && left.length) go(taskkill(left), KILL_MS);
}

// Not waited for. done: called once, after the end or when nothing worked
function endSoon(p, spawn, done = () => {}) {
  const go = ([file, args], timeout, then) => {
    let over = false; const once = (code) => { if (!over) { over = true; then(code); } };
    try { const k = spawn(file, args, { windowsHide: true, stdio: 'ignore', timeout }); if (!k || !k.on) return once(null); k.on('error', () => once(null)); k.on('exit', once); } catch (e) { once(null); }
  };
  if (gone(p) && !p._since) return done();
  go(listed([p]), LIST_MS, (code) => { if (code === 0 || gone(p)) return done(); go(taskkill([p]), KILL_MS, () => done()); });
}

module.exports = { endNow, endSoon, noted };
