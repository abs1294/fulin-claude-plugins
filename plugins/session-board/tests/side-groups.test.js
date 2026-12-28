'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The groups of the left column's list (2026-12-28): what may be stored (lib/groups.js), and the real page served by the
// real board, worked in a headless browser - made, folded, dragged into, moved by a menu, filtered, on a phone.
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-groups-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const test = require('node:test');
const assert = require('node:assert');
const { execSync } = require('child_process');
const G = require('../lib/groups');
const { createServer } = require('../server');
const { Channels } = require('../lib/chat');

const A = 'aaaaaaaa-0000-4000-8000-000000000001', B2 = 'aaaaaaaa-0000-4000-8000-000000000002', C = 'aaaaaaaa-0000-4000-8000-000000000003';
const ok = (was, body) => { const r = G.change(was, body); assert.strictEqual(r.ok, true, r.error); return r; };

test('groups: made, named, folders one group each, your own choice above the folder', () => {
  let r = ok(null, { op: 'add', groups: [{ name: '  客戶  維護 ', folders: ['C:\\work\\A\\', 'c:/work/a'] }, { name: '工具' }] });
  let s = r.state; const [g1, g2] = r.ids;
  assert.deepStrictEqual(s.groups.map((g) => [g.name, g.folders.length]), [['客戶 維護', 1], ['工具', 0]]);
  const at = (sid, cwd, parent) => G.placer(s)(sid, cwd, parent);
  assert.deepStrictEqual(at(A, 'C:\\WORK\\a'), [g1, false]);
  assert.deepStrictEqual(at(A, 'C:\\work\\a\\.claude\\worktrees\\x'), [g1, false], 'a worktree counts as its project');
  assert.deepStrictEqual(at(A, 'C:\\work\\a\\inner'), ['', false], 'a folder inside is another folder');
  s = ok(s, { op: 'put', sids: [A], to: '' }).state;
  assert.deepStrictEqual(at(A, 'C:\\work\\a'), ['', true], 'taken out by you: not put back by its folder');
  s = ok(s, { op: 'put', sids: [A], to: g2 }).state;
  assert.deepStrictEqual(at(B2, 'C:\\work\\a', (x) => (x === B2 ? C : x === C ? A : '')), [g2, true], 'handed on: where the one before it was put');
  assert.deepStrictEqual(at(B2, 'C:\\work\\a', () => B2), [g1, false], 'a ring of them ends');
  assert.strictEqual(G.move(s, A, C).of[C], g2);
  assert.strictEqual(G.move(s, B2, C), null);
  assert.strictEqual(G.move(s, B2, C, (x) => (x === B2 ? A : '')).of[C], g2, 'handed on, then under a new id: where the one before it was put');
  assert.deepStrictEqual(G.placer(ok(null, { op: 'add', groups: [{ name: 'd', folders: ['D:\\'] }] }).state)(A, 'd:/')[0] !== '', true, 'the root of a drive');
  const many = { groups: s.groups, of: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => ['b0000000-0000-4000-8000-' + String(i).padStart(12, '0'), g1])) }; many.of[A] = g2; delete many.of['b0000000-0000-4000-8000-000000000000'];
  const full = G.move(many, A, C).of; assert.deepStrictEqual([Object.keys(full).length, full[C], full[A]], [3000, g2, g2], 'under a new id: no more kept than when you move them');
  s = ok(s, { op: 'order', ids: [g2, g1] }).state; assert.deepStrictEqual(s.groups.map((g) => g.id), [g2, g1]);
  s = ok(s, { op: 'del', id: g2 }).state; assert.deepStrictEqual(at(A, 'C:\\work\\a'), [g1, false], 'its group gone: by its folder again');
  for (const [b, status] of [[{ op: 'add', groups: [{ name: ' ' }] }, 400], [{ op: 'add', groups: [{ name: '客戶 維護' }] }, 400], [{ op: 'add', groups: [{ name: 'x', folders: ['C:/work/A'] }] }, 400],
    [{ op: 'add', groups: [{ name: 'x', folders: ['work'] }] }, 400], [{ op: 'add', groups: [{ name: 'x'.repeat(31) }] }, 400], [{ op: 'set', id: 'no', name: 'x' }, 404], [{ op: 'order', ids: [] }, 409],
    [{ op: 'put', sids: [A], to: 'no' }, 404], [{ op: 'put', sids: ['../x'], to: '' }, 400], [{ op: 'put', sids: [A] }, 400], [{ op: '?' }, 400], [null, 400]]) {
    const x = G.change(s, b); assert.deepStrictEqual([x.ok, x.status], [false, status], JSON.stringify(b));
  }
  const raw = ['x'.repeat(40) + '1', 'x'.repeat(40) + '2', 'a  b', 'A b', ' a b ', 'a'.repeat(29) + ' b', '😀'.repeat(31), '', ' '], fit = ok(null, { op: 'add', fit: true, groups: raw.map((name) => ({ name })) }).state.groups.map((g) => g.name);
  assert.strictEqual(new Set(fit.map((n) => n.toLowerCase())).size, raw.length, JSON.stringify(fit)); assert.ok(fit.every((n) => n.trim() === n && n && [...n].length <= 30)); assert.deepStrictEqual(fit.slice(2, 5), ['a b', 'A b 2', 'a b 3']);
  assert.deepStrictEqual(ok({ groups: [{ id: 'g0', name: 'Web', folders: [] }] }, { op: 'add', fit: true, groups: [{ name: 'web' }] }).state.groups[1].name, 'web 2', 'beside one that is there already');
  const lots = ok(null, { op: 'add', fit: true, groups: Array.from({ length: 30 }, () => ({ name: 'n'.repeat(35) })) }).state.groups.map((g) => g.name); assert.deepStrictEqual([new Set(lots).size, lots[29]], [30, 'n'.repeat(27) + ' 30']);
  for (const name of [7, {}, { toString: null, valueOf: null }, undefined]) assert.strictEqual(G.change(null, { op: 'add', fit: true, groups: [{ name }] }).status, 400);
  assert.deepStrictEqual(G.read({ groups: 'x', of: [] }), { groups: [], of: {} });
  assert.strictEqual(Object.keys(G.read({ groups: [], of: { __proto__: 'x', [A]: 'gone' } }).of).length, 0);
});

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

