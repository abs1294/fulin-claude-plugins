'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/queue-mark.test.js
// A conversation run by another than the one the relay queue is at now is marked (asked 2026-12-28: 「目前執行中的模型若與接力佇列不同
// 要有標示」, 「直接標給我現在是甚麼ai模型」): every conversation is labelled with its model, in amber when it is not the
// queue's, and the heading says both; the mark is gone at once when the queue is switched. Read off the page in a real browser - headless, no window - over a made-up home; no program is started.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-queuemark-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude'), WORK = path.join(HOME, 'work');
for (const d of ['session-board', 'sessions', 'projects/work', 'session-board/accounts/acc2']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
fs.mkdirSync(WORK);
const KID = '33333333-3333-4444-5555-111111111111', XID = '33333333-3333-4444-5555-222222222222', HID = '33333333-3333-4444-5555-333333333333', UID = '33333333-3333-4444-5555-444444444444', PID = '33333333-3333-4444-5555-555555555555', LID = '33333333-3333-4444-5555-666666666666';
const log = [{ role: 'user', text: '看一下', at: Date.now() - 40000 }, { role: 'assistant', text: '好', at: Date.now() - 39000 }];
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: KID, cwd: WORK, title: 'claude conv', createdAt: Date.now() - 60000 },
  { sessionId: XID, cwd: WORK, title: 'codex conv', createdAt: Date.now() - 50000, provider: 'codex', log, modelSeen: 'made-up-codex-1' },
  { sessionId: UID, cwd: WORK, title: 'codex, no model yet', createdAt: Date.now() - 48000, provider: 'codex', log },
  { sessionId: PID, cwd: WORK, title: 'copilot, picks by itself', createdAt: Date.now() - 47000, provider: 'copilot', log, modelSeen: 'auto' },
  { sessionId: LID, cwd: WORK, title: 'a long name', createdAt: Date.now() - 46000, provider: 'codex', log, modelSeen: 'a-made-up-model-with-a-rather-long-name-indeed' },
  { sessionId: HID, cwd: WORK, title: 'handed over', createdAt: Date.now() - 45000, provider: 'codex', log, handedOff: { to: 'x', at: Date.now() - 1000 } },
]));
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acc2', name: '公司帳號' }], current: 'default', currentItem: 'claude:default',
  queue: [{ provider: 'claude', accountId: 'default' }, { provider: 'claude', accountId: 'acc2', label: '公司帳號' }, { provider: 'codex', accountId: 'plus' }] }));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', KID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: KID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: '看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: KID, timestamp: new Date(Date.now() - 49000).toISOString(), message: { id: 'm1', model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: '好' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'accounts', 'acc2', '.credentials.json'), '{}');   // (there: signed in, as far as the board looks)
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no program is started in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [], procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const yes = () => ({ loggedIn: true, kind: '', email: '', plan: '' }), none = () => null;
const who = { claude: yes, codex: yes, copilot: none, gemini: none, geminiKept: none, geminiAnswer: async () => null, antigravity: none, antigravityKept: none, antigravityAnswer: async () => null, settle: () => Promise.resolve(), forget() {}, forgetClaude() {} };

