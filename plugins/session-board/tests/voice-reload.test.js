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
    const came = async () => { for (let i = 0; i < 40 && !loads; i++) await p.waitForTimeout(100); await p.waitForSelector('#foot textarea').catch(() => {}); await p.waitForTimeout(800); };   // (the page reloaded and drawn, 4 seconds at most)
    const newPage = async () => { tag += 'x'; await p.evaluate(() => { poll(); }).catch(() => {}); await p.waitForTimeout(1200); };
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
      // 3. the mic's words in the box, not sent: what the tidying changed is still listed, so not yet; pressed, it reloads
      await p.evaluate(() => { poll(); }).catch(() => {}); await p.waitForTimeout(1200);
      check(loads === 0, 'the mic\'s words not sent yet: not reloaded', loads);
      await p.evaluate(() => { reloadKeepingDrafts(true); }).catch(() => {}); await came();
      check(loads === 1, 'pressed: the new page comes in', loads);
      check(await value() === HEARD, 'after the reload: every word still there', await value());
    }
    // the words sent, a correction asked about: kept until that is answered; then reloaded by itself. Emptied: at once
    for (const how of ['sent', 'emptied']) {
      await open(); await p.evaluate(() => { window.__tidy = null; });
      await p.click('#foot .micbtn'); await p.evaluate((w) => __hear(w), HEARD); await p.click('#foot .micbtn'); await p.waitForFunction(() => window.__tidy);
      await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD); await p.waitForFunction(() => !voice.state);
      if (how === 'emptied') await p.fill('#foot textarea', '');
      else {
        let answer; const asked = new Promise((r) => { answer = r; });
        await p.route('**/api/vocab', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await asked; await route.fulfill({ json: { ok: true, learned: [{ heard: '第一段', meant: '第一節' }] } }); });
        await p.route('**/api/send', (route) => route.fulfill({ json: { ok: true } }));
        await p.fill('#foot textarea', HEARD.replace('第一段', '第一節')); await p.click('#foot .sendbtn'); await p.waitForTimeout(300);
        await newPage(); check(loads === 0, 'sent, the correction being looked up: not reloaded', loads);
        answer(); await p.waitForSelector('#foot .vm-lrow', { timeout: 3000 }).catch(() => check(false, 'the 記住 card is there', 0)); await p.evaluate(() => { poll(); }); await p.waitForTimeout(800);
        check(loads === 0, 'sent, 記住這個更正 on screen: not reloaded', loads);
        await p.waitForFunction(() => !document.querySelector('#foot .vm-lrow'), null, { timeout: 8000 }).catch(() => {});
      }
      tag += 'z'; await p.evaluate(() => { poll(); }).catch(() => {}); await came();
      check(loads >= 1, how + ': the new page comes in by itself', loads);
      await p.unroute('**/api/vocab'); await p.unroute('**/api/send');
    }
    // 4. the mic pressed while the drafts are being saved just before a reload
    await open();
    let release; const held = new Promise((r) => { release = r; });
    await p.route('**/api/draft', async (route) => { await held; await route.continue().catch(() => {}); });
    await p.fill('#foot textarea', '前面打的'); tag += 'y'; await p.evaluate(() => { poll(); }); await p.waitForTimeout(500);
    await p.click('#foot .micbtn'); await p.evaluate((w) => __hear(w), HEARD);
    release(); await p.waitForTimeout(2000);
    check(loads === 0 && await value() === '前面打的' + HEARD, 'pressed while saving before a reload: not reloaded', { loads, v: await value() });
    await p.unroute('**/api/draft');
    // 5. the end of the sentence comes only after 結束 is pressed (or was taken back just before): it is in what is tidied;
    // a last answer that lacks the end of what was on screen does not take it out
    for (const [shown, last, what] of [[HEARD.slice(0, -5), HEARD, 'the last words come after 結束'], [HEARD, HEARD.slice(0, -5), 'the last answer lacks the end'],
      [HEARD.replace('這是', '這事'), HEARD.slice(0, -5), 'the last answer changes a word and lacks the end']]) {
      await open(); await p.evaluate(() => { window.__tidy = null; const f = window.fetch; window.__asked = ''; window.fetch = (u, o) => { if (u === '/api/tidy') window.__asked = JSON.parse(o.body).text; return f(u, o); }; });
      await p.click('#foot .micbtn'); await p.evaluate(([a, b]) => { __hear(a); window.__last = b; }, [shown, last]);
      await p.click('#foot .micbtn'); await p.waitForFunction(() => window.__tidy);
      check(await p.evaluate(() => window.__asked) === HEARD, what + ': all of it tidied', await p.evaluate(() => window.__asked));
      await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD); await p.waitForFunction(() => !voice.state);
      check(await value() === HEARD, what + ': all of it in the box', await value());
    }
    // where the end missing from the last answer is taken from, and when it is not
    for (const [shown, last, want] of [
      ['請你幫我檢查一下最後幾個字', '請妳幫我檢查一下', '請妳幫我檢查一下最後幾個字'],
      ['先檢查一下前面再檢查一下後面的字', '先檢查一下前面，再檢查一下', '先檢查一下前面，再檢查一下後面的字'],   // the same words twice: the later one
      ['我要去去看', '我要去看', '我要去看'], ['哥特 push 一下', 'git push 一下', 'git push 一下'],   // corrected, nothing missing
      ['今天天氣很好我們出門', '完全不同', '完全不同'],   // no place found: as answered
      ['請你看一下 README file', '請妳看一下 README', '請妳看一下 README file'],
      ['用哥特推上去然後告訴我', '用 GitHub 推上去', '用 GitHub 推上去然後告訴我'],   // put right near the start, longer than what was on screen
      ['哥特一下最後', 'git push 一下', 'git push 一下最後'],
      ['先檢查後檢測', '先檢查後檢查', '先檢查後檢查'], ['好的好的', '好的', '好的好的'],   // a word there twice
      // a piece taken out before the end, the end there: as answered
      ['Please remove these old temporary build artifacts now', 'Please remove now', 'Please remove now'],
      ['please check it and remove it', 'please remove it', 'please remove it'], ['先看一下然後再改一下', '先改一下', '先改一下'],
      // the end written another way, nothing cut: as answered (a number, a word)
      ['請幫我看一下第一百二十三', '請幫我看一下第123', '請幫我看一下第123'], ['我們約下午三點四十五分', '我們約下午3:45', '我們約下午3:45'],
      ['進度已經到百分之九十五', '進度已經到95%', '進度已經到95%'], ['請更新到零點九十八點一', '請更新到0.98.1', '請更新到0.98.1'],
      ['我明天要去台北看朋友', '我明天要去台北了', '我明天要去台北了'], ['幫我開啟 session board', '幫我開啟 sessions', '幫我開啟 sessions'],
      ['看到字消失了吧', '看到字消失啦', '看到字消失啦'],
      // the last letter heard twice for a moment (asked 2026-12-26): not put back
      ['寄信不只在這幾支支', '寄信不只在這幾支', '寄信不只在這幾支'], ['寄信不只在這幾支 支', '寄信不只在這幾支。', '寄信不只在這幾支。'],
      ['一共有 100', '一共有 10', '一共有 100'], ['press the letter b b', 'press the letter b', 'press the letter b b'],   // (a digit, a letter: put back)
      ['我要去去看。', '我要去看。', '我要去看。'], ['請你檢查一下，最後幾個字。', '請你檢查一下。', '請你檢查一下，最後幾個字。'],   // the marks not doubled
      ['說過的話', '', '說過的話'], ['短', '比較長的一句', '比較長的一句'],
    ]) { const got = await p.evaluate(([a, b]) => (typeof voiceKeepEnd === 'function' ? voiceKeepEnd(a, b) : null), [shown, last]); check(got === want, 'the end: ' + shown + ' / ' + last, got); }
    // the tidied words, a last line of only the letter before it: gone; a last line of its own that says something: kept
    for (const [x, want, taught = []] of [['不只在這幾支。\n\n支', '不只在這幾支。'], ['不只在這幾支\n支。', '不只在這幾支'], ['第一項好\n\n第二項不好', '第一項好\n\n第二項不好'], ['要改這幾支。\n\n好', '要改這幾支。\n\n好'], ['選 1\n1', '選 1\n1'], ['選 A\nA', '選 A\nA'], ['好\n好', '好\n好'], ['- 蘋果\n- 果', '- 蘋果\n- 果'], ['1. 蘋果\n2. 果', '1. 蘋果\n2. 果'], ['蘋果\n 果', '蘋果\n 果'], ['這幾支\n「支」', '這幾支\n「支」'], ['看看', '看看'], ['不只在這幾支。\n\n⟦隻→支⟧', '不只在這幾支。'], ['⟦只→支⟧援這幾支。\n\n⟦隻→支⟧', '支援這幾支。'],
      ['不只在這幾支。\n\n⟦隻→支⟧', '不只在這幾支。', [{ heard: '隻', meant: '枝', kind: 'changed', got: '支' }]], ['不只在這幾支。\n\n⟦支｜枝⟧', '不只在這幾支。', [{ heard: '支', meant: '枝', kind: 'doubt', got: '枝' }]]]) {
      await open(); await p.evaluate(() => { window.__tidy = null; }); await p.click('#foot .micbtn'); await p.evaluate(() => __hear('隨便說')); await p.click('#foot .micbtn'); await p.waitForFunction(() => window.__tidy);
      await p.evaluate(([y, z]) => __tidy({ done: true, text: y, taught: z }, true), [x, taught]); await p.waitForFunction(() => !voice.state); check(await value() === want, 'tidied: ' + JSON.stringify(x), await value());
      const rows = await p.evaluate(() => (voiceNotes.get(cur().sessionId) || { marks: [] }).marks.map((m) => m.from + '@' + m.pos).join()), exp = /^⟦/.test(x) ? '只@0' : '';
      check(rows === exp, 'its corrections, none of the line taken out: ' + JSON.stringify(x), rows);
    }
    // 6. what the line under the box says while the last words are waited for, then while tidying
    await open(); await p.evaluate(() => { window.__tidy = null; });
    await p.click('#foot .micbtn'); await p.evaluate((w) => __hear(w), HEARD);
    const line = () => p.evaluate(() => [document.querySelector('#foot .voice-st').textContent, document.querySelector('#foot .micbtn').getAttribute('aria-label')].join('|'));
    const l0 = await p.evaluate(() => { document.querySelector('#foot .micbtn').click(); return [document.querySelector('#foot .voice-st').textContent, document.querySelector('#foot .micbtn').getAttribute('aria-label')].join('|'); });
    check(/收尾中/.test(l0) && !/排版/.test(l0), 'waiting for the last words: not called 自動排版', l0);
    await p.waitForFunction(() => window.__tidy); check(/自動排版中…/.test(await line()), 'then 自動排版中', await line());
    await p.evaluate((x) => __tidy({ done: true, text: x }, true), HEARD); await p.waitForFunction(() => !voice.state);
    // 7. a recording never answered: the first press warns, the second reloads
    await open(); await p.route('**/api/transcribe', () => {});
    await p.evaluate(() => { const s = cur(); Object.assign(voice, { sid: s.sessionId, state: 'listening', rec: null, mode: 'record', engine: 'local', recorded: Promise.resolve({ audio: 'x', mime: 'audio/webm' }), target: null, base: '', tail: '', heard: '', alts: [], failed: '' }); voiceFinish(); });
    await p.waitForTimeout(200); await p.evaluate(() => { reloadKeepingDrafts(true); }); await p.waitForTimeout(800);
    check(loads === 0, 'transcribing, pressed once: warned', loads);
    await p.evaluate(() => { reloadKeepingDrafts(true); }).catch(() => {}); await came();
    check(loads === 1, 'transcribing, pressed again: reloaded', loads);
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
