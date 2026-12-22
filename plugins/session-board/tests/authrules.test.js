'use strict';
// Authorizations remembered (lib/authrules.js) and how a board conversation is given them (lib/chat.js _start).
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const A = require('../lib/authrules');
const { Channels } = require('../lib/chat');

const store = () => { const m = new Map(); return { value: (k, d) => (m.has(k) ? JSON.parse(m.get(k)) : d), setValue: (k, v) => { m.set(k, JSON.stringify(v)); return true; }, m }; };

test('add, list, remove; what a folder is given', () => {
  const s = store();
  assert.deepStrictEqual(A.list(s.value), []);
  assert.strictEqual(A.add(s.value, s.setValue, { text: 'ab' }).ok, false, 'too short');
  assert.strictEqual(A.add(s.value, s.setValue, { text: 'x'.repeat(601) }).ok, false, 'too long');
  assert.strictEqual(A.add(s.value, s.setValue, { text: '$defaults' }).ok, false, 'not one of Claude Code\'s own words');
  const a = A.add(s.value, s.setValue, { text: '  寄信給 \n 王小明（wang@example.com）  ', cwd: 'C:\\Work\\Proj\\' });
  assert.ok(a.ok && a.rule.id && a.rule.text === '寄信給 王小明（wang@example.com）', JSON.stringify(a));
  const b = A.add(s.value, s.setValue, { text: '把 main 強制推到 origin' });
  assert.ok(b.ok && b.rule.cwd === '');
  const again = A.add(s.value, s.setValue, { text: '寄信給 王小明（wang@example.com）', cwd: process.platform === 'win32' ? 'c:/work/proj' : 'C:/Work/Proj' });
  assert.ok(again.ok && again.again && again.rule.id === a.rule.id, 'the same one, the same folder however written: not twice');
  assert.strictEqual(A.list(s.value).length, 2);
  assert.deepStrictEqual(A.forCwd(s.value, process.platform === 'win32' ? 'C:/work/proj' : 'C:/Work/Proj'), ['寄信給 王小明（wang@example.com）（只限資料夾 C:\\Work\\Proj\\）', '把 main 強制推到 origin']);
  assert.deepStrictEqual(A.forCwd(s.value, 'C:/work/other'), ['把 main 強制推到 origin']);
  assert.deepStrictEqual(JSON.parse(A.settingsArg(A.forCwd(s.value, 'C:/work/other'))), { autoMode: { allow: ['$defaults', '把 main 強制推到 origin'] } });
  assert.strictEqual(A.settingsArg([]), '');
  assert.strictEqual(A.remove(s.value, s.setValue, 'nope').ok, false);
  assert.ok(A.remove(s.value, s.setValue, b.rule.id).ok);
  assert.deepStrictEqual(A.forCwd(s.value, 'C:/work/other'), []);
  s.m.set(A.KEY, JSON.stringify([{ id: 1, text: 'x' }, null, 'junk', { id: 'k', text: '  ' }]));
  assert.deepStrictEqual(A.list(s.value), [], 'what is not a rule is not read');
});

test('the folder: the root kept, its case told apart except on Windows', () => {
  assert.strictEqual(A.norm('/'), '/');
  assert.strictEqual(A.norm('/work/Foo//'), process.platform === 'win32' ? '/work/foo' : '/work/Foo');
  assert.strictEqual(A.norm('C:\\Work\\'), process.platform === 'win32' ? 'c:/work' : 'C:/Work');
  // a drive's root keeps its slash: C: alone is that drive's current folder, not its root (review 2026-12-08)
  const w = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  assert.strictEqual(A.norm('C:\\'), w('C:/')); assert.strictEqual(A.norm('C:/'), w('C:/')); assert.strictEqual(A.norm('C:'), w('C:'));
  assert.notStrictEqual(A.norm('C:\\'), A.norm('C:'));
  const s = store();
  A.add(s.value, s.setValue, { text: '只在根目錄的授權', cwd: '/' });
  assert.deepStrictEqual(A.forCwd(s.value, '/'), ['只在根目錄的授權（只限資料夾 /）'], 'one for the root reaches the root');
  A.add(s.value, s.setValue, { text: '只在 Foo 的授權', cwd: '/work/Foo' });
  assert.strictEqual(A.forCwd(s.value, '/work/foo').length, process.platform === 'win32' ? 1 : 0);
});

