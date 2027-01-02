'use strict';
require('./_nocli');
// The page's own rules that no request shows: when a reply counts as read (public/index.html sawIt, sawOpen, atScreen).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');

test('the page script parses whole: a syntax error anywhere leaves the board dead, however green string checks are', () => {
  // every inline script, with or without attributes; one loaded by src= or of a non-JS type is not run as this page's code
  const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\bsrc\s*=/i.test(m[1]) && (!/\btype\s*=/i.test(m[1]) || /\btype\s*=\s*["']?(text\/javascript|module|application\/javascript)/i.test(m[1]))).map((m) => m[2]);
  assert.ok(scripts.length >= 1, 'the page carries its script');
  for (const src of scripts) new vm.Script(src);   // throws on any syntax error, as the browser would refuse the lot
});
const from = page.indexOf('const SEEN_PX'), end = page.indexOf('\n/* ── files mentioned', from);
const make = () => {
  // (sc: the conversation's scroll box - at its end unless a test moves it)
  const g = { tour: null, now: 1000000, calls: [], polls: 0, sc: { scrollHeight: 5000, scrollTop: 4600, clientHeight: 400 }, active: 'A', row: { owner: 'board', group: 'yours', status: 'idle', resultAt: 50, seenAt: 10 }, ok: true, Promise, AbortController, clearTimeout, setTimeout: (f, ms) => setTimeout(f, ms).unref() };
  g.document = { hidden: false, querySelector: () => g.sc };
  g.Date = { now: () => g.now }; g.cur = () => g.row; g.poll = async () => { g.polls++; };
  g.api = (p, b, signal) => { g.calls.push(b.sessionId); g.signal = signal; return g.ok ? Promise.resolve({ ok: true }) : Promise.reject(new Error('x')); };
  // (the conversation's connection opened again, and what it held read in - unless a test leaves it unanswered)
  g.chatGen = 1; g.liveStatus = ''; g.sessions = { find: () => g.row }; g.listens = 0; g.items = [1]; g.startAtMine = () => {}; g.answers = true; g.loadHistory = async () => { if (!g.answers) return false; g.drawn(); return true; }; g.listen = (sid) => { g.listens++; g.catchUp(sid); };
  vm.createContext(g); vm.runInContext(page.slice(from, end) + '\n;this.sawIt = sawIt; this.sawOpen = sawOpen; this.atScreen = atScreen; this.catchUp = catchUp; this.drawn = () => { unshown = null; }; this.shown = (x) => { shownAt = x; }; this.opening = (x) => { unshown = x; };', g);
  g.shown(50);   // (this page heard the turn end)
  return g;
};
const settle = () => new Promise((r) => setTimeout(r, 5));

test('a reply that came while nobody was at the page stays new, until somebody is', async () => {
  const g = make();
  g.sawIt('A'); assert.deepStrictEqual(g.calls, [], 'the page merely stands open on it');
  g.tour = {}; g.now += 3600000; g.atScreen(); await settle(); assert.deepStrictEqual(g.calls, [], 'the tour showing it is not you reading it');
  g.tour = null; g.atScreen(); await settle(); assert.deepStrictEqual([g.calls, g.polls], [['A'], 1], 'back: read');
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
  // (asked 2026-12-24: read, and still blue: an answer that never came held back every conversation's)
  busy.active = 'B'; busy.atScreen(); assert.deepStrictEqual(busy.calls, ['A', 'B'], 'another conversation is not held back by it');
  busy.active = 'A'; busy.now += 9999; busy.atScreen(); assert.strictEqual(busy.calls.length, 2, 'not yet given up');
  busy.now += 1; busy.atScreen(); assert.deepStrictEqual(busy.calls, ['A', 'B', 'A'], 'given up: asked again');
  const cut = make(); cut.api = (p, b, signal) => { cut.signal = signal; return new Promise(() => {}); }; cut.setTimeout = (f, ms) => { cut.waits = ms; cut.giveUp = f; }; cut.atScreen();
  assert.deepStrictEqual([cut.waits, cut.signal.aborted], [10000, false]); cut.giveUp(); assert.strictEqual(cut.signal.aborted, true, 'given up: the request itself is ended, not left holding a connection');
});
test('nothing is read before it is drawn: a conversation being opened, and a reply this page was never told of', async () => {
  // (asked 2026-12-24: 「我還沒讀，他的藍色標記就被清空」)
  const g = make(); g.answers = false; g.shown(0); g.opening('A'); g.sc = { scrollHeight: 400, scrollTop: 0, clientHeight: 400 };
  g.sawIt('A'); for (let i = 0; i < 20; i++) g.atScreen(); await settle();
  assert.deepStrictEqual(g.calls, [], 'still 讀取對話中…, as short as the box: not read'); assert.strictEqual(g.listens, 1, 'could not be read: tried again once, not at every move');
  g.now += 9999; g.atScreen(); await settle(); assert.strictEqual(g.listens, 1); g.answers = true; g.now += 1; g.atScreen(); await settle();
  assert.deepStrictEqual([g.listens, g.calls], [2, ['A']], '10 seconds on: tried again, drawn, read');
  // open and drawn, then a reply came while its connection was gone: read in first; long, its end is below - still new
  const h = make(); h.row.resultAt = 90; h.loadHistory = async () => { h.sc.scrollHeight = 9000; h.drawn(); return true; };
  h.atScreen(); await settle(); assert.deepStrictEqual([h.listens, h.calls], [1, []]); h.atScreen(); await settle(); assert.deepStrictEqual([h.listens, h.calls], [1, []], 'read in, not read by you');
  h.sc.scrollTop = 8600; h.atScreen(); await settle(); assert.deepStrictEqual(h.calls, ['A'], 'down at its end: read');
  // opened while it worked, the connection gone before the turn ended: the reply is newer than what was drawn (review 2026-12-25)
  const w = make(); w.shown(10); w.answers = false; w.atScreen(); await settle(); assert.deepStrictEqual([w.listens, w.calls], [1, []]);
  // yours for a step refused, nothing new in it: neither read nor connected again, however much the mouse moves
  const d = make(); d.row = { owner: 'board', group: 'yours', status: 'idle', blocked: true, resultAt: 50, seenAt: 60 }; for (let i = 0; i < 200; i++) { d.now += 100; d.atScreen(); await null; } await settle();
  assert.deepStrictEqual([d.listens, d.calls], [0, []]);
  // its turn ended a moment ago: the transcript may not hold it yet - what is read now is not taken for all of it
  let due = null, reads = 0;
  const ended = () => { due = null; reads = 0; const l = make(); l.setTimeout = (f, ms) => { if (ms === 4000) due = f; }; l.row = { owner: 'board', group: 'yours', status: 'idle', resultAt: l.now - 1000, seenAt: 10 }; const read = l.loadHistory; l.loadHistory = () => { reads++; return read(); }; return l; };
  const l = ended();
  l.atScreen(); await settle(); l.atScreen(); await settle(); assert.deepStrictEqual([reads, l.calls, !!due], [1, [], true]);
  l.now += 4000; due(); await settle(); assert.deepStrictEqual([reads, l.calls], [2, ['A']], 'read again once it is there: then it is');
  // meanwhile another conversation, or this one opened again: that one is not read for it; you wrote on: what it writes is not drawn over
  for (const [what, go] of [['another', (x) => { x.active = 'B'; }], ['opened again', (x) => { x.chatGen++; }], ['at work', (x) => { x.liveStatus = 'busy'; }]]) { const x = ended(); x.atScreen(); await settle(); go(x); x.now += 4000; due(); await settle(); assert.deepStrictEqual([reads, x.calls], [1, []], what); }
  // a board not restarted since: its list has neither time - as before
  const o = make(); o.row = { owner: 'board', group: 'yours', status: 'idle' }; o.shown(0); o.atScreen(); await settle(); assert.deepStrictEqual([o.listens, o.calls], [0, ['A']]);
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
  for (const k of ['pendingImgs', 'pendingFiles', 'marksGone', 'markedWords', 'carry', 'stashMem', 'stashSaid', 'uploading']) g[k] = new Map();
  g.saveDraft = async (sid, t) => { g.saved.push([sid, t]); };
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.holdOn = holdOn; this.moveHeld = moveHeld;', g);
  let go; const up = g.holdOn('OLD', async (at) => { await new Promise((r) => { go = r; }); g.pendingFiles.set(at.sid, ['f']); });
  g.draftNow.set('OLD', '打到一半'); g.uploading.set('OLD', 1); g.marksGone.set('OLD', [{ kind: 'img', x: { tag: 1 } }]); await g.moveHeld('OLD', 'NEW'); go(); await up;
  assert.deepStrictEqual([...g.marksGone.keys()], ['NEW'], 'what was taken off by its mark goes along too');
  assert.deepStrictEqual([[...g.pendingFiles.keys()], [...g.uploading.keys()], g.saved], [['NEW'], ['NEW'], [['NEW', '打到一半']]]);
  await g.holdOn('OLD', async (at) => { g.pendingFiles.set(at.sid, ['g']); });
  assert.deepStrictEqual([...g.pendingFiles.keys()], ['NEW', 'OLD'], 'its own');
});

// goal2's runs in a conversation's background work (public/index.html goalsAsk, goalRunsMaybe, goalsTake)
const goalPart = () => {
  const a = page.indexOf('let goalRuns = ['), b = page.indexOf('async function loadStats', a);
  const g = { now: 5000000, active: 'A', draws: 0, asked: [], Promise, JSON, Array };
  g.Date = { now: () => g.now, parse: Date.parse };
  g.drawTasks = () => { g.draws++; };
  g.api = () => new Promise((ok) => g.asked.push(ok));
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.goalsAsk = goalsAsk; this.goalRunsMaybe = goalRunsMaybe; this.goalRunsOf = goalRunsOf; this.runs = () => goalRuns;', g);
  return g;
};
const runOf = (sid, extra) => Object.assign({ runId: 'r-' + sid, status: 'running', alive: true, parentSessionId: sid }, extra);
const answer = (runs) => ({ ok: true, data: { installed: true, runs } });

test('goal2 rows: switched while goal2 is asked - drawn for the conversation open when it answers', async () => {
  const g = goalPart();
  g.goalRunsMaybe(); g.active = 'B'; g.goalRunsMaybe();
  assert.strictEqual(g.asked.length, 1, 'one on its way: not asked twice');
  g.asked[0](answer([runOf('B')])); await settle();
  assert.deepStrictEqual([g.goalRunsOf('B').length, g.draws], [1, 1]);
});
test('goal2 rows: asked at most every 30 seconds; forced (after a stop) at once, and again after one on its way', async () => {
  const g = goalPart();
  g.goalRunsMaybe(); g.asked[0](answer([])); await settle();
  g.now += 10000; g.goalRunsMaybe(); assert.strictEqual(g.asked.length, 1, 'inside the 30 seconds');
  g.goalRunsMaybe(true); assert.strictEqual(g.asked.length, 2, 'forced');
  for (let i = 0; i < 10; i++) g.goalRunsMaybe(true);
  assert.strictEqual(g.asked.length, 2, 'one on its way: not asked over it');
  g.asked[1](answer([runOf('A')])); await settle();
  assert.strictEqual(g.asked.length, 3, 'asked once more after it - the stop may have come after it was asked');
  g.asked[2](answer([runOf('A', { alive: false, status: 'stopped', endedAt: new Date(g.now).toISOString() })])); await settle();
  assert.strictEqual(g.asked.length, 3, 'and no more');
  assert.deepStrictEqual(g.goalRunsOf('A').map((x) => x.status), ['stopped']);
});
test('goal2 rows: not answered, or goal2 not here - none shown, not the last answer kept', async () => {
  for (const bad of [null, { ok: false, data: {} }, { ok: true, data: { installed: false, runs: [] } }]) {
    const g = goalPart();
    g.goalRunsMaybe(); g.asked[0](answer([runOf('A')])); await settle();
    g.goalRunsMaybe(true); g.asked[1](bad); await settle();
    assert.deepStrictEqual([g.goalRunsOf('A').length, g.draws], [0, 2], JSON.stringify(bad));
  }
});
test('goal2 rows: the pages that ask share one on its way; a fresh ask is its own, and an older answer never overwrites it', async () => {
  const g = goalPart();
  const one = g.goalsAsk(), two = g.goalsAsk();
  assert.strictEqual(one, two); assert.strictEqual(g.asked.length, 1);
  const fresh = g.goalsAsk(true); assert.strictEqual(g.asked.length, 2);
  g.asked[1](answer([runOf('A', { alive: false, status: 'stopped', endedAt: new Date(g.now).toISOString() })])); await fresh;
  g.asked[0](answer([runOf('A')])); await one;
  assert.deepStrictEqual(g.runs().map((x) => x.status), ['stopped'], 'asked before the fresh one: not taken');
  assert.deepStrictEqual((await one).data.runs.map((x) => x.status), ['stopped'], 'who shared the older ask is handed the newer answer');
});
test('goal2 rows: an error while an answer is drawn does not leave the asking stuck', async () => {
  const g = goalPart(); g.console = { error() {} };
  let once = true; g.drawTasks = () => { if (once) { once = false; throw new Error('drawn wrong'); } g.draws++; };
  const p = g.goalsAsk(); g.asked[0](answer([runOf('A')])); await p; await settle();
  g.goalRunsMaybe(true); assert.strictEqual(g.asked.length, 2, 'asked again');
  g.asked[1](answer([])); await settle(); assert.strictEqual(g.draws, 1);
});

test('on a phone, 對話 hides the side\'s limits but not their copy in 更多 (a .side-quota too)', () => {
  // (asked 2026-12-02: 更多 opened from 對話 had no limits in it - the rule that hides the side's hid the copy with it)
  const rules = page.split('\n').filter((l) => l.includes('list-tab') && l.includes('.side-quota') && /display:\s*none/.test(l));
  assert.ok(rules.length >= 1, 'the rule is there');
  for (const l of rules) assert.match(l, /\.side-quota:not\(\.more-quota\)/, l.trim());
});

test('waiting on you and done for you to look at are told apart: amber and blue, and their words', () => {
  // (asked 2026-12-02: 「等我回應」跟「做完了等我看」 drawn the same - one amber dot for both)
  const from = page.indexOf('const reviewOf = '), end = page.indexOf('\n', page.indexOf('const statusText = ', from));
  assert.ok(from > 0 && end > from, 'the two rules are there, side by side');
  const g = { STATUS: { waiting: '等你回應', busy: '執行中', background: '背景工作中', idle: '做完了', unknown: '狀態不明' } };
  vm.createContext(g); vm.runInContext(page.slice(from, end) + '\n;this.reviewOf = reviewOf; this.statusText = statusText;', g);
  const s = (status, owner, group = 'yours') => ({ status, owner, group });
  assert.deepStrictEqual([g.reviewOf(s('waiting', 'board')), g.statusText(s('waiting', 'board'))], ['', '等你回應'], 'waiting: amber');
  assert.deepStrictEqual([g.reviewOf(s('idle', 'board')), g.statusText(s('idle', 'board'))], [' review', '做完了，等你看'], 'done: blue');
  assert.deepStrictEqual([g.reviewOf(s('idle', 'terminal')), g.statusText(s('idle', 'terminal'))], [' review', '做完了，等你指示']);
  assert.strictEqual(g.reviewOf(s('idle', 'board', 'quiet')), '', 'not yours: neither');
  for (const st of ['busy', 'background', 'unknown', undefined]) assert.strictEqual(g.reviewOf(s(st, 'terminal')), '', 'not done: not blue - ' + st);
  // a schedule to come goes before 做完了, and after everything that is waiting or at work (asked 2026-12-25)
  const c = (status, o) => Object.assign(s(status, 'board'), { crons: [{ next: Date.now() + 3600000 }] }, o);
  assert.strictEqual(g.reviewOf(c('idle')), ' sched'); assert.match(g.statusText(c('idle')), /^排程中 · 下次 /);
  assert.match(g.statusText(c('idle', { group: 'quiet' })), /^排程中 · 下次 /);
  assert.deepStrictEqual(['waiting', 'busy', 'background'].map((st) => g.statusText(c(st))), ['等你回應', '執行中', '背景工作中']);
  assert.deepStrictEqual([g.reviewOf(c('idle', { blocked: true })), g.statusText(c('idle', { blocked: true }))], ['', '等你授權']);
  assert.match(page, /\.dot\.yours\.review \{ background: var\(--dot-done\)/, 'its dot in the done colour');
  assert.match(page, /\.item\.yours\.review \.m \{ color:/, 'and its words');
  assert.match(page, /reviewOf\(s\) && k !== 'wait' \? 'done' : 'wait'/, 'the rail too');
});

// the mic's words kept as given, so what you change before sending is offered to be remembered (voiceFinish, go)
const voicePart = ({ tidy = true, target = null } = {}) => {
  const a = page.indexOf('async function voiceFinish()'), b = page.indexOf('\n}\n', a) + 3;   // (that function only: what comes after it is another's)
  assert.ok(a > 0 && b > a, 'voiceFinish is there');
  const g = { setTimeout, clearTimeout, AbortController, TextDecoder, TextEncoder, JSON, Promise, TOKEN: 't', put: null };
  g.voice = { sid: 'S', state: 'listening', rec: null, mode: 'browser', target, heard: '哥特 push 一下', base: '先', tail: '好', failed: '', alts: [] };
  g.voiceNotes = new Map();
  g.prefs = () => ({ voiceTidy: tidy });
  g.say = () => {}; g.voiceLockNow = () => {}; g.drawVoiceNotes = () => {};
  g.voicePut = (t) => { g.put = t; };
  g.voiceJoin = (base, said) => base + said;
  g.voiceFull = (t) => t + g.voice.tail;
  g.voiceContext = () => ({}); g.voiceUnmark = (t) => ({ text: t, marks: [] });
  g.voiceNoEcho = (t) => t; g.voiceTaught = (m) => m; g.voicePlace = () => {}; g.voiceFollow = () => {};
  g.cur = () => ({ sessionId: 'S' }); g.$ = () => null;
  g.fetch = async () => ({ ok: true, body: { getReader: () => { let done = false; return { read: async () => done ? { done: true } : (done = true, { done: false, value: new TextEncoder().encode(JSON.stringify({ done: true, text: '哥特 push 一下', taught: [] }) + '\n') }) }; } } });
  vm.createContext(g); vm.runInContext(page.slice(a, b) + '\n;this.voiceFinish = voiceFinish;', g);
  return g;
};

test('the mic\'s words are kept as given with 自動排版 off too, so a correction is still offered to be remembered', async () => {
  // (2026-12-10: with tidying off the 記住 card never came - the words given were never kept, so sending learned nothing)
  const off = voicePart({ tidy: false }); await off.voiceFinish();
  assert.strictEqual(off.put, '先哥特 push 一下');
  assert.deepStrictEqual({ ...off.voice.given }, { sid: 'S', text: '先哥特 push 一下好' }, 'the whole box as filled, tail and all');
  assert.deepStrictEqual([off.voiceNotes.get('S').marks.length, off.voiceNotes.get('S').learn, off.voiceNotes.get('S').seen], [0, null, '先哥特 push 一下好']);
  const on = voicePart({ tidy: true }); await on.voiceFinish();
  assert.deepStrictEqual({ ...on.voice.given }, { sid: 'S', text: '先哥特 push 一下好' }, 'tidying on: as before');
  const other = voicePart({ tidy: false, target: {} }); await other.voiceFinish();
  assert.strictEqual(other.voice.given, undefined, 'another box: not the conversation\'s to learn from, as before');
});

// the relay reminder (2026-12-10, review same day): the toast asked as a question; an ordinary message
// is still shown over it (an error must not wait), and the question comes back once the message has gone
test('sayAsk stays until answered, and say() shows over it then the question returns', () => {
  const a = page.indexOf('let saidTimer'), b = page.indexOf('/* ── markdown', a);
  assert.ok(a > 0 && b > a, 'say and sayAsk are there');
  const mkEl = () => ({ children: [], className: '', textContent: '', type: '', append(...xs) { this.children.push(...xs); }, addEventListener(k, fn) { this['on' + k] = fn; } });
  const said = mkEl();
  const g = { setTimeout, clearTimeout, console };
  g.$ = () => said; g.osWord = (t) => t; g.ld = () => {};
  g.el = (tag, cls, text) => Object.assign(mkEl(), { tag, className: cls || '', textContent: text || '' });
  vm.createContext(g); vm.runInContext(page.slice(a, b) + '\n;this.say = say; this.sayAsk = sayAsk;', g);
  let answered = '';
  g.sayAsk('目前帳號快用完，要準備接力嗎？', '下一個是公司', [['確認切換，先壓縮準備', true, () => { answered = 'yes'; }], ['稍後', false, () => { answered = 'later'; }]]);
  assert.strictEqual(said.className, 'on ask');
  g.say('一般訊息', false, 60000);
  assert.strictEqual(said.textContent, '一般訊息', 'the message is shown, not queued behind the question');
  said.onclick();   // the message goes (pressed away): the question comes back
  assert.strictEqual(said.className, 'on ask', 'the question returns after the message');
  const acts = said.children.filter((c) => c.className === 'said-acts').pop();
  acts.children[1].onclick();
  assert.strictEqual(answered, 'later');
});

// ── review 2026-12-10 (92dbe92; restored 2026-12-11 after the merge from old copies dropped these tests,
// adapted to the unified relay queue: relayCheck's words now come from relayAskText / relayDoneText) ──
test('a new account: the shared files only copied are said (a copy does not follow later changes)', () => {
  const a = page.indexOf('const copiedNote'), b = page.indexOf('\n', a);
  assert.ok(a > 0, 'copiedNote is in the page');
  const g = {}; vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.copiedNote = copiedNote;', g);
  assert.strictEqual(g.copiedNote([{ name: 'projects', how: 'link' }, { name: 'settings.json', how: 'copy' }, { name: 'CLAUDE.md', how: 'copy' }]), '。settings.json、CLAUDE.md 在這台電腦做不出捷徑，是複製過去的；看板啟動、切帳號前和健檢時會同步，只有一個帳號改了才同步過去，兩個帳號都改了就不覆蓋、會在設定 →「帳號」說出來');
  assert.strictEqual(g.copiedNote([{ name: 'projects', how: 'link' }]), '', 'all linked: nothing said');
  assert.strictEqual(g.copiedNote(undefined), '');
  assert.ok(page.includes('copiedNote(loginJob.shared)'), 'said when an account is added (when its sign-in ends, 2026-12-13)');
});

test('the relay question follows what is due: another relay due now takes the place of the one asked', () => {
  const a = page.indexOf('let saidTimer'), b = page.indexOf('/* ── markdown', a);
  const c = page.indexOf('let relayAskedFor'), d = page.indexOf('function drawSideQuota', c);
  const w = page.indexOf('// Relay queue words'), w2 = page.indexOf('// The queue switcher', w);
  assert.ok(a > 0 && c > 0 && d > c && w > 0 && w2 > w, 'say, sayAsk, relayCheck and the relay words are there');
  const mkEl = () => ({ children: [], className: '', _t: '', get textContent() { return this._t; }, set textContent(v) { this._t = v; this.children = []; }, type: '', append(...xs) { this.children.push(...xs); }, addEventListener(k, fn) { this['on' + k] = fn; } });   // (textContent set: the children go, as in the DOM)
  const said = mkEl();
  const g = { setTimeout, clearTimeout, console, api: async () => ({ ok: true, data: {} }), loadSideQuota: () => {} };
  g.$ = () => said; g.osWord = (t) => t; g.ld = () => {};
  g.el = (tag, cls, text) => Object.assign(mkEl(), { tag, className: cls || '', textContent: text || '' });
  vm.createContext(g); vm.runInContext(page.slice(a, b) + page.slice(w, w2) + page.slice(c, d) + ';this.relayCheck = relayCheck;', g);
  const due = (from, to) => ({ relay: { id: from + ':1>' + to, from: { id: from, provider: 'claude', name: from, label: '5 小時', pct: 99, resetsAt: 1 }, to: { id: to, provider: 'claude', name: to } } });
  const shown = () => said.children.map((x) => x.textContent).join(' ');
  g.relayCheck(due('公司', '個人'));
  assert.ok(/公司/.test(shown()) && said.className === 'on ask', 'asked: ' + shown());
  g.relayCheck(due('公司', '個人'));
  assert.ok(/公司/.test(shown()), 'the same one: left as it is');
  g.relayCheck(due('個人', '備用'));
  assert.ok(/個人/.test(shown()) && /備用/.test(shown()) && !/「公司」/.test(shown()), 'switched by hand to another at the threshold: the one due now asked - ' + shown());
  g.relayCheck({});
  assert.strictEqual(said.className, '', 'none due: taken away');
  // due again, the same relay (switched away by hand and back in the same window): asked again - it was never answered
  g.relayCheck(due('個人', '備用'));
  assert.ok(/個人/.test(shown()) && said.className === 'on ask', 'due again: asked again - ' + shown());
  // a relay done is said once, however many times the quota is looked at after; by the server's job id and how
  // long ago it ended as the server counts
  const job = (id, phase, x) => ({ relayJob: Object.assign({ id, phase, kind: 'compact', to: { id: '備用', provider: 'claude', name: '備用' }, result: { compacted: [] }, endedAgo: 1000 }, x) });
  const doneQ = job('j1', 'done');
  g.relayCheck(doneQ);
  assert.ok(/已接力到「備用」/.test(said.textContent), 'done: said - ' + said.textContent);
  const clear = () => { said.textContent = ''; said.className = ''; };
  clear(); g.relayCheck(doneQ); g.relayCheck(doneQ); g.relayCheck(doneQ);
  assert.strictEqual(said.textContent, '', 'done: said once, not again at every look');
  // looks answered out of order: an older one still compacting after the newer one done - not said again
  g.relayCheck(job('j1', 'compacting', { done: 0, total: 1, endedAgo: undefined })); g.relayCheck(doneQ);
  assert.strictEqual(said.textContent, '', 'out of order: neither the old progress nor the end said again');
  // another relay to the same account later: its end is said too
  g.relayCheck(job('j2', 'compacting', { done: 0, total: 1, endedAgo: undefined })); clear();
  g.relayCheck(job('j2', 'done'));
  assert.ok(/已接力到「備用」/.test(said.textContent), 'the next relay to it: said - ' + said.textContent);
  // failed: said, with why, and the question asked again - it is still due
  clear(); g.relayCheck(Object.assign(job('j3', 'failed', { error: '「備用」還沒登入' }), due('個人', '備用')));
  assert.ok(/接力沒有完成：「備用」還沒登入/.test(said.textContent) && /bad/.test(said.className), 'failed: said - ' + said.textContent);
  g.relayCheck(Object.assign(job('j3', 'failed', { error: 'x' }), due('個人', '備用')));
  assert.strictEqual(vm.runInContext('saidAsk && saidAsk[0]', g), '目前帳號快用完，要接力到「備用」嗎？', 'failed: asked again, after the message');
  // an end long ago (a page opened later): not said
  clear(); g.relayCheck(job('j4', 'done', { endedAgo: 11 * 60 * 1000 }));
  assert.strictEqual(said.textContent, '', 'an old end: not said');
  // confirmed on another device: being prepared, so the question still up here is taken away
  vm.runInContext('relayAskedFor = ""; saidPassing = false; saidAsk = null', g); clear();
  g.relayCheck(due('甲', '乙'));
  assert.strictEqual(said.className, 'on ask', 'asked');
  g.relayCheck(Object.assign(job('j5', 'compacting', { done: 0, total: 2, endedAgo: undefined }), due('甲', '乙')));
  assert.strictEqual(vm.runInContext('saidAsk', g), null, 'being prepared: the question taken away');
  assert.ok(/壓縮準備中/.test(said.textContent), 'and the progress said - ' + said.textContent);
  // (the unified queue's cross-provider phase, 2026-12-11: handing over counts as being prepared too)
  vm.runInContext('relayAskedFor = ""; saidPassing = false; saidAsk = null', g); clear();
  g.relayCheck(due('丙', '丁'));
  g.relayCheck(Object.assign(job('j6', 'handing', { done: 0, total: 1, endedAgo: undefined }), due('丙', '丁')));
  assert.strictEqual(vm.runInContext('saidAsk', g), null, 'handing over: the question taken away');
  assert.ok(/交接對話中/.test(said.textContent), 'and the progress said - ' + said.textContent);
});

test('sitting on Codex, the quota card draws Codex figures; without them, unknown with why, never Claude bars (2026-12-19)', () => {
  const a = page.indexOf('function quotaQueue'), b = page.indexOf('// ⇄, bound to the line', a);
  assert.ok(a > 0 && b > a, 'quotaQueue and quotaCardUnknown are there');
  const g = {}; vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.quotaCardUnknown = quotaCardUnknown; this.quotaProviderFigures = quotaProviderFigures;', g);
  const q = (cur) => ({ sevenDay: { pct: 42, resetsAt: 1 }, seenAt: 1, queue: [
    { id: 'claude:default', provider: 'claude', display: 'Claude · 預設帳號', current: cur === 'claude' },
    { id: 'codex:plus', provider: 'codex', display: 'Codex · Plus', current: cur === 'codex' },
    { id: 'copilot:free', provider: 'copilot', display: 'Copilot · Free', current: cur === 'copilot' }] });
  assert.strictEqual(g.quotaCardUnknown(q('claude')), null, 'on Claude: its own bars');
  assert.strictEqual(g.quotaCardUnknown(q('codex')).display, 'Codex · Plus', 'on Codex with no figures yet: unknown, not Claude 42% under its name');
  const withCodex = Object.assign(q('codex'), { providerQuota: { provider: 'codex', windows: [{ minutes: 300, pct: 42, resetsAt: 1 }, { minutes: 10080, pct: 18, resetsAt: 2 }], seenAt: 1 } });
  assert.strictEqual(g.quotaCardUnknown(withCodex), null, 'on Codex with its figures: its own bars drawn');
  const wrongProvider = Object.assign(q('copilot'), { providerQuota: { provider: 'codex', windows: [{ minutes: 300, pct: 1, resetsAt: 1 }] } });
  assert.strictEqual(g.quotaCardUnknown(wrongProvider).provider, 'copilot', 'another provider figures never drawn under this name');
  assert.strictEqual(g.quotaCardUnknown(q('copilot')).provider, 'copilot', 'on Copilot: unknown too');
  assert.strictEqual(g.quotaCardUnknown({ accounts: [{ id: 'default', name: '預設帳號', current: true, signedIn: true }] }), null, 'an older board shape: Claude, as before');
  assert.strictEqual(g.quotaCardUnknown({}), null, 'nothing yet: no claim either way');
  // the instant of a switch: the previous provider's figures still sitting in
  // the merged data are never drawn for the new current item (2026-12-19 review)
  const switchedToClaude = Object.assign(q('claude'), { providerQuota: { provider: 'codex', windows: [{ minutes: 300, pct: 42, resetsAt: 1 }], seenAt: 1 } });
  assert.strictEqual(g.quotaProviderFigures(switchedToClaude), null, 'Codex figures are not drawn under Claude after switching back');
  const switchedToCopilot = Object.assign(q('copilot'), { providerQuota: { provider: 'codex', unknown: 'Codex 的原因', windows: [] } });
  assert.strictEqual(g.quotaProviderFigures(switchedToCopilot), null, 'nor is another provider\'s unknown reason shown');
  assert.strictEqual(g.quotaProviderFigures(withCodex).provider, 'codex');
  // and the drawing really branches on it: bars, age and the no-data line are all behind !unknown
  const draw = page.slice(page.indexOf('function drawSideQuota'), page.indexOf('function moreQuota'));
  assert.match(draw, /額度未知/);
  assert.match(draw, /for \(const w of pq\.windows\) row\(quotaWindowLabel/);
  assert.match(draw, /if \(q\.sevenDay\) row\('7 天'/);
  assert.match(draw, /額度未知.*why/);
  // unknown gets a ↻ too, and figures with every window over/idle say so
  assert.match(draw, /目前沒有可顯示的額度/);
  assert.match(draw, /noneRunning[\s\S]*quotaAskBtn\(\)/, 'the unknown / nothing-running line carries the refresh button');
  assert.match(draw, /pqAll && pqAll\.unknown/, 'the unknown reason is read only from this provider\'s figures');
  assert.match(draw, /查到的數字，按 ↻ 現在再查一次/, 'the age title says the figures were asked for');
  // the 5-hour row stays when its window is idle/over, marked in words
  // (2026-12-21): vanishing read as "no 5-hour quota"
  const idleOnly = Object.assign(q('codex'), { providerQuota: { provider: 'codex', windows: [], fiveHourState: 'over', seenAt: 1 } });
  assert.strictEqual(g.quotaCardUnknown(idleOnly), null, 'a reported-but-reset 5h window is figures, not unknown');
  assert.match(draw, /idleRow\(pq\.fiveHourState, pq\.fiveHourSeenAt \|\| pq\.seenAt\)/, 'idle row carries its own window’s age');
  // windows of different ages each say their own (review 2026-12-21): a
  // fresh 5-hour figure beside a kept old weekly window is not "6 hours
  // old", and no single card age is claimed for both
  assert.match(draw, /mixedAges[\s\S]{0,300}row\(quotaWindowLabel\(w\.minutes\), w, mixedAges \? \(w\.seenAt \|\| pq\.seenAt\) : 0\)/,
    'each row ages by its own window when the ages differ');
  assert.match(draw, /if \(mixedAges\) at\.append\(quotaAskBtn\(\)\)/, 'mixed ages: no one card age, just the ↻');
  assert.match(draw, /idleRow\(q\.fiveHourState, q\.seenAt\)/, 'Claude the same');
  assert.match(draw, /已重置' : '未計時'/);
  // used up by the server's judgment with no bar at 100%: the card says
  // 額度用完 too -- one judgment source for card and relay (review 2026-12-21)
  assert.match(draw, /curQ\.usedUp && !pq\.windows\.some\(\(w\) => w\.pct >= 100\)[\s\S]{0,200}額度用完（已達上限，或點數用完）/);
  // the popover does not block a hand switch to a used-up item
  const pop = page.slice(page.indexOf('function acctPop'), page.indexOf('function quotaQueue'));
  assert.match(pop, /!item\.usedUp/, 'used up is switchable by hand in the popover');
  assert.doesNotMatch(pop, /\(item\.provider === 'codex' \|\| item\.provider === 'copilot'\) && !item\.usable/,
    'the old blanket unusable block is gone');
});

test('quota looks coming back out of order: an older one than the one used is dropped (review 2026-12-10)', async () => {
  const a = page.indexOf('let sideQuotaAsked'), b = page.indexOf('/* ── polling', a);
  assert.ok(a > 0 && b > a, 'loadSideQuota is there');
  const pend = [], seen = [];
  const g = { api: () => new Promise((r) => pend.push(r)), drawSideQuota: () => {}, relayCheck: (q) => seen.push(q.n) };
  vm.createContext(g); vm.runInContext('let sideQuotaData = null;' + page.slice(a, b) + ';this.loadSideQuota = loadSideQuota;', g);
  const l1 = g.loadSideQuota(), l2 = g.loadSideQuota();
  pend[1]({ ok: true, data: { n: 2 } }); await l2;
  pend[0]({ ok: true, data: { n: 1 } }); await l1;
  assert.deepStrictEqual(seen, [2], 'the newer used, the older dropped');
  const l3 = g.loadSideQuota(); pend[2]({ ok: true, data: { n: 3 } }); await l3;
  assert.deepStrictEqual(seen, [2, 3], 'a later one used');
});

test('sayAsk: a message is shown over it and the question comes back after; taken away it stays away', async () => {
  const a = page.indexOf('let saidTimer'), b = page.indexOf('/* ── markdown', a);
  assert.ok(a > 0 && b > a, 'say and sayAsk are there');
  const mkEl = () => ({ children: [], className: '', textContent: '', type: '', append(...xs) { this.children.push(...xs); }, addEventListener(k, fn) { this['on' + k] = fn; } });
  const said = mkEl();
  const g = { setTimeout, clearTimeout, console };
  g.$ = () => said; g.osWord = (t) => t; g.ld = () => {};
  g.el = (tag, cls, text) => Object.assign(mkEl(), { tag, className: cls || '', textContent: text || '' });
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.say = say; this.sayAsk = sayAsk;', g);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const acts = () => { const r = said.children.filter((c) => c.className === 'said-acts').pop(); return r ? r.children : []; };
  let answered = '';
  g.sayAsk('目前帳號快用完，要準備接力嗎？', '下一個是公司', [['確認切換，先壓縮準備', true, () => { answered = 'yes'; }], ['稍後', false, () => { answered = 'later'; }]]);
  assert.strictEqual(said.className, 'on ask');
  g.say('複製不了', true, 30);
  assert.strictEqual(said.textContent, '複製不了', 'the error is shown at once, not held behind the question');
  assert.strictEqual(said.className, 'on bad long');
  await wait(80);
  assert.strictEqual(said.className, 'on ask', 'the message gone: the question is back');
  assert.strictEqual(acts().length, 2, 'with its buttons');
  acts()[1].onclick();
  assert.strictEqual(answered, 'later');
  g.say('好', false, 30);
  await wait(80);
  assert.strictEqual(said.className, '', 'answered: it does not come back');
  // taken away unanswered (the account switched some other way): gone, and not back after the next message
  g.sayAsk('目前帳號快用完，要準備接力嗎？', '', [['確認', true, () => {}]]);
  vm.runInContext('dropSaidAsk()', g);
  assert.strictEqual(said.className, '', 'the question is gone');
  g.say('已切換', false, 30);
  await wait(80);
  assert.strictEqual(said.className, '', 'and does not come back');
  assert.ok(page.includes("if (!due) { relayAskedFor = ''; if (saidAsk) dropSaidAsk(); return; }"), 'taken away when there is no relay to ask about any more');
  // a message on show when the question is asked (why an answer was refused): read first, the question after it
  g.say('帳號狀況變了', true, 30);
  g.sayAsk('目前帳號快用完，要準備接力嗎？', '', [['確認', true, () => {}]]);
  assert.deepStrictEqual([said.textContent, said.className], ['帳號狀況變了', 'on bad long'], 'the reason stays on show');
  await wait(80);
  assert.strictEqual(said.className, 'on ask', 'then the question');
});

// the war room's account rows (2026-12-10): the queue joined with the month's per-account usage by acctKey
test('acctRows: queue order kept, unknown usage apart, an old month has no figures', () => {
  const a = page.indexOf('function acctRows(');
  assert.ok(a > 0, 'acctRows is there');
  const acctRows = new Function(page.slice(a, page.indexOf('\n}\n', a) + 3) + '; return acctRows;')();
  const queue = [{ id: 'default', acctKey: 'keyDefault01' }, { id: 'work', acctKey: 'keyWork00002' }, { id: 'spare', acctKey: 'keySpare0003' }];
  const r = acctRows(queue, [
    { acct: 'keyWork00002', cost: 5, tok: 500, n: 2 },
    { acct: '', cost: 2, tok: 200, n: 1 },                 // no stamp: unknown
    { acct: 'keyGone00004', cost: 1, tok: 100, n: 1 },     // an account no longer in the queue: unknown too
    { acct: 'keyDefault01', cost: 3, tok: 300, n: 1 },
  ]);
  assert.deepStrictEqual(r.rows.map((x) => [x.a.id, x.usage.cost, x.usage.tok]),
    [['default', 3, 300], ['work', 5, 500], ['spare', 0, 0]], 'queue order, not cost order; an account with none is 0');
  assert.deepStrictEqual([r.unknown.cost, r.unknown.tok, r.unknown.n], [3, 300, 2], 'unstamped and gone, together, not guessed into the default account');
  assert.strictEqual(r.rows.reduce((s, x) => s + x.usage.cost, 0) + r.unknown.cost, 11, 'the rows add up to the month');
  const clean = acctRows(queue, [{ acct: 'keyDefault01', cost: 3, tok: 300, n: 1 }]);
  assert.strictEqual(clean.unknown, null, 'no unknown usage: no unknown row');
  const old = acctRows(queue, undefined);   // a month worked out before there were per-account figures
  assert.deepStrictEqual([old.known, old.rows.map((x) => x.usage), old.unknown], [false, [null, null, null], null], 'shown as —, never as 0');
  // an entry kept before call counts were recorded has no n: that row's calls are
  // unknown (null), not 0 - and one such entry clouds the row it joins (2026-12-12)
  const noN = acctRows(queue, [
    { acct: 'keyDefault01', cost: 3, tok: 300 },
    { acct: 'keyWork00002', cost: 5, tok: 500, n: 2 },
    { acct: '', cost: 2, tok: 200 },
  ]);
  assert.deepStrictEqual(noN.rows.map((x) => x.usage.n), [null, 2, 0], 'no n: unknown; recorded: itself; none at all: a real 0');
  assert.strictEqual(noN.unknown.n, null, 'the unknown row likewise');
});

// the war room's provider cards (2026-12-17): only those with use, unknown said as 未知 and a partly-known figure as 至少 X.
// With the page's real sep: trailing zeros of a credit are not eaten (10 credits were once "1 點")
test('provider cards: who is shown, which one is picked, the words', () => {
  const g = { thisMonth: () => '2027-01', budgets: null }; vm.createContext(g);
  const sepAt = page.indexOf('const sep = '), bigEnd = page.indexOf('\n}\n', page.indexOf('function big(n)')) + 3;
  vm.runInContext(page.slice(sepAt, bigEnd), g);
  const a = page.indexOf("let warProv = 'claude';"), b = page.indexOf('function provCards(', a); assert.ok(a > 0 && b > a);
  vm.runInContext(page.slice(a, b) + '\n;this.provPick = provPick; this.provCard = provCard; this.pick = (p) => { warProv = p; };', g);
  const cl = { provider: 'claude', tokens: 9000, calls: 42 }, none = { tokens: 0, credits: null, premiumRequests: null, turns: 0, conversations: 0, legacy: 0 };
  const cx = Object.assign({}, none, { provider: 'codex' }), cp = Object.assign({}, none, { provider: 'copilot', credits: 0, premiumRequests: 0 });
  const used0 = Object.assign({}, cx, { tokens: 5 });
  const of = (...rows) => { const r = g.provPick({ providers: { rows } }); return [r.used.map((x) => x.provider).join(), r.on && r.on.provider]; };
  assert.deepStrictEqual(of(cl, cx, cp), ['claude', 'claude'], 'the ones at 0 are left out');
  const used = Object.assign({}, cx, { tokens: 90, turns: 1, conversations: 1 });
  assert.deepStrictEqual(of(cl, used, cp), ['claude,codex', 'claude']);
  assert.deepStrictEqual(of(cl, Object.assign({}, cx, { tokens: null, turns: null, legacy: 1 }), cp), ['claude,codex', 'claude'], 'unknown is not 0');
  // nothing known at all, not even that a conversation was there: still not 0
  assert.deepStrictEqual(of(cl, Object.assign({}, cx, { tokens: null }), cp), ['claude,codex', 'claude']);
  assert.deepStrictEqual(of(cl, cx, Object.assign({}, cp, { credits: null, premiumRequests: null, turns: null })), ['claude,copilot', 'claude']);
  assert.deepStrictEqual(of({ provider: 'claude', tokens: null, calls: null }, used0, cp), ['claude,codex', 'claude']);
  g.pick('codex'); assert.deepStrictEqual(of(cl, used, cp), ['claude,codex', 'codex']);
  assert.deepStrictEqual(of(cl, cx, cp), ['claude', 'claude'], 'a month in which the one picked has none');
  assert.deepStrictEqual(of(Object.assign({}, cl, { tokens: 0, calls: 0 }), used, cp), ['codex', 'codex']);
  // one with a budget is there before any use of this month, to change it or take it off - not in a month gone by
  const withBudget = (month) => g.provPick({ month, providers: { rows: [cl, cx, cp] } }).used.map((x) => x.provider).join(); g.budgets = { codex: { monthly: 5 }, copilot: { monthly: 0 } };
  assert.deepStrictEqual([withBudget('2027-01'), withBudget('2026-12')], ['claude,codex', 'claude']); g.budgets = null;
  assert.deepStrictEqual([g.provPick({}).used.length, g.provPick({}).on], [0, null], 'an old board without providers');
  const words = (r) => { const c = g.provCard(r); return [c.name, c.n, ...c.sub]; };
  assert.deepStrictEqual(words(cl), ['Claude', '9,000', '42 次呼叫']);
  assert.deepStrictEqual(words({ provider: 'claude', tokens: 500, calls: null }), ['Claude', '500', '呼叫次數未知']);
  assert.deepStrictEqual(words({ provider: 'codex', tokens: 90, tokensPartial: true, turns: 1, turnsPartial: true }), ['Codex', '至少 90', '至少 1 回合']);
  assert.deepStrictEqual(words({ provider: 'gemini', tokens: 70, turns: 1 }), ['Gemini', '70', '1 回合'], 'the fourth card (2026-12-18)');
  assert.deepStrictEqual(words({ provider: 'copilot', tokens: null, credits: null, premiumRequests: null, turns: 2 }), ['Copilot', '未知', '2 回合', '點數未知']);
  assert.deepStrictEqual(words({ provider: 'copilot', tokens: 7, credits: 2.5, premiumRequests: 3, turns: 2 }), ['Copilot', '7', '2 回合', '2.5 點', '3 次高階模型請求'], 'both reported: both said');
  assert.deepStrictEqual(words({ provider: 'copilot', tokens: null, credits: null, premiumRequests: 3, premiumRequestsPartial: true, turns: 2 }), ['Copilot', '未知', '2 回合', '至少 3 次高階模型請求']);
  assert.deepStrictEqual([10, 100, 1000, 20, 2.5, 10.5, 0.5, 1].map((credits) => g.provCard({ provider: 'copilot', tokens: 10, credits, turns: 1 }).sub[1]),
    ['10 點', '100 點', '1,000 點', '20 點', '2.5 點', '10.5 點', '0.5 點', '1 點']);
});

// the unified relay queue (2026-12-11): the toast names the relay target and what confirming does, the
// editor's move is a pure list operation, and the done words report handed/failed per conversation
test('relay queue words: ask names the target, cross-provider says handoff, done reports failures', () => {
  const a = page.indexOf('// Relay queue words'), b = page.indexOf('// The queue switcher', a);
  assert.ok(a > 0 && b > a, 'the relay queue words are there');
  const g = {};
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + '\n;this.queueMoved = queueMoved; this.queueDropped = queueDropped; this.relayAskText = relayAskText; this.relayDoneText = relayDoneText;', g);
  const due = (provider, name) => ({ from: { provider: 'claude', name: '預設帳號', label: '5 小時', pct: 99 }, to: { provider, name, status: '已安裝，額度未知', fullest: null } });
  const cross = g.relayAskText(due('codex', 'Codex · Plus'));
  assert.strictEqual(cross.title, '目前帳號快用完，要接力到「Codex · Plus」嗎？');
  assert.strictEqual(cross.confirm, '確認，先交接');   /* short: the phone toast must stay short (2026-12-11) */
  assert.match(cross.msg, /交接摘要/);
  assert.match(cross.msg, /已交接/);
  const same = g.relayAskText({ from: { provider: 'claude', name: '預設帳號', label: '5 小時', pct: 99 }, to: { provider: 'claude', name: 'Claude · 公司', fullest: { label: '5 小時', pct: 20 } } });
  assert.strictEqual(same.title, '目前帳號快用完，要接力到「Claude · 公司」嗎？');
  assert.strictEqual(same.confirm, '確認，先壓縮');
  assert.match(same.msg, /壓縮/);
  const done = g.relayDoneText({ kind: 'handoff', to: { provider: 'codex', name: 'Codex · Plus' }, result: { handed: [{ summaryKind: 'model' }, { summaryKind: 'fallback' }], failed: [{ title: '壞的' }] } });
  assert.match(done, /已接力到「Codex · Plus」：交接了 2 個對話/);
  assert.match(done, /1 個用自動摘要/);
  assert.match(done, /1 個沒交接成功：「壞的」/);
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepStrictEqual(g.queueMoved(list, 'b', -1).map((i) => i.id), ['b', 'a', 'c']);
  assert.deepStrictEqual(g.queueMoved(list, 'b', 1).map((i) => i.id), ['a', 'c', 'b']);
  assert.deepStrictEqual(g.queueMoved(list, 'a', -1).map((i) => i.id), ['a', 'b', 'c'], 'the ends stay');
  assert.deepStrictEqual(list.map((i) => i.id), ['a', 'b', 'c'], 'the list handed in is not changed');
  // dragging a queue row (2026-12-11): lands before/after the row let go on, ends included, itself and
  // a row that is gone leave the order alone, and the list handed in is not changed
  assert.deepStrictEqual(g.queueDropped(list, 'a', 'c', true).map((i) => i.id), ['b', 'c', 'a'], 'dragged to the end');
  assert.deepStrictEqual(g.queueDropped(list, 'c', 'a', false).map((i) => i.id), ['c', 'a', 'b'], 'dragged to the front');
  assert.deepStrictEqual(g.queueDropped(list, 'a', 'b', true).map((i) => i.id), ['b', 'a', 'c']);
  assert.deepStrictEqual(g.queueDropped(list, 'b', 'b', true).map((i) => i.id), ['a', 'b', 'c'], 'let go on itself: nothing moves');
  assert.deepStrictEqual(g.queueDropped(list, 'b', 'gone', false).map((i) => i.id), ['a', 'b', 'c'], 'a target that is gone: nothing moves');
  assert.deepStrictEqual(list.map((i) => i.id), ['a', 'b', 'c'], 'the drop does not change the list handed in');
  // the handle is wired for mouse and finger alike (pointer events, not HTML5 dragging, which a finger
  // never fires), says what it does, and letting go saves through the same whole-list save as ↑↓ - so a
  // refusal redraws the old order. The ↑↓ buttons stay.
  for (const needle of ["el('button', 'drag-handle')", "'拖曳排序：' + item.display", "hg.setAttribute('aria-grabbed', 'false')",
    "onHeld: (held) => hg.setAttribute('aria-grabbed', String(held))", 'dragReorder(hg, {', 'dragReorder(b, {',
    "hg.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')",
    'saveQueue(moved, [item.id, \'grip\'])', 'queueDropped(d.queue, item.id, at2.id, at2.after)',
    "onAlt: (dir) => saveQueue(queueMoved(d.queue, item.id, dir), [item.id, 'grip'])",
    "mk('↑', '往上移'", "mk('↓', '往下移'", '拖曳每一列左邊的把手可以排序',
    // Alt+up/down and the arrows redraw the editor: the focus is handed back to the same row
    "hg.dataset.qid = item.id; hg.dataset.qact = 'grip'", '[data-qid="', 'to.focus({ preventScroll: true })',
    "saveQueue(queueMoved(d.queue, item.id, -1), [item.id, 'up'])"]) {
    assert.ok(page.includes(needle), 'queue drag has: ' + needle);
  }
  assert.match(page, /^  \.drag-handle \{[^}]*touch-action: none/m, 'only the handle stops the page scrolling under a finger');
  assert.match(page, /@media \(pointer: coarse\) \{ \.drag-handle \{ width: 44px; height: 44px;/, 'a finger gets 44 on the handle');
  assert.match(page, /\.drag-before \{ box-shadow: inset 0 2px 0 var\(--accent\); \}/, 'one landing line for both drags');
  assert.match(page, /\.drag-held \{ opacity: \.45; \}/, 'the held row fades, both drags');
  assert.ok(!/q-grip|q-drag|q-before|nav-drag|nav-before|nav-moving/.test(page), 'generic drag names only, no per-place copies');
  assert.ok(!/row\.draggable|hg\.draggable/.test(page), 'not HTML5 dragging: a finger cannot start it');
  // the editor and the one-line quota card are wired to the queue, not the old account list alone
  // Copilot (2026-12-11): the exhausted toast names the target, cross back to Claude is a handoff
  const ex = g.relayAskText({ from: { provider: 'copilot', name: 'Copilot · Free', exhausted: true, pct: null }, to: { provider: 'claude', name: 'Claude · 公司', fullest: { label: '5 小時', pct: 20 } } });
  assert.strictEqual(ex.title, '「Copilot · Free」額度用完了，要接力到「Claude · 公司」嗎？');
  assert.strictEqual(ex.confirm, '確認，先交接');
  assert.match(ex.title, /額度用完/);   /* said once, in the title - the line under it stays short (2026-12-11) */
  assert.ok(!/null%/.test(ex.msg), 'no invented percentage for Copilot');
  const toCp = g.relayAskText(due('copilot', 'Copilot · Free'));
  assert.strictEqual(toCp.title, '目前帳號快用完，要接力到「Copilot · Free」嗎？');
  assert.match(toCp.msg, /額度未知/);
  assert.strictEqual(g.relayDoneText({ kind: 'switch', to: { provider: 'copilot', name: 'Copilot · Pro' }, result: {} }), '已接力到「Copilot · Pro」');
  assert.ok(!page.includes('npm install'), 'no hand-written install command in the page');
  assert.match(g.relayAskText(due('codex', 'Codex · Plus')).msg, /活著的對話/, 'the handoff words say 活著的對話, as the compact ones do');
  // a same-CLI relay just continues, and the ask stays short enough for a phone (2026-12-11)
  const lab = g.relayAskText({ from: { provider: 'codex', name: 'Codex · Plus', exhausted: true }, to: { provider: 'codex', name: 'Codex · API key', status: '已安裝，額度未知' } });
  assert.match(lab.msg, /對話直接接著用，不用交接/); assert.ok(!/標籤|不切換登入/.test(lab.msg), 'no label explanation (2026-12-15)');
  assert.ok(lab.title.length + lab.msg.length < 90, 'the ask is short: ' + lab.title + lab.msg);
  assert.ok(cross.title.length + cross.msg.length < 110, 'the cross ask is short: ' + cross.title + cross.msg);
  for (const needle of ['接力佇列', '加入哪一種帳號？', '下一個接力到', "{ queue: items.map", "{ switchItem: item.id }", 'cur.display', '已交接',
    'features.queue', '佇列裡沒有啟用的項目，先用 Claude', 'installHint', 'Copilot 在專案資料夾內讀檔、跑唯讀指令、寫檔由看板自動核可', 'Gemini 授權照它自己的設定', '自動選模型']) {   // installHint: the board sends the one install wording, the page does not hand-write it (2026-12-11)
    assert.ok(page.includes(needle), 'page has: ' + needle);
  }
});

// the new-conversation provider choice (2026-12-11): Claude / Codex / Copilot, the queue's
// current item as the default, a hand pick winning over it
test('home provider: queue position decides, hand pick wins, Copilot and Gemini are choices', () => {
  const a = page.indexOf("let homeDraft"), b = page.indexOf('const provWord', a);
  assert.ok(a > 0 && b > a, 'the home provider state is there');
  const line = page.slice(b, page.indexOf('\n', b));
  const g = { features: { defaultProvider: 'copilot' } };
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + line + '\n;this.homeProv = homeProv; this.provWord = provWord; this.pick = (v) => { homeProvider = v; };', g);
  assert.strictEqual(g.homeProv(), 'copilot', 'queue sits on Copilot: new conversations are Copilot');
  assert.strictEqual(g.provWord(g.homeProv()), 'Copilot');
  g.pick('');
  assert.strictEqual(g.homeProv(), '', 'hand-picked Claude wins');
  g.pick('codex');
  assert.strictEqual(g.provWord(g.homeProv()), 'Codex');
  g.pick('gemini');
  assert.strictEqual(g.provWord(g.homeProv()), 'Gemini');
  g.features.defaultProvider = 'gemini'; g.pick(null);
  assert.strictEqual(g.homeProv(), 'gemini', 'queue sits on Gemini: new conversations are Gemini');
  g.features.defaultProvider = 'claude'; g.pick(null);
  assert.strictEqual(g.homeProv(), '');
});

// the review fixes of 2026-12-11 (front end): the phone relay toast's width, the provider rows'
// dots and wrapping, aria that follows the provider, plain permission words, label-only plans
test('review 2026-12-11: toast width, provider rows, aria, plain permissions', () => {
  // the toast sizes to its words (left:50% alone squeezed it into half a phone), the asking form
  // takes the width minus the gutter, and its buttons share the row at a finger's height
  assert.match(page, /#said \{[^}]*width: max-content/, 'the toast is as wide as its words');
  assert.match(page, /#said\.ask \{[^}]*width: min\(calc\(\(100vw - var\(--sp-4\) \* 2\)/, 'the asking toast uses the phone width');
  assert.match(page, /#said \.said-acts \.btn \{ flex: 1 1 0/, 'the two buttons share the row');
  assert.match(page, /@media \(pointer: coarse\) \{ #said \.said-acts \.btn \{ min-height: 44px; \} \}/, 'a finger still gets 44');
  // at 390px the asking toast is 390-32=358 wide, not the ~195 the half-screen squeeze gave it
  assert.ok(390 - 32 > 390 / 2 + 100, 'the arithmetic the CSS encodes');
  // the popover never wider than its line (the glass side panel cut its right edge)
  assert.match(page, /\.acct-pop \{[^}]*width: min\(300px, 100%,/, 'the popover fits its line');
  assert.ok(page.includes("pop.setAttribute('role', 'dialog')"), 'the popover is a named dialog');
  assert.ok(page.includes("mark.setAttribute('aria-hidden', 'true')"), 'the ●○ marks are not read aloud');
  assert.ok(page.includes("'已停用' : '', w || item.status"), 'a disabled, uninstalled item says both reasons (the email takes the status\'s place only when signed in there, 2026-12-14)');
  // provider rows: state dots, one shape of words, the install hint wraps whole
  assert.ok(!page.includes("where('claude', '手選')"), 'Claude\'s row no longer says 手選');
  assert.ok(page.includes("return { kind: cannot || state ? 'idle' : 'run', title, where,"), 'provider rows carry a state dot, not a folder');
  assert.match(page, /\.home-pick \.lrow \.tx small \{ white-space: normal/, 'the install hint wraps, not cut with …');
  assert.ok(page.includes("'要交給誰：用 ' + provWord(homeProv())"), 'the 要交給誰 name follows the provider');
  assert.ok(page.includes("aria: '用 ' + title + ' 開新對話：' + where"), 'each provider row is named whole');
  // the new-conversation answers: fallback notice shown, hand-picked uninstalled points at Claude
  assert.ok(page.includes("r.data.code === 'provider-not-installed'"), 'the uninstalled code is acted on');
  assert.ok(page.includes('已經先幫你改選 Claude'), 'and Claude is offered as the way out');
  assert.ok(page.includes('r.data.notice) say(r.data.notice'), 'the fallback notice is shown');
  // settings: no English provider, label-only said, one button height, headings at one level
  assert.ok(!page.includes('跨 provider'), 'settings no longer says provider in English');
  assert.ok(!page.includes('只是方案標籤') && !page.includes('不切換登入'), 'no plan-label explanation anywhere (2026-12-15)');
  assert.ok(!/btn small', '(加入佇列|↑|↓)/.test(page) && page.includes("el('button', 'btn', '加入佇列')"), 'the queue editor\'s buttons are the regular height');
  // adding is one flow (2026-12-13): 「＋ 加入帳號」, then the kind; its steps are headings, as 接力佇列 is
  assert.ok(page.includes("head('加入哪一種帳號？')") && page.includes("const h = el('h3', '', t)"), 'the add flow\'s steps are headings, as 接力佇列 is');
  assert.ok(page.includes("el('button', 'btn', '＋ 加入帳號')"), 'one button to start adding');
  assert.ok(!page.includes("'新增帳號'") && !page.includes("'複製登入指令'") && !page.includes("'帳號名稱，例如 公司'"), 'no name to type, no login command to copy');
  assert.ok(page.includes("{ login: 'start' }") && page.includes("login: 'code'") && page.includes("login: 'cancel'") && page.includes("login: 'look'"), 'the board signs the account in');
  assert.match(page, /\.btn \{ min-height: 34px;/, 'DESIGN\'s button height');
  assert.match(page, /\.btn\.small \{[^}]*min-height: 28px;/, 'DESIGN\'s small button height');
  // Copilot's units explained in Chinese
  assert.ok(page.includes('點（AI Credits）') && page.includes('次高階模型請求') && !page.includes('次高階請求'), 'the units are explained in plain words');
  // the war room: why-there-is-no-data is not in the long note a phone hides
  assert.ok(page.includes("el('div', 'mexplain table-note', why.join(''))"), 'the why note shows on a phone');
  assert.ok(!page.includes('acct-note'), 'one table-note spacing for both war-room tables');
  assert.match(page, /\.mexplain \{[^}]*margin: 8px 8px 12px;/, 'mexplain spacing on the DESIGN scale');
  // hooks default-on is said where the queue is assembled, with its switch and where it lives
  assert.ok(page.includes('hooks 預設是開的：轉過去之後，那邊的對話就會跑你的 hooks'), 'hooks default on, said on the page');
  // since 0.80 project hooks convert too: no sentence on the page may still say only the personal ones do
  assert.ok(!page.includes('個人層級的 hooks'), 'hooks are not said to be personal-only');
  assert.ok(page.includes('開著：你個人和專案的 hooks 轉到 Codex／Copilot／Gemini／Antigravity 後預設會跑'), 'the switch says personal and project hooks, of all four');
  assert.ok(page.includes('permissions deny／ask 在這幾家是靠轉過去的 hook 擋的，關掉後那些限制在這幾家也不擋了'), 'and what else goes off with it (measured: the report of a hooks-off sync says the guard is not running, each provider)');
  assert.ok(page.includes('把下面「轉過去的 hooks」關掉'), 'and where to turn them off');
  assert.ok(page.includes("if ('portabilityHooks' in prefs())"), 'the switch only when the board carries the flag');
  assert.ok(page.includes('Codex 第一次要在 Codex 裡信任過才會跑'), 'Codex trust said beside the switch');
  // unknown calls in the model/role tables are 未知, not 0 or a dash
  assert.ok(page.includes("const calls = (m) => (m.n == null ? '未知' : sep(m.n))"), 'model calls unknown');
  assert.ok(page.includes("r.runs == null ? '未知' : sep(r.runs)"), 'role runs unknown');
  // permission words, sliced out and run (2026-12-21): authorization is each
  // provider's own - no board-divided modes, where to change it is said, and
  // an unconfigured headless default is honestly called restrictive
  const a = page.indexOf('function provModeText('), b = page.indexOf('const MODE_TEXT', a);
  assert.ok(a > 0 && b > a, 'provModeText is there');
  const g = { provWord: (p) => ({ codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' }[p] || p) }; vm.createContext(g);
  vm.runInContext(page.slice(a, b) + '\n;this.provModeText = provModeText;', g);
  for (const [prov, access, want, where] of [
    ['codex', '', /Codex 授權照它自己的設定/, /config\.toml/],
    ['copilot', '', /Copilot 在專案資料夾內讀檔、跑唯讀指令、寫檔由看板自動核可，其他動作會在這裡跳授權卡/, /\/permissions/],   // (option C, 2026-12-22: the board approves those three, the rest is the card)
    ['gemini', '', /Gemini 授權照它自己的設定/, /defaultApprovalMode/],
    ['codex', 'full', /全部不問：改檔、跑指令、連網、資料夾外都不問/, /勾了全部不問/],
    ['copilot', 'full', /全部不問/, /勾了全部不問/],
    ['gemini', 'full', /全部不問/, /勾了全部不問/],
  ]) {
    const [line, title] = g.provModeText(prov, access);
    assert.match(line, want, prov + ' ' + access + ': ' + line);
    assert.match(title, where, prov + ' says where its authorization is set: ' + title);
    assert.ok(!/一般模式|規劃模式|不問模式/.test(line + title), 'no board-divided mode words: ' + line);
  }
  assert.match(g.provModeText('codex', '')[0] + g.provModeText('codex', '')[1], /授權卡/, 'Codex asks on the board card, not silently refused');
  assert.match(g.provModeText('copilot', '')[0] + g.provModeText('copilot', '')[1], /授權卡/, 'Copilot asks on the board card since 0.87.0');
  assert.match(g.provModeText('gemini', '')[0] + g.provModeText('gemini', '')[1], /授權卡/, 'Gemini asks on the board card since 0.87.0');
  // quota card is per-provider: Codex shows its real bars (actively queried since
  // 0.86.0), so its mode words must not claim the card is Claude-only; Copilot/Gemini
  // say the card cannot read theirs, with the reason on the card (ported from #39)
  assert.match(g.provModeText('codex', '')[1], /左下額度卡顯示佇列目前帳號的額度，佇列切到 Codex 時才會顯示 Codex 的。這個對話不能移到終端機。/);
  assert.match(g.provModeText('codex', 'full')[1], /佇列切到 Codex 時才會顯示 Codex 的/, 'full-access Codex says the same');
  assert.ok(!/額度卡與終端機互通是 Claude 的/.test(page), 'stale Claude-only quota wording gone');
  for (const prov of ['copilot', 'gemini']) {
    assert.match(g.provModeText(prov, '')[1], new RegExp('左下額度卡顯示佇列目前帳號的額度；' + (prov === 'copilot' ? 'Copilot' : 'Gemini') + ' 查不到剩餘額度'), prov);
    assert.match(g.provModeText(prov, 'full')[1], /查不到剩餘額度，佇列切到/, prov + ' full keeps the tail');
    assert.ok(!/額度未知/.test(g.provModeText(prov, '')[1]), prov + ': no bare 額度未知 beside the reason');
  }
  for (const prov of ['codex', 'copilot', 'gemini']) assert.match(g.provModeText(prov, '')[1], /不能移到終端機/, prov);
  assert.ok(page.includes("provModeText(s.provider, s.access || '', s.accessSource || '', s.accessDetail || null)"), 'provModeText reads the access, its source and the reported detail');
  // read-only integration and verify full say whose choice they are (red-blue 2026-12-21)
  assert.match(g.provModeText('codex', 'read-only', 'integration')[0], /看板唯讀.*不會跳授權卡/);
  assert.match(g.provModeText('codex', 'full', 'verify')[1], /不是你勾的全部不問/);
  assert.match(g.provModeText('codex', 'full', 'bypass')[1], /你勾了全部不問.*之後每一輪都一樣/);
  assert.ok(!/這一輪整台/.test(g.provModeText('codex', 'full', 'bypass')[1]), 'full is not described as one turn only');
  // a not-yet-unstuck Codex conversation is labelled as such, not as card-coming (review 2026-12-21)
  assert.match(g.provModeText('codex', '', 'legacy')[0], /還沒回到你自己的 Codex 設定/);
  assert.ok(!/會在這裡跳授權卡/.test(g.provModeText('codex', '', 'legacy')[0]), 'no card promised while stuck');
  for (const prov of ['copilot', 'gemini']) {
    assert.match(g.provModeText(prov, '', 'legacy')[0], /還沒回到你自己的/, prov + ' legacy labelled too (red-blue 2026-12-22)');
    assert.ok(!/會在這裡跳授權卡/.test(g.provModeText(prov, '', 'legacy')[0]), prov + ': no card promised while stuck');
  }
  assert.ok(page.includes('這一家沒有提供可核准的選項，這一步只能拒絕'), 'a card with no allow scope offers no generic 允許 (red-blue 2026-12-22)');
  // a Codex downgrade shows the actual reported values in the mode line,
  // in every shape, not 照它自己的設定 (review 2026-12-21)
  for (const [detail, want] of [
    [{ sandbox: 'read-only', approvalPolicy: 'on-request', wantSandbox: 'workspace-write', wantApproval: 'on-request', assumed: [] }, /Codex 回報為 read-only（只能看、不能改檔）.*跟你的設定 workspace-write/],
    [{ sandbox: 'workspace-write', approvalPolicy: 'on-request', wantSandbox: 'danger-full-access', wantApproval: 'never', assumed: [] }, /Codex 回報為 workspace-write（只能寫這個資料夾）.*danger-full-access/],
    [{ sandbox: 'workspace-write', approvalPolicy: 'on-request', wantSandbox: 'workspace-write', wantApproval: 'never', assumed: [] }, /Codex 回報為 workspace-write.*on-request.*跟你的設定 workspace-write／never/],
    [{ sandbox: 'workspace-write', approvalPolicy: 'on-request', wantSandbox: 'read-only', wantApproval: 'on-request', assumed: ['sandbox'] }, /Codex 回報為 workspace-write.*你沒有在設定裡寫 sandbox/],
  ]) {
    const [line, title] = g.provModeText('codex', '', 'actual', detail);
    assert.match(line, want, line);
    assert.ok(!/照它自己的設定/.test(line), 'the config line does not stand over a downgrade: ' + line);
    assert.match(line, /授權卡/, 'whether a card comes is still said: ' + line);
    assert.match(title, /實際回報/, title);
  }
  assert.ok(page.includes("provModeText(s.provider, s.access || '', s.accessSource || '', s.accessDetail || null)"), 'the detail rides from the board, one source');
  // a secret answer box gets no mic (review 2026-12-21): speaking a secret into
  // a transcription service is not what the masked box promises
  assert.ok(page.includes("text.dataset.nomic = ''; }"), 'secret box marked no-mic for the shared mic');
  assert.ok(/if \(!q\.isSecret\) \{[^}]*mic/.test(page) || page.includes('const mic = q.isSecret ? null :'), 'no mic button built for a secret box');
  assert.ok(page.includes('if (!q.isSecret && voice.state && was'), 'a secret box never inherits a running mic on redraw');
  assert.ok(page.includes("(current-password|new-password|one-time-code)"), 'a password-autocomplete box gets no shared mic either');
  assert.ok(page.includes('授權沿用各家自己的設定，看板不另外卡'), 'settings says the same as the title line');
  assert.ok(page.includes('Codex、Copilot、Gemini、Antigravity 的權限'), 'settings permissions cover all four');
  assert.ok(page.includes('Antigravity 照它自己的設定（它的授權卡只有「是」和「否」'), 'and say what an Antigravity card offers');
  assert.ok(!/Gemini[^']*免費版也可以/.test(page), 'Gemini is never sold as free (2026-12-18)');
  // the install hint joined to what follows does not double its full stop
  assert.ok(page.includes("installHint.replace(/。+$/, '')"), 'queue row: hint full stop taken off before the label words');
  assert.ok(page.includes("replace(/。+$/, '') + '。已經先幫你改選 Claude"), 'new conversation: same join, one full stop');
  // ⇄ and its popover name who is next, not only who is current
  assert.ok(page.includes("'，下一個：' + next.display"), '⇄ aria names the next item');
  assert.ok(page.includes("'，下一個：' + nextItem.display"), 'popover dialog names the next item');
  assert.ok(page.includes("item.next ? '下一個' : ''"), 'popover row words say 下一個');
  // the small button stays DESIGN's 28 site-wide, 44 for a finger
  assert.match(page, /@media \(pointer: coarse\) \{ \.btn\.small \{ min-height: 44px; \} \}/, 'small buttons get 44 on touch');
});


// dragReorder (2026-12-12): the shared pointer drag, sliced out and driven with real pointer
// events on fake rows (no browser here, so the rows' rectangles are given, as the other page
// tests give their scroll boxes). This is the queue's shape: a handle button, rows in a column.
test('dragReorder: a finger drags a queue row to a new place; Esc, a second finger and a press do not', () => {
  const a = page.indexOf('function dragReorder('), b = page.indexOf('\nconst ld =', a);
  assert.ok(a > 0 && b > a, 'dragReorder is there');
  const mkEl = (top) => {
    const el = { top, height: 40, on: {}, captured: null,
      getBoundingClientRect: () => ({ top: el.top, height: el.height, left: 0, right: 300, bottom: el.top + el.height }),
      addEventListener(k, fn) { (el.on[k] = el.on[k] || []).push(fn); },
      removeEventListener(k, fn) { el.on[k] = (el.on[k] || []).filter((f) => f !== fn); },
      setPointerCapture(id) { el.captured = id; } };
    const set = new Set();
    el.classList = { add: (c) => set.add(c), remove: (...cs) => cs.forEach((c) => set.delete(c)), contains: (c) => set.has(c) };
    el.fire = (k, e) => { for (const fn of el.on[k] || []) fn(Object.assign({ preventDefault() {}, stopPropagation() {} }, e)); };
    return el;
  };
  const rows = [mkEl(0), mkEl(40), mkEl(80)], handle = mkEl(0), root = mkEl(0);
  const g = { document: { documentElement: root }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, setTimeout };
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + '\n;this.dragReorder = dragReorder;', g);
  const drops = [], alts = [], heldSeen = [];
  g.dragReorder(handle, {
    heldEl: rows[0], preventDefault: true,
    marks: () => rows,
    spot: (x, y) => { for (const r of rows) if (y <= r.top + r.height / 2) return { el: r, after: false, id: rows.indexOf(r) }; return { el: rows[2], after: true, id: 2 }; },
    onHeld: (h) => heldSeen.push(h),
    onDrop: (at) => drops.push(at && [at.id, at.after]),
    onAlt: (dir) => alts.push(dir),
  });
  const pt = (x, y, id = 7, type = 'touch') => ({ clientX: x, clientY: y, pointerId: id, pointerType: type, isPrimary: id !== 9, button: 0, buttons: 1 });
  // a press that barely moves is not a drag: nothing held, nothing dropped
  handle.fire('pointerdown', pt(10, 10)); handle.fire('pointermove', pt(12, 12)); handle.fire('pointerup', pt(12, 12));
  assert.deepStrictEqual([drops, heldSeen], [[], []], 'a press is not a drag');
  // a real drag: down on the handle, past the threshold, down over the last row, let go
  handle.fire('pointerdown', pt(10, 10));
  handle.fire('pointermove', pt(10, 30));
  assert.strictEqual(handle.captured, 7, 'the pointer is captured once held');
  assert.ok(rows[0].classList.contains('drag-held') && root.classList.contains('drag-moving'), 'held row fades, page shows grabbing');
  assert.ok(rows[1].classList.contains('drag-before'), 'landing line before the row under the finger');
  handle.fire('pointermove', pt(10, 115));
  assert.ok(rows[2].classList.contains('drag-after') && !rows[1].classList.contains('drag-before'), 'the line follows to after the last row');
  // a second finger lifting mid-drag does not drop it
  handle.fire('pointerup', pt(10, 115, 9));
  assert.deepStrictEqual(drops, [], 'second finger: still held');
  handle.fire('pointerup', pt(10, 115));
  assert.deepStrictEqual(drops, [[2, true]], 'let go after the last row');
  assert.ok(!rows[0].classList.contains('drag-held') && !rows[2].classList.contains('drag-after'), 'marks cleared');
  assert.deepStrictEqual(heldSeen, [true, false], 'aria-grabbed follows');
  // Esc mid-drag puts it back: onDrop(null), no save
  handle.fire('pointerdown', pt(10, 10)); handle.fire('pointermove', pt(10, 90));
  handle.fire('keydown', { key: 'Escape' });
  assert.deepStrictEqual(drops, [[2, true], null], 'Esc cancels');
  handle.fire('pointerup', pt(10, 90));
  assert.strictEqual(drops.length, 2, 'letting go after Esc does nothing');
  // a cancelled pointer likewise
  handle.fire('pointerdown', pt(10, 10)); handle.fire('pointermove', pt(10, 90));
  handle.fire('pointercancel', pt(10, 90));
  assert.deepStrictEqual(drops[2], null, 'pointercancel cancels');
  // Alt+arrows go to onAlt; plain arrows do not
  handle.fire('keydown', { key: 'ArrowDown', altKey: true });
  handle.fire('keydown', { key: 'ArrowUp', altKey: true });
  handle.fire('keydown', { key: 'ArrowDown' });
  assert.deepStrictEqual(alts, [1, -1]);
  // the side nav's shape: mouse only, letting go is not a click
  const nav = mkEl(0), navDrops = [];
  g.dragReorder(nav, { heldEl: nav, mouseOnly: true, suppressClick: true, marks: () => [nav], spot: () => ({ el: nav, after: true }), onDrop: (at) => navDrops.push(!!at) });
  nav.fire('pointerdown', pt(5, 5, 3, 'touch')); nav.fire('pointermove', pt(5, 60, 3, 'touch')); nav.fire('pointerup', pt(5, 60, 3, 'touch'));
  assert.deepStrictEqual(navDrops, [], 'a finger does not drag a nav place');
  nav.fire('pointerdown', pt(5, 5, 3, 'mouse')); nav.fire('pointermove', pt(5, 60, 3, 'mouse'));
  assert.ok(nav.classList.contains('drag-held'));
  nav.fire('pointerup', pt(5, 60, 3, 'mouse'));
  assert.deepStrictEqual(navDrops, [true], 'the mouse drags it');
  assert.ok((nav.on.click || []).length >= 1, 'the click after letting go is suppressed');
});

// the provider table on a phone, measured from the CSS itself (no browser here): at 360px the
// name column keeps room for Copilot and its second line, and long figures wrap in their column
test('provider table phone columns: measured at 360px from the stylesheet', () => {
  const cols = page.match(/\.mtable(?:\[data-w~="480"\])?\.providers \.trow \{ grid-template-columns: minmax\(0, 1fr\) (\d+)px (\d+)px (\d+)px; \}/g);
  assert.strictEqual(cols.length, 2, 'desktop and phone column sets');
  const phone = cols[1].match(/(\d+)px (\d+)px (\d+)px/).slice(1).map(Number);
  const warPad = Number(page.match(/@media \(max-width: 720px\)[^{]* \{ \.war \{ padding-left: (\d+)px/)[1]);
  const cardPad = Number(page.match(/:root\[data-skin\] \.war \.mtable \{[^}]*padding: \d+px (\d+)px/)[1]);
  const rowPad = Number(page.match(/\.trow \{[^}]*padding: \d+px (\d+)px;/)[1]);
  const gap = Number(page.match(/\.trow \{[^}]*gap: (\d+)px;/)[1]);
  const nameAt = (w) => w - 2 * warPad - 2 * cardPad - 2 * rowPad - 3 * gap - phone.reduce((x, y) => x + y, 0);
  assert.ok(nameAt(360) >= 64, 'name column at 360px: ' + nameAt(360) + 'px (Copilot at 14px is about 52)');
  assert.ok(nameAt(390) >= 90, 'name column at 390px: ' + nameAt(390) + 'px');
  assert.match(page, /\.mtable\[data-w~="480"\]\.providers \.trow \.n \{ font-size: var\(--fs-sm\); white-space: normal; \}/, 'long figures wrap, not run over');
  // the longest usual figures at --fs-sm (13px: a CJK glyph 13, a tabular digit about 7.2)
  const width = (t) => [...t].reduce((w, c) => w + (/[^\x00-\xff]/.test(c) ? 13 : /[0-9]/.test(c) ? 7.2 : 3.6), 0);
  // wrapping breaks at the spaces, so each word of a figure must fit its column on its own
  for (const [fig, col] of [['至少 123 萬', phone[0]], ['至少 12.3 點', phone[1]], ['至少 123 回合', phone[2]], ['未知', phone[0]]]) {
    for (const word of fig.split(' ')) assert.ok(width(word) <= col, fig + ': "' + word + '" is ' + width(word) + 'px in a ' + col + 'px column');
  }
});

test('下一步: the setting nextGoal off - the small model is not asked and 「交給 goal2 做完」 is not offered; on - it is', async () => {
  const a = page.indexOf('const NEXT_TEXT = '), b = page.indexOf('\n// guard: only replace what is drawn', a);
  const run = async (prefsNow) => {
    const appended = [], asked = [];
    const mk = (tag, cls, text) => { const n = { tag, cls, text, kids: [], dataset: {}, title: '', isConnected: false, append(...k) { this.kids.push(...k); }, remove() {}, addEventListener() {} }; return n; };
    const col = { querySelector: () => null, append: (n) => appended.push(n) };
    const s = { sessionId: 'S', owner: 'board', next: [{ key: 'goal', cmd: '/goal2:goal' }, { key: 'commit', cmd: '/git-commit' }] };
    const g = { Map, Set, Date, Promise, String, Math, Array, Object,
      $: (id) => (id === 'col' ? col : null), cur: () => s, liveOrListed: () => 'idle', pending: new Set(), liveNode: null,
      items: [{ role: 'user', text: '改一下' }, { role: 'assistant', text: '第 9 封還沒改', id: 'm1' }],
      el: mk, prefs: () => prefsNow, say() {}, copyText: async () => {},
      api: (p, body) => { asked.push(p); return Promise.resolve({ ok: true, data: { show: true, items: ['第 9 封'] } }); } };
    vm.createContext(g); vm.runInContext(page.slice(a, b) + '\n;this.drawNext = drawNext;', g);
    g.drawNext(); await settle();
    const labels = appended.flatMap((bar) => bar.kids.map((k) => k.text));
    return { asked, labels };
  };
  const on = await run({});
  assert.deepStrictEqual(on.asked, ['/api/next/judge'], 'on (the default): asked');
  assert.ok(on.labels.includes('交給 goal2 做完'), 'on: offered - ' + on.labels.join(','));
  const off = await run({ nextGoal: false });
  assert.deepStrictEqual(off.asked, [], 'off: not asked');
  assert.ok(!off.labels.includes('交給 goal2 做完'), 'off: not offered - ' + off.labels.join(','));
});

test('second review B/H/L: another plan\'s bars not drawn, none-running carries its age, refresh wording truthful', () => {
  const a = page.indexOf('function quotaQueue'), b = page.indexOf('// ⇄, bound to the line', a);
  const g = {}; vm.createContext(g);
  vm.runInContext(page.slice(a, b) + ';this.quotaCardUnknown = quotaCardUnknown; this.quotaProviderFigures = quotaProviderFigures;', g);
  const q = (plan, accountId, extra) => Object.assign({ queue: [
    { id: 'codex:' + accountId, provider: 'codex', accountId, display: 'Codex', current: true, status: '目前登入的是 Plus，這一項的額度未知' }],
    providerQuota: { provider: 'codex', plan, windows: [{ minutes: 300, pct: 99, resetsAt: 1 }], seenAt: 1 } }, extra || {});
  assert.strictEqual(g.quotaProviderFigures(q('plus', 'api-key')), null, 'Plus bars not drawn under the API-key label');
  assert.strictEqual(g.quotaCardUnknown(q('plus', 'api-key')).accountId, 'api-key', 'said unknown instead');
  assert.ok(g.quotaProviderFigures(q(' Plus ', 'plus')), 'normalized plan matches its own item');
  assert.ok(g.quotaProviderFigures(q('pro', 'plus')), 'an unrecognized plan is not a mismatch: figures apply');
  assert.strictEqual(g.quotaProviderFigures(q('plus', 'api-key', {})), null);
  const draw = page.slice(page.indexOf('function drawSideQuota'), page.indexOf('function moreQuota'));
  assert.match(draw, /目前沒有可顯示的額度（' \+ \(noneAge/, 'none-running says how old the figures are');
  assert.match(draw, /usedUpNoWindow[\s\S]{0,200}額度用完（/, 'no window but used up (reached/credits): the card says used up, like the relay question');
  assert.match(draw, /unknown\.planMismatch \? unknown\.status/, 'mismatch reason from the queue row status');
  assert.doesNotMatch(page, /顯示的就是那次查到的數字/, 'asked:false does not claim the figures are that asking\'s');
  assert.match(page, /30 秒內剛蒐集過，這次沒有再蒐集；數字的新舊看卡片上的時間/);
});

test('asset ledger survives the accounts redraw (2026-12-21: clicking the ledger link landed on settings, then the ledger vanished)', () => {
  // the accounts draw() clears its box on every redraw (the /api/accounts answer,
  // a queue edit, a login), so the ledger must not live inside that box: it gets
  // its own container on the pane, below the accounts box
  assert.match(page, /const draw = \(d, focus, focusAdd\) => \{\s+if \(!d\) return;\s+lastD = d;\s+box\.textContent = '';/, 'the accounts redraw still clears only its own box');
  const at = page.indexOf("lh.id = 'setAssets'");
  assert.ok(at > 0, 'the ledger heading is there');
  const block = page.slice(page.lastIndexOf('// The asset ledger', at), at + 400);
  assert.match(block, /const lwrap = el\('div', 'auth-list acct-list'\); pane\.append\(lwrap\);/, 'the ledger has its own container on the pane, keeping the list spacing and phone wrap');
  assert.match(block, /lh\.id = 'setAssets'; lwrap\.append\(lh\);/, 'the heading goes in the ledger container, not the accounts box');
  assert.doesNotMatch(block, /box\.append\(lh\)/, 'never into the box the accounts redraw clears');
  assert.match(page, /const lbox = el\('div'\); lwrap\.append\(lbox\);/, 'the ledger body too, not only its heading');
  assert.match(page, /lwrap\.append\(el\('div', 'hint', '你的 skills/, 'and its explanation');
  // and the link lands on the heading again after a section above fills in late
  // and pushes it down, until the reader touches the page
  assert.match(page, /Math\.abs\(offOf\(\) - landed\) > 4\) \{ h\.scrollIntoView\(\{ block: 'start' \}\);/, 'the link re-lands after a late fill pushes the heading away');
  assert.match(page, /for \(const t of \['pointerdown', 'wheel', 'touchstart', 'keydown'\]\) document\.addEventListener\(t, stop, true\)/, 'any touch of the page stops the re-landing');
  assert.match(page, /\.set-scroll #setAssets \{ scroll-margin-top/, 'the heading lands below the sticky jump bar, not under it');
});

test('phone composers grow with the words (2026-12-21: home box two lines tall, text cut off, keyboard half the screen)', () => {
  // the home box: fitted to its words on input and when drawn, capped by a share
  // of the visible height (--app-h is the part above the keyboard), scrolling
  // inside only past the cap -- never a fixed two-line box the words hide in
  assert.match(page, /\.home-ask textarea \{[^}]*max-height: 320px; max-height: min\(320px, calc\(var\(--app-h, calc\(100dvh \/ var\(--zv, var\(--z, 1\)\)\)\) \* 0\.45\)\)/, 'home box cap is a share of the visible height, not two lines (the no---app-h fallback divided by the text size, as .app is, and a plain 320px under it for an engine without dvh)');
  const home = page.slice(page.indexOf("ta.id = 'homeAsk'"), page.indexOf("const chip = el('div', 'home-folder')"));
  assert.match(home, /const fitHome = \(\) => \{ if \(!ta\.isConnected\) return; ta\.style\.height = 'auto'; ta\.style\.height = ta\.scrollHeight \+ 'px'; ta\.style\.overflowY = 'auto';/, 'home box fitted to its words; overflow auto, never hidden - the keyboard shrinking the cap must not clip them unscrollably');
  assert.match(page, /const over = go\.getBoundingClientRect\(\)\.bottom - sc\.getBoundingClientRect\(\)\.bottom; if \(over > 0\) sc\.scrollTop \+= over \/ \(VP\.rectPerCss \|\| 1\) \+ 8;/, 'grown past the visible part: the page scrolls so send stays in sight above the keyboard (rect px into CSS px, or a zoomed page overshoots)');
  assert.match(home, /homeFitListen\(fitHome\);/, 'keyboard up or down, turned sideways: fitted again, not only on the next keystroke (the once-only listener itself is behaviour-tested below)');
  assert.match(page, /ta\.addEventListener\('input', \(\) => \{ fitHome\(\); homeDraft = ta\.value;/, 'grows as you type or paste');
  assert.match(page, /homeSync\(\); fitHome\(\);/, 'and when drawn with a draft already in it');
  assert.match(page, /\.pane\.home-pane\.home-new::before, :root\[data-skin\] \.scroll > \.pane\.home-pane\.home-new::after \{ content: ""; flex: 1 1 auto; min-height: 0; \}/, 'centred by spacers: the last child is display:none when setup is complete, so its auto margin never centred anything (review 2026-12-21); spacers shrink so grown content scrolls');
  assert.doesNotMatch(page, /\.home-new > :last-child \{ margin-bottom: auto/, 'no auto margin on the possibly-hidden last child');
  assert.doesNotMatch(page, /\.pane\.home-pane\.home-new \{[^}]*justify-content: center/, 'not justify-content centring, whose overflow cannot be scrolled to');
  // the conversation box: same cap, no 200px ceiling that leaves a phone box
  // short while the keyboard takes half the screen
  assert.match(page, /\.composer textarea \{[^}]*max-height: 320px; max-height: min\(320px, calc\(var\(--app-h, calc\(100dvh \/ var\(--zv, var\(--z, 1\)\)\)\) \* 0\.45\)\)/, 'conversation box cap likewise');
  assert.doesNotMatch(page, /Math\.min\(200, ta\.scrollHeight\)/, 'no 200px ceiling left in the fit or the voice fill');
  assert.match(page, /const fit = \(\) => \{ if \(!ta\.value\) \{ ta\.style\.height = ''; ta\.style\.overflowY = ''; return; \} if \(!ta\.isConnected \|\| !ta\.offsetParent\) return;[^\n]*?ta\.style\.height = 'auto'; ta\.style\.height = ta\.scrollHeight \+ 'px'; ta\.style\.overflowY = 'auto'; \};/, 'conversation box fitted, overflow auto as the home box');
});

test('用誰開新對話 lists only the relay queue (2026-12-21: not everything installed on the machine)', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /queue: accounts\.queueView\(\)\.map\(\(i\) => \(\{ provider: i\.provider, display: i\.display, enabled: i\.enabled, current: i\.current, runs: !!i\.runs, usable: i\.usable, status: i\.status, installed: i\.installed, signedIn: i\.signedIn, usedUp: i\.usedUp \}\)\), claudeDisplay:/, 'the page is told the queue members, whether each can run, and which Claude account runs');
  assert.match(page, /const homeQueue = \(\) => Array\.isArray\(features\.queue\) \? features\.queue\.filter\(\(i\) => i\.enabled !== false\) : null;/, 'rows come from the queue, enabled members only; no queue sent is unknown, not empty');
  assert.match(page, /lgroup\(homeProvRows\(done\)\)/, 'the menu rows are homeProvRows, behaviour-tested below');
  assert.doesNotMatch(page, /features\.(codex|copilot|gemini) && features\.\1\.installed/, 'installed-on-the-machine no longer decides the list');
  assert.ok((page.match(/homeProvFix\(\);/g) || []).length >= 3, 'stale-pick reset run in the menu rows, when the page is drawn, and before sending');
});

test('用誰開新對話 rows behave: Claude account named is the one that runs, fallback kept, stale pick said (review 2026-12-21)', () => {
  const a = page.indexOf('let homeDraft'), b = page.indexOf('// Who runs the conversation on screen', a);
  assert.ok(a > 0 && b > a, 'home provider state and rows are there');
  const said = [];
  const g = { features: {}, say: (m) => said.push(m) };
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + ';this.homeProvRows = homeProvRows; this.homeProvFix = homeProvFix; this.homeProv = homeProv; this.setHome = (p, fb) => { homeProvider = p; homeClaudeFallback = !!fb; }; this.getHome = () => homeProvider;', g);
  const item = (provider, display, extra) => Object.assign({ provider, display, enabled: true, usable: true, status: '已安裝', installed: true, signedIn: true }, extra || {});
  // queue sits on Copilot; Claude B is first in the queue but A is the Claude
  // account a Claude conversation actually runs under (runs) - the row names A
  g.features = { defaultProvider: 'copilot', queue: [
    item('copilot', 'Copilot · Free', { current: true }),
    item('claude', 'Claude · B帳號'),
    item('claude', 'Claude · A帳號', { runs: true }),
  ] };
  let rows = g.homeProvRows(() => {});
  assert.deepStrictEqual(Array.from(rows, (r) => r.title), ['Copilot · Free', 'Claude · A帳號'], 'Claude row names the account that will run, not the first in the queue');
  assert.match(rows[1].where, /會用這個帳號/, 'and says that account is the one used');
  // the other direction: A first, B runs
  g.features.queue = [item('copilot', 'Copilot · Free', { current: true }), item('claude', 'Claude · A帳號'), item('claude', 'Claude · B帳號', { runs: true })];
  rows = g.homeProvRows(() => {});
  assert.strictEqual(rows[1].title, 'Claude · B帳號', 'either order, the running account is named');
  // running Claude account not in the queue at all: named from the board, said plainly
  g.features = { defaultProvider: 'copilot', claudeDisplay: 'Claude · 預設帳號', queue: [item('copilot', 'Copilot · Free', { current: true }), item('claude', 'Claude · B帳號')] };
  rows = g.homeProvRows(() => {});
  assert.strictEqual(rows[1].title, 'Claude · 預設帳號', 'the account that runs is named even when it is not a queue member');
  assert.match(rows[1].where, /不在佇列/, 'and that is said, not hidden');
  // running account unsigned: the row is dead even though another Claude account is fine
  g.features = { defaultProvider: 'copilot', queue: [item('copilot', 'Copilot · Free', { current: true }),
    item('claude', 'Claude · B帳號'), item('claude', 'Claude · A帳號', { runs: true, usable: false, signedIn: false, status: '未登入' })] };
  rows = g.homeProvRows(() => {});
  assert.strictEqual(rows[1].kind, 'idle', 'unsigned running account does not wear the running dot');
  g.setHome(null); rows[1].go();
  assert.strictEqual(g.getHome(), null, 'pressing it does not pick a Claude that cannot run');
  assert.match(said.pop(), /還沒登入/, 'it says how to fix it');
  // displayed account not in the queue, signed in, while the Claude account
  // that IS in the queue is unsigned: judged by the displayed one, so the
  // row can be picked and does not wear the other account's 未登入
  g.features = { defaultProvider: 'copilot', claudeDisplay: 'Claude · 預設帳號', claudeSignedIn: true, queue: [item('copilot', 'Copilot · Free', { current: true }),
    item('claude', 'Claude · B帳號', { usable: false, signedIn: false, status: '未登入' })] };
  g.setHome(null); rows = g.homeProvRows(() => {});
  assert.strictEqual(rows[1].title, 'Claude · 預設帳號');
  assert.strictEqual(rows[1].kind, 'run', 'the other account being unsigned does not grey out the displayed one');
  assert.doesNotMatch(rows[1].where, /未登入/, 'nor is its status said in the displayed account\'s place: ' + rows[1].where);
  rows[1].go();
  assert.strictEqual(g.getHome(), '', 'pressing it picks Claude, the displayed account runs');
  // the reverse: displayed account unsigned, queue Claude fine - still dead
  g.features = { defaultProvider: 'copilot', claudeDisplay: 'Claude · 預設帳號', claudeSignedIn: false, queue: [item('copilot', 'Copilot · Free', { current: true }),
    item('claude', 'Claude · B帳號')] };
  g.setHome(null); rows = g.homeProvRows(() => {});
  assert.strictEqual(rows[1].kind, 'idle', 'unsigned displayed account does not wear the running dot');
  assert.match(rows[1].where, /未登入/, 'and that is said on the row: ' + rows[1].where);
  rows[1].go();
  assert.strictEqual(g.getHome(), null, 'pressing it does not pick a Claude that cannot run');
  assert.match(said.pop(), /還沒登入/, 'it says how to fix it');
  // provider-not-installed fallback: page said 已改選 Claude, so Claude stands
  // even though Claude is not in the queue - the next press opens Claude
  g.features = { defaultProvider: 'copilot', queue: [item('copilot', 'Copilot · Free', { current: true }), item('gemini', 'Gemini · API key', { installed: false, usable: false, status: '未安裝' })] };
  g.setHome('', true); g.homeProvFix();
  assert.strictEqual(g.homeProv(), '', 'fallback Claude is kept, not silently back to Copilot');
  // a hand pick removed in another tab: cleared, and said out loud once
  g.setHome('gemini'); g.features.queue = [item('copilot', 'Copilot · Free', { current: true })];
  g.homeProvFix(); g.homeProvFix();
  assert.strictEqual(g.getHome(), null, 'stale hand pick falls back to the queue position');
  assert.strictEqual(said.filter((m) => /不在接力佇列/.test(m)).length, 1, 'said once, not silently, not repeatedly: ' + said.join(' | '));
  // old board: no queue sent, sitting on Copilot - Claude is still offered
  g.features = { defaultProvider: 'copilot' }; g.setHome(null);
  rows = g.homeProvRows(() => {});
  assert.deepStrictEqual(Array.from(rows, (r) => r.title), ['Claude', 'Copilot'], 'old board menu still has Claude beside the current provider');
  assert.strictEqual(rows[1].on, true, 'current provider checked');
  // no enabled member: the empty-queue guidance actually appears
  g.features = { defaultProvider: 'claude', queue: [item('copilot', 'Copilot · Free', { enabled: false })] };
  rows = g.homeProvRows(() => {});
  assert.strictEqual(rows.length, 1);
  assert.match(rows[0].where, /佇列.*沒有啟用|佇列是空的/, 'empty guidance shown: ' + rows[0].where);
  assert.match(rows[0].where, /設定/, 'and where to add one');
  // only Claude in the queue: how to add another provider is said on the row
  g.features = { defaultProvider: 'claude', queue: [item('claude', 'Claude · 預設帳號', { current: true, runs: true })] };
  rows = g.homeProvRows(() => {});
  assert.match(rows[0].where, /要換一家.*設定/, 'single-provider guidance shown: ' + rows[0].where);
  // the poll redraws the home page when who it opens with changes: the
  // shape carries homeProv(), so the queue moving in another tab (or a
  // stale hand pick cleared by the poll's homeProvFix) is not left saying
  // the old provider until the menu or the send
  Object.assign(g, { hmShape: () => 'hm', officeCounts: () => ({}), homeChipKinds: () => ['wait'], homeMine: () => [], homeFolders: () => [1] });
  const shapeLine = page.slice(page.indexOf('const homeShapeNow'), page.indexOf('\n', page.indexOf('const homeShapeNow')));
  vm.runInContext(shapeLine.split('   //')[0] + ';this.homeShapeNow = homeShapeNow;', g);   // (the line's own trailing comment would comment the export out)
  g.features = { defaultProvider: 'claude', queue: [item('claude', 'Claude · 預設帳號', { current: true, runs: true })] };
  g.setHome(null); const shapeClaude = g.homeShapeNow();
  g.features = { defaultProvider: 'copilot', queue: [item('copilot', 'Copilot · Free', { current: true })] };
  assert.notStrictEqual(g.homeShapeNow(), shapeClaude, 'queue position moved in another tab: the shape changes, the page redraws');
  // resize refit listeners are registered once, however often the home
  // page is drawn, and a resize fits the box drawn last - behaviour, run
  // in a vm with counting listeners, not a string match on the source
  const fa = page.indexOf('let homeFitNow'), fb = page.indexOf('function drawHomeDaily', fa);
  assert.ok(fa > 0 && fb > fa, 'home fit listener is there');
  const winL = [], vvL = []; let box = { isConnected: true };
  const fg = { addEventListener: (t, fn) => winL.push([t, fn]), visualViewport: { addEventListener: (t, fn) => vvL.push([t, fn]) },
    document: { getElementById: () => box } };
  fg.window = fg;
  vm.createContext(fg);
  vm.runInContext(page.slice(fa, fb) + ';this.homeFitListen = homeFitListen;', fg);
  const fitted = [];
  for (let i = 0; i < 5; i++) fg.homeFitListen(() => fitted.push(i));   // five draws
  assert.deepStrictEqual(winL.map((x) => x[0]), ['resize'], 'one window resize listener after five draws, not five');
  assert.deepStrictEqual(vvL.map((x) => x[0]), ['resize'], 'one visualViewport resize listener likewise');
  winL[0][1](); vvL[0][1]();
  assert.deepStrictEqual(fitted, [4, 4], 'a resize fits the box drawn last, never a drawn-over one');
  box = null; winL[0][1]();
  assert.deepStrictEqual(fitted, [4, 4], 'no home box on the page: a resize does nothing');
});


test('已改選 Claude notice survives the poll redraw, queue stand-ins keep the board shape (review 2026-12-21)', () => {
  const a = page.indexOf('let homeDraft'), b = page.indexOf('// Who runs the conversation on screen', a);
  const said = [];
  const g = { features: {}, say: (m) => said.push(m) };
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + ';this.homeProvRows = homeProvRows; this.homeProvFix = homeProvFix; this.homeQueueShape = homeQueueShape; this.setHome = (p, fb) => { homeProvider = p; homeClaudeFallback = !!fb; }; this.setBad = (t) => { homeBad = t; }; this.getBad = () => homeBad;', g);
  // the stand-in shape is the board's shape: every field server.js cuts a queueView row to, no more
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const sent = server.match(/queue: accounts\.queueView\(\)\.map\(\(i\) => \(\{([^}]*)\}\)\)/);
  assert.ok(sent, 'server sends the queue rows');
  const sentKeys = [...sent[1].matchAll(/(\w+):/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(Object.keys(g.homeQueueShape({})).sort(), sentKeys, 'homeQueueShape fields match the queueView rows the board sends - a field added there fails here until the stand-ins carry it');
  assert.deepStrictEqual(Object.keys(g.homeQueueShape({ oldBoard: true })).sort(), [...sentKeys, 'oldBoard'].sort(), 'oldBoard is the one page-only mark');
  // the notice is page state, put back on the redrawn line: a mouse press on send
  // changed the pick codex -> Claude, the shape changed with it, and the poll's
  // redraw washed the explanation away ~0.3s later (Enter held the redraw off)
  assert.match(page, /const bad = el\('div', 'bad'\); bad\.textContent = homeBad;/, 'the redrawn line starts with the notice still on it');
  assert.match(page, /sayBad\(String\(r\.data\.installHint/, 'provider-not-installed writes the notice through sayBad, into page state');
  assert.doesNotMatch(page.slice(page.indexOf('const start = async'), page.indexOf('go.addEventListener', page.indexOf('const start = async'))), /bad\.textContent =/, 'no home-send notice written only to the element a redraw replaces');
  // a fresh pick, or a stale pick cleared, takes the old notice with it
  const item = (provider, display, extra) => Object.assign({ provider, display, enabled: true, usable: true, status: '已安裝', installed: true, signedIn: true }, extra || {});
  g.features = { defaultProvider: 'claude', queue: [item('claude', 'Claude · 預設帳號', { current: true, runs: true }), item('codex', 'Codex · Plus')] };
  g.setHome('', true); g.setBad('已經先幫你改選 Claude');
  g.homeProvRows(() => {}).find((r) => r.title.startsWith('Codex')).go();
  assert.strictEqual(g.getBad(), '', 'picking Codex again: the 改選 Claude notice goes');
  g.setHome('gemini'); g.setBad('舊的說明'); g.homeProvFix();
  assert.strictEqual(g.getBad(), '', 'a stale pick cleared by homeProvFix takes its notice too');
});

test('folded lines and page-wide element references are released when their element leaves (review 2026-12-21)', () => {
  // foldLive/foldSweep: a redrawn page's folded lines are swept, their observers off
  const fa = page.indexOf('const foldLive'), fb = page.indexOf('function foldOne', fa);
  assert.ok(fa > 0 && fb > fa, 'fold sweep is there');
  let watchCb = null, watchOff = false;
  const fg = { document: { documentElement: {} },
    MutationObserver: class { constructor(cb) { watchCb = cb; } observe() {} disconnect() { watchOff = true; } } };
  vm.createContext(fg);
  vm.runInContext(page.slice(fa, fb) + ';this.foldKeep = foldKeep; this.foldLive = foldLive;', fg);
  const gone = { isConnected: false }, here = { isConnected: true }; const offs = [];
  fg.foldKeep(gone, () => offs.push('gone')); fg.foldKeep(here, () => offs.push('here'));
  watchCb([{ removedNodes: [1] }]);
  assert.deepStrictEqual(offs, ['gone'], 'the line that left the page is released, the one still on it is not');
  assert.strictEqual(fg.foldLive.size, 1);
  here.isConnected = false; watchCb([{ removedNodes: [1] }]);
  assert.deepStrictEqual(offs, ['gone', 'here'], 'leaving later releases it then');
  assert.strictEqual(watchOff, true, 'nothing folded: the shared watcher itself goes');
  // pageRefsSweep: pressed / mic / tooltip / home-fit references to a drawn-over element
  const pa = page.indexOf('function pageRefsSweep()'), pb = page.indexOf("document.addEventListener('focusin'", pa);
  assert.ok(pa > 0 && pb > pa, 'pageRefsSweep is there');
  const elx = (on) => ({ isConnected: on });
  const pg = { pressed: { el: elx(false), timer: 0 }, fmic: { at: elx(false) }, voice: { state: '', target: null },
    tipFor: elx(false), tipBox: null, tipHeld: [Object.assign(elx(false), { dataset: {}, hasAttribute: () => false, setAttribute() {} }), elx(true)], homeFitNow: () => {}, document: { getElementById: () => null },
    clearTimeout, fmicHide: () => { pg.fmic.at = null; }, tipHide: () => { pg.tipFor = null; } };
  vm.createContext(pg);
  vm.runInContext(page.slice(pa, pb) + ';this.pageRefsSweep = pageRefsSweep; this.get = () => ({ pressed, tipFor, tipHeld, homeFitNow });', pg);
  pg.pageRefsSweep();
  const got = pg.get();
  assert.deepStrictEqual([got.pressed, pg.fmic.at, got.tipFor, got.tipHeld.length, got.homeFitNow], [null, null, null, 1, null],
    'every reference to a gone element is dropped (the still-connected held title stays), so its tree is not kept alive');
  assert.match(page, /async function poll\(\) \{\n  if \(!TOKEN\) return;[^\n]*\n  pageRefsSweep\(\);/, 'swept on the poll, not only when somebody remembers');
});

test('ledger landing: a programmatic scroll away is not pulled back (review 2026-12-21)', () => {
  const a = page.indexOf('function landOnLedger'), b = page.indexOf('function node(it)', a);
  assert.ok(a > 0 && b > a, 'landOnLedger is there');
  // a scroll box and heading with just enough geometry: heading offset moves
  // when content above fills in (push) or the box is scrolled (scrollTop)
  const listeners = {};
  let push = 0, landedScrolls = 0;
  const sc = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (t, fn) => { listeners[t] = fn; }, removeEventListener: (t) => { delete listeners[t]; } };
  const h = { isConnected: true, parentElement: { parentElement: {} }, closest: () => sc,
    getBoundingClientRect: () => ({ top: 100 + push - sc.scrollTop }),
    scrollIntoView: () => { landedScrolls++; sc.scrollTop = 100 + push - 100; } };
  let moCb = null, moOff = false;
  const g = { view: 'settings', document: { addEventListener: () => {}, removeEventListener: () => {} },
    MutationObserver: class { constructor(cb) { moCb = cb; } observe() {} disconnect() { moOff = true; } },
    setTimeout: () => 0 };
  vm.createContext(g);
  vm.runInContext(page.slice(a, b) + ';this.landOnLedger = landOnLedger;', g);
  g.landOnLedger(h);
  assert.strictEqual(landedScrolls, 1, 'landed on the heading');
  assert.strictEqual(typeof listeners.scroll, 'function', 'scrolls are watched, not only input events');
  // late fill above pushes the heading down: re-land (the original fix)
  push = 60; moCb();
  assert.strictEqual(landedScrolls, 2, 'late fill pushing the heading re-lands');
  assert.strictEqual(sc.scrollTop, 60, 'back on the heading');
  // our own re-land scroll event does not stop the landing
  listeners.scroll();
  assert.strictEqual(moOff, false, 'own scroll does not stop it');
  push = 90; moCb();
  assert.strictEqual(landedScrolls, 3, 'still re-landing after own scroll');
  // the program scrolls elsewhere with no input event (tour, jump, redraw):
  // that hands the page over - a later mutation must not pull it back
  sc.scrollTop = 0; listeners.scroll();
  assert.strictEqual(moOff, true, 'programmatic scroll away stops the landing');
  push = 200; moCb();
  assert.strictEqual(landedScrolls, 3, 'not pulled back to the ledger');
});

test('a notice card with a command carries a copy button, and the composer is not its hostage (2026-12-22)', () => {
  // Codex hooks not trusted yet: the card says where to trust them and
  // offers the command to copy - in the conversation flow, not a modal,
  // and drawing it never touches the foot/composer
  const at = page.indexOf("if (it.role === 'notice')");
  const seg = page.slice(at, page.indexOf("if (it.role === 'denied')", at));
  assert.match(seg, /it\.cmd/, 'the card reads its command');
  assert.match(seg, /'複製指令'/, 'with a copy button');
  assert.match(seg, /copyText\(it\.cmd\)/, 'copying that command');
  assert.doesNotMatch(seg, /drawFoot|foot|composer|disabled/, 'the card does not hide or disable the input box');
  assert.match(page, /ev\.type === 'notice'\) append\(\{ role: 'notice', text: ev\.text, cmd: ev\.cmd \}\)/, 'the live event carries the command to the card');
});

test('authorization card: long options/paths wrap, lines kept, scope readable (red-blue 2026-12-22)', () => {
  assert.match(page, /\.card\.perm \.btn \{[^}]*white-space: normal[^}]*overflow-wrap: anywhere[^}]*min-width: 0[^}]*max-width: 100%/,
    'a long rule option wraps inside the card on a phone');
  assert.match(page, /\.card\.perm \.q, \.card\.perm \.hint \{ overflow-wrap: anywhere; \}/,
    'a long path/reason with no spaces wraps too');
  assert.match(page, /\.card\.perm \.dn-step \{[^}]*white-space: pre-wrap/,
    'a multi-line command/file list keeps its lines');
  assert.match(page, /aria-describedby/, 'the card describes what/where/question, not the tool name alone');
  assert.match(page, /b\.setAttribute\('aria-label', s\.label/, 'the scope note is in the button name, not title only');
});
