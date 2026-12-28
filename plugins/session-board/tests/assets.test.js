'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/assets.test.js
// Asset ledger phase 0 (2026-12-18): every scanned asset is one row with a
// per-provider status (nothing silently missing), and the smoke verification
// seeds, asks, records, and cleans up after itself.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const A = require('../lib/assets');

const made = [];
const tmp = () => { const d = tmpDir('session-board-assets-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

function fixture() {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndisable-model-invocation: true\n---\nx\n');
  mk(path.join(home, '.claude', 'agents', 'a1.md'), '---\nname: a1\nmodel: opus\ntools: Read\n---\nx\n');
  mk(path.join(home, '.claude', 'agents', 'sub', 'a2.md'), '---\nname: a2\n---\nx\n');
  mk(path.join(home, '.claude', 'commands', 'c1.md'), '---\ndescription: c\n---\n$ARGUMENTS\n');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    model: 'opus', env: { A: '1' }, outputStyle: 'mine',
    hooks: {
      Notification: [{ hooks: [{ type: 'command', command: 'echo hi' }] }],
      PostToolUseFailure: [{ hooks: [{ type: 'command', command: 'echo x' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo y' }] }],
      Stop: [{ hooks: [{ type: 'prompt', prompt: 'check' }] }],
    },
  }));
  mk(path.join(home, '.claude', 'output-styles', 'mine.md'), 'style\n');
  mk(path.join(home, '.claude', 'CLAUDE.md'), '@other.md\nrule\n');
  mk(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { pw: { command: 'npx', args: ['x'] }, bad: { type: 'ws', url: 'ws://x' } },
    projects: { [proj]: { mcpServers: { local1: { command: 'node' } } } },
  }));
  mk(path.join(proj, 'CLAUDE.md'), '# proj\n');
  mk(path.join(proj, 'CLAUDE.local.md'), '# local\n');
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { proj1: { command: 'node', args: ['s.js'] } } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo p' }] }] } }));
  mk(path.join(proj, '.claude', 'skills', 'ps', 'SKILL.md'), '---\nname: ps\n---\nx\n');
  return { home, proj };
}
const row = (inv, kind, name) => inv.rows.find((r) => r.kind === kind && r.name === name);

test('ledger: every asset one row, statuses per provider, nothing silent', () => {
  const { home, proj } = fixture();
  const inv = A.inventory(home, proj);
  assert.strictEqual(inv.total, inv.rows.length);
  for (const p of A.PROVIDERS) {
    const s = inv.summary[p];
    assert.strictEqual(s.verified + s.converted + s.proxy + s.degraded + s.blocked, inv.total, p + ' summary adds up');
  }
  assert.strictEqual(row(inv, 'skill', 's1').providers.codex.status, 'proxy');          // disable-model-invocation -> openai.yaml
  // disable-model-invocation (2026-12-24): Copilot reads the field itself ("Add disable-model-invocation: true to
  // keep the agent from using it on its own", copilot help skills) and the copy keeps it; Gemini has no such switch.
  assert.strictEqual(row(inv, 'skill', 's1').providers.copilot.status, 'converted');
  assert.ok(row(inv, 'skill', 's1').providers.copilot.notes.some((x) => /disable-model-invocation 這個欄位原樣帶過去/.test(x)));
  assert.strictEqual(row(inv, 'skill', 's1').providers.gemini.status, 'degraded');
  {
    // the copy Copilot reads (personal skills go to ~/.agents/skills, one folder for all three) really keeps the field
    require('../lib/copilot').syncSkills(home);
    const copy = path.join(home, '.agents', 'skills', 's1', 'SKILL.md');
    assert.match(fs.readFileSync(copy, 'utf8'), /^disable-model-invocation:\s*true/m, copy + ' still carries the field the note says it carries');
  }
  assert.strictEqual(row(inv, 'agent', 'a1').providers.gemini.status, 'degraded');      // model/tools dropped
  const nested = row(inv, 'agent', 'sub:a2');
  assert.strictEqual(nested.providers.codex.status, 'degraded');                        // nested flattened, renamed
  assert.ok(nested.providers.codex.reasons.some((x) => x.includes('sub-a2')), 'mapping on the row');
  assert.strictEqual(row(inv, 'command', 'c1').providers.codex.status, 'converted');
  const notif = inv.rows.find((r) => r.kind === 'hook' && /Notification/.test(r.name));
  assert.strictEqual(notif.providers.codex.status, 'proxy');   // board fires it at turn end
  assert.strictEqual(notif.providers.copilot.status, 'converted');
  const fail = inv.rows.find((r) => r.kind === 'hook' && /PostToolUseFailure/.test(r.name));
  for (const p of A.PROVIDERS) assert.strictEqual(fail.providers[p].status, 'proxy');   // board fires it from the event stream
  const ups = inv.rows.find((r) => r.kind === 'hook' && /UserPromptSubmit/.test(r.name));
  assert.strictEqual(ups.providers.copilot.status, 'proxy');   // board runs it before sending
  assert.strictEqual(row(inv, 'mcp', 'pw').providers.codex.status, 'converted');
  assert.strictEqual(row(inv, 'mcp', 'bad').providers.gemini.status, 'proxy');          // ws via the stdio bridge
  assert.strictEqual(row(inv, 'mcp', 'local1').providers.codex.status, 'converted');    // local scope, git-excluded dest
  assert.strictEqual(row(inv, 'mcp', 'local1').providers.copilot.status, 'blocked');    // private scope, no copilot dest
  const promptHook = inv.rows.find((r) => r.kind === 'hook' && /Stop/.test(r.name) && r.scope === '個人');
  for (const p of A.PROVIDERS) assert.strictEqual(promptHook.providers[p].status, 'proxy', 'prompt hook judged by target CLI: ' + p);
  assert.ok(promptHook.providers.codex.reasons.some((x) => /token/.test(x)), 'token cost said');
  const off = A.inventory(home, proj, { promptHooks: false });
  assert.strictEqual(off.rows.find((r) => r.kind === 'hook' && /Stop/.test(r.name) && r.scope === '個人').providers.codex.status, 'degraded');
  assert.ok(inv.modelMap && inv.modelMap.effective.codex.opus, 'model mapping rides the ledger for the editor');
  assert.strictEqual(row(inv, 'mcp', 'proj1').providers.copilot.status, 'converted');  // native
  assert.strictEqual(row(inv, 'settings', 'model').providers.codex.status, 'degraded');   // mapped, capability not equivalent
  assert.ok(row(inv, 'settings', 'model').providers.codex.reasons.some((x) => /不等價/.test(x)));
  assert.strictEqual(row(inv, 'settings', 'env').providers.gemini.status, 'proxy');   // board injection + .env file
  assert.strictEqual(row(inv, 'output-style', 'mine').providers.copilot.status, 'converted');   // selected style merged into mirror
  assert.strictEqual(row(inv, 'claude-md', 'CLAUDE.md').providers.codex.status, 'degraded');  // @import other.md missing
  assert.strictEqual(row(inv, 'claude-md', 'CLAUDE.local.md').providers.codex.status, 'converted');   // git-excluded mirror
  assert.strictEqual(row(inv, 'skill', 'ps').providers.codex.status, 'converted');        // project skill synced
  assert.strictEqual(row(inv, 'skill', 'ps').providers.copilot.status, 'converted');
  const projHook = inv.rows.find((r) => r.kind === 'hook' && r.scope === '專案');
  assert.strictEqual(projHook.providers.codex.status, 'converted');   // project hooks converted
  // every blocked/degraded row says why, for every provider in that state
  for (const r of inv.rows) for (const p of A.PROVIDERS) {
    const st = r.providers[p];
    if (st.status === 'blocked' || st.status === 'degraded') assert.ok(st.reasons.length, r.kind + ' ' + r.name + ' ' + p + ' has a reason');
  }
});

test('verify: seeds, asks, records, cleans up; ledger lifts converted rows', async () => {
  const { home, proj } = fixture();
  const settingsBefore = fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8');
  const claudeJsonBefore = fs.readFileSync(path.join(home, '.claude.json'), 'utf8');
  const asked = [];
  const result = await A.runVerify({
    homeDir: home, cwd: proj, provider: 'codex', cliVersion: 'codex 1.0',
    sync: () => ({ synced: [] }),
    ask: async (prompt) => {
      asked.push(prompt);
      // the seeds are in place while asking
      assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'session-board-verify', 'SKILL.md')));
      const check = A.VERIFY_CHECKS.find((c) => c.prompt === prompt);
      return 'reply ' + check.expect;
    },
  });
  assert.strictEqual(asked.length, A.VERIFY_CHECKS.length);
  for (const c of A.VERIFY_CHECKS) assert.strictEqual(result.checks[c.id].status, 'pass', c.id);
  // seeds gone; user settings content identical (selective seed removal
  // preserves concurrent edits, so formatting may normalize)
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'session-board-verify')));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'agents', 'session-board-verify.md')));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')), JSON.parse(settingsBefore));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')), JSON.parse(claudeJsonBefore));
  // recorded in the manifest; converted rows of checked kinds become verified
  const inv = A.inventory(home, proj, { cliVersions: { codex: 'codex 1.0' } });
  assert.strictEqual(row(inv, 'mcp', 'pw').providers.codex.status, 'verified');
  assert.ok(row(inv, 'mcp', 'pw').providers.codex.verifiedAt);
  assert.strictEqual(row(inv, 'command', 'c1').providers.codex.status, 'converted');   // no check covers commands
  // a different CLI version: verification is stale, said not hidden
  const stale = A.inventory(home, proj, { cliVersions: { codex: 'codex 2.0' } });
  assert.strictEqual(row(stale, 'mcp', 'pw').providers.codex.status, 'converted');
  assert.ok(row(stale, 'mcp', 'pw').providers.codex.notes.some((n) => /舊版 CLI/.test(n)));
});

