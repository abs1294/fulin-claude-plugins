'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/delivered.test.js
// Which files a conversation handed over, said by itself and gathered over its turns (asked 2026-12-26, lib/delivered.js):
// the line read, one of before not said again, the one forgotten asked for once, what you press kept - for Claude (a
// transcript) and for the providers (the board's own log), and as the page shows it, in a real browser (headless).
const fs = require('fs'), path = require('path');
const { EventEmitter } = require('events');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-deliv-'), PROJ = tmpDir('session-board-deliv-proj-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
fs.mkdirSync(path.join(CLAUDE, 'sessions'), { recursive: true }); fs.mkdirSync(path.join(CLAUDE, 'projects'), { recursive: true });
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const D = require(SB + '/lib/delivered');
const Past = require(SB + '/lib/past');
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const { fakeCodexRpc, codexHandshake, fakeCopilotRpc, lines, noSync, said, NOTE_AT } = require('./_fake');
const TOKEN = 'cd'.repeat(24), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) return v; await wait(20); } };

test('the line a reply says it with, in the ways it is written', () => {
  const got = (t) => D.declaredIn(t);
  assert.deepStrictEqual(got('好了\n\n交付檔：`C:/a b/報告.docx`（更新）'), ['C:/a b/報告.docx']);
  assert.deepStrictEqual(got('- **交付檔：** /Users/x/plan.md（更新）'), ['/Users/x/plan.md']);
  assert.deepStrictEqual(got('交付檔: [報告](C:/z.html)'), ['C:/z.html']);
  assert.deepStrictEqual(got('交付檔：`a.md`、`b.js`'), ['a.md', 'b.js']);
  assert.deepStrictEqual(got('交付檔：\n\n- `C:/1.md`\n- `C:/2.md`\n\n完'), ['C:/1.md', 'C:/2.md']);
  for (const t of ['交付檔：無', '交付檔：', '這行在講交付檔：`x.md`', '```\n交付檔：`x.md`\n```', '交付檔：`<路徑>`', '交付檔案都在這裡：`x.md`', '']) assert.deepStrictEqual(got(t), [], t);
  assert.strictEqual(D.without('做好了\n\n交付檔：`x`\n交付檔：`y`', new Set(['x'])), '做好了\n\n交付檔：`y`');
  assert.strictEqual(D.without('交付檔：`x`', new Set(['x'])), '交付檔：`x`', 'nothing would be left: shown whole');
  assert.strictEqual(D.without('a', new Set(['x'])), 'a');
});

test('a page of HTML you paste begins a turn; what Claude Code writes does not', async () => {
  for (const t of ['<div>改這段</div>', '改一下', '<bash-input>ls</bash-input>\n看一下']) assert.ok(D.startsTurn(t), t);
  for (const t of ['', '<bash-input>ls</bash-input>', '<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>', '<task-notification>x', '<system-reminder>x', '[Request interrupted by user]', '（看板自動送出）接著做']) assert.ok(!D.startsTurn(t), t);
  const f = path.join(HOME, 'big.jsonl'), at = (n) => new Date(n).toISOString(), pad = 'x'.repeat(20000), L = [];
  const you = (n, content) => L.push({ type: 'user', timestamp: at(n), message: { role: 'user', content } }), it = (n, text) => L.push({ type: 'assistant', uuid: 'a' + n, timestamp: at(n), message: { role: 'assistant', content: [{ type: 'text', text }] } });
  for (let i = 1; i <= 200; i++) { you(i * 10000, i % 2 ? '<p>' + i + '</p>' : 'go ' + i); it(i * 10000 + 5, pad + '\n交付檔：`C:/f' + i + '.md`'); }
  you(2010000, '<task-notification>done</task-notification>'); mk(f, L.map((x) => JSON.stringify(x)).join('\n') + '\n');
  // read three times at once: each file once, each in its own turn
  const C = require(SB + '/lib/changes'), r = await Promise.all([C.named(f), C.named(f), C.named(f)]);
  for (const x of r) { assert.strictEqual(x.decl.length, 200); assert.ok(x.decl.every((d, i) => d.turn === (i + 1) * 10000)); assert.strictEqual(x.turnAt, 2000000); }
});

test('over the turns: one said again and not touched stays where it was; one written again comes up', () => {
  const d = (abs, turn, mtime, id) => ({ raw: abs, abs, at: turn + 500, turn, mtime, id });
  const A = path.join(PROJ, 'a.docx'), B = path.join(PROJ, 'b.docx');
  const r = D.gather([d(A, 10000, 10100, 'r1'), d(B, 10000, 50200, 'r1'), d(A, 50000, 10100, 'r2'), d(B, 50000, 50200, 'r2')]);
  assert.deepStrictEqual([...r.files.values()].map((x) => [path.basename(x.abs), x.id]).sort(), [['a.docx', 'r1'], ['b.docx', 'r2']]);
  assert.deepStrictEqual(r.again, [{ ref: 'r1', raw: B }, { ref: 'r2', raw: A }].filter((x) => x.ref === 'r2'));
});

