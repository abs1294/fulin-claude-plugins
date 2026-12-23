'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/provider-toolfail.test.js
// A Codex/Copilot/Gemini step that failed (2026-12-22): drawn as failed on its line - live and after a reload, the
// same rule as Claude's (failedSteps) - and its line opened after a reload shows what it returned (the error's own
// words) from the board's log, not 「這個動作沒有更多內容可以顯示」 (/api/tool only read Claude transcripts).
// Real board, a fake Copilot process, the page in a real Chromium (rendered DOM read back, no screenshots).
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-toolfail-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const CP = '21212121-3434-5656-7878-909090909090';
const now = Date.now();
const ERR = '找不到檔案 nope.txt（ENOENT）';   // (lib/copilot.js errText: the message and its code)
// an earlier turn already in the log: a step the user refused (declined: not a failure) and one that went through
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: CP, cwd: SB, title: 'copilot fail', provider: 'copilot', copilotSessionId: 'cp-9', compactCount: 0, msgCount: 2, createdAt: now - 60000, log: [
    { id: 'u0', role: 'user', text: '先前', ts: now - 50000 },
    { id: 'd0', role: 'tool', tool: 'Edit', text: 'x.js', detail: 'denied', useId: 'dz', toolFailed: true, declined: true, ts: now - 49000 },
    { id: 'a0', role: 'assistant', text: '先前答', ts: now - 48000 }] }]));
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const { Channels } = require(SB + '/lib/chat');
const { fakeCopilotRpc, lines, noSync } = require('./_fake');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
// one turn: a command that fails (its error, an object), then a read that goes through
const fake = fakeCopilotRpc((p) => {
  lines(p, [
    { type: 'session.resume', data: { sessionId: 'cp-9' } },
    { type: 'assistant.turn_start', data: {} },
    { type: 'tool.execution_start', data: { toolCallId: 'f1', toolName: 'bash', arguments: { command: 'cat nope.txt' } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'f1', toolName: 'bash', success: false, error: { message: '找不到檔案 nope.txt', code: 'ENOENT' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'k1', toolName: 'view', arguments: { path: 'a.js' } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'k1', success: true, result: { content: 'hello' } } },
    { type: 'assistant.message', data: { content: '做完了' } },
    { type: 'result', sessionId: 'cp-9', exitCode: 0, usage: {} },
  ]);
  p.emit('exit', 0);
}, 6161);

test('a failed Copilot step: failed on its line live and after a reload, and its error shown when opened', async (t) => {
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: HOME });
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p + (p.includes('?') ? '&' : '?') + 't=' + TOKEN, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; };
  const turn = async () => {
    const [ss, sj] = await call('/api/send', { sessionId: CP, text: '讀檔' });
    assert.deepStrictEqual([ss, sj.ok], [200, true]);
    for (let i = 0; i < 100 && !(channels.get(CP).log || []).some((x) => x.text === '做完了'); i++) await new Promise((r) => setTimeout(r, 20));
  };
  // what the steps of the log are, and what the routes give for them
  const routes = async () => {
    const log = channels.get(CP).log;
    const bad = log.find((x) => x.role === 'tool' && x.useId === 'f1'), ok = log.find((x) => x.role === 'tool' && x.useId === 'k1'), refused = log.find((x) => x.useId === 'dz');
    assert.ok(bad && bad.toolFailed && bad.detail === ERR, "the failed step logged with its error: " + JSON.stringify(log));
    const [, ms] = await call('/api/messages?sid=' + CP);
    assert.deepStrictEqual(ms.failed, ['f1'], 'the failed step only: not the refused one, not the one that went through');
    assert.strictEqual(ms.items.find((x) => x.id === bad.id).useId, 'f1');
    assert.ok(ms.items.every((x) => !('detail' in x)), 'details stay out of the page of history (asked for one at a time)');
    const [ts, tj] = await call('/api/tool?sid=' + CP + '&id=' + encodeURIComponent(bad.id));
    assert.deepStrictEqual([ts, tj.detail], [200, ERR]);
    const [ts2, tj2] = await call('/api/tool?sid=' + CP + '&id=' + encodeURIComponent(ok.id));
    assert.deepStrictEqual([ts2, tj2.detail], [200, 'hello']);
    const [ts3] = await call('/api/tool?sid=' + CP + '&id=' + encodeURIComponent(refused.id) + 'x');
    assert.strictEqual(ts3, 404, 'an id not in the log: not found, as before');
    return { bad, ok };
  };
  try {
    if (!pw) { await turn(); await routes(); return t.skip('no playwright: routes only'); }
    let b;
    for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
    if (!b) { await turn(); await routes(); return t.skip('no Chromium / Chrome / Edge here: routes only'); }
    try {
      const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
      await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      const open = async () => {
        await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#homeAsk', { timeout: 20000 });
        await p.evaluate((s) => openChat(s), CP);
        await p.waitForFunction(() => document.querySelectorAll('.msg.user').length >= 1, null, { timeout: 10000 });
        await p.waitForTimeout(600);
      };
      // what the page drew of the steps: each line's class, words, and its fold's line
      const lines0 = () => p.evaluate(() => [...document.querySelectorAll('#col .tl')].map((l) => ({ failed: l.classList.contains('failed'),
        text: (l.querySelector(':scope > summary') || l).textContent.trim(), mark: (l.querySelector('.tf') || {}).textContent || '',
        color: l.querySelector('.tf') ? getComputedStyle(l.querySelector('.tf')).color : '', fold: l.closest('details.tools').querySelector(':scope > summary').textContent })));
      await open();
      // live
      await turn();
      await p.waitForFunction(() => [...document.querySelectorAll('#col .tl')].some((l) => /a\.js/.test(l.textContent)), null, { timeout: 10000 });
      const live = await lines0();
      const red = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--red').trim());
      const want = (rows) => {
        const refused = rows.find((x) => /x\.js/.test(x.text)), bad = rows.find((x) => /nope\.txt/.test(x.text)), ok = rows.find((x) => /a\.js/.test(x.text));
        return { refused: refused && refused.failed, bad: bad && [bad.failed, bad.mark], ok: ok && ok.failed, fold: bad && bad.fold };
      };
      const lv = want(live);
      assert.deepStrictEqual([lv.bad, lv.ok], [[true, '失敗'], false], 'live: the failed step marked, the other not: ' + JSON.stringify(live));
      assert.match(lv.fold, /2 個動作（1 個失敗）/, 'its fold says so while closed');
      assert.strictEqual(await p.evaluate(() => failedSteps.has('f1')), true, 'live: a failed step, so not taken as a way round a refused one (bypassOf), as Claude\'s toolerr');
      assert.ok(live.find((x) => x.failed).color, 'drawn in a color');
      const { bad } = await routes();
      // after a reload: the same, and opening the failed line shows the error from the board's log
      await open();
      const again = await lines0();
      const rv = want(again);
      assert.deepStrictEqual([rv.refused, rv.bad, rv.ok], [false, [true, '失敗'], false], 'reloaded: the failed step marked, the refused and the good not: ' + JSON.stringify(again));
      assert.match(rv.fold, /2 個動作（1 個失敗）/);
      const shown = await p.evaluate(async (id) => {
        const it = items.find((x) => x.id === id); const l = it._node; l.closest('details.tools').open = true; l.open = true;
        for (let i = 0; i < 100 && /讀取中/.test(l.querySelector('pre').textContent); i++) await new Promise((r) => setTimeout(r, 20));
        return l.querySelector('pre').textContent;
      }, bad.id);
      assert.strictEqual(shown, ERR, 'opened after a reload: the error, not 這個動作沒有更多內容可以顯示');
      // Claude's toolerr marks a line already drawn, the same way
      const cl = await p.evaluate(() => { onLive({ type: 'tool', useId: 'cl1', tool: 'Bash', text: 'false', detail: 'false' }); const before = items.find((x) => x.useId === 'cl1')._node.classList.contains('failed');
        onLive({ type: 'toolerr', useId: 'cl1' }); const n = items.find((x) => x.useId === 'cl1')._node; return [before, n.classList.contains('failed'), (n.querySelector('.tf') || {}).textContent || '']; });
      assert.deepStrictEqual(cl, [false, true, '失敗'], 'toolerr after the step: its line drawn failed');
      t.diagnostic('DOM live: ' + JSON.stringify(live) + ' | reloaded: ' + JSON.stringify(again) + ' | --red ' + red + ' | opened: ' + shown);
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    } finally { await b.close(); }
  } finally { await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});

