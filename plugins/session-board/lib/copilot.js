'use strict';
// Copilot as the third provider (2026-12-11, stage 3 of the cross-provider plan), free plan first:
// nothing here assumes a paid plan and no model is ever chosen (--model is never passed), because
// Copilot Free only auto-selects its model; a Pro sign-in simply gets whatever it would get anyway.
//
// Like Codex there is no resident process: one turn is one non-interactive run and the next turn
// resumes the session (--resume=<id>). The prompt travels on stdin (piped input is non-interactive,
// like -p), never argv: on Windows the npm install is copilot.cmd and runs through cmd.exe, whose
// quoting would mangle a prompt - and a prompt is user text, not something to hand a shell.
//
// Verified 2026-12-11 against GitHub's docs (docs.github.com, Copilot CLI programmatic reference,
// command reference, "Allowing and denying tool use", "Adding agent skills for GitHub Copilot CLI"):
// --output-format=json emits JSONL, --resume=<id> continues a session, --no-ask-user stops it
// pausing for input, and --allow-tool takes tool KINDS (shell / write / read / url / memory, or an
// MCP server name), comma-separated; in a non-interactive run anything not pre-approved is denied.
// The JSONL event envelope ({type, data}) and field spellings (session.start / data.sessionId,
// assistant.message / data.content, tool.execution_start|complete, the final result record with
// sessionId + exitCode) are NOT in the official docs - they come from independent write-ups of
// real CLI output (1.0.x), so parsing below is defensive: unknown events show as a tool/status
// line instead of vanishing, and usage that is not reported stays unknown, never invented.
const Codex = require('./codex');   // the CLI search, spawn options, string cap and skills sync are shared (2026-12-11)

const BIN = process.env.SESSION_BOARD_COPILOT || 'copilot';
// No full stop at the end, as Codex's hint (2026-12-11): the page joins its next sentence on.
const INSTALL_HINT = '這台電腦還沒裝 Copilot CLI。安裝：npm install -g @github/copilot，裝好後在終端機打 copilot 登入（免費版也可以），再回來看板';

// Where the copilot executable is, or '' when it is not installed - Codex's PATH search, shared
// (lib/codex.js findBin over lib/pluginfit.js, including copilot.cmd on Windows; spawnPlan says how
// to start it without a shell mangling a path with spaces, 2026-12-11).
function findCopilot(env = process.env, platform = process.platform, home) { return Codex.findBin(BIN, env, platform, home); }
const spawnPlan = Codex.spawnPlan;

// Board permission mode -> the --allow-tool whitelist (2026-12-11, narrowed the same day). plan is
// the board's read-only mode: reads only, and write/shell/url/memory denied outright (a deny beats
// any approval the user saved in Copilot's own config, so plan stays read-only even on a machine
// set up loosely). Claude's default asks before shell commands; a headless Copilot run cannot ask
// the page, so default / acceptEdits / auto get read + write and NO shell (denied outright, so a
// saved approval in Copilot's config does not quietly grant it either). Said plainly (2026-12-11):
// write being allowed means a default-mode Copilot turn edits files without asking first - the
// narrowing is the shell, not the editing. bypassPermissions - "do not ask" -
// gets --allow-all (tools, paths and URLs), the same whole-machine access
// Claude gets under bypass; the board does not quietly downgrade the user's
// choice (2026-12-18, same line as Codex danger-full-access). Trade-off, said
// plainly: in default mode a Copilot turn cannot run tests or git; bypass is the way to allow it.
function toolsFor(mode) {
  if (mode === 'bypassPermissions') return ['--allow-all'];   // 全部不問 = tools+paths+urls, same as Claude bypass (2026-12-18); GitHub docs: --allow-all = --allow-all-tools --allow-all-paths --allow-all-urls
  if (mode === 'default' || mode === 'acceptEdits' || mode === 'auto') return ['--allow-tool=read,write', '--deny-tool=shell,url,memory'];
  // plan, dontAsk, and any unknown mode: read-only, never widened by default
  // (red-team 2026-12-19, same line as lib/codex.js sandboxFor).
  return ['--allow-tool=read', '--deny-tool=write,shell,url,memory'];
}

// One turn's argv; the prompt itself is stdin. No --model ever (free plan auto-selects, above).
function argsFor(o = {}) {
  const args = ['--output-format=json', '--no-ask-user'].concat(toolsFor(o.mode));
  // Native image input (2026-12-18): --attachment=<file> (GitHub docs,
  // non-interactive runs) attaches the picture to the prompt itself.
  for (const f of Array.isArray(o.images) ? o.images : []) if (typeof f === 'string' && f) args.push('--attachment=' + f);
  if (o.sessionId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(String(o.sessionId))) args.push('--resume=' + o.sessionId);
  return args;
}

