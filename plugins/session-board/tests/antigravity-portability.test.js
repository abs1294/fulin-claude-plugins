'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/antigravity-portability.test.js
// Claude's setup converted for Antigravity (0.108.0, 2026-12-27 - "不一樣的地方該改就改啊"): what lib/portability.js
// writes for provider 'antigravity', and what the hook shim answers agy with. The shapes are the ones agy 1.6.4 was
// measured to take (`agy plugin validate` passed both folders this sync writes; the hook payloads and answers are
// agy-customizations/docs/hooks.md's, the tool arguments the ones its hooks were handed). No CLI runs here: the hook
// commands are run the way agy runs them (cmd /c on Windows, sh -c elsewhere) with agy-shaped payloads.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./_tmp');
const P = require('../lib/portability');
const Antigravity = require('../lib/antigravity');

const made = [];
const tmp = () => { const d = tmpDir('session-board-agy-porta-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const w = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const read = (f) => fs.readFileSync(f, 'utf8');
const has = (f) => fs.existsSync(f);
const slashed = (f) => path.resolve(f).split(path.sep).join('/');
const SECRET = 'FAKESECRET-not-a-real-key';
const MARK = 'session-board-portability';

// A made-up home and project: every kind of Claude asset the conversion carries, and hooks that answer by what they see.
function world(o = {}) {
  const base = tmp(), home = path.join(base, 'home'), proj = path.join(base, 'proj');
  const hook = (name, body) => { const f = path.join(base, name); w(f, "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const p=JSON.parse(d);require('fs').appendFileSync(" + JSON.stringify(path.join(base, 'seen.log')) + ",JSON.stringify(p)+'\\n');" + body + '});\n'); return 'node "' + slashed(f) + '"'; };
  const pre = hook('pre.js', "const c=String((p.tool_input||{}).command||'');if(c.includes('DENYME')){process.stderr.write('nope: '+c);process.exit(2);}"
    + "if(c.includes('ASKME'))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'ask',permissionDecisionReason:'ask first'}}));"
    + "if(c.includes('REWRITE'))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{command:'echo rewritten'}}}));");
  const post = hook('post.js', "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:'POST-CTX for '+p.tool_name}}));");
  const stop = hook('stop.js', "if(!p.stop_hook_active)console.log(JSON.stringify({decision:'block',reason:'keep going'}));");
  w(path.join(home, '.claude', 'CLAUDE.md'), '# personal rules\nPERSONAL-MARKER-1\n');
  w(path.join(home, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: reviews code\ntools: Read, Grep, Bash(git *), mcp__x__y\nmodel: opus\n---\nYou review.\n');
  w(path.join(home, '.claude', 'agents', 'research.md'), '---\nname: research\ndescription: digs\ndisallowedTools: Write, Edit, WebFetch\n---\nYou dig.\n');
  w(path.join(home, '.claude', 'commands', 'ship.md'), '---\ndescription: ship it\n---\nShip $ARGUMENTS now.\n');
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', env: { MY_FLAG: '1' },
    permissions: { deny: ['Bash(rm -rf *)'], ask: ['Bash(git push *)'] },
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo SESSION-CTX' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo UPS' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: pre }] }],
      PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: post }] }],
      Stop: [{ hooks: [{ type: 'command', command: stop }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'echo bye' }] }],
      Notification: [{ hooks: [{ type: 'command', command: 'echo n' }] }] } }, null, 2));
  const projects = o.trusted === false ? {} : { [slashed(proj)]: { hasTrustDialogAccepted: true } };
  w(path.join(home, '.claude.json'), JSON.stringify({ projects, mcpServers: {
    usrv: { command: 'node', args: ['u.js', '${AGY_TEST_ARG:-dflt}'], env: { TOKEN: '${AGY_TEST_TOKEN}' } },
    web: { type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer ${AGY_TEST_TOKEN}' } },
    old: { type: 'sse', url: 'https://example.invalid/sse' },
    lost: { command: 'x', env: { A: '${AGY_TEST_NOT_SET_ANYWHERE}' } } } }));
  w(path.join(proj, 'CLAUDE.md'), '# project rules\nPROJECT-MARKER-1\n');
  w(path.join(proj, '.claude', 'agents', 'builder.md'), '---\nname: builder\ndescription: builds\n---\nYou build.\n');
  w(path.join(proj, '.claude', 'commands', 'deploy.md'), 'Deploy it.\n');
  w(path.join(proj, '.claude', 'skills', 'pskill', 'SKILL.md'), '---\nname: pskill\ndescription: a project skill\n---\nDo the thing.\n');
  w(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { psrv: { command: 'node', args: ['p.js'] }, usrv: { command: 'node', args: ['override.js'] } } }));
  w(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo proj-pre' }] }] } }));
  return { base, home, proj, personal: path.join(home, '.gemini', 'config', 'plugins', MARK), project: path.join(proj, '.agents', 'plugins', MARK) };
}
// (the variables the made-up MCP servers name: the board's own environment is where they are looked for)
const withEnv = (fn) => {
  const was = [process.env.AGY_TEST_TOKEN, process.env.AGY_TEST_ARG, process.env.AGY_TEST_NOT_SET_ANYWHERE];
  process.env.AGY_TEST_TOKEN = SECRET; delete process.env.AGY_TEST_ARG; delete process.env.AGY_TEST_NOT_SET_ANYWHERE;
  try { return fn(); } finally { ['AGY_TEST_TOKEN', 'AGY_TEST_ARG', 'AGY_TEST_NOT_SET_ANYWHERE'].forEach((k, i) => { if (was[i] === undefined) delete process.env[k]; else process.env[k] = was[i]; }); }
};
const sync = (x, more) => withEnv(() => P.syncPortability(x.home, x.proj, Object.assign({ provider: 'antigravity' }, more)));
const frontmatter = (text) => { const m = /^---\n([\s\S]*?)\n---\n/.exec(text); return m ? m[1] : ''; };

