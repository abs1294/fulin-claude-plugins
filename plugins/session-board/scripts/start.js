'use strict';
// Start (or find) the session-board server and print its URL.
//   node start.js            start if not running, print the URL
//   node start.js --open     same, then open the URL in the default browser
//   node start.js --status   print whether it is running; exit 1 if not, or if it does not answer ("not answering")
//   node start.js --stop     ask the running server to exit
// Something on its port that takes the connection and does not answer (the board stopping, or busy) is not taken for not running:
// given 15 s to answer or go; still there, nothing is stopped or started, which is said (exit 1; --keepalive: nothing said, exit 0).
//   node start.js --after <pid>   wait for that board process to end, then start (what the board's 「有新版本，點我更新」 runs)
//   node start.js --refresh  bring the installed plugins of this marketplace up to date (plugin-manager's update-all.js,
//                            the same as the board's own "update plugins"), restart the board so it runs what is on
//                            disk now, and say whether it is reachable on Tailscale again. While a conversation on the
//                            board would lose work, the board is not restarted now: it waits for them by itself (up to
//                            30 minutes) and restarts then, and this ends at once saying so ("restart queued").
//                            A board already running the version on disk is left running - only its page is opened
//                            (asked 2026-12-25: every /session-board restarted it, and a restart ends what the
//                            conversations on it have going in the background). --restart with it: restarted all the same.
// The server is started detached, so it outlives the session that started it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { getToken, portFromArgs, boardEnv, HOST, DATA_DIR } = require('../server');

// Windows and macOS (lib/mac.js). Elsewhere it is not known to work.
if (process.platform !== 'win32' && process.platform !== 'darwin') { console.error('session-board 支援 Windows 與 macOS（這台是 ' + process.platform + '）。'); process.exit(1); }
const port = portFromArgs(process.argv);
const args = new Set(process.argv.slice(2));
const LOG = path.join(DATA_DIR, 'server.log');
// A board stopped on purpose is marked, so that the keep-alive task (lib/keepalive.js) leaves it stopped.
const { STOPPED_MARK, RESTARTING, RESTARTING_MS } = require('../lib/keepalive');
const markStopped = () => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(STOPPED_MARK, String(Date.now())); } catch (e) {} };

function request(method, p, token, body, waitMs) {
  return new Promise((resolve) => {
    // 5 s: a board just started, or busy with a moment's work, answers late; given up on, it is taken for not running,
    // and a second one is started that cannot get the port (seen 2026-11-19 with 1.5 s)
    const req = http.request({ host: HOST, port, path: p, method, timeout: waitMs === undefined ? 5000 : Math.min(5000, Math.max(100, waitMs)),   // (time all but up: 100 ms, not 5 s or a throw - review 2026-12-06)
      headers: token ? { 'x-board-token': token, 'content-type': 'application/json' } : {} }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(d) }); } catch (e) { resolve({ status: res.statusCode, body: null }); } });
    });
    request.slow = false;   // there, but not answering in time: not the same as nobody there
    req.on('timeout', () => { request.slow = true; req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end(method === 'POST' ? JSON.stringify(body || {}) : undefined);
  });
}

