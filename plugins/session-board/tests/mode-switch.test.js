'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The permission mode of one conversation, seen and changed under its title (asked 2026-12-29: 「我怎麼知道我這個 session 是
// auto mode 還是 bypass」, then 「但我不能切換模式」). Run in a real browser, headless; no Claude is started - what a real one
// does when it is resumed with and without the flag was measured by hand (bypassPermissions, auto, bypassPermissions).
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-modesw-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const id = (n) => '11111111-2222-3333-4444-77777777770' + n, AUTO = id(1), BYPASS = id(2), TERM = id(3), CODEX = id(4);
fs.writeFileSync(path.join(CLAUDE, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
const chan = (sessionId, title, more) => Object.assign({ sessionId, cwd: WORK, title, createdAt: Date.now() - 60000 }, more);
const fresh = () => fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([chan(AUTO, 'auto one'), chan(BYPASS, 'bypass one', { skipPermissions: true }), chan(CODEX, 'codex one', { provider: 'codex', skipPermissions: true, log: [] })]));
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
    fresh();   // (each test its own start: what the one before saved is not left in it)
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

const VIEW = { width: 1200, height: 900 }, PHONE = { width: 390, height: 780 };
const go = async (p, sid) => { await p.evaluate((x) => openChat(x), sid); await p.waitForSelector('#modeLine', { state: 'attached' }); };
const label = (p) => p.locator('#modeLine').textContent();
const until = (p, re) => p.waitForFunction((x) => new RegExp(x).test((document.getElementById('modeLine') || {}).textContent || ''), re.source, { timeout: 8000 });

test('the label says the mode by its name; bypass asks first, 取消 leaves it, then on and back', (t) => board(t, VIEW, async ({ p, channels }) => {
  await go(p, AUTO); assert.strictEqual(await label(p), '權限：auto ▾');
  const pick = async (words) => { await p.locator('#modeLine').click(); await p.locator('.more-item', { hasText: words }).click(); };
  await p.locator('#modeLine').click();
  assert.deepStrictEqual(await p.locator('.menu-at .more-item, .more-menu:visible .more-item').evaluateAll((l) => [...new Set(l)].map((x) => [x.textContent, x.getAttribute('aria-pressed')])), [['跟著這台電腦的設定：auto', 'true'], ['bypass（全部不問）', 'false']]);
  await p.keyboard.press('Escape');
  await pick('bypass'); await p.locator('.grp-dlg').waitFor(); assert.strictEqual(await p.evaluate(() => document.activeElement.textContent), '取消', 'the safe one first');
  await p.locator('.grp-dlg .btn', { hasText: '取消' }).click();
  assert.deepStrictEqual([channels.bypasses(channels.get(AUTO)), await label(p)], [false, '權限：auto ▾']);
  await pick('bypass'); await p.locator('.grp-dlg .btn.primary').click(); await until(p, /^權限：bypass ▾$/);
  assert.strictEqual(channels.bypasses(channels.get(AUTO)), true); assert.ok(!await p.locator('.grp-dlg').count(), 'the window is closed');
  channels.get(AUTO).startedBypass = true; channels._onLine(channels.get(AUTO), JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'bypassPermissions' }));   // its process says so
  await pick('跟著這台電腦'); await until(p, /^權限：auto ▾$/);
  assert.strictEqual(channels.bypasses(channels.get(AUTO)), false);
  assert.match(await p.locator('#modeLine').getAttribute('title'), /依這台電腦的 Claude Code 設定/);
}));

