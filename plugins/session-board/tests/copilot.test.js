'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/copilot.test.js
// Copilot conversations (2026-12-11, stage 3; headless stdio JSON-RPC
// 2026-12-21): argv, session/send params, Content-Length framing, the
// authorization card and its decisions, event normalization, and whole
// turns through Channels with a fake copilot server (tests/_fake.js
// fakeCopilotRpc: the old JSONL script shape, translated onto ping ->
// session.create|resume -> session.send, session.event notifications,
// permission.requested cards and session.idle).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { said, fakeCopilotRpc, fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');   // the fake process, shared (2026-12-11)
const Copilot = require('../lib/copilot');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-copilot-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('args: headless stdio server only, whatever access/session/images an old caller passes (2026-12-21)', () => {
  const want = ['--headless', '--no-auto-update', '--stdio'];
  assert.deepStrictEqual(Copilot.argsFor(), want);
  for (const o of [{ access: 'full' }, { access: 'read-only' }, { access: '' }, { mode: 'bypassPermissions', sessionId: 's-1' },
    { sessionId: '--yolo', access: 'full', images: ['/x/a.png'] }]) {
    const args = Copilot.argsFor(o);
    assert.deepStrictEqual(args, want, JSON.stringify(o) + ': access is card policy, session/images are RPC params, none is argv');
    assert.ok(!args.some((a) => a.startsWith('--allow') || a.startsWith('--deny') || a.startsWith('--model') || a.startsWith('--resume') || a.startsWith('--attachment')),
      'no permission/model/resume/attachment flag: ' + args.join(' '));
  }
  assert.strictEqual(Copilot.toolsFor, undefined, 'the board whitelist is gone, not renamed');
  assert.strictEqual(Copilot.accessFlags, undefined, 'the argv permission flags are gone, not renamed');
});

test('session/send params: user input declared, read-only is manual mode, pictures are attachments', () => {
  assert.deepStrictEqual(Copilot.sessionParams({ cwd: '/proj' }), { requestPermission: true, interaction: { requestUserInput: true }, workingDirectory: '/proj' },
    'ordinary: no permissions mode, Copilot\'s own mode and saved approvals decide what asks');
  assert.deepStrictEqual(Copilot.sessionParams({ cwd: '/proj', access: 'full' }), { requestPermission: true, interaction: { requestUserInput: true }, workingDirectory: '/proj', permissions: { mode: 'allow-all' } },
    '全部不問 is whole-machine allow-all, not policy on surfaced requests only');
  assert.deepStrictEqual(Copilot.sessionParams({ cwd: '/proj', access: 'read-only' }),
    { requestPermission: true, interaction: { requestUserInput: true }, workingDirectory: '/proj', permissions: { mode: 'manual' } },
    'no read-only mode exists: manual makes every request surface for rejection');
  assert.deepStrictEqual(Copilot.sessionParams({ sessionId: 'cp-1', cwd: '/proj' }),
    { requestPermission: true, interaction: { requestUserInput: true }, sessionId: 'cp-1', workingDirectory: '/proj' }, 'resume carries the stored id');
  assert.ok(!('sessionId' in Copilot.sessionParams({ sessionId: '--yolo' })), 'a session id is never an option');
  assert.ok(!('model' in Copilot.sessionParams({ cwd: '/proj' })), 'no model chosen: the free plan auto-selects');
  assert.deepStrictEqual(Copilot.sendParams({ sessionId: 'cp-1', text: '看圖', images: ['/x/a.png', '', 3] }),
    { sessionId: 'cp-1', prompt: '看圖', attachments: [{ type: 'file', path: '/x/a.png' }] });
  assert.deepStrictEqual(Copilot.sendParams({ sessionId: 'cp-1', text: 'hi' }), { sessionId: 'cp-1', prompt: 'hi' }, 'no pictures, no attachments field');
});

