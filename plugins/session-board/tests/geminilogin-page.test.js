'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/geminilogin-page.test.js
// Adding a Gemini or Codex plan from 設定 →「帳號」 as the reader meets it (asked 2026-12-26: "I added the account - why
// was I not asked to sign in?", then "adding an account is to make me sign in"). The page is opened in a real browser -
// headless, no window - over a made-up home; the two CLIs and Google are stood in for (no program is started, nothing
// leaves this computer). What is read is what the page drew: a plan that is not signed in has 登入並加入 and no 加入佇列;
// while its CLI has not said yet, neither; a sign-in cancelled adds nothing; the link is Google's; the code pasted
// reaches the board; an account that needs a Google Cloud project gets the field for it, a wrong ID is said and starts
// nothing; signed in, the plan is in the queue without another press and its line says so; signed in already, 加入佇列
// is there as before. Nothing runs out of the window, the buttons have a colour.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-gmpage-');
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
const { whyNot } = require(SB + '/lib/geminilogin');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no program is started in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [], procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const URL_OF = (n) => 'https://accounts.google.com/o/oauth2/v2/auth?made_up=' + n;
const ROW = 'Gemini · Code Assist';
const CX_CODE = 'AB12-CD3EF';

// The two CLIs and Google, stood in for. st.gmIn / st.cxIn: what each CLI answers when asked whether it is signed in
// (null: it has not said yet). Gemini: the first code pasted meets an account that needs a Google Cloud project
// (Gemini's own words, put through the board's own wording), the next one is taken. Codex: st.cxEnd() is its CLI
// finishing the sign-in. Each tells the board the way the real ones do (onSignedIn, set by server.js).
// Google's sentence for an account it will not serve, whole (measured 2026-12-27, Gemini CLI 0.74.1); what the board says
// for it; and what the panel says, with the link, of who can sign in here
const GOOGLE = 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n\nIf you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/docs/get-started/authentication/#set-gcp';
const REF = 'Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。個人的 Google 帳號（免費、Google AI Pro、Ultra）：Google 已經不讓個人登入 Gemini CLI，要個人改用另一套產品 Antigravity，看板也接得上：關掉這裡，在「＋ 加入帳號」改加「Antigravity」方案，用同一個 Google 帳號登入；要繼續用 Gemini CLI 就改加「Gemini · API key」方案（用付費的 Gemini API 金鑰）。公司或學校的帳號（要有 Gemini Code Assist 授權）：要指定 Google Cloud 專案，在下面填專案 ID（已經填了就確認有沒有填對），再按「用這個專案再登入」。要換另一個 Google 帳號登入，看板目前還做不到：Gemini 會沿用這台電腦上次登入的那個帳號。';
const WHO = '這裡要用公司或學校的 Google 帳號，而且要有 Gemini Code Assist 授權。個人的 Google 帳號（免費、Google AI Pro、Ultra）Google 已經不讓登入 Gemini CLI，登入完會被拒絕；個人改加「Antigravity」方案（用 Google 帳號登入），或「Gemini · API key」方案。登入後要換另一個 Google 帳號，看板目前還做不到，先確認用的是對的帳號。';
function stand(st) {
  const is = (v) => (v === null ? null : { loggedIn: v, kind: '', email: '', plan: '' });
  const view = (j) => (j ? { id: j.id, provider: 'gemini', state: j.state, url: j.url, note: '', error: j.error, kind: j.kind } : null);
  const gmLogin = {
    // (starting, with no link yet, as the real CLI is for its first seconds - longer than the page's first look takes to come)
    start() { st.seen.push(['start']); st.cur = { id: 'g' + (++st.n), state: 'starting', url: '', error: '', kind: '', at: Date.now() }; return { ok: true, job: view(st.cur) }; },
    view(id) { const j = st.cur && st.cur.id === id ? st.cur : null; if (j && j.state === 'starting' && Date.now() - j.at >= 1500) { j.state = 'waiting'; j.url = URL_OF(st.n); } if (j && j.state === 'checking') { j.state = 'done'; st.gmIn = true; gmLogin.onSignedIn(j.id); } return view(j); },
    code(id, code) {
      const j = st.cur && st.cur.id === id ? st.cur : null;
      if (!j || j.state !== 'waiting') return { ok: false, error: '這個登入已經結束，請重新按登入' };
      st.seen.push(['code', id, code]);
      // (st.refuse: Google's own sentence for an account it will not serve, as the CLI hands it back)
      if (st.refuse) { const w = whyNot(GOOGLE); j.state = 'failed'; j.error = w.text; j.kind = w.kind; }
      else if (!st.needsProjectSaid) { st.needsProjectSaid = true; const w = whyNot('This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.'); j.state = 'failed'; j.error = w.text; j.kind = w.kind; }
      else j.state = 'checking';
      return { ok: true, job: view(j) };
    },
    cancel(id) { const j = st.cur && st.cur.id === id ? st.cur : null; if (!j) return { ok: false, error: '沒有這個登入' }; st.seen.push(['cancel', id]); j.state = 'cancelled'; return { ok: true, job: view(j) }; },
    active() { return st.cur && (st.cur.state === 'starting' || st.cur.state === 'waiting' || st.cur.state === 'checking') ? st.cur : null; },
  };
  const cxView = (j) => (j ? { id: j.id, provider: 'codex', state: j.state, url: 'https://auth.openai.com/codex/device', code: CX_CODE, error: '' } : null);
  const cxLogin = {
    start() { st.cxSeen.push(['start']); st.cx = { id: 'c' + (++st.cn), state: 'waiting' }; return { ok: true, job: cxView(st.cx) }; },
    view(id) { return cxView(st.cx && st.cx.id === id ? st.cx : null); },
    cancel(id) { const j = st.cx && st.cx.id === id ? st.cx : null; if (!j) return { ok: false, error: '沒有這個登入' }; st.cxSeen.push(['cancel', id]); j.state = 'cancelled'; return { ok: true, job: cxView(j) }; },
    active() { return st.cx && st.cx.state === 'waiting' ? st.cx : null; },
  };
  st.cxEnd = () => { st.cx.state = 'done'; st.cxIn = true; cxLogin.onSignedIn(st.cx.id); };
  // (st.slow: asked again - 重新檢查, a project changed - a CLI has no answer for that long, as the real ones have none for seconds)
  const held = (k) => !!(st.hold && st.hold[k] > Date.now());
  // (st.gmNeeds: Google signed in, a Google Cloud project still wanted; st.gmRefused: Google will not serve the account)
  const gm = () => (held('gemini') ? null : st.gmRefused ? Object.assign(is(false), { needs: 'refused', why: REF }) : st.gmNeeds ? Object.assign(is(false), { needs: 'project', why: 'made-up' }) : is(st.gmIn));
  const who = { claude: () => null, codex: () => (held('codex') ? null : is(st.cxIn)), gemini: gm, geminiKept: gm, geminiAnswer: async () => is(st.gmIn), settle: () => Promise.resolve(),
    forget: (k) => { st.forgot.push(k); if (st.slow) st.hold[k] = Date.now() + st.slow; }, forgetClaude() {} };
  return { gmLogin, cxLogin, who };
}

async function open(kind, view, st) {
  let b;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return null;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const { gmLogin, cxLogin, who } = stand(st);
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, who, gmLogin, cxLogin, geminiBin: () => '/made-up/gemini', codexBin: () => '/made-up/codex', copilotBin: () => '',
    remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
  const close = async () => { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); };
  return { p, errs, port, close };
}

