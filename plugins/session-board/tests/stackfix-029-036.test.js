'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/stackfix-029-036.test.js
// The asset-conversion stack (PR #29-#36, 0.77.0-0.84.0), review of 2026-12-20: each test here failed on the code
// before that review's fixes and passes after. The home folder is always a made-up one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { tmpDir } = require('./_tmp');
const P = require('../lib/portability');
const A = require('../lib/assets');
const BH = require('../lib/boardhooks');
const Codex = require('../lib/codex');
const Shell = require('../lib/shell');
const { Channels } = require('../lib/chat');

const mk = () => tmpDir('sb-fix-');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const w = (f, c) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); };
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));
const exists = (f) => fs.existsSync(f);

// ---- hook commands run the way Claude Code runs them ----
test('fix: a hook command runs under bash (Git Bash on Windows), not cmd.exe - board-run and through the shim', async () => {
  const home = mk(), cwd = mk();
  // bash-only syntax: single quotes are quoting and $((...)) is arithmetic; cmd.exe prints both as they are
  const answer = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'VIA-BASH' } });
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: "echo '" + answer + "'" }] }],
    PostToolUseFailure: [{ matcher: '', hooks: [{ type: 'command', command: 'printf "%s" "$((40+2))"' }] }],
  } }));
  const r = BH.runHooksSync(home, 'UserPromptSubmit', { cwd, session_id: 's', prompt: 'hi' }, { provider: 'copilot' });
  assert.deepStrictEqual(r.contexts, ['VIA-BASH'], 'the JSON answer was read as one');
  const r2 = await BH.runHooks(home, 'PostToolUseFailure', { cwd, session_id: 's', tool_name: 'Bash', tool_input: {} }, { provider: 'codex' });
  assert.deepStrictEqual(r2.contexts, ['42'], 'arithmetic: bash ran it');
  // the shim a provider runs carries the same rule
  P.syncPortability(home, '', { provider: 'codex' });
  const hooks = json(path.join(home, '.codex', 'hooks.json'));
  const cmd = hooks.hooks.UserPromptSubmit[0].hooks[0].command;
  const out = cp.spawnSync(cmd, { shell: true, encoding: 'utf8', windowsHide: true, input: JSON.stringify({ prompt: 'hi', cwd, session_id: 's' }) }).stdout;
  const line = out.trim().split('\n').pop();
  assert.strictEqual(JSON.parse(line).hookSpecificOutput.additionalContext, 'VIA-BASH', out);
});

// ---- Gemini MCP secrets ----
const twoServers = (home) => w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {
  a: { command: 'node', args: ['a.js'], env: { API_KEY: 'secret-of-a' } },
  b: { command: 'node', args: ['b.js'], env: { API_KEY: 'secret-of-b' } } } }));

test('fix: two Gemini MCP servers with the same secret env name keep their own value', () => {
  const home = mk();
  twoServers(home);
  P.syncPortability(home, '', { provider: 'gemini' });
  const env = read(path.join(home, '.gemini', '.env'));
  assert.ok(env.includes('secret-of-a') && env.includes('secret-of-b'), env);
  assert.ok(!/^API_KEY=/m.test(env), 'no shared API_KEY line');
  const s = json(path.join(home, '.gemini', 'settings.json'));
  const refA = s.mcpServers.a.env.API_KEY, refB = s.mcpServers.b.env.API_KEY;
  assert.notStrictEqual(refA, refB, 'each server refers to its own variable');
  const val = (ref) => { const k = /^\$\{(.+)\}$/.exec(ref)[1]; return JSON.parse(new RegExp('^' + k + '=(.*)$', 'm').exec(env)[1]); };
  assert.deepStrictEqual([val(refA), val(refB)], ['secret-of-a', 'secret-of-b']);
  // names that clean up the same (a-b / a_b) still do not share
  assert.notStrictEqual(P.geminiEnvKey('a-b', 'API_KEY'), P.geminiEnvKey('a_b', 'API_KEY'));
});

test('fix: the old shared-name .env block is replaced, not left beside the new one', () => {
  const home = mk();
  twoServers(home);
  w(path.join(home, '.gemini', '.env'), '# session-board-portability: mcp env begin (generated from Claude MCP env - edit there, not here)\nAPI_KEY="secret-of-b"\n# session-board-portability: mcp env end\nMINE=1\n');
  P.syncPortability(home, '', { provider: 'gemini' });
  const env = read(path.join(home, '.gemini', '.env'));
  assert.ok(!/^API_KEY=/m.test(env), env);
  assert.ok(/^MINE=1$/m.test(env), 'the user line stays');
});

test('fix: a secret the board wrote to .gemini/.env goes when its source goes - also from an older manifest', () => {
  const home = mk();
  const envFile = path.join(home, '.gemini', '.env');
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { MY_TOKEN: 'tok-1' } }));
  P.syncPortability(home, '', { provider: 'gemini' });
  assert.ok(read(envFile).includes('tok-1'));
  // a manifest written before envKeys were recorded: the record is there, its envKeys not
  const mf = P.statePaths(home).manifestFile, man = json(mf);
  for (const rec of Object.values(man.settings || {})) delete rec.envKeys;
  fs.writeFileSync(mf, JSON.stringify(man));
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({}));
  P.syncPortability(home, '', { provider: 'gemini' });
  assert.ok(!exists(envFile) || !read(envFile).includes('tok-1'), 'the old secret is gone');
});

test('fix: an MCP secret held in board state (hand-written .env) is dropped when its server goes, and only Gemini gets it', () => {
  const home = mk();
  w(path.join(home, '.gemini', '.env'), 'MINE=1\n');   // hand-written: the board does not write into it
  twoServers(home);
  P.syncPortability(home, '', { provider: 'gemini' });
  const g = P.envFor(home, '', 'gemini');
  assert.ok(Object.values(g).includes('secret-of-a'), 'Gemini turns get it injected');
  for (const prov of ['codex', 'copilot', 'monitor']) {
    assert.ok(!Object.values(P.envFor(home, '', prov)).includes('secret-of-a'), prov + ' does not');
  }
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {} }));
  P.syncPortability(home, '', { provider: 'gemini' });
  assert.ok(!Object.values(P.envFor(home, '', 'gemini')).includes('secret-of-a'), 'gone with its server');
  assert.strictEqual(read(path.join(home, '.gemini', '.env')), 'MINE=1\n');
});

