'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/line.test.js - the LINE secretary (lib/line.js) with stand-ins for LINE,
// the board and the model
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const L = require('../lib/line');

const SECRET = 'ff'.repeat(16), ME = 'U' + 'a'.repeat(32), OTHER = 'U' + 'b'.repeat(32);
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(raw).digest('base64');
const ev = (text, o = {}) => ({ type: 'message', webhookEventId: o.id || crypto.randomUUID(), replyToken: 'rt-' + text, source: { type: 'user', userId: o.from || ME }, message: { type: 'text', id: 'm' + Math.random(), text } });
const body = (...events) => Buffer.from(JSON.stringify({ destination: 'x', events }));

function rig(answers, o = {}) {
  const sent = [], boardCalls = [], prompts = [], imagesAsked = [];
  const sessions = [
    { sessionId: 's1', title: 'Ebilling 費率表', cwd: 'C:\\work\\Ebilling', status: 'idle', owner: 'board', activeAt: 3000, lastUser: '看費率表', lastAssistant: '費率表有三處要改' },
    { sessionId: 's2', title: 'KMS 報告', cwd: 'C:\\work\\KMS', status: 'waiting', owner: 'board', activeAt: 2000 },
    { sessionId: 's3', title: '終端機那個', cwd: 'C:\\work\\T', status: 'busy', owner: 'terminal', activeAt: 1000 },
  ];
  const board = async (method, p, b) => {
    boardCalls.push(method + ' ' + p + (b ? ' ' + JSON.stringify(b) : ''));
    if (o.board) { const x = o.board(method, p, b, sessions); if (x) return x; }
    if (p === '/api/sessions') return { status: 200, json: { sessions } };
    if (method === 'STREAM') return { events: p.includes('s2') ? [{ type: 'permission', requestId: 'r9', tool: 'Bash', text: 'rm -rf build' }] : [] };
    if (p.startsWith('/api/messages')) return { status: 200, json: { items: [{ role: 'user', text: '改費率' }, { role: 'assistant', text: '改好了兩處，第三處要你決定' }] } };
    if (p === '/api/new') return { status: 200, json: { ok: true, sessionId: 'n1' } };
    return { status: 200, json: { ok: true } };
  };
  const ask = async (system, prompt, images) => { prompts.push(prompt); imagesAsked.push(images || []); const a = answers.shift(); return a === undefined ? { ok: false, error: 'no more' } : { ok: true, text: typeof a === 'string' ? a : JSON.stringify(a) }; };
  const line = async (p, b) => { sent.push({ p, b }); return { status: 200, json: {} }; };
  const stateFile = path.join(tmpDir('line-test-'), 'state.json');
  const imageDir = path.join(path.dirname(stateFile), 'imgs');
  const sec = new L.Secretary({ config: { secret: SECRET, token: 't', userId: ME }, board, ask, line, stateFile, imageDir, fetchImage: o.fetchImage, ackMs: 30 });
  const said = () => sent.filter((x) => /message\/(reply|push)/.test(x.p)).map((x) => x.b.messages.map((m) => m.text).join(''));
  return { sec, sent, said, boardCalls, prompts, imagesAsked, stateFile, imageDir, sessions };
}
const hook = async (r, raw, sig) => { const code = r.sec.hook(raw, sig === undefined ? sign(raw) : sig); await r.sec.queue; return code; };