// what the sign-in panel draws, read off the page: its words, its link, its fields, and whether anything of it is cut off
const panel = (p) => p.evaluate(() => {
  const live = document.querySelector('.acct-login'), area = live && live.parentElement;
  if (!area) return null;
  const w = document.documentElement.clientWidth;
  const shown = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const a = area.querySelector('[data-gmurl]'), code = area.querySelector('[data-gmcode]'), proj = area.querySelector('[data-gmproject]'), again = area.querySelector('[data-gmagain]'), note = area.querySelector('[data-addnote]'), cx = area.querySelector('[data-cxcode]');
  const btns = [...area.querySelectorAll('button:not(.help-more)')];   // (.help-more: the 更多 of a hint that is cut, hidden otherwise)
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  return {
    head: (area.querySelector('h3') || {}).textContent || '', text: area.textContent, shown: shown(live),
    link: a ? { text: a.textContent, href: a.href, target: a.target, rel: a.rel, shown: shown(a) } : null,
    code: code ? { shown: shown(code), label: code.getAttribute('aria-label'), value: code.value } : null,
    project: proj ? { shown: shown(proj), value: proj.value, label: proj.getAttribute('aria-label') } : null,
    again: again ? again.textContent : '',
    note: note && shown(note) ? note.textContent : '', noteFolds: !!(note && (note.classList.contains('hint') || note.querySelector('.help-more'))),
    cxCode: cx && shown(cx) ? cx.textContent : '',
    // who can sign in here, and the reason a sign-in failed: their words, drawn, and whether they could be folded away
    who: (() => { const k = area.querySelector('[data-gmwho]'); return k ? { text: k.textContent, shown: shown(k), folds: k.classList.contains('hint') || !!k.dataset.fold || k.classList.contains('help-fold') } : null; })(),
    warn: (() => { const k = area.querySelector('.banner.warn'); return k && shown(k) ? { text: k.textContent, folds: !!k.dataset.fold || k.classList.contains('help-fold') } : null; })(),
    sw: (() => { const k = area.querySelector('[data-gmswitch]'); return k ? { text: k.textContent, shown: shown(k), folds: k.classList.contains('hint') || !!k.querySelector('.help-more') } : null; })(),
    buttons: btns.map((x) => x.textContent),
    plain: btns.filter((x) => getComputedStyle(x).backgroundColor === bgOf(x) || getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)').map((x) => x.textContent),
    over: [...area.querySelectorAll('*')].filter((x) => shown(x) && x.getBoundingClientRect().right > w + 1).map((x) => x.tagName + '.' + x.className + ' ' + x.textContent.slice(0, 30)).slice(0, 5),
    mics: area.querySelectorAll('.fmic, [data-mic]').length,
    wide: document.documentElement.scrollWidth - w,
  };
});
// the rows of the add list as drawn: each plan's words and the buttons on it (with whether each has a colour of its own, and fits)
// (.help-more is the 更多 that unfolds a long hint - hidden unless the hint is cut - not a way to add anything)
const addRows = (p) => p.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  const h = [...document.querySelectorAll('h3')].find((x) => /^加入 .+ 的方案$/.test(x.textContent)), area = h && h.parentElement;   // (the add list only: other parts of the settings have rows of their own)
  return (area ? [...area.querySelectorAll('.auth-row')] : []).filter((r) => r.getBoundingClientRect().width > 0).map((r) => ({
    name: (r.querySelector('.ar-x') || {}).textContent || '', text: r.textContent,
    buttons: [...r.querySelectorAll('button:not(.help-more)')].map((b) => ({ text: b.textContent, label: b.getAttribute('aria-label'), off: b.disabled, plain: getComputedStyle(b).backgroundColor === bgOf(b) || getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)', over: b.getBoundingClientRect().right > w + 1 })),
    waiting: !!r.querySelector('[data-whowait]'),
    unknown: !!r.querySelector('[data-whounknown]'),
    // how an API key is handed to the CLI: there, and never folded behind 更多
    keyhow: (() => { const k = r.querySelector('[data-keyhow]'); return k ? { text: k.textContent, shown: k.getBoundingClientRect().height > 0, folds: k.classList.contains('hint') || !!k.querySelector('.help-more') } : null; })(),
    wide: r.scrollWidth - r.clientWidth,
  }));
});
// a line of the queue: its words and whether 登入 is on it
const queueRow = (p, provider) => p.evaluate((pv) => {
  const b = document.querySelector('button[data-qact="up"][data-qid^="' + pv + ':"]'), row = b && b.parentElement;
  if (!row) return null;
  const go = row.querySelector('[data-gmlogin], [data-cxlogin]');
  return { text: row.textContent, go: go ? { text: go.textContent, off: go.disabled, label: go.getAttribute('aria-label') } : null };
}, provider);

