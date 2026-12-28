'use strict';
const { tmpDir, inTmpDir, until } = require('./_tmp');
// node --test plugins/session-board/tests/antigravity-rewind.test.js
// 編輯重送 for an Antigravity conversation through the board's routes and on the page (2026-12-28): /api/messages says
// which messages can be edited, /api/rewind leaves the branch point for the turn that carries the edited words, and
// the page draws 編輯 only where it can work - Copilot and Gemini are still refused, each by its own name. Real board,
// a stand-in agy that keeps its sessions as agy 1.6.4 was measured to (tests/_agyfork.js); no real CLI is run.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-agyrewind-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK, { recursive: true });
const CP = '12121212-3434-5656-7878-909090909090', GM = '14141414-3434-5656-7878-909090909090', OLD = '15151515-3434-5656-7878-909090909090';
const now = Date.now();
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: CP, cwd: WORK, title: 'copilot one', provider: 'copilot', copilotSessionId: 'cp-1', compactCount: 0, msgCount: 2, createdAt: now - 40000, log: [{ id: 'cu', role: 'user', text: '嗨', ts: now - 30000 }, { id: 'ca', role: 'assistant', text: '你好', ts: now - 29000 }] },
  { sessionId: GM, cwd: WORK, title: 'gemini one', provider: 'gemini', geminiSessionId: 'gm-1', compactCount: 0, msgCount: 2, createdAt: now - 40000, log: [{ id: 'gu', role: 'user', text: '嗨', ts: now - 30000 }, { id: 'ga', role: 'assistant', text: '你好', ts: now - 29000 }] },
  // an Antigravity conversation from a board that kept no step ids (0.107.x)
  { sessionId: OLD, cwd: WORK, title: 'agy old', provider: 'antigravity', agySessionId: '5f0c1d2e-0000-4000-8000-00000000aaaa', compactCount: 0, msgCount: 2, createdAt: now - 40000, log: [{ id: 'ou', role: 'user', text: '舊', ts: now - 30000 }, { id: 'oa', role: 'assistant', text: '舊答', ts: now - 29000 }] }]));
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const Antigravity = require(SB + '/lib/antigravity');
const { said, noSync } = require('./_fake');
const { world } = require('./_agyfork');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const opts = {};   // the stand-in's switches, turned as the test goes
// (the turn of 沒話 ends with no words at all: the message after it has no branch point)
const w = world(Object.assign(opts, { reply: (s, text) => (/沒話$/.test(text) ? '' : '答' + s.turns.length + '〔' + s.turns.map((t) => said(t.user)).join('｜') + '〕') }));
const talk = (c) => c.log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text);
const usersOf = (c) => c.log.filter((x) => x.role === 'user');
const forkOf = (call) => call.sent.find((m) => m.method === 'session/fork');