test('what you have typed and not sent, standing in for a title in the list, is not told', async () => {
  const r = rig([{ reply: '好', action: null }]); r.sessions.push({ sessionId: 's9', title: '草稿：還沒送出的秘密', ownTitle: '', cwd: 'C:\\work\\X', status: 'idle', owner: 'board', activeAt: 9000 });
  await hook(r, body(ev('現在有什麼'))); assert.ok(r.prompts.length && !/還沒送出的秘密/.test(JSON.stringify(r.prompts)), JSON.stringify(r.prompts).slice(0, 400)); assert.match(JSON.stringify(r.prompts), /沒有標題/);
});
test('kept before 0.114.3, where what was typed and not sent can be anywhere for a title: only what has none of it is taken', async () => {
  const r = rig([]), f = path.join(path.dirname(r.stateFile), 'old.json'), at = Date.now() - 60000, job = (sid, title) => ({ sid, title, text: 'x', at, open: true, told: ['q'], said: '「' + title + '」回覆你：好', saidOf: '好' });
  const start = () => new L.Secretary({ config: { secret: SECRET, token: 't', userId: ME }, board: async () => ({ status: 200, json: { sessions: [] } }), ask: async () => ({}), line: async (p, b) => { r.sent.push({ p, b }); return { status: 200, json: {} }; }, stateFile: f, imageDir: r.imageDir });
  const old = { nums: { zz: 4 }, nextNum: 5, jobs: [job('zz', '草稿：秘密'), job('yy', '週報')], pending: { type: 'send', sid: 'zz', title: '草稿：秘密', say: '送給 「草稿：秘密」', at: Date.now() }, history: [{ who: 'you', text: '有一個叫 草稿：秘密 的', at }],
    news: [{ id: 1, text: '「暫存：秘密」做完了', at }], newsId: 1, askId: 1, asks: { 1: { type: 'send', say: '「草稿：秘密」' } } };
  fs.writeFileSync(f, JSON.stringify(old)); const s = start();
  assert.deepStrictEqual(s.state.jobs.map((j) => j.told), [[], []], 'what one still waits for is asked again');
  assert.ok(!/秘密/.test(JSON.stringify(s.state)), JSON.stringify(s.state)); assert.ok(!/秘密/.test(fs.readFileSync(f, 'utf8')), 'nor on the disk, at once');
  assert.deepStrictEqual([s.state.nums, s.state.nextNum, s.state.newsId, s.history(), s.state.pending], [{ zz: 4 }, 5, 1, [], null]);
  await s.follow(); const told = r.said().join('\n'); assert.match(told, /「新對話」這個對話/); assert.match(told, /「週報」/); assert.ok(!/秘密/.test(told));
  // from then on a title is what it is called: one you named so is kept, and what was said too
  s.watch('xx', '草稿：合約審閱', 'x'); s.remember('me', '嗨'); { const b = start(), n = b.state; assert.deepStrictEqual([n.jobs.map((j) => j.title).pop(), b.history().pop().text], ['草稿：合約審閱', '嗨']); }
  // an older board wrote in it since (it keeps what it does not know, and begins from nothing): gone through again, and what was handed out before it stays
  Object.assign(s.state, { askId: 9, asks: { 9: { type: 'stop', say: 'y' } }, pending: { type: 'stop', at: Date.now() } }); s.save(); old.images = [{ file: 'a.png', at }];
  fs.writeFileSync(f, JSON.stringify(Object.assign({}, old, JSON.parse(fs.readFileSync(f, 'utf8'))))); { const n = start().state; assert.ok(!/秘密/.test(JSON.stringify(n))); assert.deepStrictEqual([n.images.map((x) => x.file), n.asks, n.pending], [['a.png'], {}, null], 'its pictures are taken; no yes to what was asked before it'); assert.deepStrictEqual([n.jobs.map((j) => j.sid).sort(), n.askId, n.jobs.find((j) => j.sid === 'xx').title], [['xx', 'yy', 'zz'], 9, '草稿：合約審閱']); } assert.ok(!/秘密/.test(fs.readFileSync(f, 'utf8'))); assert.deepStrictEqual(fs.readdirSync(path.dirname(f)).filter((x) => /tmp$/.test(x)), []);
});
test('what was handed out before 0.114.3 with such words in it: its answer is found by it, and it is not told to the model', async () => {
  const f = path.join(tmpDir('line-hush-'), 's.json'), asked = [], sent = [];
  fs.writeFileSync(f, JSON.stringify({ jobs: [{ sid: 'a', title: '週報', text: '看一下 草稿：秘密 那個', at: Date.now() - 60000, open: true, told: [], ran: true }] }));
  const items = [{ role: 'user', text: '看一下 草稿：秘密 那個' }, { role: 'assistant', text: '看完了' }, { role: 'user', text: '還有一件' }];
  const s = new L.Secretary({ config: { secret: SECRET, token: 't', userId: ME }, board: async (m, p) => ({ status: 200, json: p === '/api/sessions' ? { sessions: [{ sessionId: 'a', title: '週報', status: 'idle' }] } : { items } }), ask: async (x, p) => { asked.push(p); return {}; }, line: async (p, b) => { sent.push(JSON.stringify(b)); return { status: 200, json: {} }; }, stateFile: f, imageDir: path.dirname(f) });
  await s.follow(); assert.match(sent.join(), /看完了/); assert.strictEqual(asked.length, 1); assert.ok(!/秘密/.test(asked[0]));
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
});
test('only a body signed with the channel secret, and only your messages', async () => {
  const r = rig([{ reply: '好', action: null }]);
  const raw = body(ev('嗨'));
  assert.strictEqual(await hook(r, raw, 'bad'), 401);
  assert.strictEqual(await hook(r, raw, ''), 401);
  assert.strictEqual(await hook(r, Buffer.from(raw.toString().replace('嗨', '哈')), sign(raw)), 401, 'a body changed after signing');
  assert.strictEqual(await hook(r, body(ev('你好', { from: OTHER }))), 200, 'someone else: answered 200, ignored');
  assert.strictEqual(r.prompts.length, 0);
  assert.strictEqual(await hook(r, raw), 200);
  assert.deepStrictEqual(r.said(), ['好']);
  // a redelivery of the same event is not answered twice
  await hook(r, raw); assert.strictEqual(r.said().length, 1);
  // what the model is given: the board's conversations, the waiting approval, the time
  assert.match(r.prompts[0], /#1 「Ebilling 費率表」 Ebilling 閒置 owner：board/);
  assert.match(r.prompts[0], /對話 #2 的請求 r9：Bash rm -rf build/);
  assert.match(r.prompts[0], /^現在時間：/);
  assert.ok(!r.boardCalls.some((c) => c.startsWith('STREAM') && c.includes('s3')), 'a terminal session has no board stream');
});

test('what you tell it to do is done at once, not asked about; said in the program\'s own words what was handed out', async () => {
  const r = rig([
    { reply: '我請 Ebilling 那個先列出要改的地方', action: { type: 'send', n: 1, text: '把費率表要改的地方列出來，先不要改' } },
    { reply: '好', action: { type: 'stop', n: 1 } },
    { reply: '換一件事', action: null },
  ]);
  await hook(r, body(ev('叫 ebilling 列出要改的')));
  assert.ok(r.boardCalls.includes('POST /api/send {"sessionId":"s1","text":"把費率表要改的地方列出來，先不要改","by":"line"}'));
  assert.strictEqual(r.said()[0], '我請 Ebilling 那個先列出要改的地方\n已交代「Ebilling 費率表」：把費率表要改的地方列出來，先不要改\n做完會告訴你。');
  assert.strictEqual(r.sec.state.pending, null, 'nothing waits for a yes');
  await hook(r, body(ev('停掉 ebilling')));
  assert.ok(r.boardCalls.includes('POST /api/stop {"sessionId":"s1"}'));
  // a yes with nothing waiting is just a message for the model; what was done is not done again
  await hook(r, body(ev('好')));
  assert.strictEqual(r.prompts.length, 3); assert.strictEqual(r.boardCalls.filter((c) => /^POST \/api\/(send|stop)/.test(c)).length, 2);
  // the history of the exchange is kept on disk for the next question
  assert.ok(r.sec.history().length >= 6 && fs.existsSync(path.join(path.dirname(r.stateFile), 'secretary-talk.jsonl')));
});

test('what cannot be done is said, not offered: a terminal session, an unknown folder, a question form; a new one says where it is', async () => {
  const r = rig([
    { reply: '', action: { type: 'send', n: 3, text: 'x' } },
    { reply: '', action: { type: 'new', folder: 'C:\\Windows', text: 'x' } },
    { reply: '', action: { type: 'answer', n: 2, requestId: 'nope', allow: true } },
    { reply: '開在 KMS', action: { type: 'new', folder: 'c:\\work\\kms', text: '整理 SIT 結果' } },
  ]);
  await hook(r, body(ev('a'))); await hook(r, body(ev('b'))); await hook(r, body(ev('c')));
  const s = r.said();
  assert.match(s[0], /開在終端機視窗，看板不能替它送訊息/);
  assert.match(s[1], /不在可以開對話的資料夾裡/);
  assert.match(s[2], /找不到那個等你核准的請求/);
  assert.strictEqual(r.sec.state.pending, null);
  await hook(r, body(ev('d')));
  assert.strictEqual(r.said()[3], '開在 KMS\n已在「KMS」開新對話交代：整理 SIT 結果\n做完會告訴你。');
  assert.ok(r.boardCalls.includes('POST /api/new {"cwd":"C:\\\\work\\\\KMS","by":"line"}'), 'the folder as the board has it');
});

test('approve a waiting request; read a conversation before answering', async () => {
  const r = rig([
    { reply: '', action: { type: 'answer', n: 2, requestId: 'r9', allow: true } },
    { reply: '', action: { type: 'read', n: 1 } },
    { reply: 'Ebilling 改好兩處，第三處等你決定', action: { type: 'read', n: 1 } },
  ]);
  await hook(r, body(ev('KMS 那個核准')));
  assert.match(r.said()[0], /核准（只核准這一次） 「KMS 報告」（KMS） 的請求：Bash rm -rf build/);
  await hook(r, body(ev('ok')));
  assert.ok(r.boardCalls.includes('POST /api/permission {"sessionId":"s2","requestId":"r9","allow":true}'));
  await hook(r, body(ev('ebilling 做到哪')));
  assert.match(r.prompts[r.prompts.length - 1], /Claude："改好了兩處，第三處要你決定"/);   // a quoted string: it cannot pass for the lines around it
  assert.strictEqual(r.said()[2], 'Ebilling 改好兩處，第三處等你決定', 'a second read is not followed');
});

test('a model that does not answer in JSON, or fails: still a reply', async () => {
  const r = rig(['就是一般的話']);
  await hook(r, body(ev('x')));
  await hook(r, body(ev('y')));
  assert.deepStrictEqual(r.said(), ['就是一般的話', '出錯了：小秘書想不出來：想不出來，稍後再試。'], 'the model runner\'s English error is not said to LINE');
});

test('the reply token while it is fresh, a push after; long answers split', async () => {
  const r = rig([{ reply: '字'.repeat(6000), action: null }]);
  let t = 0; r.sec.now = () => t;
  await hook(r, body(ev('x'))); r.sent.length = 0;   // (said short: the whole of it is what 詳細 gives - 2027-01-01)
  const raw = body(ev('詳細'));
  assert.strictEqual(r.sec.hook(raw, sign(raw)), 200);
  t = 60000; await r.sec.queue;   // answered a minute after: the reply token is too old
  const m = r.sent.filter((x) => /message\//.test(x.p));
  assert.deepStrictEqual([m[0].p, m[0].b.to, m[0].b.messages.length, m[0].b.messages[0].text.length], ['/v2/bot/message/push', ME, 2, 4900]);
});

test('the listener answers one path only, and is not started without its settings', async () => {
  assert.strictEqual(L.start({ config: { secret: '', token: 't', userId: ME } }), null);
  const r = rig([{ reply: '在', action: null }]);
  const s = L.start({ config: { secret: SECRET, token: 't', userId: ME }, secretary: r.sec, port: 0 });
  await new Promise((ok) => s.once('listening', ok));
  const port = s.address().port;
  const ask = (method, p, raw, headers = {}) => new Promise((ok) => { const q = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }); if (raw) q.write(raw); q.end(); });
  const raw = body(ev('在嗎'));
  assert.strictEqual(await ask('GET', '/line/webhook'), 404);
  assert.strictEqual(await ask('POST', '/api/sessions', raw, { 'x-line-signature': sign(raw) }), 404);
  assert.strictEqual(await ask('POST', '/line/webhook', raw, { 'x-line-signature': 'x' }), 401);
  assert.strictEqual(await ask('POST', '/line/webhook', raw, { 'x-line-signature': sign(raw) }), 200);
  await r.sec.queue; assert.deepStrictEqual(r.said(), ['在']);
  s.close();
});

test('a conversation keeps its number when the list order changes', async () => {
  const r = rig([{ reply: 'a', action: null }, { reply: '', action: { type: 'stop', n: 1 } }]);
  await hook(r, body(ev('x')));
  assert.match(r.prompts[0], /#1 「Ebilling/);
  // KMS is now the newest: listed first, still #2; Ebilling still #1
  const sessions = (await r.sec.board('GET', '/api/sessions')).json.sessions; sessions[1].activeAt = 9999;
  await hook(r, body(ev('停掉 #1')));
  assert.ok(r.prompts[1].indexOf('#2 「KMS') < r.prompts[1].indexOf('#1 「Ebilling'), 'KMS listed first');
  assert.match(r.said()[1], /已停止「Ebilling 費率表」/);
});

test('no user id yet: only the claim code, before it expires, binds its sender; then only that person is answered', async () => {
  const r = rig([{ reply: '在', action: null }]);
  const bound = [];
  r.sec.conf = { secret: SECRET, token: 't', userId: '', claimCode: '482913', claimUntil: Date.now() + 60000 };
  r.sec.claim = (u) => bound.push(u);
  await hook(r, body(ev('看板有什麼', { from: OTHER })));
  await hook(r, body(ev('111111', { from: OTHER })));
  assert.deepStrictEqual([bound, r.said(), r.prompts.length], [[], [], 0], 'nothing before the code');
  await hook(r, body(ev(' 482913 ', { from: ME })));
  assert.deepStrictEqual(bound, [ME]);
  assert.match(r.said()[0], /綁定好了/);
  await hook(r, body(ev('482913', { from: OTHER })));
  assert.deepStrictEqual(bound, [ME], 'the code works once');
  await hook(r, body(ev('在嗎', { from: ME })));
  assert.deepStrictEqual(r.said().slice(1), ['在']);
  // one message LINE delivered again counts once against the code
  const r4 = rig([]); r4.sec.conf = { secret: SECRET, token: 't', userId: '', claimCode: '555000', claimUntil: Date.now() + 60000 }; r4.sec.claim = () => {};
  for (let i = 0; i < L.CLAIM_TRIES + 2; i++) await hook(r4, body(ev('hello', { id: 'same-event' })));
  assert.strictEqual(r4.sec.misses.n, 1, 'a redelivery is not another try');
  // guessing: after CLAIM_TRIES wrong messages the code is dead, even the right one binds no one; a new code is open again
  const r3 = rig([]); const b3 = [];
  r3.sec.conf = { secret: SECRET, token: 't', userId: '', claimCode: '482913', claimUntil: Date.now() + 60000 }; r3.sec.claim = (u) => b3.push(u);
  for (let i = 0; i < L.CLAIM_TRIES; i++) await hook(r3, body(ev(String(100000 + i), { from: OTHER })));
  await hook(r3, body(ev('482913')));
  assert.deepStrictEqual([b3, r3.said()], [[], []], 'the code is dead after ' + L.CLAIM_TRIES + ' wrong tries');
  r3.sec.conf.claimCode = '771100';
  await hook(r3, body(ev('771100')));
  assert.deepStrictEqual(b3, [ME], 'a new code is open again');
  // an expired code binds no one
  const r2 = rig([]); const b2 = [];
  r2.sec.conf = { secret: SECRET, token: 't', userId: '', claimCode: '482913', claimUntil: Date.now() - 1 }; r2.sec.claim = (u) => b2.push(u);
  await hook(r2, body(ev('482913')));
  assert.deepStrictEqual([b2, r2.said()], [[], []]);
});

test('claimFor writes the user id into line.json and removes the code, keeping the rest', () => {
  const f = path.join(tmpDir('line-claim-'), 'line.json');
  fs.writeFileSync(f, JSON.stringify({ channelSecret: 's', channelToken: 't', claimCode: '1', claimUntil: 9 }));
  L.claimFor(f, ME);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { channelSecret: 's', channelToken: 't', userId: ME });
  assert.strictEqual(L.loadConfig({ conf: f, goal2Conf: path.join(path.dirname(f), 'none.json') }).userId, ME);
});

test("goal2's LINE settings are found beside it in the monorepo and in the plugin cache, newest version first", () => {
  const root = tmpDir('line-goal2-');
  const rel = path.join('skills', 'delaylocal', 'notify-line.config.json');
  // installed: <market>/session-board/0.12.0/lib beside <market>/goal2/<versions>
  const here = path.join(root, 'market', 'session-board', '0.12.0', 'lib');
  for (const v of ['0.5.0', '0.10.0', 'tmp']) { fs.mkdirSync(path.join(root, 'market', 'goal2', v, 'skills', 'delaylocal'), { recursive: true }); }
  const list = L.goal2Confs(here);
  assert.deepStrictEqual(list, [path.join(root, 'market', 'session-board', 'goal2', rel), path.join(root, 'market', 'goal2', '0.10.0', rel), path.join(root, 'market', 'goal2', '0.5.0', rel)]);
  // the monorepo: plugins/session-board/lib beside plugins/goal2
  assert.strictEqual(L.goal2Confs(path.join(root, 'plugins', 'session-board', 'lib'))[0], path.join(root, 'plugins', 'goal2', rel));
});

test('a claim code made after it started is read again, without restarting it', async () => {
  const r = rig([]); const bound = [];
  r.sec.conf = { secret: SECRET, token: 't', userId: '' };
  let onDisk = { secret: SECRET, token: 't', userId: '' };
  r.sec.reload = () => Object.assign({}, onDisk); r.sec.claim = (u) => bound.push(u);
  await hook(r, body(ev('123456')));
  assert.deepStrictEqual(bound, []);
  onDisk = { secret: SECRET, token: 't', userId: '', claimCode: '123456', claimUntil: Date.now() + 60000 };
  await hook(r, body(ev('123456')));
  assert.deepStrictEqual(bound, [ME]);
  // settings with another secret are not taken up mid-way
  const r2 = rig([]); r2.sec.conf = { secret: SECRET, token: 't', userId: '' };
  r2.sec.reload = () => ({ secret: 'other', token: 't', userId: OTHER });
  await hook(r2, body(ev('hi', { from: OTHER })));
  assert.strictEqual(r2.sec.conf.userId, '');
});

// ── pictures (asked 2026-11-20: it looks at them, and hands them on to a conversation) ──
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const pic = (o = {}) => ({ type: 'message', webhookEventId: o.id || crypto.randomUUID(), replyToken: 'rt-img', source: { type: 'user', userId: o.from || ME }, message: Object.assign({ type: 'image', id: o.mid || ('i' + Math.floor(Math.random() * 1e9)) }, o.message || {}) });
const fetchOk = (calls = []) => async (id) => { calls.push(id); return { status: 200, buf: PNG, mime: 'image/png' }; };
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test('a picture: downloaded and kept, "got it" said once after several, and shown to the model with what you say next', async () => {
  const calls = [];
  const r = rig([{ reply: '這是錯誤畫面：缺少權限', action: null }], { fetchImage: fetchOk(calls) });
  await hook(r, body(pic({ mid: '111' }))); await hook(r, body(pic({ mid: '222' })));
  await settle(); await r.sec.queue;
  assert.deepStrictEqual(calls, ['111', '222']);
  assert.deepStrictEqual(fs.readdirSync(r.imageDir).sort(), ['111.png', '222.png']);
  assert.deepStrictEqual(r.said(), ['收到圖片（最近 2 張）。要我看圖說明，還是轉給哪個對話？直接打字跟我說。'], 'one "got them" for both');
  assert.strictEqual(r.prompts.length, 0, 'a picture alone does not ask the model');
  await hook(r, body(ev('這是什麼錯誤')));
  assert.strictEqual(r.imagesAsked[0].length, 2);
  assert.deepStrictEqual(r.imagesAsked[0][0], { mime: 'image/png', data: PNG.toString('base64') });
  assert.match(r.prompts[0], /他最近傳了 2 張圖，附在這則訊息裡（依序是圖1、圖2）/);
  assert.strictEqual(r.said()[1], '這是錯誤畫面：缺少權限');
  // a text with no picture lately: none given
  const r2 = rig([{ reply: 'ok', action: null }]); await hook(r2, body(ev('嗨')));
  assert.deepStrictEqual(r2.imagesAsked[0], []);
  assert.ok(!/張圖/.test(r2.prompts[0]));
});

test('a picture and words sent together: the answer says it, no separate "got it"', async () => {
  const r = rig([{ reply: '看到了', action: null }], { fetchImage: fetchOk() });
  await hook(r, body(pic(), ev('幫我看這張')));
  await settle(); await r.sec.queue;
  assert.deepStrictEqual(r.said(), ['看到了']);
  assert.strictEqual(r.imagesAsked[0].length, 1);
});

test('pictures handed on to a conversation, and then not handed again', async () => {
  const r = rig([{ reply: '我把截圖交給 #1', action: { type: 'send', n: 1, text: '看這張截圖，修掉錯誤', images: true } }], { fetchImage: fetchOk() });
  await hook(r, body(pic(), ev('這張給 #1 看')));
  await settle();
  const s = r.boardCalls.find((c) => c.startsWith('POST /api/send'));
  const b = JSON.parse(s.slice('POST /api/send '.length));
  assert.deepStrictEqual(b, { sessionId: 's1', text: '看這張截圖，修掉錯誤', by: 'line', images: [{ mime: 'image/png', data: PNG.toString('base64') }] });
  assert.strictEqual(r.said()[0], '我把截圖交給 #1\n已交代「Ebilling 費率表」（含 1 張圖）：看這張截圖，修掉錯誤\n做完會告訴你。');
  assert.deepStrictEqual(r.sec.state.images, [], 'handed on: not handed again');
  // a new conversation with the pictures too
  const r2 = rig([{ reply: '開新的', action: { type: 'new', folder: 'C:\\work\\KMS', text: '照圖改', images: true } }], { fetchImage: fetchOk() });
  await hook(r2, body(pic(), ev('開個新的照圖改'))); await settle();
  const s2 = r2.boardCalls.find((c) => c.startsWith('POST /api/send'));
  assert.strictEqual(JSON.parse(s2.slice('POST /api/send '.length)).images.length, 1);
  assert.strictEqual(r2.said()[0], '開新的\n已在「KMS」開新對話交代（含 1 張圖）：照圖改\n做完會告訴你。');
});

test('pictures: none to hand on, too old, gone by then - said, nothing sent without them', async () => {
  const r = rig([{ reply: '轉過去', action: { type: 'send', n: 1, text: 'x', images: true } }]);
  await hook(r, body(ev('把圖給 #1')));
  assert.match(r.said()[0], /沒辦法做：要附的圖已經過了 30 分鐘或不在了/);
  // older than IMAGE_MS: not shown to the model any more
  let t = 1e12;
  const r2 = rig([{ reply: 'a', action: null }], { fetchImage: fetchOk() }); r2.sec.now = () => t;
  await hook(r2, body(pic())); await settle();
  t += L.IMAGE_MS + 1;
  await hook(r2, body(ev('剛剛那張呢')));
  assert.deepStrictEqual(r2.imagesAsked[0], []);
  // the file gone meanwhile: not sent
  const r3 = rig([{ reply: 'b', action: { type: 'send', n: 1, text: 'y', images: true } }], { fetchImage: fetchOk() });
  const ask3 = r3.sec.ask; r3.sec.ask = async (...a) => { for (const f of fs.readdirSync(r3.imageDir)) fs.unlinkSync(path.join(r3.imageDir, f)); return ask3(...a); };
  await hook(r3, body(pic(), ev('給 #1'))); await settle();
  assert.match(r3.said()[0], /沒辦法做：要附的圖已經過了 30 分鐘或不在了/);
  assert.ok(!r3.boardCalls.some((c) => c.startsWith('POST /api/send')));
});

test('a picture that cannot be taken, and the kinds it does not read, are said so', async () => {
  const r = rig([], { fetchImage: async () => ({ status: 404 }) });
  await hook(r, body(pic()));
  assert.deepStrictEqual(r.said(), ['圖片沒收到：從 LINE 下載失敗（404），再傳一次試試。']);
  const r2 = rig([], { fetchImage: async () => ({ status: 200, buf: Buffer.from('x'), mime: 'image/tiff' }) });
  await hook(r2, body(pic()));
  assert.match(r2.said()[0], /格式不支援（image\/tiff）/);
  const r3 = rig([], { fetchImage: async () => ({ status: 200, buf: Buffer.alloc(5 * 1024 * 1024 + 1), mime: 'image/jpeg' }) });
  await hook(r3, body(pic()));
  assert.match(r3.said()[0], /超過 5 MB/);
  const r4 = rig([], { fetchImage: fetchOk() });
  await hook(r4, body(pic({ message: { contentProvider: { type: 'external', originalContentUrl: 'https://x/y.jpg' } } })));
  assert.match(r4.said()[0], /放在別的網站上/);
  const r5 = rig([]);
  await hook(r5, body(Object.assign(pic(), { message: { type: 'sticker', id: 's1' } })));
  assert.deepStrictEqual(r5.said(), ['我現在只看得懂文字和圖片（收到的是貼圖）。']);
  // someone else's picture: not downloaded
  const calls = []; const r6 = rig([], { fetchImage: fetchOk(calls) });
  await hook(r6, body(pic({ from: OTHER }))); await settle();
  assert.deepStrictEqual([calls, r6.said()], [[], []]);
});

test('pictures: old files go even with no new one, too big is said so, several are one line, only those handed on are cleared', async () => {
  // a picture file older than a day goes when it starts (and every hour after); a fresh one and other files stay
  const r = rig([]);
  fs.mkdirSync(r.imageDir, { recursive: true });
  const old = path.join(r.imageDir, 'old1.jpg'), fresh = path.join(r.imageDir, 'new1.png'), other = path.join(r.imageDir, 'notes.txt');
  for (const f of [old, fresh, other]) fs.writeFileSync(f, 'x');
  const day = Date.now() / 1000 - 25 * 3600; fs.utimesSync(old, day, day); fs.utimesSync(other, day, day);
  new L.Secretary({ config: { secret: SECRET, token: 't', userId: ME }, stateFile: r.stateFile, imageDir: r.imageDir });
  assert.deepStrictEqual(fs.readdirSync(r.imageDir).sort(), ['new1.png', 'notes.txt']);
  // cut off while downloading (over 5 MB): said as too big, not "try again"
  const r2 = rig([], { fetchImage: async () => ({ status: 413 }) });
  await hook(r2, body(pic()));
  assert.deepStrictEqual(r2.said(), ['圖片沒收到：超過 5 MB。']);
  // three pictures in a row: one line in what is remembered
  const r3 = rig([], { fetchImage: fetchOk() });
  await hook(r3, body(pic(), pic(), pic())); await settle();
  assert.deepStrictEqual(r3.sec.history().map((x) => x.text), ['（傳了 3 張圖）']);
  // a picture sent after the plan, before the yes: it stays when the others are handed on
  const r4 = rig([{ reply: '轉', action: { type: 'send', n: 1, text: '看圖', images: true } }], { fetchImage: fetchOk() });
  await hook(r4, body(pic({ mid: 'a1' }), ev('給 #1'))); await settle();
  await hook(r4, body(pic({ mid: 'b2' }))); await settle();
  await hook(r4, body(ev('好')));
  const sentImgs = JSON.parse(r4.boardCalls.find((c) => c.startsWith('POST /api/send')).slice('POST /api/send '.length)).images;
  assert.strictEqual(sentImgs.length, 1, 'what you said yes to: the one picture of the plan');
  assert.deepStrictEqual(r4.sec.state.images.map((x) => path.basename(x.file)), ['b2.png']);
});

test('the model is asked with the pictures as a stream-json message, plain text without', async () => {
  const runs = [];
  const { EventEmitter } = require('events');
  const fake = (bin, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    p.stdin = { on() {}, end(d) {
      runs.push({ args, input: String(d) });
      const withImgs = args.includes('--input-format');
      setImmediate(() => { p.stdout.emit('data', withImgs ? '{"type":"system"}\n{"type":"result","is_error":false,"result":"看到一張圖"}\n' : '{"is_error":false,"result":"純文字"}'); p.emit('close', 0); });
    } };
    return p;
  };
  const ask = L._claudeAsk({ spawn: fake });
  assert.deepStrictEqual(await ask('SYS', '問題'), { ok: true, text: '純文字' });
  assert.ok(!runs[0].args.includes('--input-format') && runs[0].input === '問題');
  assert.deepStrictEqual(await ask('SYS', '這是什麼', [{ mime: 'image/png', data: 'QUJD' }]), { ok: true, text: '看到一張圖' });
  const a = runs[1].args;
  assert.strictEqual(a[a.indexOf('--input-format') + 1], 'stream-json');
  assert.strictEqual(a[a.indexOf('--tools') + 1], '');
  assert.strictEqual(a[a.indexOf('--setting-sources') + 1], '');
  assert.deepStrictEqual(JSON.parse(runs[1].input), { type: 'user', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }, { type: 'text', text: '這是什麼' }] } });
});