for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('adding a Gemini / Codex plan is signing it in: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { gmIn: null, cxIn: false, n: 0, cn: 0, cur: null, cx: null, seen: [], cxSeen: [], forgot: [], needsProjectSaid: false };
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  const press = (sel) => p.locator(sel).first().evaluate((x) => x.click());
  const pressText = (text) => p.evaluate((tx) => { const b = [...document.querySelectorAll('.acct-login ~ .pathrow button, .acct-login button, .acct-add button')].find((x) => x.textContent === tx) || [...document.querySelectorAll('button')].find((x) => x.textContent === tx && x.closest('.acct-login, .pathrow')); if (!b) throw new Error('no button ' + tx); b.click(); }, text);
  const type = (sel, text) => p.locator(sel).first().evaluate((x, v) => { x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); }, text);
  const queueIds = () => p.evaluate(async () => (await api('/api/accounts')).data.queue.map((i) => i.id));
  const said = (re) => p.waitForFunction((src) => new RegExp(src).test(document.body.textContent), re.source, { timeout: 15000 });
  const pick = async (k) => {
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="' + k + '"]', { state: 'attached', timeout: 8000 });
    await press('[data-addkind="' + k + '"]');
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
  };
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    // (the made-up home is the same for every run of this file: the queue and the project kept start as new)
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); await api('/api/config', { geminiProject: '' }); });
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /加入帳號/.test(x.textContent)); b.scrollIntoView(); });

    // ── Gemini has not said yet whether it is signed in (its CLI takes seconds): it is being asked - no button to add it by ──
    await pick('gemini');
    let rows = await addRows(p);
    let row = rows.find((r) => r.name === ROW);
    assert.ok(row, 'the plan is listed: ' + JSON.stringify(rows.map((r) => r.name)));
    assert.ok(row.waiting && /正在確認 Gemini 有沒有登入/.test(row.text), 'said to be asking: ' + row.text);
    assert.deepStrictEqual(row.buttons, [], 'neither 加入佇列 nor 登入並加入 until it is known');
    // ── it says it is signed out: the page finds out by itself, and the only way in is 登入並加入 ──
    st.gmIn = false;
    await p.waitForSelector('[data-loginadd="gemini"]', { state: 'attached', timeout: 12000 });
    rows = await addRows(p);
    assert.ok(rows.length >= 2, 'both Gemini plans are listed');
    for (const r of rows) {
      assert.match(r.text, /Gemini 還沒登入/, 'said on the row: ' + r.text);
      if (/API key$/.test(r.name)) { assert.deepStrictEqual(r.buttons.map((b) => b.text), ['重新檢查'], 'an API key is not Google\'s sign-in: ' + r.name); continue; }   // (its own test below)
      // (重新檢查 beside it: a sign-in made in a terminal is found without going through the board's own)
      assert.deepStrictEqual(r.buttons, [
        { text: '重新檢查', label: '重新檢查登入了沒：' + r.name, off: false, plain: false, over: false },
        { text: '登入並加入', label: '登入並加入：' + r.name, off: false, plain: false, over: false }], 'the two, each with a colour, inside the window: ' + r.name);
      assert.ok(r.wide <= 1, 'two buttons and the row is not wider than its box: ' + r.wide);
    }
    assert.strictEqual(await p.locator('button[aria-label^="加入佇列："]').count(), 0, 'no 加入佇列 for a plan that is not signed in');

    // ── 登入並加入: Google's link is drawn, and what will be added is said; nothing is in the queue yet ──
    await press('button[aria-label="登入並加入：' + ROW + '"]');
    await p.waitForSelector('[data-gmurl]', { state: 'attached', timeout: 8000 });
    let d = await panel(p);
    assert.strictEqual(d.head, '登入 Gemini');
    assert.deepStrictEqual(d.link, { text: '打開 Google 登入頁', href: URL_OF(1), target: '_blank', rel: 'noopener noreferrer', shown: true }, 'the link is the one Gemini gave, opened in its own tab');
    assert.match(d.text, /登入完，頁面會給一段代碼，貼到下面送出/, 'what to do is said: ' + d.text);
    assert.strictEqual(d.note, '登入成功後，「' + ROW + '」會自動加入接力佇列；取消或沒登入成功就不會加入。');
    assert.strictEqual(d.noteFolds, false, 'what the sign-in leads to is plain text: never folded behind 更多');
    // what it changes in the user's own Gemini is said before the code is sent (the CLI writes the Google sign-in into its settings)
    assert.ok(d.sw && d.sw.shown && !d.sw.folds, 'said, and never folded: ' + JSON.stringify(d.sw));
    assert.match(d.sw.text, /登入完成後，這台電腦的 Gemini CLI 會改用這個 Google 帳號（原本設成用 API key 或 Vertex 的話，會被換成 Google 帳號登入）/);
    // who can sign in here is said with the link, before the trip to Google is made
    assert.deepStrictEqual(d.who, { text: WHO, shown: true, folds: false }, 'said with the link, in plain text');
    assert.ok(d.code && d.code.shown && d.code.label === 'Google 頁面給的代碼', 'a field for the code');
    assert.deepStrictEqual(d.buttons, ['送出代碼', '取消']);
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.strictEqual(d.mics, 0, 'a code is pasted, not spoken: no microphone on it');
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'not in the queue while the sign-in waits');
    // ── 取消: the board is told, it is said that nothing was added, and nothing was ──
    await pressText('取消');
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    await said(/已取消，沒有加入「Gemini · Code Assist」/);
    assert.deepStrictEqual(st.seen, [['start'], ['cancel', 'g1']]);
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'cancelled: not added');
    assert.strictEqual(await queueRow(p, 'gemini'), null, 'and no Gemini line was drawn');

    // ── again; nothing pasted: said, nothing sent; the code pasted reaches the board as it is ──
    await pick('gemini');
    await p.waitForSelector('[data-loginadd="gemini"]', { state: 'attached', timeout: 12000 });
    await press('button[aria-label="登入並加入：' + ROW + '"]');
    await p.waitForSelector('[data-gmurl]', { state: 'attached', timeout: 8000 });
    assert.strictEqual((await panel(p)).link.href, URL_OF(2));
    await pressText('送出代碼');
    await said(/先把 Google 頁面給的代碼貼上/);
    assert.strictEqual(st.seen.length, 3);
    await type('[data-gmcode]', '4/0Amade-up_code');
    await pressText('送出代碼');
    // ── this account needs a Google Cloud project: why is said, the field for it is there, and nothing was added ──
    await p.waitForSelector('[data-gmproject]', { state: 'attached', timeout: 8000 });
    assert.deepStrictEqual(st.seen[3], ['code', 'g2', '4/0Amade-up_code']);
    d = await panel(p);
    assert.match(d.text, /要另外指定 Google Cloud 專案才能用 Gemini/, d.text);
    // (a second visit to Google is neither promised nor ruled out: the CLI throws the kept sign-in away when its settings name another way in)
    assert.match(d.text, /在下面填專案 ID，再按一次登入。剛才在 Google 登入的多半還留著，不用再登入一次；如果又出現登入連結，就照著再做一次/, d.text);
    assert.doesNotMatch(d.text, /就會完成，不用再去 Google 登入一次/, d.text);
    assert.ok(d.project && d.project.shown && d.project.value === '' && d.project.label === 'Google Cloud 專案 ID');
    assert.strictEqual(d.again, '用這個專案再登入');
    assert.match(d.text, /專案 ID 在 Google Cloud 主控台首頁的「專案資訊」/, 'where the ID is found is said');
    assert.doesNotMatch(d.text, /個人的付費方案通常不用填/, 'a personal account is not told it can sign in');
    assert.deepStrictEqual(d.plain, []); assert.deepStrictEqual(d.over, []); assert.ok(d.wide <= 1, 'not wider than the window: ' + d.wide);
    assert.strictEqual(d.mics, 0);
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'the sign-in did not go through: not added');
    // a project number is not an ID: said, no sign-in started, nothing kept
    await type('[data-gmproject]', '123456789012');
    await press('[data-gmagain]');
    await p.waitForFunction(() => /Google Cloud 專案 ID 的格式不對/.test((document.querySelector('.acct-login') || {}).textContent || ''), null, { timeout: 8000 });
    assert.strictEqual(st.seen.length, 4, 'no sign-in started with a wrong ID');
    assert.strictEqual(await p.evaluate(async () => (await api('/api/accounts')).data.geminiProject), '', 'and it is not kept');
    assert.ok((await panel(p)).project, 'the field is still there to put it right');
    // the ID: kept, and the sign-in starts again with it - still the one that adds the plan
    await type('[data-gmproject]', 'my-team-123');
    await press('[data-gmagain]');
    await p.waitForFunction((u) => { const a = document.querySelector('[data-gmurl]'); return !!a && a.href === u; }, URL_OF(3), { timeout: 8000 });
    assert.deepStrictEqual(st.seen[4], ['start']);
    assert.deepStrictEqual(st.forgot, ['gemini'], 'the project changed: whether it is signed in is asked again');
    d = await panel(p);
    assert.match(d.text, /會用的 Google Cloud 專案：my-team-123/, d.text);
    assert.match(d.note, /「Gemini · Code Assist」會自動加入接力佇列/, 'the second try still says what it will add');
    assert.strictEqual(await p.evaluate(async () => (await api('/api/accounts')).data.geminiProject), 'my-team-123');

    // ── the code taken: the plan is in the queue without another press, said so, and its line says 已登入 with no 登入 on it ──
    await type('[data-gmcode]', '4/0Asecond_code');
    await pressText('送出代碼');
    await said(/已登入，並加入「Gemini · Code Assist」，排在接力佇列最後/);
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    assert.deepStrictEqual(st.seen[5], ['code', 'g3', '4/0Asecond_code']);
    assert.deepStrictEqual(await queueIds(), ['claude:default', 'gemini:code-assist'], 'added by the board, at the end');
    await p.waitForFunction(() => !!document.querySelector('button[data-qact="up"][data-qid^="gemini:"]'), null, { timeout: 8000 });
    let q = await queueRow(p, 'gemini');
    assert.match(q.text, /已登入/, q.text); assert.doesNotMatch(q.text, /還沒登入|未登入/, q.text);
    assert.strictEqual(q.go, null, 'signed in: no 登入 on the line');
    assert.strictEqual(st.seen.length, 6);

    // ── signed in already: the other Gemini plan has 加入佇列, as before, and no sign-in is started for it ──
    await pick('gemini');
    rows = await addRows(p);
    assert.strictEqual(rows.length, 1, 'the plan in the queue is not offered again');
    assert.deepStrictEqual(rows[0].buttons.map((b) => [b.text, b.plain, b.over]), [['加入佇列', false, false]], rows[0].text);
    await press('button[aria-label="加入佇列：' + rows[0].name + '"]');
    await said(new RegExp('已加入「' + rows[0].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '」，排在接力佇列最後'));
    assert.strictEqual((await queueIds()).length, 3);
    assert.strictEqual(st.seen.length, 6, 'no sign-in asked for');

    // ── Codex the same: signed out, 登入並加入 only; its code is shown; when its CLI says the sign-in went through, the plan is in the queue ──
    await pick('codex');
    await p.waitForSelector('[data-loginadd="codex"]', { state: 'attached', timeout: 12000 });
    rows = await addRows(p);
    assert.ok(rows.length >= 1);
    for (const r of rows) {
      assert.match(r.text, /Codex 還沒登入/, r.text);
      if (/API key$/.test(r.name)) {
        assert.deepStrictEqual(r.buttons.map((b) => b.text), ['重新檢查'], r.name);
        assert.ok(r.keyhow && r.keyhow.shown && !r.keyhow.folds && /不經過 ChatGPT 登入，看板也不經手金鑰/.test(r.keyhow.text) && /codex login --with-api-key 登入（金鑰由它讀取）。弄好後按「重新檢查」。$/.test(r.keyhow.text), JSON.stringify(r.keyhow));
        continue;
      }
      assert.deepStrictEqual(r.buttons.map((b) => [b.text, b.off, b.plain, b.over]), [['重新檢查', false, false, false], ['登入並加入', false, false, false]], r.name);
      assert.ok(r.wide <= 1, 'not wider than its box: ' + r.wide);
    }
    const cxRow = rows.find((r) => !/API key$/.test(r.name)).name;
    await press('button[aria-label="登入並加入：' + cxRow + '"]');
    await p.waitForSelector('[data-cxcode]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.head, '登入 Codex');
    assert.strictEqual(d.cxCode, CX_CODE, 'the code to type is shown');
    assert.strictEqual(d.note, '登入成功後，「' + cxRow + '」會自動加入接力佇列；取消或沒登入成功就不會加入。');
    assert.deepStrictEqual(d.plain, []); assert.deepStrictEqual(d.over, []); assert.ok(d.wide <= 1, 'not wider than the window: ' + d.wide);
    assert.ok(!(await queueIds()).some((x) => x.startsWith('codex:')), 'not in the queue while the sign-in waits');
    st.cxEnd();
    await said(new RegExp('已登入，並加入「' + cxRow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '」，排在接力佇列最後'));
    const ids = await queueIds();
    assert.ok(ids.length === 4 && ids[3].startsWith('codex:'), JSON.stringify(ids));
    await p.waitForFunction(() => !!document.querySelector('button[data-qact="up"][data-qid^="codex:"]'), null, { timeout: 8000 });
    q = await queueRow(p, 'codex');
    assert.doesNotMatch(q.text, /還沒登入|未登入/, q.text);
    assert.strictEqual(q.go, null);
    assert.deepStrictEqual(st.cxSeen, [['start']]);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});