test('changed while it works: not interrupted, said on the label, changed when the turn is over', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const c = channels.get(AUTO); let ended = 0;
  c.mode = 'auto'; c.proc = { pid: 0, stdin: { end() {} }, kill() { ended++; } }; c.state = 'busy';
  const r = await post('/api/mode', { sessionId: AUTO, bypass: true });
  assert.deepStrictEqual([r.ok, r.now, ended], [true, false, 0]);
  await go(p, AUTO); await until(p, /^權限：auto → bypass（做完就換） ▾$/);
  const room = await p.evaluate(() => { const m = document.getElementById('modeLine'), b = document.querySelector('.head .who .s b'), q = b.getBoundingClientRect(), l = b.parentElement.getBoundingClientRect(); return { cut: m.scrollWidth > m.clientWidth + 1, state: b.textContent && q.width > 0 && q.right <= l.right + 1 }; });
  assert.deepStrictEqual(room, { cut: false, state: true }, 'whole, and the state still beside it');
  const again = await post('/api/mode', { sessionId: AUTO, bypass: true }); assert.deepStrictEqual([again.ok, again.now, ended], [true, false, 0], 'asked twice: the same');
  channels._setState(c, 'idle'); assert.deepStrictEqual([ended, c.proc], [1, null]);
  await until(p, /^權限：bypass ▾$/);
}));

test('a background command still running: not ended for the change', (t) => board(t, VIEW, async ({ channels }) => {
  const c = channels.get(AUTO); let ended = 0;
  c.proc = { pid: 0, stdin: { end() {} }, kill() { ended++; } }; c.state = 'idle'; c.tasks.set('t', {});
  assert.deepStrictEqual([channels.setBypass(AUTO, true).now, ended], [false, 0]);
  channels.wakeGraceMs = 100; channels._onTask(c, { type: 'system', subtype: 'task_notification', task_id: 't', status: 'completed' });
  assert.strictEqual(ended, 0, 'Claude may go on with it: not at once');
  for (let k = 0; k < 40 && !ended; k++) await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual([ended, c.proc], [1, null], 'that work over and no turn after it: changed');
}));

test('back from bypass while it works: told at once, not after the turn; the label amber until it says so', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const c = channels.get(BYPASS), wrote = []; let ended = 0, deaf = true;
  const answer = () => channels._onLine(c, JSON.stringify({ type: 'system', subtype: 'status', permissionMode: 'auto' }));
  c.mode = 'bypassPermissions'; c.modeForced = c.startedBypass = true; c.state = 'busy';
  c.proc = { pid: 0, stdin: { end() {}, write(x) { wrote.push(JSON.parse(x)); if (!deaf) setTimeout(answer, 50); return true; } }, kill() { ended++; } };
  const slow = await post('/api/mode', { sessionId: BYPASS, bypass: false });   // (one that does not answer)
  assert.deepStrictEqual([slow.ok, slow.now, wrote.map((x) => [x.type, x.request])], [true, false, [['control_request', { subtype: 'set_permission_mode', mode: 'auto' }]]]);
  await go(p, BYPASS); await until(p, /^權限：bypass → auto（做完就換） ▾$/); assert.ok(await p.locator('#modeLine.loose').count(), 'still without asking: amber');
  deaf = false; channels.setBypass(BYPASS, true); await new Promise((r) => setTimeout(r, 100)); c.mode = 'bypassPermissions'; c.modeForced = true;
  const r = await post('/api/mode', { sessionId: BYPASS, bypass: false }); assert.deepStrictEqual([r.now, ended, c.mode], [true, 0, 'auto']);
  await until(p, /^權限：auto ▾$/);
}));

