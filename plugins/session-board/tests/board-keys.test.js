'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/board-keys.test.js
// The keys and the list's filter, in the real page (public/index.html) served by the real board, in a real browser -
// headless Chromium (or this computer's Chrome or Edge), no window opened. What is held:
//  - the filter keeps its words and the cursor while the list is drawn again by a poll; Esc gives the whole list back;
//  - 等你 N shows only the conversations waiting for you; Ctrl+K (⌘K on a Mac) goes into the filter;
//  - Alt+J goes to the next conversation waiting, round and round;
//  - on a Mac the keys are Control+Option with the letter (Option with a letter types one), in a box too; elsewhere
//    Ctrl+Alt is AltGr and is left alone;
//  - Alt+Y / Alt+N answer the approval card on the screen - 是 only as 只這一次 (a card that offers nothing but wider
//    scopes takes no Alt+Y), not in the card's first moment, not a card out of sight;
//  - with 其他快捷鍵 turned off, none of them does anything.
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-keys-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };   // (the browser keeps the real ones: Edge does not start in a made-up home)
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const test = require('node:test');
const assert = require('node:assert');
const { execSync } = require('child_process');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');

function playwright() {
  try { return require('playwright'); } catch (e) {}
  try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; }
}
let why = '';
async function browser(pw) {
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { return await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); } catch (e) { why = String(e.message || e).split('\n')[0]; } }
  return null;
}
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
// six conversations as the board lists them, the second and the fifth waiting for you
const NAMES = ['報表匯出', '登入頁改版', '資料庫搬遷', '週報整理', '付款流程', '首頁橫幅'];
const sid = (i) => '0000000' + i + '-0000-4000-8000-00000000000' + i;
const WAIT = [sid(1), sid(4)];
const fake = () => NAMES.concat('已收起的').map((title, i) => ({
  sessionId: sid(i), name: '', addr: '', title, titleSource: 'first-prompt', entrypoint: 'cli', titleCandidates: [title], status: WAIT.includes(sid(i)) ? 'waiting' : 'idle', group: WAIT.includes(sid(i)) ? 'yours' : 'quiet',
  owner: 'board', headless: false, parked: false, pid: 0, since: Date.now() - 60000 * (i + 1), startedAt: 0, kind: 'saved', cwd: path.join(HOME, 'p' + i), folder: 'p' + i, branch: '', chatUrl: '', lastUser: '請看 ' + title, lastAssistant: '',
  hidden: i === 6, next: [], activeAt: Date.now() - 60000 * (i + 1), mode: '', modeDefault: '', modeInherited: false, access: '', accessSource: '', accessDetail: null, model: '', effort: '', modelSeen: '', code: '', saidAt: Date.now() - 60000 * (i + 1),
}));

// the board's key for a letter, by the keyboard in hand: Alt+J here, Control+Option+J on a Mac
const K = async (p, letter) => (await p.evaluate(() => ON_MAC) ? 'Control+Alt+Key' : 'Alt+Key') + letter;
async function board(b, t, prefs, mac) {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels-' + Math.random().toString(36).slice(2) + '.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();   // (the board checks the Host against its own port)
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
  const sent = [];
  await ctx.route('**/api/sessions*', async (route) => {
    const res = await route.fetch({ headers: Object.assign({}, route.request().headers(), { 'x-list-have': '' }) }); const j = await res.json();
    j.sessions = fake(); j.features = j.features || {}; j.features.prefs = Object.assign({}, j.features.prefs, prefs || {}); delete j.listBase; delete j.listOrder;
    await route.fulfill({ response: res, json: j });
  });
  await ctx.route('**/api/permission', async (route) => { sent.push(JSON.parse(route.request().postData())); await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); });
  if (mac) await ctx.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));   // (the page asks which keyboard is in hand)
  await ctx.route('**/api/rename', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"not in this test"}' }).catch(() => {}); });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => document.querySelectorAll('#list .item[data-sid]').length === 6, null, { timeout: 15000 });
  await p.evaluate(() => { for (const x of document.querySelectorAll('.tour, .tour-veil, [class*=tour-]')) if (x.parentElement === document.body) x.remove(); });   // (a newcomer's tour would cover the column)
  const rows = () => p.evaluate(() => [...document.querySelectorAll('#list .item[data-sid]')].map((x) => x.dataset.sid));
  const card = (q) => p.evaluate((q) => { for (const x of document.querySelectorAll('.card.perm')) x.remove(); const c = permCard(q); c.style.cssText = 'position:fixed;top:200px;left:420px;width:600px;z-index:9999'; if (q.away) c.style.top = '-4000px'; document.body.append(c); }, q);
  const until = async (n) => { for (let i = 0; i < 40 && sent.length < n; i++) await p.waitForTimeout(100); };
  return { p, ctx, errs, rows, card, sent, until };
}

