'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// A message from or to another conversation, in the real page served by the real board (asked 2026-12-11: 醜、要能快速
// 跳回去、快速知道來自哪個對話). Above it: the other conversation's face, its title, its folder and when; a button to
// open it. Claude Code names a conversation "<folder>-<first 8 of its id>"; one not on the board, or an address, has
// its name and no button.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-peer-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work', 'projects/sc']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const OTHER = path.join(HOME, 'Supplier_Code'); fs.mkdirSync(OTHER);
const SID = '11111111-2222-3333-4444-555555555555', SID2 = '6fb9c6eb-b458-47f2-9c1a-d99e1724257c';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: '碳排頁', createdAt: Date.now() - 60000 },
  { sessionId: SID2, cwd: OTHER, title: '分頁統一', createdAt: Date.now() - 60000 },
]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
let u = 0; const id = () => 'u' + (++u);
const peer = (n, name, body) => ({ type: 'user', isMeta: true, uuid: id(), sessionId: SID, timestamp: ts(n), origin: Object.assign({ kind: 'peer', from: 'uds:\\\\.\\pipe\\LOCAL\\cc-msg-x', body }, name ? { name } : {}), message: { role: 'user', content: '<cross-session-message from="uds:x">' + body + '</cross-session-message>' } });
const L = [
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '改碳排頁' } },
  peer(1, 'Supplier_Code-6fb9c6eb', '內站前端的分頁統一已在本機提交，你可以改了。'),
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(2), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'SendMessage', input: { to: 'Supplier_Code-6fb9c6eb', message: '收到，我在那之後才改。' } }] } },
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"success":true}' }] } },
  peer(4, 'Gone-12345678', '一個不在看板上的對話。'),
  peer(5, '', '沒有名字的。'),
];
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.writeFileSync(path.join(CLAUDE, 'projects', 'sc', SID2 + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'v1', sessionId: SID2, timestamp: ts(0), message: { role: 'user', content: '統一分頁' } }) + '\n');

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
for (const view of [{ w: 1300 }, { w: 400 }, { w: 1300, dark: true }]) test('a message from another conversation: who, where from, a button to it (' + view.w + (view.dark ? ', dark' : '') + ')', async (t) => {
  let b, server, fail = 0; const fails = [];
  const check = (ok, what, got) => { if (!ok) { fail++; fails.push(what + '  →  ' + JSON.stringify(got)); } };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, colorScheme: view.dark ? 'dark' : 'light', serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .peer-msg', { timeout: 20000 }); await p.waitForTimeout(800);
    const rows = await p.evaluate(() => [...document.querySelectorAll('#col .peer-msg')].map((m) => ({ dir: m.classList.contains('in') ? 'in' : 'out', t: m.querySelector('.pm-who .t').textContent, m: m.querySelector('.pm-who .m').textContent, ava: m.querySelector('.pm-ava').textContent, go: m.querySelector('.pm-go') ? m.querySelector('.pm-go').textContent : null, body: m.querySelector('.cmt').textContent, goH: m.querySelector('.pm-go') ? Math.round(m.querySelector('.pm-go').getBoundingClientRect().height) : 0, goBg: m.querySelector('.pm-go') ? getComputedStyle(m.querySelector('.pm-go')).backgroundColor : '', page: getComputedStyle(document.getElementById('scroll')).backgroundColor, scheme: document.documentElement.dataset.scheme })));
    check(rows.length === 4, 'four messages between conversations', rows.length);
    const [a, o, g, n] = rows;
    check(a && a.dir === 'in' && a.t === '分頁統一' && /^另一個對話傳來 · Supplier_Code · /.test(a.m) && a.ava === 'SU' && a.go === '前往對話' && /內站前端/.test(a.body), 'from a conversation on the board: its title, folder, a button', a);
    check(o && o.dir === 'out' && o.t === '分頁統一' && /^傳給這個對話 · Supplier_Code · /.test(o.m) && o.go === '前往對話', 'sent to it: the same, the other way', o);
    check(g && g.t === 'Gone-12345678' && /^另一個對話傳來 · Gone · /.test(g.m) && g.go === null, 'one not on the board: its name, no button', g);
    check(n && n.t === '另一個對話' && n.go === null, 'no name: no button', n);
    check(a && a.goBg && a.goBg !== 'rgba(0, 0, 0, 0)' && a.goBg !== a.page, 'the button has a colour of its own (DESIGN.md: 按鈕一定要有底色)', a && [a.goBg, a.page]);
    check(!!a && a.scheme === (view.dark ? 'dark' : 'light'), 'the scheme asked for', a && a.scheme);
    if (process.env.SB_SHOTS) await (await p.$$('#col .peer-msg'))[0].screenshot({ path: path.join(process.env.SB_SHOTS, 'peer-test-' + view.w + (view.dark ? 'd' : '') + '.png') });
    // the button opens that conversation
    await p.click('#col .peer-msg .pm-go >> nth=0');
    await p.waitForFunction((sid) => location.hash === '#' + sid, SID2, { timeout: 10000 }).catch(() => {});
    const went = await p.evaluate(() => location.hash);
    check(went === '#' + SID2, '前往對話 opens the other conversation', went);
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
