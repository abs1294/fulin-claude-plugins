'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/assetplain.test.js
// The ledger in the reader's words (2026-12-24, lib/assetplain.js): what is
// switched off, installed for another project or only steers the Claude
// program is "not brought", not "cannot cross"; a rename is not a loss; every
// cause says what it means and what to do; a reason the catalogue does not
// know keeps the severity the ledger gave it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const A = require('../lib/assets');
const Plain = require('../lib/assetplain');
const P = require('../lib/portability');

const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const row = (inv, kind, name) => inv.rows.find((r) => r.kind === kind && r.name === name);
const group = (inv, p, id) => inv.plain.groups[p].find((g) => g.id === id);
// A machine that may not make links skips the test, said as skipped: a bare return counted as a pass.
const link = (t, target, at) => { fs.mkdirSync(path.dirname(at), { recursive: true }); try { fs.symlinkSync(target, at, 'junction'); return true; } catch (e) { t.skip('no permission to make links here'); return false; } };

function fixture() {
  const home = tmpDir('session-board-plain-'), proj = tmpDir('session-board-plain-'), other = tmpDir('session-board-plain-');
  const plug = (name) => { const root = path.join(home, '.claude', 'plugins', 'cache', 'm', name, '1.0.0'); mk(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name })); return root; };
  const on = plug('on'), off = plug('off'), far = plug('far');
  mk(path.join(on, 'skills', 'tool', 'SKILL.md'), '---\nname: tool\nallowed-tools: Read\n---\nx\n');
  mk(path.join(on, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'echo s' }] }] } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: {
    'on@m': [{ installPath: on, scope: 'user' }],
    'off@m': [{ installPath: off, scope: 'user' }],
    'far@m': [{ installPath: far, scope: 'project', projectPath: other }],
  } }));
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    theme: 'dark', language: 'zh-TW', enabledPlugins: { 'off@m': false },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo g', statusMessage: 'checking' }] }] },
  }));
  mk(path.join(home, '.claude', 'skills', 'deep', 'inner', 'SKILL.md'), '---\nname: inner\n---\nx\n');
  mk(path.join(home, '.claude', 'skills', '.tool-config.json'), '{}');
  mk(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { keyed: { command: 'npx', args: ['x'], env: { MY_API_KEY: 'plain-secret-value' } } } }));
  return { home, proj };
}

test('what is off, elsewhere or app-only is "not brought", not "cannot cross"', () => {
  const { home, proj } = fixture();
  const inv = A.inventory(home, proj);
  for (const p of A.PROVIDERS) {
    assert.strictEqual(row(inv, 'plugin', 'off').providers[p].status, 'blocked', 'the mechanical status is unchanged');
    assert.strictEqual(row(inv, 'plugin', 'off').providers[p].level, 'na', 'a plugin switched off: ' + p);
    assert.strictEqual(row(inv, 'plugin', 'far').providers[p].level, 'na', 'a plugin of another project: ' + p);
    assert.strictEqual(row(inv, 'settings', 'theme').providers[p].level, 'na', 'a setting of the Claude program itself: ' + p);
    assert.strictEqual(row(inv, 'settings', 'language').providers[p].level, 'lost', 'a behaviour setting with no counterpart: ' + p);
    assert.strictEqual(row(inv, 'skill', '.tool-config.json').providers[p].level, 'na', 'a plain file in the skills folder: ' + p);
    assert.strictEqual(row(inv, 'plugin', 'on').providers[p].level, 'ok', 'a plugin taken apart and brought over loses nothing: ' + p);
    const s = inv.plain.summary[p];
    assert.strictEqual(s.ok + s.differs + s.lost + s.na, inv.total, p + ' plain summary adds up to the ledger total');
  }
});

test('a rename, a status line of text and a secret moved to .env are not differences', () => {
  const { home, proj } = fixture();
  const inv = A.inventory(home, proj);
  const nested = inv.rows.find((r) => r.kind === 'skill' && /inner/.test(r.name));
  assert.strictEqual(nested.providers.codex.status, 'degraded', 'the ledger still calls a flattened name degraded');
  assert.strictEqual(nested.providers.codex.level, 'ok', 'the reader is told it crosses');
  assert.ok(group(inv, 'codex', 'renamed'), 'and the new name is listed under its own cause');
  const hook = inv.rows.find((r) => r.kind === 'hook' && /PreToolUse/.test(r.name));
  assert.strictEqual(hook.providers.gemini.level, 'ok', 'statusMessage not shown is cosmetic');
  // the board's own ${SB_MCP_…} reference is not a variable Gemini fails to expand
  const keyed = row(inv, 'mcp', 'keyed');
  assert.ok(keyed.providers.gemini.reasons.some((x) => /改放 \.gemini\/\.env/.test(x)), 'the secret is moved to .env');
  assert.ok(!keyed.providers.gemini.reasons.some((x) => /不會展開/.test(x)), 'and the reference the board wrote is not reported as unexpanded');
  assert.strictEqual(keyed.providers.gemini.level, 'ok');
  // a variable the user wrote still is
  const rep = { skipped: [], degraded: [], proxy: [] };
  P.convertMcp('v', { command: 'npx', env: { REGION: '${MY_REGION}' } }, 'gemini', '個人', rep, { dry: true });
  // Gemini expands ${VAR} in settings.json itself (its configuration reference says so, and the board's own
  // ${SB_MCP_…} references depend on it): the user's ${VAR} is nothing to report there. Codex does not expand.
  assert.ok(!rep.degraded.some((x) => /變數引用 Gemini 不會展開/.test(x)), 'Gemini expands it: not called unexpanded');
});