// An account Google will not serve in Gemini CLI: it says so at the end of the sign-in, in one sentence of its own for
// two accounts - a personal one (shut out since 2026-06-18) and a company one with no Google Cloud project (asked
// 2026-12-27, with that sentence cut at 200 characters on the page: "他寫這個是什麼意思"). The page says why for both,
// whole, in the reader's words, with the field for the project; it does not offer signing in again with another
// account (Gemini keeps the refused sign-in: measured); nothing is added.
for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('Google will not serve this account: the page says why for both kinds of account and gives the field for the project, ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { gmIn: false, cxIn: false, n: 0, cn: 0, cur: null, cx: null, seen: [], cxSeen: [], forgot: [], needsProjectSaid: false, refuse: true };
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); await api('/api/config', { geminiProject: '' }); });
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.locator('button:text("加入帳號")').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-addkind="gemini"]', { state: 'attached', timeout: 8000 });
    await p.locator('[data-addkind="gemini"]').first().evaluate((x) => x.click());
    await p.waitForSelector('button[aria-label="登入並加入：' + ROW + '"]', { state: 'attached', timeout: 12000 });
    await p.locator('button[aria-label="登入並加入：' + ROW + '"]').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-gmcode]', { state: 'attached', timeout: 8000 });
    await p.locator('[data-gmcode]').first().evaluate((x) => { x.value = '4/0Amade-up_code'; x.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === '送出代碼'); b.click(); });
    await p.waitForSelector('.acct-login .banner.warn', { state: 'attached', timeout: 8000 });
    const d = await panel(p);
    // (the whole text equal: nothing of it is cut; a banner is never folded)
    assert.deepStrictEqual(d.warn, { text: '⚠ ' + REF, folds: false }, 'why, for both kinds of account: whole, not folded');
    assert.doesNotMatch(d.text, /This client|no longer supported|If you are using|GOOGLE_CLOUD_PROJECT/, 'none of Google\'s sentence: ' + d.text);
    // the company account's way on is there to take: the field, and the button that signs in with it
    assert.ok(d.project && d.project.shown && d.project.value === '' && d.project.label === 'Google Cloud 專案 ID', JSON.stringify(d.project));
    assert.strictEqual(d.again, '用這個專案再登入');
    // ...and nothing on the panel tells a personal account otherwise, or offers what cannot be done
    assert.match(d.text, /個人的 Google 帳號填了也沒有用：Google 已經不讓個人登入 Gemini CLI。/, d.text);
    assert.doesNotMatch(d.text, /個人的付費方案通常不用填|再試一次/, d.text);
    assert.deepStrictEqual(d.buttons.filter((x) => x !== '用這個專案再登入'), ['關閉'], JSON.stringify(d.buttons));
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.deepStrictEqual(await p.evaluate(async () => (await api('/api/accounts')).data.queue.map((i) => i.id)), ['claude:default'], 'refused: not added');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});

