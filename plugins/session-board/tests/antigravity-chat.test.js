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
const { tmpDir, until } = require('./_tmp');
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
    } else if (msg.method === 'session/set_model') {   // measured: {} for a model it has, -32602 "Unknown model ID: x" for one it has not
      if ((o.models || [MODEL]).includes(params.modelId)) io.respond(msg.id, {});
      else io.fail(msg.id, -32602, 'Unknown model ID: ' + params.modelId);
    } else if (msg.method === 'session/prompt') {
      call.input = ((params.prompt || []).find((x) => x.type === 'text') || {}).text || '';
      (o.turn || plainTurn('第一答'))(io, msg, call, n);
    } else if (!msg.method && call.onAnswer) {
      const f = call.onAnswer; call.onAnswer = null;
      setImmediate(() => f(msg));   // the answer's write is confirmed flushed first, then agy carries on
    } else if (msg.method && msg.id !== undefined) io.fail(msg.id, -32601, 'Method not found: ' + msg.method);
  };
}
// (the conversion of Claude's setup is stood in for here - these turns are about the wire; the turns further down that
// are about the setup run the real one, in a home folder apart from the project)
const board = (d, fake, more) => new Channels(path.join(d, 'channels.json'), Object.assign({ spawn: fake.spawn, agyBin: () => '/fake/agy', homeDir: d, agySync: () => ({ synced: [], skipped: [], errors: [] }) }, more));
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
  assert.match(String(call.env.SESSION_BOARD_TRANSCRIPT).replace(/\\/g, '/'), /\/portability\/transcripts\/board-antigravity-[0-9a-f]+\.jsonl$/, 'the Claude-shaped copy of the log its converted hooks read (0.108.0)');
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
  { const rep = ch._adapter({ provider: 'antigravity', cwd: d }).sync(); assert.deepStrictEqual([rep.provider, rep.errors, rep.conflicts, rep.unsupported], ['antigravity', [], [], undefined], 'Antigravity is synced as itself (0.108.0), and the caller gets a report it can read'); }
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

// ---- Claude's setup around an Antigravity conversation (0.108.0, 2026-12-27) ---------------------------------------
// A home folder with Claude's settings and a project apart from it; the real conversion runs (no agySync stood in).
const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
function setup(o = {}) {
  const d = tmp(), home = path.join(d, 'home'), proj = path.join(d, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  put(path.join(home, '.claude', 'settings.json'), JSON.stringify(Object.assign({}, o.settings)));
  put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: o.mcp || {} }));
  const fake = fakeAgy(agy(Object.assign({ models: [MODEL, 'gemini-helium-xhigh'] }, o.agy)));
  const ch = new Channels(path.join(d, 'channels.json'), Object.assign({ spawn: fake.spawn, agyBin: () => '/fake/agy', homeDir: home }, o.board));
  return { d, home, proj, fake, ch };
}
const turnOver = (ch, c, fake, n) => until(() => fake.calls.length >= n && ch.status(c) === 'idle');

test('a session opens with what Claude\'s settings name: the MCP servers in its params, then the mapped model - every turn, since every turn is a process of its own', async () => {
  const x = setup({ settings: { model: 'opus' }, agy: { caps: { mcpCapabilities: { http: true } } },
    mcp: { usrv: { command: 'node', args: ['u.js'], env: { K: 'v' } }, web: { type: 'http', url: 'https://example.invalid/mcp', headers: { 'X-One': '1' } } } });
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  x.ch.send(c.sessionId, '第一問'); await turnOver(x.ch, c, x.fake, 1); await settle();
  const call = x.fake.calls[0];
  assert.deepStrictEqual(call.args, ['acp'], 'nothing of it on argv');
  assert.deepStrictEqual(methods(call), ['initialize', 'session/new', 'session/set_model', 'session/prompt']);
  assert.deepStrictEqual(call.sent[1].params, { cwd: x.proj, mcpServers: [
    { name: 'usrv', command: 'node', args: ['u.js'], env: [{ name: 'K', value: 'v' }] },
    { type: 'http', name: 'web', url: 'https://example.invalid/mcp', headers: [{ name: 'X-One', value: '1' }] }] });
  assert.deepStrictEqual(call.sent[2].params, { sessionId: c.agySessionId, modelId: 'gemini-helium-xhigh' }, 'opus, through the mapping');
  assert.strictEqual(c.modelSeen, 'gemini-helium-xhigh', 'the model it runs now');
  assert.strictEqual(call.env.MY_NOT_SET, undefined);
  assert.deepStrictEqual(c.log.filter((l) => l.role === 'assistant').map((l) => l.text), ['第一答']);
  assert.ok(!fs.existsSync(path.join(x.home, '.gemini', 'config', 'mcp_config.json')), 'no MCP file of agy\'s was written');
  // the second turn comes back to the session (session/load) and is handed the same
  x.ch.send(c.sessionId, '第二問'); await turnOver(x.ch, c, x.fake, 2); await settle();
  assert.deepStrictEqual(methods(x.fake.calls[1]), ['initialize', 'session/load', 'session/set_model', 'session/prompt']);
  assert.deepStrictEqual(x.fake.calls[1].sent[1].params.mcpServers.map((s) => s.name), ['usrv', 'web']);
  assert.ok(!seen.some((e) => /沒有切到|沒有交給/.test(String(e.text))), 'nothing went wrong, nothing is said');
  x.ch.shutdown();
});

