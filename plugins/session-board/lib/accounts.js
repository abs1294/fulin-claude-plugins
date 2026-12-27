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
// is not a snapshot any more: syncShared() runs when the board starts, before a switch and at a health check.
// Copies reconcile three ways against the fingerprint of the last sync (2026-12-15 review: newer-wins by
// mtime alone silently overwrote the older of two edits made hours apart, and a deleted file came back):
// only the side that changed since then propagates, both changed is a conflict that overwrites neither,
// and a deletion propagates the same way. Overwriting or deleting first leaves a .bak-board-… backup.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RQ = require('./relayqueue');   // the unified relay queue model (2026-12-11): Claude + Codex + Copilot + Gemini in one user-assembled queue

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
const BACKUP_KEEP = 10;   // board-made timestamped sync backups kept per file (2026-12-15)
const BACKUP_KEEP_MS = 30 * 86400000;
const DEFAULT_ID = 'default';
const RESERVED_MARK = '.signing-in';   // in a profile folder put aside for a sign-in not finished yet (reserve)
const idOk = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);

// Provider figures older than this are said as unknown in availability
// (2026-12-19 review): usage inside a running window only grows, so a stale
// 100% still blocks, but a stale 40% proves nothing about now.
const PROVIDER_STALE_MS = 24 * 3600000;
// A snoozed window whose reset time drifted this far between gatherings
// is still the same window (see _isSnoozed): ten minutes cannot reach the
// next window of any length that binds (5 hours and up).
const SNOOZE_RESET_DRIFT_MS = 10 * 60000;
const FIVE_HOUR_MINUTES = 300, SEVEN_DAY_MINUTES = 7 * 24 * 60;   // the two windows by length, in minutes
const ageWord = (seenAt, now) => {
  if (!Number.isFinite(seenAt) || seenAt <= 0) return '';
  const ms = Math.max(0, now - seenAt), m = Math.floor(ms / 60000);
  if (m < 1) return '剛剛的數字';
  if (m < 60) return m + ' 分鐘前的數字';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小時前的數字';
  return Math.floor(h / 24) + ' 天前的數字';
};
// Plan values as compared (2026-12-19 second review): trimmed, lower-cased,
// underscores as hyphens -- " Plus " and "api_key" are the labels they name,
// not a different plan. Only a plan the queue itself offers for that provider
// can establish a mismatch: an unrecognized plan (Codex Pro/Team, say -- the
// queue offers Plus/API key) is not a different intended sign-in the user
// picked, so its figures simply apply to the item instead of making every
// label item a mismatch that is skipped as a relay target.
const normPlan = (plan) => String(plan == null ? '' : plan).trim().toLowerCase().replace(/_/g, '-').slice(0, 40);
const KNOWN_PLANS = { codex: ['plus', 'api-key'], copilot: ['free', 'pro'] };
const planMismatchOf = (item, pq) => {
  if (!item || !pq) return false;
  const plan = normPlan(pq.plan), label = normPlan(item.accountId);
  return !!label && (KNOWN_PLANS[item.provider] || []).includes(plan) && plan !== label;
};
const planWord = (plan) => ({ plus: 'Plus', 'api-key': 'API key', free: 'Free', pro: 'Pro' })[normPlan(plan)]
  || String(plan).trim().slice(0, 40);
// Did these figures report a plan window at all (running, idle or over)?
// has_credits:false with balance "0" beside such a window is an account
// that never bought add-on credits, not exhaustion -- only a credits-only
// plan (no window ever reported) is judged by its balance. The reader
// (quota.js) already drops that shell; this is the judgment's own guard,
// so a shape that arrives any other way is judged the same.
// The providers a conversation runs on that are not Claude, each named: a branch that is not for one of these is
// Claude's or nobody's - never "whoever is left" (2026-12-27, the fifth provider: 'not codex, not copilot' had meant Gemini).
const TURN_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const windowReportedOf = (q) => !!q && (
  ['idle', 'over', 'running'].includes(q.fiveHourState)
  || ['idle', 'over', 'running'].includes(q.sevenDayState)
  || [q.fiveHour, q.sevenDay].concat(Array.isArray(q.windows) ? q.windows : [])
    .some((w) => w && Number.isFinite(Number.isFinite(w.rawPct) ? w.rawPct : w.pct)));

