'use strict';
// node --test plugins/session-board/tests/antigravity-chat.test.js
// Antigravity conversations (2026-12-27, the fifth provider): lib/antigravity.js's half of the ACP protocol, and whole
// turns through Channels with a fake `agy acp`. The fake answers in the shapes measured on agy 1.6.4 (the header of
// lib/antigravity.js): the session/new answer, the order of a turn's session/update notifications, the two-option
// request_permission, session/load with its replay and "Session not found", "Authentication required", set_mode.
// What was NOT measured and is made up here is said where it stands. No real CLI runs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { tmpDir } = require('./_tmp');
const { said, fakeProcess } = require('./_fake');
const Antigravity = require('../lib/antigravity');
const Gemini = require('../lib/gemini');
const Portability = require('../lib/portability');
const ProviderUsage = require('../lib/provider-usage');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-agy-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
// the fake answers a message a microtask after it is written (as a pipe would: never inside the write itself), and
// carries on after a card's answer an immediate later - a few immediates see a whole turn through
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const ym = () => new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');

// ---- the fake `agy acp` -------------------------------------------------------------------------------------------
// spawn(bin, args, opts) records {bin, args, cwd, env, sent: [every message the board wrote], input: the prompt's
// text} and hands each message to script(msg, io, call, n) - n the 1-based number of the process.
function fakeAgy(script, pidBase = 7300) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(pidBase + calls.length);
    const call = { bin, args, cwd: opts.cwd, env: opts.env, sent: [], input: '' };
    calls.push(call);
    const n = calls.length;
    let gone = false;
    const exit = (code) => { if (!gone) { gone = true; p.emit('exit', code); } };
    p.kill = () => { p.killed = true; setImmediate(() => exit(null)); };
    const out = (msg) => { if (!gone) p.stdout.emit('data', JSON.stringify(msg) + '\n'); };
    const io = {
      sessionId: '',
      respond: (id, result) => out({ jsonrpc: '2.0', id, result }),
      fail: (id, code, message) => out({ jsonrpc: '2.0', id, error: { code, message } }),
      update: (update) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: io.sessionId, update } }),
      ask: (id, params) => out({ jsonrpc: '2.0', id, method: 'session/request_permission', params }),
      stderr: (text) => p.stderr.emit('data', text),
      exit,
    };
    let buf = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s, cb) => {
      if (cb) setImmediate(cb);
      buf += String(s);
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        call.sent.push(msg);
        queueMicrotask(() => { if (!gone) script(msg, io, call, n); });
      }
      return true;
    };
    p.stdin.end = () => { p.stdin.writableEnded = true; exit(0); };   // the turn is over and the board closed stdin: agy ends
    return p;
  };
  return { spawn, calls };
}

// What was measured, as the fake says it.
const MODEL = 'gemini-helium-high';
const sessionAnswer = (sessionId) => ({
  sessionId,
  models: { availableModels: [{ modelId: MODEL, name: 'Gemini Helium (High)' }], currentModelId: MODEL },
  modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'auto' }, { id: 'plan' }] },
  configOptions: [],
  _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier', upgradeUri: 'https://example.invalid/upgrade' } } },
});
const COMMANDS = Array.from({ length: 300 }, (_, i) => ({ name: 'command-' + i, description: 'd'.repeat(90) }));   // about 35 KB, as the real list
// (the first and the third turn of one session, as agy 1.6.4 reported them - 2026-12-27)
const USAGE1 = { inputTokens: 24474, outputTokens: 61, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 59, totalTokens: 24535 };
const USAGE2 = { inputTokens: 2288, outputTokens: 21, cachedReadTokens: 22835, cachedWriteTokens: 0, thoughtTokens: 19, totalTokens: 25144 };
const OPTIONS = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
// a tool call as agy sends it (rawInput's own keys were not written down when it was measured: the same as args here)
const toolCall = (status, more) => Object.assign({ toolCallId: 'tc-1', name: 'run_command', args: { CommandLine: 'echo board-probe' },
  status, kind: 'execute', title: 'echo board-probe', rawInput: { CommandLine: 'echo board-probe' } }, more);
