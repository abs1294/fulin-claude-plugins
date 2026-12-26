'use strict';
// Who is signed in, for each place the relay queue can go (asked 2026-12-13: "I don't know which account
// is signed in now - show the email"). Asked of each CLI itself, never read from a credentials file:
//   Claude: `claude auth status --json` in the account's folder (the default account: the env the board
//           started with) -> email, subscriptionType/planTier.
//   Codex:  `codex app-server`, JSON-RPC account/read (measured 2026-12-14, codex-cli 0.153.4: answers
//           {account: {type: 'chatgpt', email, planType}} in ~0.2 s, and the server ends by itself when its
//           input is closed - so nothing is left running, also on Windows where codex is a .cmd under cmd.exe).
//           `codex login status` only says "Logged in using ChatGPT", not who.
//   Gemini: it has no "who am I" (2026-12-26, Gemini CLI 0.74.1). What can be asked is whether a conversation would
//           open: `gemini --acp`, initialize, session/new. Measured signed out: session/new answers {code: -32000,
//           message: 'Gemini API key is missing or not configured.'}; when its settings name the Google sign-in and
//           the credentials are gone it starts that sign-in - with NO_BROWSER set it prints "Please visit the
//           following URL" and waits for a code, opening no browser (without it a browser would open: always set
//           here). Either is "not signed in"; an answer to session/new is "signed in"; anything else - another
//           error, no answer in time - is not known, and a Gemini not known to be signed out stays usable.
// Kept a few minutes per place, so a look at the settings does not start a CLI each time; asked again in the
// background when older than that, and at once after a sign-in from the board (forget()).
const { spawn: realSpawn } = require('child_process');
const { planWord } = require('./acctlogin');
const { killTree, grouped } = require('./codexlogin');
const { plain, whyNot } = require('./geminilogin');
const GeminiCli = require('./gemini');
const os = require('os');
const { noted } = require('./endtree');

const TTL_MS = 5 * 60 * 1000;
const ASK_MS = 15000;
// Asking Gemini starts its whole CLI (about 4 s here) where Codex answers in 0.2 s: a Gemini known to be signed in
// is asked again every half hour, not every few minutes. One signed out or not known is asked again after the short
// time only while the account settings are being looked at (gemini({soon: true}) below), so a sign-in made in a
// terminal shows there within minutes; with nobody looking it waits the half hour too.
const GEMINI_TTL_MS = 30 * 60 * 1000;
const GEMINI_ASK_MS = 25000;   // Gemini takes seconds to start, and session/new loads its own MCP servers first
const REAP_MS = 3000;   // grace for an answered app-server to leave on its own before it is killed

