'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// 「看板重啟為什麼失敗沒提示」 (asked 2026-12-25): the button offered GitHub's 0.101.1, the board starts from a folder still on
// 0.98.5 - pressed, it said 0.98.5 was the newest for three seconds and went away. And a restart that waited for the
// conversations and ran out of time said nothing to a page open all along. Each in a real browser, headless, and the log.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path'), http = require('http');
const HOME = tmpDir('session-board-restart-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(HOME, '.claude', d), { recursive: true });
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const { Channels } = require(SB + '/lib/chat');
const cfg = require(SB + '/lib/config');
const VERSION = require('../.claude-plugin/plugin.json').version;
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const folder = (v) => { const d = tmpDir('sb-held-'); fs.mkdirSync(path.join(d, '.claude-plugin')); fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: v })); return d; };
const setV = (d, v) => fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: v }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a board: starts from `root`; `installed`: the version Claude Code has installed ('' none); its log kept in lines
async function board(o) {
  let busy = []; const spawned = [], exited = [], lines = [];
  const ch = new Channels(path.join(tmpDir('sb-held-ch-'), 'channels.json'), { spawn: out.spawn }); ch.active = () => busy; ch.shutdown = () => {};
  const inst = o.installed ? { 'session-board': { name: 'session-board', newest: o.installed, root: o.instRoot || folder(o.installed), installs: [{ scope: 'user' }] } } : {};
  const pm = { 'plugin-manager': { name: 'plugin-manager', newest: '1.0.0', root: HOME, installs: [{ scope: 'user' }] } };
  const port = await freePort();
  const s = createServer(TOKEN, port, { channels: ch, noTimers: true, noSchedules: true, boardRoot: o.root, restartPollMs: o.pollMs || 40, restartWaitMs: o.waitMs || 60000, restartCheck: o.realCheck ? undefined : o.check || (async () => ''), fellBack: o.fellBack,
    out: Object.assign({}, out, { spawn: (b, a) => { spawned.push(a); const e = new (require('events'))(); e.unref = () => {}; setImmediate(() => (o.noHelper ? e.emit('error', new Error('spawn ENOENT')) : e.emit('spawn'))); return e; }, exit: (c) => exited.push(c) }),
    remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => Object.assign({}, inst, o.pm ? pm : {}) });
  await new Promise((r) => s.listen(port, '127.0.0.1', r));
  const was = console.log; console.log = (...a) => { const l = a.join(' '); if (/^restart /.test(l)) lines.push(l); else was(...a); };
  const call = (m, p, body) => new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port, path: p, method: m, headers: { 'x-board-token': TOKEN, 'content-type': 'application/json' } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); q.end(body ? JSON.stringify(body) : undefined); });
  return { port, spawned, exited, lines, call, busy: (b) => { busy = b; }, close: () => { console.log = was; s.closeAllConnections && s.closeAllConnections(); s.close(); } };
}
async function page(t, port, body) {
  let b; if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const p = await (await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' })).newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' });
    await wait(2000); await p.evaluate(() => { if (tour) tour.end(); });
    await body(p, () => p.evaluate(() => ({ said: document.getElementById('said').className ? document.getElementById('said').textContent : '', btn: document.querySelector('.upd-fab').hidden ? '' : document.querySelector('.upd-fab').textContent.trim(), tip: document.querySelector('.upd-fab').title })));
    assert.deepStrictEqual(errs, []);
  } finally { await b.close(); }
}

test('a newer board is out, the folder it starts from is behind: said why, and it stays; the folder caught up, it restarts', async (t) => {
  const root = folder(VERSION), b = await board({ root, installed: '99.0.0' });
  try {
    const r = await b.call('POST', '/api/restart', { onlyIfNewer: true, whenIdle: true });
    assert.deepStrictEqual(r.json, { ok: true, restarted: false, version: VERSION, held: { version: '99.0.0', from: 'installed', start: VERSION, root, dev: true } });
    assert.match(b.lines.join('\n'), /asked for, not restarted: 99\.0\.0 is on installed, but it starts from/);
    await page(t, b.port, async (p, now) => {
      assert.match((await now()).btn, /v99\.0\.0，還不能換/); assert.match((await now()).tip, /那裡還是/);
      await p.locator('.upd-fab').click(); await wait(12000);   // (longer than an ordinary message stays: 3.5 s, a bad one 9)
      const x = await now();
      assert.match(x.said, /看板沒有重開/); assert.ok(x.said.includes(root) && x.said.includes('99.0.0') && x.said.includes(VERSION), x.said);
      assert.doesNotMatch(x.said, /已是最新版/); assert.match(x.btn, /還不能換/, 'the button is still there');
      await p.locator('#said').click(); await wait(300); assert.strictEqual((await now()).said, '', 'pressed away');
      setV(root, '99.0.0'); await p.locator('.upd-fab').click(); await wait(2500);
      assert.deepStrictEqual([b.spawned.length, b.exited], [1, [0]], 'the folder caught up: restarted');
    });
  } finally { b.close(); }
});