// a turn of words only, its notifications in the order seen
const plainTurn = (text, usage = USAGE1) => (io, msg) => {
  io.update({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', currentValue: MODEL }] });
  io.update({ sessionUpdate: 'usage_update', used: 1200, size: 1048576 });
  io.update({ sessionUpdate: 'session_info_update', title: 'Board probe' });
  const half = Math.ceil(text.length / 2);
  io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(0, half) }, messageId: 'step-1' });
  io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(half) }, messageId: 'step-1' });
  io.update({ sessionUpdate: 'usage_update', used: 1500, size: 1048576, _meta: { antigravity: { turnUsage: usage } } });
  io.respond(msg.id, { stopReason: 'end_turn', usage });
};
// a turn that wants to run a command and asks leave first. Denied: the call ends 'failed' and the turn 'end_turn' with
// no words at all (measured; the rawOutput's words are made up). Allowed: NOT measured - 'completed' as ACP has it.
const toolTurn = (io, msg, call) => {
  io.update(Object.assign({ sessionUpdate: 'tool_call' }, toolCall('in_progress')));
  io.update(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('pending')));
  io.ask('perm-1', { sessionId: io.sessionId, toolCall: toolCall('pending'), options: OPTIONS });
  call.onAnswer = (answer) => {
    const picked = answer.result && answer.result.outcome && answer.result.outcome.optionId;
    if (picked === 'allow') {
      io.update(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('in_progress')));
      io.update(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('completed', { rawOutput: 'board-probe\n' })));
      io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '跑完了' }, messageId: 'step-2' });
    } else io.update(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('failed', { rawOutput: 'denied by the user' })));
    io.respond(msg.id, { stopReason: 'end_turn', usage: USAGE1 });
  };
};
// The agent: o.turn(io, msg, call, n) plays a prompt; o.signedOut; o.caps (added to agentCapabilities); o.forget: an id
// it no longer knows. Sessions it made are known to every later process of the same fake, as agy keeps them on disk.
function agy(o = {}) {
  const known = new Set();
  let seq = 0;
  return (msg, io, call, n) => {
    const params = msg.params || {};
    if (msg.method === 'initialize') {
      io.respond(msg.id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
        authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }], agentCapabilities: Object.assign({ loadSession: true }, o.caps) });
    } else if (msg.method === 'session/new' || msg.method === 'session/load') {
      if (o.signedOut) { io.fail(msg.id, -32000, 'Authentication required'); return; }
      if (msg.method === 'session/load') {
        if (!known.has(params.sessionId) || params.sessionId === o.forget) { io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId); return; }
        io.sessionId = params.sessionId;
        // the history, replayed (before the answer, as ACP has it - the order was not written down when measured)
        io.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '以前問過的話' } });
        io.update(Object.assign({ sessionUpdate: 'tool_call' }, toolCall('in_progress', { toolCallId: 'old-1', title: 'echo replayed', args: { CommandLine: 'echo replayed' } })));
      } else {
        io.sessionId = '5f0c1d2e-0000-4000-8000-' + String(++seq).padStart(12, '0');
        known.add(io.sessionId);
      }
      io.respond(msg.id, sessionAnswer(io.sessionId));
      io.update({ sessionUpdate: 'available_commands_update', availableCommands: COMMANDS });
    } else if (msg.method === 'session/set_mode') {
      if (['default', 'accept-edits', 'auto', 'plan'].includes(params.modeId)) io.respond(msg.id, {});
      else io.fail(msg.id, -32602, 'Unknown mode: ' + params.modeId);
    } else if (msg.method === 'session/prompt') {
      call.input = ((params.prompt || []).find((x) => x.type === 'text') || {}).text || '';
      (o.turn || plainTurn('第一答'))(io, msg, call, n);
    } else if (!msg.method && call.onAnswer) {
      const f = call.onAnswer; call.onAnswer = null;
      setImmediate(() => f(msg));   // the answer's write is confirmed flushed first, then agy carries on
    } else if (msg.method && msg.id !== undefined) io.fail(msg.id, -32601, 'Method not found: ' + msg.method);
  };
}
const board = (d, fake, more) => new Channels(path.join(d, 'channels.json'), Object.assign({ spawn: fake.spawn, agyBin: () => '/fake/agy', homeDir: d }, more));
const watch = (ch, c) => { const seen = []; ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} }); return seen; };
const methods = (call) => call.sent.filter((m) => m.method).map((m) => m.method);

// ---- lib/antigravity.js by itself ----------------------------------------------------------------------------------

test('argv and params: `acp` alone, the ask-nothing flag only at full access, modes that are agy\'s own', () => {
  assert.deepStrictEqual(Antigravity.argsFor({}), ['acp']);
  assert.deepStrictEqual(Antigravity.argsFor({ access: '' }), ['acp']);
  assert.deepStrictEqual(Antigravity.argsFor({ access: 'read-only' }), ['acp'], 'read-only is a mode, not a flag');
  assert.deepStrictEqual(Antigravity.argsFor({ access: 'full' }), ['acp', '--dangerously-skip-permissions']);
  assert.deepStrictEqual(Antigravity.argsFor({ access: 'full', model: 'gemini-helium-high', sessionId: 'x' }), ['acp', '--dangerously-skip-permissions'],
    'no -m, no --skip-trust, no resume on argv: this version sends no model, and a session comes back by session/load');
  assert.strictEqual(Antigravity.modeFor('read-only'), 'plan');
  for (const a of ['full', '', 'default', 'yolo', 'auto_edit', undefined]) assert.strictEqual(Antigravity.modeFor(a), null, String(a) + ': no mode sent');
  assert.deepStrictEqual(Antigravity.setModeParams({ sessionId: 's1', access: 'read-only' }), { sessionId: 's1', modeId: 'plan' });
  assert.strictEqual(Antigravity.setModeParams({ sessionId: 's1', access: 'full' }), null, 'full is the flag of the process: there is no yolo to set');
  assert.strictEqual(Antigravity.setModeParams({ sessionId: 's1', access: '' }), null);
  assert.deepStrictEqual(Antigravity.sessionParams({ cwd: '/proj' }), { cwd: '/proj', mcpServers: [] });
  assert.deepStrictEqual(Antigravity.sessionParams({ cwd: '/proj', sessionId: '5f0c1d2e-0000-4000-8000-000000000001' }),
    { cwd: '/proj', mcpServers: [], sessionId: '5f0c1d2e-0000-4000-8000-000000000001' }, 'a UUID passes the check: session/load');
  assert.ok(!('sessionId' in Antigravity.sessionParams({ cwd: '/proj', sessionId: '--dangerously-skip-permissions' })));
  assert.deepStrictEqual(Antigravity.sessionParams({ cwd: '/proj', mcpEntry: { command: 'node', args: ['relay.js'] } }).mcpServers.map((x) => [x.command, x.args, x.env]),
    [['node', ['relay.js'], []]], 'the stdio shape that was measured to be taken');
  assert.deepStrictEqual(Antigravity.promptParams({ sessionId: 's1', text: '問' }), { sessionId: 's1', prompt: [{ type: 'text', text: '問' }] });
  assert.deepStrictEqual(Antigravity.initializeParams(), Gemini.initializeParams());
});