test('what is asked about: documents made in this turn, not code, pictures, a text only changed, its own places, or one asked already', () => {
  const h = (n, o) => Object.assign({ abs: path.join(PROJ, n), kind: 'text', page: false, mtime: 50000, born: 50000 }, o);
  const ask = (hits, skip = []) => D.missed(hits, 50000, PROJ, new Set(skip.map(D.keyOf))).map((x) => path.basename(x));
  assert.deepStrictEqual(ask([h('a.docx'), h('p.html', { page: true }), h('n.md'), h('CHANGELOG.md', { born: 10 }), h('c.js'), h('s.png'), h('old.pdf', { mtime: 10 }), h('.claude/x.md'), h('d', { kind: 'dir' })]), ['a.docx', 'p.html', 'n.md']);
  assert.deepStrictEqual(ask([h('a.docx')], [path.join(PROJ, 'a.docx')]), []);
  assert.deepStrictEqual(D.missed([h('a.docx')], 0, PROJ, new Set()), []);
});

test("the board's question is no message of yours: the list keeps your last words", () => {
  const f = mk(path.join(HOME, 'x.jsonl'), [{ type: 'user', timestamp: new Date(1000).toISOString(), message: { role: 'user', content: '做報告' } }, { type: 'user', timestamp: new Date(2000).toISOString(), message: { role: 'user', content: D.ASK(['C:/a.md']) } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f)], ['做報告', 1000]);
});