for (const view of [{ name: 'desktop', w: 1300 }, { name: 'phone', w: 390, touch: true }]) test('run by another than the queue\'s current one: marked (' + view.name + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, who, codexBin: () => '/made-up/codex', copilotBin: () => '', geminiBin: () => '', agyBin: () => '',
      remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
    const goTo = async (sid) => { await p.goto('about:blank'); await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => document.querySelector('#foot textarea') && sideQuotaData && document.querySelector('#head .who .s'), null, { timeout: 20000 }); };
    const tags = () => p.evaluate((ids) => ids.map((id) => [...document.querySelectorAll('#list .item[data-sid="' + id + '"] .by')].map((x) => x.textContent + (x.classList.contains('offq') ? '!' : '')).join('|')), [KID, XID, HID]);
    const head = () => p.evaluate(() => { const x = document.querySelector('#head .offq'); if (!x) return null; const r = x.getBoundingClientRect(); return { text: x.textContent, cut: x.scrollWidth > x.clientWidth + 1, out: r.right > document.documentElement.clientWidth + 1 || r.width < 1, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
    const switchTo = async (id) => { const r = await p.evaluate(async (i) => { const x = await api('/api/accounts', { switchItem: i }); sideQuotaData = Object.assign({}, sideQuotaData, x.data); drawSideQuota(); return x.ok || JSON.stringify(x.data).slice(0, 300); }, id); assert.strictEqual(r, true, 'switched to ' + id); };

    // the queue on Claude: the Codex one is marked, Claude's and the one handed over are not
    await goTo(XID);
    assert.deepStrictEqual(await tags(), ['Opus 5.5', 'Codex|made-up-codex-1!', '已交接']);
    let h = await head();
    assert.strictEqual(h.text, '現在用 Codex made-up-codex-1，新對話會用 Claude · 預設帳號');
    assert.ok(!h.cut && !h.out && h.wide <= 1, 'said whole, inside the window: ' + JSON.stringify(h));
    if (!view.touch) {
      const row = await p.evaluate((id) => { const x = document.querySelector('#list .item[data-sid="' + id + '"]'), k = x.querySelector('.offq'), r = k.getBoundingClientRect(), i = x.getBoundingClientRect(), a = getComputedStyle(k), n = getComputedStyle(k.previousElementSibling); return { inside: r.width > 0 && r.right <= i.right, other: a.color !== n.color, title: x.title }; }, XID);
      assert.ok(row.inside && row.other, 'seen on the row, in a colour of its own: ' + JSON.stringify(row)); assert.match(row.title, /現在用 Codex made-up-codex-1，新對話會用 Claude · 預設帳號/);
    }
    // no model known: the provider's own label is the amber one, in its colour and not only by its class; Copilot's 'auto' in words
    const colour = (id, sel) => p.evaluate(([i, q]) => getComputedStyle(document.querySelector('#list .item[data-sid="' + i + '"] ' + q)).color, [id, sel]);
    const words = (id) => p.evaluate((i) => [...document.querySelectorAll('#list .item[data-sid="' + i + '"] .by')].map((x) => x.textContent), id);
    assert.deepStrictEqual(await words(UID), ['Codex']); assert.strictEqual(await colour(UID, '.by'), await colour(XID, '.model'), 'amber');
    assert.deepStrictEqual(await words(PID), ['Copilot', '自動選模型']);
    if (!view.touch) assert.ok(await p.evaluate((i) => { const m = document.querySelector('#list .item[data-sid="' + i + '"] .m'), k = m.querySelector('.model').getBoundingClientRect(), g = m.querySelector('.fold').getBoundingClientRect(), b = m.getBoundingClientRect(); return k.width < 160 && g.right < b.right; }, LID), 'a long name leaves room for what stands after it');
    assert.deepStrictEqual(await p.evaluate(() => ['claude-opus-5[1m]', 'claude-opus-5-5[1m]', 'claude-haiku-4-5-20251001', 'claude-opus-4-20250514', 'opus'].map(modelName)), ['Opus 5（1M）', 'Opus 5.5（1M）', 'Haiku 4.5', 'Opus 4', 'Opus']);
    // the queue switched to Codex: at once the other way round
    await switchTo('codex:plus');
    assert.deepStrictEqual(await tags(), ['Opus 5.5!', 'Codex|made-up-codex-1', '已交接']); assert.strictEqual(await head(), null, 'the heading too, without a poll');
    await goTo(KID);
    h = await head(); assert.strictEqual(h.text, '現在用 Opus 5.5，新對話會用 Codex · Plus'); assert.ok(!h.cut && !h.out && h.wide <= 1, JSON.stringify(h));
    // the office says it as well
    await p.evaluate(() => drawOffice());
    await p.waitForFunction((id) => document.querySelector('.desk[data-sid="' + id + '"] .ds'), KID, { timeout: 10000 });
    const desk = (id) => p.evaluate((i) => document.querySelector('.desk[data-sid="' + i + '"] .ds').textContent, id);
    assert.match(await desk(KID), /看板 · Opus 5\.5 · /); assert.match(await desk(XID), /看板 · Codex made-up-codex-1 · /);
    // both Claude: marked only while its process still runs under the other account
    await switchTo('claude:acc2');
    const c = channels.get(KID); c.proc = { pid: 0, kill() {}, stdin: { end() {}, write() {} } }; c.accountId = 'default';
    await goTo(KID);
    await p.waitForFunction((id) => !!document.querySelector('#list .item[data-sid="' + id + '"] .offq'), KID, { timeout: 10000 });
    h = await head(); assert.strictEqual(h.text, '現在用「預設帳號」的 Opus 5.5，下一則訊息換成「公司帳號」'); assert.ok(!h.cut && !h.out && h.wide <= 1, JSON.stringify(h));
    c.accountId = 'acc2'; await goTo(KID);
    await p.waitForFunction((id) => { const x = document.querySelector('#list .item[data-sid="' + id + '"] .m'); return x && x.textContent && !x.querySelector('.offq'); }, KID, { timeout: 10000 });   // (the board keeps its list for a second)
    await p.waitForFunction(() => !document.querySelector('#head .offq'), null, { timeout: 10000 }); assert.strictEqual(await head(), null);
    c.proc = null;
    await switchTo('claude:default');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});

test('the model of the newest reply, read from the end of a transcript', () => {
  const f = path.join(HOME, 'm.jsonl'), a = (model) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [] } }) + '\n', pad = (n) => JSON.stringify({ type: 'user', message: { content: 'x'.repeat(n) } }) + '\n';
  assert.strictEqual(S.lastModel(path.join(HOME, 'none.jsonl')), '');
  fs.writeFileSync(f, a('claude-opus-5-5') + pad(600 * 1024));
  assert.strictEqual(S.lastModel(f), 'claude-opus-5-5', 'further back than the first look');
  fs.appendFileSync(f, pad(300 * 1024)); assert.strictEqual(S.lastModel(f), 'claude-opus-5-5', 'grown, no reply in the end: as it was');
  fs.appendFileSync(f, a('claude-sonnet-5-6') + a('<synthetic>')); assert.strictEqual(S.lastModel(f), 'claude-sonnet-5-6', 'the board\'s and Claude Code\'s own lines are no model');
});
