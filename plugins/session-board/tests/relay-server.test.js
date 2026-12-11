'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/relay-server.test.js
// The unified relay queue over HTTP (2026-12-11): queue assembly, a confirmed cross-provider relay
// (Claude -> Codex handoff), and new conversations defaulting to the queue's current provider.
// Home is made up before anything loads, Claude and Codex are stand-ins.
const fs = require('fs');
const path = require('path');
const HOME = tmpDir('session-board-relay-server-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const WORK = path.join(HOME, 'work');
fs.mkdirSync(path.join(HOME, '.claude', 'session-board'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'sessions'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'projects'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
const FAKE_CODEX = path.join(HOME, 'codex');
fs.writeFileSync(FAKE_CODEX, '#!/bin/sh\n'); fs.chmodSync(FAKE_CODEX, 0o755);
process.env.SESSION_BOARD_CODEX = FAKE_CODEX;

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const { EventEmitter } = require('events');
const { createServer } = require('../server');
const { Accounts } = require('../lib/accounts');
const { Channels } = require('../lib/chat');
const { Notices } = require('../lib/notices');

const TOKEN = 'cd'.repeat(24);
const quota99 = { fiveHour: { pct: 99, resetsAt: Date.now() + 3600000 }, sevenDay: null, seenAt: 1, from: 'asked' };

// One spawn for both providers, told apart by the binary (as in relayqueue.test.js).
const codexInputs = [];
const fakeSpawn = (bin, args, opts) => {
  const p = new EventEmitter(); p.pid = 6000 + codexInputs.length;
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.unref = () => {};
  p.kill = () => setImmediate(() => p.emit('exit', null));
  if (String(bin).includes('codex')) {
    let input = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s) => { input += s; };
    p.stdin.end = (s) => {
      if (s) input += s;
      codexInputs.push(input);
      setImmediate(() => {
        for (const e of [
          { type: 'thread.started', thread_id: 'th-1' },
          { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '接到了。' } },
          { type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 2 } },
        ]) p.stdout.emit('data', JSON.stringify(e) + '\n');
        p.emit('exit', 0);
      });
    };
    return p;
  }
  const sidAt = Math.max(args.indexOf('--session-id'), args.indexOf('--resume'));
  const sid = sidAt >= 0 ? args[sidAt + 1] : '';
  p.stdin = Object.assign(new EventEmitter(), {
    write(s) {
      const m = JSON.parse(s);
      const text = m.message.content[0].text || '';
      setImmediate(() => {
        const reply = text.includes('交接摘要') ? '交接摘要：進度到一半，下一步寫測試。' : '好。';
        p.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] }, session_id: sid }) + '\n');
        p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: reply, session_id: sid }) + '\n');
      });
      return true;
    },
    end() { setImmediate(() => p.emit('exit', 0)); },
  });
  return p;
};

let server, port, accounts, channels;
const ask = (p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const req = http.request({ host: '127.0.0.1', port, path: p, method: data ? 'POST' : 'GET',
    headers: Object.assign({ 'x-board-token': TOKEN }, data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }, (res) => {
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) {} resolve({ status: res.statusCode, json: j }); });
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const settle = () => new Promise((r) => setImmediate(r));

test.before(async () => {
  const data = path.join(HOME, '.claude', 'session-board');
  accounts = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: HOME, dataDir: data,
    quotaOf: () => quota99,
    codexInstalled: () => true,
  });
  channels = new Channels(path.join(data, 'channels.json'), {
    spawn: fakeSpawn, codexBin: () => FAKE_CODEX,
    codexSync: () => ({ synced: [], skipped: [], errors: [] }),
    homeDir: HOME, transcriptOf: () => 'x', accountEnv: () => accounts.envFor(),
  });
  port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  server = createServer(TOKEN, port, {
    accounts, channels, notices: new Notices(path.join(data, 'notices.db')),
    noTimers: true, noSchedules: true, out: { spawn: fakeSpawn },
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
test.after(() => {
  try { channels.shutdown(); } catch (e) {}
  try { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } catch (e) {}
  try { require('../lib/db').close(path.join(HOME, '.claude', 'session-board', 'notices.db')); } catch (e) {}
  setTimeout(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {} }, 200).unref();
});

test('queue assembly and the relay preview over /api/accounts', async () => {
  let r = await ask('/api/accounts');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.queue.map((i) => i.id), ['claude:default'], 'migrated queue: just the default account');
  assert.strictEqual(r.json.relay, null, '99% but no next item: no reminder');
  r = await ask('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'copilot', accountId: 'free', enabled: true }, { provider: 'codex', accountId: 'plus', enabled: true }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.queue.find((i) => i.next).id, 'codex:plus', 'the copilot placeholder is skipped in the preview');
  assert.strictEqual(r.json.relay.to.name, 'Codex · Plus');
  assert.strictEqual(r.json.sources.find((i) => i.id === 'copilot:pro').status, '尚未支援');
  r = await ask('/api/accounts', { queue: [{ provider: 'codex', accountId: 'plus', enabled: true }] });
  assert.strictEqual(r.status, 400, 'the current item cannot be removed');
});

test('confirming a cross-provider relay hands the conversation over and moves the queue', async () => {
  const conv = channels.create(WORK); conv.title = '正在做的事';
  channels.send(conv.sessionId, '開始', undefined, '', '', { yours: true });
  await settle(); await settle();
  let r = await ask('/api/accounts', { relay: 'confirm' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.relayJob.phase, 'handing');
  for (let i = 0; i < 50 && r.json.relayJob.phase === 'handing'; i++) { await new Promise((x) => setTimeout(x, 20)); r = await ask('/api/accounts'); }
  assert.strictEqual(r.json.relayJob.phase, 'done', JSON.stringify(r.json.relayJob));
  assert.strictEqual(r.json.relayJob.kind, 'handoff');
  assert.strictEqual(r.json.relayJob.result.handed.length, 1);
  assert.strictEqual(r.json.relayJob.result.failed.length, 0);
  assert.strictEqual(r.json.currentItem, 'codex:plus');
  assert.strictEqual(r.json.defaultProvider, 'codex');
  assert.ok(conv.handedOff && conv.handedOff.toProvider === 'codex', 'the original is marked');
  assert.match(codexInputs.join('\n'), /交接摘要：進度到一半/, 'the continuation got the summary as its first message');
  const cont = channels.get(conv.handedOff.toSessionId);
  assert.strictEqual(cont.provider, 'codex');
  assert.strictEqual(cont.title, '正在做的事');
});

test('a new conversation defaults to the queue position; naming a provider by hand still wins', async () => {
  let r = await ask('/api/new', { cwd: WORK });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(channels.get(r.json.sessionId).provider, 'codex', 'queue sits on Codex: the new conversation is Codex');
  r = await ask('/api/new', { cwd: WORK, provider: 'claude' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(channels.get(r.json.sessionId).provider, undefined, 'hand-picked Claude stays Claude');
  const s = await ask('/api/sessions');
  assert.strictEqual(s.json.features.defaultProvider, 'codex');
  const handed = s.json.sessions.find((x) => x.handedOff);
  assert.ok(handed, 'the handed-off mark reaches the session list');
});
