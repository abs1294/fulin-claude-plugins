'use strict';
// Codex as a second provider (2026-12-11, stage 1 of the cross-provider plan).
//
// Why a separate adapter instead of bending the Claude path: Codex has no
// long-lived stream-json process. One turn is one `codex exec --json` run
// (JSONL events on stdout, prompt on stdin via "-"), and the next turn is
// `codex exec resume <thread_id>`. Approvals are not per-tool cards either:
// the sandbox mode chosen at spawn is the whole permission story, so the
// board maps its permission mode onto a sandbox (sandboxFor): bypass
// (全部不問) is danger-full-access, the same whole-machine access Claude
// gets under bypass - the board does not quietly downgrade it (2026-12-18,
// user: 為什麼給唯讀/受限權限，這樣人家要做甚麼事).
//
// Flags verified 2026-12-11 against a real CLI on this machine (codex-cli
// 0.164.0-alpha.9, `codex exec --help` / `codex exec resume --help`, help only,
// no model run) and OpenAI's cookbook (developers.openai.com/cookbook):
// exec --json, -s/--sandbox, --skip-git-repo-check, -m, -c key=value all sit
// on exec, before the resume subcommand (resume itself takes --json,
// --skip-git-repo-check, -m, -c but no -s). --ask-for-approval is a top-level
// flag only: `codex exec --ask-for-approval never` is an error ("unexpected
// argument", measured). An approval policy was sent as -c approval_policy=
// until 2026-12-11, when a Windows run of the user's 0.153.4 showed exec does
// not honour it (it ran as never whatever was sent): a headless exec run has
// no approvals to give, so the sandbox is the only boundary there is - see
// sandboxFor below for what that does and does not promise. Events
// (thread.started/thread_id,
// turn.completed usage, turn.failed/error) come from independent write-ups of
// real --json output; turn.completed usage is the THREAD's running total, not
// the turn's (a resumed run re-reports every earlier turn - see lib/chat.js,
// which replaces rather than adds). Item field spellings inside item.* are
// handled defensively: unknown items still show as a tool line, not vanish.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const PluginFit = require('./pluginfit');   // the one PATH search (pathDirs/findOnPath), shared (2026-12-11)

const BIN = process.env.SESSION_BOARD_CODEX || 'codex';
// No full stop at the end (2026-12-11): the page joins its next sentence onto this hint, and a
// hint ending in 。 made 。。 - whoever shows it alone adds nothing and loses nothing.
const INSTALL_HINT = '這台電腦還沒裝 Codex CLI。安裝：npm install -g @openai/codex，裝好後在終端機打 codex 登入，再回來看板';

// Where a provider CLI's executable is, or '' when it is not installed, so a
// missing install is known before a conversation is opened, not after the
// first message fails. The search itself is lib/pluginfit.js's (2026-12-11:
// this file's own copy missed quoted PATH entries, PATHEXT, the executable
// check, APPDATA/npm and homebrew folders, and had no cache - the server kept
// a second cached wrapper around it). A bin given as a path is checked as it
// stands. On Windows the npm install is a .cmd; spawnPlan() says how to run it.
// Shared with Copilot (lib/copilot.js).
function findBin(bin, env = process.env, platform = process.platform, home = os.homedir()) {
  if (String(bin).includes('/') || String(bin).includes('\\')) {
    try { if (platform !== 'win32') fs.accessSync(bin, fs.constants.X_OK); else if (!fs.statSync(bin).isFile()) return ''; return bin; } catch (e) { return ''; }
  }
  return PluginFit.findOnPath(bin, env, home, platform);
}
function findCodex(env = process.env, platform = process.platform, home = os.homedir()) { return findBin(BIN, env, platform, home); }
// How to start the CLI (2026-12-11). A .cmd/.bat can only be started through
// cmd.exe, and spawn's shell:true joins the command and arguments with spaces
// unquoted - a bin under "C:\Program Files\..." or a user folder with a space
// in it never started. So cmd.exe is spawned directly, no shell, with one
// verbatim command line in which the bin and every argument that needs it are
// quoted (the /s /c outer quotes are cmd's own rule for a quoted command).
// The prompt still travels on stdin, never argv: it is user text, and no
// quoting of ours should have to hold it. -> {file, args, opts}
function quoteArg(a) {
  const s = String(a);
  // % and ^ are not safe bare (2026-12-11, as lib/keep.js batchLine treats them): cmd expands
  // %VAR% even inside quotes, so a % is doubled, and ^ escapes the next character when unquoted -
  // inside the quotes below it is literal, as are & | < > ( ). The args themselves are checked
  // values (thread id, model); the bin path is the one that can really carry a % or a ^.
  if (/^[A-Za-z0-9_@+=:,.\/\\-]+$/.test(s)) return s;
  return '"' + s.replace(/%/g, '%%').replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
function spawnPlan(bin, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(String(bin || ''))) {
    const line = '"' + [quoteArg(bin)].concat((args || []).map(quoteArg)).join(' ') + '"';
    return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', line], opts: { windowsVerbatimArguments: true } };
  }
  return { file: bin, args: args || [], opts: {} };
}

