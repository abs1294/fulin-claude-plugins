'use strict';
// Signing Codex in from the board (asked 2026-12-14: "Codex 登入按鈕先做"), for when Codex is installed but
// not signed in - a queue item that would otherwise fail at the relay.
//
// Codex's device-code sign-in (`codex login --device-auth`), not the browser one: measured 2026-12-14,
// codex-cli 0.153.4, with no terminal it prints a link (https://auth.openai.com/codex/device) and a one-time
// code (expires in 15 minutes), and waits; the code is typed on that page on any device - the phone too -
// and the sign-in ends by itself. The browser sign-in (`codex login`) waits on localhost:1455 of this
// computer, which a phone cannot reach, and opens a browser here by itself (BROWSER is not honoured).
//
// Stopping it: on Windows codex is a .cmd run under cmd.exe (lib/codex.js spawnPlan), and killing that
// cmd.exe leaves codex.exe running - measured 2026-12-14, two codex.exe left holding the sign-in after the
// wrapper went. So the whole tree is stopped (lib/endtree.js). Closing its input does not end it either.
//
// The board never sees a password or token: the sign-in and its credentials are Codex's own (~/.codex).
const { spawn: realSpawn } = require('child_process');
const crypto = require('crypto');
const { endNow, endSoon, noted } = require('./endtree');

const LOGIN_MS = 15 * 60 * 1000;   // the code's own life
const KEEP_MS = 5 * 60 * 1000;

