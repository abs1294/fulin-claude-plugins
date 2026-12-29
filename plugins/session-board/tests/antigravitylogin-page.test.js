'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/antigravitylogin-page.test.js
// Antigravity (Google's CLI, agy) on the page, as the reader meets it (asked 2026-12-27: the fifth provider). The page is
// opened in a real browser - headless, no window - over a made-up home; agy and Google are stood in for (no program is
// started, nothing leaves this computer). What is read is what the page drew:
//  - adding the plan is signing it in: signed out, the row has 登入並加入 and no 加入佇列; the panel has Google's link, the
//    three steps, and a field for the code with no microphone and no Google Cloud project; a sign-in cancelled or refused
//    adds nothing; once agy says it is signed in the plan is in the queue without another press, and its line says who
//  - an account with more than one plan: one coloured button a plan, the one pressed is sent by its number
//  - signed in already: 加入佇列; not on this computer: how to install it (the addresses are links), no sign-in
//  - a board from before Antigravity: no button that would send it an Antigravity sign-in
//  - a conversation run by Antigravity says so (the list, the heading, the figures), and one run by a provider this page
//    does not know is said by its own id - never under another provider's name
// Nothing runs out of the window on a phone, and the buttons have a colour.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-agpage-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
// three conversations kept by the board: Claude's (to compare with), Antigravity's, and one whose provider the page is
// told is 'newcomer' (the board sends only providers it knows, so that one is rewritten on its way to the page)
const KID = '22222222-3333-4444-5555-111111111111', AID = '22222222-3333-4444-5555-222222222222', NID = '22222222-3333-4444-5555-333333333333';
const log = [{ role: 'user', text: '看一下', at: Date.now() - 40000 }, { role: 'assistant', text: '好', at: Date.now() - 39000 }];
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: KID, cwd: WORK, title: 'claude conv', createdAt: Date.now() - 60000 },
  { sessionId: AID, cwd: WORK, title: 'antigravity conv', createdAt: Date.now() - 50000, provider: 'antigravity', log, modelSeen: 'made-up-model-3', agyUsage: { input: 1200, cached: 200, output: 300, thoughts: 0, total: 1500, turns: 2 }, ctxInfo: { used: 5000, size: 100000, at: Date.now() - 39000 } },
  { sessionId: NID, cwd: WORK, title: 'newcomer conv', createdAt: Date.now() - 45000, provider: 'antigravity', log },
]));
const ts = (n) => new Date(Date.now() - 50000 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', KID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: KID, timestamp: ts(0), message: { role: 'user', content: '看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: KID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { whyNot } = require(SB + '/lib/antigravitylogin');
const { INSTALL_HINT } = require(SB + '/lib/antigravity');
const TOKEN = 'ab'.repeat(24);
const asides = [];
const out = {
  btw: async (sid, cwd, question, o) => { asides.push({ sid, question, provider: o && o.provider, log: o && (o.log || []).length }); return /找不到/.test(question) ? { ok: false, error: '找不到 Antigravity 這個程式' } : { ok: true, answer: '欄位叫 **made_up_field**', ms: 2000, cost: 0 }; },
  spawn: () => { throw new Error('no program is started in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [], procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const URL_OF = (n) => 'https://accounts.google.com/o/oauth2/v2/auth?made_up=' + n;
const ROW = 'Antigravity';
const MAIL = 'someone@example.com';
// what the board says of a code Google does not take (its own wording, from what agy printed)
const CODE_ERR = whyNot('Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."');
const STEPS = ['按下面的「打開 Google 登入頁」，用要給 Antigravity 用的 Google 帳號登入（在這台電腦或手機都可以）。', '登入完，那一頁會顯示一組代碼。', '把那組代碼整段複製，貼到下面的框，按「送出代碼」。'];
const GM_WHO_OLD = '這裡要用公司或學校的 Google 帳號，而且要有 Gemini Code Assist 授權。個人的 Google 帳號（免費、Google AI Pro、Ultra）Google 已經不讓登入 Gemini CLI，登入完會被拒絕；個人要在看板用 Gemini，改加「Gemini · API key」方案。登入後要換另一個 Google 帳號，看板目前還做不到，先確認用的是對的帳號。';
const GM_WHO_NEW = '這裡要用公司或學校的 Google 帳號，而且要有 Gemini Code Assist 授權。個人的 Google 帳號（免費、Google AI Pro、Ultra）Google 已經不讓登入 Gemini CLI，登入完會被拒絕；個人改加「Antigravity」方案（用 Google 帳號登入），或「Gemini · API key」方案。登入後要換另一個 Google 帳號，看板目前還做不到，先確認用的是對的帳號。';
const PLANS = [{ n: 1, name: 'Google AI Pro（個人）' }, { n: 2, name: 'Gemini Code Assist in a made-up company workspace with a rather long name（公司）' }];

// agy and Google, stood in for. st.agIn: what agy answers when asked whether it is signed in (null: it has not said);
// st.installed === false: agy is not on this computer. The sign-in: a link after a moment (as the real CLI takes one);
// the code pasted is refused (st.refuseCode), or leads to a choice of plans (st.plans), or is taken; taken, the board
// is told the way the real one tells it (onSignedIn, set by server.js) - held back while st.holdCheck, so the page can
// be read while it says it is checking.
function stand(st) {
  const is = (v) => (v === null ? null : { loggedIn: v, kind: '', email: v ? MAIL : '', plan: '' });
  const view = (j) => (j ? Object.assign({ id: j.id, provider: 'antigravity', state: j.state, url: j.url, note: '', error: j.error, kind: j.kind }, j.state === 'plan' ? { plans: st.plans.map((x) => ({ n: x.n, name: x.name })) } : {}) : null);
  const mine = (id) => (st.cur && st.cur.id === id ? st.cur : null);
  const agLogin = {
    start() { st.seen.push(['start']); st.cur = { id: 'a' + (++st.n), state: 'starting', url: '', error: '', kind: '', at: Date.now() }; return { ok: true, job: view(st.cur) }; },
    view(id) {
      const j = mine(id);
      if (j && j.state === 'starting' && Date.now() - j.at >= 1500) { j.state = 'waiting'; j.url = URL_OF(st.n); }
      if (j && j.state === 'checking' && !st.holdCheck) { j.state = 'done'; st.agIn = true; agLogin.onSignedIn(j.id); }
      return view(j);
    },
    code(id, code) {
      const j = mine(id);
      if (!j || j.state !== 'waiting') return { ok: false, error: '這個登入已經結束，請重新按登入' };
      st.seen.push(['code', id, code]);
      if (st.refuseCode) { j.state = 'failed'; j.error = CODE_ERR.text; j.kind = CODE_ERR.kind; }
      else if (st.plans && st.plans.length > 1) j.state = 'plan';
      else j.state = 'checking';
      return { ok: true, job: view(j) };
    },
    plan(id, n) {
      const j = mine(id);
      if (!j || j.state !== 'plan') return { ok: false, error: '這個登入現在沒有在等你選方案' };
      st.seen.push(['plan', id, n]); j.state = 'checking';
      return { ok: true, job: view(j) };
    },
    cancel(id) { const j = mine(id); if (!j) return { ok: false, error: '沒有這個登入' }; st.seen.push(['cancel', id]); j.state = 'cancelled'; return { ok: true, job: view(j) }; },
    active() { return st.cur && ['starting', 'waiting', 'checking', 'plan'].includes(st.cur.state) ? st.cur : null; },
  };
  // Gemini's sign-in, only as far as its link (the old board's panel is read with it)
  const gmView = (j) => (j ? { id: j.id, provider: 'gemini', state: j.state, url: URL_OF('g'), note: '', error: '', kind: '' } : null);
  const gmLogin = {
    start() { st.gmSeen.push(['start']); st.gm = { id: 'g' + (++st.gn), state: 'waiting' }; return { ok: true, job: gmView(st.gm) }; },
    view(id) { return gmView(st.gm && st.gm.id === id ? st.gm : null); },
    code() { return { ok: false, error: 'not in this test' }; },
    cancel(id) { const j = st.gm && st.gm.id === id ? st.gm : null; if (!j) return { ok: false, error: '沒有這個登入' }; j.state = 'cancelled'; return { ok: true, job: gmView(j) }; },
    active() { return st.gm && st.gm.state === 'waiting' ? st.gm : null; },
  };
  const ag = () => is(st.agIn), gm = () => ({ loggedIn: false, kind: '', email: '', plan: '' });
  const who = { claude: () => null, codex: () => null, copilot: () => null, gemini: gm, geminiKept: gm, geminiAnswer: async () => gm(),
    antigravity: ag, antigravityKept: ag, antigravityAnswer: async () => is(st.agIn), settle: () => Promise.resolve(),
    forget: (k) => { st.forgot.push(k); }, forgetClaude() {} };
  return { agLogin, gmLogin, who };
}
const fresh = (more) => Object.assign({ agIn: false, installed: true, n: 0, gn: 0, cur: null, gm: null, seen: [], gmSeen: [], forgot: [], refuseCode: false, holdCheck: false, plans: [] }, more);

async function open(kind, view, st) {
  let b;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return null;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const { agLogin, gmLogin, who } = stand(st);
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, who, agLogin, gmLogin,
    agyBin: () => (st.installed === false ? '' : '/made-up/agy'), geminiBin: () => '/made-up/gemini', codexBin: () => '', copilotBin: () => '',
    remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
  // everything the page sends about accounts, as sent
  const posts = []; p.on('request', (r) => { if (r.method() === 'POST' && /\/api\/accounts(\?|$)/.test(r.url())) { try { posts.push(JSON.parse(r.postData() || '{}')); } catch (e) { posts.push({ unread: true }); } } });
  const close = async () => { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); };
  return { p, errs, port, close, posts };
}
// the tools every test here presses and reads with
function hands(p) {
  const press = (sel) => p.locator(sel).first().evaluate((x) => x.click());
  const pressText = (text) => p.evaluate((tx) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === tx && x.closest('.acct-login, .pathrow')); if (!b) throw new Error('no button ' + tx); b.click(); }, text);
  const type = (sel, text) => p.locator(sel).first().evaluate((x, v) => { x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); }, text);
  const queueIds = () => p.evaluate(async () => (await api('/api/accounts')).data.queue.map((i) => i.id));
  const said = (re) => p.waitForFunction((src) => new RegExp(src).test(document.body.textContent), re.source, { timeout: 15000 });
  const toast = (re) => p.waitForFunction((src) => { const x = document.getElementById('said'); return !!x && /\bon\b/.test(x.className) && new RegExp(src).test(x.textContent); }, re.source, { timeout: 15000 });
  const pick = async (k) => {
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="' + k + '"]', { state: 'attached', timeout: 8000 });
    await press('[data-addkind="' + k + '"]');
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => /^加入 .+ 的方案$/.test(x.textContent)), null, { timeout: 8000 });
  };
  const settings = async () => {
    await p.evaluate(() => goPlace('new'));
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /加入帳號/.test(x.textContent)), null, { timeout: 20000 });
    await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /加入帳號/.test(x.textContent)); b.scrollIntoView(); });
  };
  const start = async (port) => {
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    // (the made-up home is the same for every run of this file: the queue starts as new)
    const q0 = await asNew();
    assert.deepStrictEqual(q0.queue, ['claude:default*'], 'the queue as new: ' + JSON.stringify(q0));
  };
  const asNew = () => p.evaluate(async () => {
    const sw = await api('/api/accounts', { switchItem: 'claude:default' });
    const x = await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }] });
    return { ok: x.ok, error: x.data && x.data.error, sw: [sw.ok, sw.data && sw.data.error], queue: ((x.data && x.data.queue) || []).map((i) => i.id + (i.current ? '*' : '')) };
  });
  const reset = async () => { try { await asNew(); } catch (e) {} };
  return { press, pressText, type, queueIds, said, toast, pick, settings, start, reset };
}

