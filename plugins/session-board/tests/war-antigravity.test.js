'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/war-antigravity.test.js
// The war room's card and page for Antigravity (2026-12-28), read the way Gemini's are: cc-statusline's month of every
// run on this computer (<usage-data>/antigravity/<yyyy-mm>.json + check.json, brought up to date by its
// scripts/antigravity-usage.js --refresh) - and the board's own conversations where there is no such collector or no
// such file. In a real browser - headless, no window - with the real board and its real /api/usage; the interface
// files and the collector are stand-ins made here (no real CLI, no real home).
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-waragy-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work', 'usage-data/antigravity']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK, { recursive: true });
const YM = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })();
const AG = '21212121-3434-5656-7878-909090909090', SESS = '5f0c1d2e-0000-4000-8000-0000000000b1', TERM = '5f0c1d2e-0000-4000-8000-0000000000c2';
const now = Date.now();
// one Antigravity conversation of the board's, with what its two turns reported this month (lib/provider-usage.js noteAntigravity)
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: AG, cwd: WORK, title: '看板上的 agy 對話', provider: 'antigravity', agySessionId: SESS, compactCount: 0, msgCount: 4, createdAt: now - 50000, lastResultAt: now - 20000,
    agyUsage: { input: 1200, cached: 200, output: 300, thoughts: 0, total: 1500, turns: 2, months: { [YM]: { input: 1200, cached: 200, output: 300, thoughts: 0, total: 1500, turns: 2 } } },
    log: [{ id: 'u1', role: 'user', text: '嗨', ts: now - 30000, agyAt: 'new' }, { id: 'a1', role: 'assistant', text: '你好', ts: now - 29000 }] }]));
// cc-statusline's side, as its docs/data-boundary.md gives it: the month in Gemini's shape, and how it compared
const USAGE = path.join(CLAUDE, 'usage-data', 'antigravity'), MONTH = path.join(USAGE, YM + '.json'), CHECK = path.join(USAGE, 'check.json'), RAN = path.join(HOME, 'ran.log');
const month = (more) => Object.assign({ v: 1, at: now - 5000, month: YM, turns: 9, noTokens: 0, tokens: 5200, in: 4000, cached: 900, out: 1200, reason: 0, runs: 2,
  sessions: [[TERM, 'side-project', '', 3700, 7, now - 9000, 0], [SESS, 'work', '', 1500, 2, now - 20000, 0]] }, more);
const putMonth = (more) => fs.writeFileSync(MONTH, JSON.stringify(month(more)));
const putCheck = (m) => { if (m) fs.writeFileSync(CHECK, JSON.stringify({ v: 1, at: now - 4000, unread: 0, months: { [YM]: m } })); else fs.rmSync(CHECK, { force: true }); };
// the collector's stand-in: asked to --refresh, it says so in a file (and changes nothing: the month is put there by the test)
const TOOL = path.join(HOME, 'cc-statusline', 'scripts', 'antigravity-usage.js');
fs.mkdirSync(path.dirname(TOOL), { recursive: true });
fs.writeFileSync(TOOL, "require('fs').appendFileSync(" + JSON.stringify(RAN) + ", process.argv.slice(2).join(' ') + '\\n');\n");
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ac'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
// Claude's month, as lib/monthly.js would hand it over (the figures are made up)
const z = { in: 0, out: 0, cw: 0, cr: 0 }, total = Object.assign({}, z, { tok: 9000, cost: 12.5, n: 42 });
const monthly = { ensurePrevious: () => {}, addRoles: async () => [], get: async (ym) => ({ ok: true, priced: true, month: ym, computedAt: Date.now(), from: Date.now() - 86400000 * 3, daysInMonth: 31, total, sessionCount: 1, records: 42,
  days: Array.from({ length: 31 }, (_, i) => Object.assign({ day: i + 1, cost: i ? 0 : 12.5, tok: i ? 0 : 9000, n: i ? 0 : 42 }, z)), models: [Object.assign({ model: 'claude-x', exact: true, priced: true }, total)], projects: [Object.assign({ id: 'a', name: 'a', path: 'a' }, total)], roles: [], sessions: [] }) };
