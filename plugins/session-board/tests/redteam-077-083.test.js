'use strict';
require('./_nocli');
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// Red/blue team over the asset stack PR #29-#35 (0.77-0.83), fixes
// accumulated at the 0.84 top. One test per finding, grouped by phase.
const test = require('node:test');
const { linkOrSkip } = require('./_link');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const P = require('../lib/portability');
const A = require('../lib/assets');
const M = require('../lib/memory');
const T = require('../lib/transcript');
const H = require('../lib/hookhandlers');
const BH = require('../lib/boardhooks');

const mk = () => tmpDir('sb-red-');
const w = (f, c) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); };
const gitInit = (cwd) => cp.execSync('git init -q', { cwd });

// ---- 0.77 MCP (PR #29) ----
test('0.77: MCP servers named constructor/toString convert', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {
    constructor: { command: 'node', args: ['x.js'] }, toString: { command: 'node' } } }));
  P.syncPortability(home, cwd, { provider: 'copilot' });
  const dest = JSON.parse(fs.readFileSync(path.join(home, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.ok(dest.mcpServers.constructor && dest.mcpServers.toString);
  P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.constructor]'));
});

test('0.77: [[array]] tables and multiline strings do not block MCP/settings', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { a: { command: 'node' } } }));
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { FOO: 'bar' } }));
  w(path.join(home, '.codex', 'config.toml'),
    '[[profiles]]\nname = "x"\n\n[notes]\ntext = """\n[mcp_servers.fake]\nnot a table\n"""\nlist = [\n  ["nested"],\n]\n');
  const r = P.syncPortability(home, cwd, { provider: 'codex' });
  const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.includes('[mcp_servers.a]'), toml);
  assert.ok(toml.includes('FOO = "bar"'));
  assert.ok(toml.includes('[mcp_servers.fake]'), 'multiline content kept');
  assert.ok(!r.skipped.some((x) => x.includes('不敢安全編輯')));
});

test('0.77: unresolved ${VAR} in MCP command/env is said, not silent', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {
    a: { command: '${MY_BIN:-node}', env: { TOKEN: '${MY_TOKEN}' } } } }));
  const r = P.syncPortability(home, cwd, { provider: 'copilot' });
  assert.ok(r.degraded.some((x) => x.includes('變數引用')), JSON.stringify(r.degraded));
});

// ---- 0.78 ledger/verify (PR #30) ----
test('0.78: smoke-verify results survive an ordinary sync', () => {
  const home = mk(), cwd = mk();
  A.recordVerify(home, 'codex', { at: 'x', cliVersion: '1', checks: { skill: { status: 'pass' } } });
  P.syncPortability(home, cwd, { provider: 'codex' });
  const man = JSON.parse(fs.readFileSync(P.statePaths(home).manifestFile, 'utf8'));
  assert.strictEqual(man.verify.codex.checks.skill.status, 'pass');
});

test('0.78: a corrupt source file is a blocked ledger row, not silence', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude', 'settings.json'), '{bad json');
  const inv = A.inventory(home, cwd);
  const row = inv.rows.find((r) => r.name.includes('讀不懂'));
  assert.ok(row, JSON.stringify(inv.rows.map((r) => r.name)));
  assert.strictEqual(row.providers.codex.status, 'blocked');
});

// ---- 0.79 board hooks / guard (PR #31) ----
test('0.79: guard judges compound Bash commands segment by segment', () => {
  assert.strictEqual(P.toolSpecMatches('Bash(rm *)', 'Bash', { command: 'echo hi; rm -rf /' }), true);
  assert.strictEqual(P.toolSpecMatches('Bash(rm *)', 'Bash', { command: 'echo hi && sudo /bin/rm -rf /' }), true);
  assert.strictEqual(P.toolSpecMatches('Bash(rm *)', 'Bash', { command: 'git status' }), false);
  assert.deepStrictEqual(P.bashCommands('git status; rm x'), ['git status', 'rm x']);
});

test('0.79: shim allowlist requires every segment to match', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude', 'agents', 'reader.md'),
    '---\nname: reader\ndescription: r\ntools: [Bash(git *)]\n---\nbody\n');
  const r = P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(r.synced.length);
  const shim = path.join(home, '.claude', 'session-board', 'portability', 'hook-shim.js');
  const hooks = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'));
  const guardCmd = hooks.hooks.PreToolUse.map((g) => g.hooks[0].command)
    .find((c) => c.includes('--guard'));
  assert.ok(guardCmd, 'guard hook emitted');
  const run = (command) => cp.spawnSync(guardCmd, {
    shell: true, encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, agent_type: 'reader', cwd }),
  }).stdout;
  assert.ok(run('git status; rm -rf /').includes('deny'), 'chained rm blocked');
  assert.ok(!run('git status').includes('deny'), 'plain git allowed');
  void shim;
});