test('routes and page for an Antigravity conversation: which messages can be edited, 編輯重送 by a branch, and Copilot/Gemini still refused by name', async (t) => {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: w.spawn, agyBin: () => '/fake/agy', agySync: noSync, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p + (p.includes('?') ? '&' : '?') + 't=' + TOKEN, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; };
  const idle = (c, n) => until(() => w.calls.length >= n && channels.status(c) === 'idle' && !c.revertBefore && !c._revertBusy);
  try {
    // a conversation of five turns, made through the board
    const c = channels.create(WORK, undefined, { provider: 'antigravity' }), AG = c.sessionId;
    let n = 0;
    for (const q of ['第一問', '第二問', '沒話', '第四問', '第五問']) { channels.send(AG, q, undefined, '', undefined, { yours: true }); await idle(c, ++n); }
    const S1 = c.agySessionId;
    assert.deepStrictEqual(usersOf(c).map((x) => x.agyAt), ['new', 'step-1', 'step-3', 'none', 'step-6']);

    // messages: which can be edited - all of yours but the one after the turn that said nothing
    const [, ms] = await call('/api/messages?sid=' + AG);
    assert.deepStrictEqual(ms.items.filter((x) => x.role === 'user').map((x) => [x.text, !!x.canEdit]), [['第一問', true], ['第二問', true], ['沒話', true], ['第四問', false], ['第五問', true]]);
    assert.ok(ms.items.filter((x) => x.role !== 'user').every((x) => !x.canEdit));
    for (const [sid, who] of [[CP, 'Copilot'], [GM, 'Gemini'], [OLD, 'an Antigravity conversation from before step ids']]) { const [, m] = await call('/api/messages?sid=' + sid); assert.ok(m.items.length && m.items.every((x) => !x.canEdit), who + ': none'); }

    // 編輯重送 refused, each in its own words - and by the name of the provider it is
    const [rs1, rj1] = await call('/api/rewind', { sessionId: CP, at: 'cu', text: 'x' });
    assert.deepStrictEqual([rs1, rj1.error], [400, 'Copilot 沒有退回到某一則的方法，這個對話不能編輯重送']);
    const [rs2, rj2] = await call('/api/rewind', { sessionId: GM, at: 'gu', text: 'x' });
    assert.deepStrictEqual([rs2, rj2.error], [400, 'Gemini 沒有退回到某一則的方法，這個對話不能編輯重送']);
    const [rs3, rj3] = await call('/api/rewind', { sessionId: OLD, at: 'ou', text: 'x' });
    assert.deepStrictEqual([rs3, rj3.error], [400, Antigravity.NO_EDIT_UNKNOWN]);
    const [rs4, rj4] = await call('/api/rewind', { sessionId: AG, at: usersOf(c)[3].id, text: 'x' });
    assert.deepStrictEqual([rs4, rj4.error], [400, Antigravity.NO_EDIT_NONE]);
    const [rs5, rj5] = await call('/api/rewind', { sessionId: AG, at: 'no-such-message', text: 'x' });
    assert.deepStrictEqual([rs5, rj5.error], [400, '找不到這則訊息，可能已經太舊、不在看板的紀錄裡了']);
    assert.strictEqual(w.calls.length, 5, 'nothing was started for any of them');
    // an edit still under way: a second one refused before anything is stopped
    c._revertBusy = {};
    const [rb, rbj] = await call('/api/rewind', { sessionId: AG, at: usersOf(c)[4].id, text: '再改' });
    c._revertBusy = false;
    assert.deepStrictEqual([rb, rbj.error], [409, '上一次編輯還在處理中，等它送出後再改']);
    // something queued while it stopped: refused, nothing changed and nothing left for the next turn to take
    const settled0 = channels.settled;
    channels.settled = async (sid) => { if (settled0) await settled0.call(channels, sid); channels.get(sid).turnQueue = [{ text: '排程的', yours: false }]; };
    const before = JSON.stringify(c.log);
    const [rq, rqj] = await call('/api/rewind', { sessionId: AG, at: usersOf(c)[4].id, text: '五改' });
    channels.settled = settled0; c.turnQueue = [];
    assert.deepStrictEqual([rq, rqj.error], [409, '停下來的時候這個對話又有別的訊息在跑，沒有重來。等它跑完再改']);
    assert.deepStrictEqual([JSON.stringify(c.log), c.revertBefore, c.agySessionId], [before, undefined, S1]);

    // a branch agy refuses: answered "sent", and then said in the conversation - log and session as they were
    opts.forkFail = { code: -32602, message: 'fork point message "step-6" is not a message of this agent' };
    const [rf, rfj] = await call('/api/rewind', { sessionId: AG, at: usersOf(c)[4].id, text: '五改' });
    assert.deepStrictEqual([rf, rfj.ok, rfj.waitsRevert, rfj.provider, rfj.fresh], [200, true, true, 'antigravity', false]);
    await idle(c, 6);
    delete opts.forkFail;
    const failed = c.log.filter((x) => x.role === 'error').pop();
    assert.strictEqual(failed && failed.text, 'Antigravity 沒能從你改的那一則之前分岔：Antigravity 說那一輪的步驟編號不在這個對話裡（fork point message "step-6" is not a message of this agent）。改過的訊息沒有送出，對話維持原本的內容。你改的字：五改');
    assert.deepStrictEqual([JSON.stringify(c.log.filter((x) => x.role !== 'error')), c.agySessionId], [before, S1]);

    // the fifth message, edited: a branch cut after the fourth turn, and the conversation goes on in it
    const [r5, r5j] = await call('/api/rewind', { sessionId: AG, at: usersOf(c)[4].id, text: '五改' });
    assert.deepStrictEqual([r5, r5j], [200, { ok: true, sessionId: AG, inPlace: true, waitsRevert: true, provider: 'antigravity', fresh: false }]);
    await idle(c, 7);
    const S2 = c.agySessionId;
    assert.deepStrictEqual(forkOf(w.calls[6]).params, { sessionId: S1, cwd: WORK, mcpServers: w.calls[6].sent[1].params.mcpServers, _meta: { jetbrains: { air: { fork: { messageId: 'step-6' } } } } });
    assert.ok(S2 !== S1 && w.sessions.get(S2).from === S1);
    assert.deepStrictEqual(talk(c).slice(-2), ['五改', '答5〔第一問｜第二問｜沒話｜第四問｜五改〕']);
    assert.strictEqual(usersOf(c).length, 5);

    // the page: 編輯 where the board knows what is before the message, and the edit carried out from the page
    if (!pw) return t.skip('no playwright');
    let b;
    for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
    if (!b) return t.skip('no Chromium / Chrome / Edge here');
    try {
      const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
      await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#homeAsk', { timeout: 20000 });
      const openIn = async (sid) => {
        await p.evaluate((s) => openChat(s), sid);
        await p.waitForFunction(() => document.querySelectorAll('.msg.user').length >= 1, null, { timeout: 10000 });
        await p.waitForTimeout(600);
      };
      // what the page has drawn: each of your messages, and whether 編輯 is on it
      const drawn = () => p.evaluate(() => [...document.querySelectorAll('.msg.user')].map((m) => { const b = m.querySelector('.edit-msg'), k = m.cloneNode(true); for (const x of k.querySelectorAll('button')) x.remove(); return [k.textContent.trim(), !!b, b ? b.title : '']; }));
      await openIn(AG);
      const d1 = await drawn();
      assert.deepStrictEqual(d1.map((x) => [x[0], x[1]]), [['第一問', true], ['第二問', true], ['沒話', true], ['第四問', false], ['五改', true]], 'Antigravity: 編輯 on every message with a branch point, none on the one after the turn that said nothing');
      assert.strictEqual(d1[1][2], '改這則訊息再送一次：正在進行的回覆會停下，Antigravity 從這則之前接出新的對話再送改好的字；接成功後，這則和之後的內容會從看板紀錄拿掉（原本那一段在 Antigravity 那邊還留著）');
      for (const [sid, who] of [[CP, 'Copilot'], [GM, 'Gemini'], [OLD, 'Antigravity, before step ids']]) { await openIn(sid); assert.strictEqual(await p.locator('.msg.user .edit-msg').count(), 0, who + ': none'); }
      // the second message edited on the page: the box says what will happen, and the conversation is read again once the branch is there
      await openIn(AG);
      // 編輯 is a button: it has a fill of its own - not see-through, not the page's colour - at rest and under the pointer (DESIGN.md; review 2026-12-28: it had none)
      const fill = await p.evaluate(() => { const btn = document.querySelector('.msg.user .edit-msg'); const rules = [...document.styleSheets].flatMap((sh) => { try { return [...sh.cssRules]; } catch (e) { return []; } });
        return { own: getComputedStyle(btn).backgroundColor, page: getComputedStyle(document.body).backgroundColor, hover: (rules.find((r) => r.selectorText === '.msg.user .edit-msg:hover') || { style: {} }).style.background || '' }; });
      assert.ok(!/^transparent$|,\s*0\)$/.test(fill.own) && fill.own !== fill.page, 'a fill of its own: ' + JSON.stringify(fill));
      assert.ok(/var\(--btn-h\)/.test(fill.hover), 'and under the pointer the deeper wash a grey button has (DESIGN.md: --btn-h; --hover is see-through): ' + JSON.stringify(fill));
      await p.locator('.msg.user .edit-msg').nth(1).click();
      const hint = await p.locator('.msg.user .edit-box .hint').textContent();
      assert.match(hint, /^送出後，正在進行的回覆會停下，Antigravity 從這則之前接出新的對話接著跑。接成功後，這則和之後的內容會從看板紀錄拿掉；原本那一段在 Antigravity 那邊還留著。/);
      await p.locator('.msg.user .edit-box textarea').fill('二改');
      await p.locator('.msg.user .edit-box .btn.primary').click();
      await p.waitForFunction(() => /等 Antigravity 從這則之前接出新的對話/.test(document.getElementById('said').textContent), null, { timeout: 10000 });
      assert.strictEqual(await p.locator('#said').textContent(), '已送出，等 Antigravity 從這則之前接出新的對話；接成功後舊的那幾則會從畫面拿掉，沒成功會在對話裡說明');
      await idle(c, 8);
      await p.waitForFunction(() => { const u = [...document.querySelectorAll('.msg.user')]; return u.length === 2 && /二改/.test(u[1].textContent) && /答2〔第一問｜二改〕/.test(document.querySelector('#chat, body').textContent); }, null, { timeout: 10000 });
      assert.deepStrictEqual((await drawn()).map((x) => [x[0], x[1]]), [['第一問', true], ['二改', true]], 'the messages gone back from are off the page, and the new one can be edited in its turn');
      assert.deepStrictEqual(forkOf(w.calls[7]).params._meta, { jetbrains: { air: { fork: { messageId: 'step-1' } } } });
      assert.deepStrictEqual(talk(c), ['第一問', '答1〔第一問〕', '二改', '答2〔第一問｜二改〕']);
      // the first message edited on the page: a new session, said as that
      await p.locator('.msg.user .edit-msg').nth(0).click();
      await p.locator('.msg.user .edit-box textarea').fill('一改');
      await p.locator('.msg.user .edit-box .btn.primary').click();
      await p.waitForFunction(() => /等 Antigravity 開出新的對話從頭來/.test(document.getElementById('said').textContent), null, { timeout: 10000 });
      await idle(c, 9);
      await p.waitForFunction(() => { const u = [...document.querySelectorAll('.msg.user')]; return u.length === 1 && /一改/.test(u[0].textContent); }, null, { timeout: 10000 });
      assert.deepStrictEqual(w.calls[8].sent.filter((m) => m.method).map((m) => m.method), ['initialize', 'session/new', 'session/prompt']);
      assert.deepStrictEqual([talk(c), c.sessionId], [['一改', '答1〔一改〕'], AG]);
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    } finally { await b.close(); }
  } finally { channels.shutdown(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
