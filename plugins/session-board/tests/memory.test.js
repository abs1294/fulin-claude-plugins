'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/memory.test.js
// Memory conversion (2026-12-19): auto memory / rules / agent-memory ride
// in the mirrors (private parts never committable), and what Codex/Gemini
// learned harvests back into Claude auto memory once per change.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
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
  assert.match(project, /auto memory/);
  // Codex and Copilot (2026-12-24): the index rides in the mirror, the note itself is a file in a folder of the
  // project they open when its topic comes up - the mirror names the folder and does not carry the note's text.
  // (each link carries the whole path and the section says not to search: with the bare `(pref.md)` both real CLIs
  // searched for the file, found nothing in a git-excluded folder, and answered that they did not know)
  assert.ok(project.includes('- [pref](.agents/claude-memory/pref.md) — likes tabs'), 'the index line is in the mirror, its link a path from the project root');
  assert.ok(project.includes('不要用搜尋確認檔案在不在，直接照路徑讀'), 'and the mirror says to open it, not search for it');
  assert.ok(!project.includes('likes tabs a lot'), 'the note text is not inlined');
  assert.match(read(path.join(proj, '.agents', 'claude-memory', 'pref.md')), /likes tabs a lot/, 'the note is in the folder, whole');
  assert.ok(fs.existsSync(path.join(proj, '.agents', 'claude-memory', '.session-board-portability.json')), 'the folder is marked as the board\'s');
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
  assert.ok(!read(path.join(f2.proj, 'AGENTS.md')).includes('likes tabs'));
  assert.ok(P.localInjection(f2.home, f2.proj, 'codex').includes('- [pref](.agents/claude-memory/pref.md) — likes tabs'), 'the index is injected, with where each note is');
  assert.ok(r.degraded.some((d) => d.includes('已被 git 追蹤')));
  // the notes folder is private too: there, and git never sees it
  assert.match(read(path.join(f2.proj, '.agents', 'claude-memory', 'pref.md')), /likes tabs a lot/);
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: f2.proj, encoding: 'utf8' });
  assert.ok(!status.includes('claude-memory'), 'git status does not list the notes: ' + status);
});

test('section budget truncates with names, never silently', () => {
  const { home, proj, auto } = fixture();
  mk(path.join(auto, 'big.md'), 'x'.repeat(M.SECTION_MAX + 100));
  // Codex opens notes from the folder: size is no longer a reason to leave one out.
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!r.degraded.some((d) => d.includes('big.md')), r.degraded.join('\n'));
  assert.strictEqual(fs.statSync(path.join(proj, '.agents', 'claude-memory', 'big.md')).size, M.SECTION_MAX + 100, 'the big note is in the folder, whole');
  // Gemini still gets the inline section, with the room the board gives it - and says which files did not fit.
  const g = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(g.degraded.some((d) => d.includes('big.md') && d.includes('留給 memory 的空間')), g.degraded.join('\n'));
  assert.ok(!g.degraded.some((d) => d.includes('Codex 的 AGENTS.md')), 'the room is the board\'s own figure, not blamed on Codex');
});

test('the notes folder follows the memory: unchanged, edited, removed, gone; either provider\'s sync sweeps it', () => {
  const { home, proj, auto } = fixture();
  const dir = path.join(proj, '.agents', 'claude-memory');
  mk(path.join(auto, 'second.md'), 'second note\n');
  mk(path.join(auto, 'blank.md'), '\n');
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(r.synced.includes(dir), r.synced.join('\n'));
  assert.deepStrictEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort(), ['MEMORY.md', 'pref.md', 'second.md'], 'the index and every note with something in it');
  // a note the index never names is listed in the mirror, or nobody would know to open it
  assert.ok(read(path.join(proj, 'AGENTS.md')).includes('- `.agents/claude-memory/second.md`'), 'unlisted note named in the mirror');
  r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.ok(r.unchanged.includes(dir), 'nothing changed: not rewritten');
  mk(path.join(auto, 'pref.md'), 'likes spaces now\n');
  fs.rmSync(path.join(auto, 'second.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(path.join(dir, 'pref.md')), /likes spaces now/, 'an edited note is brought level');
  assert.ok(!fs.existsSync(path.join(dir, 'second.md')), 'a deleted note leaves the folder');
  // the memory gone altogether: the folder goes, by the other provider's sync as well
  fs.rmSync(auto, { recursive: true, force: true });
  r = P.syncPortability(home, proj, { provider: 'copilot' });
  assert.ok(!fs.existsSync(dir), 'folder swept: ' + r.removed.join('\n'));
});

test('a folder that is not the board\'s, or cannot be kept out of git, is left alone and memory rides inline', () => {
  // somebody's own folder at that path
  const a = fixture();
  mk(path.join(a.proj, '.agents', 'claude-memory', 'mine.md'), 'my own file\n');
  let r = P.syncPortability(a.home, a.proj, { provider: 'codex' });
  assert.deepStrictEqual(fs.readdirSync(path.join(a.proj, '.agents', 'claude-memory')), ['mine.md'], 'nothing written into it');
  assert.match(read(path.join(a.proj, 'AGENTS.md')), /likes tabs a lot/, 'the note rides inline instead');
  assert.ok(r.skipped.some((d) => d.includes('claude-memory') && d.includes('手寫的不覆寫')), r.skipped.join('\n'));
  // the board's folder, committed by the user since: private notes are not written into a tracked place
  const b = fixture();
  execFileSync('git', ['init', '-q'], { cwd: b.proj });
  P.syncPortability(b.home, b.proj, { provider: 'codex' });
  execFileSync('git', ['add', '-f', '.agents/claude-memory/pref.md'], { cwd: b.proj });
  mk(path.join(b.auto, 'secret.md'), 'a private note\n');
  r = P.syncPortability(b.home, b.proj, { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(b.proj, '.agents', 'claude-memory', 'secret.md')), 'a tracked folder gets no new private note');
  assert.ok(r.skipped.some((d) => d.includes('claude-memory') && d.includes('排除在 git 之外')), r.skipped.join('\n'));
  // the ledger asks the same question and says the same thing
  const mem = M.collect(b.home, b.proj, b.proj);
  assert.strictEqual(P.memoryFolderPlan(b.proj, P.gitInfo(b.proj), mem).ok, false);
});

test('an index longer than its room is cut at a line, said, and the notes it no longer names are told apart', () => {
  const { home, proj, auto } = fixture();
  const lines = [];
  for (let i = 0; i < 400; i++) { lines.push('- [n' + i + '](note-' + i + '.md) — ' + 'word '.repeat(20)); mk(path.join(auto, 'note-' + i + '.md'), 'note ' + i + '\n'); }
  mk(path.join(auto, 'MEMORY.md'), lines.join('\n') + '\n');
  const mem = M.collect(home, proj, proj);
  const rep = { degraded: [] };
  const section = M.indexSection(mem, rep);
  assert.ok(Buffer.byteLength(section) <= M.SECTION_MAX, String(Buffer.byteLength(section)));
  assert.ok(section.includes('索引超過看板留的空間'), 'the cut is said in the section');
  assert.ok(rep.degraded.some((d) => d.includes('索引超過')), 'and in the report');
  const fit = M.fitOf(mem.autoFiles, { folder: true });
  assert.strictEqual(fit.get(path.join(auto, 'MEMORY.md')), 'cut');
  assert.strictEqual(fit.get(path.join(auto, 'note-0.md')), 'folder');
  assert.strictEqual(fit.get(path.join(auto, 'note-399.md')), 'unlisted');
  for (const [file, how] of fit) {
    if (how === 'folder') assert.ok(section.includes('(.agents/claude-memory/' + path.basename(file) + ')') || section.includes('`.agents/claude-memory/' + path.basename(file) + '`'), path.basename(file) + ' is called listed but the section does not lead to it by its path');
  }
});

// ---- what an independent review broke on 2026-12-24, each one measured before it was fixed ----
const gitStatus = (cwd) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' });

test('one project folder spelled two ways is one folder: the notes are not swept by the sync that wrote them', (t) => {
  if (process.platform !== 'win32') { t.skip('needs a file system where two spellings name one folder (drive letter case)'); return; }
  const flip = (p) => (/^[A-Z]:/.test(p) ? p[0].toLowerCase() : p[0].toUpperCase()) + p.slice(1);
  for (const withGit of [true, false]) {
    const { home, proj } = fixture();
    if (withGit) execFileSync('git', ['init', '-q'], { cwd: proj });
    for (const [cwd, provider] of [[proj, 'codex'], [flip(proj), 'copilot'], [proj, 'codex'], [flip(proj), 'codex']]) {
      const r = P.syncPortability(home, cwd, { provider });
      assert.ok(fs.existsSync(path.join(proj, '.agents', 'claude-memory', 'pref.md')), 'git=' + withGit + ' ' + cwd + ': the note is there after the sync (removed: ' + r.removed.join(' | ') + ')');
      assert.ok(read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/pref.md'), 'and the mirror still points at it');
    }
  }
});

test('private notes are never where git can see them: a .gitignore that brings files back in, a folder behind a link', (t) => {
  for (const [name, ignore] of [['every .md back in', '*\n!*/\n!*.md\n!.gitignore\n'], ['.agents back in', 'node_modules/\n!.agents/**\n']]) {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    mk(path.join(proj, '.gitignore'), ignore);
    const mem = M.collect(home, proj, proj);
    assert.strictEqual(P.memoryFolderPlan(proj, P.gitInfo(proj), mem).ok, false, name + ': the ledger does not promise the folder');
    P.syncPortability(home, proj, { provider: 'codex' });
    const seen = gitStatus(proj).split('\n').filter((l) => /claude-memory/.test(l));
    assert.deepStrictEqual(seen, [], name + ': git lists no note');
    // whatever git can see holds nothing private; the notes still reach Codex, by the mirror or by injection
    for (const line of gitStatus(proj).split('\n').filter(Boolean)) {
      const f = path.join(proj, line.slice(3));
      if (fs.statSync(f).isFile()) assert.ok(!read(f).includes('likes tabs'), name + ': ' + line + ' is visible to git and carries the memory');
    }
    const carried = read(path.join(proj, 'AGENTS.md')) + P.localInjection(home, proj, 'codex');
    assert.ok(carried.includes('likes tabs a lot'), name + ': the memory rides inline instead');
  }
  // .agents is a link to a folder inside the project: git knows the files by the link's name, the exclude by the real one
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  fs.mkdirSync(path.join(proj, 'shared-agents'));
  try { fs.symlinkSync(path.join(proj, 'shared-agents'), path.join(proj, '.agents'), 'junction'); } catch (e) { t.skip('no link could be made here (' + e.code + ')'); return; }
  assert.strictEqual(P.memoryFolderPlan(proj, P.gitInfo(proj), M.collect(home, proj, proj)).ok, false, 'behind a link: the ledger does not promise the folder either');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(gitStatus(proj).split('\n').filter((l) => /claude-memory/.test(l)), [], 'behind a link: git lists no note');
  assert.ok(!fs.existsSync(path.join(proj, 'shared-agents', 'claude-memory')), 'and nothing was written through the link');
});

test('every note is led to by its whole path: no bare name, no note "named" by another one\'s name', () => {
  const { home, proj, auto } = fixture();
  mk(path.join(auto, 'MEMORY.md'), ['- [fb](feedback_testing.md) — tests', '- [ba](ba.md) — ba', '- [anchor](anchor.md#part)', '- [titled](titled.md "the title")',
    '- [angle](<angle one.md>)', '- [dot](./dot.md)', '- [space](with space.md)', '- [ext](https://x.test/a.md)', '- [gone](gone.md)'].join('\n') + '\n');
  const names = ['feedback_testing.md', 'testing.md', 'a.md', 'ba.md', 'anchor.md', 'titled.md', 'angle one.md', 'dot.md', 'with space.md', 'pref.md'];
  for (const n of names) mk(path.join(auto, n), 'note ' + n + '\n');
  mk(path.join(auto, 'sub', 'deep.md'), 'deep\n');
  const mem = M.collect(home, proj, proj);
  const section = M.indexSection(mem, null);
  const fit = M.fitOf(mem.autoFiles, { folder: true });
  // the test's own reading of the section, not the code's: a path token, ended by what can end one
  const led = (rel) => ['(' + '.agents/claude-memory/' + rel + ')', '(' + '.agents/claude-memory/' + rel + '#', '(' + '.agents/claude-memory/' + rel + ' "',
    '(<' + '.agents/claude-memory/' + rel + '>)', '`' + '.agents/claude-memory/' + rel + '`'].some((tok) => section.includes(tok));
  for (const rel of [...names, 'sub/deep.md']) {
    assert.ok(led(rel), rel + ' is led to by its whole path');
    assert.strictEqual(fit.get(path.join(auto, ...rel.split('/'))), 'folder', rel);
  }
  assert.ok(section.includes('](.agents/claude-memory/anchor.md#part)'), 'an anchor stays on its link');
  assert.ok(section.includes('](.agents/claude-memory/titled.md "the title")'), 'so does a title');
  assert.ok(section.includes('](https://x.test/a.md)') && section.includes('](gone.md)'), 'a link that is not a note is left as it stands');
  for (const n of ['testing.md', 'a.md', 'with space.md']) assert.ok(section.includes('- `.agents/claude-memory/' + n + '`'), n + ' has no rewritten link, so it is listed by its path');
});

test('an index that fills its room exactly leaves no empty heading and never overdraws', () => {
  // one index line, grown a byte at a time across the point where it fills the room, with notes it does not name:
  // the heading of their list must fit together with its first line or not be written at all
  const d = tmp(); const files = [];
  mk(path.join(d, 'n0.md'), 'x\n'); files.push({ file: path.join(d, 'n0.md'), rel: 'n0.md' });
  for (let i = 0; i < 3; i++) { mk(path.join(d, 'extra' + i + '.md'), 'x\n'); files.push({ file: path.join(d, 'extra' + i + '.md'), rel: 'extra' + i + '.md' }); }
  files.push({ file: path.join(d, 'MEMORY.md'), rel: 'MEMORY.md' });
  let most = 0, cutSeen = false, wholeSeen = false;
  for (let pad = 0; pad < 700; pad++) {
    mk(path.join(d, 'MEMORY.md'), '- [n](n0.md) — ' + 'w'.repeat(M.SECTION_MAX - 1200 + pad) + '\n');
    const section = M.indexSection({ autoDir: d, autoFiles: files }, null);
    most = Math.max(most, Buffer.byteLength(section));
    assert.ok(Buffer.byteLength(section) <= M.SECTION_MAX, 'pad ' + pad + ': ' + Buffer.byteLength(section));
    assert.ok(!/### 索引沒列到的筆記\n\n(\n|…|$)/.test(section), 'pad ' + pad + ': a heading with nothing under it');
    if (section.includes('索引超過看板留的空間')) cutSeen = true; else wholeSeen = true;
  }
  assert.ok(cutSeen && wholeSeen, 'the sweep crosses the point where the room runs out (most ' + most + ')');
});

test('the folder holds other people\'s files too: only what the board wrote is ever taken out, and what it wrote is kept whole', () => {
  const { home, proj, auto } = fixture();
  const dir = path.join(proj, '.agents', 'claude-memory');
  mk(path.join(auto, 'second.md'), 'second\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  mk(path.join(dir, 'user-notes.md'), 'mine\n'); mk(path.join(dir, 'mine', 'deep.md'), 'mine\n'); mk(path.join(dir, 'user.txt'), 'mine\n');
  fs.rmSync(path.join(auto, 'second.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(dir, 'second.md')), 'the board\'s own stale note goes');
  for (const n of ['user-notes.md', path.join('mine', 'deep.md'), 'user.txt']) assert.ok(fs.existsSync(path.join(dir, n)), n + ' is somebody else\'s and stays');
  // a note deleted from the folder (or cut short) comes back even though the memory itself did not change
  fs.rmSync(path.join(dir, 'pref.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(path.join(dir, 'pref.md')), /likes tabs a lot/, 'repaired');
  // the memory gone: the board's files go, the folder stays for what is not the board's - and that is said
  fs.rmSync(auto, { recursive: true, force: true });
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!fs.existsSync(path.join(dir, 'pref.md')) && !fs.existsSync(path.join(dir, 'MEMORY.md')) && !fs.existsSync(path.join(dir, '.session-board-portability.json')), 'the board\'s files are gone');
  assert.ok(fs.existsSync(path.join(dir, 'user.txt')) && fs.existsSync(path.join(dir, 'mine', 'deep.md')), 'the others are not');
  assert.ok(r.skipped.some((x) => x.includes('claude-memory') && x.includes('不是看板的檔')), r.skipped.join('\n'));
});

test('a note is not written through a link somebody put in the folder, and a sync that fails halfway leaves no half folder', (t) => {
  const a = fixture();
  const dir = path.join(a.proj, '.agents', 'claude-memory');
  P.syncPortability(a.home, a.proj, { provider: 'codex' });
  const outside = tmp();
  let linked = true;
  try { fs.symlinkSync(outside, path.join(dir, 'sub'), 'junction'); } catch (e) { linked = false; t.diagnostic('no link could be made here (' + e.code + '): the link case was not run'); }
  if (linked) {
    mk(path.join(a.auto, 'sub', 'x.md'), 'a private note\n');
    const r = P.syncPortability(a.home, a.proj, { provider: 'codex' });
    assert.deepStrictEqual(fs.readdirSync(outside), [], 'nothing landed where the link points');
    assert.ok(r.skipped.some((x) => x.includes('是連結')), r.skipped.join('\n'));
  }
  // halfway: the second note cannot be read while it is being copied
  const b = fixture();
  mk(path.join(b.auto, 'n1.md'), 'one\n'); mk(path.join(b.auto, 'n2.md'), 'two\n');
  const real = fs.writeFileSync;
  fs.writeFileSync = function (file, ...rest) { if (String(file).endsWith(path.join('claude-memory', 'n2.md'))) { const e = new Error('EIO: simulated failure'); e.code = 'EIO'; throw e; } return real.call(fs, file, ...rest); };
  let r;
  try { r = P.syncPortability(b.home, b.proj, { provider: 'codex' }); } finally { fs.writeFileSync = real; }
  assert.ok(r.errors.some((x) => x.includes('claude-memory')), 'the failure is reported: ' + r.errors.join(' | '));
  assert.ok(!fs.existsSync(path.join(b.proj, '.agents', 'claude-memory', 'n1.md')), 'what was written before the failure is taken back out');
  assert.match(read(path.join(b.proj, 'AGENTS.md')), /likes tabs a lot/, 'and the memory rides inline this time, so the mirror points at nothing that is not there');
});

test('a command\'s disable-model-invocation: the ledger says what the sync writes (Copilot\'s copy of a command does not carry the field)', () => {
  const { home, proj } = fixture();
  mk(path.join(home, '.claude', 'commands', 'bang.md'), '---\ndescription: d\ndisable-model-invocation: true\n---\nbody\n');
  const row = A.inventory(home, proj).rows.find((r) => r.kind === 'command' && /bang/.test(r.name));
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  const written = [...r.synced, ...r.unchanged].filter((f) => /bang/.test(f) && /\.md$/.test(f));
  assert.ok(written.length, 'the command was converted: ' + r.synced.join(' | '));
  const carried = written.some((f) => /^disable-model-invocation:\s*true/m.test(read(f)));
  assert.strictEqual(row.providers.copilot.notes.some((x) => /原樣帶過去/.test(x)), carried, 'the ledger says carried only if a written file carries it');
  if (!carried) assert.ok(row.providers.copilot.reasons.some((x) => /disable-model-invocation 在這家沒有對應/.test(x)), 'not carried: said as a difference');
});

// ---- review round 2 (2026-12-24): each of these was run against the code before the fix and failed there ----
const MARKNAME = '.session-board-portability.json';
const samePathT = (a, b) => { const n = (x) => { try { return fs.realpathSync(x); } catch (e) { return path.resolve(x); } }; return n(a).toLowerCase() === n(b).toLowerCase(); };
const memDir = (proj) => path.join(proj, '.agents', 'claude-memory');
const notesSeen = (proj) => gitStatus(proj).split('\n').filter((l) => /claude-memory/.test(l));
const planOf = (home, proj) => P.memoryFolderPlan(proj, P.gitInfo(proj), M.collect(home, proj, proj));

test('the mark\'s list of files is somebody else\'s input: nothing outside the folder is ever deleted by it', () => {
  // by the sync itself: the list carries names that climb out, then an ordinary sync runs
  const root = tmp(), home = tmp(), proj = path.join(root, 'a', 'proj');
  mk(path.join(proj, 'CLAUDE.md'), '# proj\n');
  const auto = path.join(home, '.claude', 'projects', M.encodeProject(path.resolve(proj)), 'memory');
  mk(path.join(auto, 'MEMORY.md'), '- [pref](pref.md)\n'); mk(path.join(auto, 'pref.md'), 'likes tabs a lot\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  const victims = [path.join(proj, 'src', 'index.js'), path.join(proj, 'README.md'), path.join(root, 'outside.txt'), path.join(proj, '.agents', 'sibling.md'), path.join(memDir(proj), 'theirs.txt')];
  for (const v of victims) mk(v, 'keep me');
  const climbing = ['..\\..\\src\\index.js', '..\\..\\README.md', '..\\..\\..\\..\\outside.txt', '..\\sibling.md', 'sub\\..\\..\\sibling.md',
    '../sibling.md', '../../README.md', 'sub/../../sibling.md', path.join(proj, 'README.md'), 'theirs.txt', './../sibling.md', 42, null, {}, ['x']];
  const markFile = path.join(memDir(proj), MARKNAME);
  const mark = JSON.parse(read(markFile)); mark.files.push(...climbing); fs.writeFileSync(markFile, JSON.stringify(mark));
  fs.appendFileSync(path.join(auto, 'pref.md'), 'and spaces never\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  for (const v of victims) assert.ok(fs.existsSync(v), 'after a sync with a climbing list: ' + v + ' is still there');
  assert.deepStrictEqual(JSON.parse(read(markFile)).files.sort(), ['MEMORY.md', 'pref.md'], 'and the mark lists only what the board wrote');
  // the two functions, asked directly, one name at a time
  const mem = M.collect(home, proj, proj);
  for (const name of climbing) {
    M.writeFolder(mem, memDir(proj), [name]); M.removeFolder(memDir(proj), [name], 'no-such-mark.json');
    for (const v of victims) assert.ok(fs.existsSync(v), JSON.stringify(name) + ': ' + v + ' is still there');
  }
  // a mark with no list at all, and the memory gone: the folder is not taken out whole
  const m2 = JSON.parse(read(markFile)); delete m2.files; fs.writeFileSync(markFile, JSON.stringify(m2));
  fs.rmSync(auto, { recursive: true });
  P.syncPortability(home, proj, { provider: 'codex' });
  for (const v of victims) assert.ok(fs.existsSync(v), 'no list in the mark, memory gone: ' + v + ' is still there');
});

test('a rule that brings the notes back into git after the folder was written: the board takes its notes back out', () => {
  for (const [name, ignore] of [['every .md back in', '*\n!*/\n!*.md\n!.gitignore\n'], ['.agents back in', 'node_modules/\n!.agents/**\n']]) {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')) && !notesSeen(proj).length, name + ': first the folder is there and git does not list it');
    mk(path.join(memDir(proj), 'theirs.txt'), 'not the board\'s');
    mk(path.join(proj, '.gitignore'), ignore);
    for (let i = 0; i < 2; i++) {
      const r = P.syncPortability(home, proj, { provider: 'codex' });
      for (const f of ['pref.md', 'MEMORY.md', MARKNAME]) assert.ok(!fs.existsSync(path.join(memDir(proj), f)), name + ' sync ' + i + ': ' + f + ' was taken out');
      assert.deepStrictEqual(notesSeen(proj).filter((l) => !/theirs\.txt/.test(l)), [], name + ' sync ' + i + ': git lists no note');
      assert.ok(fs.existsSync(path.join(memDir(proj), 'theirs.txt')), name + ': somebody else\'s file in the folder stays');
      // nothing git can see holds the memory, and the mirror does not point at a folder that is gone
      for (const line of gitStatus(proj).split('\n').filter(Boolean)) {
        const f = path.join(proj, line.slice(3));
        if (fs.statSync(f).isFile()) assert.ok(!read(f).includes('likes tabs'), name + ': ' + line + ' is visible to git and carries the memory');
      }
      assert.ok(!read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/pref.md'), name + ': the mirror no longer sends anybody to the folder');
      assert.ok((read(path.join(proj, 'AGENTS.md')) + P.localInjection(home, proj, 'codex')).includes('likes tabs a lot'), name + ': the memory rides inline instead');
      // said for what it is: a mirror git does not track is not called tracked
      assert.ok(!r.degraded.some((d) => /AGENTS\.md 已被 git 追蹤/.test(d)), name + ': ' + r.degraded.filter((d) => /AGENTS/.test(d)).join(' | '));
    }
  }
});

test('the forecast and the sync give one answer, the same on every sync, for rules that only look like they bring notes back', () => {
  const cases = [
    // [name, set up, folder expected]
    ['everything ignored but .js', (proj) => mk(path.join(proj, '.gitignore'), '*\n!*/\n!*.js\n!.gitignore\n'), true],
    ['the folder itself brought back, not its files', (proj) => mk(path.join(proj, '.gitignore'), '.agents/*\n!.agents/claude-memory/\n'), true],
    ['a ! in info/exclude, before ours', (proj) => mk(path.join(proj, '.git', 'info', 'exclude'), '!MEMORY.md\n'), true],
    ['a ! in the user\'s own ignore file', (proj) => { const g = path.join(tmp(), 'ignore'); mk(g, '!MEMORY.md\n!pref.md\n'); execFileSync('git', ['config', 'core.excludesFile', g], { cwd: proj }); }, true],
    ['one note brought back by name', (proj) => mk(path.join(proj, '.gitignore'), '*\n!*/\n!pref.md\n'), false],
    ['.agents is a file', (proj) => mk(path.join(proj, '.agents'), 'a file'), false],
  ];
  for (const [name, setUp, folder] of cases) {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    setUp(proj);
    for (let i = 0; i < 3; i++) {
      const said = planOf(home, proj).ok;
      const r = P.syncPortability(home, proj, { provider: 'codex' });
      const there = fs.existsSync(path.join(memDir(proj), 'pref.md'));
      const pointed = read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/pref.md');
      assert.strictEqual(said, folder, name + ' sync ' + i + ': the forecast');
      assert.strictEqual(there, folder, name + ' sync ' + i + ': the folder');
      if (folder) assert.ok(pointed, name + ' sync ' + i + ': the mirror points at it');
      assert.deepStrictEqual(notesSeen(proj), [], name + ' sync ' + i + ': git lists no note');
      assert.deepStrictEqual(r.errors.filter((e) => /claude-memory/.test(e)), [], name + ' sync ' + i + ': nothing written and taken back');
    }
  }
});

test('a damaged mark, a note changed in place, an index line longer than the room', () => {
  for (const broken of ['[]', '5', '"x"', '{', '{"fingerprint":"x"}']) {
    const { home, proj } = fixture();
    P.syncPortability(home, proj, { provider: 'codex' });
    fs.writeFileSync(path.join(memDir(proj), MARKNAME), broken);
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    const said = r.skipped.filter((x) => x.includes('claude-memory')).join(' | ');
    assert.match(said, /刪掉，下次同步會重建/, broken + ': the user is told what to do (' + said + ')');
    assert.ok(!/undefined/.test(said), broken + ': ' + said);
    assert.ok(read(path.join(proj, 'AGENTS.md')).includes('likes tabs a lot'), broken + ': the memory rides inline meanwhile');
  }
  // same length, other words: put back
  const { home, proj } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  const note = path.join(memDir(proj), 'pref.md'), was = read(note);
  fs.writeFileSync(note, was.toUpperCase());
  assert.strictEqual(M.folderIntact(M.collect(home, proj, proj), memDir(proj)), false);
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(note), was);
  // one index line that is longer than the whole room: every note is still named by its path
  const f = fixture();
  let index = '- ' + 'x'.repeat(30000) + '\n';
  for (let i = 0; i < 40; i++) { mk(path.join(f.auto, 'n' + i + '.md'), '---\ndescription: note ' + i + '\n---\nbody\n'); index += '- [n' + i + '](n' + i + '.md)\n'; }
  mk(path.join(f.auto, 'MEMORY.md'), index);
  const mem = M.collect(f.home, f.proj, f.proj), plan = M.indexPlan(mem);
  assert.ok(plan.cut && plan.unnamed === 0, 'cut ' + plan.cut + ', unnamed ' + plan.unnamed);
  for (const n of M.folderFiles(mem)) assert.ok(plan.text.includes('.agents/claude-memory/' + n.rel), n.rel + ' has its whole path in the section');
  assert.ok(Buffer.byteLength(plan.text) <= M.SECTION_MAX);
});

test('the sync report and the ledger say the same about statusLine', () => {
  const { home, proj } = fixture();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo hi' } }));
  for (const [provider, want] of [['copilot', /Copilot 有自己的 statusLine 設定/], ['codex', /Codex 沒有自訂狀態列指令的設定/], ['gemini', /Gemini 沒有自訂狀態列指令的設定/]]) {
    const r = P.syncPortability(home, proj, { provider });
    const said = [...r.degraded, ...r.skipped].filter((x) => /statusLine/.test(x)).join(' | ');
    assert.match(said, want, provider + ': ' + said);
    assert.ok(!/物理限制/.test(said), provider + ': ' + said);
  }
});

test('git is asked about what can be committed only where the answer is used: an unchanged sync stays a handful of questions', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  for (let i = 0; i < 20; i++) mk(path.join(proj, '.claude', 'skills', 's' + i, 'SKILL.md'), '---\nname: s' + i + '\ndescription: d\n---\nbody\n');
  for (let i = 0; i < 30; i++) mk(path.join(home, '.claude', 'projects', M.encodeProject(path.resolve(proj)), 'memory', 't' + i + '.md'), 'note ' + i + '\n');
  mk(path.join(proj, 'CLAUDE.local.md'), 'local\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  // counted by git itself (GIT_TRACE), not by the code under test
  const trace = path.join(tmp(), 'trace.log');
  const before = process.env.GIT_TRACE;
  process.env.GIT_TRACE = trace;
  try { P.syncPortability(home, proj, { provider: 'codex' }); }
  finally { if (before === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = before; }
  const asked = read(trace).split('\n').filter((l) => /check-ignore/.test(l)).length;
  assert.ok(asked >= 1 && asked <= 6, asked + ' check-ignore calls in one unchanged sync (31 notes, 20 project skills)');
  assert.deepStrictEqual(notesSeen(proj), []);
});

// ---- review round 3 (2026-12-24) ----
test('git giving no answer is not a rule: a good folder is not taken out, and nothing says a .gitignore did it', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')));
  // the same sync in a child where every check-ignore call times out (the rest of git still answers)
  const code = "const cp=require('child_process');const real=cp.spawnSync;"
    + "cp.spawnSync=(c,a,o)=>(Array.isArray(a)&&a.includes('check-ignore'))?{error:new Error('ETIMEDOUT'),status:null,stdout:''}:real(c,a,o);"
    + "const P=require(process.argv[1]);const r=P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});"
    + "process.stdout.write(JSON.stringify({removed:r.removed,said:[...r.skipped,...r.degraded,...r.errors]}));";
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' }));
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the folder is still there (removed: ' + out.removed.join(' | ') + ')');
  const said = out.said.filter((x) => /claude-memory|AGENTS\.md/.test(x)).join(' | ');
  assert.match(said, /git 這次沒有回答/, said);
  assert.ok(!/claude-memory[^|]*\.gitignore 有規則把裡面的檔加回來/.test(said), 'no rule is blamed: ' + said);
  assert.deepStrictEqual(notesSeen(proj), []);
  // and with git answering again the folder is simply used
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/pref.md'));
});

test('a file of a note\'s name that somebody put in the folder is theirs: not overwritten, not deleted, and said; a copy edited in place is put back and said', () => {
  const { home, proj, auto } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  const theirs = path.join(memDir(proj), 'later.md');
  mk(theirs, 'MINE, written by hand\n');
  mk(path.join(auto, 'later.md'), 'claude note called later\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [later](later.md)\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(theirs), 'MINE, written by hand\n', 'the hand-written file is as it was');
  assert.ok(r.skipped.some((x) => x.includes('later.md') && x.includes('沒有覆寫')), r.skipped.join(' | '));
  assert.ok(!JSON.parse(read(path.join(memDir(proj), MARKNAME))).files.includes('later.md'), 'and the mark does not claim it');
  fs.rmSync(path.join(auto, 'later.md'));
  fs.writeFileSync(path.join(auto, 'MEMORY.md'), '- [pref](pref.md) — likes tabs\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(theirs), 'MINE, written by hand\n', 'still there once the note of that name is gone');
  // the board's own copy, edited in the folder while the memory did not change
  const copy = path.join(memDir(proj), 'pref.md'), was = read(copy);
  fs.appendFileSync(copy, 'something Codex added\n');
  const r2 = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(copy), was);
  assert.ok(r2.degraded.some((x) => x.includes('claude-memory') && x.includes('pref.md') && x.includes('補回')), r2.degraded.join(' | '));
});

test('a sync that dies halfway through writing the folder takes back only what the board wrote: a hand-written file of a note\'s name stays', () => {
  const { home, proj, auto } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  const theirs = path.join(memDir(proj), 'later.md');
  mk(theirs, 'MINE, written by hand\n');
  mk(path.join(auto, 'later.md'), 'claude note called later\n');
  mk(path.join(auto, 'zz-boom.md'), 'the note whose write fails\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [later](later.md)\n- [boom](zz-boom.md)\n');
  // the same sync in a child where writing that one note into the folder fails
  const code = "const fs=require('fs');const real=fs.writeFileSync;"
    + "fs.writeFileSync=(p,...a)=>{if(/claude-memory[\\\\/]zz-boom\\.md$/.test(String(p)))throw new Error('ENOSPC: made up');return real(p,...a);};"
    + "const P=require(process.argv[1]);const r=P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});"
    + "process.stdout.write(JSON.stringify({errors:r.errors}));";
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' }));
  assert.ok(out.errors.some((x) => x.includes('claude-memory') && x.includes('ENOSPC')), 'the failure is reported: ' + out.errors.join(' | '));
  assert.ok(fs.existsSync(theirs), 'the hand-written file was not taken out with the board\'s own');
  assert.strictEqual(read(theirs), 'MINE, written by hand\n');
  assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')), 'what the board wrote did come out');
});

test('a mark that lost its list, then a rule that brings the notes back in: the notes still come out, and "removed" is only said when they are', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  const markFile = path.join(memDir(proj), MARKNAME);
  const m = JSON.parse(read(markFile)); delete m.files; fs.writeFileSync(markFile, JSON.stringify(m));
  mk(path.join(proj, '.gitignore'), '*\n!*/\n!*.md\n!.gitignore\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(notesSeen(proj), [], 'git lists no note');
  assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the note is gone, as the report says: ' + r.removed.concat(r.skipped).filter((x) => x.includes('claude-memory')).join(' | '));
});

test('the ledger and the sync report say one thing about what was not carried: permissions keys, statusMessage, a command\'s allowed-tools and disable-model-invocation, statusLine, PostToolUseFailure, model for Copilot', () => {
  const { home, proj } = fixture();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: 'echo hi' },
    model: 'sonnet',
    permissions: { additionalDirectories: ['/tmp/x'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok', statusMessage: 'checking' }] }],
      PostToolUseFailure: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo failed' }] }],
    },
  }));
  mk(path.join(home, '.claude', 'commands', 'ship.md'), '---\ndescription: d\nallowed-tools: Bash(git status)\ndisable-model-invocation: true\ncontext: fork\nagent: reviewer\n---\nship it\n');
  for (const provider of ['codex', 'copilot', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider });
    const sync = [...r.degraded, ...r.skipped, ...(r.proxy || [])].join('\n');
    const ledger = A.inventory(home, proj, {}).rows.flatMap((row) => (row.providers[provider] && row.providers[provider].reasons) || []).join('\n');
    // [what it is about, the words both sides must use, words neither side may use]
    for (const [about, both, never] of [
      [/permissions\.additionalDirectories/, /看板沒有轉過去/, /additionalDirectories[^\n]*沒有對應，不帶過去/],
      [/statusMessage/, /看板轉過去時沒有帶/, /statusMessage[^\n]*對面沒有對應/],
      [/allowed-tools/, /預先核准/, /工具名無法對照|工具範圍變寬/],
      [/statusLine/, provider === 'copilot' ? /Copilot 有自己的 statusLine 設定/ : /沒有自訂狀態列指令的設定/, provider === 'copilot' ? /statusLine[^\n]*物理限制|在對面沒有對應的狀態列設定|statusLine[^\n]*沒有自訂狀態列指令的設定/ : /statusLine[^\n]*物理限制|在對面沒有對應的狀態列設定|Copilot 有自己的 statusLine 設定/],
      [/context「fork」/, /看板沒有轉成那家的寫法，轉過去在主對話跑/, /context「fork」沒有對應/],
      [/agent「reviewer」/, /看板沒有轉成那家的寫法，轉過去在主對話跑/, /agent「reviewer」沒有對應/],
      [/PostToolUseFailure|工具失敗時在看板端代行觸發/, /Codex、Gemini 沒有這個事件（Copilot 有/, /三家都沒有這個事件/],
      [/disable-model-invocation/, provider === 'codex' ? /allow_implicit_invocation: false，不會自動觸發/ : provider === 'copilot' ? /沒有帶這個欄位，可能自動觸發/ : /在這家沒有對應（物理限制），可能自動觸發/, /disable-model-invocation 不帶過去，對面可能自動觸發/],
      ...(provider === 'copilot' ? [[/Copilot[^\n]*model 設定/, /Copilot 有自己的 model 設定（設定檔的 model、--model），看板沒有寫進去/, /Copilot 沒有 model 設定檔/]] : []),
    ]) {
      for (const [side, text] of [['sync report', sync], ['ledger', ledger]]) {
        const lines = text.split('\n').filter((l) => about.test(l));
        assert.ok(lines.length, provider + ' ' + side + ': says something about ' + about);
        assert.ok(lines.some((l) => both.test(l)), provider + ' ' + side + ' ' + about + ': ' + lines.join(' | '));
        assert.ok(!never.test(text), provider + ' ' + side + ' still says ' + never);
      }
    }
  }
});

// ---- review round 4 (2026-12-24) ----
test('a repo of its own on the way (.agents cloned from somewhere): that repo\'s git would list the notes, so the folder is not used, and what was written before comes back out', () => {
  for (const outer of [true, false]) {
    const { home, proj } = fixture();
    if (outer) execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the folder way, to begin with');
    const inner = path.join(proj, '.agents');
    execFileSync('git', ['init', '-q'], { cwd: inner });
    const seen = () => gitStatus(inner).split('\n').filter((l) => /claude-memory/.test(l));
    assert.ok(seen().length, 'the inner repo lists the notes before the sync (else this test shows nothing)');
    assert.strictEqual(planOf(home, proj).ok, false, 'outer repo ' + outer + ': the ledger does not promise the folder');
    for (const provider of ['codex', 'copilot', 'codex']) {
      const r = P.syncPortability(home, proj, { provider });
      assert.deepStrictEqual(seen(), [], 'outer repo ' + outer + ', ' + provider + ': the inner repo lists no note');
      assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')));
      assert.ok(r.skipped.some((x) => x.includes('claude-memory') && x.includes('自己是一個 git repo')), r.skipped.join(' | '));
      assert.deepStrictEqual(r.errors, []);
    }
    assert.ok(read(path.join(proj, 'AGENTS.md')).includes('likes tabs'), 'the memory rides inline instead');
    const said = A.inventory(home, proj, {}).rows.filter((row) => row.kind === 'memory').flatMap((row) => row.providers.codex.reasons).join('\n');
    assert.ok(!said.includes('全文複製到專案的'), 'and the ledger does not say the notes are in the folder');
  }
});

test('git status giving no answer: a folder this sync did not touch stays, and that is said', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  const code = "const cp=require('child_process');const real=cp.execFileSync;"
    + "cp.execFileSync=(c,a,o)=>{if(Array.isArray(a)&&a.includes('status'))throw new Error('ETIMEDOUT');return real(c,a,o);};"
    + "const P=require(process.argv[1]);const r=P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});"
    + "process.stdout.write(JSON.stringify({unchanged:r.unchanged,said:[...r.skipped,...r.degraded,...r.errors,...r.removed]}));";
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' }));
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the folder is still there: ' + out.said.join(' | '));
  const said = out.said.filter((x) => x.includes('claude-memory')).join(' | ');
  assert.match(said, /git 這次沒有回答/, said);
  assert.ok(!/先移除|已經移除/.test(said), said);
  assert.ok(read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/pref.md'), 'and the index still points at it');
});

test('a copy changed in the folder is said even when the memory changed too (by what the board had written, not by the whole fingerprint)', () => {
  const { home, proj, auto } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(typeof JSON.parse(read(path.join(memDir(proj), MARKNAME))).hashes['pref.md'], 'string', 'the mark keeps what each copy was');
  const copy = path.join(memDir(proj), 'pref.md');
  fs.appendFileSync(copy, 'a line Codex added\n');
  mk(path.join(auto, 'another.md'), 'another note, the same day\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [another](another.md)\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!read(copy).includes('a line Codex added'), 'the copy is Claude\'s note again');
  assert.ok(r.degraded.some((x) => x.includes('claude-memory') && x.includes('pref.md') && x.includes('補回')), 'and it is said: ' + r.degraded.join(' | '));
  // nothing touched: nothing said, whatever changes in the memory
  fs.appendFileSync(path.join(auto, 'another.md'), 'more\n');
  const r2 = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!r2.degraded.some((x) => x.includes('補回')), r2.degraded.join(' | '));
});

test('the memory gone and the folder now behind a link: nothing is deleted through the link', (t) => {
  const { home, proj, auto } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  const real = path.join(path.dirname(proj), 'elsewhere-' + path.basename(proj));
  fs.renameSync(memDir(proj), real);
  try { fs.symlinkSync(real, memDir(proj), 'junction'); } catch (e) { t.skip('no link could be made here (' + e.code + ')'); return; }
  for (const f of fs.readdirSync(auto)) if (f !== 'MEMORY.md') fs.rmSync(path.join(auto, f), { recursive: true, force: true });
  fs.writeFileSync(path.join(auto, 'MEMORY.md'), '');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(real, 'pref.md')), 'what is behind the link is as it was');
  assert.ok(fs.existsSync(path.join(real, MARKNAME)));
  assert.ok(fs.lstatSync(memDir(proj)).isSymbolicLink(), 'and the link itself was not taken out');
  assert.ok(!r.removed.some((x) => x.includes('claude-memory')), r.removed.join(' | '));
  assert.ok(r.skipped.some((x) => x.includes('claude-memory') && x.includes('不透過連結刪檔')), r.skipped.join(' | '));
});

test('a mark whose list cannot be gone by, then a rule that brings the notes back in: the board takes its own copies (the same bytes as Claude\'s notes), never a file by its name alone', () => {
  // no list + a hand-written file of a note's name + a file that is nobody's note
  {
    const { home, proj, auto } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    const theirs = path.join(memDir(proj), 'later.md'), other = path.join(memDir(proj), 'theirs.md');
    mk(theirs, 'MINE, written by hand\n'); mk(other, 'not a note at all\n');
    mk(path.join(auto, 'later.md'), 'claude note called later\n');
    fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [later](later.md)\n');
    P.syncPortability(home, proj, { provider: 'codex' });
    const markFile = path.join(memDir(proj), MARKNAME);
    const m = JSON.parse(read(markFile)); delete m.files; fs.writeFileSync(markFile, JSON.stringify(m));
    mk(path.join(proj, '.gitignore'), '*\n!*/\n!*.md\n!.gitignore\n');
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.strictEqual(read(theirs), 'MINE, written by hand\n', 'the hand-written file is still there');
    assert.ok(fs.existsSync(other));
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the board\'s own copy is gone');
    assert.ok(!r.removed.some((x) => x.includes('claude-memory')), '"removed" is not said of a folder that is still there: ' + r.removed.join(' | '));
    assert.ok(r.skipped.some((x) => x.includes('later.md') && x.includes('看板不確定是不是你的')), r.skipped.join(' | '));
  }
  // an emptied list, a list of rubbish: the copies still come out
  for (const files of [[], [1, null, '../x.md', 'no such.md']]) {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    const markFile = path.join(memDir(proj), MARKNAME);
    const m = JSON.parse(read(markFile)); m.files = files; fs.writeFileSync(markFile, JSON.stringify(m));
    mk(path.join(proj, '.gitignore'), '*\n!*/\n!*.md\n!.gitignore\n');
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.deepStrictEqual(notesSeen(proj), [], JSON.stringify(files) + ': git lists no note');
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')), JSON.stringify(files) + ': ' + r.skipped.join(' | '));
  }
});

test('a note renamed only in its case is still in the folder after one sync, under its new name', () => {
  const { home, proj, auto } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  fs.renameSync(path.join(auto, 'pref.md'), path.join(auto, 'Pref.md'));
  fs.writeFileSync(path.join(auto, 'MEMORY.md'), read(path.join(auto, 'MEMORY.md')).split('pref.md').join('Pref.md'));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  const names = fs.readdirSync(memDir(proj));
  assert.ok(names.includes('Pref.md'), 'in the folder: ' + names.join(', '));
  assert.ok(!names.includes('pref.md'));
  assert.ok(JSON.parse(read(path.join(memDir(proj), MARKNAME))).files.includes('Pref.md'));
  assert.ok(!r.degraded.some((x) => x.includes('補回')), 'and nobody is told a copy was edited: ' + r.degraded.join(' | '));
  assert.ok(read(path.join(proj, 'AGENTS.md')).includes('.agents/claude-memory/Pref.md'));
});

// ---- review round 5 (2026-12-24) ----
test('a .git of any kind on the way down - a file (worktree, submodule), in the folder itself, in a subfolder a note goes into: not the folder way, and what was written comes back out', () => {
  // a file, there before anything is written
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.agents', '.git'), 'gitdir: /nowhere/at/all\n');
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!fs.existsSync(memDir(proj)), 'nothing is written');
    assert.ok(r.skipped.some((x) => x.includes('claude-memory') && x.includes('自己是一個 git repo')), r.skipped.join(' | '));
    assert.strictEqual(planOf(home, proj).ok, false);
  }
  // a repo made in the folder itself after the first sync
  {
    const { home, proj } = fixture();
    P.syncPortability(home, proj, { provider: 'codex' });
    execFileSync('git', ['init', '-q'], { cwd: memDir(proj) });
    assert.ok(gitStatus(memDir(proj)).includes('pref.md'), 'that repo lists the note before the sync');
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')));
    assert.ok(!/\.md/.test(gitStatus(memDir(proj))), 'and no note after it: ' + gitStatus(memDir(proj)));
  }
  // a repo in a subfolder a note goes into
  {
    const { home, proj, auto } = fixture();
    mk(path.join(auto, 'sub', 'x.md'), 'a note in a subfolder\n');
    fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [x](sub/x.md)\n');
    P.syncPortability(home, proj, { provider: 'codex' });
    const sub = path.join(memDir(proj), 'sub');
    assert.ok(fs.existsSync(path.join(sub, 'x.md')));
    execFileSync('git', ['init', '-q'], { cwd: sub });
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!fs.existsSync(path.join(sub, 'x.md')), r.skipped.join(' | '));
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')));
    assert.ok(r.skipped.some((x) => x.includes('裡面的 sub 自己是一個 git repo')), r.skipped.join(' | '));
  }
});

