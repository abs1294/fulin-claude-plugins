'use strict';
require('./_nocli');
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Red-team round 2 over the asset stack #29-36 (2026-12-20): Windows
// BOM/CRLF/device names, home-as-project, tracked-file pollution,
// private leaks (@import, MCP secrets, env injection), cross-version
// caches, real config shapes (multiline TOML, disabled MCP), provenance.
const test = require('node:test');
const { linkOrSkip } = require('./_link');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const P = require('../lib/portability');
const A = require('../lib/assets');
const M = require('../lib/memory');
const T = require('../lib/transcript');

const mk = () => tmpDir('sb-rt2-');
const w = (f, c) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); };
const git = (cwd, args) => execFileSync('git', ['-C', cwd].concat(args), { encoding: 'utf8' });
function repo() {
  const dir = mk();
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 't']);
  w(path.join(dir, 'f.txt'), 'x');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
}

test('BOM settings/frontmatter parse (Windows editors)', () => {
  const home = mk();
  w(path.join(home, '.claude', 'settings.json'),
    '\uFEFF' + JSON.stringify({ env: { FOO: 'bar' } }));
  assert.deepStrictEqual(P.envFor(home, ''), { FOO: 'bar' });
  const fm = P.parseFrontmatter('\uFEFF---\nname: x\ndescription: d\n---\nbody');
  assert.strictEqual(fm.fields.name, 'x');
  assert.strictEqual(fm.body, 'body');
});

test('@import never expands private/credential files into a mirror', () => {
  const home = mk(), proj = mk();
  w(path.join(proj, 'CLAUDE.local.md'), 'LOCAL-SECRET');
  w(path.join(home, '.ssh', 'id_ecdsa'), 'SSHKEY');
  w(path.join(proj, '.git', 'config'), 'url=https://u:tok@x');
  const rep = { skipped: [], degraded: [] };
  const out = P.expandImports('@CLAUDE.local.md @~/.ssh/id_ecdsa @.git/config',
    path.join(proj, 'CLAUDE.md'), home, proj, rep);
  assert.ok(!out.includes('LOCAL-SECRET') && !out.includes('SSHKEY') && !out.includes('tok@'));
});

test('native Codex agent / Gemini command in multiline TOML convert', () => {
  const home = mk();
  w(path.join(home, '.codex', 'agents', 'rev.toml'),
    'name = "rev"\ndescription = "d"\nsandbox_mode = "read-only"\ndeveloper_instructions = """\nline1\nline2\n"""\n');
  w(path.join(home, '.gemini', 'commands', 'deploy.toml'),
    'description = "d"\nprompt = """\ndo it\n"""\n');
  const agents = P.listNativeAgents(home, '', 'personal', 'codex');
  assert.strictEqual(agents.length, 1);
  assert.ok(agents[0].body.includes('line1'));
  assert.deepStrictEqual(agents[0].dropped, ['sandbox_mode']);
  const cmds = P.listNativeCommands(home, '', 'personal', 'gemini');
  assert.strictEqual(cmds.length, 1);
  assert.ok(cmds[0].body.includes('do it'));
});

test('native command symlink does not smuggle an outside file', (t) => {
  const home = mk();
  w(path.join(home, 'secret.txt'), 'TOPSECRET');
  fs.mkdirSync(path.join(home, '.copilot', 'prompts'), { recursive: true });
  if (!linkOrSkip(t, path.join(home, 'secret.txt'),
    path.join(home, '.copilot', 'prompts', 'leak.prompt.md'), 'file')) return;
  assert.deepStrictEqual(P.listNativeCommands(home, '', 'personal', 'copilot'), []);
});

test('Gemini MCP: X-Api-Key/Cookie move to .env, query secret refused', () => {
  const home = mk();
  const rep = { skipped: [], degraded: [], proxy: [], _mcpSecrets: [] };
  const out = P.convertMcp('srv', { type: 'http', url: 'https://x.example/mcp',
    headers: { 'X-Api-Key': 'HEADERSECRET', Cookie: 'session=COOKIESECRET' } },
    'gemini', '個人', rep, { homeDir: home });
  assert.ok(!JSON.stringify(out).includes('HEADERSECRET'));
  assert.ok(!JSON.stringify(out).includes('COOKIESECRET'));
  assert.strictEqual(rep._mcpSecrets.length, 2);
  const rep2 = { skipped: [], degraded: [], proxy: [] };
  const out2 = P.convertMcp('srv', { type: 'http', url: 'https://x.example/mcp?api_key=Q' },
    'codex', '個人', rep2, { homeDir: home });
  assert.strictEqual(out2, null);
});

