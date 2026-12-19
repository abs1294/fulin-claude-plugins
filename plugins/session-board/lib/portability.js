'use strict';
// Plugin portability conversion (2026-12-11): the user's Claude assets - agents,
// commands, hooks, CLAUDE.md - converted for Codex, Copilot and Gemini (2026-12-18), following the
// skills sync's rules (lib/codex.js syncSkills): only outputs this sync marked
// are ever overwritten, fingerprints in a manifest keep repeat runs from
// rewriting everything, and failure only ever reports - it never blocks a
// conversation. One exception, decided by the user 2026-12-12: a hand-written
// hooks.json / AGENTS.md in the way is not skipped for good and not merged
// mechanically either - at switch time (relay/handoff, or the first turn that
// needs that provider) the AI itself integrates the hand-written file with the
// converted output (integrateConflicts below): the original is backed up
// first, the merged result is fingerprinted so it happens once, and a failure
// leaves the hand-written file untouched and says why. Other hand-written
// outputs (an agent, a command) are still skipped and reported.
//
// Personal assets go to personal destinations; project assets (phase 2,
// 2026-12-19) stay project-scoped in the conversation's folder - a project's
// hooks/agents/skills becoming personal would run them everywhere, and a
// personal asset written into a project file could be committed. Project
// destinations: Codex .codex/agents, .agents/skills (skills and commands),
// .codex/hooks.json; Copilot .github/agents, .github/prompts, .github/skills,
// .github/hooks; Gemini .gemini/agents, .gemini/commands, .gemini/skills,
// hooks merged into .gemini/settings.json. Only board-marked outputs are
// overwritten or swept; hand-written files follow the same rules as personal
// ones (hooks.json/AGENTS.md/GEMINI.md/copilot-instructions.md conflicts go
// to switch-time AI integration, the rest are skipped and reported).
// CLAUDE.local.md and settings.local.json are private: their content never
// lands in a file git could commit - a mirror carrying local content is put
// in .git/info/exclude (never the tracked .gitignore), and when the mirror
// is already tracked the local part is injected by the board at send time
// instead (lib/chat.js). @imports are expanded recursively (cycle/missing
// reported, sensitive files refused). Settings map conservatively: env goes
// to board spawn injection plus each provider's safe file (0600), deny/ask
// permissions become a board guard hook (never widened), allow is not
// carried, model names are not pinned (phase 4 mapping table interface),
// and keys with no counterpart are named in the report/ledger.
//
// A sync writes only the provider it is for (2026-12-12): a Codex turn used to
// also rewrite Copilot's agents/hooks/instructions, so merely opening Codex
// changed Copilot's setup (and a hand-written Copilot file became a conflict
// nobody asked about). Shared destinations the providers read - the skills
// folder (all three), command-skills, the hook shim - are written either way;
// the project AGENTS.md is Codex/Copilot's, the project GEMINI.md is Gemini's,
// and a Gemini sync writes neither of the other two's files (2026-12-18). The other provider's outputs are left exactly as they were,
// manifest entries included, until a sync for that provider runs. Converted
// hooks are on by default at personal level, as before, but can be switched
// off (the portabilityHooks setting, server.js): off means no hook config is
// written for the target provider, and switching it off removes every
// provider's generated hook config there and then (removeGeneratedHooks -
// waiting for the next sync would leave them running in a terminal the user
// opens themselves, which is exactly what off is for), while a hand-written
// or AI-integrated hooks file is never touched.
//
// Destinations, verified 2026-12-11 against the providers' docs:
//   agents   -> ~/.copilot/agents/<name>.agent.md (GitHub custom-agents docs)
//               ~/.codex/agents/<name>.toml (Codex subagents docs: name,
//               description, developer_instructions are the required fields)
//   commands -> ~/.agents/skills/<name>/SKILL.md for Codex (a command is a
//               user-invoked skill there) and ~/.copilot/prompts/<name>.prompt.md
//               for Copilot (prompt files; note the CLI surface for prompt
//               files is thinner than VS Code's - the file is still the
//               documented format, and the skill copy serves Codex either way)
//   hooks    -> ~/.codex/hooks.json (Codex hooks docs: same three-level shape
//               as Claude's) and ~/.copilot/hooks/session-board-portability.json
//               (GitHub hooks reference: version 1, camelCase event names),
//               every entry pointing at the payload shim below
//   CLAUDE.md-> ~/.codex/AGENTS.md + ~/.copilot/copilot-instructions.md
//               (personal), <cwd>/AGENTS.md (project)
// Gemini (2026-12-18, its docs; not yet run against a real CLI):
//   agents   -> ~/.gemini/agents/<name>.md (name/description frontmatter)
//   commands -> ~/.gemini/commands/<name>.toml (description + prompt, {{args}}),
//               beside the shared command-skill Gemini reads via ~/.agents/skills
//   hooks    -> merged into ~/.gemini/settings.json's hooks, BeforeTool /
//               AfterTool / SessionStart / BeforeAgent / AfterAgent /
//               PreCompress / SessionEnd / Notification. That file is Gemini's
//               own settings (MCP servers, auth choices live there too), so it
//               is never emitted whole: only the entries this sync wrote (the
//               shim command naming --provider gemini) are replaced or removed,
//               everything else in the file is left exactly as it was, and a
//               file that does not parse is left alone and reported.
//   CLAUDE.md-> ~/.gemini/GEMINI.md (personal), <cwd>/GEMINI.md (project);
//               AGENTS.md is not read by Gemini without a context.fileName
//               setting, so the mirror is GEMINI.md, not a settings edit.
//   MCP      -> mcpServers in the same settings file (user scope), and
//               <cwd>/.gemini/settings.json for project scope; see the MCP
//               section below for all three providers.
//
// What cannot cross natively, said plainly and recorded in the manifest's
// skipped / degraded lists rather than silently dropped: Claude model names
// (opus etc. mean nothing to the other providers, so no model is pinned) and
// non-command hook handlers (prompt/agent/http).
// Phase 3 (2026-12-19): hooks that read transcript_path (flagged by a static
// scan) get a Claude-shaped copy instead of the provider's own format - the
// shim rewrites transcript_path to a translation in the state folder
// (lib/transcript.js, emitted beside the shim): a board conversation's copy
// is generated live from the board's message log, a terminal session's is
// translated from that provider's transcript file by a defensive parser,
// and a file that yields nothing falls back to the original path and is
// recorded for the ledger. The copy is read-only for hooks: writing back
// into transcript_path is not supported, said in the ledger. Plugin scripts
// a converted hook/skill/agent/command references are snapshotted whole
// into the state folder (fingerprinted, versioned, size-capped) and the
// references rewritten to the snapshot, so deleting or renaming the source
// plugin does not break the converted side; over the cap, or a hand-written
// folder in the way, the original path stays and the report says why.
// Phase 1 board proxy (2026-12-18): what a provider cannot do itself, the
// board does around the turn it launches - Copilot UserPromptSubmit hooks run
// in the board before the prompt is sent (Copilot's own event ignores hook
// output, so that event is no longer converted there, or it would run twice),
// PostToolUseFailure fires from the board's event stream for all three, and
// Codex Notification fires from the board when a turn ends. Agent tools /
// disallowedTools travel as a board guard hook in the shim (PreToolUse /
// BeforeTool): it can only enforce when the provider's payload names the
// agent, and only inside board-launched conversations - said in the ledger.
// One more host rule no conversion can bypass: Codex runs a non-managed hook
// only after the user reviews/trusts its exact definition (/hooks in the CLI),
// so converted hooks may sit idle until trusted once - and again whenever the
// generated definition changes.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const MARK = 'session-board-portability';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

// ---- frontmatter (the YAML subset agent/command files actually use) ----
// Scalars (plain, quoted, block > and |), inline lists, and dash lists. Why
// not a YAML library: the board has no dependencies, and these files use only
// name/description/model/skills/tools/argument-hint (2026-12-11 inventory).
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(String(text || ''));
  if (!m) return { fields: {}, body: String(text || '') };
  const fields = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1], rest = kv[2].trim();
    if (rest === '>' || rest === '|' || rest === '>-' || rest === '|-') {
      const buf = [];
      while (i + 1 < lines.length && (/^[ \t]+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) buf.push(lines[++i].trim());
      fields[key] = buf.filter(Boolean).join(rest[0] === '>' ? ' ' : '\n');
    } else if (rest === '') {
      const buf = [];
      while (i + 1 < lines.length && /^[ \t]*-[ \t]+/.test(lines[i + 1])) buf.push(lines[++i].replace(/^[ \t]*-[ \t]+/, '').trim());
      fields[key] = buf.length ? buf : '';
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      fields[key] = rest.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else {
      fields[key] = rest.replace(/^["']|["']$/g, '');
    }
  }
  return { fields, body: String(text).slice(m[0].length) };
}
const yamlStr = (v) => JSON.stringify(String(v == null ? '' : v));   // a JSON string is a valid YAML double-quoted scalar
const resolveRoot = (text, root) => String(text || '')
  .split('${CLAUDE_PLUGIN_ROOT}').join(root).split('$CLAUDE_PLUGIN_ROOT').join(root);

// ---- sources ----
function pluginRoots(homeDir) {
  const out = [];
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
    // A plugin switched off in the user's own settings does not run in Claude, so its
    // hooks must not start running in the other providers either; one installed only
    // for a single project is not the user's everywhere, and these destinations are
    // personal. One root per plugin (the user-scope install), or the same hook listed
    // under two versions would run twice (self-review 2026-12-11).
    let off = {};
    try { off = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8')).enabledPlugins || {}; } catch (e) {}
    for (const [id, list] of Object.entries(installed)) {
      if (off[id] === false) continue;
      const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.installPath);
      const pick = entries.find((x) => x.scope === 'user') || entries.find((x) => !x.scope);
      if (pick) out.push({ plugin: String(id).split('@')[0], root: pick.installPath });
    }
  } catch (e) {}
  return out;
}
// Plugins installed for THIS project only (scope project/local, projectPath
// = the conversation folder): their assets are project assets, converted to
// project destinations - never personal ones, or they would run everywhere.
// A plugin disabled in personal or project settings does not run in Claude
// here, so it does not cross either.
function projectPluginRoots(homeDir, cwd) {
  const out = [];
  if (!cwd) return out;
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
    const off = {};
    for (const f of [path.join(homeDir, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
      try { Object.assign(off, JSON.parse(fs.readFileSync(f, 'utf8')).enabledPlugins || {}); } catch (e) {}
    }
    const norm = (x) => path.resolve(String(x || '')).replace(/[\\/]+$/, '').toLowerCase();
    for (const [id, list] of Object.entries(installed)) {
      if (off[id] === false) continue;
      const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.installPath
        && (x.scope === 'project' || x.scope === 'local') && x.projectPath && norm(x.projectPath) === norm(cwd));
      if (entries.length) out.push({ plugin: String(id).split('@')[0], root: entries[0].installPath });
    }
  } catch (e) {}
  return out;
}
// .md files of one kind: personal first (it wins a name), then each plugin's.
// Nested folders (Claude namespaces those as folder:name) are not converted -
// said in the report, not silently dropped (self-review 2026-12-11).
function mdSources(homeDir, kind, report) {
  const out = [];
  const scan = (dir, root, plugin) => {
    let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names.sort()) {
      if (!n.endsWith('.md')) {
        if (report) { try { if (fs.lstatSync(path.join(dir, n)).isDirectory()) report.skipped.push(kind + ' 子資料夾 ' + n + '（' + (plugin || '個人') + '）：巢狀的 agents/commands 不轉，跳過'); } catch (e) {} }
        continue;
      }
      const name = n.slice(0, -3);
      if (!NAME_RE.test(name)) continue;
      const f = path.join(dir, n);
      try { if (fs.lstatSync(f).isFile()) out.push({ name, file: f, root, plugin }); } catch (e) {}   // lstat: links not followed, as skills sync
    }
  };
  scan(path.join(homeDir, '.claude', kind), path.join(homeDir, '.claude'), '');
  for (const p of pluginRoots(homeDir)) scan(path.join(p.root, kind), p.root, p.plugin);
  return out;
}
// Project .md sources: the project's own .claude/<kind> first (it wins a
// name), then project-scope plugins'.
function projectMdSources(homeDir, cwd, kind, report) {
  const out = [];
  const scan = (dir, root, plugin) => {
    let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names.sort()) {
      if (!n.endsWith('.md')) {
        if (report) { try { if (fs.lstatSync(path.join(dir, n)).isDirectory()) report.skipped.push('專案 ' + kind + ' 子資料夾 ' + n + '（' + (plugin || '專案') + '）：巢狀的 agents/commands 不轉，跳過'); } catch (e) {} }
        continue;
      }
      const name = n.slice(0, -3);
      if (!NAME_RE.test(name)) continue;
      const f = path.join(dir, n);
      try { if (fs.lstatSync(f).isFile()) out.push({ name, file: f, root, plugin }); } catch (e) {}
    }
  };
  scan(path.join(cwd, '.claude', kind), path.join(cwd, '.claude'), '');
  for (const p of projectPluginRoots(homeDir, cwd)) scan(path.join(p.root, kind), p.root, p.plugin);
  return out;
}
// Flat namespaces on the other side: a name only one source claims stays bare;
// colliding plugin names get their plugin prefixed (Claude namespaces them as
// plugin:name), and a personal file always keeps the bare name.
function claimNames(sources, report, kind) {
  const byName = new Map();
  for (const s of sources) { if (!byName.has(s.name)) byName.set(s.name, []); byName.get(s.name).push(s); }
  const out = [], used = new Set();
  for (const s of sources) {
    let name = s.name;
    if (byName.get(s.name).length > 1 && s.plugin) name = s.plugin + '-' + s.name;
    if (!NAME_RE.test(name) || used.has(name)) { report.skipped.push(kind + ' ' + s.name + '（' + (s.plugin || '個人') + '）：名稱衝突，跳過'); continue; }
    used.add(name);
    out.push(Object.assign({}, s, { outName: name }));
  }
  return out;
}