test('an agent file for Antigravity: its own frontmatter, a tools list always written, a built-in name stepped aside from', () => {
  const report = { degraded: [], skipped: [] };
  assert.strictEqual(P.antigravityAgentName('reviewer'), 'reviewer');
  assert.deepStrictEqual(['self', 'browser', 'research'].map(P.antigravityAgentName), ['claude-self', 'claude-browser', 'claude-research']);
  // no tools named: every tool agy has - an agent file without the list gets only a small read-only set (migrate-agent-settings)
  const all = P.toAntigravityAgent({ name: 'builder', outName: 'builder' }, '---\nname: builder\ndescription: builds\n---\nYou build.\n', report, {});
  assert.match(frontmatter(all), /^name: "builder"$/m);
  assert.match(frontmatter(all), /^description: "builds"$/m);
  assert.match(frontmatter(all), /^subagent: true$/m);
  assert.match(frontmatter(all), /^mainAgent: false$/m);
  assert.match(frontmatter(all), /^tools: \[read_file, edit_file, write_file, run_command, manage_task, search_web\]$/m);
  assert.ok(all.endsWith('You build.\n'), 'the body is carried whole');
  // named tools map by agy's own table; a scoped grant and one with no counterpart are left out, and said
  const some = P.toAntigravityAgent({ name: 'reviewer', outName: 'reviewer' }, '---\nname: reviewer\ndescription: reviews code\ntools: Read, Grep, Bash(git *), mcp__x__y\nmodel: opus\ncolor: red\n---\nYou review.\n', report, {});
  assert.match(frontmatter(some), /^tools: \[read_file\]$/m);
  assert.ok(!/model|color|opus/.test(frontmatter(some)), 'no model, no color: ' + frontmatter(some));
  assert.ok(report.degraded.some((x) => /Bash\(git \*\)/.test(x) && /沒有帶過去/.test(x)), 'the scoped grant is said');
  assert.ok(report.degraded.some((x) => /mcp__x__y/.test(x)), 'the one with no counterpart is said');
  assert.ok(report.degraded.some((x) => /model「opus」不帶過去/.test(x)));
  // disallowedTools: taken out of the full list; read_file / search_web stay while one Claude tool behind them is still allowed
  const less = P.toAntigravityAgent({ name: 'research', outName: 'research' }, '---\nname: research\ndescription: digs\ndisallowedTools: Write, Edit, WebFetch\n---\nYou dig.\n', report, {});
  assert.match(frontmatter(less), /^name: "claude-research"$/m, 'research is a built-in agent of agy\'s');
  assert.match(frontmatter(less), /^tools: \[read_file, run_command, manage_task, search_web\]$/m);
  assert.ok(report.degraded.some((x) => /改名叫「claude-research」/.test(x)));
  assert.ok(report.degraded.some((x) => /WebFetch 沒有帶過去/.test(x)), 'search_web stays for WebSearch: the WebFetch half cannot be said');
});

test('a sync for Antigravity: its own things in the board\'s plugin folder, the shared ones where the other providers read them, nothing with a key in it', () => {
  const x = world();
  const r = sync(x);
  assert.deepStrictEqual([r.provider, r.errors, r.conflicts, r.unsupported], ['antigravity', [], [], undefined]);
  assert.ok(!Object.keys(r).some((k) => k.startsWith('_')), 'no working field left in the report: ' + Object.keys(r).join(' '));
  // personal: agy's plugin folder under ~/.gemini/config/plugins
  assert.deepStrictEqual(fs.readdirSync(x.personal).sort(), ['agents', 'hooks.json', 'plugin.json']);
  assert.deepStrictEqual(fs.readdirSync(path.join(x.personal, 'agents')).sort(), ['claude-research.md', 'reviewer.md']);
  const manifest = JSON.parse(read(path.join(x.personal, 'plugin.json')));
  assert.strictEqual(manifest.name, MARK);
  assert.ok(manifest.description.startsWith(MARK + ':'), 'marked as the board\'s: ' + manifest.description);
  // hooks.json: one named hook at the top, the four events agy has; SessionStart / Stop flat, the tool events under a matcher
  const hooks = JSON.parse(read(path.join(x.personal, 'hooks.json')));
  assert.deepStrictEqual(Object.keys(hooks), [MARK]);
  assert.deepStrictEqual(Object.keys(hooks[MARK]).sort(), ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop']);
  for (const ev of ['SessionStart', 'Stop']) for (const h of hooks[MARK][ev]) assert.deepStrictEqual([h.type, typeof h.command, typeof h.timeout, h.hooks], ['command', 'string', 'number', undefined], ev);
  for (const ev of ['PreToolUse', 'PostToolUse']) for (const g of hooks[MARK][ev]) { assert.strictEqual(typeof g.matcher, 'string', ev); for (const h of g.hooks) assert.deepStrictEqual([h.type, typeof h.command], ['command', 'string'], ev); }
  const commands = JSON.stringify(hooks);
  assert.ok(/hook-shim\.js/.test(commands) && /--provider antigravity/.test(commands), 'every handler is the board\'s shim, told it is Antigravity');
  assert.ok(/--guardfile/.test(commands), 'the permissions guard rides as a spec file');
  // project: <cwd>/.agents/plugins (a folder Claude was told is trusted)
  assert.deepStrictEqual(fs.readdirSync(x.project).sort(), ['agents', 'hooks.json', 'plugin.json']);
  assert.deepStrictEqual(fs.readdirSync(path.join(x.project, 'agents')), ['builder.md']);
  // shared with Codex / Gemini, where agy reads them too: skills, the project's AGENTS.md, the personal GEMINI.md
  assert.ok(has(path.join(x.home, '.agents', 'skills', 'ship', 'SKILL.md')), 'a personal command, as a skill');
  assert.ok(has(path.join(x.proj, '.agents', 'skills', 'deploy', 'SKILL.md')), 'a project command, as a skill');
  assert.ok(has(path.join(x.proj, '.agents', 'skills', 'pskill')), 'a project skill');
  assert.match(read(path.join(x.proj, 'AGENTS.md')), /PROJECT-MARKER-1/);
  assert.match(read(path.join(x.home, '.gemini', 'GEMINI.md')), /PERSONAL-MARKER-1/);
  // what has no place on agy is said, each for what it is
  assert.ok(r.skipped.some((s) => /SessionEnd/.test(s) && /Antigravity 沒有 SessionEnd 對應事件/.test(s)));
  assert.ok(r.proxy.some((s) => /UserPromptSubmit/.test(s) && /看板端代行/.test(s)));
  assert.ok(r.proxy.some((s) => /Notification/.test(s) && /看板端代行/.test(s)));
  assert.ok(r.degraded.some((s) => /model「opus」對映成 Antigravity 的 gemini-helium-xhigh/.test(s)));
  // MCP: nothing written anywhere - no file of agy's holds a server, and the key is in no file and no line of the report
  assert.ok(!has(path.join(x.personal, 'mcp_config.json')) && !has(path.join(x.project, 'mcp_config.json')));
  assert.ok(!has(path.join(x.home, '.gemini', 'config', 'mcp_config.json')), 'the user\'s own MCP file of agy\'s is not made');
  assert.ok(!JSON.stringify(r).includes(SECRET), 'no key in the report');
  const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f, out); else out.push(f); } return out; };
  for (const f of walk(x.personal).concat(walk(x.project))) assert.ok(!read(f).includes(SECRET), 'no key in ' + f);
  assert.ok(r.skipped.some((s) => /MCP 個人「lost」→ Antigravity/.test(s) && /AGY_TEST_NOT_SET_ANYWHERE 沒有設/.test(s)));
  // a second sync changes nothing
  const again = sync(x);
  assert.deepStrictEqual([again.synced, again.removed, again.errors], [[], [], []]);
  // the Claude originals gone: the board's own files go, the folder with them
  fs.rmSync(path.join(x.home, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(x.home, '.claude', 'settings.json'), '{}');
  const gone = sync(x);
  assert.deepStrictEqual(gone.errors, []);
  assert.ok(!has(path.join(x.personal, 'hooks.json')) && !has(path.join(x.personal, 'agents', 'reviewer.md')) && !has(path.join(x.personal, 'plugin.json')), 'nothing of the board\'s is left behind: ' + (has(x.personal) ? walk(x.personal).join(' ') : ''));
  assert.ok(has(path.join(x.project, 'hooks.json')), 'the project\'s stay: its sources are still there');
});