// what the sign-in panel draws, read off the page: its words, its link, its steps, its fields, and whether anything of it is cut off
const panel = (p) => p.evaluate(() => {
  const live = document.querySelector('.acct-login'), area = live && live.parentElement;
  if (!area) return null;
  const w = document.documentElement.clientWidth;
  const shown = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  const plainBtn = (x) => getComputedStyle(x).backgroundColor === bgOf(x) || getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)' || getComputedStyle(x).backgroundColor === 'transparent';
  const a = area.querySelector('[data-agurl]'), code = area.querySelector('[data-agcode]'), note = area.querySelector('[data-addnote]'), steps = area.querySelector('[data-agsteps]'), ask = area.querySelector('[data-agplanask]');
  const btns = [...area.querySelectorAll('button:not(.help-more)')];   // (.help-more: the 更多 of a hint that is cut, hidden otherwise)
  return {
    head: (area.querySelector('h3') || {}).textContent || '', text: area.textContent, shown: shown(live),
    link: a ? { text: a.textContent, href: a.href, target: a.target, rel: a.rel, shown: shown(a) } : null,
    steps: steps ? { tag: steps.tagName, items: [...steps.querySelectorAll('li')].map((x) => x.textContent), shown: shown(steps) && [...steps.querySelectorAll('li')].every(shown), folds: steps.classList.contains('hint') || !!steps.querySelector('.help-more') || steps.classList.contains('help-fold') } : null,
    code: code ? { shown: shown(code), label: code.getAttribute('aria-label'), value: code.value, tag: code.tagName } : null,
    inputs: [...area.querySelectorAll('input, textarea, select')].map((x) => x.getAttribute('aria-label') || x.placeholder || x.tagName),
    // nothing of Gemini's panel: no Google Cloud project field, no "who may sign in to Gemini CLI", no "your Gemini CLI will switch"
    gemini: area.querySelectorAll('[data-gmproject], [data-gmagain], [data-gmwho], [data-gmswitch], [data-gmurl], [data-gmcode]').length,
    note: note && shown(note) ? note.textContent : '', noteFolds: !!(note && (note.classList.contains('hint') || note.querySelector('.help-more'))),
    warn: (() => { const k = area.querySelector('.banner.warn'); return k && shown(k) ? { text: k.textContent, folds: !!k.dataset.fold || k.classList.contains('help-fold') } : null; })(),
    ask: ask && shown(ask) ? { text: ask.textContent, folds: ask.classList.contains('hint') || !!ask.querySelector('.help-more') } : null,
    plans: [...area.querySelectorAll('[data-agplan]')].map((x) => ({ n: x.dataset.agplan, text: x.textContent, label: x.getAttribute('aria-label'), off: x.disabled, bg: getComputedStyle(x).backgroundColor, plain: plainBtn(x), shown: shown(x), left: Math.round(x.getBoundingClientRect().left), over: x.getBoundingClientRect().right > w + 1 || x.getBoundingClientRect().left < -1 })),
    again: (() => { const k = area.querySelector('[data-agagain]'); return k ? k.textContent : ''; })(),
    buttons: btns.map((x) => x.textContent),
    plain: btns.filter(plainBtn).map((x) => x.textContent),
    over: [...area.querySelectorAll('*')].filter((x) => shown(x) && (x.getBoundingClientRect().right > w + 1 || x.getBoundingClientRect().left < -1)).map((x) => x.tagName + '.' + x.className + ' ' + x.textContent.slice(0, 30)).slice(0, 5),
    mics: area.querySelectorAll('.fmic, [data-mic]').length,
    wide: document.documentElement.scrollWidth - w,
  };
});
// the rows of the add list as drawn: each plan's words and the buttons on it (with whether each has a colour of its own, and fits)
const addRows = (p) => p.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  const shown = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const h = [...document.querySelectorAll('h3')].find((x) => /^加入 .+ 的方案$/.test(x.textContent)), area = h && h.parentElement;   // (the add list only: other parts of the settings have rows of their own)
  return (area ? [...area.querySelectorAll('.auth-row')] : []).filter((r) => r.getBoundingClientRect().width > 0).map((r) => ({
    name: (r.querySelector('.ar-x') || {}).textContent || '', text: r.textContent,
    buttons: [...r.querySelectorAll('button:not(.help-more)')].map((b) => ({ text: b.textContent, label: b.getAttribute('aria-label'), off: b.disabled, plain: getComputedStyle(b).backgroundColor === bgOf(b) || getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)', over: b.getBoundingClientRect().right > w + 1 })),
    waiting: !!r.querySelector('[data-whowait]'),
    // how to install: its words, its links, and whether it could be folded away behind 更多
    install: (() => { const k = r.querySelector('[data-installhow]'); return k ? { of: k.dataset.installhow, text: k.textContent, shown: shown(k), links: [...k.querySelectorAll('a')].map((a) => ({ text: a.textContent, href: a.href, target: a.target, rel: a.rel, shown: shown(a), over: a.getBoundingClientRect().right > w + 1 })), more: [...k.querySelectorAll('.help-more')].filter(shown).length, cut: k.scrollHeight - k.clientHeight } : null; })(),
    over: [...r.querySelectorAll('*')].filter((x) => shown(x) && x.getBoundingClientRect().right > w + 1).map((x) => x.tagName + '.' + x.className).slice(0, 5),
    wide: r.scrollWidth - r.clientWidth,
  }));
});
// Antigravity's line of the queue: its words, the buttons to sign in by, and whether it fits
const queueRow = (p) => p.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
  const shown = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const b = document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'), row = b && b.parentElement;
  if (!row) return null;
  return { text: row.textContent,
    go: [...row.querySelectorAll('[data-agrecheck], [data-aglogin]')].map((x) => ({ text: x.textContent, label: x.getAttribute('aria-label'), off: x.disabled, plain: getComputedStyle(x).backgroundColor === bgOf(x) || getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)', over: x.getBoundingClientRect().right > w + 1 })),
    other: row.querySelectorAll('[data-gmlogin], [data-cxlogin], [data-cplogin]').length,
    links: [...row.querySelectorAll('a')].map((a) => ({ href: a.href, shown: shown(a), over: a.getBoundingClientRect().right > w + 1 })),
    over: [...row.querySelectorAll('*')].filter((x) => shown(x) && x.getBoundingClientRect().right > w + 1).map((x) => x.tagName + '.' + x.className).slice(0, 5),
    wide: document.documentElement.scrollWidth - w };
});
const VIEWS = [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }];

