'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/gemini.test.js
// Gemini conversations (2026-12-18, the fourth provider): the adapter's ACP
// params, authorization card and session/update normalization (2026-12-21),
// the old stream-json normalization it replaces, and whole turns through
// Channels with a fake Gemini ACP agent (tests/_fake.js fakeGeminiRpc: the
// old stream-json script shape, translated onto initialize ->
// session/new|load -> session/prompt, session/update notifications and
// session/request_permission cards). No real CLI runs here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { linkOrSkip } = require('./_link');
const { said, fakeGeminiRpc, lines, noSync } = require('./_fake');
const Gemini = require('../lib/gemini');
const Portability = require('../lib/portability');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-gemini-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('own authorization: ordinary turns set no mode, board-owned ones do (2026-12-21)', () => {
  for (const m of ['plan', 'dontAsk', 'default', 'acceptEdits', 'auto', 'bypassPermissions', '', 'whatever']) {
    assert.ok(!Gemini.argsFor({ mode: m }).includes('--approval-mode'), m + ': no approval flag on argv');
    assert.strictEqual(Gemini.modeFor(m), null, m + ': and no session/set_mode - Gemini settings decide');
  }
  assert.strictEqual(Gemini.approvalFor, undefined, 'the board mapping is gone, not renamed');
  assert.strictEqual(Gemini.modeFor('read-only'), 'plan', 'integration conversation stays read-only');
  assert.strictEqual(Gemini.modeFor('full'), 'yolo', 'verify / opted-in bypass runs full');
  assert.deepStrictEqual(Gemini.setModeParams({ sessionId: 'gm-1', access: 'read-only' }), { sessionId: 'gm-1', modeId: 'plan' });
  assert.strictEqual(Gemini.setModeParams({ sessionId: 'gm-1', access: '' }), null, 'an ordinary turn sends no set_mode at all');
});

test('args and ACP params: --acp, skip-trust, model checked, session/prompt in params never argv', () => {
  assert.deepStrictEqual(Gemini.argsFor({}), ['--acp', '--skip-trust']);
  assert.ok(!Gemini.argsFor({ sessionId: 'abc-123', access: 'full' }).some((a) => /resume|approval|yolo/.test(a)),
    'resume and mode travel in JSON-RPC params, not argv');
  assert.ok(!Gemini.argsFor({ model: 'gemini-2.5-pro; rm' }).includes('-m'), 'a model name is checked before argv');
  assert.deepStrictEqual(Gemini.argsFor({ model: 'gemini-2.5-pro' }), ['--acp', '--skip-trust', '-m', 'gemini-2.5-pro']);
  assert.deepStrictEqual(Gemini.initializeParams(), {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'session-board', title: 'Session Board', version: '1' },
  }, 'no board fs/terminal offered: Gemini uses its own tools under its own modes');
  assert.deepStrictEqual(Gemini.sessionParams({ cwd: '/proj' }), { cwd: '/proj', mcpServers: [] }, 'session/new');
  assert.deepStrictEqual(Gemini.sessionParams({ cwd: '/proj', sessionId: 'gm-1' }),
    { cwd: '/proj', mcpServers: [], sessionId: 'gm-1' }, 'session/load: the id came back, so load is the method');
  assert.ok(!('sessionId' in Gemini.sessionParams({ cwd: '/proj', sessionId: '--yolo' })),
    'a stored id that fails the check falls back to a new session, never sent as-is');
  assert.deepStrictEqual(Gemini.promptParams({ sessionId: 'gm-1', text: '問' }),
    { sessionId: 'gm-1', prompt: [{ type: 'text', text: '問' }] });
  assert.deepStrictEqual(Gemini.promptParams({ sessionId: 'gm-1', text: '看圖', images: [{ data: 'iVBORw==', mimeType: 'image/png' }, { data: '', mimeType: 'image/png' }, null] }),
    { sessionId: 'gm-1', prompt: [{ type: 'text', text: '看圖' }, { type: 'image', data: 'iVBORw==', mimeType: 'image/png' }] },
    'pictures ride as ACP image blocks (2026-12-21), never a path');
  assert.deepStrictEqual(Gemini.cancelParams({ sessionId: 'gm-1' }), { sessionId: 'gm-1' });
  assert.match(Gemini.INSTALL_HINT, /npm install -g @google\/gemini-cli/);
  assert.match(Gemini.INSTALL_HINT, /Code Assist/);
  assert.ok(!/免費版也可以|免費使用/.test(Gemini.INSTALL_HINT), 'the free personal account left Gemini CLI');
  assert.ok(!Gemini.INSTALL_HINT.endsWith('。'), 'the hint takes the next sentence joined onto it');
});

test('normalize: init, delta text joined, tool use+result joined, result usage summed over models', () => {
  const pending = new Map();
  assert.deepStrictEqual(Gemini.normalize({ type: 'init', session_id: 'gm-1', model: 'gemini-2.5-pro' }, pending),
    [{ type: 'session', sessionId: 'gm-1', model: 'gemini-2.5-pro' }, { type: 'thinking' }]);
  assert.deepStrictEqual(Gemini.normalize({ type: 'message', role: 'user', content: '問' }, pending), [], 'the user echo is not a reply');
  assert.deepStrictEqual(Gemini.normalize({ type: 'message', role: 'assistant', content: '第', delta: true }, pending), []);
  assert.deepStrictEqual(Gemini.normalize({ type: 'message', role: 'assistant', content: '一答', delta: true }, pending), []);
  // the deltas flush whole before the tool line, in order
  assert.deepStrictEqual(Gemini.normalize({ type: 'tool_use', tool_name: 'read_file', tool_id: 't1', parameters: { file_path: 'a.js' } }, pending),
    [{ type: 'assistant', text: '第一答' },
     { type: 'tool-start', useId: 't1', tool: 'Read', rawTool: 'read_file', toolInput: { file_path: 'a.js' },
       text: 'a.js', detail: '' }],
    'text first, then the running step, as Claude\'s order is (2026-12-22)');
  assert.deepStrictEqual(Gemini.normalize({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'code' }, pending),
    [{ type: 'tool', useId: 't1', tool: 'Read', rawTool: 'read_file', toolInput: { file_path: 'a.js' }, toolFailed: false, text: 'a.js', detail: 'code' }]);
  const done = Gemini.normalize({ type: 'result', status: 'success', stats: { models: {
    'gemini-2.5-pro': { tokens: { prompt: 100, candidates: 20, total: 125, cached: 10, thoughts: 5 } },
    'gemini-2.5-flash': { tokens: { prompt: 10, candidates: 2, total: 12, cached: 0, thoughts: 0 } },
  } } }, pending);
  assert.deepStrictEqual(done, [{ type: 'result', isError: false, text: '', sessionId: undefined,
    usage: { input: 110, cached: 10, output: 22, thoughts: 5, total: 137 }, quotaExhausted: false }]);
  // no stats reported: usage unknown (null), never invented zeros
  assert.strictEqual(Gemini.normalize({ type: 'result', status: 'success' }, new Map())[0].usage, null);
  // a whole message repeating its deltas is said once; unknown events are shown
  const p2 = new Map();
  Gemini.normalize({ type: 'message', role: 'assistant', content: '好了', delta: true }, p2);
  assert.deepStrictEqual(Gemini.normalize({ type: 'message', role: 'assistant', content: '好了' }, p2),
    [{ type: 'assistant', text: '好了' }]);
  assert.strictEqual(Gemini.normalize({ type: 'something_new', message: 'hi' }, new Map())[0].tool, 'something_new');
  assert.deepStrictEqual(Gemini.normalize(null, new Map()), []);
  // a tool that never reports back is still drawn at the result
  const p3 = new Map();
  Gemini.normalize({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't9', parameters: { command: 'ls' } }, p3);
  const tail = Gemini.normalize({ type: 'result', status: 'success' }, p3);
  assert.deepStrictEqual(tail[0], { type: 'tool', useId: 't9', tool: 'Bash', text: 'ls', detail: '' });
  // a warning is a line, not the turn failing
  assert.strictEqual(Gemini.normalize({ type: 'error', severity: 'warning', message: 'slow' }, new Map())[0].tool, 'Gemini 警告');
});

test('quota errors are told from ordinary failures and short throttles', () => {
  for (const t of ['429 RESOURCE_EXHAUSTED: quota exceeded', 'IneligibleTierError: this account cannot use Gemini CLI',
    'Error 429: Quota exceeded for quota metric', 'You exceeded your current quota', '額度用完了']) {
    assert.strictEqual(Gemini.isQuotaError(t), true, t);
  }
  for (const t of ['429 too many requests', 'Rate limit reached, retry in 30s', 'context length exceeded', 'tool failed', '']) {
    assert.strictEqual(Gemini.isQuotaError(t), false, t + ': a bare throttle does not cry relay');
  }
  const failed = Gemini.normalize({ type: 'result', status: 'error', error: { message: '429 RESOURCE_EXHAUSTED' } }, new Map());
  assert.deepStrictEqual([failed[0].isError, failed[0].quotaExhausted], [true, true]);
});

