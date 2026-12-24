'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/war-cards.test.js
// The war room's cards for Claude / Codex / Copilot (asked 2026-12-17: 「篩選的卡片在上方呈現，而且如果都是0的話就不用出現」「只剩一種
// 用量的話，也不用出現」): pressed, the page shows that one. In a real browser - headless, no window - with the real board;
// the month's figures are made up here.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-warcards-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: SB, title: 'open one', createdAt: Date.now() - 60000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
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
for (const view of [{ w: 1300 }, { w: 390, touch: true }, { w: 320, touch: true }]) test('the war room: a card for each one used, and the page follows it (' + view.w + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const z = { in: 0, out: 0, cw: 0, cr: 0 }, total = Object.assign({}, z, { tok: 9000, cost: 12.5, n: 42 });
    const month = (ym, rows) => ({ ok: true, priced: true, month: ym, computedAt: Date.now(), from: Date.now() - 86400000 * 3, daysInMonth: 31, total, sessionCount: 1, records: 42, days: Array.from({ length: 31 }, (_, i) => Object.assign({ day: i + 1, cost: i ? 0 : 12.5, tok: i ? 0 : 9000, n: i ? 0 : 42 }, z)),
      models: [Object.assign({ model: 'claude-x', exact: true, priced: true }, total)], projects: [Object.assign({ id: 'a', name: 'a', path: 'a' }, total)], roles: [], sessions: [], providers: { month: ym, rows } });
    const LONG = '<b>關掉的</b>：一個名字很長、手機上一行放不下的對話';
    const claude = { provider: 'claude', tokens: 9000, calls: 42 }, zero = (provider) => ({ provider, tokens: 0, credits: null, premiumRequests: null, turns: 0, conversations: 0, legacy: 0, list: [] });
    const codex = Object.assign(zero('codex'), { tokens: 1200, tokensPartial: true, turns: 5, conversations: 2, legacy: 1, list: [{ sessionId: SID, title: '', tokens: 1000, turns: 3 }, { sessionId: 'gone-1234', title: LONG, tokens: 200, turns: 2 }] });
    const copilot = Object.assign(zero('copilot'), { tokens: null, credits: 10, premiumRequests: 4, turns: 3, conversations: 2, list: [{ sessionId: 'cp-1', title: 'cp', tokens: null, credits: 10, premiumRequests: null, turns: 2 }, { sessionId: 'cp-2', title: 'only', tokens: null, credits: null, premiumRequests: 4, turns: 1 }] });
    let rows = [claude, zero('codex'), zero('copilot')], bad = '', chk;
    await p.route('**/api/usage?*', (r) => { const ym = new URL(r.request().url()).searchParams.get('month'); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ym === bad ? { ok: false, error: '讀不到' } : Object.assign(month(ym, rows), { check: chk })) }); });
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof sessions !== 'undefined' && sessions.length > 0 && !placeQuiet, null, { timeout: 20000 });   // (and the first page drawn: a page opened before that is drawn over by it)
    const open = async (r) => { rows = r; await p.evaluate(() => { drawWar(); return loadUsage(true); }); await p.waitForSelector('#month .kpi'); };
    const now = () => p.evaluate(() => ({ cards: [...document.querySelectorAll('#month .wprov')].map((b) => [b.querySelector('.nm').textContent, b.querySelector('.n').textContent, b.querySelector('.sub').textContent, b.getAttribute('aria-pressed')].join('|')), kpi: [...document.querySelectorAll('#month .kpi')].map((k) => k.querySelector('.l').firstChild.textContent), chart: !!document.querySelector('#month .mchart'), budget: !!document.querySelector('#month .mbudget'), csv: [...document.querySelectorAll('#month button')].some((b) => /匯出 CSV/.test(b.textContent)), rows: [...document.querySelectorAll('#month .mtable.providers .trow:not(.cols)')].map((r) => [...r.children].map((c) => c.textContent).join('|')), h3: document.getElementById('month').previousElementSibling.textContent, wide: document.querySelector('.war').scrollWidth - document.querySelector('.war').clientWidth }));

    // only Claude used: no cards, the page as it was
    await open([claude, zero('codex'), zero('copilot')]);
    const one = await now(); assert.deepStrictEqual(one.cards, []); assert.ok(one.chart && one.csv); assert.ok(!(await p.evaluate(() => document.getElementById('month').innerText)).includes('分家用量'));
    // two used: their cards at the top, the one at 0 not there
    await open([claude, codex, zero('copilot')]);
    const two = await now(); assert.deepStrictEqual(two.cards, ['Claude|9,000 tokens|42 次呼叫|true', 'Codex|至少 1,200 tokens|5 回合|false']); assert.ok(two.chart);
    assert.ok(await p.evaluate(() => document.querySelector('#month .wprovs').getBoundingClientRect().bottom <= document.querySelector('#month .pulse').getBoundingClientRect().top), 'above the figures');
    // Codex pressed: its figures and conversations, nothing of Claude's
    await p.click('#month .wprov:has-text("Codex")');
    const cx = await now(); assert.deepStrictEqual(cx.cards.map((c) => c.split('|')[3]), ['false', 'true']); assert.deepStrictEqual(cx.kpi, ['Codex 的 tokens', '回合', '對話']); assert.strictEqual(await p.evaluate(() => [...document.querySelectorAll('#month .kpi .n')].pop().textContent), '至少 2');
    assert.ok(await p.evaluate(() => [...document.querySelectorAll('#month .mtable.providers .t')].every((t) => t.scrollWidth <= t.clientWidth + 1)), 'names whole');
    assert.ok(await p.evaluate(() => { const b = document.querySelector('#month .wprov:not(.on)'), bg = (e) => getComputedStyle(e).backgroundColor; return bg(b) !== bg(document.querySelector('#month .wprov.on')) && bg(b) !== bg(document.querySelector('.main')); }), 'a button with a colour of its own');
    assert.ok(!cx.chart && !cx.budget && !cx.csv, 'no bars, budget or CSV: those are Claude\'s'); assert.match(cx.h3, /Codex/);
    assert.strictEqual(cx.rows.length, 2); assert.match(cx.rows[0], /\|1,000\|3$/); assert.strictEqual(cx.rows[1], LONG + '|200|2');
    assert.ok(await p.evaluate(() => document.activeElement.classList.contains('wprov')), 'the keyboard stays on the card');
    assert.ok(cx.wide <= 0, 'nothing runs off the side');
    // every Codex run on this computer (2026-12-24): by who started it, by project, and the conversations
    await open([claude, Object.assign({}, codex, { all: true, at: Date.now(), tokensPartial: false, legacy: 0, turns: 1485, conversations: 1472, sources: [{ name: 'exec', tokens: 900, turns: 980, runs: 976 }, { name: 'claude', tokens: 300, turns: 475, runs: 472 }], projects: [{ name: 'work', tokens: 1200, turns: 1485 }], projectsTotal: 1, list: [{ sessionId: '', title: '', project: 'work', source: 'claude', at: Date.now(), tokens: 1000, turns: 3 }] })]);
    const every = await now(), said = await p.evaluate(() => document.getElementById('month').innerText);
    assert.ok(every.cards[1].startsWith('Codex|1,200 tokens|1,485 回合')); assert.match(every.h3, /所有的 Codex/); assert.ok(every.wide <= 0);
    assert.strictEqual(every.rows.length, 4); assert.match(said, /codex exec 指令/); assert.match(said, /審查/); assert.match(said, /執行紀錄（.+算的）/); assert.ok(!said.includes('只算看板上開的'));
    await open([claude, codex, zero('copilot')]);
    // turns no tokens were written down for are said, and Copilot's whole use on this computer (2026-12-24)
    const words = () => p.evaluate(() => document.getElementById('month').innerText), whole = (o) => Object.assign({ all: true, at: Date.now(), tokensPartial: false, legacy: 0, projects: [{ name: 'work', tokens: 1200, turns: 9 }], projectsTotal: 1 }, o);
    const cpAll = Object.assign({}, copilot, whole({ tokens: 1200, turns: 9, noTokens: 0, conversations: 2, sources: [{ name: 'other', tokens: 700, turns: 6, runs: 1 }, { name: 'board', tokens: 500, turns: 3, runs: 1 }], list: [{ sessionId: '', title: '', project: 'work', source: 'other', at: Date.now(), tokens: 700, turns: 6, credits: 1, premiumRequests: 2 }] }));
    assert.ok(!said.includes('沒有寫下用了多少 token'));
    await open([claude, Object.assign({}, codex, whole({ noTokens: 22, sources: [{ name: 'exec', tokens: 1200, turns: 5, runs: 2 }] })), cpAll]);
    assert.match(await words(), /其中 22 回合 Codex 沒有寫下用了多少 token/);
    await p.click('#month .wprov:has-text("Copilot")'); const cw = await words();
    assert.match(cw, /這台電腦上所有的 Copilot CLI 對話都算/); assert.match(cw, /看板以外的，或已從看板刪掉的/); assert.match(cw, /來自 Copilot 自己的執行紀錄/); assert.ok(!/沒有寫下用了多少|只算看板上開的|codex exec/.test(cw)); assert.ok((await now()).wide <= 0);
    // Gemini the same way; how a tool's month compared with its own logs: a line at the end, or a warning over the figures
    const gmAll = (check) => Object.assign(zero('gemini'), whole({ tokens: 700, turns: 6, noTokens: 0, conversations: 1, sources: [{ name: 'other', tokens: 700, turns: 6, runs: 1 }], list: [{ sessionId: '', title: '', project: 'work', source: 'other', at: Date.now(), tokens: 700, turns: 6 }], check }));
    const line = () => p.evaluate(() => { const b = [...document.querySelectorAll('#month .bad, #month .quiet')].filter((e) => /自己的紀錄|無從比對/.test(e.textContent)), k = document.querySelector('#month .kpi'); return b.map((e) => [e.className, e.textContent, e.getBoundingClientRect().top < k.getBoundingClientRect().top, e.scrollWidth <= e.clientWidth]); });
    const cmp = { runs: 5, compared: 4, gone: 1, off: 0, tok: 0, at: Date.now(), unread: 0 };
    await open([claude, gmAll(null)]); await p.click('#month .wprov:has-text("Gemini")'); const gw = await words();
    assert.match(gw, /這台電腦上所有的 Gemini CLI 對話都算/); assert.match(gw, /看板以外的，或已從看板刪掉的/); assert.ok(!/只算看板上開的|點數|codex exec/.test(gw)); assert.deepStrictEqual(await line(), [], 'not compared yet: nothing said');
    await open([claude, gmAll(cmp)]); let ln = await line(); assert.strictEqual(ln.length, 1); assert.match(ln[0][1], /跟 Gemini 自己的紀錄逐份比對，4 份全部一致.*另有 1 份/); assert.deepStrictEqual([ln[0][0], ln[0][2], ln[0][3]], ['quiet', false, true]);
    await open([claude, gmAll(Object.assign({}, cmp, { off: 2, tok: 5000, unread: 3 }))]); ln = await line(); assert.strictEqual(ln.length, 1); assert.match(ln[0][1], /2 份紀錄的數字跟 Gemini 自己的紀錄對不上，差 .+ tokens.*跨月的對話分不出差在哪個月.*3 個紀錄檔這次讀不到/); assert.deepStrictEqual([ln[0][0], ln[0][2], ln[0][3]], ['bad', true, true]);
    await open([claude, gmAll(Object.assign({}, cmp, { compared: 0 }))]); ln = await line(); assert.match(ln[0][1], /都無從比對/); assert.strictEqual(ln.length, 1); assert.match(await words(), /只留 30 天的紀錄/);
    await open([claude, gmAll(Object.assign({}, cmp, { compared: 0, gone: 0, unread: 2 }))]); assert.match(await words(), /Gemini 數字還沒比對到：有 2 個紀錄檔這次讀不到/); assert.ok(!/全部一致|無從比對/.test(await words()));
    await p.click('#month .wprov:has-text("Claude")');
    // the records against the conversations they were made from: all right is a line at the end, short is a warning over the figures
    const zeroes = { records: 42, compared: 40, gone: 2, low: 0, missing: 0, twice: 0, tok: 0, cost: 0, at: Date.now(), unread: 0 };
    const where = () => p.evaluate(() => { const b = [...document.querySelectorAll('#month > *, #month .bad, #month .quiet')].find((e) => /原始對話紀錄/.test(e.textContent)), k = document.querySelector('#month .kpi'); return b ? { text: b.textContent, over: b.getBoundingClientRect().top < k.getBoundingClientRect().top, cls: b.className, wide: b.scrollWidth - b.clientWidth, n: [...document.querySelectorAll('#month .bad, #month .quiet')].filter((e) => /原始對話紀錄/.test(e.textContent)).length } : null; });
    await open([claude, zero('codex'), zero('copilot')]); assert.strictEqual(await where(), null, 'not compared yet: nothing said');
    chk = zeroes; await open(rows); const fine = await where();
    assert.match(fine.text, /40 則全部一致.*另有 2 則/); assert.deepStrictEqual([fine.over, fine.n], [false, 1]);
    chk = Object.assign({}, zeroes, { low: 1234, missing: 2, tok: 56000, cost: 78.9, unread: 3 }); await open(rows); const short = await where();
    assert.match(short.text, /有 3 個對話檔這次讀不到/);
    assert.match(short.text, /對不上：1,234 則記少了、2 則漏記，少算 .+ tokens、約 \$78\.90/); assert.deepStrictEqual([short.over, short.n, short.cls], [true, 1, 'bad']); assert.ok(short.wide <= 0);
    chk = undefined;
    // three on a phone: on one line, inside the page
    await open([claude, codex, copilot]);
    const at = await p.evaluate(() => [...document.querySelectorAll('#month .wprov')].map((b) => { const r = b.getBoundingClientRect(); return { t: Math.round(r.top), l: r.left, r: r.right, over: b.scrollWidth > b.clientWidth + 1 }; }));
    assert.ok(at.length === 3 && at.every((x) => x.t === at[0].t && x.l >= 0 && x.r <= view.w && !x.over), JSON.stringify(at));
    await p.click('#month .wprov:has-text("Copilot")');
    const cp = await now(); assert.deepStrictEqual(cp.kpi, ['Copilot 的 tokens', '點數', '高階模型請求', '回合', '對話']); assert.deepStrictEqual(cp.rows, ['cp|未知|10|2', 'only4 次高階模型請求|未知|未知|1']); assert.ok(cp.wide <= 0);
    // only use that cannot be told by month: unknown everywhere, not 0; and a board from before the list
    const odd = Object.assign(zero('codex'), { tokens: null, turns: null, legacy: 1 }); delete odd.list;
    await open([claude, odd, zero('copilot')]); await p.click('#month .wprov:has-text("Codex")'); assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('#month .kpi .n')].map((n) => n.textContent)), ['未知', '未知', '未知']); assert.strictEqual((await now()).rows.length, 0);
    // another month, then back, by its own buttons: the one picked stays picked
    await p.click('#month .mhead button:has-text("‹")'); await p.waitForFunction(() => warMonth !== thisMonth() && document.querySelector('#month .wprov.on')); assert.strictEqual(await p.evaluate(() => document.querySelector('#month .wprov.on .nm').textContent), 'Codex');
    await p.click('#month .mhead button:has-text("›")'); await p.waitForFunction(() => warMonth === thisMonth() && document.querySelector('#month .wprov.on'));
    // a month that cannot be worked out: the heading is the page's own again, not the provider's of the month before
    bad = await p.evaluate(() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 2); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); });
    assert.match((await now()).h3, /Codex/); await p.evaluate((ym) => { warMonth = ym; return loadUsage(true); }, bad); await p.waitForFunction(() => !document.querySelector('#month .wprov')); assert.ok(!/Codex/.test((await now()).h3), (await now()).h3);
    bad = ''; await p.evaluate(() => { warMonth = thisMonth(); return loadUsage(true); }); await p.waitForSelector('#month .wprov.on');
    // all three, the main area at its narrowest beside the side column: side by side, inside it
    if (view.w > 1000) { await open([claude, codex, copilot]); for (const w of [721, 820, 1024]) { await p.setViewportSize({ width: w, height: 844 }); await p.waitForTimeout(150); assert.deepStrictEqual(await p.evaluate(() => { const g = document.querySelector('#month .wprovs'), G = g.getBoundingClientRect(), c = [...g.children].map((e) => e.getBoundingClientRect()); return [c.length, c.every((r) => r.right <= G.right + 1 && r.left >= G.left - 1), g.scrollWidth <= g.clientWidth]; }), [3, true, true], 'at ' + w); } await p.setViewportSize({ width: view.w, height: 844 }); }
    // a month with none of it: back to Claude, the cards gone; then back again
    await open([claude, zero('codex'), zero('copilot')]); const back = await now(); assert.deepStrictEqual(back.cards, []); assert.ok(back.chart); assert.match(back.h3, /API 等值費用/);
    // a conversation in the list opens
    await open([claude, codex, zero('copilot')]); await p.click('#month .wprov:has-text("Codex")'); await p.click('#month .mtable.providers button.trow'); await p.waitForSelector('#foot');
    assert.strictEqual(await p.evaluate(() => active), SID); assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