test('real differences and losses keep their level, each cause says what it means and what to do', () => {
  const { home, proj } = fixture();
  const inv = A.inventory(home, proj);
  assert.strictEqual(inv.rows.find((r) => r.kind === 'skill' && /tool$/.test(r.name)).providers.copilot.level, 'differs', 'allowed-tools not carried');
  const sub = inv.rows.find((r) => r.kind === 'hook' && /SubagentStop/.test(r.name));
  assert.strictEqual(sub.providers.gemini.level, 'lost', 'Gemini has no SubagentStop');
  assert.notStrictEqual(sub.providers.codex.level, 'lost', 'Codex has it');
  for (const p of A.PROVIDERS) {
    for (const g of inv.plain.groups[p]) {
      assert.ok(g.title && g.effect && g.action, p + ' ' + g.id + ' has a title, an effect and an action');
      assert.doesNotMatch(g.title + g.effect + g.action, /那家|別家|這家|這一家/, g.id + ' names the provider being looked at');
      assert.doesNotMatch(g.title + g.effect + g.action, /[，。；：、（「] (?:Codex|Copilot|Gemini)|^ | $| {2}/, g.id + ' has no stray space around the name');
      assert.ok(g.count > 0 && g.items.length >= g.count, g.id + ' counts assets');
      for (const [i, k, n] of g.items) assert.ok(typeof (k === 'r' ? inv.rows[i].providers[p].reasons[n] : inv.rows[i].providers[p].notes[n]) === 'string', g.id + ' item points at a real line');
    }
    const order = inv.plain.groups[p].map((g) => (g.todo ? 0 : 1));
    assert.deepStrictEqual(order, order.slice().sort(), p + ': what needs doing comes first');
    assert.strictEqual(inv.plain.summary[p].todo, inv.plain.groups[p].filter((g) => g.todo).length);
  }
  // Codex asks for each hook to be trusted once: an action the ledger only noted
  const trust = group(inv, 'codex', 'codex-hook-trust');
  assert.ok(trust && trust.todo, 'the Codex /hooks trust step is listed as something to do');
  assert.ok(!group(inv, 'gemini', 'codex-hook-trust'), 'and only for Codex');
});

test('a link in the skills folder: brought when its target or namesake has a row, said plainly when left behind', (t) => {
  const { home, proj } = fixture();
  const real = path.join(home, 'elsewhere', 'linked'); mk(path.join(real, 'SKILL.md'), '---\nname: linked\n---\nx\n');
  if (!link(t, real, path.join(home, '.claude', 'skills', 'linked'))) return;
  let inv = A.inventory(home, proj);
  assert.strictEqual(row(inv, 'skill', 'linked').providers.codex.level, 'lost', 'a link to a skill nothing else brings');
  assert.ok(group(inv, 'codex', 'skill-link').todo, 'and it is something to do');
  // a plugin's skill of that name which is another skill altogether (an unrelated plugin's "setup" is not your "setup")
  const on = path.join(home, '.claude', 'plugins', 'cache', 'm', 'on', '1.0.0');
  mk(path.join(on, 'skills', 'linked', 'SKILL.md'), '---\nname: linked\n---\nsomething else entirely\n');
  inv = A.inventory(home, proj);
  assert.ok(row(inv, 'skill', 'on:linked'), 'the plugin skill has its row');
  for (const p of Plain.PROVIDERS) assert.strictEqual(row(inv, 'skill', 'linked').providers[p].level, 'lost', p + ': a namesake with other contents does not stand in');
  // the very same skill crossing from the plugin (the plugin's own skill linked into the folder): nothing is missing
  mk(path.join(on, 'skills', 'linked', 'SKILL.md'), '---\nname: linked\n---\nx\n');
  inv = A.inventory(home, proj);
  assert.strictEqual(row(inv, 'skill', 'linked').providers.codex.level, 'na', 'the same skill crosses');
  assert.match(row(inv, 'skill', 'linked').providers.codex.reasons[0], /內容相同的 skill「on:linked」/);
  assert.ok(!group(inv, 'codex', 'skill-link'), 'nothing left to do');
});

