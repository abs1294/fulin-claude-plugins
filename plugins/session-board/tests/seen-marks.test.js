'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// What you read loses its blue mark (asked 2026-12-24: 「明明就都有讀，還是顯示藍色的標記」): one "/api/seen" that was never
// answered held back every conversation's after it, until the page was reloaded. A conversation not read stays marked, a
// reload included. Run in a real browser - headless, no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-seen-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const IDS = ['a', 'b', 'c', 'd'].map((x) => x.repeat(8) + '-2222-3333-4444-666666666666'), now = Date.now();
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify(IDS.map((id, i) => ({ sessionId: id, cwd: WORK, title: 'conv ' + 'ABCD'[i], createdAt: now - 60000, lastResultAt: now - 20000, lastSeenAt: now - 50000 }))));
IDS.forEach((id, i) => fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', id + '.jsonl'), [
  { type: 'user', uuid: 'u1' + i, sessionId: id, timestamp: new Date(now - 40000).toISOString(), message: { role: 'user', content: '幫我看' } },
  { type: 'assistant', uuid: 'u2' + i, sessionId: id, timestamp: new Date(now - 20000).toISOString(), message: { id: 'm' + i, role: 'assistant', content: [{ type: 'text', text: i === 0 ? '這是很長的回覆，一行一行往下。\n\n'.repeat(60) : '短回覆。' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n'));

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
const missed = (id, how, lines = 60) => fs.appendFileSync(path.join(CLAUDE, 'projects', 'work', id + '.jsonl'), [
  { type: 'user', uuid: 'v1' + how, sessionId: id, timestamp: new Date().toISOString(), message: { role: 'user', content: '再看' } },
  { type: 'assistant', uuid: 'v2' + how, sessionId: id, timestamp: new Date().toISOString(), message: { id: 'n' + how, role: 'assistant', content: [{ type: 'text', text: 'MISSED-' + how + '\n\n' + '一行。\n\n'.repeat(lines) }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');
const file = path.join(CLAUDE, 'session-board', 'channels.json'), start = fs.readFileSync(file);
// (each test begins with the conversations as they were: one made long by the test before opens at its first new message, not at its end)
const said = IDS.map((id) => path.join(CLAUDE, 'projects', 'work', id + '.jsonl')).map((f) => [f, fs.readFileSync(f)]);
const run = async (t, body) => {
  let b, server; const fails = [];
  const check = (got, want, what) => { if (got !== want) fails.push(what + '  →  ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    fs.writeFileSync(file, start); for (const [f, x] of said) fs.writeFileSync(f, x);
    const channels = new Channels(file, { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    // marked in the list, and as the board keeps it: both
    const blue = () => p.evaluate(() => [...document.querySelectorAll('.item.review .t')].map((x) => x.textContent.trim().slice(-1)).sort().join(''));
    const kept = () => IDS.filter((id) => channels.unread(channels.get(id))).map((id) => id[0].toUpperCase()).join('');
    const both = async (want, what) => { for (let i = 0; i < 80 && (await blue() !== want || kept() !== want); i++) await p.waitForTimeout(100); check(await blue(), want, what + ' (list)'); check(kept(), want, what + ' (board)'); };
    const open = async (i) => { await p.locator('.item', { hasText: 'conv ' + 'ABCD'[i] }).first().click({ timeout: 5000 }); for (let k = 0; k < 9; k++) { await p.mouse.move(650 + k * 7, 420); await p.waitForTimeout(100); } };
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' });
    await p.waitForSelector('.item', { timeout: 20000 }); await p.waitForTimeout(1500); await p.evaluate(() => { if (tour) tour.end(); }); await p.waitForTimeout(300);
    await body({ p, channels, check, both, open });
    check(errs.join('; '), '', 'errors on the page');
  } finally { await b.close(); if (server) { server.closeAllConnections && server.closeAllConnections(); server.close(); } }
  assert.deepStrictEqual(fails, []);
};
test('read, a conversation loses its mark - though an earlier answer never came', (t) => run(t, async ({ p, check, both, open }) => {
    let hold = true; const asked = [], ended = []; p.on('requestfailed', (q) => { if (q.url().endsWith('/api/seen')) ended.push(q.postDataJSON().sessionId[0]); });
    await p.route('**/api/seen', (route) => { const id = route.request().postDataJSON().sessionId; asked.push(id[0]); if (hold && id === IDS[1]) return; return route.continue(); });   // (B's: never answered)
    await both('ABCD', 'none opened');
    // asked 2026-12-24: 「我還沒讀，他的藍色標記就被清空」 - the mouse moving while a long one is read in, by a press and by a reload
    const slow = (u) => u.pathname === '/api/messages', moving = async (n) => { for (let i = 0; i < n; i++) { await p.mouse.move(600 + i * 9, 300).catch(() => {}); await p.waitForTimeout(80); } };
    await p.route(slow, async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue().catch(() => {}); });
    await open(0); await moving(15); await both('ABCD', 'a long one opened, the mouse moving as it loads: its end not on screen');
    await p.reload({ waitUntil: 'load' }); await moving(35); await both('ABCD', 'reloaded on it, the mouse moving');
    await p.unroute(slow); await p.waitForTimeout(800);
    // could not be read in: nothing shown, nothing read
    await p.route(slow, (route) => route.abort()); await open(2); await moving(8); await both('ABCD', 'could not be loaded: not read'); await p.unroute(slow);
    await open(1); check(asked.join(''), 'b', 'B asked');
    await open(2); await both('ABD', 'C read while B is not answered');
    await open(3); await both('AB', 'D read as well');
    // B again: given up after 10 seconds, asked again at your next move there
    await open(1); hold = false; await p.waitForTimeout(8500); await p.mouse.move(700, 300); await p.mouse.move(712, 305);
    check(ended.join(''), 'b', 'given up: the request itself ended');
    await both('A', 'B, given up and asked again');
    // a reload marks nothing read by itself
    await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#foot textarea', { timeout: 20000 }); await p.waitForTimeout(1200); await p.mouse.move(690, 300); await p.mouse.move(700, 310);
    await both('A', 'reloaded: what was not read is still marked');
    await open(0); await p.mouse.move(800, 400); for (let i = 0; i < 40; i++) { await p.mouse.wheel(0, 200); await p.waitForTimeout(10); }
    await both('', 'A read to its end');
}));
test('a reply that came while the page was cut off: put on the page, and new until it is read', (t) => run(t, async ({ p, channels, check, both, open }) => {
  const has = (how) => p.evaluate((x) => $('col').textContent.includes('MISSED-' + x), how), C = IDS[2], came = async (how) => { for (let i = 0; i < 80 && !(await has(how)); i++) await p.waitForTimeout(100); };
  const stir = async () => { for (let i = 0; i < 6; i++) { await p.mouse.move(640 + i * 9, 310); await p.waitForTimeout(60); } };
  const down = async () => { for (let i = 0; i < 30; i++) { await p.mouse.wheel(0, 300); await p.waitForTimeout(10); } };
  await open(2); await both('ABD', 'C read');
  // cut and connected again by the browser: a whole turn went by in between
  const c = channels.get(C); for (const res of [...c.listeners]) res.destroy();
  missed(C, 'cut'); c.lastResultAt = Date.now(); await stir(); await came('cut');
  check(await has('cut'), true, 'connected again: the reply is on the page'); await stir(); await both('ABCD', 'its end not on screen: still new');
  await down(); await both('ABD', 'read to its end');
  // a connection that is dead and does not say so (the computer slept): found out at your next move
  await p.waitForTimeout(3300); c.listeners.clear(); missed(C, 'dead'); c.lastResultAt = Date.now(); await p.waitForTimeout(3300);
  await stir(); await came('dead'); check(await has('dead'), true, 'a dead connection: the reply is on the page'); await stir(); await both('ABCD', 'and still new');
  await down(); await both('ABD', 'read to its end as well');
  // opened while it worked; the turn ended with the connection dead (review 2026-12-25)
  await open(1); await both('AD', 'B read'); c.state = 'busy'; await p.waitForTimeout(1200); await open(2); await p.waitForTimeout(3300); c.listeners.clear();
  missed(C, 'busy'); c.state = 'idle'; c.lastResultAt = Date.now(); await p.waitForTimeout(3300); await stir(); await came('busy');
  check(await has('busy'), true, 'opened as it worked: the reply is on the page'); await stir(); await both('ACD', 'and still new'); await down(); await both('AD', 'and read at its end');
  // the transcript written a moment after the turn ended: what was read before that is not taken for the reply
  // (ended a second later by the board's clock: a busy computer still has it written within those 4 seconds)
  const at = Date.now(); c.lastResultAt = at + 1000; c.listeners.clear(); while (Date.now() - at < 3300) await stir();
  check(await has('late'), false, 'not written yet'); missed(C, 'late'); await stir(); await came('late');
  check(await has('late'), true, 'written late: on the page'); await stir(); await both('ACD', 'and still new'); await down(); await both('AD', 'and read');
  // quiet now: the mouse moving connects nothing again
  await p.waitForTimeout(4500);   // (the reading again 4 seconds after a turn's end)
  const again = []; p.on('request', (q) => { if (/\/api\/(stream|messages|seen)/.test(q.url())) again.push(new URL(q.url()).pathname); }); await p.waitForTimeout(3300); for (let i = 0; i < 10; i++) await stir(); check(again.join(' '), '', 'nothing new: nothing asked');
  // drawing it failed half way: drawn at the next reading, not taken for drawn
  missed(C, 'half'); await p.evaluate(async () => { const real = redraw; redraw = () => { redraw = real; throw new Error('half way'); }; await loadHistory(false).catch(() => {}); await loadHistory(false); });
  check(await has('half'), true, 'drawn again after a failure');
}));
for (const how of ['cut off', 'opened']) test('read in across the end of those 4 seconds, and written meanwhile: read once more, not taken for drawn (' + how + ')', (t) => run(t, async ({ p, channels, check, both, open }) => {
  const C = IDS[2], c = channels.get(C), has = () => p.evaluate(() => $('col').textContent.includes('MISSED-across'));
  if (how === 'cut off') { await open(2); await both('ABD', 'C read'); await p.waitForTimeout(3300); }
  // the first reading: what the board answers is from before the reply is written, and is here only after the 4 seconds
  let first = true; const at = c.lastResultAt = Date.now();
  await p.route((u) => u.pathname === '/api/messages', async (route) => {
    if (!first) return route.continue().catch(() => {});
    first = false; const r = await route.fetch(), body = await r.body(); missed(C, 'across');
    await new Promise((f) => setTimeout(f, Math.max(0, at + 4400 - Date.now()))); await route.fulfill({ response: r, body }).catch(() => {});
  });
  // (opened, another read in just before: your moves there ask for no reading of their own - what the opening reads is all)
  if (how === 'cut off') c.listeners.clear();
  await p.evaluate(() => poll());   // (the list knows at once that it ended: well within the 4 seconds, on a busy computer too)
  if (how === 'opened') await p.evaluate((id) => { missedAt = Date.now(); openChat(id); }, C);
  for (let i = 0; i < 100 && !(await has()); i++) { await p.mouse.move(640 + (i % 9) * 9, 310); await p.waitForTimeout(100); }
  check(first, false, 'read in'); check(await has(), true, 'the reply is on the page'); await both('ABCD', 'and still new');
}));
test('opened just as its turn ended: what is not written yet comes, and what you see is read', (t) => run(t, async ({ p, channels, check, both }) => {
  const has = (how) => p.evaluate((x) => $('col').textContent.includes('MISSED-' + x), how), came = async (how) => { for (let i = 0; i < 80 && !(await has(how)); i++) await p.waitForTimeout(100); };
  const stir = async () => { for (let i = 0; i < 6; i++) { await p.mouse.move(640 + i * 9, 310); await p.waitForTimeout(60); } };
  const down = async () => { for (let i = 0; i < 30; i++) { await p.mouse.wheel(0, 300); await p.waitForTimeout(10); } };
  // opened just as its turn ended: what the transcript lacks yet comes, still new; a short one, you there and not moving: read, by itself
  const D = channels.get(IDS[3]), press = (i) => p.locator('.item', { hasText: 'conv ' + 'ABCD'[i] }).first().click({ timeout: 5000 });
  D.lastResultAt = Date.now(); await press(3); await both('ABC', 'opened as it ended, nothing moved: read');
  D.lastResultAt = Date.now() + 1000; await press(0); await p.waitForTimeout(1200); await press(3); await p.waitForTimeout(700); missed(IDS[3], 'opened'); await came('opened');
  check(await has('opened'), true, 'opened before it was written: comes'); await stir(); await both('ABCD', 'and new'); await down(); await both('ABC', 'read');
  // ... and with the messages slow to come
  await p.route((u) => u.pathname === '/api/messages', async (route) => { await new Promise((r) => setTimeout(r, 900)); await route.continue().catch(() => {}); });
  channels.get(IDS[1]).lastResultAt = Date.now(); await press(1); await both('AC', 'slow as well: read');
}));
test('opened just as its turn ended, written on in at once and answered within those 4 seconds: read as it comes, and followed down', (t) => run(t, async ({ p, channels, check, both }) => {
  const D = channels.get(IDS[3]), tell = (ev) => channels._emit(D, ev);
  const left = () => p.evaluate(() => { const sc = $('scroll'); return Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight); });
  D.lastResultAt = Date.now(); await p.waitForTimeout(1100); await p.evaluate(() => poll());   // (the list knows it ended)
  await p.locator('.item', { hasText: 'conv D' }).first().click({ timeout: 5000 }); await p.waitForTimeout(700);
  check(await p.evaluate(() => unshown === active), true, 'still within the 4 seconds');
  // the next turn, begun and ended in between; you at the page and not moving
  D.state = 'busy'; tell({ type: 'state', status: 'busy' }); await p.waitForTimeout(500);
  tell({ type: 'delta', text: 'MISSED-quick\n\n' + '一行。\n\n'.repeat(60) }); await p.waitForTimeout(400);
  check(await p.evaluate(() => $('col').textContent.includes('MISSED-quick')), true, 'shown as it is written'); check(await left() < 24, true, 'followed down as it is written, ' + await left() + ' px left');
  tell({ type: 'assistant', text: 'MISSED-quick\n\n' + '一行。\n\n'.repeat(60) });
  missed(IDS[3], 'quick'); D.state = 'idle'; D.lastResultAt = Date.now(); tell({ type: 'result', isError: false, text: '' }); tell({ type: 'state', status: 'idle' });
  await p.waitForTimeout(1600);
  check(await p.evaluate(() => $('col').textContent.includes('MISSED-quick')), true, 'the answer is on the page');
  check(await left() < 24, true, 'at its end, ' + await left() + ' px left'); await both('ABC', 'read, nothing moved');
}));
// opened just as its turn ended, and drawn: it only waits to be read once more. hold(): the messages asked for from then on wait, let go one by one
const waiting = async ({ p, channels, check }) => {
  const D = channels.get(IDS[3]), held = [], tell = (ev) => channels._emit(D, ev); let holding = false;
  await p.route((u) => u.pathname === '/api/messages', async (route) => { if (holding) await new Promise((r) => held.push(r)); await route.continue().catch(() => {}); });
  D.lastResultAt = Date.now(); await p.waitForTimeout(1100); await p.evaluate(() => poll());   // (the list knows it ended)
  await p.locator('.item', { hasText: 'conv D' }).first().click({ timeout: 5000 }); await p.waitForTimeout(700);
  check(await p.evaluate(() => unshown === active), true, 'waiting to be read once more');
  const asked = async (n) => { for (let i = 0; i < 40 && held.length < n; i++) await p.waitForTimeout(50); check(held.length, n, 'readings held'); };
  const ends = () => { D.state = 'idle'; D.lastResultAt = Date.now(); tell({ type: 'result', isError: false, text: '' }); tell({ type: 'state', status: 'idle' }); };
  const has = (how) => p.evaluate((x) => $('col').textContent.includes('MISSED-' + x), how), isNew = () => channels.unread(D);
  return { D, held, tell, asked, ends, has, isNew, hold: (on) => { holding = on; if (!on) for (const f of held.splice(0)) f(); } };
};
test('a turn ending while the messages are being read in: not read before they are drawn', (t) => run(t, async (x) => {
  const { p, check, both } = x, w = await waiting(x);
  w.hold(true); await p.evaluate(() => { listen(active); }); await w.asked(1);
  missed(IDS[3], 'during', 1); w.ends(); await p.mouse.move(700, 320); await p.waitForTimeout(500);
  check(await w.has('during'), false, 'not drawn yet'); check(w.isNew(), true, 'and still new');
  w.hold(false); await p.waitForTimeout(600); check(await w.has('during'), true, 'drawn'); await p.mouse.move(712, 330); await both('ABC', 'and read');
}));
test('cut and connected again while the messages are being read in: the reading before says nothing for the one after', (t) => run(t, async (x) => {
  const { p, check, both } = x, w = await waiting(x);
  w.hold(true); await p.evaluate(() => { listen(active); }); await w.asked(1); await p.evaluate(() => { listen(active); }); await w.asked(2);
  w.held[0](); await p.waitForTimeout(400);
  missed(IDS[3], 'after', 1); w.ends(); await p.mouse.move(700, 320); await p.waitForTimeout(400);
  check(await w.has('after'), false, 'not drawn yet'); check(w.isNew(), true, 'and still new');
  w.hold(false); await p.waitForTimeout(1500); check(await w.has('after'), true, 'drawn'); await p.mouse.move(712, 330); await both('ABC', 'and read');
}));
test('a reply not in the transcript yet as the next one ends: both on the page before either is read', (t) => run(t, async (x) => {
  const { p, check, both } = x, w = await waiting(x);
  w.D.state = 'busy'; w.tell({ type: 'state', status: 'busy' }); await p.waitForTimeout(300); w.tell({ type: 'assistant', text: 'MISSED-second' });
  await p.mouse.move(700, 320); w.ends(); await p.waitForTimeout(350); check(await w.has('first'), false, 'the one before is not on the page'); check(w.isNew(), true, 'nothing read yet');
  missed(IDS[3], 'first', 1); missed(IDS[3], 'second', 1); await p.waitForTimeout(1300);
  check(await w.has('first') && await w.has('second'), true, 'both on the page'); await both('ABC', 'read, nothing moved');
}));
test('told as it happens: read without connecting again; cut while it writes, followed on', (t) => run(t, async ({ p, channels, check, both, open }) => {
  const has = (how) => p.evaluate((x) => $('col').textContent.includes('MISSED-' + x), how), C = IDS[2], came = async (how) => { for (let i = 0; i < 80 && !(await has(how)); i++) await p.waitForTimeout(100); };
  const stir = async () => { for (let i = 0; i < 6; i++) { await p.mouse.move(640 + i * 9, 310); await p.waitForTimeout(60); } };
  const down = async () => { for (let i = 0; i < 30; i++) { await p.mouse.wheel(0, 300); await p.waitForTimeout(10); } };
  await open(2); await both('ABD', 'C read'); const c = channels.get(C);
  // heard as it ends: read at once, nothing connected again for it
  const links = []; const onReq = (q) => { if (q.url().includes('/api/stream')) links.push(1); }; p.on('request', onReq);
  c.state = 'busy'; channels._emit(c, { type: 'state', status: 'busy' }); await p.waitForTimeout(300); c.lastResultAt = Date.now(); c.state = 'idle'; await stir(); channels._emit(c, { type: 'result', isError: false, text: '' }); channels._emit(c, { type: 'state', status: 'idle' });
  await stir(); await both('ABD', 'heard: read'); await stir(); await p.waitForTimeout(3300); await stir(); check(links.length, 0, 'heard: not connected again'); p.off('request', onReq);
  // cut while it writes, you at its end: followed on as before
  c.state = 'busy'; channels._emit(c, { type: 'state', status: 'busy' }); await down(); for (const res of [...c.listeners]) res.destroy(); missed(C, 'follow'); await came('follow'); await p.waitForTimeout(200);
  check(await p.evaluate(() => { const sc = $('scroll'); return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 5; }), true, 'still at its end'); c.state = 'idle'; channels._emit(c, { type: 'state', status: 'idle' });
}));