// A step the user refused on Codex (declined) is logged as such, so a reload does not draw it as a failure (the server's
// failed list leaves it out, above); before 2026-12-22 the log kept toolFailed alone.
test('a Codex step the user declined: logged declined, not in the failed list', async () => {
  const { fakeCodexRpc, codexHandshake } = require('./_fake');
  const d = tmpDir('session-board-declined-');
  const fx = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-d' }) && msg.method === 'turn/start') lines(p, [
      { method: 'item/completed', params: { item: { id: 'c1', type: 'commandExecution', command: 'rm x', status: 'declined', aggregatedOutput: '' } } },
      { method: 'item/completed', params: { item: { id: 'c2', type: 'commandExecution', command: 'cat y', status: 'failed', exitCode: 1, aggregatedOutput: 'no y' } } },
      { method: 'item/completed', params: { item: { id: 'z', type: 'agentMessage', text: '好' } } },
      { method: 'turn/completed', params: { turn: { id: 'x', status: 'completed', error: null } } }]);
  });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fx.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.strictEqual(ch.send(c.sessionId, '做', undefined, '', undefined, { yours: true }).ok, true);
  for (let i = 0; i < 100 && !(c.log || []).some((x) => x.text === '好'); i++) await new Promise((r) => setTimeout(r, 20));
  const steps = c.log.filter((x) => x.role === 'tool').map((x) => [x.useId, !!x.toolFailed, !!x.declined]);
  assert.deepStrictEqual(steps, [['c1', true, true], ['c2', true, false]]);
});
