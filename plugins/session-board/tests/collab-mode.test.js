'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Permission modes in a collaboration (asked 2026-12-29): the board writes to its own conversations, so auto and bypass
// reach each other; only a terminal session's own messages are held between two modes. So: nothing is ticked for you, and
// the warning is there only with a terminal member. Run in a real browser, headless; no Claude is started.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-cmode-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const id = (n) => '11111111-2222-3333-4444-77777777770' + n, AUTO = id(1), BYPASS = id(2), TERM = id(3), CODEX = id(4);
fs.writeFileSync(path.join(CLAUDE, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
const chan = (sessionId, title, more) => Object.assign({ sessionId, cwd: WORK, title, createdAt: Date.now() - 60000 }, more);
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([chan(AUTO, 'auto one'), chan(BYPASS, 'bypass one', { skipPermissions: true }), chan(CODEX, 'codex one', { provider: 'codex', skipPermissions: true, log: [] })]));
fs.writeFileSync(path.join(CLAUDE, 'sessions', process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: TERM, cwd: WORK, name: 'term-one', kind: 'interactive', startedAt: Date.now() - 60000, updatedAt: Date.now() - 1000, status: 'idle' }));
const said = (sid, mode) => fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', sid + '.jsonl'), [{ type: 'permission-mode', permissionMode: mode, sessionId: sid }, { type: 'user', uuid: 'u' + sid, sessionId: sid, timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
for (const s of [AUTO, BYPASS]) said(s, 'auto');
said(TERM, 'bypassPermissions');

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
async function board(t, view, fn) {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext(Object.assign({ viewport: view, serviceWorkers: 'block' }));
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(700);
    const post = async (at, body) => (await fetch('http://127.0.0.1:' + port + at, { method: 'POST', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: JSON.stringify(body) })).json();
    await fn({ p, channels, post });
    assert.deepStrictEqual(errs, [], 'no page errors');
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
}

const VIEW = { width: 1200, height: 900 };
const make = async (post, ...sids) => { const r = await post('/api/collab/create', { goal: 'g', members: sids.map((sessionId, i) => ({ sessionId, role: 'M' + i })) }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const shown = async (p, cid) => { await p.evaluate((n) => drawCollabOne(n), cid); await p.waitForSelector('.collab-members'); return p.evaluate(() => ({ warn: [...document.querySelectorAll('.banner.warn')].map((x) => x.textContent).filter((x) => x.includes('權限模式')), modes: [...document.querySelectorAll('.cm-st')].map((x) => x.textContent) })); };

test('the form: bypass is not ticked; a terminal session picked brings the note, taken out it goes', (t) => board(t, VIEW, async ({ p }) => {
  await p.evaluate(() => drawCollab(null, true)); await p.waitForSelector('#collabBypass', { state: 'attached' });
  p.setDefaultTimeout(8000);
  const note = p.locator('.collab-term'), step = (n) => p.locator('.cw-step').nth(n).click();
  assert.strictEqual(await p.locator('#collabBypass').isChecked(), false, 'not ticked');
  await p.locator('.collab-new textarea').first().fill('一起做'); await step(1);
  const pick = async (...words) => { await p.locator('.cw-add').click(); for (const w of words) await p.locator('.cw-opt', { hasText: w }).locator('input').check(); await p.keyboard.press('Escape'); };
  await pick('auto one', 'bypass one'); await step(2);
  assert.ok(await p.locator('#collabBypass').isVisible() && !await note.isVisible(), 'board conversations only: no note');
  await step(1); await pick('· 終端機'); await step(2);
  assert.ok(await note.isVisible(), 'a terminal session: the note'); assert.match(await note.textContent(), /權限模式要一樣才送得到/);
  await step(1);
  // (off the 小組: the same ✕ as every list's - tests/row-x.test.js - inside its row, on a computer and on a phone's width)
  for (const w of [VIEW.width || 1300, 390]) {
    await p.setViewportSize({ width: w, height: 844 }); await p.waitForTimeout(300);
    const o = await p.evaluate(() => { const e = document.querySelector('.cw-row .rm-x'), r = e.getBoundingClientRect(), row = e.closest('.cw-row').getBoundingClientRect(); return { icon: !!e.querySelector('svg.ico'), text: e.textContent, says: e.getAttribute('aria-label'), w: r.width, h: r.height, right: row.right - r.right, over: [...e.parentElement.children].filter((x) => x !== e).some((x) => { const q = x.getBoundingClientRect(); return q.left < r.right - 1 && q.right > r.left + 1 && q.top < r.bottom - 1 && q.bottom > r.top + 1; }), bg: getComputedStyle(e).backgroundColor }; });
    assert.ok(o.icon && o.text === '' && /^移出小組：/.test(o.says) && o.w >= 34 && Math.abs(o.w - o.h) <= 1 && o.right >= 0 && !o.over && o.bg !== 'rgba(0, 0, 0, 0)', JSON.stringify([w, o]));
  }
  await p.setViewportSize({ width: VIEW.width || 1300, height: VIEW.height || 900 });
  await p.locator('.cw-row', { hasText: '· 終端機' }).locator('.rm-x').click(); await step(2);
  assert.ok(!await note.isVisible(), 'taken out: gone');
}));

test('auto with bypass, both on the board: started without changing either mode, no warning', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const r = await make(post, AUTO, BYPASS, CODEX), s = await shown(p, r.id);
  assert.deepStrictEqual(s.warn, []);
  assert.ok(/auto$/.test(s.modes[0]) && /bypass/.test(s.modes[1]), JSON.stringify(s.modes));
  assert.ok(!channels.get(AUTO).skipPermissions, 'left in its own mode');
}));

test('a terminal session in another mode than a board conversation: warned; in the same: not', (t) => board(t, VIEW, async ({ p, post }) => {
  const off = await shown(p, (await make(post, AUTO, TERM)).id);
  assert.strictEqual(off.warn.length, 1); assert.match(off.warn[0], /終端機 session 傳訊息給模式不同的成員/);
  assert.deepStrictEqual((await shown(p, (await make(post, BYPASS, TERM)).id)).warn, []);
}));

test('a terminal session with a Codex conversation only: its mode is not compared; one whose mode is not known: said so', (t) => board(t, VIEW, async ({ p, post }) => {
  assert.deepStrictEqual((await shown(p, (await make(post, CODEX, TERM)).id)).warn, []);
  const f = path.join(CLAUDE, 'projects', 'work', TERM + '.jsonl'), was = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, was.split('\n').slice(1).join('\n'));
  try { const s = await shown(p, (await make(post, BYPASS, TERM)).id); assert.strictEqual(s.warn.length, 1); assert.match(s.warn[0], /看不出 M1 用的權限模式/); } finally { fs.writeFileSync(f, was); }
}));

test('collabBypass kept as true: ticked in the form, and used when the request does not say', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const r = await post('/api/config', { collabBypass: true }); assert.ok(r.ok, JSON.stringify(r));
  await p.evaluate(() => drawCollab(null, true)); await p.waitForSelector('#collabBypass', { state: 'attached' });
  assert.strictEqual(await p.locator('#collabBypass').isChecked(), true);
  await make(post, AUTO, BYPASS); assert.strictEqual(channels.get(AUTO).skipPermissions, true);
}));
