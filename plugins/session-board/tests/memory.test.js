'use strict';
// node --test plugins/session-board/tests/memory.test.js
// Memory conversion (2026-12-19): auto memory / rules / agent-memory ride
// in the mirrors (private parts never committable), and what Codex/Gemini
// learned harvests back into Claude auto memory once per change.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpDir } = require('./_tmp');
const P = require('../lib/portability');
const M = require('../lib/memory');
const A = require('../lib/assets');

const made = [];
const tmp = () => { const d = tmpDir('session-board-memory-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const read = (p) => fs.readFileSync(p, 'utf8');

function fixture() {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'CLAUDE.md'), '# personal\n');
  mk(path.join(home, '.claude', 'rules', 'style.md'), 'always tabs\n');
  mk(path.join(home, '.claude', 'rules', 'nested', 'api.md'), '---\npaths: ["src/**"]\n---\napi rule\n');
  mk(path.join(home, '.claude', 'agents', 'rev.md'), '---\nname: rev\ndescription: r\n---\nreview\n');
  mk(path.join(home, '.claude', 'agent-memory', 'rev', 'MEMORY.md'), 'rev remembers X\n');
  mk(path.join(proj, 'CLAUDE.md'), '# proj\n');
  mk(path.join(proj, '.claude', 'rules', 'proj.md'), 'proj rule\n');
  const auto = path.join(home, '.claude', 'projects', M.encodeProject(path.resolve(proj)), 'memory');
  mk(path.join(auto, 'MEMORY.md'), '- [pref](pref.md) — likes tabs\n');
  mk(path.join(auto, 'pref.md'), '---\nname: pref\nmetadata:\n  type: user\n---\nlikes tabs a lot\n');
  return { home, proj, auto };
}

test('memory rides in mirrors and agent body; paths rule widening said', () => {
  const { home, proj } = fixture();
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  const personal = read(path.join(home, '.codex', 'AGENTS.md'));
  assert.match(personal, /always tabs/);
  assert.match(personal, /api rule/);
  assert.ok(r.degraded.some((d) => d.includes('paths 條件')), r.degraded.join('\n'));
  const project = read(path.join(proj, 'AGENTS.md'));
  assert.match(project, /proj rule/);
  assert.match(project, /likes tabs a lot/);
  assert.match(project, /auto memory/);
  const agent = read(path.join(home, '.codex', 'agents', 'rev.toml'));
  assert.match(agent, /rev remembers X/);
  // Gemini mirror carries it too; a codex sync must not write Gemini files.
  assert.ok(!fs.existsSync(path.join(proj, 'GEMINI.md')));
  P.syncPortability(home, proj, { provider: 'gemini' });
  assert.match(read(path.join(proj, 'GEMINI.md')), /likes tabs a lot/);
  assert.match(read(path.join(home, '.gemini', 'GEMINI.md')), /always tabs/);
  P.syncPortability(home, proj, { provider: 'copilot' });
  assert.match(read(path.join(home, '.copilot', 'copilot-instructions.md')), /always tabs/);
});

test('auto memory never lands in a tracked mirror; board injection instead', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  mk(path.join(proj, 'AGENTS.md'), 'team agents\n');
  execFileSync('git', ['add', 'AGENTS.md'], { cwd: proj });
  // Hand-written tracked mirror: conflict, not overwritten, memory not in it.
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.equal(read(path.join(proj, 'AGENTS.md')), 'team agents\n');
  // Board-generated but tracked mirror: private section goes to injection.
  const f2 = fixture();
  execFileSync('git', ['init', '-q'], { cwd: f2.proj });
  P.syncPortability(f2.home, f2.proj, { provider: 'codex' });
  execFileSync('git', ['add', '-f', 'AGENTS.md'], { cwd: f2.proj });
  const r = P.syncPortability(f2.home, f2.proj, { provider: 'codex' });
  assert.ok(!read(path.join(f2.proj, 'AGENTS.md')).includes('likes tabs a lot'));
  assert.match(P.localInjection(f2.home, f2.proj, 'codex'), /likes tabs a lot/);
  assert.ok(r.degraded.some((d) => d.includes('已被 git 追蹤')));
});

test('section budget truncates with names, never silently', () => {
  const { home, proj, auto } = fixture();
  mk(path.join(auto, 'big.md'), 'x'.repeat(M.SECTION_MAX + 100));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(r.degraded.some((d) => d.includes('big.md') && d.includes('預算')), r.degraded.join('\n'));
});

test('harvest: codex + gemini notes convert by origin into Claude rules once; hand edit protected', () => {
  const { home, proj } = fixture();
  const rules = path.join(home, '.claude', 'rules');
  mk(path.join(home, '.codex', 'memories', 'MEMORY.md'), 'codex learned Y\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  // Global notes land in the global rules folder, source-labelled and
  // quoted - never in whichever project synced first (#35).
  assert.match(read(path.join(rules, 'from-codex.md')), /> codex learned Y/);
  assert.match(read(path.join(rules, 'from-codex.md')), /來源：Codex/);
  const before = read(path.join(rules, 'from-codex.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.equal(read(path.join(rules, 'from-codex.md')), before);
  // Hand edit + new codex note: not overwritten, said.
  mk(path.join(rules, 'from-codex.md'), 'my own edit\n');
  mk(path.join(home, '.codex', 'memories', 'MEMORY.md'), 'codex learned Z\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.equal(read(path.join(rules, 'from-codex.md')), 'my own edit\n');
  assert.ok(r.degraded.some((d) => d.includes('手寫不覆寫')));
  // Gemini Added Memories section only, not the board mirror around it.
  mk(path.join(home, '.gemini', 'GEMINI.md'), '# mine\n\n## Gemini Added Memories\n\n- gemini fact\n\n## Other\n\nnope\n');
  P.syncPortability(home, proj, { provider: 'gemini' });
  const g = read(path.join(rules, 'from-gemini.md'));
  assert.match(g, /gemini fact/);
  assert.ok(!g.includes('nope'));
});

test('ledger: memory rows per file + round-trip limits stated', () => {
  const { home, proj } = fixture();
  const inv = A.inventory(home, proj, {});
  const mem = inv.rows.filter((x) => x.kind === 'memory');
  assert.ok(mem.some((x) => x.name === 'pref.md'));
  assert.ok(mem.some((x) => x.name === 'style.md'));
  assert.ok(mem.some((x) => x.name === 'rev/MEMORY.md'));
  const cop = mem.find((x) => x.name.includes('Copilot Memory'));
  assert.equal(cop.origin, 'copilot');
  assert.equal(cop.providers.claude.status, 'blocked');
  assert.match(cop.providers.claude.reasons.join(' '), /物理限制/);
  const rt = mem.find((x) => x.name.includes('Codex memories'));
  assert.equal(rt.origin, 'codex');
  assert.match(rt.direction, /來源：Codex/);
  const paths = mem.find((x) => x.name === 'nested/api.md');
  assert.equal(paths.providers.codex.status, 'degraded');
});

test('gemini Added Memories survives mirror rewrite', () => {
  const { home, proj } = fixture();
  P.syncPortability(home, proj, { provider: 'gemini' });
  const f = path.join(home, '.gemini', 'GEMINI.md');
  fs.appendFileSync(f, '\n## Gemini Added Memories\n\n- learned fact\n');
  P.syncPortability(home, proj, { provider: 'gemini' });
  assert.match(read(f), /learned fact/);
  assert.match(read(f), /always tabs/);
});
