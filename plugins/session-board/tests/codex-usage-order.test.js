'use strict';
// Codex usage whichever order a turn's result and its token total arrive in
// (review 2026-12-22 of 0.93.1): tokens land as reported, the turn is counted
// once - a failed turn too, its tokens before or after its result.
const { tmpDir } = require('./_tmp');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('sb-codex-usage-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const test = require('node:test');
const assert = require('node:assert');
const { said, fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');
const { Channels } = require('../lib/chat');

const tick = () => new Promise((r) => setImmediate(r));
const tu = (i, o) => ({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: i, cachedInputTokens: 0, outputTokens: o, reasoningOutputTokens: 0 } } } });
const done = (status = 'completed') => ({ method: 'turn/completed', params: { turn: { id: 't', status, error: status === 'completed' ? null : { message: 'boom' } } } });
const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
async function usageAfter(turns) {
  const d = fs.mkdtempSync(path.join(HOME, 'c-'));
  const fake = fakeCodexRpc((p, msg, call, n) => { if (codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') lines(p, turns[n - 1]); });
  const ch = new Channels(path.join(d, 'c.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  for (let i = 0; i < turns.length; i++) { ch.send(c.sessionId, 'q' + i); for (let k = 0; k < 12; k++) await tick(); }
  const u = c.codexUsage || {}, b = (u.months || {})[ym] || {};
  ch.shutdown();
  return { input: u.input, output: u.output, turns: u.turns, monthTurns: b.turns };
}

test('a failed Codex turn counts its tokens and itself once, whether its tokens come before or after its result', async () => {
  const want = { input: 10, output: 3, turns: 1, monthTurns: 1 };
  assert.deepStrictEqual(await usageAfter([[tu(10, 3), done('failed')]]), want, 'tokens, then the failed result');
  assert.deepStrictEqual(await usageAfter([[done('failed'), tu(10, 3)]]), want, 'the failed result, then its tokens');
  assert.deepStrictEqual(await usageAfter([[tu(10, 3), done()]]), want, 'a turn that worked');
  assert.deepStrictEqual(await usageAfter([[done(), tu(10, 3)]]), want, 'a turn that worked, its tokens after');
  assert.deepStrictEqual(await usageAfter([[tu(10, 3), done(), done()]]), want, 'a result said twice is one turn');
  // a turn that reported no tokens at all is still a turn - failed or not
  assert.deepStrictEqual(await usageAfter([[done('failed')]]), { input: 0, output: 0, turns: 1, monthTurns: 1 });
  assert.deepStrictEqual(await usageAfter([[tu(10, 3), done()], [done()]]), { input: 10, output: 3, turns: 2, monthTurns: 2 });
});

test('stopped while a Copilot prompt still runs through its hook: true, and what queued behind it is told unsent', () => {
  const d = fs.mkdtempSync(path.join(HOME, 'p-'));
  const ch = new Channels(path.join(d, 'c.json'), { spawn: () => { throw new Error('no process'); }, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  const ticket = c._proxy = { cancelled: false }; c.turnQueue = [{ id: 'q1', text: '排在後面的那一則', at: Date.now() }];
  assert.strictEqual(ch.stop(c.sessionId), true);
  assert.strictEqual(ticket.cancelled, true, 'the proxied turn will not spawn');
  assert.strictEqual(c._proxy, null, 'the conversation is free for the next message');
  assert.deepStrictEqual(c.turnQueue, []);
  assert.deepStrictEqual((c.unsent || []).map((x) => x.text), ['排在後面的那一則']);
  // nothing running at all: false, as before
  assert.strictEqual(ch.stop(c.sessionId), false);
  ch.shutdown();
});

test('a Copilot message stopped in its hook is kept unsent; one sent after the stop runs, and the stopped one never spawns', async () => {
  const BoardHooks = require('../lib/boardhooks');
  const orig = BoardHooks.hooksFor; BoardHooks.hooksFor = () => [{ fake: 1 }];
  try {
    const d = fs.mkdtempSync(path.join(HOME, 'h-'));
    const spawned = [];
    const ch = new Channels(path.join(d, 'c.json'), { spawn: (bin, args) => { spawned.push(args); throw new Error('no process in this test'); }, copilotBin: () => '/fake/copilot', homeDir: d });
    const c = ch.create(d, undefined, { provider: 'copilot' });
    const releases = []; ch._proxyPrompt = () => new Promise((r) => { releases.push(() => r({ contexts: [] })); });
    const run = ch._turnRunBody.bind(ch), ran = []; ch._turnRunBody = (cc, bin, text, ...rest) => { ran.push(text); return run(cc, bin, text, ...rest); };
    ch.send(c.sessionId, '第一則（在 hook 中）');
    ch.send(c.sessionId, '第二則（排隊）');
    assert.strictEqual(ch.stop(c.sessionId), true);
    ch.send(c.sessionId, '第三則（停止後送的）');   // its own proxy, its own ticket
    assert.strictEqual(releases.length, 2);
    releases[0](); releases[1]();
    for (let i = 0; i < 20; i++) await tick();
    assert.deepStrictEqual(ran, ['第三則（停止後送的）'], 'the stopped one did not run; the one after the stop did');
    assert.deepStrictEqual((c.unsent || []).map((x) => x.text), ['第一則（在 hook 中）', '第二則（排隊）'], 'once each, in the order sent');
    ch.shutdown();
  } finally { BoardHooks.hooksFor = orig; }
});

test('stopped while a queued Copilot message is in its hook: told unsent once, under its queued id, and nothing runs beside a message sent after', async () => {
  const BoardHooks = require('../lib/boardhooks');
  const { fakeCopilotRpc } = require('./_fake');
  const orig = BoardHooks.hooksFor; BoardHooks.hooksFor = () => [{ fake: 1 }];
  try {
    const d = fs.mkdtempSync(path.join(HOME, 'q-'));
    let finishFirst, c, overlap = false;
    const fake = fakeCopilotRpc((p, n) => {
      const end = () => { lines(p, [{ type: 'session.start', data: { sessionId: 'cp-1' } }, { type: 'assistant.message', data: { content: 'ans' + n } }, { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0); };
      if (n === 1) finishFirst = end; else setTimeout(end, 30);
    }, 6262);
    const ch = new Channels(path.join(d, 'c.json'), { spawn: (...a) => { if (c && c.proc) overlap = true; return fake.spawn(...a); }, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
    c = ch.create(d, undefined, { provider: 'copilot' });
    const hooks = []; ch._proxyPrompt = (cc, t) => new Promise((r) => hooks.push({ t, go: () => r({ contexts: [] }) }));
    ch.send(c.sessionId, 'A'); hooks[0].go(); for (let i = 0; i < 20; i++) await tick();
    ch.send(c.sessionId, 'B（排隊）');
    const queuedId = c.turnQueue[0].id;
    finishFirst(); for (let i = 0; i < 20; i++) await tick();
    assert.strictEqual(hooks.length, 2, 'B is in its hook');
    assert.strictEqual(ch.stop(c.sessionId), true);
    ch.send(c.sessionId, 'D（停止後）'); ch.send(c.sessionId, 'E（排在 D 後）');
    hooks[1].go(); for (let i = 0; i < 20; i++) await tick();
    hooks[2].go();
    for (let k = 0; k < 40 && hooks.length < 4; k++) await new Promise((r) => setTimeout(r, 10));
    if (hooks[3]) hooks[3].go();
    for (let k = 0; k < 40 && fake.calls.length < 3; k++) await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(fake.calls.map((x) => said(x.input)), ['A', 'D（停止後）', 'E（排在 D 後）'], 'B never ran; D then E, in turn');
    assert.strictEqual(overlap, false, 'never two processes at once');
    assert.deepStrictEqual((c.unsent || []).map((x) => [x.text, x.id]), [['B（排隊）', queuedId]], 'B told unsent once, under its queued id');
    ch.shutdown();
  } finally { BoardHooks.hooksFor = orig; }
});
