'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The pictures of a message sent by the board for the page (asked 2026-12-24: 「為什麼我重新編輯含有附圖的訊息之後，圖片就
// 不見了？你的預覽呢？」). An edited message sent again came back over the stream with a count only, and stood there as
// 「附了 1 張圖」 in dark letters on the blue bubble until the transcript was read again. The same for a message sent from
// another page, the card of one not taken in, and a Codex message read again from the board's log.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const fs = require('fs'), path = require('path'), { EventEmitter } = require('events');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-pics-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude'), WORK = path.join(HOME, 'work');
for (const d of [path.join(CLAUDE, 'session-board', 'unsent'), path.join(CLAUDE, 'sessions'), path.join(CLAUDE, 'projects', 'work'), WORK]) fs.mkdirSync(d, { recursive: true });
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const SID = id(1), CX = id(2), UN = id(3), CXU = id(4), UX = id(13);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pngFile = path.join(WORK, 'shot.png'); fs.writeFileSync(pngFile, Buffer.from(PNG, 'base64'));
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'unsent', UN + '.json'), JSON.stringify([{ mime: 'image/png', data: PNG }]));
const now = Date.now();
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: 'pics', createdAt: now - 60000, unsent: [{ id: UN, text: '沒讀到的', n: 1, at: now - 1000 }] },
  { sessionId: CX, cwd: WORK, title: 'codex pics', provider: 'codex', threadId: 'th-1', createdAt: now - 60000, log: [
    { id: id(5), role: 'user', text: '一', ts: now - 50000, turnId: 'T1' }, { id: 'a1', role: 'assistant', text: '答', ts: now - 49000 },
    { id: CXU, role: 'user', text: '看［圖1］', images: 1, files: [pngFile], ts: now - 40000, turnId: 'T2' }, { id: 'a2', role: 'assistant', text: '答二', ts: now - 39000 }] }]));
