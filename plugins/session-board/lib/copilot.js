'use strict';
// Copilot as the third provider (2026-12-11, stage 3 of the cross-provider plan), free plan first:
// nothing here assumes a paid plan and no model is ever chosen (--model is never passed), because
// Copilot Free only auto-selects its model; a Pro sign-in simply gets whatever it would get anyway.
//
// Since 2026-12-21 a turn runs the SDK's headless stdio server
// (`copilot --headless --no-auto-update --stdio`, verified against the
// github/copilot-sdk source that day) and speaks vscode-jsonrpc
// Content-Length framing over its stdin/stdout: ping, session.create /
// session.resume {workingDirectory, ...} -> {sessionId}, session.send
// {sessionId, prompt, attachments:[{type:'file', path}]}, and
// session.event notifications whose params carry sessionId plus the
// event {type, data} normalize() below already knew from the old
// --output-format=json JSONL (assistant.message, tool.execution_*,
// session.idle for the turn's end, session.error). The prompt travels
// inside the RPC, never argv: on Windows the npm install is copilot.cmd
// and runs through cmd.exe, whose quoting would mangle user text.
//
// Authorization is Copilot's own (2026-12-21, user: 「這邊應該沿用各家的
// 授權模式」): a permission.requested event carries {requestId,
// permissionRequest:{kind, fullCommandText, intention, fileName, diff,
// path, url, toolName, canOfferSessionApproval, ...}, resolvedByHook},
// the board shows its authorization card, and the decision goes back
// in-turn as session.permissions.handlePendingPermissionRequest
// {sessionId, requestId, result:{kind:'approve-once' |
// 'approve-for-session' | 'reject' | 'user-not-available'}}. No
// --allow-*/--deny-* argv flags are sent any more, for any access: what
// Copilot has already approved itself does not ask again, and what it
// asks about is the card. Board-owned conversations are answered by
// policy instead of a card (accessDecision below): full approves once,
// read-only approves read requests only and rejects everything else.
// There is no read-only permission mode to set - the SDK's modes are
// manual / assisted / allow-all - so the integration conversation is
// created in manual mode (sessionParams) to make every request surface
// for that rejection, rather than trusting the user's own mode not to
// have pre-approved a write. Parsing stays defensive: unknown events
// show as a tool/status line instead of vanishing, and usage that is
// not reported stays unknown, never invented.
const Codex = require('./codex');   // the CLI search, spawn options, string cap and skills sync are shared (2026-12-11)

const BIN = process.env.SESSION_BOARD_COPILOT || 'copilot';
// No full stop at the end, as Codex's hint (2026-12-11): the page joins its next sentence on.
const INSTALL_HINT = '這台電腦還沒裝 Copilot CLI。安裝：npm install -g @github/copilot，裝好後回看板，到 設定 →「帳號」登入 Copilot（免費版也可以）';
// A message sent while Copilot is signed out (measured 2026-12-27, GitHub Copilot CLI 1.0.129: session.create opens
// all the same, and the turn ends with session.error {errorType: 'authentication', errorCode: 'no_account', message:
// 'This session is not signed in.', remediation: 'sign_in'}): said as where to sign in, not in Copilot's English.
const SIGN_IN_HINT = 'Copilot 還沒登入：到 設定 →「帳號」在 Copilot 那一列按「登入」，再把訊息送一次';
const signedOutError = (d) => !!d && typeof d === 'object' && (d.remediation === 'sign_in' || (d.errorType === 'authentication' && d.errorCode === 'no_account'));

// Where the copilot executable is, or '' when it is not installed - Codex's PATH search, shared
// (lib/codex.js findBin over lib/pluginfit.js, including copilot.cmd on Windows; spawnPlan says how
// to start it without a shell mangling a path with spaces, 2026-12-11).
function findCopilot(env = process.env, platform = process.platform, home) { return Codex.findBin(BIN, env, platform, home); }
const spawnPlan = Codex.spawnPlan;

// One turn's argv: the headless stdio server, nothing else (2026-12-21).
// Access, session id and images used to ride argv (--allow-all,
// --resume=, --attachment=); they are RPC params and card policy now
// (sessionParams / sendParams / accessDecision), so an options object an
// old caller still passes changes nothing here. No --model ever (free
// plan auto-selects, above), and --no-auto-update so a turn never waits
// on the CLI updating itself.
function argsFor() { return ['--headless', '--no-auto-update', '--stdio']; }

// session.create / session.resume params (the caller picks the method by
// whether a stored session id is present, as Codex's threadParams).
// interaction.requestUserInput declares that this client answers
// userInput.request (the ask-user form). requestPermission: true declares
// that this client answers permission.requested - always sent, as the
// official SDK does on both create and resume (@github/copilot-sdk 1.0.34,
// dist/client.js). Measured 2026-12-22 against Copilot CLI 1.0.129:
// without it no permission.requested event comes at all and a file read
// fails within milliseconds as tool.execution_complete success:false,
// error {message:"Permission denied. The required approval was not
// received.", code:"denied"}; with it the read arrives as
// permission.requested (kind:'read') and runs once approved. Every access
// needs it: an ordinary turn for its card, read-only for accessDecision
// to get the chance to reject a non-read, full is unharmed. An ordinary
// turn sends no permission mode, so Copilot's own mode and saved
// approvals decide what asks; full sends 'allow-all' (全部不問 is
// whole-machine); read-only sends 'manual' - the
// strictest mode there is, there is no read-only one - so every request
// surfaces and accessDecision can reject the non-read kinds. A session
// id that is not shaped like one Copilot issued is dropped, never
// resumed or handed back as an option.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
function sessionParams(o = {}) {
  const p = { requestPermission: true, interaction: { requestUserInput: true } };
  // A collaboration member's board messaging tool (lib/collabrelay.js):
  // session-only mcpServers, never written into Copilot's own config.
  if (o.mcpEntry) p.mcpServers = require('./collabrelay').copilotServers(o.mcpEntry);
  if (o.sessionId && SESSION_ID.test(String(o.sessionId))) p.sessionId = String(o.sessionId);
  if (o.cwd) p.workingDirectory = String(o.cwd);
  if (o.access === 'read-only') p.permissions = { mode: 'manual' };
  if (o.access === 'full') p.permissions = { mode: 'allow-all' };   // 全部不問 is whole-machine, not policy on surfaced requests only (red-team 2026-12-21)
  return p;
}

