'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/ports.test.js
// lib/ports.js: a server a browser will open is never left on a port the browser refuses (2026-12-22).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { BAD_PORTS, freePort, listenUsable } = require('../lib/ports');

test('a bad pick is let go and another taken; a good one kept', async () => {
  // the system's picks, scripted: first one of the bad ports, then a usable one
  const picks = [6669, 6667, 41234];
  const s = { closed: 0, port: 0, once() {}, removeListener() {},
    listen(p, host, cb) { this.port = picks.shift(); setImmediate(cb); },
    address() { return { port: this.port }; },
    close(cb) { this.closed++; setImmediate(cb); } };
  assert.strictEqual(await listenUsable(s), 41234);
  assert.strictEqual(s.closed, 2, 'each bad pick closed before the next');
});

test('a real server ends on a port fetch connects to', async () => {
  const s = http.createServer((q, r) => r.end('ok'));
  const port = await listenUsable(s);
  try {
    assert.ok(!BAD_PORTS.has(port));
    assert.strictEqual(await (await fetch('http://127.0.0.1:' + port + '/')).text(), 'ok');
  } finally { s.close(); }
  assert.ok(!BAD_PORTS.has(await freePort()));
});

test('no usable pick in 20 tries is an error, not a bad port handed on', async () => {
  const s = { once() {}, removeListener() {}, listen(p, h, cb) { setImmediate(cb); }, address: () => ({ port: 6669 }), close(cb) { setImmediate(cb); } };
  await assert.rejects(listenUsable(s), /no usable free port/);
});
