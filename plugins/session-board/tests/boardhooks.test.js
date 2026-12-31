'use strict';
// Board-side hook proxy, phase 1 (2026-12-18): Copilot UserPromptSubmit run
// by the board before sending, PostToolUseFailure / Codex Notification fired
// from the event stream, agent tool guard in the shim, matcher mapping and
// unknown-tool recording. Fake CLIs only; hooks are real node scripts in a
// temp home, run the way the board runs them.
const { tmpDir } = require('./_tmp');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const P = require('../lib/portability');
const B = require('../lib/boardhooks');
const A = require('../lib/assets');
const { Channels } = require('../lib/chat');
const { fakeCli, fakeCodexRpc, codexHandshake, lines } = require('./_fake');

const made = [];
const tmp = () => { const d = tmpDir('session-board-test-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const noSync = () => ({ synced: [], unchanged: [], removed: [], skipped: [], degraded: [], proxy: [], errors: [], conflicts: [] });
const tick = () => new Promise((r) => setImmediate(r));

// A home whose settings carry the given hooks; scripts written beside them.
function homeWithHooks(hooks, scripts = {}) {
  const home = tmp();
  for (const [name, body] of Object.entries(scripts)) mk(path.join(home, name), body);
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks }));
  return home;
}
const hookCmd = (home, name) => 'node "' + path.join(home, name) + '"';

test('boardhooks: UserPromptSubmit block / inject / plain stdout / exit 2 / failure does not block', () => {
  const home = homeWithHooks({
    UserPromptSubmit: [{ hooks: [
      { type: 'command', command: 'node "' + path.join(tmp(), 'x.js') + '"' },
    ] }],
  });
  // rewrite with real scripts in this home
  mk(path.join(home, 'gate.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);"
    + "if(p.prompt.includes('禁'))console.log(JSON.stringify({decision:'block',reason:'不准送'}));"
    + "else console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'注入內容'}}));});");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'gate.js') }] }],
  } }));
  const payload = (prompt) => ({ session_id: 's', cwd: home, hook_event_name: 'UserPromptSubmit', prompt });
  let r = B.runHooksSync(home, 'UserPromptSubmit', payload('禁字'), { provider: 'copilot' });
  assert.deepStrictEqual([r.blocked, r.reason], [true, '不准送']);
  r = B.runHooksSync(home, 'UserPromptSubmit', payload('好'), { provider: 'copilot' });
  assert.deepStrictEqual([r.blocked, r.contexts], [false, ['注入內容']]);

  mk(path.join(home, 'exit2.js'), "process.stderr.write('exit2 擋');process.exit(2);");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'exit2.js') }] }],
  } }));
  r = B.runHooksSync(home, 'UserPromptSubmit', payload('好'), { provider: 'copilot' });
  assert.deepStrictEqual([r.blocked, r.reason], [true, 'exit2 擋']);

  mk(path.join(home, 'boom.js'), "process.exit(1);");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'boom.js') }] }],
  } }));
  r = B.runHooksSync(home, 'UserPromptSubmit', payload('好'), { provider: 'copilot' });
  assert.strictEqual(r.blocked, false, 'a failing hook does not block by itself');
});

