'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/provider-parity-routes.test.js
// The board's routes for a Codex/Copilot/Gemini conversation (2026-12-22): /btw answered by that provider from the
// board's log, 編輯重送 going back on Codex and refused plainly elsewhere, /btw listed among its commands, and on the
// page the 編輯 button only where it can work. Real board, fake provider processes; the real Codex CLI was run by hand.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-parity-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const CX = '66666666-7777-8888-9999-000000000000', CP = '12121212-3434-5656-7878-909090909090', OLD = '13131313-3434-5656-7878-909090909090';
const U1 = 'aaaaaaaa-0000-0000-0000-000000000001', U2 = 'aaaaaaaa-0000-0000-0000-000000000003', U0 = 'aaaaaaaa-0000-0000-0000-000000000009';
const now = Date.now();
const codexLog = [{ id: U1, role: 'user', text: '一', ts: now - 40000, turnId: 'T1' }, { id: 'a1', role: 'assistant', text: '答一', ts: now - 39000 },
  { id: U2, role: 'user', text: '二', ts: now - 30000, turnId: 'T2' }, { id: 'a2', role: 'assistant', text: '答二', ts: now - 29000 }];
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: CX, cwd: SB, title: 'codex one', provider: 'codex', threadId: 'th-1', compactCount: 0, msgCount: 4, createdAt: now - 50000, log: codexLog },
  { sessionId: OLD, cwd: SB, title: 'codex old', provider: 'codex', threadId: 'th-2', compactCount: 0, msgCount: 2, createdAt: now - 50000, log: [{ id: U0, role: 'user', text: '舊', ts: now - 40000 }, { id: 'a0', role: 'assistant', text: '舊答', ts: now - 39000 }] },
  { sessionId: CP, cwd: SB, title: 'copilot one', provider: 'copilot', copilotSessionId: 'cp-1', compactCount: 0, msgCount: 2, createdAt: now - 40000, log: [{ id: 'cu', role: 'user', text: '嗨', ts: now - 30000 }, { id: 'ca', role: 'assistant', text: '你好', ts: now - 29000 }] }]));
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');
const TOKEN = 'cd'.repeat(24);
const asked = [];
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
  btw: async (sid, cwd, question, by) => { asked.push({ sid, question, by }); return { ok: true, answer: 'A' }; },
};
// a Codex that goes back when asked and answers each turn
const fake = fakeCodexRpc((p, msg, call, n) => {
  if (msg.method === 'thread/revert') return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]);
  if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') lines(p, [{ method: 'item/completed', params: { item: { id: 'z' + n, type: 'agentMessage', text: '新答' } } }, { method: 'turn/completed', params: { turn: { id: 'x', status: 'completed', error: null } } }]);
});

