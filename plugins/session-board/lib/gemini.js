'use strict';
// Gemini as the fourth provider (2026-12-18). One process per turn, speaking
// ACP (Agent Client Protocol) over stdio since 2026-12-21 - the bidirectional
// protocol that can ask, like Codex's app-server: authorization is Gemini's
// own (user: 「這邊應該沿用各家的授權模式」), so an ordinary turn sets no
// mode and Gemini's settings decide when to ask; when it asks, it sends a
// session/request_permission request the board shows as its own authorization
// card and answers in-turn (approvalCard/approvalDecision below, wired in
// lib/chat.js). The one-shot stream-json run this replaced could never ask.
//
// Wire format verified 2026-12-21 against google-gemini/gemini-cli source:
// spawn `gemini --acp --skip-trust [-m model]`; NDJSON JSON-RPC 2.0;
// initialize{protocolVersion:1, clientCapabilities:{fs:{readTextFile:false,
// writeTextFile:false}, terminal:false}, clientInfo} (the board offers no fs
// or terminal of its own - Gemini uses its own tools, under its own modes);
// session/new{cwd, mcpServers:[]} -> {sessionId, modes:{availableModes,
// currentModeId}}; session/load{sessionId, cwd, mcpServers:[]} (loadSession
// capability; whether a session id from the old stream-json runs loads here
// is UNVERIFIED - the caller falls back to a new session when load fails,
// and load replays history as session/update notifications the caller must
// not draw again); session/set_mode{sessionId, modeId:'plan'|'yolo'|
// 'default'|'auto_edit'}; session/prompt{sessionId, prompt:[{type:'text',
// text}]} -> {stopReason}; session/cancel is a notification{sessionId};
// agent->client session/request_permission{sessionId, options:[{optionId,
// kind:'allow_once'|'allow_always'|'reject_once'|..., name}], toolCall:
// {toolCallId, title, kind, content, locations, rawInput}}, optionId a
// ToolConfirmationOutcome value (proceed_once / proceed_always /
// proceed_always_and_save / cancel), answered {outcome:{outcome:'selected',
// optionId}} or {outcome:{outcome:'cancelled'}}; session/update
// notifications{sessionId, update:{sessionUpdate:'agent_message_chunk'|
// 'agent_thought_chunk'|'tool_call'|'tool_call_update'|'usage_update'|
// 'plan'|..., content:{type:'text',text}, toolCallId, title, kind, status,
// rawInput, rawOutput}} (normalizeAcp below). A quota death is still 429
// RESOURCE_EXHAUSTED / quota wording / IneligibleTierError (isQuotaError).
// Skills are read from ~/.agents/skills, so the existing sync serves Gemini
// as it serves Codex/Copilot.
//
// Said plainly, because the copy must not promise what is not there: the free
// personal account (and Google AI Pro / Ultra) moved to Antigravity on 2026-06-18, so Gemini CLI now
// needs Code Assist Standard/Enterprise or a paid API key / Vertex. Nothing
// here (or on the page) calls it free.
//
// The prompt travels in the session/prompt params, never argv (the
// Codex/Copilot rule: on Windows the npm install is gemini.cmd through
// cmd.exe, whose quoting would mangle user text). UNVERIFIED against a real
// CLI (2026-12-21, none on this machine): the whole ACP round, old session
// ids under session/load, and the exact optionIds a real request carries.
// Parsing is defensive either way: unknown updates show as a tool/status
// line instead of vanishing, and usage that is not reported stays unknown.
//
// normalize() below is the old stream-json reader, kept until lib/chat.js
// finishes moving to ACP (and its tests with it); new turns go through
// normalizeAcp.
const Codex = require('./codex');   // the CLI search, spawn options, string cap and skills sync are shared