test('what it says when it cannot run: not installed, not signed in - and nothing of Gemini\'s refused-account sentence', () => {
  assert.strictEqual(Antigravity.INSTALL_HINT, '這台電腦還沒裝 Antigravity CLI（agy）。安裝腳本在 https://antigravity.google/cli/install.ps1 （Windows）和 https://antigravity.google/cli/install.sh （Mac／Linux），裝好後回看板，到 設定 →「帳號」登入 Antigravity');
  assert.strictEqual(Antigravity.SIGN_IN_HINT, 'Antigravity 還沒登入：到 設定 →「帳號」在 Antigravity 那一列按「登入」，再把訊息送一次');
  assert.strictEqual(Antigravity.signedOutError('Authentication required'), true);
  assert.strictEqual(Antigravity.signedOutError('Session not found: abc'), false);
  assert.strictEqual(Antigravity.promptFailText('Authentication required'), Antigravity.SIGN_IN_HINT);
  assert.strictEqual(Antigravity.promptFailText('something else broke'), 'something else broke');
  const googles = 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products';
  assert.strictEqual(Gemini.refusedAccount(googles), true);
  assert.strictEqual(Antigravity.refusedAccount(googles), false, 'that sentence is Gemini CLI turning an account away: not Antigravity\'s');
  assert.strictEqual(Antigravity.asksSignIn('Please visit the following URL to authorize'), false);
  assert.strictEqual(Antigravity.isQuotaError('429 RESOURCE_EXHAUSTED: quota exceeded'), true, 'Gemini\'s reading, until agy\'s own words are known');
  assert.strictEqual(Antigravity.isQuotaError('429 too many requests'), false);
});

test('the card: two options, so one scope - and the answer is agy\'s own allow or deny', () => {
  const params = { sessionId: 's1', toolCall: toolCall('pending'), options: OPTIONS };
  const card = Antigravity.approvalCard(params);
  assert.strictEqual(card.tool, 'Bash');
  assert.strictEqual(card.text, 'echo board-probe', 'the command, once - the title only repeated it');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once'], 'no "always" is offered, so none is on the card');
  assert.deepStrictEqual(Antigravity.approvalDecision(params, 'once'), { outcome: { outcome: 'selected', optionId: 'allow' } });
  assert.deepStrictEqual(Antigravity.approvalDecision(params, 'deny'), { outcome: { outcome: 'selected', optionId: 'deny' } });
  assert.deepStrictEqual(Antigravity.approvalDecision(params, 'full'), { outcome: { outcome: 'selected', optionId: 'allow' } }, 'the board answering for a full-access turn');
  for (const wider of ['session', 'rule', 'always', undefined]) {
    assert.deepStrictEqual(Antigravity.approvalDecision(params, wider), { outcome: { outcome: 'selected', optionId: 'allow' } }, String(wider) + ': never wider than once');
  }
  // an "always" some later agy might offer is not put on the card by guessing what it keeps
  const later = { toolCall: toolCall('pending'), options: OPTIONS.concat([{ optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'proceed_always', name: 'x', kind: 'allow_always' }]) };
  assert.deepStrictEqual(Antigravity.approvalCard(later).scopes.map((s) => s.id), ['once']);
  assert.deepStrictEqual(Antigravity.approvalDecision(later, 'session'), { outcome: { outcome: 'selected', optionId: 'allow' } });
  // nothing to allow by: cancelled, never a guess
  assert.deepStrictEqual(Antigravity.approvalDecision({ options: [OPTIONS[1]] }, 'once'), { outcome: { outcome: 'cancelled' } });
  assert.deepStrictEqual(Antigravity.approvalDecision({ options: [] }, 'deny'), { outcome: { outcome: 'cancelled' } });
  // a long command is shown whole up to the cap, and the cap is said - even when the title is a shortened copy
  const long = 'echo ' + 'x'.repeat(3000);
  const big = Antigravity.approvalCard({ options: OPTIONS, toolCall: toolCall('pending', { title: long.slice(0, 40) + '…', args: { CommandLine: long } }) });
  assert.ok(big.text.startsWith(long.slice(0, 2000)) && /後面省略了 \d+ 個字/.test(big.text), 'capped, and said so');
  // a tool that is no command: its title is what there is to show; nothing readable at all: the provider is named
  const other = Antigravity.approvalCard({ options: OPTIONS, toolCall: { toolCallId: 't', name: 'some_tool', kind: 'other', title: 'Do a thing', args: { Target: 'x.txt' } } });
  assert.deepStrictEqual([other.tool, other.text], ['Do a thing', '{"Target":"x.txt"}'], 'its title names it (as on a Gemini card), and what it was given is shown as it came');
  assert.strictEqual(Antigravity.approvalCard({ options: OPTIONS, toolCall: {} }).text, 'Antigravity 想做一個動作');
  assert.strictEqual(Antigravity.boardTool({ toolCall: { title: 'session-board send_message', _meta: { 'gemini-cli': { mcp: { server_name: 'session-board', tool_name: 'send_message' } } } } }), false,
    'how agy names an MCP tool in a toolCall was not measured: never let through without a card');
});

