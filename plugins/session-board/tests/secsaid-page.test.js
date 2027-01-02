'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// What the secretary sent for you is told apart from what you typed (asked 2027-01-02), and what came of something handed out
// by voice, with nobody listening and no LINE, is shown on the page - in a real browser, headless.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-secsaid-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const M = require(SB + '/lib/secmark');
const SID = '11111111-2222-3333-4444-777777777777', t0 = Date.now() - 3600000, ts = (n) => new Date(t0 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: '週報', createdAt: t0 }]));
const user = (id, n, content) => ({ type: 'user', uuid: id, sessionId: SID, timestamp: ts(n), message: { role: 'user', content } }), bot = (id, n, text) => ({ type: 'assistant', uuid: id, sessionId: SID, timestamp: ts(n), message: { id: 'm' + id, role: 'assistant', content: [{ type: 'text', text }] } });
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [user('u1', 0, '我自己打的'), bot('a1', 1, '好。'), user('u2', 3000, M.put('合約處理到哪了')), bot('a2', 3001, '寫完了。')].map((x) => JSON.stringify(x)).join('\n') + '\n');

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

test('the mark: put once, never before a command, taken off again', () => {
  const x = M.put('你好\n第二行'); assert.ok(M.is(x) && !M.is('你好') && !M.is('他說（小秘書代傳）')); assert.strictEqual(M.put(x), x); assert.strictEqual(M.bare(x), '你好\n第二行');
  // what 「!」 commands printed goes ahead of it: still told apart, and the notes stay
  const notes = '<bash-input>ls</bash-input>\n<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>'; assert.ok(M.is(notes + '\n' + x)); assert.strictEqual(M.bare(notes + '\n' + x), notes + '\n你好\n第二行'); assert.ok(!M.is(notes + '\n你好')); assert.strictEqual(M.bare(notes.repeat(200) + 'x'), notes.repeat(200) + 'x');
  for (const c of ['/compact', ' !ls']) assert.strictEqual(M.put(c), c);
});
test('handed out by voice, the board started again: looked after at once, and told where you are reached', async () => {
  const state = require(SB + '/lib/voicesec').STATE, L = require(SB + '/lib/line'), at = Date.now() - 600000;
  const run = async (line, until) => {
    fs.writeFileSync(state, JSON.stringify({ jobs: [{ sid: SID, title: '週報', text: '合約處理到哪了', at, open: true, told: [] }] }));
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) }), port = await require('./_tmp').freePort();
    const server = createServer(TOKEN, port, { channels, secMs: 50, secAsk: async () => ({ ok: true, text: '寫完了。' }), noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    try { server.secretaries(line); const get = L._boardApi(port, TOKEN); for (let i = 0; i < 100; i++) { const r = await until(async () => (await get('GET', '/api/sessions')).json.sec); if (r) return r; await new Promise((r) => setTimeout(r, 50)); } throw new Error('never told'); } finally { server.close(); }
  };
  // no LINE: for the page
  const left = await run(null, async (sec) => { const x = await sec(); return x.length && x; }); assert.strictEqual(left.length, 1); assert.strictEqual(left[0].sid, SID); assert.match(left[0].text, /^「週報」回覆你：\n寫完了。/);
  // the conversation closed meanwhile: what it answered is read from its record, on the board as it is
  const ch = path.join(CLAUDE, 'session-board', 'channels.json'), was = fs.readFileSync(ch); fs.writeFileSync(ch, '[]');
  try { const gone = await run(null, async (sec) => { const x = await sec(); return x.length && x; }); assert.match(gone[0].text, /^「週報」回覆你：\n寫完了。/);
    // and when more was done after the words than one page holds
    const log = path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), had = fs.readFileSync(log, 'utf8'), L2 = had.trimEnd().split('\n');
    fs.writeFileSync(log, L2.slice(0, 3).concat(Array.from({ length: 300 }, (_, i) => JSON.stringify(bot('s' + i, 3000.5, '步驟' + i))), L2.slice(3)).join('\n') + '\n');
    try { const far = await run(null, async (sec) => { const x = await sec(); return x.length && x; }); assert.match(far[0].text, /^「週報」回覆你：\n寫完了。/); } finally { fs.writeFileSync(log, had); } } finally { fs.writeFileSync(ch, was); }
  // LINE set up: for it, and not on the page too
  const got = [], rest = await run({ conf: { userId: 'U' }, adopt: (j) => { got.push(...j); return true; } }, async (sec) => got.length && { page: await sec() }); assert.deepStrictEqual(rest.page, []); assert.strictEqual(got.length, 1); assert.match(got[0].said || '', /寫完了/);
  fs.unlinkSync(state);
});
for (const kind of ['chromium', 'webkit']) for (const wide of [1300, 390]) test('sent by the secretary: told apart, and what it brought back - ' + kind + ', ' + wide, async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server; for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no ' + kind + ' here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    let news = [{ id: 1, text: '「週報」回覆你：\n合約寫完了。\n（說「詳細」看全文）', job: { sid: SID, at: 1 } }, { id: 2, text: '第二則', job: { sid: SID, at: 2 } }];
    const voiceSec = { news: (read) => (news = news.filter((n) => n.id !== read)), talk: async () => ({}), open: () => null }, lineSec = { conf: {} };
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, voiceSec, lineSec, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: wide, height: 850 } }); ctx.setDefaultTimeout(10000); await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' }); await p.waitForFunction((sid) => sessions.some((s) => s.sessionId === sid), SID);
    // the list: who said it; and when you last did, not when it did
    const row = await p.evaluate((sid) => ({ said: [...document.querySelectorAll('.said')].map((x) => x.textContent), at: sessions.find((s) => s.sessionId === sid).saidAt }), SID);
    assert.ok(row.said.includes('小秘書：合約處理到哪了'), JSON.stringify(row)); assert.strictEqual(row.at, t0);
    // what it brought back, one at a time; the words of the voice are not on it
    await p.waitForSelector('.sec-left'); const card = () => p.evaluate(() => { const c = document.querySelector('.sec-left'); if (!c) return null; const r = c.getBoundingClientRect(); return { text: c.querySelector('.sec-reply').textContent, st: c.querySelector('.sec-st').textContent, fits: r.left >= 0 && r.right <= innerWidth && r.height > 0, go: !!c.querySelector('.sec-go') }; });
    assert.deepStrictEqual(await card(), { text: '「週報」回覆你：\n合約寫完了。', st: '小秘書帶回來的結果（還有 1 則）', fits: true, go: true });
    // closed meanwhile: no button for it; there again: it is
    assert.deepStrictEqual(await p.evaluate(() => { const was = sessions, l = [{ id: 1, sid: was[0].sessionId, text: 'x' }, { id: 2, sid: '', text: 'y' }], go = () => !!document.querySelector('.sec-left .sec-go'); sessions = []; secLeft(l); const a = go(); sessions = was; secLeft(l); return [a, go()]; }), [false, true]);
    await p.click('.sec-left .sec-go'); await p.waitForFunction(() => document.querySelectorAll('#col .msg.user').length === 2);
    await p.waitForFunction(() => { const c = document.querySelector('.sec-left .sec-reply'); return c && c.textContent === '第二則'; }); await p.click('.sec-left .sec-read'); await p.waitForFunction(() => !document.querySelector('.sec-left'));
    for (let i = 0; i < 50 && news.length; i++) await p.waitForTimeout(50); assert.deepStrictEqual(news, [], 'put away here is put away there');
    // the conversation: a line above the words, another colour than yours, and the words as they were
    const m = await p.evaluate(() => [...document.querySelectorAll('#col .msg.user')].map((x) => { const d = x.querySelector(':scope > div:not(.edit-box)'); return { by: (x.querySelector('.sec-by') || {}).textContent || '', own: x.querySelector('.own').textContent, bg: getComputedStyle(d).backgroundColor }; }));
    assert.deepStrictEqual(m.map((x) => [x.by, x.own]), [['', '我自己打的'], ['小秘書代傳', '合約處理到哪了']]); assert.notStrictEqual(m[0].bg, m[1].bg);
    assert.strictEqual(await p.evaluate(() => myMessages().length), 1, '↑ goes to your own'); assert.deepStrictEqual(errs, []);
    if (process.env.SB_SHOTS) await p.screenshot({ path: path.join(process.env.SB_SHOTS, 'sec-' + kind + wide + '.png') });
    assert.deepStrictEqual(await p.evaluate((t) => [foundWords({ last: t }), foundWords({ last: '我打的' }), foundWords({ hit: { who: 'sec', text: 'x' } })], M.put('看一下')), [' · 小秘書：看一下', ' · 你：我打的', ' · 小秘書代傳過：x']);
    // with LINE set up, or a page that listens, there is no card
    news = [{ id: 3, text: '第三則', job: { sid: SID, at: 3 } }]; const sec = () => p.evaluate(async () => (await api('/api/sessions')).data.sec);
    assert.strictEqual((await sec()).length, 1); lineSec.conf = { userId: 'U' }; assert.deepStrictEqual(await sec(), []);
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
});
