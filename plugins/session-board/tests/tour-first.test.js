'use strict';
require('./_nocli');
// The first five steps, done by hand on a board with nothing on it (startFirst), and the line said beside a thing the
// first time it comes up (tipTick): run in a real browser on the real board (2027-01-01). No real Claude is started: a
// stand-in takes its place.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { tmpDir, inTmpDir } = require('./_tmp');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-first-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const { execSync } = require('child_process');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { fakeCli } = require('./_fake');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: fakeCli(() => {}).spawn, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => WORK, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
async function board(t, view, run, seed) {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of view.engine ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[view.engine || 'chromium'].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip(view.engine ? 'no ' + view.engine + ' here' : 'no Chromium / Chrome / Edge here');
  try {
    const file = path.join(CLAUDE, 'session-board', 'channels.json');
    for (const f of fs.readdirSync(path.join(CLAUDE, 'projects', 'work'))) fs.unlinkSync(path.join(CLAUDE, 'projects', 'work', f));
    fs.writeFileSync(file, JSON.stringify(seed ? seed() : []));
    const channels = new Channels(file, { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: view.h }, hasTouch: !!view.touch, isMobile: !!view.touch && !view.engine, serviceWorkers: 'block' });
    const p = await ctx.newPage(), errs = [], sends = []; p.on('pageerror', (e) => { if (!(view.engine && /due to access control checks/.test(String(e)))) errs.push(String(e)); });   // (WebKit says that of a request still going when the page is left)
    p.on('request', (r) => { if (r.url().endsWith('/api/send')) sends.push(r.postData()); });
    const url = 'http://127.0.0.1:' + port + '/?t=' + TOKEN;
    await run({ p, url, sends, shot: (n) => process.env.SB_SHOTS && p.screenshot({ path: path.join(process.env.SB_SHOTS, n + '-' + view.w + (view.engine || '') + '.png') }) });
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { if (b) await b.close().catch(() => {}); if (server) await new Promise((r) => server.close(r)); }
}
// the card: its words and buttons, on the screen whole, not over what it is about
const look = (p, about) => p.evaluate((about) => {
  const c = document.querySelector('.tour.first .tour-tip'); if (!c) return null;
  const r = c.getBoundingClientRect(), e = about && document.querySelector(about), b = e && e.getBoundingClientRect();
  const cover = b ? Math.max(0, Math.min(r.right, b.right) - Math.max(r.left, b.left)) * Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)) / (b.width * b.height) : 0;
  const ring = document.querySelector('.tour.first .tour-hole'), q = ring.hidden ? null : ring.getBoundingClientRect();
  return { shown: !document.querySelector('.tour.first').hidden, n: c.querySelector('.tour-n').textContent, t: c.querySelector('.tour-t').textContent, btns: [...c.querySelectorAll('button')].filter((x) => x.getClientRects().length).map((x) => x.textContent), ex: (document.querySelector('.tour.first .tour-ghost:not([hidden]) .tour-ex') || c.querySelector('.tour-ex') || {}).textContent || '',
    on: r.top >= -1 && r.left >= -1 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1, cover, ring: q && b ? q.top <= b.top + 2 && q.left <= b.left + 2 : !!q };
}, about);
const press = (p, words) => p.evaluate((w) => { [...document.querySelectorAll('.tour-tip button')].find((x) => x.textContent === w && x.getClientRects().length).click(); }, words);
const title = (p, t) => p.waitForFunction((t) => { const x = document.querySelector('.tour.first:not([hidden]) .tour-t'); return !!x && x.textContent === t; }, t, { timeout: 15000 });

