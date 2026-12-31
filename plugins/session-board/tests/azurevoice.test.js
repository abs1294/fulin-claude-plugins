'use strict';
const { tmpDir } = require('./_tmp');
// The secretary's voice from Microsoft's speech service (lib/azurevoice.js): what is sent, and the key kept
const fs = require('fs'), path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { AzureVoice, ssml, VOICES } = require('../lib/azurevoice');
const KEY = 'a1'.repeat(16), V = VOICES[0][0];
const make = (answer) => { const calls = [], file = path.join(tmpDir('sb-azure-'), 'azure-speech.json'); return { calls, file, v: new AzureVoice(file, { wait: 50, fetch: async (url, o) => { calls.push([url, o]); return answer(o); } }) }; };
const sound = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('mp3') });

test('the page offers the voices there are', () => {
  const m = /const SEC_CLOUD = (\[\[.*\]\]);/.exec(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')); assert.ok(m); assert.deepStrictEqual(JSON.parse(m[1].replace(/'/g, '"')), VOICES);
});

test('what is read is text only, whatever is in it', () => {
  assert.ok(ssml('a<b & "c"\u0001\ud83d', V).includes('>a&lt;b &amp; "c"\ufffd</voice>'));
});

test('the key: tried first, kept with its region, taken away with an empty one', async () => {
  const a = make(sound); assert.strictEqual((await a.v.say('你好', V)).status, 409);
  for (const [k, r] of [['short', 'eastasia'], [KEY, ''], [KEY, 'evil.com/'], [KEY, 'x@evil']]) assert.strictEqual((await a.v.keep(k, r)).status, 400, k + ' ' + r);
  assert.strictEqual(a.calls.length, 0, 'sent nowhere');
  assert.deepStrictEqual(await a.v.keep(' ' + KEY + ' ', 'East Asia'), { ok: true, set: true }); assert.deepStrictEqual(a.v.kept(), { key: KEY, region: 'eastasia' });
  assert.strictEqual(a.calls[0][0], 'https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1'); assert.strictEqual(a.calls[0][1].headers['Ocp-Apim-Subscription-Key'], KEY);
  assert.strictEqual((await a.v.say('你好', V)).audio.toString(), 'mp3'); assert.strictEqual((await a.v.say('你好', 'x"/>')).status, 400); assert.strictEqual((await a.v.say('長'.repeat(1001), V)).status, 400);
  assert.deepStrictEqual(await a.v.keep('', ''), { ok: true, set: false }); assert.strictEqual(a.v.kept(), null);
});

test('taken away while another is being tried: it stays away; not written whole: the one there was stays', async () => {
  let go; const a = make(() => new Promise((r) => { go = async () => r(await sound()); })), k = a.v.keep(KEY, 'eastasia'); await a.v.keep('', ''); await go(); assert.strictEqual((await k).status, 409); assert.strictEqual(a.v.kept(), null);
  const b = make(sound); await b.v.keep(KEY, 'eastasia'); const was = fs.renameSync; fs.renameSync = () => { throw new Error('full'); }; try { await assert.rejects(b.v.keep('b2'.repeat(16), 'eastasia')); } finally { fs.renameSync = was; } assert.strictEqual(b.v.kept().key, KEY); assert.deepStrictEqual(fs.readdirSync(path.dirname(b.file)), ['azure-speech.json']);
});

test('it does not work: why, and the key there was stays', async () => {
  let st = 200; const a = make(async (o) => (st === 200 ? sound() : st ? { ok: false, status: st } : new Promise((r, no) => o.signal.addEventListener('abort', () => no(o.signal.reason))))); await a.v.keep(KEY, 'eastasia');
  st = 401; assert.match((await a.v.keep('b2'.repeat(16), 'eastasia')).error, /金鑰不對/); assert.strictEqual(a.v.kept().key, KEY);
  st = 429; assert.match((await a.v.say('你好', V)).error, /額度/); st = 503; assert.match((await a.v.say('你好', V)).error, /503/);
  st = 0; const alive = setTimeout(() => {}, 3000); assert.match((await a.v.say('你好', V)).error, /太久/); clearTimeout(alive);
});