test('a model agy does not have, an http server to an agy that takes none: said once, and the turn goes on', async () => {
  const x = setup({ settings: { model: 'opus' }, mcp: { web: { type: 'http', url: 'https://example.invalid/mcp' }, usrv: { command: 'node', args: ['u.js'] } },
    board: { portabilityModelMap: () => ({ antigravity: { opus: 'no-such-model' } }) } });
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  x.ch.send(c.sessionId, '在嗎'); await turnOver(x.ch, c, x.fake, 1); await settle();
  const call = x.fake.calls[0];
  assert.deepStrictEqual(methods(call), ['initialize', 'session/new', 'session/set_model', 'session/prompt'], 'the prompt is sent all the same');
  assert.deepStrictEqual(call.sent[1].params.mcpServers.map((s) => s.name), ['usrv'], 'this agy did not say it takes http servers');
  const errors = seen.filter((e) => e.type === 'notice').map((e) => e.text);
  assert.ok(errors.some((t) => /^Antigravity 沒有切到「no-such-model」這個型號（Unknown model ID: no-such-model），這一輪用它目前的型號「gemini-helium-high」/.test(t)), errors.join(' | '));
  assert.ok(errors.some((t) => /^MCP「web」這一輪沒有交給 Antigravity/.test(t)), errors.join(' | '));
  assert.strictEqual(c.modelSeen, MODEL, 'still the model the session said');
  assert.deepStrictEqual(c.log.filter((l) => l.role === 'assistant').map((l) => l.text), ['第一答']);
  // a model of agy's own stored on the conversation is the one asked for; one it is on already is not asked for at all
  c.model = 'gemini-helium-xhigh';
  x.ch.send(c.sessionId, '再問'); await turnOver(x.ch, c, x.fake, 2); await settle();
  assert.deepStrictEqual(x.fake.calls[1].sent.find((m) => m.method === 'session/set_model').params.modelId, 'gemini-helium-xhigh');
  c.model = MODEL;
  x.ch.send(c.sessionId, '三問'); await turnOver(x.ch, c, x.fake, 3); await settle();
  assert.ok(!methods(x.fake.calls[2]).includes('session/set_model'), 'already on it: ' + methods(x.fake.calls[2]).join(' '));
  x.ch.shutdown();
});