test('git status giving no answer right after new files were written: they come back out whole, and the folder is not listed as synced', () => {
  const { home, proj, auto } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  mk(path.join(memDir(proj), 'mine.txt'), 'not the board\'s\n');
  mk(path.join(auto, 'new.md'), 'a new note\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [new](new.md)\n');
  const code = "const cp=require('child_process');const real=cp.execFileSync;"
    + "cp.execFileSync=(c,a,o)=>{if(Array.isArray(a)&&a.includes('status'))throw new Error('ETIMEDOUT');return real(c,a,o);};"
    + "const P=require(process.argv[1]);const r=P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});"
    + "process.stdout.write(JSON.stringify({synced:r.synced,unchanged:r.unchanged,errors:r.errors}));";
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' }));
  assert.deepStrictEqual(fs.readdirSync(memDir(proj)), ['mine.txt'], 'only what was not the board\'s is left');
  assert.ok(out.errors.some((x) => x.includes('claude-memory') && x.includes('先移除')), out.errors.join(' | '));
  assert.ok(![...out.synced, ...out.unchanged].some((x) => /claude-memory$/.test(x)), 'not listed as synced: ' + out.synced.join(' | '));
  const agents = read(path.join(proj, 'AGENTS.md'));
  assert.ok(agents.includes('likes tabs a lot') && !agents.includes('.agents/claude-memory/pref.md'), 'the memory rides inline this time');
});

test('copies: a deleted one is said; a mark from before the hashes gets them on a sync that changes nothing; an emptied subfolder goes with its note', () => {
  const { home, proj, auto } = fixture();
  mk(path.join(auto, 'sub', 'x.md'), 'a note in a subfolder\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [x](sub/x.md)\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  const markFile = path.join(memDir(proj), MARKNAME);
  // a mark as the board wrote it before it kept hashes
  const old = JSON.parse(read(markFile)); delete old.hashes; fs.writeFileSync(markFile, JSON.stringify(old));
  const r0 = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(r0.unchanged.some((x) => /claude-memory$/.test(x)), 'nothing to write');
  assert.strictEqual(typeof JSON.parse(read(markFile)).hashes['pref.md'], 'string', 'and the mark has the hashes now');
  // a copy deleted, the memory changed the same day
  fs.rmSync(path.join(memDir(proj), 'pref.md'));
  mk(path.join(auto, 'another.md'), 'another\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [another](another.md)\n');
  const r1 = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')));
  assert.ok(r1.degraded.some((x) => x.includes('pref.md') && x.includes('補回')), r1.degraded.join(' | '));
  // the note leaves its subfolder: no empty folder is left to be taken for somebody's file
  fs.renameSync(path.join(auto, 'sub', 'x.md'), path.join(auto, 'x.md'));
  fs.writeFileSync(path.join(auto, 'MEMORY.md'), read(path.join(auto, 'MEMORY.md')).split('sub/x.md').join('x.md'));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'x.md')));
  assert.ok(!fs.existsSync(path.join(memDir(proj), 'sub')), 'the emptied subfolder is gone');
  for (const f of fs.readdirSync(auto)) fs.rmSync(path.join(auto, f), { recursive: true, force: true });
  const r3 = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!fs.existsSync(memDir(proj)), 'and with the memory gone the folder goes whole: ' + [...r3.skipped, ...r3.removed].filter((x) => x.includes('claude-memory')).join(' | '));
});

test('a hand-written file of a note\'s name in the folder: nothing is rewritten on the next syncs, it is still said, and one git call without an answer does not take the folder out', () => {
  const { home, proj, auto } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  mk(path.join(memDir(proj), 'later.md'), 'MINE, written by hand\n');
  mk(path.join(auto, 'later.md'), 'claude note called later\n');
  fs.appendFileSync(path.join(auto, 'MEMORY.md'), '- [later](later.md)\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  const markFile = path.join(memDir(proj), MARKNAME), was = read(markFile);
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(r.unchanged.some((x) => /claude-memory$/.test(x)), 'unchanged: ' + r.synced.join(' | '));
  assert.strictEqual(read(markFile), was, 'the mark was not rewritten');
  assert.ok(r.skipped.some((x) => x.includes('later.md') && x.includes('沒有覆寫')), 'still said: ' + r.skipped.join(' | '));
  const code = "const cp=require('child_process');const real=cp.execFileSync;"
    + "cp.execFileSync=(c,a,o)=>{if(Array.isArray(a)&&a.includes('status'))throw new Error('ETIMEDOUT');return real(c,a,o);};"
    + "const P=require(process.argv[1]);P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});";
  execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the folder is still there');
  assert.strictEqual(read(path.join(memDir(proj), 'later.md')), 'MINE, written by hand\n');
});

test('a mark left by a sync that died before its last step (every copy in, no fingerprint yet), then git status with no answer: nothing was written this time, so the folder stays', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  const markFile = path.join(memDir(proj), MARKNAME);
  const m = JSON.parse(read(markFile)); m.fingerprint = ''; m.hashes = {}; fs.writeFileSync(markFile, JSON.stringify(m));
  const code = "const cp=require('child_process');const real=cp.execFileSync;"
    + "cp.execFileSync=(c,a,o)=>{if(Array.isArray(a)&&a.includes('status'))throw new Error('ETIMEDOUT');return real(c,a,o);};"
    + "const P=require(process.argv[1]);const r=P.syncPortability(process.argv[2],process.argv[3],{provider:'codex'});"
    + "process.stdout.write(JSON.stringify({said:[...r.degraded,...r.errors]}));";
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code, require.resolve('../lib/portability'), home, proj], { encoding: 'utf8' }));
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the folder is still there: ' + out.said.join(' | '));
  assert.ok(JSON.parse(read(markFile)).fingerprint, 'and the mark is whole again');
  assert.ok(out.said.some((x) => x.includes('claude-memory') && x.includes('git 這次沒有回答')), out.said.join(' | '));
});

test('copies taken back because git would see them: one that had been edited is said, not dropped without a word', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  fs.appendFileSync(path.join(memDir(proj), 'pref.md'), 'a line Codex added\n');
  mk(path.join(proj, '.gitignore'), '*\n!*/\n!*.md\n!.gitignore\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(notesSeen(proj), []);
  assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')));
  assert.ok(r.degraded.some((x) => x.includes('pref.md') && x.includes('被改過') && x.includes('沒有保留')), r.degraded.join(' | '));
});

test('a project MCP rejected in Claude, a local-scope MCP: the ledger and the sync report say one thing, per provider', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { okproj: { command: 'node', args: ['p.js'] }, denied: { command: 'node', args: ['d.js'] } } }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['denied'] }));
  mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [proj]: { mcpServers: { localsrv: { command: 'node', args: ['l.js'] } } } } }));
  const inv = A.inventory(home, proj, {});
  const rowOf = (name) => inv.rows.find((row) => row.kind === 'mcp' && row.name === name);
  for (const provider of ['codex', 'copilot', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider });
    const sync = [...r.degraded, ...r.skipped].filter((x) => x.includes('denied')).join('\n');
    const st = rowOf('denied').providers[provider];
    if (provider === 'copilot') {
      assert.match(sync, /看板沒有替你在 Copilot 停用，Copilot 可能照樣載入/);
      assert.ok(st.reasons.some((x) => /看板沒有替你在 Copilot 停用，Copilot 可能照樣載入/.test(x)), st.reasons.join(' | '));
    } else {
      assert.match(sync, /你拒絕過），不轉過去復活/, provider);
      assert.notStrictEqual(st.status, 'converted', provider + ': the row does not say it was carried');
      assert.ok(st.reasons.some((x) => /你拒絕過），不轉過去復活/.test(x)), provider + ': ' + st.reasons.join(' | '));
      assert.strictEqual(st.level, 'na', provider + ': nothing to bring, nothing lost');
    }
    assert.strictEqual(rowOf('okproj').providers[provider].reasons.some((x) => /拒絕過/.test(x)), false);
  }
  // the local-scope one, for Copilot: not "there is no other project file" (there is .github/mcp.json - a shared one)
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  const both = [[...r.degraded, ...r.skipped].filter((x) => x.includes('localsrv')).join('\n'), rowOf('localsrv').providers.copilot.reasons.join('\n')];
  for (const text of both) {
    assert.match(text, /\.mcp\.json／\.github\/mcp\.json 都是會進 git 的共用檔/);
    assert.ok(!/專案層也沒有別的 Copilot MCP 檔/.test(text), text);
  }
});

test('the rejected project MCPs, in plain words: nothing on the Copilot page says "the same, nothing to do" (Copilot reads .mcp.json itself)', () => {
  const Plain = require('../lib/assetplain');
  const { home, proj } = fixture();
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { okproj: { command: 'node', args: ['p.js'] }, denied: { command: 'node', args: ['d.js'] } } }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['denied'] }));
  const inv = A.inventory(home, proj, {});
  const plain = Plain.build(inv.rows);
  const about = (p) => plain.groups[p].filter((g) => g.items.some(([i]) => inv.rows[i].name === 'denied' || inv.rows[i].name === 'disabledMcpjsonServers'));
  const cards = about('copilot');
  assert.ok(cards.length, 'the rejection is on the Copilot page');
  for (const g of cards) {
    assert.ok(!/效果是一樣/.test(g.effect) && !/^不用處理/.test(g.action), g.id + ': ' + g.effect + ' / ' + g.action);
    assert.strictEqual(g.todo, true, g.id + ' is something to do');
  }
  const setting = inv.rows.find((row) => row.kind === 'settings' && row.name === 'disabledMcpjsonServers');
  assert.ok(setting.providers.copilot.reasons.every((x) => /看板沒有替你在 Copilot 停用/.test(x)), setting.providers.copilot.reasons.join(' | '));
  assert.strictEqual(setting.providers.copilot.status, 'degraded');
  // Codex and Gemini: left out, so the same - and neither card speaks for "all three"
  for (const p of ['codex', 'gemini']) {
    assert.ok(about(p).some((g) => g.id === 'mcp-rejected'), p);
    for (const g of about(p)) assert.ok(!/三家/.test(g.effect) && !/Copilot/.test(g.effect), p + ' ' + g.id + ': ' + g.effect);
  }
  // an empty list rejects nothing: no chore on the Copilot page
  const e = fixture();
  mk(path.join(e.proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: [] }));
  const row = A.inventory(e.home, e.proj, {}).rows.find((x) => x.kind === 'settings' && x.name === 'disabledMcpjsonServers');
  assert.ok(!row.providers.copilot.reasons.some((x) => /替你在 Copilot 停用/.test(x)), row.providers.copilot.reasons.join(' | '));
  assert.ok(row.providers.copilot.reasons.every((x) => /這一層沒有拒絕到這個專案的 MCP/.test(x)), row.providers.copilot.reasons.join(' | '));
});

test('a sync for Gemini alone writes nothing into the memory folder but still looks at it: notes git now lists come out, a good folder stays', () => {
  // a rule that brings the notes back in
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')) && !notesSeen(proj).length);
    const quiet = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')) && fs.existsSync(path.join(memDir(proj), MARKNAME)), 'a good folder is left alone');
    assert.ok(![...quiet.skipped, ...quiet.degraded, ...quiet.removed].some((x) => x.includes('claude-memory')), 'and nothing is said about it');
    mk(path.join(proj, '.gitignore'), 'node_modules/\n!.agents/**\n');
    assert.ok(notesSeen(proj).length, 'the rule makes git list the notes');
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(notesSeen(proj), [], 'git lists no note after the Gemini sync');
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')));
    assert.ok(r.skipped.some((x) => x.includes('claude-memory') && /之前同步寫在這裡的筆記收回/.test(x) && /下次同步 Codex 或 Copilot/.test(x)), r.skipped.join(' | '));
    const again = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(![...again.skipped, ...again.degraded].some((x) => x.includes('claude-memory')), 'said once, not on every sync');
  }
  // a repo of its own inside the folder
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'copilot' });
    execFileSync('git', ['init', '-q'], { cwd: memDir(proj) });
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!fs.existsSync(path.join(memDir(proj), 'pref.md')), 'the inner repo no longer has the notes to list');
    assert.ok(r.skipped.some((x) => /自己是一個 git repo/.test(x) && /筆記收回/.test(x)), r.skipped.join(' | '));
  }
});

test('a mark that cannot be read and a rule that brings the files back in: the board does not touch the folder, and says git can see what is in it', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  P.syncPortability(home, proj, { provider: 'codex' });
  fs.writeFileSync(path.join(memDir(proj), MARKNAME), 'not json');
  const clean = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!clean.degraded.some((x) => /git 看得到這個資料夾裡的檔/.test(x)), 'not said while git cannot see them');
  mk(path.join(proj, '.gitignore'), 'node_modules/\n!.agents/**\n');
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'not the board\'s to delete');
  assert.ok(r.degraded.some((x) => x.includes('claude-memory') && /git 看得到這個資料夾裡的檔/.test(x) && /請自己處理/.test(x)), [...r.degraded, ...r.skipped].join(' | '));
});

test('.worktreeinclude, in plain words: what was looked for and not found, not a verdict that the other CLIs never read it', () => {
  const Plain = require('../lib/assetplain');
  const { home, proj } = fixture();
  mk(path.join(proj, '.worktreeinclude'), '.env\n');
  const inv = A.inventory(home, proj, {});
  const plain = Plain.build(inv.rows);
  const i = inv.rows.findIndex((row) => row.kind === 'worktreeinclude');
  assert.ok(i >= 0);
  for (const p of ['codex', 'gemini', 'copilot']) {
    const g = plain.groups[p].find((x) => x.items.some(([n]) => n === i));
    assert.ok(g, p);
    assert.ok(!/不會讀它/.test(g.effect + g.action), p + ': ' + g.effect);
    assert.match(g.effect + g.action, /程式碼裡查不到讀這個檔的地方/, p);
  }
});

test('the rejected list, layer by layer and in every shape: the Copilot page never says "the same", and asks for something only when a rejected name is in this project\'s .mcp.json', () => {
  const Plain = require('../lib/assetplain');
  const two = { mcpServers: { okproj: { command: 'node', args: ['p.js'] }, denied: { command: 'node', args: ['d.js'] } } };
  // [what, .mcp.json or null, personal, project, local, is a rejected server of this project there]
  const shapes = [
    ['empty list, local', two, undefined, undefined, [], false],
    ['not strings, local', two, undefined, undefined, [1, null, {}], false],
    ['a string, not a list', two, undefined, undefined, 'denied', false],
    ['a name that is not in .mcp.json', two, undefined, undefined, ['elsewhere'], false],
    ['no .mcp.json at all', null, undefined, undefined, ['x'], false],
    ['an empty .mcp.json', { mcpServers: {} }, undefined, undefined, ['denied'], false],
    ['empty local, the real one personal', two, ['denied'], undefined, [], true],
    ['not strings in project, the real one local', two, undefined, [7], ['denied'], true],
    ['another project\'s name personal, the real one local', two, ['elsewhere'], undefined, ['denied'], true],
  ];
  for (const [what, mcp, personal, project, local, real] of shapes) {
    const { home, proj } = fixture();
    if (mcp) mk(path.join(proj, '.mcp.json'), JSON.stringify(mcp));
    if (personal !== undefined) mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: personal }));
    if (project !== undefined) mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: project }));
    if (local !== undefined) mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: local }));
    const inv = A.inventory(home, proj, {});
    const plain = Plain.build(inv.rows);
    // the cards the list's own rows sit on, and every card about a rejection (a server that is not rejected sits on
    // other cards - "trust the folder first" - which are none of this test's business)
    const mine = (g) => /^mcp-rejected/.test(g.id) || g.items.some(([i]) => inv.rows[i].kind === 'settings' && inv.rows[i].name === 'disabledMcpjsonServers');
    const cards = plain.groups.copilot.filter(mine);
    assert.ok(cards.length, what + ': the list is on the Copilot page');
    for (const g of cards) assert.ok(g.id === 'mcp-rejected-none' || g.id === 'mcp-rejected-copilot', what + ': on the Copilot page the list sits on ' + g.id);
    assert.ok(!cards.some((g) => g.id === 'mcp-rejected'), what + ': the Codex/Gemini card is not on the Copilot page');
    for (const g of cards) {
      assert.ok(!/效果是一樣/.test(g.effect), what + ' ' + g.id + ': ' + g.effect);
      // a card that says "nothing to do" speaks of its own layer only, never "nothing in this project is rejected"
      if (!g.todo) assert.ok(g.id === 'mcp-rejected-none' && /這一層/.test(g.effect) && !/這個專案沒有/.test(g.effect), what + ' ' + g.id + ': ' + g.effect);
    }
    assert.strictEqual(cards.some((g) => g.todo), real, what + ': something to do on the Copilot page only when a rejected server is this project\'s');
    if (real) {
      const chore = cards.find((g) => g.todo);
      assert.ok(chore.items.some(([i]) => inv.rows[i].kind === 'mcp') && chore.items.some(([i]) => inv.rows[i].kind === 'settings'), what + ': the server and the layer that rejects it sit on one card');
      assert.match(chore.effect, /看板不會去查你在 Copilot 停用了沒/);
      const r = P.syncPortability(home, proj, { provider: 'copilot' });
      assert.ok(r.degraded.some((x) => /「denied」→ Copilot/.test(x) && /可能照樣載入/.test(x)), what + ': the sync report says it too');
    } else {
      const r = P.syncPortability(home, proj, { provider: 'copilot' });
      assert.ok(![...r.degraded, ...r.skipped].some((x) => /可能照樣載入/.test(x)), what + ': and the sync report asks for nothing either');
    }
    // a layer that rejects nothing of this project says so on every page, in the same words
    const rows = inv.rows.filter((row) => row.kind === 'settings' && row.name === 'disabledMcpjsonServers');
    for (const row of rows) {
      const none = /這一層沒有拒絕到這個專案的 MCP/.test(row.providers.copilot.reasons.join(' '));
      for (const p of ['codex', 'gemini']) assert.strictEqual(/這一層沒有拒絕到這個專案的 MCP/.test(row.providers[p].reasons.join(' ')), none, what + ' ' + row.scope + ' ' + p);
    }
  }
});

test('the rejected list with no project selected, and with a .mcp.json that cannot be read: said for what it is, not "the name is not in it"', () => {
  const Plain = require('../lib/assetplain');
  const cardOf = (inv, p) => Plain.build(inv.rows).groups[p].find((g) => g.items.some(([i]) => inv.rows[i].kind === 'settings' && inv.rows[i].name === 'disabledMcpjsonServers'));
  {
    const { home } = fixture();
    mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ disabledMcpjsonServers: ['denied'] }));
    const inv = A.inventory(home, '', {});
    for (const p of ['codex', 'copilot', 'gemini']) {
      const g = cardOf(inv, p);
      assert.strictEqual(g.id, 'mcp-rejected-noproject', p);
      assert.ok(!/這個專案的 \.mcp\.json 裡/.test(g.effect + inv.rows.find((r) => r.name === 'disabledMcpjsonServers').providers[p].reasons.join(' ')), p + ': there is no project to speak of');
      assert.strictEqual(g.todo, false);
    }
  }
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), '{ not json');
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['denied'] }));
    const inv = A.inventory(home, proj, {});
    for (const p of ['codex', 'copilot', 'gemini']) {
      const g = cardOf(inv, p);
      assert.strictEqual(g.id, 'mcp-rejected-unreadable', p);
      assert.match(g.action, /把 \.mcp\.json 修好/);
    }
    const r = P.syncPortability(home, proj, { provider: 'copilot' });
    assert.ok([...r.skipped, ...r.degraded].some((x) => /\.mcp\.json）：檔案讀不懂，專案 MCP 這次不轉/.test(x)), 'the sync report says the same of the file');
  }
});

test('a project that becomes a repo after the folder was written: a Gemini-only sync puts the exclude rule in (the folder itself is not touched)', () => {
  const { home, proj } = fixture();
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'written while the project was no repo');
  execFileSync('git', ['init', '-q'], { cwd: proj });
  assert.ok(notesSeen(proj).length, 'git init makes the notes show');
  const before = fs.readdirSync(memDir(proj)).sort().map((n) => n + ':' + fs.statSync(path.join(memDir(proj), n)).mtimeMs);
  const r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.deepStrictEqual(notesSeen(proj), [], 'after one Gemini-only sync git lists no note');
  assert.ok(!execFileSync('git', ['add', '-A', '-n'], { cwd: proj, encoding: 'utf8' }).includes('claude-memory'), 'and git add -A would not take them');
  assert.deepStrictEqual(fs.readdirSync(memDir(proj)).sort().map((n) => n + ':' + fs.statSync(path.join(memDir(proj), n)).mtimeMs), before, 'the folder is as it was');
  assert.ok(![...r.skipped, ...r.degraded, ...r.removed].some((x) => x.includes('claude-memory')), 'nothing to say: ' + [...r.skipped, ...r.degraded].filter((x) => x.includes('claude-memory')).join(' | '));
});

test('a Gemini-only sync that leaves the folder where git lists it says so: the memory gone, a mark that cannot be read', () => {
  const rule = 'node_modules/\n!.agents/**\n';
  // every Claude note deleted, then a rule that brings the folder back in
  {
    const { home, proj, auto } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    fs.rmSync(auto, { recursive: true, force: true });
    mk(path.join(proj, '.gitignore'), rule);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(notesSeen(proj).length && fs.existsSync(path.join(memDir(proj), 'pref.md')), 'this sync does not sweep the folder');
    assert.ok(r.degraded.some((x) => x.includes('claude-memory') && /git 看得到這個資料夾裡的檔；只同步 Gemini 的這一次看板沒有動它/.test(x)), [...r.degraded, ...r.skipped].join(' | '));
  }
  // a mark that cannot be read
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'codex' });
    fs.writeFileSync(path.join(memDir(proj), MARKNAME), 'not json');
    const quiet = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!quiet.degraded.some((x) => /git 看得到這個資料夾裡的檔/.test(x)), 'not said while git cannot see them');
    mk(path.join(proj, '.gitignore'), rule);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(fs.existsSync(path.join(memDir(proj), 'pref.md')), 'not the board\'s to delete');
    assert.ok(r.degraded.some((x) => /git 看得到這個資料夾裡的檔；只同步 Gemini/.test(x) && /標記檔讀不懂/.test(x)), [...r.degraded, ...r.skipped].join(' | '));
  }
});

test('.mcp.json files above the project folder (Claude reads them too - measured): named for what they are in the ledger and in the sync report, a rejection of one counts', () => {
  const Plain = require('../lib/assetplain');
  // root (not a repo) / .mcp.json ; root/repo (a repo) / .mcp.json ; root/repo/packages/app = the project
  const { home, proj: root } = fixture();
  const repo = path.join(root, 'repo'), app = path.join(repo, 'packages', 'app');
  const srv = (tag) => ({ command: 'node', args: [tag + '.js'] });
  mk(path.join(app, 'CLAUDE.md'), '# app\n');
  mk(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { outer: srv('o'), outerDenied: srv('od') } }));
  mk(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { denied: srv('d'), up: srv('u'), shadow: srv('far') } }));
  mk(path.join(app, '.mcp.json'), JSON.stringify({ mcpServers: { shadow: srv('near') } }));
  mk(path.join(app, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['denied', 'outerDenied'] }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const above = P.mcpAbove(app, ['shadow']);
  const inRepo = above.find((a) => samePathT(a.file, path.join(repo, '.mcp.json'))), out = above.find((a) => samePathT(a.file, path.join(root, '.mcp.json')));
  assert.ok(inRepo && out, 'both files above are found: ' + above.map((a) => a.file).join(' | '));
  assert.deepStrictEqual([inRepo.names.slice().sort(), inRepo.inRepo, out.names.slice().sort(), out.inRepo], [['denied', 'up'], true, ['outer', 'outerDenied'], false], 'the nearer file wins a name; which one Copilot reads up to');
  const inv = A.inventory(home, app, {});
  const row = (n) => inv.rows.find((r) => r.kind === 'mcp' && r.name === n && r.scope === '上層資料夾');
  for (const n of ['denied', 'up', 'outer', 'outerDenied']) assert.ok(row(n), n + ' has a row');
  assert.ok(!inv.rows.some((r) => r.kind === 'mcp' && r.name === 'shadow' && r.scope === '上層資料夾'), 'the shadowed one has no row of its own');
  for (const p of ['codex', 'gemini']) {
    assert.strictEqual(row('up').providers[p].status, 'blocked', p);
    assert.match(row('up').providers[p].reasons.join(' '), /定義在上層資料夾的 \.mcp\.json（Claude 在這個專案也會讀它），看板只轉專案資料夾自己的/, p);
  }
  assert.strictEqual(row('up').providers.copilot.status, 'converted', 'Copilot reads up to the repo\'s root itself');
  assert.strictEqual(row('outer').providers.copilot.status, 'blocked', 'but not above it');
  assert.match(row('denied').providers.copilot.reasons.join(' '), /看板沒有替你在 Copilot 停用，Copilot 可能照樣載入/);
  for (const p of ['codex', 'gemini', 'copilot']) assert.match(row('outerDenied').providers[p].reasons.join(' '), /你拒絕過），不轉過去復活/, p);
  assert.ok(!/照樣載入/.test(row('outerDenied').providers.copilot.reasons.join(' ')), 'nothing to do in Copilot for a server it does not read');
  const plain = Plain.build(inv.rows);
  const setting = inv.rows.findIndex((r) => r.kind === 'settings' && r.name === 'disabledMcpjsonServers');
  const card = plain.groups.copilot.find((g) => g.items.some(([i]) => i === setting));
  assert.strictEqual(card.id, 'mcp-rejected-copilot', 'the list rejects a server Copilot reads: something to do, not "this layer rejects nothing"');
  const words = inv.rows[setting].providers.copilot.reasons.join(' ');
  assert.ok(/MCP：denied）/.test(words) && !/outerDenied/.test(words), words);
  assert.ok(plain.groups.codex.some((g) => g.id === 'mcp-above' && g.level === 'lost' && g.items.some(([i]) => inv.rows[i].name === 'up')), 'on the Codex page: not carried, with what to do');
  // the sync report: the same
  const c = P.syncPortability(home, app, { provider: 'copilot' });
  const cs = [...c.degraded, ...c.skipped].join('\n');
  assert.match(cs, /MCP 上層「denied」→ Copilot：.*可能照樣載入/);
  assert.match(cs, /「up」→ Copilot：Copilot 自己會從工作資料夾往上讀到 repo 根目錄的 \.mcp\.json（不用轉）/);
  assert.match(cs, /「outer」→ Copilot：定義在上層資料夾的 \.mcp\.json/);
  assert.ok(!/MCP 上層「outerDenied」→ Copilot/.test(cs), cs);
  const x = P.syncPortability(home, app, { provider: 'codex' });
  assert.match([...x.degraded, ...x.skipped].join('\n'), /「up」→ Codex：定義在上層資料夾的 \.mcp\.json（Claude 在這個專案也會讀它），看板只轉專案資料夾自己的/);
  let toml = ''; try { toml = read(path.join(app, '.codex', 'config.toml')); } catch (e) {}
  assert.ok(/shadow/.test(toml) && !/mcp_servers\.up\b/.test(toml) && !/mcp_servers\.outer\b/.test(toml), 'and it is true: only the project folder\'s own is converted');
  // rejected only where nobody reads: no chore, and not "this layer rejects nothing" either
  mk(path.join(app, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['outerDenied'] }));
  const inv2 = A.inventory(home, app, {});
  const s2 = inv2.rows.find((r) => r.kind === 'settings' && r.name === 'disabledMcpjsonServers');
  assert.ok(!/照樣載入|這一層沒有拒絕到/.test(s2.providers.copilot.reasons.join(' ')), s2.providers.copilot.reasons.join(' | '));
  // a file above that cannot be read
  fs.writeFileSync(path.join(repo, '.mcp.json'), '{ not json');
  const inv3 = A.inventory(home, app, {});
  assert.ok(inv3.rows.some((r) => r.kind === 'mcp' && r.scope === '上層資料夾' && /上層資料夾的 \.mcp\.json 讀不懂/.test(r.providers.codex.reasons.join(' '))));
  const y = P.syncPortability(home, app, { provider: 'gemini' });
  assert.ok(y.degraded.some((d) => /MCP 上層（.*\.mcp\.json）：上層資料夾的 \.mcp\.json 讀不懂/.test(d)), y.degraded.join(' | '));
});

test('a .mcp.json whose mcpServers is a list, or that is a list itself: unreadable, not "the name is not in it"', () => {
  const Plain = require('../lib/assetplain');
  for (const body of ['{"mcpServers":["denied"]}', '[]']) {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), body);
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['denied'] }));
    const inv = A.inventory(home, proj, {});
    const i = inv.rows.findIndex((r) => r.kind === 'settings' && r.name === 'disabledMcpjsonServers');
    for (const p of ['codex', 'copilot', 'gemini']) assert.strictEqual(Plain.build(inv.rows).groups[p].find((g) => g.items.some(([n]) => n === i)).id, 'mcp-rejected-unreadable', body + ' ' + p);
  }
});