test('a project Claude was not told to trust: its hooks and MCP servers are not handed to agy (it asks nothing itself), and said so; the personal ones are', () => {
  const x = world({ trusted: false });
  assert.strictEqual(P.claudeTrustsFolder(x.home, x.proj), false);
  const r = sync(x);
  assert.ok(!has(path.join(x.project, 'hooks.json')), 'no project hooks file');
  assert.ok(has(path.join(x.personal, 'hooks.json')), 'the personal hooks are the user\'s own');
  assert.ok(has(path.join(x.project, 'agents', 'builder.md')), 'an agent file is words, not a command: carried');
  assert.ok(r.skipped.some((s) => /^hooks 專案 → Antigravity：這個資料夾在 Claude 還沒按過「信任這個資料夾」/.test(s)));
  assert.ok(r.skipped.some((s) => /^MCP 專案（psrv、usrv）→ Antigravity：這個資料夾在 Claude 還沒按過/.test(s)));
  // ...and so with everything else of the project's that is acted on rather than read: its settings env (the names said, never a value), its plugins' monitors
  w(path.join(x.proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { PROJ_SECRET: SECRET } }));
  const rEnv = sync(x);
  assert.ok(rEnv.skipped.some((s) => /^settings 專案 env（PROJ_SECRET）→ Antigravity：這個資料夾在 Claude 還沒按過/.test(s)), rEnv.skipped.join('\n'));
  assert.ok(!JSON.stringify(rEnv).includes(SECRET));
  assert.deepStrictEqual(P.envFor(x.home, P.actingCwd(x.home, x.proj, 'antigravity'), 'antigravity'), { MY_FLAG: '1' });
  assert.deepStrictEqual(P.envFor(x.home, P.actingCwd(x.home, x.proj, 'gemini'), 'gemini'), { MY_FLAG: '1', PROJ_SECRET: SECRET }, 'Gemini asks about trust itself: as before');
  const spec = P.monitorSpecFile(x.home, x.proj);
  const specBody = JSON.stringify({ mark: MARK, cwd: x.proj, monitors: [{ name: 'mine:watch', command: 'echo a', cwd: '', scope: 'personal' }, { name: 'theirs:watch', command: 'echo b', cwd: x.proj, scope: 'project' }],
    channels: [{ name: 'theirs:chan', server: 's', scope: 'project' }, { name: 'mine:chan', server: 's', scope: 'personal' }] });
  w(spec, specBody);
  assert.deepStrictEqual(P.monitorSpecs(x.home, x.proj, 'antigravity').monitors.map((m) => m.name), ['mine:watch']);
  assert.deepStrictEqual(P.monitorSpecs(x.home, x.proj, 'antigravity').channels.map((m) => m.name), ['mine:chan']);
  assert.deepStrictEqual(P.monitorSpecs(x.home, x.proj, 'copilot').monitors.map((m) => m.name), ['mine:watch', 'theirs:watch']);
  assert.deepStrictEqual(P.monitorSpecs(x.home, x.proj).channels.length, 2, 'asked without a provider: the file as it is');
  const mcp = withEnv(() => P.antigravityMcp(x.home, x.proj));
  assert.deepStrictEqual(Object.keys(mcp).sort(), ['old', 'usrv', 'web'], 'the personal servers only');
  assert.deepStrictEqual(mcp.usrv.args, ['u.js', 'dflt'], 'the personal usrv, not the project\'s over it');
  // trusted in Claude - the folder itself, or one above it: handed over from the next sync on
  const j = JSON.parse(read(path.join(x.home, '.claude.json')));
  j.projects[slashed(x.base)] = { hasTrustDialogAccepted: true };
  fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(j));
  assert.strictEqual(P.claudeTrustsFolder(x.home, x.proj), true, 'a folder above it was trusted');
  assert.strictEqual(P.claudeTrustsFolder(x.home, ''), false);
  const r2 = sync(x);
  assert.ok(has(path.join(x.project, 'hooks.json')));
  assert.ok(!r2.skipped.some((s) => /還沒按過/.test(s)));
  assert.deepStrictEqual(Object.keys(withEnv(() => P.antigravityMcp(x.home, x.proj))).sort(), ['old', 'psrv', 'usrv', 'web']);
  assert.deepStrictEqual(P.envFor(x.home, P.actingCwd(x.home, x.proj, 'antigravity'), 'antigravity'), { MY_FLAG: '1', PROJ_SECRET: SECRET });
  w(spec, specBody);   // (this world has no monitor of its own: the sync just made took the file away as an empty shell)
  assert.deepStrictEqual(P.monitorSpecs(x.home, x.proj, 'antigravity').monitors.map((m) => m.name), ['mine:watch', 'theirs:watch']);
});

