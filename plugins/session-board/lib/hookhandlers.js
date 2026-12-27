'use strict';
// Non-command hook handlers (phase 4, 2026-12-19): Claude's prompt / agent /
// http hook types, run on the other providers through the board's shim.
//
//   prompt - the target provider's own CLI is asked headless to judge, with
//            the hook's prompt and the event payload ($ARGUMENTS, Claude's
//            placeholder). It costs that provider's tokens on every trigger -
//            said in the ledger and switchable off in settings
//            (portabilityPromptHooks). The judge runs read-only / plan /
//            read-tools-only, and SESSION_BOARD_HOOK_JUDGE=1 stops the
//            converted hooks from firing inside the judge run itself (the
//            shim exits at once when it sees the flag, or a prompt hook would
//            judge its own judging, burning quota until the timeout).
//   agent  - same, but the judge may use read/search tools to investigate
//            before answering, as Claude's agent hooks do. It still may not
//            write or run shell commands: a hook verdict is not a licence to
//            change files, and Claude's agent hooks are read-only too.
//   http   - the shim POSTs the Claude-shaped payload to the configured URL
//            itself and reads the answer as hook output. Headers interpolate
//            $VAR / ${VAR} only for names in allowedEnvVars (Claude's rule);
//            header values never appear in reports, errors or argv (the spec
//            file the shim reads is 0600 in the portability state folder).
//            Redirects are not followed and cloud-metadata endpoints are
//            refused: the URL is the user's own configuration, so a private
//            or localhost address they wrote is honoured, but a redirect
//            must not be able to bounce the payload (and its headers) to an
//            address nobody configured.
//
// Failure never blocks (Claude's own rule for hook errors): a missing CLI, a
// timeout, a non-2xx answer, or a verdict that does not parse all come back
// as {error} with blocked:false. Only an explicit ok:false verdict, a
// decision:block, or a permissionDecision:deny blocks.
//
// This file is emitted beside the hook shim (hook-handlers.js in the
// portability state folder) so the shim can require it inside a provider
// process, exactly as lib/transcript.js is; lib/boardhooks.js requires it
// directly for the board-proxied events. It must stay dependency-free and
// must not require other board modules - in the state folder there are none.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const HANDLER_TYPES = ['prompt', 'agent', 'http'];
const DEFAULT_TIMEOUT = { prompt: 30, agent: 60, http: 30 };   // seconds, Claude's defaults
const MAX_TIMEOUT = 600;
const timeoutOf = (spec) => {
  const t = Number(spec && spec.timeout);
  return (Number.isFinite(t) && t > 0 ? Math.min(Math.round(t), MAX_TIMEOUT)
    : DEFAULT_TIMEOUT[spec && spec.type] || 30);
};

// Cloud metadata endpoints: never a legitimate hook target, and the classic
// SSRF prize. The configured host itself is the user's choice (localhost and
// LAN hooks are real), so only these are refused outright.
const METADATA_HOSTS = new Set(['169.254.169.254', '169.254.170.2', 'fd00:ec2::254',
  'metadata.google.internal', 'metadata']);
function httpUrlError(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (e) { return 'url 不是合法網址'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'url 只接受 http/https';
  if (u.username || u.password) return 'url 裡帶帳號密碼，不轉（密鑰不進轉換產物；改用 headers + allowedEnvVars）';
  let host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // IPv4-mapped IPv6 in hex form (::ffff:a9fe:a9fe) is 169.254.169.254.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    host = [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  }
  if (METADATA_HOSTS.has(host) || /^169\.254\./.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) {
    return 'url 指向雲端 metadata／link-local 位址，拒絕（SSRF 防護）';
  }
  return '';
}
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// -> '' when the handler can cross, else why not (said in the report/ledger).
// Never echoes a header value or a URL query: either can carry a secret.
function handlerError(h) {
  if (!h || typeof h !== 'object') return 'handler 不是物件';
  if (!HANDLER_TYPES.includes(h.type)) return '';
  if (h.type === 'http') {
    if (!h.url || typeof h.url !== 'string') return 'http 型沒有 url';
    const e = httpUrlError(h.url);
    if (e) return e;
    if (h.headers !== undefined) {
      if (!h.headers || typeof h.headers !== 'object' || Array.isArray(h.headers)) return 'headers 不是物件';
      for (const [k, v] of Object.entries(h.headers)) {
        if (!HEADER_NAME_RE.test(k)) return 'header 名稱「' + k.slice(0, 40) + '」不合法';
        if (typeof v !== 'string') return 'header ' + k + ' 的值不是文字';
        if (/[\r\n]/.test(v)) return 'header ' + k + ' 的值含換行（header 注入），不轉';
      }
    }
    if (h.allowedEnvVars !== undefined
      && (!Array.isArray(h.allowedEnvVars) || h.allowedEnvVars.some((x) => typeof x !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(x)))) {
      return 'allowedEnvVars 不是環境變數名陣列';
    }
    return '';
  }
  if (!h.prompt || typeof h.prompt !== 'string' || !h.prompt.trim()) return h.type + ' 型沒有 prompt';
  return '';
}
// Header values with $VAR / ${VAR} interpolated for allowed names only; an
// unlisted variable is left empty rather than sent literally or expanded -
// expanding it would leak whatever the provider process happens to hold.
function interpolateHeaders(headers, allowedEnvVars, env) {
  const allowed = new Set(Array.isArray(allowedEnvVars) ? allowedEnvVars : []);
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (m, a, b) => { const name = a || b; return allowed.has(name) ? String((env || process.env)[name] || '') : ''; });
  }
  return out;
}