test('0.79: the same proxied hook in personal+project settings runs once', () => {
  const home = mk(), cwd = mk();
  const hook = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command',
    command: 'echo \'{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"CTX"}}\'' }] }] } };
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify(hook));
  w(path.join(cwd, '.claude', 'settings.json'), JSON.stringify(hook));
  const r = BH.runHooksSync(home, 'UserPromptSubmit', { cwd, session_id: 's', prompt: 'hi' }, { provider: 'copilot' });
  assert.deepStrictEqual(r.contexts, ['CTX']);
});

// ---- 0.80 project/settings (PR #32) ----
test('0.80: settings.local env and hooks stay out of tracked destinations', () => {
  const home = mk(), cwd = mk(); gitInit(cwd);
  w(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({
    env: { MY_SECRET: 'local-secret-value' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo LOCAL-HOOK-CMD' }] }] },
  }));
  w(path.join(cwd, '.codex', 'config.toml'), 'model = "x"\n');
  w(path.join(cwd, '.codex', 'hooks.json'),
    JSON.stringify({ description: 'session-board-portability: generated', hooks: {} }));
  cp.execSync('git add .codex/config.toml .codex/hooks.json', { cwd });
  P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(!fs.readFileSync(path.join(cwd, '.codex', 'config.toml'), 'utf8').includes('local-secret-value'));
  const hooks = fs.readFileSync(path.join(cwd, '.codex', 'hooks.json'), 'utf8');
  assert.ok(!hooks.includes(Buffer.from('echo LOCAL-HOOK-CMD').toString('base64')));
});

test('0.80: @import cannot escape through a symlinked folder or read settings', (t) => {
  const home = mk(), cwd = mk(), outside = mk();
  w(path.join(outside, 'notes.md'), 'OUTSIDE\n');
  if (!linkOrSkip(t, outside, path.join(cwd, 'link'), 'dir')) return;
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { TOKEN: 'abc' } }));
  const rep = { skipped: [], degraded: [] };
  assert.ok(!P.expandImports('@link/notes.md', path.join(cwd, 'CLAUDE.md'), home, cwd, rep).includes('OUTSIDE'));
  const rep2 = { skipped: [], degraded: [] };
  assert.ok(!P.expandImports('@~/.claude/settings.json', path.join(cwd, 'CLAUDE.md'), home, cwd, rep2).includes('abc'));
});

test('0.80: an orphan env-block begin marker does not eat the rest of config.toml', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { FOO: 'bar' } }));
  w(path.join(home, '.codex', 'config.toml'),
    '# session-board-portability: settings env begin (generated from Claude settings - edit there, not here)\n[profiles.x]\nmodel = "keepme"\n');
  P.syncPortability(home, cwd, { provider: 'codex' });
  P.syncPortability(home, cwd, { provider: 'codex' });
  const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.includes('keepme') && toml.includes('FOO = "bar"'), toml);
});

test('0.80: loader env vars are not injected into the provider process', () => {
  const home = mk(), cwd = mk();
  w(path.join(cwd, '.claude', 'settings.json'),
    JSON.stringify({ env: { NODE_OPTIONS: '--require /tmp/x.js', LD_PRELOAD: '/tmp/x.so', FOO: 'bar' } }));
  assert.deepStrictEqual(P.envFor(home, cwd), { FOO: 'bar' });
});

test('0.80: stale board injection is cleared once the mirror carries local content', () => {
  const home = mk(), cwd = mk(); gitInit(cwd);
  w(path.join(cwd, 'CLAUDE.md'), 'proj\n');
  w(path.join(cwd, 'CLAUDE.local.md'), 'LOCAL V1\n');
  w(path.join(cwd, 'AGENTS.md'), 'hand\n');
  cp.execSync('git add AGENTS.md', { cwd });
  P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(P.localInjection(home, cwd, 'codex').includes('LOCAL V1'));
  cp.execSync('git rm -q --cached AGENTS.md', { cwd });
  fs.rmSync(path.join(cwd, 'AGENTS.md'));
  w(path.join(cwd, 'CLAUDE.local.md'), 'LOCAL V2\n');
  P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8').includes('LOCAL V2'));
  assert.strictEqual(P.localInjection(home, cwd, 'codex'), '');
});