// session.send params: the prompt as text, pictures as file attachments
// (native image input, 2026-12-18: the model sees the picture, the board
// never tells it to go read a path).
function sendParams(o = {}) {
  const p = { sessionId: String(o.sessionId || ''), prompt: String(o.text || '') };
  const files = (Array.isArray(o.images) ? o.images : []).filter((f) => typeof f === 'string' && f);
  if (files.length) p.attachments = files.map((path) => ({ type: 'file', path }));
  return p;
}

// vscode-jsonrpc framing: `Content-Length: <bytes>\r\n\r\n<json>`.
// frame() encodes one message; parseFrame() takes whatever chunk of the
// stream has arrived (a Buffer, or a string read as utf8) and returns
// {messages, rest, error?} - every whole message in it, the incomplete
// tail to prepend to the next chunk, and an error string when the
// stream is desynced. A bad header (no Content-Length, a non-numeric or
// absurd one, a duplicate) cannot be resynced reliably - the bytes
// after it could be a body that happens to contain a header - so it is
// reported and the whole buffer dropped; the caller ends the turn
// rather than guessing. A body that is not JSON keeps its framing, so
// only that message is skipped (and reported), the next frame parses.
const MAX_FRAME = 64 * 1024 * 1024;   // a message bigger than this is a desync, not a reply
function frame(msg) {
  const body = Buffer.from(typeof msg === 'string' ? msg : JSON.stringify(msg), 'utf8');
  return Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii'), body]);
}
function parseFrame(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf == null ? '' : buf), 'utf8');
  const messages = [];
  let error = '';
  while (b.length) {
    const crlf = b.indexOf('\r\n\r\n'), lf = b.indexOf('\n\n');
    const headEnd = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf : lf;
    if (headEnd < 0) {
      if (b.length > 8192) { error = 'Copilot 的訊息標頭太長，連線已不同步'; b = Buffer.alloc(0); }
      break;   // header still arriving (or the error above): rest is what is left
    }
    const sep = b[headEnd] === 13 ? 4 : 2;
    const lengths = b.slice(0, headEnd).toString('ascii').split(/\r?\n/)
      .map((line) => /^content-length\s*:\s*(.*?)\s*$/i.exec(line)).filter(Boolean).map((m) => m[1]);
    if (lengths.length !== 1 || !/^\d+$/.test(lengths[0]) || Number(lengths[0]) > MAX_FRAME) {
      error = 'Copilot 的訊息標頭壞了（Content-Length: ' + (lengths.join(', ') || '缺') + '），連線已不同步';
      b = Buffer.alloc(0);
      break;
    }
    const start = headEnd + sep, len = Number(lengths[0]);
    if (b.length < start + len) break;   // body still arriving
    try { messages.push(JSON.parse(b.slice(start, start + len).toString('utf8'))); }
    catch (e) { error = 'Copilot 送來一則不是 JSON 的訊息，已略過'; }
    b = b.slice(start + len);
  }
  return error ? { messages, rest: b, error } : { messages, rest: b };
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
// skill name -> unpaired draws this turn: + drawn by the skill tool, - by skill.invoked
// The steps the board approved by its own rule this turn (toolCallIds), kept
// beside the starts in the same per-turn map: noteBoardOk records one when the
// board answers a permission request, the step's completion carries it.
const boardOkSet = (pending) => { if (!(pending.get('__boardOk') instanceof Set)) pending.set('__boardOk', new Set()); return pending.get('__boardOk'); };
function noteBoardOk(pending, req) { const id = str(req && req.toolCallId, 80); if (id && pending) boardOkSet(pending).add(id); return id; }
const skillPairs = (pending) => { if (!(pending.get('__skills') instanceof Map)) pending.set('__skills', new Map()); return pending.get('__skills'); };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

// Copilot's tool names -> the board's tool words (the page's icons/labels know the Claude ones).
const TOOL_WORD = { bash: 'Bash', powershell: 'Bash', shell: 'Bash', view: 'Read', read: 'Read', edit: 'Edit', create: 'Write', write: 'Write', apply_patch: 'Edit', grep: 'Grep', rg: 'Grep', glob: 'Glob', web_fetch: 'WebFetch', web_search: 'WebSearch', skill: 'Skill', task: 'Task', ask_user: 'AskUserQuestion' };
function toolText(name, a) {
  if (!a || typeof a !== 'object') return '';
  return str(a.command || a.path || a.file_path || a.pattern || a.query || a.url || a.description || a.prompt || a.name, 300);
}