// Board permission mode -> Codex sandbox. plan is read-only; bypassPermissions
// (全部不問) is danger-full-access - the same whole-machine, network-included
// access Claude gets under bypass, because downgrading it to workspace-write
// silently broke real work (2026-12-18: screenshots outside the folder,
// network, other folders all refused). The user chose bypass; the board
// honours that choice instead of second-guessing it. Other modes are
// workspace-write: edits and commands inside the folder without asking
// (exec has no approvals to give), outside it stopped by the sandbox.
function sandboxFor(mode) {
  if (mode === 'bypassPermissions') return 'danger-full-access';
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'auto') return 'workspace-write';
  // plan, dontAsk (deny what was not pre-approved - workspace-write would
  // silently widen it to editing and running commands, red-team 2026-12-19),
  // and any mode the board does not know: read-only, never widened by default.
  return 'read-only';
}
// A thread id is argv (resume <id>): only the characters Codex ids use, the
// same check Copilot's session id gets, so a stored or reported id can never
// become an option or a second word (2026-12-11).
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

// One turn's argv. -s and the other exec flags come before the resume
// subcommand (resume itself does not take -s); the prompt is "-" (stdin).
// No approval policy is sent: exec does not honour one (header, 2026-12-11).
function argsFor(o = {}) {
  // o.sandbox is only ever one of the three real values: anything else falls
  // back to the mode's sandbox, so no caller can widen a turn by passing one.
  const sandbox = ['read-only', 'workspace-write', 'danger-full-access'].includes(o.sandbox) ? o.sandbox : sandboxFor(o.mode);
  const args = ['exec', '--json', '-s', sandbox, '--skip-git-repo-check'];
  if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) args.push('-m', o.model);
  if (o.effort && ['low', 'medium', 'high', 'xhigh'].includes(o.effort)) args.push('-c', 'model_reasoning_effort=' + o.effort);
  if (o.threadId && THREAD_ID.test(String(o.threadId))) args.push('resume', String(o.threadId));
  // Native image input (2026-12-18): --image=<file> attaches the picture to
  // the prompt itself, so the model sees it - the board never tells it to go
  // read a path. Equals form: bare -i takes several values and would swallow
  // what follows (measured on 0.164 alpha: -i before resume eats the word
  // resume). After the resume id, where exec resume's own --image sits
  // (its help: "attach to the prompt sent after resuming"); an exec-level
  // --image before resume is not documented to carry into the resumed turn.
  // Codex splits an --image value on commas, so a path with a comma in it
  // must never reach here - lib/chat.js stages such pictures elsewhere.
  for (const f of Array.isArray(o.images) ? o.images : []) if (typeof f === 'string' && f && !f.includes(',')) args.push('--image=' + f);
  args.push('-');
  return args;
}

// Is this error the quota running out, as opposed to an ordinary failure or a
// transient rate limit (2026-12-11: Codex had no such detection, so its relay
// reminder never fired)? Narrow on purpose: a usage/quota/credits exhaustion
// wording, or the API's insufficient_quota. A bare "rate limit" / 429 is a
// short throttle on the API-key side and must not cry relay - the same line
// lib/copilot.js now draws.
const QUOTA_RE = /usage limit (?:reached|exceeded|hit)|hit your usage limit|quota (?:exceeded|exhausted|reached)|insufficient[_ ]quota|credits (?:exhausted|insufficient)|out of credits|billing (?:limit|quota)|額度(?:用完|不足|已滿)|用量(?:上限|用完)/i;
const isQuotaError = (text) => QUOTA_RE.test(String(text || ''));

