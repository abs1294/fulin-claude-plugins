'use strict';
// Signing a Claude account in from the board (asked 2026-12-13: "adding an account and signing it in
// should be one step - why add first and then copy a command to a terminal?").
//
// The board runs Claude Code's own `claude auth login` with CLAUDE_CONFIG_DIR set to the account's profile
// folder - no terminal needed (measured 2026-12-13, Claude Code 2.1.345: with no terminal attached it opens
// the browser itself, prints a sign-in address, and waits; the browser comes back to localhost on this
// computer when done; a code written to its input is taken too - for signing in from another device, the
// phone, where the browser cannot come back here). When it ends well, `claude auth status --json` in the
// same folder says who signed in and on what plan, so the account gets its name and plan by itself.
//
// The board never sees a password or token: the sign-in and its credentials are Claude Code's. What is kept
// from the status is the email (to name the account and refuse the same one twice) and the plan word.
// The code typed on the phone is passed through to the sign-in and not kept or logged.
const { spawn: realSpawn } = require('child_process');
const crypto = require('crypto');
const { killTree } = require('./codexlogin');
const { after, noted } = require('./endtree');

const LOGIN_MS = 10 * 60 * 1000;   // a sign-in left open longer than this is given up
const KEEP_MS = 5 * 60 * 1000;     // a finished job stays readable this long, for the page to pick its end up

