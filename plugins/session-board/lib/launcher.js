'use strict';
// What the keep-alive task and the start-at-login entry run, instead of the plugin's own start.js:
//     node ~/.claude/session-board/launcher.js keep     every ten minutes   ->  node <start.js> --keepalive
//     node ~/.claude/session-board/launcher.js login    when you sign in    ->  node <start.js>
// It is a copy of this file, kept in the board's data folder, which stays where it is: the plugin's folder is another
// one after every update, and is gone when the plugin is removed. Two things follow from running from there:
//   - the plugin was updated while the board was not running: the start.js written down is gone, the one Claude Code
//     has installed now is found and run (before, the task ran a file that was not there until the board was started
//     by hand);
//   - the plugin was removed: nobody runs a clean-up for that (asked 2026-12-25), so the task cleans up after itself.
//     Three runs in a row, over twenty minutes or more, in which Claude Code's record of installed plugins has no
//     session-board in it: the scheduled task, the start-at-login entry and this file are taken away. The board's
//     data is left as it is. What was on is written down (launcher-removed.json); a board started again later
//     (installed again) puts it back (keepalive.js restoreRemoved).
// Not counted as removed: the record could not be read or is half written; it has session-board in it, whatever is on
// disk; the start.js written down is a checkout (not under plugins/cache) and is still there - that one is what is run,
// also with a version installed beside it.
//
// Only what node has built in: this file runs with nothing of the plugin beside it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const TASK = 'SessionBoardKeepAlive';                // = keepalive.js TASK
const LABEL = { login: 'com.fulin.session-board', keep: 'com.fulin.session-board.keepalive' };   // = mac.js LABEL
const STARTUP_NAME = 'session-board.vbs';            // = autostart.js NAME
const VBS_NAME = 'keepalive.vbs';                    // = keepalive.js VBS
const NAME = 'launcher.js';
const STATE = 'launcher.json';
const REMOVED = 'launcher-removed.json';
const MISSES = 3;
const SPAN_MS = 20 * 60000;
const CACHE = /[\\/]plugins[\\/]cache[\\/]/i;        // where Claude Code keeps what it installed

const dataDir = (home = os.homedir()) => path.join(home, '.claude', 'session-board');
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const vcmp = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true });
const drop = (p) => { try { fs.unlinkSync(p); return true; } catch (e) { return false; } };

// Claude Code's records of installed plugins on this computer: the usual one, and the one of the configuration folder
// the board was started under when that is another.
function pluginFiles(home = os.homedir(), cfg = process.env.CLAUDE_CONFIG_DIR) {
  const out = [path.join(home, '.claude', 'plugins', 'installed_plugins.json')];
  if (cfg) { const f = path.join(cfg, 'plugins', 'installed_plugins.json'); if (!out.some((x) => same(x, f))) out.push(f); }
  return out;
}

// <cfg>/plugins/cache/<marketplace>/<plugin>/<version>/scripts/start.js -> <cfg>/plugins/installed_plugins.json: the record
// of the configuration folder a start.js was installed under, whichever that is ('' for one not in a cache).
function recordOf(startJs) { const m = CACHE.exec(String(startJs || '')); return m ? path.join(String(startJs).slice(0, m.index), 'plugins', 'installed_plugins.json') : ''; }

// Copies this file into the data folder and writes down which start.js to run, and the records to look in: the ones
// given, and the ones written down before (a board started by this launcher has no CLAUDE_CONFIG_DIR of its own).
// -> the copy's path
function install(startJs, dir = dataDir(), plugins = pluginFiles()) {
  fs.mkdirSync(dir, { recursive: true });
  const to = path.join(dir, NAME);
  if (!same(to, __filename)) fs.copyFileSync(__filename, to);
  const before = readJson(path.join(dir, STATE)); const all = plugins.slice();
  for (const f of (before && Array.isArray(before.plugins) ? before.plugins : [])) if (typeof f === 'string' && !all.some((x) => same(x, f))) all.push(f);
  fs.writeFileSync(path.join(dir, STATE), JSON.stringify({ startJs, plugins: all }));
  return to;
}

// One record. -> {entries: n, starts: [{p, v}]} | null (could not be read, or is not JSON at this moment)
function recorded(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? { entries: 0, starts: [] } : null; }
  let j; try { j = JSON.parse(text); } catch (e) { return null; }
  if (!j || typeof j !== 'object') return null;
  const r = { entries: 0, starts: [] };
  for (const [id, list] of Object.entries(j.plugins || {})) {
    if (id !== 'session-board' && !id.startsWith('session-board@')) continue;
    for (const it of Array.isArray(list) ? list : []) {
      if (!it || !it.installPath) continue;
      r.entries++;
      const p = path.join(it.installPath, 'scripts', 'start.js');
      if (fs.existsSync(p)) r.starts.push({ p, v: String(it.version || '') });
    }
  }
  return r;
}

