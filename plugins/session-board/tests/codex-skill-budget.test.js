'use strict';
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
    assert.ok(r.degraded.some((x) => /手寫的 max_context_tokens/.test(x)), 'named: ' + r.degraded);
  }
});

test('budget: a smaller project config value is named, personal ceiling still written', () => {
  const home = tmp(), proj = tmp();
  skill(home, 's1', '說'.repeat(900));
  mk(path.join(proj, '.codex', 'config.toml'), '[skills]\nmax_context_tokens = 200\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(cfgOf(home)), /max_context_tokens = 10000/);
  assert.strictEqual(read(path.join(proj, '.codex', 'config.toml')), '[skills]\nmax_context_tokens = 200\n', 'project config untouched');
  assert.ok(r.degraded.some((x) => /專案 .*\.codex\/config\.toml/.test(x)), 'named: ' + r.degraded);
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

test('budget: linked config is skipped by name, sufficient linked value is fine (red-blue 2026-12-22)', () => {
  const home = tmp();
  skill(home, 's1', '說'.repeat(900));
  const real = path.join(home, 'real.toml');
  mk(real, 'model = "x"\n');
  fs.mkdirSync(path.dirname(cfgOf(home)), { recursive: true });
  fs.symlinkSync(real, cfgOf(home));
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