// A Copilot session event (the {type, data} inside a session.event
// notification, unwrapped by the caller) -> board events (assistant /
// tool / error / result / thinking), plus {type:'session', sessionId}
// facts the caller records. `pending` joins a tool's start (name +
// arguments) to its completion (result), so a tool is drawn once, with
// its outcome - the caller keeps one Map per turn. Events the board has
// no use for are listed (QUIET) or ruled out by family (BOOKKEEPING,
// below); anything else unknown becomes a tool
// line named by its type, so a new CLI version's events are seen, not
// lost. permission.requested is NOT normalized: it is not a thing that
// happened, it is a question the caller answers with a card and
// handlePendingPermissionRequest, so here it (and its completion) yield
// nothing rather than a tool line.
const QUIET = new Set(['user.message', 'system.message', 'assistant.turn_end', 'assistant.message_delta', 'assistant.reasoning_delta', 'hook.start', 'hook.end', 'session.shutdown', 'session.truncation', 'permission.requested', 'permission.completed']);
// Copilot's own bookkeeping, by family not by name (2026-12-22): a turn
// over the wire (Copilot CLI 1.0.129) also sends 24-34 events nobody did -
// session.mcp_server_status_changed / _tools_loaded / mcp_servers_loaded /
// skills_loaded / tools_updated / title_changed / context_changed /
// managed_settings_resolved / auto_mode_resolved / usage_checkpoint /
// usage_record / tool_baseline, model.call_start / model_call_started /
// call_finished / call_final_result, commands.changed,
// pending_messages.modified, instruction.update, assistant.idle - and
// each used to become a tool line, because they carry no sessionId to be
// taken as a session fact. Not an act of the user or the model, so not
// drawn: the whole session.* / model.* / commands.* / pending_messages.* /
// instruction.* / sandbox.* / system.* / hook.* families (lifecycle,
// loading, billing, cache, model-call start/end, sandbox decisions,
// command list), assistant.* beyond the cases handled above (idle,
// intent, streaming), and tool.* beyond start/complete (streamed output
// such as tool.shell_output or partial results: the completion already
// carries the result, so the step is drawn once). Still drawn: anything
// whose type or status says it failed / errored / warned (a bookkeeping
// event that went wrong is worth a line, e.g. an MCP server status
// 'failed'), session.info - Copilot's message for a human to read -
// unless its infoType is a *guidance* note to the model, and every other
// family (subagent.*, skill.*, and families a later CLI adds): one line,
// not silence.
const BOOKKEEPING = /^(?:session|model|commands|pending_messages|instruction|sandbox|system|hook)\.|^assistant\.(?!message$|reasoning$|turn_start$|usage$|error$)|^tool\.(?!execution_start$|execution_complete$)/;
const LOOKS_WRONG = /(^|[._\s-])(error|errored|fail|failed|failure|warn|warned|warning|denied|rejected)([._\s-]|$)/i;   // whole words: 'no errors found' is not an error (red-blue 2026-12-24); a warning is still a line (PR #60 review)
function bookkeeping(type, d) {
  // an error carried in a field, not the type/status (review 2026-12-24:
  // hook.end with error, an MCP server that would not connect, a sandbox
  // decision denied all vanished): any of these words, in any field that
  // can carry them, is a line, not bookkeeping
  const fields = [d.status, d.outcome, d.decision, d.result, d.state, d.reason].filter((x) => typeof x === 'string').join(' ');
  if (d.error || LOOKS_WRONG.test(type) || LOOKS_WRONG.test(fields)) return false;
  if (type === 'session.info') return /guidance/i.test(String(d.infoType || '')) || !str(d.message, 300).trim();
  return BOOKKEEPING.test(type);
}
// A tool error is an object {message, code} on the wire (2026-12-22,
// "Permission denied. The required approval was not received.", code
// "denied"), or a bare string on older shapes: its words, never dropped.
const errText = (v) => {
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object') return '';
  const m = str(v.message, 2000), c = str(v.code, 80);
  return m && c && !m.includes(c) ? m + '（' + c + '）' : m || c;
};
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
      const args = d.arguments || d.args || {};
      if (id) pending.set(id, { name, args });
      if (!name) return [];
      // the skill tool and skill.invoked are the same act said twice; the
      // invoked event (below) is the step, so the tool call's start draws
      // nothing and its completion draws only if no invoked event came
      if (name === 'skill') return [];
      return [{ type: 'tool-start', useId: id, tool: TOOL_WORD[name] || name, rawTool: name,
        toolInput: args && typeof args === 'object' ? args : {}, text: toolText(name, args),
        detail: str(args && args.command, 4000) }];
    }
    case 'skill.invoked': {
      // Copilot's own signal a skill was taken up (SDK session events):
      // name + the SKILL.md path. Drawn as Claude's Skill step.
      const name = str(d.name, 80);
      if (!name) return [];
      // the skill tool and skill.invoked are one act said twice, in either
      // order: each one pairs with one of the other side, so a skill used
      // twice in a turn is still two steps (review 2026-12-22)
      const sk = skillPairs(pending);
      if ((sk.get(name) || 0) > 0) { sk.set(name, sk.get(name) - 1); return []; }   // the skill tool already drew it
      sk.set(name, (sk.get(name) || 0) - 1);
      return [{ type: 'tool', useId: '', tool: 'Skill', rawTool: 'skill', toolInput: { skill: name }, toolFailed: false, text: name, detail: str(d.path, 500) }];
    }
    case 'subagent.started': {
      const id = str(d.toolCallId || d.id, 80);
      const name = str(d.agentDisplayName || d.agentName, 80);
      // the task tool call carrying it already drew the step, and its
      // completion carries the result (review 2026-12-22)
      if (id && pending.get(id)) return [];
      if (id) pending.set(id, { name: 'task', args: { description: name }, subOnly: true });
      return [{ type: 'tool-start', useId: id, tool: 'Task', rawTool: 'task', toolInput: { description: name }, text: name, detail: '' }];
    }
    case 'subagent.completed':
    case 'subagent.failed': {
      const id = str(d.toolCallId || d.id, 80);
      const was = pending.get(id);
      if (was && !was.subOnly) { if (e.type === 'subagent.failed') was.subFailed = str(errText(d.error), 1000) || '子代理失敗'; return []; }   // the task tool's completion ends the step, with the result
      pending.delete(id);
      const name = str(d.agentDisplayName || d.agentName, 80);
      return [{ type: 'tool', useId: id, tool: 'Task', rawTool: 'task', toolInput: { description: name },
        toolFailed: e.type === 'subagent.failed', text: name, detail: str(errText(d.error), 1000) }];
    }
    case 'tool.execution_complete': {
      const id = str(d.toolCallId || d.id, 80), was = pending.get(id) || {};
      pending.delete(id);
      const name = was.name || str(d.toolName || d.name, 80) || 'tool';
      if (name === 'skill' && was.args) {
        const sn = str(was.args.name || was.args.skill, 80), sk = skillPairs(pending);
        if ((sk.get(sn) || 0) < 0) { sk.set(sn, sk.get(sn) + 1); return []; }   // skill.invoked already drew it
        sk.set(sn, (sk.get(sn) || 0) + 1);   // a later skill.invoked is the same act
      }
      const res = d.result && typeof d.result === 'object' ? d.result : {};
      const failed = d.success === false || res.success === false || !!d.error || !!res.error || (Number.isInteger(d.exitCode) && d.exitCode !== 0) || !!was.subFailed;
      // the user said no (review 2026-12-24: Copilot never set declined, so
      // a refused step was drawn red 失敗 and fed PostToolUseFailure, where
      // Codex's declined is not): its error code/message says so
      const errCode = String((d.error && d.error.code) || (res.error && res.error.code) || '');
      const declined = failed && (/^(denied|declined|rejected)$/i.test(errCode)
        || /approval was not received|user (?:declined|rejected|denied)|declined by/i.test(errText(d.error) + ' ' + errText(res.error)));   // not a bare 'permission denied': a real file-permission error is a failure (red-blue 2026-12-24)
      // the output, and on a failure the error's own words first (an
      // object {message, code}, 2026-12-22 - str() of it was '')
      const out = str(typeof d.result === 'string' ? d.result : res.content || res.output || d.output, 2000).trim();
      const err = str(errText(d.error) || errText(res.error) || was.subFailed, 2000).trim();
      const detail = str(failed && err && out && out !== err ? err + '\n' + out : out || err, 2000);
      // Background shells (Copilot CLI shell suite, 2026-12-22): bash /
      // powershell with mode:'async' (or detach) return at launch with a
      // shellId; a sync command still running at initial_wait moves to the
      // background the same way. read_*/stop_*/list_* address it by
      // shellId, and a finished shell's result ends "<shellId: N completed
      // with exit code X>". Listed with Claude's background commands.
      const a = was.args && typeof was.args === 'object' ? was.args : {};
      const sc = res.structuredContent && typeof res.structuredContent === 'object' ? res.structuredContent : {};
      const shellId = str(a.shellId || sc.shellId, 80);
      const doneMark = detail.match(/<shellId:\s*([^\s>]+) completed with exit code (-?\d+)>/);
      let bg;
      if ((name === 'bash' || name === 'powershell') && (a.mode === 'async' || a.detach || shellId) && !doneMark && !failed)
        bg = { id: 'copilot:' + (shellId || id), state: 'running' };
      else if (doneMark) bg = { id: 'copilot:' + doneMark[1], state: doneMark[2] === '0' ? 'completed' : 'failed' };
      else if (/^stop_(bash|powershell)$/.test(name) && shellId) bg = { id: 'copilot:' + shellId, state: 'killed' };
      // boardOk: the board approved this step by its own rule (accessDecision, option C) - said on its line
      const ok = boardOkSet(pending), boardOk = !!id && ok.has(id); if (id) ok.delete(id);
      return [{ type: 'tool', useId: id, tool: TOOL_WORD[name] || name, rawTool: name, toolInput: a, toolFailed: failed, ...(declined ? { declined: true } : {}), text: toolText(name, was.args), detail, ...(bg ? { bg } : {}), ...(boardOk ? { boardOk: true } : {}) }];
    }
    case 'assistant.usage':   // per model call, when a CLI version lets it through (some filter it out)
      return [{ type: 'usage', input: num(d.inputTokens) || 0, output: num(d.outputTokens) || 0, model: str(d.model, 60) || undefined }];
    case 'session.usage_info': {   // context-window fill, live (Copilot SDK usage docs, 2026-12-22)
      // a 0 limit is no limit reported, not a window of 0: null, so it
      // cannot wipe a real limit recorded earlier (red-blue 2026-12-22)
      const used = num(d.currentTokens), size = num(d.tokenLimit);
      const u2 = used === null ? null : Math.round(used), s2 = size ? Math.round(size) : null;
      return u2 !== null || s2 !== null ? [{ type: 'usage-update', used: u2, size: s2 }] : [];
    }
    case 'session.model_change': {   // auto-selection switched models mid-conversation: the info line must not keep the old one
      const model = str(d.selectedModel || d.model || d.newModel, 60);
      return model ? [{ type: 'model', model }] : [];
    }
    case 'session.compaction_complete':
      return [{ type: 'compaction' }];
    case 'session.warning':
    case 'warning': {
      // a warning event is a notice, not a failure (2026-12-19, as Codex's):
      // said once per conversation by lib/chat.js, never quota, never red
      const text = str(d.message || e.message || errText(d.error), 1000);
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
      if (signedOutError(d)) return [{ type: 'error', text: SIGN_IN_HINT, quotaExhausted: false }];
      const text = str(d.message || e.message || errText(d.error), 1000) || 'Copilot 出錯了';
      return [{ type: 'error', text, quotaExhausted: isQuotaError(text) }];
    }
    case 'session.idle': {
      // the turn is over (2026-12-21): the SDK's end-of-turn signal, in
      // the result shape the caller already counts. Idle reports no
      // usage, so credits/premiumRequests stay unknown (null), and a
      // failure that preceded it was already its own session.error.
      const text = str(d.message || e.message || errText(d.error), 1000);
      return [{
        type: 'result', isError: !!text, text,
        sessionId: sid || undefined,
        credits: null, premiumRequests: null,
        quotaExhausted: !!text && isQuotaError(text),
      }];
    }
    case 'result': {
      // the old one-shot run's final record, kept defensively: sessionId + exitCode, usage with premiumRequests on older CLIs; AI
      // Credits figures, if a version reports them, are picked up defensively - absent is unknown
      const u = (e.usage && typeof e.usage === 'object' ? e.usage : d.usage && typeof d.usage === 'object' ? d.usage : {});
      const text = str(d.message || e.message || errText(d.error), 1000);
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
      if (QUIET.has(e.type) && !d.error && !LOOKS_WRONG.test([d.decision, d.outcome, d.status, d.result, d.state, d.reason].filter((x) => typeof x === 'string').join(' '))) return [];   // a quiet kind carrying an error is shown (review 2026-12-24)
      if (sid && e.type.startsWith('session.')) return [{ type: 'session', sessionId: sid }];
      if (bookkeeping(e.type, d)) return [];   // Copilot's own lifecycle, not a step (BOOKKEEPING above)
      // subagent.*, session.info, failures, kinds added later: one line, not silence
      return [{ type: 'tool', useId: '', tool: str(e.type, 80), text: str(d.message || errText(d.error) || d.name || d.serverName || d.model || d.selectedModel, 300), detail: '' }];
  }
}

