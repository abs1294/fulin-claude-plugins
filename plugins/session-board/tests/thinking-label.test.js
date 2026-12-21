'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The working line in a conversation names who is working (2026-12-20: a Codex conversation said
// 「Claude 正在思考…」). The thinking/executing line, the composer's busy placeholder, the approval
// card, the not-sent-on shell card and the unread card all say the conversation's own provider -
// Claude, Codex or Copilot - never a hardcoded Claude.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-thinking-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-111111111111', CID = '11111111-2222-3333-4444-222222222222', PID = '11111111-2222-3333-4444-333333333333';
const log = [{ role: 'user', text: '看一下', at: Date.now() - 40000 }, { role: 'assistant', text: '好', at: Date.now() - 39000 }];
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: 'claude thinking test', createdAt: Date.now() - 60000 },
  { sessionId: CID, cwd: WORK, title: 'codex thinking test', createdAt: Date.now() - 50000, provider: 'codex', log },
  { sessionId: PID, cwd: WORK, title: 'copilot thinking test', createdAt: Date.now() - 40000, provider: 'copilot', log },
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
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

test('working/thinking labels name the conversation provider (2026-12-20)', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const words = async (sid) => {
      await p.goto('about:blank');   // (a hash change alone would not load the list again)
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => document.querySelector('#foot textarea'), null, { timeout: 20000 });
      return p.evaluate(() => {
        liveStatus = 'busy'; drawFoot(); drawExtras();
        const busy = document.querySelector('.typing') ? document.querySelector('.typing').textContent : '';
        const ph = document.querySelector('#foot textarea').placeholder;
        onLive({ type: 'thinking' });
        const thinking = document.querySelector('.typing') ? document.querySelector('.typing').textContent : '';
        const permEl = permCard({ requestId: 'x', tool: 'Bash', text: 'Get-Content -Raw README.md', where: 'C:\\proj', notes: ['在沙箱外執行'], scopes: [{ id: 'once', label: '是', note: '只放行這一步。' }, { id: 'rule', label: '是，之後不要再問：以「Get-Content -Raw README.md」開頭的指令', note: '規則寫進 Codex 自己的規則檔。' }] });
        const perm = permEl.textContent;
        const permParts = [...permEl.children].map((x) => x.className + ':' + x.textContent);
        const shell = pendingShell(active, { id: 1, command: 'ls', stdout: 'a', stderr: '' }).textContent;
        const unsent = unsentCard(active, { id: 'u', text: 'hi' }).textContent;
        const wasDefault = features.defaultProvider; features.defaultProvider = 'gemini';
        const homeGemini = homeProv(); features.defaultProvider = wasDefault;
        const permBtns = [...permEl.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent);
        const permDesc = (permEl.getAttribute('aria-describedby') || '').split(' ').filter(Boolean)
          .map((id) => { const n = permEl.querySelector('#' + CSS.escape(id)); return n ? n.textContent : 'MISSING:' + id; });
        // no allow option (none offered, or none well-formed): only 否, not asked "continue?" (review 2026-12-22)
        const denyOnly = [[], [{ bogus: 1 }]].map((sc) => { const e = permCard({ requestId: 'y', tool: 'Bash', text: 'make', scopes: sc });
          const desc = (e.getAttribute('aria-describedby') || '').split(' ').filter(Boolean).map((id) => { const n = e.querySelector('#' + CSS.escape(id)); return n ? n.textContent : 'MISSING:' + id; });
          return { parts: [...e.children].map((x) => x.className + ':' + x.textContent), btns: [...e.querySelectorAll('button')].map((b) => b.textContent), desc }; });
        return { busy, ph, thinking, perm, permParts, permBtns, permDesc, shell, unsent, prov: provWord('gemini'), homeGemini, denyOnly };
      });
    };
    for (const [sid, name] of [[SID, 'Claude'], [CID, 'Codex'], [PID, 'Copilot']]) {
      const w = await words(sid);
      assert.ok(w.busy.includes(name + ' 正在執行…'), name + ' busy line: ' + w.busy);
      assert.ok(w.thinking.includes(name + ' 正在思考…'), name + ' thinking line: ' + w.thinking);
      assert.ok(w.ph.startsWith(name + ' 正在執行。'), name + ' placeholder: ' + w.ph);
      assert.ok(w.perm.includes(name + ' 想要執行'), name + ' perm card: ' + w.perm);
      assert.ok(w.permParts.some((x) => x === 'dn-step:Get-Content -Raw README.md'), 'command on its own line: ' + w.permParts.join(' | '));
      assert.ok(w.permParts.some((x) => x.startsWith('hint:在 C:')), 'path on its own line');
      assert.ok(w.permParts.some((x) => x === 'hint:要繼續嗎？'), 'Claude Code prompt question: ' + w.permParts.join(' | '));
      assert.ok(w.perm.includes('是，之後不要再問：以「Get-Content -Raw README.md」開頭的指令'), 'option carries its rule, as Yes, and don\'t ask again for: …');
      assert.ok(w.permParts.some((x) => x.startsWith('row:是否') || x.includes('否')), 'No option present');
      assert.ok(w.permBtns.some((x) => x.includes('只放行這一步')), 'scope note reaches a screen reader, not title only: ' + w.permBtns.join(' | '));
      assert.ok(w.permDesc.some((x) => x.includes('Get-Content')) && w.permDesc.some((x) => x === '要繼續嗎？'),
        'aria-describedby carries what/where/question: ' + w.permDesc.join(' | '));
      for (const d of w.denyOnly) {
        assert.deepStrictEqual(d.btns, ['否'], 'deny-only card buttons: ' + d.parts.join(' | '));
        assert.ok(!d.parts.some((x) => x === 'hint:要繼續嗎？'), 'deny-only card not asked to continue: ' + d.parts.join(' | '));
        assert.strictEqual(d.parts.filter((x) => x.includes('這一步只能拒絕')).length, 1, 'deny-only card says so, once: ' + d.parts.join(' | '));
        assert.ok(d.desc.some((x) => x.includes('這一步只能拒絕')), 'and a screen reader hears why: ' + d.desc.join(' | '));
      }
      assert.ok(w.shell.includes('交給 ' + name), name + ' shell card: ' + w.shell);
      assert.ok(w.unsent.includes(name + ' 沒有讀到這則'), name + ' unsent card: ' + w.unsent);
      if (name !== 'Claude') assert.ok(!/Claude/.test(w.busy + w.thinking + w.ph + w.perm + w.shell + w.unsent), name + ' page still says Claude: ' + JSON.stringify(w));
      assert.strictEqual(w.prov, 'Gemini', 'gemini word ready for its provider');
      assert.strictEqual(w.homeGemini, 'gemini', 'a queue sitting on Gemini opens the first page as Gemini, not Claude');
    }
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally {
    try { await b.close(); } catch (e) {}
    if (server) await new Promise((r) => server.close(r));
  }
});
