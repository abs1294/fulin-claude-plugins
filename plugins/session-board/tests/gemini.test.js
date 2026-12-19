'use strict';
// node --test plugins/session-board/tests/gemini.test.js
// Gemini conversations (2026-12-18, the fourth provider): the adapter's approval
// mapping and stream-json normalization, and whole turns through Channels with a
// fake gemini process emitting the documented events. No real CLI runs here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { fakeCli, lines, noSync } = require('./_fake');
const Gemini = require('../lib/gemini');
const Portability = require('../lib/portability');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-gemini-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('approval mapping: plan read-only, default auto_edit, only bypass gets yolo (2026-12-18)', () => {
  assert.strictEqual(Gemini.approvalFor('plan'), 'plan');
  for (const m of ['default', 'acceptEdits', 'auto', 'dontAsk', '']) {
    assert.strictEqual(Gemini.approvalFor(m), 'auto_edit', m + ': edits unasked, shell refused headless');
  }
  assert.strictEqual(Gemini.approvalFor('bypassPermissions'), 'yolo');
});

test('args: stream-json, approval mode, skip-trust, resume by id, prompt never on argv', () => {
  assert.deepStrictEqual(Gemini.argsFor({ mode: 'default' }),
    ['-p', Gemini.PROMPT_TAIL, '--output-format', 'stream-json', '--approval-mode', 'auto_edit', '--skip-trust']);
  assert.deepStrictEqual(Gemini.argsFor({ mode: 'plan', sessionId: 'abc-123' }).slice(-2), ['--resume', 'abc-123']);
  assert.ok(Gemini.argsFor({ mode: 'bypassPermissions' }).includes('yolo'));
  assert.ok(!Gemini.argsFor({ sessionId: '--yolo' }).some((a) => a === '--resume'), 'a session id is never an option');
  assert.ok(!Gemini.argsFor({ model: 'gemini-2.5-pro; rm' }).includes('-m'), 'a model name is checked before argv');
  assert.deepStrictEqual(Gemini.argsFor({ model: 'gemini-2.5-pro' }).slice(-2), ['-m', 'gemini-2.5-pro']);
  // the install hint says what can actually sign in - no free promise (2026-12-18)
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
    [{ type: 'assistant', text: '第一答' }]);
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

const fakeGemini = (script) => fakeCli(script, 6262);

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
  assert.strictEqual(fake.calls[0].input, '第一問', 'the prompt travels on stdin, not argv');
  assert.ok(!fake.calls[0].args.includes('第一問'));
  assert.ok(!fake.calls[0].args.includes('--resume'));
  assert.strictEqual(fake.calls[0].cwd, d, 'cwd is the project folder (sessions are project-scoped)');
  assert.strictEqual(c.geminiSessionId, 'gm-1');
  assert.strictEqual(c.modelSeen, 'gemini-2.5-pro');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答']]);
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.deepStrictEqual(c.geminiUsage, { input: 100, cached: 10, output: 20, thoughts: 5, total: 125, turns: 1,
    months: { [ym]: { input: 100, cached: 10, output: 20, thoughts: 5, total: 125, turns: 1 } } });
  assert.ok(seen.some((e) => e.type === 'result' && e.geminiUsage && e.geminiUsage.total === 125));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[1].args.slice(-2), ['--resume', 'gm-1'], 'the second turn resumes the session');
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

test('a plan defaultMode runs plan: the mode shown is the mode that runs', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeGemini((p) => { lines(p, [{ type: 'result', status: 'success' }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, geminiBin: () => '/fake/gemini', geminiSync: noSync, homeDir: d, defaultMode: () => 'plan' });
  const c = ch.create(d, undefined, { provider: 'gemini' });
  assert.strictEqual(ch.effectiveMode(c), 'plan');
  ch.send(c.sessionId, '看一下');
  await new Promise((r) => setImmediate(r));
  const at = fake.calls[0].args.indexOf('--approval-mode');
  assert.strictEqual(fake.calls[0].args[at + 1], 'plan', 'read-only under a read-only label');
  ch.shutdown();
});

test('gemini not installed, pictures, queue while busy, stop, and a quota death reaching the board', async () => {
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
  assert.match(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'AA==' }]).error, /Gemini 對話還不支援傳圖片/);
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
