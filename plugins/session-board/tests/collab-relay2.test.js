'use strict';
require('./_nocli');
// Phase 2+3 (2026-12-22): Copilot and Gemini members get the board's
// messaging tool too, so all four providers talk through the board; the
// timeline names each side's provider from the board's own records.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/collabrelay');
const C = require('../lib/collab');
const Copilot = require('../lib/copilot');
const Gemini = require('../lib/gemini');

const entry = { command: '/usr/bin/node', args: ['/board/lib/collabrelay.js', '/data/collab-mcp-x.json'] };

test('copilot: the board tool rides session.create/resume mcpServers, local stdio, only its two tools', () => {
  const p = Copilot.sessionParams({ cwd: '/proj', mcpEntry: entry });
  assert.deepStrictEqual(p.mcpServers, {
    session_board_collab: { type: 'local', command: entry.command, args: entry.args, tools: ['board_send_message', 'board_list_members'] },
  });
  assert.ok(!('mcpServers' in Copilot.sessionParams({ cwd: '/proj' })), 'not a member: nothing injected');
});

test('gemini: the board tool rides ACP mcpServers in the stdio shape (name/command/args/env pairs)', () => {
  const p = Gemini.sessionParams({ cwd: '/proj', mcpEntry: entry });
  assert.deepStrictEqual(p.mcpServers, [{ name: 'session_board_collab', command: entry.command, args: entry.args, env: [] }]);
  assert.deepStrictEqual(Gemini.sessionParams({ cwd: '/proj' }).mcpServers, [], 'not a member: empty as before');
});

test('board tool identification: only the board server\'s two tools, never a lookalike', () => {
  assert.ok(!R.isBoardToolName('board_send_message'), 'a bare name is not identity');
  assert.ok(R.isBoardToolName('session_board_collab/board_list_members'));
  assert.ok(R.isBoardToolName('mcp_session_board_collab_board_send_message'));
  assert.ok(!R.isBoardToolName('board_send_message_evil'));
  assert.ok(!R.isBoardToolName('other_server/board_send_message'));
  assert.ok(!R.isBoardToolName('bash'));
  assert.ok(!R.isBoardToolName(''));
  // Copilot permission request shapes
  assert.ok(R.copilotBoardTool({ kind: 'mcp', serverName: 'session_board_collab', toolName: 'board_send_message' }));
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', serverName: 'evil', toolName: 'board_send_message' }), 'another server, same tool name: cards');
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', serverName: 'session_board_collab', toolName: 'board_send_message', managedApprovalRequired: true }));
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', toolName: 'session_board_collab-board_list_members' }), 'no serverName: the card');
  assert.ok(!R.copilotBoardTool({ kind: 'shell', toolName: 'board_send_message' }), 'a shell command named like the tool is not the tool');
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', toolName: 'github-create_issue' }));
  // Gemini request_permission shapes
  // the title (or a name) alone is display text any server can shape: no _meta, the card
  assert.ok(!R.geminiBoardTool({ toolCall: { title: 'mcp_session_board_collab_board_send_message' } }));
  assert.ok(!R.geminiBoardTool({ toolCall: { kind: 'read', name: 'mcp_session_board_collab_board_send_message', _meta: { 'gemini-cli': { mcp: {} } } } }));
  // Copilot without serverName (an older runtime): a prefixed tool name another server could choose is not identity
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', toolName: 'session_board_collab-board_send_message' }));
  assert.ok(!R.copilotBoardTool({ kind: 'mcp', toolName: 'mcp__session_board_collab__board_send_message' }));
  assert.ok(!R.geminiBoardTool({ toolCall: { title: 'board_list_members', kind: 'other' } }), 'bare title is not identity');
  assert.ok(R.geminiBoardTool({ toolCall: { title: 'whatever (to: X)', _meta: { 'gemini-cli': { mcp: { server_name: 'session_board_collab', tool_name: 'board_send_message' } } } } }));
  assert.ok(!R.geminiBoardTool({ toolCall: { title: 'mcp_session_board_collab_board_send_message', _meta: { 'gemini-cli': { mcp: { server_name: 'evil', tool_name: 'board_send_message' } } } } }));
  assert.ok(!R.geminiBoardTool({ toolCall: { title: 'mcp_session_board_collab_board_send_message', kind: 'execute' } }));
  assert.ok(!R.geminiBoardTool({ toolCall: { title: 'run_shell_command', rawInput: { command: 'board_send_message' } } }));
});

test('brief: Copilot/Gemini members are told to use the board tool, not that it is unwired', () => {
  for (const provider of ['copilot', 'gemini']) {
    const t = C.contactText({ id: 1 }, { owner: 'board', provider });
    assert.match(t, /board_send_message/);
    assert.doesNotMatch(t, /還沒接|下一期/);
  }
  const term = C.contactText({ id: 1 }, { owner: 'terminal' });
  assert.match(term, /只能聯絡 Claude/);
});