const PROC = (wrote, ended) => ({ pid: 0, stdin: { end() {}, write(x) { wrote.push(JSON.parse(x)); return true; } }, kill() { ended.n++; } });
test('a folder with a setting of its own: that is the mode it goes back to, as it stands now and not as it was', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const c = channels.get(AUTO), wrote = [], dir = path.join(WORK, '.claude'); fs.mkdirSync(dir, { recursive: true });
  const put = (n, m) => { fs.writeFileSync(path.join(dir, n), JSON.stringify({ permissions: { defaultMode: m } })); channels._folderModes.clear(); };
  try {
    put('settings.json', 'acceptEdits'); assert.strictEqual(channels.baseMode(c), 'acceptEdits');
    put('settings.local.json', 'plan'); assert.strictEqual(channels.baseMode(c), 'plan', 'the .local one first'); fs.rmSync(path.join(dir, 'settings.local.json'));
    for (const m of ['bypassPermissions', 'auto', 'nonsense']) { put('settings.json', m); assert.strictEqual(channels.folderMode(WORK), '', m + ' there does not count'); }
    put('settings.json', 'acceptEdits'); assert.strictEqual(channels.inheritsMode(c), false, 'not said to be the computer\'s');
    c.proc = PROC(wrote, { n: 0 }); c.startedBypass = c.skipPermissions = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
    await go(p, AUTO); await until(p, /^權限：bypass ▾$/); await p.locator('#modeLine').click();
    assert.match(await p.locator('.more-item', { hasText: '跟著' }).first().textContent(), /^跟著這個資料夾的設定：acceptEdits/, 'the folder\'s, not said to be the computer\'s'); await p.keyboard.press('Escape');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));   // (made stricter a moment ago: read anew)
    await post('/api/mode', { sessionId: AUTO, bypass: false }); assert.strictEqual(wrote.pop().request.mode, 'default');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('taken back before the new process has said a word: not called done until it answers', (t) => board(t, VIEW, async ({ channels, post }) => {
  const c = channels.get(AUTO), wrote = [], { EventEmitter } = require('events');
  const kid = Object.assign(new EventEmitter(), { pid: 0, stdin: Object.assign(new EventEmitter(), { end() {}, write(x) { wrote.push(JSON.parse(x)); return true; } }), stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  channels.spawn = () => kid; c.mode = 'auto'; c.skipPermissions = true;
  assert.ok(channels.send(AUTO, 'hi').ok); assert.deepStrictEqual([c.mode, c.startedBypass], ['bypassPermissions', true], 'started with the flag: known');
  const r = await post('/api/mode', { sessionId: AUTO, bypass: false });
  assert.deepStrictEqual([r.ok, r.now, channels.modeUntilDone(c)], [true, false, 'bypassPermissions']);
  channels._onLine(c, JSON.stringify({ type: 'system', subtype: 'status', permissionMode: 'auto' })); assert.strictEqual(channels.modeUntilDone(c), '');
  c.proc = null;
}));

test('taken back and chosen again within one turn: the running process is not asked to go up, the restart brings it', (t) => board(t, VIEW, async ({ channels }) => {
  const c = channels.get(BYPASS), wrote = [], ended = { n: 0 };
  c.proc = PROC(wrote, ended); c.startedBypass = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
  channels.setBypass(BYPASS, false); channels._onLine(c, JSON.stringify({ type: 'system', subtype: 'status', permissionMode: 'auto' }));
  assert.strictEqual(channels.setBypass(BYPASS, true).now, false);
  assert.deepStrictEqual([wrote.map((x) => x.request.mode), channels.modeUntilDone(c)], [['auto'], 'auto']);
  channels._setState(c, 'idle'); assert.strictEqual(ended.n, 1);
}));

test('taken back but not written down: said on the page, and tried again until it is - no need to press again', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const file = channels.file, saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).find((x) => x.sessionId === BYPASS).skipPermissions;
  channels.saveAgainMs = 100; channels.file = path.join(WORK, 'none\0', 'c.json');
  await go(p, BYPASS); await p.locator('#modeLine').click(); await p.locator('.more-item', { hasText: '跟著' }).click();
  await p.waitForFunction(() => /看板存檔失敗，會一直重試/.test(document.body.textContent), null, { timeout: 8000 });
  assert.deepStrictEqual([saved(), (await post('/api/mode', { sessionId: BYPASS, bypass: false })).unsaved], [true, true], 'asked again: still not called saved');
  channels.file = file; for (let k = 0; k < 40 && channels.saveOwed; k++) await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual([channels.saveOwed, saved(), (await post('/api/mode', { sessionId: BYPASS, bypass: false })).unsaved], [false, undefined, false]);
}));