test('a reason the catalogue does not know keeps the ledger\'s severity and is never dropped', () => {
  const st = (status, sev) => ({ status, reasons: ['某個還沒收錄的原因「甲」'], sev: [sev], notes: [] });
  const rows = [
    { kind: 'x', name: 'b', providers: { codex: st('blocked', 'blocked'), copilot: st('degraded', 'degraded'), gemini: st('proxy', 'proxy') } },
    { kind: 'x', name: 'old', providers: { codex: { status: 'blocked', reasons: ['沒有 sev 的舊資料'], notes: [] }, copilot: { status: 'converted', reasons: [], notes: [] }, gemini: { status: 'converted', reasons: [], notes: [] } } },
  ];
  const out = Plain.build(rows);
  assert.strictEqual(rows[0].providers.codex.level, 'lost');
  assert.strictEqual(rows[0].providers.copilot.level, 'differs');
  assert.strictEqual(rows[0].providers.gemini.level, 'ok', 'a board-proxied thing crosses');
  assert.strictEqual(out.summary.gemini.board, 1, 'and is counted as the board\'s doing');
  assert.strictEqual(out.groups.gemini.find((g) => g.id === 'other:proxy:').level, 'board', 'under its own answer, not "the same"');
  assert.strictEqual(rows[1].providers.codex.level, 'lost', 'rows without sev fall back to their status');
  assert.ok(out.groups.codex.some((g) => /還沒收錄的原因/.test(g.title)), 'listed under its own words');
  assert.ok(out.groups.gemini.some((g) => g.id === 'other:proxy:'), 'proxies share one heading');
  // every catalogue entry is complete and first-match order does not hide a specific entry behind a general one
  for (const c of Plain.CATALOGUE) if (c.title) assert.ok(c.effect && c.action && ['na', 'same', 'differs', 'lost'].includes(c.level), c.id);
  // what to do about a reason nobody catalogued is in the reason itself: never "nothing"
  for (const g of out.groups.codex.concat(out.groups.copilot)) if (g.id.startsWith('other:')) { assert.doesNotMatch(g.action, /^不用處理。?$/, g.id); assert.match(g.action, /每一項後面/); }
  assert.strictEqual(Plain.classify('settings 的 theme 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去', 'blocked').id, 'settings-app');
  assert.strictEqual(Plain.classify('settings 的 language 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去', 'blocked').id, 'settings-none');
  // the servers the user rejected are left behind by the sync (lib/portability.js): the list itself not crossing loses nothing
  assert.strictEqual(Plain.classify('settings 的 disabledMcpjsonServers 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去', 'blocked').level, 'same');
  assert.strictEqual(Plain.classify('disable-model-invocation 在這家沒有對應（物理限制），可能自動觸發', 'degraded').id, 'manual-only-lost');
});

