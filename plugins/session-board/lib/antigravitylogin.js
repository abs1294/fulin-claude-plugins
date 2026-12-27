'use strict';
// Signing Antigravity in from the board (2026-12-27; the rule since 2026-12-13: an account is signed in before it
// is added). `agy login --no-browser`, not `agy login`: that one opens a browser on this computer, which a phone
// on the board cannot use.
//
// Measured 2026-12-27, agy 1.6.4, Windows, no account used (a made-up code, and no code at all):
//   it prints on its output
//       Open this URL in a browser to sign in with Google:
//       (blank)
//         https://accounts.google.com/o/oauth2/auth?...      (comes back to https://antigravity.google/oauth-callback)
//       (blank)
//       Paste the authorization code (or full callback URL) and press Enter:
//   and reads one line from its input. It starts nothing else (no browser; the clipboard is left alone).
//   A code Google refuses: it ends 1 at once -
//       Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."
//     with no second try, so the sign-in is started again for a new address.
//   Its input closed with nothing typed: it ends 1, "Error: login cancelled: no authorization code was entered".
// Measured the same day with an account, signing in through the browser (`agy login`, not this command): once
// Google's step is over agy asks which plan, on its output -
//       Select a plan for <email>:
//         1. Antigravity Starter Quota
//       Enter plan number (1-1, or q to cancel):
//   (a space after that colon and no line end), reads the number as one line from its input, prints
//       Signed in as <email> (Antigravity Starter Quota).
//   and ends 0.
// NOT measured: whether `agy login --no-browser` asks the same question once the pasted code is taken. It is
// GUESSED here that it does, in the same words: the question is looked for after the code is sent, and a sign-in that
// ends 0 with no question asked is signed in all the same. With one plan listed the board answers 1 itself; with
// more, the page is given the list (state 'plan') and the number chosen there is passed on. A list of more than one
// was never seen. The sign-in is read as done when agy ends 0 - and whoever is told (onSignedIn) asks
// `agy login --status` before anything is added (lib/antigravity.js).
//
// The board never sees a password or token: the sign-in and what it keeps are agy's own. The code typed on the page
// is passed to agy and not kept or logged. The address agy names in its question is not kept either: what agy
// prints is held in memory only while the sign-in runs and dropped whole when it ends, and no view or error carries
// an address (noMail below, over what is said at the end - not piece by piece, where an address cut in two would pass).
const { spawn: realSpawn } = require('child_process');
const crypto = require('crypto');
const { killTree, grouped } = require('./codexlogin');
const { noted } = require('./endtree');

const LOGIN_MS = 12 * 60 * 1000;   // how long agy itself waits for the code is not known: the board's own limit, Gemini's
const KEEP_MS = 5 * 60 * 1000;
const START_MS = 90 * 1000;        // the address came within a second (measured); none by now: given up
const ARGS = ['login', '--no-browser'];