test('ACP authorization card: scopes only as offered, decision never wider than the card (2026-12-21)', () => {
  const params = {
    sessionId: 'gm-1',
    options: [
      { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow always' },
      { optionId: 'proceed_always_and_save', kind: 'allow_always', name: 'Allow always and save' },
      { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' },
    ],
    toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'rm -rf build' } },
  };
  const card = Gemini.approvalCard(params);
  assert.strictEqual(card.tool, 'Bash');
  assert.match(card.text, /rm -rf build/, 'the command itself is on the card');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once', 'session', 'rule']);
  assert.strictEqual(card.scopes[0].label, '是'); assert.strictEqual(card.scopes[2].label, '是，之後不要再問：同類動作（寫入 Gemini 設定）', 'rule says it persists, on the button');
  const sel = (optionId) => ({ outcome: { outcome: 'selected', optionId } });
  assert.deepStrictEqual(Gemini.approvalDecision(params, 'once'), sel('proceed_once'));
  assert.deepStrictEqual(Gemini.approvalDecision(params, 'session'), sel('proceed_always'),
    'session is the allow_always that does not save');
  assert.deepStrictEqual(Gemini.approvalDecision(params, 'rule'), sel('proceed_always_and_save'));
  assert.deepStrictEqual(Gemini.approvalDecision(params, 'deny'), sel('cancel'), 'deny picks the reject option offered');

  // only once offered: no session/rule on the card, and asking for them
  // falls back to once - never wider than what was shown
  const onceOnly = { options: [{ optionId: 'proceed_once', kind: 'allow_once', name: 'x' }],
    toolCall: { title: 'Edit', kind: 'edit', rawInput: { file_path: 'a.js' },
      content: [{ type: 'diff', path: 'a.js', oldText: 'a\nb', newText: 'a\nb\nc' }] } };
  const card2 = Gemini.approvalCard(onceOnly);
  assert.deepStrictEqual(card2.scopes.map((s) => s.id), ['once']);
  assert.match(card2.text, /a\.js（\+3 −2 行）/, 'the diff size is on the card');
  assert.deepStrictEqual(Gemini.approvalDecision(onceOnly, 'rule'), sel('proceed_once'));
  assert.deepStrictEqual(Gemini.approvalDecision(onceOnly, 'whatever'), sel('proceed_once'));
  assert.deepStrictEqual(Gemini.approvalDecision(onceOnly, 'deny'), { outcome: { outcome: 'cancelled' } },
    'no reject option offered: cancelled, not an invented optionId');

  // no once offered: a programmatic once (auto-approve) must not widen into
  // the session allow the user never saw - cancelled instead
  const alwaysOnly = { options: [{ optionId: 'proceed_always', kind: 'allow_always', name: 'x' },
    { optionId: 'reject_always', kind: 'reject_always', name: 'y' }], toolCall: { title: 'Fetch', kind: 'fetch' } };
  assert.deepStrictEqual(Gemini.approvalCard(alwaysOnly).scopes.map((s) => s.id), ['session']);
  assert.deepStrictEqual(Gemini.approvalDecision(alwaysOnly, 'once'), { outcome: { outcome: 'cancelled' } });
  assert.deepStrictEqual(Gemini.approvalDecision(alwaysOnly, 'deny'), { outcome: { outcome: 'cancelled' } },
    'deny never selects reject_always: that refuses more than this step');
  // a long command is capped and the cap said; an opaque input is shown raw
  // an unknown allow_always id is not guessed into a this-conversation scope
  const unknownAlways = { options: [{ optionId: 'proceed_once', kind: 'allow_once', name: 'x' },
    { optionId: 'allow_always_and_save_everywhere', kind: 'allow_always', name: 'y' }], toolCall: { kind: 'execute', rawInput: { command: 'ls' } } };
  assert.deepStrictEqual(Gemini.approvalCard(unknownAlways).scopes.map((s) => s.id), ['once'],
    'only proceed_always is the session scope (red-blue 2026-12-22)');
  assert.deepStrictEqual(Gemini.approvalDecision(unknownAlways, 'session'), sel('proceed_once'));
  const long = Gemini.approvalCard({ options: [], toolCall: { kind: 'execute', rawInput: { command: 'x'.repeat(3000) } } });
  assert.match(long.text, /指令太長，後面省略了 1000 個字/);
  assert.deepStrictEqual(long.scopes, [], 'no options, no scopes invented');
  assert.match(Gemini.approvalCard({ options: [], toolCall: { kind: 'other', rawInput: { odd: 1 } } }).text, /\{"odd":1\}/);
  assert.strictEqual(Gemini.approvalCard(null).text, 'Gemini 想做一個動作');
});

test('normalizeAcp: chunks joined, tool joined to its update, usage and plan recorded (2026-12-21)', () => {
  const pending = new Map();
  const up = (update) => Gemini.normalizeAcp(update, pending);
  assert.deepStrictEqual(up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } }), [{ type: 'thinking' }]);
  assert.deepStrictEqual(up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '再想' } }), [],
    'one thinking sign per stretch, not per chunk');
  assert.deepStrictEqual(up({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '問' } }), [],
    'the user echo (and session/load replay) is not a reply');
  assert.deepStrictEqual(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '第' } }), []);
  assert.deepStrictEqual(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '一答' } }), []);
  // the chunks flush whole before the tool line, in order
  assert.deepStrictEqual(up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read',
    status: 'pending', rawInput: { file_path: 'a.js' }, locations: [{ path: 'a.js' }] }),
    [{ type: 'assistant', text: '第一答' },
     { type: 'tool-start', useId: 't1', tool: 'Read', rawTool: 'Read', toolInput: { file_path: 'a.js' },
       toolFailed: false, text: 'a.js', detail: '' }],
    'text first, then the running step, as Claude\'s order is (2026-12-22)');
  assert.deepStrictEqual(up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' }), []);
  assert.deepStrictEqual(up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'code' } }] }),
    [{ type: 'tool', useId: 't1', tool: 'Read', rawTool: 'Read', toolInput: { file_path: 'a.js' },
      toolFailed: false, text: 'a.js', detail: 'code' }], 'fields the update omits stand from the tool_call');
  // a failed tool with no output says so; an update with no tool_call still draws
  assert.strictEqual(up({ sessionUpdate: 'tool_call_update', toolCallId: 't2', title: 'Run', kind: 'execute',
    status: 'failed', rawInput: { command: 'false' } })[0].detail, '失敗');
  // usage_update is context fill, its own fact - not a token bill
  assert.deepStrictEqual(up({ sessionUpdate: 'usage_update', used: 1234, size: 1000000 }),
    [{ type: 'usage-update', used: 1234, size: 1000000 }]);
  assert.deepStrictEqual(up({ sessionUpdate: 'usage_update' }), [], 'unreported usage stays unknown');
  assert.deepStrictEqual(up({ sessionUpdate: 'usage_update', used: 5, size: 100, cost: { amount: -1, currency: 'USD' } }),
    [{ type: 'usage-update', used: 5, size: 100 }], 'a negative amount is not a cost (red-blue 2026-12-22)');
  // plan, bookkeeping, unknown kinds, whole-params unwrap, garbage
  const plan = up({ sessionUpdate: 'plan', entries: [
    { content: '看程式', status: 'completed', priority: 'high' }, { content: '改它', status: 'in_progress' }] });
  assert.deepStrictEqual([plan[0].tool, plan[0].text], ['計畫', '✓ 看程式\n… 改它']);
  for (const k of ['available_commands_update', 'current_mode_update', 'config_option_update', 'session_info_update']) {
    assert.deepStrictEqual(up({ sessionUpdate: k }), [], k + ': bookkeeping, not noise');
  }
  assert.strictEqual(up({ sessionUpdate: 'something_new', title: 'hi' })[0].tool, 'something_new',
    'unknown updates are shown, not swallowed');
  assert.deepStrictEqual(Gemini.normalizeAcp({ sessionId: 'gm-1', update: { sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '尾' } } }, pending), [], 'the whole notification params unwrap too');
  assert.deepStrictEqual(Gemini.normalizeAcp(null, pending), []);
  // turn end: accumulated text and a tool that never reported back are kept
  assert.deepStrictEqual(up({ sessionUpdate: 'tool_call', toolCallId: 't9', title: 'Run', kind: 'execute',
    status: 'pending', rawInput: { command: 'ls' } }).map((x) => x.type), ['assistant', 'tool-start'],
    'text before the tool flushes at the tool_call, not merged with what follows');
  const tail = Gemini.flushPending(pending);
  assert.deepStrictEqual(tail.map((x) => [x.type, x.text]), [['tool', 'ls']],
    'flushPending serves ACP pending too, internal marks not drawn as tools');
  assert.strictEqual(pending.size, 0);
});

