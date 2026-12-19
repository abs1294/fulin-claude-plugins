'use strict';
// Memory conversion (2026-12-19): the asset the first four phases missed.
// Claude's memory is not one file:
//   - auto memory: ~/.claude/projects/<encoded-project>/memory/MEMORY.md
//     (index, first 200 lines / 25KB load each session) + one topic .md per
//     note (user/feedback/project/reference frontmatter). Per project (git
//     root derived), machine-local, on by default; autoMemoryEnabled /
//     autoMemoryDirectory in settings move or disable it.
//   - .claude/rules/**/*.md (personal + project): instruction memory; a
//     `paths:` frontmatter makes a rule load only for matching files.
//   - agent memory: ~/.claude/agent-memory/<agent>/ and
//     <cwd>/.claude/agent-memory/<agent>/ - notes scoped to one agent.
//   - CLAUDE.md itself already mirrors (lib/portability.js).
// The other providers (checked 2026-12-19 against their docs/reviews):
//   - Codex: AGENTS.md chain (32KiB combined cap) plus opt-in local
//     memories under ~/.codex/memories[_v2]/ (MEMORY.md + memory_summary.md,
//     generated in the background, off by default, EEA/UK/CH unavailable).
//     Writing into its generated memories is not a documented interface, so
//     Claude memory rides in the AGENTS.md mirror instead - always loaded,
//     no opt-in needed; the cap is why the section is budgeted below.
//   - Copilot: reads AGENTS.md / CLAUDE.md / .github/copilot-instructions.md
//     and .claude/rules natively; Copilot Memory itself is a GitHub-cloud
//     store (repo facts + user preferences, expires unreinforced) with no
//     local file the board can write - physical limit, said in the ledger.
//     Claude memory rides in the copilot-instructions mirror.
//   - Gemini: GEMINI.md hierarchy is its memory; saved facts are edits to
//     those files (legacy save_memory appended under "## Gemini Added
//     Memories" in ~/.gemini/GEMINI.md; private per-project notes live in
//     ~/.gemini/tmp/<project>/memory/MEMORY.md). Claude memory rides in the
//     GEMINI.md mirror.
// Round trip (other provider -> Claude): what Codex learned into its
// memories files and what Gemini appended under its Added Memories heading
// is harvested back into Claude's auto memory as a topic file
// (from-<provider>.md) with an index line, fingerprinted in the portability
// manifest so it happens once per change and never overwrites a hand edit.
// Copilot's cloud memory cannot be read back (no local file, no documented
// export the board can call) - physical limit. Harvested content is marked
// with its source; the board's own generated mirror sections are never
// harvested back (that would echo Claude memory into itself).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
const isDir = (f) => { try { return fs.lstatSync(f).isDirectory(); } catch (e) { return false; } };
const isFile = (f) => { try { return fs.lstatSync(f).isFile(); } catch (e) { return false; } };
const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch (e) { return []; } };

// Claude encodes a project path by replacing every non-alphanumeric
// character with '-' (C:\work\app -> C--work-app, /home/u/app -> -home-u-app).
const encodeProject = (p) => String(p).replace(/[^A-Za-z0-9]/g, '-');

function claudeSettings(homeDir, cwd) {
  const out = {};
  for (const f of [path.join(homeDir, '.claude', 'settings.json'),
    ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])]) {
    try { Object.assign(out, JSON.parse(fs.readFileSync(f, 'utf8'))); } catch (e) {}
  }
  return out;
}

// Where this project's auto memory lives, or '' when disabled / not found.
// gitTop is passed in by portability (it already shells out for gitInfo).
function autoMemoryDir(homeDir, cwd, gitTop) {
  if (!cwd) return '';
  const settings = claudeSettings(homeDir, cwd);
  if (settings.autoMemoryEnabled === false) return '';
  if (typeof settings.autoMemoryDirectory === 'string' && settings.autoMemoryDirectory.trim()) {
    const d = settings.autoMemoryDirectory.trim().replace(/^~(?=[\\/]|$)/, homeDir);
    return path.isAbsolute(d) ? d : path.join(cwd, d);
  }
  for (const base of [gitTop, cwd]) {
    if (!base) continue;
    const d = path.join(homeDir, '.claude', 'projects', encodeProject(path.resolve(base)), 'memory');
    if (isDir(d)) return d;
  }
  return '';
}
const autoMemoryDisabled = (homeDir, cwd) => claudeSettings(homeDir, cwd).autoMemoryEnabled === false;

// Recursive .md listing (rules nest; memory topics are flat but tolerate
// one level). Links are not followed - a linked rule could point anywhere.
function mdFiles(dir, depth = 0, rel = '', out = []) {
  if (depth > 4) return out;
  for (const n of ls(dir)) {
    const f = path.join(dir, n);
    let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) mdFiles(f, depth + 1, rel ? rel + '/' + n : n, out);
    else if (st.isFile() && n.endsWith('.md')) out.push({ file: f, rel: rel ? rel + '/' + n : n });
  }
  return out;
}