for (const kind of ['chromium', 'webkit']) for (const view of VIEWS) test('adding Antigravity is signing it in: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: null });
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs, posts } = o;
  const { press, pressText, type, queueIds, said, toast, pick, settings, start, reset } = hands(p);
  try {
    await start(o.port);
    await settings();
    // ── Antigravity is one of the kinds to add, with a coloured button of its own ──
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="antigravity"]', { state: 'attached', timeout: 8000 });
    const kinds = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const bgOf = (x) => { let bg = getComputedStyle(document.body).backgroundColor; for (let e = x.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } } return bg; };
      return [...document.querySelectorAll('[data-addkind]')].map((b) => ({ kind: b.dataset.addkind, name: (b.parentElement.querySelector('.ar-x') || {}).textContent, button: b.textContent, label: b.getAttribute('aria-label'), plain: getComputedStyle(b).backgroundColor === bgOf(b) || getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)', over: b.getBoundingClientRect().right > w + 1 }));
    });
    assert.deepStrictEqual(kinds.map((k) => k.kind), ['claude', 'codex', 'copilot', 'gemini', 'antigravity'], 'the five kinds');
    assert.deepStrictEqual(kinds[4], { kind: 'antigravity', name: 'Antigravity', button: '選方案', label: '選方案：Antigravity', plain: false, over: false });
    await press('[data-addkind="antigravity"]');
    await p.waitForFunction(() => [...document.querySelectorAll('h3')].some((x) => x.textContent === '加入 Antigravity 的方案'), null, { timeout: 8000 });
    // ── agy has not said yet whether it is signed in: it is being asked - no button to add it by ──
    let rows = await addRows(p);
    assert.deepStrictEqual(rows.map((r) => r.name), [ROW], 'the one plan is listed');
    assert.ok(rows[0].waiting && /正在確認 Antigravity 有沒有登入/.test(rows[0].text), 'said to be asking: ' + rows[0].text);
    assert.deepStrictEqual(rows[0].buttons, [], 'neither 加入佇列 nor 登入並加入 until it is known');
    // ── it says it is signed out: the page finds out by itself, and the only way in is 登入並加入 ──
    st.agIn = false;
    await p.waitForSelector('[data-loginadd="antigravity"]', { state: 'attached', timeout: 12000 });
    rows = await addRows(p);
    assert.match(rows[0].text, /Antigravity 還沒登入/, 'said on the row: ' + rows[0].text);
    assert.doesNotMatch(rows[0].text, /Gemini|Codex|Copilot|Claude/, 'by its own name only: ' + rows[0].text);
    assert.deepStrictEqual(rows[0].buttons, [
      { text: '重新檢查', label: '重新檢查登入了沒：' + ROW, off: false, plain: false, over: false },
      { text: '登入並加入', label: '登入並加入：' + ROW, off: false, plain: false, over: false }], 'the two, each with a colour, inside the window');
    assert.ok(rows[0].wide <= 1 && rows[0].over.length === 0, 'the row is not wider than its box: ' + JSON.stringify([rows[0].wide, rows[0].over]));
    assert.strictEqual(await p.locator('button[aria-label^="加入佇列："]').count(), 0, 'no 加入佇列 for a plan that is not signed in');

    // ── 登入並加入: asked for the link first, then the link the board gave, the three steps, and the field for the code ──
    await press('button[aria-label="登入並加入：' + ROW + '"]');
    await p.waitForFunction(() => /正在向 Antigravity 要登入連結/.test((document.querySelector('.acct-login') || {}).textContent || ''), null, { timeout: 8000 });
    await p.waitForSelector('[data-agurl]', { state: 'attached', timeout: 8000 });
    let d = await panel(p);
    assert.strictEqual(d.head, '登入 Antigravity');
    assert.deepStrictEqual(d.link, { text: '打開 Google 登入頁', href: URL_OF(1), target: '_blank', rel: 'noopener noreferrer', shown: true }, 'the link is the one the board gave, opened in its own tab');
    assert.deepStrictEqual(d.steps, { tag: 'OL', items: STEPS, shown: true, folds: false }, 'its own three steps, numbered, never folded');
    assert.strictEqual(d.note, '登入成功後，「' + ROW + '」會自動加入接力佇列；取消或沒登入成功就不會加入。');
    assert.strictEqual(d.noteFolds, false, 'what the sign-in leads to is plain text: never folded behind 更多');
    assert.deepStrictEqual(d.code, { shown: true, label: 'Google 頁面給的代碼', value: '', tag: 'INPUT' }, 'a field for the code');
    assert.deepStrictEqual(d.inputs, ['Google 頁面給的代碼'], 'the code is the only thing to fill in: no Google Cloud project');
    assert.strictEqual(d.gemini, 0, 'nothing of Gemini\'s panel');
    assert.doesNotMatch(d.text, /Google Cloud|專案|公司或學校|Gemini|Code Assist/, 'none of what is said of Gemini CLI: ' + d.text);
    assert.deepStrictEqual(d.buttons, ['送出代碼', '取消']);
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.strictEqual(d.mics, 0, 'a code is pasted, not spoken: no microphone on it');
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'not in the queue while the sign-in waits');
    assert.deepStrictEqual(posts.find((x) => x.login === 'start'), { login: 'start', provider: 'antigravity', add: { accountId: 'google' } }, 'what was asked of the board');
    // ── 取消: the board is told, it is said that nothing was added, and nothing was ──
    await pressText('取消');
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    await said(/已取消，沒有加入「Antigravity」/);
    assert.deepStrictEqual(st.seen, [['start'], ['cancel', 'a1']]);
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'cancelled: not added');
    assert.strictEqual(await queueRow(p), null, 'and no Antigravity line was drawn');

    // ── again; nothing pasted: said, nothing sent; the code pasted reaches the board as it is, and the page says it is checking ──
    await pick('antigravity');
    await p.waitForSelector('[data-loginadd="antigravity"]', { state: 'attached', timeout: 12000 });
    await press('button[aria-label="登入並加入：' + ROW + '"]');
    await p.waitForSelector('[data-agurl]', { state: 'attached', timeout: 8000 });
    assert.strictEqual((await panel(p)).link.href, URL_OF(2));
    await pressText('送出代碼');
    await said(/先把 Google 頁面給的代碼貼上/);
    assert.strictEqual(st.seen.length, 3, 'nothing sent with an empty field');
    st.holdCheck = true;
    await type('[data-agcode]', '4/0Amade-up_code');
    await pressText('送出代碼');
    await p.waitForFunction(() => /正在跟 Google 確認，再確認 Antigravity 認不認得這個登入…/.test((document.querySelector('.acct-login') || {}).textContent || ''), null, { timeout: 8000 });
    assert.deepStrictEqual(st.seen[3], ['code', 'a2', '4/0Amade-up_code']);
    assert.deepStrictEqual(posts.find((x) => x.login === 'code'), { login: 'code', job: 'a2', code: '4/0Amade-up_code', provider: 'antigravity' });
    d = await panel(p);
    assert.deepStrictEqual(d.buttons, ['取消'], 'being checked: only the way out');
    assert.strictEqual(d.code, null, 'the field is gone once the code is in');
    assert.deepStrictEqual(d.plain, []); assert.deepStrictEqual(d.over, []); assert.ok(d.wide <= 1, 'not wider than the window: ' + d.wide);
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'not in the queue until agy says it is signed in');
    // ── agy says it is signed in: the plan is in the queue without another press, said so, and its line says who ──
    st.holdCheck = false;
    await said(/已登入，並加入「Antigravity」，排在接力佇列最後/);
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    assert.deepStrictEqual(await queueIds(), ['claude:default', 'antigravity:google'], 'added by the board, at the end');
    await p.waitForFunction((mail) => { const b = document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'); return !!b && b.parentElement.textContent.includes(mail); }, MAIL, { timeout: 12000 });
    let q = await queueRow(p);
    assert.ok(q.text.includes('登入：' + MAIL), 'which account it is signed in as: ' + q.text);
    assert.doesNotMatch(q.text, /還沒登入|未登入/, q.text);
    assert.deepStrictEqual(q.go, [], 'signed in: neither 登入 nor 重新檢查 on the line');
    assert.ok(st.forgot.includes('antigravity'), 'the board asked agy again who is signed in');
    assert.strictEqual(st.seen.length, 4);

    // ── its line of the queue, signed out since: said, with 重新檢查 and 登入 - each coloured, inside the window ──
    st.agIn = false;
    await settings();
    await p.waitForSelector('[data-aglogin]', { state: 'attached', timeout: 20000 });
    q = await queueRow(p);
    assert.match(q.text, /Antigravity 還沒登入/, q.text);
    assert.doesNotMatch(q.text, /Gemini|Codex|Copilot/, 'by its own name only: ' + q.text);
    assert.deepStrictEqual(q.go, [
      { text: '重新檢查', label: '重新檢查登入了沒：' + ROW, off: false, plain: false, over: false },
      { text: '登入', label: '登入 Antigravity', off: false, plain: false, over: false }]);
    assert.strictEqual(q.other, 0, 'no other provider\'s 登入 on it');
    assert.deepStrictEqual(q.over, [], 'nothing of the line runs out of the window'); assert.ok(q.wide <= 1, 'the page is not wider than the window: ' + q.wide);
    // 重新檢查, signed in meanwhile in a terminal: agy is asked again, what it said is said, the buttons are gone
    st.agIn = true; const f0 = st.forgot.length;
    await press('[data-agrecheck]');
    await toast(/^Antigravity 已經登入$/);
    await p.waitForFunction(() => !document.querySelector('[data-aglogin]'), null, { timeout: 12000 });
    assert.ok(st.forgot.length > f0 && st.forgot[st.forgot.length - 1] === 'antigravity', 'the board was told to ask again');
    assert.ok(posts.some((x) => x.recheck === 'antigravity'), 'asked by its own name');
    assert.ok((await queueRow(p)).text.includes('登入：' + MAIL));
    // 登入 on the line: the same panel, nothing to add this time; cancelled, the queue is as it was
    st.agIn = false;
    await settings();
    await p.waitForSelector('[data-aglogin]', { state: 'attached', timeout: 20000 });
    await press('[data-aglogin]');
    await p.waitForSelector('[data-agurl]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.head, '登入 Antigravity');
    assert.strictEqual(d.note, '', 'already in the queue: nothing is said to be added');
    assert.strictEqual(d.link.href, URL_OF(3));
    assert.deepStrictEqual(d.plain, []); assert.deepStrictEqual(d.over, []); assert.ok(d.wide <= 1, 'not wider than the window: ' + d.wide);
    assert.deepStrictEqual(posts.filter((x) => x.login === 'start').pop(), { login: 'start', provider: 'antigravity' }, 'a sign-in alone: no plan named to add');
    await pressText('取消');
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    assert.deepStrictEqual(await queueIds(), ['claude:default', 'antigravity:google']);
    // every sign-in request named Antigravity: none was sent as another provider's
    assert.ok(posts.filter((x) => typeof x.login === 'string').every((x) => x.provider === 'antigravity'), JSON.stringify(posts.filter((x) => typeof x.login === 'string')));
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await reset(); await o.close(); }
});

