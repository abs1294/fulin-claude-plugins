'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Four things seen on an iPhone (asked 2026-12-22):
// 1. a step refused by auto mode asked to be authorized above the box, while the conversation - still working - said
//    執行中 in green everywhere: nothing told you to go and press
// 2. words deleted from the box, the board left at once: they were back when it was opened again
// 3. <br> in a table's cell shown as it is written
// 4. the phone on its side got the computer's layout: its heading took two thirds of the screen
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-phone-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-777777777701', PLAIN = '11111111-2222-3333-4444-777777777702', ROUND = '11111111-2222-3333-4444-777777777703';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([SID, PLAIN, ROUND].map((sessionId, i) => ({ sessionId, cwd: WORK, title: '手機測試的對話，名字很長很長很長很長很長很長很長很長 ' + i, createdAt: Date.now() - 60000 }))));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
const DENY = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks, continue.';
const line = (sid, uuid, n, type, content) => JSON.stringify({ type, uuid, sessionId: sid, timestamp: ts(n), message: Object.assign({ role: type, content }, type === 'assistant' ? { id: 'm' + uuid } : {}) });
const logOf = (sid) => path.join(CLAUDE, 'projects', 'work', sid + '.jsonl');
const REFUSED = [
  line(SID, 'u1', 0, 'user', '跑全套測試'),
  line(SID, 'u2', 1, 'assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cd /work/wtbase && git reset --hard && git clean -qfd plugins && node --test', description: 'Run final full suite' } }]),
  line(SID, 'u3', 2, 'user', [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: DENY }]),
];
fs.writeFileSync(logOf(SID), REFUSED.concat(line(SID, 'u4', 3, 'assistant', [{ type: 'text', text: '我先做別的。' }])).join('\n') + '\n');
fs.writeFileSync(logOf(PLAIN), [line(PLAIN, 'p1', 0, 'user', '看一下'), line(PLAIN, 'p2', 1, 'assistant', [{ type: 'text', text: '好。\n\n' + '一段話。\n\n'.repeat(40) }])].join('\n') + '\n');
// refused, then the same tests run in a new work folder at the same version (what was seen on the phone)
fs.writeFileSync(logOf(ROUND), [
  line(ROUND, 'r1', 0, 'user', '跑全套測試'),
  line(ROUND, 'r2', 1, 'assistant', [{ type: 'tool_use', id: 'k1', name: 'Bash', input: { command: 'cd C:/t/base && git reset -q --hard && git checkout -q --detach a331f644 && node --test tests/*.test.js > ../f.log 2>&1', description: 'Run final full suite' } }]),
  line(ROUND, 'r3', 2, 'user', [{ type: 'tool_result', tool_use_id: 'k1', is_error: true, content: DENY }]),
  line(ROUND, 'r4', 3, 'assistant', [{ type: 'tool_use', id: 'k2', name: 'Bash', input: { command: 'cd C:/t/int && git worktree add -q --detach C:/t/final a331f644 && cd C:/t/final && node --test tests/*.test.js > C:/t/f.log 2>&1', description: 'Fresh worktree' } }]),
  line(ROUND, 'r5', 4, 'user', [{ type: 'tool_result', tool_use_id: 'k2', content: 'Command running in background' }]),
  line(ROUND, 'r6', 5, 'assistant', [{ type: 'text', text: '在跑了。' }]),
].join('\n') + '\n');

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const H = require(SB + '/lib/history');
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
const PHONE = { width: 390, height: 780 }, SIDE = { width: 844, height: 340 };
async function board(t, view, fn, busy) {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    if (busy) channels.status = () => busy;
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext(Object.assign({ viewport: view, serviceWorkers: 'block' }, view === PHONE || view === SIDE ? { hasTouch: true, isMobile: true } : {}));
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const open = async (sid) => { await p.goto('about:blank'); await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#foot textarea', { timeout: 20000 }); await p.waitForTimeout(700); };
    await fn({ p, open, channels, port });
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
}

for (const busy of ['busy', 'background', 'idle']) test('a refused step waiting for you is amber while the conversation is ' + busy, (t) => board(t, PHONE, async ({ p, open, channels }) => {
  await open(SID);
  const r = await p.evaluate((sid) => { const s = sessions.find((x) => x.sessionId === sid), b = document.querySelector('.head.chat .who .s b');
    return { bar: !document.getElementById('deniedBar').hidden, blocked: !!s.blocked, group: s.group, desk: deskState(s), head: b.textContent, cls: b.className, row: statusText(s), dot: (document.querySelector('#list [data-sid="' + sid + '"] .dot') || {}).className, tab: document.getElementById('tabIcon').getAttribute('href') === TAB_ICON_WAIT }; }, SID);
  assert.ok(r.bar, 'the bar asks');
  assert.strictEqual(r.blocked, true); assert.strictEqual(r.group, 'yours'); assert.strictEqual(r.desk, 'wait');
  assert.match(r.head, /等你授權/); assert.strictEqual(r.cls, 'yours'); assert.match(r.row, /等你授權/);
  if (busy === 'busy') assert.match(r.head, /執行中/, 'and still says it is working');
  assert.match(r.dot || '', /\byours\b/, 'its dot in the list: ' + r.dot); assert.ok(r.tab, 'the tab icon');
  // answered from the board, not read by Claude yet: no longer waiting, the heading with it
  channels.get(SID).yoursAt = Date.now(); await p.evaluate(() => poll()); await p.waitForTimeout(3200);
  assert.doesNotMatch(await p.evaluate(() => document.querySelector('.head.chat .who .s b').textContent), /等你授權/);
}, busy));

test('a refused step done another way: green, no bar', (t) => board(t, PHONE, async ({ p, open }) => {
  await open(ROUND);
  const r = await p.evaluate((sid) => { const b = document.querySelector('.head.chat .who .s b'); return { bar: document.getElementById('deniedBar').hidden, blocked: !!sessions.find((x) => x.sessionId === sid).blocked, head: b.textContent, cls: b.className, dot: document.querySelector('#list [data-sid="' + sid + '"] .dot').className, note: (document.querySelector('.card.denied .dn-by') || {}).textContent || '' }; }, ROUND);
  assert.deepStrictEqual([r.bar, r.blocked, r.head, r.cls], [true, false, '執行中', 'running'], JSON.stringify(r)); assert.doesNotMatch(r.dot, /yours/); assert.match(r.note, /改用別的方式做了/);
}, 'busy'));

// asked 2026-12-25: 「有排程應該優先於做完」 - in the four places that draw a conversation's state; the next time moves on by itself
test('done with a schedule to come: 排程中 in the list, the heading, the folded column and the office, and its new time is drawn', (t) => board(t, { width: 1200, height: 800 }, async ({ p, open }) => {
  await open(PLAIN);
  // (each look in one go: the page's own asking cannot come in between)
  const look = (o) => p.evaluate(([sid, o]) => {
    const s = sessions.find((x) => x.sessionId === sid), q = (sel) => document.querySelector(sel), at = '[data-sid="' + sid + '"]';
    Object.assign(s, { group: 'yours', status: 'idle', blocked: '', crons: o.next.map((next) => ({ next })) }, o.with);
    const r = { when: o.next.length ? cronWhen(o.next[0]) : '' };
    if (o.office) { if (view !== 'office') drawOffice(); else fillOffice(); const d = q('#ofGrid .desk' + at); return Object.assign(r, { desk: d.className, tag: d.querySelector('.tag').textContent, done: officeCounts().done }); }
    drawList(); drawRail(sessions); const b = q('#railList .rail-t' + at), dot = q('#list ' + at + ' .dot'), h = headOf();
    return Object.assign(r, { dot: dot.className, bold: Number(getComputedStyle(q('#list ' + at + ' .t')).fontWeight), row: statusText(s), rail: b && b.className, tip: b && b.title, head: h });
    function headOf() { drawHeadNow(); const x = q('.head.chat .who .s b'); return x.className + '|' + x.textContent; }
  }, [PLAIN, o]);
  const T1 = Date.now() + 3600000, T2 = T1 + 7200000;
  const plain = await look({ next: [] });
  assert.match(plain.dot, /review/); assert.match(plain.rail, /\bdone\b/); assert.strictEqual(plain.head, 'review|做完了');
  for (const next of [T1, T2]) {
    const r = await look({ next: [next] });
    assert.match(r.dot, /\bsched\b/); assert.doesNotMatch(r.dot, /review/); assert.strictEqual(r.bold, plain.bold, 'not looked at yet: its title as bold as before');
    assert.strictEqual(r.head, 'sched|排程中 · 下次 ' + r.when); assert.match(r.rail, /\bsched\b/); assert.ok(r.tip.includes('下次 ' + r.when), r.tip);
  }
  // the heading by itself: said 排程中, then the board is asked again and has no schedule for it
  const own = await p.evaluate(async () => { const x = () => document.querySelector('.head.chat .who .s b').textContent, was = x(); await poll(); return [was, x(), cur().owner]; });
  assert.match(own[0], /^排程中/); assert.doesNotMatch(own[1], /排程中/, 'drawn again by the poll'); assert.strictEqual(own[2], 'board');
  const waits = await look({ next: [T1], with: { status: 'waiting' } });
  assert.match(waits.rail, /\bwait\b/); assert.strictEqual(waits.row, '等你回應');
  const d0 = await look({ next: [], office: true }); assert.match(d0.desk, /\bdone\b/); assert.strictEqual(d0.tag, '做完了');
  for (const next of [T1, T2]) {
    const r = await look({ next: [next], office: true });
    assert.match(r.desk, /\bsched\b/); assert.strictEqual(r.tag, '排程中 · 下次 ' + r.when); assert.strictEqual(r.done, d0.done - 1, 'not counted as 做完了');
  }
}, 'idle'));

// asked 2026-12-25: 「有顯示載入更早的對話，但我滾輪往上滾 沒有載入」 - the last part nearly all actions, folded into one line:
// nothing to scroll, so nothing asked for what came before
const folded = (sid) => [line(sid, 'f0', 0, 'user', '最早說的話')].concat(...Array.from({ length: 30 }, (_, i) => line(sid, 'q' + i, 1, 'assistant', [{ type: 'text', text: '更早的回覆 ' + i + '\n\n' + '一段話。\n\n'.repeat(6) }])),
  ...Array.from({ length: 200 }, (_, i) => [line(sid, 'a' + i, 2, 'assistant', [{ type: 'tool_use', id: 'w' + i, name: 'Read', input: { file_path: '/work/' + i + '.txt' } }]), line(sid, 'b' + i, 2, 'user', [{ type: 'tool_result', tool_use_id: 'w' + i, content: 'ok' }])]),
  line(sid, 'z0', 3, 'assistant', [{ type: 'text', text: '都看完了。' }])).join('\n') + '\n';
const pageOf = (p) => p.evaluate(() => { const s = document.getElementById('scroll'); return { sh: s.scrollHeight, ch: s.clientHeight, top: s.scrollTop, n: items.length, more: histMore }; });
test('a page too short to scroll loads what came before by itself, and stays at the newest', (t) => board(t, { width: 1400, height: 1200 }, async ({ p, open }) => {
  const kept = fs.readFileSync(logOf(PLAIN));
  try {
    fs.writeFileSync(logOf(PLAIN), folded(PLAIN)); await open(PLAIN);
    await p.waitForFunction(() => { const s = document.getElementById('scroll'); return s.scrollHeight > s.clientHeight + 1; }, null, { timeout: 15000 });
    const r = await pageOf(p); assert.ok(r.top + r.ch >= r.sh - 2, 'at the newest: ' + JSON.stringify(r));
    // the whole of a short conversation is here: nothing asked for, however often it is looked at
    fs.writeFileSync(logOf(PLAIN), line(PLAIN, 'p1', 0, 'user', '看一下') + '\n'); let asked = 0; p.on('request', (q) => { if (/before=/.test(q.url())) asked++; });
    await open(PLAIN); await p.waitForTimeout(800); assert.deepStrictEqual([(await pageOf(p)).more, asked], [false, 0]);
  } finally { fs.writeFileSync(logOf(PLAIN), kept); }
}, 'idle'));
test('loading what came before fails on a short page: not asked over and over, the wheel turned up asks again', (t) => board(t, { width: 1400, height: 1200 }, async ({ p, open }) => {
  const kept = fs.readFileSync(logOf(PLAIN)); let asked = 0, down = true;
  await p.route(/\/api\/messages\?.*before=/, (q) => { asked++; return down ? q.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }) : q.continue(); });
  try {
    fs.writeFileSync(logOf(PLAIN), folded(PLAIN)); await open(PLAIN); await p.waitForTimeout(2500);
    const r = await pageOf(p); assert.strictEqual(asked, 1, 'asked once'); assert.ok(r.more && r.sh <= r.ch + 1, 'still short: ' + JSON.stringify(r));
    down = false; await p.mouse.move(700, 500); await p.mouse.wheel(0, 300); await p.waitForTimeout(400); assert.strictEqual(asked, 1, 'turned down: not asked');
    // up in a box inside a message, scrolled down itself: that box scrolls, nothing asked
    await p.evaluate(() => { const b = document.createElement('div'); b.id = 'boxIn'; b.style.cssText = 'height:100px;overflow:auto'; b.innerHTML = '<div style="height:900px"></div>'; document.getElementById('col').append(b); b.scrollTop = 700; });
    await p.hover('#boxIn'); await p.mouse.wheel(0, -100); await p.waitForTimeout(400); assert.strictEqual(asked, 1, 'a box inside scrolled: not asked');
    await p.evaluate(() => document.getElementById('boxIn').remove()); await p.mouse.move(700, 500);
    await p.mouse.wheel(0, -300); await p.waitForFunction((n) => items.length > n, r.n, { timeout: 15000 });
  } finally { fs.writeFileSync(logOf(PLAIN), kept); }
}, 'idle'));

