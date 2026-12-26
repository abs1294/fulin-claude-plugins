'use strict';
// Bringing the board back when it is not running: schedules, the inbox and the watching of stopped sessions all
// stop with it, and nothing would tell you. A Windows scheduled task (current user, no administrator rights)
// runs every ten minutes:
//     wscript  ~/.claude/session-board/keepalive.vbs   ->   node ~/.claude/session-board/launcher.js keep   (no window)
//                                                      ->   node scripts/start.js --keepalive
// start.js starts the board if it is not there, and does nothing if it is. The launcher between them (lib/launcher.js,
// copied to the data folder) finds the start.js of the version installed now, and takes the task away when the plugin
// is no longer installed.
//
// A board you stopped yourself stays stopped: `start.js --stop` leaves a mark (STOPPED_MARK in the data folder),
// and --keepalive does nothing while that mark is there. Starting the board by hand takes the mark away.
//
// On = the task exists. Turning it off deletes the task and the .vbs file; nothing else is changed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TASK = 'SessionBoardKeepAlive';
const DATA_DIR = path.join(os.homedir(), '.claude', 'session-board');
const VBS = path.join(DATA_DIR, 'keepalive.vbs');
const STOPPED_MARK = path.join(DATA_DIR, 'stopped-on-purpose');
// The board restarting itself onto a newer version (server.js /api/restart): for a short while the keep-alive task does
// not start a board, so the old one is not brought back in the moment between. It ends by itself: a new board that never
// came up is started by the keep-alive task after RESTARTING_MS, as if the board had stopped.
const RESTARTING = path.join(DATA_DIR, 'restarting');
const RESTARTING_MS = 120000;
const EVERY_MIN = 10;

// Runs `node launcher.js keep` with no window. UTF-16, so a path with any character in it works.
function script(node, launcher) {
  const q = (s) => '""' + s + '""';
  return 'CreateObject("WScript.Shell").Run "' + q(node) + ' ' + q(launcher) + ' keep", 0, False\r\n';
}
const Launcher = require('./launcher');
const run = (args) => execFileSync('schtasks.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }).toString();

const MAC = process.platform === 'darwin';
const Mac = MAC ? require('./mac') : null;
// On a Mac: a LaunchAgent that runs start.js --keepalive every 10 minutes (StartInterval 600).
function isOn() {
  if (MAC) return Mac.agentOn('keep'); try { run(['/Query', '/TN', TASK]); return true; } catch (e) { return false; } }

function set(on, startJs, node = process.execPath) {
  if (MAC) return Mac.setAgent('keep', on, startJs);
  try {
    if (on) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(VBS, '﻿' + script(node, Launcher.install(startJs, DATA_DIR)), 'utf16le');
      run(['/Create', '/TN', TASK, '/SC', 'MINUTE', '/MO', String(EVERY_MIN), '/TR', 'wscript.exe "' + VBS + '"', '/F']);
    } else {
      if (isOn()) run(['/Delete', '/TN', TASK, '/F']);
      try { fs.unlinkSync(VBS); } catch (e) {}
    }
  } catch (e) {
    // The file without the task would be a leftover that does nothing: taken away again.
    if (on && !isOn()) { try { fs.unlinkSync(VBS); } catch (x) {} }
    if (e && e.code === 'EPERM') return { ok: false, error: 'Windows 不讓這個程序建立工作排程（被擋下，不是設定錯）。常見原因是看板是從受限制的環境啟動的；請在看板由 Windows 登入時自動啟動、或你自己從終端機啟動之後，再打開這個開關' };
    return { ok: false, error: 'Windows 的工作排程沒有設定成功：' + String((e.stderr && e.stderr.toString()) || e.message || e).replace(/\s+/g, ' ').slice(0, 160) }; }
  return { ok: true, on: isOn() };
}

// The plugin's folder changes with every update: the .vbs written by an older version points at a start.js that
// may be gone. Called when the board starts.
function refresh(startJs) {
  if (MAC) { if (Mac.agentOn('keep')) Mac.setAgent('keep', true, startJs); return; } try { if (isOn()) fs.writeFileSync(VBS, '﻿' + script(process.execPath, Launcher.install(startJs, DATA_DIR)), 'utf16le'); } catch (e) {} }

