'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The row of places at the top of the left column, in the real page (public/index.html) served by the real board: when
// 收件 comes in, the place you are on stays in sight - also when the row already had arrows and shows as many as before
// (review 2026-12-05: it was pushed out of sight one tile to the right and left there). Run in a real browser - headless
// Chromium (or this computer's Chrome or Edge), no window opened.
const fs = require('fs'), os = require('os'), path = require('path');
const HOME = tmpDir('session-board-navrow-');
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
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

test('收件 coming in: the place you are on stays in sight, the row already rolling', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  let server = null;
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();   // (the board checks the Host against its own port)
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const B = 'http://127.0.0.1:' + port;
    let inbox = false;
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    // the column held at 300 (a width that rolls with six and with seven), 收件 put third (as one user has it - so it comes in
    // before places already seen), and 收件 there or not, as the board would say
    await ctx.route('**/api/sessions*', async (route) => {
      const res = await route.fetch(); const j = await res.json(); const d = j.data || j;
      d.features = d.features || {}; d.features.prefs = Object.assign({}, d.features.prefs, { sidebarWidth: 300, navOrder: ['war', 'office', 'inbox', 'collab', 'sched', 'settings', 'tour'] });
      d.inbox = inbox ? { unread: 0, valid: 0, pending: 0 } : null;
      await route.fulfill({ response: res, json: j });
    });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(B + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    // the board up: its first poll drawn (the line at the foot says when), the row rolling
    await p.waitForFunction(() => { const n = document.querySelector('.side-nav'); return /更新於/.test(document.getElementById('sideFootText').textContent) && n && getComputedStyle(n).display === 'grid' && !document.getElementById('navNext').hidden; }, null, { timeout: 15000 });
    // on 排程 - always that one (review 2026-12-05: taken from the layout of the moment, it was at times 合作, which 收件
    // pushes on but leaves in sight, so the old code passed too). Pressed until it is the page shown: a press while the
    // board's first drawing is not done yet can be undone by it (review 2026-12-05)
    const id = 'schedBtn';
    for (let i = 0; i < 5; i++) {
      await p.evaluate((id) => document.getElementById(id).click(), id);   // (not the mouse: the tour a newcomer gets on the first visit can cover the row)
      if (await p.waitForFunction((id) => document.getElementById(id).classList.contains('active'), id, { timeout: 2000 }).then(() => true, () => false)) break;
    }
    await p.evaluate(() => { document.querySelector('.side-nav').scrollLeft = 0; });
    await p.waitForTimeout(400);
    // where it starts: 排程 the last one wholly seen, at the right end of the row - one more before it pushes it out of sight
    const start = await p.evaluate((id) => {
      const nav = document.querySelector('.side-nav'), n = nav.getBoundingClientRect(), seen = (x) => { const r = x.getBoundingClientRect(); return r.left >= n.left - 1 && r.right <= n.right + 1; };
      const shown = [...nav.querySelectorAll(':scope > .item:not([hidden])')], whole = shown.filter(seen);
      return { active: document.getElementById(id).classList.contains('active'), last: whole.length ? whole[whole.length - 1].id : null, per: nav.style.getPropertyValue('--per'), rolling: document.querySelector('.nav-wrap').classList.contains('rolling'), sl: nav.scrollLeft };
    }, id);
    assert.deepStrictEqual([start.active, start.last, start.rolling], [true, id, true], 'at the start, on 排程 at the right end of a rolling row: ' + JSON.stringify(start));
    inbox = true;
    await p.waitForFunction(() => !document.getElementById('inboxBtn').hidden, null, { timeout: 15000 });
    // (it may take a smooth scroll and the snap after it: given up to 8 s - the whole suite runs at once - then judged)
    await p.waitForFunction((id) => { const n = document.querySelector('.side-nav').getBoundingClientRect(), a = document.getElementById(id).getBoundingClientRect(); return a.left >= n.left - 1 && a.right <= n.right + 1; }, id, { timeout: 8000 }).catch(() => {});
    const r = await p.evaluate((id) => {
      const nav = document.querySelector('.side-nav'), n = nav.getBoundingClientRect(), a = document.getElementById(id).getBoundingClientRect();
      return { per: nav.style.getPropertyValue('--per'), rolling: document.querySelector('.nav-wrap').classList.contains('rolling'), whole: a.left >= n.left - 1 && a.right <= n.right + 1, active: document.getElementById(id).classList.contains('active') };
    }, id);
    assert.strictEqual(r.active, true, 'still on ' + id);
    assert.strictEqual(r.rolling, true, 'the row still rolls: ' + JSON.stringify([start, r]));
    assert.strictEqual(r.whole, true, id + ' stays in sight once 收件 comes in: ' + JSON.stringify([start, r]));
    assert.deepStrictEqual(errs, []);
  } finally {
    if (server) { server.close(); if (server.closeAllConnections) server.closeAllConnections(); }
    await b.close();
  }
});
test('a page gone to before the first poll came back is where you stay; the address opened with is gone to otherwise', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  let server = null;
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels2.json'), { spawn: out.spawn, transcriptOf: () => null });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const open = async (hash, press) => {
      const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
      let go; const held = new Promise((r) => { go = r; });
      await ctx.route('**/api/sessions*', async (route) => { await held; await route.continue(); });
      const p = await ctx.newPage(); await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + hash, { waitUntil: 'load' });
      if (press) { await p.evaluate(() => document.getElementById('schedBtn').click()); await p.waitForFunction(() => document.getElementById('schedBtn').classList.contains('active')); }
      go();
      await p.waitForFunction(() => /更新於/.test(document.getElementById('sideFootText').textContent), null, { timeout: 15000 });
      await p.waitForTimeout(500);
      const r = await p.evaluate(() => [document.getElementById('schedBtn').classList.contains('active'), location.hash]);
      await ctx.close(); return r;
    };
    const [stays, given, plain] = await Promise.all([open('', true), open('#sched', false), open('', false)]);
    assert.deepStrictEqual(stays, [true, '#sched'], 'pressed before the first poll');
    assert.deepStrictEqual(given, [true, '#sched'], 'opened with an address');
    assert.deepStrictEqual(plain, [false, ''], 'opened plain: home');
  } finally {
    if (server) { server.close(); if (server.closeAllConnections) server.closeAllConnections(); }
    await b.close();
  }
});
// the made-up home removed (its database closed first: open, Windows will not delete it)
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
