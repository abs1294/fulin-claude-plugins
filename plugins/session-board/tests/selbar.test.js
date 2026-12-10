'use strict';
// Picking text in a conversation to quote-reply it (public/index.html readingRange): a pick of the last line, dragged
// past the end of the words into the typing box below, used to show no 「引用回覆」 bar at all (2026-12-10).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const from = page.indexOf('function readingRange'), end = page.indexOf('// The words of what is picked', from);
assert.ok(from >= 0 && end > from, 'readingRange is in the page');

// A page laid out as openChat draws it, as document-order positions: head, then #col (a message, then an unsent card),
// then #foot with the typing box - #foot is not inside #col, which is the whole point.
const make = ({ unsent = true } = {}) => {
  const el = (tag, cls, id, start, stop) => ({ nodeType: 1, tagName: tag.toUpperCase(), className: cls || '', id: id || '', childNodes: [], parentElement: null, _start: start, _end: stop,
    append(...kids) { for (const k of kids) { k.parentElement = this; this.childNodes.push(k); } return this; },
    closest(sel) { for (let n = this; n; n = n.parentElement) for (const part of sel.split(',').map((s) => s.trim())) {
      if (part.startsWith('#') ? n.id === part.slice(1) : part.startsWith('.') ? n.className.split(' ').includes(part.slice(1)) : n.tagName === part.toUpperCase()) return n;
    } return null; } });
  const text = (parent, start, stop) => { const t = { nodeType: 3, parentElement: parent, _start: start, _end: stop, length: stop - start }; parent.childNodes.push(t); return t; };
  const main = el('div', '', 'main', 0, 200);
  const head = el('div', 'head', 'head', 0, 10); const headText = text(head, 0, 10);
  const col = el('div', 'col', 'col', 10, 110);
  const msg = el('div', 'msg assistant', '', 10, 80);
  const p1 = el('p', '', '', 10, 40); text(p1, 10, 40);
  const last = el('p', '', '', 40, 80); const lastText = text(last, 40, 80);
  msg.append(p1, last); col.append(msg);
  let unsentCard = null, unsentText = null;
  if (unsent) {
    unsentCard = el('div', 'unsent', '', 80, 110);
    const ta = el('textarea', '', '', 85, 105); unsentText = text(ta, 85, 105);
    unsentCard.append(ta); col.append(unsentCard);
  }
  const foot = el('div', 'foot', 'foot', 110, 200);
  const composer = el('div', 'composer', '', 110, 200);
  const plus = el('span', '', '', 115, 116); text(plus, 115, 116);
  const box = el('textarea', '', '', 120, 180);
  composer.append(plus, box); foot.append(composer);
  main.append(head, col, foot);

  const posOf = (node, offset) => node.nodeType === 3 ? node._start + offset
    : offset <= 0 ? node._start : offset >= node.childNodes.length ? node._end : node.childNodes[offset]._start;
  class FakeRange {
    constructor() { this._s = null; this._e = null; }
    get startContainer() { return this._s.node; } get endContainer() { return this._e.node; }
    get collapsed() { return this._s.pos >= this._e.pos; }
    setStart(node, offset) { this._s = { node, offset, pos: posOf(node, offset) }; }
    setEnd(node, offset) { this._e = { node, offset, pos: posOf(node, offset) }; }
    setEndBefore(node) { this._e = { node: node.parentElement, offset: node.parentElement.childNodes.indexOf(node), pos: node._start }; }
    selectNodeContents(node) { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); }
    cloneRange() { const r = new FakeRange(); r._s = { ...this._s }; r._e = { ...this._e }; return r; }
    compareBoundaryPoints(how, other) {
      // as the browser has it: START_TO_END compares other's start with this end, and so on;
      // 1 when other's point is before this one, -1 when after (checked in a real browser, 2026-12-10)
      const mine = how === 0 || how === 2 ? this._s.pos : this._e.pos;
      const theirs = how === 0 || how === 1 ? other._s.pos : other._e.pos;
      return mine < theirs ? -1 : mine > theirs ? 1 : 0;
    }
    intersectsNode(node) { return this._s.pos < node._end && this._e.pos > node._start; }
    toString() { return 'x'.repeat(115) + '+' + 'x'.repeat(84); }   // only the typing box's + is told apart, at 115
  }
  const range = (sn, so, en, eo) => { const r = new FakeRange(); r.setStart(sn, so); r.setEnd(en, eo); return r; };
  const g = { Range: { START_TO_START: 0, START_TO_END: 1, END_TO_START: 2, END_TO_END: 3 } };
  g.document = {
    querySelector: (sel) => (sel === '#col' ? col : null),
    querySelectorAll: () => (unsent ? [unsentCard, unsentCard.childNodes[0]] : []),
    createRange: () => new FakeRange(),
  };
  vm.createContext(g); vm.runInContext(page.slice(from, end) + '\n;this.readingRange = readingRange;', g);
  return { ...g, range, headText, lastText, unsentText, col, foot, box };
};
const span = (r) => (r ? [r._s.pos, r._e.pos] : null);

test('a pick inside the conversation is left as it is', () => {
  const g = make();
  assert.deepStrictEqual(span(g.readingRange(g.range(g.lastText, 0, g.lastText, 10))), [40, 50]);
});

test('the last line, dragged into the typing box below: cut back to the conversation, not refused', () => {
  const g = make({ unsent: false });
  const r = g.readingRange(g.range(g.lastText, 0, g.foot, 1));
  assert.deepStrictEqual(span(r), [40, 110], 'ends where the column ends, before the box');
  assert.ok(!r.toString().slice(r._s.pos, r._e.pos).includes('+'), 'the box below is not quoted');
});

test('a pick that runs into an unsent card is cut where the card begins', () => {
  const g = make();
  assert.deepStrictEqual(span(g.readingRange(g.range(g.lastText, 0, g.foot, 1))), [40, 80]);
  assert.deepStrictEqual(span(g.readingRange(g.range(g.lastText, 0, g.col, 2))), [40, 80], 'the same when it stops at the column end');
});

test('a pick starting before the conversation is cut to its start', () => {
  const g = make();
  assert.deepStrictEqual(span(g.readingRange(g.range(g.headText, 0, g.lastText, 5))), [10, 45]);
});

test('what is not the conversation read still shows no bar', () => {
  const g = make();
  assert.strictEqual(g.readingRange(g.range(g.foot, 0, g.foot, 1)), null, 'only the typing box');
  assert.strictEqual(g.readingRange(g.range(g.unsentText, 0, g.unsentText, 5)), null, 'starts in an unsent card');
  assert.strictEqual(g.readingRange(g.range(g.lastText, 5, g.lastText, 5)), null, 'nothing picked');
});

test('a cancelled drag and a scroll do not lose the bar for good', () => {
  assert.ok(page.includes("addEventListener('pointercancel'"), 'held is let go when the drag is cancelled');
  assert.ok(page.includes('setTimeout(show, 200)'), 'after a scroll the bar is shown again by what is picked');
});