// ---- finding and running the target CLI (the judge) ----
// The board's adapters search PATH their own way (lib/pluginfit.js); in the
// state folder that module is not there, so this is the same search in
// miniature: an explicit SESSION_BOARD_<PROVIDER> override first, then PATH
// (PATHEXT on Windows), then the usual npm-global folders.
const BIN_ENV = { codex: 'SESSION_BOARD_CODEX', copilot: 'SESSION_BOARD_COPILOT', gemini: 'SESSION_BOARD_GEMINI', antigravity: 'SESSION_BOARD_AGY' };
const BIN_NAME = { codex: 'codex', copilot: 'copilot', gemini: 'gemini', antigravity: 'agy' };
// The providers a one-run headless judge is known for: each has its own argv and its own reply shape below, measured
// on its CLI. Every branch names its provider - one not listed here is not run at all, never run as another
// (2026-12-27: 'not codex, not gemini' had meant Copilot, so a fifth provider would have been started with
// Copilot's flags and read as Copilot's JSON).
// Antigravity (agy 1.6.4, measured 2026-12-27 with /usage, which spends nothing): its headless run takes the prompt
// as an argument (`-p` with none: "flag needs an argument") or, with --input-format stream-json, as one NDJSON line
// on stdin - {"event":"user","message":{"role":"user","content":"..."}} (any other shape is refused by name: 'missing
// the "event" field', 'missing the "message" field', 'cannot unmarshal string into ... StreamInputUserMessage') - and
// answers NDJSON: {"event":"init",...} then {"event":"result","result":{conversation_id, status: 'SUCCESS'|'ERROR',
// response, error, num_turns, usage, finished_reason}}. stdin is the way here: a judge's prompt does not fit an argv.
const JUDGE_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
// Antigravity has no read-only headless run (measured 2026-12-27 on agy 1.6.4, real runs):
//   --mode plan --disable-slash-commands   agy says "warning: --mode plan has no effect while slash command expansion
//                                          is disabled";
//   --mode plan alone                      asked to write a file, it wrote it (write_file, in the folder it ran in);
//                                          only run_command was refused, for want of anybody to ask ("a tool required
//                                          the \"command\" permission that headless mode cannot prompt for").
// What does hold tools back is a PreToolUse hook that answers deny - measured the same day: with a plugin in
// <cwd>/.agents/plugins whose one hook (matcher "*") prints {"decision":"deny",...}, write_file, run_command and
// read_file each came back "tool call denied by pre-tool hook: <reason>", nothing was written, and the answer was
// still given. So a one-off run for Antigravity runs in a folder of the board's own that holds exactly that plugin.
// The hook is an `echo` (agy runs hooks through cmd /c or sh -c): no program of ours has to be found for it, since a
// hook that fails to run is let through by agy (its hooks.md: user and workspace PreToolUse hooks fail open).
// Every tool is refused, reading too - so an agent hook judges on Antigravity from what it is handed alone
// (judgePrompt says so to the judge; lib/portability.js says so in the report).
// What that folder does not keep out (measured 2026-12-28, one real run): agy loads the plugins in
// ~/.gemini/config/plugins in these runs as in any other, and their SessionStart and Stop hooks fire. The hooks the
// board converted there go through its shim, which ends at once in such a run (SESSION_BOARD_HOOK_JUDGE, set by every
// caller here and in lib/aside.js - agy's hooks see what agy was started with, measured the same run); only the
// permissions guard still answers. A plugin the user put into agy by themselves runs its hooks as it does in any agy
// run of theirs: what is held back here is the model's tools, not the user's own commands.
const AGY_RO = 'session-board-readonly';
const AGY_RO_DENY = '{"decision":"deny","reason":"read-only run: the session board asks this without tools"}';
function agyReadonlyFiles(platform = process.platform) {
  return {
    'plugin.json': JSON.stringify({ name: AGY_RO, displayName: 'Session Board（一次性執行：不用工具）', version: '1.0.0',
      description: AGY_RO + ': made by the session board - every tool is refused in the one-off runs it starts in this folder' }, null, 2) + '\n',
    'hooks.json': JSON.stringify({ [AGY_RO]: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command',
      command: platform === 'win32' ? 'echo ' + AGY_RO_DENY : "echo '" + AGY_RO_DENY + "'", timeout: 10 }] }] } }, null, 2) + '\n',
  };
}
// The folder such a run is started in, made (or put right) now. Throws when it cannot be: the caller then does not run.
function agyReadonlyDir(home) {
  const dir = path.join(home || require('os').homedir(), '.claude', 'session-board', 'agy-readonly');
  const plug = path.join(dir, '.agents', 'plugins', AGY_RO);
  fs.mkdirSync(plug, { recursive: true });
  for (const [name, text] of Object.entries(agyReadonlyFiles())) {
    const f = path.join(plug, name);
    let has = null; try { has = fs.readFileSync(f, 'utf8'); } catch (e) {}
    if (has === text) continue;
    const tmp = f + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(tmp, text); fs.renameSync(tmp, f);
  }
  // nothing else may lie in that plugins folder: another plugin there would run its own hooks in these runs
  for (const n of fs.readdirSync(path.dirname(plug))) if (n !== AGY_RO) throw new Error('裡面多了不是看板放的「' + n + '」，在 ' + path.dirname(plug));
  return dir;
}
// Where a one-off run of this provider is started: the conversation's folder, or - Antigravity - the folder above.
function judgeCwd(provider, cwd, o = {}) {
  return provider === 'antigravity' ? agyReadonlyDir(o.home) : cwd;
}
const PROVIDER_WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' };
// -> '' (a one-run judge can be made on it) | why not, in the words shown
function notSupported(provider) {
  if (JUDGE_PROVIDERS.includes(provider)) return '';
  return '看板不認得「' + String(provider || '').slice(0, 40) + '」這一家，沒有拿別家代跑';
}
function findCli(provider, env) {
  if (!JUDGE_PROVIDERS.includes(provider)) return '';
  const e = env || process.env;
  const wanted = e[BIN_ENV[provider]] || BIN_NAME[provider];
  if (!wanted) return '';
  const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch (x) { return false; } };
  if (String(wanted).includes('/') || String(wanted).includes('\\')) return isFile(wanted) ? wanted : '';
  const win = process.platform === 'win32';
  const exts = win ? String(e.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const dirs = String(e.PATH || '').split(path.delimiter).filter(Boolean);
  if (win && e.APPDATA) dirs.push(path.join(e.APPDATA, 'npm'));
  if (!win) dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  // (Antigravity: where Google's installer puts agy - it says itself the folder is not on PATH on Windows; lib/antigravity.js findAgy)
  if (provider === 'antigravity' && !e[BIN_ENV[provider]]) {
    if (win) dirs.push(path.join(e.LOCALAPPDATA || e.LocalAppData || path.join(e.USERPROFILE || require('os').homedir(), 'AppData', 'Local'), 'agy', 'bin'));
    else dirs.push(path.join(e.HOME || require('os').homedir(), '.local', 'bin'));
  }
  for (const d of dirs) {
    for (const ext of exts) {
      const f = path.join(d.replace(/^"|"$/g, ''), wanted + (win && !/\.[A-Za-z]+$/.test(wanted) ? ext.toLowerCase() : ''));
      if (isFile(f)) {
        if (!win) { try { fs.accessSync(f, fs.constants.X_OK); } catch (x) { continue; } }
        return f;
      }
    }
  }
  return '';
}
// A .cmd/.bat can only start through cmd.exe, with one verbatim quoted line
// (lib/codex.js spawnPlan's rule, duplicated small for the state folder).
// The judge prompt travels on stdin, never argv.
function spawnPlan(bin, args, env) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(bin || ''))) {
    const quote = (a) => {
      const s = String(a);
      if (/^[A-Za-z0-9_@+=:,.\\/\\-]+$/.test(s)) return s;
      return '"' + s.replace(/%/g, '%%').replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
    };
    const line = '"' + [quote(bin)].concat((args || []).map(quote)).join(' ') + '"';
    return { file: (env && (env.ComSpec || env.COMSPEC)) || 'cmd.exe', args: ['/d', '/s', '/c', line], opts: { windowsVerbatimArguments: true } };
  }
  return { file: bin, args: args || [], opts: {} };
}
// One headless judge run's argv. Read-only everywhere: prompt hooks judge,
// agent hooks investigate with read/search tools - neither writes.
// Copilot's model is never pinned (the free plan auto-selects; pinning one
// there fails the run - lib/copilot.js's standing rule), so a mapped model
// is carried in agent/prompt files but not on this argv.
function judgeArgs(provider, spec) {
  const model = spec && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/.test(String(spec.model || '')) ? String(spec.model) : '';
  if (provider === 'codex') {
    const args = ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check'];
    if (model) args.push('-m', model);
    args.push('-');
    return args;
  }
  if (provider === 'gemini') {
    const args = ['-p', '請依照上面輸入的內容回應。', '--output-format', 'stream-json',
      '--approval-mode', 'plan', '--skip-trust'];
    if (model) args.push('-m', model);
    return args;
  }
  if (provider === 'copilot') {
    // a prompt hook judges without tools; only an agent hook may read
    if (spec && spec.type === 'agent') {
      return ['--output-format=json', '--no-ask-user',
        '--allow-tool=read', '--deny-tool=write,shell,url,memory'];
    }
    return ['--output-format=json', '--no-ask-user',
      '--deny-tool=read,write,shell,url,memory'];
  }
  if (provider === 'antigravity') {
    // no mode: plan does not make it read-only (the header above JUDGE_PROVIDERS) - the folder it runs in does (judgeCwd).
    // A prompt that starts with "/" is words here, not a command or a skill of agy's.
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands'];
    if (model) args.push('--model', model);
    return args;
  }
  // no argv for it: nothing is started (the callers say why - notSupported above)
  throw new Error(notSupported(provider));
}
// What is written to the judge's stdin: the prompt as it is, or - Antigravity - the one NDJSON message its stream
// input takes (the header above JUDGE_PROVIDERS).
function judgeInput(provider, prompt) {
  if (provider === 'antigravity') return JSON.stringify({ event: 'user', message: { role: 'user', content: String(prompt || '') } }) + '\n';
  return String(prompt || '');
}
// The judge's reply text out of each CLI's JSONL (defensive: plain text is
// taken as-is, unknown event shapes are ignored, never thrown on).
function judgeText(provider, stdout) {
  const texts = [];
  for (const line of String(stdout || '').split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch (e) { continue; }
    if (!j || typeof j !== 'object') continue;
    if (provider === 'codex') {
      if (j.type === 'item.completed' && j.item && j.item.type === 'agent_message' && typeof j.item.text === 'string') texts.push(j.item.text);
    } else if (provider === 'gemini') {
      if (j.type === 'message' && j.role === 'assistant' && typeof j.content === 'string') texts.push(j.content);
    } else if (provider === 'copilot') {
      if (j.type === 'assistant.message' && j.data && typeof j.data.content === 'string') texts.push(j.data.content);
    } else if (provider === 'antigravity') {
      // the result of a turn that ended well; a failed one (status 'ERROR', its words in result.error) is no reply
      if (j.event === 'result' && j.result && j.result.status === 'SUCCESS' && typeof j.result.response === 'string') texts.push(j.result.response);
    }   // (any other provider: no reply shape is known, so no line of it is taken for a reply)
  }
  return texts.length ? texts.join('\n') : String(stdout || '');
}
// {"ok": false, "reason": "..."} anywhere in the reply; the last verdict
// wins (an agent judge may reason first and answer last). No verdict = an
// error, and an error never blocks.
function parseVerdict(text) {
  const s = String(text || '');
  let found = null;
  const re = /\{[^{}]*"ok"\s*:\s*(true|false)[^{}]*\}/g;
  let m;
  while ((m = re.exec(s))) {
    try {
      const j = JSON.parse(m[0]);
      if (typeof j.ok === 'boolean') found = { ok: j.ok, reason: String(j.reason || '').slice(0, 1000) };
    } catch (e) {}
  }
  return found;
}
function judgePrompt(spec, payload, provider) {
  const body = JSON.stringify(payload || {});
  const capped = body.length > 512 * 1024 ? body.slice(0, 512 * 1024) + '…（payload 太長，已截斷）' : body;
  const ask = String(spec.prompt || '').includes('$ARGUMENTS')
    ? String(spec.prompt).split('$ARGUMENTS').join(capped)
    : String(spec.prompt) + '\n\n事件資料（JSON）：' + capped;
  // (on Antigravity every tool is refused in the run - judgeCwd - so its agent judge is told what a prompt judge is)
  const tools = spec.type === 'agent' && provider !== 'antigravity'
    ? '你可以先用唯讀／搜尋工具查證（不要改檔案、不要跑會改變狀態的指令），查完再下判斷。'
    : '不要使用任何工具，只依下面的要求和事件資料判斷。';
  return '你是一個 hook 的判斷者。' + tools
    + '最後只回覆一行 JSON：符合要求回 {"ok": true}，不符合回 {"ok": false, "reason": "原因"}，不要加別的字。\n\n'
    + ask;
}

