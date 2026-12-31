'use strict';
const { tmpDir } = require('./_tmp');
// The secretary's voice by the Edge on this computer (lib/edgevoice.js). No browser is started: its page runs here, with a
// voice that is a stand-in.
const fs = require('fs'), path = require('path'), vm = require('vm');
const { EventEmitter } = require('events');
const test = require('node:test');
const assert = require('node:assert');
const { EdgeVoice, VOICES } = require('../lib/edgevoice');
const V = 'zh-TW-HsiaoChenNeural', wait = (ms) => new Promise((r) => setTimeout(r, ms));
function make(o = {}) {
  const dir = tmpDir('sb-edge-'), exe = path.join(dir, 'msedge.exe'), got = [], ran = []; fs.writeFileSync(exe, 'x');
  const voices = o.voices || ['Microsoft HsiaoChen Online (Natural) - Chinese (Taiwan)', 'Microsoft 雲哲 Online (Natural)'].map((name) => ({ name, voiceURI: name, lang: 'zh-TW' })), said = [], hold = { on: false };
  const spawn = (bin, args) => {
    const c = new EventEmitter(); c.kill = () => { c.killed = true; setImmediate(() => c.emit('exit', 0)); }; ran.push({ bin, args, c });
    if (o.dead) { setImmediate(() => c.emit('exit', 1)); return c; }
    if (o.mute) return c;   // (its page never asks)
    const url = args[args.length - 1], speechSynthesis = { getVoices: () => voices, cancel() { said.push('cancel'); }, speak(u) { said.push([u.text, u.voice.name, u.rate]); if (!hold.on) setTimeout(() => (o.fails ? u.onerror({ error: o.fails }) : u.onend()), 10); } };
    (async () => { await wait(o.slow || 0); const html = await (await fetch(url)).text(), w = { speechSynthesis, SpeechSynthesisUtterance: function (t) { this.text = t; }, close() { c.shut = true; }, setTimeout, RegExp, JSON, fetch: async (p, x) => { const r = await fetch(url + p, x); return { json: async () => { const m = await r.json(); got.push(m); return m; } }; } }; w.window = w;
      vm.runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], w); })().catch(() => {});
    return c;
  };
  return { v: new EdgeVoice(path.join(dir, 'profile'), Object.assign({ spawn, where: () => [path.join(dir, 'no.exe'), exe] }, o)), got, ran, exe, said, hold };
}

test('said to its end, one after the other, by one Edge without a window', async () => {
  const a = make(); try {
    assert.ok(a.v.can()); const both = await Promise.all([a.v.say('第一句。第二句！' + '長'.repeat(150), V, 1.2), a.v.say('再來', 'zh-TW-YunJheNeural', 9)]); assert.deepStrictEqual(both, [{ ok: true }, { ok: true }]);
    assert.strictEqual(a.ran.length, 1); assert.strictEqual(a.ran[0].bin, a.exe); assert.ok(a.ran[0].args.includes('--headless=new'));
    assert.deepStrictEqual(a.got.map((m) => m.lines), [['第一句。', '第二句！', '長'.repeat(100), '長'.repeat(50)], ['再來']]); assert.deepStrictEqual(a.got.map((m) => m.rate), [1.2, 2]);
    assert.deepStrictEqual(a.said.map((x) => [x[0].slice(0, 4), /HsiaoChen/.test(x[1]), x[2]]), [['第一句。', true, 1.2], ['第二句！', true, 1.2], ['長長長長', true, 1.2], ['長長長長', true, 1.2], ['再來', false, 2]]);
    const u = new URL(a.ran[0].args.at(-1)); assert.strictEqual((await fetch(u.origin + '/next')).status, 404, 'only with its own address');
    for (const v of ['other', 'constructor']) assert.strictEqual((await a.v.say('x', v)).status, 400); assert.strictEqual((await a.v.say(' ', V)).status, 400); assert.strictEqual((await a.v.say('長'.repeat(1001), V)).status, 400);
  } finally { a.v.close(); } assert.ok(a.ran[0].c.killed); assert.strictEqual(a.v.can(), false);
});

test('not wanted any more: silent, and the next one is read', async () => {
  const a = make(); a.hold.on = true; try {
    const c = new AbortController(), p = a.v.say('很長。後面', V, 1, c.signal); await wait(200); c.abort(); assert.strictEqual((await p).ok, false); a.hold.on = false;
    assert.deepStrictEqual(await a.v.say('下一句', V, 1), { ok: true }); assert.deepStrictEqual(a.got.map((m) => m.hush || m.lines[0]), ['很長。', 1, '下一句']); assert.deepStrictEqual(a.said.map((x) => (x === 'cancel' ? x : x[0])), ['很長。', 'cancel', '下一句']);
    const d = new AbortController(); d.abort(); assert.strictEqual((await a.v.say('不用', V, 1, d.signal)).ok, false); assert.strictEqual(a.got.length, 3, 'not even begun');
  } finally { a.v.close(); }
  const b = make({ slow: 200 }); try { const c = new AbortController(), p = b.v.say('還沒開好', V, 1, c.signal); await wait(60); c.abort(); assert.strictEqual((await p).ok, false); await b.v.say('這句要', V, 1); assert.deepStrictEqual(b.said.map((x) => x[0]), ['這句要'], 'pressed before it was up: never begun'); } finally { b.v.close(); }
});

test('it does not work: why, never waited for without end; not used for a while: closed, and started again', async () => {
  const no = make({ fails: 'network' }); assert.match((await no.v.say('你好', V, 1)).error, /network/); no.v.close();
  const dead = make({ dead: true }); assert.strictEqual((await dead.v.say('你好', V, 1)).ok, false); dead.v.close();
  const slow = make({ mute: true, wait: 200 }); assert.match((await slow.v.say('你好', V, 1)).error, /太久/); assert.ok(slow.ran[0].c.killed); slow.v.close();
  const long = make({ wait: 300 }); long.hold.on = true; assert.match((await long.v.say('你', V, 2)).error, /太久/); long.v.close();
  const quick = make(); const q = quick.v.say('你好', V, 1); quick.v.close(); assert.strictEqual((await q).ok, false, 'closed before it starts'); assert.strictEqual(quick.ran.length, 0);
  const mid = make(), was = require('http').Server.prototype.listen; let begun = 0; require('http').Server.prototype.listen = function () { begun++; return this; }; try { const m = mid.v.say('你好', V, 1); await wait(20); assert.strictEqual(begun, 1); mid.v.close(); assert.strictEqual((await m).ok, false, 'closed while it starts'); } finally { require('http').Server.prototype.listen = was; }
  const none = make({ where: () => [] }); assert.strictEqual(none.v.can(), false); assert.strictEqual((await none.v.say('你好', V, 1)).ok, false); assert.strictEqual(none.ran.length, 0);
  const idle = make({ idle: 100 }); await idle.v.say('你好', V, 1); await wait(250); assert.ok(idle.ran[0].c.killed); assert.deepStrictEqual(await idle.v.say('你好', V, 1), { ok: true }); assert.strictEqual(idle.ran.length, 2); idle.v.close();
});

test('the same voices as with a key', () => assert.deepStrictEqual(Object.keys(VOICES), require('../lib/azurevoice').VOICES.map((v) => v[0])));