test('normalizeAcp: the four bookkeeping notifications are no line; a tool is drawn once, by agy\'s name, with its command', () => {
  const pending = new Map();
  for (const quiet of [
    { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS },
    { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model' }] },
    { sessionUpdate: 'session_info_update', title: 'A title' },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '我說的話' } },
  ]) {
    assert.deepStrictEqual(Antigravity.normalizeAcp(quiet, pending), [], quiet.sessionUpdate);
    assert.deepStrictEqual(Antigravity.normalizeAcp({ sessionId: 's1', update: quiet }, pending), [], quiet.sessionUpdate + ' (whole params)');
  }
  assert.strictEqual(pending.size, 0, 'and nothing of them is kept');
  assert.deepStrictEqual(Antigravity.normalizeAcp({ sessionUpdate: 'usage_update', used: 1500, size: 1048576, _meta: { antigravity: { turnUsage: USAGE1 } } }, pending),
    [{ type: 'usage-update', used: 1500, size: 1048576 }], 'the context: used of size');
  assert.deepStrictEqual(Antigravity.normalizeAcp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先說' }, messageId: 'step-1' }, pending), []);
  assert.deepStrictEqual(Antigravity.normalizeAcp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '一句' }, messageId: 'step-1' }, pending), [], 'chunks wait to be one message');
  const started = Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call' }, toolCall('in_progress')), pending);
  assert.deepStrictEqual(started.map((e) => [e.type, e.text || '']), [['assistant', '先說一句'], ['tool-start', 'echo board-probe']], 'what was said before the tool lands before it');
  assert.deepStrictEqual([started[1].tool, started[1].rawTool, started[1].useId, started[1].toolInput], ['Bash', 'run_command', 'tc-1', { CommandLine: 'echo board-probe' }],
    'known by agy\'s name - not by its title, which is the command');
  assert.deepStrictEqual(Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('pending')), pending), [], 'waiting for leave: still the same step');
  assert.deepStrictEqual(Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('in_progress')), pending), []);
  const failed = Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call_update' }, toolCall('failed', { rawOutput: 'denied by the user' })), pending);
  assert.strictEqual(failed.length, 1);
  assert.deepStrictEqual([failed[0].type, failed[0].tool, failed[0].rawTool, failed[0].text, failed[0].detail, failed[0].toolFailed, failed[0].useId],
    ['tool', 'Bash', 'run_command', 'echo board-probe', 'denied by the user', true, 'tc-1']);
  assert.ok(!('bg' in failed[0]));
  // an update that names nothing again (only the id and the status) is still that tool
  Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call' }, toolCall('in_progress', { toolCallId: 'tc-2' })), pending);
  const bare = Antigravity.normalizeAcp({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'completed', rawOutput: 'board-probe\n' }, pending);
  assert.deepStrictEqual([bare[0].tool, bare[0].rawTool, bare[0].text, bare[0].detail, bare[0].toolFailed], ['Bash', 'run_command', 'echo board-probe', 'board-probe', false]);
  // a call that never reported back is drawn as it stands when the turn ends, the same way
  Antigravity.normalizeAcp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '還沒說完' } }, pending);
  Antigravity.normalizeAcp(Object.assign({ sessionUpdate: 'tool_call' }, toolCall('in_progress', { toolCallId: 'tc-3' })), pending);
  Antigravity.normalizeAcp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '尾巴' } }, pending);
  const flushed = Antigravity.flushPending(pending);
  assert.deepStrictEqual(flushed.map((e) => [e.type, e.tool || '', e.rawTool || '', e.text]), [['assistant', '', '', '尾巴'], ['tool', 'Bash', 'run_command', 'echo board-probe']]);
  assert.strictEqual(pending.size, 0);
  // what is not known still shows as a line (Gemini's rule): a new agy's updates are seen, not swallowed
  assert.deepStrictEqual(Antigravity.normalizeAcp({ sessionUpdate: 'something_new', title: 'hello' }, new Map()).map((e) => [e.type, e.tool, e.text]), [['tool', 'something_new', 'hello']]);
  assert.deepStrictEqual(Antigravity.normalizeAcp(null, new Map()), []);
  assert.deepStrictEqual(Antigravity.normalizeAcp({ nothing: 1 }, new Map()), []);
});

test('usage: a turn\'s report in the board\'s shape (cached inside input), unknown when nothing was reported; each turn\'s own, added up', () => {
  assert.deepStrictEqual(Antigravity.usageOf(USAGE1), { input: 24474, cached: 0, output: 61, thoughts: 59, total: 24535 });
  assert.deepStrictEqual(Antigravity.usageOf(USAGE2), { input: 25123, cached: 22835, output: 21, thoughts: 19, total: 25144 }, 'input + cached + output is the total agy says');
  assert.strictEqual(Antigravity.usageOf(undefined), null);
  assert.strictEqual(Antigravity.usageOf({}), null, 'no figures is unknown, not zeros');
  assert.strictEqual(Antigravity.usageOf({ inputTokens: 'many' }), null);
  assert.deepStrictEqual(Object.keys(ProviderUsage.emptyAntigravity()), Object.keys(ProviderUsage.emptyGemini()), 'the shape Gemini\'s has');
  const at = new Date(2026, 11, 27).getTime();
  const u = ProviderUsage.noteAntigravity(ProviderUsage.emptyAntigravity(), Antigravity.usageOf(USAGE1), at);
  ProviderUsage.noteAntigravity(u, Antigravity.usageOf(USAGE2), at);
  assert.deepStrictEqual(u, { input: 49597, cached: 22835, output: 82, thoughts: 78, total: 49679, turns: 2,
    months: { '2026-12': { input: 49597, cached: 22835, output: 82, thoughts: 78, total: 49679, turns: 2 } } });
  // a turn that reported nothing is a turn all the same, and adds no tokens
  ProviderUsage.noteAntigravity(u, null, new Date(2027, 0, 2).getTime());
  assert.deepStrictEqual([u.total, u.turns, u.months['2027-01']], [49679, 3, { input: 0, cached: 0, output: 0, thoughts: 0, total: 0, turns: 1 }]);
  assert.deepStrictEqual(ProviderUsage.aggregate([{ sessionId: 'a', provider: 'antigravity', agyUsage: u }], '2026-12', null).rows.map((r) => r.provider),
    ['claude', 'codex', 'copilot', 'gemini'], 'no war-room row for it: that would be a widening of the data boundary nobody asked for');
});

// ---- whole turns ---------------------------------------------------------------------------------------------------