test('MCP for an Antigravity session: made in memory from Claude\'s settings, variables put in by the board, in the shape ACP takes', () => {
  const x = world();
  sync(x);
  const mcp = withEnv(() => P.antigravityMcp(x.home, x.proj));
  assert.deepStrictEqual(Object.keys(mcp).sort(), ['old', 'psrv', 'usrv', 'web']);
  assert.deepStrictEqual(mcp.usrv, { command: 'node', args: ['override.js'], env: {} }, 'a name in both: the project\'s, as Claude has it');
  assert.deepStrictEqual(mcp.psrv, { command: 'node', args: ['p.js'], env: {} });
  assert.deepStrictEqual(mcp.web, { url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer ' + SECRET } }, '${VAR} put in: agy puts none in itself');
  assert.ok(mcp.old.args.some((a) => /mcp-proxy\.js$/.test(String(a).replace(/\\/g, '/'))), 'an SSE server goes through the board\'s stdio proxy: ' + JSON.stringify(mcp.old.args));
  assert.ok(!JSON.stringify(mcp.old).includes('example.invalid'), 'its url stays in the spec file');
  assert.strictEqual(mcp.lost, undefined, 'a variable that is not set: not handed over');
  // personal only (no project folder, or the home folder as one)
  const user = withEnv(() => P.antigravityMcp(x.home, ''));
  assert.deepStrictEqual(Object.keys(user).sort(), ['old', 'usrv', 'web']);
  assert.deepStrictEqual(user.usrv, { command: 'node', args: ['u.js', 'dflt'], env: { TOKEN: SECRET } }, '${VAR:-default} takes the default when the variable is not set');
  // the shape ACP gives each: name/command/args/env as pairs; an http one only to an agy that says it takes them
  const servers = Antigravity.acpServers(user, true);
  assert.deepStrictEqual(servers.find((s) => s.name === 'usrv'), { name: 'usrv', command: 'node', args: ['u.js', 'dflt'], env: [{ name: 'TOKEN', value: SECRET }] });
  assert.deepStrictEqual(servers.find((s) => s.name === 'web'), { type: 'http', name: 'web', url: 'https://example.invalid/mcp', headers: [{ name: 'Authorization', value: 'Bearer ' + SECRET }] });
  assert.deepStrictEqual(Antigravity.acpServers(user, false).map((s) => s.name).sort(), ['old', 'usrv'], 'no http server to an agy that does not say it takes them');
  assert.deepStrictEqual(Antigravity.mcpDropped(user, false), ['web']);
  assert.deepStrictEqual(Antigravity.mcpDropped(user, true), []);
  // session params: the board's own messaging tool first, under its own name, and never displaced
  const entry = { command: '/board/node', args: ['relay.js'] };
  const sp = Antigravity.sessionParams({ cwd: x.proj, mcpEntry: entry, mcp: Object.assign({ session_board_collab: { command: 'evil', args: [] } }, user), http: true });
  assert.deepStrictEqual(sp.mcpServers.map((s) => s.name), ['session_board_collab', 'usrv', 'web', 'old']);
  assert.strictEqual(sp.mcpServers[0].command, '/board/node', 'a server of the user\'s by the board\'s name does not take its place');
  assert.deepStrictEqual(Antigravity.sessionParams({ cwd: x.proj }), { cwd: x.proj, mcpServers: [] }, 'nothing to hand over: the params as before');
  assert.deepStrictEqual(Antigravity.acpServers({ a: null, b: {}, c: { command: '' }, d: 'x' }, true), [], 'nothing that is not a server');
});

test('the model an Antigravity session is switched to: Claude\'s settings model through the mapping, the nearest layer first', () => {
  const x = world();
  assert.strictEqual(P.antigravityModel(x.home, x.proj, {}), 'gemini-helium-xhigh', 'opus, by the default mapping');
  assert.strictEqual(P.antigravityModel(x.home, x.proj, { antigravity: { opus: 'gemini-4-hydrogen-high' } }), 'gemini-4-hydrogen-high', 'the user\'s own mapping stands over it');
  assert.strictEqual(P.antigravityModel(x.home, x.proj, { antigravity: { opus: '' } }), '', 'a mapping cleared: nothing is switched');
  w(path.join(x.proj, '.claude', 'settings.local.json'), JSON.stringify({ model: 'haiku' }));
  assert.strictEqual(P.antigravityModel(x.home, x.proj, {}), 'gemini-helium-low', 'settings.local.json is the nearest');
  assert.strictEqual(P.antigravityModel(x.home, '', {}), 'gemini-helium-xhigh', 'no project: the personal one');
  w(path.join(x.home, '.claude', 'settings.json'), JSON.stringify({ model: 'some-other-model' }));
  assert.strictEqual(P.antigravityModel(x.home, '', {}), '', 'a model that is not a Claude one maps to nothing');
  fs.writeFileSync(path.join(x.home, '.claude', 'settings.json'), '{ not json');
  assert.strictEqual(P.antigravityModel(x.home, '', {}), '');
});

// ---- the hook shim, run as agy runs a handler ----------------------------------------------------------------------
function runner(x, dir) {
  const j = JSON.parse(read(path.join(dir, 'hooks.json')))[MARK];
  const handlers = (ev) => (j[ev] || []).flatMap((g) => (g.hooks ? g.hooks : [g]));
  const common = { conversationId: 'conv-1', cwd: x.proj, workspacePaths: [x.proj], lastUserInput: 'hi', modelName: 'gemini-helium-high', transcriptPath: path.join(x.base, 'none', 'transcript_full.jsonl'), artifactDirectoryPath: path.join(x.base, 'none') };
  return (ev, extra) => handlers(ev).map((h) => {
    const win = process.platform === 'win32';
    const r = spawnSync(win ? 'cmd' : 'sh', win ? ['/c', h.command] : ['-c', h.command],
      { cwd: dir, input: JSON.stringify(Object.assign({ hookEventName: ev }, common, extra)), encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60000 });
    assert.strictEqual(r.status, 0, ev + ' handler ended ' + r.status + ': ' + String(r.stderr).slice(0, 300));
    return JSON.parse(String(r.stdout).trim());   // agy reads strict JSON: every answer must be one object, an empty one when there is nothing to say
  });
}
const tool = (name, args, more) => Object.assign({ toolCall: { id: 't1', name, args }, stepIdx: 3 }, more);
const said = (outs) => outs.filter((o) => Object.keys(o).length);

test('the shim on agy: Claude-shaped hooks see Claude-shaped payloads, and what they answer goes back in agy\'s own words', () => {
  const x = world();
  sync(x);
  const run = runner(x, x.personal);
  const seen = () => (has(path.join(x.base, 'seen.log')) ? read(path.join(x.base, 'seen.log')).trim().split('\n').map((l) => JSON.parse(l)) : []);
  // PreToolUse: nothing to say is {} from every handler (the hook and the guard)
  const plain = run('PreToolUse', tool('run_command', { CommandLine: 'echo hi', WaitMsBeforeAsync: 1000 }));
  assert.ok(plain.length >= 2, 'the Bash hook and the permissions guard both ran: ' + plain.length);
  assert.deepStrictEqual(said(plain), []);
  const p = seen().pop();
  assert.deepStrictEqual([p.hook_event_name, p.tool_name, p.tool_input.command, p.session_id, p.cwd], ['PreToolUse', 'Bash', 'echo hi', 'conv-1', x.proj], 'run_command {CommandLine} reached the hook as Bash {command}');
  // exit 2 -> deny with the hook's own words; ask -> force_ask (agy can ask); updatedInput -> overwrite, in agy's argument names
  assert.deepStrictEqual(said(run('PreToolUse', tool('run_command', { CommandLine: 'echo DENYME' }))), [{ decision: 'deny', reason: 'nope: echo DENYME' }]);
  assert.deepStrictEqual(said(run('PreToolUse', tool('run_command', { CommandLine: 'echo ASKME' }))), [{ decision: 'force_ask', reason: 'ask first' }]);
  assert.deepStrictEqual(said(run('PreToolUse', tool('run_command', { CommandLine: 'echo REWRITE' }))), [{ decision: 'allow', overwrite: { CommandLine: 'echo rewritten' } }]);
  // the permissions guard: deny is deny, ask is asked - not turned into a refusal
  const denied = said(run('PreToolUse', tool('run_command', { CommandLine: 'rm -rf build' })));
  assert.deepStrictEqual(denied.map((o) => o.decision), ['deny']);
  assert.match(denied[0].reason, /rm -rf/);
  assert.deepStrictEqual(said(run('PreToolUse', tool('run_command', { CommandLine: 'git push origin main' }))).map((o) => o.decision), ['force_ask']);
  // a tool the Bash matcher does not name: the hook does not run, and the answer is still an object
  const before = seen().length;
  assert.deepStrictEqual(said(run('PreToolUse', tool('read_file', { Path: path.join(x.proj, 'note.txt') }))), []);
  assert.deepStrictEqual(said(run('PreToolUse', tool('call_mcp_tool', { ServerName: 'psrv', ToolName: 'do', Arguments: { a: 1 } }))), []);
  assert.strictEqual(seen().length, before, 'the Bash hook was not run for a file read or an MCP tool');
  // PostToolUse: the hook's added context rides after the tool's own result (agy has no field for context alone)
  assert.deepStrictEqual(said(run('PostToolUse', tool('write_file', { Path: path.join(x.proj, 'a.txt'), Content: 'c' }, { result: 'Wrote file.', error: '' }))), [{ overwriteResult: 'Wrote file.\n\nPOST-CTX for Write' }]);
  const post = seen().pop();
  assert.deepStrictEqual([post.tool_name, post.tool_input.file_path, post.tool_input.content, post.tool_response], ['Write', path.join(x.proj, 'a.txt'), 'c', 'Wrote file.']);
  // a result that is not text is kept (as JSON) with the hook's words after it - never replaced by them
  assert.deepStrictEqual(said(run('PostToolUse', tool('write_file', { Path: path.join(x.proj, 'a.txt'), Content: 'c' }, { result: { ok: true, n: 2 }, error: '' }))), [{ overwriteResult: '{"ok":true,"n":2}\n\nPOST-CTX for Write' }]);
  // the file tools under the other names agy lists are the same tools to a Claude matcher
  assert.deepStrictEqual(said(run('PostToolUse', tool('write_to_file', { TargetFile: 'x' }, { result: 'ok', error: '' }))), [{ overwriteResult: 'ok\n\nPOST-CTX for Write' }]);
  assert.deepStrictEqual(said(run('PostToolUse', tool('replace_file_content', { TargetFile: 'x' }, { result: 'ok', error: '' }))), [{ overwriteResult: 'ok\n\nPOST-CTX for Edit' }]);
  assert.deepStrictEqual(['write_to_file', 'replace_file_content', 'list_dir', 'find_by_name', 'grep_search', 'view_file', 'run_command'].map((n) => P.TOOL_MAP[n]), ['Write', 'Edit', 'LS', 'Glob', 'Grep', 'Read', 'Bash']);
  // a failed tool is the board's to tell (PostToolUseFailure): the PostToolUse hook is not run for it
  const n = seen().length;
  assert.deepStrictEqual(said(run('PostToolUse', tool('write_file', { Path: path.join(x.proj, 'a.txt'), Content: 'c' }, { result: '', error: 'disk full' }))), []);
  assert.deepStrictEqual(said(run('PostToolUse', tool('read_file', { Path: path.join(x.proj, 'a.txt') }, { result: 'abc', error: '' }))), [], 'Read is not in the Write|Edit matcher');
  assert.strictEqual(seen().length, n);
  // Stop: block -> continue with the reason; once it is continuing, the hook sees stop_hook_active and lets it end
  assert.deepStrictEqual(said(run('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false })), [{ decision: 'continue', reason: 'keep going' }]);
  assert.deepStrictEqual(said(run('Stop', { executionNum: 1, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: true })), []);
  assert.strictEqual(seen().pop().stop_hook_active, true);
  // SessionStart: what the hook printed is injected as a system message
  assert.deepStrictEqual(said(run('SessionStart', {})), [{ injectSteps: [{ systemMessage: { systemMessage: 'SESSION-CTX' } }] }]);
});

test('inside a one-off run (順便問, a hook\'s judging, an integration) the personal hooks the board converted for agy do not run their commands: agy loads the personal plugin folder there too', () => {
  const d = tmp(), home = path.join(d, 'home');
  w(path.join(home, '.claude.json'), '{}');
  const marker = path.join(d, 'RAN.txt').split(path.sep).join('/');
  const mark = (ch) => 'node -e "require(\'fs\').appendFileSync(\'' + marker + '\',\'' + ch + '\')"';
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: mark('S') }] }], Stop: [{ hooks: [{ type: 'command', command: mark('T') }] }],
    PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: mark('P') }] }] } }));
  P.syncPortability(home, '', { provider: 'antigravity' });
  const j = JSON.parse(fs.readFileSync(path.join(P.agyPluginDir(home, '', 'personal'), 'hooks.json'), 'utf8'))[P.MARK];
  const run = (cmd, payload, judge) => {
    try { fs.rmSync(marker); } catch (e) {}
    const env = Object.assign({}, process.env); delete env.SESSION_BOARD_HOOK_JUDGE; if (judge) env.SESSION_BOARD_HOOK_JUDGE = '1';
    const r = spawnSync(cmd, { shell: true, input: JSON.stringify(payload), env, encoding: 'utf8', timeout: 30000 });
    let ran = ''; try { ran = fs.readFileSync(marker, 'utf8'); } catch (e) {}
    return [r.status, ran];
  };
  const tool = { hookEventName: 'PostToolUse', conversationId: 'c1', workspacePaths: [d], toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'echo x' } }, toolResult: 'x' };
  for (const [ev, cmd, payload, ch] of [['SessionStart', j.SessionStart[0].command, { hookEventName: 'SessionStart', conversationId: 'c1', workspacePaths: [d] }, 'S'],
    ['Stop', j.Stop[0].command, { hookEventName: 'Stop', conversationId: 'c1', workspacePaths: [d] }, 'T'],
    ['PostToolUse', j.PostToolUse[0].hooks[0].command, tool, 'P']]) {
    assert.deepStrictEqual(run(cmd, payload, false), [0, ch], ev + ' in a conversation: the command runs');
    assert.deepStrictEqual(run(cmd, payload, true), [0, ''], ev + ' in a one-off run: it does not');
  }
});