test('frame/parseFrame: Content-Length bytes, split and sticky chunks, bad headers reported not guessed', () => {
  const one = Copilot.frame({ method: 'ping', params: { message: '中文' } });
  assert.match(one.toString('utf8'), /^Content-Length: \d+\r\n\r\n\{/, 'vscode-jsonrpc framing');
  assert.strictEqual(Number(/^Content-Length: (\d+)/.exec(one)[1]), Buffer.byteLength(JSON.stringify({ method: 'ping', params: { message: '中文' } })),
    'the length counts utf8 bytes, not characters');
  assert.deepStrictEqual(Copilot.parseFrame(one).messages, [{ method: 'ping', params: { message: '中文' } }]);
  assert.strictEqual(Copilot.parseFrame(one).rest.length, 0);
  // sticky: two frames in one chunk, both come out
  const two = Buffer.concat([Copilot.frame({ id: 1, result: {} }), Copilot.frame({ method: 'session.event', params: { sessionId: 's', event: { type: 'session.idle', data: {} } } })]);
  assert.deepStrictEqual(Copilot.parseFrame(two).messages.map((m) => m.id || m.method), [1, 'session.event']);
  // split: every prefix is rest, the whole parses - header and body alike
  for (let i = 0; i < two.length; i++) {
    const part = Copilot.parseFrame(two.slice(0, i));
    const whole = Copilot.parseFrame(Buffer.concat([part.rest, two.slice(i)]));
    assert.deepStrictEqual(part.messages.concat(whole.messages).map((m) => m.id || m.method), [1, 'session.event'], 'split at ' + i);
    assert.strictEqual(whole.rest.length, 0, 'split at ' + i);
  }
  // an incomplete tail stays in rest, untouched
  const tail = Copilot.parseFrame(Buffer.concat([one, Buffer.from('Content-Length: 9\r\n\r\n{"id":2')]));
  assert.strictEqual(tail.messages.length, 1);
  assert.strictEqual(tail.rest.toString(), 'Content-Length: 9\r\n\r\n{"id":2');
  // other headers are ignored, header name case does not matter
  const typed = Buffer.from('content-type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: 7\r\n\r\n{"a":1}');
  assert.deepStrictEqual(Copilot.parseFrame(typed).messages, [{ a: 1 }]);
  // bad headers: reported, buffer dropped, nothing guessed
  for (const bad of ['X-Test: 1\r\n\r\n{"a":1}', 'Content-Length: nope\r\n\r\n{"a":1}', 'Content-Length: -1\r\n\r\n{}',
    'Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}', 'Content-Length: 99999999999\r\n\r\n{}', 'garbage\r\n\r\n{}']) {
    const r = Copilot.parseFrame(Buffer.from(bad));
    assert.deepStrictEqual(r.messages, [], bad);
    assert.strictEqual(r.rest.length, 0, bad);
    assert.match(r.error, /標頭/, bad);
  }
  // a body that is not JSON keeps its framing: skipped, next frame parses
  const notJson = Buffer.concat([Buffer.from('Content-Length: 3\r\n\r\nxyz'), one]);
  const r2 = Copilot.parseFrame(notJson);
  assert.strictEqual(r2.messages.length, 1);
  assert.match(r2.error, /不是 JSON/);
  assert.deepStrictEqual(Copilot.parseFrame(Buffer.alloc(0)), { messages: [], rest: Buffer.alloc(0) });
});

test('approvalCard/approvalDecision/accessDecision: Copilot\'s scopes only, policy for board-owned turns', () => {
  const shell = { kind: 'shell', fullCommandText: 'rm -rf build', intention: '清掉建置產物', canOfferSessionApproval: true };
  const card = Copilot.approvalCard(shell);
  assert.strictEqual(card.tool, 'Bash');
  assert.match(card.text, /rm -rf build/);
  assert.deepStrictEqual(card.notes, ['清掉建置產物'], 'intention separate from command'); assert.strictEqual(card.scopes[1].label, '是，這次對話都不要再問'); assert.strictEqual(card.scopes[0].label, '是');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once', 'session'], 'session offered because Copilot offered it');
  assert.strictEqual(Copilot.approvalCard(Object.assign({}, shell, { path: 'C:\\proj\\sub' })).where, 'C:\\proj\\sub', 'a shell request\'s path is on the card (review 2026-12-22)');
  assert.deepStrictEqual(Copilot.approvalCard({ ...shell, canOfferSessionApproval: false }).scopes.map((s) => s.id), ['once'],
    'no session scope Copilot did not offer');
  const wr = Copilot.approvalCard({ kind: 'write', fileName: 'a.js', diff: '-old\n+new' });
  assert.deepStrictEqual([wr.tool, wr.text, wr.where], ['Edit', '-old\n+new', 'a.js'], 'diff and path separate');
  assert.strictEqual(Copilot.approvalCard({ kind: 'write', path: '/x/b.txt' }).tool, 'Write');
  assert.deepStrictEqual([Copilot.approvalCard({ kind: 'read', path: '/x/a.js' }).tool, Copilot.approvalCard({ kind: 'read', path: '/x/a.js' }).text], ['Read', '/x/a.js']);
  assert.deepStrictEqual([Copilot.approvalCard({ kind: 'url', url: 'https://example.com/x' }).tool, Copilot.approvalCard({ kind: 'url', url: 'https://example.com/x' }).text],
    ['連網', 'https://example.com/x']);
  assert.strictEqual(Copilot.approvalCard({ kind: 'memory', intention: '記住偏好' }).tool, '記憶');
  assert.strictEqual(Copilot.approvalCard({ kind: 'mcp', toolName: 'github__search', intention: '找 issue' }).tool, 'github__search');
  assert.strictEqual(Copilot.approvalCard({ kind: 'custom-tool', toolName: 'lookup' }).tool, 'lookup');
  assert.strictEqual(Copilot.approvalCard({ kind: 'hook', toolName: 'pre-commit' }).tool, 'pre-commit');
  assert.strictEqual(Copilot.approvalCard({ kind: 'something-new' }).text, '執行一個動作', 'an unknown kind still gets a card, not silence');
  const unknown = Copilot.approvalCard({ kind: 'something-new', toolName: 'T', fullCommandText: 'cmd', path: '/secret/path', intention: 'do thing' });
  assert.deepStrictEqual([unknown.where, unknown.notes], ['/secret/path', ['do thing']],
    'an unknown kind still shows where and why, not the command alone');
  assert.strictEqual(Copilot.approvalCard(null).scopes.length, 1);
  const long = Copilot.approvalCard({ kind: 'shell', fullCommandText: 'x'.repeat(3000) });
  assert.match(long.text, /省略了 1000 個字/, 'a truncated command says so, never approved as if whole');

  assert.deepStrictEqual(Copilot.approvalDecision('once', shell), { kind: 'approve-once' });
  assert.deepStrictEqual(Copilot.approvalDecision('session', shell), { kind: 'approve-for-session' });
  assert.deepStrictEqual(Copilot.approvalDecision('session', { ...shell, canOfferSessionApproval: false }), { kind: 'approve-once' },
    'a session scope not offered falls back to once, never wider');
  assert.deepStrictEqual(Copilot.approvalDecision('session'), { kind: 'approve-once' });
  assert.deepStrictEqual(Copilot.approvalDecision('deny', shell), { kind: 'reject' });
  assert.deepStrictEqual(Copilot.approvalDecision('unavailable', shell), { kind: 'user-not-available' });
  assert.deepStrictEqual(Copilot.approvalDecision('whatever', shell), { kind: 'reject' }, 'an unrecognized choice rejects, never approves');
  assert.deepStrictEqual(Copilot.approvalDecision(undefined, shell), { kind: 'reject' });

  assert.deepStrictEqual(Copilot.accessDecision('full', shell), { kind: 'approve-once' }, 'full approves once, a policy never picks the wider scope');
  assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind: 'read', path: '/x' }), { kind: 'approve-once' });
  for (const kind of ['shell', 'write', 'url', 'memory', 'mcp', 'custom-tool', 'hook', 'something-new', undefined]) {
    assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind }), { kind: 'reject' }, 'read-only rejects ' + kind);
  }
  assert.strictEqual(Copilot.accessDecision('', shell), null, 'an ordinary turn gets the card');
  assert.strictEqual(Copilot.accessDecision(undefined, shell), null);
});

test('normalize: session, message, tool start+complete joined, result, unknown kinds shown', () => {
  const pending = new Map();
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.start', data: { sessionId: 's-9', selectedModel: 'auto' } }, pending),
    [{ type: 'session', sessionId: 's-9', model: 'auto' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.turn_start', data: {} }, pending), [{ type: 'thinking' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.message', data: { content: '好了' } }, pending),
    [{ type: 'assistant', text: '好了' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.message', data: { content: '', toolRequests: [{ name: 'bash' }] } }, pending), []);
  assert.deepStrictEqual(Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'bash', arguments: { command: 'ls' } } }, pending),
    [{ type: 'tool-start', useId: 't1', tool: 'Bash', rawTool: 'bash', toolInput: { command: 'ls' }, text: 'ls', detail: 'ls' }],
    'the step appears when it starts, as Claude\'s does (2026-12-22)');
  const tool = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'a.txt' } } }, pending);
  assert.deepStrictEqual(tool, [{ type: 'tool', useId: 't1', tool: 'Bash', rawTool: 'bash', toolInput: { command: 'ls' }, toolFailed: false, text: 'ls', detail: 'a.txt' }]);
  const edit = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 't2', toolName: 'edit', success: false, result: { content: 'denied' } } }, pending);
  assert.strictEqual(edit[0].tool, 'Edit');
  assert.strictEqual(edit[0].toolFailed, true, 'failed tool marked for PostToolUseFailure proxy');
  // usage absent is unknown (null), never zero-filled as if measured
  const done = Copilot.normalize({ type: 'result', sessionId: 's-9', exitCode: 0, usage: {} }, pending);
  assert.deepStrictEqual([done[0].isError, done[0].credits, done[0].premiumRequests, done[0].sessionId], [false, null, null, 's-9']);
  const credited = Copilot.normalize({ type: 'result', sessionId: 's-9', exitCode: 0, usage: { premiumRequests: 2 } }, pending);
  assert.strictEqual(credited[0].premiumRequests, 2);
  // session.idle is the SDK turn's end: a result, usage unknown (2026-12-21)
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.idle', data: { sessionId: 's-9' } }, pending),
    [{ type: 'result', isError: false, text: '', sessionId: 's-9', credits: null, premiumRequests: null, quotaExhausted: false }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.idle', data: {} }, pending)[0].sessionId, undefined,
    'the caller already knows the session it created');
  assert.strictEqual(Copilot.normalize({ type: 'session.idle', data: { error: { message: 'boom' } } }, pending)[0].isError, true,
    'an idle carrying an error is a failed result, either shape');
  // permission.requested is a question for the card, not a tool line
  assert.deepStrictEqual(Copilot.normalize({ type: 'permission.requested', data: { requestId: 'r1', permissionRequest: { kind: 'shell', fullCommandText: 'ls' } } }, pending), []);
  assert.deepStrictEqual(Copilot.normalize({ type: 'permission.completed', data: { requestId: 'r1' } }, pending), []);
  // unknown events do not vanish; known noise does
  assert.strictEqual(Copilot.normalize({ type: 'subagent.started', data: { toolCallId: 'a9', agentName: 'explore' } }, pending)[0].tool, 'Task',
    'a subagent is a Task step, as Claude\'s is (2026-12-22)');
  assert.deepStrictEqual(Copilot.normalize({ type: 'user.message', data: { content: 'x' } }, pending), []);
  assert.deepStrictEqual(Copilot.normalize(null, pending), []);
  assert.strictEqual(Copilot.normalize({ type: 'session.warning', data: { message: 'something degraded' } }, pending)[0].type, 'notice', 'a warning event is a notice, not a red error or a tool line');
  const qw = Copilot.normalize({ type: 'session.warning', data: { message: 'You have exhausted your AI Credits for this month' } }, pending)[0];
  assert.deepStrictEqual([qw.type, qw.quotaExhausted], ['error', true], 'a warning naming the quota used up stays the relay signal, not a yellow card');
  // approaching is not used up (review 2026-12-20): an 80% / approaching warning
  // stays a yellow notice and must not fire the relay as quotaExhausted
  for (const t of ['You have used 80% of your AI Credits', 'Approaching your monthly AI Credits limit', 'Warning: approaching your usage limit (80% used)', '80% of your premium requests used']) {
    const w = Copilot.normalize({ type: 'session.warning', data: { message: t } }, pending)[0];
    assert.deepStrictEqual([w.type, w.quotaExhausted], ['notice', undefined], 'approaching, not exhausted: ' + t);
  }
});