const BIN = process.env.SESSION_BOARD_GEMINI || 'gemini';
// No full stop at the end, as Codex's hint: the page joins its next sentence on.
const INSTALL_HINT = '這台電腦還沒裝 Gemini CLI。安裝：npm install -g @google/gemini-cli，裝好後回看板，到 設定 →「帳號」登入 Gemini（需要 Code Assist Standard／Enterprise，或付費 API key／Vertex；個人的 Google 帳號，不管免費、Google AI Pro 還是 Ultra，都已不能用 Gemini CLI）';
// Not signed in (2026-12-26, measured on Gemini CLI 0.74.1): session/new answers "Gemini API key is missing or not
// configured." when no sign-in was ever made; when its settings name the Google sign-in and the credentials are gone
// it starts that sign-in instead and, with NO_BROWSER set, prints the address and waits for a code on its input.
// Either way the turn cannot run, and the place to sign in is the board's own (lib/geminilogin.js).
const SIGN_IN_HINT = 'Gemini 還沒登入：到 設定 →「帳號」在 Gemini 那一列按「登入」（用 API key 的方案沒有這顆，照那一列寫的把金鑰放好），再把訊息送一次';
const signedOutError = (text) => /API key is missing or not configured/i.test(String(text || ''));
// Google's own sentence for an account it will not serve in Gemini CLI. Measured 2026-12-27 (0.74.1, Windows,
// `authenticate` with the Google sign-in Gemini had kept from a refused try that day - it answered in three seconds, with no address):
//   This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please
//   migrate to the Antigravity suite of products: https://antigravity.google
//   (blank line)
//   If you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or
//   GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/...
// One sentence for two accounts: a personal one (free, Google AI Pro, Ultra - not served since 2026-06-18, no
// project makes it work) and a company one with no project given (the project is what it lacks). Which of the two
// it is the board cannot tell, so both are said - by the sign-in (lib/geminilogin.js whyNot), by the look at whether
// a conversation opens (lib/whoami.js, through whyNot) and by a turn (lib/chat.js, REFUSED_HINT). Known by either
// half of its first paragraph: the board once showed it cut at 200 characters.
const refusedAccount = (text) => /no longer supported for Gemini Code Assist for individuals|migrate to the Antigravity/i.test(String(text || ''));
// No full stop at the end, as the other hints. Both ways on are in the sentence itself: it names no button of the
// settings (the 登入 of a Gemini line is there only while that line reads signed out - review 2026-12-27).
const REFUSED_HINT = 'Google 沒讓這個帳號用 Gemini CLI。個人的 Google 帳號（免費、Google AI Pro、Ultra）已經不能用，改用「Antigravity」方案（到 設定 →「帳號」加入，用同一個 Google 帳號登入）或「Gemini · API key」方案；公司或學校的帳號要指定 Google Cloud 專案，到 設定 →「帳號」重新登入 Gemini 並填專案 ID。處理好再把訊息送一次';
const asksSignIn = (line) => /Please visit the following URL to authorize|Enter the authorization code/i.test(String(line || ''));

function findGemini(env = process.env, platform = process.platform, home) { return Codex.findBin(BIN, env, platform, home); }
const spawnPlan = Codex.spawnPlan;

// One turn's argv: ACP, plus --skip-trust in every case (the user picked
// this folder on the board, and a trust prompt would only hang the run) and
// the model when one is stored. Everything the old stream-json argv carried
// - approval mode, resume id - travels in the JSON-RPC params below, where
// an ordinary turn simply omits the mode and Gemini's own settings decide.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;   // a stored session id, checked before it is sent back, as Codex's thread id
function argsFor(o = {}) {
  const args = ['--acp', '--skip-trust'];
  if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) args.push('-m', o.model);
  return args;
}

// initialize params (header): protocol 1, no fs/terminal offered - Gemini
// reads and writes with its own tools under its own authorization modes,
// and a board-side fs would be a second, uncarded path to the disk.
function initializeParams() {
  return {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'session-board', title: 'Session Board', version: '1' },
  };
}

// session/new params, or session/load's when a stored session id is given
// and passes the check - the caller picks the method by whether sessionId
// came back in the params, and falls back to session/new when load fails
// (an id from the old stream-json runs may not load, header). mcpServers is
function sessionParams(o = {}) {
  // mcpServers: Gemini reads its own settings' servers; the board adds only
  // its collaboration messaging tool for a member (lib/collabrelay.js),
  // session-only, never written into Gemini's settings.json.
  const p = { cwd: String(o.cwd || ''), mcpServers: o.mcpEntry ? require('./collabrelay').geminiServers(o.mcpEntry) : [] };
  if (o.sessionId && SESSION_ID.test(String(o.sessionId))) p.sessionId = String(o.sessionId);
  return p;
}

