'use strict';
require('./_nocli');
// The tour (2027-01-01): the first five steps done by hand on the user's own board (startFirst), a line beside a thing the
// first time it comes up (tipTick), and the chapters, each on its own, from the catalog. The words are checked here; the
// rest is run in a real browser against the real board (skipped without Chromium).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const from = page.indexOf('const TOUR_CHAPTERS'), end = page.indexOf('const tourVis', from);
const g = {};
vm.createContext(g);
vm.runInContext(page.slice(from, end) + '\n;this.C = TOUR_CHAPTERS; this.EX = TOUR_EX; this.tourNextHint = tourNextHint;', g);
const firsts = page.slice(page.indexOf('const FIRST_STEPS'), page.indexOf('let first = null;'));
vm.runInContext(firsts + '\n;this.F = FIRST_STEPS;', g);
const tips = [...page.slice(page.indexOf('const TIPS = ['), page.indexOf('const tipsOn')).matchAll(/^  \['(\w+)', .*\['(\w+)', '([\w-]+)'\]\],$/gm)].map((m) => m.slice(1));

test('the chapters: by what one wants to do, each step short, what has to be switched on apart', () => {
  assert.strictEqual(g.C.filter((c) => !c[5]).map((c) => c[1]).join(), '跟它說話,看成果,少被打斷,同時顧好幾個對話,額度與換一家,讓它自己跑');
  assert.strictEqual(g.C.filter((c) => c[5]).map((c) => c[1]).join(), '收件,小秘書,LINE 小秘書,外掛與規則');
  const pages = new Set(['home', 'chat', 'war', 'office', 'inbox', 'thread', 'sched', 'plugins', 'settings']), all = g.C.flatMap((c) => c[4]);
  for (const s of all) {
    assert.strictEqual(s.length, 7, JSON.stringify(s)); assert.ok(s[0] && s[3] && s[4] && s[5], s[3]); assert.ok(pages.has(s[1]), s[1]);
    assert.ok(s[3].length <= 20 && s[4].length <= 80, 'short enough to read: ' + s[3] + ' ' + s[4].length); assert.ok((s[4].match(/。/g) || []).length <= 3, s[4]);
    assert.ok(!/這個 session|session 的/.test(s[3] + s[4]), 'the word is 對話: ' + s[4]);
  }
  assert.strictEqual(new Set(all.map((s) => s[0])).size, all.length, 'nothing told twice');
  // every place named is one the page knows how to light, every picture is of a step there is
  for (const s of all) assert.ok(page.includes("case '" + s[0] + "':"), s[0]);
  for (const k of Object.keys(g.EX)) assert.ok(all.some((s) => s[0] === k), k);
  assert.strictEqual(g.F.map((s) => s.k).join(), 'setup,send,list,ask,see'); for (const s of g.F) assert.ok(s.d.length <= 80, s.d);
  assert.strictEqual(tips.length, 9); for (const [id, ch, at] of tips) assert.ok(g.C.some((c) => c[0] === ch && c[4].some((s) => s[0] === at)), id + ': more of it is there');
});

test('the next-stop hint names page and panel changes, and stays quiet on the same page', () => {
  const step = (pageName, peek) => ['x', pageName, peek || '', 't', 'b', 'w', ''];
  assert.strictEqual(g.tourNextHint(step('home'), step('home')), '');
  assert.strictEqual(g.tourNextHint(step('home'), step('chat')), '下一步：接著到對話畫面');
  assert.strictEqual(g.tourNextHint(step('chat'), step('home')), '下一步：接著回首頁');
  assert.strictEqual(g.tourNextHint(step('chat'), step('chat', 'changes')), '下一步：接著打開「改了什麼」面板');
  assert.strictEqual(g.tourNextHint(step('chat', 'changes'), step('chat')), '下一步：接著關掉「改了什麼」面板');
  assert.strictEqual(g.tourNextHint(step('inbox'), step('thread')), '下一步：接著點進一串訊息');
  assert.strictEqual(g.tourNextHint(step('chat'), null), '');
});