// A code Google does not take: what the board says of it is shown whole, 再試一次 starts over, nothing is added. Then an
// account with two plans: one button a plan - coloured, inside the window - and the one pressed is sent by its number.
for (const kind of ['chromium', 'webkit']) for (const view of VIEWS) test('a code refused, then an account with two plans: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: false, refuseCode: true, plans: PLANS });
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs, posts } = o;
  const { press, pressText, type, queueIds, said, pick, settings, start, reset } = hands(p);
  try {
    await start(o.port);
    await settings();
    await pick('antigravity');
    await p.waitForSelector('[data-loginadd="antigravity"]', { state: 'attached', timeout: 12000 });
    await press('button[aria-label="登入並加入：' + ROW + '"]');
    await p.waitForSelector('[data-agcode]', { state: 'attached', timeout: 8000 });
    await type('[data-agcode]', '4/0Awrong');
    await pressText('送出代碼');
    // ── refused: why, in the board's words and whole; 再試一次; no field to fill in; nothing added ──
    await p.waitForSelector('.acct-login .banner.warn', { state: 'attached', timeout: 8000 });
    let d = await panel(p);
    assert.strictEqual(CODE_ERR.kind, 'code', 'the board takes it for a code Google refused');
    assert.deepStrictEqual(d.warn, { text: '⚠ ' + CODE_ERR.text, folds: false }, 'what the board said, whole, not folded');
    assert.strictEqual(d.again, '再試一次');
    assert.deepStrictEqual(d.buttons, ['再試一次', '關閉']);
    assert.deepStrictEqual(d.inputs, [], 'nothing to fill in: no Google Cloud project');
    assert.strictEqual(d.gemini, 0, 'nothing of Gemini\'s panel');
    assert.doesNotMatch(d.text, /Google Cloud|專案 ID|Gemini/, d.text);
    assert.deepStrictEqual(d.plain, [], 'every button has a colour of its own');
    assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'refused: the queue is as it was');
    assert.strictEqual(await queueRow(p), null, 'no Antigravity line');
    // ── 再試一次: a new link, and the sign-in still adds the plan ──
    st.refuseCode = false;
    await press('[data-agagain]');
    await p.waitForFunction((u) => { const a = document.querySelector('[data-agurl]'); return !!a && a.href === u; }, URL_OF(2), { timeout: 8000 });
    d = await panel(p);
    assert.strictEqual(d.warn, null, 'the old reason is gone');
    assert.match(d.note, /「Antigravity」會自動加入接力佇列/, 'the second try still says what it will add');
    assert.deepStrictEqual(posts.filter((x) => x.login === 'start').pop(), { login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    // ── the code is taken, and the account has two plans: asked which, one button each ──
    await type('[data-agcode]', '4/0Aright');
    await pressText('送出代碼');
    await p.waitForSelector('[data-agplan]', { state: 'attached', timeout: 8000 });
    d = await panel(p);
    assert.deepStrictEqual(d.ask, { text: 'Google 那邊登入好了。這個帳號有不只一個 Antigravity 方案，選這台電腦要用哪一個：', folds: false }, 'what to do is said, never folded');
    assert.deepStrictEqual(d.plans.map((x) => [x.n, x.text, x.label, x.off, x.shown]), PLANS.map((x) => [String(x.n), x.name, '選這個方案：' + x.name, false, true]), 'one button a plan, by its name');
    for (const b of d.plans) {
      assert.ok(!b.plain && b.bg !== 'rgba(0, 0, 0, 0)' && b.bg !== 'transparent', 'a colour of its own: ' + JSON.stringify(b));
      assert.strictEqual(b.over, false, 'inside the window: ' + JSON.stringify(b));
    }
    assert.deepStrictEqual(d.buttons, PLANS.map((x) => x.name).concat(['取消']));
    assert.deepStrictEqual(d.plain, []); assert.deepStrictEqual(d.over, [], 'nothing runs out of the window'); assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    assert.strictEqual(d.code, null, 'no field for a code any more');
    assert.deepStrictEqual(await queueIds(), ['claude:default'], 'not added before a plan is chosen');
    // (the page looks again every two seconds meanwhile: the buttons are not drawn anew under the finger)
    await p.evaluate(() => { document.querySelector('[data-agplan="2"]').dataset.kept = '1'; });
    await p.waitForTimeout(4500);
    assert.strictEqual(await p.evaluate(() => (document.querySelector('[data-agplan="2"]') || { dataset: {} }).dataset.kept), '1', 'two looks later the same button is still there');
    // ── the second one pressed: its number is what reaches the board; signed in, the plan is in the queue ──
    await press('[data-agplan="2"]');
    await said(/已登入，並加入「Antigravity」，排在接力佇列最後/);
    assert.deepStrictEqual(st.seen, [['start'], ['code', 'a1', '4/0Awrong'], ['start'], ['code', 'a2', '4/0Aright'], ['plan', 'a2', 2]]);
    assert.deepStrictEqual(posts.find((x) => x.login === 'plan'), { login: 'plan', job: 'a2', plan: 2, provider: 'antigravity' });
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    assert.deepStrictEqual(await queueIds(), ['claude:default', 'antigravity:google']);
    await p.waitForFunction((mail) => { const b = document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'); return !!b && b.parentElement.textContent.includes(mail); }, MAIL, { timeout: 12000 });
    assert.deepStrictEqual((await queueRow(p)).go, []);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await reset(); await o.close(); }
});

// Signed in already (agy login in a terminal): 加入佇列, as any other plan, and no sign-in is started. In the queue it is
// one of the providers a new conversation can be given to, and the quota card names it when the queue is on it.
for (const kind of ['chromium', 'webkit']) for (const view of VIEWS) test('signed in already: 加入佇列, then offered for a new conversation: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: true });
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs, posts } = o;
  const { press, queueIds, said, pick, settings, start, reset } = hands(p);
  try {
    await start(o.port);
    // (not in the queue: not offered for a new conversation)
    await p.waitForFunction(() => Array.isArray(features.queue), null, { timeout: 15000 });
    assert.ok(!(await p.evaluate(() => homeProvRows(() => {}).map((r) => r.title))).some((x) => /Antigravity/.test(x)), 'not in the queue: not offered');
    await settings();
    await pick('antigravity');
    await p.waitForSelector('button[aria-label="加入佇列：' + ROW + '"]', { state: 'attached', timeout: 12000 });
    const rows = await addRows(p);
    assert.deepStrictEqual(rows.map((r) => r.name), [ROW]);
    assert.deepStrictEqual(rows[0].buttons, [{ text: '加入佇列', label: '加入佇列：' + ROW, off: false, plain: false, over: false }], 'the one button, coloured, inside the window: ' + rows[0].text);
    assert.ok(rows[0].text.includes('登入：' + MAIL), 'who is signed in is said: ' + rows[0].text);
    assert.strictEqual(await p.locator('[data-loginadd]').count(), 0, 'no sign-in is offered');
    await press('button[aria-label="加入佇列：' + ROW + '"]');
    await said(/已加入「Antigravity」，排在接力佇列最後/);
    assert.deepStrictEqual(await queueIds(), ['claude:default', 'antigravity:google']);
    assert.deepStrictEqual(st.seen, [], 'no sign-in was started');
    assert.ok(!posts.some((x) => typeof x.login === 'string'), 'none asked for: ' + JSON.stringify(posts));
    await p.waitForFunction((mail) => { const b = document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'); return !!b && b.parentElement.textContent.includes(mail); }, MAIL, { timeout: 12000 });
    const q = await queueRow(p);
    assert.deepStrictEqual(q.go, [], 'signed in: nothing to sign in by on its line');
    assert.deepStrictEqual(q.over, []); assert.ok(q.wide <= 1);

    // ── a new conversation: Antigravity is in the list of who to give it to, and picking it is said on the box ──
    await p.evaluate(() => goPlace('new'));
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.waitForFunction(() => (features.queue || []).some((i) => i.provider === 'antigravity'), null, { timeout: 20000 });
    await p.waitForSelector('.home-to', { state: 'attached', timeout: 8000 });
    await press('.home-to');
    await p.waitForSelector('.home-pick .lrow', { state: 'attached', timeout: 8000 });
    const menu = await p.evaluate(() => {
      const w = document.documentElement.clientWidth;
      return [...document.querySelectorAll('.home-pick .lrow')].map((r) => ({ title: (r.querySelector('b') || {}).textContent, sub: (r.querySelector('small') || {}).textContent || '', label: r.getAttribute('aria-label'), idle: r.classList.contains('idle'), over: r.getBoundingClientRect().right > w + 1 }));
    });
    const mine = menu.find((r) => r.title === 'Antigravity');
    assert.ok(mine, 'listed by its name: ' + JSON.stringify(menu.map((r) => r.title)));
    assert.match(mine.sub, /Google 的 Antigravity，用 Google 帳號登入/, mine.sub);
    assert.strictEqual(mine.idle, false, 'it can be picked'); assert.strictEqual(mine.over, false);
    assert.ok(!menu.some((r) => r.title !== 'Antigravity' && /Antigravity/.test(r.sub) && /Gemini|Codex|Copilot/.test(r.title)), 'not under another provider\'s row');
    await p.evaluate(() => { [...document.querySelectorAll('.home-pick .lrow')].find((r) => (r.querySelector('b') || {}).textContent === 'Antigravity').click(); });
    await p.waitForFunction(() => /Antigravity/.test((document.querySelector('.home-to .lbl') || {}).textContent || ''), null, { timeout: 8000 });
    const box = await p.evaluate(() => ({ lbl: document.querySelector('.home-to .lbl').textContent, aria: document.querySelector('.home-to').getAttribute('aria-label'), ph: document.getElementById('homeAsk').placeholder, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    assert.match(box.lbl, /^新對話 · Antigravity · /, box.lbl);
    assert.match(box.aria, /^要交給誰：用 Antigravity 在 /, box.aria);
    assert.strictEqual(box.ph, '跟 Antigravity 說要做什麼，按 Enter 開始');
    assert.ok(box.wide <= 1, 'the page is not wider than the window: ' + box.wide);

    // ── the queue on Antigravity: the quota card under the list is named for it ──
    const sw = await p.evaluate(async () => { const x = await api('/api/accounts', { switchItem: 'antigravity:google' }); return { ok: x.ok, error: x.data && x.data.error }; });
    assert.deepStrictEqual(sw, { ok: true, error: undefined }, 'the board switched to it');
    await p.evaluate(() => loadSideQuota());
    await p.waitForFunction(() => { const n = document.querySelector('#sideQuota .sa-name'); return !!n && n.textContent === 'Antigravity'; }, null, { timeout: 12000 });
    const card = await p.evaluate(() => { const c = document.getElementById('sideQuota'); return { name: c.querySelector('.sa-name').textContent, text: c.textContent, hidden: c.hidden }; });
    assert.strictEqual(card.name, 'Antigravity', 'the card says whose it is');
    assert.doesNotMatch(card.text, /Gemini|Codex|Copilot/, 'and no other provider\'s name is on it: ' + card.text);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await reset(); await o.close(); }
});

// agy is not on this computer: the add list says how to install it - the board's own words, the two addresses links to
// press - with 重新檢查 to look again, and nothing to sign in or add by. Installed meanwhile: 重新檢查 finds it.
for (const kind of ['chromium', 'webkit']) for (const view of VIEWS) test('agy is not installed: how to install is said, no sign-in is offered: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: null, installed: false });
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs, posts } = o;
  const { press, queueIds, toast, pick, settings, start, reset } = hands(p);
  try {
    await start(o.port);
    await p.waitForFunction(() => !!(features.antigravity && features.antigravity.installed === false), null, { timeout: 15000 });
    assert.strictEqual(await p.evaluate(() => features.antigravity.installHint), INSTALL_HINT, 'the board\'s own hint reached the page');
    await settings();
    await pick('antigravity');
    await p.waitForSelector('[data-installhow="antigravity"]', { state: 'attached', timeout: 12000 });
    let rows = await addRows(p);
    assert.deepStrictEqual(rows.map((r) => r.name), [ROW]);
    const how = rows[0].install;
    assert.ok(how.shown && how.text.includes(INSTALL_HINT.replace(/。+$/, '')), 'the board\'s hint, whole: ' + how.text);
    assert.deepStrictEqual(how.links, ['https://antigravity.google/cli/install.ps1', 'https://antigravity.google/cli/install.sh'].map((u) => ({ text: u, href: u, target: '_blank', rel: 'noopener noreferrer', shown: true, over: false })), 'the two addresses are links, each opened in its own tab, inside the window');
    assert.strictEqual(how.more, 0, 'a line with a link in it is not folded behind 更多');
    assert.ok(how.cut <= 1, 'and none of it is cut off: ' + how.cut);
    assert.deepStrictEqual(rows[0].buttons, [{ text: '重新檢查', label: '重新檢查裝好了沒：' + ROW, off: false, plain: false, over: false }], 'looking again is the one thing to press');
    assert.strictEqual(await p.locator('[data-loginadd], [data-aglogin], button[aria-label^="加入佇列："]').count(), 0, 'no sign-in and no 加入佇列');
    assert.deepStrictEqual(rows[0].over, [], 'nothing of the row runs out of the window'); assert.ok(rows[0].wide <= 1, 'the row is not wider than its box: ' + rows[0].wide);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, 'the page is not wider than the window');
    // 重新檢查, still not there: said
    await press('button[aria-label="重新檢查裝好了沒：' + ROW + '"]');
    await toast(/^還是沒找到 Antigravity CLI。剛裝好的話，等一分鐘再檢查一次$/);
    // the board refuses a new conversation by it, with the same hint (what the first page shows when it is picked by hand)
    const no = await p.evaluate(async (cwd) => { const x = await api('/api/new', { cwd, provider: 'antigravity' }); return { status: x.status, code: x.data && x.data.code, hint: x.data && x.data.installHint }; }, WORK);
    assert.deepStrictEqual(no, { status: 400, code: 'provider-not-installed', hint: INSTALL_HINT });
    // installed meanwhile: 重新檢查 finds it, and the row is the signed-out one - 登入並加入
    st.installed = true; st.agIn = false;
    await p.waitForSelector('button[aria-label="重新檢查裝好了沒：' + ROW + '"]:not([disabled])', { state: 'attached', timeout: 8000 });
    await press('button[aria-label="重新檢查裝好了沒：' + ROW + '"]');
    await toast(/^Antigravity 裝好了，可以加入佇列$/);
    await p.waitForSelector('[data-loginadd="antigravity"]', { state: 'attached', timeout: 12000 });
    rows = await addRows(p);
    assert.deepStrictEqual(rows[0].buttons.map((b) => b.text), ['重新檢查', '登入並加入']);
    assert.strictEqual(rows[0].install, null, 'installed: how to install is not said any more');
    assert.deepStrictEqual(await queueIds(), ['claude:default']);
    assert.deepStrictEqual(st.seen, [], 'no sign-in was started');
    assert.ok(!posts.some((x) => typeof x.login === 'string'), JSON.stringify(posts));

    // ── in the queue, then gone from this computer: its line says how to install (links) and has no sign-in; picked for a
    // new conversation, the first page says how to install instead of picking it ──
    st.agIn = true;
    const put = await p.evaluate(async () => { const x = await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'antigravity', accountId: 'google', enabled: true }] }); return { ok: x.ok, error: x.data && x.data.error }; });
    assert.deepStrictEqual(put, { ok: true, error: undefined });
    st.installed = false;
    await settings();
    await p.waitForFunction(() => { const b = document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'); return !!b && b.parentElement.querySelectorAll('a').length === 2; }, null, { timeout: 20000 });
    const q = await queueRow(p);
    assert.ok(q.text.includes(INSTALL_HINT.replace(/。+$/, '')), q.text);
    assert.deepStrictEqual(q.links, ['https://antigravity.google/cli/install.ps1', 'https://antigravity.google/cli/install.sh'].map((u) => ({ href: u, shown: true, over: false })));
    assert.deepStrictEqual(q.go, [], 'not installed: no sign-in on its line');
    assert.deepStrictEqual(q.over, [], 'nothing of the line runs out of the window'); assert.ok(q.wide <= 1, 'the page is not wider than the window: ' + q.wide);
    await p.evaluate(() => goPlace('new'));
    await p.waitForSelector('#homeAsk', { timeout: 20000 });
    await p.waitForFunction(() => (features.queue || []).some((i) => i.provider === 'antigravity' && i.installed === false), null, { timeout: 20000 });
    await press('.home-to');
    await p.waitForSelector('.home-pick .lrow', { state: 'attached', timeout: 8000 });
    await p.evaluate(() => { [...document.querySelectorAll('.home-pick .lrow')].find((r) => (r.querySelector('b') || {}).textContent === 'Antigravity').click(); });
    await toast(/這台電腦還沒裝 Antigravity CLI（agy）/);
    assert.doesNotMatch(await p.evaluate(() => (document.querySelector('.home-to .lbl') || {}).textContent || ''), /Antigravity/, 'not picked');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { st.installed = true; await reset(); await o.close(); }
});

