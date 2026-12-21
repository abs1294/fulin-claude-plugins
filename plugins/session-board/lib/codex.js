'use strict';
// Codex as a second provider (2026-12-11, stage 1 of the cross-provider plan).
//
// Why a separate adapter instead of bending the Claude path: Codex has no
// stream-json process. One turn is one `codex app-server` process speaking
// bidirectional JSON-RPC over stdio (2026-12-21): initialize, thread/start
// or thread/resume, turn/start, then item/* notifications until
// turn/completed. The one-shot `codex exec` this replaced could never ask:
// authorization is Codex's own (2026-12-21, user: 「這邊應該沿用各家的授權
// 模式」), so an ordinary turn sends no sandbox/approval override at all -
// ~/.codex/config.toml (sandbox_mode / approval_policy, or Codex's own
// defaults) decides when to ask, and when it asks, the app-server sends an
// item/*/requestApproval request that the board shows as its own
// authorization card and answers in-turn (lib/chat.js), the same shape as
// Claude's control_request/control_response. The board does not map
// Claude's permission mode onto Codex, and does not blanket full-access
// either. Only board-owned conversations get an override: the integration
// conversation read-only, smoke verification and an explicitly opted-in
// collaboration/schedule bypass full (threadParams access), both with
// approvalPolicy 'never' so no card is owed to nobody.
//
// Wire format verified 2026-12-21 against the schema this machine's CLI
// generates for itself (codex-cli 0.164.0-alpha.9, `codex app-server
// generate-json-schema`): ThreadStartParams/ThreadResumeParams (cwd, model,
// approvalPolicy untrusted|on-request|never, sandbox
// read-only|workspace-write|danger-full-access), TurnStartParams (threadId,
// input text|localImage, effort), the three item/*/requestApproval server
// requests and their decision shapes (accept / acceptForSession / decline /
// cancel, acceptWithExecpolicyAmendment, permissions grant + scope
// turn|session). Thread ids from the old exec runs resume here unchanged
// (same rollout store; verified in independent protocol research
// 2026-07-17 against 0.144.3, not re-run on the user's Windows CLI).
// thread/tokenUsage/updated carries the THREAD's running total, not the
// turn's (a resume re-reports it - see lib/chat.js, which replaces rather
// than adds). Item field spellings are handled defensively: unknown items
// still show as a tool line, not vanish.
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

// A thread id the board stored or was told: only the characters Codex ids
// use, the same check Copilot's session id gets, so a reported id with
// other characters is not kept or resumed (2026-12-11).
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

// One turn's argv: the app-server, no flags (2026-12-21). Everything the
// old exec argv carried - sandbox, model, effort, resume id, images -
// travels in the JSON-RPC params below, where an ordinary turn simply
// omits the authorization fields and Codex's own config decides.
function argsFor() { return ['app-server']; }

// thread/start (or thread/resume, same fields plus threadId) params.
// o.access is the board's own conversations only - 'read-only' for the
// integration conversation, 'full' for smoke verification and an opted-in
// bypass, both with approvalPolicy 'never' (no one is there to answer a
// card; what the sandbox forbids just fails). Anything else sends neither
// field, so no caller widens a turn by passing a mode.
function threadParams(o = {}) {
  const p = {};
  if (o.threadId && THREAD_ID.test(String(o.threadId))) p.threadId = String(o.threadId);
  if (o.cwd) p.cwd = String(o.cwd);
  if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) p.model = o.model;
  if (o.access === 'read-only') { p.sandbox = 'read-only'; p.approvalPolicy = 'never'; }
  else if (o.access === 'full') { p.sandbox = 'danger-full-access'; p.approvalPolicy = 'never'; }
  return p;
}

// turn/start params: the prompt as a text input, pictures as localImage
// inputs (native image input, 2026-12-18: the model sees the picture, the
// board never tells it to go read a path; a comma in the path is fine
// here, unlike exec's --image). No cwd/approval/sandbox override: the
// thread's settings - the user's own, for an ordinary turn - stand.
function turnParams(o = {}) {
  const input = [{ type: 'text', text: String(o.text || '') }];
  for (const f of Array.isArray(o.images) ? o.images : []) if (typeof f === 'string' && f) input.push({ type: 'localImage', path: f });
  const p = { threadId: String(o.threadId || ''), input };
  const effort = o.effort === 'max' ? 'xhigh' : o.effort;   // the board's top effort is Codex's xhigh
  if (effort && ['low', 'medium', 'high', 'xhigh'].includes(effort)) p.effort = effort;
  return p;
}