// ---- http: a child node does the request, so this stays synchronous for
// the shim and the board's send path. The spec (headers included) travels
// on the child's stdin, never argv. Redirects are manual: a 3xx is an
// error, not a bounce to an unconfigured address with the headers attached.
const HTTP_RUNNER = `'use strict';
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', async () => {
  const done = (o) => { process.stdout.write(JSON.stringify(o)); };
  let spec;
  try { spec = JSON.parse(raw); } catch (e) { done({ error: 'spec 讀不懂' }); return; }
  try {
    const res = await fetch(spec.url, {
      method: 'POST', redirect: 'manual',
      headers: spec.headers, body: spec.body,
      signal: AbortSignal.timeout(spec.timeoutMs),
    });
    let text = '';
    try { text = (await res.text()).slice(0, 1024 * 1024); } catch (e) {}
    done({ status: res.status, text });
  } catch (e) {
    done({ error: String((e && e.name) === 'TimeoutError' || (e && e.name) === 'AbortError' ? '逾時' : '連不上') });
  }
});
`;
function runHttp(spec, payload, o) {
  const headers = interpolateHeaders(spec.headers, spec.allowedEnvVars, o.env);
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  const timeoutMs = timeoutOf(spec) * 1000;
  let run;
  try {
    run = spawnSync(process.execPath, ['-e', HTTP_RUNNER], {
      input: JSON.stringify({ url: spec.url, headers, body: JSON.stringify(payload || {}), timeoutMs }),
      encoding: 'utf8', timeout: timeoutMs + 5000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
  } catch (e) { return { error: 'http hook 跑不起來' }; }
  if (run.error && run.error.code === 'ETIMEDOUT') return { error: 'http hook 逾時（' + timeoutOf(spec) + ' 秒），這次不擋' };
  let answer = null;
  try { answer = JSON.parse(String(run.stdout || '')); } catch (e) {}
  if (!answer) return { error: 'http hook 沒有回應，這次不擋' };
  if (answer.error) return { error: 'http hook ' + answer.error + '，這次不擋' };
  if (answer.status >= 300 && answer.status < 400) return { error: 'http hook 回了轉址（' + answer.status + '），不跟轉址，這次不擋' };
  if (answer.status < 200 || answer.status >= 300) return { error: 'http hook 回了 ' + answer.status + '，這次不擋' };
  return hookOutput(String(answer.text || ''));
}
// A hook answer in Claude's shape (http responses, and the verdict shape
// prompt/agent judges are asked for) -> the board's answer shape.
function hookOutput(text) {
  const out = { blocked: false, reason: '', contexts: [], systemMessages: [], error: '' };
  const t = String(text || '').trim();
  if (!t) return out;
  let j = null;
  try { j = JSON.parse(t); } catch (e) { try { j = JSON.parse(t.split('\n').filter(Boolean).pop()); } catch (e2) {} }
  if (!j || typeof j !== 'object') return out;   // plain text from an http hook is not context in Claude
  if (j.ok === false) { out.blocked = true; out.reason = String(j.reason || 'hook 擋下了').slice(0, 1000); return out; }
  const hso = j.hookSpecificOutput && typeof j.hookSpecificOutput === 'object' ? j.hookSpecificOutput : {};
  const decision = hso.permissionDecision || j.permissionDecision;
  if (j.decision === 'block' || decision === 'deny') {
    out.blocked = true;
    out.reason = String(hso.permissionDecisionReason || j.permissionDecisionReason || j.reason || 'hook 擋下了').slice(0, 1000);
  }
  const ctx = hso.additionalContext || j.additionalContext;
  if (ctx) out.contexts.push(String(ctx));
  if (j.systemMessage) out.systemMessages.push(String(j.systemMessage));
  if (j.continue === false) { out.blocked = true; out.reason = String(j.stopReason || out.reason || 'hook 以 continue:false 擋下了'); }
  return out;
}

function runJudge(spec, payload, o) {
  const provider = o.provider || '';
  const word = PROVIDER_WORD[provider] || provider;
  // (looked at before the program is: a program handed in for a provider with no judge run is not started either)
  const no = notSupported(provider);
  if (no) return { error: spec.type + ' hook 沒有判斷：' + no + '。這次不擋' };
  const bin = o.bin || findCli(provider, o.env);
  if (!bin) return { error: spec.type + ' hook 要請 ' + word + ' 判斷，但找不到 ' + word + ' CLI，這次不擋' };
  const plan = spawnPlan(bin, judgeArgs(provider, spec), o.env);
  let cwd = o.cwd && fs.existsSync(o.cwd) ? o.cwd : process.cwd();
  try { cwd = judgeCwd(provider, cwd, { home: o.home }); }
  catch (e) { return { error: spec.type + ' hook 沒有判斷：準備不了 ' + word + ' 不用工具的執行資料夾（' + String((e && e.message) || e).slice(0, 300) + '），不在沒有這層保護下執行。這次不擋' }; }
  const env = Object.assign({}, o.env || process.env, {
    SESSION_BOARD_HOOK_JUDGE: '1',   // converted hooks must not fire inside the judge run
    SESSION_BOARD_HOOK_PROVIDER: provider,
    CLAUDE_PROJECT_DIR: (o.env && o.env.CLAUDE_PROJECT_DIR) || (payload && payload.cwd) || '',
  });
  if (spec.root && !env.CLAUDE_PLUGIN_ROOT) env.CLAUDE_PLUGIN_ROOT = spec.root;
  let run;
  try {
    run = spawnSync(plan.file, plan.args, Object.assign({}, plan.opts, {
      input: judgeInput(provider, judgePrompt(spec, payload, provider)), encoding: 'utf8', env,
      cwd,
      timeout: timeoutOf(spec) * 1000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    }));
  } catch (e) { return { error: spec.type + ' hook 的判斷跑不起來，這次不擋' }; }
  if (run.error && run.error.code === 'ETIMEDOUT') {
    return { error: spec.type + ' hook 判斷逾時（' + timeoutOf(spec) + ' 秒），這次不擋' };
  }
  const verdict = parseVerdict(judgeText(provider, run.stdout));
  if (!verdict) return { error: spec.type + ' hook 沒有回出可讀的判斷（ok/reason），這次不擋' };
  return verdict.ok
    ? { blocked: false, reason: '', contexts: [], systemMessages: [], error: '' }
    : { blocked: true, reason: verdict.reason || 'hook 判斷不通過', contexts: [], systemMessages: [], error: '' };
}

// Run one non-command handler. -> {blocked, reason, contexts,
// systemMessages, error}; error is a non-blocking failure, said by the
// caller, never a block by itself.
function runHandlerSync(spec, payload, o = {}) {
  const base = { blocked: false, reason: '', contexts: [], systemMessages: [], error: '' };
  if (!spec || !HANDLER_TYPES.includes(spec.type)) return Object.assign(base, { error: 'handler 型態不認得，這次不擋' });
  const bad = handlerError(spec);
  if (bad) return Object.assign(base, { error: bad + '，這次不擋' });
  try {
    const r = spec.type === 'http' ? runHttp(spec, payload, o) : runJudge(spec, payload, o);
    return Object.assign(base, r);
  } catch (e) {
    return Object.assign(base, { error: spec.type + ' hook 失敗，這次不擋' });
  }
}

module.exports = {
  HANDLER_TYPES, timeoutOf, handlerError, httpUrlError, interpolateHeaders,
  JUDGE_PROVIDERS, notSupported, findCli, spawnPlan, judgeArgs, judgeInput, judgeText, judgeCwd, agyReadonlyFiles, parseVerdict, judgePrompt, hookOutput, runHandlerSync,
};