let tool = TOOL;   // which collector this board finds for Antigravity (null: a cc-statusline from before it had one)

for (const view of [{ w: 1300 }, { w: 390, touch: true }, { w: 320, touch: true }]) test('the war room: Antigravity\'s card and page, from cc-statusline\'s month of every run - and the board\'s own without it (' + view.w + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server, channels;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    // (the other providers' collectors are not looked for: this is about Antigravity's)
    server = createServer(TOKEN, port, { channels, monthly, usageTool: (name) => (name === 'antigravity' ? tool : null), noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    // (only the page's own askings are counted as the board's answer: nothing is put in their place)
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof sessions !== 'undefined' && sessions.length > 0 && !placeQuiet, null, { timeout: 20000 });
    const open = async () => { await p.evaluate(() => { drawWar(); return loadUsage(true); }); await p.waitForSelector('#month .kpi'); };
    const pick = async (name) => { await p.click('#month .wprov:has-text("' + name + '")'); await p.waitForFunction((n) => new RegExp(n + ' 的 tokens').test(document.getElementById('month').textContent), name); };
    const see = () => p.evaluate(() => ({ cards: [...document.querySelectorAll('#month .wprov')].map((b) => [b.querySelector('.nm').textContent, b.querySelector('.n').textContent, b.querySelector('.sub').textContent, b.getAttribute('aria-pressed')].join('|')),
      kpi: [...document.querySelectorAll('#month .kpi')].map((k) => k.querySelector('.l').firstChild.textContent + '=' + k.querySelector('.n').textContent),
      tables: [...document.querySelectorAll('#month .mtable.providers')].map((t) => ({ h: t.querySelector('h4').textContent, rows: [...t.querySelectorAll('.trow:not(.cols)')].map((r) => [...r.children].map((c) => c.textContent).join('|')) })),
      note: (document.querySelector('#month .table-note') || {}).textContent || '', words: document.getElementById('month').innerText,
      checks: [...document.querySelectorAll('#month .bad, #month .quiet')].filter((e) => /自己的紀錄|無從比對/.test(e.textContent)).map((e) => [e.className, e.textContent, e.getBoundingClientRect().top < document.querySelector('#month .kpi').getBoundingClientRect().top]),
      wide: document.querySelector('.war').scrollWidth - document.querySelector('.war').clientWidth }));

    // ── cc-statusline has the month: every Antigravity run on this computer, the board's own told from the others ──
    tool = TOOL; putMonth(); putCheck({ runs: 2, compared: 2, gone: 0, off: 0, tok: 0 }); fs.rmSync(RAN, { force: true });
    await open();
    assert.match(fs.readFileSync(RAN, 'utf8'), /^--refresh\n/, 'the collector was asked to bring the month up to date before it was read');
    const all = await see();
    assert.deepStrictEqual(all.cards, ['Claude|9,000 tokens|42 次呼叫|true', 'Antigravity|5,200 tokens|9 回合|false'], 'a card of its own, by its own name, with the month\'s figures from the file');
    await pick('Antigravity');
    const mine = await see();
    assert.deepStrictEqual(mine.kpi, ['Antigravity 的 tokens=5,200', '回合=9', '對話=2']);
    assert.deepStrictEqual(mine.tables.map((x) => x.rows.length), [2, 2, 2], 'who started them, the projects, the conversations');
    assert.deepStrictEqual(mine.tables[0].rows, ['看板以外的，或已從看板刪掉的|3,700|7', '看板上的對話|1,500|2'], 'the board knows its own by the session id');
    assert.deepStrictEqual(mine.tables[1].rows, ['side-project|3,700|7', 'work|1,500|2']);
    assert.match(mine.tables[2].rows[0], /^side-project看板以外的，或已從看板刪掉的 · .+\|3,700\|7$/);
    assert.match(mine.tables[2].rows[1], /^看板上的 agy 對話看板上的對話 · .+\|1,500\|2$/, 'the board\'s own by its name here');
    assert.match(mine.note, /^這台電腦上所有的 Antigravity CLI 對話都算：看板、終端機。數字來自 Antigravity 自己的執行紀錄（.+算的）；cc-statusline 更新到 1\.23\.0 以上、看板重開之後，紀錄還在的月份就會跟 Claude 一樣有金額、每天的長條圖、各模型。$/);
    assert.doesNotMatch(mine.words.replace(/^[\s\S]*?Antigravity 的 tokens/, ''), /Gemini|Codex|Copilot|只留 30 天|只算看板上開的|點數/, 'nothing of another provider\'s on its page');
    assert.deepStrictEqual(mine.checks.map((x) => [x[0], x[2]]), [['quiet', false]]); assert.match(mine.checks[0][1], /^已跟 Antigravity 自己的紀錄逐份比對，2 份全部一致（.+比對）。$/);
    assert.ok(mine.wide <= 0, 'nothing runs off the side: ' + mine.wide);
    // turns no token count was written down for; and a month that does not agree with agy's own records: a warning over the figures
    putMonth({ noTokens: 3 }); putCheck({ runs: 2, compared: 2, gone: 0, off: 1, tok: 500 });
    await open(); const off = await see();
    assert.match(off.note, /其中 3 回合 Antigravity 沒有寫下用了多少 token（中途停掉、失敗或還在跑），不在上面的 tokens 裡/);
    assert.deepStrictEqual(off.checks.map((x) => [x[0], x[2]]), [['bad', true]]); assert.match(off.checks[0][1], /^這個月有 1 份紀錄的數字跟 Antigravity 自己的紀錄對不上，差 500 tokens/);
    // not compared yet: nothing said of it
    putMonth(); putCheck(null); await open(); assert.deepStrictEqual((await see()).checks, []);

    // ── no month from cc-statusline: the board's own conversations, said as that. A cc-statusline from before the collector ... ──
    for (const [why, set] of [['no collector', () => { tool = null; }], ['a collector, and no file of the month', () => { tool = TOOL; fs.rmSync(MONTH, { force: true }); }], ['a file that is not the month\'s', () => { tool = TOOL; fs.writeFileSync(MONTH, JSON.stringify(month({ month: '2001-01' }))); }]]) {
      set(); await open(); const own = await see();
      assert.deepStrictEqual(own.cards, ['Claude|9,000 tokens|42 次呼叫|false', 'Antigravity|1,500 tokens|2 回合|true'], why + ': what the board\'s own conversation reported this month');
      assert.deepStrictEqual(own.kpi, ['Antigravity 的 tokens=1,500', '回合=2', '對話=1'], why);
      assert.deepStrictEqual(own.tables.map((x) => x.rows), [['看板上的 agy 對話|1,500|2']], why + ': its conversations, and no table of who started what');
      assert.match(own.note, /^只算看板上開的 Antigravity 對話，終端機自己跑的不在裡面，對話刪掉後它的用量也不在裡面。Antigravity 不回報費用和每天的明細，所以這裡沒有金額和長條圖。$/, why);
      assert.deepStrictEqual(own.checks, [], why);
    }

    // ── all five with use this month: every card whole and inside the page (the names and figures not cut, none over another) ──
    tool = TOOL; putMonth();
    const zero = (provider) => ({ provider, tokens: 0, credits: null, premiumRequests: null, turns: 0, conversations: 0, legacy: 0, list: [] });
    const five = [{ provider: 'claude', tokens: 9000, calls: 42 }, Object.assign(zero('codex'), { tokens: 1234567, turns: 1485, conversations: 2 }), Object.assign(zero('copilot'), { tokens: null, credits: 10, premiumRequests: 4, turns: 3, conversations: 2 }), Object.assign(zero('gemini'), { tokens: 700, turns: 6, conversations: 1 })];
    // (the other four are put beside the board's own Antigravity row: its answer, with their rows filled in)
    await p.route('**/api/usage?*', async (r) => { const res = await r.fetch(), j = await res.json(); j.providers.rows = five.concat(j.providers.rows.filter((x) => x.provider === 'antigravity')); return r.fulfill({ response: res, body: JSON.stringify(j) }); });
    const widths = view.w > 1000 ? [1300, 1024, 820, 721] : [view.w];
    for (const w of widths) {
      await p.setViewportSize({ width: w, height: 844 }); await open(); await p.waitForTimeout(150);
      const at = await p.evaluate(() => { const g = document.querySelector('#month .wprovs'), G = g.getBoundingClientRect(), W = document.documentElement.clientWidth;
        return [...g.children].map((b) => { const r = b.getBoundingClientRect(), nm = b.querySelector('.nm'), n = nm.getBoundingClientRect(); return { name: nm.textContent, t: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), inPage: r.left >= 0 && r.right <= W + 1 && r.left >= G.left - 1 && r.right <= G.right + 1, whole: b.scrollWidth <= b.clientWidth + 1 && nm.scrollWidth <= Math.ceil(n.width) + 1 && n.right <= r.right + 1, lines: Math.round(n.height / parseFloat(getComputedStyle(nm).lineHeight)) }; }); });
      assert.deepStrictEqual(at.map((x) => x.name), ['Claude', 'Codex', 'Copilot', 'Gemini', 'Antigravity'], 'at ' + w);
      assert.ok(at.every((x) => x.inPage && x.whole && x.lines === 1), 'at ' + w + ': each card inside the page, its name on one line and not cut: ' + JSON.stringify(at));
      for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) assert.ok(at[i].t !== at[j].t || at[i].r <= at[j].l || at[j].r <= at[i].l, 'at ' + w + ': no card over another: ' + JSON.stringify([at[i], at[j]]));
      assert.ok((await see()).wide <= 0, 'at ' + w + ': the page is not wider than the window');
      // the rows: all five on one where each has room for its name (equal, 260 at most), else a second row in the same columns
      const tops = [...new Set(at.map((x) => x.t))], rows = tops.map((y) => at.filter((x) => x.t === y));
      assert.ok(at.every((x) => x.w <= 260 * 1.15 + 1), 'at ' + w + ': none wider than a card is (260, at the page\'s scale): ' + JSON.stringify(at.map((x) => x.w)));
      assert.deepStrictEqual(rows.map((r) => r.length), { 1300: [5], 1024: [3, 2], 820: [3, 2], 721: [2, 2, 1], 390: [3, 2], 320: [3, 2] }[w], 'at ' + w + ': how many to a row');
      for (let i = 1; i < rows.length; i++) { assert.strictEqual(rows[i][0].l, rows[0][0].l, 'at ' + w + ': each row starts under the first'); assert.ok(rows[i][0].t >= rows[i - 1][0].t + 20, 'at ' + w + ': and below the one before'); }
      assert.ok(rows[0].every((x) => Math.abs(x.w - rows[0][0].w) <= (w === 721 ? 40 : 1)), 'at ' + w + ': the first row\'s cards as wide as each other: ' + JSON.stringify(rows[0].map((x) => x.w)));
    }
    await p.setViewportSize({ width: view.w, height: 844 });
    await p.unroute('**/api/usage?*');

    // ── the board's conversation in the list opens ──
    await open(); await pick('Antigravity');
    await p.click('#month .mtable.providers button.trow'); await p.waitForSelector('#foot');
    assert.strictEqual(await p.evaluate(() => active), AG);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (channels) channels.shutdown(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
