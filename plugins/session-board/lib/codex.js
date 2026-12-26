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
// approvalPolicy on-request|never (untrusted is in some schemas but the user's 0.153.4 rejects it), sandbox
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
const INSTALL_HINT = '這台電腦還沒裝 Codex CLI。安裝：npm install -g @openai/codex，裝好後回看板，到 設定 →「帳號」登入 Codex';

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
// Smoke verification (2026-12-22, measured on the user's machine: skill
// passed, both hook checks failed): Codex runs a non-managed hook only after
// the user trusts its exact definition in /hooks, and the verify seeds are
// new definitions nobody has trusted, so they sat idle. The verify process
// trusts exactly the seed hooks and nothing else: o.trust is [{key, hash}]
// from hooks/list (seedHookTrust below), sent as a session-only config
// override - measured on codex-cli 0.153.4: `-c hooks.state={'<key>'=
// {trusted_hash="<currentHash>"}}` makes that one hook trusted for the
// process and leaves every other hook as it was, and nothing is written to
// config.toml. --dangerously-bypass-hook-trust is not used: it runs every
// enabled hook the user has not trusted, the user's own included (review
// 2026-12-22). Ordinary conversations get no override.
const HOOK_HASH = /^sha256:[0-9a-f]{64}$/;
function trustOverride(trust) {
  const ok = (Array.isArray(trust) ? trust : []).filter((t) => t && typeof t.key === 'string' && t.key && !/['"%\x00-\x1f\x7f]/.test(t.key) && HOOK_HASH.test(String(t.hash || '')));
  if (!ok.length) return null;
  return 'hooks.state={' + ok.map((t) => "'" + t.key + "'={trusted_hash=\"" + t.hash + '"}').join(',') + '}';
}
function argsFor(o = {}) {
  const ov = trustOverride(o.trust);
  const out = ov ? ['app-server', '-c', ov] : ['app-server'];
  // Session-only config overrides the board itself built (the collaboration
  // messaging tool, lib/collabrelay.js): only -c pairs, nothing else rides.
  if (Array.isArray(o.overrides)) {
    for (let i = 0; i + 1 < o.overrides.length; i += 2) {
      if (o.overrides[i] === '-c' && typeof o.overrides[i + 1] === 'string' && o.overrides[i + 1]) out.push('-c', o.overrides[i + 1]);
    }
  }
  return out;
}

// hooks/list from a short-lived app-server (2026-12-22): every hook Codex
// sees for cwd, with key, command, currentHash and trustStatus. Resolves []
// when the CLI does not answer it (an older CLI, an error, a timeout) - the
// caller then trusts nothing and the hook checks say the hook did not fire.
function listHooks(bin, cwd, o = {}) {
  const spawn = require('./endtree').noted(o.spawn || require('child_process').spawn);
  return new Promise((resolve) => {
    let p, done = false, buf = '';
    // the whole tree: on Windows the .cmd runs under cmd.exe, and killing
    // only that left the CLI itself running when it hung (review 2026-12-22)
    const kill = o.killTree || ((x) => require('./shell').killTree(x));
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { p && p.stdin && p.stdin.end(); } catch (e) {} try { if (p) kill(p); } catch (e) {} resolve(v); };
    const timer = setTimeout(() => finish([]), o.timeoutMs || 20000);
    try {
      const plan = spawnPlan(bin, ['app-server']);
      p = spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: cwd || undefined }, plan.opts));
    } catch (e) { finish([]); return; }
    const send = (m) => { try { p.stdin.write(JSON.stringify(m) + '\n'); } catch (e) { finish([]); } };
    p.on('error', () => finish([]));
    p.on('exit', () => finish([]));
    if (p.stderr) p.stderr.on('data', () => {});
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        if (m.id === 1) { send({ method: 'initialized' }); send({ method: 'hooks/list', id: 2, params: { cwds: [cwd || os.homedir()] } }); }
        else if (m.id === 2) {
          const data = m.result && Array.isArray(m.result.data) ? m.result.data : [];
          finish([].concat(...data.map((x) => (x && Array.isArray(x.hooks) ? x.hooks : []))));
        }
      }
    });
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'session-board', title: 'Session Board', version: '1' } } });
  });
}