test('findGemini: PATH search, .cmd on Windows, missing is empty', () => {
  const d = tmp(), home = tmp();
  fs.writeFileSync(path.join(d, 'gemini'), '#!/bin/sh\n'); fs.chmodSync(path.join(d, 'gemini'), 0o755);
  if (process.platform !== 'win32') {
    assert.strictEqual(Gemini.findGemini({ PATH: [path.join(d, 'nope'), d].join(':') }, 'linux', home), path.join(d, 'gemini'));
    assert.strictEqual(Gemini.findGemini({ PATH: path.join(d, 'nope') }, 'linux', home), '');
  }
  fs.writeFileSync(path.join(d, 'gemini.cmd'), '@echo off\n');
  assert.strictEqual(Gemini.findGemini({ PATH: d }, 'win32', home), path.join(d, 'gemini.cmd'));
  const plan = Gemini.spawnPlan('C:\\Users\\a b\\npm\\gemini.cmd', ['-p', 'x'], 'win32', {});
  assert.strictEqual(plan.args[3], '""C:\\Users\\a b\\npm\\gemini.cmd" -p x"', 'a space in the path is quoted, no shell');
});

test('syncSkills: the shared ~/.agents/skills copy serves Gemini, unmarked kept', () => {
  const home = tmp();
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\n---\nrun ${CLAUDE_PLUGIN_ROOT}/x.sh');
  const r = Gemini.syncSkills(home);
  assert.deepStrictEqual(r.synced, ['mine']);
  assert.match(fs.readFileSync(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8'), /\.claude\/x\.sh/);
});

// A fake Gemini ACP agent: tests/_fake.js fakeGeminiRpc, playing the given
// stream-json script as session/update notifications.
const fakeGemini = (script) => fakeGeminiRpc(script, 6262);

test('a gemini conversation: first turn makes the session, second resumes it, usage and log kept', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p, n) => {
    if (n === 1) lines(p, [
      { type: 'init', session_id: 'gm-1', model: 'gemini-2.5-pro' },
      { type: 'message', role: 'assistant', content: '第', delta: true },
      { type: 'message', role: 'assistant', content: '一答', delta: true },
      { type: 'result', status: 'success', stats: { models: { m: { tokens: { prompt: 100, candidates: 20, total: 125, cached: 10, thoughts: 5 } } } } },
    ]);
    else lines(p, [
      { type: 'init', session_id: 'gm-1', model: 'gemini-2.5-pro' },
      { type: 'message', role: 'assistant', content: '第二答' },
      { type: 'result', status: 'success', stats: { models: { m: { tokens: { prompt: 160, candidates: 30, total: 195, cached: 40, thoughts: 5 } } } } },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  assert.strictEqual(ch.isEmpty(c), true);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(said(fake.calls[0].input), '第一問', 'the prompt travels in session/prompt params, not argv');
  assert.ok(!fake.calls[0].args.includes('第一問'));
  assert.deepStrictEqual(fake.calls[0].args, ['--acp', '--skip-trust'], 'ACP argv (2026-12-21)');
  assert.deepStrictEqual(fake.calls[0].sent.map((m) => m.method), ['initialize', 'session/new', 'session/prompt'],
    'the ACP handshake, no set_mode on an ordinary turn');
  assert.deepStrictEqual(fake.calls[0].sent[2].params.prompt.map((x) => ({ type: x.type, text: said(x.text) })), [{ type: 'text', text: '第一問' }]);
  assert.strictEqual(fake.calls[0].cwd, d, 'cwd is the project folder (sessions are project-scoped)');
  assert.strictEqual(c.geminiSessionId, 'gm-1', 'the session/new result id is stored');
  assert.ok(c.modelSeen, 'modelSeen recorded from session/new models.currentModelId');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答']]);
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.deepStrictEqual(c.geminiUsage, { input: 100, cached: 10, output: 20, thoughts: 5, total: 125, turns: 1,
    months: { [ym]: { input: 100, cached: 10, output: 20, thoughts: 5, total: 125, turns: 1 } } });
  assert.ok(seen.some((e) => e.type === 'result' && e.geminiUsage && e.geminiUsage.total === 125));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await new Promise((r) => setImmediate(r));
  assert.ok(!fake.calls[1].args.includes('--resume'),
    'no --resume on argv: resuming is session/load with the stored id');
  assert.deepStrictEqual(fake.calls[1].sent.map((m) => m.method), ['initialize', 'session/load', 'session/prompt']);
  assert.strictEqual(fake.calls[1].sent[1].params.sessionId, 'gm-1', 'the stored session id is what loads');
  // replace, never add (stats may be the session total): the month keeps the difference
  assert.strictEqual(c.geminiUsage.total, 195);
  assert.strictEqual(c.geminiUsage.months[ym].total, 195);
  assert.strictEqual(c.geminiUsage.turns, 2);

  assert.strictEqual(await ch.ask(c.sessionId, '摘要呢'), '第二答', 'ask(): one turn, reply as text');

  const ch2 = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', homeDir: d });
  const c2 = ch2.get(c.sessionId);
  assert.strictEqual(c2.provider, 'gemini');
  assert.strictEqual(c2.geminiSessionId, 'gm-1');
  assert.strictEqual(c2.geminiUsage.turns, 3);
  assert.strictEqual(ch2.isEmpty(c2), false);
  ch.shutdown(); ch2.shutdown();
});

test('own authorization in a turn: Claude defaultMode does not gate Gemini; board-owned maps to set_mode (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p) => { lines(p, [{ type: 'result', status: 'success' }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d, defaultMode: () => 'plan' });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  assert.strictEqual(ch.accessFor(c), '');
  assert.strictEqual(Gemini.modeFor(ch.accessFor(c)), null, 'ordinary turn: no set_mode, Gemini settings decide');
  ch.send(c.sessionId, '看一下'); await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[0].args, ['--acp', '--skip-trust'], 'no board approval mode on argv');
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'session/set_mode'), 'ordinary turn: no set_mode sent, Gemini settings decide');
  const inner = ch.create(d, undefined, { provider: 'gemini' }); inner.boardInternal = true;
  assert.strictEqual(Gemini.modeFor(ch.accessFor(inner)), 'plan', 'integration conversation read-only');
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true }); await new Promise((r) => setImmediate(r));   // internal: as the board's ask() sends it
  assert.deepStrictEqual(fake.calls[1].sent.find((m) => m.method === 'session/set_mode').params.modeId, 'plan',
    'board-owned read-only reaches Gemini as session/set_mode plan');
  const verify = ch.create(d, undefined, { provider: 'gemini' }); verify.boardInternal = true; verify.verifyMode = true;
  assert.strictEqual(Gemini.modeFor(ch.accessFor(verify)), 'yolo', 'smoke verification can actually run tools/hooks');
  ch.send(verify.sessionId, '驗證', undefined, '', '', { internal: true }); await new Promise((r) => setImmediate(r));   // internal: as the board's ask() sends it
  assert.deepStrictEqual(fake.calls[2].sent.find((m) => m.method === 'session/set_mode').params.modeId, 'yolo');
  ch.shutdown();
});

test('gemini not installed, queue while busy, stop, and a quota death reaching the board', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const noBin = new Channels(file, { spawn: () => { throw new Error('no'); }, geminiBin: () => '', homeDir: d });
  const c0 = noBin.create(d, undefined, { provider: 'gemini' });
  const r0 = noBin.send(c0.sessionId, 'hi');
  assert.strictEqual(r0.ok, false); assert.match(r0.error, /npm install -g @google\/gemini-cli/);
  noBin.shutdown();

  let release;
  const quotaSeen = [];
  const fake = fakeGemini((p, n) => {
    if (n === 1) { release = () => { lines(p, [{ type: 'init', session_id: 'gm-2' }, { type: 'result', status: 'success' }]); p.emit('exit', 0); }; return; }
    lines(p, [
      { type: 'error', message: '429 RESOURCE_EXHAUSTED: quota exceeded' },
      { type: 'result', status: 'error', error: { message: '429 RESOURCE_EXHAUSTED: quota exceeded' } },
    ]);
    p.emit('exit', 1);
  });
  const ch = new Channels(file, {
    spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d,
    onQuotaExhausted: (conv, text) => quotaSeen.push([conv.provider, text]),
  });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  assert.strictEqual(ch.send(c.sessionId, '一').ok, true);
  await new Promise((r) => setImmediate(r));
  const q = ch.send(c.sessionId, '二');
  assert.strictEqual(q.queued, true, 'while busy: queued by the board, sent as the next turn');
  release();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls.length, 2);
  assert.strictEqual(fake.calls[1].input, '二');
  assert.ok(c.log.some((x) => x.role === 'error' && /RESOURCE_EXHAUSTED/.test(x.text)), 'the quota error is in the log');
  assert.ok(quotaSeen.length >= 1 && quotaSeen[0][0] === 'gemini', 'the board is told the quota ran out');
  assert.strictEqual(ch.status(c), 'idle');

  const fake2 = fakeGemini(() => {});
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'gemini' });
  ch3.send(c3.sessionId, '跑很久');
  await new Promise((r) => setImmediate(r));
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake2.calls.length, 1, 'queued message did not go after stop');
  assert.deepStrictEqual((c3.unsent || []).map((x) => x.text), ['排隊的'], 'told as unsent, not dropped');
  ch.shutdown(); ch3.shutdown();
});

