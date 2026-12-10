'use strict';
// node --test plugins/session-board/tests/codex.test.js
// Codex conversations (2026-12-11): the adapter's event normalization and
// sandbox mapping, and a whole turn through Channels with a fake codex
// process emitting recorded JSONL (thread.started / item.* / turn.completed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { tmpDir } = require('./_tmp');
const Codex = require('../lib/codex');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-codex-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('sandbox mapping: plan is read-only, everything else workspace-write, never danger by default', () => {
  assert.strictEqual(Codex.sandboxFor('plan'), 'read-only');
  for (const m of ['default', 'acceptEdits', 'auto', 'bypassPermissions', '']) assert.strictEqual(Codex.sandboxFor(m), 'workspace-write');
});

test('args: exec flags before resume, prompt on stdin', () => {
  assert.deepStrictEqual(Codex.argsFor({ sandbox: 'read-only' }),
    ['exec', '--json', '-s', 'read-only', '--ask-for-approval', 'never', '--skip-git-repo-check', '-']);
  const r = Codex.argsFor({ threadId: 'th-1', model: 'gpt-x', effort: 'high' });
  assert.ok(r.indexOf('-s') < r.indexOf('resume'), 'sandbox flag must precede the resume subcommand');
  assert.deepStrictEqual(r.slice(-3), ['resume', 'th-1', '-']);
});

test('normalize: thread, message, tools, usage, failure, unknown kinds', () => {
  assert.deepStrictEqual(Codex.normalize({ type: 'thread.started', thread_id: 'th-9' }), [{ type: 'thread', threadId: 'th-9' }]);
  assert.deepStrictEqual(Codex.normalize({ type: 'item.completed', item: { type: 'agent_message', text: '好了' } }), [{ type: 'assistant', text: '好了' }]);
  assert.deepStrictEqual(Codex.normalize({ type: 'item.started', item: { type: 'agent_message', text: '好' } }), []);
  const cmd = Codex.normalize({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', aggregated_output: 'a.txt', exit_code: 0 } });
  assert.strictEqual(cmd[0].tool, 'Bash'); assert.strictEqual(cmd[0].text, 'ls'); assert.match(cmd[0].detail, /a\.txt/);
  const fc = Codex.normalize({ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'x.js', kind: 'update' }] } });
  assert.strictEqual(fc[0].text, 'x.js');
  const done = Codex.normalize({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 25, reasoning_output_tokens: 5 } });
  assert.deepStrictEqual(done[0].usage, { input: 100, cached: 40, output: 25, reasoning: 5 });
  assert.strictEqual(Codex.normalize({ type: 'turn.failed', error: { message: '額度沒了' } })[0].isError, true);
  assert.deepStrictEqual(Codex.normalize({ type: 'something.new' }), []);
  assert.strictEqual(Codex.normalize({ type: 'item.completed', item: { id: 'i3', type: 'todo_list' } })[0].tool, 'todo_list');
});

test('findCodex: PATH search, .cmd on Windows, missing is empty', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'codex'), '#!/bin/sh\n');
  assert.strictEqual(Codex.findCodex({ PATH: d }, 'linux'), path.join(d, 'codex'));
  assert.strictEqual(Codex.findCodex({ PATH: path.join(d, 'nope') }, 'linux'), '');
  fs.writeFileSync(path.join(d, 'codex.cmd'), '@echo off\n');
  assert.strictEqual(Codex.findCodex({ PATH: d }, 'win32'), path.join(d, 'codex.cmd'));
  assert.deepStrictEqual(Codex.spawnOpts('C:\\x\\codex.cmd'), { shell: true });
  assert.deepStrictEqual(Codex.spawnOpts('/usr/bin/codex'), {});
});

test('syncSkills: copies user + plugin skills, resolves plugin root, never overwrites unmarked', () => {
  const home = tmp();
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\n---\nrun ${CLAUDE_PLUGIN_ROOT}/x.sh');
  const plug = path.join(home, 'plug');
  mk(path.join(plug, 'skills', 'fromplug', 'SKILL.md'), '---\nname: fromplug\n---\n${CLAUDE_PLUGIN_ROOT}/go');
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'p@m': [{ installPath: plug }] } }));
  mk(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'hand-written, keep me');
  const r = Codex.syncSkills(home);
  assert.deepStrictEqual(r.synced, ['fromplug']);
  assert.deepStrictEqual(r.skipped, ['mine']);
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'hand-written, keep me');
  assert.match(fs.readFileSync(path.join(home, '.agents', 'skills', 'fromplug', 'SKILL.md'), 'utf8'), new RegExp(plug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/go'));
  // second run overwrites its own marked copy
  assert.deepStrictEqual(Codex.syncSkills(home).synced, ['fromplug']);
});

