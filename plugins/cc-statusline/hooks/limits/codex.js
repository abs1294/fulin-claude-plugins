'use strict';
// Codex quota provider (2026-12-19, asking added 2026-12-21): asking for
// figures lives here, in cc-statusline's provider module -- the board only
// reads state/codex-limits.json and never asks a provider itself (the same
// division as Copilot/Gemini). Two sources, newest first:
//   askRateLimits()  Codex's own app-server, account/rateLimits/read: live
//                    figures without running a turn or spending quota, and
//                    without reading Codex's credentials -- Codex's own
//                    process answers for its own account.
//   collect()        the newest rate_limits snapshot in Codex's session
//                    logs (hooks/codex-limits.js, which also owns the file):
//                    the fallback when the app-server cannot be asked
//                    (old CLI, not installed, silent).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const codex = require('../codex-limits');

const ASK_TIMEOUT_MS = 15000;   // initialize + one read; a live app-server answers in well under this

// Where the Codex CLI is, or '' when it is not installed. A bin the asker
// names outright (o.bin) is taken as it stands -- that is the injection
// seam tests use with a fake spawn, and it must not depend on a real codex
// being on PATH (review 2026-12-21: the core asking tests failed on every
// machine without one). A bin named by env ($CODEX_BIN, then the board's
// $SESSION_BOARD_CODEX -- the board hands its env through) is tried in
// that order, each as it stands ('~' is the home folder, as $CODEX_HOME
// reads it; a bare name is looked up on PATH); a stale one falls through
// to the next name, never shadowing a valid one behind it (review
// 2026-12-21: a gone $CODEX_BIN hid a working $SESSION_BOARD_CODEX).
// Otherwise PATH (PATHEXT on Windows, where the npm install is a .cmd),
// then installer places.
function findCodex(o = {}) {
  if (o.bin) return o.bin;
  const env = o.env || process.env, platform = o.platform || process.platform, home = o.homeDir || os.homedir();
  const usable = (p) => {
    try { if (!fs.statSync(p).isFile()) return false; } catch (e) { return false; }
    if (platform !== 'win32') { try { fs.accessSync(p, fs.constants.X_OK); } catch (e) { return false; } }
    return true;
  };
  const exts = platform === 'win32' ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const onPath = (want) => {
    for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
      const d = dir.trim().replace(/^"|"$/g, '');
      if (!d) continue;
      for (const ext of exts) { const p = path.join(d, want + ext.toLowerCase()); if (usable(p)) return p; }
    }
    return '';
  };
  for (const raw of [env.CODEX_BIN, env.SESSION_BOARD_CODEX]) {
    const named = typeof raw === 'string' ? raw.trim() : '';
    if (!named) continue;
    const expanded = named === '~' ? home
      : named.startsWith('~/') || named.startsWith('~\\') ? path.join(home, named.slice(2)) : named;
    if (/[\\/]/.test(expanded)) { if (usable(expanded)) return expanded; continue; }
    const found = onPath(expanded);
    if (found) return found;
  }
  const onPathCodex = onPath('codex');
  if (onPathCodex) return onPathCodex;
  const spots = platform === 'win32'
    ? [env.APPDATA && path.join(env.APPDATA, 'npm', 'codex.cmd'), path.join(home, '.codex', 'bin', 'codex.exe')]
    : [path.join(home, '.codex', 'bin', 'codex'), path.join(home, '.local', 'bin', 'codex'),
       path.join(home, '.npm-global', 'bin', 'codex'), path.join(home, '.bun', 'bin', 'codex'),
       path.join(home, '.cargo', 'bin', 'codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
  for (const p of spots) if (p && usable(p)) return p;
  return '';
}

// How to start the CLI: a .cmd/.bat only starts through cmd.exe, spawned
// directly with one verbatim quoted line (spawn's shell:true joins unquoted
// and a path with a space never starts) -- the board's spawnPlan, same rule.
function quoteArg(a) {
  const s = String(a);
  if (/^[A-Za-z0-9_@+=:,.\\/\\-]+$/.test(s)) return s;
  return '"' + s.replace(/%/g, '%%').replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
function spawnPlan(bin, args, platform = process.platform, env = process.env) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(String(bin || ''))) {
    const line = '"' + [quoteArg(bin)].concat((args || []).map(quoteArg)).join(' ') + '"';
    return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', line], opts: { windowsVerbatimArguments: true } };
  }
  return { file: bin, args: args || [], opts: {} };
}

