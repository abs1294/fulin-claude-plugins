'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// A provider conversation's figures row under its title (2026-12-22): the
// provider branch of loadStats returned before the row was unhidden and
// wired to open, so a Codex conversation showed no row at all - no model,
// no usage, on any screen - while its chips sat built in a hidden box.
// Run in a real browser against the real board, desktop and phone folded:
// the row is drawn, model and usage are in the folded phone row too, and
// a tap unfolds the rest (壓縮/訊息).
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-provinfo-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '33333333-4444-5555-6666-777777777777';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{
  sessionId: SID, cwd: WORK, title: 'codex figures', createdAt: Date.now() - 60000,
  lastResultAt: Date.now() - 30000, lastSeenAt: Date.now(),
  provider: 'codex', threadId: 'thread-abc', modelSeen: 'gpt-5.2-codex',
  codexUsage: { input: 120000, cached: 80000, output: 9000, reasoning: 3000, turns: 4 },
  ctxInfo: { used: 64000, size: 258000, at: Date.now() },
  compactCount: 1, msgCount: 8,
  log: [
    { id: 'a', ts: Date.now() - 50000, role: 'user', text: 'hi' },
    { id: 'b', ts: Date.now() - 40000, role: 'assistant', text: 'hello' },
  ],
}]));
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

for (const view of [{ w: 1300, h: 900, name: 'desktop' }, { w: 390, h: 844, name: 'phone folded' }])
  test('provider figures row is drawn, model and usage in it (' + view.name + ', 2026-12-22)', async (t) => {
    let b, server;
    if (!pw) return t.skip('no playwright');
    for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
    if (!b) return t.skip('no Chromium / Chrome / Edge here');
    try {
      const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
      const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
      server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
      await new Promise((r) => server.listen(port, '127.0.0.1', r));
      const ctx = await b.newContext({ viewport: { width: view.w, height: view.h }, serviceWorkers: 'block' });
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => { const box = document.querySelector('#info'); return box && box.textContent.includes('gpt-5.2-codex'); }, null, { timeout: 20000 });
      const probe = () => p.evaluate(() => {
        const box = document.querySelector('#info');
        const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
        const byText = (pre) => [...box.querySelectorAll('.chips > *')].find((e) => e.textContent.startsWith(pre));
        return {
          hidden: box.hidden, open: box.classList.contains('open'),
          model: vis(byText('模型')), tok: vis(byText('用量')),
          cmp: vis(box.querySelector('[data-k="cmp"]')), msg: vis(box.querySelector('[data-k="msg"]')),
        };
      });
      const folded = await probe();
      assert.strictEqual(folded.hidden, false, 'the row itself is not left hidden');
      assert.strictEqual(folded.model, true, '模型 seen ' + view.name);
      assert.strictEqual(folded.tok, true, '用量 seen ' + view.name);
      if (view.w <= 720) {
        assert.deepStrictEqual([folded.cmp, folded.msg], [false, false], '壓縮/訊息 wait folded, as Claude\'s do');
        await p.evaluate(() => document.querySelector('#info .chips').click());
        await p.waitForTimeout(300);
        const open = await probe();
        assert.strictEqual(open.open, true, 'a tap unfolds the row');
        assert.deepStrictEqual([open.cmp, open.msg], [true, true], 'unfolded: 壓縮/訊息 seen');
      } else {
        assert.deepStrictEqual([folded.cmp, folded.msg], [true, true], 'desktop: the whole row at once');
      }
      assert.deepStrictEqual(errs, [], 'no page errors');
      channels.shutdown();
    } finally {
      if (server) server.close();
      if (b) await b.close();
    }
  });