test('a quota death that only reaches stderr still triggers the relay signal; a bare 429 does not', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const quotaSeen = [];
  const fake = fakeGemini((p, n) => {
    p.stderr.emit('data', n === 1 ? 'Error: 429 too many requests\n' : 'IneligibleTierError: not eligible\n');
    p.emit('exit', 1);
  });
  const ch = new Channels(file, {
    spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d,
    onQuotaExhausted: (conv) => quotaSeen.push(conv.provider),
  });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  ch.send(c.sessionId, '一');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(quotaSeen, [], 'a bare 429 on stderr is a throttle, not exhaustion');
  ch.send(c.sessionId, '二');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(quotaSeen, ['gemini']);
  ch.shutdown();
});

test('portability for gemini: GEMINI.md mirrors, agents/commands, hooks merged into settings - only Gemini destinations', () => {
  const home = tmp(), cwd = path.join(home, 'proj');
  fs.mkdirSync(cwd, { recursive: true });
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'CLAUDE.md'), '個人規則');
  mk(path.join(cwd, 'CLAUDE.md'), '專案規則');
  mk(path.join(home, '.claude', 'agents', 'rev.md'), '---\nname: rev\ndescription: 審查\n---\n做審查');
  mk(path.join(home, '.claude', 'commands', 'ship.md'), '---\ndescription: 出貨\n---\n出貨 $ARGUMENTS');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js', timeout: 30 }] }],
    PermissionRequest: [{ hooks: [{ type: 'command', command: 'node x.js' }] }],
  } }));
  mk(path.join(home, '.gemini', 'settings.json'),
    JSON.stringify({ mcpServers: { mine: { command: 'x' } }, hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: 'my-own' }] }] } }, null, 2));
  mk(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { skillsmp: { command: 'npx', args: ['-y', 'skillsmp-mcp-server'] } } }));

  const r = Portability.syncPortability(home, cwd, { provider: 'gemini' });
  assert.deepStrictEqual(r.errors, []);
  assert.match(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), /個人規則/);
  assert.match(fs.readFileSync(path.join(cwd, 'GEMINI.md'), 'utf8'), /專案規則/);
  assert.match(fs.readFileSync(path.join(home, '.gemini', 'agents', 'rev.md'), 'utf8'), /做審查/);
  assert.match(fs.readFileSync(path.join(home, '.gemini', 'commands', 'ship.toml'), 'utf8'), /\{\{args\}\}/);
  // only Gemini destinations: no Codex/Copilot setup written, no project AGENTS.md
  assert.ok(!fs.existsSync(path.join(home, '.codex')), 'a Gemini sync does not write Codex setup');
  assert.ok(!fs.existsSync(path.join(home, '.copilot')), 'nor Copilot setup');
  assert.ok(!fs.existsSync(path.join(cwd, 'AGENTS.md')), 'Gemini does not read AGENTS.md; the mirror is GEMINI.md');
  // hooks merged: the user's settings, MCP and hand hook stay; ours joins them
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.deepStrictEqual(settings.mcpServers.mine, { command: 'x' }, 'hand MCP stays');
  assert.deepStrictEqual(settings.mcpServers.skillsmp, { command: 'npx', args: ['-y', 'skillsmp-mcp-server'], env: {} }, 'Claude MCP converted in (2026-12-18)');
  const before = settings.hooks.BeforeTool;
  assert.strictEqual(before[0].hooks[0].command, 'my-own', 'the hand-written hook stays');
  assert.match(before[1].hooks[0].command, /--provider gemini/);
  assert.strictEqual(before[1].hooks[0].timeout, 30000, 'Claude seconds become Gemini milliseconds');
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'settings.json.bak')), 'the first edit keeps the original beside it');
  assert.ok(r.skipped.some((x) => /Gemini 沒有 PermissionRequest 對應事件（物理限制/.test(x)), 'no counterpart: said, not dropped');
  assert.ok(r.mcp.converted.includes('gemini 個人 skillsmp'), 'MCP converted: named in the unified report');

  // a second sync changes nothing and does not re-report the hooks note
  const r2 = Portability.syncPortability(home, cwd, { provider: 'gemini' });
  assert.deepStrictEqual(r2.synced, []);
  assert.ok(!r2.degraded.some((x) => /hooks 已寫進/.test(x)));

  // hooks off: only our entries come out of settings.json
  Portability.syncPortability(home, cwd, { provider: 'gemini', hooks: false });
  const off = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.deepStrictEqual(off.hooks.BeforeTool.map((g) => g.hooks[0].command), ['my-own']);
  assert.deepStrictEqual(off.mcpServers.mine, { command: 'x' });
  assert.ok(off.mcpServers.skillsmp, 'hooks off does not remove converted MCP');

  // a hand-written GEMINI.md is a conflict for AI integration, never overwritten
  mk(path.join(home, '.gemini', 'GEMINI.md'), '手寫的');
  const r3 = Portability.syncPortability(home, cwd, { provider: 'gemini' });
  assert.ok(r3.conflicts.some((c) => c.dest.endsWith(path.join('.gemini', 'GEMINI.md'))));
  assert.strictEqual(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), '手寫的');

  // a settings.json that does not parse is left exactly as it is, and said
  mk(path.join(home, '.gemini', 'settings.json'), '{broken');
  const r4 = Portability.syncPortability(home, cwd, { provider: 'gemini' });
  assert.strictEqual(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'), '{broken');
  assert.ok(r4.skipped.some((x) => /settings\.json 讀不懂/.test(x)));

  // switching hooks off board-wide strips our entries and keeps the file
  mk(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ theme: 'dark' }));
  Portability.syncPortability(home, cwd, { provider: 'gemini' });
  const rm = Portability.removeGeneratedHooks(home);
  assert.ok(rm.removed.some((x) => x.endsWith(path.join('.gemini', 'settings.json'))));
  const stripped = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.strictEqual(stripped.theme, 'dark');
  assert.ok(!stripped.hooks, 'generated hooks stripped');
  assert.ok(stripped.mcpServers.skillsmp, 'converted MCP is not a hook: stays');
});

test('red-team 2026-12-19: a reply that never completes is kept, and a last line needs no newline', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p, n) => {
    if (n === 1) {   // delta text, then the CLI dies with no result event
      lines(p, [{ type: 'init', session_id: 'gm-3' }, { type: 'message', role: 'assistant', content: '寫到一半', delta: true }]);
      p.emit('exit', 1);
    } else if (n === 2) {   // the result is the last line, with no trailing newline
      p.stdout.emit('data', JSON.stringify({ type: 'message', role: 'assistant', content: '第二答' }) + '\n'
        + JSON.stringify({ type: 'result', status: 'success', stats: { models: { m: { tokens: { prompt: 1, candidates: 2, total: 3 } } } } }));
      p.emit('exit', 0);
    } else {   // stopped mid-reply
      lines(p, [{ type: 'message', role: 'assistant', content: '停之前寫的', delta: true }]);
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  ch.send(c.sessionId, '一');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]),
    [['user', '一'], ['assistant', '寫到一半'], ['error', 'Gemini 這一輪中途結束了（結束碼 1），沒有回報結果。']],
    'the delta text arrived, so it is in the record before the death is');
  ch.send(c.sessionId, '二');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(c.geminiUsage.total, 3, 'a result with no trailing newline still counts');
  ch.send(c.sessionId, '三');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch.stop(c.sessionId), true);
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '停之前寫的'), 'stop keeps what was written');
  ch.shutdown();

  // normalize order: text before an orphan tool_result, and a reused tool id
  const p1 = new Map();
  Gemini.normalize({ type: 'message', role: 'assistant', content: '先說', delta: true }, p1);
  assert.deepStrictEqual(Gemini.normalize({ type: 'tool_result', tool_id: 't', status: 'success', output: 'o' }, p1).map((x) => x.type),
    ['assistant', 'tool']);
  const p2 = new Map();
  Gemini.normalize({ type: 'tool_use', tool_name: 'read_file', tool_id: 't', parameters: { file_path: 'a' } }, p2);
  const again = Gemini.normalize({ type: 'tool_use', tool_name: 'write_file', tool_id: 't', parameters: { file_path: 'b' } }, p2);
  assert.deepStrictEqual(again.map((x) => [x.type, x.tool, x.text]), [['tool', 'Read', 'a'], ['tool-start', 'Write', 'b']],
    'the first tool is drawn, not overwritten; the second starts its own step');
});

