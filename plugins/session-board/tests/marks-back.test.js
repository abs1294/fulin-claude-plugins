'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/marks-back.test.js
// A picture's ［圖1］ is still in the box after going to another conversation and back (asked 2026-12-23), where it stood.
// Run in a real browser - headless, no window - with the real board; nothing is sent.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-marks-');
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
test('pictures keep their marks across conversations, in place; one taken off does not come back', async (t) => {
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
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 }); await p.waitForTimeout(800);
    const open = async (sid) => { await p.evaluate((sid) => openChat(sid), sid); await p.waitForFunction((sid) => active === sid && document.querySelector('#foot') && document.querySelector('#foot').dataset.sid === sid && document.querySelector('#foot textarea'), sid, { timeout: 8000 }); await p.waitForTimeout(400); };
    const box = () => p.evaluate(() => ({ text: document.querySelector('#foot textarea').value, pics: (pendingImgs.get(active) || []).map((x) => x.tag) }));
    const paste = () => p.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = c.height = 8; const blob = await new Promise((r) => c.toBlob(r));
      const d = new DataTransfer(); d.items.add(new File([blob], 'a.png', { type: 'image/png' }));
      const ta = document.querySelector('#foot textarea'); ta.focus(); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    });
    const has = (m) => p.waitForFunction((m) => document.querySelector('#foot textarea').value.includes(m), m, { timeout: 8000 });
    const away = async () => { await open(CL); assert.deepStrictEqual(await box(), { text: '', pics: [] }, 'not into the other one'); await open(CX); };
    // a picture and nothing else
    await open(CX); await paste(); await has('［圖1］'); await away();
    assert.deepStrictEqual(await box(), { text: '［圖1］', pics: [1] });
    // words round it: back where it stood
    await p.locator('#foot textarea').press('End'); await p.keyboard.type('before '); await paste(); await has('［圖2］'); await p.keyboard.type(' after');
    const full = '［圖1］before ［圖2］ after';
    assert.strictEqual((await box()).text, full);
    await away(); assert.deepStrictEqual(await box(), { text: full, pics: [1, 2] });
    // typing after coming back takes nothing off
    await p.locator('#foot textarea').press('End'); await p.keyboard.type('!'); assert.deepStrictEqual((await box()).pics, [1, 2]);
    // a mark deleted takes its picture, and neither comes back
    await p.locator('#foot textarea').fill('before ［圖2］ after'); await away();
    assert.deepStrictEqual(await box(), { text: 'before ［圖2］ after', pics: [2] });
    // the words changed elsewhere: those, and the picture's mark before them
    assert.strictEqual(await p.evaluate(() => withMarks(active, 'other words')), '［圖2］other words');
    // a file's mark the same way (review 2026-12-24: only pictures were
    // tested), and a draft changed on another device keeps both marks
    assert.strictEqual(await p.evaluate(() => {
      pendingFiles.set(active, [{ tag: 1, name: 'a.pdf', path: '/tmp/a.pdf' }]);
      return withMarks(active, 'words from the phone');
    }), '［圖2］［檔1］words from the phone');
    assert.strictEqual(await p.evaluate(() => withMarks(active, '［檔1］already there')), '［圖2］［檔1］already there', 'a mark already in the words is not doubled');
    assert.deepStrictEqual(errs, []);
  } finally { if (b) await b.close(); if (server) { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } }
});
