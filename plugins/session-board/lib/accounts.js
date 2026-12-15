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
// CLAUDE.md, skills/, agents/, commands/, plugins/, output-styles/ (2026-12-15: left out before, so a
// profile whose settings named a style had no style file to load). NOT shared: .credentials.json and
// .claude.json (the sign-in itself, and what Claude Code keeps per account) - except the user-level
// mcpServers section of .claude.json, synced into each profile below, because MCP servers are setup, not
// sign-in, and a profile without them silently loses tools (2026-12-15, measured on the user's machine).
// A link that cannot be made (Windows file links need a privilege) falls back to a copy for files; a copy
// is not a snapshot any more: syncShared() runs when the board starts, before a switch and at a health check, and the newer
// copy wins either way (2026-12-15).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RQ = require('./relayqueue');   // the unified relay queue model (2026-12-11): Claude + Codex + Copilot in one user-assembled queue

// The key cc-statusline stamps on a usage record to say which account ran it (2026-12-10): the first 12
// characters of the md5 (base64) of the account's config dir. Both sides hash path.resolve() of the dir -
// cc-statusline resolves the CLAUDE_CONFIG_DIR string it was given (the very profileDir() below, when the
// board started the conversation), the board resolves the dir it built with path.join - so a trailing slash
// or forward slashes on Windows land on the same key. The case of the path is NOT folded: cc-statusline
// hashes the resolved string as it stands, and folding here alone would break every key with a capital in
// it; a hand-typed CLAUDE_CONFIG_DIR in another case is a different key, and its usage shows as unknown.
const acctKeyOf = (dir) => crypto.createHash('md5').update(path.resolve(String(dir || ''))).digest('base64').slice(0, 12);

const SHARED_DIRS = ['projects', 'sessions', 'skills', 'agents', 'commands', 'plugins', 'output-styles'];
const SHARED_FILES = ['settings.json', 'CLAUDE.md'];
const DEFAULT_ID = 'default';
const idOk = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