// Some Codex "error" items are warnings, not failures (real run 2026-12-18:
// "clamping SessionEnd hook timeout to 3s in ...\hooks.json" and "Skill
// descriptions were shortened to fit the skills context budget..." were drawn
// as red 出錯了 cards, again every turn). They become notices: said once per
// conversation (lib/chat.js dedupes), in plain words, never quota, never red.
// Only the two known degradations are notices. A generic "Warning: ..." or
// "clamping ..." stays an error (red-team 2026-12-19): auth failures, rate
// limits and sandbox clamps arrive in that shape too, and reclassifying them
// hid real failures behind a once-per-conversation yellow card.
const WARNING_RE = /^clamping SessionEnd hook timeout\b|^skill descriptions were shortened\b/i;
function warningText(text) {
  const t = String(text || '');
  if (/^clamping SessionEnd hook timeout/i.test(t)) return 'Codex 提醒：SessionEnd hook 的 timeout 上限是 3 秒，超過的已自動夾到 3 秒，不影響對話。';
  if (/Skill descriptions were shortened/i.test(t)) return 'Codex 提醒：skill 太多，描述被縮短以符合它的 context 預算；每個 skill 還是看得到，只是說明變短。停用用不到的 skill 或 plugin 可以騰出空間。';
  return 'Codex 提醒：' + t;
}
const isWarning = (text) => WARNING_RE.test(String(text || '').trim());

// a string field of an event, capped; anything else is '' (shared with lib/copilot.js, 2026-12-11)
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n || 4000) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// A Codex JSONL event -> board events (the shapes lib/chat.js emits for
// Claude: assistant / tool / error / result), plus {threadId} / {usage}
// facts the caller records. Unknown events yield nothing: a new Codex
// version adding event kinds must not break the conversation.
function normalize(e) {
  if (!e || typeof e !== 'object') return [];
  switch (e.type) {
    case 'thread.started':
      return typeof e.thread_id === 'string' && THREAD_ID.test(e.thread_id) ? [{ type: 'thread', threadId: e.thread_id }] : [];   // an id with other characters is not resumed later (argsFor checks again)
    case 'turn.started':
      return [{ type: 'thinking' }];
    case 'item.started':
    case 'item.completed': {
      const it = e.item || {}, done = e.type === 'item.completed';
      if (it.type === 'agent_message') return done && str(it.text).trim() ? [{ type: 'assistant', text: str(it.text, 200000) }] : [];
      if (it.type === 'reasoning') return done ? [] : [{ type: 'thinking' }];
      if (!done) return [];   // tool lines are drawn once, when the item lands with its outcome
      if (it.type === 'command_execution') {
        const out = str(it.aggregated_output, 2000).trim();
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Bash', rawTool: 'shell', toolInput: { command: str(it.command, 4000) }, toolFailed: Number.isInteger(it.exit_code) && it.exit_code !== 0, text: str(it.command, 300), detail: out + (Number.isInteger(it.exit_code) && it.exit_code ? '\n（結束碼 ' + it.exit_code + '）' : '') }];
      }
      if (it.type === 'file_change') {
        const changes = Array.isArray(it.changes) ? it.changes : [];
        const text = changes.map((c) => (c && c.path ? String(c.path) : '')).filter(Boolean).join('、').slice(0, 300);
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Edit', rawTool: 'apply_patch', toolInput: { changes: it.changes }, toolFailed: it.status === 'failed' || !!it.error, text: text || '改了檔案', detail: str(it.error && it.error.message, 1000) }];
      }
      if (it.type === 'web_search') return [{ type: 'tool', useId: str(it.id, 80), tool: 'WebSearch', rawTool: 'web_search', toolInput: { query: str(it.query, 1000) }, toolFailed: it.status === 'failed' || !!it.error, text: str(it.query, 300), detail: '' }];
      if (it.type === 'mcp_tool_call') return [{ type: 'tool', useId: str(it.id, 80), tool: str(it.tool, 80) || 'MCP', rawTool: 'mcp__' + str(it.server, 80) + '__' + str(it.tool, 80), toolInput: it.arguments || {}, toolFailed: it.status === 'failed' || !!it.error, text: str(it.server, 120), detail: str(it.error && it.error.message, 1000) }];
      if (it.type === 'error') { const text = str(it.message, 1000) || 'Codex 出錯了'; return isWarning(text) && !isQuotaError(text) ? [{ type: 'notice', text: warningText(text) }] : [{ type: 'error', text, quotaExhausted: isQuotaError(text) }]; }
      // anything else Codex did (todo lists, collab calls, kinds added later): one line, not silence
      return it.type && it.type !== 'user_message' ? [{ type: 'tool', useId: str(it.id, 80), tool: str(it.type, 80), rawTool: str(it.type, 80), toolFailed: it.status === 'failed' || !!it.error, text: '', detail: str(it.error && it.error.message, 1000) }] : [];
    }
    case 'turn.completed': {
      const u = e.usage || {};
      return [{ type: 'result', isError: false, text: '', usage: { input: num(u.input_tokens), cached: num(u.cached_input_tokens), output: num(u.output_tokens), reasoning: num(u.reasoning_output_tokens) } }];
    }
    case 'turn.failed': {
      const text = str(e.error && e.error.message, 1000) || '這一輪失敗了';
      return [{ type: 'result', isError: true, text, quotaExhausted: isQuotaError(text) }];
    }
    case 'error': {
      const text = str(e.message, 1000) || 'Codex 出錯了';
      return isWarning(text) && !isQuotaError(text) ? [{ type: 'notice', text: warningText(text) }] : [{ type: 'error', text, quotaExhausted: isQuotaError(text) }];
    }
    default:
      return [];
  }
}