test('what is handed out is told when it is done: waiting (a no refuses), finished, gone, still going', async () => {
  const st = { events: [] };
  const r = rig([{ reply: '我開一個去找', action: { type: 'new', folder: 'C:\\work', why: '跨專案的搜尋', text: '找星河卡簡報' } }, '找到了：C:\\x\\a.pptx（11/13）'], { board: (m, p) => {
    if (p === '/api/config') return { status: 200, json: { config: { pickerStartDir: 'C:\\work' } } };
    if (m === 'STREAM' && p.includes('n1')) return { events: st.events };
    if (p.startsWith('/api/messages') && p.includes('n1')) return { status: 200, json: { items: [{ role: 'user', text: '找' }, { role: 'assistant', text: '在 C:\\x\\a.pptx' }] } };
    return null;
  } });
  const now = { t: Date.now() }; r.sec.now = () => now.t;
  await hook(r, body(ev('幫我找星河卡的簡報')));
  assert.match(r.prompts[0], /可以開對話的資料夾：\n・C:\\work（工作區根目錄）\n・C:\\work\\Ebilling 做過：Ebilling 費率表/);
  assert.match(r.said()[0], /已在「work」開新對話交代：找星河卡簡報\n做完會告訴你/);
  assert.ok(r.boardCalls.includes('POST /api/new {"cwd":"C:\\\\work","by":"line"}'));
  const s = { sessionId: 'n1', title: '找星河卡簡報', cwd: 'C:\\work', status: 'busy', owner: 'board', programHidden: true, secretary: true }; r.sessions.push(s);
  await r.sec.follow(); r.said = ((f) => () => [''].concat(f()))(r.said); assert.strictEqual(r.said().length, 2, 'working: nothing to say');
  now.t += 46 * 60000; await r.sec.follow(); await r.sec.follow(); assert.match(r.said()[2], /還在做，已經 46 分鐘/); assert.strictEqual(r.said().length, 3, 'said once');
  s.status = 'waiting'; st.events = [{ type: 'permission', requestId: 'q1', tool: 'Bash', text: 'del x' }];
  await r.sec.follow(); await r.sec.follow(); assert.match(r.said()[3], /在等你核准：\nBash del x/); assert.strictEqual(r.said().length, 4);
  await hook(r, body(ev('不要'))); assert.ok(r.boardCalls.includes('POST /api/permission {"sessionId":"n1","requestId":"q1","allow":false}'), 'no refuses it: it is not left waiting');
  s.status = 'idle'; st.events = []; await r.sec.follow();
  assert.strictEqual(r.said()[5], '「找星河卡簡報」回覆你：\n找到了：C:\\x\\a.pptx（11/13）\n（回「詳細」看全文）');
  await r.sec.follow(); assert.strictEqual(r.said().length, 6, 'told once');
  // you went on in it yourself: what came of the words handed out, not of yours; said before it answered: what came after
  const it = (role, text) => ({ role, text }), rep = (...l) => r.sec.replyTo(l, '找星河卡的簡報').filter((i) => i.role === 'assistant').map((i) => i.text);
  assert.deepStrictEqual(rep(it('user', '早的'), it('assistant', '早的答'), it('user', '找星河卡 的簡報'), it('assistant', '找到了'), it('user', '我自己說的'), it('assistant', '別的')), ['找到了']);
  assert.deepStrictEqual(rep(it('user', '找星河卡的簡報'), it('user', '快點'), it('assistant', '找到了')), ['找到了']);
  assert.deepStrictEqual(rep(it('user', '找星河卡的簡報'), it('assistant', '我先找找看'), Object.assign(it('user', '順便看月光卡'), { mid: true }), it('assistant', '找到了')), ['我先找找看', '找到了'], 'added while it worked: the same turn');
  assert.deepStrictEqual(r.sec.replyTo([it('user', '繼續'), it('assistant', '做完'), it('user', '好，繼續寫測試'), it('assistant', '測試寫完')], '繼續').map((i) => i.text), ['做完'], 'short words: only as they are');
  assert.deepStrictEqual([rep(it('user', '別的'), it('assistant', '答')), rep(it('assistant', '答'))], [['答'], ['答']]);
  // taken off the board before it was done; the model silent: its own words
  r.sec.watch('gone', '另一件', 'x'); now.t += 40000; await r.sec.follow(); assert.match(r.said()[6], /另一件」這個對話被結束或關掉了/);
  r.sec.watch('n1', '再問', 'x'); now.t += 40000; await r.sec.follow(); assert.match(r.said()[7], /回覆你：\n在 C:\\x\\a\.pptx/);
});