// The authorization Codex's own config files ask for (2026-12-21): user
// ~/.codex/config.toml, overridden by the project's .codex/config.toml,
// else Codex's defaults (workspace-write / on-request). Only the top-level
// sandbox_mode / approval_policy lines are read - profiles and managed
// requirements are Codex's to apply, and this is used only to unstick a
// thread whose stored settings are the board's (or exec's) residue, never
// to override a config the board cannot see whole (lib/chat.js).
function configAuth(homeDir, cwd) {
  const read = (file) => {
    const out = {};
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return out; }
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break;   // top-level keys only
      const m = /^\s*(sandbox_mode|approval_policy)\s*=\s*"([^"]+)"/.exec(line);
      if (m) out[m[1]] = m[2];
    }
    return out;
  };
  const user = read(path.join(homeDir || os.homedir(), '.codex', 'config.toml'));
  const proj = cwd ? read(path.join(cwd, '.codex', 'config.toml')) : {};
  const sandbox = [proj.sandbox_mode, user.sandbox_mode].find((v) => ['read-only', 'workspace-write', 'danger-full-access'].includes(v)) || 'workspace-write';
  let approval = [proj.approval_policy, user.approval_policy].find((v) => ['untrusted', 'on-request', 'never', 'on-failure'].includes(v)) || 'on-request';
  if (approval === 'on-failure') approval = 'on-request';   // config-only value; the app-server enum has no on-failure
  return { sandbox, approvalPolicy: approval };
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

// An app-server notification -> board events (the shapes lib/chat.js emits
// for Claude: assistant / tool / error / result), plus {usageTotal} facts
// the caller records. pending joins an item's start to its completion and
// to an approval request about it (the fileChange patch lives on the
// started item, not on the request). Unknown notifications yield nothing:
// a new Codex version adding kinds must not break the conversation.
function normalize(method, params, pending) {
  const p = params && typeof params === 'object' ? params : {};
  switch (method) {
    case 'turn/started':
      return [{ type: 'thinking' }];
    case 'thread/tokenUsage/updated': {
      const u = (p.tokenUsage && p.tokenUsage.total) || {};
      return [{ type: 'usage-total', usage: { input: num(u.inputTokens), cached: num(u.cachedInputTokens), output: num(u.outputTokens), reasoning: num(u.reasoningOutputTokens) } }];
    }
    case 'item/started': {
      const it = p.item || {};
      if (pending && it.id) pending.set(String(it.id), it);
      return it.type === 'reasoning' ? [{ type: 'thinking' }] : [];
    }
    case 'item/completed': {
      const it = p.item || {};
      if (pending && it.id) pending.delete(String(it.id));
      const failed = it.status === 'failed' || it.status === 'declined' || !!it.error;
      const declined = it.status === 'declined';   // the user said no: drawn not-done, but not a tool failure (no PostToolUseFailure)
      if (it.type === 'agentMessage') return str(it.text).trim() ? [Object.assign({ type: 'assistant', text: str(it.text, 200000) }, it.phase ? { phase: str(it.phase, 40) } : {})] : [];
      if (['reasoning', 'userMessage', 'contextCompaction', 'hookPrompt', 'functionCallOutput', 'sleep'].includes(it.type)) return [];
      if (it.type === 'commandExecution') {
        const out = str(it.aggregatedOutput, 2000).trim();
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Bash', rawTool: 'shell', toolInput: { command: str(it.command, 4000) }, toolFailed: failed || (Number.isInteger(it.exitCode) && it.exitCode !== 0), declined: declined || undefined, text: str(it.command, 300), detail: out + (Number.isInteger(it.exitCode) && it.exitCode ? '\n（結束碼 ' + it.exitCode + '）' : '') }];
      }
      if (it.type === 'fileChange') {
        const changes = Array.isArray(it.changes) ? it.changes : [];
        const text = changes.map((c) => (c && c.path ? String(c.path) : '')).filter(Boolean).join('、').slice(0, 300);
        return [{ type: 'tool', useId: str(it.id, 80), tool: 'Edit', rawTool: 'apply_patch', toolInput: { changes: it.changes }, toolFailed: failed, declined: declined || undefined, text: text || '改了檔案', detail: str(it.error && it.error.message, 1000) }];
      }
      if (it.type === 'webSearch') return [{ type: 'tool', useId: str(it.id, 80), tool: 'WebSearch', rawTool: 'web_search', toolInput: { query: str(it.query, 1000) }, toolFailed: failed, declined: declined || undefined, text: str(it.query, 300), detail: '' }];
      if (it.type === 'mcpToolCall') return [{ type: 'tool', useId: str(it.id, 80), tool: str(it.tool, 80) || 'MCP', rawTool: 'mcp__' + str(it.server, 80) + '__' + str(it.tool, 80), toolInput: it.arguments || {}, toolFailed: failed, declined: declined || undefined, text: str(it.server, 120), detail: str(it.error && it.error.message, 1000) }];
      // anything else Codex did (plan, collab calls, kinds added later): one line, not silence
      return it.type ? [{ type: 'tool', useId: str(it.id, 80), tool: str(it.type, 80), rawTool: str(it.type, 80), toolFailed: failed, declined: declined || undefined, text: '', detail: str(it.error && it.error.message, 1000) }] : [];
    }
    case 'turn/completed': {
      const t = p.turn || {};
      const text = str(t.error && t.error.message, 1000);
      const info = t.error && t.error.codexErrorInfo;
      const bad = t.status === 'failed' || t.status === 'interrupted';
      return [{ type: 'result', isError: bad, text: bad ? (text || (t.status === 'interrupted' ? '這一輪被中斷了，沒有做完' : '這一輪失敗了')) : '',
        quotaExhausted: info === 'usageLimitExceeded' || isQuotaError(text) }];
    }
    case 'error': {
      // willRetry: the server is retrying by itself; the turn's end says how
      // it went, an error card now would be a false alarm (protocol research)
      if (p.willRetry) return [];
      const text = str(p.error && p.error.message, 1000) || 'Codex 出錯了';
      const info = p.error && p.error.codexErrorInfo;
      return isWarning(text) && !isQuotaError(text) ? [{ type: 'notice', text: warningText(text) }]
        : [{ type: 'error', text, quotaExhausted: info === 'usageLimitExceeded' || isQuotaError(text) }];
    }
    case 'warning':
    case 'guardianWarning':
    case 'configWarning':
    case 'deprecationNotice': {
      // warning/guardianWarning carry message; configWarning/deprecationNotice
      // carry summary + details (schema, 2026-12-21) - reading message alone
      // silently dropped every config warning, skill-budget included
      const text = [str(p.summary, 500), str(p.details, 800), str(p.message, 1000)].filter(Boolean).join('：').slice(0, 1000);
      if (!text) return [];
      return isWarning(text) && !isQuotaError(text) ? [{ type: 'notice', text: warningText(text) }]
        : [{ type: 'notice', text: 'Codex 提醒：' + text }];
    }
    case 'windowsWorldWritableWarning': {
      const paths = (Array.isArray(p.samplePaths) ? p.samplePaths : []).map((x) => str(x, 200)).filter(Boolean).join('、');
      return [{ type: 'notice', text: 'Codex 提醒：有些資料夾是所有人可寫的，沙箱保護會打折' + (paths ? '（例如 ' + paths + '）' : '') }];
    }
    default:
      return [];
  }
}