// the colours and the other escapes of their kind (ESC [ ... and a letter: the cursor, clearing a line), off whatever
// the CLI prints before it is read - the link, the code, the line given as the reason. Other kinds are left as they are.
const plain = (s) => String(s || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

// stop a process and what it started (Windows: the cmd.exe wrapper and codex.exe under it)
// now: waited for - the board is about to exit
function killTree(p, spawn = realSpawn, platform = process.platform, now = false) {
  if (!p) return;
  if (platform === 'win32' && p.pid) {
    if (now) endNow(p); else endSoon(p, spawn);
    return;
  }
  // Not Windows: a program started in a group of its own (_boardGroup: set by whoever started it detached, and only
  // for a real spawn - the made-up pid of a test's spawn is never ended by number) ends with everything it started.
  // Gemini's own MCP servers stayed behind otherwise (review 2026-12-26; lib/shell.js killTree does the same for a
  // conversation). One that has left already is not ended by number: that number may be another program's by now.
  const left = (p.exitCode !== null && p.exitCode !== undefined) || !!p.signalCode;
  if (p._boardGroup && Number.isInteger(p.pid) && p.pid > 0 && !left) { try { process.kill(-p.pid, 'SIGKILL'); } catch (e) {} }
  try { p.kill(); } catch (e) {}
}
// what to start a program with so that killTree above ends it with what it started (not Windows, a real spawn only)
const grouped = (spawn, platform = process.platform) => platform !== 'win32' && !!(spawn && spawn._real);

// A device-code sign-in run for the board: the CLI prints a link and a one-time code, waits, and ends by itself once
// the code is typed on that page. Codex's below, and Copilot's (lib/copilotlogin.js) - one class, since the second
// was the first line for line (review 2026-12-27); what differs between the two CLIs is in `kind`:
//   provider, name ('Codex': how it is named to the person), cmd ('codex': what is typed in a terminal), args
//   url, code     what finds the link and the code (code: its first group) in what the CLI prints
//   skip          lines that are never the reason it failed;  bad: lines that read as one
//   last          no line reads as a reason: the last one is given (else none is)
//   group         started in a group of its own off Windows, so stopping it ends what it started too
//   stdin         'ignore': it is given no input to wait on (default: a pipe, left open)
//   env           set on top of the environment it is started in
class DeviceLogin {
  // o: {bin() -> path|null, spawnPlan(bin, args), spawn, now, platform, env() -> the environment to start it in
  //     (none: the board's own), onSignedIn(jobId)}
  constructor(kind, o) {
    this.kind = kind;
    this.bin = o.bin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.platform = o.platform || process.platform;
    this.env = o.env || null;
    this.onSignedIn = o.onSignedIn || (() => {});
    this.jobs = new Map();
  }
  active() { for (const j of this.jobs.values()) if (j.state === 'waiting') return j; return null; }
  _sweep() { for (const [id, j] of this.jobs) if (j.state !== 'waiting' && this.now() - j.endedAt > KEEP_MS) this.jobs.delete(id); }
  start() {
    this._sweep();
    const k = this.kind, on = this.active();
    if (on) return { ok: true, job: this.view(on.id), already: true };
    const bin = this.bin();
    if (!bin) return { ok: false, error: '這台電腦還沒裝 ' + k.name + ' CLI' };
    const id = crypto.randomBytes(8).toString('hex');
    const job = { id, provider: k.provider, state: 'waiting', url: '', code: '', error: '', out: '', startedAt: this.now(), endedAt: 0 };
    this.jobs.set(id, job);
    const plan = this.spawnPlan(bin, k.args.slice());
    const group = !!k.group && grouped(this.spawn, this.platform);
    let p;
    try {
      // (env is named only when there is one to give: left out, the CLI starts in the board's own)
      const base = this.env ? this.env() : null, env = k.env ? Object.assign({}, base || process.env, k.env) : base;
      p = this.spawn(plan.file, plan.args, Object.assign({ stdio: [k.stdin || 'pipe', 'pipe', 'pipe'], windowsHide: true }, env ? { env } : {}, group ? { detached: true } : {}, plan.opts));
    } catch (e) { this._end(job, 'failed', '開不了 ' + k.name + ' 登入：' + String(e.message || e).slice(0, 120)); return { ok: true, job: this.view(id) }; }
    if (group) p._boardGroup = true;
    job.proc = p;
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
    const take = (d) => {
      job.out = (job.out + plain(d)).slice(-6000);
      const u = k.url.exec(job.out);
      if (u && !job.url) job.url = u[0].replace(/[)\].,'"]+$/, '');
      const c = k.code.exec(job.out);
      if (c && !job.code) job.code = c[1];
    };
    if (p.stdout) p.stdout.on('data', take);
    if (p.stderr) p.stderr.on('data', take);
    p.on('error', (e) => this._end(job, 'failed', e && e.code === 'ENOENT' ? '找不到 ' + k.cmd + ' 指令' : k.name + ' 登入沒跑起來：' + String(e.message || e).slice(0, 120)));
    p.on('exit', (code) => {
      job.proc = null;
      if (job.state !== 'waiting') return;
      if (code === 0) { this._end(job, 'done', ''); try { this.onSignedIn(job.id); } catch (e) {} }
      else this._end(job, 'failed', this._why(job.out));
    });
    job.timer = setTimeout(() => { if (job.state === 'waiting') { killTree(job.proc, this.spawn, this.platform); job.proc = null; this._end(job, 'failed', '代碼過期了（15 分鐘），已經取消；要的話再按一次登入'); } }, LOGIN_MS);
    if (job.timer.unref) job.timer.unref();
    return { ok: true, job: this.view(id) };
  }
  // the CLI's own words for what went wrong, without the lines it prints on every start
  _why(out) {
    const k = this.kind;
    const lines = plain(out).split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !k.skip.test(s));
    const bad = lines.filter((s) => k.bad.test(s)).pop() || (k.last ? lines.pop() : '');
    return bad ? k.name + ' 沒登入成功：' + bad.slice(0, 200) : k.name + ' 沒登入成功';
  }
  cancel(id, now) {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: '沒有這個登入' };
    if (job.state === 'waiting') { killTree(job.proc, this.spawn, this.platform, now === true); job.proc = null; this._end(job, 'cancelled', ''); }
    return { ok: true, job: this.view(id) };
  }
  _end(job, state, error) {
    if (job.state !== 'waiting') return;
    clearTimeout(job.timer);
    job.state = state; job.error = error || ''; job.endedAt = this.now();
  }
  view(id) {
    const j = this.jobs.get(id);
    return j ? { id: j.id, provider: this.kind.provider, state: j.state, url: j.url, code: j.code, error: j.error } : null;
  }
}

const CODEX = {
  provider: 'codex', name: 'Codex', cmd: 'codex', args: ['login', '--device-auth'],
  url: /https:\/\/auth\.openai\.com\/\S*device\S*(?=\s)/,
  // the one-time code: the line after "Enter this one-time code", e.g. 0OKG-TSLST
  code: /one-time code[^\n]*\n\s*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})(?=\s)/i,
  // (the warning lines it prints on every start)
  skip: /^WARNING:|helper binaries|^Welcome to Codex|^OpenAI's command-line/i,
  bad: /error|fail|denied|expired|not enabled|unauthori[sz]ed|forbidden/i,
};
class CodexLogin extends DeviceLogin {
  // o: {codexBin() -> path|null, and what DeviceLogin takes}
  constructor(o) { super(CODEX, Object.assign({}, o, { bin: o.codexBin })); }
}

module.exports = { CodexLogin, DeviceLogin, killTree, grouped, LOGIN_MS };