test('memory the mirror has no room for is "does not cross", decided by the renderer itself', () => {
  const { home, proj } = fixture();
  const M = require('../lib/memory');
  // Claude's own folder for this project's memory (it must exist before autoMemoryDir can find it)
  const dir = path.join(home, '.claude', 'projects', path.resolve(proj).replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  mk(path.join(dir, 'MEMORY.md'), '# index\n- [a](a-first.md)\n');
  mk(path.join(dir, 'a-first.md'), 'first\n');
  mk(path.join(dir, 'empty.md'), '\n');
  for (let i = 0; i < 6; i++) mk(path.join(dir, 'big-' + i + '.md'), ('filler ' + i + ' ').repeat(900) + '\n');   // ~7 KB each: 24 KB holds three
  assert.strictEqual(M.autoMemoryDir(home, proj, ''), dir, 'the fixture sits where Claude keeps it');
  const inv = A.inventory(home, proj);
  const mem = inv.rows.filter((r) => r.kind === 'memory' && r.origin === 'claude');
  const fit = M.fitOf(M.collect(home, proj, proj).autoFiles);
  const section = M.autoSection(M.collect(home, proj, proj), { degraded: [] });
  let out = 0;
  for (const r of mem) {
    const inMirror = section.includes('\n### ' + r.name + '（來源 ');
    // Gemini is the one still on the inline section (2026-12-24); Codex and Copilot open notes from the folder
    const lvl = r.providers.gemini.level;
    if (r.name === 'empty.md') { assert.strictEqual(lvl, 'na', 'an empty file has nothing to bring'); assert.strictEqual(r.providers.codex.level, 'na'); continue; }
    for (const p of ['codex', 'copilot']) assert.ok(!['lost', 'differs'].includes(r.providers[p].level), r.name + ' for ' + p + ' is ' + r.providers[p].level + ': a note in the folder is carried whole, whatever its size');
    assert.strictEqual(inMirror, lvl !== 'lost', r.name + ': the ledger says ' + lvl + ', the mirror ' + (inMirror ? 'has it' : 'does not'));
    assert.strictEqual(fit.get(r.source) === 'out', lvl === 'lost', r.name);
    if (lvl === 'lost') out++;
  }
  assert.ok(out >= 2, 'the fixture overflows the section (' + out + ' left out)');
  assert.strictEqual(row(inv, 'memory', 'MEMORY.md').providers.gemini.level, 'ok', 'the index goes first and fits');
  const g = group(inv, 'gemini', 'memory-out');
  assert.ok(g && g.level === 'lost' && g.count === out, 'the left-out files are one cause, counted');
  assert.ok(!group(inv, 'copilot', 'memory-out') && !group(inv, 'codex', 'memory-out'), 'and not a cause at all where notes are opened from the folder');
  // what the ledger calls carried is what a sync really writes
  const P = require('../lib/portability');
  P.syncPortability(home, proj, { provider: 'codex' });
  for (const r of mem) {
    if (r.name === 'empty.md') continue;
    assert.ok(fs.existsSync(path.join(proj, '.agents', 'claude-memory', r.name)), r.name + ' is in the folder after a sync');
  }
  assert.ok(Buffer.byteLength(section) <= M.SECTION_MAX + 200, 'and the section itself stays within its room');
});

test('a skill name is 64 characters at most and keeps the skill\'s own name (Copilot refuses a longer one, Codex leaves it out)', () => {
  const A1 = '0c01bdb8-5f5a-4cc5-b677-361b56a181bc_d811a72f-faa6-421b-897b-44e31aa357e6', B1 = '99c66bae-d724-4906-ba4d-f251b5eda485_440aba65-270c-440b-852d-26094ebb9c5b';
  const rep = { skipped: [], degraded: [], mappings: [] };
  const src = [{ name: 'pptx', folders: ['synced', A1], dir: 'a' }, { name: 'pptx', folders: ['synced', B1], dir: 'b' },
    { name: 'inner', folders: ['deep'], dir: 'c' }, { name: 'n'.repeat(90), folders: [], dir: 'd' }, { name: 'l'.repeat(70), folders: ['x'.repeat(40), 'y'], dir: 'e' }];
  const got = P.claimNames(src, rep, 'skill');
  for (const s of got) { assert.ok(s.outName.length <= 64, s.outName + ' is ' + s.outName.length); assert.match(s.outName, /^[A-Za-z0-9][A-Za-z0-9._-]*$/); }
  assert.match(got[0].outName, /^synced-pptx-[0-9a-f]{8}$/, 'the skill\'s own name stays readable');
  assert.match(got[1].outName, /^synced-pptx-[0-9a-f]{8}$/);
  assert.notStrictEqual(got[0].outName, got[1].outName, 'two accounts\' copies land apart');
  assert.strictEqual(got[2].outName, 'deep-inner', 'a short nested name is flattened as before');
  assert.strictEqual(new Set(got.map((s) => s.outName.toLowerCase())).size, got.length, 'no two alike');
  assert.strictEqual(P.claimNames([{ name: 'c'.repeat(90), folders: [], file: 'f' }], rep, 'command')[0].outName.length, 64, 'a command becomes a Codex skill: same length');
  assert.strictEqual(P.claimNames([{ name: 'a'.repeat(90), folders: [], file: 'f' }], rep, 'agent')[0].outName.length, 80, 'agents keep the old limit');
  // the same names again: stable from one sync to the next
  assert.deepStrictEqual(P.claimNames(src, { skipped: [], degraded: [], mappings: [] }, 'skill').map((s) => s.outName), got.map((s) => s.outName));
});

test('a linked skill in a project: Copilot reads .claude/skills itself, the other two are left without it', (t) => {
  const { home, proj } = fixture();
  const real = path.join(home, 'elsewhere', 'plinked'); mk(path.join(real, 'SKILL.md'), '---\nname: plinked\n---\nx\n');
  if (!link(t, real, path.join(proj, '.claude', 'skills', 'plinked'))) return;
  const inv = A.inventory(home, proj);
  const r = inv.rows.find((x) => x.kind === 'skill' && x.name === 'plinked' && x.scope === '專案');
  assert.strictEqual(r.providers.codex.level, 'lost');
  assert.strictEqual(r.providers.gemini.level, 'lost');
  assert.strictEqual(r.providers.copilot.level, 'ok', 'Copilot lists a linked project skill itself');
  assert.ok(!group(inv, 'copilot', 'skill-link'), 'nothing to do on Copilot');
});

test('what the board only estimates, or cannot see, is never listed as a job for the reader', () => {
  const by = (id) => Plain.CATALOGUE.find((c) => c.id === id);
  // Codex listed every skill in full when asked (2026-12-24): the budget is the board's sum, not a fault seen
  assert.strictEqual(by('skill-budget').level, 'differs');
  assert.ok(!by('skill-budget').todo, 'an estimate is not a to-do');
  assert.match(by('skill-budget').effect + by('skill-budget').title, /估/);
  // Copilot's own words for the way out: trustedFolders in its config
  assert.match(by('copilot-folder-trust').action, /trustedFolders/);
  assert.ok(by('copilot-folder-trust').todo && by('codex-hook-trust').todo);
  for (const id of ['memory-out', 'memory-cut', 'memory-empty']) assert.ok(by(id), id + ' is in the catalogue');
  assert.strictEqual(by('memory-out').level, 'lost');
  assert.strictEqual(by('memory-empty').level, 'na');
});

test('two links are not each other\'s body, and a body stands in only where the body itself crosses', (t) => {
  const { home, proj } = fixture();
  // the same link in the personal and the project folder, pointing at a place nothing else lists
  const loose = path.join(home, 'work', 'twice'); mk(path.join(loose, 'SKILL.md'), '---\nname: twice\n---\nx\n');
  if (!link(t, loose, path.join(home, '.claude', 'skills', 'twice'))) return;
  link(t, loose, path.join(proj, '.claude', 'skills', 'twice'));
  // a link to a skill that is itself in the project's folder; the project already has a hand-written skill of that
  // name where Codex and Copilot read theirs, so the body crosses to Gemini only
  mk(path.join(proj, '.claude', 'skills', 'body', 'SKILL.md'), '---\nname: body\n---\nx\n');
  link(t, path.join(proj, '.claude', 'skills', 'body'), path.join(proj, '.claude', 'skills', 'alias'));
  mk(path.join(proj, '.agents', 'skills', 'body', 'SKILL.md'), 'hand-written');
  mk(path.join(proj, '.github', 'skills', 'body', 'SKILL.md'), 'hand-written');
  const inv = A.inventory(home, proj);
  const twice = inv.rows.filter((r) => r.kind === 'skill' && r.name === 'twice');
  assert.strictEqual(twice.length, 2);
  for (const r of twice) { assert.strictEqual(r.providers.codex.level, 'lost', r.scope + ': neither link brings it'); assert.strictEqual(r.providers.gemini.level, 'lost'); }
  const body = inv.rows.find((r) => r.kind === 'skill' && r.name === 'body' && r.scope === '專案' && /\.claude/.test(r.source)), alias = row(inv, 'skill', 'alias');
  // (Antigravity reads the project's .agents/skills - the folder Codex's copy goes into - so the hand-written one there stops its copy too)
  assert.deepStrictEqual(Plain.PROVIDERS.map((p) => body.providers[p].status === 'blocked'), [true, true, false, true], 'the body crosses to Gemini only');
  assert.strictEqual(alias.providers.antigravity.level, 'lost', 'Antigravity: the body does not cross, so the link is not covered by it');
  assert.strictEqual(alias.providers.gemini.level, 'na', 'the body crosses, the link need not');
  assert.strictEqual(alias.providers.codex.level, 'lost', 'the body does not cross, so the link is not covered by it');
  assert.strictEqual(alias.providers.copilot.level, 'ok', 'Copilot reads the project\'s linked skill itself');
});

test('part of an asset being Claude\'s own does not hide what was said about the rest', () => {
  const { home, proj } = fixture();
  const set = (o) => mk(path.join(home, '.claude', 'settings.json'), JSON.stringify(o));
  const env = (inv) => inv.rows.find((r) => r.kind === 'settings' && r.name === 'env');
  // Claude's own variable beside the reader's: the reader's crosses (the board sets it), on Copilot only in the board's conversations
  set({ env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '1', MY_VAR: 'v' } });
  let inv = A.inventory(home, proj);
  assert.deepStrictEqual(env(inv).providers.codex.sev, ['proxy', 'degraded'], 'the ledger\'s own severity, one beside every reason');
  assert.strictEqual(env(inv).providers.codex.level, 'ok');
  assert.strictEqual(env(inv).providers.copilot.level, 'differs', 'Copilot has nowhere to keep variables: said, not hidden');
  assert.ok(group(inv, 'copilot', 'env-copilot') && inv.plain.summary.copilot.differs >= 1, 'the line above and the section below agree');
  assert.ok(inv.plain.summary.codex.board >= 1 && group(inv, 'codex', 'other:proxy:').level === 'board');
  // only Claude's own: nothing to bring
  set({ env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '1' } });
  inv = A.inventory(home, proj);
  assert.strictEqual(env(inv).providers.codex.level, 'na');
  // the reader's own variables the board will not set are left behind, and said so
  set({ env: { NODE_OPTIONS: '--max-old-space-size=1', PORT: 3000 } });
  inv = A.inventory(home, proj);
  for (const p of Plain.PROVIDERS) assert.strictEqual(env(inv).providers[p].level, 'lost', p);
  assert.ok(!group(inv, 'codex', 'env-own'), 'not called Claude\'s own');
  assert.match(group(inv, 'codex', 'env-refused').effect, /NODE_OPTIONS/);
  // a built-in style that is the one in use does not cross; "not the one in use" is another matter; the default is nothing
  set({ outputStyle: 'Explanatory' });
  inv = A.inventory(home, proj);
  const style = (i) => i.rows.find((r) => r.kind === 'settings' && r.name === 'outputStyle');
  assert.strictEqual(style(inv).providers.gemini.level, 'lost');
  assert.strictEqual(group(inv, 'gemini', 'style-builtin').count, 1);
  assert.ok(!group(inv, 'gemini', 'style-unused'));
  set({ outputStyle: 'default' });
  assert.strictEqual(style(A.inventory(home, proj)).providers.gemini.level, 'ok');
  // the ledger's severity for every reason, everywhere
  set({ language: 'zh-TW', permissions: { deny: ['Bash(rm:*)'], allow: ['Read'] } });
  inv = A.inventory(home, proj);
  for (const r of inv.rows) for (const p of Plain.PROVIDERS) {
    const st = r.providers[p];
    assert.strictEqual(st.sev.length, st.reasons.length, r.kind + ' ' + r.name + ' ' + p);
    for (const v of st.sev) assert.ok(['blocked', 'degraded', 'proxy'].includes(v));
  }
  assert.deepStrictEqual(row(inv, 'settings', 'language').providers.codex.sev, ['blocked']);
  assert.deepStrictEqual(row(inv, 'settings', 'permissions').providers.codex.sev, ['proxy', 'degraded'], 'deny by the board\'s guard, allow not brought');
  assert.strictEqual(row(inv, 'settings', 'permissions').providers.codex.level, 'differs');
});