test('every session declares requestPermission, or Copilot never asks and denies (measured 2026-12-22)', () => {
  // Copilot CLI 1.0.129: without requestPermission no permission.requested
  // comes at all and a read fails as "Permission denied. The required
  // approval was not received." - with it the read is asked and runs
  for (const o of [{ cwd: '/p' }, { cwd: '/p', access: 'full' }, { cwd: '/p', access: 'read-only' }, { cwd: '/p', sessionId: 'cp-1' }, {}])
    assert.strictEqual(Copilot.sessionParams(o).requestPermission, true, 'create and resume, every access: ' + JSON.stringify(o));
});

test('Copilot bookkeeping events are not steps; acts, failures and unknown families still are (2026-12-22)', () => {
  const pending = new Map();
  // the event types one real turn sent over the wire (Copilot CLI 1.0.129)
  // that nobody did - each was a tool line before
  const quiet = [
    ['session.managed_settings_resolved', { source: 'none' }], ['session.indexed_search', {}], ['pending_messages.modified', {}],
    ['session.mcp_server_status_changed', { serverName: 'playwright', status: 'pending' }],
    ['session.mcp_server_status_changed', { serverName: 'playwright', status: 'connected', configSource: 'user' }],
    ['session.mcp_server_tools_loaded', { serverName: 'playwright', toolCount: 25 }], ['session.title_changed', { title: 't' }],
    ['commands.changed', { commands: [] }], ['session.auto_mode_resolved', { chosenModel: 'm' }], ['session.skills_loaded', { skills: [] }],
    ['session.mcp_servers_loaded', { servers: [] }], ['session.tools_updated', { model: 'm' }], ['instruction.update', { content: 'x' }],
    ['session.info', { infoType: 'search_subagent_exploration_guidance', message: 'Search-subagent exploration guidance: disabled.' }],
    ['model.call_start', { turnId: '0', model: 'm' }], ['model.model_call_started', { kind: 'model_call_started', model: 'm' }],
    ['model.call_finished', { turnId: '0', outcome: 'success' }], ['model.call_final_result', { model: 'm', result: 'success' }],
    ['session.usage_checkpoint', { totalPremiumRequests: 1 }], ['session.usage_record', {}], ['session.tool_baseline', { model: 'm' }],
    ['session.context_changed', { cwd: '/p' }], ['assistant.idle', {}], ['assistant.intent', { intent: 'Reading' }],
    ['tool.shell_output', { toolCallId: 't1', output: 'partial' }], ['sandbox.decision', { allowed: true }]];
  for (const [type, data] of quiet)
    assert.deepStrictEqual(Copilot.normalize({ type, data, id: 'x', timestamp: 't', parentId: 'p' }, pending), [], type + ' is bookkeeping, not a step');
  // still drawn: a failure in a bookkeeping family, a human-readable info,
  // subagent/skill acts, and a family nobody has seen yet
  const line = (type, data) => Copilot.normalize({ type, data }, pending);
  const mcpFail = line('session.mcp_server_status_changed', { serverName: 'github', status: 'failed' });
  assert.deepStrictEqual([mcpFail.length, mcpFail[0].type, mcpFail[0].text], [1, 'tool', 'github'], 'a bookkeeping event that went wrong is a line');
  assert.strictEqual(line('model.call_failed', { model: 'm' }).length, 1, 'a failed model call is a line');
  assert.strictEqual(line('session.info', { infoType: 'model_switched', message: 'Switched to a cheaper model' })[0].text, 'Switched to a cheaper model', 'info for a person stays');
  assert.strictEqual(line('subagent.selected', { agentName: 'explore' }).length, 1, 'subagent.* is an act');
  assert.strictEqual(line('brandnew.thing', { message: 'hi' })[0].tool, 'brandnew.thing', 'an unknown family is one line, not silence');
  // session.start / resume carrying a session id are still session facts
  assert.deepStrictEqual(line('session.start', { sessionId: 's-1', selectedModel: 'auto' }), [{ type: 'session', sessionId: 's-1', model: 'auto' }]);
  assert.deepStrictEqual(line('session.resume', { sessionId: 's-1' }), [{ type: 'session', sessionId: 's-1', model: '' }]);
  assert.deepStrictEqual(line('session.title_changed', { sessionId: 's-1', title: 't' }), [{ type: 'session', sessionId: 's-1' }], 'a session.* event naming the session is still a session fact');
});

test('a tool failure keeps the error words: error is an object {message, code} on the wire (2026-12-22)', () => {
  const pending = new Map();
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'c1', toolName: 'view', arguments: { path: '/w/a.txt' } } }, pending);
  const [t] = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c1', success: false,
    error: { message: 'Permission denied. The required approval was not received.', code: 'denied' } } }, pending);
  assert.deepStrictEqual([t.tool, t.toolFailed, t.detail], ['Read', true, 'Permission denied. The required approval was not received.']);
  const [u] = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c2', toolName: 'bash', success: false, error: { message: 'boom', code: 'E_X' } } }, pending);
  assert.strictEqual(u.detail, 'boom（E_X）', 'a code the message does not already say rides along');
  const [v] = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c3', toolName: 'bash', success: false, error: { message: 'exit 2' }, result: { content: 'partial out' } } }, pending);
  assert.strictEqual(v.detail, 'exit 2\npartial out', 'the error first, the output kept');
  const [w] = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c4', toolName: 'bash', success: false, error: 'plain' } }, pending);
  assert.strictEqual(w.detail, 'plain', 'an older string error still works');
  const [ok] = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c5', toolName: 'bash', success: true, result: { content: 'fine' } } }, pending);
  assert.deepStrictEqual([ok.toolFailed, ok.detail], [false, 'fine']);
  const sub = Copilot.normalize({ type: 'subagent.failed', data: { toolCallId: 's9', agentName: 'x', error: { message: 'sub broke' } } }, pending);
  assert.strictEqual(sub[0].detail, 'sub broke', 'a subagent failure object keeps its words too');
  assert.strictEqual(Copilot.normalize({ type: 'session.error', data: { error: { message: 'net down', code: 'ENET' } } }, pending)[0].text, 'net down（ENET）', 'session.error with only an error object');
});