// Everything memory-shaped on the Claude side for this home + folder.
function collect(homeDir, cwd, gitTop) {
  const autoDir = autoMemoryDir(homeDir, cwd, gitTop);
  const agentMemory = [];
  for (const [scope, base] of [['個人', path.join(homeDir, '.claude', 'agent-memory')],
    ...(cwd ? [['專案', path.join(cwd, '.claude', 'agent-memory')]] : [])]) {
    for (const agent of ls(base)) {
      const dir = path.join(base, agent);
      if (!isDir(dir)) continue;
      const files = mdFiles(dir);
      if (files.length) agentMemory.push({ agent, scope, dir, files });
    }
  }
  return {
    autoDir,
    autoDisabled: autoMemoryDisabled(homeDir, cwd),
    autoFiles: autoDir ? mdFiles(autoDir) : [],
    personalRules: mdFiles(path.join(homeDir, '.claude', 'rules')),
    projectRules: cwd ? mdFiles(path.join(cwd, '.claude', 'rules')) : [],
    agentMemory,
  };
}

// Budget: Codex reads at most 32KiB of AGENTS.md combined, and the mirror
// already carries CLAUDE.md + style. Memory that silently pushes rules out
// of the cap would be worse than a stated truncation, so the section is
// capped and overflow is named (file + path) instead of dropped quietly.
const SECTION_MAX = 24 * 1024;
function renderSection(title, files, report, label) {
  if (!files.length) return '';
  // Index first (MEMORY.md), then topic files by name - Claude loads the
  // index every session and topics on demand; the mirror has no on-demand,
  // so topics ride inline until the budget runs out.
  const ordered = [...files].sort((a, b) =>
    (path.basename(a.file) === 'MEMORY.md' ? 0 : 1) - (path.basename(b.file) === 'MEMORY.md' ? 0 : 1)
    || a.rel.localeCompare(b.rel));
  let out = '\n\n## ' + title + '\n';
  let used = 0;
  const overflow = [];
  for (const f of ordered) {
    const text = readText(f.file);
    if (text === null) { overflow.push(f); continue; }
    const body = text.trim();
    if (!body) continue;
    const chunk = '\n### ' + f.rel + '（來源 ' + f.file + '）\n\n' + body + '\n';
    if (used + chunk.length > SECTION_MAX) { overflow.push(f); continue; }
    out += chunk; used += chunk.length;
  }
  if (overflow.length && report) {
    report.degraded.push(label + ' 有 ' + overflow.length + ' 個檔超過說明檔的 memory 預算（' + Math.round(SECTION_MAX / 1024)
      + ' KB，Codex 的 AGENTS.md 總量上限 32 KiB），沒有併進去：'
      + overflow.map((f) => f.rel).join('、') + '（原檔還在，Claude 那邊照常讀）');
  }
  return used ? out : '';
}

// A rule with paths: frontmatter loads only for matching files in Claude;
// the mirrors have no such condition, so it becomes always-on - wider, said.
function rulesSection(files, report, label) {
  if (!files.length) return '';
  for (const f of files) {
    const text = readText(f.file) || '';
    if (/^---[\s\S]*?^paths\s*:/m.test(text) && report) {
      report.degraded.push(label + ' ' + f.rel + ' 有 paths 條件（Claude 只在讀到符合的檔時載入），對面的說明檔沒有這個條件，轉過去變成永遠載入（範圍變寬）');
    }
  }
  return renderSection(label + '（.claude/rules）', files, report, label);
}

const autoSection = (mem, report) => renderSection(
  'Claude 記住的事（auto memory，這個專案的私人筆記）', mem.autoFiles, report, 'auto memory');

// One agent's notes, appended to its converted body so the scope stays
// that agent's instead of widening to every conversation.
function agentSection(mem, agentName, scope, report) {
  const hit = mem.agentMemory.filter((a) => a.agent === agentName && (!scope || a.scope === scope));
  if (!hit.length) return '';
  return renderSection('這個 agent 的 memory（Claude agent-memory）',
    hit.flatMap((a) => a.files), report, 'agent ' + agentName + ' 的 memory');
}

