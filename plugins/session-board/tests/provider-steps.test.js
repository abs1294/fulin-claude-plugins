'use strict';
// node --test plugins/session-board/tests/provider-steps.test.js
// Provider steps as Claude's are drawn (2026-12-22): a tool appears when it
// starts, the same step carries its outcome, a skill is a Skill step.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Codex = require('../lib/codex');
const Copilot = require('../lib/copilot');
const Gemini = require('../lib/gemini');

test('codex: item/started is a running step, completed is the same step with its outcome', () => {
  const pending = new Map();
  const start = Codex.normalize('item/started', { item: { id: 'i1', type: 'commandExecution', command: 'npm test', status: 'inProgress' } }, pending);
  assert.strictEqual(start.length, 1);
  assert.strictEqual(start[0].type, 'tool-start');
  assert.strictEqual(start[0].useId, 'i1');
  assert.strictEqual(start[0].tool, 'Bash');
  assert.strictEqual(start[0].text, 'npm test');
  const done = Codex.normalize('item/completed', { item: { id: 'i1', type: 'commandExecution', command: 'npm test', aggregatedOutput: 'ok', exitCode: 0, status: 'completed' } }, pending);
  assert.strictEqual(done[0].type, 'tool');
  assert.strictEqual(done[0].useId, 'i1');
  assert.strictEqual(done[0].detail, 'ok');
  // reasoning/agentMessage starts are not steps
  assert.deepStrictEqual(Codex.normalize('item/started', { item: { id: 'r1', type: 'reasoning' } }, pending), [{ type: 'thinking' }]);
  assert.deepStrictEqual(Codex.normalize('item/started', { item: { id: 'a1', type: 'agentMessage', text: '' } }, pending), []);
});

test('codex: reading a skill SKILL.md is a Skill step named for the skill', () => {
  const pending = new Map();
  const item = { id: 's1', type: 'commandExecution', command: 'cat /home/u/.agents/skills/review/SKILL.md', status: 'inProgress',
    commandActions: [{ type: 'read', command: 'cat /home/u/.agents/skills/review/SKILL.md', name: 'SKILL.md', path: '/home/u/.agents/skills/review/SKILL.md' }] };
  const start = Codex.normalize('item/started', { item }, pending);
  assert.strictEqual(start[0].tool, 'Skill');
  assert.strictEqual(start[0].text, 'review');
  const done = Codex.normalize('item/completed', { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: '# review' } }, pending);
  assert.strictEqual(done[0].tool, 'Skill');
  assert.strictEqual(done[0].text, 'review');
  // an ordinary file read is not a skill
  const other = Codex.normalize('item/started', { item: { id: 's2', type: 'commandExecution', command: 'cat README.md',
    commandActions: [{ type: 'read', command: 'cat README.md', name: 'README.md', path: '/proj/README.md' }] } }, pending);
  assert.strictEqual(other[0].tool, 'Bash');
});

test('copilot: execution_start is a running step; skill.invoked is a Skill step, not doubled by the skill tool', () => {
  const pending = new Map();
  const start = Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'bash', arguments: { command: 'ls' } } }, pending);
  assert.strictEqual(start[0].type, 'tool-start');
  assert.strictEqual(start[0].tool, 'Bash');
  assert.strictEqual(start[0].text, 'ls');
  const done = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 't1', success: true, result: { content: 'a.txt' } } }, pending);
  assert.strictEqual(done[0].type, 'tool');
  assert.strictEqual(done[0].useId, 't1');
  const skill = Copilot.normalize({ type: 'skill.invoked', data: { name: 'review', path: '/home/u/.agents/skills/review/SKILL.md', content: 'x' } }, pending);
  assert.strictEqual(skill[0].type, 'tool');
  assert.strictEqual(skill[0].tool, 'Skill');
  assert.strictEqual(skill[0].text, 'review');
  // the skill tool call for the same skill does not draw a second step
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 't2', toolName: 'skill', arguments: { name: 'review' } } }, pending);
  assert.deepStrictEqual(Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 't2', success: true, result: {} } }, pending), []);
  // subagent lifecycle is one Task step
  const sub = Copilot.normalize({ type: 'subagent.started', data: { toolCallId: 'a1', agentName: 'explore', agentDisplayName: 'Explore' } }, pending);
  assert.strictEqual(sub[0].type, 'tool-start');
  assert.strictEqual(sub[0].tool, 'Task');
  const subDone = Copilot.normalize({ type: 'subagent.completed', data: { toolCallId: 'a1', agentName: 'explore', agentDisplayName: 'Explore' } }, pending);
  assert.strictEqual(subDone[0].type, 'tool');
  assert.strictEqual(subDone[0].useId, 'a1');
});

test('gemini: tool_call is a running step; activate_skill is a Skill step', () => {
  const pending = new Map();
  const start = Gemini.normalizeAcp({ sessionUpdate: 'tool_call', toolCallId: 'g1', title: 'run_shell_command', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } }, pending);
  assert.strictEqual(start[0].type, 'tool-start');
  assert.strictEqual(start[0].tool, 'Bash');
  assert.strictEqual(start[0].text, 'ls');
  const done = Gemini.normalizeAcp({ sessionUpdate: 'tool_call_update', toolCallId: 'g1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }] }, pending);
  assert.strictEqual(done[0].type, 'tool');
  assert.strictEqual(done[0].useId, 'g1');
  const skill = Gemini.normalizeAcp({ sessionUpdate: 'tool_call', toolCallId: 'g2', title: 'activate_skill', kind: 'other', status: 'in_progress', rawInput: { name: 'review' } }, pending);
  assert.strictEqual(skill[0].tool, 'Skill');
  assert.strictEqual(skill[0].text, 'review');
});

test('page: a running step updates in place on completion, never a second row', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /ev\.type === 'tool-start'/, 'the page hears a step start');
  assert.match(html, /running: true/, 'the step is marked running');
  assert.match(html, /執行中/, 'the fold says it is running');
});
