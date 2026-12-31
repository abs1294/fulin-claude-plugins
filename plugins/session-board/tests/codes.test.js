'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// lib/codes.js: what a conversation is reached by; and the switch of a board conversation to bypass (lib/chat.js setBypass).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('sb-codes-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('a name made safe for a command line: one form of each letter, nothing invisible, never read as an option', () => {
  const { safeName } = require('../lib/codes');
  assert.strictEqual(safeName('S3-a\n b;"c" $d'), 'S3-a-b-c-d');
  assert.strictEqual(safeName('cafe\u0301\u200b\u0000😀x'), 'caféx');
  assert.ok(!safeName('--x3').startsWith('-'));
});

test('fixed names of before 0.22.0, taken from the collaborations there were, and written down once', () => {
  const Codes = require('../lib/codes');
  const id = (n) => '00000000-0000-4000-8000-00000000000' + n;
  const m = (s, name) => ({ sessionId: s, name });
  const old = { collabs: [{ id: 3, state: 'ended', members: [m(id(1), '合作3-A')] }, { id: 2, state: 'active', members: [m(id(1), '合作2-A'), m(id(2), '合作2 ; B')] }, { id: 1, state: 'ended', members: [m(id(1), '合作1-A'), m(id(3), '合作1-C')] }] };
  const ov = (k, d) => (k in old ? old[k] : d);
  assert.deepStrictEqual(Codes.book(ov).codes, { [id(1)]: '合作2-A', [id(3)]: '合作1-C', [id(2)]: '合作2-B' }, 'the one under way first; made safe');
  assert.ok(['合作3-A', '合作1-A', '合作2 ; B', '合作2-B'].every((x) => Codes.known(ov).has(x)), 'every name ever given is known as one');
  const oput = (k, v) => { old[k] = JSON.parse(JSON.stringify(v)); };
  assert.strictEqual(Codes.freeze(ov, oput), true);
  old.collabs[1].state = 'ended'; old.collabs[1].members.forEach((x) => { x.name = 'renamed'; });
  assert.strictEqual(Codes.book(ov).codes[id(1)], '合作2-A', 'the collaboration it came from ends: the same name');
  assert.ok(Codes.known(ov).has('合作2 ; B'), 'the old ones are still no titles');
  assert.strictEqual(Codes.freeze(ov, oput), false, 'once');
  assert.deepStrictEqual(Codes.book((k, d) => d), { n: 0, codes: {}, old: [] });
});


function fakeSpawn(log) {
  return (bin, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.stdin = Object.assign(new EventEmitter(), { written: [], write(s) { this.written.push(JSON.parse(s)); return true; }, end() { p.emit('exit', 0); } });
    p.kill = () => { p.killed = true; p.emit('exit', null); };
    p.out = (o) => p.stdout.emit('data', JSON.stringify(o) + '\n');
    log.push({ args, p }); return p;
  };
}
test('setBypass: an idle conversation\'s next process runs in bypass; a busy one changes once its turn is over', () => {
  const log = []; const ch = new Channels(path.join(tmp(), 'c.json'), { spawn: fakeSpawn(log), transcriptOf: () => null });
  const c = ch.create(tmp());
  ch.send(c.sessionId, '一');
  assert.ok(!log[0].args.includes('--dangerously-skip-permissions'));
  log[0].p.out({ type: 'result', is_error: false });   // idle
  assert.deepStrictEqual(ch.setBypass(c.sessionId, true), { ok: true, now: true });
  assert.ok(log[0].p.killed, 'the idle process ended');
  ch.send(c.sessionId, '二');
  assert.ok(log[1].args.includes('--dangerously-skip-permissions'), 'the next one runs in bypass');
  // busy: kept until the turn is over
  assert.deepStrictEqual(ch.setBypass(c.sessionId, false), { ok: true, now: false });
  assert.ok(!log[1].p.killed, 'not cut off mid-turn');
  log[1].p.out({ type: 'result', is_error: false });
  assert.ok(log[1].p.killed, 'ended when the turn was over');
  ch.send(c.sessionId, '三');
  assert.ok(!log[2].args.includes('--dangerously-skip-permissions'));
  assert.strictEqual(ch.setBypass('nope', true).ok, false);
});