// The authorization card for one permission.requested event (2026-12-21),
// in the shape Codex's approvalCard returns ({tool, text, scopes}): what
// Copilot wants to do, in plain words, and the scopes Copilot itself
// offers, worded as Claude Code's own permission prompt (Yes / Yes, and
// don't ask again / No) - 是 always, 是，這次對話都不要再問 only when the request says
// canOfferSessionApproval. The board never offers a scope Copilot did
// not, and approvalDecision never widens one the user did not pick.
// A command or diff shown on a card, capped - and the cap said, so a
// truncated command is never approved as if it were whole (as Codex's).
const shownText = (v, n = 2000) => {
  const t = typeof v === 'string' ? v : '';
  return t.length > n ? t.slice(0, n) + '\n（太長，後面省略了 ' + (t.length - n) + ' 個字，卡上看不到全部）' : t;
};
function approvalCard(req) {
  const r = req && typeof req === 'object' ? req : {};
  const scopes = [{ id: 'once', label: '是', note: '只放行這一步，下次同樣的動作還會再問。' }];
  if (r.canOfferSessionApproval === true) scopes.push({ id: 'session', label: '是，這次對話都不要再問', note: 'Copilot 記住這次的核准範圍，這個對話之後同類動作不再問。' });
  const intention = str(r.intention, 500);
  const notes = intention ? [intention] : [];
  const where = str(r.path || r.fileName, 500);
  switch (r.kind) {
    case 'shell': {
      const cmd = shownText(r.fullCommandText);
      return { tool: 'Bash', text: cmd || '執行一個指令', where, notes: intention && intention !== cmd ? notes : [], scopes };   // where: a path the request names rides along (review 2026-12-22)
    }
    case 'write': {
      const diff = shownText(r.diff);
      return { tool: diff ? 'Edit' : 'Write', text: diff || where || '寫入檔案', where: diff ? where : '', notes, scopes };
    }
    case 'read':
      return { tool: 'Read', text: where || '讀取檔案', notes, scopes };
    case 'url':
      return { tool: '連網', text: str(r.url, 1000) || '連到一個網址', notes, scopes };
    case 'memory':
      return { tool: '記憶', text: intention || where || '使用 Copilot 記憶', where: intention ? where : '', scopes };
    case 'mcp':
    case 'custom-tool':
    case 'hook': {
      const name = str(r.toolName, 200);
      return { tool: name || (r.kind === 'mcp' ? 'MCP' : r.kind === 'hook' ? 'Hook' : '工具'),
        text: intention || name || where || str(r.url, 1000) || '執行一個動作', where, notes: intention && name ? ['工具：' + name] : [], scopes };
    }
    default: {
      const name = str(r.toolName, 200), kind = str(r.kind, 80);
      const cmd = shownText(r.fullCommandText);
      // where/intention ride along as on every other kind - an unknown
      // kind is not a reason to approve without seeing them
      return { tool: name || kind || '工具',
        text: cmd || intention || where || str(r.url, 1000) || name || '執行一個動作',
        where: cmd || intention ? where : '', notes: cmd && intention ? notes : [], scopes };
    }
  }
}

