'use strict';
// Gemini as the fourth provider (2026-12-18). Same one-run-per-turn shape as
// Codex/Copilot: no resident process, one headless run per turn, the next turn
// resumes the session (--resume <uuid>, project-scoped, so cwd is the
// conversation's folder - lib/chat.js already spawns there).
//
// Facts verified 2026-12 against Google's Gemini CLI docs: install is
// npm install -g @google/gemini-cli; headless is
//   gemini -p "<prompt>" --output-format stream-json --approval-mode <mode>
//          --skip-trust [-m model] [--resume uuid]
// and stream-json emits init{session_id,model}, message{role,content,delta},
// tool_use{tool_name,tool_id,parameters}, tool_result{tool_id,status,output},
// error, result{status,stats}; stats.models[m].tokens is
// {prompt,candidates,total,cached,thoughts}. Exit codes 0/1/42/53; a quota
// death is 429 RESOURCE_EXHAUSTED / quota wording / IneligibleTierError on
// stderr or in an error event. Skills are read from ~/.agents/skills, so the
// existing sync serves Gemini as it serves Codex/Copilot.
//
// Said plainly, because the copy must not promise what is not there: the free
// personal account moved to Antigravity on 2026-06-18, so Gemini CLI now
// needs Code Assist Standard/Enterprise or a paid API key / Vertex. Nothing
// here (or on the page) calls it free.
//
// The prompt travels on stdin, never argv (the Codex/Copilot rule: on Windows
// the npm install is gemini.cmd through cmd.exe, whose quoting would mangle
// user text, and a long prompt on argv risks the command-line length limit).
// Gemini reads stdin as context and appends the -p text to it, so -p carries
// only a short fixed tail saying "answer what is above". UNVERIFIED against a
// real CLI (2026-12-18, none on this machine): that piped stdin plus a short
// -p runs headless exactly as documented, and the event spellings above.
// Parsing is defensive either way: unknown events show as a tool/status line
// instead of vanishing, and usage that is not reported stays unknown.
const Codex = require('./codex');   // the CLI search, spawn options, string cap and skills sync are shared

const BIN = process.env.SESSION_BOARD_GEMINI || 'gemini';
// No full stop at the end, as Codex's hint: the page joins its next sentence on.
const INSTALL_HINT = '這台電腦還沒裝 Gemini CLI。安裝：npm install -g @google/gemini-cli，裝好後在終端機打 gemini 登入（需要 Code Assist Standard／Enterprise，或付費 API key／Vertex；免費個人帳號已不能用 Gemini CLI），再回來看板';

function findGemini(env = process.env, platform = process.platform, home) { return Codex.findBin(BIN, env, platform, home); }
const spawnPlan = Codex.spawnPlan;

// Board permission mode -> Gemini's --approval-mode (2026-12-18). plan is the
// board's read-only mode and Gemini's plan is read-only too. Claude's default
// asks before shell commands; a headless Gemini run cannot ask the page, so
// default / acceptEdits / auto get auto_edit: edits are approved
// without asking, and a shell command that would need approval is refused in
// headless (said plainly on the page, as Copilot's default is). dontAsk
// (deny what was not pre-approved) and any mode the board does not know get
// plan, read-only: auto_edit would silently widen them to editing (review
// 2026-12-20, the same line lib/codex.js sandboxFor draws). Only
// bypassPermissions - "do not ask" - gets yolo, which approves everything
// on the whole machine (edits, shell, network, outside the folder) - the
// page words say 整台放行, never folder-only. --skip-trust rides along in every mode: the user picked
// this folder on the board, and a trust prompt would only hang a headless run;
// the approval mode above is still the boundary for what may run.
function approvalFor(mode) {
  if (mode === 'bypassPermissions') return 'yolo';
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'auto') return 'auto_edit';
  return 'plan';   // plan, dontAsk, unknown: read-only, never widened by default
}

// The fixed -p tail (header): stdin is the prompt, this only tells Gemini the
// words above it are the message to answer. Never user text.
const PROMPT_TAIL = '請依照上面輸入的內容回應。';
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;   // argv (resume): never an option or a second word, as Codex's thread id
function argsFor(o = {}) {
  const args = ['-p', PROMPT_TAIL, '--output-format', 'stream-json', '--approval-mode', approvalFor(o.mode), '--skip-trust'];
  if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) args.push('-m', o.model);
  if (o.sessionId && SESSION_ID.test(String(o.sessionId))) args.push('--resume', String(o.sessionId));
  return args;
}

