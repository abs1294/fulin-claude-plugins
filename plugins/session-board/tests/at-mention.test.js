'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Another conversation picked with @ in a box, and what two conversations said to each other in one window (asked
// 2026-12-31, in place of the 合作 page): the real page served by the real board, in a real browser, no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-at-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude'), DATA = path.join(CLAUDE, 'session-board');
for (const d of ['session-board', 'sessions', 'projects/work', 'projects/sc']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'), OTHER = path.join(HOME, 'Supplier_Code'); fs.mkdirSync(WORK); fs.mkdirSync(OTHER);
const ME = '11111111-2222-3333-4444-555555555555', PAGES = '6fb9c6eb-b458-47f2-9c1a-d99e1724257c', EXPORT = '7abc1234-b458-47f2-9c1a-d99e1724257c', SEC = '8abc1234-b458-47f2-9c1a-d99e1724257c';
const now = Date.now();
fs.writeFileSync(path.join(DATA, 'channels.json'), JSON.stringify([
  { sessionId: ME, cwd: WORK, title: '碳排頁', createdAt: now - 60000 },
  { sessionId: PAGES, cwd: OTHER, title: '分頁統一（內站）', createdAt: now - 50000 },
  { sessionId: EXPORT, cwd: OTHER, title: '匯出 Excel', createdAt: now - 40000 },
  { sessionId: SEC, cwd: OTHER, title: '小秘書開的匯出', createdAt: now - 30000 },
]));
require('../lib/config').setValue('lineSessions', [SEC]);
const { wrap } = require('../lib/collabrelay');
const rec = (id, n, out, text, state, note) => ({ id, at: now - 40000 + n * 1000, fromName: out ? 'work-11111111' : 'Supplier_Code-6fb9c6eb', fromSessionId: out ? ME : PAGES, toName: out ? 'Supplier_Code-6fb9c6eb' : 'work-11111111', toSessionId: out ? PAGES : ME, text, state, hop: 1, chain: 1, note });
fs.writeFileSync(path.join(DATA, 'collab-relay.json'), JSON.stringify({ queue: [], records: [
  rec('r1', 1, true, '分頁改完了沒？', 'delivered'), rec('r2', 2, false, '改完了，你可以接著改。', 'delivered'),
  rec('r3', 3, true, '那我開始改。', 'queued'), rec('r4', 4, true, '還在嗎', 'failed', '對方已經關掉'),
] }));
const ts = (n) => new Date(now - 40000 + n * 1000).toISOString();
const L = [
  { type: 'user', uuid: 'u1', sessionId: ME, timestamp: ts(0), message: { role: 'user', content: '改碳排頁' } },
  { type: 'assistant', uuid: 'u2', sessionId: ME, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'mcp__session_board_collab__board_send_message', input: { to: '@分頁統一（Supplier_Code-6fb9c6eb）', message: '分頁改完了沒？' } }] } },
  { type: 'user', uuid: 'u3', sessionId: ME, timestamp: ts(1.2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '已送達' }] } },
  { type: 'user', uuid: 'u4', sessionId: ME, timestamp: ts(2), message: { role: 'user', content: wrap('Supplier_Code-6fb9c6eb', '改完了，你可以接著改。', 'r2') } },
];
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', ME + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');
for (const [sid, said] of [[PAGES, '統一分頁'], [EXPORT, '做匯出'], [SEC, '小秘書交代']]) fs.writeFileSync(path.join(CLAUDE, 'projects', 'sc', sid + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'v' + sid.slice(0, 2), sessionId: sid, cwd: OTHER, timestamp: ts(0), message: { role: 'user', content: said } }) + '\n');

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
for (const view of [{ w: 1300 }, { w: 390, touch: true, dark: true }]) test('@ picks another conversation, and all two of them said is in one window (' + view.w + (view.dark ? ', dark' : '') + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  const shot = (p, n) => (process.env.SB_SHOTS ? p.screenshot({ path: path.join(process.env.SB_SHOTS, 'at-' + n + '-' + view.w + '.png') }) : null);
  try {
    const channels = new Channels(path.join(DATA, 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, colorScheme: view.dark ? 'dark' : 'light', hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    // (nothing is ever sent from this page: a send would be seen here)
    const sent = []; await ctx.route('**/api/send*', (r) => { sent.push(r.request().postData()); return r.abort(); });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); localStorage.setItem('sb.tips', 'off'); } catch (e) {} });   // (neither the guide nor its lines over what is pressed here)
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + ME, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .peer-msg.in .pm-all', { timeout: 20000 }); await p.waitForTimeout(800);
    await p.evaluate(() => { const x = document.querySelector('.tour-hint, .tour-tip'); if (x) x.remove(); });

    const TA = '#foot .composer textarea', list = () => p.evaluate(() => { const l = document.querySelector('#foot .at-list'); return !l || l.hidden ? null : [...l.querySelectorAll('.at-t')].map((x) => x.textContent); });
    const val = () => p.$eval(TA, (x) => x.value), type = async (s) => { await p.fill(TA, ''); await p.focus(TA); await p.keyboard.type(s); await p.waitForTimeout(60); };
    // all but itself and the one the secretary opened; the title or the folder searched
    await type('@'); assert.deepStrictEqual((await list()).sort(), ['分頁統一（內站）', '匯出 Excel'].sort());
    await shot(p, 'list');
    const g = await p.evaluate(() => { const l = document.querySelector('#foot .at-list').getBoundingClientRect(), a = document.querySelector('#foot .composer').getBoundingClientRect(), r = [...document.querySelectorAll('#foot .at-row')].map((x) => x.getBoundingClientRect()); return { left: l.left, right: l.right, top: l.top, bottom: l.bottom, box: a.top, vw: innerWidth, rowH: Math.min(...r.map((x) => x.height)), over: [...document.querySelectorAll('#foot .at-row')].some((x) => x.scrollWidth > x.clientWidth + 1) }; });
    assert.ok(g.left >= 0 && g.right <= g.vw + 1 && g.top >= 0 && g.bottom <= g.box + 1, 'the list whole on the screen, above the box: ' + JSON.stringify(g));
    assert.ok(!g.over && g.rowH >= (view.touch ? 44 : 32), 'rows tall enough, no words out of them: ' + JSON.stringify(g));
    await type('@excel'); assert.deepStrictEqual(await list(), ['匯出 Excel'], 'by its title, whatever the case');
    await type('@supplier'); assert.strictEqual((await list()).length, 2, 'by its folder');
    await type('請@分頁'); assert.deepStrictEqual(await list(), ['分頁統一（內站）'], 'right after a Chinese word');
    await type('＠匯出'); assert.deepStrictEqual(await list(), ['匯出 Excel'], 'the full-width ＠');
    for (const no of ['me@excel', 'npm i @x/y@匯', '@沒有這個', '@excel 好']) { await type(no); assert.strictEqual(await list(), null, 'no list for ' + no); }
    // one in a folder never to be listed: not by its words either
    // (in one go: the page may read its conversations again at any moment, and the flag is gone - failed so once in the whole suite)
    await type('@匯出');
    assert.deepStrictEqual(await p.evaluate((id) => { const s = sessions.find((x) => x.sessionId === id), t = document.querySelector('#foot .composer textarea'), n = () => { const l = document.querySelector('#foot .at-list'); return !l || l.hidden ? 0 : l.querySelectorAll('.at-t').length; }, was = n(); s.folderHidden = s.hidden = true; t.dispatchEvent(new Event('input')); return [was, n()]; }, EXPORT), [1, 0], 'a folder never listed');
    await p.evaluate((id) => { const s = sessions.find((x) => x.sessionId === id); s.folderHidden = s.hidden = false; }, EXPORT);
    // whom a card names: by the whole id, and by the name a terminal has now
    assert.deepStrictEqual(await p.evaluate((id) => { const s = sessions.find((x) => x.sessionId === id), was = [s.owner, s.addr]; s.owner = 'terminal'; s.addr = 'my-name'; const r = [peerSession(id), peerSession('my-name'), peerSession('nobody')].map((x) => x && x.sessionId), n = mentionName(s); [s.owner, s.addr] = was; return [...r, n]; }, EXPORT), [EXPORT, EXPORT, null, 'my-name']);
    // Enter puts it in and sends nothing; what is written goes on after it
    await type('去問 @分頁'); await p.keyboard.press('Enter');
    assert.strictEqual(await val(), '去問 @分頁統一 內站（Supplier_Code-6fb9c6eb） '); assert.strictEqual(await list(), null);
    await p.keyboard.type('改完沒'); assert.strictEqual(await val(), '去問 @分頁統一 內站（Supplier_Code-6fb9c6eb） 改完沒');
    // the arrows and Tab; Esc puts the list away and leaves the words
    await type('@'); const two = await list(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Tab');
    assert.ok((await val()).includes(two[1].startsWith('匯出') ? 'Supplier_Code-7abc1234' : 'Supplier_Code-6fb9c6eb'), 'the second one: ' + await val());
    await type('@分'); await p.keyboard.press('Escape'); assert.strictEqual(await list(), null); await p.keyboard.type('頁'); assert.strictEqual(await list(), null, 'not shown again for the same @'); assert.strictEqual(await val(), '@分頁');
    // in the middle of what is written, by the mouse
    await type('問他，謝謝'); for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowLeft'); await p.keyboard.type('@匯出'); await p.locator('#foot .at-row').first().click();
    assert.strictEqual(await val(), '問他@匯出 Excel（Supplier_Code-7abc1234） ，謝謝');
    // the ＋ menu's way in
    await p.fill(TA, ''); await p.evaluate(() => [...document.querySelectorAll('#foot button, .addmenu button')].find((x) => /找別的對話/.test(x.textContent)).click()); await p.waitForTimeout(100);
    assert.strictEqual(await val(), '@'); assert.strictEqual((await list()).length, 2, 'the ＋ menu opens it');
    await p.fill(TA, '');

    // both ways through the board's tool are cards, not what you said or a step
    const cards = await p.evaluate(() => [...document.querySelectorAll('#col .peer-msg')].map((m) => [m.classList.contains('in') ? 'in' : 'out', m.querySelector('.pm-who .t').textContent, m.querySelector('.cmt').textContent]));
    assert.deepStrictEqual(cards, [['out', '傳給：分頁統一（內站）', '分頁改完了沒？'], ['in', '分頁統一（內站）', '改完了，你可以接著改。']]);
    assert.ok(!(await p.$eval('#col', (x) => x.textContent)).includes('cross-session-message'), 'the wrapping is not seen');
    // another provider's step that sent one: the same card
    assert.deepStrictEqual(await p.evaluate(() => { const m = node({ role: 'tool', id: 'x1', name: 'board_send_message', peer: { to: 'Supplier_Code-7abc1234', text: '給匯出' }, ts: Date.now() }); return [m.className.includes('peer-msg out'), m.querySelector('.pm-who .t').textContent]; }), [true, '傳給：匯出 Excel']);

    const lines = await p.evaluate(() => { const e = document.querySelector('#col .peer-msg.in .pm-who .t'), g = document.createRange(); g.selectNodeContents(e); return new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size; });
    assert.strictEqual(lines, 1, 'a short title on one line, on a phone too: the buttons do not squeeze it');
    await shot(p, 'card');
    // (asked by the message's own record; a file each names is looked for in its own folder, not this one's)
    await p.evaluate(() => { const real = linkFiles; window.linked = []; window.linkFiles = (root, sid, base) => { linked.push([root.textContent, sid]); return real(root, sid, base); }; });
    const asked = p.waitForRequest((r) => r.url().includes('/api/peer-thread'));
    await p.locator('#col .peer-msg.in .pm-all').click(); await p.waitForSelector('.pth-dlg .pth-m'); await p.waitForTimeout(300);
    assert.ok(/[?&]rid=r2(&|$)/.test((await asked).url()), (await asked).url());
    assert.deepStrictEqual((await p.evaluate(() => linked)).slice(0, 2), [['分頁改完了沒？', ME], ['改完了，你可以接著改。', PAGES]]);
    const w = await p.evaluate(() => {
      const d = document.querySelector('.pth-dlg'), r = d.getBoundingClientRect(), bd = d.querySelector('.pth-body'), x = bd.getBoundingClientRect(), bg = (e) => getComputedStyle(e).backgroundColor;
      return { title: d.querySelector('h3').textContent, sub: d.querySelector('.cw-sub').textContent, in: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1, even: Math.abs(r.left - (innerWidth - r.right)) <= 2, over: bd.scrollWidth > bd.clientWidth + 1,
        rows: [...d.querySelectorAll('.pth-m')].map((m) => { const q = m.getBoundingClientRect(); return [m.classList.contains('out') ? 'out' : 'in', m.querySelector('.pth-t').textContent, (m.querySelector('.pth-s') || {}).textContent || '', q.left - x.left < x.right - q.right ? 'left' : 'right']; }),
        btns: [...d.querySelectorAll('button')].map((e) => bg(e) !== 'rgba(0, 0, 0, 0)' && bg(e) !== bg(d)), paint: bg(d) };
    });
    await shot(p, 'window');
    assert.deepStrictEqual(w.rows, [['out', '分頁改完了沒？', '已送達', 'right'], ['in', '改完了，你可以接著改。', '', 'left'], ['out', '那我開始改。', '排隊中，對方忙完就送達', 'right'], ['out', '還在嗎', '沒送到：對方已經關掉', 'right']]);
    assert.strictEqual(w.title, '和「分頁統一（內站）」的完整往來'); assert.ok(/^Supplier_Code · .*4 則$/.test(w.sub), w.sub);
    assert.ok(w.in && w.even && !w.over, 'whole on the screen, in its middle'); assert.ok(w.btns.every(Boolean), 'each button has a colour of its own: ' + JSON.stringify(w.btns)); assert.notStrictEqual(w.paint, 'rgba(0, 0, 0, 0)');
    await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.pth-dlg'));
    await p.locator('#col .peer-msg.in .pm-all').click(); await p.locator('.pth-dlg .btn', { hasText: '前往對話' }).click();
    await p.waitForFunction((id) => active === id && !document.querySelector('.pth-dlg'), PAGES);

    // the first page's box as well
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('.home-wrap textarea'); await p.locator('.home-wrap textarea').click(); await p.keyboard.type('@匯出');
    await p.waitForSelector('.home-wrap .at-list:not([hidden])'); await shot(p, 'home');
    await p.keyboard.press('Enter'); assert.strictEqual(await p.$eval('.home-wrap textarea', (x) => x.value), '@匯出 Excel（Supplier_Code-7abc1234） ');
    assert.deepStrictEqual(sent, [], 'nothing was sent'); assert.deepStrictEqual(errs, []);
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
});
