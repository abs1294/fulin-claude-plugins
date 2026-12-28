'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/codex-skill-budget.test.js
// Codex skill-list budget (2026-12-22): sync raises [skills]
// max_context_tokens to the 10000 ceiling in the personal config so skill
// descriptions are not shortened; hand-written values are never
// overwritten, over-ceiling totals are degraded in report and ledger.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const P = require('../lib/portability');
const A = require('../lib/assets');

const made = [];
const tmp = () => { const d = tmpDir('session-board-skill-budget-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const read = (p) => fs.readFileSync(p, 'utf8');
const skill = (home, name, desc) => mk(path.join(home, '.agents', 'skills', name, 'SKILL.md'),
  '---\nname: ' + name + '\ndescription: ' + desc + '\n---\n做事。\n');
const cfgOf = (home) => path.join(home, '.codex', 'config.toml');

test('budget: sync writes the ceiling, hand config kept, idempotent, ledger row', () => {
  const home = tmp();
  skill(home, 's1', '很長的說明'.repeat(50));
  mk(cfgOf(home), 'model = "gpt-x"\n\n[mcp_servers.hand]\ncommand = "mine"\n');
  const r = P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(cfgOf(home));
  assert.match(toml, /model = "gpt-x"/);
  assert.match(toml, /\[mcp_servers\.hand\]\ncommand = "mine"/, 'hand-written kept');
  assert.match(toml, /\[skills\]\nmax_context_tokens = 10000/, 'ceiling written');
  assert.ok(fs.existsSync(cfgOf(home) + '.bak'), 'first edit backed up');
  assert.ok(!r.degraded.some((x) => /描述預算/.test(x)), 'fits: no degradation ' + r.degraded);
  const again = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(!again.synced.includes(cfgOf(home)), 'second sync does not rewrite config');
  assert.strictEqual(read(cfgOf(home)), toml);
  const row = A.inventory(home, '').rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.ok(row, 'ledger row exists');
  assert.strictEqual(row.providers.codex.status, 'converted');
  assert.ok(row.providers.codex.notes.some((x) => /10000/.test(x) && /裝得下/.test(x)), 'row states value and fit');
});

test('budget: hand-written smaller value kept and degraded, dotted form not duplicated', () => {
  const home = tmp();
  skill(home, 's1', '說'.repeat(900));
  mk(cfgOf(home), '[skills]\nmax_context_tokens = 200\n');
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 200/, 'hand value kept');
  assert.ok(!read(cfgOf(home)).includes('10000'), 'not overwritten');
  assert.ok(r.degraded.some((x) => /手寫的 max_context_tokens = 200/.test(x)), 'named: ' + r.degraded);
  const row = A.inventory(home, '').rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(row.providers.codex.status, 'degraded');
  assert.ok(row.providers.codex.reasons.some((x) => /手寫/.test(x)));

  const home2 = tmp();
  skill(home2, 's1', '短說明');
  mk(cfgOf(home2), 'skills.max_context_tokens = 10000\n');
  P.syncPortability(home2, '', { provider: 'codex' });
  assert.strictEqual(read(cfgOf(home2)), 'skills.max_context_tokens = 10000\n', 'dotted hand value sufficient, untouched');
});

test('budget: inserts into an existing [skills] table beside [[skills.config]]', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), '[skills]\n\n[[skills.config]]\npath = "/x/SKILL.md"\nenabled = false\n');
  P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(cfgOf(home));
  assert.match(toml, /\[skills\]\nmax_context_tokens = 10000/);
  assert.match(toml, /\[\[skills\.config\]\]\npath = "\/x\/SKILL\.md"\nenabled = false/, 'disabled entry kept');
  assert.strictEqual((toml.match(/\[skills\]/g) || []).length, 1, 'no duplicate table');
});

test('budget: over the ceiling still writes it and says descriptions may shorten', () => {
  const home = tmp();
  for (let i = 0; i < 30; i++) skill(home, 's' + i, '說'.repeat(1000));
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/);
  assert.ok(r.degraded.some((x) => /超過 Codex 上限 10000/.test(x)), 'ceiling named: ' + r.degraded);
  const row = A.inventory(home, '').rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(row.providers.codex.status, 'degraded');
  assert.ok(row.providers.codex.reasons.some((x) => /超過 Codex 上限/.test(x)));
});

