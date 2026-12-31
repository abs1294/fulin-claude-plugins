'use strict';
const { tmpDir } = require('./_tmp');
// The board's own files, its keys among them, neither previewed nor sent (lib/files.js boardKept); the addresses: routes.test.js
const fs = require('fs'), path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { boardKept } = require('../lib/files');

test("the board's own files are told by their folder; what is below it, and elsewhere, is not among them", () => {
  const home = tmpDir('sb-kept-'), board = path.join(home, 'board'), at = (f) => boardKept(f, board);
  const put = (...p) => { const f = path.join(home, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); return f; };
  for (const n of ['token', 'openai.json', 'azure-speech.json', 'gmail-token.json', 'line.json', 'server.log', 'one-to-come.json']) assert.ok(at(put('board', n)), n);
  for (const p of [['board', 'uploads', '2026-12-31', 'token'], ['board', 'attachments', 'openai.json'], ['work', 'token']]) assert.ok(!at(put(...p)), p.join('/'));
  assert.ok(at(path.join(board, 'uploads', '..', 'token')), 'by another way to write it');
  fs.symlinkSync(board, path.join(home, 'link'), 'junction'); assert.ok(at(path.join(home, 'link', 'token')), 'by a link to its folder');
  if (process.platform !== 'linux') assert.ok(at(path.join(board, 'TOKEN')), 'in other letters');
});
