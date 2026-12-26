'use strict';
// A command you type yourself, run for you: what a line beginning with "!" is in a terminal session.
//
// In a terminal Claude Code runs such a line itself and shows what it printed; what was run and what it printed are
// handed to Claude with your next message. A message sent from the board is not treated that way by Claude Code - it
// reaches the model as plain text and nothing is run (measured 2026-11-16) - so the board does the same thing itself:
// it runs the command in the conversation's folder, as you, and keeps what it printed for the next message.
//
// It runs with no keyboard: a command that waits for input gets none and ends, or is stopped at the time limit.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { endSoon, noted } = require('./endtree');

const TIME_LIMIT_MS = 120000;
const OUT_LIMIT = 200 * 1024;      // of each of the two outputs, the end is kept
const NOTE_LIMIT = 20000;          // characters of each output handed to Claude

// How a Claude hook's command is run (2026-12-20 review): Claude Code runs a hook's command with bash - Git Bash on
// Windows - or with PowerShell when the hook says shell: "powershell". Running it with spawn's shell: true put it under
// cmd.exe on Windows, where bash quoting is not quoting (echo '{"a":1}' printed the quotes too, so a JSON answer was
// never read as one). -> {file, args, shell}: shell true only where no Git Bash is found (cmd.exe, as before).
// Self-contained - it needs nothing else from this file - because the hook shim (lib/portability.js) carries a copy.
function hookShellPlan(kind, command, env, platform, exists) {
  const fs0 = require('fs'), path0 = require('path');
  env = env || process.env; platform = platform || process.platform; exists = exists || fs0.existsSync;
  if (kind === 'powershell') return { file: platform === 'win32' ? 'powershell.exe' : 'pwsh', args: ['-NoProfile', '-Command', command], shell: false };
  if (platform !== 'win32') return { file: command, args: [], shell: true };
  const cands = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) cands.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const dir of String(env.PATH || env.Path || '').split(';')) {
    const d = dir.trim().replace(/[\\/]+$/, '');
    if (!d || /[\\/]system32$/i.test(d)) continue;
    // ...\Git\cmd (where git.exe is) -> ...\Git\bin\bash.exe ; or a folder that holds bash.exe itself
    if (/[\\/]cmd$/i.test(d)) cands.push(path0.win32.join(path0.win32.dirname(d), 'bin', 'bash.exe'));
    if (/git/i.test(d)) cands.push(path0.win32.join(d, 'bash.exe'));
  }
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path0.win32.join(env.LOCALAPPDATA, 'Programs')]) if (root) cands.push(path0.win32.join(root, 'Git', 'bin', 'bash.exe'));
  // Never C:\Windows\System32\bash.exe - that one starts the Linux subsystem.
  for (const f of cands) { try { if (f && !/[\\/]system32[\\/]/i.test(f) && exists(f)) return { file: f, args: ['-c', command], shell: false }; } catch (e) {} }
  return { file: command, args: [], shell: true };
}

// The shell: Git Bash where there is one (what Claude Code itself uses on Windows), else PowerShell; sh elsewhere.
// Never C:\Windows\System32\bash.exe - that one starts the Linux subsystem.
function findShell(env = process.env, exists = fs.existsSync, platform = process.platform) {
  if (platform !== 'win32') return { kind: 'sh', file: '/bin/sh', args: (c) => ['-c', c] };
  // Under Git Bash the time limit is kept by bash's own `timeout`, given the command as an argument (never pasted into
  // a command line): what a command starts there does not hang under the shell's process as Windows sees it (measured
  // 2026-11-16: the `sleep` of `sleep 8; echo late` had a parent that no longer existed, and taskkill /T on the shell
  // left it running), while `timeout` stops the whole group through bash's own signals. 124 is what it ends with then.
  const bash = (file) => ({ kind: 'bash', file, args: (c, secs) => (secs ? ['-c', 'exec timeout -k 2 "$1" bash -c "$2"', 'bash', String(secs), c] : ['-c', c]), ownLimit: true });
  const found = hookShellPlan('bash', '', env, platform, exists);   // the one Git Bash search
  if (!found.shell) return bash(found.file);
  return { kind: 'powershell', file: 'powershell.exe', args: (c) => ['-NoProfile', '-NonInteractive', '-Command', c] };
}