// asked 2027-01-01: 「為什麼手機版沒有出現上一則訊息的按鈕」 - a phone had only 「↓」
for (const [name, view] of [['upright', PHONE], ['on its side', SIDE]]) test('a phone ' + name + ': 「↑」 goes to your message before, from the newest too, and stays where it is', (t) => board(t, view, async ({ p, open }) => {
  const kept = fs.readFileSync(logOf(PLAIN));
  try {
    fs.writeFileSync(logOf(PLAIN), [0, 1, 2].flatMap((i) => [line(PLAIN, 'm' + i, i * 2, 'user', '第' + i + '句'), line(PLAIN, 'n' + i, i * 2 + 1, 'assistant', [{ type: 'text', text: '一段話。\n\n'.repeat(60) }])]).join('\n') + '\n');
    await open(PLAIN);
    await p.evaluate(() => { const t = document.getElementById('tour'); if (t) t.remove(); });
    const look = () => p.evaluate(() => {
      const s = document.getElementById('scroll'), at = (id) => { const b = document.getElementById(id), r = b.getBoundingClientRect(), c = getComputedStyle(b), x = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { seen: c.display !== 'none' && c.visibility !== 'hidden' && r.width > 0, hit: !!x && b.contains(x), w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.left) + ',' + Math.round(r.top), sign: getComputedStyle(b, '::before').content }; };
      const top = s.getBoundingClientRect().top, mine = [...s.querySelectorAll('.msg.user')].map((e) => Math.round(e.getBoundingClientRect().top - top));
      return { up: at('jmpUp'), down: at('jmpNew'), first: at('jmpFirst').seen, next: at('jmpNext').seen, mine };
    });
    await p.evaluate(() => toBottom()); await p.waitForTimeout(300);
    const end = await look();
    assert.deepStrictEqual([end.up.seen, end.up.hit, end.up.w >= 44, end.up.h === end.up.w, end.up.sign, end.down.seen, end.first, end.next], [true, true, true, true, '"↑"', false, false, false], 'at the newest: ' + JSON.stringify(end));
    for (const i of [2, 1, 0]) {
      await p.tap('#jmpUp'); await p.waitForTimeout(300);
      const r = await look(); assert.ok(r.mine[i] >= 0 && r.mine[i] < 40, 'at your message ' + i + ': ' + JSON.stringify(r));
      assert.deepStrictEqual([r.down.seen, r.down.hit, r.down.sign], [true, true, '"↓"'], JSON.stringify(r));
      if (i) assert.deepStrictEqual([r.up.seen, r.up.y], [true, end.up.y], 'not moved by 「↓」 coming in');
      else assert.strictEqual(r.up.seen, false, 'none before your first');
    }
    await p.tap('#jmpNew'); await p.waitForTimeout(300);
    // nothing unseen left where 「↓」 was: the tour lights the frame, 「有新版本」 keeps clear of what is in it
    assert.deepStrictEqual(await p.evaluate(() => { const r = document.querySelector('#main .jump').getBoundingClientRect(), u = document.getElementById('jmpUp').getBoundingClientRect(); return [Math.round(r.width - u.width), Math.round(r.height - u.height), document.getElementById('jmpNew').offsetParent === null]; }), [0, 0, true]);
    const back = await look(); assert.deepStrictEqual([back.up.seen, back.up.y, back.down.seen], [true, end.up.y, false], JSON.stringify(back));
    // a short conversation: no jump, and no frame for the tour to light
    fs.writeFileSync(logOf(PLAIN), line(PLAIN, 'p1', 0, 'user', '看一下') + '\n'); await open(PLAIN);
    assert.deepStrictEqual(await p.evaluate(() => { const j = document.querySelector('#main .jump'); return [document.querySelectorAll('#col .msg.user').length, !!j, tourVis(j)]; }), [1, true, false], 'drawn, and nothing to light');
    // the sizes alone change, nothing scrolled: 「↓」 comes and goes with them
    const grow = (h) => p.evaluate((h) => { let x = document.getElementById('growIn'); if (!x) { x = document.createElement('div'); x.id = 'growIn'; document.getElementById('col').append(x); } x.style.height = h + 'px'; }, h);
    await grow(3000); await p.waitForTimeout(300); assert.strictEqual((await look()).down.seen, true, 'grown');
    await grow(0); await p.waitForTimeout(300); assert.strictEqual((await look()).down.seen, false, 'short again');
  } finally { fs.writeFileSync(logOf(PLAIN), kept); }
}, 'idle'));

