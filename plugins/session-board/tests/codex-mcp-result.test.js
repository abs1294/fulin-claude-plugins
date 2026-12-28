'use strict';
require('./_nocli');
// What a Codex MCP step shows of its answer (PR #60 review).
const test = require('node:test');
const assert = require('node:assert');
const Codex = require('../lib/codex');

const detail = (result, o) => Codex.normalize('item/completed', { item: Object.assign({ type: 'mcpToolCall', id: '1', server: 's', tool: 't', status: 'completed', result }, o) }, new Map())
  .find((e) => e.type === 'tool');

test('the same data as text and as structuredContent is shown once', () => {
  const data = { items: [{ a: 1 }] };
  assert.strictEqual(detail({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }).detail, JSON.stringify(data));
  const both = detail({ content: [{ type: 'text', text: 'found 1' }], structuredContent: data }).detail;
  assert.match(both, /^found 1\n/); assert.match(both, /"a": 1/);
});

test('a long answer cut short says so, whichever way it came', () => {
  const data = { r: Array.from({ length: 60 }, (_, i) => ({ id: i, name: 'x'.repeat(100) })) };
  for (const content of [[], [{ type: 'text', text: JSON.stringify(data) }]]) {
    const d = detail({ content, structuredContent: data }).detail;
    assert.ok(d.length <= 2000); assert.match(d, /後面還有 \d+ 字沒顯示）$/);
  }
});

test('a long list says how much was left out; a failure without a reason is said', () => {
  assert.match(detail({ content: [], structuredContent: { r: Array.from({ length: 25 }, (_, i) => i) } }).detail, /還有 5 項/);
  const bad = detail({ content: [], isError: true });
  assert.strictEqual(bad.toolFailed, true); assert.match(bad.detail, /沒有給原因/);
});