test('the page: made by folder, folded, dragged, moved by a menu, filtered, on a phone', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  let server = null; const SHOTS = process.env.SB_SHOTS;
  try {
    const dirs = ['alpha', 'beta', 'solo'].map((n) => { const d = path.join(HOME, n); fs.mkdirSync(d); return d; });
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: () => null });
    const id = {}; for (const [n, d] of [['a1', 0], ['a2', 0], ['b1', 1], ['b2', 1], ['s1', 2]]) id[n] = channels.create(dirs[d], undefined, { title: '對話 ' + n }).sessionId;
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const URL_ = 'http://127.0.0.1:' + port + '/?t=' + TOKEN, errs = [];
    const waits = new Set();   // said to be waiting for an answer, as a question on the page would make it
    const open = async (o) => {
      const ctx = await b.newContext(Object.assign({ serviceWorkers: 'block' }, o));
      await ctx.addInitScript(() => { try { localStorage.setItem('sb.tourSeen', '1'); localStorage.setItem('sb.tour', '1'); } catch (e) {} });
      await ctx.route('**/api/sessions*', async (route) => { const h = Object.assign({}, route.request().headers()); delete h['x-list-have']; const res = await route.fetch({ headers: h }); const j = await res.json(); for (const s of j.sessions || []) if (waits.has(s.sessionId)) { s.status = 'waiting'; s.group = 'yours'; } await route.fulfill({ response: res, json: j }); });
      const p = await ctx.newPage(); p.setDefaultTimeout(o.timeout || 10000); p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto(URL_, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => document.querySelectorAll('#list .item').length >= 5, null, { timeout: 20000 });
      await p.evaluate(() => { const x = document.querySelector('.tour'); if (x) x.remove(); if (typeof tourClose === 'function') tourClose(); });
      return p;
    };
    // what the list says: [[heading, count, the names under it], ...]
    const list = (p) => p.evaluate(() => [...document.querySelectorAll('#list .group')].map((g) => { const h = g.querySelector('.side-gt'); return [h ? h.querySelector('b').textContent : '', h ? h.querySelector('.n').textContent : '', [...g.querySelectorAll('.item .t')].map((x) => x.textContent.replace('對話 ', '')).sort().join()]; }));
    const until = async (p, want, what) => { let got; for (let i = 0; i < 60; i++) { got = await list(p); if (JSON.stringify(got) === JSON.stringify(want)) return; await p.waitForTimeout(150); } assert.deepStrictEqual(got, want, what); };
    const row = (n) => '#list .item[data-sid="' + id[n] + '"]', headOf = (n) => '#list .side-gt:has(b:text-is("' + n + '"))';
    const shot = async (p, n) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, n + '.png') }); };

    const p = await open({ viewport: { width: 1280, height: 1000 } });
    assert.deepStrictEqual((await list(p)).map((x) => x[0]), [''], 'no groups: one list, no heading');
    // the first time: by folder
    await p.click('#grpAdd'); await p.waitForSelector('.grp-dlg[open]');
    assert.strictEqual(await p.textContent('.grp-dlg h3'), '先照資料夾分好？');
    await shot(p, 'start');
    await p.click('.grp-dlg .btn.primary');
    await until(p, [['alpha', '2', 'a1,a2'], ['beta', '2', 'b1,b2'], ['未分組', '1', 's1']], 'a group for each folder with more than one');
    await shot(p, 'groups');
    // folded: the one that waits still shows, the heading says how many; a reload keeps it
    waits.add(id.a1); await p.click(headOf('alpha'));
    await until(p, [['alpha', '2', 'a1'], ['beta', '2', 'b1,b2'], ['未分組', '1', 's1']], 'folded: the waiting one stays');
    await p.waitForFunction(() => { const x = document.querySelector('#list .side-gt .sm.wait'); return x && x.textContent === '1'; });
    assert.strictEqual(await p.getAttribute(headOf('alpha'), 'aria-expanded'), 'false');
    // dragged onto another group's heading; put back with Esc
    const drag = async (from, to, drop) => {
      const f = await (await p.$(from)).boundingBox(), g = await (await p.$(to)).boundingBox();
      await p.mouse.move(f.x + 60, f.y + 14); await p.mouse.down(); await p.mouse.move(f.x + 70, f.y + 24); await p.mouse.move(g.x + 60, g.y + g.height / 2, { steps: 5 });
      const lit = await p.evaluate(() => [...document.querySelectorAll('#list .side-gh.drag-after b')].map((x) => x.textContent).join() + '|' + document.querySelectorAll('.grp-ghost').length);
      if (drop) { await shot(p, 'drag'); await p.mouse.up(); } else { await p.keyboard.press('Escape'); await p.mouse.up(); } return lit;
    };
    assert.strictEqual(await drag(row('s1'), headOf('beta'), false), 'beta|1');
    await p.waitForTimeout(400); assert.deepStrictEqual((await list(p))[2], ['未分組', '1', 's1'], 'Esc: nothing moved');
    assert.strictEqual(await drag(row('s1'), headOf('beta'), true), 'beta|1');
    await until(p, [['alpha', '2', 'a1'], ['beta', '3', 'b1,b2,s1'], ['未分組', '0', '']], 'dropped into beta');
    assert.strictEqual(await p.evaluate(() => document.querySelectorAll('.grp-ghost').length + '|' + (active || '')), '0|', 'nothing left behind, and the row was not opened by the drop');
    // the right button: a menu; 移到群組, out of every group though its folder is beta's
    await p.click(row('b1'), { button: 'right' }); await p.waitForSelector('.menu-at .more-menu:not([hidden])');
    assert.deepStrictEqual(await p.$$eval('.menu-at .more-item', (x) => x.map((y) => y.textContent)), ['改名', '釘選', '移到群組 ›', '從清單隱藏']);
    await shot(p, 'rowmenu');
    await p.click('.menu-at .more-item:nth-child(3)');
    assert.deepStrictEqual(await p.$$eval('.menu-at .more-item', (x) => x.map((y) => y.textContent.trim() + (y.getAttribute('aria-pressed') === 'true' ? '*' : ''))), ['alpha', 'beta*', '未分組', '新增群組…']);
    await shot(p, 'movemenu');
    await p.click('.menu-at .more-item:nth-child(3)');
    await until(p, [['alpha', '2', 'a1'], ['beta', '2', 'b2,s1'], ['未分組', '1', 'b1']], 'taken out of its folder\'s group');
    assert.strictEqual(await p.$$eval('.menu-at', (x) => x.length), 0, 'the menu gone');
    // 改名 is the first item, and its box is open and has the caret
    await p.click(row('b1'), { button: 'right' }); await p.click('.menu-at .more-item:nth-child(1)');
    await p.waitForFunction(() => document.activeElement && document.activeElement.matches('#list .rename-in')); await p.keyboard.press('Escape');
    // a new group with this conversation in it, from its menu; a name already there is refused in the window
    await p.click(row('b1'), { button: 'right' }); await p.click('.menu-at .more-item:nth-child(3)'); await p.click('.menu-at .more-item:nth-child(4)');
    await p.fill('.grp-dlg input[type=text]', 'ALPHA'); await p.click('.grp-dlg .btn.primary');
    await p.waitForFunction(() => /已經有叫/.test((document.querySelector('.grp-dlg .grp-err') || {}).textContent || ''));
    const mic = await p.evaluate(() => { const m = document.querySelector('.grp-dlg .fmic'), i = document.querySelector('.grp-dlg input[type=text]'); if (!m || m.hidden) return 'none'; const a = m.getBoundingClientRect(), r = i.getBoundingClientRect(); return a.left >= r.left && a.right <= r.right + 1 && a.top >= r.top - 1 && a.bottom <= r.bottom + 1 && document.elementFromPoint((a.left + a.right) / 2, (a.top + a.bottom) / 2).closest('.fmic') === m; });
    await shot(p, 'edit');
    assert.strictEqual(mic, true, 'the mic stands in the name\'s box, over the window');
    await p.fill('.grp-dlg input[type=text]', '客戶'); await p.keyboard.press('Enter');
    await until(p, [['alpha', '2', 'a1'], ['beta', '2', 'b2,s1'], ['客戶', '1', 'b1'], ['未分組', '0', '']], 'made with it inside');
    // order: by the keyboard, and dragged
    await p.focus(headOf('客戶')); await p.keyboard.press('Alt+ArrowUp');
    await until(p, [['alpha', '2', 'a1'], ['客戶', '1', 'b1'], ['beta', '2', 'b2,s1'], ['未分組', '0', '']], 'one up');
    assert.strictEqual(await p.evaluate(() => document.activeElement.matches('.side-gt') && document.activeElement.querySelector('b').textContent), '客戶', 'the caret stays on it');
    await drag(headOf('beta'), headOf('alpha'), true);
    await until(p, [['beta', '2', 'b2,s1'], ['alpha', '2', 'a1'], ['客戶', '1', 'b1'], ['未分組', '0', '']], 'dragged to the top');
    // pinned: over all of them, once
    await p.click(row('s1'), { button: 'right' }); await p.click('.menu-at .more-item:nth-child(2)');
    await until(p, [['釘選', '1', 's1'], ['beta', '1', 'b2'], ['alpha', '2', 'a1'], ['客戶', '1', 'b1'], ['未分組', '0', '']], 'pinned');
    // filtered: one list, each row naming its group
    await p.fill('#listQ', 'b1'); await until(p, [['', '', 'b1']], 'filtered: no headings');
    assert.strictEqual(await p.textContent(row('b1') + ' .gtag'), '客戶');
    await shot(p, 'filter'); await p.fill('#listQ', '');
    // many at once; then the group gone, its conversations not
    await p.hover(headOf('客戶')); await p.click('#list .side-g:has(b:text-is("客戶")) .more-btn');
    await shot(p, 'groupmenu');
    await p.click('#list .more-menu:not([hidden]) .more-item:nth-child(2)'); await p.waitForSelector('.grp-dlg[open]');
    await shot(p, 'fill');
    await p.click('.grp-dlg .grp-row:has-text("對話 b2")'); await p.click('.grp-dlg .btn.primary');
    await until(p, [['釘選', '1', 's1'], ['beta', '0', ''], ['alpha', '2', 'a1'], ['客戶', '2', 'b1,b2'], ['未分組', '0', '']], 'filled');
    await p.hover(headOf('客戶')); await p.click('#list .side-g:has(b:text-is("客戶")) .more-btn');
    await p.click('#list .more-menu:not([hidden]) .danger'); assert.strictEqual((await list(p)).length, 5, 'asked again first'); await p.click('#list .more-menu:not([hidden]) .danger');
    await until(p, [['釘選', '1', 's1'], ['beta', '2', 'b1,b2'], ['alpha', '2', 'a1'], ['未分組', '0', '']], 'back where their folder puts them');
    // folded is remembered here
    await p.reload(); await until(p, [['釘選', '1', 's1'], ['beta', '2', 'b1,b2'], ['alpha', '2', 'a1'], ['未分組', '0', '']], 'after a reload');
    // the first group's menu by the keyboard: no stop at the item it does not have (往上移)
    await p.focus('#list .side-g:has(b:text-is("beta")) .more-btn'); await p.keyboard.press('Enter');
    const walk = []; for (let i = 0; i < 4; i++) { walk.push(await p.evaluate(() => document.activeElement.textContent)); await p.keyboard.press('ArrowDown'); }
    assert.deepStrictEqual(walk, ['改名與資料夾…', '一次加入多個對話…', '往下移', '刪除群組']); await p.keyboard.press('Escape');
    // the conversation's heading, on a computer: its button opens the groups, which stay open; Esc goes back to the button
    await p.click(row('b2')); const mvBtn = '#head > .btn:text-is("移到群組")';
    await p.click(mvBtn); await p.waitForTimeout(300);
    assert.deepStrictEqual(await p.$$eval('.menu-at .more-menu:not([hidden]) .more-item', (x) => x.map((y) => y.textContent.trim() + (y.getAttribute('aria-pressed') === 'true' ? '*' : ''))), ['beta*', 'alpha', '未分組', '新增群組…']);
    await p.keyboard.press('Escape'); assert.strictEqual(await p.evaluate(() => document.activeElement.textContent), '移到群組');
    await p.click(mvBtn); await p.mouse.click(900, 600); assert.strictEqual(await p.$$eval('.menu-at', (x) => x.length), 0, 'pressed outside: closed');
    await p.click(mvBtn); await p.click('.menu-at .more-item:text-is("alpha")'); await until(p, [['釘選', '1', 's1'], ['beta', '1', 'b1'], ['alpha', '3', 'a1,b2'], ['未分組', '0', '']], 'moved by the heading');
    await p.click(mvBtn); await p.click('.menu-at .more-item:text-is("beta")'); await until(p, [['釘選', '1', 's1'], ['beta', '2', 'b1,b2'], ['alpha', '2', 'a1'], ['未分組', '0', '']], 'and back');
    // a folder is the same one to the page and to the board; a drive's root is still a whole path; folders of one name told apart
    const paths = ['C:\\Work\\A\\', 'c:/work/a', 'D:\\', 'd:/', '/', '/Users/me/x/', 'C:\\p\\.claude\\worktrees\\w', '\\\\srv\\share\\'];
    const same = await p.evaluate((ps) => ps.map((x) => [grpKey(x), grpRoot(x)]), paths);
    assert.deepStrictEqual(same.map((x) => x[0]), paths.map(G.folderKey)); assert.deepStrictEqual([same[2][1], same[4][1]], ['D:\\', '/']);
    for (const [k, r] of same) assert.strictEqual(G.change(null, { op: 'add', groups: [{ name: 'x', folders: [r] }] }).ok, true, k);
    assert.deepStrictEqual(await p.evaluate(() => { const was = sessions; sessions = ['C:\\a\\src\\web', 'C:\\b\\src\\web', 'C:\\one', 'D:\\'].map((cwd) => ({ cwd })); try { return grpFolders().map((f) => f.name).sort(); } finally { sessions = was; } }), ['D:', 'one', 'web（a/src）', 'web（b/src）']);
    // the first time, with two folders whose names are the same for longer than a group's name may be: both are made
    const long = await p.evaluate(async () => {
      const was = [sessions, api]; let sent = null; sessions = ['1', '2'].flatMap((n) => [0, 1].map(() => ({ cwd: 'C:\\w\\' + 'x'.repeat(40) + n })));
      try { api = async (u, b) => { sent = b; return { ok: false, data: { error: 'stop' } }; }; } catch (e) { return String(e); }
      try { grpStart(); document.querySelector('.grp-dlg .btn.primary').click(); return sent.fit === true && sent.groups; } finally { [sessions, api] = was; const d = document.querySelector('.grp-dlg'); if (d) d.close(); }
    });
    assert.ok(Array.isArray(long), String(long)); assert.strictEqual(G.change(null, { op: 'add', fit: true, groups: long }).ok, true, JSON.stringify(long));
    // the text at 1.3 (the board zooms): the menu opens where the pointer is
    await p.evaluate(() => applyTextSize(1.3)); await p.waitForTimeout(300);
    const r = await (await p.$(row('b1'))).boundingBox(); await p.mouse.click(r.x + 50, r.y + 20, { button: 'right' });
    const m = await (await p.waitForSelector('.menu-at .more-menu:not([hidden])')).boundingBox();
    assert.ok(Math.abs(m.x - (r.x + 50)) < 8 && Math.abs(m.y - (r.y + 20)) < 12, JSON.stringify([r, m])); await p.keyboard.press('Escape');
    // a phone: the same groups, headings a thumb high, nothing past the edge, moved by the conversation's menu
    const ph = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await ph.tap('.tabbar [data-tab=list]'); await ph.waitForSelector('#list .item', { state: 'visible' });
    await until(ph, [['釘選', '1', 's1'], ['beta', '2', 'b1,b2'], ['alpha', '2', 'a1,a2'], ['未分組', '0', '']], 'on a phone, unfolded there');
    const size = await ph.evaluate(() => ({ h: Math.min(...[...document.querySelectorAll('#list button.side-gt, #list .side-gh .more-btn')].map((x) => x.getBoundingClientRect().height)), wide: document.documentElement.scrollWidth - innerWidth, op: getComputedStyle(document.querySelector('#list .side-gh .more-btn')).opacity, add: !!document.getElementById('grpAdd').getClientRects().length }));
    assert.ok(size.h >= 43.5 && size.wide <= 0 && size.op === '1' && size.add, JSON.stringify(size));
    await shot(ph, 'phone');
    await ph.tap(row('b1')); await ph.waitForSelector('#head .head-acts .more-btn'); await ph.tap('#head .head-acts .more-btn');
    await ph.tap('.more-menu.sheet .more-item:text-is("移到群組")'); await ph.waitForSelector('.more-menu.sheet .more-item:text-is("alpha")');
    await shot(ph, 'phonemenu');
    await ph.tap('.more-menu.sheet .more-item:text-is("alpha")');
    await until(p, [['釘選', '1', 's1'], ['beta', '1', 'b2'], ['alpha', '3', 'a1'], ['未分組', '0', '']], 'the computer shows what the phone did');
    assert.strictEqual(await ph.evaluate(() => document.querySelectorAll('.sheet-scrim, .menu-at').length), 0, 'no dimmed page left');
    // handed to another provider, and gone on under a new id (/clear): in the group you had put the first one in (b1: alpha, its folder is beta's)
    const grpOf = async (sid) => { const j = await (await fetch('http://127.0.0.1:' + port + '/api/sessions', { headers: { 'x-board-token': TOKEN } })).json(); const s = j.sessions.find((x) => x.sessionId === sid), g = s && j.groups.find((x) => x.id === s.grp); return g ? g.name : s ? '' : 'not listed'; };
    const next = channels.create(dirs[1], undefined, { title: '對話 n1', provider: 'codex', handedFrom: { sessionId: id.b1, title: 'b1', at: Date.now() } }).sessionId, moved = channels.create(dirs[1], undefined, { title: '對話 n2' }).sessionId;
    channels.onMoved(id.b1, moved);
    const after = channels.create(dirs[1], undefined, { title: '對話 n3' }).sessionId; channels.onMoved(next, after);   // the one handed on, under a new id too
    assert.deepStrictEqual([await grpOf(next), await grpOf(moved), await grpOf(after)], ['alpha', 'alpha', 'alpha']);
    assert.deepStrictEqual(errs, []);
  } finally {
    if (server) { server.close(); if (server.closeAllConnections) server.closeAllConnections(); }
    await b.close();
  }
});