test('a refusal far back in a long transcript still waits; your answer ends it', () => {
  const f = path.join(CLAUDE, 'projects', 'work', 'long.jsonl');
  fs.writeFileSync(f, REFUSED.join('\n') + '\n');
  assert.ok(H.deniedOpen(f));
  const pad = (n) => line(SID, 'x' + n, 3 + n, 'assistant', [{ type: 'text', text: '字'.repeat(30000) }]) + '\n';
  for (let i = 0; i < 12; i++) { fs.appendFileSync(f, pad(i)); assert.ok(H.deniedOpen(f), 'after ' + i); }
  // a line half written is read once it is whole
  const ans = line(SID, 'z', 90, 'user', '我授權你執行') + '\n', cut = Buffer.from(ans).subarray(0, Buffer.byteLength(ans) - 20);
  fs.appendFileSync(f, cut); assert.ok(H.deniedOpen(f)); fs.appendFileSync(f, Buffer.from(ans).subarray(cut.length)); assert.strictEqual(H.deniedOpen(f), '');
});

test('words deleted from the box stay deleted when the board is left at once', (t) => board(t, PHONE, async ({ p, open, channels }) => {
  await open(PLAIN);
  await p.click('#foot textarea'); await p.keyboard.insertText('1. 可以新增權限碼'); await p.waitForTimeout(1300);
  assert.strictEqual(channels.get(PLAIN).draft, '1. 可以新增權限碼');
  await p.fill('#foot textarea', ''); await open(PLAIN);   // closed and opened again
  assert.strictEqual(await p.inputValue('#foot textarea'), '');
  assert.strictEqual(channels.get(PLAIN).draft || '', '');
  // changed, not emptied: the last words are the ones kept
  await p.fill('#foot textarea', '第一版'); await p.waitForTimeout(1300); await p.fill('#foot textarea', '第二版'); await open(PLAIN);
  assert.strictEqual(await p.inputValue('#foot textarea'), '第二版');
  // an earlier save that comes in late does not bring back what was deleted
  let first = true; await p.route('**/api/draft', async (route) => { if (first) { first = false; await new Promise((r) => setTimeout(r, 1500)); } try { await route.continue(); } catch (e) {} });
  await p.fill('#foot textarea', '晚到的字'); await p.waitForTimeout(900); await p.fill('#foot textarea', '');
  await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(2500); assert.strictEqual(channels.get(PLAIN).draft || '', '');
  // a list asked for before the deletion, answered after it, does not bring them back either
  await p.unroute('**/api/draft'); await open(PLAIN); await p.fill('#foot textarea', '舊清單'); await p.waitForTimeout(1300);
  const old = await p.evaluate(async (sid) => { let give; const real = window.fetch; window.fetch = (u, o) => (String(u) === '/api/sessions' ? real(u, o).then((r) => new Promise((k) => { give = () => k(r); })) : real(u, o));
    const polled = poll(); await new Promise((r) => setTimeout(r, 400)); const ta = document.querySelector('#foot textarea'); ta.value = ''; ta.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 1200)); give(); window.fetch = real; await Promise.race([polled, new Promise((r) => setTimeout(r, 1500))]);
    return (sessions.find((x) => x.sessionId === sid) || {}).draft || ''; }, PLAIN);
  assert.strictEqual(old, '');
}));