test('a project that becomes a repo after the board wrote into it: every later sync, for whichever provider, puts the rules in for what it had written - config files with keys, the other provider\'s mirror', () => {
  const secret = 'FAKESECRET-not-a-real-key';
  const products = ['.codex/config.toml', '.gemini/.env', '.gemini/settings.json', 'AGENTS.md', 'GEMINI.md', '.agents/claude-memory'];
  const listed = (proj) => gitStatus(proj).split('\n').filter((l) => products.some((x) => l.slice(3).replace(/"/g, '').startsWith(x)));
  const setup = () => {
    const { home, proj } = fixture();
    mk(path.join(proj, 'CLAUDE.local.md'), 'LOCALSECRET my own machine notes\n');
    mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [proj]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'], env: { MY_TOKEN: secret } } } } } }));
    P.syncPortability(home, proj, { provider: 'codex' });
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(read(path.join(proj, '.codex', 'config.toml')).includes(secret) && read(path.join(proj, 'GEMINI.md')).includes('likes tabs a lot'), 'the products hold what must not be committed');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(listed(proj).length >= 5, 'git init makes them show: ' + listed(proj).join(' | '));
    return { home, proj };
  };
  for (const only of ['gemini', 'codex', 'copilot']) {
    const { home, proj } = setup();
    const r = P.syncPortability(home, proj, { provider: only });
    assert.deepStrictEqual(listed(proj), [], only + ': after one sync git lists none of the board\'s products');
    assert.ok(!/claude-memory|config\.toml|\.gemini|AGENTS\.md|GEMINI\.md/.test(execFileSync('git', ['add', '-A', '-n'], { cwd: proj, encoding: 'utf8' })), only + ': git add -A would take none of them');
    assert.ok(r.degraded.some((x) => x.includes(path.join('.codex', 'config.toml')) && /已補寫進 \.git\/info\/exclude/.test(x)), only + ': and it is said: ' + r.degraded.filter((x) => /exclude/.test(x)).join(' | '));
    const ex = read(path.join(proj, '.git', 'info', 'exclude'));
    const again = P.syncPortability(home, proj, { provider: only });
    assert.ok(!again.degraded.some((x) => /已補寫進 \.git\/info\/exclude/.test(x)), only + ': said once');
    assert.strictEqual(read(path.join(proj, '.git', 'info', 'exclude')), ex, only + ': and the rules are not written twice');
  }
  // a record from before there was a list (an older board wrote the files): the mirror is known by its mark; a
  // config file with nothing in it but what the board owns there is the board's file all the same (round 9) - one
  // with something of the user's in it cannot be told from the user's own, so it is not excluded, and that is said
  for (const theirs of [false, true]) {
    const { home, proj } = setup();
    const mf = P.statePaths(home).manifestFile;
    const man = JSON.parse(read(mf)); assert.ok(man.private && Object.keys(man.private).length, 'the record is kept in the manifest');
    delete man.private; fs.writeFileSync(mf, JSON.stringify(man));
    const toml = path.join(proj, '.codex', 'config.toml');
    if (theirs) fs.writeFileSync(toml, 'model = "their-own-choice"\n\n' + read(toml));
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!gitStatus(proj).split('\n').some((l) => /AGENTS\.md/.test(l)), 'the other provider\'s mirror is out of git\'s sight');
    const sees = gitStatus(proj).split('\n').some((l) => /\.codex\/config\.toml/.test(l));
    if (theirs) {
      assert.ok(r.degraded.some((x) => x.includes(path.join('.codex', 'config.toml')) && /git 看得到這個檔（還沒被追蹤）/.test(x) && /可能含金鑰/.test(x) && /沒有替你排除/.test(x)), r.degraded.filter((x) => /config\.toml/.test(x)).join(' | '));
      assert.ok(sees, 'and it is as said: not excluded');
    } else {
      assert.ok(!sees, 'nothing in it but what the board wrote: out of git\'s sight');
      assert.ok(r.degraded.some((x) => x.includes(path.join('.codex', 'config.toml')) && /已補寫進 \.git\/info\/exclude/.test(x)), r.degraded.filter((x) => /config\.toml/.test(x)).join(' | '));
      assert.ok(!gitStatus(proj).split('\n').some((l) => /\.gemini\/(\.env|settings\.json)/.test(l)), 'the same for Gemini\'s two');
    }
  }
  // a mirror somebody has since made their own is theirs to commit
  {
    const { home, proj } = setup();
    fs.writeFileSync(path.join(proj, 'AGENTS.md'), '# our team\'s own instructions\n');
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(gitStatus(proj).split('\n').some((l) => /AGENTS\.md/.test(l)), 'not excluded');
    assert.ok(!r.degraded.some((x) => x.includes('AGENTS.md') && /已補寫/.test(x)));
  }
  // a .gitignore rule that brings the mirror back in: the rule cannot hold - said on every sync, with the way out,
  // and the way out works
  {
    const { home, proj } = setup();
    mk(path.join(proj, '.gitignore'), '!GEMINI.md\n');
    for (let i = 0; i < 2; i++) {
      const r = P.syncPortability(home, proj, { provider: 'codex' });
      assert.ok(r.degraded.some((x) => x.includes('GEMINI.md') && /git 看得到它；對 Gemini 同步一次，看板會改成不把私人內容寫進這個檔/.test(x)), 'sync ' + i + ': ' + r.degraded.filter((x) => x.includes('GEMINI.md')).join(' | '));
    }
    assert.ok(read(path.join(proj, 'GEMINI.md')).includes('likes tabs a lot'), 'until then the note is in it');
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!read(path.join(proj, 'GEMINI.md')).includes('likes tabs a lot') && !read(path.join(proj, 'GEMINI.md')).includes('LOCALSECRET'), 'after the Gemini sync the private part is out of the file git sees');
    const after = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!after.degraded.some((x) => x.includes('GEMINI.md') && /對 Gemini 同步一次/.test(x)), 'and then it is no longer said: ' + after.degraded.filter((x) => x.includes('GEMINI.md')).join(' | '));
  }
  // one the user has put into git: said once, then left to them
  {
    const { home, proj } = setup();
    execFileSync('git', ['add', '-f', 'GEMINI.md'], { cwd: proj });
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(r.degraded.some((x) => x.includes('GEMINI.md') && /沒辦法排除在 git 之外/.test(x) && /看板不再提醒/.test(x)), r.degraded.filter((x) => x.includes('GEMINI.md')).join(' | '));
    const again = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!again.degraded.some((x) => x.includes('GEMINI.md') && /沒辦法排除在 git 之外（已被 git 追蹤/.test(x)), 'not on every sync');
  }
});

// ---- review round 9: the board knew its own products by the string of their path ----
const R9_SECRET = 'FAKESECRET-not-a-real-key';
const R9_PRODUCTS = ['.codex/config.toml', '.gemini/.env', '.gemini/settings.json', 'AGENTS.md', 'GEMINI.md', '.agents/claude-memory'];
const r9Listed = (proj) => gitStatus(proj).split('\n').filter((l) => R9_PRODUCTS.some((x) => l.slice(3).replace(/"/g, '').startsWith(x)));
// a project that is not a repo yet, with what must not be committed in what the board wrote for Codex and Gemini
const r9Written = () => {
  const { home, proj } = fixture();
  mk(path.join(proj, 'CLAUDE.local.md'), 'LOCALSECRET my own machine notes\n');
  mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [proj]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'], env: { MY_TOKEN: R9_SECRET } } } } } }));
  P.syncPortability(home, proj, { provider: 'codex' });
  P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(read(path.join(proj, '.codex', 'config.toml')).includes(R9_SECRET) && read(path.join(proj, '.gemini', '.env')).includes(R9_SECRET) && read(path.join(proj, 'GEMINI.md')).includes('likes tabs a lot'), 'the products hold what must not be committed');
  return { home, proj };
};

test('one folder under two spellings of its path (C:\\ and c:\\): the records are found, the rules go in after a git init, and nothing the board wrote is taken for hand-written', (t) => {
  const flip = (x) => (x.toUpperCase() !== x ? x.toUpperCase() : x.toLowerCase());
  {
    const probe = tmp();
    if (flip(probe) === probe || !fs.existsSync(flip(probe))) return t.skip('this filesystem tells the two spellings apart');
  }
  for (const only of ['gemini', 'codex', 'copilot']) {
    const { home, proj } = r9Written();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(r9Listed(proj).length >= 5, 'git init makes them show');
    const alt = flip(proj);
    const r = P.syncPortability(home, alt, { provider: only });
    assert.deepStrictEqual(r9Listed(proj), [], only + ': handed the other spelling, one sync still takes every product out of git\'s sight');
    assert.ok(r.degraded.some((x) => /已補寫進 \.git\/info\/exclude/.test(x)), only + ': and says so');
    assert.ok(read(path.join(proj, '.codex', 'config.toml')).includes(R9_SECRET), only + ': the local MCP is still Claude\'s (its entry in ~/.claude.json is found by the folder), so what was written for it stays');
    const man = JSON.parse(read(P.statePaths(home).manifestFile));
    for (const k of ['outputs', 'mcp', 'private', 'dirs']) {
      const keys = Object.keys(man[k] || {}).map((x) => x.toLowerCase());
      assert.strictEqual(new Set(keys).size, keys.length, only + ': ' + k + ' keeps one record per file, not one per spelling');
    }
    const ex = read(path.join(proj, '.git', 'info', 'exclude'));
    const back = P.syncPortability(home, proj, { provider: only });
    assert.ok(![...back.skipped, ...back.degraded].some((x) => /是手寫的/.test(x)), only + ': back under the first spelling nothing of the board\'s is called hand-written: ' + [...back.skipped, ...back.degraded].filter((x) => /是手寫的/.test(x)).join(' | '));
    assert.deepStrictEqual(r9Listed(proj), [], only + ': still out of sight');
    assert.strictEqual(read(path.join(proj, '.git', 'info', 'exclude')), ex, only + ': and no rule is written twice');
  }
  // the manifest itself: a record under this spelling stands, the other spelling's fills in what is not there
  const proj = tmp(), alt = flip(proj);
  const m = P.respellManifest({ at: 'x', outputs: { [path.join(alt, 'a')]: 1, [path.join(proj, 'a')]: 2, [path.join(alt, 'b')]: 3, 'not a path': 4 }, conflicts: [path.join(alt, 'a'), path.join(proj, 'a')] }, proj);
  assert.deepStrictEqual(m, { at: 'x', outputs: { [path.join(proj, 'a')]: 2, 'not a path': 4, [path.join(proj, 'b')]: 3 }, conflicts: [path.join(proj, 'a')] });
  assert.strictEqual(P.insideFolder(alt, path.join(proj, 'x', 'y')), true);
  assert.strictEqual(P.insideFolder(proj, proj + '-other'), false, 'a folder whose name only starts the same is another folder');
});

// path.relative as it is on a Mac: letters told apart, on a disk that does not
const flipCase = (x) => (x.toUpperCase() !== x ? x.toUpperCase() : x.toLowerCase());
const asOnMac = (fn) => {
  const was = path.relative;
  path.relative = (a, b) => {
    const x = path.resolve(a).split(path.sep), y = path.resolve(b).split(path.sep); let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return i ? [...x.slice(i).filter(Boolean).map(() => '..'), ...y.slice(i)].join(path.sep) : y.join(path.sep);
  };
  try { return fn(); } finally { path.relative = was; }
};
const tellsApart = () => { const probe = tmp(); return flipCase(probe) === probe || !fs.existsSync(flipCase(probe)); };

test('the other spelling where path.relative tells letters apart, as on a Mac: the rules go in all the same', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const { home, proj } = r9Written();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  asOnMac(() => P.syncPortability(home, flipCase(proj), { provider: 'gemini' }));
  assert.deepStrictEqual(r9Listed(proj), []);
});

test('an @import of a project file, the project opened under its other spelling, as on a Mac: still in the project; a file outside is still refused', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const home = tmp(), proj = tmp(), other = tmp();
  mk(path.join(proj, 'note.md'), 'INSIDE');
  mk(path.join(other, 'note.md'), 'OUTSIDE');
  const go = (dir) => asOnMac(() => P.expandImports('@' + path.join(dir, 'note.md').split(path.sep).join('/').replace(/ /g, '\\ '), path.join(proj, 'CLAUDE.md'), home, flipCase(proj), { skipped: [], degraded: [] }));
  assert.ok(go(proj).includes('INSIDE'), go(proj));
  assert.ok(!go(other).includes('OUTSIDE'), go(other));
});

test('two folders whose names differ in letters only, on a disk that tells them apart: the other one is not this one - none of its files is read into a mirror', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart: nothing to pretend');
  const home = tmp(), proj = tmp(), other = flipCase(proj);
  mk(path.join(proj, 'note.md'), 'OF THE OTHER ONE');
  const was = fs.statSync;
  fs.statSync = (p, o) => { const s = was(p, o); if (path.resolve(String(p)) === other) s.ino = typeof s.ino === 'bigint' ? s.ino + 1n : s.ino + 1; return s; };
  try {
    assert.strictEqual(P.insideFolder(proj, path.join(other, 'note.md')), false);
    assert.strictEqual(P.insideFolder(proj, path.join(proj, 'note.md')), true);
    const out = P.expandImports('@' + path.join(proj, 'note.md').split(path.sep).join('/').replace(/ /g, '\\ '), path.join(other, 'CLAUDE.md'), home, other, { skipped: [], degraded: [] });
    assert.ok(!out.includes('OF THE OTHER ONE'), out);
  } finally { fs.statSync = was; }
});

test('a project below the repo\'s top opened in other letters, git told to mind them (core.ignorecase off): the rules hold for the letters on the disk', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const { home, proj: from } = r9Written(), top = tmp(), proj = path.join(top, 'Sub');
  for (const f of ['.claude', 'CLAUDE.local.md']) fs.cpSync(path.join(from, f), path.join(proj, f), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: top });
  execFileSync('git', ['config', 'core.ignorecase', 'false'], { cwd: top });
  P.syncPortability(home, path.join(top, 'sub'), { provider: 'codex' });
  assert.ok(read(path.join(proj, 'AGENTS.md')).includes('my own machine notes'), 'there is something private to keep out');
  const seen = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-o', '--exclude-standard'], { cwd: top, encoding: 'utf8' }).split('\n');
  assert.deepStrictEqual(seen.filter((f) => /AGENTS\.md$|claude-memory/.test(f)), []);
  for (const as of ['Sub', 'sub']) assert.strictEqual(spawnSync('git', ['check-ignore', '-q', as + '/AGENTS.md'], { cwd: top }).status, 0, as + ': put to git by that name it is kept out as well');
});

test('core.ignorecase off, the project opened in other letters: a rule undone by the user\'s own `!` is not mended by one in the other letters - nothing private is written; and what is said of a file let go is what git status shows', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const { home, proj: from } = fixture(), top = tmp(), proj = path.join(top, 'Sub'), f = path.join(proj, '.gemini', 'settings.json'), ex = path.join(top, '.git', 'info', 'exclude');
  fs.cpSync(path.join(from, '.claude'), path.join(proj, '.claude'), { recursive: true });
  mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
  mk(f, JSON.stringify({ theme: 'mine' }, null, 2) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: top });
  execFileSync('git', ['config', 'core.ignorecase', 'false'], { cwd: top });
  const listed = () => execFileSync('git', ['ls-files', '-o', '--exclude-standard'], { cwd: top, encoding: 'utf8' }).split('\n').some((x) => /\.gemini\/settings\.json$/.test(x));
  const own = read(ex);
  fs.writeFileSync(ex, own + '/Sub/.gemini/settings.json\n!/Sub/.gemini/settings.json\n');
  P.syncPortability(home, path.join(top, 'sub'), { provider: 'gemini' });
  assert.ok(listed() && !r10HoldsKey(f), 'git sees the file, so no key is put in it: ' + read(ex));
  // the hooks in, then out, a rule of the user's own over the disk's spelling only
  fs.writeFileSync(ex, own);
  P.syncPortability(home, path.join(top, 'sub'), { provider: 'gemini' });
  assert.ok(!listed() && r10HoldsKey(f), 'in, and out of sight');
  fs.writeFileSync(ex, '/Sub/.gemini/*.json\n' + read(ex));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
  const r = P.syncPortability(home, path.join(top, 'sub'), { provider: 'gemini' });
  assert.ok(!listed() && r.degraded.some((x) => /git 現在仍然看不到它/.test(x)), 'still out of sight, and said so: ' + r.degraded.filter((x) => /settings\.json/.test(x)).join(' | '));
});

test('one rule whichever way the project was opened: the private hooks gone, the project opened in the disk\'s letters again - git lists the user\'s file', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const { home, proj: from } = fixture(), top = tmp(), proj = path.join(top, 'Sub'), f = path.join(proj, '.gemini', 'settings.json');
  fs.cpSync(path.join(from, '.claude'), path.join(proj, '.claude'), { recursive: true });
  mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
  mk(f, JSON.stringify({ theme: 'mine' }, null, 2) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: top });
  execFileSync('git', ['config', 'core.ignorecase', 'true'], { cwd: top });
  const listed = () => execFileSync('git', ['ls-files', '-o', '--exclude-standard'], { cwd: top, encoding: 'utf8' }).split('\n').some((x) => /\.gemini\/settings\.json$/.test(x));
  P.syncPortability(home, path.join(top, 'sub'), { provider: 'gemini' });
  assert.ok(r10HoldsKey(f) && !listed(), 'the hooks are in, the file is out of sight');
  const ex = path.join(top, '.git', 'info', 'exclude');
  assert.deepStrictEqual(read(ex).split(/\r?\n/).filter((l) => /settings\.json$/.test(l)), ['/Sub/.gemini/settings.json'], 'one line, in the letters on the disk');
  // (a line in other letters is not that rule: another folder's, on a disk that tells them apart, or the user's own)
  fs.appendFileSync(ex, '/SUB/.gemini/other.json\n/sub/.gemini/Settings.json\n');
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
  let r = P.syncPortability(home, proj, { provider: 'gemini' });
  const left = read(ex).split(/\r?\n/);
  assert.ok(!r10HoldsKey(f) && !left.includes('/Sub/.gemini/settings.json'), 'the hooks are out, and so is the rule: ' + left.join(' | '));
  assert.ok(left.includes('/SUB/.gemini/other.json') && left.includes('/sub/.gemini/Settings.json'), 'the other lines stay');
  assert.ok(r.degraded.some((x) => x.startsWith(f) && /git 現在仍然看不到它/.test(x)), 'and it is said that a rule still covers it: ' + r.degraded.filter((x) => x.startsWith(f)).join(' | '));
  fs.writeFileSync(ex, left.filter((l) => !/Settings\.json$/.test(l)).join('\n'));
  assert.ok(listed(), 'git lists the file again');
  // a rule an older board wrote in the typed letters goes too, the project opened the same way as then
  const typed = path.join(top, 'sub');
  mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
  P.syncPortability(home, typed, { provider: 'gemini' });
  fs.writeFileSync(ex, read(ex).replace('/Sub/.gemini/settings.json', '/sub/.gemini/settings.json'));
  assert.ok(!listed());
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
  r = P.syncPortability(home, typed, { provider: 'gemini' });
  assert.ok(listed() && r.degraded.some((x) => /git 會照原本的樣子看到它/.test(x)), 'in sight again, and said: ' + read(ex));
});

test('two projects in the home folder whose names differ in letters only, on a disk that tells them apart: a sync of one sweeps nothing of the other\'s', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart: nothing to pretend');
  const { home, proj: from } = r9Written(), one = path.join(home, 'Proj'), two = path.join(home, 'proj');
  fs.cpSync(path.join(from, '.claude'), path.join(one, '.claude'), { recursive: true });
  P.syncPortability(home, one, { provider: 'codex' });
  const file = P.statePaths(home).manifestFile, man = JSON.parse(read(file));
  const mirror = path.join(one, 'AGENTS.md'), rec = man.outputs[mirror] || Object.values(man.outputs).find((r) => r.scope === 'project');
  assert.ok(rec, 'there is a project record to go by');
  const gone = path.join(one, '.codex', 'agents', 'gone.toml');
  fs.mkdirSync(path.dirname(gone), { recursive: true });
  const like = Object.keys(man.outputs).find((k) => /[\\/]agents[\\/].*\.toml$/.test(k) && fs.existsSync(k));
  fs.copyFileSync(like, gone);
  man.outputs[gone] = Object.assign({}, man.outputs[like], { scope: 'project', cwd: one });
  fs.writeFileSync(file, JSON.stringify(man));
  const was = fs.statSync, other = (p) => { const r = path.resolve(String(p)); return r === two || r.startsWith(two + path.sep); };
  fs.statSync = (p, o) => { const s = was(p, o); if (s && other(p)) s.ino = typeof s.ino === 'bigint' ? s.ino + 1n : s.ino + 1; return s; };
  try { P.syncPortability(home, two, { provider: 'codex' }); } finally { fs.statSync = was; }
  assert.ok(fs.existsSync(gone), 'the other project\'s file stays');
  P.syncPortability(home, one, { provider: 'codex' });
  assert.ok(!fs.existsSync(gone), 'and its own project\'s sync does sweep it');
});

test('the home folder under its other spelling: nothing the board has just written there is swept - the project outside it, in it, or the folder above it', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  for (const only of ['codex', 'gemini', 'copilot']) for (const where of ['outside', 'in it', 'above']) {
    const { home: from, proj: out } = r9Written(), top = tmp(), home = path.join(top, 'home');
    fs.cpSync(from, home, { recursive: true });
    fs.rmSync(path.join(home, '.claude', 'session-board'), { recursive: true, force: true });
    const proj = where === 'outside' ? out : where === 'above' ? top : path.join(home, 'work');
    if (where === 'in it') fs.cpSync(path.join(out, '.claude'), path.join(proj, '.claude'), { recursive: true });
    P.syncPortability(home, proj, { provider: only });
    const files = () => fs.readdirSync(top, { recursive: true }).map(String).filter((f) => !/\.bak/.test(f)).sort();
    const had = files(), tag = only + ', ' + where;
    assert.ok(had.length > 5, tag + ': something is there to lose: ' + had.length);
    for (const spelled of [flipCase(home), home]) {
      const r = P.syncPortability(spelled, proj, { provider: only });
      assert.deepStrictEqual(r.removed, [], tag);
      assert.deepStrictEqual(had.filter((f) => !files().includes(f)), [], tag);
    }
  }
});

test('the home folder under its other spelling: the records of another project keep the letters of its own folder', (t) => {
  if (tellsApart()) return t.skip('this filesystem tells the two spellings apart');
  const { home, proj: from } = r9Written(), one = path.join(home, 'one'), two = path.join(home, 'two');
  for (const d of [one, two]) { fs.cpSync(path.join(from, '.claude'), path.join(d, '.claude'), { recursive: true }); mk(path.join(d, 'CLAUDE.local.md'), 'my own notes\n'); }
  P.syncPortability(home, one, { provider: 'codex' });
  P.syncPortability(flipCase(home), two, { provider: 'codex' });
  const priv = JSON.parse(read(P.statePaths(home).manifestFile)).private;
  const mine = Object.entries(priv || {}).filter(([, r]) => r && r.cwd === one);
  assert.ok(mine.length, 'there are records of the first project');
  assert.deepStrictEqual(mine.map(([k]) => k).filter((k) => !k.startsWith(one + path.sep)), []);
});

test('a project folder renamed or copied, then made a repo: what the board wrote is known by what it is (mark, block, recorded hashes), not by a record under the old path', () => {
  const moved = (how, withMemory) => {
    const { home, proj: old } = r9Written();
    const proj = old + '-' + how; made.push(proj);
    if (how === 'moved') fs.renameSync(old, proj); else fs.cpSync(old, proj, { recursive: true });
    if (withMemory) {
      // (Claude keys the memory by the path: the folder under its new name has another memory)
      const auto = path.join(home, '.claude', 'projects', M.encodeProject(path.resolve(proj)), 'memory');
      mk(path.join(auto, 'MEMORY.md'), '- [later](later.md) — a note made after the move\n');
      mk(path.join(auto, 'later.md'), '---\nname: later\n---\nmade after the move\n');
    }
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(r9Listed(proj).length >= 5, how + ': git init makes them show: ' + r9Listed(proj).join(' | '));
    return { home, proj, old };
  };
  for (const [how, only, withMemory] of [['moved', 'gemini', false], ['moved', 'codex', false], ['moved', 'copilot', false], ['copied', 'gemini', false], ['moved', 'codex', true]]) {
    const tag = how + ' -> ' + only + (withMemory ? ' (a memory of its own under the new name)' : '');
    const { home, proj, old } = moved(how, withMemory);
    const r = P.syncPortability(home, proj, { provider: only });
    const said = [...r.degraded, ...r.skipped].join('\n');
    assert.deepStrictEqual(r9Listed(proj), [], tag + ': after one sync git lists none of the board\'s products');
    assert.ok(!/claude-memory|config\.toml|\.gemini|AGENTS\.md|GEMINI\.md/.test(execFileSync('git', ['add', '-A', '-n'], { cwd: proj, encoding: 'utf8' })), tag + ': git add -A would take none of them');
    assert.ok(new RegExp('claude-memory：看板之前同步寫的筆記資料夾.*已補寫進 \\.git/info/exclude').test(said), tag + ': the notes folder of the old path is said for what it is: ' + said.split('\n').filter((x) => /claude-memory/.test(x)).join(' | '));
    if (only !== 'codex') assert.ok(said.split('\n').some((x) => x.includes(path.join(proj, '.codex', 'config.toml')) && x.includes('裡面只有看板寫過的設定，每一項都跟看板之前寫在') && !x.includes('一模一樣') && x.includes(path.join(old, '.codex', 'config.toml')) && /已補寫進/.test(x)), tag + ': the config file with the key is known by what the board recorded writing: ' + said.split('\n').filter((x) => /config\.toml/.test(x)).join(' | '));
    if (only === 'gemini') assert.ok(!/只同步 Gemini 的這一次看板沒有動它/.test(said), tag + ': not "left alone" and "excluded" of one folder in one report');
    const ex = read(path.join(proj, '.git', 'info', 'exclude'));
    const again = P.syncPortability(home, proj, { provider: only });
    assert.ok(!again.degraded.some((x) => /已補寫進 \.git\/info\/exclude/.test(x)), tag + ': said once');
    assert.strictEqual(read(path.join(proj, '.git', 'info', 'exclude')), ex, tag + ': and the rules are not written twice');
    assert.deepStrictEqual(r9Listed(proj), [], tag + ': still out of sight after the second sync');
  }
  // the user's own config file, in a project the board never wrote a config file into: no rule, not a word
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    mk(path.join(proj, '.codex', 'config.toml'), '[mcp_servers.mine]\ncommand = "node"\nargs = ["mine.js"]\n\n[mcp_servers.mine.env]\nKEY = "my-own"\n');
    mk(path.join(proj, '.gemini', '.env'), 'MY_OWN=1\n');
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(gitStatus(proj).split('\n').some((l) => /\.codex\/config\.toml/.test(l)) && gitStatus(proj).split('\n').some((l) => /\.gemini\/\.env/.test(l)), 'theirs: still in git\'s sight');
    assert.ok(![...r.degraded, ...r.skipped].some((x) => x.includes(path.join(proj, '.codex', 'config.toml')) || x.includes(path.join(proj, '.gemini', '.env'))), 'and nothing is said of them: ' + [...r.degraded, ...r.skipped].filter((x) => /config\.toml|\.env/.test(x)).join(' | '));
    let ex = ''; try { ex = read(path.join(proj, '.git', 'info', 'exclude')); } catch (e) {}
    assert.ok(!/config\.toml|\.gemini\/\.env/.test(ex), 'no rule for a file that is theirs');
  }
  // their own config file with one entry the board wrote elsewhere among their own: not the board's file - not
  // excluded, and said while git lists it
  {
    const { home, proj: a } = r9Written();
    const { proj: b } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: b });
    mk(path.join(b, '.codex', 'config.toml'), read(path.join(a, '.codex', 'config.toml')) + '\n[mcp_servers.mine]\ncommand = "node"\nargs = ["mine.js"]\n');
    const r = P.syncPortability(home, b, { provider: 'gemini' });
    assert.ok(r.degraded.some((x) => x.includes(path.join(b, '.codex', 'config.toml')) && /git 看得到這個檔（還沒被追蹤）/.test(x) && /沒有替你排除/.test(x)), r.degraded.filter((x) => /config\.toml/.test(x)).join(' | '));
    assert.ok(gitStatus(b).split('\n').some((l) => /\.codex\/config\.toml/.test(l)), 'and it is as said: not excluded');
  }
  // the pieces, one at a time
  {
    const { home, proj: a } = r9Written();
    const man = JSON.parse(read(P.statePaths(home).manifestFile));
    const b = tmp();
    fs.cpSync(path.join(a, '.codex'), path.join(b, '.codex'), { recursive: true });
    fs.cpSync(path.join(a, '.gemini'), path.join(b, '.gemini'), { recursive: true });
    const ev = (rel) => P.boardWroteMcpFile(path.join(b, ...rel.split('/')), man.mcp, man.private);
    assert.deepStrictEqual([ev('.codex/config.toml').all, samePathT(ev('.codex/config.toml').from, path.join(a, '.codex', 'config.toml'))], [true, true]);
    assert.strictEqual(ev('.gemini/settings.json').all, true);
    assert.deepStrictEqual([P.boardWroteMcpFile(path.join(b, '.codex', 'config.toml'), man.mcp, {}).all, P.boardWroteMcpFile(path.join(b, '.codex', 'config.toml'), man.mcp, {}).some], [false, true], 'written into a file that was not the board\'s to keep out there: not the board\'s file here - only something of the board\'s in it');
    assert.deepStrictEqual(ev('.gemini/.env'), { all: true, some: true, from: '', markOnly: true });   // (markOnly: no record of the block was given - the marker is all there is to go by)
    fs.appendFileSync(path.join(b, '.gemini', '.env'), 'MINE=1\n');
    assert.deepStrictEqual(ev('.gemini/.env'), { all: false, some: true, from: '', markOnly: true }, 'a line of their own in it: not the board\'s file');
    fs.writeFileSync(path.join(b, '.codex', 'config.toml'), read(path.join(b, '.codex', 'config.toml')).replace('x.js', 'edited.js'));
    assert.deepStrictEqual([ev('.codex/config.toml').all, ev('.codex/config.toml').some], [false, false], 'an entry changed since is not what the board wrote');
    assert.deepStrictEqual(P.boardWroteMcpFile(path.join(a, '.codex', 'config.toml'), man.mcp, man.private).some, false, 'a file is not evidence for itself');
    // nothing in the file but what the board owns in it
    const own = (rel) => (man.mcp[path.join(a, ...rel.split('/'))] || {}).names;
    const sole = (rel) => P.boardWroteMcpFile(path.join(a, ...rel.split('/')), man.mcp, man.private, own(rel)).sole;
    assert.deepStrictEqual([sole('.codex/config.toml'), sole('.gemini/settings.json')], [true, true]);
    assert.strictEqual(P.boardWroteMcpFile(path.join(a, '.codex', 'config.toml'), man.mcp, man.private, {}).sole, false, 'no record of owning the entries: not known to be the board\'s');
    fs.appendFileSync(path.join(a, '.codex', 'config.toml'), '\n[mcp_servers.mine]\ncommand = "node"\n');
    assert.strictEqual(sole('.codex/config.toml'), false, 'an entry of their own in it');
    const sj = path.join(a, '.gemini', 'settings.json');
    fs.writeFileSync(sj, JSON.stringify(Object.assign({ theme: 'their own' }, JSON.parse(read(sj)))));
    assert.strictEqual(sole('.gemini/settings.json'), false, 'a setting of their own in it');
  }
});

test('the home folder as the project, made a repo afterwards: its mirror with the private part is on record too, and a later sync puts the rule in', () => {
  const { home } = fixture();
  mk(path.join(home, 'CLAUDE.md'), '# at home\n');
  mk(path.join(home, 'CLAUDE.local.md'), 'LOCALSECRET home notes\n');
  P.syncPortability(home, home, { provider: 'codex' });
  assert.ok(read(path.join(home, 'AGENTS.md')).includes('LOCALSECRET'), 'the mirror at home holds the private part');
  execFileSync('git', ['init', '-q'], { cwd: home });
  const sees = () => gitStatus(home).split('\n').some((l) => /^\?\? AGENTS\.md$/.test(l));
  assert.ok(sees(), 'git init makes it show');
  const r = P.syncPortability(home, home, { provider: 'gemini' });
  assert.ok(!sees(), 'a sync for another provider takes it out of git\'s sight');
  assert.ok(r.degraded.some((x) => x.includes(path.join(home, 'AGENTS.md')) && /已補寫進 \.git\/info\/exclude/.test(x)), r.degraded.filter((x) => /AGENTS\.md/.test(x)).join(' | '));
});

test('a mirror the user made their own while the board\'s rule for it is still in info/exclude: said as it is (git cannot see the file), not "not excluded"', () => {
  const { home, proj } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  mk(path.join(proj, 'CLAUDE.local.md'), 'LOCALSECRET my own machine notes\n');
  P.syncPortability(home, proj, { provider: 'codex' });
  const exf = path.join(proj, '.git', 'info', 'exclude');
  assert.ok(read(exf).split(/\r?\n/).includes('/AGENTS.md'), 'the board excluded its mirror');
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), '# our own instructions, by hand\n');
  const sees = () => gitStatus(proj).split('\n').some((l) => /AGENTS\.md/.test(l));
  const line = (r) => r.degraded.find((x) => x.startsWith(path.join(proj, 'AGENTS.md')) && /是手寫的/.test(x)) || '';
  const one = line(P.syncPortability(home, proj, { provider: 'codex' }));
  assert.ok(!sees(), 'the old rule still hides the file');
  assert.ok(/\.git\/info\/exclude 裡有一條規則蓋住它/.test(one) && /git 現在看不到這個檔/.test(one) && !/看板不把它排除在 git 之外/.test(one) && !/會被 commit/.test(one), one);
  assert.ok(!read(path.join(proj, 'AGENTS.md')).includes('LOCALSECRET'), 'and the private part is not written into their file');
  fs.writeFileSync(exf, read(exf).split(/\r?\n/).filter((l) => l !== '/AGENTS.md').join('\n'));
  const two = line(P.syncPortability(home, proj, { provider: 'codex' }));
  assert.ok(sees(), 'with the line taken out git sees it');
  assert.ok(/是手寫的（看板不把它排除在 git 之外）/.test(two) && !/蓋住它/.test(two), two);
  assert.ok(!read(exf).split(/\r?\n/).includes('/AGENTS.md'), 'and the board does not write the rule again for a file that is theirs');
});

test('a .mcp.json above a project that is in no repo at all: what Copilot does there is not in its help - said as not known, never "the same, nothing to do"', () => {
  const Plain = require('../lib/assetplain');
  const { home, proj: root } = fixture();
  const app = path.join(root, 'app');
  const srv = (tag) => ({ command: 'node', args: [tag + '.js'] });
  mk(path.join(app, 'CLAUDE.md'), '# app\n');
  mk(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { outer: srv('o'), outerDenied: srv('od') } }));
  mk(path.join(app, '.claude', 'settings.local.json'), JSON.stringify({ disabledMcpjsonServers: ['outerDenied'] }));
  const above = P.mcpAbove(app, []);
  assert.deepStrictEqual(above.map((a) => [a.inRepo, a.noRepo, a.names.slice().sort()]), [[false, true, ['outer', 'outerDenied']]]);
  const inv = A.inventory(home, app, {});
  const row = (n) => inv.rows.find((r) => r.kind === 'mcp' && r.name === n && r.scope === '上層資料夾');
  assert.match(row('outer').providers.copilot.reasons.join(' '), /這個專案不在 git repo 裡，Copilot 會不會讀上層的 \.mcp\.json，官方說明沒有寫/);
  assert.match(row('outerDenied').providers.copilot.reasons.join(' '), /官方說明沒有寫.*看板沒有替你在 Copilot 停用，Copilot 讀得到的話可能照樣載入/);
  for (const p of ['codex', 'gemini']) {
    assert.match(row('outerDenied').providers[p].reasons.join(' '), /你拒絕過），不轉過去復活/, p);
    assert.match(row('outer').providers[p].reasons.join(' '), /看板只轉專案資料夾自己的 \.mcp\.json，這個沒有轉過去/, p);
  }
  const plain = Plain.build(inv.rows);
  const cardOf = (p, n) => plain.groups[p].find((g) => g.items.some(([i]) => inv.rows[i] === row(n)));
  assert.deepStrictEqual([cardOf('copilot', 'outerDenied').id, cardOf('copilot', 'outerDenied').todo, cardOf('copilot', 'outerDenied').level], ['mcp-rejected-copilot-norepo', true, 'differs']);
  assert.strictEqual(cardOf('copilot', 'outer').id, 'mcp-above');
  // (round 10) the list's own row says the same of it: one server, one card - not a second one that is sure Copilot reads it
  const listRow = inv.rows.find((r) => r.kind === 'settings' && r.name === 'disabledMcpjsonServers' && /outerDenied/.test(r.providers.copilot.reasons.join(' ')));
  assert.ok(listRow, 'the list\'s row names the server: ' + inv.rows.filter((r) => r.name === 'disabledMcpjsonServers').map((r) => r.providers.copilot.reasons.join(' / ')).join(' | '));
  assert.match(listRow.providers.copilot.reasons.join(' '), /^這個專案不在 git repo 裡，Copilot 會不會讀上層的 \.mcp\.json，官方說明沒有寫/);
  assert.ok(!/Copilot 自己讀專案的 \.mcp\.json（從工作資料夾往上到 repo 根目錄）/.test(listRow.providers.copilot.reasons.join(' ')), listRow.providers.copilot.reasons.join(' | '));
  assert.deepStrictEqual(plain.groups.copilot.filter((g) => /^mcp-rejected-copilot/.test(g.id)).map((g) => g.id), ['mcp-rejected-copilot-norepo'], 'and there is one card for it');
  const c = P.syncPortability(home, app, { provider: 'copilot' });
  const cs = [...c.degraded, ...c.skipped].join('\n');
  assert.match(cs, /MCP 上層「outerDenied」→ Copilot：這個專案不在 git repo 裡.*官方說明沒有寫/);
  assert.match(cs, /「outer」→ Copilot：定義在上層資料夾的 \.mcp\.json（Claude 在這個專案也會讀它）；這個專案不在 git repo 裡/);
  // above the root of a repo the project is in, Copilot's help does say: it reads up to the root, no further
  execFileSync('git', ['init', '-q'], { cwd: app });
  const inv2 = A.inventory(home, app, {});
  const row2 = (n) => inv2.rows.find((r) => r.kind === 'mcp' && r.name === n && r.scope === '上層資料夾');
  assert.match(row2('outer').providers.copilot.reasons.join(' '), /位置在 repo 根目錄以上：Copilot 只從工作資料夾往上讀到 repo 根目錄，讀不到這一份；看板也沒有轉過去/);
  assert.ok(!/照樣載入|官方說明沒有寫/.test(row2('outerDenied').providers.copilot.reasons.join(' ')), row2('outerDenied').providers.copilot.reasons.join(' | '));
});

test('the project\'s entry in ~/.claude.json is found by the folder: Claude spells the key its own way (forward slashes on Windows), the board is handed the path as a transcript has it', () => {
  const slash = (x) => path.resolve(x).split(path.sep).join('/');
  const { home, proj } = fixture();
  mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [slash(proj)]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'] } } } } }));
  const inv = A.inventory(home, proj, {});
  assert.ok(inv.rows.some((r) => r.kind === 'mcp' && r.name === 'localsrv' && r.scope === '本機專案'), 'the ledger lists the local-scope server');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(path.join(proj, '.codex', 'config.toml')), /\[mcp_servers\.localsrv\]/, 'and the sync converts it');
  assert.strictEqual(P.claudeProjectEntry({ [slash(proj) + '/sub']: 1 }, proj), undefined, 'a folder below is another project');
  assert.strictEqual(P.claudeProjectEntry({ [slash(proj)]: 1 }, path.join(proj, 'sub')), undefined);
  assert.strictEqual(P.claudeProjectEntry([], proj), undefined);
  if (path.sep === '\\') {
    // an older spelling of the same folder still in the file: the entry Claude reads now is the one with its own spelling
    assert.strictEqual(P.claudeProjectEntry({ [path.resolve(proj)]: 'old', [slash(proj)]: 'now' }, proj), 'now');
    assert.strictEqual(P.claudeProjectEntry({ [slash(proj).toLowerCase()]: 'other case' }, proj), 'other case');
    // (round 10) and so it is under another spelling of the folder too: not the first key in the file for c:\x and
    // Claude's own for C:\x
    const flip = (x) => (x.toUpperCase() !== x ? x.toUpperCase() : x.toLowerCase());
    const both = { [path.resolve(proj)]: 'old', [slash(proj)]: 'now' };
    assert.deepStrictEqual([P.claudeProjectEntry(both, flip(proj)), P.claudeProjectEntry(both, proj)], ['now', 'now'], 'one project, one answer');
  }
});