// ---- a field that is there but not the right shape is unreadable, never empty ----
test('fix: a personal mcpServers that is not an object keeps the converted entries', () => {
  for (const bad of [[], 'x', null]) {
    const home = mk();
    w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['s.js'] } } }));
    P.syncPortability(home, '', { provider: 'gemini' });
    P.syncPortability(home, '', { provider: 'copilot' });
    assert.ok(json(path.join(home, '.gemini', 'settings.json')).mcpServers.srv);
    w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: bad }));
    const r = P.syncPortability(home, '', { provider: 'gemini' });
    P.syncPortability(home, '', { provider: 'copilot' });
    assert.ok(json(path.join(home, '.gemini', 'settings.json')).mcpServers.srv, JSON.stringify(bad) + ': Gemini entry kept');
    assert.ok(read(path.join(home, '.copilot', 'mcp-config.json')).includes('"srv"'), JSON.stringify(bad) + ': Copilot entry kept');
    assert.ok(r.skipped.some((x) => /mcpServers 不是物件/.test(x)), 'said');
    // the ledger: one red row, not a row per character of a string
    const inv = A.inventory(home, '');
    // (the board's own messaging tool row is listed too - not the user's mcpServers, not counted here)
    const mcpRows = inv.rows.filter((x) => x.kind === 'mcp' && !x.boardProvided);
    assert.strictEqual(mcpRows.length, 1, JSON.stringify(mcpRows.map((x) => x.name)));
    assert.strictEqual(mcpRows[0].providers.gemini.status, 'blocked');
  }
});

test('fix: settings env / hooks / permissions that are not the right shape keep what was converted from them', () => {
  const home = mk();
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    env: { MY_VAR: 'v1' },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo HOOKED' }] }] },
    permissions: { deny: ['Bash(rm:*)'] },
  }));
  P.syncPortability(home, '', { provider: 'codex' });
  const toml0 = read(path.join(home, '.codex', 'config.toml'));
  const hooks0 = read(path.join(home, '.codex', 'hooks.json'));
  assert.ok(toml0.includes('MY_VAR') && hooks0.includes('--guard'));
  for (const bad of [{ env: [] }, { hooks: [] }, { permissions: 'x' }, { permissions: { deny: 'Bash(rm:*)' } }]) {
    const cur = { env: { MY_VAR: 'v1' }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo HOOKED' }] }] }, permissions: { deny: ['Bash(rm:*)'] } };
    w(path.join(home, '.claude', 'settings.json'), JSON.stringify(Object.assign(cur, bad)));
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.ok(read(path.join(home, '.codex', 'config.toml')).includes('MY_VAR'), JSON.stringify(bad) + ': env kept');
    const hk = read(path.join(home, '.codex', 'hooks.json'));
    assert.ok(hk.includes('--guard'), JSON.stringify(bad) + ': deny guard kept');
    assert.ok(hk.includes(Buffer.from('echo HOOKED').toString('base64')), JSON.stringify(bad) + ': hook kept');
    assert.ok(r.skipped.length, JSON.stringify(bad) + ': said');
  }
});

// ---- nothing generated is tracked in the plugin itself ----
test('fix: no sync output is tracked inside the plugin folder', (t) => {
  const root = path.join(__dirname, '..');
  const r = cp.spawnSync('git', ['ls-files', '-z', '--', '.'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) { t.skip('not a git checkout here: nothing to check'); return; }
  const files = r.stdout.split('\0').filter(Boolean);
  const generated = files.filter((f) => /(^|\/)\.(codex|github|gemini|copilot|agents)\//.test(f)
    || (() => { try { return /session-board-portability: generated|^\{\s*"lspServers": \{\}\s*\}\s*$/.test(read(path.join(root, f))); } catch (e) { return false; } })());
  assert.deepStrictEqual(generated.filter((f) => !f.startsWith('tests/') && !f.startsWith('lib/')), []);
});

// ---- a verify that ended mid-way leaves nothing behind for good ----
test('fix: test seeds a crashed verify left in ~/.claude are taken away, the user\'s own entries kept, and a new verify runs', async () => {
  const home = mk();
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mine.js' }] }] } }));
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['m.js'] } } }));
  A.seedVerify(home, '');   // ... and the board ended here: no clean-up ran
  w(path.join(P.statePaths(home).stateDir, 'verify.lock'), '999999\n');   // its lock, its process long gone
  assert.ok(read(path.join(home, '.claude', 'settings.json')).includes('verify-deny.js'));
  // the next verify starts (it refused before: its own seeds "已存在", the dead lock "進行中") and cleans up after itself
  const res0 = await A.runVerify({ homeDir: home, provider: 'codex', cliVersion: 'x', ask: async () => 'no', sync: () => {} });
  assert.ok(res0.checks.skill, 'it ran');
  assert.ok(!read(path.join(home, '.claude', 'settings.json')).includes('verify-'), 'and its seeds are gone');
  // the board starting after such a crash takes them away by itself
  A.seedVerify(home, '');
  const r = A.clearVerifyLeftovers(home);
  assert.strictEqual(r.busy, false);
  const st = read(path.join(home, '.claude', 'settings.json'));
  assert.ok(!st.includes('verify-'), st);
  assert.ok(st.includes('node mine.js'), 'the user hook stays');
  const cj = json(path.join(home, '.claude.json'));
  assert.deepStrictEqual(Object.keys(cj.mcpServers), ['mine']);
  assert.ok(!exists(path.join(home, '.claude', 'skills', 'session-board-verify')));
  assert.ok(!exists(path.join(home, '.claude', 'agents', 'session-board-verify.md')));
  // a crash again, then a verify straight away: it starts (it refused with "已存在" before) and cleans up after itself
  A.seedVerify(home, '');
  const res = await A.runVerify({ homeDir: home, provider: 'codex', cliVersion: 'x', ask: async () => 'no', sync: () => {} });
  assert.ok(res.checks.skill, 'it ran');
  assert.ok(!read(path.join(home, '.claude', 'settings.json')).includes('verify-'));
  // a lock held by a process that is there is respected
  w(path.join(P.statePaths(home).stateDir, 'verify.lock'), String(process.ppid || process.pid) + '\n');
  A.seedVerify(home, '');
  if (alive(process.ppid)) assert.strictEqual(A.clearVerifyLeftovers(home).busy, true, 'a running verify keeps its seeds');
});