test('another page left open with the old words does not put them back', (t) => board(t, PHONE, async ({ p, open, channels }) => {
  await open(PLAIN); await p.fill('#foot textarea', '兩邊都有'); await p.waitForTimeout(1300);
  channels.setDraft(PLAIN, '');   // deleted on the phone
  await p.evaluate(() => goBack(drawHome)); await p.waitForTimeout(700);
  assert.strictEqual(channels.get(PLAIN).draft || '', '');
}));

test('words in a box still open are kept when another message went meanwhile; an emptied box does not take away another device\'s words', (t) => board(t, PHONE, async ({ p, open, channels }) => {
  await open(PLAIN); const c = channels.get(PLAIN), leave = async () => { await p.evaluate(() => goBack(drawHome)); await p.waitForTimeout(700); };
  await p.fill('#foot textarea', '打到一半'); await p.waitForTimeout(1300);
  channels._draftSent(c, '從手機送的另一句'); await leave(); assert.strictEqual(c.draft, '打到一半');
  await open(PLAIN); assert.strictEqual(await p.inputValue('#foot textarea'), '打到一半');
  // the same words sent from the other device: not a draft any more
  await p.fill('#foot textarea', '送出的字'); await p.waitForTimeout(1300);
  channels._draftSent(c, '送出的字，加幾個字'); await leave(); assert.strictEqual(c.draft, '');
  await open(PLAIN); await p.fill('#foot textarea', 'x'); await p.waitForTimeout(1000); await p.fill('#foot textarea', ''); await p.waitForTimeout(500);
  channels.setDraft(PLAIN, '電腦上打的'); await leave(); assert.strictEqual(c.draft, '電腦上打的');
}));