// The page is the newest on disk; the board still running may be one from before the Gemini sign-in (it is restarted by
// hand). That board would take a Gemini sign-in for a Claude one, so none is offered: Gemini's plans are added the way it knows.
test('a board from before the Gemini sign-in (it sends no geminiProject): the page offers none of it', async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { gmIn: null, cxIn: true, n: 0, cn: 0, cur: null, cx: null, seen: [], cxSeen: [], forgot: [], needsProjectSaid: false };
  const o = await open('chromium', { w: 1300 }, st);
  if (!o) return t.skip('no chromium here');
  const { p, errs } = o;
  try {
    await p.route('**/api/accounts*', async (route) => { const r = await route.fetch(); let j = null; try { j = await r.json(); } catch (e) {} if (!j) return route.fulfill({ response: r }); delete j.geminiProject; return route.fulfill({ response: r, json: j }); });
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); });
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.locator('button:text("加入帳號")').first().evaluate((x) => x.click());
    await p.waitForSelector('[data-addkind="gemini"]', { state: 'attached', timeout: 8000 });
    await p.locator('[data-addkind="gemini"]').first().evaluate((x) => x.click());
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
    const rows = await addRows(p);
    assert.ok(rows.length >= 2, JSON.stringify(rows.map((r) => r.name)));
    for (const r of rows) {
      assert.strictEqual(r.waiting, false, 'that board never says whether Gemini is signed in: not waited for');
      assert.deepStrictEqual(r.buttons.map((b) => b.text), ['加入佇列'], r.name + ': added the way that board knows');
    }
    assert.strictEqual(await p.locator('[data-loginadd], [data-gmlogin]').count(), 0, 'no Gemini sign-in is offered');
    await p.locator('button[aria-label="加入佇列：' + ROW + '"]').first().evaluate((x) => x.click());
    await p.waitForFunction(() => !!document.querySelector('button[data-qact="up"][data-qid^="gemini:"]'), null, { timeout: 8000 });
    await p.waitForTimeout(2600);   // (longer than the page waits before looking again at a CLI that has not said)
    assert.strictEqual((await queueRow(p, 'gemini')).go, null, 'nor on its line of the queue');
    assert.deepStrictEqual(st.seen, [], 'no sign-in was started');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await o.close(); }
});