// The authorization card for one item/*/requestApproval server request
// (2026-12-21): what Codex wants to do, in plain words, and the scopes
// Codex itself offers - 本次授權 always, 這次對話都允許 (acceptForSession /
// scope session), and 永久允許 only when Codex proposes an execpolicy rule
// to persist. The board never widens a scope the user did not pick, and
// never offers one Codex did not. item is the started item the request is
// about (the fileChange patch), when the caller has it.
const APPROVAL_METHODS = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
  'execCommandApproval', 'applyPatchApproval'];   // legacy names an older CLI may still send
function approvalCard(method, params, item) {
  const p = params && typeof params === 'object' ? params : {};
  const reason = str(p.reason, 500);
  const scopes = [{ id: 'once', label: '本次授權' }, { id: 'session', label: '這次對話都允許' }];
  if (method === 'execCommandApproval') {
    const cmd = (Array.isArray(p.command) ? p.command.join(' ') : str(p.command, 2000));
    return { tool: 'Bash', text: (cmd || '執行一個指令') + (p.cwd ? '\n在 ' + str(p.cwd, 500) : '') + (reason ? '\n' + reason : ''), scopes };
  }
  if (method === 'applyPatchApproval') {
    const paths = Object.keys(p.fileChanges && typeof p.fileChanges === 'object' ? p.fileChanges : {}).join('、').slice(0, 1000);
    return { tool: 'Edit', text: (paths || str(p.grantRoot, 500) || '修改檔案')
      + (p.grantRoot ? '\n這次對話都允許的範圍：' + str(p.grantRoot, 500) + ' 底下' : '') + (reason ? '\n' + reason : ''), scopes };
  }
  if (method === 'item/commandExecution/requestApproval') {
    if (Array.isArray(p.proposedExecpolicyAmendment) && p.proposedExecpolicyAmendment.length) scopes.push({ id: 'rule', label: '永久允許（寫入 Codex 規則）' });
    const net = p.networkApprovalContext;
    const cmd = str(p.command, 2000) || str(item && item.command, 2000);
    if (net && typeof net === 'object' && net.host) {
      return { tool: '連網', text: '連到 ' + str(net.host, 200) + (net.protocol ? '（' + str(net.protocol, 40) + '）' : '')
        + (cmd ? '\n指令：' + cmd : '') + (reason ? '\n' + reason : ''), scopes };
    }
    if (p.kind === 'writeStdin') return { tool: '終端機輸入', text: (cmd || '往執行中的終端機送輸入') + (reason ? '\n' + reason : ''), scopes };
    return { tool: 'Bash', text: (cmd || '執行一個指令') + (p.cwd ? '\n在 ' + str(p.cwd, 500) : '') + (reason ? '\n' + reason : ''), scopes };
  }
  if (method === 'item/fileChange/requestApproval') {
    const changes = item && Array.isArray(item.changes) ? item.changes : [];
    const paths = changes.map((c) => (c && c.path ? String(c.path) : '')).filter(Boolean).join('、').slice(0, 1000);
    return { tool: 'Edit', text: (paths || str(p.grantRoot, 500) || '修改檔案')
      + (p.grantRoot ? '\n這次對話都允許的範圍：' + str(p.grantRoot, 500) + ' 底下' : '') + (reason ? '\n' + reason : ''), scopes };
  }
  // item/permissions/requestApproval: widen the permission profile
  const perm = p.permissions && typeof p.permissions === 'object' ? p.permissions : {};
  const parts = [];
  const fsPerm = perm.fileSystem && typeof perm.fileSystem === 'object' ? perm.fileSystem : {};
  for (const k of ['read', 'write']) for (const x of Array.isArray(fsPerm[k]) ? fsPerm[k] : []) parts.push((k === 'read' ? '讀 ' : '寫 ') + str(x, 300));
  const SPECIAL = { root: '整台電腦根目錄', minimal: '系統最小路徑', tmpdir: '暫存資料夾', slash_tmp: '/tmp' };
  for (const e of Array.isArray(fsPerm.entries) ? fsPerm.entries : []) {
    if (!e || !e.path) continue;
    const where = e.path.type === 'special'
      ? (SPECIAL[e.path.value && e.path.value.kind] || ('特殊路徑 ' + str(e.path.value && e.path.value.kind, 40)))
      : str(e.path.path || e.path.pattern || '', 300);
    parts.push(str(e.access, 20) + ' ' + where);
  }
  if (fsPerm.globScanMaxDepth) parts.push('掃描深度 ' + fsPerm.globScanMaxDepth);
  if (perm.network && perm.network.enabled) parts.push('連網');
  return { tool: '權限', text: (parts.filter(Boolean).join('、') || '放寬這一輪的權限範圍') + (reason ? '\n' + reason : ''), scopes };
}

