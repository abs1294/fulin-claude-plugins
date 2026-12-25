'use strict';
// Windows: end processes and everything they started.
//
// taskkill /T asks Windows (WMI) what a process started, and now and then Windows calls that question off, half answered
// (2026-12-25: 36 times in two minutes) - it does not tell what it left running. So the system's own list of processes first
// (scripts/end-tree.ps1), and taskkill where that did not work.
const path = require('path');
const { spawn: realSpawn, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'end-tree.ps1');
// spawn, with when it was begun and when it left kept on what it gives. Gone before the list is there (its input was closed first),
// what it started is still found: by its number, begun while it ran. Both times are taken while node holds the
// process (spawn is back, 'exit' is only just told): its number was nobody else's between them, before or after it may have been.
const isReal = (spawn) => spawn === realSpawn || !!spawn._real;   // (a test's own spawn makes numbers up)
const noted = (spawn) => Object.assign((...a) => {
  const p = spawn(...a);
  if (p && typeof p === 'object') { p._since = Date.now(); if (p.once) p.once('exit', () => { p._left = Date.now(); }); }
  return p;
}, { _real: isReal(spawn) });
const gone = (p) => (p.exitCode !== null && p.exitCode !== undefined) || !!p.signalCode;   // its number may be another's by now

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
// -By: now, in the same breath as asking whether it is gone
const root = (p) => p.pid + (p._since ? ':' + p._since : '') + (p._since && gone(p) ? ':' + (p._left || p._since) : '');
const listed = (ps) => ['powershell.exe', PS.concat('-Root', ps.map(root).join(','), '-By', String(Date.now()))];
const taskkill = (ps) => ['taskkill.exe', [].concat(...ps.map((p) => ['/PID', String(p.pid)]), ['/T', '/F'])];
const LIST_MS = 8000, KILL_MS = 5000;
let batch = null, later = [];   // together(): what is to be ended, while it is being gathered; what waits for that end (after)
const ending = new Set();    // endSoon still at it
// to the board's log (server.log): neither way worked, so something may still run
const missed = (ps) => console.error(new Date().toISOString() + ' could not make sure these and what they started have ended: ' + ps.map((p) => p.pid).join(', '));

// Waited for: the board is about to exit, and what it only just started ends with it, undone (measured 2026-12-15: 8 of 8 left running)
function endNow(procs, run = spawnSync) {
  if (batch && run === spawnSync) { batch.push(...[].concat(procs)); return; }
  const ps = [].concat(procs).filter((p) => p && Number.isInteger(p.pid) && p.pid > 0 && (p._since || !gone(p))); if (!ps.length) return;
  const go = ([file, args], timeout) => { try { return run(file, args, { windowsHide: true, stdio: 'ignore', timeout }); } catch (e) { return null; } };
  const r = go(listed(ps), LIST_MS);
  const left = ps.filter((p) => !gone(p)); if (r && r.status === 0) return;
  const k = left.length ? go(taskkill(left), KILL_MS) : null;
  if (!k || k.status !== 0) missed(ps);
}

// The board closing: everything fn has ended now (sign-ins, conversations) in one go - each on its own could take up to 13 s, one after
// another, the board answering nobody meanwhile - with what was only just being ended (endSoon), which would stop halfway as the board exits
function together(fn, run = spawnSync) {
  const mine = batch = [], then = later = [];
  try { fn(); } finally {   // (fn thrown half-way: what it had gathered is ended all the same)
    batch = null; endNow([...new Set([...mine, ...ending])], (...a) => run(...a));
    for (const f of then) { try { f(); } catch (e) {} }
  }
}
// For what may only be done once what endNow was given has ended (a sign-in's folder removed): gathered, it has not ended yet
function after(fn) { if (batch) later.push(fn); else fn(); }

// Not waited for. done(ok): called once, after the end (true) or when nothing worked (false)
function endSoon(p, spawn, done = () => {}) {
  const go = ([file, args], timeout, then) => {
    let over = false; const once = (code) => { if (!over) { over = true; then(code); } };
    try { const k = spawn(file, args, { windowsHide: true, stdio: 'ignore', timeout }); if (!k || !k.on) return once(null); k.on('error', () => once(null)); k.on('exit', once); } catch (e) { once(null); }
  };
  if (gone(p) && !p._since) return done(false);
  if (isReal(spawn) && p._since) ending.add(p);   // (known by its number alone, node does not hold it: by then it may be another's)
  const over = (ok) => { ending.delete(p); if (!ok) missed([p]); done(ok); };
  go(listed([p]), LIST_MS, (code) => { if (code === 0 || gone(p)) return over(code === 0); go(taskkill([p]), KILL_MS, (k) => over(k === 0)); });
}

module.exports = { after, endNow, endSoon, noted, together };