test('budget: skills gone removes only the board line and table; other providers untouched', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), 'model = "gpt-x"\n');
  P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/);
  fs.rmSync(path.join(home, '.agents', 'skills'), { recursive: true, force: true });
  P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(cfgOf(home));
  assert.ok(!toml.includes('max_context_tokens'), 'board line removed');
  assert.ok(!toml.includes('[skills]'), 'empty board table removed');
  assert.ok(!toml.includes('skill 描述預算'), 'marker comment removed');
  assert.match(toml, /model = "gpt-x"/, 'hand config kept');

  const home2 = tmp();
  skill(home2, 's1', '說明');
  P.syncPortability(home2, '', { provider: 'copilot' });
  assert.ok(!fs.existsSync(cfgOf(home2)), 'copilot sync does not create codex config');
});

test('budget: inline/dotted skills definitions and non-number values are hand shapes, never duplicated or overwritten', () => {
  for (const cfg of ['skills = { include_instructions = true }\n', '[skills]\nmax_context_tokens = "10000"\n']) {
    const home = tmp();
    skill(home, 's1', '說'.repeat(900));
    mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.strictEqual(read(cfgOf(home)), cfg, 'untouched: ' + cfg);
    // named as it is: a hand value, or an inline skills table with no value in it (review 2026-12-22)
    assert.ok(r.degraded.some((x) => /手寫的 max_context_tokens|skills 寫成 inline table/.test(x)), 'named: ' + r.degraded);
  }
});

test('budget: a smaller project config value is named, personal ceiling still written', () => {
  const home = tmp(), proj = tmp();
  skill(home, 's1', '說'.repeat(900));
  mk(path.join(proj, '.codex', 'config.toml'), '[skills]\nmax_context_tokens = 200\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/);
  assert.strictEqual(read(path.join(proj, '.codex', 'config.toml')), '[skills]\nmax_context_tokens = 200\n', 'project config untouched');
  assert.ok(r.degraded.some((x) => /專案 .*\.codex[\\/]config\.toml/.test(x)), 'named: ' + r.degraded);
  const row = A.inventory(home, proj).rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(row.providers.codex.status, 'degraded');
});

test('budget: quoted keys/tables and comment triple-quotes never duplicate the table', () => {
  for (const cfg of [
    '["skills"]\nmax_context_tokens = 200\n',
    '[skills]\n"max_context_tokens" = 200\n',
    '"skills".max_context_tokens = 200\n',
    "# note \"\"\"\n[skills]\nmax_context_tokens = 200\n# end \"\"\"\n",
  ]) {
    const home = tmp();
    skill(home, 's1', '說'.repeat(900));
    mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.strictEqual(read(cfgOf(home)), cfg, 'hand value untouched: ' + cfg);
    assert.ok(r.degraded.some((x) => /手寫的 max_context_tokens = 200/.test(x)), 'named: ' + r.degraded);
  }
});

test('budget: dotted skills keys get the dotted budget key, removal keeps user lines with the marker text', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), 'skills.include_instructions = true\ninstructions = "# session-board-portability: skill 描述預算 keep me"\n');
  P.syncPortability(home, '', { provider: 'codex' });
  let toml = read(cfgOf(home));
  assert.match(toml, /^skills\.max_context_tokens = 10000/m, 'dotted key written');
  assert.ok(!toml.includes('[skills]'), 'no duplicate table after dotted keys');
  fs.rmSync(path.join(home, '.agents', 'skills'), { recursive: true, force: true });
  P.syncPortability(home, '', { provider: 'codex' });
  toml = read(cfgOf(home));
  assert.ok(!toml.includes('max_context_tokens'), 'board dotted line removed');
  assert.ok(toml.includes('keep me'), 'user line containing marker text kept');
  assert.ok(toml.includes('skills.include_instructions = true'), 'hand dotted key kept');
});

test('budget: plugin-cache and ancestor skills count; ledger says not-yet-written before sync', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.codex', 'plugins', 'cache', 'm', 'plug', '1.0', 'skills', 'ps', 'SKILL.md'),
    '---\nname: ps\ndescription: ' + '說'.repeat(500) + '\n---\nx\n');
  const before = A.inventory(home, proj).rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.ok(before, 'ledger row before sync');
  assert.strictEqual(before.providers.codex.status, 'degraded');
  assert.ok(before.providers.codex.reasons.some((x) => /還沒寫入/.test(x)), 'honest before sync');
  const sub = path.join(proj, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(path.join(proj, '.git'));   // a repository: folders up to its root are scanned
  mk(path.join(proj, '.agents', 'skills', 'anc', 'SKILL.md'), '---\nname: anc\ndescription: 祖先 skill\n---\nx\n');
  P.syncPortability(home, sub, { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/, 'written for plugin/ancestor skills');
  const after = A.inventory(home, sub).rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(after.providers.codex.status, 'converted');
  assert.ok(after.providers.codex.notes.some((x) => /現在是 10000/.test(x)));
});

