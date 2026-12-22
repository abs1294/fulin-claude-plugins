'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/harness-approve-taken.test.js
// A harness approval sent from the board is said done only when harness's own hook has taken it - the item has left
// 待核 (asked 2026-12-22: in a Codex conversation the converted hook runs only once trusted; untrusted, the item stayed
// pending, tried with the real Codex CLI). Real browser, real board; /api/new, /api/send and /api/harness answered here.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-approve-');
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
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
test('a harness approval is said done only once it has left 待核; not taken (Codex hooks untrusted) the card says so', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    for (const w of [1300, 390]) {
      const ctx = await b.newContext({ viewport: { width: w, height: 844 }, serviceWorkers: 'block' });
      await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      const ID1 = 'p-20261222-01', ID2 = 'p-20261222-02';
      let waiting = [ID1, ID2], down = false; const sent = [];
      // the queue opened a Codex conversation for the approvals, one the page's list does not have yet; the line goes there
      const NEW = '77777777-8888-9999-aaaa-' + String(w).padStart(12, '0');
      await p.route('**/api/new', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, sessionId: NEW, provider: 'codex' }) }));
      await p.route('**/api/send', (r) => { sent.push(JSON.parse(r.request().postData() || '{}')); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); });
      // what harness keeps: the items still waiting, as the hook left them (or did not)
      await p.route('**/api/harness?*', (r) => down ? r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ states: { [SB]: { installed: true, pending: waiting.map((id) => ({ id, level: 'red', summary: 's' })), pendingCount: waiting.length, due: [] } } }) }));
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#homeAsk', { timeout: 20000 }); await p.waitForTimeout(800);
      await p.evaluate((d) => { approveWaitMs = 4000; openHarness('sb', d, { due: [], pending: [{ id: 'p-20261222-01', level: 'red', summary: '加一條規則' }, { id: 'p-20261222-02', level: 'red', summary: '另一條' }], pendingCount: 2 }); }, SB);
      const card = p.locator('#peekBody .hp').filter({ hasText: ID1 });
      await card.locator('.hp-h input').check();
      await p.locator('#peekBody .hp-h .hp-acts button, #peekBody button', { hasText: /^核可 1 筆$/ }).first().click();
      await card.locator('.hp-done', { hasText: '等它處理' }).waitFor({ timeout: 5000 });
      assert.strictEqual(sent.at(-1).text, '核可 ' + ID1);
      // not taken: said on the card, with why (a Codex conversation: trust its hooks) and a way to send it again
      const bad = card.locator('.hp-bad'); await bad.waitFor({ timeout: 15000 });
      const said = await bad.textContent();
      assert.match(said, /^還沒生效：/); assert.match(said, /Codex/); assert.match(said, /\/hooks/);
      assert.strictEqual(await card.locator('.hp-done', { hasText: /^已核可$/ }).count(), 0, 'not said done');
      // the words stay inside the card, nothing over another
      const box = await card.evaluate((c) => { const r = (e) => e.getBoundingClientRect(); const a = r(c), t = r(c.querySelector('.hp-bad')), g = r([...c.querySelectorAll('.hp-a button')].find((x) => x.textContent === '再送一次')); return { in: t.left >= a.left - 1 && t.right <= a.right + 1 && g.right <= a.right + 1, over: !(g.right <= t.left || g.left >= t.right || g.bottom <= t.top || g.top >= t.bottom) }; });
      assert.deepStrictEqual(box, { in: true, over: false }, w + ': ' + JSON.stringify(box));
      // trusted now, sent again while still waiting: sent a second time, and it leaves 待核 - then, and only then, done
      const before = sent.length;
      await card.locator('.hp-a button', { hasText: '再送一次' }).click();
      await card.locator('.hp-done', { hasText: '等它處理' }).waitFor({ timeout: 5000 });
      assert.strictEqual(sent.length, before + 1); assert.strictEqual(sent.at(-1).text, '核可 ' + ID1);
      waiting = [ID2];
      await card.locator('.hp-done', { hasText: /^已核可$/ }).waitFor({ timeout: 15000 });
      assert.strictEqual(await card.locator('.hp-bad').count(), 0);
      // taken meanwhile (busy past the wait, done since): 再送一次 says so and sends nothing a second time
      const card2 = p.locator('#peekBody .hp').filter({ hasText: ID2 });
      await card2.locator('.hp-h input').check();
      await p.locator('#peekBody button', { hasText: /^核可 1 筆$/ }).first().click();
      await card2.locator('.hp-bad').waitFor({ timeout: 15000 });
      // what is waiting not readable: 再送一次 sends nothing and says so, and can be pressed again
      const sentNow = sent.length; down = true;
      await card2.locator('.hp-a button', { hasText: '再送一次' }).click();
      await card2.locator('.hp-bad', { hasText: '讀不到' }).waitFor({ timeout: 5000 });
      assert.strictEqual(sent.length, sentNow, 'not sent while unknown');
      assert.strictEqual(await card2.locator('.hp-a button', { hasText: '再送一次' }).isEnabled(), true);
      down = false; waiting = [];
      await card2.locator('.hp-a button', { hasText: '再送一次' }).click();
      await card2.locator('.hp-done', { hasText: /^已核可$/ }).waitFor({ timeout: 5000 });
      assert.strictEqual(sent.length, sentNow, 'not sent again');
      assert.deepStrictEqual(errs, [], 'no page errors');
      await ctx.close();
    }
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