test('verify: prepare runs after the seeds are converted, before the first check; its failure skips nothing (review 2026-12-22)', async () => {
  const order = [];
  let seen = null;
  const { home, proj } = fixture();
  const ok = await A.runVerify({
    homeDir: home, cwd: proj, provider: 'codex', cliVersion: 'codex 1.0',
    sync: () => { order.push('sync'); return { synced: [] }; },
    prepare: async (seeds) => { order.push('prepare'); seen = seeds; },
    ask: async (prompt) => { order.push('ask'); return 'reply ' + A.VERIFY_CHECKS.find((c) => c.prompt === prompt).expect; },
  });
  assert.deepStrictEqual(order.slice(0, 3), ['sync', 'prepare', 'ask']);
  assert.strictEqual(order.filter((x) => x === 'prepare').length, 1);
  assert.ok(Array.isArray(seen.hookSeeds.commands) && seen.hookSeeds.commands.length === 4, 'two seed hooks: bare command and shim line each');
  // the shim lines are exactly what the real sync writes into Codex's hooks.json
  {
    const P = require('../lib/portability');
    const h2 = tmp();
    const s2 = A.verifySeeds(h2);
    fs.mkdirSync(path.join(h2, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(h2, '.claude', 'settings.json'), JSON.stringify({ hooks: Object.fromEntries(Object.entries(s2.hookEntries).map(([k, v]) => [k, [v]])) }));
    const out = P.convertHooks(h2, P.statePaths(h2).shimFile, { skipped: [], degraded: [], proxy: [] }, 'codex', {});
    const written = [];
    JSON.stringify(out, (k, v) => { if (k === 'command' && typeof v === 'string') written.push(v); return v; });
    assert.strictEqual(written.length, 2, JSON.stringify(out).slice(0, 400));
    for (const w of written) assert.ok(s2.hookSeeds.commands.includes(w), 'the synced seed line is one the verify process trusts: ' + w);
  }
  for (const c of A.VERIFY_CHECKS) assert.strictEqual(ok.checks[c.id].status, 'pass', c.id);
  const f2 = fixture();
  let asked = 0;
  const thrown = await A.runVerify({
    homeDir: f2.home, cwd: f2.proj, provider: 'codex', cliVersion: 'codex 1.0',
    sync: () => ({ synced: [] }),
    prepare: async () => { throw new Error('codex hooks/list failed'); },
    ask: async () => { asked++; return 'nothing expected here'; },
  });
  assert.strictEqual(asked, A.VERIFY_CHECKS.length, 'every check still asked');
  for (const c of A.VERIFY_CHECKS) assert.strictEqual(thrown.checks[c.id].status, 'fail', c.id + ': not passed for free');
});

test('verify: a failing check is recorded as fail, cleanup still happens', async () => {
  const { home, proj } = fixture();
  const result = await A.runVerify({
    homeDir: home, cwd: proj, provider: 'gemini', cliVersion: 'gemini 1',
    sync: () => ({}),
    ask: async () => 'no token here',
  });
  for (const c of A.VERIFY_CHECKS) assert.strictEqual(result.checks[c.id].status, 'fail', c.id);
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'session-board-verify')));
  const inv = A.inventory(home, proj);
  assert.strictEqual(row(inv, 'mcp', 'pw').providers.gemini.status, 'converted');
  // a failure says what likely happened, not just a token name (2026-12-22)
  assert.match(result.checks.denyHook.why, /hook 沒有觸發/);
  assert.match(A.failWhy(A.VERIFY_CHECKS.find((c) => c.id === 'mcp'),
    'MCP tool call requires approval, but approval policy is never'), /被授權擋下/);
  assert.match(A.failWhy(A.VERIFY_CHECKS.find((c) => c.id === 'agent'), 'agent not found'), /找不到這個 agent/);
  assert.doesNotMatch(A.failWhy(A.VERIFY_CHECKS.find((c) => c.id === 'denyHook'), 'bash: SBVERIFY7F3A-DENY: command not found'), /找不到/,
    'a hook check quoting the command\'s own "not found" is not read as the hook missing');
});