class Accounts {
  // o: {homeDir, dataDir, quotaOf(account) -> readQuota() shape, now, codexInstalled() -> bool, copilotInstalled() -> bool}
  constructor(file, o = {}) {
    this.file = file;
    this.homeDir = o.homeDir || os.homedir();
    this.dataDir = o.dataDir || path.dirname(file);
    this.quotaOf = o.quotaOf || (() => ({ fiveHour: null, sevenDay: null, seenAt: 0, from: '' }));
    this.now = o.now || (() => Date.now());
    // Whether the Codex CLI is installed (lib/codex.js findCodex, cached by the server): a Codex queue item
    // is usable only then. No detector handed in = not installed, never guessed usable (2026-12-11).
    this.codexInstalled = o.codexInstalled || (() => false);
    // The same for Copilot (2026-12-11, stage 3): installed = usable, quota unknown (no figures
    // are gathered for it; the free plan's AI Credits total is not even published).
    this.copilotInstalled = o.copilotInstalled || (() => false);
    this.onSwitch = o.onSwitch || (() => {});
    // The platform whose link rules apply, injectable so the Windows copy path and the macOS
    // symlink path are both testable on either (2026-12-15). Sign-in is never touched on either:
    // Windows keeps it in the profile's .credentials.json, macOS in the Keychain.
    this.platform = o.platform || process.platform;   // told the Claude account now in use (server.js: the board's own env; review 2026-12-10)
    this.state = this._load();
    // The board starting is one of the two sync moments (2026-12-15): copies made where a link could
    // not be (Windows) catch up with whichever side changed since, and profiles made before
    // output-styles joined SHARED_DIRS get it linked in. Never fatal: a sync that fails leaves the
    // files as they were and is reported in sharedSync, not thrown into the board's start.
    this.sharedSync = this.syncShared();
  }
  _load() {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {}
    const list = j && Array.isArray(j.accounts) ? j.accounts.filter((a) => a && idOk(a.id) && a.id !== DEFAULT_ID) : [];
    const accounts = list.map((a) => ({ id: a.id, name: String(a.name || a.id).slice(0, 40), plan: String(a.plan || '').slice(0, 20) }));
    const registry = [{ id: DEFAULT_ID, name: '預設帳號', plan: '' }].concat(accounts);
    const current = j && (j.current === DEFAULT_ID || list.some((a) => a.id === j.current)) ? j.current : DEFAULT_ID;
    // The unified queue (2026-12-11): a file from before it existed migrates - the Claude account queue
    // becomes the queue, same order, same current (lib/relayqueue.js migrateQueue). A stored queue is
    // cleaned against the registry (an account removed elsewhere leaves the queue too); an empty result is
    // a corrupt file, not a choice - setQueue never lets the current item go - so it migrates as well.
    let queue = j && Array.isArray(j.queue) ? RQ.normalizeQueue(j.queue, registry) : [];
    if (!queue.length) queue = RQ.migrateQueue(registry);
    let currentItem = j && queue.some((x) => x.id === j.currentItem) ? j.currentItem
      : (queue.find((x) => x.id === RQ.itemId('claude', current)) || queue[0]).id;
    return {
      accounts,
      queue,
      currentItem,
      // the Claude account a Claude conversation runs under: the current item's, when that is a Claude
      // item; while the queue sits on Codex it stays the last Claude account, so an old Claude conversation
      // sent again by hand still runs somewhere known instead of nowhere
      current: (queue.find((x) => x.id === currentItem) || {}).provider === 'claude'
        ? queue.find((x) => x.id === currentItem).accountId : current,
      threshold: j && Number.isInteger(j.threshold) && j.threshold >= 50 && j.threshold <= 100 ? j.threshold : 98,
      snoozed: j && j.snoozed && typeof j.snoozed === 'object' ? j.snoozed : {},   // accountId -> resetsAt of the window snoozed
      switches: j && Array.isArray(j.switches) ? j.switches.slice(-100) : [],
      relayLog: j && Array.isArray(j.relayLog) ? j.relayLog.slice(-20) : [],
      // the current item reported its quota used up (a Copilot/Codex error event, 2026-12-11):
      // {itemId, at, why} - the relay reminder's trigger where no quota figures exist to poll
      exhausted: j && j.exhausted && typeof j.exhausted.itemId === 'string' ? j.exhausted : null,
      snoozedExhausted: j && typeof j.snoozedExhausted === 'string' ? j.snoozedExhausted : '',
      // the bell's relay notice, once per relay (review 2026-12-10, relayNotice below): a list, kept as one
      // text in a build tried before it - that one taken as a list of it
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
  // ── the unified relay queue (2026-12-11) ──
  // items() is the user's assembled queue; queue() above stays the Claude account registry in its old
  // order, for the war room and per-account quota. currentItem() is where the queue sits now.
  items() { return this.state.queue.map((x) => Object.assign({}, x)); }
  currentItem() { return this.state.queue.find((x) => x.id === this.state.currentItem) || this.state.queue[0] || null; }
  // The provider a new conversation opens with when the user did not pick one: the queue's current item.
  defaultProvider() { const c = this.currentItem(); return c && (c.provider === 'codex' || c.provider === 'copilot') ? c.provider : 'claude'; }
  // Can this item take over right now, and what to say about it? Claude: signed in and not used up (quota
  // unknown is usable, said as unknown - cc-statusline may simply not have answered yet). Codex/Copilot:
  // the CLI is installed (their quota is not gathered, so unknown - said as unknown, never estimated).
  availability(item) {
    if (!item) return { usable: false, status: '不在佇列裡', quotaKnown: false, fullest: null };
    if (item.provider === 'codex' || item.provider === 'copilot') {
      let installed = false; try { installed = !!(item.provider === 'codex' ? this.codexInstalled() : this.copilotInstalled()); } catch (e) {}
      // credentialSwitch/planLabelOnly ride along (lib/relayqueue.js, 2026-12-11): the plan label
      // (Plus / API key / Free / Pro) does not change which sign-in the CLI uses - and with no plan
      // picked there is no label, so planLabelOnly is false, as normalizeItem has it (2026-12-11)
      const planLabelOnly = !!item.accountId;
      return installed
        ? { usable: true, status: '已安裝，額度未知', quotaKnown: false, fullest: null, installed: true, credentialSwitch: false, planLabelOnly }
        : { usable: false, status: '未安裝', quotaKnown: false, fullest: null, installed: false, credentialSwitch: false, planLabelOnly };
    }
    const a = this.queue().find((x) => x.id === item.accountId) || { id: item.accountId };
    const q = this.quotaOf(a), full = this._fullest(q), signedIn = this.signedIn(item.accountId);
    if (!signedIn) return { usable: false, status: '未登入', quotaKnown: !!full, fullest: full, signedIn: false, usedUp: this._usedUp(q) };
    if (this._usedUp(q)) return { usable: false, status: '額度用完', quotaKnown: true, fullest: full, signedIn: true, usedUp: true };
    return { usable: true, status: full ? '額度已用 ' + full.pct + '%' : '已登入，額度未知', quotaKnown: !!full, fullest: full, signedIn: true, usedUp: false };
  }
  // The relay preview: the first enabled, usable item after the current one. No wrap-around - the queue is
  // used in order, and going back is a choice made by hand in the popover (as the account queue always was).
  nextItem() {
    const q = this.state.queue, at = q.findIndex((x) => x.id === this.state.currentItem);
    for (const item of q.slice(at + 1)) if (item.enabled && this.availability(item).usable) return item;
    return null;
  }
  queueView() {
    const next = this.nextItem();
    return this.state.queue.map((item) => Object.assign({}, item, this.availability(item), {
      display: RQ.displayOf(item),
      current: item.id === this.state.currentItem,
      next: !!next && item.id === next.id,
    }));
  }
  // The settings editor's source list: everything that can be added, whether it already is, and its state.
  sourcesView() {
    const inQueue = new Set(this.state.queue.map((x) => x.id));
    return RQ.sources(this.queue()).map((item) => Object.assign({}, item, this.availability(item), {
      display: RQ.displayOf(item), inQueue: inQueue.has(item.id),
    }));
  }
  // The user assembled the queue (settings editor): the whole list at once, validated here so a stale page
  // cannot put in an account that is gone, a duplicate, or take away / disable the item in use (switch
  // first, then edit - the queue always has a current position).
  setQueue(list) {
    if (!Array.isArray(list) || list.length > 20) return { ok: false, error: '佇列要是清單，最多 20 項' };
    const items = [], seen = new Set();
    for (const raw of list) {
      const item = RQ.normalizeItem(raw, this.queue());
      if (!item) return { ok: false, error: '佇列裡有一項看不懂（帳號不在了，或方案標籤不對）' };
      if (seen.has(item.id)) return { ok: false, error: '「' + RQ.displayOf(item) + '」在佇列裡出現兩次' };
      seen.add(item.id); items.push(item);
    }
    const cur = items.find((x) => x.id === this.state.currentItem);
    if (!cur) return { ok: false, error: '目前正在用的那一項不能移出佇列，先切到別的再移' };
    if (!cur.enabled) return { ok: false, error: '目前正在用的那一項不能停用，先切到別的再停用' };
    this.state.queue = items;
    this._save();
    return { ok: true };
  }
  // Move the queue's current position by hand (the quota card's popover) or by a confirmed relay. A disabled
  // item is skipped by design, an unsigned Claude account / uninstalled Codex or Copilot cannot run anything;
  // a used-up Claude account may still be chosen by hand (its window may have reset since the figures).
  switchItem(id, why) {
    const item = this.state.queue.find((x) => x.id === id);
    if (!item) return { ok: false, error: '佇列裡沒有這一項' };
    if (item.id === this.state.currentItem) return { ok: true, current: item.id, currentItem: item.id, provider: item.provider, already: true };
    if (!item.enabled) return { ok: false, error: '「' + RQ.displayOf(item) + '」已停用，先在設定 →「接力佇列」啟用' };
    const av = this.availability(item);
    if (item.provider === 'codex' && !av.usable) return { ok: false, error: '這台電腦還沒裝 Codex CLI，裝好登入後再切' };
    if (item.provider === 'copilot' && !av.usable) return { ok: false, error: '這台電腦還沒裝 Copilot CLI，裝好登入後再切' };
    if (item.provider === 'claude' && !av.signedIn) return { ok: false, error: '「' + item.label + '」還沒登入：先在終端機跑登入指令' };
    // Before the switch lands (2026-12-15): copied settings/CLAUDE.md and the MCP section catch up,
    // so the next message under the new account runs with the same setup. Both ways - a change made
    // under the profile being left reaches the default account too. A failure never blocks the switch.
    this.sharedSync = this.syncShared();
    const from = this.state.currentItem;
    this.state.currentItem = item.id;
    this.state.exhausted = null; this.state.snoozedExhausted = '';   // moved on: the old item's used-up report is spent
    if (item.provider === 'claude') this.state.current = item.accountId;
    this.state.switches.push({ from, to: item.id, at: this.now(), why: String(why || 'manual').slice(0, 20) });
    this.state.switches = this.state.switches.slice(-100);
    this._save();
    try { this.onSwitch(this.envFor()); } catch (e) {}   // the board's own env follows the Claude account (review 2026-12-10)
    return { ok: true, current: item.id, currentItem: item.id, provider: item.provider, from };
  }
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
  // review 2026-12-10; a profile does not use the default account's Keychain entry - macOS CI, Claude Code
  // 2.1.337: with a credential stored for the default account, CLAUDE_CONFIG_DIR=<other dir> reports
  // loggedIn false / no_credential; two added profiles against each other not tried there), or
  // cc-statusline has answered for this profile.
  signedIn(id) {
    if (id === DEFAULT_ID) return true;
    try { if (fs.existsSync(path.join(this.profileDir(id), '.credentials.json'))) return true; } catch (e) {}
    if (this._accountNamed(path.join(this.profileDir(id), '.claude.json'))) return true;
    const q = this.quotaOf(this.queue().find((a) => a.id === id) || { id });
    return !!(q && (q.seenAt || q.from === 'none'));
  }
  // the profile's .claude.json names an account - read again only when the file changed (it can be
  // megabytes, and this is asked at every look at the quota)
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
    // the folder in single quotes, by each shell's rule for a quote inside: a $ or $( ) in it (the home
    // folder's name) is the folder's own, never run (review 2026-12-10)
    return this.platform === 'win32'
      // (what that window had before is put back after - also when the sign-in is stopped part-way
      // (finally): the profile not left on for the next claude, and one of your own not lost)
      ? "$p = $env:CLAUDE_CONFIG_DIR; try { $env:CLAUDE_CONFIG_DIR = '" + dir.replace(/'/g, "''") + "'; claude /login } finally { $env:CLAUDE_CONFIG_DIR = $p }"
      : "CLAUDE_CONFIG_DIR='" + dir.replace(/'/g, "'\\''") + "' claude /login";
  }
  // The next Claude account that could take over, when the relay preview is one (kept for callers that
  // think in accounts; the unified preview is nextItem() above).
  nextUsable() {
    const next = this.nextItem();
    return next && next.provider === 'claude' ? this.queue().find((a) => a.id === next.accountId) || null : null;
  }
  // Should the relay reminder show? Only when there is somewhere to relay to (asked 2026-12-10: with no other
  // account the reminder should not even appear), the current account is at the threshold, and this window
  // was not snoozed. -> null, or {from, to, window, threshold}
  // A turn on the current item ended with the quota used up (Copilot AI Credits, 2026-12-11):
  // remembered, so relayDue can offer the next item. Only the current item's report counts - a
  // conversation still running on an old provider by hand does not move the queue's reminder.
  noteExhausted(provider, why) {
    const cur = this.currentItem();
    if (!cur || cur.provider !== provider) return false;
    // The same exhaustion reported twice (an error event and the result record, 2026-12-11) is one
    // report: keeping the first `at` keeps the relay's id stable, so relayNotice's dedupe holds.
    // Snoozed since, a fresh report asks again below.
    const ex = this.state.exhausted;
    if (ex && ex.itemId === cur.id && this.state.snoozedExhausted !== ex.itemId + ':' + ex.at) return false;
    this.state.exhausted = { itemId: cur.id, at: this.now(), why: String(why || '').slice(0, 300) };
    this.state.snoozedExhausted = '';   // a fresh report asks again, even in the same millisecond
    this._save();
    return true;
  }
  // the relay target as relayDue reports it, whichever trigger asked (2026-12-11: the two triggers
  // built this object twice, word for word). id keeps its 0.61 meaning for a Claude target (the
  // account id); itemId is the queue position either way.
  _relayTo(to) {
    const av = this.availability(to);
    return { id: to.provider === 'claude' ? to.accountId : to.id, itemId: to.id, provider: to.provider, accountId: to.accountId, name: RQ.displayOf(to), label: to.label, status: av.status, quotaKnown: av.quotaKnown, fullest: av.fullest };
  }
  relayDue() {
    const curItem = this.currentItem();
    if (!curItem) return null;
    // Used up, reported by an error event (no figures to poll for Codex/Copilot): the same
    // reminder, only when a next usable item exists, snoozed the same way (2026-12-11).
    const ex = this.state.exhausted;
    if (ex && ex.itemId === curItem.id && this.state.snoozedExhausted !== ex.itemId + ':' + ex.at) {
      const to = this.nextItem();
      if (!to) return null;
      return {
        // which relay this is - from this item, this report, to that one (review 2026-12-10): the page's
        // question, its answer and the bell's notice are about this one, so none is taken for another
        id: curItem.id + ':' + ex.at + '>' + to.id,
        from: { id: curItem.provider === 'claude' ? curItem.accountId : curItem.id, itemId: curItem.id, provider: curItem.provider, name: RQ.displayOf(curItem), display: RQ.displayOf(curItem), pct: null, label: '額度', resetsAt: 0, exhausted: true, why: ex.why || '', at: ex.at },
        to: this._relayTo(to),
        threshold: this.state.threshold,
      };
    }
    // Only a Claude item has quota figures to cross a threshold with; sitting on Codex/Copilot
    // with no used-up report, nothing is known about its quota, so no reminder is invented.
    if (curItem.provider !== 'claude') return null;
    const cur = this.queue().find((a) => a.id === curItem.accountId) || this.current();
    const q = this.quotaOf(cur), full = this._fullest(q);
    if (!full || full.pct < this.state.threshold) return null;
    if (this.state.snoozed[cur.id] === full.resetsAt) return null;
    const to = this.nextItem();
    if (!to) return null;
    return {
      // Claude to Claude keeps the 0.61 shape (account ids); anything else names the queue items
      id: (to.provider === 'claude' ? cur.id : curItem.id) + ':' + full.resetsAt + '>' + (to.provider === 'claude' ? to.accountId : to.id),
      from: { id: cur.id, itemId: curItem.id, provider: 'claude', name: cur.name, display: RQ.displayOf(curItem), pct: full.pct, label: full.label, resetsAt: full.resetsAt },
      to: this._relayTo(to),
      threshold: this.state.threshold,
    };
  }
  // The bell's relay notice: each relay (relayDue().id) is put in the bell once. Closed by hand, gone and
  // back (switched away and back in the same window), the board started again: not opened again for it.
  // Kept with the queue, a list and not one slot, so nothing passing by puts it back to none (review
  // 2026-12-10). id: the relay due now, '' for none -> {close: the notice open is of another relay,
  // open: put this one in the bell}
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
    const ex = this.state.exhausted, curItem = this.currentItem();
    if (ex && curItem && ex.itemId === curItem.id) { this.state.snoozedExhausted = ex.itemId + ':' + ex.at; this._save(); return { ok: true }; }
    const cur = this.current(), full = this._fullest(this.quotaOf(cur));   // the Claude account whose window was snoozed
    if (full) { this.state.snoozed[cur.id] = full.resetsAt; this._save(); }
    return { ok: true };
  }
  setThreshold(n) {
    if (!Number.isInteger(n) || n < 50 || n > 100) return { ok: false, error: '門檻要是 50 到 100 的整數（%）' };
    this.state.threshold = n; this._save();
    return { ok: true, threshold: n };
  }
  // Switch the whole board to another Claude account (lazy: conversations follow on their next message,
  // lib/chat.js). The 0.61 entry point, kept: it moves the unified queue to that account's item, so the two
  // never disagree about where the board sits. An account the user took out of the queue is not switched to
  // behind the editor's back.
  switchTo(id, why) {
    const a = this.queue().find((x) => x.id === id);
    if (!a) return { ok: false, error: '沒有這個帳號' };
    const item = this.state.queue.find((x) => x.id === RQ.itemId('claude', id));
    if (!item) return { ok: false, error: '「' + a.name + '」不在接力佇列裡，先到設定 →「接力佇列」加入' };
    const r = this.switchItem(item.id, why);
    return r.ok ? Object.assign({}, r, { current: a.id }) : r;
  }
  add(name, plan) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return { ok: false, error: '要給帳號一個名稱' };
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!idOk(id) || id === DEFAULT_ID) id = 'account-' + (this.state.accounts.length + 2);
    // never a folder already on disk: a profile removed from the queue keeps its sign-in there, and a new
    // account given it would be signed in as the old one (review 2026-12-10)
    while (this.queue().some((a) => a.id === id) || fs.existsSync(this.profileDir(id))) id = id.slice(0, 36) + '-' + Math.floor(Math.random() * 900 + 100);
    const a = { id, name, plan: String(plan || '').trim().slice(0, 20) };
    const made = this._makeProfile(id);
    this.state.accounts.push(a);
    this.sharedSync = this.syncShared(id);   // the MCP section too, from the start (2026-12-15)
    // a new account joins the relay queue at the end, as it joined the account queue in 0.61; taking it out
    // again is the editor's business
    if (!this.state.queue.some((x) => x.id === RQ.itemId('claude', id))) this.state.queue.push(RQ.normalizeItem({ provider: 'claude', accountId: id, label: name }, this.queue()));
    this._save();
    return { ok: true, account: a, loginCmd: this.loginCmd(id), shared: made };
  }
  remove(id) {
    if (id === DEFAULT_ID) return { ok: false, error: '預設帳號不能移除' };
    if (this.state.currentItem === RQ.itemId('claude', id)) return { ok: false, error: '目前正在用這個帳號，先切到別的再移除' };
    const n = this.state.accounts.length;
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    if (this.state.accounts.length === n) return { ok: false, error: '沒有這個帳號' };
    this.state.queue = this.state.queue.filter((x) => x.id !== RQ.itemId('claude', id));
    if (this.state.current === id) this.state.current = DEFAULT_ID;   // the queue sits elsewhere (Codex): Claude falls back to the default account
    this._save();   // the profile folder is left on disk: removing from the queue is not deleting a sign-in
    return { ok: true };
  }
  reorder(ids) {
    if (!Array.isArray(ids)) return { ok: false, error: '要給帳號順序' };
    const by = new Map(this.state.accounts.map((a) => [a.id, a]));
    const next = ids.filter((id) => by.has(id)).map((id) => by.get(id));
    for (const a of this.state.accounts) if (!next.includes(a)) next.push(a);
    this.state.accounts = next;
    // the Claude items keep their places in the unified queue, in the accounts' new relative order
    const claudeItems = [{ id: DEFAULT_ID }].concat(next).map((a) => this.state.queue.find((x) => x.id === RQ.itemId('claude', a.id))).filter(Boolean);
    let at = 0;
    this.state.queue = this.state.queue.map((x) => x.provider === 'claude' ? claudeItems[at++] || x : x);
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
        fs.symlinkSync(src, dst, isDir && this.platform === 'win32' ? 'junction' : undefined);   // Windows: junction for folders, file links need a privilege and fall back to copies; macOS: plain symlinks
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
  // ── keeping the copies in step (2026-12-15) ──
  // Where a link could not be made (Windows file links need a privilege), settings.json and CLAUDE.md
  // are copies. They used to be the snapshot from the day the account was added: plugins toggled,
  // hooks or the output style changed under one account never reached the other. syncShared runs when
  // the board starts and before a switch, for every profile (or one): missing links are made (a
  // profile from before output-styles was shared gets it), copies are reconciled newer-wins either
  // way, and the user-level MCP servers are carried into the profile's .claude.json.
  // Newer-wins by mtime, with a guard: mtimes are only as honest as the last writer, so two copies
  // that differ but were written within two seconds of each other are a conflict, not a race to win -
  // neither is overwritten and the report says so. A copy written by the sync keeps the source's
  // mtime, so the next sync sees them equal instead of flip-flopping. Sign-in data is in neither
  // settings.json nor CLAUDE.md, and .claude.json is touched only in its mcpServers section.
  // -> [{id, name, how: 'link'|'to-profile'|'to-default'|'mcp'|'conflict'|'kept'|'failed'}]
  syncShared(onlyId) {
    const out = [];
    for (const a of this.state.accounts) {
      if (onlyId && a.id !== onlyId) continue;
      try {
        for (const m of this._makeProfile(a.id)) if (m.how === 'link') out.push({ id: a.id, name: m.name, how: 'link' });
        for (const f of SHARED_FILES) {
          const r = this._syncPair(path.join(this.defaultDir(), f), path.join(this.profileDir(a.id), f));
          if (r !== 'same') out.push({ id: a.id, name: f, how: r });
        }
        const styles = this._syncDirCopy(path.join(this.defaultDir(), 'output-styles'), path.join(this.profileDir(a.id), 'output-styles'));
        if (styles) out.push({ id: a.id, name: 'output-styles', how: styles });
        const mcp = this._syncMcp(a.id);
        if (mcp !== 'same') out.push({ id: a.id, name: 'mcpServers', how: mcp });
      } catch (e) { out.push({ id: a.id, name: '', how: 'failed' }); }
    }
    return out;
  }
  // A health check is the third sync moment (asked 2026-12-15): however many accounts exist, each
  // profile is reconciled once more, so copies cannot drift for months between switches. Returns
  // plain-language report lines for the health-check note; conflicts and failures are said, a
  // clean sync says how many accounts were checked. Never throws into the health check.
  syncForHealthCheck() {
    let results = [];
    try { results = this.syncShared(); } catch (e) { results = [{ id: '', name: '', how: 'failed' }]; }
    this.sharedSync = results;
    const nameOf = (id) => ((this.state.accounts || []).find((a) => a.id === id) || {}).name || id || '帳號';
    const lines = [];
    for (const r of results) {
      if (r.how === 'conflict') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 和預設帳號同時被改過，沒有覆蓋任何一邊（設定 →「帳號」有說明怎麼解）');
      else if (r.how === 'failed' || r.how === 'kept') lines.push('「' + nameOf(r.id) + '」的 ' + (r.name || '共用設定') + ' 這次沒同步過去，原檔沒有被動到');
      else if (r.how === 'mcp') lines.push('「' + nameOf(r.id) + '」的 MCP 伺服器已同步');
      else if (r.how === 'to-profile') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 已同步較新的那份過去');
      else if (r.how === 'to-default') lines.push('預設帳號的 ' + r.name + ' 已同步「' + nameOf(r.id) + '」較新的那份回來');
      else if (r.how === 'link') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 已共用（捷徑）');
    }
    if (!lines.length) lines.push(this.state.accounts.length
      ? '帳號設定同步檢查完成：' + this.state.accounts.length + ' 個帳號都跟預設帳號一致'
      : '帳號設定同步檢查完成：只有預設帳號，不用同步');
    return { results, lines };
  }
  _isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; } }
  // one file, two places: a link on either side already shares it. -> 'same'|'to-profile'|'to-default'|'conflict'
  _syncPair(def, prof) {
    if (this._isLink(def) || this._isLink(prof)) return 'same';
    let ds = null, ps = null;
    try { ds = fs.statSync(def); } catch (e) {}
    try { ps = fs.statSync(prof); } catch (e) {}
    if (!ds && !ps) return 'same';
    if (ds && !ps) { this._copyKeepTime(def, prof, ds); return 'to-profile'; }
    if (!ds && ps) { this._copyKeepTime(prof, def, ps); return 'to-default'; }
    if (fs.readFileSync(def).equals(fs.readFileSync(prof))) return 'same';
    const gap = ds.mtimeMs - ps.mtimeMs;
    if (Math.abs(gap) <= 2000) return 'conflict';   // both changed at once, or a clock lied: keep both, say so
    if (gap > 0) { this._copyKeepTime(def, prof, ds); return 'to-profile'; }
    this._copyKeepTime(prof, def, ps); return 'to-default';
  }
  // atomic (tmp + rename, as _save does) and the destination keeps the source's mtime
  _copyKeepTime(src, dst, st) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = dst + '.tmp-' + process.pid;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
    try { fs.utimesSync(dst, st.atime, st.mtime); } catch (e) {}
  }
  // output-styles where the junction could not be made and a real folder stands instead: reconcile
  // file by file, newer wins. A linked folder needs nothing. -> '' | 'to-profile'|'to-default'|'conflict'
  _syncDirCopy(def, prof) {
    if (this._isLink(prof) || this._isLink(def)) return '';
    let names;
    try { names = fs.readdirSync(def); } catch (e) { names = []; }
    try { for (const n of fs.readdirSync(prof)) if (!names.includes(n)) names.push(n); } catch (e) {}
    let how = '';
    for (const n of names) {
      const d = path.join(def, n), p = path.join(prof, n);
      let isDir = false;
      try { isDir = fs.statSync(d).isDirectory(); } catch (e) { try { isDir = fs.statSync(p).isDirectory(); } catch (x) {} }
      const r = isDir ? this._syncDirCopy(d, p) : this._syncPair(d, p);
      if (r === 'conflict') how = 'conflict';
      else if (r && r !== 'same' && how !== 'conflict') how = r;
    }
    return how;
  }
  // The user-level MCP servers live in .claude.json (the default account's is ~/.claude.json, a
  // profile's is inside its folder), which is otherwise per-account sign-in state and never shared.
  // Only the top-level mcpServers section is carried over, merged: the default account's entry wins
  // a name clash, a server added under the profile alone is kept (so a deletion in the default
  // account does not propagate - keeping a server is recoverable, silently losing one is not).
  // The profile file is backed up to .bak before it changes, written atomically, and an unreadable
  // profile file is left exactly as it is. -> 'same'|'mcp'|'kept'
  _syncMcp(id) {
    let def = null;
    try { def = JSON.parse(fs.readFileSync(path.join(this.homeDir, '.claude.json'), 'utf8')); } catch (e) {}
    const servers = def && def.mcpServers && typeof def.mcpServers === 'object' && !Array.isArray(def.mcpServers) ? def.mcpServers : null;
    if (!servers || !Object.keys(servers).length) return 'same';
    const file = path.join(this.profileDir(id), '.claude.json');
    let prof = null, exists = false;
    try { prof = JSON.parse(fs.readFileSync(file, 'utf8')); exists = true; } catch (e) { exists = fs.existsSync(file); }
    if (exists && (!prof || typeof prof !== 'object' || Array.isArray(prof))) return 'kept';   // unreadable: never overwritten
    const mine = prof && prof.mcpServers && typeof prof.mcpServers === 'object' && !Array.isArray(prof.mcpServers) ? prof.mcpServers : {};
    const merged = Object.assign({}, mine, servers);
    if (JSON.stringify(merged) === JSON.stringify(mine)) return 'same';
    if (exists) { try { fs.copyFileSync(file, file + '.bak'); } catch (e) { return 'kept'; } }
    const next = Object.assign({}, prof || {}, { mcpServers: merged });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, file);
    return 'mcp';
  }
  noteRelay(entry) {
    this.state.relayLog.push(Object.assign({ at: this.now() }, entry));
    this.state.relayLog = this.state.relayLog.slice(-20);
    this._save();
  }
}

module.exports = { Accounts, DEFAULT_ID, SHARED_DIRS, SHARED_FILES, idOk, acctKeyOf };