// ---- round trip: what the other provider learned, back into Claude ----
// Sources the board can actually read. Copilot Memory is cloud-only.
function harvestSources(homeDir, cwd, provider) {
  if (provider === 'codex') {
    const out = [];
    for (const base of ['memories', 'memories_v2']) {
      for (const name of ['MEMORY.md', 'memory_summary.md']) {
        const f = path.join(homeDir, '.codex', base, name);
        if (isFile(f)) out.push({ file: f, label: 'Codex memories（' + base + '/' + name + '）' });
      }
    }
    return out;
  }
  if (provider === 'gemini') {
    const out = [];
    const global = path.join(homeDir, '.gemini', 'GEMINI.md');
    const text = readText(global);
    if (text && /^##\s+Gemini Added Memories\s*$/m.test(text)) {
      out.push({ file: global, label: 'Gemini Added Memories', section: 'Gemini Added Memories' });
    }
    // Private per-project notes: the folder name is Gemini's project hash,
    // which the board cannot map back to a cwd reliably - harvested only
    // when exactly one such folder exists, otherwise named in the ledger.
    const tmp = path.join(homeDir, '.gemini', 'tmp');
    const privates = ls(tmp).map((n) => path.join(tmp, n, 'memory', 'MEMORY.md')).filter(isFile);
    if (privates.length === 1) out.push({ file: privates[0], label: 'Gemini 私人專案 memory' });
    else if (privates.length > 1) out.push({ ambiguous: privates, label: 'Gemini 私人專案 memory' });
    return out;
  }
  return [];
}

function extractSection(text, heading) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp('^##\\s+' + heading + '\\s*$').test(l));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s+/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

// Write harvested notes into Claude auto memory. prev = manifest record
// {fp, fileFp} from the last harvest; returns the new record (or prev).
// Never overwrites a hand edit: if the topic file no longer matches what
// the board wrote, the harvest stops and says so.
function harvest(homeDir, cwd, gitTop, provider, prev, report) {
  const sources = harvestSources(homeDir, cwd, provider);
  const parts = [];
  for (const s of sources) {
    if (s.ambiguous) {
      if (report) report.degraded.push(s.label + ' 有 ' + s.ambiguous.length
        + ' 個專案資料夾，看板對不回是哪個專案，沒有帶回 Claude（原檔在 ~/.gemini/tmp/*/memory/）');
      continue;
    }
    let text = readText(s.file);
    if (text === null) continue;
    if (s.section) text = extractSection(text, s.section);
    text = text.trim();
    // Never echo the board's own generated mirror back into Claude.
    if (!text || text.includes('session-board-portability')) continue;
    parts.push('### ' + s.label + '（來源 ' + s.file + '）\n\n' + text);
  }
  if (!parts.length) return prev || null;
  const autoDir = autoMemoryDir(homeDir, cwd, gitTop)
    || (cwd && !autoMemoryDisabled(homeDir, cwd)
      ? path.join(homeDir, '.claude', 'projects', encodeProject(path.resolve(gitTop || cwd)), 'memory') : '');
  if (!autoDir) {
    if (report) report.degraded.push(provider + ' 新學到的 memory 帶不回 Claude：auto memory 被關閉或沒有專案資料夾');
    return prev || null;
  }
  const body = parts.join('\n\n') + '\n';
  const fp = sha1(body);
  if (prev && prev.fp === fp) return prev;
  const topic = path.join(autoDir, 'from-' + provider + '.md');
  const existing = readText(topic);
  if (existing !== null && !(prev && prev.fileFp === sha1(existing))) {
    if (report) report.degraded.push('帶回的 ' + provider + ' memory 寫不進 ' + topic
      + '：那個檔已經存在且不是看板上次寫的（手寫不覆寫），' + provider + ' 的新筆記留在原地');
    return prev || null;
  }
  const content = '---\nname: from-' + provider + '\ndescription: ' + provider
    + ' 在對面新學到的 memory，由看板帶回（來源見內文）\nmetadata:\n  type: project\n---\n\n'
    + '以下是 ' + provider + ' 那邊記下的筆記，看板同步時帶回 Claude 的 auto memory。\n\n' + body;
  try {
    fs.mkdirSync(autoDir, { recursive: true });
    const tmp = topic + '.session-board-portability.tmp';
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, topic);
    // Index line, once - Claude loads MEMORY.md every session.
    const index = path.join(autoDir, 'MEMORY.md');
    const cur = readText(index) || '';
    if (!cur.includes('(from-' + provider + '.md)')) {
      const line = '- [' + provider + ' 帶回的 memory](from-' + provider + '.md) — ' + provider + ' 在對面新學到的筆記\n';
      fs.writeFileSync(index, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + line);
    }
    if (report) report.degraded.push(provider + ' 新學到的 memory 已帶回 Claude auto memory（' + topic + '，索引已加一行）');
    return { fp, fileFp: sha1(content), at: new Date().toISOString() };
  } catch (e) {
    if (report) report.errors.push(topic + '：' + String((e && e.message) || e).slice(0, 120));
    return prev || null;
  }
}

module.exports = {
  encodeProject, extractSection, autoMemoryDir, autoMemoryDisabled, collect, renderSection,
  rulesSection, autoSection, agentSection, harvestSources, harvest, SECTION_MAX,
};
