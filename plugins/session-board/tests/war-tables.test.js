'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/war-tables.test.js
// The war room's tables in every width of window (2026-12-24: at 1300 the models' ran 106px out of the page - how many columns
// there were went by the window, and the list of conversations beside it takes a good part of that): nothing runs out, no figure over
// the next, a row is one line, the name keeps room. In a real browser - headless, no window; the month's figures are made up.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-wartables-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: SB, title: 'open one', createdAt: Date.now() - 60000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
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
for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('the war room\'s tables: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no ' + kind + ' here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} const R = ResizeObserver.prototype, on = window.__watched = new Set(); for (const k of ['observe', 'unobserve']) { const f = R[k]; R[k] = function (t, ...a) { if (t.matches('.mtable')) on[k === 'observe' ? 'add' : 'delete'](t); return f.call(this, t, ...a); }; } });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });   // (WebKit says that one of the page without these tables' fitting too)
    const fig = (k) => ({ in: 123456789 * k, out: 98765432 * k, cw: 456789012 * k, cr: 45678901234 * k, tok: 46358912467 * k, cost: 41234.56 * k, n: 81085 * k }), total = fig(1);
    const model = (name, k) => Object.assign({ model: name, exact: false, priced: true }, fig(k)), proj = (name, k) => Object.assign({ id: name, name, path: name }, fig(k));
    const month = (ym) => ({ ok: true, priced: true, month: ym, computedAt: Date.now(), from: Date.now(), daysInMonth: 31, total, sessionCount: 2, records: 42, days: Array.from({ length: 31 }, (_, i) => Object.assign({ day: i + 1 }, fig(1 / 31))),
      models: [model('claude-opus-5-6', 0.8), model('claude-haiku-4-5-20251001', 0.2)], projects: [proj('fulin-claude-plugins', 1)],
      roles: [Object.assign({ role: '', runs: 1234, team: 0, projects: [], models: [model('claude-opus-5-6', 0.5), model('claude-haiku-4-5-20251001', 0.3)] }, fig(0.8)), Object.assign({ role: 'git-commit:code-reviewer', runs: 88, team: 0, projects: [], models: [model('claude-opus-5-6', 0.2)] }, fig(0.2))],
      sessions: [Object.assign({ sessionId: SID, title: '一個名字很長的對話，一行放不下也沒關係', projectName: 'fulin-claude-plugins' }, fig(0.9)), Object.assign({ sessionId: 'x', title: 'b', projectName: 'p' }, fig(0.1))], providers: { month: ym, rows: [{ provider: 'claude', tokens: 9000, calls: 42 }, { provider: 'copilot', tokens: 123456789, credits: 1234.56, premiumRequests: 65, turns: 1511, conversations: 1, legacy: 0, noTokens: 0, all: true, at: Date.now(), check: null, sources: [{ name: 'other', tokens: 123456789, turns: 1511, runs: 1 }], projects: [{ name: 'fulin-claude-plugins', tokens: 123456789, turns: 1511, runs: 1 }], projectsTotal: 1,
        list: [{ sessionId: '', title: '一個名字很長的對話，一行放不下也沒關係', project: 'fulin-claude-plugins', source: 'other', at: Date.now(), tokens: 123456789, credits: 1234.56, premiumRequests: 65, turns: 1511 }] }] } });
    await p.route('**/api/usage?*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(month(new URL(r.request().url()).searchParams.get('month'))) }));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof sessions !== 'undefined' && sessions.length > 0 && !placeQuiet, null, { timeout: 20000 });
    await p.evaluate(() => { drawWar(); return loadUsage(true); }); await p.waitForSelector('#month .mtabs');
    const bad = [], seen = {};
    // figures that come between a press and its release: drawn once the click is done, which is not lost (the tab had to be pressed again)
    // (first what still comes in as the page opens: the same tabs there for half a second)
    await p.waitForFunction(() => { const x = document.querySelector('#month .mtabs'); if (x !== window.__tabs) { window.__tabs = x; window.__since = Date.now(); } return x && Date.now() - window.__since > 500; }, null, { timeout: 20000, polling: 50 });
    if (!view.touch) for (const key of ['roles', 'wide', 'models']) {
      const tab = '#month .mtab[aria-controls="mpanel-' + key + '"]'; await p.locator(tab).scrollIntoViewIfNeeded(); await p.waitForTimeout(100); const at = await p.locator(tab).boundingBox();
      await p.mouse.move(at.x + at.width / 2, at.y + at.height / 2); await p.mouse.down();
      await p.evaluate(() => { window.__mark = document.querySelector('#month .mtabs'); warShape = ''; war = war || { usage: {} }; fillWar(); }); await p.mouse.up();
      assert.strictEqual(await p.getAttribute(tab, 'aria-selected'), 'true', 'pressed as the figures came: open at the first press, ' + key);
      await p.waitForFunction(() => window.__mark && !window.__mark.isConnected, null, { timeout: 5000 });   // (and drawn after it)
      assert.strictEqual(await p.getAttribute(tab, 'aria-selected'), 'true', 'still open once drawn, ' + key);
    }
    // another button of the month, the same; and let go elsewhere (no click): drawn all the same
    if (!view.touch) for (const click of [true, false]) {
      const card = p.locator('#month .wprov', { hasText: click ? 'Copilot' : 'Claude' }).first(); await card.scrollIntoViewIfNeeded(); await p.waitForTimeout(100); const at = await card.boundingBox();
      await p.mouse.move(at.x + at.width / 2, at.y + at.height / 2); await p.mouse.down();
      await p.evaluate(() => { window.__mark = document.querySelector('#month .wprov'); warShape = ''; fillWar(); }); assert.ok(await p.evaluate(() => window.__mark.isConnected), 'held while pressed');
      if (!click) await p.mouse.move(at.x + at.width / 2, at.y + 300); await p.mouse.up();
      await p.waitForFunction(() => !window.__mark.isConnected, null, { timeout: 5000 });
      assert.match(await p.textContent('#month .wprov.on'), /Copilot/, click ? 'pressed as the figures came: taken at the first press' : 'let go elsewhere: not pressed');
    }
    await p.evaluate(() => { warProv = 'claude'; drawMonth(); });
    for (const z of await p.evaluate(() => SIZES.map((x) => x[1]).filter((v, i, a) => !i || i === a.length - 1))) {
      for (const w of view.touch ? [320, 390, 430, 844] : [721, 800, 900, 901, 1000, 1100, 1101, 1200, 1300, 1400, 1500, 1600, 1920]) {
        await p.setViewportSize({ width: w, height: w === 844 ? 390 : 844 });   // (844: a phone on its side)
        for (const [key, sel] of [['accts', '.mtable.accts'], ['models'], ['mgrid'], ['roles'], ['wide'], ['sources', '.mtable.providers.two'], ['providers', '.mtable.providers:not(.two)']]) {
          if (key === 'accts' || key === 'sources') { await p.click('#month .wprov:has-text("' + (key === 'accts' ? 'Claude' : 'Copilot') + '")'); await p.evaluate(() => { const q = { fiveHour: { pct: 87, resetsAt: Date.now() + 9e6 }, sevenDay: { pct: 100, resetsAt: Date.now() + 9e7 } }; warAccounts = ['預設帳號', '另一個名字比較長的帳號'].map((name, i) => ({ id: 'a' + i, name, label: name, acctKey: 'k' + i, signedIn: true, enabled: true, current: !i, quota: q })); drawMonth(); }); }
          const tab = '#month .mtab[aria-controls="mpanel-' + key + '"]';
          if (!sel) { await p.click(tab); assert.strictEqual(await p.getAttribute(tab, 'aria-selected'), 'true', 'the tab did not open: ' + key); }
          await p.evaluate((z) => { applyTextSize(z); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))); }, z);   // (the board's own setting comes in some time after the page)
          const m = await p.evaluate((k) => {
            const t = document.querySelector(k), box = document.querySelector('.war').getBoundingClientRect(), out = [], shown = (e) => getComputedStyle(e).display !== 'none', rows = [...t.querySelectorAll('.trow')];
            const f0 = (e) => e.textContent.slice(0, 20), wide = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); }, f = (e) => e.textContent.slice(0, 14);
            for (const r of rows) {
              const cs = [...r.children].filter(shown), R = r.getBoundingClientRect(); let last = null;
              if (R.right > box.right + 1 || r.scrollWidth > r.clientWidth + 1) out.push('row out ' + Math.round(R.right - box.right) + '/' + (r.scrollWidth - r.clientWidth) + ' ' + [...r.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > R.right + 1).map((e) => e.tagName + '.' + e.className + ' ' + f0(e)).slice(-3));
              for (const c of cs) {
                const x = c.classList.contains('t') ? c.getBoundingClientRect() : wide(c);
                if (last && x.left < last.r.right - 1 && Math.abs(x.top - last.r.top) < 12) out.push('over: ' + f(last.c) + ' | ' + f(c));
                if (last && !/accts|providers/.test(t.className) && c.getBoundingClientRect().top > last.c.getBoundingClientRect().bottom - 2) out.push('second line: ' + f(c));
                last = { c, r: x };
              }
            }
            const all = [...rows[1].children], own = !/accts|providers/.test(t.className);
            if (!shown(all[1]) || (!t.dataset.w && !all.every(shown))) out.push('a column left out: ' + all.map(shown));
            if (own) for (const h of rows[0].querySelectorAll('.sorth')) if (h.closest('.n') && !rows[1].title.includes(h.firstChild.textContent + ' ')) out.push('not in the hover text: ' + h.textContent);
            return { out: [...new Set(out)], cols: [...rows[1].children].filter(shown).length, name: Math.round(rows[1].children[0].getBoundingClientRect().width), table: t.clientWidth };
          }, '#month ' + (sel || '#mpanel-' + key + ' .mtable'));
          (seen[key + ' z' + z] = seen[key + ' z' + z] || []).push(w + ':' + m.table + '/' + m.cols + '/' + m.name);
          if (m.name < (m.table < 200 ? 48 : 64))   // (the narrowest window with the largest text)
            m.out.push('name ' + m.name);
          if (m.out.length) bad.push([z, w, key, m.table, ...m.out].join(' ; '));
        }
      }
    }
    // drawn again and again, the tables that are gone are let go of
    await p.evaluate(async () => { for (let i = 0; i < 10; i++) { drawMonth(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); } });
    await p.waitForFunction(() => [...window.__watched].every((t) => t.isConnected), null, { timeout: 5000 }); assert.ok(await p.evaluate(() => window.__watched.size) > 0);
    if (process.env.SHOW) console.log(JSON.stringify(seen, null, 1));
    assert.deepStrictEqual(bad, []); assert.deepStrictEqual(errs, []);
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
test('the steps of width the code knows are the ones the CSS asks for', () => {
  const page = fs.readFileSync(path.join(SB, 'public', 'index.html'), 'utf8'), uniq = (a) => [...new Set(a)].sort((x, y) => y - x);
  assert.deepStrictEqual(uniq([...page.matchAll(/data-w~="(\d+)"/g)].map((m) => +m[1])), uniq(page.match(/const TABLE_STEPS = \[([^\]]+)\]/)[1].split(',').map(Number)));
});