test('the filter, 等你, and the keys that go to a conversation waiting', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, errs, rows } = await board(b, t);
  // typed: only what fits, and the box is still yours after the list was drawn again by a poll
  await p.click('#listQ'); await p.keyboard.type('資料庫', { delay: 20 });
  await p.waitForFunction(() => document.querySelectorAll('#list .item[data-sid]').length === 1);
  assert.deepStrictEqual(await rows(), [sid(2)]);
  await p.evaluate(() => poll()); await p.waitForTimeout(300);
  assert.deepStrictEqual(await p.evaluate(() => [document.activeElement.id, document.getElementById('listQ').value]), ['listQ', '資料庫'], 'through a poll: the words and the cursor stay');
  // nothing fits: said so, with the way to search what was said in conversations
  await p.fill('#listQ', '沒有這個字'); await p.waitForFunction(() => document.querySelectorAll('#list .item[data-sid]').length === 0);
  assert.match(await p.evaluate(() => document.getElementById('list').textContent), /沒有符合「沒有這個字」/);
  await p.focus('#listQ'); await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.querySelectorAll('#list .item[data-sid]').length === 6);
  // 等你 2: those two only, and back
  assert.deepStrictEqual(await p.evaluate(() => { const c = document.getElementById('listWait'); return [c.hidden, c.textContent, c.getAttribute('aria-pressed')]; }), [false, '等你 2', 'false']);
  await p.click('#listWait');
  assert.deepStrictEqual((await rows()).sort(), WAIT.slice().sort());
  assert.strictEqual(await p.evaluate(() => document.getElementById('listWait').getAttribute('aria-pressed')), 'true');
  assert.strictEqual(await p.evaluate(() => !!document.querySelector('#list .list-more')), false, '等你 on: no "已隱藏 1 個 · 顯示" under it - pressed, it would show nothing more');
  // the window made narrow (a phone has no 等你 chip: the counts above stand there): the filter goes with its chip, not left on with no way to turn it off
  await p.setViewportSize({ width: 600, height: 900 }); await p.evaluate(() => poll()); await p.waitForTimeout(300);
  assert.deepStrictEqual([(await rows()).length, await p.evaluate(() => listWaitOnly)], [6, false], 'no chip, no 等你 filter');
  await p.setViewportSize({ width: 1300, height: 900 }); await p.evaluate(() => poll()); await p.waitForTimeout(300);
  assert.strictEqual(await p.evaluate(() => !!document.querySelector('#list .list-more')), true, 'nothing filtered: the hidden one is offered as before');
  await p.click('#listWait');
  await p.click('#listWait');
  assert.strictEqual((await rows()).length, 6);
  // Ctrl+K: into the filter (the Mac's key is ⌘K; this browser says which it is on)
  await p.evaluate(() => document.activeElement.blur());
  await p.keyboard.press(await p.evaluate(() => ON_MAC) ? 'Meta+KeyK' : 'Control+KeyK');
  assert.strictEqual(await p.evaluate(() => document.activeElement.id), 'listQ');
  await p.evaluate(() => document.activeElement.blur());
  // Alt+J: the first waiting in the list's order, the next, and round
  const order = (await rows()).filter((id) => WAIT.includes(id));
  const on = (id) => p.waitForFunction((id) => { const a = document.querySelector('#list .item.active'); return !!a && a.dataset.sid === id; }, id, { timeout: 10000 });
  await p.keyboard.press(await K(p, 'J')); await on(order[0]);
  await p.keyboard.press(await K(p, 'J')); await on(order[1]);
  await p.keyboard.press(await K(p, 'J')); await on(order[0]);
  assert.deepStrictEqual(errs, [], 'nothing broke on the page');
});

