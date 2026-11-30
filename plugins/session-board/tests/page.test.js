'use strict';
// The page's own rules that no request shows: when a reply counts as read (public/index.html sawIt, sawOpen, atScreen).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const from = page.indexOf('const SEEN_PX'), end = page.indexOf('\n/* ── files mentioned', from);
const make = () => {
  // (sc: the conversation's scroll box - at its end unless a test moves it)
  const g = { now: 1000000, calls: [], polls: 0, sc: { scrollHeight: 5000, scrollTop: 4600, clientHeight: 400 }, active: 'A', row: { owner: 'board', group: 'yours', status: 'idle' }, ok: true, Promise };
  g.document = { hidden: false, querySelector: () => g.sc };
  g.Date = { now: () => g.now }; g.cur = () => g.row; g.poll = async () => { g.polls++; };
  g.api = (p, b) => { g.calls.push(b.sessionId); return g.ok ? Promise.resolve({}) : Promise.reject(new Error('x')); };
  vm.createContext(g); vm.runInContext(page.slice(from, end) + '\n;this.sawIt = sawIt; this.sawOpen = sawOpen; this.atScreen = atScreen;', g);
  return g;
};
const settle = () => new Promise((r) => setTimeout(r, 5));

test('a reply that came while nobody was at the page stays new, until somebody is', async () => {
  const g = make();
  g.sawIt('A'); assert.deepStrictEqual(g.calls, [], 'the page merely stands open on it');
  g.now += 3600000; g.atScreen(); await settle(); assert.deepStrictEqual([g.calls, g.polls], [['A'], 1], 'back: read');
  g.row = { owner: 'board', group: 'quiet', status: 'idle' }; for (let i = 0; i < 100; i++) g.atScreen(); await settle();
  assert.strictEqual(g.calls.length, 1, 'nothing new: nothing asked, however much the mouse moves');
});
test('at the page as it comes: read at once; another conversation, one at work, a terminal, a hidden page: not', async () => {
  const g = make(); g.row = null; g.atScreen(); g.now += 2000; g.sawIt('A'); await settle(); assert.deepStrictEqual(g.calls, ['A']);
  for (const row of [null, { owner: 'terminal', group: 'yours', status: 'idle' }, { owner: 'board', group: 'yours', status: 'waiting' }]) { const x = make(); x.row = row; x.atScreen(); await settle(); assert.deepStrictEqual(x.calls, [], JSON.stringify(row)); }
  const h = make(); h.document.hidden = true; h.atScreen(); await settle(); assert.deepStrictEqual(h.calls, []);
  h.document.hidden = false; h.atScreen(); await settle(); assert.deepStrictEqual(h.calls, ['A'], 'shown again');
});
test('one that came while the page was cut off, and an answer that failed: the list says it is new, so it is asked again', async () => {
  const g = make(); g.ok = false; g.atScreen(); await settle(); g.ok = true; g.atScreen(); await settle();
  assert.deepStrictEqual(g.calls, ['A', 'A']);
  const busy = make(); busy.api = (p, b) => { busy.calls.push(b.sessionId); return new Promise(() => {}); }; for (let i = 0; i < 50; i++) busy.atScreen();
  assert.strictEqual(busy.calls.length, 1, 'one at a time');
});

test('a reply below what you are reading is not read by a move of the mouse; it is once you are down at it', async () => {
  // (asked 2026-11-29: "why is it read - my screen stayed where it was")
  const g = make(); g.sc.scrollTop = 0;
  g.atScreen(); await settle(); assert.deepStrictEqual(g.calls, [], 'scrolled up reading what came before: not read');
  g.sc.scrollTop = 4600 - 20; g.atScreen(); await settle(); assert.deepStrictEqual(g.calls, ['A'], 'down at the end (within SEEN_PX): read');
  const far = make(); far.sc.scrollTop = 4600 - 25; far.atScreen(); await settle(); assert.deepStrictEqual(far.calls, [], 'just short of it: not yet');
  const none = make(); none.sc = null; none.atScreen(); await settle(); assert.deepStrictEqual(none.calls, ['A'], 'no conversation box drawn (another view): as before');
});