test('a turn of words: `acp` and nothing else, the reply drawn, session, model, context and usage kept - and none of the bookkeeping drawn', async () => {
  const d = tmp();
  const fake = fakeAgy(agy({ turn: (io, msg, call, n) => plainTurn(n === 1 ? '第一答' : '第二答', n === 1 ? USAGE1 : USAGE2)(io, msg) }));
  const ch = board(d, fake, { geminiProject: () => 'not-for-agy' });
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  assert.strictEqual(c.provider, 'antigravity');
  assert.strictEqual(c.compactCount, undefined, 'compactions are not something agy says: unknown, not 0');
  assert.strictEqual(ch.isEmpty(c), true);
  const seen = watch(ch, c);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await settle();
  const call = fake.calls[0];
  assert.strictEqual(call.bin.replace(/\\/g, '/').endsWith('/fake/agy') || call.args.join(' ').includes('agy'), true, 'agy is what was started: ' + call.bin);
  assert.deepStrictEqual(call.args.slice(-1), ['acp']);
  assert.ok(!call.args.some((a) => /skip-trust|^-m$|dangerously|第一問/.test(a)), 'no flag of Gemini\'s, no model, and the words never on argv: ' + JSON.stringify(call.args));
  assert.strictEqual(call.cwd, d);
  assert.deepStrictEqual(methods(call), ['initialize', 'session/new', 'session/prompt'], 'no set_mode on an ordinary turn');
  assert.deepStrictEqual(call.sent[1].params, { cwd: d, mcpServers: [] });
  assert.strictEqual(said(call.input), '第一問');
  assert.strictEqual(call.env.NO_BROWSER, process.env.NO_BROWSER, 'nothing of Gemini\'s is put in its environment');
  assert.strictEqual(call.env.GOOGLE_CLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT, 'no Google Cloud project either');
  assert.strictEqual(call.env.SESSION_BOARD_TRANSCRIPT, undefined, 'and nothing of the conversion (none is done for it)');
  assert.strictEqual(c.agySessionId, '5f0c1d2e-0000-4000-8000-000000000001', 'the session to come back to');
  assert.strictEqual(c.geminiSessionId, undefined);
  assert.strictEqual(c.threadId, undefined);
  assert.strictEqual(c.modelSeen, MODEL, 'the model agy said it runs (session/new models.currentModelId)');
  assert.deepStrictEqual([c.ctxInfo.used, c.ctxInfo.size], [1500, 1048576], 'usage_update is the context gauge');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答']], 'the reply, whole - and no line for any notification');
  const drawn = seen.filter((e) => ['assistant', 'tool', 'tool-start', 'notice', 'error', 'permission', 'result'].includes(e.type));
  assert.deepStrictEqual(drawn.map((e) => e.type), ['assistant', 'result'], 'one reply and the end of the turn - no step, no notice, no error');
  assert.ok(!/available_commands_update|config_option_update|session_info_update|user_message_chunk|command-299|Board probe/.test(JSON.stringify(seen)), 'none of the four reached the page');
  assert.deepStrictEqual(c.agyUsage, { input: 24474, cached: 0, output: 61, thoughts: 59, total: 24535, turns: 1,
    months: { [ym()]: { input: 24474, cached: 0, output: 61, thoughts: 59, total: 24535, turns: 1 } } });
  const result = seen.find((e) => e.type === 'result');
  assert.strictEqual(result.isError, false);
  assert.deepStrictEqual(result.agyUsage, c.agyUsage, 'the page is told with the result');
  assert.strictEqual(c.geminiUsage, undefined);
  assert.strictEqual(ch.status(c), 'idle');
  assert.strictEqual(ch.accessSourceFor(c), '');
  assert.strictEqual(c.agyAccess, undefined);

  // the second turn comes back to the session: session/load, and what it replays is not drawn again
  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await settle();
  assert.deepStrictEqual(methods(fake.calls[1]), ['initialize', 'session/load', 'session/prompt']);
  assert.deepStrictEqual(fake.calls[1].sent[1].params, { cwd: d, mcpServers: [], sessionId: '5f0c1d2e-0000-4000-8000-000000000001' });
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答'], ['user', '第二問'], ['assistant', '第二答']],
    'the replayed history (the user\'s old words, an old tool call) is not a second copy in the log');
  assert.ok(!/echo replayed|以前問過的話/.test(JSON.stringify(seen)));
  assert.strictEqual(c.agyUsage.total, 49679, 'added: each report is that turn\'s own');
  assert.strictEqual(c.agyUsage.turns, 2);

  // kept across a restart of the board
  const ch2 = board(d, fake);
  const c2 = ch2.get(c.sessionId);
  assert.deepStrictEqual([c2.provider, c2.agySessionId, c2.agyUsage.turns, c2.modelSeen], ['antigravity', c.agySessionId, 2, MODEL]);
  assert.strictEqual(ch2.isEmpty(c2), false);
  ch.shutdown(); ch2.shutdown();
});

test('a tool that asks leave: a card with one scope; 允許 answers `selected allow`, and the step is drawn with its command', async () => {
  const d = tmp();
  const fake = fakeAgy(agy({ turn: toolTurn }));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  ch.send(c.sessionId, '跑一下 echo');
  await settle();
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card, 'session/request_permission is a card on the page');
  assert.strictEqual(card.tool, 'Bash');
  assert.strictEqual(card.text, 'echo board-probe');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once'], 'allow once - and the page\'s own 拒絕: the two options agy gives, nothing wider');
  assert.strictEqual(ch.status(c), 'waiting');
  const step = seen.find((e) => e.type === 'tool-start');
  assert.deepStrictEqual([step.tool, step.rawTool, step.text], ['Bash', 'run_command', 'echo board-probe'], 'the step is on the page while it waits, command and all');
  assert.ok(!fake.calls[0].sent.some((m) => m.result && m.result.outcome), 'nothing answered before the user picks');
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'once'), { ok: true });
  await settle();
  const answered = fake.calls[0].sent.find((m) => m.result && m.result.outcome);
  assert.deepStrictEqual([answered.id, answered.result], ['perm-1', { outcome: { outcome: 'selected', optionId: 'allow' } }]);
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.tool || '', x.text]), [['user', '', '跑一下 echo'], ['tool', 'Bash', 'echo board-probe'], ['assistant', '', '跑完了']]);
  const line = c.log.find((x) => x.role === 'tool');
  assert.deepStrictEqual([line.detail, line.toolFailed, line.toolInput], ['board-probe', undefined, { CommandLine: 'echo board-probe' }]);
  assert.strictEqual(seen.filter((e) => e.type === 'tool').length, 1, 'one step, drawn once');
  assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId));
  assert.strictEqual(ch.status(c), 'idle');
  assert.strictEqual(seen.find((e) => e.type === 'result').isError, false);
  // nothing of the conversion's ledgers is written for a provider nothing is converted for
  assert.strictEqual(fs.existsSync(path.join(Portability.statePaths(d).stateDir, 'unknown-tools.jsonl')), false);
  ch.shutdown();
});