// -> {startJs} | {unknown: true} (cannot tell: nothing run, nothing counted) | {missing: true} (not installed)
function where(state) {
  const files = (Array.isArray(state.plugins) && state.plugins.length ? state.plugins : pluginFiles()).slice();
  const own = recordOf(state.startJs); if (own && !files.some((x) => same(x, own))) files.push(own);
  const checkout = !!state.startJs && !CACHE.test(state.startJs) && fs.existsSync(state.startJs);
  if (checkout) return { startJs: state.startJs };   // (also when a version is installed beside it: the one the board was last started from, as it was before)
  let unknown = false; let entries = 0; let starts = [];
  for (const f of files) { const r = recorded(f); if (!r) unknown = true; else { entries += r.entries; starts = starts.concat(r.starts); } }
  if (starts.length) return { startJs: (starts.find((x) => same(x.p, state.startJs)) || starts.sort((a, b) => vcmp(b.v, a.v))[0]).p };
  return unknown || entries ? { unknown: true } : { missing: true };
}

// Takes away what would go on running with no board installed. -> {keep, start}: what was on
function remove(mode, e) {
  const was = { keep: false, start: false, at: e.now };
  const sh = (file, args) => { try { e.exec(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }); return true; } catch (x) { return false; } };
  // (a second try, after a task that would not be deleted: what the first one found on stays written down)
  const before = readJson(path.join(e.dir, REMOVED)) || {};
  const note = () => { was.keep = was.keep || before.keep === true; was.start = was.start || before.start === true; try { fs.writeFileSync(path.join(e.dir, REMOVED), JSON.stringify(was)); } catch (x) {} };
  // Is the task there? schtasks answers 1 when it is not; anything else that goes wrong (it took too long, it could not
  // be run) is not an answer: nothing of the task's is taken away on that. -> true | false | null (not known)
  const task = () => { try { e.exec('schtasks.exe', ['/Query', '/TN', TASK], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }); return true; } catch (x) { return x && x.status === 1 ? false : null; } };
  if (e.platform === 'win32') {
    const startup = e.appdata ? path.join(e.appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', STARTUP_NAME) : '';
    const there = task(); was.keep = there !== false;
    was.start = !!startup && fs.existsSync(startup);
    note();
    if (startup) drop(startup);
    // (the task not deleted: its files stay, so that it runs this again and tries again, and no window says a file is missing)
    if (there === null || (there && !sh('schtasks.exe', ['/Delete', '/TN', TASK, '/F']))) { was.failed = true; return was; }
    drop(path.join(e.dir, VBS_NAME));
  } else if (e.platform === 'darwin') {
    const file = (k) => path.join(e.home, 'Library', 'LaunchAgents', LABEL[k] + '.plist');
    was.keep = fs.existsSync(file('keep')); was.start = fs.existsSync(file('login'));
    note();
    const mine = mode === 'keep' ? 'keep' : 'login'; const other = mine === 'keep' ? 'login' : 'keep';
    sh('launchctl', ['unload', file(other)]); drop(file(other));
    drop(file(mine)); drop(path.join(e.dir, STATE)); drop(path.join(e.dir, NAME));
    sh('launchctl', ['remove', LABEL[mine]]);        // last: it ends the job this very run belongs to
    return was;
  } else note();
  drop(path.join(e.dir, STATE)); drop(path.join(e.dir, NAME));
  return was;
}

// One run. -> {ran: startJs} | {unknown: true} | {missing: n} | {removed: {keep, start}}
function run(mode, o = {}) {
  const home = o.home || os.homedir();
  const e = { home, dir: o.dir || dataDir(home), platform: o.platform || process.platform, appdata: o.appdata !== undefined ? o.appdata : process.env.APPDATA,
    now: o.now || Date.now(), exec: o.exec || cp.execFileSync, spawnSync: o.spawnSync || cp.spawnSync };
  const stateFile = path.join(e.dir, STATE);
  const state = readJson(stateFile) || {};
  const save = (s) => { try { fs.writeFileSync(stateFile, JSON.stringify(s)); } catch (x) {} };
  const w = where(state);
  if (w.startJs) {
    if (state.misses || !same(w.startJs, state.startJs)) save({ startJs: w.startJs, plugins: state.plugins });
    e.spawnSync(process.execPath, [w.startJs].concat(mode === 'keep' ? ['--keepalive'] : []), { stdio: 'ignore', windowsHide: true, timeout: 180000 });
    return { ran: w.startJs };
  }
  if (w.unknown) return { unknown: true };
  const misses = (state.misses || 0) + 1; const since = state.since || e.now;
  if (misses >= MISSES && e.now - since >= SPAN_MS) { const was = remove(mode, e); if (was.failed) save(Object.assign({}, state, { misses, since })); return { removed: was }; }
  save(Object.assign({}, state, { misses, since }));
  return { missing: misses };
}

module.exports = { run, install, where, recorded, recordOf, pluginFiles, dataDir, VBS_NAME, NAME, STATE, REMOVED, TASK, LABEL, STARTUP_NAME, MISSES, SPAN_MS };
if (require.main === module) { try { run(process.argv[2] === 'keep' ? 'keep' : 'login'); } catch (e) {} }
