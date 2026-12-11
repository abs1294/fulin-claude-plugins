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
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The key cc-statusline stamps on a usage record to say which account ran it (2026-12-10): the first 12
// characters of the md5 (base64) of the account's config dir. Both sides hash path.resolve() of the dir -
// cc-statusline resolves the CLAUDE_CONFIG_DIR string it was given (the very profileDir() below, when the
// board started the conversation), the board resolves the dir it built with path.join - so a trailing slash
// or forward slashes on Windows land on the same key. The case of the path is NOT folded: cc-statusline
// hashes the resolved string as it stands, and folding here alone would break every key with a capital in
// it; a hand-typed CLAUDE_CONFIG_DIR in another case is a different key, and its usage shows as unknown.
const acctKeyOf = (dir) => crypto.createHash('md5').update(path.resolve(String(dir || ''))).digest('base64').slice(0, 12);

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
  // a sign-in seems to be there: the credentials file exists (its content is never read), or cc-statusline
  // has answered for this profile. On macOS the credentials live in the Keychain, so the figures are the tell.
  signedIn(id) {
    if (id === DEFAULT_ID) return true;
    try { if (fs.existsSync(path.join(this.profileDir(id), '.credentials.json'))) return true; } catch (e) {}
    const q = this.quotaOf(this.queue().find((a) => a.id === id) || { id });
    return !!(q && (q.seenAt || q.from === 'none'));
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
        // how this account's usage records are stamped (acctKeyOf above); the default account's is the
        // ~/.claude it always ran from, so a record stamped as the default is told apart from a second
        // account's - only records with no stamp at all are unknown (2026-12-10)
        acctKey: acctKeyOf(this.profileDir(a.id)),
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
    return process.platform === 'win32'
      ? '$env:CLAUDE_CONFIG_DIR="' + dir + '"; claude /login'
      : 'CLAUDE_CONFIG_DIR="' + dir + '" claude /login';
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
      from: { id: cur.id, name: cur.name, pct: full.pct, label: full.label, resetsAt: full.resetsAt },
      to: { id: to.id, name: to.name, plan: to.plan, fullest: this._fullest(tq) },
      threshold: this.state.threshold,
    };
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
    return { ok: true, current: a.id, from };
  }
  add(name, plan) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return { ok: false, error: '要給帳號一個名稱' };
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!idOk(id) || id === DEFAULT_ID) id = 'account-' + (this.state.accounts.length + 2);
    while (this.queue().some((a) => a.id === id)) id = id.slice(0, 36) + '-' + Math.floor(Math.random() * 900 + 100);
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

module.exports = { Accounts, DEFAULT_ID, SHARED_DIRS, SHARED_FILES, idOk, acctKeyOf };