// Is this error the quota running out (AI Credits / premium requests used up), as opposed to an
// ordinary failure? Copilot reports no quota figures the board can poll (the free plan's monthly
// AI Credits total is not published), so the error event is the only signal there is - matching is
// on the wording, kept narrow so a context-length or tool error does not cry relay. A bare
// "rate limit" is NOT here (2026-12-11): that is a short throttle that clears by itself, and
// treating it as exhausted offered a relay - and marked the queue item used up - for a pause.
// Only wording that says it is actually used up counts (review 2026-12-20): a warning that it is
// merely approaching - "used 80% of your AI Credits", "approaching your monthly limit" - is a
// notice, not the relay signal, so the bare nouns (ai credits / usage limit / monthly limit /
// credits remaining) are not enough on their own; an exhausted / used up / reached / exceeded
// verb, no credits left, or 100% used has to be there. The limit / 100% wordings must
// name a quota noun (usage / monthly / credits / quota …): a bare "You hit your limit"
// or "100% of context window used" is not the quota running out (red-team 2026-12-20).
// Two strengths (review 2026-12-20, third round). A WARNING is only a heads-up - the turn goes on - so it
// counts as used up only in the list's own wordings above and nothing wider: a warning wrongly taken as
// used up marks the item used up and offers a relay for nothing, while a real run-out still ends the turn
// in an error event, which asks. An ERROR (the turn failed) also takes the passive forms the list misses -
// "your AI Credits have been exhausted", "your usage limit has been reached", "used all of / 100% of your
// AI Credits", "0 / no AI Credits remaining" - naming whose quota it is (your ..., or Copilot's own
// nouns). Both are vetoed per clause by a look ahead (soon, about to, approaching, will have, in N days, under
// 100%; a reset countdown is not one), a negation up to or just after the wording (not a consequence
// after a comma - "exhausted, you can't use ..." is still used up), a condition or an aside (once / after / before / until / if / when / in case / by the
// time ... your), a question; and a throttle anywhere in the message (rate limit, 429, for this minute, retry
// in N seconds) is never used up.
const QUOTA_LIST = new RegExp(String.raw`(?:exhausted|used up|depleted|out of)\s+(?:your\s+|the\s+)?(?:monthly\s+)?(?:ai\s+)?(?:credits?|premium requests?|quota|allowance)|(?:ai\s+)?credits?\s+(?:exhausted|depleted|insufficient|used up)|premium requests?\s+(?:exhausted|depleted|used up)|(?:quota|allowance)\s+(?:exceeded|reached|exhausted|depleted|used up)|insufficient\s+(?:ai\s+)?(?:credits?|quota)|(?:usage|monthly|billing|premium requests?|quota)\s+limit\s+(?:reached|exceeded|hit)|(?:reached|exceeded|hit)\s+(?:your\s+|the\s+)?(?:monthly\s+)?(?:usage\s+|billing\s+|premium requests?\s+|quota\s+|ai credits?\s+)limit|(?:reached|exceeded|hit)\s+(?:your\s+|the\s+)?monthly\s+limit|no\s+(?:ai\s+)?credits?\s+(?:remaining|left)|(?:ai\s+)?credits?\s+remaining:?\s*0(?![\d.])|100%\s+of\s+(?:your\s+|the\s+)?(?:monthly\s+)?(?:ai\s+)?(?:credits?|premium requests?|quota|allowance|usage)\b[^.]{0,20}?\bused\b|額度(?:已)?(?:用完|不足|已滿|耗盡|沒了)|用量(?:用完|耗盡|已達上限|達到上限|超過上限)|(?:ai\s+)?credits?\s*(?:用完|耗盡)`, 'i');
const QUOTA_YOURS = String.raw`(?:your\s+)?(?:monthly\s+)?(?:ai\s+credits?|premium\s+requests?)|your\s+(?:monthly\s+)?(?:quota|allowance|usage\s+limit|monthly\s+limit|credits?)`;
const QUOTA_MORE = new RegExp('(?:' + QUOTA_YOURS + String.raw`)\s+(?:have|has|are|is)\s+(?:been\s+)?(?:fully\s+|all\s+)?(?:exhausted|depleted|used\s+up|reached|exceeded|run\s+out)` +
  String.raw`|used\s+(?:all|100\s*%)\s+of\s+(?:(?:your\s+)?(?:monthly\s+)?(?:ai\s+credits?|premium\s+requests?)|your\s+(?:monthly\s+)?quota)\b` +
  String.raw`|(?:^|[^\d.])(?:0|no)\s+(?:ai\s+credits?|premium\s+requests?)\s+(?:remaining|left)\b`, 'i');
