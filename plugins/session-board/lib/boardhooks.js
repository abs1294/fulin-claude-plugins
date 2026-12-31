'use strict';
// Board-side hook proxy, phase 1 (2026-12-18): the events a provider cannot
// do itself, run by the board around the turns it launches.
//
//   Copilot UserPromptSubmit - Copilot's own userPromptSubmitted ignores hook
//     output (observe-only), so the board runs those hooks BEFORE sending:
//     a block means the prompt is not sent and the reason is shown, an
//     additionalContext is merged into the prompt. Every send entrance goes
//     through Channels.send (page, schedule, LINE, another conversation, handoff),
//     so proxying in lib/chat.js covers them all. The event is no longer
//     converted into Copilot's hook config (lib/portability.js), or the hook
//     would run twice - once here with effect, once there without.
//   PostToolUseFailure - no counterpart on any of the three. The board sees
//     tool failures in the turn's event stream and fires the hooks itself;
//     context they inject cannot join the running turn (the process is
//     already going), so it is merged into the next prompt instead - said
//     plainly in the ledger.
//   Codex Notification - Codex has no such event. The board fires it when a
//     Codex turn ends (idle_prompt) or dies (error). Copilot/Gemini have a
//     native event and are not proxied.
//
// Every handler type is proxied (phase 4): prompt/agent hooks are judged by
// the target CLI headless (its tokens, switchable off), http hooks are
// POSTed by the board - lib/hookhandlers.js does both, here and in the shim.
//
// Only board-launched conversations are covered: a provider CLI the user
// opens in a terminal themselves does not pass through here. The ledger
// marks these rows proxy, with that limit. Hooks run with a Claude-shaped
// payload on stdin, exactly as the shim feeds them; exit 2 or
// decision:block blocks, hookSpecificOutput.additionalContext and plain
// stdout (UserPromptSubmit) inject, systemMessage is shown. A hook that
// fails or times out never blocks a send by itself - Claude's own rule.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const Shell = require('./shell');   // hookShellPlan: how Claude Code runs a hook command
const P = require('./portability');
const HookHandlers = require('./hookhandlers');   // prompt/agent/http handlers (phase 4)

const matcherHit = (matcher, subject) => {
  if (!matcher || matcher === '*') return true;
  try { return new RegExp('^(?:' + matcher + ')$').test(subject); }
  catch (e) { return subject === matcher; }
};

