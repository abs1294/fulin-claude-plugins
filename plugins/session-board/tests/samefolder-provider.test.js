'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/samefolder-provider.test.js
// 「＋ 同資料夾開新對話」 follows the conversation it is in (asked 2026-12-22: 同資料夾開新對話的按鈕沒有跟著模型走): a Codex
// conversation's opens a Codex one, a Claude one's a Claude one - whatever the relay queue's current item is. Opened from
// no conversation (the harness health check, createIn unnamed): the relay queue decides, nothing named.
// And the 新對話 page is gone (asked 2026-12-22): its button and an old #new address go to the first page.
// Run in a real browser - headless, no window - with the real board; /api/new is answered here, nothing is started.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-sameprov-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const CL = '11111111-2222-3333-4444-555555555555', CX = '66666666-7777-8888-9999-000000000000', CP = '12121212-3434-5656-7878-909090909090';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: CL, cwd: SB, title: 'claude one', createdAt: Date.now() - 60000 },
  { sessionId: CX, cwd: SB, title: 'codex one', provider: 'codex', compactCount: 0, msgCount: 0, createdAt: Date.now() - 50000 },
  { sessionId: CP, cwd: SB, title: 'copilot one', provider: 'copilot', compactCount: 0, msgCount: 0, createdAt: Date.now() - 40000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', CL + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: CL, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'cd'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
test('同資料夾開新對話 opens with the conversation\'s own provider; the 新對話 button lands on the first page', async (t) => {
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
    const asked = [];
    // answered here: the new one is the Claude conversation already there (nothing is started)
    await p.route('**/api/new', async (r) => { asked.push(JSON.parse(r.request().postData() || '{}')); await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, sessionId: CL }) }); });
    await p.route('**/api/send', async (r) => { await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); });
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 }); await p.waitForTimeout(800);
    // the relay queue sits on Codex: an unnamed new conversation would be Codex - the Claude one's button must still say Claude
    await p.evaluate(() => { features.defaultProvider = 'codex'; });
    const press = async (sid) => {
      await p.evaluate((sid) => openChat(sid), sid);
      await p.waitForFunction((sid) => active === sid, sid, { timeout: 8000 });   // (its own heading, not the one before)
      const btn = p.locator('#main .head > button.btn', { hasText: '同資料夾開新對話' });
      await btn.waitFor({ timeout: 8000 });
      const title = await btn.evaluate((x) => x.getAttribute('title') || x.dataset.tipText || '');   // (the board's own tooltip takes title over: tipTake)
      const n = asked.length; await btn.click();
      for (let i = 0; i < 40 && asked.length === n; i++) await p.waitForTimeout(100);
      // the page goes on to the one /api/new answered (CL) after a poll: waited for, so it does not open over the next one
      await p.waitForFunction((cl) => active === cl, CL, { timeout: 8000 }); await p.waitForTimeout(300);
      return { title, body: asked[n] };
    };
    const cx = await press(CX);
    assert.strictEqual(cx.body && cx.body.provider, 'codex', 'a Codex conversation\'s opens Codex: ' + JSON.stringify(cx));
    assert.match(cx.title, /^用 Codex 在同一個資料夾開新對話：/);
    const cp = await press(CP);
    assert.strictEqual(cp.body && cp.body.provider, 'copilot', 'a Copilot conversation\'s opens Copilot: ' + JSON.stringify(cp));
    assert.match(cp.title, /^用 Copilot /);
    const cl = await press(CL);
    assert.strictEqual(cl.body && cl.body.provider, 'claude', 'a Claude conversation\'s opens Claude though the queue is on Codex: ' + JSON.stringify(cl));
    assert.match(cl.title, /^用 Claude /);
    assert.strictEqual(cl.body.cwd, SB);
    // the harness health check, now: no conversation it comes from - the queue's, unnamed (skills cross to the other
    // providers: tried 2026-12-22, Codex took /harness:review as the converted harness review skill)
    await p.evaluate((d) => openHarness('sb', d, { due: [], pending: [], pendingCount: 0 }), SB);
    const n = asked.length;
    await p.locator('#peekBody button', { hasText: '現在跑健檢' }).click();
    for (let i = 0; i < 40 && asked.length === n; i++) await p.waitForTimeout(100);
    assert.ok(asked[n], 'the health check asked for a new conversation');
    assert.strictEqual('provider' in asked[n], false, 'the health check follows the queue: ' + JSON.stringify(asked[n]));
    await p.evaluate(() => closePeek());
    // createIn named by no conversation: the queue's, unnamed
    const m = asked.length;
    await p.evaluate((d) => createIn(d), SB);
    assert.strictEqual(asked.length, m + 1); assert.strictEqual('provider' in asked[m], false, 'no conversation to follow: the queue decides');
    // no 新對話 page any more (asked 2026-12-22): the side's 新對話 and an old #new address both land on the first page
    assert.strictEqual(await p.evaluate(() => typeof drawNew), 'undefined');
    await p.evaluate((cl) => openChat(cl), CL); await p.waitForFunction((cl) => active === cl, CL);
    await p.click('#newBtn');
    await p.waitForFunction(() => view === 'home' && !!document.getElementById('homeAsk'), null, { timeout: 8000 });
    await p.evaluate((cl) => openChat(cl), CL); await p.waitForFunction((cl) => active === cl, CL);
    await p.evaluate(() => goPlace('new'));
    await p.waitForFunction(() => view === 'home' && !!document.getElementById('homeAsk'), null, { timeout: 8000 });
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
