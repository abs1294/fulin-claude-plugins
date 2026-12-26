'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Typing while Claude starts or finishes talking (asked 2026-12-21: 「你講完話的時候，或者是講到一半的時候，我的輸入框會被
// 跳開，打字打到一半都會被影響」). Each change of the conversation's state (idle → busy → waiting → idle) drew the whole
// box again: a new textarea in place of the one you were typing in - the caret went to the end, a word still being put
// together with the input method was cut off, and the focus was pulled into the box from wherever you were typing.
// The box you type in stays the same element, with your caret, selection and focus; only its hint follows the state.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-keep-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'keep test', createdAt: Date.now() - 60000 }]));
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
for (const view of [{ w: 1300 }, { w: 400 }]) test('typing while the state changes: the box is kept (' + view.w + ')', async (t) => {
  let b, server; const fails = [];
  // (waited for, not for a time: a busy computer takes longer - 2026-12-24)
  const till = async (f, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms && !(await f());) await new Promise((r) => setTimeout(r, 50)); };
  const check = (ok, what, got) => { if (!ok) fails.push(what + '  →  ' + JSON.stringify(got)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#foot textarea', { timeout: 20000 });
    await p.waitForTimeout(800);
    // (the board's own first word on the state, idle, is in: come later, it took the place of a state told below)
    await till(() => p.evaluate(() => liveStatus)); { const st = await p.evaluate(() => liveStatus); check(st === 'idle', 'connected, idle', st); }
    await p.click('#foot textarea');
    await p.fill('#foot textarea', '');   // (the view before kept what it typed as this conversation's draft)
    await p.keyboard.insertText('我打字打到一半');
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.setSelectionRange(3, 5); window.__box = ta; });
    const hint0 = await p.evaluate(() => document.querySelector('#foot textarea').placeholder);
    // 1. Claude starts, asks, goes on, finishes - with the caret in the middle and two characters selected
    for (const st of ['busy', 'waiting', 'busy', 'idle']) {
      await p.evaluate((st) => onLive({ type: 'state', status: st }), st);
      await p.waitForTimeout(150);
      const s = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { same: ta === window.__box, focus: document.activeElement === ta, value: ta.value, a: ta.selectionStart, z: ta.selectionEnd, hint: ta.placeholder }; });
      check(s.same, st + ': the same box, not a new one', s.same);
      check(s.focus, st + ': the box keeps the focus', s.focus);
      check(s.value === '我打字打到一半', st + ': the words kept', s.value);
      check(s.a === 3 && s.z === 5, st + ': caret / selection where it was', [s.a, s.z]);
      if (st === 'busy') check(s.hint !== hint0 && /執行/.test(s.hint), 'busy: the hint says it is working', s.hint);
      if (st === 'idle') check(s.hint === hint0, 'idle: the hint back as it was', s.hint);
    }
    // 2. A word still being put together with the input method (注音) is not cut off by the state changing
    const cdp = await ctx.newCDPSession(p);
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); window.__comp = []; ta.addEventListener('compositionend', (e) => window.__comp.push(e.data)); });
    await cdp.send('Input.imeSetComposition', { text: 'ㄋㄧˇ', selectionStart: 3, selectionEnd: 3 });
    await p.evaluate(() => onLive({ type: 'state', status: 'busy' }));
    await p.waitForTimeout(150);
    const c = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { same: ta === window.__box, ended: window.__comp.slice(), focus: document.activeElement === ta }; });
    check(c.same && c.focus && !c.ended.length, 'composing: the word being put together is not cut off', c);
    await cdp.send('Input.insertText', { text: '你' });
    const v = await p.evaluate(() => document.querySelector('#foot textarea').value);
    check(v === '我打字打到一半你', 'composing: the word lands in the box', v);
    // 3. Typing somewhere else (the list's search box, or any other field): not pulled into the box
    // (a field of its own, put in the page's header: the list's search is not shown at every width)
    await p.evaluate(() => { const x = document.createElement('input'); x.type = 'text'; (document.getElementById('main') || document.body).prepend(x); x.focus(); window.__other = x; });
    for (const st of ['busy', 'idle']) { await p.evaluate((st) => onLive({ type: 'state', status: st }), st); await p.waitForTimeout(150); }
    const f1 = await p.evaluate(() => document.activeElement === window.__other);
    check(f1, 'typing in another field, the state changing: the focus is not pulled into the box', f1);
    await p.evaluate(() => drawFoot());   // drawn again for any other reason (a picture added, a quote opened)
    const f2 = await p.evaluate(() => document.activeElement === window.__other);
    check(f2, 'typing in another field, the box drawn again: the focus is not pulled into it', f2);
    // 4. The box drawn again while you type in it (a quote opened, a picture added): the caret stays where it was
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.focus(); ta.setSelectionRange(2, 4); drawFoot(); });
    const r = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { focus: document.activeElement === ta, a: ta.selectionStart, z: ta.selectionEnd }; });
    check(r.focus && r.a === 2 && r.z === 4, 'drawn again while typing: focus and caret kept', r);
    // 5. The stop button comes and goes with the state, and still stops
    await p.evaluate(() => onLive({ type: 'state', status: 'busy' })); await p.waitForTimeout(100);
    const sb = await p.evaluate(() => { const b = document.querySelectorAll('#foot .stopbtn'); return { n: b.length, beforeSend: !!b[0] && b[0].nextElementSibling === document.querySelector('#foot .sendbtn') }; });
    check(sb.n === 1 && sb.beforeSend, 'busy: one stop button, just before 送出', sb);
    await p.evaluate(() => onLive({ type: 'state', status: 'waiting' })); await p.waitForTimeout(100);
    const sw = await p.evaluate(() => document.querySelectorAll('#foot .stopbtn').length);
    check(sw === 1, 'waiting: still one stop button', sw);
    let stopped = null; await p.route('**/api/stop', (route) => { stopped = route.request().postDataJSON(); route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    await p.click('#foot .stopbtn'); await p.waitForTimeout(300);
    check(stopped && stopped.sessionId === SID, 'the stop button asks to stop this conversation', stopped);
    await p.evaluate(() => onLive({ type: 'state', status: 'idle' })); await p.waitForTimeout(100);
    const si = await p.evaluate(() => document.querySelectorAll('#foot .stopbtn').length);
    check(si === 0, 'idle: no stop button', si);
    // 6. 送出 pressed, the board slow to answer, Claude starting meanwhile (asked 2026-12-21, a picture of it: the waiting
    // picture beside the arrow; it used to take the arrow's place). A button showing no words: the picture in place of what is on it.
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value = '送出測試'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    let release; const held = new Promise((r) => { release = r; });
    const icon = () => p.evaluate(() => !!document.querySelector('#foot .sendbtn .ld'));
    // (the draft just typed is being saved as it is sent: the message goes only after that - the wait is shown at once all the same)
    let saved; const saving = new Promise((r) => { saved = r; }); let drafts = 0, sends = 0;
    await p.route('**/api/draft', async (route) => { drafts++; await saving; await route.continue().catch(() => {}); });
    await till(() => drafts);
    await p.route('**/api/send', async (route) => { sends++; await held; route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    await p.click('#foot .sendbtn');
    await p.waitForTimeout(150); await p.evaluate(() => onLive({ type: 'state', status: 'busy' })); await till(icon, 2000);
    check(drafts > 0 && await icon(), '送出 with the draft still being saved: the wait shown', { drafts, sends }); saved(); await till(() => sends);
    await p.waitForTimeout(150);   // (one wait handed on to the other: not gone in between)
    const w = await p.evaluate(() => { const b = document.querySelector('#foot .sendbtn'), ic = b.querySelector('.ld'), arrow = b.querySelector('svg.ico'); return { icon: !!ic, on: b.classList.contains('ld-on'), arrowShown: !!arrow && getComputedStyle(arrow).visibility !== 'hidden' && getComputedStyle(arrow).display !== 'none', iconW: ic ? Math.round(ic.getBoundingClientRect().width) : 0, inside: ic ? (() => { const r = ic.getBoundingClientRect(), o = b.getBoundingClientRect(); return r.left >= o.left - 1 && r.right <= o.right + 1; })() : null }; });
    check(w.icon, '送出 waiting: the waiting picture on it', w);
    check(w.on && !w.arrowShown && w.inside, '送出 waiting: the picture in place of the arrow, not beside it', w);
    // typing the next one while it is still being sent (review 2026-12-21: the answer drew the whole box again)
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); window.__box2 = ta; ta.focus(); });
    await p.keyboard.insertText('下一則');
    await cdp.send('Input.imeSetComposition', { text: 'ㄏㄠˇ', selectionStart: 3, selectionEnd: 3 });
    release(); await till(async () => !(await icon()));
    const after = await p.evaluate(() => { const b = document.querySelector('#foot .sendbtn'), arrow = b.querySelector('svg.ico'), ta = document.querySelector('#foot textarea'); return { icon: !!b.querySelector('.ld'), on: b.classList.contains('ld-on'), arrowShown: !!arrow && getComputedStyle(arrow).visibility !== 'hidden', enabled: !b.disabled, same: ta === window.__box2, focus: document.activeElement === ta, stop: document.querySelectorAll('#foot .stopbtn').length }; });
    check(!after.icon && !after.on && after.arrowShown, '送出 answered: the arrow back', after);
    check(after.enabled, '送出 answered: 送出 can be pressed again', after);
    check(after.same && after.focus && after.stop === 1, '送出 answered while typing the next one: the same box, focus kept, the stop button there', after);
    await cdp.send('Input.insertText', { text: '好' });
    const nx = await p.evaluate(() => document.querySelector('#foot textarea').value);
    check(nx === '下一則好', '送出 answered while putting a word together: the word lands', nx);
    // 7. The focus on something you do not type in (a checkbox, a button): the box drawn again still takes it
    await p.evaluate(() => { const x = document.createElement('input'); x.type = 'checkbox'; document.getElementById('main').prepend(x); x.focus(); drawFoot(); });
    const cb = await p.evaluate(() => document.activeElement === document.querySelector('#foot textarea'));
    check(cb, 'a checkbox had the focus: the box drawn again takes it', cb);
    // 8. A picture sent, then words alone in the same box (review 2026-12-21: the box not drawn again kept the picture
    // sent - the next message carried it again): the picture goes once; the box after has no picture waiting
    await p.evaluate(() => onLive({ type: 'state', status: 'idle' })); await p.waitForTimeout(100);
    const bodies = []; await p.route('**/api/send', (route) => { bodies.push(route.request().postDataJSON()); route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await p.fill('#foot textarea', '');
    await p.setInputFiles('#foot input[type=file][accept^="image"]', { name: 'a.png', mimeType: 'image/png', buffer: PNG });
    await till(() => p.evaluate(() => document.querySelector('#foot .imgstrip img')));
    const strip1 = await p.evaluate(() => document.querySelectorAll('#foot .imgstrip img').length);
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value += ' 看這張'; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.click('#foot .sendbtn'); await till(() => bodies.length === 1); await till(async () => !(await icon()));
    await p.evaluate(() => onLive({ type: 'state', status: 'idle' })); await p.waitForTimeout(100);
    await p.fill('#foot textarea', '只有字'); await p.click('#foot .sendbtn'); await till(() => bodies.length === 2); await till(async () => !(await icon()));
    const strip2 = await p.evaluate(() => document.querySelectorAll('#foot .imgstrip img').length);
    const pics = bodies.map((x) => (x.images || []).length);
    check(strip1 === 1 && JSON.stringify(pics) === '[1,0]', 'a picture sent once: the next message, words alone, carries none', { strip1, pics, texts: bodies.map((x) => x.text) });
    check(strip2 === 0, 'after it: no picture waiting in the box', strip2);
    await p.fill('#foot textarea', ''); await p.click('#foot .sendbtn'); await p.waitForTimeout(400);
    check(bodies.length === 2, 'an empty box sends nothing', bodies.length);
    // sent by Enter: the same wait on 送出
    let go; const slow = new Promise((r) => { go = r; });
    await p.route('**/api/send', async (route) => { await slow; await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    await p.fill('#foot textarea', '用 Enter 送'); await p.focus('#foot textarea'); await p.keyboard.press('Enter'); await till(icon, 2000);
    const btn = () => p.evaluate(() => document.querySelector('#foot .sendbtn').outerHTML.slice(0, 200));
    check(await icon(), 'sent by Enter: the wait shown', await btn()); go(); await till(async () => !(await icon())); check(!(await icon()), 'sent by Enter, answered: the wait gone', await btn());
    // words of the mic, changed, then sent by a press: that asks of them first (/api/vocab), answered while the message is still on its way
    let go2, learnt = false; const slow2 = new Promise((r) => { go2 = r; });
    await p.route('**/api/vocab', async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); learnt = true; });
    await p.route('**/api/send', async (route) => { await slow2; await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
    await p.fill('#foot textarea', '改過的字'); await p.evaluate((sid) => { voice.given = { sid, text: '聽到的字' }; }, SID);
    await p.click('#foot .sendbtn'); await till(() => learnt); await p.waitForTimeout(300);
    check(learnt && await icon(), 'its words asked about and answered, the message not yet: the wait still shown', { learnt, btn: await btn() });
    go2(); await till(async () => !(await icon())); check(!(await icon()), 'answered: the wait gone', await btn());
    // 9. The stop button coming or going changes the box's width (the box is kept now, not drawn again): a draft that
    // just fits one line wraps when it narrows - fitted to its words again, not left to scroll inside a one-line box
    await p.evaluate(() => onLive({ type: 'state', status: 'idle' })); await p.waitForTimeout(100);
    const one = await p.evaluate(() => {
      const ta = document.querySelector('#foot textarea'); ta.focus(); ta.value = 'x'; ta.dispatchEvent(new Event('input', { bubbles: true }));
      const h1 = ta.clientHeight; let t = 'x';
      for (let i = 0; i < 400; i++) { ta.value = t + 'x'; ta.dispatchEvent(new Event('input', { bubbles: true })); if (ta.clientHeight > h1) break; t += 'x'; }
      ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true }));
      return { h1, h: ta.clientHeight, n: t.length };
    });
    check(one.h === one.h1, 'a draft that just fits one line', one);
    await p.evaluate(() => onLive({ type: 'state', status: 'busy' })); await p.waitForTimeout(150);
    const narrow = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { stop: document.querySelectorAll('#foot .stopbtn').length, sh: ta.scrollHeight, ch: ta.clientHeight }; });
    check(narrow.stop === 1 && narrow.sh <= narrow.ch + 1, 'the stop button narrows the box: fitted again, the words not hidden behind a scroll', narrow);
    await p.evaluate(() => onLive({ type: 'state', status: 'idle' })); await p.waitForTimeout(150);
    const wide = await p.evaluate(() => document.querySelector('#foot textarea').clientHeight);
    check(wide === one.h1, 'the stop button gone: back to one line, no empty line left', { wide, one: one.h1 });
    // the window narrowed (a phone turned, a window resized): the kept box fitted again too
    await p.setViewportSize({ width: Math.round(view.w * 0.6), height: 900 }); await p.waitForTimeout(200);
    const turned = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { sh: ta.scrollHeight, ch: ta.clientHeight }; });
    check(turned.sh <= turned.ch + 1, 'the window narrowed: fitted again, the words not hidden behind a scroll', turned);
    await p.setViewportSize({ width: view.w, height: 900 }); await p.waitForTimeout(200);
    const back = await p.evaluate(() => document.querySelector('#foot textarea').clientHeight);
    check(back === one.h1, 'the window back: one line again', { back, one: one.h1 });
    // drawn again with a draft of several lines in it (a picture added, a quote opened; coming back to the conversation): fitted to it
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value = '一\n二\n三\n四'; ta.dispatchEvent(new Event('input', { bubbles: true })); drawFoot(); });
    await p.waitForTimeout(200);
    const redrawn = await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); return { sh: ta.scrollHeight, ch: ta.clientHeight, v: ta.value }; });
    check(redrawn.v === '一\n二\n三\n四' && redrawn.sh <= redrawn.ch + 1, 'drawn again with a draft of several lines: fitted to it', redrawn);
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