test('changed since the menu was drawn: what is said is the mode it really gets', (t) => board(t, VIEW, async ({ p }) => {
  const dir = path.join(WORK, '.claude');
  try {
    await go(p, BYPASS); await p.locator('#modeLine').click();
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    await p.locator('.more-item', { hasText: '跟著' }).click();
    await p.waitForFunction(() => /已換成 plan/.test(document.body.textContent), null, { timeout: 8000 }); await until(p, /^權限：plan/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('its process runs under another account whose settings differ: that account\'s mode', (t) => board(t, VIEW, async ({ channels }) => {
  const c = channels.get(BYPASS), wrote = [], dir = path.join(HOME, 'acct2'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  c.proc = PROC(wrote, { n: 0 }); c.configDir = dir; c.startedBypass = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
  channels.setBypass(BYPASS, false); assert.strictEqual(wrote.pop().request.mode, 'plan'); c.proc = null;
  assert.strictEqual(channels.baseMode(c), 'auto', 'not running: the account it will start under');
}));

test('settings changed a moment ago, the account\'s own too: gone back to as they are now', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const c = channels.get(BYPASS), wrote = [], dir = path.join(HOME, 'acct3'); fs.mkdirSync(dir, { recursive: true });
  const put = (m) => fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: m } }));
  c.proc = PROC(wrote, { n: 0 }); c.configDir = dir; c.startedBypass = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
  put('acceptEdits'); await p.evaluate(() => poll()); assert.strictEqual(channels.baseMode(c), 'acceptEdits');
  put('plan'); await post('/api/mode', { sessionId: BYPASS, bypass: false }); assert.strictEqual(wrote.pop().request.mode, 'plan'); c.proc = null;
}));

test('no process: what the last one said is not the mode it has, the settings are', (t) => board(t, VIEW, async ({ channels, post }) => {
  const c = channels.get(AUTO), dir = path.join(WORK, '.claude'), put = (m) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ permissions: { defaultMode: m } })); };
  c.proc = PROC([], { n: 0 }); c.state = 'idle'; channels._onLine(c, JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'auto' })); assert.strictEqual(channels.effectiveMode(c), 'auto'); c.state = 'idle';
  assert.strictEqual((await post('/api/mode', { sessionId: AUTO, bypass: true })).now, true); assert.strictEqual(c.proc, null);
  try { put('plan'); assert.deepStrictEqual([(await post('/api/mode', { sessionId: AUTO, bypass: false })).mode, channels.effectiveMode(c)], ['plan', 'plan']); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('a settings file that cannot be read just now: what it last said holds, the computer\'s and a folder\'s; gone or empty of it: nothing', (t) => board(t, VIEW, async ({ channels, post }) => {
  const c = channels.get(BYPASS), wrote = [], acct = path.join(HOME, 'acct4'), fold = path.join(WORK, '.claude');
  const back = async () => { c.skipPermissions = true; await post('/api/mode', { sessionId: BYPASS, bypass: false }); return wrote.pop().request.mode; };
  c.proc = PROC(wrote, { n: 0 }); c.configDir = acct; c.startedBypass = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
  try {
    for (const dir of [acct, fold]) {
      const f = path.join(dir, 'settings.json'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(f, '{"permissions":{"defaultMode":"plan"}}'); assert.strictEqual(await back(), 'plan', dir);
      fs.writeFileSync(f, '{"permissions":{"def'); assert.strictEqual(await back(), 'plan', 'half written: ' + dir);
      fs.rmSync(f); fs.mkdirSync(f); assert.strictEqual(await back(), 'plan', 'not readable: ' + dir);
      fs.rmdirSync(f); assert.strictEqual(await back(), 'default', 'gone: ' + dir);
      for (const s of ['null', '{}', '{"permissions":{"defaultMode":["acceptEdits"]}}', '{"permissions":{"defaultMode":{"a":1}}}']) { fs.writeFileSync(f, s); assert.strictEqual(await back(), 'default', 'says none: ' + s + dir); }
      fs.rmSync(f);
    }
  } finally { c.proc = null; fs.rmSync(fold, { recursive: true, force: true }); }
}));

test('the list of conversations read but not as a list: kept as well', () => {
  const dir = tmpDir('sb-unlist-'), file = path.join(dir, 'channels.json'), was = '{"list":[{"sessionId":"x"}]}'; fs.writeFileSync(file, was);
  const ch = new Channels(file, { spawn: out.spawn, transcriptOf: () => null }); ch._save(); ch.shutdown();
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith('channels.json.unread-'));
  assert.strictEqual(kept.length, 1); assert.strictEqual(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), was);
});