// The page is the newest on disk; the board still running may be one from before Antigravity (it is restarted by hand).
// That board does not know the provider: no button that would send it an Antigravity sign-in is drawn, and Gemini's
// panel does not send a personal account to a plan that board cannot add.
for (const kind of ['chromium', 'webkit']) test('a board from before Antigravity: the page offers no sign-in for it, ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: false });
  const o = await open(kind, { w: 1300 }, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs, posts } = o;
  const { press, pick, settings, start, reset } = hands(p);
  // what that board answers: 'old' - it names no Antigravity anywhere; 'half' - it lists the plan but does not say it signs it in
  let mode = 'old';
  const strip = (j) => {
    if (!j || typeof j !== 'object') return j;
    if (Array.isArray(j.signIns)) j.signIns = j.signIns.filter((x) => x !== 'antigravity');
    if (mode === 'old') for (const k of ['sources', 'queue']) if (Array.isArray(j[k])) j[k] = j[k].filter((i) => i.provider !== 'antigravity');
    return j;
  };
  try {
    await p.route('**/api/accounts*', async (route) => { const r = await route.fetch(); let j = null; try { j = await r.json(); } catch (e) {} if (!j) return route.fulfill({ response: r }); return route.fulfill({ response: r, json: strip(j) }); });
    await start(o.port);
    await settings();
    await press('button:text("加入帳號")');
    await p.waitForSelector('[data-addkind="gemini"]', { state: 'attached', timeout: 8000 });
    assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('[data-addkind]')].map((b) => b.dataset.addkind)), ['claude', 'codex', 'copilot', 'gemini'], 'no Antigravity row: it would lead to a list with nothing in it');
    // Gemini's panel on that board: the sentence it had, which names no Antigravity plan
    await press('[data-addkind="gemini"]');
    await p.waitForSelector('[data-loginadd="gemini"]', { state: 'attached', timeout: 12000 });
    await press('[data-loginadd="gemini"]');
    await p.waitForSelector('[data-gmwho]', { state: 'attached', timeout: 8000 });
    assert.strictEqual(await p.evaluate(() => document.querySelector('[data-gmwho]').textContent), GM_WHO_OLD, 'as before: no plan that board cannot add is named');
    await p.evaluate(() => { [...document.querySelectorAll('.pathrow button')].find((x) => x.textContent === '取消').click(); });
    await p.waitForFunction(() => !document.querySelector('.acct-login'), null, { timeout: 8000 });
    // ...and on a board that lists the plan without saying it signs it in: added the way that board knows, no sign-in
    // (agy has not said whether it is signed in, as in Gemini's test of an older board: a plan known to be signed out is refused by the board itself)
    mode = 'half'; st.agIn = null;
    await settings();
    await pick('antigravity');
    const rows = await addRows(p);
    assert.deepStrictEqual(rows.map((r) => [r.name, r.waiting, r.buttons.map((b) => b.text)]), [[ROW, false, ['加入佇列']]], 'not waited for, not signed in by this page');
    assert.strictEqual(await p.locator('[data-loginadd], [data-aglogin], [data-agrecheck]').count(), 0, 'no Antigravity sign-in is offered');
    await press('button[aria-label="加入佇列：' + ROW + '"]');
    await p.waitForFunction(() => !!document.querySelector('button[data-qact="up"][data-qid^="antigravity:"]'), null, { timeout: 8000 })
      .catch(async (e) => { throw new Error('the plan did not get a line in the queue; the page said: ' + (await p.evaluate(() => (document.getElementById('said') || {}).textContent)) + ' / ' + e.message); });
    await p.waitForTimeout(2600);   // (longer than the page waits before looking again at a CLI that has not said)
    assert.deepStrictEqual((await queueRow(p)).go, [], 'nor on its line of the queue');
    assert.deepStrictEqual(st.seen, [], 'no Antigravity sign-in was started');
    assert.ok(!posts.some((x) => (typeof x.login === 'string' && x.provider === 'antigravity') || x.recheck === 'antigravity'), 'nothing that names an Antigravity sign-in was sent: ' + JSON.stringify(posts));
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await p.unroute('**/api/accounts*').catch(() => {}); await reset(); await o.close(); }
});

