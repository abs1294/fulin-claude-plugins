'use strict';
// session-board: one local page for every Claude Code session on this machine.
// A list of sessions on the left, the conversation on the right.
// One process, no dependencies, no database, no build step.
//
// Two kinds of session appear:
//   terminal - running in a terminal window you opened. The board shows its
//              conversation and can bring its window to the front, but cannot
//              type into it.
//   board    - run by the board itself (lib/chat.js). You talk to it here.
// A session can be moved either way; it is never run in both places at once.
//
// The board starts and stops processes, so it is locked down:
//   - listens on 127.0.0.1 only;
//   - every /api call except /api/ping needs the token from
//     ~/.claude/session-board/token (the page gets it from its own URL);
//   - the Host header must be this server's own address, so a web page that
//     rebinds its DNS name to 127.0.0.1 is refused.
// This guards against other web pages in the browser. It is not a sandbox
// against other programs running as the same user: they can read the token file.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { pipeline } = require('stream');
const { execFile, spawn } = require('child_process');
// A file sent as an answer: the file is closed however the sending ends - also when the other side goes away halfway
// (.pipe() leaves the file open then, and on Windows a file left open stays locked).
const sendFile = (rs, res) => pipeline(rs, res, () => {});
// Opening to read without waiting (O_NONBLOCK where the system has it - not on Windows, where there is nothing to wait on).
const OPEN_NOWAIT = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
const S = require('./lib/sessions');
const CmdUse = require('./lib/cmduse');
const { cachedHistory, addrName, regName } = require('./lib/history');
const { Channels, settingsMode, LOG_MAX_ITEMS } = require('./lib/chat');
const W = require('./lib/warroom');
const F = require('./lib/files');
const Locate = require('./lib/locate');
const { sessionStats } = require('./lib/stats');
const { limitFor } = require('./lib/ctxlimit');
const config = require('./lib/config');
const { readQuota, readProviderQuota, waitFor, refreshQuota, refreshProviderQuota, NOT_GATHERED, fileFor: quotaFileFor } = require('./lib/quota');
const { Accounts, planMismatchOf } = require('./lib/accounts');   // the account queue: one paid plan used up, then relay (2026-12-10)
const { AccountLogin } = require('./lib/acctlogin');   // signing an account in from the board (2026-12-13)
const { CodexLogin } = require('./lib/codexlogin');   // signing Codex in from the board (2026-12-14)
const { GeminiLogin } = require('./lib/geminilogin');   // and Gemini (2026-12-26)
const { CopilotLogin } = require('./lib/copilotlogin');   // and Copilot (2026-12-27)
const { AntigravityLogin } = require('./lib/antigravitylogin');   // and Antigravity, the fifth provider (2026-12-27)
// a Google Cloud project ID (not its number): 6-30 of a-z, 0-9 and -, a letter first; an older one may carry its domain first
const GEMINI_PROJECT = /^(?:[a-z0-9.-]+:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const Portability = require('./lib/portability');   // the env of the Claude settings, for the CLIs asked and signed in outside a conversation (cliEnv below)
const { WhoAmI } = require('./lib/whoami');   // who is signed in where: the email and plan shown (2026-12-14)
const Relay = require('./lib/relay');
const Handoff = require('./lib/handoff');   // cross-provider relay: summary + continuation conversation (2026-12-11)
const Codex = require('./lib/codex');   // the second provider: Codex conversations (2026-12-11)
const Copilot = require('./lib/copilot');   // the third provider: Copilot conversations, free plan first (2026-12-11)
const Gemini = require('./lib/gemini');   // the fourth provider: Gemini conversations (2026-12-18)
const Antigravity = require('./lib/antigravity');   // the fifth: Antigravity, Google's CLI `agy` (2026-12-27)
const Assets = require('./lib/assets');   // asset ledger + conversion smoke verification (2026-12-18)
// The one-run-per-turn providers (lib/chat.js TURN_PROVIDERS) and their names:
// every branch that treats them alike asks here, so none falls through a
// ternary into another provider's handling (2026-12-18).
const TURN_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const isTurnProvider = (provider) => TURN_PROVIDERS.includes(provider);
const PROVIDER_WORD = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' };
// The providers the board can run once, headless, outside a conversation (/btw, a prompt hook's judge:
// lib/hookhandlers.js JUDGE_PROVIDERS) and convert Claude's setup for (lib/assets.js PROVIDERS). A turn provider
// that is not one of these is told so when asked for it, never run as another (Antigravity was not one before 0.108.0).
const ONE_RUN_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const NOT_YET = (provider, what) => PROVIDER_WORD[provider] + ' 還不支援' + what;
// (lib/antigravity.js gives no install wording of its own yet: said without a command the board has not checked)
const AGY_INSTALL_HINT = Antigravity.INSTALL_HINT || '這台電腦還沒裝 Antigravity CLI（指令是 agy）。照 Google Antigravity 官方的安裝說明裝好後回看板，到 設定 →「帳號」登入 Antigravity';
// the first page: what this computer has of what the board works with (asked 2026-11-28)
const Setup = require('./lib/setup');
const { Monthly, ymOf } = require('./lib/monthly');
const ProviderUsage = require('./lib/provider-usage');   // the war room's per-provider rows for a month (2026-12-11)
const K = require('./lib/keep');
const autostart = require('./lib/autostart');
const Past = require('./lib/past');
const { InboxService } = require('./lib/inbox');
const Sched = require('./lib/schedule');
const Rule = require('./lib/rule');
const RuleParse = require('./lib/ruleparse');
const Workdays = require('./lib/workdays');
const { Runner } = require('./lib/schedrun');
const { Watchdog, DEFAULTS: WATCH_DEFAULTS } = require('./lib/watchdog');
const Budget = require('./lib/budget');
const Keepalive = require('./lib/keepalive');
const { RESTARTING } = Keepalive;   // (the module's own path: the Keepalive of createServer's deps may be a stand-in)
const { Notices } = require('./lib/notices');
const MachineLib = require('./lib/machine');
const { stripSignatures } = require('./lib/inbox/text');
const Notify = require('./lib/notify');
const Shell = require('./lib/shell');
const Changes = require('./lib/changes');
const Delivered = require('./lib/delivered');
const Aside = require('./lib/aside');
const { Goal2 } = require('./lib/goal2');
const { Decider } = require('./lib/decide');
const Codes = require('./lib/codes');
const Crons = require('./lib/crons');
const Agents = require('./lib/agents');
const Harness = require('./lib/harness');
const Remote = require('./lib/remote');
const TidyLib = require('./lib/tidy');
const VoiceSec = require('./lib/voicesec');
const { AzureVoice } = require('./lib/azurevoice');
const { EdgeVoice } = require('./lib/edgevoice');
const WhisperLib = require('./lib/whisper');
const Vocab = require('./lib/vocab');
const Push = require('./lib/push');
const Plugins = require('./lib/plugins');
const PluginFit = require('./lib/pluginfit');
const CM = require('./lib/claudemd');
const Style = require('./lib/claudestyle');
const SkillWish = require('./lib/skillwish');
const ModelDefault = require('./lib/modeldefault');   // new conversations' model and effort, in Claude Code's settings
const AppTicket = require('./lib/appticket');   // the board as an app on a phone's home screen
const Compactions = require('./lib/compactions');   // what each compaction left: Claude Code's summary, harness's handoff letter
const Rooms = require('./lib/rooms');
const Collab = require('./lib/collab');
const CollabRelay = require('./lib/collabrelay');   // the board's own collaboration messaging tool (2026-12-22)
const AuthRules = require('./lib/authrules');
const AuthJudge = require('./lib/authjudge');
const Digest = require('./lib/digest');
const { LocalWeb } = require('./lib/localweb');
const { SaidIndex } = require('./lib/saidindex');
const RecFill = require('./lib/recfill');
const { Daily, sentByBoard, notYours, TIME_MS: DAILY_MS } = require('./lib/daily');
const { LoadDraw, LOOK_MS, DRAW_MS, TOOLS: DRAW_TOOLS } = require('./lib/loaddraw');
const Rewind = require('./lib/rewind');
const rewinding = new Set();   // the board conversations being carried on from an edited message right now (/api/rewind)
const { Auto, newer } = require('./lib/auto');

const SOURCES_OK = require('./lib/inbox/sources').ids;
const TASK_TAIL = 256 * 1024;   // how much of the end of a background command's output is shown
// What goes from a thread into a conversation. Two kinds of source, two rules
// (the user's, 2026-11-13):
//   mail (gmail)        the whole thread, every message in full, plus Gmail's own
//                       ids: the conversation can then read the original through
//                       the Gmail connector and draft a reply to it, which is how
//                       the user works on mail.
//   chat (teams, slack) only the messages picked by hand (ids). A chat thread
//                       is days of talk; which lines matter is the user's call.
// A size limit remains as a guard, not as the way of choosing: if it is hit,
// the text says what was left out.
const MAIL_TEXT_MAX = 80000, CHAT_TEXT_MAX = 30000;
// att (mail only): what InboxService.attachments() gave, or {error}. Without it nothing is said about attachments.
function inboxThreadText(t, ids, att) {
  const mail = t.source === 'gmail';
  let sigs = 0;
  // A picture pasted into a mail is, in the mail's text, only a mark ("[影像]", "[cid:…]"). Each mark is replaced by
  // where that picture is saved on this computer - by its id when the mark carries one, else by position when the
  // mail has as many marks as pictures. Done before the signatures go, so a logo's mark goes with its signature.
  const MARK = /\[(影像|圖片|圖像|image|cid:[^\]\s]+)\]/gi;
  const inline = (att && att.inline) || [];
  const loose = [];                               // pictures of a mail whose marks could not be matched
  const bodyOf = (m) => {
    if (!mail) return m.body;
    let body = m.body;
    const imgs = inline.filter((x) => 'gmail:' + x.messageId === m.source_msg_id);
    if (imgs.length) {
      const marks = body.match(MARK) || [];
      const byPlace = marks.length === imgs.length;
      let n = 0, placed = 0;
      body = body.replace(MARK, (all, k) => { const im = /^cid:/i.test(k) ? imgs.find((x) => x.cid === k.slice(4)) : byPlace ? imgs[n] : null; n++; if (im) placed++; return im ? '[圖片：' + im.path + ']' : all; });
      if (!placed) loose.push(...imgs);
    }
    const x = stripSignatures(body); sigs += x.removed; return x.text;
  };
  const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const picked = mail ? t.items : t.items.filter((m) => (ids || []).includes(m.id));
  if (!picked.length) return { ok: false, error: mail ? '這串信沒有內容' : '請先勾選要帶入的訊息' };
  const max = mail ? MAIL_TEXT_MAX : CHAT_TEXT_MAX;
  const lines = [];
  let used = 0;
  for (let i = picked.length - 1; i >= 0; i--) {
    const m = picked[i];
    const line = '[' + new Date(m.ts).toLocaleString('zh-TW', { hour12: false }) + '] ' + (m.direction === 'out' ? '我' : m.sender || '對方') + '：\n' + bodyOf(m);
    if (lines.length && used + line.length > max) break;
    lines.unshift(line.length > max ? line.slice(0, max) + '…（太長，後面沒有帶入）' : line); used += line.length;
  }
  const left = picked.length - lines.length;
  const name = (require('./lib/inbox/sources').byId(t.source) || {}).name || t.source;
  const head = [];
  let wanted = [];
  if (mail) {
    const tid = t.thread_id.replace(/^gmail:/, '');
    const lastIn = [...t.items].reverse().find((m) => m.direction === 'in') || t.items[t.items.length - 1];
    head.push('以下是一串 Gmail 信件的全文（共 ' + picked.length + ' 封' + (left ? '；太長，只帶入最近 ' + lines.length + ' 封，其餘請用 Gmail 連接器讀原信' : '') + '）。',
      '主旨：' + (t.subject || ''), '寄件者：' + (t.sender || ''),
      'Gmail 討論串編號（threadId）：' + tid, '最新一封來信的訊息編號（回覆時的 replyToMessageId）：' + String(lastIn.source_msg_id || '').replace(/^gmail:/, ''),
      '需要收件人、副本等原信細節時，請用 Gmail 連接器以上面的編號讀取原信。');
    if (sigs) head.push('信裡的簽名檔（結尾敬語、聯絡資訊、免責聲明）已移除 ' + sigs + ' 處；要看原樣請讀原信。');
    const body = lines.join('\n');
    const shown = inline.filter((x) => body.includes('[圖片：' + x.path + ']'));
    wanted = [...shown, ...loose.filter((x) => x.size > 8192)];   // unplaced ones: not the small ones, which are logos
    if (shown.length) head.push('信裡貼的圖片 ' + shown.length + ' 張已存到這台電腦，位置標在內文裡（[圖片：路徑]），請直接讀取圖檔來看。');
    if (wanted.length > shown.length) { head.push('信裡另有 ' + (wanted.length - shown.length) + ' 張圖片對不上在內文的位置：'); for (const x of wanted.slice(shown.length)) head.push('- ' + x.path); }
    if (att && att.error) head.push('附檔沒有抓到（' + att.error + '）；需要時請用 Gmail 連接器讀原信的附檔。');
    else if (att) {
      if (att.files.length) {
        head.push('附檔 ' + att.files.length + ' 個，已存到這台電腦，可以直接讀取：');
        for (const f of att.files) head.push('- ' + f.path + '（' + size(f.size) + (f.ts ? '，' + new Date(f.ts).toLocaleDateString('zh-TW') + ' 那封信' : '') + '）');
      } else head.push('這串信沒有附檔。');
      for (const k of att.skipped || []) head.push('- 沒有下載：' + k.name + '（' + k.why + '）');
    }
  } else {
    head.push('以下是從 ' + name + ' 對話「' + (t.subject || '') + '」挑出的 ' + picked.length + ' 則訊息' + (left ? '（太長，只帶入最近 ' + lines.length + ' 則）' : '') + '，不是完整對話。');
  }
  return { ok: true, text: [...head, '', ...lines, ''].join('\n'), count: lines.length, left, signatures: sigs, attachments: att && att.files ? att.files.length : 0, attachError: (att && att.error) || '', images: wanted.length, inlineWanted: wanted };
}
// The text of a thread as it is handed over, with the pictures it points at fetched. Never throws for a picture.
async function handOver(inbox, t, ids) {
  const att = await attachmentsOf(inbox, t);
  const x = inboxThreadText(t, ids, att);
  const want = x.inlineWanted || []; delete x.inlineWanted;
  if (x.ok && want.length) {
    let got = 0; try { got = await att.download(want); } catch (e) {}
    if (got < want.length) { x.text = '（信裡的圖片有 ' + (want.length - got) + ' 張沒有下載成功，內文標的路徑上可能沒有檔案）\n' + x.text; x.images = got; }
  }
  return x;
}
// The attachments of a mail thread, for inboxThreadText: never throws.
async function attachmentsOf(inbox, t) {
  if (t.source !== 'gmail') return undefined;
  try { return await inbox.attachments(t.thread_id); } catch (e) { return { error: String(e.message || e).slice(0, 120) }; }
}
// What the SessionEnd hook wrote: Map of sessionId -> {reason, at}. Notes older than a month are removed.
function readEnded(dir = path.join(DATA_DIR, 'ended'), now = Date.now()) {
  const out = new Map();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const p = path.join(dir, n);
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (now - j.at > 30 * 86400000) { fs.unlinkSync(p); continue; }
      if (typeof j.sessionId === 'string' && Number.isFinite(j.at)) out.set(j.sessionId, { reason: String(j.reason || ''), at: j.at });
    } catch (e) {}
  }
  return out;
}
// readEnded for a board that asks every few seconds: a folder of thousands of notes (one per session that ended - most
// started by programs) was read in full on every round, about a second of work every 10 seconds (measured 2026-11-19:
// 12,992 notes, 2.8 s of 30 s). Kept in memory instead: the folder is watched, and only the notes added or rewritten
// since (the hook rewrites a session's note when it ends again) are read. Read in full once an hour all the same - a
// change the watch missed, and the notes over a month old removed.
// The full read is done a little at a time, off to the side: read in one go it held the board for 1.3 s three seconds
// after every start (CPU profile 2026-11-19: readEnded, 12,992 files), long enough for a request to give up waiting.
// Until it is done, what was there before (nothing, the first time) is answered - only "you ended it yourself" waits.
function endedReader(dir = path.join(DATA_DIR, 'ended'), every = 3600000) {
  let all = null, at = 0, watcher = null, loading = null, shut = false;
  const full = (now) => {
    if (loading) return;
    dirty.clear();   // what changes from here on is read again after this
    loading = (async () => {
      const fresh = new Map();
      let names = [];
      try { names = await fs.promises.readdir(dir); } catch (e) {}
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        const p = path.join(dir, n);
        try {
          const j = JSON.parse(await fs.promises.readFile(p, 'utf8'));
          if (now - j.at > 30 * 86400000) { await fs.promises.unlink(p).catch(() => {}); continue; }
          if (typeof j.sessionId === 'string' && Number.isFinite(j.at)) fresh.set(j.sessionId, { reason: String(j.reason || ''), at: j.at });
        } catch (e) {}
      }
      all = fresh; at = now; loading = null;
    })();
  };
  const dirty = new Set();
  const one = (n, now) => {
    const p = path.join(dir, n);
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (now - j.at > 30 * 86400000) { fs.unlinkSync(p); all.delete(j.sessionId); return; }
      if (typeof j.sessionId === 'string' && Number.isFinite(j.at)) all.set(j.sessionId, { reason: String(j.reason || ''), at: j.at });
    } catch (e) { if (!fs.existsSync(p)) all.delete(n.slice(0, -5)); /* removed: forgotten at once; half written: read again when it changes */ }
  };
  const read = (now = Date.now()) => {
    if (!watcher && !shut) {
      try { fs.mkdirSync(dir, { recursive: true }); watcher = fs.watch(dir, (ev, n) => { if (n) dirty.add(String(n)); else at = 0; }); watcher.on('error', () => { watcher = null; at = 0; }); if (watcher.unref) watcher.unref(); } catch (e) { watcher = null; }
    }
    if (!all || !watcher || now - at > every) full(now);
    if (!all) return new Map();
    if (!loading) for (const n of [...dirty]) { dirty.delete(n); if (n.endsWith('.json')) one(n, now); }
    return all;
  };
  read.ready = () => loading || Promise.resolve();   // for tests: the full read under way, if any
  // Closed for good: asked again after this (a round that was already on its way), the folder is read, not watched again.
  // A watch opened again after the board closed was never closed by anyone. With that, a test file that started a second
  // board did not end when its tests had; without it, it does (2026-12-26 - what exactly held the program was not found).
  read.close = () => { shut = true; try { if (watcher) watcher.close(); } catch (e) {} watcher = null; };
  return read;
}

const VERSION = require('./.claude-plugin/plugin.json').version;
const { Lead } = require('./lib/lead'), { BriefGuard } = require('./lib/briefguard'), { AutoCap } = require('./lib/autocap');
// What a web page opened through /api/view may load from its folder: the kinds a page is made of, nothing else. No
// data files (.json, .txt, .csv, .md, .pdf): the page may not fetch (connect-src 'none'), so it could not use them, and
// served they would be readable by anyone holding the address - a page in a project's root has the project under it.
const SITE_TYPES = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const DATA_DIR = path.join(os.homedir(), '.claude', 'session-board');
const TOKEN_FILE = path.join(DATA_DIR, 'token');
const DEFAULT_PORT = 4317;
const HOST = '127.0.0.1';

function getToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (/^[0-9a-f]{48}$/.test(t)) return t;
  } catch (e) {}
  // (no key and no data of the board's: never run on this computer - its first start turns the keep-alive task on, lib/keepalive.js firstStart)
  const neverRun = !fs.existsSync(path.join(DATA_DIR, 'board.db')) && !fs.existsSync(path.join(DATA_DIR, 'channels.json'));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const t = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, t + '\n');
  if (neverRun) require('./lib/keepalive').markNew();
  return t;
}

function portFromArgs(argv) {
  const i = argv.indexOf('--port');
  const v = Number(i >= 0 ? argv[i + 1] : process.env.SESSION_BOARD_PORT);
  return Number.isInteger(v) && v > 0 && v < 65536 ? v : DEFAULT_PORT;
}

// The request came in on the board's own address on this computer (127.0.0.1), not on its Tailscale address - which
// is how another computer reaches it. Told by the address it ARRIVED on: a request this computer sends to its own
// Tailscale address counts as remote too, which is what it is from the page's point of view.
// Through `tailscale serve` (the https address a phone needs for its microphone): Tailscale passes the request on from
// 127.0.0.1, with the device that sent it in x-forwarded-for and its account in tailscale-user-login (measured
// 2026-11-19). Such a request is from that device, not from this computer - checked as one, and never let do what
// happens on this screen. (Those headers are believed only on a connection from this computer itself.)
const LOOPBACK = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const viaServe = (req) => LOOPBACK.test(String(req.socket.remoteAddress || '')) && !!(req.headers['tailscale-user-login'] || req.headers['x-forwarded-for'] || req.headers['tailscale-funnel-request']);
const clientAddr = (req) => (viaServe(req) ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : String(req.socket.remoteAddress || ''));
const isLocal = (req) => !viaServe(req) && LOOPBACK.test(String(req.socket.localAddress || ''));
// By a page on this computer, whichever of its addresses it was opened by (its own https one too): who hears its speakers
const besideIt = (req) => isLocal(req) || Object.values(os.networkInterfaces()).flat().some((i) => i.address === clientAddr(req).replace(/^::ffff:/, ''));

function sameToken(got, token) {
  // Shape first: timingSafeEqual throws when the BYTE lengths differ, which a
  // same-length non-ASCII value would cause (seen as a 500 instead of a 401).
  if (!/^[0-9a-f]{48}$/.test(got) || got.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(token));
}

// Words (JSON, text, an SVG) of a kilobyte or more are packed for a browser that said it takes them packed (res.boardZip,
// set as the request comes in): the list of 156 KB is 41 KB packed, in 2 ms (measured 2026-12-25; over a phone's network
// that is most of the wait). Packed at once, not in the background: what is done right after an answer (the board
// ending itself) finds it already sent. A long one is packed lightly, and one over ZIP_MOST is sent as it is: packing
// holds the board while it runs (5 MB of what does not pack - pictures as text - took 122 ms for a quarter off).
const ZIP_LEAST = 1024, ZIP_LIGHT = 400000, ZIP_MOST = 1500000;   // (under LEAST: not packed; over LIGHT: packed lightly)
const ZIP_TYPES = /^(application\/(json|manifest\+json)|text\/|image\/svg)/;
function send(res, code, body, type = 'application/json; charset=utf-8') {
  let data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const head = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  if (res.boardZip && ZIP_TYPES.test(type)) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    if (raw.length >= ZIP_LEAST && raw.length <= ZIP_MOST) { try { data = zlib.gzipSync(raw, { level: raw.length > ZIP_LIGHT ? 1 : 4 }); head['Content-Encoding'] = 'gzip'; head.Vary = 'Accept-Encoding'; } catch (e) { data = raw; } }
  }
  res.writeHead(code, head);
  res.end(data);
}

// The list of conversations, asked for with the mark of the one the page has (x-list-have): the conversations that are
// not as they were in that one are sent, and the order when it is another; the page puts the rest back from what it has
// (public/index.html, listMerge). Between two polls 1 to 4 of 97 had changed (measured 2026-12-25): 6 to 10 KB in place of
// 120. A mark not known here (the board restarted, a tab left for long) is answered with the whole list.
function listDeltas(keep = 12) {
  const seen = new Map();   // mark -> { ids, text: sessionId -> that conversation as JSON }
  return (whole, have) => {
    const ids = [], text = new Map();
    for (const s of whole.sessions) { ids.push(s.sessionId); text.set(s.sessionId, JSON.stringify(s)); }
    const h = crypto.createHash('sha1'); for (const id of ids) h.update(text.get(id)).update('\n');
    const tag = h.digest('hex').slice(0, 16), base = have ? seen.get(have) : null;
    seen.delete(tag); seen.set(tag, { ids, text });
    while (seen.size > keep) seen.delete(seen.keys().next().value);
    if (!base) return Object.assign({}, whole, { listTag: tag });
    const same = base.ids.length === ids.length && ids.every((id, i) => id === base.ids[i]);
    return Object.assign({}, whole, { sessions: whole.sessions.filter((s) => base.text.get(s.sessionId) !== text.get(s.sessionId)), listTag: tag, listBase: have }, same ? {} : { listOrder: ids });
  };
}

// The page, with a policy that lets only its own script run. The script tag is given a number made for this one
// response, and the policy names that number: a script that got into the page some other way (text of a
// conversation, a file name, a mail) has no such number and is not run. Nothing is loaded from elsewhere; a
// request may go to this board, and to an https address only to fetch a picture that was pasted as an address.
function sendPage(res, html) {
  const nonce = crypto.randomBytes(18).toString('base64');
  const body = String(html).replace('<script>', '<script nonce="' + nonce + '">');
  const csp = ["default-src 'none'", "script-src 'nonce-" + nonce + "'", "style-src 'unsafe-inline'", "img-src 'self' data: blob:", "connect-src 'self' https: data:", "frame-src blob: 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "manifest-src 'self'", "worker-src 'self'", "media-src blob:"].join('; ');
  const head = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': csp, 'X-Frame-Options': 'DENY' };
  if (!res.boardZip) { res.writeHead(200, head); return res.end(body); }
  // Packed for a browser that takes it packed: 1.7 MB is 560 KB then (measured 2026-12-25). Packed anew for each answer -
  // the number above is in it - and off the board's own thread (27 ms each time, on it, would hold every conversation
  // for that long). Could not be packed: sent as it is.
  const raw = Buffer.from(body, 'utf8');
  zlib.gzip(raw, { level: 4 }, (err, packed) => {
    if (res.writableEnded || res.destroyed) return;
    if (err) { res.writeHead(200, head); return res.end(raw); }
    res.writeHead(200, Object.assign(head, { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }));
    res.end(packed);
  });
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const parts = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('body too large')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// macOS: the same things done with the Mac's own tools (lib/mac.js). Everything below picks its way by this.
const MAC = process.platform === 'darwin';
const Mac = MAC ? require('./lib/mac') : null;

function powershell(script, args, timeout) {
  return new Promise((resolve) => {
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'scripts', script), ...args],
      { timeout, windowsHide: true },
      (err, stdout) => resolve({ err, line: String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '' }));
  });
}

// where to look for a file too big to upload: the user's own folders, also where Windows has them moved (another drive)
// (only where Windows has them is kept a while - PowerShell takes a second; which of them are there is looked at each time)
let knownAt = null;
async function locateRoots() {
  if (!knownAt || Date.now() - knownAt.t > 10 * 60000) {
    let extra = [];
    if (!MAC && process.platform === 'win32') { const r = await powershell('known-folders.ps1', [], 10000); try { const j = JSON.parse(r.line); if (Array.isArray(j)) extra = j.filter((x) => typeof x === 'string'); } catch (e) {} }
    knownAt = { t: Date.now(), extra };
  }
  return Locate.roots(knownAt.extra);
}

const HELD_MS = 10 * 60000;   // a page still holding pictures says so every minute (one in the background: every few)
// why a window is still there after its session ended, in words
function leftNote(r, mac = MAC) {
  if (r.state === 'closed') return '終端機視窗裡還有其他分頁，Windows Terminal 會問你要不要一起關';
  if (!mac) return r.state === 'miss' ? '找不到它的終端機視窗，所以沒有關視窗' : '終端機視窗沒有關成功，請自己關';
  return r.why === 'tabs' ? '那個 Terminal 視窗還有其他分頁，所以留著' : r.why === 'busy' ? '那個分頁還有別的程式在跑，所以留著' : r.why === 'gone' ? '那個 Terminal 分頁已經不在了'
    : r.why === 'error' ? 'macOS 沒有讓看板控制 Terminal（系統設定 → 隱私權與安全性 → 自動化），視窗請自己關' : '原本的視窗請自己關（它不是開在內建的 Terminal，或 macOS 還沒允許看板控制 Terminal）';
}
async function closeWindow(hwnd) {
  if (MAC) return Mac.closeWindow(hwnd);
  const r = await powershell('focus-window.ps1', ['-Mode', 'close', '-Hwnd', String(hwnd)], 15000);
  try { return JSON.parse(r.line); } catch (e) { return { state: 'error', error: 'no result' }; }
}

// mode: 'focus' brings the window to the front; 'find' only reports its handle.
// pid: the window is looked up through that process's console first (both modes); titles are then only the fallback.
async function focusWindow(titles, mode = 'focus', pid = 0) {
  // a Mac: the Terminal tab of that process (found by its tty)
  if (MAC) return mode === 'find' ? Mac.find(pid) : Mac.focus(pid);
  const payload = Buffer.from(JSON.stringify({ titles: titles || [] }), 'utf8').toString('base64');
  const r = await powershell('focus-window.ps1', ['-Payload', payload, '-Mode', mode].concat(pid ? ['-ProcId', String(pid)] : []), 15000);
  try { return JSON.parse(r.line); }
  catch (e) { return { state: 'error', error: r.err ? String(r.err.message).slice(0, 200) : 'no result from focus script' }; }
}

async function pickFolder() {
  if (MAC) return Mac.pickFolder('選擇要開新對話的資料夾', config.load().pickerStartDir || '');
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const args = ['-TitleB64', b64('選擇要開新對話的資料夾')];
  const start = config.load().pickerStartDir;   // read each time: a changed setting needs no restart
  if (start) args.push('-StartB64', b64(start));
  const r = await powershell('pick-folder.ps1', args, 5 * 60 * 1000);
  try { return Buffer.from(r.line, 'base64').toString('utf8'); } catch (e) { return ''; }
}

// Windows Terminal arguments that open one conversation in a new window.
// A conversation nothing was ever said in has no transcript, and
// `claude --resume <id>` then exits with "No conversation found with session
// ID" (hit 2026-11-12 by moving a brand-new conversation to the terminal). So
// such a conversation is started fresh under the same id instead of resumed.
//
// The command is put in a small .cmd file and the window is started without
// the board's own "inside a Claude session" variables; lib/keep.js says why.
// cmd /k, not /c: the window stays when claude exits, like a window the user
// opened by hand.
function terminalArgs(sid, cwd, hasTranscript, command, dir = path.join(DATA_DIR, 'launch'), prompt = '', naming = null) {
  command = command || 'claude';
  if (naming && naming.bypass && !/--dangerously-skip-permissions/.test(command)) command += ' --dangerously-skip-permissions';
  // its fixed name goes with it (lib/codes.js), and no other session's
  if (naming) command = K.withName(command, Collab.safeName(naming.code), naming.known);
  if (MAC) return { mac: Mac.writeLauncher(dir, cwd, sid, command, hasTranscript, prompt) };   // a .command file Terminal opens
  return ['-w', 'new', '-d', cwd, 'cmd', '/k', K.writeLauncher(dir, sid, command, hasTranscript, prompt)];
}
// What a session that was cut off is told when it is opened again.
const CONTINUE_PROMPT = '（看板自動送出）這個 session 上次是在工作進行到一半時被中斷的（電腦關機、重開機或程序被結束）。請先確認剛才做到哪裡，再接著把被中斷的工作做完。';
// No windowsHide: it is passed on as "start hidden", and the new terminal
// window then exists but cannot be seen (measured 2026-11-12).
// a page of claude.ai (lib/chat.js onArtifact), in this computer's own browser
function openUrl(url) {
  if (!/^https:\/\/claude\.ai\/[\w\/-]+$/.test(url)) return;
  const [bin, args] = MAC ? ['open', [url]] : process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}
// The CLAUDE_CONFIG_DIR the board was started with: the board's own env follows the account in use
// (createServer, useAccount), and is put back to this for the default account - and for a terminal
// window, which stays the account it always was (a terminal session is yours, not relayed; on a Mac,
// Terminal never took the board's env anyway). (review 2026-12-10)
// One of the board's own account folders is never the default account's (2026-12-23): a board started again from one of
// its conversations, or by itself, while another account was in use inherited that account's folder - and "the default
// account" was then that account: its email shown, and everything the board started for the default account run under
// it. Such a value is what a board before this one set, not the user's. A folder of the user's own is kept.
function bootConfigDir(dir, dataDir) {
  if (!dir) return undefined;
  // the accounts folder itself, or anything under it, is the board's own -
  // never the default account's (review 2026-12-24: the folder itself
  // slipped through, and a Mac path differing in case or through a link
  // was not recognised). Compared by real path where it exists, folded
  // where the filesystem folds (Windows, and Mac's default volume).
  const real = (x) => {   // the nearest part that exists, resolved, the rest appended
    let at = path.resolve(x); const rest = [];
    for (;;) { try { return path.join(fs.realpathSync.native(at), ...rest.reverse()); }
      catch (e) { const up = path.dirname(at); if (up === at) return path.resolve(x); rest.push(path.basename(at)); at = up; } }
  };
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);   // Mac: realpath already gives the true case; folding would misjudge a case-sensitive volume
  const base = fold(real(path.join(dataDir, 'accounts'))), at = fold(real(dir));
  const rel = path.relative(base, at);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) ? undefined : dir;
}
// SESSION_BOARD_KEEP_BOOT_CONFIG=1: the user pointed CLAUDE_CONFIG_DIR at
// a board account folder on purpose and wants it kept as the default
// (review 2026-12-24: it was silently cleared and the default changed)
const BOOT_CONFIG_ASKED = process.env.CLAUDE_CONFIG_DIR;
const BOOT_CONFIG_KEPT = process.env.SESSION_BOARD_KEEP_BOOT_CONFIG === '1';
delete process.env.SESSION_BOARD_KEEP_BOOT_CONFIG;   // not inherited by a board started from a conversation (red-blue 2026-12-24)
const BOOT_CONFIG_DIR = BOOT_CONFIG_KEPT ? (process.env.CLAUDE_CONFIG_DIR || undefined) : bootConfigDir(process.env.CLAUDE_CONFIG_DIR, DATA_DIR);
const BOOT_CONFIG_DROPPED = !BOOT_CONFIG_KEPT && !!process.env.CLAUDE_CONFIG_DIR && BOOT_CONFIG_DIR === undefined;
if (BOOT_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR;
function withBootConfig(env) { const out = Object.assign({}, env); if (BOOT_CONFIG_DIR === undefined) delete out.CLAUDE_CONFIG_DIR; else out.CLAUDE_CONFIG_DIR = BOOT_CONFIG_DIR; return out; }
// What a board process is started with: by scripts/start.js, which loads this file (and so had both settings taken out of
// its own env, above), and by the board restarting itself through start.js. The folder is the one asked for at the start,
// never the account in use now; kept on purpose, it stays marked so. One that is let go is still handed on, so that the
// board can say so (the boot-config notice) - unless this runs in a Claude Code conversation: there it is the account
// that conversation runs under, asked for by nobody. The same (asked false) when a board from before 0.104.1 restarts:
// it hands on the account in use. (PR #60 review)
function boardEnv(env, asked = true) {
  const out = withBootConfig(env);
  if (BOOT_CONFIG_KEPT) out.SESSION_BOARD_KEEP_BOOT_CONFIG = '1';
  else if (BOOT_CONFIG_DROPPED && asked && !env.CLAUDECODE) out.CLAUDE_CONFIG_DIR = BOOT_CONFIG_ASKED;
  return out;
}
function openTerminal(args) {
  if (args && args.mac) return Mac.openTerminal(args.mac);
  spawn('wt.exe', args, { detached: true, stdio: 'ignore', env: withBootConfig(K.cleanEnv(process.env)) }).on('error', () => {}).unref();
}

async function commandLines(pids) {
  if (MAC) return Mac.commandLines(pids);
  const r = await powershell('proc-cmdline.ps1', ['-Pids', pids.join(',')], 20000);
  try { return JSON.parse(Buffer.from(r.line, 'base64').toString('utf8')); } catch (e) { return {}; }
}

// every process of this computer, with what it uses (lib/machine.js)
async function procTable() {
  const cores = Math.max(1, os.cpus().length);
  if (MAC) return MachineLib.fromPs(await Mac.procTable(), cores);
  if (process.platform !== 'win32') return [];
  return MachineLib.fromWindows((await powershell('top-procs.ps1', [], 30000)).line, cores);
}

async function convertOffice(src, dst) {
  if (MAC) return Mac.convertOffice(src, dst);
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const r = await powershell('office-to-pdf.ps1', ['-InB64', b64(src), '-OutB64', b64(dst)], 120000);
  try { return JSON.parse(r.line); }
  catch (e) { return { ok: false, error: r.err ? 'Office 沒有在時限內完成轉換' : 'Office 沒有回應' }; }
}

const isDir = (p) => { try { return typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isDirectory(); } catch (e) { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Everything the server does outside its own process. A test hands in its own (deps.out) so that no window is opened,
// no program started, nothing written to the registry and no process ended while the routes are exercised.
const REAL_OUT = { openUrl, focusWindow, closeWindow, pickFolder, openTerminal, powershell, convertOffice, procTable, spawn, autostart, Keepalive, Notify,
  kill: (pid) => process.kill(pid), exit: (code) => process.exit(code), gitRun: execFile, btw: (sid, cwd, question, by) => by && by.provider ? Aside.askLog(by.provider, cwd, by.log, question, { env: K.cleanEnv(process.env) }) : Aside.ask(sid, cwd, question, { env: K.cleanEnv(process.env) }), explain: (cwd, prompt, o) => Aside.explain(cwd, prompt, Object.assign({ env: K.cleanEnv(process.env) }, o)), wishRun: (args, cwd, prompt, o) => Aside.runWith(args, cwd, prompt, Object.assign({ env: K.cleanEnv(process.env) }, o)), pluginInstall: (folder, items) => PluginFit.apply(folder, items), shell: (command, cwd) => Shell.run(command, cwd) };

// The next steps a conversation can be given from the board: a plugin's own command, sent into it. Offered only when
// that plugin is installed for the folder (or for the whole user); which ones fit the turn just ended is decided by
// the page (it knows what the turn did).
const NEXT = [
  { key: 'commit', plugin: 'git-commit', cmd: '/git-commit:git-commit' },
  { key: 'review', plugin: 'red-blue-review', cmd: '/red-blue-review:red-blue-review' },
  { key: 'qa', plugin: 'qa-webwright', cmd: '/qa-webwright:qa-run' },
  { key: 'deliver', plugin: 'deliver-report', cmd: '/deliver-report:deliver-report' },
  { key: 'goal', plugin: 'goal2', cmd: '/goal2:goal', min: '0.6.0' },   // bare: goal2 0.6.0 takes the goal from the conversation itself
];
const installedFor = (inst, plugin, folder) => {
  const x = inst[plugin]; if (!x || !folder) return false;
  const f = path.normalize(folder).toLowerCase();
  return x.installs.some((i) => i.scope === 'user' || (i.project && (f === path.normalize(i.project).toLowerCase() || f.startsWith(path.normalize(i.project).toLowerCase() + path.sep))));
};
const vAtLeast = (v, min) => !min || String(v || '').localeCompare(min, undefined, { numeric: true }) >= 0;
// The steps offered for a folder, from what is installed ({name: {newest, installs}}).
const nextSteps = (inst, folder) => NEXT.filter((n) => installedFor(inst, n.plugin, folder) && vAtLeast(inst[n.plugin].newest, n.min)).map((n) => ({ key: n.key, cmd: n.cmd }));

function createServer(token, port, deps = {}) {
  // eslint-disable-next-line no-shadow
  const { openUrl: openWeb, focusWindow, closeWindow, pickFolder, openTerminal, powershell, convertOffice, procTable: osProcs, spawn, autostart, Keepalive, Notify, kill: osKill, exit: osExit, shell: runShell, gitRun, btw: askAside, explain: explainAside, wishRun, pluginInstall } = Object.assign({}, REAL_OUT, deps.out);
  // Whether the keep-alive task and the notification click are set up: asked of Windows (schtasks.exe, reg.exe - each run
  // to its end before the board answers anything else: about 50 and 33 ms, measured 2026-12-24) once a minute, not for
  // every /api/config - an open page asks that each minute, the settings page each time it opens. Asked again at once
  // after their switch is pressed (setupForget): the settings page opened again says them as they are now.
  const setupSeen = { keep: null, click: null };
  const seenFor = (k, read) => { const c = setupSeen[k], now = Date.now(); if (c && now - c.at < 60000) return c.v; const v = read(); setupSeen[k] = { at: now, v }; return v; };
  const keepOn = () => seenFor('keep', () => Keepalive.isOn()), clickSet = () => seenFor('click', () => Notify.isRegistered());
  const setupForget = () => { setupSeen.keep = null; setupSeen.click = null; };
  const allowedHosts = new Set([`${HOST}:${port}`, `localhost:${port}`]);
  // Who may talk to the board at all: this computer, and - when reaching it through Tailscale is switched on - only the
  // devices of your own Tailscale account (lib/remote.js). Checked before anything else, the key after it.
  const gate = deps.gate || new Remote.Gate();
  // the mic's 自動排版: one Claude kept running while it is used (lib/tidy.js)
  const tidy = deps.tidy || new TidyLib.Tidy();
  // (settings read when used: PREFS is defined below)
  const whisper = deps.whisper || new WhisperLib.LocalWhisper({ settings: () => ({ model: pref('whisperModel'), precision: pref('whisperPrecision'), idleMin: pref('whisperIdleMin') }) });
  // The secretary called by name (lib/voicesec.js): the ear that waits for the name (lib/nameear.js) costs next to
  // nothing; the Whisper that writes out what you then say is started once called, on the graphics card if there is one
  // (whatever the mic's setting is), and gone 5 minutes after the last thing said
  const nameEar = deps.nameEar || new (require('./lib/nameear').NameEar)();
  const secPages = new Map();   // the pages that listen for the secretary's name -> when last heard of
  const askEar = deps.askEar || new WhisperLib.LocalWhisper({ settings: () => ({ model: 'small', precision: 'int8', idleMin: 5 }) });
  let voiceSec = deps.voiceSec || null;
  const voiceSecretary = () => {
    if (voiceSec) return voiceSec;
    const L = require('./lib/line');
    voiceSec = new VoiceSec.VoiceSecretary({ board: L._boardApi(port, token), ask: L._claudeAsk() });
    // what it handed out is looked after, one at a time with what you say to it
    if (!deps.noTimers) { let busy = false; const t = setInterval(() => { if (busy) return; busy = true; voiceSec.queue = voiceSec.queue.then(() => voiceSec.follow()).catch(() => {}).then(() => { busy = false; }); }, 8000); if (t.unref) t.unref(); }
    return voiceSec;
  };
  // where the mic's own words come from besides you: this board's conversations' titles and folders (lib/vocab.js autoTerms)
  // The mic's words are a project's (lib/vocab.js; asked 2026-11-22, not one set for every folder): the folder of the
  // conversation (sid), or a folder given that the board knows. Its own words come from that folder's conversations only.
  // -> {cwd, file ('' when there is no folder: nothing kept, nothing given), sources}
  const vocabOf = (o) => {
    let cwd = '';
    try {
      if (o && typeof o.sid === 'string' && o.sid) { const x = sessions().find((y) => y.sessionId === o.sid.slice(0, 80)); const c = channels.get(o.sid.slice(0, 80)); cwd = (x && x.cwd) || (c && c.cwd) || ''; }
      if (!cwd && o && typeof o.cwd === 'string' && o.cwd && knownFolder(o.cwd)) cwd = o.cwd;
    } catch (e) { cwd = ''; }
    const sources = !cwd ? [] : sessions().filter((x) => x.cwd && fitKey(String(x.cwd)) === fitKey(cwd)).flatMap((x) => [S.ownTitle(x), x.folder]).concat([path.basename(cwd)]);
    return { cwd, file: Vocab.fileFor(cwd), sources };
  };
  // your OpenAI API key, for the transcription (settings page); kept in this computer's board folder, never shown back
  const OPENAI_FILE = path.join(DATA_DIR, 'openai.json');
  const openaiKey = () => { try { return String(JSON.parse(fs.readFileSync(OPENAI_FILE, 'utf8')).apiKey || '').trim(); } catch (e) { return ''; } };
  // the secretary's voice from Microsoft's speech service (lib/azurevoice.js): its key is kept as the one above is
  const azureVoice = new AzureVoice(path.join(DATA_DIR, 'azure-speech.json'), { fetch: deps.fetch });
  // the same voices with no key, out of this computer's own speakers, by the Edge that is on it (lib/edgevoice.js)
  const edgeVoice = deps.edgeVoice || new EdgeVoice(path.join(DATA_DIR, 'edge-voice'));
  // the https address tailscale serve gives this board ('' none), asked at most once a minute
  let served = { at: 0, url: '' };
  const httpsUrl = async () => { if (Date.now() - served.at > 60000) served = { at: Date.now(), url: await (deps.servedUrl || Remote.servedUrl)(port) }; return served.url; };
  let remote = null;   // {server, ip, name} while the board also listens on this computer's Tailscale address
  const pageFile = path.join(__dirname, 'public', 'index.html');
  const page = () => fs.readFileSync(pageFile);
  // The page as it is sent: lib/bypass.js put where /* lib/bypass.js */ stands, so the page and the board's list tell a
  // refused step done another way by the one same code, not a copy each (asked 2026-12-11)
  const bypassFile = deps.bypassFile || path.join(__dirname, 'lib', 'bypass.js');   // (deps: a test's, to see the page sent without it)
  // (not there or not readable - an update half done: the page is still sent, without it - its bar then never hides a
  // refusal as done another way, the safe side, rather than no page at all; review 2026-12-11)
  const pageHtml = () => page().toString('utf8').replace('/* lib/bypass.js */', () => { try { return fs.readFileSync(bypassFile, 'utf8'); } catch (e) { return ''; } });
  // (what lib/bypass.js puts in the page as read - read, not only looked at: one gone unreadable changes the tag too,
  // so an open page is told there is a newer one; review 2026-12-11. A small file: read on each look is cheap)
  const bypassTag = () => { try { return crypto.createHash('sha256').update(fs.readFileSync(bypassFile)).digest('hex').slice(0, 16); } catch (e) { return 'none'; } };
  const pageTag = () => { let t = VERSION; try { const st = fs.statSync(pageFile); t += ':' + st.size + ':' + Math.round(st.mtimeMs); } catch (e) {} return t + ':' + bypassTag(); };
  // The account queue (lib/accounts.js): quota figures are cc-statusline's, read per profile; the board
  // only decides which account a conversation process is started under.
  // Whether a provider CLI is installed: the search (lib/pluginfit.js findOnPath, through
  // lib/codex.js findBin) is itself cached a minute, so installing it mid-session just starts
  // working - the server's own cached wrapper around it went (2026-12-11, one cache, not two).
  const codexBin = deps.codexBin || (() => Codex.findCodex());
  const copilotBin = deps.copilotBin || (() => Copilot.findCopilot());
  const geminiBin = deps.geminiBin || (() => Gemini.findGemini());
  const agyBin = deps.agyBin || (() => Antigravity.findAgy());
  // Where a turn provider's CLI is ('' / null: not on this computer), each provider named: one not named here has
  // no CLI - it is never looked for under another provider's name (2026-12-27: 'not codex, not copilot' meant Gemini's)
  const binFor = (provider) => (provider === 'codex' ? codexBin() : provider === 'copilot' ? copilotBin() : provider === 'gemini' ? geminiBin() : provider === 'antigravity' ? agyBin() : '');
  const installHintFor = (provider) => (provider === 'codex' ? Codex.INSTALL_HINT : provider === 'copilot' ? Copilot.INSTALL_HINT : provider === 'gemini' ? Gemini.INSTALL_HINT : provider === 'antigravity' ? AGY_INSTALL_HINT : '');
  // Who a new conversation with nothing to follow runs on: the relay queue's current item (2026-12-11). One sitting on a
  // CLI that is not installed falls back to Claude, and says which it fell back from. Shared by /api/new and the ones the
  // board opens by itself - a schedule on a folder, the inbox, the automatic health check (2026-12-22: those three were
  // always Claude while the page's own entries followed the queue). -> {provider: '' (Claude) | 'codex' | ..., fallbackFrom}
  const queueProvider = () => {
    const q = accounts.defaultProvider(), provider = isTurnProvider(q) ? q : '';
    // a queue sitting on a provider this build does not know (its file is cleaned of those when read, so only a queue
    // changed under a running board gets here): Claude opens, and it is said - as for a CLI that is not installed
    if (!provider && q && q !== 'claude') return { provider: '', fallbackFrom: q };
    return provider && !binFor(provider) ? { provider: '', fallbackFrom: provider } : { provider, fallbackFrom: '' };
  };
  const accounts = deps.accounts || new Accounts(path.join(DATA_DIR, 'accounts.json'), {
    dataDir: DATA_DIR,
    // the profile folder is accounts.profileDir's to name, not re-spelled here (2026-12-11); the
    // closure reads `accounts` only once it exists - the constructor never asks for quota
    quotaOf: (a) => readQuota(quotaFileFor(a && a.id !== 'default' ? accounts.profileDir(a.id) : '')),
    codexInstalled: () => !!codexBin(),   // a Codex queue item is usable only with the CLI there (2026-12-11)
    copilotInstalled: () => !!copilotBin(),   // and a Copilot item likewise
    geminiInstalled: () => !!geminiBin(),   // and a Gemini item likewise (2026-12-18)
    agyInstalled: () => !!agyBin(),   // and Antigravity's (2026-12-27)
    providerQuotaOf: (id) => readProviderQuota(id),   // gathered by cc-statusline's provider modules (2026-12-19)
    // a Codex known to be signed out is not relayed to (2026-12-14); `who` is made below - asked later only
    codexSignedIn: () => { const w = who.codex(); return w ? !!w.loggedIn : null; },
    geminiSignedIn: () => { const w = geminiWho(); return w ? !!w.loggedIn : null; },   // and Gemini (2026-12-26; geminiWho below: not asked on every look)
    copilotSignedIn: () => { const w = copilotWho(); return w ? !!w.loggedIn : null; },   // and Copilot (2026-12-27; copilotWho below: not asked on every look either)
    antigravitySignedIn: () => { const w = antigravityWho(); return w ? !!w.loggedIn : null; },   // and Antigravity (2026-12-27; antigravityWho below, as Copilot's)
    // (and the conversations kept running for a schedule are taken over now, not at the next look a minute later - lib/chat.js _reap)
    onSwitch: (e) => { useAccount(e); try { channels._reap(); } catch (x) {} },
  });
  // The board's own env follows the Claude account in use, so every other Claude it starts (btw, 說明,
  // decisions, triage, LINE, 整理, plugin fit, the rule parser...) runs under it too - not only the
  // conversations (review 2026-12-10: after a relay they kept using the account just used up). The
  // default account: what the board was started with, put back.
  function useAccount(e) {
    if (deps.accounts) return;
    if (e && e.configDir) process.env.CLAUDE_CONFIG_DIR = e.configDir;
    else if (BOOT_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = BOOT_CONFIG_DIR;
  }
  useAccount(accounts.envFor());
  // signing a Claude account in from the board (lib/acctlogin.js, 2026-12-13): no terminal, no command to copy
  const acctLogin = deps.acctLogin || new AccountLogin({
    accounts, bin: process.env.SESSION_BOARD_CLAUDE || 'claude',
    plan: (bin, args) => Codex.spawnPlan(Codex.findBin(bin) || bin, args),   // (a .cmd, where npm put it: through cmd.exe)
    env: () => K.cleanEnv(process.env),
    defaultEnv: () => withBootConfig(K.cleanEnv(process.env)),
    onSignedIn: (dir) => who.forgetClaude(dir),
  });
  // who is signed in: each Claude account's email and plan, and Codex's (lib/whoami.js) - asked of the CLIs
  // themselves, kept a few minutes. The default account is asked in the env the board started with ('').
  // What Codex / Copilot / Gemini / Antigravity are asked in, and signed in from the board in: what their conversations start with
  // (the board's environment and the env of the personal Claude settings - lib/portability.js cliEnv), so the answer
  // is about the CLI the conversations will run. (channels is made further down: only read when a CLI is started.)
  const cliEnv = (provider) => { let home = os.homedir(); try { home = channels.homeDir || home; } catch (e) {} return Portability.cliEnv(home, provider); };
  // (tests, noTimers: nothing is asked of the CLIs of the machine running them unless a who is handed in)
  const who = deps.who || (deps.noTimers ? { claude: () => null, codex: () => null, gemini: () => null, copilot: () => null, antigravity: () => null, settle: () => Promise.resolve(), forget() {}, forgetClaude() {} } : null) || new WhoAmI({
    claudeStatus: (dir) => acctLogin.status(dir),
    codexBin: () => codexBin(), codexEnv: () => cliEnv('codex'), spawnPlan: (bin, args) => Codex.spawnPlan(bin, args),
    geminiBin: () => geminiBin(), geminiEnv: () => geminiEnv(),
    copilotBin: () => copilotBin(), copilotEnv: () => cliEnv('copilot'),
    agyBin: () => agyBin(), antigravityEnv: () => cliEnv('antigravity'),
  });
  // signing Codex in from the board (lib/codexlogin.js, 2026-12-14): Codex's device code, typed on any device
  const cxLogin = deps.cxLogin || new CodexLogin({
    codexBin: () => codexBin(), spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => cliEnv('codex'),
  });
  // signing Gemini in from the board (lib/geminilogin.js, 2026-12-26): Google's page gives a code, pasted on any device.
  // The Google Cloud project a company / Code Assist account needs is a pref (geminiProject), handed to every Gemini
  // the board starts - the sign-in, the look at whether it is signed in, and the conversations (lib/chat.js).
  const geminiEnv = () => { const env = cliEnv('gemini'); let id = ''; try { id = pref('geminiProject'); } catch (e) {} return id && !env.GOOGLE_CLOUD_PROJECT && !env.GOOGLE_CLOUD_PROJECT_ID ? Object.assign({}, env, { GOOGLE_CLOUD_PROJECT: id }) : env; };
  const gmLogin = deps.gmLogin || new GeminiLogin({
    geminiBin: () => geminiBin(), spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => geminiEnv(), cwd: () => os.homedir(),
  });
  // signing Copilot in from the board (lib/copilotlogin.js, 2026-12-27): GitHub's device code, typed on any device
  const cpLogin = deps.cpLogin || new CopilotLogin({
    copilotBin: () => copilotBin(), spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => cliEnv('copilot'),
  });
  // signing Antigravity in from the board (lib/antigravitylogin.js, 2026-12-27): `agy login --no-browser` - Google's page
  // gives a code, pasted on any device; agy may then ask which plan (one: answered there; more: chosen on the page)
  const agLogin = deps.agLogin || new AntigravityLogin({
    agyBin: () => agyBin(), spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => cliEnv('antigravity'), cwd: () => os.homedir(),   // (what its conversations start with, as the others' sign-ins)
  });
  // Adding a Codex / Copilot / Gemini / Antigravity plan is signing it in (asked 2026-12-13 for every kind; Codex and Gemini caught up
  // 2026-12-26, Copilot and Antigravity 2026-12-27):
  // login 'start' may carry add {accountId} - the plan to put at the end of the queue once that sign-in has ended
  // well. Cancelled or failed: nothing is added. What came of it rides on the job's view (added / addError). For
  // Gemini so does whether a conversation really opens now: Google can be signed in and Gemini still refuse (a
  // company account with no Google Cloud project) - the job then reads failed, with the field for the project,
  // and nothing is added; the same when its CLI gives no answer in time. Until that is known the job reads checking.
  const pendingAdd = {}, loginAfter = new Map();   // provider -> {job, accountId}; 'provider:job' -> laid over the done job's view
  // the job whose sign-in has ended and is now being checked, by provider ('' = none) - Gemini: signed in at Google,
  // asked whether a conversation opens; Copilot: signed in at GitHub, asked whether its CLI says so; Antigravity: the
  // same, of `agy login --status`
  const checking = { gemini: '', copilot: '', antigravity: '' };
  const COPILOT_ANSWER_MS = 20000;
  const ANTIGRAVITY_ANSWER_MS = 20000;
  const GEMINI_ANSWER_MS = 75000;   // how long the look after a sign-in waits (whoami.js geminiAnswer gives Gemini nearly all of it)
  const setAfter = (provider, id, a) => { const k = provider + ':' + id; loginAfter.delete(k); loginAfter.set(k, a); while (loginAfter.size > 20) loginAfter.delete(loginAfter.keys().next().value); };
  const loginView = (L, provider, id) => { const v = L.view(id), a = v && v.state === 'done' ? loginAfter.get(provider + ':' + id) : null; return a ? Object.assign({}, v, a) : v; };
  const addWanted = (provider, add) => {   // -> the plan | null (none asked for, or in the queue already) | false (no such plan)
    if (!add || typeof add !== 'object') return null;
    const src = accounts.sourcesView().find((i) => i.provider === provider && i.accountId === String(add.accountId || ''));
    return !src ? false : src.inQueue ? null : src;
  };
  const NO_PLAN = (name) => ({ ok: false, error: '找不到要加入的這個 ' + name + ' 方案，重新整理頁面再試一次' });
  const startWith = (L, provider, add) => {
    const want = addWanted(provider, add);
    if (want === false) return NO_PLAN(PROVIDER_WORD[provider]);
    // one sign-in adds one plan: a second page asking the sign-in under way to add another plan is told, not let
    // take the first one's place (review 2026-12-26)
    // (...and so is a sign-in that has ended and is being checked - Gemini asked whether a conversation opens, Copilot
    // whether it says it is signed in: its job has ended for the sign-in's own module, yet what it adds is not settled -
    // a start then is given that job, not a new one)
    const on = L.active && L.active(), cur = pendingAdd[provider];
    const chk = !on && checking[provider] && (loginAfter.get(provider + ':' + checking[provider]) || {}).state === 'checking' ? checking[provider] : '';
    const live = on ? on.id : chk;
    if (want && live && cur && cur.job === live && cur.accountId !== want.accountId) {
      const other = accounts.sourcesView().find((i) => i.provider === provider && i.accountId === cur.accountId);
      return { ok: false, error: '另一個頁面正在登入並加入「' + (other ? other.display : PROVIDER_WORD[provider]) + '」。等它登入完或在那邊按取消，再加這一個' };
    }
    if (chk) { if (want) pendingAdd[provider] = { job: chk, accountId: want.accountId }; return { ok: true, job: loginView(L, provider, chk), already: true }; }
    const r = L.start();
    if (r && r.ok && r.job) { if (want) pendingAdd[provider] = { job: r.job.id, accountId: want.accountId }; else if (!r.already) delete pendingAdd[provider]; }
    return r;
  };
  const dropAdd = (provider, id) => { if (pendingAdd[provider] && pendingAdd[provider].job === id) delete pendingAdd[provider]; };
  const addSignedIn = (provider, id) => {
    const w = pendingAdd[provider];
    if (!w || w.job !== id) return {};
    delete pendingAdd[provider];
    const src = accounts.sourcesView().find((i) => i.provider === provider && i.accountId === w.accountId);
    if (!src || src.inQueue) return {};
    const r = accounts.setQueue(accounts.state.queue.map((i) => ({ provider: i.provider, accountId: i.accountId, label: i.label, enabled: i.enabled })).concat([{ provider, accountId: src.accountId, label: src.label, enabled: true }]));
    try { fresh(); } catch (e) {}
    return r.ok ? { added: src.display } : { addError: r.error };
  };
  const signedInFrom = (provider, id) => {
    who.forget(provider);
    if (provider === 'codex') return setAfter(provider, id, addSignedIn(provider, id));
    if (provider === 'copilot') {
      // `copilot login` ending well was not seen with a real account (the code has to be typed at GitHub by its owner):
      // what counts is what the CLI says right after - only a Copilot that says it is signed in is done, and added
      setAfter('copilot', id, { state: 'checking' }); checking.copilot = id;
      Promise.resolve().then(() => (who.copilotAnswer ? who.copilotAnswer(COPILOT_ANSWER_MS) : who.copilot ? who.copilot() : null)).catch(() => null).then((w) => {
        if (w && w.loggedIn === true) return setAfter('copilot', id, Object.assign({ state: 'done' }, addSignedIn('copilot', id)));
        dropAdd('copilot', id);
        setAfter('copilot', id, { state: 'failed', error: w && w.loggedIn === false
          ? 'GitHub 那邊登入完成了，但 Copilot 還是說沒登入，看板沒有當成登入完成。按「再試一次」；還是一樣的話，在終端機跑 copilot login 看它怎麼說'
          : 'GitHub 那邊登入完成了，但問不到 Copilot 認不認得這個登入，看板不能確定它能用，所以沒有當成登入完成。回到方案清單按「重新檢查」，或按「再試一次」重新登入' });
      }).catch(() => { dropAdd('copilot', id); setAfter('copilot', id, { state: 'failed', error: '登入後確認 Copilot 能不能用的時候出了錯，按「再試一次」' }); })
        .then(() => { if (checking.copilot === id) checking.copilot = ''; });
      return;
    }
    if (provider === 'antigravity') {
      // `agy login --no-browser` ending 0 once Google took a real code was not seen (lib/antigravitylogin.js): what
      // counts is what agy says right after - only an Antigravity that says it is signed in is done, and added
      setAfter('antigravity', id, { state: 'checking' }); checking.antigravity = id;
      Promise.resolve().then(() => (who.antigravityAnswer ? who.antigravityAnswer(ANTIGRAVITY_ANSWER_MS) : who.antigravity ? who.antigravity() : null)).catch(() => null).then((w) => {
        if (w && w.loggedIn === true) return setAfter('antigravity', id, Object.assign({ state: 'done' }, addSignedIn('antigravity', id)));
        dropAdd('antigravity', id);
        setAfter('antigravity', id, { state: 'failed', error: w && w.loggedIn === false
          ? 'Google 那邊登入完成了，但 Antigravity 還是說沒登入，看板沒有當成登入完成。按「再試一次」；還是一樣的話，在終端機跑 agy login 看它怎麼說'
          : 'Google 那邊登入完成了，但問不到 Antigravity 認不認得這個登入，看板不能確定它能用，所以沒有當成登入完成。回到方案清單按「重新檢查」，或按「再試一次」重新登入' });
      }).catch(() => { dropAdd('antigravity', id); setAfter('antigravity', id, { state: 'failed', error: '登入後確認 Antigravity 能不能用的時候出了錯，按「再試一次」' }); })
        .then(() => { if (checking.antigravity === id) checking.antigravity = ''; });
      return;
    }
    // (each provider named: a sign-in said to be of one this board does not know is not checked as Gemini's)
    if (provider !== 'gemini') { dropAdd(provider, id); return; }
    setAfter('gemini', id, { state: 'checking' }); checking.gemini = id;
    Promise.resolve().then(() => (who.geminiAnswer ? who.geminiAnswer(GEMINI_ANSWER_MS) : who.gemini ? who.gemini() : null)).catch(() => null).then((w) => {
      // Only a Gemini that says a conversation opens is done, and added (review 2026-12-26: no answer in time, or one
      // not understood, was taken for signed in). Signed out, in want of a project, or not known: the job reads failed
      // with what to do, and nothing is added (signing in again carries the add again: the page sends it).
      if (w && w.loggedIn === true) return setAfter('gemini', id, Object.assign({ state: 'done' }, addSignedIn('gemini', id)));
      dropAdd('gemini', id);
      let said = null; if (!w) try { said = who.geminiWhy ? who.geminiWhy() : null; } catch (e) {}
      setAfter('gemini', id, w && w.loggedIn === false
        ? { state: 'failed', kind: w.needs === 'project' || w.needs === 'refused' ? w.needs : '', error: w.why || 'Google 那邊登入好了，但 Gemini 還是開不了對話。公司、學校或 Code Assist 的帳號，在下面填 Google Cloud 專案 ID 再登入一次；不是的話直接再試一次' }
        : { state: 'failed', kind: '', error: said && said.why === 'error' && said.text
          ? 'Google 那邊登入好了，但 Gemini 開對話時回了一個看板不認得的錯誤：「' + said.text + '」。看板不能確定它能用，所以沒有當成登入完成。照這個錯誤處理後按「再試一次」'
          : said && (said.why === 'left' || said.why === 'start')
            ? 'Google 那邊登入好了，但 Gemini 還沒回答開不開得了對話，它的程式就結束了' + (said.text ? '（' + said.text + '）' : '') + '。看板不能確定它能用，所以沒有當成登入完成。按「再試一次」重新確認'
            : 'Google 那邊登入好了，但 Gemini 等了一分多鐘都沒有回答開不開得了對話，看板不能確定它能用，所以沒有當成登入完成。按「再試一次」重新確認' });
    }).catch(() => { dropAdd('gemini', id); setAfter('gemini', id, { state: 'failed', kind: '', error: '登入後確認 Gemini 能不能用的時候出了錯，按「再試一次」' }); })
      .then(() => { if (checking.gemini === id) checking.gemini = ''; });
  };
  cxLogin.onSignedIn = (id) => signedInFrom('codex', id);   // (set here, so a stand-in handed in by a test is told the same way)
  gmLogin.onSignedIn = (id) => signedInFrom('gemini', id);
  cpLogin.onSignedIn = (id) => signedInFrom('copilot', id);
  agLogin.onSignedIn = (id) => signedInFrom('antigravity', id);
  // a sign-in still waiting ends with the board: its program stopped, the folder put aside for it removed
  // ...and so does an app-server still up from asking who is signed in (whoami.js stop)
  const { together: endTogether } = require('./lib/endtree');   // both in one go, as the board exits
  const stopSignIns = () => { for (const L of [acctLogin, cxLogin, gmLogin, cpLogin, agLogin]) { try { const j = L.active && L.active(); if (j) L.cancel(j.id, true); } catch (e) {} } try { if (who.stop) who.stop(); } catch (e) {} };
  // Whether Gemini is signed in is asked by starting its whole CLI (seconds, and its MCP servers with it), so not on
  // every look (review 2026-12-26: the quota poll asked every few minutes for a Gemini that was merely installed).
  // While the account settings are open - they say so: GET /api/accounts?who=1 (sent again every little while as long
  // as a row there reads signed out, public/index.html whoLook; with only=codex when no Gemini row is drawn: not counted), and what is pressed there - "signed out" is asked
  // again every few minutes, so a sign-in made elsewhere shows within those minutes. A Gemini in the queue with nobody
  // looking: every half hour. One that is neither is not asked at all: what was last heard is shown.
  let gmLooked = 0;
  const GM_LOOK_MS = 2 * 60 * 1000;
  const gmLook = () => { gmLooked = Date.now(); };
  // Copilot answers in about a second, and is asked as Codex is - but not for one that is merely installed: only while
  // it is in the queue or the account settings are being looked at (any GET /api/accounts?who=1, and what is pressed
  // there). Otherwise what was last heard is shown.
  let acctLooked = 0;
  const acctLook = () => { acctLooked = Date.now(); };
  const copilotWho = () => {
    if (!who.copilot) return null;
    if (Date.now() - acctLooked < GM_LOOK_MS || accounts.state.queue.some((i) => i.provider === 'copilot')) return who.copilot();
    return who.copilotKept ? who.copilotKept() : null;
  };
  // Antigravity: `agy login --status` is a short run that opens no conversation - asked as Copilot is, only while it is
  // in the queue or the account settings are being looked at; otherwise what was last heard
  const antigravityWho = () => {
    if (!who.antigravity) return null;
    if (Date.now() - acctLooked < GM_LOOK_MS || accounts.state.queue.some((i) => i.provider === 'antigravity')) return who.antigravity();
    return who.antigravityKept ? who.antigravityKept() : null;
  };
  const geminiWho = () => {
    if (!who.gemini) return null;
    if (Date.now() - gmLooked < GM_LOOK_MS) return who.gemini({ soon: true });
    if (accounts.state.queue.some((i) => i.provider === 'gemini')) return who.gemini();
    return who.geminiKept ? who.geminiKept() : null;
  };
  const whoDir = (id) => (id && id !== 'default' ? accounts.profileDir(id) : '');
  const withWho = (x) => Object.assign({}, x, { who: x.provider === 'codex' ? who.codex() : x.provider === 'gemini' ? geminiWho() : x.provider === 'copilot' ? copilotWho() : x.provider === 'antigravity' ? antigravityWho() : !x.provider || x.provider === 'claude' ? who.claude(whoDir(x.provider === 'claude' ? x.accountId : x.id)) : null });   // Copilot: copilotWho above (2026-12-27); Gemini: geminiWho above (2026-12-26); no provider = a Claude account row
  // a confirmed relay: {id, from, to, phase, kind, done, total, title, result, error, at (when it ended)}.
  // id: this relay's own, so the page says its end once however its looks come back (review 2026-12-10)
  let relayJob = null;
  let verifyJob = null;   // asset smoke verify, run as a job: five checks outlive one HTTP request; the page polls progress instead of holding one request open (2026-12-22)
  // sent with how long ago it ended, by this machine's clock: a page on another device need not share it
  const relayJobView = () => relayJob && Object.assign({}, relayJob, relayJob.at ? { endedAgo: Date.now() - relayJob.at } : {});
  // defaultMode is defined further down; the closure only reads it when a mode is asked for, by
  // then it exists (2026-12-11). One source for Claude's mode: the list below and memberMode
  // take channels.effectiveMode; a provider turn's access is channels.accessFor (2026-12-21:
  // each provider's own authorization, no flag for an ordinary conversation).
  const channels = deps.channels || new Channels(path.join(DATA_DIR, 'channels.json'),
    { transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir), accountEnv: () => accounts.envFor(), codexBin, copilotBin, geminiBin, agyBin, defaultMode: (dir, anew) => defaultMode(dir, anew),
      // converted hooks on/off (the portabilityHooks pref below; the closure
      // only reads it when a turn syncs, by then PREFS exists - 2026-12-12)
      portabilityHooks: () => pref('portabilityHooks'),
      portabilityPromptHooks: () => pref('portabilityPromptHooks'),
      portabilityModelMap: () => pref('modelMap') || {} });
  if (!channels.defaultModeSet) channels.defaultMode = (dir, anew) => defaultMode(dir, anew);   // an injected Channels gets the same source
  if (!channels.portabilityHooksSet) channels.portabilityHooks = () => pref('portabilityHooks');
  if (!channels.portabilityPromptHooksSet) channels.portabilityPromptHooks = () => pref('portabilityPromptHooks');
  if (!channels.geminiProjectSet) channels.geminiProject = () => pref('geminiProject');
  if (!channels.portabilityModelMapSet) channels.portabilityModelMap = () => pref('modelMap') || {};
  // A turn-provider turn (Copilot, Gemini, or Codex) that ends on the quota used up: Copilot and Gemini have no figures to poll, so
  // the error is the signal - remembered on the queue, and the relay reminder (toast + bell,
  // only when a next usable item exists) is relayDue's, exactly as for a Claude account at 98%.
  // Codex has figures (cc-statusline gathers them from its logs); its error is the same signal
  // beside them, and a Codex turn ending is what asks for fresh figures below.
  // The bell's relay notice, opened/closed through accounts.relayNotice's dedupe and with ONE
  // wording, whichever trigger asked (2026-12-11: onQuotaExhausted opened it directly with its own
  // copy of the words, bypassing the dedupe - a notice closed by hand came back, and the two
  // wordings drifted). Hoisted: /api/quota below calls it too.
  function relayNoticeCheck() {
    const due = accounts.relayDue();
    const rn = accounts.relayNotice(due ? due.id : '');
    if (rn.close) notices.close('account-relay', 'changed');
    if (rn.open) notices.open({ key: 'account-relay', kind: 'limit', title: due.from.exhausted ? '「' + due.from.name + '」額度用完了，要接力到「' + due.to.name + '」嗎？' : '目前帳號快用完，要接力到「' + due.to.name + '」嗎？', text: due.from.exhausted ? '下一個是「' + due.to.name + '」' : due.from.name + ' ' + due.from.label + '額度已用 ' + due.from.pct + '%，下一個是「' + due.to.name + '」' });
    return due;
  }
  channels.onQuotaExhausted = (conv, text) => {
    if (!accounts.noteExhausted(conv.provider, text)) return;
    relayNoticeCheck();
    fresh();
  };
  // A recovered snooze episode ends here, on a housekeeping tick, and when
  // figures are gathered (quota refresh, a Codex turn ending) - never on a
  // read: the 3-second /api/sessions poll used to rewrite accounts.json
  // clearing it (2026-12-21 review). A minute is soon enough: the next
  // used-up episode is asked about by the poll after this tick.
  if (!deps.noTimers) { const t = setInterval(() => { try { if (leading()) accounts.clearRecoveredSnoozes(); } catch (e) {} }, 60000); if (t.unref) t.unref(); }
  // A board Codex turn ended: its reply just wrote a fresh rate_limits
  // snapshot into Codex's log, so cc-statusline is asked to gather it now
  // (the data-boundary entry, docs/data-boundary.md) -- otherwise the figures
  // wait for a Claude reply's Stop hook or a hand ↻, and the threshold relay
  // reminder fires late. Throttled here to one asking per 30 seconds
  // (cc-statusline throttles the same way), never waited for. A turn ending
  // inside the throttle is not dropped: one trailing asking is scheduled
  // for when the window opens, so its snapshot is gathered too; a failed
  // asking retries (twice, a throttle window apart) instead of waiting for
  // the next turn. The board's own integration conversation does not eat
  // the slot -- a real turn right after it still gathers at once. Tests
  // hand in their own refreshProviderQuota, or noTimers, and nothing real
  // is spawned for them.
  const kickProviderQuota = deps.refreshProviderQuota || (deps.noTimers ? null : refreshProviderQuota);
  const quotaKickMs = deps.codexQuotaKickMs || 30000;
  const quotaRetryMs = deps.codexQuotaRetryMs || quotaKickMs;
  // One asker per provider whose own program answers on asking - Codex's app-server, Antigravity's `agy usage`
  // (2026-12-27; cc-statusline's module starts it, the board never does) - each with its own throttle, trailing
  // asking and retries, so a turn of one never eats the other's slot.
  const quotaKicker = (provider) => {
    let last = 0, timer = null, inFlight = false;
    const schedule = (delay, retries) => {
      if (timer) return;   // one trailing/retry asking already owed
      timer = setTimeout(() => { timer = null; run(retries); }, Math.max(0, delay));
      if (timer.unref) timer.unref();
    };
    const run = (retries) => {
      if (inFlight) { schedule(1000, retries); return; }   // one gathering at a time; the owed one follows it
      inFlight = true;
      last = Date.now();
      Promise.resolve().then(() => kickProviderQuota(provider))
        .then((r) => {
          inFlight = false;
          try { accounts.clearRecoveredSnoozes(); relayNoticeCheck(); fresh(); } catch (e) {}   // figures just gathered: the write path that ends a recovered snooze episode
          if (r && r.ok === false && retries > 0) schedule(quotaRetryMs, retries - 1);
        })
        .catch(() => { inFlight = false; if (retries > 0) schedule(quotaRetryMs, retries - 1); });
    };
    return () => {
      const wait = quotaKickMs - (Date.now() - last);
      if (wait > 0) { schedule(wait, 2); return; }
      run(2);
    };
  };
  const quotaKick = { codex: quotaKicker('codex'), antigravity: quotaKicker('antigravity') };
  channels.onTurnEnd = (conv) => {
    if (!conv || conv.boardInternal || !kickProviderQuota || !Object.prototype.hasOwnProperty.call(quotaKick, conv.provider)) return;
    quotaKick[conv.provider]();
  };
  // Switch-time AI integration of hand-written hooks.json/AGENTS.md (2026-12-12):
  // a failure needs the user (the converted settings did not land), so it goes
  // to the bell with the reason; a success is said in the conversation that
  // triggered it and closes any earlier failure notice for the same file.
  channels.onPortabilityMerge = (result) => {
    for (const m of result.merged || []) notices.close('portability-merge:' + m.dest, 'merged');
    for (const f of result.failed || []) {
      if (f.cached) continue;   // already told once; the same pair is not retried or re-told
      notices.open({ key: 'portability-merge:' + f.dest, kind: 'limit', title: '手寫設定整合失敗：' + f.dest, text: f.why + '。切換照常進行，轉換過去的設定這次沒有進到這個檔案。' });
    }
    if ((result.merged || []).length || (result.failed || []).length) fresh();
  };

  // Which terminal sessions come back after a restart (lib/keep.js). Only real
  // terminal windows: not background runs, and not a window that is merely
  // watching a background job (reopening that would run the job twice).
  const keeper = deps.keeper || null;
  // Several boards on the same data: one of them does what is done unasked (lib/lead.js). One started by something other
  // than this file's own start, on the real data - a preview of one's own making - never does.
  const realData = () => { try { return path.resolve(os.homedir()).toLowerCase() === path.resolve(os.userInfo().homedir).toLowerCase(); } catch (e) { return true; } };
  const lead = deps.lead || new Lead({ file: config.CONFIG_FILE, port: Number(port), usualPort: DEFAULT_PORT, version: VERSION, root: __dirname, allowed: !!deps.official || !realData(), onChange: (mine, holder) => leadChanged(mine, holder) });
  const leading = () => lead.mine();
  // What is kept across a shutdown: a session you have a terminal window for. That includes one that Claude Code's
  // background service runs while your window watches it ("parked") - to you it is a session open in a terminal,
  // and nothing else brings it back after a restart (2026-11-15: the one session of that kind was the one left out).
  const keepable = (s) => s.owner === 'terminal' && !s.headless && !!s.cwd;
  // Messages fetched from Gmail, Slack and Teams (lib/inbox). Only the real server has it: it reads the user's own accounts.
  const inbox = deps.inbox || null;
  if (inbox) inbox.triageModel = () => pref('decideModel');
  const schedules = deps.schedules || new Sched.Schedules();
  let runner = null;   // made further down, once what it needs exists
  if (inbox) { const look = () => { if (leading()) inbox.tick(); }; setTimeout(look, 20000).unref(); setInterval(look, 60000).unref(); }
  const pickedIds = (body) => (Array.isArray(body.messageIds) ? body.messageIds.filter((x) => Number.isInteger(x)).slice(0, 2000) : []);

  // Sessions taken off the list by hand. Kept in the database, so it survives a restart.
  const hiddenList = deps.hidden ? deps.hidden.get : () => { const v = config.value('hiddenSessions', []); return Array.isArray(v) ? v : []; };
  // After how many days with nothing new a session leaves the list by itself (the setting autoHideDays; 0 = never).
  // How often each slash command was used on this computer (lib/cmduse.js): the list of commands puts those first.
  const cmdUse = deps.cmdUse || CmdUse.create({ projectsDir: S.DEFAULTS.projectsDir });
  const TEXT_SIZES = [1, 1.15, 1.3];   // public/index.html SIZES
  // Two sizes: one for a computer (textSize), one for a touch screen - a phone, a tablet (textSizeTouch). Not set: null.
  const textSize = (key = 'textSize') => { const v = config.value(key, null); return TEXT_SIZES.includes(v) ? v : null; };
  // Settings chosen on the page and kept in the board's database (never written into the program): what each may be,
  // and its value when nothing was chosen. Read on every use, so a change counts at once.
  const isBool = (v) => typeof v === 'boolean';
  const isPaths = (v) => Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 400);
  const PREFS = {
    sidebarCollapsed: { def: false, ok: isBool, why: '只能是開或關' },        // the left column folded away
    sidebarWidth: { def: 324, ok: (v) => Number.isInteger(v) && v >= 240 && v <= 640, why: '要是 240 到 640 的整數（像素）' },   // the left column's width, dragged at its edge
    // the places at the top of the left column, in the order you put them (names the page knows; the ones not named come after)
    navOrder: { def: [], ok: (v) => Array.isArray(v) && v.length <= 12 && new Set(v).size === v.length && v.every((x) => typeof x === 'string' && /^[a-z]{2,12}$/.test(x)), why: '要是左欄項目的清單' },
    sidebarShortcut: { def: true, ok: isBool, why: '只能是開或關' },          // Ctrl+B folds / unfolds it
    keyShortcuts: { def: true, ok: isBool, why: '只能是開或關' },             // the other keys: Alt+J, Alt+I, Alt+Y / Alt+N, Ctrl+K
    officeFavorites: { def: [], ok: isPaths, why: '要是資料夾路徑的清單' },    // rooms starred: shown first
    officeOrder: { def: [], ok: isPaths, why: '要是資料夾路徑的清單' },        // the order rooms were dragged into
    officeCollapseOthers: { def: false, ok: isBool, why: '只能是開或關' },    // the rooms that are not starred folded up
    hideProgramSessions: { def: true, ok: isBool, why: '只能是開或關' },     // sessions a program started (not you) kept out of the lists
    hideProgramFolders: { def: [], ok: isPaths, why: '要是資料夾路徑的清單' }, // and every session in these folders
    // the 下一步 bar: ask the small model whether the turn left work undone, and offer 「交給 goal2 做完」 when it did
    nextGoal: { def: true, ok: isBool, why: '只能是開或關' },
    // collaborations: the name each member is given ({id} the collaboration, {short} the member's short name; empty =
    // the one in collab/config.json), and whether board conversations are switched to bypass when they join
    collabNamePattern: { def: '', ok: (v) => typeof v === 'string' && v.length <= 60 && !/[\r\n]/.test(v) && (v === '' || v.includes('{id}')), why: '要包含 {id}，60 字以內、一行' },
    collabBypass: { def: false, ok: isBool, why: '只能是開或關' },
    // the look (外觀) before 0.58.0, one for a phone and one for everything else: still taken and kept, so a page from before
    // can send it; the page now reads it only to carry it over (c -> 深色, e -> 毛玻璃; public/index.html lookOf). Each
    // change of the look made by the page now clears it.
    loadIcon: { def: 'animals', ok: (v) => ['animals', 'fox', 'blob', 'mine'].includes(v), why: '沒有這套圖示' },   // what moves while something is awaited (public/load; 'mine': drawn by Claude for you, lib/loaddraw.js)
    skin: { def: '', ok: (v) => ['', 'a', 'b', 'c', 'd', 'e'].includes(v), why: '只能是 a、b、c、d、e 或空白（用預設）' },
    skinPhone: { def: '', ok: (v) => ['', 'a', 'b', 'c', 'd', 'e'].includes(v), why: '只能是 a、b、c、d、e 或空白（用預設）' },
    // the look since 0.58.0 (public/index.html lookOf), a phone's apart: 明暗 ('' = not chosen: follow the system), 主題色
    // (the ground every surface is worked out from: #RRGGBB, '' = 奶白) and 毛玻璃. The 輔色 stays in each browser.
    mode: { def: '', ok: (v) => ['', 'system', 'light', 'dark'].includes(v), why: '只能是 system、light、dark 或空白（跟系統）' },
    modePhone: { def: '', ok: (v) => ['', 'system', 'light', 'dark'].includes(v), why: '只能是 system、light、dark 或空白（跟系統）' },
    ground: { def: '', ok: (v) => v === '' || (typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v)), why: '要是 #RRGGBB 的顏色，或空白（用預設）' },
    groundPhone: { def: '', ok: (v) => v === '' || (typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v)), why: '要是 #RRGGBB 的顏色，或空白（用預設）' },
    glass: { def: false, ok: isBool, why: '只能是開或關' },
    glassPhone: { def: false, ok: isBool, why: '只能是開或關' },
    // what is said into the microphone is tidied by Claude before it stays in the box (lib/tidy.js); off = the words as heard
    voiceTidy: { def: true, ok: isBool, why: '只能是開或關' },
    // whose calendar the schedules' working days go by (lib/workdays.js): a country code, '' = none (Monday to Friday)
    workdayCountry: { def: Workdays.guessCountry(), ok: Workdays.okCountry, why: '只能是兩個大寫字母的國家代碼，或空白（不扣假日）' },
    // who hears what is said: the browser's own recognizer (free, Google's servers in Chrome) or OpenAI's transcription
    // (gpt-transcribe, with your words as keywords; your own API key and cost - set on the settings page)
    voiceEngine: { def: 'browser', ok: (v) => v === 'browser' || v === 'openai' || v === 'local', why: '只能是 browser、openai 或 local' },
    // 這台電腦的 Whisper (lib/whisper.js): which model, how it is run, and how long it stays loaded after use
    whisperModel: { def: 'large-v3', ok: (v) => WhisperLib.MODELS.includes(v), why: '只能是 ' + WhisperLib.MODELS.join('、') },
    whisperPrecision: { def: 'int8', ok: (v) => WhisperLib.PRECISIONS.includes(v), why: '只能是 int8、float16 或 cpu' },
    whisperIdleMin: { def: 5, ok: (v) => WhisperLib.IDLE_MINUTES.includes(v), why: '只能是 1、5、15、30、60 分鐘或 0（一直留著）' },
    // told when this computer's memory or processor stays over these percents (lib/machine.js)
    machineAlert: { def: MachineLib.DEFAULTS.on, ok: isBool, why: '只能是開或關' },
    machineRam: { def: MachineLib.DEFAULTS.ram, ok: MachineLib.okPct, why: '要是 50 到 99 的整數（%）' },
    machineCpu: { def: MachineLib.DEFAULTS.cpu, ok: MachineLib.okPct, why: '要是 50 到 99 的整數（%）' },
    // 對外連線 (asked 2026-11-26, set out 2026-12-02 - option B): the board's own reaching out - not inbox, LINE, speech to text
    // or Claude - one switch for all of it and one for each kind under it; all on unless switched off
    outbound: { def: true, ok: isBool, why: '只能是開或關' },
    outboundUpdates: { def: true, ok: isBool, why: '只能是開或關' },    // new versions: asked of GitHub, plugins brought up to date
    outboundPlugins: { def: true, ok: isBool, why: '只能是開或關' },    // plugins installed from here, 找外掛, the recommendations filled from GitHub
    outboundHolidays: { def: true, ok: isBool, why: '只能是開或關' },   // the working-day calendars fetched
    // Claude hooks converted for Codex/Copilot/Gemini at personal level (lib/portability.js):
    // on by default, as they have run since 2026-12-11, but switchable off -
    // off removes the generated hook config, never a hand-written one (2026-12-12)
    portabilityHooks: { def: true, ok: isBool, why: '只能是開或關' },
    // Prompt/agent hooks (phase 4): they ask the target CLI to judge and spend
    // its tokens, so they have their own switch, on by default.
    portabilityPromptHooks: { def: true, ok: isBool, why: '只能是開或關' },
    // The Google Cloud project Gemini is told to use (GOOGLE_CLOUD_PROJECT): a company, school or Workspace account and a
    // Code Assist licence cannot sign in without one (lib/geminilogin.js). '' = none. The project ID, not its number.
    geminiProject: { def: '', ok: (v) => typeof v === 'string' && (v === '' || GEMINI_PROJECT.test(v)), why: '要是 Google Cloud 專案 ID：英文小寫、數字和連字號，6 到 30 個字（不是全是數字的專案編號）' },
    // The model mapping overrides (phase 4): {codex:{opus:'',…},…}; an empty
    // string pins nothing. Only the ledger's providers (Antigravity among them since its column, 2026-12-28: the
    // mapping is what its conversations are switched to), the four tiers, and model-name-shaped values are accepted.
    modelMap: { def: {}, ok: (v) => !!v && typeof v === 'object' && !Array.isArray(v)
      && Object.entries(v).every(([prov, tiers]) => ['codex', 'copilot', 'gemini', 'antigravity'].includes(prov)
        && tiers && typeof tiers === 'object' && !Array.isArray(tiers)
        && Object.entries(tiers).every(([tier, m]) => ['opus', 'sonnet', 'haiku', 'fable'].includes(tier)
          && typeof m === 'string' && (m === '' || /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/.test(m)))),
      why: '模型對映要是 {codex/copilot/gemini/antigravity: {opus/sonnet/haiku/fable: 模型名或空字串}}' },
    decideModel: { def: 'haiku', ok: (v) => typeof v === 'string' && /^(haiku|sonnet|opus|fable|claude-[a-z0-9.-]{1,40})$/.test(v), why: '模型只能是 haiku、sonnet、opus、fable 或 claude- 開頭的名稱' },
  };
  const pref = (k) => { const v = config.value(k, PREFS[k].def); return PREFS[k].ok(v) ? v : PREFS[k].def; };
  const prefs = () => { const o = {}; for (const k of Object.keys(PREFS)) o[k] = pref(k); return o; };
  // may the board reach out for this kind of thing (outboundUpdates / outboundPlugins / outboundHolidays): the switch for all
  // of it on, and its own
  const outOn = (kind) => pref('outbound') === true && pref(kind) === true;
  const OUT_OFF = '對外連線已關閉：設定 → 對外連線';
  // which switch is off, as it is said (the page's outWho): the one for all of it when that is off - its kind's is then greyed, not off
  const OUT_NAMES = { outboundUpdates: '版本與更新', outboundPlugins: '外掛搜尋與推薦', outboundHolidays: '假日行事曆' };
  const outWho = (kind) => (pref('outbound') !== true ? '對外連線' : '對外連線的「' + OUT_NAMES[kind] + '」');
  Workdays.setCountry(pref('workdayCountry'));
  // the groups of the left column's list (lib/groups.js)
  const Groups = require('./lib/groups');
  const sideGroups = () => Groups.read(config.value('sideGroups', null));
  const handedFromOf = (sid) => { const c = channels.get(sid); return (c && c.handedFrom && c.handedFrom.sessionId) || ''; };
  const keepGroup = (from, to) => { const g = Groups.move(config.value('sideGroups', null), from, to, (x) => handedFromOf(x) || (x === from ? handedFromOf(to) : '')); if (g) config.setValue('sideGroups', g); };   // (after /clear the conversation is under its new id already)
  // Names given on the board (sessionId -> name): above every other title (lib/sessions.js).
  const customTitles = () => { const v = config.value('customTitles', {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  // Every conversation the board itself started, remembered after it ends: those are yours, whatever their entrypoint
  // says (the board runs Claude Code through claude -p, which records 'sdk-cli' like any program does).
  const boardStarted = () => { const v = config.value('boardStarted', []); return new Set(Array.isArray(v) ? v : []); };
  const noteBoardStarted = (ids) => {
    const known = boardStarted(); const add = ids.filter((x) => x && !known.has(x));
    if (!add.length) return;
    config.setValue('boardStarted', [...known, ...add].slice(-5000));
  };
  // Opened by the LINE secretary to do what you asked it (asked 2026-11-23: 不是我開的不應該顯示): on no list, no notice - what
  // comes of it is told in LINE (lib/line.js follow). Written to on the page, it is yours from then on.
  const bySecretary = () => new Set(Array.isArray(config.value('lineSessions', [])) ? config.value('lineSessions', []) : []);
  const setSecretary = (sid, on) => { const was = bySecretary(); if (was.has(sid) === on) return; if (on) was.add(sid); else was.delete(sid); config.setValue('lineSessions', [...was].slice(-500)); };
  // Which conversations the board opened by itself, and for what: 'schedule' (name: which), 'health' (the automatic
  // harness check), 'line' (the secretary). Said on their row in the left column (asked 2026-11-23: 看板替你開的，左邊側邊欄要標註).
  // Kept after they end: opened again later, it is still so.
  const openedBy = () => { const v = config.value('openedBy', {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  const noteOpened = (sid, by, name, at = Date.now()) => { const v = openedBy(); if (!sid || v[sid]) return; v[sid] = { by, name: String(name || '').slice(0, 80), at }; config.setValue('openedBy', Object.fromEntries(Object.entries(v).slice(-2000))); };
  // Started by a program, not by you (byProgram): not one of the board's own conversations (remembered since 0.4.0), nor one
  // you named here - or in a folder named in hideProgramFolders.
  const Folders = require('./lib/folders');   // a folder: its whole path, or only its name
  // Told by what Claude Code itself records, not by which program it was (measured 2026-11-23, six ways of starting one, also
  // from a hook or a Bash tool with the terminal's CLAUDE_CODE_ENTRYPOINT in its environment): how it was started is never
  // 'cli' ('cli' anywhere: you opened it in a terminal, also one a program began). Where that was not recorded: first words
  // that came from 'sdk', not typed, or one that is open without a window.
  // (One of the board's own from before it remembered them - 0.4.0, 2026-11-18 - is taken for a program's too: name it, and it
  // is yours. No program is told by its folder: a folder you want left out is named in hideProgramFolders.)
  // x: {sid, entry, src, bare: no window of its own and nothing recorded}
  const byProgram = (x, known) => {
    if (known.has(x.sid) || x.entry === 'board') return false;
    if (Object.prototype.hasOwnProperty.call(customTitles(), x.sid)) return false;
    return x.entry ? x.entry !== 'cli' : x.src === 'sdk' || !!x.bare;
  };
  const pastProgram = (d, known) => byProgram({ sid: d.sessionId, entry: d.entry, src: d.src }, known);
  // hideProgramFolders is its own rule ("一律不列出"): it hides whatever is in those folders, whether or not
  // hideProgramSessions is on.
  const inHiddenFolder = (cwd) => Folders.withinAny(cwd, pref('hideProgramFolders'));
  // The folders conversations ran in, and how many in each (the open ones among them: open). Kept for half a minute.
  let ranIn = { at: 0, counts: new Map(), open: new Map(), job: null };
  const foldersRan = () => {
    if (ranIn.job) return ranIn.job;
    if (Date.now() - ranIn.at < 30000) return Promise.resolve(ranIn);
    ranIn.job = (async () => {
      const counts = new Map(), open = new Map(), add = (m, c) => { if (c) m.set(c, (m.get(c) || 0) + 1); }, now = sessions();
      for (const s of now) { add(counts, s.cwd); if (!s.programHidden || s.folderHidden) add(open, s.cwd); }
      for (const x of (await Past.listAsync({ projectsDir: S.DEFAULTS.projectsDir, days: 0, limit: 100000, exclude: new Set(now.map((s) => s.sessionId)) })).items) add(counts, x.cwd);
      ranIn = { at: Date.now(), counts, open, job: null }; return ranIn;
    })().catch((e) => { ranIn.job = null; throw e; });
    return ranIn.job;
  };
  const folderSums = (entry, f) => { let n = 0, open = 0; for (const [c, k] of f.counts) if (Folders.within(c, entry)) n += k; for (const [c, k] of f.open) if (Folders.within(c, entry)) open += k; return { n, open }; };
  // What was typed for a folder to work in: its path, or the name of one that was used. -> {ok, path} | {ok: false, error, choices}
  const folderFrom = async (text) => Folders.resolve(text, Folders.isName(text) ? (await foldersRan()).counts : new Map(), isDir);
  // Where a conversation's first words came from ('typed', 'queued', 'sdk', '' not recorded): it never changes once they
  // are written, so it is read once per transcript - not on every poll, while the conversation keeps growing.
  // Kept by transcript file, not by session id alone: a session that comes to be written to another file (moved to
  // another folder) is read again from that file.
  const firstSrc = new Map();   // transcript file -> source (only once a first message was found)
  const firstSource = (sid, cwd) => {
    let f = null; try { f = S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir); } catch (e) {}
    if (!f) return '';
    if (firstSrc.has(f)) return firstSrc.get(f);
    let e = null; try { e = Past.ends(f); } catch (x) {}
    if (!e || typeof e.blocks !== 'boolean') return '';   // nothing written yet: asked again next time
    firstSrc.set(f, e.src || ''); if (firstSrc.size > 2000) firstSrc.delete(firstSrc.keys().next().value);
    return e.src || '';
  };
  const autoHideDays = () => { const v = config.value('autoHideDays', 7); return Number.isInteger(v) && v >= 0 && v <= 365 ? v : 7; };
  // One fixed question to a small model about a text (lib/decide.js): "is something left undone?" for the goal2 next step, and
  // any other question file. Which model: the setting decideModel (read on each call).
  const decider = deps.decider || new Decider({ model: () => pref('decideModel') });
  const goal2 = deps.goal2 || new Goal2({ env: () => K.cleanEnv(process.env) });   // the goal2 plugin's runs, through its own tool (lib/goal2.js)
  // The 外掛 page (lib/plugins.js). plugin-manager's check takes about a second: kept for five minutes; git for one.
  const pluginsCache = { pm: null, pmAt: 0, git: null, gitAt: 0 };
  // Which integrations there are: those whose plugin is installed (lib/plugins.js integrations). Asked often: kept 5 seconds.
  let integ = { at: 0, v: null };
  const integrationsNow = () => { if (!integ.v || Date.now() - integ.at > 5000) integ = { at: Date.now(), v: Plugins.integrations((deps.pluginsInstalled || Plugins.installed)()) }; return integ.v; };
  const isOn = (k) => { const x = integrationsNow()[k]; return !!(x && x.on); };
  // goal2 here (installed, and found): what is offered, what a schedule may hand it, what the page is told, the telling of
  // its runs and what 系統排程 says of it - one test (review 2026-12-03: a goal2 found beside the board but not installed
  // was told of and handed work, while the row said 關著)
  const goal2Live = () => isOn('goal2') && !!goal2.root();
  // The office's rooms: git, the last tests (qa-webwright), the code index (cbm-guard) of each folder.
  // git and the tests are read when asked (kept a minute); the index check takes about 20 s, so it runs in the
  // background, one folder at a time, and its answer is kept half an hour.
  let instCache = { at: 0, v: {} };
  const instNow = () => { if (Date.now() - instCache.at > 10000) instCache = { at: Date.now(), v: (deps.pluginsInstalled || Plugins.installed)() }; return instCache.v; };
  const nextFor = (folder) => nextSteps(instNow(), folder).filter((n) => n.key !== 'goal' || goal2Live());   // goal2 not installed here (or not found): not offered
  const roomCache = new Map();   // folder -> {at, git, qa}
  const cbmCache = new Map();    // folder -> {at, result} | {checking: true}
  let cbmBusy = false;
  const cbmScript = () => { const root = Plugins.rootOf('cbm-guard', (deps.pluginsInstalled || Plugins.installed)()); const f = root && path.join(root, 'scripts', 'cbm_index_freshness.py'); return f && fs.existsSync(f) ? f : null; };
  // A room shows a plugin's line only where that plugin is: installed for you, or for that very folder (asked
  // 2026-11-20: "it goes by each folder")
  const hasHere = (plugin, folder) => { const inst = instNow()[plugin]; return !!inst && PluginFit.installedFor(inst.installs, folder); };
  const cbmFor = (folder) => hasHere('cbm-guard', folder);
  const cbmNext = () => {
    if (cbmBusy) return;
    const folder = [...cbmCache.entries()].find(([, v]) => v.checking && !v.started);
    const script = cbmScript();
    if (!folder || !script) return;
    cbmBusy = true; folder[1].started = true;
    (deps.cbmCheck || Rooms.cbmCheck)(folder[0], script).then((result) => { cbmCache.set(folder[0], { at: Date.now(), result }); }).finally(() => { cbmBusy = false; cbmNext(); });
  };
  const roomFacts = async (folder) => {
    const out = {};
    let c = roomCache.get(folder);
    if (!c || Date.now() - c.at > 60000) { c = { at: Date.now(), git: isOn('git') ? await Rooms.gitOf(folder, { run: deps.pluginsRun }) : null, qa: hasHere('qa-webwright', folder) ? Rooms.qaOf(folder, { sqlite: require('node:sqlite').DatabaseSync }) : null }; roomCache.set(folder, c); }
    if (c.git) out.git = c.git;
    if (c.qa) out.qa = c.qa;
    if (isOn('cbm') && cbmFor(folder)) {
      const k = cbmCache.get(folder);
      if (k && k.result) out.cbm = Object.assign({ at: k.at }, k.result);
      if (!k || (k.result && Date.now() - k.at > 30 * 60000)) { cbmCache.set(folder, Object.assign({}, k, { checking: true, started: false })); cbmNext(); }
      if (!out.cbm) out.cbm = { checking: true };
    }
    return out;
  };
  // The first page's facts (lib/setup.js judges them). Claude Code's version is asked of it once in ten minutes; the
  // marketplace's versions are what the plugins page last found (asked for in the background when nothing is there yet).
  const setupClaude = { v: null, at: 0 }; let setupAsking = false;
  const claudeVersion = () => new Promise((ok) => {
    if (setupClaude.v !== null && Date.now() - setupClaude.at < 600000) return ok(setupClaude.v);
    (deps.setupRun || execFile)(process.env.SESSION_BOARD_CLAUDE || 'claude', ['--version'], { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (e, out) => {
      setupClaude.v = e ? '' : ((/(\d+\.\d+\.\d+)/.exec(String(out || '')) || [])[1] || ''); setupClaude.at = Date.now(); ok(setupClaude.v);
    });
  });
  const setupFacts = async () => {
    const inst = (deps.pluginsInstalled || Plugins.installed)();
    if (isOn('versions') && !pluginsCache.pm && !setupAsking) { setupAsking = true; pluginsView(false).catch(() => {}).finally(() => { setupAsking = false; }); }
    // cc-statusline's limits file (its public face, docs/data-boundary.md): when last answered (at), when last asked
    // (tried), and whether the account has none (an API key) - lib/setup.js judges from these
    let limitsAt = 0, limitsTried = 0, limitsNone = false; try { const j = JSON.parse(fs.readFileSync(deps.limitsFile || require('./lib/quota').FILE, 'utf8')); limitsAt = Number(j.at) || 0; limitsTried = Number(j.tried) || 0; limitsNone = j.none === true; } catch (e) {}   // (none only: none_at is its own, written also when nobody is signed in)
    let src = []; try { src = inbox ? inbox.status().sources : []; } catch (e) {}
    const has = (id) => src.some((x) => x.id === id && x.on && x.configured);
    let line = false; try { line = !!(deps.lineConnected || require('./lib/line').connected)(); } catch (e) {}
    // (wt.exe there is an app alias, a link of no size that existsSync follows and does not find: the entry itself is looked at)
    const there = (p) => { try { fs.lstatSync(p); return true; } catch (e) { return false; } };
    const wt = process.platform !== 'win32' || there(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps', 'wt.exe')) || String(process.env.PATH || '').split(path.delimiter).some((d) => d && there(path.join(d, 'wt.exe')));
    return { platform: process.platform, node: process.versions.node, claude: await claudeVersion(), terminal: wt, installed: inst, latest: (pluginsCache.pm && pluginsCache.pm.latest) || {}, outUpdates: outOn('outboundUpdates'), outPlugins: outOn('outboundPlugins'), outAll: pref('outbound') === true, limitsAt, limitsTried, limitsNone, now: Date.now(),
      remote: Object.assign({ on: config.value('remoteTailscale', false) === true }, server.remoteState()), inbox: { gmail: has('gmail'), slack: has('slack'), teams: has('teams') }, line };
  };
  const setupBusy = new Set();
  const pluginsView = async (refresh) => {
    const inst = (deps.pluginsInstalled || Plugins.installed)();
    const on = integrationsNow();
    refresh = !!refresh && outOn('outboundUpdates');   // (its versions asked of GitHub only while that may be done; else what is here)
    if (on.versions.on && (refresh || !pluginsCache.pm || Date.now() - pluginsCache.pmAt > 300000)) { pluginsCache.pm = await Plugins.pluginManager(inst, { refresh, run: deps.pluginsRun }); pluginsCache.pmAt = Date.now(); }
    if (on.git.on && (!pluginsCache.git || Date.now() - pluginsCache.gitAt > 60000)) {
      const folders = new Set(sessions().map((s) => s.cwd).filter(Boolean));
      try { for (const x of Past.list({ projectsDir: S.DEFAULTS.projectsDir, limit: 600 }).items || []) if (x.cwd) folders.add(x.cwd); } catch (e) {}
      pluginsCache.git = await Plugins.gitRepos([...folders].filter(isDir), { run: deps.pluginsRun }); pluginsCache.gitAt = Date.now();
    }
    const harnessProjects = !on.harness.on ? [] : [...new Set(((inst.harness && inst.harness.installs) || []).map((x) => x.project).filter(Boolean))].filter(isDir).map((p) => Object.assign({ folder: p, name: path.basename(p) }, Harness.stateOf(p))).filter((x) => x.installed);
    const g = on.goal2.on ? await goal2.list() : { installed: false, runs: [] };
    return {
      integrations: on,
      installed: Object.values(inst).map((x) => ({ name: x.name, version: x.newest, description: x.description, projects: x.installs.filter((i) => i.project).length, user: x.installs.some((i) => i.scope === 'user') })),
      outUpdates: outOn('outboundUpdates'),   // (off: no 全部更新, no 向 marketplace 重新查 - they would only be refused)
      pm: on.versions.on ? pluginsCache.pm : null, git: on.git.on ? pluginsCache.git : null, harness: harnessProjects, harnessOn: on.harness.on, daily: on.daily.on ? Plugins.dailyReport(inst) : { installed: false },
      selfHeal: on.selfHeal.on ? { installed: true, on: !fs.existsSync(Plugins.selfHealOff()) } : { installed: false },
      goal2: { installed: g.installed, runs: (g.runs || []).slice(0, 6), running: (g.runs || []).filter((x) => x.alive && x.status !== 'scheduled').length, total: (g.runs || []).length },   // (running: not one scheduled, waiting for its time)
    };
  };
  // 外掛整合分析 per folder (lib/pluginfit.js): {state: running|done|failed, at, result?, error?, applied?}. Kept in a
  // file, so an answer that took minutes is still there after the board restarts; one running is not (it ended with it).
  const fitFile = deps.pluginfitFile || path.join(DATA_DIR, 'pluginfit.json');
  const fits = new Map(); try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(fitFile, 'utf8')))) if (v && v.state !== 'running') fits.set(k, Object.assign({}, v, Array.isArray(v.applied) ? { applied: v.applied.filter((x) => !(x && x.ok === false && /^還沒加入 .* 這個 marketplace/.test(String(x.note || '')))) } : {})); } catch (e) {}
  const fitKey = (f) => path.normalize(f).replace(/[\\/]+$/, '').toLowerCase();
  const fitSave = () => { try { fs.mkdirSync(path.dirname(fitFile), { recursive: true }); fs.writeFileSync(fitFile, JSON.stringify(Object.fromEntries([...fits].filter(([, v]) => v.state !== 'running')), null, 1)); } catch (e) {} };
  const fitBusy = new Set();     // folders whose choices are being installed right now
  const fitAsking = new Set();   // folders with a question about their analysis being answered right now
  const fitWishing = new Set();  // folders with a wish being looked for outside right now (lib/skillwish.js)
  // CLAUDE.md 面板 (lib/claudemd.js): per folder ('*' = the office's 全域 one) its evaluation, its questions and the changes
  // proposed - kept in a file (an evaluation takes minutes); one running when the board ended is said to be unfinished.
  // What the board writes is backed up first, in claudemd-bak/ (復原 puts the last one back).
  const cmdFile = deps.claudemdFile || path.join(DATA_DIR, 'claudemd.json');
  const cmdBak = deps.claudemdBak || path.join(DATA_DIR, 'claudemd-bak');
  const cmds = new Map();
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(cmdFile, 'utf8')))) if (v && typeof v === 'object') { if (v.eval && v.eval.state === 'running') v.eval = { state: 'failed', at: v.eval.at, error: '看板重新啟動時評估還沒做完，按「重新評估」再做一次' }; cmds.set(k, v); } } catch (e) {}
  const cmdKey = (w) => (w ? fitKey(w) : '*');
  const cmdSave = () => { try { fs.mkdirSync(path.dirname(cmdFile), { recursive: true }); const tmp = cmdFile + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(cmds), null, 1)); fs.renameSync(tmp, cmdFile); } catch (e) {} };
  const cmdBusy = new Map();     // folder -> 'ask' | 'tweak': one question or tweak at a time per folder
  const cmdRaw = (abs) => CM.fileSha(abs);   // (the file's bytes as they are, as lib/claudemd.js apply checks them)
  // the evaluation of the 全域 one also reads other projects' CLAUDE.md (the ones the board knows, latest first): to compare
  const cmdOthers = () => {
    const seen = new Set(), out = [];
    let items = []; try { items = Past.list({ projectsDir: S.DEFAULTS.projectsDir, limit: 600 }).items || []; } catch (e) {}
    for (const c of sessions().map((s) => s.cwd).concat(items.map((x) => x.cwd))) {
      if (!c || seen.has(fitKey(c))) continue; seen.add(fitKey(c));
      // (read the one way the model is handed a file: lib/claudemd.js loadedFile - what Claude Code itself would receive)
      for (const n of ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')]) { const x = CM.loadedFile(path.join(c, n), 6000); if (x) out.push(Object.assign(x, { label: '其他專案' })); }
      if (out.length >= 15) break;
    }
    return out;
  };
  const cmdView = async (w) => {
    const list = CM.layers(w, { home: deps.home }), findings = CM.check(list, w), k = cmdKey(w), st = cmds.get(k) || {};
    const git = await Promise.all(list.map((f) => CM.gitState(f.abs, { run: gitRun })));
    const proposals = {};
    for (const [id, x] of Object.entries(st.proposals || {})) proposals[id] = { id, abs: x.abs, why: x.why, title: x.title, at: x.at, applied: x.applied || 0, undone: x.undone || 0, stale: !x.applied && cmdRaw(x.abs) !== x.hash, hunks: CM.diff(x.before, x.after).map((h) => Object.assign(h, { oldStart: h.oldStart + (x.line0 || 0), newStart: h.newStart + (x.line0 || 0) })) };
    // 復原 is offered while the file is as the board left it
    const undoAt = (abs) => { const b = CM.backups(abs, cmdBak), last = b[b.length - 1]; return last && cmdRaw(abs) === last.wrote ? last : null; };   // (hand: written with 直接編輯)
    // wide: a file more than this folder loads (yours, your rules, a folder above, an import outside it) - 套用 asks once more
    const u = list.map((f) => undoAt(f.abs));
    const outside = (abs) => { if (!w) return true; const r = path.relative(w, abs); return !r || r.startsWith('..') || path.isAbsolute(r); };
    return { global: !w, cwd: w, files: list.map((f, i) => ({ id: f.id, abs: f.abs, kind: f.kind, label: f.label, editable: f.editable && !f.cut, utf8: f.utf8, skipped: f.skipped, away: !!f.away, wide: f.kind === 'user' || f.kind === 'user-rule' || f.kind === 'parent' || ((f.kind === 'import' || f.kind === 'style') && outside(f.abs)), text: f.text, bytes: f.bytes, lines: f.lines, tokens: f.tokens, cut: f.cut, scoped: f.scoped || null, from: f.from || null, hops: f.hops || 0, git: git[i], sections: CM.sections(f.text), undoAt: (u[i] && u[i].at) || 0, undoHand: !!(u[i] && u[i].hand), hash: f.editable && !f.cut ? f.sha : '' })),
      findings, eval: st.eval || { state: 'none' }, thread: st.thread || [], proposals, busy: cmdBusy.get(k) || '', how: Style.view(w, { home: deps.home }) };
  };
  // a change Claude proposed, kept until it is applied or dropped (only its id comes from the page)
  const cmdPropose = (k, e, title, from) => {
    const st = cmds.get(k) || {}, id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    // line0: the lines above the part it changes, so its diff says the file's own line numbers
    let line0 = 0; try { const t = fs.readFileSync(e.abs, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'), at = t.indexOf(e.before); if (at > 0) line0 = t.slice(0, at).split('\n').length - 1; } catch (x) {}
    st.proposals = Object.assign({}, st.proposals, { [id]: { abs: e.abs, before: e.before, after: e.after, why: e.why, title, from, line0, hash: cmdRaw(e.abs), at: Date.now() } });
    // the oldest ones not applied go first when there are many
    const ids = Object.keys(st.proposals); if (ids.length > 40) for (const x of ids.slice(0, ids.length - 40)) delete st.proposals[x];
    cmds.set(k, st); return id;
  };
  const Wish = deps.skillwish || SkillWish;
  if (!deps.skillwish && !deps.noTimers) Wish.sweep();   // a key file a search left when the board ended mid-way
  // test seeds a conversion verify left in ~/.claude when the board ended mid-verify (lib/assets.js, review 2026-12-20)
  let seedErrors = [];
  if (!deps.noTimers) { try { seedErrors = Assets.clearVerifyLeftovers(channels.homeDir || os.homedir()).errors || []; } catch (e) { seedErrors = [String((e && e.message) || e)]; } }
  // 找外掛 (lib/skillwish.js): one wish at a time per folder, the others waiting their turn (three at most). What is
  // found is written into the folder's finished analysis (wished: candidates for later questions too; put among the
  // ones to install unless the list or the folder has it); one that comes back while there is none waits for the next
  // that finishes. All of it - the one looked for, the ones waiting, the ones waiting to be written in - is kept in a
  // file as it changes (review 2026-11-22: each was lost when the board started again, or ended at the wrong moment):
  // a board started again writes in what came back, and says of a wish it was still looking for that it was not
  // finished (it is not looked for again by itself: that costs). Each wish has an id written with its answer, so one
  // already written is never written again, whenever the board ended between the two files.
  const srcKey = (v) => String(v || '').toLowerCase().replace(/\/+$/, '');
  const wishQueue = new Map();   // folder -> [{cwd, text}] waiting
  const wishNow = new Map();     // folder -> {cwd, text} being looked for
  const lateWish = new Map();    // folder -> [{cwd, text, r}] come back with no finished analysis to be written into
  const wishFile = fitFile.replace(/\.json$/, '') + '-wish.json';
  const LATE_MAX = 8;   // (one looked for and three waiting at most, per folder: never reached)
  const wishId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const wishSave = () => {
    try {
      const o = {};
      for (const k of new Set([...wishQueue.keys(), ...wishNow.keys(), ...lateWish.keys()])) {
        const pending = [].concat(wishNow.has(k) ? [wishNow.get(k)] : [], wishQueue.get(k) || []), late = lateWish.get(k) || [];
        if (pending.length || late.length) o[k] = { pending, late };
      }
      if (!Object.keys(o).length) { fs.rmSync(wishFile, { force: true }); return; }
      fs.mkdirSync(path.dirname(wishFile), { recursive: true });
      const t = wishFile + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 1)); fs.renameSync(t, wishFile);
    } catch (e) {}
  };
  try {
    const w = (x) => x && typeof x.text === 'string' && typeof x.cwd === 'string';
    const find = (y) => y && typeof y.ref === 'string' && PluginFit.REF.test(y.ref) && typeof y.source === 'string' && PluginFit.GH_TREE.test(y.source);
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(wishFile, 'utf8')) || {})) {
      const late = (Array.isArray(v && v.late) ? v.late : []).filter((x) => w(x) && x.r && typeof x.r === 'object' && (x.r.ok ? Array.isArray(x.r.skills) && x.r.skills.every(find) : typeof x.r.error === 'string'));
      const cut = (Array.isArray(v && v.pending) ? v.pending : []).filter(w).map((x) => ({ id: x.id, cwd: x.cwd, text: x.text, r: { ok: false, error: '看板重新啟動時這個願望還沒找完，沒有結果；要的話請再許一次' } }));
      const all = late.concat(cut).slice(-LATE_MAX); if (all.length) lateWish.set(k, all);
    }
  } catch (e) {}
  // waiting ones written into the finished analysis there; taken off the file only after they are in it
  const flushLate = (k) => {
    const late = lateWish.get(k); const now = fits.get(k);
    if (!late || !late.length || !now || now.state !== 'done' || !now.result) return;
    for (const x of late) { try { writeWish(k, fits.get(k), x.cwd, x.text, x.r, x.id); } catch (e) {} }   // (a bad one left out)
    lateWish.delete(k); wishSave();
  };
  const startWish = (k, cwd, text, gen) => {
    const at = fits.get(k); if (!at || at.gen !== gen) return false;
    if (!outOn('outboundPlugins')) return false;   // (looked for outside: 對外連線 off - said in the answer)
    if (wishNow.has(k)) { const q = wishQueue.get(k) || []; if (q.length >= 3) return false; q.push({ id: wishId(), cwd, text }); wishQueue.set(k, q); wishSave(); return true; }
    return runWish(k, cwd, text, wishId());
  };
  const runWish = (k, cwd, text, id) => {
    const at = fits.get(k); if (!at) return false;
    wishNow.set(k, { id, cwd, text }); fitWishing.add(k); wishSave();
    const listed = [...((at.result && at.result.plugins) || []), ...(at.wished || [])];
    const have = new Set(listed.map((x) => x.ref)), haveSources = new Set(listed.map((x) => srcKey(x.source)).filter(Boolean));
    Promise.resolve().then(() => Wish.wish(cwd, text, have, { run: wishRun, haveSources }))
      .catch((e) => ({ ok: false, error: String((e && e.message) || e).slice(0, 200) }))
      .then((r) => {
        const now = fits.get(k);
        let written = false;
        if (now && now.state === 'done' && now.result) { try { writeWish(k, now, cwd, text, r, id); written = true; } catch (e) {} }
        if (!written) lateWish.set(k, (lateWish.get(k) || []).concat([{ id, cwd, text, r }]).slice(-LATE_MAX));
        wishNow.delete(k); fitWishing.delete(k);
        const q = wishQueue.get(k) || []; wishQueue.delete(k);
        wishSave();
        // waiting, and 外掛搜尋與推薦 switched off meanwhile: not looked for - each said so where its answer would go (review
        // 2026-12-02: they went on looking outside)
        if (q.length && !outOn('outboundPlugins')) {
          for (const w of q) { const off = { ok: false, error: outWho('outboundPlugins') + '關著，沒有去外面找' }; const at2 = fits.get(k); let put = false; if (at2 && at2.state === 'done' && at2.result) { try { writeWish(k, at2, w.cwd, w.text, off, w.id || wishId()); put = true; } catch (e) {} } if (!put) lateWish.set(k, (lateWish.get(k) || []).concat([{ id: w.id || wishId(), cwd: w.cwd, text: w.text, r: off }]).slice(-LATE_MAX)); }
          wishSave(); return;
        }
        // the next one waiting, in the analysis there now; the rest wait behind it
        for (let i = 0; i < q.length; i++) {
          if (!runWish(k, q[i].cwd, q[i].text, q[i].id || wishId())) continue;
          const rest = q.slice(i + 1); if (rest.length) { wishQueue.set(k, (wishQueue.get(k) || []).concat(rest)); wishSave(); }
          break;
        }
      });
    return true;
  };
  // what was found, written in - told by where it comes from: the same folder once (already on the list: counted);
  // another of a name already there numbered; one the folder has a skill of that name for already counted apart
  const writeWish = (k, now, cwd, text, r, id) => {
    if (id && (now.thread || []).some((t) => t.wishId === id)) return now;   // written already
    const known = new Map([...(now.result.plugins || []), ...(now.wished || [])].map((x) => [x.ref, srcKey(x.source)]));
    const sources = new Set([...known.values()].filter(Boolean));
    let onList = 0, installedAlready = 0, noName = 0; const found = [];
    for (const x0 of r.ok ? r.skills : []) {
      const src = srcKey(x0.source);
      if (sources.has(src)) { onList++; continue; }
      let ref = x0.ref; const [nm, rp] = ref.split('@');
      for (let i = 2; known.has(ref) && i < 10; i++) ref = nm + '-' + i + '@' + rp;
      if (known.has(ref)) { noName++; continue; }
      if (fs.existsSync(path.join(cwd, '.claude', 'skills', ref.split('@')[0]))) { installedAlready++; continue; }
      known.set(ref, src); sources.add(src); found.push(Object.assign({}, x0, { ref }));
    }
    const note = (n, t) => (n ? '\n\n（另有 ' + n + ' 個' + t + '）' : '');
    const a = !r.ok ? '沒有找成：' + r.error : (r.answer || '')
      + note(onList, '已經在上面的清單裡')
      + note(installedAlready, '在這個資料夾的 .claude/skills/ 裡已經有同名的 skill，沒有再列')
      + note(noName, '同名的太多，沒有列')
      + note(r.dropped, '的網址在 GitHub 上找不到 SKILL.md，沒有列進清單')
      + note(r.unsure, '這次連不上 GitHub 確認，沒有列進清單；可以再許一次')
      + note(r.versions, '的網址看起來指向某個版本（commit），看板只裝分支或標籤上的，沒有列進清單')
      + (found.length || onList || installedAlready || noName ? '' : '\n\n（沒有找到能直接安裝的：要有 GitHub 上、裡面有 SKILL.md 的資料夾網址）');
    const wished = found.concat((now.wished || []).filter((w) => !found.some((x) => x.ref === w.ref))).slice(0, 30);
    const entry = Object.assign({ q: '找外掛：' + text, a, at: Date.now(), wished: found.length, changed: !!found.length }, id ? { wishId: id } : {});
    const done = Object.assign({}, now, { wished, result: Object.assign({}, now.result, { plugins: (now.result.plugins || []).concat(found) }), thread: (now.thread || []).concat([entry]).slice(-30) });
    fits.set(k, done); fitSave(); return done;
  };
  // a board started again: what came back is written into the finished analyses there now
  for (const k of [...lateWish.keys()]) { try { flushLate(k); } catch (e) { lateWish.delete(k); } }
  wishSave();
  // a folder the board knows: of an open session, of a conversation of the last 30 days, or one Claude Code keeps
  // conversations for (as /api/harness)
  const knownFolder = (w) => {
    if (!isDir(w)) return false;
    const same = (c) => !!c && fitKey(String(c)) === fitKey(w);   // (as fitKey: case and a trailing slash do not matter)
    if (sessions().some((s) => same(s.cwd))) return true;
    try { if ((Past.list({ projectsDir: S.DEFAULTS.projectsDir, limit: 600 }).items || []).some((x) => same(x.cwd))) return true; } catch (e) {}
    try { return fs.readdirSync(S.DEFAULTS.projectsDir).some((n) => n.toLowerCase() === Past.dirKey(w)); } catch (e) { return false; }
  };
  const asideBusy = new Set();   // sessions with a side question being answered right now
  const explainBusy = new Set(); // harness suggestions (folder + id) being explained right now
  const setHidden = deps.hidden ? deps.hidden.set : (v) => config.setValue('hiddenSessions', v);
  // pinned conversations (first in the list): kept by the board, the same wherever the page is opened
  // the last pin number taken from each page for each conversation ("<page> <session>" -> { n, at }), kept 30 minutes from
  // its last use - by time, not by count. The page cancels a pin it gives up (30 s): one not yet sent is never sent, and
  // one being sent is taken whole within 5 minutes or dropped (Node's requestTimeout) - so none lands after its number
  // is let go
  const pinSeen = new Map(), PIN_KEEP = deps.pinKeepMs || 30 * 60e3;
  const pinnedList = () => { const v = config.value('pinnedSessions', []); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; };

  // Several tabs polling at once share one scan.
  let cache = { at: 0, list: [] };
  let war = { at: 0, data: null };
  const fresh = () => { cache.at = 0; war.at = 0; };
  // The conversations that would lose work, by the names the board shows (a conversation keeps its first words as its own
  // title: told by those, nobody knew which one it was - 2026-11-24).
  const working = () => {
    const a = channels.active(); if (!a.length) return a;
    let t = new Map(); try { t = new Map(sessions().map((s) => [s.sessionId, S.ownTitle(s)])); } catch (e) {}
    return a.map((x) => Object.assign({}, x, { title: t.get(x.sessionId) || x.title }));
  };
  // What stands in the way of a restart asked for by conversations (asked 2026-12-05: 「不要被你自己卡住」 - a conversation
  // asking for it, then waiting for it with a background command, kept it from ever happening: 'background' was itself).
  // Those conversations, their reply over, are not in the way: their background work ends with the board - they asked for
  // that. Still in the way while the reply is going (cut, the reply would be lost) or one waits for you. froms: the
  // conversations that asked (process.env.CLAUDE_CODE_SESSION_ID), as the caller says - not checked: whoever has the token
  // can stop the board with /api/shutdown force anyway, so this lets nobody do more than they already could. It keeps a
  // restart from cutting work by mistake; it is no lock.
  const restartBlockers = (froms) => working().filter((a) => !(a.status === 'background' && froms.has(a.sessionId)));
  // A restart asked for with whenIdle while something was in the way: the board waits for them itself, so nothing has to
  // keep asking (a script asking every 30 s, run from a conversation, is that conversation's background work) -
  // {froms, sameToo, until, whenIdle, timer}; up to RESTART_WAIT_MS, looked at every RESTART_POLL_MS. Another one asked
  // while it waits joins it (its conversation added, the earlier time limit kept); any other request leaves it as it is
  // (one refused, or with nothing to do, takes nothing back). It goes once the board restarts, the time is up, there is
  // no version left to go to, or the board is stopped (/api/shutdown).
  const RESTART_WAIT_MS = deps.restartWaitMs || 30 * 60000, RESTART_POLL_MS = deps.restartPollMs || 5000;
  let restartQueue = null, restartGoing = null, stopping = false;
  // Each restart asked for, and what became of it, one line in the board's log (asked 2026-12-25: 「看板重啟為什麼失敗沒提示」 -
  // nothing anywhere told whether one had been asked for, let alone why it did not happen). Conversations by id, no titles.
  const restartLog = (t) => { try { console.log('restart ' + new Date().toLocaleString('sv') + ' ' + VERSION + ': ' + t); } catch (e) {} };
  const whoOf = (list) => list.map((a) => String(a.sessionId).slice(0, 8) + ' ' + a.status).join(', ');
  // Why the last restart asked for did not happen: 'timeout', 'cancelled', 'none' (waited, and no version left to go to),
  // 'failed' (the new one cannot be started: this board stays), 'back' (it did not come up: this one was started again in
  // its place, scripts/start.js --back). Told by /api/ping to a page or a script that saw it asked for; a new one clears it.
  let restartEnded = deps.fellBack ? { why: 'back' } : null;
  // in the bell as well: nobody may be looking at the page when it comes to that, half an hour after it was asked for
  const restartTell = (title, text) => { try { notices.close('board-restart', 'asked again'); notices.open({ key: 'board-restart', kind: 'board', title, text }); } catch (e) {} };
  const restartGaveUp = (why, by) => {
    restartQueue = null; restartEnded = { why };
    restartLog('waited, not restarted: ' + why + (by && by.length ? ' (' + whoOf(by) + ')' : ''));
    if (why === 'timeout') restartTell('看板沒有重開：等到時間到了', (by && by.length ? by.map((a) => '「' + String(a.title || a.sessionId).slice(0, 30) + '」').join('、') + ' 一直在做事。' : '等的時候電腦睡著了，醒來已經過了時間。') + '現在跑的還是 ' + VERSION + '。要重開，再按一次更新或打 /session-board。');
  };
  // (-> whether there was one to call off: one waiting, or one still looking whether the new one can be started)
  const restartCancel = () => {
    const going = !!restartGoing && !restartGoing.last && !restartGoing.off, was = !!restartQueue || going;
    if (going) restartGoing.off = true;
    if (restartQueue) { clearTimeout(restartQueue.timer); restartEnded = { why: 'cancelled' }; restartLog('waiting, called off'); }
    restartQueue = null; return was;
  };
  const restartWait = (q) => { restartQueue = q; q.timer = setTimeout(restartTick, RESTART_POLL_MS); if (q.timer.unref) q.timer.unref(); };
  const restartJoin = (q) => {
    restartEnded = null; try { notices.close('board-restart', 'asked again'); } catch (e) {}
    const w = restartQueue; if (!w) return restartWait(q);
    for (const f of q.froms) w.froms.add(f);
    w.sameToo = w.sameToo || q.sameToo; w.until = Math.min(w.until, q.until);
  };
  // where the new one starts from, and its version
  const restartPlan = () => {
    const inst = (deps.pluginsInstalled || Plugins.installed)();
    const root = deps.boardRoot || Plugins.rootOf('session-board', inst, __dirname) || __dirname;
    let newest = VERSION; try { newest = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version || VERSION; } catch (e) {}
    return { root, newest };
  };
  // A newer board is known of, but a restart would not start it (2026-12-25: the button went by GitHub's version, the
  // restart by the folder the board runs from - on the developer's computer the monorepo's working copy, behind GitHub -
  // so it offered 0.101.1 and, pressed, said 0.98.5 was the newest and went away). Known of: GitHub's, as last asked
  // (boardSeen: kept here, the check itself is forgotten after an update), and the one Claude Code has installed.
  // -> {version, from: 'github'|'installed', start: what a restart would run, root, dev: it runs from a folder of its own,
  // which no plugin update changes} or null
  let boardSeen = '';
  // (as the disk has it: two spelled alike but for case are one folder or two, as that disk goes - a Mac's may be either)
  const sameFolder = (a, b) => { const on = (f) => { try { return fs.realpathSync.native(f); } catch (e) { return path.resolve(f); } }; return on(a) === on(b); };
  const boardHeld = (plan) => {
    if (newer(plan.newest, VERSION)) return null;   // a restart does get something newer
    const real = !deps.boardRoot || deps.pluginsInstalled, x = real ? (deps.pluginsInstalled || Plugins.installed)()['session-board'] : null;
    const c = auto && auto.checked(), cb = c && c.board;
    let gh = boardSeen; if (cb && cb.from === 'github' && newer(cb.newest, gh || '0')) gh = cb.newest;
    if (!outOn('outboundUpdates') || !isOn('versions')) gh = '';   // (switched off, or nothing to ask with: nothing said of GitHub)
    let version = VERSION, from = '';
    if (x && x.newest && newer(x.newest, version)) { version = x.newest; from = 'installed'; }
    if (gh && newer(gh, version)) { version = gh; from = 'github'; }
    else if (gh && from && gh === version) from = 'github';
    if (!from) return null;
    return { version, from, start: plan.newest, root: plan.root, dev: !(x && x.root && sameFolder(x.root, plan.root)) };
  };
  // q: {froms, sameToo, until, whenIdle}. Marked as restarting: for a short while the keep-alive task does not start the
  // old one in the moment between (the helper's start takes the mark away; one that never comes up is started by the
  // keep-alive task once the mark is old, lib/keepalive.js RESTARTING_MS). Looked at once more a moment later - a
  // conversation that began working since is not cut: called off (the page, seeing this version still answer, says so in
  // about 5 s; asked with whenIdle: waited for again). Only then a small helper, detached so it outlives this process,
  // waits for it to end and starts the new one (scripts/start.js --after): one called off leaves none behind, waiting for
  // this process to end to start it again. Asked again in that moment: the one restart, its conversations added.
  // Before this board ends, the new one is started once in a process of its own (scripts/try-board.js)
  // and has to answer - on a port of its own, with an empty home folder thrown away after, its timers and schedules off, so
  // it touches nothing of yours: one that cannot - a folder half written, a syntax error - would leave no board at all, as
  // the old one must go first (one port), and there is none to go back to when the folder it runs from is the one that
  // changed. The new folder's own try-board.js: this board's folder may be gone by now (an old version, cleared away by an
  // update). And it ends only once the helper has really started ('spawn'; one that cannot be started is told by 'error', a
  // moment later). A new one that loads and still does not come up: the helper starts this one again (--back).
  const restartCheck = deps.restartCheck || ((root) => new Promise((resolve) => {
    const js = [root, __dirname].map((d) => path.join(d, 'scripts', 'try-board.js')).find((f) => fs.existsSync(f));
    if (!js) return resolve('try-board.js is missing in ' + root);
    let home; try { home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-board-try-')); } catch (e) { return resolve(String(e.message || e)); }
    const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home }); delete env.CLAUDE_CONFIG_DIR;
    execFile(process.execPath, [js, root], { windowsHide: true, timeout: 20000, encoding: 'utf8', cwd: root, env }, (err, o, e) => {
      fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }, () => {});
      // (what it says went wrong, node's own warnings aside; none said: how it ended)
      const why = !err ? '' : err.killed ? 'no answer within 20 s' : (/^\w*Error\b.*$/m.exec(String(e)) || [String(e).split('\n').map((l) => l.trim()).filter((l) => l && !/^\((node:|Use `node)/.test(l)).pop() || 'it ended by itself (' + err.code + ')'])[0];
      resolve(why.slice(0, 300));
    });
  }));
  const restartNow = (plan, q) => {
    if (restartGoing) { for (const f of q.froms) restartGoing.froms.add(f); restartGoing.whenIdle = restartGoing.whenIdle || q.whenIdle; restartGoing.off = false; restartLog('asked for again while restarting: the same one'); return; }
    restartGoing = q; restartEnded = null; restartLog('going to ' + plan.newest + ' from ' + plan.root);
    const mark = () => { try { fs.mkdirSync(path.dirname(RESTARTING), { recursive: true }); fs.writeFileSync(RESTARTING, String(Date.now())); } catch (e) {} };
    const off = () => { restartGoing = null; try { fs.unlinkSync(RESTARTING); } catch (e) {} };
    const failed = (e) => {
      off(); restartEnded = { why: 'failed' }; const why = String((e && e.message) || e).slice(0, 300);
      restartLog('the new one cannot be started, this board stays: ' + why);
      restartTell('看板沒有重開：新的看板叫不起來', '要換成 ' + plan.newest + '（' + plan.root + '），現在跑的還是 ' + VERSION + '。原因：' + why);
    };
    mark();
    Promise.all([Promise.resolve().then(() => restartCheck(plan.root)).catch((e) => String((e && e.message) || e)), new Promise((r) => setTimeout(r, 300))]).then(([bad]) => {
      if (stopping) return off();   // stopped meanwhile (/api/shutdown): it stays stopped, and is not said to be restarting
      if (q.off) { off(); restartEnded = { why: 'cancelled' }; return restartLog('called off'); }
      if (bad) return failed(bad);
      const inWay = restartBlockers(q.froms);
      if (inWay.length) {
        off(); restartLog('called off, a conversation began working: ' + whoOf(inWay) + (q.whenIdle ? '; waiting again' : ''));
        if (q.whenIdle) { if (Date.now() <= q.until) restartJoin(q); else restartGaveUp('timeout', inWay); }
        return;
      }
      q.last = true;   // (no calling it off from here)
      mark();   // (from now on: the try above took its time)
      const back = sameFolder(plan.root, __dirname) ? [] : ['--back', __dirname];
      let h;
      try { h = spawn(process.execPath, [path.join(plan.root, 'scripts', 'start.js'), '--after', String(process.pid), '--port', String(port), '--boot-env'].concat(back), { detached: true, stdio: 'ignore', windowsHide: true, cwd: plan.root, env: boardEnv(process.env) }); } catch (e) { return failed(e); }
      h.once('error', failed);
      h.once('spawn', () => {
        if (stopping) { try { h.kill(); } catch (e) {} return off(); }
        restartGoing = null; h.unref(); endTogether(() => { stopSignIns(); channels.shutdown(); }); osExit(0);
      });
    });
  };
  // the queued one: looked at again until nothing is in the way, the time is up, or there is no longer a version to go to
  // (done just as the time ran out: restarted. Long past it - the computer slept through it: not, hours after it was asked)
  const restartTick = () => {
    const q = restartQueue; if (!q) return;
    const plan = restartPlan(), late = Date.now() - q.until, inWay = restartBlockers(q.froms);
    if (!(newer(plan.newest, VERSION) || (q.sameToo && plan.newest === VERSION))) return restartGaveUp('none');
    if (late > 0 && (inWay.length || late > RESTART_POLL_MS * 2)) return restartGaveUp('timeout', inWay);
    if (inWay.length) return restartWait(q);
    restartQueue = null; restartNow(plan, q);
  };
  const sessions = () => {
    const now = Date.now();
    if (now - cache.at > 1000) {
      const views = channels.list().map((c) => ({
        sessionId: c.sessionId, cwd: c.cwd, title: c.title, status: channels.status(c), since: c.changedAt, unread: channels.unread(c),
      }));
      // A conversation process this server ended is not alive, whatever the OS
      // says: while this process still holds the child's handle, Windows
      // reports the pid as existing, and the child's registry file stays behind.
      const pidAlive = (pid) => !channels.deadPids.has(pid) && S.pidAlive(pid);
      noteBoardStarted(views.map((v) => v.sessionId));
      S.setCodes(allCodes());
      const list = S.buildSessions({ channels: views, pidAlive, titles: config.value('movedTitles', {}), customTitles: customTitles() }, now);
      const known = boardStarted(), hideProg = pref('hideProgramSessions'), sec = bySecretary(), opened = openedBy();
      for (const s of list) {
        if (sec.has(s.sessionId)) { s.secretary = true; s.programHidden = true; }
        if (inHiddenFolder(s.cwd)) { s.folderHidden = true; s.programHidden = true; }
        if (s.owner === 'board') continue;
        if (byProgram({ sid: s.sessionId, entry: s.entrypoint, src: s.entrypoint ? '' : firstSource(s.sessionId, s.cwd), bare: s.headless && !s.parked && !s.entrypoint }, known)) { s.byProgram = true; if (hideProg) s.programHidden = true; }
      }
      if (keeper) for (const s of list) if (keepable(s)) s.kept = keeper.isKept(s.sessionId);
      for (const s of list) if (s.cwd) s.next = nextFor(s.cwd);
      const hidden = new Set(hiddenList()), pinned = new Set(pinnedList());
      const groups = sideGroups(), placeOf = Groups.placer(groups);
      const quietDays = autoHideDays(), shownAt = config.value('shownAt', {}) || {};
      cronListed = new Set(list.map((s) => s.sessionId));
      for (const s of list) {
        // When anything was last written to its transcript: what "busy, but nothing has happened for a while" is told by.
        try { const f = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir); if (f) s.activeAt = Math.round(fs.statSync(f).mtimeMs);
          // stopped on a step the auto mode refused, not answered yet: it waits for you to authorize it (asked 2026-12-03) - also while it
          // goes on with something else (asked 2026-12-22: the bar asked for it, the dot stayed green). One
          // that is 'waiting' (a question, a permission) is not marked: it is yours and amber already (lib/sessions.js groupOf), the bar shows all the same
          if (f && s.status !== 'waiting' && s.group !== 'stale' && require('./lib/history').deniedOpen(f)) {
            // (answered from here, and Claude has not read it yet - it reads what you send when the step it is on ends)
            const c = s.owner === 'board' ? channels.get(s.sessionId) : null, told = c && c.yoursAt && !(c.unsent && c.unsent.length) && c.yoursAt > require('./lib/history').deniedAt(f);
            if (!told) { s.blocked = true; s.group = 'yours'; } } } catch (e) {}
        // (ownTitle: its title without the words not sent yet, which stand in for one below - what another conversation is told
        // (/api/peer-asleep), a copy is called and the daily report says: of the same row, so it cannot be out of step with what is in the box now - review 2026-12-31)
        // Opened but nothing sent yet: the page keeps it out of every list (it is shown only to the one typing in it).
        if (s.owner === 'board' && channels.isEmpty) { const c = channels.get(s.sessionId); s.ownTitle = s.title || ''; if (c && channels.isEmpty(c)) s.notStarted = true; if (c && c.draft) { s.draft = c.draft; if (!c.title) s.title = '草稿：' + c.draft.replace(/\s+/g, ' ').trim().slice(0, 40); } if (c && c.stash) { s.stash = c.stash; if (!c.title && !c.draft) s.title = '暫存：' + c.stash.replace(/\s+/g, ' ').trim().slice(0, 40); } const hn = c && channels.held ? channels.held(c) : 0; if (hn) { s.held = hn; if (!c.title && !c.draft && !c.stash) s.title = '還沒送出：' + hn + ' 個附件'; } }
        if (s.owner === 'board') { const c = channels.get(s.sessionId); if (c && c.agent) s.agent = c.agent; }   // the role it runs as
        if (s.owner === 'board') { const c = channels.get(s.sessionId); if (c) { s.resultAt = c.lastResultAt || 0; s.seenAt = c.lastSeenAt || 0; } }   // its newest reply, and when you last read it: the page tells by it whether that reply is on it
        if (s.owner === 'board') { const c = channels.get(s.sessionId); if (c && c.handedOff) s.handedOff = c.handedOff; if (c && c.handedFrom) s.handedFrom = c.handedFrom; }   // cross-provider handoff marks, shown in the list (2026-12-11)
        if (s.owner === 'board') { const c = channels.get(s.sessionId); if (c && isTurnProvider(c.provider)) { s.provider = c.provider; s.codexUsage = c.codexUsage || null; s.copilotUsage = c.copilotUsage || null; s.geminiUsage = c.geminiUsage || null; s.agyUsage = c.agyUsage || null; s.modelSeen = c.modelSeen || s.modelSeen || ''; s.ctxInfo = c.ctxInfo || null; s.compactCount = typeof c.compactCount === 'number' ? c.compactCount : null; s.compactPartial = !!c.compactPartial; s.providerId = (c.provider === 'codex' ? c.threadId : c.provider === 'copilot' ? c.copilotSessionId : c.provider === 'gemini' ? c.geminiSessionId : c.provider === 'antigravity' ? c.agySessionId : '') || ''; s.msgCount = typeof c.msgCount === 'number' ? c.msgCount : (c.log || []).filter((x) => x.role === 'user' || x.role === 'assistant').length; s.msgPartial = !!c.msgPartial || (typeof c.msgCount !== 'number' && (c.log || []).length >= LOG_MAX_ITEMS); const last = [...(c.log || [])].reverse().find((x) => x.role === 'user' && !Delivered.isAsk(x.text)); if (last) { s.lastUser = String(last.text || '').slice(0, 200); s.saidAt = last.ts || s.saidAt; s.activeAt = Math.max(s.activeAt || 0, (c.log[c.log.length - 1] || {}).ts || 0); } } }
        // the schedules it made that are still to come (kept running for them - keptForCrons); a terminal's conversation's
        // too (asked 2026-12-03: listed on the 排程 page) - they run while its window stays open, the board cannot keep it
        { const c = s.owner === 'board' ? channels.get(s.sessionId) : null; if (c || (s.owner !== 'board' && s.cwd)) { const cr = cronsOf(s.sessionId, c ? c.cwd : s.cwd); if (cr.length) s.crons = cr.map((x) => ({ id: x.id, next: x.next, recurring: x.recurring, cron: String(x.cron || ''), prompt: String(x.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 2000) })); } }
        // Whether it asks before acting: what its process said (after the first message), else what it will be started with.
        if (s.owner === 'board') { const c = channels.get(s.sessionId); if (c) { if (c.proc && c.accountId && !isTurnProvider(c.provider)) s.accountId = c.accountId;   /* the Claude account its process runs under now; none running: the next message takes the one in use */
          s.mode = channels.effectiveMode(c); s.modeDefault = s.mode; s.modeInherited = channels.inheritsMode(c); if (!isTurnProvider(c.provider) && !c.boardInternal) { s.modeBase = channels.baseMode(c); s.modeFolder = !!channels.folderMode(c.cwd); s.modeNow = channels.modeUntilDone(c); } s.access = channels.accessFor ? channels.accessFor(c) : ''; s.accessSource = channels.accessSourceFor ? channels.accessSourceFor(c) : ''; s.accessDetail = channels.accessDetailFor ? channels.accessDetailFor(c) : null; s.model = c.model || ''; s.effort = c.effort || ''; s.modelSeen = c.modelSeen || ''; } }   // modeDefault kept equal for a page that still reads it (2026-12-11)
        if (hidden.has(s.sessionId)) s.hidden = true;
        if (pinned.has(s.sessionId)) s.pinned = true;
        // the group it is in on the left, and whether you put it there yourself (else its folder did)
        if (groups.groups.length) { const [g, own] = placeOf(s.sessionId, s.cwd, handedFromOf); if (g) s.grp = g; if (own) s.grpOwn = true; }
        // its fixed name, when the board gives it one (the ID button copies it)
        // (only one written down - the one it runs or will run under; one worked out here could still change when written
        // down, a clash made its own - review 2026-12-01)
        { let code = ''; try { code = Codes.kept(config.value, s.sessionId, config.setValue); } catch (e) {} if (code) s.code = code; }
        // When you last said something in it: what the left list is ordered by (lib/past.js saidAtOf; after the first look only what was added to the transcript is read).
        try { const f = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir); if (f) { if (!s.modelSeen && !isTurnProvider(s.provider)) s.modelSeen = S.lastModel(f);   // (a terminal's, or one from before the board wrote it down)
          const d = Past.saidOf(f); s.saidAt = d.at; if (d.text) s.lastUser = d.text; } } catch (e) {}
        // opened by the board itself; nothing said in it since but what it was opened with: those words are not yours
        { const o = opened[s.sessionId] || (s.secretary ? { by: 'line' } : null); if (o && o.by) { s.openedBy = { by: o.by, name: o.name || '', at: o.at || 0 }; if (s.saidAt && Math.abs(s.saidAt - o.at) < 60000) s.saidByBoard = true; } }
        // The line under the name: the latest thing you said - from the transcript (above), the same reading as when you
        // said it. The status line's record only where the transcript gives none: it misses some (2026-11-23).
        // (The status line also records what Claude Code put in your place, e.g. <task-notification>: not something you said.)
        // Nothing new in it for a number of days (a setting; 7 unless changed, 0 = never): it leaves the list by itself.
        // "New" is anything written to its transcript, anything you said, a change of its state - or your putting it
        // back on the list (shownAt). One that is working or waiting for you is never hidden.
        if (!s.hidden && quietDays > 0 && !['busy', 'waiting', 'background'].includes(s.status)) {
          const last = Math.max(s.activeAt || 0, s.saidAt || 0, s.since || 0, Number(shownAt[s.sessionId]) || 0);
          if (last && now - last > quietDays * 86400000) { s.hidden = true; s.autoHidden = Math.floor((now - last) / 86400000); }
        }
        if (/^\s*</.test(s.lastUser || '')) s.lastUser = '';
      }
      cache = { at: now, list };
      try { trackCollabNames(list); } catch (e) {}   // a collaboration member whose registered name changed: written in the ledger (after the list is kept: telling a member asks for it)
    }
    return cache.list;
  };
  // The permission mode Claude Code starts in on this computer, from the user's own settings (read at most every five seconds);
  // dir: another account's folder; anew: now.
  const dms = new Map();
  const defaultMode = (dir, anew) => { const at = dir || path.join(os.homedir(), '.claude'), hit = dms.get(at); if (hit && !anew && Date.now() - hit.at < 5000) return hit.v; const v = settingsMode(path.join(at, 'settings.json')); dms.set(at, { at: Date.now(), v }); return v; };
  const find = (sid) => { fresh(); return sessions().find((x) => x.sessionId === sid); };
  // a title a page sent: one that reads as what is typed and not sent (a page opened before 0.114.3) gives way to the conversation's own
  const titleSent = (sid, t) => { t = typeof t === 'string' ? t : ''; if (S.sentTitle(t)) return t; const s = sid && find(sid); return s ? S.ownTitle(s) : ''; };
  // For a read (a conversation's messages, figures, compactions, a step, a picture, its changes - they use its id and
  // folder, which do not change): the list as it is kept, at most a second old; only one not on it - made a moment ago -
  // is looked for on a new list. find() throws the kept list away each time: measured 2026-12-24 with 97 conversations,
  // /api/stats (asked every 6 seconds by an open conversation) took 205 to 409 ms and the board answered nothing else
  // meanwhile, all of it the list built again. What acts on a conversation still uses find().
  const look = (sid) => sessions().find((x) => x.sessionId === sid) || find(sid);
  // The list as a page shows it: one only answering the board's question about its files is not at work (channels.shownStatus).
  // What the board itself goes by - what may be ended, sent to, restarted - is sessions().
  const shownList = () => sessions().map((s) => {
    const c = s.owner === 'board' && s.status === 'busy' ? channels.get(s.sessionId) : null; if (!c || !c.askTurn || channels.shownStatus(c) === 'busy') return s;
    return Object.assign({}, s, { status: 'idle', group: s.blocked || channels.unread(c) ? 'yours' : 'quiet' });
  });
  // ── which files a conversation handed over (lib/delivered.js) ──
  const handed = new Delivered.Kept(() => config.value('delivered', {}), (v) => config.setValue('delivered', v));
  channels.onTold = (sid) => handed.told(sid);
  // what its replies named and said they hand over: its transcript, or (Codex, Copilot, Gemini) what the board keeps of it. null: nothing to read
  const saidOfFiles = async (s) => {
    const c = channels.get(s.sessionId);
    if (c && isTurnProvider(c.provider)) return Object.assign(Changes.namedOf(c), { log: c.log || [] });
    const file = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
    return file ? Changes.named(file) : null;
  };
  const check80 = (raws, cwd) => { const out = []; for (let i = 0; i < raws.length; i += 80) out.push(...F.check(raws.slice(i, i + 80), cwd)); return out; };
  // The files its replies named that are there, newest first, each once. deliv: handed over; by: 'said' by itself, 'guess'
  // (it was never told how to say so), 'you' (what you pressed, above both); now: in the turn under way or just ended.
  const givenOf = (s, n) => {
    const k = handed.of(s.sessionId), key = Delivered.keyOf, own = s.cwd ? key(s.cwd) : '', out = new Map();
    const tidy = (h) => Object.assign(h, { abs: h.abs.replace(/(?<=[^:\\/])[\\/]+$/, '') });   // (a folder written with and without its last backslash is one)
    const put = (h, x) => { tidy(h); const kk = key(h.abs); if (kk === own || out.has(kk)) return; out.set(kk, Object.assign(x, h)); };   // (its own folder is where it works, not something it handed over)
    const decl = n.decl.slice(-300), found = check80(decl.map((d) => d.raw), s.cwd);
    const said = Delivered.gather(decl.map((d, i) => (found[i] ? Object.assign({ hit: found[i], abs: found[i].abs, mtime: (Delivered.stat(found[i].abs) || {}).mtime || 0 }, d) : null)).filter(Boolean)).files;
    for (const d of said.values()) put(d.hit, { at: d.at, ref: d.id, raw: d.raw, deliv: true, by: 'said', now: d.turn === n.turnAt });
    // never told: guessed - what was first named before it said so by itself, or was told how to (named again since, it is no less so)
    const since = Math.min(k.told || Infinity, n.decl.length ? n.decl[0].turn || n.decl[0].at : Infinity);
    const named = n.paths.slice().sort((x, y) => y.at - x.at).slice(0, 300), hits = check80(named.map((x) => x.raw), s.cwd);
    // (by the file, however it was written: its name one time, its whole path another)
    const first = new Map(); named.forEach((x, i) => { if (hits[i]) { const kk = key(hits[i].abs); first.set(kk, Math.min(first.get(kk) || Infinity, x.first)); } });
    named.forEach((x, i) => { const h = hits[i]; if (!h) return; if (h.kind !== 'dir' && F.isPage(h.abs)) h.page = true; const g = first.get(key(h.abs)) < since && Delivered.looksGiven(h, s.cwd); put(h, { at: x.at, ref: x.id, raw: x.raw, deliv: g, by: g ? 'guess' : undefined, now: x.at >= n.turnAt }); });
    for (const m of Object.values(k.marks)) {
      if (!m || typeof m.abs !== 'string') continue;
      const have = out.get(key(m.abs));
      if (have) { Object.assign(have, { deliv: !!m.on, by: 'you' }); continue; }
      const h = m.on ? F.check([m.abs], s.cwd)[0] : null; if (h) put(h, { at: m.at, deliv: true, by: 'you', now: ((Delivered.stat(h.abs) || {}).mtime || 0) >= n.turnAt });
    }
    const all = [...out.values()].sort((x, y) => y.at - x.at);
    let d = 200, o = 100;   // (newest first; the many files only named do not push out one handed over)
    return all.filter((x) => (x.deliv ? d-- : o--) > 0);
  };
  // A page of the conversation without the lines that only say again what was handed over before (h.items: copied where changed)
  const sayOnce = async (s, h) => {
    if (!(h.items || []).some((x) => x && x.role === 'assistant' && Delivered.declaredIn(x.text).length)) return;
    try {
      const n = await saidOfFiles(s); if (!n || n.decl.length < 2) return;
      // (where it was written to be, not searched for by its name: that walks the folder, and this is read at every reply)
      const again = Delivered.gather(n.decl.map((d) => { const abs = F.resolve(d.raw, s.cwd), st = abs && Delivered.stat(abs); return st ? Object.assign({ abs, mtime: st.mtime }, d) : null; }).filter(Boolean)).again;
      if (!again.length) return;
      const by = new Map(); for (const a of again) { if (!by.has(a.ref)) by.set(a.ref, new Set()); by.get(a.ref).add(a.raw); }
      h.items = h.items.map((x) => (x && by.has(x.id) ? Object.assign({}, x, { text: Delivered.without(x.text, by.get(x.id)) }) : x));
    } catch (e) {}
  };
  // A turn is over: documents it made and spoke of without saying whether they are handed over are asked about, each once.
  // Not in a conversation of the LINE secretary's, nor in one working with others (what is said there is mostly to them).
  channels.onTurnDone = async (c) => {
    const sid = c.sessionId;
    if (bySecretary().has(sid) || collabList().some((x) => x.state === 'active' && x.members.some((m) => m.sessionId === sid))) return;
    const n = await saidOfFiles(c); if (!n || !n.turnAt) return;
    const said = new Set(), k = handed.of(sid), now = n.paths.filter((x) => x.at >= n.turnAt); if (!now.length) return;
    for (const h of check80(n.decl.filter((d) => d.turn === n.turnAt).map((d) => d.raw), c.cwd)) if (h) said.add(Delivered.keyOf(h.abs));
    const hits = check80(now.map((x) => x.raw), c.cwd).filter((h) => h && h.kind !== 'dir').map((h) => Object.assign(h, Delivered.stat(h.abs) || { mtime: 0, born: 0 }, { page: F.isPage(h.abs) }));
    const ask = Delivered.missed(hits, n.turnAt, c.cwd, new Set([...said, ...k.asked, ...Object.keys(k.marks)]));
    // (written down - or at least kept here - before it is asked: a database that takes nothing must not ask at every turn)
    if (ask.length) { const was = handed.asked(sid, ask); if (!channels.askDelivered(sid, Delivered.ASK(ask))) handed.unasked(sid, was); }
  };
  let looking = false, closed = false;   // closed: the board has stopped listening - no more rounds, no step of its start
  const stopOnClose = [];   // the timers of this part: cleared when the board closes
  const ended = deps.readEnded || endedReader();
  const watch = async () => {
    if (!keeper || looking || closed) return;
    looking = true;
    try {
      const open = sessions().filter(keepable);
      const parked = new Set(open.filter((s) => s.parked).map((s) => s.sessionId));
      const need = keeper.observe(open.map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title, pid: s.pid })), Date.now(), ended());
      if (need.length) {
        // A parked session's process is the background worker, not what you typed to start it: it comes back the way
        // sessions in its folder are started. The others come back with their own command line.
        const lines = await commandLines(need.filter((n) => !parked.has(n.sessionId)).map((n) => n.pid));
        for (const n of need) { if (parked.has(n.sessionId)) keeper.setCommand(n.sessionId, keeper.defaultCommand(n.cwd)); else if (lines[n.pid]) keeper.setCommand(n.sessionId, lines[n.pid]); }
      }
    } catch (e) {} finally { looking = false; }
  };
  // Opens kept sessions again. to: 'terminal' (a window each, with the flags it
  // was started with) or 'board' (a conversation on this page).
  // cont: sessions that were cut off in the middle of a turn are told to pick the work up again.
  const restore = async (sids, to, cont) => {
    const done = [], failed = [], continued = [];
    for (const sid of sids) {
      const k = keeper && keeper.get(sid);
      const fail = (why) => failed.push({ sessionId: sid, title: k ? k.title : '', error: why });
      if (!k) { fail('看板沒有這個 session 的紀錄'); continue; }
      if (channels.get(sid)) { fail('它已經在看板裡了'); continue; }
      if (sessions().some((s) => s.sessionId === sid)) { fail('它已經開著了'); continue; }
      if (!isDir(k.cwd)) { fail('它的資料夾已經不存在：' + k.cwd); continue; }
      if (!S.findTranscript(sid, k.cwd, S.DEFAULTS.projectsDir)) { fail('找不到它的對話紀錄（可能已被 Claude Code 清掉）'); continue; }
      const pick = !!cont && Past.interrupted(S.findTranscript(sid, k.cwd, S.DEFAULTS.projectsDir));
      if (to === 'board') { const c = channels.create(k.cwd, sid); c.title = k.title; keeper.forget([sid]); if (pick) channels.send(sid, CONTINUE_PROMPT, undefined, '', undefined, { hand: true }); }
      else { openTerminal(terminalArgs(sid, k.cwd, true, k.command, undefined, pick ? CONTINUE_PROMPT : '', naming(sid))); keeper.markRestoring(sid); await sleep(700); }   // one at a time: windows opened together land on top of each other
      done.push(sid);
      if (pick) continued.push(sid);
    }
    fresh();
    return { ok: true, done, failed, continued };
  };
  if (keeper) {
    // The first look tells which sessions are open now; only then is "was open last time and is not now" known.
    // Each step on its own: one that fails (a registry file half written, a folder that is gone, a terminal that will not
    // open) is written to the log and the rest still happens - an error here used to end the board as it started.
    const step = async (what, fn) => { if (closed) return; try { await fn(); } catch (e) { console.error(new Date().toISOString() + ' at start, ' + what + ' failed: ' + String((e && e.stack) || e).slice(0, 600)); } };
    const starting = setTimeout(async () => {
      await step('the first look at the sessions', () => watch());
      await step('refreshing the start-at-login file', () => autostart.refresh(path.join(__dirname, 'scripts', 'start.js')));
      await step('refreshing the keep-alive file', () => Keepalive.refresh(path.join(__dirname, 'scripts', 'start.js')));
      await step('putting back what was taken away while the plugin was not installed', () => { const r = require('./lib/keepalive').restoreRemoved(path.join(__dirname, 'scripts', 'start.js'), Keepalive, autostart); if (r) { console.log(new Date().toISOString() + ' installed again: ' + r); setupForget(); } });
      await step('the keep-alive task on a new install', () => { const r = require('./lib/keepalive').firstStart(path.join(__dirname, 'scripts', 'start.js'), Keepalive); if (r) { console.log(new Date().toISOString() + ' new install: bringing the board back when it stops - ' + r); setupForget(); } });
      await step('bringing the kept sessions back', async () => { if (config.load().autoRestore && leading()) { const r = keeper.restorable(); if (r.length) await restore(r.map((x) => x.sessionId), 'terminal', config.load().autoContinue); } });
    }, 3000);
    stopOnClose.push(starting, setInterval(watch, 10000));
    // A finished month is saved without anyone having to open it.
    stopOnClose.push(setTimeout(() => monthly.ensurePrevious(), 60000));
    stopOnClose.push(setTimeout(() => { monthly.addRoles().catch(() => {}); }, 120000));   // months stored before there were per-role figures
    stopOnClose.push(setInterval(() => monthly.ensurePrevious(), 6 * 3600000));
    for (const t of stopOnClose) t.unref();
  }
  const monthly = deps.monthly || new Monthly();
  const statsExtra = (cwd) => ({ windows: channels.modelWindows, limit: (model) => limitFor(cwd, model) });
  // gathered by cc-statusline, only read here. The top-level figures are always the current
  // *Claude* account's, even while the queue sits on Codex/Copilot, so quotaFor names whose
  // they are and the card does not draw them under the other name (2026-12-19); the current
  // provider's own figures ride along as providerQuota below.
  const quota = () => {
    const cur = accounts.currentItem();
    // the figures for whoever the queue sits on, when that is not Claude:
    // Codex's real windows, or Copilot's / Gemini's unknown with its reason
    // (neither has a source that does not need its credentials). Another
    // known plan's figures are not this item's: no windows ride along to be
    // drawn under its name, only the mismatch said in words (the queue
    // row's own status, stale-aware).
    let providerQuota = null;
    if (cur && cur.provider !== 'claude') {
      const pq = readProviderQuota(cur.provider);
      providerQuota = planMismatchOf(cur, pq)
        ? Object.assign({}, pq, { provider: cur.provider, fiveHour: null, sevenDay: null, fiveHourState: '', sevenDayState: '', windows: [],
            planMismatch: true, unknown: accounts.availability(cur).status })
        : Object.assign({ provider: cur.provider }, pq);
    }
    return Object.assign(readQuota(quotaFileFor(accounts.envFor().configDir)), {
      quotaFor: { provider: 'claude', accountId: accounts.envFor().id },
      providerQuota,
    });
  };
  // accounts: the Claude registry (war room, settings); queue/sources/currentItem: the unified relay queue
  // the user assembled (2026-12-11), with availability and the relay preview worked out server-side
  // Asset ledger summary for switch/relay warnings (2026-12-18): red/yellow
  // counts per provider, cached a minute - inventory scans plugin folders and
  // accountsView rides the quota poll. The full ledger is /api/assets.
  let assetCache = { at: 0, summary: null };
  const assetSummary = () => {
    if (Date.now() - assetCache.at < 60000 && assetCache.summary) return assetCache.summary;
    try {
      const inv = Assets.inventory(channels.homeDir || os.homedir(), '', { modelMap: pref('modelMap') || {}, promptHooks: pref('portabilityPromptHooks') !== false });
      // .plain: the reader's counts (to do / lost / differs), what the switch warning says since 2026-12-24
      const summary = {};
      for (const p of Object.keys(inv.summary)) summary[p] = Object.assign({}, inv.summary[p], { plain: inv.plain.summary[p] });
      assetCache = { at: Date.now(), summary };
    }
    catch (e) { assetCache = { at: Date.now(), summary: null }; }
    return assetCache.summary;
  };
  const accountsView = () => {
    // a duplicate mark whose account was signed in again in a terminal comes off at this look
    // (2026-12-15, lib/accounts.js recheckSame): who is asked of the CLIs, a few minutes apart
    const whoById = {};
    for (const a of accounts.queue()) whoById[a.id] = who.claude(whoDir(a.id));
    if (accounts.recheckSame(whoById)) { /* view below reads the cleared state */ }
    return { accounts: accounts.view().map(withWho), current: accounts.state.current, threshold: accounts.state.threshold, relay: accounts.relayDue(), relayJob: relayJobView(),
    queue: accounts.queueView().map(withWho), sources: accounts.sourcesView().map(withWho), currentItem: accounts.state.currentItem, defaultProvider: accounts.defaultProvider(),
    // the current provider's figures ride with every accounts answer, so a
    // switch redraws the quota card whole at once: merged over the old data
    // without this, Copilot/Gemini showed bare 「額度未知」 (no reason) until
    // the next /api/quota poll, while the mode line promised the reason
    // (2026-12-21 review)
    providerQuota: quota().providerQuota,
    geminiProject: pref('geminiProject'),   // what the Gemini sign-in form starts with
    signIns: ['codex', 'gemini', 'copilot', 'antigravity'],   // whose sign-in this board asks about and can do (the page is the newest on disk; a board from before one of them does not name it)
    sharedSync: accounts.sharedSync || [], assetSummary: assetSummary() };   // copied settings/MCP reconciled at start and before a switch; conflicts are said in settings (2026-12-15)
  };

  // ── schedules: what the runner needs from the board ──
  // The mode a session runs in, from the end of its transcript ("bypassPermissions", "auto", …).
  const modeOf = (s) => {
    try {
      const f = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir); if (!f) return '';
      const size = fs.statSync(f).size, len = Math.min(size, 512 * 1024), fd = fs.openSync(f, 'r'), b = Buffer.allocUnsafe(len);
      try { fs.readSync(fd, b, 0, len, size - len); } finally { fs.closeSync(fd); }
      const m = [...b.toString('utf8').matchAll(/"type":"permission-mode","permissionMode":"([A-Za-z]+)"/g)].pop();
      return m ? m[1] : '';
    } catch (e) { return ''; }
  };
  // What became of a message handed to a session, by the mark put in it: 'delivered' when the receiver's transcript
  // holds it as a message given to its Claude, 'held' when it holds the note that the message is being kept back
  // for its user's approval, '' when neither is there yet. The mark alone proves nothing: the "held" note quotes
  // the start of the message, mark included (2026-11-15: a held message was reported as delivered that way).
  const peerSeen = (s, mark) => {
    // Read in pieces from up to 16 MB before the end: a session writes a lot after a message arrives (612 KB in
    // three minutes, measured 2026-11-15 - the line looked for was already outside a 256 KB tail), and a whole
    // transcript must never be read at once.
    let fd;
    try {
      const f = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir); if (!f) return '';
      const size = fs.statSync(f).size, PIECE = 1024 * 1024; fd = fs.openSync(f, 'r');
      const b = Buffer.allocUnsafe(PIECE); let pos = Math.max(0, size - 16 * PIECE), rest = '', held = false;
      while (pos < size) {
        const n = fs.readSync(fd, b, 0, Math.min(PIECE, size - pos), pos); if (n <= 0) break; pos += n;
        const lines = (rest + b.toString('utf8', 0, n)).split('\n'); rest = lines.pop();
        for (const line of lines) {
          if (!line.includes(mark)) continue;
          if (line.includes('"type":"user"') && line.includes('cross-session-message')) return 'delivered';
          if (line.includes('Held peer message')) held = true;
        }
      }
      return held ? 'held' : '';
    } catch (e) { return ''; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} } }
  };
  // The permission mode a terminal session runs in: what its transcript last recorded, and for a session that
  // has not written one yet (just opened), what it was started with.
  const sessionMode = async (s) => {
    const m = modeOf(s); if (m) return m;
    const known = keeper && keeper.get && keeper.get(s.sessionId);
    let cmd = known && known.command ? known.command : '';
    if (!cmd && s.pid) { try { cmd = (await commandLines([s.pid]))[s.pid] || ''; } catch (e) {} }
    return /--dangerously-skip-permissions/.test(cmd) ? 'bypassPermissions' : '';
  };
  // What the board sends by itself, to any conversation and for any reason, is held to a number an hour (lib/autocap.js)
  const cap = new AutoCap({ read: () => config.value('autoSends', {}), write: (v) => config.setValue('autoSends', v),
    stopped: (sid) => notices.openList().some((n) => n.key === 'auto-cap:' + sid),
    stop: (sid, n, again) => {
      const c = channels.get(sid), s = cache.list.find((x) => x.sessionId === sid), name = (c && c.title) || (s && S.ownTitle(s)) || sid.slice(0, 8);
      const text = '看板在一小時內已經自動送了 ' + n + ' 則訊息給它，次數不正常，先停下來免得一直耗用額度。你自己送的訊息不受影響。看過對話確定沒問題後，把這則通知按掉，看板才會恢復自動送。';
      if (!again) { try { (deps.tell || tell)('看板停止自動送訊息：' + name, text, sid); } catch (e) {} }
      // (no sessionId: a notice of a session is put away by itself when that session ends)
      notices.open({ key: 'auto-cap:' + sid, kind: 'board', title: '看板停止自動送訊息：' + name, text });
    } });
  const capOf = (sid, kind) => cap.take(sid, kind);
  channels.autoCap = (c, kind) => capOf(c.sessionId, kind);
  // Hands a message to a session that is open in a terminal. The board is not a Claude session, so it starts
  // a small one with no window whose only job is to pass the message on with Claude Code's own
  // session-to-session messaging; it is started in the same permission mode as the receiver, because a
  // receiver holds a message from a session of another mode until its user approves (measured 2026-11-14).
  // Then the receiver's transcript is watched for the mark: only that shows its Claude was given the message.
  const peer = async (s, text, mark, kind) => { const why = kind === 'hand' ? '' : capOf(s.sessionId, kind); return why ? { state: 'failed', note: why, capped: true } : peerNow(s, text, mark); };
  const peerNow = deps.peer || (async (s, text, mark) => { const mode = await sessionMode(s); return new Promise((resolve) => {
    const name = String(s.name || '').trim();
    if (!name) return resolve({ state: 'failed', note: '那個 session 沒有可以指定的名稱' });
    if (sessions().filter((x) => x.owner === 'terminal' && String(x.name || '').trim() === name).length > 1) return resolve({ state: 'failed', note: '有兩個以上開著的 session 都叫「' + name + '」，分不出要送給哪一個' });
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--no-session-persistence']
      .concat(mode === 'bypassPermissions' ? ['--dangerously-skip-permissions'] : mode ? ['--permission-mode', mode] : []);
    let p; try { p = spawn('claude', args, { cwd: DATA_DIR, env: K.cleanEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); } catch (e) { return resolve({ state: 'failed', note: String(e.message || e).slice(0, 120) }); }
    let buf = '', sent = false, finished = false;
    const end = (r) => { if (finished) return; finished = true; clearTimeout(timer); try { p.kill(); } catch (e) {} resolve(r); };
    const timer = setTimeout(() => end({ state: 'failed', note: '代發的程序超過 90 秒沒有回應' }), 90000);
    p.on('error', (e) => end({ state: 'failed', note: String(e.message || e).slice(0, 120) }));
    p.stdout.on('data', (d) => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, k); buf = buf.slice(k + 1); if (line.includes('tool_result') && /success\\*":\s*true/.test(line)) sent = true; } });
    p.on('exit', async () => {
      if (finished) return;
      end(sent ? { state: 'sent' } : { state: 'failed', note: '代發的程序沒有把訊息送出去' });   // whether it was taken: peerSeen, asked again on every round
    });
    p.stdin.end('用 SendMessage 工具把下面「要送的話」原封不動送給名為 ' + name + ' 的 session（to 就填 ' + name + '）。只做這一件事，不要改寫、不要加任何內容；送完只回覆工具回傳的結果。\n\n要送的話：\n' + text);
  }); });
  // Ends the terminal process of a session so that the board may carry it on, then closes its (now empty) window.
  const takeOver = async (s) => {
    const win = await focusWindow(s.titleCandidates, 'find', s.pid);   // now, while the title still identifies it
    if (s.parked) return { ok: false, error: '它由 Claude Code 的背景服務執行，搬過來會變成兩邊同時跑' };
    if (!s.pid || s.owner !== 'terminal') return { ok: false, error: '它不是開在終端機裡' };
    const reg = S.readRegistry(S.DEFAULTS.sessionsDir).find((r) => r.sessionId === s.sessionId && r.pid === s.pid);
    if (!reg) return { ok: false, error: '它剛剛變動了' };
    if (reg.status === 'busy') return { ok: false, error: '它正在執行，搬過來會中斷做到一半的工作' };
    try { osKill(s.pid); } catch (e) {}
    for (let i = 0; i < 40 && S.pidAlive(s.pid); i++) await sleep(150);
    if (S.pidAlive(s.pid)) return { ok: false, error: '終端機裡的那個程序沒有結束' };
    fresh();
    let windowClosed = false;
    if (win.state === 'hit' && win.hwnd) { const r = await closeWindow(win.hwnd); windowClosed = r.state === 'closed' && !r.stillOpen; }
    return { ok: true, windowClosed };
  };
  // ── collaborations (lib/collab.js): two or more sessions on one goal, talking to each other directly ──
  // Kept in the board's database (setting 'collabs'): [{id, goal, createdAt, folder, ledger, state, bypass,
  //   members: [{sessionId, cwd, owner, role, short, does, name (the one given), seenName (the one it has now), names}]}]
  const collabList = () => { const v = config.value('collabs', []); return Array.isArray(v) ? v.filter((c) => c && Number.isInteger(c.id) && Array.isArray(c.members)) : []; };
  const saveCollabs = (list) => config.setValue('collabs', list);
  // Fixed names (lib/codes.js): given when a session first joins a collaboration and the same from then on.
  const codes = () => Codes.cached(config.value, config.setValue).codes;
  // One going on in another's place (/api/rewind) is that one, until everything has gone along: its name, whether it runs
  // without asking - whatever is asked of it meanwhile.
  const inPlaceOf = (sid) => { const c = channels.get(sid); return (c && c.nameOf) || sid; };
  // Every conversation's fixed name: its folder and the first 8 of its id (lib/codes.js fixed; asked 2026-12-01 - sessions
  // reach each other only by name, and the board's had none fixed). Those named before 0.38.0 take it too (asked: all to the
  // new form); the names they had stay known (allCodes), so a command line that carries one is cleaned of it.
  const cwdOf = (sid) => { const c = channels.get(sid); if (c && c.cwd) return c.cwd; const s = cache.list.find((x) => x.sessionId === sid); return (s && s.cwd) || ''; };
  // (worked out the first time it is asked for - it is asked for only where it is used: a process started with it, a
  // terminal opened with it, a /rename, a collaboration - and written down then: see lib/codes.js remember)
  const codeOf = (sid0) => { const sid = inPlaceOf(sid0), kept = Codes.kept(config.value, sid, config.setValue); if (kept) return kept; const f = Codes.fixed(sid, cwdOf(sid)); return f ? Codes.remember(config.value, config.setValue, sid, f) : ''; };
  // runs in a terminal now, not on the board (/api/peer-wake, /api/peer-asleep): reached there
  // of these ids, those open somewhere now: registered, the process there, and its inbox too (lib/peersock.js)
  // (one begun a moment ago is, though it may not listen yet; starting = false: those that listen)
  const openNow = (ids, starting) => { const want = new Set(ids); return require('./lib/peersock').present(S.readRegistry(S.DEFAULTS.sessionsDir).filter((r) => want.has(r.sessionId) && !channels.deadPids.has(r.pid) && S.pidAlive(r.pid)), starting); };
  const folderKey = (d) => { const p = d ? path.resolve(d) : ''; return process.platform === 'win32' ? p.toLowerCase() : p; };
  // known by its name to others - a member of a collaboration under way, or one whose name was written down (one that went on
  // under another id): what tells a terminal session's /clear (trackCollabNames). Not every session has a name of its own
  // now: this is who must be followed when its process turns to another id.
  const hadCode = (sid0) => { const sid = inPlaceOf(sid0); return Object.prototype.hasOwnProperty.call(codes(), sid) || collabList().some((c) => c.state === 'active' && c.members.some((m) => m.sessionId === sid)); };
  const allCodes = () => Codes.cached(config.value, config.setValue).known;
  const naming = (sid) => ({ code: codeOf(sid), known: allCodes() });
  const namePattern = () => pref('collabNamePattern') || Collab.settings().namePattern;
  const giveCode = (sid, short, pattern) => { const f = codeOf(sid); if (f) return f; const n = Codes.give(config.value, config.setValue, sid, short, pattern, S.readRegistry(S.DEFAULTS.sessionsDir).filter((r) => r.sessionId !== sid).map((r) => r.name)); return n; };
  // Kept running: the board's members of a collaboration under way, while any of them - in a terminal too - was at work
  // within keepHours (Claude said something in it) - not one that also runs somewhere else now (opened by hand in a
  // terminal): the same session in two places spoils its record. Nor one being carried on as another one.
  const workedAt = (m) => { const ch = channels.get(m.sessionId); if (ch && ch.proc && channels.status(ch) !== 'idle') return Date.now(); const f = S.findTranscript(m.sessionId, m.cwd, S.DEFAULTS.projectsDir); return f ? S.lastTurnAt(f) : 0; };
  const kept = (sid) => {
    const ms = Collab.settings().keepHours * 3600000; if (!ms) return false;
    const own = channels.get(sid); if (!own || rewinding.has(sid)) return false;
    const mine = collabList().filter((c) => c.state === 'active' && c.members.some((m) => m.sessionId === sid)); if (!mine.length) return false;
    const pid = own.proc ? own.proc.pid : 0;
    if (S.readRegistry(S.DEFAULTS.sessionsDir).some((r) => r.sessionId === sid && r.pid !== pid && !channels.deadPids.has(r.pid) && S.pidAlive(r.pid))) return false;
    return mine.some((c) => c.members.some((m) => Date.now() - workedAt(m) < ms));
  };
  // A collaboration that runs without asking: so does each of its conversations on the board, however it came here.
  const mustBypass = (sid0) => { const sid = inPlaceOf(sid0); return collabList().some((c) => c.state === 'active' && c.bypass && c.members.some((m) => m.sessionId === sid)); };
  // A board conversation with a schedule still to come (its own CronCreate, read from its transcript - lib/crons.js): its
  // process kept, and woken when it ended - Claude Code takes the schedules up again as it resumes and runs them itself
  // (asked 2026-12-01: "make scheduling work" - the board ended a quiet conversation's process after 15 minutes, and its
  // schedules with it). Not one that runs somewhere else now (a terminal), as for the collaborations.
  const cronState = new Map();   // sessionId -> where its transcript was read to, and what it holds
  let cronListed = new Set();    // the conversations in the list now (a terminal's among them): their place in their transcripts kept
  const cronsOf = (sid, cwd) => {
    let f = null; try { f = S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir); } catch (e) {}
    if (!f) return [];
    const st = Crons.readOn(f, cronState.get(sid)); cronState.set(sid, st);
    // (those of conversations no longer on the board let go, so this does not grow for ever - review 2026-12-02)
    // (not one listed now: a terminal's conversation let go each time would be read from its start again - hundreds of MB)
    if (cronState.size > 64) for (const k of cronState.keys()) if (!channels.get(k) && !cronListed.has(k)) cronState.delete(k);
    return Crons.pending(st);
  };
  const keptForCrons = (sid) => {
    const own = channels.get(sid); if (!own || rewinding.has(sid)) return false;
    if (!cronsOf(sid, own.cwd).length) return false;
    const pid = own.proc ? own.proc.pid : 0;
    return !S.readRegistry(S.DEFAULTS.sessionsDir).some((r) => r.sessionId === sid && r.pid !== pid && !channels.deadPids.has(r.pid) && S.pidAlive(r.pid));
  };
  // (not kept for messages between conversations: one asleep is woken when one comes - /api/peer-wake; asked 2026-12-11:
  // 互傳過就保持連線 24 小時 拿掉)
  channels.codeOf = codeOf; channels.keepAlive = (sid) => kept(sid) || keptForCrons(sid); channels.dueSoon = (sid, onceOnly = false) => { const own = channels.get(sid); return !!own && cronsOf(sid, own.cwd).some((x) => { if (onceOnly && x.recurring) return false; const dt = x.next - Date.now(); return dt > -120000 && dt < (x.recurring ? 45000 : 90000); }); };   // recurring too (review 2026-12-24: a minutely schedule fired into the stop->wake gap); 45s of the 60s reap interval; overdue past 2 minutes no longer blocks for ever (red-blue 2026-12-24)
  channels.mustBypass = mustBypass;
  channels.authFor = (cwd) => AuthRules.forCwd(config.value, cwd);
  // 「永久授權」 pressed on a stopped step (/api/authrules keep): worded and let pass or not by lib/authjudge.js, kept, and
  // the step let through this once - all here, so also with the page on another conversation or closed. Not to be kept
  // (it costs money, it cannot be undone), or not worded: nothing is let through either - pressing 本次授權 is there for it.
  // What came of it otherwise than a rule is held by the step, for the page that looks later: {no, why} | {error} | {again}.
  const authNotes = new Map(), keeping = new Map();
  const authState = () => ({ rules: AuthRules.list(config.value), notes: Object.fromEntries(authNotes) });
  const tellKept = () => { for (const c of channels.map.values()) channels._emit(c, Object.assign({ type: 'authkept' }, authState())); };   // every conversation open on some page
  const keepStep = (c, o) => {
    if (keeping.has(o.useId)) return keeping.get(o.useId);   // (pressed again meanwhile: the same answer)
    const job = (async () => {
      const cwd = o.all ? '' : c.cwd, kept = AuthRules.spoken(o.all ? AuthRules.forCwd(config.value, '') : channels.authFor(c.cwd));   // (for every project: one of this project alone does not cover it)
      let step = null; try { step = AuthJudge.stepIn(S.findTranscript(c.sessionId, c.cwd, S.DEFAULTS.projectsDir), o.useId); } catch (e) {}
      if (!step) return { ok: false, error: '對話紀錄裡找不到這一步被擋下的紀錄' };   // (not judged by the first line the page has: the rest may be what matters)
      const j = await (deps.authJudge || AuthJudge.judge)(step, { reason: o.reason, folder: c.cwd, kept });
      if (!j.ok) return j;
      let r = { ok: true, again: true, text: kept[j.same] };
      if (j.same === undefined) { r = AuthRules.add(config.value, config.setValue, { text: j.rule, cwd, use: o.useId }); if (!r.ok) return r; r = r.again ? { ok: true, again: true, text: r.rule.text } : { ok: true, rule: r.rule }; }
      if (o.once) { const s = channels.send(c.sessionId, o.once, undefined, '', undefined, { yours: true, keepBox: true }); r.sent = !!s.ok; if (!s.ok) r.notSent = s.error || '送不出去'; else channels.seen(c.sessionId); }
      return r;
    })().catch((e) => ({ ok: false, error: String((e && e.message) || e).slice(0, 200) })).then((r) => {
      keeping.delete(o.useId); authNotes.delete(o.useId);
      if (!r.rule) { authNotes.set(o.useId, r.no ? { no: r.no, why: r.why } : r.ok ? { again: r.text } : { error: r.error }); if (authNotes.size > 100) authNotes.delete(authNotes.keys().next().value); }
      tellKept();
      return Object.assign(r, authState());
    });
    keeping.set(o.useId, job); return job;
  };
  // A conversation that goes on as another one (/api/rewind): its name and its place in the collaborations under way go
  // along - to the other members nothing changed.
  const moveMember = (from, to) => {
    const all = collabList(), mine = all.filter((c) => c.state === 'active' && c.members.some((m) => m.sessionId === from));
    // (a terminal session that went on under another id is off the list by now - its folder, and so its name, not known: the
    // name its collaboration has it under)
    // (its folder no longer known that way - a terminal session that went on under another id is off the list by now: the
    // folder its collaboration has for it gives the name - not the name it had there, which can be of an old form - review
    // 2026-12-01; that one only when nothing else is known)
    const asMember = mine.length ? mine[0].members.find((m) => m.sessionId === from) || {} : {};
    const name = codeOf(from) || (asMember.cwd ? Codes.remember(config.value, config.setValue, from, Codes.fixed(from, asMember.cwd)) : '') || asMember.name || '';
    const moved = Codes.carry(config.value, config.setValue, from, to, name);
    for (const c of mine) for (const m of c.members) if (m.sessionId === from) m.sessionId = to;
    if (!mine.length) return moved;
    saveCollabs(all);
    const st = Collab.settings();
    for (const c of mine) { try { Collab.writeSection(c.ledger, st.sections.members, Collab.membersBlock(c)); } catch (e) {} }
    return moved;
  };
  // What goes along when a conversation goes on under another id: its name, its place among members, what the schedules
  // carry on, the name you gave it, whether it is the LINE secretary's.
  const carryOn = (from, to) => {
    moveMember(from, to);
    try { if (!leading()) relay.reload(); relay.rebind(from, to); } catch (e) {}   // its messaging token follows (lib/collabrelay.js; relay is made below)
    const named = customTitles()[from]; if (named) config.setValue('customTitles', Object.assign({}, customTitles(), { [to]: named }));   // (the one left behind keeps it as well: that is what it was)
    for (const k of ['openedBy', 'shownAt']) { const v = config.value(k, {}); if (v && typeof v === 'object' && v[from]) config.setValue(k, Object.assign({}, v, { [to]: v[from] })); }
    keepGroup(from, to);   // it stays in its group
    try { if (schedules && schedules.moveSession) schedules.moveSession(from, to); } catch (e) {}
    if (bySecretary().has(from)) { setSecretary(to, true); setSecretary(from, false); }
    fresh();
  };
  channels.onMoved = carryOn;   // /clear in a conversation of the board
  // A member's process that runs under another name is told its own; one not running is started with it (chat.js _start).
  const nameIt = (m) => { const c = channels.get(m.sessionId); if (!c || !c.proc) return 'start'; const s = cache.list.find((x) => x.sessionId === m.sessionId); if (((s && s.addr) || c.startedAs) === m.name) return 'start'; const r = channels.send(m.sessionId, '/rename ' + m.name, undefined, '', undefined, { hand: true }); if (r.ok) c.startedAs = m.name; return r.ok ? 'sent' : 'failed: ' + r.error; };
  // A member's permission mode: a board conversation by what it runs (or will run) with, a terminal session by its transcript.
  const memberMode = (m, s) => {
    const ch = channels.get(m.sessionId); if (ch) return channels.modeUntilDone(ch) || channels.effectiveMode(ch);   // the one mode source (2026-12-11); changed while it works: the one it is still in
    return s ? modeOf(s) : '';
  };
  const collabView = (c, list) => {
    const members = c.members.map((m) => { const s = list.find((x) => x.sessionId === m.sessionId); return Object.assign({}, m, { owner: s ? (s.owner === 'board' ? 'board' : 'terminal') : m.owner, provider: memberProvider(m), live: !!s, status: s ? s.status : 'gone', actualName: s ? String(s.addr || s.name || '') : '', mode: memberMode(m, s), title: s ? s.title : '' }); });
    const modes = [...new Set(members.map((m) => m.mode).filter(Boolean))];
    // Modes matter only to a terminal session's own messages (Claude Code's messaging holds one between two modes): the
    // board writes to its conversations itself, and to a terminal one in that one's mode (measured 2026-12-29, auto and
    // bypass both ways). So: a terminal member, and the Claude members it can reach.
    const native = members.some((m) => m.owner === 'terminal') ? members.filter((m) => m.provider === 'claude') : [];
    const nativeModes = new Set(native.map((m) => m.mode).filter(Boolean));
    // a live member whose mode cannot be read yet (a terminal session that has not written it): not taken as agreeing
    const modesUnknown = native.filter((m) => m.live && !m.mode).map((m) => m.role);
    return Object.assign({}, c, { members, modes: native.length ? [...nativeModes] : modes, modesUnknown, modesAgree: nativeModes.size <= 1 && !modesUnknown.length });
  };
  // A message to a member: a board conversation is written to; a terminal session is reached through Claude Code's own
  // session-to-session messaging (peer), with a mark to find it by in its transcript.
  // kind: 'relay' a member's message, 'hand' something you pressed, or a brief of the board's own, which has its
  // one limit in lib/briefguard.js - never both: two counts of the same message do not agree on what was sent (not counted: lib/autocap.js)
  const tellMember = async (m, text, kind) => {
    if (channels.get(m.sessionId)) { const r = channels.send(m.sessionId, text, undefined, '', undefined, kind === 'hand' ? { hand: true } : { auto: kind }); return r.ok ? { state: 'sent' } : { state: 'failed', note: String(r.error || '') }; }
    const s = sessions().find((x) => x.sessionId === m.sessionId);
    if (!s || !s.pid) return { state: 'failed', note: '那個終端機 session 現在沒有開著' };
    const mark = '〔合作 ' + Date.now().toString(36) + '〕';
    try { return await peer(s, text + '\n' + mark, mark, kind); } catch (e) { return { state: 'failed', note: String((e && e.message) || e).slice(0, 120) }; }
  };
  // ── the board's collaboration messaging tool (lib/collabrelay.js, 2026-12-22) ──
  // Board members of all four providers are handed an MCP server (the board's own
  // script, started by their CLI) whose board_send_message posts back here;
  // the board delivers into the recipient - now when idle, queued on disk
  // while it works, waking it when its process is gone. No external service:
  // Node built-ins, 127.0.0.1 only, a per-member token in a 0600 spec file.
  const relayDir = deps.collabRelayDir || (channels.file ? path.dirname(channels.file) : DATA_DIR);
  const relay = deps.collabRelay || new CollabRelay.Relay({ file: path.join(relayDir, 'collab-relay.json') });
  // Whether this board runs it. What is written down (m.owner) may be another board's view of it: not gone by here.
  const isOurs = (m) => m.owner === 'board' || !!channels.get(m.sessionId);
  const memberProvider = (m) => {
    if (!isOurs(m)) return 'claude';
    const ch = channels.get(m.sessionId);
    return (ch && ch.provider) || m.provider || 'claude';
  };
  const activeMemberships = (sid) => collabList()
    .filter((c) => c.state === 'active')
    .map((c) => ({ c, m: c.members.find((x) => x.sessionId === sid) }))
    .filter((x) => x.m);
  // The MCP entry for a member process about to start (lib/chat.js asks).
  // All four providers; terminal members get none (native SendMessage only).
  const collabMcpFor = (sid) => {
    const mine = activeMemberships(sid).filter(({ m }) => isOurs(m));
    if (!mine.length) return null;
    const token = relay.issueToken({ sessionId: sid, memberships: mine.map(({ c, m }) => ({ collabId: c.id, name: m.name })) });
    const specFile = CollabRelay.writeSpec(relayDir, sid, { url: 'http://127.0.0.1:' + port + '/api/collab/relay', token });
    relay.revokeSessionExcept(sid, relay.lastHash);   // the previous process's token dies once the new spec is written
    return CollabRelay.entryFor({ specFile });
  };
  channels.collabMcpFor = collabMcpFor;
  // Deliver one queued record if the recipient can take it now.
  // -> 'delivered' | 'queued' | 'failed'
  const relayInFlight = new Set();
  const relayHanded = new Set();   // handed to a terminal member's peer delivery, still landing: not handed again (review 2026-12-22)
  const relayDeliver = async (rec) => {
    if (relayInFlight.has(rec.id) || relayHanded.has(rec.id)) return 'queued';
    relayInFlight.add(rec.id);
    try { return await relayDeliverInner(rec); } finally { relayInFlight.delete(rec.id); }
  };
  const relayDeliverInner = async (rec) => {
    const c = collabList().find((x) => x.id === rec.collabId);
    if (!c || c.state !== 'active') { relay.setState(rec.id, 'failed', '合作已經結束'); return 'failed'; }
    const m = c.members.find((x) => x.sessionId === rec.toSessionId);
    if (!m) { relay.setState(rec.id, 'failed', '收件成員已經不在合作裡'); return 'failed'; }
    const text = CollabRelay.wrap(rec.fromName, rec.text, rec.id);
    if (!channels.get(m.sessionId)) {
      // a terminal member: peer delivery can take a minute (a helper session
      // is started) - it runs in the background, never blocking the sender's
      // tool call or the drain; the record settles when it lands
      if (cap.held(m.sessionId)) return 'queued';
      relayHanded.add(rec.id);
      tellMember(m, text, 'relay').then((r) => {
        if (r.state === 'sent') relay.setState(rec.id, 'delivered');
        else if (!cap.held(m.sessionId)) relay.setState(rec.id, 'failed', r.note || '終端機 session 沒開著');   // (stopped: kept, as above)
      }).catch((e) => relay.setState(rec.id, 'failed', String((e && e.message) || e).slice(0, 120)))
        .finally(() => relayHanded.delete(rec.id));
      return 'queued';
    }
    const ch = channels.get(m.sessionId);
    if (channels.status(ch) !== 'idle') return 'queued';   // busy/waiting/background: after this turn
    if (cap.held(m.sessionId)) return 'queued';   // stopped (lib/autocap.js): kept until you put that notice away
    const r = channels.send(m.sessionId, text, undefined, '', undefined, { auto: 'relay' });
    if (r.ok) { relay.setState(rec.id, 'delivered'); return 'delivered'; }
    if (r.capped) return 'queued';
    const bumped = relay.bump(rec.id, r.error);
    if (bumped && bumped.attempts >= 200) { relay.setState(rec.id, 'failed', r.error); return 'failed'; }
    return 'queued';   // transient (CLI missing, process ending): retried by the drain, then said failed
  };
  let relayDraining = false;
  const relayDrain = async () => {
    if (relayDraining || !leading()) return;
    relayDraining = true;
    try { for (const rec of relay.queued()) await relayDeliver(rec); } catch (e) {} finally { relayDraining = false; }
  };
  // board_send_message, from a member's MCP server. The sender is who the
  // token says - never who the arguments claim.
  const relaySend = async (identity, params) => {
    const to = String((params && params.to) || '').trim();
    const text = CollabRelay.cleanText(params && params.message);
    if (!to || !text) return { ok: false, error: '要填 to（對方代號）和 message' };
    if (!leading()) return { ok: false, error: notLeading('替合作成員傳訊息') + '，訊息沒有送出' };
    const mine = activeMemberships(identity.sessionId)
      .filter(({ c, m }) => identity.memberships.some((x) => x.collabId === c.id && x.name === m.name));
    if (!mine.length) return { ok: false, error: '你現在不在進行中的合作裡（合作可能已經結束），訊息沒有送出' };
    const wanted = params && Number.isInteger(params.collab) ? params.collab : null;
    const hits = [];
    for (const { c, m } of mine) {
      if (wanted !== null && c.id !== wanted) continue;
      const target = c.members.find((x) => x.name === to || x.seenName === to || (Array.isArray(x.names) && x.names.includes(to)));
      if (target) hits.push({ c, from: m, target });
    }
    if (!hits.length) {
      const names = mine.flatMap(({ c }) => c.members.map((x) => x.name + '（' + x.role + '）')).join('、');
      return { ok: false, error: '合作裡沒有代號「' + to + '」的成員。成員代號：' + names };
    }
    if (hits.length > 1) return { ok: false, error: '代號「' + to + '」在你所在的 ' + hits.length + ' 個合作裡都有，請加 collab 參數寫明合作編號（' + hits.map((h) => h.c.id).join('、') + '）' };
    const { c, from, target } = hits[0];
    if (target.sessionId === identity.sessionId) return { ok: false, error: '不能傳給自己' };
    const hop = relay.hopFor(c.id, from.name, undefined, target.name), chain = relay.hopFor(c.id, from.name);
    const bad = relay.guard({ collabId: c.id, fromName: from.name, toName: target.name, toSessionId: target.sessionId, text: String((params && params.message) || ''), hop, chain });   // the message as sent: one too long is refused, never cut short (review 2026-12-22)
    if (bad) return { ok: false, error: bad };
    const rec = relay.record({ collabId: c.id, fromName: from.name, fromRole: from.role, toName: target.name, toRole: target.role, toSessionId: target.sessionId, text, state: 'queued', hop, chain });
    if (relay.saveError) return { ok: false, error: '看板存不進傳訊佇列（' + relay.saveError.slice(0, 80) + '），訊息沒有送出' };
    const state = await relayDeliver(rec);
    if (state === 'delivered') return { ok: true, text: '已送達 ' + target.name + '（' + target.role + '）。不用等回覆，先做別的事。' };
    if (state === 'queued') return { ok: true, text: !isOurs(target)
      ? '已交給看板轉交 ' + target.name + '（' + target.role + '，終端機 session），轉交要一點時間，結果會記在合作頁。不用重送，也不用等回覆。'
      : target.name + '（' + target.role + '）正在忙，訊息已排隊，它做完手邊的回合就送達。不用重送，也不用等回覆。' };
    return { ok: false, error: '送不到 ' + target.name + '：' + (relay.recordsFor(c.id).find((r) => r.id === rec.id) || {}).note };
  };
  const relayListMembers = (identity) => {
    const mine = activeMemberships(identity.sessionId)
      .filter(({ c, m }) => identity.memberships.some((x) => x.collabId === c.id && x.name === m.name));
    if (!mine.length) return { ok: false, error: '你現在不在進行中的合作裡' };
    const lines = [];
    for (const { c, m } of mine) {
      lines.push('合作 #' + c.id + '（你的代號 ' + m.name + '）：');
      for (const x of c.members) lines.push('- ' + x.role + '：代號 ' + x.name + '，' + Collab.providerWord(Object.assign({}, x, { provider: memberProvider(x) })) + (x.sessionId === identity.sessionId ? '（你自己）' : ''));
    }
    return { ok: true, text: lines.join('\n') };
  };
  // The brief a member is sent by the board itself: held to a number (lib/briefguard.js). -> whether it is sent
  const briefKey = (c, m) => c.id + ':' + m.sessionId;
  const briefs = new BriefGuard({
    read: () => config.value('collabBriefs', {}), write: (v) => config.setValue('collabBriefs', v),
    stopped: (k) => notices.openList().some((n) => n.key === 'collab-brief:' + k),
    stop: (k) => {
      const [cid, sid] = k.split(':'), s = cache.list.find((x) => x.sessionId === sid);
      notices.open({ key: 'collab-brief:' + k, kind: 'board', title: '合作 #' + cid + ' 的說明一直要重送，已經停下來', text: '對話「' + ((s && S.ownTitle(s)) || sid.slice(0, 8)) + '」短時間內一直被要求再收一次同一份合作說明，看板已停止自動送給它，免得一直叫醒它、耗用額度。常見原因是這台電腦還開著另一個舊版看板或預覽版。把那一個關掉後，把這則通知按掉就會恢復。' });
    },
  });
  if (!deps.noTimers) {
    lead.beat();
    // collaborations already under way when the board tool arrived: their
    // members' context still says SendMessage - told the new way once
    const rebrief = setTimeout(() => {
      if (!leading()) return;
      const all = collabList(); let changed = false;
      for (const c of all) {
        const targets = Collab.relayRebriefTargets(c, memberProvider);
        if (!targets) continue;
        c.relayBriefV = Collab.RELAY_BRIEF_V; changed = true;
        for (const m of targets) { if (briefs.allow(briefKey(c, m) + ':relay', 'relay')) tellMember(m, '（看板自動送出）【合作 #' + c.id + ' 傳訊方式更新】\n' + Collab.contactText(c, Object.assign({}, m, { provider: memberProvider(m) })), 'hand').catch(() => {}); }
      }
      if (changed) saveCollabs(all);
    }, 4000);
    if (rebrief.unref) rebrief.unref();
    const t = setInterval(() => { relayDrain().catch(() => {}); }, 3000);
    if (t.unref) t.unref();
    // queued before the board restarted: delivered now, waking members
    const first = setTimeout(() => { relayDrain().catch(() => {}); }, 1500);
    if (first.unref) first.unref();
  }

  // Every refresh: a member whose registered name changed - the ledger's members section is rewritten. Nobody is told: a
  // message wakes the others, whose own processes start again under another name, and so on (2026-11-24: two members
  // woke each other at every change of a title). They are reached by the name they were given, which does not change.
  let lastPids = new Map(); const turned = new Map(), healed = new Map();   // sessionId -> the other name it was called back from: once for each
  const renamedTo = new Map();
  const trackCollabNames = (list) => {
    if (!leading()) return;   // another board on the same data does this: both writing it down is what went round and round
    // /clear in a terminal: the same process (its start time stays - measured 2026-11-25; a process id used again has
    // another) under another session id, whose transcript begins with that very command, given after the old id was last
    // seen there - the member follows. /resume changes the id too, to a conversation that was there before: not followed.
    const seenAt = Date.now(), begun = new Map(S.readRegistry(S.DEFAULTS.sessionsDir).map((r) => [r.pid, r.startedAt])), pids = new Map(list.filter((s) => s.owner === 'terminal' && s.pid).map((s) => [s.pid + ':' + begun.get(s.pid), { sid: s.sessionId, at: seenAt }]));
    for (const [k, x] of pids) { const was = lastPids.get(k); if (was && was.sid !== x.sid && hadCode(was.sid) && !hadCode(x.sid)) turned.set(k, { was: was.sid, at: was.at, sid: x.sid, since: seenAt }); }
    lastPids = pids;
    for (const [k, t] of turned) {
      const x = pids.get(k);
      if (!x || x.sid !== t.sid || channels.has(t.was) || list.some((s) => s.sessionId === t.was) || seenAt - t.since > 120000) { turned.delete(k); continue; }
      const f = S.findTranscript(t.sid, (list.find((s) => s.sessionId === t.sid) || {}).cwd || '', S.DEFAULTS.projectsDir);
      if (f && S.clearedAt(f) >= t.at - 5000) { turned.delete(k); carryOn(t.was, t.sid); }   // (not written yet: looked at again the next time)
    }
    // A board conversation running under another name (started before it had its fixed one, or renamed by hand): told its
    // own once it is idle - a member of a collaboration is left to the part below (its own way of naming members)
    for (const c of channels.list()) {
      if (!c.proc || rewinding.has(c.sessionId) || channels.status(c) !== 'idle') continue;
      const code = codeOf(c.sessionId); if (!code || c.startedAs === code) continue;
      if (collabList().some((x) => x.state === 'active' && x.members.some((m) => m.sessionId === c.sessionId))) continue;
      if (renamedTo.get(c.sessionId) === code) continue;   // (asked once: a process that will not take it is not asked again and again)
      renamedTo.set(c.sessionId, code);
      if (channels.quietly(c.sessionId, '/rename ' + code)) c.startedAs = code;
    }
    const all = collabList(); const moved = new Set(), later = [], heal = []; let changed = false;
    for (const c of all) {
      if (c.state !== 'active') continue;
      for (const m of c.members) {
        const s = list.find((x) => x.sessionId === m.sessionId); const now = s ? String(s.addr || s.name || '') : '';
        const also = []; let diff = false;
        const code = codeOf(m.sessionId); if (code && code !== m.name) { also.push(m.name); m.name = code; diff = true; }   // one it was given in another collaboration before 0.22.0
        // (one run through `claude -p`, as a board runs its own, is not in a terminal: another board's conversation)
        const owner = !s || (s.owner !== 'board' && s.headless && /^sdk/.test(s.entrypoint)) ? m.owner : s.owner === 'board' ? 'board' : 'terminal';
        // moved between the board and a terminal: told again, the way to reach people differs there. Not allowed to be told
        // (again and again): not written down either - another board writing it back would tell it each time in its turn
        if (owner !== m.owner && briefs.allow(briefKey(c, m), owner)) { m.owner = owner; diff = true; later.push([m, Collab.briefText(c, Object.assign({}, m, { provider: memberProvider(m) }))]); }
        if (now && now !== m.seenName) { m.seenName = now; also.push(now); diff = true; }
        // renamed in Claude Code (a /rename typed in it): the others look for it by its own name - told again, once it is idle
        if (now && now !== m.name && s.owner === 'board' && !m.pending && channels.get(m.sessionId) && channels.get(m.sessionId).proc && channels.status(channels.get(m.sessionId)) === 'idle' && healed.get(m.sessionId) !== now) heal.push([m, now]);
        if (!diff) continue;
        m.names = [...new Set([...(Array.isArray(m.names) ? m.names : []), ...also])].filter(Boolean).slice(-20); changed = true;
        moved.add(c);
      }
    }
    // A board conversation that was busy when it joined: its name and brief were held back (written in the middle of a
    // turn, then the process restarted for the new mode, they could be lost). Sent once it is idle.
    for (const c of all) {
      if (c.state !== 'active') continue;
      for (const m of c.members) {
        if (!m.pending || rewinding.has(m.sessionId)) continue;
        const ch = channels.get(m.sessionId);
        if (!ch) { if (m.owner === 'terminal' && list.some((x) => x.sessionId === m.sessionId && x.owner !== 'board') && briefs.allow(briefKey(c, m), 'pending')) { delete m.pending; changed = true; later.push([m, Collab.briefText(c, m)]); } continue; }   // moved to a terminal meanwhile: told there, once it is open
        if (channels.status(ch) !== 'idle' || (ch.tasks && ch.tasks.size)) continue;
        if (!briefs.allow(briefKey(c, m), 'pending')) continue;   // stopped: it stays waiting for its brief
        delete m.pending; changed = true;
        later.push([m, Collab.briefText(c, m), true]);
      }
    }
    for (const [m, other] of heal) setImmediate(() => { try { if (healed.get(m.sessionId) !== other && channels.quietly(m.sessionId, '/rename ' + m.name)) healed.set(m.sessionId, other); } catch (e) {} });
    if (!changed) return;
    if (!saveCollabs(all)) return;   // not written down: it would be found changed, and told, at every look
    // after it is written down: telling a member asks for the list, which comes back here
    for (const [m, text, name] of later) { if (name) nameIt(m); tellMember(m, text, 'hand').catch(() => {}); }
    const st = Collab.settings();
    for (const c of moved) {
      // read right before the write and only the members section replaced: a member writing the ledger at the same
      // moment keeps what it wrote anywhere else (lib/collab.js writeSection re-reads under the same rule)
      try { Collab.writeSection(c.ledger, st.sections.members, Collab.membersBlock(c)); } catch (e) {}
    }
  };
  // A new collaboration. body: {goal, folder?, bypass?, members: [{sessionId, role, short?, does?}]} -> {status, ...}
  const createCollab = async (body) => {
    const goal = String(body.goal || '').trim().slice(0, 2000);
    if (!goal) return { status: 400, ok: false, error: '要寫共同目標' };
    if (!leading()) return { status: 409, ok: false, error: notLeading('開始合作') };
    const raw = Array.isArray(body.members) ? body.members : [];
    if (raw.length < 2 || raw.length > 8) return { status: 400, ok: false, error: '要選 2 到 8 個 session' };
    const list = sessions(), members = [], seen = new Set();
    for (const x of raw) {
      const id = String((x && x.sessionId) || '');
      if (!/^[0-9a-f-]{36}$/i.test(id) || seen.has(id)) return { status: 400, ok: false, error: '成員清單不對：' + id.slice(0, 40) };
      seen.add(id);
      const s = list.find((y) => y.sessionId === id);
      if (!s) return { status: 404, ok: false, error: '找不到這個 session：' + id.slice(0, 8) };
      if (s.headless) return { status: 400, ok: false, error: '「' + (s.title || id.slice(0, 8)) + '」在背景執行、沒有自己的視窗，不能加入合作' };
      let role = Collab.oneLine(x && x.role, 40) || Collab.oneLine(path.basename(s.cwd || ''), 40) || id.slice(0, 8);   // one line: no breaks or table bars in the ledger
      while (members.some((m) => m.role === role)) role += '2';
      members.push({ sessionId: id, cwd: s.cwd, owner: s.owner === 'board' ? 'board' : 'terminal', provider: s.owner === 'board' ? (s.provider || 'claude') : 'claude', role, short: Collab.oneLine(x && x.short, 20), does: Collab.oneLine(x && x.does, 300) });
    }
    // the ledger goes in one of the members' folders (the first's unless another of theirs is chosen)
    const folder = body.folder ? String(body.folder) : members[0].cwd;
    const samePath = (a, b) => process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
    if (!members.some((m) => samePath(m.cwd, folder)) || !isDir(folder)) return { status: 400, ok: false, error: '帳本要放在其中一個成員的資料夾' };
    const all = collabList(); const st = Collab.settings(); const pattern = namePattern();
    let cid = all.reduce((k, c) => Math.max(k, c.id), 0) + 1;
    for (let i = 0; i < 1000 && fs.existsSync(path.join(folder, st.ledgerDir || '.claude/collab', cid + '.md')); i++) cid++;   // ledgers left from an earlier database are kept, not reused
    const ledger = path.join(folder, st.ledgerDir || '.claude/collab', cid + '.md');
    if (fs.existsSync(ledger)) return { status: 409, ok: false, error: '帳本檔已經存在，不覆蓋：' + ledger };
    const c = { id: cid, goal, createdAt: Date.now(), folder, ledger, members, state: 'active', bypass: body.bypass === undefined ? pref('collabBypass') : body.bypass === true, relayBriefV: Collab.RELAY_BRIEF_V };
    for (const m of members) { m.name = giveCode(m.sessionId, m.short || m.role, pattern); m.names = []; }
    try { fs.mkdirSync(path.dirname(ledger), { recursive: true }); fs.writeFileSync(ledger, Collab.ledgerText(c), { flag: 'wx' }); } catch (e) { return { status: 500, ok: false, error: '帳本寫不進去：' + String(e.message || e).slice(0, 160) }; }
    all.push(c); saveCollabs(all);
    // each member: bypass when it was ticked (board conversations), the name it is given, the brief
    const results = [];
    for (const m of members) {
      const r = { sessionId: m.sessionId, role: m.role, name: m.name };
      if (m.owner === 'board') {
        let later = false;
        if (c.bypass) { const b = channels.setBypass(m.sessionId, true); r.bypass = b.ok ? (b.now ? 'now' : 'after-turn') : 'failed: ' + b.error; later = b.ok && !b.now; }
        // the messaging tool is handed over at process start: an idle Claude
        // member's process is ended so the brief itself starts one with it;
        // a busy one's brief waits for idle too (it names a tool the running
        // process does not have yet; Codex is per-turn anyway)
        else if (m.provider === 'claude') { const rr = channels.restartIdle(m.sessionId); later = rr.ok && !rr.now; }
        // busy: its process is restarted after this turn (the new mode) - what is written now could go with it, so the
        // name and the brief are sent once it is idle (trackCollabNames)
        if (later) { m.pending = true; r.rename = 'after-turn'; r.brief = 'after-turn'; results.push(r); continue; }
        r.rename = nameIt(m);
      } else r.rename = 'by-you';   // a terminal session: only its user can type /rename (a slash command in a message is not run)
      briefs.note(briefKey(c, m), m.owner);
      const t = await tellMember(m, Collab.briefText(c, m), 'hand'); r.brief = t.state; if (t.note) r.note = t.note;
      results.push(r);
    }
    // only the 'send later' marks are written back: names tracked while the brief was being sent (seenName, names) stay
    if (members.some((m) => m.pending)) { const cur = collabList(); const i = cur.findIndex((x) => x.id === cid); if (i >= 0) { for (const cm of cur[i].members) { const m = members.find((x) => x.sessionId === cm.sessionId); if (m && m.pending) cm.pending = true; } saveCollabs(cur); } }
    fresh();
    return { status: 200, ok: true, id: cid, ledger, results };
  };
  const collabDetail = (cid) => {
    const c = collabList().find((x) => x.id === cid); if (!c) return null;
    const v = collabView(c, sessions());
    let ledgerText = ''; try { ledgerText = fs.readFileSync(c.ledger, 'utf8'); } catch (e) {}
    const files = c.members.map((m) => { let file = null; try { file = S.findTranscript(m.sessionId, m.cwd, S.DEFAULTS.projectsDir); } catch (e) {} return { role: m.role, file, name: m.name, seenName: m.seenName, names: m.names }; });   // the names: who sent a message to whom
    return Object.assign(v, {
      ledgerText, ledgerMissing: !ledgerText, open: Collab.readLedger(ledgerText, c),
      // board-relayed messages (the board's own records, Codex members
      // included) merged with the transcript timeline, never doubled
      timeline: CollabRelay.mergeTimeline(relay.recordsFor(c.id), Collab.timeline(files), c.members),
      renameCommands: c.members.filter((m) => !isOurs(m)).map((m) => ({ sessionId: m.sessionId, role: m.role, command: '/rename ' + m.name, done: m.seenName === m.name })),
    });
  };
  // The user's answer to a question in the ledger: written in word for word, and every member told.
  const decideCollab = async (cid, question, answer) => {
    const all = collabList(); const c = all.find((x) => x.id === cid);
    if (!c) return { status: 404, ok: false, error: '找不到這個合作' };
    if (c.state !== 'active') return { status: 409, ok: false, error: '這個合作已經結束' };
    const q = String(question || '').trim(), a = String(answer || '').trim();
    if (!q || !a) return { status: 400, ok: false, error: '要有題目和回答' };
    if (a.length > 4000) return { status: 400, ok: false, error: '回答太長（最多 4000 字）' };
    let t; try { t = fs.readFileSync(c.ledger, 'utf8'); } catch (e) { return { status: 404, ok: false, error: '帳本檔不見了：' + c.ledger }; }
    if (!Collab.readLedger(t, c).pending.some((p) => !p.done && p.question === q)) return { status: 404, ok: false, error: '帳本「待你裁定」裡沒有這一題（或已經裁定過）' };
    fs.writeFileSync(c.ledger, Collab.answerDecision(t, q, a, Date.now()));
    const text = Collab.decisionText(c, q, a); const results = [];
    for (const m of c.members) { const r = await tellMember(m, text, 'hand'); results.push({ role: m.role, state: r.state, note: r.note || '' }); }
    return { status: 200, ok: true, results };
  };

  // The notification centre (lib/notices.js): what is waiting for you now, each notice open until it is over. It is
  // NOT fed by tell() below - a Windows notification says something just happened and is gone; the centre keeps a
  // state, opened and closed by the events themselves.
  const notices = deps.notices || new Notices();
  const whichBoard = (h) => (h ? '另一個看板（' + h.version + '，連接埠 ' + h.port + '，程序編號 ' + h.pid + '，資料夾 ' + h.root + '）' : '正式的看板');
  const notLeading = (what) => '這個看板不負責自動送訊息，不能' + what + '。請到' + whichBoard(lead.holder) + '操作，或先把它關掉';
  // Said once by the board that does not send by itself, in the notifications both show; over when it is the only one again
  const DOUBLE = 'board-double:' + port + ':' + process.pid; let saidDouble = false;
  function leadChanged(mine, holder) {
    if (mine) relay.reload();   // at once: what asked is about to go through the queue, which the board before left on the disk
    setImmediate(() => { try {
      if (mine) { if (saidDouble) { saidDouble = false; notices.close(DOUBLE, 'only one'); } return; }
      saidDouble = true; console.log('another board does the sending by itself: ' + JSON.stringify(holder));
      notices.open({ key: DOUBLE, kind: 'board', update: true, title: '同時開著兩個看板，連接埠 ' + port + ' 這一個不自動送訊息', text: '兩個看板共用同一份資料。合作說明、排程、自動接續這些不用你按就會做的事，由' + whichBoard(holder) + '負責；連接埠 ' + port + ' 這一個（' + VERSION + '，資料夾 ' + __dirname + '）只做你在它頁面上按的事。不需要兩個的話，把其中一個關掉。' });
    } catch (e) {} });
  }
  // (one killed says nothing as it goes: its notice is closed by the board that is left)
  lead.o.onBeat = () => { for (const n of notices.openList()) { const m = /^board-double:\d+:(\d+)$/.exec(n.key); if (m && !S.pidAlive(Number(m[1]))) notices.close(n.key, 'ended'); } };
  lead.look();
  // (what an earlier start said and is not so any more: closed)
  if (!BOOT_CONFIG_DROPPED) notices.close('boot-config', 'resolved');
  if (!seedErrors.length && !deps.noTimers) notices.close('verify-seed', 'resolved');
  if (BOOT_CONFIG_DROPPED) notices.open({ key: 'boot-config', kind: 'limit', update: true, title: '預設帳號沒有用啟動時帶的那個資料夾', text: '啟動看板時 CLAUDE_CONFIG_DIR 指在看板的帳號資料夾裡，那多半是上一個看板留下的，所以預設帳號照常是 ~/.claude。如果你是故意指的：先把看板停掉（node "' + path.join(__dirname, 'scripts', 'start.js') + '" --stop），再帶著同一個 CLAUDE_CONFIG_DIR 和 SESSION_BOARD_KEEP_BOOT_CONFIG=1 啟動。只按更新或重開沒有用，那會沿用看板原本的啟動設定。' });
  if (seedErrors.length) notices.open({ key: 'verify-seed', kind: 'limit', update: true, title: '上次驗證留下的種子拿不掉', text: seedErrors.join('；').slice(0, 800) });
  try { notices.close('board-restart', 'restarted'); } catch (e) {}   // it did start again, whoever did it
  if (deps.fellBack) { restartLog('the new one (' + deps.fellBack + ') did not come up; this one was started again in its place'); restartTell('看板沒有換成新版：新的看板起不來', '要換成 ' + deps.fellBack + '，起不來，所以換回 ' + VERSION + '。原因記在 ~/.claude/session-board/server.log。'); }
  const titleOf = (sid, fallback) => { try { fresh(); const s = sessions().find((x) => x.sessionId === sid); return (s && S.ownTitle(s)) || fallback || ''; } catch (e) { return fallback || ''; } };
  // 1. Conversations the board runs: told by lib/chat.js the moment their state changes or they are taken off.
  channels.onStatus = (c, from, to) => { if (bySecretary().has(c.sessionId)) return; if (channels.isEmpty && channels.isEmpty(c)) return; notices.status({ sessionId: c.sessionId, title: c.title || '新對話' }, from, to); };
  channels.onGone = (sid) => { notices.gone(sid); };
  // an Artifact published: opened here when what asked for it was said on this computer; on another device its page opens it
  channels.onArtifact = (c, a) => { if (c.fromHere === true) openWeb(a.url); };
  // 2. Sessions in a terminal: Claude Code rewrites ~/.claude/sessions/<pid>.json whenever one changes state and
  // removes it when the session ends. The folder is watched: Windows reports each write as it happens (measured
  // 2026-11-16: new -> idle -> busy -> idle of one short turn, each within the same second). No timer looks at it.
  const reg = new Map();   // registry file -> {sid, status}
  const readReg = (f) => { try { const j = JSON.parse(fs.readFileSync(path.join(S.DEFAULTS.sessionsDir, f), 'utf8')); return j && typeof j.sessionId === 'string' ? { sid: j.sessionId, status: String(j.status || '') } : null; } catch (e) { return null; } };
  const KNOWN = new Set(['idle', 'busy', 'waiting', 'background']);
  const onRegistry = (f) => {
    if (!/^\d+\.json$/.test(String(f || ''))) return;
    const was = reg.get(f), now = readReg(f);
    if (!now) {                                            // gone, or being written: a file that is really gone ends its session
      if (was && !fs.existsSync(path.join(S.DEFAULTS.sessionsDir, f))) { reg.delete(f); if (!channels.has(was.sid)) notices.gone(was.sid); }
      return;
    }
    reg.set(f, now);
    if (channels.has(now.sid) || !KNOWN.has(now.status)) return;          // the board's own are told by 1.; a state not known here says nothing
    const from = was && was.sid === now.sid && KNOWN.has(was.status) ? was.status : '';
    if (from && from !== now.status) notices.status({ sessionId: now.sid, title: titleOf(now.sid, 'session ' + now.sid.slice(0, 8)) }, from, now.status);
  };
  const reconcile = () => { try { fresh(); return notices.reconcile(sessions()); } catch (e) { return 0; } };
  let regWatch = null;
  const watchRegistry = () => {
    try {
      for (const f of fs.readdirSync(S.DEFAULTS.sessionsDir)) if (/^\d+\.json$/.test(f)) { const r = readReg(f); if (r) reg.set(f, r); }   // how things stand, without calling any of it news
      regWatch = fs.watch(S.DEFAULTS.sessionsDir, (ev, f) => { try { onRegistry(f); } catch (e) {} });
      // A watcher can fail (the folder replaced, the system out of handles). It is set up again, and since events may
      // have been lost meanwhile, the table is checked against the sessions as they are.
      regWatch.on('error', () => { try { regWatch.close(); } catch (e) {} regWatch = null; const t = setTimeout(() => { watchRegistry(); reconcile(); }, 5000); if (t.unref) t.unref(); });
      if (regWatch.unref) regWatch.unref();
    } catch (e) { regWatch = null; }
  };
  if (!deps.noSchedules && !deps.noTimers) { watchRegistry(); const t = setTimeout(reconcile, 6000); if (t.unref) t.unref(); }   // once, at start: what ended while the board was off
  const tell = (title, text) => {
    if (config.value('notify', true) === false) return;
    if (MAC) { Mac.notify(title, text); return; }
    const b64 = (x) => Buffer.from(String(x), 'utf8').toString('base64');
    try { spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'scripts', 'toast.ps1'), '-TitleB64', b64(title), '-MsgB64', b64(text)], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref(); } catch (e) {}
  };
  // 每天上班統整 (lib/digest.js): put together from the inbox, Gmail, the conversations and git, and pushed over LINE
  const LineLib = require('./lib/line');
  const lineUp = () => { try { return (deps.lineConnected || LineLib.connected)(); } catch (e) { return false; } };
  const ownDigest = () => schedules.list().find((x) => x.target === 'digest') || null;
  let digestJob = null;
  const runDigest = () => digestJob || (digestJob = (async () => {
    if (!lineUp()) return { ok: false, error: 'LINE 還沒有接通（/session-board:line）' };
    const on = !!inbox && inbox.enabled();
    let gmail = null; if (on) { try { gmail = await inbox.gmailReader(); } catch (e) { gmail = null; } }
    fresh();
    const r = await Digest.build({ inbox: on ? inbox.inbox : null, poll: on ? () => inbox.poll() : null, gmail, ask: deps.digestAsk || LineLib._claudeAsk({}),
      talks: async (since) => {
        const open = sessions().filter((s) => !s.programHidden && (s.saidAt || 0) >= since).map((s) => ({ at: s.saidAt, cwd: s.cwd || '', folder: s.folder || '', title: S.ownTitle(s), last: s.lastUser || '' }));
        const past = (await Past.listAsync({ projectsDir: S.DEFAULTS.projectsDir, limit: 120, exclude: new Set(sessions().map((s) => s.sessionId)), hide: (d) => inHiddenFolder(d.cwd) || (pref('hideProgramSessions') && pastProgram(d, boardStarted())), names: customTitles() })).items.filter((x) => x.at >= since).map((x) => ({ at: x.at, cwd: x.cwd, folder: x.folder, title: x.title, last: x.last }));
        return open.concat(past).sort((a, b) => b.at - a.at);
      },
      // yours only: a repository others commit to says nothing about what you did
      commits: async (folders, since) => { const git = (cwd, a) => new Promise((done) => { try { gitRun('git', ['-C', cwd, ...a], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (e, out) => done(e ? '' : String(out || ''))); } catch (e) { done(''); } });
        return (await Promise.all(folders.filter(isDir).map(async (cwd) => {
          const me = (await git(cwd, ['config', 'user.email'])).trim(); if (!me) return [];
          const out = await git(cwd, ['log', '--since=' + new Date(since).toISOString(), '--no-merges', '-n', '30', '--fixed-strings', '--author=' + me, '--date=short', '--pretty=%ad %s']);
          return out.split(/\r?\n/).filter(Boolean).map((t) => ({ folder: path.basename(cwd), text: t }));
        }))).flat();
      },
      waiting: async () => sessions().filter((s) => !s.hidden && !s.programHidden && (s.status === 'waiting' || (s.status === 'idle' && s.resultAt > s.seenAt))).map((s) => ({ title: (S.ownTitle(s) || '新對話').slice(0, 60), folder: s.folder || '', what: s.status === 'waiting' ? '等你核准或回答' : '做完了，你還沒看' })),
      schedules: async () => { const end = new Date(); end.setHours(23, 59, 59, 999); return schedules.list().filter((s) => s.enabled && s.target !== 'digest' && s.next && s.next <= end.getTime()).sort((a, b) => a.next - b.next).map((s) => ({ name: s.name, time: new Date(s.next).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) })); },
    });
    const p = await (deps.linePush || LineLib.push)(r.text);
    const c = r.counts;
    return p.ok ? { ok: true, note: '已用 LINE 送出：今天 ' + c.today + '、還沒做 ' + c.rest + '、看起來做完 ' + (c.done + c.answered) + '、對話在等你 ' + c.waiting } : { ok: false, error: p.error };
  })().finally(() => { digestJob = null; }));
  if (schedules && schedules.endStale && leading()) { try { schedules.endStale(); } catch (e) {} }
  runner = deps.noSchedules ? null : new Runner(schedules, { digest: deps.digest || runDigest, goal: goal2, goalLive: goal2Live, sessions, channels, isDir, peer, peerCheck: deps.peerCheck || peerSeen, takeOver, tell: deps.tell || tell, newId: () => crypto.randomUUID(), opened: noteOpened, newProvider: () => queueProvider().provider,
    // a health check run by a schedule syncs every account first, as the automatic and hand-sent ones do (review 2026-12-15)
    beforeSend: (text) => { if (String(text || '').trim() === '/harness:review') accounts.syncForHealthCheck(); } });
  // those opened before the board kept this (0.20.0): the schedules' own record of their runs says which
  try { const v = openedBy(), add = schedules.runs(2000).filter((r) => (r.how === 'new' || r.how === 'fork') && r.sessionId && !v[r.sessionId]); if (add.length) config.setValue('openedBy', Object.assign({}, ...add.map((r) => ({ [r.sessionId]: { by: 'schedule', name: String(r.name || '').slice(0, 80), at: r.startedAt } })), v)); } catch (e) {}
  if (runner && !deps.noTimers) { const t = setInterval(() => { if (leading()) runner.tick(); }, 20000); if (t.unref) t.unref(); setTimeout(() => { if (leading()) runner.tick(); }, 4000).unref(); }
  // A goal2 run that ended while the conversation that started it was no longer waiting for it (closed, or its wait
  // ended - asked 2026-11-26: "看板關掉 session，goal2 做完要通知誰" -> back to that conversation, not LINE). goal2 0.8.0
  // lists such runs (--pending: none while that conversation's own wait is alive, nor in the first minute); the board
  // takes the telling of each (--claim: only one of the wait, the board and goal2's hook in that conversation tells it)
  // and hands the message to the conversation the way a schedule hands it its sentence - started again on the board
  // when it is not open, sent when it is open here, passed on with Claude Code's messaging when it is open in a
  // terminal. Not delivered: the telling is given back, and goal2's hook tells it the next time you write there.
  // What the board sends by itself is not counted as read (chat.js _deliver), so the conversation shows it as new.
  const deliverTo = async (sid, cwd, text, mark) => {
    const live = sessions().find((x) => x.sessionId === sid);
    if (!live || live.owner === 'board') {
      const where = (live && live.cwd) || cwd;
      if (!channels.get(sid) && !isDir(where)) return { ok: false, error: '那個對話的資料夾已經不存在：' + where };
      const c = channels.get(sid) || channels.create(where, sid);
      const r = channels.send(c.sessionId, text);
      return r && r.ok === false ? { ok: false, error: r.error || '送不進對話' } : { ok: true, how: live ? 'board' : 'resume' };
    }
    const m = '#' + mark;
    const p = await peer(live, text + '\n' + m, m);
    return p.state === 'sent' ? { ok: true, how: 'peer' } : { ok: false, error: p.note || '送不過去' };
  };
  let goalTelling = null, goalToldAt = null;   // goalToldAt: the last round that told one (the board's own jobs list)
  // Not delivered: tried again after 30 minutes, three times at most, then left to goal2's hook - a terminal
  // conversation the message cannot reach would otherwise start a small Claude to pass it on every minute for 7 days.
  const goalMissed = new Map();   // runId -> {n, at}
  // the projects harness is installed in (a user-level install names none: it is not checked anywhere) - what the day's
  // health check looks through, and what 系統排程 says of it
  const harnessFolders = () => { if (!isOn('harness')) return []; const x = instNow().harness; return x ? [...new Set(x.installs.map((i) => i.project).filter(Boolean))].filter(isDir) : []; };
  const tellGoalRuns = () => goalTelling || (goalTelling = (async () => {
    const done = [];
    if (!goal2Live()) return done;
    for (const r of await goal2.pending()) {
      const miss = goalMissed.get(r.runId); if (miss && (miss.n >= 3 || Date.now() - miss.at < 30 * 60000)) continue;
      const c = await goal2.claim(r.runDir); if (!c.ok) continue;
      let d; try { d = await deliverTo(r.parentSessionId, r.parentCwd, r.message, 'goal2-' + r.runId); } catch (e) { d = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
      if (!d.ok) { await goal2.release(r.runDir); goalMissed.set(r.runId, { n: ((miss && miss.n) || 0) + 1, at: Date.now() }); } else { goalToldAt = Date.now(); goalMissed.delete(r.runId); }
      done.push({ runId: r.runId, sessionId: r.parentSessionId, ok: d.ok, how: d.how, error: d.error });
    }
    return done;
  })().catch(() => []).finally(() => { goalTelling = null; }));
  if (!deps.noSchedules && !deps.noTimers) { const t = setInterval(() => { if (leading()) tellGoalRuns(); }, 60000); if (t.unref) t.unref(); setTimeout(() => { if (leading()) tellGoalRuns(); }, 30000).unref(); }
  // The working-day calendar of the country chosen (lib/workdays.js), for the schedules that go by working days: looked
  // for once a day, fetched only when
  // one of them needs a year not on this computer yet (or this year's or next year's is a day old)
  // (refresh() itself fetches only the years missing or a day old: asking it once a day is all that is needed)
  const calCheck = () => { try { if (leading() && outOn('outboundHolidays') && schedules.list().some((s) => s.enabled && s.kind === 'custom' && s.rule && (s.rule.workday || /LW|FW/.test(s.rule.cron)))) Workdays.refresh().catch(() => {}); } catch (e) {} };
  if (!deps.noSchedules && !deps.noTimers) { const t = setInterval(calCheck, 86400000); if (t.unref) t.unref(); setTimeout(calCheck, 60000).unref(); }
  // Sessions that stopped moving - stuck, out of quota, cut off by an error on the server's side (lib/watchdog.js):
  // told to you, and where the settings say so, asked to carry on when the cause is gone.
  const viewTickets = new Map();   // id -> {abs, office, name, exp}: see /api/view
  // Every installed plugin of this marketplace brought up to date with plugin-manager's own tool. -> {ok, summary, error}
  const updatePlugins = async () => {
    const inst = (deps.pluginsInstalled || Plugins.installed)(); const root = Plugins.rootOf('plugin-manager', inst);
    if (!root) return { ok: false, error: '這台電腦沒有裝 plugin-manager' };
    const x = await new Promise((resolve) => (deps.pluginsRun || execFile)(process.execPath, [path.join(root, 'scripts', 'update-all.js'), '--apply', '--json'], { windowsHide: true, timeout: 600000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, o, e) => resolve({ status: !err ? 0 : typeof err.code === 'number' ? err.code : 1, out: String(o || ''), err: err ? require('./lib/plainerr').failText(err, '', e) : String(e || '') })));   // (a failure whole - stopped for taking too long said so: review 2026-11-30)
    pluginsCache.pmAt = 0;
    return Plugins.updateResult(x.out, x.status, x.err);   // its JSON has rows, not a summary: made into one there
  };
  const watchSettings = () => { const v = config.value('watchdog', {}); return Object.assign({}, WATCH_DEFAULTS, v && typeof v === 'object' ? v : {}); };
  // Can the API be reached - asked with no model and no key (a HEAD to its address: any answer, even 404, means the line
  // is up; nothing is billed), kept 20 s. Where Claude Code goes another way - a proxy, ANTHROPIC_BASE_URL, Bedrock,
  // Vertex, Foundry, in the environment or your settings' env (lib/watchdog.js routedElsewhere) - a direct request says
  // nothing about it: taken as reachable, as before this was looked at.
  let onlineAt = 0, onlineWas = true, ue = { at: 0, v: null };
  const userEnv = () => { if (Date.now() - ue.at > 60000) { let v = null; try { const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8')); v = j && typeof j.env === 'object' ? j.env : null; } catch (e) {} ue = { at: Date.now(), v }; } return ue.v; };
  const apiOnline = deps.apiOnline || (() => {
    // (Claude Code going elsewhere or through a proxy - here or in ~/.claude/settings.json's env: no look, as before)
    if (require('./lib/watchdog').routedElsewhere(process.env, userEnv())) return Promise.resolve(true);
    if (Date.now() - onlineAt < 20000) return Promise.resolve(onlineWas);
    // (8 s over the whole of it: the request's own timeout is the socket's idle time only - a name lookup that does not
    // return is not under it; review 2026-12-03)
    return new Promise((resolve) => {
      let done = false, rq = null, all = null;
      const end = (v) => { if (done) return; done = true; clearTimeout(all); onlineAt = Date.now(); onlineWas = v; resolve(v); };
      all = setTimeout(() => { try { if (rq) rq.destroy(); } catch (e) {} end(false); }, 8000); if (all.unref) all.unref();
      try { rq = require('https').request({ host: 'api.anthropic.com', path: '/', method: 'HEAD', timeout: 8000 }, (res) => { res.resume(); end(true); });
        rq.on('timeout', () => { rq.destroy(); end(false); }); rq.on('error', () => end(false)); rq.on('close', () => end(false)); rq.end(); } catch (e) { end(false); }
    });
  });
  const dog = deps.noSchedules ? null : new Watchdog({ online: apiOnline, routed: () => require('./lib/watchdog').routedElsewhere(process.env, userEnv()), open: (n) => notices.open(n), resolve: (kind, sid, by) => notices.close(kind + ':' + sid, by), sessions, channels, peer, peerCheck: deps.peerCheck || peerSeen, tell: deps.tell || tell, settings: watchSettings, quota,
    transcript: (s) => { try { return S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir) || ''; } catch (e) { return ''; } },
    recall: () => config.value('watchdogState', null), remember: (st) => config.setValue('watchdogState', st) });
  // How hard this computer works (lib/machine.js)
  const machine = new MachineLib.Machine({ settings: () => ({ on: pref('machineAlert'), ram: pref('machineRam'), cpu: pref('machineCpu') }), vm: MAC ? () => Mac.vmStat() : null,
    procs: () => osProcs(), sessions: () => { fresh(); return sessions(); }, own: process.pid, tell: deps.tell || tell,
    notices: { open: (n) => notices.open(n), update: (k, title, text) => notices.update(k, title, text), close: (k, by) => notices.close(k, by), isOpen: (k) => notices.openList().some((n) => n.key === k), list: () => notices.openList() },
    recall: () => config.value('machineState', null), remember: (st) => config.setValue('machineState', st) });
  // (a throw: the database held for a moment - looked at again in five seconds)
  if (!deps.noSchedules && !deps.noTimers) { machine.look(); const t = setInterval(() => { try { if (leading()) machine.tick(); } catch (e) {} }, MachineLib.EVERY); if (t.unref) t.unref(); }
  // The monthly budget (lib/budget.js): looked at every ten minutes against this month's figure; said once per point per month.
  const budgetCheck = async () => {
    try {
      if (!leading()) return;
      const st = Budget.clean(config.value('budget', {})); if (!st.monthly) return;
      const now = new Date(), r = await monthly.get(ymOf(now), false);
      if (!r || !r.ok || !r.priced || !r.total) return;
      const d = Budget.decide({ month: r.month, cost: r.total.cost, day: now.getDate(), daysInMonth: r.daysInMonth, settings: st, state: config.value('budgetState', null) });
      notices.closeKind('budget', 'month over', 'budget:' + r.month + ':');   // last month's are over
      if (d.tell) {
        config.setValue('budgetState', d.state); (deps.tell || tell)(d.tell.title, d.tell.text);
        const over = d.pct >= 100;
        if (over) notices.close('budget:' + r.month + ':warn', 'superseded');
        notices.open({ key: 'budget:' + r.month + ':' + (over ? '100' : 'warn'), kind: 'budget', title: d.tell.title, text: d.tell.text });
      }
    } catch (e) {}
  };
  if (!deps.noSchedules && !deps.noTimers) { const t = setInterval(budgetCheck, 600000); if (t.unref) t.unref(); setTimeout(budgetCheck, 45000).unref(); }
  const auto = new Auto({   // always there (its switches and log); it acts only on its timer, which tests leave off
    settings: () => config.value('auto', {}),
    recall: () => config.value('autoState', null), remember: (st) => config.setValue('autoState', st),
    cbmFolders: () => { if (!isOn('cbm') || !cbmScript()) return []; const x = instNow()['cbm-guard']; return x ? [...new Set(x.installs.map((i) => i.project).filter(Boolean))].filter(isDir) : []; },
    cbmCheck: (folder) => (deps.cbmCheck || Rooms.cbmCheck)(folder, cbmScript()),
    rebuild: (fix) => (deps.rebuildIndex || Rooms.rebuildIndex)(fix),
    forget: (folder) => cbmCache.delete(folder),
    update: () => (!isOn('versions') ? Promise.resolve({ ok: true, summary: '', skipped: true }) : outOn('outboundUpdates') ? updatePlugins() : Promise.resolve({ ok: true, summary: '' })),
    updater: () => isOn('versions'),   // plugin-manager here: what the day's update is made with
    canUpdate: () => outOn('outboundUpdates'),   // (off: the day's update not done, and not marked done - on again later that day, it is done)
    version: () => VERSION,
    // once a day: what there is to update (read only - the marketplace asked for its newest versions), and whether the
    // board installed is newer than this one running; the page shows 「有新版本，點我更新」 only then
    // The newest board is the one published on GitHub - the marketplace, just fetched again by plugin-manager - not the
    // monorepo's working copy on this computer (asked 2026-11-21: "it is to check my GitHub repo, not only what is here":
    // a version changed here and not pushed was said to be new, and on another computer nothing new was ever seen).
    // Without plugin-manager, or when it could not fetch: the version installed (what /session-board would start).
    check: async () => {
      const inst = instNow();
      let installed = VERSION;
      const root = deps.boardRoot || (inst['session-board'] && inst['session-board'].root);
      if (root) { try { installed = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version || VERSION; } catch (e) {} }
      if (!isOn('versions') || !outOn('outboundUpdates')) return { ok: true, behind: [], board: { running: VERSION, newest: installed, from: 'installed', installed }, offline: !outOn('outboundUpdates') };   // (not asked of GitHub: 對外連線 off - asked again once it is on)
      const pm = await (deps.pluginManager || Plugins.pluginManager)(inst, { refresh: true, run: deps.pluginsRun });
      const published = pm && pm.checked && pm.latest && pm.latest['session-board'];
      if (published) boardSeen = published;
      const board = { running: VERSION, newest: published || installed, from: published ? 'github' : 'installed', installed };
      return { ok: !!(pm && pm.checked), error: (pm && pm.error) || '', behind: ((pm && pm.behind) || []).map((b) => ({ name: b.name, from: b.from, to: b.to })), board };
    },
    harnessDue: () => harnessFolders().map((p) => ({ folder: p, name: path.basename(p), st: Harness.stateOf(p) })).filter((p) => p.st.installed && p.st.due && p.st.due.length),
    startReview: async (folder) => { try { const sync = accounts.syncForHealthCheck(); const c = channels.create(path.resolve(folder), undefined, { provider: queueProvider().provider }); noteOpened(c.sessionId, 'health', path.basename(folder)); const r = channels.send(c.sessionId, '/harness:review'); fresh(); return r && r.ok === false ? r : { ok: true, sharedSync: sync.lines }; } catch (e) { return { ok: false, error: String(e.message || e) }; } },
    tell: (t, x) => (deps.tell || tell)(t, x),
  });
  if (!deps.noSchedules && !deps.noTimers) { const t = setInterval(() => { if (leading()) auto.tick(); }, 600000); if (t.unref) t.unref(); setTimeout(() => { if (leading()) auto.tick(); }, 90000).unref(); }
  if (dog && !deps.noTimers) { const t = setInterval(() => { if (leading()) dog.tick(); }, 30000); if (t.unref) t.unref(); setTimeout(() => { if (leading()) dog.tick(); }, 15000).unref(); }
  // A conversation come to wait for you, told to your phones while you are away from this computer (lib/push.js)
  const pusher = deps.pusher || new Push.Pusher();
  if (!deps.noTimers) { const t = setInterval(() => { if (leading()) pusher.tick(sessions()).catch(() => {}); }, 30000); if (t.unref) t.unref(); setTimeout(() => { if (leading()) pusher.tick(sessions()).catch(() => {}); }, 20000).unref(); }
  // The ends of every old transcript read once, a little at a time, a minute after starting: the first search (never
  // limited in time) and 「更早的」 then answer from what is remembered instead of reading a thousand files first.
  // everything said in every conversation, for the search (lib/saidindex.js): looked through a minute and a half after starting, then whenever a search finds it a minute old
  const saidIndex = deps.saidIndex || new SaidIndex({ dbFile: path.join(path.dirname(config.CONFIG_FILE), 'said.db'), projectsDir: S.DEFAULTS.projectsDir });
  // what the last scan kept of each transcript (lib/said-sql/002): the conversations not open listed and searched at once
  // after a start, not after reading the ends of every transcript again
  if (!deps.saidIndex && !deps.noTimers) { try { const h = require('./lib/saidindex').pastHeads(saidIndex.dbFile); Past.prime(h); S.primeTitles(h); } catch (e) {} }
  if (!deps.noTimers) { const t = setTimeout(() => { saidIndex.refresh(); }, 90000); if (t.unref) t.unref(); const h = setInterval(() => { saidIndex.refresh(); }, 15 * 60000); if (h.unref) h.unref(); }
  if (!deps.noTimers) setTimeout(() => { Past.listAsync({ projectsDir: S.DEFAULTS.projectsDir, days: 0, limit: 5000 }).catch(() => {}); }, 60000).unref();

  const appTickets = deps.appTickets || new AppTicket.AppTickets(path.join(path.dirname(config.CONFIG_FILE), 'app-tickets.json'));
  const listDelta = listDeltas();
  const server = http.createServer(async (req, res) => {
    try {
      res.boardZip = req.method !== 'HEAD' && /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      // Tailscale Funnel (open to the internet, for LINE) never reaches the board itself: only its own listener (lib/line.js)
      if (req.headers['tailscale-funnel-request']) return send(res, 403, { error: 'not here' });
      // Through tailscale serve only while 「從其他裝置連線」 is on: switched off, no other device gets in, whatever
      // `tailscale serve` was left set up (it arrives on 127.0.0.1, which the switch alone does not close)
      if (viaServe(req) && config.value('remoteTailscale', false) !== true) return send(res, 403, { error: '從其他裝置連線已關閉' });
      if (!(await gate.allows(clientAddr(req)))) return send(res, 403, { error: 'not one of your devices' });
      const hostIn = String(req.headers.host || '');
      // the https address through tailscale serve: this computer's Tailscale name (on 443 none in the header; served on
      // another https port, the name and that port - the address the settings show)
      const hm = /^([^:]+)(?::(\d{1,5}))?$/.exec(hostIn);
      const servedHost = viaServe(req) && gate.info && gate.info.ok && !!gate.info.name && !!hm && hm[1].toLowerCase() === gate.info.name.toLowerCase();
      if (!allowedHosts.has(hostIn) && !servedHost) return send(res, 403, { error: 'bad host' });
      const url = new URL(req.url, `http://${HOST}:${port}`);
      const p = url.pathname;
      const q = url.searchParams;

      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendPage(res, pageHtml());
      // the pictures shown while something is being read (public/load): nothing of yours, the page's <img> carries no key
      const lp = /^\/load\/([a-z]{2,10})\/([a-z0-9-]{2,40})\.(webp|svg)$/.exec(p);
      if (req.method === 'GET' && lp) { const drawn = lp[1] === 'mine' || lp[1] === 'draft'; let b = null; try { b = drawn ? (lp[3] === 'svg' ? loadDraw.picture(lp[1], lp[2]) : null) : fs.readFileSync(path.join(__dirname, 'public', 'load', lp[1], lp[2] + '.' + lp[3])); } catch (e) {} if (!b) return send(res, 404, { error: 'not found' }); res.writeHead(200, { 'Content-Type': lp[3] === 'svg' ? 'image/svg+xml' : 'image/webp', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Content-Length': b.length, 'Cache-Control': 'max-age=604800', 'X-Content-Type-Options': 'nosniff' }); return res.end(b); }
      // The board as an app on the home screen (lib/appticket.js): what it is called and opens (no key in it - a ticket
      // at most, the one the page put in its address), its pictures, and a ticket handed in for the key, once.
      // what answers when the board cannot be reached (public/sw.js): nothing of yours in it
      if (req.method === 'GET' && p === '/sw.js') { let b = null; try { b = fs.readFileSync(path.join(__dirname, 'public', 'sw.js')); } catch (e) {} if (!b) return send(res, 404, { error: 'not found' }); res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Service-Worker-Allowed': '/' }); return res.end(b); }
      if (req.method === 'GET' && p === '/app.webmanifest') { const b = Buffer.from(JSON.stringify(AppTicket.manifest(q.get('ticket')))); res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': b.length }); return res.end(b); }
      const ip = /^\/icons\/app-(180|192|512)\.png$/.exec(p);
      if (req.method === 'GET' && ip) { let b = null; try { b = fs.readFileSync(path.join(__dirname, 'public', 'icons', 'app-' + ip[1] + '.png')); } catch (e) {} if (!b) return send(res, 404, { error: 'not found' }); res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': b.length, 'Cache-Control': 'max-age=604800', 'X-Content-Type-Options': 'nosniff' }); return res.end(b); }
      if (req.method === 'POST' && p === '/app/redeem') {
        let body = {}; try { body = (await readBody(req, 4096)) || {}; } catch (e) {}
        return appTickets.use(body && body.ticket) ? send(res, 200, { ok: true, token }) : send(res, 403, { ok: false, error: '這張登入碼已經用過或過期了' });
      }
      if (req.method === 'GET' && p === '/api/ping') return send(res, 200, Object.assign({ app: 'session-board', version: VERSION, pid: process.pid }, restartQueue ? { restartQueued: true } : {}, !restartQueue && restartEnded ? { restartEnded: restartEnded.why } : {}, restartGoing ? { restarting: true } : {}));   // (start.js --refresh: an ask whose answer was lost is watched, not asked again)
      if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });

      // A PDF in the preview (also an Office file turned into one): the browser's PDF viewer saves what it shows under
      // the last part of its address, so it gets an address that ends in the file's name - a ticket the page asked for
      // with its token (POST /api/file/ticket): one file, ten minutes, read-only, sent inline as a PDF and nothing else.
      // An iframe cannot send the token header, and the token is never put into an address.
      if (req.method === 'GET' && p.startsWith('/api/view/')) {
        const id = p.split('/')[3] || '', t = viewTickets.get(id);
        if (!t || t.exp < Date.now()) { viewTickets.delete(id); return send(res, 404, { error: '這個預覽網址已經過期，請重新開一次預覽' }); }
        // Only from the device that asked for it: a page can send its own address anywhere (open it in a window, go to
        // another site with it in the address - no sandbox stops a page from leaving), and an address alone is not the key.
        if (t.from && t.from !== clientAddr(req)) return send(res, 404, { error: '這個預覽網址只能在開它的那台裝置上看' });
        // A web page (.html) as a page: it and what it loads from beside it (pictures, styles, scripts), from that
        // folder down only. What a page needs and nothing else is served (no file whose name or folder starts with a
        // dot: .env, .git), and the page is shut in - a sandbox with an origin of its own and no connections - so it
        // can neither read the board's key nor ask the board for anything (asked 2026-11-19: a page opened on the
        // phone showed none of its pictures).
        if (t.site) {
          let rel = ''; try { rel = decodeURIComponent(p.split('/').slice(4).join('/')); } catch (e) { return send(res, 400, { error: 'bad path' }); }
          // Plain names joined by "/" only - checked BEFORE anything touches the disk: no "\" or ":" (a "\\host\share" or
          // "C:" path reaches the network or another drive, and would send this computer's Windows sign-in to a host the
          // page names), no empty part ("///host/..."), nothing starting with "." and no 8.3 short name ("CLAUDE~2" is
          // .claude) - review 2026-11-19
          const parts = rel.split('/');
          if (!rel || /[\\:\0]/.test(rel) || parts.some((s) => !s || s.startsWith('.') || /~\d/.test(s))) return send(res, 404, { error: '找不到' });
          const want = path.resolve(t.dir, ...parts);
          const lex = path.relative(t.dir, want); if (!lex || lex.startsWith('..') || path.isAbsolute(lex)) return send(res, 404, { error: '找不到' });
          // No link (symbolic link or junction) under the page's folder is followed: where one leads cannot be judged from
          // its text (one link to another, a mapped drive, a \\host path), and finding out by following it would already
          // reach that computer. A page is made of files beside it; it does not need links.
          for (let i = 1, at = t.dir; i <= parts.length; i++) {
            at = path.join(at, parts[i - 1]);
            let ls; try { ls = fs.lstatSync(at); } catch (e) { return send(res, 404, { error: '找不到' }); }
            if (ls.isSymbolicLink()) return send(res, 404, { error: '找不到' });
          }
          let real = ''; try { real = fs.realpathSync.native(want); } catch (e) { return send(res, 404, { error: '找不到' }); }
          // and again on the real, long names: inside the folder, and nothing on the way starting with "."
          const inside = path.relative(t.dirReal, real); if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || inside.split(/[\\/]/).some((s) => s.startsWith('.'))) return send(res, 404, { error: '找不到' });
          const type = SITE_TYPES[path.extname(real).toLowerCase()];
          // Opened first, then checked to be the very file looked at: one swapped in between the checks and the reading
          // (a link put in its place) is not what gets read - the open file is, whatever its name points at afterwards.
          let fd = null, st;
          try {
            // a plain file only, looked at BEFORE opening, and opened without waiting: opening a named pipe (macOS) waits
            // for a writer and would hold the whole board (review 2026-11-19)
            if (!fs.statSync(real).isFile()) throw new Error('not a file');
            fd = fs.openSync(real, OPEN_NOWAIT); st = fs.fstatSync(fd);
            // the file's number compared as a big integer (it is past what a plain number holds exactly); the volume only
            // when both report one (on Windows the open file's does, the name's says 0 - measured 2026-11-19)
            const open = fs.fstatSync(fd, { bigint: true }), again = fs.realpathSync.native(want), named = fs.statSync(again, { bigint: true });
            if (again !== real || named.ino !== open.ino || (named.dev && open.dev && named.dev !== open.dev) || fs.lstatSync(want).isSymbolicLink()) throw new Error('changed');
            // one name only: a hard link (a second name for a file kept elsewhere - .credentials.json named x.png) looks
            // like any file and its number is that file's, so a file with more than one name is not served from a page's
            // folder (review 2026-11-19). A page's own pictures, styles and scripts have one.
            // (the page itself excepted: it is the file you opened, whatever names it has - an upload sent again after
            // 20 days is given a second name, for one)
            let isPage = false; try { isPage = real === fs.realpathSync.native(t.abs); } catch (e) {}
            if (open.nlink > 1n && !isPage) throw new Error('more than one name');
          } catch (e) { if (fd !== null) fs.closeSync(fd); return send(res, 404, { error: '找不到' }); }
          // A page put inside the page (harness's flow.html is three charts of their own): the one around it is shut in, so it
          // is of no origin at all and "frame-ancestors 'self'" would never be it - left out for those. They are shut in the same way,
          // and their address is this ticket's: not to be guessed, and only for the device that asked.
          let onPage = true; try { onPage = real === fs.realpathSync.native(t.abs); } catch (e) {}
          if (!type || !st.isFile() || st.size > 50 * 1024 * 1024) { fs.closeSync(fd); return send(res, 404, { error: '找不到' }); }
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "sandbox allow-scripts allow-popups; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'self'" + (onPage ? "; frame-ancestors 'self'" : '') });
          return sendFile(fs.createReadStream(null, { fd, autoClose: true }), res);
        }
        let file = t.abs;
        if (t.office) { const r = await F.officePdf(t.abs, convertOffice); if (!r.ok) return send(res, 500, { error: r.error }); file = r.file; }
        else if (!F.realFile(t.abs) || F.kindOf(t.abs) !== 'pdf') return send(res, 404, { error: '找不到這個檔案' });
        // Opened first, then checked to be the file the ticket was given for (its number taken when it was given - not a
        // file or link put in its place since), and read from what is open. (An Office file's PDF is the board's own copy.)
        let pfd = null;
        try {
          const preal = fs.realpathSync.native(file);
          if (!fs.statSync(preal).isFile()) throw new Error('not a file');   // (as above: never open a pipe)
          pfd = fs.openSync(preal, OPEN_NOWAIT);
          const open = fs.fstatSync(pfd, { bigint: true });
          if (!open.isFile() || (!t.office && t.ino && String(open.ino) !== t.ino)) throw new Error('changed');
        } catch (e) { if (pfd !== null) fs.closeSync(pfd); return send(res, 404, { error: '找不到這個檔案' }); }
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': "inline; filename=\"" + t.name.replace(/[^\x20-\x7e]|["\\]/g, '_') + "\"; filename*=UTF-8''" + encodeURIComponent(t.name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        return sendFile(fs.createReadStream(null, { fd: pfd, autoClose: true }), res);
      }

      // A collaboration member's messaging tool (lib/collabrelay.js) posts
      // here with its own per-member token, not the board's: this computer
      // only (never through Tailscale, even with a token), and the token
      // says who is sending - the body cannot claim another member.
      if (req.method === 'POST' && p === '/api/collab/relay') {
        const addr = String(req.socket.remoteAddress || '');
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr) || viaServe(req)) return send(res, 403, { ok: false, error: '只接受這台電腦上的傳訊' });
        const identity = relay.auth(String(req.headers['x-collab-token'] || ''));
        if (!identity) return send(res, 401, { ok: false, error: '傳訊權杖不對或已過期，訊息沒有送出（成員程序重新啟動會拿到新的）' });
        let body = {}; try { body = (await readBody(req, 64 * 1024)) || {}; } catch (e) { return send(res, 400, { ok: false, error: '內容讀不懂' }); }
        if (body.method === 'board_send_message') return send(res, 200, await relaySend(identity, body.params || {}));
        if (body.method === 'board_list_members') return send(res, 200, relayListMembers(identity));
        return send(res, 400, { ok: false, error: '沒有這個方法' });
      }

      // EventSource cannot set a header, so the stream alone takes the token from the query.
      const given = p === '/api/stream' ? String(q.get('t') || '') : String(req.headers['x-board-token'] || '');
      if (!sameToken(given, token)) return send(res, 401, { error: 'bad token' });

      if (req.method === 'GET') {
        // page: identifies the page file as it is on disk now. A tab that was
        // opened before the file changed sees a different value and reloads
        // itself; otherwise it keeps running old code until someone presses F5
        // (which is how "the links still are not clickable" happened, 2026-11-13).
        // features.<provider>.installHint: the one install wording (lib/codex.js, lib/copilot.js, lib/gemini.js),
        // sent to the page so it never hand-writes the npm commands again (2026-12-11)
        if (p === '/api/sessions') return send(res, 200, listDelta({ now: Date.now(), version: VERSION, restartQueued: !!restartQueue, page: pageTag(), features: { platform: process.platform, port, editPics: true, loadMine: loadDraw.mine(), textSize: textSize(), textSizeTouch: textSize('textSizeTouch'), prefs: prefs(), fork: config.value('showFork', false) === true, goal2: goal2Live(), integrations: Object.fromEntries(Object.entries(integrationsNow()).map(([k, x]) => [k, x.on])), codex: { installed: !!codexBin(), installHint: Codex.INSTALL_HINT }, copilot: { installed: !!copilotBin(), installHint: Copilot.INSTALL_HINT }, gemini: { installed: !!geminiBin(), installHint: Gemini.INSTALL_HINT }, antigravity: { installed: !!agyBin(), installHint: AGY_INSTALL_HINT }, defaultProvider: accounts.defaultProvider(), queue: accounts.queueView().map((i) => ({ provider: i.provider, display: i.display, enabled: i.enabled, current: i.current, runs: !!i.runs, usable: i.usable, status: i.status, installed: i.installed, signedIn: i.signedIn, usedUp: i.usedUp })), claudeDisplay: 'Claude · ' + accounts.current().name, claudeSignedIn: accounts.signedIn(accounts.state.current) }, sessions: shownList(), groups: sideGroups().groups, inbox: inbox && inbox.enabled() ? inbox.inbox.counts() : null /* null: the inbox is off, the page does not show it */, noticeOpen: notices.openCount() + schedules.noticeCount(), schedNotices: schedules.noticeCount(), machine: machine.now() }, /^[0-9a-f]{16}$/.test(String(req.headers['x-list-have'] || '')) ? req.headers['x-list-have'] : ''));
        if (p === '/api/inbox') {
          if (!inbox) return send(res, 200, { threads: [], status: null });
          return send(res, 200, { threads: inbox.inbox.threads({ status: q.get('status') || '', triage: q.get('triage') || '', open: q.get('open') === '1', source: q.get('source') || '', q: String(q.get('q') || '').slice(0, 100), limit: 200 }), status: inbox.status(), routes: inbox.inbox.routes() });
        }
        if (p === '/api/inbox/thread') {
          const t = inbox && inbox.inbox.thread(String(q.get('id') || ''));
          if (!t) return send(res, 404, { error: '找不到這串訊息' });
          if (q.get('peek') !== '1') inbox.inbox.markSeen(t.thread_id);   // peek: the tour showing it, not the user reading it
          return send(res, 200, t);
        }
        if (p === '/api/messages') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { error: 'session not found' });
          const ch0 = channels.get(s.sessionId);
          if (ch0 && isTurnProvider(ch0.provider)) {
            // The board-kept log, paged like a transcript (2026-12-11: before/after were ignored and
            // the whole log came back, and an error was relabelled 'assistant' so it read as a
            // reply). before/after are item offsets here: before=N is the 120 items before N,
            // after=N the items from N on (at most 1000); neither is the newest 120.
            // useId: a step's own id, as Claude's items carry it (the page joins a live completion and a refused step's
            // way round by it). Its outcome rides as `failed`, the useIds of the failed steps on the page sent - the one
            // contract Claude's pages have (lib/history.js readHistory); a refusal (declined) is not a failure (2026-12-22)
            const all = (ch0.log || []).map((x) => ({ id: x.id, role: x.role, text: x.text || '', tool: x.tool || undefined, useId: x.role === 'tool' && x.useId ? x.useId : undefined, boardOk: x.role === 'tool' && x.boardOk ? true : undefined, ts: x.ts || 0, truncated: x.truncated || undefined, cmd: x.cmd || undefined, images: x.images || undefined, imgAt: Array.isArray(x.files) && x.files.length ? x.files.map((f, i) => i) : undefined, canEdit: x.role === 'user' && ((ch0.provider === 'codex' && !!x.turnId) || (ch0.provider === 'antigravity' && Antigravity.editPoint(x, ch0.agySessionId).ok)) ? true : undefined }));   // canEdit: Codex can go back to it (thread/revert, 2026-12-22); Antigravity can branch before it (session/fork, 2026-12-28 - lib/antigravity.js editPoint). cmd: a notice card's copyable command survives a reload (2026-12-22)
            const off0 = (k) => { const v = q.get(k); return v != null && /^\d{1,15}$/.test(v) ? Number(v) : undefined; };
            const before0 = off0('before'), after0 = off0('after');
            let from0, items0, max0;
            if (after0 !== undefined && before0 === undefined) { from0 = Math.min(after0, all.length); items0 = all.slice(from0, from0 + 1000); max0 = 1000; }
            else { const end0 = Math.min(before0 === undefined ? all.length : before0, all.length); from0 = Math.max(0, end0 - 120); items0 = all.slice(from0, end0); max0 = 120; }
            const failed0 = (ch0.log || []).slice(from0, from0 + items0.length).filter((x) => x && x.role === 'tool' && x.toolFailed && !x.declined && x.useId).map((x) => String(x.useId));
            // (after the page is cut: before/after stay places in the log)
            { const no = new Set([...Delivered.unshown(ch0.log)].map((x) => x.id)); if (no.size) items0 = items0.filter((x) => !no.has(x.id)); }
            { const h0 = { items: items0 }; await sayOnce(s, h0); items0 = h0.items; }
            return send(res, 200, Object.assign({ items: items0, more: from0 > 0, from: from0, cut: ch0.provider, max: max0 }, failed0.length ? { failed: failed0 } : {}));
          }
          const file = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
          // One page of 120 at a time, never the whole file - a transcript can be hundreds of megabytes (lib/history.js
          // readHistory): the newest; before=<offset> - the page before that place ("load earlier", read back from there,
          // not from the end again); after=<offset> - all from that place on (the newest part while earlier pages are on
          // the page). A `max` of an older page is not taken: it asked for 3 000, read back from the end each time.
          const off = (k) => { const v = q.get(k); if (v == null || !/^\d{1,15}$/.test(v)) return undefined; return Number(v); };
          // (both: a page before a place, read back no further than another - the part between the earlier pages and the
          // newest part, when the newest part could not be read back to them in one go)
          const before = off('before'), after = off('after'), page = after === undefined || before !== undefined;
          const ch = channels.get(s.sessionId), hide = ch && Array.isArray(ch.rewinds) && ch.rewinds.length ? ch.rewinds : undefined;   // (the ways gone back from)
          const h = file ? cachedHistory(file, { max: page ? W.TURN_ITEMS : undefined, before, after, hide }) : { items: [], more: false, from: 0 };
          // cut: which file and which parts gone back from the places were read with - pages read under another (gone back
          // from since, here or in another tab) no longer fit with these, and the page lets them go (review 2026-12-08: the
          // way gone back from stayed on the earlier pages)
          await sayOnce(s, h);
          const cut = require('crypto').createHash('sha1').update(String(file || '') + '\n' + JSON.stringify(hide || [])).digest('hex').slice(0, 16);
          return send(res, 200, Object.assign({}, h, { cut, max: page ? W.TURN_ITEMS : require('./lib/history').AFTER_MAX }));   // (how many it may give: the newest part from a place, up to 1 000)
        }
        // A background command of a board conversation: what it is and the end of what it has printed so far.
        if (p === '/api/task') {
          const info = channels.taskInfo ? channels.taskInfo(String(q.get('sid') || ''), String(q.get('id') || '')) : null;
          if (!info) return send(res, 404, { ok: false, error: '找不到這個背景工作（可能已經結束超過 10 分鐘）' });
          let text = '', size = 0, truncated = false;
          if (info.path) {
            try {
              const st = fs.statSync(info.path); size = st.size;
              const want = Math.min(size, TASK_TAIL);
              const fd = fs.openSync(info.path, 'r');
              try { const b = Buffer.allocUnsafe(want); const n = fs.readSync(fd, b, 0, want, size - want); text = b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
              truncated = size > want;
              if (truncated) text = text.slice(text.indexOf('\n') + 1);   // start at a whole line
            } catch (e) { text = ''; info.readError = '輸出檔讀不到（可能已經被清掉）'; }
          }
          return send(res, 200, Object.assign({ ok: true, text, size, truncated }, info));
        }
        if (p === '/api/authrules') return send(res, 200, { ok: true, rules: AuthRules.list(config.value), over: AuthRules.overLimit(config.value), notes: Object.fromEntries(authNotes) });
        // (a first look waits a moment for who is signed in, so the emails are there on the first draw)
        if (p === '/api/accounts') { if (url.searchParams.get('who')) { acctLook(); if (url.searchParams.get('only') !== 'codex') gmLook(); } accountsView(); return who.settle(4000).then(() => send(res, 200, Object.assign({ ok: true }, accountsView()))); }   // (?who=1: the account settings are open - geminiWho above)
        // The asset ledger (2026-12-18): every Claude asset, per-provider status
        if (p === '/api/assets') {
          // project layer: the folder of the most recent board conversation,
          // unless the caller names one - the ledger says which folder it used
          const cwd = String(q.get('cwd') || '') || (channels.list().filter((c) => c.cwd && !c.boardInternal).sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0))[0] || {}).cwd || '';
          try { return send(res, 200, Object.assign({ ok: true }, Assets.inventory(channels.homeDir || os.homedir(), cwd,
            { modelMap: pref('modelMap') || {}, promptHooks: pref('portabilityPromptHooks') !== false, hooks: pref('portabilityHooks') !== false }))); }
          catch (e) { return send(res, 500, { ok: false, error: '清冊讀不到：' + String((e && e.message) || e).slice(0, 160) }); }
        }
        if (p === '/api/assets/verify') return send(res, 200, { ok: true, job: verifyJob });
        if (p === '/api/config') return send(res, 200, { config: config.load(), file: config.CONFIG_FILE, keepAlive: keepOn(), keepAliveEvery: Keepalive.EVERY_MIN, autoStart: autostart.isOn(), autoStartFile: autostart.fileShown ? autostart.fileShown() : path.join(autostart.startupDir(), autostart.NAME),
          notify: config.value('notify', true) !== false, notifyClick: clickSet(), notifyOwnChain: Notify.ownChainPresent(), showFork: config.value('showFork', false) === true, autoHideDays: autoHideDays(), prefs: prefs(), integrations: integrationsNow(),
          httpsUrl: config.value('remoteTailscale', false) === true ? await httpsUrl() : '',
          remote: Object.assign({ on: config.value('remoteTailscale', false) === true }, server.remoteState(), q.get('devices') === '1' ? { tailscale: await (deps.remoteInfo || Remote.info)() } : {}) });
        // The lines of 「一律不列出的資料夾」 that leave this folder out, matched the way the list is used (a name, ~/…, quoted,
        // 桌面 …): asked by the page's 「列出這個資料夾的對話」, not matched again there (review 2026-11-29: it knew only
        // whole paths, and said a line that is there was not). The whole list too: what it takes them out of is this, not
        // the page's own copy, which can be out of date (another tab) or not there yet.
        if (p === '/api/folders/hiding') {
          const cwd = String(q.get('cwd') || ''), list = pref('hideProgramFolders');
          return send(res, 200, { lines: cwd && Array.isArray(list) ? list.filter((x) => Folders.within(cwd, x)) : [], list: Array.isArray(list) ? list : [] });
        }
        // The folders conversations ran in, for a field one is typed in: found, with q in their name (n: how many conversations).
        // typed: what q itself would cover; entries: what each entry of hideProgramFolders covers.
        if (p === '/api/folders') {
          const f = await foldersRan(), text = String(q.get('q') || '').trim().slice(0, 400);
          let total = 0; for (const n of f.counts.values()) total += n;
          return send(res, 200, { total, found: Folders.search(text, f.counts), typed: text ? folderSums(text, f) : null, entries: q.get('entries') === '1' ? pref('hideProgramFolders').map((v) => Object.assign({ v, name: Folders.isName(v) }, folderSums(v, f))) : undefined });
        }
        // Conversations of the last 30 days that are not open now, newest first; q searches title, folder and what you said first and last.
        if (p === '/api/past') {
          // a search finds what you took off the lists too (2026-11-23: 「怎麼可能沒有」), and says so
          const words = String(q.get('q') || '').trim().slice(0, 100), offList = new Set(hiddenList()), openNow = sessions();
          const exclude = new Set([...openNow.map((s) => s.sessionId), ...(words ? [] : offList)]);
          const deep = words ? await saidIndex.search(words) : null;
          if (words && !deps.noTimers) saidIndex.refresh();
          const known = boardStarted(), hideProg = pref('hideProgramSessions');
          const sec = bySecretary(), hide = q.get('programs') === '1' ? null : (d) => sec.has(d.sessionId) || inHiddenFolder(d.cwd) || (hideProg && pastProgram(d, known));
          const given = customTitles();
          // ?days=all: the earlier ones too (asked for on the page); a search is never limited in time (lib/past.js)
          const days = q.get('days') === 'all' ? 0 : undefined, limit = days === 0 || q.get('q') ? 5000 : 600;
          const pl = await Past.listAsync({ projectsDir: S.DEFAULTS.projectsDir, exclude, hide, names: given, deep, q: words, limit, days });   /* all of them: the page lists them by folder */
          for (const x of pl.items) if (given[x.sessionId]) { x.title = given[x.sessionId]; x.named = true; }   // a name given on the board, here too
          for (const x of pl.items) if (offList.has(x.sessionId)) x.offList = true;
          // said: where in the open ones; indexing: not every conversation has been looked at yet
          const inOpen = {}; if (deep) for (const s of openNow) if (deep.has(s.sessionId)) inOpen[s.sessionId] = deep.get(s.sessionId);
          return send(res, 200, Object.assign(pl, { hidden: hiddenList().length }, words ? { said: inOpen, indexing: !saidIndex.ready() } : {}));
        }
        // What one tool call of a conversation actually did (lib/history.js toolDetailAt): asked for when its line is opened.
        // One picture of a message, out of the session's transcript (lib/history.js imageAt): asked for when the message is drawn.
        if (p === '/api/image') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { error: 'session not found' });
          const own = channels.picture ? channels.picture(s.sessionId, String(q.get('id') || ''), Number(q.get('i'))) : null;   // one the board has itself: just sent, not taken in, or a Codex/Copilot/Gemini message's
          const file = own ? null : S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
          const im = own || (file ? require('./lib/history').imageAt(file, String(q.get('id') || ''), Number(q.get('i'))) : null);
          if (!im) return send(res, 404, { error: '找不到這張圖' });
          res.writeHead(200, { 'Content-Type': im.mime, 'Content-Length': im.bytes.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
          return res.end(im.bytes);
        }
        if (p === '/api/tool') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { error: 'session not found' });
          // a Codex/Copilot/Gemini conversation has no Claude transcript: what its step returned (on a failure, the
          // error's own words) is in the board-kept log, as the page got it live - capped there (lib/chat.js _turnLog,
          // trimLog), and asked for one step at a time here, not carried by every /api/messages page (2026-12-22)
          const chT = channels.get(s.sessionId);
          if (chT && isTurnProvider(chT.provider)) {
            const x = (chT.log || []).find((y) => y && y.role === 'tool' && y.id === String(q.get('id') || ''));
            return send(res, x ? 200 : 404, x ? { tool: String(x.tool || ''), detail: String(x.detail || '') } : { error: '找不到這個動作的紀錄' });
          }
          const file = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
          const d = file ? require('./lib/history').toolDetailAt(file, String(q.get('id') || '')) : null;
          return send(res, d ? 200 : 404, d || { error: '找不到這個動作的紀錄' });
        }
        // What a session changed (lib/changes.js): the files it edited or wrote, read out of its own transcript - and,
        // apart from that, what is uncommitted in its folder according to git, whoever changed it.
        if (p === '/api/changes' || p === '/api/changes/file' || p === '/api/changes/git' || p === '/api/changes/gitfile') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { error: 'session not found' });
          if (p === '/api/changes/git') return send(res, 200, isDir(s.cwd) ? await Changes.gitChanges(s.cwd, gitRun) : { repo: false, reason: '這個 session 的資料夾已經不存在' });
          if (p === '/api/changes/gitfile') { const r = isDir(s.cwd) ? await Changes.gitFileDiff(s.cwd, String(q.get('path') || ''), gitRun) : { ok: false, error: '這個 session 的資料夾已經不存在' }; return send(res, r.ok ? 200 : 404, r); }
          const file = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
          // its edits, the folder's files written in the session's time (made by a command it ran: lib/changes.js touched),
          // and the files and links its replies handed you
          if (p === '/api/changes') {
            const n = await saidOfFiles(s);
            if (!n) return send(res, 200, { files: [], adds: 0, dels: 0, touched: { files: [] }, given: [], links: [] });
            const own = n.log ? { files: [], adds: 0, dels: 0 } : await Changes.summary(file, s.cwd);
            const touched = !isDir(s.cwd) ? { files: [] } : n.log ? await Changes.touchedLog(n.log, s.cwd) : await Changes.touched(file, s.cwd);
            return send(res, 200, Object.assign(own, { touched, given: givenOf(s, n), links: n.links.sort((x, y) => y.at - x.at).slice(0, 50), linksTotal: n.links.length }));
          }
          const d = file ? await Changes.detail(file, String(q.get('path') || '')) : null;
          return send(res, d ? 200 : 404, d || { error: '這個 session 沒有改過這個檔案' });
        }
        // Looked at: first made true to the sessions as they are (an event may have been lost), then listed.
        if (p === '/api/notices') { const fixed = reconcile(); return send(res, 200, { open: notices.openList(), closed: notices.closedList(60), schedule: schedules.notices(), reconciled: fixed }); }
        if (p === '/api/budget') return send(res, 200, { settings: Budget.clean(config.value('budget', {})), state: config.value('budgetState', null) });
        // who uses most of this computer's memory and processor, asked when you press for it
      if (p === '/api/machine') {
        let list; try { list = await machine.ask(); } catch (e) { return send(res, 500, { ok: false, error: '查不到每個程式用了多少' }); }
        const top = (k) => list.slice().sort((a, b) => b[k] - a[k]).slice(0, 8);
        return send(res, 200, { ok: true, now: machine.now(), ram: top('mem'), cpu: top('cpu') });
      }
      if (p === '/api/watchdog') return send(res, 200, { on: !!dog, settings: watchSettings(), log: dog ? dog.log() : [] });
        // the mic's own words (lib/vocab.js): this person's, on this computer
        // (a project's: ?sid= the conversation, or ?cwd= a folder; neither - the engine only, no words)
        if (p === '/api/voice/local') { const pr = await whisper.probe(q.get('again') === '1'); return send(res, 200, { ok: true, available: !!pr.ok, why: pr.ok ? '' : String(pr.error || ''), version: pr.version || '', cuda: pr.cuda || 0, models: pr.models || [], python: pr.python || '', status: whisper.status(), choices: { models: WhisperLib.MODELS, precisions: WhisperLib.PRECISIONS, idle: WhisperLib.IDLE_MINUTES } }); }
        if (p === '/api/vocab') { const vo = vocabOf({ sid: q.get('sid') || '', cwd: q.get('cwd') || '' }); return send(res, 200, Object.assign(Vocab.list(vo.sources, vo.file), { cwd: vo.cwd, folder: vo.cwd ? path.basename(vo.cwd) : '', legacy: vo.file ? Vocab.legacyCount(vo.file) : 0, engine: config.value('voiceEngine', 'browser'), openaiKey: !!openaiKey(), whisper: { model: pref('whisperModel'), precision: pref('whisperPrecision'), idleMin: pref('whisperIdleMin'), status: whisper.status() } })); }
        // phone notifications: the board's public key (for a phone to subscribe with) and the phones that have
        if (p === '/api/push') return send(res, 200, { publicKey: pusher.publicKey(), awayMinutes: Push.AWAY_MS / 60000, idleUnknown: !!(pusher.canTell && pusher.lastIdle && pusher.lastIdle.ms === null), subs: pusher.subs().map((x) => ({ id: x.id, name: x.name, at: x.at })), log: pusher.log.slice(0, 5) });
        if (p === '/api/vocab/terms') { const vo = vocabOf({ sid: q.get('sid') || '', cwd: q.get('cwd') || '' }); return send(res, 200, { cwd: vo.cwd, terms: vo.file ? Vocab.terms(vo.sources, 100, vo.file) : [] }); }
        // What the board does by itself on a timer (asked 2026-11-21: "fetching is a schedule too - show the system's own,
        // hidden at first"): each with what it does, how often, whether it is on now, and when it last ran where known.
        if (p === '/api/system-jobs') {
          const st = auto ? auto.state() : {}, cfg = auto ? auto.settings() : {}, ib = inbox ? inbox.settings() : null;
          const lastOf = (...xs) => { const t = xs.filter((x) => Number.isFinite(x) && x > 0); return t.length ? Math.max(...t) : null; };
          const dayAt = (d) => (d ? new Date(d + 'T00:00:00').getTime() : null);
          const connected = inbox ? inbox.status().sources.filter((x) => x.on && x.configured).map((x) => x.name) : [];
          // 開著 only when it would do something: not without what it needs (asked 2026-12-03: 額度預算 開著 with no budget set
          // - budgetCheck returns at once; harnessDue is [] without harness; goal2.pending() is [] without goal2)
          // (each from what its job runs on: budgetCheck's Budget.clean, harnessFolders, auto's cbmFolders, goal2Live - review
          // 2026-12-03. deps.noTimers is the tests' own and not looked at here, so the rows can be tested)
          const budgetSet = Budget.clean(config.value('budget', {})), harnessIn = harnessFolders(), cbmIn = auto ? auto.ops.cbmFolders() : [], goal2Here = goal2Live();
          const asksGitHub = outOn('outboundUpdates') && isOn('versions');
          const usd = (x) => '$' + Math.round(x).toLocaleString('en-US');
          const jobs = [
            { key: 'inbox', name: '收件抓取', what: '從連上的來源抓新訊息（' + (connected.join('、') || '沒有連上的來源') + '），抓完自動判讀', every: ib && ib.enabled && ib.pollMinutes ? '每 ' + ib.pollMinutes + ' 分鐘' : '只在按「現在抓取」時', on: !!(ib && ib.enabled && ib.pollMinutes && connected.length), last: inbox && inbox.last ? inbox.last.at : null, where: 'inbox' },
            { key: 'check', name: '檢查更新', what: asksGitHub ? '向你的 GitHub（marketplace）問 plugin 與看板有沒有新版，有就顯示「有新版本」' : '比對這台電腦裝好的看板和正在跑的版本，裝了新的就顯示「有新版本」（' + (!isOn('versions') ? '這台沒有 plugin-manager' : '對外連線的「版本與更新」關著') + '：不會向 GitHub 查 plugin 與看板的新版）', every: '每天一次（失敗一小時後再試）', on: !!auto, last: st.check ? st.check.at : null, where: 'settings' },
            { key: 'update', name: '自動更新 plugin', what: '把這台電腦裝的 plugin 更新到 GitHub 上的最新版', every: '每天 ' + (cfg.updateAt || '09:00') + ' 之後一次', on: !!(auto && cfg.update) && outOn('outboundUpdates') && isOn('versions'), last: isOn('versions') ? dayAt(st.updateDay) : null, where: 'settings' },
            { key: 'cbm', name: '程式碼索引重建', what: '裝了 cbm-guard 的專案，索引落後最新 commit 就重建', every: '每個專案每 6 小時看一次', on: !!(auto && cfg.cbm) && cbmIn.length > 0, last: lastOf(...Object.values(st.cbmAt || {})), where: 'settings', missing: cbmIn.length ? '' : !isOn('cbm') ? '這台電腦沒有裝 cbm-guard' : !cbmScript() ? '找不到 cbm-guard 的索引檢查程式' : 'cbm-guard 沒有裝在任何專案（只裝在使用者層的不會檢查）' },
            { key: 'harness', name: 'harness 健檢', what: '該健檢的專案開一個對話跑 /harness:review', every: '每天 10:00 之後最多一個專案', on: !!(auto && cfg.harness) && harnessIn.length > 0, last: dayAt(st.harnessDay), where: 'settings', missing: harnessIn.length ? '' : !isOn('harness') ? '這台電腦沒有裝 harness' : 'harness 沒有裝在任何專案（只裝在使用者層的不會健檢）' },
            { key: 'watchdog', name: '停住的對話', what: '對話卡住、撞到用量上限或伺服器錯誤時通知你，必要時叫它繼續', every: '每 30 秒', on: !!dog, last: null, where: 'settings' },
            { key: 'machine', name: '電腦負載', what: '看整台電腦的記憶體和 CPU，連續超過門檻就通知', every: '每 ' + MachineLib.EVERY / 1000 + ' 秒', on: !deps.noSchedules && pref('machineAlert'), last: null, where: 'settings' },
            { key: 'budget', name: '額度預算', what: budgetSet.monthly ? '這個月用量到預算 ' + usd(budgetSet.monthly) + ' 的 ' + budgetSet.warnPct + '% 和 100% 時通知' : '這個月用量接近或超過你設的預算時通知', every: '每 10 分鐘', on: !deps.noSchedules && budgetSet.monthly > 0, last: null, where: 'settings', missing: budgetSet.monthly ? '' : '還沒設預算' },
            { key: 'goal2tell', name: 'goal2 做完回報', what: '交給 goal2 的事做完、起它的那個對話已經沒在等時，把結果送回那個對話（需要 goal2 0.8.0 以上）', every: '每 60 秒', on: !deps.noSchedules && goal2Here, last: goalToldAt, where: '', missing: goal2Here ? '' : '這台電腦沒有裝 goal2' },
            { key: 'monthly', name: '月用量存檔', what: '把上個月的用量算好存起來，用量頁不用每次重算', every: '每 6 小時看一次', on: !!keeper, last: null, where: '' },
            { key: 'workdays', name: '假日行事曆', what: '有「工作天」排程時，抓今年與明年的國定假日', every: '每天一次', on: outOn('outboundHolidays') && schedules.list().some((s) => s.enabled && s.kind === 'custom' && s.rule && (s.rule.workday || /LW|FW/.test(s.rule.cron))), last: null, where: '' },
            { key: 'keepalive', name: '看板守護', what: '看板沒在跑時自動把它開回來（Windows 工作排程 SessionBoardKeepAlive）', every: '每 ' + Keepalive.EVERY_MIN + ' 分鐘', on: !!keepOn(), last: null, where: 'settings' },
          ];
          return send(res, 200, { jobs });
        }
        if (p === '/api/auto') {
          // a check made by another board than this one (it was restarted, by /session-board or the button): stale - not shown
          let check = auto ? auto.checked() : null;
          if (check && check.board && check.board.running && check.board.running !== VERSION) check = null;   // (asked again on the next round: lib/auto.js)
          // 對外連線's 版本與更新 switched off since it was asked: nothing said to be new - one asked earlier today stood till tomorrow
          // (still new: a board installed here newer than this one - a restart, nothing asked outside - review 2026-12-02)
          if (check && !outOn('outboundUpdates')) check = Object.assign({}, check, { need: !!(check.board && check.board.from === 'installed' && newer(check.board.newest, check.board.running)), behind: [], outbound: false });
          // without plugin-manager (never installed, or taken away since the check): no plugin is updated from here - only a
          // newer board installed is news, and pressing it restarts the board (2026-12-03: on a colleague's computer it said
          // 「有新版本，點我更新」 and, pressed, 「這台電腦沒有裝 plugin-manager」)
          const pm = isOn('versions');
          // (the board installed here, from the check - one asked of GitHub carries it as installed; an older check without
          // it counts only when it was the installed one - review 2026-12-03)
          if (check && !pm) { const b = check.board || {}, here = b.installed || (b.from === 'installed' ? b.newest : ''); check = Object.assign({}, check, { need: !!(here && newer(here, b.running)), behind: [], board: Object.assign({}, b, { newest: here || b.running, from: 'installed' }) }); }
          // held: a newer board that a restart would not start, worked out now - it stays told after an update, when the
          // check is forgotten until the next round, and goes once the folder has caught up
          const held = boardHeld(restartPlan());
          return send(res, 200, Object.assign({ on: !!auto, settings: auto ? auto.settings() : {}, log: auto ? auto.log() : [], check, pm }, held ? { held } : {}));
        }
        // goal2's runs (lib/goal2.js): the list, and one in detail. The run is named by its id; its folder is only ever
        // the one goal2 itself listed.
        // The harness plugin's state in the folders the office shows (lib/harness.js): only folders the board itself knows
        // - those of open sessions and of the conversations of the last 30 days - and only files under their .claude/harness.
        if (p === '/api/rooms') {
          const want = String(q.get('cwd') || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 60);
          const facts = {};
          for (const w of want) if (isDir(w)) facts[w] = await roomFacts(w);
          return send(res, 200, { facts });
        }
        if (p === '/api/harness' && !isOn('harness')) return send(res, 200, { states: {} });
        if (p === '/api/harness') {
          const known = new Set(sessions().map((s) => String(s.cwd || '').toLowerCase()));
          try { for (const x of Past.list({ projectsDir: S.DEFAULTS.projectsDir, limit: 600 }).items || []) known.add(String(x.cwd || '').toLowerCase()); } catch (e) {}
          // and any folder Claude Code has kept conversations for, however old (a room shown after 「更早的」 is one):
          // known by its folder's name under the projects folder, read without opening a transcript
          const kept = new Set(); try { for (const n of fs.readdirSync(S.DEFAULTS.projectsDir)) kept.add(n.toLowerCase()); } catch (e) {}
          const want = String(q.get('cwd') || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 60);
          const states = {};
          for (const w of want) states[w] = (known.has(w.toLowerCase()) || kept.has(Past.dirKey(w))) && isDir(w) && hasHere('harness', w) ? Harness.stateOf(w) : { installed: false };
          return send(res, 200, { states });
        }
        if (p === '/api/plugins') return send(res, 200, await pluginsView(false));
        if (p === '/api/setup') {
          // what you have done of the first steps that only the board knows: things handed to goal2
          let goals = 0; try { goals = isOn('goal2') ? ((await goal2.list()).runs || []).length : 0; } catch (e) {}
          return send(res, 200, Object.assign(Setup.check(await setupFacts()), { platform: process.platform, version: VERSION, used: { goals } }));
        }
        if (p === '/api/recommends') return send(res, 200, PluginFit.recommends());
        // 找外掛 (lib/skillwish.js): on or off, skill-fetch there or not, which keys are set (never a key itself)
        if (p === '/api/skillwish') return send(res, 200, Object.assign(Wish.status(String(q.get('cwd') || '')), { outbound: outOn('outboundPlugins') }));
        // CLAUDE.md 面板 (lib/claudemd.js): the files Claude Code loads for a folder (none given: for every folder), checked
        if (p === '/api/claudemd') { const w = String(q.get('cwd') || ''); if (w && !knownFolder(w)) return send(res, 400, { ok: false, error: '這不是看板知道的專案資料夾' }); return send(res, 200, await cmdView(w)); }
        if (p === '/api/pluginfit') { const w = String(q.get('cwd') || ''), had = fits.get(fitKey(w)) || {}; let rd = had.result; if (rd && w) { try { rd = (deps.pluginfitAnnotate || PluginFit.annotate)(rd, w); } catch (e) { rd = had.result; } } return send(res, 200, Object.assign({ state: 'none' }, had, rd ? { result: rd } : {}, { outPlugins: outOn('outboundPlugins'), installing: fitBusy.has(fitKey(w)), asking: fitAsking.has(fitKey(w)), wishing: fitWishing.has(fitKey(w)), wish: Object.assign(Wish.status(w), { outbound: outOn('outboundPlugins') }), canRun: !!Plugins.rootOf('plugin-manager', instNow()) })); }
        if ((p === '/api/goals' || p === '/api/goals/status') && !isOn('goal2')) return send(res, p === '/api/goals' ? 200 : 404, p === '/api/goals' ? { installed: false, runs: [] } : { ok: false, error: '這台電腦沒有裝 goal2' });
        if (p === '/api/goals') { const l = await goal2.list(); return send(res, 200, { installed: l.installed, version: l.version || '', error: l.error || '', runs: l.runs || [] }); }
        if (p === '/api/model/default') { const r = ModelDefault.get({ seen: String(q.get('seen') || ''), cwd: String(q.get('cwd') || '') || undefined }); return send(res, r.ok ? 200 : 409, r); }
        if (p === '/api/goals/status') { const r = await goal2.status(String(q.get('id') || '')); return send(res, r.ok ? 200 : 404, r); }
        // collaborations: the list, and one in full (members now, the ledger, what is open in it, the messages between them)
        if (p === '/api/collabs') { const list = sessions(); return send(res, 200, { collabs: collabList().map((c) => collabView(c, list)).reverse(), bypassDefault: pref('collabBypass') }); }
        if (p === '/api/collab') { const d = collabDetail(Number(q.get('id'))); return d ? send(res, 200, d) : send(res, 404, { ok: false, error: '找不到這個合作' }); }
        // 每天上班統整: whether LINE is connected, the schedule of it (its switch is on the inbox page)
        if (p === '/api/digest') { const d = ownDigest(); return send(res, 200, { line: lineUp(), on: !!(d && d.enabled), schedule: d }); }
        if (p === '/api/schedules') return send(res, 200, { schedules: schedules.list(), runs: !!runner, notices: schedules.notices(), log: schedules.runs(20) });
        if (p === '/api/keep') {
          if (!keeper) return send(res, 200, { restorable: [], closed: [], autoContinue: true });
          // interrupted: it was in the middle of a turn when it stopped (lib/past.js).
          const mark = (x) => { let cut = false; try { const f = S.findTranscript(x.sessionId, x.cwd, S.DEFAULTS.projectsDir); cut = !!f && Past.interrupted(f); } catch (e) {} return Object.assign({}, x, { interrupted: cut }); };
          return send(res, 200, { restorable: keeper.restorable().map(mark), closed: keeper.recentlyClosed().map(mark), autoContinue: config.load().autoContinue });
        }
        if (p === '/api/commands') {
          const c = channels.get(String(q.get('sid') || ''));
          if (!c) return send(res, 404, { commands: [], error: '這不是看板裡的對話' });
          // Claude slash commands do not exist there; the board's own /btw does (2026-12-22, answered by that provider)
          // (...where the board can run that provider once - no command is offered that would be refused)
          if (isTurnProvider(c.provider) && !ONE_RUN_PROVIDERS.includes(c.provider)) return send(res, 200, { commands: [], usage: {} });
          if (isTurnProvider(c.provider)) return send(res, 200, { commands: [{ name: 'btw', description: '順便問一句：用這個對話的內容回答，但不記進對話（由看板提供，' + PROVIDER_WORD[c.provider] + ' 回答）', argumentHint: '<要問的話>' }], usage: {} });
          const list = await channels.commandsFor(c.cwd);
          // the board running (not a test), not counted yet (just started): counted now and waited for, up to 5 s (measured
          // 2026-11-19: 2.1 s for 300 records) - answered with no counts, the list came in name order and stayed so
          if (cmdUse.started() && !cmdUse.countedAt()) await Promise.race([cmdUse.refresh(), new Promise((r) => { const t = setTimeout(r, 5000); if (t.unref) t.unref(); })]);
          // the board's own: Claude Code has no /btw when it runs without a terminal (lib/aside.js)
          return send(res, 200, Object.assign({}, list, { commands: [{ name: 'btw', description: '順便問一句：用這個對話的內容回答，但不記進對話（由看板提供）', argumentHint: '<要問的話>' }].concat((list.commands || []).filter((x) => x.name !== 'btw')), usage: cmdUse.usage(), counted: !cmdUse.started() || !!cmdUse.countedAt() }));
        }
        if (p === '/api/warroom') {
          const now = Date.now();
          if (now - war.at > 2500) {
            // only: 'usage' - what the page draws (lib/warroom.js build). Kept from when it was done: kept from when it
            // began, a build longer than the 2.5 seconds was never found again and every request built its own.
            const data = W.build(sessions(), { only: 'usage', windows: channels.modelWindows, limit: limitFor }, now);
            data.quota = quota();
            war = { at: Date.now(), data };
          }
          return send(res, 200, war.data);
        }
        // A file mentioned in a conversation, for the preview panel. Only kinds a
        // browser displays inertly are sent, each with its exact type and nosniff:
        // an .html file goes out as text/plain, never as a page, because a page
        // served from this address could read the token.
        // A file as it is, to be saved by the browser: what "open with the default program" becomes on another computer.
        // Any kind (a .docx, a .zip ...), up to 500 MB; never a network path (lib/files.js realFile). It is only ever sent as
        // something to save, not shown, so the browser does not run what is in it.
        if (p === '/api/file/download') {
          const { abs, status, error } = F.toSend(q.get('path')); if (!abs) return send(res, status, { error });
          const size = fs.statSync(abs).size;
          if (size > 500 * 1024 * 1024) return send(res, 413, { error: '檔案超過 500 MB，請用別的方式拿' });
          const name = path.basename(abs);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Content-Disposition': "attachment; filename=\"" + name.replace(/[^\x20-\x7e]|["\\]/g, '_') + "\"; filename*=UTF-8''" + encodeURIComponent(name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return sendFile(fs.createReadStream(abs), res);
        }
        if (p === '/api/file') {
          const { abs, status, error } = F.toSend(q.get('path')); if (!abs) return send(res, status, { error });
          const kind = F.kindOf(abs);
          if (kind !== 'image' && kind !== 'pdf' && kind !== 'text') return send(res, 415, { error: '這種檔案不能預覽' });
          const size = fs.statSync(abs).size;
          const end = kind === 'text' ? Math.min(size, F.TEXT_LIMIT) : size;
          res.writeHead(200, { 'Content-Type': F.mimeOf(abs), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Truncated': end < size ? '1' : '0' });
          if (end === 0) return res.end();
          return sendFile(fs.createReadStream(abs, { start: 0, end: end - 1 }), res);
        }
        if (p === '/api/file/pdf') {
          const { abs, status, error } = F.toSend(q.get('path')); if (status === 403) return send(res, status, { error });
          if (!abs || F.kindOf(abs) !== 'office') return send(res, 404, { error: '找不到這個 Office 檔案' });
          // is it there already? (what the page says while it waits: reading it, or converting it)
          if (q.get('ready') === '1') return send(res, 200, { cached: !!F.cachedPdf(abs) });
          const r = await F.officePdf(abs, convertOffice);
          if (!r.ok) return send(res, 500, { error: r.error });
          // kept by the browser, asked about each time: opened again it is not sent again (over Tailscale that took seconds)
          const tag = '"' + path.basename(r.file, '.pdf') + '"';
          if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'private, no-cache' }); return res.end(); }
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-cache', ETag: tag, 'X-Content-Type-Options': 'nosniff' });
          return sendFile(fs.createReadStream(r.file), res);
        }
        // Figures for one conversation, shown above it: cost, tokens, compactions, context in use, ...
        // 「壓縮 N 次」: each compaction's summary (everyone has it) and, where harness writes them, its handoff letter
        if (p === '/api/compactions') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { ok: false, error: 'session not found' });
          const r = await Compactions.list(S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir), s.sessionId);
          return send(res, r.ok ? 200 : 404, r);
        }
        if (p === '/api/stats') {
          const s = look(String(q.get('sid') || ''));
          if (!s) return send(res, 404, { error: 'session not found' });
          const file = S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir);
          const st = sessionStats(s.sessionId, S.DEFAULTS.stateDir, statsExtra(s.cwd));
          // a terminal session: what each running subagent is doing, from its transcript (lib/agents.js)
          if (s.owner === 'terminal' && file && st.agents) { try { st.agents.detail = Agents.running(file); } catch (e) {} }
          return send(res, 200, Object.assign(st, { quota: quota() }));
        }
        if (p === '/api/quota') {
          // the relay reminder also lives in the bell (kind limit), so a missed toast can be picked
          // up there: opened once per relay, closed when it is another one (relayNoticeCheck above,
          // the one path both triggers use, 2026-12-11)
          relayNoticeCheck();
          return send(res, 200, Object.assign(quota(), { wait: waitFor(quotaFileFor(accounts.envFor().configDir)) }, accountsView()));
        }
        // Tokens and API-equivalent cost for a calendar month, all sessions on this machine.
        // a day's summary: which days of a month have one (?month=), or one of them (?date=)
        if (p === '/api/loaddraw') return send(res, 200, loadDraw.state());
        if (p === '/api/daily') {
          const date = String(q.get('date') || ''), ym = String(q.get('month') || date.slice(0, 7)), days = daily.month(ym), ready = !!daily.o.root();
          if (!date) return send(res, 200, { ready, days });
          return send(res, 200, Object.assign({ ready, date }, daily.read(date) || {}, days[date] || { state: 'none' }));
        }
        if (p === '/api/usage') {
          const ym = String(q.get('month') || ymOf(new Date()));
          // (deps.usageTool: a test's stand-in for cc-statusline's collectors, by provider - undefined: the real one is looked for)
          const toolOf = (name) => (typeof deps.usageTool === 'function' ? { tool: deps.usageTool(name) } : undefined);
          const force = q.get('force') === '1', [r, codexAll, copilotAll, geminiAll, antigravityAll] = await Promise.all([monthly.get(ym, force), ProviderUsage.codexMonth(ym, force, toolOf('codex')), ProviderUsage.copilotMonth(ym, force, toolOf('copilot')), ProviderUsage.geminiMonth(ym, force, toolOf('gemini')), ProviderUsage.antigravityMonth(ym, force, toolOf('antigravity'))]);
          // The per-provider rows ride along with the month they describe (2026-12-11): Claude's
          // row is this month's total above, Codex's, Copilot's, Gemini's and (2026-12-28) Antigravity's every run on this
          // computer (cc-statusline's files; the board's own conversations only where it is too old for them - for
          // Antigravity's, a cc-statusline from before scripts/antigravity-usage.js) - added beside the cached month, never into it.
          if (r.ok) return send(res, 200, Object.assign({}, r, { check: ProviderUsage.claudeCheck(ym), providers: ProviderUsage.aggregate(channels.list(), ym, r.total, codexAll, copilotAll, geminiAll, antigravityAll) }));
          return send(res, 400, r);
        }
        if (p === '/api/stream') {
          const sid = String(q.get('sid') || '');
          if (!channels.has(sid)) return send(res, 404, { error: 'not a board conversation' });
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          channels.subscribe(sid, res);
          const beat = setInterval(() => { try { res.write(': keep-alive\n\n'); } catch (e) {} }, 25000);
          res.on('close', () => clearInterval(beat));
          return;
        }
        return send(res, 404, { error: 'not found' });
      }

      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      if (!/^application\/json/.test(String(req.headers['content-type'] || ''))) return send(res, 415, { error: 'json only' });
      let body = await readBody(req, p === '/api/send' || p === '/api/upload' ? 48 * 1024 * 1024 : p === '/api/transcribe' ? 36 * 1024 * 1024 : p === '/api/secretary/hear' ? 8 * 1024 * 1024 : p === '/api/claudemd/save' ? 26 * 1024 * 1024 : undefined);   // a message may carry pictures; an upload, a file; a save (直接編輯), a whole file up to 4 MB as JSON - escaped, up to 6 bytes a character
      const sid = typeof body.sessionId === 'string' ? body.sessionId : '';

      // What happens on this computer's screen is not done for a request from another computer: nobody is there to see it.
      // what happens on this computer's screen - a window brought forward, opened or closed, a file opened, a folder picker -
      // is refused from another computer (to a terminal, an old conversation or a kept one opened in a terminal, a session ended,
      // a terminal session taken over by the board - its window is closed)
      const onThisScreen = ['/api/focus', '/api/pick-folder', '/api/file/open', '/api/file/reveal', '/api/to-terminal', '/api/end', '/api/takeover'].includes(p)
        || ((p === '/api/past/open' || p === '/api/keep/restore') && body.to !== 'board');
      if (onThisScreen && !isLocal(req)) return send(res, 403, { ok: false, error: '這個動作會發生在看板那台電腦的螢幕上，從別台電腦不能用' });
      // the 額度 card's ↻: cc-statusline asks Claude Code now (lib/quota.js); the figures as they are afterwards come back with it
      if (p === '/api/quota/refresh') {
        const cur = accounts.currentItem();
        // (a provider nothing gathers figures for is not asked about - lib/quota.js NOT_GATHERED: none in this version)
        const r = cur && cur.provider !== 'claude'
          ? (NOT_GATHERED[cur.provider] ? { ok: false, asked: false, error: NOT_GATHERED[cur.provider] } : await (deps.refreshProviderQuota || refreshProviderQuota)(cur.provider))
          : await (deps.refreshQuota || refreshQuota)({ configDir: accounts.envFor().configDir });
        accounts.clearRecoveredSnoozes();   // figures just gathered: a recovered episode ends on this write path, not on a GET
        return send(res, 200, Object.assign({}, r, { quota: Object.assign(quota(), { wait: waitFor(quotaFileFor(accounts.envFor().configDir)) }, accountsView()) }));
      }
      // A board conversation asleep, woken because a message is coming to it by its name (scripts/peer-wake-hook.js; asked
      // 2026-12-11: 15 分鐘沒用照樣關，但拿名字隨時傳得到). Only the board's own, by the fixed name it gave them (codeOf),
      // found here in what was typed (text: the prompt, or SendMessage's to) - not worked out by the hook (review
      // 2026-12-11). A name counts where it stands on its own: not with a letter, digit, "_", "." or "-" just before it
      // ("跟fulin-…說", "Session：…" are fine), nor an ASCII letter or digit, "_", ".", "+" or "-" just after it (a longer
      // name, or more of an id). -> found: [{ name, sessionId, state: up (running) | waking | ending (its last process is
      // still going: ask again) | none (not to be started here; why: in words, when it cannot be reached at all - none when it
      // runs in a terminal now, reached there), asked: what was asked for, when that is not its name }]
      // Three more ways it is asked for (2026-12-30: 為什麼都會發生這種 session 說找不到 session 的情況):
      //   its folder and the first 8 of its id, when its name has another's 8 in it (one that went on under another id kept
      //     its name: Codes.carry) - what Claude makes up from the id it sees
      //   id    the id alone, or its first 8 (SendMessage's to)
      //   addr  the address (uds:…) of a process that is gone, with from, whose transcript says who that was
      // With whole (SendMessage's to), and by an address, what is looked up is one name, not words with names in them: only
      // the one called exactly that - a name can have another's in it, and the message would go to that one (review 2026-12-31)
      if (p === '/api/peer-wake') {
        const from = typeof body.from === 'string' ? body.from : '', addr = typeof body.addr === 'string' ? body.addr.slice(0, 300) : '';
        const id = typeof body.id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f-]{27})?$/i.test(body.id) ? body.id.toLowerCase() : '';
        let text = typeof body.text === 'string' ? body.text.slice(0, 20000) : '';
        if (addr) { const file = from ? S.findTranscript(from, cwdOf(from), S.DEFAULTS.projectsDir) : ''; text = (file && addrName(file, addr)) || regName(addr) || ''; }
        else if (!text.trim() && !id) return send(res, 400, { ok: false, error: '要給 text' });
        const alone = (n) => { if (addr || body.whole === true) return text.trim() === n; for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) if (!/[\w.-]/.test(text[i - 1] || ' ') && !/^(?:[0-9A-Za-z_+-]|\.[0-9A-Za-z_])/.test(text.slice(i + n.length, i + n.length + 2))) return true; return false; };   // (a "." after it ends a sentence; not one before an extension)
        const all = channels.list().filter((c) => !c.boardInternal).map((c) => ({ c, name: codeOf(c.sessionId), byId: Codes.fixed(c.sessionId, c.cwd) })).filter((x) => x.name), names = new Set(all.map((x) => x.name));
        // (by an id only when one conversation has it: with two of the same first 8, a message could go to the wrong one)
        const oneOf = (f) => { const l = all.filter(f); return l.length === 1 ? l[0] : null; };
        const byIdHit = id ? oneOf((x) => x.c.sessionId.toLowerCase().startsWith(id)) : null, hits = [];
        for (const x of all) {
          if (text && alone(x.name)) hits.push(x);
          else if (text && x.byId && !names.has(x.byId) && alone(x.byId) && oneOf((y) => y.byId === x.byId)) hits.push(Object.assign(x, { asked: x.byId }));
          else if (x === byIdHit) hits.push(Object.assign(x, { asked: id }));
        }
        const ids = hits.map((x) => x.c.sessionId), live = await openNow(ids), hears = await openNow(ids, false);
        const found = hits.slice(0, 5).map((hit) => {
          const c = hit.c, at = Object.assign({ name: hit.name, sessionId: c.sessionId }, addr ? { asked: addr } : hit.asked ? { asked: hit.asked } : {});
          if (isTurnProvider(c.provider)) return Object.assign(at, { state: 'none', why: '它是 ' + (PROVIDER_WORD[c.provider] || c.provider) + ' 對話，SendMessage 只到得了 Claude 對話' });   // (at work or not)
          if (c.proc) return Object.assign(at, { state: 'up' });
          if (live.has(c.sessionId)) return Object.assign(at, { state: hears.has(c.sessionId) ? 'none' : 'up' });   // runs in a terminal now: reached there (up: once it listens - the hook waits)
          const why = !fs.existsSync(c.cwd) ? '它的資料夾不在了（' + c.cwd + '）' : channels.isEmpty(c) ? '它還沒有任何內容' : '';
          if (why) return Object.assign(at, { state: 'none', why });
          if (c._recycling && c._recycling.exitCode === null && !c._recycling.signalCode) return Object.assign(at, { state: 'ending' });
          c.wokenAt = 0; c.wakeFails = 0;   // asked for now: not the wait between wakes of one that keeps ending (chat.js wake)
          return Object.assign(at, channels.wake(c.sessionId) ? { state: 'waking' } : { state: 'none', why: '它的程序啟動不了' });
        });
        if (found.some((x) => x.state === 'waking')) fresh();
        return send(res, 200, { ok: true, found });
      }
      // The board's Claude conversations that are asleep, for one that has just looked at ListAgents: that lists running
      // sessions only, and one not on it was taken for one that cannot be reached (2026-12-30: 4 times in 3 weeks, no
      // message even tried). The same folder's first, then the latest used. Not those on no list of yours: the secretary's,
      // and those of a folder left out in the settings. -> { asleep: [{name, title, cwd, at}], more }
      if (p === '/api/peer-asleep') {
        const from = typeof body.from === 'string' ? body.from : '', near = folderKey(typeof body.cwd === 'string' ? body.cwd : '');
        const titles = new Map(sessions().map((s) => [s.sessionId, S.ownTitle(s)])), sec = bySecretary();
        const shut = channels.list().filter((c) => c.sessionId !== from && !c.boardInternal && !sec.has(c.sessionId) && !inHiddenFolder(c.cwd) && !isTurnProvider(c.provider) && !c.proc && !channels.isEmpty(c) && fs.existsSync(c.cwd)), live = await openNow(shut.map((c) => c.sessionId));
        const all = shut.filter((c) => !live.has(c.sessionId))
          .map((c) => ({ name: codeOf(c.sessionId), title: String(titles.get(c.sessionId) || c.title || '').replace(/\s+/g, ' ').slice(0, 60), cwd: c.cwd, at: Math.max(c.lastResultAt || 0, c.createdAt || 0) })).filter((x) => x.name)
          .sort((x, y) => (folderKey(y.cwd) === near) - (folderKey(x.cwd) === near) || y.at - x.at);
        return send(res, 200, { ok: true, asleep: all.slice(0, 20), more: Math.max(0, all.length - 20) });
      }
      if (p === '/api/focus') {
        const s = find(sid);
        if (!s) return send(res, 404, { state: 'gone', error: 'session not running' });
        return send(res, 200, await focusWindow(s.titleCandidates, 'focus', s.pid));
      }
      // A file of any kind for a message (the composer's + → 上傳檔案, or one dropped in that is not a picture): kept on
      // this computer, and its path goes into the message for Claude to read - from the phone too, where the file is not
      // on this computer otherwise. Kept under the board's own folder, not the project's (nothing of it gets committed).
      // A file over the 30 MB an upload takes, picked on this computer: looked for by its name, size and time in the folders
      // files are kept in (lib/locate.js), and its path handed back - it goes into the message the way an upload's does.
      // Only for this computer's own page: from a phone the file is on the phone.
      if (p === '/api/locate') {
        if (!isLocal(req)) return send(res, 403, { ok: false, error: '檔案在別台裝置上，看板這台電腦找不到它' });
        const r = await Locate.find({ name: body.name, size: body.size, mtime: body.mtime }, await (deps.locateRoots || locateRoots)());
        return send(res, 200, { ok: !!r.path, path: r.path || null, why: r.why || null });
      }
      if (p === '/api/upload') {
        // cut to length first, then the dots and spaces Windows drops from the end (cut after, one could be left there and
        // the path handed back would not be the file's)
        let name = String(body.name || '').split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).replace(/[. ]+$/, '') || 'file';
        // Windows device names - with any extension, spaces before it, the superscript digits, COM0/LPT0. Node writes them
        // all as files (it opens by the \\?\ form; tried 2026-11-19 on Windows 11 26200: CON, NUL, COM1, COM0.txt…), but
        // programs opening by the plain form cannot: PowerShell could not even remove them. The file is for Claude and
        // you to open with those, so such a name gets a "_" in front - nothing of the file is lost by it.
        if (/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)/i.test(name)) name = '_' + name;
        const data = typeof body.data === 'string' ? Buffer.from(body.data, 'base64') : null;
        if (!data || !data.length) return send(res, 400, { ok: false, error: '檔案是空的' });
        if (data.length > 30 * 1024 * 1024) return send(res, 400, { ok: false, error: '檔案太大（上限 30 MB）' });
        const up = path.join(DATA_DIR, 'uploads'), d = new Date(), day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        // the days over a month old go: a file is for the message it was sent with, not kept for ever
        try { for (const n of fs.readdirSync(up)) if (/^\d{4}-\d{2}-\d{2}$/.test(n) && Date.now() - new Date(n + 'T00:00:00').getTime() > 30 * 86400000) fs.rmSync(path.join(up, n), { recursive: true, force: true }); } catch (e) {}
        // the same file sent again (the same bytes, whatever its name) is the one already kept: its path is handed back and
        // no second copy is made (asked 2026-11-19: "uploading the same file again reuses it, not one more file")
        const hash = (b) => crypto.createHash('sha256').update(b).digest('hex'), mine = hash(data);
        try {
          for (const d of fs.readdirSync(up).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse()) {
            for (const n of fs.readdirSync(path.join(up, d))) {
              const f = path.join(up, d, n);
              let st; try { st = fs.statSync(f); } catch (e) { continue; }
              if (!(st.isFile() && st.size === data.length && hash(fs.readFileSync(f)) === mine)) continue;
              // Kept over 20 days: it would be cleared soon after (a day folder goes at 30), and this message's path with it.
              // Not copied - given a second NAME in today's folder (a hard link: the same bytes on disk, stored once), so
              // the earlier message's path still works until its own day goes, and this one has a month from today.
              if (d !== day && Date.now() - new Date(d + 'T00:00:00').getTime() > 20 * 86400000) {
                const today = path.join(up, day); fs.mkdirSync(today, { recursive: true });
                // (linking fails if the name is taken - nothing is overwritten - and the next number is tried)
                for (let i = 1; i < 1000; i++) {
                  const to = path.join(today, i === 1 ? n : n.replace(/(\.[^.]*)?$/, '-' + i + '$1'));
                  try { fs.linkSync(f, to); } catch (e) { if (e.code === 'EEXIST') continue; break; }
                  return send(res, 200, { ok: true, path: to, size: data.length, reused: true });
                }
                break;   // cannot be linked: this day's folder is left, the older ones still looked at, and if none will do it is written anew below
              }
              return send(res, 200, { ok: true, path: f, size: data.length, reused: true });
            }
          }
        } catch (e) {}
        const dir = path.join(up, day);
        fs.mkdirSync(dir, { recursive: true });
        const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
        // never over another upload, two at once with the same name included: 'wx' fails when the file is there
        let file = null;
        for (let i = 1; i < 1000 && !file; i++) {
          const f = path.join(dir, i === 1 ? name : stem + ' (' + i + ')' + ext);
          // opened first ('wx': made here, or not at all), then written: only a file this upload made itself is removed when
          // the writing fails (a full disk) - never one that something else made by that name in the same moment
          let fd;
          try { fd = fs.openSync(f, 'wx'); } catch (e) { if (e.code === 'EEXIST') continue; return send(res, 500, { ok: false, error: '存不下來：' + e.message }); }
          // written to the end: one writeSync may write less than it was given (it says how much)
          try { for (let off = 0; off < data.length;) off += fs.writeSync(fd, data, off, data.length - off); fs.closeSync(fd); file = f; } catch (e) {
            try { fs.closeSync(fd); } catch (x) {}
            try { fs.unlinkSync(f); } catch (x) {}
            return send(res, 500, { ok: false, error: '存不下來：' + e.message });
          }
        }
        if (!file) return send(res, 500, { ok: false, error: '同名的檔太多' });
        return send(res, 200, { ok: true, path: file, size: data.length });
      }
      if (p === '/api/send') {
        const text = typeof body.text === 'string' ? body.text : '';
        // Pictures: a few, of the kinds Claude takes, each within its size limit. Refused with a reason, not dropped silently.
        const images = [];
        if (Array.isArray(body.images)) {
          if (body.images.length > 8) return send(res, 400, { ok: false, error: '一則訊息最多 8 張圖' });
          for (const x of body.images) {
            if (!x || !/^image\/(png|jpeg|gif|webp)$/.test(String(x.mime)) || typeof x.data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(x.data.slice(0, 200))) return send(res, 400, { ok: false, error: '有一張圖的格式不支援（只收 PNG、JPEG、GIF、WebP）' });
            if (x.data.length > 6.9 * 1024 * 1024) return send(res, 400, { ok: false, error: '有一張圖超過 5 MB' });
            const tag = Number(x.tag);
            images.push(Number.isInteger(tag) && tag >= 1 && tag <= 99 ? { mime: String(x.mime), data: x.data, tag } : { mime: String(x.mime), data: x.data });
          }
        }
        if (!text.trim() && !images.length) return send(res, 400, { ok: false, error: 'empty message' });
        if (body.by !== 'line') setSecretary(sid, false);   // you wrote in it: yours
        { const c = channels.get(sid); if (c) c.fromHereNext = isLocal(req) && body.by !== 'line'; }   // (where its Artifacts are opened)
        if (text.trim() === '/harness:review') accounts.syncForHealthCheck();   // a health check by hand syncs every account first, as the automatic one does (2026-12-15)
        const r = channels.send(sid, text, images, typeof body.echo === 'string' ? body.echo : '', undefined, { yours: true, keepBox: body.keepBox === true });
        // (keepBox: not from the box - its draft stays; lib/chat.js send)
        if (r.ok) channels.seen(sid);   // you wrote in it, so you have read it - unlike what the board sends by itself (額度回來了, a schedule: 2026-11-25)
        fresh();
        return send(res, r.ok ? 200 : 409, r);
      }
      if (p === '/api/permission') {
        const r = await channels.answer(sid, String(body.requestId || ''), body.allow === true, body.answers, typeof body.scope === 'string' ? body.scope : '');   // ok only once the write flushed (lib/chat.js answer)
        fresh();
        return send(res, r.ok ? 200 : 404, r);
      }
      // A command you typed yourself (a line beginning with "!"), run in the conversation's folder as you; what it printed
      // is sent to the conversation at once, as a message of its own (asked 2026-12-02: "run, then it should go to the
      // conversation, not with my next message") - with anything run before that had not gone yet. Not sent (the
      // conversation could not be started): kept, and it goes with your next message as before (lib/shell.js).
      if (p === '/api/shell') {
        const c = channels.get(sid);
        if (!c) return send(res, 404, { ok: false, error: '這不是看板裡的對話。終端機裡的 session 請直接在它的視窗打指令' });
        const command = typeof body.command === 'string' ? body.command.trim() : '';
        if (!command) return send(res, 400, { ok: false, error: '沒有指令' });
        if (command.length > 8000) return send(res, 400, { ok: false, error: '指令太長（上限 8000 字）' });
        if (!isDir(c.cwd)) return send(res, 400, { ok: false, error: '這個對話的資料夾已經不存在：' + c.cwd });
        if (channels.setDraft) channels.setDraft(sid, '');   // run: what was in the box is done, not a draft to keep
        const r = await runShell(command, c.cwd);
        // (sent as it is, with what was kept from before; kept only when it could not be sent - the page is told once, not
        // "kept", "gone", "said" one after another: that drew two cards, and one 「已經交給 Claude」 that was not - review
        // 2026-12-02. Not { yours }: words typed while it ran stay the draft.)
        const note = { command, stdout: r.stdout, stderr: r.stderr, code: r.code };
        const before = channels.peekShell(sid);
        const s = channels.send(sid, Shell.noteText(before.concat([note])), undefined, '', undefined, { hand: true });
        let id;
        if (s.ok) { id = channels.shellId(sid); channels.sentShell(sid, before.map((x) => x.id).concat([id])); channels.seen(sid); } else id = channels.noteShell(sid, note);
        fresh();
        // took: the ids of those kept from before that went with it - their cards on the page go (the message shows them)
        return send(res, 200, Object.assign({}, r, { ok: true, ran: r.ok, id, cwd: c.cwd, sent: !!s.ok }, s.ok ? { took: before.map((x) => x.id) } : { sendError: String(s.error || '') }));
      }
      // Not for Claude after all (a password was in it): what was kept is thrown away.
      // a message Claude never took in (it was still queued when its turn was stopped): sent again, changed first or not, or thrown away
      if (p === '/api/unsent') { const uc = channels.get(sid); if (uc && body.action === 'resend') uc.fromHereNext = isLocal(req); const r = channels.unsent(sid, String(body.id || ''), String(body.action || ''), typeof body.text === 'string' ? body.text.slice(0, 200000) : undefined); fresh(); return send(res, r.ok ? 200 : 409, r); }
      if (p === '/api/shell/drop') return send(res, 200, { ok: channels.dropShell(sid, body.id === undefined ? null : Number(body.id)) });
      // The 說明 button of a harness suggestion (lib/aside.js explain): Claude says in plain words what it is, in no
      // conversation - nothing saved, so none of your sessions gains a turn and no new one is listed. The suggestion is
      // read from the folder's own list (lib/harness.js), not taken from the page; one at a time per suggestion.
      if (p === '/api/harness/explain') {
        if (!isOn('harness')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 harness' });
        const cwd = typeof body.cwd === 'string' ? body.cwd : '';
        if (!isDir(cwd)) return send(res, 400, { ok: false, error: '這個專案資料夾不存在' });
        const st = Harness.stateOf(cwd);
        const x = st.installed && st.pending.find((y) => y.id === String(body.id || ''));
        if (!x) return send(res, 404, { ok: false, error: '找不到這筆建議（可能已經核可或駁回了）' });
        const key = cwd + '\n' + x.id;
        if (explainBusy.has(key)) return send(res, 409, { ok: false, error: '這筆的說明還在寫，等它回來' });
        explainBusy.add(key);
        let r; try { r = await explainAside(cwd, Aside.explainPrompt(x, Array.isArray(body.before) ? body.before : [])); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; } finally { explainBusy.delete(key); }
        return send(res, r.ok ? 200 : 502, r);
      }
      // the list of others' plugins you recommend: changed through plugin-manager's register-external.js (lib/pluginfit.js)
      // 找外掛 switched on or off (asked the first time the 外掛分析 opens); on puts skill-fetch in your skills if it is not
      if (p === '/api/skillwish') {
        if (body.choice !== 'on' && body.choice !== 'off') return send(res, 400, { ok: false, error: '要啟用還是不要？' });
        const wcwd = typeof body.cwd === 'string' ? body.cwd : '';
        // (on, with skill-fetch to fetch from GitHub: not while 外掛搜尋與推薦 is off - nothing chosen either - review 2026-12-02)
        if (body.choice === 'on' && Wish.status(wcwd).where !== 'global' && !outOn('outboundPlugins')) return send(res, 409, Object.assign({ ok: false, error: OUT_OFF + '（外掛搜尋與推薦）', outbound: false }, Wish.status(wcwd)));
        Wish.setChoice(body.choice === 'on', wcwd);
        let inst = null;
        if (body.choice === 'on' && Wish.status(wcwd).where !== 'global') { try { inst = await Wish.install({ run: deps.pluginsRun }); } catch (e) { inst = { ok: false, note: String((e && e.message) || e).slice(0, 200) }; } }
        return send(res, inst && !inst.ok ? 502 : 200, Object.assign({ ok: !inst || inst.ok, install: inst }, Wish.status(wcwd)));
      }
      // the registries' keys, written where skill-fetch reads them; the answer says which are set, never what they are
      if (p === '/api/skillwish/keys') { const r = Wish.saveKeys(body && body.keys, typeof body.cwd === 'string' ? body.cwd : ''); return send(res, r.ok ? 200 : 400, r); }
      // an entry (or several) filled in from an address only; nothing is written
      if (p === '/api/recommends/draft' && !outOn('outboundPlugins')) return send(res, 409, { ok: false, error: OUT_OFF + '（外掛搜尋與推薦）', outbound: false });
      if (p === '/api/recommends/draft') { const r = await RecFill.draft(String(body.url || '').slice(0, 400), { fetch: deps.recFetch, ask: deps.recAsk || (deps.claudeAsk || LineLib._claudeAsk)({ model: pref('decideModel') }) }); return send(res, r.ok ? 200 : 400, r); }
      if (p === '/api/recommends') { const r = await (deps.saveRecommend || PluginFit.saveRecommend)(body || {}); return send(res, r.ok ? 200 : 400, r); }
      // 外掛整合分析 (lib/pluginfit.js): started here, run in the background (minutes), read with GET /api/pluginfit.
      if (p === '/api/pluginfit/analyze') {
        const cwd = typeof body.cwd === 'string' ? body.cwd : '';
        if (!knownFolder(cwd)) return send(res, 400, { ok: false, error: '這不是看板知道的專案資料夾' });
        const pmRoot = Plugins.rootOf('plugin-manager', instNow());
        if (!pmRoot) return send(res, 409, { ok: false, error: '這台電腦沒有裝 plugin-manager，分析要用它的 setup-plugins' });
        const k = fitKey(cwd), had = fits.get(k);
        if (had && had.state === 'running') return send(res, 409, { ok: false, error: '這個資料夾的分析還在跑' });
        // gen: which analysis this is - an install or a question finishing later is written into the analysis it was
        // made for, and only while that is still the one there (review 2026-11-21: they overwrote each other)
        const gen = Date.now();
        fits.set(k, { state: 'running', at: gen, gen, folder: cwd });
        (deps.pluginfitAnalyze || PluginFit.analyze)(cwd, { pmRoot, explain: explainAside, run: deps.pluginsRun })
          .catch((e) => ({ ok: false, error: String((e && e.message) || e).slice(0, 200) }))
          .then((r) => { fits.set(k, r.ok ? { state: 'done', at: Date.now(), gen, folder: cwd, result: r.result, cost: r.cost } : { state: 'failed', at: Date.now(), gen, folder: cwd, error: r.error }); fitSave(); if (r.ok) flushLate(k); });
        return send(res, 202, { ok: true, state: 'running' });
      }
      // A question about the analysis (lib/pluginfit.js ask): answered in no conversation, kept with the analysis; it may
      // change the list of what to install. One at a time per folder.
      if (p === '/api/pluginfit/ask') {
        const cwd = typeof body.cwd === 'string' ? body.cwd : '';
        if (!knownFolder(cwd)) return send(res, 400, { ok: false, error: '這不是看板知道的專案資料夾' });
        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (!question) return send(res, 400, { ok: false, error: '要問什麼？' });
        if (question.length > PluginFit.QUESTION_MAX) return send(res, 400, { ok: false, error: '問題太長（上限 ' + PluginFit.QUESTION_MAX + ' 字）' });
        const k = fitKey(cwd), had = fits.get(k);
        if (!had || had.state !== 'done') return send(res, 409, { ok: false, error: '先做一次分析' });
        if (fitAsking.has(k)) return send(res, 409, { ok: false, error: '上一個追問還在回答，等它回來' });
        fitAsking.add(k);
        const ws = Wish.status(cwd);
        let r; try { r = await (deps.pluginfitAsk || PluginFit.ask)(cwd, had, question, { pmRoot: Plugins.rootOf('plugin-manager', instNow()), explain: explainAside, run: deps.pluginsRun, wish: { on: ws.choice === 'on', installed: ws.installed }, wishMax: SkillWish.WISH_MAX }); }
        catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; } finally { fitAsking.delete(k); }
        if (!r.ok) return send(res, 502, r);
        // written into the analysis as it is now (an install may have finished meanwhile), unless it is another analysis
        const now = fits.get(k);
        if (!now || now.gen !== had.gen || now.state !== 'done') return send(res, 409, { ok: false, error: '回答回來時已經重新分析了，這個回答沒有存' });
        const taken = !!r.wish && startWish(k, cwd, r.wish, had.gen);
        const entry = Object.assign({ q: question, a: r.answer + (r.wish && !taken ? (outOn('outboundPlugins') ? '\n\n（這個願望沒有去找：已經有三個在排隊；等前面的找完再許一次）' : '\n\n（這個願望沒有去找：' + outWho('outboundPlugins') + '關著）') : ''), at: Date.now(), changed: !!r.result }, r.recommend ? { recommend: r.recommend } : {}, taken ? { wish: r.wish } : {});
        let result = r.result;
        if (result) {
          const before = new Set((had.result.plugins || []).map((x) => x.ref));
          const added = (now.result.plugins || []).filter((x) => !before.has(x.ref) && !result.plugins.some((y) => y.ref === x.ref));
          if (added.length) result = Object.assign({}, result, { plugins: result.plugins.concat(added) });
        }
        fits.set(k, Object.assign({}, now, result ? { result } : {}, { thread: (now.thread || []).concat([entry]).slice(-30) })); fitSave();
        // a wish: looked for outside in the background (minutes); what is found joins the ones to install
        const looking = taken;
        return send(res, 200, { ok: true, answer: r.answer, changed: !!r.result, wishing: looking });
      }
      // The ones chosen from the analysis, installed for that folder - only refs the analysis gave, nothing from the page
      if (p === '/api/pluginfit/apply') {
        const cwd = typeof body.cwd === 'string' ? body.cwd : '';
        if (!knownFolder(cwd)) return send(res, 400, { ok: false, error: '這不是看板知道的專案資料夾' });
        const k = fitKey(cwd), had = fits.get(k);
        if (!had || had.state !== 'done') return send(res, 409, { ok: false, error: '先做一次分析' });
        const want = new Set(Array.isArray(body.refs) ? body.refs.filter((x) => typeof x === 'string') : []);
        // (switched off - in your own settings or the folder's - since the analysis: not installed back, whatever the page
        // sent; review 2026-12-03)
        const off = PluginFit.switchedOff(cwd);
        const items = had.result.plugins.filter((x) => want.has(x.ref) && !off.has(x.ref)), skipped = had.result.plugins.filter((x) => want.has(x.ref) && off.has(x.ref)).map((x) => x.ref);
        if (!items.length && had.result.plugins.some((x) => want.has(x.ref))) return send(res, 409, { ok: false, error: '選的外掛在你自己或這個專案的設定裡是關掉的，看板不會替你打開；要用的話，在這個專案的 .claude/settings.local.json 把它設成 true' });
        if (!items.length) return send(res, 400, { ok: false, error: '沒有選要裝的 plugin' });
        if (!outOn('outboundPlugins')) return send(res, 409, { ok: false, error: OUT_OFF + '（外掛搜尋與推薦）', outbound: false });
        if (fitBusy.has(k)) return send(res, 409, { ok: false, error: '這個資料夾正在安裝，等它裝完' });
        fitBusy.add(k);
        let done; try { done = await pluginInstall(cwd, items); } catch (e) { done = items.map((x) => ({ ref: x.ref, ok: false, note: String((e && e.message) || e).slice(0, 200) })); } finally { fitBusy.delete(k); }
        instCache.at = 0; integ.at = 0; roomCache.delete(cwd); channels.forgetCommands(cwd);   // (the new commands listed at once)
        // what was installed is noted in the analysis as it is now (a question may have changed it meanwhile); a new
        // analysis started meanwhile is left alone (the install itself is done, and said so in the answer)
        const now = fits.get(k);
        if (now && now.gen === had.gen && now.state === 'done') {
          const applied = Object.assign({}, now.applied || {}); for (const d of done) applied[d.ref] = { ok: d.ok, note: d.note, at: Date.now() };
          fits.set(k, Object.assign({}, now, { applied })); fitSave();
        }
        return send(res, 200, { ok: done.every((d) => d.ok), results: done, skipped });
      }
      // CLAUDE.md 面板 (lib/claudemd.js). cwd '' is the office's 全域 one (the files every folder loads); a folder must be
      // one the board knows. The model's runs are read-only (lib/aside.js explain); only 套用 and 復原 write, and only a
      // file of the folder's set, a change proposed by the board itself (its id), the file unchanged since.
      // 口吻與提醒 (lib/claudestyle.js): yours, in ~/.claude/settings.json - new conversations start with it
      if (p === '/api/claudemd/style') {
        const r = Style.setStyle(body.value, { home: deps.home });
        return send(res, r.ok ? 200 : 400, r.ok ? { ok: true, backup: r.backup || '', how: Style.view('', { home: deps.home }) } : r);
      }
      if (p === '/api/claudemd/reminder') {
        const r = Style.setReminder({ on: body.on, text: body.text }, { home: deps.home });
        return send(res, r.ok ? 200 : 400, r.ok ? { ok: true, backup: r.backup || '', how: Style.view('', { home: deps.home }) } : r);
      }
      // 回答語言 (asked 2026-12-05): "language" in ~/.claude/settings.json; '' takes it out
      if (p === '/api/claudemd/language') {
        const r = Style.setLanguage(body.value, { home: deps.home });
        return send(res, r.ok ? 200 : 400, r.ok ? { ok: true, backup: r.backup || '', how: Style.view('', { home: deps.home }) } : r);
      }
      if (p.startsWith('/api/claudemd/')) {
        const w = typeof body.cwd === 'string' ? body.cwd : '';
        if (w && !knownFolder(w)) return send(res, 400, { ok: false, error: '這不是看板知道的專案資料夾' });
        // (the global one runs in ~/.claude; a computer without it, in the home folder - a missing folder made the start fail
        // as "claude not found")
        const k = cmdKey(w), runCwd = w || (isDir(path.join(os.homedir(), '.claude')) ? path.join(os.homedir(), '.claude') : os.homedir());
        const list = CM.layers(w, { home: deps.home });
        const st = () => cmds.get(k) || {};
        const failed = (r, what) => (r && r.error) || what;
        if (p === '/api/claudemd/evaluate') {
          if (!list.length) return send(res, 400, { ok: false, error: '這裡沒有 Claude Code 會載入的 CLAUDE.md' });
          if (st().eval && st().eval.state === 'running') return send(res, 409, { ok: false, error: '評估還在跑' });
          const findings = CM.check(list, w), others = w ? [] : cmdOthers(), gen = Date.now();
          cmds.set(k, Object.assign({}, st(), { eval: { state: 'running', at: gen, gen } })); cmdSave();
          Promise.resolve().then(() => explainAside(runCwd, CM.evalPrompt(list, findings, { global: !w, cwd: w, others }), { timeLimit: CM.TIME_LIMIT_MS }))
            .catch((e) => ({ ok: false, error: String((e && e.message) || e).slice(0, 200) }))
            .then((r) => {
              const now = st(); if (!now.eval || now.eval.gen !== gen) return;
              const res2 = r && r.ok ? CM.readEval(r.answer, list, others) : null;
              now.eval = res2 ? { state: 'done', at: Date.now(), gen, result: res2, cost: r.cost || 0 } : Object.assign({ state: 'failed', at: Date.now(), gen, error: r && r.ok ? '評估的回答不是預期的格式' : failed(r, '評估沒有完成') }, r && r.ok ? { raw: String(r.answer || '').slice(0, 20000) } : {});
              cmds.set(k, now); cmdSave();
            });
          return send(res, 202, { ok: true, state: 'running' });
        }
        if (p === '/api/claudemd/ask' || p === '/api/claudemd/tweak') {
          if (cmdBusy.has(k)) return send(res, 409, { ok: false, error: '上一個還在回答，等它回來' });
          let prompt, f = null, title = '', q2 = '', before = '';
          if (p === '/api/claudemd/ask') {
            q2 = typeof body.question === 'string' ? body.question.trim() : '';
            if (!q2) return send(res, 400, { ok: false, error: '要問什麼？' });
            if (q2.length > CM.QUESTION_MAX) return send(res, 400, { ok: false, error: '問題太長（上限 ' + CM.QUESTION_MAX + ' 字）' });
            if (!list.length) return send(res, 400, { ok: false, error: '這裡沒有 Claude Code 會載入的 CLAUDE.md' });
            prompt = CM.askPrompt(list, st(), q2, { global: !w, cwd: w });
          } else {
            f = list.find((x) => CM.low(x.abs) === CM.low(body.abs));
            if (!f) return send(res, 400, { ok: false, error: '這個檔不在這組裡' });
            if (!f.editable) return send(res, 400, { ok: false, error: f.kind === 'managed' ? '組織管理的那份看板不改' : f.cut ? '這個檔超過 4 MB，Claude Code 不會讀它，看板也不改它' : f.away ? '這個檔實際位置在專案外（被引用，或是捷徑指到外面），看板不改它' : !f.utf8 ? '這個檔不是 UTF-8 編碼，看板不改它' : '看板不改這個檔' });
            const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
            if (!instruction) return send(res, 400, { ok: false, error: '要怎麼改？寫一句話' });
            if (instruction.length > CM.QUESTION_MAX) return send(res, 400, { ok: false, error: '太長（上限 ' + CM.QUESTION_MAX + ' 字）' });
            // the whole file, or the lines the words selected on the page are in: those lines as the page showed them
            // (the file changed since: refused)
            const whole = body.section === 'all', picked = whole ? '' : String(typeof body.picked === 'string' ? body.picked : '').trim().slice(0, 4000);
            const part = whole ? null : CM.piece(f.text, body.from, body.to, typeof body.orig === 'string' ? body.orig : '');
            if (!whole && !part) return send(res, 409, { ok: false, error: '這個檔剛被改過，框選的地方對不上了。重新整理再框選一次' });
            before = whole ? f.text.replace(/\r\n/g, '\n') : part.before;
            title = path.basename(f.abs) + (whole ? '（整份）' : ' 第 ' + (body.from + 1) + (body.to > body.from + 1 ? '–' + body.to : '') + ' 行');
            q2 = '微調 ' + title + (picked ? '「' + picked.replace(/\s+/g, ' ').slice(0, 60) + (picked.length > 60 ? '…' : '') + '」' : '') + '：' + instruction;
            prompt = CM.tweakPrompt(f, before, instruction, list, picked);
          }
          cmdBusy.set(k, p === '/api/claudemd/ask' ? 'ask' : 'tweak');
          let r; try { r = await explainAside(runCwd, prompt, { timeLimit: CM.TIME_LIMIT_MS }); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; } finally { cmdBusy.delete(k); }
          if (!r || !r.ok) return send(res, 502, { ok: false, error: failed(r, '沒有回答') });
          const j = CM.jsonIn(r.answer);
          let answer, edit = null;
          if (p === '/api/claudemd/ask') { answer = j && typeof j.answer === 'string' ? j.answer.slice(0, 8000) : String(r.answer || '').slice(0, 8000); edit = j ? CM.readEdit(j.edit, list) : null; }
          else {
            if (!j || typeof j.after !== 'string') return send(res, 502, { ok: false, error: '改寫的回答不是預期的格式：' + String(r.answer || '').slice(0, 200) });
            edit = CM.readEdit({ file: f.abs, before, after: /\n$/.test(before) ? j.after : j.after.replace(/\n+$/, ''), why: j.why }, list);
            answer = String(j.why || '').slice(0, 600) || '改好了，差異在下面';
          }
          let id = '';
          if (edit && edit.error) answer += '\n\n（' + edit.error + '）';
          else if (edit) id = cmdPropose(k, edit, title || path.basename(edit.abs), p === '/api/claudemd/ask' ? 'ask' : 'tweak');
          const now = st();
          now.thread = (now.thread || []).concat([Object.assign({ q: q2, a: answer, at: Date.now() }, id ? { edit: id } : {})]).slice(-30);
          cmds.set(k, now); cmdSave();
          return send(res, 200, { ok: true, answer, edit: id });
        }
        if (p === '/api/claudemd/apply' || p === '/api/claudemd/discard') {
          const id = typeof body.id === 'string' ? body.id : '', now = st(), x = now.proposals && now.proposals[id];
          if (!x) return send(res, 404, { ok: false, error: '找不到這個提案（可能已經套用或丟掉）' });
          if (x.applied) return send(res, 409, { ok: false, error: '這個提案已經套用過了' });
          if (p === '/api/claudemd/discard') { delete now.proposals[id]; cmds.set(k, now); cmdSave(); return send(res, 200, { ok: true }); }
          if (!list.some((f) => CM.low(f.abs) === CM.low(x.abs) && f.editable && !f.cut)) return send(res, 400, { ok: false, error: '這個檔已經不在這組裡，沒有寫入' });
          const r = CM.apply(x, cmdBak);
          if (!r.ok) return send(res, 409, r);
          x.applied = Date.now(); cmds.set(k, now); cmdSave();
          return send(res, 200, { ok: true, backup: r.backup, git: await CM.gitState(x.abs, { run: gitRun }) });
        }
        // 直接編輯: the whole file as the person wrote it (backed up first, so 復原 takes it back as with a proposal)
        if (p === '/api/claudemd/save') {
          const f = list.find((x) => CM.low(x.abs) === CM.low(body.abs));
          if (!f) return send(res, 400, { ok: false, error: '這個檔不在這組裡' });
          if (!f.editable || f.cut) return send(res, 400, { ok: false, error: f.kind === 'managed' ? '組織管理的那份看板不改' : f.cut ? '這個檔超過 4 MB，Claude Code 不會讀它，看板也不改它' : f.away ? '這個檔實際位置在專案外（被引用，或是捷徑指到外面），看板不改它' : !f.utf8 ? '這個檔不是 UTF-8 編碼，看板不改它' : '看板不改這個檔' });
          if (typeof body.text !== 'string' || typeof body.hash !== 'string' || !body.hash) return send(res, 400, { ok: false, error: '沒有內容' });
          const r = CM.saveWhole(f.abs, body.hash, body.text, cmdBak);
          if (!r.ok) return send(res, r.stale ? 409 : 400, r);   // 409: changed since the box was opened; 400: what was written can not go in
          return send(res, 200, { ok: true, same: !!r.same, backup: r.backup || '', git: r.same ? null : await CM.gitState(f.abs, { run: gitRun }) });
        }
        if (p === '/api/claudemd/undo') {
          const f = list.find((x) => CM.low(x.abs) === CM.low(body.abs));
          if (!f) return send(res, 400, { ok: false, error: '這個檔不在這組裡' });
          const r = CM.undo(f.abs, cmdBak);
          if (!r.ok) return send(res, 409, r);
          if (r.hand) return send(res, 200, r);   // what was taken back was written by hand (直接編輯), not a proposal
          const now = st(), last = Object.values(now.proposals || {}).filter((x) => x.applied && !x.undone && CM.low(x.abs) === CM.low(f.abs)).sort((a, b) => b.applied - a.applied)[0];
          if (last) { last.undone = Date.now(); cmds.set(k, now); cmdSave(); }
          return send(res, 200, r);
        }
        return send(res, 404, { ok: false, error: 'not found' });
      }
      // A question on the side (lib/aside.js): any session that has a transcript, also a terminal one and a busy one.
      if (p === '/api/btw') {
        const s = find(sid);
        if (!s) return send(res, 404, { ok: false, error: '找不到這個 session' });
        const question = typeof body.question === 'string' ? body.question.trim() : '';
        if (!question) return send(res, 400, { ok: false, error: '「/btw」後面要接你想順便問的話' });
        if (question.length > Aside.QUESTION_MAX) return send(res, 400, { ok: false, error: '問題太長（上限 ' + Aside.QUESTION_MAX + ' 字）' });
        // a Codex/Copilot/Gemini conversation has no Claude transcript: the board's log of it is what it holds, and the same
        // provider answers (2026-12-22: it was refused as empty)
        const ch = channels.get(sid), byLog = !!(ch && isTurnProvider(ch.provider));
        // (a provider the board cannot run once is told so - it is not answered by another provider's CLI)
        if (byLog && !ONE_RUN_PROVIDERS.includes(ch.provider)) return send(res, 400, { ok: false, error: NOT_YET(ch.provider, '「順便問」：看板還沒有接上它的一次性執行。要問的話直接在對話裡問') });
        if (byLog ? !(ch.log || []).some((x) => (x.role === 'user' || x.role === 'assistant') && x.text) : !S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir)) return send(res, 400, { ok: false, error: '這個對話還沒有內容，沒有東西可以拿來回答' });
        if (!isDir(s.cwd)) return send(res, 400, { ok: false, error: '這個 session 的資料夾已經不存在：' + s.cwd });
        if (asideBusy.has(sid)) return send(res, 409, { ok: false, error: '上一個順便問的還在回答，等它回來再問' });
        asideBusy.add(sid);
        let r; try { r = await (byLog ? askAside(sid, s.cwd, question, { provider: ch.provider, log: (ch.log || []).slice() }) : askAside(sid, s.cwd, question)); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; } finally { asideBusy.delete(sid); }
        return send(res, r.ok ? 200 : 502, r);
      }
      // Plugins (lib/plugins.js): check again (asks the marketplace for its newest versions), bring everything up to date
      // (plugin-manager's update-all.js --apply: what /plugin-manager-update does after you approve its list), self-heal on/off.
      if ((p === '/api/goals/start' || p === '/api/goals/stop') && !isOn('goal2')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 goal2' });
      if (p === '/api/plugins/update' && !isOn('versions')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 plugin-manager' });
      if (p === '/api/plugins/update' && !outOn('outboundUpdates')) return send(res, 409, { ok: false, error: OUT_OFF + '（版本與更新）', outbound: false });
      if (p === '/api/plugins/self-heal' && !isOn('selfHeal')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 self-heal' });
      // the daily report switched on for one project (lib/plugins.js enableDaily): only a project deliver-report is installed for
      if (p === '/api/daily/enable') {
        if (!isOn('daily')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 deliver-report' });
        const d = Plugins.dailyReport((deps.pluginsInstalled || Plugins.installed)());
        const proj = d.could.find((x) => path.normalize(x).toLowerCase() === path.normalize(String(body.project || '')).toLowerCase());
        if (!proj) return send(res, 404, { ok: false, error: '這個專案沒有裝 deliver-report，或已經啟用了' });
        const r = Plugins.enableDaily(proj, body.recipients, body.cc);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/plugins/refresh') return send(res, 200, await pluginsView(true));
      if (p === '/api/setup/install') {
        const name = typeof body.plugin === 'string' ? body.plugin : '';
        if (!Setup.CORE.concat(Setup.MORE).some((x) => x.plugin === name)) return send(res, 400, { ok: false, error: '不是建議安裝的 plugin' });
        if (!outOn('outboundPlugins')) return send(res, 409, { ok: false, error: OUT_OFF + '（外掛搜尋與推薦）', outbound: false });
        if (setupBusy.size) return send(res, 409, { ok: false, error: '正在安裝 ' + [...setupBusy].join('、') + '，裝完再裝下一個' });
        setupBusy.add(name);
        let r;
        try { r = await new Promise((ok) => (deps.setupRun || execFile)(process.env.SESSION_BOARD_CLAUDE || 'claude', ['plugin', 'install', name + Plugins.MKT, '--scope', 'user'], { cwd: os.homedir(), windowsHide: true, timeout: 180000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (e, out, err) => ok({ ok: !e, out: e ? require('./lib/plainerr').failText(e, out, err) : '' }))); }
        catch (e) { r = { ok: false, out: String((e && e.message) || e).slice(0, 400) }; }
        finally { setupBusy.delete(name); instCache.at = 0; integ.at = 0; }
        return send(res, r.ok ? 200 : 500, r.ok ? { ok: true, note: '裝好了。新開的對話才會用到；開著的對話要重開' } : { ok: false, error: '沒有裝成：' + (require('./lib/plainerr').plain(r.out) || '安裝指令沒有回應') });
      }
      if (p === '/api/plugins/update') {
        const inst = (deps.pluginsInstalled || Plugins.installed)(); const root = Plugins.rootOf('plugin-manager', inst);
        if (!root) return send(res, 409, { ok: false, error: '這台電腦沒有裝 plugin-manager' });
        const u = await updatePlugins();
        if (auto) { const c = auto.checked(); if (c && c.board && c.board.from === 'github' && c.board.newest) boardSeen = c.board.newest; }   // (the check is forgotten now; what GitHub has is not)
        if (u.ok && auto) auto.recheck();   // what is still to update is asked again on the next round, not assumed
        return send(res, u.ok ? 200 : 500, u);
      }
      if (p === '/api/plugins/self-heal') { if (typeof body.on !== 'boolean') return send(res, 400, { ok: false, error: '要給 on: true 或 false' }); return send(res, 200, Plugins.setSelfHeal(body.on)); }
      // A goal handed to goal2 now (lib/goal2.js start), from the 外掛 page.
      if (p === '/api/goals/start') {
        const at = await folderFrom(body.cwd), cwd = at.path || '', task = typeof body.task === 'string' ? body.task.trim() : '', cond = typeof body.condition === 'string' ? body.condition.trim() : '';
        if (!cwd) return send(res, 400, { ok: false, error: at.error || '請選一個資料夾', choices: at.choices });
        if (!task) return send(res, 400, { ok: false, error: '請寫下要它做什麼' });
        if (!cond) return send(res, 400, { ok: false, error: '請寫下完成條件：做到什麼程度、怎麼檢查算完成' });
        const r = await goal2.start(task.slice(0, 20000), cond.slice(0, 3500), path.resolve(cwd));
        return send(res, r.ok ? 200 : 400, r);
      }
      if (p === '/api/goals/stop') { const r = await goal2.stop(String(body.id || '')); return send(res, r.ok ? 200 : 409, r); }
      // collaborations (lib/collab.js)
      if (p === '/api/collab/create') { const r = await createCollab(body); const { status } = r; delete r.status; return send(res, status, r); }
      if (p === '/api/collab/decide') { const r = await decideCollab(Number(body.id), body.question, body.answer); const { status } = r; delete r.status; return send(res, status, r); }
      if (p === '/api/collab/end') {
        const all = collabList(); const c = all.find((x) => x.id === Number(body.id));
        if (!c) return send(res, 404, { ok: false, error: '找不到這個合作' });
        c.state = 'ended'; c.endedAt = Date.now(); saveCollabs(all);
        for (const m of c.members) { notices.close('collab-brief:' + briefKey(c, m), 'collab ended'); briefs.forget(briefKey(c, m)); }
        for (const m of c.members) {
          if (activeMemberships(m.sessionId).length) continue;   // still in another collaboration
          relay.revokeSession(m.sessionId);   // their messaging tokens end with it
          try { for (const f of fs.readdirSync(relayDir)) if (f.startsWith('collab-mcp-' + String(m.sessionId).replace(/[^A-Za-z0-9-]/g, '') + '-')) fs.unlinkSync(path.join(relayDir, f)); } catch (e) {}
        }
        // and any spec file whose token no longer works - one written under the id before a /clear included (review 2026-12-22)
        try { for (const f of fs.readdirSync(relayDir)) if (/^collab-mcp-.*\.json$/.test(f)) { let tok = ''; try { tok = String(JSON.parse(fs.readFileSync(path.join(relayDir, f), 'utf8')).token || ''); } catch (e) {} if (!relay.auth(tok)) fs.unlinkSync(path.join(relayDir, f)); } } catch (e) {}
        return send(res, 200, { ok: true });
      }
      // A question (by its id: a file in questions/, or the user's own in ~/.claude/session-board/questions) about a text.
      // Only an id is taken from the page, never a path: the page cannot make the board read a file of its choosing.
      if (p === '/api/decide') {
        if (typeof body.question !== 'string' || !/^[a-z0-9_-]{1,60}$/i.test(body.question) || typeof body.text !== 'string') return send(res, 400, { ok: false, error: '要 question（題目 id）與 text' });
        const r = await decider.ask(body.question, body.text.slice(-50000));
        return send(res, r.ok ? 200 : 502, r);
      }
      // Is something left undone in this reply? (the question "unfinished") -> whether to offer goal2. Asked once per text:
      // the board keys it on the text itself, not on anything the page sends.
      if (p === '/api/next/judge') {
        if (typeof body.text !== 'string') return send(res, 400, { ok: false, error: '缺 text' });
        if (!isOn('goal2')) return send(res, 409, { ok: false, error: '這台電腦沒有裝 goal2' });
        if (!pref('nextGoal')) return send(res, 409, { ok: false, error: '「下一步要不要交給 goal2」的判斷已在設定裡關掉' });
        const r = await decider.ask('unfinished', body.text.slice(-50000));
        return send(res, r.ok ? 200 : 502, r.ok ? { ok: true, unfinished: r.answer, items: r.items, show: r.yes } : r);
      }
      // The mic's 自動排版 (lib/tidy.js). warm: the mic was just pressed - Claude boots while you speak. tidy: the words
      // heard, cleaned up; answered as lines of JSON as they come ({d: text so far}), the last one {done, text} or {error}.
      // the mic's words: add, take out, forget a correction, or learn from what you changed before sending (lib/vocab.js)
      // phone notifications: a phone subscribing, taken off, or sent a test (at once: not waiting for you to be away)
      if (p === '/api/push/subscribe') { const r = pusher.add(body.sub, body.name); return send(res, r.error ? 400 : 200, r.error ? { ok: false, error: r.error } : r); }
      if (p === '/api/push/remove') return send(res, 200, pusher.remove(String(body.id || '')));
      if (p === '/api/push/test') { const r = await pusher.sendAll({ title: 'Session 看板', body: '測試通知：收到這則，對話在等你時就會通知到這裡', sid: '' }, body.id ? String(body.id) : null); return send(res, 200, { ok: r.some((x) => x.ok), results: r }); }
      if (p === '/api/vocab') {
        // (the project's: the conversation's folder, sid, or a known folder, cwd)
        const vo = vocabOf({ sid: body.sid, cwd: body.cwd });
        if (!vo.file) return send(res, 400, { ok: false, error: '這個對話不在任何專案資料夾裡，詞庫是一個專案一份' });
        if (typeof body.add === 'string') return send(res, 200, Vocab.add(body.add, vo.file));
        if (typeof body.remove === 'string') return send(res, 200, Vocab.remove(body.remove, vo.file));
        // a correction you write, or change (was: the one it replaces)
        // (a pair is two words: anything else is refused, not made into words - an object would be "[object Object]")
        const pair = (o) => (o && typeof o === 'object' && !Array.isArray(o) && typeof o.heard === 'string' && typeof o.meant === 'string' ? { heard: o.heard, meant: o.meant } : null);
        // (was given at all - null too: it is to be a pair)
        if ('fix' in body) { const fx = pair(body.fix), was = fx && 'was' in body.fix ? pair(body.fix.was) : undefined; if (!fx || was === null) return send(res, 400, { ok: false, error: 'fix 要是 {heard, meant}（文字），was 也是' }); const r = Vocab.setFix(fx.heard, fx.meant, vo.file, was || null); return send(res, r.ok ? 200 : 400, r); }
        if ('unlearn' in body) { const u = pair(body.unlearn); if (!u) return send(res, 400, { ok: false, error: 'unlearn 要是 {heard, meant}（文字）' }); return send(res, 200, Vocab.unlearn(u.heard, u.meant, vo.file)); }
        // preview: what would be learned, nothing kept - the page asks you first; remember: what you said yes to
        if (body.learn && typeof body.learn === 'object' && (typeof body.learn.given !== 'string' || typeof body.learn.sent !== 'string')) return send(res, 400, { ok: false, error: 'learn 要是 {given, sent}（文字）' });
        if (body.learn && typeof body.learn === 'object') return send(res, 200, { ok: true, learned: Vocab.learn(String(body.learn.given || '').slice(0, 4000), String(body.learn.sent || '').slice(0, 4000), vo.file, { dry: body.preview === true, by: pref('voiceEngine') }) });
        if (Array.isArray(body.remember)) { const kept = Vocab.remember(body.remember, vo.file, pref('voiceEngine')); return send(res, 200, kept.length || !body.remember.length ? { ok: true, learned: kept } : { ok: true, learned: [], error: Vocab.load(vo.file).words.length >= Vocab.MAX_WORDS ? '詞庫已滿（最多 ' + Vocab.MAX_WORDS + ' 個詞），這次沒有記' : '沒有可以記的更正' }); }
        if (body.importLegacy === true) { const r = Vocab.importLegacy(vo.file); return send(res, r.ok ? 200 : 400, r); }
        return send(res, 400, { ok: false, error: '要給 add、remove、fix、unlearn、learn、remember 或 importLegacy' });
      }
      // your OpenAI API key: set (or taken away with an empty one); never answered back
      if (p === '/api/voice/key') {
        const k = String(body.key || '').trim();
        if (k && !/^sk-[A-Za-z0-9_\-]{20,}$/.test(k)) return send(res, 400, { ok: false, error: '這不像 OpenAI 的 API 金鑰（sk- 開頭）' });
        try { if (k) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(OPENAI_FILE, JSON.stringify({ apiKey: k })); } else fs.rmSync(OPENAI_FILE, { force: true }); } catch (e) { return send(res, 500, { ok: false, error: String(e.message || e).slice(0, 200) }); }
        return send(res, 200, { ok: true, set: !!k });
      }
      // the mic pressed with 這台電腦的 Whisper: its model loads while you speak (answered at once; the load goes on)
      if (p === '/api/voice/warm') {
        if (config.value('voiceEngine', 'browser') !== 'local') return send(res, 200, { ok: true, skipped: true });
        whisper.warm().catch(() => {});
        return send(res, 200, { ok: true, status: whisper.status() });
      }
      // The secretary called by name. hear: a sentence from the room -> while it waits for its name only whether it was
      // called (and what came after it); what else was said is not given back. talk: what you said to it -> its answer.
      // news: what it has to tell you by itself; asked every few seconds, it keeps the ear
      if (p === '/api/secretary/hear') {
        const audio = Buffer.from(typeof body.audio === 'string' ? body.audio : '', 'base64');
        if (audio.length < 100 || audio.toString('latin1', 0, 4) !== 'RIFF' || audio.readUInt32LE(24) < 8000 || audio.readUInt32LE(24) > 192000) return send(res, 400, { ok: false, error: '錄音的格式不支援' });
        let at = 0;
        if (body.awake !== true) {
          const c = await nameEar.check(audio); if (!c.ok) return send(res, 502, { ok: false, error: c.error });
          if (c.at === null || c.at === undefined) return send(res, 200, { ok: true, called: false, text: '' });
          askEar.warm().catch(() => {});
          if (require('./lib/nameear').voicedAfter(audio, c.at) < 90) return send(res, 200, { ok: true, called: true, at: c.at, text: '' });   // (its name alone)
          at = c.at;
        }
        const called = body.awake !== true;
        let r = await askEar.transcribe(audio, 'wav', [VoiceSec.NAME], { speech: true }), c = r.ok ? VoiceSec.called(r.text) : null;
        // called, and its name not in what was written (Whisper leaves it out at times): only what came after the name is to it,
        // so that part is written out by itself - what was said in the room before it is not given back
        if (called && r.ok && !c) { r = await askEar.transcribe(require('./lib/nameear').fromAt(audio, at), 'wav', [], { speech: true }); if (r.ok) r.text = String(r.text || '').replace(/^\s*(?:[秘祕密蜜]\s*[書书]|[書书](?=[\s,，、。!！?？:：;；…⋯—–~～·・]|\.(?!\w)|$))(?:[\s,，、。!！?？:：;；…⋯—–~～·・]|\.(?!\w))*/, ''); }
        if (!r.ok) return send(res, 502, { ok: false, called, error: r.error });
        if (VoiceSec.invented(c ? c.rest : r.text)) { r.text = ''; if (c) c.rest = ''; }
        const text = c ? c.rest : r.text; return send(res, 200, Object.assign({ ok: true, called: called || !!c, at, text }, VoiceSec.yesNo(text) ? { yesNo: true } : {}));
      }
      if (p === '/api/secretary/talk') {
        const text = String(body.text || '').trim(); if (!text) return send(res, 400, { ok: false, error: '沒有內容' });
        return send(res, 200, Object.assign({ ok: true }, await voiceSecretary().talk(text, Number(body.ask) || 0)));
      }
      if (p === '/api/secretary/news') {
        // page: one that listens; bye: it does no more - the last one gone, nothing is kept running for it
        for (const [k, at] of secPages) if (Date.now() - at > 180000) secPages.delete(k);
        if (body.bye) { secPages.delete(String(body.bye)); if (!secPages.size) { nameEar.stop(); askEar.stop(); } return send(res, 200, { ok: true }); }
        if (body.page) secPages.set(String(body.page).slice(0, 60), Date.now());
        // read: this one has been read to its end, or put away by you
        if (Number(body.read)) { voiceSecretary().news(Number(body.read)); return send(res, 200, { ok: true }); }
        // (peek: only looked at, by 設定; wake: you turned it on just now)
        let st = nameEar.status(); if (!body.peek && st.state !== 'none' && st.state !== 'installing') { nameEar.touch(body.wake === true); st = nameEar.status(); }
        // open: this one is being read to you now - from here on a 「好」 answers it
        if (Number(body.open)) return send(res, 200, { ok: true, opened: voiceSecretary().open(Number(body.open)) });
        return send(res, 200, { ok: true, ear: st.state, why: st.error || '', cloud: azureVoice.kept() ? 'key' : besideIt(req) && edgeVoice.can() ? 'here' : '', news: voiceSecretary().news().map((x) => ({ id: x.id })) });
      }
      // its voice: say: what it reads aloud -> the sound (MP3), by Microsoft's service; with no key, for a page on this
      // computer: read here, answered once it is said to its end (played; warm: only made ready). voice: your key for that, tried before
      // it is kept (taken away with an empty one); never answered back
      if (p === '/api/secretary/say') {
        if (!azureVoice.kept() && besideIt(req) && edgeVoice.can()) {
          if (body.warm) { edgeVoice.warm(); return send(res, 200, { ok: true }); }
          const gone = new AbortController(); res.on('close', () => { if (!res.writableEnded) gone.abort(); });   // (the page does not want it any more: silent at once)
          const r = await edgeVoice.say(String(body.text || ''), String(body.voice || ''), body.rate, gone.signal); if (gone.signal.aborted) return; return r.ok ? send(res, 200, { ok: true, played: true }) : send(res, r.status, { ok: false, error: r.error });
        }
        if (body.warm) return send(res, 200, { ok: true });
        const r = await azureVoice.say(String(body.text || ''), String(body.voice || '')); return r.ok ? send(res, 200, { ok: true, audio: r.audio.toString('base64') }) : send(res, r.status, { ok: false, error: r.error });
      }
      if (p === '/api/secretary/voice') {
        let r; try { r = await azureVoice.keep(body.key, body.region); } catch (e) { r = { ok: false, status: 500, error: '存不進去：' + String(e.message || e).slice(0, 200) }; }
        return r.ok ? send(res, 200, r) : send(res, r.status, { ok: false, error: r.error });
      }
      // its parts downloaded (you pressed 安裝): answered at once, news tells how it goes
      if (p === '/api/secretary/install') {
        const pr = await askEar.probe(true); if (!pr.ok) return send(res, 409, { ok: false, error: '要先裝 faster-whisper（在終端機跑 pip install faster-whisper，Mac 用 pip3）：' + String(pr.error || '') });
        nameEar.install().catch(() => {}); return send(res, 200, { ok: true, ear: nameEar.status().state });
      }
      // What was said, heard by OpenAI's transcription instead of the browser (the setting voiceEngine): the recording,
      // your words as keywords, the conversation's name as the prompt. -> {ok, text} | {ok:false, error}
      // Or by 這台電腦的 Whisper (voiceEngine local): the same recording, with the conversation's project's words
      if (p === '/api/transcribe') {
        const local = config.value('voiceEngine', 'browser') === 'local';
        const key = local ? '' : openaiKey(); if (!local && !key) return send(res, 409, { ok: false, error: '還沒有設定 OpenAI 的 API 金鑰（設定 → 語音輸入）' });
        const mime = String(body.mime || '').split(';')[0];
        if (!/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|m4a)$/.test(mime) || typeof body.audio !== 'string') return send(res, 400, { ok: false, error: '錄音的格式不支援' });
        const audio = Buffer.from(body.audio, 'base64'); if (!audio.length || audio.length > 25 * 1024 * 1024) return send(res, 400, { ok: false, error: '錄音是空的或超過 25 MB' });
        const ext = { webm: 'webm', ogg: 'ogg', mp4: 'mp4', mpeg: 'mp3', wav: 'wav', 'x-m4a': 'm4a', m4a: 'm4a' }[mime.split('/')[1]];
        if (local) {
          const vo = vocabOf({ sid: body.context && body.context.sid, cwd: body.context && body.context.cwd });
          const r = await whisper.transcribe(audio, ext, vo.file ? Vocab.terms(vo.sources, 60, vo.file) : []);
          return send(res, r.ok ? 200 : 502, r.ok ? { ok: true, text: r.text, ms: r.ms } : { ok: false, error: r.error });
        }
        const fd = new FormData();
        fd.append('file', new Blob([audio], { type: mime }), 'speech.' + ext);
        fd.append('model', 'gpt-transcribe');
        // (the conversation's project's words only)
        { const vo = vocabOf({ sid: body.context && body.context.sid, cwd: body.context && body.context.cwd }); if (vo.file) for (const t of Vocab.terms(vo.sources, 100, vo.file)) fd.append('keywords[]', t); }
        for (const l of ['zh', 'en']) fd.append('languages[]', l);
        const cx = body.context && typeof body.context === 'object' ? body.context : {};
        const prompt = [titleSent(cx.sid, cx.title), cx.folder].filter((x) => typeof x === 'string' && x).join(' / ').slice(0, 300);
        if (prompt) fd.append('prompt', '對話：' + prompt);
        try {
          const r = await (deps.fetch || fetch)('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: fd });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) return send(res, 502, { ok: false, error: 'OpenAI 轉錄失敗：' + String((j.error && j.error.message) || r.status).slice(0, 200) });
          return send(res, 200, { ok: true, text: String(j.text || '') });
        } catch (e) { return send(res, 502, { ok: false, error: '連不到 OpenAI：' + String(e.message || e).slice(0, 200) }); }
      }
      if (p === '/api/tidy/warm') { tidy.warm(typeof body.sid === 'string' ? body.sid.slice(0, 80) : ''); return send(res, 200, { ok: true }); }   // one process per conversation (lib/tidy.js)
      if (p === '/api/tidy') {
        const text = String(body.text || '');
        if (!text.trim()) return send(res, 400, { ok: false, error: '沒有內容' });
        if (text.length > 4000) return send(res, 400, { ok: false, error: '一次最多整理 4000 字' });
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        // the conversation it is said in, to put misheard English words and names right (lib/tidy.js withContext); bounded
        const cx = body.context && typeof body.context === 'object' ? body.context : null;
        const context = cx ? { sid: String(cx.sid || '').slice(0, 80), title: titleSent(cx.sid, cx.title).slice(0, 200), folder: String(cx.folder || '').slice(0, 200), recent: (Array.isArray(cx.recent) ? cx.recent : []).slice(-6).map((x) => String(x || '').slice(0, 600)),
          alts: (Array.isArray(cx.alts) ? cx.alts : []).slice(0, 20).map((a) => (Array.isArray(a) ? a : []).slice(0, 4).map((x) => String(x || '').slice(0, 300))) } : null;
        // and this person's words and the corrections learned from them (lib/vocab.js)
        // (of the conversation's project only: another project's names are noise to it)
        const vo = vocabOf({ sid: context && context.sid, cwd: cx && cx.cwd });
        const vocab = vo.file ? { words: Vocab.terms(vo.sources, 80, vo.file), fixes: Vocab.fixes(40, vo.file, pref('voiceEngine')) } : { words: [], fixes: [] };   // (the recognizer listening now: its mishearings, and yours)
        const r = await tidy.run(text, (sofar) => { try { res.write(JSON.stringify({ d: sofar }) + '\n'); } catch (e) {} }, context ? Object.assign(context, vocab) : vocab);
        // the corrections taught that it did not keep to, for the page to offer beside what it made (lib/vocab.js notKept) -
        // looked for in the end result only; all taught for this recognizer, up to 128, not only the 40 given it as a hint
        const taught = r.ok && vo.file ? Vocab.notKept(r.text, Vocab.fixes(128, vo.file, pref('voiceEngine'))) : [];
        return res.end(JSON.stringify(r.ok ? Object.assign({ done: true, text: r.text, ms: r.ms }, taught.length ? { taught } : {}) : { error: r.error }) + '\n');
      }
      // Authorizations remembered (lib/authrules.js): keep {sessionId, useId, all, reason, once} - 「永久授權」 pressed on
      // a stopped step (keepStep) - or remove id. Nothing is kept unseen by lib/authjudge.js: there is no adding by words.
      if (p === '/api/authrules') {
        let r;
        if (body.keep && typeof body.keep === 'object') {
          const k = body.keep, c = channels.get(k.sessionId), str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
          if (!c) return send(res, 404, { ok: false, error: '這不是看板裡的對話' });
          if (!/^[\w-]{4,120}$/.test(str(k.useId, 200))) return send(res, 400, { ok: false, error: '缺少是哪一步' });
          r = await keepStep(c, { useId: k.useId, all: k.all !== false || !c.cwd, reason: str(k.reason, 200), once: str(k.once, 2000) });
          fresh(); return send(res, r.ok ? 200 : 409, r);
        } else if (typeof body.remove === 'string') {
          const gone = AuthRules.list(config.value).find((x) => x.id === body.remove);
          r = AuthRules.remove(config.value, config.setValue, body.remove);
          if (r.ok) {
            for (const [k, n] of authNotes) if (n.again) authNotes.delete(k);   // (the one that covered it may be the one gone)
            r.restarted = channels.restartQuiet(gone ? gone.cwd : ''); r.notes = authState().notes; tellKept();
          }
        } else return send(res, 400, { ok: false, error: '要給 keep {sessionId, useId} 或 remove（id）' });
        if (r.ok) { fresh(); r.over = AuthRules.overLimit(config.value); }
        return send(res, r.ok ? 200 : 400, r);
      }
      // The account queue (lib/accounts.js): add {name, plan} / remove id / reorder [ids] / switch id /
      // threshold n / relay 'confirm'|'snooze'; and the unified relay queue (2026-12-11): queue [items]
      // (the user-assembled list, validated whole) / switchItem itemId (the popover). Confirming a relay
      // within Claude compacts the live board conversations first (lib/relay.js), then switches lazily;
      // crossing to Codex hands each active conversation over with a summary (lib/handoff.js).
      if (p === '/api/accounts') {
        let r;
        if (typeof body.login === 'string' || Array.isArray(body.queue) || typeof body.recheck === 'string') { gmLook(); acctLook(); }   // pressed in the account settings (geminiWho, copilotWho above)
        // signing in from the board (2026-12-13): login 'start' (accountId: sign that one in again; none:
        // a new account, made only when the sign-in ends well) / 'look' / 'code' (from the sign-in page,
        // typed on another device) / 'cancel'. The job is sent back with the view, so one look draws both.
        // provider 'codex': Codex's own sign-in (lib/codexlogin.js, 2026-12-14) - start / look / cancel, no code
        // provider 'copilot': GitHub's device code through Copilot's own CLI (lib/copilotlogin.js, 2026-12-27) - start / look / cancel
        // provider 'codex' | 'copilot' | 'gemini', start with add {accountId}: that plan joins the queue when the sign-in ends well
        // provider 'gemini': Google's sign-in through Gemini's own CLI (lib/geminilogin.js) - start (project: the Google
        // Cloud project to use from now on, '' to use none; left out = unchanged) / look / code / cancel
        // provider 'antigravity': Google's sign-in through `agy login --no-browser` (lib/antigravitylogin.js, 2026-12-27) -
        // start / look / code / plan (plan: the number of one of job.plans, when the job reads state 'plan') / cancel
        // Every provider is named: one this board does not know is refused - it used to fall through to Claude's sign-in.
        if (typeof body.login === 'string' && body.provider !== undefined && body.provider !== null && body.provider !== '' && !['claude', 'codex', 'copilot', 'gemini', 'antigravity'].includes(body.provider)) {
          r = { ok: false, error: '不認得「' + String(body.provider).slice(0, 40) + '」這一家，看板不能替它登入' };
        }
        else if (typeof body.login === 'string' && body.provider === 'antigravity') {
          const lj = typeof body.job === 'string' ? body.job : '';
          r = body.login === 'start' ? startWith(agLogin, 'antigravity', body.add)
            : body.login === 'look' ? (agLogin.view(lj) ? { ok: true, job: loginView(agLogin, 'antigravity', lj) } : { ok: false, error: '這個登入已經結束，請重新按登入' })
            : body.login === 'code' ? agLogin.code(lj, body.code)
            : body.login === 'plan' ? agLogin.plan(lj, body.plan)
            : body.login === 'cancel' ? (dropAdd('antigravity', lj), checking.antigravity === lj && (checking.antigravity = ''), agLogin.cancel(lj))   // (cancelled while being checked: the next start is a new sign-in)
            : { ok: false, error: '不認得的登入動作' };
        }
        else if (typeof body.login === 'string' && body.provider === 'gemini') {
          const lj = typeof body.job === 'string' ? body.job : '';
          if (body.login === 'start') {
            const proj = typeof body.project === 'string' ? body.project.trim() : null;
            if (proj !== null && !PREFS.geminiProject.ok(proj)) r = { ok: false, error: 'Google Cloud 專案 ID 的格式不對：' + PREFS.geminiProject.why };
            else if (addWanted('gemini', body.add) === false) r = NO_PLAN('Gemini');
            else { if (proj !== null && proj !== pref('geminiProject')) { config.setValue('geminiProject', proj); who.forget('gemini'); checking.gemini = ''; } r = startWith(gmLogin, 'gemini', body.add); }   // (checking: a look still on its way was asked with the old project - not the sign-in to join)
          }
          else r = body.login === 'look' ? (gmLogin.view(lj) ? { ok: true, job: loginView(gmLogin, 'gemini', lj) } : { ok: false, error: '這個登入已經結束，請重新按登入' })
            : body.login === 'code' ? gmLogin.code(lj, body.code)
            : body.login === 'cancel' ? (dropAdd('gemini', lj), checking.gemini === lj && (checking.gemini = ''), gmLogin.cancel(lj))   // (cancelled while being checked: the next start is a new sign-in)
            : { ok: false, error: '不認得的登入動作' };
        }
        // recheck 'codex' | 'copilot' | 'gemini' | 'antigravity': ask its CLI again, now, whether it is signed in - for a sign-in made outside the
        // board (an API key, a terminal) and for a CLI that gave no answer; the answer comes with the next looks
        else if (typeof body.recheck === 'string') {
          if (!['codex', 'copilot', 'gemini', 'antigravity'].includes(body.recheck)) r = { ok: false, error: '只能重新檢查 Codex、Copilot、Gemini 或 Antigravity' };
          else { who.forget(body.recheck); r = { ok: true }; }
        }
        // provider 'copilot': GitHub's device code through Copilot's own CLI (lib/copilotlogin.js) - start / look / cancel
        else if (typeof body.login === 'string' && body.provider === 'copilot') {
          const lj = typeof body.job === 'string' ? body.job : '';
          r = body.login === 'start' ? startWith(cpLogin, 'copilot', body.add)
            : body.login === 'look' ? (cpLogin.view(lj) ? { ok: true, job: loginView(cpLogin, 'copilot', lj) } : { ok: false, error: '這個登入已經結束，請重新按登入' })
            : body.login === 'cancel' ? (dropAdd('copilot', lj), checking.copilot === lj && (checking.copilot = ''), cpLogin.cancel(lj))
            : { ok: false, error: '不認得的登入動作' };
        }
        else if (typeof body.login === 'string' && body.provider === 'codex') {
          const lj = typeof body.job === 'string' ? body.job : '';
          r = body.login === 'start' ? startWith(cxLogin, 'codex', body.add)
            : body.login === 'look' ? (cxLogin.view(lj) ? { ok: true, job: loginView(cxLogin, 'codex', lj) } : { ok: false, error: '這個登入已經結束，請重新按登入' })
            : body.login === 'cancel' ? (dropAdd('codex', lj), cxLogin.cancel(lj))
            : { ok: false, error: '不認得的登入動作' };
        }
        else if (typeof body.login === 'string') {
          const lj = typeof body.job === 'string' ? body.job : '';
          r = body.login === 'start' ? acctLogin.start({ accountId: typeof body.accountId === 'string' ? body.accountId : '' })
            : body.login === 'look' ? (acctLogin.view(lj) ? { ok: true, job: acctLogin.view(lj) } : { ok: false, error: '這個登入已經結束，請重新加入' })
            : body.login === 'code' ? acctLogin.code(lj, body.code)
            : body.login === 'cancel' ? acctLogin.cancel(lj)
            : { ok: false, error: '不認得的登入動作' };
        }
        else if (body.add && typeof body.add === 'object') r = accounts.add(body.add.name, body.add.plan);
        else if (typeof body.remove === 'string') r = accounts.remove(body.remove);
        else if (Array.isArray(body.reorder)) r = accounts.reorder(body.reorder);
        else if (typeof body.switch === 'string' || typeof body.switchItem === 'string') {
          // a relay being prepared switches when it is done: switched by hand now, that would put it
          // back over this choice (review 2026-12-10)
          if (relayJob && (relayJob.phase === 'compacting' || relayJob.phase === 'handing')) return send(res, 409, Object.assign({ ok: false, error: '接力正在準備中，準備完會自動切到「' + relayJob.to.name + '」；等它完成再手動切' }, accountsView()));
          const beforeItem = accounts.currentItem && accounts.currentItem();
          r = typeof body.switch === 'string' ? accounts.switchTo(body.switch, 'manual') : accounts.switchItem(body.switchItem, 'manual');
          if (r.ok) {
            notices.close('account-relay', 'switched');
            // A manual switch is a switch too (2026-12-12): hand-written
            // hooks.json/AGENTS.md are integrated by the target provider's AI
            // now, in the background - the switch itself does not wait.
            // Same provider, another account/plan (2026-12-20): no asset
            // conversion at all - conversion is only for crossing providers.
            const landed = accounts.currentItem && accounts.currentItem();
            // (...and only onto a provider the conversion writes for: nothing is integrated on Antigravity's behalf - lib/portability.js noSyncFor)
            if (landed && (!beforeItem || beforeItem.provider !== landed.provider) && channels.integratePortability && !Portability.noSyncFor(landed.provider)) channels.integratePortability(landed.provider, '').catch(() => {});
          }
        }
        else if (Array.isArray(body.queue)) r = accounts.setQueue(body.queue);
        else if (body.threshold !== undefined) r = accounts.setThreshold(body.threshold);
        else if (body.relay === 'snooze') {
          // put off for the relay the question named: not for another one since (review 2026-12-10)
          const due = accounts.relayDue(), ex = typeof body.expect === 'string' ? body.expect : null;
          // a relay already being prepared is not put off by it: said, not answered as done while it goes on
          if (relayJob && (relayJob.phase === 'compacting' || relayJob.phase === 'handing')) return send(res, 409, Object.assign({ ok: false, error: '接力已經在準備中，準備完會自動切到「' + relayJob.to.name + '」' }, accountsView()));
          if (ex !== null && (!due || ex !== due.id)) return send(res, 409, Object.assign({ ok: false, error: '帳號狀況變了，這個提醒已經不是現在的' }, accountsView()));
          r = accounts.snooze(); notices.close('account-relay', 'snoozed');
        }
        else if (body.relay === 'confirm') {
          const due = accounts.relayDue();
          if (!due) return send(res, 400, { ok: false, error: '現在沒有可接力的下一個，或額度還沒到門檻' });
          // confirmed for the relay the question named: not for another it did not show (review 2026-12-10)
          const ex = typeof body.expect === 'string' ? body.expect : null;
          if (ex !== null && ex !== due.id) return send(res, 409, Object.assign({ ok: false, error: '帳號狀況變了：現在是「' + due.from.name + '」接到「' + due.to.name + '」，請看新的提醒再確認' }, accountsView()));   // with the current view, as snooze's 409 already did (2026-12-11)
          if (relayJob && (relayJob.phase === 'compacting' || relayJob.phase === 'handing')) return send(res, 200, { ok: true, relayJob: relayJobView() });
          const cross = due.to.provider !== due.from.provider;
          const compact = !cross && due.from.provider === 'claude';
          const jobId = Date.now() + '>' + due.to.itemId;   // (one at a time - another is not started while this one prepares)
          relayJob = { id: jobId, from: due.from, to: due.to, phase: cross ? 'handing' : compact ? 'compacting' : 'switching', kind: cross ? 'handoff' : compact ? 'compact' : 'switch', done: 0, total: 0, title: '' };
          notices.close('account-relay', 'confirmed');
          (async () => {
            const onProgress = (done, total, title) => { if (relayJob) Object.assign(relayJob, { done, total, title }); };
            let result, sw;
            if (!cross && !compact) {
              // same CLI, another plan label (Copilot Free -> Pro, Codex Plus -> API key, Gemini Code Assist -> API key): the
              // conversations already run on that CLI, so only the queue position moves
              result = { handed: [], failed: [] };
              sw = accounts.switchItem(due.to.itemId, 'relay');
              accounts.noteRelay({ from: due.from.itemId, to: due.to.itemId, switched: sw.ok });
            } else if (!cross) {
              result = await (deps.compactLive || Relay.compactLive)({
                channels,
                contextOf: (id) => { const c = channels.get(id); const st = sessionStats(id, S.DEFAULTS.stateDir, statsExtra(c && c.cwd)); return st.context ? st.context.tokens : null; },
                terminalLive: () => sessions().filter((s) => s.owner === 'terminal' && !s.headless),
                onProgress,
              });
              sw = accounts.switchTo(due.to.id, 'relay');
              accounts.noteRelay({ from: due.from.itemId, to: due.to.itemId, compacted: result.compacted.length, skippedSmall: result.skippedSmall.length, failed: result.failed.length, terminal: result.terminal.length, switched: sw.ok });
            } else {
              // Switch-time integration first (2026-12-12): hand-written
              // hooks.json/AGENTS.md the conversion would land on are integrated
              // by the target provider's AI before the continuations open, so
              // they start under the merged settings. Personal files once, then
              // each active conversation's folder for its project AGENTS.md.
              // A failure keeps the hand-written file, lands in the bell
              // (onPortabilityMerge), and never blocks the relay.
              if (channels.integratePortability && !Portability.noSyncFor(due.to.provider)) {   // (not for Antigravity: nothing is converted for it)
                const folders = [...new Set([''].concat(Handoff.activeConversations(channels, { fromProvider: due.from.provider }).map((c) => c.cwd || '')))];
                for (const folder of folders) await channels.integratePortability(due.to.provider, folder);
              }
              // Cross-provider: each active conversation is summarized by the old provider and continued
              // under the new one (lib/handoff.js). One failing never blocks the rest or the switch; the
              // failures land in the bell, where things that still need you live.
              result = await Handoff.handoffLive({
                channels,
                summarize: (conv) => channels.ask(conv.sessionId, Handoff.SUMMARY_PROMPT),
                recentOf: (conv) => {
                  if (conv.log && conv.log.length) return conv.log.filter((x) => (x.role === 'user' || x.role === 'assistant') && x.text);
                  const f = S.findTranscript(conv.sessionId, conv.cwd, S.DEFAULTS.projectsDir);
                  return f ? cachedHistory(f, { max: 30 }).items.filter((x) => (x.role === 'user' || x.role === 'assistant' || x.role === 'cmdout') && x.text) : [];   // (cmdout: a command's output, on the AI's side)
                },
                onProgress,
              }, { toProvider: due.to.provider, fromProvider: due.from.provider, fromWord: PROVIDER_WORD[due.from.provider] || 'Claude', toWord: PROVIDER_WORD[due.to.provider] || 'Claude' });
              sw = accounts.switchItem(due.to.itemId, 'relay');
              accounts.noteRelay({ from: due.from.itemId, to: due.to.itemId, handed: result.handed.length, failed: result.failed.length, switched: sw.ok });
              if (result.failed.length) notices.open({ key: 'relay-handoff', kind: 'limit', title: '接力到「' + due.to.name + '」：' + result.failed.length + ' 個對話沒交接成功', text: result.failed.map((x) => '「' + x.title + '」' + x.why).join('；').slice(0, 500) });
              else notices.close('relay-handoff', 'handed');
            }
            // kind as it began (2026-12-11): a same-CLI label switch is 'switch' when done too, not
            // rewritten to 'compact' - the page's done words go by it
            relayJob = { id: jobId, from: due.from, to: due.to, phase: sw.ok ? 'done' : 'failed', kind: cross ? 'handoff' : compact ? 'compact' : 'switch', result, error: sw.ok ? '' : sw.error, at: Date.now() };
            fresh();
          })().catch((e) => {
            // something threw after the switch went through: said as done, not as still on the old one
            const on = accounts.state.currentItem === due.to.itemId;
            relayJob = { id: jobId, from: due.from, to: due.to, phase: on ? 'done' : 'failed', kind: cross ? 'handoff' : compact ? 'compact' : 'switch', error: on ? '' : String((e && e.message) || e), at: Date.now() };
            fresh();
          });
          return send(res, 200, { ok: true, relayJob: relayJobView() });
        } else return send(res, 400, { ok: false, error: '要給 add、remove、reorder、switch、queue、switchItem、threshold 或 relay' });
        fresh();
        return send(res, r.ok ? 200 : 400, Object.assign({}, r, accountsView()));
      }
      // Smoke-verify conversion for one provider (2026-12-18, lib/assets.js):
      // seeds marked test assets, syncs, asks a throwaway conversation, cleans
      // up, records the result in the manifest. Costs one short conversation.
      if (p === '/api/assets/verify') {
        const provider = String(body.provider || '');
        // (the providers the smoke check runs on, each named. Antigravity has a column in the ledger, and no check: none
        // was built for it, and a real agy turn costs its quota. Refused here in the ledger's own words, before a binary
        // is looked for or anything is seeded - never run as another provider's check.)
        if (Object.prototype.hasOwnProperty.call(Assets.NO_VERIFY, provider)) return send(res, 400, { ok: false, error: Assets.NO_VERIFY[provider] });
        if (!Assets.VERIFY_PROVIDERS.includes(provider)) return send(res, 400, { ok: false, error: '要給 provider：codex、copilot 或 gemini' });
        const bin = binFor(provider);
        if (!bin) return send(res, 409, { ok: false, error: PROVIDER_WORD[provider] + ' 還沒安裝，驗證跑不了' });
        if (verifyJob && verifyJob.phase === 'running') return send(res, 409, { ok: false, error: '驗證進行中（' + (verifyJob.check || '準備中') + '），等它跑完再驗', job: verifyJob });
        const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : os.homedir();
        const job = verifyJob = { id: Date.now().toString(36), provider, phase: 'running', check: '', done: 0, total: Assets.VERIFY_CHECKS.length, checks: {}, result: null, error: '', at: Date.now() };
        setImmediate(() => (async () => {
          const temps = []; let hookTrust = [], currentLabel = '';
          try {
            let cliVersion = '';
            try {
              const plan = require('./lib/codex').spawnPlan(bin, ['--version']);
              cliVersion = await new Promise((done) => require('child_process').execFile(plan.file, plan.args,
                Object.assign({ timeout: 10000, windowsHide: true }, plan.opts), (e, out) => done(e ? '' : String(out).trim().split('\n')[0].slice(0, 80))));
            } catch (e) {}
            const result = await Assets.runVerify({
              homeDir: channels.homeDir || os.homedir(), cwd, provider, cliVersion,
              hooks: pref('portabilityHooks') !== false,
              promptHooks: pref('portabilityPromptHooks') !== false,
              modelMap: pref('modelMap') || {},
              prepare: provider === 'codex' ? async (seeds) => {
                const C = require('./lib/codex');
                hookTrust = C.seedHookTrust(await C.listHooks(bin, cwd), seeds.hookSeeds);
              } : undefined,
              onCheck: (check, checks) => { currentLabel = check.label; job.check = check.label; job.checks = Object.assign({}, checks); job.done = Object.keys(checks).length; },
              // The verdict, in the conversation itself (2026-12-23): it only
              // showed a bare code (SBVERIFY...-SKILL), and passed checks were
              // read as failed ones.
              onResult: (check, checks) => {
                const r = checks[check.id], pass = r.status === 'pass', temp = temps[temps.length - 1];
                job.checks = Object.assign({}, checks); job.done = Object.keys(checks).length;
                if (!temp) return;
                temp.title = '（看板）轉換驗證：' + check.label + (pass ? '（通過）' : '（沒過）');
                if (channels._noticeOnce) channels._noticeOnce(temp, pass
                  ? '這一項通過：「' + check.label + '」真的觸發了。上面的 ' + check.expect + ' 是看板預先放好的暗號，收到它就代表成功，不是錯誤訊息。'
                  : '這一項沒過：「' + check.label + '」。' + r.why);
                fresh();
              },
              ask: (prompt) => {
                // A fresh conversation per check (anti token-teaching), but
                // kept until the whole verify ends: removing the previous
                // one as the next began left anyone watching it on a
                // 「session 已經結束了」 pane while the list showed the next
                // check executing - it read as the verify dying mid-way
                // (2026-12-22). Titles name the check, so the list is the
                // progress.
                const temp = channels.create(cwd, undefined, { provider, title: '（看板）轉換驗證：' + (currentLabel || '準備中') });
                temp.boardInternal = true; temp.verifyMode = true; temp.verifyHookTrust = hookTrust;
                temps.push(temp);
                return channels.ask(temp.sessionId, prompt, { timeoutMs: 5 * 60000, stopOnTimeout: true });
              },
            });
            job.phase = 'done'; job.result = result; job.checks = result.checks; job.done = job.total; job.check = '';
            // the verdict where it survives the temp conversations being
            // removed (review 2026-12-24: it was only in them, then gone)
            { const rows = Object.values(result.checks).map((r) => r.label + (r.status === 'pass' ? '：通過' : '：沒過（' + r.why + '）'));
              const bad = Object.values(result.checks).some((r) => r.status !== 'pass') || (result.cleanupErrors || []).length;
              notices.open({ key: 'verify:' + provider, kind: 'limit', update: true, title: PROVIDER_WORD[provider] + ' 資產轉換驗證' + (bad ? '有沒過的' : '全部通過'),
                text: rows.concat(result.cleanupErrors || []).join('；').slice(0, 1200) }); }
            assetCache = { at: 0, summary: null };
          } catch (e) {
            job.phase = 'failed'; job.error = '驗證沒跑完：' + String((e && e.message) || e).slice(0, 200);
            // in the bell too: the last run's 全部通過 stayed there (PR #60 review)
            notices.open({ key: 'verify:' + provider, kind: 'limit', update: true, title: PROVIDER_WORD[provider] + ' 資產轉換驗證沒跑完', text: String((e && e.message) || e).slice(0, 1200) });
          } finally {
            for (const t of temps) { try { channels.remove(t.sessionId); } catch (e) {} }
            job.at = Date.now();
          }
        })());
        return send(res, 200, { ok: true, job });
      }
      // One conversation without asking (bypass), or back to this computer's own mode (asked 2026-12-29)
      if (p === '/api/mode') {
        const mc = channels.get(sid);
        if (!mc) return send(res, 404, { ok: false, error: '找不到這個看板對話' });
        if (isTurnProvider(mc.provider)) return send(res, 409, { ok: false, error: PROVIDER_WORD[mc.provider] + ' 對話的授權照它自己的設定，這裡不能換' });
        if (mc.boardInternal) return send(res, 409, { ok: false, error: '看板自己用的對話不能換權限模式' });
        if (typeof body.bypass !== 'boolean') return send(res, 400, { ok: false, error: 'bypass 只能是 true 或 false' });
        const by = !body.bypass && collabList().find((c) => c.state === 'active' && c.bypass && c.members.some((m) => m.sessionId === sid));
        if (by) return send(res, 409, { ok: false, error: '它在合作 #' + by.id + ' 裡，那個合作設定成全部不問：先結束合作才能換回來' });
        channels.freshModes(mc);
        const same = channels.bypasses(mc) === body.bypass && (channels.effectiveMode(mc) === 'bypassPermissions') === body.bypass;
        const r = same ? { ok: true, now: !channels.modeUntilDone(mc) } : channels.setBypass(sid, body.bypass);
        // at work: it takes back "without asking" at once, and says so in a moment
        for (let k = 0; r.ok && !r.now && !body.bypass && k < 30; k++) { if (!channels.modeUntilDone(mc)) r.now = true; else await new Promise((f) => setTimeout(f, 50)); }
        fresh();
        // mode: the one it is changed to, as worked out now (the page's list may be a few seconds old); unsaved: not on the disk yet
        return send(res, r.ok ? 200 : 409, r.ok ? Object.assign({}, r, { mode: channels.effectiveMode(mc), unsaved: channels.saveOwed }) : r);
      }
      // A board conversation's model and effort, from its next message on (lib/chat.js setModel).
      if (p === '/api/model') {
        // A turn provider's model is not Claude's to set (2026-12-11): Copilot chooses
        // its own (the free plan auto-selects) and Codex/Gemini model names are not the Claude names this
        // route validates, so it is refused with the reason instead of storing a name that then
        // either does nothing or breaks the next turn's argv.
        const mc = channels.get(sid);
        if (mc && isTurnProvider(mc.provider)) return send(res, 409, { ok: false, error: PROVIDER_WORD[mc.provider] + ' 對話的模型由它自己決定，看板這裡不能換' });
        const model = body.model === undefined ? undefined : String(body.model), effort = body.effort === undefined ? undefined : String(body.effort);
        if (model !== undefined && !/^(|fable|opus|sonnet|haiku|claude-[a-z0-9.-]{1,40})$/.test(model)) return send(res, 400, { ok: false, error: '模型只能是 fable、opus、sonnet、haiku，或留空用預設' });
        if (effort !== undefined && !/^(|low|medium|high|xhigh|max)$/.test(effort)) return send(res, 400, { ok: false, error: 'effort 只能是 low、medium、high、xhigh、max，或留空用預設' });
        const r = channels.setModel ? channels.setModel(sid, model, effort) : { ok: false, error: 'not supported' };
        fresh();
        return send(res, r.ok ? 200 : r.error === 'no such channel' ? 404 : 409, r.error === '它還在執行' ? { ok: false, error: '它這一輪還在跑，等它做完或先停止再換' } : r);
      }
      // The default model and effort of new conversations - Claude Code's own (~/.claude/settings.json), so a terminal's
      // `claude` gets it too (asked 2026-11-26: "我改這邊同步也要改預設，不然就要問我" -> asked each time, kept there).
      // The effort goes under modelSettings.<model>: Claude Code 2.1.332 uses the top-level effortLevel only for some older
      // models (measured: with "effortLevel": "high" there, Opus 5.5 and Sonnet 5.5 ran on medium; under modelSettings, high).
      if (p === '/api/app/ticket') return send(res, 200, { ok: true, ticket: appTickets.make() });   // for the home-screen app's start address
      if (p === '/api/model/default') {
        if (body.model !== undefined && !/^(fable|opus|sonnet|haiku)$/.test(String(body.model))) return send(res, 400, { ok: false, error: '模型只能是 fable、opus、sonnet、haiku' });
        if (body.effort !== undefined && !/^(low|medium|high|xhigh|max)$/.test(String(body.effort))) return send(res, 400, { ok: false, error: 'effort 只能是 low、medium、high、xhigh、max' });
        const r = ModelDefault.set({ model: body.model, effort: body.effort, seen: typeof body.seen === 'string' ? body.seen : '' });
        return send(res, r.ok ? 200 : 409, r);
      }
      if (p === '/api/auto') {
        const cur = Object.assign({}, config.value('auto', {}));
        for (const k of ['cbm', 'update', 'harness']) if (typeof body[k] === 'boolean') cur[k] = body[k];
        if (body.updateAt !== undefined) { if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(body.updateAt))) return send(res, 400, { ok: false, error: '時間要寫成 09:00 這樣' }); cur.updateAt = String(body.updateAt); }
        config.setValue('auto', cur);
        return send(res, 200, { ok: true, settings: auto ? auto.settings() : cur });
      }
      if (p === '/api/rooms/reindex') {
        if (!isOn('cbm')) return send(res, 409, { ok: false, error: 'cbm-guard 的整合是關著的' });
        const k = cbmCache.get(String(body.cwd || ''));
        const fix = k && k.result && k.result.fixes.find((x) => x.includes('/' + String(body.repo || '') + '"'));
        if (!fix) return send(res, 404, { ok: false, error: '這個 repo 沒有待重建的索引（請先等檢查跑完）' });
        const r = await (deps.rebuildIndex || Rooms.rebuildIndex)(fix);
        if (r.ok) { cbmCache.set(String(body.cwd), { checking: true, started: false }); cbmNext(); }
        return send(res, r.ok ? 200 : 500, r);
      }
      if (p === '/api/file/ticket') {
        const { abs, status, error } = F.toSend(body.path); if (status === 403) return send(res, status, { error });
        const kind = abs ? F.kindOf(abs) : '';
        const site = !!abs && /\.html?$/i.test(abs);   // a web page: served with what sits beside it (see /api/view)
        if (!abs || (kind !== 'pdf' && kind !== 'office' && !site)) return send(res, 404, { error: '找不到這個 PDF、Office 或網頁檔案' });
        const now = Date.now();
        for (const [k, v] of viewTickets) if (v.exp < now) viewTickets.delete(k);
        // too many: the oldest go, not all (a page being read keeps loading with its own)
        for (const k of viewTickets.keys()) { if (viewTickets.size <= 200) break; viewTickets.delete(k); }
        const id = crypto.randomBytes(18).toString('hex');
        if (site) {
          // the real, long name, as the files under it are compared by (realpathSync.native: no 8.3 names, no subst drive)
          const dir = path.dirname(abs); let dirReal = dir; try { dirReal = fs.realpathSync.native(dir); } catch (e) {}
          viewTickets.set(id, { abs, site: true, dir, dirReal, name: path.basename(abs), exp: now + 60 * 60000, from: clientAddr(req) });   // an hour: a page keeps loading its pictures while it is read
          return send(res, 200, { ok: true, url: '/api/view/' + id + '/' + encodeURIComponent(path.basename(abs)) });
        }
        const name = kind === 'office' ? path.basename(abs).replace(/\.[^.]+$/, '') + '.pdf' : path.basename(abs);
        let ino = ''; try { ino = String(fs.statSync(fs.realpathSync.native(abs), { bigint: true }).ino); } catch (e) {}   // the file it is for (see /api/view)
        viewTickets.set(id, { abs, office: kind === 'office', name, exp: now + 10 * 60000, from: clientAddr(req), ino });
        return send(res, 200, { ok: true, url: '/api/view/' + id + '/' + encodeURIComponent(name) });
      }
      if (p === '/api/stop') { const ok = channels.stop(sid); fresh(); return send(res, 200, { ok }); }
      // What is typed in a board conversation's box and not sent, kept so that leaving does not lose it (lib/chat.js setDraft)
      // pictures and files a page holds for it, not sent (lib/chat.js setHeld)
      if (p === '/api/held') { const ok = channels.setHeld ? channels.setHeld(sid, body.page, body.n) : false; if (ok) fresh(); return send(res, 200, { ok }); }
      // put aside from its box with Ctrl+S (lib/chat.js setStash)
      if (p === '/api/stash') { if (typeof body.text !== 'string') return send(res, 400, { ok: false, error: '要給 text' }); const ok = channels.setStash ? channels.setStash(sid, body.text) : false; if (ok) fresh(); return send(res, ok ? 200 : 404, ok ? { ok } : { ok, error: channels.get(sid) ? '太長，看板存不下' : '找不到這個對話' }); }
      if (p === '/api/draft') { if (typeof body.text !== 'string') return send(res, 400, { ok: false, error: '要給 text' }); const ok = channels.setDraft ? channels.setDraft(sid, body.text, { page: body.page, n: body.n, same: body.same === true }) : false; if (ok) fresh(); return send(res, ok ? 200 : 404, { ok, draft: ok ? (channels.get(sid) || {}).draft || '' : undefined }); }
      if (p === '/api/close-empty') { const ok = channels.removeIfEmpty ? channels.removeIfEmpty(sid) : false; if (ok) fresh(); return send(res, 200, { ok }); }

      if (p === '/api/seen') { channels.seen(sid); notices.seen(sid); fresh(); return send(res, 200, { ok: true }); }
      if (p === '/api/pick-folder') return send(res, 200, { path: await pickFolder() });
      // 「這次不再提示」 and back (lib/machine.js)
      if (p === '/api/machine/mute') { if (!['ram', 'cpu'].includes(body.k) || typeof body.on !== 'boolean') return send(res, 400, { ok: false, error: '要指定記憶體或 CPU' }); return send(res, 200, { ok: machine.mute(body.k, body.on), now: machine.now() }); }
      if (p === '/api/notices/dismiss') return send(res, 200, { ok: notices.closeId(body.id, 'dismissed') });
      if (p === '/api/notices/clear-closed') return send(res, 200, { ok: true, removed: notices.clearClosed() });
      // You opened this session on the page: "finished, have a look" is over.
      if (p === '/api/notices/seen-session') return send(res, 200, { ok: true, closed: notices.seen(sid) });
      if (p === '/api/budget') {
        const m = Number(body.monthly), w = body.warnPct === undefined ? Budget.DEFAULTS.warnPct : Number(body.warnPct);
        if (!Number.isFinite(m) || m < 0 || m > 1000000) return send(res, 400, { ok: false, error: '預算要是 0 以上的數字（0 表示不設預算）' });
        if (!Number.isFinite(w) || w < 10 || w > 99) return send(res, 400, { ok: false, error: '警示門檻要在 10 到 99 之間' });
        const next = Budget.clean({ monthly: m, warnPct: w });
        config.setValue('budget', next);
        config.setValue('budgetState', null);   // a new budget: what was said about the old one no longer counts
        notices.closeKind('budget', 'budget changed');
        budgetCheck();
        return send(res, 200, { ok: true, settings: next });
      }
      // A copy of a conversation, on the board: it starts from what the original holds now and goes its own way; the
      // original is not touched (Claude Code's --fork-session, see lib/chat.js _start).
      // A message of a board conversation edited and sent again: the conversation is carried on from just before that
      // message in the same conversation - same id, name, cost so far and collaborations - as /rewind in a terminal does
      // (2026-11-28: it used to go on as a new conversation, and the page showed it empty, its cost from 0 and a
      // collaboration's notice sent again). What came after that point stays in the transcript as a branch the page
      // leaves out (c.rewinds, lib/history.js hide). Only the very first message goes on as a new conversation: there is
      // nothing before it to carry on from. A turn in progress is stopped first.
      if (p === '/api/rewind') {
        const c = channels.get(sid);
        if (!c) return send(res, 400, { ok: false, error: '只有看板裡的對話可以編輯重送' });
        const text = typeof body.text === 'string' ? body.text : '';
        // pics: which of its pictures go along (the block each is in, as /api/messages says: imgAt)
        const keep = Array.isArray(body.pics) ? [...new Set(body.pics)].filter((i) => Number.isInteger(i) && i >= 0) : [];
        if (keep.length > 8) return send(res, 400, { ok: false, error: '一則最多 8 張圖，這則留了 ' + keep.length + ' 張，請拿掉幾張' });
        if (!text.trim() && !keep.length) return send(res, 400, { ok: false, error: '改好的訊息是空的' });
        // a member of collaborations under way: told of one again when its notice was in the part gone back from
        const inCollabs = collabList().filter((x) => x.state === 'active' && x.members.some((m) => m.sessionId === sid)), tag = (x) => '【合作 #' + x.id + '】';
        // A Codex/Copilot/Gemini conversation has no Claude transcript (2026-12-22: it was refused as "還沒有紀錄"). Codex can
        // go back: the turn that carries the edited words first cuts its thread before the edited message's turn
        // (thread/revert, lib/chat.js), and only then is the board's log cut the same way - a revert that fails, a stop or a
        // restart leaves the log whole. Copilot and Gemini have no way back: refused plainly (the page does not offer it there).
        // Antigravity (2026-12-28) cannot go back either, but it can branch: the turn that carries the edited words opens a
        // branch of its session cut just before the edited message (session/fork - or, for the first message of a session, a
        // new session), the conversation goes on in it and the log is cut then, by the same contract as Codex's (lib/chat.js).
        // A message with no branch point the board knows is refused with the reason (lib/antigravity.js editPoint).
        if (isTurnProvider(c.provider)) {
          const word = PROVIDER_WORD[c.provider], agy = c.provider === 'antigravity';
          if (c.provider !== 'codex' && !agy) return send(res, 400, { ok: false, error: word + ' 沒有退回到某一則的方法，這個對話不能編輯重送' });
          const log = Array.isArray(c.log) ? c.log : [], i = log.findIndex((x) => x && x.id === body.at && x.role === 'user');
          if (i < 0) return send(res, 400, { ok: false, error: '找不到這則訊息，可能已經太舊、不在看板的紀錄裡了' });
          if (!agy && (!log[i].turnId || !c.threadId)) return send(res, 400, { ok: false, error: '這則是看板開始記 Codex 回合編號之前送的，沒辦法退回到它，不能編輯重送' });
          if (agy) { const pt = Antigravity.editPoint(log[i], c.agySessionId); if (!pt.ok) return send(res, 400, { ok: false, error: pt.error }); }
          // its pictures: the files they were sent from (2026-12-24) - gone since: said before anything is stopped
          const files = keep.map((k) => (Array.isArray(log[i].files) ? log[i].files[k] : undefined));
          const off = (Array.isArray(log[i].files) ? log[i].files : []).filter((f, k) => !keep.includes(k));   // taken off: not attached again by a path in the words
          if (files.some((f) => !f || !require('fs').existsSync(f))) return send(res, 400, { ok: false, error: '這則訊息的圖已經不在了，沒有重來。把圖拿掉再送，或重新貼一次' });
          // one edit at a time: the one before has not gone back yet (its thread/revert waits for the next turn) - a second cut
          // now would go back to the wrong turn or lose what the first put aside (review 2026-12-22)
          if (rewinding.has(sid) || c.revertBefore || c._revertBusy) return send(res, 409, { ok: false, error: agy ? '上一次編輯還在處理中，等它送出後再改' : '上一次編輯還在退回中，等它送出後再改' });
          rewinding.add(sid);
          let still = false;
          try {
            const old = c.proc || c._recycling;
            channels.stop(sid);
            const gone = (ms) => new Promise((done) => { if (!old || old.exitCode != null || old.signalCode != null) return done(true); const t = setTimeout(() => done(false), ms); old.once('exit', () => { clearTimeout(t); done(true); }); });
            if (!(await gone(3000))) { try { old.kill('SIGKILL'); } catch (e) {} still = !(await gone(3000)); }
            if (channels.settled) await channels.settled(sid);
          } finally { rewinding.delete(sid); }
          if (still) return send(res, 409, { ok: false, error: '這個對話的上一輪停不下來，沒有重來。等一下再試' });
          if (channels.get(sid) !== c) return send(res, 409, { ok: false, error: '這個對話在停下來的時候被關掉了，沒有重來' });
          const j = (c.log || []).findIndex((x) => x && x.id === body.at);
          if (j < 0) return send(res, 409, { ok: false, error: '停下來的時候這則訊息已經不在紀錄裡了，沒有重來' });
          // something else started or queued while it stopped (a schedule, LINE, a collaboration): the edit would be taken
          // by that turn, or go back under it - refused, nothing changed (review 2026-12-22)
          // (c._proxy: one that is in its UserPromptSubmit hook still - neither started nor queued yet, and it would take
          // the branch point or the going back for its own; review 2026-12-28)
          if (c.proc || c._proxy || (Array.isArray(c.turnQueue) && c.turnQueue.length)) return send(res, 409, { ok: false, error: '停下來的時候這個對話又有別的訊息在跑，沒有重來。等它跑完再改' });
          // (Antigravity: where the branch is cut, read again now that the turn has stopped - and the session it is a step of)
          const pt = agy ? Antigravity.editPoint(c.log[j], c.agySessionId) : null;
          if (agy && !pt.ok) return send(res, 409, { ok: false, error: pt.error });
          c.revertBefore = agy ? { agyAt: pt.at, sid: String(c.agySessionId || ''), atId: c.log[j].id } : { turnId: c.log[j].turnId, atId: c.log[j].id };   // taken by the next turn only (lib/chat.js)
          // a collaboration's notice in the part gone back from (the edited message on): Codex forgets it with the revert, so it is
          // told again after the edited words, as a Claude conversation's edit does (Rewind.told; 2026-12-22: it was not)
          const again = inCollabs.filter((x) => (c.log || []).slice(j).some((e) => e && e.role === 'user' && typeof e.text === 'string' && e.text.startsWith('（看板自動送出）') && e.text.slice(0, 60).includes(tag(x))));   // the board's own notice only, as Rewind.told (boardSaid): words of yours quoting it are not it
          let r; try { r = channels.send(sid, text, undefined, '', undefined, { yours: true, imgFiles: files.length ? files : undefined, offFiles: off }); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 160) }; }
          if (r && r.ok === false) { c.revertBefore = undefined; fresh(); return send(res, 500, { ok: false, error: (r.error || '送不出去') + '。對話已停下，沒有重來' }); }
          for (const x of again) { const now = collabList().find((y) => y.id === x.id && y.state === 'active'), m = now && now.members.find((y) => y.sessionId === sid); if (m && !m.pending) channels.send(sid, Collab.briefText(now, m), undefined, '', undefined, { hand: true }); }   // (queued after the edit's turn; as it is now)
          fresh();
          // waitsRevert: sent, not done - Codex has yet to go back (Antigravity: to answer with the branch, or for a first
          // message - fresh - with a new session); the turn's own events say how it went (the page says so, by provider)
          return send(res, 200, Object.assign({ ok: true, sessionId: sid, inPlace: true, waitsRevert: true }, agy ? { provider: 'antigravity', fresh: pt.at === 'new' } : {}));
        }
        const file = S.findTranscript(sid, c.cwd, S.DEFAULTS.projectsDir);
        if (!file) return send(res, 400, { ok: false, error: '這個對話還沒有紀錄' });
        const rp = Rewind.resumePoint(file, body.at);
        if (!rp.ok) return send(res, 400, rp);
        const pics = keep.length ? require('./lib/history').picturesOf(file, body.at, keep) : [];
        if (!pics) return send(res, 400, { ok: false, error: '這則訊息的圖在紀錄裡讀不到，沒有重來' });
        // its process ended before the new one reads its transcript (it could still be writing to it). One at a time for
        // a conversation (pressed twice, the second would carry the same one on again), and it must still be there after
        // the wait (closed meanwhile: nothing to carry on)
        if (rewinding.has(sid)) return send(res, 409, { ok: false, error: '這個對話正在重來，等一下' });
        rewinding.add(sid);
        let still = false;
        try {
          const old = c.proc || c._recycling;
          channels.stop(sid);
          // ended, not merely asked to: what it writes after the part gone back from is measured would be shown as the new way
          // (asked to end and still there after 3 s: ended by force, then 3 s more)
          const gone = (ms) => new Promise((done) => { if (!old || old.exitCode != null || old.signalCode != null) return done(true); const t = setTimeout(() => done(false), ms); old.once('exit', () => { clearTimeout(t); done(true); }); });
          if (!(await gone(3000))) { try { old.kill('SIGKILL'); } catch (e) {} still = !(await gone(3000)); }
          if (channels.settled) await channels.settled(sid);   // what was still waiting in its queue is among what goes along
        } finally { rewinding.delete(sid); }
        if (still) return send(res, 409, { ok: false, error: '這個對話的上一輪停不下來，沒有重來。等一下再試' });
        if (channels.get(sid) !== c) return send(res, 409, { ok: false, error: '這個對話在停下來的時候被關掉了，沒有重來' });
        if (rp.at) {
          let to = 0; try { to = fs.statSync(file).size; } catch (e) {}
          const cut = [rp.after, to], before = { rewindAt: c.rewindAt, rewindTo: c.rewindTo, rewinds: c.rewinds };
          c.rewindAt = rp.at; c.rewindTo = to; c.rewinds = Rewind.addRange(c.rewinds, cut);
          if (channels._save) channels._save();
          let r; try { r = channels.send(sid, text, pics.length ? pics : undefined, '', undefined, { yours: true }); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 160) }; }
          if (r && r.ok === false) { c.rewindAt = before.rewindAt; c.rewindTo = before.rewindTo; c.rewinds = before.rewinds; if (channels._save) channels._save(); fresh(); return send(res, 500, { ok: false, error: (r.error || '送不出去') + '。對話已停下，沒有重來' }); }
          // a collaboration's notice that was in the part gone back from: told again (one from before a compaction, or
          // never cut away, is not - it used to be sent at every edit, the notice being out of reach of the walk back)
          const again = Rewind.told(file, rp.after, to, inCollabs.map(tag));
          for (const x of inCollabs) if (again.includes(tag(x))) { const now = collabList().find((y) => y.id === x.id && y.state === 'active'), m = now && now.members.find((y) => y.sessionId === sid); if (m && !m.pending) channels.send(sid, Collab.briefText(now, m), undefined, '', undefined, { hand: true }); }   // (as it is now: it may have changed while the turn was stopped)
          fresh();
          return send(res, 200, { ok: true, sessionId: sid, inPlace: true });
        }
        const n = channels.create(c.cwd, crypto.randomUUID());
        // the first message edited - nothing before it to carry on from: a new conversation. Its settings go with it, not its
        // title (that comes from the new words); what you ran with "!" and had not sent yet goes with the new words (send()
        // puts it in front of them)
        for (const k of ['model', 'effort', 'agent', 'skipPermissions', 'stash']) if (c[k]) n[k] = c[k];
        if (Array.isArray(c.shellNotes) && c.shellNotes.length) { n.shellNotes = c.shellNotes.slice(); n.shellSeq = c.shellSeq; }
        if (Array.isArray(c.unsent) && c.unsent.length) n.unsent = c.unsent.slice();   // what Claude never took in goes along
        if (channels._save) channels._save();
        n.nameOf = sid;   // started under its name; everything else goes along once it has been sent
        let r; try { r = channels.send(n.sessionId, text, pics.length ? pics : undefined, '', undefined, { yours: true }); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 160) }; }
        if (r && r.ok === false) {
          n.unsent = []; channels.remove(n.sessionId);   // (the old one still has them, pictures and all)
          fresh();
          return send(res, 500, { ok: false, error: (r.error || '送不出去') + '。原本的對話已停下，還在清單上，沒有關掉' });
        }
        delete n.nameOf; carryOn(sid, n.sessionId);
        c.unsent = []; channels.remove(sid);   // (they went along: their pictures stay)
        // started afresh: told of its collaborations again, as a message of the board's own after yours
        for (const x of inCollabs) { const now = collabList().find((y) => y.id === x.id), m = now && now.members.find((y) => y.sessionId === n.sessionId); if (m && !m.pending) channels.send(n.sessionId, Collab.briefText(now, m), undefined, '', undefined, { hand: true }); }
        fresh();
        return send(res, 200, { ok: true, sessionId: n.sessionId, fromStart: true });
      }
      if (p === '/api/fork') {
        // A feature that is off unless switched on in the settings (showFork): the page then has no button for it, and the address refuses.
        if (config.value('showFork', false) !== true) return send(res, 403, { ok: false, error: '「開分身」已經在設定裡關閉。要用的話到設定頁打開' });
        const s = find(sid);
        if (!s) return send(res, 404, { ok: false, error: '找不到這個 session' });
        if (!S.findTranscript(s.sessionId, s.cwd, S.DEFAULTS.projectsDir)) return send(res, 400, { ok: false, error: '它還沒有對話內容，沒有東西可以複製' });
        const c = channels.create(s.cwd, crypto.randomUUID());
        { const from = channels.get(s.sessionId); if (from && from.authTold) c.authTold = from.authTold.slice(); }   // (what it was told stands in the copy too: lib/chat.js _keptBlock)
        c.forkOf = s.sessionId; c.title = ('分身：' + S.ownTitle(s)).slice(0, 60);
        keepGroup(s.sessionId, c.sessionId);   // beside the one it was copied from
        if (channels._save) channels._save();
        fresh();
        return send(res, 200, { ok: true, sessionId: c.sessionId });
      }
      if (p === '/api/watchdog') {
        const next = watchSettings();
        for (const k of ['stuck', 'limitResume', 'errorRetry', 'modelSwitch']) if (typeof body[k] === 'boolean') next[k] = body[k];
        if (body.switchTo !== undefined) { const m = String(body.switchTo); if (!/^(opus|sonnet|haiku|fable|claude-[a-z0-9.-]{1,40})$/.test(m)) return send(res, 400, { ok: false, error: '換成哪個模型：opus、sonnet、haiku，或完整的模型名稱' }); next.switchTo = m; }
        if (body.stuckMinutes !== undefined) { const n = Number(body.stuckMinutes); if (!Number.isFinite(n) || n < 2 || n > 240) return send(res, 400, { ok: false, error: '分鐘數要在 2 到 240 之間' }); next.stuckMinutes = Math.round(n); }
        config.setValue('watchdog', next);
        return send(res, 200, { ok: true, settings: next });
      }
      if (p === '/api/config') {
        // Every value that can be checked is checked before anything is saved or switched: one wrong value leaves every
        // setting as it was. (Switching autostart, keep-alive or remote access can still fail on its own, after the
        // values before it were saved - those are actions on the system, not values that can be checked first.)
        const given = Object.keys(PREFS).filter((k) => Object.prototype.hasOwnProperty.call(body, k));
        const wrong = given.find((k) => !PREFS[k].ok(body[k]));
        if (wrong) return send(res, 400, { ok: false, error: wrong + '：' + PREFS[wrong].why });
        for (const k of ['textSize', 'textSizeTouch']) if (body[k] !== undefined && !TEXT_SIZES.includes(Number(body[k]))) return send(res, 400, { ok: false, error: '字級只能是 ' + TEXT_SIZES.join('、') });
        if (body.autoHideDays !== undefined) { const n = Number(body.autoHideDays); if (!Number.isInteger(n) || n < 0 || n > 365) return send(res, 400, { ok: false, error: '天數要是 0 到 365 的整數（0 表示不自動隱藏）' }); }
        const patch = {};
        for (const k of ['pickerStartDir', 'autoRestore', 'autoContinue']) if (Object.prototype.hasOwnProperty.call(body, k)) patch[k] = body[k];
        const r = config.save(patch);
        if (r.ok && typeof body.autoStart === 'boolean') {
          const a = autostart.set(body.autoStart, path.join(__dirname, 'scripts', 'start.js'));
          if (!a.ok) return send(res, 500, a);
        }
        if (r.ok && typeof body.keepAlive === 'boolean') {
          require('./lib/keepalive').forgetNew();   // (set by you from here on: a new install's default is not applied over it)
          const k = Keepalive.set(body.keepAlive, path.join(__dirname, 'scripts', 'start.js')); setupForget();
          if (!k.ok) return send(res, 500, k);
        }
        if (r.ok && typeof body.showFork === 'boolean') config.setValue('showFork', body.showFork);
        if (r.ok && typeof body.remoteTailscale === 'boolean') {
          const x = await server.setRemote(body.remoteTailscale);
          if (!x.ok) return send(res, 400, { ok: false, error: x.error });
          config.setValue('remoteTailscale', body.remoteTailscale);
        }
        // (the values below were checked at the top of this handler)
        for (const k of ['textSize', 'textSizeTouch']) if (r.ok && body[k] !== undefined) config.setValue(k, Number(body[k]));
        // (對外連線's 版本與更新 switched either way: what was asked of GitHub - or not asked - is asked again on the next round:
        // switched off and on the same day, the check from before stood - review 2026-12-02)
        if (r.ok && auto && given.some((k) => (k === 'outbound' || k === 'outboundUpdates') && config.value(k, true) !== body[k])) { auto.recheck(); if (!deps.noTimers) setTimeout(() => { if (leading()) auto.tick().catch(() => {}); }, 300); }
        if (r.ok && given.length) { for (const k of given) config.setValue(k, body[k]); fresh(); if (given.includes('machineAlert')) { try { machine.tick(); } catch (e) {} } }   // (off and on again within five seconds counts as both)
        // Converted hooks switched off: the generated configs go now, not at
        // each provider's next sync (2026-12-12) - the page says they are
        // disabled, and a terminal opened meanwhile must not still run them.
        // A removal that fails is said in the answer, not swallowed.
        let hooksOff = null;
        if (r.ok && body.portabilityHooks === false && channels.disablePortabilityHooks) {
          try { hooksOff = channels.disablePortabilityHooks(); }
          catch (e) { hooksOff = { removed: [], kept: [], errors: [String((e && e.message) || e).slice(0, 120)] }; }
        }
        // another country's calendar: gone by from now on, and fetched now (not waited for)
        if (r.ok && (given.includes('whisperModel') || given.includes('whisperPrecision') || (given.includes('voiceEngine') && body.voiceEngine !== 'local'))) whisper.stop();
        else if (r.ok && given.includes('whisperIdleMin') && whisper.status().state === 'ready') whisper.touch();
        if (r.ok && given.includes('workdayCountry')) { Workdays.setCountry(body.workdayCountry); if (!deps.calFetch && outOn('outboundHolidays')) Workdays.refresh().catch(() => {}); }
        if (r.ok && body.autoHideDays !== undefined) { config.setValue('autoHideDays', Number(body.autoHideDays)); fresh(); }
        // Notifications: the setting, and the address scheme a click on one goes through.
        if (r.ok && typeof body.notify === 'boolean') {
          config.setValue('notify', body.notify);
          const n = body.notify ? Notify.register(__dirname) : Notify.unregister(); setupForget();
          if (!n.ok) return send(res, 500, n);
        }
        return send(res, r.ok ? 200 : 400, Object.assign(r, { prefs: prefs(), autoStart: autostart.isOn(), notify: config.value('notify', true) !== false, notifyClick: clickSet(), ...(hooksOff ? { hooksOff } : {}) }));
      }
      if (p.startsWith('/api/inbox/')) {
        if (!inbox) return send(res, 404, { ok: false, error: '收件功能沒有啟用' });
        const id = typeof body.id === 'string' ? body.id : '';
        if (p === '/api/inbox/poll') { const r = await inbox.poll(SOURCES_OK.includes(body.source) ? body.source : undefined); return send(res, 200, Object.assign({ ok: true }, r)); }
        if (p === '/api/inbox/assign') {
          const at = await folderFrom(body.folder), folder = at.path; if (!at.ok) return send(res, 400, at);
          return send(res, 200, { ok: inbox.inbox.assign(id, folder ? path.resolve(folder) : ''), folder: folder ? path.resolve(folder) : '' });
        }
        if (p === '/api/inbox/done') return send(res, 200, { ok: inbox.inbox.setDone(id, body.done !== false) });
        if (p === '/api/inbox/route') {
          const at = await folderFrom(body.root_folder), rf = at.path; if (!at.ok) return send(res, 400, at);
          const r = inbox.inbox.saveRoute(Object.assign({}, body, { root_folder: rf ? path.resolve(rf) : '' }));
          return send(res, r.ok ? 200 : 400, r);
        }
        if (p === '/api/inbox/route/delete') return send(res, 200, { ok: inbox.inbox.deleteRoute(body.routeId) });
        if (p === '/api/inbox/settings') { const r = inbox.saveSettings(body || {}); return send(res, r.ok ? 200 : 400, r); }
        // a source's connection taken away (「刪除連接」) or made again (Teams; Gmail has its sign-in, Slack its token)
        if (p === '/api/inbox/source') { const id = String(body.source || ''); const r = body.connect === true ? inbox.connect(id) : inbox.disconnect(id); return send(res, r.ok ? 200 : 400, r); }
        if (p === '/api/inbox/gmail/connect') {
          try { return send(res, 200, Object.assign({ ok: true }, await inbox.startGmailConnect())); }
          catch (e) { return send(res, 400, { ok: false, error: String(e.message || e).slice(0, 200) }); }
        }
        // The same text without starting anything: to copy into a session that is already open.
        if (p === '/api/inbox/text') {
          const t = inbox.inbox.thread(id);
          if (!t) return send(res, 404, { ok: false, error: '找不到這串訊息' });
          const x = await handOver(inbox, t, pickedIds(body));
          return send(res, x.ok ? 200 : 400, x);
        }
        // A conversation about a thread, on the board, in the thread's folder. Nothing is sent: the text goes to the input box.
        if (p === '/api/inbox/open') {
          const t = inbox.inbox.thread(id);
          if (!t) return send(res, 404, { ok: false, error: '找不到這串訊息' });
          if (!t.root_folder || !isDir(t.root_folder)) return send(res, 400, { ok: false, error: '這串訊息還沒有分派到資料夾（或資料夾已經不存在）' });
          const x = await handOver(inbox, t, pickedIds(body));
          if (!x.ok) return send(res, 400, x);
          const c = channels.create(t.root_folder, undefined, { provider: queueProvider().provider });   // (the queue's, as a new conversation from the page - 2026-12-22)
          fresh();
          return send(res, 200, { ok: true, sessionId: c.sessionId, text: x.text, count: x.count, left: x.left, signatures: x.signatures, attachments: x.attachments, attachError: x.attachError, images: x.images });
        }
        return send(res, 404, { error: 'not found' });
      }
      // waiting pictures drawn by Claude: asked for, taken (then they are the ones shown), or not
      if (p === '/api/loaddraw') {
        const r = body.do === 'draw' ? loadDraw.draw(body.ref, body.image && typeof body.image === 'object' ? { mime: String(body.image.mime || ''), data: body.image.data } : null) : body.do === 'use' ? loadDraw.use() : body.do === 'drop' ? loadDraw.drop() : { ok: false, error: '不認得的動作' };
        if (r.ok && body.do === 'use') config.setValue('loadIcon', 'mine');
        return send(res, r.ok ? 200 : 400, Object.assign({}, loadDraw.state(), r));
      }
      if (p === '/api/daily') { const r = daily.make(String(body.date || '')); return send(res, r.ok ? 200 : 409, r); }
      // a link to localhost, pressed on another device: that port of this computer is passed on to it
      // the board's https address in your tailnet, set up here (lib/remote.js serveHttps): what a phone needs
      // (failed: looked again next time, what there was kept meanwhile - not hidden for a minute)
      if (p === '/api/remote/https') { const r = await (deps.serveHttps || Remote.serveHttps)(port); served = r.ok ? { at: Date.now(), url: r.url } : { at: 0, url: served.url }; return send(res, r.ok ? 200 : 409, r); }
      if (p === '/api/localweb') {
        if (isLocal(req)) return send(res, 400, { ok: false, error: '就在這台電腦上，直接開就好' });
        const r = await server.localWeb.open(body.port, body.secure === true);
        return send(res, r.ok ? 200 : 409, r);
      }
      // the switch of 每天上班統整: the first time its schedule is made (Monday to Friday, 09:30), after that switched on and off -
      // with the time you gave it
      if (p === '/api/digest') {
        if (typeof body.on !== 'boolean') return send(res, 400, { ok: false, error: '要給 on' });
        if (body.on && !lineUp()) return send(res, 409, { ok: false, error: 'LINE 還沒有接通。先用 /session-board:line 接好' });
        const d = ownDigest();
        if (d) schedules.setEnabled(d.id, body.on);
        else if (body.on) { const c = Sched.clean({ target: 'digest', kind: 'weekly', days: [1, 2, 3, 4, 5], at: '09:30' }, isDir); schedules.save(c.value); }
        const now = ownDigest(); return send(res, 200, { ok: true, on: !!(now && now.enabled), schedule: now });
      }
      if (p === '/api/schedule/save') {
        // "After the limit resets": the reset time as it stands now, a minute after, as a one-off. (What goal2's
        // delaylocal does - but kept by the board, so Claude Code does not have to stay open until then.)
        if (body.kind === 'reset') {
          const w = waitFor(quotaFileFor(accounts.envFor().configDir)); if (w.error) return send(res, 400, { ok: false, error: w.error });
          const t = new Date(w.at + 60000), pad = (n) => String(n).padStart(2, '0');
          body = Object.assign({}, body, { kind: 'once', date: t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()), at: pad(t.getHours()) + ':' + pad(t.getMinutes()) });
        }
        if (body && body.target !== 'session' && body.cwd) { const at = await folderFrom(body.cwd); if (!at.ok) return send(res, 400, at); body.cwd = at.path; }
        const c = Sched.clean(body, isDir);
        if (!c.ok) return send(res, 400, { ok: false, error: c.error });
        if (c.value.target === 'digest') { const d = ownDigest(); if (!d || Number(body.id) !== d.id) return send(res, 400, { ok: false, error: '每天上班統整在收件頁打開，這裡只改它的時間' }); }
        else if (body.id && (schedules.get(body.id) || {}).target === 'digest') return send(res, 400, { ok: false, error: '每天上班統整不能改成別的排程' });
        // (closed since: the title kept with it stays)
        if (c.value.target === 'session') { const was = body.id ? schedules.get(body.id) : null; c.value.sessionTitle = titleSent(c.value.sessionId, c.value.sessionTitle) || (was && was.sessionId === c.value.sessionId ? was.sessionTitle : ''); }
        if (c.value.target === 'goal' && (!isOn('goal2') || !(await goal2.list()).installed)) return send(res, 400, { ok: false, error: '這台電腦沒有裝 goal2，不能交辦 goal' });
        if (c.value.agent && !channels.roles(c.value.cwd).some((r) => r.name === c.value.agent)) return send(res, 400, { ok: false, error: '這個資料夾沒有「' + c.value.agent + '」這個角色' });
        return send(res, 200, { ok: true, id: schedules.save(c.value, body.id) });
      }
      // the countries there are working-day calendars for (lib/workdays.js), for the settings
      // (假日行事曆 off: the list kept here, not asked for - review 2026-12-02: opening the settings asked date.nager.at)
      if (p === '/api/workdays/countries') return send(res, 200, { countries: await Workdays.countries(!outOn('outboundHolidays') ? { fetch: async () => { throw new Error('對外連線關著'); } } : deps.calFetch ? { fetch: deps.calFetch } : {}), country: Workdays.country() });
      // A schedule's own rule (lib/rule.js): said in words and turned into a rule by Claude (lib/ruleparse.js), or typed;
      // either way checked here, with its next runs - what you look at before saving it. Working days go by the calendar
      // of the country chosen in the settings (lib/workdays.js): fetched now if this year's or next year's is missing.
      if (p === '/api/schedule/rule') {
        let raw = body.rule && typeof body.rule === 'object' ? body.rule : null;
        if (!raw && typeof body.text === 'string' && body.text.trim()) {
          const a = await (deps.ruleAsk || RuleParse.ask)(body.text.trim());
          if (!a.ok) return send(res, 200, { ok: false, error: a.error });
          raw = Object.assign({}, a.rule, { text: body.text.trim() });
        }
        if (!raw) return send(res, 400, { ok: false, error: '請用一句話描述，或填規則' });
        const c = Rule.check(raw);
        if (!c.ok) return send(res, 200, { ok: false, error: c.error, rule: raw });
        if (Rule.guessedYears(c.rule).length && outOn('outboundHolidays')) { try { await Workdays.refresh(deps.calFetch ? { fetch: deps.calFetch } : {}); } catch (e) {} }
        // counted as its runs will be once saved (lib/schedule.js save and nextRun): the weeks and months from when the
        // schedule was made (review 2026-11-20: "every 2 weeks" previewed from now differed when edited), and a count from
        // this save when the rule changes, where it was when it does not (lib/rule.js stamp)
        const now = Date.now(), old = body.id ? schedules.get(body.id) : null, made = (old && (old.createdAt || old.updatedAt)) || now;
        const next = Rule.upcoming(Rule.stamp(c.rule, old && old.kind === 'custom' ? old.rule : null, now), now, made, 5);
        return send(res, 200, { ok: true, rule: c.rule, next, guessed: Rule.guessedYears(c.rule, now, next.map((x) => x.at)), country: Workdays.country() });
      }
      if (p === '/api/schedule/toggle') return send(res, 200, { ok: schedules.setEnabled(body.id, body.enabled === true) });
      if (p === '/api/schedule/delete') return send(res, 200, { ok: schedules.remove(body.id) });
      if (p === '/api/schedule/run') {
        const s = schedules.get(body.id);
        if (!s || !runner) return send(res, 404, { ok: false, error: '找不到這筆排程' });
        const now = Date.now(); const r = await runner.fire(s, now, now, '', true);
        fresh();
        return send(res, 200, r.ok ? { ok: true, sessionId: r.sessionId, status: r.status } : { ok: false, error: r.error || '沒有執行成功' });
      }
      if (p === '/api/schedule/notice') { if (!runner) return send(res, 404, { ok: false, error: '排程沒有在執行' }); const r = await runner.act(body.id, String(body.action || '')); fresh(); return send(res, 200, r); }
      // A name for a session, kept by the board above every other title; empty = back to the automatic one. A board
      // conversation is also told /rename, so Claude Code (and the terminal's resume list) has the name too - but not one
      // with a fixed name: the others in its collaboration reach it by that.
      if (p === '/api/rename') {
        const sid = String(body.sessionId || '');
        if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sid)) return send(res, 400, { ok: false, error: '缺 session id' });
        if (typeof body.name !== 'string') return send(res, 400, { ok: false, error: '名字要是文字' });
        const name = body.name.replace(/\s+/g, ' ').trim().slice(0, 120);
        const t = Object.assign({}, customTitles());
        delete t[sid]; if (name) t[sid] = name;
        const keys = Object.keys(t); for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete t[k];
        config.setValue('customTitles', t); fresh();
        let synced = false;
        if (channels.get(sid) && name && !codeOf(sid)) { const r = channels.send(sid, '/rename ' + name, undefined, '', undefined, { hand: true }); synced = !(r && r.ok === false); }
        return send(res, 200, { ok: true, name, synced });
      }
      if (p === '/api/hide') {
        // {clear: true} brings every hidden session back; otherwise one session is hidden or shown.
        if (body.clear === true) { setHidden([]); fresh(); return send(res, 200, { ok: true, hidden: 0 }); }
        if (!/^[0-9a-f-]{8,64}$/i.test(sid)) return send(res, 400, { ok: false, error: '沒有指定 session' });
        const cur = hiddenList().filter((x) => x !== sid);
        if (body.hidden === true) cur.push(sid);
        // Put back on the list: the days of quiet are counted from now, so that it does not hide itself again at once.
        else { const t = Object.assign({}, config.value('shownAt', {})); delete t[sid]; t[sid] = Date.now(); const keys = Object.keys(t); for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete t[k]; config.setValue('shownAt', t); }
        setHidden(cur.slice(-500));
        fresh();
        return send(res, 200, { ok: true, hidden: cur.length });
      }
      // 「算交付檔」「不是交付檔」 pressed on a file: kept, and above what the conversation said
      if (p === '/api/delivered') {
        const s = find(sid); if (!s) return send(res, 404, { ok: false, error: '找不到這個對話' });
        if (typeof body.on !== 'boolean' || typeof body.path !== 'string') return send(res, 400, { ok: false, error: '要說哪個檔、算不算交付檔（path、on: true / false）' });
        const f = path.isAbsolute(body.path) ? F.check([body.path], s.cwd)[0] : null;
        if (!f) return send(res, 404, { ok: false, error: '這個檔案現在不在了' });
        handed.mark(sid, f.abs, body.on);
        return send(res, 200, { ok: true, on: body.on });
      }
      // the groups on the left: one change at a time (lib/groups.js change), the whole of them back
      if (p === '/api/groups') {
        const r = Groups.change(config.value('sideGroups', null), body);
        if (!r.ok) return send(res, r.status, { ok: false, error: r.error });
        config.setValue('sideGroups', r.state); fresh();
        return send(res, 200, { ok: true, groups: r.state.groups, ids: r.ids });
      }
      if (p === '/api/pin') {
        // one conversation pinned (first in the list) or not; at most 200 kept, the newest
        if (!/^[0-9a-f-]{8,64}$/i.test(sid)) return send(res, 400, { ok: false, error: '沒有指定 session' });
        // (only one the board has: an id of the right look that is no session would take one of the 200 places)
        if (body.pinned === true && !cache.list.some((x) => x.sessionId === sid) && !channels.get(sid)) return send(res, 404, { ok: false, error: '找不到這個對話' });
        if (typeof body.pinned !== 'boolean') return send(res, 400, { ok: false, error: '要說釘選還是取消（pinned: true / false）' });   // (left out is not taken as off)
        // numbered by the page (page, n): one older than the last taken from that page for this conversation came late - a
        // newer choice is in, so it is skipped (the page gave it up and asked again)
        if (typeof body.page === 'string' && /^[0-9a-z]{1,16}$/i.test(body.page) && Number.isSafeInteger(body.n) && body.n > 0) {
          const k = body.page + ' ' + sid, now = Date.now();
          for (const [key, v] of pinSeen) { if (now - v.at < PIN_KEEP) break; pinSeen.delete(key); }   // (in order of last use: the oldest first)
          const last = pinSeen.get(k);
          if (last && body.n <= last.n) return send(res, 200, { ok: true, stale: true, pinned: pinnedList().includes(sid) });
          pinSeen.delete(k); pinSeen.set(k, { n: body.n, at: now });
        }
        const cur = pinnedList().filter((x) => x !== sid);
        if (body.pinned === true) cur.push(sid);
        config.setValue('pinnedSessions', cur.slice(-200));
        fresh();
        return send(res, 200, { ok: true, pinned: body.pinned === true, count: Math.min(cur.length, 200) });
      }
      // Which ids written in a page are conversations on this computer (for the "carry on" buttons beside them).
      if (p === '/api/past/which') {
        const found = Past.which(S.DEFAULTS.projectsDir, Array.isArray(body.ids) ? body.ids : []);
        const open = new Set(sessions().map((s) => s.sessionId));
        // and its name, as the board and Claude Code call it (for a name written in a page: index.html NAME_END)
        for (const v of Object.values(found)) { v.open = open.has(v.sessionId); try { v.name = Codes.kept(config.value, v.sessionId, config.setValue) || Codes.fixed(v.sessionId, v.cwd) || ''; } catch (e) { v.name = ''; } }
        return send(res, 200, { ok: true, found });
      }
      // Open a conversation that is not open now: in a terminal window, or on the board.
      if (p === '/api/past/open') {
        const d = Past.find(S.DEFAULTS.projectsDir, sid);
        if (!d) return send(res, 404, { ok: false, error: '找不到這個對話的紀錄' });
        if (sessions().some((s) => s.sessionId === sid)) return send(res, 409, { ok: false, error: '它已經開著了' });
        if (!isDir(d.cwd)) return send(res, 400, { ok: false, error: '它的資料夾已經不存在：' + d.cwd });
        if (body.to === 'board') { const c = channels.create(d.cwd, sid); c.title = d.title; if (keeper) keeper.forget([sid]); }
        else {
          const known = keeper && keeper.get(sid);
          openTerminal(terminalArgs(sid, d.cwd, true, known ? known.command : keeper ? keeper.defaultCommand(d.cwd) : 'claude', undefined, '', naming(sid)));
          if (keeper) keeper.markRestoring(sid);
        }
        fresh();
        return send(res, 200, { ok: true });
      }
      // End a terminal session from the board: its process, then its (now empty) window.
      if (p === '/api/end') {
        const s = find(sid);
        if (s && s.parked) return send(res, 409, { ok: false, error: '這個 session 是 Claude Code 的背景工作，視窗只是在看它；結束視窗裡的程序並不會停止那個工作，所以這裡不處理' });
        if (!s || s.owner !== 'terminal' || s.headless || !s.pid) return send(res, 404, { ok: false, error: '找不到這個終端機 session，或它不是在終端機視窗裡跑的' });
        // The pid about to be ended must, right now, be registered to this very session.
        const reg = S.readRegistry(S.DEFAULTS.sessionsDir).find((r) => r.sessionId === sid && r.pid === s.pid);
        if (!reg) return send(res, 409, { ok: false, error: '這個 session 剛剛變動了，分不出哪個程序是它的，所以沒有結束任何東西' });
        const win = await focusWindow(s.titleCandidates, 'find', s.pid);
        try { osKill(s.pid); } catch (e) {}
        for (let i = 0; i < 40 && S.pidAlive(s.pid); i++) await sleep(150);
        if (S.pidAlive(s.pid)) return send(res, 500, { ok: false, error: '那個程序沒有結束，請到它的視窗按兩次 Ctrl+C' });
        if (keeper) keeper.markClosed(sid, Date.now(), { cwd: s.cwd, title: s.title });
        fresh();
        let windowClosed = false, windowNote = '';
        if (win.state === 'hit' && win.hwnd) { const r = await closeWindow(win.hwnd); windowClosed = r.state === 'closed' && !r.stillOpen; if (!windowClosed) windowNote = leftNote(r); }
        else windowNote = win.state === 'ambiguous' ? '有兩個以上終端機視窗標題相同，分不出是哪一個，所以沒有關視窗，請自己關' : leftNote({ state: 'miss' });
        return send(res, 200, { ok: true, windowClosed, windowNote });
      }
      if (p === '/api/keep/set') {
        if (!keeper || !keeper.setKeep(sid, body.keep === true)) return send(res, 404, { ok: false, error: '找不到這個 session' });
        fresh();
        return send(res, 200, { ok: true, kept: keeper.isKept(sid) });
      }
      if (p === '/api/keep/restore' || p === '/api/keep/forget') {
        const sids = Array.isArray(body.sessionIds) ? body.sessionIds.filter((x) => typeof x === 'string').slice(0, 50) : [];
        if (!keeper || !sids.length) return send(res, 400, { ok: false, error: '沒有選任何 session' });
        if (p === '/api/keep/forget') return send(res, 200, { ok: true, forgotten: keeper.forget(sids) });
        return send(res, 200, await restore(sids, body.to === 'board' ? 'board' : 'terminal', body.continue === undefined ? config.load().autoContinue : body.continue === true));
      }
      if (p === '/api/files/check') {
        const s = sid ? look(sid) : null;   // (a read: the conversation's folder)
        // base: the folder a relative path is from, when it is not a conversation's (the CLAUDE.md panel: the file's own)
        const base = !s && typeof body.base === 'string' && path.isAbsolute(body.base) && !F.isNetworkPath(body.base) && isDir(body.base) ? body.base : '';
        return send(res, 200, { files: F.check(body.paths, s ? s.cwd : base) });
      }
      // Open with the default program. Limited to document, image and plain-data
      // types (lib/files.js OPENABLE): the path is text an AI wrote, so one click
      // must not be able to run a script or a program.
      if (p === '/api/file/open') {
        const abs = F.realFile(body.path);
        if (!abs) return send(res, 404, { ok: false, error: '找不到這個檔案' });
        if (!F.canOpen(abs)) return send(res, 400, { ok: false, error: '為了安全，這種檔案不從看板直接開啟。可以用「在檔案總管顯示」找到它' });
        if (MAC) { const o = await Mac.openFile(abs); return send(res, o.ok ? 200 : 500, o); }
        spawn('explorer.exe', [abs], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/file/reveal') {
        // No network paths (see lib/files.js resolve).
        let abs = null;
        try { if (typeof body.path === 'string' && !F.isNetworkPath(body.path) && path.isAbsolute(body.path) && fs.existsSync(body.path)) abs = path.normalize(body.path); } catch (e) {}
        if (!abs) return send(res, 404, { ok: false, error: '找不到這個路徑' });
        // Opened by a script that then brings the Explorer window to the front (scripts/reveal.ps1): started from here
        // directly it opens behind the browser, since the board is a background program.
        if (MAC) { const m = await Mac.reveal(abs); return send(res, m.state === 'shown' ? 200 : 500, Object.assign({ ok: m.state === 'shown' }, m)); }
        const r = await powershell('reveal.ps1', ['-PathB64', Buffer.from(abs, 'utf8').toString('base64')], 15000);
        let j = {}; try { j = JSON.parse(r.line); } catch (e) {}
        if (j.state === 'failed' || !j.state) { spawn('explorer.exe', fs.statSync(abs).isDirectory() ? [abs] : ['/select,' + abs], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); return send(res, 200, { ok: true, front: false }); }
        return send(res, 200, { ok: true, front: j.state === 'front' });
      }
      // The roles a conversation in a folder can be started as, and choosing one for a conversation not yet begun.
      if (p === '/api/roles') {
        const c = sid ? channels.get(sid) : null;
        const at = c ? { ok: true, path: c.cwd } : await folderFrom(body.cwd), cwd = at.path || '';
        if (!at.ok) return send(res, 200, { ok: true, roles: [], error: at.error });
        if (!isDir(cwd)) return send(res, 200, { ok: true, roles: [] });
        return send(res, 200, { ok: true, roles: channels.roles(path.resolve(cwd)), agent: c && c.agent ? c.agent : '' });
      }
      if (p === '/api/role') { const r = channels.setAgent(sid, typeof body.agent === 'string' ? body.agent : ''); if (r.ok) fresh(); return send(res, r.ok ? 200 : 400, r); }
      if (p === '/api/new') {
        const at = await folderFrom(body.cwd); if (!at.ok || !at.path) return send(res, 400, { ok: false, error: at.error || '請選一個資料夾', choices: at.choices });
        // No provider named: the relay queue's current item decides (2026-12-11); naming one by hand
        // ('claude' / 'codex') still wins, as the home picker has always allowed. Two exceptions
        // (2026-12-11): the LINE secretary's conversations are always Claude - it is Claude's own
        // secretary flow (lib/line.js), and following the queue there silently changed who answers
        // LINE; and a queue sitting on a CLI that is not installed must not make every new
        // conversation fail - an unnamed provider falls back to Claude and says so, while a
        // hand-picked uninstalled one is refused with a code the page can act on.
        // (a provider named that this board does not know is refused: it used to be read as "none named" and opened on
        // whoever the queue sat on - 2026-12-27)
        if (typeof body.provider === 'string' && body.provider && body.provider !== 'claude' && !isTurnProvider(body.provider)) return send(res, 400, { ok: false, code: 'provider-unknown', error: '不認得「' + body.provider.slice(0, 40) + '」這一家，沒有開新對話' });
        const named = isTurnProvider(body.provider) ? body.provider : body.provider === 'claude' ? '' : null;
        let provider = '', fallbackFrom = '';
        if (body.by === 'line') provider = '';
        else if (named === null) ({ provider, fallbackFrom } = queueProvider());
        else {
          provider = named;
          if (provider && !binFor(provider)) {
            const hint = installHintFor(provider);
            return send(res, 400, { ok: false, code: 'provider-not-installed', provider, fallback: 'claude', installHint: hint, error: hint });
          }
        }
        const c = channels.create(path.resolve(at.path), undefined, { provider });
        if (body.by === 'line') { setSecretary(c.sessionId, true); noteOpened(c.sessionId, 'line'); }
        fresh();
        return send(res, 200, { ok: true, sessionId: c.sessionId, provider: provider || 'claude',
          ...(fallbackFrom ? { fallbackFrom, notice: isTurnProvider(fallbackFrom)
            ? '接力佇列目前停在還沒安裝的 ' + PROVIDER_WORD[fallbackFrom] + '，這次先用 Claude 開新對話；裝好之後，或在設定 →「接力佇列」切回來，就會用它。'
            : '接力佇列目前停在這一版看板不認得的一家（' + String(fallbackFrom).slice(0, 40) + '），這次先用 Claude 開新對話；更新看板，或在設定 →「接力佇列」切到別的項目。' } : {}) });
      }
      // Terminal -> board: end the terminal's process, then run the same session here.
      if (p === '/api/takeover') {
        const s = find(sid);
        if (s && s.parked) return send(res, 409, { ok: false, error: '這個 session 是由 Claude Code 的背景服務在執行，終端機視窗只是在看它。搬過來會變成兩邊同時跑，所以不能搬' });
        if (!s || s.owner !== 'terminal' || s.headless || !s.pid) return send(res, 404, { ok: false, error: '找不到這個終端機 session，或它不是在終端機視窗裡跑的' });
        if (!isDir(s.cwd)) return send(res, 400, { ok: false, error: '這個 session 的資料夾已經不存在' });
        // Re-read the registry so the pid being ended is, right now, registered to this very session.
        const reg = S.readRegistry(S.DEFAULTS.sessionsDir).find((r) => r.sessionId === sid && r.pid === s.pid);
        if (!reg) return send(res, 409, { ok: false, error: '這個 session 剛剛變動了，請再試一次' });
        // Find its window now, while the title still identifies it; once the
        // process is gone the pane only says "process exited".
        const win = await focusWindow(s.titleCandidates, 'find', s.pid);
        try { osKill(s.pid); } catch (e) {}
        for (let i = 0; i < 40 && S.pidAlive(s.pid); i++) await sleep(150);
        if (S.pidAlive(s.pid)) return send(res, 500, { ok: false, error: '終端機裡的那個程序沒有結束，為了不讓同一個 session 兩邊同時跑，沒有接手' });
        const c = channels.create(s.cwd, sid);
        c.title = allCodes().has(s.title) ? '' : s.title;
        fresh();
        // Then close the now-empty window. Only when exactly one window matched:
        // closing the wrong window is far worse than leaving one open.
        let windowClosed = false, windowNote = '';
        if (win.state === 'hit' && win.hwnd) {
          const r = await closeWindow(win.hwnd);
          windowClosed = r.state === 'closed' && !r.stillOpen;
          if (!windowClosed) windowNote = leftNote(r);
        } else windowNote = win.state === 'ambiguous' ? '有兩個以上終端機視窗標題相同，分不出是哪一個，所以沒有關視窗，請自己關' : leftNote({ state: 'miss' });
        return send(res, 200, { ok: true, windowClosed, windowNote });
      }
      // Board -> terminal: stop running it here, open a terminal window that resumes it.
      if (p === '/api/to-terminal') {
        const c = channels.get(sid);
        if (!c) return send(res, 404, { ok: false, error: '這不是看板裡的對話' });
        if (isTurnProvider(c.provider)) return send(res, 409, { ok: false, error: PROVIDER_WORD[c.provider] + ' 對話不能移到 Claude Code 的終端機視窗；它留在看板裡，用同一個 session 接著聊' });
        if (channels.status(c) !== 'idle') return send(res, 409, { ok: false, error: channels.status(c) === 'waiting' ? '它在等你核准或回答，先處理再移過去' : channels.status(c) === 'background' ? '它還有背景工作在跑，移過去會中斷它。等它做完或先按停止' : '它還在執行，等它做完或先按停止' });
        // a terminal has no place for these: they would be gone with the board's record of it
        const kept = [c.draft ? '還沒送出的字' : '', c.stash ? '暫存的內容' : '', channels.held && channels.held(c, HELD_MS) ? '還沒送出的附件（或只留在某一頁的暫存）' : '', c.unsent && c.unsent.length ? c.unsent.length + ' 則 Claude 沒讀到的訊息' : ''].filter(Boolean);
        if (kept.length) return send(res, 409, { ok: false, error: '這個對話有' + kept.join('、') + '，移到終端機就拿不回來。先送出或拿掉，再移過去' });
        const cwd = c.cwd;
        const known = keeper && keeper.get(sid);
        const args = terminalArgs(sid, cwd, !!S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir), known ? known.command : 'claude', undefined, '', Object.assign(naming(sid), { bypass: mustBypass(sid) }));
        // its name goes with it (lib/sessions.js o.titles); the last 200 are remembered
        if (c.title) { const t = Object.assign({}, config.value('movedTitles', {})); delete t[sid]; t[sid] = String(c.title).slice(0, 120); const keys = Object.keys(t); for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete t[k]; config.setValue('movedTitles', t); }
        channels.remove(sid);
        fresh();
        // a Mac says whether Terminal opened; if not, you are told how to pick it up (the conversation is on disk)
        const o = await openTerminal(args);
        if (o && o.ok === false) return send(res, 500, { ok: false, error: o.error + '。對話紀錄還在，可以在終端機用 claude --resume ' + sid + ' 接回' });
        return send(res, 200, { ok: true });
      }
      // Take a conversation off the board. Its history stays on disk (claude --resume <id>).
      if (p === '/api/close') { const ok = channels.remove(sid); fresh(); return send(res, 200, { ok }); }
      // 「有新版本，點我更新」 (the floating button at the right of the screen, beside the message box), after the plugins were brought up to date: the board
      // starts again on the newest installed version of itself. Typed in a conversation on the board, /session-board could
      // never do this - that conversation is busy with it, and stopping the board ends it before it could start the new
      // one (asked 2026-11-20). From the page, no conversation is in the way: refused only while one is working (the same
      // rule as /api/shutdown). Asked from a conversation (/session-board, 0.55.0): its own background work, its reply
      // over, is not in the way, and with whenIdle the board waits for the rest itself (restartBlockers, restartJoin). A
      // small helper, detached so it outlives this process, waits for it to end and starts the new one (restartNow).
      if (p === '/api/restart') {
        // body: onlyIfNewer (the page's button), sameToo (start again on the same version: /session-board, so the board
        // runs what is on disk now), from (the conversation asking: process.env.CLAUDE_CODE_SESSION_ID - its background
        // work does not hold it back), whenIdle (something in the way: 202, and the board restarts by itself once it is not)
        const plan = restartPlan();
        if (!newer(plan.newest, VERSION) && !(body.sameToo === true && plan.newest === VERSION)) {
          // the same version, or an older one installed (its start.js would not know --after: nothing would come back up)
          const held = boardHeld(plan);   // a newer one there is, only not where it starts from: said, not 「已是最新版」
          restartLog('asked for, not restarted: ' + (held ? held.version + ' is on ' + held.from + ', but it starts from ' + plan.root + ' (' + plan.newest + ')' : 'nothing newer (' + plan.newest + ')'));
          if (body.onlyIfNewer === true || plan.newest === VERSION) return send(res, 200, Object.assign({ ok: true, restarted: false, version: VERSION }, held ? { held } : {}));
          return send(res, 409, { ok: false, error: '裝好的看板 ' + plan.newest + ' 比正在跑的 ' + VERSION + ' 舊，不換回去', version: VERSION, newest: plan.newest });
        }
        const from = typeof body.from === 'string' ? body.from.slice(0, 80) : '';
        const q = { froms: new Set(from ? [from] : []), sameToo: body.sameToo === true, until: Date.now() + RESTART_WAIT_MS, whenIdle: body.whenIdle === true, timer: null };
        // a restart already begun: what is in the way is told as it will see it (the background work of those that
        // asked for it is not; review 2026-12-05: it was listed, then the board restarted all the same). In the way of
        // this one, it is in the way of that one too: that one is called off, and waited for again if it may be.
        if (restartGoing) for (const f of restartGoing.froms) q.froms.add(f);
        const inWay = restartBlockers(q.froms);
        const held = boardHeld(plan);   // (started again on the same version while a newer one is out: said by /session-board)
        if (inWay.length) {
          restartLog('asked for, in the way: ' + whoOf(inWay) + (q.whenIdle ? '; waiting for them' : '; refused'));
          if (!q.whenIdle) return send(res, 409, { ok: false, active: restartBlockers(q.froms), version: VERSION, newest: plan.newest });
          restartJoin(q);
          const w = restartQueue;
          return send(res, 202, Object.assign({ ok: true, restarted: false, queued: true, active: restartBlockers(w.froms), waitMinutes: Math.max(1, Math.round((w.until - Date.now()) / 60000)), version: VERSION, newest: plan.newest }, held ? { held } : {}));
        }
        restartNow(plan, q);
        return send(res, 200, Object.assign({ ok: true, restarted: true, from: VERSION, to: plan.newest }, held ? { held } : {}));
      }
      // A restart waiting for the conversations to be done (whenIdle), called off: the page's button pressed again
      // (2026-12-25). An address of its own, not a word in /api/restart's body: a board from before this would not know
      // the word and would restart at once.
      if (p === '/api/restart/cancel') { return send(res, 200, { ok: true, cancelled: restartCancel() }); }
      if (p === '/api/shutdown') {
        // Stopping the board ends every conversation process it runs, and with
        // them any turn in progress and any background work (a restart on
        // 2026-11-12 killed a test a conversation was waiting on). So it is
        // refused while anything is active, unless explicitly forced.
        const active = working();
        if (active.length && body.force !== true) return send(res, 409, { ok: false, active });
        if (restartGoing) restartLog('called off: the board is being stopped');
        stopping = true; restartCancel();   // a restart waiting, or already begun, does not start it again
        send(res, 200, { ok: true });
        endTogether(() => { stopSignIns(); channels.shutdown(); });
        setTimeout(() => osExit(0), 100);
        return;
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      try { send(res, 500, { error: String(e && e.message || e).slice(0, 200) }); } catch (e2) {}
    }
  });
  server.channels = channels;
  server.tellGoalRuns = tellGoalRuns;   // one round of telling ended goal2 runs to their conversations (tests: their timers are off)
  server.autoTick = (now) => auto.tick(now);   // one round of lib/auto.js now (tests: their timers are off)
  // Also listen on this computer's Tailscale address (and only there), or stop doing so. -> {ok, listening, ip, name, error}
  server.setRemote = async (on) => {
    // off: not waited for - the request asking may have come through this very listener (it would wait for itself), and an
    // open stream (/api/stream) never ends on its own. Stopped taking new connections now; the ones it has are cut a moment
    // later, after this request has had its answer.
    if (!on) { localWeb.closeAll(); if (remote) { const r = remote; remote = null; r.server.close(() => {}); const cut = setTimeout(() => { if (r.server.closeAllConnections) r.server.closeAllConnections(); }, 300); if (cut.unref) cut.unref(); } return { ok: true, listening: false }; }
    if (remote) return { ok: true, listening: true, ip: remote.ip, name: remote.name };
    const i = await (deps.remoteInfo || Remote.info)();
    if (!i.ok) return { ok: false, listening: false, error: i.why };
    if (!i.ip) return { ok: false, listening: false, error: 'Tailscale 沒有給這台電腦 100.x 的位址' };
    const s2 = http.createServer(server.listeners('request')[0]);
    const err = await new Promise((res) => { s2.once('error', (e) => res(e)); s2.listen(port, i.ip, () => res(null)); });
    if (err) return { ok: false, listening: false, error: err.code === 'EADDRINUSE' ? '這個位址的 ' + port + ' 已經被別的程式占用' : String(err.message || err) };
    for (const h of [i.ip, i.name, i.name.split('.')[0]]) if (h) allowedHosts.add(h + ':' + port);
    remote = { server: s2, ip: i.ip, name: i.name };
    gate.refresh().catch(() => {});
    return { ok: true, listening: true, ip: i.ip, name: i.name };
  };
  const loadDraw = deps.loadDraw || new LoadDraw({ dir: path.join(path.dirname(config.CONFIG_FILE), 'load'), look: deps.drawLook || LineLib._claudeAsk({ model: 'sonnet', timeout: LOOK_MS, tools: DRAW_TOOLS }), ask: deps.drawAsk || LineLib._claudeAsk({ model: 'opus', timeout: DRAW_MS }) });
  // a day's summary (lib/daily.js): which conversations are yours is told as the lists tell it
  let dayAbout = new Map();
  const daily = deps.daily || new Daily({
    dir: path.join(path.dirname(config.CONFIG_FILE), 'daily'), root: () => Plugins.rootOf('deliver-report', instNow()),
    ask: deps.dailyAsk || LineLib._claudeAsk({ timeout: DAILY_MS }),
    day: async (from, to) => {
      if (!deps.noTimers) { saidIndex.at = 0; await saidIndex.refresh(); }   // what was said since the last look is in it too
      const known = boardStarted(), sec = bySecretary(), given = customTitles(), m = new Map();
      for (const x of (await Past.listAsync({ projectsDir: S.DEFAULTS.projectsDir, days: 0, limit: 5000 })).items) if (!sec.has(x.sessionId) && !inHiddenFolder(x.cwd) && !pastProgram(x, known)) m.set(x.sessionId, { title: given[x.sessionId] || x.title, cwd: x.cwd, folder: x.folder });
      for (const s of sessions()) { if (s.secretary || s.folderHidden || s.byProgram) m.delete(s.sessionId); else m.set(s.sessionId, { title: S.ownTitle(s), cwd: s.cwd, folder: s.folder }); }
      dayAbout = m;
      // what the board itself sent into a conversation (a schedule, a health check, the secretary) was not said by you
      let runs = []; try { runs = schedules.runs(2000); } catch (e) {}
      const said = await saidIndex.day(from, to); if (!said) return null;
      return notYours(said, sentByBoard(openedBy(), runs, (id) => (schedules.get(id) || {}).prompt));
    },
    about: (sid) => dayAbout.get(sid) || null,
  });
  server.daily = daily;
  // sites of this computer's localhost, for a device that has the board open through Tailscale (lib/localweb.js)
  const localWeb = deps.localWeb || new LocalWeb({ ip: () => (remote ? remote.ip : ''), names: () => (remote && remote.name ? [remote.name, remote.name.split('.')[0]] : []), allows: (a) => gate.allows(a), never: [Number(port), LineLib.PORT] });
  server.localWeb = localWeb;
  server.on('close', () => { localWeb.closeAll(); if (saidIndex.close) saidIndex.close(); });
  server.remoteState = () => (remote ? { listening: true, ip: remote.ip, name: remote.name, port } : { listening: false, port });
  server.collabRelay = { relay, drain: relayDrain, send: relaySend, listMembers: relayListMembers, mcpFor: collabMcpFor };
  // Tailscale may not be up yet when the board starts (at sign-in it often is not): while the setting is on and the board
  // is not listening there, it tries again every `every` ms, so it is reachable as soon as Tailscale is. `say` gets a line
  // when the outcome changes. -> a function that runs one try now (and returns its promise)
  let remoteTimer = null;
  server.cmdUse = cmdUse;
  server.on('close', () => { closed = true; for (const t of stopOnClose.splice(0)) clearTimeout(t); if (ended.close) ended.close(); if (nameEar.close) nameEar.close(); if (askEar.stop) askEar.stop(); if (edgeVoice.close) edgeVoice.close(); });
  server.keepRemote = (every, say) => {
    let said = '', busy = false;
    const once = async () => {
      if (busy || config.value('remoteTailscale', false) !== true || remote) return;
      busy = true;
      try {
        const x = await server.setRemote(true);
        const line = x.ok ? `  and on Tailscale: http://${x.ip}:${port}/ (your own devices only)` : '  Tailscale: not listening yet - ' + x.error + ' (trying again every ' + Math.round(every / 1000) + ' seconds)';
        if (line !== said) { said = line; if (say) say(line); }
      } catch (e) {} finally { busy = false; }
    };
    if (remoteTimer) clearInterval(remoteTimer);
    remoteTimer = setInterval(once, every); if (remoteTimer.unref) remoteTimer.unref();
    once();
    return once;
  };
  server.on('close', () => { if (remoteTimer) { clearInterval(remoteTimer); remoteTimer = null; } });
  server.on('close', stopSignIns);
  server.on('close', () => { if (saidDouble) try { notices.close(DOUBLE, 'ended'); } catch (e) {} lead.release(); });
  server.on('close', () => { if (remote) { try { remote.server.close(); } catch (e) {} remote = null; } });
  return server;
}

if (require.main === module) {
  const port = portFromArgs(process.argv);
  const token = getToken();
  require('./lib/history').keepNames(path.join(DATA_DIR, 'peernames.json'));   // whom an address was, once its session has ended
  // started again in place of a new one that did not come up (scripts/start.js --back): which. Not left for what it starts
  const fellBack = process.env.SESSION_BOARD_FELL_BACK || ''; delete process.env.SESSION_BOARD_FELL_BACK;
  const server = createServer(token, port, { official: true, fellBack, keeper: new K.Keeper(path.join(DATA_DIR, 'keep.json')), inbox: new InboxService() });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `port ${port} is already in use` : String(e));
    process.exit(1);
  });
  // A click on a notification comes back through an address scheme that points at this plugin's folder,
  // which moves with every update: written again at each start, while notifications are on.
  try { if (config.value('notify', true) !== false) Notify.register(__dirname); } catch (e) {}
  server.listen(port, HOST, () => {
    console.log(`session-board ${VERSION} listening on http://${HOST}:${port}/?t=${token}`);
    server.keepRemote(30000, (line) => console.log(line));
    server.cmdUse.start();   // the commands you use most: counted in the background every 15 minutes
    // the LINE secretary, when line.json is filled in (lib/line.js): its own listener on 127.0.0.1:4318, the only
    // thing Tailscale Funnel passes the internet to; it uses the board through this API like the page does
    try { require('./lib/line').start({ boardPort: port, boardKey: token, log: (line) => console.log(line) }); } catch (e) { console.log('LINE 小秘書沒有啟動：' + (e.message || e)); }
  });
}

module.exports = { withBootConfig, boardEnv, bootConfigDir, sendPage, createServer, nextSteps, terminalArgs, readEnded, endedReader, inboxThreadText, getToken, portFromArgs, DEFAULT_PORT, HOST, DATA_DIR, TOKEN_FILE };