test('the question and its answer are not among what is shown: what follows, a step, an error is; also at a page edge', () => {
  let t = 1000; const u = (content, o) => Object.assign({ type: 'user', uuid: 'u' + (t += 1000), timestamp: new Date(t).toISOString(), message: { role: 'user', content } }, o);
  const a = (text, o) => Object.assign({ type: 'assistant', uuid: 'a' + (t += 1000), timestamp: new Date(t).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } }, o);
  const tool = () => ({ type: 'assistant', uuid: 't' + (t += 1000), timestamp: new Date(t).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x' + t, name: 'Read', input: { file_path: 'a' } }] } });
  const Q = D.ASK(['C:/a.md']), N = '這些不是交付檔', H = require(SB + '/lib/history').readHistory;
  const f = (n, L) => mk(path.join(HOME, n + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n'), got = (r) => r.items.map((x) => (x.role === 'tool' ? '[tool]' : x.text));
  assert.deepStrictEqual(got(H(f('q1', [u('做'), a('做好了'), u(Q), a(N), u('再來'), a('好')]))), ['做', '做好了', '再來', '好']);
  // a background task that ends after it begins a turn of its own: what is said then is for you
  assert.deepStrictEqual(got(H(f('q2', [u('做'), a('做好了'), u(Q), a(N), u('<task-notification>done</task-notification>'), a('背景跑完了')]))), ['做', '做好了', '背景跑完了']);
  assert.deepStrictEqual(got(H(f('q3', [u('做'), u(Q), tool(), a(N), a('API Error: 500', { isApiErrorMessage: true })]))), ['做', '[tool]', 'API Error: 500']);
  assert.deepStrictEqual(got(H(f('q4', [u('你寫「' + Q + '」是什麼'), a('看板問的')]))).length, 2, 'words of yours quoting it are yours');
  // read a page at a time, of any size: nothing of it, and nothing else missing or twice
  const L = []; for (let i = 0; i < 12; i++) L.push(u('做' + i), a('好' + i), u(Q), a(N)); const file = f('q5', L), want = [...Array(12)].flatMap((_, i) => ['做' + i, '好' + i]);
  for (const max of [1, 2, 3, 5, 7]) { let all = [], r, before; do { r = H(file, { max, before }); all = got(r).concat(all); before = r.from; } while (r.more); assert.deepStrictEqual(all, want, 'pages of ' + max); }
  const log = [['user', '做'], ['assistant', '好'], ['user', Q], ['assistant', N], ['error', 'e'], ['user', '再'], ['assistant', '行']].map(([role, text]) => ({ role, text })), no = D.unshown(log);
  assert.deepStrictEqual(log.filter((x) => !no.has(x)).map((x) => x.text), ['做', '好', 'e', '再', '行']);
});

// A board with a stand-in for Claude Code: what it is told goes through reply(text, n), its words are written to its
// transcript and out as the real one does.
let port, server, channels, noted = [];
const files = new Map();   // sid -> transcript
const entry = (sid, e) => fs.appendFileSync(files.get(sid), JSON.stringify(Object.assign({ uuid: require('crypto').randomUUID(), sessionId: sid, cwd: PROJ, timestamp: new Date().toISOString() }, e)) + '\n');
let reply = () => 'ok', heard = [], argv = [], askWait = 0;   // askWait: how long its answer to the board's question takes
const spawnClaude = (bin, args, o) => {
  const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.pid = 4242; p.kill = () => {}; argv.push(args);
  const id = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1];
  if (!files.has(id)) files.set(id, mk(path.join(CLAUDE, 'projects', S.encodeCwd(o.cwd || PROJ), id + '.jsonl'), ''));
  p.stdin = { on: () => {}, end: () => setImmediate(() => p.emit('exit', 0)), write: (s) => {
    let m; try { m = JSON.parse(s); } catch (e) { return true; } if (m.type !== 'user') return true;
    const c = m.message.content, text = typeof c === 'string' ? c : c.map((b) => b.text || '').join(''); heard.push(text);
    entry(id, { type: 'user', message: { role: 'user', content: text } });
    p.turn = (p.turn || Promise.resolve()).then(() => wait(D.isAsk(text) ? 30 + askWait : 30)).then(() => { const out = reply(text);   // (one at a time, in the order they were said)
      entry(id, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: out }] } });
      const say = (o) => p.stdout.emit('data', Buffer.from(JSON.stringify(o) + '\n'));
      say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: out }] } }); say({ type: 'result', subtype: 'success', is_error: false, result: out }); });
    return true;
  } };
  return p;
};
const codex = fakeCodexRpc((p, msg, call, n) => { if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') { const go = () => lines(p, [{ method: 'item/completed', params: { item: { id: 'a' + n, type: 'agentMessage', text: reply(said(call.input || msg.params.input[0].text)) } } }, { method: 'turn/completed', params: { turn: { id: 'x' + n, status: 'completed', error: null } } }]); if (askWait && D.isAsk(said(call.input || msg.params.input[0].text))) setTimeout(go, askWait); else go(); } });
const out = {
  spawn: () => { throw new Error('no'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ ok: true, stdout: '' }),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const req = async (method, p, body) => { const r = await fetch('http://127.0.0.1:' + port + p, { method, headers: { 'x-board-token': TOKEN, cookie: 'board_token=' + TOKEN, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const list = async (sid) => (await req('GET', '/api/changes?sid=' + sid)).json.given.map((g) => [path.basename(g.abs), !!g.deliv, !!g.now, g.by || '']);
const idle = (c) => until(() => channels.status(c) === 'idle' && !c.askTurn);
test.before(async () => {
  channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: (bin, args, o) => (/codex/.test(String(bin)) ? codex.spawn(bin, args, o) : spawnClaude(bin, args, o)), codexBin: () => '/fake/codex', codexSync: noSync, claudeSync: noSync, settleMs: 5, turnDoneMs: 40, killTree: () => {}, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  port = await freePort();
  server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }) });
  const was = channels.onStatus; channels.onStatus = (c, a, b) => { noted.push([c.sessionId, a, b]); was(c, a, b); };
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
test.after(() => { process.env.USERPROFILE = REAL.USERPROFILE; process.env.HOME = REAL.HOME; if (REAL.HOME === undefined) delete process.env.HOME; try { channels.shutdown(); } catch (e) {} server.close(); if (server.closeAllConnections) server.closeAllConnections(); });

const P = (n) => path.join(PROJ, n);
let SID;
for (const provider of ['claude', 'codex']) test('said, gathered, asked for once, and pressed: ' + provider, async () => {
  const c = channels.create(PROJ, undefined, provider === 'claude' ? {} : { provider }), sid = c.sessionId, n = (x) => provider + '-' + x; heard = []; noted = [];
  if (provider === 'claude') SID = sid;
  const seen = () => (provider === 'claude' ? heard : codex.calls.map((x) => said(x.input)).slice(-10)), asks = () => seen().filter(D.isAsk);
  const say = async (text, f) => { reply = f; assert.strictEqual(channels.send(sid, text, undefined, '', undefined, { yours: true }).ok, true); await wait(60); await idle(c); await wait(150); await idle(c); };
  // 1. a design in .md and a script, both said
  await say('做設計', () => { mk(P(n('design.md')), '# d'); mk(P(n('tool.js')), '1'); mk(P(n('other.js')), '1'); return '改了 `' + P(n('other.js')) + '`\n\n交付檔：`' + P(n('design.md')) + '`\n交付檔：`' + P(n('tool.js')) + '`'; });
  assert.deepStrictEqual(await list(sid), [[n('design.md'), true, true, 'said'], [n('tool.js'), true, true, 'said'], [n('other.js'), false, true, '']]);
  assert.strictEqual(asks().length, 0, 'nothing forgotten: not asked');
  if (provider === 'claude') { const a = argv[argv.length - 1]; assert.ok(a[a.indexOf('--append-system-prompt') + 1].includes(D.NOTE)); }
  else { const k = codex.calls.filter((x) => NOTE_AT.test(x.input)); assert.ok(k.length >= 1 && k[k.length - 1].input.includes(D.NOTE)); assert.ok(!c.log.some((x) => /session-board-note/.test(x.text || '')), 'what you wrote is what is shown'); }
  // 2. next turn: one said again untouched, one again and changed
  await wait(2100);   // (past the slack between a disk's clock and a transcript's)
  await say('改一下', () => { fs.writeFileSync(P(n('tool.js')), '2'); return '好\n\n交付檔：`' + P(n('design.md')) + '`\n交付檔：`' + P(n('tool.js')) + '`（更新）'; });
  assert.deepStrictEqual((await list(sid)).filter((x) => x[1]).sort(), [[n('design.md'), true, false, 'said'], [n('tool.js'), true, true, 'said']]);
  const last = (await req('GET', '/api/messages?sid=' + sid)).json.items.filter((x) => x.role === 'assistant').pop();
  assert.ok(!last.text.includes(n('design.md')) && last.text.includes(n('tool.js')), 'the line said twice is not shown twice: ' + last.text);
  if (provider === 'codex') assert.strictEqual(codex.calls.filter((x) => x.input.includes('改一下') && NOTE_AT.test(x.input)).length, 0, 'told once');
  // 3. a document made, spoken of, not said: asked once - quietly - and its answer counts as this turn's
  const before = c.lastResultAt; noted = []; const live = [], ear = { write: (x) => live.push(x) }; c.listeners.add(ear);
  let atAsk = null; const look = (async () => { await until(() => c.askTurn); await wait(1100); if (c.askTurn) atAsk = (await req('GET', '/api/sessions')).json.sessions.find((x) => x.sessionId === sid); })(); askWait = 2000;
  await say('寫報告', (t) => { if (D.isAsk(t)) return '交付檔：`' + P(n('report.html')) + '`'; mk(P(n('report.html')), '<!doctype html><html><p>r</p></html>'); mk(P(n('notes.md')), 'x'); return '報告在 `' + P(n('report.html')) + '`，草稿 `' + P(n('notes.md')) + '`'; });
  askWait = 0; await look; c.listeners.delete(ear);
  assert.strictEqual(asks().length, 1); assert.ok(asks()[0].includes(n('report.html')) && asks()[0].includes(n('notes.md')));
  assert.deepStrictEqual(noted.filter((x) => x[0] === sid).map((x) => x[1] + '>' + x[2]), ['idle>busy', 'busy>idle'], 'one turn told, not two');
  assert.ok(c.lastResultAt > before); const at = c.lastResultAt;
  assert.deepStrictEqual((await list(sid)).filter((x) => /report|notes/.test(x[0])).sort(), [[n('notes.md'), false, true, ''], [n('report.html'), true, true, 'said']]);
  // none of it is shown: not in the messages, nor as it came, nor as the conversation at work a second time
  const shown = (await req('GET', '/api/messages?sid=' + sid)).json.items.map((x) => x.text).join('\n');
  assert.ok(shown.includes('報告在 ') && !shown.includes('看板自動送出') && !shown.includes('交付檔：`' + P(n('report.html'))), shown);
  const evs = live.map((x) => JSON.parse(x.slice(6))), said1 = evs.filter((x) => ['user', 'assistant', 'delta'].includes(x.type)).map((x) => x.type);
  assert.deepStrictEqual(said1, ['user', 'assistant'], JSON.stringify(evs));
  assert.deepStrictEqual(evs.filter((x) => x.type === 'state').map((x) => x.status).filter((x, i, l) => x !== l[i - 1]), ['busy', 'idle']);
  assert.ok(atAsk && atAsk.status === 'idle' && atAsk.group !== 'running', JSON.stringify(atAsk)); assert.strictEqual(atAsk.lastUser, '寫報告');
  // 4. spoken of again and written again: never asked a second time
  await say('再改草稿', () => { fs.writeFileSync(P(n('notes.md')), 'y'); return '改了 `' + P(n('notes.md')) + '`'; });
  assert.strictEqual(asks().length, 1); assert.ok(c.lastResultAt > at);
  assert.deepStrictEqual((await list(sid)).filter((x) => x[2] && x[1]), [], 'nothing handed over this turn');
  // 5. what you press stands
  assert.deepStrictEqual((await req('POST', '/api/delivered', { sessionId: sid, path: P(n('notes.md')), on: true })).json, { ok: true, on: true });
  assert.deepStrictEqual((await req('POST', '/api/delivered', { sessionId: sid, path: P(n('design.md')), on: false })).json, { ok: true, on: false });
  let l = new Map((await list(sid)).map((x) => [x[0], x])); assert.deepStrictEqual([l.get(n('notes.md'))[1], l.get(n('notes.md'))[3], l.get(n('design.md'))[1]], [true, 'you', false]);
  assert.strictEqual((await req('POST', '/api/delivered', { sessionId: sid, path: P('gone.md'), on: true })).status, 404);
  assert.strictEqual((await req('POST', '/api/delivered', { sessionId: sid, path: P(n('notes.md')) })).status, 400);
  assert.strictEqual((await req('POST', '/api/delivered', { sessionId: 'nope', path: P(n('notes.md')), on: true })).status, 404);
  // 6. gone from the disk: not listed
  fs.unlinkSync(P(n('tool.js'))); l = await list(sid); assert.ok(!l.some((x) => x[0] === n('tool.js')));
  // the providers' folder work is listed too: there is no transcript of Claude's for it
  if (provider === 'codex') { const r = (await req('GET', '/api/changes?sid=' + sid)).json; assert.ok(r.touched.files.some((x) => x.name === n('other.js'))); }
  // kept over a restart
  const again = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME }); const c2 = again.get(sid); if (provider === 'codex') { assert.ok(c2.gave.length >= 4); assert.strictEqual(c2.deliverFor, c.deliverFor); } again.shutdown();
});

test('not asked: you spoke meanwhile, or the turn failed; a conversation never told is guessed', async () => {
  const c = channels.create(PROJ, undefined, {}), sid = c.sessionId; heard = [];
  reply = () => { mk(P('late.docx'), 'x'); return '在 `' + P('late.docx') + '`'; };
  channels.send(sid, '一', undefined, '', undefined, { yours: true }); await until(() => c.lastResultAt); reply = () => { return '好'; }; channels.send(sid, '二', undefined, '', undefined, { yours: true });
  await wait(300); await idle(c); assert.strictEqual(heard.filter(D.isAsk).length, 0);
  // said by its name only and found below the folder: said all the same (a folder of its own: names are looked up at most once a minute)
  const own = P('byname'), c3 = channels.create((fs.mkdirSync(own, { recursive: true }), own), undefined, {}); heard = [];
  reply = () => { mk(path.join(own, 'sub', 'named.docx'), 'x'); return '在 `' + path.join(own, 'sub', 'named.docx') + '`\n\n交付檔：`named.docx`'; };
  channels.send(c3.sessionId, '三', undefined, '', undefined, { yours: true }); await until(() => c3.lastResultAt); await wait(300); assert.deepStrictEqual([heard.length, heard.filter(D.isAsk).length], [1, 0]);
  assert.deepStrictEqual(await list(c3.sessionId), [['named.docx', true, true, 'said']]);
  // in a terminal, from before: a document is guessed, a design in .md is not - until you press it
  const old = '99999999-2222-3333-4444-777777777777'; mk(P('old.docx'), 'x'); mk(P('old.md'), 'x'); files.set(old, mk(path.join(CLAUDE, 'projects', S.encodeCwd(PROJ), old + '.jsonl'), ''));
  entry(old, { type: 'user', message: { role: 'user', content: 'hi' } }); entry(old, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '`' + P('old.docx') + '` `' + P('old.md') + '`' }] } });
  channels.map.set(old, Object.assign({}, c, { sessionId: old, proc: null, listeners: new Set(), pending: new Map(), tasks: new Map(), state: 'off' }));
  assert.deepStrictEqual(await list(old), [['old.docx', true, true, 'guess'], ['old.md', false, true, '']]);
  // told since, and the document named again in passing: still among those handed over
  channels.onTold(old); await wait(5); entry(old, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '照 `old.docx` 和 `' + P('old.docx') + '` 做，另見 `' + P('late.docx') + '`' }] } });
  { const m = new Map((await list(old)).map((x) => [x[0], x[1]])); assert.deepStrictEqual([m.get('old.docx'), m.get('late.docx')], [true, false]); }
  channels.map.delete(old);
});

