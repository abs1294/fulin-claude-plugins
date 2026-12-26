'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// start.js --refresh (what /session-board runs) asks the board to restart itself as the conversation it runs in (asked
// 2026-12-05: 「不要被你自己卡住」): never refused for being that conversation; anything in the way, the board waits for.
// Run against a stand-in board on a free port, with a made-up home, from a copy of this plugin with no plugin-manager beside
// it (in the repo, the real plugin-manager beside it would update plugins with that made-up home - review 2026-12-06).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

let START = null;
function startJs() {   // this plugin, copied once (tests and node_modules left out) into a folder of its own
  if (START) return START;
  const from = path.join(__dirname, '..'), to = path.join(tmpDir('sb-refresh-root-'), 'session-board');
  fs.cpSync(from, to, { recursive: true, filter: (p) => !/[\\/](tests|node_modules)([\\/]|$)/.test(path.relative(from, p) ? '/' + path.relative(from, p) : '') });
  return (START = path.join(to, 'scripts', 'start.js'));
}
const { freePort } = require('./_tmp');   // skips the ports browsers and fetch refuse

// a stand-in board: answers ping, restart and config as told; what it was asked is kept
async function board(onRestart, pingExtra, opts) {
  opts = opts || {};   // stopBlip: /api/shutdown answers ok, but it keeps running and misses one ping just after (busy for a moment)
  const seen = []; let pid = 111, gone = false, hung = false, queued = false, blip = 0;   // gone: between the old board and the new one (no board answers); hung: takes the connection, never answers; queued: its ping says a restart is queued
  if (opts.closing || opts.back || opts.deaf) hung = true;   // closing: on its way out as this begins, gone after that many ms; back: answers again after them; deaf: never
  if (opts.back) setTimeout(() => { hung = false; }, opts.back);
  const s = http.createServer((req, res) => {
    let d = ''; req.on('data', (c) => { d += c; });
    req.on('end', () => {
      const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (hung) { if (req.url !== '/api/ping') seen.push({ url: req.url, body: d ? JSON.parse(d) : null }); return; }   // (an ask after it still counted)
      if (req.url === '/api/ping' && blip > 0) { blip--; return json(503, {}); }
      if (req.url === '/api/ping') return gone ? json(503, {}) : json(200, Object.assign({ app: 'session-board', version: '9.9.9', pid }, queued ? { restartQueued: true } : {}, pingExtra || {}));
      if (req.url === '/api/config') return json(200, { remote: { on: false } });
      if (req.url === '/api/auto') return json(200, opts.held ? { ok: true, held: opts.held } : { ok: true });   // (only looked at: not kept)
      seen.push({ url: req.url, body: d ? JSON.parse(d) : null });
      if (req.url === '/api/restart') {
        const a = onRestart(JSON.parse(d));
        // never answered: restarted (the old one gone, the new one up after 6 s - past the 5 s the ask waits), never got
        // there (nothing changes), or no telling (no board answers again)
        if (a === 'restarted, answer lost') { gone = true; setTimeout(() => { gone = false; pid = 333; }, 6000); return; }
        if (a === 'never got there') return;
        if (a === 'no telling') { gone = true; return; }
        if (a === 'hung') { hung = true; return; }
        if (a === 'queued, answer lost') { queued = true; return; }
        const [st, o, newPid] = a; if (newPid) setTimeout(() => { pid = newPid; }, 300); return json(st, o);
      }
      if (req.url === '/api/shutdown' && opts.busy) { json(200, { ok: true }); hung = true; setTimeout(() => { s.closeAllConnections(); s.close(); }, opts.busy); return; }
      if (req.url === '/api/shutdown' && opts.agrees) return json(200, { ok: true });   // agrees, and is still there a while
      if (req.url === '/api/shutdown' && opts.stopBlip) { blip = 1; return json(200, { ok: true }); }
      if (req.url === '/api/shutdown') return json(409, { ok: false, active: [{ sessionId: 'x', status: 'busy', title: '舊版擋住' }] });
      json(404, {});
    });
  });
  const port = await freePort(); await new Promise((r) => s.listen(port, '127.0.0.1', r));
  if (opts.closing) setTimeout(() => { s.closeAllConnections(); s.close(); }, opts.closing);
  return { s, port, seen };
}
function run(port, env, args) {
  const home = tmpDir('sb-refresh-');
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [startJs(), ...(args || ['--refresh']), '--port', String(port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home, CLAUDE_CODE_SESSION_ID: '' }, env), windowsHide: true });
    let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
    p.on('exit', (code) => { fs.rmSync(home, { recursive: true, force: true }); resolve({ code, out }); });
  });
}

