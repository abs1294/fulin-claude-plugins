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
// wrapper went. So the whole tree is stopped (taskkill /T). Closing its input does not end it either.
//
// The board never sees a password or token: the sign-in and its credentials are Codex's own (~/.codex).
const { spawn: realSpawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const path = require('path');

const LOGIN_MS = 15 * 60 * 1000;   // the code's own life
const KEEP_MS = 5 * 60 * 1000;

const plain = (s) => String(s || '').replace(/\u001b\[[0-9;]*m/g, '');

// stop a process and what it started (Windows: the cmd.exe wrapper and codex.exe under it)
// now: waited for - the board is about to exit, and a taskkill only just started ends with it, undone
// (measured 2026-12-15: 8 of 8 left running)
function killTree(p, spawn = realSpawn, platform = process.platform, now = false) {
  if (!p) return;
  if (platform === 'win32' && p.pid) {
    if (now) return endNow(p.pid);
    try { spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); return; } catch (e) {}
  }
  try { p.kill(); } catch (e) {}
}

// Waited for. taskkill asks Windows (WMI) what the process started, and now and then Windows calls that question off, half answered
// (2026-12-25: 36 times in two minutes) - it does not tell what it left running. So the system's own list of processes first
// (scripts/end-tree.ps1), and taskkill where that did not work.
function endNow(pid, run = spawnSync) {
  let r = null;
  try { r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'scripts', 'end-tree.ps1'), '-Root', String(pid)], { windowsHide: true, stdio: 'ignore', timeout: 8000 }); } catch (e) {}
  if (r && r.status === 0) return;
  try { run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch (e) {}
}

class CodexLogin {
  // o: {codexBin() -> path|null, spawnPlan(bin, args), spawn, now, platform, onSignedIn()}
  constructor(o) {
    this.codexBin = o.codexBin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.spawn = o.spawn || realSpawn;
    this.now = o.now || (() => Date.now());
    this.platform = o.platform || process.platform;
    this.onSignedIn = o.onSignedIn || (() => {});
    this.jobs = new Map();
  }
  active() { for (const j of this.jobs.values()) if (j.state === 'waiting') return j; return null; }
  _sweep() { for (const [id, j] of this.jobs) if (j.state !== 'waiting' && this.now() - j.endedAt > KEEP_MS) this.jobs.delete(id); }
  start() {
    this._sweep();
    const on = this.active();
    if (on) return { ok: true, job: this.view(on.id), already: true };
    const bin = this.codexBin();
    if (!bin) return { ok: false, error: '這台電腦還沒裝 Codex CLI' };
    const id = crypto.randomBytes(8).toString('hex');
    const job = { id, provider: 'codex', state: 'waiting', url: '', code: '', error: '', out: '', startedAt: this.now(), endedAt: 0 };
    this.jobs.set(id, job);
    const plan = this.spawnPlan(bin, ['login', '--device-auth']);
    let p;
    try { p = this.spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }, plan.opts)); }
    catch (e) { this._end(job, 'failed', '開不了 Codex 登入：' + String(e.message || e).slice(0, 120)); return { ok: true, job: this.view(id) }; }
    job.proc = p;
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
    const take = (d) => {
      job.out = (job.out + plain(d)).slice(-6000);
      const u = /https:\/\/auth\.openai\.com\/\S*device\S*(?=\s)/.exec(job.out);
      if (u && !job.url) job.url = u[0].replace(/[)\].,'"]+$/, '');
      // the one-time code: the line after "Enter this one-time code", e.g. 0OKG-TSLST
      const c = /one-time code[^\n]*\n\s*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})(?=\s)/i.exec(job.out);
      if (c && !job.code) job.code = c[1];
    };
    if (p.stdout) p.stdout.on('data', take);
    if (p.stderr) p.stderr.on('data', take);
    p.on('error', (e) => this._end(job, 'failed', e && e.code === 'ENOENT' ? '找不到 codex 指令' : 'Codex 登入沒跑起來：' + String(e.message || e).slice(0, 120)));
    p.on('exit', (code) => {
      job.proc = null;
      if (job.state !== 'waiting') return;
      if (code === 0) { this._end(job, 'done', ''); try { this.onSignedIn(); } catch (e) {} }
      else this._end(job, 'failed', this._why(job.out));
    });
    job.timer = setTimeout(() => { if (job.state === 'waiting') { killTree(job.proc, this.spawn, this.platform); job.proc = null; this._end(job, 'failed', '代碼過期了（15 分鐘），已經取消；要的話再按一次登入'); } }, LOGIN_MS);
    if (job.timer.unref) job.timer.unref();
    return { ok: true, job: this.view(id) };
  }
  // Codex's own words for what went wrong, without the warning lines it prints on every start
  _why(out) {
    const lines = plain(out).split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^WARNING:|helper binaries|^Welcome to Codex|^OpenAI's command-line/i.test(s));
    const bad = lines.filter((s) => /error|fail|denied|expired|not enabled|unauthori[sz]ed|forbidden/i.test(s)).pop();
    return bad ? 'Codex 沒登入成功：' + bad.slice(0, 200) : 'Codex 沒登入成功';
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
    return j ? { id: j.id, provider: 'codex', state: j.state, url: j.url, code: j.code, error: j.error } : null;
  }
}

module.exports = { endNow, CodexLogin, killTree, LOGIN_MS };