test('GitHub has a newer one: still known after an update made the check be forgotten; not told once 對外連線 is off', async () => {
  const root = folder(VERSION), b = await board({ root, installed: VERSION, pm: true });
  try {
    cfg.setValue('outbound', true); cfg.setValue('outboundUpdates', true);
    cfg.setValue('autoState', { check: { day: 'x', at: 1, ok: true, behind: [], board: { running: VERSION, newest: '98.0.0', from: 'github', installed: VERSION }, need: true } });
    const a = (await b.call('GET', '/api/auto')).json;
    if (!a.pm) { cfg.setValue('autoState', null); assert.fail('plugin-manager is taken as here in this test'); }
    assert.deepStrictEqual([a.held.version, a.held.from, a.held.dev], ['98.0.0', 'github', true]);
    cfg.setValue('outboundUpdates', false);
    assert.strictEqual((await b.call('GET', '/api/auto')).json.held, undefined);
  } finally { cfg.setValue('autoState', null); b.close(); }
});

test('nothing newer anywhere, or the installed one is what it starts from: nothing held', async () => {
  const root = folder(VERSION);
  for (const o of [{ root }, { root, installed: VERSION, instRoot: root }]) {
    const b = await board(o);
    try { assert.deepStrictEqual((await b.call('POST', '/api/restart', { onlyIfNewer: true })).json, { ok: true, restarted: false, version: VERSION }); assert.strictEqual((await b.call('GET', '/api/auto')).json.held, undefined); } finally { b.close(); }
  }
});

test('/session-board waits, the time runs out: a page open all along says so, the bell keeps it, the log says who', async (t) => {
  const b = await board({ root: folder(VERSION), waitMs: 9000 });
  try {
    await page(t, b.port, async (p, now) => {
      b.busy([{ sessionId: 'cccccccc-1', title: '還在跑的', status: 'busy', tasks: 0 }]);
      assert.strictEqual((await b.call('POST', '/api/restart', { sameToo: true, whenIdle: true, from: 'me' })).status, 202);
      for (let i = 0; i < 80 && !/自動重開/.test((await now()).btn); i++) await wait(100);
      assert.match((await now()).btn, /對話做完就自動重開/, 'the open page knows it waits');
      let x; for (let i = 0; i < 250 && !/沒有重開/.test((x = await now()).said); i++) await wait(100);
      assert.match(x.said, /看板沒有重開：等到時間到了.*鈴鐺/);
      await wait(10000); assert.match((await now()).said, /看板沒有重開/, 'it stays');
    });
    const n = (await b.call('GET', '/api/notices')).json.open.filter((y) => y.key === 'board-restart');
    assert.strictEqual(n.length, 1); assert.match(n[0].text, /「還在跑的」/);
    assert.match(b.lines.join('\n'), /in the way: cccccccc busy; waiting for them[\s\S]*waited, not restarted: timeout \(cccccccc busy\)/);
    b.busy([]); await b.call('POST', '/api/restart', { sameToo: true, whenIdle: true }); await wait(500);
    assert.deepStrictEqual(b.exited, [0]);
  } finally { b.close(); }
  const again = await board({ root: folder(VERSION) });
  try { assert.strictEqual((await again.call('GET', '/api/notices')).json.open.filter((y) => y.key === 'board-restart').length, 0, 'started again: over'); } finally { again.close(); }
});