test('each family of reasons lands on its own answer (the reasons are the converter\'s own sentences)', () => {
  const C = (text, sev) => Plain.classify(text, sev || 'blocked');
  const want = [
    ['Claude 那邊是停用的，不轉（轉過去反而會啟用）', 'mcp-disabled', 'na'],
    ['channel server 在 Claude 是停用的，不代跑（停用的不復活）', 'mcp-disabled', 'na'],
    ['channel server「x」找不到，不代跑', 'channel-cant', 'lost'],
    ['env：plugin settings 文件只列 agent/subagentStatusLine，這個鍵不帶過去', 'plugin-settings-key', 'lost'],
    ['subagentStatusLine：看板沒有把它轉成對面的設定（那家有沒有類似的設定，看板沒有查），不帶過去', 'settings-none', 'lost'],
    ['觸發條件是 on-demand，看板代行只跑常駐型，這條不代跑（不拿掉條件變常駐）', 'monitor-cond', 'lost'],
    ['顏色欄位沒有一個對得上 Gemini 的 theme 格式，不轉', 'theme-nomatch', 'lost'],
    ['顏色欄位對不上 Gemini theme 格式，不轉', 'theme-nomatch', 'lost'],
    ['Copilot 自己讀 .mcp.json，但 ws 它用不了，專案層又沒有看板能寫的 Copilot MCP 檔（寫個人層會放大範圍），轉不過去', 'mcp-copilot-nofile', 'lost'],
    ['本機私人的設定不寫進共用的 .mcp.json：Copilot 專案層讀的 .mcp.json／.github/mcp.json 都是會進 git 的共用檔，看板沒有找到本機私人的專案層位置，轉不過去', 'mcp-copilot-scope', 'lost'],
    ['目的地 /p/.codex/config.toml 沒辦法排除在 git 之外（專案的 .gitignore 有規則把它加回來），本機私人的設定不寫進去（git 看得到這個檔，可能被 commit），轉不過去', 'mcp-local-gitignore', 'lost'],
    ['目的地 /p/.codex/config.toml 已被 git 追蹤，本機私人的設定不寫進去（會被 commit），轉不過去', 'mcp-copilot-scope', 'lost'],
    ['目的地 /p/.codex/hooks.json 沒辦法排除在 git 之外（專案的 .gitignore 有規則把它加回來），settings.local.json 的 hooks 不寫進去（git 看得到這個檔，可能被 commit），轉不過去', 'local-hook-git', 'lost'],
    ['目的地 /p/.codex/hooks.json 已被 git 追蹤，settings.local.json 的 hooks 不寫進去（git 看得到這個檔，可能被 commit），轉不過去', 'local-hook-git', 'lost'],
    ['目的地 /p/.codex/config.toml 沒辦法排除在 git 之外（專案的 .gitignore 有規則把它加回來），這條帶 literal secret，不寫進去（git 看得到這個檔；改用 ${VAR} 引用）', 'mcp-literal-git', 'lost'],
    ['目的地 /p/.codex/config.toml 已被 git 追蹤，這條帶 literal secret，不寫進去（會被 commit；改用 ${VAR} 引用）', 'mcp-literal-git', 'lost'],
    [P.mcpSourceHeld('/p/.codex/config.toml', 'tracked'), 'mcp-source-not-in-git', 'lost'],
    [P.mcpSourceHeld('/p/.gemini/settings.json', 'negated'), 'mcp-source-not-in-git', 'lost'],
    ['這個專案的 .mcp.json 跟 git 裡的不一樣（還沒提交、提交後又改過、被排除在 git 之外，或 git 裡存的是加密／轉換過的內容），目的地 /p/.codex/config.toml 已被 git 追蹤：抄過去會讓 git 還沒有的內容被 commit，這一份 .mcp.json 的 MCP 都不抄（先提交 .mcp.json，或讓 git 看不到目的地，再同步就會帶過去）', 'mcp-source-not-in-git', 'lost'],
    ['prompt 型 hook 要請目標 CLI 判斷、會花它的 token，設定裡「prompt／agent 型 hooks」目前是關的，這條不轉', 'prompt-hook-off', 'lost'],
    ['url 的 query 帶密鑰參數（api_key），不轉（密鑰不進轉換產物；改用 headers）', 'secret-in-url', 'lost'],
    ['這是看板對話互傳工具的保留名，轉過去會跟看板注入的工具撞名，跳過（改個名字再同步）', 'reserved-name', 'lost'],
    ['stdio 型沒有 command，跳過', 'empty-name', 'lost'],
    ['@import ./gone.md 的檔案不存在或讀不到，轉過去的鏡像缺這一段', 'import-skipped', 'differs'],
    ['userConfig「k」是敏感值（存在系統憑證庫，看板不讀）或還沒填，' + '$' + '{user_config.k} 沒有代入，server 可能起不來', 'userconfig-secret', 'lost'],
    ['是連結或不是一般檔案，同步不跟連結，跳過', 'plugin-link', 'lost'],
    ['是連結，同步不跟連結（指向 /x/y），這個 skill 沒有帶過去', 'skill-link', 'lost'],
  ];
  for (const [text, id, level] of want) { const c = C(text); assert.strictEqual(c.id, id, text); assert.strictEqual(c.level, level, text); }
  // the same sentence about any of the three is one cause, and something to do
  for (const w of ['Codex', 'Copilot', 'Gemini']) { const c = C('env 裡的變數引用 ' + w + ' 不會展開，轉過去的是原字串', 'degraded'); assert.strictEqual(c.id, 'mcp-env-literal'); assert.ok(c.todo); }
  for (const id of ['secret-in-url', 'reserved-name', 'empty-name', 'userconfig-secret', 'mcp-var-rename', 'mcp-source-not-in-git']) assert.ok(Plain.CATALOGUE.find((c) => c.id === id).todo, id + ' is the reader\'s to fix');
  // a path in an uncatalogued reason: the words after it stay, on Windows as elsewhere, and both forms are one heading
  const win = C('C:\\Users\\U\\.x\\conf.toml 讀不懂某個新東西，所以沒帶', 'degraded'), nix = C('/Users/u/.x/conf.toml 讀不懂某個新東西，所以沒帶', 'degraded');
  assert.match(win.title, /讀不懂某個新東西/);
  assert.strictEqual(win.id, nix.id);
});

