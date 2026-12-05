'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/whisper.test.js - 這台電腦的 Whisper (lib/whisper.js), with a made-up Python
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { EventEmitter } = require('events');
const W = require('../lib/whisper');

const TMP = tmpDir('sb-whisper-test-');
// a made-up Python: answers probe as told, and in serve mode says ready (or not) and writes out what it is sent
function fakePython(o = {}) {
  const runs = [];
  const spawn = (bin, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    const run = { bin, args, p, sent: [], ended: false, killed: false }; runs.push(run);
    p.kill = () => { run.killed = true; setImmediate(() => p.emit('exit', null)); };
    const mode = args[args.indexOf(W.SCRIPT) + 1];
    if (mode === 'probe') {
      const r = (o.probe || {})[bin];
      setImmediate(() => {
        if (!r) { const e = new Error('spawn ' + bin + ' ENOENT'); e.code = 'ENOENT'; return p.emit('error', e); }
        p.stdout.emit('data', JSON.stringify(r) + '\n'); p.emit('exit', 0);
      });
      return p;
    }
    run.opts = JSON.parse(args[args.indexOf(W.SCRIPT) + 2]);
    p.stdin = { write(s) { const req = JSON.parse(s); run.sent.push(Object.assign({ existed: fs.existsSync(req.path), bytes: fs.existsSync(req.path) ? fs.readFileSync(req.path).length : 0 }, req)); if (o.die) { setImmediate(() => { p.stderr.emit('data', 'CUDA out of memory\n'); p.emit('exit', 1); }); return true; } const answer = () => p.stdout.emit('data', JSON.stringify({ id: req.id, ok: true, text: '聽到了', ms: 5 }) + '\n'); if (o.slow) o.slow.push(answer); else setImmediate(answer); return true; }, end() { run.ended = true; } };
    setImmediate(() => {
      if (o.loadFail) { p.stderr.emit('data', 'Traceback...\nRuntimeError: no model\n'); return p.emit('exit', 1); }
      // (in two pieces: a line is read whole)
      const line = JSON.stringify(o.notReady ? { ready: false, error: 'model not found' } : { ready: true, model: run.opts.model, device: 'cuda', compute: 'int8_float16', ms: 7000 }) + '\n';
      p.stdout.emit('data', line.slice(0, 10)); p.stdout.emit('data', line.slice(10));
    });
    return p;
  };
  return { spawn, runs };
}
const OK = { ok: true, version: '1.2.1', cuda: 1, models: ['large-v3'], python: 'C:/Python/python.exe' };

test('the words before what is said: 繁體 first, then this person\'s words, comma-separated and bounded', () => {
  assert.strictEqual(W.promptFor([]), '以下是繁體中文的句子。');
  assert.strictEqual(W.promptFor(['session board', 'cron chip', '', null, 'a,b\nc']), '以下是繁體中文的句子。session board, cron chip, a b c');
  const many = W.promptFor(Array.from({ length: 200 }, (_, i) => 'term-number-' + i));
  assert.ok(many.length <= 400 && many.endsWith('term-number-' + (many.split(', ').length - 1)), 'cut between words, not inside one');
});

test('which Python: python, then py -3 on Windows; python3 first elsewhere', () => {
  assert.deepStrictEqual(W.pythons('win32').map(([b, a]) => [b].concat(a).join(' ')), ['python', 'py -3', 'python3']);
  assert.deepStrictEqual(W.pythons('darwin').map(([b]) => b), ['python3', 'python']);
});