test('routes and page for a Codex/Copilot conversation: /btw, 編輯重送, the commands list, the 編輯 button', async (t) => {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p + (p.includes('?') ? '&' : '?') + 't=' + TOKEN, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; };
  try {
    // /btw: the provider and the board's log go to the answering side
    const [bs, bj] = await call('/api/btw', { sessionId: CX, question: '剛剛說了什麼' });
    assert.deepStrictEqual([bs, bj.ok, bj.answer], [200, true, 'A']);
    assert.strictEqual(asked[0].by.provider, 'codex');
    assert.deepStrictEqual(asked[0].by.log.map((x) => x.text), ['一', '答一', '二', '答二']);
    // listed with its commands (and nothing of Claude's)
    const [, cmds] = await call('/api/commands?sid=' + CX);
    assert.deepStrictEqual(cmds.commands.map((x) => x.name), ['btw']);
    assert.match(cmds.commands[0].description, /Codex 回答/);
    // messages: which can be edited
    const [, ms] = await call('/api/messages?sid=' + CX);
    assert.deepStrictEqual(ms.items.map((x) => !!x.canEdit), [true, false, true, false]);
    const [, mp] = await call('/api/messages?sid=' + CP);
    assert.ok(mp.items.every((x) => !x.canEdit), 'Copilot: none');
    // 編輯重送: Copilot refused plainly; a Codex message from before turn ids refused plainly
    const [rs1, rj1] = await call('/api/rewind', { sessionId: CP, at: 'cu', text: 'x' });
    assert.deepStrictEqual([rs1, rj1.error], [400, 'Copilot 沒有退回到某一則的方法，這個對話不能編輯重送']);
    const [rs2, rj2] = await call('/api/rewind', { sessionId: OLD, at: U0, text: 'x' });
    assert.deepStrictEqual([rs2, rj2.error], [400, '這則是看板開始記 Codex 回合編號之前送的，沒辦法退回到它，不能編輯重送']);
    // an edit still going back (its revert not answered yet): a second one refused before anything is stopped
    channels.get(CX)._revertBusy = true;
    const [rb, rbj] = await call('/api/rewind', { sessionId: CX, at: U2, text: '再改' });
    channels.get(CX)._revertBusy = false;
    assert.deepStrictEqual([rb, rbj.error], [409, '上一次編輯還在退回中，等它送出後再改']);
    // something queued while it stopped (a schedule, LINE): refused, nothing changed
    const settled0 = channels.settled;
    channels.settled = async (sid) => { if (settled0) await settled0.call(channels, sid); channels.get(sid).turnQueue = [{ text: '排程的', yours: false }]; };
    const before = JSON.stringify(channels.get(CX).log);
    const [rq, rqj] = await call('/api/rewind', { sessionId: CX, at: U2, text: '二改' });
    channels.settled = settled0; channels.get(CX).turnQueue = [];
    assert.deepStrictEqual([rq, rqj.error], [409, '停下來的時候這個對話又有別的訊息在跑，沒有重來。等它跑完再改']);
    assert.strictEqual(JSON.stringify(channels.get(CX).log), before, 'log untouched');
    assert.strictEqual(channels.get(CX).revertBefore, undefined);
    // ... or one still in its UserPromptSubmit hook - neither started nor queued yet (review 2026-12-28: let through)
    channels.settled = async (sid) => { if (settled0) await settled0.call(channels, sid); channels.get(sid)._proxy = { cancelled: false }; };
    const [rp, rpj] = await call('/api/rewind', { sessionId: CX, at: U2, text: '二改' });
    channels.settled = settled0; channels.get(CX)._proxy = null;
    assert.deepStrictEqual([rp, rpj.error], [409, '停下來的時候這個對話又有別的訊息在跑，沒有重來。等它跑完再改']);
    assert.strictEqual(JSON.stringify(channels.get(CX).log), before, 'log untouched');
    assert.strictEqual(channels.get(CX).revertBefore, undefined);
    // Codex: back before the second message, the edited words sent
    // (and written down for the secretary, with when it was before it was sent, not when the one edited was)
    const told = require(SB + '/lib/secmem').at(path.dirname(require(SB + '/lib/config').CONFIG_FILE)), send0 = channels.send, t0 = Date.now(); let began = 0; told.save({ v: 1, next: 2, items: [{ id: 1, kind: 'fact', text: '窗口是小陳', at: 1 }], old: [] });
    channels.send = function (...a) { began = Date.now(); const r = send0.apply(this, a); while (Date.now() - began < 5); return r; };
    let rs3, rj3; try { [rs3, rj3] = await call('/api/rewind', { sessionId: CX, at: U2, text: '二改' }); } finally { channels.send = send0; }
    assert.deepStrictEqual(told.heard(0).map((x) => [x.sid, x.text, x.at >= t0 && x.at <= began]), [[CX, '二改', true]]); told.save({ v: 1, next: 2, items: [], old: [] });
    assert.deepStrictEqual([rs3, rj3.ok, rj3.inPlace, rj3.waitsRevert], [200, true, true, true], 'sent, not yet gone back: the page says so');
    for (let i = 0; i < 50 && !(channels.get(CX).log || []).some((x) => x.text === '新答'); i++) await new Promise((r) => setTimeout(r, 20));
    const sent = fake.calls[fake.calls.length - 1].sent;
    assert.deepStrictEqual(sent.find((m) => m.method === 'thread/revert').params, { threadId: 'th-1', beforeTurnId: 'T2' });
    assert.deepStrictEqual(channels.get(CX).log.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => x.text), ['一', '答一', '二改', '新答']);

    // the page: 編輯 on the Codex message that can go back, none on Copilot's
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
      const editsIn = async (sid, want) => {
        await p.evaluate((s) => openChat(s), sid);
        await p.waitForFunction(() => document.querySelectorAll('.msg.user').length >= 1, null, { timeout: 10000 });
        await p.waitForTimeout(600);
        return p.locator('.msg.user .edit-msg').count();
      };
      assert.strictEqual(await editsIn(CX), 2, 'Codex: both of its messages (each with its turn)');
      assert.strictEqual(await editsIn(CP), 0, 'Copilot: none');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    } finally { await b.close(); }
  } finally { await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