// ...while this board, which signs Antigravity in, has Gemini's panel send a personal account there
test('Gemini\'s panel on this board names the Antigravity plan for a personal account', async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: false });
  const o = await open('chromium', { w: 390, touch: true }, st);
  if (!o) return t.skip('no chromium here');
  const { p, errs } = o;
  const { press, pick, settings, start, reset } = hands(p);
  try {
    await start(o.port);
    await settings();
    await pick('gemini');
    await p.waitForSelector('[data-loginadd="gemini"]', { state: 'attached', timeout: 12000 });
    await press('[data-loginadd="gemini"]');
    await p.waitForSelector('[data-gmwho]', { state: 'attached', timeout: 8000 });
    const who = await p.evaluate(() => { const k = document.querySelector('[data-gmwho]'), w = document.documentElement.clientWidth, r = k.getBoundingClientRect(); return { text: k.textContent, shown: r.width > 0 && r.height > 0, over: r.right > w + 1, folds: k.classList.contains('hint') || !!k.querySelector('.help-more'), wide: document.documentElement.scrollWidth - w }; });
    assert.deepStrictEqual(who, { text: GM_WHO_NEW, shown: true, over: false, folds: false, wide: who.wide }, 'said whole, in plain text');
    assert.ok(who.wide <= 1, 'the page is not wider than the window: ' + who.wide);
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await reset(); await o.close(); }
});