// ---- orphan monitors: the same check on Windows, macOS and Linux ----
test('fix: a monitor a crashed board left running is ended on this platform too, and a reused pid is not', async () => {
  const home = mk();
  const tag = 'sbreap-' + Date.now();
  const orphan = cp.spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', tag], { detached: true, stdio: 'ignore', windowsHide: true });
  orphan.unref();
  try {
    await new Promise((r) => setTimeout(r, 300));
    const ch = new Channels(path.join(home, 'channels.json'), { homeDir: home, transcriptOf: () => null });
    ch._recordMonitorPid(orphan, tag);
    const ch2 = new Channels(path.join(home, 'channels2.json'), { homeDir: home, transcriptOf: () => null });
    ch2._reapMonitorOrphans();
    let on = true;
    for (let k = 0; k < 40 && (on = alive(orphan.pid)); k++) await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(on, false, 'the orphan was ended');
    assert.deepStrictEqual(json(ch2._monitorPidFile()), [], 'and dropped from the list');
  } finally { try { process.kill(orphan.pid); } catch (e) {} }
  // a pid now held by a process that started after it was recorded: not killed, not kept
  const killed = [];
  const f = path.join(home, '.claude', 'session-board', 'portability', 'monitor-pids.json');
  w(f, JSON.stringify([{ pid: 4242, cmd: 'tail -f x', at: 1000 }]));
  const ch3 = new Channels(path.join(home, 'c3.json'), { homeDir: home, transcriptOf: () => null });
  Object.assign(ch3, { _pidState: () => 'alive', _killPid: (p) => killed.push(p), _procInfo: () => new Map([[4242, { cmd: 'bash -c tail -f x', startMs: 999999 }]]) });
  ch3._reapMonitorOrphans();
  assert.deepStrictEqual([killed, json(f)], [[], []]);
  // the system cannot be asked: nothing killed, the entry stays for the next board
  w(f, JSON.stringify([{ pid: 4242, cmd: 'tail -f x', at: 1000 }]));
  const ch4 = new Channels(path.join(home, 'c4.json'), { homeDir: home, transcriptOf: () => null });
  Object.assign(ch4, { _pidState: () => 'alive', _killPid: (p) => killed.push(p), _procInfo: () => null });
  ch4._reapMonitorOrphans();
  assert.deepStrictEqual([killed, json(f).map((x) => x.pid)], [[], [4242]]);
});

// ---- deny rules: the command line taken apart, not a list of spellings ----
const BYPASS = ['\\rm -rf /', '"rm" -rf /', "'rm' -rf /", 'r\\m -rf /', '{ rm -rf /; }', 'if true; then rm -rf /; fi',
  'true;\trm -rf /', 'time -p rm -rf /', 'sudo -u root rm -rf /', 'env -S "rm -rf /"', 'bash -lc "rm -rf /"',
  'while true; do rm -rf /; done', 'x=$(rm -rf /)', 'C:\\tools\\rm.exe -rf x', 'nice -n 5 rm x', 'eval "rm -rf /"'];
test('fix: deny Bash(rm:*) and Bash(git push:*) see through quoting, escapes, keywords, wrappers and git options', () => {
  for (const c of BYPASS) assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }), true, c);
  for (const c of ['git -C x push', 'git -c a=b --no-pager push origin', 'git --git-dir=.git push', '\\git push'])
    assert.strictEqual(P.toolSpecMatches('Bash(git push:*)', 'Bash', { command: c }), true, c);
  // and what it must not see as rm / git push
  for (const c of ['rmdir x', 'echo rm', 'git status', 'git -C push status', 'echo "rm -rf /"', 'git commit -m "rm old"'])
    assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }) || P.toolSpecMatches('Bash(git push:*)', 'Bash', { command: c }), false, c);
  // a quoted text that holds a ; and a command after it is held up too: the quote-blind second reading (lib/cmdwords.js
  // step 5) errs to blocking, so no misread string end can hide a command
  assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: 'echo "a; rm x"' }), true);
  // nested backquotes, a closed descriptor before the program, and wrappers that run text they are given
  const BQ = String.fromCharCode(96), BS = String.fromCharCode(92);
  for (const c of ['echo ' + BQ + 'echo ' + BS + BQ + 'rm z' + BS + BQ + BQ, 'echo "' + BQ + 'echo ' + BS + BQ + 'rm z' + BS + BQ + BQ + '"', '2>&- rm z', '<&- rm z',
    "trap 'rm z' EXIT", 'coproc rm z', 'watch -n 1 rm z', "su -c 'rm z' root", 'flock /tmp/l rm z', "flock /tmp/l -c 'rm z'", "flock -c 'rm z' /tmp/l", "flock /tmp/l -n -c 'rm z'"])
    assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }), true, c);
  assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: 'flock /tmp/l grep -c rm logfile' }), false);
  // an allow list reads only what runs: quoted ( | ; and line breaks are text there
  const C = require('../lib/cmdwords');
  for (const c of ['git commit -m "feat(board): add mic"', 'git log --grep="a|b"', "npm run 'a;b'", 'git commit -m "first\n\nsecond (x)"'])
    assert.strictEqual(C.commandSegments(c, 0, true).length, 1, c);
  // a # inside quotes is text, not a comment that would hide what follows from the second reading
  for (const c of ['echo "${MSG:-"no # given"}"; rm z', 'echo "a #"; cat <(echo a)#x; rm z'])
    assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }), true, c);
  // and a # in a here-document body is text: what $( ) or a backquote after it runs is seen
  for (const c of ['cat <<EOF\n# $(rm z)\nEOF', 'cat <<EOF\nx # $(rm z)\nEOF', 'cat <<EOF\n#' + BQ + 'rm z' + BQ + '\nEOF', 'cat <<EOF\n# ${x:-$(rm z)}\nEOF'])
    assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }), true, c);
  // but a comment is not a command, in either reading
  for (const c of ['cat > x.sh <<EOF\n# rm old cache\nls\nEOF', "cat <<'EOF'\n# rm old cache\nEOF", '# rm old files\nls', 'echo ok; # rm old files', 'ls  # then rm the rest', 'echo ok;# rm x', '(ls # rm x\n)'])
    assert.strictEqual(P.toolSpecMatches('Bash(rm:*)', 'Bash', { command: c }), false, c);
});