test('red-team 2026-12-19: settings.json shapes we do not understand are kept, never written over', (t) => {
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  const setup = (settings) => {
    const home = tmp(), cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }] } }));
    if (settings !== undefined) mk(path.join(home, '.gemini', 'settings.json'), settings);
    return { home, cwd, dest: path.join(home, '.gemini', 'settings.json') };
  };
  // a hooks event that is not a list: kept exactly, ours for it not written, said
  for (const bad of ['"mine"', '{"hooks":[]}', 'null']) {
    const { home, cwd, dest } = setup('{"theme":"dark","hooks":{"BeforeTool":' + bad + '}}');
    const r = Portability.syncPortability(home, cwd, { provider: 'gemini' });
    assert.deepStrictEqual(r.errors, [], bad + ': no throw, no aborted sync');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(dest, 'utf8')).hooks.BeforeTool, JSON.parse(bad), bad + ': the user value stands');
    assert.ok(r.skipped.some((x) => /hooks\.BeforeTool 不是清單形狀/.test(x)), bad + ': said');
  }
  // a BOM is not broken JSON
  {
    const { home, cwd, dest } = setup('\uFEFF{"theme":"dark"}');
    Portability.syncPortability(home, cwd, { provider: 'gemini' });
    const s = JSON.parse(fs.readFileSync(dest, 'utf8'));
    assert.strictEqual(s.theme, 'dark');
    assert.ok(s.hooks.BeforeTool[0].hooks[0].command.includes('--provider gemini'), 'hooks landed past the BOM');
  }
  // a symlinked settings file is written through, the link stands
  const { home: lh, cwd: lc, dest: ld } = setup(undefined);
  const lreal = path.join(lh, 'elsewhere.json');
  mk(lreal, JSON.stringify({ theme: 'dark' }));
  fs.mkdirSync(path.dirname(ld), { recursive: true });
  if (linkOrSkip(t, lreal, ld, 'file', { partial: 'symlink 的 settings.json 寫穿、斷掉的連結' })) {
    const home = lh, cwd = lc, dest = ld, real = lreal;
    Portability.syncPortability(home, cwd, { provider: 'gemini' });
    assert.ok(fs.lstatSync(dest).isSymbolicLink(), 'the link is not replaced by a plain file');
    assert.ok(JSON.parse(fs.readFileSync(real, 'utf8')).hooks.BeforeTool, 'the real file got the hooks');
    // a dangling link is not absence: left alone, said
    const s2 = setup(undefined);
    fs.mkdirSync(path.dirname(s2.dest), { recursive: true });
    if (linkOrSkip(t, path.join(s2.home, 'not-there.json'), s2.dest, 'file', { partial: '斷掉的連結' })) {
      const r = Portability.syncPortability(s2.home, s2.cwd, { provider: 'gemini' });
      assert.ok(fs.lstatSync(s2.dest).isSymbolicLink(), 'the dangling link stands');
      assert.ok(r.skipped.some((x) => /settings\.json 讀不懂/.test(x)), 'and it is said');
    }
  }
  // rewriting keeps the original file's permissions: a 0600 settings.json
  // (it can hold an API key) must not come back 0644 (review 2026-12-20)
  if (process.platform !== 'win32') {
    const { home, cwd, dest } = setup(JSON.stringify({ theme: 'dark' }));
    fs.chmodSync(dest, 0o600);
    Portability.syncPortability(home, cwd, { provider: 'gemini' });
    assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o600, 'mode preserved across the rewrite');
    assert.ok(JSON.parse(fs.readFileSync(dest, 'utf8')).hooks, 'and the hooks landed');
  }
  // a Gemini sync does not drop the project AGENTS.md entry: when CLAUDE.md
  // later vanishes, the stale mirror is still recognised and removed
  {
    const home = tmp(), cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    mk(path.join(cwd, 'CLAUDE.md'), '專案規則');
    Portability.syncPortability(home, cwd, { provider: 'codex' });
    Portability.syncPortability(home, cwd, { provider: 'gemini' });
    fs.rmSync(path.join(cwd, 'CLAUDE.md'));
    Portability.syncPortability(home, cwd, { provider: 'codex' });
    assert.ok(!fs.existsSync(path.join(cwd, 'AGENTS.md')), 'the stale AGENTS.md is removed, not orphaned');
  }
});

test('red-team 2026-12-19: the shim never widens a hook, and a command says what Gemini would run', () => {
  const { spawnSync } = require('child_process');
  const home = tmp();
  const shim = path.join(home, 'hook-shim.js'), hook = path.join(home, 'hook.js');
  fs.writeFileSync(shim, Portability.SHIM_SOURCE);
  const b64 = (s) => Buffer.from(s).toString('base64');
  // execPath quoted: on Windows it is C:\Program Files\...\node.exe and the
  // shim runs the command through a shell, which would split it unquoted
  const runShim = (event, payload) => spawnSync(process.execPath,
    [shim, '--provider', 'gemini', '--event', event, '--matcher', '-', '--root', '-', '--command', b64('"' + process.execPath + '" "' + hook + '"')],
    { input: JSON.stringify(payload), encoding: 'utf8' }).stdout.trim();
  // Claude's 'ask' is not an allow: headless has no one to ask, so it blocks
  fs.writeFileSync(hook, "console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'ask',permissionDecisionReason:'ask user'}}))");
  assert.deepStrictEqual(JSON.parse(runShim('PreToolUse', { tool_name: 'run_shell_command', tool_input: { command: 'rm x' } })),
    { decision: 'block', reason: 'ask user' });
  fs.writeFileSync(hook, "console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'allow'}}))");
  assert.strictEqual(JSON.parse(runShim('PreToolUse', { tool_name: 'run_shell_command', tool_input: {} })).decision, 'allow');
  // additionalContext names Gemini's event, not Claude's
  fs.writeFileSync(hook, "console.log(JSON.stringify({hookSpecificOutput:{additionalContext:'ctx'}}))");
  assert.strictEqual(JSON.parse(runShim('UserPromptSubmit', { prompt: 'hi' })).hookSpecificOutput.hookEventName, 'BeforeAgent');
  // !{...} / @{...} / a literal {{args}}: plain text in Claude, live syntax in Gemini - degraded, said
  const report = { degraded: [], skipped: [] };
  Portability.toGeminiCommand({ outName: 'x', file: 'x.md', root: home },
    '---\ndescription: d\n---\nrun !{rm -rf x} and @{secret.txt}', report);
  assert.ok(report.degraded.some((x) => /!\{…\}/.test(x)), 'the live syntax is named, not carried silently');
});

test('home as the project, and settings.json shapes/permissions kept (review 2026-12-20)', () => {
  const home = tmp();
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'CLAUDE.md'), '個人規則');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }],
  } }));
  // a settings file locked down (it can hold an API key), with keys whose
  // shape a plain-object copy would eat
  const settingsFile = path.join(home, '.gemini', 'settings.json');
  mk(settingsFile, '{"__proto__":{"mine":1},"apiKey":"secret","hooks":{"__proto__":[{"hooks":[{"type":"command","command":"my-own"}]}]}}');
  if (process.platform !== 'win32') fs.chmodSync(settingsFile, 0o600);
  const r = Portability.syncPortability(home, home, { provider: 'gemini' });
  assert.deepStrictEqual(r.errors, []);
  assert.match(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), /個人規則/, 'personal mirror still written');
  assert.ok(!fs.existsSync(path.join(home, 'GEMINI.md')), 'the personal file is not mirrored again into the home folder itself');
  assert.ok(!fs.existsSync(path.join(home, 'AGENTS.md')), 'nor an AGENTS.md there');
  // the home folder reached through a symlink is still the home folder
  // (realpath), and on a Mac its spelling's case does not matter either
  const link = path.join(tmp(), 'home-link');
  try { fs.symlinkSync(home, link, 'junction'); } catch (e) {}
  if (fs.existsSync(link)) {
    assert.ok(Portability.sameFolder(link, home), 'a link to home is home');
    Portability.syncPortability(home, link, { provider: 'gemini' });
    assert.ok(!fs.existsSync(path.join(home, 'GEMINI.md')), 'no second mirror via the symlink spelling');
  }
  assert.ok(Portability.sameFolder('/Users/Foo', '/users/foo', 'darwin'), 'macOS: case does not split the home folder');
  assert.ok(Portability.sameFolder('C:\\Users\\Foo', 'c:\\users\\foo', 'win32'), 'Windows: same');
  assert.ok(!Portability.sameFolder('/home/Foo', '/home/foo', 'linux'), 'Linux: case still matters');
  assert.ok(!Portability.sameFolder(home, path.join(home, 'sub')), 'a folder inside home is not home');
  const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.deepStrictEqual(after['__proto__'], { mine: 1 }, 'a __proto__ key survives the rewrite as a key');
  assert.strictEqual(after.apiKey, 'secret');
  assert.strictEqual(after.hooks['__proto__'][0].hooks[0].command, 'my-own', 'a __proto__ hook event is kept');
  assert.ok(after.hooks.BeforeTool.some((g) => /--provider gemini/.test(g.hooks[0].command)), 'our hook still merged in');
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(settingsFile).mode & 0o777, 0o600, 'the rewritten settings keep 0600');
    assert.strictEqual(fs.statSync(settingsFile + '.bak').mode & 0o777, 0o600, 'and so does the backup copy of it');
  }
});