test('counted in assets, tested ones counted, a passing remark is not a verdict', () => {
  const ok = () => ({ status: 'converted', reasons: [], sev: [], notes: [] });
  const rows = [
    // two reasons of one cause on one asset: one asset
    { kind: 'hook', name: 'a', providers: { codex: { status: 'degraded', reasons: ['async hook 轉過去在背景跑，結果不回來', 'async hook 轉過去在背景跑，結果不回來（第二條）'], sev: ['degraded', 'degraded'], notes: [] }, copilot: ok(), gemini: ok() } },
    { kind: 'skill', name: 'b', providers: { codex: { status: 'verified', reasons: [], sev: [], notes: [] }, copilot: ok(), gemini: ok() } },
    // a note that happens to read like a reason is not judged as one: only the entries marked for notes are looked for there
    { kind: 'skill', name: 'c', providers: { codex: { status: 'converted', reasons: [], sev: [], notes: ['這個 plugin 在 Claude 是關閉的，不轉（轉過去反而會跑）'] }, copilot: ok(), gemini: ok() } },
  ];
  const out = Plain.build(rows);
  const g = out.groups.codex.find((x) => x.id === 'async-hook');
  assert.strictEqual(g.items.length, 2); assert.strictEqual(g.count, 1);
  assert.strictEqual(out.summary.codex.tested, 1);
  assert.strictEqual(rows[2].providers.codex.level, 'ok');
  assert.deepStrictEqual([out.summary.codex.ok, out.summary.codex.differs, out.summary.codex.na], [2, 1, 0]);
});