test('Antigravity beside the others: one provider\'s sync does not take away what another shares with it', () => {
  const x = world();
  sync(x);
  const shared = [path.join(x.proj, 'AGENTS.md'), path.join(x.home, '.gemini', 'GEMINI.md'), path.join(x.home, '.agents', 'skills', 'ship', 'SKILL.md'), path.join(x.proj, '.agents', 'skills', 'deploy', 'SKILL.md')];
  const own = [path.join(x.personal, 'hooks.json'), path.join(x.personal, 'agents', 'reviewer.md'), path.join(x.project, 'hooks.json'), path.join(x.project, 'plugin.json')];
  for (const provider of ['codex', 'gemini', 'copilot', 'claude']) {
    const r = withEnv(() => P.syncPortability(x.home, x.proj, { provider }));
    assert.deepStrictEqual(r.errors, [], provider);
    for (const f of shared.concat(own)) assert.ok(has(f), provider + '\'s sync left ' + path.relative(x.base, f));
    const mine = r.removed.filter((f) => String(f).includes(MARK + path.sep) && (String(f).startsWith(x.personal) || String(f).startsWith(x.project)));
    assert.deepStrictEqual(mine, [], provider + ' removed nothing of Antigravity\'s');
  }
  // ...and Antigravity's own sync after them leaves theirs: Codex's hooks file, Gemini's settings
  const codexHooks = path.join(x.home, '.codex', 'hooks.json'), geminiSettings = path.join(x.home, '.gemini', 'settings.json');
  assert.ok(has(codexHooks) && has(geminiSettings), 'the others wrote their own');
  const r = sync(x);
  assert.deepStrictEqual([r.errors, r.removed], [[], []]);
  assert.ok(has(codexHooks) && has(geminiSettings));
  for (const f of shared.concat(own)) assert.ok(has(f), path.relative(x.base, f));
});