test('Alt+Y / Alt+N on the approval card: 是 only as 只這一次, the card on the screen, not in its first moment', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, errs, card, sent, until } = await board(b, t);
  await p.keyboard.press(await K(p, 'J'));   // (the card is a conversation's: one is open)
  await p.waitForFunction(() => view === 'chat' && !!document.querySelector('#list .item.active'), null, { timeout: 10000 });
  await card({ requestId: 'r1', tool: 'Bash', text: 'ls' });
  assert.match(await p.evaluate(() => document.querySelector('.card.perm')._yes.title), new RegExp('（' + (await p.evaluate(() => altWord('Y'))).replace(/\+/g, '\\+') + '）'), 'the button says its key');
  await p.waitForTimeout(700);
  if (!await p.evaluate(() => ON_MAC)) { await p.keyboard.press('Control+Alt+KeyY'); await p.waitForTimeout(500); assert.strictEqual(sent.length, 0, 'Ctrl+Alt is AltGr on many keyboards - typing: not a key of the board'); }
  await card({ requestId: 'r1', tool: 'Bash', text: 'ls' });
  await p.keyboard.press(await K(p, 'Y')); await p.waitForTimeout(250);
  assert.strictEqual(sent.length, 0, 'just come up: a key already on its way does not answer it');
  await p.waitForTimeout(500); await p.keyboard.press(await K(p, 'Y')); await until(1);
  assert.deepStrictEqual([sent[0].requestId, sent[0].allow, sent[0].scope], ['r1', true, undefined]);
  await card({ requestId: 'r2', tool: 'Bash', text: 'rm x' }); await p.waitForTimeout(700);
  await p.keyboard.press(await K(p, 'N')); await until(2);
  assert.deepStrictEqual([sent[1].requestId, sent[1].allow], ['r2', false]);
  // another provider's card with only wider scopes: Alt+Y answers nothing, and says why
  await card({ requestId: 'r3', tool: 'Shell', text: 'x', scopes: [{ id: 'session', label: '是，這次對話都不要再問' }, { id: 'always', label: '是，之後不要再問' }] }); await p.waitForTimeout(700);
  await p.keyboard.press(await K(p, 'Y')); await p.waitForTimeout(800);
  assert.strictEqual(sent.length, 2, 'no 只這一次 on the card: not answered by the key');
  assert.match(await p.evaluate(() => document.getElementById('said').textContent), /只允許這一次/);
  // 只這一次 among wider ones: that one
  await card({ requestId: 'r4', tool: 'Shell', text: 'x', scopes: [{ id: 'session', label: '是，這次對話都不要再問' }, { id: 'once', label: '是' }] }); await p.waitForTimeout(700);
  await p.keyboard.press(await K(p, 'Y')); await until(3);
  assert.deepStrictEqual([sent[2].requestId, sent[2].allow, sent[2].scope], ['r4', true, 'once']);
  // a card not on the screen is not answered
  await card({ requestId: 'r5', tool: 'Bash', text: 'x', away: true }); await p.waitForTimeout(700);
  await p.keyboard.press(await K(p, 'Y')); await p.keyboard.press(await K(p, 'N')); await p.waitForTimeout(800);
  assert.strictEqual(sent.length, 3, 'out of sight: neither key answers it');
  assert.deepStrictEqual(errs, [], 'nothing broke on the page');
});

test('a Mac: Option with a letter types a letter and is left alone; the keys are Control+Option, in the box too; a layer over the page: no key', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, errs, card, sent, until, rows } = await board(b, t, null, true);
  assert.strictEqual(await p.evaluate(() => ON_MAC), true);
  const order = (await rows()).filter((id) => WAIT.includes(id));
  const on = (id) => p.waitForFunction((id) => { const a = document.querySelector('#list .item.active'); return !!a && a.dataset.sid === id; }, id, { timeout: 10000 });
  await p.keyboard.press('Meta+KeyK');
  assert.strictEqual(await p.evaluate(() => document.activeElement.id), 'listQ', '⌘K: into the filter');
  await p.keyboard.press('Control+Alt+KeyJ'); await on(order[0]);
  await p.waitForFunction(() => view === 'chat' && !!document.querySelector('#foot textarea'), null, { timeout: 10000 });
  await card({ requestId: 'r1', tool: 'Bash', text: 'ls' }); await p.waitForTimeout(700);
  assert.match(await p.evaluate(() => document.querySelector('.card.perm')._yes.title), /（Control\+Option\+Y）/, 'the button says the Mac\'s key');
  await p.focus('#foot textarea');   // (where the cursor is as soon as a conversation is opened)
  // Option with the letter alone: typing, in the box - not stopped, nothing answered, nowhere gone
  const stopped = await p.evaluate(() => ['KeyY', 'KeyN', 'KeyJ', 'KeyI'].map((code) => { const e = new KeyboardEvent('keydown', { code, key: '¥', altKey: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; }));
  await p.waitForTimeout(600);
  assert.deepStrictEqual([stopped, sent.length, await p.evaluate(() => document.querySelector('#list .item.active').dataset.sid)], [[false, false, false, false], 0, order[0]]);
  // Control+Option with the letter: the board's, with the cursor still in the box
  await p.keyboard.press('Control+Alt+KeyY'); await until(1);
  assert.deepStrictEqual([sent.length, sent[0] && sent[0].allow], [1, true], 'in the box: Control+Option+Y answers');
  await p.evaluate(() => { for (const x of document.querySelectorAll('.card.perm')) x.remove(); });
  await p.keyboard.press('Control+Alt+KeyJ'); await on(order[1]);
  // something over the page that holds the keyboard (the tour makes what is behind it inert): no key reaches what is behind
  await card({ requestId: 'r2', tool: 'Bash', text: 'ls' }); await p.waitForTimeout(700);
  await p.evaluate(() => { (document.getElementById('app') || document.getElementById('list')).inert = true; });
  await p.keyboard.press('Control+Alt+KeyY'); await p.keyboard.press('Control+Alt+KeyJ'); await p.keyboard.press('Meta+KeyK'); await p.waitForTimeout(700);
  assert.deepStrictEqual([sent.length, await p.evaluate(() => document.querySelector('#list .item.active').dataset.sid), await p.evaluate(() => document.activeElement.id === 'listQ')], [1, order[1], false], 'behind a layer: not answered, nowhere gone, not into the filter');
  assert.deepStrictEqual(errs, []);
});

