'use strict';
// Signing Gemini in from the board (asked 2026-12-26: "I added the Gemini account - why was I never asked to sign
// in?"). Until then the board only looked whether the CLI was installed, said "已安裝", and the first message to
// Gemini came back with its own "Gemini API key is missing or not configured."
//
// How (measured 2026-12-26, Gemini CLI 0.74.1, no account used - a made-up code, which Google refused): Gemini has
// no sign-in command, but over ACP (`gemini --acp`) `initialize` lists its sign-in methods and `authenticate
// {methodId: 'oauth-personal'}` runs the Google one. With NO_BROWSER set it does not open a browser on this
// computer: it prints
//     Please visit the following URL to authorize the application:
//     https://accounts.google.com/o/oauth2/v2/auth?...        (redirect: codeassist.google.com/authcode)
//     Enter the authorization code:
// on its output, between the protocol's own lines, and reads the code from its input - the same pipe the protocol
// is on. The page at that address shows the code after the Google sign-in, on any device: the phone too, which the
// browser sign-in cannot serve (it comes back to 127.0.0.1 of this computer). A code Google refuses gets one more
// try, with a new address; then `authenticate` answers with an error. When it answers well Gemini has kept the
// sign-in and written security.auth.selectedType into its own settings.
//
// A company, school or Workspace account, and a Code Assist licence, also need a Google Cloud project (its docs:
// "Organization accounts ... require a Google Cloud project"): the sign-in itself works, then Gemini answers "This
// account requires setting the GOOGLE_CLOUD_PROJECT ...". The project is handed in as env (o.env), and the sign-in
// started again. Whether that takes a second visit to Google (read in the CLI's own source, 0.74.1 - not run with
// an account): the tokens are kept as soon as Google takes the code, before the project is looked at, and
// `authenticate` throws them away at its start only when the settings already name ANOTHER way in (an API key,
// Vertex). So for most it ends at once; for someone whose Gemini was set to a key, Google's page comes once more -
// the words below promise neither. When `authenticate` ends well it writes security.auth.selectedType
// 'oauth-personal' into the user's Gemini settings whatever was there: from then on that Gemini uses the Google
// account, which the page says before the code is sent (public/index.html, data-gmswitch).
//
// The board never sees a password or token: the sign-in and what it keeps are Gemini's own (~/.gemini). The code
// typed on the page is passed to Gemini and not kept or logged (Gemini echoes it on its output: that text is read
// for the next address only, and dropped).
const { spawn: realSpawn } = require('child_process');
const crypto = require('crypto');
const { killTree, grouped } = require('./codexlogin');
const { noted } = require('./endtree');
const { refusedAccount } = require('./gemini');

const LOGIN_MS = 12 * 60 * 1000;   // Gemini gives each of its two tries five minutes; a little over both
const KEEP_MS = 5 * 60 * 1000;
const START_MS = 90 * 1000;        // the address comes about 6 s after the start (measured); none by now: given up
const METHOD = 'oauth-personal';

