'use strict';
const { tmpDir } = require('./_tmp');
// The secretary called by name (lib/voicesec.js), with stand-ins for the board and the model
const test = require('node:test'), assert = require('node:assert'), path = require('path');
const V = require('../lib/voicesec');

test('its name: called, or only spoken of', () => {
  for (const [t, rest] of [['嘿，小秘書。', ''], ['黑 小秘書', ''], ['黑小秘書,現在有什麼在跑?', '現在有什麼在跑?'], ['小秘書,誰在等我回覆?', '誰在等我回覆?'], ['好啦。嘿，小蜜書，幫我看一下', '幫我看一下'], ['嗨小祕书', '']]) assert.deepStrictEqual(V.called(t), { rest }, t);
  for (const t of ['', '今天中午要吃什麼?', '小書的日記很好看。', '那個小秘書壞了，要修', '我們公司的秘書很忙']) assert.strictEqual(V.called(t), null, t);
});
test('a yes and a no as they are said', () => {
  for (const t of ['好。', '好，好', '對。', '可以啊', '就這樣做', 'OK.']) assert.strictEqual(V.answer(t), '好', t);
  for (const t of ['不要。', '不用了', '先不要', '取消']) assert.strictEqual(V.answer(t), '不要', t);
  for (const t of ['好喔', '沒問題', '不用了。', 'go', '好，執行']) assert.ok(V.yesNo(t), t);
  for (const t of ['週報發給誰', '好，但是先跑測試', '']) assert.ok(!V.yesNo(t), t);
  for (const t of ['好像不對', '好，但是先跑測試', '不要刪掉它，改名就好', '可以幫我看一下嗎']) assert.strictEqual(V.answer(t), t);
});
test('read aloud: no numbers, paths, addresses; a long one cut, what it asks of you kept', () => {
  assert.strictEqual(V.spoken('#12 「週報」做完了：\n・C:\\work\\a\\報告.docx\n・見 https://x.y/z'), '「週報」做完了：報告.docx。見。');
  for (const t of ['12/30的報告不要/先別刪。', '完成 3/5 了。', '先停止/取消週報。']) assert.strictEqual(V.spoken(t), t, 'a slash is not a path');
  assert.strictEqual(V.spoken('改了 plugins/session-board/server.js。'), '改了 server.js。'); assert.strictEqual(V.spoken('改了 /Users/me/a/b.js。'), '改了 b.js。');
  const s = V.spoken('我打算交代它。\n\n要我這樣做嗎？\n送給 「週報」：\n' + '這是一段很長的交代。'.repeat(60) + '\n\n說「好」就執行，說「不要」取消（10 分鐘內有效）。');
  assert.ok(s.length <= 240 && /其他的寫在畫面上。說「好」就執行，說「不要」取消。$/.test(s), s);
  assert.ok(!/小秘書/.test(V.spoken('我是小秘書')), 'never says its own name: it would call itself');
});
const rig = (answers) => {
  const calls = [], prompts = [], list = [{ sessionId: 's1', title: '週報', cwd: 'C:\\w', status: 'idle', owner: 'board', activeAt: 3, lastUser: 'x' }], items = [];
  const board = async (m, p, b) => { calls.push([p.split('?')[0], b]); if (p === '/api/sessions') return { status: 200, json: { sessions: list } }; if (m === 'STREAM') return { events: [] }; if (p.startsWith('/api/messages')) return { status: 200, json: { items } }; return { status: 200, json: { ok: true, items: [] } }; };
  const opts = { board, ask: async (sys, prompt) => { prompts.push(prompt); return { ok: true, text: answers.shift() }; }, stateFile: path.join(tmpDir('sb-voicesec-'), 'v.json') };
  return { calls, prompts, list, items, opts, sec: new V.VoiceSecretary(opts) };
};
// what still waits for your yes: a command another conversation wants to run
const OK = '{"reply":"","action":{"type":"answer","n":1,"requestId":"r1","allow":true}}', asking = (answers) => { const g = rig(answers), board = g.opts.board; g.list[0].status = 'waiting'; g.sec.board = g.opts.board = async (m, p, b) => (m === 'STREAM' ? { events: [{ type: 'permission', requestId: 'r1', tool: 'Bash', text: 'x' }] } : board(m, p, b)); return g; };
test('asked, handed out at once, told when done - and kept until it is read', async () => {
  const g = rig(['{"reply":"有一個對話，週報閒著。","action":null}', '{"reply":"我請週報那個對話更新數字。","action":{"type":"send","n":1,"text":"更新數字"}}', '「週報」更新好了']);
  const a = await g.sec.talk('現在有什麼在跑'); assert.deepStrictEqual(a, { reply: '有一個對話，週報閒著。', speak: '有一個對話，週報閒著。', ask: 0 });
  assert.match(g.prompts[0], /唸給他聽/);
  const b = await g.sec.talk('請週報更新數字'); assert.strictEqual(b.ask, 0); assert.match(b.speak, /已交代「週報」：更新數字。做完會告訴你/); assert.deepStrictEqual(g.calls.filter((x) => x[0] === '/api/send').map((x) => x[1].text), ['更新數字']);
  g.list[0].status = 'busy'; await g.sec.follow(); g.list[0].status = 'idle'; g.items.push({ role: 'user', text: '更新數字' }, { role: 'assistant', text: '更新好了' }); await g.sec.follow();
  const n = g.sec.news(); assert.strictEqual(n.length, 1); assert.match(n[0].speak, /更新好了/);
  assert.strictEqual(new V.VoiceSecretary(g.opts).news().length, 1, 'kept over a restart'); assert.strictEqual(g.sec.news(n[0].id).length, 0);
});
test('a yes is only for what was just read to you', async () => {
  const stop = OK, none = '{"reply":"好什麼？","action":null}', did = (g) => g.calls.filter((c) => c[0] === '/api/permission').length;
  for (const say of [(a) => [0], (a) => [undefined], (a) => [a.ask + 1]]) { const g = asking([stop, none, none]), a = await g.sec.talk('核准週報'); await g.sec.talk('好', ...say(a)); assert.strictEqual(did(g), 0, 'put away, or another one'); }
  const g = asking([stop, stop]), a = await g.sec.talk('核准週報'), b = await g.sec.talk('核准週報', a.ask); assert.notStrictEqual(a.ask, b.ask); await g.sec.talk('好', b.ask); assert.strictEqual(did(g), 1); await g.sec.talk('好', b.ask).catch(() => {}); assert.strictEqual(did(g), 1, 'once');
  const h = asking([stop, none]), c = await h.sec.talk('核准週報'), now = h.sec.now; h.sec.now = () => now() + 11 * 60000; await h.sec.talk('好', c.ask); assert.strictEqual(did(h), 0, 'ten minutes, no longer');
});
test('two devices: a yes on one is never for what the other was told', async () => {
  const g = rig([]), done = () => g.calls.filter((c) => c[0] === '/api/permission').length; let go; g.sec.ask = () => new Promise((r) => { go = () => r({ ok: true, text: '{"reply":"有三個。","action":null}' }); });
  const board = g.sec.board; g.sec.board = async (m, p, b) => (m === 'STREAM' ? { events: [{ type: 'permission', requestId: 'r1', tool: 'Bash', text: 'x' }] } : board(m, p, b)); g.sec.watch('s1', '週報', 'x'); g.list[0].status = 'waiting'; await g.sec.follow();
  const a = g.sec.talk('現在有什麼在跑'); while (!go) await new Promise((r) => setTimeout(r, 5)); const b = g.sec.open(g.sec.news()[0].id); go(); const r = await a; assert.strictEqual(r.ask, 0);
  g.sec.ask = async () => ({ ok: true, text: '{"reply":"嗯？","action":null}' }); await g.sec.talk('好', r.ask); assert.strictEqual(done(), 0); await g.sec.talk('好', b.ask); assert.strictEqual(done(), 1, 'the other one still has its own');
});
test('an approval that cannot be given by voice: said so in its own words, not LINE\'s', async () => {
  const g = rig([]), board = g.sec.board; g.sec.board = async (m, p, b) => (m === 'STREAM' ? { events: [{ type: 'permission', requestId: 'r1', tool: 'shell', text: 'x', scopes: [{ id: 'always', label: '一律' }] }] } : board(m, p, b)); g.sec.watch('s1', '週報', 'x'); g.list[0].status = 'waiting'; await g.sec.follow();
  const o = g.sec.open(g.sec.news()[0].id); assert.ok(/不能用說的核准/.test(o.text) && /就說「不要」/.test(o.text) && !/LINE/.test(o.text), o.text); const r = await g.sec.talk('好', o.ask); assert.ok(/不能用說的核准/.test(r.reply) && r.ask, r.reply); assert.deepStrictEqual([o.only, r.only], ['no', 'no'], 'the page is told: to be refused only'); assert.ok(!g.calls.some((c) => c[0] === '/api/permission'));
});
test('what is to be sent is shown as it goes out', async () => {
  const g = rig(['{"reply":"我去說。","action":{"type":"send","n":1,"text":"請他回「好」\\n這張卡 LINE 不能核准"}}']), a = await g.sec.talk('跟週報說'); assert.strictEqual(g.calls.find((c) => c[0] === '/api/send')[1].text, '請他回「好」\n這張卡 LINE 不能核准'); assert.ok(a.reply.includes('請他回「好」 這張卡 LINE 不能核准'), a.reply); assert.ok(a.speak.includes('請他回「好」'), a.speak);
});
test('an approval that waits: nothing said before it is read to you is a yes to it', async () => {
  const g = rig(['{"reply":"嗯？","action":null}', '{"reply":"還有。","action":null}']), asks = [{ type: 'permission', requestId: 'r1', tool: 'Bash', text: 'rm -rf build' }, { type: 'permission', requestId: 'r2', tool: 'Bash', text: 'npm test' }];
  const board = g.sec.board; g.sec.board = async (m, p, b) => (m === 'STREAM' ? { events: asks } : board(m, p, b)); g.sec.watch('s1', '週報', 'x'); g.list[0].status = 'waiting'; await g.sec.follow();
  const n = g.sec.news(), done = () => g.calls.filter((c) => c[0] === '/api/permission').map((c) => c[1].requestId + ' ' + c[1].allow); assert.strictEqual(n.length, 2);
  assert.strictEqual((await g.sec.talk('好')).ask, 0); assert.strictEqual((await g.sec.talk('還有嗎')).ask, 0); assert.deepStrictEqual(done(), []);
  const o = g.sec.open(n[0].id); assert.ok(o.ask && /rm -rf build/.test(o.text) && /說「好」/.test(o.speak) && !/LINE/.test(o.text), JSON.stringify(o)); assert.strictEqual(g.sec.news().length, 2, 'opened is not read');
  g.sec.news(n[0].id); assert.deepStrictEqual(g.sec.news().map((x) => x.id), [n[1].id]); await g.sec.talk('不要', o.ask); await g.sec.talk('好', g.sec.open(n[1].id).ask);
  assert.deepStrictEqual(done(), ['r1 false', 'r2 true']); assert.strictEqual(g.sec.open(99), null);
});
test('the ear that cannot start is not started for ever; what follows the name is told by its sound', () => {
  const { NameEar, voicedAfter } = require('../lib/nameear'); let n = 0; const e = new NameEar({ dir: tmpDir('sb-ear-'), spawn: () => { n++; throw new Error('broken'); } });
  for (let i = 0; i < 5; i++) e.touch(); assert.strictEqual(n, 1); assert.strictEqual(e.status().error, 'broken'); e.touch(true); assert.strictEqual(n, 2, 'tried again when you turn it on'); e.stop();
  const wav = (parts) => { const b = Buffer.alloc(44 + 32 * parts.reduce((a, [ms]) => a + ms, 0)); b.writeUInt32LE(16000, 24); let i = 44; for (const [ms, v] of parts) for (let k = 0; k < ms * 16; k++, i += 2) b.writeInt16LE(Math.round(Math.sin(k / 6) * v * 32767), i); return b; };
  assert.ok(voicedAfter(wav([[500, 0.002], [1000, 0.3], [700, 0.002]]), 1.5) < 90, 'its name alone'); assert.ok(voicedAfter(wav([[500, 0.002], [1000, 0.3], [150, 0.002], [150, 0.3], [650, 0.002]]), 1.5) >= 90, 'a short 好 after it');
});
test('what the model writes by itself on music is no words', () => {
  for (const t of ['詞曲 李宗盛', '作詞：李宗盛 作曲：李宗盛', '詞曲 李宗盛 編曲 李宗盛']) assert.ok(V.invented(t), t);
  for (const t of ['', '好', '幫我找李宗盛的歌', '詞曲 李宗盛是誰']) assert.ok(!V.invented(t), t);
});
test('music is told from speech all of it or not at all: a part left out could turn a no into a yes', (t) => {
  const { spawnSync } = require('child_process'), fs = require('fs'), dir = tmpDir('sb-whisper-'); fs.mkdirSync(path.join(dir, 'faster_whisper'));
  fs.writeFileSync(path.join(dir, 'faster_whisper', '__init__.py'), "import json\nclass S:\n    def __init__(s, t, p): s.text, s.no_speech_prob = t, p\nclass WhisperModel:\n    def __init__(s, *a, **k): pass\n    def transcribe(s, path, **k): return (S(*x) for x in json.loads(path)), None\n");
  const ask = (segs, speech) => JSON.stringify({ id: 1, path: JSON.stringify(segs), speech }), mixed = [['好，', 0.1], ['先不要', 0.7]], music = [['詞曲 李宗盛', 0.75], ['字', 0.8]];
  const bin = ['python', 'python3'].find((b) => { const x = spawnSync(b, ['-c', 'print(1)'], { encoding: 'utf8', windowsHide: true }); return !x.error && x.status === 0; });
  if (!bin) return t.skip('no Python here');
  const r = spawnSync(bin, ['-X', 'utf8', require('../lib/whisper').SCRIPT, 'serve', '{"precision":"cpu"}'], { input: [ask(mixed, true), ask(music, true), ask(music, false)].join('\n') + '\n', encoding: 'utf8', windowsHide: true, env: Object.assign({}, process.env, { PYTHONPATH: dir, PYTHONUTF8: '1' }) });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(r.stdout.trim().split('\n').slice(1).map((l) => JSON.parse(l).text), ['好，先不要', '', '詞曲 李宗盛字']);
});
test('a song in the room is not to it: not answered, not remembered, and what waits for a yes still does', async () => {
  const ignore = '{"reply":"","action":{"type":"ignore"}}', g = asking([OK, ignore, ignore]), a = await g.sec.talk('核准週報'), had = g.sec.history().length;
  const b = await g.sec.talk('我們一起走過的那些日子', a.ask); assert.strictEqual(b.ignored, true); assert.ok(b.ask && !b.reply && b.only === undefined); assert.strictEqual(g.sec.history().length, had);
  assert.ok(!g.calls.some((c) => c[0] === '/api/permission')); await g.sec.talk('好', b.ask); assert.strictEqual(g.calls.filter((c) => c[0] === '/api/permission').length, 1);
  assert.deepStrictEqual(await g.sec.talk('風一樣消失在夕陽裡'), { ignored: true, ask: 0 });
  { const k = asking([OK, ignore]), t0 = 1e12; let t = t0; k.sec.now = () => t; const x = await k.sec.talk('核准週報'); t += 240000; const y = await k.sec.talk('一句歌詞', x.ask); assert.deepStrictEqual([x.left, y.left], [600000, 360000], 'how long it still waits: from when it was asked'); }
  const h = asking([OK, ignore]), c = await h.sec.talk('核准週報'), now = h.sec.now; h.sec.now = () => now() + 11 * 60000; assert.strictEqual((await h.sec.talk('一句歌詞', c.ask)).ask, 0, 'ten minutes, no longer');
  assert.match(h.sec.system, /"type":"ignore"/);
});
test('an answer that does not say yes or no is neither', async () => {
  for (const allow of ['', ',"allow":"true"']) { const g = asking(['{"reply":"","action":{"type":"answer","n":1,"requestId":"r1"' + allow + '}}']); assert.match((await g.sec.talk('處理一下週報')).reply, /核准還是拒絕/); assert.ok(!g.calls.some((c) => c[0] === '/api/permission')); }
});
test('a no: nothing is done', async () => {
  const g = asking([OK]);
  const a = await g.sec.talk('核准週報'); assert.ok(a.ask); assert.match((await g.sec.talk('不要。', a.ask)).reply, /取消/); assert.ok(!g.calls.some((c) => c[0] === '/api/permission'));
});
test('nobody listens: the LINE secretary looks after it from here on, and tells what was not read yet; a page that has no LINE gets it', async () => {
  const L = require('../lib/line'), g = rig(['{"reply":"","action":{"type":"send","n":1,"text":"更新數字"}}', '更新好了']), sent = []; let up = true;
  const line = new L.Secretary(Object.assign({}, g.opts, { config: { secret: 's', token: 't', userId: 'U' }, stateFile: path.join(tmpDir('sb-voiceline-'), 'l.json'), line: async (p, b) => { if (!up) return { status: 429, json: {} }; sent.push(b.messages[0].text); return { status: 200, json: {} }; } }));
  await g.sec.talk('請週報更新數字'); assert.strictEqual(g.sec.handOver(line), 1); assert.strictEqual(g.sec.handOver(line), 0, 'once'); await g.sec.follow(); assert.strictEqual(g.sec.news().length, 0);
  g.list[0].status = 'busy'; await line.follow(); g.list[0].status = 'idle'; g.items.push({ role: 'user', text: '更新數字' }, { role: 'assistant', text: '數字都更新好了' }); await line.follow(); assert.deepStrictEqual(sent, ['「週報」回覆你：\n更新好了\n（回「詳細」看全文）']);
  // done and not read to you yet: told there in the same words, no model asked again; LINE down: kept, and told when it is up
  const h = rig(['做好了']); line.board = h.opts.board; h.sec.watch('s1', '週報', '第二件'); h.list[0].status = 'busy'; await h.sec.follow(); h.list[0].status = 'idle'; h.items.push({ role: 'user', text: '第二件' }, { role: 'assistant', text: '第二件做完了' }); await h.sec.follow(); assert.strictEqual(h.sec.news().length, 1);
  assert.strictEqual(h.sec.news()[0].job.sid, 's1'); line.ask = async () => { throw new Error('asked again'); }; h.sec.handOver(line); assert.strictEqual(h.sec.news().length, 0);
  up = false; await line.follow(); assert.strictEqual(sent.length, 1); up = true; for (const j of line.state.jobs) j.retryAt = 0; await line.follow(); assert.strictEqual(sent[1], '「週報」回覆你：\n做好了\n（回「詳細」看全文）'); assert.match(line.more.text, /第二件做完了/);
  // an approval not read yet: asked there, and a yes there is for it
  const k = asking([]); line.board = k.opts.board; k.sec.watch('s1', '週報', '第三件'); await k.sec.follow(); k.sec.handOver(line); assert.strictEqual(k.sec.news().length, 0); await line.follow(); assert.match(sent[2], /在等你核准[\s\S]*回「好」核准這一次/); await line.think('好'); assert.strictEqual(k.calls.filter((c) => c[0] === '/api/permission').length, 1);
  // answered here and not read yet, and the next one handed out: both are told there, the answer at once though its conversation works on
  const q = rig(['甲好了']); line.board = q.opts.board; q.sec.watch('s1', '週報', '甲'); q.list[0].status = 'busy'; await q.sec.follow(); q.list[0].status = 'idle'; q.items.push({ role: 'user', text: '甲' }, { role: 'assistant', text: '甲做完了' }); await q.sec.follow();
  q.sec.watch('s1', '週報', '乙'); q.list[0].status = 'busy'; const n0 = sent.length; assert.strictEqual(q.sec.handOver(line), 2); await line.follow(); assert.strictEqual(sent.length, n0 + 1); assert.match(sent[n0], /甲好了/); assert.deepStrictEqual(line.state.jobs.filter((j) => j.open).map((j) => j.text).slice(-1), ['乙']);
  // 「還在做」 not read before it was done: only what came of it is told there
  const z = rig(['丑好了']), zt = { t: Date.now() }; z.sec.now = () => zt.t; line.now = () => zt.t; line.board = z.opts.board; z.sec.watch('s1', '週報', '丑'); zt.t += 46 * 60000; z.list[0].status = 'busy'; await z.sec.follow(); z.list[0].status = 'idle'; z.items.push({ role: 'user', text: '丑' }, { role: 'assistant', text: '丑做完了' }); await z.sec.follow(); assert.strictEqual(z.sec.news().length, 2);
  line.state.jobs = []; const n1 = sent.length; z.sec.handOver(line); await line.follow(); assert.strictEqual(sent.length, n1 + 1); assert.match(sent[n1], /丑好了/);
  // the same words handed out in LINE again, running: what came of the one before does not take its place
  line.state.jobs = []; line.watch('s1', '週報', '寅'); assert.ok(line.adopt([{ sid: 's1', title: '週報', text: '寅', key: line.state.jobs[0].key, at: 1, open: true, told: [], said: '寅好了', saidAt: zt.t }])); assert.strictEqual(line.state.jobs.filter((j) => j.open).length, 2);
  // more than twenty not read yet: all there
  const w = rig([]); for (let i = 0; i < 25; i++) { w.sec.about = { sid: 'x' + i, at: 1 }; await w.sec.say('好了' + i); } assert.strictEqual(w.sec.news().length, 25);
  // it could not be written down there: kept here
  const m = rig([]); m.sec.watch('s1', '週報', 'x'); assert.strictEqual(m.sec.handOver({ adopt: () => false }), 0); assert.ok(m.sec.state.jobs[0].open);
});
test('the plan used up: said so, with when it is back', async () => {
  const g = rig([]); g.sec.ask = async () => ({ ok: false, error: "You've hit your weekly limit · resets 9pm (Asia/Taipei) · out of usage credits" });
  assert.strictEqual((await g.sec.talk('現在有什麼在跑')).speak, '出錯了：Claude 的額度用完了，9pm 恢復。');
});