test('a key is taken only when what it does can be done: the column not on the screen, Ctrl+K stays the browser\'s', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  for (const folded of [false, true]) {
    const { p, ctx, errs } = await board(b, t, { sidebarCollapsed: folded });
    await p.evaluate((id) => openChat(id), sid(1));
    await p.waitForFunction(() => view === 'chat', null, { timeout: 10000 });
    await p.setViewportSize({ width: 600, height: 900 });   // (a narrow window: the conversation fills it, the column is not shown)
    await p.waitForFunction(() => !document.getElementById('listQ').closest('.side').getClientRects().length, null, { timeout: 5000 });
    const r = await p.evaluate(() => { const e = new KeyboardEvent('keydown', { code: 'KeyK', key: 'k', ctrlKey: !ON_MAC, metaKey: ON_MAC, bubbles: true, cancelable: true }); document.dispatchEvent(e); return [e.defaultPrevented, document.activeElement.id === 'listQ', prefs().sidebarCollapsed === true]; });
    assert.deepStrictEqual(r, [false, false, folded], 'column folded before: ' + folded + ' - the key is not taken, the cursor not sent out of sight, the fold not changed');
    assert.deepStrictEqual(errs, []); await ctx.close();
  }
});

test('the column folded on a wide window: Ctrl+K unfolds it and goes into the filter', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, ctx, errs } = await board(b, t, { sidebarCollapsed: true });
  await ctx.route('**/api/prefs', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await p.waitForFunction(() => !document.getElementById('listQ').offsetParent, null, { timeout: 5000 });
  await p.keyboard.press(await p.evaluate(() => ON_MAC) ? 'Meta+KeyK' : 'Control+KeyK');
  await p.waitForFunction(() => document.activeElement.id === 'listQ' && !!document.getElementById('listQ').offsetParent && prefs().sidebarCollapsed !== true, null, { timeout: 5000 });
  assert.deepStrictEqual(errs, []);
});

test('Enter where a name is typed: the wait shows beside the box, as a click on a button shows on the button', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, errs } = await board(b, t);
  await p.click('#list .item[data-sid]', { button: 'right' }); await p.click('.menu-at .more-item:text-is("改名")');   // (a menu since 2026-12-28)
  await p.waitForSelector('#list .rename-in'); await p.keyboard.type('新的名字'); await p.keyboard.press('Enter');
  await p.waitForFunction(() => !!document.querySelector('#list .ld'), null, { timeout: 1400 });   // (the board answers after 1.5 s here)
  // ...and Enter in a box that asks nothing (the filter) leaves no wait behind on whatever is asked next
  await p.waitForFunction(() => !document.querySelector('#list .ld') && !document.querySelector('#list .rename-in'), null, { timeout: 8000 });
  await p.click('#listQ'); await p.keyboard.press('Enter');
  assert.strictEqual(await p.evaluate(() => !!(pressed && pressed.el && pressed.el.id === 'listQ')), false, 'the filter is no box that asks the board');
  assert.deepStrictEqual(errs, []);
});

test('其他快捷鍵 turned off: none of the keys does anything', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const { p, errs, card, sent } = await board(b, t, { keyShortcuts: false });
  await p.keyboard.press(await K(p, 'J')); await p.waitForTimeout(600);
  assert.strictEqual(await p.evaluate(() => !!document.querySelector('#list .item.active')), false, 'Alt+J: nowhere');
  await p.keyboard.press(await p.evaluate(() => ON_MAC) ? 'Meta+KeyK' : 'Control+KeyK');
  assert.notStrictEqual(await p.evaluate(() => document.activeElement.id), 'listQ', 'Ctrl+K: not into the filter');
  await p.evaluate((id) => openChat(id), sid(1));
  await p.waitForFunction(() => view === 'chat', null, { timeout: 10000 });
  await card({ requestId: 'r1', tool: 'Bash', text: 'ls' }); await p.waitForTimeout(700);
  assert.doesNotMatch(await p.evaluate(() => document.querySelector('.card.perm')._yes.title || ''), /Alt\+Y|Option\+Y/, 'and the button does not promise a key');
  await p.keyboard.press(await K(p, 'Y')); await p.keyboard.press(await K(p, 'N')); await p.waitForTimeout(800);
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(errs, []);
});
// the made-up home removed (its database closed first: open, Windows will not delete it)
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