// The command hooks for one event: personal + enabled plugins, plus the
// conversation folder's project hooks (phase 2, 2026-12-19) - the same
// sources conversion reads, so a proxied project hook fires exactly where a
// converted one would.
function hooksFor(homeDir, event, cwd = '', o = {}) {
  const seen = new Set();
  // (a folder this provider is not to act on: the personal hooks alone - P.actingCwd)
  const layer = P.actingCwd(homeDir, cwd, o.provider);
  return P.hookSources(homeDir, layer, layer ? 'all' : 'personal').filter((h) => {
    if (h.event !== event || !h.handler) return false;
    const type = h.handler.type || 'command';
    if (type === 'command' && !h.handler.command) return false;
    if (type !== 'command' && !HookHandlers.HANDLER_TYPES.includes(type)) return false;
    if ((type === 'prompt' || type === 'agent') && o.promptHooks === false) return false;
    if (type !== 'command' && HookHandlers.handlerError(h.handler)) return false;
    // The same hook listed in personal and project settings runs once,
    // as conversion already dedupes it - twice would inject twice.
    const key = h.event + '|' + h.matcher + '|' + (h.plugin ? h.root || '' : '') + '|' + JSON.stringify(h.handler);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
// The handler if condition, as the shim judges it: a scope the board cannot
// see counts as matching, so a deny hook is never skipped unjudged.
function ifHit(h, payload) {
  const spec = typeof h.handler.if === 'string' ? h.handler.if.trim() : '';
  if (!spec || !payload.tool_name) return true;
  const m = /^([^(]+)(?:\((.*)\))?$/.exec(spec);
  if (!m) return true;
  const base = m[1].trim(), scope = (m[2] || '').trim();
  const glob = (pat, str) => {
    const parts = String(pat).split('*'); let at = 0;
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      const found = str.indexOf(parts[i], at);
      if (found < 0 || (i === 0 && found !== 0)) return false;
      at = found + parts[i].length;
    }
    return parts[parts.length - 1] === '' || at === str.length;
  };
  if (base !== '*' && !glob(base, String(payload.tool_name))) return false;
  if (!scope || scope === '*') return true;
  const cmd = payload.tool_input && typeof payload.tool_input === 'object' ? String(payload.tool_input.command || '') : '';
  if (payload.tool_name === 'Bash' && cmd) {
    // Segment-level, colon scopes included (Bash(rm:*)): a compound
    // command's later segment counts, a longer name does not.
    return P.bashCommands(cmd).some((seg) => P.segmentMatchesScope(scope, seg));
  }
  return true;
}
// once: true, per session - the same record file the shim keeps.
function onceSeen(homeDir, h, payload) {
  if (!h.handler.once) return false;
  try {
    const dir = P.statePaths(homeDir).stateDir;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'hook-once.jsonl');
    const key = crypto.createHash('sha1')
      .update(h.event + '|' + h.matcher + '|' + JSON.stringify(h.handler)).digest('hex').slice(0, 16)
      + '|' + String(payload.session_id || '');
    let seen = '';
    try { seen = fs.readFileSync(file, 'utf8'); } catch (e) {}
    if (seen.split('\n').includes(key)) return true;
    if (seen.length > 1024 * 1024) fs.writeFileSync(file, key + '\n', { mode: 0o600 });
    else fs.appendFileSync(file, key + '\n', { mode: 0o600 });
  } catch (e) {}
  return false;
}
// The spec a non-command handler runs as, model mapped for the provider.
function handlerSpec(homeDir, h, o) {
  const root = snapshotRoot(homeDir, h);
  const spec = { type: h.handler.type, timeout: HookHandlers.timeoutOf(h.handler) };
  if (h.plugin) spec.root = root;
  if (h.handler.type === 'http') {
    spec.url = h.handler.url;
    if (h.handler.headers) spec.headers = h.handler.headers;
    if (h.handler.allowedEnvVars) spec.allowedEnvVars = h.handler.allowedEnvVars;
  } else {
    spec.prompt = P.resolveRoot(h.handler.prompt, root);
    if (h.handler.model) {
      const mapped = P.mapModel(h.handler.model, o.provider || '', o.modelMap);
      if (mapped) spec.model = mapped;
    }
  }
  return spec;
}

function parseAnswer(stdout, stderr, status) {
  const out = { blocked: false, reason: '', contexts: [], systemMessages: [], error: '' };
  const text = String(stdout || '').trim();
  let obj = null;
  if (text) {
    try { obj = JSON.parse(text); }
    catch (e) { try { obj = JSON.parse(text.split('\n').filter(Boolean).pop()); } catch (e2) {} }
  }
  if (status === 2) {
    out.blocked = true;
    out.reason = String(stderr || '').trim() || text || 'hook 擋下了';
    return out;
  }
  if (!obj || typeof obj !== 'object') {
    if (text) out.contexts.push(text);   // plain stdout is context on UserPromptSubmit, as in Claude
    return out;
  }
  const hso = obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object' ? obj.hookSpecificOutput : {};
  const decision = hso.permissionDecision || obj.permissionDecision;
  if (obj.decision === 'block' || decision === 'deny') {
    out.blocked = true;
    out.reason = String(hso.permissionDecisionReason || obj.permissionDecisionReason || obj.reason || 'hook 擋下了');
  }
  const ctx = hso.additionalContext || obj.additionalContext;
  if (ctx) out.contexts.push(String(ctx));
  if (obj.systemMessage) out.systemMessages.push(String(obj.systemMessage));
  // continue:false is a stop, not a note (#31): it blocks.
  if (obj.continue === false) {
    out.blocked = true;
    out.reason = String(obj.stopReason || out.reason || 'hook 以 continue:false 擋下了');
  }
  return out;
}

// A plugin hook runs from the board's snapshot of the plugin (phase 3,
// lib/portability.js), same as the converted native hooks: the source
// plugin being deleted or renamed must not break the proxied run either.
function snapshotRoot(homeDir, h, report) {
  if (!h.plugin || !h.root) return h.root;
  try { return P.snapshotPlugin(homeDir, h.label, h.root, report || { degraded: [] }); }
  catch (e) { return h.root; }
}
function hookCommand(homeDir, h, report) {
  const root = snapshotRoot(homeDir, h, report);
  let command = P.shellResolve(h.handler.command, { CLAUDE_PLUGIN_ROOT: root });   // a shell reads it: forward slashes, quoted where needed
  if (root !== h.root) {
    command = command.split(h.root).join(root)
      .split(h.root.split(path.sep).join('/')).join(root.split(path.sep).join('/'));
  }
  return { command, root };
}
// The settings env rides with it (measured 2026-12-27, a real agy turn: a hook agy ran itself had the project's settings
// env - the board puts it on the CLI's process - while the UserPromptSubmit the board ran for it had none of it; in
// Claude every hook has it). Settings env only, never a provider's MCP secrets; PATH stays the board's own, as it does
// for the CLI (lib/chat.js _turnRunBody).
function hookEnv(homeDir, h, payload, provider, root) {
  let settings = {};
  try { settings = P.envFor(homeDir, P.actingCwd(homeDir, payload.cwd || '', provider), 'hook') || {}; } catch (e) { settings = {}; }
  const env = Object.assign({}, process.env, settings, {
    PATH: process.env.PATH,
    CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || payload.cwd || '',
    SESSION_BOARD_HOOK_PROVIDER: provider || '',
    SESSION_BOARD_HOOK_PROXY: '1',
  });
  const effRoot = root || h.root;
  // The hook's own root wins over any inherited one; a non-plugin hook
  // must not inherit another plugin's root (#30).
  if (h.plugin && effRoot) env.CLAUDE_PLUGIN_ROOT = effRoot;
  else delete env.CLAUDE_PLUGIN_ROOT;
  return env;
}
const timeoutOf = (h) => {
  const t = Number(h.handler && h.handler.timeout);
  if (Number.isFinite(t) && t > 0) return Math.min(t, 600) * 1000;
  return ((h.handler && h.handler.type && h.handler.type !== 'command')
    ? HookHandlers.timeoutOf(h.handler) : 60) * 1000;
};
const subjectOf = (event, payload) => event === 'PostToolUseFailure' ? String(payload.tool_name || '')
  : event === 'Notification' ? String(payload.notification_type || '')
  : '';   // UserPromptSubmit: Claude does not matcher-filter it

// A non-command handler in a child (judge/POST off the board's thread);
// detached for async hooks, whose output cannot block or inject.
const HANDLER_RUNNER = 'let raw="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>raw+=d);'
  + 'process.stdin.on("end",()=>{const j=JSON.parse(raw);'
  + 'const H=require(' + JSON.stringify(path.join(__dirname, 'hookhandlers.js')) + ');'
  + 'process.stdout.write(JSON.stringify(H.runHandlerSync(j.spec,j.payload,{provider:j.provider,cwd:j.cwd})));});';
// A command hook run as Claude Code runs it (lib/shell.js hookShellPlan): bash - Git Bash on Windows, not cmd.exe -
// or PowerShell for shell: "powershell". Every command-hook run here goes through this one place.
function hookProc(h, command, opts, sync) {
  const plan = Shell.hookShellPlan(h.handler && h.handler.shell === 'powershell' ? 'powershell' : 'bash', command);
  const o = Object.assign({}, opts, { shell: plan.shell, windowsHide: true });
  return sync ? spawnSync(plan.file, plan.args, o) : spawn(plan.file, plan.args, o);
}
// A command hook that ended with a code other than 0 (success) or 2 (block) failed: Claude Code says so and goes on,
// and so does the board (2026-12-20 review: "Cannot find module" ended 1 and the board said nothing at all).
// When the command is written for cmd.exe - a bare C:\x\y path, a %VAR% - the reason is most likely that it now
// runs under bash as in Claude Code: said in plain words, the command itself is never rewritten.
function cmdExeHint(h) {
  if (process.platform !== 'win32' || (h.handler && h.handler.shell === 'powershell')) return '';
  const c = String((h.handler && h.handler.command) || '');
  const backslashPath = /(^|[\s=])[A-Za-z]:\\|(^|[\s=])\.{0,2}\\[A-Za-z0-9_]/.test(c);
  const percentVar = /%[A-Za-z_][A-Za-z0-9_()]*%/.test(c);
  if (!backslashPath && !percentVar) return '';
  return '（這條指令像是寫給 cmd.exe 的：看板和 Claude Code 一樣用 Git Bash 跑 hook，'
    + (backslashPath ? '沒加引號的 C:\\… 反斜線路徑會被 bash 吃掉，改成 C:/… 或整段加引號' : '')
    + (backslashPath && percentVar ? '；' : '')
    + (percentVar ? '%變數% 在 bash 不會展開，改成 $變數' : '') + '）';
}
function failText(h, event, status, stderr) {
  // the line that says what went wrong (Error: Cannot find module ..., command not found), else the last one
  const lines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tail = (lines.find((l) => /error|not found|no such file|cannot|denied/i.test(l)) || lines[lines.length - 1] || '').slice(0, 200);
  return 'hook ' + h.label + ' ' + event + ' 失敗（結束碼 ' + status + '）' + (tail ? '：' + tail : '') + cmdExeHint(h);
}
function spawnHandler(homeDir, h, event, payload, o, detached) {
  const p = spawn(process.execPath, ['-e', HANDLER_RUNNER], {
    env: hookEnv(homeDir, h, payload, o.provider, snapshotRoot(homeDir, h)),
    cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
    windowsHide: true, ...(detached ? { detached: true, stdio: ['pipe', 'ignore', 'ignore'] } : {}),
  });
  p.stdin.on('error', () => {});
  try { p.stdin.end(JSON.stringify({ spec: handlerSpec(homeDir, h, o), payload, provider: o.provider || '', cwd: payload.cwd || '' })); } catch (e) {}
  if (detached) { p.on('error', () => {}); p.unref(); }
  return p;
}

// Synchronous run, for UserPromptSubmit: the send waits for the verdict, as
// it does in Claude. Returns {blocked, reason, contexts, systemMessages,
// errors:[why]} - errors are hooks that failed/timed out; they do not block.
function runHooksSync(homeDir, event, payload, o = {}) {
  const out = { blocked: false, reason: '', contexts: [], systemMessages: [], errors: [], ran: 0 };
  for (const h of hooksFor(homeDir, event, payload.cwd || '', o)) {
    if (event !== 'UserPromptSubmit' && !matcherHit(h.matcher, subjectOf(event, payload))) continue;
    if (!ifHit(h, payload) || onceSeen(homeDir, h, payload)) continue;
    const type = h.handler.type || 'command';
    if (type !== 'command') {
      if (h.handler.async || h.handler.asyncRewake) {
        // Background, output cannot block or inject (ledger says so).
        try { spawnHandler(homeDir, h, event, payload, o, true); out.ran++; } catch (e) {}
        continue;
      }
      const a = HookHandlers.runHandlerSync(handlerSpec(homeDir, h, o), payload,
        { provider: o.provider, cwd: payload.cwd, env: hookEnv(homeDir, h, payload, o.provider, snapshotRoot(homeDir, h)) });
      out.ran++;
      if (a.error) out.errors.push('hook ' + h.label + ' ' + event + '：' + a.error);
      out.contexts.push(...a.contexts);
      out.systemMessages.push(...a.systemMessages);
      if (a.blocked) { out.blocked = true; out.reason = a.reason; break; }
      continue;
    }
    const { command, root } = hookCommand(homeDir, h);
    if (h.handler.async || h.handler.asyncRewake) {
      // Background, output cannot block or inject (ledger says so).
      try {
        const child = hookProc(h, command, { env: hookEnv(homeDir, h, payload, o.provider, root), cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(), detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
        child.on('error', () => {});
        try { child.stdin.end(JSON.stringify(payload)); } catch (e) {}
        child.unref();
        out.ran++;
      } catch (e) {}
      continue;
    }
    let run;
    try {
      run = hookProc(h, command, {
        input: JSON.stringify(payload), encoding: 'utf8',
        env: hookEnv(homeDir, h, payload, o.provider, root), cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
        timeout: timeoutOf(h), maxBuffer: 16 * 1024 * 1024,
      }, true);
    } catch (e) {
      out.errors.push('hook ' + h.label + ' ' + event + ' 跑不起來：' + String((e && e.message) || e).slice(0, 160));
      continue;
    }
    out.ran++;
    if (run.error && run.error.code === 'ETIMEDOUT') {
      out.errors.push('hook ' + h.label + ' ' + event + ' 超時（' + Math.round(timeoutOf(h) / 1000) + ' 秒），這次不擋');
      continue;
    }
    if (run.error) { out.errors.push('hook ' + h.label + ' ' + event + ' 跑不起來：' + String(run.error.message || run.error).slice(0, 160) + cmdExeHint(h)); continue; }
    if (run.status !== 0 && run.status !== 2) out.errors.push(failText(h, event, run.status === null ? (run.signal || '?') : run.status, run.stderr));
    const a = parseAnswer(run.stdout, run.stderr, run.status);
    out.contexts.push(...a.contexts);
    out.systemMessages.push(...a.systemMessages);
    if (a.blocked) { out.blocked = true; out.reason = a.reason; break; }   // first block decides, as in Claude
  }
  return out;
}

// Async run, for PostToolUseFailure / Notification: the turn is already
// going (or just ended), so the board's main thread must not wait on a hook.
// Contexts come back to the caller, which merges them into the next prompt.
function runHooks(homeDir, event, payload, o = {}) {
  const jobs = hooksFor(homeDir, event, payload.cwd || '', o)
    .filter((h) => matcherHit(h.matcher, subjectOf(event, payload)) && ifHit(h, payload) && !onceSeen(homeDir, h, payload))
    .map((h) => () => new Promise((resolve) => {
      const type = h.handler.type || 'command';
      if (type !== 'command') {
        if (h.handler.async || h.handler.asyncRewake) {
          try { spawnHandler(homeDir, h, event, payload, o, true); } catch (e) {}
          resolve({ blocked: false, reason: '', contexts: [], systemMessages: [], error: '' });
          return;
        }
        // In a child, so a slow judge/POST does not stall the board.
        let p;
        try { p = spawnHandler(homeDir, h, event, payload, o, false); }
        catch (e) { resolve({ error: 'hook ' + h.label + ' ' + event + ' 跑不起來' }); return; }
        let stdout = '', done = false;
        const finish = (answer, why) => {
          if (done) return; done = true; clearTimeout(timer);
          if (why) { resolve({ error: 'hook ' + h.label + ' ' + event + ' ' + why }); return; }
          resolve(answer);
        };
        const timer = setTimeout(() => { try { p.kill(); } catch (e) {} finish(null, '超時（' + Math.round(timeoutOf(h) / 1000) + ' 秒），這次不擋'); }, timeoutOf(h) + 5000);
        if (timer.unref) timer.unref();
        p.stdout.on('data', (d) => { stdout = (stdout + d).slice(-1024 * 1024); });
        p.on('error', () => finish(null, '跑不起來，這次不擋'));
        p.on('close', () => {
          let a = null;
          try { a = JSON.parse(stdout); } catch (e) {}
          finish(a && typeof a === 'object'
            ? { blocked: !!a.blocked, reason: a.reason || '', contexts: a.contexts || [], systemMessages: a.systemMessages || [], error: a.error ? 'hook ' + h.label + ' ' + event + '：' + a.error : '' }
            : { blocked: false, reason: '', contexts: [], systemMessages: [], error: 'hook ' + h.label + ' ' + event + ' 沒有回應，這次不擋' });
        });
        return;
      }
      if (h.handler.async || h.handler.asyncRewake) {
        const { command, root } = hookCommand(homeDir, h);
        try {
          const child = hookProc(h, command, { env: hookEnv(homeDir, h, payload, o.provider, root), cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(), detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
          child.on('error', () => {});
          try { child.stdin.end(JSON.stringify(payload)); } catch (e) {}
          child.unref();
        } catch (e) {}
        resolve({ blocked: false, reason: '', contexts: [], systemMessages: [], error: '' });
        return;
      }
      const { command, root } = hookCommand(homeDir, h);
      let p;
      try {
        p = hookProc(h, command, {
          env: hookEnv(homeDir, h, payload, o.provider, root),
          cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
        });
      } catch (e) { resolve({ error: String((e && e.message) || e).slice(0, 160) }); return; }
      let stdout = '', stderr = '', done = false;
      const finish = (status, why) => {
        if (done) return; done = true; clearTimeout(timer);
        if (why) { resolve({ error: 'hook ' + h.label + ' ' + event + ' ' + why }); return; }
        const a = parseAnswer(stdout, stderr, status);
        if (status !== 0 && status !== 2) a.error = failText(h, event, status === null ? '?' : status, stderr);
        resolve(a);
      };
      const timer = setTimeout(() => { try { p.kill(); } catch (e) {} finish(null, '超時（' + Math.round(timeoutOf(h) / 1000) + ' 秒）'); }, timeoutOf(h));
      if (timer.unref) timer.unref();
      p.stdout.on('data', (d) => { stdout = (stdout + d).slice(-1024 * 1024); });
      p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-64 * 1024); });
      p.on('error', (e) => finish(null, '跑不起來：' + String((e && e.message) || e).slice(0, 120)));
      p.on('close', (code) => finish(code));
      p.stdin.on('error', () => {});
      try { p.stdin.end(JSON.stringify(payload)); } catch (e) {}
    }));
  const runAll = o.sequential
    ? jobs.reduce((chain, job) => chain.then(async (answers) => {
        if (answers.some((a) => a.blocked)) return answers;   // first block decides
        answers.push(await job());
        return answers;
      }), Promise.resolve([]))
    : Promise.all(jobs.map((job) => job()));
  return runAll.then((answers) => {
    const out = { blocked: false, reason: '', contexts: [], systemMessages: [], errors: [], ran: answers.length };
    for (const a of answers) {
      if (a.error) { out.errors.push(a.error); continue; }
      out.contexts.push(...a.contexts);
      out.systemMessages.push(...a.systemMessages);
      if (a.blocked && !out.blocked) { out.blocked = true; out.reason = a.reason; }
    }
    return out;
  });
}

// Unknown tool names the shim recorded (append-only jsonl beside the
// manifest), folded to one entry per provider+tool with a count.
function unknownTools(homeDir) {
  const file = path.join(P.statePaths(homeDir).stateDir, 'unknown-tools.jsonl');
  const byKey = new Map();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return []; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch (e) { continue; }
    if (!j || !j.tool) continue;
    const key = (j.provider || '') + '|' + j.tool;
    const cur = byKey.get(key) || { provider: j.provider || '', tool: String(j.tool), count: 0, lastAt: '' };
    cur.count++;
    if (j.at && j.at > cur.lastAt) cur.lastAt = j.at;
    byKey.set(key, cur);
  }
  return [...byKey.values()].sort((a, b) => (a.provider + a.tool).localeCompare(b.provider + b.tool));
}
function recordUnknownTool(homeDir, provider, tool, event) {
  if (!tool || P.normalizeToolName(tool).known) return false;
  try {
    const dir = P.statePaths(homeDir).stateDir;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'unknown-tools.jsonl');
    try { if (fs.statSync(file).size > 1024 * 1024) return false; } catch (e) {}
    fs.appendFileSync(file,
      JSON.stringify({ provider: provider || '', tool: String(tool), event: event || '', at: new Date().toISOString() }) + '\n');
    return true;
  } catch (e) { return false; }
}

module.exports = { hooksFor, runHooksSync, runHooks, parseAnswer, unknownTools, recordUnknownTool, hookEnv };
