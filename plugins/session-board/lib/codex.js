'use strict';
// Codex as a second provider (2026-12-11, stage 1 of the cross-provider plan).
//
// Why a separate adapter instead of bending the Claude path: Codex has no
// long-lived stream-json process. One turn is one `codex exec --json` run
// (JSONL events on stdout, prompt on stdin via "-"), and the next turn is
// `codex exec resume <thread_id>`. Approvals are not per-tool cards either:
// the sandbox mode chosen at spawn is the whole permission story, so the
// board maps its permission mode onto a sandbox (sandboxFor) and never
// defaults to danger-full-access.
//
// Flags/events verified 2026-12-10/11 against OpenAI's cookbook
// (developers.openai.com/cookbook: exec --json, --sandbox workspace-write,
// --ask-for-approval never, --model) and independent write-ups of
// `codex exec` (thread.started/thread_id, turn.completed usage,
// turn.failed/error, -s before the resume subcommand, --skip-git-repo-check).
// Item field spellings inside item.* are handled defensively: unknown items
// still show as a tool line rather than vanishing.
const fs = require('fs');
const path = require('path');
const os = require('os');

const BIN = process.env.SESSION_BOARD_CODEX || 'codex';
const INSTALL_HINT = '這台電腦還沒裝 Codex CLI。安裝：npm install -g @openai/codex，裝好後在終端機打 codex 登入，再回來看板。';

// Where a provider CLI's executable is, or '' when it is not installed. PATH is
// searched by hand (no shell) so a missing install is known before a
// conversation is opened, not after the first message fails. On Windows the
// npm install is a .cmd, which spawn cannot run without a shell - the caller
// gets the .cmd path and spawnOpts() says how to run it. Shared with Copilot
// (lib/copilot.js): the two searches were word for word the same, and one copy
// is the one that stays right when Windows naming changes (2026-12-11).
function findBin(bin, env = process.env, platform = process.platform) {
  if (bin.includes('/') || bin.includes('\\')) { try { fs.accessSync(bin, fs.constants.X_OK); return bin; } catch (e) { return ''; } }
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const names = platform === 'win32' ? [bin + '.cmd', bin + '.exe', bin + '.bat', bin] : [bin];
  for (const d of dirs) for (const n of names) {
    const f = path.join(d, n);
    try { if (fs.statSync(f).isFile()) return f; } catch (e) {}
  }
  return '';
}
function findCodex(env = process.env, platform = process.platform) { return findBin(BIN, env, platform); }
// A .cmd/.bat can only be started through cmd.exe; arguments then go through
// its quoting, which is why the prompt itself travels on stdin, never argv.
function spawnOpts(bin) {
  return /\.(cmd|bat)$/i.test(String(bin || '')) ? { shell: true } : {};
}

// Board permission mode -> Codex sandbox (2026-12-11). plan is the board's
// read-only mode; everything else writes inside the workspace only. Even
// bypassPermissions (skip asking) stays workspace-write: not asking is not
// the same as handing over the whole disk and network, and Codex exec never
// asks inside its sandbox anyway.
function sandboxFor(mode) {
  return mode === 'plan' ? 'read-only' : 'workspace-write';
}

// One turn's argv. -s and the other exec flags come before the resume
// subcommand (resume itself does not take -s); the prompt is "-" (stdin).
function argsFor(o = {}) {
  const args = ['exec', '--json', '-s', o.sandbox || 'workspace-write', '--ask-for-approval', 'never', '--skip-git-repo-check'];
  if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) args.push('-m', o.model);
  if (o.effort && ['low', 'medium', 'high', 'xhigh'].includes(o.effort)) args.push('-c', 'model_reasoning_effort=' + o.effort);
  if (o.threadId) args.push('resume', String(o.threadId));
  args.push('-');
  return args;
}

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
      return typeof e.thread_id === 'string' && e.thread_id ? [{ type: 'thread', threadId: e.thread_id.slice(0, 80) }] : [];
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
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Bash', text: str(it.command, 300), detail: out + (Number.isInteger(it.exit_code) && it.exit_code ? '\n（結束碼 ' + it.exit_code + '）' : '') }];
      }
      if (it.type === 'file_change') {
        const changes = Array.isArray(it.changes) ? it.changes : [];
        const text = changes.map((c) => (c && c.path ? String(c.path) : '')).filter(Boolean).join('、').slice(0, 300);
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Edit', text: text || '改了檔案', detail: '' }];
      }
      if (it.type === 'web_search') return [{ type: 'tool', useId: str(it.id, 80), tool: 'WebSearch', text: str(it.query, 300), detail: '' }];
      if (it.type === 'mcp_tool_call') return [{ type: 'tool', useId: str(it.id, 80), tool: str(it.tool, 80) || 'MCP', text: str(it.server, 120), detail: '' }];
      if (it.type === 'error') return [{ type: 'error', text: str(it.message, 1000) || 'Codex 出錯了' }];
      // anything else Codex did (todo lists, collab calls, kinds added later): one line, not silence
      return it.type && it.type !== 'user_message' ? [{ type: 'tool', useId: str(it.id, 80), tool: str(it.type, 80), text: '', detail: '' }] : [];
    }
    case 'turn.completed': {
      const u = e.usage || {};
      return [{ type: 'result', isError: false, text: '', usage: { input: num(u.input_tokens), cached: num(u.cached_input_tokens), output: num(u.output_tokens), reasoning: num(u.reasoning_output_tokens) } }];
    }
    case 'turn.failed':
      return [{ type: 'result', isError: true, text: str(e.error && e.error.message, 1000) || '這一輪失敗了' }];
    case 'error':
      return [{ type: 'error', text: str(e.message, 1000) || 'Codex 出錯了' }];
    default:
      return [];
  }
}