// ---- review round 10: "every MCP entry matches a record" took a user's own file for the board's ----
const r10Rules = (proj) => { try { return read(path.join(proj, '.git', 'info', 'exclude')).split(/\r?\n/).filter((l) => l && !l.startsWith('#')); } catch (e) { return []; } };
const r10Said = (r, file) => [...r.degraded, ...r.skipped].filter((x) => x.startsWith(file + '：'));
const R10_LOCAL = (proj) => JSON.stringify({ projects: { [proj]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'], env: { MY_TOKEN: R9_SECRET } } } } } });

test('two projects with the same MCP server: a config file of the user\'s own in the second is theirs - no rule, not on record, never called the board\'s product', () => {
  const SRV = { command: 'npx', args: ['-y', 'some-server', '.'] };
  const { home, proj: a } = fixture();
  mk(path.join(a, '.mcp.json'), JSON.stringify({ mcpServers: { fs: SRV } }));
  for (const p of ['codex', 'gemini']) P.syncPortability(home, a, { provider: p });
  const blockA = read(path.join(a, '.codex', 'config.toml'));
  const jsonA = JSON.parse(read(path.join(a, '.gemini', 'settings.json')));
  assert.ok(blockA.includes('[mcp_servers.fs]') && jsonA.mcpServers && jsonA.mcpServers.fs, 'the board made A\'s two files');
  const BOARDS = /裡面有看板寫進去的設定/, ELSEWHERE = /裡面有設定跟看板之前寫在別的專案資料夾的一樣（專案資料夾改過名、搬過或複製過的話會這樣；也可能是你自己寫了一樣的）/;
  for (const [tag, ownMcpJson, toml, json, words] of [
    ['their own keys, and the same server in their .mcp.json (the board adds it to their files)', true, '# our team settings - to be committed\nmodel = "gpt-5"\n', { theme: 'Dracula' }, BOARDS],
    ['their own keys and the same entry written by hand, no .mcp.json', false, 'model = "gpt-5"\n\n' + blockA, Object.assign({ theme: 'Dracula' }, jsonA), ELSEWHERE],
    ['the same entry and a comment of theirs after it', false, blockA + '\n# my note\n', Object.assign({}, jsonA, { theme: 'Dracula' }), ELSEWHERE],
  ]) {
    const b = tmp();
    mk(path.join(b, 'CLAUDE.md'), '# b\n');
    execFileSync('git', ['init', '-q'], { cwd: b });
    if (ownMcpJson) mk(path.join(b, '.mcp.json'), JSON.stringify({ mcpServers: { fs: SRV } }));
    const ct = path.join(b, '.codex', 'config.toml'), sj = path.join(b, '.gemini', 'settings.json');
    mk(ct, toml); mk(sj, JSON.stringify(json, null, 2) + '\n');
    let r = null;
    for (const p of ['codex', 'gemini', 'codex', 'gemini']) {
      r = P.syncPortability(home, b, { provider: p });
      const wrong = [...r10Said(r, ct), ...r10Said(r, sj)].filter((x) => /當成看板的產物|一模一樣|之前同步寫在這裡的檔|已補寫進/.test(x));
      assert.deepStrictEqual(wrong, [], tag + ' / ' + p + ': never called the board\'s product');
      const seen = gitStatus(b);
      assert.ok(/\.codex\/config\.toml/.test(seen) && /\.gemini\/settings\.json/.test(seen), tag + ' / ' + p + ': git still lists both - theirs to commit: ' + seen);
      assert.deepStrictEqual(r10Rules(b).filter((l) => /config\.toml$|settings\.json$/.test(l)), [], tag + ' / ' + p + ': no rule for either');
    }
    for (const f of [ct, sj]) assert.ok(r10Said(r, f).some((x) => words.test(x) && /git 看得到這個檔（還沒被追蹤）/.test(x) && /沒有替你排除/.test(x)), tag + ': said for what is known of it: ' + (r10Said(r, f).join(' | ') || '(nothing) ') + ' <- ' + path.basename(f));
    if (words === ELSEWHERE) for (const f of [ct, sj]) assert.ok(!r10Said(r, f).some((x) => BOARDS.test(x)), tag + ': the board wrote nothing into it, and does not say it did');
    const man = JSON.parse(read(P.statePaths(home).manifestFile));
    assert.deepStrictEqual(Object.keys(man.private || {}).filter((k) => samePathT(k, ct) || samePathT(k, sj)), [], tag + ': neither is on the record of what the board keeps out of git');
    assert.ok(read(ct).startsWith(toml) && JSON.parse(read(sj)).theme === 'Dracula', tag + ': and what they wrote is still there');
  }
  // the pieces
  const man = JSON.parse(read(P.statePaths(home).manifestFile));
  const ev = (text) => { const f = path.join(tmp(), '.codex', 'config.toml'); mk(f, text); return P.boardWroteMcpFile(f, man.mcp, man.private); };
  assert.deepStrictEqual([ev(blockA).all, ev(blockA).some], [true, true], 'nothing but what the board wrote in A: the board\'s (a folder renamed, moved or copied)');
  for (const [what, text] of [['a key of their own', 'model = "x"\n\n' + blockA], ['a comment before', '# mine\n' + blockA], ['a comment after', blockA + '\n# mine\n'], ['a table of their own', blockA + '\n[other]\na = 1\n']]) {
    assert.deepStrictEqual([ev(text).all, ev(text).some], [false, true], what + ': something in it is as the board wrote it, the file is not the board\'s');
  }
  const evj = (obj) => { const f = path.join(tmp(), '.gemini', 'settings.json'); mk(f, JSON.stringify(obj)); return P.boardWroteMcpFile(f, man.mcp, man.private); };
  assert.strictEqual(evj(jsonA).all, true);
  assert.deepStrictEqual([evj(Object.assign({ theme: 't' }, jsonA)).all, evj(Object.assign({ theme: 't' }, jsonA)).some], [false, true]);
});

test('a hand-written config file the board wrote nothing into is not said to hold the board\'s settings; one with a server of the project\'s own name, or the board\'s marked block, is said for what is known of it', () => {
  const GIT_SEES = /git 看得到這個檔（還沒被追蹤）/;
  // nothing of the board's in them: a model of their own (and one in Claude's settings the board does not write over
  // it), a local-scope server the board keeps out of a file that is not its own
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    const ct = path.join(proj, '.codex', 'config.toml'), sj = path.join(proj, '.gemini', 'settings.json');
    mk(ct, 'model = "gpt-5"\n'); mk(sj, JSON.stringify({ theme: 'Dracula' }, null, 2) + '\n');
    mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
    const before = [read(ct), read(sj)];
    for (const p of ['codex', 'codex', 'gemini', 'gemini', 'copilot']) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual([...r10Said(r, ct), ...r10Said(r, sj)].filter((x) => GIT_SEES.test(x)), [], p + ': not a word about git for a file the board has nothing in');
    }
    assert.deepStrictEqual([read(ct), read(sj)], before, 'the board wrote nothing into them');
    assert.deepStrictEqual(r10Rules(proj).filter((l) => /config\.toml$|settings\.json$/.test(l)), []);
  }
  // their own port of the project's local-scope server, a key typed in by hand: said, whichever provider is synced
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    const ct = path.join(proj, '.codex', 'config.toml');
    mk(ct, '[mcp_servers.localsrv]\ncommand = "node"\nargs = ["mine.js"]\n\n[mcp_servers.localsrv.env]\nMY_TOKEN = "typed-by-hand"\n');
    mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
    for (const p of ['gemini', 'codex', 'copilot']) {
      const r = P.syncPortability(home, proj, { provider: p });
      const mine = r10Said(r, ct).filter((x) => GIT_SEES.test(x));
      assert.ok(mine.length === 1 && /裡面有 MCP 設定跟這個專案在 Claude 設的同名（看板之前寫的、紀錄不見了，或你自己寫的），可能含金鑰/.test(mine[0]) && /沒有替你排除/.test(mine[0]) && !/裡面有看板寫進去的設定/.test(mine[0]), p + ': ' + (mine.join(' | ') || '(nothing)'));
    }
    assert.ok(/\.codex\/config\.toml/.test(gitStatus(proj)) && read(ct).includes('typed-by-hand') && !read(ct).includes(R9_SECRET), 'not excluded, not written into');
  }
  // the record lost (the manifest file gone), then a git init: the file with the key is said by the first sync,
  // for another provider too
  {
    const { home, proj } = r9Written();
    fs.rmSync(P.statePaths(home).manifestFile);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    const ct = path.join(proj, '.codex', 'config.toml');
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10Said(r, ct).some((x) => GIT_SEES.test(x) && /跟這個專案在 Claude 設的同名/.test(x)), r10Said(r, ct).join(' | ') || '(nothing)');
    assert.ok(/\.codex\/config\.toml/.test(gitStatus(proj)), 'and it is as said: nothing tells whose file it is, so no rule');
  }
  // the folder renamed, and the one entry edited since: nothing hashes to the record, Claude has no entry for the new
  // name - but the folder the board wrote it in is gone and a server of that name is here. Said, by any provider's sync.
  // The same in a copy (the first folder still there) is two projects with a server of one name: not a word.
  for (const how of ['moved', 'copied']) {
    const { home, proj: old } = r9Written();
    const proj = old + '-' + how; made.push(proj);
    if (how === 'moved') fs.renameSync(old, proj); else fs.cpSync(old, proj, { recursive: true });
    const ct = path.join(proj, '.codex', 'config.toml');
    fs.writeFileSync(ct, read(ct).replace('"x.js"', '"y.js"'));
    assert.ok(read(ct).includes('"y.js"') && read(ct).includes(R9_SECRET), 'edited, the key still in it');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (const p of ['gemini', 'codex']) {
      const mine = r10Said(P.syncPortability(home, proj, { provider: p }), ct).filter((x) => GIT_SEES.test(x));
      if (how === 'moved') assert.ok(mine.length === 1 && mine[0].includes('裡面有 MCP 設定跟看板之前寫在 ' + path.join(old, '.codex', 'config.toml') + ' 的同名（那個資料夾現在不在了') && /沒有替你排除/.test(mine[0]), how + ' / ' + p + ': ' + (mine.join(' | ') || '(nothing)'));
      else assert.deepStrictEqual(mine, [], how + ' / ' + p + ': a name alone is no evidence between two folders that are both there');
      assert.ok(/\.codex\/config\.toml/.test(gitStatus(proj)) && read(ct).includes('"y.js"'), how + ' / ' + p + ': not excluded, not rewritten');
    }
  }
  // the board's marked settings block, in a file copied from another project
  {
    const { home, proj: a } = fixture();
    mk(path.join(a, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_VAR: 'v' } }));
    P.syncPortability(home, a, { provider: 'codex' });
    assert.match(read(path.join(a, '.codex', 'config.toml')), /settings env begin/);
    const b = tmp();
    mk(path.join(b, 'CLAUDE.md'), '# b\n');
    execFileSync('git', ['init', '-q'], { cwd: b });
    fs.cpSync(path.join(a, '.codex'), path.join(b, '.codex'), { recursive: true });
    const ct = path.join(b, '.codex', 'config.toml');
    // (as the board wrote it, and nothing else in the file: the board's own, a folder copied - kept out and said once)
    const whole = read(ct);
    const r0 = P.syncPortability(home, b, { provider: 'gemini' });
    assert.ok(r10Said(r0, ct).some((x) => /裡面只有看板寫過的設定，每一項都跟看板之前寫在/.test(x) && /已補寫進/.test(x)) && !/config\.toml/.test(gitStatus(b)), r10Said(r0, ct).join(' | ') || '(nothing)');
    // (a variable renamed in the block since: the marker is the board's, the block is not as it wrote it - said, not taken)
    const c = tmp();
    mk(path.join(c, 'CLAUDE.md'), '# c\n');
    execFileSync('git', ['init', '-q'], { cwd: c });
    const ct2 = path.join(c, '.codex', 'config.toml');
    mk(ct2, whole.replace(/MY_VAR/, 'MY_VAR_2'));
    const r = P.syncPortability(home, c, { provider: 'gemini' });
    // (round 11: in words that claim what is known - a marked block on no record; "as the board wrote it in another folder" it is not)
    assert.ok(r10Said(r, ct2).some((x) => GIT_SEES.test(x) && /裡面有一段帶看板記號的 env 區塊，但看板沒有寫過它的紀錄/.test(x) && !/跟看板之前寫在別的專案資料夾的一樣/.test(x)) && /config\.toml/.test(gitStatus(c)), r10Said(r, ct2).join(' | ') || '(nothing)');
  }
});

test('a hand-written mirror: one already in git is not said to be out of git\'s sight, and one the project\'s own .gitignore covers is not said to be on its way into a commit', () => {
  const line = (r, proj) => r.degraded.find((x) => x.startsWith(path.join(proj, 'AGENTS.md')) && /是手寫的/.test(x)) || '';
  // the board's own words tell the user to git add -f a mirror they want to share - and they did
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    mk(path.join(proj, 'CLAUDE.local.md'), 'LOCALSECRET my own machine notes\n');
    P.syncPortability(home, proj, { provider: 'codex' });
    fs.writeFileSync(path.join(proj, 'AGENTS.md'), '# our own instructions, by hand\n');
    execFileSync('git', ['add', '-f', 'AGENTS.md'], { cwd: proj });
    assert.ok(r10Rules(proj).includes('/AGENTS.md'), 'the board\'s old rule is still there');
    const one = line(P.syncPortability(home, proj, { provider: 'codex' }), proj);
    assert.ok(/是手寫的（看板不把它排除在 git 之外）/.test(one) && /會被 commit/.test(one) && !/看不到這個檔/.test(one), one || '(nothing)');
  }
  // no rule of the board's, the project's own .gitignore keeps the file out
  {
    const { home, proj } = fixture();
    execFileSync('git', ['init', '-q'], { cwd: proj });
    mk(path.join(proj, '.gitignore'), 'AGENTS.md\n');
    mk(path.join(proj, 'AGENTS.md'), '# our own instructions, by hand\n');
    mk(path.join(proj, 'CLAUDE.local.md'), 'LOCALSECRET my own machine notes\n');
    const one = line(P.syncPortability(home, proj, { provider: 'codex' }), proj);
    // (round 11: "an ignore rule" - the project's .gitignore or the user's global one; git check-ignore does not say which is the project's)
    assert.ok(/有忽略規則蓋住它——專案的 \.gitignore 或你自己的全域忽略設定，git 現在看不到這個檔/.test(one) && !/會被 commit/.test(one) && !/info\/exclude 裡有一條規則/.test(one), one || '(nothing)');
    assert.ok(!read(path.join(proj, 'AGENTS.md')).includes('LOCALSECRET') && !r10Rules(proj).includes('/AGENTS.md'), 'their file is not written into, and no rule is added for it');
  }
});

test('the backup the board leaves beside a config file it rewrote (<file>.bak, a key in it): on record, and kept out of git when the project becomes a repo afterwards - renamed or not; the board\'s own env block is not "something else in the file"', () => {
  // a project that is no repo: a local-scope server with a key, and a key in settings.local.json's env - the board
  // writes .codex/config.toml in two passes, so a .bak of the first is left beside it
  const setup = () => {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
    mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
    for (const p of ['codex', 'gemini', 'codex']) P.syncPortability(home, proj, { provider: p });
    const ct = path.join(proj, '.codex', 'config.toml');
    assert.ok(fs.existsSync(ct + '.bak') && read(ct + '.bak').includes(R9_SECRET), 'the board left a backup, and a key is in it');
    assert.ok(/settings env begin/.test(read(ct)) && /\[mcp_servers\.localsrv\]/.test(read(ct)), 'config.toml holds the env block beside the MCP entry');
    return { home, proj };
  };
  const seen = (proj) => gitStatus(proj).split('\n').filter((l) => /config\.toml/.test(l));
  for (const how of ['same', 'moved']) for (const only of ['gemini', 'copilot', 'codex']) {
    const tag = how + ' -> ' + only;
    let { home, proj } = setup();
    const old = proj;
    assert.ok(Object.keys(JSON.parse(read(P.statePaths(home).manifestFile)).private || {}).some((k) => samePathT(k, path.join(proj, '.codex', 'config.toml.bak'))), tag + ': the backup is on record before there is a repo');
    if (how === 'moved') { proj = old + '-moved'; made.push(proj); fs.renameSync(old, proj); }
    const ct = path.join(proj, '.codex', 'config.toml');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.strictEqual(seen(proj).length, 2, tag + ': git init makes the file and its backup show: ' + seen(proj).join(' | '));
    const r = P.syncPortability(home, proj, { provider: only });
    assert.deepStrictEqual(seen(proj), [], tag + ': one sync takes both out of git\'s sight');
    if (only !== 'codex') {
      assert.ok(r.degraded.some((x) => x.startsWith(ct + '.bak：看板改寫旁邊那個設定檔之前留的備份') && /已補寫進 \.git\/info\/exclude/.test(x)), tag + ': the backup is said for what it is: ' + r.degraded.filter((x) => /\.bak/.test(x)).join(' | '));
      if (how === 'moved') assert.ok(r.degraded.some((x) => x.startsWith(ct + '：裡面只有看板寫過的設定，每一項都跟看板之前寫在 ' + path.join(old, '.codex', 'config.toml')) && /已補寫進/.test(x)), tag + ': the file with the env block is known for the board\'s: ' + r.degraded.filter((x) => x.startsWith(ct + '：')).join(' | '));
    }
    const ex = read(path.join(proj, '.git', 'info', 'exclude'));
    const again = P.syncPortability(home, proj, { provider: only });
    assert.ok(!again.degraded.some((x) => x.startsWith(ct) && /已補寫進/.test(x)), tag + ': said once');
    assert.strictEqual(read(path.join(proj, '.git', 'info', 'exclude')), ex, tag + ': and no rule is written twice');
    assert.deepStrictEqual(seen(proj), [], tag + ': still out of sight');
  }
  // the folder renamed and an entry edited since: the file is only said (nothing tells whose it is now). The backup
  // beside it is still, byte for byte, the one the record says the board left: kept out, the key in it with it
  // (round 11: a backup is known by its fingerprint on record, not by the file it lies beside)
  {
    let { home, proj } = setup();
    const old = proj; proj = old + '-moved'; made.push(proj); fs.renameSync(old, proj);
    const ct = path.join(proj, '.codex', 'config.toml');
    fs.writeFileSync(ct, read(ct).replace('"x.js"', '"y.js"'));
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (let i = 0; i < 2; i++) {
      const r = P.syncPortability(home, proj, { provider: 'gemini' });
      assert.ok(r.degraded.some((x) => x.startsWith(ct + '：git 看得到這個檔（還沒被追蹤）') && /沒有替你排除/.test(x)), 'the file: ' + r.degraded.filter((x) => x.startsWith(ct + '：')).join(' | '));
      assert.strictEqual(r.degraded.some((x) => x.startsWith(ct + '.bak：看板改寫旁邊那個設定檔之前留的備份') && /已補寫進 \.git\/info\/exclude/.test(x)), i === 0, 'its backup is taken for the board\'s, said once: ' + r.degraded.filter((x) => /\.bak/.test(x)).join(' | '));
      assert.deepStrictEqual(seen(proj).map((l) => l.slice(3)), ['.codex/config.toml'], 'the file listed, the backup out of sight');
    }
  }
  // ... and a backup that is not the one on record any more (a line added to it): said, with the file - never taken
  {
    let { home, proj } = setup();
    const old = proj; proj = old + '-moved'; made.push(proj); fs.renameSync(old, proj);
    const ct = path.join(proj, '.codex', 'config.toml');
    fs.writeFileSync(ct, read(ct).replace('"x.js"', '"y.js"'));
    fs.appendFileSync(ct + '.bak', '# a note of mine\n');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (let i = 0; i < 2; i++) {
      const r = P.syncPortability(home, proj, { provider: 'gemini' });
      assert.ok(r.degraded.some((x) => x.startsWith(ct + '：git 看得到這個檔（還沒被追蹤）') && /沒有替你排除/.test(x)), 'the file: ' + r.degraded.filter((x) => x.startsWith(ct + '：')).join(' | '));
      assert.ok(r.degraded.some((x) => x.startsWith(ct + '.bak：git 看得到這個檔（還沒被追蹤）：設定檔改寫前的備份') && /可能含金鑰/.test(x) && /看板分不出這個備份是不是自己留的，所以沒有替你排除/.test(x)), 'its backup: ' + r.degraded.filter((x) => /\.bak/.test(x)).join(' | '));
      assert.strictEqual(seen(proj).length, 2, 'and both are as said: listed, no rule');
    }
  }
  // their own config file the board wrote a server into while there was no repo: the backup is the board's (their
  // file as it was), kept out of git; their file is theirs, said
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { fs: { command: 'npx', args: ['-y', 'some-server'] } } }));
    const ct = path.join(proj, '.codex', 'config.toml');
    mk(ct, 'model = "gpt-5"\n');
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(read(ct).startsWith('model = "gpt-5"\n') && /\[mcp_servers\.fs\]/.test(read(ct)) && read(ct + '.bak') === 'model = "gpt-5"\n', 'the board wrote into their file and kept it as it was beside it');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(seen(proj).map((l) => l.slice(3)), ['.codex/config.toml'], 'the backup out of sight, their file still theirs to commit');
    assert.ok(r.degraded.some((x) => x.startsWith(ct + '：git 看得到這個檔（還沒被追蹤），裡面有看板寫進去的設定')), r.degraded.filter((x) => x.startsWith(ct)).join(' | '));
  }
  // the pieces: the env block and the entries hash to the record of the folder they were written in
  {
    const { home, proj: a } = setup();
    const man = JSON.parse(read(P.statePaths(home).manifestFile));
    const b = tmp();
    fs.cpSync(path.join(a, '.codex'), path.join(b, '.codex'), { recursive: true });
    const f = path.join(b, '.codex', 'config.toml');
    const ev = () => P.boardWroteMcpFile(f, man.mcp, man.private, undefined, man.settings);
    assert.deepStrictEqual([ev().all, samePathT(ev().from, path.join(a, '.codex', 'config.toml'))], [true, true]);
    assert.deepStrictEqual([P.boardWroteMcpFile(f, man.mcp, man.private).all, P.boardWroteMcpFile(f, man.mcp, man.private).some], [false, true], 'with no record of the block it is somebody\'s, and the file is not the board\'s');
    const whole = read(f);
    fs.writeFileSync(f, whole.replace(/MY_API_TOKEN/, 'MY_API_TOKEN_2'));
    assert.deepStrictEqual([ev().all, ev().some], [false, true], 'the block edited since: not as the board wrote it');
    fs.writeFileSync(f, 'approval_policy = "never"\n' + whole);
    assert.deepStrictEqual([ev().all, ev().some], [false, true], 'a key of their own beside it');
    // this very file's own record: nothing in it but what the board owns here
    const fa = path.join(a, '.codex', 'config.toml');
    const own = () => P.boardWroteMcpFile(fa, man.mcp, man.private, (man.mcp[fa] || {}).names, man.settings, man.settings[fa]);
    assert.strictEqual(own().sole, true, 'entries and env block the board owns in this file, and nothing else');
    assert.strictEqual(P.boardWroteMcpFile(fa, man.mcp, man.private, (man.mcp[fa] || {}).names, man.settings).sole, false, 'no record of the block here: not known to be the board\'s');
    fs.appendFileSync(fa, '\n# a note of mine\n');
    assert.strictEqual(own().sole, false, 'a comment of theirs in it');
  }
});

// ---- review round 10 (the look of my own): products other than the three config files in a folder renamed; a file of the user's leaving git's sight without a word ----
// (a key in a hook's command reaches the converted file base64-coded, in the shim's --command argument)
const r10HoldsKey = (f) => { try { const t = read(f); if (t.includes(R9_SECRET)) return true; for (const m of t.matchAll(/--command ([A-Za-z0-9+\/=]+)/g)) { if (Buffer.from(m[1], 'base64').toString('utf8').includes(R9_SECRET)) return true; } return false; } catch (e) { return false; } };
const R10_HOOK = () => JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }] }] } });
// (what the board wrote: Claude's own .claude/settings.local.json is the user's, and out of sight only where their git ignores it for every project)
const r10KeyFilesSeen = (proj) => gitStatus(proj).split('\n').filter(Boolean).map((l) => l.slice(3)).filter((rel) => rel !== '.claude/settings.local.json' && r10HoldsKey(path.join(proj, rel)));

test('a folder renamed, then a repo: every product with a key in it is out of git\'s sight after one sync for any provider - the hooks files by their bytes, the .env by its settings block, the Gemini settings by the board\'s hooks - also when another project was synced in between', () => {
  for (const between of [false, true]) for (const only of ['gemini', 'codex', 'copilot']) {
    const tag = (between ? 'another project synced, ' : '') + only;
    const { home, proj: old } = fixture();
    mk(path.join(old, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }] } }));
    mk(path.join(old, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(home, '.claude.json'), R10_LOCAL(old));
    for (const p of ['gemini', 'codex', 'copilot', 'gemini', 'codex', 'copilot']) P.syncPortability(home, old, { provider: p });
    const rels = ['.codex/hooks.json', '.github/hooks/session-board-portability.json', '.gemini/settings.json', '.gemini/.env', '.codex/config.toml'];
    for (const rel of rels) assert.ok(r10HoldsKey(path.join(old, rel)), tag + ': a key is in ' + rel);
    const gs = JSON.parse(read(path.join(old, '.gemini', 'settings.json')));
    assert.ok(gs.hooks && gs.mcpServers && gs.mcpServers.localsrv, tag + ': the settings.json the board made for the hooks got the local server too (it is not hand-written)');
    assert.ok(!/mcp env begin/.test(read(path.join(old, '.gemini', '.env'))) || /settings env begin/.test(read(path.join(old, '.gemini', '.env'))), tag + ': the .env holds the settings block');
    const proj = old + '-renamed'; made.push(proj); fs.renameSync(old, proj);
    if (between) { const other = tmp(); mk(path.join(other, 'CLAUDE.md'), '# other\n'); for (const p of ['gemini', 'codex', 'copilot']) P.syncPortability(home, other, { provider: p }); }
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(r10KeyFilesSeen(proj).length >= 5, tag + ': git init shows them: ' + r10KeyFilesSeen(proj).join(' | '));
    const r = P.syncPortability(home, proj, { provider: only });
    assert.deepStrictEqual(r10KeyFilesSeen(proj), [], tag + ': one sync, and git sees no file with the key');
    const said = [...r.degraded, ...r.skipped];
    // the hooks files of the providers this sync is not for: known by their bytes, said together (or the one of them)
    const others = ['.codex/hooks.json', '.github/hooks/session-board-portability.json'].filter((rel) => !(only === 'codex' && rel.startsWith('.codex')) && !(only === 'copilot' && rel.startsWith('.github')));
    const SAME = /完全相同（專案資料夾改過名、搬過或複製過的話會這樣），當成看板的產物（可能帶私人內容或金鑰）/;
    for (const rel of others) assert.ok(said.some((x) => SAME.test(x) && /已補寫進 \.git\/info\/exclude/.test(x) && (x.includes(rel) || x.startsWith(path.join(proj, ...rel.split('/'))))), tag + ': ' + rel + ' is said for what it is: ' + said.filter((x) => SAME.test(x)).join(' | '));
    assert.strictEqual(said.filter((x) => SAME.test(x)).length, 1, tag + ': one sentence for them');
    if (others.length === 2) assert.ok(said.some((x) => x.startsWith(proj + ' 裡有 2 個檔的內容，跟看板之前寫在 ' + old + ' 裡同樣位置的檔完全相同')), tag + ': together, with the folder they were written in');
    if (only !== 'gemini') {
      assert.ok(said.some((x) => x.startsWith(path.join(proj, '.gemini', 'settings.json') + '：裡面只有看板寫過的設定，每一項都跟看板之前寫在 ' + path.join(old, '.gemini', 'settings.json'))), tag + ': the Gemini settings (hooks and the server) are known for the board\'s: ' + said.filter((x) => /settings\.json/.test(x)).join(' | '));
      assert.ok(said.some((x) => x.startsWith(path.join(proj, '.gemini', '.env') + '：') && /已補寫進/.test(x)), tag + ': the .env with the settings block alone is known for the board\'s');
    }
    if (only !== 'codex') assert.ok(said.some((x) => x.startsWith(path.join(proj, '.codex', 'config.toml') + '：裡面只有看板寫過的設定') && /已補寫進/.test(x)), tag + ': config.toml is taken, not only warned about: ' + said.filter((x) => /config\.toml：/.test(x)).join(' | '));
    const ex = read(path.join(proj, '.git', 'info', 'exclude'));
    const again = P.syncPortability(home, proj, { provider: only });
    assert.strictEqual(read(path.join(proj, '.git', 'info', 'exclude')), ex, tag + ': nothing more to write the second time');
    assert.ok(![...again.degraded, ...again.skipped].some((x) => SAME.test(x) || /已補寫進/.test(x)), tag + ': and nothing more to say');
  }
});

test('the record of a config file that is gone: kept while its project folder is gone too (renamed - it is what tells the file from one of the user\'s own), forgotten when the folder is still there', () => {
  const { home, proj: a } = fixture();
  mk(path.join(a, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  mk(path.join(home, '.claude.json'), R10_LOCAL(a));
  P.syncPortability(home, a, { provider: 'codex' });
  const ct = path.join(a, '.codex', 'config.toml');
  const onRecord = (f) => Object.keys(JSON.parse(read(P.statePaths(home).manifestFile)).private || {}).some((k) => samePathT(k, f) || path.resolve(k).toLowerCase() === path.resolve(f).toLowerCase());
  assert.ok(onRecord(ct), 'on record');
  const other = tmp(); mk(path.join(other, 'CLAUDE.md'), '# other\n');
  fs.rmSync(ct);
  P.syncPortability(home, other, { provider: 'codex' });
  assert.ok(!onRecord(ct), 'the file deleted, its project still there: forgotten');
  const { home: h2, proj: b } = fixture();
  mk(path.join(b, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  mk(path.join(h2, '.claude.json'), R10_LOCAL(b));
  P.syncPortability(h2, b, { provider: 'codex' });
  const cb = path.join(b, '.codex', 'config.toml');
  const moved = b + '-renamed'; made.push(moved); fs.renameSync(b, moved);
  const o2 = tmp(); mk(path.join(o2, 'CLAUDE.md'), '# other\n');
  for (let i = 0; i < 2; i++) P.syncPortability(h2, o2, { provider: 'codex' });
  assert.ok(Object.keys(JSON.parse(read(P.statePaths(h2).manifestFile)).private || {}).some((k) => path.resolve(k).toLowerCase() === path.resolve(cb).toLowerCase()), 'the folder renamed: the record is kept, sync after sync');
});

test('a file with the same bytes as a product of another project is taken only where the board\'s record has it: a file of the user\'s own at that place with other bytes is left alone', () => {
  const { home, proj: a } = fixture();
  mk(path.join(a, '.claude', 'settings.local.json'), R10_HOOK());
  P.syncPortability(home, a, { provider: 'codex' });
  const b = tmp(); mk(path.join(b, 'CLAUDE.md'), '# b\n');
  const mine = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2) + '\n';
  mk(path.join(b, '.codex', 'hooks.json'), mine);
  execFileSync('git', ['init', '-q'], { cwd: b });
  const r = P.syncPortability(home, b, { provider: 'gemini' });
  assert.ok(!r10Rules(b).some((l) => /hooks\.json/.test(l)), 'no rule for the user\'s own hooks.json: ' + r10Rules(b).join(' | '));
  assert.ok(![...r.degraded, ...r.skipped].some((x) => /完全相同/.test(x)), 'and it is not said to be the board\'s');
  assert.ok(/\?\? \.codex\/hooks\.json/.test(gitStatus(b)), 'git still lists it');
  assert.strictEqual(read(path.join(b, '.codex', 'hooks.json')), mine, 'untouched');
});

test('the board\'s own file is not "hand-written": a config.toml it made for the settings env takes the local server when one is added; a file with anything of the user\'s in it still does not', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  P.syncPortability(home, proj, { provider: 'codex' });
  const ct = path.join(proj, '.codex', 'config.toml');
  assert.ok(/settings env begin/.test(read(ct)) && !/mcp_servers/.test(read(ct)), 'the board made config.toml for the env block alone');
  mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(/\[mcp_servers\.localsrv\]/.test(read(ct)), 'the local server is written into it');
  assert.ok(![...r.degraded, ...r.skipped].some((x) => /是手寫的、看板不擁有它/.test(x)), 'and it is not called hand-written: ' + r.skipped.filter((x) => /手寫/.test(x)).join(' | '));
  // the user's own
  const { home: h2, proj: p2 } = fixture();
  mk(path.join(p2, '.codex', 'config.toml'), 'approval_policy = "never"\n');
  mk(path.join(p2, '.gemini', 'settings.json'), JSON.stringify({ theme: 'mine' }) + '\n');
  mk(path.join(h2, '.claude.json'), R10_LOCAL(p2));
  for (const p of ['codex', 'gemini']) {
    r = P.syncPortability(h2, p2, { provider: p });
    assert.ok(r.skipped.some((x) => /MCP 本機專案（localsrv）/.test(x) && /是手寫的、看板不擁有它/.test(x)), p + ': the user\'s own file is still theirs');
  }
  assert.ok(!read(path.join(p2, '.codex', 'config.toml')).includes('localsrv') && !read(path.join(p2, '.gemini', 'settings.json')).includes('localsrv'), 'nothing private written into either');
});

test('a .gemini/settings.json of the user\'s own that gets the project\'s private hooks: said once, by name, when it leaves git\'s sight; the way out the sentence gives ends with the file theirs again; hooks from the shared settings.json alone say nothing', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
  const f = path.join(proj, '.gemini', 'settings.json');
  mk(f, JSON.stringify({ theme: 'mine' }, null, 2) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: proj });
  const OWN = (x) => x.startsWith(f + ' 是你自己的檔：看板把 settings.local.json 的 hooks 寫進去了') && /寫進 \.git\/info\/exclude/.test(x) && /看板會把它們從這個檔拿掉，也把這條排除規則拿掉/.test(x);
  let r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(r10HoldsKey(f) && JSON.parse(read(f)).theme === 'mine', 'the hooks are merged into the user\'s file');
  assert.strictEqual(r.degraded.filter(OWN).length, 1, 'said, by name: ' + r.degraded.filter((x) => x.includes(f)).join(' | '));
  assert.ok(!/settings\.json/.test(gitStatus(proj)), 'git does not list it');
  r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.strictEqual(r.degraded.filter(OWN).length, 0, 'once');
  // the way out, step by step
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
  r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.deepStrictEqual(Object.keys(JSON.parse(read(f))), ['theme'], 'the board took its hooks out');
  assert.ok(!Object.keys(JSON.parse(read(P.statePaths(home).manifestFile)).private || {}).some((k) => samePathT(k, f)), 'theirs again: off the record');
  // (round 11: the rule the board wrote for it goes with the hooks - said; no git add -f for the user to remember)
  assert.ok(r.degraded.some((x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，看板把之前為它寫的排除規則從 .git/info/exclude 拿掉了')), 'the rule is taken out, and it is said: ' + r.degraded.filter((x) => x.startsWith(f)).join(' | '));
  assert.ok(!r10Rules(proj).some((l) => /settings\.json$/.test(l)) && /^\?\? \.gemini\/settings\.json$/m.test(gitStatus(proj)), 'git lists their file again: ' + r10Rules(proj).join(' | '));
  execFileSync('git', ['add', '.gemini/settings.json'], { cwd: proj });
  r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(![...r.degraded, ...r.skipped].some((x) => x.startsWith(f)), 'and nothing is said of it afterwards (never "the board\'s product"): ' + [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f)).join(' | '));
  // hooks from the shared settings.json only: in git's sight there already - no rule, no word
  const { home: h2, proj: p2 } = fixture();
  mk(path.join(p2, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node shared.js' }] }] } }));
  const f2 = path.join(p2, '.gemini', 'settings.json');
  mk(f2, JSON.stringify({ theme: 'mine' }, null, 2) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: p2 });
  for (let i = 0; i < 2; i++) {
    r = P.syncPortability(h2, p2, { provider: 'gemini' });
    assert.ok(JSON.parse(read(f2)).hooks, 'the shared hooks are merged in');
    assert.ok(![...r.degraded, ...r.skipped].some((x) => x.startsWith(f2)), 'nothing said of the file: ' + [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f2)).join(' | '));
    assert.ok(!r10Rules(p2).some((l) => /settings\.json$/.test(l)) && /\?\? \.gemini\/settings\.json$/m.test(gitStatus(p2)), 'no rule: git lists it, theirs to commit: ' + r10Rules(p2).join(' | '));
  }
  // private hooks in a file of the user's that git can see (the folder renamed since, another provider synced): said, not taken
  const { home: h3, proj: old } = fixture();
  mk(path.join(old, '.claude', 'settings.local.json'), R10_HOOK());
  mk(path.join(old, '.gemini', 'settings.json'), JSON.stringify({ theme: 'mine' }, null, 2) + '\n');
  P.syncPortability(h3, old, { provider: 'gemini' });
  const p3 = old + '-renamed'; made.push(p3); fs.renameSync(old, p3);
  execFileSync('git', ['init', '-q'], { cwd: p3 });
  const f3 = path.join(p3, '.gemini', 'settings.json');
  r = P.syncPortability(h3, p3, { provider: 'codex' });
  assert.ok(r10HoldsKey(f3) && /\?\? \.gemini\/settings\.json/.test(gitStatus(p3)), 'the user\'s file, a private hook in it, listed by git');
  assert.ok(r.degraded.some((x) => x.startsWith(f3 + '：git 看得到這個檔（還沒被追蹤），裡面有看板寫進去的設定，可能含金鑰')), 'said: ' + r.degraded.filter((x) => x.startsWith(f3)).join(' | '));
  assert.ok(!r10Rules(p3).some((l) => /settings\.json$/.test(l)), 'not excluded for them: ' + r10Rules(p3).join(' | '));
});

test('a hand-written hooks.json integrated with the converted hooks, private ones among them: said once, by name, when it leaves git\'s sight; the backup of the hand-written original is the user\'s - no rule, never called the board\'s', async () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
  const f = path.join(proj, '.codex', 'hooks.json');
  mk(f, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hand' }] }] } }, null, 2) + '\n');
  execFileSync('git', ['init', '-q'], { cwd: proj });
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok((r.conflicts || []).some((c) => samePathT(c.dest, f)), 'a conflict: the hand-written file is not overwritten');
  const ask = async (prompt) => {
    const objs = [...String(prompt).matchAll(/\{[\s\S]*?\n\}/g)].map((m) => { try { return JSON.parse(m[0]); } catch (e) { return null; } }).filter((j) => j && j.hooks);
    const hooks = {}; for (const j of objs) for (const [ev, g] of Object.entries(j.hooks)) hooks[ev] = (hooks[ev] || []).concat(g);
    return '```json\n' + JSON.stringify({ hooks }, null, 2) + '\n```';
  };
  const m = await P.integrateConflicts(home, proj, ask, { provider: 'codex' });
  assert.strictEqual((m.merged || []).length, 1, 'integrated: ' + JSON.stringify(m.failed));
  assert.ok(r10HoldsKey(f) && fs.existsSync(f + '.bak') && !r10HoldsKey(f + '.bak'), 'the merged file holds the private hook; the backup is the hand-written original');
  const MERGED = (x) => x.startsWith(f + ' 原本是你手寫的檔、已經跟轉換結果整合成一份：裡面現在有 settings.local.json 的 hooks') && /寫進 \.git\/info\/exclude/.test(x);
  r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(r.degraded.filter(MERGED).length, 1, 'said, by name: ' + r.degraded.filter((x) => x.includes('hooks.json')).join(' | '));
  assert.ok(!/\.codex\/hooks\.json$/m.test(gitStatus(proj)), 'the merged file is out of git\'s sight');
  assert.ok(/\?\? \.codex\/hooks\.json\.bak/.test(gitStatus(proj)) && !r10Rules(proj).some((l) => /hooks\.json\.bak/.test(l)), 'the backup of their original is left to them');
  assert.ok(![...r.degraded, ...r.skipped].some((x) => x.startsWith(f + '.bak')), 'and nothing calls it the board\'s: ' + r.degraded.filter((x) => x.startsWith(f + '.bak')).join(' | '));
  r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(r.degraded.filter(MERGED).length, 0, 'once');
});

// ---- review round 11: what the record alone, the bytes alone or the place alone was taken for; the board's env block in a folder renamed ----
const R11_OWN_TOML = '# team settings\napproval_policy = "never"\n';
const R11_OWN_JSON = JSON.stringify({ theme: 'mine' }, null, 2) + '\n';
const R11_BEGIN = '# session-board-portability: settings env begin (generated from Claude settings - edit there, not here)';
const R11_END = '# session-board-portability: settings env end';
const r11Private = (home) => Object.keys(JSON.parse(read(P.statePaths(home).manifestFile)).private || {});

test('a new project at the path of a folder that is gone: the record kept for the old one is evidence only - the new project\'s hand-written config files stay the user\'s', () => {
  const { home, proj: a } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: a });
  mk(path.join(a, '.mcp.json'), JSON.stringify({ mcpServers: { fs: { command: 'npx', args: ['fs'] } } }, null, 2));
  for (const p of ['codex', 'gemini', 'copilot']) P.syncPortability(home, a, { provider: p });
  const ct = path.join(a, '.codex', 'config.toml'), gs = path.join(a, '.gemini', 'settings.json');
  assert.ok(fs.existsSync(ct) && fs.existsSync(gs), 'the board made both for the server');
  fs.rmSync(a, { recursive: true, force: true });
  const other = tmp(); mk(path.join(other, 'CLAUDE.md'), '# other\n'); execFileSync('git', ['init', '-q'], { cwd: other });
  for (const p of ['codex', 'gemini', 'copilot']) P.syncPortability(home, other, { provider: p });
  assert.ok(r11Private(home).some((k) => path.resolve(k).toLowerCase() === path.resolve(ct).toLowerCase()), 'the folder gone: the record of its config file is kept');
  // a new project of that name, config files written by hand
  mk(path.join(a, 'CLAUDE.md'), '# a new one\n'); execFileSync('git', ['init', '-q'], { cwd: a });
  mk(ct, R11_OWN_TOML); mk(gs, R11_OWN_JSON);
  for (const p of ['codex', 'gemini', 'copilot']) {
    const r = P.syncPortability(home, a, { provider: p });
    assert.ok(![...r.degraded, ...r.skipped].some((x) => x.startsWith(ct) || x.startsWith(gs)), p + ': nothing is said of the user\'s files: ' + [...r.degraded, ...r.skipped].filter((x) => x.startsWith(ct) || x.startsWith(gs)).join(' | '));
  }
  assert.deepStrictEqual([read(ct), read(gs)], [R11_OWN_TOML, R11_OWN_JSON], 'untouched');
  assert.ok(!r10Rules(a).some((l) => /config\.toml|settings\.json/.test(l)), 'no rule for either: ' + r10Rules(a).join(' | '));
  assert.ok(/\?\? \.codex\/config\.toml/.test(gitStatus(a)) && /\?\? \.gemini\/settings\.json/.test(gitStatus(a)), 'git lists both: theirs to commit');
  assert.ok(!r11Private(home).some((k) => path.resolve(k).toLowerCase() === path.resolve(ct).toLowerCase()), 'and the old record is gone: there is a folder at that path again');
});

