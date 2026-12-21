'use strict';
// node --test plugins/session-board/tests/copilot.test.js
// Copilot conversations (2026-12-11, stage 3): the adapter's tool whitelist and
// event normalization, and whole turns through Channels with a fake copilot
// process emitting JSONL in the documented envelope ({type, data}).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { fakeCli, fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');   // the fake process, shared (2026-12-11)
const Copilot = require('../lib/copilot');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-copilot-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('own authorization: ordinary turns carry no allow/deny flags, board-owned ones do (2026-12-21)', () => {
  for (const m of ['plan', 'dontAsk', 'default', 'acceptEdits', 'auto', 'bypassPermissions', '', 'weird']) {
    const args = Copilot.argsFor({ mode: m, sessionId: 's-1' });
    assert.ok(!args.some((a) => a.startsWith('--allow') || a.startsWith('--deny')), m + ': no permission flag: ' + args.join(' '));
    assert.ok(!args.some((a) => a.startsWith('--model')), 'no model chosen: the free plan auto-selects');
  }
  assert.strictEqual(Copilot.toolsFor, undefined, 'the board whitelist is gone, not renamed');
  assert.deepStrictEqual(Copilot.accessFlags('read-only'), ['--allow-tool=read', '--deny-tool=write,shell,url,memory'], 'integration conversation stays read-only');
  assert.deepStrictEqual(Copilot.accessFlags('full'), ['--allow-all'], 'verify / opted-in bypass runs full');
  assert.deepStrictEqual(Copilot.accessFlags('whatever'), [], 'an unknown access sends no flag');
});

test('args: json output, no-ask-user, resume by id, prompt on stdin', () => {
  assert.deepStrictEqual(Copilot.argsFor({}), ['--output-format=json', '--no-ask-user']);
  assert.deepStrictEqual(Copilot.argsFor({ sessionId: 'abc-123' }).slice(-1), ['--resume=abc-123']);
  assert.ok(!Copilot.argsFor({ sessionId: '--yolo' }).some((a) => a.includes('yolo')), 'a session id is never an option');
});

test('normalize: session, message, tool start+complete joined, result, unknown kinds shown', () => {
  const pending = new Map();
  assert.deepStrictEqual(Copilot.normalize({ type: 'session.start', data: { sessionId: 's-9', selectedModel: 'auto' } }, pending),
    [{ type: 'session', sessionId: 's-9', model: 'auto' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.turn_start', data: {} }, pending), [{ type: 'thinking' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.message', data: { content: '好了' } }, pending),
    [{ type: 'assistant', text: '好了' }]);
  assert.deepStrictEqual(Copilot.normalize({ type: 'assistant.message', data: { content: '', toolRequests: [{ name: 'bash' }] } }, pending), []);
  assert.deepStrictEqual(Copilot.normalize({ type: 'tool.execution_start', data: { toolCallId: 't1', toolName: 'bash', arguments: { command: 'ls' } } }, pending), []);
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
  // unknown events do not vanish; known noise does
  assert.strictEqual(Copilot.normalize({ type: 'subagent.started', data: { name: 'explore' } }, pending)[0].tool, 'subagent.started');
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
  const plan = Copilot.spawnPlan('C:\\Users\\a b\\npm\\copilot.cmd', ['--output-format=json'], 'win32', {});
  assert.strictEqual(plan.args[3], '""C:\\Users\\a b\\npm\\copilot.cmd" --output-format=json"', 'a space in the path is quoted, no shell');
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

// A fake copilot: tests/_fake.js fakeCli, playing the given JSONL lines and exiting.
const fakeCopilot = (script) => fakeCli(script, 5252);

test('a copilot conversation: first turn makes the session, second resumes it, usage unknown, log kept', async () => {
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
  assert.strictEqual(fake.calls[0].input, '第一問', 'the prompt travels on stdin, not argv');
  assert.ok(!fake.calls[0].args.some((a) => a.startsWith('--resume')));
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
  assert.ok(fake.calls[1].args.includes('--resume=cp-1'), 'the second turn resumes the session');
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

test('own authorization in a turn: Claude defaultMode does not gate Copilot; board-owned stays controlled (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCopilot((p) => { lines(p, [{ type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d, defaultMode: () => 'plan' });
  const c = ch.create(d, undefined, { provider: 'copilot' });
  assert.strictEqual(ch.accessFor(c), '');
  ch.send(c.sessionId, '看一下'); await new Promise((r) => setImmediate(r));
  assert.ok(!fake.calls[0].args.some((a) => a.startsWith('--allow') || a.startsWith('--deny')), 'no board whitelist: ' + fake.calls[0].args.join(' '));
  const inner = ch.create(d, undefined, { provider: 'copilot' }); inner.boardInternal = true;
  ch.send(inner.sessionId, '整合'); await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[1].args.includes('--allow-tool=read') && fake.calls[1].args.some((a) => a.startsWith('--deny-tool=write')), 'integration conversation read-only');
  const verify = ch.create(d, undefined, { provider: 'copilot' }); verify.boardInternal = true; verify.verifyMode = true;
  ch.send(verify.sessionId, '驗證'); await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[2].args.includes('--allow-all'), 'smoke verification can actually run tools/hooks');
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
  assert.ok(fake.calls[0].args.some((a) => a.startsWith('--attachment=') && /attachments/.test(a)), 'native image input'); assert.ok(!/attachments/.test(fake.calls[0].input), 'prompt does not point at a path');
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
  const copilotFake = fakeCli((p, n, call) => {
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
