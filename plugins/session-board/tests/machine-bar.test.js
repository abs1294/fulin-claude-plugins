'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The bar of this computer's load says how it is now, not how it was when it came up (asked 2026-12-25: 「已經偏離現狀了」):
// the same bar, its words written again. Run in a real browser - headless, no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-loadbar-');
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
const { Notices } = require(SB + '/lib/notices');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const file = path.join(CLAUDE, 'session-board', 'channels.json'), start = fs.readFileSync(file);
// (each test begins with the conversations as they were: one made long by the test before opens at its first new message, not at its end)
const said = IDS.map((id) => path.join(CLAUDE, 'projects', 'work', id + '.jsonl')).map((f) => [f, fs.readFileSync(f)]);
const run = async (t, body) => {
  let b, server; const fails = [];
  const check = (got, want, what) => { if (got !== want) fails.push(what + '  →  ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    fs.writeFileSync(file, start); for (const [f, x] of said) fs.writeFileSync(f, x);
    const channels = new Channels(file, { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const notices = new Notices(path.join(CLAUDE, 'session-board', 'board.db'));
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, notices, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' });
    await p.waitForSelector('.item', { timeout: 20000 }); await p.waitForTimeout(1500); await p.evaluate(() => { if (tour) tour.end(); }); await p.waitForTimeout(300);
    await body({ p, notices, check });
    check(errs.join('; '), '', 'errors on the page');
  } finally { await b.close(); if (server) { server.closeAllConnections && server.closeAllConnections(); server.close(); } }
  assert.deepStrictEqual(fails, []);
};
test('the load bar: its words follow the notice, quietly; put away, it stays away', (t) => run(t, async ({ p, notices, check }) => {
  const bar = () => p.evaluate(() => { const b = document.getElementById('machineBar'); return b && !b.hidden ? { text: b.querySelector('.mb-t').textContent, role: b.getAttribute('role'), buttons: [...b.querySelectorAll('button')].map((x) => x.textContent).join('|'), seen: b.getBoundingClientRect().height > 20 } : null; });
  const until = async (word) => { for (let i = 0; i < 100; i++) { const b = await bar(); if (word ? b && b.text.includes(word) : !b) break; await p.waitForTimeout(100); } return bar(); };
  const all = '看誰用最多|知道了|這次不再提示';
  notices.open({ key: 'machine:cpu', kind: 'machine', title: 'CPU 用了 100%', text: '超過你設的 85% 已經 2 分鐘。用最多的：PING 11%' }); await p.evaluate(() => poll());
  check(JSON.stringify(await until('PING')), JSON.stringify({ text: 'CPU 用了 100%超過你設的 85% 已經 2 分鐘。用最多的：PING 11%', role: 'alert', buttons: all, seen: true }), 'it came up');
  await p.evaluate(() => { document.querySelector('#machineBar button').dataset.mine = '1'; });
  await p.evaluate(() => drawNotices()); await p.waitForSelector('#noticeRows [data-machine]', { timeout: 10000 });
  notices.update('machine:cpu', 'CPU 用了 97%', '超過你設的 85% 已經 37 分鐘。用最多的：node 11%'); await p.evaluate(() => poll());
  check(JSON.stringify(await until('37 分鐘')), JSON.stringify({ text: 'CPU 用了 97%超過你設的 85% 已經 37 分鐘。用最多的：node 11%', role: 'group', buttons: all, seen: true }), 'as it is now, not said as new');
  check(await p.evaluate(() => { const w = document.querySelector('#noticeRows [data-machine]'); return w.querySelector('.bn-t').textContent + '|' + w.querySelector('.bn-x').textContent + '|' + w.querySelector('.bn-off').getAttribute('aria-label'); }), 'CPU 用了 97%|超過你設的 85% 已經 37 分鐘。用最多的：node 11%|收起這一則：CPU 用了 97%', 'the bell, open: the same words');
  check(await p.evaluate(() => document.getElementById('machineBar').getAttribute('aria-label')), '電腦負載示警', 'named'); await p.evaluate(() => closeBell());
  check(await p.evaluate(() => document.querySelector('#machineBar button').dataset.mine), '1', 'the buttons were not made again');
  // back under the point: it goes by itself, nothing pressed and nothing said
  notices.close('machine:cpu', 'eased'); await p.evaluate(() => poll()); check(await until(''), null, 'eased: gone by itself'); check(await p.evaluate(() => { const s = document.getElementById('said'); return !s || s.hidden || !s.textContent.includes('CPU'); }), true, 'nothing said of it');
  notices.open({ key: 'machine:cpu', kind: 'machine', title: 'CPU 用了 97%', text: 'x' }); await p.evaluate(() => poll()); check((await until('97%') || {}).role, 'alert', 'a new one is said');
  await p.locator('#machineBar button', { hasText: '看誰用最多' }).click(); check(await until(''), null, 'looked at: put away');
  notices.update('machine:cpu', 'CPU 用了 98%', '超過你設的 85% 已經 38 分鐘。'); await p.evaluate(() => poll()); await p.waitForTimeout(800); check(await bar(), null, 'its words changed: it does not come back');
}));