test('a link into a plugin\'s source while that plugin is installed: the installed version crosses, said as a difference', (t) => {
  const { home, proj } = fixture();
  // the installed plugin "on" has skill "tool" (see fixture); its source tree elsewhere has a newer text
  const src = path.join(home, 'dev', 'on'); mk(path.join(src, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'on' }));
  mk(path.join(src, 'skills', 'tool', 'SKILL.md'), '---\nname: tool\n---\nnewer, not published\n');
  if (!link(t, path.join(src, 'skills', 'tool'), path.join(home, '.claude', 'skills', 'tool'))) return;
  // and a link of that name into some other plugin's source: not the same skill, left behind
  const stray = path.join(home, 'dev', 'unrelated'); mk(path.join(stray, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'unrelated' }));
  mk(path.join(stray, 'skills', 'tool', 'SKILL.md'), '---\nname: tool\n---\nanother thing\n');
  link(t, path.join(stray, 'skills', 'tool'), path.join(proj, '.claude', 'skills', 'tool'));
  const inv = A.inventory(home, proj);
  const mine = inv.rows.find((r) => r.kind === 'skill' && r.name === 'tool' && r.scope === '個人');
  for (const p of Plain.PROVIDERS) assert.strictEqual(mine.providers[p].level, 'differs', p);
  assert.match(mine.providers.codex.reasons[0], /已安裝的那一版「on:tool」有帶過去/);
  assert.ok(!group(inv, 'codex', 'skill-link-version').todo);
  const theirs = inv.rows.find((r) => r.kind === 'skill' && r.name === 'tool' && r.scope === '專案');
  assert.strictEqual(theirs.providers.codex.level, 'lost', 'another plugin\'s skill of that name is not covered');
  assert.strictEqual(theirs.providers.copilot.level, 'ok', 'Copilot reads the project link itself');
});