test('you speak while it answers the board: its answer is kept back, the reply to you is not', async () => {
  const c = channels.create(PROJ, undefined, {}), sid = c.sessionId, live = [], ear = { write: (x) => live.push(JSON.parse(x.slice(6))) }; heard = [];
  reply = (t) => { if (D.isAsk(t)) return '這些不是交付檔'; if (t === '二') return '回你二'; mk(P('mid.docx'), 'x'); return '在 `' + P('mid.docx') + '`'; };
  channels.send(sid, '一', undefined, '', undefined, { yours: true }); askWait = 300; assert.ok(await until(() => c.askTurn)); c.listeners.add(ear);
  assert.strictEqual(channels.shownStatus(c), 'idle'); assert.strictEqual(channels.status(c), 'busy');
  channels.send(sid, '二', undefined, '', undefined, { yours: true }); assert.strictEqual(channels.shownStatus(c), 'busy');
  askWait = 0; await until(() => live.filter((x) => x.type === 'result').length >= 2); c.listeners.delete(ear); await idle(c);
  assert.ok(live.some((x) => x.type === 'state' && x.status === 'busy')); assert.deepStrictEqual(live.filter((x) => x.type === 'user').map((x) => x.text), ['二']);
  assert.ok(live.some((x) => x.type === 'assistant' && x.text === '回你二'), JSON.stringify(live));
});