test('chat: Copilot send is proxied - block not sent, injection merged, log keeps own words; queued block goes unsent', async () => {
  const home = tmp();
  mk(path.join(home, 'gate.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);"
    + "if(p.prompt.includes('禁'))console.log(JSON.stringify({decision:'block',reason:'不准送'}));"
    + "else console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'注入內容'}}));});");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'gate.js') }] }],
  } }));
  const fake = fakeCli((p, n) => {
    lines(p, [{ type: 'assistant.message', data: { content: '答' + n } }, { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]);
    p.emit('exit', 0);
  });
  const ch = new Channels(path.join(home, 'channels.json'), {
    spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: home,
  });
  const c = ch.create(home, undefined, { provider: 'copilot' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });

  // blocked: not sent, no CLI call, draft kept, reason shown (the verdict
  // is async since #31: spawnSync froze the board's main thread)
  c.draft = '禁字草稿';
  ch.send(c.sessionId, '禁字', undefined, '', undefined, { yours: true });
  for (let i = 0; i < 100 && !seen.some((e) => e.type === 'error'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(fake.calls.length, 0, 'blocked prompt never reached the CLI');
  assert.strictEqual(c.draft, '禁字草稿', 'draft stays');
  assert.ok(seen.some((e) => e.type === 'error' && /不准送/.test(e.text)), 'reason shown in the conversation');
  assert.ok(!c.log.some((x) => x.role === 'user'), 'blocked prompt not logged as sent');

  // allowed: injection rides in front of what the CLI gets, log is own words
  assert.strictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }).ok, true);
  for (let i = 0; i < 100 && !fake.calls.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(fake.calls[0].input, /<hook-additional-context>\n注入內容\n<\/hook-additional-context>\n\n第一問/);
  assert.deepStrictEqual(c.log.filter((x) => x.role === 'user').map((x) => x.text), ['第一問']);
  assert.strictEqual(c.draft, '');

  // queued while busy: the proxy runs when its turn starts; a block there
  // goes to unsent and the message after it still goes
  const slow = fakeCli((p, n) => {
    if (n === 1) { setTimeout(() => { lines(p, [{ type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0); }, 30); return; }
    lines(p, [{ type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }]); p.emit('exit', 0);
  });
  const ch2 = new Channels(path.join(home, 'c2.json'), {
    spawn: slow.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: home,
  });
  const c2 = ch2.create(home, undefined, { provider: 'copilot' });
  ch2.send(c2.sessionId, '先跑');
  assert.strictEqual(ch2.send(c2.sessionId, '禁字排隊').queued, true);
  assert.strictEqual(ch2.send(c2.sessionId, '後面這則').queued, true);
  for (let i = 0; i < 150 && slow.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(slow.calls.length, 2, 'first and third ran, blocked middle did not: ' + slow.calls.map((x) => x.input));
  assert.match(slow.calls[1].input, /後面這則/);
  assert.ok((c2.unsent || []).some((x) => x.text === '禁字排隊'), 'blocked queued message told as unsent');
  // the first one refused, with another queued behind it while the hook looked: that one goes all the same (review 2027-01-01)
  const n0 = slow.calls.length; await new Promise((r) => setTimeout(r, 50));
  ch2.send(c2.sessionId, '禁字開頭'); assert.strictEqual(ch2.send(c2.sessionId, '接在它後面').queued, true);
  for (let i = 0; i < 150 && slow.calls.length === n0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match((slow.calls[n0] || { input: '' }).input, /接在它後面/); assert.strictEqual((c2.turnQueue || []).length, 0);
  ch.shutdown(); ch2.shutdown();
});

test('chat: PostToolUseFailure and Codex Notification fire from the board; context joins next prompt', async () => {
  const home = tmp();
  mk(path.join(home, 'fail.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);"
    + "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUseFailure',additionalContext:'失敗的是 '+p.tool_name}}));});");
  mk(path.join(home, 'note.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);"
    + "require('fs').appendFileSync(" + JSON.stringify(path.join(home, 'notified.txt')) + ", p.notification_type+'\\n');});");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    PostToolUseFailure: [{ matcher: 'Bash', hooks: [{ type: 'command', command: hookCmd(home, 'fail.js') }] }],
    Notification: [{ hooks: [{ type: 'command', command: hookCmd(home, 'note.js') }] }],
  } }));
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (!codexHandshake(p, msg, call, n, { threadId: 'th-1' }) || msg.method !== 'turn/start') return;
    if (n === 1) lines(p, [
      { method: 'item/completed', params: { item: { id: 'i1', type: 'commandExecution', command: 'false', exitCode: 1, aggregatedOutput: 'boom', status: 'failed' } } },
    ]);
    lines(p, [{ method: 'turn/completed', params: { turn: { id: 'turn-x', status: 'completed', error: null } } }]);
  });
  const ch = new Channels(path.join(home, 'channels.json'), {
    spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: home,
  });
  const c = ch.create(home, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '跑指令');
  for (let i = 0; i < 8; i++) await tick();
  await Promise.all(c._hookJobs || []);
  assert.deepStrictEqual(c.hookContext, ['失敗的是 Bash'], 'failure hook ran with the normalized tool name');
  assert.strictEqual(fs.readFileSync(path.join(home, 'notified.txt'), 'utf8'), 'idle_prompt\n', 'Codex Notification proxied at turn end');
  ch.send(c.sessionId, '下一則');
  for (let i = 0; i < 8; i++) await tick();
  assert.match(fake.calls[1].input, /失敗的是 Bash[\s\S]*下一則/, 'injected context joins the next prompt');
  assert.deepStrictEqual(c.hookContext, [], 'context spent once');
  ch.shutdown();
});