test('authorizing for good (keepBox) answers the refused step at once, and leaves the draft', () => {
  const ch = new Channels(path.join(HOME, 'ch.json'), { spawn: out.spawn, transcriptOf: () => null }), c = { sessionId: 'k', cwd: WORK, draft: '草稿', listeners: new Set() };
  ch.map.set('k', c); ch._deliver = () => ({ ok: true });
  ch.send('k', '授權', null, '', undefined, { yours: true, keepBox: true }); assert.ok(c.yoursAt > 0); assert.strictEqual(c.draft, '草稿');
});

test('<br> in a reply is a new line; in code it stays as written', (t) => board(t, PHONE, async ({ p, open }) => {
  await open(PLAIN);
  const h = await p.evaluate(() => [md('| a | b |\n|---|---|\n| 一<br>• 二<BR/>三<br />四 | `<br>` |'), md('前<br>後'), md('```html\n<br>\n```'), md('<b>x</b><br onclick=1>'), md('https://a.com/x<br>https://b.com/y [a<br>b](https://c.com/z)')]);
  assert.match(h[0], /<td>一<br>• 二<br>三<br>四<\/td><td><code>&lt;br&gt;<\/code><\/td>/);
  assert.strictEqual(h[1], '<p>前<br>後</p>'); assert.match(h[2], /&lt;/); assert.doesNotMatch(h[2], /<br>/); assert.doesNotMatch(h[3], /<b>|<br/);
  assert.match(h[4], /href="https:\/\/a\.com\/x"[^>]*>https:\/\/a\.com\/x<\/a><br><a href="https:\/\/b\.com\/y"/); assert.match(h[4], /href="https:\/\/c\.com\/z"[^>]*>a<br>b<\/a>/);
}));