test('拒絕 answers `selected deny`: the step ends as not done and the turn ends as a turn, not as a failure', async () => {
  const d = tmp();
  const fake = fakeAgy(agy({ turn: toolTurn }));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  ch.send(c.sessionId, '跑一下 echo');
  await settle();
  const card = seen.find((e) => e.type === 'permission');
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, false), { ok: true });
  await settle();
  const answered = fake.calls[0].sent.find((m) => m.result && m.result.outcome);
  assert.deepStrictEqual(answered.result, { outcome: { outcome: 'selected', optionId: 'deny' } });
  const result = seen.find((e) => e.type === 'result');
  assert.ok(result, 'the turn ended');
  assert.deepStrictEqual([result.isError, result.text], [false, ''], 'end_turn with no words at all is still a turn that ended well');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.tool || '', x.text, x.toolFailed || false]), [['user', '', '跑一下 echo', false], ['tool', 'Bash', 'echo board-probe', true]]);
  assert.ok(!c.log.some((x) => x.role === 'error'), 'no error line: nothing went wrong');
  assert.strictEqual(c.pending.size, 0);
  // a generic "allow" with no scope (LINE's) on the next card is the once that is offered
  ch.send(c.sessionId, '再跑一次');
  await settle();
  const card2 = seen.filter((e) => e.type === 'permission')[1];
  assert.deepStrictEqual(await ch.answer(c.sessionId, card2.requestId, true), { ok: true });
  await settle();
  assert.deepStrictEqual(fake.calls[1].sent.find((m) => m.result && m.result.outcome).result, { outcome: { outcome: 'selected', optionId: 'allow' } });
  ch.shutdown();
});

test('a session agy no longer has: "Session not found" starts a new one, and says the earlier talk is not remembered', async () => {
  const d = tmp();
  const o = { turn: plainTurn('好') };
  const fake = fakeAgy(agy(o));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  ch.send(c.sessionId, '一'); await settle();
  const first = c.agySessionId;
  assert.ok(first);
  o.forget = first;   // agy's own records of it are gone
  ch.send(c.sessionId, '二'); await settle();
  assert.deepStrictEqual(methods(fake.calls[1]), ['initialize', 'session/load', 'session/new', 'session/prompt']);
  assert.strictEqual(fake.calls[1].sent[1].params.sessionId, first);
  assert.ok(!('sessionId' in fake.calls[1].sent[2].params), 'the new one is asked for with no id');
  assert.ok(c.agySessionId && c.agySessionId !== first, 'and its id is the one kept from here on');
  assert.ok(seen.some((e) => e.type === 'notice' && e.text === 'Antigravity 以前的對話接不回來了，這一則從新的 Antigravity 對話開始，它不會記得前面聊過的內容。'), JSON.stringify(seen.filter((e) => e.type === 'notice' || e.type === 'error')));
  assert.deepStrictEqual(c.log.filter((x) => x.role === 'assistant').map((x) => x.text), ['好', '好'], 'the turn itself ran');
  assert.strictEqual(seen.filter((e) => e.type === 'result').every((e) => !e.isError), true);
  ch.send(c.sessionId, '三'); await settle();
  assert.deepStrictEqual(methods(fake.calls[2]), ['initialize', 'session/load', 'session/prompt'], 'the new session is the one loaded next time');
  assert.strictEqual(fake.calls[2].sent[1].params.sessionId, c.agySessionId);
  ch.shutdown();
});

test('not signed in, not installed: said in the reader\'s words, with where to go', async () => {
  const d = tmp();
  const none = board(d, fakeAgy(() => { throw new Error('never started'); }), { agyBin: () => '' });
  const c0 = none.create(d, undefined, { provider: 'antigravity' });
  assert.deepStrictEqual(none.send(c0.sessionId, 'hi'), { ok: false, error: Antigravity.INSTALL_HINT });
  none.shutdown();

  const quota = [];
  const fake = fakeAgy(agy({ signedOut: true }));
  const ch = board(d, fake, { onQuotaExhausted: (conv) => quota.push(conv.provider) });
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  assert.strictEqual(ch.send(c.sessionId, '在嗎').ok, true);
  await settle();
  assert.deepStrictEqual(methods(fake.calls[0]), ['initialize', 'session/new'], 'no prompt was sent');
  const result = seen.find((e) => e.type === 'result');
  assert.deepStrictEqual([result.isError, result.text], [true, 'Antigravity 還沒登入：到 設定 →「帳號」在 Antigravity 那一列按「登入」，再把訊息送一次']);
  assert.ok(!/Authentication required/.test(JSON.stringify(seen)), 'agy\'s own English is not what the reader gets');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '在嗎'], ['error', Antigravity.SIGN_IN_HINT]]);
  assert.strictEqual(c.agySessionId, undefined);
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(quota, [], 'not a quota running out');
  ch.shutdown();
});