test('request_permission becomes a card; the session scope returns proceed_always in-turn (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  // Gemini asks before the shell step; what follows the ask in the script
  // is what it does once the board's answer lands (tests/_fake.js)
  const fake = fakeGemini((p) => {
    lines(p, [
      { type: 'init', session_id: 'gm-perm', model: 'gemini-2.5-pro' },
      { type: 'request_permission',
        options: [
          { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow always' },
          { optionId: 'proceed_always_and_save', kind: 'allow_always', name: 'Allow always and save' },
          { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' },
        ],
        toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'rm -rf build' } } },
      { type: 'message', role: 'assistant', content: '跑完了' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '清掉建置產物');
  await new Promise((r) => setImmediate(r));
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card, 'the session/request_permission request is a card on the page');
  assert.strictEqual(card.tool, 'Bash');
  assert.match(card.text, /rm -rf build/, 'the command itself is on the card');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once', 'session', 'rule'], 'only the scopes Gemini offered');
  assert.strictEqual(ch.status(c), 'waiting', 'waiting on the user, as a Claude approval');
  assert.ok(!c.log.some((x) => x.role === 'assistant'), 'the turn is paused at the ask, nothing after it has run');
  assert.ok(!fake.calls[0].sent.some((m) => m.result && m.result.outcome), 'no answer sent before the user picks');
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'session'), { ok: true });
  await new Promise((r) => setImmediate(r));
  const answered = fake.calls[0].sent.find((m) => m.result && m.result.outcome);
  assert.ok(answered, 'the answer went back to the same process, in-turn');
  assert.deepStrictEqual(answered.result, { outcome: { outcome: 'selected', optionId: 'proceed_always' } },
    '是，這次對話都不要再問 is proceed_always, not the save-it-forever option');
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '跑完了'), 'the turn carried on after the answer');
  assert.strictEqual(ch.status(c), 'idle', 'the prompt result completed the turn');
  assert.strictEqual(c.geminiSessionId, 'gm-perm');
  assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId));
  ch.shutdown();
});

test('allow with no scope picked never widens into session/rule (red-blue 2026-12-22)', async () => {
  // LINE approves once only; a card offering only wider scopes must refuse
  // that approval honestly instead of answering proceed_always
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p) => {
    lines(p, [
      { type: 'init', session_id: 'gm-noonce', model: 'gemini-2.5-pro' },
      { type: 'request_permission',
        options: [
          { optionId: 'proceed_always', kind: 'allow_always', name: 'Allow always' },
          { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' },
        ],
        toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'rm -rf build' } } },
      { type: 'message', role: 'assistant', content: '跑完了' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '清掉建置產物');
  await new Promise((r) => setImmediate(r));
  const card = seen.find((e) => e.type === 'permission');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['session']);
  const refused = await ch.answer(c.sessionId, card.requestId, true);
  assert.strictEqual(refused.ok, false); assert.match(refused.error, /沒有「只核准這一次」的選項/);
  assert.ok(!fake.calls[0].sent.some((m) => m.result && m.result.outcome), 'nothing wider was answered');
  assert.strictEqual(ch.status(c), 'waiting', 'the card stays for a scope the user actually picks');
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'session'), { ok: true });
  ch.shutdown();
});

test('pictures send as ACP image blocks, no longer refused (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p) => {
    lines(p, [
      { type: 'init', session_id: 'gm-img', model: 'gemini-2.5-pro' },
      { type: 'message', role: 'assistant', content: '看到了' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  const sent = ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]);
  assert.strictEqual(sent.ok, true, 'a picture is accepted now, not refused: ' + JSON.stringify(sent));
  await new Promise((r) => setImmediate(r));
  const prompt = fake.calls[0].sent.find((m) => m.method === 'session/prompt').params.prompt;
  prompt[0].text = said(prompt[0].text);
  assert.deepStrictEqual(prompt, [
    { type: 'text', text: '看圖' },
    { type: 'image', data: 'iVBORw==', mimeType: 'image/png' },
  ], 'the picture rides in the prompt as an image block, never a path for Gemini to go read');
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '看到了'));
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown();
});

test('red-blue 2026-12-22: no-once scopes never silently widen or cancel, contradictory options, full policy, unstick persisted', async () => {
  // kind/optionId contradictions are not offered wider than they read
  const contra = { options: [
    { optionId: 'proceed_always_and_save', kind: 'allow_once' },
    { optionId: 'proceed_once', kind: 'reject_once' },
  ], toolCall: { title: 'x', kind: 'execute', rawInput: { command: 'ls' } } };
  assert.deepStrictEqual(Gemini.approvalCard(contra).scopes.map((s) => s.id), ['rule'],
    'an allow_once that is really save-forever is only the rule scope; a reject that is really proceed_once is no reject');
  assert.deepStrictEqual(Gemini.approvalDecision(contra, 'deny'), { outcome: { outcome: 'cancelled' } }, 'deny never selects a proceed option');
  assert.deepStrictEqual(Gemini.approvalDecision(contra, 'full'), { outcome: { outcome: 'cancelled' } },
    'board full policy never saves a rule that would outlive 全部不問: no once, the step is cancelled (review 2026-12-22)');
  const all3 = { options: [
    { optionId: 'proceed_always_and_save', kind: 'allow_always' },
    { optionId: 'proceed_always', kind: 'allow_always' },
    { optionId: 'proceed_once', kind: 'allow_once' },
  ], toolCall: { title: 'x', kind: 'execute', rawInput: { command: 'ls' } } };
  assert.deepStrictEqual(Gemini.approvalDecision(all3, 'full'), { outcome: { outcome: 'selected', optionId: 'proceed_once' } },
    'with once offered, full takes once: a session or saved rule would outlive the 全部不問 turn (review 2026-12-22)');

  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p, n) => {
    if (n === 1) lines(p, [
      { type: 'init', session_id: 'gm-rb', model: 'gemini-fake' },
      { type: 'request_permission',
        options: [{ optionId: 'proceed_always', kind: 'allow_always' }, { optionId: 'cancel', kind: 'reject_once' }],
        toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'rm -rf build' } } },
      { type: 'message', role: 'assistant', content: '跑完了' },
      { type: 'result', status: 'success' },
    ]);
    else if (n === 2) lines(p, [   // 全部不問 turn: Gemini still asks, offering only grants that would outlive it
      { type: 'request_permission',
        options: [{ optionId: 'proceed_always', kind: 'allow_always' }, { optionId: 'proceed_always_and_save', kind: 'allow_always' }],
        toolCall: { toolCallId: 't2', title: 'Run shell command', kind: 'execute', rawInput: { command: 'make' } } },
      { type: 'message', role: 'assistant', content: '第' + n + '答' },
      { type: 'result', status: 'success' },
    ]);
    else lines(p, [
      { type: 'message', role: 'assistant', content: '第' + n + '答' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '清掉');
  await new Promise((r) => setImmediate(r));
  const card = seen.find((e) => e.type === 'permission');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['session'], 'only the session scope was offered');
  const generic = await ch.answer(c.sessionId, card.requestId, true);   // LINE / generic allow, no scope picked
  assert.strictEqual(generic.ok, false, 'generic allow does not silently grant the session scope');
  assert.match(generic.error, /只核准這一次/);
  assert.strictEqual(ch.status(c), 'waiting', 'the card stands');
  assert.ok(!fake.calls[0].sent.some((m) => m.result && m.result.outcome), 'nothing was sent to Gemini');
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'session'), { ok: true },
    'picking the offered scope on the card still works');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch.status(c), 'idle');

  // 全部不問 yolo, then cancelled: marker persisted, next ordinary turn set_mode default
  c.skipPermissions = true;
  ch.send(c.sessionId, '全部不問一輪');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls[1].sent.find((m) => m.method === 'session/set_mode').params.modeId, 'yolo');
  assert.strictEqual(c.geminiAccess, 'full');
  const answered = fake.calls[1].sent.find((m) => m.result && m.result.outcome);
  assert.deepStrictEqual(answered.result, { outcome: { outcome: 'cancelled' } }, '全部不問 saves no session/forever grant that would outlive it (review 2026-12-22)');
  assert.ok(c.log.some((x) => x.role === 'notice' && /不替你留下會延續到之後的授權/.test(x.text)), 'and the cancelled step is said');
  const ch2 = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  assert.strictEqual(ch2.get(c.sessionId).geminiAccess, 'full', 'the unstick marker survives a board restart');
  ch2.shutdown();
  c.skipPermissions = false;
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'mode line must not promise a card while yolo may still stand');
  ch.send(c.sessionId, '取消後一輪');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls[2].sent.find((m) => m.method === 'session/set_mode').params.modeId, 'default', 'unstuck before the prompt');
  assert.strictEqual(c.geminiAccess, '', 'marker cleared once set_mode landed');
  ch.shutdown();

  // no allow scope at all: allow is refused honestly, deny cancels the step
  const fake2 = fakeGemini((p) => {
    lines(p, [
      { type: 'init', session_id: 'gm-none', model: 'gemini-fake' },
      { type: 'request_permission', options: [{ optionId: 'cancel', kind: 'reject_once' }],
        toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'ls' } } },
      { type: 'message', role: 'assistant', content: '好，不跑' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'gemini' });
  const seen3 = [];
  ch3.subscribe(c3.sessionId, { write: (s) => seen3.push(JSON.parse(s.slice(6))), on: () => {} });
  ch3.send(c3.sessionId, '跑');
  await new Promise((r) => setImmediate(r));
  const card3 = seen3.find((e) => e.type === 'permission');
  assert.deepStrictEqual(card3.scopes, [], 'no allow scope offered');
  assert.strictEqual((await ch3.answer(c3.sessionId, card3.requestId, true)).ok, false, 'allow is not a silent cancel shown as approved');
  assert.strictEqual(ch3.status(c3), 'waiting');
  assert.deepStrictEqual(await ch3.answer(c3.sessionId, card3.requestId, false), { ok: true }, 'deny still answers');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch3.status(c3), 'idle');
  ch3.shutdown();
});