// The result answering one pending permission request, for
// session.permissions.handlePendingPermissionRequest. choice is a scope
// id from approvalCard, 'deny', or 'unavailable' (nobody could be asked).
// 'session' the request did not offer falls back to 'once' - never wider
// than what was on the card - and a choice nobody recognizes is a
// rejection, not an approval a bug talked the board into.
function approvalDecision(choice, req) {
  if (choice === 'once') return { kind: 'approve-once' };
  if (choice === 'session') return { kind: req && req.canOfferSessionApproval === true ? 'approve-for-session' : 'approve-once' };
  if (choice === 'unavailable' || choice === 'user-not-available') return { kind: 'user-not-available' };
  return { kind: 'reject' };   // 'deny', and anything unrecognized
}

// Board-owned conversations answer by policy, never a card owed to
// nobody (2026-12-21): full (smoke verification, an opted-in bypass)
// approves once - never for the session, a policy is not a user picking
// a wider scope - and read-only (the integration conversation) approves
// read requests only, rejecting shell/write/url/memory/mcp/custom-tool/
// hook and anything unknown. That rejection is the read-only guarantee:
// no permission mode says read-only (sessionParams), so a request that
// is not a read must not run. An ordinary turn (access '') is answered by
// the board for the safe kinds only (autoApproves below, option C
// 2026-12-22) and returns null for everything else: the user gets the card.
// Copilot's shell tools (the shell itself and the ones that write to a running one): broad on purpose -
// a name taken for a shell only ever costs a card later in the turn
function isShellTool(name) { return typeof name === 'string' && /powershell|pwsh|bash|zsh|shell|\bsh\b|cmd|terminal/i.test(name); }
// A shell step the board approved leaves the shell where it was only when its command is one known not to
// move it (review 2026-12-23 round 4): Copilot's readOnly means "changes no file", not "stays put", and the
// ways to change folder cannot be listed (cd, sl, pushd, chdir, functions...). So a list of commands that
// read and never move; anything else the board approved counts as having moved the shell.
const STAYS = new Set(['get-content', 'gc', 'cat', 'type', 'get-childitem', 'gci', 'ls', 'dir', 'select-string', 'sls',
  'get-item', 'gi', 'test-path', 'measure-object', 'get-date', 'get-location', 'gl', 'pwd', 'resolve-path', 'rvpa',
  'git', 'rg', 'grep', 'findstr', 'head', 'tail', 'wc', 'echo', 'printf', 'write-output', 'get-filehash', 'file', 'stat', 'find',
  'whoami', 'hostname', 'basename', 'dirname', 'realpath', 'readlink', 'du', 'df', 'test', 'true', 'false', 'get-process', 'get-host']);
function keepsShellPlace(req) {
  if (!obj(req) || req.kind !== 'shell') return false;
  const cmds = Array.isArray(req.commands) ? req.commands : [], segs = Array.isArray(req.commandSegments) ? req.commandSegments : [];
  if (cmds.length !== 1 || segs.length !== 1) return false;
  const name = (x) => (typeof x === 'string' ? x.toLowerCase().replace(/\.exe$/, '') : '');
  const a = name(obj(cmds[0]) && cmds[0].identifier), b = name(obj(segs[0]) && segs[0].identifier);
  return !!a && a === b && STAYS.has(a.split(' ')[0]);   // 'git log' too, as shellTextSafe reads it (PR #60 review: approved, then counted as having moved the shell)
}
function accessDecision(access, req, o = {}) {
  if (access === 'full') return { kind: 'approve-once' };
  if (access === 'read-only') return { kind: req && req.kind === 'read' ? 'approve-once' : 'reject' };
  if (!access && autoApproves(req, o.cwd, o.platform, { shellMoved: !!o.shellMoved })) return { kind: 'approve-once', board: true };
  return null;
}