const tail = (s, n) => (s.length > n ? s.slice(s.length - n) : s);

// -> {ok, code, stdout, stderr, timedOut, cut, shell, ms}   ok: it was started and ended by itself (whatever its exit code)
function run(command, cwd, o = {}) {
  const sh = o.shell || findShell();
  const limit = o.timeLimit || TIME_LIMIT_MS;
  const started = Date.now();
  return new Promise((resolve) => {
    let p, timer, out = '', err = '', cut = false, timedOut = false, done = false;   // (timer: end clears it, also where spawn throws, before it is set)
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(Object.assign({ stdout: out, stderr: err, timedOut, cut, shell: sh.kind, ms: Date.now() - started }, r)); };
    const secs = Math.max(1, Math.round(limit / 1000));
    // macOS / Linux: the command gets a process group of its own, so the time limit can end all of it (stopAll)
    try { p = noted(o.spawn || spawn)(sh.file, sh.args(command, secs), { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }) }); }
    catch (e) { return end({ ok: false, code: null, error: String(e.message || e) }); }
    if (!o.spawn && process.platform !== 'win32') p._boardGroup = true;   // its own group above, so killTree may signal it (2026-12-11)
    // At the time limit the command is ended together with everything it started: ending the shell alone leaves what it
    // was running (measured: `sleep 5` under bash went on to its end). The one killTree below does it - and an
    // injected spawn (a test's fake, made-up pid) or an injected killTree never reaches the real one (2026-12-11).
    let ending = false, shut = false, sure = true;   // being ended; its output closed; all of it known to have ended
    const late = () => end({ ok: false, code: null, error: '超過 ' + Math.round(limit / 1000) + ' 秒還沒結束，' + (sure ? '已經停掉' : '指令已經停掉，但它啟動的程序可能還在跑') + '。需要輸入或跑很久的指令請到終端機執行' });
    const stopAll = () => {
      // said once all of it has ended, not while that is still going on - the shell itself may be gone well before what it started
      // (review 2026-12-25). Its output may never close: 3 s after
      const after = (ok) => { ending = false; sure = ok; if (shut) late(); else setTimeout(late, 3000).unref(); };
      ending = true;
      // false: the shell had left by itself, and what it put in the background (`&`) still holds its output: left running, and said so
      if (o.spawn && !o.killTree) { killOnly(p); after(true); } else if (!(o.killTree || killTree)(p, { done: after })) after(false);
    };
    // (a shell that keeps the limit itself is given a little longer before it is stopped from outside)
    timer = setTimeout(() => { timedOut = true; stopAll(); }, limit + (sh.ownLimit ? 5000 : 0));
    const take = (which) => (d) => {
      const s = d.toString('utf8');
      if (which === 'out') { out += s; if (out.length > OUT_LIMIT) { out = tail(out, OUT_LIMIT); cut = true; } }
      else { err += s; if (err.length > OUT_LIMIT) { err = tail(err, OUT_LIMIT); cut = true; } }
    };
    p.stdout.on('data', take('out')); p.stdout.on('error', () => {});
    p.stderr.on('data', take('err')); p.stderr.on('error', () => {});
    p.on('error', (e) => end({ ok: false, code: null, error: e && e.code === 'ENOENT' ? '找不到用來執行指令的程式：' + sh.file : String((e && e.message) || e) }));
    p.on('close', (code) => { shut = true; if (ending) return; if (sh.ownLimit && code === 124 && Date.now() - started >= limit - 200) timedOut = true; if (timedOut) return late(); end({ ok: true, code, error: undefined }); });
  });
}