test('the list of conversations could not be read at the start: kept beside the new one, never lost under it', () => {
  const dir = tmpDir('sb-unread-'), file = path.join(dir, 'channels.json'), was = '[{"sessionId":"' + id(8) + '","cwd":"x"},'; fs.writeFileSync(file, was);
  const ch = new Channels(file, { spawn: out.spawn, transcriptOf: () => null }); ch._save(); ch._save();
  const kept = fs.readdirSync(dir).filter((f) => f.startsWith('channels.json.unread-'));
  assert.strictEqual(kept.length, 1, 'once'); assert.strictEqual(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), was); ch.shutdown();
  const none = new Channels(path.join(dir, 'new.json'), { spawn: out.spawn, transcriptOf: () => null }); none._save(); none.shutdown();
  assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith('new.json.unread')), 'a first start: nothing to keep');
});

test('a collaboration tells a member by the mode it is still in, not the one it is to have', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const k = await post('/api/collab/create', { goal: 'g', members: [{ sessionId: AUTO, role: 'A' }, { sessionId: BYPASS, role: 'B' }] });
  const c = channels.get(BYPASS); c.proc = PROC([], { n: 0 }); c.startedBypass = c.modeForced = true; c.mode = 'bypassPermissions'; c.state = 'busy';
  const mode = async () => (await p.evaluate(async () => (await api('/api/collabs')).data)).collabs.find((x) => x.id === k.id).members.find((m) => m.role === 'B').mode;
  channels.setBypass(BYPASS, false); assert.strictEqual(await mode(), 'bypassPermissions');
  channels._onLine(c, JSON.stringify({ type: 'system', subtype: 'status', permissionMode: 'auto' })); assert.strictEqual(await mode(), 'auto');
  await post('/api/collab/end', { id: k.id }); c.proc = null;
}));

test('its background work ended a moment ago: Claude may be about to report, so it is not ended for the change yet', (t) => board(t, VIEW, async ({ channels }) => {
  const c = channels.get(AUTO); let ended = 0; channels.wakeGraceMs = 1500;
  const done = (id) => { c.tasks.set(id, {}); channels._onTask(c, { type: 'system', subtype: 'task_notification', task_id: id, status: 'completed' }); };
  c.proc = { pid: 0, stdin: { end() {} }, kill() { ended++; } }; c.state = 'idle'; done('a');
  assert.deepStrictEqual([channels.setBypass(AUTO, true).now, ended], [false, 0]);
  await new Promise((r) => setTimeout(r, 900)); done('b');   // (another one: the wait begins again)
  await new Promise((r) => setTimeout(r, 800)); assert.strictEqual(ended, 0, 'the first wait is over, the second is not');
  for (let k = 0; k < 100 && !ended; k++) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(ended, 1);
  // over in the middle of a turn: that turn's end is not yet the time, the end of the one that reports it is
  c.proc = { pid: 0, stdin: { end() {}, write() {} }, kill() { ended++; } }; c.state = 'idle'; channels._setState(c, 'busy'); done('d');
  assert.strictEqual(channels.setBypass(AUTO, false).now, false);
  channels._setState(c, 'idle'); assert.strictEqual(ended, 1, 'its report is still to come');
  channels._setState(c, 'busy'); channels._setState(c, 'idle'); assert.strictEqual(ended, 2, 'reported: now');
}));