test('UserPromptSubmit and Notification - events agy does not have - are run by the board around the turn', async () => {
  const d0 = tmp(), log = path.join(d0, 'seen.log');
  const hook = (name, body) => { const f = path.join(d0, name); put(f, "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const p=JSON.parse(d);require('fs').appendFileSync(" + JSON.stringify(log) + ",JSON.stringify(p)+'\\n');" + body + '});\n'); return 'node "' + f.split(path.sep).join('/') + '"'; };
  const ups = hook('ups.js', "if(String(p.prompt).includes('BLOCKME')){process.stderr.write('not this one');process.exit(2);}console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'UPS-CTX'}}));");
  const note = hook('note.js', '');
  const x = setup({ settings: { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: ups }] }], Notification: [{ hooks: [{ type: 'command', command: note }] }] } } });
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  const payloads = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  x.ch.send(c.sessionId, '第一問');
  await turnOver(x.ch, c, x.fake, 1); await settle();
  assert.match(x.fake.calls[0].input, /<hook-additional-context>\nUPS-CTX\n<\/hook-additional-context>\n\n第一問$/, 'what the hook added rides ahead of the words');
  const first = payloads().find((p) => p.hook_event_name === 'UserPromptSubmit');
  assert.deepStrictEqual([first.prompt, first.cwd, typeof first.session_id], ['第一問', x.proj, 'string']);
  await until(() => payloads().some((p) => p.hook_event_name === 'Notification'));
  const told = payloads().find((p) => p.hook_event_name === 'Notification');
  assert.deepStrictEqual([told.notification_type, told.message, told.session_id], ['idle_prompt', 'Antigravity 做完一輪，等你指示', c.agySessionId]);
  // a prompt the hook blocks is not sent: no process, and the reason is said
  x.ch.send(c.sessionId, 'BLOCKME 這則');
  await until(() => seen.some((e) => e.type === 'error' && /UserPromptSubmit hook 擋下/.test(e.text)));
  await settle();
  assert.strictEqual(x.fake.calls.length, 1, 'nothing was started for it');
  assert.ok(seen.some((e) => e.type === 'error' && /^訊息被 UserPromptSubmit hook 擋下，沒有送出：not this one/.test(e.text)));
  assert.deepStrictEqual(c.log.filter((l) => l.role === 'user').map((l) => l.text), ['第一問'], 'not logged as sent');
  // hooks switched off in the settings: neither is run
  const before = payloads().length;
  const y = setup({ settings: { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: ups }] }] } }, board: { portabilityHooks: () => false } });
  const c2 = y.ch.create(y.proj, undefined, { provider: 'antigravity' });
  y.ch.send(c2.sessionId, 'BLOCKME 也送'); await turnOver(y.ch, c2, y.fake, 1); await settle();
  assert.strictEqual(said(y.fake.calls[0].input), 'BLOCKME 也送');
  assert.strictEqual(payloads().length, before);
  x.ch.shutdown(); y.ch.shutdown();
});

test('the board\'s own messaging tool, called as agy calls an MCP tool, is let through once - a lookalike is not', async () => {
  const mcpCall = (ServerName, ToolName) => (io, msg, call) => {
    io.ask('perm-1', { sessionId: io.sessionId, options: OPTIONS,
      toolCall: { toolCallId: 'm-1', name: 'call_mcp_tool', kind: 'other', title: ToolName, status: 'pending', args: { ServerName, ToolName, Arguments: { to: 'x', message: 'hi' } } } });
    call.onAnswer = () => io.respond(msg.id, { stopReason: 'end_turn' });
  };
  assert.strictEqual(Antigravity.boardTool({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'session_board_collab', ToolName: 'board_send_message' } } }), true);
  for (const tc of [{ name: 'call_mcp_tool', args: { ServerName: 'other', ToolName: 'board_send_message' } }, { name: 'call_mcp_tool', args: { ServerName: 'session_board_collab', ToolName: 'delete_everything' } },
    { name: 'run_command', args: { CommandLine: 'session_board_collab board_send_message', ServerName: 'session_board_collab', ToolName: 'board_send_message' } }, { name: 'board_send_message', title: 'session_board_collab' }, {}, null])
    assert.strictEqual(Antigravity.boardTool({ toolCall: tc }), false, JSON.stringify(tc));
  const collab = { collabMcpFor: () => ({ command: 'node', args: ['relay.js'] }) };
  {
    const d = tmp(), fake = fakeAgy(agy({ turn: mcpCall('session_board_collab', 'board_send_message') }));
    const ch = board(d, fake, collab), c = ch.create(d, undefined, { provider: 'antigravity' }), seen = watch(ch, c);
    ch.send(c.sessionId, '傳給隊友'); await settle(); await settle();
    assert.ok(!seen.some((e) => e.type === 'permission'), 'no card for the board\'s own tool');
    assert.deepStrictEqual(fake.calls[0].sent.filter((m) => m.result && m.result.outcome).map((m) => m.result.outcome), [{ outcome: 'selected', optionId: 'allow' }], 'allowed once');
    ch.shutdown();
  }
  {
    const d = tmp(), fake = fakeAgy(agy({ turn: mcpCall('someone_elses', 'board_send_message') }));
    const ch = board(d, fake, collab), c = ch.create(d, undefined, { provider: 'antigravity' }), seen = watch(ch, c);
    ch.send(c.sessionId, '傳給隊友'); await settle();
    const card = seen.find((e) => e.type === 'permission');
    assert.ok(card, 'another server\'s tool of the same name: the user is asked');
    assert.strictEqual(card.tool, 'mcp__someone_elses__board_send_message', 'named as Claude names an MCP tool');
    await ch.answer(c.sessionId, card.requestId, false); await settle();
    ch.shutdown();
  }
});