// The walk in a real browser, on the real board: every chapter, desktop and phone - the card never covers what it lights,
// the panel lit is the step's own, 「完整往來」 is really lit (jumping straight to it, and back from the next one, does
// not close the tour), and nothing the tour opens is marked seen.
const { tmpDir, inTmpDir } = require('./_tmp');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-tour-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
fs.writeFileSync(path.join(WORK, 'note.md'), '# 筆記\n');
fs.writeFileSync(path.join(WORK, 'clip.mp4'), 'not really a video');
const SID = '22222222-3333-4444-5555-666666666666', SID2 = '77777777-3333-4444-5555-777777777777';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: 'tour test', createdAt: Date.now() - 60000, lastResultAt: Date.now() - 30000, lastSeenAt: 0 },
  { sessionId: SID2, cwd: WORK, title: 'tour mate', createdAt: Date.now() - 60000 },
]));
const ts = new Date(Date.now() - 50000).toISOString();
// a long conversation: more than the newest 120 the board loads at once, so there really are earlier messages
// for the tour's scrolling to wrongly fetch (asserted in the walk: it must not - that is the reader scrolling up)
const earlier = [];
for (let i = 0; i < 70; i++) {
  earlier.push({ type: 'user', uuid: 'eu' + i, sessionId: SID, timestamp: ts, message: { role: 'user', content: '更早的一則 ' + i } });
  earlier.push({ type: 'assistant', uuid: 'ea' + i, sessionId: SID, timestamp: ts, message: { id: 'em' + i, role: 'assistant', content: [{ type: 'text', text: '更早的回覆 ' + i + '。' }] } });
}
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  ...earlier,
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts, message: { role: 'user', content: '看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好了。\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n筆記在 `note.md`，影片在 `clip.mp4`。' }] } },
  // the other conversation's message: its card has 「完整往來」, that its step lights
  { type: 'user', isMeta: true, uuid: 'u3', sessionId: SID, timestamp: ts, origin: { kind: 'peer', from: 'uds:x', name: 'work-' + SID2.slice(0, 8), body: '另一半做完了' }, message: { role: 'user', content: '另一半做完了' } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const config = require(SB + '/lib/config');
// one unread inbox thread, inbox on
const { InboxService } = require(SB + '/lib/inbox');
const inbox = new InboxService({ fetch: async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' }), triageRun: async () => ({ ok: true, items: [] }) });
config.setValue('inbox', { enabled: true, sourcesByConnection: true });
inbox.inbox.ingest({ source: 'gmail', threadId: 'gmail:t1', sourceMsgId: 'gmail:m1', refs: ['INBOX'], from: 'a@x.com', subject: '登入失敗', bodyText: '客戶說登不進去', ts: Date.now() });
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
for (const view of [{ w: 1300, h: 900 }, { w: 800, h: 600 }, { w: 390, h: 844 }, { w: 390, h: 900 }, { w: 390, h: 844, engine: 'webkit' }]) test('the tour walks every chapter on the real board (' + view.w + 'x' + view.h + (view.engine ? ' ' + view.engine : '') + ')', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of view.engine ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[view.engine || 'chromium'].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip(view.engine ? 'no ' + view.engine + ' here' : 'no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, inbox, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: view.h }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#tour', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.tour-cat-row', { timeout: 20000 });
    assert.deepStrictEqual(await p.evaluate(() => [document.querySelectorAll('button.tour-cat-row').length, document.querySelectorAll('.tour-cat-row.opt').length, document.documentElement.scrollWidth <= innerWidth]), [6, 4, true], '6 chapters, 4 to switch on first');
    const chapter = async (i) => { await p.evaluate((i) => { const r = document.querySelectorAll('.tour-cat-row')[i]; (r.matches('button') ? r : r.querySelector('button')).click(); }, i); await p.waitForSelector('.tour-tip'); };
    const card = () => p.evaluate(() => {
      const tip = document.querySelector('.tour-tip'), hole = document.querySelector('.tour-hole');
      if (!tip || !hole) return { gone: true };
      const tr = tip.getBoundingClientRect(), hr = hole.getBoundingClientRect();
      const ix = Math.max(0, Math.min(tr.right, hr.right) - Math.max(tr.left, hr.left));
      const iy = Math.max(0, Math.min(tr.bottom, hr.bottom) - Math.max(tr.top, hr.top));
      // where the lit place sits (2026-12-18: it kept ending up flush with the bottom, or flush with the top
      // under the fixed header): its centre as a share of the screen, whether anything scrollable could have
      // centred it, and whether a sticky bar stands over its top edge
      const wrap = document.querySelector('.tour'); wrap.style.visibility = 'hidden';
      const cx = hr.left + hr.width / 2, cy = hr.top + hr.height / 2;
      const under = document.elementFromPoint(cx, cy);
      const atTop = document.elementFromPoint(cx, hr.top + 4);
      wrap.style.visibility = '';
      // could a scroll actually move it toward the middle? (at the very top/bottom of its page it cannot:
      // the first heading on a page sits where it sits)
      let canScroll = false;
      for (let a = under && under.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (!/(auto|scroll)/.test(cs.overflowY) || a.scrollHeight <= a.clientHeight + 1) continue;
        if (cy < innerHeight * 0.44 && a.scrollTop > 1) canScroll = true;
        if (cy > innerHeight * 0.56 && a.scrollTop < a.scrollHeight - a.clientHeight - 1) canScroll = true;
        if (canScroll) break;
      }
      const stickyOver = !!(atTop && atTop.closest && atTop.closest('.set-jump, .chg-top, .tbar.held, .hp-all') && !atTop.closest('.tour'));
      const head = document.querySelector('#main .head'), main = document.querySelector('#main');
      // the floating title bar is transparent until the page scrolls; only then can it stand over the lit place
      const headOver = !!(head && main && (!head.classList.contains('pt-a') || head.classList.contains('scrolled')) && cx > main.getBoundingClientRect().left && hr.top < head.getBoundingClientRect().bottom - 2 && hr.bottom > head.getBoundingClientRect().bottom);
      return {
        n: document.querySelector('.tour-n').textContent, title: document.querySelector('.tour-t').textContent,
        back: document.querySelector('.tour-acts .btn:not(.primary)').disabled,
        next: document.querySelector('.tour-acts .btn.primary').disabled,
        holeShown: !hole.hidden, hash: location.hash,
        peek: document.querySelector('#peek').hidden ? '' : document.querySelector('#peekName').textContent,
        absent: document.querySelector('.tour-absent').hidden ? '' : document.querySelector('.tour-absent').textContent,
        cover: hr.width * hr.height ? (ix * iy) / (hr.width * hr.height) : 1,
        holeShare: (hr.width * hr.height) / (innerWidth * innerHeight),
        holeTop: hr.top, holeBottom: hr.bottom, holeH: hr.height, centre: cy / innerHeight, vh: innerHeight,
        tipTop: tr.top, tipBottom: tr.bottom,
        canScroll, stickyOver, headOver,
        peerAll: (() => { const h = document.querySelector('.tour-hole'), b = document.querySelector('#col .peer-msg.in .pm-all'); if (!h || !b) return false; const x = h.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.top >= x.top - 4 && y.bottom <= x.bottom + 4 && y.left >= x.left - 4 && y.right <= x.right + 4; })(),
        focusIn: tip.contains(document.activeElement),
        dotCur: document.querySelectorAll('.tour-dot[aria-current="step"]').length,
      };
    });
    const PANEL = { 'peek-body': 'note.md', 'peek-acts': 'clip.mp4', 'chg-git': '改了什麼', 'chg-ask': '改了什麼', 'panel-fit': '外掛分析', 'panel-claudemd': 'Claude 怎麼做事' };
    const covered = [], wrongPanel = [], snapsBack = [], startsDown = [], endless = [], atEdge = [], folded = []; let scrolled = 0, ghosts = 0;
    for (let ch = 0; ch < g.C.length; ch++) {
      await chapter(ch); const steps = g.C[ch][4];
      for (let i = 0; i < steps.length; i++) {
      const at = steps[i][0], step = g.C[ch][1] + ' ' + (i + 1);
      await p.waitForTimeout(650);
      if (PANEL[at]) await p.waitForFunction((want) => !document.querySelector('#peek').hidden && document.querySelector('#peekName').textContent.includes(want), PANEL[at], { timeout: 18000 }).catch(() => {});
      // (a page still being read says so, and does not say 「沒有」)
      await p.waitForFunction(() => !document.querySelector('.tour-absent.wait:not([hidden])') || !/還在讀/.test(document.querySelector('.tour-absent').textContent), null, { timeout: 14000 }); await p.waitForTimeout(300);
      if (at === 'peer-thread') await p.waitForFunction(() => !!document.querySelector('#col .peer-msg.in .pm-all'), null, { timeout: 6000 }).catch(() => {});
      const c = await card();
      assert.ok(!c.gone, 'tour still open at ' + step);
      assert.strictEqual(c.title, steps[i][3]); assert.strictEqual(c.n, g.C[ch][1] + '　' + (i + 1) + ' / ' + steps.length);
      assert.ok(c.holeShown, 'something lit at ' + step + ' (' + c.title + ')');
      assert.ok(c.focusIn, 'the keyboard stays in the card at ' + step + ' (' + c.title + ')');
      assert.strictEqual(c.dotCur, 1, 'one dot says it is the current step at ' + step);
      assert.strictEqual(c.back, i === 0, '上一步 at ' + step); assert.strictEqual(c.next, false);
      if (c.cover > 0.1) covered.push(step + ' ' + c.title + ' ' + Math.round(c.cover * 100) + '% hole ' + Math.round(c.holeTop) + '-' + Math.round(c.holeBottom) + ' tip ' + Math.round(c.tipTop) + '-' + Math.round(c.tipBottom) + '/' + c.vh);
      // a lit place that could have been scrolled to the middle is not flush with an edge, and no fixed or
      // sticky header stands over it (a taller-than-screen place is lit in its top part, so it may run long)
      if (c.canScroll && c.holeH < c.vh * 0.55 && (c.centre < 0.2 || c.centre > 0.8 || c.holeTop < 12 || c.holeBottom > c.vh - 12 || c.stickyOver || c.headOver))
        atEdge.push(step + ' ' + c.title + ' centre ' + Math.round(c.centre * 100) + '% top ' + Math.round(c.holeTop) + ' bottom ' + Math.round(c.holeBottom) + '/' + c.vh + (c.stickyOver ? ' sticky-over' : '') + (c.headOver ? ' head-over' : ''));
      if (PANEL[at] && !c.peek.includes(PANEL[at])) wrongPanel.push(step + ' want ' + PANEL[at] + ' got ' + (c.peek || '(no panel)') + ' absent=' + c.absent);
      if (['acct-portable', 'sec-set', 'voice-sec', 'notify-machine', 'remote-sec'].includes(at)) assert.ok(c.holeShare < 0.4, step + ' lights a place, not the screen: ' + Math.round(c.holeShare * 100) + '%');
      // the secretary's two steps light its own button (on a phone it is on another tab: said so) and its own part of 設定
      if (at === 'sec') { const lit = await p.evaluate(() => { const h = document.querySelector('.tour-hole').getBoundingClientRect(), b = document.querySelector('#secBtn').getBoundingClientRect(); return { on: b.width > 0 && Math.abs((h.left + h.right) / 2 - (b.left + b.right) / 2) < 12 && Math.abs((h.top + h.bottom) / 2 - (b.top + b.bottom) / 2) < 12, shown: b.width > 0 }; }); assert.ok(lit.shown ? lit.on : /聲波按鈕現在不在畫面上/.test(c.absent), JSON.stringify(lit) + c.absent); }
      const over = (sel) => p.evaluate((sel) => { const h = document.querySelector('.tour-hole').getBoundingClientRect(), b = document.querySelector(sel).getBoundingClientRect(); return b.top >= h.top - 4 && b.bottom <= h.bottom + 4; }, sel);
      if (at === 'sec-set') assert.ok(await over('#setSec'), 'lights 小秘書 in 設定');
      // the newest reply, not the oldest: what was being read stays where it is
      if (at === 'chat-msg') assert.ok(await p.evaluate(() => { const h = document.querySelector('.tour-hole').getBoundingClientRect(), b = [...document.querySelectorAll('#col .msg.assistant')].pop().getBoundingClientRect(); return h.top < b.bottom && h.bottom > b.top; }), 'lights the newest reply');
      if (at === 'auth-kept') { assert.strictEqual(c.absent, '', '「記住的授權」 is there'); let lit = false; for (let n = 0; n < 20 && !(lit = await over('#setAuth')); n++) await p.waitForTimeout(200); assert.ok(lit, 'lights 記住的授權'); }
      // not there yet: a small picture of it, said to be one, nothing in it to press; there: no picture
      // where it will come up, if that is on the screen: that is what is lit; else in the card
      const ex = await p.evaluate(() => { const g = document.querySelector('.tour-ghost:not([hidden])'), x = (g || document.querySelector('.tour-tip')).querySelector('.tour-ex'), q = g && g.getBoundingClientRect(), h = document.querySelector('.tour-hole').getBoundingClientRect(); return x && { ghost: !!g, lit: q ? +((Math.min(q.bottom, h.bottom) - Math.max(q.top, h.top)) / q.height).toFixed(2) : 0, across: !!q && q.left >= h.left - 2 && q.right <= h.right + 2, two: !!g && !!document.querySelector('.tour-tip .tour-ex'), t: x.textContent, press: x.querySelectorAll('button, a, input').length, wide: x.scrollWidth <= x.clientWidth + 1 }; });
      assert.strictEqual(!!ex, !!c.absent && !!g.EX[at], 'a picture when it is not there: ' + step + ' ' + c.absent); if (ex) { assert.ok(ex.t.startsWith('範例') && !ex.press && ex.wide && !ex.two && (!ex.ghost || ex.across && ex.lit >= 0.95), step + JSON.stringify(ex)); if (ex.ghost) { ghosts++; assert.match(c.absent, /亮的是範例/, step); } }
      if (at === 'auth-ask') { assert.strictEqual(ex.t, '範例以後都可以用 Playwright 開啟網頁來看，不用再問你？略過同意（15）'); assert.match(c.absent, /按了「永久授權」才會出現/); }
      if (at === 'peer-thread') assert.ok(c.peerAll, 'lights 「完整往來」 on the other conversation\'s card');
      if (process.env.SB_SHOTS) await p.screenshot({ path: path.join(process.env.SB_SHOTS, 'tour-' + view.w + 'x' + view.h + (view.engine || '') + '-' + ch + '-' + i + '.png') });
      // what else there is to know is folded; opened, it can all be read, the card still beside what it lights
      const fold = await p.evaluate(() => { const m = document.querySelector('.tour-more'); return { shown: !m.hidden, open: m.open }; });
      assert.deepStrictEqual(fold, { shown: !!steps[i][6], open: false }, step);
      if (steps[i][6] && i % 2 === 0) {
        await p.evaluate(() => document.querySelector('.tour-more > summary').click()); await p.waitForTimeout(350); const o = await card();
        if (o.cover > 0.1 || o.tipTop < -2 || o.tipBottom > o.vh + 2) folded.push(step + ' ' + Math.round(o.cover * 100) + '% ' + Math.round(o.tipTop) + '-' + Math.round(o.tipBottom));
        assert.strictEqual(await p.evaluate(() => document.querySelector('.tour-more > summary').textContent), '收起');
      }
      // a card whose words are longer than its room: they scroll to their end and stay there when the card is placed
      // again (every 300 ms, then every second; each scroll too), and the next step starts at its top
      const down = await p.evaluate(async () => {
        const tip = document.querySelector('.tour-tip'), from = tip.scrollTop, max = tip.scrollHeight - tip.clientHeight; if (max <= 1) return { from, max: 0 };
        let told = 0; const on = () => told++; tip.addEventListener('scroll', on);
        tip.scrollTop = max; await new Promise((r) => setTimeout(r, 1100)); tip.removeEventListener('scroll', on); return { from, max, at: tip.scrollTop, atEnd: tip.scrollTop >= tip.scrollHeight - tip.clientHeight - 2, told };
      });
      if (down.from > 1) startsDown.push(step + ' at ' + Math.round(down.from));
      if (down.told > 3) endless.push(step + ' ' + down.told);   // (WebKit, an iPhone's: placed by its own scroll it went round, about 100 in 3 s)
      if (down.max) { scrolled++; if (!down.atEnd) snapsBack.push(step + ' ' + c.title + ' ' + Math.round(down.at) + '/' + down.max); }
      if (at === 'chat-msg') {
        // the tour scrolling the lit message to the middle is not the reader asking for earlier messages: with
        // earlier ones really there to fetch (histMore), the conversation scrolled to its very top under the
        // open tour - past the just-opened grace, settle re-centring it meanwhile - loads none of them
        const probe = await p.evaluate(async () => {
          while (Date.now() <= histReadyAt) await new Promise((r) => setTimeout(r, 100));
          const sc = document.querySelector('#scroll'); sc.scrollTop = 0;
          await new Promise((r) => setTimeout(r, 1600));
          return { older: histOlder.length, more: histMore };
        });
        assert.strictEqual(probe.more, true, 'earlier messages really are there to fetch, or the next line checked nothing');
        assert.strictEqual(probe.older, 0, 'the tour does not load earlier messages');
      }
      assert.strictEqual(await p.evaluate(() => document.querySelector('.tour-acts .btn.primary').textContent), i < steps.length - 1 ? '下一步' : '看完了');
      await p.click('.tour-acts .btn.primary');
      }
      await p.waitForSelector('.tour-cat-row.done[data-ch="' + g.C[ch][0] + '"]');   // (it ends there: back at the catalog, marked)
    }
    assert.ok(ghosts >= 5, 'what is not there yet is pictured where it will be: ' + ghosts);
    assert.deepStrictEqual(folded, [], 'with 更多 opened the card still does not cover it');
    assert.deepStrictEqual(covered, [], 'the card does not cover what it lights');
    assert.deepStrictEqual(atEdge, [], 'what it lights sits about the middle, not flush with an edge or under a header');
    assert.deepStrictEqual(wrongPanel, [], 'each panel step lights its own panel');
    assert.deepStrictEqual(snapsBack, [], 'the words in the card scroll to their end and stay there');
    assert.deepStrictEqual(startsDown, [], 'each step starts at the top of its card');
    assert.deepStrictEqual(endless, [], 'one scroll of the card is one scroll, not a round of them');
    if (view.w === 390) assert.ok(scrolled > 5, 'the phone has cards that scroll, or the check above checked nothing: ' + scrolled);
    // nothing the tour opened was marked seen
    assert.strictEqual(channels.unread(channels.get(SID)), true, 'the conversation is still unread after the tour opened it');
    assert.strictEqual(inbox.inbox.threads({}).find((x) => x.thread_id === 'gmail:t1').unread, 1, 'the inbox thread is still unread');
    // jump straight to 「完整往來」 (4th chapter, 5th dot): the tour stays, on it; next, and back: same
    const lit = () => p.waitForFunction(() => { const h = document.querySelector('.tour-hole'), b = document.querySelector('#col .peer-msg.in .pm-all'); if (!h || !b) return false; const x = h.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.top >= x.top - 4 && y.bottom <= x.bottom + 4 && y.left >= x.left - 4 && y.right <= x.right + 4; }, null, { timeout: 8000 }).then(() => p.waitForTimeout(500));   // (the light slides to it)
    await chapter(3); await p.evaluate(() => document.querySelectorAll('.tour-dot')[4].click()); await lit();
    let c = await card(); assert.ok(!c.gone && c.peerAll, 'jumped there: tour open, on 「完整往來」');
    await p.click('.tour-acts .btn.primary'); await p.waitForTimeout(650);
    await p.click('.tour-acts .btn:not(.primary)'); await lit();
    c = await card(); assert.ok(!c.gone && c.peerAll, 'and back: tour open, on 「完整往來」');
    // 下一章, without the catalog between
    await p.click('.tour-second .btn:nth-child(2)'); assert.match((await card()).n, /^額度與換一家　1 \/ /);
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    // and with no tour open, scrolling that same conversation to its top does load the earlier messages -
    // the step-8 line above is the tour holding it back, not a conversation with nothing earlier to load
    await p.evaluate((sid) => { openChat(sid, null, { peek: true }); }, SID);
    await p.waitForFunction(() => histMore === true && !!document.querySelector('#scroll'), null, { timeout: 8000 });
    await p.evaluate(async () => {
      while (Date.now() <= histReadyAt) await new Promise((r) => setTimeout(r, 100));
      document.querySelector('#scroll').scrollTop = 0;
    });
    await p.waitForFunction(() => histOlder.length > 0, null, { timeout: 8000 });
    // opening it as the reader marked it seen; put the unread back for the next viewport's walk
    channels.get(SID).lastSeenAt = 0; channels._save();
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { if (b) await b.close().catch(() => {}); if (server) await new Promise((r) => server.close(r)); }
});

// The places the walk's own viewports do not reach (review 2026-12-19): a short, narrow window where the card
// fits neither above, below nor beside the lit place whole (800x600 covered 96% of it); the lit place moving
// after the first tries (its page still loading, a redraw, the window resized or the phone turned - the light
// and card ended up off the screen, hole at y=4066 in a 900px window); the card gliding over the lit place on
// its way to the next step (89% covered mid-move); and the last step.
test('the tour in a short window, moved under, turned, and at its last step', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, inbox, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 800, height: 600 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const measure = () => p.evaluate(() => {
      const tip = document.querySelector('.tour-tip'), hole = document.querySelector('.tour-hole');
      const tr = tip.getBoundingClientRect(), hr = hole.getBoundingClientRect();
      const ix = Math.max(0, Math.min(tr.right, hr.right) - Math.max(tr.left, hr.left));
      const iy = Math.max(0, Math.min(tr.bottom, hr.bottom) - Math.max(tr.top, hr.top));
      return { title: document.querySelector('.tour-t').textContent,
        cover: hr.width * hr.height ? ix * iy / (hr.width * hr.height) : 1,
        holeTop: hr.top, holeBottom: hr.bottom, centre: (hr.top + hr.height / 2) / innerHeight,
        tipTop: tr.top, tipBottom: tr.bottom, vh: innerHeight,
        focus: document.activeElement ? document.activeElement.textContent : '',
        focusIn: tip.contains(document.activeElement) };
    });
    const fits = (m, what) => {
      assert.ok(m.cover <= 0.1, what + ': the card does not cover what it lights (' + m.title + ', ' + Math.round(m.cover * 100) + '%)');
      assert.ok(m.holeTop >= -2 && m.holeBottom <= m.vh + 2, what + ': the lit place is on the screen (' + m.title + ', hole ' + Math.round(m.holeTop) + '-' + Math.round(m.holeBottom) + '/' + m.vh + ')');
      assert.ok(m.tipTop >= -2 && m.tipBottom <= m.vh + 2, what + ': the card and its buttons are on the screen (' + m.title + ', card ' + Math.round(m.tipTop) + '-' + Math.round(m.tipBottom) + '/' + m.vh + ')');
      assert.ok(m.focusIn, what + ': the keyboard stays in the card (' + m.title + ')');
    };
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#tour', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.tour-cat-row', { timeout: 20000 });
    const chapter = async (id) => { await p.evaluate((id) => { const r = document.querySelector('.tour-cat-row[data-ch="' + id + '"]'); (r.matches('button') ? r : r.querySelector('button')).click(); }, id); await p.waitForSelector('.tour-tip'); };
    await chapter('talk');
    for (let step = 1; step <= 7; step++) {
      await p.waitForTimeout(900);
      fits(await measure(), '800x600 step ' + step);
      if (step === 4) {
        // the move to the next step, frame by frame: neither card nor light glides over the lit place
        const worst = await p.evaluate(async () => {
          let worst = 0; const t0 = performance.now();
          document.querySelector('.tour-acts .btn.primary').click();
          await new Promise((done) => { const tick = () => {
            const tip = document.querySelector('.tour-tip'), hole = document.querySelector('.tour-hole');
            if (tip && hole && !hole.hidden) {
              const tr = tip.getBoundingClientRect(), hr = hole.getBoundingClientRect();
              const ix = Math.max(0, Math.min(tr.right, hr.right) - Math.max(tr.left, hr.left));
              const iy = Math.max(0, Math.min(tr.bottom, hr.bottom) - Math.max(tr.top, hr.top));
              if (hr.width * hr.height) worst = Math.max(worst, ix * iy / (hr.width * hr.height));
            }
            if (performance.now() - t0 < 700) requestAnimationFrame(tick); else done();
          }; requestAnimationFrame(tick); });
          return worst;
        });
        assert.ok(worst <= 0.1, 'the move to step 5 does not glide over the lit place (worst ' + Math.round(worst * 100) + '%)');
      } else if (step < 7) await p.click('.tour-acts .btn.primary');
    }
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    assert.strictEqual(await p.evaluate(() => [$('app'), $('peek')].some((x) => x && x.inert) || !!document.querySelector('.tabbar[inert]')), false, 'the board behind is let go when the tour ends');
    // deep in the settings (the secretary's chapter, its last step), then the page is scrolled away under the tour long after
    // the step started - a late load or a redraw doing the same must not strand the light off the screen
    await chapter('sec');
    await p.evaluate(() => document.querySelectorAll('.tour-dot')[3].click());
    await p.waitForTimeout(1800);
    fits(await measure(), 'the last of the secretary\'s steps');
    await p.evaluate(() => { const sc = document.querySelector('#main .scroll'); if (sc) sc.scrollTop = 0; });
    await p.waitForTimeout(2600);
    const back = await measure();
    fits(back, 'scrolled away under the tour, then centred again');
    assert.ok(back.centre > 0.15 && back.centre < 0.85, 'centred again, not flush with an edge (centre ' + Math.round(back.centre * 100) + '%)');
    // turned: phone portrait, then landscape - the card still fits and covers nothing
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(1600);
    fits(await measure(), 'resized to a phone');
    await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(1600);
    fits(await measure(), 'turned landscape');
    await p.setViewportSize({ width: 1300, height: 900 }); await p.waitForTimeout(1200);
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    // the left column folded: shown while the tour is open, so what its steps tell of is what is lit; the setting stays, and it folds again
    await p.evaluate(() => setFold(true)); await chapter('many'); await p.waitForTimeout(900);
    const side = () => p.evaluate(() => { const h = document.querySelector('.tour-hole').getBoundingClientRect(), b = $('list').getBoundingClientRect(); return [document.querySelector('.tour-absent').hidden, Math.abs(h.left - b.left) < 12 && h.top < b.bottom && h.bottom > b.top, prefs().sidebarCollapsed]; });
    assert.deepStrictEqual(await side(), [true, true, true]);
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row'); assert.strictEqual(await p.evaluate(() => $('app').classList.contains('folded')), true, 'folded again');
    await p.evaluate(() => startFirst()); await p.waitForSelector('.tour.first:not([hidden])'); const nextUntil = async (t) => { for (let i = 0; i < 4 && await p.evaluate(() => document.querySelector('.tour.first .tour-t').textContent) !== t; i++) { await p.evaluate(() => document.querySelector('.tour.first .btn.primary').click()); await p.waitForTimeout(400); } };
    await nextUntil('看圓點，就知道誰在等你'); assert.deepStrictEqual(await p.evaluate(() => [document.querySelector('.tour.first .tour-hole').hidden, $('app').classList.contains('folded')]), [false, false], 'the list is there to be lit');
    await nextUntil('它停下來，就是在等你'); await p.waitForTimeout(700); assert.deepStrictEqual(await p.evaluate(() => [$('app').classList.contains('folded'), view]), [true, 'chat'], 'folded again, and taken to the conversation');
    await p.evaluate(() => { first.end(); setFold(false); drawTourCatalog(); }); await p.waitForSelector('.tour-cat-row');
    // 收件 left at its 抓取設定: its messages are what the step tells of
    await p.evaluate(() => { inboxPage = 'settings'; }); await chapter('inbox'); await p.waitForFunction(() => document.querySelector('.tour-absent').hidden && !!document.querySelector('#main .src-chips').getClientRects().length, null, { timeout: 9000 });
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    // 改了什麼 left at 回覆裡的連結: the steps about what was changed show that page of it
    await p.evaluate(() => { chgTab = 'links'; }); await chapter('result'); await p.evaluate(() => document.querySelectorAll('.tour-dot')[4].click());
    // a panel open with its inside still being read: nothing lit in it, said so
    await p.waitForFunction(() => tourPeekIs('changes')); assert.deepStrictEqual(await p.evaluate(() => { const x = ldBox(); $('peekBody').append(x); document.querySelectorAll('.tour-dot')[3].click(); const q = document.querySelector('.tour-absent'), r = [document.querySelector('.tour-hole').hidden, q.getClientRects().length ? q.textContent : '']; x.remove(); document.querySelectorAll('.tour-dot')[4].click(); return r; }), [true, '這一頁還在讀，等一下就好…']);
    // its picture, when there is no such file: where the panel itself opens, no wider
    for (const w of ['', '320px']) assert.deepStrictEqual(await p.evaluate((w) => { const e = $('peek'), had = e.style.width; if (w) e.style.width = w; const b = e.getBoundingClientRect(); e.hidden = true; const x = tourSpot('peek-body'), k = VP.rectPerCss || 1, still = e.hidden; e.hidden = false; e.style.width = had; return [Math.abs(x.left * k - b.left - 16 * k) < 4, (x.left + x.width) * k <= innerWidth, still]; }, w), [true, true, true], 'in the panel ' + w);
    await p.waitForFunction(() => tourPeekIs('changes') && document.querySelector('#peek button[data-k="mine"]').className.includes('on'), null, { timeout: 9000 });
    await p.keyboard.press('Escape'); await p.waitForSelector('.tour-cat-row');
    // the last step: the focus stays in the card, on 看完了; the step read out
    await chapter('auto');
    const dots = await p.evaluate(() => document.querySelectorAll('.tour-dot').length);
    await p.evaluate((i) => document.querySelectorAll('.tour-dot')[i].click(), dots - 1);
    await p.waitForTimeout(1500);
    const last = await measure();
    fits(last, 'the last step');
    assert.strictEqual(last.focus, '看完了');
    assert.strictEqual(await p.evaluate(() => document.querySelector('.tour-t').getAttribute('aria-live')), 'polite', 'the step title is read out');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { if (b) await b.close().catch(() => {}); if (server) await new Promise((r) => server.close(r)); }
});
