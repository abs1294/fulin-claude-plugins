'use strict';
// start.js --refresh (what /session-board runs) asks the board to restart itself as the conversation it runs in (asked
// 2026-12-05: 「不要被你自己卡住」): never refused for being that conversation; anything in the way, the board waits for.
// Run against a stand-in board on a free port, with a made-up home (no plugin-manager there: no plugin is updated).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const START = path.join(__dirname, '..', 'scripts', 'start.js');
const freePort = () => new Promise((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// a stand-in board: answers ping, restart and config as told; what it was asked is kept
async function board(onRestart, pingExtra) {
  const seen = []; let pid = 111;
  const s = http.createServer((req, res) => {
    let d = ''; req.on('data', (c) => { d += c; });
    req.on('end', () => {
      const json = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/ping') return json(200, Object.assign({ app: 'session-board', version: '9.9.9', pid }, pingExtra || {}));
      if (req.url === '/api/config') return json(200, { remote: { on: false } });
      seen.push({ url: req.url, body: d ? JSON.parse(d) : null });
      if (req.url === '/api/restart') { const [st, o, newPid] = onRestart(JSON.parse(d)); if (newPid) setTimeout(() => { pid = newPid; }, 300); return json(st, o); }
      if (req.url === '/api/shutdown') return json(409, { ok: false, active: [{ sessionId: 'x', status: 'busy', title: '舊版擋住' }] });
      json(404, {});
    });
  });
  const port = await freePort(); await new Promise((r) => s.listen(port, '127.0.0.1', r));
  return { s, port, seen };
}
function run(port, env) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-refresh-'));
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [START, '--refresh', '--port', String(port)], { env: Object.assign({}, process.env, { USERPROFILE: home, HOME: home, CLAUDE_CODE_SESSION_ID: '' }, env), windowsHide: true });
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
