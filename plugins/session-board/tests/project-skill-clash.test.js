'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/project-skill-clash.test.js
// A project-scope plugin's skill (or command) whose flattened name is already a personal skill folder gets its plugin's
// prefix (2026-12-22): in Claude they never met - harness:review and codex:review are namespaced - but Codex was handed
// both as "review". Tried with the real Codex CLI: renamed, /harness:review went to .agents/skills/harness-review. A
// project's own skill has no namespace in Claude either, so it keeps its name.
const fs = require('fs'), path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { tmpDir } = require('./_tmp');
const P = require(path.join(__dirname, '..', 'lib', 'portability'));

function setup() {
  const root = tmpDir('sb-skillclash-'), home = path.join(root, 'home'), proj = path.join(root, 'proj'), plug = path.join(root, 'plug');
  const skill = (dir, name, desc) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + desc + '\n---\nbody\n'); };
  skill(path.join(plug, 'skills', 'review'), 'review', 'health check of the harness');
  skill(path.join(plug, 'skills', 'init'), 'init', 'install the harness');
  fs.mkdirSync(path.join(plug, 'commands'), { recursive: true });
  fs.writeFileSync(path.join(plug, 'commands', 'status.md'), '---\ndescription: say the status\n---\nsay it\n');
  skill(path.join(proj, '.claude', 'skills', 'deploy'), 'deploy', 'the project own deploy');
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'harness@m': [{ scope: 'project', projectPath: proj, installPath: plug, version: '1.0.0' }] } }));
  return { home, proj, skill };
}
const sync = (home, proj) => P.syncAll(home, proj, { provider: 'codex', hooks: false, promptHooks: false, modelMap: {} });
const names = (d) => { try { return fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, 'SKILL.md'))).sort(); } catch (e) { return []; } };

test('a project plugin skill or command meeting a personal skill of its name takes its plugin prefix; the project own keeps its name', () => {
  const { home, proj, skill } = setup();
  const projSkills = path.join(proj, '.agents', 'skills');
  // nothing personal of those names: as they are
  sync(home, proj);
  assert.deepStrictEqual(names(projSkills), ['deploy', 'init', 'review', 'status']);
  // personal ones of the same names appear (as the codex plugin's review command-skill did on the user's machine)
  for (const n of ['review', 'status', 'deploy']) skill(path.join(home, '.agents', 'skills', n), n, 'personal ' + n);
  const r = sync(home, proj);
  assert.deepStrictEqual(names(projSkills), ['deploy', 'harness-review', 'harness-status', 'init'], 'the plugin ones renamed, the old copies swept, the project own deploy kept');
  assert.match(fs.readFileSync(path.join(projSkills, 'harness-review', 'SKILL.md'), 'utf8'), /^name: "?harness-review"?$/m);
  assert.ok(r.degraded.some((x) => /harness:review/.test(x) && /harness-review/.test(x)), 'said in the report: ' + JSON.stringify(r.degraded));
  assert.ok((r.mappings || []).some((m) => m.to === 'harness-review'), 'and in the mappings');
  // again: nothing moves
  sync(home, proj);
  assert.deepStrictEqual(names(projSkills), ['deploy', 'harness-review', 'harness-status', 'init']);
  // the personal ones gone: back to the plain names
  for (const n of ['review', 'status', 'deploy']) fs.rmSync(path.join(home, '.agents', 'skills', n), { recursive: true });
  sync(home, proj);
  assert.deepStrictEqual(names(projSkills), ['deploy', 'init', 'review', 'status']);
});

