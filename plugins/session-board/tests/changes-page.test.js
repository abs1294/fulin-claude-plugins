'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/changes-page.test.js
// 改了什麼 as its reader uses it (asked 2026-12-26), in a real browser - headless, no window: an HTML report a reply handed over
// is among the documents and a site's source page is not; going between the three pages and back reads nothing again; a file
// opened from the panel has a way back to it as it was left; one opened from the conversation has none.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-chgpage-'), PROJ = tmpDir('session-board-chgpage-proj-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
mk(path.join(PROJ, 'plan.html'), '<!DOCTYPE html><html><head><style>p{color:red}</style></head><body><p>report</p><img src="data:image/png;base64,' + 'A'.repeat(300000) + '"></body></html>');
mk(path.join(PROJ, 'shots.html'), '<html><body><img src="shots/1.png"><p>@import &amp; more</p></body></html>');
mk(path.join(PROJ, 'web', 'styled.html'), '<html><head><style>@import url("a.css");</style></head><body>x</body></html>');
mk(path.join(PROJ, 'web', 'index.html'), '<!doctype html><html><head><link rel="icon" href="/i.png"></head><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>');
mk(path.join(PROJ, 'web', 'card.component.html'), '<div>{{ x }}</div>');
mk(path.join(PROJ, 'guide.md'), '# guide\n');
mk(path.join(PROJ, 'code.js'), 'const a = 1;\n');
const names = ['plan.html', 'shots.html', 'web/styled.html', 'web/index.html', 'web/card.component.html', 'guide.md', 'code.js'];
for (let i = 0; i < 40; i++) { mk(path.join(PROJ, 'src', 'f' + i + '.js'), 'x\n'); names.push('src/f' + i + '.js'); }
const SID = '11111111-2222-3333-4444-777777777777', at = (n) => new Date(Date.now() - n).toISOString();
mk(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: PROJ, title: 'open one', createdAt: Date.now() - 60000 }]));
mk(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, cwd: PROJ, timestamp: at(50000), message: { role: 'user', content: 'hello' } },
  { type: 'assistant', uuid: 'a1', sessionId: SID, cwd: PROJ, timestamp: at(40000), message: { role: 'assistant', content: [{ type: 'text', text: names.map((n) => '`' + n + '`').join(' ') + ' https://example.com/spec' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.mkdirSync(path.join(CLAUDE, 'sessions'), { recursive: true });
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const F = require(SB + '/lib/files');
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

async function open(kind, view) {
  let b;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return null;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
  ctx.setDefaultTimeout(10000); const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
  const close = async () => { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); };
  return { p, errs, port, close };
}

test('an HTML file that is a document, and one that is a page of a site', () => {
  const f = path.join(PROJ, 'one.html'), is = (body) => { fs.writeFileSync(f, '<!doctype html><html>' + body + '</html>'); return F.isPage(f); };
  for (const b of ['<p>report</p>', '<img src="shots/1.png">', '<link rel="stylesheet" href="https://x.test/a.css"><script src="//x.test/a.js"></script>',
    '<style>p{color:red}</style><code>@import "x.css"</code><p>@import url("x.css")</p>', '<!-- <script src="a.js"></script> @import "x" -->', '<style>/* @import "x.css"; */</style>',
    '<script>const s = "<link href=a.css> <!-- ";</script><p>x</p>', '<style>@import url(https://x.test/a.css);</style>', '<style>p{}' + ' '.repeat(200000) + '</style><p>x</p>',
    '<script>' + ' '.repeat(200000) + 'const s = "<link href=a.css>";' + ' '.repeat(9000) + '</script><p>x</p>']) assert.strictEqual(is(b), true, b.slice(0, 90));
  for (const b of ['<script type="module" src="/src/main.js"></script>', '<link rel="icon" href="i.png">', '<style>@import "a.css";</style>', "<style>@import url('a.css');</style>", '<style>@import url(a.css);</style>', '<style>@import/**/"a.css";</style>',
    '<!-- <script> --><script src="a.js"></script>', '<script>' + ' '.repeat(200000) + '"<!--"</script><script src="a.js"></script>',
    '<p>' + 'x'.repeat(200000) + '</p><script src="app.js"></script>']) assert.strictEqual(is(b), false, b.slice(0, 90));
  fs.writeFileSync(f, '<div>part</div>'); assert.strictEqual(F.isPage(f), false);
  fs.writeFileSync(f, ''); assert.strictEqual(F.isPage(f), false); fs.unlinkSync(f); assert.strictEqual(F.isPage(f), false);
});

for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('改了什麼, its pages and the way back: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const o = await open(kind, view);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o; const asked = [];
  p.on('request', (r) => { const u = new URL(r.url()); if (/^\/api\/changes/.test(u.pathname)) asked.push(u.pathname); });
  const tab = (label) => p.click('#peekBody .chg-top .seg button:has-text("' + label + '")');
  const seen = () => p.evaluate(() => document.querySelector('#peekBody').innerText);
  const row = (name) => '#peekBody .chg-given:has(.p[title$="' + name + '"])';
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((sid) => typeof openChat === 'function' && typeof sessions !== 'undefined' && sessions.some((x) => x.sessionId === sid), SID, { timeout: 20000 });
    await p.evaluate(async (sid) => { await openChat(sid); await openChanges(sessions.find((x) => x.sessionId === sid)); }, SID);
    // the report is a document; the site's page and a template are among the code
    const lists = await p.evaluate(() => { const f = (x) => x.title.split(/[\\/]/).pop(), all = [...document.querySelectorAll('#peekBody .chg-given .p')]; return { docs: all.filter((x) => !x.closest('details')).map(f), rest: all.filter((x) => x.closest('details')).map(f) }; });
    assert.deepStrictEqual(lists.docs, ['plan.html', 'shots.html']);
    for (const n of ['styled.html', 'index.html', 'card.component.html', 'guide.md', 'code.js']) assert.ok(lists.rest.includes(n), n + ' among the rest: ' + lists.rest);
    // the pages: each read once, the two of one answer with one asking
    assert.deepStrictEqual(asked, ['/api/changes']);
    await p.click('#peekBody details.chg-helpers > summary');
    await p.evaluate(() => { document.querySelector('#peekBody').scrollTop = 700; });
    const left = await p.evaluate(() => document.querySelector('#peekBody').scrollTop); assert.ok(left > 300, 'long enough to scroll: ' + left);
    await tab('回覆裡的連結'); assert.match(await seen(), /example\.com\/spec/); assert.doesNotMatch(await seen(), /plan\.html/);
    await tab('未提交的'); await p.waitForFunction(() => /未提交/.test([...document.querySelectorAll('#peekBody .chg-note')].filter((x) => x.offsetParent).map((x) => x.textContent).join('')));
    await tab('這個 session 改的');
    const back = await p.evaluate(() => ({ at: document.querySelector('#peekBody').scrollTop, open: document.querySelector('#peekBody details.chg-helpers').open, loading: !!document.querySelector('#peekBody .ld') }));
    assert.deepStrictEqual([back.at, back.open], [left, true], 'as it was left');
    await tab('回覆裡的連結'); await tab('未提交的'); await tab('這個 session 改的');
    assert.deepStrictEqual(asked, ['/api/changes', '/api/changes/git'], 'nothing read twice');
    // a file from the panel, and back: the same list, the same place, nothing read
    await p.click(row('guide.md') + ' .chg-more');
    await p.waitForFunction(() => document.querySelector('#peekName').textContent === 'guide.md' && /guide/.test(document.querySelector('#peekBody').innerText));
    const btn = await p.evaluate(() => { const b = [...document.querySelectorAll('#peekExtra button')], r = b[0].getBoundingClientRect(); return { n: b.length, tip: b[0].title, inside: r.left >= 0 && r.right <= innerWidth && r.width > 0, bg: getComputedStyle(b[0]).backgroundColor }; });
    assert.deepStrictEqual([btn.n, btn.inside], [1, true]); assert.match(btn.tip, /改了什麼/); assert.notStrictEqual(btn.bg, 'rgba(0, 0, 0, 0)');
    const before = await p.evaluate(() => document.querySelector('#peekBody .chg-given') === null); assert.ok(before);
    await p.click('#peekExtra button:has-text("上一頁")');
    const again = await p.evaluate(() => ({ name: document.querySelector('#peekName').textContent, open: document.querySelector('#peekBody details.chg-helpers').open, at: document.querySelector('#peekBody').scrollTop, extra: document.querySelector('#peekExtra').children.length, acts: ['peekOpen', 'peekDown', 'peekReveal', 'peekCopy'].map((x) => document.getElementById(x).hidden) }));
    assert.match(again.name, /^改了什麼/); assert.deepStrictEqual([again.open, again.extra, again.acts], [true, 0, [true, true, true, true]]); assert.ok(again.at > 0, 'not thrown to the top: ' + again.at);
    assert.deepStrictEqual(asked, ['/api/changes', '/api/changes/git'], 'nothing read on the way back');
    // still a live panel: its tabs work, and 重新讀取 reads this page
    await tab('回覆裡的連結'); assert.match(await seen(), /example\.com\/spec/);
    await tab('這個 session 改的'); await p.click('#peekBody .chg-top button:has-text("重新讀取")');
    await p.waitForSelector(row('plan.html')); assert.deepStrictEqual(asked, ['/api/changes', '/api/changes/git', '/api/changes']);
    // opened from the conversation: no page before it
    await p.evaluate(() => closePeek());
    await p.waitForSelector('#col .fp'); await p.click('#col .fp >> text=code.js');
    await p.waitForFunction(() => document.querySelector('#peekName').textContent === 'code.js');
    assert.strictEqual(await p.evaluate(() => document.querySelector('#peekExtra').children.length), 0);
    // a panel that waits for an answer (外掛分析): left for a file, the answer came meanwhile - drawn when it is back; with
    // nothing come meanwhile it is as it was, a half-written question too
    let thread = [{ q: 'q0', a: 'see `code.js`' }], reads = 0, answer; const later = new Promise((r) => { answer = r; });
    const js = (body) => ({ contentType: 'application/json', body: JSON.stringify(body) });
    const real = path.join(PROJ, 'code.js');
    await p.route(/\/api\/files\/check/, (r) => r.fulfill(js({ files: (JSON.parse(r.request().postData()).paths || []).map((x) => (/code\.js$/.test(x) ? { abs: real, kind: 'text', name: 'code.js', size: 12 } : null)) })));
    await p.route(/\/api\/pluginfit\?/, (r) => { reads++; return r.fulfill(js({ state: 'done', at: Date.now(), canRun: true, thread, result: { summary: 's', confident: true, plugins: [], read: [] } })); });
    await p.route(/\/api\/pluginfit\/ask/, async (r) => { await later; thread = thread.concat({ q: 'q1', a: 'the answer' }); await r.fulfill(js({ ok: true })); });
    const see = async () => { await p.click('#peekBody .fit-thread .fp'); await p.waitForFunction(() => document.querySelector('#peekName').textContent === 'code.js'); };
    const goBack = async () => { await p.click('#peekExtra button:has-text("上一頁")'); assert.match(await p.evaluate(() => document.querySelector('#peekName').textContent), /^外掛分析/); };
    await p.evaluate((d) => openPluginFit('x', d), PROJ);
    const n0 = reads; await p.fill('#peekBody .fit-ask textarea', 'half'); await see(); await goBack();
    assert.deepStrictEqual([await p.inputValue('#peekBody .fit-ask textarea'), reads], ['half', n0], 'as it was, nothing read');
    await p.click('#peekBody .fit-ask button.primary'); await see();
    const got = p.waitForResponse(/pluginfit\/ask/); answer(); await got; await p.waitForTimeout(200); await goBack();
    await p.waitForFunction(() => /the answer/.test(document.querySelector('#peekBody').innerText) && !document.querySelector('#peekBody .fit-ask textarea').disabled);
    assert.deepStrictEqual(errs, []);
  } finally { await o.close(); }
});

// Its width by its edge (asked 2026-12-27: let go of the mouse and it grew by itself): what the pointer left is what stays, at any
// text size - the page's zoom is between the px of the screen and the ones a width is written in.
for (const kind of ['chromium', 'webkit']) for (const size of ['small', 'normal', 'large']) test('the panel keeps the width its edge was dragged to: ' + size + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const o = await open(kind, { w: 1500 });
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  const left = () => p.evaluate(() => document.querySelector('#peek').getBoundingClientRect().left);
  const kept = () => p.evaluate(() => localStorage.getItem('session-board.peekWidth'));
  const wide = () => p.evaluate(() => document.querySelector('#peek').offsetWidth);
  const settle = () => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  try {
    await p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((sid) => typeof openChat === 'function' && typeof sessions !== 'undefined' && sessions.some((x) => x.sessionId === sid), SID, { timeout: 20000 });
    const zoom = await p.evaluate(async ([sid, z]) => { document.documentElement.style.setProperty('--z', z); fitViewport(); await openChat(sid); await openChanges(sessions.find((x) => x.sessionId === sid)); return VP.rectPerCss; }, [SID, { small: '0.9', normal: '1', large: '1.3' }[size]]);
    assert.ok(Math.abs(zoom - { small: 0.9, normal: 1, large: 1.3 }[size]) < 0.02, 'the text size took: ' + zoom);
    await settle();
    // the line said the first time a thing comes up is never over the panel or its edge (it was, and the press went to it: 2027-01-02)
    const clear = () => p.evaluate(() => { const c = document.querySelector('.coach:not([hidden])'); return !c || c.getBoundingClientRect().right <= document.querySelector('#peekGrip').getBoundingClientRect().left; });
    await p.evaluate(() => { tipEnd(); tipAt = 0; localStorage.setItem('sb.tips', 'on'); localStorage.removeItem('sb.tipsSeen'); }); await p.waitForTimeout(2600); assert.ok(await clear(), 'the tip is not over the panel');
    // one that is up when the panel opens over it is out of its way at once
    await p.evaluate(() => { document.querySelector('#peek').hidden = true; tipEnd(); tipAt = 0; localStorage.removeItem('sb.tipsSeen'); }); await p.waitForSelector('.coach:not([hidden])', { timeout: 6000 });
    await p.evaluate(() => { document.querySelector('#peek').hidden = false; }); await settle(); await settle(); assert.ok(await clear(), 'opened over it: gone at once');
    // the window made narrower: the panel comes along, its size the same, and a tip that it comes over goes at once (the check every 1.2 s held still here)
    const over = await p.evaluate(() => { const q = document.querySelector('#peek'); tipEnd(); const c = el('div', 'tour-tip coach', '提示'); document.body.append(c); tip = { id: 'at', card: c, find: () => [document.querySelector('#foot .composer')], e: document.querySelector('#foot .composer'), ticks: 0 }; const g = document.querySelector('#peekGrip').getBoundingClientRect(); c.style.cssText = 'width:200px;left:' + (g.left / VP.rectPerCss - 100) + 'px;top:300px'; const was = c.getBoundingClientRect().right > g.left; dispatchEvent(new Event('resize')); return [was, !document.querySelector('.coach') || document.querySelector('.coach').getBoundingClientRect().right <= g.left]; }); assert.deepStrictEqual(over, [true, true], 'the window resized');
    await p.evaluate(() => { localStorage.setItem('sb.tips', 'off'); tipEnd(); }); await settle();
    const y = 400, x0 = await left();
    // a press that goes nowhere changes nothing, and is not a width chosen
    const w0 = await wide();
    await p.mouse.move(x0 + 1, y); await p.mouse.down(); await p.mouse.up(); await settle();
    assert.strictEqual(await wide(), w0, 'a press alone'); assert.strictEqual(await kept(), null);
    for (const to of [x0 - 200, x0 - 80, x0 - 130]) {   // (wider than the start: its least width is close to it in large text)
      await p.mouse.move(await left() + 1, y); await p.mouse.down(); await p.mouse.move(to + 5, y, { steps: 4 }); await p.mouse.move(to, y); await settle();
      const held = await left(), w = await wide();
      assert.ok(Math.abs(held - to) <= 2, 'the edge is under the pointer: ' + held + ' / ' + to);
      await p.mouse.up(); await settle();
      assert.ok(Math.abs(await left() - held) <= 1, 'let go, it stays: ' + held + ' -> ' + await left());
      assert.strictEqual(await wide(), w); assert.strictEqual(await kept(), String(w));
    }
    // the arrow keys: one step each, there and back
    const w1 = await wide(); await p.focus('#peekGrip');
    await p.keyboard.press('ArrowRight'); await settle(); assert.strictEqual(await wide(), w1 - 40);
    await p.keyboard.press('ArrowLeft'); await settle(); assert.strictEqual(await wide(), w1); assert.strictEqual(await kept(), String(w1));
    await p.dblclick('#peekGrip'); await settle();
    assert.strictEqual(await wide(), w0, 'two presses: the default again'); assert.strictEqual(await kept(), null);
    assert.deepStrictEqual(errs, []);
  } finally { await o.close(); }
});