test('several things handed to one conversation: each answer comes back; three days: said before it is let go', async () => {
  const items = [], r = rig(['一好了', '二好了', '三好了'], { board: (m, p) => (p.startsWith('/api/messages') && p.includes('n1') ? { status: 200, json: { items, waiting } } : null) }), now = { t: Date.now() }; let waiting = []; r.sec.now = () => now.t;
  const s = { sessionId: 'n1', title: '報表', cwd: 'C:\\w', status: 'busy', owner: 'board' }; r.sessions.push(s);
  r.sec.watch('n1', '報表', '做第一件事'); r.sec.watch('n1', '報表', '做第二件事'); r.sec.watch('n1', '報表', '做第二件事'); await r.sec.follow();
  // the first done, the second still in its queue: only the first is told
  items.push({ role: 'user', text: '做第一件事' }, { role: 'assistant', text: '第一件做完' }); waiting = [{ text: '做第二件事', at: 1 }]; s.status = 'idle'; await r.sec.follow();
  assert.deepStrictEqual(r.said(), ['「報表」回覆你：\n一好了\n（回「詳細」看全文）']);
  waiting = []; s.status = 'busy'; await r.sec.follow(); items.push({ role: 'user', text: '做第二件事' }, { role: 'assistant', text: '第二件做完' }); s.status = 'idle'; await r.sec.follow(); await r.sec.follow();
  assert.strictEqual(r.said().length, 2); assert.match(r.said()[1], /二好了/);
  // both taken in one turn: told once
  r.sec.watch('n1', '報表', '做第三件事'); r.sec.watch('n1', '報表', '做第四件事'); s.status = 'busy'; await r.sec.follow();
  items.push({ role: 'user', text: '做第三件事' }, { role: 'user', text: '做第四件事', mid: true }, { role: 'assistant', text: '三四都做完' }); s.status = 'idle'; await r.sec.follow(); await r.sec.follow(); assert.strictEqual(r.said().length, 3); assert.ok(!r.sec.state.jobs.some((j) => j.open));
  // the same words as an answer, in two turns: two answers
  r.sec.watch('n1', '報表', '做第五件事'); r.sec.watch('n1', '報表', '做第六件事'); s.status = 'busy'; await r.sec.follow(); const k0 = r.said().length;
  items.push({ role: 'user', text: '做第五件事' }, { role: 'assistant', text: '完成', id: 'e5' }, { role: 'user', text: '做第六件事' }, { role: 'assistant', text: '完成', id: 'e6' }); s.status = 'idle'; await r.sec.follow(); assert.strictEqual(r.said().length, k0 + 2); r.said().splice(k0);
  // stopped with it in the queue: it never got there, and that is said; one of the same words left from before is not it
  const long = '做第七件事'; r.sec.watch('n1', '報表', long); now.t += 30000; waiting = [{ text: require('../lib/secmark').put(long), at: now.t - 30000, unsent: true }]; await r.sec.follow(); await r.sec.follow();
  const un = r.said().slice(k0 + 2); assert.strictEqual(un.length, 1); assert.match(un[0], /「報表」沒有收到這件：做第七件事\n.*再送一次就跟我說/);
  r.sec.watch('n1', '報表', '做第八件事'); now.t += 30000; waiting = [{ text: '做第八件事', at: now.t - 7200000, unsent: true }]; items.push({ role: 'user', text: '做第八件事' }, { role: 'assistant', text: '八好了', id: 'e8' }); await r.sec.follow(); assert.match(r.said().pop(), /八好了/); waiting = [];
  // answered, LINE not taking it for three days: the answer then, not 「還沒等到」
  const real = r.sec.line; r.sec.line = async () => ({ status: 429, json: {} }); r.sec.watch('n1', '報表', '做第九件事'); now.t += 30000; items.push({ role: 'user', text: '做第九件事' }, { role: 'assistant', text: '九好了', id: 'e9' }); await r.sec.follow();
  now.t += 3 * 86400000 + 1; r.sec.line = real; await r.sec.follow(); assert.strictEqual(r.said().pop(), '「報表」回覆你：\n九好了');
  // not written down (the disk): looked after all the same
  const save = r.sec.save; r.sec.save = () => false; r.sec.watch('n1', '報表', '沒存到'); r.sec.save = save; assert.ok(r.sec.state.jobs.some((j) => j.open && j.text === '沒存到')); const said0 = r.said().length; r.sec.state.jobs = [];
  // more than it keeps of what is done: what is not told yet is all there
  for (let i = 0; i < 30; i++) r.sec.watch('x' + i, 't', 'x'); assert.strictEqual(r.sec.state.jobs.filter((j) => j.open).length, 30); r.sec.state.jobs = [];
  s.status = 'busy'; r.sec.watch('n1', '報表', '很久的事'); now.t += 3 * 86400000 + 1; await r.sec.follow(); await r.sec.follow(); assert.strictEqual(r.said().length, said0 + 1); assert.match(r.said()[said0], /「報表」交代三天了，還沒等到它做完，我先不盯了/);
});

