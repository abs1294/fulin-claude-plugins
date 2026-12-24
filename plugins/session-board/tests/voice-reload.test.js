'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Speaking into the mic while the board's page file changes (asked 2026-12-24: 「使用麥克風辨識的時候，有幾次會突然把一段話
// 消失」). A tab reloads itself when the page file is newer; it did so in the middle of speaking too: the listening ended
// unseen, and while the words were being tidied only the part streamed so far was kept. Now it waits for the mic.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened; the recognizer is a
// stand-in the test speaks through, /api/tidy and the page's tag are answered by the test.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-voice-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'voice test', createdAt: Date.now() - 60000 }]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '幫我看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好，我看一下。' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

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
const HEARD = '這是第一段話要先說明問題然後第二段話說明我想怎麼改最後第三段話是要注意的地方';
test('the page file changes while the mic is used: nothing said is lost', async (t) => {
  let b, server; const fails = [];
  const check = (ok, what, got) => { if (!ok) fails.push(what + '  →  ' + JSON.stringify(got)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    let tag = 'A', loads = 0; p.on('load', () => loads++);
    await p.route('**/api/sessions', async (route) => { const r = await route.fetch(), j = await r.json(); j.page = tag; await route.fulfill({ response: r, json: j }); });
    await p.route('**/api/tidy/warm', (route) => route.fulfill({ json: { ok: true } }));
    await p.addInitScript(() => {
      window.webkitSpeechRecognition = window.SpeechRecognition = class { constructor() { window.__rec = this; } start() {} stop() { setTimeout(() => { if (window.__last) this.onresult({ results: [Object.assign([{ transcript: window.__last }], { isFinal: true })] }); window.__last = ''; this.onend(); }, 60); } };
      window.__hear = (words) => window.__rec.onresult({ results: [Object.assign([{ transcript: words }], { isFinal: false })] });
      // the tidying, one piece at a time as the test says
      const real = window.fetch;
      window.fetch = (u, o) => {
        if (u !== '/api/tidy') return real(u, o);
        const enc = new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({ start(c) { window.__tidy = (x, end) => { c.enqueue(enc.encode(JSON.stringify(x) + '\n')); if (end) c.close(); }; } }), { status: 200 }));
      };
    });
    const value = () => p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return ta && ta.value; });
    const open = async () => {
      await p.goto('about:blank'); await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'load' });
      await p.waitForSelector('#foot textarea', { timeout: 20000 }); await p.waitForTimeout(1200);
      await p.fill('#foot textarea', ''); await p.waitForTimeout(400); loads = 0;
    };
    const newPage = async () => { tag += 'x'; await p.evaluate(() => { poll(); }).catch(() => {}); await p.waitForTimeout(2500); };
    // 1. while listening: not reloaded, still listening, the words go on; reloaded once it is over, every word there
    await open();
    await p.click('#foot .micbtn'); await p.evaluate((w) => __hear(w), HEARD.slice(0, 12));
    await newPage();
    check(loads === 0, 'listening: not reloaded', loads);
    check(await p.evaluate(() => voice.state) === 'listening', 'listening: still listening', await p.evaluate(() => voice.state));
    if (loads === 0) {
      await p.evaluate(() => { reloadKeepingDrafts(true); }); await p.waitForTimeout(600);
      check(loads === 0, 'listening, 重新整理 pressed: said to finish first, not reloaded', loads);
      await p.evaluate((w) => __hear(w), HEARD);
      await p.click('#foot .micbtn'); await p.waitForFunction(() => window.__tidy);
      // 2. while tidying, a part of it back
      await p.evaluate((x) => __tidy({ d: x }), HEARD.slice(0, 5));
      await newPage();
      check(loads === 0, 'tidying: not reloaded', loads);
      await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD);
      await p.waitForFunction(() => !voice.state); check(await value() === HEARD, 'tidied: every word in the box', await value());
      await p.evaluate(() => { poll(); }).catch(() => {}); await p.waitForTimeout(3000);
      check(loads === 1, 'the mic done: the new page comes in', loads);
      check(await value() === HEARD, 'after the reload: every word still there', await value());
    }
    // 3. the mic pressed while the drafts are being saved just before a reload
    await open();
    let release; const held = new Promise((r) => { release = r; });
    await p.route('**/api/draft', async (route) => { await held; await route.continue().catch(() => {}); });
    await p.fill('#foot textarea', '前面打的'); tag += 'y'; await p.evaluate(() => { poll(); }); await p.waitForTimeout(500);
    await p.click('#foot .micbtn'); await p.evaluate((w) => __hear(w), HEARD);
    release(); await p.waitForTimeout(2000);
    check(loads === 0 && await value() === '前面打的' + HEARD, 'pressed while saving before a reload: not reloaded', { loads, v: await value() });
    await p.unroute('**/api/draft');
    // 4. the end of the sentence comes only after 結束 is pressed (or was taken back just before): it is in what is tidied;
    // a last answer that lacks the end of what was on screen does not take it out
    for (const [shown, last, what] of [[HEARD.slice(0, -5), HEARD, 'the last words come after 結束'], [HEARD, HEARD.slice(0, -5), 'the last answer lacks the end']]) {
      await open(); await p.evaluate(() => { window.__tidy = null; const f = window.fetch; window.__asked = ''; window.fetch = (u, o) => { if (u === '/api/tidy') window.__asked = JSON.parse(o.body).text; return f(u, o); }; });
      await p.click('#foot .micbtn'); await p.evaluate(([a, b]) => { __hear(a); window.__last = b; }, [shown, last]);
      await p.click('#foot .micbtn'); await p.waitForFunction(() => window.__tidy);
      check(await p.evaluate(() => window.__asked) === HEARD, what + ': all of it tidied', await p.evaluate(() => window.__asked));
      await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD); await p.waitForFunction(() => !voice.state);
      check(await value() === HEARD, what + ': all of it in the box', await value());
    }
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