test('quota errors are told from ordinary failures', () => {
  for (const t of ['AI Credits exhausted (resets in 12 hours)', 'Monthly limit reached, resets in 3 days', 'AI Credits exhausted: 0% remaining',
    "AI Credits exhausted, you can't use premium models until they reset.", "Quota exceeded: you won't be able to use premium models until next month.",
    'You have exhausted your AI Credits for this month', 'quota exceeded', 'insufficient credits', 'monthly limit reached', '額度用完了', 'You have used up your AI Credits', 'AI Credits exhausted', 'no AI Credits remaining', '100% of your AI Credits used', 'premium requests limit reached', 'You hit your usage limit', 'You reached your monthly limit', '100% of your quota used',
    // passive and reworded used-up (review 2026-12-20, third round)
    'Your AI Credits have been exhausted', 'Your monthly AI Credits are used up', 'Your usage limit has been reached', 'You have used all of your AI Credits',
    "You've used 100% of your AI Credits", 'You have 0 AI Credits remaining', 'You have no premium requests remaining', 'Your credits are exhausted. They will reset on Jan 1', 'Your AI Credits have been exhausted and will be reset on Jan 1', 'AI Credits exhausted until Jan 1', 'Your monthly limit has been reached and resets after Jan 1', 'Credits remaining: 0 (resets Jan 1)']) {
    assert.strictEqual(Copilot.isQuotaError(t), true, t);
    assert.strictEqual(Copilot.normalize({ type: 'session.error', data: { message: t } })[0].quotaExhausted, true, t);
  }
  // only actually used up counts: approaching / 80% / remaining figures are not
  // exhaustion, on a warning or an error alike (review 2026-12-20)
  for (const t of ['context length exceeded', 'tool bash failed with exit code 1', 'network timeout', 'Rate limit reached, retry in 30s', '429 too many requests', '',
    'You have used 80% of your AI Credits', 'Approaching your monthly limit', 'Approaching your AI Credits limit: 80% used',
    'AI Credits remaining: 120', '接近額度上限，已用 80%', '額度快用完了',
    // a bare limit / 100% with no quota noun is not exhaustion (red-team 2026-12-20):
    // the context window filling up, or hitting some other limit, must not cry relay
    '100% of context window used', '100% of the context window is used', 'You hit your limit', 'You have hit your limit for this tool',
    // looking ahead is a warning, not used up (review 2026-12-20, third round)
    'Running out of quota soon', 'You will be out of credits soon', 'You are about to run out of AI Credits', 'You have used 99.5% of your AI Credits',
    // a count that merely ends in 0, a rate limit, a negation, or an ordinary failure that happens to name
    // credits / quota is not used up either (review 2026-12-20, third round)
    'You have 10 premium requests remaining', 'Used 50 of 300 premium requests', 'Rate limit exceeded for premium requests, retry in 60s',
    'Rate limit hit on premium requests endpoint', 'Your quota is not exhausted', 'Monthly limit not reached yet', 'Your premium requests did not run out',
    'No AI Credits were used for this request', 'Error: maximum retries reached while checking quota', 'Timeout reached when fetching quota',
    'Insufficient permissions to read credits', 'Reached end of file while reading credits.json',
    // a decimal left is not 0; a condition or an explanation is not a report; a bare quota is a disk's or another
    // API's; a rate limit anywhere makes it a throttle
    'AI Credits remaining: 0.5', 'Credits remaining: 0.25 of 300', 'Once your premium requests have been used up, you\'ll fall back to the base model',
    'If your AI Credits are exhausted, additional usage is billed', 'When your monthly limit has been reached, Copilot switches to the included model',
    'Check whether your quota has been exceeded', 'Secondary rate limit; your quota was exceeded for this minute', 'The file quota was exceeded on disk', 'Your AI Credits have been exhausted?', '額度用完了？',
    // asides, predictions, throttles and other quotas (review 2026-12-20, third round)
    'You can keep using premium models until your AI Credits are exhausted.', 'Before your AI Credits are exhausted, consider enabling additional usage.',
    'By the time your AI Credits are exhausted, you will be notified', 'At your current pace, you will have used 100% of your AI Credits by Jan 15.',
    'Your AI Credits are exhausted in 3 days at this rate', 'Your usage limit has been reached. Please retry after 30 seconds.',
    'Throttled: your premium requests have been exhausted for this minute.', '磁碟額度已達上限', 'The usage limit has been reached for this tool',
    'You have used 100% of your monthly limit for uploads', '0 credits left', 'Your AI Credits were exhausted last month and have been reset.']) {
    assert.strictEqual(Copilot.isQuotaError(t), false, t);
    assert.strictEqual(Copilot.normalize({ type: 'session.error', data: { message: t } })[0].quotaExhausted, false, t);
  }
  // a warning counts as used up only in the list's own wordings; the passive forms an error also takes stay a
  // heads-up on a warning (a real run-out still ends the turn in an error, which asks)
  const warn = (t) => Copilot.normalize({ type: 'session.warning', data: { message: t } }, new Map())[0];
  assert.deepStrictEqual([warn('AI Credits exhausted').type, warn('AI Credits exhausted').quotaExhausted], ['error', true]);
  assert.strictEqual(Copilot.isQuotaError('Your AI Credits have been exhausted'), true);
  assert.deepStrictEqual([warn('Your AI Credits have been exhausted').type, warn('Your AI Credits have been exhausted').quotaExhausted], ['notice', undefined]);
  const failed = Copilot.normalize({ type: 'result', sessionId: 's-1', exitCode: 1, data: { message: 'AI Credits exhausted' } });
  assert.deepStrictEqual([failed[0].isError, failed[0].quotaExhausted], [true, true]);
});

test('findCopilot: PATH search, .cmd on Windows, missing is empty', () => {
  const d = tmp();
  const home = tmp();
  fs.writeFileSync(path.join(d, 'copilot'), '#!/bin/sh\n'); fs.chmodSync(path.join(d, 'copilot'), 0o755);
  assert.ok(!Copilot.INSTALL_HINT.endsWith('。'), 'the hint takes the next sentence joined onto it: no 。。 (2026-12-11)');
  // a linux PATH splits on ':' (2026-12-11): on a Windows host the temp folder is C:\\..., whose
  // drive colon the linux split would cut - those cases only mean anything off Windows
  if (process.platform !== 'win32') {
    assert.strictEqual(Copilot.findCopilot({ PATH: [path.join(d, 'nope'), d].join(':') }, 'linux', home), path.join(d, 'copilot'), 'entries joined by the platform delimiter');
    assert.strictEqual(Copilot.findCopilot({ PATH: path.join(d, 'nope') }, 'linux', home), '');
  }
  fs.writeFileSync(path.join(d, 'copilot.cmd'), '@echo off\n');
  assert.strictEqual(Copilot.findCopilot({ PATH: d }, 'win32', home), path.join(d, 'copilot.cmd'));
  const plan = Copilot.spawnPlan('C:\\Users\\a b\\npm\\copilot.cmd', Copilot.argsFor(), 'win32', {});
  assert.strictEqual(plan.args[3], '""C:\\Users\\a b\\npm\\copilot.cmd" --headless --no-auto-update --stdio"', 'a space in the path is quoted, no shell');
  assert.deepStrictEqual(Copilot.spawnPlan('/usr/bin/copilot', [], 'linux', {}).opts, {});
});