// An ordinary Copilot conversation's board auto-approval (2026-12-22, user's
// option C: 一直跳卡不像 Claude): approve-once - never for the session - for
// a read inside the conversation's folder, a read-only shell command whose
// paths all stay inside it, and a write inside it. Everything else, and
// anything the board cannot tell, is the card.
//
// An allow-list on every level, failing to the card (security reviews
// 2026-12-23). The first version listed the dangerous fields it knew and
// trusted the rest (`echo hi > ..\out.txt` was approved); the second still
// let a missing field pass and resolved paths before judging them (a link
// plus .. on Mac read outside; a \\host\share path made the board itself
// open a network connection). Now:
// - the request's own fields: every one must be a field the board knows for
//   its kind (KNOWN below, recorded from the real Copilot CLI 1.0.129), and
//   every field that carries a risk must be there with a value the board
//   accepts. A field Copilot adds later, or one it leaves out, is the card.
// - a path: judged as text first (pathPlace), nothing touched on disk or the
//   network until the text is a plain path below the folder.
// Limits, said plainly: possiblePaths is Copilot's own guess at the paths a
// command touches - a path it does not list (an option-glued path, a path
// built inside a program) is not seen; Copilot's own readOnly is still the
// judgment of what a command does (git log runs a pager a local .git/config
// names); a hard link inside the folder to a file outside looks like a file
// inside. The board only narrows what Copilot already calls safe.
const INFO = ['intention', 'toolCallId', 'canOfferSessionApproval'];   // describe the request, carry no risk
const KNOWN = {
  read: ['kind', 'path', ...INFO],
  write: ['kind', 'fileName', 'fileEdits', 'diff', 'newFileContents', ...INFO],
  shell: ['kind', 'fullCommandText', 'shellType', 'commands', 'commandSegments', 'possiblePaths', 'possibleUrls',
    'hasParseErrors', 'hasWriteFileRedirection', 'readOnly', ...INFO],
};
const CMD_KEYS = ['identifier', 'readOnly', 'allowMatchIdentifier'];
const SEG_KEYS = ['identifier', 'fullCommandText', 'allowMatchIdentifier', 'staticTokens', 'hasUnboundExecutableContent', 'workingDirectory'];
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const onlyKeys = (x, keys) => obj(x) && Object.keys(x).every((k) => keys.includes(k));
// The command itself, not only Copilot's readOnly/possiblePaths (review
// 2026-12-24: rg --pre=./evil.sh, git -C /tmp log and cat $HOME/.ssh/id_rsa
// all came back auto-approved - possiblePaths was empty for the last, and
// readOnly is Copilot's classifier, which can miss an executable flag).
// Only a command known to read and stay put (STAYS), named plainly, with
// no expansion, no chaining, no executable/config flag, no sensitive name
// and no path token that leaves the folder: anything else is the card.
const EXEC_FLAG = /^--(pre|pre-glob|exec|execdir|git-dir|work-tree|exec-path|config-env|pager|paginate|output|open-files-in-pager|hostname-bin|upload-pack|receive-pack|ext-cmd|ext-diff|textconv|show-signature|search-zip|editor|browser|helper|command|shell|invoke|load|require|import|plugin|extension|open|edit|hidden|no-ignore|follow|recursive|recurse)(=|$)|^-exec(dir)?$|^-ok(dir)?$|^-fprint0?$/i;
const SENSITIVE = /(^|[\\/=:.'"\s])(\.ssh|\.aws|\.gnupg|\.npmrc|\.claude|\.git)([\\/.\s'"]|$)|(^|[\\/=:])[^\\/]*\.env(\.|$)|id_(rsa|ed25519|ecdsa|dsa)\b|credentials/i;
const LIST_FLAG = /^-(path|literalpath|name|file|directory|filter|include|exclude|l|1)$/i;
function shellTextSafe(r, seg, cwd, platform, o = {}) {
  const name = (x) => (typeof x === 'string' ? x.toLowerCase().replace(/\.exe$/, '') : '');
  const id = name(r.commands[0] && r.commands[0].identifier).split(' ')[0];   // 'git log' is how Copilot names it
  if (!id || id !== name(seg.identifier).split(' ')[0] || !STAYS.has(id)) return false;
  const text = r.fullCommandText, segText = seg.fullCommandText;
  if (typeof text !== 'string' || !text.trim() || typeof segText !== 'string' || !segText.trim()) return false;
  if (/[$`%\n\r;|<>*&?{}\[\]()!]/.test(text) || /[$`%\n\r;|<>*&?{}\[\]()!]/.test(segText) || /~[\\/]/.test(text)) return false;   // expansion, glob, chaining, subexpression, redirection: the card
  const toks = seg.staticTokens;
  if (!toks.length || toks.some((t) => typeof t !== 'string' || !t)) return false;
  if (/[\\/]/.test(toks[0]) || toks[0].startsWith('.') || name(toks[0]) !== id) return false;   // ./evil.sh named cat is not cat
  const wd = seg.workingDirectory;
  // an absolute path is judged from the conversation's folder, a relative one from where the command runs - and that is
  // no known place once the shell moved (PR #60 review: an absolute path inside the folder was the card from a subfolder)
  const abs = (x) => (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(x) : x.startsWith('/'));
  const placeOut = (x) => (abs(x) ? pathPlace(x, cwd, platform) === 'out' : !!o.shellMoved || pathPlace(x, wd, platform) === 'out');
  for (const t of toks.slice(1)) {
    if (/[$`%*?{}\[\]()&]/.test(t) || t.startsWith('~') || SENSITIVE.test(t) || EXEC_FLAG.test(t)) return false;
    if (/(^|[\\/])\.\.([\\/]|$)/.test(t)) return false;   // .. in a token, glued or not
    if (/^-(r|R|L|a|z)$/.test(t) && ['grep', 'rg', 'find', 'ls'].includes(id)) return false;   // recursive / follow links / hidden / search-zip
    if (/^-(recurse|force)$/i.test(t)) return false;
    // PowerShell takes any shortening of a parameter (gci -r, -Rec -Fo): when listing a folder, only the ones known to
    // stay on that level and leave hidden files out, written in full (PR #60 review)
    if (t.startsWith('-') && (['get-childitem', 'gci', 'dir'].includes(id) || (id === 'ls' && platform === 'win32')) && !LIST_FLAG.test(t)) return false;
    // the same flags written together or in full (PR #60 review: grep -r was the card, grep -rn and rg -uu were not)
    // up to a letter that takes a value: what is glued after that is the value (rg -tlua)
    if (id === 'grep' && (/^-[^-ABCDdefm]*[rRd]/.test(t) || /^--(r$|re$|rec|de|di)/.test(t))) return false;   // long ones too: GNU takes any shortening (--recurs)
    if (id === 'rg' && (/^-[^-ABCEMTdefgjmrt]*[uLz.]/.test(t) || /^--(unrestricted|no-ignore)/.test(t))) return false;
    if (id === 'ls' && (/^-[A-Za-z0-9]*[aARL]/.test(t) || /^--(a|r|d)/.test(t))) return false;
    if (t.startsWith('-')) {
      // a flag carrying a path, glued or with =: judged, never skipped
      const v = t.includes('=') ? t.slice(t.indexOf('=') + 1) : (/^-[A-Za-z]+[\\/]/.test(t) ? t.replace(/^-[A-Za-z]+/, '') : '');
      if (v && placeOut(v)) return false;
      if (!v && /[\\/]/.test(t)) return false;
      continue;
    }
    // every bare word is judged as a path from where the command runs
    // (red-blue 2026-12-24: a bare symlink name, an ADS name, a path in a
    // subfolder working directory all slipped past possiblePaths)
    if (placeOut(t)) return false;
  }
  if (id === 'hostname' && toks.length > 1) return false;   // hostname <name> sets it
  if (id === 'file' && toks.some((t) => t === '-C' || /^--co/.test(t))) return false;
  if (id === 'git') {
    const sub = toks.slice(1).find((t) => !t.startsWith('-'));
    if (!['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'describe', 'shortlog'].includes(sub || '')) return false;
    if (toks.some((t) => ['-C', '-c', '-p'].includes(t) || /^-[A-Za-z]*[Cc]/.test(t) || /^--paginate/.test(t))) return false;   // -C/-c move/configure, -p pages through a configured pager
  }
  // these list everything below, hidden files too, unless told not to (PR #60 review: du -a): find is always the card,
  // du only as a summary (-s, with the letters that shape the numbers), git without the files it does not track
  if (id === 'find') return false;
  if (id === 'du' && (!toks.some((t) => /^-[bchkm]*s/.test(t) || t === '--summarize') || toks.slice(1).some((t) => t.startsWith('-') && !/^(-[bchkms]+|--summarize|--human-readable)$/.test(t)))) return false;
  if (id === 'git' && ((toks.includes('ls-files') && toks.some((t) => /^(-[A-Za-z]*|--)[oi]/.test(t))) || (toks.includes('status') && toks.some((t) => /^--ignored/.test(t))))) return false;   // ls-files takes shortenings (--oth)
  return true;
}
function autoApproves(req, cwd, platform = process.platform, o = {}) {
  if (!platform) platform = process.platform;   // accessDecision passes o.platform, undefined outside tests
  const r = obj(req) ? req : null;
  if (!r || !Object.prototype.hasOwnProperty.call(KNOWN, r.kind) || !onlyKeys(r, KNOWN[r.kind])) return false;
  if (r.kind === 'read') return pathPlace(r.path, cwd, platform) !== 'out';
  if (r.kind === 'write') {
    // a patch can touch several files, and move one (before and after differ): every path it names is judged
    if (pathPlace(r.fileName, cwd, platform) !== 'in') return false;
    const e = r.fileEdits;
    if (!Array.isArray(e) || e.length === 0) return false;
    return e.every((x) => onlyKeys(x, ['before', 'after']) && (x.before || x.after)
      && ['before', 'after'].every((side) => x[side] === undefined || x[side] === null
        || (onlyKeys(x[side], ['path', 'content']) && pathPlace(x[side].path, cwd, platform) === 'in')));
  }
  // shell
  const cmds = r.commands, segs = r.commandSegments, paths = r.possiblePaths, urls = r.possibleUrls;
  if (r.hasParseErrors !== false || r.readOnly !== true || r.hasWriteFileRedirection !== false) return false;
  if (!Array.isArray(urls) || urls.length !== 0) return false;
  // one command, one segment (review 2026-12-23): a relative path is where the command runs, and a line of
  // several commands can move that (Set-Location sub; Get-Content link\x - through a link inside sub to
  // outside). The ways to change the place are too many to list; a chain is the card.
  if (!Array.isArray(cmds) || cmds.length !== 1 || !cmds.every((x) => onlyKeys(x, CMD_KEYS) && x.readOnly === true)) return false;
  if (!Array.isArray(segs) || segs.length !== 1) return false;
  const seg = segs[0];
  if (!onlyKeys(seg, SEG_KEYS) || seg.hasUnboundExecutableContent !== false || !Array.isArray(seg.staticTokens)) return false;
  // a relative path from the command's own working directory, an absolute one from the folder. The working
  // directory must itself be absolute (the real CLI always sends it so) and inside: a relative one names no
  // place to start from - the card, never the folder in its stead.
  if (!shellTextSafe(r, seg, cwd, platform, o)) return false;
  const abs = (x) => typeof x === 'string' && (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(x) : x.startsWith('/'));
  const wd = seg.workingDirectory;
  if (!abs(wd) || pathPlace(wd, cwd, platform) === 'out') return false;
  // the turn's shell moved by a step the board did not approve (chat.js shellMoved): workingDirectory is
  // what Copilot believes, not where the shell is - a relative path is the card from then on
  if (!Array.isArray(paths) || !paths.every((x) => typeof x === 'string'
    && (abs(x) || !o.shellMoved) && pathPlace(x, abs(x) ? cwd : wd, platform) !== 'out')) return false;
  return true;
}

// Whether a path lies inside folder (2026-12-22, judged as text first
// 2026-12-23): 'in' (inside), 'self' (the folder itself - a read or a
// command's path may name it, a write may not) or 'out'.
// 1. The text, before anything is touched: the folder must be an absolute
//    local path (a drive path on Windows, / elsewhere); the target, relative
//    or absolute, is split into names, and every name below the folder must
//    be a plain one. Out, for any of: .. (never resolved: on Mac and Linux a
//    link followed by .. goes where the text does not say); a name starting
//    with a dot (.git, .claude, .vscode, .env - what is written there runs or
//    is read later, outside any card; any case); a colon (Windows streams
//    a.txt:x, drive-relative C:x); trailing dot or space (Windows drops
//    them); a device name (CON, NUL, COM1, LPT1, AUX, PRN, CONIN$ - with or
//    without an extension, any case); characters a shell or Windows treats
//    specially ($ % ` ~ at the start, * ? < > | " and control characters);
//    a UNC or device path (\\host, \\?\, \\.\), another drive, a
//    path not under the folder as text. These are judged on every platform:
//    the stricter rule only ever costs a card.
// 2. Then the disk, only below the folder: the nearest part that exists put
//    through realpath, so a link or junction inside the folder that points
//    out is out, and a Windows short name (CLAUDE~1) is seen as what it is;
//    names below the folder compared again after that. Without case on
//    Windows, with case elsewhere (Mac's default volume has no case either -
//    the stricter compare only costs a card).
const DEVICE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$|clock\$)\s*(\..*)?$/i;   // CON .txt too: Windows drops the space (review 2026-12-24)
const plainName = (n) => !!n && n !== '..' && !n.startsWith('.') && !/[:*?<>|"\u0000-\u001f]/.test(n)
  && !/[. ]$/.test(n) && !DEVICE.test(n) && !/[$%`]/.test(n) && !/^~/.test(n);
function pathPlace(target, folder, platform = process.platform) {
  if (typeof target !== 'string' || !target || typeof folder !== 'string' || !folder) return 'out';
  const win = platform === 'win32';
  const P = win ? require('path').win32 : require('path').posix;
  const split = (x) => x.split(win ? /[\\/]+/ : /\/+/);
  // the folder: absolute, local
  if (win ? !/^[A-Za-z]:[\\/]/.test(folder) : !folder.startsWith('/')) return 'out';
  if (/[\u0000-\u001f]/.test(folder)) return 'out';
  const fParts = split(folder.slice(win ? 3 : 1)).filter((n) => n && n !== '.');
  if (fParts.includes('..')) return 'out';
  // the target, as text
  let names;
  const fold = (x) => (win ? x.toLowerCase() : x);
  // an absolute target is under the folder as text - the folder as given, or (a folder opened through a link,
  // a file named by its real path) the folder's own realpath: the folder is a local path, so following it is safe
  const bases = [fParts];
  if (platform === process.platform) {
    try {
      const rf = require('fs').realpathSync.native(folder);
      if (win ? /^[A-Za-z]:[\\/]/.test(rf) : rf.startsWith('/')) bases.push(split(rf.slice(win ? 3 : 1)).filter((n) => n && n !== '.'));
    } catch (e) { /* the folder is not there: the text alone */ }
  }
  const below = (tParts) => {
    for (const fp of bases) {
      if (tParts.length >= fp.length && fp.every((n, i) => fold(n) === fold(tParts[i]))) return tParts.slice(fp.length);
    }
    return null;
  };
  if (win ? /^[\\/]/.test(target) : false) return 'out';   // \\host, \\?\, \\.\, a path from the drive's root
  // Mac and Linux: a backslash is a name character to the file system, but PowerShell there takes it as a
  // separator (link\away.txt goes through link) - the board cannot tell which shell reads it: the card (Mac CI 2026-12-23)
  if (!win && target.includes('\\')) return 'out';
  if (win && /^[A-Za-z]:/.test(target)) {
    if (!/^[A-Za-z]:[\\/]/.test(target) || fold(target[0]) !== fold(folder[0])) return 'out';   // C:x, another drive
    names = below(split(target.slice(3)).filter((n) => n && n !== '.'));
    if (!names) return 'out';
  } else if (!win && target.startsWith('/')) {
    names = below(split(target.slice(1)).filter((n) => n && n !== '.'));
    if (!names) return 'out';
  } else {
    names = split(target).filter((n) => n && n !== '.');
  }
  if (!names.every(plainName)) return 'out';
  if (names.length === 0) return 'self';
  // the disk, below the folder only
  if (platform !== process.platform) return 'in';   // another platform's path (tests): nothing on disk to follow
  const fs = require('fs');
  try {
    const base = fs.realpathSync.native(folder);
    let at = P.join(folder, ...names); const rest = [];
    for (;;) {
      let here = false;   // lstat: a dangling link is there too, and realpath of it throws (the card); only a name that is not there walks up
      try { fs.lstatSync(at); here = true; } catch (e) { if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e; }
      if (here) { at = P.join(fs.realpathSync.native(at), ...rest.reverse()); break; }
      const up = P.dirname(at);
      if (up === at) return 'out';   // reached the root and nothing was there - not even the folder: the card
      rest.push(P.basename(at)); at = up;
    }
    const rel = P.relative(fold(base), fold(at));
    if (rel === '') return 'self';
    if (P.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + P.sep)) return 'out';
    if (!rel.split(P.sep).every(plainName)) return 'out';
    return 'in';
  } catch (e) { return 'out'; }
}
// A file inside folder (a write's target): not the folder itself.
function insideFolder(target, folder, platform = process.platform) {
  return pathPlace(target, folder, platform) === 'in';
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

module.exports = { BIN, INSTALL_HINT, SIGN_IN_HINT, signedOutError, findCopilot, spawnPlan, argsFor, sessionParams, sendParams, frame, parseFrame, approvalCard, approvalDecision, accessDecision, autoApproves, isShellTool, keepsShellPlace, insideFolder, pathPlace, noteBoardOk, normalize, isQuotaError, isQuotaWarning, syncSkills };
