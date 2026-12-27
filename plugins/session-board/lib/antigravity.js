'use strict';
// Antigravity as the fifth provider (asked 2026-12-27: Google turns a personal account away from Gemini CLI and
// sends it to Antigravity, and the board said "not supported" - "看板要支援啊"). Its CLI is `agy`.
//
// Measured 2026-12-27 on agy 1.6.4, Windows, signed out, no conversation sent:
//   where it is     Google's installer puts it in %LOCALAPPDATA%\agy\bin\agy.exe on Windows and in ~/.local/bin/agy
//                   elsewhere (read in its install.ps1 / install.sh), and on Windows says itself that the folder is
//                   not on PATH - so that folder is looked in after PATH (findAgy below).
//   signed in?      `agy login --status` ends 0 when signed in; signed out it ends 1 and prints
//                   "Error: not signed in; run 'agy.exe login' to sign in". No conversation is opened to know.
//   signing in      `agy login --no-browser` (lib/antigravitylogin.js);  signing out: `agy logout`.
//   conversations   `agy acp` speaks the protocol Gemini CLI does (ACP, NDJSON JSON-RPC 2.0 - lib/gemini.js header).
//
// Measured the same day SIGNED IN (the user signed in and said OK to short test messages; two turns were sent):
//   initialize      protocol 1, agentInfo {name: 'Antigravity ACP Server', version}, the authMethods ids Gemini has,
//                   agentCapabilities.loadSession.
//   session/new     {cwd, mcpServers: []} -> {sessionId (a UUID), models: {availableModels: [{modelId, name}],
//                   currentModelId: 'gemini-helium-high'}, modes: {currentModeId: 'default', availableModes: default |
//                   accept-edits | auto | plan}, configOptions: [...], _meta: {antigravity: {tier: {name: 'Antigravity
//                   Starter Quota', id: 'free-tier', upgradeUri}}}}. Signed out: -32000 "Authentication required".
//                   A stdio MCP server in mcpServers ({name, command, args, env: []}) was taken (the session opened;
//                   a call of its tool was NOT measured).
//   modes           NOT Gemini's: there is no 'yolo' and no 'auto_edit'. session/set_mode {sessionId, modeId} answers
//                   {} for 'plan' and 'default'; a made-up id: -32602 "Unknown mode: x". "Ask nothing" is a flag of the
//                   process, `agy acp --dangerously-skip-permissions` (taken: with it initialize and session/new answer as
//                   without; no turn was run with it).
//                   session/set_model {sessionId, modelId} answers {} too.
//   a turn          session/prompt {sessionId, prompt: [{type: 'text', text}]} -> {stopReason: 'end_turn', usage:
//                   {inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens}}.
//                   session/update notifications, in the order seen:
//                     available_commands_update {availableCommands: [...]}     about 35 KB, at every session start
//                     config_option_update {configOptions: [...]}              after set_model
//                     usage_update {used, size: 1048576}                       the context: tokens used of its size;
//                       the later one of a turn also carries _meta.antigravity.turnUsage {inputTokens, ...}
//                     session_info_update {title}                              the title agy gives the conversation
//                     agent_message_chunk {content: {type: 'text', text}, messageId: 'step-1'}
//                     tool_call {toolCallId, name: 'run_command', args: {CommandLine, ...}, status: 'in_progress',
//                       kind: 'execute', title: 'echo board-probe', rawInput: {...}}
//                     tool_call_update {the same keys, status: 'pending' | 'in_progress' | 'failed', rawOutput: '...'}
//   asking leave    session/request_permission {sessionId, toolCall: {...as tool_call, status: 'pending'}, options:
//                   [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}, {optionId: 'deny', name: 'Deny', kind:
//                   'reject_once'}]} - two options only, no "always". Answered {outcome: {outcome: 'selected',
//                   optionId: 'deny'}}: the tool call ended 'failed' and the turn ended 'end_turn' with no text at all.
//   coming back     session/load {sessionId, cwd, mcpServers: []} in a new process answers as session/new does and
//                   replays the history as session/update (user_message_chunk, tool_call); an id it does not know:
//                   -32002 "Session not found: <id>".
//   who             `agy login --status` signed in: "Signed in as <email> (Google OAuth)." and ends 0.
//   usage           `agy usage` prints one line a quota, tab-separated: "Gemini Models<TAB>Weekly Limit Remaining<TAB>97%<TAB>
//                   2027-01-03T09:37:45Z"; `agy models` one line a model: "<modelId><TAB><name>".
//   through the board, end to end (the same day, a board of its own over the real agy): a one-word turn, then a
//                   second turn in a process of its own (session/load - the replay comes before load's answer and
//                   nothing of it was drawn twice) asking for `echo board-e2e`: the card with its two options,
//                   allowed once, the command ran (the step's detail: "Command exited with code 0." and its
//                   output) and the reply said what it printed. initialize says promptCapabilities
//                   {image: true, audio: true, embeddedContext: true} (no picture was sent).
//   a turn's usage  is that turn's own, not the session's so far: three turns of one session said total 24,535, then
//                   49,759 (the turn that ran the command), then 25,144 = inputTokens 2,288 + cachedReadTokens
//                   22,835 + outputTokens 21 - the turnUsage in that turn's last usage_update, to the token.
//   NOT measured: an "always allow", a turn that runs out of quota (its words are not known), a picture sent, a turn
//   cancelled midway, the MCP tool of a collaboration member being called, a turn with --dangerously-skip-permissions,
//   whether plan mode really writes nothing, anything off Windows.
// What it keeps is its own: ~/.gemini/antigravity-cli and ~/.gemini/config - the folder Gemini CLI uses too, yet a
// sign-in apart from Gemini's (Gemini's Google sign-in was there that day and agy still read "not signed in").
const fs = require('fs');
const os = require('os');
const path = require('path');
const Codex = require('./codex');   // the CLI search is shared