test('the board\'s own conversations: read-only sets plan; full access is the flag and no set_mode; afterwards an ordinary turn goes back to default', async () => {
  const d = tmp();
  const asks = (io, msg, call) => {   // a turn that still asks leave, whatever it was started as
    io.ask('perm-1', { sessionId: io.sessionId, toolCall: toolCall('pending'), options: OPTIONS });
    call.onAnswer = (answer) => { call.picked = answer.result.outcome.optionId; io.respond(msg.id, { stopReason: 'end_turn' }); };
  };
  const fake = fakeAgy(agy({ turn: asks }));
  const ch = board(d, fake);
  const inner = ch.create(d, undefined, { provider: 'antigravity' }); inner.boardInternal = true;
  assert.strictEqual(ch.accessFor(inner), 'read-only');
  const seenInner = watch(ch, inner);
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true });
  await settle();
  assert.deepStrictEqual(fake.calls[0].args.slice(-1), ['acp'], 'read-only is no flag');
  assert.ok(!fake.calls[0].args.includes('--dangerously-skip-permissions'));
  assert.deepStrictEqual(methods(fake.calls[0]), ['initialize', 'session/new', 'session/set_mode', 'session/prompt']);
  assert.deepStrictEqual(fake.calls[0].sent[2].params, { sessionId: inner.agySessionId, modeId: 'plan' });
  assert.strictEqual(fake.calls[0].picked, 'deny', 'a read-only turn that is still asked is answered no, by the board');
  assert.ok(!seenInner.some((e) => e.type === 'permission'), 'and no card is owed to anybody');
  assert.strictEqual(inner.agyAccess, 'read-only');

  const free = ch.create(d, undefined, { provider: 'antigravity' }); free.skipPermissions = true;   // 全部不問, the user's own choice
  assert.strictEqual(ch.accessFor(free), 'full');
  const seenFree = watch(ch, free);
  ch.send(free.sessionId, '做吧');
  await settle();
  assert.deepStrictEqual(fake.calls[1].args.slice(-2), ['acp', '--dangerously-skip-permissions']);
  assert.deepStrictEqual(methods(fake.calls[1]), ['initialize', 'session/new', 'session/prompt'], 'no set_mode: agy has no mode for it');
  assert.strictEqual(fake.calls[1].picked, 'allow', 'asked all the same: allowed, once');
  assert.ok(!seenFree.some((e) => e.type === 'permission'));
  assert.strictEqual(free.agyAccess, 'full');
  assert.strictEqual(ch.accessSourceFor(free), 'bypass');

  // 全部不問 cancelled: the page is not promised a card until the session is back at default, and the next turn puts it there
  free.skipPermissions = false;
  assert.strictEqual(ch.accessFor(free), '');
  assert.strictEqual(ch.accessSourceFor(free), 'legacy');
  ch.send(free.sessionId, '再來');
  await settle();
  assert.deepStrictEqual(fake.calls[2].args.slice(-1), ['acp'], 'the flag is gone with the choice');
  assert.deepStrictEqual(methods(fake.calls[2]), ['initialize', 'session/load', 'session/set_mode', 'session/prompt']);
  assert.deepStrictEqual(fake.calls[2].sent[2].params, { sessionId: free.agySessionId, modeId: 'default' });
  assert.strictEqual(free.agyAccess, '', 'the marker clears once set_mode has landed');
  assert.strictEqual(ch.accessSourceFor(free), '');
  const card = seenFree.find((e) => e.type === 'permission');
  assert.ok(card, 'and now the user is asked');
  assert.deepStrictEqual(await ch.answer(free.sessionId, card.requestId, false), { ok: true });
  await settle();
  ch.send(free.sessionId, '第三次');
  await settle();
  assert.deepStrictEqual(methods(fake.calls[3]), ['initialize', 'session/load', 'session/prompt'], 'an ordinary turn after that sets no mode');
  await ch.answer(free.sessionId, seenFree.filter((e) => e.type === 'permission')[1].requestId, false);
  await settle();
  // the marker survives a restart of the board while it is owed
  const again = ch.create(d, undefined, { provider: 'antigravity' }); again.agyAccess = 'read-only'; ch._save();
  const ch2 = board(d, fake);
  assert.strictEqual(ch2.get(again.sessionId).agyAccess, 'read-only');
  assert.strictEqual(ch2.accessSourceFor(ch2.get(again.sessionId)), 'legacy');
  ch.shutdown(); ch2.shutdown();
});

test('a provider this board does not know is not run as Codex - nor as anything else', async () => {
  const d = tmp();
  const started = [];
  const spawn = (bin, args) => { started.push([bin, args]); throw new Error('nothing may be started'); };
  const ch = new Channels(path.join(d, 'channels.json'), { spawn, homeDir: d, codexBin: () => '/fake/codex', copilotBin: () => '/fake/copilot', geminiBin: () => '/fake/gemini', agyBin: () => '/fake/agy' });
  const c = ch.create(d);
  c.provider = 'windsurf';   // as a channels.json from a later board would have it
  const seen = watch(ch, c);
  const r = ch.send(c.sessionId, '在嗎');
  assert.deepStrictEqual(r, { ok: false, error: '看板不認得「windsurf」這一家，這一輪沒有送出' });
  await settle();
  assert.deepStrictEqual(started, [], 'no Codex, no Claude, nothing');
  assert.strictEqual(c.threadId, undefined);
  assert.ok(!seen.some((e) => e.type === 'user'), 'the message is not shown as sent');
  assert.throws(() => ch._start(c), /看板不認得「windsurf」這一家/, 'no Claude process is started for it either (waking, keeping alive)');
  const ad = ch._adapter(c);
  assert.deepStrictEqual([ad.unknown, ad.bin(), ad.hint, ad.rpc], [true, '', '看板不認得「windsurf」這一家，這一輪沒有送出', ''], 'the adapter has no executable for it - it used to be Codex\'s');
  assert.throws(() => ad.spawnPlan('/fake/codex', []), /看板不認得/);
  // ... and reached past send, the turn ends with that error, nothing spawned
  const body = ch._turnRunBody(c, '/fake/codex', '在嗎', true, { contexts: [] }, null);
  assert.deepStrictEqual(body, { blocked: true, error: '看板不認得「windsurf」這一家，這一輪沒有送出' });
  assert.deepStrictEqual(started, []);
  assert.ok(seen.some((e) => e.type === 'error' && /看板不認得「windsurf」這一家/.test(e.text)));
  // each of the four is its own row, by name
  assert.deepStrictEqual(['codex', 'copilot', 'gemini', 'antigravity'].map((provider) => { const a = ch._adapter({ provider, cwd: d }); return [a.word, a.bin(), a.idField, !!a.unknown]; }),
    [['Codex', '/fake/codex', 'threadId', false], ['Copilot', '/fake/copilot', 'copilotSessionId', false], ['Gemini', '/fake/gemini', 'geminiSessionId', false], ['Antigravity', '/fake/agy', 'agySessionId', false]]);
  assert.deepStrictEqual(ch._adapter({ provider: 'antigravity', cwd: d }).sync(), { synced: [], skipped: [], errors: [] }, 'nothing is synced for Antigravity, and the caller gets a report it can read');
  // the two ACP providers answer the one path by the same names: none is missing on either side, none of another kind
  const gm = ch._adapter({ provider: 'gemini', cwd: d }), ag = ch._adapter({ provider: 'antigravity', cwd: d });
  assert.deepStrictEqual([gm.rpc, ag.rpc, gm.accessField, ag.accessField], ['acp', 'acp', 'geminiAccess', 'agyAccess']);
  assert.ok(Object.keys(gm.acp).length >= 19, 'the names the path asks by: ' + Object.keys(gm.acp).join(' '));
  for (const k of Object.keys(gm.acp)) assert.strictEqual(typeof ag.acp[k], typeof gm.acp[k], k);
  for (const none of ['codex', 'copilot']) assert.strictEqual(ch._adapter({ provider: none, cwd: d }).acp, undefined, none + ' is not on that path');
  assert.deepStrictEqual(await ch.integratePortability('antigravity', d), { merged: [], failed: [], conflicts: 0 }, 'nor integrated');
  assert.deepStrictEqual(started, []);
  ch.shutdown();
});