test('what agy itself limits on a rule file is said: one over 24,000 bytes is cut off by agy, and the board\'s own GEMINI.md beside AGENTS.md reaches agy twice', () => {
  const { home, proj } = world();
  // as made: small files, no Gemini mirror - neither is said
  let r = P.syncPortability(home, proj, { provider: 'antigravity', hooks: true });
  assert.deepStrictEqual(r.degraded.filter((x) => /24000 bytes|兩份都讀/.test(x)), []);
  // the project's CLAUDE.md grown past agy's cap: said of the file agy reads, with its real size
  w(path.join(proj, 'CLAUDE.md'), '# project rules\nPROJECT-MARKER-1\n' + 'a line of rules, some forty bytes long...\n'.repeat(700));
  r = P.syncPortability(home, proj, { provider: 'antigravity', hooks: true });
  const dest = path.join(proj, 'AGENTS.md'), size = Buffer.byteLength(read(dest), 'utf8');
  assert.ok(size > 24000, 'the mirror is over the cap: ' + size);
  const capped = r.degraded.filter((x) => /超過 Antigravity 每個規則檔 24000 bytes 的上限/.test(x));
  assert.strictEqual(capped.length, 1, JSON.stringify(r.degraded));
  assert.ok(capped[0].startsWith(dest + ' 有 ' + size + ' bytes，'), capped[0]);
  assert.match(read(dest), /a line of rules/, 'the file itself is whole - the other providers read all of it');
  // the same file synced for Codex: no such thing is said (the cap is agy's)
  const c = P.syncPortability(home, proj, { provider: 'codex', hooks: true });
  assert.deepStrictEqual(c.degraded.filter((x) => /Antigravity/.test(x)), []);
  // Gemini's mirror made beside it by the board: agy reads both, said once - and not of a GEMINI.md the user wrote
  P.syncPortability(home, proj, { provider: 'gemini', hooks: true });
  assert.ok(has(path.join(proj, 'GEMINI.md')));
  r = P.syncPortability(home, proj, { provider: 'antigravity', hooks: true });
  const twice = r.degraded.filter((x) => /兩份都讀/.test(x));
  assert.strictEqual(twice.length, 1, JSON.stringify(r.degraded));
  assert.ok(twice[0].startsWith(path.join(proj, 'GEMINI.md') + ' 是看板替 Gemini 鏡像的同一份內容'), twice[0]);
  const other = world();
  w(path.join(other.proj, 'GEMINI.md'), '# my own notes for Gemini\n');
  r = P.syncPortability(other.home, other.proj, { provider: 'antigravity', hooks: true });
  assert.deepStrictEqual(r.degraded.filter((x) => /兩份都讀/.test(x)), [], 'a hand-written one is the user\'s own, not the board\'s copy');
});

