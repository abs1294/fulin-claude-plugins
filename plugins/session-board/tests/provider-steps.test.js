'use strict';
require('./_nocli');
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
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
  assert.match(html, /running: true/, 'the step is tracked as running internally');
  // Claude's step row carries no status word (user screenshot 2026-12-22):
  // just "▸ Bash description", outcome read by expanding it
  assert.doesNotMatch(html, /stepMark|（執行中）|（失敗）|（被拒）/, 'no invented status mark on the step row');
});

test('background commands: each provider own signal, listed like Claude', () => {
  // Codex: unified-exec processId; pending at start, running if settled
  // with the still-running marker, completed/failed on late completion
  const p1 = new Map();
  const st = Codex.normalize('item/started', { item: { id: 'i9', type: 'commandExecution', command: 'npm run dev', processId: 'p9', status: 'inProgress' } }, p1);
  assert.deepStrictEqual(st[0].bg, { id: 'codex:p9', pending: true });
  const fg = Codex.normalize('item/completed', { item: { id: 'i9', type: 'commandExecution', command: 'npm run dev', processId: 'p9', aggregatedOutput: 'done', exitCode: 0, status: 'completed' } }, p1);
  assert.deepStrictEqual(fg[0].bg, { id: 'codex:p9', state: 'completed' });
  const still = Codex.normalize('item/completed', { item: { id: 'i10', type: 'commandExecution', command: 'npm run dev', processId: 'p10', aggregatedOutput: 'up\n[Still running in the background]', status: 'completed' } }, p1);
  assert.deepStrictEqual(still[0].bg, { id: 'codex:p10', state: 'running' });
  // no processId: no background claim
  const plain = Codex.normalize('item/started', { item: { id: 'i11', type: 'commandExecution', command: 'ls', status: 'inProgress' } }, p1);
  assert.strictEqual(plain[0].bg, undefined);

  // Copilot: mode async launch carries shellId; the completed marker ends it
  const p2 = new Map();
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'c1', toolName: 'bash', arguments: { command: 'npm run dev', mode: 'async', shellId: '7' } } }, p2);
  const launch = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c1', success: true, result: { content: 'started' } } }, p2);
  assert.deepStrictEqual(launch[0].bg, { id: 'copilot:7', state: 'running' });
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'c2', toolName: 'read_bash', arguments: { shellId: '7' } } }, p2);
  const read = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c2', success: true, result: { content: 'out\n<shellId: 7 completed with exit code 0>' } } }, p2);
  assert.deepStrictEqual(read[0].bg, { id: 'copilot:7', state: 'completed' });
  // an ordinary sync command is not a background command
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'c3', toolName: 'bash', arguments: { command: 'ls' } } }, p2);
  const sync = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'c3', success: true, result: { content: 'x\n<shellId: 8 completed with exit code 0>' } } }, p2);
  assert.strictEqual(sync[0].bg.state, 'completed');   // ends a row only if one exists; never creates one

  // Gemini: is_background launch names its Background PIDs
  const p3 = new Map();
  Gemini.normalizeAcp({ sessionUpdate: 'tool_call', toolCallId: 'g9', title: 'run_shell_command', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm run dev', is_background: true } }, p3);
  const g = Gemini.normalizeAcp({ sessionUpdate: 'tool_call_update', toolCallId: 'g9', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Background PIDs: 4242' } }] }, p3);
  assert.deepStrictEqual(g[g.length - 1].bg, { id: 'gemini:4242', state: 'running' });
});

// review 2026-12-22: the Channels side of the steps - background rows end
// with the process, an interrupted turn's open command is not "launched",
// a skill used twice is two steps, a subagent's Task step keeps its result
const { Channels } = require('../lib/chat');
const F = require('./_fake');
const tick = () => new Promise((r) => setImmediate(r));
const chTmp = () => tmpDir('sb-steps-');

test('codex: a background command row ends when the turn process ends, the conversation is not stuck in background', async () => {
  const d = chTmp();
  try {
    const fake = F.fakeCodexRpc((p, msg, call, n) => {
      if (F.codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') F.lines(p, [
        { method: 'item/started', params: { item: { id: 'i1', type: 'commandExecution', command: 'npm run dev', processId: 'p1', status: 'inProgress' } } },
        { method: 'turn/completed', params: { turn: { id: 't', status: 'completed', error: null } } },
      ]);
    });
    const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: F.noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    ch.send(c.sessionId, 'go', undefined, '', undefined, { yours: true });
    for (let i = 0; i < 40 && c.proc; i++) await tick();
    assert.strictEqual(c.proc, null);
    assert.strictEqual(c.tasks.size, 0);
    assert.notStrictEqual(ch.status(c), 'background');
    const row = ch._taskList(c).find((t) => t.id === 'codex:p1');
    assert.ok(row && row.done && row.status === 'untracked', JSON.stringify(ch._taskList(c)));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('codex: a command still open when the turn fails settles as not done, not as a background launch', async () => {
  const d = chTmp();
  try {
    const fake = F.fakeCodexRpc((p, msg, call, n) => {
      if (F.codexHandshake(p, msg, call, n, { threadId: 'th-1' }) && msg.method === 'turn/start') F.lines(p, [
        { method: 'item/started', params: { item: { id: 'i1', type: 'commandExecution', command: 'npm run dev', processId: 'p1', status: 'inProgress' } } },
        { method: 'turn/completed', params: { turn: { id: 't', status: 'interrupted', error: null } } },
      ]);
    });
    const ch = new Channels(path.join(d, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: F.noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    ch.send(c.sessionId, 'go', undefined, '', undefined, { yours: true });
    for (let i = 0; i < 40 && c.proc; i++) await tick();
    assert.ok(!ch._taskList(c).some((t) => t.id === 'codex:p1'), JSON.stringify(ch._taskList(c)));
    const step = c.log.find((x) => x.role === 'tool' && x.text === 'npm run dev');
    assert.ok(step && step.toolFailed, JSON.stringify(c.log));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('copilot: the same skill twice in a turn is two Skill steps, in either order of tool call and invoked event', () => {
  const pending = new Map();
  const tool = (id) => { Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: id, toolName: 'skill', arguments: { name: 'review' } } }, pending);
    return Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: id, success: true, result: {} } }, pending); };
  const inv = () => Copilot.normalize({ type: 'skill.invoked', data: { name: 'review', path: '/x/review/SKILL.md' } }, pending);
  const steps = [inv(), tool('s1'), tool('s2'), inv()].filter((x) => x.length).length;
  assert.strictEqual(steps, 2);
});

test('copilot: a subagent under a task tool call is one Task step that keeps the task result', () => {
  const pending = new Map();
  const a = Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'k1', toolName: 'task', arguments: { description: 'x' } } }, pending);
  const b = Copilot.normalize({ type: 'subagent.started', data: { toolCallId: 'k1', agentName: 'explore', agentDisplayName: 'Explore' } }, pending);
  const c = Copilot.normalize({ type: 'subagent.completed', data: { toolCallId: 'k1', agentName: 'explore', agentDisplayName: 'Explore' } }, pending);
  const d = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'k1', success: true, result: { content: 'sub result' } } }, pending);
  assert.strictEqual(a.length, 1); assert.deepStrictEqual(b, []); assert.deepStrictEqual(c, []);
  assert.strictEqual(d[0].useId, 'k1'); assert.strictEqual(d[0].detail, 'sub result'); assert.strictEqual(d[0].toolFailed, false);
  // a failed subagent marks the task step failed
  Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 'k2', toolName: 'task', arguments: { description: 'y' } } }, pending);
  Copilot.normalize({ type: 'subagent.failed', data: { toolCallId: 'k2', agentName: 'explore', error: 'boom' } }, pending);
  const f = Copilot.normalize({ type: 'tool.execution_complete', data: { toolCallId: 'k2', result: {} } }, pending);
  assert.strictEqual(f[0].toolFailed, true); assert.strictEqual(f[0].detail, 'boom');
});