test('verify leftovers in an older seed wording are still taken away; the user\'s own file is not', () => {
  const { home } = fixture();
  A.seedVerify(home, '');   // ... and the board ended here, under an older wording
  const dir = path.join(home, '.claude', 'session-board', 'portability');
  const echo = path.join(dir, 'verify-mcp.js'), deny = path.join(dir, 'verify-deny.js');
  fs.writeFileSync(echo, fs.readFileSync(echo, 'utf8').replace(',annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}', ''));
  fs.writeFileSync(deny, fs.readFileSync(deny, 'utf8').replace('-BLOCKED-4D2', '-BLOCKED'));
  const r = A.clearVerifyLeftovers(home);
  assert.strictEqual(r.busy, false);
  assert.ok(!fs.existsSync(echo), 'the pre-annotations echo seed is recognised and gone, not a permanent 已存在');
  assert.ok(!fs.existsSync(deny), 'the old deny wording likewise');
  // a file of the user's at a seed path is never a seed, whatever it says
  fs.writeFileSync(echo, 'mine\n');
  A.clearVerifyLeftovers(home);
  assert.strictEqual(fs.readFileSync(echo, 'utf8'), 'mine\n');
});

test('verify: a converted MCP seed nobody owns is taken away, so the MCP check cannot pass on it; an edited one stays (2026-12-23)', async () => {
  const P = require('../lib/portability');
  const { home, proj } = fixture();
  const toml = path.join(home, '.codex', 'config.toml'), copilot = path.join(home, '.copilot', 'mcp-config.json');
  const script = A.verifySeeds(home).mcpEntry.args[0];
  const mine = '[mcp_servers.mine]\ncommand = "node"\n';
  const orphan = '\n[mcp_servers.session-board-verify]\ncommand = "node"\nargs = [' + JSON.stringify(script) + ']\n';
  fs.mkdirSync(path.dirname(toml), { recursive: true }); fs.mkdirSync(path.dirname(copilot), { recursive: true });
  fs.writeFileSync(toml, mine + orphan);
  fs.writeFileSync(copilot, JSON.stringify({ mcpServers: { mine: { type: 'local', command: 'x' }, 'session-board-verify': P.convertMcp('session-board-verify', A.verifySeeds(home).mcpEntry, 'copilot', '', { skipped: [], degraded: [], proxy: [] }, {}) } }));
  const r = A.clearVerifyLeftovers(home);
  assert.ok(r.cleared.includes(toml) && r.cleared.includes(copilot), JSON.stringify(r.cleared));
  assert.strictEqual(fs.readFileSync(toml, 'utf8').trim(), mine.trim());
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(copilot, 'utf8')).mcpServers), ['mine']);
  const edited = mine + orphan.replace('"node"', '"node18"');
  fs.writeFileSync(toml, edited);
  A.clearVerifyLeftovers(home);
  assert.strictEqual(fs.readFileSync(toml, 'utf8'), edited, 'changed by the user: theirs');
  // a whole verify with the real sync, starting from the orphan: the conversion writes it itself, and nothing is left
  fs.writeFileSync(toml, mine + orphan);
  const seen = [];
  const res = await A.runVerify({ homeDir: home, cwd: proj, provider: 'codex', cliVersion: 'c 1',
    onResult: (c, checks) => seen.push(c.id + ':' + checks[c.id].status),
    ask: async (prompt) => {
      const own = JSON.parse(fs.readFileSync(P.statePaths(home).manifestFile, 'utf8')).mcp[toml].names;
      assert.ok(own['session-board-verify'], 'written and owned by this sync, not the leftover');
      return A.VERIFY_CHECKS.find((c) => c.prompt === prompt).expect;
    } });
  assert.strictEqual(res.checks.mcp.status, 'pass', res.checks.mcp.why);
  assert.deepStrictEqual(seen, A.VERIFY_CHECKS.map((c) => c.id + ':pass'), 'each verdict is said as it falls');
  assert.ok(!fs.readFileSync(toml, 'utf8').includes('session-board-verify'), fs.readFileSync(toml, 'utf8'));
});