// ---- converters (pure: source text in, output text out) ----
function agentBody(fields, body, root) {
  let text = resolveRoot(body, root).trim();
  const skills = Array.isArray(fields.skills) ? fields.skills : fields.skills ? [fields.skills] : [];
  if (skills.length) {
    // Claude preloads these skills into the agent; neither other provider has
    // that field, so the instruction travels in the body instead - the skills
    // themselves are already synced by name (lib/codex.js syncSkills).
    const names = skills.map((s) => String(s).split(':').pop()).join('、');
    text += '\n\n（原 Claude agent 預載的 skills：' + names + '。開始工作前先載入同名 skill，規則都在裡面。）';
  }
  return text;
}
function droppedAgentFields(fields, report, name) {
  if (fields.model) report.degraded.push('agent ' + name + '：model「' + fields.model + '」是 Claude 型號名，不帶過去（用該 provider 的預設）');
  const tools = fields.tools || fields['allowed-tools'];
  if (tools) (report.proxy = report.proxy || []).push('agent ' + name + '：tools 限制（' + (Array.isArray(tools) ? tools.join(', ') : tools) + '）由看板 guard hook 在 PreToolUse 代行攔截（payload 要有 agent 名稱才認得出是哪個 agent）');
  // The mirror image of tools, enforced by the same guard; permissionMode
  // beside it still widens when dropped, so that one stays degraded.
  const dis = fields.disallowedTools || fields['disallowed-tools'];
  if (dis) (report.proxy = report.proxy || []).push('agent ' + name + '：disallowedTools 禁用清單（' + (Array.isArray(dis) ? dis.join(', ') : dis) + '）由看板 guard hook 在 PreToolUse 代行攔截（payload 要有 agent 名稱才認得出是哪個 agent）');
  if (fields.permissionMode) report.degraded.push('agent ' + name + '：permissionMode「' + fields.permissionMode + '」不帶過去（用該 provider 的預設權限）');
  const known = ['name', 'description', 'model', 'skills', 'tools', 'allowed-tools', 'disallowedTools', 'disallowed-tools', 'permissionMode', 'color'];
  const rest = Object.keys(fields).filter((k) => !known.includes(k));
  if (rest.length) report.degraded.push('agent ' + name + '：frontmatter 欄位 ' + rest.join(', ') + ' 沒有對應，不帶過去');
}
function droppedCommandFields(fields, report, name) {
  if (fields['allowed-tools']) report.degraded.push('command ' + name + '：allowed-tools 不帶過去（工具名無法對照）');
  const known = ['name', 'description', 'argument-hint', 'allowed-tools'];
  const rest = Object.keys(fields).filter((k) => !known.includes(k));
  if (rest.length) report.degraded.push('command ' + name + '：frontmatter 欄位 ' + rest.join(', ') + '（model/context/agent 等）沒有對應，不帶過去');
}
function toCopilotAgent(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedAgentFields(fields, report, src.outName);
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(fields.description || src.outName) + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file -->\n\n'
    + agentBody(fields, body, src.root) + '\n';
}
function toCodexAgent(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedAgentFields(fields, report, src.outName);
  // JSON strings are valid TOML basic strings for the escapes JSON emits.
  return '# ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file\n'
    + 'name = ' + JSON.stringify(src.outName) + '\n'
    + 'description = ' + JSON.stringify(String(fields.description || src.outName)) + '\n'
    + 'developer_instructions = ' + JSON.stringify(agentBody(fields, body, src.root)) + '\n';
}
function commandBody(body, root, argWord) {
  return resolveRoot(body, root).trim()
    .split('$ARGUMENTS').join(argWord)
    .replace(/\$([1-9])\b/g, (m, n) => argWord === '${input:arguments}' ? '${input:arg' + n + '}' : '<第 ' + n + ' 個參數>');
}
function toCodexCommandSkill(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedCommandFields(fields, report, src.outName);
  const desc = String(fields.description || src.outName) + (fields['argument-hint'] ? '（參數：' + fields['argument-hint'] + '）' : '');
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(desc) + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file -->\n\n'
    + '（這是原 Claude command /' + src.name + ' 轉成的 skill。使用者呼叫時給的參數就是下方「<使用者給的參數>」的位置。）\n\n'
    + commandBody(body, src.root, '<使用者給的參數>') + '\n';
}
function toCopilotPrompt(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedCommandFields(fields, report, src.outName);
  let fm = '---\ndescription: ' + yamlStr(fields.description || src.outName) + '\n';
  if (fields['argument-hint']) fm += 'argument-hint: ' + yamlStr(fields['argument-hint']) + '\n';
  return fm + '---\n<!-- ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file -->\n\n'
    + commandBody(body, src.root, '${input:arguments}') + '\n';
}
function toGeminiAgent(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedAgentFields(fields, report, src.outName);
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(fields.description || src.outName) + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file -->\n\n'
    + agentBody(fields, body, src.root) + '\n';
}
function toGeminiCommand(src, text, report) {
  const { fields, body } = parseFrontmatter(text);
  droppedCommandFields(fields, report, src.outName);
  if (/!`/.test(body)) report.degraded.push('command ' + src.outName + '：裡面的 !`指令` 是 Claude 的寫法，Gemini 的 command 不會先跑它，轉過去的只是那行字');
  const desc = String(fields.description || src.outName) + (fields['argument-hint'] ? '（參數：' + fields['argument-hint'] + '）' : '');
  // TOML basic strings take JSON's escapes; the mark rides in a comment line.
  return '# ' + MARK + ': generated from ' + src.file + ' - edit the Claude original, not this file\n'
    + 'description = ' + JSON.stringify(desc) + '\n'
    + 'prompt = ' + JSON.stringify(commandBody(body, src.root, '{{args}}')) + '\n';
}
function toAgentsMd(srcFile, text) {
  return '<!-- ' + MARK + ': generated from ' + srcFile + ' - edit the CLAUDE.md original, not this file -->\n\n' + String(text).trim() + '\n';
}

// ---- tool names ----
// Provider tool names -> the Claude names matchers and agent restrictions are
// written against. One table, interpolated into the shim below and used by
// lib/boardhooks.js, so the two cannot drift. MCP tools keep Claude's
// mcp__<server>__<tool> shape: the other spellings (mcp_<server>_<tool>,
// <server>/<tool>, <server>:<tool>, <server>__<tool>) fold into it. A name in
// neither table is unknown: the shim records it (unknown-tools.jsonl beside
// the manifest) and the ledger lists it, instead of a matcher silently never
// firing (2026-12-18).
const TOOL_MAP = {
  // shell
  bash: 'Bash', powershell: 'Bash', shell: 'Bash', run_shell_command: 'Bash', exec_command: 'Bash', terminal: 'Bash',
  bash_output: 'BashOutput', kill_shell: 'KillShell', kill_bash: 'KillShell',
  // files
  view: 'Read', read: 'Read', read_file: 'Read', read_many_files: 'Read', cat: 'Read',
  create: 'Write', write: 'Write', write_file: 'Write',
  edit: 'Edit', replace: 'Edit', apply_patch: 'Edit', str_replace: 'Edit', multi_edit: 'MultiEdit',
  notebook_edit: 'NotebookEdit', notebook_read: 'NotebookRead',
  glob: 'Glob', list_directory: 'Glob', ls: 'LS', list_files: 'LS',
  grep: 'Grep', rg: 'Grep', grep_search: 'Grep', search_file_content: 'Grep', search: 'Grep',
  // web
  web_fetch: 'WebFetch', fetch: 'WebFetch', web_search: 'WebSearch', google_web_search: 'WebSearch',
  // agents / tasks / interaction
  task: 'Task', spawn_agent: 'Agent', delegate_to_agent: 'Agent', subagent: 'Agent',
  send_input: 'SendMessage', send_message: 'SendMessage', resume_agent: 'SendMessage',
  wait_agent: 'TaskOutput', close_agent: 'TaskStop',
  skill: 'Skill', activate_skill: 'Skill', slash_command: 'SlashCommand',
  ask_user: 'AskUserQuestion', request_user_input: 'AskUserQuestion',
  update_plan: 'TodoWrite', write_todos: 'TodoWrite', todo_write: 'TodoWrite',
  enter_plan_mode: 'EnterPlanMode', exit_plan_mode: 'ExitPlanMode',
  // misc provider built-ins with a Claude counterpart
  view_image: 'Read', save_memory: 'Write', store_memory: 'Write',
  list_mcp_resources: 'ListMcpResources', read_mcp_resource: 'ReadMcpResource',
  tool_search: 'ToolSearch', lsp: 'LSP',
};
const CLAUDE_TOOLS = ['Agent', 'Task', 'Bash', 'BashOutput', 'KillShell', 'KillBash', 'Read', 'Write', 'Edit',
  'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskOutput', 'TaskStop', 'AskUserQuestion', 'Skill',
  'SlashCommand', 'SendMessage', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  'CronCreate', 'CronDelete', 'CronList', 'Monitor', 'PushNotification', 'RemoteTrigger', 'ScheduleWakeup',
  'Workflow', 'ToolSearch', 'ListMcpResources', 'ReadMcpResource', 'LSP'];
function normalizeToolName(raw) {
  const name = String(raw || '');
  if (!name) return { name: '', known: true };
  if (TOOL_MAP[name]) return { name: TOOL_MAP[name], known: true };
  if (CLAUDE_TOOLS.includes(name)) return { name, known: true };
  let m = /^mcp__(.+)__(.+)$/.exec(name);
  if (m) return { name, known: true };
  m = /^mcp_([^_]+)_(.+)$/.exec(name) || /^([^/:]+)[/:](.+)$/.exec(name) || /^([^_]+)__(.+)$/.exec(name);
  if (m) return { name: 'mcp__' + m[1] + '__' + m[2], known: true };
  return { name, known: false };
}
// A tools / disallowedTools value -> spec list. Entries may carry a scope in
// parentheses (Bash(git *), Agent(reviewer)); the guard matches the tool name
// and, for Bash, the command against the scope glob when it can see it.
function parseToolList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const out = []; let cur = '', depth = 0;
  for (const ch of String(v || '')) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const globRe = (pat) => new RegExp('^' + String(pat).split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
function toolSpecMatches(spec, toolName, toolInput) {
  const m = /^([^(]+)(?:\((.*)\))?$/.exec(String(spec).trim());
  if (!m) return false;
  const base = m[1].trim();
  if (base !== '*' && !globRe(base).test(toolName)) return false;
  const scope = (m[2] || '').trim();
  if (!scope || scope === '*') return true;
  const cmd = toolInput && typeof toolInput === 'object' ? String(toolInput.command || '') : '';
  if (toolName === 'Bash' && cmd) return globRe(scope).test(cmd) || cmd.startsWith(scope.replace(/\*.*$/, ''));
  return false;   // a scope the guard cannot see does not match (allowlist: blocked; denylist: not blocked - said in the ledger)
}
// Every converted agent carrying a tool restriction, for the guard hook.
// Names cover the converted name, the original, and Claude's plugin:name.
function agentRestrictions(homeDir, cwd = '', scope = 'personal') {
  const report = { skipped: [], degraded: [], proxy: [] };
  const out = [];
  const sources = scope === 'project' ? projectMdSources(homeDir, cwd, 'agents', null) : mdSources(homeDir, 'agents', null);
  for (const s of claimNames(sources, report, 'agent')) {
    let text = ''; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { continue; }
    const { fields } = parseFrontmatter(text);
    const tools = parseToolList(fields.tools || fields['allowed-tools']);
    const disallowed = parseToolList(fields.disallowedTools || fields['disallowed-tools']);
    if (!tools.length && !disallowed.length) continue;
    const names = [s.outName, s.name];
    if (s.plugin) names.push(s.plugin + ':' + s.name, s.plugin + '-' + s.name);
    out.push({ names: [...new Set(names)], tools, disallowed });
  }
  return out;
}

// ---- hooks ----
// Claude event -> {codex, copilot, gemini} event names; absent = no counterpart.
const HOOK_EVENTS = {
  SessionStart: { codex: 'SessionStart', copilot: 'sessionStart', gemini: 'SessionStart' },
  SessionEnd: { codex: 'SessionEnd', copilot: 'sessionEnd', gemini: 'SessionEnd' },
  UserPromptSubmit: { codex: 'UserPromptSubmit', copilot: 'userPromptSubmitted', gemini: 'BeforeAgent' },
  PreToolUse: { codex: 'PreToolUse', copilot: 'preToolUse', gemini: 'BeforeTool' },
  PermissionRequest: { codex: 'PermissionRequest', copilot: 'permissionRequest' },   // Gemini has no permission-request hook (2026-12-18)
  PostToolUse: { codex: 'PostToolUse', copilot: 'postToolUse', gemini: 'AfterTool' },
  PostToolUseFailure: {},   // no counterpart anywhere: the board fires it from its event stream (lib/boardhooks.js)
  PreCompact: { codex: 'PreCompact', copilot: 'preCompact', gemini: 'PreCompress' },
  SubagentStart: { codex: 'SubagentStart', copilot: 'subagentStart' },
  SubagentStop: { codex: 'SubagentStop', copilot: 'subagentStop' },
  Stop: { codex: 'Stop', copilot: 'agentStop', gemini: 'AfterAgent' },
  Notification: { copilot: 'notification', gemini: 'Notification' },   // Codex has no Notification event (2026-12-11 docs)
};
// scope: 'personal' (personal settings + user plugins), 'project' (the
// folder's .claude/settings.json + settings.local.json + project plugins),
// or 'all' (board proxy: both, project hooks fire for that folder's turns).
function hookSources(homeDir, cwd = '', scope = 'personal') {
  const out = [];
  const add = (hooks, root, label, plugin, sc) => {
    if (!hooks || typeof hooks !== 'object') return;
    for (const [event, groups] of Object.entries(hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of (g && Array.isArray(g.hooks)) ? g.hooks : []) {
          out.push({ event, matcher: (g && g.matcher) || '', handler: h || {}, root, label, plugin: !!plugin, scope: sc });
        }
      }
    }
  };
  if (scope !== 'project') {
    try { add(JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8')).hooks, path.join(homeDir, '.claude'), '個人 settings', false, 'personal'); } catch (e) {}
    for (const p of pluginRoots(homeDir)) {
      try { add(JSON.parse(fs.readFileSync(path.join(p.root, 'hooks', 'hooks.json'), 'utf8')).hooks, p.root, p.plugin, true, 'personal'); } catch (e) {}
    }
  }
  if (scope !== 'personal' && cwd && path.resolve(cwd) !== path.resolve(homeDir)) {
    for (const [f, label] of [['settings.json', '專案 settings'], ['settings.local.json', '專案本機 settings']]) {
      try { add(JSON.parse(fs.readFileSync(path.join(cwd, '.claude', f), 'utf8')).hooks, path.join(cwd, '.claude'), label, false, 'project'); } catch (e) {}
    }
    for (const p of projectPluginRoots(homeDir, cwd)) {
      try { add(JSON.parse(fs.readFileSync(path.join(p.root, 'hooks', 'hooks.json'), 'utf8')).hooks, p.root, p.plugin, true, 'project'); } catch (e) {}
    }
  }
  return out;
}
// A hook whose script reads the transcript (static scan): the shim rewrites
// transcript_path to a Claude-shaped translation for exactly these hooks
// (phase 3, lib/transcript.js), so the flag travels in the shim command.
function readsTranscript(command) {
  const files = String(command).match(/"([^"]+\.(?:js|sh|py))"|'([^']+\.(?:js|sh|py))'|(\S+\.(?:js|sh|py))/g) || [];
  for (const raw of files) {
    const f = raw.replace(/^["']|["']$/g, '');
    try { if (fs.statSync(f).size <= 512 * 1024 && /transcript/.test(fs.readFileSync(f, 'utf8'))) return true; } catch (e) {}
  }
  return false;
}
// ---- plugin scripts snapshot (phase 3, 2026-12-19) ----
// A converted hook/skill/agent/command referencing ${CLAUDE_PLUGIN_ROOT}
// used to resolve to the plugin's install folder: deleting, renaming or
// updating that plugin broke (or silently changed) the converted side. Now
// the whole plugin folder is copied into the portability state folder,
// versioned by fingerprint (relative path + size + mtime of every file, the
// skills sync's rule), and references point at the copy - relative
// references between scripts keep working because the package travels
// whole. Source unchanged, snapshot reused; source changed, a new version
// folder is copied and the previous one kept (a terminal session may still
// hold the old hook definition), older ones swept. Only marked snapshot
// folders are ever removed; a hand-written folder at the destination is
// left alone and the original path stays. Over the size/file cap there is
// no snapshot - the original path stays and the report names the size, so
// the limit is a stated degradation, not a silent one. Links are never
// followed (lstat, as everywhere here) and .git is not copied. Snapshot
// files keep their execute bits but lose group/other access: a plugin may
// carry config a hook reads, and the copy is the board's, not shared.
const SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_MAX_FILES = 5000;
const SNAPSHOT_KEEP = 2;   // versions per plugin root
function pluginSnapshotInfo(root) {
  const entries = [];
  let bytes = 0, files = 0, links = 0, overCap = false;
  const walk = (dir, rel) => {
    let names = []; try { names = fs.readdirSync(dir).sort(); } catch (e) { return; }
    for (const n of names) {
      if (n === '.git') continue;
      const f = path.join(dir, n), r = rel ? rel + '/' + n : n;
      let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
      if (st.isDirectory()) walk(f, r);
      else if (st.isFile()) {
        files++; bytes += st.size;
        entries.push(r + ':' + st.size + ':' + Math.round(st.mtimeMs));
        if (bytes > SNAPSHOT_MAX_BYTES || files > SNAPSHOT_MAX_FILES) overCap = true;
      } else links++;
      if (overCap) return;
    }
  };
  walk(root, '');
  const fp = crypto.createHash('sha1').update(String(root) + '\n' + entries.join('\n')).digest('hex');
  return { root, fp, bytes, files, links, overCap };
}
const snapshotDirFor = (homeDir, plugin, fp) => path.join(statePaths(homeDir).stateDir, 'plugin-snapshots',
  (NAME_RE.test(String(plugin || '')) ? String(plugin) : 'plugin') + '-' + fp.slice(0, 12));
const snapshotMark = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.' + MARK + '.json'), 'utf8')); } catch (e) { return null; }
};
function copySnapshotTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
  for (const n of fs.readdirSync(src)) {
    if (n === '.git') continue;
    const s = path.join(src, n), d = path.join(dst, n), st = fs.lstatSync(s);
    if (st.isDirectory()) copySnapshotTree(s, d);
    else if (st.isFile()) {
      fs.copyFileSync(s, d);
      try { fs.chmodSync(d, st.mode & 0o700); } catch (e) {}
    }   // links skipped, never followed
  }
}
function sweepSnapshots(homeDir, root, keepDir) {
  const base = path.join(statePaths(homeDir).stateDir, 'plugin-snapshots');
  let names = []; try { names = fs.readdirSync(base); } catch (e) { return; }
  const mine = [];
  for (const n of names) {
    const dir = path.join(base, n);
    const mark = snapshotMark(dir);
    if (!mark || mark.root !== root) continue;   // only our marked copies of THIS root
    let mtimeMs = 0; try { mtimeMs = fs.statSync(dir).mtimeMs; } catch (e) {}
    mine.push({ dir, at: String(mark.at || ''), mtimeMs });
  }
  mine.sort((a, b) => (b.at + b.mtimeMs).localeCompare(a.at + a.mtimeMs));
  mine.forEach((x, i) => {
    if (i >= SNAPSHOT_KEEP && x.dir !== keepDir) { try { fs.rmSync(x.dir, { recursive: true, force: true }); } catch (e) {} }
  });
}
// -> the snapshot folder, or the original root when no snapshot could be
// made (over cap / hand-written folder in the way / copy failed - each
// reported, never thrown into a conversation).
function snapshotPlugin(homeDir, plugin, root, report) {
  if (!root) return root;
  // One walk per plugin per sync, however many hooks/skills reference it.
  const memo = report ? (report._snapshotMemo = report._snapshotMemo || new Map()) : null;
  if (memo && memo.has(root)) return memo.get(root);
  const done = (dir) => { if (memo) memo.set(root, dir); return dir; };
  const label = 'plugin ' + (plugin || path.basename(root));
  try {
    const info = pluginSnapshotInfo(root);
    if (!info.files) return done(root);
    if (info.overCap) {
      if (report) report.degraded.push(label + '：整個 plugin 超過快照上限（' + Math.round(info.bytes / 1024 / 1024) + ' MB／' + info.files
        + ' 個檔，上限 ' + Math.round(SNAPSHOT_MAX_BYTES / 1024 / 1024) + ' MB／' + SNAPSHOT_MAX_FILES + ' 個檔），scripts 不快照、引用原地檔案，來源刪掉或改名後轉過去的 hook／skill 就會失效');
      return done(root);
    }
    const dir = snapshotDirFor(homeDir, plugin, info.fp);
    const mark = snapshotMark(dir);
    if (mark && mark.root === root && mark.fingerprint === info.fp) {
      if (report && !(report.snapshots || []).some((x) => x.dir === dir)) {
        (report.snapshots = report.snapshots || []).push({ plugin: plugin || '', root, dir, fingerprint: info.fp, bytes: info.bytes, files: info.files });
      }
      return done(dir);
    }
    if (fs.existsSync(dir)) {
      if (report) report.degraded.push(label + '：快照目的地 ' + dir + ' 已存在且不是看板的快照（手寫檔不覆寫），scripts 引用原地檔案');
      return done(root);
    }
    const base = path.dirname(dir);
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const tmp = dir + '.' + MARK + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    try {
      copySnapshotTree(root, tmp);
      fs.writeFileSync(path.join(tmp, '.' + MARK + '.json'),
        JSON.stringify({ plugin: plugin || '', root, fingerprint: info.fp, bytes: info.bytes, files: info.files, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, dir);   // whole or not at all: a half-copied package must never be pointed at
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (x) {}
      const raced = snapshotMark(dir);   // another sync copied the same version first
      if (!(raced && raced.root === root && raced.fingerprint === info.fp)) throw e;
    }
    if (info.links && report) report.degraded.push(label + '：快照不跟連結，' + info.links + ' 個連結沒有複製過去，靠連結讀檔的 script 在副本裡會找不到');
    if (report && !(report.snapshots || []).some((x) => x.dir === dir)) {
      (report.snapshots = report.snapshots || []).push({ plugin: plugin || '', root, dir, fingerprint: info.fp, bytes: info.bytes, files: info.files });
    }
    sweepSnapshots(homeDir, root, dir);
    return done(dir);
  } catch (e) {
    if (report) report.degraded.push(label + '：scripts 快照失敗（' + String((e && e.message) || e).slice(0, 120) + '），引用原地檔案');
    return done(root);
  }
}
// Dry view for the ledger: would a snapshot exist, and is it over the cap?
function snapshotInfo(homeDir, plugin, root) {
  try {
    const info = pluginSnapshotInfo(root);
    const dir = snapshotDirFor(homeDir, plugin, info.fp);
    const mark = snapshotMark(dir);
    return Object.assign({}, info, { dir, present: !!(mark && mark.root === root && mark.fingerprint === info.fp) });
  } catch (e) { return null; }
}
// The root a converted agent/command/skill body should resolve
// ${CLAUDE_PLUGIN_ROOT} to: the snapshot, when the source is a plugin and
// the text actually references it. Personal assets (root ~/.claude) are
// never snapshotted - that folder holds far more than scripts.
function effectiveRoot(homeDir, src, text, report) {
  if (!src || !src.plugin || !src.root) return src ? src.root : '';
  if (!String(text || '').includes('CLAUDE_PLUGIN_ROOT') && !String(text || '').includes(src.root)) return src.root;
  return snapshotPlugin(homeDir, src.plugin, src.root, report);
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
function shimCommand(shimFile, provider, event, matcher, command, root, guard, transcript) {
  // The original command and matcher travel base64: quoting a shell command
  // inside a shell command is exactly where Windows paths break (2026-12-11).
  // No host-side matcher is emitted - tool names differ per provider, so the
  // shim filters on the normalized Claude tool name itself. An empty matcher
  // travels as '-': base64 of '' is '', and the shell would drop the argument
  // entirely, leaving the shim reading '--command' as the matcher and no
  // command at all - every matcher-less hook (Stop, SessionStart, ...) sat
  // silent (self-review 2026-12-11, measured).
  return 'node "' + shimFile + '" --provider ' + provider + ' --event ' + event
    + ' --matcher ' + (b64(matcher || '') || '-') + ' --root ' + (b64(root || '') || '-')
    + (guard ? ' --guard ' + b64(JSON.stringify(guard)) : '')
    + (transcript ? ' --transcript 1' : '')
    + ' --command ' + (b64(command || '') || '-');
}
function convertHooks(homeDir, shimFile, report, provider = '', o = {}) {
  const wantCodex = !provider || provider === 'codex';
  const wantCopilot = !provider || provider === 'copilot';
  const wantGemini = provider === 'gemini';   // '' is the old both, not all three (syncPortability)
  const codex = {}, copilot = {}, gemini = {};
  const seen = new Set();
  for (const h of hookSources(homeDir, o.cwd || '', o.scope || 'personal')) {
    const label = 'hook ' + h.label + ' ' + h.event + (h.matcher ? '（' + h.matcher + '）' : '');
    const map = HOOK_EVENTS[h.event];
    if (!map) { report.skipped.push(label + '：事件沒有對應，跳過'); continue; }
    if (h.handler.type !== 'command' || !h.handler.command) {
      report.skipped.push(label + '：handler 型態「' + (h.handler.type || '?') + '」不是 command，跳過（prompt/agent/http 型態不轉）');
      continue;
    }
    const original = resolveRoot(h.handler.command, h.root);
    const key = h.event + '|' + h.matcher + '|' + original;
    if (seen.has(key)) continue;   // the same hook listed twice runs once
    seen.add(key);
    // Plugin scripts snapshot (phase 3): references and CLAUDE_PLUGIN_ROOT
    // point at the board's copy, so the source plugin can be deleted,
    // renamed or updated without breaking the converted hook.
    const effRoot = h.plugin ? snapshotPlugin(homeDir, h.label, h.root, report) : h.root;
    let command = resolveRoot(h.handler.command, effRoot);
    if (effRoot !== h.root) {
      command = command.split(h.root).join(effRoot)
        .split(h.root.split(path.sep).join('/')).join(effRoot.split(path.sep).join('/'));
    }
    const readsT = readsTranscript(original);
    if (readsT) (report.proxy = report.proxy || []).push(label + '：腳本讀 transcript——shim 把 transcript_path 改指向 Claude 格式的翻譯副本（看板對話由看板 log 即時產生，終端機 session 翻譯該家的 transcript 檔，翻不出來退回原路徑並記進清冊）；副本是唯讀視圖，hook 寫回 transcript 不支援');
    const timeout = Number.isFinite(h.handler.timeout) && h.handler.timeout > 0 ? Math.round(h.handler.timeout) : undefined;
    // Board-proxied events (2026-12-18): not converted natively, or they
    // would run twice (Copilot UPS) / never (PostToolUseFailure, Codex
    // Notification). lib/boardhooks.js fires them around board turns.
    if (h.event === 'PostToolUseFailure') {
      (report.proxy = report.proxy || []).push(label + '：三家都沒有這個事件，看板從事件流看到工具失敗時在看板端代行觸發（注入的上下文併進下一則訊息）');
      continue;
    }
    // Only the target provider's side is built and reported (2026-12-12): a
    // Codex sync saying a hook was skipped for Copilot is noise about a
    // provider nobody is switching to.
    if (wantCodex && map.codex) {
      (codex[map.codex] = codex[map.codex] || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'codex', h.event, h.matcher, command, h.plugin ? effRoot : '', null, readsT), ...(timeout ? { timeout } : {}) }] });
    } else if (wantCodex && h.event === 'Notification') (report.proxy = report.proxy || []).push(label + '：Codex 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發');
    else if (wantCodex) report.skipped.push(label + '：Codex 沒有對應事件' + (wantCopilot ? '，只接 Copilot' : ''));
    if (wantCopilot && h.event === 'UserPromptSubmit') {
      (report.proxy = report.proxy || []).push(label + '：Copilot 的 userPromptSubmitted 不處理 hook 輸出，看板送出前在看板端代行（阻擋就不送、注入併進 prompt），不轉原生免得跑兩次');
    } else if (wantCopilot && map.copilot) {
      (copilot[map.copilot] = copilot[map.copilot] || []).push({ type: 'command', command: shimCommand(shimFile, 'copilot', h.event, h.matcher, command, h.plugin ? effRoot : '', null, readsT), ...(timeout ? { timeoutSec: timeout } : {}) });
    } else if (wantCopilot) report.skipped.push(label + '：Copilot 沒有對應事件' + (wantCodex ? '，只接 Codex' : ''));
    if (wantGemini && map.gemini) {
      // Gemini's timeout is milliseconds where Claude's is seconds (its docs,
      // unverified on a real CLI): converted, not copied, or a 30s hook would
      // be cut at 30ms.
      (gemini[map.gemini] = gemini[map.gemini] || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'gemini', h.event, h.matcher, command, h.plugin ? effRoot : '', null, readsT), ...(timeout ? { timeout: timeout * 1000 } : {}) }] });
    } else if (wantGemini) report.skipped.push(label + '：Gemini 沒有對應事件，跳過');
  }
  // The agent tool guard (2026-12-18): one board PreToolUse hook carrying
  // every converted agent's tools/disallowedTools. The shim enforces it only
  // when the payload names that agent; a payload with no agent name cannot be
  // told apart from the main conversation, so it is left alone (ledger says).
  const guard = agentRestrictions(homeDir, o.cwd || '', o.scope || 'personal');
  // permissions deny/ask (phase 2): a global guard entry. The shim blocks a
  // deny match outright; an ask match is blocked with its reason too - the
  // other providers cannot ask the board's user from a hook, and letting it
  // through would widen what Claude would have stopped to ask about.
  const perm = permissionGuard(homeDir, o.cwd || '', o.scope || 'personal', report);
  if (perm) guard.push(perm);
  if (guard.length) {
    if (wantCodex) (codex.PreToolUse = codex.PreToolUse || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'codex', 'PreToolUse', '', '', '', guard) }] });
    if (wantCopilot) (copilot.preToolUse = copilot.preToolUse || []).push({ type: 'command', command: shimCommand(shimFile, 'copilot', 'PreToolUse', '', '', '', guard) });
    if (wantGemini) (gemini.BeforeTool = gemini.BeforeTool || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'gemini', 'PreToolUse', '', '', '', guard) }] });
  }
  return { codex, copilot, gemini };
}

// ---- the payload shim (written out, run by the providers) ----
// Self-contained on purpose: it runs inside Codex/Copilot, not the board.
// It normalizes the provider payload into Claude's hook shape, runs the
// original command with that on stdin, and translates the answer back:
// permissionDecision (nested hookSpecificOutput for Codex, flat for Copilot),
// decision:block, additionalContext, systemMessage, and exit code 2 as block.
const SHIM_SOURCE = `'use strict';
// ${MARK} hook shim (2026-12-11): generated by session-board lib/portability.js.
// Runs one original Claude hook command under Codex/Copilot/Gemini: provider payload
// in -> Claude-shaped payload to the hook -> its decision translated back.
const { spawnSync } = require('child_process');
const args = {};
for (let i = 2; i + 1 < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const unb64 = (s) => (s === '-' || !s ? '' : Buffer.from(String(s), 'base64').toString('utf8'));   // '-' is how an empty value survives the shell
const provider = args.provider || '';
const event = args.event || '';
const matcher = unb64(args.matcher);
const root = unb64(args.root);
const command = unb64(args.command);
let guard = null;
try { guard = args.guard ? JSON.parse(unb64(args.guard)) : null; } catch (e) {}
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let p = {};
  try { p = JSON.parse(raw) || {}; } catch (e) {}
  const pick = (...keys) => { for (const k of keys) if (p[k] !== undefined && p[k] !== null && p[k] !== '') return p[k]; return undefined; };
  // Provider tool names -> the Claude names the original matcher and hook
  // expect: the one table in lib/portability.js, interpolated here.
  const TOOL = ${JSON.stringify(TOOL_MAP)};
  const CLAUDE_TOOLS = ${JSON.stringify(CLAUDE_TOOLS)};
  const normalizeTool = (raw) => {
    if (!raw) return { name: '', known: true };
    if (TOOL[raw]) return { name: TOOL[raw], known: true };
    if (CLAUDE_TOOLS.includes(raw)) return { name: raw, known: true };
    let m = /^mcp__(.+)__(.+)$/.exec(raw);
    if (m) return { name: raw, known: true };
    m = /^mcp_([^_]+)_(.+)$/.exec(raw) || /^([^/:]+)[/:](.+)$/.exec(raw) || /^([^_]+)__(.+)$/.exec(raw);
    if (m) return { name: 'mcp__' + m[1] + '__' + m[2], known: true };
    return { name: raw, known: false };
  };
  const rawTool = String(pick('tool_name', 'toolName', 'tool') || '');
  const norm = normalizeTool(rawTool);
  const toolName = norm.name;
  if (rawTool && !norm.known) {
    // Unknown tool: recorded beside the manifest for the ledger, append-only
    // so concurrent hooks cannot lose each other's lines (2026-12-18).
    try {
      const fs0 = require('fs'), path0 = require('path');
      const uf = path0.join(path0.dirname(process.argv[1]), 'unknown-tools.jsonl');
      try { if (fs0.statSync(uf).size > 1024 * 1024) throw new Error('full'); } catch (e) { if (e.message === 'full') throw e; }
      fs0.appendFileSync(uf,
        JSON.stringify({ provider, tool: rawTool, event, at: new Date().toISOString() }) + '\\n');
    } catch (e) {}
  }
  let toolInput = pick('tool_input', 'toolArgs', 'tool_input_json');
  if (typeof toolInput === 'string') { try { toolInput = JSON.parse(toolInput); } catch (e) { toolInput = { command: toolInput }; } }
  const payload = {
    session_id: String(pick('session_id', 'sessionId') || ''),
    transcript_path: String(pick('transcript_path', 'transcriptPath') || ''),
    cwd: String(pick('cwd') || process.cwd()),
    hook_event_name: event,
    permission_mode: String(pick('permission_mode', 'permissionMode') || ''),
  };
  if (rawTool) { payload.tool_name = toolName; payload.tool_input = toolInput && typeof toolInput === 'object' ? toolInput : {}; }
  const resp = pick('tool_response', 'toolResult', 'tool_result');
  if (resp !== undefined) payload.tool_response = resp;
  const prompt = pick('prompt', 'userPrompt', 'message');
  if (prompt !== undefined) payload.prompt = String(prompt);
  const source = pick('source');
  if (source !== undefined) payload.source = String(source);
  if (p.stop_hook_active !== undefined || p.stopHookActive !== undefined) payload.stop_hook_active = !!(p.stop_hook_active ?? p.stopHookActive);
  const agentType = pick('agent_type', 'agentType', 'agent_name', 'agentName', 'subagent_type', 'subagentType');
  if (agentType !== undefined) payload.agent_type = String(agentType);
  const agentId = pick('agent_id', 'agentId');
  if (agentId !== undefined) payload.agent_id = String(agentId);
  const lastMsg = pick('last_assistant_message', 'lastAssistantMessage');
  if (lastMsg !== undefined) payload.last_assistant_message = String(lastMsg);
  // The rest of Claude's payload fields, passed through under their Claude names
  // when the provider sent them in either spelling (self-review 2026-12-11).
  for (const [snake, camel] of [['trigger', 'trigger'], ['reason', 'reason'], ['notification_type', 'notificationType'],
    ['message', 'message'], ['custom_instructions', 'customInstructions'], ['tool_use_id', 'toolUseId'],
    ['model', 'model'], ['agent_transcript_path', 'agentTranscriptPath']]) {
    const v = pick(snake, camel);
    if (v !== undefined) payload[snake] = v;
  }
  // Transcript translation (phase 3, 2026-12-19): only for hooks whose
  // script reads the transcript (--transcript, set by the static scan).
  // A board conversation's copy is generated live from the board's log and
  // named by SESSION_BOARD_TRANSCRIPT; a terminal session's provider
  // transcript is translated here by the module emitted beside this shim.
  // Any failure keeps the original path and records it for the ledger -
  // the hook still runs, it just sees the provider's own format.
  if (args.transcript) {
    const fs1 = require('fs'), path1 = require('path');
    const stateDir = path1.dirname(process.argv[1]);
    const recordFail = (src, why) => {
      try {
        const ef = path1.join(stateDir, 'transcript-errors.jsonl');
        try { if (fs1.statSync(ef).size > 1024 * 1024) return; } catch (e) {}
        fs1.appendFileSync(ef, JSON.stringify({ provider, event, src: String(src || ''), why: String(why || '').slice(0, 160), at: new Date().toISOString() }) + '\\n');
      } catch (e) {}
    };
    let T = null;
    try { T = require(path1.join(stateDir, 'transcript-translate.js')); } catch (e) {}
    const translate = (src, useBoard) => {
      if (useBoard && process.env.SESSION_BOARD_TRANSCRIPT && fs1.existsSync(process.env.SESSION_BOARD_TRANSCRIPT)) {
        return process.env.SESSION_BOARD_TRANSCRIPT;
      }
      if (!src) return src;
      if (!T) { recordFail(src, '翻譯模組不在'); return src; }
      try {
        const r = T.translateFile({ provider, srcPath: src, stateDir, sessionId: payload.session_id, cwd: payload.cwd, toolMap: TOOL, claudeTools: CLAUDE_TOOLS });
        if (r && r.path) return r.path;
        recordFail(src, '翻不出 Claude 格式（格式不認得或沒有訊息）');
      } catch (e) { recordFail(src, String((e && e.message) || e)); }
      return src;
    };
    payload.transcript_path = translate(payload.transcript_path, true);
    if (payload.agent_transcript_path) payload.agent_transcript_path = translate(String(payload.agent_transcript_path), false);
  }
  // Matcher filtering lives here, not in the host config: the host matches on
  // ITS tool names, the matcher was written against Claude's.
  // Claude's matcher "*" means match everything (2026-12-12): as a regex it
  // is invalid ('^(?:*)$' throws), the fallback compared the subject to '*'
  // itself, and such a hook simply never ran on the other providers.
  if (matcher && matcher !== '*') {
    // What the matcher matches depends on the event: tool name, session source,
    // agent type, compact trigger, notification type, session-end reason.
    const subject = toolName || String(source || agentType || payload.trigger || payload.notification_type || payload.reason || '');
    let ok = false;
    try { ok = new RegExp('^(?:' + matcher + ')$').test(subject); } catch (e) { ok = subject === matcher; }
    if (!ok) process.exit(0);
  }
  const emit = (o) => { if (o && Object.keys(o).length) process.stdout.write(JSON.stringify(o) + '\\n'); };
  const block = (reason) => {
    if (event === 'PreToolUse' || event === 'PermissionRequest') {
      emit(provider === 'gemini' ? { decision: 'block', reason }
        : provider === 'copilot'
        ? { permissionDecision: 'deny', permissionDecisionReason: reason }
        : { hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: reason } });
    } else if (provider === 'copilot' && event === 'UserPromptSubmit') {
      process.stderr.write(reason + '\\n');   // legacy converted copies only; the board proxies this event now
    } else {
      emit({ decision: 'block', reason });
    }
  };
  // The agent tool guard (2026-12-18): enforce a converted agent's tools /
  // disallowedTools. Only when the payload names the agent - without a name
  // this could be the main conversation, which the restriction never bound.
  if (guard && Array.isArray(guard) && rawTool) {
    const globRe = (pat) => new RegExp('^' + String(pat).split('*').map((s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')).join('.*') + '$');
    const specHit = (spec) => {
      const m = /^([^(]+)(?:\\((.*)\\))?$/.exec(String(spec).trim());
      if (!m) return false;
      const base = m[1].trim();
      if (base !== '*' && !globRe(base).test(toolName)) return false;
      const scope = (m[2] || '').trim();
      if (!scope || scope === '*') return true;
      const cmd = payload.tool_input && typeof payload.tool_input === 'object' ? String(payload.tool_input.command || '') : '';
      if (toolName === 'Bash' && cmd) return globRe(scope).test(cmd) || cmd.startsWith(scope.replace(/\\*.*$/, ''));
      return false;
    };
    const who = String(agentType || '');
    // Global permissions guard (deny/ask from settings): applies with or
    // without an agent name. A scope the guard cannot see (a path, a domain)
    // blocks the whole tool - conservative, never wider than Claude.
    const specHitWide = (spec) => {
      const m = /^([^(]+)(?:\((.*)\))?$/.exec(String(spec).trim());
      if (!m) return false;
      const base = m[1].trim();
      if (base !== '*' && !globRe(base).test(toolName)) return false;
      const scope = (m[2] || '').trim();
      if (!scope || scope === '*') return true;
      if (specHit(spec)) return true;
      const cmd = payload.tool_input && typeof payload.tool_input === 'object' ? String(payload.tool_input.command || '') : '';
      return !(toolName === 'Bash' && cmd);   // Bash scopes are visible and already judged; anything else unseen blocks
    };
    for (const g of guard) {
      if (!g || !g.global) continue;
      const denied = (g.deny || []).find(specHitWide);
      if (denied) { block('Claude settings 的 permissions.deny 禁用 ' + denied + '（看板 guard 代行攔截）'); process.exit(0); }
      const asked = (g.ask || []).find(specHitWide);
      if (asked) { block('Claude settings 的 permissions.ask 要求先問過才能用 ' + asked + '；這家沒辦法在 hook 裡問你，先擋下（看板 guard 代行）'); process.exit(0); }
    }
    const mine = who ? guard.find((g) => g && Array.isArray(g.names) && g.names.includes(who)) : null;
    if (mine) {
      const denied = (mine.disallowed || []).find(specHit);
      if (denied) { block('agent「' + who + '」的 disallowedTools 禁用 ' + denied + '（看板 guard 代行攔截）'); process.exit(0); }
      if (Array.isArray(mine.tools) && mine.tools.length && !mine.tools.some(specHit)) {
        block('agent「' + who + '」的 tools 只允許 ' + mine.tools.join(', ') + '，' + toolName + ' 不在裡面（看板 guard 代行攔截）');
        process.exit(0);
      }
    }
  }
  if (!command) process.exit(0);   // guard-only hook, nothing else to run
  const env = Object.assign({}, process.env, {
    CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || payload.cwd,
    SESSION_BOARD_HOOK_PROVIDER: provider,
  });
  if (root && !env.CLAUDE_PLUGIN_ROOT) env.CLAUDE_PLUGIN_ROOT = root;   // scripts read it from the env, not only from the command line
  const fs = require('fs');
  const cwd = payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd();
  const run = spawnSync(command, { shell: true, input: JSON.stringify(payload), encoding: 'utf8', env, cwd, timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
  const stdout = String(run.stdout || '').trim();
  const stderr = String(run.stderr || '').trim();
  let out = null;
  // The whole stdout first (a hook may pretty-print its JSON), then the last line
  // (a hook may log before its answer) - last-line-only dropped pretty JSON whole.
  if (stdout) { try { out = JSON.parse(stdout); } catch (e) { try { out = JSON.parse(stdout.split('\\n').filter(Boolean).pop()); } catch (e2) {} } }
  if (run.status === 2) { block(stderr || stdout || 'hook blocked'); process.exit(0); }
  if (!out || typeof out !== 'object') {
    // Plain-text stdout on SessionStart / UserPromptSubmit is context in Claude,
    // not noise: pass it on as additionalContext instead of dropping it.
    if (stdout && (event === 'SessionStart' || event === 'UserPromptSubmit')) {
      emit(provider === 'copilot' ? { additionalContext: stdout }
        : { hookSpecificOutput: { hookEventName: event, additionalContext: stdout } });   // Gemini reads hookSpecificOutput.additionalContext too (its docs)
    }
    if (stderr) process.stderr.write(stderr + '\\n');
    process.exit(0);
  }
  const hso = out.hookSpecificOutput && typeof out.hookSpecificOutput === 'object' ? out.hookSpecificOutput : {};
  const decision = hso.permissionDecision || out.permissionDecision;
  const reason = hso.permissionDecisionReason || out.permissionDecisionReason || out.reason || '';
  if (decision) {
    if (provider === 'gemini') {
      const o = { decision: decision === 'deny' ? 'block' : 'allow', reason };
      const updated = hso.updatedInput || out.updatedInput;
      if (updated) o.hookSpecificOutput = { tool_input: updated };
      emit(o);
    } else if (provider === 'copilot') {
      const o = { permissionDecision: decision, permissionDecisionReason: reason };
      const updated = hso.updatedInput || out.updatedInput;
      if (updated) o.modifiedArgs = updated;
      emit(o);
    } else {
      const o = { hookEventName: event, permissionDecision: decision, permissionDecisionReason: reason };
      if (hso.updatedInput) o.updatedInput = hso.updatedInput;
      if (hso.additionalContext) o.additionalContext = hso.additionalContext;
      emit({ hookSpecificOutput: o });
    }
    process.exit(0);
  }
  if (out.decision === 'block') { block(reason || 'hook blocked'); process.exit(0); }
  const result = {};
  const ctx = hso.additionalContext || out.additionalContext;
  if (ctx) {
    if (provider === 'copilot') result.additionalContext = ctx;
    else result.hookSpecificOutput = { hookEventName: event, additionalContext: ctx };
  }
  if (out.systemMessage) result.systemMessage = out.systemMessage;
  if (out.continue === false && provider !== 'copilot') { result.continue = false; if (out.stopReason) result.stopReason = out.stopReason; }
  emit(result);
  process.exit(0);
});
`;

// ---- AI integration of hand-written files (2026-12-12) ----
// Which destinations the AI integrates instead of the sync skipping them: the
// two the user named, hooks.json and AGENTS.md, plus Copilot's instructions
// file and Gemini's GEMINI.md, which are the same thing under other names.
// Gemini's settings.json is NOT here: it holds more than hooks, so the sync
// merges only its own entries into it (emitGeminiHooks) and never hands the
// whole file to an integration. Everything else
// hand-written keeps the old rule (skipped, reported, never overwritten).
const MERGEABLE = new Set(['hooks.json', 'AGENTS.md', 'copilot-instructions.md', 'GEMINI.md']);
// A file the AI integrated holds the user's hand-written half from then on - also after a
// later re-integration failed (that record says failed but keeps mergedFp). Every place that
// would overwrite, sweep or remove a marked file asks this, not status === 'merged': a failed
// retry used to flip the record and the next sync overwrote the user's hooks (review 2026-12-12).
const holdsHand = (rec) => !!(rec && (rec.status === 'merged' || rec.mergedFp));
const mergeKind = (dest) => path.basename(dest) === 'hooks.json' ? 'hooks' : 'agents';
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
// The board's state lives under ~/.claude/session-board/, with everything
// else the board keeps (2026-12-12): this sync alone used ~/.session-board/,
// a second board folder in the home root. The old folder is migrated, not
// abandoned - the manifest in it is what recognises merged files and marked
// outputs, and losing it would re-integrate or orphan them.
const statePaths = (homeDir) => {
  const stateDir = path.join(homeDir, '.claude', 'session-board', 'portability');
  return { stateDir, manifestFile: path.join(stateDir, 'manifest.json'), shimFile: path.join(stateDir, 'hook-shim.js'),
    transcriptFile: path.join(stateDir, 'transcript-translate.js') };
};
// The transcript translator, emitted beside the shim so the shim can require
// it inside a provider process (phase 3). Read from this package's own lib;
// if it is somehow absent the shim falls back to the original transcript
// path and records it - a missing translator must not break hooks.
let TRANSCRIPT_SOURCE = '';
try { TRANSCRIPT_SOURCE = fs.readFileSync(path.join(__dirname, 'transcript.js'), 'utf8'); } catch (e) {}
const legacyStateDir = (homeDir) => path.join(homeDir, '.session-board', 'portability');
function migrateState(homeDir) {
  const { stateDir } = statePaths(homeDir);
  const legacy = legacyStateDir(homeDir);
  try {
    if (!fs.existsSync(legacy)) return;
    fs.mkdirSync(stateDir, { recursive: true });
    for (const n of fs.readdirSync(legacy)) {
      const from = path.join(legacy, n), to = path.join(stateDir, n);
      // Never over a file already at the new home: that one is newer by
      // definition (only this code writes either), the legacy copy is stale.
      if (!fs.existsSync(to)) { try { fs.renameSync(from, to); } catch (e) { try { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); fs.rmSync(from, { force: true }); } catch (x) {} } }
    }
    try { fs.rmdirSync(legacy); } catch (e) {}
    try { fs.rmdirSync(path.dirname(legacy)); } catch (e) {}   // only when empty: anything else there is not ours to remove
  } catch (e) {}
}
// Is this file one of ours? Every output carries MARK except Copilot's hooks
// file, whose schema has no description field to carry it in - that one is
// recognised by the shim path inside it (self-review 2026-12-11).
const isOurs = (dest, existing) => existing.includes(MARK)
  || (path.basename(dest) === MARK + '.json' && existing.includes('hook-shim.js'));
function readManifest(homeDir) {
  try { return JSON.parse(fs.readFileSync(statePaths(homeDir).manifestFile, 'utf8')) || {}; } catch (e) { return {}; }
}
// The prompt for one integration. Both files travel as data between markers -
// they are configuration the user wrote, not instructions for this turn - and
// the answer must be the whole merged file and nothing else, so it can be
// validated and written without a person in the loop. Contradictions resolve
// toward the hand-written side: that is the side the user wrote on purpose
// for this provider, and the converted side can always be regenerated.
function mergePrompt(conflict) {
  const kindWord = conflict.kind === 'hooks' ? 'hooks 設定檔（JSON）' : '給 AI 看的指示檔（Markdown）';
  return '（看板設定整合）不要執行任何工具、不要改檔案，只回覆整合後的檔案內容。\n'
    + '使用者要從 Claude 切換到另一家 AI。目標位置 ' + conflict.dest + ' 已經有一份使用者手寫的' + kindWord + '，'
    + '同時看板把 Claude 那邊的設定轉換了一份要放進同一個位置。請你自主整合兩份，產出一份完整的' + kindWord + '：\n'
    + '1) 兩邊的內容都保留；完全相同的只留一份，不要重複。\n'
    + '2) 互相矛盾時以手寫版為準（那是使用者特意為這家寫的），轉換版只補手寫版沒有的。\n'
    + '3) 不要發明兩邊都沒有的設定；轉換版裡的指令字串（尤其 hook-shim 那串）原樣保留，一個字都不要改。\n'
    + (conflict.kind === 'hooks' ? '4) 輸出必須是合法 JSON，形狀跟手寫版一樣（hooks 物件在最外層）。\n' : '4) 指示不要互相打架：重複的併成一條，矛盾的照第 2 點取捨。\n')
    + '只輸出整合後的檔案全文，包在一個 ``` 區塊裡，區塊外不要寫任何說明。\n\n'
    + '----- 手寫版開始（' + conflict.dest + '）-----\n' + conflict.existing + '\n----- 手寫版結束 -----\n\n'
    + '----- 轉換版開始（來自 ' + conflict.from + '）-----\n' + conflict.planned + '\n----- 轉換版結束 -----';
}
// The model's answer -> file content, or '' when there is nothing usable. A
// fenced block wins (the largest one, if it wrote several); unfenced text is
// taken whole, and for hooks the outermost {...} is tried as a last resort.
function extractMerged(answer, kind) {
  const text = String(answer || '').trim();
  if (!text) return '';
  const fences = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  let body = fences.length ? fences.sort((a, b) => b.length - a.length)[0] : text;
  body = body.trim();
  if (kind === 'hooks' && !body.startsWith('{')) {
    const a = body.indexOf('{'), b = body.lastIndexOf('}');
    if (a >= 0 && b > a) body = body.slice(a, b + 1);
  }
  return body ? body + '\n' : '';
}
// Validate before anything is written: a merged hooks.json that does not parse
// would break every hook the user has, hand-written ones included.
// Every hook a hooks file would run, as one comparable key each: the event, the group's
// matcher and the whole handler object (command, env, cwd, timeout ... - anything that
// changes what runs, or when). Both shapes: Codex/Claude groups ({matcher, hooks: [...]})
// and Copilot's flat handlers ({type, bash, ...} straight under the event).
const stable = (v) => (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
  : JSON.stringify(v));
// Counted, not a set: the same hook written twice runs twice.
function hookEntries(hooks) {
  const out = new Map();
  const add = (k) => out.set(k, (out.get(k) || 0) + 1);
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return out;
  for (const [event, groups] of Object.entries(hooks)) {
    for (const g of Array.isArray(groups) ? groups : []) {
      if (!g || typeof g !== 'object') { add(stable([event, null, g])); continue; }
      // the group's own fields (matcher and anything else on it) travel with each handler
      if (Array.isArray(g.hooks)) { const meta = Object.assign({}, g); delete meta.hooks; for (const h of g.hooks) add(stable([event, meta, h])); }
      else add(stable([event, null, g]));
    }
  }
  return out;
}
function validateMerged(content, kind, conflict) {
  if (!content || !content.trim()) return 'AI 沒有回覆可用的內容';
  if (content.length > 512 * 1024) return 'AI 回覆的內容大得不合理，沒有寫入';
  if (kind === 'hooks') {
    let j; try { j = JSON.parse(content); } catch (e) { return 'AI 回覆的不是合法 JSON，沒有寫入'; }
    if (!j || typeof j !== 'object' || !j.hooks || typeof j.hooks !== 'object' || Array.isArray(j.hooks)) return 'AI 回覆的 JSON 沒有 hooks 物件，沒有寫入';
    for (const v of Object.values(j.hooks)) if (!Array.isArray(v)) return 'AI 回覆的 hooks 形狀不對，沒有寫入';
    // A hooks file is something that runs: the merged one may only hold hooks one of the two
    // inputs already had - the same event, matcher and handler object, field for field.
    // "Do not invent settings / keep the shim command unchanged" in the prompt is the model's
    // own discipline; this is the gate (review 2026-12-12). Comparing the command alone let a
    // changed env/cwd, another matcher or another event through. Each hook may appear at most
    // as often as in the input that has it most often: both inputs holding the same hook is one
    // hook, not two, and a copy added by the model would run it twice.
    if (conflict) {
      // (Keys beside hooks are not the model's to write at all: markMerged rebuilds them from the inputs.)
      const allowed = new Map();
      for (const src of [conflict.existing, conflict.planned]) {
        let o; try { o = JSON.parse(src) || {}; } catch (e) { continue; }
        for (const [k, n] of hookEntries(o.hooks)) allowed.set(k, Math.max(allowed.get(k) || 0, n));
      }
      for (const [entry, n] of hookEntries(j.hooks)) {
        if (!allowed.has(entry)) return 'AI 回覆的 hooks 裡有兩份原檔都沒有的設定（指令、事件、條件或執行環境被改過），沒有寫入';
        if (n > allowed.get(entry)) return 'AI 回覆的 hooks 裡有重複的設定（同一條會跑兩次），沒有寫入';
      }
    }
  }
  return '';
}
// Mark the merged file as ours-with-the-user's-inside, so later syncs recognise
// it (and the manifest fingerprint below is what tells "already integrated"
// from "edited since"). The mark says where the backup is.
// For hooks only the model's hooks object is taken: every other top-level key of the
// hooks.json comes from the two inputs, the hand-written value winning, so a key the model
// dropped, changed or invented cannot reach the file (review 2026-12-12).
function markMerged(content, kind, backup, conflict) {
  if (kind === 'hooks') {
    const j = JSON.parse(content);
    const top = {};
    for (const src of conflict ? [conflict.planned, conflict.existing] : []) {
      let o; try { o = JSON.parse(src); } catch (e) { continue; }
      if (o && typeof o === 'object' && !Array.isArray(o)) Object.assign(top, o);
    }
    delete top.hooks;
    top.description = MARK + ': hand-written file integrated with the converted Claude hooks by AI at switch time (2026-12-12); original backed up at ' + backup;
    top.hooks = j.hooks;
    return JSON.stringify(top, null, 2) + '\n';
  }
  if (content.includes(MARK)) return content;
  return '<!-- ' + MARK + ': hand-written file integrated with the converted CLAUDE.md by AI at switch time (2026-12-12); original backed up at ' + backup + ' -->\n\n' + content;
}
function backupPath(dest) {
  const plain = dest + '.bak';
  if (!fs.existsSync(plain)) return plain;
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  let p = dest + '.bak-' + stamp, n = 1;
  while (fs.existsSync(p)) p = dest + '.bak-' + stamp + '-' + (++n);
  return p;
}
// Integrate every conflict the sync found, one AI turn each (ask(prompt) ->
// Promise<string>, the board's channels.ask shape). Never blocks the switch:
// a failure keeps the hand-written file exactly as it was, records the failed
// fingerprints so the same pair is not retried every turn, and reports why.
// Editing the hand-written file (or the Claude source changing) changes a
// fingerprint and triggers a fresh integration next switch.
// -> {merged: [{dest, backup}], failed: [{dest, why}], conflicts: n}
async function integrateConflicts(homeDir, cwd, ask, o = {}) {
  const out = { merged: [], failed: [], conflicts: 0 };
  migrateState(homeDir);
  const report = o.report || syncPortability(homeDir, cwd || '', { provider: o.provider, hooks: o.hooks });
  const conflicts = report.conflicts || [];
  out.conflicts = conflicts.length;
  if (!conflicts.length) return out;
  const { manifestFile } = statePaths(homeDir);
  const record = (dest, rec) => {
    try {
      const man = readManifest(homeDir);
      man.merges = Object.assign({}, man.merges, { [dest]: rec });
      fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
      const tmp = manifestFile + '.' + MARK + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(man, null, 2) + '\n');
      fs.renameSync(tmp, manifestFile);
    } catch (e) {}
  };
  for (const c of conflicts) {
    const prevRec = (readManifest(homeDir).merges || {})[c.dest];
    if (!o.force && prevRec && prevRec.status === 'failed' && prevRec.handFp === c.handFp && prevRec.plannedFp === c.plannedFp) {
      out.failed.push({ dest: c.dest, why: prevRec.why || '上次整合失敗，檔案沒變就不重試', cached: true });
      continue;
    }
    const fail = (why) => {
      const held = holdsHand(prevRec) ? { mergedFp: prevRec.mergedFp, backup: prevRec.backup } : {};
      record(c.dest, Object.assign({ status: 'failed', handFp: c.handFp, plannedFp: c.plannedFp, why, at: new Date().toISOString() }, held));
      out.failed.push({ dest: c.dest, why });
    };
    if (c.existing.length > 256 * 1024 || c.planned.length > 256 * 1024) { fail('檔案太大，沒辦法整份交給 AI 整合，手寫原檔保留不動'); continue; }
    let answer;
    try { answer = await ask(mergePrompt(c)); }
    catch (e) { fail('AI 整合沒有完成（' + String((e && e.message) || e).slice(0, 120) + '），手寫原檔保留不動'); continue; }
    const merged = extractMerged(answer, c.kind);
    const bad = validateMerged(merged, c.kind, c);
    if (bad) { fail(bad + '，手寫原檔保留不動'); continue; }
    try {
      // The file may have been edited while the AI was thinking: integrating
      // over a newer hand-written version would lose that edit, so re-check.
      const now = fs.readFileSync(c.dest, 'utf8');
      if (sha1(now) !== c.handFp) { fail('整合期間手寫檔被改過了，這次先不動，下次切換再整合新版'); continue; }
      const backup = backupPath(c.dest);
      fs.copyFileSync(c.dest, backup, fs.constants.COPYFILE_EXCL);   // never over an older backup
      const final = markMerged(merged, c.kind, backup, c);
      const tmp = c.dest + '.' + MARK + '.tmp';
      try { fs.writeFileSync(tmp, final); fs.renameSync(tmp, c.dest); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      record(c.dest, { status: 'merged', handFp: c.handFp, plannedFp: c.plannedFp, mergedFp: sha1(final), backup, at: new Date().toISOString() });
      out.merged.push({ dest: c.dest, backup });
    } catch (e) { fail('寫入整合結果失敗（' + String((e && e.message) || e).slice(0, 120) + '），手寫原檔保留不動'); }
  }
  return out;
}

// ---- Gemini's settings.json hooks (2026-12-18) ----
// The one destination that is a shared settings file, not ours to emit whole
// (header): our entries are the groups whose handler command is the shim
// naming --provider gemini. Replacing/removing touches only those; every
// other key and hand-written hook stays. A file that does not parse, or whose
// hooks is not an object, is left exactly as it is and reported - never
// overwritten to make room for converted hooks.
const geminiSettings = (homeDir) => path.join(homeDir, '.gemini', 'settings.json');
const isGeminiOurs = (h) => !!(h && typeof h.command === 'string' && h.command.includes('hook-shim.js') && h.command.includes('--provider gemini'));
function stripGeminiOurs(hooks) {
  const out = {};
  for (const [event, groups] of Object.entries(hooks || {})) {
    if (!Array.isArray(groups)) { out[event] = groups; continue; }   // a shape we do not understand is the user's, kept
    const kept = [];
    for (const g of groups) {
      if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) { kept.push(g); continue; }
      const hs = g.hooks.filter((h) => !isGeminiOurs(h));
      if (hs.length) kept.push(Object.assign({}, g, { hooks: hs }));
    }
    if (kept.length) out[event] = kept;
  }
  return out;
}
// -> {state: 'absent'|'bad'|'ok', obj, existing} - bad: present but unusable
function readGeminiSettings(homeDir) {
  let existing = null;
  try { existing = fs.readFileSync(geminiSettings(homeDir), 'utf8'); } catch (e) { return { state: 'absent', obj: {}, existing: null }; }
  let obj = null;
  try { obj = JSON.parse(existing); } catch (e) {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)
    || (obj.hooks !== undefined && (!obj.hooks || typeof obj.hooks !== 'object' || Array.isArray(obj.hooks)))) {
    return { state: 'bad', obj: null, existing };
  }
  return { state: 'ok', obj, existing };
}
function writeGeminiSettings(homeDir, obj, hadFile) {
  const dest = geminiSettings(homeDir);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // The first time the board edits a settings file the user already had, the
  // original is kept beside it (once - a backup per sync is litter, and the
  // entries changed after that are only ever our own).
  if (hadFile && !fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
  const tmp = dest + '.' + MARK + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n'); fs.renameSync(tmp, dest); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
}

// ---- MCP servers (2026-12-18) ----
// Claude's MCP servers cross too, user scope (~/.claude.json mcpServers) and
// project scope (<cwd>/.mcp.json) separately, because scope is part of the
// setup: a project server becoming personal would run everywhere, and a
// personal one written into a project file could be committed with its env.
// Destinations, from each provider's docs (checked 2026-12-18; no real CLI
// has run these yet):
//   Codex   ~/.codex/config.toml [mcp_servers.<name>] (command/args/env/
//           env_vars/cwd, or url/http_headers/env_http_headers/
//           bearer_token_env_var/http_headers_helper); project scope is
//           <cwd>/.codex/config.toml, loaded only for trusted projects.
//           Codex has stdio and streamable HTTP only - no SSE, no ws.
//   Copilot ~/.copilot/mcp-config.json mcpServers (type local/http/sse,
//           command/args/env/cwd or url/headers, tools, timeout). Project
//           scope needs no conversion: Copilot CLI reads the project's own
//           .mcp.json natively (type stdio is accepted there), after folder
//           trust - so it is reported as native, never rewritten.
//   Gemini  mcpServers in ~/.gemini/settings.json (user) and
//           <cwd>/.gemini/settings.json (project): command/args/env/cwd,
//           httpUrl for streamable HTTP, url for SSE, headers, timeout.
// Only entries this sync wrote are ever replaced or removed, tracked by
// content hash in the manifest's mcp section: a same-name entry the user
// wrote (or edited after we wrote it) is kept and reported, never
// overwritten. A destination that does not parse is left exactly as it is.
// The first edit of a file the user already had backs it up to <file>.bak
// (once, never over an older backup), as Gemini's settings already did.
// What cannot cross is named per server in the report, for every provider -
// before this, Codex/Copilot lost MCP silently and only Gemini named it.
const MCP_WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' };
function readJsonState(file) {
  let text = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'absent', obj: null, text: null }; }
  let obj = null;
  try { obj = JSON.parse(text); } catch (e) {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { state: 'bad', obj: null, text };
  return { state: 'ok', obj, text };
}
const strMap = (v) => {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, x] of Object.entries(v)) { if (typeof x !== 'string') return null; out[k] = x; }
  return out;
};
// One Claude entry -> the target provider's entry, or null (reported).
// scopeLabel is 個人/專案, for the report's wording.
function convertMcp(name, entry, provider, scopeLabel, report) {
  const word = MCP_WORD[provider];
  const label = 'MCP ' + scopeLabel + '「' + name + '」→ ' + word;
  if (!NAME_RE.test(name)) { report.skipped.push(label + '：名稱有看板不轉的字元，跳過'); return null; }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { report.skipped.push(label + '：設定不是物件，跳過'); return null; }
  let type = String(entry.type || (entry.command ? 'stdio' : '')).toLowerCase();
  if (type === 'local') type = 'stdio';
  if (type === 'streamable-http') type = 'http';
  const known = ['type', 'command', 'args', 'env', 'cwd', 'url', 'headers', 'timeout', 'oauth', 'headersHelper', 'disabled'];
  const rest = Object.keys(entry).filter((k) => !known.includes(k));
  if (rest.length) report.degraded.push(label + '：欄位 ' + rest.join(', ') + ' 沒有對應，不帶過去');
  if (entry.disabled) { report.skipped.push(label + '：Claude 那邊是停用的，不轉（轉過去反而會啟用）'); return null; }
  if (entry.oauth) report.degraded.push(label + '：OAuth 登入不跟著過去，到 ' + word + ' 第一次用要重新登入授權');
  const env = strMap(entry.env), headers = strMap(entry.headers);
  if (env === null || headers === null) { report.skipped.push(label + '：env/headers 裡有不是文字的值，跳過'); return null; }
  const timeout = Number.isFinite(entry.timeout) && entry.timeout > 0 ? Math.round(entry.timeout) : undefined;
  if (type === 'stdio') {
    if (!entry.command || typeof entry.command !== 'string') { report.skipped.push(label + '：stdio 型沒有 command，跳過'); return null; }
    const args = entry.args === undefined ? [] : entry.args;
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) { report.skipped.push(label + '：args 不是文字陣列，跳過'); return null; }
    if (provider === 'codex') {
      // Codex env values are literal; a whole-value ${VAR} becomes env_vars
      // (forwarded from the environment), an embedded one would stay literal.
      const out = { command: entry.command };
      if (args.length) out.args = args;
      const lit = {}, fwd = [];
      for (const [k, v] of Object.entries(env)) {
        const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$|^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(v);
        if (m) fwd.push(m[1] || m[2]);
        else { lit[k] = v; if (/\$\{?[A-Za-z_]/.test(v)) report.degraded.push(label + '：env ' + k + ' 裡的變數引用 Codex 不會展開，轉過去的是原字串'); }
      }
      if (fwd.length) out.env_vars = fwd;
      if (Object.keys(lit).length) out.env = lit;
      if (entry.cwd) out.cwd = String(entry.cwd);
      if (timeout) report.degraded.push(label + '：timeout 不帶過去（Codex 的逾時欄位語意不同）');
      return out;
    }
    const out = provider === 'copilot'
      ? { type: 'local', command: entry.command, args, env, tools: ['*'] }
      : { command: entry.command, args, env };
    if (entry.cwd) out.cwd = String(entry.cwd);
    if (timeout) out.timeout = timeout;
    return out;
  }
  if (type === 'http' || type === 'sse') {
    if (!entry.url || typeof entry.url !== 'string') { report.skipped.push(label + '：' + type + ' 型沒有 url，跳過'); return null; }
    if (provider === 'codex' && type === 'sse') { report.skipped.push(label + '：Codex 只支援 stdio 和 streamable HTTP，SSE 轉不過去'); return null; }
    if (entry.headersHelper && provider !== 'codex') report.degraded.push(label + '：headersHelper（動態產生 headers 的指令）' + word + ' 沒有對應，只帶靜態 headers，認證可能要自己補');
    if (provider === 'codex') {
      const out = { url: entry.url };
      const lit = {}, fromEnv = {};
      for (const [k, v] of Object.entries(headers)) {
        const bearer = /^Bearer\s+\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(v);
        const whole = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(v);
        if (k.toLowerCase() === 'authorization' && bearer) out.bearer_token_env_var = bearer[1];
        else if (whole) fromEnv[k] = whole[1];
        else { lit[k] = v; if (/\$\{?[A-Za-z_]/.test(v)) report.degraded.push(label + '：header ' + k + ' 裡的變數引用 Codex 不會展開，轉過去的是原字串'); }
      }
      if (Object.keys(lit).length) out.http_headers = lit;
      if (Object.keys(fromEnv).length) out.env_http_headers = fromEnv;
      if (entry.headersHelper) out.http_headers_helper = String(entry.headersHelper);
      if (timeout) report.degraded.push(label + '：timeout 不帶過去（Codex 的逾時欄位語意不同）');
      return out;
    }
    if (provider === 'copilot') {
      const out = { type, url: entry.url, headers, tools: ['*'] };
      if (timeout) out.timeout = timeout;
      return out;
    }
    const out = type === 'http' ? { httpUrl: entry.url, headers } : { url: entry.url, headers };
    if (timeout) out.timeout = timeout;
    return out;
  }
  report.skipped.push(label + '：型態「' + (entry.type || '?') + '」' + word + ' 沒有對應（ws 等），跳過');
  return null;
}
// Sources: user scope and project scope, each {state, servers, file}.
// Local scope (~/.claude.json projects[<cwd>]) is named, not converted:
// writing it into a project file could commit a private setup, and widening
// it to personal would run it everywhere - both change what the user chose.
function mcpSources(homeDir, cwd, report) {
  const userFile = path.join(homeDir, '.claude.json');
  const user = readJsonState(userFile);
  const out = {
    user: { state: user.state, file: userFile, servers: user.state === 'ok' && user.obj.mcpServers && typeof user.obj.mcpServers === 'object' && !Array.isArray(user.obj.mcpServers) ? user.obj.mcpServers : {} },
    project: { state: 'absent', file: cwd ? path.join(cwd, '.mcp.json') : '', servers: {} },
  };
  if (user.state === 'bad') report.skipped.push('MCP 個人（' + userFile + '）：檔案讀不懂，個人 MCP 這次不轉，原檔不動');
  if (cwd && user.state === 'ok') {
    const local = user.obj.projects && user.obj.projects[cwd] && user.obj.projects[cwd].mcpServers;
    const names = local && typeof local === 'object' ? Object.keys(local) : [];
    if (names.length) report.degraded.push('MCP 本機專案（' + names.join('、') + '）：只在這個資料夾、只給你自己的設定，不轉——寫進專案檔可能被 commit 帶出去，放大成個人層級又會到處跑。要在別家用，自己加');
  }
  if (cwd) {
    const proj = readJsonState(out.project.file);
    out.project.state = proj.state;
    if (proj.state === 'bad') report.skipped.push('MCP 專案（' + out.project.file + '）：檔案讀不懂，專案 MCP 這次不轉，原檔不動');
    else if (proj.state === 'ok') {
      if (proj.obj.mcpServers && typeof proj.obj.mcpServers === 'object' && !Array.isArray(proj.obj.mcpServers)) out.project.servers = proj.obj.mcpServers;
      else if (proj.obj.mcpServers !== undefined) { out.project.state = 'bad'; report.skipped.push('MCP 專案（' + out.project.file + '）：mcpServers 不是物件，專案 MCP 這次不轉'); }
    }
  }
  // Plugin-declared MCP is named, not converted yet (2026-12-18 inventory:
  // none of the user's plugins declare any, so this is a stated gap, not a
  // silent one).
  for (const p of pluginRoots(homeDir)) {
    let names = [];
    try { const j = JSON.parse(fs.readFileSync(path.join(p.root, '.mcp.json'), 'utf8')); names = Object.keys(j.mcpServers || {}); } catch (e) {}
    if (!names.length) {
      try { const j = JSON.parse(fs.readFileSync(path.join(p.root, '.claude-plugin', 'plugin.json'), 'utf8')); names = Object.keys(j.mcpServers || {}); } catch (e) {}
    }
    if (names.length) report.degraded.push('MCP plugin「' + p.plugin + '」（' + names.join('、') + '）：plugin 宣告的 MCP 還不轉，要在別家用自己加');
  }
  return out;
}
function writeSharedFile(dest, content, hadFile) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (hadFile && !fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
  let mode = 0o600;   // env/headers may hold secrets: a new file starts private
  try { mode = fs.statSync(dest).mode & 0o777; } catch (e) {}
  const tmp = dest + '.' + MARK + '.tmp';
  try { fs.writeFileSync(tmp, content, { mode }); fs.renameSync(tmp, dest); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
}
const entryHash = (entry) => sha1(stable(entry));
// Merge desired {name: entry} into a JSON file's mcpServers, touching only
// board-owned entries (hash-tracked in prevNames). -> {names: {name: hash}}
function syncMcpJson(dest, desired, prevNames, provider, scopeLabel, report) {
  const cur = readJsonState(dest);
  if (cur.state === 'bad') {
    report.skipped.push('MCP → ' + MCP_WORD[provider] + '（' + dest + '）：目的地檔案讀不懂，MCP 沒有寫進去，原檔不動');
    return { names: prevNames, kept: true };
  }
  const obj = cur.state === 'ok' ? cur.obj : {};
  if (obj.mcpServers !== undefined && (!obj.mcpServers || typeof obj.mcpServers !== 'object' || Array.isArray(obj.mcpServers))) {
    report.skipped.push('MCP → ' + MCP_WORD[provider] + '（' + dest + '）：mcpServers 不是物件，MCP 沒有寫進去，原檔不動');
    return { names: prevNames, kept: true };
  }
  const existing = obj.mcpServers || {};
  const next = Object.assign({}, existing);
  const names = {};
  for (const [name, entry] of Object.entries(desired)) {
    if (name in existing) {
      if (prevNames[name] && entryHash(existing[name]) === prevNames[name]) {
        next[name] = entry; names[name] = entryHash(entry);
      } else if (stable(existing[name]) === stable(entry)) {
        report.mcp.converted.push(provider + ' ' + scopeLabel + ' ' + name + '（那邊已經有一模一樣的，不接管）');
      } else {
        report.skipped.push('MCP ' + scopeLabel + '「' + name + '」→ ' + MCP_WORD[provider] + '：' + dest + ' 裡已經有同名的（手寫或改過），不覆寫，跳過');
      }
    } else { next[name] = entry; names[name] = entryHash(entry); }
  }
  for (const name of Object.keys(prevNames)) {
    if (name in desired || !(name in existing)) continue;
    if (entryHash(existing[name]) === prevNames[name]) delete next[name];
    else report.degraded.push('MCP ' + scopeLabel + '「' + name + '」→ ' + MCP_WORD[provider] + '：Claude 那邊已經拿掉了，但 ' + dest + ' 裡那條被改過，保留不刪');
  }
  for (const name of Object.keys(names)) report.mcp.converted.push(provider + ' ' + scopeLabel + ' ' + name);
  if (stable(next) !== stable(existing)) {
    const outObj = Object.assign({}, obj);
    if (Object.keys(next).length) outObj.mcpServers = next; else delete outObj.mcpServers;
    try { writeSharedFile(dest, JSON.stringify(outObj, null, 2) + '\n', cur.state === 'ok'); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return { names: prevNames, kept: true }; }
  } else if (Object.keys(desired).length) report.unchanged.push(dest);
  return { names };
}
// ---- Codex config.toml: edit only [mcp_servers.<name>] tables ----
// A line-level editor, not a TOML parser: everything outside the board's own
// tables stays byte-for-byte, and a shape it cannot prove safe (inline
// mcp_servers, a bare [mcp_servers] table, malformed headers) is reported
// and left alone instead of guessed at.
function tomlKey(name) { return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name); }
function tomlValue(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(tomlValue).join(', ') + ']';
  if (v && typeof v === 'object') return '{ ' + Object.entries(v).map(([k, x]) => tomlKey(k) + ' = ' + tomlValue(x)).join(', ') + ' }';
  return JSON.stringify(v);
}
function mcpTomlBlock(name, entry) {
  const lines = ['[mcp_servers.' + tomlKey(name) + ']'];
  for (const k of ['command', 'args', 'env_vars', 'cwd', 'url', 'bearer_token_env_var', 'http_headers', 'env_http_headers', 'http_headers_helper']) {
    if (entry[k] !== undefined) lines.push(k + ' = ' + tomlValue(entry[k]));
  }
  if (entry.env && Object.keys(entry.env).length) {
    lines.push('', '[mcp_servers.' + tomlKey(name) + '.env]');
    for (const [k, v] of Object.entries(entry.env)) lines.push(tomlKey(k) + ' = ' + tomlValue(v));
  }
  return lines.join('\n') + '\n';
}
// Split TOML into segments: preamble + one per [table] header. A segment
// knows its mcp server name when it is [mcp_servers.<name>(.<sub>)].
function tomlSegments(text) {
  const lines = String(text).split('\n');
  const segs = [{ header: null, lines: [] }];
  for (const line of lines) {
    const m = /^\s*\[([^\]]+)\]\s*(#.*)?$/.exec(line);
    if (m) segs.push({ header: m[1].trim(), lines: [line] });
    else if (/^\s*\[/.test(line)) return null;   // a header we cannot read: do not guess
    else segs[segs.length - 1].lines.push(line);
  }
  // The split's trailing '' is the file's final newline, not a blank line in
  // the last segment - kept there, every rewrite would grow the file by one.
  const last = segs[segs.length - 1];
  if (last.lines.length && last.lines[last.lines.length - 1] === '') last.lines.pop();
  const keyPath = (h) => {
    const parts = []; let cur = '', quote = '';
    for (const ch of h) {
      if (quote) { cur += ch; if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") { quote = ch; cur += ch; }
      else if (ch === '.') { parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    parts.push(cur.trim());
    return parts.map((p) => { try { return JSON.parse(p); } catch (e) { return p; } });
  };
  for (const s of segs) {
    s.text = s.lines.join('\n') + (s.lines.length ? '\n' : '');
    s.mcpName = null;
    if (s.header) {
      const parts = keyPath(s.header);
      if (parts[0] === 'mcp_servers' && parts.length >= 2) s.mcpName = String(parts[1]);
      s.bareMcp = parts.length === 1 && parts[0] === 'mcp_servers';
    }
  }
  return segs;
}
function syncMcpToml(dest, desired, prevNames, scopeLabel, report) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {}
  const segs = tomlSegments(text || '');
  if (!segs || segs.some((s) => s.bareMcp) || /^\s*mcp_servers\s*=/m.test(text || '')) {
    report.skipped.push('MCP → Codex（' + dest + '）：config.toml 的形狀看板不敢安全編輯（inline mcp_servers 或讀不懂的表頭），MCP 沒有寫進去，原檔不動');
    return { names: prevNames, kept: true };
  }
  const blockOf = (name) => segs.filter((s) => s.mcpName === name).map((s) => s.text).join('');
  const names = {};
  const drop = new Set(), insertAt = new Map();   // segment index -> block text
  const append = [];
  for (const [name, entry] of Object.entries(desired)) {
    const block = mcpTomlBlock(name, entry);
    const existing = blockOf(name);
    if (existing) {
      if (prevNames[name] && sha1(existing.trim() + '\n') === prevNames[name]) {   // trailing blank separators belong to the next append, not the block
        // Unchanged board block: leave the bytes exactly as they are, or the
        // blank separator before the next table is lost and every sync
        // rewrites the file (measured 2026-12-18).
        if (existing.trim() !== block.trim()) {
          segs.forEach((s, i) => { if (s.mcpName === name) { if (!insertAt.has(i) && ![...insertAt.values()].includes(block)) insertAt.set(i, block); drop.add(i); } });
        }
        names[name] = sha1(block);
      } else if (existing.trim() === block.trim()) {
        report.mcp.converted.push('codex ' + scopeLabel + ' ' + name + '（那邊已經有一模一樣的，不接管）');
      } else {
        report.skipped.push('MCP ' + scopeLabel + '「' + name + '」→ Codex：' + dest + ' 裡已經有同名的（手寫或改過），不覆寫，跳過');
      }
    } else { append.push(block); names[name] = sha1(block); }
  }
  for (const name of Object.keys(prevNames)) {
    if (name in desired) continue;
    const existing = blockOf(name);
    if (!existing) continue;
    if (sha1(existing.trim() + '\n') === prevNames[name]) segs.forEach((s, i) => { if (s.mcpName === name) drop.add(i); });
    else report.degraded.push('MCP ' + scopeLabel + '「' + name + '」→ Codex：Claude 那邊已經拿掉了，但 ' + dest + ' 裡那條被改過，保留不刪');
  }
  for (const name of Object.keys(names)) report.mcp.converted.push('codex ' + scopeLabel + ' ' + name);
  let out = '';
  segs.forEach((s, i) => {
    if (insertAt.has(i)) out += insertAt.get(i);
    if (!drop.has(i)) out += s.text;
  });
  for (const block of append) { if (out && !out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n'; out += block; }
  if (out !== (text || '')) {
    try { writeSharedFile(dest, out, text !== null); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return { names: prevNames, kept: true }; }
  } else if (Object.keys(desired).length) report.unchanged.push(dest);
  return { names };
}
// Run MCP for the target provider(s). prevMcp is the manifest's ownership
// map; returns the new one (other providers'/folders' entries retained).
function syncMcp(homeDir, cwd, want, report, prevMcp, planned) {
  const sources = mcpSources(homeDir, cwd, report);
  const ownership = Object.assign({}, prevMcp || {});
  const desiredFor = (provider, scope) => {
    const src = sources[scope];
    const desired = {};
    if (src.state === 'bad') return null;   // unknown: leave destinations exactly as they are
    for (const [name, entry] of Object.entries(src.servers)) {
      const converted = convertMcp(name, entry, provider, scope === 'user' ? '個人' : '專案', report);
      if (converted) desired[name] = converted;
    }
    return desired;
  };
  const run = (provider, scope, dest, kind) => {
    const desired = desiredFor(provider, scope);
    if (desired === null) return;
    const prev = (ownership[dest] && ownership[dest].names) || {};
    const r = kind === 'toml'
      ? syncMcpToml(dest, desired, prev, scope === 'user' ? '個人' : '專案', report)
      : syncMcpJson(dest, desired, prev, provider, scope === 'user' ? '個人' : '專案', report);
    if (Object.keys(r.names).length || ownership[dest]) ownership[dest] = { provider, scope, names: r.names };
    planned[dest] = { fp: sha1(stable(r.names)), scope: scope === 'user' ? 'home' : 'project', from: 'claude mcp', provider };
  };
  if (want.codex) {
    run('codex', 'user', path.join(homeDir, '.codex', 'config.toml'), 'toml');
    if (cwd) {
      run('codex', 'project', path.join(cwd, '.codex', 'config.toml'), 'toml');
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Codex：寫進 .codex/config.toml，Codex 只在你信任這個專案後才載入它');
    }
  }
  if (want.copilot) {
    run('copilot', 'user', path.join(homeDir, '.copilot', 'mcp-config.json'), 'json');
    if (cwd && sources.project.state === 'ok') {
      // Native: Copilot reads .mcp.json itself. Still validate each entry so
      // what it cannot use is named, not assumed carried.
      for (const [name, entry] of Object.entries(sources.project.servers)) {
        if (convertMcp(name, entry, 'copilot', '專案', report)) report.mcp.native.push('copilot 專案 ' + name);
      }
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Copilot：Copilot 自己讀專案的 .mcp.json（不用轉），但資料夾要先信任過才載入');
    }
  }
  if (want.gemini) {
    run('gemini', 'user', geminiSettings(homeDir), 'json');
    if (cwd) {
      run('gemini', 'project', path.join(cwd, '.gemini', 'settings.json'), 'json');
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Gemini：寫進 .gemini/settings.json，Gemini 只在信任這個資料夾時才啟動 stdio server');
    }
  }
  return ownership;
}

// ---- phase 2: project assets, @imports, local files, settings (2026-12-19) ----
// Settings sources in Claude's precedence order. settings.local.json is
// private (never committed by design): anything derived from it is kept out
// of committable files the same way CLAUDE.local.md is (gitExclude below).
function settingsSources(homeDir, cwd) {
  const out = [];
  const add = (scope, file) => {
    const r = readJsonState(file);
    out.push({ scope, file, state: r.state, obj: r.state === 'ok' ? r.obj : null });
  };
  add('personal', path.join(homeDir, '.claude', 'settings.json'));
  if (cwd) {
    add('project', path.join(cwd, '.claude', 'settings.json'));
    add('local', path.join(cwd, '.claude', 'settings.local.json'));
  }
  return out;
}
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Claude/Anthropic's own variables are not carried to another provider: they
// mean nothing there, and a credential copied to a second config is pure
// leak surface. Names are reported, values never are.
const envCarried = (k) => ENV_NAME_RE.test(k) && !/^(CLAUDE_|ANTHROPIC_)/.test(k);
function envFrom(sources, scopes) {
  const env = {}, skipped = [];
  for (const s of sources) {
    if (!scopes.includes(s.scope) || !s.obj || !s.obj.env || typeof s.obj.env !== 'object' || Array.isArray(s.obj.env)) continue;
    for (const [k, v] of Object.entries(s.obj.env)) {
      if (typeof v !== 'string') { skipped.push(k); continue; }
      if (!envCarried(k)) { skipped.push(k); continue; }
      env[k] = v;
    }
  }
  return { env, skipped: [...new Set(skipped)] };
}
// The env a board-launched provider turn runs with (lib/chat.js): personal,
// then project, then local - Claude's precedence. Board injection is the one
// channel that reaches all three providers without writing secrets to a
// file; the file mappings below are for terminal use.
function envFor(homeDir, cwd) {
  return envFrom(settingsSources(homeDir, cwd || ''), ['personal', 'project', 'local']).env;
}
// permissions deny/ask -> one global guard entry for the shim (convertHooks).
// allow is deliberately not converted: carrying it would pre-approve on the
// other side; not carrying it only ever asks/blocks more, never wider.
function permissionGuard(homeDir, cwd, scope, report) {
  const scopes = scope === 'project' ? ['project', 'local'] : ['personal'];
  const deny = [], ask = [];
  let allow = 0;
  for (const s of settingsSources(homeDir, cwd)) {
    if (!scopes.includes(s.scope) || !s.obj || !s.obj.permissions || typeof s.obj.permissions !== 'object') continue;
    const p = s.obj.permissions;
    for (const x of Array.isArray(p.deny) ? p.deny : []) if (typeof x === 'string' && x.trim()) deny.push(x.trim());
    for (const x of Array.isArray(p.ask) ? p.ask : []) if (typeof x === 'string' && x.trim()) ask.push(x.trim());
    allow += (Array.isArray(p.allow) ? p.allow : []).length;
  }
  const label = scope === 'project' ? '專案' : '個人';
  if (allow && report) report.degraded.push('settings ' + label + ' permissions.allow（' + allow + ' 條）不帶過去：對面照自己的規則問或擋，不會比 Claude 寬');
  if (!deny.length && !ask.length) return null;
  if (report) (report.proxy = report.proxy || []).push('settings ' + label + ' permissions'
    + (deny.length ? ' deny（' + deny.join('、') + '）' : '') + (ask.length ? ' ask（' + ask.join('、') + '）' : '')
    + ' 由看板 guard hook 在工具執行前代行攔截；範圍看不到的（路徑、網域）整支工具擋下，不放寬');
  return { global: true, deny: [...new Set(deny)], ask: [...new Set(ask)] };
}
// Model mapping interface (phase 4 fills the table): a Claude model name is
// never pinned on another provider unmapped - it would be an unknown model
// there, and guessing an equivalent could silently change cost/capability.
const MODEL_MAP = { codex: {}, copilot: {}, gemini: {} };
const mapModel = (name, provider) => (MODEL_MAP[provider] || {})[String(name || '')] || '';

// @import expansion (2026-12-19): recursive, Claude's own syntax rules as
// lib/claudemd.js reads them (relative to the importing file, ~ allowed, not
// inside fences or code spans, a bare @name is not a path). A cycle or a
// missing file becomes a visible marker plus a report line, never a silent
// hole or a hang. Imports outside the home folder and the project, and
// credential-shaped files, are refused: the mirror may be committed, and
// expanding ~/.ssh or a .env into it would publish them.
const IMPORT_SENSITIVE = /(^|[\\/])(\.env[^\\/]*|id_rsa[^\\/]*|id_ed25519[^\\/]*|credentials[^\\/]*|.*\.(pem|key|p12))$/i;
function expandImports(text, file, homeDir, cwd, report, stack = [], depth = 0) {
  const label = file;
  let budget = 512 * 1024;
  const expand = (txt, fromFile, seen, d) => {
    const lines = String(txt).split(/\r?\n/);
    let fence = false;
    return lines.map((line) => {
      if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return line; }
      if (fence) return line;
      // tokens outside inline code spans
      const spans = [];
      const masked = line.replace(/(`+)([^`]+?)\1/g, (m) => { spans.push(m); return '\u0001' + (spans.length - 1) + '\u0002'; });
      const done = masked.replace(/(^|\s)@((?:\\ |[^\s`])+)/g, (m, pre, raw0) => {
        const raw = raw0.replace(/[.,;:!?)\\]）】、，。；：]+$/, '');
        const tail = raw0.slice(raw.length);
        if (!raw || /^["']/.test(raw) || !/[\\/ .]/.test(raw.replace(/\\ /g, ' ')) || !/[\\/.]/.test(raw)) return m;
        const p = raw.replace(/\\ /g, ' ');
        const abs = path.normalize(/^~[\\/]/.test(p) ? path.join(homeDir, p.slice(2))
          : path.isAbsolute(p) ? p : path.join(path.dirname(fromFile), p));
        const mark = (why) => pre + '<!-- ' + MARK + ': @import ' + raw + ' ' + why + ' -->' + tail;
        if (d >= 4) { if (report) report.degraded.push(label + '：@import ' + raw + ' 超過四層（Claude 也不再往下讀），沒有展開'); return mark('超過四層，沒有展開'); }
        if (seen.includes(abs)) { if (report) report.degraded.push(label + '：@import ' + raw + ' 繞回來了（循環引用），停在這裡'); return mark('循環引用，停在這裡'); }
        const inside = (dir) => { const r = path.relative(path.resolve(dir), path.resolve(abs)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
        if (!inside(homeDir) && !(cwd && inside(cwd))) { if (report) report.skipped.push(label + '：@import ' + raw + ' 在家目錄和專案外，不展開（鏡像可能被 commit）'); return mark('在專案外，不展開'); }
        if (IMPORT_SENSITIVE.test(abs)) { if (report) report.skipped.push(label + '：@import ' + raw + ' 看起來是憑證檔，不展開進鏡像'); return mark('憑證檔，不展開'); }
        let body = null;
        try { const st = fs.lstatSync(abs); if (st.isFile() && st.size <= 512 * 1024) body = fs.readFileSync(abs, 'utf8'); } catch (e) {}
        if (body === null) { if (report) report.degraded.push(label + '：@import ' + raw + ' 的檔案不存在或讀不到，轉過去的鏡像缺這一段'); return mark('檔案不存在，缺這一段'); }
        budget -= body.length;
        if (budget < 0) { if (report) report.degraded.push(label + '：@import 展開太大，後面的沒有展開'); return mark('展開太大，停在這裡'); }
        return pre + '\n<!-- ' + MARK + ': @import ' + raw + ' 展開（來源 ' + abs + '） -->\n'
          + expand(body.trim(), abs, seen.concat(abs), d + 1)
          + '\n<!-- /@import ' + raw + ' -->' + tail;
      });
      return done.replace(/\u0001(\d+)\u0002/g, (m, i) => spans[Number(i)]);
    }).join('\n');
  };
  return expand(text, file, stack.length ? stack : [path.resolve(file)], depth);
}

// The selected output style, as a mirror section. Only the style actually
// selected (outputStyle in settings) is merged - merging every style file
// would hand the other provider contradictory instructions. Built-in styles
// have no file to carry; said, not invented.
const BUILTIN_STYLES = ['default', 'concise', 'proactive', 'explanatory', 'learning'];
function styleSection(homeDir, cwd, scope, report) {
  const sources = settingsSources(homeDir, cwd);
  const scopes = scope === 'project' ? ['project', 'local'] : ['personal'];
  let name = '';
  for (const s of sources) if (scopes.includes(s.scope) && s.obj && typeof s.obj.outputStyle === 'string' && s.obj.outputStyle.trim()) name = s.obj.outputStyle.trim();
  if (!name || name.toLowerCase() === 'default') return '';
  const dirs = scope === 'project'
    ? [path.join(cwd, '.claude', 'output-styles'), path.join(homeDir, '.claude', 'output-styles')]
    : [path.join(homeDir, '.claude', 'output-styles')];
  for (const dir of dirs) {
    let names = []; try { names = fs.readdirSync(dir).sort(); } catch (e) { continue; }
    for (const n of names) {
      if (!n.endsWith('.md')) continue;
      const f = path.join(dir, n);
      let text = ''; try { if (!fs.lstatSync(f).isFile()) continue; text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
      const { fields, body } = parseFrontmatter(text);
      if (String(fields.name || n.slice(0, -3)).toLowerCase() !== name.toLowerCase() && n.slice(0, -3).toLowerCase() !== name.toLowerCase()) continue;
      return '\n\n## 輸出風格（output style：' + name + '，來源 ' + f + '）\n\n' + body.trim() + '\n';
    }
  }
  if (report) report.degraded.push('outputStyle「' + name + '」' + (BUILTIN_STYLES.includes(name.toLowerCase())
    ? '是 Claude 內建風格，沒有檔案可以帶過去，對面照自己的預設'
    : '找不到對應的 output-styles 檔案，沒有併進鏡像'));
  return '';
}

// ---- git privacy for private-derived outputs ----
// A file carrying CLAUDE.local.md / settings.local.json content must never
// be committable. .git/info/exclude is per-clone and untracked, so excluding
// there never edits a tracked file (the user's .gitignore stays theirs).
// Already-tracked files cannot be excluded - the caller then keeps private
// content out of them entirely. Not a git repo: nothing can be committed.
function gitRun(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd].concat(args), { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) { return null; }
}
function gitInfo(cwd) {
  if (!cwd) return null;
  const top = gitRun(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const gitDir = gitRun(cwd, ['rev-parse', '--absolute-git-dir']);
  return gitDir ? { top, gitDir } : null;
}
const gitTracked = (info, file) => {
  if (!info) return false;
  const rel = path.relative(info.top, path.resolve(file));
  if (!rel || rel.startsWith('..')) return false;
  return gitRun(info.top, ['ls-files', '--error-unmatch', '--', rel]) !== null;
};
// -> true when the file is safe from committing (excluded, or no repo).
function gitExclude(info, file) {
  if (!info) return true;
  if (gitTracked(info, file)) return false;
  const rel = path.relative(info.top, path.resolve(file)).split(path.sep).join('/');
  if (!rel || rel.startsWith('../')) return true;
  const pattern = '/' + rel.replace(/([#\s])/g, '\\$1');
  try {
    const excludeFile = path.join(info.gitDir, 'info', 'exclude');
    let cur = ''; try { cur = fs.readFileSync(excludeFile, 'utf8'); } catch (e) {}
    if (!cur.split(/\r?\n/).includes(pattern)) {
      fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
      fs.appendFileSync(excludeFile, (cur && !cur.endsWith('\n') ? '\n' : '') + '# ' + MARK + ': private-derived output, not for commit\n' + pattern + '\n');
    }
    return true;
  } catch (e) { return false; }
}
// Where a CLAUDE.local.md that cannot ride in the (tracked) mirror goes:
// board state, 0600, injected by lib/chat.js on the conversation's first
// prompt for that provider.
const localInjectionFile = (homeDir, cwd, provider) => path.join(statePaths(homeDir).stateDir, 'local',
  sha1(path.resolve(cwd || '')) + '-' + provider + '.md');
function localInjection(homeDir, cwd, provider) {
  try { return fs.readFileSync(localInjectionFile(homeDir, cwd, provider), 'utf8'); } catch (e) { return ''; }
}

// ---- project skills: whole-folder copies, marked, swept when gone ----
const SKILL_MARK = '.' + MARK + '.json';
function skillDirFingerprint(dir, root, rel = '', out = []) {
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const n of names.sort()) {
    if (n === SKILL_MARK) continue;
    const f = path.join(dir, n), r = rel ? rel + '/' + n : n;
    let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (st.isDirectory()) skillDirFingerprint(f, root, r, out);
    else if (st.isFile()) out.push(r + ':' + st.size + ':' + Math.round(st.mtimeMs));
  }
  return rel ? out : sha1(root + '\n' + out.join('\n'));
}
function copySkillDir(src, dst, root) {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(src)) {
    if (n === SKILL_MARK || n === '.session-board-sync.json') continue;
    const s = path.join(src, n), d = path.join(dst, n), st = fs.lstatSync(s);
    if (st.isDirectory()) copySkillDir(s, d, root);
    else if (st.isFile() && st.size <= 2 * 1024 * 1024) {
      const raw = fs.readFileSync(s);
      if (!raw.includes(0)) fs.writeFileSync(d, resolveRoot(raw.toString('utf8'), root));
      else fs.writeFileSync(d, raw);
      try { fs.chmodSync(d, st.mode); } catch (e) {}
    }
  }
}
function projectSkillSources(homeDir, cwd) {
  const out = [];
  const scan = (dir, root, plugin) => {
    let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names.sort()) {
      if (!NAME_RE.test(n)) continue;
      const d = path.join(dir, n);
      try { if (fs.lstatSync(d).isDirectory() && fs.existsSync(path.join(d, 'SKILL.md'))) out.push({ name: n, dir: d, root, plugin }); } catch (e) {}
    }
  };
  scan(path.join(cwd, '.claude', 'skills'), path.join(cwd, '.claude'), '');
  for (const p of projectPluginRoots(homeDir, cwd)) scan(path.join(p.root, 'skills'), p.root, p.plugin);
  return out;
}

// ---- settings file mapping (env / model / defaultMode), conservative ----
// Codex: env as a marked [shell_environment_policy.set] block in config.toml
// (a hand-written table of that name is never duplicated - TOML would be
// invalid - the env then rides board injection only, and says so);
// defaultMode plan as sandbox_mode = "read-only" (board-owned line, hash
// tracked; a hand-written sandbox_mode is never overwritten). Model only via
// MODEL_MAP. Gemini: env as a marked block in .gemini/.env (0600, project
// one git-excluded). Copilot: no documented env file - board injection,
// reported as proxy. Values never appear in reports.
const ENV_BLOCK_BEGIN = '# ' + MARK + ': settings env begin (generated from Claude settings - edit there, not here)';
const ENV_BLOCK_END = '# ' + MARK + ': settings env end';
function stripMarkedBlock(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (line.trim() === ENV_BLOCK_BEGIN) { inside = true; continue; }
    if (line.trim() === ENV_BLOCK_END) { inside = false; continue; }
    if (!inside) out.push(line);
  }
  return out.join('\n');
}
function syncCodexSettings(dest, env, sandbox, prevRec, scopeLabel, report) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {}
  const base = stripMarkedBlock(text || '');
  const segs = tomlSegments(base);
  if (!segs || /^\s*mcp_servers\s*=/m.test(base)) {
    report.skipped.push('settings ' + scopeLabel + ' → Codex（' + dest + '）：config.toml 的形狀看板不敢安全編輯，env 沒有寫進去（看板開的對話仍會注入），原檔不動');
    return { rec: prevRec || {}, kept: true };
  }
  let out = base;
  const rec = {};
  // sandbox_mode: top-level, before any table. Only ever read-only (plan);
  // a wider Claude defaultMode is never written.
  const pre = segs[0].lines.slice();
  const sbIdx = pre.findIndex((l) => /^\s*sandbox_mode\s*=/.test(l));
  const sbLine = sandbox ? 'sandbox_mode = "read-only"' : '';
  if (sbIdx >= 0) {
    const cur = pre[sbIdx].trim();
    if (prevRec && prevRec.sandbox === sha1(cur)) {
      if (sbLine) { pre[sbIdx] = sbLine; rec.sandbox = sha1(sbLine); }
      else pre.splice(sbIdx, 1);
    } else {
      rec.sandbox = prevRec && prevRec.sandbox;
      if (sandbox) report.degraded.push('settings ' + scopeLabel + ' defaultMode 是 plan，但 ' + dest + ' 已有手寫的 sandbox_mode，不覆寫');
    }
  } else if (sbLine) { pre.push(sbLine); rec.sandbox = sha1(sbLine); }
  out = pre.join('\n') + (pre.length && !pre[pre.length - 1].endsWith('\n') ? '\n' : '')
    + segs.slice(1).map((s) => s.text).join('');
  // env block at the end (its own table, so position is safe)
  const keys = Object.keys(env).sort();
  if (keys.length) {
    if (/^\s*\[shell_environment_policy(\.set)?\]/m.test(base)) {
      report.degraded.push('settings ' + scopeLabel + ' env → Codex：' + dest + ' 已有手寫的 shell_environment_policy，不重複寫表（看板開的對話仍會注入 env）');
    } else {
      const block = ENV_BLOCK_BEGIN + '\n[shell_environment_policy.set]\n'
        + keys.map((k) => tomlKey(k) + ' = ' + tomlValue(env[k])).join('\n') + '\n' + ENV_BLOCK_END + '\n';
      if (out && !out.endsWith('\n\n')) out += out.endsWith('\n') ? '\n' : '\n\n';
      out += block;
      rec.env = sha1(block);
    }
  }
  if (out !== (text || '')) {
    try { writeSharedFile(dest, out, text !== null); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return { rec: prevRec || {}, kept: true }; }
  } else if (keys.length || sandbox) report.unchanged.push(dest);
  return { rec };
}
function syncGeminiEnv(dest, env, scopeLabel, report) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {}
  const base = stripMarkedBlock(text || '');
  const handKeys = new Set();
  for (const line of base.split('\n')) { const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line); if (m) handKeys.add(m[1]); }
  const keys = Object.keys(env).sort().filter((k) => {
    if (handKeys.has(k)) { report.degraded.push('settings ' + scopeLabel + ' env ' + k + ' → Gemini：' + dest + ' 已有手寫的同名變數，不覆寫'); return false; }
    return true;
  });
  let out = base;
  if (keys.length) {
    const block = ENV_BLOCK_BEGIN + '\n' + keys.map((k) => k + '=' + JSON.stringify(env[k])).join('\n') + '\n' + ENV_BLOCK_END + '\n';
    if (out && !out.endsWith('\n')) out += '\n';
    out += block;
  }
  if (out !== (text || '')) {
    try {
      writeSharedFile(dest, out, text !== null);
      try { fs.chmodSync(dest, 0o600); } catch (e) {}   // env may hold secrets
      report.synced.push(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  } else if (keys.length) report.unchanged.push(dest);
}
// Report + file-map settings for the target provider(s). prevSettings is the
// manifest ownership map; returns the new one. exclude(file) git-excludes a
// private-derived project file (returns false when tracked).
function syncSettings(homeDir, cwd, want, report, prevSettings, planned, exclude, hooksOn) {
  const sources = settingsSources(homeDir, cwd);
  const ownership = Object.assign({}, prevSettings || {});
  const word = want.codex && !want.copilot && !want.gemini ? 'Codex' : want.gemini ? 'Gemini' : want.copilot && !want.codex ? 'Copilot' : '對面';
  for (const s of sources) {
    if (s.state === 'bad') { report.skipped.push('settings ' + s.scope + '（' + s.file + '）：檔案讀不懂，這份 settings 不轉，原檔不動'); continue; }
    if (!s.obj) continue;
    const label = s.scope === 'personal' ? '個人' : s.scope === 'project' ? '專案' : '專案本機';
    for (const key of Object.keys(s.obj)) {
      if (key === 'hooks' || key === 'outputStyle' || key === 'env' || key === 'permissions') continue;   // handled elsewhere
      if (key === 'model') {
        const mapped = ['codex', 'copilot', 'gemini'].filter((p) => want[p]).map((p) => mapModel(s.obj.model, p)).filter(Boolean);
        if (!mapped.length) report.degraded.push('settings ' + label + ' model「' + String(s.obj.model) + '」是 Claude 型號名，不帶過去（用 ' + word + ' 的預設；型號對映表是第 4 期）');
      } else if (key === 'enabledPlugins') report.degraded.push('settings ' + label + ' enabledPlugins：對面沒有 plugin 單位，啟用清單不帶過去（關閉的 plugin 已排除在轉換外）');
      else if (key === 'statusLine') report.degraded.push('settings ' + label + ' statusLine：' + word + ' 沒有對應的狀態列設定，不帶過去');
      else report.degraded.push('settings ' + label + ' ' + key + '：沒有對應，不帶過去');
    }
    const perm = s.obj.permissions && typeof s.obj.permissions === 'object' ? s.obj.permissions : null;
    if (perm) {
      if (!hooksOn && ((perm.deny || []).length || (perm.ask || []).length)) {
        report.degraded.push('settings ' + label + ' permissions deny/ask：轉過去的 hooks 目前是關的，guard 沒有在跑，這些限制在 ' + word + ' 那邊不生效');
      }
      const dm = perm.defaultMode;
      if (dm && dm !== 'plan' && dm !== 'default') report.degraded.push('settings ' + label + ' permissions.defaultMode「' + dm + '」不帶過去：看板不會把對面的預設權限放寬');
      for (const k of Object.keys(perm)) if (!['allow', 'deny', 'ask', 'defaultMode'].includes(k)) {
        report.degraded.push('settings ' + label + ' permissions.' + k + '：沒有對應，不帶過去');
      }
    }
  }
  const planOf = (scopes) => sources.some((s) => scopes.includes(s.scope) && s.obj && s.obj.permissions && s.obj.permissions.defaultMode === 'plan')
    && !sources.some((s) => scopes.includes(s.scope) && s.obj && s.obj.permissions && s.obj.permissions.defaultMode && s.obj.permissions.defaultMode !== 'plan');
  const runScope = (scopes, label, codexDest, geminiDest, isProject) => {
    const { env, skipped } = envFrom(sources, scopes);
    if (skipped.length) report.degraded.push('settings ' + label + ' env 的 ' + skipped.join('、') + ' 不帶過去（Claude/Anthropic 自己的變數，或值不是文字）');
    const keys = Object.keys(env).sort();
    if (keys.length) (report.proxy = report.proxy || []).push('settings ' + label + ' env（' + keys.join('、') + '）看板開 ' + word + ' 對話時注入程序環境（值不進報告）'
      + (want.copilot && !want.codex && !want.gemini ? '；Copilot 沒有 env 設定檔，你在終端機自己開的 Copilot 不會有這幾個變數' : ''));
    if (want.codex) {
      const r = syncCodexSettings(codexDest, env, planOf(scopes), ownership[codexDest], label, report);
      if (Object.keys(r.rec).length || ownership[codexDest]) ownership[codexDest] = r.rec;
      planned[codexDest] = { fp: sha1(stable(r.rec)), scope: isProject ? 'project' : 'home', from: 'claude settings', provider: 'codex', ...(isProject ? { cwd } : {}) };
      if (isProject && keys.length && scopes.includes('local')) exclude(codexDest);
    }
    if (want.gemini) {
      syncGeminiEnv(geminiDest, env, label, report);
      planned[geminiDest] = { fp: sha1(keys.join(',')), scope: isProject ? 'project' : 'home', from: 'claude settings', provider: 'gemini', ...(isProject ? { cwd } : {}) };
      if (isProject && keys.length) exclude(geminiDest);
    }
  };
  runScope(['personal'], '個人', path.join(homeDir, '.codex', 'config.toml'), path.join(homeDir, '.gemini', '.env'), false);
  if (cwd) runScope(['project', 'local'], '專案', path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', '.env'), true);
  return ownership;
}

// ---- sync engine ----
// o.provider: 'codex' | 'copilot' | 'gemini' | '' (codex+copilot, the old
// behaviour, for callers with no target - a no-target sync does not start
// writing a third provider's setup by itself, 2026-12-18). o.hooks: false
// switches converted hooks off for the target provider (default on). See the
// header for why both exist (2026-12-12).
function syncPortability(homeDir = os.homedir(), cwd = '', o = {}) {
  const provider = ['codex', 'copilot', 'gemini'].includes(o.provider) ? o.provider : '';
  const wantCodex = !provider || provider === 'codex';
  const wantCopilot = !provider || provider === 'copilot';
  const wantGemini = provider === 'gemini';
  const hooksOn = o.hooks !== false;
  migrateState(homeDir);
  const report = { synced: [], unchanged: [], removed: [], skipped: [], degraded: [], proxy: [], errors: [], conflicts: [], snapshots: [], provider, hooksOff: !hooksOn, mcp: { converted: [], native: [] } };
  const { manifestFile, shimFile, transcriptFile } = statePaths(homeDir);
  let prev = { outputs: {} };
  try { prev = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) || prev; } catch (e) {}
  const merges = (prev && prev.merges) || {};
  const planned = {};   // dest -> {fp, scope}
  const kept = new Set();   // dests left alone this run (hand-written): the orphan sweep must not take them either
  const ours = isOurs;
  const gi = cwd ? gitInfo(cwd) : null;
  const excludePrivate = (file) => gitExclude(gi, file);
  const writeAtomic = (dest, content) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.' + MARK + '.tmp';
    try {
      fs.writeFileSync(tmp, content);
      fs.renameSync(tmp, dest);   // a crash mid-write must not leave a half-written hooks.json behind
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
  };
  // One output: write only when changed, never over a file we did not mark. The
  // manifest listing a dest is NOT proof it is still ours: the user may have
  // replaced a generated file with their own since, and that hand-written file
  // is exactly the one the promise protects (self-review 2026-12-11, measured:
  // it was overwritten).
  const emit = (dest, content, from, scope, tag) => {
    const fp = crypto.createHash('sha1').update(content).digest('hex');
    // Which provider an output belongs to ('shared' = both read it), so a
    // provider-scoped sync neither sweeps nor forgets the other's outputs.
    planned[dest] = { fp, scope: scope || 'home', from, provider: tag || 'shared', ...(scope === 'project' && cwd ? { cwd } : {}) };
    try {
      let existing = null;
      try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) {}
      // A file the AI already integrated (2026-12-12): while neither side has
      // changed since, it is simply current - rewriting it from the converted
      // side alone would drop the hand-written half back out. Either side
      // changing (the user edits the merged file, or the Claude source moves)
      // is a fresh conflict for the next switch to integrate.
      const rec = merges[dest];
      if (existing !== null && holdsHand(rec) && MERGEABLE.has(path.basename(dest))) {
        if (rec.status === 'merged' && sha1(existing) === rec.mergedFp && fp === rec.plannedFp) { report.unchanged.push(dest); return; }
        report.conflicts.push({ dest, from, kind: mergeKind(dest), existing, planned: content, handFp: sha1(existing), plannedFp: fp });
        delete planned[dest];
        kept.add(dest);
        return;
      }
      if (existing !== null && !ours(dest, existing)) {
        if (MERGEABLE.has(path.basename(dest))) {
          // Not skipped for good (2026-12-12): reported as a conflict, and the
          // switch-time integration (integrateConflicts) has the AI merge it.
          report.conflicts.push({ dest, from, kind: mergeKind(dest), existing, planned: content, handFp: sha1(existing), plannedFp: fp });
        } else {
          report.skipped.push(dest + '：已存在且不是同步產物（手寫檔不覆寫），跳過');
        }
        delete planned[dest];
        kept.add(dest);
        return;
      }
      if (existing !== null && crypto.createHash('sha1').update(existing).digest('hex') === fp) {
        report.unchanged.push(dest);
        if (scope === 'project' && cwd) excludePrivate(dest);
        return;
      }
      writeAtomic(dest, content);
      report.synced.push(dest);
      // Generated project outputs are git-excluded by default (phase 2):
      // they are copies of the Claude originals, and a sync must not dirty
      // the user's git status or risk committing private-derived content.
      // Hand-written and AI-integrated files never reach here (kept above),
      // so nothing of the user's own is hidden. Force-add to share.
      if (scope === 'project' && cwd) excludePrivate(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  };
  const plannedDirs = {};   // project skill folders (whole-dir copies)
  // Gemini hooks merged into a settings.json (personal or project): only our
  // shim entries are replaced; a bad file is left alone and reported.
  const emitGeminiHooks = (dest, hooksObj, scope) => {
    planned[dest] = { fp: sha1(JSON.stringify(hooksObj)), scope, from: 'claude hooks', provider: 'gemini', ...(scope === 'project' ? { cwd } : {}) };
    let existing = null;
    try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) {}
    let obj = {};
    if (existing !== null) { try { obj = JSON.parse(existing); } catch (e) { obj = null; } }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)
      || (obj.hooks !== undefined && (!obj.hooks || typeof obj.hooks !== 'object' || Array.isArray(obj.hooks)))) {
      report.skipped.push(dest + '：Gemini 的 settings.json 讀不懂，轉過去的 hooks 沒有寫進去，原檔不動');
      delete planned[dest]; kept.add(dest);
      return;
    }
    const merged = stripGeminiOurs(obj.hooks || {});
    for (const [event, groups] of Object.entries(hooksObj)) merged[event] = (merged[event] || []).concat(groups);
    if (stable(merged) === stable(obj.hooks || {})) { report.unchanged.push(dest); return false; }
    try {
      const next = Object.assign({}, obj);
      if (Object.keys(merged).length) next.hooks = merged; else delete next.hooks;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (existing !== null && !fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
      const tmp = dest + '.' + MARK + '.tmp';
      try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n'); fs.renameSync(tmp, dest); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      report.synced.push(dest);
      return true;
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return false; }
  };
  const stripGeminiHooksFile = (dest) => {
    let existing = null;
    try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) { return; }
    let obj = null; try { obj = JSON.parse(existing); } catch (e) {}
    if (!obj || typeof obj !== 'object' || !obj.hooks) {
      if (existing !== null && !obj) report.skipped.push(dest + '：Gemini 的 settings.json 讀不懂，轉過去的 hooks 停不掉，原檔不動');
      return;
    }
    const stripped = stripGeminiOurs(obj.hooks);
    if (stable(stripped) === stable(obj.hooks)) return;
    try {
      const next = Object.assign({}, obj);
      if (Object.keys(stripped).length) next.hooks = stripped; else delete next.hooks;
      if (!fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
      const tmp = dest + '.' + MARK + '.tmp';
      try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n'); fs.renameSync(tmp, dest); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      report.removed.push(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  };
  try {
    // agents
    for (const s of claimNames(mdSources(homeDir, 'agents', report), report, 'agent')) {
      let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
      const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'agents', s.outName + '.agent.md'), toCopilotAgent(src, text, report), s.file, 'home', 'copilot');
      if (wantCodex) emit(path.join(homeDir, '.codex', 'agents', s.outName + '.toml'), toCodexAgent(src, text, report), s.file, 'home', 'codex');
      if (wantGemini) emit(path.join(homeDir, '.gemini', 'agents', s.outName + '.md'), toGeminiAgent(src, text, report), s.file, 'home', 'gemini');
    }
    // commands
    for (const s of claimNames(mdSources(homeDir, 'commands', report), report, 'command')) {
      let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
      const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
      // A different mark file than the skills sync's, so that sync never
      // removes a command-skill it does not know about (2026-12-11).
      const skillDir = path.join(homeDir, '.agents', 'skills', s.outName);
      emit(path.join(skillDir, 'SKILL.md'), toCodexCommandSkill(src, text, report), s.file);
      if (planned[path.join(skillDir, 'SKILL.md')]) {
        // Written only when it changes: syncing runs before every turn, and a mark
        // rewritten each time is churn the fingerprint rule exists to avoid.
        try {
          const markFile = path.join(skillDir, '.' + MARK + '.json');
          let mark = null; try { mark = JSON.parse(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
          if (!mark || mark.from !== s.file) fs.writeFileSync(markFile, JSON.stringify({ from: s.file, at: new Date().toISOString() }) + '\n');
        } catch (e) {}
      }
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'prompts', s.outName + '.prompt.md'), toCopilotPrompt(src, text, report), s.file, 'home', 'copilot');
      if (wantGemini) emit(path.join(homeDir, '.gemini', 'commands', s.outName + '.toml'), toGeminiCommand(src, text, report), s.file, 'home', 'gemini');
    }
    // hooks + shim
    // The shim is emitted even with hooks off: a hand-written or integrated
    // hooks file may still point at it, and removing it would break that
    // file. What switches off is the generated hook config - not emitting it
    // lets the orphan sweep below remove the generated copy, which is what
    // "off" has to mean, while hand-written/merged files stay (2026-12-12).
    emit(shimFile, SHIM_SOURCE, 'lib/portability.js');
    // The transcript translator beside it (phase 3): the shim requires it
    // to rewrite transcript_path; emitted even with hooks off, like the shim.
    if (TRANSCRIPT_SOURCE) emit(transcriptFile, TRANSCRIPT_SOURCE, 'lib/transcript.js');
    else report.degraded.push('transcript 翻譯模組讀不到，讀 transcript 的 hook 會拿到該家原格式');
    if (hooksOn) {
      const hooks = convertHooks(homeDir, shimFile, report, provider);
      if (wantCodex) emit(path.join(homeDir, '.codex', 'hooks.json'),
        JSON.stringify({ description: MARK + ': generated from Claude hooks - edit the Claude originals, not this file', hooks: hooks.codex }, null, 2) + '\n', 'claude hooks', 'home', 'codex');
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'hooks', MARK + '.json'),
        JSON.stringify({ version: 1, hooks: hooks.copilot }, null, 2) + '\n', 'claude hooks', 'home', 'copilot');
      if (wantGemini) {
        const wroteGeminiHooks = emitGeminiHooks(geminiSettings(homeDir), hooks.gemini, 'home');
        if (wroteGeminiHooks && Object.keys(hooks.gemini).length) report.degraded.push('Gemini hooks 已寫進 ~/.gemini/settings.json（只動看板轉過去的那幾條，你自己的設定和 hooks 不動；第一次改之前原檔會備份成 settings.json.bak，已有那個檔就不覆蓋）。格式照 Gemini 文件，還沒在真 Gemini CLI 上驗證過');
      }
    } else if (wantGemini) {
      stripGeminiHooksFile(geminiSettings(homeDir));
    }
    // ---- project assets (phase 2, 2026-12-19): project scope stays project
    // scope. Agents/commands/skills/hooks from .claude/ and project-scope
    // plugins, to each provider's project destination; only the target
    // provider's files are written, hand-written ones follow the personal
    // rules, and a vanished source's marked copy is swept below.
    if (cwd) {
      for (const s of claimNames(projectMdSources(homeDir, cwd, 'agents', report), report, '專案 agent')) {
        let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
        const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
        if (wantCopilot) emit(path.join(cwd, '.github', 'agents', s.outName + '.agent.md'), toCopilotAgent(src, text, report), s.file, 'project', 'copilot');
        if (wantCodex) emit(path.join(cwd, '.codex', 'agents', s.outName + '.toml'), toCodexAgent(src, text, report), s.file, 'project', 'codex');
        if (wantGemini) emit(path.join(cwd, '.gemini', 'agents', s.outName + '.md'), toGeminiAgent(src, text, report), s.file, 'project', 'gemini');
      }
      const projSkills = projectSkillSources(homeDir, cwd);
      const projSkillNames = new Set(projSkills.map((x) => x.name));
      for (const s of claimNames(projectMdSources(homeDir, cwd, 'commands', report), report, '專案 command')) {
        let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
        const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
        if (wantCodex) {
          if (projSkillNames.has(s.outName)) {
            report.skipped.push('專案 command ' + s.outName + ' → Codex：專案 skill 已占用 .agents/skills/' + s.outName + '，command 版跳過（Copilot/Gemini 的 prompt/command 照轉）');
          } else {
            const skillDir = path.join(cwd, '.agents', 'skills', s.outName);
            emit(path.join(skillDir, 'SKILL.md'), toCodexCommandSkill(src, text, report), s.file, 'project', 'codex');
            if (planned[path.join(skillDir, 'SKILL.md')]) {
              try {
                const markFile = path.join(skillDir, SKILL_MARK);
                let mark = null; try { mark = JSON.parse(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
                if (!mark || mark.from !== s.file) fs.writeFileSync(markFile, JSON.stringify({ from: s.file, at: new Date().toISOString() }) + '\n');
              } catch (e) {}
            }
          }
        }
        if (wantCopilot) emit(path.join(cwd, '.github', 'prompts', s.outName + '.prompt.md'), toCopilotPrompt(src, text, report), s.file, 'project', 'copilot');
        if (wantGemini) emit(path.join(cwd, '.gemini', 'commands', s.outName + '.toml'), toGeminiCommand(src, text, report), s.file, 'project', 'gemini');
      }
      // project skills to all three (Copilot also reads .claude/skills
      // natively, but the explicit copy is the one the board can keep in
      // sync and sweep; a hand-written folder at the destination is kept)
      const skillDests = [
        ...(wantCodex ? [['codex', path.join(cwd, '.agents', 'skills')]] : []),
        ...(wantCopilot ? [['copilot', path.join(cwd, '.github', 'skills')]] : []),
        ...(wantGemini ? [['gemini', path.join(cwd, '.gemini', 'skills')]] : []),
      ];
      const seenSkill = new Set();
      for (const sk of projSkills) {
        if (seenSkill.has(sk.name)) { report.skipped.push('專案 skill ' + sk.name + '（' + (sk.plugin || '專案') + '）：同名 skill 已先到，這份跳過'); continue; }
        seenSkill.add(sk.name);
        const { fields } = parseFrontmatter((() => { try { return fs.readFileSync(path.join(sk.dir, 'SKILL.md'), 'utf8'); } catch (e) { return ''; } })());
        if (fields['disable-model-invocation'] !== undefined) report.degraded.push('專案 skill ' + sk.name + '：disable-model-invocation 限制不帶過去，對面可能自動觸發');
        if (fields['allowed-tools'] !== undefined) report.degraded.push('專案 skill ' + sk.name + '：allowed-tools 限制不帶過去，工具範圍變寬');
        for (const [tag, base] of skillDests) {
          const dst = path.join(base, sk.name);
          plannedDirs[dst] = { provider: tag, cwd, from: sk.dir };
          try {
            const markFile = path.join(dst, SKILL_MARK);
            let mark = null; try { mark = JSON.parse(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
            if (fs.existsSync(dst) && !mark) { report.skipped.push(dst + '：已存在且不是同步產物（手寫 skill 不覆寫），跳過'); delete plannedDirs[dst]; kept.add(dst); continue; }
            if (mark && mark.from !== sk.dir) { report.skipped.push(dst + '：是另一份 skill 的同步產物（' + mark.from + '），不覆寫，跳過'); delete plannedDirs[dst]; kept.add(dst); continue; }
            const fp = skillDirFingerprint(sk.dir, sk.plugin ? snapshotPlugin(homeDir, sk.plugin, sk.root, report) : sk.root);
            if (mark && mark.fingerprint === fp) { report.unchanged.push(dst); excludePrivate(dst); continue; }
            const tmpDir = dst + '.' + MARK + '.tmp';
            fs.rmSync(tmpDir, { recursive: true, force: true });
            copySkillDir(sk.dir, tmpDir, sk.plugin ? snapshotPlugin(homeDir, sk.plugin, sk.root, report) : sk.root);
            fs.writeFileSync(path.join(tmpDir, SKILL_MARK), JSON.stringify({ from: sk.dir, fingerprint: fp, at: new Date().toISOString() }) + '\n');
            if (mark) fs.rmSync(dst, { recursive: true, force: true });
            fs.mkdirSync(base, { recursive: true });
            fs.renameSync(tmpDir, dst);
            report.synced.push(dst);
            excludePrivate(dst);
          } catch (e) { report.errors.push(dst + '：' + String((e && e.message) || e).slice(0, 120)); }
        }
      }
      // project hooks (settings.json + settings.local.json + project
      // plugins). Local hooks are private: a destination carrying them is
      // git-excluded, never committable.
      let localHooks = false;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf8'));
        localHooks = !!(j && j.hooks && Object.keys(j.hooks).length);
      } catch (e) {}
      if (hooksOn) {
        const hooks = convertHooks(homeDir, shimFile, report, provider, { cwd, scope: 'project' });
        if (wantCodex) {
          const dest = path.join(cwd, '.codex', 'hooks.json');
          emit(dest, JSON.stringify({ description: MARK + ': generated from project Claude hooks - edit the Claude originals, not this file', hooks: hooks.codex }, null, 2) + '\n', 'project claude hooks', 'project', 'codex');
          if (localHooks) excludePrivate(dest);
        }
        if (wantCopilot) {
          const dest = path.join(cwd, '.github', 'hooks', MARK + '.json');
          emit(dest, JSON.stringify({ version: 1, hooks: hooks.copilot }, null, 2) + '\n', 'project claude hooks', 'project', 'copilot');
          if (localHooks) excludePrivate(dest);
        }
        if (wantGemini) {
          const dest = path.join(cwd, '.gemini', 'settings.json');
          emitGeminiHooks(dest, hooks.gemini, 'project');
          if (localHooks) excludePrivate(dest);
        }
      } else if (wantGemini) {
        stripGeminiHooksFile(path.join(cwd, '.gemini', 'settings.json'));
      }
    }
    // MCP servers (2026-12-18): after hooks, so Gemini's settings.json is
    // re-read with the hook entries already in it and neither write clobbers
    // the other. Independent of the hooks switch: MCP is not a hook.
    const sharedBefore = new Set(cwd ? [path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', 'settings.json'), path.join(cwd, '.gemini', '.env')].filter((f) => fs.existsSync(f)) : []);
    const mcpOwnership = syncMcp(homeDir, cwd, { codex: wantCodex, copilot: wantCopilot, gemini: wantGemini }, report, prev.mcp || {}, planned);
    // Settings mapping (phase 2): after MCP, so Codex's config.toml is
    // re-read with the MCP tables in it and neither write clobbers the other.
    const settingsOwnership = syncSettings(homeDir, cwd, { codex: wantCodex, copilot: wantCopilot, gemini: wantGemini },
      report, prev.settings || {}, planned, excludePrivate, hooksOn);
    if (cwd) for (const f of [path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', 'settings.json'), path.join(cwd, '.gemini', '.env')]) {
      if (!sharedBefore.has(f) && fs.existsSync(f)) excludePrivate(f);
    }
    if (gi && report.synced.some((f) => path.resolve(f).startsWith(path.resolve(cwd) + path.sep))) {
      report.degraded.push('專案目的地裡看板產生的檔案已寫入 .git/info/exclude（git status 不會出現、不會被 commit；.gitignore 沒有被改，要分享給團隊用 git add -f）');
    }
    // CLAUDE.md mirrors: personal, then the project copy. @imports are
    // expanded (phase 2), the selected output style rides as a labelled
    // section, and CLAUDE.local.md is merged into the project mirror only
    // when that mirror cannot be committed (git-excluded); a tracked mirror
    // never receives it - the board injects it at send time instead.
    const personal = path.join(homeDir, '.claude', 'CLAUDE.md');
    try {
      const text = fs.readFileSync(personal, 'utf8');
      const body = expandImports(text, personal, homeDir, cwd, report) + styleSection(homeDir, cwd, 'personal', report);
      if (wantCodex) emit(path.join(homeDir, '.codex', 'AGENTS.md'), toAgentsMd(personal, body), personal, 'home', 'codex');
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'copilot-instructions.md'), toAgentsMd(personal, body), personal, 'home', 'copilot');
      if (wantGemini) emit(path.join(homeDir, '.gemini', 'GEMINI.md'), toAgentsMd(personal, body), personal, 'home', 'gemini');
    } catch (e) {}
    if (cwd) {
      const mirrors = [...(wantCodex || wantCopilot ? [['AGENTS.md', 'shared']] : []), ...(wantGemini ? [['GEMINI.md', 'gemini']] : [])];
      let srcFile = '', srcText = '';
      for (const cand of [path.join(cwd, 'CLAUDE.md'), path.join(cwd, '.claude', 'CLAUDE.md')]) {
        try { srcText = fs.readFileSync(cand, 'utf8'); srcFile = cand; break; } catch (e) {}
      }
      const localFile = path.join(cwd, 'CLAUDE.local.md');
      let localText = '';
      try { localText = fs.readFileSync(localFile, 'utf8'); } catch (e) {}
      const style = styleSection(homeDir, cwd, 'project', report);
      if (srcFile || localText) {
        const base = srcFile ? expandImports(srcText, srcFile, homeDir, cwd, report) : '';
        const localSection = localText
          ? '\n\n## 只有你（CLAUDE.local.md，來源 ' + localFile + '；不進 git）\n\n'
            + expandImports(localText, localFile, homeDir, cwd, report).trim() + '\n'
          : '';
        for (const [name, tag] of mirrors) {
          const dest = path.join(cwd, name);
          let content = base + style;
          if (localSection) {
            if (excludePrivate(dest)) {
              content += localSection;
              if (gi) report.degraded.push('CLAUDE.local.md 已併進 ' + dest + ' 並寫入 .git/info/exclude（不會被 commit；.gitignore 沒有被改）');
            } else {
              // Tracked mirror: private content stays out of it entirely.
              const providers = name === 'GEMINI.md' ? ['gemini'] : ['codex', 'copilot'].filter((x) => x === 'codex' ? wantCodex : wantCopilot);
              for (const prov of providers) {
                const inj = localInjectionFile(homeDir, cwd, prov);
                try {
                  fs.mkdirSync(path.dirname(inj), { recursive: true });
                  const tmp = inj + '.' + MARK + '.tmp';
                  fs.writeFileSync(tmp, localSection, { mode: 0o600 });
                  fs.renameSync(tmp, inj);
                  try { fs.chmodSync(inj, 0o600); } catch (e) {}
                } catch (e) { report.errors.push(inj + '：' + String((e && e.message) || e).slice(0, 120)); }
              }
              report.degraded.push(dest + ' 已被 git 追蹤，CLAUDE.local.md 的內容不寫進去（會被 commit）；看板開對話送出第一則訊息時注入');
            }
          }
          if (!localSection) {
            for (const prov of ['codex', 'copilot', 'gemini']) {
              try { fs.rmSync(localInjectionFile(homeDir, cwd, prov), { force: true }); } catch (e) {}
            }
          }
          emit(dest, toAgentsMd(srcFile || localFile, content), srcFile || localFile, 'project', tag);
        }
      } else {
        // Source gone: this folder's marked mirror is stale instructions.
        // Only the recorded mirror for THIS folder, still marked, never a
        // merged or hand-written file. Another folder's is not ours to delete.
        for (const [name] of mirrors) {
          const dest = path.join(cwd, name);
          if ((prev.outputs || {})[dest] && !holdsHand(merges[dest])) {
            try {
              const existing = fs.readFileSync(dest, 'utf8');
              if (ours(dest, existing)) { fs.rmSync(dest, { force: true }); report.removed.push(dest); }
              else kept.add(dest);
            } catch (e) {}
          }
        }
        for (const prov of ['codex', 'copilot', 'gemini']) {
          try { fs.rmSync(localInjectionFile(homeDir, cwd, prov), { force: true }); } catch (e) {}
        }
      }
      // One level down: a subfolder's CLAUDE.md mirrors beside it, where the
      // providers look when working in that subfolder (phase 2).
      let subs = []; try { subs = fs.readdirSync(cwd).sort(); } catch (e) {}
      for (const n of subs) {
        if (n.startsWith('.') || n === 'node_modules') continue;
        const sub = path.join(cwd, n);
        const cand = path.join(sub, 'CLAUDE.md');
        let text = null;
        try { if (fs.lstatSync(sub).isDirectory()) text = fs.readFileSync(cand, 'utf8'); } catch (e) {}
        if (text === null) continue;
        const body = expandImports(text, cand, homeDir, cwd, report);
        if (wantCodex || wantCopilot) emit(path.join(sub, 'AGENTS.md'), toAgentsMd(cand, body), cand, 'project', 'shared');
        if (wantGemini) emit(path.join(sub, 'GEMINI.md'), toAgentsMd(cand, body), cand, 'project', 'gemini');
      }
    }
    // Outputs whose source vanished: remove our marked copy. Project-scope
    // outputs are exempt - another folder's AGENTS.md is not this sync's to
    // delete just because this conversation sits elsewhere. A hand-written file
    // at a dest we once generated is kept (kept, above), and only a file that
    // still carries our mark is removed: "ends in .json" deleted a hand-written
    // JSON the manifest happened to name (self-review 2026-12-11, measured).
    // Dests outside the home folder are never swept, whatever the manifest says.
    const homeResolved = path.resolve(homeDir);
    // Manifest entries a provider-scoped sync must carry over untouched: the
    // other provider's outputs, and other folders' project mirrors. Dropping
    // them would make the next sync for that provider/folder treat its own
    // generated files as orphans it no longer recognises (2026-12-12).
    // Entries from before outputs were tagged are recognised by their folder.
    const tagOf = (dest, info) => (info && info.provider)
      || (/[\\/]\.codex[\\/]/.test(dest) ? 'codex' : /[\\/]\.copilot[\\/]/.test(dest) ? 'copilot' : /[\\/]\.gemini[\\/]/.test(dest) ? 'gemini' : 'shared');
    const retained = {};
    for (const [dest, info] of Object.entries(prev.outputs || {})) {
      if (planned[dest]) continue;
      const tag = tagOf(dest, info);
      if (provider && tag !== provider && tag !== 'shared') { retained[dest] = info; continue; }
      // Shared outputs are Codex/Copilot's (AGENTS.md): a Gemini sync neither
      // produces nor sweeps them.
      if (provider === 'gemini' && tag === 'shared') { retained[dest] = info; continue; }
      const mineProject = info && info.scope === 'project' && cwd
        && (info.cwd ? path.resolve(info.cwd) === path.resolve(cwd)
          : ['AGENTS.md', 'GEMINI.md'].some((n) => path.resolve(dest) === path.resolve(path.join(cwd, n))));
      if (info && info.scope === 'project' && !mineProject) retained[dest] = info;
      else if (kept.has(dest)) retained[dest] = info;
      else if (holdsHand(merges[dest])) retained[dest] = info;
    }
    for (const [dest, info] of Object.entries(prev.outputs || {})) {
      if (planned[dest] || kept.has(dest)) continue;
      // Project outputs of THIS folder are swept when their source vanishes;
      // another folder's never are.
      if (info && info.scope === 'project' && !(cwd && info.cwd && path.resolve(info.cwd) === path.resolve(cwd))) continue;
      if (provider && tagOf(dest, info) !== provider && tagOf(dest, info) !== 'shared') continue;   // the other provider's: not this sync's to sweep
      if (provider === 'gemini' && tagOf(dest, info) === 'shared') continue;
      // A merged file carries the user's hand-written half (2026-12-12): the
      // Claude source vanishing must not sweep it away like a plain output.
      if (holdsHand(merges[dest])) continue;
      // Gemini's settings.json is a shared settings file, never swept whole
      // (2026-12-18): our hook entries are stripped by the hooks-off path and
      // removeGeneratedHooks, the file itself is the user's.
      if (path.resolve(dest) === path.resolve(geminiSettings(homeDir))) continue;
      // Shared MCP config files likewise (2026-12-18): only the board's own
      // entries are removed, by syncMcp, never the file.
      if (prev.mcp && prev.mcp[dest]) continue;
      if (prev.settings && prev.settings[dest]) continue;   // shared config: only board entries removed, by syncSettings
      if (cwd && path.resolve(dest) === path.resolve(path.join(cwd, '.gemini', 'settings.json'))) continue;
      if (cwd && path.resolve(dest) === path.resolve(path.join(cwd, '.codex', 'config.toml'))) continue;
      const resolved = path.resolve(dest);
      const insideOf = (dir) => process.platform === 'win32'
        ? resolved.toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep)
        : resolved.startsWith(path.resolve(dir) + path.sep);
      const inside = insideOf(homeResolved) || (info && info.scope === 'project' && cwd && insideOf(cwd));
      if (!inside) continue;
      try {
        const existing = fs.readFileSync(dest, 'utf8');
        if (!ours(dest, existing)) continue;
        fs.rmSync(dest, { force: true });
        report.removed.push(dest);
        // A command-skill's folder and mark go with its SKILL.md, or an empty
        // skill folder lingers for the other provider to trip over.
        if (path.basename(dest) === 'SKILL.md') {
          const dir = path.dirname(dest);
          try { fs.rmSync(path.join(dir, '.' + MARK + '.json'), { force: true }); fs.rmdirSync(dir); } catch (e) {}
        }
      } catch (e) {}
    }
    // Project skill folders whose source vanished: marked copies only, this
    // folder and this provider only; other folders'/providers' are retained.
    const retainedDirs = {};
    for (const [dst, info] of Object.entries(prev.dirs || {})) {
      if (plannedDirs[dst]) continue;
      const mine = cwd && info.cwd && path.resolve(info.cwd) === path.resolve(cwd)
        && (!provider || info.provider === provider);
      if (!mine || kept.has(dst)) { retainedDirs[dst] = info; continue; }
      try {
        const mark = JSON.parse(fs.readFileSync(path.join(dst, SKILL_MARK), 'utf8'));
        if (mark && mark.from === info.from) { fs.rmSync(dst, { recursive: true, force: true }); report.removed.push(dst); }
        else retainedDirs[dst] = info;
      } catch (e) { /* already gone */ }
    }
    report.skipped = [...new Set(report.skipped)];     // one source converted for two providers reports once
    report.degraded = [...new Set(report.degraded)];
    report.proxy = [...new Set(report.proxy || [])];
    // The manifest is the record: what was written, what was skipped/degraded.
    writeAtomic(manifestFile, JSON.stringify({
      at: new Date().toISOString(), outputs: Object.assign({}, retained, planned),
      // Integration records ride along (2026-12-12): dropping them here would
      // make the next sync re-integrate (or overwrite) an already-merged file.
      // Re-read at write time: an integration may have recorded a merge while
      // this sync was running, and its record is newer than the one read above.
      merges: Object.assign({}, merges, readManifest(homeDir).merges || {}),
      conflicts: report.conflicts.map((c) => c.dest),
      // MCP ownership (which entries in shared config files are the board's,
      // by content hash) and the last run's converted/native list, so the
      // report is one place for all three providers (2026-12-18).
      mcp: mcpOwnership, mcpReport: report.mcp,
      settings: settingsOwnership, dirs: Object.assign({}, retainedDirs, plannedDirs),
      // Plugin scripts snapshots (phase 3): which copy each plugin root
      // resolved to. Previous records ride along while their folder is
      // still there (another provider's sync must not forget them).
      snapshots: Object.assign({},
        Object.fromEntries(Object.entries(prev.snapshots || {}).filter(([, v]) => v && v.dir && fs.existsSync(v.dir))),
        Object.fromEntries((report.snapshots || []).map((x) => [x.root, x]))),
      skipped: report.skipped, degraded: report.degraded, errors: report.errors,
    }, null, 2) + '\n');
  } catch (e) {
    report.errors.push('portability：' + String((e && e.message) || e).slice(0, 160));
  }
  delete report._snapshotMemo;
  return report;
}

// Switching converted hooks off (2026-12-12): remove every provider's
// generated hook config now, not at each provider's next sync - the switch
// says "already converted ones are disabled too", and a terminal Codex/Copilot
// opened before any board turn would still run them. Only the two hook
// configs, only while they still carry our mark, and never a hand-written or
// AI-integrated file (it holds the user's own half). The shim stays, as in a
// hooks-off sync: a kept file may still point at it. Nothing else is synced
// or written - turning hooks off must not create the other provider's setup.
// -> {removed: [dest], kept: [dest], errors: [why]}
function removeGeneratedHooks(homeDir = os.homedir()) {
  migrateState(homeDir);
  const out = { removed: [], kept: [], errors: [] };
  const man = readManifest(homeDir), merges = man.merges || {};
  let dirty = false;
  // Personal configs, plus every project hooks file the manifest records
  // (phase 2): switching off must not leave project hooks running either.
  const projectHookFiles = Object.entries(man.outputs || {})
    .filter(([dest, info]) => info && info.scope === 'project'
      && (path.basename(dest) === 'hooks.json' || path.basename(dest) === MARK + '.json'))
    .map(([dest]) => dest);
  for (const dest of [path.join(homeDir, '.codex', 'hooks.json'),
                      path.join(homeDir, '.copilot', 'hooks', MARK + '.json')].concat(projectHookFiles)) {
    let existing = null;
    try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) { continue; }
    if (holdsHand(merges[dest]) || !isOurs(dest, existing)) { out.kept.push(dest); continue; }
    try {
      fs.rmSync(dest, { force: true });
      out.removed.push(dest);
      if (man.outputs && dest in man.outputs) { delete man.outputs[dest]; dirty = true; }
    } catch (e) { out.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  }
  // Gemini's share lives inside its settings.json: our entries come out, the
  // rest of the file (the user's settings and hooks) stays (2026-12-18).
  {
    const dest = geminiSettings(homeDir), cur = readGeminiSettings(homeDir);
    if (cur.state === 'bad') out.kept.push(dest);
    else if (cur.state === 'ok' && cur.obj.hooks) {
      const stripped = stripGeminiOurs(cur.obj.hooks);
      if (stable(stripped) !== stable(cur.obj.hooks)) {
        try {
          const next = Object.assign({}, cur.obj);
          if (Object.keys(stripped).length) next.hooks = stripped; else delete next.hooks;
          writeGeminiSettings(homeDir, next, true);
          out.removed.push(dest);
          if (man.outputs && dest in man.outputs) { delete man.outputs[dest]; dirty = true; }
        } catch (e) { out.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
      }
    }
  }
  for (const [dest, info] of Object.entries(man.outputs || {})) {
    if (!info || info.scope !== 'project' || path.basename(dest) !== 'settings.json' || !/[\\/]\.gemini[\\/]/.test(dest)) continue;
    let existing = null;
    try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) { continue; }
    let obj = null; try { obj = JSON.parse(existing); } catch (e) {}
    if (!obj || !obj.hooks) { if (!obj) out.kept.push(dest); continue; }
    const stripped = stripGeminiOurs(obj.hooks);
    if (stable(stripped) === stable(obj.hooks)) continue;
    try {
      const next = Object.assign({}, obj);
      if (Object.keys(stripped).length) next.hooks = stripped; else delete next.hooks;
      if (!fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
      const tmp = dest + '.' + MARK + '.tmp';
      try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n'); fs.renameSync(tmp, dest); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      out.removed.push(dest);
    } catch (e) { out.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  }
  if (dirty) {
    const { manifestFile } = statePaths(homeDir);
    try {
      const tmp = manifestFile + '.' + MARK + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(man, null, 2) + '\n');
      fs.renameSync(tmp, manifestFile);
    } catch (e) { out.errors.push(manifestFile + '：' + String((e && e.message) || e).slice(0, 120)); }
  }
  return out;
}

// Skills plus the portability conversion, one merged report (2026-12-12:
// this merging lived as a closure in lib/chat.js, where the provider it was
// for could not reach the conversion - so every sync wrote both providers).
// Each half on its own: one throwing must not skip the other, and the failure
// is reported in the merged report, not swallowed by the caller. The skills
// sync itself stays in lib/codex.js (all three read ~/.agents/skills);
// o.skills substitutes it in tests.
function syncAll(homeDir = os.homedir(), cwd = '', o = {}) {
  const half = (fn) => {
    try { return fn() || {}; }
    catch (e) { return { errors: [String((e && e.message) || e).slice(0, 120)] }; }
  };
  const a = half(() => (o.skills || require('./codex').syncSkills)(homeDir));
  const b = half(() => syncPortability(homeDir, cwd || '', { provider: o.provider, hooks: o.hooks }));
  const cat = (k) => (a[k] || []).concat(b[k] || []);
  return { synced: cat('synced'), unchanged: cat('unchanged'), removed: cat('removed'),
    skipped: cat('skipped'), degraded: cat('degraded'), proxy: cat('proxy'), errors: cat('errors'),
    conflicts: cat('conflicts'),
    snapshots: [...new Map(cat('snapshots').map((x) => [x.dir, x])).values()],
    provider: b.provider || o.provider || '', hooksOff: !!b.hooksOff,
    mcp: b.mcp || { converted: [], native: [] } };
}

module.exports = {
  syncPortability, syncAll, removeGeneratedHooks, integrateConflicts, mergePrompt, extractMerged, validateMerged, statePaths,
  parseFrontmatter, toCopilotAgent, toCodexAgent, toGeminiAgent,
  toCodexCommandSkill, toCopilotPrompt, toGeminiCommand, toAgentsMd, convertHooks, HOOK_EVENTS, SHIM_SOURCE, MARK, convertMcp, syncMcp,
  hookSources, TOOL_MAP, CLAUDE_TOOLS, normalizeToolName, parseToolList, toolSpecMatches, agentRestrictions, resolveRoot,
  expandImports, envFor, localInjection, mapModel, MODEL_MAP, projectPluginRoots, projectMdSources, projectSkillSources,
  settingsSources, permissionGuard, gitInfo, gitExclude, gitTracked, styleSection,
  snapshotPlugin, snapshotInfo, pluginSnapshotInfo, effectiveRoot, readsTranscript, SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_FILES,
};