test('red-blue 2026-12-22: image capability and context loss are said, not dropped', async () => {
  const d = tmp();
  const script = (p) => { lines(p, [{ type: 'result', status: 'success' }]); p.emit('exit', 0); };
  script.caps = { loadSession: false, promptCapabilities: { image: false } };
  const fake = fakeGemini(script);
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  c.geminiSessionId = 'gm-old';
  ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]);
  await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[0].sent.some((m) => m.method === 'session/new'), 'loadSession false: fresh session, not a load that would fail');
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'session/prompt'), 'the picture is not sent to a Gemini that said no images');
  assert.ok(c.log.some((x) => /接不回|不會記得前面/.test(x.text || '')), 'context loss said');
  assert.ok(c.log.some((x) => x.role === 'error' && /不支援圖片/.test(x.text)), 'image refusal said with the reason');
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown();
});

test('red-blue 2026-12-22: load not-found says context loss; failed unstick keeps the marker; stop takes the card down', async () => {
  assert.strictEqual(Gemini.sessionParams({ cwd: 'C:\\Users\\a b\\proj' }).cwd, 'C:\\Users\\a b\\proj', 'a Windows path with spaces is a param, never argv');
  const d = tmp();
  const script = (p) => { lines(p, [{ type: 'message', role: 'assistant', content: '新對話答' }, { type: 'result', status: 'success' }]); p.emit('exit', 0); };
  script.sessionError = 'session not found';
  const fake = fakeGemini(script);
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  c.geminiSessionId = 'gm-gone';
  ch.send(c.sessionId, '接著聊');
  await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[0].sent.some((m) => m.method === 'session/new'), 'fresh session after load not-found');
  assert.ok(c.log.some((x) => /接不回來了/.test(x.text || '')), 'context loss said');
  ch.shutdown();

  // set_mode default fails: the yolo marker stands for the next turn
  const fake2 = fakeGemini((p, n, call) => {
    call.modeError = 'mode rejected';
    lines(p, [{ type: 'result', status: 'success' }]);
    p.emit('exit', 0);
  });
  const ch2 = new Channels(path.join(d, 'c2.json'), { spawn: fake2.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c2 = ch2.create(d, undefined, { provider: 'gemini' });
  c2.geminiSessionId = 'gm-1'; c2.geminiAccess = 'full';
  ch2.send(c2.sessionId, '取消後一輪');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(c2.geminiAccess, 'full', 'a failed unstick is not recorded as done');
  assert.ok(c2.log.some((x) => x.role === 'error'), 'the failure is visible');
  ch2.shutdown();

  // stop while a card is up: card down, queued message unsent, next card a fresh id
  let release;
  const fake3 = fakeGemini((p, n) => {
    lines(p, [
      { type: 'init', session_id: 'gm-stop', model: 'gemini-fake' },
      { type: 'request_permission', options: [{ optionId: 'proceed_once', kind: 'allow_once' }, { optionId: 'cancel', kind: 'reject_once' }],
        toolCall: { toolCallId: 't1', title: 'Run shell command', kind: 'execute', rawInput: { command: 'ls' } } },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  });
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake3.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'gemini' });
  const seen = [];
  ch3.subscribe(c3.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch3.send(c3.sessionId, '跑');
  await new Promise((r) => setImmediate(r));
  const card1 = seen.find((e) => e.type === 'permission');
  assert.ok(card1 && ch3.status(c3) === 'waiting');
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(c3.pending.size, 0, 'the card died with the process');
  assert.deepStrictEqual((c3.unsent || []).map((x) => x.text), ['排隊的']);
  ch3.send(c3.sessionId, '再跑');
  await new Promise((r) => setImmediate(r));
  const cards = seen.filter((e) => e.type === 'permission');
  assert.strictEqual(cards.length, 2);
  assert.notStrictEqual(cards[1].requestId, cards[0].requestId, 'a stale card id cannot answer the next turn\'s card');
  await ch3.answer(c3.sessionId, cards[1].requestId, false);
  await new Promise((r) => setImmediate(r));
  ch3.shutdown();
});

// ---- 2026-12-26: a Gemini turn and the sign-in ----
// A fake `gemini --acp` that is not signed in, saying what Gemini CLI 0.74.1 said (measured): how 'nokey' - no sign-in
// was ever made, session/new answers "Gemini API key is missing or not configured."; how 'asks' - its settings name
// the Google sign-in and the credentials are gone, so it starts that sign-in in the middle of the protocol and waits
// for a code; how 'ok' - a conversation opens and the turn is answered.
// Google's sentence for an account it will not serve, whole (measured 2026-12-27, Gemini CLI 0.74.1)
const GOOGLE_REFUSAL = 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n\nIf you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/docs/get-started/authentication/#set-gcp';
function fakeGeminiAuth(how) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const { EventEmitter } = require('events');
    const p = new EventEmitter(); p.pid = 7300 + calls.length; p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.unref = () => {};
    const call = { env: opts.env, sent: [], killed: false, ended: false }; calls.push(call);
    let over = false; const exit = (code) => { if (!over) { over = true; setImmediate(() => p.emit('exit', code)); } };
    p.kill = () => { call.killed = true; p.killed = true; exit(null); };
    let buf = '';
    p.stdin = new EventEmitter();
    p.stdin.end = () => { call.ended = true; if (how !== 'asks') exit(0); };   // (waiting for a code it does not leave by itself)
    p.stdin.write = (s, cb) => {
      if (cb) setImmediate(cb);
      buf += String(s); let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line); call.sent.push(m.method);
        if (m.method === 'initialize') lines(p, [{ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, authMethods: [{ id: 'oauth-personal' }] } }]);
        else if (m.method === 'session/new') {
          if (how === 'nokey') lines(p, [{ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Gemini API key is missing or not configured.' } }]);
          else if (how === 'refused-tier') lines(p, [{ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'IneligibleTierError: ' + GOOGLE_REFUSAL } }]);
          else if (how === 'refused-dies-tier') { p.stderr.emit('data', "Error handling request {\n  code: -32000,\n  message: '" + GOOGLE_REFUSAL.split('\n').join("\\n' +\n    '") + "',\n  data: undefined\n}\nIneligibleTierError: no tier for this account\n"); exit(1); }
          else if (how === 'refused-dies') { p.stderr.emit('data', "Error handling request {\n  method: 'session/new'\n} {\n  code: -32000,\n  message: '" + GOOGLE_REFUSAL.split('\n').join("\\n' +\n    '") + "',\n  data: undefined\n}\n"); exit(1); }
          else if (how === 'refused') lines(p, [{ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: GOOGLE_REFUSAL } }]);
          else if (how === 'refused-late') lines(p, [{ jsonrpc: '2.0', id: m.id, result: { sessionId: 'gm-auth', modes: { availableModes: [{ id: 'default', name: 'Default' }], currentModeId: 'default' }, models: { availableModels: [{ modelId: 'g', name: 'g' }], currentModelId: 'g' } } }]);
          else if (how === 'asks') p.stdout.emit('data', '\nPlease visit the following URL to authorize the application:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?x=1\n\nEnter the authorization code: ');
          else lines(p, [{ jsonrpc: '2.0', id: m.id, result: { sessionId: 'gm-auth', modes: { availableModes: [{ id: 'default', name: 'Default' }], currentModeId: 'default' }, models: { availableModels: [{ modelId: 'g', name: 'g' }], currentModelId: 'g' } } }]);
        }
        else if (m.method === 'session/prompt') lines(p, [how === 'refused-late' ? { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: GOOGLE_REFUSAL } } : { jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }]);
      }
      return true;
    };
    return p;
  };
  return { spawn, calls };
}
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
// the board's own environment, without what these tests are about (the machine running them may have set them)
const withoutGoogleEnv = async (fn) => {
  const keys = ['NO_BROWSER', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT_ID'], was = {};
  for (const k of keys) { was[k] = process.env[k]; delete process.env[k]; }
  try { return await fn(); } finally { for (const k of keys) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } }
};