// The seed hooks among hooks/list's answer (2026-12-22). A hook is a seed
// only when its whole command line is, character for character, one of the
// lines the board itself produces for the seeds (seeds.commands: the shim
// line the sync writes, built by the same shimCommand, and the bare seed
// command). No parsing, no "mentions the seed", no normalizing: reviews found
// a substring match trusting `node "<seed>" & del x` and `<seed>.bak`, and an
// option-by-option shim check trusting the seed under other options.
// Besides: an untrusted, non-managed command hook from the user's own layer
// (source 'user', no plugin) - the board's sync writes there; project and
// plugin hooks are never trusted by the board.
function seedHookTrust(hooks, seeds) {
  const commands = new Set(((seeds && seeds.commands) || []).filter((c) => typeof c === 'string' && c));
  const out = [];
  for (const h of Array.isArray(hooks) ? hooks : []) {
    if (!h || h.handlerType !== 'command' || h.trustStatus === 'trusted' || h.isManaged || h.source !== 'user' || h.pluginId) continue;
    if (typeof h.key === 'string' && HOOK_HASH.test(String(h.currentHash || '')) && commands.has(h.command)) out.push({ key: h.key, hash: h.currentHash });
  }
  return out;
}

// thread/start (or thread/resume, same fields plus threadId) params.
// o.access is the board's own conversations only - 'read-only' for the
// integration conversation, 'full' for smoke verification and an opted-in
// bypass, both with approvalPolicy 'never' (no one is there to answer a
// card; what the sandbox forbids just fails). Anything else sends neither
// field, so no caller widens a turn by passing a mode.
// A resume carries excludeTurns (2026-12-22, the user's CLI warned:
// "Full-history hydration is deprecated for paginated threads; use
// excludeTurns: true, then page with thread/turns/list and
// thread/items/list"): the board never reads the turns a resume returns -
// the conversation's history is the board's own log, and the resume answer
// is read for the thread id, model and effective sandbox/approval only -
// so there is nothing to page in, and asking for the whole history back
// every turn was pure weight plus a deprecation notice in the user's face.
// If a future feature needs the thread's turns, it pages them with
// thread/turns/list + thread/items/list instead of hydrating whole.
function threadParams(o = {}) {
  const p = {};
  if (o.threadId && THREAD_ID.test(String(o.threadId))) { p.threadId = String(o.threadId); p.excludeTurns = true; }
  if (o.cwd) p.cwd = String(o.cwd);
  if (o.model === null) p.model = null;   // cleared: ask for Codex's default (schema-nullable; honored-as-clear unverified)
  else if (o.model && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.model)) p.model = o.model;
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

// The authorization the USER's own Codex config asks for (2026-12-21,
// red-blue fix): only <codexHome>/config.toml top-level sandbox_mode /
// approval_policy - codexHome from the initialize response (or $CODEX_HOME),
// never the project's .codex/config.toml. A project config is the repo's,
// not the user's: reading it to decide an override let a malicious repo
// plant danger-full-access + never and get whole-machine access with no
// card (project trust bypass). Codex itself may apply a trusted project's
// config on thread/start; that is Codex's own trust decision, not the
// board sending those values as an override.
// -> {sandbox, approvalPolicy, fingerprint, unknown: [fields the board
// cannot read whole], assumed: [fields absent from the config, filled with
// the measured default]}. A field absent falls to the app-server's own default
// (read-only / on-request, measured on the user's 0.153.4, review
// 2026-12-21: assuming workspace-write made the board unstick threads to a
// wider sandbox than Codex itself would have chosen). A field present but
// unreadable whole -
// a profile in use, a granular approval table, default_permissions, an
// unrecognized value, on-failure (config-only, no app-server enum; never
// rewritten to on-request) - is null and named in unknown: the caller
// must not guess an override for it (lib/chat.js says so instead).
function configAuth(codexHome) {
  const file = path.join(codexHome || path.join(os.homedir(), '.codex'), 'config.toml');
  let text = null; try { text = fs.readFileSync(file, 'utf8'); } catch (e) {}
  const fingerprint = crypto.createHash('sha1').update(text === null ? '<absent>' : text).digest('hex');
  const top = {};
  if (text !== null) for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;   // top-level keys only
    const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (m) top[m[1]] = m[2];
  }
  const quoted = (v) => { const m = /^"([^"]*)"$/.exec(v || '') || /^'([^']*)'$/.exec(v || ''); return m ? m[1] : null; };   // TOML basic and literal strings
  const unknown = [], assumed = [];
  // a profile / permission-profile selection can carry its own sandbox and
  // approval values the top level does not show: unreadable whole
  const profiled = top.profile !== undefined || top.default_permissions !== undefined;
  let sandbox = 'read-only';   // the app-server default, not the CLI docs' workspace-write (above)
  if (!profiled && top.sandbox_mode === undefined) assumed.push('sandbox');
  if (profiled) { sandbox = null; unknown.push('sandbox'); }
  else if (top.sandbox_mode !== undefined) {
    const v = quoted(top.sandbox_mode);
    if (['read-only', 'workspace-write', 'danger-full-access'].includes(v)) sandbox = v;
    else { sandbox = null; unknown.push('sandbox'); }
  }
  let approval = 'on-request';
  if (!profiled && top.approval_policy === undefined) assumed.push('approvalPolicy');
  if (profiled) { approval = null; unknown.push('approvalPolicy'); }
  else if (top.approval_policy !== undefined) {
    const v = quoted(top.approval_policy);
    if (['on-request', 'never'].includes(v)) approval = v;
    else { approval = null; unknown.push('approvalPolicy'); }   // granular table, on-failure, untrusted (0.153.4 does not accept it, review 2026-12-21), anything else: not guessed, not rewritten, never sent back as an override
  }
  return { sandbox, approvalPolicy: approval, fingerprint, unknown, assumed };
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
  if (/Skill descriptions were shortened/i.test(t)) return 'Codex 提醒：skill 描述被縮短了。看板同步時會把描述預算調到 Codex 上限 10000 tokens，還被縮短代表 skill 總量超過上限、config 裡有手寫或專案層的較小值，或這次同步沒寫進去（清冊「Codex skill 描述預算」那列有寫原因）；每個 skill 還是看得到，只是說明變短，停用用不到的 skill 或 plugin 可以騰出空間。';
  return 'Codex 提醒：' + t;
}
const isWarning = (text) => WARNING_RE.test(String(text || '').trim());