// Skills, the minimum viable compatibility step (2026-12-11): Codex reads
// Agent Skills from ~/.agents/skills/<name>/SKILL.md (verified against the
// Codex skills docs write-ups, 2026-12-10); the user's skills live in
// ~/.claude/skills and in installed Claude plugins. Copy each one over,
// replacing ${CLAUDE_PLUGIN_ROOT} with the board's snapshot of that plugin
// (phase 3, lib/portability.js snapshotPlugin), so scripts the skill names
// still resolve after the source plugin is deleted or renamed; a personal
// skill's root stays ~/.claude, which is never snapshotted. Only folders this sync created (marked) are
// ever overwritten - a skill the user put in ~/.agents/skills by hand, or a
// name two sources share, is left alone and reported. Failure never blocks a
// conversation: the caller shows the report and goes on.
const MARK = '.session-board-sync.json';
function skillSources(homeDir) {
  const out = [];
  // Nested skills flatten (phase 4): a folder with a SKILL.md is a skill, a
  // folder without one is a namespace scanned with it as a name prefix.
  const scan = (dir, root, plugin, folders, depth) => {
    if (depth > 6) return;
    let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names.sort()) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const d = path.join(dir, n);
      let st; try { st = fs.lstatSync(d); } catch (e) { continue; }   // lstat: a linked folder is not followed
      if (!st.isDirectory()) continue;
      if (fs.existsSync(path.join(d, 'SKILL.md'))) {
        // A skill converted INTO Claude from another origin is not a
        // Claude source; syncing it to Codex would bounce it back.
        try {
          const mark = JSON.parse(fs.readFileSync(path.join(d, '.session-board-portability.json'), 'utf8'));
          if (mark && mark.origin && mark.origin !== 'claude') continue;
        } catch (e) {}
        out.push({ name: n, dir: d, root, plugin: plugin || '', folders,
          invocation: (plugin ? plugin + ':' : '') + folders.concat(n).join(':') });
      } else scan(d, root, plugin, folders.concat(n), depth + 1);
    }
  };
  scan(path.join(homeDir, '.claude', 'skills'), path.join(homeDir, '.claude'), '', [], 0);
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8').replace(/^\uFEFF/, '')).plugins || {};
    // A plugin switched off in Claude does not cross; one root per plugin
    // (the user-scope install), as lib/portability.js pluginRoots reads it.
    let off = {};
    try { off = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8').replace(/^\uFEFF/, '')).enabledPlugins || {}; } catch (e) {}   // a BOM is not a broken file: it hid every plugin turned off
    for (const [id, list] of Object.entries(installed)) {
      if (off[id] === false) continue;
      const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.installPath);
      const pick = entries.find((x) => x.scope === 'user') || entries.find((x) => !x.scope);
      if (pick) scan(path.join(pick.installPath, 'skills'), pick.installPath, String(id).split('@')[0], [], 0);
    }
  } catch (e) {}
  return out;
}
// What a skill folder holds, as a fingerprint (relative path, size, mtime of
// every file): syncing runs before every turn, and copying every skill every
// message blocked the board's main thread for nothing when nothing changed
// (2026-12-11). The mark file keeps the fingerprint it last copied; the same
// fingerprint is not copied again. Links are never followed (lstat): a skill
// folder holding a link to somewhere else copies the link's absence, not the
// target's contents - and a linked skill folder itself is not a source.
function skillFingerprint(dir, root, rel = '', out = []) {
  let names = []; try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const n of names.sort()) {
    if (n === MARK) continue;
    const f = path.join(dir, n), r = rel ? rel + '/' + n : n;
    let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (st.isDirectory()) skillFingerprint(f, root, r, out);
    else if (st.isFile()) out.push(r + ':' + st.size + ':' + Math.round(st.mtimeMs));
  }
  return crypto.createHash('sha1').update(root + '\n' + out.join('\n')).digest('hex');
}
// Frontmatter name: rewrite: exactly one name: line afterwards, wherever
// the original sat (first line included - the old regex missed that and
// produced two name: lines, review #34). Duplicate name: lines collapse.
function renameSkillName(text, name) {
  // a BOM (Notepad, PowerShell 5.1) before the --- hid the frontmatter: a second one was put on top (review 2026-12-20)
  text = String(text == null ? '' : text).replace(/^\uFEFF/, '');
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
function copySkill(src, dst, root, o = {}, rel = '') {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(src)) {
    if (n === MARK) continue;
    const s = path.join(src, n), d = path.join(dst, n), st = fs.lstatSync(s);   // lstat: a link is skipped, never followed (2026-12-11)
    if (st.isDirectory()) copySkill(s, d, root, o, rel ? rel + '/' + n : n);
    else if (st.isFile() && st.size <= 2 * 1024 * 1024) {
      const raw = fs.readFileSync(s);
      // text files get the plugin-root variable resolved; binaries copied as they are
      if (!raw.includes(0)) {
        let text = raw.toString('utf8').split('${CLAUDE_PLUGIN_ROOT}').join(root);
        if (!rel && n === 'SKILL.md' && o.rename) {
          text = renameSkillName(text, o.rename);
        }
        fs.writeFileSync(d, text);
      } else fs.writeFileSync(d, raw);
      try { fs.chmodSync(d, st.mode); } catch (e) {}
    }
  }
  // disable-model-invocation, Codex's way (phase 4): agents/openai.yaml
  // policy.allow_implicit_invocation: false, unless the source has its own.
  if (!rel && o.codexYaml) {
    const yaml = path.join(dst, 'agents', 'openai.yaml');
    if (!fs.existsSync(path.join(src, 'agents', 'openai.yaml')) && !fs.existsSync(yaml)) {
      fs.mkdirSync(path.dirname(yaml), { recursive: true });
      fs.writeFileSync(yaml, '# session-board-portability: disable-model-invocation, converted\npolicy:\n  allow_implicit_invocation: false\n');
    }
  }
}
function syncSkills(homeDir = os.homedir()) {
  const report = { synced: [], unchanged: [], removed: [], skipped: [], degraded: [], proxy: [], mappings: [], snapshots: [], errors: [] };
  const dest = path.join(homeDir, '.agents', 'skills');
  // Flatten + rename on collision (phase 4), the same claim rule as
  // agents/commands: personal keeps the bare name, a plugin skill gets its
  // plugin prefixed, a still-taken name gets -2 - reported, never skipped.
  const P = require('./portability');
  const claimed = P.claimNames(skillSources(homeDir), report, 'skill');
  const seen = new Set(claimed.map((x) => x.outName));
  for (const s of claimed) {
    const dst = path.join(dest, s.outName);
    try {
      const markFile = path.join(dst, MARK);
      if (fs.existsSync(dst) && !fs.existsSync(markFile)) {
        // A command-skill's folder carries the portability mark instead:
        // that is the command sync's, not this one's to overwrite.
        report.skipped.push(s.outName + '（目的地已有手寫或 command 轉成的同名 skill，不覆寫）');
        continue;
      }
      // Plugin skill: references resolve to the snapshot, not the install
      // folder (phase 3). The fingerprint carries the snapshot path, so a
      // new snapshot version recopies the skill with fresh references.
      const root = s.root === path.join(homeDir, '.claude') ? s.root
        : P.snapshotPlugin(homeDir, s.plugin || '', s.root, report);
      let skillText = '';
      try { skillText = fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8'); } catch (e) {}
      const { fields } = P.parseFrontmatter(skillText);
      const noAuto = fields['disable-model-invocation'] !== undefined
        && String(fields['disable-model-invocation']) !== 'false';
      if (noAuto) report.proxy.push('skill ' + s.outName + '：disable-model-invocation 在 Codex 寫成 agents/openai.yaml 的 allow_implicit_invocation: false（Copilot／Gemini 讀同一份 skill 資料夾，沒有對應、可能自動觸發）');
      if (fields['allowed-tools'] !== undefined) report.degraded.push('skill ' + s.outName + '：allowed-tools 限制不帶過去，工具範圍變寬');
      const fp = skillFingerprint(s.dir, root) + ':' + s.outName + ':' + (noAuto ? 'noauto' : '');
      let mark = null; try { mark = JSON.parse(fs.readFileSync(markFile, 'utf8')); } catch (e) {}
      if (mark && mark.fingerprint === fp && mark.from === s.dir) { report.unchanged.push(s.outName); continue; }
      if (mark && mark.from !== s.dir && fs.existsSync(path.join(mark.from || '', 'SKILL.md'))) {
        report.skipped.push(s.outName + '（目的地是另一份 skill 的同步產物，不覆寫）');
        continue;
      }
      // ours to replace whole: a file deleted from the source must not linger in the copy.
      // Copy to a temp folder and rename, so a crash never leaves half a skill.
      const tmpDir = dst + '.session-board-sync.tmp';
      fs.rmSync(tmpDir, { recursive: true, force: true });
      copySkill(s.dir, tmpDir, root, { rename: s.outName, codexYaml: noAuto });
      fs.writeFileSync(path.join(tmpDir, MARK), JSON.stringify({ from: s.dir, fingerprint: fp, at: new Date().toISOString() }) + '\n');
      if (mark) fs.rmSync(dst, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true });
      fs.renameSync(tmpDir, dst);
      report.synced.push(s.outName);
    } catch (e) {
      try { fs.rmSync(dst + '.session-board-sync.tmp', { recursive: true, force: true }); } catch (x) {}
      report.errors.push(s.outName + '：' + String((e && e.message) || e).slice(0, 120));
    }
  }
  // a skill deleted at the source: its marked copy goes too, or the other
  // provider keeps offering a skill that no longer exists (2026-12-11).
  // Unmarked folders are the user's own and are never touched.
  try {
    for (const n of fs.readdirSync(dest)) {
      if (seen.has(n)) continue;
      const dst = path.join(dest, n);
      try { if (fs.lstatSync(dst).isDirectory() && fs.existsSync(path.join(dst, MARK))) { fs.rmSync(dst, { recursive: true, force: true }); report.removed.push(n); } } catch (e) {}
    }
  } catch (e) {}
  report.skipped = [...new Set(report.skipped)];
  report.degraded = [...new Set(report.degraded)];
  report.proxy = [...new Set(report.proxy)];
  return report;
}

module.exports = { BIN, INSTALL_HINT, findBin, findCodex, spawnPlan, quoteArg, str, sandboxFor, argsFor, normalize, isQuotaError, isWarning, warningText, syncSkills, skillSources, renameSkillName };