const BIN = process.env.SESSION_BOARD_AGY || 'agy';

// Where agy is, or '' when it is not on this computer: PATH and the folders every CLI is looked for in (lib/codex.js
// findBin - ~/.local/bin among them, where the installer puts it off Windows), then on Windows the installer's own
// folder. A path given by SESSION_BOARD_AGY is that file or nothing.
function findAgy(env = process.env, platform = process.platform, home = os.homedir(), bin = BIN) {
  const on = Codex.findBin(bin, env, platform, home);
  if (on || platform !== 'win32' || /[\\/]/.test(String(bin))) return on;
  const local = env.LOCALAPPDATA || env.LocalAppData || path.join(home, 'AppData', 'Local');
  const f = path.join(local, 'agy', 'bin', 'agy.exe');
  try { return fs.statSync(f).isFile() ? f : ''; } catch (e) { return ''; }
}

const STATUS_ARGS = ['login', '--status'];
const LOGOUT_ARGS = ['logout'];
// What `agy login --status` said -> true (signed in) | false (signed out) | null (not known: it did not run, or
// ended some other way - never read as "signed out", which would send a signed-in person to sign in again).
function signedIn(code, text) {
  if (code === 0) return true;
  if (code === 1 && /not signed in/i.test(String(text || ''))) return false;
  return null;
}

// ...and who: -> {loggedIn: true, email} | {loggedIn: false, email: ''} | null. The address is read from agy's own line.
function whoFrom(code, text) {
  const on = signedIn(code, text);
  if (on === null) return null;
  const m = on ? /Signed in as\s+(\S+@\S+)/.exec(String(text || '')) : null;
  return { loggedIn: on, email: m ? m[1].replace(/[.,;:)]+$/, '').slice(0, 120) : '' };
}

// ── conversations: one `agy acp` process a turn (the header's protocol facts) ──────────────────────────────────────
// The wire is the one Gemini CLI speaks, so what is the same is Gemini's own code (lib/gemini.js), called from here -
// the handshake, the prompt, the chunks of a reply, the look of a card - and only what was measured to differ is
// written in this file. lib/chat.js runs both down one ACP path and asks either module by the same names (its
// adapter's `acp`), so a name added here for the path has its Gemini counterpart in lib/chat.js GEMINI_ACP.
const Gemini = require('./gemini');

