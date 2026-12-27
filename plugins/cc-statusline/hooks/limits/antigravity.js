'use strict';
// Antigravity quota provider (2026-12-27): asks the Antigravity CLI itself --
// `agy usage` -- for the account's remaining quota. No turn is run and
// Antigravity's sign-in files are not read: its own process answers for its
// own account, the same division as Codex's app-server (docs/data-boundary.md).
//
// Measured on agy 1.6.4 (Windows, signed in, 2026-12-27): exit 0 in about
// 1.3 s, one line per limit, tab separated:
//   Gemini Models<TAB>Weekly Limit Remaining<TAB>97%<TAB>2027-01-03T09:37:45Z
// NOT measured: what it prints signed out, when a limit is used up, and
// whether a plan has other limits (hourly, daily, another model group). The
// parsing is therefore by words, defensively: a line whose limit name gives no
// window length, or says neither "remaining" nor "used", is skipped -- no
// figures rather than wrong ones. Two limits of one length (two model groups)
// collapse to the highest reading in the runner (dedupeWindows): the card has
// one row per window length and the fuller group is the one that stops work.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { spawnPlan } = require('./codex');   // a .cmd/.bat (a wrapper named by $AGY_BIN) only starts through cmd.exe

const ASK_TIMEOUT_MS = 20000;

// Where the CLI is, or ''. o.agyBin, then o.bin, are the test seams, each taken as it stands. o.agyBin is the one to
// use where one o is handed to every provider (refreshAll): o.bin there is read by Codex's module too.
// $AGY_BIN, then the board's $SESSION_BOARD_AGY (the board hands its env
// through), then PATH, then the installer's own places: the official
// install.ps1 puts it in %LOCALAPPDATA%\agy\bin (not on PATH), install.sh in
// ~/.local/bin.
function findAgy(o = {}) {
  if (o.agyBin) return o.agyBin;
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
  for (const raw of [env.AGY_BIN, env.SESSION_BOARD_AGY]) {
    const named = typeof raw === 'string' ? raw.trim() : '';
    if (!named) continue;
    const expanded = named === '~' ? home
      : named.startsWith('~/') || named.startsWith('~\\') ? path.join(home, named.slice(2)) : named;
    if (/[\\/]/.test(expanded)) { if (usable(expanded)) return expanded; continue; }
    const found = onPath(expanded);
    if (found) return found;
  }
  const found = onPath('agy');
  if (found) return found;
  const local = env.LOCALAPPDATA || env.LocalAppData || path.join(home, 'AppData', 'Local');
  const spots = platform === 'win32'
    ? [path.join(local, 'agy', 'bin', 'agy.exe')]
    : [path.join(home, '.local', 'bin', 'agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'];
  for (const p of spots) if (usable(p)) return p;
  return '';
}

// A limit's name -> its window in minutes, 0 when the name does not say.
function minutesOf(name) {
  const s = String(name || '').toLowerCase();
  if (/\bweekly\b|\b7[- ]?days?\b/.test(s)) return 10080;
  if (/\bdaily\b|\b24[- ]?hours?\b/.test(s)) return 1440;
  if (/\bmonthly\b|\b30[- ]?days?\b/.test(s)) return 43200;
  const m = /\b(\d{1,3})[- ]?(?:hours?|hrs?|h)\b/.exec(s);
  return m ? Number(m[1]) * 60 : 0;
}

// `agy usage` output -> what collect() returns, or null when no line reads.
function parseUsage(text, at) {
  const windows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const c = line.split('\t').map((x) => x.trim());
    if (c.length < 3) continue;
    const mins = minutesOf(c[1]), pm = /^(\d{1,3}(?:\.\d+)?)\s*%$/.exec(c[2]);
    if (!mins || !pm) continue;
    const pct = Number(pm[1]);
    if (pct > 100) continue;
    const used = /\b(?:remaining|left)\b/i.test(c[1]) ? 100 - pct : /\b(?:used|consumed)\b/i.test(c[1]) ? pct : null;
    if (used === null) continue;
    const r = c[3] ? Date.parse(c[3]) : NaN;
    windows.push({ window_minutes: mins, used_percentage: Math.round(used * 10) / 10, resets_at: Number.isFinite(r) ? Math.round(r / 1000) : null });
  }
  return windows.length ? { at, plan: '', windows, reached: null, credits: null } : null;
}

// Synchronous, as the runner wants. Asked only when somebody asks (the
// board's refresh, at most once in 30 s -- provider-limits.js throttles), so
// the process is not started on every reply.
function collect(o = {}) {
  const bin = findAgy(o);
  if (!bin) return null;
  const env = o.env || process.env, plan = spawnPlan(bin, ['usage'], o.platform, env);
  let r = null;
  try {
    r = (o.spawnSync || spawnSync)(plan.file, plan.args, Object.assign({ encoding: 'utf8', timeout: ASK_TIMEOUT_MS, windowsHide: true,
      env, stdio: ['ignore', 'pipe', 'pipe'] }, plan.opts));
  } catch (e) { return null; }
  if (!r || r.status !== 0) return null;
  return parseUsage(r.stdout, (o.now || Date.now)());
}

module.exports = {
  id: 'antigravity', label: 'Antigravity',
  collect,
  unknownReason: 'Antigravity 沒有回報額度：可能還沒安裝或還沒登入（到 設定 →「帳號」登入 Antigravity 後再查一次）',
  findAgy, parseUsage, minutesOf, ASK_TIMEOUT_MS,
};