test('timeline: board records carry each side\'s provider, delivered from the record itself', () => {
  const members = [
    { role: '甲', name: 'S1-A', provider: 'copilot', owner: 'board' },
    { role: '乙', name: 'S1-B', provider: 'gemini', owner: 'board' },
  ];
  const records = [{ at: 1000, fromName: 'S1-A', fromRole: '甲', toName: 'S1-B', toRole: '乙', text: '好了', state: 'delivered' },
    { at: 2000, fromName: 'S1-B', fromRole: '乙', toName: 'S1-A', toRole: '甲', text: '收到', state: 'queued' }];
  const tl = R.mergeTimeline(records, [], members);
  assert.strictEqual(tl[0].delivered, true);
  assert.strictEqual(tl[0].fromProvider, 'Copilot');
  assert.strictEqual(tl[0].toProvider, 'Gemini');
  assert.strictEqual(tl[1].queued, true);
  assert.strictEqual(tl[1].fromProvider, 'Gemini');
});

const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { fakeCopilotRpc, fakeGeminiRpc, lines, noSync } = require('./_fake');
const { Channels } = require('../lib/chat');
const tick = () => new Promise((r) => setImmediate(r));

test('copilot turn: board tool injected, its permission approved once with no card; a lookalike still cards', async () => {
  const d = tmpDir('sb-relay2-cp-');
  const fake = fakeCopilotRpc((p, n) => {
    lines(p, [
      { type: 'permission.requested', data: { requestId: 'r1', permissionRequest: { kind: 'mcp', serverName: 'session_board_collab', toolName: 'board_send_message', intention: '傳訊' } } },
      { type: 'assistant.message', data: { content: '傳好了' } },
      { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} },
    ]);
    p.emit('exit', 0);
  }, 5353);
  const ch = new Channels(path.join(d, 'channels.json'), {
    spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d,
    collabMcpFor: () => entry,
  });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  ch.send(c.sessionId, '傳給乙');
  await tick(); await tick();
  const create = fake.calls[0].sent.find((m) => m.method === 'session.create');
  assert.deepStrictEqual(create.params.mcpServers.session_board_collab.tools, ['board_send_message', 'board_list_members']);
  const decision = fake.calls[0].sent.find((m) => m.method === 'session.permissions.handlePendingPermissionRequest');
  assert.ok(decision && decision.params.result.kind === 'approve-once', JSON.stringify(fake.calls[0].sent));
  assert.strictEqual(c.pending.size, 0, 'no card for the board tool');
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown(); fs.rmSync(d, { recursive: true, force: true });
});

test('gemini turn: board tool injected via ACP, its permission answered once with no card', async () => {
  const d = tmpDir('sb-relay2-gm-');
  const fake = fakeGeminiRpc((p, n) => {
    lines(p, [
      { type: 'init', session_id: 'gm-1', model: 'gemini-fake' },
      { type: 'request_permission', options: [{ optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' }, { optionId: 'cancel', kind: 'reject_once', name: 'Cancel' }],
        toolCall: { toolCallId: 't1', title: 'mcp_session_board_collab_board_send_message', kind: 'other', _meta: { 'gemini-cli': { mcp: { server_name: 'session_board_collab', tool_name: 'board_send_message' } } } } },
      { type: 'message', role: 'assistant', content: '傳好了' },
      { type: 'result', status: 'success' },
    ]);
    p.emit('exit', 0);
  }, 6363);
  const ch = new Channels(path.join(d, 'channels.json'), {
    spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d,
    collabMcpFor: () => entry,
  });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  ch.send(c.sessionId, '傳給甲');
  await tick(); await tick();
  const nw = fake.calls[0].sent.find((m) => m.method === 'session/new');
  assert.deepStrictEqual(nw.params.mcpServers, [{ name: 'session_board_collab', command: entry.command, args: entry.args, env: [] }]);
  const answer = fake.calls[0].sent.find((m) => !m.method && m.result && m.result.outcome);
  assert.ok(answer && answer.result.outcome.optionId === 'proceed_once', JSON.stringify(fake.calls[0].sent));
  assert.strictEqual(c.pending.size, 0, 'no card for the board tool');
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown(); fs.rmSync(d, { recursive: true, force: true });
});

test('a collaboration under way is told the new way once: never told - everyone; told in phase 1 - only Copilot/Gemini members', () => {
  const members = [
    { name: 'S1-A', owner: 'board', provider: 'claude' }, { name: 'S2-B', owner: 'board', provider: 'codex' },
    { name: 'S3-C', owner: 'board', provider: 'copilot' }, { name: 'S4-D', owner: 'board', provider: 'gemini' }, { name: 'S5-T', owner: 'terminal' },
  ];
  const prov = (m) => (m.owner !== 'board' ? 'claude' : m.provider);
  const names = (c) => (C.relayRebriefTargets(c, prov) || []).map((m) => m.name);
  // begun before the board tool (0.91 and earlier, no relayBriefV): every member's context still says SendMessage
  assert.deepStrictEqual(names({ state: 'active', members }), ['S1-A', 'S2-B', 'S3-C', 'S4-D', 'S5-T']);
  assert.deepStrictEqual(names({ state: 'active', members, relayBriefV: 1 }), ['S3-C', 'S4-D']);
  assert.strictEqual(C.relayRebriefTargets({ state: 'active', members, relayBriefV: C.RELAY_BRIEF_V }, prov), null);
  assert.strictEqual(C.relayRebriefTargets({ state: 'ended', members }, prov), null);
});