// A conversation run by Antigravity, on the page: named in the list, the heading and the figures; what the board does not
// do for it is either not offered or said in the board's own words. One run by a provider this page does not know
// ('newcomer') is said by that id everywhere - never as Claude, Codex, Copilot, Gemini or Antigravity.
for (const kind of ['chromium', 'webkit']) for (const view of VIEWS) test('an Antigravity conversation, and one of a provider the page does not know: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const st = fresh({ agIn: true });
  const o = await open(kind, view, st);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  // the conversation NID is told to the page as run by 'newcomer' (every answer that lists it)
  const rename = (x) => { if (Array.isArray(x)) x.forEach(rename); else if (x && typeof x === 'object') { if (x.sessionId === NID && x.provider) { x.provider = 'newcomer'; delete x.agyUsage; } for (const v of Object.values(x)) if (v && typeof v === 'object') rename(v); } return x; };
  const goTo = async (sid) => {
    await p.goto('about:blank');   // (a hash change alone would not load the list again)
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.querySelector('#foot textarea'), null, { timeout: 20000 });
    await p.waitForFunction(() => { const b = document.getElementById('info'); return !!b && !!b.querySelector('.chips') && b.querySelector('.chips').children.length >= 3; }, null, { timeout: 20000 });
  };
  // what the page drew of the conversation on screen
  const drawn = () => p.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const head = document.getElementById('head'), info = document.getElementById('info'), ml = document.getElementById('modeLine');
    const sub = head.querySelector('.who .s');
    features.fork = true; drawHeadNow();   // (開分身 is behind a setting: switched on here, so that its absence is the conversation's own)
    return {
      sub: sub ? sub.textContent : '', mode: ml ? ml.textContent : '', modeTitle: ml ? ml.title : '',
      acts: [...document.querySelectorAll('#head button')].map((b) => b.textContent),
      chips: [...info.querySelectorAll('.chips > *')].map((c) => ({ text: c.textContent.replace(/\s+/g, ' ').trim(), title: c.title || '', bar: (() => { const b = c.querySelector('[role="progressbar"]'); return b ? b.getAttribute('aria-valuenow') : null; })() })),
      modelBtn: info.querySelectorAll('.modelbtn').length,
      ph: document.querySelector('#foot textarea').placeholder,
      wide: document.documentElement.scrollWidth - w,
    };
  });
  const tags = () => p.evaluate((ids) => ids.map((id) => { const b = document.querySelector('#list .item[data-sid="' + id + '"]'), by = b && b.querySelector('.by'); return by ? { word: by.textContent, cls: by.className } : (b ? { word: '', cls: '' } : null); }), [KID, AID, NID]);
  try {
    await p.route('**/api/sessions*', async (route) => { const r = await route.fetch(); let j = null; try { j = await r.json(); } catch (e) {} if (!j) return route.fulfill({ response: r }); return route.fulfill({ response: r, json: rename(j) }); });
    // ── the Antigravity conversation ──
    await goTo(AID);
    await p.waitForFunction((ids) => ids.every((id) => !!document.querySelector('#list .item[data-sid="' + id + '"] .m')), [KID, AID, NID], { timeout: 20000 });
    await p.waitForFunction((id) => !!document.querySelector('#list .item[data-sid="' + id + '"] .by'), AID, { timeout: 20000 });
    const tg = await tags();
    assert.deepStrictEqual(tg[1], { word: 'made-up-model-3', cls: 'by model' }, 'the list says its model: not the one the queue is at');
    assert.deepStrictEqual(tg[2], { word: 'newcomer', cls: 'by model' }, 'no model known: whose it is; one the page does not know: its own id, not another provider\'s name');
    assert.ok(!tg[0] || !/Antigravity|newcomer|Gemini|Codex|Copilot/.test(tg[0].word), 'Claude\'s own is not tagged as another\'s: ' + JSON.stringify(tg[0]));
    let d = await drawn();
    assert.match(d.sub, / · made-up-model-3 · 在看板裡 · /, 'the heading says who runs it: ' + d.sub);
    assert.strictEqual(d.mode, 'Antigravity 授權照它自己的設定，要核准時會在這裡跳授權卡');
    assert.match(d.modeTitle, /授權卡就出現在這個對話裡，只能選「是」（只放行這一步）或「否」/, d.modeTitle);
    assert.doesNotMatch(d.mode + d.modeTitle, /Claude|Codex|Copilot|Gemini/, 'nothing of another provider\'s modes: ' + d.modeTitle);
    const chipOf = (dd, re) => dd.chips.find((c) => re.test(c.text));
    assert.deepStrictEqual(chipOf(d, /^花費/).text, '花費 未知'); assert.match(chipOf(d, /^花費/).title, /^Antigravity 沒有回報這個對話花了多少錢/);
    assert.match(chipOf(d, /^用量/).text, /^用量 .*tokens$/, 'its own usage record is drawn: ' + chipOf(d, /^用量/).text);
    assert.match(chipOf(d, /^用量/).title, /共 2 輪。Antigravity 回報的數字，不進戰情室的 Claude 帳$/, chipOf(d, /^用量/).title);
    assert.deepStrictEqual(chipOf(d, /^模型/).text, '模型 made-up-model-3', 'the model it reported');
    assert.match(chipOf(d, /^模型/).title, /這個對話由 Antigravity 執行，模型是它自己回報的（看板不在這裡換）/);
    assert.strictEqual(d.modelBtn, 0, 'shown, not chosen here: no model picker');
    const cx = chipOf(d, /^context/);
    assert.ok(cx && cx.bar === '5' && /5%/.test(cx.text), 'the context gauge, 5 000 of 100 000: ' + JSON.stringify(cx));
    assert.match(cx.title, /^最近一次 Antigravity 回報的 context 用量，除以這個模型的上限。$/, cx.title);
    assert.deepStrictEqual(chipOf(d, /^壓縮/).text, '壓縮 未知'); assert.match(chipOf(d, /^壓縮/).title, /^Antigravity 沒有回報壓縮次數/);
    for (const c of d.chips) assert.doesNotMatch(c.text + c.title.replace(/戰情室的 Claude 帳/, ''), /Claude|Codex|Copilot|Gemini/, 'no other provider is named on its figures: ' + JSON.stringify(c));
    assert.ok(!d.acts.includes('開分身') && !d.acts.includes('移到終端機'), 'neither is offered on it: ' + JSON.stringify(d.acts));
    assert.ok(d.wide <= 1, 'the page is not wider than the window: ' + d.wide);
    // the "/" list: the board's own /btw, answered by Antigravity - and none of Claude Code's commands
    await p.evaluate(() => { const ta = document.querySelector('#foot textarea'); ta.focus(); ta.value = '/'; ta.setSelectionRange(1, 1); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.waitForFunction(() => { const c = document.querySelector('.cmds'); return !!c && !c.hidden && c.querySelectorAll('.cmd').length > 0; }, null, { timeout: 15000 })
      .catch(async (e) => { throw new Error('the "/" list never drew a row: ' + JSON.stringify(await p.evaluate(() => { const c = document.querySelector('.cmds'), ta = document.querySelector('#foot textarea'); return { there: !!c, hidden: c && c.hidden, text: c && c.textContent, box: ta && ta.value, cached: cmdCache.get(active) }; })) + ' / ' + e.message); });
    const cmds = await p.evaluate(() => { const c = document.querySelector('.cmds'), w = document.documentElement.clientWidth; return { rows: c.querySelectorAll('.cmd').length, text: c.textContent, over: c.getBoundingClientRect().right > w + 1 }; });
    assert.strictEqual(cmds.rows, 2, 'two rows, the board\'s own (/btw, /voice): none of Claude Code\'s commands (/login, /mcp, /vim … 只能在終端機用) are listed: ' + cmds.text);
    assert.match(cmds.text, /\/btw/); assert.match(cmds.text, /\/voice/); assert.match(cmds.text, /由看板提供，Antigravity 回答/, cmds.text);
    assert.doesNotMatch(cmds.text, /Claude|Codex|Copilot|Gemini/, cmds.text);
    assert.strictEqual(cmds.over, false, 'the list stays inside the window');
    // (...which a conversation of Claude Code's own still lists: the page's own rule, asked both ways)
    assert.deepStrictEqual(await p.evaluate(() => [matchCommands('', [], {}, false, true).map((c) => c.name).join(), matchCommands('', [], {}, false, false).some((c) => c.terminalOnly)]), ['voice', true]);
    // /btw: answered from the board's log of this conversation by Antigravity's own one-off run (stood in for here) - the
    // answer is on a card, the box is empty, and what the board was asked says who answers and with what
    const ask = (q) => p.evaluate((v) => { const ta = document.querySelector('#foot textarea'); ta.value = v; ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#foot .sendbtn').click(); }, q);
    asides.length = 0; // kept by the file, and this test runs once a browser
    await ask('/btw 剛剛那個欄位叫什麼');
    await p.waitForFunction(() => { const c = document.querySelector('.card.aside'); return !!c && !!c.querySelector('.ab .msg'); }, null, { timeout: 15000 })
      .catch(async (e) => { throw new Error('no answer on the card: ' + JSON.stringify(await p.evaluate(() => { const c = document.querySelector('.card.aside'); return c ? [c.className, c.textContent] : null; })) + ' / ' + e.message); });
    const aside = await p.evaluate(() => { const c = document.querySelector('.card.aside'), w = document.documentElement.clientWidth; return { failed: c.classList.contains('failed'), q: c.querySelector('.aq').textContent, body: c.querySelector('.ab').textContent, bold: (c.querySelector('.ab strong') || {}).textContent || '', top: c.querySelector('.ah span').textContent, foot: c.querySelector('.foot').textContent, box: document.querySelector('#foot textarea').value, over: c.getBoundingClientRect().right > w + 1 }; });
    assert.deepStrictEqual(aside, { failed: false, q: '剛剛那個欄位叫什麼', body: '欄位叫 made_up_field', bold: 'made_up_field', top: '不記進這個對話，Antigravity 之後不會知道你問過', foot: '2 秒 · 重新整理後這張卡就不在了', box: '', over: false });
    assert.deepStrictEqual(asides, [{ sid: AID, question: '剛剛那個欄位叫什麼', provider: 'antigravity', log: 2 }], 'asked of Antigravity, with the board\'s log of this conversation');
    // ...and one that could not be answered: the board's words in red on its card, the question back in the box
    await p.evaluate(() => document.querySelectorAll('.card.aside').forEach((c) => c.remove()));
    await ask('/btw 找不到的話會怎樣');
    await p.waitForSelector('.card.aside.failed', { state: 'attached', timeout: 15000 });
    const failed = await p.evaluate(() => { const c = document.querySelector('.card.aside.failed'), w = document.documentElement.clientWidth; return { body: c.querySelector('.ab').textContent, red: getComputedStyle(c.querySelector('.ab')).color === getComputedStyle(c).borderTopColor, box: document.querySelector('#foot textarea').value, over: c.getBoundingClientRect().right > w + 1 }; });
    assert.deepStrictEqual(failed, { body: '找不到 Antigravity 這個程式', red: true, box: '/btw 找不到的話會怎樣', over: false });
    await p.evaluate(() => { document.querySelectorAll('.card.aside').forEach((c) => c.remove()); const ta = document.querySelector('#foot textarea'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); });
    // the approval card for what it asks: 是 (this step only) or 否 - drawn by the page's own card from what the board sends for agy
    const perm = await p.evaluate(() => { const e = permCard({ requestId: 'x', tool: 'Bash', text: 'ls', where: 'C:\\proj', scopes: [{ id: 'once', label: '是', note: '只放行這一步。' }] }); return { text: e.textContent, btns: [...e.querySelectorAll('button')].map((b) => b.textContent) }; });
    assert.deepStrictEqual(perm.btns, ['是', '否'], 'allow this once, or refuse: ' + perm.text);
    assert.match(perm.text, /Antigravity/, 'the card says who is asking: ' + perm.text);
    assert.doesNotMatch(perm.text, /Claude|Codex|Copilot|Gemini|之後不要再問/, perm.text);

    // ── the conversation of a provider the page does not know: by its own id, and nothing of another's ──
    await goTo(NID);
    d = await drawn();
    assert.match(d.sub, / · newcomer · 在看板裡 · /, d.sub);
    assert.strictEqual(d.mode, 'newcomer 授權照它自己的設定');
    assert.match(d.modeTitle, /看板不另外卡，也不知道 newcomer 什麼時候會先問你、在哪裡改：照它自己的設定。/, d.modeTitle);
    assert.deepStrictEqual(chipOf(d, /^用量/), { text: '用量 未知', title: '看板不知道 newcomer 怎麼回報用量，不估計', bar: null });
    assert.match(chipOf(d, /^模型/).title, /這個對話由 newcomer 執行/);
    assert.strictEqual(d.modelBtn, 0);
    assert.ok(!d.acts.includes('開分身') && !d.acts.includes('移到終端機'), JSON.stringify(d.acts));
    for (const s of [d.sub, d.mode, d.modeTitle, d.ph].concat(d.chips.map((c) => c.text + ' ' + c.title))) assert.doesNotMatch(s, /Claude|Codex|Copilot|Gemini|Antigravity/, 'no known provider\'s name stands in for it: ' + s);
    assert.strictEqual(await p.evaluate(() => provWord('newcomer')), 'newcomer');

    // ── Claude's own, to compare with: what was absent above is there (so its absence was the conversation's, not the test's) ──
    await goTo(KID);
    d = await drawn();
    assert.ok(d.acts.includes('開分身') && d.acts.includes('移到終端機'), 'offered on Claude\'s: ' + JSON.stringify(d.acts));
    assert.strictEqual(d.modelBtn, 1, 'and its model is chosen here');
    assert.doesNotMatch(d.sub, /Antigravity|newcomer/, d.sub);

    // ── the settings: the asset ledger has a column for Antigravity (2026-12-28) - one of the providers to pick - and no
    // smoke check for it; asked directly to run one, the board says why ──
    await p.evaluate(() => goPlace('settings'));
    await p.waitForFunction(() => { const h = document.getElementById('setAssets'); return !!h && !/讀取清冊中/.test(h.parentElement.textContent) && h.parentElement.textContent.length > 200; }, null, { timeout: 30000 });
    const ledger = await p.evaluate(() => document.getElementById('setAssets').parentElement.textContent);
    assert.deepStrictEqual(await p.evaluate(() => [...document.getElementById('setAssets').parentElement.querySelectorAll('.seg button')].map((b) => b.textContent)),
      ['Codex', 'Copilot', 'Gemini', 'Antigravity'], 'one of the providers the ledger is drawn for: ' + ledger.slice(0, 200));
    const asked = await p.evaluate(async (sid) => {
      const v = await api('/api/assets/verify', { provider: 'antigravity' }), c = await api('/api/commands?sid=' + sid);
      return { verify: [v.status, v.data && v.data.error], commands: ((c.data && c.data.commands) || []).map((x) => x.name) };
    }, AID);
    assert.deepStrictEqual(asked, { verify: [400, require(SB + '/lib/assets').NO_VERIFY.antigravity], commands: ['btw'] });
    assert.match(asked.verify[1], /^Antigravity 這一欄沒有實測按鈕/);
    // ── the war room. Antigravity has a row of its own (2026-12-28: asked of the board's own counting, with a conversation that
    // has usage - before, it made none). The cards are drawn from the rows the board sends - so the one sent for Antigravity,
    // or for a provider the page does not know, is named for its own provider, never lent another's name ──
    const ym = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })();
    assert.deepStrictEqual(require(SB + '/lib/provider-usage').aggregate([{ sessionId: AID, provider: 'antigravity', agyUsage: { input: 1200, cached: 200, output: 300, thoughts: 0, total: 1500, turns: 2 } }], ym, null, null, null, null).rows.map((r) => r.provider), ['claude', 'codex', 'copilot', 'gemini', 'antigravity'], 'the month\'s rows: one for Antigravity, after the others');
    {
      const z = { in: 0, out: 0, cw: 0, cr: 0 }, total = Object.assign({}, z, { tok: 9000, cost: 12.5, n: 42 });
      const row = (provider, tokens) => ({ provider, tokens, credits: null, premiumRequests: null, turns: 3, conversations: 1, legacy: 0, list: [] });
      const month = (m) => ({ ok: true, priced: true, month: m, computedAt: Date.now(), from: Date.now() - 86400000 * 3, daysInMonth: 31, total, sessionCount: 1, records: 42, days: Array.from({ length: 31 }, (_, i) => Object.assign({ day: i + 1, cost: i ? 0 : 12.5, tok: i ? 0 : 9000, n: i ? 0 : 42 }, z)),
        models: [Object.assign({ model: 'claude-x', exact: true, priced: true }, total)], projects: [Object.assign({ id: 'a', name: 'a', path: 'a' }, total)], roles: [], sessions: [],
        providers: { month: m, rows: [{ provider: 'claude', tokens: 9000, calls: 42 }, row('antigravity', 1500), row('newcomer', 700)] } });
      await p.route('**/api/usage?*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(month(new URL(r.request().url()).searchParams.get('month'))) }));
      await p.evaluate(() => { drawWar(); return loadUsage(true); });
      await p.waitForSelector('#month .wprov', { state: 'attached', timeout: 30000 });
      const w = await p.evaluate(() => document.documentElement.clientWidth);
      const cards = await p.evaluate(() => [...document.querySelectorAll('#month .wprov')].map((b) => ({ name: b.querySelector('.nm').textContent, over: b.getBoundingClientRect().right > document.documentElement.clientWidth + 1 })));
      assert.deepStrictEqual(cards.map((c) => c.name), ['Claude', 'Antigravity', 'newcomer'], 'each by its own name');
      assert.ok(cards.every((c) => !c.over), 'inside the window (' + w + '): ' + JSON.stringify(cards));
      // the one picked: its page says whose figures they are, by that name
      await p.evaluate(() => { [...document.querySelectorAll('#month .wprov')].find((b) => b.querySelector('.nm').textContent === 'Antigravity').click(); });
      await p.waitForFunction(() => /Antigravity 的 tokens/.test(document.getElementById('month').textContent), null, { timeout: 15000 });
      const mine = await p.evaluate(() => { const m = document.getElementById('month'); return { kpi: [...m.querySelectorAll('.kpi .l')].map((k) => k.textContent), note: (m.querySelector('.table-note') || {}).textContent || '', wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      assert.ok(mine.kpi.some((k) => /^Antigravity 的 tokens/.test(k)), JSON.stringify(mine.kpi));
      assert.doesNotMatch(mine.kpi.join(' ') + mine.note, /Codex|Copilot|Gemini|newcomer/, 'no other provider is named on its page: ' + mine.note);
      assert.ok(mine.wide <= 1, 'the page is not wider than the window: ' + mine.wide);
      await p.unroute('**/api/usage?*');
    }
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await p.unroute('**/api/sessions*').catch(() => {}); await o.close(); }
});