test('a conversation\'s fixed name: its folder and the first 8 of its id - the same every time, on Windows and on a Mac', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  const cases = [
    ['20e5fceb-13be-4994-ada6-434e92bfd5b7', 'C:\\Users\\User\\Claude\\fulin-claude-plugins', 'fulin-claude-plugins-20e5fceb'],
    ['24D45C77-3486-4b80-92c1-0413c43b6aaa', 'C:\\Users\\User\\Claude\\新光\\HQ\\', 'HQ-24d45c77'],
    ['402a55bd-b16b-4ff2-8a43-effd8dcf6d5d', '/Users/j/My Folder (2)', 'My-Folder-2-402a55bd'],
    ['402a55bd-b16b-4ff2-8a43-effd8dcf6d5d', '/Users/j/' + 'a'.repeat(60), 'a'.repeat(40) + '-402a55bd'],
    ['402a55bd-b16b-4ff2-8a43-effd8dcf6d5d', '/Users/j/$(rm)', 'rm-402a55bd'],
    ['402a55bd-b16b-4ff2-8a43-effd8dcf6d5d', '/', 'x-402a55bd'],
    ['not-an-id', 'C:\\x', ''],
    ['402a55bd-b16b-4ff2-8a43-effd8dcf6d5d', '', ''],
  ];
  for (const [sid, cwd, want] of cases) assert.strictEqual(Codes.fixed(sid, cwd), want, cwd);
  assert.strictEqual(Codes.fixed(cases[0][0], cases[0][1]), Codes.fixed(cases[0][0], cases[0][1] + '\\'), 'a trailing separator is the same folder');
});

test('a name goes along with a conversation that goes on under another id; each one left behind has a name of its own', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  let st = {}; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002', C = 'cccccccc-0000-4000-8000-000000000003';
  const name = Codes.fixed(A, 'C:\\w\\proj');
  assert.strictEqual(Codes.carry(value, put, A, B, name), name);
  assert.strictEqual(Codes.carry(value, put, B, C, Codes.kept(value, B)), name);
  const left = [Codes.kept(value, A), Codes.kept(value, B), Codes.kept(value, C)];
  assert.deepStrictEqual(left, [name + '-old-aaaaaaaa', name + '-old-bbbbbbbb', name]);
  assert.strictEqual(new Set(left).size, 3, 'no two alike');
  assert.strictEqual(Codes.kept(value, 'dddddddd-x'), '', 'none written down');
  // (written straight into the settings here, past the functions that refresh the cache: read through a new reader)
  put('sessionCodes', { n: 1, codes: { [A]: 'S1-A' }, old: [] }); assert.strictEqual(Codes.kept((k, d) => value(k, d), A), '', 'one of the old forms: not used');
});

test('a name the board uses is written down first: known as the board\'s from then on; one taken already gets more of its id', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  let st = {}; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const A = 'abcdef01-1111-4000-8000-000000000001', B = 'abcdef01-2222-4000-8000-000000000002';
  assert.strictEqual(Codes.remember(value, put, A, 'proj-abcdef01'), 'proj-abcdef01');
  assert.strictEqual(Codes.remember(value, put, B, 'proj-abcdef01'), 'proj-abcdef01-22224000', 'the same name for another: its own, at once');
  assert.strictEqual(Codes.remember(value, put, A, 'proj-abcdef01'), 'proj-abcdef01', 'asked again: the same');
  assert.ok(['proj-abcdef01', 'proj-abcdef01-22224000'].every((n) => Codes.known(value).has(n)), 'both known as the board\'s');
  put('sessionCodes', Object.assign(Codes.book(value), { codes: Object.assign(Codes.book(value).codes, { [A]: 'S1-A' }) }));
  Codes.remember(value, put, A, 'proj-abcdef01');
  assert.ok(Codes.known(value).has('S1-A') && Codes.known(value).has('proj-abcdef01'), 'the one it had before: still known');
});

test('a copy of a conversation (its transcript begins with the original\'s name as a title): that name is not its title', () => {
  const Codes = require('../lib/codes'), S = require('../lib/sessions'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
  let st = {}; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const ORIG = 'a1b2c3d4-1111-4000-8000-000000000001', COPY = 'c9d8e7f6-2222-4000-8000-000000000002';
  Codes.remember(value, put, ORIG, 'proj-a1b2c3d4'); Codes.remember(value, put, COPY, 'proj-c9d8e7f6');   // (each written down when it was started)
  const d = tmpDir('sb-fork-'), f = path.join(d, COPY + '.jsonl'), t = (prop, v) => JSON.stringify({ type: prop === 'customTitle' ? 'custom-title' : 'ai-title', [prop]: v, sessionId: COPY });
  fs.writeFileSync(f, [t('customTitle', 'proj-a1b2c3d4'), '{"type":"user","message":"x"}', t('aiTitle', '分身自己的標題'), t('customTitle', 'proj-c9d8e7f6')].join('\n') + '\n');
  const r = S.lastTitles(f, { ignore: Codes.known(value) });
  assert.deepStrictEqual([r.custom, r.ai], [null, '分身自己的標題']);
  fs.rmSync(d, { recursive: true, force: true });
});

test('the tries at a name of its own cannot run out on one taken: the last carries the whole of its id', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  let st = {}; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const X = 'abcdef01-1111-2222-3333-444455556666', rest = '111122223333444455556666';
  const others = ['abcdef01-9999-4000-8000-000000000001', 'abcdef01-9999-4000-8000-000000000002', 'abcdef01-9999-4000-8000-000000000003', 'abcdef01-9999-4000-8000-000000000004'];
  ['base', 'base-' + rest.slice(0, 8), 'base-' + rest.slice(0, 16), 'base-' + rest].forEach((n, i) => { const b = Codes.book(value); b.codes[others[i]] = n; put('sessionCodes', b); });
  const got = Codes.remember(value, put, X, 'base');
  assert.ok(!['base', 'base-' + rest.slice(0, 8), 'base-' + rest.slice(0, 16), 'base-' + rest].includes(got), got);
  assert.strictEqual(new Set(Object.values(Codes.book(value).codes)).size, 5, 'five sessions, five names');
});