test('shim guard: agent tools/disallowedTools enforced only when the payload names the agent', () => {
  const home = tmp();
  mk(path.join(home, '.claude', 'agents', 'guarded.md'),
    '---\nname: guarded\ndescription: d\ntools: Read, Grep\ndisallowedTools: Bash(git push*)\n---\nbody\n');
  mk(path.join(home, '.claude', 'agents', 'open.md'), '---\nname: open\ndescription: d\n---\nbody\n');
  const restrictions = P.agentRestrictions(home);
  assert.strictEqual(restrictions.length, 1);
  assert.deepStrictEqual(restrictions[0].tools, ['Read', 'Grep']);

  const shim = path.join(home, 'hook-shim.js');
  fs.writeFileSync(shim, P.SHIM_SOURCE);
  const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
  const run = (payload) => spawnSync(process.execPath,
    [shim, '--provider', 'copilot', '--event', 'PreToolUse', '--matcher', '-', '--root', '-',
     '--guard', b64(JSON.stringify(restrictions)), '--command', '-'],
    { input: JSON.stringify(payload), encoding: 'utf8' });

  let out = run({ toolName: 'edit', agentType: 'guarded', cwd: home });
  assert.match(out.stdout, /permissionDecision":"deny"/, 'Edit outside the allowlist is blocked: ' + out.stdout);
  out = run({ toolName: 'view', agentType: 'guarded', cwd: home });
  assert.strictEqual(out.stdout.trim(), '', 'Read (view) is allowed');
  out = run({ toolName: 'bash', agentType: 'guarded', toolArgs: { command: 'git push origin' }, cwd: home });
  assert.match(out.stdout, /deny/, 'disallowed Bash scope blocked');
  out = run({ toolName: 'edit', cwd: home });
  assert.strictEqual(out.stdout.trim(), '', 'no agent named: main conversation is not bound by an agent restriction');
  out = run({ toolName: 'edit', agentType: 'open', cwd: home });
  assert.strictEqual(out.stdout.trim(), '', 'another agent is not bound either');

  // convertHooks emits the guard for every provider
  const report = { skipped: [], degraded: [], proxy: [] };
  const hooks = P.convertHooks(home, shim, report, 'gemini');
  assert.ok(hooks.gemini.BeforeTool.some((g) => /--guard/.test(g.hooks[0].command)), 'Gemini guard hook emitted');
});

test('matcher mapping: provider spellings fold to Claude names; unknown tools recorded into the ledger', () => {
  assert.deepStrictEqual(P.normalizeToolName('run_shell_command'), { name: 'Bash', known: true });
  assert.deepStrictEqual(P.normalizeToolName('spawn_agent'), { name: 'Agent', known: true });
  assert.deepStrictEqual(P.normalizeToolName('mcp_playwright_browser_click'), { name: 'mcp__playwright__browser_click', known: true });
  assert.deepStrictEqual(P.normalizeToolName('playwright/browser_click'), { name: 'mcp__playwright__browser_click', known: true });
  assert.deepStrictEqual(P.normalizeToolName('mcp__playwright__browser_click'), { name: 'mcp__playwright__browser_click', known: true });
  assert.strictEqual(P.normalizeToolName('frobnicate').known, false);
  assert.strictEqual(P.toolSpecMatches('Bash(git *)', 'Bash', { command: 'git status' }), true);
  assert.strictEqual(P.toolSpecMatches('mcp__pw__*', 'mcp__pw__click', {}), true);

  const home = tmp();
  assert.strictEqual(B.recordUnknownTool(home, 'codex', 'frobnicate', 'PreToolUse'), true);
  assert.strictEqual(B.recordUnknownTool(home, 'codex', 'frobnicate', 'PreToolUse'), true);
  assert.strictEqual(B.recordUnknownTool(home, 'codex', 'shell', 'PreToolUse'), false, 'known tools are not recorded');
  const unknown = B.unknownTools(home);
  assert.deepStrictEqual(unknown.map((u) => [u.provider, u.tool, u.count]), [['codex', 'frobnicate', 2]]);
  const inv = A.inventory(home, '');
  const row = inv.rows.find((r) => r.kind === 'unknown-tool' && r.name === 'frobnicate');
  assert.ok(row, 'unknown tool is a ledger row');
  assert.strictEqual(row.providers.codex.status, 'degraded');
  assert.match(row.providers.codex.reasons.join(''), /frobnicate/);
  // the shim records too, beside itself
  const shim = path.join(home, '.claude', 'session-board', 'portability', 'hook-shim.js');
  mk(shim, P.SHIM_SOURCE);
  mk(path.join(home, 'noop.js'), '');
  const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
  spawnSync(process.execPath,
    [shim, '--provider', 'gemini', '--event', 'PreToolUse', '--matcher', '-', '--root', '-',
     '--command', b64('node "' + path.join(home, 'noop.js') + '"')],
    { input: JSON.stringify({ tool_name: 'quantum_leap', cwd: home }), encoding: 'utf8' });
  assert.ok(B.unknownTools(home).some((u) => u.provider === 'gemini' && u.tool === 'quantum_leap'),
    'shim-recorded unknown tool reaches the ledger');
});

test('a hook the board runs has Claude\'s settings env, as one the CLI runs itself has - and the board\'s own PATH (measured 2026-12-27, a real agy turn)', async () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, 'env.js'), "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',"
    + "additionalContext:[process.env.BH_PERSONAL,process.env.BH_PROJECT,String(process.env.PATH).toLowerCase().includes(process.env.BH_NODE_DIR.toLowerCase()),/nowhere/.test(process.env.PATH),process.env.SESSION_BOARD_HOOK_PROXY].join('|')}}));});");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { BH_PERSONAL: 'p-1', PATH: '/nowhere' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'env.js') }] }] } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ env: { BH_PROJECT: 'j-2' } }));
  mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [path.resolve(proj).split(path.sep).join('/')]: { hasTrustDialogAccepted: true } } }));
  // (the hook runs through a shell, which may rewrite PATH in its own form: what is asked is whether node's own folder -
  // on the board's PATH, or this test could not run - is still on it, and the settings' PATH is not)
  const was = process.env.BH_NODE_DIR; process.env.BH_NODE_DIR = path.dirname(process.execPath);
  try {
    const payload = { session_id: 's', cwd: proj, hook_event_name: 'UserPromptSubmit', prompt: '好' };
    for (const provider of ['copilot', 'antigravity']) {
      const sync = B.runHooksSync(home, 'UserPromptSubmit', payload, { provider });
      assert.deepStrictEqual(sync.contexts, ['p-1|j-2|true|false|1'], provider + ', run in step');
      const later = await B.runHooks(home, 'UserPromptSubmit', payload, { provider, sequential: true });
      assert.deepStrictEqual(later.contexts, ['p-1|j-2|true|false|1'], provider + ', run aside');
    }
    // no project folder: the personal settings alone
    const bare = B.runHooksSync(home, 'UserPromptSubmit', { session_id: 's', cwd: '', hook_event_name: 'UserPromptSubmit', prompt: '好' }, { provider: 'copilot' });
    assert.deepStrictEqual(bare.contexts, ['p-1||true|false|1']);
  } finally { if (was === undefined) delete process.env.BH_NODE_DIR; else process.env.BH_NODE_DIR = was; }
});

