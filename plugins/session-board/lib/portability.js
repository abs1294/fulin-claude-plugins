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
// Memory (2026-12-19, lib/memory.js): auto memory, .claude/rules and
// agent-memory ride in the mirrors / agent bodies (budgeted, private parts
// git-excluded or board-injected, paths:-conditioned rules become always-on
// and are said); what Codex/Gemini learned harvests back into Claude auto
// memory once per change, hand edits protected; Copilot Memory is cloud-only
// and cannot come back - a physical limit on its ledger row.
// Phase 4 (2026-12-19, the last phase): prompt/agent/http hook handlers cross
// through the shim (lib/hookhandlers.js - the target CLI judges headless for
// prompt/agent, costing its tokens and switchable off; http is POSTed by the
// shim itself, headers interpolated only for allowedEnvVars, redirects never
// followed, metadata endpoints refused, secrets never in a report). Nested
// agents/commands/skills flatten with a folder- prefix and a name collision
// renames instead of skipping, the mapping said in the report and ledger.
// Claude model tiers map through MODEL_MAP below (user-editable in settings,
// capability never claimed equivalent; an unknown or cleared mapping pins
// nothing and says so). MCP ws (all three), Codex SSE, and headersHelper
// where the provider cannot run it cross through a stdio bridge proxy
// (lib/mcpproxy.js, spec file 0600 in the state folder); plugin-declared
// and local-scope MCP cross too, the local ones only into git-excluded
// destinations. What is left red in the ledger is a physical limit with its
// reason on the row: Gemini SubagentStart/Stop and PermissionRequest, OAuth
// re-login, statusLine, disable-model-invocation outside Codex, model
// equivalence, and settings keys with no counterpart.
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
const HookHandlers = require('./hookhandlers');   // prompt/agent/http handlers (phase 4)
const Memory = require('./memory');   // Claude memory/rules/agent-memory conversion + round trip (2026-12-19)
const Shell = require('./shell');   // hookShellPlan, carried into the hook shim (2026-12-20)
const CmdWords = require('./cmdwords');   // a command line -> the commands it runs (deny/allow scopes), carried into the shim too
const PluginParts = require('./pluginparts');   // LSP/monitors/workflows/bin/themes/channels/userConfig (2026-12-19)

const MARK = 'session-board-portability';
// Windows editors (Notepad, PowerShell 5.1) write UTF-8 with a BOM;
// JSON.parse and the frontmatter regex both choke on it, which used to
// make a perfectly good settings.json read as 'bad' and silently stop
// conversion. Strip it at every parse in this module.
const stripBom = (t) => String(t == null ? '' : t).replace(/^\uFEFF/, '');
const parseJson = (t) => JSON.parse(stripBom(t));
// Path identity the way the filesystem sees it: realpath when it exists
// (junctions/symlinks/8.3 names), case-folded where the FS is
// case-insensitive. String equality said C:\\Users\\Me and c:\\users\\me
// (or a junction to home) were different folders, so home-as-project ran
// both layers and they deleted each other's entries.
const normPathKey = (x) => {
  let v = path.resolve(String(x || ''));
  try { v = fs.realpathSync(v); } catch (e) {}
  v = v.replace(/[\\/]+$/, '');
  return (process.platform === 'win32' || process.platform === 'darwin') ? v.toLowerCase() : v;
};
const samePath = (a, b) => !!a && !!b && normPathKey(a) === normPathKey(b);
const cwdKey = (cwd) => crypto.createHash('sha1').update(normPathKey(cwd || '')).digest('hex').slice(0, 12);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

// ---- frontmatter (the YAML subset agent/command files actually use) ----
// Scalars (plain, quoted, block > and |), inline lists, and dash lists. Why
// not a YAML library: the board has no dependencies, and these files use only
// name/description/model/skills/tools/argument-hint (2026-12-11 inventory).
function parseFrontmatter(text) {
  text = stripBom(text);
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
      const items = []; let cur = '', depth = 0;
      for (const ch of rest.slice(1, -1)) {
        if (ch === '(') depth++;
        if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) { items.push(cur); cur = ''; continue; }
        cur += ch;
      }
      items.push(cur);
      fields[key] = items.map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else {
      fields[key] = rest.replace(/^["']|["']$/g, '');
    }
  }
  return { fields, body: String(text).slice(m[0].length) };
}
const yamlStr = (v) => JSON.stringify(String(v == null ? '' : v));   // a JSON string is a valid YAML double-quoted scalar
const resolveRoot = (text, root) => String(text || '')
  .split('${CLAUDE_PLUGIN_ROOT}').join(root).split('$CLAUDE_PLUGIN_ROOT').join(root);