test('not more than the command line takes: adding stops at MAX_ALL, and the value given stays under it', () => {
  const s = store(), long = (i) => String(i).padStart(3, '0') + '　' + '授'.repeat(590);
  let n = 0, last;
  for (; n < 100; n++) { last = A.add(s.value, s.setValue, { text: long(n) }); if (!last.ok) break; }
  assert.ok(n > 5 && n < 30 && /太長/.test(last.error), n + ' ' + JSON.stringify(last));
  assert.ok(A.settingsArg(A.forCwd(s.value, 'C:/x')).length <= A.MAX_ALL + 100);
  // (one folder's own count with every folder's; another folder's not)
  const t = store();
  for (let i = 0; i < 12; i++) assert.ok(A.add(t.value, t.setValue, { text: long(i), cwd: i % 2 ? 'C:/a' : 'C:/b' }).ok, String(i));
  assert.ok(A.add(t.value, t.setValue, { text: long(99), cwd: 'C:/c' }).ok, 'another folder: room still');
  // a list kept from before the limit: the newest that fit, so the conversation still starts
  const many = Array.from({ length: 100 }, (_, i) => long(i)), v = JSON.parse(A.settingsArg(many));
  assert.ok(JSON.stringify(v).length <= A.MAX_ALL + 100 && v.autoMode.allow[0] === '$defaults' && v.autoMode.allow[v.autoMode.allow.length - 1] === long(99));
  const f = A.fitRules(many); assert.ok(f.dropped > 50 && f.kept.length + f.dropped === 100 && f.kept[f.kept.length - 1] === long(99), JSON.stringify([f.dropped, f.kept.length]));
  assert.deepStrictEqual(A.fitRules(['一條']), { kept: ['一條'], dropped: 0 });
  // where it happens, for the settings page: written into the settings by hand past the limit
  assert.deepStrictEqual(A.overLimit(s.value), [], 'added through add: never past it');
  const h = store(); h.setValue(A.KEY, many.map((text, i) => ({ id: 'h' + i, text, cwd: i < 3 ? 'C:/one' : '' })));
  const ov = A.overLimit(h.value);
  assert.deepStrictEqual(ov.map((o) => [o.cwd, o.total, o.dropped === A.fitRules(A.forCwd(h.value, o.cwd)).dropped]), [['', 97, true]], 'those of every folder too long: said once, not again for each folder');
  const g = store(); g.setValue(A.KEY, many.map((text, i) => ({ id: 'g' + i, text, cwd: i < 2 ? '' : 'C:/one' })));
  assert.deepStrictEqual(A.overLimit(g.value).map((o) => [o.cwd, o.total]), [['C:/one', 100]], 'one folder too long: that folder');
  // counted as the command line has it: a sentence of quotes and backslashes takes far more than its length
  assert.ok(A.wide('"\\"\\') > 4 * 3, String(A.wide('"\\"\\')));
  const q = store(), quotes = '"\\'.repeat(299) + '授';   // 599 characters, each " and \ written four times or so
  let m = 0; for (; m < 100; m++) if (!A.add(q.value, q.setValue, { text: quotes + m }).ok) break;
  assert.ok(m < 10, 'stopped far sooner than plain sentences: ' + m);
  const cl = A.settingsArg(A.forCwd(q.value, 'C:/x')), onCmd = cl.length + (cl.match(/["\\]/g) || []).length;
  assert.ok(onCmd <= A.MAX_ALL + 200, 'what Windows is handed stays near the limit: ' + onCmd);
});

test('a board conversation is started with them (--settings), and started again when they change', () => {
  const d = tmpDir('auth-'), log = [];
  const spawn = (bin, args, opts) => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = Object.assign(new EventEmitter(), { write() { return true; }, end() { p.ended = true; p.emit('exit', 0); } }); p.kill = () => p.emit('exit', null); log.push({ args, p }); return p; };
  let rules = [];
  const ch = new Channels(path.join(d, 'channels.json'), { spawn, transcriptOf: () => null, authFor: (cwd) => (cwd === d ? rules : []) });
  const c = ch.create(d);
  ch.send(c.sessionId, '一');
  assert.ok(!log[0].args.includes('--settings'), 'nothing remembered: nothing given');
  log[0].p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\n');
  assert.strictEqual(ch.status(c), 'idle');
  rules = ['把 main 強制推到 origin'];
  assert.strictEqual(ch.restartQuiet('C:/somewhere/else'), 0, 'another folder: left as it is');
  assert.strictEqual(ch.restartQuiet(d), 1);
  assert.ok(log[0].p.ended);
  ch.send(c.sessionId, '二');
  const i = log[1].args.indexOf('--settings');
  assert.ok(i > 0, 'started again with them');
  assert.deepStrictEqual(JSON.parse(log[1].args[i + 1]), { autoMode: { allow: ['$defaults', '把 main 強制推到 origin'] } });
  // more than the command line takes (written into the settings by hand): the newest given, and the conversation told
  const errs = []; ch.subscribe(c.sessionId, Object.assign(new EventEmitter(), { write: (s) => { const m = /^data: (.*)\n\n$/.exec(String(s)); if (m) { const e = JSON.parse(m[1]); if (e.type === 'error') errs.push(e.text); } return true; }, end() {} }));
  log[1].p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\n');
  rules = Array.from({ length: 40 }, (_, k) => k + '　' + '授'.repeat(590));
  assert.strictEqual(ch.restartQuiet(d), 1);
  ch.send(c.sessionId, '三');
  const j = log[2].args.indexOf('--settings'), given = JSON.parse(log[2].args[j + 1]).autoMode.allow;
  assert.ok(given.length > 2 && given.length < 41 && given[given.length - 1] === rules[39], String(given.length));
  assert.ok(errs.some((t) => /記住的授權加起來太長/.test(t) && t.includes('較舊的 ' + (41 - given.length) + ' 條')), JSON.stringify(errs));
  // told once, not at every start; and when not one fits (a rule alone past the limit, written by hand)
  const n0 = errs.length;
  log[2].p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\n');
  assert.strictEqual(ch.restartQuiet(d), 1); ch.send(c.sessionId, '四');
  assert.strictEqual(errs.length, n0, 'the same cut: not said again');
  log[3].p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\n');
  rules = ['x'.repeat(13000)];
  assert.strictEqual(ch.restartQuiet(d), 1); ch.send(c.sessionId, '五');
  assert.ok(!log[4].args.includes('--settings'), 'nothing that fits: nothing given');
  assert.ok(errs.length === n0 + 1 && /一條都沒帶到/.test(errs[n0]), JSON.stringify(errs.slice(n0)));
  ch.shutdown && ch.shutdown();
});