test('its own process says bypass though nobody chose it (the computer was set so before): put back for real', (t) => board(t, VIEW, async ({ p, channels, post }) => {
  const c = channels.get(AUTO); let ended = 0;
  c.mode = 'bypassPermissions'; c.proc = { pid: 0, stdin: { end() {} }, kill() { ended++; } }; c.state = 'idle';
  await go(p, AUTO); await until(p, /^權限：bypass ▾$/);
  assert.deepStrictEqual([(await post('/api/mode', { sessionId: AUTO, bypass: false })).now, ended], [true, 1]); await until(p, /^權限：auto ▾$/);
}));

test('refused: a Codex conversation, one not there, a value that is not yes or no, one in a collaboration that runs so', (t) => board(t, VIEW, async ({ p, post }) => {
  assert.match((await post('/api/mode', { sessionId: CODEX, bypass: true })).error, /照它自己的設定/);
  assert.match((await post('/api/mode', { sessionId: id(9), bypass: true })).error, /找不到/);
  assert.match((await post('/api/mode', { sessionId: AUTO, bypass: 'yes' })).error, /true 或 false/);
  const k = await post('/api/collab/create', { goal: 'g', bypass: true, members: [{ sessionId: AUTO, role: 'A' }, { sessionId: BYPASS, role: 'B' }] });
  assert.match((await post('/api/mode', { sessionId: AUTO, bypass: false })).error, new RegExp('合作 #' + k.id));
  await post('/api/collab/end', { id: k.id });
  assert.ok((await post('/api/mode', { sessionId: AUTO, bypass: false })).ok, 'ended: it can');
  await go(p, CODEX); assert.strictEqual(await p.locator('#modeLine').evaluate((x) => x.tagName), 'DIV', 'words only');
}));

test('the label is whole and readable in light and dark, on a computer and unfolded on a phone', async (t) => {
  for (const view of [VIEW, PHONE]) await board(t, view, async ({ p }) => {
    await go(p, BYPASS);
    if (view === PHONE) await p.evaluate(() => document.querySelector('.top').classList.add('info-open'));
    for (const theme of ['light', 'dark']) {
      await p.emulateMedia({ colorScheme: theme }); await p.waitForTimeout(400);
      const r = await p.evaluate(() => {
        const b = document.getElementById('modeLine'), q = b.getBoundingClientRect(), cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const stack = []; for (let x = b; x; x = x.parentElement) stack.unshift(getComputedStyle(x).backgroundColor);
        cv.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg') || '#fff'; cv.fillRect(0, 0, 1, 1);
        for (const c of stack) { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); }
        const lum = () => { const d = [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * d[0] + .7152 * d[1] + .0722 * d[2]; };
        const bg = lum(); cv.fillStyle = getComputedStyle(b).color; cv.fillRect(0, 0, 1, 1); const fg = lum();
        const probe = document.createElement('i'); probe.style.color = 'var(--amber)'; document.body.append(probe); const amber = getComputedStyle(probe).color === getComputedStyle(b).color; probe.remove();
        return { amber, cut: b.scrollWidth > b.clientWidth + 1, h: q.height, in: q.right <= innerWidth && q.left >= 0, ratio: (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05), over: document.documentElement.scrollWidth > innerWidth };
      });
      assert.ok(r.amber, 'bypass in the warning colour');
      assert.deepStrictEqual([r.cut, r.in, r.over, r.h >= 24], [false, true, false, true], view.width + ' ' + theme + ' ' + JSON.stringify(r));
      assert.ok(r.ratio >= 7, view.width + ' ' + theme + ' contrast ' + r.ratio);
    }
  });
});