const at = (n) => new Date(now - 50000 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: id(11), parentUuid: null, sessionId: SID, timestamp: at(0), message: { role: 'user', content: '第一句' } },
  { type: 'assistant', uuid: id(12), parentUuid: id(11), sessionId: SID, timestamp: at(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好' }] } },
  { type: 'user', uuid: UX, parentUuid: id(12), sessionId: SID, timestamp: at(2), message: { role: 'user', content: [{ type: 'text', text: '［圖1］' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }, { type: 'text', text: '看這張' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');
const TOKEN = 'ab'.repeat(24);
const codex = fakeCodexRpc((p, msg, call, n) => {
  if (msg.method === 'thread/revert') return lines(p, [{ id: msg.id, result: { thread: { id: 'th-1', turns: [] } } }]);
  if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') lines(p, [{ method: 'item/completed', params: { item: { id: 'z' + n, type: 'agentMessage', text: '新答' } } }, { method: 'turn/completed', params: { turn: { id: 'x' + n, status: 'completed', error: null } } }]);
});
const wrote = [];
const spawn = (bin, args, opts) => {
  if (/codex/.test(String(bin) + ' ' + (args || []).join(' '))) return codex.spawn(bin, args, opts);
  const p = new EventEmitter(); p.pid = 900001; p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.stdin = Object.assign(new EventEmitter(), { write(s, cb) { try { wrote.push(JSON.parse(s)); } catch (e) {} if (cb) setImmediate(cb); return true; }, end() { setImmediate(() => p.emit('exit', 0)); } });
  p.kill = () => { setImmediate(() => p.emit('exit', null)); }; p.unref = () => {};
  return p;
};
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

test('pictures just sent: the newest are held, the older let go of', () => {
  const ch = new Channels(path.join(tmpDir('sb-hold-'), 'c.json'), { spawn, transcriptOf: () => null });
  const c = ch.create(WORK, id(50)), pic = (kb) => [{ mime: 'image/png', data: 'A'.repeat(kb * 1024) }];
  const first = ch._holdPics(c.sessionId, pic(1));
  assert.strictEqual(ch.picture(c.sessionId, first, 0).mime, 'image/png');
  assert.strictEqual(ch.picture(c.sessionId, first, 1), null, 'no such picture');
  assert.strictEqual(ch.picture(id(51), first, 0), null, 'not of another conversation');
  for (let i = 0; i < 30; i++) ch._holdPics(c.sessionId, pic(1));
  assert.strictEqual(ch.picture(c.sessionId, first, 0), null, 'past the count: let go');
  const a = ch._holdPics(c.sessionId, pic(40 * 1024)), b = ch._holdPics(c.sessionId, pic(40 * 1024));
  assert.deepStrictEqual([!!ch.picture(c.sessionId, a, 0), !!ch.picture(c.sessionId, b, 0)], [false, true], 'past the size: the older goes, the newest stays');
});

test('an edited message sent again shows its picture; so do another page, the unsent card and a Codex message', async (t) => {
  let b, server;
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn, codexBin: () => '/fake/codex', codexSync: noSync, claudeSync: noSync, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const errs = [], open = async (sid) => {
      const p = await (await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' })).newPage(); p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#col .msg.user', { timeout: 20000 }); return p;
    };
    // the message with these words: its pictures that really loaded, and what its picture strip says
    const shown = (p, words) => p.evaluate((words) => { const m = [...document.querySelectorAll('#col .msg.user, #col .unsent')].filter((x) => x.textContent.includes(words)).pop(); if (!m) return null; const pics = m.querySelector('.pics'); return { loaded: [...m.querySelectorAll('.pics img')].filter((x) => !x.hidden && x.naturalWidth > 0).length, says: pics ? pics.textContent : '' }; }, words);
    const until = async (p, words) => { let r; for (let i = 0; i < 60; i++) { r = await shown(p, words); if (r && r.loaded) break; await p.waitForTimeout(100); } return r; };
    const ONE = { loaded: 1, says: '' };
    const edit = async (p, words, to) => {
      const m = p.locator('#col .msg.user', { hasText: words }).last(); await m.hover(); await m.locator('.edit-msg').click();
      const box = p.locator('#col .edit-box'); await box.locator('textarea').fill(to);
      await p.waitForFunction(() => { const i = document.querySelector('#col .edit-box .imgstrip img'); return i && i.naturalWidth > 0; }, null, { timeout: 5000 });   // the preview in the box
      await box.locator('.btn.primary').click(); await p.waitForFunction((to) => !document.querySelector('#col .edit-box') && [...document.querySelectorAll('#col .msg.user')].some((x) => x.textContent.includes(to)), to, { timeout: 15000 });
    };
    const p = await open(SID), q = await open(SID);
    assert.deepStrictEqual(await until(p, '看這張'), ONE, 'from the transcript, before');
    assert.deepStrictEqual(await until(p, '沒讀到的'), ONE, 'the card of a message not taken in');
    await edit(p, '看這張', '［圖1］改過的');
    assert.deepStrictEqual(await until(p, '改過的'), ONE, 'edited and sent again: its picture, not 「附了 1 張圖」');
    assert.deepStrictEqual(await until(q, '改過的'), ONE, 'on another page showing the conversation');
    assert.ok(JSON.stringify(wrote.filter((w) => w.type === 'user').pop()).includes(PNG), 'and Claude was given it');
    // words where the picture would be are in the bubble's own colour (they were dark on the blue)
    const ink = await p.evaluate(() => { const d = [...document.querySelectorAll('#col .msg.user')].pop().firstElementChild.closest('.msg').querySelector(':scope > div'); return [getComputedStyle(d.querySelector('.pics')).color, getComputedStyle(d).color]; });
    assert.strictEqual(ink[0], ink[1]);
    const x = await open(CX);
    assert.deepStrictEqual(await until(x, '看［圖1］'), ONE, 'Codex: read from the log');
    await edit(x, '看［圖1］', '看［圖1］再看');
    for (let i = 0; i < 100 && (channels.get(CX).proc || channels.get(CX).log.some((y) => y.id === CXU)); i++) await x.waitForTimeout(50);
    const turn = codex.calls.map((c) => (c.sent || []).filter((m) => m.method === 'turn/start')).flat().pop();
    assert.ok(turn && turn.params.input.some((y) => y.type === 'localImage' && y.path === pngFile), 'Codex: the edit carries the picture');
    await x.reload(); await x.waitForSelector('#col .msg.user');
    assert.deepStrictEqual(await until(x, '再看'), ONE, 'Codex: still there when read again');
    // the picture taken off while the words still name its file: not attached again by the path (2026-12-24)
    const m = x.locator('#col .msg.user', { hasText: '再看' }).last(); await m.hover(); await m.locator('.edit-msg').click();
    const box = x.locator('#col .edit-box'); await box.locator('textarea').fill(pngFile + ' 不要圖了'); assert.strictEqual(await box.locator('.imgstrip .thumb').count(), 0);   // (its mark gone from the words takes it off)
    const before = codex.calls.length; await box.locator('.btn.primary').click();
    const sentTurn = () => codex.calls.slice(before).map((c) => (c.sent || []).filter((y) => y.method === 'turn/start')).flat().pop();
    for (let i = 0; i < 200 && !sentTurn(); i++) await x.waitForTimeout(50);
    assert.ok(sentTurn(), 'sent'); assert.deepStrictEqual(sentTurn().params.input.filter((y) => y.type === 'localImage'), [], 'a picture taken off stays off');
    assert.deepStrictEqual(errs, []);
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
