'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/board-grow.test.js
// A conversation you are looking at, when more is said in it: what came is put after what stands - the column is not
// emptied and drawn again (it was, each time: a terminal session at work is read every 3 seconds, and each time the
// steps you had opened closed and what you had selected was let go). In the real page, in a real browser (headless).
// Held here: the nodes that stood are the same ones, an opened fold stays open, the new messages are there in order,
// and the column is exactly what drawing it all again gives. Something other than "more at the end" (the earlier part
// loaded, the top fallen off) is drawn again as before.
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-grow-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };   // (the browser keeps the real ones: Edge does not start in a made-up home)
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const ID = 'aaaaaaaa-2222-3333-4444-777777777777', now = Date.now();
const FILE = path.join(CLAUDE, 'projects', 'work', ID + '.jsonl');
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: ID, cwd: WORK, title: 'conv', createdAt: now - 60000, lastResultAt: now - 20000, lastSeenAt: now - 10000 }, { sessionId: 'bbbbbbbb-2222-3333-4444-777777777777', cwd: WORK, title: 'stopped', createdAt: now - 60000, lastResultAt: now - 20000, lastSeenAt: now - 10000 }]));
const lines = (list) => list.map((x) => JSON.stringify(x)).join('\n') + '\n';
const user = (n, text) => ({ type: 'user', uuid: 'u' + n, sessionId: ID, timestamp: new Date(now - 40000 + n).toISOString(), message: { role: 'user', content: text } });
const says = (n, text) => ({ type: 'assistant', uuid: 'a' + n, sessionId: ID, timestamp: new Date(now - 40000 + n).toISOString(), message: { id: 'm' + n, role: 'assistant', content: [{ type: 'text', text }] } });
const step = (n, cmd) => ({ type: 'assistant', uuid: 's' + n, sessionId: ID, timestamp: new Date(now - 40000 + n).toISOString(), message: { id: 'ms' + n, role: 'assistant', content: [{ type: 'tool_use', id: 'tool' + n, name: 'Bash', input: { command: cmd } }] } });
const done = (n) => ({ type: 'user', uuid: 'r' + n, sessionId: ID, timestamp: new Date(now - 40000 + n).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool' + n, content: 'ok ' + n }] } });
fs.writeFileSync(FILE, lines([user(1, '幫我看'), says(2, 'FIRST 我先看一下。'), step(3, 'ls one'), done(3), step(4, 'ls two'), done(4), says(5, '看完了，**結果**如下。')]));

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
const TOKEN = 'ce'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

test('more said in the conversation you are looking at: put after what stands, which is left as it was', async (t) => {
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
  await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + ID, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => view === 'chat' && /FIRST/.test((document.getElementById('col') || {}).textContent || '') && !!document.querySelector('#col details.tools'), null, { timeout: 20000 });
  await p.waitForTimeout(500);
  // a fold of steps opened, and the nodes that stand marked
  await p.evaluate(() => { const col = document.getElementById('col'); col.querySelector('details.tools').open = true; let n = 0; for (const x of col.children) x.__stood = ++n; window.__stoodN = n; });
  const state = () => p.evaluate(() => { const col = document.getElementById('col'); return { kids: col.children.length, stood: [...col.children].filter((x) => x.__stood).length, open: !!(col.querySelector('details.tools') || {}).open, text: col.textContent, items: items.length }; });
  const before = await state();
  // more is said: words, a step, words
  fs.appendFileSync(FILE, lines([user(10, '再看一個'), says(11, 'SECOND 好。'), step(12, 'ls three'), done(12), says(13, 'THIRD 做完了。')]));
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /THIRD/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  const after = await state();
  assert.ok(after.items > before.items, 'the new ones were read: ' + before.items + ' then ' + after.items);
  assert.strictEqual(after.stood, await p.evaluate(() => window.__stoodN), 'every node that stood is still the one that stands - none made again');
  assert.strictEqual(after.open, true, 'the fold you opened stays open');
  assert.ok(after.text.indexOf('FIRST') < after.text.indexOf('SECOND') && after.text.indexOf('SECOND') < after.text.indexOf('ls three') && after.text.indexOf('ls three') < after.text.indexOf('THIRD'), 'in the order said');
  // ...and it is exactly what drawing the whole column again gives (the fold's "open" aside)
  const same = await p.evaluate(() => { const col = document.getElementById('col'); const clean = (h) => h.replace(/ open=""/g, ''); const grown = clean(col.innerHTML); redraw(histMore); return [grown === clean(col.innerHTML), grown.length]; });
  assert.strictEqual(same[0], true, 'grown in place and drawn again: the same column');
  // a step that follows steps goes into their fold, not into one of its own beside it
  await p.evaluate(() => { let n = 0; for (const x of document.getElementById('col').children) x.__stood = ++n; window.__stoodN = n; });
  fs.appendFileSync(FILE, lines([step(20, 'ls four'), done(20)]));
  const folds = await p.evaluate(() => document.querySelectorAll('#col details.tools').length);
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /ls four/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  const end = await p.evaluate(() => { const col = document.getElementById('col'); const clean = (h) => h.replace(/ open=""/g, ''); const grown = clean(col.innerHTML), stood = [...col.children].filter((x) => x.__stood).length; redraw(histMore); return [grown === clean(col.innerHTML), stood === window.__stoodN, document.querySelectorAll('#col details.tools').length]; });
  assert.deepStrictEqual(end, [true, true, folds + 1], 'after words, a step opens a fold of its own - as drawn again');
  assert.deepStrictEqual(errs, [], 'nothing broke on the page');
});
// What the column holds besides the record's own items (review 2026-12-25: each of these was drawn differently grown in
// place than drawn again). A step auto mode stopped, then done another way by steps that came later: its card - the
// same card - says so and the bar above the box goes, as drawn again (the card holds its item: the items that stand
// are kept, not exchanged for the ones read again). A reply being written, or anything else standing at the end that
// the record does not have: the whole column is drawn again, as before.
const ID2 = 'bbbbbbbb-2222-3333-4444-777777777777', FILE2 = path.join(CLAUDE, 'projects', 'work', ID2 + '.jsonl');
const at = (n) => new Date(now - 50000 + n * 1000).toISOString();
const use2 = (n, tu, name, input) => ({ type: 'assistant', uuid: 'x' + n, sessionId: ID2, timestamp: at(n), message: { id: 'mx' + n, role: 'assistant', content: [{ type: 'tool_use', id: tu, name, input }] } });
const ok2 = (n, tu) => ({ type: 'user', uuid: 'y' + n, sessionId: ID2, timestamp: at(n), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'ok' }] } });
const says2 = (n, text) => ({ type: 'assistant', uuid: 'z' + n, sessionId: ID2, timestamp: at(n), message: { id: 'mz' + n, role: 'assistant', content: [{ type: 'text', text }] } });
fs.writeFileSync(FILE2, lines([
  { type: 'user', uuid: 'w0', sessionId: ID2, timestamp: at(0), message: { role: 'user', content: '打 callback' } },
  use2(1, 'toolu_1', 'Bash', { command: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111', description: 'Simulate BPM approve' }),
  { type: 'user', uuid: 'w2', sessionId: ID2, timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks that don\'t depend on this action, continue working on those.' }] } },
]));
test('grown in place with more than messages on the page: a stopped step done another way, a reply being written, something at the end', async (t) => {
  const pw = playwright(); const b = pw && await browser(pw);
  if (!b) return t.skip(pw ? 'no Chromium / Chrome / Edge here: ' + why : 'no playwright');
  t.after(() => b.close());
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (id, cwd) => S.findTranscript(id, cwd, S.DEFAULTS.projectsDir) });
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); });
  const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + ID2, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#col .card.denied', { timeout: 20000 });
  await p.waitForFunction(() => !document.getElementById('deniedBar').hidden, null, { timeout: 10000 });
  await p.evaluate(() => { document.querySelector('#col .card.denied').__mark = 1; });
  const look = () => p.evaluate(() => { const c = document.querySelector('#col .card.denied'), bar = document.getElementById('deniedBar'); return { same: !!(c && c.__mark), bypassed: !!c && c.classList.contains('bypassed'), bar: !!bar && !bar.hidden, kids: [...document.getElementById('col').children].map((x) => x.className) }; });
  assert.deepStrictEqual([(await look()).bypassed, (await look()).bar], [false, true], 'stopped, and waiting for you');
  // the stopped step written into a script, the script run, then words
  fs.appendFileSync(FILE2, lines([
    use2(3, 'toolu_2', 'Write', { file_path: 'C:/x/scratchpad/closure_callback.sh', content: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111' }), ok2(4, 'toolu_2'),
    use2(5, 'toolu_3', 'Bash', { command: 'bash C:/x/scratchpad/closure_callback.sh' }), ok2(6, 'toolu_3'), says2(20, '好了。'),
  ]));
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /好了/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  await p.waitForFunction(() => document.getElementById('deniedBar').hidden, null, { timeout: 10000 }).catch(() => {});
  const grown = await look();
  assert.strictEqual(grown.same, true, 'the column grew in place: the card is the one that stood');
  assert.deepStrictEqual([grown.bypassed, grown.bar], [true, false], 'its card says it was done another way, and the bar above the box is gone');
  // a reply being written when more is read: drawn again whole - the record has that reply now
  await p.evaluate(() => { liveDelta('串流中的字\n'); clearTimeout(liveTimer); liveDraw(); });
  assert.ok((await look()).kids.some((k) => /streaming/.test(k)), 'the reply being written is on the page');
  fs.appendFileSync(FILE2, lines([says2(30, 'LATER 後來的。')]));
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /LATER/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  const live = await look();
  assert.ok(!live.kids.some((k) => /streaming/.test(k)), 'not left standing before the new message: ' + live.kids.join(' | '));
  await p.evaluate(() => liveDone());
  // something at the end that the record does not have (a command of yours not sent, here a stand-in): new steps join
  // the fold before it and it stays at the end, or is gone - never a new message put after it
  await p.evaluate(() => { const x = document.createElement('div'); x.className = 'card shell'; x.id = 'standin'; document.getElementById('col').append(x); });
  fs.appendFileSync(FILE2, lines([says2(40, 'LAST 最後。')]));
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /LAST/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  const tail = await p.evaluate(() => { const col = document.getElementById('col'), x = document.getElementById('standin'); const last = [...col.querySelectorAll('.msg.assistant')].pop(); return !x || !!(last.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING); });
  assert.strictEqual(tail, true, 'the new message is not after it');
  // a question answered in the board's form: while the form waited, the record's copy of the question was taken away
  // (dropAskedLive); the answer read from the record marks the question's card - which only the whole drawing has
  await p.evaluate(() => { const x = document.getElementById('standin'); if (x) x.remove(); });
  const QS = [{ question: '要用哪個？', header: '選擇', multiSelect: false, options: [{ label: '甲', description: '第一個' }, { label: '乙', description: '第二個' }] }];
  fs.appendFileSync(FILE2, lines([use2(50, 'toolu_q', 'AskUserQuestion', { questions: QS })]));
  await p.evaluate(() => loadHistory());
  await p.waitForFunction(() => /要用哪個/.test(document.getElementById('col').textContent), null, { timeout: 10000 });
  await p.evaluate((QS) => { pending.set('r1', { type: 'permission', requestId: 'r1', questions: QS }); drawExtras(); }, QS);
  await p.evaluate(() => { markAnswered({ answers: [{ question: '要用哪個？', answer: '甲' }] }); pending.delete('r1'); drawExtras(); });
  fs.appendFileSync(FILE2, lines([{ type: 'user', uuid: 'w51', sessionId: ID2, timestamp: at(51), toolUseResult: { answers: { '要用哪個？': '甲' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: 'Your questions have been answered' }] } }]));
  const n0 = await p.evaluate(() => items.length);
  await p.evaluate(() => loadHistory());
  await p.waitForFunction((n) => items.length > n, n0, { timeout: 10000 });
  // (the stopped step's card is marked a frame after it is drawn - queueDeniedBar: both read once the page is still)
  const col = () => p.evaluate(() => document.getElementById('col').innerHTML.replace(/ open=""/g, ''));
  await p.waitForTimeout(400); const now = await col();
  await p.evaluate(() => redraw(histMore)); await p.waitForTimeout(400);
  const asked = [now === await col(), await p.evaluate(() => !!document.querySelector('#col .card.ask.done'))];
  assert.deepStrictEqual(asked, [true, true], 'the answer is marked on the question, as drawn again');
  assert.deepStrictEqual(errs, [], 'nothing broke on the page');
});
// the made-up home removed (its database closed first: open, Windows will not delete it)
test.after(() => {
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {}
});
