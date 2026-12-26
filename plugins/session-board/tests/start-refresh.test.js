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