test('fix: the shim guard a provider runs blocks the same spellings', () => {
  const home = mk();
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)', 'Bash(git push:*)'] } }));
  P.syncPortability(home, '', { provider: 'codex' });
  const hooks = json(path.join(home, '.codex', 'hooks.json'));
  const guard = hooks.hooks.PreToolUse.map((g) => g.hooks[0].command).find((c) => c.includes('--guard'));
  assert.ok(guard);
  const run = (command) => cp.spawnSync(guard, { shell: true, encoding: 'utf8', windowsHide: true,
    input: JSON.stringify({ tool_name: 'shell', tool_input: { command }, cwd: home }) }).stdout;
  for (const c of BYPASS.concat(['git -C x push'])) assert.ok(run(c).includes('deny'), c);
  assert.ok(!run('git status').includes('deny'), 'git status passes');
});

test('fix: a literal secret given as two arguments (--token value) stays out of a tracked project destination', () => {
  const home = mk(), cwd = mk();
  cp.execSync('git init -q', { cwd });
  w(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { s: { command: 'node', args: ['s.js', '--token', 'sekrit-123'] } } }));
  w(path.join(cwd, '.gemini', 'settings.json'), '{}\n');
  cp.execSync('git add .gemini/settings.json', { cwd });
  // (2026-12-26: a .mcp.json git does not hold as it is stays out whole, for another reason - tests/memory.test.js)
  const held = P.syncPortability(home, cwd, { provider: 'gemini' });
  assert.ok(!read(path.join(cwd, '.gemini', 'settings.json')).includes('sekrit-123'), 'not committed yet: not in the tracked file');
  assert.ok(held.skipped.some((x) => x.includes('這一份 .mcp.json 的 MCP 都不抄')) && !held.skipped.some((x) => /literal secret/.test(x)), 'and it is the file that is held back: ' + held.skipped.join(' | '));
  // committed: the entry is looked at by its names, as before
  cp.execFileSync('git', ['add', '.mcp.json'], { cwd });
  cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', 'commit', '-q', '-m', 'x', '--', '.mcp.json'], { cwd });
  const r = P.syncPortability(home, cwd, { provider: 'gemini' });
  assert.ok(!read(path.join(cwd, '.gemini', 'settings.json')).includes('sekrit-123'));
  assert.ok(r.skipped.some((x) => /literal secret/.test(x)), 'said');
  assert.strictEqual(P.argsHoldSecret(['--token', 'abc']), true);
  assert.strictEqual(P.argsHoldSecret(['--api-key', 'abc']), true);
  assert.strictEqual(P.argsHoldSecret(['--token', '${TOKEN}']), false, 'a reference is not a literal');
  assert.strictEqual(P.argsHoldSecret(['--port', '80', '--auth-file', 'x.json']), false);
});

// ---- BOM ----
test('fix: a SKILL.md saved with a BOM is renamed in its own frontmatter, not given a second one', () => {
  const home = mk();
  w(path.join(home, '.claude', 'skills', 'bom', 'SKILL.md'), '\uFEFF---\nname: bom\ndescription: d\n---\nbody\n');
  Codex.syncSkills(home);
  const t = read(path.join(home, '.agents', 'skills', 'bom', 'SKILL.md'));
  assert.strictEqual((t.match(/^---$/gm) || []).length, 2, t);
  assert.strictEqual((t.match(/^name:/gm) || []).length, 1, t);
  assert.strictEqual(Codex.renameSkillName('\uFEFF---\nname: old\ndescription: d\n---\nbody\n', 'new'), '---\nname: new\ndescription: d\n---\nbody\n');
});

test('fix: a BOM before settings.json does not bring back a plugin turned off in Claude', () => {
  const home = mk();
  const root = path.join(home, '.claude', 'plugins', 'cache', 'm', 'kit', '1');
  w(path.join(root, 'skills', 'kskill', 'SKILL.md'), '---\nname: kskill\ndescription: d\n---\nx\n');
  w(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'kit@m': [{ installPath: root, scope: 'user' }] } }));
  w(path.join(home, '.claude', 'settings.json'), '\uFEFF' + JSON.stringify({ enabledPlugins: { 'kit@m': false } }));
  const names = Codex.skillSources(home).map((s) => s.outName || s.name);
  assert.ok(!names.some((n) => /kskill/.test(n)), names.join(','));
});

test('fix: a rule saved with a BOM still has its paths: condition said', () => {
  const home = mk(), cwd = mk();
  w(path.join(cwd, '.claude', 'rules', 'r.md'), '\uFEFF---\npaths:\n  - "src/**"\n---\nrule body\n');
  const r = P.syncPortability(home, cwd, { provider: 'codex' });
  assert.ok(r.degraded.some((x) => /r\.md 有 paths 條件/.test(x)), r.degraded.join('\n'));
});

// ---- TOML ----
test('fix: repeated [[array tables]] in config.toml are legal TOML, not a reason to refuse the file', () => {
  const home = mk();
  w(path.join(home, '.codex', 'config.toml'), 'model = "x"\n\n[[profiles_list]]\nname = "a"\n\n[profiles_list.opts]\nk = 1\n\n[[profiles_list]]\nname = "b"\n\n[profiles_list.opts]\nk = 2\n');
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['s.js'] } } }));
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { MY_VAR: 'v' } }));
  const r = P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(path.join(home, '.codex', 'config.toml'));
  assert.ok(toml.includes('[mcp_servers.srv]'), r.skipped.join('\n'));
  assert.ok(toml.includes('MY_VAR'), 'settings env written too');
  assert.ok(toml.includes('name = "a"') && toml.includes('name = "b"'), 'the array tables are kept');
  // still refused: a plain table twice, and a table that is also an array table
  for (const bad of ['[t]\na = 1\n[t]\nb = 2\n', '[t]\na = 1\n[[t]]\nb = 2\n']) {
    const h2 = mk();
    w(path.join(h2, '.codex', 'config.toml'), bad);
    w(path.join(h2, '.claude.json'), JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['s.js'] } } }));
    const r2 = P.syncPortability(h2, '', { provider: 'codex' });
    assert.strictEqual(read(path.join(h2, '.codex', 'config.toml')), bad, 'left as it was');
    assert.ok(r2.skipped.some((x) => /重複定義/.test(x)), bad);
  }
});