test('the same bytes as a product of another project in a file with no mark of the board\'s (a skill is copied as it is): the user\'s own skill, not taken', () => {
  const SKILL = '---\nname: foo\ndescription: does foo\n---\nDo foo.\n';
  const { home, proj: a } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: a });
  mk(path.join(a, '.agents', 'skills', 'foo', 'SKILL.md'), SKILL);
  for (const p of ['codex', 'copilot', 'gemini']) P.syncPortability(home, a, { provider: p });
  const out = JSON.parse(read(P.statePaths(home).manifestFile)).outputs || {};
  assert.ok(Object.keys(out).some((k) => samePathT(k, path.join(a, '.claude', 'skills', 'foo', 'SKILL.md'))) && read(path.join(a, '.claude', 'skills', 'foo', 'SKILL.md')) === SKILL, 'the board copied the skill to Claude\'s place in A, byte for byte, and has it on record');
  const b = tmp(); mk(path.join(b, 'CLAUDE.md'), '# b\n'); execFileSync('git', ['init', '-q'], { cwd: b });
  const mine = path.join(b, '.claude', 'skills', 'foo', 'SKILL.md');
  mk(mine, SKILL);
  for (let i = 0; i < 2; i++) {
    const r = P.syncPortability(home, b, { provider: 'codex' });
    assert.ok(![...r.degraded, ...r.skipped].some((x) => /完全相同/.test(x)), 'not said to be the board\'s: ' + [...r.degraded, ...r.skipped].filter((x) => /完全相同/.test(x)).join(' | '));
  }
  assert.ok(!r10Rules(b).some((l) => l.startsWith('/.claude/skills')), 'no rule for it: ' + r10Rules(b).join(' | '));
  assert.ok(/\?\? \.claude\/skills\/foo\/SKILL\.md/.test(gitStatus(b)), 'git lists it: theirs to commit');
  assert.ok(!r11Private(home).some((k) => samePathT(k, mine)), 'and it is on no record');
});

test('private hooks and a .gemini/settings.json of the user\'s own, round 11: with a shared hook beside them the way out ends with the file theirs and the board\'s rule gone; a repo made afterwards gets the sentence with the way back; a private hook Gemini has no place for writes nothing and hides nothing', () => {
  const OWN = (f) => (x) => x.startsWith(f + ' 是你自己的檔：看板把 settings.local.json 的 hooks 寫進去了') && /寫進 \.git\/info\/exclude/.test(x) && x.endsWith('看板會把它們從這個檔拿掉，也把這條排除規則拿掉（那時檔裡只剩看板寫的設定、沒有你自己的內容的話，看板會照自己產物的做法繼續排除它，並說一聲）');
  const FREED = (f) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，看板把之前為它寫的排除規則從 .git/info/exclude 拿掉了');
  const of = (r, f) => [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f + '：') || x.startsWith(f + ' '));   // (the file itself, not the .bak beside it)
  const ruled = (proj) => r10Rules(proj).some((l) => /settings\.json$/.test(l));
  const listed = (proj) => /^\?\? \.gemini\/settings\.json$/m.test(gitStatus(proj));
  // a shared hook (settings.json) and a private one (settings.local.json)
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }] } }));
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(OWN(f)).length, 1, 'said, with the way back: ' + of(r, f).join(' | '));
    assert.ok(r10HoldsKey(f) && ruled(proj) && !listed(proj), 'the private hook is in it, and it is out of git\'s sight');
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(FREED(f)).length, 1, 'the private hook taken out: the rule goes, and it is said: ' + of(r, f).join(' | '));
    assert.ok(!r10HoldsKey(f) && JSON.parse(read(f)).hooks && JSON.parse(read(f)).theme === 'mine', 'the shared hook stays in their file; the private one is out');
    assert.ok(!ruled(proj) && listed(proj), 'git sees their file again: ' + r10Rules(proj).join(' | '));
    assert.ok(!r11Private(home).some((k) => samePathT(k, f)), 'off the record');
    for (const p of ['gemini', 'codex']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual(of(r, f), [], p + ': nothing more is said of it (never "the board\'s product")');
      assert.ok(!ruled(proj) && listed(proj), p + ': and it stays in git\'s sight');
    }
  }
  // no repo when the hooks were merged in; git init afterwards - the first sync after it by Gemini (the merge writes
  // the rule) or by another product (the second look at the end of the sync does): the same sentence either way
  for (const first of ['gemini', 'codex']) {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f), 'merged in, no repo yet');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(listed(proj), 'git init shows it');
    let r = P.syncPortability(home, proj, { provider: first });
    assert.strictEqual(r.degraded.filter(OWN(f)).length, 1, first + ' first: the same sentence, with the way back: ' + of(r, f).join(' | '));
    assert.strictEqual(of(r, f).length, 1, first + ' first: and that one sentence only: ' + of(r, f).join(' | '));
    assert.ok(!of(r, f).some((x) => /看板的產物/.test(x)) && ruled(proj) && !listed(proj), first + ' first: their file is not called the board\'s product');
    for (const p of ['gemini', 'codex', 'gemini']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual(of(r, f), [], first + ' first, then ' + p + ': once');
    }
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(FREED(f)).length, 1, first + ' first: and the way back works from there: ' + of(r, f).join(' | '));
    assert.ok(!ruled(proj) && listed(proj) && Object.keys(JSON.parse(read(f))).join() === 'theme' && JSON.parse(read(f)).theme === 'mine', 'theirs again, with what they had in it');
  }
  // their file does not parse just now (half-edited), the private hook still in it: the rule stays - "no hooks found
  // in it" is not "the hooks are out of it"
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f) && ruled(proj), 'merged in, kept out');
    fs.writeFileSync(f, read(f).replace(/\}\s*$/, ',\n  "half": \n'));
    assert.throws(() => JSON.parse(read(f)), 'the file is broken JSON now');
    for (const p of ['codex', 'gemini', 'copilot']) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.ok(r10HoldsKey(f), p + ': the private hook is still in the text');
      assert.ok(ruled(proj) && !listed(proj), p + ': so the rule stays, and git does not list the file: ' + r10Rules(proj).join(' | '));
      assert.ok(!r.degraded.some(FREED(f)), p + ': and nothing says the hooks are out of it');
    }
  }
  // only a shared hook of the board's lands in their file - the private ones are an empty list, or for an event Gemini
  // has no place for: nothing private is in the file, so no sync of any product says a key may be in it
  for (const local of [{ hooks: { Stop: [] } }, { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }] }] } }]) {
    const tag = Object.keys(local.hooks)[0];
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }] } }));
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify(local));
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (const p of ['gemini', 'gemini', 'codex', 'copilot']) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.ok(/hook-shim\.js/.test(read(f)) && !read(f).includes(R9_SECRET), tag + ', ' + p + ': the shared hook is in their file, and no key');
      assert.deepStrictEqual(of(r, f), [], tag + ', ' + p + ': nothing is said of their file');
      assert.ok(!ruled(proj) && listed(proj), tag + ', ' + p + ': no rule, git lists it');
    }
  }
  // the only private hook is for an event Gemini has no place for: nothing of it is written
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }] }] } }));
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (let i = 0; i < 2; i++) {
      const r = P.syncPortability(home, proj, { provider: 'gemini' });
      assert.strictEqual(read(f), R11_OWN_JSON, 'nothing is written into their file');
      assert.ok(!of(r, f).some((x) => /寫進去了|是你自己的檔/.test(x)), 'nothing is said to have been written: ' + of(r, f).join(' | '));
      assert.ok(!ruled(proj) && listed(proj), 'no rule: git lists their file');
    }
  }
});

test('a .bak of the user\'s own beside a product of the board\'s is theirs: no rule, never called the board\'s backup - in a repo, or one made afterwards; the backup the board made itself is kept out', () => {
  const MINE = 'MY OWN BACKUP - notes of mine\n';
  const setup = (repoFirst) => {
    const { home, proj } = fixture();
    if (repoFirst) execFileSync('git', ['init', '-q'], { cwd: proj });
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(proj, '.claude', 'commands', 'c1.md'), '---\ndescription: c1\n---\nDo c1\n');
    mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
    for (const p of ['gemini', 'codex', 'copilot', 'gemini', 'codex', 'copilot']) P.syncPortability(home, proj, { provider: p });
    assert.ok(fs.existsSync(path.join(proj, '.codex', 'config.toml.bak')), 'the board left a backup of its own');
    const own = ['.codex/hooks.json.bak', '.github/hooks/session-board-portability.json.bak', '.gemini/.env.bak', '.gemini/commands/c1.toml.bak', 'AGENTS.md.bak']
      .filter((rel) => !fs.existsSync(path.join(proj, ...rel.split('/'))) && fs.existsSync(path.join(proj, ...rel.replace(/\.bak$/, '').split('/'))));
    assert.ok(own.length >= 4, 'board files with no backup beside them: ' + own.join(' | '));
    for (const rel of own) mk(path.join(proj, ...rel.split('/')), MINE);
    return { home, proj, own };
  };
  for (const repoFirst of [true, false]) {
    const tag = repoFirst ? 'a repo from the start' : 'git init afterwards';
    const { home, proj, own } = setup(repoFirst);
    if (!repoFirst) execFileSync('git', ['init', '-q'], { cwd: proj });
    for (const p of ['codex', 'gemini', 'copilot', 'codex']) {
      const r = P.syncPortability(home, proj, { provider: p });
      for (const rel of own) {
        const f = path.join(proj, ...rel.split('/'));
        const said = [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f));
        assert.ok(!said.some((x) => /看板改寫旁邊那個設定檔之前留的備份（看板的產物/.test(x) || /已補寫進/.test(x)), tag + ', ' + p + ': ' + rel + ' is not called the board\'s: ' + said.join(' | '));
      }
    }
    const st = gitStatus(proj);
    for (const rel of own) {
      assert.ok(!r10Rules(proj).includes('/' + rel), tag + ': no rule for ' + rel);
      assert.ok(st.split('\n').some((l) => l === '?? ' + rel), tag + ': git lists ' + rel + ': ' + st.split('\n').filter((l) => /\.bak/.test(l)).join(' | '));
      assert.strictEqual(read(path.join(proj, ...rel.split('/'))), MINE, tag + ': untouched');
    }
    assert.ok(r10Rules(proj).includes('/.codex/config.toml.bak') && !st.split('\n').some((l) => l === '?? .codex/config.toml.bak'), tag + ': the board\'s own backup is out of git\'s sight');
    // the products beside them written again in this very sync (the command and the hook changed): a .bak beside
    // a file the board has just written is still theirs - the board knows the backups it made, it does not guess
    mk(path.join(proj, '.claude', 'commands', 'c1.md'), '---\ndescription: c1 changed\n---\nDo c1 another way\n');
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK().replace('node ', 'node  '));
    const rewritten = new Set();
    for (const p of ['codex', 'gemini', 'copilot']) {
      const r = P.syncPortability(home, proj, { provider: p });
      for (const rel of own) {
        const f = path.join(proj, ...rel.split('/'));
        if (r.synced.some((x) => samePathT(x, f.replace(/\.bak$/, '')))) rewritten.add(rel);
        const said = [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f));
        assert.ok(!said.some((x) => /看板改寫旁邊那個設定檔之前留的備份（看板的產物/.test(x) || /已補寫進/.test(x)), tag + ', ' + p + ' (written again): ' + rel + ' is not called the board\'s: ' + said.join(' | '));
      }
    }
    assert.ok(rewritten.size >= 2, tag + ': the board wrote again beside at least two of them: ' + [...rewritten].join(' | '));
    const st2 = gitStatus(proj);
    for (const rel of own) {
      assert.ok(!r10Rules(proj).includes('/' + rel), tag + ' (written again): no rule for ' + rel);
      assert.ok(st2.split('\n').some((l) => l === '?? ' + rel), tag + ' (written again): git lists ' + rel);
      assert.strictEqual(read(path.join(proj, ...rel.split('/'))), MINE, tag + ' (written again): untouched');
    }
  }
});

test('the board\'s own env block in a folder renamed (no record under the new path) is taken over whole - never opened into bare lines; rewritten when the env changed since, taken out when the env is gone; a lost record changes nothing in the personal files', () => {
  const setup = (withMcp) => {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET, OTHER_VAR: 'plain' } }));
    if (withMcp) mk(path.join(home, '.claude.json'), R10_LOCAL(proj));
    for (const p of ['codex', 'gemini']) P.syncPortability(home, proj, { provider: p });
    return { home, proj };
  };
  const files = (proj) => [path.join(proj, '.codex', 'config.toml'), path.join(proj, '.gemini', '.env')];
  const tokenLines = (t) => t.split('\n').filter((l) => /^MY_API_TOKEN\s*=/.test(l));
  const blocks = (t) => t.split('\n').filter((l) => l === R11_BEGIN).length;
  const settingsBlock = (t) => { const L = t.split('\n'); const b = L.indexOf(R11_BEGIN), e = L.indexOf(R11_END); return b < 0 || e < b ? '' : L.slice(b, e + 1).join('\n'); };
  const UNREC = /檔裡有一段帶看板記號、但看板沒有紀錄寫過的 env 區塊/;
  // renamed twice, a sync at every stop: byte for byte what it was
  {
    let { home, proj } = setup(true);
    const before = files(proj).map(read);
    assert.ok(before.every((t) => blocks(t) === 1 && tokenLines(t).length === 1), 'one block, one line for the key, in each');
    for (const n of ['-2', '-3']) {
      const d = proj + n; made.push(d); fs.renameSync(proj, d); proj = d;
      for (const p of ['codex', 'gemini']) {
        const r = P.syncPortability(home, proj, { provider: p });
        assert.ok(![...r.degraded, ...r.skipped].some((x) => UNREC.test(x) || /已有手寫的同名變數/.test(x)), n + ' ' + p + ': the block is not taken for somebody else\'s');
      }
      // (config.toml whole. In the .env the settings block: the MCP env block beside it goes with the rename - the local
      // server is the old path's in ~/.claude.json, and that block is the board's own to take out, as before round 11)
      assert.strictEqual(read(files(proj)[0]), before[0], n + ': config.toml is byte for byte what it was (no bare key line, no second block)');
      const env = read(files(proj)[1]);
      assert.ok(blocks(env) === 1 && tokenLines(env).length === 1 && settingsBlock(env) === settingsBlock(before[1]), n + ': the settings block of the .env is what it was, and the key is on no line outside it:\n' + env.split(R9_SECRET).join('<KEY>'));
    }
    // and the board keeps it up from there: the env taken out of Claude
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
    for (const p of ['codex', 'gemini']) P.syncPortability(home, proj, { provider: p });
    assert.ok(!read(files(proj)[0]).includes('MY_API_TOKEN') && /\[mcp_servers\.localsrv\]/.test(read(files(proj)[0])), 'the block is out of config.toml, the server stays');
    assert.ok(!fs.existsSync(files(proj)[1]), 'the .env held nothing else: gone');
  }
  // renamed, then the value changed in Claude: the block is known by its hash on record, and rewritten
  {
    let { home, proj } = setup(false);
    const d = proj + '-2'; made.push(d); fs.renameSync(proj, d); proj = d;
    execFileSync('git', ['init', '-q'], { cwd: proj });
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: 'changed-value', OTHER_VAR: 'plain' } }));
    for (const p of ['codex', 'gemini']) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.ok(![...r.degraded, ...r.skipped].some((x) => UNREC.test(x)), p + ': known for the board\'s own');
    }
    for (const f of files(proj)) {
      const t = read(f);
      assert.ok(blocks(t) === 1 && tokenLines(t).length === 1 && /changed-value/.test(tokenLines(t)[0]) && !t.includes(R9_SECRET), path.basename(f) + ': one block, the new value, the old one gone:\n' + t.split(R9_SECRET).join('<KEY>'));
    }
    assert.ok(!/config\.toml|\.env/.test(gitStatus(proj)), 'and both are out of git\'s sight');
  }
  // renamed, then the env taken out of Claude altogether: the block goes; a file with nothing else in it goes too
  {
    let { home, proj } = setup(false);
    const d = proj + '-2'; made.push(d); fs.renameSync(proj, d); proj = d;
    execFileSync('git', ['init', '-q'], { cwd: proj });
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
    for (const p of ['codex', 'gemini']) P.syncPortability(home, proj, { provider: p });
    assert.deepStrictEqual(files(proj).map((f) => fs.existsSync(f)), [false, false], 'neither file is left behind empty');
    assert.ok(!/config\.toml$|\.env$/m.test(gitStatus(proj)), 'nothing of them in git\'s sight');
  }
  // the personal layer, the manifest lost: the blocks are what the board would write - taken over, not a byte changed
  {
    const { home, proj } = fixture();
    mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { HOME_TOKEN: R9_SECRET } }));
    for (const p of ['codex', 'gemini']) P.syncPortability(home, proj, { provider: p });
    const hf = [path.join(home, '.codex', 'config.toml'), path.join(home, '.gemini', '.env')];
    const before = hf.map(read);
    assert.ok(before.every((t) => blocks(t) === 1 && t.includes(R9_SECRET)), 'the personal files hold the block');
    fs.rmSync(P.statePaths(home).manifestFile);
    for (const p of ['codex', 'gemini']) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.ok(![...r.degraded, ...r.skipped].some((x) => UNREC.test(x) || /已有手寫的同名變數/.test(x)), p + ': not taken for hand-written');
    }
    assert.deepStrictEqual(hf.map(read), before, 'byte for byte what they were');
  }
});

test('a marked env block that is on no record and is not what the board would write: left exactly as it is, said, and the file is not kept out of git for it; with the block deleted the board writes its own', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  execFileSync('git', ['init', '-q'], { cwd: proj });
  const ct = path.join(proj, '.codex', 'config.toml'), ge = path.join(proj, '.gemini', '.env');
  const tomlBlock = R11_BEGIN + '\n[shell_environment_policy.set]\nMY_API_TOKEN = "old-value"\n' + R11_END + '\n';
  const envBlock = R11_BEGIN + '\nMY_API_TOKEN="old-value"\n' + R11_END + '\n';
  mk(ct, 'approval_policy = "never"\n\n' + tomlBlock); mk(ge, 'MINE=1\n' + envBlock);
  const before = [read(ct), read(ge)];
  for (let i = 0; i < 2; i++) {
    const rc = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(rc.skipped.some((x) => x.startsWith('settings 專案 → Codex（' + ct + '）：檔裡有一段帶看板記號、但看板沒有紀錄寫過的 env 區塊') && /把那一段（含頭尾兩行記號）刪掉再同步一次/.test(x)), 'codex: said, with the way out: ' + rc.skipped.filter((x) => x.includes(ct)).join(' | '));
    assert.ok(rc.degraded.some((x) => x.startsWith(ct + '：git 看得到這個檔（還沒被追蹤），裡面有一段帶看板記號的 env 區塊，但看板沒有寫過它的紀錄')), 'codex: and that git sees it, in words that claim no more than that: ' + rc.degraded.filter((x) => x.startsWith(ct)).join(' | '));
    assert.ok(!rc.degraded.some((x) => (x.startsWith(ct) || x.startsWith(ge)) && /跟看板之前寫在別的專案資料夾的一樣/.test(x)), 'no "as the board wrote it in another folder": there is no such folder');
    const rg = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(rg.skipped.some((x) => x.startsWith('settings 專案 env → Gemini（' + ge + '）：檔裡有一段帶看板記號、但看板沒有紀錄寫過的 env 區塊')), 'gemini: said: ' + rg.skipped.filter((x) => x.includes(ge)).join(' | '));
    assert.deepStrictEqual([read(ct), read(ge)], before, 'neither file is changed');
    assert.ok(!r10Rules(proj).some((l) => /config\.toml|\.env/.test(l)), 'no rule for a file the board wrote nothing into: ' + r10Rules(proj).join(' | '));
    assert.ok(/\?\? \.codex\/config\.toml/.test(gitStatus(proj)) && /\?\? \.gemini\/\.env/.test(gitStatus(proj)), 'git lists both');
  }
  // the way out
  fs.writeFileSync(ct, 'approval_policy = "never"\n'); fs.writeFileSync(ge, 'MINE=1\n');
  for (const p of ['codex', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider: p });
    assert.ok(!r.skipped.some((x) => /沒有紀錄寫過的 env 區塊/.test(x)), p + ': nothing in the way any more');
  }
  assert.ok(read(ct).startsWith('approval_policy = "never"\n') && read(ct).includes('MY_API_TOKEN = "' + R9_SECRET + '"') && read(ge).startsWith('MINE=1\n') && read(ge).includes('MY_API_TOKEN="' + R9_SECRET + '"'), 'the board\'s block is written beside their lines');
  assert.ok(!/config\.toml$|\.env$/m.test(gitStatus(proj)), 'and now the files are kept out of git, for the key the board put in them');
  // two marked blocks in one file, the first just what the board would write: the board writes one block - "its own,
  // taken whole" would take the second out with it. Left as they are, and said.
  {
    const { home: h2, proj: p2 } = fixture();
    mk(path.join(p2, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
    const ge2 = path.join(p2, '.gemini', '.env'), ct2 = path.join(p2, '.codex', 'config.toml');
    mk(ge2, R11_BEGIN + '\nMY_API_TOKEN=' + JSON.stringify(R9_SECRET) + '\n' + R11_END + '\n' + R11_BEGIN + '\nKEPT_BY_HAND="mine"\n' + R11_END + '\n');
    mk(ct2, R11_BEGIN + '\n[shell_environment_policy.set]\nMY_API_TOKEN = ' + JSON.stringify(R9_SECRET) + '\n' + R11_END + '\n' + R11_BEGIN + '\nKEPT_BY_HAND = "mine"\n' + R11_END + '\n');
    const was = [read(ct2), read(ge2)];
    const said = [];
    for (const p of ['codex', 'gemini', 'codex', 'gemini']) said.push(...P.syncPortability(h2, p2, { provider: p }).skipped);
    assert.deepStrictEqual([read(ct2), read(ge2)], was, 'neither file is changed: the second block is still there');
    assert.ok(said.some((x) => x.includes(ct2) && /沒有紀錄寫過的 env 區塊/.test(x)) && said.some((x) => x.includes(ge2) && /沒有紀錄寫過的 env 區塊/.test(x)), 'and both are said');
  }
});

test('a file the env sync wrote nothing into is not kept out of git: the user\'s own .env with the variable already in it, their own shell_environment_policy table', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  execFileSync('git', ['init', '-q'], { cwd: proj });
  const ct = path.join(proj, '.codex', 'config.toml'), ge = path.join(proj, '.gemini', '.env');
  mk(ct, '[shell_environment_policy.set]\nMY_API_TOKEN = "mine"\n'); mk(ge, 'MY_API_TOKEN=mine\n');
  const before = [read(ct), read(ge)];
  mk(ct + '.bak', 'my own backup\n');
  for (let i = 0; i < 2; i++) for (const p of ['codex', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider: p });
    assert.ok(![...r.degraded, ...r.skipped].some((x) => x.startsWith(ct + '.bak')), p + ': a .bak beside a file of the user\'s own is theirs - nothing is said of it: ' + [...r.degraded, ...r.skipped].filter((x) => x.startsWith(ct + '.bak')).join(' | '));
  }
  assert.deepStrictEqual([read(ct), read(ge)], before, 'nothing written into either');
  assert.ok(!r10Rules(proj).some((l) => /config\.toml|\.env/.test(l)), 'so no rule for either: ' + r10Rules(proj).join(' | '));
  assert.ok(/\?\? \.codex\/config\.toml/.test(gitStatus(proj)) && /\?\? \.gemini\/\.env/.test(gitStatus(proj)), 'git lists both: theirs');
});

test('many products known by their bytes in a folder renamed: one sentence, by folder with how many - not ninety names', () => {
  const { home, proj: old } = fixture();
  for (let i = 1; i <= 12; i++) mk(path.join(old, '.claude', 'commands', 'cmd-number-' + i + '.md'), '---\ndescription: command ' + i + '\n---\nDo thing ' + i + '\n');
  for (const p of ['gemini', 'codex', 'copilot']) P.syncPortability(home, old, { provider: p });
  const proj = old + '-renamed'; made.push(proj); fs.renameSync(old, proj);
  execFileSync('git', ['init', '-q'], { cwd: proj });
  const r = P.syncPortability(home, proj, { provider: 'copilot' });
  const SAME = /完全相同（專案資料夾改過名、搬過或複製過的話會這樣），當成看板的產物/;
  const said = [...r.degraded, ...r.skipped].filter((x) => SAME.test(x));
  assert.strictEqual(said.length, 1, 'one sentence: ' + said.length);
  const n = Number((/裡有 (\d+) 個檔的內容/.exec(said[0]) || [])[1]);
  assert.ok(n > 8, 'more than eight files in it: ' + said[0].slice(0, 200));
  assert.ok(/\/ \d+ 個/.test(said[0]) && !/cmd-number-1\.toml/.test(said[0]), 'by folder, with how many - no file names: ' + said[0]);
  const counts = [...said[0].matchAll(/\/ (\d+) 個/g)].map((m) => Number(m[1]));
  assert.strictEqual(counts.reduce((a, b) => a + b, 0), n, 'and the counts add up to the number said');
  assert.ok(said[0].length < 900, 'a sentence one can read: ' + said[0].length + ' characters');
});

// ---- review round 12
const R12_KEPT = (f, how) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，但還有看板寫進去的本機 MCP 設定（localsrv；') && x.includes('所以排除規則' + how) && /把這幾個本機 MCP 從 Claude 拿掉、對 Gemini 同步一次，看板會把它們從這個檔拿掉，也把這條排除規則拿掉/.test(x);
const R12_FREED = (f) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，看板把之前為它寫的排除規則從 .git/info/exclude 拿掉了');
const r12Of = (r, f) => [...r.degraded, ...r.skipped].filter((x) => x.startsWith(f + '：') || x.startsWith(f + ' '));
const r12Ruled = (proj) => r10Rules(proj).filter((l) => l === '/.gemini/settings.json').length;
const r12Listed = (proj) => /^\?\? \.gemini\/settings\.json$/m.test(gitStatus(proj));
const r12DropHook = (proj) => fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), '{}');
// (a variable whose name does not look like a secret's: its value goes into the settings file as it is - one named
// MY_TOKEN goes to .gemini/.env and the file holds a ${...} reference; a key can sit in args all the same)
const R12_LOCAL = (proj) => JSON.stringify({ projects: { [proj]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'], env: { TOK: R9_SECRET } } } } } });

test('review round 12: a settings file of the user\'s own that still holds a local MCP server the board wrote (a key in it) stays out of git when the private hooks go - said once, with a way back that works', () => {
  // their file was {} when the board came; a repo from the start
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, '{}\n');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), 'hook and local server merged in; out of git\'s sight');
    r12DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(JSON.parse(read(f)).mcpServers.localsrv && r10HoldsKey(f), 'the hook is out, the local server (its key) is still in the file');
    assert.strictEqual(r12Ruled(proj), 1, 'so the rule stays: ' + r10Rules(proj).join(' | '));
    assert.ok(!r12Listed(proj), 'and git does not list a file with a key in it: ' + gitStatus(proj));
    assert.strictEqual(r.degraded.filter(R12_KEPT(f, '留著')).length, 1, 'said, with the way back: ' + r12Of(r, f).join(' | '));
    assert.strictEqual(r12Of(r, f).length, 1, 'that one sentence only: ' + r12Of(r, f).join(' | '));
    for (const p of ['gemini', 'codex', 'gemini']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual(r12Of(r, f), [], p + ': once');
      assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), p + ': still out of git\'s sight');
    }
    // the hook back in, and out again: the file is spoken of again (the first time is not the last word on it)
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(/--command/.test(read(f)) && r12Ruled(proj) === 1 && !r12Listed(proj), 'the hook is back in the file; still out of git\'s sight');
    r12DropHook(proj);
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R12_KEPT(f, '留著')).length, 1, 'out again: said again: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'and still out of git\'s sight');
    // the way back the sentence gives: the local server out of Claude, a sync for Gemini
    mk(path.join(home, '.claude.json'), JSON.stringify({ projects: {} }));
    r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), 'a sync for another product leaves the Gemini file, and its rule, as they are');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(JSON.parse(read(f)), {}, 'the server is out: their file is what it was');
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'the rule goes, and it is said: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 0 && r12Listed(proj), 'git sees their file again');
    assert.ok(!r11Private(home).some((k) => samePathT(k, f)), 'off the record');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r12Of(r, f), [], 'nothing more is said of it');
  }
  // a server from the project's shared .mcp.json is in git's sight already: with the hooks gone nothing private is
  // left in their file - the rule goes, as in round 11, and nothing is said of a "local MCP"
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { sharedsrv: { command: 'node', args: ['s.js'] } } }));
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(JSON.parse(read(f)).mcpServers.sharedsrv && r10HoldsKey(f) && r12Ruled(proj) === 1, 'the shared server and the private hook are in their file; the rule is written');
    r12DropHook(proj);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(JSON.parse(read(f)).mcpServers.sharedsrv && !r10HoldsKey(f), 'the hook is out; the shared server stays');
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'the rule goes, and it is said: ' + r12Of(r, f).join(' | '));
    assert.ok(!r12Of(r, f).some((x) => /本機 MCP/.test(x)), 'a shared server is not called a local one');
    assert.ok(r12Ruled(proj) === 0 && r12Listed(proj), 'git sees their file again');
  }
  // the board made the file (no repo); the user adds a setting of their own; git init; then the hook goes
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    const f = path.join(proj, '.gemini', 'settings.json');
    P.syncPortability(home, proj, { provider: 'gemini' });
    const j = JSON.parse(read(f)); j.theme = 'mine'; fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
    P.syncPortability(home, proj, { provider: 'gemini' });
    execFileSync('git', ['init', '-q'], { cwd: proj });
    for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), 'out of git\'s sight after git init');
    r12DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), 'hook out: the key of the local server is still in it, and it is still out of git\'s sight: ' + gitStatus(proj));
    assert.strictEqual(r.degraded.filter(R12_KEPT(f, '留著')).length, 1, 'said: ' + r12Of(r, f).join(' | '));
    for (const p of ['gemini', 'codex']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual(r12Of(r, f), [], p + ': once');
      assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), p + ': still out of git\'s sight');
    }
  }
  // the same, the hook taken out BEFORE git init: the first sync after it - by any product - writes the rule
  for (const first of ['gemini', 'codex']) {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    const f = path.join(proj, '.gemini', 'settings.json');
    P.syncPortability(home, proj, { provider: 'gemini' });
    const j = JSON.parse(read(f)); j.theme = 'mine'; fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
    P.syncPortability(home, proj, { provider: 'gemini' });
    r12DropHook(proj);
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(f), first + ' first: the key of the local server is in it');
    execFileSync('git', ['init', '-q'], { cwd: proj });
    assert.ok(r12Listed(proj), first + ' first: git init shows it');
    let r = P.syncPortability(home, proj, { provider: first });
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), first + ' first: out of git\'s sight after one sync: ' + gitStatus(proj));
    assert.strictEqual(r12Of(r, f).length, 1, first + ' first: one sentence about it: ' + r12Of(r, f).join(' | '));
    assert.ok(/本機 MCP/.test(r12Of(r, f)[0]) && /\.git\/info\/exclude/.test(r12Of(r, f)[0]), first + ' first: it names what is private in the file and where the rule went: ' + r12Of(r, f)[0]);
    for (const p of ['gemini', 'codex']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.deepStrictEqual(r12Of(r, f), [], first + ' first, then ' + p + ': once');
      assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), first + ' first, then ' + p + ': still out of git\'s sight');
    }
  }
});

test('review round 12: a rule line the user wrote themselves for the same file is not the board\'s to take out - before the board came, added afterwards under a comment of their own (below the board\'s rules or above them), or appended to the end of the file', () => {
  const MINE = '# mine: never commit my gemini settings\n/.gemini/settings.json\n';
  for (const when of ['before', 'after', 'above', 'appended']) {
    const { home, proj } = fixture();
    mk(path.join(proj, '.claude', 'settings.local.json'), R10_HOOK());
    const f = path.join(proj, '.gemini', 'settings.json');
    mk(f, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    const ex = path.join(proj, '.git', 'info', 'exclude');
    if (when === 'before') fs.appendFileSync(ex, MINE);
    P.syncPortability(home, proj, { provider: 'gemini' });
    if (when === 'after') { assert.strictEqual(r12Ruled(proj), 1, 'the board wrote its rule'); fs.appendFileSync(ex, '\n' + MINE); }
    if (when === 'above') { assert.strictEqual(r12Ruled(proj), 1, 'the board wrote its rule'); fs.writeFileSync(ex, MINE + '\n' + read(ex)); assert.strictEqual(r12Ruled(proj), 2, 'theirs, then the board\'s'); }
    // (echo /.gemini/settings.json >> .git/info/exclude: the end of the file is the board's own run of rules)
    if (when === 'appended') { assert.strictEqual(r12Ruled(proj), 1, 'the board wrote its rule'); fs.appendFileSync(ex, (/\n$/.test(read(ex)) ? '' : '\n') + '/.gemini/settings.json\n'); assert.strictEqual(r12Ruled(proj), 2, 'the board\'s line and theirs'); }
    assert.ok(r10HoldsKey(f) && !r12Listed(proj), when + ': the hook is in, the file out of git\'s sight');
    r12DropHook(proj);
    for (const p of ['gemini', 'gemini', 'codex']) P.syncPortability(home, proj, { provider: p });
    assert.ok(!r10HoldsKey(f), when + ': the hook is out of their file');
    if (when !== 'appended') assert.ok(read(ex).replace(/\r\n/g, '\n').includes(MINE), when + ': their own comment and line are where they put them:\n' + read(ex));
    assert.strictEqual(r12Ruled(proj), 1, when + ': one line for the file - theirs; the board\'s is gone: ' + r10Rules(proj).join(' | '));
    assert.ok(!r12Listed(proj), when + ': so git still does not list it, as they wanted');
  }
});

test('review round 12: an empty config.toml of the user\'s own is theirs again, as it was, when the board\'s env leaves it; one the board made is taken away', () => {
  for (const body of ['', '\n\n', null]) {
    const { home, proj } = fixture();
    const local = path.join(proj, '.claude', 'settings.local.json');
    mk(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
    const f = path.join(proj, '.codex', 'config.toml');
    if (body !== null) mk(f, body);
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(read(f).includes(R11_BEGIN) && read(f).includes(R9_SECRET), JSON.stringify(body) + ': the env block is written');
    fs.writeFileSync(local, '{}');
    for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'codex' });
    if (body === null) assert.ok(!fs.existsSync(f), 'the board made it, nothing is left in it: gone');
    else { assert.ok(fs.existsSync(f), JSON.stringify(body) + ': their file is still there'); assert.strictEqual(read(f), body, JSON.stringify(body) + ': byte for byte what they made'); }
  }
  // the board made the file, then wrote it again when the env changed (it leaves a .bak before the second write to
  // its own file as well - a backup beside the file does not make it the user's): gone with the env
  {
    const { home, proj } = fixture();
    const local = path.join(proj, '.claude', 'settings.local.json');
    mk(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
    const f = path.join(proj, '.codex', 'config.toml');
    P.syncPortability(home, proj, { provider: 'codex' });
    mk(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET, OTHER_VAR: 'plain' } }));
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(/^OTHER_VAR = /m.test(read(f)) && fs.existsSync(f + '.bak'), 'rewritten; the board left a backup of its own first write');
    fs.writeFileSync(local, '{}');
    for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!fs.existsSync(f), 'the board made it, nothing is left in it: gone - backup or not');
  }
  // a file of theirs that had a setting in it when the board came; they take the setting out themselves, then the env
  // goes: nothing is left in it - but it was their file before the board, and it is not the board's to take away
  {
    const { home, proj } = fixture();
    const local = path.join(proj, '.claude', 'settings.local.json');
    mk(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
    const f = path.join(proj, '.codex', 'config.toml');
    mk(f, R11_OWN_TOML);
    P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(read(f).includes(R11_BEGIN) && read(f).startsWith(R11_OWN_TOML), 'their setting, then the env block');
    fs.writeFileSync(f, read(f).slice(R11_OWN_TOML.length));
    fs.writeFileSync(local, '{}');
    for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(fs.existsSync(f), 'their file is still there');
    assert.strictEqual(read(f).trim(), '', 'with nothing in it: ' + JSON.stringify(read(f).split(R9_SECRET).join('<KEY>')));
    assert.strictEqual(read(f + '.bak'), R11_OWN_TOML, 'and the backup of what it was is beside it');
  }
});

