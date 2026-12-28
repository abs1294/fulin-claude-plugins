'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/copilotlogin-page.test.js
// Adding a Copilot plan from 設定 →「帳號」 as the reader meets it (asked 2026-12-27: "Copilot 要補" - adding an
// account is signing it in, for every kind). The page is opened in a real browser - headless, no window - over a
// made-up home; Copilot's CLI and GitHub are stood in for (no program is started, nothing leaves this computer).
// What is read is what the page drew: while its CLI has not said, no button to add it by; signed out, 重新檢查 and
// 登入並加入 and no 加入佇列; the panel shows GitHub's link and the one-time code; cancelled, nothing is added; the
// sign-in over, the plan is added only once Copilot says it is signed in, and its line says as whom; signed out
// later, its line of the queue has 登入; a sign-in Copilot does not own up to is said and adds nothing; a board from
// before this offers none of it. Nothing runs out of the window, the buttons have a colour.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-cppage-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'cd'.repeat(24);
const out = {
  spawn: () => { throw new Error('no program is started in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [], procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const CODE = 'AB12-CD34', LINK = 'https://github.com/login/device';
const XCODE = 'QRST-12345', XLINK = 'https://auth.openai.com/codex/device';

// Copilot's CLI and GitHub, stood in for. st.cpIn: what the CLI answers when asked whether it is signed in (null: it
// has not said yet). st.cpEnd(): `copilot login` ending with status 0 - the board then asks the CLI, and st.answer
// (when set) holds that answer back until it is let go, so the moment in between can be read off the page.
function stand(st) {
  const is = (v) => (v === null ? null : { loggedIn: v, kind: v ? '沿用 gh 的登入' : '', email: v ? 'octo-test' : '', plan: '' });
  // (st.hold: Copilot has not printed the link and the code yet)
  const view = (j) => (j ? { id: j.id, provider: 'copilot', state: j.state, url: st.hold ? '' : LINK, code: st.hold ? '' : CODE, error: '' } : null);
  const cpLogin = {
    start() { st.seen.push(['start']); st.cp = { id: 'p' + (++st.n), state: 'waiting' }; return { ok: true, job: view(st.cp) }; },
    view(id) { return view(st.cp && st.cp.id === id ? st.cp : null); },
    cancel(id) { const j = st.cp && st.cp.id === id ? st.cp : null; if (!j) return { ok: false, error: '沒有這個登入' }; st.seen.push(['cancel', id]); if (j.state === 'waiting') j.state = 'cancelled'; return { ok: true, job: view(j) }; },
    active() { return st.cp && st.cp.state === 'waiting' ? st.cp : null; },
  };
  // Codex's sign-in, stood in for the same way (st.codex: Codex is installed here, and says it is signed out)
  // (st.xhold: Codex has not printed the link and the code yet)
  const xview = (j) => (j ? { id: j.id, provider: 'codex', state: j.state, url: st.xhold ? '' : XLINK, code: st.xhold ? '' : XCODE, error: '' } : null);
  const cxLogin = {
    start() { st.seen.push(['xstart']); st.cx = { id: 'x' + (++st.n), state: 'waiting' }; return { ok: true, job: xview(st.cx) }; },
    view(id) { return xview(st.cx && st.cx.id === id ? st.cx : null); },
    cancel(id) { const j = st.cx && st.cx.id === id ? st.cx : null; if (!j) return { ok: false, error: '沒有這個登入' }; st.seen.push(['xcancel', id]); if (j.state === 'waiting') j.state = 'cancelled'; return { ok: true, job: xview(j) }; },
    active() { return st.cx && st.cx.state === 'waiting' ? st.cx : null; },
  };
  st.cpEnd = () => { st.cp.state = 'done'; cpLogin.onSignedIn(st.cp.id); };
  st.is = is;
  const cp = () => is(st.cpIn);
  const who = { claude: () => null, codex: () => (st.codex ? { loggedIn: false, kind: '', email: '', plan: '' } : null), gemini: () => null, copilot: cp, copilotKept: cp, copilotAnswer: () => (st.answer ? st.answer() : Promise.resolve(is(st.cpIn))), settle: () => Promise.resolve(),
    forget: (k) => { st.forgot.push(k); }, forgetClaude() {} };
  return { cpLogin, cxLogin, who };
}

async function open(kind, view, st) {
  let b;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return null;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const { cpLogin, cxLogin, who } = stand(st);
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, who, cpLogin, cxLogin, copilotBin: () => '/made-up/copilot', geminiBin: () => '', codexBin: () => (st.codex ? '/made-up/codex' : ''),
    remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
  const close = async () => { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); };
  return { p, errs, port, close };
}

// what the sign-in panel draws, read off the page
const panel = (p) => p.evaluate(() => {
  const live = document.querySelector('.acct-login'), area = live && live.parentElement;
  if (!area) return null;
  const w = document.documentElement.clientWidth;
  const shown = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const a = area.querySelector('.acct-login a'), note = area.querySelector('[data-addnote]'), cx = area.querySelector('[data-cxcode]'), warn = area.querySelector('.banner.warn');
  const op = area.querySelector('[data-cpopens]'), el2 = area.querySelector('[data-cpelse]');
  // folded behind 更多: a .hint is, and what the page has folded carries data-fold and .help-fold (更多 is put after it, not in it)
  const folds = (x) => x.classList.contains('hint') || !!x.dataset.fold || x.classList.contains('help-fold');
  const btns = [...area.querySelectorAll('button:not(.help-more)')];
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  return {
    head: (area.querySelector('h3') || {}).textContent || '', text: live.textContent, shown: shown(live),
    link: a ? { text: a.textContent, href: a.href, target: a.target, rel: a.rel, shown: shown(a) } : null,
    note: note && shown(note) ? note.textContent : '', noteFolds: !!(note && folds(note)),
    code: cx && shown(cx) ? cx.textContent : '',
    // that Copilot opens GitHub's page by itself: which of the two it says, its words, and whether they could be folded away
    opens: op && shown(op) ? { when: op.dataset.cpopens, text: op.textContent, folds: folds(op) } : null,
    // what to do without that page, or on a phone
    orElse: el2 && shown(el2) ? { text: el2.textContent, folds: folds(el2) } : null,
    warn: warn && shown(warn) ? warn.textContent : '',
    buttons: btns.map((x) => x.textContent),
    plain: btns.filter((x) => getComputedStyle(x).backgroundColor === bgOf(x) || getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)').map((x) => x.textContent),
    over: [...area.querySelectorAll('*')].filter((x) => shown(x) && x.getBoundingClientRect().right > w + 1).map((x) => x.tagName + '.' + x.className + ' ' + x.textContent.slice(0, 30)).slice(0, 5),
    wide: document.documentElement.scrollWidth - w,
  };
});
// the rows of the add list as drawn: each plan's words and the buttons on it (with whether each has a colour of its own, and fits)
const addRows = (p) => p.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  const h = [...document.querySelectorAll('h3')].find((x) => /^加入 .+ 的方案$/.test(x.textContent)), area = h && h.parentElement;
  return (area ? [...area.querySelectorAll('.auth-row')] : []).filter((r) => r.getBoundingClientRect().width > 0).map((r) => ({
    name: (r.querySelector('.ar-x') || {}).textContent || '', text: r.textContent,
    buttons: [...r.querySelectorAll('button:not(.help-more)')].map((b) => ({ text: b.textContent, label: b.getAttribute('aria-label'), off: b.disabled, plain: getComputedStyle(b).backgroundColor === bgOf(b) || getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)', over: b.getBoundingClientRect().right > w + 1 })),
    waiting: !!r.querySelector('[data-whowait]'), unknown: !!r.querySelector('[data-whounknown]'),
    wide: r.scrollWidth - r.clientWidth,
  }));
});
// Copilot's line of the queue: its words, who it says is signed in, and whether 登入 is on it
const queueRow = (p) => p.evaluate(() => {
  const b = document.querySelector('button[data-qact="up"][data-qid^="copilot:"]'), row = b && b.parentElement;
  if (!row) return null;
  const go = row.querySelector('[data-cplogin]'), who = row.querySelector('.ar-who'), w = document.documentElement.clientWidth;
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  return { text: row.textContent, who: who ? who.textContent : '', whoShown: !!(who && who.getBoundingClientRect().height > 0),
    go: go ? { text: go.textContent, off: go.disabled, label: go.getAttribute('aria-label'), plain: getComputedStyle(go).backgroundColor === bgOf(go) || getComputedStyle(go).backgroundColor === 'rgba(0, 0, 0, 0)', over: go.getBoundingClientRect().right > w + 1 } : null,
    wide: document.documentElement.scrollWidth - w };
});
const toSettings = async (p, port) => {
  await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#homeAsk', { timeout: 20000 });
  await p.evaluate(() => goPlace('settings'));
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
  await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /加入帳號/.test(x.textContent)); b.scrollIntoView(); });
};