test('verify seed MCP echo declares itself read-only (approval never refuses unannotated tools)', async () => {
  const { home } = fixture();
  const undo = A.seedVerify(home, '');
  try {
    const script = path.join(home, '.claude', 'session-board', 'portability', 'verify-mcp.js');
    const { execFileSync } = require('child_process');
    const out = execFileSync(process.execPath, [script], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n', encoding: 'utf8', timeout: 10000 });
    const tool = JSON.parse(out.trim()).result.tools[0];
    assert.strictEqual(tool.annotations.readOnlyHint, true);
    assert.strictEqual(tool.annotations.destructiveHint, false);
  } finally { undo(); }
});

// Phase 3 (2026-12-19): transcript hooks are proxy rows with the write-back
// limit stated, plugin rows carry snapshot state, and a recorded
// translation failure is its own degraded row.
test('ledger phase 3: transcript proxy, snapshot note, translation failure row', () => {
  const home = tmp();
  const plug = path.join(home, 'plugT');
  mk(path.join(plug, 'hooks', 'read.js'),
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);require('fs').readFileSync(p.transcript_path,'utf8');});\n");
  mk(path.join(plug, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/read.js"' }] }],
  } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'plugT@m': [{ installPath: plug, scope: 'user' }] } }));
  mk(path.join(home, '.claude', 'session-board', 'portability', 'transcript-errors.jsonl'),
    JSON.stringify({ provider: 'gemini', src: '/x/session-1.json', why: '翻不出', at: '2026-12-19T00:00:00Z' }) + '\n');
  const inv = A.inventory(home, '');
  const hook = inv.rows.find((r) => r.kind === 'hook' && /Stop/.test(r.name));
  assert.strictEqual(hook.providers.codex.status, 'proxy');
  assert.ok(hook.providers.codex.reasons.some((s) => /翻譯副本/.test(s) && /寫回 transcript 不支援/.test(s)),
    'proxy reason states the limit: ' + hook.providers.codex.reasons);
  assert.ok(hook.providers.codex.notes.some((s) => /快照/.test(s)), 'snapshot note on the hook row');
  const plugin = row(inv, 'plugin', 'plugT');
  assert.ok(plugin.providers.codex.reasons.some((s) => /快照尚未做/.test(s)), 'snapshot not-yet-made stated, not claimed: ' + plugin.providers.codex.reasons);
  const terr = inv.rows.find((r) => r.kind === 'transcript');
  assert.ok(terr, 'translation failure is a row');
  assert.strictEqual(terr.providers.gemini.status, 'degraded');
  assert.strictEqual(terr.providers.codex.status, 'converted');
});