test('what this computer has: the first Python with faster-whisper; asked again only when told to (or after a while)', async () => {
  const f = fakePython({ probe: { py: OK } });
  const w = new W.LocalWhisper({ spawn: f.spawn, platform: 'win32' });
  const r = await w.probe();
  assert.deepStrictEqual([r.ok, r.bin, r.args, r.cuda, r.models], [true, 'py', ['-3'], 1, ['large-v3']]);
  await w.probe(); assert.strictEqual(f.runs.length, 2, 'kept: python tried, then py - not asked again');
  await w.probe(true); assert.strictEqual(f.runs.length, 4, 'again=1: asked anew (after installing)');
  // none with it: the reason of the one that had Python but not the package
  const g = fakePython({ probe: { python: { ok: false, error: 'faster-whisper 沒有裝（ModuleNotFoundError）' } } });
  const r2 = await new W.LocalWhisper({ spawn: g.spawn, platform: 'win32' }).probe();
  assert.deepStrictEqual([r2.ok, r2.error], [false, 'faster-whisper 沒有裝（ModuleNotFoundError）']);
  const r3 = await new W.LocalWhisper({ spawn: fakePython({ probe: {} }).spawn, platform: 'darwin' }).probe();
  assert.deepStrictEqual([r3.ok, r3.error], [false, '這台電腦找不到 Python']);
});

test('pressed: loaded once with the settings; a recording written out with the words, its file gone after', async () => {
  const f = fakePython({ probe: { python: OK } });
  let set = { model: 'large-v3', precision: 'int8', idleMin: 5 };
  const w = new W.LocalWhisper({ spawn: f.spawn, platform: 'win32', settings: () => set, tmp: TMP });
  await Promise.all([w.warm(), w.warm()]);
  const serves = () => f.runs.filter((r) => r.opts);
  assert.strictEqual(serves().length, 1, 'two presses at once: one process');
  assert.deepStrictEqual(serves()[0].opts, { model: 'large-v3', precision: 'int8' });
  assert.deepStrictEqual([w.status().state, w.status().info.device, w.status().info.loadMs], ['ready', 'cuda', 7000]);
  const r = await w.transcribe(Buffer.from('fake audio'), 'webm', ['cron chip']);
  assert.deepStrictEqual(r, { ok: true, text: '聽到了', ms: 5 });
  const sent = serves()[0].sent[0];
  assert.deepStrictEqual([sent.existed, sent.bytes, path.extname(sent.path), sent.prompt], [true, 10, '.webm', '以下是繁體中文的句子。cron chip']);
  assert.ok(!fs.existsSync(sent.path), 'the recording not left behind');
  assert.ok(w.idle && w.idle._idleTimeout === 5 * 60000, 'let go after 5 minutes unused');
  // the settings changed: the next press loads anew, the old one let go
  set = { model: 'small', precision: 'cpu', idleMin: 0 };
  await w.warm();
  assert.strictEqual(serves().length, 2); assert.ok(serves()[0].ended, 'the old one told to end');
  assert.deepStrictEqual(serves()[1].opts, { model: 'small', precision: 'cpu' });
  await w.transcribe(Buffer.from('x'), 'mp4', []);
  assert.ok(!w.idle || w.idle._destroyed || w.idle._idleTimeout === -1, '一直留著: no timer');
  w.stop(); assert.deepStrictEqual([w.status().state, serves()[1].ended], ['off', true]);
});

test('it cannot load, or stops on the way: said, and nothing left waiting', async () => {
  const w1 = new W.LocalWhisper({ spawn: fakePython({ probe: { python: OK }, loadFail: true }).spawn, platform: 'win32', tmp: TMP });
  await assert.rejects(w1.warm(), /Whisper 程序結束了：RuntimeError: no model/);
  assert.strictEqual(w1.status().state, 'off');
  const w2 = new W.LocalWhisper({ spawn: fakePython({ probe: { python: OK }, notReady: true }).spawn, platform: 'win32', tmp: TMP });
  const r2 = await w2.transcribe(Buffer.from('x'), 'webm', []);
  assert.deepStrictEqual([r2.ok, /載入不了模型：model not found/.test(r2.error)], [false, true]);
  const w3 = new W.LocalWhisper({ spawn: fakePython({ probe: { python: OK }, die: true }).spawn, platform: 'win32', tmp: TMP });
  const r3 = await w3.transcribe(Buffer.from('x'), 'webm', []);
  assert.deepStrictEqual([r3.ok, /CUDA out of memory/.test(r3.error), w3.waiting.size, w3.status().state], [false, true, 0, 'off']);
  const w4 = new W.LocalWhisper({ spawn: fakePython({ probe: {} }).spawn, platform: 'win32', tmp: TMP });
  assert.deepStrictEqual(await w4.transcribe(Buffer.from('x'), 'webm', []), { ok: false, error: '這台電腦找不到 Python' });
  assert.deepStrictEqual(fs.readdirSync(TMP), [], 'no recording left behind');
});

