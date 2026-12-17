'use strict';
// The tour (2026-12-17): layer 1 (7 steps) + 12 chapters as one continuous sequence on the user's own board - every
// step names the real page it switches to and the real element it lights there, 上一步/下一步 cross chapters and are
// disabled only at the two ends, and the catalog is a page in the main area. The data and the next-stop hint are
// checked here; the walk itself is run in a real browser against the real board (skipped without Chromium).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const from = page.indexOf('const TOUR_LAYER1'), end = page.indexOf('const tourVis', from);
const g = {};
vm.createContext(g);
vm.runInContext(page.slice(from, end) + '\n;this.TOUR_LAYER1 = TOUR_LAYER1; this.TOUR_CHAPTERS = TOUR_CHAPTERS; this.tourSegs = tourSegs; this.tourNextHint = tourNextHint;', g);

test('layer 1 is 7 steps and there are 12 chapters, one continuous route', () => {
  assert.strictEqual(g.TOUR_LAYER1.length, 7);
  assert.strictEqual(g.TOUR_CHAPTERS.length, 12);
  assert.strictEqual(g.TOUR_CHAPTERS.map((c) => c[1]).join(','),
    '對話畫面,授權不用一直點,檔案預覽與開啟,改了什麼與外掛,戰情室,辦公室與舊對話,收件,排程與合作,帳號與接力,換一家也不丟東西,語音輸入,不用一直盯著');
  const segs = g.tourSegs();
  assert.strictEqual(segs.length, 13);
  assert.strictEqual(segs.reduce((n, s) => n + s.length, 0), 62, '7 + 55 steps, nothing dropped');
  // every step: [target, page, peek, title, body, where], all words present, page a real board page
  const pages = new Set(['home', 'chat', 'war', 'office', 'inbox', 'thread', 'sched', 'coop', 'coopOne', 'plugins', 'settings']);
  for (const s of segs.flat()) {
    assert.strictEqual(s.length, 6, JSON.stringify(s));
    assert.ok(s[0] && s[3] && s[4] && s[5], 'target/title/body/where: ' + s[3]);
    assert.ok(pages.has(s[1]), 'real page: ' + s[1]);
  }
  // the route does not bounce: once it leaves a page for the next stretch it does not come back within a chapter
  // (the office chapter ends back home for the folder chip, the watch chapter ends in the inbox for LINE - by design)
  for (const c of g.TOUR_CHAPTERS) {
    const seq = c[4].map((s) => s[1]);
    const seen = new Set(); let prev = '';
    for (const p of seq) { if (p !== prev) { assert.ok(!seen.has(p) || p === 'home' || p === 'inbox', c[1] + ' returns to ' + p + ': ' + seq.join(',')); seen.add(p); prev = p; } }
  }
});

test('the next-stop hint names page, panel and chapter changes, and stays quiet on the same page', () => {
  const step = (pageName, peek) => ['x', pageName, peek || '', 't', 'b', 'w'];
  assert.strictEqual(g.tourNextHint(step('home'), step('home'), null), '');
  assert.strictEqual(g.tourNextHint(step('home'), step('chat'), null), '下一步：接著到對話畫面');
  assert.strictEqual(g.tourNextHint(step('chat'), step('home'), null), '下一步：接著回首頁');
  assert.strictEqual(g.tourNextHint(step('chat'), step('chat', 'changes'), null), '下一步：接著打開「改了什麼」面板');
  assert.strictEqual(g.tourNextHint(step('chat', 'changes'), step('chat'), null), '下一步：接著關掉「改了什麼」面板');
  assert.strictEqual(g.tourNextHint(step('chat'), step('chat'), '授權不用一直點'), '下一步：下一章「授權不用一直點」，還在對話畫面');
  assert.strictEqual(g.tourNextHint(step('war'), step('office'), '辦公室與舊對話'), '下一步：接著到辦公室，下一章「辦公室與舊對話」');
  assert.strictEqual(g.tourNextHint(step('inbox'), step('thread'), null), '下一步：接著點進一串訊息');
  assert.strictEqual(g.tourNextHint(step('chat'), null, null), '');
});

