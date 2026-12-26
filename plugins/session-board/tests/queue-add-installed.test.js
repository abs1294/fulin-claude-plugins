'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/queue-add-installed.test.js
// The add flow in 設定 →「帳號」 offers only a provider whose CLI is on this computer (asked 2026-12-23): one that is not
// says how to install it and has 重新檢查; found after that, it can be added. Run in a real browser - headless, no window.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-queueadd-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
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
test('a CLI not installed cannot be added to the queue; after 重新檢查 finds it (and it says it is signed in), it can', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server, bin = '';
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    // Adding a Copilot plan is signing it in (0.106.16): found is not enough - 加入佇列 is there once the CLI says it is
    // signed in. This one says so as soon as it is on the computer; what a signed-out one gets is tests/copilotlogin-page.test.js.
    const cp = () => (bin ? { loggedIn: true, kind: '沿用 gh 的登入', email: 'octo-test', plan: '' } : null);
    const who = { claude: () => null, codex: () => null, gemini: () => null, copilot: cp, copilotKept: cp, copilotAnswer: () => Promise.resolve(cp()), settle: () => Promise.resolve(), forget() {}, forgetClaude() {} };
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, who, copilotBin: () => bin, codexBin: () => '', geminiBin: () => '', remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(() => goPlace('settings'));
    const press = (sel) => p.locator(sel).first().evaluate((x) => x.click());   // (the tab it is on may not be the one showing)
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="copilot"]', { state: 'attached', timeout: 8000 });
    await press('[data-addkind="copilot"]');
    const again = p.locator('button[aria-label="重新檢查裝好了沒：Copilot · Free"]'), add = p.locator('button[aria-label="加入佇列：Copilot · Free"]');
    await again.waitFor({ state: 'attached', timeout: 8000 });
    assert.strictEqual(await add.count(), 0, 'not installed: no 加入佇列');
    const row = await again.evaluate((x) => x.closest('.auth-row').textContent);
    assert.match(row, /未安裝/); assert.match(row, /npm|安裝/);
    // the board refuses it too, for a page drawn before this rule
    const r = await p.evaluate(async () => { const x = await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'copilot', accountId: 'free', enabled: true }] }); return { ok: x.ok, error: x.data.error }; });
    assert.strictEqual(r.ok, false); assert.match(r.error, /還沒裝 Copilot CLI/);
    // looked again while still missing: says so, still not offered
    await again.evaluate((x) => x.click());
    await p.waitForFunction(() => /還是沒找到 Copilot/.test(document.body.textContent), null, { timeout: 10000 });
    assert.strictEqual(await add.count(), 0);
    bin = '/fake/copilot';
    await again.evaluate((x) => x.click());
    await add.waitFor({ state: 'attached', timeout: 10000 });
    assert.match(await add.evaluate((x) => x.closest('.auth-row').textContent), /登入：octo-test（沿用 gh 的登入）/, 'and as whom it is signed in is under its name');
    assert.strictEqual(await p.locator('button[aria-label="登入並加入：Copilot · Free"]').count(), 0, 'signed in already: no sign-in asked for');
    await add.evaluate((x) => x.click());
    await p.waitForFunction(async () => ((await api('/api/accounts')).data.queue || []).some((i) => i.id === 'copilot:free'), null, { timeout: 10000 });
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