test('a recording it still holds after its time: not left in the temp folder - deleted once let go (review 2026-12-04, Codex)', async () => {
  const slow = [], held = new Set(), rm = fs.rmSync;
  const keep = setInterval(() => {}, 1000);   // (the run's own timers are unref'd: the test keeps the loop alive)
  // Windows: a file another process has open cannot be deleted
  fs.rmSync = (p, o) => { if (held.has(p)) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; } return rm(p, o); };
  try {
    const f = fakePython({ probe: { python: OK }, slow });
    const w = new W.LocalWhisper({ spawn: f.spawn, platform: 'win32', tmp: TMP, runMs: 50 });
    const run = w.transcribe(Buffer.from('abc'), 'webm', []);
    while (!f.runs.some((r) => r.sent.length)) await new Promise((r) => setTimeout(r, 5));
    const file = f.runs.find((r) => r.sent.length).sent[0].path; held.add(file);
    const r = await run;
    assert.deepStrictEqual([r.ok, /超過/.test(r.error), fs.existsSync(file)], [false, true, true], 'ran past its time, the file still held: still there, kept to be tried again');
    held.delete(file); slow.shift()();   // the worker gets to it late, and lets go
    assert.strictEqual(fs.existsSync(file), false, 'deleted when it answered');
    // the process ending lets go too
    const file2 = path.join(TMP, 'session-board-voice-' + 'b'.repeat(24) + '.webm'); fs.writeFileSync(file2, 'x'); held.add(file2);
    w.drop(file2); assert.ok(fs.existsSync(file2)); held.delete(file2);
    f.runs.find((x) => x.sent.length).p.emit('exit', 0); await new Promise((r) => setImmediate(r));
    assert.strictEqual(fs.existsSync(file2), false, 'deleted when the process ended');
    // never let go: given up after ten tries, not kept for ever
    const file3 = path.join(TMP, 'session-board-voice-' + 'c'.repeat(24) + '.webm'); fs.writeFileSync(file3, 'x'); held.add(file3);
    w.drop(file3); for (let i = 0; i < 12; i++) w.sweep();
    assert.strictEqual(w.left.get(file3), 0, 'tries on an answer or an exit do not count toward the ten');
    for (let i = 0; i < 12; i++) w.sweep(true);
    assert.strictEqual(w.left.has(file3), false); held.delete(file3); rm(file3, { force: true });
    clearTimeout(w.sweepT); w.sweepT = null;
  } finally { fs.rmSync = rm; clearInterval(keep); }
});

test('the recordings a board that ended mid-way left: cleared once, ours only, old ones only', async () => {
  const d = tmpDir('sb-whisper-old-');
  try {
    const old = path.join(d, 'session-board-voice-' + 'a'.repeat(24) + '.webm'), fresh = path.join(d, 'session-board-voice-' + 'd'.repeat(24) + '.webm'), other = path.join(d, 'session-board-voice-notours.webm');
    for (const p of [old, fresh, other]) fs.writeFileSync(p, 'x');
    const t = new Date(Date.now() - 3 * 3600000); fs.utimesSync(old, t, t); fs.utimesSync(other, t, t);
    const w = new W.LocalWhisper({ spawn: () => { throw new Error('no'); }, platform: 'win32', tmp: d });
    await w.sweepOld();
    assert.deepStrictEqual([old, fresh, other].map((p) => fs.existsSync(p)), [false, true, true]);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