test('in the way (this conversation\'s reply among them): queued on the board, said so, and it ends at once', async () => {
  const b = await board(() => [202, { ok: true, restarted: false, queued: true, waitMinutes: 30, active: [{ sessionId: 'me-1', status: 'busy', title: '我' }, { sessionId: 'o', status: 'background', title: '別的對話' }] }]);
  try {
    const t0 = Date.now(), r = await run(b.port, { CLAUDE_CODE_SESSION_ID: 'me-1' });
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(Date.now() - t0 < 15000, 'nothing waits here');
    assert.deepStrictEqual(b.seen.map((x) => [x.url, x.body]), [['/api/restart', { sameToo: true, whenIdle: true, from: 'me-1' }]], 'asked as this conversation; never stopped');
    assert.match(r.out, /board: restart queued - it keeps running 9\.9\.9 .* up to 30 minutes/);
    assert.match(r.out, /- busy: this conversation \(once this reply is over\)/);
    assert.match(r.out, /- background: 別的對話/);
    assert.match(r.out, /tailscale: not checked now/);
    assert.doesNotMatch(r.out, /NOTE: the running server/);
  } finally { b.s.close(); }
});

// (asked 2026-12-25: /session-board restarted the board every time, the same version or not)
test('already running the version on disk: left running, only told and opened; --restart restarts it all the same', async () => {
  const mine = require('../.claude-plugin/plugin.json').version;
  const b = await board(() => [200, { ok: true, restarted: true, from: mine, to: mine }, 222], { version: mine });
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual(b.seen, [], 'nothing asked of the board: not restarted, not stopped');
    assert.match(r.out, /board: already running .* left running, not restarted/);
    assert.match(r.out, new RegExp('session-board ' + mine.replace(/\./g, '\\.') + ' \\(pid 111\\)'));
    assert.match(r.out, /http:\/\/127\.0\.0\.1:\d+\/\?t=/);
    assert.match(r.out, /tailscale: off/, 'still told whether it is reachable');
    const again = await run(b.port, {}, ['--refresh', '--restart']);
    assert.strictEqual(again.code, 0, again.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart'], 'asked for: restarted');
    assert.match(again.out, /board: restarted /);
  } finally { b.s.close(); }
});

test('nothing in the way: restarted by the board\'s own helper, the new one waited for', async () => {
  const b = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.9.9' }, 222]);
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /board: restarted 9\.9\.9 -> 9\.9\.9/);
    assert.match(r.out, /session-board 9\.9\.9 \(pid 222\)/);
    assert.match(r.out, /tailscale: off/);
  } finally { b.s.close(); }
});

test('restarting, then called off in its last moment (a conversation began working): said it waits, not a failure', async () => {
  const b = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.9.9' }], { restartQueued: true });
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /board: restart queued - a conversation began working just as it was restarting/);
    assert.doesNotMatch(r.out, /no new one answered/);
    assert.match(r.out, /tailscale: not checked now/);
  } finally { b.s.close(); }
});

test('restarted, but its answer never came, and for a while no board answers: watched until the new one, not asked again (review 2026-12-05/06: asked again, it restarted again)', async () => {
  const b = await board(() => 'restarted, answer lost');
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart'], 'asked once');
    assert.match(r.out, /board: restarted 9\.9\.9 -> 9\.9\.9/);
    assert.match(r.out, /\(pid 333\)/);
  } finally { b.s.closeAllConnections(); b.s.close(); }
});

test('an ask that never got there (the same board, nothing going on): asked again', async () => {
  let n = 0;
  const b = await board(() => (++n === 1 ? 'never got there' : [200, { ok: true, restarted: true, from: '9.9.9', to: '9.9.9' }, 222]));
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart', '/api/restart']);
    assert.match(r.out, /board: restarted 9\.9\.9 -> 9\.9\.9/);
  } finally { b.s.closeAllConnections(); b.s.close(); }
});