test('syncSkills: personal + plugin skills land in ~/.agents/skills (Copilot reads it), unmarked kept', () => {
  const home = tmp();
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\n---\nrun ${CLAUDE_PLUGIN_ROOT}/x.sh');
  mk(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'hand-written, keep me');
  const r = Copilot.syncSkills(home);
  assert.deepStrictEqual(r.skipped, ['mine（目的地已有手寫或 command 轉成的同名 skill，不覆寫）'],
    'kept, with the reason said (phase 4)');
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'hand-written, keep me');
});

// A fake copilot server: tests/_fake.js fakeCopilotRpc, playing the given
// JSONL script as session.event notifications and ending on session.idle.
const fakeCopilot = (script) => fakeCopilotRpc(script, 5252);

test('a copilot conversation: session id kept across turns, usage unknown, log kept', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCopilot((p, n) => {
    if (n === 1) lines(p, [
      { type: 'session.start', data: { sessionId: 'cp-1', selectedModel: 'auto-model' } },
      { type: 'assistant.turn_start', data: {} },
      { type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'view', arguments: { path: 'a.js' } } },
      { type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'code' } } },
      { type: 'assistant.message', data: { content: '第一答' } },
      { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} },
    ]);
    else lines(p, [
      { type: 'session.resume', data: { sessionId: 'cp-1' } },
      { type: 'assistant.message', data: { content: '第二答' } },
      { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: { premiumRequests: 1 } },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  assert.strictEqual(ch.isEmpty(c), true);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(said(fake.calls[0].input), '第一問', 'the prompt travels in session.send params, not argv');
  assert.deepStrictEqual(fake.calls[0].args, Copilot.argsFor(), 'headless stdio spawn');
  assert.deepStrictEqual(fake.calls[0].sent.map((m) => m.method), ['ping', 'session.create', 'session.send'], 'the SDK handshake, in order');
  assert.strictEqual(fake.calls[0].sent[1].params.workingDirectory, d);
  assert.ok(!('sessionId' in fake.calls[0].sent[1].params), 'a first turn creates, it does not resume');
  assert.strictEqual(said(fake.calls[0].sent[2].params.prompt), '第一問');
  assert.strictEqual(c.copilotSessionId, 'cp-1');
  assert.strictEqual(c.modelSeen, 'auto-model');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['tool', 'a.js'], ['assistant', '第一答']]);
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.deepStrictEqual(c.copilotUsage, { turns: 1, credits: null, premiumRequests: null, input: 0, output: 0,
    months: { [ym]: { turns: 1, credits: null, premiumRequests: null, input: 0, output: 0, tokReported: false } } },
  'no figures reported: unknown, not zero - in the month bucket too (2026-12-11)');
  assert.ok(seen.some((e) => e.type === 'result' && e.copilotUsage && e.copilotUsage.credits === null));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await new Promise((r) => setImmediate(r));
  // resume is session.resume RPC params now, not argv (2026-12-21)
  assert.deepStrictEqual(fake.calls[1].args, Copilot.argsFor(), 'the second turn spawns the headless server, no --resume flag');
  assert.deepStrictEqual(fake.calls[1].sent.map((m) => m.method), ['ping', 'session.resume', 'session.send']);
  assert.strictEqual(fake.calls[1].sent[1].params.sessionId, 'cp-1', 'the stored session id is what resumes');
  assert.strictEqual(c.copilotUsage.turns, 2);
  assert.strictEqual(c.copilotUsage.premiumRequests, 1);

  // ask(): one turn, reply as text - what a handoff summary is made of
  assert.strictEqual(await ch.ask(c.sessionId, '摘要呢'), '第二答');

  // survives a board restart: provider, session, log, usage all read back
  const ch2 = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', homeDir: d });
  const c2 = ch2.get(c.sessionId);
  assert.strictEqual(c2.provider, 'copilot');
  assert.strictEqual(c2.copilotSessionId, 'cp-1');
  assert.strictEqual(c2.copilotUsage.turns, 3);
  assert.strictEqual(ch2.isEmpty(c2), false);
  ch.shutdown(); ch2.shutdown();
});

test('a hook-resolved non-read in the read-only integration conversation ends the turn; an ordinary turn just goes on', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCopilot((p) => {
    lines(p, [
      { type: 'session.start', data: { sessionId: 'cp-h', selectedModel: 'auto' } },
      { type: 'permission.requested', data: { requestId: 'perm-h', resolvedByHook: true, permissionRequest: { kind: 'write', fileName: 'a.txt' } } },
      { type: 'assistant.message', data: { content: '寫好了' } },
      { type: 'result', sessionId: 'cp-h', exitCode: 0, usage: {} },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const inner = ch.create(d, undefined, { provider: 'copilot' }); inner.boardInternal = true;
  assert.strictEqual(ch.accessFor(inner), 'read-only');
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true }); await new Promise((r) => setTimeout(r, 30));   // internal: as the board's ask() sends it
  assert.notStrictEqual(ch.status(inner), 'busy', 'the turn is over, not left running past the read-only promise');
  assert.strictEqual(inner.pending.size, 0, 'no card for a request already decided');
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'session.permissions.handlePendingPermissionRequest'), 'nothing answered: the hook already did');
  assert.ok(inner.log.some((x) => /hook 已經處理了一個不是讀取的動作（write）/.test(x.text || '')), JSON.stringify(inner.log));
  assert.ok(!inner.log.some((x) => x.text === '寫好了'), 'what Copilot did after it is not shown as the turn going on');
  const plain = ch.create(d, undefined, { provider: 'copilot' });
  ch.send(plain.sessionId, '改檔'); await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(ch.status(plain), 'idle');
  assert.strictEqual(plain.pending.size, 0, 'an ordinary turn: the user\'s own hook decided, no card');
  assert.ok(plain.log.some((x) => x.text === '寫好了'), JSON.stringify(plain.log));
  ch.shutdown();
});