test('review round 12: a line of the user\'s own inside the board\'s env block - the file is left exactly as it is and it is said (a rewrite would drop that line under another table); out of the block again, the board writes as before', () => {
  const { home, proj } = fixture();
  const local = path.join(proj, '.claude', 'settings.local.json');
  mk(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  mk(path.join(home, '.claude.json'), R10_LOCAL(proj));   // (a table of the board's above the block: [mcp_servers.localsrv.env])
  const f = path.join(proj, '.codex', 'config.toml');
  P.syncPortability(home, proj, { provider: 'codex' });
  const first = read(f);
  assert.ok(first.includes('[mcp_servers.localsrv') && first.includes(R11_END), 'a server table and the env block');
  const MINE = 'EXTRA_MINE = "kept-by-me"\n';
  fs.writeFileSync(f, first.replace(R11_END, () => MINE + R11_END));
  const before = read(f);
  const SAID = (x) => x.includes(f) && /帶看板記號的 env 區塊中有 1 行不是看板寫的/.test(x) && /移到區塊外面/.test(x);
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(f), before, 'not a byte of it changed');
  assert.strictEqual(r.skipped.filter(SAID).length, 1, 'said: ' + r.skipped.join(' | ').split(R9_SECRET).join('<KEY>'));
  fs.writeFileSync(local, JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET, NEW_ONE: 'x' } }));
  r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.strictEqual(read(f), before, 'the env changed in Claude: still not a byte');
  assert.strictEqual(r.skipped.filter(SAID).length, 1, 'said for as long as it is so');
  fs.writeFileSync(f, before.replace(MINE, () => ''));
  r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!r.skipped.some(SAID), 'their line out of the block: nothing to say');
  const now = read(f);
  assert.ok(/^NEW_ONE = "x"$/m.test(now) && !now.includes('EXTRA_MINE') && now.split(R11_BEGIN).length === 2, 'and the block is rewritten with the new variable:\n' + now.split(R9_SECRET).join('<KEY>'));
  // a second marked block pasted under the board's (out of another project's file): its lines are not the board's
  // either - left as it is, and said, for as long as it is there
  fs.appendFileSync(f, R11_BEGIN + '\n[shell_environment_policy.set]\nB_ONLY = "from-another-project"\n' + R11_END + '\n');
  const pasted = read(f);
  for (let i = 0; i < 2; i++) {
    r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.strictEqual(read(f), pasted, 'a second block: not a byte changed (B_ONLY is not moved under the server\'s table)');
    assert.strictEqual(r.skipped.filter(SAID).length, 1, 'said: ' + r.skipped.join(' | ').split(R9_SECRET).join('<KEY>'));
  }
  fs.writeFileSync(f, now);
  r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(!r.skipped.some(SAID) && read(f) === now, 'the pasted block out again: nothing to say, nothing to change');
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
  assert.match(cop.providers.claude.reasons.join(' '), /官方的匯出只開給組織／企業擁有者，看板沒有接/);
  assert.ok(!/物理限制|也沒有看板能呼叫的匯出介面/.test(cop.providers.claude.reasons.join(' ')), 'not called a limit of nature: the export exists, for owners');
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

// ---- review round 13
// Which of the board's MCP entries in a settings file are the local ones (private to this folder, a key in them) is on
// the record from the moment they are written - it was told afterwards by name ("not a name in .mcp.json"), and a
// local server by the name of a shared one was taken for the shared one: the rule went, the key stayed.
const R13_SRV = () => ({ command: 'node', args: ['x.js'], env: { TOK: R9_SECRET } });
const r13Local = (home, proj, servers) => mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [proj]: { mcpServers: servers } } }));
const R13_OURS = '看板會把它們從這個檔拿掉，也把這條排除規則拿掉（那時檔裡只剩看板寫的設定、沒有你自己的內容的話，看板會照自己產物的做法繼續排除它，並說一聲）';
const R13_NOT_OURS = '看板會把它們從這個檔拿掉；排除這個檔的那條規則不是看板寫的（或看板認不出是自己寫的：看板寫的規則上面有一行它自己的註解），看板不會動它，到時要讓 git 看到這個檔，請自己把那一行從 .git/info/exclude 拿掉';
const R13_KEPT = (f, names, end) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，但還有看板寫進去的本機 MCP 設定（' + names + '；私人設定，可能含金鑰），所以排除規則留著，') && x.endsWith(end);
const R13_PRODUCT = (f, mcp) => (x) => x === f + '：裡面已經沒有 settings.local.json 的 hooks' + (mcp ? '、也沒有看板寫的本機 MCP 設定了' : ' 了') + '。這個檔現在只剩看板寫的設定（沒有你自己的內容），看板照自己產物的做法繼續把它排除在 git 之外，不會被 commit；要分享給團隊用 git add -f';
const R13_RULE_STAYS = (f, mcp) => (x) => x === f + '：裡面已經沒有 settings.local.json 的 hooks' + (mcp ? '、也沒有看板寫的本機 MCP 設定了' : ' 了') + '，但 .git/info/exclude 裡還有排除它的規則：排除這個檔的那條規則不是看板寫的（或看板認不出是自己寫的：看板寫的規則上面有一行它自己的註解），看板不會動它。要讓 git 看到這個檔，請自己把那一行拿掉';
const r13Servers = (f) => Object.keys(JSON.parse(read(f)).mcpServers || {}).sort();
// a project-scope plugin with one MCP server of its own ("kitsrv"): in no .mcp.json of the project, and not local
const r13Plugin = (home, proj) => {
  const root = path.join(home, 'plugins-cache', 'kit');
  mk(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit', version: '1.0.0' }));
  mk(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { kitsrv: { command: 'node', args: ['kit.js'] } } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'kit@m': [{ scope: 'project', projectPath: proj, installPath: root, version: '1.0.0' }] } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'kit@m': true } }));
};
// -> a project that is a repo, the private hook and whatever o names merged into .gemini/settings.json (body: what it held before)
const r13Start = (o = {}) => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify(Object.assign(JSON.parse(R10_HOOK()), o.localSettings || {})));
  if (o.local) r13Local(home, proj, o.local);
  if (o.mcpJson) mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: o.mcpJson }));
  if (o.plugin) r13Plugin(home, proj);
  const f = path.join(proj, '.gemini', 'settings.json');
  if (o.body !== null) mk(f, o.body === undefined ? '{}\n' : o.body);
  execFileSync('git', ['init', '-q'], { cwd: proj });
  if (o.before) o.before(proj);
  for (let i = 0; i < 2; i++) P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(/--command/.test(read(f)) && r12Ruled(proj) >= 1 && !r12Listed(proj), 'the private hook is in the file; out of git\'s sight');
  return { home, proj, f };
};
const r13DropHook = (proj, keep) => fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify(keep || {}));
const r13Quiet = (home, proj, f, ruled, word) => { for (const p of ['gemini', 'codex', 'gemini']) { const r = P.syncPortability(home, proj, { provider: p }); assert.deepStrictEqual(r12Of(r, f), [], word + ', ' + p + ': nothing more is said of it'); assert.strictEqual(r12Ruled(proj), ruled, word + ', ' + p + ': the rule as it was'); assert.deepStrictEqual(r10KeyFilesSeen(proj), [], word + ', ' + p + ': no file with a key in git\'s sight'); } };

test('review round 13: a local MCP server is known by where it came from, not by its name - one that goes by the name of a shared server keeps the file out of git, a plugin\'s server does not', () => {
  // the same name in .mcp.json, rejected in Claude (disabledMcpjsonServers): only the local one is written
  {
    const { home, proj, f } = r13Start({ local: { github: R13_SRV() }, mcpJson: { github: { command: 'npx', args: ['gh-mcp'] } }, localSettings: { disabledMcpjsonServers: ['github'] } });
    assert.deepStrictEqual(r13Servers(f), ['github']); assert.ok(r10HoldsKey(f));
    r13DropHook(proj, { disabledMcpjsonServers: ['github'] });
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!/--command/.test(read(f)) && r10HoldsKey(f), 'the hook is out; the local server, its key, is still in the file');
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'github', R13_OURS)).length, 1, 'kept, and said: ' + r12Of(r, f).join(' | '));
    assert.strictEqual(r12Of(r, f).length, 1, r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'the rule stays: ' + gitStatus(proj));
    assert.deepStrictEqual(r10KeyFilesSeen(proj), []);
    r13Quiet(home, proj, f, 1, 'rejected in .mcp.json');
  }
  // the same name comes into .mcp.json afterwards (a git pull)
  {
    const { home, proj, f } = r13Start({ local: { github: R13_SRV() } });
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'github', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['gh-mcp'] } } }));
    for (const p of ['codex', 'copilot', 'gemini', 'gemini']) {
      r = P.syncPortability(home, proj, { provider: p });
      assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), p + ': the key is in the file, the file out of git\'s sight: ' + gitStatus(proj));
      assert.deepStrictEqual(r10KeyFilesSeen(proj), [], p);
      assert.deepStrictEqual(r12Of(r, f), [], p + ': said once');
    }
    assert.deepStrictEqual(r13Servers(f), ['github', 'github-2'], 'the shared one came in beside it, under another name');
    // the way back still works: the local one out of Claude - the shared one takes the name, nothing private is left
    r13Local(home, proj, {});
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!r10HoldsKey(f) && r13Servers(f).length >= 1, 'the key is out of the file: ' + r13Servers(f));
    assert.strictEqual(r.degraded.filter(R13_PRODUCT(f, true)).length, 1, 'nothing of theirs in it (it was {}): the board\'s own product, said: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj));
    r13Quiet(home, proj, f, 1, 'after the way back');
  }
  // both from the start: the sentence names the local one - not the shared one, which was renamed to stand beside it
  {
    const { home, proj, f } = r13Start({ local: { github: R13_SRV() }, mcpJson: { github: { command: 'npx', args: ['gh-mcp'] } } });
    assert.deepStrictEqual(r13Servers(f), ['github', 'github-2']);
    r13DropHook(proj);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'github', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
    assert.ok(!r12Of(r, f).some((x) => /github-2/.test(x)), 'the shared one is not called local');
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj));
    assert.deepStrictEqual(JSON.parse(read(P.statePaths(home).manifestFile)).mcp[f].local, ['github'], 'on the record: which came from the local scope');
  }
  // a plugin's server is in no .mcp.json and is not local: a file of the user's own (a setting of theirs in it) is theirs again
  {
    const { home, proj, f } = r13Start({ plugin: true, body: R11_OWN_JSON });
    assert.deepStrictEqual(r13Servers(f), ['kitsrv']);
    r13DropHook(proj);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!r12Of(r, f).some((x) => /本機 MCP/.test(x)), 'a plugin\'s server is not called a local one: ' + r12Of(r, f).join(' | '));
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'the rule goes, and it is said: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 0 && r12Listed(proj) && !r10HoldsKey(f), 'git sees their file again, no key in it');
    assert.deepStrictEqual(JSON.parse(read(P.statePaths(home).manifestFile)).mcp[f].local, [], 'on the record: none of them is local');
  }
  // a local server and a plugin's by one name: the local one is named, alone; with it gone the plugin's is all there is
  {
    const { home, proj, f } = r13Start({ plugin: true, local: { kitsrv: R13_SRV() } });
    assert.deepStrictEqual(r13Servers(f), ['kit-kitsrv', 'kitsrv']);
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'kitsrv', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
    r13Local(home, proj, {});
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r13Servers(f), ['kitsrv']); assert.ok(!r10HoldsKey(f), 'the plugin\'s server has its name back; the key is gone');
    assert.strictEqual(r.degraded.filter(R13_PRODUCT(f, true)).length, 1, r12Of(r, f).join(' | '));
    assert.strictEqual(r12Of(r, f).length, 1, r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'in git\'s sight at no time');
    r13Quiet(home, proj, f, 1, 'the plugin\'s server alone');
  }
});

test('review round 13: what the sentence promises of the exclude rule is what is done - a rule of the board\'s goes whoever made the file, one that is not the board\'s is said to stay', () => {
  const exclude = (proj) => path.join(proj, '.git', 'info', 'exclude');
  // the board made the file; the user added a setting of their own; the hook goes, then the local server
  {
    const { home, proj, f } = r13Start({ local: { localsrv: R13_SRV() }, body: null });
    const j = JSON.parse(read(f)); j.theme = 'mine'; fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
    P.syncPortability(home, proj, { provider: 'gemini' });
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'localsrv', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
    r13Local(home, proj, {});
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(JSON.parse(read(f)), { theme: 'mine' }, 'their setting is all that is left in it');
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'as promised: the rule goes, and it is said: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 0 && r12Listed(proj), 'git sees their file: ' + r10Rules(proj).join(' | '));
    assert.ok(!r11Private(home).some((k) => samePathT(k, f)), 'off the record');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r12Of(r, f), []); assert.strictEqual(r12Ruled(proj), 0, 'and it is not written again');
  }
  // the rule was the user's own, written before the board came: nothing is promised of it, it stays, said once
  {
    const { home, proj, f } = r13Start({ local: { localsrv: R13_SRV() }, before: (p) => fs.appendFileSync(exclude(p), '# my own\n/.gemini/settings.json\n') });
    assert.strictEqual(r12Ruled(proj), 1, 'no second rule was written beside theirs');
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'localsrv', R13_NOT_OURS)).length, 1, 'not promised to go: ' + r12Of(r, f).join(' | '));
    r13Local(home, proj, {});
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(JSON.parse(read(f)), {});
    assert.strictEqual(r.degraded.filter(R13_RULE_STAYS(f, true)).length, 1, r12Of(r, f).join(' | '));
    assert.ok(read(exclude(proj)).includes('# my own\n/.gemini/settings.json\n') && r12Ruled(proj) === 1, 'their rule is as they wrote it');
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r12Of(r, f), [], 'once');
  }
  // the board's rule, its comment line taken away by the user since: not known as the board's any more - left, and said
  // (a local server goes only into a file that was {} or the board's own: one with a setting of the user's is left alone)
  {
    const { home, proj, f } = r13Start({ local: { localsrv: R13_SRV() } });
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'localsrv', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
    fs.writeFileSync(exclude(proj), read(exclude(proj)).split('\n').filter((l) => !l.startsWith('# session-board-portability')).join('\n'));
    r13Local(home, proj, {});
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(JSON.parse(read(f)), {});
    assert.strictEqual(r.degraded.filter(R13_RULE_STAYS(f, true)).length, 1, 'not taken, and said so: ' + r12Of(r, f).join(' | '));
    assert.strictEqual(r12Ruled(proj), 1);
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r12Of(r, f), [], 'once');
  }
  // a file that was {} and now holds only shared servers the board wrote: the board's product on any sync - the rule is
  // not taken out to be written back by the next one
  {
    const { home, proj, f } = r13Start({ mcpJson: { sharedsrv: { command: 'node', args: ['s.js'] } } });
    r13DropHook(proj);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(JSON.parse(read(f)), { mcpServers: JSON.parse(read(f)).mcpServers }); assert.deepStrictEqual(r13Servers(f), ['sharedsrv']);
    assert.strictEqual(r.degraded.filter(R13_PRODUCT(f, false)).length, 1, r12Of(r, f).join(' | '));
    assert.strictEqual(r12Of(r, f).length, 1, r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj));
    r13Quiet(home, proj, f, 1, 'only the board\'s entries');
  }
});

test('review round 13: a record from before the board kept which servers were local cannot tell - the rule stays and the sentence says so, until a sync for Gemini writes the record anew', () => {
  const stripLocal = (home, f) => { const mf = P.statePaths(home).manifestFile, m = JSON.parse(read(mf)); assert.ok(Array.isArray(m.mcp[f].local), 'the record has the list'); delete m.mcp[f].local; fs.writeFileSync(mf, JSON.stringify(m)); };
  const UNSURE = (f, names) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，但還有看板寫進去的 MCP 設定（' + names + '；這份紀錄是看板升版前留下的，分不出其中哪些是只記在你這台電腦的本機 MCP，可能含金鑰），所以排除規則留著，')
    && x.endsWith('要讓它回到 git：對 Gemini 同步一次，看板會重新記下每一個的來源，裡面還有本機 MCP 的話會再說是哪幾個、沒有的話就把這條排除規則拿掉（那時檔裡只剩看板寫的設定、沒有你自己的內容的話，看板會照自己產物的做法繼續排除它，並說一聲）');
  // (the MCP part of a sync leaves everything as it is while a source cannot be read - .mcp.json half-edited - so the
  // old record is still the record when the hooks part takes the private hook out)
  for (const kind of ['local', 'plugin']) {
    const { home, proj, f } = r13Start(kind === 'local' ? { local: { localsrv: R13_SRV() } } : { plugin: true, body: R11_OWN_JSON });
    const name = kind === 'local' ? 'localsrv' : 'kitsrv';
    stripLocal(home, f);
    mk(path.join(proj, '.mcp.json'), '{ "mcpServers": ');
    r13DropHook(proj);
    let r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!/--command/.test(read(f)) && r13Servers(f).includes(name), kind + ': the hook is out, the server still in the file');
    assert.strictEqual(r.degraded.filter(UNSURE(f, name)).length, 1, kind + ': ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), kind + ': the rule stays');
    r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!r12Of(r, f).some(UNSURE(f, name)) && r12Ruled(proj) === 1, kind + ': once');
    fs.rmSync(path.join(proj, '.mcp.json'));
    r = P.syncPortability(home, proj, { provider: 'gemini' });
    if (kind === 'local') {
      assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'localsrv', R13_OURS)).length, 1, 'now it can tell: said, with the name: ' + r12Of(r, f).join(' | '));
      assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj) && r10HoldsKey(f));
    } else {
      assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'now it can tell: none is local - the rule goes: ' + r12Of(r, f).join(' | '));
      assert.ok(r12Ruled(proj) === 0 && r12Listed(proj) && !r10HoldsKey(f));
    }
  }
});

test('review round 13: a sync that changes nothing leaves .gemini/.env as it is - the MCP secrets block and the settings env block do not change places on every sync', () => {
  const { home, proj } = fixture();
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_API_TOKEN: R9_SECRET } }));
  mk(path.join(home, '.claude.json'), R10_LOCAL(proj));   // (MY_TOKEN: a name like a secret's - its value goes to .gemini/.env)
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { sharedsrv: { command: 'node', args: ['s.js'] } } }));
  execFileSync('git', ['init', '-q'], { cwd: proj });
  for (let k = 0; k < 2; k++) for (const p of ['codex', 'gemini', 'copilot']) P.syncPortability(home, proj, { provider: p });
  const env = path.join(proj, '.gemini', '.env');
  const text = read(env);
  assert.ok(text.includes('mcp env begin') && text.includes('settings env begin') && text.split(R9_SECRET).length === 3, 'both blocks are in the file, a key in each');
  // (the time of a write is told apart from no write by a time set in the past)
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(env, old, old);
  const before = fs.statSync(env).mtimeMs;
  for (const p of ['gemini', 'codex', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider: p });
    assert.strictEqual(read(env), text, p + ': the same bytes');
    assert.strictEqual(fs.statSync(env).mtimeMs, before, p + ': not written again');
    assert.ok(!r.synced.some((x) => samePathT(x, env)), p + ': not on the list of what was written');
    assert.deepStrictEqual(r.degraded.filter((x) => x.startsWith('專案目的地裡看板產生的檔案已寫入 .git/info/exclude')), [], p + ': "written into the exclude file" is not said of a sync that wrote nothing');
  }
  // a value changed is still written: the block is replaced where... at the end, as before
  mk(path.join(home, '.claude.json'), R10_LOCAL(proj).split(R9_SECRET).join(R9_SECRET + '-2'));
  P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(read(env).includes(R9_SECRET + '-2') && read(env).split('mcp env begin').length === 2, 'the new value is in, one block of it');
  const again = read(env); fs.utimesSync(env, old, old); const t2 = fs.statSync(env).mtimeMs;
  P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(read(env) === again && fs.statSync(env).mtimeMs === t2, 'and the next sync leaves it');
});

test('review round 13: a local MCP server (a key in it) is not written into a file of the user\'s own that git can see, whatever else of the board\'s is in that file already', () => {
  const SKIP = (word, dest) => (x) => x === 'MCP 本機專案（localsrv）→ ' + word + '：目的地 ' + dest + ' 是手寫的、看板不擁有它，本機私人的設定不寫進去（也不把你的檔案 git 排除），跳過';
  let written = null;   // the local server's entry as the board writes it, and its hash on the record
  for (const repo of [true, false]) {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { sharedsrv: { command: 'node', args: ['s.js'] } } }));
    const g = path.join(proj, '.gemini', 'settings.json'), c = path.join(proj, '.codex', 'config.toml');
    mk(g, R11_OWN_JSON); mk(c, R11_OWN_TOML);
    if (repo) execFileSync('git', ['init', '-q'], { cwd: proj });
    for (const p of ['gemini', 'codex']) P.syncPortability(home, proj, { provider: p });
    assert.ok(JSON.parse(read(g)).mcpServers.sharedsrv && /sharedsrv/.test(read(c)), 'the shared server is in both files of theirs, beside their own settings');
    if (repo) assert.ok(!r10Rules(proj).some((l) => l === '/.gemini/settings.json' || l === '/.codex/config.toml'), 'their files are not excluded: ' + r10Rules(proj).join(' | '));
    // now a local server, a key in its env
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    for (let k = 0; k < 2; k++) for (const [p, word, dest] of [['gemini', 'Gemini', g], ['codex', 'Codex', c]]) {
      const r = P.syncPortability(home, proj, { provider: p });
      assert.ok(!r10HoldsKey(g) && !r10HoldsKey(c), p + ': no key in either file (repo: ' + repo + ')');
      assert.ok(!/localsrv/.test(read(g)) && !/localsrv/.test(read(c)), p + ': the local server is in neither');
      assert.ok(JSON.parse(read(g)).mcpServers.sharedsrv && JSON.parse(read(g)).theme === 'mine' && read(c).startsWith(R11_OWN_TOML) && /sharedsrv/.test(read(c)), p + ': what was there stays');
      assert.strictEqual(r.skipped.filter(SKIP(word, dest)).length, 1, p + ': said: ' + r.skipped.join(' | '));
      if (repo) assert.deepStrictEqual(r10KeyFilesSeen(proj), [], p + ': nothing with a key in git\'s sight');
    }
  }
  // a file the board made, a setting of the user's added later: it is on the board's record of what it keeps out of
  // git, and under its rule - the local server still goes in
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { sharedsrv: { command: 'node', args: ['s.js'] } } }));
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'gemini' });
    const g = path.join(proj, '.gemini', 'settings.json');
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'the board made it and keeps it out of git');
    const j = JSON.parse(read(g)); j.theme = 'mine'; fs.writeFileSync(g, JSON.stringify(j, null, 2) + '\n');
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(r10HoldsKey(g) && JSON.parse(read(g)).mcpServers.localsrv && JSON.parse(read(g)).theme === 'mine', 'the local server is written beside their setting');
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'and the file is still out of git\'s sight');
    assert.deepStrictEqual(r10KeyFilesSeen(proj), []);
    written = { entry: JSON.parse(read(g)).mcpServers.localsrv, hash: JSON.parse(read(P.statePaths(home).manifestFile)).mcp[g].names.localsrv };
    assert.ok(written.entry && typeof written.hash === 'string' && written.hash);
  }
  // one written there by a version before this: taken out again by the next sync
  {
    const { home, proj } = fixture();
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { sharedsrv: { command: 'node', args: ['s.js'] } } }));
    const g = path.join(proj, '.gemini', 'settings.json'); mk(g, R11_OWN_JSON);
    execFileSync('git', ['init', '-q'], { cwd: proj });
    P.syncPortability(home, proj, { provider: 'gemini' });
    // (as the version before wrote it: the entry in the file, its hash on the record of what the board owns there)
    const j = JSON.parse(read(g)); j.mcpServers.localsrv = written.entry; fs.writeFileSync(g, JSON.stringify(j, null, 2) + '\n');
    const mf = P.statePaths(home).manifestFile, m = JSON.parse(read(mf));
    m.mcp[g].names.localsrv = written.hash; delete m.mcp[g].local; fs.writeFileSync(mf, JSON.stringify(m));
    mk(path.join(home, '.claude.json'), R12_LOCAL(proj));
    assert.ok(r10HoldsKey(g) && r12Listed(proj), 'a key in their file, in git\'s sight');
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!r10HoldsKey(g) && !JSON.parse(read(g)).mcpServers.localsrv, 'out again');
    assert.ok(JSON.parse(read(g)).mcpServers.sharedsrv && JSON.parse(read(g)).theme === 'mine', 'the rest as it was');
  }
});

test('review round 13: the record kept of a folder that is gone does not make a new project\'s hand-written config file a place for a local MCP server (a key in it)', () => {
  const secret = 'FAKESECRET-not-a-real-key';
  const { home, proj: a } = fixture();
  execFileSync('git', ['init', '-q'], { cwd: a });
  mk(path.join(a, '.mcp.json'), JSON.stringify({ mcpServers: { fs: { command: 'npx', args: ['fs'] } } }, null, 2));
  mk(path.join(home, '.claude.json'), JSON.stringify({ projects: { [a]: { mcpServers: { localsrv: { command: 'node', args: ['x.js'], env: { TOK: secret } } } } } }));
  for (const p of ['codex', 'gemini', 'copilot']) P.syncPortability(home, a, { provider: p });
  const ct = path.join(a, '.codex', 'config.toml'), gs = path.join(a, '.gemini', 'settings.json');
  assert.ok(read(ct).includes(secret) && read(gs).includes(secret), 'the board made both, the local server in them');
  fs.rmSync(a, { recursive: true, force: true });
  const other = tmp(); mk(path.join(other, 'CLAUDE.md'), '# other\n'); execFileSync('git', ['init', '-q'], { cwd: other });
  for (const p of ['codex', 'gemini', 'copilot']) P.syncPortability(home, other, { provider: p });
  const man = JSON.parse(read(P.statePaths(home).manifestFile));
  const rec = Object.entries(man.private || {}).find(([k]) => samePathT(k, gs));
  assert.ok(rec && rec[1].gone === true, 'the folder gone: the record of its config file is kept, marked gone');
  assert.ok(Object.entries(man.mcp || {}).some(([k, m]) => samePathT(k, gs) && m && m.names && Object.keys(m.names).length), 'and the list of what the board had written into it is still on record');
  // a new project at that path, its config files written by hand; the local server is still set for the path
  mk(path.join(a, 'CLAUDE.md'), '# a new one\n'); execFileSync('git', ['init', '-q'], { cwd: a });
  mk(ct, R11_OWN_TOML); mk(gs, R11_OWN_JSON);
  for (const p of ['codex', 'gemini']) {
    const r = P.syncPortability(home, a, { provider: p });
    const f = p === 'codex' ? ct : gs;
    assert.ok(!read(ct).includes(secret) && !read(gs).includes(secret), p + ': the key is in neither of the user\'s files');
    assert.ok(r.skipped.some((x) => /MCP 本機專案（localsrv）/.test(x) && x.includes(f) && /是手寫的、看板不擁有它，本機私人的設定不寫進去/.test(x)), p + ': and it is said: ' + r.skipped.filter((x) => /本機專案/.test(x)).join(' | '));
  }
  assert.deepStrictEqual([read(ct), read(gs)], [R11_OWN_TOML, R11_OWN_JSON], 'untouched');
  assert.ok(!r10Rules(a).some((l) => /config\.toml|settings\.json/.test(l)), 'no rule for either: ' + r10Rules(a).join(' | '));
});

// ---- review round 14 ----
const R14_STRAY = (f, names) => (x) => x.startsWith(f + '：裡面已經沒有 settings.local.json 的 hooks 了，但還有 MCP 設定（' + names + '）不在看板對這個資料夾的紀錄上（')
  && x.includes('排除這個檔的規則是看板寫的，所以留著，git 不會列出這個檔、不會被 commit') && x.endsWith('或把那幾個 MCP 設定從檔裡拿掉、再同步一次，看板會把這條排除規則拿掉（那時檔裡只剩看板寫的設定、沒有你自己的內容的話，看板會照自己產物的做法繼續排除它，並說一聲）');
// -> the board made .gemini/settings.json (the private hook and a local server, a key in it); the user added a setting of their own
const r14Made = () => {
  const s = r13Start({ local: { localsrv: R13_SRV() }, body: null });
  const j = JSON.parse(read(s.f)); j.theme = 'mine'; fs.writeFileSync(s.f, JSON.stringify(j, null, 2) + '\n');
  P.syncPortability(s.home, s.proj, { provider: 'gemini' });
  assert.ok(r10HoldsKey(s.f) && r12Ruled(s.proj) === 1 && !r12Listed(s.proj), 'made + theme: the key is in the file, out of git\'s sight');
  return s;
};
// the hooks go, with the board holding no record of what it wrote into this file: the rule stays, said once
const r14HooksGo = (home, proj, word) => {
  const f = path.join(proj, '.gemini', 'settings.json');
  P.syncPortability(home, proj, { provider: 'gemini' });
  r13DropHook(proj);
  const r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(r10HoldsKey(f), word + ': the local server the board wrote is still in the file, key and all');
  assert.deepStrictEqual(r10KeyFilesSeen(proj), [], word + ': and no file with a key is in git\'s sight');
  assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), word + ': the rule stays: ' + r10Rules(proj).join(' | '));
  assert.strictEqual(r.degraded.filter(R14_STRAY(f, 'localsrv')).length, 1, word + ': said: ' + r12Of(r, f).join(' | '));
  assert.ok(!r.degraded.some(R12_FREED(f)), word + ': and nothing says the rule went');
  r13Quiet(home, proj, f, 1, word + ', afterwards');
  return f;
};

test('review round 14: the hooks go from a file the board holds no record of having written into (the folder renamed, the record lost, another home) - the rule stays over the MCP entries left in it, said once, and both ways out do as said', () => {
  // the folder renamed: the local server stays set for the old path, nothing names it here
  {
    const { home, proj } = r14Made();
    const proj2 = proj + '-2'; fs.renameSync(proj, proj2); made.push(proj2);
    const f = r14HooksGo(home, proj2, 'renamed');
    // way out: the entries taken out of the file by hand - any sync then takes the rule out, as said
    fs.writeFileSync(f, R11_OWN_JSON);
    const r = P.syncPortability(home, proj2, { provider: 'codex' });
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'the entries gone: the rule goes, and it is said: ' + r12Of(r, f).join(' | '));
    assert.ok(r.degraded.find(R12_FREED(f)).endsWith('git 會照原本的樣子看到它'), 'nothing off the record left in it: nothing more is said');
    assert.ok(r12Ruled(proj2) === 0 && r12Listed(proj2) && read(f) === R11_OWN_JSON, 'git sees their file, as it is');
    const again = P.syncPortability(home, proj2, { provider: 'gemini' });
    assert.ok(r12Ruled(proj2) === 0 && r12Of(again, f).length === 0, 'and that is the end of it: ' + r12Of(again, f).join(' | '));
  }
  // the record lost while the hook is in; the local server gone from Claude too (nothing names it any more)
  {
    const { home, proj } = r14Made();
    fs.rmSync(P.statePaths(home).manifestFile, { force: true });
    r13Local(home, proj, {});
    const f = r14HooksGo(home, proj, 'record lost');
    // way out: the user takes the rule out themselves - it is not written back
    const ex = path.join(proj, '.git', 'info', 'exclude');
    const lines = read(ex).split('\n'); const i = lines.indexOf('/.gemini/settings.json'); assert.ok(i > 0 && lines[i - 1].startsWith('#'), 'the board\'s rule, under its comment line');
    lines.splice(i - 1, 2); fs.writeFileSync(ex, lines.join('\n'));
    for (const p of ['gemini', 'codex']) { P.syncPortability(home, proj, { provider: p }); assert.strictEqual(r12Ruled(proj), 0, p + ': the rule they took out is not written back'); }
    assert.ok(!r11Private(home).some((k) => samePathT(k, f)), 'off the record');
  }
  // the project used from another home: no record there, and no local server set there
  {
    const { proj } = r14Made();
    const homeB = tmp(); mk(path.join(homeB, '.claude', 'CLAUDE.md'), '# another account\n');
    const f = r14HooksGo(homeB, proj, 'another home');
    // the board's comment line over the rule is taken out: the rule is no longer one the board knows for its own -
    // it stays, said once, and the sentence does not say the board had a local server of its own in the file
    // (round 15: it said "and none of the board's local MCP either" of entries it had just called not on its record)
    const ex = path.join(proj, '.git', 'info', 'exclude');
    const lines = read(ex).split('\n'); const i = lines.indexOf('/.gemini/settings.json'); assert.ok(i > 0 && lines[i - 1].startsWith('#'));
    lines.splice(i - 1, 1); fs.writeFileSync(ex, lines.join('\n'));
    const r = P.syncPortability(homeB, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R13_RULE_STAYS(f, false)).length, 1, 'said of a rule that is not the board\'s to take: ' + r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 1 && !r12Listed(proj), 'and it stays');
  }
  // against that: a rule this record's own sync wrote, for the hooks, over a file of the user's that git saw - with an
  // MCP entry of their own in it - goes with the hooks, as before
  {
    const body = JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['mine.js'] } }, theme: 'mine' }, null, 2) + '\n';
    const { home, proj, f } = r13Start({ body });
    r13DropHook(proj);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'their own file, their own entry: the rule the board wrote for the hooks goes: ' + r12Of(r, f).join(' | '));
    // (round 15) ... and the sentence names the entries the board has no record of: a key may be in one, and git sees the file again
    assert.ok(r.degraded.find(R12_FREED(f)).endsWith('git 會照原本的樣子看到它。裡面有不在看板紀錄上的 MCP 設定（mine；你自己寫的，或看板在紀錄不見、資料夾改名之前寫進去的），可能含金鑰，commit 前請自己確認'), r12Of(r, f).join(' | '));
    assert.ok(r12Ruled(proj) === 0 && r12Listed(proj) && read(f) === body, 'and the file is as they wrote it, in git\'s sight');
  }
});

test('review round 14: a settings file that cannot be read on the sync after the local server left Claude - the record keeps which entries were local, and the rule stays until the entry is out', () => {
  const { home, proj, f } = r14Made();
  r13DropHook(proj);
  let r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.strictEqual(r.degraded.filter(R13_KEPT(f, 'localsrv', R13_OURS)).length, 1, r12Of(r, f).join(' | '));
  const good = read(f);
  fs.writeFileSync(f, good.slice(0, -3));   // half-edited
  r13Local(home, proj, {});
  P.syncPortability(home, proj, { provider: 'gemini' });
  const rec = Object.entries(JSON.parse(read(P.statePaths(home).manifestFile)).mcp || {}).find(([k]) => samePathT(k, f));
  assert.deepStrictEqual(rec && rec[1].local, ['localsrv'], 'the names were kept as they were - and which of them was local');
  fs.writeFileSync(f, good);   // repaired
  for (const p of ['codex', 'copilot']) {
    r = P.syncPortability(home, proj, { provider: p });
    assert.ok(r10HoldsKey(f) && r12Ruled(proj) === 1 && !r12Listed(proj), p + ': the key is still in the file, and the rule is still there');
    assert.ok(!r.degraded.some(R12_FREED(f)), p + ': nothing says the rule went');
    assert.deepStrictEqual(r10KeyFilesSeen(proj), [], p + ': no file with a key in git\'s sight');
  }
  r = P.syncPortability(home, proj, { provider: 'gemini' });
  assert.ok(!r10HoldsKey(f) && JSON.parse(read(f)).theme === 'mine', 'a sync for Gemini takes the entry out');
  assert.strictEqual(r.degraded.filter(R12_FREED(f)).length, 1, 'and then the rule, as promised: ' + r12Of(r, f).join(' | '));
  assert.ok(r12Ruled(proj) === 0 && r12Listed(proj), 'git sees their file');
});

// ---- review round 16 ----
// A .gitignore of the project's own that brings a file back in (`!*.toml`, `!.env`) ranks above .git/info/exclude: the
// board's rule for a file it writes private values into does not hold there. Measured: the key of a local MCP server,
// and the values of settings.local.json's env, were written all the same and git status listed the files; the report
// said so in one sentence, and in another that "git status will not list them". Asked before the write now.
const R16_NEGATE = '!*.toml\n!.env\n!settings.json\n';
const R16_WHY = '沒辦法排除在 git 之外（專案的 .gitignore 有規則把它加回來）';
const r16Proj = (ignore) => {
  const home = tmp(), proj = tmp();
  execFileSync('git', ['init', '-q'], { cwd: proj });
  mk(path.join(proj, 'CLAUDE.md'), '# proj\n');
  if (ignore) mk(path.join(proj, '.gitignore'), ignore);
  return { home, proj };
};
// commits the files named: what git then holds as it is (the name and mail given on the command line, no config written)
const r16Commit = (proj, ...files) => {
  execFileSync('git', ['add', '-f', '--', ...files], { cwd: proj });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', 'commit', '-q', '-m', 'x', '--', ...files], { cwd: proj });
};
// every file git lists that holds the key (not the sources themselves)
const r16Seen = (proj) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: proj, encoding: 'utf8' }).split('\n').filter(Boolean)
  .map((l) => l.slice(3).replace(/^"|"$/g, '')).filter((rel) => !rel.startsWith('.claude/') && (() => { try { return read(path.join(proj, rel)).includes(R9_SECRET); } catch (e) { return false; } })());
// (a name that reads as a secret's: Gemini's value then goes to .gemini/.env, by reference from settings.json)
const R16_SRV = () => ({ command: 'node', args: ['x.js'], env: { MY_TOKEN: R9_SECRET } });
const r16Has = (f) => { try { return read(f).includes(R9_SECRET); } catch (e) { return false; } };