// Is this error the quota running out, as opposed to an ordinary failure or a
// short throttle? Narrow, as Codex/Copilot draw it: RESOURCE_EXHAUSTED or
// IneligibleTierError (the account may not use Gemini CLI at all - relaying
// is the right answer either way), a 429 that names quota/exhaustion, or the
// quota-exceeded wording itself. A bare 429 or "rate limit" is a pause that
// clears by itself and must not cry relay or mark the queue item used up.
function isQuotaError(text) {
  const t = String(text || '');
  if (/RESOURCE_EXHAUSTED|IneligibleTierError/i.test(t)) return true;
  if (/\b429\b/.test(t) && /quota|exhausted|額度/i.test(t)) return true;
  return /quota (?:exceeded|exhausted|reached)|exceeded your (?:current )?quota|額度(?:用完|不足|已滿)|用量(?:上限|用完)/i.test(t);
}

const str = Codex.str;   // shared cap (lib/codex.js)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// Gemini's tool names -> the board's tool words (the page's icons/labels know
// the Claude ones). Unknown names pass through as they are.
const TOOL_WORD = {
  run_shell_command: 'Bash', read_file: 'Read', read_many_files: 'Read', write_file: 'Write',
  replace: 'Edit', grep_search: 'Grep', glob: 'Glob', list_directory: 'Glob',
  web_fetch: 'WebFetch', google_web_search: 'WebSearch', save_memory: 'Memory',
};
function toolText(a) {
  if (!a || typeof a !== 'object') return '';
  return str(a.command || a.file_path || a.path || a.pattern || a.query || a.url || a.description || a.prompt || a.name, 300);
}

// result.stats -> one usage figure, summed over the models that ran, or null
// when nothing was reported (unknown, never invented zeros dressed as a
// report). Whether a resumed run's stats are this turn's or the session's
// running total is UNVERIFIED (2026-12-18): lib/chat.js replaces rather than
// adds, the conservative reading docs/data-boundary.md records for Gemini.
function usageOf(stats) {
  const models = stats && typeof stats === 'object' && stats.models && typeof stats.models === 'object' ? stats.models : null;
  if (!models) return null;
  const u = { input: 0, cached: 0, output: 0, thoughts: 0, total: 0 };
  let seen = false;
  for (const m of Object.values(models)) {
    const t = m && typeof m === 'object' && m.tokens && typeof m.tokens === 'object' ? m.tokens : null;
    if (!t) continue;
    seen = true;
    u.input += num(t.prompt); u.cached += num(t.cached); u.output += num(t.candidates);
    u.thoughts += num(t.thoughts); u.total += num(t.total);
  }
  return seen ? u : null;
}

