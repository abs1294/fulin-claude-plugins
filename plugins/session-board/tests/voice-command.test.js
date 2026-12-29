'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// /voice typed in the board: it presses the board's own mic (asked 2026-12-29). In a real browser, headless; the
// recognizer is a stand-in the test speaks through, /api/tidy is answered by the test.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-voicecmd-');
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
test('/voice typed: the board\'s mic starts, nothing is sent', async (t) => {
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
    ctx.setDefaultTimeout(10000); const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.route('**/api/tidy/warm', (route) => route.fulfill({ json: { ok: true } }));
    await p.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {}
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
      await p.fill('#foot textarea', ''); await p.waitForTimeout(400);
    };
    // /voice: the board's mic, from the list or sent, in a conversation and on the first page; nothing goes to Claude (asked 2026-12-29)
    const sends = []; p.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(send|new|open)\b/.test(r.url())) sends.push(r.url()); });
    const typed = (sel, v, at) => p.evaluate(([q, x, n]) => { const ta = document.querySelector(q); ta.focus(); ta.value = x; ta.setSelectionRange(n, n); ta.dispatchEvent(new Event('input', { bubbles: true })); }, [sel, v, at == null ? v.length : at]);
    const now = (sel) => p.evaluate((q) => ({ state: voice.state, target: voice.target ? voice.target.id : '', v: document.querySelector(q).value, on: !!document.querySelector('.micbtn.on') }), sel);
    const stop = async () => { await p.evaluate(() => { window.__tidy = null; }); await p.evaluate((w) => __hear(w), HEARD); await p.evaluate(() => { voiceFinish(); }); await p.waitForFunction(() => window.__tidy); await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD); await p.waitForFunction(() => !voice.state); };
    for (const [how, v, at, left] of [['the list, Enter', '/voice', 6, ''], ['the list, begun', '/voi', 4, ''], ['the list, words after it', '/voice 後面的字', 6, '後面的字'], ['the list, the caret within it', '/voice', 3, ''], ['the list, the caret within it, words after', '/voice 後面的字', 3, '後面的字'], ['the send button', '/voice', 6, '']]) {
      await open(); await typed('#foot textarea', v, at);
      const rows = await p.evaluate(() => [...document.querySelectorAll('.cmds .cmd .cn')].map((x) => x.textContent)); check(rows[0] === '/voice', how + ': listed first', rows);
      if (how === 'the send button') await p.click('#foot .sendbtn'); else await p.keyboard.press('Enter');
      await p.waitForTimeout(300); const o = await now('#foot textarea'); check(o.state === 'listening' && o.on && o.v === left, how + ': listening, the command gone', o);
      await stop(); const end = await value(); check(end.includes(HEARD) && end.includes(left) && !end.includes('/voice'), how + ': what was said is in the box', end);
    }
    check(await p.evaluate(() => matchCommands('voi', [], {}, true, false).length) === 0, 'within a sentence it is not listed', 0);
    check(await p.evaluate(() => { cmdCache.set('mine', { commands: [{ name: 'Voice' }] }); return [isVoiceCmd('/voice', 'mine'), isVoiceCmd('/voice', 'x'), isVoiceCmd('/voices', 'x'), matchCommands('voice', [{ name: 'Voice' }], {}, false, false).some((c) => c.board)].join(); }) === 'false,true,false,false', 'a command of your own with that name goes first', 0);
    await p.fill('#foot textarea', ''); await p.waitForTimeout(300); await p.goto('about:blank'); await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' }); await p.waitForSelector('#homeAsk', { timeout: 20000 }); await p.waitForTimeout(1200); await typed('#homeAsk', '/voice'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
    { const o = await now('#homeAsk'); check(o.state === 'listening' && o.target === 'homeAsk' && o.on && o.v === '', 'the first page: listening', o); }
    await stop(); { const o = await now('#homeAsk'); check(o.v === HEARD, 'the first page: what was said is in the box', o); }
    await typed('#homeAsk', ''); check(!sends.length, '/voice is never sent', sends);
    // a phone: the send button (Enter is a new line there)
    { const c2 = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' }); c2.setDefaultTimeout(10000); const q = await c2.newPage(); q.on('pageerror', (e) => errs.push(String(e)));
      await q.route('**/api/tidy/warm', (route) => route.fulfill({ json: { ok: true } }));
      await q.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} window.webkitSpeechRecognition = window.SpeechRecognition = class { start() {} stop() {} }; });
      for (const [hash, sel, btn] of [['#' + SID, '#foot textarea', '#foot .sendbtn'], ['', '#homeAsk', '.home-start']]) {
        await q.goto('about:blank'); await q.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + hash, { waitUntil: 'load' }); await q.waitForSelector(sel); await q.waitForTimeout(1200);
        await q.fill(sel, '/voice'); await q.tap(btn); await q.waitForTimeout(300);
        const o = await q.evaluate((x) => ({ state: voice.state, v: document.querySelector(x).value }), sel); check(o.state === 'listening' && o.v === '', 'a phone, ' + sel + ': listening', o);
      }
      await c2.close(); }
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