const plain = (s) => String(s || '').replace(/\u001b\[[0-9;?<>=]*[A-Za-z]/g, '');
// an address in what agy printed is not shown: its own lines name the account ("Select a plan for <email>:")
const noMail = (s) => String(s || '').replace(/[^\s<>()'"]+@[^\s<>()'"]+/g, '（帳號）');
// agy's question for the plan, whole: the lines "  <n>. <name>" between its first line and the one asking for the
// number (which has no line end, so it is not waited for)
const PLAN_ASK = /Select a plan for[^\n]*\n(?:[ \t]*\n)*((?:[ \t]*\d+\.[ \t]+[^\n]*\n)+)(?:[ \t]*\n)*[ \t]*Enter plan number[^\n]*:/;
// -> [{n, name}] the plans that question lists, [] when it is not (all) there yet
function plansIn(text) {
  const m = PLAN_ASK.exec(String(text || '').replace(/\r\n?/g, '\n'));
  if (!m) return [];
  return m[1].split('\n').map((s) => /^[ \t]*(\d{1,3})\.[ \t]+(.*\S)[ \t]*$/.exec(s)).filter(Boolean).map((x) => ({ n: Number(x[1]), name: noMail(x[2]).slice(0, 80) }));
}

// The lines of what agy printed that can say why it failed - the one reading of them (2026-12-27: there were two, and
// they disagreed about a line standing after its question). Not why: its log lines (E1227 12:00:00 ... file.go:1]),
// "not signed in", and what it asks. Its two questions that have no line end - for the plan's number, for the code -
// are taken off the front of the line, so what agy printed next (it stands on that line) is read. A line it marked
// as the error is kept whatever it looks like; of the others, the question for the plan, its numbered plans and the
// address are not why.
function saidLines(out) {
  return plain(out).split(/\r?\n/).map((x) => x.replace(/^\s*Enter plan number[^:]*:\s*/i, '').replace(/^.*\bpress Enter:\s*/i, '').trim())
    .filter((x) => x && !/^[EWIF]\d{4} \d\d:\d\d:\d\d/.test(x) && !/^Error: not signed in/i.test(x)
      && (/^Error:/i.test(x) || (!/^Select a plan for/i.test(x) && !/^\d+\.\s+\S/.test(x) && !/^Open this URL/i.test(x) && !/^https?:\/\/\S+$/i.test(x) && !/^Paste the authorization code/i.test(x))));
}
// agy's words for why the sign-in did not hold -> {kind, text}, from its two outputs (which of them it uses was not
// told apart, so both are read): the board's words for the refusals it knows; else the line agy marked as the error -
// stderr's before stdout's; else the last thing it said - stderr's before stdout's. Its own line is given whole up to
// 300 characters. An address is never in it (noMail, over the whole line at the end).
function whyNot(err, out) {
  const m = plain(err) + '\n' + plain(out);
  if (/invalid_grant|Malformed auth code|token exchange failed/i.test(m)) return { kind: 'code', text: 'Google 不接受這組代碼（貼錯、貼不完整，或放太久過期了）。再按一次登入，用新的連結重新來' };
  if (/no authorization code was entered/i.test(m)) return { kind: 'code', text: 'Antigravity 沒有收到代碼就結束了。再按一次登入' };
  const e = saidLines(err), o = saidLines(out);
  const marked = (lines) => lines.filter((x) => /^Error:/i.test(x)).pop();
  const said = noMail((marked(e) || marked(o) || e.pop() || o.pop() || '').replace(/^Error:\s*/i, ''));
  return { kind: '', text: 'Antigravity 沒登入成功' + (said ? '：' + said.slice(0, 300) : '') };
}

class AntigravityLogin {
  // o: {agyBin() -> path|null, spawnPlan(bin, args), env() -> the environment to start it in, cwd() -> a folder to
  //     run it in, spawn, now, platform, onSignedIn(jobId)}
  constructor(o) {
    this.agyBin = o.agyBin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.env = o.env || (() => process.env);
    this.cwd = o.cwd || (() => undefined);
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.platform = o.platform || process.platform;
    this.onSignedIn = o.onSignedIn || (() => {});
    this.jobs = new Map();
  }
  _live(j) { return j.state === 'starting' || j.state === 'waiting' || j.state === 'checking' || j.state === 'plan'; }
  active() { for (const j of this.jobs.values()) if (this._live(j)) return j; return null; }
  _sweep() { for (const [id, j] of this.jobs) if (!this._live(j) && this.now() - j.endedAt > KEEP_MS) this.jobs.delete(id); }
  start() {
    this._sweep();
    const on = this.active();
    if (on) return { ok: true, job: this.view(on.id), already: true };
    const bin = this.agyBin();
    if (!bin) return { ok: false, error: '這台電腦還沒裝 Antigravity CLI' };
    const id = crypto.randomBytes(8).toString('hex');
    // state: starting (no address yet) -> waiting (address shown, a code can be sent) -> checking (code sent)
    //        [-> plan (agy lists more than one plan: one is chosen, plan() below) -> checking]
    //        -> done | failed | cancelled   (the states and the view are Gemini's, but for plan: one panel of the page serves both)
    const job = { id, provider: 'antigravity', state: 'starting', url: '', note: '', error: '', kind: '', out: '', err: '', ask: '', plans: [], answered: false, startedAt: this.now(), endedAt: 0 };
    this.jobs.set(id, job);
    const plan = this.spawnPlan(bin, ARGS.slice());
    const group = grouped(this.spawn, this.platform);   // (ended with what it started: lib/codexlogin.js killTree)
    let p;
    try {
      p = this.spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: this.cwd(), env: this.env() }, group ? { detached: true } : {}, plan.opts));
    } catch (e) { this._end(job, 'failed', '開不了 Antigravity 登入：' + String(e.message || e).slice(0, 120)); return { ok: true, job: this.view(id) }; }
    if (group) p._boardGroup = true;
    job.proc = p;
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
    if (p.stdout) p.stdout.on('data', (d) => this._take(job, String(d)));
    if (p.stderr) p.stderr.on('data', (d) => { if (!this._live(job)) return; job.err = (job.err + plain(d)).slice(-3000); this._asked(job, String(d)); });   // (which of its two outputs the question for the plan comes on was not told apart: both are read)
    p.on('error', (e) => this._end(job, 'failed', e && e.code === 'ENOENT' ? '找不到 agy 指令' : 'Antigravity 登入沒跑起來：' + String(e.message || e).slice(0, 120)));
    p.on('exit', (code) => {
      job.proc = null;
      if (!this._live(job)) return;
      if (code === 0) { this._end(job, 'done', ''); try { this.onSignedIn(job.id); } catch (e) {} return; }
      const w = whyNot(job.err, job.out);
      this._end(job, 'failed', w.text, w.kind);
    });
    job.timer = setTimeout(() => { if (this._live(job)) { this._kill(job); this._end(job, 'failed', '太久沒有完成登入，已經取消；要的話再按一次登入', 'timeout'); } }, LOGIN_MS);
    if (job.timer.unref) job.timer.unref();
    job.startTimer = setTimeout(() => { if (job.state === 'starting') { this._kill(job); this._end(job, 'failed', 'Antigravity 一分半鐘內沒有給登入連結，已經取消；按「再試一次」', 'timeout'); } }, START_MS);
    if (job.startTimer.unref) job.startTimer.unref();
    return { ok: true, job: this.view(id) };
  }
  // what agy prints: the address, shown once the line asking for the code is there too (a code can be taken only then)
  _take(job, chunk) {
    if (!this._live(job)) return;   // (what comes after the end is not kept)
    if (job.state !== 'starting') { job.out = (job.out + plain(chunk)).slice(-3000); return this._asked(job, chunk); }   // (kept while it runs: why it failed may be printed here, not on stderr)
    job.out = (job.out + plain(chunk)).slice(-6000);
    const u = /Open this URL[^\n]*\n\s*(https:\/\/accounts\.google\.com\/\S+)/.exec(job.out);
    if (u && /Paste the authorization code/.test(job.out.slice(u.index))) { job.url = u[1]; job.out = ''; job.state = 'waiting'; }
  }
  // What agy prints once the code is sent: its question for the plan (header - guessed for this command). One plan:
  // answered here, once. More than one - or the same question again after that answer: the page chooses.
  _asked(job, chunk) {
    if (job.state !== 'checking' || !job.proc) return;
    job.ask = (job.ask + plain(chunk)).slice(-4000);
    const plans = plansIn(job.ask);
    if (!plans.length) return;
    job.ask = '';   // (the address in it goes with it)
    if (plans.length === 1 && !job.answered) {
      job.answered = true;
      try { job.proc.stdin.write(plans[0].n + '\n'); } catch (e) {}
      return;
    }
    job.plans = plans; job.state = 'plan';
  }
  // the plan chosen on the page: its number, one of those agy listed, passed to agy as one line
  plan(id, n) {
    const job = this.jobs.get(id);
    if (!job || !this._live(job) || !job.proc) return { ok: false, error: '這個登入已經結束，請重新按登入' };
    if (job.state !== 'plan') return { ok: false, error: '現在沒有要選的方案' };
    const k = typeof n === 'number' ? n : /^\d{1,3}$/.test(String(n === undefined || n === null ? '' : n).trim()) ? Number(String(n).trim()) : NaN;
    const pick = job.plans.find((x) => x.n === k);
    if (!pick) return { ok: false, error: '沒有這個方案，從清單裡選一個' };
    try { job.proc.stdin.write(pick.n + '\n'); } catch (e) { return { ok: false, error: '選的方案送不進去，請重新按登入' }; }
    job.answered = true; job.plans = []; job.ask = ''; job.state = 'checking';
    return { ok: true, job: this.view(id) };
  }
  // the code from Google's page (or the whole address that page is at - agy takes either): passed straight to agy
  code(id, text) {
    const job = this.jobs.get(id);
    if (!job || !this._live(job) || !job.proc) return { ok: false, error: '這個登入已經結束，請重新按登入' };
    if (job.state !== 'waiting') return { ok: false, error: job.state === 'checking' ? '上一組代碼還在確認，等一下' : job.state === 'plan' ? '代碼已經通過了，現在要選方案' : '登入連結還沒準備好，等一下' };
    const c = String(text || '').trim();
    if (!c || c.length > 4000 || /[\s\u0000-\u001f]/.test(c)) return { ok: false, error: '把 Google 登入完那一頁顯示的代碼整段貼上（中間不會有空白或換行）' };
    try { job.proc.stdin.write(c + '\n'); } catch (e) { return { ok: false, error: '代碼送不進去，請重新按登入' }; }
    job.state = 'checking'; job.ask = '';
    return { ok: true, job: this.view(id) };
  }
  cancel(id, now) {   // now: the board is about to exit (lib/codexlogin.js killTree)
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: '沒有這個登入' };
    if (this._live(job)) { this._kill(job, now === true); this._end(job, 'cancelled', ''); }
    return { ok: true, job: this.view(id) };
  }
  _kill(job, now) {
    const p = job.proc; job.proc = null;
    if (!p) return;
    try { if (p.stdin) p.stdin.end(); } catch (e) {}
    killTree(p, this.spawn, this.platform, now === true);
  }
  _end(job, state, error, kind) {
    if (!this._live(job)) return;
    clearTimeout(job.timer); clearTimeout(job.startTimer);
    job.state = state; job.error = error || ''; job.kind = kind || ''; job.endedAt = this.now();
    job.out = ''; job.err = ''; job.ask = ''; job.plans = [];
  }
  // plans: [{n, name}] - there only while a plan is to be chosen (state 'plan'); every other state has Gemini's keys
  view(id) {
    const j = this.jobs.get(id);
    return j ? Object.assign({ id: j.id, provider: 'antigravity', state: j.state, url: j.url, note: j.note, error: j.error, kind: j.kind }, j.state === 'plan' ? { plans: j.plans.map((x) => ({ n: x.n, name: x.name })) } : {}) : null;
  }
}

module.exports = { AntigravityLogin, whyNot, plain, plansIn, noMail, ARGS, LOGIN_MS, START_MS };