class Accounts {
  // o: {homeDir, dataDir, quotaOf(account) -> readQuota() shape, now, codexInstalled() -> bool, copilotInstalled() -> bool, geminiInstalled() -> bool, agyInstalled() -> bool}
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
    // A non-Claude provider's gathered limits (lib/quota.js readProviderQuota
    // shape), by provider id: Codex has figures (cc-statusline reads its logs,
    // 2026-12-19), Copilot and Gemini answer unknown with a reason (Gemini's
    // gatherer module in cc-statusline gathers nothing: its quota needs
    // Google credentials).
    this.providerQuotaOf = o.providerQuotaOf || (() => null);
    // The same for Gemini (2026-12-18): installed = usable, quota unknown (no figures are
    // gathered for it; a quota death arrives as an error event, lib/gemini.js isQuotaError).
    this.geminiInstalled = o.geminiInstalled || (() => false);
    // Whether Codex is signed in (server.js: lib/whoami.js, Codex's own app-server): true / false /
    // null = not known yet. Only a known "not signed in" makes a Codex item unusable - not knowing
    // stays usable, as before it was asked at all (2026-12-14).
    this.codexSignedIn = o.codexSignedIn || (() => null);
    // The same for Gemini (2026-12-26; lib/whoami.js asks its CLI whether a conversation would open): only a known
    // "not signed in" makes a Gemini item unusable.
    this.geminiSignedIn = o.geminiSignedIn || (() => null);
    // ...and for Copilot (2026-12-27; lib/whoami.js asks its headless server, auth.getStatus)
    this.copilotSignedIn = o.copilotSignedIn || (() => null);
    // Antigravity, the fifth (2026-12-27): its CLI is agy - installed = usable, quota unknown (nothing gathers it in
    // this version); signed in or not is asked of `agy login --status` (lib/whoami.js)
    this.agyInstalled = o.agyInstalled || (() => false);
    this.antigravitySignedIn = o.antigravitySignedIn || (() => null);
    this.onSwitch = o.onSwitch || (() => {});   // told the Claude account now in use (server.js: the board's own env; review 2026-12-10)
    // The platform whose link rules apply, injectable so the Windows copy path and the macOS
    // symlink path are both testable on either (2026-12-15). Sign-in is never touched on either:
    // Windows keeps it in the profile's .credentials.json, macOS in the Keychain.
    this.platform = o.platform || process.platform;
    this.state = this._load();
    // The board starting is one of the two sync moments (2026-12-15): copies made where a link could
    // not be (Windows) catch up with whichever side changed since, and profiles made before
    // output-styles joined SHARED_DIRS get it linked in. Never fatal: a sync that fails leaves the
    // files as they were and is reported in sharedSync, not thrown into the board's start.
    this.sharedSync = this.syncShared();
    this.sweepReserved();
  }
  _load() {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {}
    const list = j && Array.isArray(j.accounts) ? j.accounts.filter((a) => a && idOk(a.id) && a.id !== DEFAULT_ID) : [];
    // email: the address the board read from `claude auth status` when it signed the account in itself
    // (lib/acctlogin.js, 2026-12-13) - only to refuse the same account twice; '' for accounts from before
    const accounts = list.map((a) => ({ id: a.id, name: String(a.name || a.id).slice(0, 40), plan: String(a.plan || '').slice(0, 20), email: typeof a.email === 'string' ? a.email.slice(0, 120) : '', sameAs: typeof a.sameAs === 'string' ? a.sameAs.slice(0, 40) : '' }));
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
      // {itemId, at, why} - the relay reminder's trigger where no quota figures
      // exist to poll (Copilot), or beside the figures (Codex, 2026-12-19)
      exhausted: j && j.exhausted && typeof j.exhausted.itemId === 'string' ? j.exhausted : null,
      snoozedExhausted: j && typeof j.snoozedExhausted === 'string' ? j.snoozedExhausted : '',
      // whether the quota was already used up when 稍後 was answered (item/account id -> bool): a snooze given
      // while only over the threshold does not cover a window that then runs out (review 2026-12-20, third round)
      snoozedUsedUp: j && j.snoozedUsedUp && typeof j.snoozedUsedUp === 'object' && !Array.isArray(j.snoozedUsedUp) ? j.snoozedUsedUp : {},
      // the bell's relay notice, once per relay (review 2026-12-10, relayNotice below): a list, kept as one
      // text in a build tried before it - that one taken as a list of it
      relayNoticed: j && Array.isArray(j.relayNoticed) ? j.relayNoticed.filter((x) => typeof x === 'string').slice(-50)
        : j && typeof j.relayNoticed === 'string' && j.relayNoticed ? [j.relayNoticed] : [],
      relayOpen: j && typeof j.relayOpen === 'string' ? j.relayOpen : '',
      // last-synced fingerprint per profile per copied file (2026-12-15): {accountId: {name: hash|null}},
      // null = the file was absent at the last sync, so a later absence is a deletion, not a new file
      sharedBase: j && j.sharedBase && typeof j.sharedBase === 'object' && !Array.isArray(j.sharedBase) ? j.sharedBase : {},
      // a copied JSON file last seen broken (2026-12-15): deleting the broken copy restores the good
      // one instead of propagating the deletion onto it, so which side was broken is remembered
      sharedInvalid: j && j.sharedInvalid && typeof j.sharedInvalid === 'object' && !Array.isArray(j.sharedInvalid) ? j.sharedInvalid : {},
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
  // What comes back is where the queue sits, as it is (2026-12-27): a provider this build does not know is told as
  // itself - never as Claude, never as another provider - so whoever opens the conversation can say it fell back
  // (server.js queueProvider). No item, or an item with no provider: Claude.
  defaultProvider() { const c = this.currentItem(); return c && typeof c.provider === 'string' && c.provider ? c.provider : 'claude'; }
  // -> whether that provider's CLI is on this computer; a provider with no detector here is not installed
  _installed(provider) {
    const detect = provider === 'codex' ? this.codexInstalled : provider === 'copilot' ? this.copilotInstalled
      : provider === 'gemini' ? this.geminiInstalled : provider === 'antigravity' ? this.agyInstalled : null;
    try { return !!(detect && detect()); } catch (e) { return false; }
  }
  // -> true | false | null (not known, or not asked: only a known "signed out" blocks). Asked only when installed.
  _signedInCli(provider) {
    const ask = provider === 'codex' ? this.codexSignedIn : provider === 'copilot' ? this.copilotSignedIn
      : provider === 'gemini' ? this.geminiSignedIn : provider === 'antigravity' ? this.antigravitySignedIn : null;
    let v = null; try { v = ask ? ask() : null; } catch (e) {}
    return v === true || v === false ? v : null;
  }
  // Can this item take over right now, and what to say about it? Claude: signed in and not used up (quota
  // unknown is usable, said as unknown - cc-statusline may simply not have answered yet). Codex: installed,
  // signed in, and not used up by its gathered figures (cc-statusline reads its logs, 2026-12-19; unknown
  // or too-old figures are usable, said as unknown with their age, never estimated). Copilot/Gemini/Antigravity:
  // installed, not known to be signed out, quota unknown (no source that does not need their credentials;
  // Antigravity's is not gathered at all in this version).
  availability(item) {
    if (!item) return { usable: false, status: '不在佇列裡', quotaKnown: false, fullest: null };
    if (item.provider !== 'claude') {
      // a provider this build does not know (a queue written by a newer one): said, never run as another's
      if (!TURN_PROVIDERS.includes(item.provider)) return { usable: false, status: '這一版看板不認得這一家', quotaKnown: false, fullest: null, installed: false, signedIn: null, credentialSwitch: false, planLabelOnly: false };
      const installed = this._installed(item.provider);
      // credentialSwitch/planLabelOnly ride along (lib/relayqueue.js, 2026-12-11): the plan label
      // (Plus / API key / Free / Pro / Code Assist) does not change which sign-in the CLI uses - and with no plan
      // picked there is no label, so planLabelOnly is false, as normalizeItem has it (2026-12-11)
      // (Antigravity's 'google' is not a plan label: lib/relayqueue.js planLabelOnly)
      const planLabelOnly = RQ.planLabelOnly(item.provider, item.accountId);
      // what its own CLI says (each asked of its own; null: no answer, or not installed so not asked)
      const signedIn = installed ? this._signedInCli(item.provider) : null;
      if (signedIn === false) return { usable: false, status: '未登入', quotaKnown: false, fullest: null, installed: true, signedIn: false, credentialSwitch: false, planLabelOnly };
      if (!installed) return { usable: false, status: '未安裝', quotaKnown: false, fullest: null, installed: false, signedIn, credentialSwitch: false, planLabelOnly };
      let pq = null; try { pq = this.providerQuotaOf(item.provider); } catch (e) {}
      const full = pq ? this._fullest(pq) : null;
      const seenAt = pq && Number.isFinite(pq.seenAt) ? pq.seenAt : 0;
      const age = ageWord(seenAt, this.now());
      const stale = !!seenAt && this.now() - seenAt > PROVIDER_STALE_MS;
      // a kept old window beside a fresh answer: the status about the
      // fullest window ages by that window's own time, not the oldest
      // figure in the merge (review 2026-12-21 -- a fresh 5-hour figure
      // read "6 hours old" off the kept weekly window)
      const fullSeenAt = full && Number.isFinite(full.seenAt) ? full.seenAt : seenAt;
      const fullAge = ageWord(fullSeenAt, this.now());
      const fullStale = !!fullSeenAt && this.now() - fullSeenAt > PROVIDER_STALE_MS;
      // signedIn is what is actually known (each asked of its own CLI; null:
      // no answer) -- never hard-written true because figures
      // exist: figures say who was signed in when they were gathered, and
      // stale ones do not even say that about now (2026-12-19 second review).
      // The figures are the signed-in plan's. A queue item naming another
      // known plan (Codex Plus signed in, this item is API key) is a
      // different intended sign-in: the current plan being used up must not
      // block it as collateral, and its own quota is unknown until that
      // sign-in is the one in use. It is still not a relay target (nextItem
      // skips it): moving the queue position does not change the sign-in,
      // so relaying there would land on the same used-up quota. A hand
      // switch stays allowed. Stale figures do not claim who is signed in
      // now -- they only say what the old numbers were.
      if (planMismatchOf(item, pq)) {
        return { usable: true, status: stale
            ? '上次數字是 ' + planWord(pq.plan) + ' 方案（' + age.replace('的數字', '的') + '，太舊），這一項的額度未知'
            : '目前登入的是 ' + planWord(pq.plan) + '，這一項的額度未知',
          quotaKnown: false, fullest: null,
          installed: true, signedIn, usedUp: false, planMismatch: true, plan: normPlan(pq.plan), seenAt, stale, credentialSwitch: false, planLabelOnly };
      }
      // Reading availability writes nothing (2026-12-21 review: the 3-second
      // /api/sessions poll carried the queue view, and looking at it rewrote
      // accounts.json clearing a recovered snooze). Ending a recovered
      // episode is clearRecoveredSnoozes(), a write path the server calls
      // when figures are gathered and on its housekeeping tick.
      // Used up is judged before staleness, here and in relayDue alike
      // (review 2026-12-20): a stale 100% inside a window still running is
      // a floor -- usage in that window only grows -- so as a relay target
      // it stays blocked, and the status says the figures are old instead
      // of presenting them as current. relayDue draws the other half of
      // the same judgment: stale figures raise no reminder (below).
      if (pq && this._usedUp(pq)) { const upStale = full ? fullStale : stale, upAge = full ? fullAge : age;
        return { usable: false, status: upStale ? '額度用完（數字是' + upAge.replace('的數字', '的') + '，太舊）' : '額度用完' + (upAge ? '（' + upAge + '）' : ''), quotaKnown: !upStale, fullest: full, installed: true, signedIn, usedUp: true, seenAt, stale: upStale, credentialSwitch: false, planLabelOnly }; }
      if (fullStale && full) return { usable: true, status: '已安裝，額度未知（數字是' + fullAge.replace('的數字', '的') + '，太舊）', quotaKnown: false, fullest: null, installed: true, signedIn, usedUp: false, seenAt, stale: true, credentialSwitch: false, planLabelOnly };
      // a reported 5-hour window idle/over is known quota, not unknown:
      // the card draws its row marked 未計時/已重置, and the queue status
      // says the same instead of contradicting it (review 2026-12-21)
      const idle5 = !full && !!(pq && (pq.fiveHourState === 'idle' || pq.fiveHourState === 'over'));
      const idleAge = ageWord(pq && Number.isFinite(pq.fiveHourSeenAt) && pq.fiveHourSeenAt ? pq.fiveHourSeenAt : seenAt, this.now());
      return { usable: true, status: full ? '額度已用 ' + full.pct + '%' + (fullAge ? '（' + fullAge + '）' : '')
          : idle5 ? '5 小時額度' + (pq.fiveHourState === 'over' ? '已重置' : '未計時') + (idleAge ? '（' + idleAge + '）' : '') : '已安裝，額度未知',
        quotaKnown: !!full || idle5, fullest: full, installed: true, signedIn, usedUp: false, seenAt, stale: full ? fullStale : stale, credentialSwitch: false, planLabelOnly };
    }
    const a = this.queue().find((x) => x.id === item.accountId) || { id: item.accountId };
    const q = this.quotaOf(a), full = this._fullest(q), signedIn = this.signedIn(item.accountId);
    if (!signedIn) return { usable: false, status: this._duplicateBlocked(a) ? '登入成跟「' + a.sameAs + '」同一個帳號，要重新登入' : '未登入', quotaKnown: !!full, fullest: full, signedIn: false, usedUp: this._usedUp(q) };
    if (this._usedUp(q)) return { usable: false, status: '額度用完', quotaKnown: true, fullest: full, signedIn: true, usedUp: true };
    return { usable: true, status: full ? '額度已用 ' + full.pct + '%' : '已登入，額度未知', quotaKnown: !!full, fullest: full, signedIn: true, usedUp: false };
  }
  // The relay preview: the first enabled, usable item after the current one. No wrap-around - the queue is
  // used in order, and going back is a choice made by hand in the popover (as the account queue always was).
  nextItem() { return this._nextItem(null); }
  _nextItem(avs) {   // avs: availability already worked out per item id (queueView, below)
    const q = this.state.queue, at = q.findIndex((x) => x.id === this.state.currentItem);
    for (const item of q.slice(at + 1)) {
      if (!item.enabled) continue;
      const av = avs ? avs.get(item.id) : this.availability(item);
      // A plan-label mismatch is not a relay target (2026-12-19 second
      // review): relaying moves the queue position only, the CLI sign-in
      // stays the used-up plan, so the reminder would promise a fresh quota
      // that is not there. It stays hand-switchable (switchItem), for when
      // the user changes the sign-in themselves.
      if (av.usable && !av.planMismatch) return item;
    }
    return null;
  }
  queueView() {
    // availability once per item: this rides the 3-second /api/sessions poll
    // (the home menu's queue, 2026-12-21), and nextItem() working it out
    // again for every item after the current one re-read each quota file
    // twice a poll for the same answer
    const avs = new Map(this.state.queue.map((item) => [item.id, this.availability(item)]));
    const next = this._nextItem(avs);
    return this.state.queue.map((item) => Object.assign({}, item, avs.get(item.id), {
      display: RQ.displayOf(item),
      // the Claude account a Claude conversation actually runs under
      // (state.current, kept while the queue sits on another provider), so
      // the home menu names that account, not the first Claude in the queue
      ...(item.provider === 'claude' && item.accountId === this.state.current ? { runs: true } : {}),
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
    // Only a provider whose CLI is on this computer can be added (asked 2026-12-23). One already in the queue stays
    // editable though its CLI has gone since - refusing it would lock every other edit of the list.
    const had = new Set(this.state.queue.map((x) => x.id));
    for (const item of items) {
      if (item.provider === 'claude' || had.has(item.id) || this.availability(item).installed) continue;
      return { ok: false, error: '這台電腦還沒裝 ' + (RQ.PROVIDER_NAME[item.provider] || item.provider) + ' CLI，裝好之後再加入佇列' };
    }
    // ...nor a Codex / Copilot / Gemini / Antigravity plan its CLI says is signed out: adding an account is signing it in (asked
    // 2026-12-13; Codex and Gemini caught up 2026-12-26, Copilot and Antigravity 2026-12-27) - the page signs in first and the board adds the plan when that ends well
    // (server.js addSignedIn). Not known is let through, and so is one already in the queue.
    for (const item of items) {
      if (!TURN_PROVIDERS.includes(item.provider) || had.has(item.id) || this.availability(item).signedIn !== false) continue;
      const name = RQ.PROVIDER_NAME[item.provider];
      // (an API key plan has no 登入並加入: its row says how the key is handed over - review 2026-12-27)
      return { ok: false, error: item.accountId === 'api-key'
        ? name + ' 還沒登入：這個方案用 API key。在 設定 →「帳號」按「＋ 加入帳號」選 ' + name + '，照那一列寫的把金鑰交給 ' + name + '，再按「重新檢查」'
        : name + ' 還沒登入：在 設定 →「帳號」按「＋ 加入帳號」選 ' + name + '，再按「登入並加入」，登入完會自動加入佇列' };
    }
    this.state.queue = items;
    // A duplicate mark is NOT cleared here (review 2026-12-15): taking the duplicated account out
    // of the queue and putting it back used to unblock both rows for good. The mark stays; whether
    // it blocks is judged where usability is (_duplicateBlocked) by whether the duplicated account
    // is in the queue right now.
    this._save();
    return { ok: true };
  }
  // Move the queue's current position by hand (the quota card's popover) or by a confirmed relay. A disabled
  // item is skipped by design, an unsigned Claude account / an uninstalled other CLI cannot run anything;
  // a used-up Claude account may still be chosen by hand (its window may have reset since the figures).
  switchItem(id, why) {
    const item = this.state.queue.find((x) => x.id === id);
    if (!item) return { ok: false, error: '佇列裡沒有這一項' };
    if (item.id === this.state.currentItem) return { ok: true, current: item.id, currentItem: item.id, provider: item.provider, already: true };
    if (!item.enabled) return { ok: false, error: '「' + RQ.displayOf(item) + '」已停用，先在設定 →「接力佇列」啟用' };
    const av = this.availability(item);
    // Used up does not block a hand switch, for any provider (2026-12-19
    // review): as with a Claude account, its window may have reset since the
    // figures. Only what cannot run at all is refused -- not installed, or
    // its CLI known to be signed out -- and the refusal says which.
    if (item.provider === 'codex' && (!av.installed || av.signedIn === false)) return { ok: false, error: av.installed ? (item.accountId === 'api-key' ? 'Codex 還沒登入：這個方案用 API key，先到 設定 →「帳號」照 Codex 那一列寫的把金鑰交給它' : 'Codex 還沒登入：先到 設定 →「帳號」在 Codex 那一列按「登入」') : '這台電腦還沒裝 Codex CLI，裝好登入後再切' };
    if (item.provider === 'copilot' && (!av.installed || av.signedIn === false)) return { ok: false, error: av.installed ? 'Copilot 還沒登入：先到 設定 →「帳號」在 Copilot 那一列按「登入」' : '這台電腦還沒裝 Copilot CLI，裝好登入後再切' };
    if (item.provider === 'gemini' && (!av.installed || av.signedIn === false)) return { ok: false, error: av.installed ? (item.accountId === 'api-key' ? 'Gemini 還沒登入：這個方案用 API key，先到 設定 →「帳號」照 Gemini 那一列寫的把金鑰交給它' : 'Gemini 還沒登入：先到 設定 →「帳號」在 Gemini 那一列按「登入」') : '這台電腦還沒裝 Gemini CLI，裝好登入後再切' };
    if (item.provider === 'antigravity' && (!av.installed || av.signedIn === false)) return { ok: false, error: av.installed ? 'Antigravity 還沒登入：先到 設定 →「帳號」在 Antigravity 那一列按「登入」' : '這台電腦還沒裝 Antigravity CLI，裝好登入後再切' };
    // one this build does not know (availability says so): not switched to, whatever it is
    if (!RQ.PROVIDERS.includes(item.provider)) return { ok: false, error: '這一版看板不認得「' + RQ.displayOf(item) + '」這一家，不能切過去' };
    if (item.provider === 'claude' && !av.signedIn) return { ok: false, error: '「' + item.label + '」還沒登入：先到 設定 →「帳號」按「登入」' };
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
  // The account a duplicate mark points at, or null. The mark names it, as the sign-in flow found it.
  _sameTarget(a) {
    if (!a || !a.sameAs) return null;
    if (a.sameAs === '預設帳號') return DEFAULT_ID;
    return (this.state.accounts.find((x) => x.name === a.sameAs) || {}).id || null;
  }
  // A duplicate blocks relaying to it only while the account it duplicates is also in the queue
  // (review 2026-12-15): out of the queue there is no second row to land on, so it may run; back
  // in the queue, the mark that was kept blocks it again without any re-sign-in.
  _duplicateBlocked(a) {
    const target = this._sameTarget(a);
    return !!target && this.state.queue.some((x) => x.provider === 'claude' && x.accountId === target);
  }
  signedIn(id) {
    if (id === DEFAULT_ID) return true;
    // signed in again as an account already here (noteSame): the same limits twice, so not one to
    // relay to while that account is in the queue too
    if (this._duplicateBlocked(this.state.accounts.find((x) => x.id === id))) return false;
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
  // Every running window a quota shape carries, whatever its length
  // (2026-12-19 review): the windows list when there is one, fiveHour/sevenDay
  // beside it. Duplicates of one length: a running one first (an over/idle
  // duplicate at 100% must not shadow the running 40% of the same length --
  // second review), then the highest reading among running ones. A pct
  // outside 0..1000 is not a reading at all. pct is shown (rounded, capped
  // at 100); rawPct is judged by, so 99.6% -- shown as 100% -- is not used
  // up and does not cross a 100% threshold.
  _windowsOf(q) {
    if (!q) return [];
    const labelOf = (mins) => mins === FIVE_HOUR_MINUTES ? '5 小時' : mins === SEVEN_DAY_MINUTES ? '7 天'
      : mins % 1440 === 0 ? (mins / 1440) + ' 天' : mins % 60 === 0 ? (mins / 60) + ' 小時' : mins + ' 分鐘';
    const byMins = new Map(), now = this.now();
    const put = (w, mins) => {
      if (!w || typeof w !== 'object') return;
      const raw = Number.isFinite(w.rawPct) ? w.rawPct : w.pct;
      if (!Number.isFinite(raw) || raw < 0 || raw > 1000) return;
      if (Number.isFinite(w.resetsAt) && w.resetsAt <= now) return;   // over: history, not a running window
      const key = Number.isFinite(mins) ? mins : 'label:' + (w.label || '');
      const running = Number.isFinite(w.resetsAt) && w.resetsAt > now;
      const had = byMins.get(key);
      if (!had || (running && !had._running) || (running === had._running && raw > had.rawPct)) byMins.set(key, {
        label: Number.isFinite(mins) ? labelOf(mins) : (w.label || '額度'),
        pct: Math.min(100, Math.max(0, Math.round(raw))), rawPct: raw,
        resetsAt: w.resetsAt, minutes: Number.isFinite(mins) ? mins : null,
        seenAt: Number.isFinite(w.seenAt) && w.seenAt > 0 ? w.seenAt : null, _running: running,
      });
    };
    if (Array.isArray(q.windows)) for (const w of q.windows) put(w, w && w.minutes);
    put(q.fiveHour, FIVE_HOUR_MINUTES); put(q.sevenDay, SEVEN_DAY_MINUTES);
    return [...byMins.values()].map(({ _running, ...w }) => w);
  }
  // Used up: a running window at a raw 100, a limit the provider says was
  // reached while a window still runs, or -- with no window to name -- a
  // reached limit, or no credits left, in figures fresh enough to believe
  // (2026-12-19 third review: a fresh reached with no window used to read
  // as "額度未知" and usable while the gatherer had recorded the limit hit
  // -- wording and behavior now agree, as credits-only already did). A
  // reached claim from a snapshot whose windows have all reset is history,
  // not a block: readProviderQuota drops exactly that reached, so one that
  // arrives here with no window is a provider that reports none.
  _usedUp(q) {
    if (!q) return false;
    const ws = this._windowsOf(q);
    if (ws.some((w) => w.rawPct >= 100)) return true;
    const fresh = !Number.isFinite(q.seenAt) || !q.seenAt || this.now() - q.seenAt <= PROVIDER_STALE_MS;
    if (typeof q.reached === 'string' && q.reached.trim() && (ws.length || fresh)) return true;
    const c = q.credits;
    if (!ws.length && !windowReportedOf(q) && c && !c.unlimited && c.has_credits === false) {
      // balance null/''/absent is "not reported", never 0 (Number(null) is 0:
      // second review) -- only a number, or a non-empty numeric string, counts
      const bal = typeof c.balance === 'number' ? c.balance
        : typeof c.balance === 'string' && c.balance.trim() !== '' ? Number(c.balance) : NaN;
      // has_credits:false with no balance -- or balance "0" beside a
      // reported window (windowReportedOf above) -- is the ordinary state
      // of an account that never bought add-on credits, not exhaustion
      // (review 2026-12-21: it judged every such account used up once
      // its windows went idle, and the snooze could never clear)
      if (Number.isFinite(bal) && bal <= 0 && fresh) return true;
    }
    return false;
  }
  _fullest(q) {
    const ws = this._windowsOf(q);
    if (!ws.length) return null;
    return ws.sort((a, b) => b.rawPct - a.rawPct)[0];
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
        duplicateBlocked: this._duplicateBlocked(a),   // sameAs, and that account is in the queue too (review 2026-12-15)
        quota: { fiveHour: q.fiveHour || null, sevenDay: q.sevenDay || null, fiveHourState: q.fiveHourState || '', sevenDayState: q.sevenDayState || '', seenAt: q.seenAt || 0, from: q.from || '' },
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
  // A turn on the current item ended with the quota used up (Copilot AI Credits, Gemini 429, 2026-12-11):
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
  // The windows at or over the threshold right now -- the ones a relay
  // reminder is about, whichever provider's figures they are.
  _overWindows(q) { return this._windowsOf(q).filter((w) => w.rawPct >= this.state.threshold); }
  // The snooze key for a quota shape: the LATEST reset among the windows
  // already at the threshold, or -- no such window to name (credits gone,
  // a reached limit, an idle window at the threshold) -- one stable key
  // for the whole used-up episode. It used to be the fullest window's
  // reset: with the 5-hour window fullest at 99% and the 7-day also over
  // the threshold, snoozing bound to the 5-hour reset, so the reminder
  // asked again the moment that window reset even though the 7-day one
  // the user had already snoozed was still over (review 2026-12-20). The
  // latest reset is when the last of those windows ends; a window that
  // crosses only after the snooze asks once that horizon has passed and
  // it is still over, not by breaking the snooze early.
  // The no-window key used to be when the figures were seen, so every new
  // gathering changed it and a snoozed credits reminder asked again at
  // the next collect (2026-12-19 third review); that episode ends when
  // figures show the quota back (_clearRecoveredSnooze below), and only
  // then does a later used-up ask again.
  _snoozeKeyOf(q, full) {
    const resets = this._overWindows(q).map((w) => w.resetsAt).filter(Number.isFinite);
    if (resets.length) return Math.max(...resets);
    // No window over the threshold: the fullest window's reset still names
    // the episode a reached limit / exhausted report belongs to, as it
    // always did; with no window at all, the stable episode key.
    return full && Number.isFinite(full.resetsAt) ? full.resetsAt : 'used-up';
  }
  // Is the current episode the one snoozed for the item? The stored key
  // is the latest over-threshold reset (above); a key stored by an older
  // build names the fullest window's reset instead, so any over-threshold
  // window's reset counts while that window is still over -- the upgrade
  // does not ask once more for a window already snoozed. A 'seen:<ms>'
  // key from before the stable key is the same episode's snooze: honored,
  // and rewritten to the stable key.
  _isSnoozed(item, q, full) {
    // snoozed while merely over the threshold, now used up (a new 5-hour window run out inside the 7-day
    // horizon the snooze named): that is a different question - the item can no longer be used - so it asks
    // again, and the CLI's own used-up report is not swallowed by the earlier snooze either. A snooze stored
    // before this was recorded (no entry) keeps its old reach.
    if (this.state.snoozedUsedUp && this.state.snoozedUsedUp[item.id] === false && this._usedUp(q)) return false;
    const had = this.state.snoozed[item.id], key = this._snoozeKeyOf(q, full);
    if (had === key) return true;
    // A reset time that drifted a little between gatherings (a source
    // rounding it differently, asked vs log) is the same window the user
    // snoozed, not a new question (review 2026-12-21): exact-ms equality
    // re-asked at the next gathering. Ten minutes cannot reach the next
    // window of any length that binds (5 hours and up), so it never
    // silences a window that was not snoozed.
    if (typeof had === 'number' && this._overWindows(q).some((w) => Number.isFinite(w.resetsAt) && Math.abs(w.resetsAt - had) <= SNOOZE_RESET_DRIFT_MS)) return true;
    // a legacy seen:<ms> key is the same episode; honoring it writes
    // nothing - clearRecoveredSnoozes() rewrites it on the write path
    if (key === 'used-up' && typeof had === 'string' && had.startsWith('seen:')) return true;
    return false;
  }
  // Figures that positively show the quota back -- credits reported again,
  // no reached limit, no window at the threshold -- end a no-window snooze
  // episode, so the next time the credits run out the reminder asks again
  // (2026-12-19 third review). No figures, or figures still saying used up
  // (however stale), clear nothing: unknown is not recovery. A window key
  // (a reset time) is never cleared early -- that window stays snoozed.
  _clearRecoveredSnooze(item, pq, full) {
    if (!pq) return false;
    const c = pq.credits;
    const bal = c && typeof c.balance === 'number' ? c.balance
      : c && typeof c.balance === 'string' && c.balance.trim() !== '' ? Number(c.balance) : NaN;
    // only a numeric balance at zero is credits gone; has_credits:false
    // with no balance is an account that never bought add-on credits
    // (review 2026-12-21) -- treating it as gone made this snooze
    // unclearable, since such an account never reports credits back
    const creditsGone = !!(c && !c.unlimited && c.has_credits === false && Number.isFinite(bal) && bal <= 0
      && !windowReportedOf(pq));   // balance "0" beside a reported window is no add-on credits, not gone
    const creditsBack = !!(c && (c.unlimited || c.has_credits === true || (Number.isFinite(bal) && bal > 0)));
    const reached = typeof pq.reached === 'string' && !!pq.reached.trim();
    if (creditsGone || reached) return false;   // still saying used up
    if (full && full.rawPct >= this.state.threshold) return false;   // still asking territory; the window key governs
    // a reported window idle/over, with no reached limit and no numeric
    // credits-gone, is the quota back (its window reset); without this a
    // snooze taken while the windows were idle stood forever (review
    // 2026-12-21). No figures at all (no state, no seenAt) says nothing.
    const windowBack = !!pq.seenAt && ['idle', 'over'].some((s) => pq.fiveHourState === s || pq.sevenDayState === s);
    if (!full && !creditsBack && !windowBack) return false;   // nothing in the figures says the quota is back
    // recovered: the snooze goes, and so does the bell's memory of this
    // episode's relay id (item:used-up>...) -- the id is stable across
    // gatherings by design, so without this the next episode's notice
    // would be deduped away as the same relay
    let changed = false;
    const had = this.state.snoozed[item.id];
    if (had === 'used-up' || (typeof had === 'string' && had.startsWith('seen:'))) {
      delete this.state.snoozed[item.id]; changed = true;
    }
    const prefix = item.id + ':used-up>';
    const kept = this.state.relayNoticed.filter((x) => !x.startsWith(prefix));
    if (kept.length !== this.state.relayNoticed.length) { this.state.relayNoticed = kept; changed = true; }
    // relayOpen is left for relayNotice('') to close: clearing it here would
    // eat the close signal and the bell would keep the stale notice
    return changed;
  }
  // The write path that ends recovered no-window snooze episodes (and
  // rewrites a legacy seen:<ms> key to the stable one while its episode
  // stands). Called when figures are gathered and on the server's
  // housekeeping tick - never from a read (queueView, availability,
  // relayDue), so a GET cannot rewrite accounts.json (2026-12-21 review).
  clearRecoveredSnoozes() {
    let changed = false;
    for (const item of this.state.queue) {
      if (item.provider === 'claude') continue;
      const { pq, full } = this._providerFigures(item);
      if (!pq || planMismatchOf(item, pq)) continue;
      if (this._clearRecoveredSnooze(item, pq, full)) changed = true;
      const had = this.state.snoozed[item.id];
      if (typeof had === 'string' && had.startsWith('seen:') && this._snoozeKeyOf(pq, full) === 'used-up') {
        this.state.snoozed[item.id] = 'used-up'; changed = true;
      }
    }
    if (changed) this._save();
    return changed;
  }
  _providerFigures(item) {
    let pq = null; try { pq = this.providerQuotaOf(item.provider); } catch (e) {}
    return { pq, full: pq ? this._fullest(pq) : null };
  }
  relayDue() {
    const curItem = this.currentItem();
    if (!curItem) return null;
    // Used up, reported by an error event (Copilot and Gemini have no figures to poll;
    // Codex's error is the same signal beside its figures): the same
    // reminder, only when a next usable item exists, snoozed the same way
    // (2026-12-11). One snooze silences both triggers for that window
    // (2026-12-19 second review): snoozing the exhausted question used to
    // fall through to the threshold question at once -- asked twice for the
    // same quota -- and a fresh exhausted report in a window already
    // snoozed does not ask again either. A new window asks again.
    const ex = this.state.exhausted;
    if (curItem.provider !== 'claude') {
      const { pq, full } = this._providerFigures(curItem);
      // no clearing here: relayDue is read by GETs; clearRecoveredSnoozes()
      // on the write path ends a recovered episode (2026-12-21 review)
      // a fresh used-up report from the CLI after a snooze given only over the threshold is the new question
      // _isSnoozed asks again for (review 2026-12-20, third round): the figures may still read 99%
      const freshEx = !!(ex && ex.itemId === curItem.id && this.state.snoozedExhausted !== ex.itemId + ':' + ex.at);
      if (pq && (full || this._usedUp(pq)) && !planMismatchOf(curItem, pq)
        && this._isSnoozed(curItem, pq, full) && !(freshEx && this.state.snoozedUsedUp[curItem.id] === false)) return null;
    }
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
    // A non-Claude item with gathered figures crosses the same threshold the
    // same way (2026-12-19 review: Codex at 99% offered no relay until an
    // error event said used up), and figures that say used up -- a reached
    // limit, or credits gone with no window -- remind the same way
    // availability blocks (second review: the two disagreed, so an item
    // could be unusable yet never offer relay). Another known plan's
    // figures are not this item's numbers and trigger nothing here. The
    // judgment order is availability's (review 2026-12-20): used up first,
    // then staleness -- stale figures trigger no reminder and no bell
    // entry, even when they say used up, while the queue still blocks the
    // item as a relay target and says the numbers are old (a stale 100%
    // in a running window is a floor; nagging off day-old numbers is not
    // the same act as refusing to relay into them). A fresh gathering, or
    // the CLI's own used-up error above, is what asks. No figures
    // (Copilot, Gemini) invents no reminder.
    if (curItem.provider !== 'claude') {
      const { pq, full } = this._providerFigures(curItem);
      if (!pq || planMismatchOf(curItem, pq)) return null;
      const usedUp = this._usedUp(pq);
      if (!usedUp && (!full || full.rawPct < this.state.threshold)) return null;
      // staleness is the binding window's own (a fresh window beside a
      // kept old one still asks; no window: the figures' time governs)
      const bindSeenAt = full && Number.isFinite(full.seenAt) ? full.seenAt : pq.seenAt;
      if (Number.isFinite(bindSeenAt) && bindSeenAt > 0 && this.now() - bindSeenAt > PROVIDER_STALE_MS) return null;
      const key = this._snoozeKeyOf(pq, full);
      if (this._isSnoozed(curItem, pq, full)) return null;
      const to = this.nextItem();
      if (!to) return null;
      return {
        // used up is another relay than over the threshold in the same window: the bell puts it in again (the
        // no-window 'used-up' key says so already, and clearing a recovered episode looks for it as it is)
        id: curItem.id + ':' + key + (usedUp && key !== 'used-up' ? '!' : '') + '>' + to.id,
        from: { id: curItem.id, itemId: curItem.id, provider: curItem.provider, name: RQ.displayOf(curItem), display: RQ.displayOf(curItem),
          pct: full ? full.pct : null, rawPct: full ? full.rawPct : null, label: full ? full.label : '額度',
          resetsAt: full ? full.resetsAt : 0, exhausted: usedUp, plan: normPlan(pq.plan), seenAt: bindSeenAt || 0 },
        to: this._relayTo(to),
        threshold: this.state.threshold,
      };
    }
    const cur = this.queue().find((a) => a.id === curItem.accountId) || this.current();
    const q = this.quotaOf(cur), full = this._fullest(q);
    if (!full || full.rawPct < this.state.threshold) return null;
    // The snooze key is the latest over-threshold reset, as for a provider
    // item (_snoozeKeyOf): snoozing with both windows over the threshold
    // does not ask again when the 5-hour one resets and the 7-day one the
    // user already snoozed is still over (review 2026-12-20). The relay
    // id carries the same key, so the bell's dedupe is stable across that
    // reset too.
    if (this._isSnoozed(cur, q, full)) return null;
    const to = this.nextItem();
    if (!to) return null;
    return {
      // Claude to Claude keeps the 0.61 shape (account ids); anything else names the queue items
      // used up is another relay than over the threshold in the same window: the bell puts it in again
      id: (to.provider === 'claude' ? cur.id : curItem.id) + ':' + this._snoozeKeyOf(q, full) + (this._usedUp(q) ? '!' : '') + '>' + (to.provider === 'claude' ? to.accountId : to.id),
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
    // a CLI used-up report not yet snoozed is the one being answered now; an older one already snoozed in an
    // earlier episode stays in state.exhausted until a switch and says nothing about this one
    const freshEx = !!(ex && curItem && ex.itemId === curItem.id && this.state.snoozedExhausted !== ex.itemId + ':' + ex.at);
    // Both triggers, one snooze (2026-12-19 second review): the exhausted
    // report AND the figures window/credits key are remembered together, so
    // answering 稍後 to either question does not bring the other one up at
    // once for the same quota.
    if (ex && curItem && ex.itemId === curItem.id) this.state.snoozedExhausted = ex.itemId + ':' + ex.at;
    // the window snoozed, whichever provider's it is: a provider item's under
    // its queue id, a Claude account's under its account id (relayDue's keys)
    if (curItem && curItem.provider !== 'claude') {
      const { pq, full } = this._providerFigures(curItem);
      if (pq && (full || this._usedUp(pq)) && !planMismatchOf(curItem, pq)) {
        this.state.snoozed[curItem.id] = this._snoozeKeyOf(pq, full);
        // the CLI's own used-up report counts as used up, so the figures reaching 100% later do not ask again
        this.state.snoozedUsedUp[curItem.id] = this._usedUp(pq) || freshEx;
      }
      this._save();
      return { ok: true };
    }
    const cur = this.current(), q = this.quotaOf(cur), full = this._fullest(q);   // the Claude account whose window was snoozed
    if (full) { this.state.snoozed[cur.id] = this._snoozeKeyOf(q, full); this.state.snoozedUsedUp[cur.id] = this._usedUp(q); }
    this._save();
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
    // the MCP section too, from the start; seeded: the profile as just made is the baseline
    // (2026-12-15). Other accounts' results stand: adding an account must not make a conflict
    // notice in settings vanish until the next full sync (review 2026-12-15).
    this.sharedSync = (this.sharedSync || []).filter((r) => r.id !== id).concat(this.syncShared(id, true));
    // a new account joins the relay queue at the end, as it joined the account queue in 0.61; taking it out
    // again is the editor's business
    if (!this.state.queue.some((x) => x.id === RQ.itemId('claude', id))) this.state.queue.push(RQ.normalizeItem({ provider: 'claude', accountId: id, label: name }, this.queue()));
    this._save();
    return { ok: true, account: a, loginCmd: this.loginCmd(id), shared: made };
  }
  // ── signing in from the board (lib/acctlogin.js, 2026-12-13) ──
  // A new account is added in one go: a profile folder is put aside (shared parts linked, not in the
  // registry yet), the board runs the sign-in there, and only a finished sign-in makes it an account
  // (adopt). A sign-in given up or failed leaves no account and no folder (discard).
  // Each folder put aside carries a mark (RESERVED_MARK, with this board's pid) until it becomes an account:
  // the board stopped or crashed half-way through a sign-in leaves it, and the next one clears it. Only a
  // folder with the mark, of a board no longer running (or of this one, given up), is ever removed here.
  sweepReserved() {
    const root = path.dirname(this.profileDir('x'));
    let ids = []; try { ids = fs.readdirSync(root); } catch (e) { return; }
    for (const id of ids) {
      if (!idOk(id) || this.state.accounts.some((a) => a.id === id) || (this._reserved && this._reserved.has(id))) continue;
      let pid; try { pid = Number(fs.readFileSync(path.join(root, id, RESERVED_MARK), 'utf8')); } catch (e) { continue; }
      if (pid !== process.pid) { try { process.kill(pid, 0); continue; } catch (e) { if (e.code === 'EPERM') continue; } }
      this._removeProfile(path.join(root, id));
    }
  }
  reserve() {
    this.sweepReserved();
    const n = this.state.accounts.length + 2;
    let id = 'account-' + n;
    while (this.queue().some((a) => a.id === id) || fs.existsSync(this.profileDir(id)) || (this._reserved && this._reserved.has(id))) id = 'account-' + n + '-' + Math.floor(Math.random() * 9000 + 1000);
    (this._reserved || (this._reserved = new Set())).add(id);
    const shared = this._makeProfile(id);
    try { fs.writeFileSync(path.join(this.profileDir(id), RESERVED_MARK), String(process.pid)); } catch (e) {}
    return { id, dir: this.profileDir(id), shared };
  }
  adopt(id, name, plan, email) {
    if (!this._reserved || !this._reserved.has(id)) return { ok: false, error: '這個登入已經結束，請重新加入' };
    // an account now, never to be swept: with the mark still there it is not made one
    try { fs.unlinkSync(path.join(this.profileDir(id), RESERVED_MARK)); } catch (e) { if (e.code !== 'ENOENT') return { ok: false, error: '登入完成了，但帳號資料夾寫不進去，請再加一次' }; }
    this._reserved.delete(id);
    const a = { id, name: String(name || id).trim().slice(0, 40) || id, plan: String(plan || '').trim().slice(0, 20), email: String(email || '').slice(0, 120) };
    this.state.accounts.push(a);
    if (!this.state.queue.some((x) => x.id === RQ.itemId('claude', id))) this.state.queue.push(RQ.normalizeItem({ provider: 'claude', accountId: id, label: a.name }, this.queue()));
    // its copies and MCP servers at once, as add() does: the profile as made is the baseline (2026-12-15)
    this.sharedSync = (this.sharedSync || []).filter((r) => r.id !== id).concat(this.syncShared(id, true));
    this._save();
    return { ok: true, account: a };
  }
  // an account signed in again from the board: its email and plan follow what the sign-in says; the name
  // you gave is kept
  noteSignIn(id, email, plan) {
    const a = this.state.accounts.find((x) => x.id === id);
    if (!a) return;
    a.email = String(email || '').slice(0, 120); a.sameAs = '';
    if (plan) a.plan = String(plan).slice(0, 20);
    this._save();
  }
  // signed in again, but as an account already here (its name): counts as not signed in - kept across a
  // restart - until a sign-in from the board ends as an account of its own (noteSignIn)
  noteSame(id, name) {
    const a = this.state.accounts.find((x) => x.id === id);
    if (!a) return;
    a.sameAs = String(name || '').slice(0, 40);
    this._save();
  }
  // A duplicate mark comes off by itself once it is no longer true (2026-12-15): signed in again in a
  // terminal as its own account, or signed out there. whoById: id -> {loggedIn, email, plan} | null
  // (lib/whoami.js answers, 'default' included); null is "not known yet" and decides nothing. Only a
  // conclusive answer clears it: this account signed out, or signed in as an email no other account
  // here has (another account whose email is not known yet keeps the mark - it might be that one).
  recheckSame(whoById) {
    let cleared = false, marked = false;
    const emailOf = (a) => {
      const w = whoById[a.id];
      if (w) return w.loggedIn ? String(w.email || '').trim().toLowerCase() : '';
      return String(a.email || '').trim().toLowerCase();
    };
    for (const a of this.state.accounts) {
      if (!a.sameAs) continue;
      const w = whoById[a.id];
      if (!w) continue;
      if (!w.loggedIn) { a.sameAs = ''; cleared = true; continue; }
      const email = String(w.email || '').trim().toLowerCase();
      if (!email) continue;
      const others = [{ id: DEFAULT_ID, email: '' }].concat(this.state.accounts).filter((x) => x.id !== a.id);
      if (others.some((x) => !whoById[x.id] && !x.email)) continue;   // one not known yet: not conclusive
      if (others.some((x) => emailOf(x) === email)) continue;          // still the same as another
      a.email = String(w.email || '').slice(0, 120); a.sameAs = '';
      if (w.plan) a.plan = String(w.plan).slice(0, 20);
      cleared = true;
    }
    // And the other way (review 2026-12-15): two rows conclusively signed in as the same email
    // with no mark between them - an older build cleared it when the queue was edited - get marked
    // again, so putting the duplicated account back in the queue cannot relay onto the same limits.
    // The keeper is a marked row's target, else the row whose remembered email this already was,
    // else the one earlier in the queue; a row already marked stays the duplicate.
    const rows = [{ id: DEFAULT_ID, name: '預設帳號', sameAs: '' }].concat(this.state.accounts);
    const queueAt = (id) => { const i = this.state.queue.findIndex((x) => x.provider === 'claude' && x.accountId === id); return i < 0 ? 1e9 : i; };
    const byEmail = new Map();
    for (const r of rows) {
      const w = whoById[r.id];
      if (!w || !w.loggedIn) continue;
      const email = String(w.email || '').trim().toLowerCase();
      if (!email) continue;
      if (!byEmail.has(email)) byEmail.set(email, []);
      byEmail.get(email).push(r);
    }
    for (const group of byEmail.values()) {
      if (group.length < 2) continue;
      const email = String(whoById[group[0].id].email || '').trim().toLowerCase();
      const keeper = group.find((r) => group.some((x) => x.sameAs && x.sameAs === r.name))
        || group.find((r) => String(r.email || '').trim().toLowerCase() === email)
        || group.slice().sort((x, y) => queueAt(x.id) - queueAt(y.id) || rows.indexOf(x) - rows.indexOf(y))[0];
      for (const r of group) {
        if (r === keeper || r.id === DEFAULT_ID || r.sameAs) continue;
        r.sameAs = keeper.name; r.email = String(whoById[r.id].email || '').slice(0, 120); marked = true;
      }
    }
    if (cleared || marked) this._save();
    return cleared || marked;
  }
  // a reserved profile given up: its folder goes (the links in it are removed as links - never what
  // they point to). Only a folder reserve() made in this run, never an account's.
  discard(id) {
    if (!this._reserved || !this._reserved.has(id)) return false;
    this._reserved.delete(id);
    return this._removeProfile(this.profileDir(id));
  }
  _removeProfile(dir) {
    try {
      // every link (a symlink, or a Windows junction - readlink answers for both) is taken away first,
      // by itself; one that will not go stops it all, so the recursive remove below can never walk
      // into the default account's shared folders
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        let isLink = false; try { fs.readlinkSync(p); isLink = true; } catch (e) {}
        if (!isLink) continue;
        try { fs.unlinkSync(p); } catch (e) { fs.rmdirSync(p); }
        if (fs.existsSync(p)) return false;
      }
      // the mark last: a file still held (the sign-in just stopped, Windows) leaves it there for the next sweep
      for (const name of fs.readdirSync(dir)) if (name !== RESERVED_MARK) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) { return false; }
    return true;
  }
  remove(id) {
    if (id === DEFAULT_ID) return { ok: false, error: '預設帳號不能移除' };
    if (this.state.currentItem === RQ.itemId('claude', id)) return { ok: false, error: '目前正在用這個帳號，先切到別的再移除' };
    const n = this.state.accounts.length;
    const gone = this.state.accounts.find((a) => a.id === id);
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    if (this.state.accounts.length === n) return { ok: false, error: '沒有這個帳號' };
    // a duplicate mark pointing at the removed account stays (review 2026-12-15): with its target
    // gone it blocks nothing (_duplicateBlocked), and if that account is added back it blocks again
    this.state.queue = this.state.queue.filter((x) => x.id !== RQ.itemId('claude', id));
    if (this.state.current === id) this.state.current = DEFAULT_ID;   // the queue sits elsewhere (Codex): Claude falls back to the default account
    this.sharedSync = (this.sharedSync || []).filter((r) => r.id !== id);   // its notices go with it
    delete this.state.sharedBase[id];   // its sync fingerprints go with it; the folder and sign-in stay
    delete this.state.sharedInvalid[id];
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
  _makeProfile(id, o = {}) {
    const dir = this.profileDir(id), from = this.defaultDir(), out = [];
    fs.mkdirSync(dir, { recursive: true });
    const link = (name, isDir) => {
      if (o.skip && o.skip.has(name)) { out.push({ name, how: 'kept' }); return; }   // a deletion the sync must see first (2026-12-15)
      const src = path.join(from, name), dst = path.join(dir, name);
      let st = null;
      try { st = fs.lstatSync(dst); } catch (e) {}
      if (st) { out.push({ name, how: 'kept' }); return; }   // something of its own there: never overwritten
      // a shared folder the default account has not made yet is made now (empty), so what is put in it later is shared too
      if (isDir && !fs.existsSync(src)) { try { fs.mkdirSync(src, { recursive: true }); } catch (e) {} }
      if (!fs.existsSync(src)) { out.push({ name, how: 'missing' }); return; }
      try {
        // The link kind the host filesystem can actually make (2026-12-15 review: on a Windows host
        // simulating darwin, a plain folder symlink needs a privilege and the shared folder never
        // appeared; a junction there, a symlink elsewhere). The injected platform still governs the
        // rules being tested - login command, copy fallback - only the syscall follows the host.
        fs.symlinkSync(src, dst, isDir && process.platform === 'win32' ? 'junction' : undefined);
        out.push({ name, how: 'link' });
      } catch (e) {
        if (!isDir && o.copyFiles !== false) {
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
  // the board starts, before a switch and at a health check, for every profile (or one): missing links
  // are made (a profile from before output-styles was shared gets it), copies are reconciled, and the
  // user-level MCP servers are carried into the profile's .claude.json.
  // Reconciled three ways (review 2026-12-15): the fingerprint of each copied file at the last sync is
  // remembered (state.sharedBase), so only the side that changed since then propagates - both sides
  // changed is a conflict that overwrites neither, however far apart the edits were, and a file deleted
  // on one side is deleted on the other instead of coming back. With no fingerprint yet (a profile from
  // before this), differing copies are a conflict too: which side is newer is not evidence of which one
  // the user meant. Overwriting or deleting a file first leaves its old content in a <name>.bak-board-… backup. A
  // settings.json that does not parse never propagates over a good one. Sign-in data is in neither
  // settings.json nor CLAUDE.md, and .claude.json is touched only in its mcpServers section.
  // -> [{id, name, how: 'link'|'to-profile'|'to-default'|'deleted-profile'|'deleted-default'|'mcp'|
  //      'conflict'|'invalid'|'kept'|'failed'}]
  syncShared(onlyId, seed) {
    const out = [];
    let baseChanged = false;
    for (const a of this.state.accounts) {
      if (onlyId && a.id !== onlyId) continue;
      // One file failing (locked, unreadable) never stops the rest of this account - the MCP
      // section included (review 2026-12-15) - so each item carries its own guard.
      const item = (name, fn) => {
        try { const r = fn(); if (r && r !== 'same') out.push({ id: a.id, name, how: r }); }
        catch (e) { out.push({ id: a.id, name, how: 'failed' }); }
      };
      // A profile folder that is gone altogether, or both copied files gone at once, is not the
      // user deleting their settings one by one (review 2026-12-15: the folder was rebuilt empty
      // below and "no files" then read as a deletion that propagated back and deleted the
      // default account's files, every other account's too). The baseline for what is missing
      // is reset to "not there", so the default account's copies fill the gap instead; deleting
      // one file on its own still propagates as a deletion.
      const profDir = this.profileDir(a.id);
      const folderGone = !fs.existsSync(profDir);
      const bothGone = SHARED_FILES.every((f) => !fs.existsSync(path.join(profDir, f)));
      // The mirror image (2026-12-15): both copied files gone under the DEFAULT account at
      // once is likewise not a pair of deliberate deletions to propagate into every profile.
      // Reset this profile's baseline to "not there" and its copies fill the default side
      // back in. Judged again for each profile, so once the first has restored the default
      // files the next reconciles normally (and can still conflict, not silently win).
      const defaultBothGone = SHARED_FILES.every((f) => !fs.existsSync(path.join(this.defaultDir(), f)));
      if (defaultBothGone && !bothGone) for (const f of SHARED_FILES) this._setBase(a.id, f, null);
      if (folderGone || bothGone) {
        for (const f of SHARED_FILES) this._setBase(a.id, f, null);
        if (folderGone) for (const k of Object.keys(this.state.sharedBase[a.id] || {})) if (k.startsWith('output-styles/')) this._setBase(a.id, k, null);
      }
      // Missing links are made, but a copied file is not re-copied here: that would resurrect one
      // the user deleted under the profile before _syncFile can see the deletion (2026-12-15).
      try {
        // A copied file (or the output-styles folder) with a remembered fingerprint is not re-linked
        // or re-copied here: its absence may be a deletion _syncFile has to judge first.
        const known = this.state.sharedBase[a.id] || {};
        const skip = new Set(folderGone || bothGone ? [] : SHARED_FILES.filter((f) => f in known));
        if (!folderGone && Object.keys(known).some((k) => k.startsWith('output-styles/'))) skip.add('output-styles');
        for (const m of this._makeProfile(a.id, { copyFiles: false, skip })) if (m.how === 'link') out.push({ id: a.id, name: m.name, how: 'link' });
      } catch (e) { out.push({ id: a.id, name: '', how: 'failed' }); }
      for (const f of SHARED_FILES) item(f, () => this._syncFile(a.id, f, path.join(this.defaultDir(), f), path.join(this.profileDir(a.id), f), seed));
      item('output-styles', () => this._syncDirCopy(a.id, 'output-styles', path.join(this.defaultDir(), 'output-styles'), path.join(this.profileDir(a.id), 'output-styles'), seed));
      item('mcpServers', () => this._syncMcp(a.id));
      // Old board-made backups are swept at the same sync moments, not only when a new
      // backup happens to be made (2026-12-15); a sweep that fails never fails the sync.
      try {
        for (const f of SHARED_FILES) { this._pruneBackups(path.join(this.defaultDir(), f)); this._pruneBackups(path.join(profDir, f)); }
        this._pruneBackups(path.join(profDir, '.claude.json'));
        this._pruneBackupTree(path.join(this.defaultDir(), 'output-styles'));
        this._pruneBackupTree(path.join(profDir, 'output-styles'));
      } catch (e) {}
      if (this._baseDirty) { baseChanged = true; this._baseDirty = false; }
    }
    if (baseChanged) this._save();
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
      if (r.how === 'conflict') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 和預設帳號都改過、內容不一樣，沒有覆蓋任何一邊（設定 →「帳號」有說明怎麼解）');
      else if (r.how === 'invalid') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 有一邊讀不懂（JSON 壞了），沒有同步過去，好的那份沒有被蓋掉');
      else if (r.how === 'failed' || r.how === 'kept') lines.push('「' + nameOf(r.id) + '」的 ' + (r.name || '共用設定') + ' 這次沒同步過去，原檔沒有被動到');
      else if (r.how === 'mcp') lines.push('「' + nameOf(r.id) + '」的 MCP 伺服器已同步');
      else if (r.how === 'to-profile') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 已同步過去');
      else if (r.how === 'to-default') lines.push('預設帳號的 ' + r.name + ' 已同步「' + nameOf(r.id) + '」那份回來');
      else if (r.how === 'deleted-profile') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 已跟著刪掉（刪之前有備份）');
      else if (r.how === 'deleted-default') lines.push('預設帳號的 ' + r.name + ' 已跟著刪掉（刪之前有備份）');
      else if (r.how === 'link') lines.push('「' + nameOf(r.id) + '」的 ' + r.name + ' 已共用（捷徑）');
    }
    if (!lines.length) lines.push(this.state.accounts.length
      ? '帳號設定同步檢查完成：' + this.state.accounts.length + ' 個帳號都跟預設帳號一致'
      : '帳號設定同步檢查完成：只有預設帳號，不用同步');
    return { results, lines };
  }
  _isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; } }
  _fingerprint(file) {
    try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
    catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
  }
  _baseOf(id, name) {
    const mine = this.state.sharedBase[id];
    return mine && Object.prototype.hasOwnProperty.call(mine, name) ? mine[name] : undefined;
  }
  _setBase(id, name, hash) {
    if (!this.state.sharedBase[id]) this.state.sharedBase[id] = {};
    if (this.state.sharedBase[id][name] !== hash) { this.state.sharedBase[id][name] = hash; this._baseDirty = true; }
  }
  // one copied file, two places, against the last sync's fingerprint. A link on either side already
  // shares it, and the fingerprint is dropped so a later unlink starts clean.
  _syncFile(id, name, def, prof, seed) {
    if (this._isLink(def) || this._isLink(prof)) {
      if (this._baseOf(id, name) !== undefined) { delete this.state.sharedBase[id][name]; this._baseDirty = true; }
      return 'same';
    }
    let base = this._baseOf(id, name);
    const dHash = this._fingerprint(def), pHash = this._fingerprint(prof);
    if (base === undefined && seed) base = pHash;   // a profile just made: as it stands is the baseline, the default side fills any gap
    const json = name.endsWith('.json');
    const parses = (file) => { try { JSON.parse(fs.readFileSync(file, 'utf8')); return true; } catch (e) { return false; } };
    const invalidOf = () => (this.state.sharedInvalid[id] || {})[name];
    const setInvalid = (side) => {
      if (!this.state.sharedInvalid[id]) this.state.sharedInvalid[id] = {};
      if (this.state.sharedInvalid[id][name] !== side) { this.state.sharedInvalid[id][name] = side; this._baseDirty = true; }
    };
    const clearInvalid = () => {
      if (invalidOf() !== undefined) { delete this.state.sharedInvalid[id][name]; this._baseDirty = true; }
    };
    if (dHash === pHash) {
      this._setBase(id, name, dHash);
      if (json && dHash !== null && !parses(def)) { setInvalid('both'); return 'invalid'; }   // both the same broken file: said, and fixing either side propagates from here
      clearInvalid();
      return 'same';
    }
    // The broken copy was deleted: restore the good one over the gap, never delete the good one.
    if (json && invalidOf() && (dHash === null) !== (pHash === null)) {
      const goodDef = pHash === null;
      if (parses(goodDef ? def : prof)) {
        this._copyKeepTime(goodDef ? def : prof, goodDef ? prof : def, fs.statSync(goodDef ? def : prof));
        this._setBase(id, name, goodDef ? dHash : pHash);
        clearInvalid();
        return goodDef ? 'to-profile' : 'to-default';
      }
    }
    if (base === undefined) {
      if (json && ((dHash !== null && !parses(def)) || (pHash !== null && !parses(prof)))) { setInvalid(dHash !== null && !parses(def) ? 'default' : 'profile'); return 'invalid'; }
      return 'conflict';   // never synced: differing copies, no evidence which was meant
    }
    const dChanged = dHash !== base, pChanged = pHash !== base;
    if (dChanged && pChanged) {
      if (json && ((dHash !== null && !parses(def)) || (pHash !== null && !parses(prof)))) { setInvalid(dHash !== null && !parses(def) ? 'default' : 'profile'); return 'invalid'; }
      clearInvalid();
      return 'conflict';
    }
    if (!dChanged && !pChanged) return 'same';   // unreachable while the hashes differ, kept for the reader
    const fromDef = dChanged;
    const src = fromDef ? def : prof, dst = fromDef ? prof : def, srcHash = fromDef ? dHash : pHash;
    if (srcHash === null) {   // deleted on the changed side, untouched on the other: the deletion propagates
      this._backup(dst);
      fs.unlinkSync(dst);
      this._setBase(id, name, null);
      return fromDef ? 'deleted-profile' : 'deleted-default';
    }
    if (json && !parses(src)) { setInvalid(fromDef ? 'default' : 'profile'); return 'invalid'; }   // a half-written settings.json never overwrites a good one
    this._backup(dst);
    this._copyKeepTime(src, dst, fs.statSync(src));
    this._setBase(id, name, srcHash);
    clearInvalid();
    return fromDef ? 'to-profile' : 'to-default';
  }
  // the old content before an overwrite or a propagated deletion, beside the file, named
  // <name>.bak-board-<stamp> (review 2026-12-15: a fixed <name>.bak overwrote a backup of the
  // user's own, and a plain .bak-<stamp> is a name the user may already have used themselves -
  // the board's own backups carry -board- so pruning can tell them from anyone else's);
  // a backup that cannot be made stops the overwrite, never the other way round
  _backup(file) {
    if (!fs.existsSync(file)) return;
    const d = new Date(this.now()), p = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    for (let n = 0; ; n++) {
      try { fs.copyFileSync(file, file + '.bak-board-' + stamp + (n ? '-' + n : ''), fs.constants.COPYFILE_EXCL); break; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    try { this._pruneBackups(file); } catch (e) {}   // tidying never undoes a backup just made
  }
  // Board-made backups do not pile up forever (2026-12-15): per file the newest BACKUP_KEEP
  // within BACKUP_KEEP_MS stay, the rest go. Only the board's own
  // <name>.bak-board-YYYYMMDD-HHMMSS shape (with its same-second -N tail) is ever touched - a
  // .bak of the user's own, an older .bak-<stamp> of theirs, or any other suffix is not ours.
  _pruneBackupList(list) {
    const at = (stamp) => new Date(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1, +stamp.slice(6, 8),
      +stamp.slice(9, 11), +stamp.slice(11, 13), +stamp.slice(13, 15)).getTime();
    list.sort((x, y) => y.stamp.localeCompare(x.stamp) || y.n - x.n);
    list.forEach((b, i) => {
      if (i < BACKUP_KEEP && this.now() - at(b.stamp) <= BACKUP_KEEP_MS) return;
      try { fs.unlinkSync(b.file); } catch (e) {}
    });
  }
  _backupOf(dir, name) {
    const m = /^(.+)\.bak-board-(\d{8}-\d{6})(?:-(\d+))?$/.exec(name);
    if (!m) return null;
    const file = path.join(dir, name);
    try { if (!fs.lstatSync(file).isFile()) return null; } catch (e) { return null; }
    return { file, base: m[1], stamp: m[2], n: m[3] ? +m[3] : 0 };
  }
  _pruneBackups(file) {
    const dir = path.dirname(file), base = path.basename(file), list = [];
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      const b = this._backupOf(dir, name);
      if (b && b.base === base) list.push(b);
    }
    this._pruneBackupList(list);
  }
  _pruneBackupTree(dir) {
    const groups = new Map();
    const walk = (d) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const e of entries) {
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.isFile()) {
          const b = this._backupOf(d, e.name);
          if (!b) continue;
          const key = d + '\0' + b.base;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(b);
        }
      }
    };
    walk(dir);
    for (const list of groups.values()) this._pruneBackupList(list);
  }
  // atomic (tmp + rename, as _save does), the destination keeps the source's mtime, and a failure
  // leaves no tmp behind (review 2026-12-15: a locked destination left settings.json.tmp-… files)
  _copyKeepTime(src, dst, st) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = dst + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
    try {
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (x) {}
      throw e;
    }
    try { fs.utimesSync(dst, st.atime, st.mtime); } catch (e) {}
  }
  // output-styles where the junction could not be made and a real folder stands instead: reconcile
  // file by file, three ways as _syncFile does, deletions included. A linked folder needs nothing.
  // Files known from the last sync but gone from both folders are still visited, so a deletion on
  // one side is not mistaken for a file that never existed. -> '' | the worst result seen
  _syncDirCopy(id, rel, def, prof, seed) {
    if (this._isLink(prof) || this._isLink(def)) return '';
    const names = new Set();
    try { for (const n of fs.readdirSync(def)) names.add(n); } catch (e) {}
    try { for (const n of fs.readdirSync(prof)) names.add(n); } catch (e) {}
    for (const key of Object.keys(this.state.sharedBase[id] || {})) {
      if (key.startsWith(rel + '/')) names.add(key.slice(rel.length + 1).split('/')[0]);
    }
    let how = '';
    const rank = { conflict: 4, invalid: 3, failed: 2 };
    for (const n of names) {
      const d = path.join(def, n), p = path.join(prof, n);
      let isDir = false;
      try { isDir = fs.statSync(d).isDirectory(); } catch (e) { try { isDir = fs.statSync(p).isDirectory(); } catch (x) {} }
      let r;
      try { r = isDir ? this._syncDirCopy(id, rel + '/' + n, d, p, seed) : this._syncFile(id, rel + '/' + n, d, p, seed); }
      catch (e) { r = 'failed'; }
      if (r && r !== 'same' && (rank[r] || 1) >= (rank[how] || (how ? 1 : 0))) how = r;
    }
    return how;
  }
  // The user-level MCP servers live in .claude.json (the default account's is ~/.claude.json, a
  // profile's is inside its folder), which is otherwise per-account sign-in state and never shared.
  // Only the top-level mcpServers section is carried over, merged: the default account's entry wins
  // a name clash, a server added under the profile alone is kept (so a deletion in the default
  // account does not propagate - keeping a server is recoverable, silently losing one is not).
  // The profile file is backed up (timestamped) before it changes, written atomically, and an unreadable
  // file on either side is left exactly as it is and said. -> 'same'|'mcp'|'kept'|'invalid'
  _syncMcp(id) {
    const defFile = path.join(this.homeDir, '.claude.json');
    let def = null;
    try { def = JSON.parse(fs.readFileSync(defFile, 'utf8')); }
    catch (e) { if (fs.existsSync(defFile)) return 'invalid'; }
    const servers = def && def.mcpServers && typeof def.mcpServers === 'object' && !Array.isArray(def.mcpServers) ? def.mcpServers : null;
    if (!servers || !Object.keys(servers).length) return 'same';
    const file = path.join(this.profileDir(id), '.claude.json');
    let prof = null, exists = false;
    try { prof = JSON.parse(fs.readFileSync(file, 'utf8')); exists = true; } catch (e) { exists = fs.existsSync(file); }
    if (exists && (!prof || typeof prof !== 'object' || Array.isArray(prof))) return 'kept';   // unreadable: never overwritten
    const mine = prof && prof.mcpServers && typeof prof.mcpServers === 'object' && !Array.isArray(prof.mcpServers) ? prof.mcpServers : {};
    const merged = Object.assign({}, mine, servers);
    if (JSON.stringify(merged) === JSON.stringify(mine)) return 'same';
    if (exists) { try { this._backup(file); } catch (e) { return 'kept'; } }
    const next = Object.assign({}, prof || {}, { mcpServers: merged });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
    // The rewrite keeps the file's own permissions (review 2026-12-15, macOS: a fresh tmp file
    // under the usual umask could let other users of the machine read the MCP keys in it); a
    // file made here starts owner-only for the same reason.
    let mode = 0o600;
    if (exists) { try { mode = fs.statSync(file).mode & 0o777; } catch (e) {} }
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode });
      try { fs.chmodSync(tmp, mode); } catch (e) {}   // writeFile's mode is still masked by umask
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (x) {}
      throw e;
    }
    return 'mcp';
  }
  noteRelay(entry) {
    this.state.relayLog.push(Object.assign({ at: this.now() }, entry));
    this.state.relayLog = this.state.relayLog.slice(-20);
    this._save();
  }
}

module.exports = { Accounts, TURN_PROVIDERS, DEFAULT_ID, SHARED_DIRS, SHARED_FILES, idOk, acctKeyOf, normPlan, planMismatchOf, SNOOZE_RESET_DRIFT_MS };