test('stopped while it answers the board: the next reply comes as any does', async () => {
  const c = channels.create(PROJ, undefined, { provider: 'codex' }), sid = c.sessionId, live = [], ear = { write: (x) => live.push(JSON.parse(x.slice(6))) };
  reply = (t) => { if (D.isAsk(t)) return '這些不是交付檔'; if (t !== '一') return '回你' + t; mk(P('stop.docx'), 'x'); return '在 `' + P('stop.docx') + '`'; }; askWait = 600;
  channels.send(sid, '一', undefined, '', undefined, { yours: true }); assert.ok(await until(() => c.askTurn));
  channels.send(sid, '二'); assert.strictEqual(channels.shownStatus(c), 'busy', 'said by another than you: at work all the same');
  channels.stop(sid); await wait(700); askWait = 0; c.listeners.add(ear);
  channels.send(sid, '三', undefined, '', undefined, { yours: true }); await until(() => live.some((x) => x.type === 'result')); c.listeners.delete(ear); await idle(c);
  assert.ok(live.some((x) => x.type === 'assistant' && x.text === '回你三'), JSON.stringify(live));
});

test('what a conversation said last (told on LINE) is not its answer to the board', () => {
  const dir = path.join(HOME, 'st'), Q = { r: 'u', t: D.ASK(['C:/a.md']) }, N = { r: 'a', t: '這些不是交付檔' }, u = (t) => ({ r: 'u', t }), a = (t) => ({ r: 'a', t });
  [[[u('做'), a('做好了'), Q, N, u('下一件')], '下一件', '做好了'], [[u('做'), a('做好了'), Q, N, u('下一件'), a('也好了')], '下一件', '也好了'], [[u('做'), a('一'), a('二')], '做', '二'], [[a('只有這句')], '', '只有這句'], [[u('做')], '做', ''], [[Q, N], '', '']]
    .forEach(([l, user, assistant], i) => { mk(path.join(dir, 'claude-msgs-' + S.sidKey('m' + i) + '.json'), JSON.stringify(l)); assert.deepStrictEqual(S.lastMessages('m' + i, { stateDir: dir }), { user, assistant }, 'case ' + i); });
  mk(path.join(dir, 'claude-msgs-' + S.sidKey('s1') + '.json'), JSON.stringify([{ r: 'u', t: '做' }, { r: 'a', t: '做好了' }, { r: 'u', t: D.ASK(['C:/a.md']) }, { r: 'a', t: '這些不是交付檔' }]));
  assert.deepStrictEqual(S.lastMessages('s1', { stateDir: dir }), { user: '做', assistant: '做好了' });
});