test('a phone on its side: the phone layout, folded; most of the screen for the conversation', (t) => board(t, SIDE, async ({ p, open }) => {
  await open(SID);
  const look = () => p.evaluate(() => { const R = (q) => { const x = document.querySelector(q); return x && getComputedStyle(x).display !== 'none' ? x.getBoundingClientRect() : { height: 0, width: 0, top: 0, bottom: 0 }; };
    return { side: R('.side').width, top: R('.top').height, foot: R('#foot').height, bar: R('#deniedBar').height, scroll: R('#scroll').height, more: R('.head.chat .head-acts .more-btn').width, end: [...document.querySelectorAll('.head.chat > .btn')].filter((x) => getComputedStyle(x).display !== 'none').map((x) => x.className), H: innerHeight, wide: document.documentElement.scrollWidth <= innerWidth }; });
  const a = await look(); t.diagnostic(JSON.stringify(a));
  assert.strictEqual(a.side, 0); assert.ok(a.more > 0, 'its actions behind ⋯'); assert.deepStrictEqual(a.end, ['btn back']); assert.ok(a.wide);
  assert.ok(a.top <= a.H * 0.2, 'the heading is one short row: ' + a.top);
  assert.ok(a.scroll >= a.H * 0.35, 'room for the conversation with the bar up too: ' + a.scroll);
  // with a long reason said: there to read (scrolled inside), still room
  await p.evaluate(() => { const c = [...document.querySelectorAll('#col .card.denied')].pop(); authNotes[c._dn.it.useId] = { no: 'gone', why: '這會刪掉共用資料庫裡的整張資料表，裡面的資料救不回來。'.repeat(6) }; drawDeniedBar(); }); await p.waitForTimeout(300);
  const c = await look(), sc = await p.evaluate(() => { const x = document.querySelector('#deniedBar .db-scope'), r = x.getBoundingClientRect(); return { h: r.height, inside: r.bottom <= innerHeight && r.top >= 0, whole: x.scrollHeight <= x.clientHeight + 1 || getComputedStyle(x).overflowY === 'auto', t: x.textContent.slice(0, 8), over: document.documentElement.scrollWidth > innerWidth }; }); t.diagnostic(JSON.stringify([c, sc]));
  assert.ok(sc.h >= 30 && sc.inside && sc.whole && sc.t === '不能永久授權：這' && !sc.over, JSON.stringify(sc)); assert.ok(c.scroll >= c.H * 0.35, 'room with a long reason: ' + c.scroll);
  await open(PLAIN); const b = await look(); t.diagnostic(JSON.stringify(b));
  assert.ok(b.scroll >= b.H * 0.55, 'the conversation has most of the screen: ' + b.scroll + ' of ' + b.H);
  // what 永久授權 kept, a long rule: the card low too, its buttons there, still room
  await p.evaluate(() => { window.__asked = askedScope; askedScope = () => ({ use: 'toolu_x', rule: { id: 'x', cwd: '', text: '在 Redcap 專案用 Playwright 瀏覽器開啟 web.archive.org 上 projectredcap.org 的歷史存檔頁面並讀取內容；不含登入、填寫或送出表單、下載執行檔案、要求存檔新網頁、瀏覽其他網站的存檔' + RULE_LIMITS } }); drawDeniedBar(); }); await p.waitForTimeout(300);
  const k = await look(), kc = await p.evaluate(() => { const c = document.querySelector('#deniedBar .db-ask').getBoundingClientRect(), x = document.querySelector('#deniedBar .da-tx'); return { h: c.height, btns: [...document.querySelectorAll('#deniedBar button')].map((b) => { const r = b.getBoundingClientRect(); return b.textContent + (r.top >= c.top && r.bottom <= c.bottom && r.right <= c.right); }), read: x.getBoundingClientRect().height >= 30 && getComputedStyle(x).overflowY === 'auto', t: x.textContent, over: document.documentElement.scrollWidth > innerWidth }; }); t.diagnostic(JSON.stringify([k, kc]));
  assert.deepStrictEqual(kc.btns, ['略過true', '同意（15）true']); assert.ok(kc.read && !kc.over && !/一律不算在內/.test(kc.t), JSON.stringify(kc)); assert.ok(k.scroll >= k.H * 0.35, 'room with the card: ' + k.scroll);
  if (process.env.SB_SHOTS) await p.screenshot({ path: path.join(process.env.SB_SHOTS, 'scope-side.png') });
  await p.evaluate(() => { askedScope = window.__asked; drawDeniedBar(); }); await p.waitForTimeout(200);
  // the ▾ opens the figures, and closes them; the page is the conversation's again
  await p.tap('.info .chips'); await p.waitForTimeout(300); assert.ok(await p.evaluate(() => document.querySelector('.info').classList.contains('open')));
  assert.ok((await look()).scroll > 60, 'open: still some of the conversation');
  await p.tap('.info .chips'); await p.waitForTimeout(300); assert.ok((await look()).scroll >= b.scroll - 1);
  // turned upright and back: the same conversation, the words in the box kept
  await p.fill('#foot textarea', '全部都修'); await p.setViewportSize(PHONE); await p.waitForTimeout(400); await p.setViewportSize(SIDE); await p.waitForTimeout(400);
  assert.strictEqual(await p.inputValue('#foot textarea'), '全部都修'); assert.strictEqual((await look()).side, 0);
}));

