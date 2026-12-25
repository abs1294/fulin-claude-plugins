'use strict';
// Who is signed in, for each place the relay queue can go (asked 2026-12-13: "I don't know which account
// is signed in now - show the email"). Asked of each CLI itself, never read from a credentials file:
//   Claude: `claude auth status --json` in the account's folder (the default account: the env the board
//           started with) -> email, subscriptionType/planTier.
//   Codex:  `codex app-server`, JSON-RPC account/read (measured 2026-12-14, codex-cli 0.153.4: answers
//           {account: {type: 'chatgpt', email, planType}} in ~0.2 s, and the server ends by itself when its
//           input is closed - so nothing is left running, also on Windows where codex is a .cmd under cmd.exe).
//           `codex login status` only says "Logged in using ChatGPT", not who.
// Kept a few minutes per place, so a look at the settings does not start a CLI each time; asked again in the
// background when older than that, and at once after a sign-in from the board (forget()).
const { spawn: realSpawn } = require('child_process');
const { planWord } = require('./acctlogin');
const { killTree } = require('./codexlogin');
const { noted } = require('./endtree');

const TTL_MS = 5 * 60 * 1000;
const ASK_MS = 15000;
const REAP_MS = 3000;   // grace for an answered app-server to leave on its own before it is killed

class WhoAmI {
  // o: {claudeStatus(dir) -> Promise<status|null> (lib/acctlogin.js status: '' = the default account),
  //     codexBin() -> path|null, spawnPlan(bin, args) (lib/codex.js), spawn, now}
  constructor(o) {
    this.claudeStatus = o.claudeStatus;
    this.codexBin = o.codexBin || (() => null);
    this.spawnPlan = o.spawnPlan || ((bin, args) => ({ file: bin, args, opts: {} }));
    this.spawn = noted(o.spawn || realSpawn);
    this.now = o.now || (() => Date.now());
    this.cache = new Map();   // key -> {at, val, pending}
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
  _get(key, ask) {
    let c = this.cache.get(key);
    if (!c) { c = { at: null, val: null, pending: null }; this.cache.set(key, c); }   // at null: never asked
    if (!c.pending && (c.at === null || this.now() - c.at > TTL_MS)) {
      c.pending = Promise.resolve().then(ask).catch(() => null).then((val) => { c.val = val; c.at = this.now(); c.pending = null; return val; });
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
  // wait (at most ms) for the answers being asked for now, so a first look shows them
  settle(ms) {
    const pend = [...this.cache.values()].map((c) => c.pending).filter(Boolean);
    if (!pend.length) return Promise.resolve();
    return Promise.race([Promise.all(pend), new Promise((r) => setTimeout(r, ms))]);
  }
  forget(key) { if (key) this.cache.delete(key); else this.cache.clear(); }
  forgetClaude(dir) { this.forget('claude:' + (dir || '')); }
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
            if (!a && m.result.requiresOpenaiAuth === false) return end(null);   // set up with a provider of its own: no sign-in to miss
            // only what is shown: whether, how, who and the plan - nothing else from the answer is kept
            return end(a ? { loggedIn: true, kind: a.type === 'apiKey' ? 'API key' : a.type === 'chatgpt' ? 'ChatGPT' : String(a.type || ''), email: String(a.email || ''), plan: planWord(a.planType, '') } : { loggedIn: false, kind: '', email: '', plan: '' });
          }
        }
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'session-board', version: '0' } } });
    });
  }
}

module.exports = { WhoAmI, TTL_MS, REAP_MS };
