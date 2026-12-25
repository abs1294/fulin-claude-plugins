'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/board-live.test.js
// A reply while it is being written, in the real page in a real browser (headless, no window opened). Only the part
// still being written is laid out again each time (measured 2026-12-25: the whole reply again every 100 ms took 92 ms
// at 40 000 characters). Held here:
//  - at every moment of the writing, what stands on the page is exactly what laying the whole out at once gives -
//    lists that go on after an empty line, numbered ones, lists in lists, quotations, tables, code with empty lines in
//    it, a code block still open;
//  - what is already whole is left standing: the same nodes, not made again;
//  - the next reply starts from nothing.
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-live-');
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
const TOKEN = 'cd'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const TEXTS = [
  '# 標題\n\n第一段，有 **粗體** 和 `code`。\n第二行。\n\n第二段。\n\n## 小標\n\n- 一\n- 二\n\n- 三（空行後接著同一個清單）\n  接在三下面的字\n\n  - 三之一\n  - 三之二\n\n接著是一般的字。\n\n1. 甲\n2. 乙\n\n3. 丙\n\n1. 重新從一開始\n\n結尾。\n',
  '說明：\n\n```js\nconst a = 1;\n\nfunction f() {\n\n  return a;\n}\n```\n\n後面的字。\n\n| 欄 | 值 |\n|---|---|\n| a | 1 |\n| b | 2 |\n\n表格後面。\n\n> 引用一\n> 引用二\n\n> 另一段引用\n\n---\n\n最後一段沒有換行',
  '開頭就是清單：\n\n- a\n\n  縮排的字\n\n* b\n\n2026 年的事（數字開頭的一般段落）\n\n#不是標題\n\n##### 五個井號\n\n   三個空白開頭\n\n```\n沒關的程式碼\n\n還在裡面\n',
  '一行\n\n\n\n隔很多空行\n\n- x\n\n文字\n- y 緊接在文字後面\n\n1) 括號編號\n\n| 不是表格 |\n\n**粗體開頭的段落**\n\n[連結](https://example.com) 開頭\n\n`行內程式碼` 開頭\n\n中文段落。\n',
];
let n = 0; for (let i = 0; n < 30000; i++) { const s = '## 第 ' + i + ' 節\n\n說明 ' + i + '：plugins/x/y.js:' + i + ' 有 **重點**。\n\n- 項目一\n- 項目二\n\n| a | b |\n|---|---|\n| ' + i + ' | 2 |\n\n```js\nconst v' + i + ' = ' + i + ';\n```\n\n'; TEXTS[4] = (TEXTS[4] || '') + s; n += s.length; }

test('a reply being written: at every moment what stands is what the whole gives, and what is whole is not made again', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();   // (the board checks the Host against its own port)
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => /更新於/.test(document.getElementById('sideFootText').textContent), null, { timeout: 15000 });
  const r = await p.evaluate((TEXTS) => {
    // a column for the reply to be written into (liveDelta writes into #col, the open conversation's)
    let col = document.getElementById('col'); if (!col) { col = document.createElement('div'); col.id = 'col'; document.body.append(col); }
    const whole = (t) => { const nl = t.lastIndexOf('\n'); let done = nl >= 0 ? t.slice(0, nl + 1) : ''; const tail = nl >= 0 ? t.slice(nl + 1) : t; if (((done.match(/^```/mg) || []).length) % 2) done += '```\n'; const d = document.createElement('div'); d.innerHTML = done.trim() ? md(done) : ''; if (tail) d.append(el('span', 'live-tail', tail)); return d.innerHTML; };
    const bad = []; let draws = 0, kept = 0, seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return 1 + (seed % n); };
    TEXTS.forEach((text, ti) => {
      for (const step of [1, 7, 0]) {   // a character at a time, seven, and pieces of no fixed size
        if (step === 1 && text.length > 4000) continue;
        liveDone(); let at = 0, first = null;
        while (at < text.length) {
          const n = step || rnd(90); liveDelta(text.slice(at, at + n)); at += n; clearTimeout(liveTimer); liveDraw(); draws++;
          const now = liveNode.innerHTML, want = whole(text.slice(0, at));
          if (now !== want && bad.length < 3) bad.push({ text: ti, step, at, now: now.slice(-160), want: want.slice(-160) });
          if (liveStands > 0) { if (!first) first = liveNode.firstChild; else if (liveNode.firstChild !== first) bad.push({ text: ti, step, at, why: 'what stood was made again' }); }
        }
        kept = Math.max(kept, liveStands);
      }
    });
    const stood = liveStands; liveDone(); liveDelta('新的回覆\n'); clearTimeout(liveTimer); liveDraw();
    const fresh = [liveKept, liveStands, liveNode.innerHTML]; liveDone();
    return { bad, draws, kept, stood, fresh };
  }, TEXTS);
  assert.deepStrictEqual(r.bad, [], 'at each of ' + r.draws + ' moments: the same as the whole laid out at once');
  assert.ok(r.draws > 5000 && r.kept > 100, 'looked at ' + r.draws + ' moments; ' + r.kept + ' nodes stood at the most');
  assert.deepStrictEqual(r.fresh, [0, 0, '<p>新的回覆</p>'], 'the next reply starts from nothing');
  assert.deepStrictEqual(errs, [], 'nothing broke on the page');
});
// the made-up home removed (its database closed first: open, Windows will not delete it)
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