const plain = (s) => String(s || '').replace(/\u001b\[[0-9;?<>=]*[A-Za-z]/g, '');

// Gemini's words for why the sign-in did not hold -> {kind, text}: what the page says, and what it offers next
// (kind 'project': the field for the Google Cloud project; kind 'refused': Google will not serve the account - a
// personal one, or a company one with no project: the field as well, but nowhere said as "a project is missing")
function whyNot(message) {
  const m = String(message || '');
  // An account Google will not serve in Gemini CLI, in Google's own sentence (lib/gemini.js refusedAccount has it whole,
  // as measured): a personal one - free, Google AI Pro, Ultra, shut out of Gemini CLI since 2026-06-18 (Google's page on
  // the end of Gemini Code Assist for individuals; the CLI's README) - or a company one with no Google Cloud project.
  // The board showed that sentence cut at 200 characters, in English (asked 2026-12-27: "他寫這個是什麼意思"), so it is
  // said in the reader's words, for both accounts. A kind of its own, not 'project': the page gives the field for the
  // project (what the company account needs), but the lines that read "signed in at Google, a project still wanted"
  // are for an account known to lack one - a personal account told that would be sent to fill in an ID that cannot
  // help (review 2026-12-27). Looked for first: the same answer may carry words the lines below know (a tier, the project's name).
  // "Sign in again with another account" is not offered: measured the same day, Gemini kept the refused sign-in and
  // answered the next `authenticate` with this sentence at once, no address given - and it has no sign-out command.
  if (refusedAccount(m)) return { kind: 'refused', text: 'Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。個人的 Google 帳號（免費、Google AI Pro、Ultra）：Google 已經不讓個人登入 Gemini CLI，要個人改用另一套產品 Antigravity，看板也接得上：關掉這裡，在「＋ 加入帳號」改加「Antigravity」方案，用同一個 Google 帳號登入；要繼續用 Gemini CLI 就改加「Gemini · API key」方案（用付費的 Gemini API 金鑰）。公司或學校的帳號（要有 Gemini Code Assist 授權）：要指定 Google Cloud 專案，在下面填專案 ID（已經填了就確認有沒有填對），再按「用這個專案再登入」。要換另一個 Google 帳號登入，看板目前還做不到：Gemini 會沿用這台電腦上次登入的那個帳號。' };
  if (/Invalid Google Cloud Project ID/i.test(m)) return { kind: 'project', text: 'Google Cloud 專案 ID 的格式不對：要填的是專案 ID（英文小寫、數字和連字號，例如 my-team-123），不是全是數字的專案編號。改好再按一次登入' };
  if (/requires setting the GOOGLE_CLOUD_PROJECT/i.test(m)) return { kind: 'project', text: '這個 Google 帳號要另外指定 Google Cloud 專案才能用 Gemini（公司、學校、Workspace 帳號和 Code Assist 授權都要）。在下面填專案 ID，再按一次登入。剛才在 Google 登入的多半還留著，不用再登入一次；如果又出現登入連結，就照著再做一次' };
  // (a tier Google will not serve, without its sentence above: either kind of account here too, so kind 'refused' - as
  // 'project' the account's line read "signed in at Google, a project still wanted" to a personal account: review 2026-12-27)
  if (/not eligible|IneligibleTier|ineligible/i.test(m)) return { kind: 'refused', text: 'Google 說這個帳號目前不能用 Gemini CLI（個人的 Google 帳號，不管免費、Google AI Pro 還是 Ultra，都已經不能用；公司或學校的帳號要指定 Google Cloud 專案）。是公司或學校的帳號就在下面填專案 ID，再按「用這個專案再登入」；個人的帳號改加「Antigravity」方案，或「Gemini · API key」方案' };
  if (/Failed to authenticate with user code|invalid_grant/i.test(m)) return { kind: 'code', text: '代碼兩次都沒通過（貼錯、貼不完整，或放太久過期了）。再按一次登入，用新的連結重新來' };
  if (/timed out/i.test(m)) return { kind: 'timeout', text: '五分鐘內沒有貼代碼，Gemini 把這次登入取消了。要的話再按一次登入' };
  return { kind: '', text: 'Gemini 沒登入成功' + (m ? '：' + m.slice(0, 200) : '') };
}

class GeminiLogin {
  // o: {geminiBin() -> path|null, spawnPlan(bin, args), env() -> env for the sign-in (the board's, with the
  //     Google Cloud project when one is set), cwd() -> a folder to run it in, spawn, now, platform, onSignedIn(jobId)}
  constructor(o) {
    this.geminiBin = o.geminiBin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.env = o.env || (() => process.env);
    this.cwd = o.cwd || (() => undefined);
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.platform = o.platform || process.platform;
    this.onSignedIn = o.onSignedIn || (() => {});
    this.jobs = new Map();
  }
  _live(j) { return j.state === 'starting' || j.state === 'waiting' || j.state === 'checking'; }
  active() { for (const j of this.jobs.values()) if (this._live(j)) return j; return null; }
  _sweep() { for (const [id, j] of this.jobs) if (!this._live(j) && this.now() - j.endedAt > KEEP_MS) this.jobs.delete(id); }
  start() {
    this._sweep();
    const on = this.active();
    if (on) return { ok: true, job: this.view(on.id), already: true };
    const bin = this.geminiBin();
    if (!bin) return { ok: false, error: '這台電腦還沒裝 Gemini CLI' };
    const id = crypto.randomBytes(8).toString('hex');
    // state: starting (no address yet) -> waiting (address shown, a code can be sent) -> checking (code sent)
    //        -> done | failed | cancelled; a refused code goes back to waiting with the new address and a note
    const job = { id, provider: 'gemini', state: 'starting', url: '', note: '', error: '', kind: '', ready: false, sent: false, rest: '', text: '', err: '', startedAt: this.now(), endedAt: 0 };
    this.jobs.set(id, job);
    const plan = this.spawnPlan(bin, ['--acp', '--skip-trust']);
    let p;
    const group = grouped(this.spawn, this.platform);   // (ended with what it started: lib/codexlogin.js killTree)
    try {
      p = this.spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: this.cwd(), env: Object.assign({}, this.env(), { NO_BROWSER: 'true' }) }, group ? { detached: true } : {}, plan.opts));
    } catch (e) { this._end(job, 'failed', '開不了 Gemini 登入：' + String(e.message || e).slice(0, 120)); return { ok: true, job: this.view(id) }; }
    if (group) p._boardGroup = true;
    job.proc = p;
    if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
    const send = (o) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch (e) {} };
    if (p.stdout) p.stdout.on('data', (d) => this._take(job, String(d), send));
    if (p.stderr) p.stderr.on('data', (d) => { job.err = (job.err + plain(d)).slice(-2000); });
    p.on('error', (e) => this._end(job, 'failed', e && e.code === 'ENOENT' ? '找不到 gemini 指令' : 'Gemini 登入沒跑起來：' + String(e.message || e).slice(0, 120)));
    p.on('exit', () => {
      job.proc = null;
      if (!this._live(job)) return;
      // (Google's refusal of the account is known wherever it stands in what was printed: the CLI prints the failed
      // request as an object, the sentence in pieces over several lines)
      const w = whyNot(refusedAccount(job.err) ? job.err : (job.err.split(/\r?\n/).map((s) => s.trim()).filter((s) => /error|fail|denied|requires|invalid|not eligible/i.test(s)).pop()) || '');
      this._end(job, 'failed', w.text, w.kind);
    });
    job.timer = setTimeout(() => { if (this._live(job)) { this._kill(job); this._end(job, 'failed', '太久沒有完成登入，已經取消；要的話再按一次登入', 'timeout'); } }, LOGIN_MS);
    if (job.timer.unref) job.timer.unref();
    // no address and no answer: not left reading "asking Gemini for the address" until the long time above is up
    job.startTimer = setTimeout(() => { if (job.state === 'starting') { this._kill(job); this._end(job, 'failed', 'Gemini 一分半鐘內沒有給登入連結，已經取消；按「再試一次」', 'timeout'); } }, START_MS);
    if (job.startTimer.unref) job.startTimer.unref();
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'session-board', title: 'Session Board', version: '1' } } });
    return { ok: true, job: this.view(id) };
  }
  // Gemini's output: the protocol's lines (JSON, one a line) and, between them, what the sign-in prints
  _take(job, chunk, send) {
    if (!this._live(job)) return;
    job.rest += chunk;
    let i;
    while ((i = job.rest.indexOf('\n')) >= 0) {
      const line = plain(job.rest.slice(0, i)).trim(); job.rest = job.rest.slice(i + 1);
      if (!line) continue;
      let m = null;
      if (line[0] === '{') { try { m = JSON.parse(line); } catch (e) {} }
      if (m && typeof m === 'object') { this._answer(job, m, send); if (!this._live(job)) return; }
      else job.text = (job.text + line + '\n').slice(-3000);
    }
    // the prompt for the code has no line end: looked for in what is left over as well
    const seen = job.text + plain(job.rest);
    const u = /Please visit the following URL[^\n]*\n\s*(https:\/\/accounts\.google\.com\/\S+)/.exec(seen);
    if (u && /Enter the authorization code/.test(seen.slice(u.index))) {
      // a new address after a code was sent: that code was refused. (Printed again with no code sent, nothing was
      // refused: the note stays what it was.)
      const again = !!job.url && job.sent;
      job.url = u[1]; job.ready = true; job.sent = false; job.text = ''; job.rest = '';
      if (again) job.note = '剛才的代碼 Google 不接受（貼錯、貼不完整，或放太久過期了）。登入連結換了一個：用下面的新連結再登入一次，貼新的代碼。這是最後一次機會，再錯要重新按登入';
      job.state = 'waiting';
    }
  }
  _answer(job, m, send) {
    if (m.id === 1) {
      if (m.error || !m.result) return this._fail(job, { kind: '', text: 'Gemini 沒有回應登入的要求' + (m.error && m.error.message ? '：' + String(m.error.message).slice(0, 200) : '') });
      const methods = Array.isArray(m.result.authMethods) ? m.result.authMethods.map((x) => x && x.id) : [];
      if (!methods.includes(METHOD)) return this._fail(job, { kind: '', text: '這一版 Gemini CLI 沒有提供 Google 帳號登入，看板沒辦法替你登入' });
      send({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: METHOD } });
    } else if (m.id === 2) {
      if (m.error) return this._fail(job, whyNot(m.error.message));
      this._kill(job);
      this._end(job, 'done', '');
      try { this.onSignedIn(job.id); } catch (e) {}
    }
  }
  _fail(job, w) { this._kill(job); this._end(job, 'failed', w.text, w.kind); }
  // the code from Google's page: passed straight to Gemini
  code(id, text) {
    const job = this.jobs.get(id);
    if (!job || !this._live(job) || !job.proc) return { ok: false, error: '這個登入已經結束，請重新按登入' };
    if (job.state !== 'waiting' || !job.ready) return { ok: false, error: job.state === 'checking' ? '上一組代碼還在確認，等一下' : '登入連結還沒準備好，等一下' };
    const c = String(text || '').trim();
    if (!c || c.length > 2000 || /[\s\u0000-\u001f]/.test(c)) return { ok: false, error: '把 Google 頁面上那組代碼整段貼上（中間不會有空白或換行）' };
    try { job.proc.stdin.write(c + '\n'); } catch (e) { return { ok: false, error: '代碼送不進去，請重新按登入' }; }
    job.ready = false; job.sent = true; job.state = 'checking'; job.note = ''; job.text = ''; job.rest = '';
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
    job.ready = false; job.text = ''; job.rest = ''; job.err = '';
  }
  view(id) {
    const j = this.jobs.get(id);
    return j ? { id: j.id, provider: 'gemini', state: j.state, url: j.url, note: j.note, error: j.error, kind: j.kind } : null;
  }
}

module.exports = { GeminiLogin, whyNot, plain, LOGIN_MS, START_MS, METHOD };