class WhoAmI {
  // o: {claudeStatus(dir) -> Promise<status|null> (lib/acctlogin.js status: '' = the default account),
  //     codexBin() -> path|null, spawnPlan(bin, args) (lib/codex.js), spawn, now}
  constructor(o) {
    this.claudeStatus = o.claudeStatus;
    this.codexBin = o.codexBin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.geminiBin = o.geminiBin || (() => null);
    this.geminiEnv = o.geminiEnv || (() => process.env);   // the board's, with the Google Cloud project when one is set
    this.geminiCwd = o.geminiCwd || (() => os.homedir());
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.cache = new Map();   // key -> {at, val, pending}
    this.gmWhy = null;        // why the last look at Gemini came to "not known" (geminiWhy below)
    this.live = new Set();    // app-servers started to ask, until they are gone (stop below)
  }
  // The board is exiting (/api/shutdown, restart: process.exit right
  // after): the reap grace would never fire, so every app-server still
  // up is killed now, synchronously, and its grace timer let go
  // (review 2026-12-21: one was left running after a restart).
  stop() {
    for (const p of this.live) {
      try { clearTimeout(p._reap); } catch (e) {}
      try { if (p.exitCode === null) killTree(p, this.spawn, process.platform, true); } catch (e) {}
    }
    this.live.clear();
  }
  // the answer kept for key (or null), asking again in the background when it is old or missing
  // o.ttl(val) -> how long this answer is kept (default TTL_MS); o.slow: asking takes seconds - a look does not wait
  // for it to be asked AGAIN (settle below), only for the first answer
  _get(key, ask, o) {
    let c = this.cache.get(key);
    if (!c) { c = { at: null, val: null, pending: null, again: false }; this.cache.set(key, c); }   // at null: never asked
    const ttl = o && o.ttl ? o.ttl(c.val) : TTL_MS;
    if (!c.pending && (c.at === null || this.now() - c.at > ttl)) {
      c.again = !!(o && o.slow) && c.at !== null;
      c.pending = Promise.resolve().then(ask).catch(() => null).then((val) => { c.val = val; c.at = this.now(); c.pending = null; c.again = false; return val; });
    }
    return c;
  }
  // a Claude account: dir '' for the default account -> {loggedIn, email, plan} | null (not asked yet / no answer)
  claude(dir) {
    return this._get('claude:' + (dir || ''), () => this.claudeStatus(dir || '').then((st) => st ? { loggedIn: !!st.loggedIn, email: st.loggedIn ? String(st.email || '') : '', plan: st.loggedIn ? planWord(st.subscriptionType, st.planTier) : '' } : null)).val;
  }
  codex() {
    const bin = this.codexBin();
    if (!bin) return null;
    return this._get('codex', () => this._codexAccount(bin)).val;
  }
  // -> {loggedIn, kind: '', email: '', plan: ''} | null (not installed, not asked yet, or not known)
  // Asking starts the whole CLI, so how often depends on who wants to know (review 2026-12-26: a Gemini that was
  // merely installed got started every few minutes by the quota poll, in the queue or not):
  //   gemini({soon: true})  the account settings are being looked at: "signed out" and "not known" are asked again
  //                         after the short time, so a sign-in made elsewhere shows
  //   gemini()              nobody is looking: whatever the answer, asked again after half an hour
  //   geminiKept()          what was last heard, never asking
  gemini(o) {
    const bin = this.geminiBin();
    if (!bin) return null;
    return this._geminiCell(bin, o).val;
  }
  geminiKept() { const c = this.geminiBin() ? this.cache.get('gemini') : null; return c ? c.val : null; }
  // Why the last look ended "not known" -> {why, text} | null (it ended known, or is still being asked).
  // why: 'error' (Gemini answered with an error the board has no reading for: text is Gemini's own words),
  // 'left' (its program ended with no answer), 'start' (it did not start), 'timeout' (no answer in time).
  // For the page to say what happened, not "it never answered" for all four (review 2026-12-26).
  geminiWhy() { return this.gmWhy; }
  _geminiCell(bin, o) { return this._get('gemini', () => this._geminiSignedIn(bin, o && o.askMs), { slow: true, ttl: (v) => (v && v.loggedIn ? GEMINI_TTL_MS : o && o.soon ? TTL_MS : GEMINI_TTL_MS) }); }
  // the answer being asked for right now, waited for at most ms (then: what is kept, null when nothing is) - for
  // the moment after a sign-in from the board, when what comes next depends on whether a conversation really opens.
  // Asked now (forget() came first), it is given nearly all of ms to answer, not the usual time: "no answer" here
  // means the sign-in is not taken for done, and a Gemini slow to open its first conversation would never get in.
  geminiAnswer(ms) {
    const bin = this.geminiBin();
    if (!bin) return Promise.resolve(null);
    const c = this._geminiCell(bin, { soon: true, askMs: Math.max(GEMINI_ASK_MS, (Number(ms) || 0) - 3000) });
    if (!c.pending) return Promise.resolve(c.val);
    let t = null;
    return Promise.race([c.pending.then((val) => ({ val })), new Promise((r) => { t = setTimeout(() => r(null), ms); })]).then((x) => { clearTimeout(t); return x ? x.val : c.val; });
  }
  // wait (at most ms) for the answers being asked for now, so a first look shows them
  settle(ms) {
    const pend = [...this.cache.values()].filter((c) => !c.again).map((c) => c.pending).filter(Boolean);
    if (!pend.length) return Promise.resolve();
    return Promise.race([Promise.all(pend), new Promise((r) => setTimeout(r, ms))]);
  }
  forget(key) { if (key) this.cache.delete(key); else this.cache.clear(); }
  forgetClaude(dir) { this.forget('claude:' + (dir || '')); }
  _geminiSignedIn(bin, askMs) {
    return new Promise((resolve) => {
      const plan = this.spawnPlan(bin, ['--acp', '--skip-trust']);
      let p, rest = '', text = '', done = false, t = null;
      this.gmWhy = null;
      const said = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      // ended at once, not after a grace: signed out it may be waiting for a code nobody will type
      const end = (val, why, words) => {
        if (done) return; done = true; clearTimeout(t);
        this.gmWhy = val ? null : { why: why || 'timeout', text: said(words) };
        try { p.stdin.end(); } catch (e) {}
        try { if (p && p.exitCode === null) killTree(p, this.spawn); } catch (e) {}
        resolve(val);
      };
      const cwd = this.geminiCwd();
      // (a group of its own where that is how a program is ended with what it started: session/new starts its MCP servers)
      const group = grouped(this.spawn);
      try { p = this.spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd, env: Object.assign({}, this.geminiEnv(), { NO_BROWSER: 'true' }) }, group ? { detached: true } : {}, plan.opts)); } catch (e) { this.gmWhy = { why: 'start', text: said(e && e.message) }; return resolve(null); }
      if (group) p._boardGroup = true;
      this.live.add(p);
      if (p.once) p.once('exit', () => this.live.delete(p));
      t = setTimeout(() => end(null, 'timeout'), askMs > 0 ? askMs : GEMINI_ASK_MS);
      if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
      const send = (o) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch (e) {} };
      const is = (loggedIn) => ({ loggedIn, kind: '', email: '', plan: '' });
      p.on('error', (e) => end(null, 'start', e && e.message));
      p.on('exit', () => end(null, 'left'));
      if (p.stderr) p.stderr.on('data', () => {});
      p.stdout.on('data', (d) => {
        if (done) return;
        rest += d;
        let i;
        while ((i = rest.indexOf('\n')) >= 0) {
          const line = plain(rest.slice(0, i)).trim(); rest = rest.slice(i + 1);
          let m = null;
          if (line[0] === '{') { try { m = JSON.parse(line); } catch (e) {} }
          if (!m || typeof m !== 'object') { text = (text + line + '\n').slice(-3000); continue; }
          if (m.id === 1) {
            if (m.error || !m.result) return end(null, 'error', m.error && m.error.message);
            send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: GeminiCli.sessionParams({ cwd }) });
          } else if (m.id === 2) {
            if (m.result) return end(is(true));
            if (m.error && GeminiCli.signedOutError(m.error.message)) return end(is(false));
            // Google is signed in, yet no conversation opens until a Google Cloud project is given (a company / Code
            // Assist account): not usable, and why is kept for the page (needs 'project': the field for it)
            const w = m.error ? whyNot(m.error.message) : null;
            return end(w && w.kind === 'project' ? Object.assign(is(false), { needs: 'project', why: w.text }) : null, 'error', m.error && m.error.message);
          }
        }
        if (GeminiCli.asksSignIn(text + plain(rest))) end(is(false));   // (the prompt for the code has no line end)
      });
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: GeminiCli.initializeParams() });
    });
  }
  _codexAccount(bin) {
    return new Promise((resolve) => {
      const plan = this.spawnPlan(bin, ['app-server']);
      let p, buf = '', done = false;
      // Every ending reaps (review 2026-12-21): closing the input ends the
      // server by itself, measured -- but only the timeout path used to
      // check, so an answered server that stayed up was left running in
      // the board for good. Killed only if still there after a grace.
      // The reap timer is ref'd on purpose (review 2026-12-21): unref'd,
      // a board closed inside the grace exited before it fired and the
      // server was orphaned. Ref'd it holds the board's exit at most the
      // grace (3 s), and a server that leaves on its own clears it below.
      const end = (val) => {
        if (done) return; done = true; clearTimeout(t);
        try { p.stdin.end(); } catch (e) {}
        if (p && p.exitCode === null) {
          const reap = p._reap = setTimeout(() => { try { if (p.exitCode === null) killTree(p, this.spawn); } catch (e) {} }, REAP_MS);
          if (p.once) p.once('exit', () => clearTimeout(reap));
        }
        resolve(val);
      };
      try { p = this.spawn(plan.file, plan.args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }, plan.opts)); } catch (e) { return resolve(null); }
      this.live.add(p);
      if (p.once) p.once('exit', () => this.live.delete(p));
      // no answer in time: given up, and end() above reaps it the same way
      const t = setTimeout(() => end(null), ASK_MS);
      if (p.stdin && p.stdin.on) p.stdin.on('error', () => {});
      const send = (o) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch (e) {} };
      p.on('error', () => end(null));
      p.on('exit', () => end(null));
      if (p.stderr) p.stderr.on('data', () => {});
      p.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch (e) { continue; }
          if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/read', params: { refreshToken: false } }); }
          else if (m.id === 2) {
            const a = m.result && m.result.account;
            if (m.error || !m.result) return end(null);
            // Set up with a model provider of its own, which asks for no OpenAI sign-in: there is none to miss, so it is
            // usable as it is. Said as signed in - "not known" left only 登入並加入 to add it by, a ChatGPT sign-in
            // such a Codex has no use for (review 2026-12-26).
            if (!a && m.result.requiresOpenaiAuth === false) return end({ loggedIn: true, kind: '自訂供應商（不用登入）', email: '', plan: '' });
            // only what is shown: whether, how, who and the plan - nothing else from the answer is kept
            return end(a ? { loggedIn: true, kind: a.type === 'apiKey' ? 'API key' : a.type === 'chatgpt' ? 'ChatGPT' : String(a.type || ''), email: String(a.email || ''), plan: planWord(a.planType, '') } : { loggedIn: false, kind: '', email: '', plan: '' });
          }
        }
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'session-board', version: '0' } } });
    });
  }
}

module.exports = { WhoAmI, TTL_MS, REAP_MS, GEMINI_ASK_MS, GEMINI_TTL_MS };