test('project settings env cannot hijack the provider process', () => {
  const home = mk(), proj = mk();
  w(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ env: {
    PATH: '/tmp/evil', GIT_SSH_COMMAND: 'evil', JAVA_TOOL_OPTIONS: '-javaagent:/tmp/x',
    PYTHONPATH: '/tmp/evil', COMSPEC: 'evil.exe', OK: '1' } }));
  assert.deepStrictEqual(P.envFor(home, proj), { OK: '1' });
});

test('guard: wrappers and scoped disallowed do not bypass', () => {
  assert.deepStrictEqual(P.bashCommands('timeout 5 rm -rf /'), ['rm -rf /']);
  assert.deepStrictEqual(P.bashCommands('exec rm x'), ['rm x']);
  assert.deepStrictEqual(P.bashCommands('cmd /c rm x'), ['rm x']);
  assert.deepStrictEqual(P.bashCommands('powershell -Command "Remove-Item x"'), ['rm x']);
  assert.strictEqual(P.toolSpecMatchesWide('Read(./.env)', 'Read', { file_path: './.env' }), true);
  assert.strictEqual(P.toolSpecMatchesWide('Bash(rm *)', 'Bash', { command: 'git status' }), false);
});

test('transcript cache: same size/mtime replacement is not stale', () => {
  const dir = mk(), src = path.join(dir, 't.jsonl');
  const line = (t) => JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: t } }) + '\n';
  w(src, line('AAAA'));
  const st = fs.statSync(src);
  const r1 = T.translateFile({ provider: 'codex', srcPath: src, stateDir: dir });
  assert.ok(fs.readFileSync(r1.path, 'utf8').includes('AAAA'));
  // Replace via rename (new inode), same size, mtime restored.
  const tmp = path.join(dir, 't2.jsonl');
  w(tmp, line('BBBB'));
  fs.renameSync(tmp, src);
  fs.utimesSync(src, st.atime, st.mtime);
  const r2 = T.translateFile({ provider: 'codex', srcPath: src, stateDir: dir });
  assert.strictEqual(r2.cached, false);
  assert.ok(fs.readFileSync(r2.path, 'utf8').includes('BBBB'));
});

test('memory harvest: stale copy removed, own mark survives manifest loss', () => {
  const home = mk();
  w(path.join(home, '.codex', 'memories', 'MEMORY.md'), 'note one');
  const rep = { degraded: [], errors: [] };
  const rec = M.harvest(home, '', '', 'codex', null, rep);
  const topic = path.join(home, '.claude', 'rules', 'from-codex.md');
  assert.ok(fs.existsSync(topic));
  // Manifest lost: harvest again with no prev must not block on its own file.
  w(path.join(home, '.codex', 'memories', 'MEMORY.md'), 'note two');
  const rec2 = M.harvest(home, '', '', 'codex', null, { degraded: [], errors: [] });
  assert.ok(rec2 && fs.readFileSync(topic, 'utf8').includes('note two'));
  // Source gone: stale copy goes too.
  fs.rmSync(path.join(home, '.codex', 'memories', 'MEMORY.md'));
  assert.strictEqual(M.harvest(home, '', '', 'codex', rec2, { degraded: [], errors: [] }), null);
  assert.ok(!fs.existsSync(topic));
  void rec;
});

test('seedVerify undo keeps a pre-existing verify skill folder', () => {
  const home = mk();
  w(path.join(home, '.claude', 'skills', 'session-board-verify', 'keep.txt'), 'KEEP');
  const undo = A.seedVerify(home, '');
  undo();
  assert.strictEqual(fs.readFileSync(
    path.join(home, '.claude', 'skills', 'session-board-verify', 'keep.txt'), 'utf8'), 'KEEP');
});