const QUOTA_AHEAD = /\b(?:soon|about\s+to|approaching|nearly|almost|close\s+to|going\s+to|will\s+(?:soon|have|be\s+(?:out|exhausted|used\s+up|depleted|reached)|run\s+out)|at\s+(?:this|your\s+current)\s+(?:rate|pace)|(?<!resets?\s|reset\s)in\s+\d+\s+(?:days?|hours?|minutes?|weeks?))\b|(?:^|[^\d.])(?:[1-9]\d?(?:\.\d+)?|0\.\d+)\s*%|快|即將|接近|將要/i;
const QUOTA_NEG = /\b(?:not|never|no\s+longer)\b|n't\b/i;
const QUOTA_NOT = /^\W*(?:once|after|before|until|if|when|whether|unless|in\s+case|by\s+the\s+time)\b|\b(?:once|after|before|until|if|when|whether|unless|in\s+case|by\s+the\s+time)\s+(?:your|the|you)\b|\b(?:last|previous)\s+(?:month|week|cycle)\b|[?？]|沒有用完|未用完|如果|一旦/i;
const QUOTA_THROTTLE = /rate[\s-]?limit|too many requests|\b429\b|throttl|\bfor\s+this\s+(?:minute|hour)\b|(?:retry|try\s+again)\s+(?:after|in)\s+\d+\s*(?:s|secs?|seconds?|mins?|minutes?)\b|try\s+again\s+shortly/i;
// clauses end at ; ! a line, the CJK stops, a full stop that ends a sentence (followed by a space or the
// end) - not a decimal point, so 'remaining: 0.5' stays one clause and is not read as 0 - or after a
// question mark, which stays with its clause so the question vetoes it
const quotaSays = (text, re) => { const t = String(text || ''); return !QUOTA_THROTTLE.test(t) && t.split(/[;!\n。；！]+|\.(?=\s|$)|(?<=[?？])/).some((c) => !QUOTA_AHEAD.test(c) && !QUOTA_NOT.test(c)
  && re.some((r) => { const m = r.exec(c); return m && !QUOTA_NEG.test(c.slice(0, m.index + m[0].length) + c.slice(m.index + m[0].length).split(/[,:(]/)[0].split(/\s+/).slice(0, 4).join(' ')); })); };
const isQuotaError = (text) => quotaSays(text, [QUOTA_LIST, QUOTA_MORE]);     // the turn failed: the list and the passive forms
const isQuotaWarning = (text) => quotaSays(text, [QUOTA_LIST]);             // a heads-up: the list's wordings only

const str = Codex.str;   // shared cap (lib/codex.js)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

// Copilot's tool names -> the board's tool words (the page's icons/labels know the Claude ones).
const TOOL_WORD = { bash: 'Bash', powershell: 'Bash', shell: 'Bash', view: 'Read', read: 'Read', edit: 'Edit', create: 'Write', write: 'Write', apply_patch: 'Edit', grep: 'Grep', rg: 'Grep', glob: 'Glob', web_fetch: 'WebFetch', web_search: 'WebSearch', skill: 'Skill', task: 'Task', ask_user: 'AskUserQuestion' };
function toolText(name, a) {
  if (!a || typeof a !== 'object') return '';
  return str(a.command || a.path || a.file_path || a.pattern || a.query || a.url || a.description || a.prompt || a.name, 300);
}

// A Copilot JSONL event -> board events (assistant / tool / error / result / thinking), plus
// {type:'session', sessionId} facts the caller records. `pending` joins a tool's start (name +
// arguments) to its completion (result), so a tool is drawn once, with its outcome - the caller
// keeps one Map per turn. Events the board has no use for are listed explicitly; anything else
// unknown becomes a tool line named by its type, so a new CLI version's events are seen, not lost.
const QUIET = new Set(['user.message', 'system.message', 'assistant.turn_end', 'assistant.message_delta', 'assistant.reasoning_delta', 'hook.start', 'hook.end', 'session.shutdown', 'session.truncation']);
function normalize(e, pending = new Map()) {
  if (!e || typeof e !== 'object' || typeof e.type !== 'string') return [];
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  const sid = str(d.sessionId || e.sessionId, 80);
  switch (e.type) {
    case 'session.start':
    case 'session.resume':
      return sid ? [{ type: 'session', sessionId: sid, model: str(d.selectedModel || d.model, 60) }] : [];
    case 'assistant.turn_start':
    case 'assistant.reasoning':
      return [{ type: 'thinking' }];
    case 'assistant.message': {
      const out = [];
      if (str(d.content, 200000).trim()) out.push({ type: 'assistant', text: str(d.content, 200000) });
      return out;
    }
    case 'tool.execution_start': {
      const id = str(d.toolCallId || d.id, 80), name = str(d.toolName || d.name, 80);
      if (id) pending.set(id, { name, args: d.arguments || d.args || {} });
      return [];
    }
    case 'tool.execution_complete': {
      const id = str(d.toolCallId || d.id, 80), was = pending.get(id) || {};
      pending.delete(id);
      const name = was.name || str(d.toolName || d.name, 80) || 'tool';
      const res = d.result && typeof d.result === 'object' ? d.result : {};
      const detail = str(typeof d.result === 'string' ? d.result : res.content || res.output || d.output || d.error, 2000).trim();
      const failed = d.success === false || res.success === false || !!d.error || !!res.error || (Number.isInteger(d.exitCode) && d.exitCode !== 0);
      return [{ type: 'tool', useId: id, tool: TOOL_WORD[name] || name, rawTool: name, toolInput: was.args && typeof was.args === 'object' ? was.args : {}, toolFailed: failed, text: toolText(name, was.args), detail }];
    }
    case 'assistant.usage':   // per model call, when a CLI version lets it through (some filter it out)
      return [{ type: 'usage', input: num(d.inputTokens) || 0, output: num(d.outputTokens) || 0 }];
    case 'session.warning':
    case 'warning': {
      // a warning event is a notice, not a failure (2026-12-19, as Codex's):
      // said once per conversation by lib/chat.js, never quota, never red
      const text = str(d.message || e.message || d.error, 1000);
      if (!text) return [];
      // a warning naming the quota running out is the relay signal, not a
      // once-per-conversation yellow card (review 2026-12-20, the same gate
      // lib/codex.js puts on its known warnings)
      return isQuotaWarning(text) ? [{ type: 'error', text, quotaExhausted: true }]
        : [{ type: 'notice', text: 'Copilot 提醒：' + text }];
    }
    case 'session.error':
    case 'assistant.error':
    case 'error': {
      const text = str(d.message || e.message || d.error, 1000) || 'Copilot 出錯了';
      return [{ type: 'error', text, quotaExhausted: isQuotaError(text) }];
    }
    case 'result': {
      // the final record: sessionId + exitCode, usage with premiumRequests on older CLIs; AI
      // Credits figures, if a version reports them, are picked up defensively - absent is unknown
      const u = (e.usage && typeof e.usage === 'object' ? e.usage : d.usage && typeof d.usage === 'object' ? d.usage : {});
      const text = str(d.message || e.message || d.error, 1000);
      const isError = (Number.isInteger(e.exitCode) && e.exitCode !== 0) || d.success === false;
      return [{
        type: 'result', isError: !!isError, text: isError ? text || '這一輪失敗了' : '',
        sessionId: sid || undefined,
        credits: num(u.aiCredits) ?? num(u.credits) ?? num(u.creditsUsed),
        premiumRequests: num(u.premiumRequests),
        quotaExhausted: isError && isQuotaError(text),
      }];
    }
    default:
      if (QUIET.has(e.type)) return [];
      if (sid && e.type.startsWith('session.')) return [{ type: 'session', sessionId: sid }];
      // subagent.*, session.info, session.model_change, kinds added later: one line, not silence
      return [{ type: 'tool', useId: '', tool: str(e.type, 80), text: str(d.message || d.name || d.model || d.selectedModel, 300), detail: '' }];
  }
}

// Skills (2026-12-11, verified against GitHub's "Adding agent skills" docs): Copilot reads
// project skills from .github/skills, .claude/skills or .agents/skills in the repo - so a
// project's .claude/skills already work untouched - and personal skills from ~/.copilot/skills
// or ~/.agents/skills. The user's personal ~/.claude/skills and plugin skills are in neither
// personal folder, so they are synced exactly as for Codex, into ~/.agents/skills: the one
// personal folder both providers read, so one synced copy serves both instead of two copies
// Copilot would see twice. Same rules as Codex's sync (lib/codex.js): only folders the sync
// created are overwritten, ${CLAUDE_PLUGIN_ROOT} is resolved, failure only ever reports.
function syncSkills(homeDir) {
  return Codex.syncSkills(homeDir);
}

module.exports = { BIN, INSTALL_HINT, findCopilot, spawnPlan, toolsFor, argsFor, normalize, isQuotaError, isQuotaWarning, syncSkills };