test('the new one cannot be started: this board stays, and says so', async (t) => {
  const b = await board({ root: folder('99.0.0'), noHelper: true });
  try {
    await page(t, b.port, async (p, now) => {
      await p.evaluate(() => updateFab.want()); await wait(300);
      const r = await b.call('POST', '/api/restart', { onlyIfNewer: true }); assert.strictEqual(r.json.restarted, true); await wait(600);
      assert.deepStrictEqual([b.exited, (await b.call('GET', '/api/ping')).json.restartEnded], [[], 'failed'], 'not ended');
      assert.match(b.lines.join('\n'), /cannot be started, this board stays: spawn ENOENT/);
      await p.evaluate(() => { const f = document.querySelector('.upd-fab'); f.hidden = false; f.click(); }); await wait(6000);
      assert.match((await now()).said, /新的看板叫不起來/);
      // in the bell too; pressed there, said whole
      await p.evaluate(() => { document.getElementById('said').click(); }); await p.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.offsetParent && /通知/.test(x.title + (x.getAttribute('aria-label') || ''))).click()); await p.waitForSelector('.bell-pop .bn-dot.board', { timeout: 5000 });
      await p.locator('.bell-pop .bn-main', { hasText: '叫不起來' }).first().click(); await wait(300); assert.match((await now()).said, /spawn ENOENT/);
    });
  } finally { b.close(); }
});

test('a conversation begins working in its last moment: it waits again, and the page says that, not that it was called off', async (t) => {
  const b = await board({ root: folder('99.0.0') });
  try {
    await page(t, b.port, async (p, now) => {
      await p.route('**/api/restart', async (route) => { const r = await route.fetch(); b.busy([{ sessionId: 'dddddddd-1', title: '剛開始', status: 'busy', tasks: 0 }]); await route.fulfill({ response: r }); });
      await p.evaluate(() => { const f = document.querySelector('.upd-fab'); f.hidden = false; f.click(); }); await wait(2600);
      const x = await now(); assert.match(x.said, /等它做完看板會自己重開/); assert.match(x.btn, /對話做完就自動重開/); assert.deepStrictEqual(b.exited, []);
      b.busy([]); await wait(700); assert.deepStrictEqual(b.exited, [0], 'then restarted');
    });
  } finally { b.close(); }
});

test('done just as the time ran out: restarted, not given up; long past it, or busy again in its last moment: given up, and told', async () => {
  const other = [{ sessionId: 'eeeeeeee-1', title: 'x', status: 'busy', tasks: 0 }], ask = { sameToo: true, whenIdle: true };
  const b = await board({ root: folder(VERSION), waitMs: 400, pollMs: 300 });   // looked at after 300 ms (busy), and after 600 (the time up 200 ago, nobody busy)
  try {
    b.busy(other); assert.strictEqual((await b.call('POST', '/api/restart', ask)).status, 202);
    await wait(450); assert.deepStrictEqual(b.exited, []); b.busy([]); await wait(1000);
    assert.deepStrictEqual(b.exited, [0]); assert.doesNotMatch(b.lines.join('\n'), /timeout/);
    b.busy(other); assert.strictEqual((await b.call('POST', '/api/restart', ask)).status, 202);
    await wait(450); b.busy([]); await wait(300); b.busy(other); await wait(600);   // (the restart begun at 600, busy again before its last look at 900)
    assert.strictEqual((await b.call('GET', '/api/ping')).json.restartEnded, 'timeout');
    assert.match((await b.call('GET', '/api/notices')).json.open.find((y) => y.key === 'board-restart').text, /「x」 一直在做事/);
  } finally { b.close(); }
});

test('queued while a newer one is out that it would not start: said in the same answer; asked for twice: each in the log', async () => {
  const root = folder(VERSION), b = await board({ root, installed: '99.0.0' });
  try {
    b.busy([{ sessionId: 'ffffffff-1', title: 'x', status: 'busy', tasks: 0 }]);
    const r = await b.call('POST', '/api/restart', { sameToo: true, whenIdle: true }); assert.deepStrictEqual([r.status, r.json.held.version], [202, '99.0.0']);
    await b.call('POST', '/api/restart/cancel', {}); b.busy([]); b.lines.length = 0;
    await b.call('POST', '/api/restart', { sameToo: true }); await b.call('POST', '/api/restart', { sameToo: true }); await wait(500);
    assert.match(b.lines.join('\n'), /going to [\s\S]*asked for again while restarting/); assert.deepStrictEqual(b.exited, [0]);
  } finally { b.close(); }
});