// ---- Copilot runs a project's own hooks by itself, in a folder it trusts (2026-12-26) ----
// The ledger asks what the sync asks (P.copilotTrusts, P.copilotOwnRun): in a folder Copilot does not trust nothing
// is said; in one it trusts a hook the board carries over runs twice, and the row says so.
test('ledger: a project\'s own hook on Copilot runs twice only in a folder Copilot trusts; the MCP note follows the same list', () => {
  const { execFileSync } = require('child_process');
  const P = require('../lib/portability');
  const hk = (command, matcher) => [Object.assign(matcher ? { matcher } : {}, { hooks: [{ type: 'command', command }] })];
  const home = tmp(), proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# p\n');
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [...hk('echo stop'), { hooks: [{ type: 'prompt', prompt: '檢查' }] }], SessionStart: hk('echo start'), PreCompact: hk('echo compact') } }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { SessionStart: hk('echo local-start') } }));
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: hk('echo personal') } }));
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { probe: { command: 'node', args: ['x.js'] } } }));
  const trust = (list) => mk(path.join(home, '.copilot', 'config.json'), '// managed automatically\n' + (typeof list === 'string' ? list : JSON.stringify({ trustedFolders: list })) + '\n');
  const hooksOf = (inv, name) => inv.rows.filter((r) => r.kind === 'hook' && r.name === name);
  const hook = (inv, name) => { const rows = hooksOf(inv, name); assert.strictEqual(rows.length, 1, name + ': one row, got ' + inv.rows.filter((r) => r.kind === 'hook').map((r) => r.name).join(' | ')); return rows[0]; };
  const about = (cell) => [...cell.reasons, ...cell.notes].filter((x) => /Copilot 信任這個資料夾|Copilot 的信任清單/.test(x));
  const mcpNotes = (inv) => inv.rows.filter((r) => r.kind === 'mcp').flatMap((r) => r.providers.copilot.notes).filter((x) => /Copilot 自己讀專案 \.mcp\.json/.test(x));
  const ids = (inv, p) => inv.plain.groups[p].map((g) => g.id);
  // not trusted: nothing about a second run anywhere, and the MCP still asks for the folder to be trusted
  let inv = A.inventory(home, proj);
  for (const r of inv.rows.filter((x) => x.kind === 'hook')) for (const p of A.PROVIDERS) assert.deepStrictEqual(about(r.providers[p]), [], r.name + ', ' + p);
  assert.ok(!ids(inv, 'copilot').some((id) => /^copilot-hook-/.test(id)), ids(inv, 'copilot').join(' '));
  assert.deepStrictEqual(mcpNotes(inv), ['Copilot 自己讀專案 .mcp.json，資料夾要先信任']);
  assert.ok(ids(inv, 'copilot').includes('copilot-folder-trust') && !ids(inv, 'copilot').includes('copilot-folder-trusted'));
  const before = hook(inv, '專案 SessionStart').providers.copilot.status;
  // trusted
  trust([proj]);
  inv = A.inventory(home, proj);
  for (const name of ['專案 SessionStart', '專案本機 SessionStart']) {
    const c = hook(inv, name).providers.copilot;
    assert.deepStrictEqual(about(c), [P.COPILOT_OWN_WORDS.twice], name);
    assert.strictEqual(c.status, 'degraded', name + ' (was ' + before + ')');
    assert.strictEqual(c.level, 'differs', name);
    for (const p of ['codex', 'gemini']) assert.deepStrictEqual(about(hook(inv, name).providers[p]), [], name + ', ' + p + ': nothing about Copilot');
  }
  const stops = hooksOf(inv, '專案 Stop');
  assert.strictEqual(stops.length, 2, 'the command hook and the prompt hook');
  assert.deepStrictEqual(stops.map((r) => about(r.providers.copilot)[0]).sort(), [P.COPILOT_OWN_WORDS.twice, P.COPILOT_OWN_WORDS.unmeasured].sort());
  assert.deepStrictEqual(about(hook(inv, '專案 PreCompact').providers.copilot), [P.COPILOT_OWN_WORDS.unmeasured]);
  for (const p of A.PROVIDERS) assert.deepStrictEqual(about(hook(inv, '個人 Stop').providers[p]), [], 'a personal hook, ' + p);
  assert.ok(ids(inv, 'copilot').includes('copilot-hook-twice') && ids(inv, 'copilot').includes('copilot-hook-unmeasured'), 'each cause has its own heading for Copilot');
  assert.ok(!ids(inv, 'codex').some((id) => /^copilot-hook/.test(id)) && !ids(inv, 'gemini').some((id) => /^copilot-hook/.test(id)), 'and none for the others');
  assert.deepStrictEqual(mcpNotes(inv), ['Copilot 自己讀專案 .mcp.json，這個資料夾它已經信任']);
  assert.ok(ids(inv, 'copilot').includes('copilot-folder-trusted') && !ids(inv, 'copilot').includes('copilot-folder-trust'), 'nothing left to do about the folder');
  // a prompt hook with the switch off is not carried over: no second run is spoken of
  inv = A.inventory(home, proj, { promptHooks: false });
  assert.deepStrictEqual(hooksOf(inv, '專案 Stop').map((r) => about(r.providers.copilot)).sort(), [[], [P.COPILOT_OWN_WORDS.twice]].sort(), 'only the command hook');
  // the list cannot be read
  trust('{ nope');
  inv = A.inventory(home, proj);
  assert.deepStrictEqual(about(hook(inv, '專案 SessionStart').providers.copilot), [P.COPILOT_OWN_WORDS.unknown]);
  assert.ok(ids(inv, 'copilot').includes('copilot-hook-unknown'));
  assert.deepStrictEqual(mcpNotes(inv), [P.copilotMcpTrust(null)], 'not known: said as not known, the same as the hook beside it');
  assert.match(P.copilotMcpTrust(null), /讀不到它的信任清單.*不知道這個資料夾信任了沒/);
  assert.ok(ids(inv, 'copilot').includes('copilot-folder-unknown') && !ids(inv, 'copilot').includes('copilot-folder-trust') && !ids(inv, 'copilot').includes('copilot-folder-trusted'), ids(inv, 'copilot').join(' '));
  assert.strictEqual(inv.plain.groups.copilot.find((g) => g.id === 'copilot-folder-unknown').todo, true, 'something to look at: listed with what is to be done');
  // the project's .gitignore brings the hooks file back into git's sight: the private hook is not written into it,
  // and in a trusted folder the row says Copilot runs it all the same - not that it runs twice
  trust([path.dirname(proj)]);
  execFileSync('git', ['init', '-q'], { cwd: proj });
  mk(path.join(proj, '.gitignore'), '!*.json\n!.github/**\n.claude/\n');
  inv = A.inventory(home, proj);
  const kept = hook(inv, '專案本機 SessionStart').providers.copilot;
  assert.strictEqual(kept.status, 'blocked', kept.reasons.join(' | '));
  assert.ok(kept.reasons.some((x) => /settings\.local\.json 的 hooks 不寫進去/.test(x)));
  assert.deepStrictEqual(about(kept), [P.COPILOT_OWN_WORDS.unwritten]);
  assert.deepStrictEqual(about(hook(inv, '專案 SessionStart').providers.copilot), [P.COPILOT_OWN_WORDS.twice], 'the project\'s own hook is written, and runs twice');
  trust([]);
  inv = A.inventory(home, proj);
  assert.deepStrictEqual(about(hook(inv, '專案本機 SessionStart').providers.copilot), [], 'not trusted: Copilot runs nothing of it');
});