// A fake codex: records argv + stdin, then plays the given JSONL lines and exits.
function fakeCodex(script) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const p = new EventEmitter();
    p.pid = 4242 + calls.length;
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    let input = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s) => { input += s; };
    p.stdin.end = (s) => { if (s) input += s; calls.push({ bin, args, cwd: opts.cwd, input }); setImmediate(() => script(p, calls.length)); };
    p.kill = () => { p.killed = true; setImmediate(() => p.emit('exit', null)); };
    return p;
  };
  return { spawn, calls };
}
const lines = (p, evs) => { for (const e of evs) p.stdout.emit('data', JSON.stringify(e) + '\n'); };

test('a codex conversation: first turn makes the thread, second resumes it, usage and log kept', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p, n) => {
    if (n === 1) lines(p, [
      { type: 'thread.started', thread_id: 'th-1' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', aggregated_output: 'a', exit_code: 0 } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '第一答' } },
      { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3, reasoning_output_tokens: 1 } },
    ]);
    else lines(p, [
      { type: 'thread.started', thread_id: 'th-1' },
      { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '第二答' } },
      { type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 4 } },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: () => ({ synced: [], skipped: [], errors: [] }), homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  const res = { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} };
  ch.subscribe(c.sessionId, res);
  assert.strictEqual(ch.isEmpty(c), true);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls[0].input, '第一問');
  assert.ok(!fake.calls[0].args.includes('resume'));
  assert.strictEqual(c.threadId, 'th-1');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['tool', 'ls'], ['assistant', '第一答']]);
  assert.deepStrictEqual(c.codexUsage, { input: 10, cached: 2, output: 3, reasoning: 1, turns: 1 });
  assert.ok(seen.some((e) => e.type === 'assistant' && e.text === '第一答'));
  assert.ok(seen.some((e) => e.type === 'result' && e.codexUsage && e.codexUsage.turns === 1));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[1].args.slice(-3), ['resume', 'th-1', '-']);
  assert.strictEqual(c.codexUsage.turns, 2);
  assert.strictEqual(c.codexUsage.input, 30);

  // survives a board restart: provider, thread, log, usage all read back
  const ch2 = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', homeDir: d });
  const c2 = ch2.get(c.sessionId);
  assert.strictEqual(c2.provider, 'codex');
  assert.strictEqual(c2.threadId, 'th-1');
  assert.strictEqual(c2.log.length, 5);
  assert.strictEqual(c2.codexUsage.input, 30);
  assert.strictEqual(ch2.isEmpty(c2), false);
  ch.shutdown(); ch2.shutdown();
});

test('codex not installed, pictures, queue while busy, stop, and a failed turn', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const noBin = new Channels(file, { spawn: () => { throw new Error('no'); }, codexBin: () => '', homeDir: d });
  const c0 = noBin.create(d, undefined, { provider: 'codex' });
  const r0 = noBin.send(c0.sessionId, 'hi');
  assert.strictEqual(r0.ok, false); assert.match(r0.error, /npm install -g @openai\/codex/);
  noBin.shutdown();

  let release;
  const fake = fakeCodex((p, n) => {
    if (n === 1) { release = () => { lines(p, [{ type: 'thread.started', thread_id: 'th-2' }, { type: 'turn.completed', usage: {} }]); p.emit('exit', 0); }; return; }
    if (n === 2) { lines(p, [{ type: 'turn.failed', error: { message: '額度沒了' } }]); p.emit('exit', 1); return; }
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: () => ({ synced: [], skipped: [], errors: [] }), homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.match(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'AA==' }]).error, /不支援傳圖片/);
  assert.strictEqual(ch.send(c.sessionId, '一').ok, true);
  await new Promise((r) => setImmediate(r));
  const q = ch.send(c.sessionId, '二');   // while busy: queued by the board, sent as the next turn
  assert.strictEqual(q.queued, true);
  release();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls.length, 2);
  assert.strictEqual(fake.calls[1].input, '二');
  assert.ok(c.log.some((x) => x.role === 'error' && /額度沒了/.test(x.text)), 'failed turn is in the log');
  assert.strictEqual(ch.status(c), 'idle');

  // stop kills the turn and drops what was queued
  const fake2 = fakeCodex(() => {});
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: () => ({ synced: [], skipped: [], errors: [] }), homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'codex' });
  ch3.send(c3.sessionId, '跑很久');
  await new Promise((r) => setImmediate(r));
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake2.calls.length, 1, 'queued message did not go after stop');
  ch.shutdown(); ch3.shutdown();
});