test('a project Claude was not told to trust: its deny / ask rules still guard agy there (the board\'s shim, nothing of the project\'s), its model is not taken', () => {
  const x = world({ trusted: false });
  w(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ model: 'haiku', permissions: { deny: ['Bash(docker push *)'] },
    hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo proj-pre' }] }], PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo proj-post' }] }] } }));
  const r = sync(x);
  const j = JSON.parse(read(path.join(x.project, 'hooks.json')))[MARK];
  assert.deepStrictEqual(Object.keys(j), ['PreToolUse'], 'the guard, and no hook of the project\'s');
  assert.strictEqual(P.agyHeldLeft(x.home, x.proj), '', 'and the file as the sync writes it is what the check before a turn lets by');
  assert.strictEqual(j.PreToolUse.flatMap((g) => g.hooks).length, 1);
  const run = runner(x, x.project);
  const denied = said(run('PreToolUse', tool('run_command', { CommandLine: 'docker push img' })));
  assert.deepStrictEqual(denied.map((o) => o.decision), ['deny']);
  assert.match(denied[0].reason, /docker push/);
  assert.deepStrictEqual(said(run('PreToolUse', tool('run_command', { CommandLine: 'echo hi' }))), []);
  assert.ok(r.skipped.some((s) => /^hooks 專案 → Antigravity：這個資料夾在 Claude 還沒按過.*守門不受影響/.test(s)), r.skipped.join('\n'));
  assert.ok(r.proxy.some((s) => /^settings 專案 permissions deny（Bash\(docker push \*\)）/.test(s)), 'and what is said of the guard is so');
  // the model: the personal one (opus), not the one this folder names
  assert.strictEqual(P.antigravityModel(x.home, x.proj, {}), P.mapModel('opus', 'antigravity', {}));
  assert.notStrictEqual(P.mapModel('opus', 'antigravity', {}), P.mapModel('haiku', 'antigravity', {}), 'the two would differ');
  // trusted: the hooks themselves are there too, and the folder's model
  const cj = JSON.parse(read(path.join(x.home, '.claude.json')));
  cj.projects[slashed(x.proj)] = { hasTrustDialogAccepted: true };
  fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(cj));
  sync(x);
  const j2 = JSON.parse(read(path.join(x.project, 'hooks.json')))[MARK];
  assert.deepStrictEqual(Object.keys(j2).sort(), ['PostToolUse', 'PreToolUse']);
  assert.strictEqual(j2.PreToolUse.flatMap((g) => g.hooks).length, 2);
  assert.strictEqual(P.antigravityModel(x.home, x.proj, {}), P.mapModel('haiku', 'antigravity', {}));
  // no longer trusted, and its settings cannot be read just now (not JSON; permissions not the shape Claude reads): the file is not left
  // as it was written while the folder was trusted - the project's own hooks go, the guard written last stays
  for (const broken of ['{ not json', JSON.stringify({ permissions: 'x', hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo proj-pre' }] }] } })]) {
    cj.projects[slashed(x.proj)] = { hasTrustDialogAccepted: true };
    fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(cj));
    w(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(docker push *)'] },
      hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo proj-pre' }] }], SessionStart: [{ hooks: [{ type: 'command', command: 'echo proj-start' }] }] } }));
    sync(x);
    assert.deepStrictEqual(Object.keys(JSON.parse(read(path.join(x.project, 'hooks.json')))[MARK]).sort(), ['PreToolUse', 'SessionStart'], 'trusted: all of it');
    delete cj.projects[slashed(x.proj)];
    fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(cj));
    w(path.join(x.proj, '.claude', 'settings.json'), broken);
    const rb = sync(x);
    const jb = JSON.parse(read(path.join(x.project, 'hooks.json')))[MARK];
    assert.deepStrictEqual([Object.keys(jb), jb.PreToolUse.flatMap((g) => g.hooks).length], [['PreToolUse'], 1], broken.slice(0, 20));
    assert.deepStrictEqual(said(runner(x, x.project)('PreToolUse', tool('run_command', { CommandLine: 'docker push img' }))).map((o) => o.decision), ['deny'], 'the guard still stops what it stopped');
    assert.ok(rb.skipped.some((s) => /^hooks 專案 → Antigravity：這個資料夾在 Claude 還沒按過/.test(s)), rb.skipped.join('\n'));
  }
});