// Ask Codex itself for the account's rate limits -> its rateLimits object
// (camelCase, as the app-server speaks), or null when it cannot be asked.
// The process is ended whatever happens: answered, errored, or timed out
// (on Windows the whole tree, or the .cmd wrapper's child would linger).
function askRateLimits(o = {}) {
  const bin = findCodex(o);
  if (!bin) return Promise.resolve(null);
  const env = Object.assign({}, o.env || process.env);
  // the same Codex home the log gatherer reads, absolute, so the asking is
  // about the same account even when $CODEX_HOME was relative
  if (o.home) env.CODEX_HOME = o.home;
  const plan = spawnPlan(bin, ['app-server'], o.platform, env);
  return new Promise((resolve) => {
    let child = null, done = false, buf = '', answer = null, reapTimer = null, hardTimer = null;
    const decoder = new (require('string_decoder').StringDecoder)('utf8');
    // The promise resolves only after the process is reaped (review
    // 2026-12-21): the reap timer used to be unref'd and the answer
    // resolved at once, so the gatherer's process.exit(0) ran before the
    // timer and a stuck app-server was left orphaned. The timers here are
    // ref'd on purpose, and every path resolves: the child closes, or the
    // grace runs out and it is killed, then SIGKILL after a short wait.
    const settle = () => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(reapTimer); clearTimeout(hardTimer);
      resolve(answer);
    };
    const finish = (v) => {
      if (done || reapTimer) return;   // already finishing: the first answer stands
      answer = v;
      clearTimeout(timer);
      if (!child || child.exitCode !== null) return settle();
      // end stdin and give it a moment to leave on its own; only a process
      // still alive after that is ended, and never one already exited
      // (its pid may have been reused -- red-blue 2026-12-21)
      try { child.stdin.end(); } catch (e) {}
      reapTimer = setTimeout(() => {
        if (child.exitCode !== null) return settle();
        try {
          if ((o.platform || process.platform) === 'win32' && child.pid && !o.spawn) {
            spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
            return settle();
          }
          child.kill();
        } catch (e) { return settle(); }
        hardTimer = setTimeout(() => {
          try { if (child.exitCode === null) child.kill('SIGKILL'); } catch (e) {}
          // and wait for the death itself (bounded): resolving in the
          // same tick as SIGKILL still raced the gatherer's exit
          hardTimer = setTimeout(settle, o.killWaitMs === undefined ? 200 : o.killWaitMs);
        }, o.killWaitMs === undefined ? 200 : o.killWaitMs);
      }, v ? (o.reapMs === undefined ? 500 : o.reapMs) : 0);
    };
    // ref'd like the reap timers: unref'd, this was the only handle left
    // beside a silent (or fake) child and the process could exit before
    // the timeout ever fired -- the promise never resolved (test 26 flake)
    const timer = setTimeout(() => finish(null), o.timeoutMs || ASK_TIMEOUT_MS);
    try {
      child = (o.spawn || spawn)(plan.file, plan.args,
        Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: os.homedir(), env }, plan.opts));
    } catch (e) { return finish(null); }
    const send = (m) => { try { child.stdin.write(JSON.stringify(m) + '\n'); } catch (e) { finish(null); } };
    child.on('error', () => { if (reapTimer) settle(); else finish(null); });
    child.on('close', () => { if (reapTimer) settle(); else finish(null); });
    // a pipe breaking under a write is an async error event, not a throw:
    // unhandled, it kills the gatherer before the log fallback can run
    if (child.stdin && child.stdin.on) child.stdin.on('error', () => finish(null));
    if (child.stdout && child.stdout.on) child.stdout.on('error', () => finish(null));
    if (child.stderr && child.stderr.on) child.stderr.on('data', () => {});
    child.stdout.on('data', (chunk) => {
      buf += decoder.write(chunk);
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        if (!m || typeof m !== 'object' || m.method) continue;   // a response carries no method; server requests are not answers
        if (m.id === 1) {   // initialize answered (or refused: then the read fails the same way)
          if (m.error) return finish(null);
          send({ method: 'initialized', params: {} });
          send({ method: 'account/rateLimits/read', id: 2 });
        } else if (m.id === 2) {
          // the whole response: rateLimitsByLimitId / ordinaryUsageAllowed
          // ride beside rateLimits and figuresFromAppServer reads them
          const r = m.result;
          return finish(r && typeof r === 'object' && r.rateLimits && typeof r.rateLimits === 'object' ? r : null);
        }
        // anything else is a notification (account/rateLimits/updated and
        // friends): not the answer, skipped
      }
      if (buf.length > 1024 * 1024) finish(null);   // a runaway stream is not an answer
    });
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'cc-statusline', version: '1' } } });
  });
}

module.exports = {
  id: 'codex', label: 'Codex',
  collect: (o) => codex.gather(o),
  askRateLimits, findCodex, spawnPlan, ASK_TIMEOUT_MS,
  unknownReason: '查不到 Codex 的剩餘額度：可能還沒裝 Codex、還沒登入、版本太舊，或 Codex 還沒有回覆過',
};
