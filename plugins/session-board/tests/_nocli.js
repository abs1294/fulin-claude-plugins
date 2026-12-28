'use strict';
// No test starts a real AI program (claude, codex, gemini, copilot, agy): it would use up the quota of whoever runs the
// tests (asked 2026-12-28). Loaded before anything of the board, in this process and, by NODE_OPTIONS, in every node it
// starts: a real one is refused, and the test file ends as failed even where the refusal was caught. A stand-in - one in
// the temporary folder - may be started, and so may one that is not there at all (ENOENT, as on a computer without it).
// `--version` is let through: it asks no model.
const cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const NAME = /^(claude|codex|gemini|copilot|agy)(\.(exe|cmd|bat|ps1))?$/i;
const PKG = /node_modules[\\/]+(@openai[\\/]+codex|@google[\\/]+gemini-cli|@github[\\/]+copilot|@anthropic-ai[\\/]+claude-code)[\\/]/i;
const real = (p) => { try { return fs.realpathSync.native(p); } catch (e) { return path.resolve(p); } };
const low = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
const TMP = [...new Set([os.tmpdir(), real(os.tmpdir())])].map((d) => low(path.resolve(d)) + path.sep);   // (as it was at the start: some tests point it elsewhere, always inside it)
const standIn = (p) => TMP.some((d) => low(path.resolve(p)).startsWith(d)) || TMP.some((d) => low(real(p)).startsWith(d));
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
// -> the file a name would start, or '' when there is none
function found(cmd, env, cwd) {
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const dirs = /[\\/]/.test(cmd) ? [cwd || process.cwd()] : String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) for (const e of exts) { const f = path.resolve(d, cmd + e); if (isFile(f)) return f; }
  return '';
}
// The line defines a function of that name itself: that is what its word calls (a stand-in within the shell)
const definedIn = (line, w) => /^\w+$/.test(w) && new RegExp('\\bfunction\\s+' + w + '\\b|(?:^|[\\s;])' + w + '\\s*\\(\\)').test(line);
// -> the real AI program these words would start, or ''
function realCli(cmd, args, o) {
  const env = (o && o.env) || process.env, cwd = o && o.cwd ? String(o.cwd) : '';
  args = (args || []).map(String); cmd = String(cmd);
  if (args.length === 1 && args[0] === '--version') return '';
  const bad = (w) => { if (!NAME.test(w.split(/[\\/]/).pop() || '')) return ''; const f = found(w, env, cwd); return f && !standIn(f) ? f : ''; };
  const own = bad(cmd); if (own) return own;
  const pkg = [cmd, ...args].find((a) => PKG.test(a) && isFile(a) && !standIn(a)); if (pkg) return pkg;
  // through a shell: the first word of each command in the line
  const shell = /^(cmd|sh|bash|zsh|powershell|pwsh)(\.exe)?$/i.test(cmd.split(/[\\/]/).pop() || ''), line = shell ? args.filter((a) => !/^[/-]\w+$/.test(a)).join(' ') : o && o.shell ? cmd : '';
  if (!line || /(claude|codex|gemini|copilot|agy)(\.\w+)?["']*\s+--version["'\s]*$/i.test(line)) return '';
  let at = 0;
  for (const part of line.split(/&&|\|\||[;|&\n]/)) { at = line.indexOf(part, at); const m = /^[\s"'^]*(?:"([^"]+)"|([^\s"'^]+))/.exec(part), w = m && (m[1] || m[2]); const b = w && !definedIn(line.slice(0, at), w) ? bad(w) : ''; if (b) return b; }
  return '';
}
const refused = [];
function check(cmd, args, o) {
  const f = realCli(cmd, args, o); if (!f) return;
  const e = new Error('a test must not start the real ' + path.basename(f) + ' (it would use up quota): ' + [cmd, ...(args || [])].join(' ').slice(0, 200));
  refused.push(e.message); throw e;
}
const split = (a) => [Array.isArray(a[0]) ? a[0] : [], (Array.isArray(a[0]) ? a[1] : a[0])].map((x, i) => (i && (!x || typeof x !== 'object') ? {} : x));
if (!cp.__noCli) {
  cp.__noCli = true;
  for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const was = cp[k];
    const now = function (cmd, ...a) { const [args, o] = split(a); check(cmd, args, o); return was.call(this, cmd, ...a); };
    // (util.promisify(execFile) gives {stdout, stderr} by this)
    const P = require('util').promisify.custom; if (was[P]) now[P] = (cmd, ...a) => { const [args, o] = split(a); try { check(cmd, args, o); } catch (e) { return Promise.reject(e); } return was[P](cmd, ...a); };
    cp[k] = now;
  }
  for (const k of ['exec', 'execSync']) { const was = cp[k]; cp[k] = function (line, ...a) { check(line, [], Object.assign({}, a[0] && typeof a[0] === 'object' ? a[0] : {}, { shell: true })); return was.call(this, line, ...a); }; }
  process.on('exit', () => { if (!refused.length) return; for (const m of refused) { try { fs.writeSync(2, m + '\n'); } catch (e) {} } process.exitCode = 1; });
  const me = __filename.replace(/\\/g, '/');
  if (!String(process.env.NODE_OPTIONS || '').includes('_nocli.js')) process.env.NODE_OPTIONS = ((process.env.NODE_OPTIONS || '') + ' --require "' + me + '"').trim();
}
module.exports = { realCli, refused };