test('review round 16: a .gitignore that brings the destination back in - a local MCP server (a key in it) is not written where git lists it', () => {
  // the rule is there from the start: nothing of the key in git's sight, on any sync, and a sentence that says why
  {
    const { home, proj } = r16Proj(R16_NEGATE);
    r13Local(home, proj, { localsrv: R16_SRV() });
    for (let pass = 1; pass <= 2; pass++) for (const provider of ['codex', 'gemini']) {
      const r = P.syncPortability(home, proj, { provider });
      assert.deepStrictEqual(r16Seen(proj), [], provider + ' pass ' + pass + ': no file git lists holds the key');
      const dest = provider === 'codex' ? path.join(proj, '.codex', 'config.toml') : path.join(proj, '.gemini', 'settings.json');
      assert.ok(r.skipped.includes('MCP 本機專案（localsrv）→ ' + (provider === 'codex' ? 'Codex' : 'Gemini') + '：目的地 ' + dest + ' ' + R16_WHY + '，本機私人的設定不寫進去（git 看得到這個檔，可能被 commit），跳過'),
        provider + ' pass ' + pass + ': said, with the reason: ' + r.skipped.filter((x) => x.includes('localsrv')).join(' | '));
      assert.ok(![path.join(proj, '.codex', 'config.toml'), path.join(proj, '.gemini', 'settings.json'), path.join(proj, '.gemini', '.env')].some(r16Has), provider + ': the key is in none of the three');
    }
    // the ledger asks the same question the sync does: it does not call the server carried
    for (const p of ['codex', 'gemini']) {
      const row = A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'localsrv');
      assert.ok(row, 'the ledger has the server');
      assert.strictEqual(row.providers[p].status, 'blocked', p + ': not carried, in the ledger too');
      assert.ok(row.providers[p].reasons.some((x) => x.includes(R16_WHY + '，本機私人的設定不寫進去')), p + ': ' + row.providers[p].reasons.join(' | '));
    }
  }
  // the control: no such rule - the key is written, and git lists none of it (so the test above is not green for nothing)
  {
    const { home, proj } = r16Proj('');
    r13Local(home, proj, { localsrv: R16_SRV() });
    for (const provider of ['codex', 'gemini']) P.syncPortability(home, proj, { provider });
    assert.ok(r16Has(path.join(proj, '.codex', 'config.toml')) && r16Has(path.join(proj, '.gemini', '.env')), 'without the rule the key is in the two files');
    assert.deepStrictEqual(r16Seen(proj), [], 'and git lists neither');
    assert.strictEqual(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'localsrv').providers.codex.status !== 'blocked', true, 'the ledger: carried');
  }
  // only the .env comes back in: the server is in settings.json (a reference, no value), the value in the board's
  // own state and not in a .env git lists
  {
    const { home, proj } = r16Proj('!.env\n');
    r13Local(home, proj, { localsrv: R16_SRV() });
    for (let pass = 1; pass <= 2; pass++) {
      const r = P.syncPortability(home, proj, { provider: 'gemini' });
      const env = path.join(proj, '.gemini', '.env');
      assert.ok(read(path.join(proj, '.gemini', 'settings.json')).includes('localsrv') && !r16Has(path.join(proj, '.gemini', 'settings.json')), 'pass ' + pass + ': the server is there, by reference');
      assert.ok(!fs.existsSync(env), 'pass ' + pass + ': no .env is made');
      assert.deepStrictEqual(r16Seen(proj), [], 'pass ' + pass + ': no file git lists holds the key');
      assert.ok(r.degraded.includes('MCP → Gemini：' + env + ' ' + R16_WHY + '，secret 不寫進去（git 看得到這個檔）；值放看板 state（0600），看板開的 Gemini 對話會注入，終端機自己開的要自己設這幾個變數'),
        'pass ' + pass + ': said: ' + r.degraded.filter((x) => x.startsWith('MCP → Gemini')).join(' | '));
    }
  }
  // the rule arrives after the key was written: the next sync for each provider takes the key out of its file
  {
    const { home, proj } = r16Proj('');
    r13Local(home, proj, { localsrv: R16_SRV() });
    for (const provider of ['codex', 'gemini']) P.syncPortability(home, proj, { provider });
    mk(path.join(proj, '.gitignore'), R16_NEGATE);
    assert.ok(r16Seen(proj).length >= 2, 'the user\'s rule put them in git\'s sight: ' + r16Seen(proj).join(', '));
    for (const provider of ['codex', 'gemini']) P.syncPortability(home, proj, { provider });
    assert.deepStrictEqual(r16Seen(proj), [], 'a sync for each takes the key out');
    assert.ok(![path.join(proj, '.codex', 'config.toml'), path.join(proj, '.gemini', 'settings.json'), path.join(proj, '.gemini', '.env')].some(r16Has), 'out of all three');
  }
});

test('review round 16: the same for the env of settings.local.json - not into a config.toml or a .env the project\'s .gitignore brings back in', () => {
  const local = (proj) => mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_LOCAL_VAR: R9_SECRET } }));
  {
    const { home, proj } = r16Proj(R16_NEGATE);
    local(proj);
    for (let pass = 1; pass <= 2; pass++) for (const provider of ['codex', 'gemini']) {
      const r = P.syncPortability(home, proj, { provider });
      const dest = provider === 'codex' ? path.join(proj, '.codex', 'config.toml') : path.join(proj, '.gemini', '.env');
      assert.deepStrictEqual(r16Seen(proj), [], provider + ' pass ' + pass + ': no file git lists holds the value');
      assert.ok(!r16Has(dest), provider + ' pass ' + pass + ': not in ' + dest);
      assert.ok(r.degraded.includes('settings 專案 → ' + dest + ' ' + R16_WHY + '，settings.local.json 的 env/model 不寫進去（git 看得到這個檔；看板開的對話仍會注入 env）'),
        provider + ' pass ' + pass + ': said: ' + r.degraded.filter((x) => x.startsWith('settings 專案 → ')).join(' | '));
      // (and still injected into the conversations the board opens)
      assert.ok((r.proxy || []).some((x) => x.includes('MY_LOCAL_VAR')), provider + ': the board still injects it');
    }
  }
  {
    const { home, proj } = r16Proj('');
    local(proj);
    for (const provider of ['codex', 'gemini']) P.syncPortability(home, proj, { provider });
    assert.ok(r16Has(path.join(proj, '.codex', 'config.toml')) && r16Has(path.join(proj, '.gemini', '.env')), 'the control: without the rule the value is in the two files');
    assert.deepStrictEqual(r16Seen(proj), [], 'and git lists neither');
    // the rule arrives after: out again on the next sync
    mk(path.join(proj, '.gitignore'), R16_NEGATE);
    assert.ok(r16Seen(proj).length >= 2, 'the user\'s rule put them in git\'s sight');
    for (const provider of ['codex', 'gemini']) P.syncPortability(home, proj, { provider });
    assert.deepStrictEqual(r16Seen(proj), [], 'a sync for each takes the value out');
  }
});

test('review round 16: "git status will not list them" is not said in a report that says git can see one of them, nor of a file the sync took away', () => {
  const SAID = '專案目的地裡看板產生的檔案已寫入 .git/info/exclude（git status 不會出現、不會被 commit；.gitignore 沒有被改，要分享給團隊用 git add -f）';
  const BUT = '專案目的地裡看板產生的檔案已寫入 .git/info/exclude（.gitignore 沒有被改，要分享給團隊用 git add -f）；這份報告點名「沒辦法排除在 git 之外」的檔除外，其餘的 git status 不會出現、不會被 commit';
  const shared = (proj) => mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { command: 'node', args: ['s.js'] } } }));
  {
    const { home, proj } = r16Proj('!*.toml\n');
    mk(path.join(home, '.claude.json'), '{}'); shared(proj); r16Commit(proj, '.mcp.json');   // (2026-12-26: in git as it is - or none of it goes where git can see)
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    const f = path.join(proj, '.codex', 'config.toml');
    assert.ok(r.degraded.some((x) => x.startsWith(f + '：') && x.includes('沒辦法排除在 git 之外') && x.includes('git 看得到它')), 'the report says git can see the file: ' + r.degraded.join(' | '));
    assert.ok(!r.degraded.includes(SAID), 'so it does not say git status will list none');
    assert.ok(r.degraded.includes(BUT), 'it says the ones named are the exception');
  }
  {
    const { home, proj } = r16Proj('');
    mk(path.join(home, '.claude.json'), '{}'); shared(proj);
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(r.degraded.includes(SAID) && !r.degraded.includes(BUT), 'the control: with nothing in git\'s sight the sentence is the plain one');
    assert.strictEqual(/^\?\? \.codex\//m.test(gitStatus(proj)), false, 'and it is true');
  }
  // a file the sync took away (the config.toml the board made for an env that is gone) is no file "written into the exclude file"
  {
    const { home, proj } = r16Proj('');
    mk(path.join(home, '.claude.json'), '{}');
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_LOCAL_VAR: 'v' } }));
    P.syncPortability(home, proj, { provider: 'codex' });
    const f = path.join(proj, '.codex', 'config.toml');
    assert.ok(fs.existsSync(f), 'the board made a config.toml for the env');
    mk(path.join(proj, '.claude', 'settings.local.json'), '{}');
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!fs.existsSync(f), 'the next sync takes it away');
    assert.deepStrictEqual(r.synced.filter((x) => x.startsWith(proj + path.sep) && fs.existsSync(x)), [], 'and writes nothing else in the project: ' + r.synced.join(', '));
    assert.ok(!r.degraded.includes(SAID) && !r.degraded.includes(BUT), 'nothing was written into the project, and nothing is said to have been: ' + r.degraded.join(' | '));
  }
});

test('review round 16: an index cut to fit is called cut when a note has a "### " heading of its own', () => {
  for (const heading of [false, true]) {
    const { home, proj } = fixture();
    const auto = path.join(home, '.claude', 'projects', M.encodeProject(path.resolve(proj)), 'memory');
    const lines = []; for (let i = 0; i < 1200; i++) lines.push('- [note ' + i + '](n' + i + '.md) — a line of the index long enough to fill the room there is');
    mk(path.join(auto, 'MEMORY.md'), (heading ? '### group one\n\n' : '') + lines.join('\n') + '\n');
    const mem = M.collect(home, proj, proj);
    const index = mem.autoFiles.find((f) => path.basename(f.file) === 'MEMORY.md');
    assert.ok(Buffer.byteLength(read(index.file)) > 24 * 1024, 'the index is over the room');
    const fit = M.fitOf(mem.autoFiles);
    assert.strictEqual(fit.get(index.file), 'cut', (heading ? 'with' : 'without') + ' a heading of its own: cut');
    assert.ok(M.renderSection('x', mem.autoFiles, null, '').includes('（超過 memory 預算，後面省略；原檔還在）'), 'and the section is indeed cut');
    // (and of every other file what the section really holds: its heading is there, or it is not)
    const section = M.renderSection('x', mem.autoFiles, null, '');
    for (const f of mem.autoFiles) if (f !== index) assert.strictEqual(fit.get(f.file), section.includes('\n### ' + f.rel + '（來源 ' + f.file + '）\n') ? 'in' : 'out', f.rel);
  }
});

// (the same round, after its second review: the question is one - every place a private value goes into a file of
// the project's asks it. Two more of them asked only "is it tracked": the hooks of settings.local.json, and an MCP
// entry of the project's with a literal secret. Measured, the first with the command read back out of its base64.)
const R16_HOOK_FILES = (proj) => [path.join(proj, '.codex', 'hooks.json'), path.join(proj, '.gemini', 'settings.json'), path.join(proj, '.github', 'hooks', P.MARK + '.json')];
const r16KeySeen = (proj) => gitStatus(proj).split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, '')).filter((rel) => !rel.startsWith('.claude/') && rel !== '.mcp.json' && r10HoldsKey(path.join(proj, rel)));
const r16Stash = (home) => { const out = []; const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } }; walk(path.join(home, '.claude', 'session-board', 'portability', 'baks')); return out; };
const r16Hook = (proj) => mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }] }] } }));

test('review round 16: the hooks of settings.local.json (a token in the command) are not written into a hooks file the project\'s .gitignore brings back in', () => {
  const NEG = '!*.json\n!.codex/**\n!.gemini/**\n!.github/**\n.claude/\n';
  const WORD = { codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot' };
  {
    const { home, proj } = r16Proj(NEG);
    mk(path.join(home, '.claude.json'), '{}'); r16Hook(proj);
    for (let pass = 1; pass <= 2; pass++) for (const [i, provider] of ['codex', 'gemini', 'copilot'].entries()) {
      const r = P.syncPortability(home, proj, { provider });
      assert.deepStrictEqual(R16_HOOK_FILES(proj).filter(r10HoldsKey), [], provider + ' pass ' + pass + ': the command is in none of the hooks files');
      assert.deepStrictEqual(r16KeySeen(proj), [], provider + ' pass ' + pass + ': and in no file git lists');
      assert.ok(r.degraded.includes(R16_HOOK_FILES(proj)[i] + ' ' + R16_WHY + '，settings.local.json 的 hooks 不寫進去（git 看得到這個檔）；專案 settings 的 hooks 照轉'),
        WORD[provider] + ' pass ' + pass + ': said: ' + r.degraded.filter((x) => x.includes('hooks')).join(' | '));
    }
    // the ledger asks what the sync asks
    const row = A.inventory(home, proj, {}).rows.find((x) => x.kind === 'hook' && x.name.startsWith('專案本機 '));
    assert.ok(row, 'the ledger has the hook');
    for (const p of ['codex', 'gemini', 'copilot']) {
      assert.strictEqual(row.providers[p].status, 'blocked', p + ': not carried, in the ledger too');
      assert.ok(row.providers[p].reasons.some((x) => x.includes(R16_WHY + '，settings.local.json 的 hooks 不寫進去')), p + ': ' + row.providers[p].reasons.join(' | '));
    }
  }
  // the control, and the rule arriving after the hooks were written: out on the next sync of each
  {
    const { home, proj } = r16Proj('.claude/\n');
    mk(path.join(home, '.claude.json'), '{}'); r16Hook(proj);
    for (const provider of ['codex', 'gemini', 'copilot']) P.syncPortability(home, proj, { provider });
    assert.strictEqual(R16_HOOK_FILES(proj).filter(r10HoldsKey).length, 3, 'without the rule the command is in the three files');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'and git lists none of them');
    assert.ok(['codex', 'gemini', 'copilot'].every((p) => A.inventory(home, proj, {}).rows.find((x) => x.kind === 'hook' && x.name.startsWith('專案本機 ')).providers[p].status !== 'blocked'), 'the ledger: carried');
    mk(path.join(proj, '.gitignore'), NEG);
    assert.strictEqual(r16KeySeen(proj).length, 3, 'the user\'s rule put them in git\'s sight');
    const said = [];
    for (const provider of ['codex', 'gemini', 'copilot']) said.push(...P.syncPortability(home, proj, { provider }).degraded);
    assert.deepStrictEqual(R16_HOOK_FILES(proj).filter(r10HoldsKey), [], 'a sync for each takes the command out');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'nothing with the token in git\'s sight');
    // (measured: the backup the rewrite left beside .gemini/settings.json was what the file held before - the token -
    // and "!.gemini/**" had git list it. It is out of the project, kept, and said.)
    const bak = path.join(proj, '.gemini', 'settings.json.bak');
    assert.ok(!fs.existsSync(bak), 'the backup of the rewrite is not left in the project');
    const kept = r16Stash(home);
    assert.strictEqual(kept.filter(r10HoldsKey).length, 1, 'it is kept, once, in board state: ' + kept.join(', '));
    assert.ok(!kept[0].startsWith(proj + path.sep), 'which is no place in the project');
    assert.ok(said.includes(bak + '：看板改寫旁邊那個設定檔之前留的備份，裡面是改寫前的內容（可能含金鑰）；這個位置沒辦法排除在 git 之外（排除規則寫不進去，或專案的 .gitignore 有規則把它加回來），所以沒有留在專案裡，改放到 ' + kept[0] + '（專案外、只有你讀得到；同一個檔留最早和最近各一份）；要找回改寫前的內容到那裡拿'),
      'and said, with where: ' + said.filter((x) => x.includes('.bak')).join(' | '));
    // again and again: nothing more is kept, nothing comes back
    for (const provider of ['codex', 'gemini', 'copilot']) P.syncPortability(home, proj, { provider });
    assert.deepStrictEqual(r16KeySeen(proj), [], 'still nothing');
    assert.strictEqual(r16Stash(home).length, 1, 'and one copy kept');
    // the rule taken out and put back, again and again: what is kept is bounded - the first, and beside it the latest
    // that holds something else - and nothing is said of a backup that was only made to be taken away
    const firstFile = r16Stash(home)[0], first = read(firstFile), latest = firstFile + '.latest';
    const seenLatest = [];
    for (let turn = 0; turn < 4; turn++) {
      mk(path.join(proj, '.gitignore'), '.claude/\n'); P.syncPortability(home, proj, { provider: 'gemini' });
      assert.ok(r10HoldsKey(R16_HOOK_FILES(proj)[1]), 'turn ' + turn + ': without the rule the hook is written again');
      mk(path.join(proj, '.gitignore'), NEG); const r = P.syncPortability(home, proj, { provider: 'gemini' });
      assert.deepStrictEqual(r16KeySeen(proj), [], 'turn ' + turn + ': and out again with it, the backup too');
      assert.ok(!fs.existsSync(bak), 'turn ' + turn + ': no backup left in the project');
      assert.deepStrictEqual(r16Stash(home).sort(), [firstFile, latest], 'turn ' + turn + ': two kept, the first and the latest');
      assert.strictEqual(read(firstFile), first, 'turn ' + turn + ': the first is as it was');
      assert.ok(!r10HoldsKey(latest), 'turn ' + turn + ': the latest is what the file held before the hook went in again');
      // said when one was kept (turn 0: the first of another content; turn 3: another content again - what the
      // file held before the private hook went in, which from turn 2 on has the shared hook in it), not otherwise
      assert.strictEqual(r.degraded.some((x) => x.startsWith(bak + '：') && x.includes('改放到 ' + latest)), turn === 0 || turn === 3, 'turn ' + turn + ': ' + r.degraded.filter((x) => x.includes('.bak')).join(' | '));
      seenLatest.push(read(latest));
      // (before the last turn the project's shared settings get a hook: what the file holds without the private one is another content)
      if (turn === 1) mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node shared.js' }] }] } }));
    }
    assert.ok(seenLatest[0] === seenLatest[1] && seenLatest[1] === seenLatest[2], 'the same content is not kept again');
    assert.notStrictEqual(seenLatest[3], seenLatest[2], 'another content takes the place of the latest');
    assert.ok(seenLatest[3].length > seenLatest[2].length, 'and it is the one of that turn: the shared hook is in it (its command encoded, as the board writes it)');
  }
  // a backup an earlier sync left (the rule was not there yet, the backup was excluded): in git's sight once the rule
  // comes, and out of the project on the next sync
  {
    const { home, proj } = r16Proj('.claude/\n');
    mk(path.join(home, '.claude.json'), '{}'); r16Hook(proj);
    P.syncPortability(home, proj, { provider: 'gemini' });
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }, { type: 'command', command: 'node other.js' }] }] } }));
    P.syncPortability(home, proj, { provider: 'gemini' });
    const bak = path.join(proj, '.gemini', 'settings.json.bak');
    assert.ok(r10HoldsKey(bak), 'the second write left a backup, the token in it');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'excluded');
    // (the control: without the rule it stays where it is)
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(fs.existsSync(bak) && r16Stash(home).length === 0, 'and left alone');
    mk(path.join(proj, '.gitignore'), NEG);
    assert.ok(r16KeySeen(proj).includes('.gemini/settings.json.bak'), 'the user\'s rule put it in git\'s sight');
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r16KeySeen(proj), [], 'the next sync: nothing with the token in git\'s sight');
    assert.ok(!fs.existsSync(bak) && r16Stash(home).some(r10HoldsKey), 'the backup is in board state');
    assert.ok(r.degraded.some((x) => x.startsWith(bak + '：看板改寫旁邊那個設定檔之前留的備份') && x.includes('改放到 ')), 'said: ' + r.degraded.filter((x) => x.includes('.bak')).join(' | '));
    // its rule went with it: a .bak of the user's own put there once the project's rule is gone is not kept out of
    // git by a rule nobody owns
    assert.ok(!read(path.join(proj, '.git', 'info', 'exclude')).split('\n').some((l) => /settings\.json\.bak$/.test(l.trim())), 'no rule for the backup is left: ' + read(path.join(proj, '.git', 'info', 'exclude')));
    // a backup of the user's own beside the file is theirs: not moved
    // (no record of it here: the board's own was taken out and its record with it)
    mk(bak, '{"mine": "' + R9_SECRET + '"}');
    const r2 = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(fs.existsSync(bak), 'the user\'s own .bak stays');
    assert.ok(!r2.degraded.some((x) => x.includes('改放到 ')), 'and is not said to have been moved');
  }
  // the board's backup, on the record, written over by the user since: theirs now - said while git lists it, not moved
  {
    const { home, proj } = r16Proj('.claude/\n');
    mk(path.join(home, '.claude.json'), '{}'); r16Hook(proj);
    P.syncPortability(home, proj, { provider: 'gemini' });
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mine.js --token ' + R9_SECRET }, { type: 'command', command: 'node other.js' }] }] } }));
    P.syncPortability(home, proj, { provider: 'gemini' });
    const bak = path.join(proj, '.gemini', 'settings.json.bak'), own = '{"written over by me": true}\n';
    assert.ok(r10HoldsKey(bak), 'the board\'s backup is there');
    mk(bak, own);
    mk(path.join(proj, '.gitignore'), NEG);
    const r = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.strictEqual(read(bak), own, 'what the user wrote there stays where it is');
    assert.deepStrictEqual(r16Stash(home), [], 'and nothing of theirs is taken into board state');
    assert.ok(r.degraded.some((x) => x.startsWith(bak + '：') && x.includes('git 看得到')), 'said, for git lists it: ' + r.degraded.filter((x) => x.includes('.bak')).join(' | '));
  }
});

test('review round 16: an MCP entry of the project\'s with a literal secret (its .mcp.json in git as it is) is not written into a config.toml the .gitignore brings back in', () => {
  // (2026-12-26: the .mcp.json is committed here. One git does not hold as it is stays out whole - the test after this one.)
  const keyed = (proj, commit) => {
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { keyed: { command: 'node', args: ['s.js'], env: { API_KEY: R9_SECRET } }, plain: { command: 'node', args: ['p.js'] } } }));
    if (commit) r16Commit(proj, '.mcp.json');
  };
  {
    const { home, proj } = r16Proj('!*.toml\n');
    mk(path.join(home, '.claude.json'), '{}'); keyed(proj, true);
    const f = path.join(proj, '.codex', 'config.toml');
    for (let pass = 1; pass <= 2; pass++) {
      const r = P.syncPortability(home, proj, { provider: 'codex' });
      assert.ok(!r16Has(f), 'pass ' + pass + ': the secret is not in the file');
      assert.ok(read(f).includes('p.js') && !read(f).includes('s.js'), 'pass ' + pass + ': the entry without a secret is carried, the one with it is not');
      assert.deepStrictEqual(r16KeySeen(proj), [], 'pass ' + pass + ': no file git lists holds it');
      assert.ok(r.skipped.includes('MCP 專案「keyed」→ Codex：目的地 ' + f + ' ' + R16_WHY + '，這條帶 literal secret，不寫進去（git 看得到這個檔；改用 ${VAR} 引用）'), 'pass ' + pass + ': said: ' + r.skipped.join(' | '));
      assert.ok(!r.skipped.some((x) => x.includes('這一份 .mcp.json 的 MCP 都不抄')), 'pass ' + pass + ': the file itself is not held back');
    }
    // the ledger asks what the sync asks (the third review, read off the code and then run: it called the entry carried)
    const rows = A.inventory(home, proj, {}).rows.filter((x) => x.kind === 'mcp');
    const keyedRow = rows.find((x) => x.name === 'keyed'), plainRow = rows.find((x) => x.name === 'plain');
    assert.strictEqual(keyedRow.providers.codex.status, 'blocked', 'the ledger: the entry with the secret is not carried to Codex');
    assert.ok(keyedRow.providers.codex.reasons.includes('目的地 ' + f + ' ' + R16_WHY + '，這條帶 literal secret，不寫進去（git 看得到這個檔；改用 ${VAR} 引用）'), keyedRow.providers.codex.reasons.join(' | '));
    assert.notStrictEqual(plainRow.providers.codex.status, 'blocked', 'the one without a secret is');
    // Gemini: the secret goes to .env by reference, the entry itself holds none - carried, by the sync and in the ledger
    const g = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!g.skipped.some((x) => x.includes('「keyed」') && x.includes('literal secret')), 'Gemini: the sync writes the entry');
    assert.notStrictEqual(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'keyed').providers.gemini.status, 'blocked', 'and the ledger says so');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'nothing with the secret in git\'s sight');
  }
  // a destination already in git: the same, in the sync's words for it
  {
    const { home, proj } = r16Proj('');
    mk(path.join(home, '.claude.json'), '{}'); keyed(proj, true);
    const f = path.join(proj, '.codex', 'config.toml');
    mk(f, '# mine\n'); execFileSync('git', ['add', '-f', '.codex/config.toml'], { cwd: proj });
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    const said = '目的地 ' + f + ' 已被 git 追蹤，這條帶 literal secret，不寫進去（會被 commit；改用 ${VAR} 引用）';
    assert.ok(r.skipped.includes('MCP 專案「keyed」→ Codex：' + said), r.skipped.join(' | '));
    assert.ok(!r16Has(f), 'not in the tracked file');
    assert.ok(read(f).includes('p.js'), 'the one without a secret is');
    const row = A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'keyed');
    assert.strictEqual(row.providers.codex.status, 'blocked', 'the ledger: not carried');
    assert.ok(row.providers.codex.reasons.includes(said), row.providers.codex.reasons.join(' | '));
  }
  {
    const { home, proj } = r16Proj('.mcp.json\n');
    mk(path.join(home, '.claude.json'), '{}'); keyed(proj, false);
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(r16Has(path.join(proj, '.codex', 'config.toml')), 'the control: without the rule the entry is written, secret and all');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'and git does not list the file');
    assert.ok(!r.skipped.some((x) => x.includes('literal secret') || x.includes('都不抄')), 'nothing said');
    assert.notStrictEqual(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'keyed').providers.codex.status, 'blocked', 'and the ledger: carried');
  }
  // (the fourth review: the same branch for Gemini - a secret in an argument does not move to .env -, for a server of
  // a project plugin, and for an entry that also logs in with OAuth: the other reason is not lost)
  {
    const { home, proj } = r16Proj('!*.json\n!*.toml\n.claude/\n');
    mk(path.join(home, '.claude.json'), '{}');
    r13Plugin(home, proj);
    mk(path.join(home, 'plugins-cache', 'kit', '.mcp.json'), JSON.stringify({ mcpServers: { kitsrv: { command: 'node', args: ['kit.js'], env: { API_KEY: R9_SECRET } } } }));
    mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: {
      argkey: { command: 'node', args: ['s.js', '--token=' + R9_SECRET] },
      both: { type: 'http', url: 'https://mcp.example.invalid/mcp', headers: { Authorization: 'Bearer ' + R9_SECRET }, oauth: { clientId: 'x' } } } }));
    r16Commit(proj, '.mcp.json');
    const left = (r, name) => r.skipped.some((x) => x.includes('「' + name + '」') && x.includes(R16_WHY + '，這條帶 literal secret，不寫進去'));
    const c = P.syncPortability(home, proj, { provider: 'codex' }), g = P.syncPortability(home, proj, { provider: 'gemini' });
    assert.deepStrictEqual(r16KeySeen(proj), [], 'the secret is in no file git lists');
    const row = (name) => A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name.includes(name));
    for (const [name, r, p] of [['argkey', c, 'codex'], ['argkey', g, 'gemini'], ['kitsrv', c, 'codex'], ['both', c, 'codex']]) {
      assert.ok(left(r, name), name + ' → ' + p + ': the sync leaves it out: ' + r.skipped.filter((x) => x.includes(name)).join(' | '));
      assert.strictEqual(row(name).providers[p].status, 'blocked', name + ' → ' + p + ': and so does the ledger');
      assert.ok(row(name).providers[p].reasons.some((x) => x.includes(R16_WHY + '，這條帶 literal secret，不寫進去')), name + ' → ' + p + ': ' + row(name).providers[p].reasons.join(' | '));
    }
    assert.ok(row('both').providers.codex.reasons.some((x) => x.startsWith('OAuth 登入是物理限制')), 'the OAuth reason is said too: ' + row('both').providers.codex.reasons.join(' | '));
  }
});

// 2026-12-26. The review after 0.105.0 went out: a key in the command of an entry was not seen (only env, headers and
// --token arguments were looked at). Five rounds of reading the words of an entry for keys followed, and each found
// another way to write one - in quotes, after `bash -c`, in a header given as an argument, in a URL, starting with a
// dash, with no name to it at all. So the words are not read for this: the file is asked about. A .mcp.json git does
// not hold as it is on disk is the user's own for now, and none of its entries goes into a destination git lists.
const R26_HELD = (f, why) => '這個專案的 .mcp.json 跟 git 裡的不一樣（還沒提交、提交後又改過、被排除在 git 之外，或 git 裡存的是加密／轉換過的內容），目的地 ' + f + ' ' + why
  + '：抄過去會讓 git 還沒有的內容被 commit，這一份 .mcp.json 的 MCP 都不抄（先提交 .mcp.json，或讓 git 看不到目的地，再同步就會帶過去）';
// every way to write a key the reviews came up with, and one entry with none
const R26_SHAPES = () => ({
  cmdtoken: { command: 'node s1.js --token=' + R9_SECRET },
  cmdquoted: { command: 'node s2.js --token="' + R9_SECRET + '"' },
  shc: { command: 'bash', args: ['-c', 'npx pkg --token=' + R9_SECRET] },
  header: { command: 'npx', args: ['mcp-remote', 'https://mcp.example.invalid/mcp', '--header', 'Authorization: Bearer ' + R9_SECRET] },
  headereq: { command: 'npx', args: ['mcp-remote', 'https://mcp.example.invalid/mcp', '--header=X-API-Key:' + R9_SECRET] },
  urlq: { command: 'npx', args: ['mcp-remote', 'https://mcp.example.invalid/mcp?api_key=' + R9_SECRET] },
  positional: { command: 'node', args: ['s3.js', R9_SECRET] },
  dashed: { command: 'node', args: ['s4.js', '--token=-' + R9_SECRET] },
  envkey: { command: 'node', args: ['s5.js'], env: { API_KEY: R9_SECRET } },
  plain: { command: 'node', args: ['p.js'] },
});
const r26Dests = (proj) => ({ codex: path.join(proj, '.codex', 'config.toml'), gemini: path.join(proj, '.gemini', 'settings.json') });
// both destinations in git before the board writes anything
const r26Tracked = (proj) => {
  const d = r26Dests(proj);
  mk(d.codex, '# mine\n'); mk(d.gemini, '{}\n');
  r16Commit(proj, '.codex/config.toml', '.gemini/settings.json');
  return d;
};
const r26Mcp = (proj, servers) => mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
const R26_WORD = { codex: 'Codex', gemini: 'Gemini' };
// every file under these folders that holds the key - but the .mcp.json itself, and what is inside .git
const r26KeyFiles = (proj, ...more) => {
  const out = [];
  const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '.git') walk(p); } else if (p !== path.join(proj, '.mcp.json') && r10HoldsKey(p)) out.push(p); } };
  for (const d of [proj, ...more]) walk(d);
  return out;
};

test('2026-12-26: a .mcp.json git does not hold as it is - none of its entries goes into a destination git lists, however a key is written in them', () => {
  // what "not as it is" is: never added, kept out by a rule, only staged, changed after the commit - and changed
  // behind a mark that tells git not to look (skip-worktree, assume-unchanged)
  const states = {
    untracked: (proj) => r26Mcp(proj, R26_SHAPES()),
    ignored: (proj) => { fs.appendFileSync(path.join(proj, '.git', 'info', 'exclude'), '\n/.mcp.json\n'); r26Mcp(proj, R26_SHAPES()); },
    staged: (proj) => { r26Mcp(proj, R26_SHAPES()); execFileSync('git', ['add', '-f', '.mcp.json'], { cwd: proj }); },
    changed: (proj) => { r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] } }); r16Commit(proj, '.mcp.json'); r26Mcp(proj, R26_SHAPES()); },
    skipWorktree: (proj) => { r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] } }); r16Commit(proj, '.mcp.json'); execFileSync('git', ['update-index', '--skip-worktree', '.mcp.json'], { cwd: proj }); r26Mcp(proj, R26_SHAPES()); },
    assumeUnchanged: (proj) => { r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] } }); r16Commit(proj, '.mcp.json'); execFileSync('git', ['update-index', '--assume-unchanged', '.mcp.json'], { cwd: proj }); r26Mcp(proj, R26_SHAPES()); },
  };
  for (const [state, make] of Object.entries(states)) {
    const { home, proj } = r16Proj('');
    mk(path.join(home, '.claude.json'), '{}');
    const dests = r26Tracked(proj);
    make(proj);
    assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(proj), path.join(proj, '.mcp.json')), false, state + ': git does not hold the file as it is');
    for (let pass = 1; pass <= 2; pass++) for (const p of ['codex', 'gemini']) {
      const r = P.syncPortability(home, proj, { provider: p }), f = dests[p];
      assert.ok(!r10HoldsKey(f), state + ' → ' + p + ' pass ' + pass + ': the key is not in the tracked file');
      for (const mark of ['p.js', 's1.js', 's3.js', 'mcp-remote']) assert.ok(!read(f).includes(mark), state + ' → ' + p + ' pass ' + pass + ': no entry of the file is there (' + mark + ')');
      assert.deepStrictEqual(r16KeySeen(proj), [], state + ' → ' + p + ' pass ' + pass + ': no file git lists holds the key');
      const said = r.skipped.filter((x) => x.endsWith('→ ' + R26_WORD[p] + '：' + R26_HELD(f, '已被 git 追蹤')));
      assert.strictEqual(said.length, 1, state + ' → ' + p + ' pass ' + pass + ': said once, in these words: ' + r.skipped.join(' | '));
      for (const name of ['positional', 'plain', 'envkey', 'header']) assert.ok(said[0].startsWith('MCP 專案（') && said[0].includes(name), state + ' → ' + p + ': ' + name + ' is named: ' + said[0]);
      assert.ok(!r.skipped.some((x) => x.includes('literal secret')), state + ' → ' + p + ': and not a second time entry by entry');
      // held back before it is converted: nothing of it is moved anywhere, and nothing is said of a write that was not made
      assert.deepStrictEqual(r26KeyFiles(proj, home), [], state + ' → ' + p + ' pass ' + pass + ': the key is in no file but the .mcp.json - not in Gemini\'s .env, not in board state');
      assert.deepStrictEqual(r.degraded.filter((x) => x.includes('改放 .gemini/.env') || /^MCP 專案 → (Codex|Gemini)：寫進/.test(x) || /^MCP「/.test(x)), [], state + ' → ' + p + ' pass ' + pass + ': no sentence about an entry that was not carried');
    }
    // the ledger: every entry of the file, to both, in the sync's own words
    const rows = A.inventory(home, proj, {}).rows.filter((x) => x.kind === 'mcp');
    for (const name of Object.keys(R26_SHAPES())) for (const p of ['codex', 'gemini']) {
      const st = rows.find((x) => x.name === name).providers[p];
      assert.strictEqual(st.status, 'blocked', state + ': the ledger: ' + name + ' → ' + p + ' is not carried');
      // (this reason and no other: the entry was not converted, so nothing the converter says of it is said)
      assert.deepStrictEqual(st.reasons, [R26_HELD(dests[p], '已被 git 追蹤')], state + ': ' + name + ' → ' + p + ': ' + st.reasons.join(' | '));
    }
  }
  // the control: the same file, a destination git does not list - written, key and all (so the rule above is what kept it out)
  {
    const { home, proj } = r16Proj('');
    mk(path.join(home, '.claude.json'), '{}');
    r26Mcp(proj, R26_SHAPES());
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    const f = path.join(proj, '.codex', 'config.toml');
    assert.ok(r10HoldsKey(f) && read(f).includes('s3.js') && read(f).includes('p.js'), 'the entries are written, key and all');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'in a file git does not list');
    assert.ok(!r.skipped.some((x) => x.includes('都不抄')), 'and nothing is said');
  }
  // a destination the .gitignore brings back in: the same, in the words for that
  {
    const { home, proj } = r16Proj('!*.toml\n');
    mk(path.join(home, '.claude.json'), '{}');
    r26Mcp(proj, R26_SHAPES());
    const f = path.join(proj, '.codex', 'config.toml');
    const r = P.syncPortability(home, proj, { provider: 'codex' });
    assert.ok(!r10HoldsKey(f), 'the key is not in a file git lists');
    assert.deepStrictEqual(r16KeySeen(proj), [], 'in none');
    assert.strictEqual(r.skipped.filter((x) => x.endsWith('→ Codex：' + R26_HELD(f, R16_WHY))).length, 1, r.skipped.join(' | '));
    assert.ok(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'positional').providers.codex.reasons.includes(R26_HELD(f, R16_WHY)), 'the ledger says the same');
  }
});

// (the first review of the rule, measured: "git holds it as it is" was asked through git's filters. With a clean
// filter that rewrites what is committed - git-crypt is one - git held something else than the plain text on disk, the
// answer was yes, and the key went into a tracked config.toml in the clear.)
test('2026-12-26: a .mcp.json that is committed through a filter that rewrites it (git-crypt and the like) is not what git holds - held back', () => {
  const { home, proj } = r16Proj('');
  mk(path.join(home, '.claude.json'), '{}');
  const dests = r26Tracked(proj);
  const ROT = 'tr \'A-Za-z\' \'N-ZA-Mn-za-m\'';   // (a stand-in for the filter: what is committed is not what is on disk)
  execFileSync('git', ['config', 'filter.rot.clean', ROT], { cwd: proj });
  execFileSync('git', ['config', 'filter.rot.smudge', ROT], { cwd: proj });
  // (by a pattern, not by the file's name: asked the old way - git hash-object, the file by its whole path - a rule
  // that names the file was not applied, and this test passed with the fault in; the second review, measured)
  mk(path.join(proj, '.gitattributes'), '*.json filter=rot\n');
  r26Mcp(proj, { positional: { command: 'node', args: ['s3.js', R9_SECRET] }, plain: { command: 'node', args: ['p.js'] } });
  r16Commit(proj, '.gitattributes', '.mcp.json');
  const inHead = execFileSync('git', ['show', 'HEAD:.mcp.json'], { cwd: proj, encoding: 'utf8' });
  assert.ok(!inHead.includes(R9_SECRET) && !inHead.includes('positional'), 'the commit holds the rewritten text, not the key');
  assert.strictEqual(gitStatus(proj).includes('.mcp.json'), false, 'git calls the file unchanged');
  assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(proj), path.join(proj, '.mcp.json')), false, 'and yet what is on disk is not what git holds');
  for (const p of ['codex', 'gemini']) {
    const r = P.syncPortability(home, proj, { provider: p });
    assert.ok(!r10HoldsKey(dests[p]) && !read(dests[p]).includes('p.js'), p + ': nothing of the file in the tracked destination');
    assert.strictEqual(r.skipped.filter((x) => x === 'MCP 專案（positional、plain）→ ' + R26_WORD[p] + '：' + R26_HELD(dests[p], '已被 git 追蹤')).length, 1, p + ': said: ' + r.skipped.join(' | '));
    assert.deepStrictEqual(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'positional').providers[p].reasons, [R26_HELD(dests[p], '已被 git 追蹤')], p + ': the ledger says the same');
  }
  assert.deepStrictEqual(r16KeySeen(proj), [], 'the key is in no file git lists');
});

// (the same review, measured: with git off PATH the entries of a committed .mcp.json were taken out of a file the
// board itself keeps out of git, and the sentence said the file was not in git and the destination was tracked -
// neither was so. Git not answering is not "the file is not in git".)
test('2026-12-26: git not answering is not "the .mcp.json is not in git" - the entries stay where they were, and nothing untrue is said', () => {
  const { home, proj } = r16Proj('');
  mk(path.join(home, '.claude.json'), '{}');
  r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] } });
  r16Commit(proj, '.mcp.json');
  const f = path.join(proj, '.codex', 'config.toml');
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(read(f).includes('p.js'), 'written, in a file the board keeps out of git');
  const empty = tmp(), keep = process.env.PATH;
  let r, rows, info;
  try {
    process.env.PATH = empty;   // git is not to be found
    info = P.gitInfo(proj);
    r = P.syncPortability(home, proj, { provider: 'codex' });
    rows = A.inventory(home, proj, {}).rows;
  } finally { process.env.PATH = keep; }
  assert.ok(info && info.broken, 'git gave no answer about the repo');
  assert.strictEqual(P.gitHoldsAsIs(info, path.join(proj, '.mcp.json')), null, 'whether git holds the file is not known');
  assert.ok(read(f).includes('p.js'), 'the entry is still there');
  assert.ok(!r.skipped.some((x) => x.includes('都不抄')), 'and the file is not said to be held back: ' + r.skipped.join(' | '));
  assert.ok(!rows.find((x) => x.kind === 'mcp' && x.name === 'plain').providers.codex.reasons.some((x) => x.includes('都不抄')), 'nor in the ledger');
});