// review 2026-12-26, read off the page as the reader meets it:
//  - an API key plan is not signed in by the Google / ChatGPT sign-in (登入並加入 on it was another way in than the plan
//    names): its row says how the key is handed to the CLI - plain text, never folded - and has 重新檢查; signed in, 加入佇列
//  - 重新檢查 asks the CLI again now, and what came of it is said
//  - a CLI that gives no answer does not leave the row with a sign-in as the only way: 重新檢查 is beside 登入並加入, and why is said
//  - the look the page takes by itself meanwhile does not take the focus from the button that has it
//  - the switch list: a Gemini known to be signed out cannot be switched to (as a Codex could not already)
for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('an API key plan, a CLI that gives no answer, and a signed-out Gemini in the switch list: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = { gmIn: false, cxIn: null, n: 0, cn: 0, cur: null, cx: null, seen: [], cxSeen: [], forgot: [], needsProjectSaid: false, hold: {}, slow: 0 };
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  const press = (sel) => p.locator(sel).first().evaluate((x) => x.click());
  const toast = (re) => p.waitForFunction((src) => { const x = document.getElementById('said'); return !!x && /\bon\b/.test(x.className) && new RegExp(src).test(x.textContent); }, re.source, { timeout: 15000 });
  const pick = async (k) => {
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="' + k + '"]', { state: 'attached', timeout: 8000 });
    await press('[data-addkind="' + k + '"]');
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
  };
  const back = async () => { await p.evaluate(() => { const h = [...document.querySelectorAll('h3')].find((x) => /^加入 .+ 的方案$/.test(x.textContent)); [...h.parentElement.querySelectorAll('button')].find((x) => x.textContent === '返回').click(); }); await p.waitForSelector('[data-addkind="codex"]', { state: 'attached', timeout: 8000 }); await p.evaluate(() => { [...document.querySelectorAll('.pathrow button')].find((x) => x.textContent === '取消').click(); }); };
  const KEY = 'Gemini · API key';
  // every look the account settings take says that it is theirs (?who=1): only then does the board start Gemini's CLI to ask
  const gets = []; p.on('request', (r) => { if (r.method() === 'GET' && /\/api\/accounts(\?|$)/.test(r.url())) gets.push(new URL(r.url()).search); });
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); await api('/api/config', { geminiProject: '' }); });
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /加入帳號/.test(x.textContent)); b.scrollIntoView(); });

    // ── Gemini · API key, not signed in: how the key gets to the CLI is said, 重新檢查 is the button, no Google sign-in ──
    await pick('gemini');
    await p.waitForSelector('[data-loginadd="gemini"]', { state: 'attached', timeout: 12000 });
    let rows = await addRows(p);
    let key = rows.find((r) => r.name === KEY);
    assert.ok(key, JSON.stringify(rows.map((r) => r.name)));
    assert.deepStrictEqual(key.buttons, [{ text: '重新檢查', label: '重新檢查登入了沒：' + KEY, off: false, plain: false, over: false }], 'one button, with a colour, inside the window');
    assert.ok(key.keyhow && key.keyhow.shown && !key.keyhow.folds, 'what to do is plain text, never folded: ' + JSON.stringify(key.keyhow));
    assert.match(key.keyhow.text, /不經過 Google 帳號登入，看板也不經手金鑰/);
    // (measured with the real CLI 0.74.1, a made-up home and key: an env var and ~/.env are seen from the home folder;
    // ~/.gemini/.env alone and a project's .env are not - only what was seen to work is said to)
    assert.match(key.keyhow.text, /使用者資料夾（家目錄）的 \.env 檔加一行 GEMINI_API_KEY=你的金鑰/);
    assert.match(key.keyhow.text, /或設成環境變數 GEMINI_API_KEY，設完要把看板和開它的程式（例如 Claude Code）都關掉重開/);
    assert.match(key.keyhow.text, /只寫在某個專案資料夾 \.env 裡的金鑰，看板看不到：它是在家目錄問 Gemini 的/);
    assert.match(key.keyhow.text, /弄好後按「重新檢查」/);
    assert.doesNotMatch(key.keyhow.text, /\.gemini/, '~/.gemini/.env alone was not seen: not said to work');
    assert.ok(key.wide <= 1, 'the row is not wider than its box: ' + key.wide);
    assert.deepStrictEqual(rows.find((r) => r.name === ROW).buttons.map((b) => b.text), ['重新檢查', '登入並加入'], 'the Google sign-in is on the plan that is one');
    assert.strictEqual(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, true, 'the page is not wider than the window');
    // Google signed in, a Google Cloud project still wanted: 重新檢查 says that, as the row does - which names the button
    // it has (登入並加入 here); the API key plan's row has no sign-in to press and is not told to (review 2026-12-27)
    st.gmNeeds = true;
    // (said as the row pressed says it: on the API key plan's row that is 還沒登入 - review 2026-12-27)
    await press('button[aria-label="重新檢查登入了沒：' + KEY + '"]');
    await toast(/^Gemini 還沒登入$/);
    await p.waitForSelector('button[aria-label="重新檢查登入了沒：' + ROW + '"]:not([disabled])', { state: 'attached', timeout: 8000 });
    await press('button[aria-label="重新檢查登入了沒：' + ROW + '"]');
    await toast(/^Gemini 還不能用：Google 帳號登入了，但還缺 Google Cloud 專案$/);
    await p.waitForSelector('[data-recheck="gemini"]', { state: 'attached', timeout: 8000 });
    const wants = await p.evaluate(([a, b]) => [a, b].map((n) => document.querySelector('button[aria-label="重新檢查登入了沒：' + n + '"]').parentElement.textContent), [ROW, KEY]);
    assert.match(wants[0], /Gemini 還不能用：Google 帳號登入了，但還缺 Google Cloud 專案。按「登入並加入」，照畫面填專案 ID/, wants[0]);
    assert.ok(/Gemini 還沒登入/.test(wants[1]) && !/還不能用|照畫面填專案/.test(wants[1]) && /這個方案用 API key/.test(wants[1]), wants[1]);
    assert.deepStrictEqual((await addRows(p)).map((r) => r.buttons.map((b) => b.text)), [['重新檢查', '登入並加入'], ['重新檢查']]);
    // Google will not serve the account (a personal one, or a company one with no project - it does not say which): not
    // said as "a project is missing", which would send a personal account to fill in an ID that cannot help (review 2026-12-27)
    st.gmNeeds = false; st.gmRefused = true;
    await press('button[aria-label="重新檢查登入了沒：' + KEY + '"]');
    await toast(/^Gemini 還沒登入$/);
    await p.waitForSelector('button[aria-label="重新檢查登入了沒：' + ROW + '"]:not([disabled])', { state: 'attached', timeout: 8000 });
    await press('button[aria-label="重新檢查登入了沒：' + ROW + '"]');
    await toast(/^Gemini 還不能用：Google 沒讓這個帳號登入（個人的 Google 帳號已經不能用；公司或學校的帳號要指定 Google Cloud 專案）$/);
    await p.waitForSelector('[data-recheck="gemini"]', { state: 'attached', timeout: 8000 });
    const refs = await p.evaluate(([a, b]) => [a, b].map((n) => document.querySelector('button[aria-label="重新檢查登入了沒：' + n + '"]').parentElement.textContent), [ROW, KEY]);
    assert.ok(refs[0].includes('Gemini 還不能用：Google 沒讓這個帳號登入（個人的 Google 帳號已經不能用；公司或學校的帳號要指定 Google Cloud 專案）。按「登入並加入」，畫面會寫兩種帳號各自怎麼辦'), refs[0]);
    assert.doesNotMatch(refs[0], /Google 帳號登入了，但還缺 Google Cloud 專案|照畫面填專案 ID|Gemini 還沒登入/, refs[0]);
    assert.ok(/Gemini 還沒登入/.test(refs[1]) && !/還不能用|畫面會寫/.test(refs[1]) && /這個方案用 API key/.test(refs[1]), refs[1]);
    assert.deepStrictEqual((await addRows(p)).map((r) => r.buttons.map((b) => b.text)), [['重新檢查', '登入並加入'], ['重新檢查']]);
    st.gmRefused = false; st.forgot.length = 0;
    // 重新檢查, still not signed in: its CLI is asked again (being asked meanwhile), and what it said is said
    st.slow = 2500;
    await press('button[aria-label="重新檢查登入了沒：' + KEY + '"]');
    await p.waitForSelector('[data-whowait="gemini"]', { state: 'attached', timeout: 8000 });
    assert.deepStrictEqual(st.forgot, ['gemini'], 'the board was told to ask again');
    assert.deepStrictEqual((await addRows(p)).map((r) => r.buttons.length), [0, 0], 'being asked: no button on either plan');
    await toast(/^Gemini 還沒登入$/);
    await p.waitForSelector('[data-recheck="gemini"]', { state: 'attached', timeout: 8000 });
    // the key is there now (the CLI opens a conversation): 重新檢查 finds it, says so, and the row reads 加入佇列
    st.gmIn = true;
    await press('button[aria-label="重新檢查登入了沒：' + KEY + '"]');
    await toast(/^Gemini 已經登入，可以加入佇列了$/);
    await p.waitForSelector('button[aria-label="加入佇列：' + KEY + '"]', { state: 'attached', timeout: 8000 });
    rows = await addRows(p);
    for (const r of rows) assert.deepStrictEqual(r.buttons.map((b) => [b.text, b.plain, b.over]), [['加入佇列', false, false]], r.name);
    assert.strictEqual(rows.find((r) => r.name === KEY).keyhow, null, 'signed in: nothing more to do is said');
    assert.deepStrictEqual(st.seen, [], 'no Google sign-in was ever started for it');
    st.slow = 0;
    await back();

    // ── an answer that comes back while it cannot be drawn - typing began, or a row is dragged, after the look left -
    // is not lost: nothing is drawn over the typing or the drag, and once that is over the page shows it (review 2026-12-27) ──
    {
      let gate = null, heldN = 0;
      const LOOK = /\/api\/accounts\?who=1/;
      await p.route(LOOK, async (route) => { if (gate) { heldN++; await gate.wait; } return route.continue(); });
      const hold = () => { let go; const wait = new Promise((r) => { go = r; }); gate = { wait, go }; heldN = 0; };
      const letGo = () => { const g = gate; gate = null; g.go(); };
      // (the page holds no answer about Codex: the settings read again with its CLI silent)
      const silent = async () => { st.cxIn = null; const n = gets.length; await p.evaluate(() => goPlace('new')); await p.evaluate(() => goPlace('settings')); const t0 = Date.now(); while (gets.length === n && Date.now() - t0 < 15000) await p.waitForTimeout(100); await p.waitForTimeout(500); await p.waitForSelector('button:text("加入帳號")', { state: 'attached', timeout: 8000 }); };
      for (const how of ['typed', 'dragged']) {
        await silent(); hold();
        await pick('codex');
        assert.ok((await addRows(p)).every((r) => r.waiting && r.buttons.length === 0), how + ': being asked');
        { const t0 = Date.now(); while (!heldN && Date.now() - t0 < 10000) await p.waitForTimeout(100); }
        assert.ok(heldN >= 1, how + ': a look is on its way');
        st.cxIn = false;   // what that look will be told: signed out
        if (how === 'typed') await p.evaluate(() => { const i = document.querySelector('input[aria-label="接力提醒門檻"]'); i.dataset.kept = '1'; i.focus(); });
        else await p.evaluate(() => document.documentElement.classList.add('drag-moving'));
        letGo();
        await p.waitForTimeout(1500);
        assert.ok((await addRows(p)).every((r) => r.waiting && r.buttons.length === 0), how + ': the answer is not drawn meanwhile');
        if (how === 'typed') { assert.strictEqual(await p.evaluate(() => document.activeElement.dataset.kept), '1', 'the box being typed in is still that box'); await p.evaluate(() => document.activeElement.blur()); }
        else await p.evaluate(() => document.documentElement.classList.remove('drag-moving'));
        await p.waitForSelector('[data-recheck="codex"]', { state: 'attached', timeout: 10000 });
        const after = await addRows(p);
        assert.ok(after.length >= 2 && after.every((r) => !r.waiting && r.buttons.length && r.buttons[0].text === '重新檢查'), how + ': drawn once it can be: ' + JSON.stringify(after.map((r) => [r.name, r.waiting, r.buttons.map((b) => b.text)])));
        await back();
      }
      await p.unroute(LOOK);
      await silent();
    }
    // ── Codex gives no answer: being asked at first; the focus stays where it is while the page looks again ──
    const cx0 = gets.filter((q) => /[?&]who=1&only=codex$/.test(q)).length;   // (the looks for Codex alone taken before this part - the part above takes some too - are not counted below)
    st.gmIn = null;   // (Gemini's CLI stops answering too from here: what the page holds of it by the time Codex's looks are used up)
    await pick('codex');
    rows = await addRows(p);
    assert.ok(rows.length >= 2 && rows.every((r) => r.waiting && r.buttons.length === 0), 'being asked: ' + JSON.stringify(rows.map((r) => [r.name, r.buttons.length])));
    // while something in the settings is being typed into, or a queue row is being dragged, the page does not look (so it draws nothing over either)
    const g0 = gets.length;
    await p.evaluate(() => document.querySelector('input[aria-label="接力提醒門檻"]').focus());
    await p.waitForTimeout(5000);
    assert.strictEqual(gets.length, g0, 'typed into: no look for five seconds (it looks every two otherwise)');
    await p.evaluate(() => { document.activeElement.blur(); document.documentElement.classList.add('drag-moving'); });
    await p.waitForTimeout(5000);
    assert.strictEqual(gets.length, g0, 'a row being dragged: no look either');
    assert.ok((await addRows(p)).every((r) => r.waiting), 'and the looks were not used up meanwhile: still being asked');
    await p.evaluate(() => document.documentElement.classList.remove('drag-moving'));
    await p.evaluate(() => { const h = [...document.querySelectorAll('h3')].find((x) => /^加入 .+ 的方案$/.test(x.textContent)); [...h.parentElement.querySelectorAll('button')].find((x) => x.textContent === '返回').focus(); });
    assert.strictEqual(await p.evaluate(() => document.activeElement.textContent), '返回');
    // ...and when the looks are used up: said, and 重新檢查 is beside 登入並加入 - a sign-in is not the only way left
    await p.waitForSelector('[data-whounknown="codex"]', { state: 'attached', timeout: 25000 });
    assert.strictEqual(await p.evaluate(() => document.activeElement.textContent), '返回', 'drawn anew several times meanwhile: the button that had the focus has it');
    rows = await addRows(p);
    const plus = rows.find((r) => !/API key$/.test(r.name)), cxKey = rows.find((r) => /API key$/.test(r.name));
    assert.ok(plus.unknown && /問不到 Codex 有沒有登入。已經登入的話按「重新檢查」；還沒有就按「登入並加入」/.test(plus.text), plus.text);
    assert.deepStrictEqual(plus.buttons, [
      { text: '重新檢查', label: '重新檢查登入了沒：' + plus.name, off: false, plain: false, over: false },
      { text: '登入並加入', label: '登入並加入：' + plus.name, off: false, plain: false, over: false }], 'both, each with a colour, inside the window');
    assert.ok(plus.wide <= 1, 'two buttons and the row is still not wider than its box: ' + plus.wide);
    // its API key plan: not known is not signed out, and there is no sign-in to offer - 加入佇列 beside 重新檢查, said why
    assert.deepStrictEqual(cxKey.buttons.map((b) => [b.text, b.off, b.plain, b.over]), [['重新檢查', false, false, false], ['加入佇列', false, false, false]], cxKey.text);
    assert.ok(cxKey.unknown && /問不到 Codex 有沒有登入。金鑰已經交給 Codex 的話可以直接按「加入佇列」；想再確認一次按「重新檢查」/.test(cxKey.text), cxKey.text);
    assert.strictEqual(cxKey.keyhow, null, 'not said to be missing a key it may well have');
    assert.ok(cxKey.wide <= 1, 'not wider than its box: ' + cxKey.wide);
    // with no Gemini row drawn, the looks for Codex say they are for Codex alone (the board then does not start Gemini's CLI for them)...
    const forCodex = () => gets.filter((q) => /[?&]who=1&only=codex$/.test(q)).length;
    assert.ok(forCodex() - cx0 >= 4, 'the looks taken while Codex was being asked, in this part: ' + (forCodex() - cx0) + ' ' + JSON.stringify(gets.slice(-5)));
    // ...and left like this, the page goes on looking by itself, slowly
    if (kind === 'chromium' ? !view.touch : !!view.touch) {
      const c0 = forCodex(), t1 = Date.now(); while (forCodex() === c0 && Date.now() - t1 < 30000) await p.waitForTimeout(500);
      assert.ok(forCodex() > c0, 'a slow look for the Codex rows alone within half a minute: ' + JSON.stringify(gets.slice(-3)));
    }
    assert.strictEqual(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, true, 'the page is not wider than the window');
    // ── the looks used up on Codex do not count against Gemini: picked now, with its CLI not having said, it is being asked ──
    await back();
    await pick('gemini');
    rows = await addRows(p);
    assert.ok(rows.length >= 2 && rows.every((r) => r.waiting && !r.unknown && r.buttons.length === 0), 'asked afresh, not "問不到" at once: ' + JSON.stringify(rows.map((r) => [r.name, r.waiting, r.unknown, r.buttons.length])));
    st.gmIn = true;
    await p.waitForSelector('button[aria-label="加入佇列：' + KEY + '"]', { state: 'attached', timeout: 12000 });
    await back();
    await pick('codex');
    assert.ok((await addRows(p)).every((r) => r.waiting), 'and Codex is asked afresh in its turn');
    await p.waitForSelector('[data-whounknown="codex"]', { state: 'attached', timeout: 25000 });
    // 重新檢查 with the CLI answering now (signed in with its key meanwhile): said, 加入佇列
    st.cxIn = true;
    await press('button[aria-label="重新檢查登入了沒：' + cxKey.name + '"]');
    await toast(/^Codex 已經登入，可以加入佇列了$/);
    assert.ok(st.forgot.includes('codex'));
    await p.waitForSelector('button[aria-label="加入佇列：' + cxKey.name + '"]', { state: 'attached', timeout: 8000 });
    assert.deepStrictEqual(st.cxSeen, [], 'no ChatGPT sign-in was started');
    assert.ok(gets.length >= 6 && gets.every((q) => /[?&]who=1(&|$)/.test(q)), 'the settings\' own looks, each marked as theirs: ' + JSON.stringify(gets));
    await back();

    // ── the switch list: Gemini in the queue and signed out since - it cannot be switched to, and why is on it ──
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'gemini', accountId: 'code-assist', enabled: true }, { provider: 'gemini', accountId: 'api-key', enabled: true }, { provider: 'codex', accountId: 'plus', enabled: true }, { provider: 'codex', accountId: 'api-key', enabled: true }] }); });
    st.gmIn = false;
    // ── its lines in the settings. Google signed in but a Google Cloud project still wanted: said as that, with 登入 to
    // give it by. The API key plan's line: no 登入 (that is Google's sign-in) - how the key is handed over, never folded ──
    st.gmNeeds = true; st.cxIn = false;   // (Codex signed out for this look too: its two lines are read below)
    await p.evaluate(() => goPlace('new'));
    await p.evaluate(() => goPlace('settings'));
    await p.waitForSelector('[data-gmlogin]', { state: 'attached', timeout: 20000 });
    const needs = await queueRow(p, 'gemini');
    assert.match(needs.text, /Gemini 還不能用：Google 帳號登入了，但還缺 Google Cloud 專案。按「登入」，照畫面填專案 ID/, needs.text);
    // (the API key plan's line has no 登入: it is not told to press one - signed out, and how the key is handed over)
    const needsKey = await p.evaluate(() => document.querySelector('button[data-qact="up"][data-qid="gemini:api-key"]').parentElement.textContent);
    assert.ok(/Gemini 還沒登入/.test(needsKey) && !/還不能用|照畫面填專案/.test(needsKey) && /這個方案用 API key/.test(needsKey), needsKey);
    assert.doesNotMatch(needs.text, /Gemini 還沒登入/, needs.text);
    assert.deepStrictEqual(needs.go, { text: '登入', off: false, label: '登入 Gemini' });
    // ...and when Google will not serve the account: said as that, for both kinds of account, with 登入 to read why by
    st.gmNeeds = false; st.gmRefused = true;
    await p.evaluate(() => goPlace('new'));
    await p.evaluate(() => goPlace('settings'));
    await p.waitForSelector('[data-gmlogin]', { state: 'attached', timeout: 20000 });
    await p.waitForFunction(() => [...document.querySelectorAll('.ar-who')].some((x) => /Google 沒讓這個帳號登入/.test(x.textContent)), null, { timeout: 20000 });
    const ref = await queueRow(p, 'gemini');
    assert.ok(ref.text.includes('Gemini 還不能用：Google 沒讓這個帳號登入（個人的 Google 帳號已經不能用；公司或學校的帳號要指定 Google Cloud 專案）。按「登入」，畫面會寫兩種帳號各自怎麼辦'), ref.text);
    assert.doesNotMatch(ref.text, /Google 帳號登入了，但還缺 Google Cloud 專案|照畫面填專案 ID|Gemini 還沒登入/, ref.text);
    assert.deepStrictEqual(ref.go, { text: '登入', off: false, label: '登入 Gemini' });
    st.gmRefused = false; st.gmNeeds = true;
    // Codex the same: 登入 on the ChatGPT plan's line, none on the API key plan's - how the key is handed over instead
    const cxLines = await p.evaluate(() => [...document.querySelectorAll('button[data-qact="up"][data-qid^="codex:"]')].map((b) => { const row = b.parentElement, k = row.querySelector('[data-keyhow]'); return { id: b.dataset.qid, go: !!row.querySelector('[data-cxlogin]'), how: k ? k.textContent : '', folds: !!(k && (k.classList.contains('hint') || k.querySelector('.help-more'))), over: row.getBoundingClientRect().right > document.documentElement.clientWidth + 1 }; }));
    assert.deepStrictEqual(cxLines.map((x) => [x.id, x.go, !!x.how, x.folds, x.over]), [['codex:plus', true, false, false, false], ['codex:api-key', false, true, false, false]], JSON.stringify(cxLines));
    assert.match(cxLines[1].how, /codex login --with-api-key 登入（金鑰由它讀取）。弄好後，這一列幾分鐘內會自己變成已登入。$/);
    st.gmNeeds = false; st.cxIn = true;
    await p.evaluate(() => goPlace('new'));
    await p.evaluate(() => goPlace('settings'));
    await p.waitForSelector('[data-gmlogin]', { state: 'attached', timeout: 20000 });
    const keyLine = await p.evaluate(() => {
      const b = document.querySelector('button[data-qact="up"][data-qid="gemini:api-key"]'), row = b && b.parentElement, k = row && row.querySelector('[data-keyhow]'), w = document.documentElement.clientWidth;
      return row ? { text: row.textContent, go: !!row.querySelector('[data-gmlogin], [data-cxlogin]'), how: k ? { text: k.textContent, shown: k.getBoundingClientRect().height > 0, folds: k.classList.contains('hint') || !!k.querySelector('.help-more') } : null, over: row.getBoundingClientRect().right > w + 1, wide: document.documentElement.scrollWidth - w } : null;
    });
    assert.ok(keyLine, 'the API key plan has its line');
    assert.strictEqual(keyLine.go, false, 'no 登入 on an API key plan: ' + keyLine.text);
    assert.match(keyLine.text, /Gemini 還沒登入/);
    assert.ok(keyLine.how && keyLine.how.shown && !keyLine.how.folds && /家目錄）的 \.env 檔加一行 GEMINI_API_KEY=你的金鑰/.test(keyLine.how.text) && /弄好後，這一列幾分鐘內會自己變成已登入。$/.test(keyLine.how.text), JSON.stringify(keyLine.how));
    assert.ok(!keyLine.over && keyLine.wide <= 1, 'inside the window: ' + JSON.stringify([keyLine.over, keyLine.wide]));
    assert.strictEqual(await p.locator('[data-gmlogin]').count(), 1, '登入 is on the Google plan\'s line only');
    // ── ...and its line in the settings, left open: nothing is pressed, yet a sign-in made elsewhere shows. The page looks
    // again by itself every little while (20 s) as long as a line reads signed out; a look that finds nothing new leaves
    // the page as it is. (One engine a view: it waits for two of those looks.) ──
    if (kind === 'chromium' ? !view.touch : !!view.touch) {
      await p.evaluate(() => goPlace('new'));
      await p.evaluate(() => goPlace('settings'));
      await p.waitForSelector('[data-gmlogin]', { state: 'attached', timeout: 20000 });
      let line = await queueRow(p, 'gemini');
      assert.match(line.text, /還沒登入|未登入/, line.text);
      assert.deepStrictEqual(line.go, { text: '登入', off: false, label: '登入 Gemini' });
      await p.evaluate(() => { document.querySelector('[data-gmlogin]').dataset.kept = '1'; });
      const n0 = gets.length, f0 = st.forgot.length;
      await p.waitForFunction(() => true, null, { timeout: 1000 });
      const t0 = Date.now(); while (gets.length === n0 && Date.now() - t0 < 30000) await p.waitForTimeout(500);
      assert.ok(gets.length > n0, 'the page looked again by itself within half a minute');
      await p.waitForTimeout(800);
      assert.strictEqual(await p.evaluate(() => (document.querySelector('[data-gmlogin]') || { dataset: {} }).dataset.kept), '1', 'nothing new: the line was not drawn again');
      assert.ok(!gets.slice(n0).some((q) => /only=codex/.test(q)), 'a Gemini row is drawn: the look is for it too - ' + JSON.stringify(gets.slice(n0)));
      // the page in the background does not look at all
      await p.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
      const n1 = gets.length;
      st.gmIn = true;   // signed in meanwhile, in a terminal
      await p.waitForTimeout(23000);
      assert.strictEqual(gets.length, n1, 'in the background: no look in 23 s (one every 20 otherwise)');
      assert.strictEqual(await p.evaluate(() => (document.querySelector('[data-gmlogin]') || { dataset: {} }).dataset.kept), '1');
      await p.evaluate(() => { delete document.hidden; });
      await p.waitForFunction(() => !document.querySelector('[data-gmlogin]'), null, { timeout: 30000 });
      line = await queueRow(p, 'gemini');
      assert.match(line.text, /已登入/, line.text);
      assert.strictEqual(line.go, null, 'signed in: 登入 is gone from the line, with nothing pressed');
      assert.strictEqual(st.forgot.length, f0, 'by looking, not by asking the board to forget');
      assert.ok(gets.every((q) => /[?&]who=1(&|$)/.test(q)), 'each look marked as the settings\' own: ' + JSON.stringify(gets.slice(n0)));
      st.gmIn = false;
    }
    await p.evaluate(() => loadSideQuota());
    await p.waitForSelector('.sq-swap', { state: 'attached', timeout: 12000 });
    await p.waitForFunction(async () => { const d = (await api('/api/quota')).data; const g = (d.queue || []).find((i) => i.provider === 'gemini'); return !!g && g.signedIn === false; }, null, { timeout: 12000 });
    await p.evaluate(() => loadSideQuota());
    await p.waitForTimeout(600);
    await press('.sq-swap');
    await p.waitForSelector('.acct-pop', { state: 'attached', timeout: 8000 });
    const pop = await p.evaluate(() => [...document.querySelectorAll('.acct-pop .ap-row')].map((r) => ({ name: (r.querySelector('.ap-name') || {}).textContent, sub: (r.querySelector('.ap-sub') || {}).textContent, tag: r.tagName, off: !!r.disabled })));
    const g = pop.find((r) => r.name === ROW), c = pop.find((r) => /^Codex/.test(r.name));
    assert.ok(g && c, JSON.stringify(pop));
    assert.deepStrictEqual([g.tag, g.off], ['BUTTON', true], 'signed out: cannot be pressed - ' + JSON.stringify(g));
    assert.match(g.sub, /未登入/, 'and why is under its name');
    assert.strictEqual(c.off, false, 'a signed-in Codex can still be switched to');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { try { await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] }); }); } catch (e) {} await o.close(); }
});