for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('adding a Copilot plan is signing it in: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { cpIn: null, n: 0, cp: null, seen: [], forgot: [], answer: null };
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  const press = (sel) => p.locator(sel).first().evaluate((x) => x.click());
  const pressText = (text) => p.evaluate((tx) => { const b = [...document.querySelectorAll('.acct-add button')].find((x) => x.textContent === tx); if (!b) throw new Error('no button ' + tx); b.click(); }, text);
  const queueIds = () => p.evaluate(async () => (await api('/api/accounts')).data.queue.map((i) => i.id));
  const said = (re) => p.waitForFunction((src) => new RegExp(src).test(document.body.textContent), re.source, { timeout: 15000 });
  const pick = async () => {
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="copilot"]', { state: 'attached', timeout: 8000 });
    await press('[data-addkind="copilot"]');
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
  };
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    // (the made-up home is the same for every run of this file: the queue starts as new)
    const PRO = await p.evaluate(async () => { const x = await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); return x.data.sources.find((i) => i.id === 'copilot:pro').display; });
    await toSettings(p, o.port);

    // ── Copilot has not said yet whether it is signed in: it is being asked - no button to add it by ──
    await pick();
    let rows = await addRows(p);
    let row = rows.find((r) => r.name === PRO);
    assert.ok(row, 'the plan is listed: ' + JSON.stringify(rows.map((r) => r.name)));
    assert.ok(row.waiting && /正在確認 Copilot 有沒有登入/.test(row.text), 'said to be asking: ' + row.text);
    assert.deepStrictEqual(row.buttons, [], 'neither 加入佇列 nor 登入並加入 until it is known');
    // ── it says it is signed out: the page finds out by itself, and the only way in is 登入並加入 ──
    st.cpIn = false;
    await p.waitForSelector('[data-loginadd="copilot"]', { state: 'attached', timeout: 12000 });
    rows = await addRows(p);
    assert.ok(rows.length >= 2, 'both Copilot plans are listed: ' + JSON.stringify(rows.map((r) => r.name)));
    for (const r of rows) {
      assert.match(r.text, /Copilot 還沒登入/, 'said on the row: ' + r.text);
      assert.doesNotMatch(r.text, /未登入/, 'and not said twice: ' + r.text);
      assert.deepStrictEqual(r.buttons, [
        { text: '重新檢查', label: '重新檢查登入了沒：' + r.name, off: false, plain: false, over: false },
        { text: '登入並加入', label: '登入並加入：' + r.name, off: false, plain: false, over: false }], 'the two, each with a colour, inside the window: ' + r.name);
      assert.ok(r.wide <= 1, 'two buttons and the row is not wider than its box: ' + r.wide);
    }
    assert.strictEqual(await p.locator('button[aria-label^="加入佇列："]').count(), 0, 'no 加入佇列 for a plan that is not signed in');
    // 重新檢查: asked again now, and what came of it is said
    st.forgot.length = 0;
    await press('button[aria-label="重新檢查登入了沒：' + PRO + '"]');
    for (let i = 0; i < 100 && !st.forgot.length; i++) await p.waitForTimeout(50);   // (the words below are on the row already: they do not say the press has reached the board)
    await said(/Copilot 還沒登入/);
    assert.deepStrictEqual(st.forgot, ['copilot'], 'the board dropped what it kept: its CLI is asked afresh');

    // ── 登入並加入: GitHub's link and the code are drawn, and what will be added is said; nothing is in the queue yet ──
    // Copilot opens GitHub's page on the board's computer by itself, and that page shows no code (asked 2026-12-27: "我的
    // GITHUB 沒看到啊", at that page with nothing to type): it is said before the code is here, and after
    st.hold = true;
    await press('button[aria-label="登入並加入：' + PRO + '"]');
    await p.waitForSelector('[data-cpopens="soon"]', { state: 'attached', timeout: 8000 });
    let d = await panel(p);
    assert.deepStrictEqual(d.opens, { when: 'soon', text: 'Copilot 會自己在看板所在的電腦打開 GitHub 的頁面。那一頁要的代碼等一下出現在這裡。', folds: false }, 'while the code is awaited: the page that opens is spoken of, in plain text');
    assert.strictEqual(d.code, '', 'no code drawn before Copilot gave one');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window while waiting'); assert.ok(d.wide <= 1, 'not wider than the window while waiting: ' + d.wide);
    st.hold = false;
    await p.waitForSelector('[data-cxcode]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.head, '登入 Copilot');
    assert.deepStrictEqual(d.opens, { when: 'now', text: 'Copilot 這時會自己在看板所在的電腦打開 GitHub 的頁面，並把下面這組代碼複製起來：你在那台電腦前的話，在那一頁貼上就可以，貼不上就照著打。', folds: false }, 'with the code here: the page Copilot opens and the code it copies are spoken of, in plain text');
    assert.deepStrictEqual(d.orElse, { text: '沒看到那一頁、或你在手機上：按「打開登入頁」，再輸入下面這組代碼。用要給 Copilot 用的 GitHub 帳號登入；代碼 15 分鐘內有效，輸入完這裡會自動完成。', folds: false }, 'and what to do without that page, or on a phone: drawn, in plain text');
    assert.deepStrictEqual(d.link, { text: '打開登入頁', href: LINK, target: '_blank', rel: 'noopener noreferrer', shown: true }, 'the link is the one Copilot gave, opened in its own tab');
    assert.strictEqual(d.code, CODE, 'the one-time code, as Copilot gave it');
    assert.doesNotMatch(d.text, /ChatGPT|Codex/, 'none of Codex\'s words: ' + d.text);
    assert.strictEqual(d.note, '登入成功後，「' + PRO + '」會自動加入接力佇列；取消或沒登入成功就不會加入。');
    assert.strictEqual(d.noteFolds, false, 'what the sign-in leads to is plain text: never folded behind 更多');
    assert.deepStrictEqual(d.buttons, ['複製代碼', '取消']);
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.ok(!(await queueIds()).includes('copilot:pro'), 'not in the queue while the sign-in waits');
    // ── 取消: nothing is added, and that is said ──
    await pressText('取消');
    await said(new RegExp('已取消，沒有加入「' + PRO + '」'));
    assert.ok(!(await queueIds()).includes('copilot:pro'), 'cancelled: not added');
    assert.deepStrictEqual(st.seen.map((x) => x[0]), ['start', 'cancel'], 'the sign-in was really given up');

    // ── again, and GitHub takes the code: not done yet - Copilot is asked whether it is signed in, nothing added until it says ──
    await pick();
    await p.waitForSelector('[data-loginadd="copilot"]', { state: 'attached', timeout: 12000 });
    await press('button[aria-label="登入並加入：' + PRO + '"]');
    await p.waitForSelector('[data-cxcode]', { state: 'attached', timeout: 8000 });
    let release = null; st.answer = () => new Promise((res) => { release = res; });
    st.cpEnd();
    await said(/GitHub 那邊登入好了，正在確認 Copilot 認不認得這個登入…/);
    d = await panel(p);
    assert.deepStrictEqual(d.buttons, ['取消'], 'being checked: it can still be given up');
    assert.strictEqual(d.code, '', 'the code is of no use any more: not shown');
    assert.ok(!(await queueIds()).includes('copilot:pro'), 'being checked: not added yet');
    // ── Copilot says it is signed in: added without another press, said, and its line says as whom ──
    st.cpIn = true; release(st.is(true)); st.answer = null;
    await said(new RegExp('已登入，並加入「' + PRO + '」，排在接力佇列最後'));
    await p.waitForFunction(() => !!document.querySelector('button[data-qact="up"][data-qid^="copilot:"]'), null, { timeout: 8000 });
    await p.waitForFunction(() => { const b = document.querySelector('button[data-qact="up"][data-qid^="copilot:"]'); return !!(b && b.parentElement.querySelector('.ar-who')); }, null, { timeout: 8000 });
    let q = await queueRow(p);
    assert.strictEqual(q.who, '登入：octo-test（沿用 gh 的登入）', 'as whom, and how: ' + q.text);
    assert.ok(q.whoShown, 'on a line of its own, shown');
    assert.strictEqual(q.go, null, 'signed in: no 登入 on its line');
    assert.ok(q.wide <= 1, 'the page is not wider than the window: ' + q.wide);
    assert.ok((await queueIds()).includes('copilot:pro'));
    assert.strictEqual(await p.locator('.acct-login').count(), 0, 'the panel is put away');

    // ── signed out later (in a terminal): its line of the queue says so once, and has 登入 ──
    st.cpIn = false;
    await toSettings(p, o.port);
    await p.waitForSelector('[data-cplogin]', { state: 'attached', timeout: 12000 });
    q = await queueRow(p);
    assert.strictEqual(q.who, 'Copilot 還沒登入');
    assert.doesNotMatch(q.text, /未登入/, 'not said twice: ' + q.text);
    assert.deepStrictEqual(q.go, { text: '登入', off: false, label: '登入 Copilot', plain: false, over: false }, 'with a colour, inside the window');
    assert.ok(q.wide <= 1, 'the page is not wider than the window: ' + q.wide);
    // ── 登入 there is not an add: no note about adding; and a sign-in Copilot does not own up to is said, not taken for done ──
    await press('[data-cplogin]');
    await p.waitForSelector('[data-cxcode]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.note, '', 'nothing is added by this one: not said to be');
    st.cpEnd();   // (`copilot login` ended with status 0, and the CLI still says it is not signed in)
    await said(/GitHub 那邊登入完成了，但 Copilot 還是說沒登入，看板沒有當成登入完成/);
    d = await panel(p);
    assert.match(d.warn, /^⚠ GitHub 那邊登入完成了，但 Copilot 還是說沒登入/, 'a banner: never folded');
    assert.deepStrictEqual(d.buttons, ['再試一次', '關閉']);
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window');
    await pressText('關閉');
    await p.waitForSelector('[data-cplogin]', { state: 'attached', timeout: 8000 });
    assert.strictEqual((await queueRow(p)).who, 'Copilot 還沒登入', 'its line still says signed out');
    // ── what 「接力、換家和權限怎麼運作」 says about signing in is what the page does (review 2026-12-27: it still said
    //    a Copilot plan is added without one) ──
    const help = await p.evaluate(() => (document.querySelector('details.acct-more') || {}).textContent || '');
    assert.match(help, /Codex、Copilot、Gemini 和 Antigravity 沒登入的方案按「登入並加入」/, 'the four of them, said as one rule');
    assert.match(help, /Antigravity 也是在 Google 登入頁拿一段代碼貼回來/, 'and how the fourth one signs in');
    assert.doesNotMatch(help, /Copilot 目前還是直接加入|Codex 和 Gemini 沒登入的方案/, 'nothing left of the time Copilot was added as it was');
    // ── and the ⇄ menu: a Copilot known to be signed out cannot be pressed there either (the board would refuse it) ──
    await p.evaluate(() => loadSideQuota());
    await p.waitForSelector('.sq-swap', { state: 'attached', timeout: 12000 });
    await p.waitForFunction(async () => { const x = (await api('/api/quota')).data; const c = (x.queue || []).find((i) => i.provider === 'copilot'); return !!c && c.signedIn === false; }, null, { timeout: 12000 });
    await p.evaluate(() => loadSideQuota());
    await p.waitForTimeout(600);
    await press('.sq-swap');
    await p.waitForSelector('.acct-pop', { state: 'attached', timeout: 8000 });
    const pop = await p.evaluate(() => [...document.querySelectorAll('.acct-pop .ap-row')].map((r) => ({ name: (r.querySelector('.ap-name') || {}).textContent, sub: (r.querySelector('.ap-sub') || {}).textContent, tag: r.tagName, off: !!r.disabled })));
    const cpRow = pop.find((r) => /^Copilot/.test(r.name));
    assert.ok(cpRow, JSON.stringify(pop));
    assert.deepStrictEqual([cpRow.tag, cpRow.off], ['BUTTON', true], 'signed out: cannot be pressed - ' + JSON.stringify(cpRow));
    assert.match(cpRow.sub, /未登入/, 'and why is under its name');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});