const str = Codex.str;   // the shared cap (lib/codex.js)
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// No full stop at the end, as the other providers' hints: the page joins its next sentence on.
const INSTALL_HINT = '這台電腦還沒裝 Antigravity CLI（agy）。安裝腳本在 https://antigravity.google/cli/install.ps1 （Windows）和 https://antigravity.google/cli/install.sh （Mac／Linux），裝好後回看板，到 設定 →「帳號」登入 Antigravity';
// Signed out, session/new answers -32000 "Authentication required" (header, measured) and opens nothing: the turn
// says where to sign in. The same answer to a prompt (a sign-in that went stale between turns - NOT measured, read by
// the same words) is said the same way (promptFailText).
const SIGN_IN_HINT = 'Antigravity 還沒登入：到 設定 →「帳號」在 Antigravity 那一列按「登入」，再把訊息送一次';
const signedOutError = (text) => /Authentication required/i.test(String(text || ''));
const promptFailText = (why) => (signedOutError(why) ? SIGN_IN_HINT : String(why || '').slice(0, 500));
// Google's sentence turning an account away from Gemini CLI (lib/gemini.js refusedAccount) is Gemini's alone: it
// sends people here. Nothing of the kind was seen from agy, so nothing is read as one.
const refusedAccount = () => false;
const REFUSED_HINT = '';
// agy acp signed out answers in its protocol and waits for no code on its input (header): no line of its output is
// read as "it is asking for a sign-in".
const asksSignIn = () => false;
// UNVERIFIED: a turn that runs out of quota was not measured, its words are not known. Gemini's reading is used until
// they are (the same Google quota wording is the likeliest) - nothing made up here.
const isQuotaError = Gemini.isQuotaError;

const spawnPlan = Codex.spawnPlan;
// One turn's argv: `acp` and nothing else. No --skip-trust (agy has none), no -m (this version sends no model: agy's
// own default runs, and what it is comes back in session/new - models.currentModelId). "Ask nothing" is a flag of the
// process, not a mode (header), so only a conversation the board runs at full access gets it.
// Measured: `agy acp --dangerously-skip-permissions` starts and answers initialize and session/new. UNVERIFIED: that
// a turn then asks nothing - none was run with it.
function argsFor(o = {}) {
  const args = ['acp'];
  if (o.access === 'full') args.push('--dangerously-skip-permissions');
  return args;
}
const initializeParams = Gemini.initializeParams;
// session/new, or session/load when a stored id passes the check: Gemini's params as they are. A collaboration
// member's messaging tool rides in mcpServers in the stdio shape that was measured to be taken ({name, command, args,
// env: []} - lib/collabrelay.js geminiServers).
const sessionParams = Gemini.sessionParams;
// Modes are not Gemini's (header): no 'yolo', no 'auto_edit'. Read-only is 'plan'; full sends no mode at all (the
// flag above); an ordinary turn sends none either - agy's own settings decide. After a board-imposed turn the next
// ordinary one goes back to 'default' (lib/chat.js, as Gemini's unstick; 'default' was measured to answer {}).
function modeFor(access) { return access === 'read-only' ? 'plan' : null; }
function setModeParams(o = {}) {
  const modeId = modeFor(o.access);
  return modeId ? { sessionId: String(o.sessionId || ''), modeId } : null;
}
const promptParams = Gemini.promptParams;
const cancelParams = Gemini.cancelParams;
// UNVERIFIED: no picture was sent (agy 1.6.4 says promptCapabilities.image: true). They ride as ACP image blocks, as Gemini's do - but only when agy's
// initialize says it takes them (promptCapabilities.image === true; in ACP a capability not declared is one the agent
// does not have). Otherwise the turn is not sent: a picture dropped without a word is answered as if it had been seen.
// -> '' (send it) or what to tell the user
const imageRefusal = (caps) => (caps && caps.promptCapabilities && caps.promptCapabilities.image === true ? ''
  : '這個 Antigravity 版本沒有說它支援圖片輸入，這一輪先不送，免得它沒看到圖卻照做。請先用文字說明。');

