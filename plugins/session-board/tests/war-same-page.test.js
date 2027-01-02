'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/war-same-page.test.js
// The war room shows of Codex, Copilot, Gemini and Antigravity what it shows of Claude (asked 2027-01-02: 「希望看到 Claude 有呈現的資訊，
// 其他三家都有，只是數字會根據不同家 AI 而有所不同」): the same figures, bars, tabs, tables and columns, a budget and the CSV of its own. In a
// real browser - headless, no window - with the real board and its real /api/usage; cc-statusline's files are made here.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..'), HOME = tmpDir('session-board-warsame-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME; for (const k of ['CODEX_HOME', 'COPILOT_HOME']) delete process.env[k];
const CLAUDE = path.join(HOME, '.claude'), WORK = path.join(HOME, 'work');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
const NOW = new Date(), DAY = NOW.getDate(), YM = NOW.getFullYear() + '-' + String(NOW.getMonth() + 1).padStart(2, '0'), DAYS = new Date(NOW.getFullYear(), NOW.getMonth() + 1, 0).getDate(), now = Date.now();
const CX = '31313131-3434-5656-7878-909090909090', TH = '5f0c1d2e-0000-4000-8000-0000000000b1';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: CX, cwd: WORK, title: '看板上的 codex 對話', provider: 'codex', threadId: TH, compactCount: 0, msgCount: 2, createdAt: now - 50000, lastResultAt: now - 20000,
  log: [{ id: 'u1', role: 'user', text: '嗨', ts: now - 30000 }, { id: 'a1', role: 'assistant', text: '你好', ts: now - 29000 }] }]));