// The panel is Codex's too, and Codex's own sign-in opens no page and copies nothing (measured 2026-12-27, lib/copilotlogin.js):
// its panel says what it said, and none of what is said of Copilot
test('signing Codex in: the panel is as it was, with none of what is said of Copilot', async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { cpIn: false, n: 0, cp: null, seen: [], forgot: [], answer: null, codex: true };
  const o = await open('chromium', { w: 1300 }, st);
  if (!o) return t.skip('no chromium here');
  const { p, errs } = o;
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); });
    await toSettings(p, o.port);
    await p.locator('button:text("加入帳號")').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-addkind="codex"]', { state: 'attached', timeout: 8000 });
    await p.locator('[data-addkind="codex"]').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-loginadd="codex"]', { state: 'attached', timeout: 12000 });
    // while the code is awaited: the one line it had, and nothing of a page that opens by itself
    st.xhold = true;
    await p.locator('[data-loginadd="codex"]').first().evaluate((x) => x.click());
    await p.waitForFunction(() => { const l = document.querySelector('.acct-login'); return !!l && /正在向 Codex 要登入代碼…/.test(l.textContent); }, null, { timeout: 8000 });
    let d = await panel(p);
    assert.strictEqual(d.head, '登入 Codex');
    assert.match(d.text, /正在向 Codex 要登入代碼…/, 'the waiting line: ' + d.text);
    assert.strictEqual(d.opens, null, 'nothing about a page that opens by itself while Codex\'s code is awaited');
    assert.doesNotMatch(d.text, /GitHub|Copilot/, 'none of Copilot\'s words while waiting: ' + d.text);
    assert.strictEqual(d.code, '');
    st.xhold = false;
    await p.waitForSelector('[data-cxcode]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.head, '登入 Codex');
    assert.deepStrictEqual(d.link, { text: '打開登入頁', href: XLINK, target: '_blank', rel: 'noopener noreferrer', shown: true });
    assert.strictEqual(d.code, XCODE);
    assert.match(d.text, /在這台電腦或手機打開登入頁，用要給 Codex 用的 ChatGPT 帳號登入，再輸入下面這組代碼。代碼 15 分鐘內有效，輸入完這裡會自動完成。/, 'what Codex\'s panel said before: ' + d.text);
    assert.strictEqual(d.opens, null, 'nothing about a page that opens by itself: Codex opens none');
    assert.strictEqual(d.orElse, null);
    assert.doesNotMatch(d.text, /GitHub|Copilot|複製起來/, 'none of Copilot\'s words: ' + d.text);
    assert.deepStrictEqual(d.buttons, ['複製代碼', '取消']);
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.deepStrictEqual(st.seen.map((x) => x[0]), ['xstart'], 'it was Codex\'s sign-in that was started');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});