test('fix: a hook\'s if: Bash(rm:*) condition takes the command apart the same way (the shim ran it only on plain "rm")', () => {
  const home = mk();
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash',
    hooks: [{ type: 'command', if: 'Bash(rm:*)', command: 'echo IF-HOOK-RAN >&2; exit 2' }] }] } }));
  P.syncPortability(home, '', { provider: 'codex' });
  const hooks = json(path.join(home, '.codex', 'hooks.json'));
  const cmd = hooks.hooks.PreToolUse.map((g) => g.hooks[0].command).find((c) => c.includes('--if '));
  assert.ok(cmd, 'the if: hook is there');
  const run = (command) => cp.spawnSync(cmd, { shell: true, encoding: 'utf8', windowsHide: true,
    input: JSON.stringify({ tool_name: 'shell', tool_input: { command }, cwd: home, session_id: 's' }) });
  for (const c of ['rm -rf x', '\\rm -rf x', '{ rm x; }', 'if true; then rm x; fi']) {
    const r = run(c);
    assert.ok((r.stdout + r.stderr).includes('IF-HOOK-RAN'), c + ' ran the hook: ' + r.stdout + r.stderr);
  }
  const r = run('git status');
  assert.ok(!(r.stdout + r.stderr).includes('IF-HOOK-RAN'), 'not for git status');
});

// ==== second review of 2026-12-20: each test below failed on the code that review read, and passes after ====
const C = require('../lib/cmdwords');

// ---- a folder of ours put into a command line a shell reads ----
// A plugin whose folder has a space in it, its hooks written without quotes around ${CLAUDE_PLUGIN_ROOT}: on Windows
// bash took the backslashes of C:\Users\... as escapes (Cannot find module ...UsersUser...), and nothing was said.
const ctxScript = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:process.argv[2]}}))});";
function plugHome(hooks, manifest) {
  const home = mk(), cwd = mk(), plug = path.join(home, 'plug x');
  w(path.join(cwd, 'a.txt'), '');
  w(path.join(plug, 'hooks', 'ctx.js'), ctxScript);
  w(path.join(plug, 'mon.js'), "console.log('MON-' + process.argv[2])");
  w(path.join(plug, 'hooks', 'hooks.json'), JSON.stringify({ hooks }));
  w(path.join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify(Object.assign({ name: 'plugt' }, manifest || {})));
  w(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'plugt@m': [{ installPath: plug, scope: 'user' }] } }));
  return { home, cwd, plug };
}

test('fix2: ${CLAUDE_PLUGIN_ROOT} written without quotes runs - on the board, through the shim, in a monitor (folder with a space)', async () => {
  const { home, cwd } = plugHome({ UserPromptSubmit: [{ hooks: [
    { type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/ctx.js UNQUOTED' },
    { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/ctx.js" QUOTED' },
    { type: 'command', command: 'node $CLAUDE_PLUGIN_ROOT/hooks/ctx.js BARE' }] }] },
  { monitors: [{ name: 'm', command: 'node ${CLAUDE_PLUGIN_ROOT}/mon.js OK' }] });
  const r = BH.runHooksSync(home, 'UserPromptSubmit', { cwd, session_id: 's', prompt: 'hi' }, { provider: 'copilot' });
  assert.deepStrictEqual(r.contexts.sort(), ['BARE', 'QUOTED', 'UNQUOTED'], JSON.stringify(r));
  assert.deepStrictEqual(r.errors, []);
  P.syncPortability(home, cwd, { provider: 'codex' });
  const hooks = json(path.join(home, '.codex', 'hooks.json'));
  const got = [];
  for (const g of hooks.hooks.UserPromptSubmit) {
    const run = cp.spawnSync(g.hooks[0].command, { shell: true, encoding: 'utf8', windowsHide: true, cwd,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd, session_id: 's', prompt: 'hi' }) });
    assert.strictEqual(run.status, 0, run.stderr);
    got.push(JSON.parse(run.stdout.trim().split('\n').pop()).hookSpecificOutput.additionalContext);
  }
  assert.deepStrictEqual(got.sort(), ['BARE', 'QUOTED', 'UNQUOTED']);
  const mon = P.monitorSpecs(home, cwd).monitors.find((m) => /mon\.js/.test(m.command));
  assert.ok(mon, 'the monitor is there');
  if (process.platform === 'win32') assert.ok(!mon.command.includes('\\'), 'forward slashes: ' + mon.command);
  const sh = Shell.findShell();
  const out = cp.spawnSync(sh.file, sh.args(mon.command), { encoding: 'utf8', windowsHide: true, cwd });
  assert.strictEqual(out.stdout.trim(), 'MON-OK', out.stderr);
});

test('fix2: shellResolve - Windows folders go in with forward slashes, quoted only where no quotes are and one is needed', () => {
  const r = 'C:\\Users\\U\\plug x', v = { CLAUDE_PLUGIN_ROOT: r };
  assert.strictEqual(P.shellResolve('node ${CLAUDE_PLUGIN_ROOT}/x.js', v, 'win32'), 'node "C:/Users/U/plug x"/x.js');
  assert.strictEqual(P.shellResolve('node "${CLAUDE_PLUGIN_ROOT}/x.js"', v, 'win32'), 'node "C:/Users/U/plug x/x.js"');
  assert.strictEqual(P.shellResolve("node '${CLAUDE_PLUGIN_ROOT}/x.js'", v, 'win32'), "node 'C:/Users/U/plug x/x.js'");
  assert.strictEqual(P.shellResolve('cd $CLAUDE_PLUGIN_ROOT && ls', { CLAUDE_PLUGIN_ROOT: 'C:\\a\\b' }, 'win32'), 'cd C:/a/b && ls');
  assert.strictEqual(P.shellResolve('echo $CLAUDE_PLUGIN_ROOTS', v, 'win32'), 'echo $CLAUDE_PLUGIN_ROOTS', 'another name is left alone');
  assert.strictEqual(P.shellResolve('x ${CLAUDE_PLUGIN_DATA}/d', { CLAUDE_PLUGIN_ROOT: r, CLAUDE_PLUGIN_DATA: 'D:\\data' }, 'win32'), 'x D:/data/d');
  assert.strictEqual(P.shellResolve('node "${CLAUDE_PLUGIN_ROOT}/x.js"', { CLAUDE_PLUGIN_ROOT: '/home/u/a$b' }, 'linux'), 'node "/home/u/a\\$b/x.js"');
});