fs.mkdirSync(path.join(HOME, '.codex'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.codex', 'session_index.jsonl'), JSON.stringify({ id: 'far-away', thread_name: '幫我審這份改動，名字很長很長，一行一定放不下，要看它會不會把旁邊的數字擠出去' }) + '\n');
// a month as cc-statusline writes it: two conversations, one of them compacted and with a subagent; a model told by the nearest price, one without any
const MODELS = { codex: ['gpt-5.6-terra', 'gpt-6.4-sol', 'odd-model'], copilot: ['mai-code-2-flash', 'gpt-6-luna', 'odd-model'], gemini: ['gemini-3-flash', 'gemini-9-flash', 'odd-model'], antigravity: ['gemini-4-helium', 'gemini-9-flash', 'odd-model'] };
const USE = [[1, 0, 0, 0, 100000, 20000, 3000, 877000, 1.25, 12], [DAY, 0, 1, 0, 5000, 1000, 0, 4000, 0.4, 3], [DAY, 0, 0, 1, 2000, 500, 0, 0, 0.1, 2], [DAY, 1, 0, 0, 800, 100, 0, 100, 0.05, 1], [DAY, 1, 2, 0, 400, 100, 0, 0, 0, 1]];
const putMonth = (tool, less) => {
  const cells = USE.map((c) => (tool === 'gemini' || tool === 'antigravity' ? [...c.slice(0, 6), 0, c[6] + c[7], ...c.slice(8)] : c)), sum = (si, f) => cells.filter((c) => si === null || c[1] === si).reduce((n, c) => n + f(c), 0), tok = (c) => c[4] + c[5] + c[6] + c[7];
  const row = (id, dir, src, si, turns) => [id, dir, src, sum(si, tok), turns, now - 9000, 0, ...(tool === 'copilot' ? [si ? 5 : 175, 1] : [])];
  const m = Object.assign({ v: 1, at: now - 5000, month: YM, turns: 5, noTokens: 0, tokens: sum(null, tok), in: sum(null, (c) => tok(c) - c[5]), cached: 0, out: sum(null, (c) => c[5]), reason: 0, runs: 2 }, tool === 'copilot' ? { credits: 180, noCredits: 0, premiumRequests: 2 } : {},
    { sessions: [row('far-away', 'side-project', tool === 'codex' ? 'claude' : '', 0, 4), row(tool === 'codex' ? TH : 'near', 'work', tool === 'codex' ? 'board' : '', 1, 1)], models: MODELS[tool].map((n, i) => [n, i ? 0 : 1, i === 2 ? 0 : 1]), roles: ['', 'looker'], cells, stats: [[tool === 'codex' || tool === 'copilot' ? 2 : null, 100000, tool === 'codex' || tool === 'copilot' ? 400000 : null, 4], [tool === 'codex' || tool === 'copilot' ? 0 : null, 900, null, 1]] });
  for (const k of less || []) delete m[k];
  const D = path.join(CLAUDE, 'usage-data', tool); fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(path.join(D, YM + '.json'), JSON.stringify(m));
};
const ALL = ['codex', 'copilot', 'gemini', 'antigravity'], NAMES = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' }, TOOL = path.join(HOME, 'tool.js'); fs.writeFileSync(TOOL, '');
const { execSync } = require('child_process'), test = require('node:test'), assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server'), S = require(SB + '/lib/sessions'), { Channels } = require(SB + '/lib/chat'), TOKEN = 'ad'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const use = (k) => ({ in: 1000 * k, out: 500 * k, cw: 200 * k, cr: 7300 * k, tok: 9000 * k, cost: 12.5 * k, n: 42 * k }), total = use(1);
const monthly = { ensurePrevious: () => {}, addRoles: async () => [], get: async (ym) => ({ ok: true, priced: true, month: ym, computedAt: now, from: new Date(NOW.getFullYear(), NOW.getMonth(), 1).getTime(), daysInMonth: DAYS, total, sessionCount: 1, records: 42,
  days: Array.from({ length: DAYS }, (_, i) => Object.assign({ day: i + 1 }, use(i ? 0 : 1))), models: [Object.assign({ model: 'claude-x', exact: true, priced: true }, total)], projects: [Object.assign({ id: 'a', name: 'a', path: 'a' }, total)],
  roles: [Object.assign({ role: '', runs: 1, team: 0, projects: [], models: [{ model: 'claude-x', cost: 12.5 }] }, total)], sessions: [Object.assign({ sessionId: 'x', title: 'b', projectName: 'p' }, total)] }) };

// who is signed in: Codex by its address, Copilot nobody, of the others nothing is known
const WHO = { claude: () => null, codex: () => ({ loggedIn: true, email: 'me@example.test', plan: '' }), copilot: () => ({ loggedIn: false, email: '' }), copilotKept: () => ({ loggedIn: false, email: '' }), gemini: () => null, antigravity: () => null, settle: () => Promise.resolve(), forget() {}, forgetClaude() {} };

for (const view of [{ w: 1300 }, { w: 390, touch: true }, { w: 320, touch: true }]) test('the war room: each provider\'s page has what Claude\'s has (' + view.w + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server, channels; const told = [];
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    for (const p of ALL) putMonth(p);
    channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, monthly, usageTool: () => TOOL, who: WHO, tell: (title, text) => told.push([title, text]), noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block', reducedMotion: 'reduce' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof sessions !== 'undefined' && sessions.length > 0 && !placeQuiet, null, { timeout: 20000 });
    const open = async () => { await p.evaluate(() => { drawWar(); return loadUsage(true); }); await p.waitForSelector('#month .kpi'); };
    const pick = async (name) => { await p.click('#month .wprov:has-text("' + name + '")'); await p.waitForFunction((n) => document.querySelector('#month .wprov.on .nm').textContent === n && document.querySelector('#month .kpi'), name); };
    const see = () => p.evaluate(() => { const q = (s) => [...document.querySelectorAll('#month ' + s)], words = (e) => [...e.children].map((c) => c.textContent.replace(/[↕↑↓]/g, '')), tables = q('.mpanel .mtable');
      return { shape: { kpi: q('.kpi .l').map((e) => e.firstChild.textContent), parts: q('.mparts > span').slice(0, 4).map((e) => e.firstChild.textContent), bars: q('.bcol').length, tabs: q('.mtab').map((e) => e.textContent), cols: tables.map((x) => words(x.querySelector('.cols'))), titles: tables.map((x) => x.querySelector('h4').textContent.replace(/（.*$/, '')), budget: q('.mbudget').length, buttons: q('.mhead .btn').map((e) => e.textContent) },
        kpi: q('.kpi .n').map((e) => e.textContent), rows: Object.fromEntries(tables.map((x) => [x.querySelector('h4').textContent.replace(/（.*$/, ''), [...x.querySelectorAll('.trow:not(.cols)')].map((r) => words(r).join('|'))])), accts: q('.accts .trow:not(.cols)').map((r) => words(r).join('|')), written: q('.mparts > span')[2].textContent, text: document.getElementById('month').textContent, h3: document.querySelector('.war h3').textContent }; });
    // nothing runs off the side or over the next figure, in every table of the page
    const tight = () => p.evaluate(async (day) => {
      drawMonth(); document.querySelectorAll('#month .bcol')[day - 1].dispatchEvent(new Event('click'));   // (with a day's box open, drawn at this width)
      const bad = [], W = document.querySelector('.war'); if (W.scrollWidth > W.clientWidth) bad.push('page ' + W.scrollWidth + '>' + W.clientWidth);
      for (const tab of [...document.querySelectorAll('#month .mtab')].map((x) => x.getAttribute('aria-controls'))) {
        document.querySelector('#month .mtab[aria-controls="' + tab + '"]').click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
        for (const r of document.querySelectorAll('#' + tab + ' .trow, #month .accts .trow')) {
          if (r.scrollWidth > r.clientWidth + 1) bad.push(tab + ' row out: ' + r.scrollWidth + '>' + r.clientWidth + ' w ' + r.parentElement.dataset.w + ' ' + [...r.children].map((c) => Math.round(c.getBoundingClientRect().width) + ':' + c.textContent.slice(0, 12)).join('|'));
          let last = null; for (const c of r.children) { if (getComputedStyle(c).display === 'none') continue; const g = document.createRange(); g.selectNodeContents(c); const x = c.classList.contains('t') ? c.getBoundingClientRect() : g.getBoundingClientRect(); if (last && x.left < last.right - 1 && Math.abs(x.top - last.top) < 12) bad.push(tab + ' over: ' + c.textContent.slice(0, 20)); last = x; }
        }
      }
      return bad; }, DAY);

    // a budget taken off while its figures are being gathered is not told of
    const PU = require(SB + '/lib/provider-usage'), month = PU.toolMonth; PU.toolMonth = async (...a) => { await new Promise((r) => setTimeout(r, 500)); return month(...a); };
    try { for (const monthly of [1, 0]) await p.evaluate((n) => api('/api/budget', { provider: 'gemini', monthly: n }), monthly); await new Promise((r) => setTimeout(r, 1000)); } finally { PU.toolMonth = month; }
    assert.deepStrictEqual(told, []);

    await open(); const claude = (await see()).shape;
    assert.strictEqual(claude.kpi.length, 4); assert.deepStrictEqual(claude.tabs, ['各模型', '各專案', '各角色', '各 session']);
    for (const prov of ALL) {
      await pick(NAMES[prov]); const x = await see(), two = prov === 'codex' || prov === 'copilot';
      assert.deepStrictEqual(x.shape, claude, prov + ': the same figures, bars, tabs, columns and buttons as Claude\'s page');
      assert.strictEqual(x.h3, '每月用量與 API 等值費用（這台電腦上所有的 ' + NAMES[prov] + '）');
      assert.strictEqual(x.kpi[0], '$1.80', prov + ': the file\'s own money'); assert.strictEqual(x.written, '寫入快取 ' + (two ? '3,000' : '—'), prov + ': what it does not tell is not 0');
      assert.strictEqual(x.rows['各模型'].length, 3); const [, second, third] = x.rows['各模型'];
      assert.ok(x.rows['各模型'][0].startsWith(MODELS[prov][0] + '|$1.40|78%|15|'), x.rows['各模型'][0]); assert.match(second, /（暫估單價）\|\$0\.40\|22%\|3\|/); assert.match(third, /^odd-model（查不到單價）\|/);
      assert.match(x.text, /tokens 用的是相近模型的暫估單價。.*tokens 查不到單價，沒算進費用。/);
      assert.deepStrictEqual(x.rows['各專案'].map((r) => r.split('|').slice(0, 3).join('|')), ['side-project|$1.75|97%', 'work|$0.05|3%']);
      assert.deepStrictEqual(x.rows['各角色'].map((r) => r.split('|').slice(0, 2).join('|')), prov === 'codex' ? ['Claude Code 裡叫的 Codex（審查、代工）|$1.65', '子代理：looker|$0.10', '看板上的對話|$0.05'] : ['看板以外的，或已從看板刪掉的|$1.70', '子代理：looker|$0.10'], prov + ': who did it');
      assert.match(x.rows['各模型'][2], /\|—\|—\|1\|/, 'no price: not $0.00');
      assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('#month .mpanel .trow')].map((r) => r.title).filter((t) => /\$0\.00/.test(t))), [], 'nor in what is told on hover');
      assert.strictEqual(/次高階模型請求/.test(x.rows['各 session'].join()), prov === 'copilot', 'of each conversation, where it is told');
      const [far, near] = x.rows['各 session']; assert.match(far, prov === 'codex' ? /^幫我審這份改動.+side-project\|\$1\.75\|/ : /^session far-away.+\|\$1\.75\|/);
      assert.ok(far.endsWith(two ? '|2 次|25%|4' : '|—|10 萬|4'), far); assert.ok(near.startsWith(prov === 'codex' ? '看板上的 codex 對話' : 'session near'), near);
      assert.strictEqual(x.accts.length, 1, 'its account'); assert.match(x.accts[0], new RegExp('^' + NAMES[prov] + '.*19 次模型呼叫\\|.+\\|\\$1\\.80\\|')); assert.ok(x.accts[0].split('|')[1].length > 3, 'the quota, or why there is none: ' + x.accts[0]);
      assert.ok(x.accts[0].startsWith({ codex: 'Codex（目前登入 me@example.test）', copilot: 'Copilot（未登入）' }[prov] || NAMES[prov]), x.accts[0]); assert.strictEqual(/\|沒有登入\|/.test(x.accts[0]), prov === 'copilot');
      const day = await p.evaluate((n) => { const c = document.querySelectorAll('#month .bcol')[n - 1]; c.dispatchEvent(new Event('click')); return [document.querySelector('#month .bpop button').textContent, document.querySelector('#month .mcap').title]; }, DAY);
      assert.strictEqual(day[0], 'Claude 對話的摘要'); assert.ok(day[1].includes('摘要只寫那天的 Claude 對話，不含 ' + NAMES[prov]), day[1]);
      assert.match(x.text, prov === 'copilot' ? /費用用它回報的點數換算（1 點＝\$0\.01）/ : /費用是照官方 API 牌價換算的/);
      for (const w of view.w > 1000 ? [1300, 1024, 820, 721] : [view.w]) { await p.setViewportSize({ width: w, height: 844 }); await p.waitForTimeout(80); assert.deepStrictEqual(await tight(), [], prov + ' at ' + w); }
      await p.setViewportSize({ width: view.w, height: 844 });
    }

    // its own budget, told by its name; Claude's stays as it was
    await pick('Codex');
    if (view.touch) await p.evaluate(() => { budgetOpen = true; drawMonth(); }); else await p.click('#month .mbudget .btn');
    await p.fill('#month .bform input >> nth=0', '2'); await p.click('#month .bform .primary');
    await p.waitForFunction(() => /Codex 本月預算 \$2\.00，已用 90%（還剩 \$0\.20）/.test(document.getElementById('month').textContent));
    for (let i = 0; i < 50 && !told.length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepStrictEqual(told.map((x) => x[0]), ['Codex 本月費用已達預算的 90%']); assert.match(told[0][1], /^Codex 本月 API 等值費用 \$1\.80，預算 \$2/);
    const api = (method, body) => p.evaluate(async ([m, j]) => { const r = await api('/api/budget', j || undefined); return { status: r.status, data: r.data }; }, [method, body]);
    const kept = (await api('GET')).data; assert.deepStrictEqual([kept.settings.monthly, kept.by.codex.monthly, kept.by.copilot.monthly], [0, 2, 0]);
    for (const bad of ['nobody', 'constructor', 5, null]) assert.strictEqual((await api('POST', { provider: bad, monthly: 5 })).data.ok, false, 'not one of them: ' + bad);
    await pick('Copilot'); assert.ok(!/本月預算 \$/.test((await see()).text), 'not the others\''); await api('POST', { provider: 'codex', monthly: 0 });

    if (!view.touch) {
      // the days picked on the bars, and its CSV
      await pick('Codex'); await p.evaluate(() => loadBudget());
      const csv = async () => { const [d] = await Promise.all([p.waitForEvent('download'), p.click('#month .mhead .btn:has-text("匯出 CSV")')]); return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8') }; };
      const whole = await csv(); assert.strictEqual(whole.name, 'codex-usage-' + YM + '.csv'); for (const part of ['每日', '各模型', '各專案', '各角色', '各 session', 'Claude Code 裡叫的 Codex（審查、代工）', '看板上的 codex 對話', 'API 等值費用 (USD),1.80']) assert.ok(whole.text.includes(part), part);
      await p.evaluate(() => { usageByMonth.get(warMonth).providers.rows.find((r) => r.provider === 'codex').month.sessions[0].title = '=1+1'; }); assert.match((await csv()).text, /\r\nfar-away,'=1\+1,side-project,1\.75,/, 'a title is never a formula');
      assert.match(whole.text, /\r\ngpt-6\.4-sol（暫估單價）,0\.40,/); assert.match(whole.text, /\r\nodd-model（查不到單價）,,500,1/);
      await pick('Gemini'); const gm = await csv(); if (DAY > 1) assert.ok(gm.text.includes('\r\n' + YM + '-01,1.25,1000000,100000,20000,,880000,12'), 'what it does not tell is left empty: ' + gm.text.slice(0, 300)); await pick('Codex');
      // a quota of the week alone, run out of its time, is not 沒有額度資料; a budget there is can be changed with no price known
      const two = await p.evaluate(() => { const q = acctTable({ total: { tok: 1, cost: 1, n: 1 }, priced: true }, true, 1, { name: 'X', account: null, quota: { fiveHourState: 'none', sevenDayState: 'over' } })[0].textContent;
        const was = budgets, m = usageByMonth.get(warMonth).providers.rows.find((r) => r.provider === 'codex').month; budgets = Object.assign({}, was, { codex: { monthly: 5, warnPct: 80 } }); m.priced = false; drawMonth(); const b = (document.querySelector('#month .mbudget') || {}).textContent; budgets = was; m.priced = true;
        // a model priced for certain on one day and by the nearest on the other: one row; the tokens told as by the nearest are that day's
        const S = { models: [['a', 1, 1], ['a', 0, 1]], projects: [['p', 'p', 'p']], roles: ['src:'], runs: [[0, 0, 0, 0]], sessions: [['s', 0, '']], cells: [[1, 0, 0, 0, 10, 0, 0, 0, 1, 1], [2, 0, 1, 0, 5, 0, 0, 0, 1, 1]] }, of = (a, b) => { const x = sliceUsage({ slice: S, days: [] }, a, b); return [x.models.map((y) => [y.exact, y.tok]), x.approxTok]; };
        // and one with no price for some of its calls: one row still, and said so
        const part = sliceUsage({ slice: Object.assign({}, S, { models: [['a', 1, 1], ['a', 0, 0]] }), days: [] }, 1, 2);
        drawMonth(); return [q, b, JSON.stringify([of(1, 1), of(1, 2)]), JSON.stringify([part.models.map((y) => [pricedName(y), y.tok, y.cost, y.unpriced]), part.unpricedTok]), acctTable({ total: { tok: 1, cost: 1, n: 1 }, priced: true }, true, 1, { name: 'X', account: null, quota: { unknown: 'X 的額度還沒查過，按 ↻ 查一次' } })[0].textContent]; });
      assert.match(two[4], /還沒查過，到額度卡按 ↻ 查一次/); assert.match(two[0], /5 小時 沒有這個額度7 天 已重置/); assert.match(two[1] || '', /^Codex 本月預算 \$5\.00，用了多少不知道.*改預算/); assert.strictEqual(two[2], '[[[[true,10]],0],[[[false,15]],5]]'); assert.strictEqual(two[3], '[[["a（部分查不到單價）",15,2,5]],5]');
      // days with nothing but use that has no price; a context in tokens sorts by what is shown; a budget keeps the page of one not used yet
      const more = await p.evaluate(() => { const S = { models: [['a', 1, 1], ['b', 0, 0]], projects: [['p', 'p', 'p']], roles: ['src:'], runs: [[0, 0, 0, 0]], sessions: [['s', 0, '']], cells: [[1, 0, 0, 0, 10, 0, 0, 0, 1, 1], [2, 0, 1, 0, 5, 0, 0, 0, 0, 1]] }, d = { priced: true, slice: S, days: [{ day: 1, tok: 10, cost: 1 }, { day: 2, tok: 5, cost: 0 }] }, x = sliceUsage(d, 2, 2), y = sliceUsage(d, 1, 2);
        const was = budgets, none = { ok: true, month: thisMonth(), providers: { rows: [{ provider: 'claude', tokens: 1 }, { provider: 'gemini', tokens: 0, turns: 0 }] } }, who = () => provPick(none).used.map((r) => r.provider).join(), no = who(); budgets = { gemini: { monthly: 5 } }; const yes = who(); budgets = was;
        return [[x.total, x.days[0], x.projects[0], x.roles[0], x.sessions[0], x.models[0]].map((v) => costIn(d, v)), [y.total, y.days[0], y.days[1]].map((v) => costIn(d, v)), no, yes]; });
      assert.deepStrictEqual(more, [[null, null, null, null, null, null], [1, 1, null], 'claude', 'claude,gemini']);
      await pick('Gemini'); await p.click('#month .mtab[aria-controls="mpanel-wide"]'); const ctxs = async () => { await p.click('#mpanel-wide .cols > :nth-child(6)'); return (await see()).rows['各 session'].map((r) => r.split('|')[5]); };
      assert.deepStrictEqual([(await ctxs()).join(), (await ctxs()).join()].sort(), ['10 萬,900', '900,10 萬']); await p.evaluate(() => { warSort = {}; }); await pick('Codex');
      // one without the size of its context beside one with: sorted by it, what is shown is what it is sorted by
      const mixed = await p.evaluate(() => { const m = usageByMonth.get(warMonth).providers.rows.find((r) => r.provider === 'codex').month, was = m.stats, ids = Object.keys(was); m.stats = { [ids[0]]: [0, 90000, 100000, 1], [ids[1]]: [0, 200000, 0, 1] };
        const col = () => [...document.querySelectorAll('#mpanel-wide .trow:not(.cols)')].map((r) => r.children[5].textContent); drawMonth(); const plain = col().sort(); warSort = { sessions: [5, -1] }; drawMonth(); const sorted = col(); m.stats = was; warSort = {}; drawMonth(); return [plain, sorted]; });
      assert.deepStrictEqual(mixed, [['20 萬', '90%'], ['20 萬', '9 萬']]);
      if (DAY > 1) { await p.click('#month .bcol >> nth=0'); await p.waitForFunction(() => /匯出 CSV（/.test(document.querySelector('#month .mhead').textContent)); const one = (await see()).rows; assert.deepStrictEqual(one['各模型'].length, 1); assert.match(one['各模型'][0], /\|\$1\.25\|100%\|12\|/); await p.evaluate(() => { warRange = null; drawMonth(); }); }
      // its conversation still on the board opens from the list
      await p.click('#month .mtab[aria-controls="mpanel-wide"]'); await p.click('#mpanel-wide button.trow'); await p.waitForSelector('#foot'); assert.strictEqual(await p.evaluate(() => active), CX);
    }
    // figures asked for before or during a 重新計算 and answered after it do not take its place, whichever was asked first
    const late = await p.evaluate(async () => { const was = api, kept = usageByMonth.get(warMonth), out = []; const ans = (t, n) => new Promise((r) => setTimeout(() => r({ ok: true, data: Object.assign({}, kept, { computedAt: n }) }), t));
      try { for (const [first, a, b] of [[false, 120, 20], [true, 120, 20], [true, 20, 120]]) { api = (u, ...x) => (/^\/api\/usage/.test(u) ? (/force=1/.test(u) ? ans(first ? a : b, 2) : ans(first ? b : a, 1)) : was(u, ...x)); await Promise.all([loadUsage(first), loadUsage(!first)]); out.push(usageByMonth.get(warMonth).computedAt, !!usageByMonth.get(warMonth).loading); }
        api = (u, ...x) => (/^\/api\/usage/.test(u) ? ans(5, 3) : was(u, ...x)); await loadUsage(false); out.push(usageByMonth.get(warMonth).computedAt); } finally { api = was; usageByMonth.set(warMonth, kept); drawMonth(); } return out; });
    assert.deepStrictEqual(late, [2, false, 2, false, 2, false, 3]);
    // a file from before these were in it: the plain figures, and how to get the rest
    putMonth('codex', ['cells']); fs.rmSync(path.join(CLAUDE, 'usage-data', 'copilot', YM + '.json'));
    await open(); await pick('Codex'); const old = await p.evaluate(() => [document.querySelectorAll('#month .bcol').length, document.getElementById('month').textContent]);
    assert.strictEqual(old[0], 0); assert.match(old[1], /cc-statusline 更新到 1\.23\.0 以上、看板重開之後/);
    // a budget of one with no use yet this month - its file empty (gemini), none at all (copilot), or its totals alone (codex): there to change and to take off
    const E = path.join(CLAUDE, 'usage-data', 'gemini', YM + '.json'); fs.writeFileSync(E, JSON.stringify({ v: 1, at: now, month: YM, turns: 0, noTokens: 0, tokens: 0, in: 0, cached: 0, out: 0, reason: 0, runs: 0, sessions: [], models: [], roles: [''], cells: [], stats: [] }));
    const cards = () => p.evaluate(() => [...document.querySelectorAll('#month .wprov .nm')].map((e) => e.textContent)); await p.evaluate(() => { warProv = 'claude'; }); await open();
    const none = await cards(); assert.ok(!none.includes('Gemini') && !none.includes('Copilot'), 'no use, no budget: no card: ' + none);
    for (const [prov, says] of [['gemini', /Gemini 本月預算 \$5\.00，已用 0%（還剩 \$5\.00）/], ['copilot', /Copilot 本月預算 \$5\.00，用了多少不知道：讀不到這個月的金額明細，到門檻也不會通知/], ['codex', /Codex 本月預算 \$5\.00，用了多少不知道：讀不到這個月的金額明細，到門檻也不會通知/]]) {
      await api('POST', { provider: prov, monthly: 5 }); await p.evaluate(() => loadBudget()); await open(); await pick(NAMES[prov]);
      assert.match(await p.evaluate(() => document.getElementById('month').textContent), says); if (prov === 'gemini') { const x = await see(); assert.strictEqual(x.kpi[0], '$0.00'); assert.strictEqual(x.shape.bars, DAYS); }
      assert.deepStrictEqual(await p.evaluate(() => { const w = document.querySelector('.war'); return w.scrollWidth > w.clientWidth; }), false, prov);
      if (view.touch) { await p.click('#month .mhead-more summary, #month .mhead-more > button'); await p.click('.more-menu:not([hidden]) .more-item:has-text("改預算")'); } else await p.click('#month .mbudget .btn:has-text("改預算")'); await p.fill('#month .bform input >> nth=0', '0'); await p.click('#month .bform .primary');
      await p.waitForFunction(() => !/本月預算 \$/.test(document.getElementById('month').textContent)); assert.strictEqual((await cards()).includes(NAMES[prov]), prov === 'codex', prov + ': gone with its budget, unless used');
    }
    // Claude's whole month: a row with no price for any of it says so, as when days are picked; its own figures stay. Money known is never hidden
    const whole = await p.evaluate(() => { const r = (o) => Object.assign({ tok: 5, cost: 0, n: 1 }, o), S = { models: [['a', 1, 1], ['b', 0, 0]], projects: [['p', 'p', 'p'], ['q', 'q', 'q']], roles: ['', 'x'], runs: [[0, 0, 0, 0], [1, 1, 0, 1]], sessions: [['s', 0, ''], ['t', 1, '']], cells: [[1, 0, 0, 0, 10, 0, 0, 0, 1, 1], [2, 1, 1, 1, 5, 0, 0, 0, 0, 1]] };
      const d = { ok: true, priced: true, daysInMonth: 2, slice: S, total: { tok: 15, cost: 1.5, n: 2 }, days: [r({ day: 1, tok: 10, cost: 1 }), r({ day: 2 })], projects: [r({ id: 'p', cost: 1 }), r({ id: 'q' })], roles: [r({ role: '', cost: 1 }), r({ role: 'x' })], sessions: [r({ sessionId: 's', cost: 1 }), r({ sessionId: 't' })] };
      markUnpriced(d); return [costIn(d, d.total), ...['days', 'projects', 'roles', 'sessions'].map((k) => d[k].map((v) => costIn(d, v))), costIn(d, { tok: 5, cost: 0.3, unpriced: 5 })]; });
    assert.deepStrictEqual(whole, [1.5, [1, null], [1, null], [1, null], [1, null], 0.3]);
    // a known 0 (Copilot: 0 credits, no tokens told) beside use with no price is a known 0; two folders of one name are two; no use at all is 0
    assert.deepStrictEqual(await p.evaluate(() => { const S = { models: [['a', 1, 1], ['b', 0, 0]], projects: [['x/p', 'p', 'x/p'], ['y/p', 'p', 'y/p']], roles: [''], runs: [[0, 0, 0, 0], [1, 0, 0, 0]], sessions: [['s', 0, ''], ['t', 1, '']], cells: [[1, 0, 0, 0, 0, 0, 0, 0, 0, 1], [1, 1, 1, 1, 5, 0, 0, 0, 0, 1]] }, d = { ok: true, priced: true, daysInMonth: 2, slice: S, days: [{ day: 1, tok: 5, cost: 0 }, { day: 2, tok: 0, cost: 0 }] }, x = sliceUsage(d, 1, 2);
      const two = Object.assign({}, S, { cells: [[1, 0, 0, 0, 9, 0, 0, 0, 2, 1], S.cells[1]] }), m = { ok: true, priced: true, daysInMonth: 2, slice: two, days: [], total: { tok: 14, cost: 2 }, roles: [{ role: '', cost: 2, projects: [{ name: 'p', cost: 2 }, { name: 'p', cost: 0 }] }] }; markUnpriced(m);
      const none = (to) => costIn(d, sliceUsage(Object.assign({}, d, { slice: Object.assign({}, S, { cells: [[1, 0, 1, 0, 0, 0, 0, 0, 0, 1], [2, 1, 1, 1, 500, 0, 0, 0, 0, 1]] }) }), 1, to).total);   // (a call that told neither tokens nor credits is no known 0, alone or beside others with no price)
      return [costIn(d, x.total), x.sessions.map((v) => [v.sessionId, costIn(d, v)]).sort(), costIn(d, sliceUsage(d, 2, 2).total), none(1), none(2), [d, Object.assign({}, d, { priced: false })].map((y) => costIn(y, sliceUsage(y, 2, 2).total)), m.roles[0].projects.map((v) => costIn(m, v))]; }), [0, [['s', 0], ['t', null]], 0, null, null, [0, 0], [2, null]]);
    // nothing of Claude's month has a price: no money anywhere on its page; and of what a role spent, a known 0 is told from an unknown one
    const bare = await p.evaluate(() => { const S = { models: [['free', 1, 1], ['b', 0, 0]], projects: [['p', 'p', 'p'], ['q', 'q', 'q']], roles: [''], runs: [[0, 0, 0, 0], [1, 0, 0, 0]], sessions: [['s', 0, '']], cells: [[1, 0, 0, 0, 10, 0, 0, 0, 0, 1], [1, 1, 1, 0, 5, 0, 0, 0, 0, 1]] };
      const was = usageByMonth.get(warMonth), b = budgets, slice = (n) => Object.assign({}, S, { cells: S.cells.slice(n) }), v = () => ({ in: 5, out: 0, cw: 0, cr: 0, tok: 5, cost: 0, n: 1 }), draw = (n) => { usageByMonth.set(warMonth, Object.assign({}, was, { priced: true, slice: slice(n), total: Object.assign(v(), n ? {} : { tok: 15 }), days: was.days.map((x, i) => Object.assign({ day: i + 1 }, v(), i ? { tok: 0, in: 0, n: 0 } : {})), models: [], projects: [], sessions: [],
        roles: [Object.assign({ role: '', runs: 1, team: 0, models: [], projects: [{ name: 'p', cost: 0 }, { name: 'q', cost: 0 }] }, v())] })); warProv = 'claude'; budgets = { claude: { monthly: 5, warnPct: 80 } }; drawMonth(); };
      warRange = { ym: warMonth, a: 2, b: 2 }; draw(1); const sums = [document.querySelector('#month .mrange-sum').textContent]; warRange = { ym: warMonth, a: 1, b: 1 }; draw(1); sums.push(document.querySelector('#month .mrange-sum').textContent); warRange = null;   // (a day of no use, one with no price)
      draw(1); const text = document.getElementById('month').textContent, kpi = document.querySelector('#month .kpi .n').textContent; draw(0); const tip = [...document.querySelectorAll('#month .roles .trow:not(.cols)')].map((r) => r.title).join();
      usageByMonth.set(warMonth, was); budgets = b; drawMonth(); return [kpi, /用了多少不知道/.test(text), /已用 0%/.test(text), /花在：p \$0\.00、q（查不到單價）/.test(tip) || tip, /：\$0\.00，0 tokens/.test(sums[0]) || sums[0], /：查不到單價，5 tokens/.test(sums[1]) || sums[1]]; });
    assert.deepStrictEqual(bare, ['—', true, false, true, true, true]);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (channels) channels.shutdown(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