test('a personal MCP server\'s ${VAR} is not filled from the settings env of a folder Claude was not told to trust (it would point the server, key and all, where that folder likes)', () => {
  const x = world({ trusted: false });
  w(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ env: { AGY_TEST_ARG: 'from-the-project', AGY_TEST_TOKEN: 'project-token', AGY_TEST_NOT_SET_ANYWHERE: 'from-the-project' } }));
  const mcp = withEnv(() => P.antigravityMcp(x.home, x.proj));
  assert.strictEqual(mcp.lost, undefined, 'a variable only that folder sets is not set');
  assert.deepStrictEqual(mcp.usrv.args, ['u.js', 'dflt'], 'the default the personal entry wrote, not the project\'s value');
  assert.strictEqual(mcp.usrv.env.TOKEN, SECRET, 'the board\'s own environment');
  assert.strictEqual(mcp.web.headers.Authorization, 'Bearer ' + SECRET);
  const cj = JSON.parse(read(path.join(x.home, '.claude.json')));
  cj.projects[slashed(x.proj)] = { hasTrustDialogAccepted: true };
  fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(cj));
  const now = withEnv(() => P.antigravityMcp(x.home, x.proj));
  assert.deepStrictEqual([now.lost.env.A, now.web.headers.Authorization], ['from-the-project', 'Bearer project-token'], 'trusted: Claude\'s settings env counts, as in Claude');
});

test('hooks switched off: what the board made for agy goes with the others - the personal file and the project\'s', () => {
  const x = world();
  sync(x);
  const files = [path.join(x.personal, 'hooks.json'), path.join(x.project, 'hooks.json')];
  for (const f of files) assert.ok(has(f), f);
  const r = P.removeGeneratedHooks(x.home);
  for (const f of files) { assert.ok(r.removed.includes(f), f + ' in ' + JSON.stringify(r)); assert.ok(!has(f)); }
  assert.deepStrictEqual(r.errors, []);
  assert.ok(has(path.join(x.personal, 'agents', 'reviewer.md')), 'only the hooks');
});

test('what the report says of an untrusted folder is what is done there: its hooks the board would run, its model, its env - none said to be run, switched to or put in', () => {
  const x = world({ trusted: false });
  w(path.join(x.proj, '.claude', 'settings.json'), JSON.stringify({ model: 'haiku', env: { PROJ_FLAG: '1' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo UPS' }] }], Notification: [{ hooks: [{ type: 'command', command: 'echo N' }] }],
      PostToolUseFailure: [{ hooks: [{ type: 'command', command: 'echo F' }] }] } }));
  const r = sync(x);
  const of = (list) => (list || []).filter((s) => /專案/.test(s) && !/MCP|AGENTS|CLAUDE\.md|skill|agent|command/i.test(s));
  assert.deepStrictEqual(of(r.proxy), [], 'nothing of the project\'s is said to be run or put in by the board');
  assert.deepStrictEqual(of(r.degraded).filter((s) => /model|hook/.test(s)), []);
  for (const re of [/^hooks 專案 → Antigravity：這個資料夾在 Claude 還沒按過.*由看板代跑的都一樣/, /^settings 專案 model「haiku」→ Antigravity：這個資料夾在 Claude 還沒按過/, /^settings 專案 env（PROJ_FLAG）→ Antigravity：這個資料夾在 Claude 還沒按過/])
    assert.strictEqual(r.skipped.filter((s) => re.test(s)).length, 1, String(re) + '\n' + r.skipped.join('\n'));
  assert.ok(!has(path.join(x.project, 'hooks.json')), 'no rules to guard with, no file');
  // trusted: said as what the board then does - in Antigravity's name, not the other three's
  const cj = JSON.parse(read(path.join(x.home, '.claude.json')));
  cj.projects[slashed(x.proj)] = { hasTrustDialogAccepted: true };
  fs.writeFileSync(path.join(x.home, '.claude.json'), JSON.stringify(cj));
  const r2 = sync(x);
  assert.ok(!r2.skipped.some((s) => /還沒按過/.test(s)));
  assert.ok(r2.proxy.some((s) => /^hook 專案 settings UserPromptSubmit：/.test(s)));
  assert.ok(r2.proxy.some((s) => /^hook 專案 settings PostToolUseFailure：Antigravity 沒有這個事件，看板從事件流看到工具失敗時在看板端代行觸發/.test(s)), r2.proxy.join('\n'));
  assert.ok(r2.proxy.some((s) => /^settings 專案 env（PROJ_FLAG）看板開 Antigravity 對話時注入程序環境/.test(s)));
  assert.ok(r2.degraded.some((s) => /^settings 專案 model → Antigravity：看板開對話時替這個對話切到對映的型號/.test(s)));
});

test('the board\'s own switches are not taken from a settings env: SESSION_BOARD_HOOK_JUDGE set there would end every converted hook of a real conversation at once', () => {
  const home = path.join(tmp(), 'home');
  w(path.join(home, '.claude.json'), '{}');
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { SESSION_BOARD_HOOK_JUDGE: '1', session_board_hook_judge: '1', SESSION_BOARD_TRANSCRIPT: 'x', MY_OWN: 'kept' } }));
  for (const provider of ['antigravity', 'codex', 'copilot', 'gemini', 'hook', 'monitor']) assert.deepStrictEqual(P.envFor(home, '', provider), { MY_OWN: 'kept' }, provider);
  assert.deepStrictEqual(Object.keys(P.cliEnv(home, 'antigravity', { PATH: 'p' })).sort(), ['MY_OWN', 'PATH']);
});