// agy's tool names -> the board's tool words. One was measured (run_command); any other goes by its ACP kind, then its
// title (Gemini's reading).
const TOOL_WORD = { run_command: 'Bash' };
// What a tool call was given: agy's own `args` ({CommandLine, ...} for run_command - measured), else the ACP rawInput.
function toolArgs(tc) {
  const a = obj(tc && tc.args);
  return a && Object.keys(a).length ? a : obj(tc && tc.rawInput) || {};
}
// UNVERIFIED for anything but run_command's CommandLine: the lower-case name is Gemini's, kept as a second look.
const commandOf = (args) => (typeof args.CommandLine === 'string' ? args.CommandLine : typeof args.command === 'string' ? args.command : '');

// The authorization card for one session/request_permission. agy offers two options, allow (allow_once) and deny
// (reject_once) - no "always" (header): the card carries 是 alone (the page's own 拒絕 is the other), whatever else a
// later agy might offer (an "always" was NOT measured, and is not put on a card by guessing which kind it is).
// The command shown is the whole CommandLine, capped with the cap said (Gemini's card does that for `command`); the
// title, which for run_command was the command again, is left out when it only repeats it.
function approvalCard(params) {
  const p = obj(params) || {}, tc = obj(p.toolCall) || {};
  const args = toolArgs(tc), cmd = commandOf(args), name = str(tc.name, 80);
  const title = typeof tc.title === 'string' ? tc.title.trim().replace(/(?:…|\.\.\.)$/, '') : '';
  const card = Gemini.approvalCard({ options: p.options, toolCall: Object.assign({}, tc, {
    title: cmd && title && cmd.includes(title) ? '' : tc.title,
    rawInput: cmd ? Object.assign({}, args, { command: cmd }) : args,
  }) });
  if (TOOL_WORD[name]) card.tool = TOOL_WORD[name];
  else if (card.tool === 'tool' && name) card.tool = name;
  if (card.text === 'Gemini 想做一個動作') card.text = 'Antigravity 想做一個動作';
  card.scopes = card.scopes.filter((s) => s.id === 'once');
  return card;
}
// The answer to one request_permission: 'deny' picks agy's deny, anything else its allow-once - there is nothing wider
// to pick (and a wider choice asked for is never answered wider than once). No such option offered: cancelled.
function approvalDecision(params, choice) {
  return Gemini.approvalDecision(params, choice === 'deny' ? 'deny' : choice === 'full' ? 'full' : 'once');
}
// A full-access turn that is still asked, with no allow-once among the options (not seen: agy's two always had one)
const FULL_CANCELLED = 'Antigravity 這一步沒有給只放行這一步的選項，看板不替你選別的，這一步先取消。要讓它做，關掉全部不問後在授權卡上自己選。';
// Is this request for the board's own collaboration messaging tool, to be let through without a card? NOT measured:
// agy took the stdio MCP server at session/new, but no call of its tool was seen, so how agy names it in a toolCall is
// not known. Not known is "no": the card comes up, as for any tool - the safe side.
const boardTool = () => false;