test('the new one does not even load (really tried): this board is not ended; the real one loads', async () => {
  const bad = folder('99.0.0'); fs.mkdirSync(path.join(bad, 'scripts')); fs.writeFileSync(path.join(bad, 'scripts', 'start.js'), ''); fs.writeFileSync(path.join(bad, 'server.js'), 'const x = ;');
  const b = await board({ root: bad, realCheck: true });
  try {
    await b.call('POST', '/api/restart', { onlyIfNewer: true });
    for (let i = 0; i < 200 && !(await b.call('GET', '/api/ping')).json.restartEnded; i++) await wait(50);
    assert.deepStrictEqual([b.exited, b.spawned.length], [[], 0]); assert.match(b.lines.join('\n'), /this board stays: SyntaxError/);
  } finally { b.close(); }
  // it loads, but cannot open its page: found out too, before this board ends
  const deaf = folder('99.0.0'); fs.mkdirSync(path.join(deaf, 'scripts')); fs.writeFileSync(path.join(deaf, 'scripts', 'start.js'), ''); fs.writeFileSync(path.join(deaf, 'server.js'), "exports.createServer = () => { throw new TypeError('no such thing'); };");
  const d = await board({ root: deaf, realCheck: true });
  try {
    await d.call('POST', '/api/restart', { onlyIfNewer: true });
    for (let i = 0; i < 200 && !(await d.call('GET', '/api/ping')).json.restartEnded; i++) await wait(50);
    assert.deepStrictEqual([d.exited, d.spawned.length], [[], 0]); assert.match(d.lines.join('\n'), /this board stays: TypeError: no such thing/);
  } finally { d.close(); }
  fs.writeFileSync(path.join(deaf, 'server.js'), 'process.exit(7);');   // ends without a word: how, not the command line
  const e = await board({ root: deaf, realCheck: true });
  try {
    await e.call('POST', '/api/restart', { onlyIfNewer: true });
    for (let i = 0; i < 200 && !(await e.call('GET', '/api/ping')).json.restartEnded; i++) await wait(50);
    assert.deepStrictEqual(e.exited, []); assert.match(e.lines.join('\n'), /this board stays: it ended by itself \(7\)/);
  } finally { e.close(); }
  fs.writeFileSync(path.join(deaf, 'server.js'), "process.emitWarning('w'); setTimeout(() => { throw 'only words'; }, 50); exports.createServer = () => new (require('net').Server)();");
  const g = await board({ root: deaf, realCheck: true });
  try {
    await g.call('POST', '/api/restart', { onlyIfNewer: true });
    for (let i = 0; i < 200 && !(await g.call('GET', '/api/ping')).json.restartEnded; i++) await wait(50);
    assert.deepStrictEqual(g.exited, []); assert.match(g.lines.join('\n'), /this board stays: only words/);
  } finally { g.close(); }
  const c = await board({ root: SB, realCheck: true });
  try {
    await c.call('POST', '/api/restart', { sameToo: true }); for (let i = 0; i < 200 && !c.exited.length; i++) await wait(50);
    assert.deepStrictEqual(c.exited, [0], c.lines.join('\n'));
  } finally { c.close(); }
});

test('called off while the new one is still being tried: not restarted; the waiting page does not say it ended meanwhile', async (t) => {
  let go; const b = await board({ root: folder(VERSION), check: () => new Promise((r) => { go = r; }) });
  try {
    await page(t, b.port, async (p, now) => {
      b.busy([{ sessionId: 'abababab-1', title: 'x', status: 'busy', tasks: 0 }]); await b.call('POST', '/api/restart', { sameToo: true, whenIdle: true });
      for (let i = 0; i < 80 && !/自動重開/.test((await now()).btn); i++) await wait(100);
      b.busy([]); await wait(12000);   // (tried for longer than two looks of the page)
      assert.deepStrictEqual([(await b.call('GET', '/api/ping')).json.restarting, b.exited, (await now()).said], [true, [], '']);
      assert.strictEqual((await b.call('POST', '/api/restart/cancel', {})).json.cancelled, true); go(''); await wait(500);
      assert.deepStrictEqual([b.exited, b.spawned.length, (await b.call('GET', '/api/ping')).json.restartEnded], [[], 0, 'cancelled']);
      let x; for (let i = 0; i < 150 && !(x = await now()).said; i++) await wait(100);
      assert.match(x.said, /在別處取消了/);
      // called off, then asked for again while still being tried: it goes
      await b.call('POST', '/api/restart', { sameToo: true }); await b.call('POST', '/api/restart/cancel', {}); await b.call('POST', '/api/restart', { sameToo: true }); go(''); await wait(700);
      assert.deepStrictEqual(b.exited, [0]);
    });
  } finally { b.close(); }
});