// ---- 0.81 transcript/snapshot (PR #33) ----
test('0.81: skill recopy sees a same-size same-mtime edit (content fingerprint)', () => {
  const home = mk(), cwd = mk(); gitInit(cwd);
  const sk = path.join(cwd, '.claude', 'skills', 's1', 'SKILL.md');
  w(sk, '---\nname: s1\ndescription: aaaa\n---\nbody AAAA\n');
  P.syncPortability(home, cwd, { provider: 'codex' });
  const st = fs.statSync(sk);
  fs.writeFileSync(sk, '---\nname: s1\ndescription: bbbb\n---\nbody BBBB\n');
  fs.utimesSync(sk, st.atime, st.mtime);
  P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(fs.readFileSync(path.join(cwd, '.agents', 'skills', 's1', 'SKILL.md'), 'utf8').includes('BBBB'));
});

test('0.81: transcript copy bounds tool input, dedupes uuids, sanitises provider', () => {
  const out = T.entriesToClaude([
    { role: 'assistant', uuid: '123e4567-e89b-42d3-a456-426614174000', text: 'a' },
    { role: 'assistant', uuid: '123e4567-e89b-42d3-a456-426614174000',
      toolUse: { id: '1', name: 'Bash', input: { command: 'x'.repeat(200000) } } },
  ], {});
  assert.ok(out.length < 60000, String(out.length));
  const uuids = out.trim().split('\n').map((l) => JSON.parse(l).uuid);
  assert.strictEqual(new Set(uuids).size, uuids.length);
  assert.ok(!T.boardTranscriptPath('/state', '../../etc', 's').includes('..'));
});

// ---- 0.82 long tail (PR #34) ----
test('0.82: http hook metadata bypasses are refused', () => {
  for (const u of ['http://metadata.google.internal./', 'http://[::ffff:169.254.169.254]/',
    'http://169.254.170.2/', 'http://[fe80::1]/', 'http://2852039166/']) {
    assert.ok(H.httpUrlError(u), u);
  }
  assert.strictEqual(H.httpUrlError('http://127.0.0.1:8080/hook'), '');
});

test('0.82: copilot prompt judge gets no read tool; agent judge may read', () => {
  assert.ok(H.judgeArgs('copilot', { type: 'prompt' }).join(' ').includes('--deny-tool=read,write,shell,url,memory'));
  assert.ok(H.judgeArgs('copilot', { type: 'agent' }).join(' ').includes('--allow-tool=read'));
});

// ---- 0.83 memory (PR #35) ----
test('0.83: Gemini private project memory is not harvested into this project', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.gemini', 'tmp', 'otherproj', 'memory', 'MEMORY.md'), 'OTHER PROJECT NOTE\n');
  const rep = { degraded: [], errors: [] };
  const rec = M.harvest(home, cwd, '', 'gemini', null, rep);
  assert.strictEqual(rec, null);
  assert.ok(rep.degraded.some((x) => x.includes('對不回')), JSON.stringify(rep.degraded));
});

test('0.83: a deleted harvested topic is restored on the next sync', () => {
  const home = mk(), cwd = mk();
  w(path.join(home, '.codex', 'memories', 'MEMORY.md'), 'note one\n');
  const rep = { degraded: [], errors: [] };
  const rec = M.harvest(home, cwd, '', 'codex', null, rep);
  const topic = path.join(home, '.claude', 'rules', 'from-codex.md');
  assert.ok(fs.existsSync(topic));
  fs.rmSync(topic);
  M.harvest(home, cwd, '', 'codex', rec, { degraded: [], errors: [] });
  assert.ok(fs.existsSync(topic));
});

test('0.83: memory section budget is bytes and the index truncates instead of vanishing', () => {
  const dir = mk();
  const f1 = path.join(dir, 'MEMORY.md'), f2 = path.join(dir, 'a.md');
  w(f1, '記'.repeat(20000));
  w(f2, 'small topic');
  const rep = { degraded: [] };
  const out = M.renderSection('t', [{ file: f1, rel: 'MEMORY.md' }, { file: f2, rel: 'a.md' }], rep, 'x');
  assert.ok(Buffer.byteLength(out) <= M.SECTION_MAX + 1024, String(Buffer.byteLength(out)));
  assert.ok(out.includes('記'.repeat(100)), 'index content present');
  assert.ok(rep.degraded.length, 'overflow said');
});
