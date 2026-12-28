'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/board-flow.test.js
// Getting to the conversation that waits for you (asked 2026-12-25: 97 conversations in the list, the waiting ones
// found by eye; no key went to one). Held here, the parts that decide:
//  - which rows the list shows for what is typed in its filter and for 等你 (listPick);
//  - which conversation Alt+J goes to (nextWait).
// What the keys and the filter's box do on the page itself (the approval card too): in a browser, tests/board-keys.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const cut = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a >= 0 && b > a, 'in the page: ' + from.slice(0, 50)); return page.slice(a, b); };
const g = vm.createContext({});
vm.runInContext(cut('function listPick(all, o) {', '\n// the list\'s order') + cut('function nextWait(order, waiting, from) {', '\nconst altWord') + '; this.listPick = listPick; this.nextWait = nextWait;', g);
const S = (id, x) => Object.assign({ sessionId: id, title: 'T' + id, folder: 'proj', lastUser: '', status: 'idle' }, x);
const state = (s) => (s.status === 'waiting' || s.blocked ? 'wait' : 'idle');
const ids = (rows) => rows.map((s) => s.sessionId).join('');

test('the list\'s filter: looked for in the name, the folder and the last words, the hidden ones too; nothing typed, the list as it was', () => {
  const all = [S('a', { title: '報表匯出' }), S('b', { folder: 'Billing-API' }), S('c', { lastUser: '幫我看報表的欄位' }), S('d', { hidden: true, title: '舊的報表' }), S('e', { hidden: true })];
  const pick = (o) => ids(g.listPick(all, Object.assign({ q: '', waitOnly: false, active: '', showHidden: false, state }, o)));
  assert.strictEqual(pick({}), 'abc', 'nothing asked: the hidden ones left out, as before');
  assert.strictEqual(pick({ showHidden: true }), 'abcde');
  assert.strictEqual(pick({ active: 'e' }), 'abce', 'the one open stays though hidden, as before');
  assert.strictEqual(pick({ q: '報表' }), 'acd', 'by name and by last words; a hidden one that fits is found');
  assert.strictEqual(pick({ q: '  billing ' }), 'b', 'by folder, whatever the case, the spaces around it not counted');
  assert.strictEqual(pick({ q: '沒有這個' }), '');
  assert.strictEqual(pick({ q: '沒有這個', active: 'b' }), '', 'the one open is not kept under words it does not fit');
});

test('等你: only the ones waiting for an answer, as the office counts them; with something typed, both', () => {
  // 等你 with words typed: the hidden one that fits the words stays out - 等你 N does not count it (review 2026-12-25)
  assert.strictEqual(g.listPick([S('a', { status: 'waiting', title: '報表' }), S('b', { status: 'waiting', hidden: true, title: '舊報表' }), S('c', { title: '報表二' })], { q: '報表', waitOnly: true, active: '', showHidden: false, state }).map((s) => s.sessionId).join(''), 'a');
  const all = [S('a', { status: 'waiting' }), S('b', { status: 'busy', blocked: true, title: '部署' }), S('c', { status: 'idle', group: 'yours' }), S('d', { status: 'waiting', hidden: true }), S('e', { status: 'waiting', title: '部署二' })];
  const pick = (o) => ids(g.listPick(all, Object.assign({ q: '', waitOnly: true, active: '', showHidden: false, state }, o)));
  assert.strictEqual(pick({}), 'abe', 'waiting, and held for an approval while it works; one done for you to look at is not "waiting for an answer"; a hidden one is not counted there either');
  assert.strictEqual(pick({ q: '部署' }), 'be');
  assert.strictEqual(pick({ active: 'c' }), 'abe', 'the one open, not waiting: not among them - 等你 3 is three rows');
  assert.strictEqual(ids(g.listPick(all, { q: '部署', waitOnly: false, active: 'a', showHidden: false, state })), 'be', 'nor does it stay under words it does not fit: with a filter on, the rows are what the filter says and no more');
});

test('Alt+J: the next one waiting, down the list from the one open and round to the top', () => {
  const order = ['a', 'b', 'c', 'd', 'e'], w = (...x) => new Set(x);
  assert.strictEqual(g.nextWait(order, w('b', 'd'), 'a'), 'b');
  assert.strictEqual(g.nextWait(order, w('b', 'd'), 'b'), 'd', 'from one that waits: the next, not itself');
  assert.strictEqual(g.nextWait(order, w('b', 'd'), 'd'), 'b', 'round to the top');
  assert.strictEqual(g.nextWait(order, w('b', 'd'), ''), 'b', 'none open: the first');
  assert.strictEqual(g.nextWait(order, w('b', 'd'), 'zz'), 'b', 'the one open not in the list (hidden): the first');
  assert.strictEqual(g.nextWait(order, w('c'), 'c'), '', 'the only one waiting is the one open: nowhere to go');
  assert.strictEqual(g.nextWait(order, w(), 'a'), '');
});