test('fix2: a hook that fails is said - the board names it (and a cmd.exe spelling), the shim ends 1 with the reason', async () => {
  const home = mk(), cwd = mk();
  w(path.join(cwd, 'a.txt'), '');
  const winScript = path.join(home, 'scripts', 'ok.js');
  w(winScript, "console.log('ran')");
  const hooksList = [{ type: 'command', command: 'echo boom-why >&2; exit 3' }];
  if (process.platform === 'win32') hooksList.push({ type: 'command', command: 'node ' + winScript + ' x' });   // C:\...\ok.js, no quotes
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    UserPromptSubmit: [{ hooks: hooksList }],
    PostToolUseFailure: [{ matcher: '', hooks: [{ type: 'command', command: 'echo late-why >&2; exit 5' }] }] } }));
  const r = BH.runHooksSync(home, 'UserPromptSubmit', { cwd, session_id: 's', prompt: 'hi' }, { provider: 'copilot' });
  assert.ok(r.errors.some((e) => /結束碼 3/.test(e) && /boom-why/.test(e)), JSON.stringify(r.errors));
  if (process.platform === 'win32') assert.ok(r.errors.some((e) => /cmd\.exe/.test(e) && /C:\//.test(e)), 'the cmd.exe spelling is named: ' + JSON.stringify(r.errors));
  assert.strictEqual(r.blocked, false, 'a failure does not block');
  const r2 = await BH.runHooks(home, 'PostToolUseFailure', { cwd, session_id: 's', tool_name: 'Bash', tool_input: {} }, { provider: 'codex' });
  assert.ok(r2.errors.some((e) => /結束碼 5/.test(e) && /late-why/.test(e)), JSON.stringify(r2.errors));
  P.syncPortability(home, '', { provider: 'codex' });
  const cmd = json(path.join(home, '.codex', 'hooks.json')).hooks.UserPromptSubmit[0].hooks[0].command;
  const run = cp.spawnSync(cmd, { shell: true, encoding: 'utf8', windowsHide: true, cwd,
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd, session_id: 's', prompt: 'hi' }) });
  assert.strictEqual(run.status, 0, 'a failed hook does not end the shim with a code a CLI may read as a refusal: ' + run.status);
  assert.strictEqual(String(run.stdout || '').trim(), '', 'nor is its output read as an answer');
  assert.ok(/失敗/.test(run.stderr) && /boom-why/.test(run.stderr), run.stderr);
});

// ---- .gemini/.env: the board's two blocks and the user's own lines ----
const envAndSecret = (home) => {
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { s2: { command: 'node', args: ['y.js'], env: { API_KEY: 'sekret2' } } } }));
  w(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { FOO: 'bar' } }));
};
test('fix2: settings env and an MCP secret - three syncs and the secret is still in .gemini/.env (and config.toml stays put)', () => {
  const home = mk();
  envAndSecret(home);
  const envf = path.join(home, '.gemini', '.env');
  let last = null;
  for (let i = 1; i <= 3; i++) {
    const r = P.syncPortability(home, '', { provider: 'gemini' });
    const t = read(envf);
    assert.ok(t.includes('sekret2') && /FOO="bar"/.test(t), 'sync ' + i + ': ' + t);
    assert.ok(!r.degraded.some((x) => /手寫/.test(x)), 'sync ' + i + ' did not call the board\'s own block hand-written');
    if (last !== null) assert.strictEqual(t, last, 'sync ' + i + ' changed nothing');
    last = t;
  }
  const codexHome = mk();
  envAndSecret(codexHome);
  const toml = path.join(codexHome, '.codex', 'config.toml');
  P.syncPortability(codexHome, '', { provider: 'codex' });
  const first = read(toml);
  assert.ok(first.includes('sekret2') && first.includes('FOO'), first);
  for (let i = 2; i <= 3; i++) { P.syncPortability(codexHome, '', { provider: 'codex' }); assert.strictEqual(read(toml), first, 'codex sync ' + i); }
});

test('fix2: a line the user writes into .gemini/.env stays; the secret then rides board state and injection', () => {
  const home = mk();
  envAndSecret(home);
  const envf = path.join(home, '.gemini', '.env');
  P.syncPortability(home, '', { provider: 'gemini' });
  fs.appendFileSync(envf, 'MY_OWN=1\n');
  for (let i = 0; i < 2; i++) P.syncPortability(home, '', { provider: 'gemini' });
  const t = read(envf);
  assert.ok(/^MY_OWN=1$/m.test(t), t);
  assert.ok(!t.includes('sekret2'), 'not appended to a hand-written .env');
  assert.ok(Object.values(P.envFor(home, '', 'gemini')).includes('sekret2'), 'injected instead');
  assert.ok(!Object.values(P.envFor(home, '', 'codex')).includes('sekret2'), 'Gemini only');
});

test('fix2: a .gemini/.env written before the MCP keys were recorded is taken over once, then stays', () => {
  const home = mk();
  envAndSecret(home);
  const envf = path.join(home, '.gemini', '.env');
  P.syncPortability(home, '', { provider: 'gemini' });
  // the older manifest: no record of the MCP block's keys
  const manFile = P.statePaths(home).manifestFile;
  const man = json(manFile);
  for (const k of Object.keys(man.mcp || {})) if (/\.env$/.test(k)) delete man.mcp[k];
  w(manFile, JSON.stringify(man));
  P.syncPortability(home, '', { provider: 'gemini' });
  const once = read(envf);
  assert.ok(once.includes('sekret2'), once);
  assert.ok(Object.keys(json(manFile).mcp).some((k) => /\.env$/.test(k)), 'recorded now');
  P.syncPortability(home, '', { provider: 'gemini' });
  assert.strictEqual(read(envf), once, 'stable from then on');
});

