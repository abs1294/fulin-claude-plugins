'use strict';
// The account queue (asked 2026-12-10): several paid plans, one used until its quota is gone, then relay to the
// next. Each account is a CLAUDE_CONFIG_DIR profile (Anthropic's own way to run several accounts); the default
// account is the ~/.claude that was always there, run with no env at all, so nothing changes until a second
// account is added. The board never touches credentials: a profile is signed in by you, in a terminal, and the
// board only checks that a sign-in seems to be there (a credentials file exists - never read - or cc-statusline
// has figures for that profile).
//
// Shared with the default profile, by link, so a conversation can be resumed under another account and the
// setup is the same everywhere: projects/ (the transcripts), sessions/ (the live registry), settings.json,
// CLAUDE.md, skills/, agents/, commands/, plugins/. NOT shared: .credentials.json and .claude.json (the
// sign-in itself, and what Claude Code keeps per account). A link that cannot be made (Windows file links
// need a privilege) falls back to a copy for files, and is reported, so the page can say the copy will not
// follow later changes.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SHARED_DIRS = ['projects', 'sessions', 'skills', 'agents', 'commands', 'plugins'];
const SHARED_FILES = ['settings.json', 'CLAUDE.md'];
const DEFAULT_ID = 'default';
const idOk = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

class Accounts {
  // o: {homeDir, dataDir, quotaOf(account) -> readQuota() shape, now}
  constructor(file, o = {}) {
    this.file = file;
    this.homeDir = o.homeDir || os.homedir();
    this.dataDir = o.dataDir || path.dirname(file);
    this.quotaOf = o.quotaOf || (() => ({ fiveHour: null, sevenDay: null, seenAt: 0, from: '' }));
    this.now = o.now || (() => Date.now());
    this.onSwitch = o.onSwitch || (() => {});   // told the account now in use (server.js: the board's own env)
    this.state = this._load();
  }
  _load() {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {}
    const list = j && Array.isArray(j.accounts) ? j.accounts.filter((a) => a && idOk(a.id) && a.id !== DEFAULT_ID) : [];
    return {
      accounts: list.map((a) => ({ id: a.id, name: String(a.name || a.id).slice(0, 40), plan: String(a.plan || '').slice(0, 20) })),
      current: j && (j.current === DEFAULT_ID || list.some((a) => a.id === j.current)) ? j.current : DEFAULT_ID,
      threshold: j && Number.isInteger(j.threshold) && j.threshold >= 50 && j.threshold <= 100 ? j.threshold : 98,
      snoozed: j && j.snoozed && typeof j.snoozed === 'object' ? j.snoozed : {},   // accountId -> resetsAt of the window snoozed
      switches: j && Array.isArray(j.switches) ? j.switches.slice(-100) : [],
      relayLog: j && Array.isArray(j.relayLog) ? j.relayLog.slice(-20) : [],
      // a list; kept as one text in a build tried before it (review 2026-12-10): that one taken as a list of it
      relayNoticed: j && Array.isArray(j.relayNoticed) ? j.relayNoticed.filter((x) => typeof x === 'string').slice(-50)
        : j && typeof j.relayNoticed === 'string' && j.relayNoticed ? [j.relayNoticed] : [],
      relayOpen: j && typeof j.relayOpen === 'string' ? j.relayOpen : '',
    };
  }
  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {}
  }
  defaultDir() { return path.join(this.homeDir, '.claude'); }
  profileDir(id) { return id === DEFAULT_ID ? this.defaultDir() : path.join(this.dataDir, 'accounts', id); }
  // the queue, default first, then the added ones in the order they were put
  queue() {
    return [{ id: DEFAULT_ID, name: '預設帳號', plan: '' }].concat(this.state.accounts);
  }
  current() { return this.queue().find((a) => a.id === this.state.current) || this.queue()[0]; }
  // what a conversation process is started with: no env for the default account (exactly as before), the
  // profile for any other
  envFor(id) {
    const a = this.queue().find((x) => x.id === (id || this.state.current));
    if (!a || a.id === DEFAULT_ID) return { id: DEFAULT_ID, configDir: '' };
    return { id: a.id, configDir: this.profileDir(a.id) };
  }
  // a sign-in seems to be there: the credentials file exists (its content is never read), or the profile's
  // .claude.json names the account signed in (written by /login on every system - on macOS the credentials
  // themselves are in the Keychain, so a profile just signed in has no credentials file and no figures yet:
  // review 2026-12-10; a profile does not use the default account's Keychain entry - macOS CI, Claude Code 2.1.337: with
  // a credential stored for the default account, CLAUDE_CONFIG_DIR=<other dir> reports loggedIn false / no_credential;
  // two added profiles against each other not tried there), or
  // cc-statusline has answered for this profile.
  signedIn(id) {
    if (id === DEFAULT_ID) return true;
    try { if (fs.existsSync(path.join(this.profileDir(id), '.credentials.json'))) return true; } catch (e) {}
    if (this._accountNamed(path.join(this.profileDir(id), '.claude.json'))) return true;
    const q = this.quotaOf(this.queue().find((a) => a.id === id) || { id });
    return !!(q && (q.seenAt || q.from === 'none'));
  }
  // the profile's .claude.json names an account - read again only when the file changed (it can be megabytes, and this is
  // asked at every look at the quota)
  _accountNamed(file) {
    let st; try { st = fs.statSync(file); } catch (e) { return false; }
    const tag = st.size + ':' + st.mtimeMs, seen = (this._named || (this._named = new Map())).get(file);
    if (seen && seen.tag === tag) return seen.yes;
    let yes = false;
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); yes = !!(j && j.oauthAccount && j.oauthAccount.accountUuid); } catch (e) {}
    this._named.set(file, { tag, yes });
    return yes;
  }
  // a window used up: at 100, or over and not yet reset (readQuota only returns running windows)
  _usedUp(q) {
    return [q && q.fiveHour, q && q.sevenDay].some((w) => w && w.pct >= 100);
  }
  _fullest(q) {
    const ws = [['5 小時', q && q.fiveHour], ['7 天', q && q.sevenDay]].filter(([, w]) => w);
    if (!ws.length) return null;
    const [label, w] = ws.sort((a, b) => b[1].pct - a[1].pct)[0];
    return { label, pct: w.pct, resetsAt: w.resetsAt };
  }
  view() {
    return this.queue().map((a) => {
      const q = this.quotaOf(a);
      return Object.assign({}, a, {
        current: a.id === this.state.current,
        signedIn: this.signedIn(a.id),
        quota: { fiveHour: q.fiveHour || null, sevenDay: q.sevenDay || null, seenAt: q.seenAt || 0, from: q.from || '' },
        usedUp: this._usedUp(q),
        loginCmd: a.id === DEFAULT_ID ? '' : this.loginCmd(a.id),
      });
    });
  }
  // the command you run yourself to sign a profile in (the board never handles the sign-in)
  loginCmd(id) {
    const dir = this.profileDir(id);
    // the folder in single quotes, by each shell's rule for a quote inside: a $ or $( ) in it (the home folder's name) is
    // the folder's own, never run (review 2026-12-10)
    return process.platform === 'win32'
      // (what that window had before is put back after - also when the sign-in is stopped part-way (finally): the profile not
      // left on for the next claude, and one of your own not lost - review 2026-12-10)
      ? "$p = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '" + dir.replace(/'/g, "''") + "'; claude /login } finally { $env:CLAUDE_CONFIG_DIR = $p }"
      : "CLAUDE_CONFIG_DIR='" + dir.replace(/'/g, "'\\''") + "' claude /login";
  }
  // the next account that could take over: after the current one in the queue, signed in, not used up.
  // No wrap-around: the queue is used in order, and going back is a choice made by hand in the popover.
  nextUsable() {
    const q = this.queue(), at = q.findIndex((a) => a.id === this.state.current);
    for (const a of q.slice(at + 1)) {
      if (!this.signedIn(a.id)) continue;
      if (this._usedUp(this.quotaOf(a))) continue;
      return a;
    }
    return null;
  }
  // Should the relay reminder show? Only when there is somewhere to relay to (asked 2026-12-10: with no other
  // account the reminder should not even appear), the current account is at the threshold, and this window
  // was not snoozed. -> null, or {from, to, window, threshold}
  relayDue() {
    const cur = this.current(), q = this.quotaOf(cur), full = this._fullest(q);
    if (!full || full.pct < this.state.threshold) return null;
    if (this.state.snoozed[cur.id] === full.resetsAt) return null;
    const to = this.nextUsable();
    if (!to) return null;
    const tq = this.quotaOf(to);
    return {
      // which relay this is - from this account, in this window, to that one: the one thing the page's question, its
      // answer and the bell's notice are about, so none of them is taken for another (review 2026-12-10)
      id: cur.id + ':' + full.resetsAt + '>' + to.id,
      from: { id: cur.id, name: cur.name, pct: full.pct, label: full.label, resetsAt: full.resetsAt },
      to: { id: to.id, name: to.name, plan: to.plan, fullest: this._fullest(tq) },
      threshold: this.state.threshold,
    };
  }
  // The bell's relay notice: each relay (relayDue().id - this account, this window, that next one) is put in the bell
  // once. Closed by hand, gone and back (switched away and back in the same window), the board started again: not
  // opened again for it. Kept with the queue, a list and not one slot, so nothing passing by puts it back to none
  // (review 2026-12-10). id: the relay due now, '' for none -> {close: the notice open is of another relay, open: put
  // this one in the bell}
  relayNotice(id) {
    const v = typeof id === 'string' ? id : '';
    const r = { close: !!this.state.relayOpen && this.state.relayOpen !== v, open: !!v && !this.state.relayNoticed.includes(v) };
    if (!r.close && !r.open) return r;
    if (r.close) this.state.relayOpen = '';
    if (r.open) { this.state.relayNoticed = this.state.relayNoticed.concat(v).slice(-50); this.state.relayOpen = v; }
    this._save();
    return r;
  }
  snooze() {
    const cur = this.current(), full = this._fullest(this.quotaOf(cur));
    if (full) { this.state.snoozed[cur.id] = full.resetsAt; this._save(); }
    return { ok: true };
  }
  setThreshold(n) {
    if (!Number.isInteger(n) || n < 50 || n > 100) return { ok: false, error: '門檻要是 50 到 100 的整數（%）' };
    this.state.threshold = n; this._save();
    return { ok: true, threshold: n };
  }
  // switch the whole board to another account (lazy: conversations follow on their next message, lib/chat.js)
  switchTo(id, why) {
    const a = this.queue().find((x) => x.id === id);
    if (!a) return { ok: false, error: '沒有這個帳號' };
    if (a.id === this.state.current) return { ok: true, current: a.id, already: true };
    if (!this.signedIn(a.id)) return { ok: false, error: '「' + a.name + '」還沒登入：先在終端機跑登入指令' };
    const from = this.state.current;
    this.state.current = a.id;
    this.state.switches.push({ from, to: a.id, at: this.now(), why: String(why || 'manual').slice(0, 20) });
    this.state.switches = this.state.switches.slice(-100);
    this._save();
    try { this.onSwitch(this.envFor()); } catch (e) {}
    return { ok: true, current: a.id, from };
  }
  add(name, plan) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return { ok: false, error: '要給帳號一個名稱' };
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!idOk(id) || id === DEFAULT_ID) id = 'account-' + (this.state.accounts.length + 2);
    // never a folder already on disk: a profile removed from the queue keeps its sign-in there, and a new account
    // given it would be signed in as the old one (review 2026-12-10)
    while (this.queue().some((a) => a.id === id) || fs.existsSync(this.profileDir(id))) id = id.slice(0, 36) + '-' + Math.floor(Math.random() * 900 + 100);
    const a = { id, name, plan: String(plan || '').trim().slice(0, 20) };
    const made = this._makeProfile(id);
    this.state.accounts.push(a);
    this._save();
    return { ok: true, account: a, loginCmd: this.loginCmd(id), shared: made };
  }
  remove(id) {
    if (id === DEFAULT_ID) return { ok: false, error: '預設帳號不能移除' };
    if (id === this.state.current) return { ok: false, error: '目前正在用這個帳號，先切到別的再移除' };
    const n = this.state.accounts.length;
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    if (this.state.accounts.length === n) return { ok: false, error: '沒有這個帳號' };
    this._save();   // the profile folder is left on disk: removing from the queue is not deleting a sign-in
    return { ok: true };
  }
  reorder(ids) {
    if (!Array.isArray(ids)) return { ok: false, error: '要給帳號順序' };
    const by = new Map(this.state.accounts.map((a) => [a.id, a]));
    const next = ids.filter((id) => by.has(id)).map((id) => by.get(id));
    for (const a of this.state.accounts) if (!next.includes(a)) next.push(a);
    this.state.accounts = next;
    this._save();
    return { ok: true };
  }
  // the profile folder, with the shared parts linked in. -> [{name, how: 'link'|'copy'|'kept'|'missing'}]
  _makeProfile(id) {
    const dir = this.profileDir(id), from = this.defaultDir(), out = [];
    fs.mkdirSync(dir, { recursive: true });
    const link = (name, isDir) => {
      const src = path.join(from, name), dst = path.join(dir, name);
      let st = null;
      try { st = fs.lstatSync(dst); } catch (e) {}
      if (st) { out.push({ name, how: 'kept' }); return; }   // something of its own there: never overwritten
      // a shared folder the default account has not made yet is made now (empty), so what is put in it later is shared too
      if (isDir && !fs.existsSync(src)) { try { fs.mkdirSync(src, { recursive: true }); } catch (e) {} }
      if (!fs.existsSync(src)) { out.push({ name, how: 'missing' }); return; }
      try {
        fs.symlinkSync(src, dst, isDir && process.platform === 'win32' ? 'junction' : undefined);
        out.push({ name, how: 'link' });
      } catch (e) {
        if (!isDir) {
          try { fs.copyFileSync(src, dst); out.push({ name, how: 'copy' }); return; } catch (x) {}
        }
        out.push({ name, how: 'missing' });
      }
    };
    for (const d of SHARED_DIRS) link(d, true);
    for (const f of SHARED_FILES) link(f, false);
    return out;
  }
  noteRelay(entry) {
    this.state.relayLog.push(Object.assign({ at: this.now() }, entry));
    this.state.relayLog = this.state.relayLog.slice(-20);
    this._save();
  }
}

module.exports = { Accounts, DEFAULT_ID, SHARED_DIRS, SHARED_FILES, idOk };