for (const view of [{ w: 1300, h: 900 }, { w: 800, h: 600 }, { w: 390, h: 844, touch: true }, { w: 390, h: 844, touch: true, engine: 'webkit' }]) test('a new board: the first five steps are really done (' + view.w + (view.engine ? ' ' + view.engine : '') + ')', (t) => board(t, view, async ({ p, url, sends, shot }) => {
  const phone = view.w < 720;
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  // by itself: what is missing first, and its own button there to be pressed
  await title(p, '先把缺的補上'); let c = await look(p, '.hm-fix');
  assert.strictEqual(c.n, '新手導覽　1 / 5'); assert.ok(c.on && c.ring, JSON.stringify(c)); assert.ok(c.btns.includes('先跳過') && c.btns.includes('略過導覽'), c.btns.join()); await shot('first1');
  assert.strictEqual(await p.evaluate(() => $('app').inert || document.querySelector('.tour.first').hasAttribute('aria-modal')), false, 'the board is not held');
  await press(p, '先跳過');
  // the first conversation: the box lit, a sentence offered - put in, never sent
  await title(p, '開你的第一個對話'); await p.waitForTimeout(400); c = await look(p, '.home-ask'); assert.ok(c.on && c.cover < 0.05 && c.ring, JSON.stringify(c)); assert.ok(c.btns.includes('先跳過') && c.btns.includes('幫我填一句'), c.btns.join()); await shot('first2');
  await press(p, '幫我填一句'); assert.match(await p.inputValue('#homeAsk'), /先不要改任何東西/); assert.strictEqual(sends.length, 0);
  // a phone's keyboard up (the box has the cursor, half the height left): the card steps aside, and is back after
  assert.ok((await look(p)).shown);
  if (view.touch) { await p.waitForTimeout(400); await p.setViewportSize({ width: view.w, height: 450 }); await p.waitForFunction(() => document.querySelector('.tour.first').hidden); await p.setViewportSize({ width: view.w, height: view.h }); await p.waitForFunction(() => !document.querySelector('.tour.first').hidden); }
  // another conversation opened is not the first one started: it stays, and says the way back
  await p.evaluate(() => openChat('00000000-0000-4000-8000-000000000000')); await p.waitForFunction(() => [...document.querySelectorAll('.tour.first button')].some((x) => x.textContent === '回首頁' && x.getClientRects().length)); await p.waitForTimeout(700);
  assert.strictEqual((await look(p)).t, '開你的第一個對話'); await press(p, '回首頁'); await p.waitForSelector('#homeAsk'); assert.match(await p.inputValue('#homeAsk'), /先不要改/);
  await p.evaluate((d) => { homeCwd = d; drawHome(); }, WORK);
  await p.evaluate(() => document.querySelector('.home-start').click());
  // sent: it goes on by itself, in the conversation it started
  await title(p, '看圓點，就知道誰在等你'); assert.strictEqual(sends.length, 1); assert.strictEqual(JSON.parse(sends[0]).typed, true, 'said to be typed: the secretary looks through it (lib/secmem.js hear)'); await p.waitForFunction(() => sessions.length === 1, null, { timeout: 20000 }); await p.waitForTimeout(700);
  c = await look(p, phone ? '#main .head .back' : '#list'); assert.match(c.ex, /等你回應執行中做完了閒置/); assert.ok(!phone || /左上角/.test(await p.textContent('.tour-tip')), 'on a phone the list is one press back: said'); assert.ok(c.shown && c.on && c.ring, JSON.stringify(c)); await shot('first3');
  if (phone) {   // the list itself, full of conversations: what the dots mean is still said, one row lit
    await p.evaluate(() => { const one = sessions[0]; for (let i = 0; i < 14; i++) sessions.push(Object.assign({}, one, { sessionId: '99999999-0000-4000-8000-0000000000' + (10 + i), title: '第 ' + i })); window.zzPoll = poll; poll = async () => {}; document.querySelector('#main .head .back').click(); });
    await p.waitForTimeout(300); await p.evaluate(() => { const b = document.querySelector('#tabbar [data-tab="list"]'); if (!$('list').getClientRects().length) b.click(); drawList(); });
    await p.waitForFunction(() => document.querySelectorAll('#list .item').length > 10 && $('list').getClientRects().length); await p.waitForTimeout(700); c = await look(p, '#list .item');
    assert.ok(c.on && c.ring && c.cover < 0.05, JSON.stringify(c)); assert.ok(await p.evaluate(() => !!document.querySelector('.tour.first .first-dots').getClientRects().length && !document.querySelector('.tour.first .tour-tip').classList.contains('small')), 'the dots are told'); await shot('first3list');
    for (const to of [300, 99999]) { await p.evaluate((to) => { $('list').scrollTop = to; }, to); for (const ms of [0, 700]) { await p.waitForTimeout(ms); c = await look(p); assert.ok(c.on && c.shown && c.btns.includes('下一步'), 'scrolled: the card stays on the screen ' + JSON.stringify(c)); } }
    // only a heading and the top of a row in the list's box: the row cut off at its foot is not lit over the tab bar
    await p.evaluate(() => { $('list').scrollTop = 0; const h = el('div', 'zzh'); h.style.height = ($('list').clientHeight - 20) + 'px'; $('list').prepend(h); }); await p.waitForTimeout(700);
    assert.ok(await p.evaluate(() => document.querySelector('.tour.first .tour-hole').hidden), 'nothing lit'); c = await look(p); assert.ok(c.on && c.shown, JSON.stringify(c)); await p.evaluate(() => document.querySelector('.zzh').remove());
    await p.evaluate(() => { poll = window.zzPoll; openChat(homeStarted); return poll(); }); await p.waitForFunction(() => view === 'chat'); await p.waitForTimeout(500);
  }
  // back to a step already done: it stays there
  await press(p, '上一步'); await title(p, '開你的第一個對話'); await p.waitForTimeout(900); assert.strictEqual((await look(p)).t, '開你的第一個對話');
  // nor does it move on for that same conversation left and opened again - from here, or from the step before
  const again = async (t) => { await p.evaluate(() => drawHome()); await p.waitForTimeout(700); await p.evaluate(() => openChat(homeStarted)); await p.waitForTimeout(1300); assert.strictEqual((await look(p)).t, t); };
  await again('開你的第一個對話'); await press(p, '上一步'); await title(p, '先把缺的補上'); await again('先把缺的補上'); await press(p, '先跳過'); await title(p, '開你的第一個對話');
  await press(p, '下一步'); await title(p, '看圓點，就知道誰在等你');
  await press(p, '下一步'); await title(p, '它停下來，就是在等你'); await p.waitForTimeout(400); c = await look(p, '.tour.first .tour-ghost'); assert.ok(c.on && c.cover < 0.05 && c.ring && /^範例/.test(c.ex), JSON.stringify(c)); assert.ok((await look(p, '#foot .composer')).cover < 0.05); await shot('first4');
  // a long conversation on a phone: 「↑ 我上一則」 over the box is not under the card
  if (phone) {
    await p.waitForTimeout(1200); await p.evaluate(() => { const m = el('div', 'msg user zzm', '我說過的'), x = el('div', 'zzm', '長'); x.style.height = '2000px'; $('col').append(m, x); x.scrollIntoView({ block: 'end' }); });
    await p.waitForFunction(() => { const b = document.querySelector('#main .jump .to-mine'); return !!b && b.getClientRects().length > 0; }); await p.waitForTimeout(700); c = await look(p, '#main .jump .to-mine'); assert.ok(c.on && c.shown && c.cover === 0, JSON.stringify(c));
    // on its side with a long draft: no room above them too - the card is where it would be without them, its example kept as far as there is room
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value = '字\n'.repeat(12); ta.dispatchEvent(new Event('input')); }); await p.setViewportSize({ width: 680, height: 390 }); await p.waitForTimeout(900);
    const side = await p.evaluate(() => { const c = document.querySelector('.tour.first .tour-tip'), f = document.querySelector('#foot .composer'), j = document.querySelector('#main .jump'), put = () => { coachPut(c, f); return c.style.cssText; }; c.classList.remove('small'); const a = put(); j.style.display = 'none'; const b = put(); j.style.display = ''; return [a, b]; }); assert.strictEqual(side[0], side[1]); c = await look(p); assert.ok(c.on && c.shown, JSON.stringify(c)); await shot('side');
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.value = ''; ta.dispatchEvent(new Event('input')); }); await p.setViewportSize({ width: view.w, height: view.h });
    await p.evaluate(() => document.querySelectorAll('.zzm').forEach((x) => x.remove())); await p.waitForTimeout(400);
  }
  // gone elsewhere on the board: it stays, and says the way back
  await p.evaluate(() => drawOffice()); await p.waitForFunction(() => [...document.querySelectorAll('.tour.first button')].some((x) => x.textContent === '打開對話' && x.getClientRects().length)); c = await look(p); assert.ok(c.on, JSON.stringify(c));
  await press(p, '打開對話'); await p.waitForFunction(() => view === 'chat' && !!document.querySelector('#foot .composer'));
  // something really asked: lit, no example; taller than there is room beside: the card keeps to its title and buttons only
  await p.waitForTimeout(1500);   // (the conversation just opened draws itself over what is put in it)
  await p.evaluate(() => { const c = el('div', 'card perm', '要執行：npm test'); c.id = 'zzPerm'; c.style.height = (innerHeight - 190) + 'px'; $('col').append(c); c.scrollIntoView({ block: 'end' }); });
  await p.waitForFunction(() => !document.querySelector('.tour.first .tour-ghost:not([hidden])') && !document.querySelector('.tour.first .tour-tip .tour-ex')); await p.waitForTimeout(400); c = await look(p); assert.ok(c.on && c.shown, JSON.stringify(c));
  if (phone) assert.ok(await p.evaluate(() => { const c = document.querySelector('.tour.first .tour-tip'); return c.classList.contains('small') && c.offsetHeight < 190 && !c.querySelector('.tour-s').getClientRects().length; }), 'small');
  await shot('first4ask');
  // left without an answer and opened again: not taken for answered
  await p.evaluate(() => drawOffice()); await p.waitForTimeout(700); await press(p, '打開對話'); await p.waitForTimeout(2500); assert.strictEqual((await look(p)).t, '它停下來，就是在等你', 'not answered: it stays');
  await p.evaluate(() => { const c = el('div', 'card perm', '要執行：npm test'); c.id = 'zzPerm'; c.style.height = '60px'; $('col').append(c); }); await p.waitForTimeout(900);
  // its card gone (answered, or stopped): which of the two is not known, so it waits for the press
  await p.evaluate(() => document.querySelector('#zzPerm').remove()); await p.waitForTimeout(2000); assert.strictEqual((await look(p)).t, '它停下來，就是在等你'); await press(p, '下一步'); await title(p, '看它做了什麼'); await p.waitForTimeout(400); c = await look(p); assert.ok(c.on && c.ring, JSON.stringify(c)); assert.ok(c.btns.includes('完成')); assert.strictEqual(/右上角的「⋯」/.test(await p.textContent('.tour-tip')), phone); await shot('first5');
  await press(p, '完成'); c = await look(p, '#foot .composer'); assert.ok(c.on && c.cover < 0.05, JSON.stringify(c)); assert.ok((await p.textContent('.tour-tip')).includes(phone ? '「更多」裡的「新手導覽」' : '左欄的「新手導覽」')); assert.strictEqual(c.t, '你會用了'); assert.deepStrictEqual(c.btns, ['看目錄', '開始用']); await shot('first6');
  await press(p, '開始用'); assert.strictEqual(await look(p), null);
  // once: not again by itself
  await p.goto(url, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#homeAsk, #foot'); await p.waitForTimeout(1500); assert.strictEqual(await look(p), null, 'not by itself a second time');
  assert.ok(phone || await p.evaluate(() => tipsOn()), 'and tips are on for a newcomer');
}));