test('a board from before the Copilot sign-in (it does not name copilot in signIns): the page offers none of it', async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { cpIn: false, n: 0, cp: null, seen: [], forgot: [], answer: null };
  const o = await open('chromium', { w: 1300 }, st);
  if (!o) return t.skip('no chromium here');
  const { p, errs } = o;
  try {
    // (what such a board sends: no signIns, and nothing said about Copilot being signed in)
    await p.route('**/api/accounts*', async (route) => { const r = await route.fetch(); let j = null; try { j = await r.json(); } catch (e) {} if (!j) return route.fulfill({ response: r }); delete j.signIns; for (const k of ['queue', 'sources']) for (const i of j[k] || []) if (i.provider === 'copilot') { i.who = null; i.status = '已安裝，額度未知'; i.usable = true; } return route.fulfill({ response: r, json: j }); });
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); });
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.locator('button:text("加入帳號")').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-addkind="copilot"]', { state: 'attached', timeout: 8000 });
    await p.locator('[data-addkind="copilot"]').first().evaluate((x) => x.click());
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
    await p.waitForTimeout(2600);   // (longer than the page waits before looking again at a CLI that has not said)
    const rows = await addRows(p);
    assert.ok(rows.length >= 2, JSON.stringify(rows.map((r) => r.name)));
    for (const r of rows) {
      assert.strictEqual(r.waiting, false, 'that board never says whether Copilot is signed in: not waited for');
      assert.deepStrictEqual(r.buttons.map((b) => b.text), ['加入佇列'], r.name + ': added the way that board knows');
    }
    assert.strictEqual(await p.locator('[data-loginadd], [data-cplogin]').count(), 0, 'no Copilot sign-in is offered');
    assert.deepStrictEqual(st.seen, [], 'no sign-in was started');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});