// (the second review of the rule, measured on Windows: under a project path typed in other letters than the disk's -
// Apps/One for apps/one, which Windows and a Mac open all the same - git was asked by the letters typed. A tracked
// config.toml was "not tracked", so a key went into it; and a committed, unchanged .mcp.json was "not in the last
// commit". Git is asked the way it matches where it folds case, and by the disk's spelling besides.)
test('2026-12-26: a project path typed in other letters than the disk\'s (Apps/One for apps/one) - a tracked file is tracked, and a committed one is what git holds', (t) => {
  const { home, proj } = r16Proj('');
  mk(path.join(home, '.claude.json'), '{}');
  const sub = path.join(proj, 'apps', 'one'), typed = path.join(proj, 'Apps', 'One');
  const mcp = (dir, servers) => mk(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
  mcp(sub, { plain: { command: 'node', args: ['p.js'] } });
  if (!fs.existsSync(path.join(typed, '.mcp.json'))) { t.skip('this disk tells Apps from apps: there is one spelling only'); return; }
  const dest = path.join(sub, '.codex', 'config.toml'), destTyped = path.join(typed, '.codex', 'config.toml');
  mk(dest, '# mine\n');
  r16Commit(proj, 'apps/one/.mcp.json', 'apps/one/.codex/config.toml');
  const gi = P.gitInfo(typed);
  assert.ok(gi && !gi.broken, 'git answers under the typed path');
  assert.strictEqual(P.gitTracked(gi, destTyped), true, 'a tracked file is tracked, however the path to it is typed');
  assert.strictEqual(P.openKind(gi, destTyped), 'tracked');
  assert.strictEqual(P.gitHoldsAsIs(gi, path.join(typed, '.mcp.json')), true, 'and a committed file is what git holds');
  // (the disk's own spelling is one of those git is asked by - where this system gives it: Windows does)
  let disk = ''; try { disk = fs.realpathSync.native(typed); } catch (e) {}
  if (path.basename(disk) === 'one') assert.ok(P.gitRels(gi, path.join(typed, '.mcp.json')).includes('apps/one/.mcp.json'), 'the disk\'s spelling is asked: ' + P.gitRels(gi, path.join(typed, '.mcp.json')).join(' | '));
  let r = P.syncPortability(home, typed, { provider: 'codex' });
  assert.ok(read(dest).includes('p.js'), 'the committed .mcp.json is carried: git has it already');
  assert.ok(!r.skipped.some((x) => x.includes('都不抄')), 'nothing said: ' + r.skipped.join(' | '));
  // a key written into the .mcp.json, not committed: it does not go into the tracked file
  mcp(sub, { plain: { command: 'node', args: ['p.js'] }, positional: { command: 'node', args: ['s3.js', R9_SECRET] } });
  r = P.syncPortability(home, typed, { provider: 'codex' });
  assert.ok(!r10HoldsKey(dest) && !read(dest).includes('p.js'), 'held back: the key is not in the tracked file');
  assert.strictEqual(r.skipped.filter((x) => x === 'MCP 專案（plain、positional）→ Codex：' + R26_HELD(destTyped, '已被 git 追蹤')).length, 1, 'said: ' + r.skipped.join(' | '));
  assert.deepStrictEqual(gitStatus(proj).split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, '')).filter((rel) => !rel.endsWith('.mcp.json') && r10HoldsKey(path.join(proj, rel))), [], 'the key is in no file git lists');
  // (the review of this, measured: with core.ignorecase off git does not fold case - and the file is tracked all the
  // same, under the disk's letters: "is it tracked" is asked by the spellings every other question is put by)
  execFileSync('git', ['config', 'core.ignorecase', 'false'], { cwd: proj });
  if (path.basename(disk) === 'one') {
    const off = P.gitInfo(typed);
    assert.strictEqual(P.gitFoldsCase(off), false, 'git does not fold case here');
    assert.strictEqual(P.gitTracked(off, destTyped), true, 'and the tracked file is tracked still');
    assert.strictEqual(P.openKind(off, destTyped), 'tracked');
  }
  execFileSync('git', ['config', 'core.ignorecase', 'true'], { cwd: proj });
  // (the same with a destination the project's .gitignore brings back in, not tracked)
  const two = r16Proj('*.toml\n!*.toml\n');
  mk(path.join(two.home, '.claude.json'), '{}');
  const sub2 = path.join(two.proj, 'apps', 'one'), typed2 = path.join(two.proj, 'Apps', 'One');
  mcp(sub2, { plain: { command: 'node', args: ['p.js'] } });
  r16Commit(two.proj, '.gitignore', 'apps/one/.mcp.json');
  const gi2 = P.gitInfo(typed2);
  assert.strictEqual(P.openKind(gi2, path.join(typed2, '.codex', 'config.toml')), 'negated');
  assert.strictEqual(P.gitHoldsAsIs(gi2, path.join(typed2, '.mcp.json')), true, 'committed: what git holds');
  r = P.syncPortability(two.home, typed2, { provider: 'codex' });
  assert.ok(read(path.join(sub2, '.codex', 'config.toml')).includes('p.js'), 'carried');
  assert.ok(!r.skipped.some((x) => x.includes('都不抄')), 'nothing said: ' + r.skipped.join(' | '));
});

// (the review of that change, measured: the disk's letters need not be git's either. Committed as Apps/One, the folder
// renamed apps/one outside git: git status is clean, the index and the last commit keep Apps/One - and asked by the
// disk's spelling, ls-files, status and cat-file found nothing. A key went into the tracked config.toml. Where git
// itself folds case it is asked to.)
test('2026-12-26: a folder renamed in its letters only, after it was committed (git keeps Apps/One, the disk has apps/one) - git is asked the way it matches', (t) => {
  const { home, proj } = r16Proj('');
  mk(path.join(home, '.claude.json'), '{}');
  const was = path.join(proj, 'Apps', 'One');
  mk(path.join(was, '.mcp.json'), JSON.stringify({ mcpServers: { plain: { command: 'node', args: ['p.js'] } } }));
  mk(path.join(was, '.codex', 'config.toml'), '# mine\n');
  r16Commit(proj, 'Apps/One/.mcp.json', 'Apps/One/.codex/config.toml');
  if (!P.gitFoldsCase(P.gitInfo(proj))) { t.skip('git tells Apps from apps here (core.ignorecase is off)'); return; }
  for (const [dir, from, to] of [[proj, 'Apps', 'apps'], [path.join(proj, 'apps'), 'One', 'one']]) { fs.renameSync(path.join(dir, from), path.join(dir, from + '-moving')); fs.renameSync(path.join(dir, from + '-moving'), path.join(dir, to)); }
  const sub = path.join(proj, 'apps', 'one'), dest = path.join(sub, '.codex', 'config.toml');
  assert.deepStrictEqual(fs.readdirSync(proj).filter((x) => /^apps$/i.test(x)), ['apps'], 'the disk has the new letters');
  assert.ok(!/apps/i.test(gitStatus(proj)), 'and git sees no change there: ' + gitStatus(proj));
  assert.ok(execFileSync('git', ['ls-files'], { cwd: proj, encoding: 'utf8' }).includes('Apps/One/.mcp.json'), 'the index keeps the old ones');
  const gi = P.gitInfo(sub);
  assert.strictEqual(P.gitTracked(gi, dest), true, 'a tracked file is tracked');
  assert.strictEqual(P.openKind(gi, dest), 'tracked');
  assert.strictEqual(P.gitHoldsAsIs(gi, path.join(sub, '.mcp.json')), true, 'a committed file is what git holds');
  let r = P.syncPortability(home, sub, { provider: 'codex' });
  assert.ok(read(dest).includes('p.js'), 'the committed .mcp.json is carried: git has it already');
  assert.ok(!r.skipped.some((x) => x.includes('都不抄')), 'nothing said: ' + r.skipped.join(' | '));
  assert.strictEqual(P.gitListed(gi, path.join(sub, '.codex')), true, 'git lists the file the sync changed, and the board sees that it does');
  mk(path.join(sub, '.mcp.json'), JSON.stringify({ mcpServers: { plain: { command: 'node', args: ['p.js'] }, positional: { command: 'node', args: ['s3.js', R9_SECRET] } } }));
  assert.strictEqual(P.gitHoldsAsIs(gi, path.join(sub, '.mcp.json')), false, 'changed: not what git holds');
  r = P.syncPortability(home, sub, { provider: 'codex' });
  assert.ok(!r10HoldsKey(dest) && !read(dest).includes('p.js'), 'held back: the key is not in the tracked file');
  assert.strictEqual(r.skipped.filter((x) => x === 'MCP 專案（plain、positional）→ Codex：' + R26_HELD(dest, '已被 git 追蹤')).length, 1, 'said: ' + r.skipped.join(' | '));
});

test('2026-12-26: a path with one spelling is put to git once, and a repo that does not fold case is asked as before', () => {
  const { proj } = r16Proj('');
  const gi = P.gitInfo(proj);
  assert.deepStrictEqual(P.gitRels(gi, path.join(proj, '.mcp.json')), ['.mcp.json'], 'one spelling: one question');
  assert.deepStrictEqual(P.gitRels(gi, path.join(proj, 'not', 'there', 'yet.toml')), ['not/there/yet.toml'], 'nor more for a file in folders not made yet');
  assert.strictEqual(P.gitFoldsCase(null), false, 'no repo');
  assert.strictEqual(P.gitFoldsCase({ top: proj, gitDir: '', broken: true }), false, 'git not answering');
  // core.ignorecase off: a file named in other letters is another file to git, and to the board
  execFileSync('git', ['config', 'core.ignorecase', 'false'], { cwd: proj });
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(proj)), false, 'git\'s answer for this repo');
  mk(path.join(proj, 'Mine.toml'), 'x\n'); r16Commit(proj, 'Mine.toml');
  assert.strictEqual(P.gitTracked(P.gitInfo(proj), path.join(proj, 'Mine.toml')), true, 'by its own letters: tracked');
  fs.renameSync(path.join(proj, 'Mine.toml'), path.join(proj, 'moving.toml')); fs.renameSync(path.join(proj, 'moving.toml'), path.join(proj, 'mine.toml'));
  assert.strictEqual(P.gitTracked(P.gitInfo(proj), path.join(proj, 'mine.toml')), false, 'renamed in its letters: to a git that does not fold case that is another file, not tracked - and so it is to the board');
  fs.renameSync(path.join(proj, 'mine.toml'), path.join(proj, 'moving.toml')); fs.renameSync(path.join(proj, 'moving.toml'), path.join(proj, 'Mine.toml'));
  execFileSync('git', ['config', 'core.ignorecase', 'true'], { cwd: proj });
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(proj)), true, 'and on');
  // git's own answer, not a pattern over the file (the review, measured): the last line that sets it counts, and
  // the key under another section is another key
  const cfg = path.join(proj, '.git', 'config');
  fs.appendFileSync(cfg, '[core]\n\tignorecase = false\n');
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(proj)), false, 'turned off by a later line');
  execFileSync('git', ['config', '--unset-all', 'core.ignorecase'], { cwd: proj });
  fs.appendFileSync(cfg, '[other]\n\tignorecase = true\n');
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(proj)), false, 'not set under [core]: off, whatever another section says');
  // a path on another drive is no path inside the repo: no spelling of it for the last commit, and "is it tracked"
  // goes to git by the whole path, as it always did (the review, measured: nothing held that)
  if (process.platform === 'win32') {
    const far = (/^q/i.test(proj) ? 'R' : 'Q') + ':\\x\\y.toml';
    assert.deepStrictEqual(P.gitRels(gi, far), [], 'no spelling inside the repo');
    const cp = require('child_process'), id = require.resolve('../lib/portability'), keepExec = cp.execFileSync, keepMod = require.cache[id];
    const put = [];
    let tracked;
    try {
      cp.execFileSync = (cmd, args, o) => { if (cmd === 'git' && Array.isArray(args) && args.includes('ls-files')) put.push(args[args.length - 1]); return keepExec(cmd, args, o); };
      delete require.cache[id];
      const P2 = require('../lib/portability');
      tracked = P2.gitTracked(P2.gitInfo(proj), far);
    } finally { cp.execFileSync = keepExec; require.cache[id] = keepMod; }
    assert.strictEqual(tracked, false, 'not tracked');
    assert.ok(put.some((x) => x.endsWith(far.replace(/\\/g, '/'))), 'and git was asked, by the whole path: ' + put.join(' | '));
  }
});

// (the review of keeping git's answer by the repo's config file, measured: a linked worktree may set core.ignorecase
// for itself (config.worktree). Asked first, its answer was handed to the next worktree of the same repo - one common
// dir, one config file - and a tracked file there was not tracked. Which files make the answer is git's to say: it
// is asked for each gitInfo and kept no longer than that.)
test('2026-12-26: a worktree that sets core.ignorecase for itself - each worktree gets git\'s own answer, whichever was asked first', () => {
  const { proj } = r16Proj('');
  mk(path.join(proj, 'Apps', 'One', '.codex', 'config.toml'), '# mine\n');
  r16Commit(proj, 'Apps/One/.codex/config.toml');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  git(proj, 'config', 'core.ignorecase', 'true');
  git(proj, 'config', 'extensions.worktreeConfig', 'true');
  const off = path.join(tmp(), 'off'), on = path.join(tmp(), 'on');
  git(proj, 'worktree', 'add', '-q', '--detach', off);
  git(proj, 'worktree', 'add', '-q', '--detach', on);
  git(off, 'config', '--worktree', 'core.ignorecase', 'false');
  const own = (cwd) => git(cwd, 'config', '--type=bool', '--default=false', '--get', 'core.ignorecase') === 'true';
  assert.deepStrictEqual([own(off), own(on), own(proj)], [false, true, true], 'git: off in the one worktree, on in the others');
  for (const w of [off, on]) {
    const gi = P.gitInfo(w);
    assert.strictEqual(fs.realpathSync(gi.top), fs.realpathSync(w), 'the worktree is the top');
    assert.strictEqual(fs.realpathSync(gi.gitDir), fs.realpathSync(path.join(proj, '.git')), 'and its git dir the one the repo\'s worktrees share');
  }
  for (const order of [[off, on, proj], [on, off, proj], [proj, off, on, off]]) {
    for (const w of order) assert.strictEqual(P.gitFoldsCase(P.gitInfo(w)), own(w), path.basename(w) + ' after ' + order.map((x) => path.basename(x)).join(', '));
  }
  // what came of it: in the worktree where git folds case, a tracked file under a folder renamed in its letters
  for (const [dir, from, to] of [[on, 'Apps', 'apps'], [path.join(on, 'apps'), 'One', 'one']]) { fs.renameSync(path.join(dir, from), path.join(dir, from + '-moving')); fs.renameSync(path.join(dir, from + '-moving'), path.join(dir, to)); }
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(off)), false, '(the other worktree asked first)');
  assert.strictEqual(P.gitTracked(P.gitInfo(on), path.join(on, 'apps', 'one', '.codex', 'config.toml')), true, 'tracked, whatever the worktree next to it has set');
  // and a setting changed where the repo's own config file is not touched at all (here: the worktree's) is heeded at once
  git(on, 'config', '--worktree', 'core.ignorecase', 'false');
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(on)), false, 'turned off for this worktree');
  git(on, 'config', '--worktree', '--unset', 'core.ignorecase');
  assert.strictEqual(P.gitFoldsCase(P.gitInfo(on)), true, 'and back to the repo\'s');
  // nor does the answer wait for a file of the repo to change: the user's own config (no file of the repo is touched)
  const mine = path.join(tmp(), 'gitconfig'), keepGlobal = process.env.GIT_CONFIG_GLOBAL;
  git(proj, 'config', '--unset-all', 'core.ignorecase');
  try {
    process.env.GIT_CONFIG_GLOBAL = mine;
    const seen = [];
    for (const v of ['true', 'false', 'true']) {
      fs.writeFileSync(mine, '[core]\n\tignorecase = ' + v + '\n');
      if (own(proj) !== (v === 'true')) { seen.length = 0; break; }   // (a git that does not read GIT_CONFIG_GLOBAL: before 2.32)
      seen.push([P.gitFoldsCase(P.gitInfo(proj)), v === 'true']);
    }
    for (const [got, want] of seen) assert.strictEqual(got, want, 'the user\'s setting, as it is now');
  } finally { if (keepGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = keepGlobal; }
});

// (the review of the two questions put in one call, shown with git's output played: a path may hold a line break
// itself - not on Windows, on a Mac or Linux it may - and then the lines of the one answer do not say which is the
// top and which the git dir. Cut at the first line break, the repo was another folder, not marked broken, and what is
// tracked in the real one was not. Anything but two lines: each is asked alone, as it was before.)
test('2026-12-26: a project path with a line break in it - the top and the git dir are each git\'s own answer, not two halves of one', (t) => {
  const cp = require('child_process'), id = require.resolve('../lib/portability'), keepExec = cp.execFileSync, keepMod = require.cache[id];
  // git's answers played (any system): the top holds a line break
  const TOP = path.join(tmp(), 'pro\nject'), COMMON = '.git';
  const calls = [];
  let played;
  try {
    cp.execFileSync = (cmd, args, o) => {
      if (cmd === 'git' && Array.isArray(args) && args.includes('rev-parse')) {
        const want = args.filter((a) => a.startsWith('--'));
        calls.push(want.join(' '));
        return want.map((w) => (w === '--show-toplevel' ? TOP : COMMON)).join('\n') + '\n';
      }
      return keepExec(cmd, args, o);
    };
    delete require.cache[id];
    played = require('../lib/portability').gitInfo(TOP);
  } finally { cp.execFileSync = keepExec; require.cache[id] = keepMod; }
  assert.deepStrictEqual(played, { top: TOP, gitDir: path.resolve(TOP, COMMON) }, 'the top is the whole path, the git dir the one under it (asked: ' + calls.join(' | ') + ')');
  assert.deepStrictEqual(calls, ['--show-toplevel --git-common-dir', '--show-toplevel', '--git-common-dir'], 'both in one call first; that not saying which is which, each alone');
  // and an ordinary path is one call
  const { proj } = r16Proj('');
  let n = 0, folds = 0;
  try {
    cp.execFileSync = (cmd, args, o) => { if (cmd === 'git' && Array.isArray(args)) { if (args.includes('rev-parse')) n++; if (args.includes('core.ignorecase')) folds++; } return keepExec(cmd, args, o); };
    delete require.cache[id];
    const P2 = require('../lib/portability'), gi = P2.gitInfo(proj);
    assert.ok(gi && !gi.broken && fs.realpathSync(gi.gitDir) === fs.realpathSync(path.join(proj, '.git')), 'an ordinary repo: ' + JSON.stringify(gi));
    for (const name of ['a.toml', 'b.toml', 'c.toml']) { P2.gitFoldsCase(gi); P2.gitTracked(gi, path.join(proj, name)); }
  } finally { cp.execFileSync = keepExec; require.cache[id] = keepMod; }
  assert.strictEqual(n, 1, 'the repo is asked about once');
  assert.strictEqual(folds, 1, 'and whether it folds case once for that gitInfo, however many files are asked about');
  // the real thing, where a folder can be named so
  const real = path.join(tmp(), 'pro\nject');
  try { fs.mkdirSync(real); } catch (e) { t.diagnostic('no folder with a line break in its name on this system: played only'); return; }
  execFileSync('git', ['init', '-q'], { cwd: real });
  mk(path.join(real, 'mine.toml'), 'x\n'); r16Commit(real, 'mine.toml');
  const gi = P.gitInfo(real);
  assert.ok(gi && !gi.broken, 'git answers');
  assert.strictEqual(fs.realpathSync(gi.top), fs.realpathSync(real), 'the top is the folder');
  assert.strictEqual(fs.realpathSync(gi.gitDir), fs.realpathSync(path.join(real, '.git')), 'the git dir is its .git');
  assert.strictEqual(P.gitTracked(gi, path.join(real, 'mine.toml')), true, 'and a tracked file is tracked');
});


// (the same review: the one way to a "not known" that no test went down - git answers about the repo, and the one
// call that reads the file out of the last commit does not come back)
test('2026-12-26: git answering about the repo but not about the file (the call timing out) - not known, which is not "not in git"', () => {
  const { proj } = r16Proj('');
  r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] } });
  r16Commit(proj, '.mcp.json');
  const cp = require('child_process'), id = require.resolve('../lib/portability'), keepSpawn = cp.spawnSync, keepMod = require.cache[id];
  let asked = 0, got, info, uncommitted;
  try {
    cp.spawnSync = (cmd, args, o) => {
      if (cmd === 'git' && Array.isArray(args) && args.includes('cat-file')) { asked++; return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
      return keepSpawn(cmd, args, o);
    };
    delete require.cache[id];
    const P2 = require('../lib/portability');   // (the module takes spawnSync when it is loaded: loaded again, with this one)
    info = P2.gitInfo(proj);
    got = P2.gitHoldsAsIs(info, path.join(proj, '.mcp.json'));
    mk(path.join(proj, 'other.json'), '{}');
    uncommitted = P2.gitHoldsAsIs(info, path.join(proj, 'other.json'));
  } finally { cp.spawnSync = keepSpawn; require.cache[id] = keepMod; }
  assert.ok(info && !info.broken, 'git answered about the repo');
  assert.ok(asked >= 2, 'the file was asked about');
  assert.strictEqual(got, null, 'not known');
  assert.strictEqual(uncommitted, null, 'nor for a file that is in no commit: no answer is no answer');
  assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(proj), path.join(proj, '.mcp.json')), true, '(and with git answering: yes)');
  // (the review of the change that asks the index for its spelling, measured: that one question failing had turned a
  // plain "different" into "not known" - and a key was written. What is known stays known; and where the last commit
  // has the file under our spelling, the index is not asked at all.)
  r26Mcp(proj, { plain: { command: 'node', args: ['p.js'] }, more: { command: 'node', args: ['m.js'] } });   // changed since the commit
  mk(path.join(proj, 'new.json'), '{}');   // in no commit
  const keepExec = cp.execFileSync;
  let indexAsked = 0, askedForChanged = -1, changed, fresh;
  try {
    cp.execFileSync = (cmd, args, o) => {
      if (cmd === 'git' && Array.isArray(args) && args.includes('ls-files') && args.includes('-z')) { indexAsked++; throw Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }); }
      return keepExec(cmd, args, o);
    };
    delete require.cache[id];
    const P3 = require('../lib/portability');
    const gi = P3.gitInfo(proj);
    changed = P3.gitHoldsAsIs(gi, path.join(proj, '.mcp.json'));
    askedForChanged = indexAsked;
    fresh = P3.gitHoldsAsIs(gi, path.join(proj, 'new.json'));
  } finally { cp.execFileSync = keepExec; require.cache[id] = keepMod; }
  assert.strictEqual(changed, false, 'committed and changed since: different - that is known, whatever the index says or does not');
  assert.strictEqual(askedForChanged, 0, 'and the index is not asked about a file the last commit has under this spelling');
  assert.strictEqual(fresh, false, 'in no commit, and the index not answering: still no');
});

// (the review of that, measured: with two spellings to ask by - a project path typed in other letters - the one not
// coming back and the other found in the last commit and different was "not known", and what is not known is carried.
// Found and different is the answer, whatever became of the other spelling.)
test('2026-12-26: asked by two spellings, one call not coming back and the other finding the file changed - different, not "not known"', (t) => {
  const { proj } = r16Proj('');
  const sub = path.join(proj, 'apps', 'one'), typed = path.join(proj, 'Apps', 'One'), file = path.join(typed, '.mcp.json');
  const servers = { plain: { command: 'node', args: ['p.js'] } };
  mk(path.join(sub, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
  if (!fs.existsSync(file)) { t.skip('this disk tells Apps from apps: there is one spelling only'); return; }
  r16Commit(proj, 'apps/one/.mcp.json');
  const rels = P.gitRels(P.gitInfo(typed), file);
  if (!rels.includes('apps/one/.mcp.json') || rels.length < 2) { t.skip('the disk\'s own spelling is not given here: ' + rels.join(' | ')); return; }
  const lost = 'HEAD:' + rels.find((rel) => rel !== 'apps/one/.mcp.json');
  const cp = require('child_process'), id = require.resolve('../lib/portability'), keepSpawn = cp.spawnSync, keepMod = require.cache[id];
  let asked = 0, unchanged, changed;
  try {
    cp.spawnSync = (cmd, args, o) => {
      if (cmd === 'git' && Array.isArray(args) && args.includes(lost)) { asked++; return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }), stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
      return keepSpawn(cmd, args, o);
    };
    delete require.cache[id];
    const P2 = require('../lib/portability');
    const gi = P2.gitInfo(typed);
    unchanged = P2.gitHoldsAsIs(gi, file);
    mk(path.join(sub, '.mcp.json'), JSON.stringify({ mcpServers: Object.assign({ more: { command: 'node', args: ['m.js'] } }, servers) }));
    changed = P2.gitHoldsAsIs(gi, file);
  } finally { cp.spawnSync = keepSpawn; require.cache[id] = keepMod; }
  assert.strictEqual(asked, 2, 'the one spelling was asked both times, and did not come back');
  assert.strictEqual(unchanged, true, 'the other spelling finds the file as it is: git holds it');
  assert.strictEqual(changed, false, 'and finds it changed: different - that is known');
});

test('2026-12-26: a .mcp.json git holds as it is goes where git lists (nothing new for git), is taken out again once it is changed, and comes back once that is committed', () => {
  const { home, proj } = r16Proj('');
  mk(path.join(home, '.claude.json'), '{}');
  r13Plugin(home, proj);
  const dests = r26Tracked(proj);
  const servers = { positional: { command: 'node', args: ['s3.js', R9_SECRET] }, plain: { command: 'node', args: ['p.js'] }, envkey: { command: 'node', args: ['s5.js'], env: { API_KEY: R9_SECRET } } };
  r26Mcp(proj, servers); r16Commit(proj, '.mcp.json');
  assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(proj), path.join(proj, '.mcp.json')), true, 'committed, unchanged');
  const sync = () => ({ codex: P.syncPortability(home, proj, { provider: 'codex' }), gemini: P.syncPortability(home, proj, { provider: 'gemini' }) });
  const has = (p, mark) => read(dests[p]).includes(mark);
  let r = sync();
  for (const p of ['codex', 'gemini']) {
    assert.ok(has(p, 'p.js') && has(p, 's3.js') && has(p, 'kit.js'), p + ': the entries are carried - what is in them git has already');
    assert.ok(!r[p].skipped.some((x) => x.includes('都不抄')), p + ': nothing said');
    assert.notStrictEqual(A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'positional').providers[p].status, 'blocked', p + ': the ledger: carried');
  }
  // one more server written into it, not committed
  r26Mcp(proj, Object.assign({ added: { command: 'node', args: ['a.js', R9_SECRET + '-2'] } }, servers));
  r = sync();
  for (const p of ['codex', 'gemini']) {
    assert.ok(!has(p, 'p.js') && !has(p, 's3.js') && !has(p, 'a.js'), p + ': the entries of the file come out of the tracked destination');
    assert.ok(has(p, 'kit.js'), p + ': the server of the project\'s plugin is no part of that file: it stays');
    assert.ok(!r10HoldsKey(dests[p]), p + ': the key is not there');
    assert.strictEqual(r[p].skipped.filter((x) => x === 'MCP 專案（added、positional、plain、envkey）→ ' + R26_WORD[p] + '：' + R26_HELD(dests[p], '已被 git 追蹤')).length, 1, p + ': said: ' + r[p].skipped.join(' | '));
  }
  // (and the key Gemini's .env held for an entry of the file while it was carried goes with the entry)
  assert.deepStrictEqual(r26KeyFiles(proj, home), [], 'the key is left in no file but the .mcp.json');
  // committed: carried again
  r16Commit(proj, '.mcp.json');
  r = sync();
  for (const p of ['codex', 'gemini']) {
    assert.ok(has(p, 'p.js') && has(p, 's3.js') && has(p, 'a.js') && has(p, 'kit.js'), p + ': back');
    assert.ok(!r[p].skipped.some((x) => x.includes('都不抄')), p + ': nothing said');
  }
});

test('2026-12-26: gitHoldsAsIs - the content on disk is the content of the last commit (not: the index calls it unchanged)', () => {
  const f = (proj) => path.join(proj, '.mcp.json');
  const asIs = (proj, file) => P.gitHoldsAsIs(P.gitInfo(proj), file || f(proj));
  {
    const dir = tmp(); mk(f(dir), '{}');
    assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(dir), f(dir)), false, 'no repo: no');
    assert.strictEqual(P.gitHoldsAsIs(null, f(dir)), false, 'no repo to ask: no');
    assert.strictEqual(P.gitHoldsAsIs({ top: dir, gitDir: '', broken: true }, f(dir)), null, 'git not answering: not known - which is not a no');
  }
  const { proj } = r16Proj('');
  assert.strictEqual(asIs(proj), false, 'no file: no');
  mk(f(proj), '{"mcpServers":{}}\n');
  assert.strictEqual(asIs(proj), false, 'not added: no');
  execFileSync('git', ['add', '-f', '.mcp.json'], { cwd: proj });
  assert.strictEqual(asIs(proj), false, 'only staged, no commit yet: no');
  r16Commit(proj, '.mcp.json');
  assert.strictEqual(asIs(proj), true, 'committed: yes');
  mk(f(proj), '{"mcpServers":{"a":{"command":"x"}}}\n');
  assert.strictEqual(asIs(proj), false, 'changed: no');
  execFileSync('git', ['add', '-f', '.mcp.json'], { cwd: proj });
  assert.strictEqual(asIs(proj), false, 'the change staged: still not in a commit');
  execFileSync('git', ['reset', '-q', '--', '.mcp.json'], { cwd: proj });
  for (const mark of ['--skip-worktree', '--assume-unchanged']) {
    execFileSync('git', ['update-index', mark, '.mcp.json'], { cwd: proj });
    assert.strictEqual(gitStatus(proj).includes('.mcp.json'), false, mark + ': git status does not list the change');
    assert.strictEqual(asIs(proj), false, mark + ': and the file is still not what git holds');
    execFileSync('git', ['update-index', mark.replace('--', '--no-'), '.mcp.json'], { cwd: proj });
  }
  mk(f(proj), '{"mcpServers":{}}\n');
  assert.strictEqual(asIs(proj), true, 'written back as it was: yes');
  assert.strictEqual(asIs(proj, proj), false, 'a folder: no');
  // line endings are no difference, whichever way the repo is set
  execFileSync('git', ['config', 'core.autocrlf', 'true'], { cwd: proj });
  mk(f(proj), '{"mcpServers":{}}\r\n');
  assert.strictEqual(asIs(proj), true, 'CRLF on disk, LF in the commit, autocrlf on: the same content');
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: proj });
  assert.strictEqual(asIs(proj), true, 'CRLF on disk, LF in the commit, autocrlf off: line endings are not content');
  // (the first review, measured - a committed file git itself calls unchanged was called changed:)
  // a blob that is CRLF in the repo, on a machine with autocrlf on
  r16Commit(proj, '.mcp.json');
  execFileSync('git', ['config', 'core.autocrlf', 'true'], { cwd: proj });
  assert.strictEqual(gitStatus(proj).includes('.mcp.json'), false, 'a CRLF blob, autocrlf on: git calls the file unchanged');
  assert.strictEqual(asIs(proj), true, 'and so it is');
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: proj });
  // a .gitattributes rule that names the file
  mk(path.join(proj, '.gitattributes'), '.mcp.json text eol=crlf\n');
  mk(f(proj), '{"mcpServers":{"b":{"command":"y"}}}\r\n');
  r16Commit(proj, '.gitattributes', '.mcp.json');
  assert.strictEqual(gitStatus(proj).includes('.mcp.json'), false, 'eol=crlf by name: git calls the file unchanged');
  assert.strictEqual(asIs(proj), true, 'and so it is');
  fs.rmSync(path.join(proj, '.gitattributes')); execFileSync('git', ['rm', '-q', '--cached', '.gitattributes'], { cwd: proj });
  // a project that is a folder of the repo
  const sub = path.join(proj, 'apps', 'one');
  mk(f(sub), '{"mcpServers":{}}\n');
  assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(sub), f(sub)), false, 'in a subfolder, not committed: no');
  r16Commit(proj, 'apps/one/.mcp.json');
  assert.strictEqual(P.gitHoldsAsIs(P.gitInfo(sub), f(sub)), true, 'committed: yes');
});

test('2026-12-26: author, authors and authority are names, not keys', () => {
  const S = R9_SECRET;
  for (const a of [['--author=Jane'], ['--author', 'Jane'], ['--authors=a,b'], ['--authority', 'https://login.example.invalid'], ['--git-author', 'Jane']]) assert.strictEqual(P.argsHoldSecret(a), false, a.join(' '));
  for (const a of [['--auth=' + S], ['--auth', S], ['--auth-token', S], ['--authorization=' + S], ['--authkey', S], ['--oauth-secret', S]]) assert.strictEqual(P.argsHoldSecret(a), true, a.join(' '));
  for (const k of ['AUTHOR', 'GIT_AUTHOR_NAME', 'AUTHORS', 'AUTHORITY', 'AUTHORITY_URL']) assert.strictEqual(P.mcpLiteralSecret({ env: { [k]: 'Jane' } }), false, k);
  for (const k of ['AUTH', 'AUTH_TOKEN', 'MY_AUTH', 'AUTHORIZATION', 'AUTHOR_TOKEN', 'OAUTH_SECRET']) assert.strictEqual(P.mcpLiteralSecret({ env: { [k]: S } }), true, k);
  assert.strictEqual(P.mcpLiteralSecret({ headers: { Authorization: 'Bearer ' + S } }), true, 'the Authorization header');
});

test('review round 16: the one question (openKind) - no repo, a plain file, a tracked one, one brought back in, one reached through a link out of the repo', () => {
  const { proj } = r16Proj('!*.toml\n');
  const gi = P.gitInfo(proj);
  mk(path.join(proj, 'a.toml'), 'x\n'); mk(path.join(proj, 'b.txt'), 'x\n'); mk(path.join(proj, 'c.txt'), 'x\n');
  execFileSync('git', ['add', 'c.txt'], { cwd: proj });
  assert.strictEqual(P.openKind(null, path.join(proj, 'a.toml')), '', 'no repo: nothing to ask');
  assert.strictEqual(P.openKind(gi, path.join(proj, 'b.txt')), '', 'a file no rule speaks of');
  assert.strictEqual(P.openKind(gi, path.join(proj, 'sub', 'not-there-yet.txt')), '', 'nor one that is not there yet');
  assert.strictEqual(P.openKind(gi, path.join(proj, 'c.txt')), 'tracked');
  assert.strictEqual(P.openToGit(gi, path.join(proj, 'c.txt')), '已被 git 追蹤');
  assert.strictEqual(P.openKind(gi, path.join(proj, 'a.toml')), 'negated');
  assert.strictEqual(P.openKind(gi, path.join(proj, '.codex', 'config.toml')), 'negated', 'one that is not there yet, by the rule that would bring it back');
  assert.strictEqual(P.openToGit(gi, path.join(proj, 'a.toml')), R16_WHY);
  // through a link that leads out of the repo: not a path of this repo's - as before (written, the second look speaks)
  const out = tmp();
  let linked = true; try { fs.symlinkSync(out, path.join(proj, 'linked'), 'junction'); } catch (e) { linked = false; }
  if (linked) assert.strictEqual(P.openKind(gi, path.join(proj, 'linked', 'x.toml')), '', 'through a link out of the repo');
  // and a folder that is no repo at all: the local server is written as it always was
  const home = tmp(), bare = tmp();
  mk(path.join(bare, 'CLAUDE.md'), '# bare\n'); mk(path.join(bare, '.gitignore'), '!*.toml\n');
  r13Local(home, bare, { localsrv: R16_SRV() });
  const r = P.syncPortability(home, bare, { provider: 'codex' });
  assert.ok(r16Has(path.join(bare, '.codex', 'config.toml')), 'no repo: written');
  assert.ok(![...r.skipped, ...r.degraded].some((x) => x.includes('沒辦法排除在 git 之外')), 'and nothing said of git');
});

test('review round 16: the rest of what the second review found - the .env that is emptied goes, the ledger says what the sync does with the env and the .env', () => {
  // only the .env comes back in, after the key was written into it: the board's lines come out and the empty file goes
  {
    const { home, proj } = r16Proj('');
    r13Local(home, proj, { localsrv: R16_SRV() });
    P.syncPortability(home, proj, { provider: 'gemini' });
    const env = path.join(proj, '.gemini', '.env');
    assert.ok(r16Has(env), 'the key is in the .env');
    mk(path.join(proj, '.gitignore'), '!.env\n');
    P.syncPortability(home, proj, { provider: 'gemini' });
    assert.ok(!fs.existsSync(env), 'the emptied .env is not left in git\'s sight');
    assert.deepStrictEqual(r16Seen(proj), []);
    // the ledger: the server is carried, and its secret is said to be the board's to inject
    const row = A.inventory(home, proj, {}).rows.find((x) => x.kind === 'mcp' && x.name === 'localsrv');
    assert.notStrictEqual(row.providers.gemini.status, 'blocked');
    assert.ok(row.providers.gemini.reasons.some((x) => x.startsWith(env + ' ' + R16_WHY + '，secret 不寫進去')), row.providers.gemini.reasons.join(' | '));
  }
  // settings.local.json's env: the ledger does not say "also written into config.toml / .env" of a file it is kept out of
  {
    const { home, proj } = r16Proj(R16_NEGATE);
    mk(path.join(home, '.claude.json'), '{}');
    mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_LOCAL_VAR: 'v' } }));
    const envRow = (h, p) => A.inventory(h, p, {}).rows.find((x) => x.kind === 'settings' && x.scope === '專案本機' && /env/.test(x.name));
    const row = envRow(home, proj);
    assert.ok(row, 'the ledger has the env of settings.local.json');
    for (const [p, f] of [['codex', path.join(proj, '.codex', 'config.toml')], ['gemini', path.join(proj, '.gemini', '.env')]]) {
      const said = [...row.providers[p].reasons, ...row.providers[p].notes];
      assert.ok(said.some((x) => x.startsWith(f + ' ' + R16_WHY + '，settings.local.json 的 env 不寫進去')), p + ': ' + said.join(' | '));
      assert.ok(!said.some((x) => x.startsWith('另寫進 ')), p + ': not "also written into"');
    }
    const { home: h2, proj: p2 } = r16Proj('');
    mk(path.join(h2, '.claude.json'), '{}');
    mk(path.join(p2, '.claude', 'settings.local.json'), JSON.stringify({ env: { MY_LOCAL_VAR: 'v' } }));
    const plain = envRow(h2, p2);
    assert.ok(plain.providers.codex.notes.some((x) => x.startsWith('另寫進 config.toml')) && plain.providers.gemini.notes.some((x) => x.startsWith('另寫進 .gemini/.env')), 'the control: said as before');
    // a settings.local.json whose env holds only what is never carried: git is not asked, nothing is said of it
    const { home: h3, proj: p3 } = r16Proj(R16_NEGATE);
    mk(path.join(h3, '.claude.json'), '{}');
    mk(path.join(p3, '.claude', 'settings.local.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'x' } }));
    const r = P.syncPortability(h3, p3, { provider: 'codex' });
    assert.ok(!r.degraded.some((x) => x.includes('settings.local.json 的 env/model 不寫進去')), 'nothing to write, nothing said: ' + r.degraded.join(' | '));
  }
});