// 'max' + 'max_20x' -> 'Max 20x'; 'pro' -> 'Pro'; nothing known -> ''
function planWord(sub, tier) {
  const m = /^max_(\d+)x$/i.exec(String(tier || ''));
  if (m) return 'Max ' + m[1] + 'x';
  const s = String(sub || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '';
}

class AccountLogin {
  // plan(bin, args) -> {file, args, opts}: how to start it - on Windows an npm install is a .cmd, which only
  // cmd.exe starts (server.js: lib/codex.js findBin + spawnPlan). Not given: bin as it is.
  // o: {accounts (lib/accounts.js), bin, plan, env() -> base env for a profile, defaultEnv() -> the default account's env, spawn, now}
  constructor(o) {
    this.accounts = o.accounts;
    this.bin = o.bin || 'claude';
    this.plan = o.plan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.platform = o.platform || process.platform;
    this.baseEnv = o.env || (() => process.env);
    this.defaultEnv = o.defaultEnv || (() => { const e = Object.assign({}, process.env); delete e.CLAUDE_CONFIG_DIR; return e; });
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.onSignedIn = o.onSignedIn || (() => {});   // told the folder of an account just signed in (lib/whoami.js asks again)
    this.jobs = new Map();
  }
  _env(dir, extra) {
    const env = Object.assign({}, this.baseEnv(), extra || {});
    env.CLAUDE_CONFIG_DIR = dir;
    return env;
  }
  _run(args, opts) {
    const plan = this.plan(this.bin, args), p = this.spawn(plan.file, plan.args, Object.assign({ windowsHide: true, shell: false }, opts, plan.opts));
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});   // (written to as it ends: said by its exit, not a crash of the board)
    // under a .cmd, claude itself is cmd.exe's child: the tree. Otherwise only it - not what it opened
    p._stop = (now) => { if (plan.opts && plan.opts.windowsVerbatimArguments) killTree(p, this.spawn, this.platform, now); else { try { p.kill(); } catch (e) {} } };
    return p;
  }
  _sweep() {
    for (const [id, j] of this.jobs) if (j.state !== 'waiting' && j.state !== 'checking' && this.now() - j.endedAt > KEEP_MS) this.jobs.delete(id);
  }
  // one sign-in at a time: a second start while one waits gives that one back
  active() { for (const j of this.jobs.values()) if (j.state === 'waiting' || j.state === 'checking') return j; return null; }
  // start({accountId}) signs an existing account in again (one that shows not signed in);
  // start({}) puts a new profile aside and signs it in - it becomes an account only when that ends well.
  start(o = {}) {
    this._sweep();
    const on = this.active();
    if (on && (on.reserved ? '' : on.accountId) !== String(o.accountId || '')) return { ok: false, error: '另一個帳號的登入還在等，先完成或取消它' };
    if (on) return { ok: true, job: this.view(on.id), already: true };
    let accountId = '', dir, reserved = false, shared = [];
    if (o.accountId) {
      const a = this.accounts.queue().find((x) => x.id === o.accountId);
      if (!a || a.id === 'default') return { ok: false, error: '沒有這個帳號' };
      accountId = a.id; dir = this.accounts.profileDir(a.id);
    } else {
      const r = this.accounts.reserve();
      accountId = r.id; dir = r.dir; reserved = true; shared = r.shared || [];
    }
    const id = crypto.randomBytes(8).toString('hex');
    const job = { id, accountId, dir, reserved, shared, state: 'waiting', url: '', error: '', out: '', startedAt: this.now(), endedAt: 0, account: null, opened: false };
    this.jobs.set(id, job);
    let p;
    try { p = this._run(['auth', 'login'], { env: this._env(dir, o.browser ? { BROWSER: o.browser } : null), stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { this._fail(job, '開不了登入：' + String(e.message || e).slice(0, 120)); return { ok: true, job: this.view(id) }; }
    job.proc = p;
    const take = (d) => {
      job.out = (job.out + String(d)).slice(-4000);
      // the address printed for another device (the browser on this computer is opened by the sign-in itself)
      const m = /https:\/\/\S+(?=\s)/.exec(job.out);
      if (m && !job.url) job.url = m[0].replace(/[)\].,'"]+$/, '');
      if (/Opening browser/i.test(job.out)) job.opened = true;
    };
    if (p.stdout) p.stdout.on('data', take);
    if (p.stderr) p.stderr.on('data', take);
    p.on('error', (e) => this._fail(job, e && e.code === 'ENOENT' ? '找不到 claude 指令：這台電腦的 Claude Code 沒裝好' : '登入沒跑起來：' + String(e.message || e).slice(0, 120)));
    p.on('exit', (code) => {
      job.proc = null;
      clearTimeout(job.timer);
      if (job.state !== 'waiting') return;
      if (code === 0) this._check(job);
      else this._fail(job, this._why(job.out));
    });
    job.timer = setTimeout(() => { if (job.state === 'waiting') { this._kill(job); this._fail(job, '十分鐘內沒有完成登入，已經取消；要的話再加一次'); } }, LOGIN_MS);
    if (job.timer.unref) job.timer.unref();
    return { ok: true, job: this.view(id) };
  }
  // what went wrong, in words: Claude Code's own line when it gave one (it is about the sign-in, never a secret)
  _why(out) {
    const line = String(out || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => /couldn't|could not|error|failed|denied|expired/i.test(s)).pop();
    return line ? '沒登入成功：' + line.replace(/^Paste code here if prompted\s*>\s*/i, '').slice(0, 200) : '沒登入成功';
  }
  // the code from the sign-in page, typed on another device: passed straight to the sign-in
  code(id, text) {
    const job = this.jobs.get(id);
    if (!job || job.state !== 'waiting' || !job.proc) return { ok: false, error: '這個登入已經結束，請重新加入' };
    const c = String(text || '').trim();
    if (!c || c.length > 2000 || /[\r\n]/.test(c)) return { ok: false, error: '把登入頁給的代碼整段貼上' };
    try { job.proc.stdin.write(c + '\n'); } catch (e) { return { ok: false, error: '代碼送不進去，請重新加入' }; }
    return { ok: true, job: this.view(id) };
  }
  cancel(id, now) {   // now: the board is about to exit (lib/codexlogin.js killTree)
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: '沒有這個登入' };
    if (job.state === 'waiting' || job.state === 'checking') {
      // cancelled while who signed in is being checked (2026-12-15): the sign-in itself already
      // finished, so the check still records what it finds (a duplicate mark, or the sign-in) -
      // only the job's end is the cancel. A new account is not adopted either way.
      if (job.state === 'checking') job.cancelled = true;
      this._kill(job, now === true); this._end(job, 'cancelled', '');
    }
    return { ok: true, job: this.view(id) };
  }
  _kill(job, now) {
    const p = job.proc; job.proc = null;
    if (!p) return;
    try { if (p.stdin) p.stdin.end(); } catch (e) {}
    p._stop(now);
  }
  _fail(job, why) { if (job.state === 'waiting' || job.state === 'checking') this._end(job, 'failed', why); }
  _end(job, state, error) {
    if (job.state !== 'waiting' && job.state !== 'checking') return;   // already ended (cancelled while checking): the record stands, the end does not change
    clearTimeout(job.timer);
    job.state = state; job.error = error || ''; job.endedAt = this.now();
    // nothing half-made left behind (a file still held by the sign-in just stopped: once more in a moment)
    if (state !== 'done' && job.reserved) after(() => {   // (the board closing: once the sign-in has ended, not while it still writes there)
      if (this.accounts.discard(job.accountId)) return;
      // a file still held by the sign-in just stopped (Windows): swept again, more than once -
      // one retry five seconds on left the folder behind when the hold lasted longer (2026-12-15)
      for (const ms of [1000, 5000, 30000]) { const t = setTimeout(() => this.accounts.sweepReserved(), ms); if (t.unref) t.unref(); }
    });
    if (state === 'done') { try { this.onSignedIn(job.dir); } catch (e) {} }
  }
  // signed in: who, on what plan - from Claude Code itself, in the same folder
  _check(job) {
    job.state = 'checking';
    this.status(job.dir).then((st) => {
      if (job.state !== 'checking' && !job.cancelled) return;
      if (!st || !st.loggedIn) return this._fail(job, '登入程式結束了，但這個帳號沒有登入');
      const email = String(st.email || '').trim(), plan = planWord(st.subscriptionType, st.planTier);
      return this._same(email, job.reserved ? '' : job.accountId).then((same) => {
        if (job.state !== 'checking' && !job.cancelled) return;
        if (job.reserved) {
          if (job.cancelled) return;   // given up while checking: not adopted, folder already discarded
          if (same === 'default') return this._fail(job, '「' + email + '」就是預設帳號，沒有再加一次；要加的是另一個帳號，登入時換一個');
          if (same) return this._fail(job, '「' + email + '」已經在佇列裡了（' + same + '），沒有再加一次');
          const r = this.accounts.adopt(job.accountId, email || '新帳號', plan, email);
          if (!r.ok) return this._fail(job, r.error);
          job.account = { id: r.account.id, name: r.account.name, plan: r.account.plan };
          return this._end(job, 'done', '');
        }
        const a = this.accounts.queue().find((x) => x.id === job.accountId) || {};
        if (same) {   // signed in, but as one already here: two entries would be one account's limits
          this.accounts.noteSame(job.accountId, same === 'default' ? '預設帳號' : same);
          try { this.onSignedIn(job.dir); } catch (e) {}
          return this._fail(job, '這次登入的是「' + email + '」，跟' + (same === 'default' ? '預設帳號' : '「' + same + '」') + '是同一個。再登入一次，換成「' + (a.name || '') + '」要用的那個帳號');
        }
        this.accounts.noteSignIn(job.accountId, email, plan);
        if (job.cancelled) { try { this.onSignedIn(job.dir); } catch (e) {} }
        job.account = { id: a.id, name: a.name, plan: plan || a.plan };
        this._end(job, 'done', '');
      });
    }).catch(() => this._fail(job, '登入完成了，但讀不到登入的是誰'));
  }
  // who else here is signed in as this email: 'default', an account's name, or ''. An account added from a
  // terminal has no email kept: Claude Code is asked in its folder
  async _same(email, exceptId) {
    if (!email) return '';
    const is = (x) => !!x && String(x).trim().toLowerCase() === email.toLowerCase();
    if (is(await this.defaultEmail())) return 'default';
    for (const a of this.accounts.state.accounts.slice()) {
      if (a.id === exceptId) continue;
      let at = a.email; if (!at) { const st = await this.status(this.accounts.profileDir(a.id)); at = st && st.loggedIn && st.email; }
      if (is(at)) return a.name;
    }
    return '';
  }
  // `claude auth status --json` in a folder -> the parsed answer, or null
  status(dir) {
    return new Promise((resolve) => {
      let p, out = '';
      // the default account: the env the board was started with (on macOS a CLAUDE_CONFIG_DIR, even one
      // naming ~/.claude, is a different Keychain entry - so it is not spelled out here)
      const env = dir ? this._env(dir) : this.defaultEnv();
      try { p = this._run(['auth', 'status', '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve(null); }
      const t = setTimeout(() => { p._stop(); resolve(null); }, 20000);
      if (p.stdout) p.stdout.on('data', (d) => { out += d; });
      p.on('error', () => { clearTimeout(t); resolve(null); });
      p.on('close', () => { clearTimeout(t); try { resolve(JSON.parse(out.slice(out.indexOf('{')))); } catch (e) { resolve(null); } });
    });
  }
  // the default account's email (the ~/.claude one), so it is not added a second time
  defaultEmail() { return this.status('').then((st) => (st && st.loggedIn && st.email) || '').catch(() => ''); }
  view(id) {
    const j = this.jobs.get(id);
    if (!j) return null;
    return { id: j.id, accountId: j.accountId, isNew: j.reserved, state: j.state, url: j.url, opened: j.opened, error: j.error, account: j.account, shared: j.state === 'done' ? j.shared : [] };
  }
}

module.exports = { AccountLogin, planWord, LOGIN_MS };