// Skills, the minimum viable compatibility step (2026-12-11): Codex reads
// Agent Skills from ~/.agents/skills/<name>/SKILL.md (verified against the
// Codex skills docs write-ups, 2026-12-10); the user's skills live in
// ~/.claude/skills and in installed Claude plugins. Copy each one over,
// replacing ${CLAUDE_PLUGIN_ROOT} with the folder it came from, so scripts
// the skill names still resolve. Only folders this sync created (marked) are
// ever overwritten - a skill the user put in ~/.agents/skills by hand, or a
// name two sources share, is left alone and reported. Failure never blocks a
// conversation: the caller shows the report and goes on.
const MARK = '.session-board-sync.json';
function skillSources(homeDir) {
  const out = [];
  const scan = (dir, root) => {
    let names = []; try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(n)) continue;
      const d = path.join(dir, n);
      try { if (fs.statSync(d).isDirectory() && fs.existsSync(path.join(d, 'SKILL.md'))) out.push({ name: n, dir: d, root }); } catch (e) {}
    }
  };
  scan(path.join(homeDir, '.claude', 'skills'), path.join(homeDir, '.claude'));
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {};
    for (const list of Object.values(installed)) for (const x of Array.isArray(list) ? list : []) {
      if (x && x.installPath) scan(path.join(x.installPath, 'skills'), x.installPath);
    }
  } catch (e) {}
  return out;
}
function copySkill(src, dst, root) {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(src)) {
    if (n === MARK) continue;
    const s = path.join(src, n), d = path.join(dst, n), st = fs.statSync(s);
    if (st.isDirectory()) copySkill(s, d, root);
    else if (st.isFile() && st.size <= 2 * 1024 * 1024) {
      const raw = fs.readFileSync(s);
      // text files get the plugin-root variable resolved; binaries copied as they are
      if (!raw.includes(0)) fs.writeFileSync(d, raw.toString('utf8').split('${CLAUDE_PLUGIN_ROOT}').join(root));
      else fs.writeFileSync(d, raw);
      try { fs.chmodSync(d, st.mode); } catch (e) {}
    }
  }
}
function syncSkills(homeDir = os.homedir()) {
  const report = { synced: [], skipped: [], errors: [] };
  const dest = path.join(homeDir, '.agents', 'skills');
  const seen = new Set();
  for (const s of skillSources(homeDir)) {
    if (seen.has(s.name)) { report.skipped.push(s.name); continue; }
    seen.add(s.name);
    const dst = path.join(dest, s.name);
    try {
      if (fs.existsSync(dst) && !fs.existsSync(path.join(dst, MARK))) { report.skipped.push(s.name); continue; }
      copySkill(s.dir, dst, s.root);
      fs.writeFileSync(path.join(dst, MARK), JSON.stringify({ from: s.dir, at: new Date().toISOString() }) + '\n');
      report.synced.push(s.name);
    } catch (e) { report.errors.push(s.name + '：' + String((e && e.message) || e).slice(0, 120)); }
  }
  return report;
}

module.exports = { BIN, INSTALL_HINT, findBin, findCodex, spawnOpts, str, sandboxFor, argsFor, normalize, syncSkills, skillSources };