// A task or a start-at-login file written by a version before the launcher (0.106.0) runs that version's start.js, in a
// folder Claude Code takes away some time after an update: with the board not running then, nothing would bring it
// back, and refresh() above only runs when a board starts. So the same is done where no board is needed - when any
// Claude Code session ends (scripts/session-end-hook.js): a file that does not run the launcher yet is written again.
// Only files are written (the task runs the same .vbs as before); on a Mac the keep-alive LaunchAgent is loaded again,
// the start-at-login one is not (loading it would start a board there and then: its file is read at the next sign-in).
// The start-at-login file is only touched when the Startup folder is inside the home folder this runs with: a made-up
// home (the tests) never reaches the real one. -> the names of what was written again
function migrate(startJs, o = {}) {
  const done = [];
  if ((MAC && !o.dir) || o.mac) { const M = o.mac || Mac; for (const k of ['keep', 'start']) { try { const f = M.agentFile(k); if (fs.existsSync(f) && !fs.readFileSync(f, 'utf8').includes(Launcher.NAME)) { M.setAgent(k, true, startJs, Object.assign({}, o.agent, k === 'start' ? { fileOnly: true } : {})); done.push(k); } } catch (e) {} } return done; }
  const dir = o.dir || DATA_DIR; const A = require('./autostart');
  const sd = A.startupDir(); const home = os.homedir().toLowerCase() + path.sep;
  const startup = o.startup !== undefined ? o.startup : (sd && path.resolve(sd).toLowerCase().startsWith(home) ? path.join(sd, A.NAME) : '');
  for (const [f, text] of [[path.join(dir, path.basename(VBS)), script], [startup, A.script]]) {
    try { if (!f || !fs.existsSync(f) || fs.readFileSync(f, 'utf16le').includes(Launcher.NAME)) continue; fs.writeFileSync(f, '\ufeff' + text(process.execPath, Launcher.install(startJs, dir)), 'utf16le'); done.push(path.basename(f)); } catch (e) {}
  }
  return done;
}

// The launcher took the task and the start-at-login entry away because the plugin was not installed (lib/launcher.js),
// and now a board is starting, of a plugin that is installed (a board left running after the plugin was removed, started
// again from what is left in the cache, is not: the note stays). What was on is put back, tried once: the note goes
// either way, so that nothing is turned on at a later start over what you set in between.
// -> null (nothing to put back, or not installed) | text
function restoreRemoved(startJs, K, A, note = path.join(DATA_DIR, Launcher.REMOVED), installed = () => !!Launcher.where({ startJs }).startJs) {
  let was; try { was = JSON.parse(fs.readFileSync(note, 'utf8')); } catch (e) { return null; }
  if (!installed()) return null;
  const done = [];
  const put = (name, on, X) => { if (!on || !X) return; if (X.isOn()) return done.push(name + ' already on'); const r = X.set(true, startJs); if (r && r.ok && r.on !== false) done.push(name + ' on again'); else done.push(name + ' not put back: ' + String((r && r.error) || '').slice(0, 120)); };
  put('keep-alive', was && was.keep, K || module.exports); put('start at login', was && was.start, A);
  try { fs.unlinkSync(note); } catch (e) {}
  return done.join('; ') || 'nothing was on';
}

// On from the start on a computer where the board was never run (asked 2026-12-25: a board that stops takes the
// schedules, the inbox and the watching of stopped sessions with it and tells no one; it was off until switched on in
// the settings, which few find). The mark is left when the board's key is first made on a computer with no board data
// (server.js getToken); the board's first start turns the task on and takes the mark away. A computer that had the
// board before has no mark: what is set there stays as it is. Not turned on: the mark stays, tried at the next start;
// the switch in the settings pressed either way takes it away (server.js) - then it is yours.
// -> 'on' | 'already' | 'failed: <why>' | null (no mark: not a new install)
const NEW_MARK = path.join(DATA_DIR, 'new-install');
function markNew(mark = NEW_MARK) { try { fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, String(Date.now())); } catch (e) {} }
function forgetNew(mark = NEW_MARK) { try { fs.unlinkSync(mark); } catch (e) {} }
function firstStart(startJs, K, mark = NEW_MARK) {
  K = K || module.exports;
  if (!fs.existsSync(mark)) return null;
  if (K.isOn()) { forgetNew(mark); return 'already'; }
  const r = K.set(true, startJs);
  if (r && r.ok && r.on !== false) { forgetNew(mark); return 'on'; }
  return 'failed: ' + String((r && r.error) || 'not turned on').slice(0, 200);
}

module.exports = { isOn, set, refresh, script, migrate, restoreRemoved, firstStart, markNew, forgetNew, NEW_MARK, TASK, VBS, STOPPED_MARK, RESTARTING, RESTARTING_MS, EVERY_MIN };