// ---- Copilot runs a project's own hooks by itself, in a folder it trusts (2026-12-26) ----
test('what is said of a project hook on Copilot: each sentence has its own answer, and only the one that changes nothing asks nothing', () => {
  const W = P.COPILOT_OWN_WORDS;
  assert.deepStrictEqual(Object.keys(W).sort(), ['twice', 'unknown', 'unmeasured', 'unwritten']);
  const as = (text, sev, note) => Plain.classify('hook 專案 settings Stop：' + text, sev, note);
  assert.deepStrictEqual([as(W.twice, 'degraded').id, as(W.twice, 'degraded').level], ['copilot-hook-twice', 'differs']);
  assert.deepStrictEqual([as(W.unmeasured, 'degraded').id, as(W.unmeasured, 'degraded').level], ['copilot-hook-unmeasured', 'differs']);
  assert.deepStrictEqual([as(W.unknown, 'degraded').id, as(W.unknown, 'degraded').level], ['copilot-hook-unknown', 'differs']);
  assert.deepStrictEqual([as(W.unwritten, 'blocked', true).id, as(W.unwritten, 'blocked', true).level], ['copilot-hook-unwritten', 'differs']);
  // no sentence of one is taken for another, by any entry of the catalogue
  for (const [k, id] of [['twice', 'copilot-hook-twice'], ['unmeasured', 'copilot-hook-unmeasured'], ['unknown', 'copilot-hook-unknown'], ['unwritten', 'copilot-hook-unwritten']]) {
    assert.deepStrictEqual(Plain.CATALOGUE.filter((c) => c.re.test('hook 專案 settings Stop：' + W[k])).map((c) => c.id), [id], k);
  }
  assert.ok(!Plain.CATALOGUE.find((c) => c.id === 'copilot-hook-unwritten').todo);
  for (const id of ['copilot-hook-twice', 'copilot-hook-unmeasured', 'copilot-hook-unknown']) assert.match(Plain.CATALOGUE.find((c) => c.id === id).action, /~\/\.claude\/settings\.json/, id + ': says how to get one run');
  assert.match(Plain.CATALOGUE.find((c) => c.id === 'copilot-hook-twice').action, /trustedFolders 拿掉.*MCP/, 'the other way out, and what it costs');
  // the folder: asked to be trusted (and told what else that brings), or already trusted and nothing to do
  const ask = Plain.classify('MCP 專案「x」：Copilot 自己讀專案 .mcp.json，資料夾要先信任', 'degraded', true);
  const done = Plain.classify('MCP 專案「x」：Copilot 自己讀專案 .mcp.json，這個資料夾它已經信任', 'degraded', true);
  assert.deepStrictEqual([ask.id, done.id, done.level], ['copilot-folder-trust', 'copilot-folder-trusted', 'same']);
  assert.match(Plain.CATALOGUE.find((c) => c.id === 'copilot-folder-trust').action, /hook.*各跑一次/);
  assert.ok(!Plain.CATALOGUE.find((c) => c.id === 'copilot-folder-trusted').todo);
  // ...or the list could not be read: its own answer, something to look at, and how to find out
  const unsure = Plain.classify('MCP 專案「x」：' + P.copilotMcpTrust(null), 'degraded', true);
  assert.deepStrictEqual([unsure.id, unsure.todo], ['copilot-folder-unknown', true]);
  assert.match(unsure.action, /copilot mcp list/);
  // the three sentences about the folder are the converter's own, and each has one answer
  for (const [trust, id] of [[true, 'copilot-folder-trusted'], [false, 'copilot-folder-trust'], [null, 'copilot-folder-unknown']]) {
    assert.deepStrictEqual(Plain.CATALOGUE.filter((c) => c.re.test('MCP 專案「x」：' + P.copilotMcpTrust(trust))).map((c) => c.id), [id], String(trust));
  }
  assert.deepStrictEqual([ask.id, done.id], [Plain.classify('MCP 專案「x」：' + P.copilotMcpTrust(false), 'degraded', true).id, Plain.classify('MCP 專案「x」：' + P.copilotMcpTrust(true), 'degraded', true).id]);
});