test('a reply that grows while the page is not looked at is not followed down: on return it is there from its start, not read', () => {
  // (asked 2026-11-29: "I stood on it, went to another tab, the reply kept growing - and it was taken as read")
  const line = page.slice(page.indexOf('const nearBottom = '), page.indexOf('\n', page.indexOf('const nearBottom = ')));
  const g = { sc: { scrollHeight: 5000, scrollTop: 4560, clientHeight: 400 }, document: { hidden: false } };
  g.$ = () => g.sc; vm.createContext(g); vm.runInContext(line + '\n;this.nearBottom = nearBottom;', g);
  assert.strictEqual(g.nearBottom(), true, 'at the end, looked at: followed');
  g.document.hidden = true; assert.strictEqual(g.nearBottom(), false, 'another tab: not followed');
  g.sc = null; assert.strictEqual(g.nearBottom(), true, 'nothing drawn: as before');
});

test('a picture or file taken off by its mark comes back by it; put back, its mark out again takes it off again', () => {
  const a = page.indexOf('const marksGone = new Map();'), b = page.indexOf('const FILE_LINES', a);
  const g = { pendingImgs: new Map(), pendingFiles: new Map(), active: null, $: () => null };
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.syncMarks = syncMarks; this.marksGone = marksGone; this.nextTag = nextTag;', g);
  const A = { tag: 1 }, B = { tag: 2 };
  g.pendingImgs.set('S', [A, B]);
  g.syncMarks('S', 'x［圖1］［圖2］');
  g.syncMarks('S', 'x［圖2］'); assert.deepStrictEqual(g.pendingImgs.get('S').map((x) => x.tag), [2], 'its mark out: off');
  g.syncMarks('S', 'x［圖2］［圖1］'); assert.deepStrictEqual(g.pendingImgs.get('S').map((x) => x.tag), [1, 2], 'its mark back: back');
  // one never seen with its mark (the box drawn again without it), taken off with × and put back by its mark: out again, off again
  const C = { tag: 3, markSeen: false }; g.pendingImgs.set('T', []); g.marksGone.set('T', [{ kind: 'img', x: C }]);
  g.syncMarks('T', '［圖3］'); assert.deepStrictEqual(g.pendingImgs.get('T').map((x) => x.tag), [3]);
  g.syncMarks('T', ''); assert.deepStrictEqual(g.pendingImgs.get('T').map((x) => x.tag), [], 'off again');
  assert.strictEqual(g.nextTag('T', 'img', []), 1, 'the least free number'); g.pendingImgs.set('U', [{ tag: 1 }, { tag: 3 }]); assert.strictEqual(g.nextTag('U', 'img', g.pendingImgs.get('U')), 2);
});

test('what takes a moment goes along with its conversation; one begun later, in the old one opened again, does not', async () => {
  const a = page.indexOf('const underWay = new Set();'), b = page.indexOf('function leaveIfEmpty(', a);
  const g = { active: null, sessions: [], unstarted: [], draftNow: new Map(), draftTimers: new Map(), draftShown: new Set(), toldHeld: new Map(), saved: [], clearTimeout, $: () => null };
  for (const k of ['pendingImgs', 'pendingFiles', 'marksGone', 'carry', 'stashMem', 'stashSaid', 'uploading']) g[k] = new Map();
  g.saveDraft = async (sid, t) => { g.saved.push([sid, t]); };
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.holdOn = holdOn; this.moveHeld = moveHeld;', g);
  let go; const up = g.holdOn('OLD', async (at) => { await new Promise((r) => { go = r; }); g.pendingFiles.set(at.sid, ['f']); });
  g.draftNow.set('OLD', '打到一半'); g.uploading.set('OLD', 1); g.marksGone.set('OLD', [{ kind: 'img', x: { tag: 1 } }]); await g.moveHeld('OLD', 'NEW'); go(); await up;
  assert.deepStrictEqual([...g.marksGone.keys()], ['NEW'], 'what was taken off by its mark goes along too');
  assert.deepStrictEqual([[...g.pendingFiles.keys()], [...g.uploading.keys()], g.saved], [['NEW'], ['NEW'], [['NEW', '打到一半']]]);
  await g.holdOn('OLD', async (at) => { g.pendingFiles.set(at.sid, ['g']); });
  assert.deepStrictEqual([...g.pendingFiles.keys()], ['NEW', 'OLD'], 'its own');
});