for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('the panel and the conversation: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  let b; for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no ' + kind + ' here');
  try {
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} }); ctx.setDefaultTimeout(10000);
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
    await req('POST', '/api/delivered', { sessionId: SID, path: P('claude-notes.md'), on: true });
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((sid) => typeof openChat === 'function' && typeof sessions !== 'undefined' && sessions.some((x) => x.sessionId === sid), SID, { timeout: 20000 });
    await p.evaluate((sid) => openChat(sid), SID); await p.waitForFunction(() => /報告在/.test((document.querySelector('#col') || {}).innerText || ''));
    const talk = await p.evaluate(() => document.querySelector('#col').innerText);
    assert.ok(!/看板問它|看板自動送出|這些不是交付檔/.test(talk) && !(await p.$('#col .autonote')), talk); assert.strictEqual(talk.split('claude-design.md').length - 1, 1, 'said once in the conversation');
    await p.evaluate((sid) => openChanges(sessions.find((x) => x.sessionId === sid)), SID);
    const groups = () => p.evaluate(() => { const o = {}; let g = ''; for (const x of document.querySelectorAll('#peekBody .chg-group, #peekBody .chg-given')) { if (x.matches('.chg-group')) { g = x.textContent.replace(/[（：].*/, ''); o[g] = []; } else o[g].push(x.querySelector('.p').title.split(/[\\/]/).pop()); } return o; });
    let g = await groups(); assert.deepStrictEqual([g['這次交付'], g['之前交付的']], [['claude-notes.md'], ['claude-report.html']]); assert.ok(g['回覆提到的其他檔與資料夾'].includes('claude-design.md'), JSON.stringify(g));
    // the button: drawn whole inside the panel, with a colour of its own, and it does what it says
    const row = '#peekBody .chg-given:has(.p[title$="claude-notes.md"])';
    const btn = await p.evaluate((q) => { const e = document.querySelector(q + ' .chg-mark'), r = e.getBoundingClientRect(), bx = document.querySelector('#peekBody').getBoundingClientRect(), name = document.querySelector(q + ' .p').getBoundingClientRect(); return { text: e.textContent, icon: !!e.querySelector('svg.ico'), says: e.getAttribute('aria-label'), tip: e.title, w: r.width, h: r.height, beside: document.querySelector(q + ' .chg-more:not(.chg-mark)').getBoundingClientRect().height, inside: r.left >= bx.left && r.right <= bx.right + 1, bg: getComputedStyle(e).backgroundColor, name: name.width, wide: document.querySelector('#peekBody').scrollWidth <= document.querySelector('#peekBody').clientWidth + 1 }; }, row);
    t.diagnostic(JSON.stringify(btn)); assert.strictEqual(btn.text, ''); assert.ok(btn.icon, 'an ✕ alone (asked 2026-12-29)'); assert.match(btn.says, /^不是交付檔：.*claude-notes\.md$/); assert.match(btn.tip, /檔案不會刪/);
    assert.ok(Math.abs(btn.w - btn.h) <= 1 && btn.w >= (view.touch ? 44 : 34) && Math.abs(btn.h - btn.beside) <= 1, JSON.stringify(btn)); assert.ok(btn.inside && btn.wide, JSON.stringify(btn)); assert.ok(btn.name > 120, 'the name has room: ' + btn.name); assert.notStrictEqual(btn.bg, 'rgba(0, 0, 0, 0)');
    // one row while there is room, a long name too; the buttons under the name only in a narrow panel (asked 2026-12-28)
    const lines = (long) => p.evaluate(([q, long]) => { const top = document.querySelector(q + ' .chg-given-top'), n = top.querySelector('.p').firstChild, was = n.data; if (long) n.data = 'C:\\Users\\User\\' + 'long-folder-name\\'.repeat(12) + was; const r = top.querySelector('.chg-row').getBoundingClientRect(), bs = [...top.querySelectorAll('.chg-more')].map((x) => x.getBoundingClientRect()), bx = document.querySelector('#peekBody'); const o = { panel: bx.clientWidth, name: r.width, beside: bs.length === 2 && bs.every((x) => x.left >= r.right - 5 && x.top < r.bottom && x.bottom > r.top), under: bs.length === 2 && bs.every((x) => x.top >= r.bottom - 1), fits: bx.scrollWidth <= bx.clientWidth + 1 }; n.data = was; return o; }, [row, long]);
    for (const [w, panel] of [[1500, 1000], [1500, 820], [1500, 460], [390, 0]]) {   // (0: the width the board gives it)
      await p.setViewportSize({ width: w, height: 844 }); await p.evaluate((x) => { document.querySelector('#peek').style.width = x ? x + 'px' : ''; }, panel); await wait(200);
      for (const long of [false, true]) { const o = await lines(long); t.diagnostic(JSON.stringify([w, panel, long, o])); assert.ok(o.fits && (panel >= 820 ? o.beside : o.under), JSON.stringify([w, panel, long, o])); }
    }
    await p.setViewportSize({ width: view.w, height: 844 });
    await p.click(row + ' .chg-mark'); await p.waitForFunction(() => /這一輪沒有交付檔/.test(document.querySelector('#peekBody').innerText)); assert.ok(fs.existsSync(P('claude-notes.md')), 'only off the list: the file stays');
    g = await groups(); assert.ok(!g['這次交付']); assert.ok(g['回覆提到的其他檔與資料夾'].includes('claude-notes.md'));
    await p.click('#peekBody details[data-k="named"] > summary'); // (the way back: a pin alone, the same size as the ✕ - asked 2026-12-30)
    const pin = await p.evaluate((q) => { const e = document.querySelector(q + ' .chg-mark'), r = e.getBoundingClientRect(), i = e.querySelector('svg.ico').getBoundingClientRect(); return { text: e.textContent, says: e.getAttribute('aria-label'), tip: e.title, w: r.width, h: r.height, off: Math.abs((i.left + i.right) / 2 - (r.left + r.right) / 2), beside: document.querySelector(q + ' .chg-more:not(.chg-mark)').getBoundingClientRect().height, bg: getComputedStyle(e).backgroundColor }; }, row);
    t.diagnostic(JSON.stringify(pin)); assert.strictEqual(pin.text, ''); assert.match(pin.says, /^算交付檔：.*claude-notes\.md$/); assert.match(pin.tip, /^算交付檔/); assert.ok(Math.abs(pin.w - btn.w) <= 1 && Math.abs(pin.h - btn.h) <= 1 && Math.abs(pin.h - pin.beside) <= 1 && pin.off <= 1, JSON.stringify([pin, btn])); assert.notStrictEqual(pin.bg, 'rgba(0, 0, 0, 0)');
    // (the same pin under a file it wrote on the way, beside 看檔案)
    {
      await p.click('#peekBody details[data-k="way"] > summary'); await p.click('#peekBody details[data-k="way"] .chg-row'); await p.waitForSelector('#peekBody details[data-k="way"] .chg-mark');
      const w = await p.evaluate(() => { const e = document.querySelector('#peekBody details[data-k="way"] .chg-mark'), r = e.getBoundingClientRect(), o = [...e.parentNode.querySelectorAll('button')].find((x) => x !== e).getBoundingClientRect(), i = e.querySelector('svg.ico').getBoundingClientRect(); return { w: r.width, h: r.height, other: o.height, gap: r.left - o.right, dy: Math.abs((r.top + r.bottom) / 2 - (o.top + o.bottom) / 2), off: Math.abs((i.left + i.right) / 2 - (r.left + r.right) / 2), says: e.getAttribute('aria-label') }; });
      t.diagnostic('way ' + JSON.stringify(w)); assert.ok(w.w >= (view.touch ? 44 : 34) && Math.abs(w.w - w.h) <= 1 && Math.abs(w.h - w.other) <= 1 && w.dy <= 1 && w.off <= 1 && w.gap >= 4, JSON.stringify(w)); assert.match(w.says, /^算交付檔：/);
    }
    await p.click(row + ' .chg-mark[aria-label^="算交付檔"]');
    await p.waitForFunction(() => /這次交付（1）/.test(document.querySelector('#peekBody').innerText));
    assert.strictEqual(await p.evaluate(() => document.querySelector('#peekBody details[data-k="named"]').open), true, 'what was open stays open');
    // the board asks while the page is open: neither the question nor the answer is seen for a moment, nor a turn at work
    const c = channels.create(PROJ, undefined, {}), sid = c.sessionId, doc = P('live-' + kind + view.w + '.docx'); reply = () => '好';   // (a conversation of its own)
    channels.send(sid, '先說一句', undefined, '', undefined, { yours: true }); await wait(100); await idle(c);
    await p.waitForFunction((x) => sessions.some((y) => y.sessionId === x), sid); await p.evaluate((x) => openChat(x), sid); await p.waitForFunction(() => /先說一句/.test((document.querySelector('#col') || {}).innerText || ''));
    await p.evaluate(() => { window.sawText = []; new MutationObserver(() => { const t = document.querySelector('#col') ? document.querySelector('#col').innerText : ''; if (/看板自動送出|看板問它|這些不是交付檔/.test(t)) window.sawText.push(t.slice(-200)); }).observe(document.body, { childList: true, subtree: true, characterData: true }); });
    reply = (t) => { if (D.isAsk(t)) return '這些不是交付檔'; mk(doc, 'x'); return '開著時做的 `' + doc + '`'; }; askWait = 1500;
    channels.send(sid, '開著頁面做', undefined, '', undefined, { yours: true }); assert.ok(await until(() => c.askTurn));
    await wait(700); assert.ok(c.askTurn); assert.strictEqual(await p.evaluate(() => liveStatus), 'idle'); assert.strictEqual(await p.evaluate(() => !!document.querySelector('#col .typing')), false);
    await idle(c); askWait = 0; await wait(4500);   // (the page reads the messages again twice after a turn, the last 4 s on)
    const end = await p.evaluate(() => ({ saw: window.sawText, talk: document.querySelector('#col').innerText })); assert.deepStrictEqual(end.saw, []); assert.match(end.talk, /開著時做的/); assert.match(end.talk, /開著頁面做/);
    assert.deepStrictEqual(errs, []);
  } finally { await b.close(); }
});

test('a file is asked about once also when that cannot be written down; one that was not asked after all may be (2026-12-28)', () => {
  const D = require('../lib/delivered'), f = path.join(HOME, 'x.docx'), k = new D.Kept(() => ({}), () => false);
  const was = k.asked('s', [f]); assert.deepStrictEqual([was, k.of('s').asked], [[], [D.keyOf(f)]]);
  k.unasked('s', was); assert.deepStrictEqual(k.of('s').asked, []);
  let v = {}; const w = new D.Kept(() => v, (x) => { v = x; }); w.unasked('s', w.asked('s', [f])); assert.deepStrictEqual(new D.Kept(() => v, () => {}).of('s').asked, []);
});