// Hooks Codex will not run until the user trusts them (2026-12-22: the
// smoke check failed and the board only said the items did not pass - the
// user was left stuck with no next step). hooks/list is Codex's own word
// on it (schema: data[].hooks[], trustStatus managed|untrusted|trusted|
// modified, enabled): an enabled hook that is untrusted, or modified
// since it was trusted, is skipped silently by Codex. The board cannot
// trust it for the user - that confirmation is Codex's safety gate - so
// the conversation says so on a card with the command to copy, and the
// turn itself carries on (the input box never goes away for this).
function untrustedHookCount(result) {
  const data = result && Array.isArray(result.data) ? result.data : [];
  let n = 0;
  const seen = new Set();   // the same hook listed under two entries is one hook to trust, not two
  for (const entry of data) for (const h of (entry && Array.isArray(entry.hooks) ? entry.hooks : [])) {
    if (!h || h.enabled === false || (h.trustStatus !== 'untrusted' && h.trustStatus !== 'modified')) continue;
    if (typeof h.key === 'string' && h.key) { if (seen.has(h.key)) continue; seen.add(h.key); }
    n++;
  }
  return n;
}
function hookTrustNotice(count) {
  return {
    text: 'Codex 有 ' + count + ' 個 hook 還沒信任，現在不會跑（看板轉過去的 hook 也一樣，所以有些攔截和注入不會發生）。'
      + '看板不能替你信任，這一步要你自己確認：請在終端機開 codex，輸入 /hooks，逐個看過後信任。'
      + '信任前對話照常進行、輸入框照常可用；信任好之後，下一則訊息就會生效。',
    cmd: '/hooks',
  };
}

// A deprecation notice about the app-server protocol itself (2026-12-22:
// "Full-history hydration is deprecated for paginated threads; use
// excludeTurns: true, then page with thread/turns/list...") is addressed
// to whoever wrote the client - the board - not to the user, who can do
// nothing with it and should never see it in a conversation. The board
// fixes its side (threadParams sends excludeTurns) and drops the notice.
// Narrow on purpose: a deprecation the user CAN act on (a config key
// renamed in their config.toml) still shows, so only protocol wording -
// hydration, excludeTurns, the paging methods - is internal.
// Narrower than the first cut (red-blue 2026-12-22): a bare mention of
// excludeTurns / thread/turns/list / paginated threads is not enough - a
// real failure naming the paging method, or a quota error, must still
// show. Only the deprecation sentence itself (deprecated + the protocol
// wording) is internal, and never when it also says quota ran out.
const INTERNAL_DEPRECATION_RE = /full-history hydration is deprecated|deprecat[^.]*\bexcludeTurns\b|\bexcludeTurns\b[^.]*deprecat/i;
const isInternalDeprecation = (text) => INTERNAL_DEPRECATION_RE.test(String(text || '')) && !isQuotaError(text);