test('own authorization in a turn: no allow/deny argv for ordinary or board-owned turns (2026-12-21)', async () => {
  // board-owned control is card policy now (accessDecision, unit-tested
  // above; answered in-turn over RPC, below), not argv flags - and the
  // integration conversation is created in manual mode so every request
  // surfaces for that policy to reject
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCopilot((p) => { lines(p, [{ type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d, defaultMode: () => 'plan' });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  assert.strictEqual(ch.accessFor(c), '');
  ch.send(c.sessionId, '看一下'); await new Promise((r) => setImmediate(r));
  assert.ok(!fake.calls[0].args.some((a) => a.startsWith('--allow') || a.startsWith('--deny')), 'no board whitelist: ' + fake.calls[0].args.join(' '));
  assert.ok(!('permissions' in fake.calls[0].sent.find((m) => m.method === 'session.create').params), 'ordinary: no mode imposed');
  const inner = ch.create(d, undefined, { provider: 'copilot' }); inner.boardInternal = true;
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true }); await new Promise((r) => setImmediate(r));   // internal: as the board's ask() sends it
  assert.deepStrictEqual(fake.calls[1].args, Copilot.argsFor(), 'integration conversation: no read-only argv flags, manual mode + policy rejection instead');
  assert.deepStrictEqual(fake.calls[1].sent.find((m) => m.method === 'session.create').params.permissions, { mode: 'manual' });
  const verify = ch.create(d, undefined, { provider: 'copilot' }); verify.boardInternal = true; verify.verifyMode = true;
  ch.send(verify.sessionId, '驗證', undefined, '', '', { internal: true }); await new Promise((r) => setImmediate(r));   // internal: as the board's ask() sends it
  assert.deepStrictEqual(fake.calls[2].args, Copilot.argsFor(), 'smoke verification: allow-all via session mode, not argv');
  assert.deepStrictEqual(fake.calls[2].sent.find((m) => m.method === 'session.create').params.permissions, { mode: 'allow-all' }, 'full is allow-all mode');
  ch.shutdown();
});

test('copilot not installed, pictures, queue while busy, stop, and a quota error reaching the board', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const noBin = new Channels(file, { spawn: () => { throw new Error('no'); }, copilotBin: () => '', homeDir: d });
  const c0 = noBin.create(d, undefined, { provider: 'copilot' });
  const r0 = noBin.send(c0.sessionId, 'hi');
  assert.strictEqual(r0.ok, false); assert.match(r0.error, /npm install -g @github\/copilot/);
  noBin.shutdown();

  let release;
  const quotaSeen = [];
  const fake = fakeCopilot((p, n) => {
    if (n === 1) { release = () => { lines(p, [{ type: 'session.start', data: { sessionId: 'cp-2' } }, { type: 'result', sessionId: 'cp-2', exitCode: 0 }]); p.emit('exit', 0); }; return; }
    lines(p, [
      { type: 'session.error', data: { message: 'You have exhausted your AI Credits' } },
      { type: 'result', sessionId: 'cp-2', exitCode: 1, data: { message: 'You have exhausted your AI Credits' } },
    ]);
    p.emit('exit', 1);
  });
  const ch = new Channels(file, {
    spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d,
    onQuotaExhausted: (conv, text) => quotaSeen.push([conv.provider, text]),
  });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  assert.strictEqual(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]).ok, true, 'pictures staged into the workspace (2026-12-18)');
  await new Promise((r) => setImmediate(r));
  // pictures are session.send attachments now, not --attachment argv
  assert.deepStrictEqual(fake.calls[0].args, Copilot.argsFor(), 'no attachment flag on argv');
  assert.ok(!/attachments/.test(fake.calls[0].input), 'prompt does not point at a path');
  const sendParams = fake.calls[0].sent.find((m) => m.method === 'session.send').params;
  assert.strictEqual(said(sendParams.prompt), '看圖');
  assert.strictEqual(sendParams.attachments.length, 1, 'the picture rides as a native attachment');
  assert.strictEqual(sendParams.attachments[0].type, 'file');
  assert.match(sendParams.attachments[0].path, /\.session-board[\\/]attachments[\\/][0-9a-f]+\.png$/, 'the staged file, handed over by path to the SDK only');
  const q = ch.send(c.sessionId, '一');   // while busy: queued by the board, sent as the next turn
  assert.strictEqual(q.queued, true);
  release();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls.length, 2);
  assert.strictEqual(fake.calls[1].input, '一');
  ch.send(c.sessionId, '二');
  await new Promise((r) => setImmediate(r));
  assert.ok(c.log.some((x) => x.role === 'error' && /AI Credits/.test(x.text)), 'the quota error is in the log');
  assert.ok(quotaSeen.length >= 1 && quotaSeen[0][0] === 'copilot', 'the board is told the quota ran out');
  assert.strictEqual(ch.status(c), 'idle');

  // stop kills the turn and drops what was queued
  const fake2 = fakeCopilot(() => {});
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'copilot' });
  ch3.send(c3.sessionId, '跑很久');
  await new Promise((r) => setImmediate(r));
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake2.calls.length, 1, 'queued message did not go after stop');
  assert.deepStrictEqual((c3.unsent || []).map((x) => x.text), ['排隊的'], 'told as unsent, not dropped (2026-12-11)');
  ch.shutdown(); ch3.shutdown();
});

test('handoff both ways: Copilot -> Codex and Codex -> Copilot carry a summary', async () => {
  const Handoff = require('../lib/handoff');
  const d = tmp(), file = path.join(d, 'channels.json');
  // one fake CLI for both, told apart by the binary it was spawned as (tests/_fake.js, 2026-12-11);
  // its calls are recorded as each turn is spawned, so what was sent can be read straight after
  const copilotFake = fakeCopilotRpc((p, n, call) => {
    const summary = call.input.includes('交接摘要') && call.input.includes('請只回覆');
    lines(p, [
      { type: 'session.start', data: { sessionId: 'cp-h' } },
      { type: 'assistant.message', data: { content: summary ? '交接摘要：Copilot 做到一半' : 'Copilot 接到了' } },
      { type: 'result', sessionId: 'cp-h', exitCode: 0 },
    ]);
    p.emit('exit', 0);
  }, 6000);
  const codexFake = fakeCodexRpc((p, msg, call) => {
    if (!codexHandshake(p, msg, call, 1, { threadId: 'th-h' }) || msg.method !== 'turn/start') return;
    const summary = call.input.includes('交接摘要') && call.input.includes('請只回覆');
    lines(p, [
      { method: 'item/completed', params: { item: { id: 'i1', type: 'agentMessage', text: summary ? '交接摘要：Codex 做到一半' : 'Codex 接到了' } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-x', status: 'completed', error: null } } },
    ]);
  }, 6100);
  const fake = { spawn: (bin, args, opts) => (String(bin).includes('copilot') ? copilotFake : codexFake).spawn(bin, args, opts) };
  const inputs = (who) => (who === 'copilot' ? copilotFake : codexFake).calls.map((c) => c.input).join('\n');
  const ch = new Channels(file, {
    spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync,
    codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d,
  });
  const cp = ch.create(d, undefined, { provider: 'copilot', title: 'Copilot 的事' });
  ch.send(cp.sessionId, '開始做');
  await new Promise((r) => setImmediate(r));
  const r1 = await Handoff.handoffLive({
    channels: ch, summarize: (conv) => ch.ask(conv.sessionId, Handoff.SUMMARY_PROMPT),
    recentOf: (conv) => conv.log || [],
  }, { toProvider: 'codex', fromProvider: 'copilot', fromWord: 'Copilot', toWord: 'Codex', pollMs: 1 });
  assert.deepStrictEqual([r1.handed.length, r1.failed.length], [1, 0]);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));   // app-server handshake round trips before turn/start
  assert.match(inputs('codex'), /交接摘要：Copilot 做到一半/, 'the Codex continuation got the Copilot summary');
  assert.strictEqual(cp.handedOff.toProvider, 'codex');

  const cx = ch.create(d, undefined, { provider: 'codex', title: 'Codex 的事' });
  ch.send(cx.sessionId, '開始做');
  await new Promise((r) => setImmediate(r));
  const r2 = await Handoff.handoffLive({
    channels: ch, summarize: (conv) => ch.ask(conv.sessionId, Handoff.SUMMARY_PROMPT),
    recentOf: (conv) => conv.log || [],
  }, { toProvider: 'copilot', fromProvider: 'codex', fromWord: 'Codex', toWord: 'Copilot', pollMs: 1 });
  assert.strictEqual(r2.failed.length, 0);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.ok(r2.handed.some((h) => h.sid === cx.sessionId), 'the Codex conversation was handed over');
  assert.match(inputs('copilot'), /交接摘要：Codex 做到一半/, 'the Copilot continuation got the Codex summary');
  assert.strictEqual(ch.get(r2.handed.find((h) => h.sid === cx.sessionId).toSessionId).provider, 'copilot');
  ch.shutdown();
});

