'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The permission line under a conversation's title, in the real page served by the real board (review 2026-12-11,
// rewritten for the 2026-12-21 design): Claude's line follows Claude's own mode (the computer defaultMode plan, with
// the 「依這台電腦的 Claude Code 設定」 note, until its process says its own); a Codex conversation's line says its
// authorization is Codex's own config with the card on the board, and an ordinary Codex turn really sends no
// sandbox/approval override at all - Claude's plan default is not mapped onto Codex, what the page says is what runs.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-modeline-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
fs.writeFileSync(path.join(CLAUDE, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-666666666666', CID = '11111111-2222-3333-4444-777777777777';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: 'mode test', createdAt: Date.now() - 60000 },
  { sessionId: CID, cwd: WORK, title: 'codex mode test', createdAt: Date.now() - 50000, provider: 'codex', log: [{ role: 'user', text: '看一下', at: Date.now() - 40000 }, { role: 'assistant', text: '好', at: Date.now() - 39000 }] },
]));
const ts = (n) => new Date(Date.now() - 50000 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const Codex = require(SB + '/lib/codex');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

test('permission line: one mode source, the computer-setting note when inherited (2026-12-11)', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    // (no spawn given: a test that starts no process; killTree is never reached)
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const line = async (sid) => {
      await p.goto('about:blank');   // (a hash change alone would not load the list again)
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => { const m = document.getElementById('modeLine'); return m && m.textContent; }, null, { timeout: 20000 });
      return p.evaluate(() => document.getElementById('modeLine').textContent);
    };
    const inherited = await line(SID);
    assert.match(inherited, /^權限：plan（只規劃）/, 'the computer default shown: ' + inherited);
    assert.match(await p.evaluate(() => document.getElementById('modeLine').title), /規劃模式.*依這台電腦的 Claude Code 設定/, 'said to be the computer setting');
    channels.get(SID).mode = 'auto'; channels.get(SID).proc = { stdin: { write() {}, end() {} }, kill() {} };   // as its process's init would say
    // the board keeps its session list for a second: load again until the line has moved on (a slow machine
    // may take longer), at most 10 s - not a fixed wait
    let own = ''; const until = Date.now() + 10000;
    do { own = await line(SID); } while (/plan/.test(own) && Date.now() < until && !(await p.waitForTimeout(300)));
    assert.match(own, /^權限：auto ▾$/, 'its own mode: ' + own);
    assert.ok(!/依這台電腦/.test(await p.evaluate(() => document.getElementById('modeLine').title)), 'no note');
    channels.get(SID).proc = null;
    const cx = await line(CID);
    assert.match(cx, /^Codex 授權照它自己的設定/, 'Codex follows its own config, not the Claude plan default: ' + cx);
    assert.match(cx, /授權卡/, 'and the card is promised on the board: ' + cx);
    assert.strictEqual(channels.accessFor(channels.get(CID)), '', 'an ordinary Codex conversation gets no board access');
    const tp = Codex.threadParams({ threadId: 'th-1', cwd: WORK });
    assert.ok(!('sandbox' in tp) && !('approvalPolicy' in tp), 'its turn sends no authorization override, as the line says');
    assert.deepStrictEqual(Codex.argsFor(), ['app-server'], 'the app-server, whose approval requests become the card');
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally {
    try { await b.close(); } catch (e) {}
    if (server) await new Promise((r) => server.close(r));
  }
});