// Authorization is Gemini's own (header): an ordinary turn sets no mode, so
// Gemini's settings (general.defaultApprovalMode, or its own default)
// decide. Only board-owned conversations get session/set_mode: the
// integration conversation plan (read-only), smoke verification and an
// opted-in bypass yolo (whole-machine, as every provider's 全部不問 is).
// Anything else is null - no caller widens a turn by passing a mode.
function modeFor(access) {
  if (access === 'full') return 'yolo';
  if (access === 'read-only') return 'plan';
  return null;
}
function setModeParams(o = {}) {
  const modeId = modeFor(o.access);
  return modeId ? { sessionId: String(o.sessionId || ''), modeId } : null;
}

// session/prompt params: the prompt as content blocks, in the params, never
// argv (header).
function promptParams(o = {}) {
  const prompt = [{ type: 'text', text: String(o.text || '') }];
  // Native image input (2026-12-21): ACP promptCapabilities.image, the
  // picture rides as an image block, never a path for Gemini to go read.
  for (const img of Array.isArray(o.images) ? o.images : []) {
    if (img && typeof img.data === 'string' && img.data && typeof img.mimeType === 'string')
      prompt.push({ type: 'image', data: img.data, mimeType: img.mimeType });
  }
  return { sessionId: String(o.sessionId || ''), prompt };
}
// session/cancel notification params: stop asks Gemini to end the turn; the
// prompt request then resolves with stopReason 'cancelled'.
function cancelParams(o = {}) {
  return { sessionId: String(o.sessionId || '') };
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
  web_fetch: 'WebFetch', google_web_search: 'WebSearch', save_memory: 'Memory', activate_skill: 'Skill',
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
    if (id.startsWith('\0')) continue;   // internal marks (accumulated text, thought), not tools
    if (was && was.acp) out.push(acpToolLine(id, was, false));
    else out.push({ type: 'tool', useId: id, tool: TOOL_WORD[was.name] || was.name || 'tool', text: toolText(was.args), detail: '' });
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
        out.push({ type: 'tool-start', useId: id, tool: TOOL_WORD[name] || name || 'tool', rawTool: name,
          toolInput: e.parameters && typeof e.parameters === 'object' ? e.parameters : {}, text: toolText(e.parameters), detail: '' });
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

// --- ACP: the authorization card and session/update normalization --------

// ACP tool kind -> the board's tool words (the page's icons/labels know the
// Claude ones). 'other'/unknown falls back to the title Gemini sent.
const ACP_KIND_WORD = {
  execute: 'Bash', read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit',
  search: 'Grep', fetch: 'WebFetch',
};
function acpToolWord(tc) {
  const t = tc && typeof tc === 'object' ? tc : {};
  // activate_skill is Gemini's own skill tool (its name argument is the
  // skill): a Skill step as Claude's is, whatever kind rides along
  if (str(t.title, 80) === 'activate_skill') return 'Skill';
  return ACP_KIND_WORD[t.kind] || TOOL_WORD[str(t.title, 80)] || str(t.title, 80) || 'tool';
}
// A command shown on a card, capped - and the cap said, so a truncated
// command is never approved as if it were whole (as lib/codex.js draws it).
const shownCmd = (v, n = 2000) => {
  const t = typeof v === 'string' ? v : '';
  return t.length > n ? t.slice(0, n) + '\n（指令太長，後面省略了 ' + (t.length - n) + ' 個字，卡上看不到全部）' : t;
};
// What a diff content block does, per file: path, lines added/removed
// counted from the old/new text Gemini sent.
function diffSummary(content) {
  return (Array.isArray(content) ? content : []).filter((b) => b && b.type === 'diff' && b.path).map((b) => {
    const count = (s) => (typeof s === 'string' && s ? s.replace(/\n$/, '').split('\n').length : 0);
    return str(b.path, 300) + '（+' + count(b.newText) + ' −' + count(b.oldText) + ' 行）';
  }).join('\n').slice(0, 2000);
}
function contentText(content) {
  return (Array.isArray(content) ? content : [])
    .map((b) => (b && b.type === 'content' && b.content && b.content.type === 'text' ? str(b.content.text, 2000) : ''))
    .filter(Boolean).join('\n').slice(0, 2000);
}
const locationsText = (locations) => (Array.isArray(locations) ? locations : [])
  .map((l) => (l && l.path ? str(l.path, 300) + (l.line ? ':' + l.line : '') : '')).filter(Boolean).join('、').slice(0, 300);

// The options of one request_permission, sorted into the board's scopes.
// Only what Gemini offered is ever on the card, and only what it offered is
// ever answered: once is an allow_once option, session is Gemini's own
// proceed_always (an unknown allow_always id is not guessed into a
// this-conversation scope - it could be the one that saves, red-blue
// 2026-12-22), rule proceed_always_and_save itself (written into
// Gemini's own settings - the label says so).
function permissionOptions(params) {
  const p = params && typeof params === 'object' ? params : {};
  const options = (Array.isArray(p.options) ? p.options : [])
    .filter((o) => o && typeof o.optionId === 'string' && o.optionId);
  // kind and optionId must agree (red-blue 2026-12-22): an allow_once whose
  // id is proceed_always_and_save would make 本次授權 permanent, and a
  // reject_once whose id is proceed_once would make 拒絕 approve. A
  // contradictory option is not offered at all, never reinterpreted wider.
  const allowId = (o) => o.optionId !== 'cancel' && !o.optionId.startsWith('reject');
  return {
    once: options.find((o) => o.kind === 'allow_once' && allowId(o) && o.optionId !== 'proceed_always' && o.optionId !== 'proceed_always_and_save'),
    session: options.find((o) => o.kind === 'allow_always' && allowId(o) && o.optionId === 'proceed_always'),
    rule: options.find((o) => o.optionId === 'proceed_always_and_save' && o.kind !== 'reject_once' && o.kind !== 'reject_always'),
    reject: options.find((o) => o.kind === 'reject_once' && !o.optionId.startsWith('proceed')) || options.find((o) => o.optionId === 'cancel' && o.kind !== 'allow_once' && o.kind !== 'allow_always'),
  };
}

// The authorization card for one session/request_permission (2026-12-21),
// the same shape Codex's approvalCard returns: what Gemini wants to do, in
// plain words, and the scopes Gemini itself offers. The board never widens
// a scope the user did not pick, and never offers one Gemini did not.
function approvalCard(params) {
  const p = params && typeof params === 'object' ? params : {};
  const tc = p.toolCall && typeof p.toolCall === 'object' ? p.toolCall : {};
  const offered = permissionOptions(p);
  const scopes = [];
  // worded as Claude Code's own permission prompt (Yes / Yes, and don't ask again for: … / No)
  if (offered.once) scopes.push({ id: 'once', label: '是', note: '只放行這一步，下次同樣的動作還會再問。' });
  if (offered.session) scopes.push({ id: 'session', label: '是，這次對話都不要再問', note: '這個對話之後同類動作不再問，別的對話照常問。' });
  if (offered.rule) scopes.push({ id: 'rule', label: '是，之後不要再問：同類動作（寫入 Gemini 設定）', note: '寫入 Gemini 設定，別的對話也算。' });
  const args = tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {};
  const parts = [];
  const title = str(tc.title, 300);
  if (title && title !== acpToolWord(tc)) parts.push(title);
  if (typeof args.command === 'string' && args.command) parts.push(shownCmd(args.command));
  else if (toolText(args)) parts.push(toolText(args));
  const diff = diffSummary(tc.content);
  if (diff) parts.push(diff);
  const where = locationsText(tc.locations);
  // nothing readable yet: the raw input itself, capped - approving blind is
  // worse than approving a JSON blob
  if (!parts.length && Object.keys(args).length) {
    try { parts.push(shownCmd(JSON.stringify(args), 1000)); } catch (e) {}
  }
  return { tool: acpToolWord(tc), text: parts.join('\n') || 'Gemini 想做一個動作', where: where && !parts.some((x) => x.includes(where)) ? where : '', scopes };
}

// The JSON-RPC result answering one request_permission. choice is a scope
// id from approvalCard, or 'deny'. A scope Gemini did not offer falls back
// to 'once' - never wider than what was on the card; when even once was not
// offered, the answer is cancelled rather than a wider allow the user never
// saw. Deny picks Gemini's reject/cancel option when it offered one, never
// a reject_always (that would refuse more than this step), else cancelled.
function approvalDecision(params, choice) {
  const offered = permissionOptions(params);
  const selected = (o) => ({ outcome: { outcome: 'selected', optionId: o.optionId } });
  const cancelled = { outcome: { outcome: 'cancelled' } };
  if (choice === 'deny') return offered.reject ? selected(offered.reject) : cancelled;
  // 'full' is board policy for a 全部不問 turn, not a user pick: once only.
  // A session or saved-rule grant would outlive the turn - the Gemini session
  // is resumed turn after turn - and keep allowing after 全部不問 is
  // cancelled (review 2026-12-22); with no once offered the step is
  // cancelled, and the caller says so (chat.js), never silently.
  if (choice === 'full') return offered.once ? selected(offered.once) : cancelled;
  if ((choice === 'once' || choice === 'session' || choice === 'rule') && offered[choice]) return selected(offered[choice]);
  return offered.once ? selected(offered.once) : cancelled;
}

// One finished (or flushed) ACP tool call as a board tool line.
function acpToolLine(id, e, failed, started) {
  const args = e.args && typeof e.args === 'object' ? e.args : {};
  let detail = contentText(e.content) || diffSummary(e.content);
  if (!detail && typeof e.rawOutput === 'string') detail = str(e.rawOutput, 2000);
  else if (!detail && e.rawOutput && typeof e.rawOutput === 'object') {
    detail = str(e.rawOutput.output || e.rawOutput.content || e.rawOutput.error, 2000);
  }
  detail = detail.trim();
  if (failed && !detail) detail = '失敗';
  const title = str(e.title, 300);
  // Background shells (Gemini CLI shell tool docs, 2026-12-22):
  // run_shell_command with is_background returns at launch, its result
  // naming the Background PIDs; list_background_processes /
  // read_background_output address them by pid. No exit event exists, so
  // the row ends when a later read/list result reports that pid finished -
  // until then it honestly stays listed as running.
  let bg;
  if (!started && args.is_background && !failed) {
    const m = detail.match(/Background PIDs?:?\s*(\d+)/i);
    bg = { id: 'gemini:' + (m ? m[1] : id), state: 'running' };
  } else if (!started && /background/.test(title) && args.pid != null && /\b(completed|exited|finished|terminated)\b/i.test(detail)) {
    bg = { id: 'gemini:' + str(String(args.pid), 80), state: 'completed' };
  }
  return {
    type: started ? 'tool-start' : 'tool', useId: id, tool: acpToolWord(e), rawTool: title || str(e.kind, 80) || 'tool',
    toolInput: args, toolFailed: !!failed,
    text: toolText(args) || locationsText(e.locations) || (title !== acpToolWord(e) ? title : ''),
    detail, ...(bg ? { bg } : {}),
  };
}
const THOUGHT_KEY = '\0thought';
// An ACP session/update -> board events (assistant / tool / thinking / plan
// as a tool line / usage-update), the normalize() contract for the ACP wire.
// `update` is the notification's params.update (the whole params is also
// accepted and unwrapped). pending is one Map per turn, shared with
// flushPending: message chunks accumulate and flush whole before the next
// tool, plan or turn end - a chunk is not a message - and a tool_call joins
// its tool_call_update so a tool is drawn once, with its outcome. Known
// bookkeeping updates (commands/mode/config/session info, the user's own
// words echoed or replayed by session/load) yield nothing; anything unknown
// becomes a tool line named by its kind, so a new CLI version's updates are
// seen, not swallowed.
function normalizeAcp(update, pending = new Map()) {
  const u = update && typeof update === 'object' && update.update && typeof update.update === 'object'
    ? update.update : update;
  if (!u || typeof u !== 'object' || typeof u.sessionUpdate !== 'string') return [];
  const out = [];
  switch (u.sessionUpdate) {
    case 'agent_message_chunk': {
      pending.delete(THOUGHT_KEY);
      const c = u.content && typeof u.content === 'object' ? u.content : {};
      const text = c.type === 'text' ? str(c.text, TEXT_MAX) : '';
      if (text) pending.set(TEXT_KEY, ((pending.get(TEXT_KEY) || '') + text).slice(0, TEXT_MAX));
      return [];
    }
    case 'agent_thought_chunk': {
      if (pending.get(THOUGHT_KEY)) return [];   // one thinking sign per stretch, not per chunk
      pending.set(THOUGHT_KEY, true);
      return [{ type: 'thinking' }];
    }
    case 'user_message_chunk':
    case 'available_commands_update':
    case 'current_mode_update':
    case 'config_option_update':
    case 'session_info_update':
      return [];
    case 'tool_call':
    case 'tool_call_update': {
      pending.delete(THOUGHT_KEY);
      const id = str(u.toolCallId, 80);
      const was = id ? pending.get(id) : null;
      // fields an update carries replace the stored ones; fields it omits stand
      const e = Object.assign({}, was, { acp: true });
      if (u.title !== undefined) e.title = u.title;
      if (u.kind !== undefined) e.kind = u.kind;
      if (u.rawInput !== undefined) e.args = u.rawInput;
      if (u.rawOutput !== undefined) e.rawOutput = u.rawOutput;
      if (Array.isArray(u.content) && u.content.length) e.content = u.content;
      if (Array.isArray(u.locations) && u.locations.length) e.locations = u.locations;
      const done = u.status === 'completed' || u.status === 'failed';
      if (!done) {
        if (u.sessionUpdate === 'tool_call') flushText(pending, out);   // text said before this tool lands before it, not merged with what follows
        if (id) {
          // the same id announced again while the earlier call never
          // reported back: drawn as it stands, not overwritten and lost
          if (was && u.sessionUpdate === 'tool_call') out.push(acpToolLine(id, was, false));
          pending.set(id, e);
          // the step appears when the tool starts, as Claude's does; its
          // completion updates the same step (chat.js joins by useId)
          if (u.sessionUpdate === 'tool_call') out.push(acpToolLine(id, e, false, true));
        }
        return out;
      }
      flushText(pending, out);   // text said before this tool lands before it
      if (id) pending.delete(id);
      out.push(acpToolLine(id, e, u.status === 'failed'));
      return out;
    }
    case 'usage_update': {
      // ACP usage is the context window's fill (used of size), not a token
      // bill: recorded as its own fact, never dressed as Gemini usage totals
      const used = typeof u.used === 'number' && Number.isFinite(u.used) && u.used >= 0 ? Math.round(u.used) : null;
      const size = typeof u.size === 'number' && Number.isFinite(u.size) && u.size > 0 ? Math.round(u.size) : null;
      if (used === null && size === null) return [];
      const ev = { type: 'usage-update', used, size };
      if (u.cost && typeof u.cost.amount === 'number' && Number.isFinite(u.cost.amount) && u.cost.amount >= 0) {
        ev.cost = { amount: u.cost.amount, currency: str(u.cost.currency, 10) };
      }
      return [ev];
    }
    case 'plan': {
      pending.delete(THOUGHT_KEY);
      flushText(pending, out);
      const mark = { completed: '✓ ', in_progress: '… ', pending: '○ ' };
      const text = (Array.isArray(u.entries) ? u.entries : [])
        .map((x) => (x && x.content ? (mark[x.status] || '○ ') + str(x.content, 300) : ''))
        .filter(Boolean).join('\n').slice(0, 2000);
      if (text) out.push({ type: 'tool', useId: '', tool: '計畫', text, detail: '' });
      return out;
    }
    default:
      flushText(pending, out);
      out.push({ type: 'tool', useId: '', tool: str(u.sessionUpdate, 80), text: str(u.title || u.name, 300), detail: '' });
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

module.exports = { BIN, INSTALL_HINT, SIGN_IN_HINT, REFUSED_HINT, signedOutError, refusedAccount, asksSignIn, findGemini, spawnPlan, argsFor, initializeParams, sessionParams, modeFor, setModeParams, promptParams, cancelParams, approvalCard, approvalDecision, normalizeAcp, normalize, flushPending, isQuotaError, syncSkills };