test('no answer, and no telling what became of it: said, never stopped on a guess', async () => {
  const b = await board(() => 'no telling');
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 1, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart'], 'asked once, no /api/shutdown');
    assert.match(r.out, /board: no answer to the request to restart \(gave it 35 s\)/);
  } finally { b.s.closeAllConnections(); b.s.close(); }
});

test('no answer, and the board takes every ask after it and never answers: still given up after 35 s in all (review 2026-12-06: each ask could wait 5 s, 60 of them; then asks and watches added up)', async () => {
  const b = await board(() => 'hung');
  try {
    const t0 = Date.now(), r = await run(b.port);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /board: no answer to the request to restart \(gave it 35 s\)/);
    assert.ok(Date.now() - t0 < 45000, '35 s in all, not minutes: ' + (Date.now() - t0) + ' ms');
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart']);
  } finally { b.s.closeAllConnections(); b.s.close(); }
});

test('a board from before (no sameToo / whenIdle: it says restarted false): stopped as before, and refused as before', async () => {
  const b = await board(() => [200, { ok: true, restarted: false, version: '9.9.9' }]);
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 2, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart', '/api/shutdown']);
    assert.match(r.out, /board: NOT restarted - 1 conversation\(s\) on it would lose work/);
  } finally { b.s.close(); }
});

test('an older version installed: refused, said, not stopped', async () => {
  const b = await board(() => [409, { ok: false, error: '裝好的看板 0.0.1 比正在跑的 9.9.9 舊，不換回去' }]);
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 2, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart']);
    assert.match(r.out, /board: NOT restarted - 裝好的看板 0\.0\.1/);
  } finally { b.s.close(); }
});

test('restarted? its answer never came, and the board then says a restart is queued: said so, not a failure', async () => {
  const b = await board(() => 'queued, answer lost');
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual(b.seen.map((x) => x.url), ['/api/restart'], 'asked once');
    assert.match(r.out, /board: restart queued - it keeps running 9\.9\.9 until the conversations working on it are done/);
  } finally { b.s.closeAllConnections(); b.s.close(); }
});

test('the copy it runs from has no plugin-manager beside it: no plugin updated from here', async () => {
  const b = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.9.9' }, 222]);
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /plugins: not updated - plugin-manager is not installed/);
  } finally { b.s.close(); }
});

// a stop that seemed to work: one ping missed just after is not taken as stopped (review 2026-12-06: it was, after the
// change to watch - the old loops asked once more before saying so)
test('--stop: said it would stop, missed one ping, still running: said still running, not stopped', async () => {
  const b = await board(() => [500, {}], null, { stopBlip: true });
  try {
    const r = await run(b.port, {}, ['--stop']);
    assert.match(r.out, /still running/);
    assert.doesNotMatch(r.out, /^stopped/m);
  } finally { b.s.close(); }
});

test('a board from before, said it would stop, missed one ping, still running: said so, not started over it', async () => {
  const b = await board(() => [200, { ok: true, restarted: false, version: '9.9.9' }], null, { stopBlip: true });
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /board: asked to stop \(answer 200\) but still running after 15 s/);
    assert.doesNotMatch(r.out, /starting again/);
  } finally { b.s.close(); }
});

// (review 2026-12-25: run in a conversation on the board, it is ended with that conversation, before the board is gone - and the
// board kept running came back by itself minutes later)
test('--stop: marked as stopped on purpose once the board agrees, though ended right then; no mark when it kept running', async () => {
  for (const ended of [true, false]) {
    const b = await board(() => [200, {}], null, ended ? { agrees: true } : { stopBlip: true }), home = tmpDir('sb-stopmark-'), mark = path.join(home, '.claude', 'session-board', 'stopped-on-purpose');
    try {
      const p = spawn(process.execPath, [startJs(), '--stop', '--force', '--port', String(b.port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), windowsHide: true });
      const over = new Promise((r) => p.on('exit', r));
      if (ended) { while (!b.seen.length && p.exitCode === null) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 300)); assert.strictEqual(p.exitCode, null, 'still waiting for the board'); p.kill(); }
      await over; assert.strictEqual(fs.existsSync(mark), ended);
    } finally { b.s.close(); }
  }
});