test('a computer window made low is still the computer layout; the folded column has its icons after being narrow', (t) => board(t, { width: 700, height: 340 }, async ({ p, open }) => {
  await open(PLAIN); await p.setViewportSize({ width: 1000, height: 340 }); await p.waitForTimeout(300);
  await p.evaluate(() => { document.getElementById('app').classList.add('folded'); drawRailNav(); }); await p.waitForTimeout(200);
  const r = await p.evaluate(() => ({ side: document.querySelector('.side').getBoundingClientRect().width, n: document.querySelectorAll('.rail-p').length, bad: [...document.querySelectorAll('.rail-p')].filter((x) => !/^url/.test(getComputedStyle(x, '::before').maskImage || getComputedStyle(x, '::before').webkitMaskImage)).length }));
  assert.ok(r.side > 0 && r.n > 0, JSON.stringify(r)); assert.strictEqual(r.bad, 0, JSON.stringify(r));
}));

// asked 2026-12-30, 「有新版本，點我更新」 floating in the middle of the list: an iPhone tells positions in the page's own px
// and the window's size without the text size. No engine here does that (Playwright's WebKit does not either), so its way
// of telling is put over Chromium's; what is checked is where things really stand (__real).
const asIPhone = () => {
  const real = Element.prototype.getBoundingClientRect; window.__real = (e) => real.call(e);
  Element.prototype.getBoundingClientRect = function () { const r = real.call(this), z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; return new DOMRect(r.x / z, r.y / z, r.width / z, r.height / z); };
};
for (const iphone of [true, false]) for (const z of [0.9, 1, 1.15, 1.3]) test('「有新版本」 stands just above the bar and its round button, a list opens on the screen: ' + (iphone ? 'as an iPhone measures' : 'Chromium') + ', text size ' + z, (t) => board(t, PHONE, async ({ p, open }) => {
  if (iphone) await p.addInitScript(asIPhone); else await p.addInitScript(() => { window.__real = (e) => e.getBoundingClientRect(); });
  await open(PLAIN);
  const r = await p.evaluate(async (z) => {
    document.documentElement.style.setProperty('--z', z); fitViewport();
    document.querySelector('#tabbar button:nth-child(4)').click(); await new Promise((ok) => setTimeout(ok, 500));
    const b = document.querySelector('.upd-fab'); b.querySelector('span').textContent = '有新版本 v0.113.1，點我更新'; b.hidden = false; updateFab.place();
    const R = (e) => { const x = __real(e); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right }; };
    const o = { fab: R(b), place: b.dataset.place, bar: R(document.getElementById('tabbar')), plus: R(document.querySelector('#tabbar .tab-new .ic')), list: document.body.classList.contains('list-tab'), H: innerHeight, W: innerWidth };
    // a field low on the screen: its list opens over it, whole
    const f = document.createElement('input'); f.style.cssText = 'position:fixed;left:20px;bottom:20px;height:30px;width:120px'; document.body.append(f);
    o.pick = R(pickOpen(f, '', (x) => { const d = document.createElement('div'); d.style.height = '150px'; x.append(d); })); o.field = R(f); pickClose(); f.remove();
    return o;
  }, z);
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.list, 'on the list'); assert.strictEqual(r.place, 'corner');
  const gap = Math.min(r.bar.top, r.plus.top) - r.fab.bottom;
  assert.ok(gap >= 4 && gap <= 20, 'just above the bar and its round button: ' + gap);
  assert.ok(r.fab.left >= 0 && r.fab.right <= r.W, 'on the screen');
  assert.ok(r.pick.top >= 0 && r.pick.bottom <= r.field.top + 1, 'the list over its field: ' + JSON.stringify([r.pick, r.field]));
}));