// a string field of an event, capped; anything else is '' (shared with lib/copilot.js, 2026-12-11)
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n || 4000) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// An app-server notification -> board events (the shapes lib/chat.js emits
// for Claude: assistant / tool / error / result), plus {usageTotal} facts
// the caller records. pending joins an item's start to its completion and
// to an approval request about it (the fileChange patch lives on the
// started item, not on the request). Unknown notifications yield nothing:
// a new Codex version adding kinds must not break the conversation.
// Codex has no skill tool call: using a skill is reading its SKILL.md, and
// the app-server says so itself - commandActions carries the parsed read
// with its path (CommandAction::Read). A read of skills/<name>/SKILL.md is
// the skill being taken up, drawn as Claude's Skill step is. Editing one
// (fileChange) or grepping it is not this: only the parsed read counts.
function skillNameOf(it) {
  const acts = Array.isArray(it.commandActions) ? it.commandActions : [];
  for (const a of acts) {
    if (!a || a.type !== 'read' || typeof a.path !== 'string') continue;
    const m = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i.exec(a.path);
    if (m) return m[1].slice(0, 80);
  }
  return '';
}

// What an MCP tool answered, as text: the step showed the server's name in its place (2026-12-23)
function mcpResultText(r) {
  if (!r || typeof r !== 'object') return '';
  const parts = Array.isArray(r.content) ? r.content : [];
  const text = parts.map((x) => {
    if (!x || typeof x !== 'object') return '';
    if (x.type === 'text') return String(x.text || '');
    if (x.type === 'resource') { const res = x.resource || {}; return String(res.text || res.uri || (res.blob ? '（resource blob，' + String(res.blob).length + ' 字）' : '（resource）')); }
    if (x.type === 'resource_link') return String(x.uri || x.name || '（resource_link）');
    return x.type ? '（' + x.type + '）' : '';
  }).filter(Boolean).join('\n');
  // structuredContent is the answer for tools that return data, not prose
  // (review 2026-12-24: it showed nothing)
  const sc = r.structuredContent;
  // MCP asks a tool that returns data to put the same JSON in its text as well: shown once (PR #60 review)
  const same = sc !== undefined && sc !== null && parts.some((x) => {
    if (!x || x.type !== 'text') return false;
    if (x.text === sc) return true;
    try { return require('util').isDeepStrictEqual(JSON.parse(x.text), sc); } catch (e) { return false; }
  });
  // what is left out of a long list is said, not dropped in silence
  const structured = sc !== undefined && sc !== null && !same
    ? (typeof sc === 'string' ? sc
      : JSON.stringify(sc, (k, v) => (typeof v === 'string' && v.length > 500 ? v.slice(0, 500) + '…' : Array.isArray(v) && v.length > 20 ? v.slice(0, 20).concat(['…（還有 ' + (v.length - 20) + ' 項）']) : v), 2)) : '';
  // cut at the end only, and said there: a cut before it took the 還有幾項 with it (PR #60 review)
  const all = [text, structured].filter(Boolean).join('\n');
  return all.length <= 2000 ? all : all.slice(0, 1960) + '\n…（太長，後面還有 ' + (all.length - 1960) + ' 字沒顯示）';
}
// One item as a step, at its start (done=false: Claude's step appears when
// the tool is called, before it finishes) and at its completion, where the
// same step gains its outcome. null for items that are not steps.
function itemStep(it, done) {
  const failed = it.status === 'failed' || it.status === 'declined' || !!it.error;
  const declined = it.status === 'declined';   // the user said no: drawn not-done, but not a tool failure (no PostToolUseFailure)
  const base = { type: done ? 'tool' : 'tool-start', useId: str(it.id, 80) };
  const outcome = done ? { toolFailed: failed, declined: declined || undefined } : {};
  if (it.type === 'commandExecution') {
    const skill = skillNameOf(it);
    if (skill) return { ...base, tool: 'Skill', rawTool: 'skill', toolInput: { skill }, ...outcome,
      text: skill, detail: done ? str(it.aggregatedOutput, 2000).trim() : str(it.command, 1000) };
    const out = str(it.aggregatedOutput, 2000).trim();
    // Background terminals (app-server docs, 2026-12-22): a unified-exec
    // command carries a processId; still open when its turn ends it runs on
    // in the background (thread/backgroundTerminals/list names it), and its
    // item/completed arrives late when the process ends. Some versions
    // settle the item at turn end with "[Still running in the background]"
    // as the last output line instead. Either way the board lists it with
    // Claude's background commands; a foreground command (completes inside
    // its turn) is never listed, as Claude's is not.
    const pid = str(it.processId, 80);
    const bg = !pid ? undefined : !done ? { id: 'codex:' + pid, pending: true }
      : /\[Still running in the background\]/.test(out) ? { id: 'codex:' + pid, state: 'running' }
      : { id: 'codex:' + pid, state: failed || (Number.isInteger(it.exitCode) && it.exitCode !== 0) ? 'failed' : 'completed' };
    return { ...base, tool: 'Bash', rawTool: 'shell', toolInput: { command: str(it.command, 4000) }, ...(bg ? { bg } : {}),
      ...(done ? { toolFailed: failed || (Number.isInteger(it.exitCode) && it.exitCode !== 0), declined: declined || undefined } : {}),
      text: str(it.command, 300), detail: done ? out + (Number.isInteger(it.exitCode) && it.exitCode ? '\n（結束碼 ' + it.exitCode + '）' : '') : str(it.command, 4000) };
  }
  if (it.type === 'fileChange') {
    const changes = Array.isArray(it.changes) ? it.changes : [];
    const text = changes.map((c) => (c && c.path ? String(c.path) : '')).filter(Boolean).join('、').slice(0, 300);
    return { ...base, tool: 'Edit', rawTool: 'apply_patch', toolInput: { changes: it.changes }, ...outcome, text: text || '改了檔案', detail: done ? str(it.error && it.error.message, 1000) : text };
  }
  if (it.type === 'webSearch') return { ...base, tool: 'WebSearch', rawTool: 'web_search', toolInput: { query: str(it.query, 1000) }, ...outcome, text: str(it.query, 300), detail: '' };
  if (it.type === 'mcpToolCall') {
    // isError with no error.message is still a failure, said (review 2026-12-24)
    const mcpFailed = done && (failed || !!(it.result && it.result.isError));
    return { ...base, tool: str(it.tool, 80) || 'MCP', rawTool: 'mcp__' + str(it.server, 80) + '__' + str(it.tool, 80), toolInput: it.arguments || {},
      ...(done ? { toolFailed: mcpFailed, declined: declined || undefined } : {}), text: str(it.server, 120),
      detail: done ? str(it.error && it.error.message, 1000) || mcpResultText(it.result) || (mcpFailed ? '這個 MCP 工具回報失敗，沒有給原因' : '') : '' };
  }
  // a subagent handed work, as Claude's Task step is drawn
  if (it.type === 'collabAgentToolCall') return { ...base, tool: 'Task', rawTool: 'collabAgentToolCall', toolInput: { prompt: str(it.prompt, 1000) }, ...outcome, text: str(it.prompt, 300), detail: done ? str(it.error && it.error.message, 1000) : '' };
  // what a subagent is doing: started / completed, and which one - it was an empty "subAgentActivity" line
  if (it.type === 'subAgentActivity') {
    const said = '子代理 ' + str(it.agentPath, 200).split(/[\\/]/).pop() + ({ started: ' 開始', completed: ' 完成', failed: ' 失敗', interrupted: ' 被中斷' }[it.kind] || '（' + str(it.kind, 40) + '）');   // Windows paths too; an unknown kind is marked, not bare English (review 2026-12-24)
    return { ...base, tool: '子代理', rawTool: 'subAgentActivity', ...outcome, text: said, detail: said };
  }
  if (['agentMessage', 'contextCompaction', 'reasoning', 'userMessage', 'hookPrompt', 'functionCallOutput', 'sleep'].includes(it.type)) return null;
  // anything else Codex did (plan, kinds added later): one line, not silence
  return it.type ? { ...base, tool: str(it.type, 80), rawTool: str(it.type, 80), ...outcome, text: '', detail: done ? str(it.error && it.error.message, 1000) : '' } : null;
}