// (0.104.2: a board waiting for what it runs to end answers nobody for a while: two asks of 5 s given up on were 'stopped')
test('--stop: it agreed and answers nobody for a while: not said to have stopped before it has', async () => {
  const b = await board(() => [200, {}], null, { busy: 11500 });
  try {
    const t0 = Date.now(), r = await run(b.port, {}, ['--stop']);
    assert.match(r.out, /^stopped/m); assert.ok(Date.now() - t0 > 11000, 'said after ' + (Date.now() - t0) + ' ms');
  } finally { b.s.close(); }
});

test('asked again while it is stopping: not said to be not running before it is gone', async () => {
  startJs(); const b = await board(() => [200, {}], null, { closing: 8000 });
  try {
    const t0 = Date.now(), [st, stop] = await Promise.all([run(b.port, {}, ['--status']), run(b.port, {}, ['--stop']).then((r) => Object.assign(r, { ms: Date.now() - t0 }))]);
    assert.match(st.out, /^not answering/m); assert.strictEqual(st.code, 1);
    assert.match(stop.out, /^not running/m); assert.ok(stop.ms > 7500, 'said after ' + stop.ms + ' ms');
  } finally { b.s.close(); }
});

test('not answering at first: it answers again - gone on with; it never does - nothing stopped, nothing started, said', async () => {
  startJs(); const back = await board(() => [200, {}], null, { back: 7000 }), deaf = await board(() => [200, {}], null, { deaf: true });
  try {
    const t0 = Date.now(), timed = (p) => p.then((r) => Object.assign(r, { ms: Date.now() - t0 }));
    const [a, stop, start, refresh, after, keep] = await Promise.all([run(back.port, {}, []), timed(run(deaf.port, {}, ['--stop'])), run(deaf.port, {}, []), run(deaf.port), run(deaf.port, {}, ['--after', '2147483646']), run(deaf.port, {}, ['--keepalive'])]);
    assert.strictEqual(a.code, 0, a.out); assert.match(a.out, /^session-board 9\.9\.9 \(pid 111\)/m);
    assert.ok(stop.ms > 13000 && stop.ms < 60000, 'given 15 s (a busy computer more): ' + stop.ms);
    for (const r of [stop, start, refresh, after]) { assert.match(r.out, /^not answering/m); assert.strictEqual(r.code, 1); assert.doesNotMatch(r.out, /not running|did not start|stopped$|^plugins:/m); }
    assert.strictEqual(keep.out.trim(), ''); assert.strictEqual(keep.code, 0); assert.deepStrictEqual(deaf.seen, [], 'nothing asked of it');
  } finally { for (const b of [back, deaf]) { b.s.closeAllConnections(); b.s.close(); } }
});

// started again on the same version while a newer one is out, the folder it starts from behind it (2026-12-25)
test('restarted, but not the newest: said, with the folder to bring up to date', async () => {
  const b = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.9.9', held: { version: '9.10.0', from: 'github', start: '9.9.9', root: 'C:/some/repo', dev: true } }, 222]);
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /board: NOT the newest - 9\.10\.0 is out \(GitHub\), but the board starts from C:\/some\/repo, which is still 9\.9\.9/);
  } finally { b.s.close(); }
});

// not restarted (it runs what is on this disk), a newer one out all the same: said too - it was the developer's own case
// (the second: this start.js is the installed plugin's, newer than the folder the board runs from - it was restarted on its own version each time)
for (const [how, mine] of [['the version on disk', require('../.claude-plugin/plugin.json').version], ['an older folder of its own than this one', '0.0.9']]) test('already running ' + how + ', a newer one out: left running, and told it is not the newest', async () => {
  const b = await board(() => [500, {}], { version: mine }, { held: { version: '99.0.0', from: 'github', start: mine, root: 'C:/some/repo', dev: true } });
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out); assert.deepStrictEqual(b.seen, []);
    assert.match(r.out, /left running, not restarted[\s\S]*board: NOT the newest - 99\.0\.0 is out \(GitHub\), but the board starts from C:\/some\/repo/);
    await run(b.port, {}, ['--refresh', '--restart']); assert.strictEqual(b.seen[0].url, '/api/restart', '--restart: asked for all the same');
  } finally { b.s.close(); }
});

