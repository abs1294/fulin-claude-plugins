'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Taking a row off a list is one ✕ everywhere (asked 2026-12-30, after the delivered files'): in a real browser, headless,
// each is drawn, measured and pressed. An account, which takes signing in again to have back, keeps its words.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-rowx-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'voice test', createdAt: Date.now() - 60000 }]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '幫我看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好，我看一下。' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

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
for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('off a list is an ✕: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server; for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no ' + kind + ' here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' }); ctx.setDefaultTimeout(15000);
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' }); await p.waitForFunction(() => typeof goPlace === 'function' && !!features.prefs);
    // the ✕ of a row: alone, square, as tall as the buttons beside it, a colour of its own, said in words
    const look = (find) => p.evaluate((src) => { const e = eval(src); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(), i = e.querySelector('svg.ico'), k = i && i.getBoundingClientRect(), next = [...e.parentElement.querySelectorAll(':scope > button.btn')].find((x) => x !== e); return { text: e.textContent, icon: !!i, says: e.getAttribute('aria-label'), tip: e.title || e.dataset.tipText || '', w: r.width, h: r.height, off: k ? Math.abs((k.left + k.right) / 2 - (r.left + r.right) / 2) : 99, next: next ? next.getBoundingClientRect().height : 0, bg: getComputedStyle(e).backgroundColor, page: document.documentElement.scrollWidth - document.documentElement.clientWidth }; }, find);
    const fine = (o, says, least) => { t.diagnostic(JSON.stringify(o)); assert.ok(o, 'drawn: ' + says); assert.ok(o.text === '' && o.icon, JSON.stringify(o)); assert.match(o.says, says); assert.ok(o.tip, 'says what it does'); assert.ok(o.w >= least && Math.abs(o.w - o.h) <= 1 && o.off <= 1 && (!o.next || Math.abs(o.h - o.next) <= 1) && o.page <= 1, JSON.stringify(o)); assert.notStrictEqual(o.bg, 'rgba(0, 0, 0, 0)'); };
    // 1. an item of the relay queue
    await p.evaluate(async () => { await api('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'codex', plan: 'plus', enabled: true }] }); });
    const ids = () => p.evaluate(async () => (await api('/api/accounts')).data.queue.map((i) => i.id)); const had = await ids(); assert.strictEqual(had.length, 2, JSON.stringify(had));
    await p.route('**/api/accounts*', async (route) => { if (route.request().method() !== 'GET') return route.continue(); const r = await route.fetch(), j = await r.json(); j.accounts = (j.accounts || []).concat(Object.assign({}, (j.accounts || [])[0], { id: 'made-up', name: '第二個', current: false, signedIn: true })); await route.fulfill({ response: r, json: j }); });
    await p.evaluate(() => goPlace('settings')); await p.waitForSelector('button[data-qact="up"][data-qid^="codex:"]', { state: 'attached' });
    const Q = "document.querySelector('button[data-qact=\"up\"][data-qid^=\"codex:\"]').parentElement.querySelector('.rm-x')";
    fine(await look(Q), /^移出佇列：/, view.touch ? 44 : 34);
    assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('button')].filter((x) => x.textContent === '移出佇列').map((x) => x.className)), ['btn'], 'the account: in words');
    await p.click('button.rm-x[aria-label^="移出佇列："]:not([disabled])'); await p.waitForFunction(() => !document.querySelector('button[data-qact="up"][data-qid^="codex:"]')); assert.deepStrictEqual(await ids(), had.slice(0, 1));
    // 2. a folder not listed; 3. the picture put with what Claude draws (the parts themselves, put on the page)
    await p.evaluate(async () => { await savePref({ hideProgramFolders: ['.made-up'] }); const d = document.createElement('div'); d.id = 'rowx'; d.style.cssText = 'position:fixed;left:0;top:0;width:100%;z-index:99;background:var(--bg)'; document.body.append(d); hiddenFolders(d, ['.made-up']); });
    const F = "document.querySelector('#rowx .hf-row .rm-x')"; await p.waitForSelector('#rowx .hf-row .rm-x'); fine(await look(F), /^拿掉 \.made-up$/, view.touch ? 44 : 34);
    await p.click('#rowx .hf-row .rm-x'); await p.waitForFunction(() => !document.querySelector('#rowx .hf-row')); assert.deepStrictEqual(await p.evaluate(async () => (await api('/api/config')).data.prefs ? (await api('/api/config')).data.prefs.hideProgramFolders : prefs().hideProgramFolders), []);
    // (taken off, the caret goes to the box a folder is typed in, and its suggestions open: left first, or they stay over what comes next)
    await p.waitForTimeout(400); await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); }); await p.waitForTimeout(300);
    await p.evaluate(() => { const d = document.querySelector('#rowx'); d.textContent = ''; const l = document.createElement('div'); l.className = 'loads'; l.append(drawCard(() => {})); d.append(l); });
    await p.setInputFiles('#rowx input[type="file"]', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
    await p.waitForSelector('#rowx .lm-thumb .rm-x');
    fine(await look("document.querySelector('#rowx .lm-thumb .rm-x')"), /^拿掉附的圖$/, view.touch ? 44 : 28);
    await p.click('#rowx .lm-thumb .rm-x'); assert.strictEqual(await p.evaluate(() => document.querySelector('#rowx .lm-thumb').hidden), true);
    assert.deepStrictEqual(errs, []);
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
});
