'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/war-loading.test.js
// The war room while a month is asked for (asked 2026-12-22: 「11 月過這麼久了，在算用量的時候還是要算這麼久」): a month
// kept and unchanged comes back at once (lib/monthly.js), so the page says 讀取中 first, and 計算中 only when the answer
// is still out after a moment. In a real browser - headless - with the real board; the answer is held back here.
// the month's figures are made up here.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-warcards-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: SB, title: 'open one', createdAt: Date.now() - 60000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
test('the war room says 讀取中 at first, 計算中 only when the month is still out after a moment; 重新計算 keeps the figures', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const held = [];
    await p.route('**/api/usage?*', (r) => { held.push(r); });   // held: answered below, when the test says
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof sessions !== 'undefined' && sessions.length > 0 && !placeQuiet, null, { timeout: 20000 });
    await p.evaluate(() => { drawWar(); warMonth = '2026-11'; loadUsage(); });
    const said = () => p.evaluate(() => (document.querySelector('#month') || {}).innerText || '');
    await p.waitForFunction(() => /讀取中/.test((document.querySelector('#month') || {}).innerText || ''));
    assert.doesNotMatch(await said(), /計算中/, 'not said to be adding up while it may only be reading');
    await p.waitForFunction(() => /計算中…正在加總這個月的用量/.test((document.querySelector('#month') || {}).innerText || ''), null, { timeout: 4000 });
    for (const r of held.splice(0)) {
      const ym = new URL(r.request().url()).searchParams.get('month'), z = { in: 0, out: 0, cw: 0, cr: 0, tok: 9000, cost: 12.5, n: 42 };
      await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, priced: true, month: ym, computedAt: Date.now(), from: Date.now() - 86400000 * 3, daysInMonth: 30, total: z, sessionCount: 1, records: 42, days: Array.from({ length: 30 }, (_, i) => Object.assign({ day: i + 1 }, z)), models: [], projects: [], roles: [], sessions: [], providers: { month: ym, rows: [] } }) });
    }
    await p.waitForSelector('#month .kpi');
    assert.doesNotMatch(await said(), /讀取中|計算中/, 'answered: neither is left');
    // 重新計算 with the figures already there: they stay, with 重新計算中… beside them (not the box that stands for none)
    await p.evaluate(() => { loadUsage(true); });   // (not waited for: its answer is held)
    await p.waitForFunction(() => /重新計算中…/.test((document.querySelector('#month') || {}).innerText || ''));
    assert.ok(await p.$('#month .kpi'), 'the figures kept while added up again');
    assert.doesNotMatch(await said(), /計算中…正在加總|讀取中/);
    for (const r of held.splice(0)) await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'x' }) });
    assert.deepStrictEqual(errs, []);
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