test('the ledger and the sync report say the same of a project hook on Copilot: a private hook the board fires itself, the hooks switch off, the MCP by the same list', () => {
  const { execFileSync } = require('child_process');
  const P = require('../lib/portability');
  const hk = (command) => [{ hooks: [{ type: 'command', command }] }];
  const home = tmp(), proj = tmp();
  mk(path.join(proj, 'CLAUDE.md'), '# p\n');
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: hk('echo start') } }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: hk('echo local-stop'), UserPromptSubmit: hk('echo local-ups'), PostToolUseFailure: hk('echo local-fail'), PreCompact: hk('echo local-compact') } }));
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { probe: { command: 'node', args: ['x.js'] } } }));
  const trust = (body) => mk(path.join(home, '.copilot', 'config.json'), '// managed automatically\n' + (typeof body === 'string' ? body : JSON.stringify({ trustedFolders: body })) + '\n');
  // the hooks file is one git can see: the private hooks are not written into it
  execFileSync('git', ['init', '-q'], { cwd: proj });
  mk(path.join(proj, '.gitignore'), '!*.json\n!.github/**\n.claude/\n');
  const OWN = /Copilot 信任這個資料夾|Copilot 的信任清單/;
  const cell = (inv, name, p = 'copilot') => { const rows = inv.rows.filter((r) => r.kind === 'hook' && r.name === name); assert.strictEqual(rows.length, 1, name); return rows[0].providers[p]; };
  const ledger = (inv, name) => [...cell(inv, name).reasons, ...cell(inv, name).notes].filter((x) => OWN.test(x));
  // the report's label is "hook <source> settings <event>", the ledger's "<source> <event>"
  const report = (r, name) => { const label = 'hook ' + name.replace(' ', ' settings ') + '：'; return r.degraded.filter((x) => x.startsWith(label) && OWN.test(x)).map((x) => x.slice(label.length)); };
  const W = P.COPILOT_OWN_WORDS;
  trust([proj]);
  // the ledger first, with the switch off: no copy of the board's anywhere, so only Copilot's own run is said - never "twice"
  let inv = A.inventory(home, proj, { hooks: false });
  assert.deepStrictEqual(ledger(inv, '專案 SessionStart'), [W.unwritten]);
  assert.deepStrictEqual(ledger(inv, '專案本機 UserPromptSubmit'), [W.unwritten], 'the board fires nothing with the switch off');
  assert.deepStrictEqual(ledger(inv, '專案本機 PostToolUseFailure'), [], 'not known to run at all: nothing said');
  assert.ok(!inv.plain.groups.copilot.some((g) => g.id === 'copilot-hook-twice' || g.id === 'copilot-hook-unmeasured'), 'no second run is spoken of');
  assert.strictEqual(inv.plain.groups.copilot.find((g) => g.id === 'copilot-hook-unwritten').level, 'differs', 'drawn with what is different, not with what was brought over as it is');
  assert.strictEqual(cell(inv, '專案 SessionStart').notes.includes(W.unwritten), true, 'a note: it does not change what the row already said');
  let r = P.syncPortability(home, proj, { provider: 'copilot', hooks: false });
  assert.deepStrictEqual(r.degraded.filter((x) => OWN.test(x)), [], 'and the report, which converts no hook, says nothing of a second run either');
  // the switch on (as it is unless turned off): hook by hook, the two say the same
  inv = A.inventory(home, proj);
  r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.deepStrictEqual(r.errors, []);
  const expected = { '專案 SessionStart': [W.twice], '專案本機 Stop': [W.unwritten], '專案本機 UserPromptSubmit': [W.twice], '專案本機 PostToolUseFailure': [W.unmeasured], '專案本機 PreCompact': [] };
  for (const [name, want] of Object.entries(expected)) {
    assert.deepStrictEqual(ledger(inv, name), want, 'ledger, ' + name);
    assert.deepStrictEqual(report(r, name), want, 'report, ' + name);
  }
  // kept out of the file: said as not brought. Fired by the board (no file to be kept out of): not said so
  const kept = /settings\.local\.json 的 hooks 不寫進去/;
  assert.ok(cell(inv, '專案本機 Stop').status === 'blocked' && cell(inv, '專案本機 Stop').reasons.some((x) => kept.test(x)));
  assert.ok(cell(inv, '專案本機 UserPromptSubmit').status !== 'blocked' && !cell(inv, '專案本機 UserPromptSubmit').reasons.some((x) => kept.test(x)), 'Copilot: the board fires it before the message is sent');
  for (const p of ['codex', 'gemini']) assert.ok(cell(inv, '專案本機 UserPromptSubmit', p).reasons.some((x) => kept.test(x)), p + ': that one is a line of its hooks file, and is kept out');
  for (const p of A.PROVIDERS) assert.ok(!cell(inv, '專案本機 PostToolUseFailure', p).reasons.some((x) => kept.test(x)), p + ': fired by the board for all three');
  // ...and that is what the board does: the hooks it fires itself are read from every source, the private file too, whatever git sees
  const BH = require('../lib/boardhooks');
  assert.deepStrictEqual(BH.hooksFor(home, 'UserPromptSubmit', proj).map((h) => h.handler.command), ['echo local-ups']);
  assert.deepStrictEqual(BH.hooksFor(home, 'PostToolUseFailure', proj).map((h) => h.handler.command), ['echo local-fail']);
  // the project's MCP, by the same list: trusted, the ledger has a note and the report nothing; not trusted and not known, both say which
  const mcpLedger = (v) => v.rows.filter((x) => x.kind === 'mcp').flatMap((x) => x.providers.copilot.notes).filter((x) => /Copilot 自己讀專案 \.mcp\.json/.test(x));
  const mcpReport = (v) => v.degraded.filter((x) => /^MCP 專案 → Copilot：Copilot 自己讀專案的 \.mcp\.json（不用轉）/.test(x));
  assert.deepStrictEqual(mcpLedger(inv), [P.copilotMcpTrust(true)]);
  assert.deepStrictEqual(mcpReport(r), [], 'trusted: nothing is different, nothing is listed');
  trust([]);
  assert.deepStrictEqual(mcpLedger(A.inventory(home, proj)), [P.copilotMcpTrust(false)]);
  assert.deepStrictEqual(mcpReport(P.syncPortability(home, proj, { provider: 'copilot' })), ['MCP 專案 → Copilot：Copilot 自己讀專案的 .mcp.json（不用轉），但資料夾要先信任過才載入']);
  trust('{ nope');
  assert.deepStrictEqual(mcpLedger(A.inventory(home, proj)), [P.copilotMcpTrust(null)]);
  const unknown = mcpReport(P.syncPortability(home, proj, { provider: 'copilot' }));
  assert.ok(unknown.length === 1 && /讀不到它的信任清單.*不知道這個資料夾信任了沒/.test(unknown[0]) && !/要先信任過才載入/.test(unknown[0]), unknown.join(' | '));
  for (const p of ['codex', 'gemini']) assert.deepStrictEqual(mcpReport(P.syncPortability(home, proj, { provider: p })), [], p);
});