test('permission.requested becomes a card; once and deny return in-turn and idle completes (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  // Copilot asks before the shell step; what follows the ask in the script
  // is what it does once the board's decision lands (tests/_fake.js)
  const fake = fakeCopilot((p) => {
    lines(p, [
      { type: 'session.start', data: { sessionId: 'cp-perm', selectedModel: 'auto-model' } },
      { type: 'permission.requested', data: { requestId: 'perm-1', permissionRequest: { kind: 'shell', fullCommandText: 'rm -rf build', intention: '清掉建置產物', canOfferSessionApproval: true } } },
      { type: 'assistant.message', data: { content: '處理完了' } },
      { type: 'result', sessionId: 'cp-perm', exitCode: 0, usage: {} },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const ask = async (text) => {
    const c = ch.create(d, undefined, { provider: 'copilot' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
    ch.send(c.sessionId, text);
    await new Promise((r) => setImmediate(r));
    return { c, seen, card: seen.find((e) => e.type === 'permission') };
  };

  const once = await ask('清掉建置產物');
  assert.ok(once.card, 'the permission.requested event is a card on the page');
  assert.strictEqual(once.card.tool, 'Bash');
  assert.match(once.card.text, /rm -rf build/);
  assert.deepStrictEqual(once.card.scopes.map((s) => s.id), ['once', 'session'], 'session offered because Copilot offered it');
  assert.strictEqual(ch.status(once.c), 'waiting', 'waiting on the user, as a Claude approval');
  assert.ok(!once.c.log.some((x) => x.role === 'assistant'), 'the turn is paused at the ask, nothing after it has run');
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'session.permissions.handlePendingPermissionRequest'), 'no decision sent before the user picks');
  assert.deepStrictEqual(await ch.answer(once.c.sessionId, once.card.requestId, true, undefined, 'once'), { ok: true });
  await new Promise((r) => setImmediate(r));
  const handled = fake.calls[0].sent.find((m) => m.method === 'session.permissions.handlePendingPermissionRequest');
  assert.ok(handled, 'the decision went back to the same process, in-turn');
  assert.strictEqual(handled.params.requestId, 'perm-1', 'answering the request Copilot asked about');
  assert.deepStrictEqual(handled.params.result, { kind: 'approve-once' }, '是 (once), in Copilot\'s own words');
  assert.strictEqual(handled.params.sessionId, fake.calls[0].sent.find((m) => m.method === 'session.send').params.sessionId);
  assert.ok(once.c.log.some((x) => x.role === 'assistant' && x.text === '處理完了'), 'the turn carried on after the answer');
  assert.strictEqual(ch.status(once.c), 'idle', 'session.idle completed the turn');
  assert.ok(once.seen.some((e) => e.type === 'permission-done' && e.requestId === once.card.requestId));

  const deny = await ask('再清一次');
  assert.ok(deny.card, 'the second conversation asks too');
  assert.strictEqual(ch.status(deny.c), 'waiting');
  assert.deepStrictEqual(await ch.answer(deny.c.sessionId, deny.card.requestId, false), { ok: true });
  await new Promise((r) => setImmediate(r));
  const rejected = fake.calls[1].sent.find((m) => m.method === 'session.permissions.handlePendingPermissionRequest');
  assert.ok(rejected, 'the refusal went back in-turn too');
  assert.strictEqual(rejected.params.requestId, 'perm-1');
  assert.deepStrictEqual(rejected.params.result, { kind: 'reject' }, 'deny is reject, never a wider or narrower scope');
  assert.ok(deny.c.log.some((x) => x.role === 'assistant' && x.text === '處理完了'), 'Copilot carried on after the refusal');
  assert.strictEqual(ch.status(deny.c), 'idle');
  ch.shutdown();
});

test('normalize: usage_info is the context gauge, compaction_complete counts (2026-12-22)', () => {
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.usage_info', data: { currentTokens: 50000, tokenLimit: 200000 } }),
    [{ type: 'usage-update', used: 50000, size: 200000 }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.usage_info', data: {} }), []);
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.compaction_complete', data: {} }), [{ type: 'compaction' }]);
  assert.strictEqual(Copilot.normalize({ type: 'assistant.usage', data: { inputTokens: 10, outputTokens: 2, model: 'gpt-x' } })[0].model, 'gpt-x');
});

test('red-blue 2026-12-22: a 0 token limit wipes nothing, model_change updates the model, counts start known', () => {
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.usage_info', data: { currentTokens: 10.6, tokenLimit: 0 } }),
    [{ type: 'usage-update', used: 11, size: null }], '0 limit = not reported, rounded fill');
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.model_change', data: { selectedModel: 'gpt-y' } }),
    [{ type: 'model', model: 'gpt-y' }], 'auto-selection switch is not a tool line and not stale');
  const d = tmp(), file = path.join(d, 'c.json');
  const ch = new Channels(file, { spawn: () => { throw new Error('no'); }, copilotSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  assert.deepStrictEqual([c.compactCount, c.msgCount], [0, 0], 'a conversation the board watched from the start: 0 is known');
  ch._turnLog(c, { role: 'user', text: 'hi' }); ch._turnLog(c, { role: 'tool', text: 'x' }); ch._turnLog(c, { role: 'assistant', text: 'yo' });
  assert.strictEqual(c.msgCount, 2, 'messages counted, tools not - and not from the capped log');
  ch._save(); ch.shutdown();
  const again = new Channels(file, { spawn: () => { throw new Error('no'); }, copilotSync: noSync, homeDir: d });
  const c2 = again.get(c.sessionId);
  assert.deepStrictEqual([c2.compactCount, c2.msgCount], [0, 2], 'a known 0 survives a restart (not dropped to unknown)');
  again.shutdown();
});

test('red-blue 2026-12-22: a rejected decision keeps the card, unstick after 全部不問, missing request id, context loss said', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCopilot((p, n, call) => {
    if (n === 1) {
      lines(p, [
        { type: 'session.start', data: { sessionId: 'cp-rb', selectedModel: 'auto-model' } },
        { type: 'permission.requested', data: { requestId: 'perm-rb', permissionRequest: { kind: 'shell', fullCommandText: 'rm -rf build', canOfferSessionApproval: true } } },
        { type: 'assistant.message', data: { content: '處理完了' } },
        { type: 'result', sessionId: 'cp-rb', exitCode: 0, usage: {} },
      ]);
    } else lines(p, [
      { type: 'assistant.message', data: { content: '第' + n + '答' } },
      { type: 'result', sessionId: 'cp-rb', exitCode: 0, usage: {} },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '清掉');
  await new Promise((r) => setImmediate(r));
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card, 'card up');
  fake.calls[0].decisionError = 'unknown permission request';
  const rejected = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  assert.strictEqual(rejected.ok, false, 'a decision Copilot rejected is not reported approved');
  assert.match(rejected.error, /沒有接受/);
  assert.strictEqual(ch.status(c), 'waiting', 'the card stands, the permission is still pending server-side');
  assert.ok(c.pending.has(card.requestId), 'same card, pressable again');
  fake.calls[0].decisionError = '';
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'once'), { ok: true });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch.status(c), 'idle', 'the retry landed and the turn completed');

  // 全部不問 imposes allow-all; cancelling it unsticks in manual, marker persisted
  c.skipPermissions = true;
  ch.send(c.sessionId, '全部不問一輪');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[1].sent.find((m) => m.method === 'session.resume').params.permissions, { mode: 'allow-all' });
  assert.strictEqual(c.copilotAccess, 'full');
  const ch2 = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  assert.strictEqual(ch2.get(c.sessionId).copilotAccess, 'full', 'the unstick marker survives a board restart');
  ch2.shutdown();
  c.skipPermissions = false;
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'mode line must not promise a card while allow-all may still stand');
  ch.send(c.sessionId, '取消後一輪');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[2].sent.find((m) => m.method === 'session.resume').params.permissions, { mode: 'manual' },
    'ordinary after 全部不問: manual, every request cards, not silent allow-all');
  assert.strictEqual(c.copilotAccess, '', 'marker cleared once the unstick resume landed');
  assert.ok(c.log.some((x) => /全部不問/.test(x.text || '') && /授權卡/.test(x.text || '')), 'the unstick turn is said, not a silent downgrade');
  ch.shutdown();

  // a permission.requested with no requestId cannot be answered: fail visibly, never hang
  const fake2 = fakeCopilot((p) => {
    lines(p, [{ type: 'permission.requested', data: { permissionRequest: { kind: 'shell', fullCommandText: 'ls' } } },
      { type: 'result', sessionId: 'cp-x', exitCode: 0 }]);
    p.emit('exit', 0);
  });
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'copilot' });
  ch3.send(c3.sessionId, '跑');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch3.status(c3), 'idle', 'the turn ended instead of waiting on an unanswerable ask');
  assert.ok(c3.log.some((x) => x.role === 'error' && /沒有給請求編號/.test(x.text)), 'and said why');
  ch3.shutdown();

  // a stored id the board cannot resume by: fresh session, context loss said
  const fake3 = fakeCopilot((p) => { lines(p, [{ type: 'result', sessionId: 'cp-new', exitCode: 0 }]); p.emit('exit', 0); });
  const ch4 = new Channels(path.join(d, 'c4.json'), { spawn: fake3.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c4 = ch4.create(d, undefined, { provider: 'copilot' });
  c4.copilotSessionId = 'bad id!';
  ch4.send(c4.sessionId, '接著聊');
  await new Promise((r) => setImmediate(r));
  assert.ok(fake3.calls[0].sent.some((m) => m.method === 'session.create'), 'fresh session created');
  assert.ok(c4.log.some((x) => /接不回|不會記得前面/.test(x.text || '')), 'context loss is said, not silent');
  ch4.shutdown();
});