// A tool line as Gemini's reading drew it, put right for agy: the tool is known by agy's `name` (Gemini's has only the
// title, which for run_command is the command itself - it would be recorded as a tool's name), and the line shows the
// command. UNVERIFIED: a background command - Gemini's reading knows one by Gemini CLI's own arguments and result
// wording, so nothing here is listed as one.
function dress(ev, name, args) {
  if (!ev || (ev.type !== 'tool' && ev.type !== 'tool-start')) return ev;
  if (name) { ev.rawTool = name; if (TOOL_WORD[name]) ev.tool = TOOL_WORD[name]; }
  const cmd = commandOf(obj(ev.toolInput) || args || {});
  if (cmd) ev.text = str(cmd, 300);
  delete ev.bg;
  return ev;
}
// session/update notifications that are bookkeeping, never a line of the conversation (header: the list of commands is
// about 35 KB at every session start; the user's own words come back on session/load).
const QUIET = new Set(['available_commands_update', 'config_option_update', 'session_info_update', 'user_message_chunk', 'current_mode_update']);
// An agy session/update -> board events, the contract of Gemini.normalizeAcp (and its `pending` Map, one a turn).
// Bookkeeping yields nothing; a reply's chunks, usage_update (the context: used of size - the info line's gauge) and
// anything not known go through Gemini's reading (what is not known still shows as a line, so a new agy's updates are
// seen); a tool call goes through it too, with agy's `args` as what it ran with and its `name` kept beside the stored
// call, then put right (dress). A call allowed and run was seen through the board only (its step drawn, with the
// command's exit code and output as its detail), not as raw updates: status 'completed' is read as ACP has it; a call
// that never reports back is drawn as it stands when the turn ends.
function normalizeAcp(update, pending = new Map()) {
  const u = obj(update) && obj(update.update) ? update.update : update;
  if (!obj(u) || typeof u.sessionUpdate !== 'string') return [];
  if (QUIET.has(u.sessionUpdate)) return [];
  if (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update') return Gemini.normalizeAcp(u, pending);
  const id = str(u.toolCallId, 80), was = id ? pending.get(id) : null;
  const name = str(u.name, 80) || (was && was.agyName) || '';
  const t = Object.assign({}, u), a = obj(u.args);
  if (a && Object.keys(a).length) t.rawInput = a;
  const evs = Gemini.normalizeAcp(t, pending);
  const now = id ? pending.get(id) : null;
  if (obj(now) && name) now.agyName = name;
  const args = obj(t.rawInput) || (was && obj(was.args)) || {};
  return evs.map((ev) => dress(ev, name, args));
}
// What arrived and was never completed when the turn ended (died, stopped): Gemini's flush, put right the same way.
function flushPending(pending = new Map()) {
  const names = new Map();
  for (const [id, was] of pending.entries()) if (obj(was) && was.acp) names.set(id, was.agyName || '');
  return Gemini.flushPending(pending).map((ev) => dress(ev, names.get(ev.useId) || '', {}));
}

// A turn's `usage` (in session/prompt's answer) -> the board's figure, in the shape Gemini's has (lib/provider-usage.js
// emptyAntigravity), or null when nothing was reported (unknown, never zeros dressed as a report). cachedWriteTokens
// has no place in that shape and is not kept apart. Measured 2026-12-27 (agy 1.6.4): the figures are that turn's own
// (lib/provider-usage.js noteAntigravity adds them up), inputTokens leaves the cached ones out and totalTokens is
// inputTokens + cachedReadTokens + outputTokens (2,288 + 22,835 + 21 = 25,144), thoughtTokens being part of the
// output (19 of 21). Gemini's shape has cached inside input (the page writes 輸入 X（快取 Y）), so input here is the two.
function usageOf(usage) {
  const u = obj(usage);
  if (!u) return null;
  const said = ['inputTokens', 'outputTokens', 'cachedReadTokens', 'thoughtTokens', 'totalTokens'];
  if (!said.some((k) => typeof u[k] === 'number' && Number.isFinite(u[k]))) return null;
  return { input: num(u.inputTokens) + num(u.cachedReadTokens), cached: num(u.cachedReadTokens), output: num(u.outputTokens), thoughts: num(u.thoughtTokens), total: num(u.totalTokens) };
}

module.exports = { BIN, findAgy, STATUS_ARGS, LOGOUT_ARGS, signedIn, whoFrom,
  INSTALL_HINT, SIGN_IN_HINT, REFUSED_HINT, FULL_CANCELLED, signedOutError, promptFailText, refusedAccount, asksSignIn, isQuotaError,
  spawnPlan, argsFor, initializeParams, sessionParams, modeFor, setModeParams, promptParams, cancelParams, imageRefusal,
  approvalCard, approvalDecision, boardTool, normalizeAcp, flushPending, usageOf };
