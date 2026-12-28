'use strict';
require('./_nocli');
// The row of places at the top of the left column (asked 2026-12-05: "都拉這麼寬了，為什麼不把全部的圖示一次顯示出來"):
// how many tiles a width holds with the longest name whole - all there are at most (not five), three at least. The
// page's own function, taken out of public/index.html and run here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const m = page.match(/const perFor = [^\n]+/);
assert.ok(m, 'perFor not found in the page');
const perFor = new Function(m[0] + '\nreturn perFor;')();

test('wide enough for all: all of them, however many (not five at most)', () => {
  // a 48px name, 4px gaps: each tile wants 52px
  assert.strictEqual(perFor(700, 48, 4, 6), 6);
  assert.strictEqual(perFor(700, 48, 4, 7), 7);
  assert.strictEqual(perFor(700, 48, 4, 9), 9);
  const all = 7, inner = all * 52 + (all - 1) * 4;   // just enough for seven
  assert.strictEqual(perFor(inner, 48, 4, all), 7);
  assert.strictEqual(perFor(inner - 1, 48, 4, all), 6, 'a pixel less: one fewer');
});

test('not wide enough: as many as fit, three at least', () => {
  assert.strictEqual(perFor(300, 48, 4, 7), 5);   // (300 - 4*4) / 5 = 56.8 >= 52; six: 46 < 52
  assert.strictEqual(perFor(220, 48, 4, 7), 4);
  assert.strictEqual(perFor(100, 48, 4, 7), 3, 'never under three');
});

test('fewer than three places: that many', () => {
  assert.strictEqual(perFor(600, 48, 4, 3), 3);
  assert.strictEqual(perFor(600, 48, 4, 2), 2);
  assert.strictEqual(perFor(600, 48, 4, 1), 1);
  assert.strictEqual(perFor(100, 48, 4, 2), 2);
});