// A Gemini stream-json event -> board events (assistant / tool / error /
// result / thinking), plus {type:'session', sessionId, model} facts the
// caller records. `pending` is one Map per turn (lib/chat.js): it joins a
// tool_use to its tool_result so a tool is drawn once with its outcome, and
// it holds assistant text still arriving in delta chunks - a chunk is not a
// message, so deltas accumulate and flush whole before the next tool, error
// or result (or when a non-delta message lands). Anything unknown becomes a
// tool line named by its type, so a new CLI version's events are seen.
const TEXT_KEY = '\0text';
const TEXT_MAX = 200000;   // delta chunks accumulate here: capped as they arrive, not only at flush
function flushText(pending, out) {
  const t = pending.get(TEXT_KEY) || '';
  pending.delete(TEXT_KEY);
  if (t.trim()) out.push({ type: 'assistant', text: str(t, TEXT_MAX) });
}
// The turn ended without a result event (the CLI died, or the user stopped it):
// what already arrived is still the conversation's - the accumulated delta text
// and any tool that never reported back - instead of vanishing with the process
// (red-team 2026-12-19: a quota death mid-reply lost the whole reply).
function flushPending(pending = new Map()) {
  const out = [];
  flushText(pending, out);
  for (const [id, was] of [...pending.entries()]) {
    pending.delete(id);
    out.push({ type: 'tool', useId: id, tool: TOOL_WORD[was.name] || was.name || 'tool', text: toolText(was.args), detail: '' });
  }
  return out;
}
function normalize(e, pending = new Map()) {
  if (!e || typeof e !== 'object' || typeof e.type !== 'string') return [];
  const out = [];
  switch (e.type) {
    case 'init': {
      const sid = str(e.session_id, 80);
      if (sid && SESSION_ID.test(sid)) out.push({ type: 'session', sessionId: sid, model: str(e.model, 60) });
      out.push({ type: 'thinking' });
      return out;
    }
    case 'message': {
      if (e.role !== 'assistant' && e.role !== 'model') return [];   // the user's own words echoed back are not a reply
      const content = str(e.content, TEXT_MAX);
      if (e.delta) {
        if (content) pending.set(TEXT_KEY, ((pending.get(TEXT_KEY) || '') + content).slice(0, TEXT_MAX));
        return [];
      }
      // a whole message: if it repeats what the deltas already said, it is
      // that text once; otherwise it continues it - either way, one message
      const was = pending.get(TEXT_KEY) || '';
      pending.delete(TEXT_KEY);
      const text = was && content.startsWith(was) ? content : was + content;
      if (text.trim()) out.push({ type: 'assistant', text: str(text, 200000) });
      return out;
    }
    case 'tool_use': {
      flushText(pending, out);
      const id = str(e.tool_id, 80), name = str(e.tool_name, 80);
      if (id) {
        // the same id again: the earlier tool never reported back - drawn as it
        // stands instead of being overwritten and lost (red-team 2026-12-19)
        const was = pending.get(id);
        if (was) out.push({ type: 'tool', useId: id, tool: TOOL_WORD[was.name] || was.name || 'tool', text: toolText(was.args), detail: '' });
        pending.set(id, { name, args: e.parameters || {} });
      }
      else if (name) out.push({ type: 'tool', useId: '', tool: TOOL_WORD[name] || name, text: toolText(e.parameters), detail: '' });
      return out;
    }
    case 'tool_result': {
      flushText(pending, out);   // text said before this tool lands before it, even with no tool_use seen
      const id = str(e.tool_id, 80), was = pending.get(id) || {};
      pending.delete(id);
      const name = was.name || str(e.tool_name, 80) || 'tool';
      let detail = typeof e.output === 'string' ? e.output
        : e.output && typeof e.output === 'object' ? str(e.output.content || e.output.output || e.output.error, 2000) : '';
      detail = str(detail, 2000).trim();
      if (e.status && e.status !== 'success' && !detail) detail = '失敗';
      out.push({ type: 'tool', useId: id, tool: TOOL_WORD[name] || name, rawTool: name, toolInput: was.args && typeof was.args === 'object' ? was.args : {}, toolFailed: !!(e.status && e.status !== 'success'), text: toolText(was.args), detail });
      return out;
    }
    case 'error': {
      flushText(pending, out);
      const text = str(e.message || (e.error && e.error.message) || e.error, 1000) || 'Gemini 出錯了';
      // a warning is not the turn failing: one line, not an error in the log
      if (e.severity === 'warning') out.push({ type: 'tool', useId: '', tool: 'Gemini 警告', text: str(text, 300), detail: '' });
      else out.push({ type: 'error', text, quotaExhausted: isQuotaError(text) });
      return out;
    }
    case 'result': {
      out.push(...flushPending(pending));   // delta text, and a tool that never reported back, still drawn
      const isError = e.status !== undefined && e.status !== 'success';
      const text = str(e.message || (e.error && e.error.message) || e.error, 1000);
      const sid = str(e.session_id, 80);
      out.push({
        type: 'result', isError: !!isError, text: isError ? text || '這一輪失敗了' : '',
        sessionId: sid && SESSION_ID.test(sid) ? sid : undefined,
        usage: usageOf(e.stats),
        quotaExhausted: !!isError && isQuotaError(text),
      });
      return out;
    }
    default:
      flushText(pending, out);
      out.push({ type: 'tool', useId: '', tool: str(e.type, 80), text: str(e.message || e.name || e.model, 300), detail: '' });
      return out;
  }
}

// Skills: Gemini reads ~/.agents/skills (header), the one personal folder the
// existing sync already fills for Codex/Copilot - one synced copy serves all
// three instead of copies a provider would see twice. Same rules as Codex's
// sync (lib/codex.js): only folders the sync created are overwritten,
// ${CLAUDE_PLUGIN_ROOT} is resolved, failure only ever reports.
function syncSkills(homeDir) {
  return Codex.syncSkills(homeDir);
}

module.exports = { BIN, INSTALL_HINT, PROMPT_TAIL, findGemini, spawnPlan, approvalFor, argsFor, normalize, flushPending, isQuotaError, syncSkills };