// ---- a source that cannot be read: the whole set stays as it was ----
test('fix2: an MCP source that cannot be read keeps the Gemini secrets with the entries (.env lines, board state, injection)', () => {
  // in .env
  const home = mk();
  envAndSecret(home);
  P.syncPortability(home, '', { provider: 'gemini' });
  w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: [] }));
  P.syncPortability(home, '', { provider: 'gemini' });
  assert.ok(json(path.join(home, '.gemini', 'settings.json')).mcpServers.s2, 'entry kept');
  assert.ok(read(path.join(home, '.gemini', '.env')).includes('sekret2'), 'its secret kept');
  // in board state (a hand-written .env)
  const h2 = mk();
  envAndSecret(h2);
  w(path.join(h2, '.gemini', '.env'), 'MY_OWN=1\n');
  P.syncPortability(h2, '', { provider: 'gemini' });
  assert.ok(Object.values(P.envFor(h2, '', 'gemini')).includes('sekret2'), 'held in board state');
  w(path.join(h2, '.claude.json'), JSON.stringify({ mcpServers: 'x' }));
  P.syncPortability(h2, '', { provider: 'gemini' });
  assert.ok(json(path.join(h2, '.gemini', 'settings.json')).mcpServers.s2, 'entry kept');
  assert.ok(Object.values(P.envFor(h2, '', 'gemini')).includes('sekret2'), 'its secret still injected');
  // a project .mcp.json
  const h3 = mk(), cwd = mk();
  w(path.join(cwd, 'a.txt'), '');
  w(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { ps: { command: 'node', args: ['q.js'], env: { API_KEY: 'sekretJ' } } } }));
  P.syncPortability(h3, cwd, { provider: 'gemini' });
  assert.ok(read(path.join(cwd, '.gemini', '.env')).includes('sekretJ'));
  w(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: [] }));
  P.syncPortability(h3, cwd, { provider: 'gemini' });
  assert.ok(json(path.join(cwd, '.gemini', 'settings.json')).mcpServers.ps, 'project entry kept');
  assert.ok(read(path.join(cwd, '.gemini', '.env')).includes('sekretJ'), 'project secret kept');
});

test('fix2: a plugin LSP config that cannot be read keeps what was converted from it (Copilot, Codex, Gemini), spec file included', () => {
  for (const prov of ['copilot', 'codex', 'gemini']) {
    const { home, plug } = plugHome({});
    w(path.join(plug, '.lsp.json'), JSON.stringify({ tsl: { command: 'tsls', args: ['--stdio'], extensionToLanguage: { '.ts': 'typescript' } } }));
    P.syncPortability(home, '', { provider: prov });
    const dest = prov === 'copilot' ? path.join(home, '.copilot', 'lsp-config.json') : prov === 'codex' ? path.join(home, '.codex', 'config.toml') : path.join(home, '.gemini', 'settings.json');
    const before = read(dest);
    assert.ok(/tsl/.test(before), prov + ': converted: ' + before);
    const specs = () => { try { return fs.readdirSync(path.join(P.statePaths(home).stateDir, 'mcp-proxy-specs')).sort(); } catch (e) { return []; } };
    const specsBefore = specs();
    w(path.join(plug, '.lsp.json'), '{');
    const r = P.syncPortability(home, '', { provider: prov });
    assert.strictEqual(read(dest), before, prov + ': left as it was');
    assert.deepStrictEqual(specs(), specsBefore, prov + ': the bridge spec it points at is still there');
    assert.ok(r.skipped.some((x) => /LSP/.test(x) && /讀不懂/.test(x)), prov + ': said');
  }
});

test('fix2: a proxy spec a Gemini/Codex entry points at is not swept while the entry stays (paths written with doubled backslashes)', () => {
  for (const prov of ['codex', 'gemini']) {
    const home = mk();
    w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { ws1: { type: 'ws', url: 'wss://example.invalid/x' } } }));
    P.syncPortability(home, '', { provider: prov });
    const dir = path.join(P.statePaths(home).stateDir, 'mcp-proxy-specs');
    const before = fs.readdirSync(dir);
    assert.strictEqual(before.length, 1, prov);
    w(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: [] }));
    P.syncPortability(home, '', { provider: prov });
    assert.deepStrictEqual(fs.readdirSync(dir), before, prov + ': spec kept with its entry');
  }
});

