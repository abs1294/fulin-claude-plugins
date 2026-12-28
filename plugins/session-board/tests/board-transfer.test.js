'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/board-transfer.test.js
// What goes between the page and the board every few seconds (measured 2026-12-25, 97 conversations on this computer:
// the list 120 to 156 KB every 3 seconds, of which 1 to 4 conversations had changed since the poll before).
//  - the page asks for the list with the mark of the one it has, and puts what comes back into it (listMerge);
//  - the timer does not ask again while the answer before is still on its way.
// The board's side (packed answers, the changed conversations only): tests/routes.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const cut = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a >= 0 && b > a, 'in the page: ' + from.slice(0, 50)); return page.slice(a, b); };

test('the list put back whole from the changed conversations: the others as they were, in the order sent; what cannot be put back is asked again whole', () => {
  const g = vm.createContext({});
  vm.runInContext(cut('const listHave = {', '\nasync function api(') + '; this.listMerge = listMerge; this.listHave = listHave;', g);
  const s = (id, x) => Object.assign({ sessionId: id, title: 't' + id }, x);
  const ids = (d) => d.sessions.map((x) => x.sessionId + ':' + x.title).join();
  const first = g.listMerge({ now: 1, listTag: 'aa', sessions: [s('a'), s('b'), s('c')] });
  assert.strictEqual(ids(first), 'a:ta,b:tb,c:tc');
  first.sessions[1].hidden = true;   // (the page writes on what it was given: not kept for the next one)
  const second = g.listMerge({ now: 2, listBase: 'aa', listTag: 'bb', sessions: [s('b', { title: 'new' })] });
  assert.strictEqual(ids(second), 'a:ta,b:new,c:tc', 'one changed, two as they were');
  assert.strictEqual(second.sessions[1].hidden, undefined, 'what the page wrote on the one before is not in this one');
  assert.notStrictEqual(second.sessions[0], first.sessions[0], 'each answer its own objects, as a whole answer would be');
  const third = g.listMerge({ now: 3, listBase: 'bb', listTag: 'cc', sessions: [s('d')], listOrder: ['d', 'c', 'a'] });
  assert.strictEqual(ids(third), 'd:td,c:tc,a:ta', 'one new, one gone, the order as sent');
  assert.strictEqual(g.listMerge({ now: 4, listBase: 'bb', listTag: 'dd', sessions: [] }), null, 'made from a list this page no longer has (an older answer come late): not put together');
  assert.strictEqual(g.listHave.tag, 'cc', 'and what the page has is left as it was');
  assert.strictEqual(g.listMerge({ now: 5, listBase: 'cc', listTag: 'ee', sessions: [], listOrder: ['a', 'zz'] }), null, 'one named that was never sent: not put together');
  const old = g.listMerge({ now: 6, sessions: [s('x')] });   // (a board from before this: no mark)
  assert.strictEqual(ids(old), 'x:tx');
  assert.strictEqual(g.listHave.tag, '', 'no mark given: the next one is asked for whole');
  assert.deepStrictEqual(g.listMerge({ error: 'bad token' }), { error: 'bad token' }, 'an answer that is no list is left alone');
});

test('the timer does not ask for the list again while the one before has not come back', async () => {
  const g = vm.createContext({ document: { hidden: false }, asked: 0, give: [] });
  g.poll = () => { g.asked++; return new Promise((ok) => g.give.push(ok)); };
  vm.runInContext('let beats = 0;\n' + cut('const pollTick = ', '\nsetInterval(pollTick, 3000);') + '; this.pollTick = pollTick; this.beatsNow = () => beats;', g);
  g.pollTick(); g.pollTick(); g.pollTick();
  assert.strictEqual(g.asked, 1, 'three ticks, the first not answered: asked once');
  assert.strictEqual(g.beatsNow(), 1, 'a beat is a poll sent: what is done every second or twentieth beat is never passed over');
  g.give[0](); await new Promise((ok) => setImmediate(ok));
  g.pollTick();
  assert.strictEqual(g.asked, 2, 'answered: the next tick asks again');
  g.give[1](); await new Promise((ok) => setImmediate(ok));
  g.document.hidden = true;   // (a tab not showing: every fifth beat only, as before)
  for (let i = 0; i < 5; i++) { g.pollTick(); if (g.give[2]) { g.give[2](); g.give.length = 2; await new Promise((ok) => setImmediate(ok)); } }
  assert.strictEqual(g.asked, 3, 'hidden: one in five');
  assert.strictEqual(g.beatsNow() % 5, 0, 'hidden: each one sent is a fifth beat, as it was (what is done every fifth beat goes with every one of them)');
});

test('an answer that begins and then stops is given up after 30 seconds more, as a failure - not waited on for ever', async () => {
  const timers = [];
  const g = vm.createContext({ TOKEN: 'k', PRESS_OWN: /x^/, pressWait: () => () => {}, timers, Promise, JSON, Object,
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].off = true; },
    AbortController: class { constructor() { const s = { aborted: false, hooks: [] }; this.signal = s; this.abort = () => { s.aborted = true; for (const h of s.hooks) h(); }; } } });
  g.fetch = (p, opt) => Promise.resolve({ status: 200, ok: true, json: () => new Promise((ok, no) => { opt.signal.hooks.push(() => no(new Error('aborted'))); }) });
  vm.runInContext(cut('async function api(', '\n// A line too long for its place') + '; this.api = api;', g);
  let out = null; g.api('/api/sessions').then((r) => { out = r; });
  await new Promise((ok) => setImmediate(ok));
  assert.strictEqual(out, null, 'the head came, the rest did not: still waiting');
  const live = timers.filter((t) => !t.off);
  assert.deepStrictEqual(live.map((t) => t.ms), [30000], 'one clock running for the rest of the answer');
  live[0].f(); await new Promise((ok) => setImmediate(ok));
  assert.deepStrictEqual([out.ok, out.status], [false, 0]);
  assert.match(out.data.error, /傳到一半/);
  // cut off at once (the connection dropped, nothing timed out): a failure too, not an answer with nothing in it
  g.fetch = () => Promise.resolve({ status: 200, ok: true, json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input')) });
  const dropped = await g.api('/api/sessions');
  assert.deepStrictEqual([dropped.ok, dropped.status], [false, 0]);
  assert.match(dropped.data.error, /沒有傳完/);
  // one the board refused keeps its own status, whatever came with it
  g.fetch = () => Promise.resolve({ status: 500, ok: false, json: () => Promise.reject(new SyntaxError('x')) });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await g.api('/api/x'))), { status: 500, ok: false, data: {} });
  // one that comes whole is as before
  g.fetch = () => Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ a: 1 }) });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await g.api('/api/x'))), { status: 200, ok: true, data: { a: 1 } });
});