test('a folder Claude was not told to trust: what the board runs for agy there is the personal layer alone - hooks, settings env - while the others, which ask about trust themselves, are as before', async () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, 'env.js'), "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',"
    + "additionalContext:'personal hook sees '+(process.env.BH_PERSONAL||'-')+'|'+(process.env.BH_PROJECT||'-')}}));});");
  mk(path.join(proj, 'proj.js'), "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'PROJECT HOOK RAN'}}));");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { BH_PERSONAL: 'p-1' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(home, 'env.js') }] }],
      Notification: [{ hooks: [{ type: 'command', command: hookCmd(home, 'env.js') }] }] } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ env: { BH_PROJECT: 'j-2' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd(proj, 'proj.js') }] }],
      Notification: [{ hooks: [{ type: 'command', command: hookCmd(proj, 'proj.js') }] }] } }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { BH_LOCAL: 'l-3' } }));
  const slashed = path.resolve(proj).split(path.sep).join('/');
  const trust = (yes) => mk(path.join(home, '.claude.json'), JSON.stringify({ projects: yes ? { [slashed]: { hasTrustDialogAccepted: true } } : { [slashed]: { hasTrustDialogAccepted: false } } }));
  const ask = async (provider, event) => {
    const payload = { session_id: 's', cwd: proj, hook_event_name: event, prompt: '好' };
    const a = B.runHooksSync(home, event, payload, { provider }).contexts;
    const b = (await B.runHooks(home, event, payload, { provider, sequential: true })).contexts;
    assert.deepStrictEqual(b, a, provider + ' ' + event + ': in step and aside agree');
    return a;
  };
  trust(false);
  assert.strictEqual(P.actingCwd(home, proj, 'antigravity'), '');
  assert.strictEqual(P.actingCwd(home, proj, 'copilot'), proj);
  for (const event of ['UserPromptSubmit', 'Notification']) {
    assert.deepStrictEqual(await ask('antigravity', event), ['personal hook sees p-1|-'], event + ': no project hook, no project env');
    assert.deepStrictEqual(await ask('copilot', event), ['personal hook sees p-1|j-2', 'PROJECT HOOK RAN'], event + ': Copilot as before');
  }
  assert.deepStrictEqual(B.hooksFor(home, 'UserPromptSubmit', proj, { provider: 'antigravity' }).map((h) => h.scope), ['personal']);
  assert.deepStrictEqual(P.envFor(home, P.actingCwd(home, proj, 'antigravity'), 'antigravity'), { BH_PERSONAL: 'p-1' }, 'what the agy process itself is given');
  assert.deepStrictEqual(P.envFor(home, P.actingCwd(home, proj, 'codex'), 'codex'), { BH_PERSONAL: 'p-1', BH_PROJECT: 'j-2', BH_LOCAL: 'l-3' });
  // trusted in Claude: the project layer is acted on for agy too
  trust(true);
  assert.strictEqual(P.actingCwd(home, proj, 'antigravity'), proj);
  assert.deepStrictEqual(await ask('antigravity', 'UserPromptSubmit'), ['personal hook sees p-1|j-2', 'PROJECT HOOK RAN']);
  assert.deepStrictEqual(P.envFor(home, P.actingCwd(home, proj, 'antigravity'), 'antigravity'), { BH_PERSONAL: 'p-1', BH_PROJECT: 'j-2', BH_LOCAL: 'l-3' });
  // no folder at all: nothing to hold back
  assert.strictEqual(P.actingCwd(home, '', 'antigravity'), '');
});
