'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// What you read loses its blue mark (asked 2026-12-24: 「明明就都有讀，還是顯示藍色的標記」): one "/api/seen" that was never
// answered held back every conversation's after it, until the page was reloaded. A conversation not read stays marked, a
// reload included. Run in a real browser - headless, no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-seen-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const IDS = ['a', 'b', 'c', 'd'].map((x) => x.repeat(8) + '-2222-3333-4444-666666666666'), now = Date.now();
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify(IDS.map((id, i) => ({ sessionId: id, cwd: WORK, title: 'conv ' + 'ABCD'[i], createdAt: now - 60000, lastResultAt: now - 20000, lastSeenAt: now - 50000 }))));
IDS.forEach((id, i) => fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', id + '.jsonl'), [
  { type: 'user', uuid: 'u1' + i, sessionId: id, timestamp: new Date(now - 40000).toISOString(), message: { role: 'user', content: '幫我看' } },
  { type: 'assistant', uuid: 'u2' + i, sessionId: id, timestamp: new Date(now - 20000).toISOString(), message: { id: 'm' + i, role: 'assistant', content: [{ type: 'text', text: i === 0 ? '這是很長的回覆，一行一行往下。\n\n'.repeat(60) : '短回覆。' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n'));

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
test('read, a conversation loses its mark - though an earlier answer never came', async (t) => {
  let b, server; const fails = [];
  const check = (got, want, what) => { if (got !== want) fails.push(what + '  →  ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    let hold = true; const asked = [];
    await p.route('**/api/seen', (route) => { const id = route.request().postDataJSON().sessionId; asked.push(id[0]); if (hold && id === IDS[1]) return; return route.continue(); });   // (B's: never answered)
    // marked in the list, and as the board keeps it: both
    const blue = () => p.evaluate(() => [...document.querySelectorAll('.item.review .t')].map((x) => x.textContent.trim().slice(-1)).sort().join(''));
    const kept = () => IDS.filter((id) => channels.unread(channels.get(id))).map((id) => id[0].toUpperCase()).join('');
    const both = async (want, what) => { for (let i = 0; i < 30 && (await blue() !== want || kept() !== want); i++) await p.waitForTimeout(100); check(await blue(), want, what + ' (list)'); check(kept(), want, what + ' (board)'); };
    const open = async (i) => { await p.locator('.item', { hasText: 'conv ' + 'ABCD'[i] }).first().click({ timeout: 5000 }); for (let k = 0; k < 9; k++) { await p.mouse.move(650 + k * 7, 420); await p.waitForTimeout(100); } };
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' });
    await p.waitForSelector('.item', { timeout: 20000 }); await p.waitForTimeout(1500); await p.evaluate(() => { if (tour) tour.end(); }); await p.waitForTimeout(300);
    await both('ABCD', 'none opened');
    // asked 2026-12-24: 「我還沒讀，他的藍色標記就被清空」 - the mouse moving while a long one is read in, by a press and by a reload
    const slow = (u) => u.pathname === '/api/messages', moving = async (n) => { for (let i = 0; i < n; i++) { await p.mouse.move(600 + i * 9, 300).catch(() => {}); await p.waitForTimeout(80); } };
    await p.route(slow, async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue().catch(() => {}); });
    await open(0); await moving(15); await both('ABCD', 'a long one opened, the mouse moving as it loads: its end not on screen');
    await p.reload({ waitUntil: 'load' }); await moving(35); await both('ABCD', 'reloaded on it, the mouse moving');
    await p.unroute(slow); await p.waitForTimeout(800);
    // could not be read in: nothing shown, nothing read
    await p.route(slow, (route) => route.abort()); await open(2); await moving(8); await both('ABCD', 'could not be loaded: not read'); await p.unroute(slow);
    await open(1); check(asked.join(''), 'b', 'B asked');
    await open(2); await both('ABD', 'C read while B is not answered');
    await open(3); await both('AB', 'D read as well');
    // B again: given up after 10 seconds, asked again at your next move there
    await open(1); hold = false; await p.waitForTimeout(8500); await p.mouse.move(700, 300); await p.mouse.move(712, 305);
    await both('A', 'B, given up and asked again');
    // a reload marks nothing read by itself
    await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#foot textarea', { timeout: 20000 }); await p.waitForTimeout(1200); await p.mouse.move(690, 300); await p.mouse.move(700, 310);
    await both('A', 'reloaded: what was not read is still marked');
    await open(0); await p.mouse.move(800, 400); for (let i = 0; i < 40; i++) { await p.mouse.wheel(0, 200); await p.waitForTimeout(10); }
    await both('', 'A read to its end');
    check(errs.join('; '), '', 'errors on the page');
  } finally { await b.close(); if (server) { server.closeAllConnections && server.closeAllConnections(); server.close(); } }
  assert.deepStrictEqual(fails, []);
});