test('a Gemini turn never opens a browser on this computer, and carries the Google Cloud project set at the board\'s sign-in - a value of the user\'s own stands', async () => {
  await withoutGoogleEnv(async () => {
    const d = tmp();
    const turn = async (opts, name) => {
      const fake = fakeGeminiAuth('ok');
      const ch = new Channels(path.join(d, name + '.json'), Object.assign({ spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d }, opts));
      const c = ch.create(d, undefined, { provider: 'gemini' });
      assert.strictEqual(ch.send(c.sessionId, '問').ok, true);
      await settle();
      ch.shutdown();
      return fake.calls[0].env;
    };
    let env = await turn({ geminiProject: () => 'my-team-123' }, 'a');
    assert.strictEqual(env.NO_BROWSER, 'true', 'a sign-in Gemini would start prints its address instead of opening a browser');
    assert.strictEqual(env.GOOGLE_CLOUD_PROJECT, 'my-team-123', 'the project of the board\'s sign-in rides along');
    env = await turn({}, 'b');
    assert.strictEqual(env.NO_BROWSER, 'true');
    assert.strictEqual(env.GOOGLE_CLOUD_PROJECT, undefined, 'none set: none handed in');
    // what the environment already says stands
    process.env.NO_BROWSER = 'mine'; process.env.GOOGLE_CLOUD_PROJECT = 'their-own-1';
    env = await turn({ geminiProject: () => 'my-team-123' }, 'c');
    assert.deepStrictEqual([env.NO_BROWSER, env.GOOGLE_CLOUD_PROJECT], ['mine', 'their-own-1']);
    delete process.env.GOOGLE_CLOUD_PROJECT; process.env.GOOGLE_CLOUD_PROJECT_ID = 'their-own-2';
    env = await turn({ geminiProject: () => 'my-team-123' }, 'e');
    assert.deepStrictEqual([env.GOOGLE_CLOUD_PROJECT, env.GOOGLE_CLOUD_PROJECT_ID], [undefined, 'their-own-2'], 'named the other way: not set twice');
    // only Gemini's turns
    delete process.env.NO_BROWSER; delete process.env.GOOGLE_CLOUD_PROJECT_ID;
    let seen = null;
    // (a Codex turn is started by the same code as a Gemini one)
    const other = new Channels(path.join(d, 'f.json'), { spawn: (bin, args, opts) => { seen = opts.env; throw new Error('not started'); }, codexBin: () => '/fake/codex', codexSync: noSync, geminiProject: () => 'my-team-123', homeDir: d });
    const c = other.create(d, undefined, { provider: 'codex' });
    other.send(c.sessionId, '問'); await settle();
    assert.ok(seen, 'the Codex turn was started');
    assert.ok(seen.NO_BROWSER === undefined && seen.GOOGLE_CLOUD_PROJECT === undefined, 'a Codex turn is handed neither');
    other.shutdown();
  });
});

test('an account Google will not serve in Gemini CLI: the turn says so in the reader\'s words, not Google\'s English', async () => {
  assert.strictEqual(Gemini.refusedAccount('This client is no longer supported for Gemini Code Assist for individuals. To continue using'), true, 'the first sentence, cut');
  assert.strictEqual(Gemini.refusedAccount('please migrate to the Antigravity suite of products'), true, 'the second alone');
  for (const not of ['', null, 'Internal error', 'Gemini API key is missing or not configured.', 'This account requires setting the GOOGLE_CLOUD_PROJECT']) assert.strictEqual(Gemini.refusedAccount(not), false, String(not));
  // both ways on are in the sentence; it names no button of the settings (a line that reads signed in has no 登入)
  assert.strictEqual(Gemini.REFUSED_HINT, 'Google 沒讓這個帳號用 Gemini CLI。個人的 Google 帳號（免費、Google AI Pro、Ultra）已經不能用，改用「Antigravity」方案（到 設定 →「帳號」加入，用同一個 Google 帳號登入）或「Gemini · API key」方案；公司或學校的帳號要指定 Google Cloud 專案，到 設定 →「帳號」重新登入 Gemini 並填專案 ID。處理好再把訊息送一次');
  assert.ok(!Gemini.REFUSED_HINT.endsWith('。'));
  await withoutGoogleEnv(async () => {
    const d = tmp();
    // at session/new; at the prompt of a session that opened; with a tier error's name before it; Gemini gone with it on
    // its error output; and gone with a tier error's name printed after it
    for (const how of ['refused', 'refused-late', 'refused-tier', 'refused-dies', 'refused-dies-tier']) {
      const fake = fakeGeminiAuth(how), quota = [];
      const ch = new Channels(path.join(d, how + '.json'), { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d, onQuotaExhausted: (conv) => quota.push(conv.provider) });
      const c = ch.create(d, undefined, { provider: 'gemini' });
      assert.strictEqual(ch.send(c.sessionId, '問').ok, true);
      await settle(10);
      const errs = c.log.filter((x) => x.role === 'error').map((x) => x.text);
      assert.ok(errs.some((t) => t.includes(Gemini.REFUSED_HINT)), how + ': ' + JSON.stringify(errs));
      assert.ok(!/This client|no longer supported|If you are using/.test(JSON.stringify(c.log)), how + ': none of Google\'s sentence in the conversation');
      // (the relay goes on what Gemini said, not on the board's words for it: a tier error still hands the turn on)
      assert.deepStrictEqual(quota, how === 'refused-tier' || how === 'refused-dies-tier' ? ['gemini'] : [], how + ': ' + JSON.stringify(quota));
      assert.notStrictEqual(ch.status(c), 'busy', how + ': the turn is over');
      ch.shutdown();
    }
  });
});

test('a Gemini that is not signed in: the turn ends saying where to sign in - not Gemini\'s words about an API key, and not waiting for a code for ever', async () => {
  await withoutGoogleEnv(async () => {
    const d = tmp();
    for (const how of ['nokey', 'asks']) {
      const fake = fakeGeminiAuth(how);
      const ch = new Channels(path.join(d, how + '.json'), { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d });
      const c = ch.create(d, undefined, { provider: 'gemini' });
      assert.strictEqual(ch.send(c.sessionId, '問').ok, true);
      await settle(10);
      const errs = c.log.filter((x) => x.role === 'error').map((x) => x.text);
      assert.ok(errs.some((t) => t.includes(Gemini.SIGN_IN_HINT)), how + ': ' + JSON.stringify(errs));
      assert.ok(/設定 →「帳號」/.test(Gemini.SIGN_IN_HINT) && /按「登入」（用 API key 的方案沒有這顆，照那一列寫的把金鑰放好）/.test(Gemini.SIGN_IN_HINT), Gemini.SIGN_IN_HINT);
      assert.ok(!errs.some((t) => /API key is missing/.test(t)), how + ': Gemini\'s own words are not what is said');
      assert.ok(!JSON.stringify(c.log).includes('accounts.google.com'), how + ': the sign-in address is not put in the conversation (signing in is the settings\' to do)');
      assert.ok(!fake.calls[0].sent.includes('session/prompt'), how + ': the message was not sent to a Gemini that cannot answer');
      assert.ok(fake.calls[0].ended, how + ': its input is closed');
      // one still there after that (waiting for a code, it may not leave by itself) is ended after the grace every failed turn has
      if (how === 'asks') { assert.strictEqual(fake.calls[0].killed, false); await new Promise((r) => setTimeout(r, 3300)); await settle(); assert.strictEqual(fake.calls[0].killed, true, 'not left waiting for a code'); }
      assert.notStrictEqual(ch.status(c), 'busy', how + ': the turn is over');
      ch.shutdown();
    }
    // any other failure of session/new is still said as Gemini said it
    assert.strictEqual(Gemini.signedOutError('Internal error'), false);
    assert.strictEqual(Gemini.asksSignIn('{"jsonrpc":"2.0"}'), false);
  });
});