// The walk in a real browser, on the real board with one real conversation: the catalog in the main area, layer 1
// from the first step (上一步 disabled) across into chapter 1, back across the seam, skip -> hint bar with both
// buttons on one row, and the last chapter's last step (下一步 disabled). Pages really switch under the card.
const { tmpDir, inTmpDir } = require('./_tmp');
const SB = path.join(__dirname, '..');
const os = require('os');
const HOME = tmpDir('session-board-tour-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '22222222-3333-4444-5555-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'tour test', createdAt: Date.now() - 60000 }]));
const ts = new Date(Date.now() - 50000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts, message: { role: 'user', content: '看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好了。\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const { execSync } = require('child_process');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'cd'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
for (const view of [{ w: 1300 }, { w: 400 }]) test('the tour walks the real board (' + view.w + ')', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#tour', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.tour-cat-row', { timeout: 20000 });
    const cat = await p.evaluate(() => ({ rows: document.querySelectorAll('.tour-cat-row').length, side: !!document.querySelector('.side'), hash: location.hash }));
    assert.strictEqual(cat.rows, 12, '12 chapters in the catalog');
    assert.strictEqual(cat.hash, '#tour');
    await p.click('.tour-cat-l1 .btn.primary');
    await p.waitForSelector('.tour-tip');
    const card = () => p.evaluate(() => ({
      n: document.querySelector('.tour-n').textContent, title: document.querySelector('.tour-t').textContent,
      back: document.querySelector('.tour-acts .btn:not(.primary)').disabled,
      next: document.querySelector('.tour-acts .btn.primary').disabled,
      hint: document.querySelector('.tour-nextup').hidden ? '' : document.querySelector('.tour-nextup').textContent,
      hole: !document.querySelector('.tour-hole').hidden, hash: location.hash,
    }));
    let c = await card();
    assert.match(c.n, /第一層.*1 \/ 7/); assert.strictEqual(c.back, true, 'first step: 上一步 disabled'); assert.strictEqual(c.next, false);
    // walk layer 1 into chapter 1 (7 presses), pages really switching (home -> chat -> war -> inbox -> chat)
    const hashes = [];
    for (let i = 0; i < 7; i++) { await p.click('.tour-acts .btn.primary'); await p.waitForTimeout(500); hashes.push((await card()).hash); }
    c = await card();
    assert.match(c.n, /對話畫面.*1 \/ 8/, 'crossed into chapter 1: ' + c.n);
    assert.ok(hashes.some((h) => h === '#war') && hashes.some((h) => h === '#inbox'), 'war room and inbox really shown: ' + hashes.join(','));
    await p.click('.tour-acts .btn:not(.primary)'); await p.waitForTimeout(500);
    c = await card(); assert.match(c.n, /第一層.*7 \/ 7/, 'back across the seam');
    // skip layer 1: hint bar, both buttons on one row
    await p.click('.tour-second .btn'); await p.waitForSelector('.tour-hint');
    const hint = await p.evaluate(() => { const bs = [...document.querySelectorAll('.tour-hint-acts .btn')]; return { labels: bs.map((x) => x.textContent), sameRow: Math.abs(bs[0].getBoundingClientRect().top - bs[1].getBoundingClientRect().top) <= 2 }; });
    assert.deepStrictEqual(hint.labels.slice(0, 2), ['看章節目錄', '重新打開導覽']);
    assert.strictEqual(hint.sameRow, true, 'both buttons on one row');
    await p.click('.tour-hint-acts .btn.primary'); await p.waitForSelector('.tour-cat-row');
    // last chapter, last step: 下一步 disabled; Esc back to the catalog
    await p.evaluate(() => document.querySelectorAll('.tour-cat-row')[11].click());
    await p.waitForSelector('.tour-tip');
    for (let i = 0; i < 4; i++) { await p.click('.tour-acts .btn.primary'); await p.waitForTimeout(500); }
    c = await card();
    assert.match(c.n, /不用一直盯著.*5 \/ 5/); assert.strictEqual(c.next, true, 'last step: 下一步 disabled');
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    const seen = await p.evaluate(() => document.querySelectorAll('.tour-cat-row.done').length);
    assert.strictEqual(seen, 1, 'the finished chapter is ticked');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { if (b) await b.close().catch(() => {}); if (server) await new Promise((r) => server.close(r)); }
});