test('every name of its own is of the form the board knows as its own (read back the same, not written again); one left behind never clashes', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  let st = {}, writes = 0; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { writes++; st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const ids = ['abcdef01-1111-2222-3333-444455556666', 'abcdef01-1111-2222-3333-777788889999', 'abcdef01-1111-2222-aaaa-bbbbccccdddd', 'abcdef01-1111-2222-3333-444455550000', 'abcdef01-zz'];
  const got = ids.map((id) => Codes.remember(value, put, id, 'base-abcdef01'));
  assert.strictEqual(new Set(got).size, ids.length, got.join(' '));
  for (const [i, id] of ids.entries()) assert.strictEqual(Codes.kept((k, d) => value(k, d), id), got[i], 'read back as its own: ' + got[i]);
  const w = writes; ids.forEach((id) => Codes.remember(value, put, id, 'base-abcdef01')); assert.strictEqual(writes, w, 'asked again: nothing written');
  // A to B, then B to C, A and B alike in their first 8: the two left behind are told apart
  const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'aaaaaaaa-0000-4000-8000-000000000002', C = 'cccccccc-0000-4000-8000-000000000003';
  Codes.carry(value, put, A, B, 'p-aaaaaaaa'); Codes.carry(value, put, B, C, 'p-aaaaaaaa');
  const left = [A, B, C].map((id) => Codes.kept((k, d) => value(k, d), id));
  assert.strictEqual(new Set(left).size, 3, left.join(' '));
  assert.strictEqual(left[2], 'p-aaaaaaaa');
});

test('an id of another form, longer: the tries end on numbers, every name made read back as the board\'s; carry keeps the name the new id had', () => {
  const Codes = require('../lib/codes'), assert = require('node:assert');
  let st = {}; const value = (k, d) => (k in st ? st[k] : d), put = (k, v) => { st = Object.assign({}, st, { [k]: JSON.parse(JSON.stringify(v)) }); };
  const long = 'abcdef01' + 'a'.repeat(40), other = 'abcdef01-1111-4000-8000-000000000001';
  Codes.remember(value, put, other, 'p-abcdef01');
  for (const k of [8, 16, 24]) { const b = Codes.book(value); b.codes['x' + k] = 'p-abcdef01-' + 'a'.repeat(k); put('sessionCodes', b); }
  const got = Codes.remember(value, put, long, 'p-abcdef01');
  assert.strictEqual(got, 'p-abcdef01-n2');
  assert.strictEqual(Codes.kept((k, d) => value(k, d), long), got);
  const T = 'eeeeeeee-0000-4000-8000-000000000009'; Codes.remember(value, put, T, 'p-eeeeeeee');
  Codes.carry(value, put, other, T, 'p-abcdef01');
  assert.ok(Codes.known((k, d) => value(k, d)).has('p-eeeeeeee'), 'the name T had before: still known');
  assert.strictEqual(Codes.kept((k, d) => value(k, d), T), 'p-abcdef01');
});

test('every name a member of a collaboration was seen under finds it, and says whose it was; one of two is nobody\'s', () => {
  const v = { collabs: [{ id: 1, members: [{ sessionId: 'a', name: 'S1-A', seenName: 'seen-a', names: ['more-a', 'both'] }, { sessionId: 'b', name: 'S1-B', names: ['both'] }] }], sessionCodes: { n: 0, codes: { c: 'work-1a2b3c4d' } } }, value = (k, d) => (k in v ? v[k] : d);
  assert.deepStrictEqual(require('../lib/codes').also(value, 'a'), ['S1-A', 'seen-a', 'more-a', 'both']);
  assert.deepStrictEqual(['S1-A', 'seen-a', 'both', 'work-1a2b3c4d', 'x'].map((n) => require('../lib/codes').whose(value, n)), ['a', 'a', '', 'c', '']);
});