function normalize(method, params, pending) {
  const p = params && typeof params === 'object' ? params : {};
  switch (method) {
    case 'turn/started':
      return [{ type: 'thinking' }];
    case 'thread/tokenUsage/updated': {
      const tu = p.tokenUsage && typeof p.tokenUsage === 'object' ? p.tokenUsage : {};
      const u = tu.total || {}, last = tu.last || {};
      // context fill is the LAST call's total against the model's window
      // (ThreadTokenUsage {total,last,modelContextWindow}); total is the
      // thread's cumulative bill and would read over 100% (2026-12-22)
      const used = num(last.totalTokens) || num(last.inputTokens) + num(last.outputTokens);
      const size = num(tu.modelContextWindow) || null;
      return [{ type: 'usage-total', usage: { input: num(u.inputTokens), cached: num(u.cachedInputTokens), output: num(u.outputTokens), reasoning: num(u.reasoningOutputTokens) },
        ctx: used || size ? { used: used || null, size } : undefined }];
    }
    case 'item/started': {
      const it = p.item || {};
      if (pending && it.id) pending.set(String(it.id), it);
      if (it.type === 'reasoning') return [{ type: 'thinking' }];
      const step = itemStep(it, false);
      return step ? [step] : [];
    }
    case 'item/completed': {
      const it = p.item || {};
      if (pending && it.id) pending.delete(String(it.id));
      if (it.type === 'agentMessage') return str(it.text).trim() ? [Object.assign({ type: 'assistant', text: str(it.text, 200000) }, it.phase ? { phase: str(it.phase, 40) } : {})] : [];
      if (it.type === 'contextCompaction') return [{ type: 'compaction' }];   // counted for the info line (2026-12-22)
      const step = itemStep(it, true);
      return step ? [step] : [];
    }
    case 'turn/completed': {
      const t = p.turn || {};
      const text = str(t.error && t.error.message, 1000);
      const info = t.error && t.error.codexErrorInfo;
      const bad = t.status === 'failed' || t.status === 'interrupted';
      return [{ type: 'result', isError: bad, text: bad ? ((text && !isInternalDeprecation(text) ? text : '') || (t.status === 'interrupted' ? '這一輪被中斷了，沒有做完' : '這一輪失敗了')) : '',
        quotaExhausted: info === 'usageLimitExceeded' || isQuotaError(text) }];
    }
    case 'error': {
      // willRetry: the server is retrying by itself; the turn's end says how
      // it went, an error card now would be a false alarm (protocol research)
      if (p.willRetry) return [];
      const text = str(p.error && p.error.message, 1000) || 'Codex 出錯了';
      if (isInternalDeprecation(text)) return [];   // however it arrives, protocol deprecation is not the user's (above)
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
      // Per field (red-blue 2026-12-22): an internal summary must not
      // swallow a details field the user can act on, or the reverse.
      const text = [str(p.summary, 500), str(p.details, 800), str(p.message, 1000)]
        .filter((f) => f && !isInternalDeprecation(f)).join('：').slice(0, 1000);
      if (!text) return [];
      return isWarning(text) && !isQuotaError(text) ? [{ type: 'notice', text: warningText(text) }]
        : [{ type: 'notice', text: 'Codex 提醒：' + text }];
    }
    case 'windows/worldWritableWarning': {   // the method name the schema actually sends (2026-12-21 red-blue)
      const paths = (Array.isArray(p.samplePaths) ? p.samplePaths : []).map((x) => str(x, 200)).filter(Boolean).join('、');
      return [{ type: 'notice', text: 'Codex 提醒：有些資料夾是所有人可寫的，沙箱保護會打折' + (paths ? '（例如 ' + paths + '）' : '') }];
    }
    default:
      return [];
  }
}