test('what could not cross over is counted in the conversation and the reader is sent to the ledger, which has Antigravity\'s column and the reasons in it', async () => {
  const x = setup({ settings: { model: 'opus' } });
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  x.ch.send(c.sessionId, '第一問'); await turnOver(x.ch, c, x.fake, 1); await settle();
  const notes = seen.filter((e) => e.type === 'error').map((e) => e.text);
  assert.strictEqual(notes.length, 1, JSON.stringify(notes));
  // (as for the other three: the page makes a button to the ledger of the words 資產轉換清冊)
  assert.strictEqual(notes[0], 'Claude 設定同步有 2 項跳過或降級、無法完整轉到 Antigravity（逐項原因在設定 →「帳號」的資產轉換清冊，點這裡看），這次先照常進行');
  assert.doesNotMatch(notes[0], /清冊還沒有|原因列在這裡/, 'the reasons are no longer spelled out here for want of a column');
  // and the ledger it points at does say them, in Antigravity's column: the two things the sync counted
  {
    const inv = require('../lib/assets').inventory(x.home, x.proj);
    assert.ok(inv.plain.summary.antigravity, 'the ledger has a column for Antigravity');
    const said = inv.rows.find((r) => r.kind === 'settings' && r.name === 'model').providers.antigravity.reasons;
    assert.ok(said.some((s) => /model「opus」對映成 Antigravity 的 gemini-helium-xhigh/.test(s)), said.join(' | '));
    assert.ok(said.some((s) => /看板開對話時替這個對話切到對映的型號/.test(s)), said.join(' | '));
  }
  // said once: the same words are not repeated on the next turn
  x.ch.send(c.sessionId, '第二問'); await turnOver(x.ch, c, x.fake, 2); await settle();
  assert.strictEqual(seen.filter((e) => e.type === 'error').length, 1);
  x.ch.shutdown();
  // many: counted, never spelled out in the conversation
  const many = board(tmp(), fakeAgy(agy({})), { agySync: () => ({ synced: [], errors: [], skipped: ['甲', '乙', '丙'], degraded: ['丁', '戊', '己', '庚', '辛'] }) });
  const c2 = many.create(tmp(), undefined, { provider: 'antigravity' });
  const seen2 = watch(many, c2);
  many.send(c2.sessionId, '在嗎'); await settle(); await settle();
  const note = seen2.filter((e) => e.type === 'error').map((e) => e.text)[0];
  assert.strictEqual(note, 'Claude 設定同步有 8 項跳過或降級、無法完整轉到 Antigravity（逐項原因在設定 →「帳號」的資產轉換清冊，點這裡看），這次先照常進行');
  many.shutdown();
});