async function ping(waitMs) {
  const r = await request('GET', '/api/ping', null, null, waitMs);
  return r && r.body && r.body.app === 'session-board' ? r.body : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Asks the board again every stepMs until want(its answer) - null when none answers - or ms have passed, each ask given no
// longer than the time left: a board taking the connection and never answering cannot stretch the wait (review
// 2026-12-06: 60 asks of up to 5 s each were 'up to 30 s'). -> the last answer
// Watched until it stops: one ask that got no answer is not taken as stopped - asked once more, as before 0.55.1 (review
// 2026-12-06: a board slow for a moment was taken as stopped). -> null once stopped, else its last answer
// One that takes the connection and does not answer in time is still there: it waits for what it runs to end (lib/endtree.js)
async function stopsWithin(ms, stepMs) {
  const still = (x) => x || (request.slow ? { slow: true } : null);
  return still(await watch(ms, stepMs, (x) => !still(x))) || still(await ping());
}
async function watch(ms, stepMs, want) {
  const until = Date.now() + ms;
  for (;;) {
    const b = await ping(Math.max(100, until - Date.now()));
    if (want(b) || Date.now() >= until) return b;
    await sleep(Math.min(stepMs, Math.max(0, until - Date.now())));
  }
}
// Where the server is started from: this plugin's folder, or after --refresh the newest installed version's
let boardRoot = path.join(__dirname, '..');

(async () => {
  const token = getToken();
  const url = `http://${HOST}:${port}/?t=${token}`;
  // --after <pid>: started by the board itself (server.js /api/restart) just before it ends: wait for that process to be
  // gone (up to 30 s), then start as usual - from this folder, which the board chose as the newest installed version.
  const ai = process.argv.indexOf('--after'), after = ai >= 0 ? Number(process.argv[ai + 1]) : 0;
  if (Number.isInteger(after) && after > 0) {
    const alive = () => { try { process.kill(after, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    for (let i = 0; i < 150 && alive(); i++) await sleep(200);
    await watch(5000, 200, (b) => !b);   // its port let go too
  }
  let running = await ping();
  // something takes the connection and does not answer in time: the board, waiting for what it runs to end as it stops, or busy.
  // Not the same as not running: until it answers or is gone, 15 s at most, the 5 s just waited among them (--status says so now)
  if (!running && request.slow && !args.has('--status')) running = await watch(10000, 500, (b) => !!b || !request.slow);
  const deaf = !running && request.slow ? 'something is on port ' + port + ' but does not answer - the board may be stopping, or busy; try again in a moment. See ' + LOG : '';
  if (deaf && args.has('--keepalive')) return;
  if (deaf && !args.has('--status')) { console.error('not answering: ' + deaf); process.exit(1); }   // (a second one would not get the port)

  if (args.has('--status')) {
    if (deaf) { console.log('not answering: ' + deaf); process.exit(1); }
    console.log(running ? `running  version=${running.version} pid=${running.pid}  ${url}` : 'not running');
    process.exit(running ? 0 : 1);
  }
  let queued = false;   // --refresh: the board restarts by itself once what is in the way is done
  if (args.has('--refresh')) {
    // 1. the plugins. Given 110 s: this runs inside a skill's "!" command, whose own time limit is not known here
    //    (HYPOTHESIS: about two minutes) - cut off by that, it would say nothing; cut off by this, it says so. Seen
    //    2026-11-19: about 50 s with updates to make. Run again, update-all compares every install with the newest
    //    version again, so what was brought up to date is not done twice (an install cut off half way: HYPOTHESIS that
    //    it shows as behind and is done again). Stopped this way, `claude plugin update` started by it may still be
    //    running: the board is then not restarted, so it does not start from a folder being written.
    const Plugins = require('../lib/plugins');
    const pm = Plugins.rootOf('plugin-manager', Plugins.installed());
    if (!pm) console.log('plugins: not updated - plugin-manager is not installed on this computer (it is optional: update a fulin plugin with claude plugin update <name>@fulin-plugins)');
    else {
      const u = spawnSync(process.execPath, [path.join(pm, 'scripts', 'update-all.js'), '--apply', '--json'], { encoding: 'utf8', timeout: 110000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      const timedOut = !!(u.error && u.error.code === 'ETIMEDOUT');
      const x = timedOut ? { ok: false, error: 'took over 110 s and was stopped (an install it started may still be going)', restart: [] }
        : Plugins.updateResult(u.stdout, u.status, u.stderr || (u.error && u.error.message));
      console.log(x.ok ? 'plugins: ' + (x.summary || 'all up to date') : 'plugins: update failed - ' + x.error);
      if (timedOut) { console.log(running ? 'board: NOT restarted - it keeps running ' + running.version + '. Run /session-board again in a minute or two.' : 'board: NOT started (it was not running) - run /session-board again in a minute or two.'); process.exit(2); }
      if (x.restart.length) console.log('plugins: Claude Code sessions to start again for the new versions: ' + x.restart.join(', '));
      // session-board itself may be one of those updated: a new version is a new folder, so the start below runs the
      // newest one (on the developer's machine, the monorepo copy - the same as here)
      boardRoot = Plugins.rootOf('session-board', Plugins.installed(), path.join(__dirname, '..')) || boardRoot;
    }
    // 2. the board started again, so it runs the code on disk now - asked of the board itself (server.js /api/restart
    //    sameToo), as the conversation this runs in (asked 2026-12-05: 「不要被你自己卡住」 - typed in a conversation on the
    //    board, /session-board was always refused: that conversation was working, running it). Anything in the way,
    //    this conversation's own reply too, the board waits for by itself (whenIdle) and then restarts; this ends at once,
    //    so nothing is left waiting here. Asked a few times: right after the update the board can be slow to answer
    //    (seen 2026-11-19: no answer within the 1.5 s the request waits).
    //    Not when it already runs the version that is on disk (after the update above): there is nothing newer to run,
    //    and a restart is not free. --restart asks for it all the same (code changed on disk with the version left as
    //    it was: a plugin being worked on).
    const onDisk = (() => { try { return JSON.parse(fs.readFileSync(path.join(boardRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch (e) { return ''; } })();
    const same = !!(running && onDisk && running.version === onDisk && !args.has('--restart'));
    if (same) console.log('board: already running ' + running.version + ', the version on disk - left running, not restarted (to restart it all the same: node start.js --refresh --restart)');
    if (running && !same) {
      const me = process.env.CLAUDE_CODE_SESSION_ID || '';
      let q = null;
      // An ask with no answer may have been done, its answer lost: asked again, a new board already up would restart again
      // (review 2026-12-05). So after one, the board is watched, not asked: a new one answering - it was done; the same one
      // saying it waits to restart (restartQueued) - it was queued; the same one restarting (restarting: its last 300 ms) or
      // none answering (between the old one and the new) - watched on; the same one with nothing going on - it
      // never got there, and it is asked again (up to 4 asks).
      // All of it within 35 s (review 2026-12-06: 4 asks each with its own 30 s could take over two minutes, and this runs
      // after the plugins' update, inside a skill's "!" command whose time limit is not known here)
      const until = Date.now() + 35000, left = () => until - Date.now();
      const ask = () => request('POST', '/api/restart', token, { sameToo: true, whenIdle: true, from: me }, left());
      for (let i = 0; i < 4 && !q && left() > 0; i++) {
        q = await ask(); if (q || left() <= 0) break;
        const b = await watch(left(), 500, (x) => !!x && (x.pid !== running.pid || !!x.restartQueued || !x.restarting));
        if (!b || (b.pid === running.pid && !b.restartQueued && b.restarting)) break;   // the time up and no telling what became of it: said below, not asked again
        if (b.pid !== running.pid) q = { status: 200, body: { ok: true, restarted: true, from: running.version, to: b.version } };
        else if (b.restartQueued) q = { status: 202, body: { ok: true, queued: true, active: [] } };
        // else: the same one, nothing going on - it never got there: asked again
      }
      if (q && q.status === 202 && q.body && q.body.queued) {
        const act = q.body.active || [];
        console.log('board: restart queued - it keeps running ' + running.version + ' until ' + (act.length ? 'these are' : 'the conversations working on it are') + ' done, then restarts by itself' + (q.body.waitMinutes ? ' (it waits up to ' + q.body.waitMinutes + ' minutes)' : '') + (act.length ? ':' : ''));
        for (const a of act) console.log('  - ' + a.status + ': ' + (me && a.sessionId === me ? 'this conversation (once this reply is over)' : String(a.title || a.sessionId).slice(0, 60)));
        queued = true;
      } else if (q && q.status === 200 && q.body && q.body.restarted) {
        // the board's own helper starts the new one: waited for here, up to 30 s
        // (a conversation that began working in its last moment: called off and waited for again - it says restartQueued)
        const w = await watch(30000, 500, (x) => !!x && (x.pid !== running.pid || !!x.restartQueued));
        const back = w && w.pid !== running.pid ? w : null, later = !!(w && !back && w.restartQueued);
        if (later) {
          console.log('board: restart queued - a conversation began working just as it was restarting; it keeps running ' + running.version + ' until that is done, then restarts by itself');
          queued = true;
        } else if (!back) { console.error('board: asked to restart (' + q.body.from + ' -> ' + q.body.to + ') but no new one answered within 30 s. See ' + LOG); process.exit(1); }
        else { console.log('board: restarted ' + running.version + ' -> ' + back.version); running = back; }
      } else if (!q) {
        // never stopped on a guess: it may have restarted, or be about to
        console.error('board: no answer to the request to restart (gave it 35 s) - it may still restart by itself. See whether it did with: node start.js --status. See ' + LOG); process.exit(1);
      } else if (q.status === 409 && q.body && q.body.error) {
        console.log('board: NOT restarted - ' + q.body.error); process.exit(2);
      } else {
        // a board from before 0.55.0 (it knows neither sameToo nor whenIdle: it answers something else) -
        // stopped as before 0.55.0 - never forced (anything working: refused, said, nothing stopped) - and started below
        let r = null;
        for (let i = 0; i < 4 && !r; i++) { r = await request('POST', '/api/shutdown', token, { force: false }); if (!r) await sleep(1000); }
        if (!r) { console.error('board: no answer to the request to stop; it keeps running ' + running.version); process.exit(1); }
        if (r && r.status === 409 && r.body && Array.isArray(r.body.active)) {
          console.log('board: NOT restarted - ' + r.body.active.length + ' conversation(s) on it would lose work:');
          for (const a of r.body.active) console.log('  - ' + a.status + ': ' + String(a.title || a.sessionId).slice(0, 60));
          console.log('It keeps running ' + running.version + '. Run /session-board again once they are done (an assistant must not add --force on its own).');
          process.exit(2);
        }
        if (await stopsWithin(15000, 150)) { console.error('board: asked to stop (answer ' + r.status + ') but still running after 15 s'); process.exit(1); }
        console.log('board: stopped ' + running.version + ', starting again');
        running = null;
      }
    }
  }
  if (args.has('--stop')) {
    if (!running) { markStopped(); console.log('not running'); return; }
    // The server refuses to stop while a conversation it runs is working or has
    // background work going: stopping would end that work. --force overrides.
    const r = await request('POST', '/api/shutdown', token, { force: args.has('--force') });
    if (r && r.status === 409 && r.body && Array.isArray(r.body.active)) {
      console.log('NOT stopped: ' + r.body.active.length + ' conversation(s) on the board would lose work:');
      const word = { busy: 'working', waiting: 'waiting for your answer', background: 'has background work running' };
      for (const a of r.body.active) console.log('  - ' + (word[a.status] || a.status) + (a.tasks ? ' (' + a.tasks + ' task(s))' : '') + ': ' + String(a.title || a.sessionId).slice(0, 60));
      // Read by whoever ran it - often an assistant asked to "close the board": the choice to end that work is the user's.
      console.log('Wait for them to finish. --force stops anyway and ends that work; add it only when the user has said to stop regardless (an assistant must not add it on its own - tell the user this list instead).');
      process.exit(2);
    }
    // Marked as soon as it agrees: run in a conversation on the board, this is ended along with that conversation, before the board is gone
    const agreed = !!r && r.status === 200; if (agreed) markStopped();
    const still = await stopsWithin(15000, 150);   // (conversations and sign-ins still going are ended first: lib/endtree.js together, 13 s at most)
    if (!still) markStopped(); else if (agreed) { try { fs.unlinkSync(STOPPED_MARK); } catch (e) {} }
    console.log(still ? 'still running' : 'stopped');
    return;
  }
  // --keepalive: what the scheduled task runs every few minutes. Nothing to do when the board is there, or when it
  // was stopped on purpose. Any other start means you want it running: the mark goes.
  const restarting = (() => { try { return Date.now() - fs.statSync(RESTARTING).mtimeMs < RESTARTING_MS; } catch (e) { return false; } })();
  if (args.has('--keepalive')) { if (running || fs.existsSync(STOPPED_MARK) || restarting) return; }
  else { try { fs.unlinkSync(STOPPED_MARK); } catch (e) {} }
  if (!args.has('--keepalive')) { try { fs.unlinkSync(RESTARTING); } catch (e) {} }

  if (!running) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // The log only ever gets a start line and crash output; start it over once it passes 1 MB.
    try { if (fs.statSync(LOG).size > 1048576) fs.truncateSync(LOG, 0); } catch (e) {}
    const out = fs.openSync(LOG, 'a');
    const child = spawn(process.execPath, [path.join(boardRoot, 'server.js'), '--port', String(port)],
      { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: boardEnv(process.env, !args.has('--after') || args.has('--boot-env')) });
    child.unref();
    running = await watch(6000, 150, (x) => !!x);
    if (!running) {
      console.error(`session-board did not start. See ${LOG}`);
      process.exit(1);
    }
  }
  console.log(`session-board ${running.version} (pid ${running.pid})`);
  // A server started before a plugin update keeps serving the old code.
  const mine = require(path.join(boardRoot, '.claude-plugin', 'plugin.json')).version;
  if (running.version !== mine && !queued) console.log(`NOTE: the running server is ${running.version}, this plugin is ${mine}. Run with --stop, then start again, to switch.`);
  console.log(url);
  // 3. Tailscale: the board listens there again by itself when the setting is on (server.js keepRemote); wait for it a little
  if (args.has('--refresh') && queued) console.log('tailscale: not checked now - the board listens there again by itself once it has restarted');
  else if (args.has('--refresh')) {
    let rm = null;
    for (let i = 0; i < 20; i++) {
      const c = await request('GET', '/api/config', token);
      rm = c && c.body && c.body.remote;
      if (!rm || !rm.on || rm.listening) break;
      await sleep(500);
    }
    if (!rm) console.log('tailscale: could not ask the board');
    else if (!rm.on) console.log('tailscale: off (reaching the board from other devices is switched off in its settings)');
    else if (rm.listening) console.log('tailscale: listening on http://' + rm.ip + ':' + port + '/' + (rm.name ? ' (' + rm.name + ')' : ''));
    else console.log('tailscale: not listening yet' + (rm.error ? ' - ' + rm.error : '') + ' (the board tries again by itself every so often)');
  }
  if (args.has('--open')) {
    // "start" needs the empty title argument, or it takes the URL as the title.
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    else spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  }
})();