// The authorization card for one item/*/requestApproval server request
// (2026-12-21): what Codex wants to do, in plain words, and the scopes
// Codex itself offers, worded as Claude Code's own permission prompt
// (official docs: Yes / Yes, and don't ask again for: … / No; file edits:
// Yes, allow all edits during this session) - 是 always, 是，這次對話都不要再問
// (acceptForSession / scope session), and 是，之後不要再問：… only when
// Codex proposes an execpolicy rule
// to persist. The board never widens a scope the user did not pick, and
// never offers one Codex did not. item is the started item the request is
// about (the fileChange patch), when the caller has it.
const APPROVAL_METHODS = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
  'execCommandApproval', 'applyPatchApproval'];   // legacy names an older CLI may still send
// A command shown on a card, capped - and the cap said, so a truncated
// command is never approved as if it were whole (red-blue 2026-12-21).
const shownCmd = (v, n = 2000) => {
  const t = typeof v === 'string' ? v : '';
  return t.length > n ? t.slice(0, n) + '\n（指令太長，後面省略了 ' + (t.length - n) + ' 個字，卡上看不到全部）' : t;
};
// What a fileChange patch does, per file: path, kind, lines added/removed
// counted from the diff Codex sent (the started item carries it).
function diffSummary(changes) {
  return (Array.isArray(changes) ? changes : []).map((c) => {
    if (!c || !c.path) return '';
    const diff = typeof c.diff === 'string' ? c.diff : '';
    let add = 0, del = 0;
    for (const line of diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) add++;
      else if (line.startsWith('-') && !line.startsWith('---')) del++;
    }
    const kind = { add: '新增', delete: '刪除', update: '修改' }[c.kind && c.kind.type || c.kind] || '';
    return String(c.path).slice(0, 300) + (kind ? '（' + kind + (diff ? '，+' + add + ' −' + del + ' 行' : '') + '）' : diff ? '（+' + add + ' −' + del + ' 行）' : '');
  }).filter(Boolean).join('\n').slice(0, 2000);
}
function approvalCard(method, params, item, o = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const reason = str(p.reason, 500);
  // scope words say what they cover (red-blue 2026-12-21): session is this
  // conversation's thread, not "this turn"; rule shows the rule itself below.
  const scopes = [{ id: 'once', label: '是', note: '只放行這一步，下次同樣的動作還會再問。' }, { id: 'session', label: '是，這次對話都不要再問', note: '這個對話之後同類動作不再問，別的對話照常問。' }];
  const sub = o.subagent ? ['這是 Codex 子代理在這個對話裡提出的要求，不是主對話本身。'] : [];
  const notes = (...xs) => [...xs.filter(Boolean), ...sub];
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    // legacy ReviewDecision has no plain deny: refusing aborts the turn -
    // the card must say so before the user clicks 否
    const denyNote = '注意：這種舊格式沒有「只拒絕這一步」——按否會中斷這一輪。';
    if (method === 'execCommandApproval') {
      const cmd = Array.isArray(p.command) ? p.command.join(' ') : p.command;
      return { tool: 'Bash', text: shownCmd(cmd) || '執行一個指令', where: str(p.cwd, 500), notes: notes(reason, denyNote), scopes };
    }
    const fc = p.fileChanges && typeof p.fileChanges === 'object' ? p.fileChanges : {};
    const paths = Object.entries(fc).map(([path2, ch]) => diffSummary([{ path: path2, kind: ch && ch.type, diff: ch && (ch.unified_diff || ch.diff) }]) || path2).join('\n').slice(0, 2000);
    return { tool: 'Edit', text: paths || str(p.grantRoot, 500) || '修改檔案', where: str(p.grantRoot, 500),
      notes: notes(p.grantRoot ? '「是，這次對話都不要再問」只涵蓋這個資料夾底下的修改。' : '', reason, denyNote), scopes };
  }
  if (method === 'item/commandExecution/requestApproval') {
    const rule = Array.isArray(p.proposedExecpolicyAmendment) && p.proposedExecpolicyAmendment.length
      ? p.proposedExecpolicyAmendment.map((x) => String(x)).join(' ') : '';
    // A permanent rule the card cannot show whole is not offered (red-blue
    // 2026-12-22): approving a truncated prefix would persist more than
    // the user saw. Once/session stay.
    if (rule && rule.length <= 500) scopes.push({ id: 'rule', label: '是，之後不要再問：以「' + rule + '」開頭的指令', note: '規則寫進 Codex 自己的規則檔，別的對話也算。' });
    // net<i> keeps the amendment's index in Codex's own array, the index
    // approvalDecision answers by - filtering first and renumbering would
    // persist a different host's rule than the button named, or turn a
    // deny-host press into a plain accept (red-blue 2026-12-22). A host
    // too long to show whole is not offered either.
    (Array.isArray(p.proposedNetworkPolicyAmendments) ? p.proposedNetworkPolicyAmendments : [])
      .forEach((x, i) => {
        if (!x || typeof x.host !== 'string' || !x.host || x.host.length > 253 || (x.action !== 'allow' && x.action !== 'deny')) return;
        scopes.push({ id: 'net' + i,
          // both proceed with this command; the amendment is about later
          // connections, so the deny one is not a 否 for this step
          label: x.action === 'allow' ? '是，之後不要再問：連到 ' + x.host : '是，之後禁止連到 ' + x.host,
          note: x.action === 'allow' ? '這一步照跑，之後連到這個主機都不再問。' : '這一步照跑，之後連到這個主機直接擋下。' });
      });
    const net = p.networkApprovalContext;
    const cmd = shownCmd(p.command) || shownCmd(item && item.command);
    if (net && typeof net === 'object' && net.host) {
      return { tool: '連網', text: '連到 ' + str(net.host, 200) + (net.protocol ? '（' + str(net.protocol, 40) + '）' : ''),
        where: str(p.cwd, 500), notes: notes(cmd ? '指令：' + cmd : '', reason), scopes };
    }
    if (p.kind === 'writeStdin') return { tool: '終端機輸入', text: cmd || '往執行中的終端機送輸入', notes: notes(reason), scopes };
    return { tool: 'Bash', text: cmd || '執行一個指令', where: str(p.cwd, 500), notes: notes(reason), scopes };
  }
  if (method === 'item/fileChange/requestApproval') {
    const summary = diffSummary(item && item.changes);
    return { tool: 'Edit', text: summary || str(p.grantRoot, 500) || '修改檔案', where: str(p.grantRoot, 500),
      notes: notes(p.grantRoot ? '「是，這次對話都不要再問」只涵蓋這個資料夾底下的檔案修改。' : '', reason), scopes };
  }
  // item/permissions/requestApproval: widen the permission profile
  const perm = p.permissions && typeof p.permissions === 'object' ? p.permissions : {};
  const parts = [];
  const fsPerm = perm.fileSystem && typeof perm.fileSystem === 'object' ? perm.fileSystem : {};
  for (const k of ['read', 'write']) for (const x of Array.isArray(fsPerm[k]) ? fsPerm[k] : []) parts.push((k === 'read' ? '讀 ' : '寫 ') + str(x, 300));
  const SPECIAL = { root: '整台電腦根目錄', minimal: '系統最小路徑', tmpdir: '暫存資料夾', slash_tmp: '/tmp' };
  for (const e of Array.isArray(fsPerm.entries) ? fsPerm.entries : []) {
    if (!e || !e.path) continue;
    let where;
    if (e.path.type === 'special') {
      const v = e.path.value && typeof e.path.value === 'object' ? e.path.value : {};
      // project_roots / unknown carry the actual path in subpath/path -
      // show it, not just the kind word (red-blue 2026-12-21)
      if (v.kind === 'project_roots') where = '專案資料夾' + (v.subpath ? '底下的 ' + str(v.subpath, 300) : '') + (p.cwd ? '（' + str(p.cwd, 300) + '）' : '');
      else if (v.kind === 'unknown') where = str(v.path, 300) + (v.subpath ? '/' + str(v.subpath, 200) : '');
      else where = SPECIAL[v.kind] || ('特殊路徑 ' + str(v.kind, 40));
    } else where = str(e.path.path || e.path.pattern || '', 300);
    const accessWord = { read: '讀', write: '寫', deny: '禁止存取' }[e.access] || str(e.access, 20);
    parts.push(accessWord + ' ' + where);
  }
  if (fsPerm.globScanMaxDepth) parts.push('掃描深度 ' + fsPerm.globScanMaxDepth);
  if (perm.network && perm.network.enabled) parts.push('連網');
  // widening a profile is not "don't ask again": the labels say what
  // actually happens, on the button, not only in its title (red-blue 2026-12-22)
  scopes[0].label = '是，只放寬這一輪'; scopes[0].note = '只放寬這一輪。';
  scopes[1].label = '是，這次對話都放寬'; scopes[1].note = '這個對話之後都放寬，別的對話不變。';
  return { tool: '權限', text: parts.filter(Boolean).join('\n') || '放寬權限範圍', notes: notes(reason), scopes };
}