test('red-blue 2026-12-22: policy decision rejected ends the turn visibly; resume not-found says context loss; Windows paths ride params', async () => {
  assert.strictEqual(Copilot.sessionParams({ cwd: 'C:\\Users\\a b\\proj' }).workingDirectory, 'C:\\Users\\a b\\proj', 'a Windows path with spaces is a param, never argv');
  assert.strictEqual(Copilot.sendParams({ sessionId: 'cp-1', text: 'x', images: ['C:\\Users\\a b\\圖 1.png'] }).attachments[0].path, 'C:\\Users\\a b\\圖 1.png');
  const d = tmp();
  const fake = fakeCopilot((p, n, call) => {
    call.decisionError = 'permission service unavailable';
    lines(p, [
      { type: 'permission.requested', data: { requestId: 'perm-pol', permissionRequest: { kind: 'shell', fullCommandText: 'ls' } } },
      { type: 'result', sessionId: 'cp-pol', exitCode: 0 },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const inner = ch.create(d, undefined, { provider: 'copilot' }); inner.boardInternal = true;
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true });   // internal: as the board's ask() sends it
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch.status(inner), 'idle', 'a rejected policy decision does not hang the turn');
  assert.ok(inner.log.some((x) => x.role === 'error' && /沒有接受看板的授權決定/.test(x.text)), 'said visibly');
  ch.shutdown();

  const script = (p) => { lines(p, [{ type: 'assistant.message', content: '新對話答' }, { type: 'result', sessionId: 'cp-fresh', exitCode: 0 }]); p.emit('exit', 0); };
  script.sessionError = 'session not found';
  const fake2 = fakeCopilot(script);
  const ch2 = new Channels(path.join(d, 'c2.json'), { spawn: fake2.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  const c2 = ch2.create(d, undefined, { provider: 'copilot' });
  c2.copilotSessionId = 'cp-gone';
  ch2.send(c2.sessionId, '接著聊');
  await new Promise((r) => setImmediate(r));
  assert.ok(fake2.calls[0].sent.some((m) => m.method === 'session.create'), 'fresh session after resume not-found');
  assert.ok(c2.log.some((x) => /接不回來了/.test(x.text || '') && /不會記得前面/.test(x.text || '')), 'context loss said before the fresh answer');
  ch2.shutdown();
});

test('a message sent while Copilot is signed out: said as where to sign in, not as its English error (measured 2026-12-27, CLI 1.0.129)', () => {
  // what the real CLI sent, with no sign-in to be found
  const real = { type: 'session.error', data: { errorType: 'authentication', errorCode: 'no_account', message: 'This session is not signed in.', remediation: 'sign_in', originatingMessageId: 'x' } };
  assert.deepStrictEqual(Copilot.normalize(real, new Map()), [{ type: 'error', text: 'Copilot 還沒登入：到 設定 →「帳號」在 Copilot 那一列按「登入」，再把訊息送一次', quotaExhausted: false }]);
  assert.strictEqual(Copilot.signedOutError({ remediation: 'sign_in' }), true, 'what to do about it is what tells');
  assert.strictEqual(Copilot.signedOutError({ errorType: 'authentication', errorCode: 'no_account' }), true);
  // any other error keeps Copilot's own words
  for (const d of [{ message: 'net down' }, { errorType: 'authentication', errorCode: 'token_expired', message: 'Token expired' }, { errorType: 'rate_limit', message: 'slow down' }, null, 'sign_in']) {
    assert.strictEqual(Copilot.signedOutError(d), false, JSON.stringify(d));
  }
  assert.strictEqual(Copilot.normalize({ type: 'session.error', data: { errorType: 'authentication', errorCode: 'token_expired', message: 'Token expired' } }, new Map())[0].text, 'Token expired');
  assert.match(Copilot.INSTALL_HINT, /裝好後回看板，到 設定 →「帳號」登入 Copilot/, 'the board signs it in: no terminal asked for');
  assert.ok(!Copilot.SIGN_IN_HINT.endsWith('。'));
});
