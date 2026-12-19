'use strict';
// Board-side hook proxy, phase 1 (2026-12-18): the events a provider cannot
// do itself, run by the board around the turns it launches.
//
//   Copilot UserPromptSubmit - Copilot's own userPromptSubmitted ignores hook
//     output (observe-only), so the board runs those hooks BEFORE sending:
//     a block means the prompt is not sent and the reason is shown, an
//     additionalContext is merged into the prompt. Every send entrance goes
//     through Channels.send (page, schedule, LINE, collaboration, handoff),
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
// Only board-launched conversations are covered: a provider CLI the user
// opens in a terminal themselves does not pass through here. The ledger
// marks these rows proxy, with that limit. Hooks run with a Claude-shaped
// payload on stdin, exactly as the shim feeds them; exit 2 or
// decision:block blocks, hookSpecificOutput.additionalContext and plain
// stdout (UserPromptSubmit) inject, systemMessage is shown. A hook that
// fails or times out never blocks a send by itself - Claude's own rule.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const P = require('./portability');

const matcherHit = (matcher, subject) => {
  if (!matcher || matcher === '*') return true;
  try { return new RegExp('^(?:' + matcher + ')$').test(subject); }
  catch (e) { return subject === matcher; }
};

// The command hooks for one event: personal + enabled plugins, plus the
// conversation folder's project hooks (phase 2, 2026-12-19) - the same
// sources conversion reads, so a proxied project hook fires exactly where a
// converted one would.
function hooksFor(homeDir, event, cwd = '') {
  return P.hookSources(homeDir, cwd, cwd ? 'all' : 'personal').filter((h) => h.event === event
    && h.handler && h.handler.type === 'command' && h.handler.command);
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
  if (obj.continue === false && obj.stopReason) out.systemMessages.push(String(obj.stopReason));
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
  let command = P.resolveRoot(h.handler.command, root);
  if (root !== h.root) {
    command = command.split(h.root).join(root)
      .split(h.root.split(path.sep).join('/')).join(root.split(path.sep).join('/'));
  }
  return { command, root };
}
function hookEnv(h, payload, provider, root) {
  const env = Object.assign({}, process.env, {
    CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || payload.cwd || '',
    SESSION_BOARD_HOOK_PROVIDER: provider || '',
    SESSION_BOARD_HOOK_PROXY: '1',
  });
  const effRoot = root || h.root;
  if (h.plugin && effRoot && !env.CLAUDE_PLUGIN_ROOT) env.CLAUDE_PLUGIN_ROOT = effRoot;
  return env;
}
const timeoutOf = (h) => {
  const t = Number(h.handler && h.handler.timeout);
  return (Number.isFinite(t) && t > 0 ? Math.min(t, 600) : 60) * 1000;
};
const subjectOf = (event, payload) => event === 'PostToolUseFailure' ? String(payload.tool_name || '')
  : event === 'Notification' ? String(payload.notification_type || '')
  : '';   // UserPromptSubmit: Claude does not matcher-filter it

// Synchronous run, for UserPromptSubmit: the send waits for the verdict, as
// it does in Claude. Returns {blocked, reason, contexts, systemMessages,
// errors:[why]} - errors are hooks that failed/timed out; they do not block.
function runHooksSync(homeDir, event, payload, o = {}) {
  const out = { blocked: false, reason: '', contexts: [], systemMessages: [], errors: [], ran: 0 };
  for (const h of hooksFor(homeDir, event, payload.cwd || '')) {
    if (event !== 'UserPromptSubmit' && !matcherHit(h.matcher, subjectOf(event, payload))) continue;
    const { command, root } = hookCommand(homeDir, h);
    let run;
    try {
      run = spawnSync(command, {
        shell: true, input: JSON.stringify(payload), encoding: 'utf8',
        env: hookEnv(h, payload, o.provider, root), cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
        timeout: timeoutOf(h), maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      });
    } catch (e) {
      out.errors.push('hook ' + h.label + ' ' + event + ' 跑不起來：' + String((e && e.message) || e).slice(0, 160));
      continue;
    }
    out.ran++;
    if (run.error && run.error.code === 'ETIMEDOUT') {
      out.errors.push('hook ' + h.label + ' ' + event + ' 超時（' + Math.round(timeoutOf(h) / 1000) + ' 秒），這次不擋');
      continue;
    }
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
  const jobs = hooksFor(homeDir, event, payload.cwd || '')
    .filter((h) => matcherHit(h.matcher, subjectOf(event, payload)))
    .map((h) => new Promise((resolve) => {
      const { command, root } = hookCommand(homeDir, h);
      let p;
      try {
        p = spawn(command, {
          shell: true, env: hookEnv(h, payload, o.provider, root),
          cwd: payload.cwd && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
          windowsHide: true,
        });
      } catch (e) { resolve({ error: String((e && e.message) || e).slice(0, 160) }); return; }
      let stdout = '', stderr = '', done = false;
      const finish = (status, why) => {
        if (done) return; done = true; clearTimeout(timer);
        if (why) { resolve({ error: 'hook ' + h.label + ' ' + event + ' ' + why }); return; }
        resolve(parseAnswer(stdout, stderr, status));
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
  return Promise.all(jobs).then((answers) => {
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

module.exports = { hooksFor, runHooksSync, runHooks, parseAnswer, unknownTools, recordUnknownTool };