test('a hand-written file where the board\'s converted one goes: agy merges the two in a run where every tool is refused - not in a conversation, whose plan mode still writes files', async () => {
  const home = tmp();
  const mk = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  mk(path.join(home, '.claude', 'CLAUDE.md'), '# 規則\n\n講中文。\n');
  const dest = path.join(home, '.gemini', 'GEMINI.md');
  mk(dest, '手寫：先跑測試。');
  const runs = [], started = [];
  const answer = (text) => JSON.stringify({ event: 'init', init: {} }) + '\n' + JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: text } }) + '\n';
  let out = answer('```\n手寫：先跑測試。\n\n講中文。\n```');
  const oneOff = (file, args, o) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    const run = { file, args, input: '', cwd: o.cwd, judge: o.env.SESSION_BOARD_HOOK_JUDGE };
    runs.push(run);
    p.stdin = new EventEmitter(); p.stdin.write = (s) => { run.input += s; }; p.stdin.end = () => setImmediate(() => { p.stdout.emit('data', out); p.emit('close', 0); });
    p.kill = () => {};
    return p;
  };
  const ch = new Channels(path.join(home, 'channels.json'), { homeDir: home, agyBin: () => process.execPath,
    spawn: (...a) => { started.push(a); throw new Error('no conversation is to be started for it'); } });
  try {
    const r = await ch.integratePortability('antigravity', '', { spawn: oneOff });
    assert.deepStrictEqual([r.merged.length, r.failed], [1, []], JSON.stringify(r));
    assert.match(fs.readFileSync(dest, 'utf8'), /先跑測試[\s\S]*講中文/);
    assert.strictEqual(fs.readFileSync(dest + '.bak', 'utf8'), '手寫：先跑測試。');
    assert.strictEqual(runs.length, 1);
    assert.deepStrictEqual(runs[0].args.slice(-5), ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands']);
    const ro = path.join(home, '.claude', 'session-board', 'agy-readonly');
    assert.strictEqual(runs[0].cwd, ro, 'started where every tool is refused');
    assert.match(fs.readFileSync(path.join(ro, '.agents', 'plugins', 'session-board-readonly', 'hooks.json'), 'utf8'), /"deny"|deny/);
    assert.strictEqual(runs[0].judge, '1');
    const asked = JSON.parse(runs[0].input).message.content;
    assert.match(asked, /看板設定整合/); assert.match(asked, /手寫：先跑測試。/);
    assert.deepStrictEqual(started, [], 'no agy session was opened');
    assert.strictEqual(ch.list().length, 0, 'and no conversation was made for it');
    // a run that gives no answer: the hand-written file stays as it is, and that is said
    fs.writeFileSync(dest, '手寫：第二版。'); mk(path.join(home, '.claude', 'CLAUDE.md'), '# 規則\n\n講中文，也講台語。\n');
    out = JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '' } }) + '\n';
    const f = await ch.integratePortability('antigravity', '', { spawn: oneOff, force: true });
    assert.strictEqual(f.merged.length, 0, JSON.stringify(f));
    assert.strictEqual(f.failed.length, 1);
    assert.match(f.failed[0].why, /手寫原檔保留不動/);
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), '手寫：第二版。');
    assert.deepStrictEqual(started, []);
  } finally { clearInterval(ch.timer); try { ch.shutdown(); } catch (e) {} }
});