// The JSON-RPC result answering one approval request. choice is a scope id
// from approvalCard, or 'deny'. A scope Codex did not offer falls back to
// 'once' - never wider than what was on the card.
function approvalDecision(method, params, choice) {
  const p = params && typeof params === 'object' ? params : {};
  if (method === 'item/permissions/requestApproval') {
    if (choice === 'deny') return { permissions: {}, scope: 'turn' };
    return { permissions: p.permissions && typeof p.permissions === 'object' ? p.permissions : {}, scope: choice === 'session' ? 'session' : 'turn' };
  }
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    // legacy ReviewDecision: no plain deny - abort is deny-and-stop
    if (choice === 'deny') return { decision: 'abort' };
    if (choice === 'session') return { decision: 'approved_for_session' };
    return { decision: 'approved' };
  }
  if (choice === 'deny') return { decision: 'decline' };
  if (choice === 'session') return { decision: 'acceptForSession' };
  if (choice === 'rule' && method === 'item/commandExecution/requestApproval'
    && Array.isArray(p.proposedExecpolicyAmendment) && p.proposedExecpolicyAmendment.length) {
    return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: p.proposedExecpolicyAmendment } } };
  }
  return { decision: 'accept' };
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

module.exports = { BIN, INSTALL_HINT, findBin, findCodex, spawnPlan, quoteArg, str, argsFor, threadParams, turnParams, configAuth, normalize, APPROVAL_METHODS, approvalCard, approvalDecision, isQuotaError, isWarning, warningText, syncSkills, skillSources, renameSkillName };