test('each thing handed out is its own: alike at the start, both failed, answered while the next one runs, closed', async () => {
  let items = [], waiting = []; const r = rig([], { board: (m, p) => (p.startsWith('/api/messages') ? { status: 200, json: { items, waiting } } : null) }), now = { t: Date.now() }; r.sec.now = () => now.t; r.sec.ask = async () => ({ ok: false });
  const s = { sessionId: 'n1', title: '報表', cwd: 'C:\\w', status: 'idle', owner: 'board' }, u = (text) => ({ role: 'user', text }), a = (text, id) => ({ role: 'assistant', text, id }), from = (n) => r.said().slice(n); r.sessions.push(s);
  // the same first 200 characters; and the second, never taken in, begins with all of the first
  const long = '同樣的開頭'.repeat(50); r.sec.watch('n1', '報表', long + '甲'); r.sec.watch('n1', '報表', long + '乙'); assert.strictEqual(r.sec.state.jobs.length, 2); now.t += 30000;
  items = [u(long + '甲'), a('甲好了', '1'), u(long + '乙'), a('乙好了', '2')]; await r.sec.follow(); assert.deepStrictEqual(r.said().map((x) => /(.)好了/.exec(x)[1]), ['甲', '乙']);
  let n = r.said().length; r.sec.watch('n1', '報表', '更新數字'); r.sec.watch('n1', '報表', '更新數字和圖表'); now.t += 30000; items = [u('更新數字'), a('數字好了', '3')]; waiting = [{ text: '更新數字和圖表', at: now.t - 30000, unsent: true }]; await r.sec.follow();
  assert.match(from(n)[0], /數字好了/); assert.match(from(n)[1], /沒有收到這件：更新數字和圖表/); assert.strictEqual(from(n).length, 2); waiting = [];
  // both failed with no answer: each is said
  n = r.said().length; r.sec.watch('n1', '報表', '丙事'); r.sec.watch('n1', '報表', '丁事'); now.t += 30000; items = [u('丙事'), { role: 'error', text: 'x' }, u('丁事'), { role: 'error', text: 'y' }]; await r.sec.follow(); assert.strictEqual(from(n).filter((x) => /沒有留下回覆/.test(x)).length, 2);
  // answered, LINE down; the next one runs: the answer goes as soon as LINE is back
  n = r.said().length; const real = r.sec.line; r.sec.line = async () => ({ status: 429, json: {} }); r.sec.watch('n1', '報表', '戊事'); now.t += 30000; items = [u('戊事'), a('戊好了', '5')]; await r.sec.follow();
  r.sec.line = real; now.t += 6 * 60000; s.status = 'busy'; r.sec.watch('n1', '報表', '己事'); await r.sec.follow(); assert.match(from(n)[0], /戊好了/); assert.strictEqual(from(n).length, 1);
  // the board off for four days: what was done meanwhile is told, not let go of
  n = r.said().length; s.status = 'idle'; items = [u('己事'), a('己好了', '6')]; now.t += 4 * 86400000; await r.sec.follow(); assert.match(from(n)[0], /己好了/); assert.strictEqual(from(n).length, 1);
  // words apart by a space only are two; answered while the next one runs already: told then
  n = r.said().length; r.sec.watch('n1', '報表', '搜尋 foo bar'); r.sec.watch('n1', '報表', '搜尋 foobar'); assert.strictEqual(r.sec.state.jobs.filter((j) => j.open).length, 2); now.t += 30000; s.status = 'busy'; items = [u('搜尋 foo bar'), a('甲找到了', 'f1'), u('搜尋 foobar')]; await r.sec.follow(); assert.match(from(n)[0], /甲找到了/); assert.strictEqual(from(n).length, 1);
  items.push(a('乙找到了', 'f2')); s.status = 'idle'; await r.sec.follow(); assert.match(from(n)[1], /乙找到了/);
  // much done since: on the page before; not there at all, by when: it did not get there - never another's answer for it
  n = r.said().length; r.sec.watch('n1', '報表', '很前面的事'); now.t += 30000; const b1 = r.sec.board, page = (json) => ({ status: 200, json });
  r.sec.board = async (m, p, x) => (!p.startsWith('/api/messages') ? b1(m, p, x) : /before=50/.test(p) ? page({ items: [u('很前面的事'), a('前面好了', 'p1')], more: false, from: 0 }) : page({ items: [u('你自己說的'), a('別的', 'p2')], more: true, from: 50 })); await r.sec.follow(); assert.match(from(n)[0], /前面好了/);
  r.sec.watch('n1', '報表', '沒到的事'); now.t += 30000; r.sec.board = async (m, p, x) => (p.startsWith('/api/messages') ? page({ items: [Object.assign(u('早先的'), { ts: now.t - 7200000 }), a('早先的答', 'p3')] }) : b1(m, p, x)); await r.sec.follow(); assert.strictEqual(from(n).length, 1); now.t += 11 * 60000; await r.sec.follow(); assert.match(from(n)[1], /沒有收到這件：沒到的事/); r.sec.board = b1;
  // answered, and you went on in it yourself - at work, or waiting for you: told then, not when it is done
  for (const st of ['busy', 'waiting']) { n = r.said().length; r.sec.watch('n1', '報表', '你插手前的事' + st); now.t += 30000; s.status = st; items = [u('你插手前的事' + st), a('先答完了' + st, 'w' + st), u('我自己打的')]; await r.sec.follow(); assert.strictEqual(from(n).length, 1); assert.match(from(n)[0], /先答完了/); } s.status = 'idle';
  // the same words as two hours ago, not written down yet: the old answer is not this one's, at work, waiting or at rest
  for (const st of ['busy', 'waiting', 'idle']) { n = r.said().length; r.sec.watch('n1', '報表', '繼續'); now.t += 30000; s.status = st; const old = now.t - 7200000; items = [Object.assign(u('繼續'), { ts: old }), Object.assign(a('兩小時前的答', 'o' + st), { ts: old + 1 }), Object.assign(u('別的'), { ts: old + 2 }), Object.assign(a('別的答', 'oo' + st), { ts: old + 3 })];
    await r.sec.follow(); assert.strictEqual(from(n).length, 0, st); s.status = 'idle'; items.push(Object.assign(u('繼續'), { ts: now.t }), Object.assign(a('這次的答', 'x' + st), { ts: now.t + 1 })); await r.sec.follow(); assert.match(from(n)[0], /這次的答/); assert.strictEqual(from(n).length, 1); }
  // nothing in it yet: waited for, not taken as no answer
  n = r.said().length; r.sec.watch('n1', '報表', '剛開的'); now.t += 30000; items = []; await r.sec.follow(); assert.strictEqual(from(n).length, 0); items = [u('剛開的'), a('開好了', 'n1')]; await r.sec.follow(); assert.match(from(n)[0], /開好了/);
  // a command not written down at all (/rename): what it printed, never the answer to what you asked next; nothing printed: said so
  for (const st of ['busy', 'idle']) { n = r.said().length; r.sec.watch('n1', '報表', '/rename 月報' + st); now.t += 30000; s.status = st; items = [Object.assign(u('早先的'), { ts: now.t - 7200000 }), a('早先的答', 'rp'), Object.assign({ id: 'ro' + st, role: 'cmdout', text: 'Session renamed to: 月報' + st }, { ts: now.t - 29000 }), Object.assign(u('我自己問的'), { ts: now.t - 20000 }), a('給你的答', 'rq' + st)]; await r.sec.follow(); assert.match(from(n)[0], new RegExp('renamed to: 月報' + st)); assert.strictEqual(from(n).length, 1); } s.status = 'idle';
  n = r.said().length; r.sec.watch('n1', '報表', '/rename 季報'); now.t += 30000; items = [Object.assign(u('早先的'), { ts: now.t - 7200000 }), a('早先的答', 'rp'), Object.assign(u('/model opus'), { ts: now.t - 25000 }), Object.assign({ id: 'rm', role: 'cmdout', text: '換了模型' }, { ts: now.t - 25000 }), Object.assign(u('我自己問的'), { ts: now.t - 20000 }), a('給你的答', 'rz')]; await r.sec.follow(); assert.strictEqual(from(n).length, 0); now.t += 11 * 60000; await r.sec.follow(); assert.match(from(n)[0], /那個指令沒有留下回覆：\/rename 季報/); assert.strictEqual(from(n).length, 1);
  // two of them, read in one look, right after what another command printed: each has its own
  n = r.said().length; const o = (id, text, ms) => ({ id, role: 'cmdout', text, ts: now.t - ms }); r.sec.watch('n1', '報表', '/rename 甲名初稿'); now.t += 1000; r.sec.watch('n1', '報表', '/rename 甲名…'); now.t += 30000;
  items = [Object.assign(u('/model opus'), { ts: now.t - 7200000 }), o('m0', '換了模型', 7200000), o('ra', 'Session renamed to: 甲名初稿', 30500), o('rb', 'Session renamed to: 甲名…', 29500)]; await r.sec.follow(); assert.strictEqual(from(n).length, 2); assert.match(from(n)[0], /甲名初稿/); assert.match(from(n)[1], /甲名…/);
  // a long name, and none given (it names itself)
  for (const [say, to] of [['/rename ' + '長'.repeat(300), '長'.repeat(300)], ['/rename', 'auto-name']]) { n = r.said().length; r.sec.watch('n1', '報表', say); now.t += 30000; items = [o('rl' + to.length, 'Session renamed to: ' + to, 29000)]; await r.sec.follow(); assert.strictEqual(from(n).length, 1); assert.match(from(n)[0], /renamed to/); }
  // one command twice, each with words of its own, written down by its full name: each its own answer
  n = r.said().length; r.sec.watch('n1', '報表', '/pack 一'); now.t += 1000; r.sec.watch('n1', '報表', '/pack 二'); now.t += 30000; items = [Object.assign(u('/tools:pack 一'), { ts: now.t - 30500 }), a('一包好了', 'p1'), Object.assign(u('/tools:pack 二'), { ts: now.t - 20000 }), a('二包好了', 'p2')]; await r.sec.follow(); assert.strictEqual(from(n).length, 2); assert.match(from(n)[0], /一包好了/); assert.match(from(n)[1], /二包好了/);
  // one written down by its full name
  n = r.said().length; r.sec.watch('n1', '報表', '/pack'); now.t += 30000; items = [Object.assign(u('/tools:pack'), { ts: now.t - 29000 }), a('壓好了', 'c1')]; await r.sec.follow(); assert.match(from(n)[0], /壓好了/);
  // the one before it answered, this one not written down yet: that answer is not taken for it
  n = r.said().length; r.sec.watch('n1', '報表', '下一件'); now.t += 30000; const mark = require('../lib/secmark').put; items = [Object.assign(u(mark('前一件')), { ts: now.t - 31000 }), a('前一件的答', 'q1')]; await r.sec.follow(); assert.strictEqual(from(n).length, 0);
  items.push(Object.assign(u(mark('下一件')), { ts: now.t }), a('下一件的答', 'q2')); await r.sec.follow(); assert.match(from(n)[0], /下一件的答/); assert.strictEqual(from(n).length, 1);
  // not to be read just now: looked at again, not taken as no answer
  n = r.said().length; r.sec.watch('n1', '報表', '子事'); now.t += 30000; const b0 = r.sec.board; r.sec.board = async (m, p, x) => (p.startsWith('/api/messages') ? { status: 500, json: {} } : b0(m, p, x)); await r.sec.follow(); assert.strictEqual(from(n).length, 0); r.sec.board = b0; items = [u('子事'), a('子好了', '8')]; await r.sec.follow(); assert.match(from(n)[0], /子好了/);
  // ended: what it answered is read all the same; what it did not is said, for all of them
  n = r.said().length; for (const t of ['庚事', '辛事', '壬事']) r.sec.watch('n1', '報表', t); r.sessions.splice(r.sessions.indexOf(s), 1); now.t += 40000; items = [u('庚事'), a('庚好了', '7')]; await r.sec.follow();
  assert.match(from(n)[0], /庚好了/); assert.match(from(n)[1], /被結束或關掉了，沒有等到它做完（交代的 2 件都是）/); assert.strictEqual(from(n).length, 2); assert.ok(!r.sec.state.jobs.some((j) => j.open));
});