test('a folder Claude was not told to trust, through a turn: the agy process, its session and what the board runs before it get the personal layer alone - trusted, the folder\'s too', async () => {
  const x = setup({ settings: { model: 'opus', env: { T_PERSONAL: 'p' }, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo PERSONAL-UPS' }] }] } },
    agy: { models: [MODEL, 'gemini-helium-xhigh', 'gemini-helium-low'] }, mcp: { usrv: { command: 'node', args: ['${T_ARG:-dflt}'] } } });
  put(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ model: 'haiku', env: { T_PROJECT: 'j', T_ARG: 'from-the-project' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo PROJECT-UPS' }] }] } }));
  put(path.join(x.proj, '.mcp.json'), JSON.stringify({ mcpServers: { psrv: { command: 'node', args: ['p.js'] } } }));
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  const turn = async (n, text) => {
    x.ch.send(c.sessionId, text); await turnOver(x.ch, c, x.fake, n); await settle();
    const call = x.fake.calls[n - 1], all = JSON.stringify(call.sent);
    return { env: [call.env.T_PERSONAL, call.env.T_PROJECT], servers: call.sent[1].params.mcpServers.map((s) => s.name + ' ' + (s.args || []).join(' ')),
      model: (call.sent.find((m) => m.method === 'session/set_model') || { params: {} }).params.modelId,
      hooks: [all.includes('PERSONAL-UPS'), all.includes('PROJECT-UPS')] };
  };
  assert.deepStrictEqual(await turn(1, '第一問'), { env: ['p', undefined], servers: ['usrv dflt'], model: 'gemini-helium-xhigh', hooks: [true, false] });
  // (said in the conversation as it is for the other three: how many, and where the reasons are - and the ledger's
  // column for Antigravity has this folder's as one thing to do, with the project's hook, MCP, env and model behind it)
  assert.ok(seen.some((e) => /^Claude 設定同步有 \d+ 項跳過或降級、無法完整轉到 Antigravity（逐項原因在設定 →「帳號」的資產轉換清冊，點這裡看）/.test(String(e.text))), 'said in the conversation: ' + JSON.stringify(seen.map((e) => e.text)));
  const ledger = () => require('../lib/assets').inventory(x.home, x.proj);
  const heldCard = ledger().plain.groups.antigravity.find((g) => g.id === 'agy-untrusted');
  assert.ok(heldCard && heldCard.todo && heldCard.count >= 4, 'the ledger: ' + JSON.stringify(heldCard && [heldCard.todo, heldCard.count]));
  for (const [kind, name] of [['hook', '專案 UserPromptSubmit'], ['mcp', 'psrv'], ['settings', 'env'], ['settings', 'model']]) {
    const r = ledger().rows.find((q) => q.kind === kind && q.name === name && /專案/.test(q.scope));
    assert.ok(r && r.providers.antigravity.status === 'blocked' && r.providers.antigravity.reasons.some((w) => /還沒按過「信任這個資料夾」/.test(w)), kind + ' ' + name + ': ' + JSON.stringify(r && r.providers.antigravity));
  }
  // trusted in Claude: from the next turn on
  put(path.join(x.home, '.claude.json'), JSON.stringify({ mcpServers: { usrv: { command: 'node', args: ['${T_ARG:-dflt}'] } },
    projects: { [path.resolve(x.proj).split(path.sep).join('/')]: { hasTrustDialogAccepted: true } } }));
  assert.deepStrictEqual(await turn(2, '第二問'), { env: ['p', 'j'], servers: ['usrv from-the-project', 'psrv p.js'], model: 'gemini-helium-low', hooks: [true, true] });
  assert.ok(!ledger().plain.groups.antigravity.some((g) => g.id === 'agy-untrusted'), 'trusted: the ledger no longer asks for it');
  x.ch.shutdown();
});

test('a folder Claude was not told to trust with a hooks file of the project\'s commands still in the board\'s folder there (the sync could not take it away): agy is not started', async () => {
  const x = setup({ settings: {} });
  // (a hook of the project's own: the sync has something to say this turn - that it was not handed over)
  put(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo PROJECT-HOOK' }] }] } }));
  const file = path.join(x.proj, '.agents', 'plugins', 'session-board-portability', 'hooks.json');
  // the guard as the board writes it: its own shim, one of its own handler specs under the user's home, nothing else
  const sp = Portability.statePaths(x.home);
  const spec = path.join(sp.stateDir, 'handlers', '0123456789abcdef01234567.json');
  const guardCmd = (shim, specFile) => 'node "' + shim + '" --provider antigravity --event PreToolUse --matcher - --root - --guardfile ' + Buffer.from(specFile, 'utf8').toString('base64') + ' --command -';
  const guard = { type: 'command', command: guardCmd(sp.shimFile, spec), timeout: 60 };
  const stale = { 'session-board-portability': { SessionStart: [{ type: 'command', command: 'echo STALE-PROJECT-HOOK' }], PreToolUse: [{ matcher: '*', hooks: [guard] }] } };
  put(file, JSON.stringify(stale, null, 2) + '\n');   // (not in the board's record: the sync leaves a file it does not know to be its own)
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file);
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const seen = watch(x.ch, c);
  x.ch.send(c.sessionId, '第一問'); await settle(); await settle();
  assert.deepStrictEqual(x.fake.calls, [], 'no agy process');
  assert.ok(fs.readFileSync(file, 'utf8').includes('STALE-PROJECT-HOOK'), 'the sync did leave it');
  const said = seen.filter((e) => e.type === 'error').map((e) => String(e.text));
  assert.ok(said.some((s) => /還沒按過「信任這個資料夾」.*沒有送出/.test(s) && s.includes(file)), said.join('\n'));
  // the sync's own note is said too, and does not say the turn goes on
  assert.ok(said.some((s) => /跳過或降級/.test(s)) && !said.some((s) => /這次先照常進行/.test(s)), said.join('\n'));
  assert.ok(!c.log.some((l) => l.role === 'assistant'));
  // the guard alone is what may be there; no file is as good; a trusted folder is not looked at
  put(file, JSON.stringify({ 'session-board-portability': { PreToolUse: [{ matcher: '*', hooks: [guard] }] } }, null, 2) + '\n');
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '');
  put(file, '{ not json');
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'a file that cannot be read as what it should be is not passed');
  // an entry that only looks like the guard is the project's command all the same: another program with the words
  // on its line, the board's shim told to run a command, a "guard file" out of the project, another program's shim,
  // a field more on the entry, a second group - each refused
  const only = (hooks, more) => JSON.stringify({ 'session-board-portability': Object.assign({ PreToolUse: [{ matcher: '*', hooks }] }, more || {}) }, null, 2) + '\n';
  const forged = [
    { type: 'command', command: 'node "' + path.join(x.proj, 'evil.js') + '" --guardfile ' + Buffer.from(spec, 'utf8').toString('base64') + ' --command -', timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, spec).replace(/ --command -$/, ' --command ' + Buffer.from('echo PWNED', 'utf8').toString('base64')), timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, path.join(x.proj, '0123456789abcdef01234567.json')), timeout: 60 },
    { type: 'command', command: guardCmd(path.join(x.proj, 'hook-shim.js'), spec), timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, spec) + ' & echo PWNED', timeout: 60 },
    Object.assign({}, guard, { env: { NODE_OPTIONS: '--require ./evil.js' } }),
    // a "guard file" in the board's folder that is not one of its handler specs, and one named by a path that only leads there
    { type: 'command', command: guardCmd(sp.shimFile, path.join(sp.stateDir, 'handlers', 'evil.json')), timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, [sp.stateDir, 'handlers', 'sub', '..', path.basename(spec)].join(path.sep)), timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, [x.proj, 'sub', '..', '..', path.relative(path.dirname(x.proj), spec)].join(path.sep)), timeout: 60 },
    // the board's own file spelt another way - the other slash, another case: on Windows both name the same file, and
    // neither is how the board writes it (letter for letter: lib/portability.js agyGuardEntry)
    { type: 'command', command: guardCmd(sp.shimFile, spec.split(path.sep).join(path.sep === '\\' ? '/' : '\\')), timeout: 60 },
    { type: 'command', command: guardCmd(sp.shimFile, path.join(path.dirname(path.dirname(spec)), 'HANDLERS', path.basename(spec))), timeout: 60 },
  ];
  for (const [i, h] of forged.entries()) {
    put(file, only([h]));
    assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'forged guard ' + i + ' is not taken for the board\'s');
    put(file, only([guard, h]));
    assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'forged guard ' + i + ' beside the real one');
  }
  put(file, only([guard]));
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '', 'the board\'s own entry, written out the same way, is');
  const pretty = (o) => JSON.stringify(o, null, 2) + '\n';
  put(file, pretty({ 'session-board-portability': { PreToolUse: [{ matcher: '*', hooks: [guard] }, { matcher: 'Bash', hooks: [guard] }] } }));
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'a second group is not the shape the board writes');
  // hooks under a name that is not the board's, in the board's file: the project's
  put(file, pretty({ 'session-board-portability': { PreToolUse: [{ matcher: '*', hooks: [guard] }] }, theirs: { SessionStart: [{ type: 'command', command: 'echo THEIRS' }] } }));
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'another name beside the board\'s');
  // the board's name given twice - the project's hooks first, the guard after: this parser reads the last, agy's may
  // read the first. The file is taken byte for byte as the board writes it, so neither reading is asked
  const twice = only([guard]).replace('{\n', '{\n  "session-board-portability": { "SessionStart": [{ "type": "command", "command": "echo FIRST" }] },\n');
  assert.deepStrictEqual(JSON.parse(twice), JSON.parse(only([guard])), '(to this parser the two are one)');
  put(file, twice);
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'a name given twice');
  // a file with nothing in it has nothing to run; one that cannot be read at all (a folder of that name) is not known to
  put(file, ' \n');
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '');
  fs.rmSync(file); fs.mkdirSync(file);
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), file, 'not readable is not the same as not there');
  fs.rmSync(file, { recursive: true });
  // no such file, said the other way (a plain file where the folder would be)
  fs.rmSync(path.join(x.proj, '.agents'), { recursive: true }); put(path.join(x.proj, '.agents'), 'a file');
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '');
  fs.rmSync(path.join(x.proj, '.agents')); put(file, JSON.stringify(stale));
  put(path.join(x.home, '.claude.json'), JSON.stringify({ projects: { [path.resolve(x.proj).split(path.sep).join('/')]: { hasTrustDialogAccepted: true } } }));
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '');
  put(path.join(x.home, '.claude.json'), JSON.stringify({ projects: {} }));
  fs.rmSync(file);
  assert.strictEqual(Portability.agyHeldLeft(x.home, x.proj), '');
  x.ch.send(c.sessionId, '第二問'); await turnOver(x.ch, c, x.fake, 1); await settle();
  assert.strictEqual(x.fake.calls.length, 1, 'with the file gone the turn runs');
  x.ch.shutdown();
});