test('its folder put back to an older version, a newer one out: left running, not said to be the version it starts from', async () => {
  const b = await board(() => [500, {}], null, { held: { version: '99.0.0', from: 'github', start: '9.9.8', root: 'C:/some/repo', dev: true } });
  try {
    const r = await run(b.port);
    assert.strictEqual(r.code, 0, r.out); assert.deepStrictEqual(b.seen, []);
    assert.match(r.out, /left running 9\.9\.9, not restarted - the folder it starts from has another version now, 9\.9\.8[\s\S]*which is still 9\.9\.8/); assert.doesNotMatch(r.out, /already running|--restart/);
  } finally { b.s.close(); }
});

// the helper the board leaves behind (--after): the new board does not come up, the one before is started again (2026-12-25)
const BROKEN = "console.error('broken at start'); process.exit(3);", HANGS = "console.error('broken at start'); require('http').createServer(() => {}).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');";
for (const [how, does, told] of [['ends as it starts', BROKEN, 'ended as it started'], ['holds the port and never answers', HANGS, 'did not answer within 30 s']]) test('--after: the new board ' + how + ', the one before is started again in its place, and the log says so', async () => {
  const root = path.join(tmpDir('sb-new-'), 'session-board'), prev = tmpDir('sb-prev-'), home = tmpDir('sb-after-');
  fs.cpSync(path.join(path.dirname(startJs()), '..'), root, { recursive: true });
  fs.renameSync(path.join(root, 'server.js'), path.join(root, 'server-real.js'));
  fs.writeFileSync(path.join(root, 'server.js'), "if (require.main === module) { " + does + " } module.exports = require('./server-real');");
  fs.mkdirSync(path.join(prev, '.claude-plugin')); fs.writeFileSync(path.join(prev, '.claude-plugin', 'plugin.json'), '{"version":"1.2.3"}');
  fs.writeFileSync(path.join(prev, 'server.js'), "const p = Number(process.argv[process.argv.indexOf('--port') + 1]); require('http').createServer((q, r) => r.end(JSON.stringify({ app: 'session-board', version: '1.2.3', pid: process.pid, fell: process.env.SESSION_BOARD_FELL_BACK, dir: process.env.CLAUDE_CONFIG_DIR, keep: process.env.SESSION_BOARD_KEEP_BOOT_CONFIG }))).listen(p, '127.0.0.1'); setTimeout(() => process.exit(), 20000);");
  const port = await freePort();
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(root, 'scripts', 'start.js'), '--after', '999999', '--port', String(port), '--boot-env', '--back', prev], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'mine'), SESSION_BOARD_KEEP_BOOT_CONFIG: '1' }), windowsHide: true });
    let out = ''; p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; }); p.on('close', (code) => resolve({ code, out }));
  });
  const got = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/ping' }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }).on('error', (e) => reject(new Error(e + ' ' + r.out))));
  try {
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual([got.version, got.fell], ['1.2.3', JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version]);
    assert.deepStrictEqual([got.dir, got.keep], [path.join(home, 'mine'), '1'], 'the account folder asked for goes to the one put back too');
    assert.match(fs.readFileSync(path.join(home, '.claude', 'session-board', 'server.log'), 'utf8'), new RegExp('broken at start[\\s\\S]*the new board ' + told + '[\\s\\S]*starting the one before again[\\s\\S]*done, 1\\.2\\.3 is running'));
  } finally { process.kill(got.pid); }
});