test('LINE does not take it: not counted as told, tried again in a while; an approval you were never shown cannot be said yes to', async () => {
  const st = { events: [{ type: 'permission', requestId: 'q1', tool: 'Bash', text: 'rm -rf /' }] };
  const r = rig([{ reply: '嗯', action: null }, { reply: '嗯', action: null }, '做完了'], { board: (m, p) => (m === 'STREAM' && p.includes('n1') ? { events: st.events } : null) });
  const now = { t: Date.now() }; r.sec.now = () => now.t; const real = r.sec.line; let down = true; const tries = [];
  r.sec.line = async (p, b) => { if (down && /push/.test(p)) { tries.push(b.messages[0].text); return { status: 429, json: {} }; } return real(p, b); };
  r.sec.watch('n1', '一件事', 'x'); const s = { sessionId: 'n1', title: '一件事', cwd: 'C:\\w', status: 'waiting', owner: 'board' }; r.sessions.push(s); now.t += 60000;
  await r.sec.follow(); await r.sec.follow(); assert.strictEqual(tries.length, 1, 'not again at once');
  await hook(r, body(ev('好'))); assert.ok(!r.boardCalls.some((c) => c.startsWith('POST /api/permission')), 'a yes to something else');
  down = false; now.t += 6 * 60000; await r.sec.follow(); assert.match(r.said().pop(), /在等你核准：\nBash rm -rf/);
  // written before it was asked, read after: not a yes to it, and it still waits
  await r.sec.think('好', now.t - 1000); assert.ok(!r.boardCalls.some((c) => c.startsWith('POST /api/permission'))); assert.ok(r.sec.state.pending);
  await r.sec.think('好', now.t + 1000); assert.ok(r.boardCalls.some((c) => c.startsWith('POST /api/permission')));
  // what it asks here does not reach you either (the answer fails): a yes later is not a yes to it
  st.events = []; s.status = 'busy'; const perm = () => r.boardCalls.filter((c) => c.startsWith('POST /api/permission')).length, n0 = perm();
  const think = r.sec.think.bind(r.sec), lineWas = r.sec.line; r.sec.think = async () => { r.sec.state.pending = { type: 'answer', sid: 'n1', requestId: 'q2', allow: true, say: 'x', at: now.t }; return '要我這樣做嗎'; };
  r.sec.line = async () => ({ status: 429, json: {} }); await r.sec.handle('核准那個', 'rt', now.t); assert.strictEqual(r.sec.state.pending, null); r.sec.think = think; r.sec.line = lineWas;
  assert.strictEqual(perm(), n0);
  // done while LINE is down: put in words once, told when it can be
  s.status = 'idle'; st.events = []; down = true; tries.length = 0; const asked = r.prompts.length;
  for (let i = 0; i < 3; i++) { now.t += 6 * 60000; await r.sec.follow(); } assert.deepStrictEqual([tries.length, r.prompts.length - asked], [3, 1]);
  down = false; now.t += 6 * 60000; await r.sec.follow(); assert.match(r.said().pop(), /回覆你/); const n = r.said().length; now.t += 6 * 60000; await r.sec.follow(); assert.strictEqual(r.said().length, n);
});