test('stopped while the new one is still being tried: the log says what became of the restart; it stays stopped', async () => {
  let go; const b = await board({ root: folder(VERSION), check: () => new Promise((r) => { go = r; }) });
  try {
    await b.call('POST', '/api/restart', { sameToo: true }); assert.strictEqual((await b.call('POST', '/api/shutdown', {})).status, 200); go(''); await wait(600);
    assert.match(b.lines.join('\n'), /going to [\s\S]*called off: the board is being stopped/); assert.deepStrictEqual([b.spawned.length, b.exited], [0, [0]]);
  } finally { b.close(); }
});

test('the installed one is where it runs from, its path spelled another way: not taken for a folder of its own', async () => {
  const root = folder(VERSION), link = path.join(tmpDir('sb-link-'), 'x'); fs.symlinkSync(root, link, 'junction');
  const b = await board({ root, installed: '99.0.0', instRoot: link });
  try { assert.strictEqual((await b.call('GET', '/api/auto')).json.held.dev, false); } finally { b.close(); }
});

test('a board from before 0.106.3, saying only that there is nothing newer: the page knows of a newer one, says so and keeps the button', async (t) => {
  const b = await board({ root: folder(VERSION) });
  try {
    await page(t, b.port, async (p, now) => {
      let check = { need: true, behind: [], board: { running: VERSION, newest: '99.0.0', from: 'github' } };
      await p.route('**/api/auto', (r) => r.fulfill({ json: { ok: true, pm: true, check } }));
      await p.route('**/api/plugins/update', (r) => { check = null; return r.fulfill({ json: { ok: true, summary: '都已是最新版' } }); });
      await p.route('**/api/restart', (r) => r.fulfill({ json: { ok: true, restarted: false, version: VERSION } }));
      await p.evaluate(() => updateFab.want()); await wait(300); assert.match((await now()).btn, /99\.0\.0/);
      await p.locator('.upd-fab').click(); await wait(1500);
      const x = await now(); assert.match(x.said, /看板沒有重開：已經有 99\.0\.0/); assert.ok(x.said.includes('還是 ' + VERSION)); assert.doesNotMatch(x.said, /已是最新版 /); assert.match(x.btn, /99\.0\.0/);
      await p.evaluate(() => updateFab.want()); await wait(300); assert.match((await now()).btn, /99\.0\.0/, 'looked again: still there');
    });
  } finally { b.close(); }
});

test('the new one takes long: the page waits until the one before can be back (over 60 s), and then says so; nothing at all: said after 100 s, and it stays', async (t) => {
  const b = await board({ root: folder(VERSION) });
  try {
    for (const backAt of [80, 0]) await page(t, b.port, async (p, now) => {
      let looks = 0, on = false;   // (the page looks once a second: its seconds made short, its looks counted)
      await p.route('**/api/restart', (r) => { on = true; return r.fulfill({ json: { ok: true, restarted: true, from: VERSION, to: '99.0.0' } }); });
      await p.route('**/api/ping', (r) => { if (!on) return r.continue(); looks++; return backAt && looks >= backAt ? r.fulfill({ json: { app: 'session-board', version: VERSION, pid: 2, restartEnded: 'back' } }) : r.abort(); });
      await p.evaluate(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 1000 ? 5 : ms, ...a); const f = document.querySelector('.upd-fab'); f.hidden = false; f.click(); });
      const want = backAt ? /已經換回原來的 / : /看板 100 秒內沒有開回來/;
      let x; for (let i = 0; i < 200 && !want.test((x = await now()).said); i++) await wait(100);
      assert.match(x.said, want); assert.ok(looks >= (backAt || 100), String(looks));
      await wait(10000); assert.match((await now()).said, want, 'it stays');
    });
  } finally { b.close(); }
});

test('started again in place of a new one that did not come up: told by the ping and in the bell', async () => {
  const b = await board({ root: folder('99.0.0'), fellBack: '99.0.0' });
  try {
    assert.strictEqual((await b.call('GET', '/api/ping')).json.restartEnded, 'back');
    assert.match((await b.call('GET', '/api/notices')).json.open.find((y) => y.key === 'board-restart').text, /99\.0\.0，起不來，所以換回/);
  } finally { b.close(); }
});