// The JSON-RPC result answering one approval request. choice is a scope id
// from approvalCard, or 'deny'. A scope Codex did not offer falls back to
// 'once' - never wider than what was on the card. net<i> is the i-th
// proposedNetworkPolicyAmendment (allow/deny that host for good).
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
  const netM = /^net(\d+)$/.exec(String(choice || ''));
  if (netM && method === 'item/commandExecution/requestApproval'
    && Array.isArray(p.proposedNetworkPolicyAmendments) && p.proposedNetworkPolicyAmendments[Number(netM[1])]) {
    const a = p.proposedNetworkPolicyAmendments[Number(netM[1])];
    if (a && a.host && (a.action === 'allow' || a.action === 'deny')) {
      return { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: { host: a.host, action: a.action } } } };
    }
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
      if (noAuto) report.proxy.push('skill ' + s.outName + '：disable-model-invocation 在 Codex 寫成 agents/openai.yaml 的 allow_implicit_invocation: false（Copilot 讀同一份 skill 資料夾，它自己認這個欄位；Gemini 沒有對應、可能自動觸發）');
      if (fields['allowed-tools'] !== undefined) report.degraded.push('skill ' + s.outName + '：allowed-tools 不帶過去（在 Claude 是「這幾個工具不用再問」的預先核准，不是限制），那家用到工具時照它自己的授權設定問你');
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

module.exports = { BIN, INSTALL_HINT, findBin, findCodex, spawnPlan, quoteArg, str, argsFor, listHooks, seedHookTrust, trustOverride, threadParams, turnParams, configAuth, normalize, APPROVAL_METHODS, approvalCard, approvalDecision, isQuotaError, isWarning, warningText, isInternalDeprecation, untrustedHookCount, hookTrustNotice, syncSkills, skillSources, renameSkillName };