test('it looks in everything said in every conversation - hidden and not open too - before saying there is none; what is found can be carried on', async () => {
  const r = rig([{ reply: '', action: { type: 'find', q: '星河卡' } }, { reply: '接著那個做', action: { type: 'send', n: 5, text: '把簡報路徑給我' } }], { board: (m, p, b, sessions) => {
    if (p.startsWith('/api/past?q=')) return { status: 200, json: { items: [{ sessionId: 'old1', title: '星河卡提案', cwd: 'C:\\ppt', at: 5, hit: { who: 'claude', text: '星河卡簡報在這' } }], said: { h1: { who: 'you', text: '做星河卡的簡報' } } } };
    if (p === '/api/past') return { status: 200, json: { items: [{ sessionId: 'old1', title: '星河卡提案', cwd: 'C:\\ppt', at: 5 }] } };
    if (p === '/api/past/open') return { status: 200, json: { ok: true } };
    return null;
  } });
  r.sessions.push({ sessionId: 'h1', title: '提案', cwd: 'C:\\ppt', status: 'idle', owner: 'board', hidden: true, autoHidden: 10, activeAt: 9 });
  await hook(r, body(ev('星河卡那份簡報在哪')));
  assert.ok(!/提案」/.test(r.prompts[0].split('可以開對話的資料夾')[0]), 'hidden: not in the list');
  assert.match(r.prompts[1], /找到 2 個/); assert.match(r.prompts[1], /#4 "提案" 資料夾：C:\\ppt 開在看板（隱藏）[\s\S]*他說過："做星河卡的簡報"/); assert.match(r.prompts[1], /#5 "星河卡提案" 資料夾：C:\\ppt 沒開著/);
  assert.match(r.said()[0], /已交代「星河卡提案」：把簡報路徑給我/);
  assert.ok(r.boardCalls.indexOf('POST /api/past/open {"sessionId":"old1","to":"board"}') < r.boardCalls.findIndex((c) => c.startsWith('POST /api/send {"sessionId":"old1"')) && r.boardCalls.includes('POST /api/past/open {"sessionId":"old1","to":"board"}'));
});

test('a failed approval is said in Chinese whole, never an English board code (review 2026-12-21)', async () => {
  for (const [board, want] of [
    [{ status: 404, json: { ok: false, error: 'no such request' } }, /沒處理到，授權沒有送出去：那個授權請求已經不在了/],
    [{ status: 0, json: { error: 'connect ECONNREFUSED 127.0.0.1:4317' } }, /沒處理到，授權沒有送出去：連不到看板/],
    [{ status: 404, json: { ok: false, error: 'Codex 程序已經結束，授權沒有送出去，這張卡已經收下' } }, /Codex 程序已經結束，授權沒有送出去/],
  ]) {
    const r = rig([], { board: (m, p) => (p === '/api/permission' ? board : null) });
    const out = await r.sec.act({ type: 'answer', sid: 's2', requestId: 'r9', allow: true });
    assert.match(out, want);
    assert.ok(!/no such request|ECONNREFUSED/.test(out), 'no English code reaches LINE: ' + out);
  }
  const r = rig([], { board: (m, p) => (p === '/api/permission' ? { status: 200, json: { ok: true } } : null) });
  assert.strictEqual(await r.sec.act({ type: 'answer', sid: 's2', requestId: 'r9', allow: true }), '已核准（只核准這一次）。');
});

test('a card LINE cannot approve: 好 sends nothing, 不要 still denies, a planned 核准 is refused, unnumbered named by title (review 2026-12-22)', async () => {
  // told by follow(): 好 keeps it waiting and says why, 不要 denies it
  const ev1 = { type: 'permission', requestId: 'g1', tool: 'Bash', text: 'make', scopes: [{ id: 'session', label: '是，這次對話都不要再問' }] };
  const r = rig([], { board: (m, p) => (m === 'STREAM' && p.includes('g9') ? { events: [ev1] } : null) });
  r.sec.watch('g9', '無編號', 'x');
  r.sessions.push({ sessionId: 'g9', title: '無編號', cwd: 'C:\\w', status: 'waiting', owner: 'board' });
  await r.sec.follow();
  await hook(r, body(ev('好')));
  assert.ok(!r.boardCalls.some((c) => c.startsWith('POST /api/permission')), 'a 好 to a card LINE cannot approve is not sent: ' + r.boardCalls.join(' | '));
  assert.match(r.said().pop(), /這張卡 LINE 不能核准，要到看板上選.*要拒絕就回「不要」。$/);
  await hook(r, body(ev('不要')));
  assert.ok(r.boardCalls.includes('POST /api/permission {"sessionId":"g9","requestId":"g1","allow":false}'), 'still waiting after 好, so 不要 denies it: ' + r.boardCalls.join(' | '));
  // a second card while one waits, in a conversation with no number: named by its title, not a bare 「#」
  const ev2 = { type: 'permission', requestId: 'g2', tool: 'Bash', text: 'make', scopes: [] };
  const r2 = rig([], { board: (m, p) => (m === 'STREAM' && p.includes('g8') ? { events: [ev2] } : null) });
  r2.sec.state.pending = { type: 'send', sid: 's1', text: 'x', say: 'x', at: Date.now() };
  r2.sec.watch('g8', '沒號碼的', 'x');
  r2.sessions.push({ sessionId: 'g8', title: '沒號碼的', cwd: 'C:\\w', status: 'waiting', owner: 'board' });
  await r2.sec.follow();
  const said2 = r2.said().pop();
  assert.match(said2, /這件要拒絕請跟我說「拒絕 「沒號碼的」」。$/, said2.slice(-80));
  assert.ok(!/#」/.test(said2), 'no bare #: ' + said2.slice(-80));
  // planned by the model: 核准 on a card LINE cannot approve is an error, not a confirmation
  const r3 = rig([{ reply: '', action: { type: 'answer', n: 2, requestId: 'r9', allow: true } }],
    { board: (m, p) => (m === 'STREAM' && p.includes('s2') ? { events: [{ type: 'permission', requestId: 'r9', tool: 'Bash', text: 'rm -rf build', scopes: [] }] } : null) });
  await hook(r3, body(ev('KMS 那個核准')));
  assert.match(r3.said()[0], /這張卡 LINE 不能核准（沒有「只核准這一次」的選項），要到看板上選/, r3.said()[0]);
  await hook(r3, body(ev('好')));
  assert.ok(!r3.boardCalls.some((c) => c.startsWith('POST /api/permission')), 'nothing approved');
  // a Chinese board error ending in 。 is not doubled
  const r4 = rig([], { board: (m, p) => (p === '/api/permission' ? { status: 409, json: { ok: false, error: 'Gemini 沒有「只核准這一次」的選項，這一步沒有放行。' } } : null) });
  const out = await r4.sec.act({ type: 'answer', sid: 's2', requestId: 'r9', allow: true });
  assert.ok(!/。。/.test(out) && /沒有放行。$/.test(out), out);
});

test('LINE words are Chinese whole: a push refusal, an image that cannot be saved, an unknown message kind (review 2026-12-21)', async () => {
  const pushed = await L.push('嗨', { config: { secret: SECRET, token: 't', userId: ME },
    line: async () => ({ status: 400, json: { message: 'Invalid reply token' } }) });
  assert.strictEqual(pushed.ok, false);
  assert.match(pushed.error, /LINE 沒有收下：訊息內容不被 LINE 接受（回覆碼 400）/, 'the reason is said in Chinese, not only the code');
  assert.ok(!/Invalid/.test(pushed.error), 'LINE\'s English message does not reach the user: ' + pushed.error);
  const r = rig([], { fetchImage: async () => ({ status: 200, buf: Buffer.from('x'), mime: 'image/png' }) });
  const blocker = path.join(path.dirname(r.stateFile), 'not-a-folder');
  fs.writeFileSync(blocker, 'x'); r.sec.imageDir = blocker;   // saving under a file fails, in English
  await r.sec.gotImage({ id: 'img1', contentProvider: { type: 'line' } }, 'rt', Date.now());
  assert.match(r.said()[0], /圖片沒收到：存不下來/);
  assert.ok(!/ENOTDIR|EEXIST|not-a-folder/.test(r.said()[0]), 'no errno or path reaches LINE: ' + r.said()[0]);
  await hook(r, body({ type: 'message', webhookEventId: 'w-beacon', replyToken: 'rt', source: { type: 'user', userId: ME }, message: { type: 'beacon', id: 'm9' } }));
  assert.match(r.said()[1], /收到的是其他種類/);
  assert.ok(!/beacon/.test(r.said()[1]));
});

test('a long command does not push where/notes/no-once past the LINE cap (red-blue 2026-12-22)', async () => {
  const st = { events: [{ type: 'permission', requestId: 'q9', tool: 'Bash', text: 'x'.repeat(4000),
    where: 'C:\\proj', notes: ['注意：按否會中斷這一輪。'],
    scopes: [{ id: 'session', label: '是，這次對話都不要再問' }] }] };
  const r = rig([], { board: (m, p) => (m === 'STREAM' && p.includes('n1') ? { events: st.events } : null) });
  r.sec.watch('n1', '長指令', 'x');
  r.sessions.push({ sessionId: 'n1', title: '長指令', cwd: 'C:\\w', status: 'waiting', owner: 'board' });
  await r.sec.follow();
  const said = r.said().pop();
  assert.match(said, /在 C:\\proj/, 'where survives the cap: ' + said.slice(0, 200));
  assert.match(said, /按否會中斷這一輪/, 'the deny note survives the cap');
  assert.match(said, /沒有「只核准這一次」的選項，LINE 不能核准/, 'no once option is said, not promised away');
});

test('a provider card with no allow scope at all says only deny is possible, on LINE too (review 2026-12-22)', async () => {
  const st = { events: [{ type: 'permission', requestId: 'q10', tool: 'Bash', text: 'make', scopes: [] }] };
  const r = rig([], { board: (m, p) => (m === 'STREAM' && p.includes('n2') ? { events: st.events } : null) });
  r.sec.watch('n2', '沒有選項', 'x');
  r.sessions.push({ sessionId: 'n2', title: '沒有選項', cwd: 'C:\\w', status: 'waiting', owner: 'board' });
  await r.sec.follow();
  const said = r.said().pop();
  assert.match(said, /這一家沒有提供可核准的選項，這一步只能拒絕/, 'said, not a one-time approval offered: ' + said.slice(0, 200));
  // and not then told to answer 好 to approve it (review 2026-12-22)
  assert.ok(!/回「好」核准/.test(said) && /要拒絕就回「不要」/.test(said), 'only deny offered: ' + said.slice(-120));
});

test('LINE counts scopes as the page does: malformed ones are none, no-once is board-only, once is approvable (review 2026-12-22)', async () => {
  const cases = [
    { scopes: [{ bogus: 1 }], want: /這一步只能拒絕/, tail: /要拒絕就回「不要」/ },
    { scopes: [{ id: 'session', label: '是，這次對話都不要再問' }], want: /LINE 不能核准，要到看板上選/, tail: /要拒絕就回「不要」/ },
    { scopes: [{ id: 'once', label: '是' }, { id: 'session', label: '是，這次對話都不要再問' }], want: null, tail: /回「好」核准這一次/ },
  ];
  let i = 0;
  for (const c of cases) {
    const sid = 'm' + (++i), ev = { type: 'permission', requestId: 'r' + i, tool: 'Bash', text: 'make', scopes: c.scopes };
    const r = rig([], { board: (m, p) => (m === 'STREAM' && p.includes(sid) ? { events: [ev] } : null) });
    r.sec.watch(sid, '卡' + i, 'x');
    r.sessions.push({ sessionId: sid, title: '卡' + i, cwd: 'C:\\w', status: 'waiting', owner: 'board' });
    await r.sec.follow();
    const said = r.said().pop();
    if (c.want) assert.match(said, c.want, JSON.stringify(c.scopes) + ': ' + said.slice(0, 200));
    else assert.ok(!/注意：/.test(said), 'an approvable card carries no warning: ' + said.slice(0, 200));
    assert.match(said, c.tail, JSON.stringify(c.scopes) + ' tail: ' + said.slice(-120));
    if (!c.want) continue;
    assert.ok(!/回「好」核准/.test(said), 'not approvable on LINE, so not offered: ' + said.slice(-120));
  }
});