// updated where it is: no folder to go back to (no --back). What became of it is in the log, either way
test('--after without --back: up, the log says which version is running; not up, the log says that', async () => {
  for (const ok of [true, false]) {
    const root = path.join(tmpDir('sb-same-'), 'session-board'), home = tmpDir('sb-after-');
    fs.cpSync(path.join(path.dirname(startJs()), '..'), root, { recursive: true });
    fs.writeFileSync(path.join(root, 'server.js'), ok ? "if (require.main === module) { const p = Number(process.argv[process.argv.indexOf('--port') + 1]); require('http').createServer((q, r) => r.end(JSON.stringify({ app: 'session-board', version: '4.5.6', pid: process.pid }))).listen(p, '127.0.0.1'); setTimeout(() => process.exit(), 20000); } module.exports = { DEFAULT_PORT: 1, HOST: '127.0.0.1', DATA_DIR: require('path').join(require('os').homedir(), '.claude', 'session-board'), getToken: () => 'x', boardEnv: (e) => Object.assign({}, e), portFromArgs: (a) => Number(a[a.indexOf('--port') + 1]) };"
      : fs.readFileSync(path.join(root, 'server.js'), 'utf8').replace('if (require.main === module) {', 'if (require.main === module) { process.exit(3);'));
    const port = await freePort();
    const code = await new Promise((resolve) => { spawn(process.execPath, [path.join(root, 'scripts', 'start.js'), '--after', '999999', '--port', String(port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), windowsHide: true, stdio: 'ignore' }).on('close', resolve); });
    const log = fs.readFileSync(path.join(home, '.claude', 'session-board', 'server.log'), 'utf8');
    if (ok) { const got = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }).on('error', reject)); process.kill(got.pid); }
    assert.strictEqual(code, ok ? 0 : 1, log); assert.match(log, ok ? /restart .*: done, 4\.5\.6 is running, from / : /restart .*: the new board ended as it started/);
  }
});

// (review 2026-12-25: it waited a set time, and a board ending longer than that held the port - none came up)
test('--after: the board before takes its time to end: waited for, said in the log, marked as restarting all the while', async () => {
  const root = path.join(tmpDir('sb-slow-'), 'session-board'), home = tmpDir('sb-slowhome-'), data = path.join(home, '.claude', 'session-board'), mark = path.join(data, 'restarting');
  fs.cpSync(path.join(path.dirname(startJs()), '..'), root, { recursive: true });
  fs.writeFileSync(path.join(root, 'server.js'), fs.readFileSync(path.join(root, 'server.js'), 'utf8').replace('if (require.main === module) {', 'if (require.main === module) { process.exit(3);'));
  fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(mark, 'x'); fs.utimesSync(mark, 1, 1);
  const port = await freePort(), old = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 9000)'], { stdio: 'ignore', windowsHide: true });
  let gone = false; old.on('exit', () => { gone = true; });
  const p = spawn(process.execPath, [path.join(root, 'scripts', 'start.js'), '--after', String(old.pid), '--port', String(port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), stdio: 'ignore', windowsHide: true });
  const over = new Promise((r) => p.on('exit', r)), log = () => { try { return fs.readFileSync(path.join(data, 'server.log'), 'utf8'); } catch (e) { return ''; } };
  let fresh = false; while (!gone) { try { if (fs.statSync(mark).mtimeMs > Date.now() - 60000) fresh = true; } catch (e) {} assert.doesNotMatch(log(), /the new board/); await new Promise((r) => setTimeout(r, 100)); }
  await over;
  assert.ok(fresh, 'the mark kept fresh'); assert.match(log(), /the board before is still ending[\s\S]*the new board ended as it started/);
});

test('--stop while the board before is still ending: it stays stopped, no new one is started', async () => {
  const home = tmpDir('sb-stopwait-'), data = path.join(home, '.claude', 'session-board'), env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });
  fs.mkdirSync(data, { recursive: true });
  const port = await freePort(), old = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore', windowsHide: true });
  const start = (...a) => new Promise((resolve) => { let out = ''; const p = spawn(process.execPath, [startJs(), ...a, '--port', String(port)], { env, windowsHide: true }); p.stdout.on('data', (c) => { out += c; }); p.on('close', (code) => resolve({ code, out })); });
  const helper = start('--after', String(old.pid)); await new Promise((r) => setTimeout(r, 1500));
  const s = await start('--stop'); assert.match(s.out, /not running/);
  const r = await helper; assert.strictEqual(r.code, 0);
  assert.ok(fs.existsSync(path.join(data, 'stopped-on-purpose')), 'the mark stays'); assert.ok(!fs.existsSync(path.join(data, 'restarting')));
  assert.match(fs.readFileSync(path.join(data, 'server.log'), 'utf8'), /stopped on purpose meanwhile: no new one started/);
  await assert.rejects(fetch('http://127.0.0.1:' + port + '/api/ping'), 'nothing is running');
});