test('pictures: sent as image blocks only when agy says it takes them; otherwise the turn is not sent, and says why', async () => {
  const d = tmp();
  const fake = fakeAgy(agy({ turn: plainTurn('看到了') }));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  assert.strictEqual(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]).ok, true);
  await settle();
  assert.ok(!methods(fake.calls[0]).includes('session/prompt'), 'not sent: agy did not say it takes pictures');
  assert.deepStrictEqual([seen.find((e) => e.type === 'result').isError, seen.find((e) => e.type === 'result').text],
    [true, '這個 Antigravity 版本沒有說它支援圖片輸入，這一輪先不送，免得它沒看到圖卻照做。請先用文字說明。']);
  const fake2 = fakeAgy(agy({ turn: plainTurn('看到了'), caps: { promptCapabilities: { image: true } } }));
  const ch2 = board(tmp(), fake2);
  const c2 = ch2.create(d, undefined, { provider: 'antigravity' });
  ch2.send(c2.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]);
  await settle();
  const prompt = fake2.calls[0].sent.find((m) => m.method === 'session/prompt').params.prompt;
  assert.deepStrictEqual(prompt.map((x) => x.type === 'text' ? { type: 'text', text: said(x.text) } : x), [{ type: 'text', text: '看圖' }, { type: 'image', data: 'iVBORw==', mimeType: 'image/png' }]);
  assert.ok(c2.log.some((x) => x.role === 'assistant' && x.text === '看到了'));
  ch.shutdown(); ch2.shutdown();
});

test('a collaboration member: its messaging tool rides in session/new, and a call of it still raises the card', async () => {
  const d = tmp();
  const boardTool = (io, msg, call) => {   // how agy names an MCP tool in a toolCall was not measured: Gemini CLI's naming, to see it is not trusted
    io.ask('perm-1', { sessionId: io.sessionId, options: OPTIONS,
      toolCall: { toolCallId: 'm-1', name: 'send_message', kind: 'other', title: 'send_message (session-board)', status: 'pending', args: { to: 'x', text: 'hi' },
        _meta: { 'gemini-cli': { mcp: { server_name: 'session-board', tool_name: 'send_message' } } } } });
    call.onAnswer = () => io.respond(msg.id, { stopReason: 'end_turn' });
  };
  const fake = fakeAgy(agy({ turn: boardTool }));
  const ch = board(d, fake, { collabMcpFor: () => ({ command: 'node', args: ['relay.js', '--token-file', 'x'] }) });
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  ch.send(c.sessionId, '傳訊息給隊友');
  await settle();
  const servers = fake.calls[0].sent[1].params.mcpServers;
  assert.strictEqual(servers.length, 1);
  assert.deepStrictEqual([typeof servers[0].name, servers[0].command, servers[0].args, servers[0].env], ['string', 'node', ['relay.js', '--token-file', 'x'], []]);
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card, 'not let through by the board: the user is asked');
  assert.ok(!fake.calls[0].sent.some((m) => m.result && m.result.outcome));
  await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  await settle();
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown();
});

test('a reply cut short is kept; a turn that ends some other way than end_turn says so, in Antigravity\'s name', async () => {
  const d = tmp();
  const fake = fakeAgy(agy({ turn: (io, msg, call, n) => {
    io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '說到一半' }, messageId: 'step-1' });
    if (n === 2) io.respond(msg.id, { stopReason: 'max_tokens' });
    if (n === 3) { io.stderr('boom\n'); io.exit(3); }
  } }));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  const seen = watch(ch, c);
  ch.send(c.sessionId, '一'); await settle();
  assert.strictEqual(ch.status(c), 'busy');
  assert.strictEqual(ch.stop(c.sessionId), true);
  await settle();
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '說到一半'), 'stopped mid-reply: what had arrived is still the conversation\'s');
  ch.send(c.sessionId, '二'); await settle();
  assert.ok(seen.some((e) => e.type === 'result' && e.isError && e.text === 'Antigravity 這一輪停在 max_tokens'));
  ch.send(c.sessionId, '三'); await settle();
  assert.ok(seen.some((e) => e.type === 'error' && /^Antigravity 這一輪中途結束了（結束碼 3），沒有回報結果。最後的錯誤輸出：boom/.test(e.text)), JSON.stringify(seen.filter((e) => e.type === 'error')));
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown();
});

test('a role: given once, ahead of the first message a session gets - agy has no slot of its own for instructions', async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(d, '.claude', 'agents', 'pirate.md'), '---\nname: pirate\ndescription: 海盜船長\ntools: Read\n---\n你是海盜船長巴博，每句話用「啊哈！」開頭。\n');
  const fake = fakeAgy(agy({ turn: plainTurn('ok') }));
  const ch = board(d, fake);
  const c = ch.create(d, undefined, { provider: 'antigravity' });
  assert.deepStrictEqual(ch.setAgent(c.sessionId, 'pirate'), { ok: true, agent: 'pirate' });
  ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }); await settle();
  ch.send(c.sessionId, '第二問'); await settle();
  assert.match(fake.calls[0].input, /<agent-role>\n你在這個對話裡的角色是「pirate」[\s\S]*你是海盜船長巴博[\s\S]*<\/agent-role>[\s\S]*第一問$/);
  assert.strictEqual(fake.calls[1].input, '第二問', 'once only: the session it went to is the one that came back');
  assert.deepStrictEqual(c.log.filter((x) => x.role === 'user').map((x) => x.text), ['第一問', '第二問'], 'the log shows only what you wrote');
  ch.shutdown();
});