test('the first words did not go: it stays and says so, and goes on once they are sent from the box', (t) => board(t, { w: 1300, h: 900 }, async ({ p, url, sends }) => {
  let bad = true; await p.route('**/api/send', (r) => (bad ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"忙"}' }) : r.continue()));
  await p.goto(url, { waitUntil: 'domcontentloaded' }); await title(p, '先把缺的補上');   // (begun without waiting for what was missing)
  await p.evaluate((d) => { homeCwd = d; drawHome(); }, WORK); await p.fill('#homeAsk', '用三句話說這裡在做什麼'); await p.evaluate(() => document.querySelector('.home-start').click());
  await p.waitForFunction(() => view === 'chat' && /還沒送出/.test(document.querySelector('.tour.first .tour-s').textContent)); await p.waitForTimeout(900);
  const c = await look(p, '#foot .composer'); assert.strictEqual(c.t, '開你的第一個對話'); assert.ok(c.on && c.ring && c.cover < 0.05 && !c.btns.includes('回首頁'), JSON.stringify(c)); assert.match(await p.inputValue('#foot textarea'), /三句話/);
  // back from it, and past it and back: each stays where it was put, and it still says the words did not go
  await press(p, '上一步'); await p.waitForTimeout(900); assert.strictEqual((await look(p)).t, '先把缺的補上'); await press(p, '先跳過'); await press(p, await p.evaluate(() => document.querySelector('.tour.first .btn.primary').textContent)); await title(p, '看圓點，就知道誰在等你');
  await press(p, '上一步'); await p.waitForTimeout(900); assert.strictEqual((await look(p)).t, '開你的第一個對話'); assert.match(await p.textContent('.tour.first .tour-s'), /還沒送出/);
  bad = false; await p.focus('#foot textarea'); await p.keyboard.press('Enter'); await title(p, '看圓點，就知道誰在等你');
  assert.ok(sends.length >= 2 && sends.every((x) => JSON.parse(x).typed === true), 'from either box: typed');
}));

test('left at once: the hint says where it is, and it can be done again from the catalog', (t) => board(t, { w: 1300, h: 900 }, async ({ p, url }) => {
  await p.goto(url, { waitUntil: 'domcontentloaded' }); await title(p, '先把缺的補上');
  await press(p, '略過導覽'); assert.strictEqual(await p.evaluate(() => tipsOn()), true, 'left: the tips are on all the same'); await p.waitForSelector('.tour-hint'); assert.strictEqual(await look(p), null);
  await p.click('.tour-hint .btn.primary'); await p.waitForSelector('.tour-cat-row');
  await p.click('.tour-cat-l1 .btn.primary'); await title(p, '先把缺的補上');
  // another page asked for from there: the chapters' tour takes its place
  await p.evaluate(() => startTour(0)); assert.strictEqual(await look(p), null); assert.ok(await p.$('.tour[aria-modal]')); await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
  assert.strictEqual(await p.evaluate(() => document.querySelectorAll('.tour').length), 0);
  // 去設定 goes to that part of the settings
  await p.evaluate(() => document.querySelector('.tour-cat-row[data-ch="sec"] .btn:last-child').click()); await p.waitForFunction(() => view === 'settings' && !!$('setSec'));
}));

const SID = '22222222-3333-4444-5555-666666666666', SID2 = '77777777-3333-4444-5555-777777777777';
const talk = () => {
  const ts = new Date(Date.now() - 50000).toISOString();
  fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
    { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts, message: { role: 'user', content: '看一下' } },
    { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好了。\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n' }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  return [{ sessionId: SID, cwd: WORK, title: '一', createdAt: Date.now() - 60000 }, { sessionId: SID2, cwd: WORK, title: '二', createdAt: Date.now() - 60000 }];
};
const tipNow = (p) => p.evaluate(() => { const c = document.querySelector('.coach'); if (!c) return null; const r = c.getBoundingClientRect(); return { t: c.querySelector('.tour-t').textContent, all: c.textContent, on: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, shown: !c.hidden, focus: c.contains(document.activeElement) }; });
// on a phone it is a strip in the page: nothing that is being read, and no button, is under it (it floated over the middle of the conversation: 2027-01-02, his own phone)
const strip = (p) => p.evaluate(() => {
  const c = document.querySelector('.coach'), r = c.getBoundingClientRect(), f = $('foot'), s = f && $('scroll').getBoundingClientRect(), fr = f && f.getBoundingClientRect(), on = document.querySelectorAll('.tip-on'), b = on[0] && on[0].getBoundingClientRect(), more = [...c.querySelectorAll('button')].find((x) => x.textContent === '看更多').getBoundingClientRect(), ok = c.querySelector('.primary').getBoundingClientRect();
  const at = document.elementFromPoint(more.left + more.width / 2, more.top + more.height / 2);
  return { dock: c.classList.contains('dock') && getComputedStyle(c).position === 'static', clear: !f || (r.top >= s.bottom - 1 && r.bottom <= fr.top + 1), low: r.height <= 130, marked: on.length === 1 && on[0] === tip.e && b.top >= 0 && b.bottom <= innerHeight + 1 && (b.bottom <= r.top + 1 || b.top >= r.bottom - 1), press: ok.height >= 43 && more.height >= 30 && !!at && at.textContent === '看更多', wide: document.documentElement.scrollWidth <= innerWidth };
});
const STRIP = { dock: true, clear: true, low: true, marked: true, press: true, wide: true };
for (const view of [{ w: 390, h: 844, touch: true }, { w: 360, h: 640, touch: true }, { w: 390, h: 844, touch: true, engine: 'webkit' }]) test('a phone: every first-time line is a strip over the ask box, over nothing (' + view.w + (view.engine ? ' ' + view.engine : '') + ')', (t) => board(t, view, async ({ p, url, shot }) => {
  await p.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); localStorage.setItem('sb.tips', 'off'); } catch (e) {} });
  await p.goto(url + '#' + SID, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#col .tw', { timeout: 20000 }); await p.waitForTimeout(1500);
  await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); const x = el('div', 'zzlong'); x.style.height = '1600px'; $('col').append(x); });
  const only = (id) => p.evaluate((id) => { document.querySelectorAll('.zz').forEach((x) => x.remove()); tipEnd(); tipAt = 0; const put = (c) => { c.classList.add('zz'); $('col').append(c); };
    if (id === 'ask' || id === 'perm' || id === 'auth') put(el('div', id === 'auth' ? 'card denied' : 'card perm' + (id === 'ask' ? ' ask' : ''), '等你'));
    if (id === 'next') put(el('div', 'nextbar', '跑測試'));
    if (id === 'peer') { const c = el('div', 'peer-msg in', '資料好了'); c.append(el('button', 'btn pm-all', '完整往來')); put(c); }
    if (id === 'file') { const c = el('p', '', '在 '), f = el('span', 'fp', '報告.md'); f.title = '報告.md'; c.append(f); put(c); }
    localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== id))); localStorage.setItem('sb.tips', 'on'); $('scroll').scrollTop = $('scroll').scrollHeight; }, id);
  for (const id of ['ask', 'auth', 'perm', 'peer', 'next', 'file', 'at']) {
    await only(id); await p.waitForTimeout(100); await p.evaluate(() => { $('scroll').scrollTop = $('scroll').scrollHeight; }); await p.waitForSelector('.coach', { timeout: 6000 }); await p.waitForTimeout(200);
    assert.strictEqual(await p.evaluate(() => tip.id), id); assert.deepStrictEqual(await strip(p), STRIP, id); await shot('strip-' + id);
    assert.ok(await p.evaluate(() => $('scroll').scrollHeight - $('scroll').scrollTop - $('scroll').clientHeight < 4), id + ': at the newest still');
  }
  // gone: nothing is left of it, and the frame round what it was about is gone too
  await p.evaluate(() => document.querySelector('.coach .primary').click()); assert.deepStrictEqual(await p.evaluate(() => [document.querySelectorAll('.coach, .tip-on').length, tipsSeen().has('at')]), [0, true]);
  // a question taller than the screen: what is being read is not taken away, at the newest or scrolled up to its top, and the line does not come and go
  for (const [tall, up] of [[0.66, false], [0.95, false], [1.3, true], [2, true]]) {
    await only('zz'); await p.evaluate((h) => { const c = el('div', 'card perm ask zz', '第一題'); c.style.height = $('scroll').clientHeight * h + 'px'; $('col').append(c); }, tall);
    const top = await p.evaluate((up) => { const c = document.querySelector('.card.zz'), s = $('scroll'); s.scrollTop = s.scrollHeight; if (up) s.scrollTop += c.getBoundingClientRect().top - s.getBoundingClientRect().top - 30; localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'ask'))); window.zzN = 0; if (window.zzO) window.zzO.disconnect(); window.zzO = new MutationObserver((r) => { for (const x of r) for (const n of x.addedNodes) if (n.classList && n.classList.contains('coach')) window.zzN++; }); window.zzO.observe($('main'), { childList: true }); return c.getBoundingClientRect().top; }, up);
    await p.waitForSelector('.coach', { timeout: 6000 }); await p.waitForTimeout(3000);
    const now = await p.evaluate(() => ({ top: document.querySelector('.card.zz').getBoundingClientRect().top, s: $('scroll').getBoundingClientRect().top, n: window.zzN, there: !!document.querySelector('.coach') }));
    assert.ok(now.top >= Math.min(now.s, top) - 1 && (tall < 0.9 || Math.abs(now.top - top) <= 1), tall + ' ' + up + ' ' + top + ' ' + JSON.stringify(now)); assert.deepStrictEqual([now.n, now.there], [1, true], 'once, and it stays');
    // read on down: it stays while any of it is in sight
    if (tall > 1) { await p.evaluate(() => { $('scroll').scrollTop += 200; }); await p.waitForTimeout(1500); assert.ok(await p.$('.coach'), 'read on down'); }
  }
  // only an edge of a tall one in sight: the strip does not come and go
  for (const edge of [90, 110, 140]) {
    await only('zz'); await p.evaluate((edge) => { const s = $('scroll'), c = el('div', 'card perm ask zz', '題'); c.style.height = '900px'; $('col').append(c); s.scrollTop += c.getBoundingClientRect().top - s.getBoundingClientRect().bottom + edge; localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'ask'))); window.zzN = 0; window.zzT = s.scrollTop; cancelAnimationFrame(window.zzF); let up = false; const see = () => { const now = !!document.querySelector('.coach'); if (now && !up) window.zzN++; up = now; window.zzF = requestAnimationFrame(see); }; see(); if (window.zzO) window.zzO.disconnect(); }, edge);
    await p.waitForTimeout(4000); const g = await p.evaluate(() => [window.zzN, Math.abs($('scroll').scrollTop - window.zzT), document.querySelectorAll('.coach').length]); assert.ok(g[1] <= 1, edge + ' moved ' + g); assert.strictEqual(g[0], g[2], edge + ' comes and goes ' + g); assert.ok(g[2] || !(await p.$('.tip-on')));
  }
  // the keyboard came and went: at the newest still, and it is back
  await only('at'); await p.waitForSelector('.coach', { timeout: 6000 }); await p.evaluate(() => { window.zzK = coachKeys; coachKeys = () => true; }); await p.waitForFunction(() => document.querySelector('.coach').hidden); await p.evaluate(() => { $('scroll').scrollTop = $('scroll').scrollHeight; coachKeys = window.zzK; });
  await p.waitForFunction(() => !document.querySelector('.coach').hidden); assert.deepStrictEqual(await strip(p), STRIP, 'back'); assert.ok(await p.evaluate(() => $('scroll').scrollHeight - $('scroll').scrollTop - $('scroll').clientHeight < 4));
  // a menu (or the keyboard) up, scrolled away meanwhile, and closed: what is read then is left alone, in a conversation and on another page
  const menu = (on) => p.evaluate((on) => { if (!on) return document.querySelector('.zzd').remove(); const d = document.createElement('dialog'); d.className = 'zzd'; d.setAttribute('open', ''); d.style.cssText = 'position:fixed;width:1px;height:1px'; document.body.append(d); }, on);
  await only('ask'); await p.waitForSelector('.coach', { timeout: 6000 }); await menu(true); await p.waitForTimeout(1400); assert.ok(await p.evaluate(() => !document.querySelector('.coach').hidden), 'under a menu it stays'); const far = await p.evaluate(() => ($('scroll').scrollTop -= 900)); await menu(false); await p.waitForTimeout(1600); assert.deepStrictEqual(await p.evaluate((far) => [Math.abs($('scroll').scrollTop - far) < 1, !!document.querySelector('.coach')], far), [true, false]);
  await only('at'); await p.waitForSelector('.coach', { timeout: 6000 });
  // 永久授權 and its menu, pressed while the strip comes, stays and goes: not moved from under the finger
  await only('zz'); await p.evaluate(() => { const b = $('deniedBar'), m = el('button', 'btn zzb', '永久授權'); window.zzD = drawDeniedBar; drawDeniedBar = () => {}; b.replaceChildren(m); b.hidden = false; }); await p.waitForTimeout(300);
  const barAt = () => p.evaluate(() => Math.round(document.querySelector('.zzb').getBoundingClientRect().top)); const b0 = await barAt();
  await p.evaluate(() => { localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'at'))); tipAt = 0; }); await p.waitForSelector('.coach.dock', { timeout: 6000 }); assert.strictEqual(await barAt(), b0, 'the strip came'); assert.deepStrictEqual(await strip(p), STRIP, 'with the bar'); await shot('strip-bar');
  await menu(true); await p.waitForTimeout(1500); assert.strictEqual(await barAt(), b0, 'a menu open'); assert.ok(await p.evaluate(() => !document.querySelector('.coach').hidden)); await menu(false); await p.waitForTimeout(1400); assert.strictEqual(await barAt(), b0, 'and closed'); await p.evaluate(() => tipEnd()); assert.strictEqual(await barAt(), b0, 'the strip went');
  await p.evaluate(() => { drawDeniedBar = window.zzD; $('deniedBar').hidden = true; $('deniedBar').replaceChildren(); }); await only('at'); await p.waitForSelector('.coach', { timeout: 6000 });
  // too little left while it is up: it goes; the window made wide and narrow again: told again in the other shape at once
  await p.evaluate(() => { $('foot').style.minHeight = (innerHeight - 220) + 'px'; }); await p.waitForFunction(() => !document.querySelector('.coach')); await p.evaluate(() => { $('foot').style.minHeight = ''; }); await only('at'); await p.waitForSelector('.coach.dock', { timeout: 6000 });
  await p.evaluate(() => tipSaw('at'));   // (there long enough to read)
  await p.setViewportSize({ width: 1100, height: 800 }); await p.waitForSelector('.coach:not(.dock)', { timeout: 6000 }); assert.strictEqual(await p.evaluate(() => document.querySelectorAll('.coach').length), 1); await p.setViewportSize({ width: view.w, height: view.h }); await p.waitForSelector('.coach.dock', { timeout: 6000 }); await p.evaluate(() => tipEnd());
  // the screen turned on its side with little left to read: not said then
  await p.evaluate(() => { document.querySelectorAll('.zz').forEach((x) => x.remove()); localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'at'))); tipAt = 0; const f = $('foot'); f.style.minHeight = (innerHeight - 260) + 'px'; }); await p.waitForTimeout(2600);
  assert.strictEqual(await p.evaluate(() => !!document.querySelector('.coach')), false); await p.evaluate(() => { $('foot').style.minHeight = ''; }); await p.waitForSelector('.coach', { timeout: 6000 });
  // another page: over what it is about, in the page; the page drawn again, it is there still
  await p.evaluate(() => { tipEnd(); drawOffice(); }); await p.waitForTimeout(900);
  const put = () => p.evaluate(() => { const c = el('div', 'of-restore zz'); c.append(el('h3', '', '關機前'), el('p', '', '三個')); document.querySelectorAll('.of-restore').forEach((x) => x.remove()); document.querySelector('#main .of-sticky').before(c); });
  await p.evaluate(() => { localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'restore'))); tipAt = 0; }); await put(); await p.waitForSelector('.coach', { timeout: 6000 }); await p.waitForTimeout(200);
  assert.deepStrictEqual(await strip(p), STRIP, 'restore'); assert.ok(await p.evaluate(() => document.querySelector('.coach').nextElementSibling === tip.e)); await shot('strip-restore');
  // the search under it is free, and below it what is there
  const under = () => p.evaluate(() => { const c = document.querySelector('.coach').getBoundingClientRect(); return [...document.querySelectorAll('#main .scroll .of-restore, #main .scroll .of-sticky input, #main .scroll .of-sticky')].filter((x) => { const b = x.getBoundingClientRect(); return b.top < c.bottom - 1 && b.bottom > c.top + 1; }).length; }); assert.strictEqual(await under(), 0);
  await p.evaluate(() => drawOffice()); await put(); await p.waitForTimeout(1500); assert.ok(await p.$('.coach'), 'drawn again'); assert.ok(await p.evaluate(() => document.querySelector('.coach').nextElementSibling === document.querySelector('.of-restore') && document.querySelectorAll('.coach').length === 1)); assert.strictEqual(await under(), 0);
  // told while the page is scrolled down a little: the strip itself is in sight, whole
  for (const y of [40, 80, 120]) {
    await p.evaluate((y) => { tipEnd(); document.querySelectorAll('.zzp').forEach((x) => x.remove()); const s = document.querySelector('#main .scroll'), x = el('div', 'zzp'); x.style.height = '2000px'; s.firstElementChild.append(x); s.scrollTop = y; tipAt = 0; window.zzAt = document.querySelector('.of-restore').getBoundingClientRect().top; }, y); await p.waitForTimeout(1700);
    const g = await p.evaluate(() => { const c = document.querySelector('.coach'); if (!c) return null; const r = c.getBoundingClientRect(), x = document.elementFromPoint(r.left + 20, r.top + 6); return [r.top >= $('main').getBoundingClientRect().top && r.bottom <= innerHeight, c.contains(x)]; }); assert.ok(!g || (g[0] && g[1]), y + ' ' + g); assert.strictEqual(await p.evaluate(() => document.querySelector('#main .scroll').scrollTop) - (g ? await p.evaluate(() => document.querySelector('.coach').offsetHeight + 12) : 0) <= y + 1, true); assert.ok(await p.evaluate(() => window.zzAt === undefined || Math.abs(document.querySelector('.of-restore').getBoundingClientRect().top - window.zzAt) <= 2), y + ' moved');
  }
  await p.evaluate(() => { document.querySelectorAll('.zzp').forEach((x) => x.remove()); document.querySelector('#main .scroll').scrollTop = 0; tipAt = 0; }); await p.waitForSelector('.coach', { timeout: 6000 });
  await menu(true); await p.waitForTimeout(1400); const low = await p.evaluate(() => { const s = document.querySelector('#main .scroll'), x = el('div', 'zzp'); x.style.height = '2000px'; s.firstElementChild.append(x); s.scrollTop = 900; return x.getBoundingClientRect().top; }); await menu(false); await p.waitForTimeout(1600); assert.ok(Math.abs(await p.evaluate(() => document.querySelector('.zzp').getBoundingClientRect().top) - low) <= 1, 'left alone');
  await p.evaluate(() => { document.querySelectorAll('.zzp').forEach((x) => x.remove()); document.querySelector('#main .scroll').scrollTop = 0; tipAt = 0; }); await p.waitForSelector('.coach', { timeout: 6000 });
  // taken away while the page is scrolled: what is read does not jump
  const still = await p.evaluate(() => { const s = document.querySelector('#main .scroll'), x = el('div', 'zz'); x.style.height = '2000px'; s.firstElementChild.append(x); s.scrollTop = 160; const h = document.querySelector('.of-restore'), a = h.getBoundingClientRect().top; tipEnd(); return [s.scrollTop >= 0 && Math.abs(h.getBoundingClientRect().top - a), document.querySelectorAll('.tip-on').length]; }); assert.ok(still[0] < 2, String(still)); assert.strictEqual(still[1], 0);
  await p.evaluate(() => { tipAt = 0; document.querySelector('#main .scroll').scrollTop = 0; }); await p.waitForSelector('.coach', { timeout: 6000 });
  // no room for the whole of it over the foot of the page, nor for what it is about: not said, and nothing moved (measured here, not by the page's own rule)
  for (const room of [60, 110, 150, 260, 400]) {
    const at = await p.evaluate((room) => { tipEnd(); document.querySelectorAll('.zzp').forEach((x) => x.remove()); const s = document.querySelector('#main .scroll'), q = document.querySelector('.of-restore'), x = el('div', 'zzp'), y = el('div', 'zzp'); y.style.height = '2000px'; s.firstElementChild.append(y); s.scrollTop = 0; x.style.height = (s.getBoundingClientRect().bottom - q.getBoundingClientRect().top - room) + 'px'; q.before(x); tipAt = 0; return q.getBoundingClientRect().top; }, room);
    await p.waitForTimeout(1700);
    const g = await p.evaluate(() => { const c = document.querySelector('.coach'), q = document.querySelector('.of-restore').getBoundingClientRect(), s = document.querySelector('#main .scroll').getBoundingClientRect(), bar = document.querySelector('#tabbar'), t = bar && bar.getClientRects().length ? Math.min(s.bottom, bar.getBoundingClientRect().top) : s.bottom; return { c: c && c.getBoundingClientRect().bottom, q: q.top, t, top: document.querySelector('#main .scroll').scrollTop }; });
    assert.strictEqual(g.top, 0, room + ' scrolled'); if (g.c === null) assert.ok(Math.abs(g.q - at) < 1, room + ' put back ' + JSON.stringify([at, g])); else assert.ok(g.c <= g.t && g.q < g.t, room + ' in sight ' + JSON.stringify(g)); if (room === 60) assert.strictEqual(g.c, null, 'no room'); if (g.c !== null) assert.ok(g.t - g.q >= 20, room + ' its edge only'); if (room === 400) assert.ok(g.c !== null, 'room: told');
  }
  await p.evaluate(() => { tipEnd(); document.querySelectorAll('.zzp').forEach((x) => x.remove()); tipAt = 0; }); await p.waitForSelector('.coach', { timeout: 6000 });
  // the time a menu is over it is not time to read it
  // (nor does it move the page, scrolled down less than its own height; nor is another tab's time counted)
  await p.evaluate(() => { const s = document.querySelector('#main .scroll'), x = el('div', 'zzp'); x.style.height = '2000px'; s.firstElementChild.append(x); s.scrollTop = 30; }); const spot = () => p.evaluate(() => Math.round(document.querySelector('.of-restore').getBoundingClientRect().top)); await p.waitForTimeout(400); const s0 = await spot();
  await menu(true); await p.waitForTimeout(1400); const t0 = await p.evaluate(() => tip.ticks); await p.waitForTimeout(2600); assert.strictEqual(await p.evaluate(() => tip.ticks), t0); assert.strictEqual(await spot(), s0, 'menu open: nothing moved'); await menu(false); await p.waitForTimeout(1400); assert.strictEqual(await spot(), s0, 'and closed');
  await p.evaluate(() => { document.querySelectorAll('.zzp').forEach((x) => x.remove()); document.querySelector('#main .scroll').scrollTop = 0; Object.defineProperty(document, 'hidden', { value: true, configurable: true }); }); await p.waitForTimeout(200); const t1 = await p.evaluate(() => tip.ticks); await p.waitForTimeout(2600); assert.strictEqual(await p.evaluate(() => tip.ticks), t1, 'another tab'); await p.evaluate(() => { delete document.hidden; }); await p.waitForFunction(() => tipsSeen().has('restore'), null, { timeout: 15000 });
  await p.evaluate(() => { localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'restore'))); document.querySelector('.coach').remove(); }); await p.waitForSelector('.coach', { timeout: 6000 }); assert.strictEqual(await p.evaluate(() => document.querySelectorAll('.coach .btn').length), 2);
}, talk));
for (const view of [{ w: 1300, h: 900 }, { w: 390, h: 844, touch: true }]) test('the first time a thing comes up: one line beside it, once (' + view.w + ')', (t) => board(t, view, async ({ p, url, shot }) => {
  await p.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); localStorage.setItem('sb.tips', 'off'); } catch (e) {} });
  await p.goto(url + '#' + SID, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#col .tw', { timeout: 20000 });
  await p.evaluate(() => document.activeElement && document.activeElement.blur());
  // switched off: nothing by itself
  await p.waitForTimeout(3000); assert.strictEqual(await tipNow(p), null, 'off: none');
  // (a phone has no mouse to bring the table's button up: not said there)
  if (view.touch) await p.evaluate(() => { const c = el('div', 'nextbar', '跑測試'); c.style.height = '44px'; $('col').append(c); c.scrollIntoView({ block: 'center' }); });
  // never touched: on
  await p.evaluate(() => localStorage.removeItem('sb.tips'));
  await p.waitForSelector('.coach', { timeout: 6000 }); let c = await tipNow(p); await shot('tip1');
  assert.strictEqual(c.t, view.touch ? '下一步，按了就做' : '表格可以整張複製'); assert.ok(c.on && c.shown && !c.focus, JSON.stringify(c)); assert.match(c.all, /到「新手導覽」關掉/, 'the first says how to have no more');
  await p.evaluate(() => [...document.querySelectorAll('.coach button')].find((x) => x.textContent === '知道了').click()); assert.strictEqual(await tipNow(p), null);
  // one after another only after a while; one that is waited for does not wait its turn
  await p.waitForTimeout(2600); assert.strictEqual(await tipNow(p), null, 'not one on the heels of another');
  await p.evaluate(() => { const c = el('div', 'card perm ask', '要哪一種？'); c.style.height = '60px'; $('col').append(c); c.scrollIntoView({ block: 'center' }); });
  await p.waitForSelector('.coach', { timeout: 6000 }); c = await tipNow(p); assert.strictEqual(c.t, '它在等你選'); assert.ok(!/關掉/.test(c.all)); assert.ok(c.on, JSON.stringify(c));
  // gone by itself: so is the line
  await p.evaluate(() => document.querySelector('#col .card.perm').remove()); await p.waitForFunction(() => !document.querySelector('.coach'));
  // the line said after 略過導覽 does not keep back what is waited for: it gives its place up
  await p.evaluate(() => { tourHint('已略過'); localStorage.setItem('sb.tipsSeen', '["table","next"]'); const c = el('div', 'card perm ask', '要哪一種？'); c.style.height = '60px'; $('col').append(c); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); document.querySelector('.tour-hint').style.cssText = 'top:' + (b.top - 4) + 'px;bottom:auto;min-height:72px'; });   // (right over the card)
  await p.waitForSelector('.coach', { timeout: 6000 }); assert.strictEqual(await p.evaluate(() => !!document.querySelector('.tour-hint')), false); await p.evaluate(() => document.querySelector('#col .card.perm').remove()); await p.waitForFunction(() => !document.querySelector('.coach'));
  // what is waited for, each with its own words: stopped by auto mode / asked plainly; one answered already is not said
  await p.evaluate(() => { const o = el('div', 'card denied', '擋下了'); o.style.height = '60px'; $('col').append(o, el('div', 'by-you', '你：好')); o.scrollIntoView({ block: 'center' }); }); await p.waitForTimeout(2600); assert.strictEqual(await tipNow(p), null, 'answered already');
  await p.evaluate(() => { document.querySelector('#col .by-you').remove(); }); await p.waitForSelector('.coach', { timeout: 6000 }); c = await tipNow(p); assert.strictEqual(c.t, '這一步要你點頭'); assert.match(c.all, /由你送出才算/);
  await p.evaluate(() => document.querySelector('#col .card.denied').remove()); await p.waitForFunction(() => !document.querySelector('.coach'));
  await p.evaluate(() => { const c = el('div', 'card perm', '要執行'); c.style.height = '60px'; $('col').append(c); c.scrollIntoView({ block: 'center' }); }); await p.waitForSelector('.coach', { timeout: 6000 }); c = await tipNow(p); assert.strictEqual(c.t, '要你點頭，它才會做'); assert.ok(!/永久授權/.test(c.all));
  await p.evaluate(() => document.querySelector('#col .card.perm').remove()); await p.waitForFunction(() => !document.querySelector('.coach'));
  // the newest file name is off the screen, an older one is on it: that one is said. No room beside it: the tip is put away, not over it
  await p.evaluate(() => { tipAt = 0; localStorage.setItem('sb.tipsSeen', JSON.stringify(['ask', 'auth', 'perm', 'table', 'next', 'at'])); const a = el('div', 'zzf'), gap = el('div', 'zzf'), z = el('div', 'zzf'); const f = (n) => { const x = el('span', 'fp', n); x.title = n; return x; }; a.append(f('舊.md')); gap.style.height = '3000px'; z.append(f('新.md')); $('col').append(a, gap, z); a.scrollIntoView({ block: 'center' }); });
  await p.waitForSelector('.coach', { timeout: 6000 }); c = await tipNow(p); assert.strictEqual(c.t, '檔名可以點'); assert.ok(c.on, JSON.stringify(c)); assert.strictEqual(await p.evaluate(() => tip.e.textContent), '舊.md');
  await p.evaluate(() => { tip.e.style.cssText = 'position:fixed;inset:0;display:block'; document.querySelector('#col').closest('.scroll, #main').dispatchEvent(new Event('scroll')); }); if (!view.touch) assert.ok(await p.evaluate(() => !tip || tip.card.hidden), 'put away');
  await p.evaluate(() => { document.querySelectorAll('.zzf').forEach((x) => x.remove()); tipEnd(); localStorage.setItem('sb.tipsSeen', JSON.stringify(['ask', 'auth', 'perm', 'table', 'next'])); });
  // the next, once the wait is over: 看更多 opens the chapter at its step
  await p.evaluate(() => { tipAt = 0; }); await p.waitForSelector('.coach', { timeout: 6000 }); c = await tipNow(p); assert.strictEqual(c.t, '可以請它去找別的對話');
  await p.evaluate(() => [...document.querySelectorAll('.coach button')].find((x) => x.textContent === '看更多').click());
  await p.waitForSelector('.tour[aria-modal]'); assert.strictEqual(await p.evaluate(() => document.querySelector('.tour-t').textContent), '打 @，請它去找別的對話'); assert.strictEqual(await tipNow(p), null);
  await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-tips'); await shot('catalog');
  // nothing in the catalog runs out of its own box
  assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('.tour-cat *')].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== 'inline').map((x) => x.className + ':' + x.textContent.slice(0, 20))), []);
  await p.evaluate(() => document.querySelector('.tour-cat-tips').scrollIntoView({ block: 'end' })); await shot('catalog2');
  // the switch: off takes effect, on says everything again
  assert.strictEqual(await p.evaluate(() => document.querySelector('.tour-cat-tips input').checked), true);
  await p.evaluate(() => document.querySelector('.tour-cat-tips input').click()); assert.strictEqual(await p.evaluate(() => tipsOn()), false);
  await p.evaluate(() => document.querySelector('.tour-cat-tips input').click()); assert.deepStrictEqual(await p.evaluate(() => [tipsOn(), tipsSeen().size]), [true, 0]);
}, talk));