// The same, for a command line a shell will parse (2026-12-20 review): a hook's command, a monitor, a headersHelper.
// The rule: every place a folder of ours is put into text a shell reads goes through here, never resolveRoot.
//  - On Windows the folder goes in with forward slashes (C:/Users/x/...): the hook now runs under Git Bash as in
//    Claude Code, and bash takes the backslashes of an unquoted C:\Users\x as escapes and drops them (node
//    ${CLAUDE_PLUGIN_ROOT}/hooks/x.js ran C:Usersx...hooks/x.js - "Cannot find module", nothing else said).
//    node, Git Bash, cmd.exe and PowerShell all take C:/x/y.
//  - Written where no quotes are, a folder holding a space or another character a shell splits on is put in double
//    quotes (understood by bash, cmd.exe and PowerShell alike); inside "..." it goes in with bash's escapes for
//    " $ ` and backslash; inside '...' as it is (a ' in it closed and reopened).
// vars: {NAME: value} - ${NAME} and $NAME are replaced; a value of null/undefined leaves that name alone.
// Values that do not go through a shell (MCP/LSP command and args, spawned as an array; env values; skill and
// prompt text) keep resolveRoot.
function shellResolve(text, vars, platform) {
  const s = String(text || '');
  const win = (platform || process.platform) === 'win32';
  const names = Object.keys(vars || {}).filter((k) => vars[k] !== null && vars[k] !== undefined)
    .flatMap((k) => ['${' + k + '}', '$' + k]).sort((a, b) => b.length - a.length);
  if (!names.length) return s;
  const valueOf = (tok) => { const k = tok.replace(/^\$\{?|\}$/g, ''); const v = String(vars[k]); return win ? v.replace(/\\/g, '/') : v; };
  let out = '', q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const tok = names.find((t) => s.startsWith(t, i) && (t.endsWith('}') || !/[A-Za-z0-9_]/.test(s[i + t.length] || '')));
    if (tok && q !== "'") {
      const v = valueOf(tok);
      if (q === '"') out += v.replace(/["$`\\]/g, '\\$&');
      else if (/^[A-Za-z0-9_./:@%+=,~-]*$/.test(v)) out += v;
      else out += '"' + v.replace(/["$`\\]/g, '\\$&') + '"';
      i += tok.length - 1; continue;
    }
    if (tok && q === "'") { out += valueOf(tok).replace(/'/g, "'\\''"); i += tok.length - 1; continue; }
    if (q === "'") { if (c === "'") q = ''; out += c; continue; }
    if (c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; i++; continue; }
    if (q === '"') { if (c === '"') q = ''; out += c; continue; }
    if (c === "'" || c === '"') q = c;
    out += c;
  }
  return out;
}

// ---- sources ----
function pluginRoots(homeDir) {
  const out = [];
  try {
    const installed = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
    // A plugin switched off in the user's own settings does not run in Claude, so its
    // hooks must not start running in the other providers either; one installed only
    // for a single project is not the user's everywhere, and these destinations are
    // personal. One root per plugin (the user-scope install), or the same hook listed
    // under two versions would run twice (self-review 2026-12-11).
    let off = {};
    try { off = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8')).enabledPlugins || {}; } catch (e) {}
    for (const [id, list] of Object.entries(installed)) {
      if (off[id] === false) continue;
      const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.installPath);
      const pick = entries.find((x) => x.scope === 'user') || entries.find((x) => !x.scope);
      if (pick) out.push({ plugin: String(id).split('@')[0], id, root: pick.installPath });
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
    const installed = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
    const off = {};
    for (const f of [path.join(homeDir, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
      try { Object.assign(off, parseJson(fs.readFileSync(f, 'utf8')).enabledPlugins || {}); } catch (e) {}
    }
    const norm = normPathKey;
    for (const [id, list] of Object.entries(installed)) {
      if (off[id] === false) continue;
      const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.installPath
        && (x.scope === 'project' || x.scope === 'local') && x.projectPath && norm(x.projectPath) === norm(cwd));
      if (entries.length) out.push({ plugin: String(id).split('@')[0], id, root: entries[0].installPath });
    }
  } catch (e) {}
  return out;
}
// .md files of one kind: personal first (it wins a name), then each plugin's.
// Nested folders (Claude namespaces those as folder:name) flatten with a
// folder- prefix (phase 4, 2026-12-19); the mapping is reported by
// claimNames and recorded in the ledger, never a silent rename. Links are
// not followed (lstat, as skills sync).
function scanMd(dir, root, plugin, folders, out, depth) {
  if (depth > 6) return;
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names.sort()) {
    if (n.startsWith('.') || n === 'node_modules') continue;   // a namespace folder's .git is not agents
    const f = path.join(dir, n);
    let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (st.isDirectory()) { scanMd(f, root, plugin, folders.concat(n), out, depth + 1); continue; }
    if (!n.endsWith('.md') || !st.isFile()) continue;
    // A board product converted INTO Claude from another origin is not a
    // Claude source: scanning it would bounce it back to its origin.
    try {
      const head = fs.readFileSync(f, 'utf8').slice(0, 600);
      const m = /session-board-portability:\s*origin=(\w+)/.exec(head);
      if (m && m[1] !== 'claude') continue;
    } catch (e) { continue; }
    const name = n.slice(0, -3);
    out.push({ name, file: f, root, plugin, folders,
      invocation: (plugin ? plugin + ':' : '') + folders.concat(name).join(':') });
  }
}
function mdSources(homeDir, kind, report) {
  const out = [];
  scanMd(path.join(homeDir, '.claude', kind), path.join(homeDir, '.claude'), '', [], out, 0);
  for (const p of pluginRoots(homeDir)) scanMd(path.join(p.root, kind), p.root, p.plugin, [], out, 0);
  return out;
}
// Project .md sources: the project's own .claude/<kind> first (it wins a
// name), then project-scope plugins'.
function projectMdSources(homeDir, cwd, kind, report) {
  const out = [];
  scanMd(path.join(cwd, '.claude', kind), path.join(cwd, '.claude'), '', [], out, 0);
  for (const p of projectPluginRoots(homeDir, cwd)) scanMd(path.join(p.root, kind), p.root, p.plugin, [], out, 0);
  return out;
}
// A name the other providers accept: characters outside the set become '-',
// runs collapse, and an over-long name is truncated with a hash suffix so
// two long names that share a prefix still land apart.
const sanitizeName = (raw) => {
  let name = String(raw || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '').replace(/[-.]+$/, '');
  if (name.length > 80) name = name.slice(0, 71).replace(/[-.]+$/, '') + '-' + sha1ish(raw).slice(0, 8);
  return name;
};
const sha1ish = (v) => crypto.createHash('sha1').update(String(v)).digest('hex');
// Flat namespaces on the other side (phase 4): a nested source flattens to
// folder-name, a colliding plugin name gets its plugin prefixed (Claude
// namespaces them as plugin:name), a personal/project file keeps the bare
// name - and a name still taken after that is renamed with a -2/-3 suffix
// and reported, never skipped silently. `reserved` names (a skill folder a
// command-skill would land on) are treated as taken the same way.
// o.outside: names taken by the other scope (the personal ~/.agents/skills), held against plugin sources only
// (2026-12-22): in Claude a plugin's skill is namespaced (harness:review), so it never met a personal one of the same
// name; flattened for the other providers it did - Codex was handed harness's review and the codex plugin's review
// side by side. A plugin source taking such a name gets its plugin's prefix, as within one scope; a project's own
// skill has no namespace in Claude either, so it keeps its name.
function claimNames(sources, report, kind, reserved, o = {}) {
  const flatOf = (src) => sanitizeName((src.folders || []).concat(src.name).join('-'));
  const byFlat = new Map();
  for (const src of sources) { const f = flatOf(src).toLowerCase(); if (!byFlat.has(f)) byFlat.set(f, []); byFlat.get(f).push(src); }
  // Taken is judged case-insensitively: Windows/macOS destinations are, so
  // Review and review are one file there and must rename, not overwrite.
  // Windows device names (con, nul, com1…) cannot be a folder at all.
  const device = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;   // con.toml is a device name too
  const out = [], used = new Set([...(reserved || [])].map((x) => String(x).toLowerCase()));
  const outside = new Set([...(o.outside || [])].map((x) => String(x).toLowerCase()));
  for (const src of sources) {
    const flat = flatOf(src);
    const taken = (n) => used.has(n.toLowerCase()) || (!!src.plugin && outside.has(n.toLowerCase()));
    if (!flat) { report.skipped.push(kind + ' ' + (src.invocation || src.name) + '（' + (src.plugin || '個人') + '）：名稱整理後是空的，跳過'); continue; }
    let name = flat;
    if (byFlat.get(flat.toLowerCase()).length > 1 && src.plugin) name = sanitizeName(src.plugin + '-' + flat);
    if (taken(name) || device.test(name)) {
      const base = src.plugin && !name.toLowerCase().startsWith(String(src.plugin).toLowerCase() + '-') ? sanitizeName(src.plugin + '-' + flat) : name;
      name = base;
      for (let i = 2; taken(name) || device.test(name); i++) name = sanitizeName(base.slice(0, 76) + '-' + i);
    }
    used.add(name.toLowerCase());
    const renamed = name !== src.name;
    if (renamed && report) (report.mappings = report.mappings || []).push({ kind, from: src.invocation || src.name, to: name, plugin: src.plugin || '' });
    if (renamed && report) {
      report.degraded.push(kind + ' ' + (src.invocation || src.name) + '（' + (src.plugin || '個人') + '）轉過去叫「' + name + '」'
        + ((src.folders || []).length ? '（巢狀攤平：資料夾變前綴）' : '（同名衝突改名，兩份並存）'));
    }
    out.push(Object.assign({}, src, { outName: name, flatName: flat, renamed }));
  }
  return out;
}

// ---- model mapping (phase 4, 2026-12-19) ----
// A Claude model tier (opus/sonnet/haiku/fable, or a full claude-<tier>-*
// name) maps to a model on each provider. The defaults are a starting
// point the user confirms or edits in settings (the modelMap pref, passed
// in as overrides; an empty string there means "pin nothing"); capability
// and cost are NOT equivalent across providers, and the ledger says so on
// every mapped row. An unknown model name, 'inherit'/'default', or a
// cleared mapping pins nothing - guessing would silently change what runs.
const MODEL_TIERS = ['opus', 'sonnet', 'haiku', 'fable'];
const MODEL_MAP = {
  codex: { opus: 'gpt-6.3-astra', sonnet: 'gpt-6.3-astra', haiku: 'gpt-6.3-astra', fable: 'gpt-6.3-astra' },
  copilot: { opus: 'claude-opus-5.5', sonnet: 'claude-sonnet-4.6', haiku: 'claude-haiku-5.5', fable: 'claude-fable-5.1' },
  gemini: { opus: 'gemini-2.5-pro', sonnet: 'gemini-2.5-pro', haiku: 'gemini-2.5-flash', fable: 'gemini-2.5-pro' },
};
function modelTier(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n || n === 'inherit' || n === 'default') return '';
  if (MODEL_TIERS.includes(n)) return n;
  const m = /^claude-(opus|sonnet|haiku|fable)(?:[-.].*)?$/.exec(n);
  return m ? m[1] : null;   // null: a name we do not know, said not guessed
}
// -> the model to pin on that provider, or '' to pin nothing.
function mapModel(name, provider, overrides) {
  const tier = modelTier(name);
  if (!tier) return '';
  const user = overrides && overrides[provider];
  if (user && Object.prototype.hasOwnProperty.call(user, tier)) {
    const v = String(user[tier] || '').trim();
    return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/.test(v) ? v : '';
  }
  return (MODEL_MAP[provider] || {})[tier] || '';
}
// The report line for one model field, and the model to pin ('' = none).
function modelNote(kindLabel, name, provider, overrides, report) {
  const word = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' }[provider] || provider;
  const tier = modelTier(name);
  if (tier === '') return '';
  if (tier === null) {
    report.degraded.push(kindLabel + '：model「' + String(name) + '」不是認得的 Claude 型號（opus/sonnet/haiku/fable），不釘過去（用 ' + word + ' 的預設）');
    return '';
  }
  const mapped = mapModel(name, provider, overrides);
  if (!mapped) {
    report.degraded.push(kindLabel + '：model「' + String(name) + '」的對映在設定裡被清空，不釘過去（用 ' + word + ' 的預設）');
    return '';
  }
  report.degraded.push(kindLabel + '：model「' + String(name) + '」對映成 ' + word + ' 的 ' + mapped + '（能力與費用不等價，可在設定 →「帳號」的模型對映改）');
  return mapped;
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
function droppedAgentFields(fields, report, name, provider, o) {
  const mappedModel = fields.model ? modelNote('agent ' + name, fields.model, provider, o && o.modelMap, report) : '';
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
  return mappedModel;
}
function droppedCommandFields(fields, report, name, provider, o) {
  if (fields['allowed-tools']) report.degraded.push('command ' + name + '：allowed-tools 不帶過去（工具名無法對照）');
  // context:fork / agent: no forked-subagent command on the other side; the
  // instruction travels in the body (commandBodyNote) and the loss is said.
  if (fields.context) report.degraded.push('command ' + name + '：context「' + fields.context + '」沒有對應，轉過去在主對話跑（內文有提醒）');
  if (fields.agent) report.degraded.push('command ' + name + '：agent「' + fields.agent + '」沒有對應，轉過去在主對話跑（內文有提醒要先派那個 agent）');
  if (fields['disable-model-invocation'] !== undefined) {
    report.degraded.push('command ' + name + '：disable-model-invocation 不帶過去，對面可能自動觸發'
      + (provider === 'codex' ? '（Codex skill 的 allow_implicit_invocation 會關掉自動觸發）' : ''));
  }
  const known = ['name', 'description', 'argument-hint', 'allowed-tools', 'model', 'context', 'agent', 'disable-model-invocation'];
  const rest = Object.keys(fields).filter((k) => !known.includes(k));
  if (rest.length) report.degraded.push('command ' + name + '：frontmatter 欄位 ' + rest.join(', ') + ' 沒有對應，不帶過去');
  return fields.model ? modelNote('command ' + name, fields.model, provider, o && o.modelMap, report) : '';
}
function commandBodyNote(fields) {
  const notes = [];
  if (fields.context === 'fork') notes.push('原 Claude command 是 context: fork（在子代理裡跑）；這邊沒有對應，請先派一個子代理來做下面的事，不要在主對話直接做。');
  if (fields.agent) notes.push('原 Claude command 指定用 agent「' + fields.agent + '」跑；這邊沒有對應，請先派同名 agent 來做下面的事。');
  return notes.length ? '（' + notes.join('') + '）\n\n' : '';
}
function toCopilotAgent(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedAgentFields(fields, report, src.outName, 'copilot', o);
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(fields.description || src.outName)
    + (model ? '\nmodel: ' + yamlStr(model) : '') + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file -->\n\n'
    + agentBody(fields, body, src.root) + (src.memoryText || '') + '\n';
}
function toCodexAgent(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedAgentFields(fields, report, src.outName, 'codex', o);
  // JSON strings are valid TOML basic strings for the escapes JSON emits.
  return '# ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file\n'
    + 'name = ' + JSON.stringify(src.outName) + '\n'
    + 'description = ' + JSON.stringify(String(fields.description || src.outName)) + '\n'
    + (model ? 'model = ' + JSON.stringify(model) + '\n' : '')
    + 'developer_instructions = ' + JSON.stringify(agentBody(fields, body, src.root) + (src.memoryText || '')) + '\n';
}
function commandBody(body, root, argWord) {
  return resolveRoot(body, root).trim()
    .split('$ARGUMENTS').join(argWord)
    .replace(/\$([1-9])\b/g, (m, n) => argWord === '${input:arguments}' ? '${input:arg' + n + '}' : '<第 ' + n + ' 個參數>');
}
function toCodexCommandSkill(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedCommandFields(fields, report, src.outName, 'codex', o);
  if (model) report.degraded.push('command ' + src.outName + '：Codex 的 skill 沒有 model 欄位，對映的 ' + model + ' 釘不上去（用 Codex 的預設）');
  const desc = String(fields.description || src.outName) + (fields['argument-hint'] ? '（參數：' + fields['argument-hint'] + '）' : '');
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(desc) + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file -->\n\n'
    + '（這是原 Claude command /' + (src.invocation || src.name) + ' 轉成的 skill。使用者呼叫時給的參數就是下方「<使用者給的參數>」的位置。）\n\n'
    + commandBodyNote(fields) + commandBody(body, src.root, '<使用者給的參數>') + '\n';
}
function toCopilotPrompt(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedCommandFields(fields, report, src.outName, 'copilot', o);
  let fm = '---\ndescription: ' + yamlStr(fields.description || src.outName) + '\n';
  if (model) fm += 'model: ' + yamlStr(model) + '\n';
  if (fields['argument-hint']) fm += 'argument-hint: ' + yamlStr(fields['argument-hint']) + '\n';
  return fm + '---\n<!-- ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file -->\n\n'
    + commandBodyNote(fields) + commandBody(body, src.root, '${input:arguments}') + '\n';
}
function toGeminiAgent(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedAgentFields(fields, report, src.outName, 'gemini', o);
  return '---\nname: ' + yamlStr(src.outName) + '\ndescription: ' + yamlStr(fields.description || src.outName)
    + (model ? '\nmodel: ' + yamlStr(model) : '') + '\n---\n'
    + '<!-- ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file -->\n\n'
    + agentBody(fields, body, src.root) + (src.memoryText || '') + '\n';
}
function toGeminiCommand(src, text, report, o) {
  const { fields, body } = parseFrontmatter(text);
  const model = droppedCommandFields(fields, report, src.outName, 'gemini', o);
  if (model) report.degraded.push('command ' + src.outName + '：Gemini 的 command 沒有 model 欄位，對映的 ' + model + ' 釘不上去（用 Gemini 的預設）');
  if (/!`/.test(body)) report.degraded.push('command ' + src.outName + '：裡面的 !`指令` 是 Claude 的寫法，Gemini 的 command 不會先跑它，轉過去的只是那行字');
  // The mirror image (red-team 2026-12-19): !{...} and @{...} are Gemini's own
  // command syntax (run a shell command / inline a file when the command is
  // invoked), and a {{args}} already in the body takes the user's arguments
  // there too. In the Claude original all three are plain text, so carrying
  // them over silently would make the converted command do more than the
  // original - said, not rewritten (rewriting the user's words is its own lie).
  if (/!\{/.test(body) || /@\{/.test(body) || body.includes('{{args}}')) report.degraded.push('command ' + src.outName + '：裡面有 !{…}、@{…} 或 {{args}}，在 Claude 只是文字，到了 Gemini 的 command 會被當成跑指令／讀檔案／代入參數，呼叫這個 command 前先確認那是你想要的');
  const desc = String(fields.description || src.outName) + (fields['argument-hint'] ? '（參數：' + fields['argument-hint'] + '）' : '');
  // TOML basic strings take JSON's escapes; the mark rides in a comment line.
  return '# ' + MARK + ': generated from ' + src.file + ' - edit the ' + (PROVIDER_WORD[src.origin] || 'Claude') + ' original, not this file\n'
    + 'description = ' + JSON.stringify(desc) + '\n'
    + 'prompt = ' + JSON.stringify(commandBodyNote(fields) + commandBody(body, src.root, '{{args}}')) + '\n';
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
// A compound shell command is several commands: Bash(git *) must not bless
// `git status; rm -rf /` (allowlist) and Bash(rm *) must still catch
// `echo hi; rm -rf /` (denylist). lib/cmdwords.js takes the line apart into
// the commands it runs, each led by its program (2026-12-20: one rule for
// every spelling, not a list of known ones - see there).
const bashCommands = (cmd) => CmdWords.commandSegments(cmd);
// Claude's legacy scope spelling Bash(rm:*) means rm with any arguments.
const normalizeScope = (scope) => String(scope || '').replace(/:\*$/, ' *');
function segmentMatchesScope(scope0, seg) {
  const scope = normalizeScope(scope0);
  if (globRe(scope).test(seg)) return true;
  const prefix = scope.replace(/\*.*$/, '');
  // Prefix match only on a word boundary: Bash(rm) must not match rmdir,
  // and an allow scope must not bless a longer command name.
  return !!prefix && (seg === prefix.trim() || seg.startsWith(prefix.endsWith(' ') ? prefix : prefix + ' '));
}
// Deny-style match: any segment matching the scope is a hit. The shim's
// allowlist check additionally requires EVERY segment to match some spec.
function toolSpecMatches(spec, toolName, toolInput) {
  const m = /^([^(]+)(?:\((.*)\))?$/.exec(String(spec).trim());
  if (!m) return false;
  const base = m[1].trim();
  if (base !== '*' && !globRe(base).test(toolName)) return false;
  const scope = (m[2] || '').trim();
  if (!scope || scope === '*') return true;
  const cmd = toolInput && typeof toolInput === 'object' ? String(toolInput.command || '') : '';
  if (toolName === 'Bash' && cmd) return bashCommands(cmd).some((seg) => segmentMatchesScope(scope, seg));
  return false;   // a scope the guard cannot see does not match (allowlist: blocked; denylist: not blocked - said in the ledger)
}
// Deny-style wide match: a scoped spec whose scope the guard cannot see
// (Read(./.env), WebFetch(domain:x)) blocks the whole tool - the same
// conservative rule the global permissions guard already used. Agent
// disallowedTools used the narrow match, so Read(./.env) never blocked.
function toolSpecMatchesWide(spec, toolName, toolInput) {
  if (toolSpecMatches(spec, toolName, toolInput)) return true;
  const m = /^([^(]+)(?:\((.*)\))?$/.exec(String(spec).trim());
  if (!m) return false;
  const base = m[1].trim();
  if (base !== '*' && !globRe(base).test(toolName)) return false;
  const scope = (m[2] || '').trim();
  if (!scope || scope === '*') return true;
  const cmd = toolInput && typeof toolInput === 'object' ? String(toolInput.command || '') : '';
  return !(toolName === 'Bash' && cmd);   // Bash scopes are visible and already judged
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
    const names = [s.outName, s.name, s.flatName, s.invocation, fields.name].filter(Boolean);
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
function hookSources(homeDir, cwd = '', scope = 'personal', o = {}) {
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
  const readHooks = (file, root, label, plugin, sc) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
    let j;
    try { j = parseJson(text); } catch (e) { if (o.onBad) o.onBad(file, label, sc); return; }
    // not an object, or hooks there but not an object: unreadable, not "no
    // hooks" - that would remove what was converted from it (review 2026-12-20)
    if (!j || typeof j !== 'object' || Array.isArray(j) || badMap(j.hooks)) { if (o.onBad) o.onBad(file, label, sc); return; }
    add(j.hooks, root, label, plugin, sc);
  };
  if (scope !== 'project') {
    readHooks(path.join(homeDir, '.claude', 'settings.json'), path.join(homeDir, '.claude'), '個人 settings', false, 'personal');
    for (const p of pluginRoots(homeDir)) readHooks(path.join(p.root, 'hooks', 'hooks.json'), p.root, p.plugin, true, 'personal');
  }
  if (scope !== 'personal' && cwd && !samePath(cwd, homeDir)) {
    for (const [f, label] of [['settings.json', '專案 settings'], ...(o.excludeLocal ? [] : [['settings.local.json', '專案本機 settings']])]) {
      readHooks(path.join(cwd, '.claude', f), path.join(cwd, '.claude'), label, false, 'project');
    }
    for (const p of projectPluginRoots(homeDir, cwd)) readHooks(path.join(p.root, 'hooks', 'hooks.json'), p.root, p.plugin, true, 'project');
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
        let hash = ''; try { hash = crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 16); } catch (e) { hash = 'unreadable'; }
        entries.push(r + ':' + st.size + ':' + hash);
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
  try { return parseJson(fs.readFileSync(path.join(dir, '.' + MARK + '.json'), 'utf8')); } catch (e) { return null; }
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
function sweepSnapshots(homeDir, root, keepDir, plugin) {
  const base = path.join(statePaths(homeDir).stateDir, 'plugin-snapshots');
  let names = []; try { names = fs.readdirSync(base); } catch (e) { return; }
  const mine = [];
  for (const n of names) {
    const dir = path.join(base, n);
    const mark = snapshotMark(dir);
    // Same plugin across versions: an update changes the install root, so
    // grouping by root alone never cleaned the old version's snapshots
    // (#33). Group by plugin name; keep this dir plus the newest other.
    if (!mark || (mark.root !== root && !(plugin && mark.plugin === plugin))) continue;
    let mtimeMs = 0; try { mtimeMs = fs.statSync(dir).mtimeMs; } catch (e) {}
    mine.push({ dir, at: String(mark.at || ''), mtimeMs });
  }
  mine.sort((a, b) => (b.at < a.at ? -1 : b.at > a.at ? 1 : b.mtimeMs - a.mtimeMs));
  let kept = 0;
  for (const x of mine) {
    if (x.dir === keepDir || kept < SNAPSHOT_KEEP - 1) { if (x.dir !== keepDir) kept++; continue; }
    try { fs.rmSync(x.dir, { recursive: true, force: true }); } catch (e) {}
  }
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
      sweepSnapshots(homeDir, root, dir, plugin);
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
    sweepSnapshots(homeDir, root, dir, plugin);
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
function shimCommand(shimFile, provider, event, matcher, command, root, guard, transcript, extra) {
  // The original command and matcher travel base64: quoting a shell command
  // inside a shell command is exactly where Windows paths break (2026-12-11).
  // No host-side matcher is emitted - tool names differ per provider, so the
  // shim filters on the normalized Claude tool name itself. An empty matcher
  // travels as '-': base64 of '' is '', and the shell would drop the argument
  // entirely, leaving the shim reading '--command' as the matcher and no
  // command at all - every matcher-less hook (Stop, SessionStart, ...) sat
  // silent (self-review 2026-12-11, measured).
  // A non-command handler travels as a spec FILE path (phase 4), never
  // inline: an http handler's headers can hold secrets, and the generated
  // hooks.json is not the place for them - the spec is 0600 in the state
  // folder (writeHandlerSpec below).
  const x = extra || {};
  return 'node "' + shimFile + '" --provider ' + provider + ' --event ' + event
    + ' --matcher ' + (b64(matcher || '') || '-') + ' --root ' + (b64(root || '') || '-')
    + (guard ? ' --guard ' + b64(JSON.stringify(guard)) : '')
    + (transcript ? ' --transcript 1' : '')
    + (x.handlerFile ? ' --handler ' + b64(x.handlerFile) : '')
    + (x.ifSpec ? ' --if ' + b64(x.ifSpec) : '')
    + (x.onceKey ? ' --once ' + x.onceKey : '')
    + (x.async ? ' --async 1' : '')
    + (x.shell ? ' --shell ' + x.shell : '')
    + ' --command ' + (b64(command || '') || '-');
}
// One handler spec file per (provider, handler) in the state folder,
// content-addressed, written atomically at 0600. Returns the path, or ''
// when it could not be written (reported; the hook is then not converted,
// never converted without its spec).
function writeHandlerSpec(homeDir, spec, report) {
  try {
    const dir = path.join(statePaths(homeDir).stateDir, 'handlers');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const body = JSON.stringify(Object.assign({ mark: MARK }, spec), null, 2) + '\n';
    const file = path.join(dir, crypto.createHash('sha1').update(body).digest('hex').slice(0, 24) + '.json');
    let existing = null;
    try { existing = fs.readFileSync(file, 'utf8'); } catch (e) {}
    if (existing !== body) {
      const tmp = file + '.' + MARK + '.tmp-' + process.pid;
      try { fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, file); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      try { fs.chmodSync(file, 0o600); } catch (e) {}
    }
    if (report) (report._handlerSpecs = report._handlerSpecs || new Set()).add(file);
    return file;
  } catch (e) {
    if (report) report.errors.push('handler spec 寫不進去：' + String((e && e.message) || e).slice(0, 120));
    return '';
  }
}
// Spec files still named by a hooks/config file on disk (a hand-written or
// AI-integrated file may point at one): those are never swept, or keeping
// the file would break it.
function referencedSpecs(homeDir, dirName) {
  const keep = new Set();
  const man = readManifest(homeDir);
  const files = new Set([...Object.keys(man.outputs || {}), ...Object.keys(man.mcp || {}), ...Object.keys(man.settings || {})]);
  files.add(path.join(homeDir, '.codex', 'hooks.json'));
  files.add(path.join(homeDir, '.copilot', 'hooks', MARK + '.json'));
  files.add(geminiSettings(homeDir));
  // [\\/]+: in a JSON or TOML string a Windows path's backslash is written doubled (mcp-proxy-specs\\x.json) - with
  // one only, every spec a Gemini/Codex entry pointed at read as unreferenced and was swept (2026-12-20 review)
  const re = new RegExp(dirName + '[\\\\/]+([A-Za-z0-9]+\\.json)', 'g');
  for (const f of files) {
    let text = '';
    try { if (fs.statSync(f).size > 4 * 1024 * 1024) continue; text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    for (const m of text.matchAll(re)) keep.add(path.join(statePaths(homeDir).stateDir, dirName, m[1]));
    // A handler spec's path travels base64 in the shim command (--handler),
    // never plain, so decode those too or a kept hand-written hooks file
    // would lose the spec it still points at.
    for (const m of text.matchAll(/--handler ([A-Za-z0-9+/=]+)/g)) {
      let decoded = '';
      try { decoded = Buffer.from(m[1], 'base64').toString('utf8'); } catch (e) {}
      const hit = new RegExp(dirName + '[\\\\/]([A-Za-z0-9]+\\.json)$').exec(decoded);
      if (hit) keep.add(path.join(statePaths(homeDir).stateDir, dirName, hit[1]));
    }
  }
  return keep;
}
// Spec files whose hook vanished (or hooks were switched off) are removed:
// they can hold http headers, so an orphan spec is a secret left behind.
// Only files carrying our mark, and only the providers this sync owns
// (providers null = all, for hooks-off), are ever touched.
function sweepHandlerSpecs(homeDir, keep, providers, scopes) {
  const dir = path.join(statePaths(homeDir).stateDir, 'handlers');
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    const file = path.join(dir, n);
    if (keep && keep.has(file)) continue;
    let spec = null;
    try { spec = parseJson(fs.readFileSync(file, 'utf8')); } catch (e) { continue; }
    if (!spec || spec.mark !== MARK) continue;   // hand-written: not ours
    if (providers && !providers.includes(spec.provider)) continue;
    if (scopes && spec.scope && !scopes.includes(spec.scope)) continue;   // another folder's project hooks still point here
    try { fs.rmSync(file, { force: true }); } catch (e) {}
  }
}
function convertHooks(homeDir, shimFile, report, provider = '', o = {}) {
  const wantCodex = !provider || provider === 'codex';
  const wantCopilot = !provider || provider === 'copilot';
  const wantGemini = provider === 'gemini';   // '' is the old both, not all three (syncPortability)
  const codex = {}, copilot = {}, gemini = {};
  const seen = new Set();
  let badSource = false;
  const hookOpts = Object.assign({}, o, { onBad: (file, label) => {
    badSource = true;
    report.skipped.push('hook ' + label + '（' + file + '）：檔案讀不懂，hooks 這次不轉、已轉的不刪');
  } });
  for (const h of hookSources(homeDir, o.cwd || '', o.scope || 'personal', hookOpts)) {
    const label = 'hook ' + h.label + ' ' + h.event + (h.matcher ? '（' + h.matcher + '）' : '');
    const map = HOOK_EVENTS[h.event];
    if (!map) { report.skipped.push(label + '：事件 ' + h.event + ' 三家都沒有對應事件，看板也代行不了，跳過'); continue; }
    const type = h.handler.type || 'command';
    if (type === 'command' && !h.handler.command) {
      report.skipped.push(label + '：command 型沒有 command，跳過');
      continue;
    }
    if (!['command', 'prompt', 'agent', 'http'].includes(type)) {
      report.skipped.push(label + '：handler 型態「' + type + '」不認得，跳過');
      continue;
    }
    if (type !== 'command') {
      const bad = HookHandlers.handlerError(h.handler);
      if (bad) { report.skipped.push(label + '：' + bad + '，跳過'); continue; }
    }
    if ((type === 'prompt' || type === 'agent') && o.promptHooks === false) {
      report.degraded.push(label + '：' + type + ' 型 hook 要請目標 CLI 判斷、會花它的 token，設定裡「prompt／agent 型 hooks」目前是關的，這條不轉');
      continue;
    }
    const original = type === 'command' ? resolveRoot(h.handler.command, h.root) : '';
    const key = h.event + '|' + h.matcher + '|' + type + '|' + (original || stable(h.handler));
    if (seen.has(key)) continue;   // the same hook listed twice runs once
    seen.add(key);
    // Plugin scripts snapshot (phase 3): references and CLAUDE_PLUGIN_ROOT
    // point at the board's copy, so the source plugin can be deleted,
    // renamed or updated without breaking the converted hook.
    const effRoot = h.plugin ? snapshotPlugin(homeDir, h.label, h.root, report) : h.root;
    let command = type === 'command' ? shellResolve(h.handler.command, { CLAUDE_PLUGIN_ROOT: effRoot }) : '';
    if (type === 'command' && effRoot !== h.root) {
      command = command.split(h.root).join(effRoot)
        .split(h.root.split(path.sep).join('/')).join(effRoot.split(path.sep).join('/'));
    }
    const readsT = type === 'command' && readsTranscript(original);
    if (readsT) (report.proxy = report.proxy || []).push(label + '：腳本讀 transcript——shim 把 transcript_path 改指向 Claude 格式的翻譯副本（看板對話由看板 log 即時產生，終端機 session 翻譯該家的 transcript 檔，翻不出來退回原路徑並記進清冊）；副本是唯讀視圖，hook 寫回 transcript 不支援');
    if (type === 'prompt' || type === 'agent') {
      (report.proxy = report.proxy || []).push(label + '：' + type + ' 型 hook 由 shim 請目標 CLI headless 判斷（'
        + (type === 'agent' ? '可唯讀查證、不能改檔' : '不使用工具') + '），每次觸發花一小段該家的 token；判斷失敗或逾時不擋（照 Claude 規則）。不想花這個 token，到設定 →「帳號」關「prompt／agent 型 hooks」');
    }
    if (type === 'http') {
      (report.proxy = report.proxy || []).push(label + '：http 型 hook 由 shim 直接 POST 到你設定的網址（headers 只插值 allowedEnvVars 列的變數、不跟轉址、metadata 位址拒絕、密鑰不進報告）；連不上或回非 2xx 不擋（照 Claude 規則）');
    }
    // Handler fields beyond the basics: carried where the shim can, said
    // where it cannot - none of them silently dropped (phase 4).
    const extra = {};
    if (typeof h.handler.if === 'string' && h.handler.if.trim()) extra.ifSpec = h.handler.if.trim();
    if (h.handler.once) extra.onceKey = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
    if (h.handler.async || h.handler.asyncRewake) {
      extra.async = true;
      report.degraded.push(label + '：async hook 轉過去在背景跑、輸出不能擋也不能注入'
        + (h.handler.asyncRewake ? '；asyncRewake 的喚醒對面沒有對應，不會喚醒' : ''));
    }
    if (h.handler.shell === 'powershell') extra.shell = 'powershell';
    else if (h.handler.shell && h.handler.shell !== 'bash') report.degraded.push(label + '：shell「' + h.handler.shell + '」不認得，用預設 shell 跑');
    if (h.handler.statusMessage) report.degraded.push(label + '：statusMessage（執行中顯示的字）對面沒有對應，不顯示');
    const timeout = type === 'command'
      ? (Number.isFinite(h.handler.timeout) && h.handler.timeout > 0 ? Math.round(h.handler.timeout) : undefined)
      : HookHandlers.timeoutOf(h.handler) + 10;   // host grace: the shim reports its own timeout as non-blocking
    // Board-proxied events (2026-12-18): not converted natively, or they
    // would run twice (Copilot UPS) / never (PostToolUseFailure, Codex
    // Notification). lib/boardhooks.js fires them around board turns, for
    // every handler type (phase 4).
    if (h.event === 'PostToolUseFailure') {
      (report.proxy = report.proxy || []).push(label + '：三家都沒有這個事件，看板從事件流看到工具失敗時在看板端代行觸發（注入的上下文併進下一則訊息）');
      continue;
    }
    // The spec for one provider: model mapped per provider, prompt's plugin
    // root resolved to the snapshot. Written once per provider that wants it.
    const specFor = (prov) => {
      if (type === 'command') return '';
      const spec = { provider: prov, type, timeout: HookHandlers.timeoutOf(h.handler), scope: (o.scope || 'personal') === 'project' ? 'project:' + cwdKey(o.cwd || '') : 'personal' };
      if (h.plugin) spec.root = effRoot;
      if (type === 'http') {
        spec.url = h.handler.url;
        if (h.handler.headers) spec.headers = h.handler.headers;
        if (h.handler.allowedEnvVars) spec.allowedEnvVars = h.handler.allowedEnvVars;
      } else {
        spec.prompt = resolveRoot(h.handler.prompt, effRoot);
        if (h.handler.model) {
          const mapped = modelNote(label + '（' + type + ' 型）', h.handler.model, prov, o.modelMap, report);
          if (mapped) spec.model = mapped;
          if (prov === 'copilot' && mapped) report.degraded.push(label + '：Copilot 判斷時不釘 model（免費版自動選，釘了會跑不起來），用它自己選的');
        }
      }
      return writeHandlerSpec(homeDir, spec, report);
    };
    const shimFor = (prov) => {
      const handlerFile = specFor(prov);
      if (type !== 'command' && !handlerFile) return '';
      return shimCommand(shimFile, prov, h.event, h.matcher, command, h.plugin ? effRoot : '', null, readsT,
        Object.assign({}, extra, handlerFile ? { handlerFile } : {}));
    };
    // Only the target provider's side is built and reported (2026-12-12): a
    // Codex sync saying a hook was skipped for Copilot is noise about a
    // provider nobody is switching to.
    if (wantCodex && map.codex) {
      // Codex caps SessionEnd hook timeout at 3s and warns on every run when
      // the file says more (real run 2026-12-18: "clamping SessionEnd hook
      // timeout to 3s" as a red card each turn): clamp here, in the file.
      const cxTimeout = map.codex === 'SessionEnd' && timeout ? Math.min(timeout, 3) : timeout;   // no written timeout: none invented (Codex's own default is already capped)
      const cmd = shimFor('codex');
      if (cmd) (codex[map.codex] = codex[map.codex] || []).push({ hooks: [{ type: 'command', command: cmd, ...(cxTimeout ? { timeout: cxTimeout } : {}) }] });
    } else if (wantCodex && h.event === 'Notification') (report.proxy = report.proxy || []).push(label + '：Codex 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發');
    else if (wantCodex) report.skipped.push(label + '：Codex 沒有 ' + h.event + ' 對應事件' + (wantCopilot ? '，只接 Copilot' : '（物理限制：該家沒有這個事件）'));
    if (wantCopilot && h.event === 'UserPromptSubmit') {
      (report.proxy = report.proxy || []).push(label + '：Copilot 的 userPromptSubmitted 不處理 hook 輸出，看板送出前在看板端代行（阻擋就不送、注入併進 prompt），不轉原生免得跑兩次');
    } else if (wantCopilot && map.copilot) {
      const cmd = shimFor('copilot');
      if (cmd) (copilot[map.copilot] = copilot[map.copilot] || []).push({ type: 'command', command: cmd, ...(timeout ? { timeoutSec: timeout } : {}) });
    } else if (wantCopilot) report.skipped.push(label + '：Copilot 沒有 ' + h.event + ' 對應事件' + (wantCodex ? '，只接 Codex' : '（物理限制：該家沒有這個事件）'));
    if (wantGemini && map.gemini) {
      // Gemini's timeout is milliseconds where Claude's is seconds (its docs,
      // unverified on a real CLI): converted, not copied, or a 30s hook would
      // be cut at 30ms.
      const cmd = shimFor('gemini');
      if (cmd) (gemini[map.gemini] = gemini[map.gemini] || []).push({ hooks: [{ type: 'command', command: cmd, ...(timeout ? { timeout: timeout * 1000 } : {}) }] });
    } else if (wantGemini) report.skipped.push(label + '：Gemini 沒有 ' + h.event + ' 對應事件（物理限制：Gemini 沒有這個事件，看板也看不到它發生），跳過');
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
  // permissions (or its deny/ask) there but not the shape Claude reads:
  // unreadable, not "no rules" - the guard built from them last sync must
  // not be dropped, that would let through what was denied (review 2026-12-20)
  {
    const scopes = (o.scope || 'personal') === 'project' ? (o.excludeLocal ? ['project'] : ['project', 'local']) : ['personal'];
    for (const s of settingsSources(homeDir, o.cwd || '')) {
      if (!scopes.includes(s.scope) || !s.obj) continue;
      const pm = s.obj.permissions;
      if (badMap(pm) || (pm && ['deny', 'ask'].some((k) => pm[k] !== undefined && !Array.isArray(pm[k])))) {
        badSource = true;
        report.skipped.push('settings ' + s.file + '：permissions 的形狀讀不懂（不是物件，或 deny／ask 不是清單），hooks 和 deny 守門這次不轉、已轉的不刪');
      }
    }
  }
  const perm = permissionGuard(homeDir, o.cwd || '', o.scope || 'personal', report, o);
  if (perm) guard.push(perm);
  if (guard.length) {
    if (wantCodex) (codex.PreToolUse = codex.PreToolUse || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'codex', 'PreToolUse', '', '', '', guard) }] });
    if (wantCopilot) (copilot.preToolUse = copilot.preToolUse || []).push({ type: 'command', command: shimCommand(shimFile, 'copilot', 'PreToolUse', '', '', '', guard) });
    if (wantGemini) (gemini.BeforeTool = gemini.BeforeTool || []).push({ hooks: [{ type: 'command', command: shimCommand(shimFile, 'gemini', 'PreToolUse', '', '', '', guard) }] });
  }
  return { codex, copilot, gemini, badSource };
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
const { spawn, spawnSync } = require('child_process');
const hookShellPlan = ${Shell.hookShellPlan.toString()};
const commandSegments = ${CmdWords.commandSegments.toString()};
const args = {};
for (let i = 2; i + 1 < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const unb64 = (s) => (s === '-' || !s ? '' : Buffer.from(String(s), 'base64').toString('utf8'));   // '-' is how an empty value survives the shell
const provider = args.provider || '';
const event = args.event || '';
// Answers name the event in the provider's own words: Gemini's are not
// Claude's (BeforeAgent, not UserPromptSubmit - red-team 2026-12-19, the
// Claude name in hookEventName is not one Gemini recognises).
const GEMINI_EVENT = { UserPromptSubmit: 'BeforeAgent', PreToolUse: 'BeforeTool', PostToolUse: 'AfterTool', PreCompact: 'PreCompress', Stop: 'AfterAgent' };
const answerEvent = provider === 'gemini' ? (GEMINI_EVENT[event] || event) : event;
const matcher = unb64(args.matcher);
const root = unb64(args.root);
const command = unb64(args.command);
const handlerFile = unb64(args.handler);
const ifSpec = unb64(args.if);
let guard = null;
try { guard = args.guard ? JSON.parse(unb64(args.guard)) : null; } catch (e) {}
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  // A prompt/agent hook's judge run (lib/hookhandlers.js) must not fire the
  // converted hooks again inside itself, or it would judge its own judging.
  // The guard is the exception (#34): permissions/agent deny rules still
  // bind the judge subprocess, so a guard hook runs its guard below and
  // exits before the original command/handler.
  const judgeRun = !!process.env.SESSION_BOARD_HOOK_JUDGE;
  if (judgeRun && !guard) process.exit(0);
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
  // The handler if condition (Claude: a permission-rule spec like
  // Bash(git *)): run only when the tool call matches. A scope the shim
  // cannot see counts as matching - skipping a deny hook it could not judge
  // would widen what Claude would have stopped.
  if (ifSpec && rawTool) {
    const globHit = (pat, str) => { const parts = String(pat).split('*'); let at = 0; for (let i = 0; i < parts.length; i++) { const part = parts[i]; if (!part) continue; const found = str.indexOf(part, at); if (found < 0 || (i === 0 && found !== 0)) return false; at = found + part.length; } return parts[parts.length - 1] === '' || at === str.length; };
    const m2 = /^([^(]+)(?:\\((.*)\\))?$/.exec(ifSpec.trim());
    let hit = true;
    if (m2) {
      const base = m2[1].trim(), scope = (m2[2] || '').trim();
      hit = base === '*' || globHit(base, toolName);
      if (hit && scope && scope !== '*') {
        const cmd = payload.tool_input && typeof payload.tool_input === 'object' ? String(payload.tool_input.command || '') : '';
        if (toolName === 'Bash' && cmd) {
          const sc = scope.replace(/:\\*$/, ' *');
          const prefix = sc.replace(/\\s*\\*.*$/, '').trim();
          // the command taken apart the same way as the deny guard (lib/cmdwords.js)
          hit = commandSegments(cmd)
            .some((seg) => globHit(sc, seg) || seg === prefix || seg.startsWith(prefix + ' '));
        }
      }
    }
    if (!hit) process.exit(0);
  }
  // once: true - run once per session. Recorded beside the shim, keyed by
  // the handler and the session; a record file that grows past 1 MB starts
  // over (old sessions are forgotten, never the current one).
  if (args.once && !judgeRun) {
    try {
      const fs2 = require('fs'), path2 = require('path');
      const of = path2.join(path2.dirname(process.argv[1]), 'hook-once.jsonl');
      const key = args.once + '|' + payload.session_id;
      let seen = '';
      try { seen = fs2.readFileSync(of, 'utf8'); } catch (e) {}
      if (seen.split('\\n').includes(key)) process.exit(0);
      if (seen.length > 1024 * 1024) fs2.writeFileSync(of, key + '\\n', { mode: 0o600 });
      else fs2.appendFileSync(of, key + '\\n', { mode: 0o600 });
    } catch (e) {}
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
    // Compound commands are judged segment by segment (same rule as
    // lib/portability.js bashCommands): a deny hits when ANY segment
    // matches, an allowlist only passes when EVERY segment matches some
    // allowed spec - Bash(git *) must not bless a git command chained to rm.
    const bashSegs = commandSegments;   // lib/cmdwords.js, carried whole (see the top of this file)
    const cmdOf = () => payload.tool_input && typeof payload.tool_input === 'object' ? String(payload.tool_input.command || '') : '';
    const specParts = (spec) => {
      const m = /^([^(]+)(?:\\((.*)\\))?$/.exec(String(spec).trim());
      if (!m) return null;
      return { base: m[1].trim(), scope: (m[2] || '').trim() };
    };
    const segHit = (scope0, seg) => {
      // Claude's legacy Bash(git push:*) is git push with any arguments - a scope
      // with a space in it too (the same rule as normalizeScope in lib/portability.js)
      const scope = String(scope0 || '').trim().replace(/:\\*$/, ' *');
      if (globRe(scope).test(seg)) return true;
      const prefix = scope.replace(/\\s*\\*.*$/, '').trim();
      return !!prefix && (seg === prefix || seg.startsWith(prefix + ' '));
    };
    const specHit = (spec) => {
      const parts = specParts(spec);
      if (!parts) return false;
      if (parts.base !== '*' && !globRe(parts.base).test(toolName)) return false;
      if (!parts.scope || parts.scope === '*') return true;
      const cmd = cmdOf();
      if (toolName === 'Bash' && cmd) return bashSegs(cmd).some((seg) => segHit(parts.scope, seg));
      return false;
    };
    const allowHit = (specs) => {
      const cmd = cmdOf();
      if (toolName !== 'Bash' || !cmd) return specs.some(specHit);
      const segs = bashSegs(cmd, 0, true);   // the first reading only: what runs (lib/cmdwords.js step 5)
      return segs.every((seg) => specs.some((spec) => {
        const parts = specParts(spec);
        if (!parts || (parts.base !== '*' && !globRe(parts.base).test(toolName))) return false;
        if (!parts.scope || parts.scope === '*') return true;
        return segHit(parts.scope, seg);
      }));
    };
    const who = String(agentType || '');
    // Global permissions guard (deny/ask from settings): applies with or
    // without an agent name. A scope the guard cannot see (a path, a domain)
    // blocks the whole tool - conservative, never wider than Claude.
    const specHitWide = (spec) => {
      const m = /^([^(]+)(?:\\((.*)\\))?$/.exec(String(spec).trim());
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
      const denied = (mine.disallowed || []).find(specHitWide);
      if (denied) { block('agent「' + who + '」的 disallowedTools 禁用 ' + denied + '（看板 guard 代行攔截）'); process.exit(0); }
      if (Array.isArray(mine.tools) && mine.tools.length && !allowHit(mine.tools)) {
        block('agent「' + who + '」的 tools 只允許 ' + mine.tools.join(', ') + '，' + toolName + ' 不在裡面（看板 guard 代行攔截）');
        process.exit(0);
      }
    }
  }
  if (judgeRun) process.exit(0);   // guard judged above; never run the hook itself in the judge
  const env = Object.assign({}, process.env, {
    CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || payload.cwd,
    SESSION_BOARD_HOOK_PROVIDER: provider,
  });
  if (root) env.CLAUDE_PLUGIN_ROOT = root;   // this hook's root wins over any inherited one (#30)
  else delete env.CLAUDE_PLUGIN_ROOT;
  const fs = require('fs');
  const cwd = payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd();
  // async: fire and forget, for every handler type - the output cannot
  // block or inject (said in the ledger at conversion time). Re-spawn this
  // shim without --async (and without --once: recorded above already) in
  // the background and answer at once.
  if (args.async) {
    try {
      const rest = [];
      for (let i = 2; i + 1 < process.argv.length; i += 2) {
        if (process.argv[i] === '--async' || process.argv[i] === '--once') continue;
        rest.push(process.argv[i], process.argv[i + 1]);
      }
      const child = spawn(process.execPath, [process.argv[1]].concat(rest),
        { env, cwd, detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      child.on('error', () => {});
      try { child.stdin.end(raw); } catch (e) {}
      child.unref();
    } catch (e) {}
    process.exit(0);
  }
  // Non-command handlers (phase 4): the spec file names the type; the
  // runner beside this shim does the judging / POSTing. Its failure is
  // said on stderr and never blocks (Claude's rule).
  if (handlerFile) {
    let answer = null;
    try {
      const path3 = require('path');
      const H = require(path3.join(path3.dirname(process.argv[1]), 'hook-handlers.js'));
      const spec = JSON.parse(fs.readFileSync(handlerFile, 'utf8'));
      answer = H.runHandlerSync(spec, payload, { provider, cwd, env });
    } catch (e) { answer = { error: 'handler 執行模組或 spec 讀不到，這次不擋' }; }
    if (answer && answer.error) process.stderr.write(answer.error + '\\n');
    if (answer && answer.blocked) { block(answer.reason || 'hook 擋下了'); process.exit(0); }
    const result = {};
    const ctx = answer && answer.contexts && answer.contexts.join('\\n');
    if (ctx) {
      if (provider === 'copilot') result.additionalContext = ctx;
      else result.hookSpecificOutput = { hookEventName: event, additionalContext: ctx };
    }
    if (answer && answer.systemMessages && answer.systemMessages.length) result.systemMessage = answer.systemMessages.join('\\n');
    emit(result);
    process.exit(0);
  }
  if (!command) process.exit(0);   // guard-only hook, nothing else to run
  // bash (Git Bash on Windows, not cmd.exe) or PowerShell, as Claude Code runs a hook (lib/shell.js hookShellPlan)
  const plan = hookShellPlan(args.shell === 'powershell' ? 'powershell' : 'bash', command);
  const run = spawnSync(plan.file, plan.args,
    { shell: plan.shell, input: JSON.stringify(payload), encoding: 'utf8', env, cwd, timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const stdout = String(run.stdout || '').trim();
  const stderr = String(run.stderr || '').trim();
  if (run.status !== 0 && run.status !== 2) {
    // Failed: ended with another code, could not start, or ran out of time (2026-12-20 review: "Cannot find module"
    // answered exit 0 and nothing, a hook silently gone). As in Claude Code a failure does not block and its output
    // is not read as an answer; it is said on stderr. The shim still ends 0: how Codex/Copilot/Gemini read another
    // code is not measured, and one reading it as a refusal would turn a broken hook into one that blocks every tool
    // call. A command written for cmd.exe (a bare C:\\x path, %VAR%) is named as the likely reason.
    const why = run.error ? (run.error.code === 'ETIMEDOUT' ? '逾時' : '跑不起來：' + String(run.error.message || run.error).slice(0, 160))
      : '結束碼 ' + (run.status === null ? (run.signal || '?') : run.status);
    const lines = stderr.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
    const tail = (lines.find((l) => /error|not found|no such file|cannot|denied/i.test(l)) || lines[lines.length - 1] || '').slice(0, 300);
    const cmdExe = process.platform === 'win32' && args.shell !== 'powershell'
      && (/(^|[\\s=])[A-Za-z]:\\\\/.test(command) || /%[A-Za-z_][A-Za-z0-9_()]*%/.test(command));
    process.stderr.write('[session-board] hook ' + event + ' 失敗（' + why + '）' + (tail ? '：' + tail : '')
      + (cmdExe ? '（這條指令像是寫給 cmd.exe 的：hook 用 Git Bash 跑，沒加引號的 C:\\\\… 路徑改成 C:/… 或加引號，%變數% 改成 $變數）' : '') + '\\n');
    process.exit(0);
  }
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
        : { hookSpecificOutput: { hookEventName: answerEvent, additionalContext: stdout } });   // Gemini reads hookSpecificOutput.additionalContext too (its docs)
    }
    if (stderr) process.stderr.write(stderr + '\\n');
    process.exit(0);
  }
  const hso = out.hookSpecificOutput && typeof out.hookSpecificOutput === 'object' ? out.hookSpecificOutput : {};
  const decision = hso.permissionDecision || out.permissionDecision;
  const reason = hso.permissionDecisionReason || out.permissionDecisionReason || out.reason || '';
  if (decision) {
    if (provider === 'gemini') {
      // Only an explicit allow allows (red-team 2026-12-19): Claude's 'ask'
      // means prompt the user, and a headless Gemini run has no one to ask -
      // mapping it to allow widened the hook's restriction into permission.
      const o = { decision: decision === 'allow' ? 'allow' : 'block', reason: reason || (decision === 'allow' ? '' : 'hook 沒有放行（' + decision + '），無人可問，先擋下') };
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
    else result.hookSpecificOutput = { hookEventName: answerEvent, additionalContext: ctx };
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
// Is this folder that folder? Through symlinks (realpath both sides: a
// conversation opened via a link to the home folder, or /private/... on a
// Mac, is still the home folder) and, on the case-insensitive filesystems
// (Windows, and macOS by default), whatever case the path was spelled in -
// /Users/Foo and /users/foo are one folder there, and treating them as two
// mirrored the personal CLAUDE.md into the home folder a second time
// (review 2026-12-20). A path that does not exist yet falls back to its
// resolved spelling.
function sameFolder(a, b, platform = process.platform) {
  const real = (x) => { try { return fs.realpathSync.native(x); } catch (e) { return path.resolve(x); } };
  const x = real(a), y = real(b);
  return platform === 'win32' || platform === 'darwin' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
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
    transcriptFile: path.join(stateDir, 'transcript-translate.js'),
    handlersFile: path.join(stateDir, 'hook-handlers.js'),
    mcpProxyFile: path.join(stateDir, 'mcp-proxy.js'),
    lspBridgeFile: path.join(stateDir, 'lsp-bridge.js') };
};
// The transcript translator, emitted beside the shim so the shim can require
// it inside a provider process (phase 3). Read from this package's own lib;
// if it is somehow absent the shim falls back to the original transcript
// path and records it - a missing translator must not break hooks.
let TRANSCRIPT_SOURCE = '';
try { TRANSCRIPT_SOURCE = fs.readFileSync(path.join(__dirname, 'transcript.js'), 'utf8'); } catch (e) {}
// The non-command handler runner and the MCP bridge proxy, emitted beside
// the shim the same way (phase 4). If either is somehow absent the shim /
// converted MCP entry fails non-blocking and the sync says so.
let HANDLERS_SOURCE = '', MCP_PROXY_SOURCE = '';
try { HANDLERS_SOURCE = fs.readFileSync(path.join(__dirname, 'hookhandlers.js'), 'utf8'); } catch (e) {}
try { MCP_PROXY_SOURCE = fs.readFileSync(path.join(__dirname, 'mcpproxy.js'), 'utf8'); } catch (e) {}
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
const isOurs = (dest, existing) => {
  const head = String(existing).slice(0, 2048);
  // Generated files carry "MARK: ..." - a hand file merely mentioning the
  // mark word is the user's, not ours to overwrite or sweep.
  if (head.includes(MARK + ':')) return true;
  if (path.basename(dest) === MARK + '.json' && existing.includes('hook-shim.js')) return true;
  // Modules emitted beside the shim before they carried the mark
  // (transcript/handlers/mcp-proxy): without this they read as
  // hand-written forever and never update across board versions.
  const base = path.basename(dest);
  if (['transcript-translate.js', 'hook-handlers.js', 'mcp-proxy.js', 'lsp-bridge.js', 'hook-shim.js'].includes(base)
    && /session-board[\\/]portability/.test(dest)
    && /(Transcript translation|Non-command hook handlers|MCP stdio bridge proxy|LSP -> MCP bridge|hook shim)/.test(head)) return true;
  return false;
};
function readManifest(homeDir) {
  try { return parseJson(fs.readFileSync(statePaths(homeDir).manifestFile, 'utf8')) || {}; } catch (e) { return {}; }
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
    let j; try { j = parseJson(content); } catch (e) { return 'AI 回覆的不是合法 JSON，沒有寫入'; }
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
        let o; try { o = parseJson(src) || {}; } catch (e) { continue; }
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
    const j = parseJson(content);
    const top = {};
    for (const src of conflict ? [conflict.planned, conflict.existing] : []) {
      let o; try { o = parseJson(src); } catch (e) { continue; }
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
  const report = o.report || syncPortability(homeDir, cwd || '', { provider: o.provider, hooks: o.hooks, modelMap: o.modelMap, promptHooks: o.promptHooks });
  const conflicts = report.conflicts || [];
  out.conflicts = conflicts.length;
  if (!conflicts.length) return out;
  const { manifestFile } = statePaths(homeDir);
  const record = (dest, rec) => {
    try {
      const man = readManifest(homeDir);
      man.merges = Object.assign({}, man.merges, { [dest]: rec });
      fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
      const tmp = manifestFile + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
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
      const tmp = c.dest + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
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
  const out = Object.create(null);   // an event key like "__proto__" is the user's shape, kept as a key - on a plain {} it set the prototype and vanished from the written file (review 2026-12-20)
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
// -> {state: 'absent'|'bad'|'ok', obj, existing} - bad: present but unusable.
// Absence is only a confirmed ENOENT with nothing at the path (red-team
// 2026-12-19): a file that exists but cannot be read, or a dangling symlink
// (a dotfiles link whose target is not there yet), read as 'absent' and the
// write then replaced the user's settings - or their link - wholesale.
function readGeminiSettings(homeDir) {
  const dest = geminiSettings(homeDir);
  let existing = null;
  try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) {
    let there = false; try { fs.lstatSync(dest); there = true; } catch (x) {}
    return there ? { state: 'bad', obj: null, existing: null } : { state: 'absent', obj: {}, existing: null };
  }
  let obj = null;
  try { obj = parseJson(existing); } catch (e) {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)
    || (obj.hooks !== undefined && (!obj.hooks || typeof obj.hooks !== 'object' || Array.isArray(obj.hooks)))) {
    return { state: 'bad', obj: null, existing };
  }
  return { state: 'ok', obj, existing };
}
function writeGeminiSettings(homeDir, obj, hadFile) {
  let dest = geminiSettings(homeDir);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // A symlinked settings file (dotfiles) is written through to its target:
  // renaming over the path replaced the link with a plain file and left the
  // real settings untouched (red-team 2026-12-19).
  try { if (fs.lstatSync(dest).isSymbolicLink()) dest = fs.realpathSync(dest); } catch (e) {}
  // The first time the board edits a settings file the user already had, the
  // original is kept beside it (once - a backup per sync is litter, and the
  // entries changed after that are only ever our own). A backup that cannot
  // be made stops the write instead of being swallowed: editing the user's
  // only copy with no way back is the failure the backup exists for. A .bak
  // already there (the user's own) is left, as the report says.
  // Keep the original file's permissions on everything derived from it
  // (review 2026-12-20): a settings.json the user locked to 0600 (it can
  // hold an API key) came back 0644 from the tmp+rename, and its .bak copy
  // was 0644 from the start. The mode is read off the file being replaced -
  // through the symlink target above - and set on the backup and the tmp
  // before either lands. (Windows ACLs are the folder's, not the mode's.)
  let mode = null;
  if (hadFile) { try { mode = fs.statSync(dest).mode & 0o7777; } catch (e) {} }
  if (hadFile) {
    let bakThere = false; try { fs.lstatSync(dest + '.bak'); bakThere = true; } catch (e) {}
    if (!bakThere) {
      fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL);
      if (mode !== null) { try { fs.chmodSync(dest + '.bak', mode); } catch (e) {} }
    }
  }
  // settings may hold MCP headers: a new file starts private, an existing one keeps its mode
  if (mode === null) mode = 0o600;
  const tmp = dest + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
    try { fs.chmodSync(tmp, mode); } catch (e) {}   // writeFileSync's mode is masked by umask; set it outright
    fs.renameSync(tmp, dest);
  }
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
  // Unreadable is not absent: treating a permission/lock error as "no file"
  // would overwrite a destination we never read, or delete converted
  // entries because the source could not be read this run.
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return e && e.code === 'ENOENT' ? { state: 'absent', obj: null, text: null } : { state: 'bad', obj: null, text: null };
  }
  let obj = null;
  try { obj = parseJson(text); } catch (e) {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { state: 'bad', obj: null, text };
  return { state: 'ok', obj, text };
}
const strMap = (v) => {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = Object.create(null);   // a key named __proto__ is data, not a prototype
  for (const [k, x] of Object.entries(v)) { if (typeof x !== 'string') return null; out[k] = x; }
  return out;
};
// One Claude entry -> the target provider's entry, or null (reported).
// scopeLabel is 個人/專案, for the report's wording.
// One MCP proxy spec file (phase 4): the URL, headers and headersHelper
// command live here at 0600, never in the provider's config or a report.
// Content-addressed and atomic, like handler specs. Dry runs (the ledger)
// compute the path without writing.
function mcpSpecFile(homeDir, spec) {
  const body = JSON.stringify(Object.assign({ mark: MARK }, spec), null, 2) + '\n';
  return { body, file: path.join(statePaths(homeDir).stateDir, 'mcp-proxy-specs',
    crypto.createHash('sha1').update(body).digest('hex').slice(0, 24) + '.json') };
}
function writeMcpSpec(homeDir, spec, report, dry) {
  const { body, file } = mcpSpecFile(homeDir, spec);
  if (report) (report._mcpSpecs = report._mcpSpecs || new Set()).add(file);
  if (dry) return file;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    let existing = null;
    try { existing = fs.readFileSync(file, 'utf8'); } catch (e) {}
    if (existing !== body) {
      const tmp = file + '.' + MARK + '.tmp-' + process.pid;
      try { fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, file); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      try { fs.chmodSync(file, 0o600); } catch (e) {}
    }
    return file;
  } catch (e) {
    if (report) report.errors.push('MCP proxy spec 寫不進去：' + String((e && e.message) || e).slice(0, 120));
    return '';
  }
}
// Proxy specs whose server vanished are removed (they can hold headers);
// only our marked files, only the providers this sync owns.
function sweepMcpSpecs(homeDir, keep, providers, scopes) {
  const dir = path.join(statePaths(homeDir).stateDir, 'mcp-proxy-specs');
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    const file = path.join(dir, n);
    if (keep && keep.has(file)) continue;
    let spec = null;
    try { spec = parseJson(fs.readFileSync(file, 'utf8')); } catch (e) { continue; }
    if (!spec || spec.mark !== MARK) continue;
    if (providers && !providers.includes(spec.provider)) continue;
    if (scopes && spec.scope && !scopes.includes(spec.scope)) continue;
    try { fs.rmSync(file, { force: true }); } catch (e) {}
  }
}
// Codex env: a whole-value ${VAR} becomes env_vars (forwarded), the rest
// literal - shared by stdio and proxy entries.
function codexEnv(env, label, report) {
  const lit = {}, fwd = [];
  for (const [k, v] of Object.entries(env)) {
    const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}$|^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(v);
    if (m) {
      const name = m[1] || m[3];
      // env_vars forwards a variable under its own name only - there is no
      // rename. Forwarding MY_TOKEN for env API_KEY=${MY_TOKEN} would give
      // the server a variable it never asked for and not the one it needs,
      // so a renamed reference is named and left out, never silently wrong.
      if (name !== k) {
        report.degraded.push(label + '：env ' + k + ' 引用的是 ${' + name + '}，Codex 的 env_vars 只能用原名轉送、不能改名，這個變數沒有帶過去（server 可能起不來；在環境裡直接設 ' + k + ' 或把 Claude 那邊改成 ${' + k + '}）');
        continue;
      }
      fwd.push(name);
      if (m[2] !== undefined) report.degraded.push(label + '：env ' + k + ' 的預設值（${' + name + ':-…}）Codex 不支援，變數沒設時 server 拿到的是空的');
    } else { lit[k] = v; if (/\$\{?[A-Za-z_]/.test(v)) report.degraded.push(label + '：env ' + k + ' 裡的變數引用 Codex 不會展開，轉過去的是原字串'); }
  }
  return { lit, fwd };
}
const SECRET_KEY_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|API[-_]?KEY|ACCESS[-_]?KEY|AUTH|CREDENTIAL|PRIVATE|COOKIE|SESSION|BEARER|DSN|CONNECTION[-_]?STRING|CERT)/i;
// A literal secret in a server's arguments: --token=abc, and the same written
// as two arguments, --token abc (review 2026-12-20: only the = form was seen).
// A value that is a ${VAR} reference is not a literal.
// The rule (2026-12-20 review: --no-auth, --auth oauth, --api-key-env MY_KEY were all called secrets): a flag whose
// name is secret-like (and not a negation --no-..., nor one naming where the secret is: ...-file/-path/-env/-var ...)
// with a value that looks like a key - not a ${VAR} or $VAR reference, not one of the plain words such flags take
// (oauth, none, true, ...), not another flag. An all-capitals value is a key too (AKIAIOSFODNN7EXAMPLE, S3CR3T):
// a flag that takes a variable's name says so (-env/-var), and erring here only keeps the server out of a tracked file.
const SECRET_FLAG_NAME = /^-{0,2}[A-Za-z0-9_.-]*(token|secret|password|passwd|api[-_]?key|access[-_]?key|auth|credential|cookie|bearer)[A-Za-z0-9_.-]*$/i;
const NOT_SECRET_FLAG = /^-{1,2}no[-_]|(?:file|path|dir|url|type|mode|header|env|var|name|method|provider|scheme|kind|flow|strategy)$/i;
const PLAIN_WORD = /^(?:oauth2?|none|true|false|yes|no|on|off|auto|basic|bearer|token|apikey|api-key|disabled|enabled|null|default|required|optional|[01])$/i;
const secretLike = (v) => v !== '' && !v.startsWith('-') && !v.includes('${') && !/^\$[A-Za-z_]/.test(v)
  && !PLAIN_WORD.test(v);
function argsHoldSecret(args) {
  const a = Array.isArray(args) ? args.map((x) => String(x)) : [];
  return a.some((x, i) => {
    const eq = /^([^=\s]+)\s*=(.*)$/.exec(x);
    if (eq) return SECRET_FLAG_NAME.test(eq[1]) && !NOT_SECRET_FLAG.test(eq[1]) && secretLike(eq[2]);
    return /^-/.test(x) && SECRET_FLAG_NAME.test(x) && !NOT_SECRET_FLAG.test(x) && i + 1 < a.length && secretLike(a[i + 1]);
  });
}
// Gemini's settings.json is a file people commit: a literal secret env value
// must not travel into it verbatim (review #32). Gemini expands ${VAR} in
// settings and loads .gemini/.env, so the value moves to the 0600 .env
// (syncMcp writes it) and settings keeps only the reference.
// The .env variable a server's secret moves to: named by server AND key
// (review 2026-12-20, measured: two servers with an env API_KEY each wrote
// one API_KEY line, and the second server's value reached both). The name
// part carries a short hash of the exact server name, so servers whose
// names clean up the same (a-b, a_b, A-B) never share a variable either.
function geminiEnvKey(server, key) {
  const up = (x) => String(x).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const k = up(key);
  return 'SB_MCP_' + up(server) + '_' + sha1(String(server)).slice(0, 6).toUpperCase() + '_'
    + (k === String(key) ? k : k + '_' + sha1(String(key)).slice(0, 4).toUpperCase());
}
function geminiSecretEnv(name, env, headers, report, o) {
  const outEnv = Object.assign({}, env);
  const outHeaders = headers ? Object.assign({}, headers) : headers;
  const collect = (key, value) => {
    if (report && !o.dry) {
      (report._mcpSecrets = report._mcpSecrets || []).push(
        { scopeKey: o.scopeKey || 'personal', key, value });
    }
  };
  for (const [k, v] of Object.entries(outEnv)) {
    if (SECRET_KEY_RE.test(k) && v && !/^\$\{?[A-Za-z_]/.test(v)) {
      const envKey = geminiEnvKey(name, k);
      collect(envKey, v);
      outEnv[k] = '${' + envKey + '}';
      if (report) report.degraded.push('MCP「' + name + '」→ Gemini：env ' + k + ' 的值不原文寫進 settings.json，改放 .gemini/.env（0600）並以 ${' + envKey + '} 引用');
    }
  }
  if (outHeaders) for (const [k, v] of Object.entries(outHeaders)) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(v);
    if ((SECRET_KEY_RE.test(k) || k.toLowerCase() === 'authorization') && v && !v.includes('${')) {
      const envKey = geminiEnvKey(name, k);
      collect(envKey, bearer ? bearer[1] : v);
      outHeaders[k] = bearer ? 'Bearer ${' + envKey + '}' : '${' + envKey + '}';
      if (report) report.degraded.push('MCP「' + name + '」→ Gemini：header ' + k + ' 的值不原文寫進 settings.json，改放 .gemini/.env（0600）並以 ${' + envKey + '} 引用');
    }
  }
  return { env: outEnv, headers: outHeaders };
}
// One Claude entry -> the target provider's entry, or null (reported).
// scopeLabel is 個人/專案/…, for the report's wording. o: {homeDir, dry,
// pluginRoot, pluginName} - a plugin server's ${CLAUDE_PLUGIN_ROOT}
// resolves to the board's snapshot of that plugin (phase 3 rule).
function convertMcp(name, entry, provider, scopeLabel, report, o = {}) {
  const word = MCP_WORD[provider];
  const label = 'MCP ' + scopeLabel + '「' + name + '」→ ' + word;
  if (!NAME_RE.test(name)) { report.skipped.push(label + '：名稱有看板不轉的字元，跳過'); return null; }
  if (name === 'session_board_collab') { report.skipped.push(label + '：這是看板合作傳訊工具的保留名，轉過去會跟看板注入的工具撞名，跳過（改個名字再同步）'); return null; }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { report.skipped.push(label + '：設定不是物件，跳過'); return null; }
  let type = String(entry.type || (entry.command ? 'stdio' : '')).toLowerCase();
  if (type === 'local') type = 'stdio';
  if (type === 'streamable-http') type = 'http';
  if (type === 'websocket') type = 'ws';
  const known = ['type', 'command', 'args', 'env', 'cwd', 'url', 'headers', 'timeout', 'oauth', 'headersHelper', 'disabled'];
  const rest = Object.keys(entry).filter((k) => !known.includes(k));
  if (rest.length) report.degraded.push(label + '：欄位 ' + rest.join(', ') + ' 沒有對應，不帶過去');
  if (entry.disabled) { report.skipped.push(label + '：Claude 那邊是停用的，不轉（轉過去反而會啟用）'); return null; }
  if (entry.oauth) report.degraded.push(label + '：OAuth 登入是物理限制，不跟著過去（看板不讀也不轉交 Claude 的憑證），到 ' + word + ' 第一次用要重新登入授權，登入後才連得上');
  const effRoot = o.pluginRoot
    ? (o.dry || !o.homeDir ? o.pluginRoot : snapshotPlugin(o.homeDir, o.pluginName || '', o.pluginRoot, report))
    : '';
  const userCfg = o.pluginRoot && o.homeDir ? PluginParts.userConfigOf(o.homeDir, o.pluginId || o.pluginName || '', PluginParts.manifestOf(o.pluginRoot), String(o.scopeKey || '').startsWith('project') ? o.cwd : '') : [];
  const dataDir = o.pluginRoot && o.homeDir
    ? PluginParts.partsOf(o.homeDir, { plugin: o.pluginName || '', id: o.pluginId || '', root: o.pluginRoot }, 'personal', o.cwd).dataDir : '';
  const resolve = (v) => {
    if (typeof v !== 'string') return v;
    let out = effRoot ? resolveRoot(v, effRoot) : v;
    if (dataDir) out = out.split('${CLAUDE_PLUGIN_DATA}').join(dataDir).split('$CLAUDE_PLUGIN_DATA').join(dataDir);
    else if (out.includes('CLAUDE_PLUGIN_DATA')) report.degraded.push(label + '：用了 ${CLAUDE_PLUGIN_DATA} 但找不到這個 plugin 的資料目錄（或分不出是哪個），變數沒有代入');
    if (out.includes('${user_config.')) {
      const sub = PluginParts.substituteUserConfig(out, userCfg);
      out = sub.text;
      for (const k of sub.missing) report.degraded.push(label + '：userConfig「' + k + '」是敏感值（存在系統憑證庫，看板不讀）或還沒填，${user_config.' + k + '} 沒有代入，server 可能起不來');
    }
    return out;
  };
  // Claude expands ${VAR} / ${VAR:-default} in .mcp.json; the other
  // providers do not (the proxy expands headers at run time, Codex env
  // whole-values forward). Anything left literal is said, never silent.
  const noteVars = (where, values) => {
    for (const v of values || []) {
      if (typeof v === 'string' && /\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/.test(v)
        && !v.includes('CLAUDE_PLUGIN') && !v.includes('user_config.')) {
        report.degraded.push(label + '：' + where + ' 裡的變數引用 ' + word + ' 不會展開，轉過去的是原字串（Claude 會展開，' + word + ' 不會）');
        return;
      }
    }
  };
  const env = strMap(entry.env); let headers = strMap(entry.headers);
  if (env === null || headers === null) { report.skipped.push(label + '：env/headers 裡有不是文字的值，跳過'); return null; }
  for (const k of Object.keys(env)) env[k] = resolve(env[k]);
  if (headers) for (const k of Object.keys(headers)) headers[k] = resolve(headers[k]);
  if (provider === 'gemini') {
    const sec = geminiSecretEnv(name, env, headers, report, o);
    for (const k of Object.keys(env)) env[k] = sec.env[k];
    if (headers) for (const k of Object.keys(headers)) headers[k] = sec.headers[k];
  }
  const timeout = Number.isFinite(entry.timeout) && entry.timeout > 0 ? Math.round(entry.timeout) : undefined;
  if (type === 'stdio') {
    if (!entry.command || typeof entry.command !== 'string') { report.skipped.push(label + '：stdio 型沒有 command，跳過'); return null; }
    const args = entry.args === undefined ? [] : entry.args;
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) { report.skipped.push(label + '：args 不是文字陣列，跳過'); return null; }
    if (entry.headersHelper) report.degraded.push(label + '：stdio 型帶 headersHelper 沒有意義，不帶過去');
    noteVars('command/args/cwd', [entry.command, ...args, entry.cwd].map((v) => (typeof v === 'string' ? resolve(v) : v)));
    if (provider !== 'codex') noteVars('env', Object.values(env));
    if (provider === 'codex') {
      const out = { command: resolve(entry.command) };
      if (args.length) out.args = args.map(resolve);
      const { lit, fwd } = codexEnv(env, label, report);
      if (fwd.length) out.env_vars = fwd;
      if (Object.keys(lit).length) out.env = lit;
      if (entry.cwd) out.cwd = resolve(String(entry.cwd));
      if (timeout) report.degraded.push(label + '：timeout 不帶過去（Codex 的逾時欄位語意不同）');
      return out;
    }
    const out = provider === 'copilot'
      ? { type: 'local', command: resolve(entry.command), args: args.map(resolve), env, tools: ['*'] }
      : { command: resolve(entry.command), args: args.map(resolve), env };
    if (entry.cwd) out.cwd = resolve(String(entry.cwd));
    if (timeout) out.timeout = timeout;
    return out;
  }
  if (type === 'http' || type === 'sse' || type === 'ws') {
    if (!entry.url || typeof entry.url !== 'string') { report.skipped.push(label + '：' + type + ' 型沒有 url，跳過'); return null; }
    const entryUrl = resolve(entry.url);
    let u = null;
    try { u = new URL(entryUrl); } catch (e) {}
    const schemes = type === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'];
    if (!u || !schemes.includes(u.protocol)) { report.skipped.push(label + '：url 型態跟 ' + type + ' 不合，跳過'); return null; }
    if (u.username || u.password) { report.skipped.push(label + '：url 裡帶帳號密碼，不轉（密鑰不進轉換產物；改用 headers）'); return null; }
    // ?api_key=... in the query is the same secret in a different pocket:
    // the converted config may be a tracked project file.
    for (const k of u.searchParams.keys()) {
      if (SECRET_KEY_RE.test(k) || /^(key|sig|signature)$/i.test(k)) {
        report.skipped.push(label + '：url 的 query 帶密鑰參數（' + k + '），不轉（密鑰不進轉換產物；改用 headers）'); return null;
      }
    }
    // Through the board's stdio bridge (phase 4) when the provider cannot
    // speak the transport or run the headersHelper itself.
    const needProxy = type === 'ws' || (type === 'sse' && provider === 'codex')
      || (!!entry.headersHelper && provider !== 'codex');
    if (needProxy) {
      if (!o.homeDir) { report.skipped.push(label + '：要走看板 proxy 但不知道看板資料夾，跳過'); return null; }
      const spec = { provider, name, type, url: entryUrl, scope: o.scopeKey || 'personal' };
      if (Object.keys(headers).length) spec.headers = headers;
      if (entry.headersHelper) {
        spec.headersHelper = shellResolve(String(entry.headersHelper), { CLAUDE_PLUGIN_ROOT: effRoot || null, CLAUDE_PLUGIN_DATA: dataDir || null });
        if (spec.headersHelper.includes('${user_config.')) report.degraded.push(label + '：headersHelper 是 shell 指令，userConfig 值不代入指令字串（值裡的特殊字元會改變指令），${user_config.*} 原樣留著、可能跑不起來');
      }
      const specFile = writeMcpSpec(o.homeDir, spec, report, o.dry);
      if (!specFile) return null;
      (report.proxy = report.proxy || []).push(label + '：' + (type === 'ws' ? 'ws 三家都不支援' : type === 'sse' && provider === 'codex' ? 'Codex 沒有 SSE' : 'headersHelper ' + word + ' 不能自己跑')
        + '，由看板 stdio proxy 橋接（proxy 是 ' + word + ' 的子程序，' + word + ' 結束它就結束，不留孤兒；'
        + (entry.headersHelper ? 'headersHelper 由 proxy 啟動時執行、認證被拒時重跑一次，產生的 headers 可能過期，過期會連不上並在 stderr 說明；' : '')
        + 'url／headers 只存在看板 state 的 0600 spec 檔，不進 ' + word + ' 設定也不進報告）');
      const proxyFile = statePaths(o.homeDir).mcpProxyFile;
      if (provider === 'codex') {
        const out = { command: 'node', args: [proxyFile, specFile] };
        const { lit, fwd } = codexEnv(env, label, report);
        if (fwd.length) out.env_vars = fwd;
        if (Object.keys(lit).length) out.env = lit;
        if (entry.cwd) out.cwd = resolve(String(entry.cwd));
        if (timeout) report.degraded.push(label + '：timeout 不帶過去（Codex 的逾時欄位語意不同）');
        return out;
      }
      const out = provider === 'copilot'
        ? { type: 'local', command: 'node', args: [proxyFile, specFile], env, tools: ['*'] }
        : { command: 'node', args: [proxyFile, specFile], env };
      if (entry.cwd) out.cwd = resolve(String(entry.cwd));
      if (timeout) out.timeout = timeout;
      return out;
    }
    if (provider === 'codex') {
      const out = { url: entryUrl };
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
      if (entry.headersHelper) {
        out.http_headers_helper = shellResolve(String(entry.headersHelper), { CLAUDE_PLUGIN_ROOT: effRoot || null, CLAUDE_PLUGIN_DATA: dataDir || null });
        if (out.http_headers_helper.includes('${user_config.')) report.degraded.push(label + '：headersHelper 是 shell 指令，userConfig 值不代入指令字串，${user_config.*} 原樣留著、可能跑不起來');
      }
      if (timeout) report.degraded.push(label + '：timeout 不帶過去（Codex 的逾時欄位語意不同）');
      return out;
    }
    noteVars('url', [entryUrl]);
    if (provider !== 'codex') noteVars('headers', Object.values(headers));
    if (provider === 'copilot') {
      const out = { type, url: entryUrl, headers, tools: ['*'] };
      if (timeout) out.timeout = timeout;
      return out;
    }
    const out = type === 'http' ? { httpUrl: entryUrl, headers } : { url: entryUrl, headers };
    if (timeout) out.timeout = timeout;
    return out;
  }
  report.skipped.push(label + '：型態「' + (entry.type || '?') + '」不認得，跳過');
  return null;
}
// Sources: user / project / local scope, plus plugin-declared servers
// (personal plugins and this project's plugins, phase 4). Local scope
// (~/.claude.json projects[<cwd>]) is private to this folder: it crosses
// only into destinations the board git-excludes, never into a tracked or
// shared file (syncMcp decides, per provider).
// A map field (mcpServers, env, lspServers ...) that is there but is not a
// plain object - a list, a string, null - is unreadable, never empty: empty
// would delete everything converted from it last sync (review 2026-12-20:
// a personal mcpServers of [] removed the board's Gemini/Copilot entries).
const badMap = (v) => v !== undefined && (!v || typeof v !== 'object' || Array.isArray(v));
function mcpSources(homeDir, cwd, report) {
  const userFile = path.join(homeDir, '.claude.json');
  const user = readJsonState(userFile);
  const serversOf = (obj) => (obj && obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers) ? obj.mcpServers : {});
  if (user.state === 'ok' && badMap(user.obj.mcpServers)) {
    user.state = 'bad';
    report.skipped.push('MCP 個人（' + userFile + '）：mcpServers 不是物件，個人 MCP 這次不轉、已轉的條目不刪');
  }
  const out = {
    user: { state: user.state, file: userFile, servers: user.state === 'ok' ? serversOf(user.obj) : {} },
    project: { state: 'absent', file: cwd ? path.join(cwd, '.mcp.json') : '', servers: {} },
    local: { state: 'absent', file: userFile, servers: {} },
    pluginUser: [], pluginProject: [],
  };
  if (user.state === 'bad' && !user.obj) report.skipped.push('MCP 個人（' + userFile + '）：檔案讀不懂，個人 MCP 這次不轉，原檔不動');
  if (cwd && user.obj) {
    const local = user.obj.projects && user.obj.projects[cwd] && user.obj.projects[cwd].mcpServers;
    if (local && typeof local === 'object' && !Array.isArray(local)) out.local = { state: 'ok', file: userFile, servers: local };
    else if (local !== undefined) {
      // Unreadable is not absent: treating a malformed local scope as empty
      // would delete its converted entries (review #29).
      out.local = { state: 'bad', file: userFile, servers: {} };
      report.skipped.push('MCP 本機專案（' + userFile + '）：mcpServers 不是物件，本機 MCP 這次不轉、已轉的條目不刪');
    }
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
  // A plugin MCP file that exists but does not parse is 'bad', not empty:
  // empty would delete the entries converted from it last sync (#29).
  const pluginServers = (root) => {
    const mcpFile = readJsonState(path.join(root, '.mcp.json'));
    if (mcpFile.state === 'bad') return { servers: {}, bad: true };
    if (mcpFile.state === 'ok' && badMap(mcpFile.obj.mcpServers)) return { servers: {}, bad: true };
    let servers = mcpFile.state === 'ok' ? serversOf(mcpFile.obj) : {};
    if (!Object.keys(servers).length) {
      const manifest = readJsonState(path.join(root, '.claude-plugin', 'plugin.json'));
      if (manifest.state === 'bad' && mcpFile.state !== 'ok') return { servers: {}, bad: true };
      if (manifest.state === 'ok' && badMap(manifest.obj.mcpServers)) return { servers: {}, bad: true };
      if (manifest.state === 'ok') servers = serversOf(manifest.obj);
    }
    return { servers, bad: false };
  };
  const withoutChannels = (p, servers) => {
    // A channel's MCP server is run by the board for push notifications;
    // also registering it with the provider would double-run it (port
    // fights, duplicate side effects). Its reply tools are the cost, said
    // in the channel ledger row.
    const chans = PluginParts.manifestOf(p.root).channels;
    if (!Array.isArray(chans)) return servers;
    let chanOn = false;
    try { const st = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8'));
      chanOn = st.channelsEnabled === true || (Array.isArray(st.allowedChannelPlugins) && st.allowedChannelPlugins.some((x) => x === p.id || (!String(x).includes('@') && x === p.plugin))); } catch (e) {}
    if (!chanOn) return servers;   // board not running it: tools still convert
    const names = new Set(chans.filter((c) => c && c.server && servers[c.server] && servers[c.server].command && !servers[c.server].disabled).map((c) => c.server));
    return Object.fromEntries(Object.entries(servers).filter(([n]) => !names.has(n)));
  };
  // A project server the user rejected in Claude (disabledMcpjsonServers)
  // must not come back to life on another provider.
  out.disabledProject = new Set();
  for (const f of [path.join(homeDir, '.claude', 'settings.json'),
    ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])]) {
    const j = readJsonState(f);
    const list = j.state === 'ok' && j.obj.disabledMcpjsonServers;
    if (Array.isArray(list)) for (const n of list) if (typeof n === 'string') out.disabledProject.add(n);
  }
  const roots = partsRoots(homeDir, cwd);
  for (const p of roots.personalAll.filter((x) => !x.projectEnabled)) {
    const got = pluginServers(p.root);
    if (got.bad) { out.pluginUserBad = true; report.skipped.push('MCP plugin「' + p.plugin + '」：宣告檔讀不懂，個人 MCP 這次不轉、已轉的條目不刪'); continue; }
    const servers = withoutChannels(p, got.servers);
    if (Object.keys(servers).length) out.pluginUser.push({ plugin: p.plugin, id: p.id || '', root: p.root, servers });
  }
  if (cwd) for (const p of roots.project.concat(roots.personalAll.filter((x) => x.projectEnabled))) {
    const got = pluginServers(p.root);
    if (got.bad) { out.pluginProjectBad = true; report.skipped.push('MCP 專案 plugin「' + p.plugin + '」：宣告檔讀不懂，專案 MCP 這次不轉、已轉的條目不刪'); continue; }
    const servers = withoutChannels(p, got.servers);
    if (Object.keys(servers).length) out.pluginProject.push({ plugin: p.plugin, id: p.id || '', root: p.root, servers });
  }
  return out;
}
let sharedWriteGuard = null;   // (dest) -> bool, set per sync for project dests
function parentEscapes(cwd, dest) {
  if (!cwd) return false;
  try {
    const rc = fs.realpathSync(cwd);
    let dir = path.dirname(path.resolve(dest));
    while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
    const rd = fs.realpathSync(dir);
    return !(rd === rc || rd.startsWith(rc + path.sep));
  } catch (e) { return false; }
}
function writeSharedFile(dest, content, hadFile) {
  if (sharedWriteGuard && sharedWriteGuard(dest)) throw new Error('目的地父目錄是連結到專案外，不寫出去');
  try { if (fs.lstatSync(dest).isSymbolicLink()) throw new Error('目的地本身是連結，不寫出去'); } catch (e) { if (e.message.includes('連結')) throw e; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (hadFile && !fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
  let mode = 0o600;   // env/headers may hold secrets: a new file starts private
  try { mode = fs.statSync(dest).mode & 0o777; } catch (e) {}
  const tmp = dest + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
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
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
  for (const [name, entry] of Object.entries(desired)) {
    if (has(existing, name)) {
      if (has(prevNames, name) && entryHash(existing[name]) === prevNames[name]) {
        next[name] = entry; names[name] = entryHash(entry);
      } else if (stable(existing[name]) === stable(entry)) {
        report.mcp.converted.push(provider + ' ' + scopeLabel + ' ' + name + '（那邊已經有一模一樣的，不接管）');
      } else {
        report.skipped.push('MCP ' + scopeLabel + '「' + name + '」→ ' + MCP_WORD[provider] + '：' + dest + ' 裡已經有同名的（手寫或改過），不覆寫，跳過');
      }
    } else { next[name] = entry; names[name] = entryHash(entry); }
  }
  for (const name of Object.keys(prevNames)) {
    if (has(desired, name) || !has(existing, name)) continue;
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
// A verify's MCP seed with no owner on record (2026-12-23): found in a real
// ~/.codex/config.toml, left by an earlier verify whose ownership entry was
// gone. Sync then treats it as the user's own - never taken away, and the next
// verify's MCP check passes on it without the conversion writing anything.
// Taken only when it is exactly what the conversion of the seed writes; the
// sync's own removal does the comparing. -> the files it was taken from
function removeMcpSeed(homeDir, name, seed) {
  const gone = []; gone.errors = [];   // a seed that could not be taken away is said, not silent (review 2026-12-24)
  for (const [provider, dest] of [['codex', path.join(homeDir, '.codex', 'config.toml')],
    ['copilot', path.join(homeDir, '.copilot', 'mcp-config.json')], ['gemini', geminiSettings(homeDir)]]) {
    if (!fs.existsSync(dest)) continue;
    const report = { mcp: { converted: [], native: [] }, skipped: [], degraded: [], proxy: [], errors: [], synced: [], unchanged: [] };
    const entry = convertMcp(name, seed, provider, '個人', report, { homeDir, dry: true });
    // the seed as a key/table, not a substring of somebody else's name
    const present = () => { try { const t = fs.readFileSync(dest, 'utf8');
      return new RegExp('\\[mcp_servers\\.' + name + '(\\.|\\])|"' + name + '"\\s*:').test(t); } catch (e) { return false; } };
    if (entry) {
      if (provider === 'codex') syncMcpToml(dest, {}, { [name]: sha1(mcpTomlBlock(name, entry)) }, '個人', report);
      else syncMcpJson(dest, {}, { [name]: entryHash(entry) }, provider, '個人', report);
    }
    if (report.synced.length && !present()) gone.push(dest);
    for (const e of report.errors) gone.errors.push(dest + '：' + e);
    // still there after the attempt (edited since, a shape the sync will
    // not touch, a duplicate table): the next verify could pass on this
    // leftover alone - said, and the verify refuses to run on it
    if (present()) gone.errors.push(dest + ' 裡驗證種子「' + name + '」還在，拿不掉（內容跟看板寫的不一樣，看板不動它）；下一次驗證的 MCP 檢查可能靠它假通過，先手動拿掉再驗');
  }
  return gone;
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
// A TOML key path compared as its parts, never joined with dots: [mcp_servers."a.b"] and [mcp_servers.a.b] are
// different tables, and a quoted "skills.bundled" is not [skills.bundled] (review 2026-12-22).
const tomlPathKey = (parts) => JSON.stringify(parts || []);
// A dotted key as TOML reads it, every part a string (review 2026-12-22): a bare key is its own text (1, true and
// 1e2 are names, not numbers - [a.1] and [a."1"] are one table), a "basic" key honours its escapes (\" does not
// end it), a 'literal' key is taken as written; whitespace around the dots is not part of a key.
function tomlKeyPath(h) {
  const parts = [], n = h.length;
  let i = 0;
  const blank = () => { while (i < n && (h[i] === ' ' || h[i] === '\t')) i++; };
  for (;;) {
    blank();
    if (h[i] === '"') {
      let j = i + 1;
      while (j < n && h[j] !== '"') j += h[j] === '\\' ? 2 : 1;
      const raw = h.slice(i, j + 1);
      let key; try { key = parseJson(raw); } catch (e) { key = raw.slice(1, -1); }   // (\U escapes are not JSON)
      parts.push(String(key)); i = j + 1;
    } else if (h[i] === "'") {
      let j = h.indexOf("'", i + 1); if (j < 0) j = n;
      parts.push(h.slice(i + 1, j)); i = j + 1;
    } else {
      let j = i;
      while (j < n && h[j] !== '.' && h[j] !== ' ' && h[j] !== '\t') j++;
      parts.push(h.slice(i, j)); i = j;
    }
    blank();
    if (i < n && h[i] === '.') { i++; continue; }
    return parts;
  }
}
// A key = value line split where TOML splits it: the first = outside a quoted key. null when it is not one.
function tomlKeyValue(line) {
  let q = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '\\' && q === '"') i++; else if (ch === q) q = ''; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if (ch === '=') return { key: line.slice(0, i), value: tomlStripComment(line.slice(i + 1)).trim() };
  }
  return null;
}
// A value with its trailing comment taken off (a # inside a string stays).
function tomlStripComment(v) {
  let q = '';
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    if (q) { if (ch === '\\' && q === '"') i++; else if (ch === q) q = ''; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if (ch === '#') return v.slice(0, i);
  }
  return v;
}
// The parts of a one-line inline table { a = 1, b.c = { d = 2 } }, split at its own commas.
function tomlInlineEntries(v) {
  const t = v.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return [];
  const inner = t.slice(1, -1), out = [];
  let q = '', depth = 0, from = 0;
  for (let i = 0; i <= inner.length; i++) {
    const ch = inner[i];
    if (i < inner.length && q) { if (ch === '\\' && q === '"') i++; else if (ch === q) q = ''; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (i === inner.length || (ch === ',' && depth === 0)) {
      const kv = tomlKeyValue(inner.slice(from, i)); if (kv) out.push(kv);
      from = i + 1;
    }
  }
  return out;
}
// The raw value text a TOML text gives a key path, or undefined (review 2026-12-22): a [table] header, dotted keys
// and inline tables are one path, as TOML reads them - [skills] max_context_tokens = 1, skills.max_context_tokens = 1,
// skills = { max_context_tokens = 1 } and [profiles.p] skills.max_context_tokens = 1 are all found, never one regex
// per shape. Arrays of tables are not a single value and are not looked into.
function tomlLookup(text, want) {
  const W = tomlPathKey(want);
  const find = (at, value) => {
    const k = tomlPathKey(at);
    if (k === W) return value;
    if (W.startsWith(k.slice(0, -1) + ',')) for (const kv of tomlInlineEntries(value)) {
      const hit = find(at.concat(tomlKeyPath(kv.key)), kv.value); if (hit !== undefined) return hit;
    }
    return undefined;
  };
  for (const seg of tomlSegments(text || '')) {
    if (seg.array) continue;
    for (let n = 0; n < (seg.codeIdx || []).length; n++) {
      if (seg.header && seg.codeIdx[n] === 0) continue;   // the header line itself
      const line = seg.codeLines[n].trim();
      if (!line || line.startsWith('#')) continue;
      const kv = tomlKeyValue(line); if (!kv) continue;
      const hit = find(seg.parts.concat(tomlKeyPath(kv.key)), kv.value);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}
// A string value as text ('literal', "basic" with escapes), else undefined.
const tomlStr = (v) => {
  if (v === undefined) return undefined;
  if (/^'''[^]*'''$/.test(v)) return v.slice(3, -3);   // one-line multiline strings too (review 2026-12-22)
  if (/^'[^']*'$/.test(v)) return v.slice(1, -1);
  if (/^"""[^]*"""$/.test(v)) v = '"' + v.slice(3, -3).replace(/"/g, '\\"') + '"';
  try { const x = JSON.parse(v); return typeof x === 'string' ? x : undefined; } catch (e) { return undefined; }
};
function tomlSegments(text) {
  const lines = String(text).split('\n');
  const segs = [{ header: null, lines: [], codeLines: [], codeIdx: [] }];
  let inMulti = '';   // a triple-quoted multiline string: its lines are content, never headers
  let depth = 0;      // [ ] depth of a multiline array/inline value
  for (const line of lines) {
    const wasMulti = !!inMulti;
    if (!inMulti && depth === 0) {
      // (#[^\r]* and \r?: a CRLF file splits on \n and keeps the \r, which . does not match - a header with a
      // comment in a Notepad-saved config was refused as unreadable, review 2026-12-22)
      const arr = /^\s*\[\[([^\]]+)\]\]\s*(#[^\r]*)?\r?$/.exec(line);
      const m = arr || /^\s*\[([^\]]+)\]\s*(#[^\r]*)?\r?$/.exec(line);
      if (m) { segs.push({ header: m[1].trim(), array: !!arr, lines: [line], codeLines: [line], codeIdx: [0] }); continue; }
      // A line starting with [ that is not a whole header is an array value
      // (or already-invalid TOML); it is content, not a reason to refuse
      // the whole file - [[array]] tables and nested arrays are ordinary
      // config.toml, and refusing them blocked every MCP/settings edit.
    }
    segs[segs.length - 1].lines.push(line);
    // codeIdx: which lines are code, not multiline-string content - a
    // key-shaped line inside a string is content, never a hand-written
    // key to respect or a board line to remove (red-blue 2026-12-22)
    if (!wasMulti) { segs[segs.length - 1].codeLines.push(line); segs[segs.length - 1].codeIdx.push(segs[segs.length - 1].lines.length - 1); }
    // A comment line is never code: a triple quote or bracket inside it
    // must not swallow the tables after it (red team 2026-12-22).
    if (!inMulti && /^\s*#/.test(line)) continue;
    // Track multiline strings and bracket depth for the next line.
    let rest = line;
    for (;;) {
      if (inMulti) {
        const end = rest.indexOf(inMulti);
        if (end < 0) { rest = ''; break; }
        rest = rest.slice(end + 3); inMulti = '';
        continue;
      }
      // the next triple quote that is code: not inside a one-line string, not after a # (a comment's """ opens
      // nothing, review 2026-12-22)
      let at = -1;
      for (let i = 0; i < rest.length; i++) {
        const ch = rest[i];
        if (rest.startsWith('"""', i) || rest.startsWith("'''", i)) { at = i; break; }
        if (ch === '#') break;
        if (ch === '"') { i++; while (i < rest.length && rest[i] !== '"') { if (rest[i] === '\\') i++; i++; } }
        else if (ch === "'") { i++; while (i < rest.length && rest[i] !== "'") i++; }
      }
      if (at < 0) break;
      inMulti = rest.slice(at, at + 3);
      rest = rest.slice(at + 3);
    }
    if (!inMulti) {
      // (#.* without $: in a CRLF file the line ends in \r, which . does not match - a [ in a comment then
      // counted as an open array and swallowed every table after it, review 2026-12-22)
      const code = rest.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*/, '');
      for (const ch of code) { if (ch === '[') depth++; else if (ch === ']') depth = Math.max(0, depth - 1); }
    }
  }
  // The split's trailing '' is the file's final newline, not a blank line in
  // the last segment - kept there, every rewrite would grow the file by one.
  const last = segs[segs.length - 1];
  if (last.lines.length && last.lines[last.lines.length - 1] === '') {
    last.lines.pop();
    while ((last.codeIdx || []).length && last.codeIdx[last.codeIdx.length - 1] >= last.lines.length) { last.codeIdx.pop(); last.codeLines.pop(); }
  }
  segs.unclosed = inMulti || '';
  segs.depth = depth;
  for (const seg of segs) {
    seg.text = seg.lines.join('\n') + (seg.lines.length ? '\n' : '');
    seg.mcpName = null;
    seg.parts = seg.header ? tomlKeyPath(seg.header) : [];
    if (seg.header) {
      const parts = seg.parts;
      if (parts[0] === 'mcp_servers' && parts.length >= 2) seg.mcpName = String(parts[1]);
      seg.bareMcp = parts.length === 1 && parts[0] === 'mcp_servers';
    }
  }
  return segs;
}

// A conservative TOML syntax check before editing config.toml (review #29):
// duplicate tables/keys, an unclosed multiline string or array, or a line
// that is neither a header, a key=value, a comment nor a continuation means
// the file is already invalid (or a shape we cannot prove safe) - editing it
// anyway would bury the user's error under our entries. Returns '' or why.
function tomlSyntaxError(text) {
  const segs = tomlSegments(text || '');
  if (segs.unclosed) return '有多行字串沒有關閉';
  if (segs.depth !== 0) return '有陣列／inline table 沒有關閉';
  // [[name]] is an array of tables: each one adds an element, so the same
  // header again is legal TOML (review 2026-12-20: it was refused as a
  // repeated table, and with it every MCP/settings edit of the file). Its
  // sub-tables ([name.x]) belong to the latest element and may come again
  // under the next one. A plain [name] and a [[name]] for the same name, or
  // a plain table twice, is still an error.
  const tables = new Set(), arrays = new Set();
  const defined = new Set();   // full key paths outside arrays of tables: one written twice in any spelling is an error
  const byDots = new Set();    // tables a dotted key made (a.b.c = 1 makes a and a.b): a [header] for one later is a repeat
  for (const seg of segs) {
    if (seg.header) {
      const norm = tomlPathKey(seg.parts);   // ["skills"] and [skills] are the same table, ["a.b"] and [a.b] are not
      if (seg.array) {
        if (tables.has(norm)) return '表 [' + seg.header + '] 和陣列表 [[' + seg.header + ']] 重複定義';
        arrays.add(norm);
        for (const t of [...tables]) if (t.startsWith(norm.slice(0, -1) + ',')) tables.delete(t);   // a new element: its sub-tables start over
      } else {
        if (tables.has(norm) || arrays.has(norm) || byDots.has(norm)) return '表 [' + seg.header + '] 重複定義';
        tables.add(norm);
      }
    }
    const keys = new Set();
    let cont = 0;   // bracket depth of a multiline value within this table
    for (const rawLine of seg.codeLines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (seg.header && line === seg.lines[0].trim()) continue;
      if (cont > 0) {
        // a comment on a continuation line is no bracket either - the same as tomlSegments (review 2026-12-22)
        const code = line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*/, '');
        for (const ch of code) { if (ch === '[' || ch === '{') cont++; else if (ch === ']' || ch === '}') cont--; }
        continue;
      }
      const m = /^([A-Za-z0-9_-]+|"[^"]+"|'[^']+')(\s*\.\s*([A-Za-z0-9_-]+|"[^"]+"|'[^']+'))*\s*=\s*(\S[\s\S]*)?$/.exec(line);
      if (!m || m[4] === undefined) return '有一行看不懂的 TOML：' + line.slice(0, 60);
      // the key as TOML reads it: "skills".max_context_tokens and skills.max_context_tokens are one key (review 2026-12-22)
      // (split where TOML splits: an = inside a quoted key is part of the key, review 2026-12-22)
      const keyText = (tomlKeyValue(line) || { key: line.slice(0, line.indexOf('=')) }).key, keyParts = tomlKeyPath(keyText.trim());
      const key = tomlPathKey(keyParts), shown = keyText.replace(/\s+/g, '');
      if (keys.has(key)) return '鍵 ' + shown + ' 在同一張表裡重複定義';
      keys.add(key);
      const segKey = tomlPathKey(seg.parts);
      const inArray = seg.array || [...arrays].some((a) => segKey === a || segKey.startsWith(a.slice(0, -1) + ','));
      if (!inArray) {
        const full = tomlPathKey(seg.parts.concat(keyParts));
        if (defined.has(full)) return '鍵 ' + shown + ' 重複定義';
        defined.add(full);
        for (let k = 1; k < keyParts.length; k++) byDots.add(tomlPathKey(seg.parts.concat(keyParts.slice(0, k))));
      }
      const code = String(m[4]).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*/, '');   // (CRLF: see tomlSegments)
      for (const ch of code) { if (ch === '[' || ch === '{') cont++; else if (ch === ']' || ch === '}') cont--; }
      if (cont < 0) return '括號對不起來';
    }
    if (cont !== 0) return '有陣列／inline table 沒有關閉';
  }
  return '';
}
function syncMcpToml(dest, desired, prevNames, scopeLabel, report) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {
    if (e && e.code !== 'ENOENT') {
      report.skipped.push('MCP → Codex（' + dest + '）：目的地讀不到，MCP 沒有寫進去，原檔不動');
      return { names: prevNames, kept: true };
    }
  }
  const segs = tomlSegments(text || '');
  const syntax = tomlSyntaxError(text || '');
  if (syntax || !segs || segs.some((s) => s.bareMcp) || segs.some((s) => s.codeLines.some((l) => /^\s*mcp_servers\s*=/.test(l)))) {
    report.skipped.push('MCP → Codex（' + dest + '）：config.toml ' + (syntax ? '語法有問題（' + syntax + '）' : '的形狀看板不敢安全編輯（inline mcp_servers 或讀不懂的表頭）') + '，MCP 沒有寫進去，原檔不動');
    return { names: prevNames, kept: true };
  }
  // CRLF config.toml (Windows editors): the board's own block must hash
  // the same as when it was written with LF, or it reads as hand-edited
  // and never updates or deletes again.
  // Comments after a server's last key belong to what follows, not to it: the
  // board's own "skill 描述預算" comment above [skills] was counted into the
  // last server's block, which then read as hand-edited and was never updated
  // or taken away again (2026-12-23). They are a segment of their own here.
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (!s.mcpName) continue;
    let end = s.lines.length;
    while (end > 1 && /^\s*(#.*)?$/.test(s.lines[end - 1].replace(/\r$/, ''))) end--;
    const trail = s.lines.slice(end);
    // (an unclosed string cannot get here: tomlSyntaxError refused it; a closed one ends on a line with its quotes)
    if (!trail.some((l) => /^\s*#/.test(l))) continue;
    s.lines = s.lines.slice(0, end); s.text = s.lines.join('\n') + '\n';
    segs.splice(i + 1, 0, { header: null, lines: trail, codeLines: [], codeIdx: [], parts: [], mcpName: null, text: trail.join('\n') + '\n' });
  }
  const blockOf = (name) => segs.filter((s) => s.mcpName === name).map((s) => s.text).join('').replace(/\r\n/g, '\n');
  const names = {};
  const drop = new Set(), insertAt = new Map();   // segment index -> block text
  const append = [];
  for (const [name, entry] of Object.entries(desired)) {
    const block = mcpTomlBlock(name, entry);
    const existing = blockOf(name);
    if (existing) {
      if (Object.prototype.hasOwnProperty.call(prevNames, name) && sha1(existing.trim() + '\n') === prevNames[name]) {   // trailing blank separators belong to the next append, not the block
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
    if (Object.prototype.hasOwnProperty.call(desired, name)) continue;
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
    const badOut = tomlSyntaxError(out);
    if (badOut) {
      report.skipped.push('MCP → Codex（' + dest + '）：編輯後 config.toml 語法會壞（' + badOut + '），沒有寫進去，原檔不動');
      return { names: prevNames, kept: true };
    }
    try { writeSharedFile(dest, out, text !== null); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return { names: prevNames, kept: true }; }
  } else if (Object.keys(desired).length) report.unchanged.push(dest);
  return { names };
}
// Run MCP for the target provider(s). prevMcp is the manifest's ownership
// map; returns the new one (other providers'/folders' entries retained).
const MCP_ENV_BEGIN = '# ' + MARK + ': mcp env begin (generated from Claude MCP env - edit there, not here)';
const MCP_ENV_END = '# ' + MARK + ': mcp env end';
function stripBlock(text, begin, end, knownKeys) {
  const lines = String(text || '').split('\n');
  const out = [];
  let block = null;
  for (const line of lines) {
    if (line.trim() === begin && !block) { block = []; continue; }
    if (line.trim() === end && block) {
      // Only strip a block whose lines are all KEY=value assignments: a
      // hand-written file that copied the markers keeps its lines (#32).
      if (knownKeys) {
        // Only lines for keys the board itself wrote are removed; a line
        // the user added inside the block is theirs and stays (#32).
        for (const l of block) {
          const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
          if (l.trim() && l.trim() !== '[shell_environment_policy.set]' && !(m && knownKeys.includes(m[1]))) out.push(l);
        }
        block = null;
      } else if (block.every((l) => !l.trim() || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l.trim()) || l.trim() === '[shell_environment_policy.set]')) block = null;
      else { out.push(begin, ...block, line); block = null; }
      continue;
    }
    if (block) block.push(line); else out.push(line);
  }
  if (block) out.push(begin, ...block);
  return out.join('\n');
}
// Gemini MCP secrets into .gemini/.env (0600). A hand-written .env is not
// appended to and never git-excluded by us: the values then live in board
// state and ride board injection (envFor), said in the report.
const mcpEnvStateFile = (homeDir, scopeKey) => path.join(statePaths(homeDir).stateDir, 'mcp-env', sha1(scopeKey).slice(0, 16) + '.json');
// Whose lines are whose in .gemini/.env (2026-12-20 review): the file can hold two blocks the board wrote - this MCP
// block and the settings env block (syncGeminiEnv) - and the user's own lines. The board's lines are told by its own
// begin/end markers AND the keys the manifest records it wrote there (ownership[dest].envKeys here, the settings
// record for the other block), never guessed from "is anything else in the file": the settings block counted as
// hand-written, the file was then treated as the user's, and the second sync took the secrets out of it.
// A .env with no MCP record is from before keys were recorded: a marked block holding only assignments is the
// board's (taken whole, as before); from then on the record decides.
function writeMcpSecrets(homeDir, cwd, report, ownership, prevSettings) {
  ownership = ownership || {}; prevSettings = prevSettings || {};
  const secrets = report._mcpSecrets || [];
  delete report._mcpSecrets;
  const hold = report._mcpHold || new Set();
  delete report._mcpHold;
  const byScope = new Map();
  for (const x of secrets) {
    if (!byScope.has(x.scopeKey)) byScope.set(x.scopeKey, {});
    byScope.get(x.scopeKey)[x.key] = x.value;
  }
  const scopes = [['personal', path.join(homeDir, '.gemini', '.env')],
    ...(cwd ? [['project:' + cwdKey(cwd),
      path.join(cwd, '.gemini', '.env')]] : [])];
  for (const [scopeKey, dest] of scopes) {
    // the scope's source could not be read: its .env lines and board-state copy stay exactly as they are
    if (hold.has(scopeKey)) continue;
    const env = byScope.get(scopeKey) || {};
    let text = null;
    try { text = fs.readFileSync(dest, 'utf8'); } catch (e) { if (e && e.code !== 'ENOENT') continue; }
    const rec = ownership[dest];
    const base = stripBlock(text || '', MCP_ENV_BEGIN, MCP_ENV_END, rec && Array.isArray(rec.envKeys) ? rec.envKeys : null);
    // the user's part: what is left once the settings env block's own lines are out too
    const hand = stripMarkedBlock(base, ownedEnvKeys(prevSettings[dest])).trim() !== '';
    const own = (keys) => {
      if (keys.length || rec) ownership[dest] = { provider: 'gemini', scope: scopeKey === 'personal' ? 'user' : 'project', envKeys: keys };
    };
    const tracked = cwd && scopeKey !== 'personal' && gitTracked(gitInfo(cwd), dest);
    const stateFile = mcpEnvStateFile(homeDir, scopeKey);
    if (Object.keys(env).length && (hand || tracked)) {
      // Board state + injection instead of touching the user's .env.
      try {
        const dir = path.dirname(stateFile);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = stateFile;
        const tmp = file + '.tmp-' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(env) + '\n', { mode: 0o600 });
        fs.renameSync(tmp, file);
        try { fs.chmodSync(file, 0o600); } catch (e) {}
      } catch (e) {}
      report.degraded.push('MCP → Gemini：' + dest + (tracked ? ' 已被 git 追蹤' : ' 是手寫的')
        + '，secret 不寫進去也不把它 git 排除；值放看板 state（0600），看板開的 Gemini 對話會注入，終端機自己開的要自己設這幾個變數');
      // A block of ours already in that file (written before it became
      // hand-written/tracked, or in the old shared-name format) still comes
      // out: it is the board's own marked lines - secrets - and nothing else.
      if (text !== null && base !== text) {
        try { writeSharedFile(dest, base, true); try { fs.chmodSync(dest, 0o600); } catch (e) {} report.synced.push(dest); own([]); }
        catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
      } else own([]);
      continue;
    }
    // Not (or no longer) held in board state: a copy left there from an
    // earlier sync is a secret of a server that may be gone (review
    // 2026-12-20: it stayed, and was still injected).
    try { fs.rmSync(stateFile, { force: true }); } catch (e) {}
    let out = base;
    if (Object.keys(env).length) {
      const block = MCP_ENV_BEGIN + '\n'
        + Object.keys(env).sort().map((k) => k + '=' + JSON.stringify(env[k])).join('\n')
        + '\n' + MCP_ENV_END + '\n';
      if (out && !out.endsWith('\n')) out += '\n';
      out += block;
    }
    if (out !== (text || '')) {
      try {
        if (!out.trim() && text !== null && !hand) { fs.rmSync(dest, { force: true }); own([]); continue; }
        writeSharedFile(dest, out, text !== null);
        try { fs.chmodSync(dest, 0o600); } catch (e) {}
        report.synced.push(dest);
        own(Object.keys(env).sort());
      } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
    } else own(Object.keys(env).sort());
  }
}
function syncMcp(homeDir, cwd, want, report, prevMcp, planned, prevSettings) {
  const sources = mcpSources(homeDir, cwd, report);
  const ownership = Object.assign({}, prevMcp || {});
  // The server list for one destination, in claim order: the scope's own
  // servers first (local before project, Claude's precedence), then plugin
  // servers. A name collision renames (plugin- prefix, then -2) and is
  // reported - two servers never silently become one (phase 4).
  const listFor = (scope, includeLocal) => {
    const list = [];
    const add = (servers, label, plugin, root, id) => {
      for (const [name, entry] of Object.entries(servers || {})) list.push({ name, entry, label, plugin: plugin || '', root: root || '', id: id || '' });
    };
    if (scope === 'user') {
      if (sources.user.state === 'bad' || sources.pluginUserBad) return null;
      add(sources.user.servers, '個人');
      for (const p of sources.pluginUser) add(p.servers, 'plugin「' + p.plugin + '」', p.plugin, p.root, p.id);
    } else {
      if (sources.project.state === 'bad' || sources.pluginProjectBad) return null;
      if (includeLocal && sources.local.state === 'bad') return null;
      if (includeLocal) add(sources.local.servers, '本機專案');
      for (const [name, entry] of Object.entries(sources.project.servers || {})) {
        if (sources.disabledProject && sources.disabledProject.has(name)) {
          report.skipped.push('MCP 專案「' + name + '」：在 Claude 的 disabledMcpjsonServers 裡（你拒絕過），不轉過去復活');
          continue;
        }
        list.push({ name, entry, label: '專案', plugin: '', root: '', id: '' });
      }
      for (const p of sources.pluginProject) add(p.servers, '專案 plugin「' + p.plugin + '」', p.plugin, p.root, p.id);
    }
    return list;
  };
  const desiredFor = (provider, scope, includeLocal) => {
    const list = listFor(scope, includeLocal);
    if (list === null) return null;   // unknown: leave destinations exactly as they are
    // A plugin's LSP config there but unreadable: its bridge entries are this scope's MCP too, so the scope is
    // unknown the same way (2026-12-20 review: the entry was removed and its spec swept).
    if (provider === 'codex' || provider === 'gemini') {
      const badLsp = partsCollect(homeDir, cwd).plugins.filter((x) => x.lspBad && x.scope === (scope === 'user' ? 'personal' : 'project'));
      if (badLsp.length) {
        report.skipped.push('MCP ' + (scope === 'user' ? '個人' : '專案') + ' → ' + MCP_WORD[provider] + '：plugin「' + badLsp.map((x) => x.plugin).join('、')
          + '」的 LSP 設定讀不懂，這個範圍的 MCP（含 LSP 橋接）這次不轉、已轉的條目不刪');
        return null;
      }
    }
    const desired = Object.create(null), used = new Set();
    for (const item of list) {
      const converted = convertMcp(item.name, item.entry, provider, item.label, report,
        { homeDir, cwd, pluginRoot: item.root, pluginName: item.plugin, pluginId: item.id || '',
          scopeKey: scope === 'user' ? 'personal' : 'project:' + cwdKey(cwd || '') });
      if (!converted) continue;
      let outName = item.name;
      if (used.has(outName)) {
        const base = item.plugin ? sanitizeName(item.plugin + '-' + item.name) : item.name;
        outName = base;
        for (let i = 2; used.has(outName); i++) outName = sanitizeName(base.slice(0, 76) + '-' + i);
        report.degraded.push('MCP ' + item.label + '「' + item.name + '」→ ' + MCP_WORD[provider]
          + '：同名 server 已先到，改名叫「' + outName + '」並存');
        (report.mappings = report.mappings || []).push({ kind: 'mcp', from: item.name, to: outName, plugin: item.plugin || '' });
      }
      used.add(outName);
      desired[outName] = converted;
    }
    // LSP servers (2026-12-19): Codex/Gemini have no LSP client, so each
    // Claude-declared language server crosses as an MCP server running the
    // board's LSP bridge. Copilot has native LSP (syncParts), not this.
    if (provider === 'codex' || provider === 'gemini') {
      const parts = partsCollect(homeDir, cwd);
      for (const pl of parts.plugins.filter((x) => x.scope === (scope === 'user' ? 'personal' : 'project'))) {
        for (const l of pl.lsp) {
          if (l.bad || !l.command) continue;
          const root = snapshotPlugin(homeDir, pl.plugin, pl.root, report);
          const deepSub = (v) => {
    if (typeof v === 'string') return sub(v);
    if (Array.isArray(v)) return v.map(deepSub);
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = deepSub(x); return o; }
    return v;
  };
  const sub = (v) => {
            let out = resolveRoot(String(v), root);
            if (pl.dataDir) out = out.split('${CLAUDE_PLUGIN_DATA}').join(pl.dataDir).split('$CLAUDE_PLUGIN_DATA').join(pl.dataDir);
            const r = PluginParts.substituteUserConfig(out, pl.userConfig);
            for (const k of r.missing) report.degraded.push('LSP「' + pl.plugin + ':' + l.name + '」→ ' + MCP_WORD[provider] + '：userConfig「' + k + '」是敏感值或還沒填，沒有代入，server 可能起不來');
            return r.text;
          };
          const spec = { provider, name: pl.plugin + '-' + l.name, type: 'lsp',
            scope: scope === 'user' ? 'personal' : 'project:' + cwdKey(cwd || ''),
            command: sub(l.command), args: l.args.map(sub),
            env: Object.fromEntries(Object.entries(l.env).map(([k, v]) => [k, sub(v)])),
            extensionToLanguage: l.extensionToLanguage,
            initializationOptions: deepSub(l.initializationOptions), settings: deepSub(l.settings),
            cwd: scope === 'user' ? '' : cwd };
          const specFile = writeMcpSpec(homeDir, spec, report, false);
          if (!specFile) continue;
          let outName = sanitizeName('lsp-' + pl.plugin + '-' + l.name);
          if (used.has(outName)) { let i = 2; while (used.has(outName + '-' + i)) i++; outName = outName + '-' + i; }
          used.add(outName);
          desired[outName] = provider === 'codex'
            ? { command: 'node', args: [statePaths(homeDir).lspBridgeFile, specFile] }
            : { command: 'node', args: [statePaths(homeDir).lspBridgeFile, specFile], env: {} };
          (report.proxy = report.proxy || []).push('LSP plugin「' + pl.plugin + '」' + l.name + ' → ' + MCP_WORD[provider]
            + '：這家沒有 LSP client，看板用 MCP 橋接代行（diagnostics/definition/references/hover/document_symbols 五個工具；Claude 的自動診斷注入沒有對應，要它自己呼叫）');
        }
      }
    }
    return desired;
  };
  const run = (provider, scope, dest, kind, includeLocal) => {
    let desired = desiredFor(provider, scope, includeLocal);
    if (desired === null) {
      // Unknown source: the whole set stays as it was - entries (by returning here), and for Gemini the secrets
      // those entries reference too: the .env lines and the board-state copy (writeMcpSecrets holds the scope).
      if (provider === 'gemini') (report._mcpHold = report._mcpHold || new Set()).add(scope === 'user' ? 'personal' : 'project:' + cwdKey(cwd || ''));
      return;
    }
    // A tracked project destination can be committed: an entry still
    // carrying a literal secret (env/header value, --token= arg) stays
    // out of it, exactly like local-scope servers. Gemini's env/header
    // secrets already moved to .env; this catches the rest.
    if (scope === 'project' && cwd && gitTracked(gitInfo(cwd), dest)) {
      const hasSecret = (entry) => {
        for (const bag of [entry && entry.env, entry && entry.headers, entry && entry.http_headers]) {
          if (bag && typeof bag === 'object') for (const [k, v] of Object.entries(bag)) {
            if (typeof v === 'string' && v && SECRET_KEY_RE.test(k) && !v.includes('${')) return true;
          }
        }
        return argsHoldSecret(entry && entry.args);
      };
      const kept = Object.create(null);
      for (const [name, entry] of Object.entries(desired)) {
        if (hasSecret(entry)) {
          report.skipped.push('MCP 專案「' + name + '」→ ' + MCP_WORD[provider] + '：目的地 ' + dest
            + ' 已被 git 追蹤，這條帶 literal secret，不寫進去（會被 commit；改用 ${VAR} 引用）');
        } else kept[name] = entry;
      }
      desired = kept;
    }
    const prev = (ownership[dest] && ownership[dest].names) || {};
    const r = kind === 'toml'
      ? syncMcpToml(dest, desired, prev, scope === 'user' ? '個人' : '專案', report)
      : syncMcpJson(dest, desired, prev, provider, scope === 'user' ? '個人' : '專案', report);
    if (Object.keys(r.names).length || ownership[dest]) ownership[dest] = { provider, scope, names: r.names };
    planned[dest] = { fp: sha1(stable(r.names)), scope: scope === 'user' ? 'home' : 'project', from: 'claude mcp', provider, ...(scope === 'project' && cwd ? { cwd } : {}) };
  };
  // Local-scope servers are private to this folder: they cross only into a
  // destination git does not track (the board git-excludes what it creates
  // there); into a tracked file their env could be committed, so they stay.
  const localOk = (dest, provider) => {
    if (!Object.keys(sources.local.servers).length) return false;
    if (cwd && gitTracked(gitInfo(cwd), dest)) {
      report.skipped.push('MCP 本機專案（' + Object.keys(sources.local.servers).join('、') + '）→ ' + MCP_WORD[provider]
        + '：目的地 ' + dest + ' 已被 git 追蹤，本機私人的設定不寫進去（會被 commit），跳過');
      return false;
    }
    // A pre-existing hand-written destination we do not own: writing local
    // secrets into it would either leave them committable or force us to
    // git-exclude the user's own file - neither is acceptable (#32/#34).
    if (cwd && fs.existsSync(dest) && !(ownership[dest] && Object.keys(ownership[dest].names || {}).length)) {
      report.skipped.push('MCP 本機專案（' + Object.keys(sources.local.servers).join('、') + '）→ ' + MCP_WORD[provider]
        + '：目的地 ' + dest + ' 是手寫的、看板不擁有它，本機私人的設定不寫進去（也不把你的檔案 git 排除），跳過');
      return false;
    }
    return true;
  };
  if (want.codex) {
    run('codex', 'user', path.join(homeDir, '.codex', 'config.toml'), 'toml');
    if (cwd) {
      const dest = path.join(cwd, '.codex', 'config.toml');
      run('codex', 'project', dest, 'toml', localOk(dest, 'codex'));
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Codex：寫進 .codex/config.toml，Codex 只在你信任這個專案後才載入它');
    }
  }
  if (want.copilot) {
    run('copilot', 'user', path.join(homeDir, '.copilot', 'mcp-config.json'), 'json');
    if (cwd && sources.project.state === 'ok') {
      // Native: Copilot reads .mcp.json itself. Still validate each entry so
      // what it cannot use is named, not assumed carried. A ws /
      // headersHelper entry is not native-usable and Copilot has no
      // project MCP file the board may write without widening scope, so
      // those stay named as blocked for this scope (the ledger says why).
      for (const [name, entry] of Object.entries(sources.project.servers)) {
        const t = String((entry && entry.type) || '').toLowerCase();
        if (t === 'ws' || t === 'websocket' || (entry && entry.headersHelper)) {
          report.skipped.push('MCP 專案「' + name + '」→ Copilot：Copilot 自己讀 .mcp.json，但 ' + (t === 'ws' || t === 'websocket' ? 'ws' : 'headersHelper')
            + ' 它用不了，專案層又沒有看板能寫的 Copilot MCP 檔（寫個人層會放大範圍），跳過');
          continue;
        }
        if (convertMcp(name, entry, 'copilot', '專案', report, { homeDir, dry: true })) report.mcp.native.push('copilot 專案 ' + name);
      }
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Copilot：Copilot 自己讀專案的 .mcp.json（不用轉），但資料夾要先信任過才載入');
      for (const p of sources.pluginProject) {
        report.skipped.push('MCP 專案 plugin「' + p.plugin + '」（' + Object.keys(p.servers).join('、')
          + '）→ Copilot：專案層沒有看板能寫的 Copilot MCP 檔（寫個人層會放大範圍），跳過');
      }
      if (Object.keys(sources.local.servers).length) {
        report.skipped.push('MCP 本機專案（' + Object.keys(sources.local.servers).join('、')
          + '）→ Copilot：本機私人的設定不寫進共用的 .mcp.json，專案層也沒有別的 Copilot MCP 檔，跳過');
      }
    }
  }
  if (want.gemini) {
    run('gemini', 'user', geminiSettings(homeDir), 'json');
    if (cwd) {
      const dest = path.join(cwd, '.gemini', 'settings.json');
      run('gemini', 'project', dest, 'json', localOk(dest, 'gemini'));
      if (Object.keys(sources.project.servers).length) report.degraded.push('MCP 專案 → Gemini：寫進 .gemini/settings.json，Gemini 只在信任這個資料夾時才啟動 stdio server');
    }
    writeMcpSecrets(homeDir, cwd, report, ownership, prevSettings || {});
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
// Loader/code-exec variables are never carried or injected: settings env
// is meant for the tools the provider runs, but board injection puts it in
// the provider process itself, where NODE_OPTIONS/LD_PRELOAD would execute
// code before the provider even starts (a cloned project's settings.json
// must not get that reach).
const ENV_BLOCKED = new Set(['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'DYLD_FRAMEWORK_PATH', 'BASH_ENV', 'ENV',
  'PYTHONSTARTUP', 'PYTHONPATH', 'RUBYOPT', 'RUBYLIB', 'PERL5OPT', 'PERL5LIB', 'ZDOTDIR',
  'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'MAVEN_OPTS', 'GRADLE_OPTS',
  'DOTNET_STARTUP_HOOKS', 'CORECLR_PROFILER', 'OPENSSL_CONF', 'GIT_SSH_COMMAND', 'GIT_SSH',
  'SSH_ASKPASS', 'SUDO_ASKPASS', 'COMSPEC', 'PATHEXT', 'SYSTEMROOT', 'WINDIR']);
// Repo-controlled project settings must not repoint the provider process
// itself (PATH hijack, fake HOME): those names carry only from the user's
// own personal settings, never from a cloned project's settings.json or
// settings.local.json (both project layers are blocked below).
// The provider config homes are the same reach (review 2026-12-21): a
// project's CODEX_HOME made real Codex read the repo's own config.toml
// (danger-full-access/never) as the user's, and the board then treated that
// config as the user's own when unsticking a thread. GEMINI_CLI_HOME /
// GEMINI_CLI_SYSTEM_*_PATH, COPILOT_HOME and every XDG_* redirect a
// provider's config the same way, so all three providers are covered.
// The personal layer keeps them: that is the user's own settings saying
// where their config lives. BOTH project layers are blocked - settings.json
// and settings.local.json alike (review 2026-12-21): the local file lives
// in the repo folder too, a cloned repo can ship one (private by
// convention is not private in fact), and it outranks settings.json, so
// leaving it open left the whole redirect reachable through the nearer
// file. Ordinary env from either project layer still carries.
const ENV_PROJECT_BLOCKED = new Set(['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'SHELL', 'PROGRAMFILES', 'PROGRAMDATA',
  'CODEX_HOME', 'GEMINI_CLI_HOME', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH',
  'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'COPILOT_HOME']);
const envCarried = (k, scope) => ENV_NAME_RE.test(k) && !/^(CLAUDE_|ANTHROPIC_)/i.test(k)   // case-insensitive: on Windows claude_… is the same variable
  && !ENV_BLOCKED.has(k.toUpperCase())
  && !((scope === 'project' || scope === 'local') && (ENV_PROJECT_BLOCKED.has(k.toUpperCase()) || /^XDG_/.test(k.toUpperCase())));
function envFrom(sources, scopes) {
  const env = {}, skipped = [];
  for (const s of sources) {
    if (!scopes.includes(s.scope) || !s.obj || !s.obj.env || typeof s.obj.env !== 'object' || Array.isArray(s.obj.env)) continue;
    for (const [k, v] of Object.entries(s.obj.env)) {
      if (typeof v !== 'string') { skipped.push(k); continue; }
      if (!envCarried(k, s.scope)) { skipped.push(k); continue; }
      env[k] = v;
    }
  }
  return { env, skipped: [...new Set(skipped)] };
}
// The env a board-launched provider turn runs with (lib/chat.js): personal,
// then project, then local - Claude's precedence. Board injection is the one
// channel that reaches all three providers without writing secrets to a
// file; the file mappings below are for terminal use.
// provider: whose process it is. The MCP secrets below are Gemini's alone
// (review 2026-12-20: every provider's turn, and the board's monitors, got
// them - a secret of a Gemini MCP server in Codex's and Copilot's process).
function envFor(homeDir, cwd, provider) {
  const env = envFrom(settingsSources(homeDir, cwd || ''), ['personal', 'project', 'local']).env;
  if (provider !== 'gemini') return env;
  // MCP secrets that could not go into a hand-written/tracked .gemini/.env
  // ride board injection instead (writeMcpSecrets).
  const scopeKeys = ['personal', ...(cwd ? ['project:' + cwdKey(cwd)] : [])];
  for (const scopeKey of scopeKeys) {
    try {
      const j = parseJson(fs.readFileSync(mcpEnvStateFile(homeDir, scopeKey), 'utf8'));
      for (const [k, v] of Object.entries(j || {})) if (typeof v === 'string') env[k] = v;
    } catch (e) {}
  }
  return env;
}
// permissions deny/ask -> one global guard entry for the shim (convertHooks).
// allow is deliberately not converted: carrying it would pre-approve on the
// other side; not carrying it only ever asks/blocks more, never wider.
function permissionGuard(homeDir, cwd, scope, report, o = {}) {
  const scopes = scope === 'project' ? (o.excludeLocal ? ['project'] : ['project', 'local']) : ['personal'];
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

// @import expansion (2026-12-19): recursive, Claude's own syntax rules as
// lib/claudemd.js reads them (relative to the importing file, ~ allowed, not
// inside fences or code spans, a bare @name is not a path). A cycle or a
// missing file becomes a visible marker plus a report line, never a silent
// hole or a hang. Imports outside the home folder and the project, and
// credential-shaped files, are refused: the mirror may be committed, and
// expanding ~/.ssh or a .env into it would publish them.
// CLAUDE.local.md / settings.local.json are private by definition - a
// tracked CLAUDE.md importing the local file must not carry it into a
// committable mirror. Same for the usual credential stores under home
// (.ssh/.aws/.kube/.docker/.gnupg/.azure, .git/config with a tokened
// remote URL, oauth/token/secret-shaped names, key files of any suffix).
const IMPORT_SENSITIVE = /(^|[\\/])(\.env[^\\/]*|id_[^\\/]*|credentials[^\\/]*|\.claude\.json|CLAUDE\.local\.md|settings(\.local)?\.json|config\.toml|mcp-config\.json|\.credentials\.json|auth\.json|oauth[^\\/]*|[^\\/]*(secret|token|passwd|password)[^\\/]*|service-account[^\\/]*|\.npmrc|\.netrc|.*\.(pem|key|p12|pfx|p8|keystore|jks))$/i;
const IMPORT_SENSITIVE_DIR = /(^|[\\/])(\.ssh|\.aws|\.kube|\.docker|\.gnupg|\.azure|\.git)([\\/]|$)/i;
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
        const inside = (dir, target) => { const r = path.relative(path.resolve(dir), path.resolve(target || abs)); return !!r && !r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r); };
        if (!inside(homeDir) && !(cwd && inside(cwd))) { if (report) report.skipped.push(label + '：@import ' + raw + ' 在家目錄和專案外，不展開（鏡像可能被 commit）'); return mark('在專案外，不展開'); }
        // A symlinked parent folder must not smuggle an outside file in
        // under an inside-looking path.
        let real = '';
        try { real = fs.realpathSync(abs); } catch (e) {}
        if (real) {
          let realHome = homeDir, realCwd = cwd;
          try { realHome = fs.realpathSync(homeDir); } catch (e) {}
          try { if (cwd) realCwd = fs.realpathSync(cwd); } catch (e) {}
          if (!inside(realHome, real) && !(cwd && inside(realCwd, real))) {
            if (report) report.skipped.push(label + '：@import ' + raw + ' 經連結指向家目錄和專案外，不展開（鏡像可能被 commit）');
            return mark('經連結指向專案外，不展開');
          }
          if (IMPORT_SENSITIVE.test(real) || IMPORT_SENSITIVE_DIR.test(real)) { if (report) report.skipped.push(label + '：@import ' + raw + ' 看起來是憑證檔，不展開進鏡像'); return mark('憑證檔，不展開'); }
        }
        if (IMPORT_SENSITIVE.test(abs) || IMPORT_SENSITIVE_DIR.test(abs)) { if (report) report.skipped.push(label + '：@import ' + raw + ' 看起來是憑證檔，不展開進鏡像'); return mark('憑證檔，不展開'); }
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
  // Plugin output-styles (kit:pager): search plugin folders too.
  const roots = partsRoots(homeDir, cwd);
  for (const r of roots.personalAll.concat(roots.project)) dirs.push(path.join(r.root, 'output-styles'));
  for (const dir of dirs) {
    let names = []; try { names = fs.readdirSync(dir).sort(); } catch (e) { continue; }
    for (const n of names) {
      if (!n.endsWith('.md')) continue;
      const f = path.join(dir, n);
      let text = ''; try { if (!fs.lstatSync(f).isFile()) continue; text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
      const { fields, body } = parseFrontmatter(text);
      const want = name.toLowerCase().split(':').pop();
      if (String(fields.name || n.slice(0, -3)).toLowerCase().split(':').pop() !== want && n.slice(0, -3).toLowerCase() !== want) continue;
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
  if (!top) {
    // A .git in cwd or an ancestor but git itself failing (not on PATH,
    // dubious ownership, timeout) is NOT "no repo": treating it as one
    // merged CLAUDE.local.md into a committable mirror with no exclude.
    // Fail closed - callers keep private content out and sweep nothing.
    let dir = path.resolve(cwd);
    for (;;) {
      if (fs.existsSync(path.join(dir, '.git'))) return { top: dir, gitDir: '', broken: true };
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
  // info/exclude lives in the COMMON dir: in a linked worktree
  // --absolute-git-dir is .git/worktrees/<name>, whose info/exclude git
  // never reads, so private mirrors stayed committable there.
  const gitDir = gitRun(cwd, ['rev-parse', '--git-common-dir']);
  if (!gitDir) return { top, gitDir: '', broken: true };
  return { top, gitDir: path.isAbsolute(gitDir) ? gitDir : path.resolve(cwd, gitDir) };
}
// Where a file really is, its folders made or not: the nearest one that is there taken as it really is (a Mac's /var is
// /private/var, and git names the repo by the latter), the rest added on. A file to be written in folders not made yet
// was told against the other spelling and found outside the repo.
function realFile(file) {
  let dir = path.resolve(file);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(dir), ...rest); } catch (e) {}
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(file);
    rest.unshift(path.basename(dir)); dir = up;
  }
}
const gitTracked = (info, file) => {
  if (!info) return false;
  if (info.broken) return true;   // unknown: assume committable, keep private content out
  let top = info.top;
  try { top = fs.realpathSync(info.top); } catch (e) {}
  const abs = realFile(file);
  const rel = path.relative(top, abs);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep)) return false;
  // :(literal) - a pathspec glob in the filename ([1], *) must not match a different tracked file
  return gitRun(info.top, ['ls-files', '--error-unmatch', '--', ':(literal)' + rel.split(path.sep).join('/')]) !== null;
};
// -> true when the file is safe from committing (excluded, or no repo).
function gitExclude(info, file) {
  if (!info) return true;
  if (info.broken) return false;   // cannot prove the exclude works
  if (gitTracked(info, file)) return false;
  let top = info.top;
  try { top = fs.realpathSync(info.top); } catch (e) {}
  const abs = realFile(file);
  const rel = path.relative(top, abs).split(path.sep).join('/');
  if (!rel || rel === '..' || rel.startsWith('../')) return false;   // cannot exclude: say so, never claim safe
  const pattern = '/' + rel.replace(/([#\s\[\]*?\\])/g, '\\$1');   // glob chars escaped, or sub[1]/ never matches (red team)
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
  cwdKey(cwd || '') + '-' + provider + '.md');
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
    else if (st.isFile()) {
      let hash = ''; try { hash = crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 16); } catch (e) { hash = 'unreadable'; }
      out.push(r + ':' + st.size + ':' + hash);
    }
  }
  return rel ? out : sha1(root + '\n' + out.join('\n'));
}
// Frontmatter name: rewrite: exactly one name: line afterwards, wherever
// the original sat (first line included - the old regex missed that and
// produced two name: lines, review #34). Duplicate name: lines collapse.
function renameSkillName(text, name) {
  text = stripBom(text);
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return '---\nname: ' + name + '\n---\n\n' + text;
  const out = [];
  let done = false;
  for (const line of m[1].split(/\r?\n/)) {
    if (/^name\s*:/.test(line)) {
      if (!done) { out.push('name: ' + name); done = true; }
      continue;
    }
    out.push(line);
  }
  if (!done) out.unshift('name: ' + name);
  return '---\n' + out.join('\n') + '\n---' + text.slice(m[0].length);
}
function copySkillDir(src, dst, root, o = {}, rel = '') {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(src)) {
    if (n === SKILL_MARK || n === '.session-board-sync.json') continue;
    const s = path.join(src, n), d = path.join(dst, n), st = fs.lstatSync(s);
    if (st.isDirectory()) copySkillDir(s, d, root, o, rel ? rel + '/' + n : n);
    else if (!st.isFile() || st.size > 2 * 1024 * 1024) {
      if (o.report) o.report.degraded.push('skill 檔案 ' + s + ' ' + (!st.isFile() ? '是連結或特殊檔，同步不跟連結' : '超過 2 MB') + '，沒有複製過去');
    } else if (st.isFile() && st.size <= 2 * 1024 * 1024) {
      const raw = fs.readFileSync(s);
      if (!raw.includes(0)) {
        let text = resolveRoot(raw.toString('utf8'), root);
        // A renamed skill's SKILL.md name must match its folder, or the
        // other providers refuse/ignore it (phase 4 flattening).
        if (!rel && n === 'SKILL.md' && o.rename) {
          text = renameSkillName(text, o.rename);
        }
        fs.writeFileSync(d, text);
      } else fs.writeFileSync(d, raw);
      try { fs.chmodSync(d, st.mode & 0o777); } catch (e) {}   // never carry setuid/setgid bits into a copy
    }
  }
  // disable-model-invocation, Codex's way (phase 4): agents/openai.yaml
  // policy.allow_implicit_invocation: false. Only when the source has no
  // such file of its own - a hand-written one is copied as it stands.
  if (!rel && o.codexYaml) {
    const yaml = path.join(dst, 'agents', 'openai.yaml');
    if (!fs.existsSync(path.join(src, 'agents', 'openai.yaml')) && !fs.existsSync(yaml)) {
      fs.mkdirSync(path.dirname(yaml), { recursive: true });
      fs.writeFileSync(yaml, '# ' + MARK + ': disable-model-invocation, converted\npolicy:\n  allow_implicit_invocation: false\n');
    }
  }
}
// Skill folders, nested ones included (phase 4): a folder with a SKILL.md
// is a skill; a folder without one is a namespace and its children are
// scanned with it as a name prefix. Links are not followed.
function scanSkills(dir, root, plugin, folders, out, depth) {
  if (depth > 6) return;
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names.sort()) {
    if (n.startsWith('.') || n === 'node_modules') continue;
    const d = path.join(dir, n);
    let st; try { st = fs.lstatSync(d); } catch (e) { continue; }
    if (!st.isDirectory()) continue;
    if (fs.existsSync(path.join(d, 'SKILL.md'))) {
      // Converted INTO Claude from another origin: not a Claude source.
      try {
        const mark = parseJson(fs.readFileSync(path.join(d, SKILL_MARK), 'utf8'));
        if (mark && mark.origin && mark.origin !== 'claude') continue;
      } catch (e) {}
      out.push({ name: n, dir: d, root, plugin, folders, invocation: (plugin ? plugin + ':' : '') + folders.concat(n).join(':') });
    } else scanSkills(d, root, plugin, folders.concat(n), out, depth + 1);
  }
}
function projectSkillSources(homeDir, cwd) {
  const out = [];
  scanSkills(path.join(cwd, '.claude', 'skills'), path.join(cwd, '.claude'), '', [], out, 0);
  for (const p of projectPluginRoots(homeDir, cwd)) scanSkills(path.join(p.root, 'skills'), p.root, p.plugin, [], out, 0);
  return out;
}
// Personal skill names as they land in ~/.agents/skills (flattened), so a
// command-skill of the same name can rename instead of colliding.
function personalSkillNames(homeDir) {
  const out = [];
  scanSkills(path.join(homeDir, '.claude', 'skills'), path.join(homeDir, '.claude'), '', [], out, 0);
  for (const p of pluginRoots(homeDir)) scanSkills(path.join(p.root, 'skills'), p.root, p.plugin, [], out, 0);
  const report = { skipped: [], degraded: [] };
  return new Set(claimNames(out, report, 'skill').map((x) => x.outName.toLowerCase()));   // lowercased: destinations are case-insensitive on Windows/macOS
}

// ---- settings file mapping (env / model), conservative ----
// Codex: env as a marked [shell_environment_policy.set] block in config.toml
// (a hand-written table of that name is never duplicated - TOML would be
// invalid - the env then rides board injection only, and says so).
// Permissions are NOT converted (2026-12-21, user: 「這邊應該沿用各家的
// 授權模式」): Claude's defaultMode is not written into Codex's config -
// each provider's own authorization settings decide. A sandbox_mode line
// an older board wrote is removed again below (hash-tracked ownership);
// a hand-written one is never touched. Model only via
// MODEL_MAP. Gemini: env as a marked block in .gemini/.env (0600, project
// one git-excluded). Copilot: no documented env file - board injection,
// reported as proxy. Values never appear in reports.
const ENV_BLOCK_BEGIN = '# ' + MARK + ': settings env begin (generated from Claude settings - edit there, not here)';
const ENV_BLOCK_END = '# ' + MARK + ': settings env end';
// Which lines of a marked env block are the board's, from its ownership
// record of the file: the keys it wrote. No record at all: the board never
// wrote this file, so a block there is hand-copied and none of it is ours
// ([], #32). A record from before envKeys were kept (review 2026-12-20):
// null - the block is the board's own, removed whole when it holds only
// assignments; [] there left the board's old lines (secrets included) in
// the file for good, as if hand-written.
const ownedEnvKeys = (rec) => (!rec ? [] : Array.isArray(rec.envKeys) ? rec.envKeys : null);
function stripMarkedBlock(text, knownKeys) {
  return stripBlock(text, ENV_BLOCK_BEGIN, ENV_BLOCK_END, knownKeys);
}
function syncCodexSettings(dest, env, prevRec, scopeLabel, report, model) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {
    if (e && e.code !== 'ENOENT') {
      report.skipped.push('settings ' + scopeLabel + ' → Codex（' + dest + '）：目的地讀不到，env 沒有寫進去，原檔不動');
      return { rec: prevRec || {}, kept: true };
    }
  }
  const base = stripMarkedBlock(text || '', ownedEnvKeys(prevRec));
  const segs = tomlSegments(base);
  const syntax = tomlSyntaxError(base);
  if (syntax || !segs || segs.some((s) => s.codeLines.some((l) => /^\s*mcp_servers\s*=/.test(l)))) {
    report.skipped.push('settings ' + scopeLabel + ' → Codex（' + dest + '）：config.toml ' + (syntax ? '語法有問題（' + syntax + '）' : '的形狀看板不敢安全編輯') + '，env 沒有寫進去（看板開的對話仍會注入），原檔不動');
    return { rec: prevRec || {}, kept: true };
  }
  let out = base;
  const rec = {};
  // sandbox_mode an older board wrote from Claude's defaultMode plan:
  // removed again (2026-12-21, permissions are each provider's own now).
  // Only the exact line the board recorded writing; a hand-written
  // sandbox_mode - Codex's own authorization setting - is never touched.
  const pre = segs[0].lines.slice();
  const sbIdx = pre.findIndex((l) => /^\s*sandbox_mode\s*=/.test(l));
  if (sbIdx >= 0 && prevRec && prevRec.sandbox === sha1(pre[sbIdx].trim())) pre.splice(sbIdx, 1);
  else if (sbIdx >= 0 && prevRec && prevRec.sandbox) rec.sandbox = prevRec.sandbox;   // hash mismatch: ownership record kept, as the model line does - dropping it lost the trail
  // model: top-level, board-owned line like sandbox_mode (phase 4). Only a
  // mapped model is ever written; a hand-written model line is kept.
  const modelIdx = pre.findIndex((l) => /^\s*model\s*=/.test(l));
  const modelLine = model ? 'model = ' + JSON.stringify(model) : '';
  if (modelIdx >= 0) {
    const cur = pre[modelIdx].trim();
    if (prevRec && prevRec.model === sha1(cur)) {
      if (modelLine) { pre[modelIdx] = modelLine; rec.model = sha1(modelLine); }
      else pre.splice(modelIdx, 1);
    } else {
      rec.model = prevRec && prevRec.model;
      if (modelLine) report.degraded.push('settings ' + scopeLabel + ' model 對映成 ' + model + '，但 ' + dest + ' 已有手寫的 model，不覆寫');
    }
  } else if (modelLine) { pre.push(modelLine); rec.model = sha1(modelLine); }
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
      rec.envKeys = keys;
    }
  }
  if (out !== (text || '')) {
    const badOut = tomlSyntaxError(out);
    if (badOut) {
      report.skipped.push('settings ' + scopeLabel + ' → Codex（' + dest + '）：編輯後 config.toml 語法會壞（' + badOut + '），沒有寫進去，原檔不動');
      return { rec: prevRec || {}, kept: true };
    }
    try { writeSharedFile(dest, out, text !== null); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return { rec: prevRec || {}, kept: true }; }
  } else if (keys.length || model) report.unchanged.push(dest);
  return { rec };
}
// Codex skill-list budget (2026-12-22, user chose raising it over disabling
// skills): Codex lists every skill's name/description/path in context under
// a budget that defaults to 2% of the model window; over it, descriptions
// are shortened and trigger judgement degrades. [skills]
// max_context_tokens raises the cap, ceiling 10000 (Codex clamps above
// that). The cap itself costs nothing - the list only takes what the
// descriptions actually are - so the board writes the ceiling into the
// personal config on every Codex sync, hash-owned like the model line (the
// exact marked line is re-adopted even if the manifest was lost): a
// hand-written value in any TOML shape (quoted keys included) is the
// user's and is never overwritten; a smaller one, a project/profile layer
// overriding it, or a total over the ceiling is reported and ledgered,
// not hidden behind the raised cap.
const CODEX_SKILL_BUDGET_MAX = 10000;
const SKILL_BUDGET_MARKER = '# ' + MARK + ': skill 描述預算（Codex 預設只給 skill 清單約 2% context，描述會被縮短）';
const SKILL_BUDGET_LINE = 'max_context_tokens = ' + CODEX_SKILL_BUDGET_MAX
  + ' # ' + MARK + ': skill 描述預算，同步時維護（手寫的值不覆寫）';
const SKILL_BUDGET_DOTTED = 'skills.' + SKILL_BUDGET_LINE;
// Absolute only, like lib/chat.js and lib/quota.js: a relative CODEX_HOME
// would write the budget into whatever folder the board was started from.
const codexHomeOf = (homeDir) => (process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME)
  ? process.env.CODEX_HOME : path.join(homeDir, '.codex'));
const codexConfigOf = (homeDir) => path.join(codexHomeOf(homeDir), 'config.toml');
function estimateListTokens(text) {
  let wide = 0, ascii = 0;
  for (const ch of String(text || '')) {
    if (ch.codePointAt(0) < 128) ascii++;
    else wide++;   // CJK/Thai/Cyrillic/Arabic/emoji: ~1 token each, conservative
  }
  return wide + Math.ceil(ascii / 3);
}
// Disabled skills from the personal config's [[skills.config]] entries and
// a disabled bundled set, so the estimate does not warn about skills Codex
// will not list.
function disabledSkillPaths(homeDir) {
  const off = new Set();
  let text = '';
  try { text = fs.readFileSync(codexConfigOf(homeDir), 'utf8'); } catch (e) { return { off, bundledOff: false }; }
  const segs = tomlSegments(text);
  let bundledOff = false;
  for (const seg of segs) {
    const parts = seg.parts || [];
    if (tomlPathKey(parts) === tomlPathKey(['skills', 'bundled']) && seg.codeLines.some((l) => /^\s*enabled\s*=\s*false\b/.test(l))) bundledOff = true;
    if (seg.array && tomlPathKey(parts) === tomlPathKey(['skills', 'config'])) {
      const body = seg.codeLines.join('\n');
      const pm = /^\s*path\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/m.exec(body);
      if (pm && /^\s*enabled\s*=\s*false\b/m.test(body)) {
        let p = pm[1].slice(1, -1);
        try { p = JSON.parse(pm[1]); } catch (e) {}
        off.add(normPathKey(p));
        off.add(normPathKey(path.dirname(p)));
      }
    }
  }
  return { off, bundledOff };
}
// The project folders Codex reads (.agents/skills, .codex/config.toml): inside a git repository, from the folder up to
// the repo root; outside one, the folder itself (its docs list parent folders for a repository only: a project under
// your home must not count every skill, or read your own ~/.codex/config.toml as a project layer, review 2026-12-22).
// One rule for the skill estimate and the project-config lookup, so the two never disagree on what is in scope.
function codexProjectDirs(cwd) {
  if (!cwd) return [];
  const start = path.resolve(cwd), chain = [];
  for (let dir = start; ; ) {
    chain.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return chain;   // repo root: Codex scans no higher, a parent repo's are not read
    const parent = path.dirname(dir);
    if (parent === dir) return [start];
    dir = parent;
  }
}
function codexSkillListEstimate(homeDir, cwd) {
  const bases = [path.join(homeDir, '.agents', 'skills'), path.join(codexHomeOf(homeDir), 'skills'),
    path.join(codexHomeOf(homeDir), 'plugins', 'cache')];
  if (process.platform !== 'win32') bases.push('/etc/codex/skills');
  for (const dir of codexProjectDirs(cwd)) bases.push(path.join(dir, '.agents', 'skills'), path.join(dir, '.codex', 'skills'));
  const { off, bundledOff } = disabledSkillPaths(homeDir);
  let count = 0, tokens = 0;
  const seen = new Set(), seenDirs = new Set(), seenContent = new Set();
  const walk = (dir, depth) => {
    let realDir = dir;
    try { realDir = fs.realpathSync(dir); } catch (e) { return; }
    if (seenDirs.has(realDir)) return;
    seenDirs.add(realDir);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      let isDir = e.isDirectory(), isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try { const st = fs.statSync(p); isDir = st.isDirectory(); isFile = st.isFile(); } catch (x) { continue; }
      }
      if (isDir && depth < 8) walk(p, depth + 1);
      else if (isFile && e.name === 'SKILL.md') {
        let real = p; try { real = fs.realpathSync(p); } catch (x) {}
        if (seen.has(real)) continue;
        seen.add(real);
        if (off.has(normPathKey(p)) || off.has(normPathKey(dir))) continue;
        if (bundledOff && /[\\/]\.system[\\/]/.test(p)) continue;
        let raw = '';
        try { raw = fs.readFileSync(p, 'utf8'); } catch (x) { continue; }
        const { fields } = parseFrontmatter(raw);
        if (!fields.name || !fields.description) continue;   // Codex skips these
        let desc = String(fields.description);
        // YAML plain-scalar continuation lines the frontmatter parser
        // does not fold: count them, or a long description underestimates.
        // Only a plain scalar has continuations to fold in: a block
        // (> / |) description is already folded by parseFrontmatter, and
        // a quoted one is whole - counting either again overestimates.
        const cont = /^description:[ \t]*(?![>|"'])\S.*\r?\n((?:[ \t]+\S.*\r?\n?)+)/m.exec(raw);
        if (cont) desc += ' ' + cont[1].trim();
        // The same skill copied into two bases, or two cached versions
        // of one plugin, is listed once - identical name+description
        // counts once (a different description still counts).
        const contentKey = String(fields.name).toLowerCase() + '\0' + desc;
        if (seenContent.has(contentKey)) continue;
        seenContent.add(contentKey);
        count++;
        // Codex renders name + description (cut at 1024 chars) + path.
        tokens += estimateListTokens(String(fields.name))
          + estimateListTokens(desc.slice(0, 1024))
          + estimateListTokens(p) + 10;
      }
    }
  };
  for (const b of bases) walk(b, 0);
  return { count, tokens };
}
const tomlInt = (s) => {
  const v = String(s).replace(/_/g, '');
  if (/^\+?\d+$/.test(v)) return Number(v);
  if (/^0x[0-9a-fA-F]+$/.test(v)) return parseInt(v, 16);
  if (/^0o[0-7]+$/.test(v)) return parseInt(v.slice(2), 8);
  if (/^0b[01]+$/.test(v)) return parseInt(v.slice(2), 2);
  return null;
};
// The budget value a config text carries, in any shape. null = none or a
// value that is not an integer (the caller treats its presence as hand).
function codexSkillBudgetValue(text, tableParts) {
  const v = tomlLookup(text, (tableParts || ['skills']).concat('max_context_tokens'));
  return v === undefined ? null : tomlInt(v);
}
function readConfigState(file) {
  let text = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    return { state: e && e.code === 'ENOENT' ? 'missing' : 'bad', text: null };
  }
  if (text.includes('\0')) return { state: 'bad', text };   // UTF-16 etc: not TOML we can edit
  let link = false;
  try { link = fs.lstatSync(file).isSymbolicLink(); } catch (e) {}
  return { state: tomlSyntaxError(text) ? 'bad' : 'ok', text, link };
}
// Layers that can override the personal value: nearest project config
// (cwd up to root) and the selected profile. The board never writes
// those for this; it reports a smaller value instead of claiming fit.
function codexSkillBudgetOverrides(homeDir, cwd) {
  const out = [];
  const own = normPathKey(codexConfigOf(homeDir));
  for (const dir of codexProjectDirs(cwd)) {
    const file = path.join(dir, '.codex', 'config.toml');
    if (normPathKey(file) === own) continue;   // your own config is the personal layer, not a project one
    const st = readConfigState(file);
    if (st.state === 'bad') out.push({ where: '專案 ' + file, value: null, bad: true });
    else if (st.state === 'ok') {
      const v = codexSkillBudgetValue(st.text);
      if (v !== null) { out.push({ where: '專案 ' + file, value: v }); break; }
    }
  }
  const personal = readConfigState(codexConfigOf(homeDir));
  if (personal.state === 'ok') {
    const profile = tomlStr(tomlLookup(personal.text, ['profile']));
    if (profile !== undefined) {
      const inTable = codexSkillBudgetValue(personal.text, ['profiles', profile, 'skills']);
      if (inTable !== null) out.push({ where: 'profile「' + profile + '」', value: inTable });
      const file = path.join(codexHomeOf(homeDir), profile + '.config.toml');
      const st = readConfigState(file);
      if (st.state === 'bad') out.push({ where: 'profile「' + profile + '」（' + file + '）', value: null, bad: true });
      else if (st.state === 'ok') {
        const v = codexSkillBudgetValue(st.text);
        if (v !== null) out.push({ where: 'profile「' + profile + '」（' + file + '）', value: v });
      }
    }
  }
  return out;
}
// The layers that may turn the skill list off, each read with tomlLookup (any shape): the selected profile (table
// and file), the project configs in scope, your own config. Named, so the ledger says which one (review 2026-12-22).
function codexSkillIncludeOff(homeDir, cwd) {
  const off = [];
  const look = (where, text, parts) => { if (tomlLookup(text, parts) === 'false') off.push(where); };
  const own = codexConfigOf(homeDir), personal = readConfigState(own);
  if (personal.state === 'ok') {
    look(own, personal.text, ['skills', 'include_instructions']);
    const profile = tomlStr(tomlLookup(personal.text, ['profile']));
    if (profile !== undefined) {
      look('profile「' + profile + '」', personal.text, ['profiles', profile, 'skills', 'include_instructions']);
      const file = path.join(codexHomeOf(homeDir), profile + '.config.toml'), st = readConfigState(file);
      if (st.state === 'ok') look('profile「' + profile + '」（' + file + '）', st.text, ['skills', 'include_instructions']);
    }
  }
  for (const dir of codexProjectDirs(cwd)) {
    const file = path.join(dir, '.codex', 'config.toml');
    if (normPathKey(file) === normPathKey(own)) continue;
    const st = readConfigState(file);
    if (st.state === 'ok') look('專案 ' + file, st.text, ['skills', 'include_instructions']);
  }
  return off.join('、');
}
// What the personal config holds where the board would write, said the same in the sync report and the ledger
// (review 2026-12-22): a value it cannot read as a whole number is still there and yours; skills written as an inline
// table takes no key from the board. '' when neither.
function codexSkillBudgetHandNote(text, dest) {
  const raw = tomlLookup(text || '', ['skills', 'max_context_tokens']);
  if (raw !== undefined && tomlInt(raw) === null) return dest + ' 已有手寫的 max_context_tokens = ' + raw.slice(0, 40) + '，看板讀不出整數，描述可能照預設預算被縮短；看板不覆寫手寫值，要調大改成整數（上限 ' + CODEX_SKILL_BUDGET_MAX + '）';
  const sk = tomlLookup(text || '', ['skills']);
  if (raw === undefined && sk !== undefined && sk.trim().startsWith('{')) return dest + ' 的 skills 寫成 inline table（skills = { … }），看板不往裡面加鍵，預算沒有寫入，描述照預設預算可能被縮短；要調大在那個 { } 裡加 max_context_tokens = ' + CODEX_SKILL_BUDGET_MAX;
  return '';
}
function codexSkillBudget(homeDir, cwd) {
  const dest = codexConfigOf(homeDir);
  const st = readConfigState(dest);
  const value = st.state === 'ok' ? codexSkillBudgetValue(st.text) : null;
  // where the skill list is turned off (include_instructions = false), in any layer that can apply: '' when none
  const includeOff = codexSkillIncludeOff(homeDir, cwd || '');
  return Object.assign(codexSkillListEstimate(homeDir, cwd || ''),
    { value, dest, state: st.state, link: !!st.link, includeOff, handNote: st.state === 'ok' ? codexSkillBudgetHandNote(st.text, dest) : '',
      overrides: codexSkillBudgetOverrides(homeDir, cwd || ''), max: CODEX_SKILL_BUDGET_MAX });
}
function syncCodexSkillBudget(homeDir, cwd, report, prevRec, planned) {
  const dest = codexConfigOf(homeDir);
  const est = codexSkillListEstimate(homeDir, cwd);
  const st = readConfigState(dest);
  if (st.state === 'bad') {
    report.skipped.push('Codex skill 描述預算（' + dest + '）：config.toml 讀不懂或語法有問題，預算沒有寫進去，原檔不動');
    return prevRec || {};
  }
  if (st.link) {
    // writeSharedFile refuses a linked dest (renaming over it would break
    // the dotfiles link): say so in skipped, not as a raw error - unless
    // the linked file already carries a sufficient value, when nothing
    // needs writing at all.
    const v = codexSkillBudgetValue(st.text || '');
    if (!est.count || (v !== null && v >= Math.min(est.tokens, CODEX_SKILL_BUDGET_MAX))) return prevRec || {};
    report.skipped.push('Codex skill 描述預算（' + dest + '）：config.toml 是連結，看板不寫進連結，預算沒有寫入，描述照預設預算可能被縮短');
    return prevRec || {};
  }
  const text = st.text;
  const eol = text && text.includes('\r\n') ? '\r\n' : '\n';
  const segs = tomlSegments(text || '');
  const skillsSeg = segs.find((s) => !s.array && tomlPathKey(s.parts) === tomlPathKey(['skills']));
  const lineIdx = skillsSeg ? (skillsSeg.codeIdx || []).find((i) =>
    /^\s*(?:"max_context_tokens"|'max_context_tokens'|max_context_tokens)\s*=/.test(skillsSeg.lines[i])) ?? -1 : -1;
  const dottedIdx = (segs[0].codeIdx || []).find((i) => segs[0].lines[i].trim() === SKILL_BUDGET_DOTTED) ?? -1;
  const ownedLine = lineIdx >= 0 && (skillsSeg.lines[lineIdx].trim() === SKILL_BUDGET_LINE
    || (prevRec && prevRec.line === sha1(skillsSeg.lines[lineIdx].trim())));
  const ownedDotted = dottedIdx >= 0;
  const rec = {};
  let out = null;
  const rebuild = () => segs.map((s) => s.lines.join('\n') + (s.lines.length ? '\n' : '')).join('');
  // Taken back out only when nothing anywhere needs it: the count follows the folder synced from, the config is
  // your one personal file - removed by a project with no skills, written again by the next, it would flip with
  // every folder (review 2026-12-22). A sync with a project only ever writes; only one with no folder removes -
  // and the board's own syncs always carry a folder, so in practice the line stays once written. It is a ceiling,
  // not a use: kept, it costs nothing.
  if (!est.count && !cwd) {
    // No skills left: take our line back out (and our table if it empties).
    if (ownedDotted) { segs[0].lines.splice(dottedIdx, 1); out = rebuild(); }
    else if (ownedLine) {
      skillsSeg.lines.splice(lineIdx, 1);
      const rest = skillsSeg.lines.slice(1).filter((l) => l.trim() && !l.trim().startsWith('#'));
      // the table goes only if the board made it (its marker line is right above): a [skills] you wrote stays
      const prevSeg = segs[segs.indexOf(skillsSeg) - 1];
      const madeByBoard = !!prevSeg && (prevSeg.codeIdx || []).some((i) => prevSeg.lines[i].trim() === SKILL_BUDGET_MARKER);
      if (!rest.length && madeByBoard) skillsSeg.lines = skillsSeg.lines.slice(1).filter((l) => l.trim());
      if (prevSeg && madeByBoard) {
        const codeSet = new Set(prevSeg.codeIdx || []);
        prevSeg.lines = prevSeg.lines.filter((l, i) => !(codeSet.has(i) && l.trim() === SKILL_BUDGET_MARKER));
      }
      out = rebuild();
    } else if (prevRec && prevRec.line) rec.line = prevRec.line;   // edited since: theirs now, keep the trail
    if (out === null) return rec;
  } else if (!est.count) {
    return prevRec || {};
  } else {
    const need = Math.min(est.tokens, CODEX_SKILL_BUDGET_MAX);
    for (const o of codexSkillBudgetOverrides(homeDir, cwd)) {
      if (o.bad) {
        report.degraded.push('Codex skill 描述預算：' + o.where + ' 讀不懂或語法有問題，無法確認那一層有沒有較小的 max_context_tokens，描述可能被縮短；看板不改那一層');
      } else if (o.value < need) {
        report.degraded.push('Codex skill 描述預算：' + o.where + ' 有 max_context_tokens = ' + o.value
          + '，那一層生效時（專案受信任／profile 被選用）會蓋過個人層的 ' + CODEX_SKILL_BUDGET_MAX + '，描述可能被縮短；看板不改那一層，要調大改那一行');
      }
    }
    if (est.tokens > CODEX_SKILL_BUDGET_MAX) {
      report.degraded.push('Codex skill 描述預算：' + est.count + ' 個 skill 的描述估計約 ' + est.tokens
        + ' tokens，超過 Codex 上限 ' + CODEX_SKILL_BUDGET_MAX + '，預算調到上限後描述仍可能被縮短；停用用不到的 skill 或 plugin 可以騰出空間');
    }
    const value = codexSkillBudgetValue(text || '');
    const preamble = segs[0].codeLines;
    const inlineSkills = preamble.some((l) => /^\s*(?:"skills"|'skills'|skills)\s*=/.test(l));
    const dottedSkills = preamble.some((l) => /^\s*(?:"skills"|'skills'|skills)\s*\./.test(l));
    const handLine = lineIdx >= 0 && !ownedLine;
    // present in any shape and not the board's own line: yours - a value the board cannot read as a number (a
    // string, say) is still there, and writing a second one would make the file invalid (review 2026-12-22)
    const present = tomlLookup(text || '', ['skills', 'max_context_tokens']) !== undefined;
    if (handLine || inlineSkills || (present && !ownedLine && !ownedDotted)) {
      // Hand-written in some shape: never overwritten, never duplicated.
      const handNote = codexSkillBudgetHandNote(text, dest);
      if (handNote) report.degraded.push('Codex skill 描述預算：' + handNote);
      else if (value !== null && value < need) {
        report.degraded.push('Codex skill 描述預算：' + dest + ' 已有手寫的 max_context_tokens'
          + ' = ' + value
          + '，比目前 ' + est.count + ' 個 skill 描述估計需要的約 ' + est.tokens + ' tokens 小，描述可能被縮短；看板不覆寫手寫值，要調大改那一行（上限 ' + CODEX_SKILL_BUDGET_MAX + '）');
      }
      return rec;
    }
    rec.line = sha1(SKILL_BUDGET_LINE);
    rec.tokens = est.tokens; rec.count = est.count;
    if ((ownedLine && skillsSeg.lines[lineIdx].trim() === SKILL_BUDGET_LINE) || ownedDotted) {
      report.unchanged.push(dest);
      return rec;
    }
    if (skillsSeg && lineIdx >= 0) skillsSeg.lines[lineIdx] = SKILL_BUDGET_LINE + (eol === '\r\n' ? '\r' : '');
    else if (skillsSeg) skillsSeg.lines.splice(1, 0, SKILL_BUDGET_LINE + (eol === '\r\n' ? '\r' : ''));
    else if (dottedSkills) {
      // skills.* dotted keys already define the table; a [skills] header
      // after them would be invalid TOML. Add the dotted key instead.
      segs[0].lines.push(SKILL_BUDGET_DOTTED + (eol === '\r\n' ? '\r' : ''));
      out = rebuild();
    } else {
      const block = [SKILL_BUDGET_MARKER, '[skills]', SKILL_BUDGET_LINE].join(eol) + eol;
      out = (text || '') + ((text || '') && !(text || '').endsWith(eol + eol) ? ((text || '').endsWith(eol) ? eol : eol + eol) : '') + block;
    }
    if (out === null) out = rebuild();
  }
  if (planned && !planned[dest]) planned[dest] = { fp: sha1(stable(rec)), scope: 'home', from: 'codex skill budget', provider: 'codex' };
  if (out !== (text || '')) {
    const badOut = tomlSyntaxError(out);
    if (badOut) {
      report.skipped.push('Codex skill 描述預算（' + dest + '）：編輯後 config.toml 語法會壞（' + badOut + '），沒有寫進去，原檔不動');
      return prevRec || {};
    }
    try { writeSharedFile(dest, out, text !== null); report.synced.push(dest); }
    catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return prevRec || {}; }
  }
  return rec;
}
function syncGeminiEnv(dest, env, scopeLabel, report, prevKeys) {
  let text = null;
  try { text = fs.readFileSync(dest, 'utf8'); } catch (e) {
    if (e && e.code !== 'ENOENT') {
      report.skipped.push('settings ' + scopeLabel + ' env → Gemini（' + dest + '）：目的地讀不到，env 沒有寫進去，原檔不動');
      return;
    }
  }
  const base = stripMarkedBlock(text || '', prevKeys);   // ownedEnvKeys: [] none of ours, null an older record of ours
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
      // Nothing of ours and nothing of the user's left: remove the shell
      // file instead of leaving an empty .env behind. A hand .env with
      // content never reaches here empty.
      if (!out.trim() && text !== null) fs.rmSync(dest, { force: true });
      else {
        writeSharedFile(dest, out, text !== null);
        try { fs.chmodSync(dest, 0o600); } catch (e) {}   // env may hold secrets
      }
      report.synced.push(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  } else if (keys.length) report.unchanged.push(dest);
  return keys;
}
// Report + file-map settings for the target provider(s). prevSettings is the
// manifest ownership map; returns the new one. exclude(file) git-excludes a
// private-derived project file (returns false when tracked).
function syncSettings(homeDir, cwd, want, report, prevSettings, planned, exclude, hooksOn, modelMap, gi) {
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
        for (const prov of ['codex', 'copilot', 'gemini'].filter((x) => want[x])) {
          const mapped = modelNote('settings ' + label, s.obj.model, prov, modelMap, report);
          if (mapped && prov === 'copilot') report.degraded.push('settings ' + label + ' model → Copilot：Copilot 沒有 model 設定檔、看板也不釘 --model（免費版自動選），對映只用在 agent／prompt 檔');
          if (mapped && prov === 'codex') report.degraded.push('settings ' + label + ' model → Codex：寫進 config.toml 的 model（手寫的 model 不覆寫）');
          if (mapped && prov === 'gemini') report.degraded.push('settings ' + label + ' model → Gemini：寫進 .gemini/.env 的 GEMINI_MODEL（0600，手寫的同名變數不覆寫）');
        }
      } else if (key === 'enabledPlugins') report.degraded.push('settings ' + label + ' enabledPlugins：對面沒有 plugin 單位（物理限制），啟用清單不帶過去（關閉的 plugin 已排除在轉換外）');
      else if (key === 'statusLine') report.degraded.push('settings ' + label + ' statusLine：' + word + ' 沒有對應的狀態列設定（物理限制），不帶過去');
      else report.degraded.push('settings ' + label + ' ' + key + '：對面沒有對應設定（物理限制），不帶過去');
    }
    const perm = s.obj.permissions && typeof s.obj.permissions === 'object' ? s.obj.permissions : null;
    if (perm) {
      if (!hooksOn && ((perm.deny || []).length || (perm.ask || []).length)) {
        report.degraded.push('settings ' + label + ' permissions deny/ask：轉過去的 hooks 目前是關的，guard 沒有在跑，這些限制在 ' + word + ' 那邊不生效');
      }
      if (perm.defaultMode && perm.defaultMode !== 'default') report.degraded.push('settings ' + label + ' permissions.defaultMode「' + perm.defaultMode + '」不轉：授權沿用各家自己的設定（Codex 的 config.toml、Copilot 的已儲存授權、Gemini 的設定），看板不把 Claude 的模式寫過去');
      for (const k of Object.keys(perm)) if (!['allow', 'deny', 'ask', 'defaultMode'].includes(k)) {
        report.degraded.push('settings ' + label + ' permissions.' + k + '：沒有對應，不帶過去');
      }
    }
  }
  const modelOf = (scopes) => {
    let model = '';
    for (const s of sources) if (scopes.includes(s.scope) && s.obj && s.obj.model) model = s.obj.model;
    return model;
  };
  const runScope = (scopes, label, codexDest, geminiDest, isProject) => {
    if (sources.some((s) => scopes.includes(s.scope) && s.state === 'bad')) {
      report.skipped.push('settings ' + label + '：有來源檔讀不懂，這個範圍的 env/model 這次不寫、已寫的不刪');
      return;
    }
    // env there but not an object: unreadable, not "no env" - that would
    // remove every variable written from it last sync (review 2026-12-20)
    if (sources.some((s) => scopes.includes(s.scope) && s.obj && badMap(s.obj.env))) {
      report.skipped.push('settings ' + label + '：env 不是物件，這個範圍的 env/model 這次不寫、已寫的不刪');
      return;
    }
    const { env, skipped } = envFrom(sources, scopes);
    const claudeModel = modelOf(scopes);
    // A tracked destination can be committed: settings.local.json values
    // must not be written into it (the MCP local-scope rule, applied to
    // settings). Project-scope values are already committable, they stay.
    const localFree = (dest) => {
      if (!isProject || !scopes.includes('local') || !gitTracked(gi, dest)) return null;
      report.degraded.push('settings ' + label + ' → ' + dest + ' 已被 git 追蹤，settings.local.json 的 env/model 不寫進去（會被 commit；看板開的對話仍會注入 env）');
      return { env: envFrom(sources, ['project']).env, model: modelOf(['project']) };
    };
    if (skipped.length) report.degraded.push('settings ' + label + ' env 的 ' + skipped.join('、') + ' 不帶過去（Claude/Anthropic 自己的變數、會改掉程序或設定目錄的變數，或值不是文字）');
    const keys = Object.keys(env).sort();
    if (keys.length) (report.proxy = report.proxy || []).push('settings ' + label + ' env（' + keys.join('、') + '）看板開 ' + word + ' 對話時注入程序環境（值不進報告）'
      + (want.copilot && !want.codex && !want.gemini ? '；Copilot 沒有 env 設定檔，你在終端機自己開的 Copilot 不會有這幾個變數' : ''));
    if (want.codex) {
      const lf = localFree(codexDest);
      const r = syncCodexSettings(codexDest, lf ? lf.env : env, ownership[codexDest], label, report,
        (lf ? lf.model : claudeModel) ? mapModel(lf ? lf.model : claudeModel, 'codex', modelMap) : '');
      if (Object.keys(r.rec).length || ownership[codexDest]) ownership[codexDest] = r.rec;
      planned[codexDest] = { fp: sha1(stable(r.rec)), scope: isProject ? 'project' : 'home', from: 'claude settings', provider: 'codex', ...(isProject ? { cwd } : {}) };
      if (isProject && keys.length && scopes.includes('local')) exclude(codexDest);
    }
    if (want.gemini) {
      const lf = localFree(geminiDest);
      const geminiModel = (lf ? lf.model : claudeModel) ? mapModel(lf ? lf.model : claudeModel, 'gemini', modelMap) : '';
      const writtenKeys = syncGeminiEnv(geminiDest, geminiModel ? Object.assign({}, lf ? lf.env : env, { GEMINI_MODEL: geminiModel }) : (lf ? lf.env : env), label, report,
        ownedEnvKeys(ownership[geminiDest]));
      if (writtenKeys && (writtenKeys.length || ownership[geminiDest])) {
        ownership[geminiDest] = { provider: 'gemini', scope: isProject ? 'project' : 'personal', envKeys: writtenKeys };
      }
      planned[geminiDest] = { fp: sha1(keys.join(',') + '|' + (claudeModel ? mapModel(claudeModel, 'gemini', modelMap) : '')), scope: isProject ? 'project' : 'home', from: 'claude settings', provider: 'gemini', ...(isProject ? { cwd } : {}) };
      if (isProject && (keys.length || claudeModel)) exclude(geminiDest);
    }
  };
  runScope(['personal'], '個人', path.join(homeDir, '.codex', 'config.toml'), path.join(homeDir, '.gemini', '.env'), false);
  if (cwd) runScope(['project', 'local'], '專案', path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', '.env'), true);
  return ownership;
}

// A command-skill's disable-model-invocation, Codex's way: the yaml beside
// its SKILL.md, marked like every other generated file.
const commandYaml = (fields) => (fields && fields['disable-model-invocation'] !== undefined
  && String(fields['disable-model-invocation']) !== 'false')
  ? '# ' + MARK + ': disable-model-invocation, converted from the Claude command\npolicy:\n  allow_implicit_invocation: false\n'
  : '';

// ---- plugin parts (2026-12-19): LSP / monitors / workflows / bin / themes /
// channels / plugin settings / userConfig / data folders. Copilot LSP is
// native (lsp-config.json / .github/lsp.json, board entries hash-owned like
// MCP); Codex/Gemini LSP rides the MCP bridge (syncMcp adds the entries);
// workflows become skills; Gemini themes become an extension manifest;
// monitors/channels get a spec the board runs around board conversations
// (lib/chat.js); bin/ rides PATH at spawn (binPathFor); the rest is named
// in the report/ledger with its physical limit.
function partsCollect(homeDir, cwd) {
  const roots = partsRoots(homeDir, cwd);
  // Global destinations (personal skills/LSP/MCP) must not be deleted just
  // because this folder disables the plugin - syncing folder A was wiping
  // folder B's assets (red team round 3). Collect all personal plugins;
  // per-folder things (monitor/channel/bin) check `hereOff`.
  const here = new Set(roots.personal.map((x) => x.root));
  const projEnabled = roots.personalAll.filter((x) => x.projectEnabled);
  const parts = PluginParts.collect(homeDir, cwd,
    roots.personalAll.filter((x) => !x.projectEnabled),
    roots.project.concat(projEnabled));
  for (const pl of parts.plugins) if (pl.scope === 'personal' && !here.has(pl.root)) pl.hereOff = true;
  return parts;
}
function partsRoots(homeDir, cwd) {
  const personalAll = pluginRoots(homeDir);
  // Personally disabled but re-enabled in this project is a valid Claude
  // enablement; pluginRoots dropped it, so bring it back for this folder.
  if (cwd) {
    try {
      const installed = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
      const projOff = {};
      for (const f of [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
        try { Object.assign(projOff, parseJson(fs.readFileSync(f, 'utf8')).enabledPlugins || {}); } catch (e) {}
      }
      for (const [id, list] of Object.entries(installed)) {
        if (projOff[id] !== true || personalAll.some((x) => x.id === id)) continue;
        if ((Array.isArray(list) ? list : []).some((x) => x && x.installPath && (x.scope === 'project' || x.scope === 'local'))) continue;
        const pick = (Array.isArray(list) ? list : []).find((x) => x && x.installPath && (x.scope === 'user' || !x.scope));
        if (pick) personalAll.push({ plugin: String(id).split('@')[0], id, root: pick.installPath, projectEnabled: true });
      }
    } catch (e) {}
  }
  let personal = personalAll;
  const project = cwd ? projectPluginRoots(homeDir, cwd) : [];
  if (cwd) {
    const off = {};
    for (const f of [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
      try { Object.assign(off, parseJson(fs.readFileSync(f, 'utf8')).enabledPlugins || {}); } catch (e) {}
    }
    // Exact id match: kit@other-mkt:false must not disable kit@mkt.
    personal = personal.filter((x) => off[x.id] !== false);
    const projNames = new Set(project.map((x) => x.plugin));
    personal = personal.filter((x) => !projNames.has(x.plugin));
  }
  return { personal, personalAll, project };
}
function binPathFor(homeDir, cwd) {
  try {
    const { personal, project } = partsRoots(homeDir, cwd);
    return PluginParts.binDirs(homeDir, cwd, project, personal).map((b) => {   // project bin shadows personal, as project settings do
      // The snapshot sync already made (never create/sweep at turn start:
      // sweeping here could delete a snapshot converted hooks still point at).
      const info = snapshotInfo(homeDir, b.plugin, b.root);
      return info && info.present ? path.join(info.dir, 'bin') : b.dir;
    });
  } catch (e) { return []; }
}
// Monitor/channel specs for one folder, read by lib/chat.js at turn start.
function monitorSpecFile(homeDir, cwd) {
  return path.join(statePaths(homeDir).stateDir, 'monitors',
    crypto.createHash('sha1').update(normPathKey(cwd || homeDir)).digest('hex').slice(0, 16) + '.json');
}
function monitorSpecs(homeDir, cwd) {
  try {
    const j = parseJson(fs.readFileSync(monitorSpecFile(homeDir, cwd), 'utf8'));
    return j && j.mark === MARK ? j : { monitors: [], channels: [] };
  } catch (e) { return { monitors: [], channels: [] }; }
}
function syncParts(homeDir, cwd, want, report, prevParts, planned, emit, excludePrivate, kept) {
  const ownership = Object.assign({}, prevParts || {});
  const parts = partsCollect(homeDir, cwd);
  const word = want.codex && !want.copilot && !want.gemini ? 'Codex' : want.gemini ? 'Gemini' : want.copilot && !want.codex ? 'Copilot' : '對面';
  // workflows -> skills (personal shared folder; project per provider)
  const wfUsed = new Set();
  const wfEmit = (wf, plugin, scope) => {
    let script = '';
    try { script = fs.readFileSync(wf.file, 'utf8'); } catch (e) { report.errors.push(wf.file + '：讀不到'); return; }
    const root = plugin ? snapshotPlugin(homeDir, plugin, wf.root, report) : '';
    let name = sanitizeName((plugin ? plugin + '-' : '') + wf.name) || 'workflow';
    const wfKey = scope + ':' + name.toLowerCase();
    if (wfUsed.has(wfKey)) {
      let i = 2; while (wfUsed.has(scope + ':' + (name + '-' + i).toLowerCase())) i++;
      report.degraded.push('workflow「' + wf.name + '」轉過去的 skill 名 ' + name + ' 已被另一份 workflow 占用，改名叫「' + name + '-' + i + '」並存');
      name = name + '-' + i;
    }
    // Colliding with a real skill's folder: rename instead of silently
    // losing the workflow behind a hand-written-file skip.
    const skillBases = scope === 'personal' ? [path.join(homeDir, '.agents', 'skills')]
      : [path.join(cwd, '.agents', 'skills'), path.join(cwd, '.github', 'skills'), path.join(cwd, '.gemini', 'skills')];
    const takenBySkill = (n) => skillBases.some((base) => {
      const d = path.join(base, n);
      if (!fs.existsSync(path.join(d, 'SKILL.md'))) return false;
      try { const mk = parseJson(fs.readFileSync(path.join(d, '.' + MARK + '.json'), 'utf8'));
        return !(mk && mk.from === wf.file); } catch (e) { return true; }
    });
    if (takenBySkill(name)) {
      let i = 2; while (takenBySkill(name + '-' + i) || wfUsed.has(scope + ':' + (name + '-' + i).toLowerCase())) i++;
      report.degraded.push('workflow「' + wf.name + '」轉過去的 skill 名 ' + name + ' 已被同名 skill 占用，改名叫「' + name + '-' + i + '」並存');
      name = name + '-' + i;
    }
    wfUsed.add(scope + ':' + name.toLowerCase());
    const body = PluginParts.workflowSkill(name, resolveRoot(script, root || wf.root || ''), plugin, MARK);
    const dests = scope === 'personal'
      ? [[path.join(homeDir, '.agents', 'skills', name, 'SKILL.md'), 'home', 'shared']]
      : [...(want.codex ? [[path.join(cwd, '.agents', 'skills', name, 'SKILL.md'), 'project', 'codex']] : []),
         ...(want.copilot ? [[path.join(cwd, '.github', 'skills', name, 'SKILL.md'), 'project', 'copilot']] : []),
         ...(want.gemini ? [[path.join(cwd, '.gemini', 'skills', name, 'SKILL.md'), 'project', 'gemini']] : [])];
    for (const [dest, sc, tag] of dests) {
      if (sc === 'project' && gitTracked(gitInfo(cwd), dest)) {
        report.skipped.push('workflow「' + wf.name + '」→ ' + word + '：目的地 ' + dest + ' 已被 git 追蹤，看板產物不寫進去（會被 commit），跳過');
        if (kept) { kept.add(dest); kept.add(path.join(path.dirname(dest), '.' + MARK + '.json')); }
        continue;
      }
      emit(dest, body, wf.file, sc, tag);
      if (sc === 'project') excludePrivate(dest);
      const markFile = path.join(path.dirname(dest), '.' + MARK + '.json');
      if (sc === 'project' && gitTracked(gitInfo(cwd), markFile)) {
        report.skipped.push('workflow「' + wf.name + '」的標記檔 ' + markFile + ' 已被 git 追蹤，不覆寫');
      } else if (planned[dest]) try {
        let mark = null; try { mark = parseJson(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
        if (!mark || mark.from !== wf.file) {
          const tmp = markFile + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
          fs.writeFileSync(tmp, JSON.stringify({ from: wf.file, at: new Date().toISOString() }) + '\n');
          fs.renameSync(tmp, markFile);
        }
        if (sc === 'project') excludePrivate(markFile);   // holds an absolute local path
      } catch (e) {}
    }
    report.degraded.push('workflow「' + wf.name + '」→ ' + word + '：轉成 skill 帶著腳本，' + word + ' 沒有 workflow 執行環境（agent()/parallel() 那套），照腳本用 subagent 逐步執行，結構化回傳要自己檢查');
  };
  for (const sk of parts.skipped || []) report.skipped.push(sk.name + '：' + sk.why);
  for (const wf of parts.workflows) wfEmit(wf, '', wf.scope);
  for (const p of parts.plugins) for (const wf of p.workflows) wfEmit(Object.assign({}, wf, { root: p.root }), p.plugin, p.scope);
  // Copilot native LSP, hash-owned entries like MCP
  if (want.copilot) {
    const runLsp = (dest, scope, isProject) => {
      // a plugin's LSP config there but unreadable: this destination stays exactly as it is (2026-12-20 review)
      const badLsp = parts.plugins.filter((x) => x.lspBad && x.scope === scope);
      if (badLsp.length) {
        report.skipped.push('LSP → Copilot（' + dest + '）：plugin「' + badLsp.map((x) => x.plugin).join('、') + '」的 LSP 設定讀不懂，這次不轉、已轉的不刪');
        return;
      }
      if (isProject && gitTracked(gitInfo(cwd), dest)) {
        report.skipped.push('LSP → Copilot：目的地 ' + dest + ' 已被 git 追蹤，看板產物（含代入的 userConfig 值）不寫進去（會被 commit），跳過');
        return;
      }
      const desired = {};
      for (const p of parts.plugins.filter((x) => x.scope === scope)) {
        for (const l of p.lsp) {
          if (l.bad || !l.command) { report.skipped.push('LSP plugin「' + p.plugin + '」' + l.name + ' → Copilot：設定讀不懂或沒有 command，跳過'); continue; }
          let name = sanitizeName(p.plugin + '-' + l.name);
          if (desired[name]) {
            let i = 2; while (desired[name + '-' + i]) i++;
            report.degraded.push('LSP「' + p.plugin + ':' + l.name + '」→ Copilot：名字 ' + name + ' 已被另一台 server 占用，改名叫「' + name + '-' + i + '」並存');
            name = name + '-' + i;
          }
          const root = snapshotPlugin(homeDir, p.plugin, p.root, report);
          const deepSub = (v) => {
    if (typeof v === 'string') return sub(v);
    if (Array.isArray(v)) return v.map(deepSub);
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = deepSub(x); return o; }
    return v;
  };
  const sub = (v) => {
            let out = resolveRoot(String(v), root);
            if (p.dataDir) out = out.split('${CLAUDE_PLUGIN_DATA}').join(p.dataDir).split('$CLAUDE_PLUGIN_DATA').join(p.dataDir);
            const r = PluginParts.substituteUserConfig(out, p.userConfig);
            for (const k of r.missing) report.degraded.push('LSP「' + p.plugin + ':' + l.name + '」→ Copilot：userConfig「' + k + '」是敏感值或還沒填，沒有代入，server 可能起不來');
            return r.text;
          };
          if (l.settings !== undefined) report.degraded.push('LSP「' + p.plugin + ':' + l.name + '」→ Copilot：settings 欄位 Copilot 的 lsp-config 沒有對應，不帶過去');
          desired[name] = { command: sub(l.command), args: l.args.map(sub),
            fileExtensions: l.extensionToLanguage,
            ...(Object.keys(l.env).length ? { env: Object.fromEntries(Object.entries(l.env).map(([k, v]) => [k, sub(v)])) } : {}),
            ...(l.initializationOptions !== undefined ? { initializationOptions: deepSub(l.initializationOptions) } : {}) };
        }
      }
      const prev = (ownership[dest] && ownership[dest].names) || {};
      const cur = readJsonState(dest);
      if (!Object.keys(desired).length && !Object.keys(prev).length) {
        // No LSP: no shell file (#36). A board-owned empty shell from an
        // older sync is removed; a hand file is left exactly as found.
        if (cur.state === 'ok' && ownership[dest]
          && stable(cur.obj) === stable({ lspServers: {} })) {
          try { fs.rmSync(dest, { force: true }); report.removed.push(dest); } catch (e) {}
          delete ownership[dest];
        }
        return;
      }
      if (cur.state === 'bad') { report.skipped.push('LSP → Copilot（' + dest + '）：檔案讀不懂，原檔不動'); return; }
      const obj = cur.obj && typeof cur.obj === 'object' ? cur.obj : {};
      if (badMap(obj.lspServers)) {
        report.skipped.push('LSP → Copilot（' + dest + '）：lspServers 形狀看不懂，原檔不動'); return;
      }
      const servers = obj.lspServers && typeof obj.lspServers === 'object' ? Object.assign({}, obj.lspServers) : {};
      const names = {};
      for (const [name, entry] of Object.entries(desired)) {
        if (servers[name] && prev[name] !== entryHash(servers[name])) {
          report.skipped.push('LSP「' + name + '」→ Copilot：' + dest + ' 已有手寫的同名 server，不覆寫');
          if (prev[name]) names[name] = prev[name];
          continue;
        }
        servers[name] = entry; names[name] = entryHash(entry);
      }
      for (const name of Object.keys(prev)) {
        if (!(name in desired) && servers[name] && prev[name] === entryHash(servers[name])) delete servers[name];
        else if (!(name in desired) && servers[name]) names[name] = prev[name];
      }
      const next = Object.assign({}, obj, { lspServers: servers });
      if (stable(next) !== stable(obj)) {
        try { writeSharedFile(dest, JSON.stringify(next, null, 2) + '\n', cur.state === 'ok'); report.synced.push(dest); }
        catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
      }
      if (Object.keys(names).length || ownership[dest]) ownership[dest] = { provider: 'copilot', scope, names };
      planned[dest] = { fp: sha1(stable(names)), scope: isProject ? 'project' : 'home', from: 'claude lsp', provider: 'copilot', ...(isProject ? { cwd } : {}) };
      if (isProject && Object.keys(names).length) excludePrivate(dest);
    };
    runLsp(path.join(homeDir, '.copilot', 'lsp-config.json'), 'personal', false);
    if (cwd) runLsp(path.join(cwd, '.github', 'lsp.json'), 'project', true);
  }
  // Gemini themes -> extension manifest (personal; project stays in project)
  if (want.gemini) {
    const runThemes = (themes, dest, scope) => {
      const converted = [];
      const themeNames = new Set();
      for (const t of themes) {
        if (themeNames.has(String(t.name).toLowerCase())) { report.degraded.push('theme「' + t.name + '」→ Gemini：同名 theme 已先到，這份不帶（兩份同名 Gemini 分不出）'); continue; }
        themeNames.add(String(t.name).toLowerCase());
        if (t.bad) { report.skipped.push('theme「' + t.name + '」→ Gemini：檔案讀不懂，跳過'); continue; }
        const g = PluginParts.geminiTheme(t);
        if (!g) { report.degraded.push('theme「' + t.name + '」→ Gemini：顏色欄位沒有一個對得上 Gemini 的 theme 格式，不轉'); continue; }
        converted.push(g.theme);
        if (g.dropped) report.degraded.push('theme「' + t.name + '」→ Gemini：' + g.dropped + ' 個顏色欄位沒有對應，沒有帶過去');
      }
      if (scope === 'project' && gitTracked(gitInfo(cwd), dest)) {
        report.skipped.push('theme → Gemini：目的地 ' + dest + ' 已被 git 追蹤，看板產物不寫進去（會被 commit），跳過');
        return;
      }
      if (!converted.length && !ownership[dest]) return;
      const body = JSON.stringify({ name: 'session-board-themes', version: '1.0.0',
        description: MARK + ': themes converted from Claude - edit the Claude originals, not this file', themes: converted }, null, 2) + '\n';
      emit(dest, body, 'claude themes', scope === 'project' ? 'project' : 'home', 'gemini');
      if (scope === 'project' && planned[dest]) excludePrivate(dest);
      ownership[dest] = { provider: 'gemini', scope, names: {} };
    };
    const personal = parts.themes.filter((t) => t.scope === 'personal')
      .concat(parts.plugins.filter((p) => p.scope === 'personal').flatMap((p) => p.themes));
    runThemes(personal, path.join(homeDir, '.gemini', 'extensions', 'session-board-themes', 'gemini-extension.json'), 'personal');
    if (cwd) {
      const project = parts.themes.filter((t) => t.scope === 'project')
        .concat(parts.plugins.filter((p) => p.scope === 'project').flatMap((p) => p.themes));
      runThemes(project, path.join(cwd, '.gemini', 'extensions', 'session-board-themes', 'gemini-extension.json'), 'project');
    }
  }
  // monitors + channels spec for the board runtime (all providers: the
  // board runs them around board conversations; terminal sessions of the
  // other providers do not get them - said in the report)
  {
    const monitors = [], channels = [];
    for (const p of parts.plugins) {
      const root = snapshotPlugin(homeDir, p.plugin, p.root, report);
      for (const sk of p.skipped || []) report.skipped.push('plugin「' + p.plugin + '」' + sk.name + '：' + sk.why);
      for (const m of p.monitors) {
        if (p.hereOff) continue;
        if (m.bad) { report.skipped.push('monitor plugin「' + p.plugin + '」' + m.name + '：設定讀不懂，跳過'); continue; }
        if (m.when && !['always', 'session-start', 'sessionStart'].includes(m.when)) {
          report.degraded.push('monitor「' + p.plugin + ':' + m.name + '」的觸發條件是 ' + m.when + '，看板代行只跑常駐型，這條不代跑（不拿掉條件變常駐）');
          continue;
        }
        const cmd = shellResolve(m.command, { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: p.dataDir || null });
        if (cmd.includes('${user_config.')) report.degraded.push('monitor「' + p.plugin + ':' + m.name + '」：指令是 shell 字串，userConfig 值不代入（特殊字元會改變指令），${user_config.*} 原樣留著、可能跑不起來');
        monitors.push({ name: p.plugin + ':' + m.name, command: cmd, cwd: p.scope === 'project' ? cwd : '', scope: p.scope });
      }
      for (const c of p.channels) {
        if (p.hereOff) continue;
        let entry = null;
        for (const f of [path.join(p.root, '.claude-plugin', 'plugin.json'), path.join(p.root, '.mcp.json')]) {
          try { const j = parseJson(fs.readFileSync(f, 'utf8')); if ((j.mcpServers || {})[c.server]) entry = j.mcpServers[c.server]; } catch (e) {}
        }
        if (entry && entry.disabled) { report.degraded.push('channel「' + p.plugin + ':' + c.name + '」的 server 在 Claude 是停用的，不代跑（停用的不復活）'); continue; }
        // Claude channels are per-session opt-in (--channels), never
        // automatic: the board must not start one the user never enabled.
        let chanOn = false;
        try {
          const st = parseJson(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8'));
          chanOn = st.channelsEnabled === true
            || (Array.isArray(st.allowedChannelPlugins) && st.allowedChannelPlugins.some((x) => x === p.id || (!String(x).includes('@') && x === p.plugin)));
        } catch (e) {}
        if (!chanOn) { report.degraded.push('channel「' + p.plugin + ':' + c.name + '」：Claude 是逐次啟用的（--channels），看板不自動代跑；settings.json 開 channelsEnabled 或 allowedChannelPlugins 列入才代跑'); continue; }
        if (!entry || !entry.command) report.degraded.push('channel「' + p.plugin + ':' + c.name + '」的 server 不是 stdio 型或找不到，看板代跑不了，推播不會進來');
        channels.push({ name: p.plugin + ':' + c.name, server: c.server, plugin: p.plugin, root, scope: p.scope, dataDir: p.dataDir, userConfig: p.userConfig, entryFp: sha1(JSON.stringify(entry || {}) + root + JSON.stringify(p.userConfig || []) + (p.dataDir || '')) });
      }
      for (const b of p.bins) if (!b.executable) report.degraded.push('plugin「' + p.plugin + '」bin/' + b.name + ' 沒有執行權限，進 PATH 也執行不了');
      if (p.bins.length) (report.proxy = report.proxy || []).push('plugin「' + p.plugin + '」bin/（' + p.bins.map((b) => b.name).join('、')
        + '）：看板開 ' + word + ' 對話時把快照的 bin/ 加進 PATH，指令照打；在終端機自己開的 ' + word + ' 沒有這個 PATH');
      if (p.pluginSettings) {
        if (p.pluginSettings.bad) report.skipped.push('plugin「' + p.plugin + '」settings.json：讀不懂，跳過');
        else {
          const o = p.pluginSettings.obj;
          if (o.agent) report.degraded.push('plugin「' + p.plugin + '」settings.json agent「' + o.agent + '」：對面沒有「plugin 指定主 agent」這種設定（物理限制），那個 agent 本身有轉過去，要用時自己派');
          if (o.subagentStatusLine) report.degraded.push('plugin「' + p.plugin + '」settings.json subagentStatusLine：對面沒有對應的狀態列（物理限制），不帶過去');
          for (const k of Object.keys(o)) if (!['agent', 'subagentStatusLine'].includes(k)) report.degraded.push('plugin「' + p.plugin + '」settings.json ' + k + '：plugin settings 文件只列 agent/subagentStatusLine，這個鍵不帶過去');
        }
      }
      for (const u of p.userConfig) {
        if (u.sensitive) report.degraded.push('plugin「' + p.plugin + '」userConfig「' + u.key + '」：敏感值存在系統憑證庫，看板不讀也不轉交（物理限制），用到它的 MCP/LSP/hook 在對面可能起不來，要在對面自己填');
        else if (u.hasValue || u.fromDefault) (report.proxy = report.proxy || []).push('plugin「' + p.plugin + '」userConfig「' + u.key + '」：值' + (u.fromDefault ? '（用預設值）' : '') + '代入轉過去的 MCP/LSP 設定，值不進報告');
        else report.degraded.push('plugin「' + p.plugin + '」userConfig「' + u.key + '」：還沒填也沒有預設值，用到它的設定在對面可能起不來');
      }
      if (p.dataDir) (report.proxy = report.proxy || []).push('plugin「' + p.plugin + '」資料目錄（' + p.dataDir + '）：轉過去的 hook/MCP 指向同一份原地資料，狀態兩邊共用；看板不複製（複製了兩邊狀態就分叉）');
      for (const t of p.themes) {
        if (want.codex) report.degraded.push('theme「' + t.name + '」→ Codex：Codex 只有內建 theme 名稱、沒有自訂 theme 檔（物理限制），顏色不帶過去');
        if (want.copilot) report.degraded.push('theme「' + t.name + '」→ Copilot：Copilot 只有內建 theme 名稱設定、沒有自訂 theme 檔（物理限制），顏色不帶過去');
      }
    }
    for (const t of parts.themes) {
      if (want.codex) report.degraded.push('theme「' + t.name + '」→ Codex：只有內建 theme 名稱（物理限制），不帶過去');
      if (want.copilot) report.degraded.push('theme「' + t.name + '」→ Copilot：只有內建 theme 名稱（物理限制），不帶過去');
    }
    if (monitors.length) (report.proxy = report.proxy || []).push('monitors（' + monitors.map((m) => m.name).join('、')
      + '）：看板在看板開的對話期間代跑，輸出併進下一則訊息；在終端機自己開的 ' + word + ' 不會跑');
    if (channels.length) (report.proxy = report.proxy || []).push('channels（' + channels.map((c) => c.name).join('、')
      + '）：看板代跑 channel 的 MCP server，推播併進下一則訊息；只涵蓋看板開的對話');
    const specFile = monitorSpecFile(homeDir, cwd);
    try {
      let existing = null; try { existing = fs.readFileSync(specFile, 'utf8'); } catch (e) {}
      if (!monitors.length && !channels.length) {
        // No monitors/channels: no empty spec shell (#36); remove our own.
        if (existing !== null) {
          try { if (parseJson(existing).mark === MARK) fs.rmSync(specFile, { force: true }); } catch (e) {}
        }
      } else {
        const body = JSON.stringify({ mark: MARK, cwd: cwd || '', monitors, channels }, null, 2) + '\n';
        fs.mkdirSync(path.dirname(specFile), { recursive: true, mode: 0o700 });
        if (existing !== body) {
          const tmp = specFile + '.' + MARK + '.tmp-' + process.pid;
          fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, specFile);
        }
      }
    } catch (e) { report.errors.push('monitor/channel spec 寫不進去：' + String((e && e.message) || e).slice(0, 120)); }
  }
  return ownership;
}

// ---- source registry + direction (2026-12-20) ----
// No provider is hard-coded as the source. An asset's origin is where its
// hand-written/native form lives; a board product (mark file or mark
// comment) is never a source and never converts back to its origin. A
// hand-written Codex skill therefore converts to Claude/Copilot/Gemini,
// and the Claude copy it produces does not bounce back onto the original.
const PROVIDER_WORD = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' };
function sourceOfPath(homeDir, cwd, file) {
  const f = normPathKey(file || '');
  const under = (dir) => { if (!dir) return false; const d = normPathKey(dir);
    return f === d || f.startsWith(d + path.sep); };
  const eq = (x) => f === normPathKey(x);
  if (under(path.join(homeDir, '.claude')) || eq(path.join(homeDir, '.claude.json'))
    || (cwd && (under(path.join(cwd, '.claude')) || eq(path.join(cwd, 'CLAUDE.md')) || eq(path.join(cwd, 'CLAUDE.local.md'))))) return 'claude';
  if (under(path.join(homeDir, '.codex')) || under(path.join(homeDir, '.agents'))
    || (cwd && (under(path.join(cwd, '.codex')) || under(path.join(cwd, '.agents'))))) return 'codex';
  if (under(path.join(homeDir, '.copilot')) || (cwd && under(path.join(cwd, '.github')))) return 'copilot';
  if (under(path.join(homeDir, '.gemini')) || (cwd && (under(path.join(cwd, '.gemini')) || eq(path.join(cwd, 'GEMINI.md'))))) return 'gemini';
  if (cwd && eq(path.join(cwd, 'AGENTS.md'))) return 'codex';
  return '';
}
function boardProductOrigin(content) {
  // The mark sits at the top of a generated file; a hand-written asset
  // that merely mentions it deep in its body is still a source.
  const head = String(content || '').slice(0, 1024);
  const m = new RegExp(MARK + ':\\s*origin=(\\w+)').exec(head);
  if (m) return m[1];
  if (head.includes(MARK + ': generated from')) return 'board';
  return '';
}
const skillDestDir = (homeDir, cwd, scope, provider) => scope === 'project'
  ? path.join(cwd, { claude: '.claude', codex: '.agents', copilot: '.github', gemini: '.gemini' }[provider], 'skills')
  : path.join(homeDir, { claude: '.claude', codex: '.agents', copilot: '.copilot', gemini: '.gemini' }[provider], 'skills');
function nativeSkillDirs(homeDir, cwd, scope, origin) {
  if (scope === 'project') {
    return origin === 'codex' ? [path.join(cwd, '.agents', 'skills'), path.join(cwd, '.codex', 'skills')]
      : origin === 'copilot' ? [path.join(cwd, '.github', 'skills')]
      : [path.join(cwd, '.gemini', 'skills')];
  }
  return origin === 'codex' ? [path.join(homeDir, '.agents', 'skills'), path.join(homeDir, '.codex', 'skills')]
    : origin === 'copilot' ? [path.join(homeDir, '.copilot', 'skills')]
    : [path.join(homeDir, '.gemini', 'skills')];
}
function listNativeSkills(homeDir, cwd, scope, origin) {
  const out = [];
  const seen = new Set();
  for (const base of nativeSkillDirs(homeDir, cwd, scope, origin)) {
    let names = []; try { names = fs.readdirSync(base).sort(); } catch (e) { continue; }
    for (const n of names) {
      if (n.startsWith('.') || seen.has(n.toLowerCase())) continue;
      const dir = path.join(base, n);
      let st; try { st = fs.lstatSync(dir); } catch (e) { continue; }
      if (!st.isDirectory() || !fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      if (fs.existsSync(path.join(dir, SKILL_MARK)) || fs.existsSync(path.join(dir, '.session-board-sync.json'))) continue;
      let text = ''; try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch (e) { continue; }
      if (boardProductOrigin(text)) continue;   // our product: not a source
      seen.add(n.toLowerCase());
      out.push({ name: n, dir, file: path.join(dir, 'SKILL.md'), origin, scope });
    }
  }
  return out;
}
// A TOML string value in any of its real shapes: basic "...", literal
// '...', and the multiline forms real Codex/Gemini files use for
// developer_instructions/prompt ("""...""" / '''...'''). The single-line
// double-quote-only read silently dropped those agents/commands whole.
function tomlString(text, key) {
  const src = stripBom(text);
  let m = new RegExp('^' + key + '\\s*=\\s*"""([\\s\\S]*?)"""', 'm').exec(src);
  if (m) {
    let v = m[1].replace(/^\r?\n/, '');
    try { v = parseJson('"' + v.replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"'); } catch (e) {}
    return v;
  }
  m = new RegExp("^" + key + "\\s*=\\s*'''([\\s\\S]*?)'''", 'm').exec(src);
  if (m) return m[1].replace(/^\r?\n/, '');
  m = new RegExp('^' + key + '\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")', 'm').exec(src);
  if (m) { try { return parseJson(m[1]); } catch (e) { return ''; } }
  m = new RegExp("^" + key + "\\s*=\\s*'([^']*)'", 'm').exec(src);
  return m ? m[1] : '';
}
function listNativeAgents(homeDir, cwd, scope, origin) {
  const out = [];
  const base = scope === 'project'
    ? path.join(cwd, { codex: '.codex', copilot: '.github', gemini: '.gemini' }[origin], 'agents')
    : path.join(homeDir, { codex: '.codex', copilot: '.copilot', gemini: '.gemini' }[origin], 'agents');
  let names = []; try { names = fs.readdirSync(base).sort(); } catch (e) { return out; }
  for (const n of names) {
    const file = path.join(base, n);
    let st; try { st = fs.lstatSync(file); } catch (e) { continue; }
    if (!st.isFile()) continue;
    let name = '', description = '', body = '', dropped = [];
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    if (boardProductOrigin(text)) continue;
    if (origin === 'codex') {
      if (!n.endsWith('.toml')) continue;
      name = tomlString(text, 'name') || n.slice(0, -5); description = tomlString(text, 'description');
      body = tomlString(text, 'developer_instructions');
      dropped = ['sandbox_mode', 'model', 'nickname_candidates', 'mcp_servers', 'skills']
        .filter((k) => new RegExp('^' + k + '\\s*=', 'm').test(text));
    } else {
      if (origin === 'copilot' ? !n.endsWith('.agent.md') : !n.endsWith('.md')) continue;
      const parsed = parseFrontmatter(text);
      name = parsed.fields.name || n.replace(/\.agent\.md$/, '').replace(/\.md$/, '');
      description = parsed.fields.description || ''; body = parsed.body;
      dropped = Object.keys(parsed.fields).filter((k) => !['name', 'description'].includes(k));
    }
    if (!name || !body.trim()) continue;
    out.push({ name: sanitizeName(name), description: String(description || name), body: body.trim(), file, origin, scope, dropped });
  }
  return out;
}
function listNativeCommands(homeDir, cwd, scope, origin) {
  const out = [];
  if (origin === 'copilot') {
    const base = scope === 'project' ? path.join(cwd, '.github', 'prompts') : path.join(homeDir, '.copilot', 'prompts');
    let names = []; try { names = fs.readdirSync(base).sort(); } catch (e) { return out; }
    for (const n of names) {
      if (!n.endsWith('.prompt.md')) continue;
      const file = path.join(base, n);
      try { if (!fs.lstatSync(file).isFile()) continue; } catch (e) { continue; }   // a linked prompt must not smuggle an outside file in
      let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
      if (boardProductOrigin(text)) continue;
      const parsed = parseFrontmatter(text);
      out.push({ name: sanitizeName(n.slice(0, -10)), description: String(parsed.fields.description || n.slice(0, -10)),
        body: parsed.body.trim(), file, origin, scope });
    }
  } else if (origin === 'gemini') {
    const base = scope === 'project' ? path.join(cwd, '.gemini', 'commands') : path.join(homeDir, '.gemini', 'commands');
    let names = []; try { names = fs.readdirSync(base).sort(); } catch (e) { return out; }
    for (const n of names) {
      if (!n.endsWith('.toml')) continue;
      const file = path.join(base, n);
      try { if (!fs.lstatSync(file).isFile()) continue; } catch (e) { continue; }
      let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
      if (boardProductOrigin(text)) continue;
      const prompt = tomlString(text, 'prompt');
      const get = (k) => tomlString(text, k);
      if (!prompt) continue;
      out.push({ name: sanitizeName(n.slice(0, -5)), description: get('description') || n.slice(0, -5),
        body: prompt, file, origin, scope });
    }
  }
  return out;
}
// Convert hand-written non-Claude assets to the other homes. ctx carries
// the sync's emit/planned/kept/report so products join the same ownership
// and sweep rules. Returns the source registry for the manifest.
function syncNativeAssets(homeDir, cwd, targets, ctx) {
  const { emit, planned, kept, report, prevSources, convOpts, excludePrivate } = ctx;
  const registry = {};
  const scopes = cwd ? ['personal', 'project'] : ['personal'];
  const allTargets = [...new Set(['claude', ...targets])];
  for (const scope of scopes) {
    for (const origin of ['codex', 'copilot', 'gemini']) {
      const dests = allTargets.filter((t) => t !== origin);
      // skills
      for (const s of listNativeSkills(homeDir, cwd, scope, origin)) {
        const key = scope + ':skill:' + origin + ':' + s.name;
        const products = [];
        for (const target of dests) {
          const dst = path.join(skillDestDir(homeDir, cwd, scope, target), s.name);
          if (planned[path.join(dst, 'SKILL.md')]
            || Object.keys(planned).some((k) => k.toLowerCase() === path.join(dst, 'SKILL.md').toLowerCase())) {
            report.degraded.push('skill ' + s.name + '（來源 ' + PROVIDER_WORD[origin] + '）→ ' + PROVIDER_WORD[target]
              + '：同名 skill 已由另一來源轉過去，這份不覆寫');
            continue;
          }
          let mark = null;
          try { mark = parseJson(fs.readFileSync(path.join(dst, SKILL_MARK), 'utf8')); } catch (e) {}
          if (fs.existsSync(dst) && !(mark && mark.from === s.dir)) {
            report.skipped.push('skill ' + s.name + '（來源 ' + PROVIDER_WORD[origin] + '）→ ' + PROVIDER_WORD[target]
              + '：目的地已有同名手寫 skill，不覆寫');
            kept.add(path.join(dst, 'SKILL.md'));
            continue;
          }
          try {
            const tmp = dst + '.' + MARK + '.tmp-' + process.pid;
            fs.rmSync(tmp, { recursive: true, force: true });
            copySkillDir(s.dir, tmp, s.dir, { rename: s.name });
            fs.writeFileSync(path.join(tmp, SKILL_MARK),
              JSON.stringify({ from: s.dir, origin, at: new Date().toISOString() }) + '\n');
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            if (mark) fs.rmSync(dst, { recursive: true, force: true });
            fs.renameSync(tmp, dst);
            planned[path.join(dst, 'SKILL.md')] = { fp: sha1(fs.readFileSync(path.join(dst, 'SKILL.md'), 'utf8')),
              scope: scope === 'project' ? 'project' : 'home', from: origin + ' skill ' + s.file, provider: target,
              ...(scope === 'project' ? { cwd } : {}) };
            products.push(dst);
            report.synced.push(dst);
            // A project skill copy is a generated file in a repo: exclude
            // it like every other project output, or it pollutes git
            // status and can be committed with whatever the skill holds.
            if (scope === 'project' && excludePrivate) excludePrivate(dst);
          } catch (e) { report.errors.push(dst + '：' + String((e && e.message) || e).slice(0, 120)); }
        }
        registry[key] = { kind: 'skill', name: s.name, origin, scope, path: s.dir, targets: dests, products };
        report.proxy.push('skill ' + s.name + '：來源 ' + PROVIDER_WORD[origin] + '（手寫）→ '
          + dests.map((t) => PROVIDER_WORD[t]).join('／') + '；轉換產物不回寫 ' + PROVIDER_WORD[origin]);
      }
      // agents
      for (const a of listNativeAgents(homeDir, cwd, scope, origin)) {
        const key = scope + ':agent:' + origin + ':' + a.name;
        const products = [];
        const md = '---\nname: ' + yamlStr(a.name) + '\ndescription: ' + yamlStr(a.description) + '\n---\n'
          + '<!-- ' + MARK + ': origin=' + origin + ' generated from ' + a.file + ' - edit the '
          + PROVIDER_WORD[origin] + ' original, not this file -->\n\n' + a.body + '\n';
        if (a.dropped && a.dropped.length) report.degraded.push('agent ' + a.name + '（來源 ' + PROVIDER_WORD[origin]
        + '）：欄位 ' + a.dropped.join(', ') + ' 沒有帶過去（工具/權限限制可能因此變寬）');
      const src = { name: a.name, outName: a.name, file: a.file, root: path.dirname(a.file), origin };
        for (const target of dests) {
          const base = scope === 'project'
            ? path.join(cwd, { claude: '.claude', codex: '.codex', copilot: '.github', gemini: '.gemini' }[target], 'agents')
            : path.join(homeDir, { claude: '.claude', codex: '.codex', copilot: '.copilot', gemini: '.gemini' }[target], 'agents');
          const dest = target === 'codex' ? path.join(base, a.name + '.toml')
            : target === 'copilot' ? path.join(base, a.name + '.agent.md')
            : path.join(base, a.name + '.md');
          let destHand = false;
          try { destHand = fs.existsSync(dest) && !boardProductOrigin(fs.readFileSync(dest, 'utf8')); }
          catch (e) { destHand = true; }   // a directory/unreadable dest is not ours to write over
          if (planned[dest] || Object.keys(planned).some((k) => k.toLowerCase() === dest.toLowerCase()) || destHand) {
            report.degraded.push('agent ' + a.name + '（來源 ' + PROVIDER_WORD[origin] + '）→ ' + PROVIDER_WORD[target]
              + '：同名 agent 已存在（另一來源），兩份同名分不出，這份不覆寫');
            continue;
          }
          const content = target === 'codex' ? toCodexAgent(src, md, report, convOpts)
            : target === 'copilot' ? toCopilotAgent(src, md, report, convOpts)
            : target === 'gemini' ? toGeminiAgent(src, md, report, convOpts) : md;
          emit(dest, content, origin + ' agent ' + a.file, scope === 'project' ? 'project' : 'home', target);
          if (planned[dest]) products.push(dest);
        }
        registry[key] = { kind: 'agent', name: a.name, origin, scope, path: a.file, targets: dests, products };
      }
      // commands (Copilot prompts / Gemini commands; Codex commands are skills)
      for (const c of listNativeCommands(homeDir, cwd, scope, origin)) {
        const key = scope + ':command:' + origin + ':' + c.name;
        const products = [];
        const md = '---\ndescription: ' + yamlStr(c.description) + '\n---\n'
          + '<!-- ' + MARK + ': origin=' + origin + ' generated from ' + c.file + ' - edit the '
          + PROVIDER_WORD[origin] + ' original, not this file -->\n\n' + c.body + '\n';
        const src = { name: c.name, outName: c.name, invocation: c.name, file: c.file, root: path.dirname(c.file), origin };
        for (const target of dests) {
          if (target === 'claude') {
            const dest = scope === 'project' ? path.join(cwd, '.claude', 'commands', c.name + '.md')
              : path.join(homeDir, '.claude', 'commands', c.name + '.md');
            emit(dest, md, origin + ' command ' + c.file, scope === 'project' ? 'project' : 'home', 'claude');
            if (planned[dest]) products.push(dest);
          } else if (target === 'copilot') {
            const dest = scope === 'project' ? path.join(cwd, '.github', 'prompts', c.name + '.prompt.md')
              : path.join(homeDir, '.copilot', 'prompts', c.name + '.prompt.md');
            emit(dest, toCopilotPrompt(src, md, report, convOpts), origin + ' command ' + c.file,
              scope === 'project' ? 'project' : 'home', 'copilot');
            if (planned[dest]) products.push(dest);
          } else if (target === 'gemini') {
            const dest = scope === 'project' ? path.join(cwd, '.gemini', 'commands', c.name + '.toml')
              : path.join(homeDir, '.gemini', 'commands', c.name + '.toml');
            emit(dest, toGeminiCommand(src, md, report, convOpts), origin + ' command ' + c.file,
              scope === 'project' ? 'project' : 'home', 'gemini');
            if (planned[dest]) products.push(dest);
          }
          // Codex target: commands are skills there; the skill path above
          // covers Codex-native, and a prompt-as-skill conversion is named
          // in the ledger rather than silently dropped.
          if (target === 'codex') report.degraded.push('command ' + c.name + '（來源 ' + PROVIDER_WORD[origin]
            + '）→ Codex：Codex 沒有 command 檔（要用 skill），這條沒有轉成 skill，留在 ' + PROVIDER_WORD[origin] + '／其他家');
        }
        registry[key] = { kind: 'command', name: c.name, origin, scope, path: c.file, targets: dests, products };
      }
    }
  }
  // Source removed: its marked products go too, hand files never.
  for (const [key, rec] of Object.entries(prevSources || {})) {
    if (registry[key] || !rec || !rec.path) continue;
    if (rec.scope === 'project' && !cwd) { registry[key] = rec; continue; }
    if (fs.existsSync(rec.path)) { registry[key] = rec; continue; }
    for (const prod of rec.products || []) {
      try {
        if (rec.kind === 'skill') {
          const mark = parseJson(fs.readFileSync(path.join(prod, SKILL_MARK), 'utf8'));
          if (mark && mark.from === rec.path) { fs.rmSync(prod, { recursive: true, force: true }); report.removed.push(prod); }
        } else {
          const text = fs.readFileSync(prod, 'utf8');
          if (boardProductOrigin(text) === rec.origin) { fs.rmSync(prod, { force: true }); report.removed.push(prod); }
        }
      } catch (e) {}
    }
  }
  return registry;
}

// ---- sync engine ----
// o.provider: 'codex' | 'copilot' | 'gemini' | '' (codex+copilot, the old
// behaviour, for callers with no target - a no-target sync does not start
// writing a third provider's setup by itself, 2026-12-18). o.hooks: false
// switches converted hooks off for the target provider (default on). See the
// header for why both exist (2026-12-12).
function syncPortability(homeDir = os.homedir(), cwd = '', o = {}) {
  const provider = ['codex', 'copilot', 'gemini', 'claude'].includes(o.provider) ? o.provider : '';
  const wantCodex = !provider || provider === 'codex';
  const wantCopilot = !provider || provider === 'copilot';
  const wantGemini = provider === 'gemini';
  const wantClaude = provider === 'claude';
  // Home as the project folder: personal and project destinations are the
  // same files, and running both layers made them delete each other's
  // entries (review #29). The personal layer alone covers settings, MCP,
  // hooks and the other project assets. The one exception is the project
  // CLAUDE.md mirror (#26): ~/CLAUDE.md is a file of its own (not the
  // personal ~/.claude/CLAUDE.md) and still mirrors to ~/AGENTS.md /
  // ~/GEMINI.md, its stale mirror removed the same way - that part runs
  // with the home folder as its folder (mirrorCwd), nothing else does.
  let homeCwd = false;
  if (cwd && samePath(cwd, homeDir)) { homeCwd = true; cwd = ''; }
  const mirrorCwd = homeCwd ? homeDir : cwd;
  const hooksOn = o.hooks !== false;
  // the project mirror each provider reads: AGENTS.md for Codex/Copilot,
  // GEMINI.md for Gemini - a sync writes only its own provider's (2026-12-18)
  const mirrors = [...(wantCodex || wantCopilot ? ['AGENTS.md'] : []), ...(wantGemini ? ['GEMINI.md'] : [])];
  migrateState(homeDir);
  const report = { synced: [], unchanged: [], removed: [], skipped: [], degraded: [], proxy: [], errors: [], conflicts: [], snapshots: [], mappings: [], provider, hooksOff: !hooksOn, mcp: { converted: [], native: [] } };
  if (homeCwd) report.degraded.push('專案資料夾就是家目錄：個人層和專案層目的地相同，只跑個人層，免得兩層互刪對方的條目（家目錄裡的 CLAUDE.md 照樣鏡像成 AGENTS.md／GEMINI.md）');
  const convOpts = { modelMap: o.modelMap };
  const { manifestFile, shimFile, transcriptFile, handlersFile, mcpProxyFile, lspBridgeFile } = statePaths(homeDir);
  let prev = { outputs: {} };
  try { prev = parseJson(fs.readFileSync(manifestFile, 'utf8')) || prev; } catch (e) {}
  const merges = (prev && prev.merges) || {};
  const planned = {};   // dest -> {fp, scope}
  const kept = new Set();   // dests left alone this run (hand-written): the orphan sweep must not take them either
  const ours = isOurs;
  const gi = cwd ? gitInfo(cwd) : null;
  const mirrorGi = homeCwd ? gitInfo(homeDir) : gi;   // the home folder may be a (dotfiles) repo of its own
  sharedWriteGuard = cwd ? (dest) => {
    const r = path.resolve(dest), c = path.resolve(cwd);
    return (r === c || r.startsWith(c + path.sep)) && parentEscapes(cwd, dest);
  } : null;
  // Memory (2026-12-19): harvest what the target provider learned back into
  // Claude first, so this same sync carries the merged memory across.
  const memHarvest = Object.assign({}, prev.memoryHarvest || {});
  // Memory direction is by origin, like every asset: what a provider
  // natively learned converts to the other homes; the board's own mirror
  // sections never convert back to their source. Global provider memory
  // goes to the global destination, never into whichever project synced.
  for (const prov of ['codex', 'gemini']) {
    if (provider && provider !== prov && provider !== 'claude') continue;
    const rec = Memory.harvest(homeDir, cwd, gi && gi.top, prov, memHarvest[prov], report);
    if (rec) memHarvest[prov] = rec; else delete memHarvest[prov];
  }
  const mem = Memory.collect(homeDir, cwd, gi && gi.top);
  const excludePrivate = (file) => {
    if (kept.has(file)) return false;
    if (report.conflicts.some((c) => c.dest === file)) return false;
    return gitExclude(gi, file);
  };
  // the same, for the CLAUDE.md mirror's own folder (the home folder when it is the project)
  const excludeMirror = (file) => {
    if (kept.has(file)) return false;
    if (report.conflicts.some((c) => c.dest === file)) return false;
    return gitExclude(mirrorGi, file);
  };
  const writeAtomic = (dest, content) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
    try {
      // 0600: generated files can carry private-derived content (memory,
      // CLAUDE.local.md, hook commands with inline secrets). Same user
      // reads them either way; other local users should not.
      fs.writeFileSync(tmp, content, { mode: 0o600 });
      fs.renameSync(tmp, dest);   // a crash mid-write must not leave a half-written hooks.json behind
      try { fs.chmodSync(dest, 0o600); } catch (e) {}
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
  };
  // One output: write only when changed, never over a file we did not mark. The
  // manifest listing a dest is NOT proof it is still ours: the user may have
  // replaced a generated file with their own since, and that hand-written file
  // is exactly the one the promise protects (self-review 2026-12-11, measured:
  // it was overwritten).
  const emit = (dest, content, from, scope, tag, ownCwd) => {
    const cwd0 = cwd;
    { const cwd = ownCwd || cwd0;   // the project folder this output belongs to (the home-as-project mirror names its own)
    if (scope === 'project' && cwd) {
      try {
        const rc = fs.realpathSync(cwd);
        let dir = path.dirname(path.resolve(dest));
        while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
        const rd = fs.realpathSync(dir);
        if (!(rd === rc || rd.startsWith(rc + path.sep))) {
          report.skipped.push(dest + '：目的地父目錄是連結到專案外，不寫出去，跳過');
          kept.add(dest); return;
        }
      } catch (e) {}
    }
    try { if (fs.lstatSync(dest).isSymbolicLink()) { report.skipped.push(dest + '：目的地本身是連結，不寫出去，跳過'); kept.add(dest); return; } } catch (e) {}
    const fp = crypto.createHash('sha1').update(content).digest('hex');
    // Which provider an output belongs to ('shared' = both read it), so a
    // provider-scoped sync neither sweeps nor forgets the other's outputs.
    planned[dest] = { fp, scope: scope || 'home', from, provider: tag || 'shared', ...(scope === 'project' && cwd ? { cwd } : {}) };
    try {
      let existing = null;
      try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) {
        if (e && e.code !== 'ENOENT') {
          report.skipped.push(dest + '：目的地讀不到，不覆寫，跳過');
          delete planned[dest]; kept.add(dest); return;
        }
      }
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
        if (scope === 'project' && cwd) (ownCwd ? excludeMirror : excludePrivate)(dest);
        return;
      }
      writeAtomic(dest, content);
      report.synced.push(dest);
      // Generated project outputs are git-excluded by default (phase 2):
      // they are copies of the Claude originals, and a sync must not dirty
      // the user's git status or risk committing private-derived content.
      // Hand-written and AI-integrated files never reach here (kept above),
      // so nothing of the user's own is hidden. Force-add to share.
      if (scope === 'project' && cwd) (ownCwd ? excludeMirror : excludePrivate)(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
    }
  };
  const plannedDirs = {};   // project skill folders (whole-dir copies)
  // Gemini hooks merged into a settings.json (personal or project): only our
  // shim entries are replaced; a bad file is left alone and reported.
  // Read and written through readGeminiSettings/writeGeminiSettings, so the
  // #26 red-team fixes hold here too: an unreadable file or dangling link is
  // 'bad', not absent; a symlinked file is written through; a backup that
  // cannot be made stops the write; the file's mode is kept on it and its
  // .bak; a hooks event that is not a list is left as it is.
  const emitGeminiHooks = (dest, hooksObj, scope) => {
    planned[dest] = { fp: sha1(JSON.stringify(hooksObj)), scope, from: 'claude hooks', provider: 'gemini', ...(scope === 'project' ? { cwd } : {}) };
    const base = path.dirname(path.dirname(dest));   // geminiSettings(base) === dest
    const cur = readGeminiSettings(base);
    if (cur.state === 'bad') {
      report.skipped.push(dest + '：Gemini 的 settings.json 讀不懂（JSON 壞了、hooks 不是物件，或檔案在但讀不到），轉過去的 hooks 沒有寫進去，原檔不動');
      delete planned[dest]; kept.add(dest);
      return false;
    }
    const merged = stripGeminiOurs(cur.obj.hooks || {});
    for (const [event, groups] of Object.entries(hooksObj)) {
      // A hooks event whose value is not a list is a shape we do not
      // understand - the user's, kept exactly, and ours for that event
      // are not written (red-team 2026-12-19: concat on a string value
      // wrote "mine[object Object]" over it, on an object it threw and
      // aborted the whole sync after other files were already written).
      if (merged[event] !== undefined && !Array.isArray(merged[event])) {
        report.skipped.push(dest + '：hooks.' + event + ' 不是清單形狀，原值不動，轉過去的 ' + event + ' hooks 沒有寫進去');
        continue;
      }
      merged[event] = (merged[event] || []).concat(groups);
    }
    if (stable(merged) === stable(cur.obj.hooks || {})) { report.unchanged.push(dest); return false; }
    try {
      const next = { ...cur.obj };   // spread, not assign: a __proto__ key in the user's settings survives as a key
      if (Object.keys(merged).length) next.hooks = merged; else delete next.hooks;
      writeGeminiSettings(base, next, cur.state === 'ok');
      report.synced.push(dest);
      return true;
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); return false; }
  };
  const stripGeminiHooksFile = (dest) => {
    const base = path.dirname(path.dirname(dest));
    const cur = readGeminiSettings(base);
    if (cur.state === 'bad') { report.skipped.push(dest + '：Gemini 的 settings.json 讀不懂，轉過去的 hooks 停不掉，原檔不動'); return; }
    if (cur.state !== 'ok' || !cur.obj.hooks) return;
    const stripped = stripGeminiOurs(cur.obj.hooks);
    if (stable(stripped) === stable(cur.obj.hooks)) return;
    try {
      const next = { ...cur.obj };   // spread, not assign: a __proto__ key in the user's settings survives as a key
      if (Object.keys(stripped).length) next.hooks = stripped; else delete next.hooks;
      writeGeminiSettings(base, next, true);
      report.removed.push(dest);
    } catch (e) { report.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  };
  try {
    // agents
    for (const s of claimNames(mdSources(homeDir, 'agents', report), report, 'agent')) {
      let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
      const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report), memoryText: Memory.agentSection(mem, parseFrontmatter(text).fields.name || s.name, '個人', report) });
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'agents', s.outName + '.agent.md'), toCopilotAgent(src, text, report, convOpts), s.file, 'home', 'copilot');
      if (wantCodex) emit(path.join(homeDir, '.codex', 'agents', s.outName + '.toml'), toCodexAgent(src, text, report, convOpts), s.file, 'home', 'codex');
      if (wantGemini) emit(path.join(homeDir, '.gemini', 'agents', s.outName + '.md'), toGeminiAgent(src, text, report, convOpts), s.file, 'home', 'gemini');
    }
    // commands
    const personalSkills = personalSkillNames(homeDir);
    for (const s of claimNames(mdSources(homeDir, 'commands', report), report, 'command')) {
      let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
      const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
      // A command-skill landing on a real skill's folder renames instead of
      // colliding (phase 4); Copilot/Gemini keep the claimed name.
      let skillName = s.outName;
      if (personalSkills.has(skillName.toLowerCase())) {
        for (let i = 2; personalSkills.has(skillName.toLowerCase()); i++) skillName = sanitizeName(s.outName.slice(0, 76) + '-' + i);
        report.degraded.push('command ' + (s.invocation || s.name) + ' → Codex skill：skill 資料夾 ' + s.outName + ' 已被同名 skill 占用，改名叫「' + skillName + '」並存');
        (report.mappings = report.mappings || []).push({ kind: 'command', from: s.invocation || s.name, to: skillName, plugin: s.plugin || '' });
      }
      personalSkills.add(skillName.toLowerCase());
      // A different mark file than the skills sync's, so that sync never
      // removes a command-skill it does not know about (2026-12-11).
      const skillDir = path.join(homeDir, '.agents', 'skills', skillName);
      emit(path.join(skillDir, 'SKILL.md'), toCodexCommandSkill(Object.assign({}, src, { outName: skillName }), text, report, convOpts), s.file);
      { const yaml = commandYaml(parseFrontmatter(text).fields);
        if (yaml) emit(path.join(skillDir, 'agents', 'openai.yaml'), yaml, s.file); }
      if (planned[path.join(skillDir, 'SKILL.md')]) {
        // Written only when it changes: syncing runs before every turn, and a mark
        // rewritten each time is churn the fingerprint rule exists to avoid.
        try {
          const markFile = path.join(skillDir, '.' + MARK + '.json');
          let mark = null; try { mark = parseJson(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
          if (!mark || mark.from !== s.file) if (!fs.existsSync(markFile) || !fs.lstatSync(markFile).isSymbolicLink()) fs.writeFileSync(markFile, JSON.stringify({ from: s.file, at: new Date().toISOString() }) + '\n');
        } catch (e) {}
      }
      if (wantCopilot) emit(path.join(homeDir, '.copilot', 'prompts', s.outName + '.prompt.md'), toCopilotPrompt(src, text, report, convOpts), s.file, 'home', 'copilot');
      if (wantGemini) emit(path.join(homeDir, '.gemini', 'commands', s.outName + '.toml'), toGeminiCommand(src, text, report, convOpts), s.file, 'home', 'gemini');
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
    if (TRANSCRIPT_SOURCE) emit(transcriptFile, '// ' + MARK + ': generated from lib/transcript.js - do not edit\n' + TRANSCRIPT_SOURCE, 'lib/transcript.js');
    else report.degraded.push('transcript 翻譯模組讀不到，讀 transcript 的 hook 會拿到該家原格式');
    // The prompt/agent/http runner and the MCP bridge proxy beside the shim
    // (phase 4), emitted even with hooks off for the same reason.
    if (HANDLERS_SOURCE) emit(handlersFile, '// ' + MARK + ': generated from lib/hookhandlers.js - do not edit\n' + HANDLERS_SOURCE, 'lib/hookhandlers.js');
    else report.degraded.push('prompt/agent/http hook 執行模組讀不到，這類 hook 觸發時不擋、不判斷');
    if (MCP_PROXY_SOURCE) emit(mcpProxyFile, '// ' + MARK + ': generated from lib/mcpproxy.js - do not edit\n' + MCP_PROXY_SOURCE, 'lib/mcpproxy.js');
    else report.degraded.push('MCP proxy 模組讀不到，ws／SSE／headersHelper 的 MCP 連不上');
    emit(lspBridgeFile, PluginParts.LSP_BRIDGE_SOURCE, 'lib/pluginparts.js');
    if (hooksOn) {
      const hooks = convertHooks(homeDir, shimFile, report, provider, { modelMap: o.modelMap, promptHooks: o.promptHooks });
      if (hooks.badSource) {
        // Keep existing destinations planned so the sweep cannot take them.
        for (const dest of [path.join(homeDir, '.codex', 'hooks.json'), path.join(homeDir, '.copilot', 'hooks', MARK + '.json')]) {
          if (prev.outputs && prev.outputs[dest]) planned[dest] = prev.outputs[dest];
          kept.add(dest);
        }
      }
      if (!hooks.badSource && wantCodex && Object.keys(hooks.codex).length) emit(path.join(homeDir, '.codex', 'hooks.json'),
        JSON.stringify({ description: MARK + ': generated from Claude hooks - edit the Claude originals, not this file', hooks: hooks.codex }, null, 2) + '\n', 'claude hooks', 'home', 'codex');
      if (!hooks.badSource && wantCopilot && Object.keys(hooks.copilot).length) emit(path.join(homeDir, '.copilot', 'hooks', MARK + '.json'),
        JSON.stringify({ version: 1, hooks: hooks.copilot }, null, 2) + '\n', 'claude hooks', 'home', 'copilot');
      if (wantGemini && !hooks.badSource) {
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
        const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report), memoryText: Memory.agentSection(mem, parseFrontmatter(text).fields.name || s.name, '專案', report) });
        if (wantCopilot) emit(path.join(cwd, '.github', 'agents', s.outName + '.agent.md'), toCopilotAgent(src, text, report, convOpts), s.file, 'project', 'copilot');
        if (wantCodex) emit(path.join(cwd, '.codex', 'agents', s.outName + '.toml'), toCodexAgent(src, text, report, convOpts), s.file, 'project', 'codex');
        if (wantGemini) emit(path.join(cwd, '.gemini', 'agents', s.outName + '.md'), toGeminiAgent(src, text, report, convOpts), s.file, 'project', 'gemini');
      }
      // what the providers already see at personal level (~/.agents/skills: skills, command-skills, hand-written ones;
      // cwd is never the home folder here - cleared above when it is)
      const personalFolders = (() => { try { return fs.readdirSync(path.join(homeDir, '.agents', 'skills')); } catch (e) { return []; } })();
      const projSkills = claimNames(projectSkillSources(homeDir, cwd), report, '專案 skill', undefined, { outside: personalFolders });
      const projSkillNames = new Set(projSkills.map((x) => x.outName.toLowerCase()));
      for (const s of claimNames(projectMdSources(homeDir, cwd, 'commands', report), report, '專案 command', undefined, { outside: personalFolders })) {
        let text; try { text = fs.readFileSync(s.file, 'utf8'); } catch (e) { report.errors.push(s.file + '：讀不到'); continue; }
        const src = Object.assign({}, s, { root: effectiveRoot(homeDir, s, text, report) });
        if (wantCodex) {
          {
            let skillName = s.outName;
            if (projSkillNames.has(skillName.toLowerCase())) {
              for (let i = 2; projSkillNames.has(skillName.toLowerCase()); i++) skillName = sanitizeName(s.outName.slice(0, 76) + '-' + i);
              report.degraded.push('專案 command ' + (s.invocation || s.name) + ' → Codex skill：專案 skill 已占用 .agents/skills/' + s.outName + '，改名叫「' + skillName + '」並存（Copilot/Gemini 照用原名）');
              (report.mappings = report.mappings || []).push({ kind: '專案 command', from: s.invocation || s.name, to: skillName, plugin: s.plugin || '' });
            }
            projSkillNames.add(skillName.toLowerCase());
            const skillDir = path.join(cwd, '.agents', 'skills', skillName);
            emit(path.join(skillDir, 'SKILL.md'), toCodexCommandSkill(Object.assign({}, src, { outName: skillName }), text, report, convOpts), s.file, 'project', 'codex');
            { const yaml = commandYaml(parseFrontmatter(text).fields);
              if (yaml) emit(path.join(skillDir, 'agents', 'openai.yaml'), yaml, s.file, 'project', 'codex'); }
            if (planned[path.join(skillDir, 'SKILL.md')]) {
              try {
                const markFile = path.join(skillDir, SKILL_MARK);
                let mark = null; try { mark = parseJson(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
                if (!mark || mark.from !== s.file) if (!fs.existsSync(markFile) || !fs.lstatSync(markFile).isSymbolicLink()) fs.writeFileSync(markFile, JSON.stringify({ from: s.file, at: new Date().toISOString() }) + '\n');
              } catch (e) {}
            }
          }
        }
        if (wantCopilot) emit(path.join(cwd, '.github', 'prompts', s.outName + '.prompt.md'), toCopilotPrompt(src, text, report, convOpts), s.file, 'project', 'copilot');
        if (wantGemini) emit(path.join(cwd, '.gemini', 'commands', s.outName + '.toml'), toGeminiCommand(src, text, report, convOpts), s.file, 'project', 'gemini');
      }
      // project skills to all three (Copilot also reads .claude/skills
      // natively, but the explicit copy is the one the board can keep in
      // sync and sweep; a hand-written folder at the destination is kept)
      const skillDests = [
        ...(wantCodex ? [['codex', path.join(cwd, '.agents', 'skills')]] : []),
        ...(wantCopilot ? [['copilot', path.join(cwd, '.github', 'skills')]] : []),
        ...(wantGemini ? [['gemini', path.join(cwd, '.gemini', 'skills')]] : []),
      ];
      for (const sk of projSkills) {
        const { fields } = parseFrontmatter((() => { try { return fs.readFileSync(path.join(sk.dir, 'SKILL.md'), 'utf8'); } catch (e) { return ''; } })());
        const noAuto = fields['disable-model-invocation'] !== undefined && String(fields['disable-model-invocation']) !== 'false';
        if (noAuto) {
          if (wantCodex) (report.proxy = report.proxy || []).push('專案 skill ' + sk.outName + '：disable-model-invocation 在 Codex 寫成 agents/openai.yaml 的 allow_implicit_invocation: false，不會自動觸發');
          if (wantCopilot || wantGemini) report.degraded.push('專案 skill ' + sk.outName + '：disable-model-invocation 在 Copilot／Gemini 沒有對應（物理限制），對面可能自動觸發');
        }
        if (fields['allowed-tools'] !== undefined) report.degraded.push('專案 skill ' + sk.outName + '：allowed-tools 限制不帶過去，工具範圍變寬');
        for (const [tag, base] of skillDests) {
          const dst = path.join(base, sk.outName);
          if (parentEscapes(cwd, dst)) { report.skipped.push(dst + '：目的地父目錄是連結到專案外，不寫出去，跳過'); kept.add(dst); continue; }
          plannedDirs[dst] = { provider: tag, cwd, from: sk.dir };
          try {
            const markFile = path.join(dst, SKILL_MARK);
            let mark = null; try { mark = parseJson(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
            if (fs.existsSync(dst) && !mark) { report.skipped.push(dst + '：已存在且不是同步產物（手寫 skill 不覆寫），跳過'); delete plannedDirs[dst]; kept.add(dst); continue; }
            if (mark && mark.from !== sk.dir) { report.skipped.push(dst + '：是另一份 skill 的同步產物（' + mark.from + '），不覆寫，跳過'); delete plannedDirs[dst]; kept.add(dst); continue; }
            const fp = skillDirFingerprint(sk.dir, sk.plugin ? snapshotPlugin(homeDir, sk.plugin, sk.root, report) : sk.root)
              + ':' + sk.outName + ':' + tag;   // a rename or the Codex yaml must recopy
            if (mark && mark.fingerprint === fp) { report.unchanged.push(dst); excludePrivate(dst); continue; }
            const tmpDir = dst + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
            fs.rmSync(tmpDir, { recursive: true, force: true });
            copySkillDir(sk.dir, tmpDir, sk.plugin ? snapshotPlugin(homeDir, sk.plugin, sk.root, report) : sk.root,
              { rename: sk.outName, codexYaml: tag === 'codex' && noAuto, report });
            fs.writeFileSync(path.join(tmpDir, SKILL_MARK), JSON.stringify({ from: sk.dir, fingerprint: fp, at: new Date().toISOString() }) + '\n');
            if (mark) fs.rmSync(dst, { recursive: true, force: true });
            fs.mkdirSync(base, { recursive: true });
            fs.renameSync(tmpDir, dst);
            report.synced.push(dst);
            excludePrivate(dst);
          } catch (e) {
            try { fs.rmSync(dst + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8), { recursive: true, force: true }); } catch (x) {}
            report.errors.push(dst + '：' + String((e && e.message) || e).slice(0, 120));
          }
        }
      }
      // project hooks (settings.json + settings.local.json + project
      // plugins). Local hooks are private: a destination carrying them is
      // git-excluded, never committable.
      let localHooks = false;
      try {
        const j = parseJson(fs.readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf8'));
        localHooks = !!(j && j.hooks && Object.keys(j.hooks).length);
      } catch (e) {}
      if (hooksOn) {
        const hooks = convertHooks(homeDir, shimFile, report, provider, { cwd, scope: 'project', modelMap: o.modelMap, promptHooks: o.promptHooks });
        // A tracked hooks file can be committed: settings.local.json hooks
        // (private commands, maybe secrets) stay out of it, exactly like
        // local MCP/settings. Untracked dests are git-excluded instead.
        let hooksNoLocal = null;
        const hooksFor = (dest) => {
          if (!localHooks || !gitTracked(gi, dest)) return hooks;
          if (!hooksNoLocal) {
            hooksNoLocal = convertHooks(homeDir, shimFile, { skipped: [], degraded: [], proxy: [] }, provider,
              { cwd, scope: 'project', modelMap: o.modelMap, promptHooks: o.promptHooks, excludeLocal: true });
            report.degraded.push(dest + ' 已被 git 追蹤，settings.local.json 的 hooks 不寫進去（會被 commit）；專案 settings 的 hooks 照轉');
          }
          return hooksNoLocal;
        };
        if (hooks.badSource) {
          for (const dest of [path.join(cwd, '.codex', 'hooks.json'), path.join(cwd, '.github', 'hooks', MARK + '.json'),
            path.join(cwd, '.gemini', 'settings.json')]) {
            if (prev.outputs && prev.outputs[dest]) planned[dest] = prev.outputs[dest];
            kept.add(dest);
          }
        }
        if (wantCodex && !hooks.badSource) {
          const dest = path.join(cwd, '.codex', 'hooks.json');
          if (Object.keys(hooksFor(dest).codex).length) {
            emit(dest, JSON.stringify({ description: MARK + ': generated from project Claude hooks - edit the Claude originals, not this file', hooks: hooksFor(dest).codex }, null, 2) + '\n', 'project claude hooks', 'project', 'codex');
            if (localHooks && planned[dest]) excludePrivate(dest);
          }
        }
        if (wantCopilot && !hooks.badSource) {
          const dest = path.join(cwd, '.github', 'hooks', MARK + '.json');
          if (Object.keys(hooksFor(dest).copilot).length) {
            emit(dest, JSON.stringify({ version: 1, hooks: hooksFor(dest).copilot }, null, 2) + '\n', 'project claude hooks', 'project', 'copilot');
            if (localHooks && planned[dest]) excludePrivate(dest);
          }
        }
        if (wantGemini) {
          const dest = path.join(cwd, '.gemini', 'settings.json');
          emitGeminiHooks(dest, hooksFor(dest).gemini, 'project');
          if (localHooks && planned[dest] && !kept.has(dest)) excludePrivate(dest);
        }
      } else if (wantGemini) {
        stripGeminiHooksFile(path.join(cwd, '.gemini', 'settings.json'));
      }
    }
    // Native non-Claude assets (source registry + direction): hand-written
    // Codex/Copilot/Gemini skills/agents/commands convert to the other
    // homes; products never convert back to their origin.
    const nativeTargets = [...(wantCodex ? ['codex'] : []), ...(wantCopilot ? ['copilot'] : []),
      ...(wantGemini ? ['gemini'] : []), ...(wantClaude ? ['claude'] : [])];
    const sourceRegistry = syncNativeAssets(homeDir, cwd, nativeTargets,
      { emit, planned, kept, report, prevSources: prev.sources || {}, convOpts, excludePrivate });
    // MCP servers (2026-12-18): after hooks, so Gemini's settings.json is
    // re-read with the hook entries already in it and neither write clobbers
    // the other. Independent of the hooks switch: MCP is not a hook.
    const sharedBefore = new Set(cwd ? [path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', 'settings.json'), path.join(cwd, '.gemini', '.env')].filter((f) => fs.existsSync(f)) : []);
    const mcpOwnership = syncMcp(homeDir, cwd, { codex: wantCodex, copilot: wantCopilot, gemini: wantGemini }, report, prev.mcp || {}, planned, prev.settings || {});
    // Settings mapping (phase 2): after MCP, so Codex's config.toml is
    // re-read with the MCP tables in it and neither write clobbers the other.
    const settingsOwnership = syncSettings(homeDir, cwd, { codex: wantCodex, copilot: wantCopilot, gemini: wantGemini },
      report, prev.settings || {}, planned, excludePrivate, hooksOn, o.modelMap, gi);
    const partsOwnership = syncParts(homeDir, cwd, { codex: wantCodex, copilot: wantCopilot, gemini: wantGemini },
      report, prev.parts || {}, planned, emit, excludePrivate, kept);
    // Skill-list budget last: workflows became skills in syncParts, commands
    // and native skills earlier - the estimate reads the destinations as
    // this sync left them. Only a Codex sync touches Codex's config; other
    // providers' syncs keep the ownership record as it was.
    const skillBudgetOwnership = wantCodex
      ? syncCodexSkillBudget(homeDir, cwd, report, prev.skillBudget || {}, planned)
      : (prev.skillBudget || {});
    // Handler/MCP proxy specs whose hook/server vanished go now (they can
    // hold secrets); only this sync's providers and scopes are swept, so
    // another provider's or another folder's specs stay.
    {
      const providers = [...(wantCodex ? ['codex'] : []), ...(wantCopilot ? ['copilot'] : []), ...(wantGemini ? ['gemini'] : [])];
      const scopes = ['personal', ...(cwd ? ['project:' + cwdKey(cwd)] : [])];
      sweepHandlerSpecs(homeDir, new Set([...(hooksOn ? (report._handlerSpecs || []) : []), ...referencedSpecs(homeDir, 'handlers')]), providers, scopes);
      sweepMcpSpecs(homeDir, new Set([...(report._mcpSpecs || []), ...referencedSpecs(homeDir, 'mcp-proxy-specs')]), providers, scopes);
    }
    if (cwd) for (const f of [path.join(cwd, '.codex', 'config.toml'), path.join(cwd, '.gemini', 'settings.json'), path.join(cwd, '.gemini', '.env')]) {
      if (!sharedBefore.has(f) && fs.existsSync(f)) excludePrivate(f);
    }
    // Board-created .bak files in the project must not pollute git status
    // or risk being committed with secrets inside (#32).
    if (cwd && gi) {
      for (const dest of report.synced) {
        const bak = dest + '.bak';
        if (path.resolve(dest).startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(bak)) excludePrivate(bak);
      }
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
      let text = ''; try { text = fs.readFileSync(personal, 'utf8'); } catch (e) {}
      // Personal rules ride in the personal mirror (2026-12-19) even when
      // there is no personal CLAUDE.md - rules are memory too.
      const body = (text ? expandImports(text, personal, homeDir, cwd, report) : '')
        + styleSection(homeDir, cwd, 'personal', report)
        + Memory.rulesSection(mem.personalRules, report, '個人 rules');
      // Harvested memory rides to every home except its origin.
      const harvestedFor = (target) => (mem.harvestedRules || [])
        .filter((h) => h.provider !== target)
        .map((h) => { try { return '\n\n' + fs.readFileSync(h.file, 'utf8').trim() + '\n'; } catch (e) { return ''; } })
        .join('');
      if ((body + harvestedFor('codex')).trim() && wantCodex) emit(path.join(homeDir, '.codex', 'AGENTS.md'), toAgentsMd(personal, body + harvestedFor('codex')), personal, 'home', 'codex');
      if ((body + harvestedFor('copilot')).trim() && wantCopilot) emit(path.join(homeDir, '.copilot', 'copilot-instructions.md'), toAgentsMd(personal, body + harvestedFor('copilot')), personal, 'home', 'copilot');
      if (wantGemini) {
        // Gemini writes its own saved facts into this same file (Added
        // Memories): the mirror rewrite must carry that section over, or
        // syncing would erase what Gemini learned (#35: also when the
        // Claude body became empty - then the file is kept for that
        // section alone, and the orphan sweep must not take it).
        let keptMem = '';
        try { const gemText = fs.readFileSync(path.join(homeDir, '.gemini', 'GEMINI.md'), 'utf8');
          keptMem = Memory.extractSection(gemText, 'Gemini Added Memories', gemText.includes(MARK + ':')); } catch (e) {}
        const gemBody = body + harvestedFor('gemini');
        if (gemBody.trim() || keptMem) {
          emit(path.join(homeDir, '.gemini', 'GEMINI.md'),
            toAgentsMd(personal, gemBody + (keptMem && !gemBody.includes(keptMem) ? '\n\n## Gemini Added Memories\n\n' + keptMem + '\n' : '')),
            personal, 'home', 'gemini');
        }
      }
    } catch (e) {}
    if (mirrorCwd) {
      // The mirror's own folder: the project, or the home folder when it is
      // the project (only this block runs there - see mirrorCwd above).
      const cwd = mirrorCwd, gi = mirrorGi, excludePrivate = excludeMirror;
      const emitHere = (dest, content, from, scope, tag) => emit(dest, content, from, scope, tag, homeCwd ? cwd : undefined);
      // (named apart from the outer mirrors - file names only - which the retained rule below reads)
      const mirrorPairs = [...(wantCodex || wantCopilot ? [['AGENTS.md', 'shared']] : []), ...(wantGemini ? [['GEMINI.md', 'gemini']] : [])];
      // The home folder as the project (review 2026-12-20): ~/.claude/CLAUDE.md
      // is the personal file, already mirrored to each provider's personal
      // place above. Mirroring it again to ~/AGENTS.md / ~/GEMINI.md put a
      // generated file in the home folder itself (tracked, for a dotfiles
      // repo) and made the provider read the same instructions twice. A
      // CLAUDE.md in the home folder itself is a different file and still
      // mirrors, as in any project; a stale mirror an older sync left at
      // home is removed below by the same recorded-and-marked rule.
      const atHome = sameFolder(cwd, homeDir);
      let srcFile = '', srcText = '';
      for (const cand of atHome ? [path.join(cwd, 'CLAUDE.md')] : [path.join(cwd, 'CLAUDE.md'), path.join(cwd, '.claude', 'CLAUDE.md')]) {
        try { srcText = fs.readFileSync(cand, 'utf8'); srcFile = cand; break; } catch (e) {}
      }
      const localFile = path.join(cwd, 'CLAUDE.local.md');
      let localText = '';
      try { localText = fs.readFileSync(localFile, 'utf8'); } catch (e) {}
      // at home the "project" settings are the personal ones: their output style already rides the personal mirror
      const style = atHome ? '' : styleSection(homeDir, cwd, 'project', report);
      const projRules = Memory.rulesSection(mem.projectRules, report, '專案 rules');
      if (projRules && wantCopilot) report.degraded.push('專案 rules：Copilot 本來就自己讀 .claude/rules，鏡像裡又有一份，內容會重複載入（AGENTS.md 是 Codex／Copilot 共用檔，分不開）');
      const autoMem = Memory.autoSection(mem, report);
      if (srcFile || localText || projRules || autoMem) {
        const base = srcFile ? expandImports(srcText, srcFile, homeDir, cwd, report) : '';
        // Private content: CLAUDE.local.md and auto memory (machine-local
        // personal notes) - same rule, never into a committable mirror.
        const localSection = (localText
          ? '\n\n## 只有你（CLAUDE.local.md，來源 ' + localFile + '；不進 git）\n\n'
            + expandImports(localText, localFile, homeDir, cwd, report).trim() + '\n'
          : '') + autoMem;
        for (const [name, tag] of mirrorPairs) {
          const dest = path.join(cwd, name);
          let content = base + style + projRules;
          if (localSection) {
            // A hand-written mirror is never git-excluded by us and never
            // receives private content (#32): it takes the injection path,
            // exactly like a tracked mirror.
            let handDest = false;
            try {
              const existing = fs.readFileSync(dest, 'utf8');
              handDest = !ours(dest, existing) && !holdsHand(merges[dest]);
            } catch (e) {}
            if (!handDest && excludePrivate(dest)) {
              content += localSection;
              // The mirror carries it now: a stale board-injection copy from
              // when the mirror was tracked would inject an old version.
              for (const prov of (name === 'GEMINI.md' ? ['gemini'] : ['codex', 'copilot'])) {
                try { fs.rmSync(localInjectionFile(homeDir, cwd, prov), { force: true }); } catch (e) {}
              }
              if (gi) report.degraded.push('CLAUDE.local.md／auto memory 已併進 ' + dest + ' 並寫入 .git/info/exclude（不會被 commit；.gitignore 沒有被改）');
            } else {
              // Tracked mirror: private content stays out of it entirely.
              const providers = name === 'GEMINI.md' ? ['gemini'] : ['codex', 'copilot'].filter((x) => x === 'codex' ? wantCodex : wantCopilot);
              for (const prov of providers) {
                const inj = localInjectionFile(homeDir, cwd, prov);
                try {
                  fs.mkdirSync(path.dirname(inj), { recursive: true });
                  const tmp = inj + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
                  fs.writeFileSync(tmp, localSection, { mode: 0o600 });
                  fs.renameSync(tmp, inj);
                  try { fs.chmodSync(inj, 0o600); } catch (e) {}
                } catch (e) { report.errors.push(inj + '：' + String((e && e.message) || e).slice(0, 120)); }
              }
              report.degraded.push(dest + ' 已被 git 追蹤，CLAUDE.local.md／auto memory 的內容不寫進去（會被 commit）；看板開對話送出第一則訊息時注入');
            }
          }
          if (!localSection) {
            for (const prov of ['codex', 'copilot', 'gemini']) {
              try { fs.rmSync(localInjectionFile(homeDir, cwd, prov), { force: true }); } catch (e) {}
            }
          }
          emitHere(dest, toAgentsMd(srcFile || localFile, content), srcFile || (localText ? localFile : (mem.autoDir || path.join(cwd, '.claude', 'rules'))), 'project', tag);
        }
      } else {
        // Source gone: this folder's marked mirror is stale instructions.
        // Only the recorded mirror for THIS folder, still marked, never a
        // merged or hand-written file. Another folder's is not ours to delete.
        for (const [name] of mirrorPairs) {
          const dest = path.join(cwd, name);
          if ((prev.outputs || {})[dest] && !holdsHand(merges[dest])) {
            try {
              const existing = fs.readFileSync(dest, 'utf8');
              // A mirror the user committed is theirs now (same rule as
              // the orphan sweep): source vanishing must not delete a
              // tracked file out of the repo.
              if (gitTracked(gi, dest)) kept.add(dest);
              else if (ours(dest, existing)) { fs.rmSync(dest, { force: true }); report.removed.push(dest); }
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
      // Not from the home folder: its subfolders are projects of their own, each mirrored when worked in.
      let subs = []; try { if (!atHome) subs = fs.readdirSync(cwd).sort(); } catch (e) {}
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
      if (provider === 'claude' && tag !== 'claude') { retained[dest] = info; continue; }
      // Only a mirror THIS sync writes may drop its entry here (red-team
      // 2026-12-19): a Gemini sync in a folder dropped the shared AGENTS.md
      // entry, and when the project's CLAUDE.md later vanished the stale
      // AGENTS.md was no longer recognised as ours and never removed.
      const mineProject = info && info.scope === 'project' && cwd
        && (info.cwd ? samePath(info.cwd, cwd)
          : mirrors.some((n) => path.resolve(dest) === path.resolve(path.join(cwd, n))));
      if (info && info.scope === 'project' && !mineProject) retained[dest] = info;
      else if (kept.has(dest)) retained[dest] = info;
      else if (holdsHand(merges[dest])) retained[dest] = info;
    }
    for (const [dest, info] of Object.entries(prev.outputs || {})) {
      if (planned[dest] || kept.has(dest)) continue;
      // Project outputs of THIS folder are swept when their source vanishes;
      // another folder's never are.
      if (info && info.scope === 'project' && !(cwd && info.cwd && samePath(info.cwd, cwd))) continue;
      if (provider && tagOf(dest, info) !== provider && tagOf(dest, info) !== 'shared') continue;   // the other provider's: not this sync's to sweep
      if (provider === 'gemini' && tagOf(dest, info) === 'shared') continue;
      if (provider === 'claude' && tagOf(dest, info) !== 'claude') continue;
      // Shared config files are never swept whole (#32 .env): only the
      // board's own entries come out, by their own sync.
      if (['.env', 'config.toml', 'settings.json', 'lsp.json', 'lsp-config.json', 'mcp-config.json']
        .includes(path.basename(dest))) { retained[dest] = info; continue; }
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
      if (prev.parts && prev.parts[dest]) continue;   // shared LSP/theme config: only board entries removed, by syncParts
      if (cwd && path.resolve(dest) === path.resolve(path.join(cwd, '.gemini', 'settings.json'))) continue;
      if (cwd && path.resolve(dest) === path.resolve(path.join(cwd, '.codex', 'config.toml'))) continue;
      const resolved = path.resolve(dest);
      const insideOf = (dir) => process.platform === 'win32'
        ? resolved.toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep)
        : resolved.startsWith(path.resolve(dir) + path.sep);
      const inside = insideOf(homeResolved) || (info && info.scope === 'project' && cwd && insideOf(cwd));
      if (!inside) continue;
      // A generated file the user committed is theirs now: never sweep a
      // git-tracked dest, even when its source vanished (red team round 5).
      if (cwd && gitTracked(gitInfo(cwd), dest)) { retained[dest] = info; continue; }
      if (cwd && info && info.scope === 'project' && parentEscapes(cwd, dest)) { retained[dest] = info; continue; }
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
      const mine = cwd && info.cwd && samePath(info.cwd, cwd)
        && (!provider || info.provider === provider);
      if (!mine || kept.has(dst)) { retainedDirs[dst] = info; continue; }
      try {
        const mark = parseJson(fs.readFileSync(path.join(dst, SKILL_MARK), 'utf8'));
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
      verify: Object.assign({}, prev.verify || {}, readManifest(homeDir).verify || {}),   // smoke results survive syncs, incl. one recorded mid-sync (#30)
      // MCP ownership (which entries in shared config files are the board's,
      // by content hash) and the last run's converted/native list, so the
      // report is one place for all three providers (2026-12-18).
      mcp: mcpOwnership, mcpReport: report.mcp,
      settings: settingsOwnership, parts: partsOwnership, skillBudget: skillBudgetOwnership, memoryHarvest: memHarvest, sources: sourceRegistry, dirs: Object.assign({}, retainedDirs, plannedDirs),
      // Plugin scripts snapshots (phase 3): which copy each plugin root
      // resolved to. Previous records ride along while their folder is
      // still there (another provider's sync must not forget them).
      snapshots: Object.assign({},
        Object.fromEntries(Object.entries(prev.snapshots || {}).filter(([, v]) => v && v.dir && fs.existsSync(v.dir))),
        Object.fromEntries((report.snapshots || []).map((x) => [x.root, x]))),
      skipped: report.skipped, degraded: report.degraded, proxy: report.proxy || [], errors: report.errors, mappings: report.mappings || [],
    }, null, 2) + '\n');
  } catch (e) {
    report.errors.push('portability：' + String((e && e.message) || e).slice(0, 160));
  }
  delete report._snapshotMemo;
  delete report._handlerSpecs;
  delete report._mcpSpecs;
  delete report._mcpSecrets;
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
          const next = { ...cur.obj };   // spread, not assign: a __proto__ key in the user's settings survives as a key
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
    let obj = null; try { obj = parseJson(existing); } catch (e) {}
    if (!obj || !obj.hooks) { if (!obj) out.kept.push(dest); continue; }
    const stripped = stripGeminiOurs(obj.hooks);
    if (stable(stripped) === stable(obj.hooks)) continue;
    try {
      const next = Object.assign({}, obj);
      if (Object.keys(stripped).length) next.hooks = stripped; else delete next.hooks;
      if (!fs.existsSync(dest + '.bak')) { try { fs.copyFileSync(dest, dest + '.bak', fs.constants.COPYFILE_EXCL); } catch (e) {} }
      const tmp = dest + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
      try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n'); fs.renameSync(tmp, dest); }
      catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (x) {} throw e; }
      out.removed.push(dest);
    } catch (e) { out.errors.push(dest + '：' + String((e && e.message) || e).slice(0, 120)); }
  }
  // Handler specs can hold http headers: hooks off removes them all, so a
  // secret does not outlive the hooks that used it (phase 4).
  sweepHandlerSpecs(homeDir, referencedSpecs(homeDir, 'handlers'), null, null);
  if (dirty) {
    const { manifestFile } = statePaths(homeDir);
    try {
      const tmp = manifestFile + '.' + MARK + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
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
  const a = o.provider === 'claude' ? {} : half(() => (o.skills || require('./codex').syncSkills)(homeDir));
  const b = half(() => syncPortability(homeDir, cwd || '', { provider: o.provider, hooks: o.hooks, modelMap: o.modelMap, promptHooks: o.promptHooks }));
  const cat = (k) => (a[k] || []).concat(b[k] || []);
  return { synced: cat('synced'), unchanged: cat('unchanged'), removed: cat('removed'),
    skipped: cat('skipped'), degraded: cat('degraded'), proxy: cat('proxy'), errors: cat('errors'),
    conflicts: cat('conflicts'), mappings: cat('mappings'),
    snapshots: [...new Map(cat('snapshots').map((x) => [x.dir, x])).values()],
    provider: b.provider || o.provider || '', hooksOff: !!b.hooksOff,
    mcp: b.mcp || { converted: [], native: [] } };
}

module.exports = {
  syncPortability, syncAll, removeGeneratedHooks, integrateConflicts, mergePrompt, extractMerged, validateMerged, statePaths, sameFolder,
  parseFrontmatter, toCopilotAgent, toCodexAgent, toGeminiAgent,
  toCodexCommandSkill, toCopilotPrompt, toGeminiCommand, toAgentsMd, convertHooks, shimCommand, HOOK_EVENTS, SHIM_SOURCE, MARK, convertMcp, syncMcp, removeMcpSeed,
  hookSources, TOOL_MAP, CLAUDE_TOOLS, normalizeToolName, parseToolList, toolSpecMatches, toolSpecMatchesWide, samePath, normPathKey, tomlString, bashCommands, segmentMatchesScope, agentRestrictions, resolveRoot, shellResolve,
  expandImports, envFor, geminiEnvKey, argsHoldSecret, localInjection, mapModel, MODEL_MAP, MODEL_TIERS, modelTier, modelNote, claimNames, sanitizeName, mdSources,
  projectPluginRoots, projectMdSources, projectSkillSources, personalSkillNames, scanSkills,
  settingsSources, permissionGuard, gitInfo, gitExclude, gitTracked, styleSection, codexSkillBudget, CODEX_SKILL_BUDGET_MAX,
  Memory, PluginParts, sourceOfPath, boardProductOrigin, listNativeSkills, listNativeAgents, listNativeCommands, PROVIDER_WORD, partsCollect, partsRoots, binPathFor, monitorSpecs, snapshotPlugin, snapshotInfo, pluginSnapshotInfo, effectiveRoot, readsTranscript, SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_FILES,
};