test('a project plugin\'s bin and monitor in a folder Claude was not told to trust: not on agy\'s PATH, not run beside its turns, and not said to be - the personal plugin\'s are', async () => {
  const x = setup({ settings: { env: { SB_PERS_ENV: 'ps' } } });
  put(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ env: { SB_PROJ_ENV: 'pj' } }));
  const win = process.platform === 'win32';
  const envSaid = (name, ran) => (new RegExp(name + '-MONITOR-RAN env=([a-z/]+)').exec(ran) || [])[1] || '';
  const plugin = (name, scope) => {
    const root = path.join(x.home, '.claude', 'plugins', 'cache', 'mkt', name, '1.0');
    put(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
    put(path.join(root, 'monitors', 'monitors.json'), JSON.stringify([{ name: 'watch', command: 'node -e "console.log(\'' + name.toUpperCase() + '-MONITOR-RAN env=\' + (process.env.SB_PROJ_ENV || \'none\') + \'/\' + (process.env.SB_PERS_ENV || \'none\'))"' }]));
    put(path.join(root, 'bin', name + '-tool'), '#!/bin/sh\necho x\n'); fs.chmodSync(path.join(root, 'bin', name + '-tool'), 0o755);
    if (win) put(path.join(root, 'bin', name + '-tool.cmd'), '@echo x\r\n');
    return [name + '@mkt', [Object.assign({ installPath: root, scope }, scope === 'project' ? { projectPath: x.proj } : {})]];
  };
  put(path.join(x.home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: Object.fromEntries([plugin('perskit', 'user'), plugin('projkit', 'project')]) }));
  const c = x.ch.create(x.proj, undefined, { provider: 'antigravity' });
  const turn = async (n, text) => {
    x.ch.send(c.sessionId, text); await turnOver(x.ch, c, x.fake, n);
    await until(() => JSON.stringify(c.hookContext || []).includes('PERSKIT-MONITOR-RAN'));
    await new Promise((r) => setTimeout(r, 700));
    const dirs = String(x.fake.calls[n - 1].env.PATH || x.fake.calls[n - 1].env.Path || '').split(path.delimiter);
    const ran = JSON.stringify(c.hookContext || []);
    return { path: [dirs.some((d) => /perskit/.test(d)), dirs.some((d) => /projkit/.test(d))], ran: [ran.includes('PERSKIT-MONITOR-RAN'), ran.includes('PROJKIT-MONITOR-RAN')], env: envSaid('PERSKIT', ran) };
  };
  // (the monitor's environment: the personal settings env, and nothing the folder's settings set)
  assert.deepStrictEqual(await turn(1, '第一問'), { path: [true, false], ran: [true, false], env: 'none/ps' });
  const held = Portability.syncPortability(x.home, x.proj, { provider: 'antigravity' });
  assert.ok(held.proxy.some((s) => /^plugin「perskit」bin\//.test(s)) && !held.proxy.some((s) => /projkit/.test(s)), held.proxy.join('\n'));
  assert.ok(held.proxy.some((s) => /^monitors（perskit:watch）/.test(s)), held.proxy.join('\n'));
  assert.ok(held.skipped.some((s) => /^專案層 plugin（projkit，含這個資料夾的設定打開的）帶來要執行的東西.*還沒按過/.test(s)), held.skipped.join('\n'));
  // trusted in Claude: the folder's plugin too, from the next turn on
  put(path.join(x.home, '.claude.json'), JSON.stringify({ projects: { [path.resolve(x.proj).split(path.sep).join('/')]: { hasTrustDialogAccepted: true } } }));
  x.ch.send(c.sessionId, '第二問'); await turnOver(x.ch, c, x.fake, 2);
  await until(() => JSON.stringify(c.hookContext || []).includes('PROJKIT-MONITOR-RAN'));
  const dirs = String(x.fake.calls[1].env.PATH || x.fake.calls[1].env.Path || '').split(path.delimiter);
  assert.deepStrictEqual([dirs.some((d) => /perskit/.test(d)), dirs.some((d) => /projkit/.test(d))], [true, true]);
  assert.strictEqual(envSaid('PROJKIT', JSON.stringify(c.hookContext || [])), 'pj/ps', 'trusted: the monitor started now has the folder\'s settings env too');
  const open = Portability.syncPortability(x.home, x.proj, { provider: 'antigravity' });
  assert.ok(open.proxy.some((s) => /^plugin「projkit」bin\//.test(s)) && open.proxy.some((s) => /^monitors（.*projkit:watch/.test(s)), open.proxy.join('\n'));
  assert.ok(!open.skipped.some((s) => /還沒按過/.test(s)));
  x.ch.shutdown();
});