// (review 2026-12-26: looked at once only, before the new one was started)
for (const ends of [true, false]) test('--stop while the new board is coming up: ' + (ends ? 'ended again, the mark stays' : 'a conversation works on it already, so it runs on and is not marked as stopped'), async () => {
  const root = path.join(tmpDir('sb-latestop-'), 'session-board'), home = tmpDir('sb-latehome-'), data = path.join(home, '.claude', 'session-board'), mark = path.join(data, 'stopped-on-purpose');
  fs.cpSync(path.join(path.dirname(startJs()), '..'), root, { recursive: true });
  fs.renameSync(path.join(root, 'server.js'), path.join(root, 'server-real.js'));
  // (marks it itself as it starts: as --stop does when nothing answers yet)
  fs.writeFileSync(path.join(root, 'server.js'), "if (require.main === module) { require('fs').writeFileSync(" + JSON.stringify(mark) + ", '1'); require('http').createServer((q, r) => { if (q.url === '/api/shutdown' && !" + ends + ") { r.statusCode = 409; return r.end('{}'); } r.end(JSON.stringify({ app: 'session-board', version: '4.5.6', pid: process.pid })); if (q.url === '/api/shutdown') setTimeout(() => process.exit(0), 100); }).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1'); setTimeout(() => process.exit(), 20000); } else module.exports = require('./server-real');");
  const port = await freePort();
  const code = await new Promise((resolve) => { spawn(process.execPath, [path.join(root, 'scripts', 'start.js'), '--after', '999999', '--port', String(port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), windowsHide: true, stdio: 'ignore' }).on('close', resolve); });
  const log = fs.readFileSync(path.join(data, 'server.log'), 'utf8'); assert.strictEqual(code, 0); assert.strictEqual(fs.existsSync(mark), ends);
  if (!ends) { process.kill((await (await fetch('http://127.0.0.1:' + port + '/api/ping')).json()).pid); return assert.match(log, /stopped on purpose meanwhile: the new one, 4\.5\.6, could not be ended again and runs on \(answer 409\)/); }
  assert.match(log, /stopped on purpose meanwhile: the new one is ended again/);
  await assert.rejects(fetch('http://127.0.0.1:' + port + '/api/ping'), 'nothing is running');
});

test('--after: something else holds the port and does not answer: no new one started, said in the log', async () => {
  const deaf = await board(() => [200, {}], null, { deaf: true }), home = tmpDir('sb-deafhome-');
  try {
    const code = await new Promise((resolve) => { spawn(process.execPath, [startJs(), '--after', '999999', '--port', String(deaf.port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home }), windowsHide: true, stdio: 'ignore' }).on('close', resolve); });
    assert.strictEqual(code, 1); assert.match(fs.readFileSync(path.join(home, '.claude', 'session-board', 'server.log'), 'utf8'), /no new one started: something is on port \d+ but does not answer/);
  } finally { deaf.s.closeAllConnections(); deaf.s.close(); }
});

test('called off elsewhere, or still being tried when the time is up: each said as it is, not that no new one came up', async () => {
  const off = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.10.0' }], { restartEnded: 'cancelled' }), slow = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.10.0' }], { restarting: true });
  try {
    const [a, b] = await Promise.all([run(off.port), run(slow.port)]);
    assert.strictEqual(a.code, 2, a.out); assert.match(a.out, /NOT restarted - it was called off elsewhere; it keeps running 9\.9\.9/);
    assert.strictEqual(b.code, 1, b.out); assert.match(b.out, /not restarted yet - it is still trying whether the new one \(9\.10\.0\)/); assert.doesNotMatch(b.out, /no new one answered/);
  } finally { off.s.close(); slow.s.close(); }
});

test('the new one cannot be started: said at once, with the board still running', async () => {
  const b = await board(() => [200, { ok: true, restarted: true, from: '9.9.9', to: '9.10.0' }], { restartEnded: 'failed' });
  try {
    const t = Date.now(), r = await run(b.port);
    assert.strictEqual(r.code, 1, r.out); assert.match(r.out, /NOT restarted - the new one \(9\.10\.0\) cannot be started; it keeps running 9\.9\.9/); assert.ok(Date.now() - t < 20000);
  } finally { b.s.close(); }
});