// ---- commands: queries and here-documents ----
test('fix2: command -v rm / type rm is a question, command rm runs; a here-document body is checked too (it may be run)', () => {
  const hit = (line, scope) => C.commandSegments(line).some((s) => P.segmentMatchesScope(scope, s));
  for (const q of ['command -v rm', 'command -V rm', 'command -pv rm', 'type rm', 'which rm', 'hash rm']) assert.ok(!hit(q, 'rm:*'), q);
  for (const x of ['command rm x', 'command -p rm x', 'command rm -v x']) assert.ok(hit(x, 'rm:*'), x);
  for (const t of ['cat <<EOF | bash\nrm -rf /\nEOF', 'cat <<EOF | sh -s\nrm x\nEOF', 'source /dev/stdin <<EOF\nrm x\nEOF', '. /dev/stdin <<EOF\nrm x\nEOF', 'eval "$(cat <<EOF\nrm x\nEOF\n)"', 'cat <<EOF\n$(rm x)\nEOF', 'cat <<-EOF\n\trm x\n\tEOF']) assert.ok(hit(t, 'rm:*'), JSON.stringify(t));
  for (const t of ['command -v x; rm -rf /', 'command -v x && rm -rf /', 'if command -v x; then rm -rf /; fi']) assert.ok(hit(t, 'rm:*'), 'a question does not hide what follows it: ' + t);
  // a quote inside a comment opens nothing; a here-string's text may be run
  for (const t of ["# don't\nrm -rf /", "ls # it's here\nrm x", "bash <<EOF\nls # it's\nrm x\nEOF", "cat <<EOF | bash\n# don't\nrm x\nEOF", 'bash <<<"rm x"', "bash <<< 'rm x'", 'sh <<<rm']) assert.ok(hit(t, 'rm:*'), JSON.stringify(t));
  for (const t of ['echo a#b', 'echo ${#x}', 'git log --grep=#rm', 'echo hi # rm x']) assert.ok(!hit(t, 'rm:*'), 'not a comment, or the rm is in one: ' + JSON.stringify(t));
  // a # inside quotes is text, not a comment; $'...' quoting is taken off like the others
  for (const t of ['echo "#"; rm -rf /', "echo '#'; rm x", 'echo "# x" && rm y', "bash -c $'rm x'", "bash <<< $'rm x'", "$'rm' x", 'bash -c $"rm x"', "bash -c $'r\\x6d x'", "bash -c $'\\162\\155 x'", "bash -c $'\\u0072m x'", "bash -c $'echo a\\x3b rm b'", "$'\\x72\\x6d' y", "echo $'\\c'; rm x", "echo $'\\c\\\\'; rm x", "$'rm\\0' x", "$'rm\\x00' x", "$'rm\\u0000' x", "$'rm\\400' x", "$'rm\\c@' x", "bash -c $'echo a\\nrm b'"]) assert.ok(hit(t, 'rm:*'), JSON.stringify(t));
  for (const t of ['bash <<EOF\nrm -rf /\nEOF', 'sudo sh <<"X"\nrm x\nX', 'cat <<EOF; rm y\nbody\nEOF', 'cat <<EOF\nbody\nEOF\nrm z']) assert.ok(hit(t, 'rm:*'), JSON.stringify(t));
  assert.ok(hit("sh <<'X'\ngit push\nX", 'git push:*'));
  assert.ok(!hit('cat <<EOF\ngit status\nEOF', 'git push:*'));
});

test('fix2: a literal secret in MCP args is a secret-like flag with a key-like value - not --no-auth, --auth oauth, --api-key-env NAME', () => {
  for (const a of [['--no-auth', 'server.js'], ['--auth', 'oauth'], ['--api-key-env', 'MY_KEY'], ['--auth=none'], ['--token', '${TOK}'], ['--token', '$TOK'], ['--token-file', '/x']]) {
    assert.strictEqual(P.argsHoldSecret(a), false, JSON.stringify(a));
  }
  for (const a of [['--token', 'abc123def'], ['--token=abc123'], ['--api-key', 'sk-xyz'], ['--auth', 'sk-123'], ['API_KEY=sekret'], ['x', '--password', 'hunter2'], ['--api-key', 'AKIAIOSFODNN7EXAMPLE'], ['--client-secret', 'S3CR3T'], ['--access-key', 'AKIAX'], ['--api-key=MY_KEY']]) {
    assert.strictEqual(P.argsHoldSecret(a), true, JSON.stringify(a));
  }
});

// $'...' is decoded the way bash decodes it - judged by what bash itself printed for each escape kind (fixtures/
// ansic-bash.json, rebuilt by fixtures/ansic-bash-build.js from ansic-bash-gen.sh, printf only; each row also checks the
// string ends where bash ends it, since END must come out as its own word), not by examples picked here (review
// 2026-12-20: \x, octal, \c and NUL each slipped past a hand-picked list in turn).
test('fix3: every ANSI-C escape decodes to the bytes bash makes of it', () => {
  const C = require('../lib/cmdwords');
  const rows = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ansic-bash.json'), 'utf8'));
  assert.ok(rows.length >= 40, 'the table covers every escape kind');
  const bad = [];
  for (const r of rows) {
    const got = C.commandSegments("printf %s $'" + r.lit + "' END")[0];   // the first reading decodes; the second is quote-blind
    if (got !== 'printf %s ' + r.bash + ' END') bad.push(JSON.stringify(r.lit) + ' bash ' + JSON.stringify(r.bash) + ' got ' + JSON.stringify(got));
  }
  assert.deepStrictEqual(bad, []);
  // and wherever else a string's end is looked for: inside $( ), "$( )", <( ), with a quoted ) after it - a string
  // ending one quote early would close the ( ) there - the command after it is its own
  const lost = [];
  for (const r of rows) {
    for (const w of ["echo $(printf %s $'" + r.lit + "' ')' ; rm z)", "echo \"$(printf %s $'" + r.lit + "' ')' ; rm z)\"", "cat <(printf %s $'" + r.lit + "' ')' ; rm z)"]) {
      if (!C.commandSegments(w).includes('rm z')) lost.push(w);
    }
  }
  assert.deepStrictEqual(lost, []);
  for (const w of ["echo $(echo $'\\'' ')' ; rm z)", "echo $(echo $'a\\'b)' ) ; rm z", "echo $(echo hi # it's )\nrm z)", "x=$(ls # (\n) ; rm z"]) assert.ok(C.commandSegments(w).includes('rm z'), JSON.stringify(w));
  const B = String.fromCharCode(92), BT = String.fromCharCode(96);
  for (const w of ["echo $(echo $$'" + B + "' ) ; rm z", "echo $$'" + B + "' ; rm z", 'echo "$(echo x' + B + ' #y )"; rm z', 'cat <(echo a)#x ; rm z',
    'echo "$(case x in x) echo;; esac ; rm z)"', 'echo "$(echo "$(echo ")")" ; rm z)"', "echo $(cat <<E\n)'\nE\nrm z)", 'echo "$(echo ${x:-)} ; rm z)"',
    'echo $((rm z); echo x)', 'echo "' + BT + 'echo ' + B + BT + 'echo a' + B + BT + ' ; rm z' + BT + '"', 'echo "${x:-"\'"}" ; rm z ; echo "\'"', "cat <<$'E'\nit's\nE\nrm z"]) {
    assert.ok(C.commandSegments(w).some((x) => /^rm z/.test(x)), 'a misread end hides nothing: ' + JSON.stringify(w));
  }
  // the same decoder in the hook shim (carried as source text)
  const shimFn = new Function('return ' + C.commandSegments.toString())();
  for (const r of rows) assert.deepStrictEqual(shimFn("printf %s $'" + r.lit + "' END"), C.commandSegments("printf %s $'" + r.lit + "' END"), r.lit);
});