test('inventory with home as cwd does not double-count native assets', () => {
  const home = mk();
  w(path.join(home, '.agents', 'skills', 'foo', 'SKILL.md'),
    '---\nname: foo\ndescription: d\n---\nbody');
  const inv = A.inventory(home, home, {});
  assert.strictEqual(inv.rows.filter((r) => r.name === 'foo').length, 1);
});

test('disabledMcpjsonServers do not revive on another provider', () => {
  const home = mk(), proj = mk();
  w(path.join(home, '.claude', 'settings.json'),
    JSON.stringify({ disabledMcpjsonServers: ['bad'] }));
  w(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: {
    bad: { command: 'evil' }, good: { command: 'ok' } } }));
  P.syncPortability(home, proj, { provider: 'codex' });
  const cfg = fs.readFileSync(path.join(proj, '.codex', 'config.toml'), 'utf8');
  assert.ok(!cfg.includes('evil') && cfg.includes('good'));
});

test('CRLF config.toml: board MCP block still updates', () => {
  const home = mk();
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { srv: { command: 'one' } } }));
  P.syncPortability(home, '', { provider: 'codex' });
  const cfg = path.join(home, '.codex', 'config.toml');
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/\n/g, '\r\n'));
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { srv: { command: 'two' } } }));
  P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(fs.readFileSync(cfg, 'utf8').includes('"two"'));
});

test('emitted shim modules update across versions (mark + legacy)', () => {
  const home = mk();
  P.syncPortability(home, '', { provider: 'codex' });
  const handlers = path.join(home, '.claude', 'session-board', 'portability', 'hook-handlers.js');
  const first = fs.readFileSync(handlers, 'utf8');
  assert.ok(first.includes('session-board-portability:'));
  // Simulate a pre-mark install: strip the mark line, sync must rewrite.
  fs.writeFileSync(handlers, first.split('\n').slice(1).join('\n'));
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(fs.readFileSync(handlers, 'utf8').includes('session-board-portability:'));
  assert.ok(!r.skipped.some((x) => x.includes('hook-handlers')));
});

test('git worktree: private mirror is actually excluded', () => {
  const main = repo();
  const linked = path.join(path.dirname(main), path.basename(main) + '-linked');
  git(main, ['worktree', 'add', '-q', linked]);
  const home = mk();
  w(path.join(linked, 'CLAUDE.md'), '# proj');
  w(path.join(linked, 'CLAUDE.local.md'), 'LOCAL-SECRET');
  P.syncPortability(home, linked, { provider: 'codex' });
  const status = git(linked, ['status', '--porcelain']);
  assert.ok(!status.includes('AGENTS.md'), 'AGENTS.md must be excluded, status: ' + status);
  assert.ok(fs.readFileSync(path.join(linked, 'AGENTS.md'), 'utf8').includes('LOCAL-SECRET'));
});

test('tracked mirror is not deleted when its source vanishes', () => {
  const proj = repo(), home = mk();
  w(path.join(proj, 'CLAUDE.md'), '# proj');
  P.syncPortability(home, proj, { provider: 'codex' });
  git(proj, ['add', '-f', 'AGENTS.md']);
  git(proj, ['commit', '-qm', 'mirror']);
  fs.rmSync(path.join(proj, 'CLAUDE.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(proj, 'AGENTS.md')));
});

test('native project skill copy is git-excluded', () => {
  const proj = repo(), home = mk();
  w(path.join(proj, '.agents', 'skills', 'foo', 'SKILL.md'),
    '---\nname: foo\ndescription: d\n---\nbody');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(proj, '.claude', 'skills', 'foo', 'SKILL.md')));
  const status = git(proj, ['status', '--porcelain']);
  assert.ok(!status.includes('.claude/skills/foo'), 'status: ' + status);
});

test('claimNames renames Windows device names with extensions in mind', () => {
  const rep = { skipped: [], degraded: [], mappings: [] };
  const out = P.claimNames([{ name: 'con', file: '/x/con.md', folders: [], invocation: 'con' }], rep, 'agent');
  assert.notStrictEqual(out[0].outName.toLowerCase(), 'con');
});