// End a process and everything it started (2026-12-11: stopping a Codex/Copilot turn killed only the
// outer cmd.exe shim on Windows and the CLI under it kept running - and kept spending quota). Windows:
// the whole tree first (lib/endtree.js), the process itself only after that (with the parent ended first, what it
// started has no parent left to be found by - measured, a `sleep` went on). Elsewhere the process
// runs in its own process group (the spawner marks it _boardGroup), so the group is
// signalled; a process not marked that way is killed alone, never by a guessed group id.
// -> true: there was a process to end, and o.done(sure) is called once that is over (sure false: something may still run);
// false: nothing to end, o.done not called.
// o: {platform, spawn} for tests - an injected spawn is how a test watches what is run instead of
// running it. -> whether there was a process to end
function killTree(p, o = {}) {
  if (!p) return false;
  // Already exited: its pid may have been reused by an unrelated process,
  // and ending it would kill that instead (red-blue 2026-12-21:
  // rpcEnd's 3-second timer fired after the server had left on EOF).
  if ((p.exitCode !== null && p.exitCode !== undefined) || p.signalCode) return false;
  const platform = o.platform || process.platform, spawnFn = o.spawn || spawn;
  const last = (ok) => { try { p.kill(); } catch (e) {} if (o.done) o.done(ok !== false); };
  if (platform === 'win32' && Number.isInteger(p.pid)) {
    endSoon(p, spawnFn, last); return true;
  }
  if (p._boardGroup && Number.isInteger(p.pid)) { try { process.kill(-p.pid, 'SIGKILL'); } catch (e) {} }
  last();
  return true;
}
// The fake-safe end (2026-12-11): a process a test's injected spawn made up carries a made-up pid, and
// ending it by its number (lib/endtree.js, process.kill(-pid)) ends whatever real process happens to hold that pid on the
// machine running the tests (measured on Windows: 33 taskkills, real processes killed). Whoever was
// handed an injected spawn ends its processes with this - p.kill() only, synchronously, so a fake
// marks itself killed at once exactly as a test reading it straight after expects.
function killOnly(p) {
  if (!p) return false;
  try { p.kill(); } catch (e) {}
  return true;
}

// Is a process with this pid there (2026-12-20)? signal 0 checks without sending anything, the same on Windows, macOS
// and Linux. EPERM: there, but another user's.  -> 'alive' | 'gone' | 'other' (another user's) | '' (not a pid)
function pidState(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return '';
  try { process.kill(pid, 0); return 'alive'; } catch (e) { return e && e.code === 'EPERM' ? 'other' : 'gone'; }
}

// What the system says of some running processes: its command line and when it started (2026-12-20). The same
// question on all three: PowerShell's Win32_Process on Windows, ps elsewhere (macOS has no /proc, and the reaper that
// read /proc emptied its pid list there without ending anything). -> Map pid -> {cmd, startMs}; a pid that is not
// running is absent; null when the system could not be asked at all (then nothing can be told, nothing is decided).
function procInfo(pids, o = {}) {
  const list = [...new Set((pids || []).filter((p) => Number.isInteger(p) && p > 0))];
  const out = new Map();
  if (!list.length) return out;
  const platform = o.platform || process.platform, run = o.execFileSync || require('child_process').execFileSync;
  try {
    if (platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -Filter '" + list.map((p) => 'ProcessId=' + p).join(' OR ') + "' | ForEach-Object { "
        + "[pscustomobject]@{ pid = $_.ProcessId; cmd = $_.CommandLine; start = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } } | ConvertTo-Json -Compress";
      const text = String(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20000, windowsHide: true })).trim();
      if (!text) return out;
      let j = JSON.parse(text); if (!Array.isArray(j)) j = [j];
      for (const x of j) if (x && Number.isInteger(x.pid)) out.set(x.pid, { cmd: String(x.cmd || ''), startMs: Number(x.start) });
      return out;
    }
    let text = '';
    try { text = String(run('ps', ['-o', 'pid=,lstart=,command=', '-p', list.join(',')], { encoding: 'utf8', timeout: 10000 })); }
    catch (e) { if (e && e.status === 1) return out; throw e; }   // ps ends 1 when none of them is running
    for (const line of text.split('\n')) {
      const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(line);
      if (m) out.set(Number(m[1]), { cmd: m[3], startMs: Date.parse(m[2]) });
    }
    return out;
  } catch (e) { return null; }
}

// What is handed to Claude with the next message: the same form a terminal session's transcript uses.
function noteText(notes) {
  return (notes || []).map((n) => '<bash-input>' + n.command + '</bash-input>\n<bash-stdout>' + tail(String(n.stdout || ''), NOTE_LIMIT) + '</bash-stdout><bash-stderr>' + tail(String(n.stderr || ''), NOTE_LIMIT) + '</bash-stderr>').join('\n');
}

module.exports = { findShell, hookShellPlan, pidState, procInfo, run, noteText, killTree, killOnly, TIME_LIMIT_MS, OUT_LIMIT, NOTE_LIMIT };