test('budget: bad TOML is skipped untouched', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), '[skills]\nmax_context_tokens = \n');
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.strictEqual(read(cfgOf(home)), '[skills]\nmax_context_tokens = \n');
  assert.ok(r.skipped.some((x) => /描述預算/.test(x)), 'skipped named: ' + r.skipped);
});

test('budget: key-shaped lines inside multiline strings are content, not hand values (red-blue 2026-12-22)', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), '[skills]\nnote = """\nmax_context_tokens = 200\n"""\n');
  const r = P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(cfgOf(home));
  assert.match(toml, /\[skills\]\nmax_context_tokens = 10000/, 'ceiling written beside the string');
  assert.ok(toml.includes('note = """\nmax_context_tokens = 200\n"""'), 'string content untouched');
  assert.ok(!r.degraded.some((x) => /描述預算/.test(x)), 'no false hand-value degradation: ' + r.degraded);
});

test('budget: outside a git repository only the folder itself is scanned, not every parent (review 2026-12-22)', () => {
  const home = tmp(), proj = tmp(), sub = path.join(proj, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  // a parent folder's skills, many and long: counted only when a repository joins them to the folder
  for (let i = 0; i < 40; i++) mk(path.join(proj, '.agents', 'skills', 'p' + i, 'SKILL.md'), '---\nname: p' + i + '\ndescription: ' + '說'.repeat(400) + '\n---\nx\n');
  mk(path.join(sub, '.agents', 'skills', 'here', 'SKILL.md'), '---\nname: here\ndescription: 這裡的\n---\nx\n');
  const est = (cwd) => P.codexSkillBudget(home, cwd);
  const outside = est(sub);
  assert.strictEqual(outside.count, 1, 'only the folder itself outside a repository: ' + JSON.stringify(outside));
  fs.mkdirSync(path.join(proj, '.git'));
  assert.strictEqual(est(sub).count, 41, 'inside a repository, up to its root');
});

test('budget: linked config is skipped by name, sufficient linked value is fine (red-blue 2026-12-22)', (t) => {
  const home = tmp();
  skill(home, 's1', '說'.repeat(900));
  const real = path.join(home, 'real.toml');
  mk(real, 'model = "x"\n');
  fs.mkdirSync(path.dirname(cfgOf(home)), { recursive: true });
  // Windows without Developer Mode or admin cannot make a symbolic link (EPERM): nothing to test there
  try { fs.symlinkSync(real, cfgOf(home)); } catch (e) { if (e.code === 'EPERM') return t.skip('this machine cannot make symbolic links (EPERM)'); throw e; }
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.strictEqual(read(real), 'model = "x"\n', 'link target untouched');
  assert.ok(r.skipped.some((x) => /描述預算.*是連結/.test(x)), 'named in skipped: ' + r.skipped);
  assert.ok(!r.errors.length, 'not a raw error: ' + r.errors);
  fs.writeFileSync(real, '[skills]\nmax_context_tokens = 10000\n');
  const r2 = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(!r2.skipped.some((x) => /描述預算/.test(x)), 'sufficient value needs no write');
  const row = A.inventory(home, '').rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(row.providers.codex.status, 'converted', 'ledger does not claim unwritten');
});

test('budget: bad project config is not claimed to fit; duplicates and folded descriptions counted once (red-blue 2026-12-22)', () => {
  const home = tmp(), proj = tmp();
  skill(home, 's1', '說'.repeat(900));
  mk(cfgOf(home), '[skills]\nmax_context_tokens = 10000\n');
  mk(path.join(proj, '.codex', 'config.toml'), '[skills]\nmax_context_tokens = \n');
  const row = A.inventory(home, proj).rows.find((x) => x.name === 'Codex skill 描述預算');
  assert.strictEqual(row.providers.codex.status, 'degraded', 'unreadable project layer is not "fits"');
  assert.ok(row.providers.codex.reasons.some((x) => /讀不懂/.test(x)));

  const home2 = tmp();
  skill(home2, 's1', '說'.repeat(900));
  mk(path.join(home2, '.codex', 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndescription: ' + '說'.repeat(900) + '\n---\nx\n');
  assert.strictEqual(P.codexSkillBudget(home2, '').count, 1, 'identical copy in a second base listed once');

  const home3 = tmp();
  mk(path.join(home3, '.agents', 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndescription: >\n  ' + '說'.repeat(900) + '\n---\nx\n');
  const folded = P.codexSkillBudget(home3, '');
  assert.ok(folded.tokens < 1000, 'folded description not double-counted: ' + folded.tokens);
});

test('budget: a project under your home never reads your own config as a project layer (review 2026-12-22)', () => {
  const home = tmp(), proj = path.join(home, 'work', 'p');
  fs.mkdirSync(proj, { recursive: true });
  skill(home, 's1', '說'.repeat(900));
  mk(cfgOf(home), '[skills]\nmax_context_tokens = 200\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!r.degraded.some((x) => /描述預算：專案 /.test(x)), 'no false project layer: ' + r.degraded);
  assert.ok(r.degraded.some((x) => /已有手寫的 max_context_tokens = 200/.test(x)), 'the personal hand value said once: ' + r.degraded);
  assert.ok(!P.codexSkillBudget(home, proj).overrides.length, 'no override from your own config');
});

test('budget: the personal line is not flipped by which folder syncs; removed only by a sync with no project (review 2026-12-22)', () => {
  const home = tmp(), a = tmp(), b = tmp();
  mk(path.join(a, '.agents', 'skills', 'onlyA', 'SKILL.md'), '---\nname: onlyA\ndescription: 只在 A\n---\nx\n');
  P.syncPortability(home, a, { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/, 'written from A');
  P.syncPortability(home, b, { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/, 'a project with no skills does not take it out');
  P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(!read(cfgOf(home)).includes('max_context_tokens'), 'a sync with no project, no skill anywhere: taken out');
});

test('budget: your own [skills] header stays when the board line goes (review 2026-12-22)', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  mk(cfgOf(home), '[skills]\n# my note\n\n[mcp_servers.z]\ncommand = "x"\n');
  P.syncPortability(home, '', { provider: 'codex' });
  assert.match(read(cfgOf(home)), /\[skills\]\nmax_context_tokens = 10000/);
  fs.rmSync(path.join(home, '.agents', 'skills'), { recursive: true, force: true });
  P.syncPortability(home, '', { provider: 'codex' });
  const toml = read(cfgOf(home));
  assert.ok(!toml.includes('max_context_tokens'), 'board line removed');
  assert.ok(toml.startsWith('[skills]\n# my note'), 'your header and note kept: ' + JSON.stringify(toml));
});

test('budget: a Notepad-saved config (CRLF, comment after a header, """ in a comment) is read, not refused (review 2026-12-22)', () => {
  for (const cfg of ['[skills] # mine\r\nfoo = 1\r\n', 'model = "x" # use """ here\n\n[mcp_servers.z]\ncommand = "y"\n',
    'a = 1 # see [docs\r\n[b]\r\nz = 1\r\n']) {
    const home = tmp();
    skill(home, 's1', '說明');
    mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.ok(!r.skipped.some((x) => /描述預算/.test(x)), JSON.stringify(cfg) + ' refused: ' + r.skipped);
    const toml = read(cfgOf(home));
    assert.match(toml, /max_context_tokens = 10000/, JSON.stringify(cfg) + ' -> ' + JSON.stringify(toml));
    assert.strictEqual((toml.match(/^\s*\[skills\]/mg) || []).length, 1, 'one [skills] table: ' + JSON.stringify(toml));
  }
});

test('budget: no ledger row for someone not using Codex, even with shared ~/.agents skills (review 2026-12-22)', () => {
  const home = tmp();
  skill(home, 's1', '說明');
  assert.ok(!A.inventory(home, '').rows.some((x) => x.name === 'Codex skill 描述預算'), 'no ~/.codex: no row');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  assert.ok(A.inventory(home, '').rows.some((x) => x.name === 'Codex skill 描述預算'), 'with ~/.codex: the row');
});

test('budget: table paths compare by their parts - a quoted dot is not a dotted path (review 2026-12-22)', () => {
  const syn = (cfg) => { const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg); return P.syncPortability(home, '', { provider: 'codex' }); };
  // two different tables: not refused
  let r = syn('[mcp_servers."a.b"]\ncommand = "x"\n\n[mcp_servers.a.b]\ncommand = "y"\n');
  assert.ok(!r.skipped.some((x) => /重複定義|讀不懂/.test(x)), 'different tables accepted: ' + r.skipped);
  // the same table twice, written two ways: still refused
  r = syn('[mcp_servers."a"]\ncommand = "x"\n\n[mcp_servers.a]\ncommand = "y"\n');
  assert.ok(r.skipped.some((x) => /重複定義/.test(x)), 'a real repeat still refused: ' + r.skipped);
  // an array of tables: each element's sub-table may come again
  r = syn('[[x]]\n[x.s]\na = 1\n[[x]]\n[x.s]\na = 2\n');
  assert.ok(!r.skipped.some((x) => /重複定義/.test(x)), 'sub-tables restart per element: ' + r.skipped);
  // a profile named with a dot: its own table only, not a deeper dotted one
  const home = tmp(); skill(home, 's1', '說'.repeat(900));
  mk(cfgOf(home), 'profile = "my.p"\n\n[profiles.my.p.skills]\nmax_context_tokens = 100\n');
  assert.ok(!P.codexSkillBudget(home, '').overrides.some((o) => /profile/.test(o.where)), 'a dotted path is not the "my.p" profile');
  mk(cfgOf(home), 'profile = "my.p"\n\n[profiles."my.p".skills]\nmax_context_tokens = 100\n');
  assert.ok(P.codexSkillBudget(home, '').overrides.some((o) => /profile「my\.p」/.test(o.where) && o.value === 100), 'the real profile table is read');
});

test('budget: table names read as TOML reads them - bare keys stay text, escapes honoured (checked against tomllib, review 2026-12-22)', () => {
  // [name, config, valid per Python tomllib]
  for (const [name, cfg, valid] of [
    ['bare 1 is "1"', '[a.1]\nx = 1\n[a."1"]\ny = 1\n', false],
    ['1e2 is not 100', '[a.1e2]\nx = 1\n[a.100]\ny = 1\n', true],
    ['-0 is not 0', '[a.-0]\nx = 1\n[a.0]\ny = 1\n', true],
    ['an escaped quote does not end the key', '[a."q\\".b"]\nx = 1\n[a.q]\ny = 1\n', true],
    ['spaces around dots are not part of a key', '[ a . "b" ]\nx = 1\n[a.b]\ny = 1\n', false],
    ['a comment on a continuation line is no bracket', 'a = [\n  1, # see [x\n]\n', true],
    ['the same, CRLF', 'a = [\r\n  1, # see [x\r\n]\r\n', true],
  ]) {
    const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    const refused = r.skipped.some((x) => /描述預算/.test(x));
    assert.strictEqual(refused, !valid, name + ': ' + r.skipped);
  }
  const home = tmp(); skill(home, 's1', '說'.repeat(900));
  mk(cfgOf(home), 'profile = "1"\n\n[profiles.1.skills]\nmax_context_tokens = 100\n');
  assert.ok(P.codexSkillBudget(home, '').overrides.some((o) => /profile「1」/.test(o.where) && o.value === 100), 'a profile named 1 is read');
});

test('budget: every TOML shape of the same key is one value - profiles, dotted, inline; include_instructions in any layer (review 2026-12-22)', () => {
  // the selected profile's budget, written four ways
  for (const cfg of [
    'profile = "p"\n\n[profiles.p.skills]\nmax_context_tokens = 100\n',
    'profile = "p"\n\n[profiles.p]\nskills.max_context_tokens = 100\n',
    'profile = "p"\nprofiles.p.skills.max_context_tokens = 100\n',
    'profile = \'p\'\n\n[profiles]\np = { skills = { max_context_tokens = 100 } }\n',
  ]) {
    const home = tmp(); skill(home, 's1', '說'.repeat(900)); mk(cfgOf(home), cfg);
    const o = P.codexSkillBudget(home, '').overrides;
    assert.ok(o.some((x) => /profile「p」/.test(x.where) && x.value === 100), JSON.stringify(cfg) + ' -> ' + JSON.stringify(o));
  }
  // the personal value, written three ways
  for (const cfg of ['[skills]\nmax_context_tokens = 300 # mine\n', 'skills.max_context_tokens = 300\n', 'skills = { max_context_tokens = 300 }\n']) {
    const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    assert.strictEqual(P.codexSkillBudget(home, '').value, 300, JSON.stringify(cfg));
  }
  // the skill list turned off: named by the layer that does it, in any shape
  const cases = [
    ['skills = { include_instructions = false }\n', null, /config\.toml$/],
    ['profile = "p"\n[profiles.p]\nskills.include_instructions = false\n', null, /^profile「p」$/],
    ['model = "x"\n', '[skills]\ninclude_instructions = false\n', /^專案 .*config\.toml$/],
  ];
  for (const [cfg, projCfg, want] of cases) {
    const home = tmp(), proj = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    if (projCfg) mk(path.join(proj, '.codex', 'config.toml'), projCfg);
    const off = P.codexSkillBudget(home, proj).includeOff;
    assert.match(off, want, JSON.stringify([cfg, projCfg]) + ' -> ' + off);
  }
  const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), '[skills]\ninclude_instructions = true\nnote = "include_instructions = false"\n');
  assert.strictEqual(P.codexSkillBudget(home, '').includeOff, '', 'true, and the words in a string, are not off');
});

test('budget: a hand value the board cannot read as a number is still yours - never a second key (review 2026-12-22)', () => {
  for (const cfg of ['"skills".max_context_tokens = "10000"\n', '[skills]\nmax_context_tokens = "10000"\n', 'skills = { max_context_tokens = "x" }\n']) {
    const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.strictEqual(read(cfgOf(home)), cfg, JSON.stringify(cfg) + ' untouched');
    assert.ok(r.degraded.some((x) => /已有手寫的 max_context_tokens = .*看板讀不出整數/.test(x)), JSON.stringify(cfg) + ' said: ' + r.degraded);
  }
  // one key spelled two ways is a repeat, as TOML reads it
  const home = tmp(); skill(home, 's1', '說明'); const cfg = '"skills".max_context_tokens = 1\nskills.max_context_tokens = 2\n'; mk(cfgOf(home), cfg);
  const r = P.syncPortability(home, '', { provider: 'codex' });
  assert.ok(r.skipped.some((x) => /描述預算/.test(x)), 'refused as invalid: ' + r.skipped);
  assert.strictEqual(read(cfgOf(home)), cfg);
  // a table a dotted key already made, given a [header] later: invalid TOML (tomllib: Cannot declare twice), refused
  for (const bad of ['skills.max_context_tokens = 1\n[skills]\ninclude_instructions = false\n', 'profile = "p"\n[profiles.p]\nskills.max_context_tokens = 1\n[profiles.p.skills]\nx = 1\n']) {
    const h = tmp(); skill(h, 's1', '說明'); mk(cfgOf(h), bad);
    assert.ok(P.syncPortability(h, '', { provider: 'codex' }).skipped.some((x) => /描述預算/.test(x)), JSON.stringify(bad) + ' refused');
    assert.strictEqual(read(cfgOf(h)), bad);
  }
  // a profile named in a one-line multiline string
  const h2 = tmp(); skill(h2, 's1', '說'.repeat(900)); mk(cfgOf(h2), 'profile = """p"""\nprofiles.p.skills.max_context_tokens = 3\n');
  assert.ok(P.codexSkillBudget(h2, '').overrides.some((o) => /profile「p」/.test(o.where) && o.value === 3));
});

test('budget: said as it is, in the sync report and the ledger alike - a value not a number, an inline skills table (review 2026-12-22)', () => {
  for (const [cfg, want] of [
    ['[skills]\nmax_context_tokens = "10000"\n', /已有手寫的 max_context_tokens = "10000"，看板讀不出整數/],
    ['skills = { include_instructions = true }\n', /skills 寫成 inline table.*看板不往裡面加鍵，預算沒有寫入/],
  ]) {
    const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.strictEqual(read(cfgOf(home)), cfg, 'untouched');
    assert.ok(r.degraded.some((x) => want.test(x)), JSON.stringify(cfg) + ' report: ' + r.degraded);
    assert.ok(!r.degraded.some((x) => /值看板讀不懂/.test(x)), 'no other wording');
    const row = A.inventory(home, '').rows.find((x) => x.name === 'Codex skill 描述預算');
    const why = (row.providers.codex.reasons || []).join(' | ');
    assert.ok(want.test(why) && !/還沒寫入/.test(why), JSON.stringify(cfg) + ' ledger: ' + why);
  }
  // a = inside a quoted key is part of the key (tomllib: valid)
  for (const cfg of ['"a=b" = 1\n"a=c" = 2\n', '"a=b".x = 1\n"a=c".x = 2\n']) {
    const home = tmp(); skill(home, 's1', '說明'); mk(cfgOf(home), cfg);
    const r = P.syncPortability(home, '', { provider: 'codex' });
    assert.ok(!r.skipped.some((x) => /描述預算/.test(x)), JSON.stringify(cfg) + ' accepted: ' + r.skipped);
  }
});
