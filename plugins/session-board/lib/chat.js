'use strict';
// Conversations the board itself runs ("channels").
//
// Each channel is one Claude Code session driven through one long-lived
//   claude -p --input-format stream-json --output-format stream-json
// process: messages go in on stdin as they are typed, events come out on
// stdout, and the process stays up between turns (measured 2026-11-12: a second
// message is answered in the same process, same session id). When Claude needs
// an approval it writes a control_request on stdout and waits for a
// control_response on stdin, which is how the page gets to answer.
//
// The process is started on the first message and ended after IDLE_MS without
// one; the next message resumes the session (--resume). A channel is just
// {sessionId, cwd, title}; it is saved to disk, so channels survive a restart
// of the board or the machine and pick up where they were.
//
// One rule this file exists to keep: a session is never run in two places.
// Resuming a session that is still open in a terminal corrupts its transcript.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');

const IDLE_MS = 15 * 60 * 1000;
const sizeOf = (f) => { try { return fs.statSync(f).size; } catch (e) { return Infinity; } };
const WAKE_MS = 5 * 60 * 1000;   // see wake()
const RECYCLE_MS = 6 * 3600 * 1000;   // see _reap()
const COMMANDS_TTL_MS = 10 * 60 * 1000;   // plugins get installed and removed; ask again after this
// how long an edit's going back (thread/revert, or asking whether an unanswered one took) may wait on Codex
const REVERT_WAIT_MS = 60 * 1000;
const UNSTARTED_MS = 2 * 60 * 1000;   // how long a conversation nothing was sent in is kept once no page has it open
const CLAUDE_BIN = process.env.SESSION_BOARD_CLAUDE || 'claude';

const DONE_KEEP_MS = 10 * 60 * 1000;   // how long a background command stays listed after it ends
// A message as the list of blocks Claude is given. A picture with a tag N stands where the text says "［圖N］": the
// text up to and including that mark, then the picture, then the rest - so Claude sees each picture at the place it
// was pasted. Pictures the text does not name (attached with the button, or their mark deleted) come first, in order.
const PIC_MARK = /(［圖\d{1,2}］)/;
function contentOf(text, images) {
  const img = (x) => ({ type: 'image', source: { type: 'base64', media_type: x.mime, data: x.data } });
  const list = Array.isArray(images) ? images : [];
  const byTag = new Map();
  for (const x of list) if (x.tag && !byTag.has(x.tag) && String(text).includes('［圖' + x.tag + '］')) byTag.set(x.tag, x);
  const content = list.filter((x) => byTag.get(x.tag) !== x).map(img);
  let buf = '';
  for (const part of String(text).split(PIC_MARK)) {
    buf += part;
    const m = /^［圖(\d{1,2})］$/.exec(part), x = m && byTag.get(Number(m[1]));
    if (!x) continue;
    byTag.delete(Number(m[1]));                      // a mark written twice: the picture goes at the first
    content.push({ type: 'text', text: buf }, img(x)); buf = '';
  }
  if (buf.trim() || !content.length) content.push({ type: 'text', text: buf });
  return content;
}



// Pictures for a Codex/Copilot turn (2026-12-18, real Codex run): its own
// sandbox may not read a screenshot path outside the folder (D:\...\Screenshots\
// *.png pasted into the message, or an upload under the board's data folder)
// cannot be read by the CLI - it said so and asked for the picture again.
// Attached pictures and image paths named in the text are staged as files
// under <cwd>/.session-board/attachments/ (content-named, so the same
// picture is one file) and handed to the CLI's native image input
// (Codex --image=, Copilot --attachment=, 2026-12-18): the model sees the
// picture itself, the board never tells it to go read a path, and the user
// never has to supply one - pasting/attaching in the box is enough. A path
// named in the text is only the fallback trigger: that file is attached the
// same way. Returns {text, files, failed} - failed counts attached pictures
// that could not go, which the caller refuses with a reason.
const IMG_EXT = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
const IMG_MAX = 8;                       // the same cap /api/send puts on attached pictures
const IMG_BYTES = 30 * 1024 * 1024;
const PIC_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const PIC_HOLD_MAX = 30, PIC_HOLD_BYTES = 64 * 1024 * 1024;   // pictures just sent, held for the pages (_holdPics)
// The bytes must be the picture the name claims: a renamed text file handed
// to --image/--attachment fails the whole turn in the CLI, where refusing or
// skipping it here keeps the message itself alive (red-team 2026-12-19).
function imgMagic(buf, ext) {
  if (!buf || buf.length < 4) return false;
  if (ext === '.png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === '.jpg' || ext === '.jpeg') return buf[0] === 0xff && buf[1] === 0xd8;
  if (ext === '.gif') return buf.toString('latin1', 0, 4) === 'GIF8';
  if (ext === '.webp') return buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
  if (ext === '.bmp') return buf[0] === 0x42 && buf[1] === 0x4d;
  return false;
}
// Staged copies do not pile up for good (review 2026-12-20): a copy older
// than 30 days goes, and past 200 copies or 500MB in all the oldest go
// first -- but never one from the last day, which a queued or unsent
// message may still resend by path (its resend touches it first, send()).
// Only files carrying the board's own content name are ever touched; a
// user's own file in the folder, a symlink, and .gitignore stay.
const STAGED_KEEP_MS = 30 * 86400000, STAGED_FRESH_MS = 86400000, STAGED_MAX_FILES = 200, STAGED_MAX_BYTES = 500 * 1024 * 1024;
const STAGED_NAME = /^[0-9a-f]{16}(?:-[0-9a-f]{8})?\.(?:png|jpg|gif|webp|bmp)$/;
function pruneStaged(dir, now = Date.now()) {
  let names; try { names = fs.readdirSync(dir); } catch (e) { return; }
  const mine = [];
  for (const n of names) {
    if (!STAGED_NAME.test(n)) continue;
    try { const st = fs.lstatSync(path.join(dir, n)); if (st.isFile() && !st.isSymbolicLink()) mine.push({ p: path.join(dir, n), at: st.mtimeMs, size: st.size }); } catch (e) {}
  }
  mine.sort((a, b) => a.at - b.at);
  let bytes = mine.reduce((s, x) => s + x.size, 0), left = mine.length;
  for (const x of mine) {
    const tooOld = now - x.at > STAGED_KEEP_MS;
    const overCap = (left > STAGED_MAX_FILES || bytes > STAGED_MAX_BYTES) && now - x.at > STAGED_FRESH_MS;
    if (!tooOld && !overCap) continue;
    try { fs.unlinkSync(x.p); bytes -= x.size; left--; } catch (e) {}
  }
}
function stageImages(cwd, text, images, scanPaths, tmpRoot) {
  const out = String(text || '');
  // The fallback staging folder under the system temp folder; tmpRoot is
  // injectable so tests stage into their own temp folder and never write
  // into the real TEMP (review 2026-12-20)
  const fallbackDir = path.join(tmpRoot || os.tmpdir(), 'session-board-attachments');
  // Where staged copies go: <cwd>/.session-board/attachments/, unless that
  // path carries a comma (Codex splits an --image value on commas, so the
  // picture would arrive as two missing files) or a symlink planted in the
  // project points it elsewhere - then the system temp folder, whose path
  // the project does not control. A comma there too: staging fails and the
  // caller says so, rather than sending a path Codex will cut in half.
  const linked = (f) => { try { return fs.lstatSync(f).isSymbolicLink(); } catch (e) { return false; } };
  let dir = path.join(cwd, '.session-board', 'attachments');
  // A % in the path is the comma's sibling (review 2026-12-20): on Windows
  // the CLI is a .cmd run through cmd.exe, whose %VAR% expansion rewrites
  // an argument carrying % even inside quotes (doubling %% is batch-file
  // escaping; on a cmd /c line it arrives as two percents) - the picture
  // path that reached the CLI named no file. So a %-carrying folder stages
  // in the temp folder instead, and a %-named workspace picture is staged
  // as a copy below, exactly as a comma path is.
  if (dir.includes(',') || dir.includes('%') || linked(path.join(cwd, '.session-board')) || linked(dir)) dir = fallbackDir;
  const putOnce = (buf, ext) => {
    if (dir.includes(',') || dir.includes('%')) return '';   // even the temp folder carries one: staging fails and the caller says so
    const name = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + ext;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const gi = path.join(dir, '.gitignore');   // staged copies are not project files: keep git status clean
      if (!fs.existsSync(gi) && !linked(gi)) { try { fs.writeFileSync(gi, '*\n', { flag: 'wx' }); } catch (e) {} }
      let dest = path.join(dir, name);
      try {
        const st = fs.lstatSync(dest);
        // already staged, the same picture: reuse. A symlink or a different
        // file under the content name is not ours to hand over: a fresh name.
        if (!st.isSymbolicLink() && st.isFile() && st.size === buf.length && fs.readFileSync(dest).equals(buf)) {
          try { const t = new Date(); fs.utimesSync(dest, t, t); } catch (e) {}   // in use again: not an old copy for the cleanup below
          pruneStaged(dir);   // a reuse is a use too: the folder is tidied whenever a picture goes through it, not only on a new copy
          return dest;
        }
        dest = path.join(dir, name.slice(0, 16) + '-' + crypto.randomBytes(4).toString('hex') + ext);
      } catch (e) {}
      fs.writeFileSync(dest, buf, { flag: 'wx' });
      pruneStaged(dir);
      return dest;
    } catch (e) { return ''; }
  };
  // A project folder the board cannot write into (a read-only share, a
  // folder locked down on Windows, a drive root) must not refuse the whole
  // message for its picture: stage in the temp folder instead, as a comma/%
  // path already does (review 2026-12-20). Only a write failure moves the
  // staging folder, and only once - a temp folder that also fails is the
  // honest refusal the caller already words.
  const put = (buf, ext) => {
    const got = putOnce(buf, ext);
    if (got || dir === fallbackDir) return got;
    dir = fallbackDir;
    return putOnce(buf, ext);
  };
  const files = [], seen = new Set();
  const add = (f) => { if (f && !seen.has(f) && files.length < IMG_MAX) { seen.add(f); files.push(f); } };
  // Attached pictures are explicit: one that cannot go is counted in
  // `failed`, and the caller refuses the message with a reason instead of
  // sending it pictureless without a word (red-team 2026-12-19).
  let failed = 0;
  const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp' };
  for (const x of Array.isArray(images) ? images : []) {
    try {
      const ext = MIME_EXT[String((x && x.mime) || '').toLowerCase()];
      const buf = Buffer.from(String((x && x.data) || ''), 'base64');
      if (!ext || !buf.length || buf.length > IMG_BYTES || !imgMagic(buf, ext) || files.length >= IMG_MAX) { failed++; continue; }
      const dest = put(buf, ext);
      if (dest) add(dest); else failed++;
    } catch (e) { failed++; }
  }
  // Image paths named in the text (the fallback trigger): quoted, or bare
  // absolute / UNC / ~/ - spaces allowed in both, because a Windows
  // screenshot path is "D:\...\螢幕擷取畫面 2026-12-19 013509.png" and the
  // bare form is how it gets pasted. A candidate only counts when the file
  // is really there and really is that picture, so prose mentioning a path
  // that does not exist attaches nothing. Relative quoted paths resolve
  // against the conversation's folder.
  const inside = (p) => { const r = path.relative(cwd, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };
  const takePath = (raw) => {
    if (files.length >= IMG_MAX) return false;
    let p = String(raw || '').trim();
    if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2));
    else if (!path.isAbsolute(p)) p = path.join(cwd, p);
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || !st.size || st.size > IMG_BYTES) return false;
      const ext = path.extname(p).toLowerCase();
      const fd = fs.openSync(p, 'r'), head = Buffer.alloc(12);
      try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
      if (!imgMagic(head, ext)) return false;
      // a workspace picture attaches as itself, unless its path has a comma
      // Codex would split on or a % cmd.exe would rewrite (above) - then a
      // staged copy, like an outside picture. Staging that failed attaches
      // nothing and says so by returning false, not a silent true.
      const dest = inside(p) && !p.includes(',') && !p.includes('%') ? p : put(fs.readFileSync(p), ext === '.jpeg' ? '.jpg' : ext);
      if (!dest) return false;
      add(dest);
      return true;
    } catch (e) { return false; }
  };
  if (scanPaths) {
    const quoted = /"([^"\n]+?\.(?:png|jpe?g|gif|webp|bmp))"|'([^'\n]+?\.(?:png|jpe?g|gif|webp|bmp))'/gi;
    for (let m; (m = quoted.exec(out));) takePath(m[1] || m[2]);
    // bare: from each absolute-path start, try every image extension ending
    // after it on the line, shortest first; the first candidate that is a
    // real picture wins, so trailing words are not swallowed into the path
    const startRe = /(?:[A-Za-z]:[\\/]|\\\\[^\s\\]+\\[^\s\\]+\\|~[\\/]|\/)/g;
    for (let m; (m = startRe.exec(out));) {
      if (files.length >= IMG_MAX) break;
      const line = out.slice(m.index, out.indexOf('\n', m.index) < 0 ? undefined : out.indexOf('\n', m.index));
      const extRe = /\.(?:png|jpe?g|gif|webp|bmp)(?=$|[\s"'<>|)\]}，。；：、])/gi;
      for (let e; (e = extRe.exec(line));) if (takePath(line.slice(0, e.index + e[0].length))) break;
    }
  }
  return { text: out, files, failed };
}

// A role's name as Claude Code writes it: letters, digits, '-', '_', '.', and ':' between a plugin and its role.
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];   // claude --effort
const KEPT_MAX = 150000;   // characters of a draft, or of what is put aside (what one request to the board may hold)
const ROLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const BUILT_IN_ROLES = new Set(['claude', 'Plan', 'Explore', 'general-purpose', 'statusline-setup', 'claude-code-guide']);

const bare = (x) => ({ id: x.id, text: x.text, pre: x.pre || undefined, n: x.n || 0, at: x.at, from: x.from || 0, mid: x.mid || undefined, files: Array.isArray(x.files) && x.files.length ? x.files.slice(0, 8) : undefined });   // files: a Codex/Copilot message's staged pictures (lib/chat.js stageImages), kept so a restart does not lose them
// the pictures of a message not taken in yet, in a file of their own until it is (the board may be started again)
const picFile = (dir, id) => path.join(dir, 'unsent', String(id).replace(/[^0-9a-f-]/gi, '') + '.json');
const tight = (t) => String(t || '').replace(/\s+/g, '');
const SETTLE_PIECE = 16 * 1024 * 1024;
// Artifacts: off in a -p session unless switched on (measured 2026-11-23 on 2.1.330: without this no Artifact tool, with it
// Artifact, ArtifactComments, ArtifactData; asked: 看板的 session 為什麼沒有 artifact). What you turned off yourself
// (enableArtifact, CLAUDE_CODE_DISABLE_ARTIFACT, a deny rule) and your organization's rule stay off: Claude Code looks at
// those as well. A published page is opened by the board, on the device it was asked from (_onLine, server.js onArtifact) -
// not by Claude Code, which would open it on the board's computer whoever asked.
function claudeEnv(env = process.env) {
  const out = Object.assign({}, env), has = (k) => Object.keys(env).some((x) => x.toUpperCase() === k);
  if (!has('CLAUDE_CODE_ARTIFACT')) out.CLAUDE_CODE_ARTIFACT = '1';
  if (!has('CLAUDE_CODE_ARTIFACT_AUTO_OPEN')) out.CLAUDE_CODE_ARTIFACT_AUTO_OPEN = '0';
  return out;
}

// What a board conversation is told about where it runs (passed with --append-system-prompt; see _start).
const BOARD_NOTE = '你在 session 看板（瀏覽器網頁）裡執行，不是終端機。使用者沒有終端機，不能按 Shift+Tab，也不能用 /permissions 或 /config 切換權限模式；'
  + '權限模式由使用者決定，不要請使用者切換模式或改設定。'
  // (asked 2026-12-11: a conversation asked for authorization in words before trying, so nothing was stopped and no card was drawn)
  + '不要還沒做就先開口要授權：直接執行，真的被擋下了才請使用者授權。'
  + '某個動作被 auto 模式的判斷器擋下時：不要換寫法或換工具繞過；用一兩句話告訴使用者被擋的是哪個動作、會影響到什麼'
  + '（例如會寄信給誰、會改哪個系統），請他用一句話具體授權：講出要做的動作和對象。看板會在被擋的地方和輸入框上方顯示「本次授權」「永久授權」按鈕，'
  + '幫他授權（本次授權只放行這一次，永久授權連之後同一類動作也放行）。使用者具體授權之後，照原本的做法再執行一次。'
  + '用 CronCreate 排的排程：看板會讓這個對話在排程時間前一直開著（程序被關掉也會自動叫醒），排程照常由你自己在時間到時執行。'
  + '只要看板開著就會跑，不用叫使用者別關 Claude Code；時間到時看板沒開，那一次就不會跑。排程每次執行都是一輪對話，會用到 token。';
// (a call the auto mode classifier refused: told by lib/history.js DENIED)
const { DENIED } = require('./history');
const Codex = require('./codex');   // the second provider (2026-12-11): one exec run per turn, no resident process
const Copilot = require('./copilot');   // the third provider (2026-12-11): the same one-run-per-turn shape, free plan first
const Gemini = require('./gemini');   // the fourth provider (2026-12-18): the same shape, Code Assist / paid API key only
const Antigravity = require('./antigravity');   // the fifth provider (2026-12-27): Google's agy, speaking the ACP wire Gemini does
const Portability = require('./portability');   // agents/commands/hooks/CLAUDE.md converted for the others (2026-12-11)
const Delivered = require('./delivered');   // which files a conversation hands over, said by itself (2026-12-27)
const BoardHooks = require('./boardhooks');   // events a provider cannot do itself, fired by the board (2026-12-18)
const Transcript = require('./transcript');   // Claude-shaped transcript copy for hooks that read transcript_path (phase 3, 2026-12-19)
const AuthRules = require('./authrules');
const CollabRelay = require('./collabrelay');   // the board's tool for writing to another conversation, handed to every provider's
// The providers that run one headless process per turn (no resident process, no Claude
// transcript): every branch that treats them alike asks this, so a fourth one cannot fall
// through a ternary into another provider's handling (2026-12-18).
const TURN_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const isTurnProvider = (provider) => TURN_PROVIDERS.includes(provider);

// The permission mode a Claude settings file says, '' = none. One that is there but cannot be read just now (held, or half
// written) is not one that says nothing: what it last said holds, or a conversation told to go back to it would be given a
// wider mode. The one reader of that setting, for the computer's file and a folder's.
const MODE_SAID = new Map();
function settingsMode(file) {
  let m = '';
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); const v = j && j.permissions && j.permissions.defaultMode; if (typeof v === 'string') m = v; }
  catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return MODE_SAID.get(file) || ''; }
  if (m) MODE_SAID.set(file, m); else MODE_SAID.delete(file);
  return m;
}
const PROVIDER_WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' };
// A conversation's provider is none (Claude), 'claude', or one of the turn providers above. Any other value - a
// channels.json written by a newer board, or by hand - is a provider this version does not know: its message is not run
// as some other provider's (not as Claude's in send/_start, not as Codex's in _adapter); it is not sent, and says so.
const knownProvider = (provider) => !provider || provider === 'claude' || isTurnProvider(provider);
const unknownProviderHint = (provider) => '看板不認得「' + String(provider || '').slice(0, 40) + '」這一家，這一輪沒有送出';
// What each list below is for is said by the list, so a new provider is put on it or left off it - never read as
// "not Codex, so the other kind" (2026-12-27, Antigravity: every branch that used to say "not gemini" names its providers).
// The providers the board converts the Claude setup for and proxies hooks around (lib/portability.js, lib/boardhooks.js):
// skills/agents/commands/hooks/CLAUDE.md sync and its AI integration, CLAUDE.local.md and settings env put into a turn,
// plugin bin on PATH, plugin monitors, the Claude-shaped transcript copy hooks read, board-fired hooks, the unknown-tool
// ledger. Antigravity is one since 0.108.0 (2026-12-27). A provider not on the list has none of that done for it
// (lib/portability.js asked about a provider it does not know converts nothing, and says so).
const CONVERTED_PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const isConverted = (provider) => CONVERTED_PROVIDERS.includes(provider);
// ... whose compactions the board can count (they say when one happens). Gemini and Antigravity say nothing of the
// kind (none was seen from agy), so their count is unknown - not a 0.
const COUNTS_COMPACTIONS = ['codex', 'copilot'];
// ... that have no developer-instructions slot: the conversation's role rides in the first prompt a session gets.
// (Antigravity, 2026-12-28: in the system prompt its session is opened with, where agy says it takes one - promptFor
// in _turnRunBody; in the prompt only where it does not, or for a role the session was not opened with.)
const ROLE_IN_PROMPT = ['copilot', 'gemini', 'antigravity'];
// The ACP wire (Gemini CLI, Antigravity's agy): one path in _turnRunBody (onAcp), asking the provider's half by these
// names. Gemini's half is its module's functions and the words its turns have always said; Antigravity's is its
// module, which has the same names (lib/antigravity.js).
const GEMINI_ACP = {
  initializeParams: Gemini.initializeParams, sessionParams: Gemini.sessionParams, setModeParams: Gemini.setModeParams, promptParams: Gemini.promptParams,
  approvalCard: Gemini.approvalCard, approvalDecision: Gemini.approvalDecision, boardTool: (params) => CollabRelay.geminiBoardTool(params),
  normalizeAcp: Gemini.normalizeAcp, flushPending: Gemini.flushPending, isQuotaError: Gemini.isQuotaError,
  signedOutError: Gemini.signedOutError, SIGN_IN_HINT: Gemini.SIGN_IN_HINT, asksSignIn: Gemini.asksSignIn,
  refusedAccount: Gemini.refusedAccount, REFUSED_HINT: Gemini.REFUSED_HINT,
  // what a failed session/prompt is told as (an account Google will not serve, in the reader's words; else what Gemini said)
  promptFailText: (why) => (Gemini.refusedAccount(why) ? Gemini.REFUSED_HINT : String(why).slice(0, 500)),
  // full takes once only: a session/saved-rule grant would outlive 全部不問 (lib/gemini.js) - a step it cancels for that is said
  FULL_CANCELLED: 'Gemini 這一步只給「是，這次對話都不要再問」或「是，之後不要再問」，沒有只放行這一步的「是」；看板不替你留下會延續到之後的授權，這一步先取消。要讓它做，關掉全部不問後在授權卡上自己選。',
  imageRefusal: (caps) => (caps && caps.promptCapabilities && caps.promptCapabilities.image === false ? '這個 Gemini 版本說它不支援圖片輸入，這一輪先不送，免得它沒看到圖卻照做。請更新 Gemini CLI，或先用文字說明。' : ''),
  usageOf: (usage) => Gemini.normalize({ type: 'result', status: 'success', stats: usage }, new Map()).find((e) => e.type === 'result')?.usage,
};
const ACP_OF = { gemini: GEMINI_ACP, antigravity: Antigravity };
const { endNow, noted } = require('./endtree');
const Shell = require('./shell');   // killTree: ending a turn ends what it started, too (2026-12-11)
const ProviderUsage = require('./provider-usage');   // each turn's share by month, for the war room's per-provider rows (2026-12-11)

// The board-kept log of a Codex/Copilot/Gemini conversation lives inside channels.json, which is rewritten
// whole on every save (2026-12-11): bounded by count, by each item, and in total, or a long
// conversation makes every save of every conversation carry megabytes. What is cut says so.
const LOG_MAX_ITEMS = 200, LOG_MAX_ITEM_CHARS = 20000, LOG_MAX_CHARS = 400000;
const LOG_CUT = '…（太長，後面省略）';
function trimLog(log) {
  let out = (Array.isArray(log) ? log : []).map((x) => {
    if (!x || typeof x.text !== 'string' || x.text.length <= LOG_MAX_ITEM_CHARS) return x;
    return Object.assign({}, x, { text: x.text.slice(0, LOG_MAX_ITEM_CHARS) + LOG_CUT, truncated: true });
  }).slice(-LOG_MAX_ITEMS);
  // detail (a tool call's result, phase 3) counts toward the total too, or
  // 200 tool items would carry their results past the cap channels.json pays
  const sizeOfItem = (x) => String((x && x.text) || '').length + String((x && x.detail) || '').length;
  let total = out.reduce((n, x) => n + sizeOfItem(x), 0);
  while (out.length > 20 && total > LOG_MAX_CHARS) total -= sizeOfItem(out.shift());
  return out;
}

class Channels {
  constructor(file, opts = {}) {
    this.file = file;
    this.transcriptOf = opts.transcriptOf || (() => null);   // (sessionId, cwd) -> path or null
    this.spawn = noted(opts.spawn || spawn);
    // How a process (and what it started) is ended (2026-12-11): injectable, and an injected spawn
    // without an injected killTree gets the fake-safe end - a test fake's pid is made up, and a real
    // end (lib/endtree.js) / group kill on it ends a stranger's process on the machine running the tests.
    this.killTree = opts.killTree || (opts.spawn ? Shell.killOnly : (proc) => Shell.killTree(proc));
    this.endAll = opts.endAll || (opts.killTree || opts.spawn || process.platform !== 'win32' ? null : endNow);   // the board closing (shutdown)
    // The Claude permission mode a conversation with none of its own runs in (the user's Claude
    // Code defaultMode, server.js): Claude turns and the page read it (effectiveMode below);
    // provider turns follow their own authorization instead (accessFor, 2026-12-21).
    this.defaultMode = opts.defaultMode || (() => '');
    this.defaultModeSet = !!opts.defaultMode;   // server.js fills it in for an injected Channels too
    this.map = new Map();
    this.deadPids = new Set();   // pids of conversation processes this manager started and saw end
    // Context size per model, learned from the conversations run here (each
    // result says how large its model's window is). Kept on disk so the figure
    // is also known for terminal sessions using the same model.
    this.windowsFile = path.join(path.dirname(file), 'models.json');
    this.modelWindows = {};
    try { const j = JSON.parse(fs.readFileSync(this.windowsFile, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) this.modelWindows = j; } catch (e) {}
    // The agent roles Claude Code said a folder has, the last time a conversation was started there (see roles()).
    this.rolesFile = path.join(path.dirname(file), 'roles.json');
    this.rolesSeen = {};
    try { const j = JSON.parse(fs.readFileSync(this.rolesFile, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) this.rolesSeen = j; } catch (e) {}
    this.homeDir = opts.homeDir || os.homedir();
    this._folderModes = new Map();   // folderMode
    this.saveOwed = false; this.saveAgainMs = 5000;   // _save
    this.turnDoneMs = opts.turnDoneMs === undefined ? 1500 : opts.turnDoneMs;   // see _turnDone
    this.settleMs = opts.settleMs === undefined ? 400 : opts.settleMs;   // see _settleSoon
    this.answerMs = opts.answerMs === undefined ? 3000 : opts.answerMs;   // how long an approval answer waits for its write to flush before it is said not delivered (answer below)
    this.wakeGraceMs = opts.wakeGraceMs === undefined ? 6000 : opts.wakeGraceMs;   // see status()
    // Slash commands per folder, asked from Claude Code itself (see commandsFor).
    this.commandCache = new Map();   // folder (lower-cased) -> {at, commands}
    this.commandJobs = new Map();    // folder -> the request in flight, so two askers share one process
    this.commandGen = new Map();     // folder -> how many times its list was forgotten (forgetCommands)
    for (const c of this._load()) { for (const x of Object.values(c.held || {})) if (x) x.at = Date.now(); this.map.set(c.sessionId, this._wrap(c)); }   // (what pages hold counts from now: they say so again, or go)
    // a board that ended while a conversation worked: what was sent and had not been taken in is told as such
    for (const c of this.map.values()) if (Array.isArray(c.said) && c.said.length) this._settle(c, new Set(c.said.map((x) => x.id)));
    // ... and a Codex/Copilot/Gemini message that was queued for the next turn when the board ended: it is
    // not run by itself on the way back up, and not dropped either - it is told as unsent, to send
    // again or throw away, exactly as a Claude message the process never took in (2026-12-11)
    let queuedBack = false;
    for (const c of this.map.values()) if (Array.isArray(c.turnQueue) && c.turnQueue.length) { this._queueToUnsent(c); queuedBack = true; }
    if (queuedBack) this._save();
    // Set by the board: the fixed name of a conversation (codeOf), which another reaches it by, and whether its process is
    // to be kept running (keepAlive: a schedule of its own to come).
    this.codeOf = opts.codeOf || (() => '');
    this.keepAlive = opts.keepAlive || (() => false);
    // whether a one-time schedule of the conversation is about to run: its process is not started again just then - one
    // resumed after its time does not run (lib/crons.js)
    this.dueSoon = opts.dueSoon || (() => false);
    // The board's tool for writing to another conversation (lib/collabrelay.js): the MCP entry for this one, or null.
    // Asked at every process start / Codex turn; the server issues the token.
    this.collabMcpFor = opts.collabMcpFor || (() => null);
    // The account queue (lib/accounts.js, 2026-12-10): which account a process is started under, asked at
    // every start. {id, configDir} - no configDir is the default account, started exactly as before.
    this.accountEnv = opts.accountEnv || (() => ({ id: 'default', configDir: '' }));
    // the authorizations remembered for a folder (lib/authrules.js forCwd): given to its auto mode classifier
    this.authFor = opts.authFor || (() => []);
    // Codex conversations (provider: 'codex'): where the executable is ('' = not installed, asked again
    // at every send so installing it needs no board restart), and the skills sync run before a turn.
    this.codexBin = opts.codexBin || (() => Codex.findCodex());
    // Skills plus the portability conversion, one merged report, for the
    // provider the turn is actually for (2026-12-12: the merging lives in
    // lib/portability.js syncAll now - as a closure here it could not pass
    // the provider on, so a Codex turn also rewrote another provider's setup).
    // Converted hooks are on unless the portabilityHooks setting says off
    // (server.js); the folder rides along for the project CLAUDE.md mirror.
    // Both halves only ever report, never block.
    this.portabilityHooks = opts.portabilityHooks || (() => true);
    this.portabilityHooksSet = !!opts.portabilityHooks;   // server.js fills it in for an injected Channels too
    // Prompt/agent hooks and the model mapping (phase 4, 2026-12-19): asked
    // at sync/proxy time like the switch above; defaults on / built-in map.
    this.portabilityPromptHooks = opts.portabilityPromptHooks || (() => true);
    this.portabilityPromptHooksSet = !!opts.portabilityPromptHooks;
    // the Google Cloud project a company / Code Assist sign-in needs (server.js: the geminiProject pref): '' = none
    this.geminiProject = opts.geminiProject || (() => '');
    this.geminiProjectSet = !!opts.geminiProject;
    this.portabilityModelMap = opts.portabilityModelMap || (() => ({}));
    this.portabilityModelMapSet = !!opts.portabilityModelMap;
    // Switching the setting off removes the generated hook configs at once
    // (server.js calls this; lib/portability.js removeGeneratedHooks).
    this.disablePortabilityHooks = () => Portability.removeGeneratedHooks(this.homeDir);
    const syncFor = (provider) => (cwd) => Portability.syncAll(this.homeDir, cwd || '',
      { provider, hooks: this.portabilityHooks() !== false,
        promptHooks: this.portabilityPromptHooks() !== false, modelMap: this.portabilityModelMap() || {} });
    this.codexSync = opts.codexSync || syncFor('codex');
    // Copilot conversations (provider: 'copilot', 2026-12-11): the same, plus who is told when a
    // turn ends on the quota running out - the board turns that into the relay reminder, since
    // Copilot has no quota figures to poll (lib/copilot.js isQuotaError).
    this.copilotBin = opts.copilotBin || (() => Copilot.findCopilot());
    this.copilotSync = opts.copilotSync || syncFor('copilot');
    // Gemini conversations (provider: 'gemini', 2026-12-18): the same again; its quota
    // death is an error event too (lib/gemini.js isQuotaError), nothing to poll.
    this.geminiBin = opts.geminiBin || (() => Gemini.findGemini());
    this.geminiSync = opts.geminiSync || syncFor('gemini');
    // Antigravity conversations (provider: 'antigravity', 2026-12-27): where agy is, asked at every send as the others.
    this.agySync = opts.agySync || syncFor('antigravity');
    this.agyBin = opts.agyBin || (() => Antigravity.findAgy());
    this.claudeSync = opts.claudeSync || syncFor('claude');
    this.onQuotaExhausted = opts.onQuotaExhausted || null;   // (conv, text) - set by the server
    this.onTurnDone = opts.onTurnDone || null;   // (conv) a turn of any provider ended well and nothing has followed it a moment later (_turnDone)
    this.onTold = opts.onTold || null;   // (sessionId) it is being told how to say which files it hands over (lib/delivered.js NOTE)
    this.onTurnEnd = opts.onTurnEnd || null;   // (conv) a Codex/Copilot turn ended, however it ended - set by the server (Codex quota gathering, 2026-12-19)
    // Hand-written hooks.json/AGENTS.md integration results (2026-12-12): the
    // server turns failures into a bell notice; success is said in the
    // conversation that triggered it. Injectable ask for tests (opts.portabilityAsk).
    this.onPortabilityMerge = opts.onPortabilityMerge || null;   // (result, provider)
    this.portabilityAsk = opts.portabilityAsk || null;
    this._portaMerge = null;   // the integration in flight: one at a time, callers share it
    this.onMoved = null; this.onUnsent = null;   // onUnsent: messages Claude never took in (_settle)
    this.timer = setInterval(() => this._reap(), 60000);
    if (this.timer.unref) this.timer.unref();
  }

  _load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // (an integration conversation left behind by a crash mid-integration is throwaway: dropped, never
      // brought back as an ordinary writable conversation - review 2026-12-12)
      if (!Array.isArray(j)) throw new Error('not a list');   // (read, but not as one: kept as well)
      return j.filter((c) => c && typeof c.sessionId === 'string' && typeof c.cwd === 'string' && !c.boardInternal);
    } catch (e) { this._unread = e.code !== 'ENOENT'; return []; }   // (there, but not read: _save keeps it)
  }

  _save() {
    const data = [...this.map.values()].map((c) => ({
      sessionId: c.sessionId, cwd: c.cwd, title: c.title, createdAt: c.createdAt,
      lastResultAt: c.lastResultAt, lastSeenAt: c.lastSeenAt, changedAt: c.changedAt,
      // set by a schedule: start without asking for approvals; start as a copy of another session (see _start)
      skipPermissions: c.skipPermissions || undefined, forkOf: c.forkOf || undefined, resumeAt: c.resumeAt || undefined, rewinds: c.rewinds && c.rewinds.length ? c.rewinds : undefined, rewindAt: c.rewindAt || undefined, rewindTo: c.rewindTo || undefined,
      // what you ran with "!" and have not sent yet (noteShell)
      shellNotes: c.shellNotes && c.shellNotes.length ? c.shellNotes : undefined, shellSeq: c.shellSeq || undefined,
      // the agent role this conversation runs as (see roles()); none = an ordinary conversation
      agent: c.agent || undefined,
      authTold: c.authTold && c.authTold.length ? c.authTold : undefined,   // the kept authorizations it was ever told (_keptBlock): those taken away since are taken back in words
      model: c.model || undefined, effort: c.effort || undefined, modelSeen: c.modelSeen || undefined,   // the model it was switched to (setModel); none = Claude Code's default
      boardInternal: c.boardInternal || undefined,   // the board's own integration conversation (integratePortability): dropped at the next load
      // CLAUDE.local.md's part: the session it went to and the message of the log that carried it (promptFor, finish);
      // roleAt: the message that carried the role, where one did (not a system prompt). localInjected: from before 2026-12-28
      localInjected: c.localInjected || undefined, localFor: c.localFor || undefined, localAt: c.localAt || undefined, roleAt: c.roleAt || undefined,
      roleWas: c.roleWas && c.roleWas.length ? c.roleWas : undefined,   // the roles earlier messages of this session carried, before the one in roleFor: [{role, at}], oldest first (finish, _ungive)
      roleFor: c.roleFor || undefined,   // the role (roleText) went to this Copilot/Gemini session ('agent|session id', set once a turn carrying it ended well): not again there, again in a new session or for another role
      draft: c.draft || undefined, stash: c.stash || undefined, held: c.held && Object.keys(c.held).length ? c.held : undefined,   // what you typed in its box and have not sent (setDraft)
      // what was sent and is not in the transcript yet, and what Claude never took in (_track, _settle); no pictures
      said: c.said && c.said.length ? c.said.map(bare) : undefined, unsent: c.unsent && c.unsent.length ? c.unsent.map(bare) : undefined,
      // a Codex conversation (2026-12-11): its provider, the thread to resume, the messages the board
      // itself keeps (there is no Claude transcript to read back), and its token usage so far
      provider: c.provider || undefined, threadId: c.threadId || undefined,
      // the files its replies said they hand over, and when the turn under way began (_turnLog): kept apart from the log,
      // which holds the newest 200 items only; deliverFor: the session that was told how to say so (promptFor)
      gave: c.gave && c.gave.length ? c.gave : undefined, turnAt: c.turnAt || undefined, deliverFor: c.deliverFor || undefined,
      codexAccess: c.codexAccess || undefined, codexAppServer: c.codexAppServer || undefined,   // what the board last imposed on the thread, and that it runs app-server now (sticky-settings unstick, 2026-12-21)
      codexSticky: c.codexSticky || undefined, codexStickyFrom: c.codexStickyFrom || undefined, codexCfgFp: c.codexCfgFp || undefined,   // the exact values the board last imposed/aligned, and the user config fingerprint then (red-blue 2026-12-21)
      codexActual: c.codexActual || undefined, codexWant: c.codexWant || undefined, codexAlignRetry: c.codexAlignRetry || undefined,   // what Codex last reported vs the user's config then (a downgrade the mode line must show, review 2026-12-21), and an override-ignored retry already spent
      // an edit whose thread/revert went out and was never answered: the next turn asks Codex whether it went back (lib/chat.js)
      revertUnsure: c.revertUnsure || undefined,
      log: c.log && c.log.length ? trimLog(c.log) : undefined, codexUsage: c.codexUsage || undefined,
      // messages queued for the next Codex/Copilot/Gemini turn (2026-12-11): kept with the conversation, so
      // a restart tells them as unsent instead of losing them; the log gets them only when they run
      turnQueue: c.turnQueue && c.turnQueue.length ? c.turnQueue.slice(-20) : undefined,
      hookContext: c.hookContext && c.hookContext.length ? c.hookContext.slice(-10) : undefined,   // proxied-hook context waiting for the next prompt (lib/boardhooks.js)
      ctxInfo: c.ctxInfo || undefined,   // context fill the provider reported (2026-12-22)
      // compactions counted: a number (0 included) is a count the board watched from the start,
      // undefined is a conversation from before counting existed - unknown, never a fake 0;
      // compactPartial: counting started late, so the number is a floor (red-blue 2026-12-22)
      compactCount: typeof c.compactCount === 'number' ? c.compactCount : undefined, compactPartial: c.compactPartial || undefined,
      msgCount: typeof c.msgCount === 'number' ? c.msgCount : undefined, msgPartial: c.msgPartial || undefined, cutAt: c.cutAt || undefined,
      copilotSessionId: c.copilotSessionId || undefined, copilotUsage: c.copilotUsage || undefined, copilotAccess: c.copilotAccess || undefined,   // a Copilot conversation's session to resume, its usage (credits unknown unless reported), and a board-imposed mode still to unstick (red-blue 2026-12-22: unpersisted, a restart forgot the yolo/allow-all it owed)
      geminiSessionId: c.geminiSessionId || undefined, geminiUsage: c.geminiUsage || undefined, geminiAccess: c.geminiAccess || undefined,   // a Gemini conversation's session to resume, its token usage as reported, and the same unstick marker
      agySessionId: c.agySessionId || undefined, agyUsage: c.agyUsage || undefined, agyAccess: c.agyAccess || undefined,   // an Antigravity conversation's: the same three
      // ... and for 編輯重送 and the role (2026-12-28): agyTip {sid, step} - the last turn its session was sent and the id of one
      // of that turn's steps ('' when it said none), what the next message's branch point is read from; agySys {sid,
      // role} - the role that session's system prompt was opened with (session/new's append; a branch inherits it)
      agyTip: c.agyTip || undefined, agySys: c.agySys || undefined,
      // a cross-provider handoff (lib/handoff.js, 2026-12-11): the original is marked handed off (and to
      // which continuation), the continuation remembers where it came from - both shown in the list, both
      // kept across a restart so a handed-off conversation is not handed off again
      handedOff: c.handedOff || undefined, handedFrom: c.handedFrom || undefined,
    }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      // the list as it was could not be read at the start: what was in it is not in this one, so it is kept beside it
      // before it is written over (it cannot be: not written over, tried again)
      if (this._unread && fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.unread-' + Date.now());
      this._unread = false;
      fs.renameSync(tmp, this.file);
      this.saveOwed = false;
    } catch (e) {
      // not written down (a full disk, a file held): tried again until it is, whatever changed last (saveOwed: /api/mode says so)
      this.saveOwed = true;
      if (!this._saveAgain) { this._saveAgain = setTimeout(() => { this._saveAgain = null; this._save(); }, this.saveAgainMs); if (this._saveAgain.unref) this._saveAgain.unref(); }
    }
  }

  // Authorizations remembered changed: a quiet conversation's process (in that folder, or any) is ended, so its next
  // message starts it with them; one kept running is started again by _reap - at once, ended by hand (_endedByHand), not
  // after the wait for one that keeps ending. One at work takes them at its next start, and so does one whose last message
  // Claude has not taken in yet (as active(): it would be lost with the process - review 2026-12-08).
  // -> how many were ended
  restartQuiet(cwd) {
    const { norm } = require('./authrules'), at = cwd ? norm(cwd) : '';
    let n = 0;
    for (const c of this.map.values()) {
      if (!c.proc || this.status(c) !== 'idle' || c.pending.size || c.tasks.size || (at && norm(c.cwd) !== at)) continue;
      if (c._proxy || (c.turnQueue && c.turnQueue.length)) { c.restartWhenIdle = true; continue; }   // takes the new rules at its next start, not never (red-blue 2026-12-24)
      if ((c.said || []).some((x) => Date.now() - x.at < 120000)) continue;
      // let go of at once, as setModel does: a message sent before the old process is gone starts a new one with the
      // rules, not written into the one that is closing (review 2026-12-08: it could be lost, or answered without them)
      const p = c.proc; c.proc = null; this._endedByHand(c); this._settleSoon(c, p);
      try { p.stdin.end(); } catch (e) {} this.killTree(p);
      this._setState(c, 'off'); n++;
    }
    return n;
  }


  _wrap(c) {
    return Object.assign({ title: '', createdAt: Date.now(), lastResultAt: 0, lastSeenAt: 0, changedAt: Date.now() }, c,
      { proc: null, state: 'off', pending: new Map(), tasks: new Map(), listeners: new Set(), lastActivity: Date.now(), stderr: '' });
  }

  _saveWindows() { try { fs.mkdirSync(path.dirname(this.windowsFile), { recursive: true }); fs.writeFileSync(this.windowsFile, JSON.stringify(this.modelWindows, null, 2)); } catch (e) {} }

  has(sid) { return this.map.has(sid); }
  get(sid) { return this.map.get(sid) || null; }
  list() { return [...this.map.values()]; }

  create(cwd, sessionId, opts = {}) {
    const c = this._wrap({ sessionId: sessionId || crypto.randomUUID(), cwd, provider: isTurnProvider(opts.provider) ? opts.provider : undefined,
      compactCount: COUNTS_COMPACTIONS.includes(opts.provider) ? 0 : undefined, msgCount: isTurnProvider(opts.provider) ? 0 : undefined,
      title: typeof opts.title === 'string' ? opts.title.slice(0, 120) : undefined,
      handedFrom: opts.handedFrom && typeof opts.handedFrom === 'object' ? opts.handedFrom : undefined });
    this.map.set(c.sessionId, c);
    this._save();
    return c;
  }

  // The agent roles a conversation in this folder can be started as: [{name, from}], from = 'project' (the folder's
  // .claude/agents), 'user' (~/.claude/agents), 'plugin' (brought by a plugin). Two sources, joined: the role files,
  // read now; and the list Claude Code itself reported the last time a conversation was started in the folder, which
  // is the only place a plugin's roles show (so those appear after the first conversation there). The built-in
  // helpers (search, planning ...) are left out: they are not something to hand a piece of work to.
  roles(cwd, withFile) {
    const names = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).filter((n) => ROLE_NAME.test(n)); } catch (e) { return []; } };
    const project = names(path.join(cwd, '.claude', 'agents')), user = names(path.join(this.homeDir, '.claude', 'agents'));
    const seen = Array.isArray(this.rolesSeen[String(cwd).toLowerCase()]) ? this.rolesSeen[String(cwd).toLowerCase()].filter((n) => typeof n === 'string' && ROLE_NAME.test(n)) : [];
    const out = new Map();
    for (const n of project) out.set(n, 'project');
    for (const n of user) if (!out.has(n)) out.set(n, 'user');
    for (const n of seen) if (!out.has(n) && n.includes(':')) out.set(n, 'plugin');
    // What each is for: the description line at the top of its role file. A plugin's role file is in that plugin's installed folder.
    const desc = (file) => { try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(8192); const n = fs.readSync(fd, b, 0, 8192, 0); fs.closeSync(fd); const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(b.toString('utf8', 0, n).replace(/^\uFEFF/, '')); const m = head && /^description:\s*(.+)$/m.exec(head[1]); return m ? m[1].trim().replace(/^["'>|]+\s*|["']+$/g, '').replace(/\s+/g, ' ').slice(0, 200) : ''; } catch (e) { return ''; } };
    let installed = null;
    const pluginFile = (name) => {
      const [plugin, role] = name.split(':');
      if (installed === null) { try { installed = JSON.parse(fs.readFileSync(path.join(this.homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {}; } catch (e) { installed = {}; } }
      for (const [id, list] of Object.entries(installed)) { if (id.split('@')[0] !== plugin) continue; for (const x of Array.isArray(list) ? list : []) { const f = x && x.installPath ? path.join(x.installPath, 'agents', role + '.md') : ''; if (f && fs.existsSync(f)) return f; } }
      return '';
    };
    const fileOf = (name, from) => (from === 'project' ? path.join(cwd, '.claude', 'agents', name + '.md') : from === 'user' ? path.join(this.homeDir, '.claude', 'agents', name + '.md') : pluginFile(name));
    return [...out.entries()].filter(([n]) => !BUILT_IN_ROLES.has(n)).map(([name, from]) => { const f = fileOf(name, from); return Object.assign({ name, from, desc: f ? desc(f) : '' }, withFile ? { file: f } : {}); });
  }

  // A role for a Codex/Copilot/Gemini conversation (2026-12-22: chosen, it was kept and never used - only Claude's start
  // passes --agent). Those have no main-conversation agent of their own, so the role file's text (its frontmatter left
  // out) is what they are given: Codex as developer instructions on every thread start/resume, Copilot and Gemini on
  // the conversation's first prompt. Claude-only fields (tools, model, permissionMode) do not carry over. -> text | ''
  roleText(c) {
    if (!c || !c.agent || !ROLE_NAME.test(c.agent)) return '';
    const r = this.roles(c.cwd, true).find((x) => x.name === c.agent);
    let body = ''; try { body = r && r.file ? fs.readFileSync(r.file, 'utf8').replace(/^\uFEFF/, '') : ''; } catch (e) {}
    body = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim().slice(0, 30000);
    if (!body) return '';
    return '你在這個對話裡的角色是「' + c.agent + '」' + (r.desc ? '（' + r.desc + '）' : '') + '。整個對話都照下面的角色設定做事：\n\n' + body;
  }

  // Sets (or with '' clears) the role of a conversation. Only before anything was said in it: a conversation does not change role halfway.
  setAgent(sid, name) {
    const c = this.map.get(sid);
    if (!c) return { ok: false, error: '這不是看板裡的對話' };
    if (!this.isEmpty(c)) return { ok: false, error: '對話已經開始了，角色只能在送出第一句話之前選' };
    if (name && !this.roles(c.cwd).some((r) => r.name === name)) return { ok: false, error: '這個資料夾沒有這個角色：' + String(name).slice(0, 80) };
    c.agent = name || undefined;
    this._save();
    return { ok: true, agent: c.agent || '' };
  }

  // Forget a channel. The session itself (its transcript) is untouched.
  // Takes a conversation off the board only if nothing was ever said in it: no message sent or waiting,
  // no process started, no reply, no transcript. For the "+" pressed and then left alone. -> whether it was removed.
  removeIfEmpty(sid) {
    const c = this.map.get(sid);
    return !!c && this.isEmpty(c) && this.remove(sid);
  }

  // A conversation that has not started: nothing was ever sent in it. It is a place to type the first message,
  // not a session yet - the list does not show it, and one nobody is looking at is forgotten (see _reap).
  // Words you typed yourself and have not sent make it not empty: it is kept, listed, and the words are there when you
  // come back (2026-11-19: "I wrote something and it was closed" - a new conversation was closed on leaving even with
  // a message typed in its box, and the message went with it).
  isEmpty(c) {
    if (c.title || c.draft || c.stash || this.held(c) || (c.unsent && c.unsent.length) || (c.turnQueue && c.turnQueue.length) || c.proc || c.lastResultAt || c.pending.size || c.tasks.size || (c.shellNotes && c.shellNotes.length)) return false;
    if (isTurnProvider(c.provider)) return !(c.threadId || c.copilotSessionId || c.geminiSessionId || c.agySessionId) && !(c.log && c.log.length);   // no transcript of its own: the board's log is the record
    return !this.transcriptOf(c.sessionId, c.cwd);
  }


  // What is in its box and not sent, kept by the board (the page sends it as you type). '' = nothing. -> boolean
  // from: {page, n} - which page, and the number of its save: one older than what that page already saved is not taken (a
  // slow one coming in after the words were deleted brought them back - 2026-12-22). Kept in memory only.
  // from.same: a page being left says what its box holds, saved before and not changed since. Taken only when another
  // message going out had cleared it (_draftSent): deleted or changed on another device, that stays as it is.
  setDraft(sid, text, from) {
    const c = this.map.get(sid);
    if (!c) return false;
    if (from && from.same) {
      if (!c.draftCut || c.draft || !String(text || '').trim()) return true;
      from = null;
    }
    if (from && typeof from.page === 'string' && from.page && Number.isSafeInteger(from.n)) {
      const seen = this.draftNo || (this.draftNo = new Map()), key = sid + '|' + from.page.slice(0, 80);
      if ((seen.get(key) || 0) > from.n) return true;
      seen.delete(key); seen.set(key, from.n); if (seen.size > 500) seen.delete(seen.keys().next().value);
    }
    c.draftCut = false;
    const t = String(text || '').slice(0, KEPT_MAX);
    if ((c.draft || '') === (t.trim() ? t : '')) return true;
    c.draft = t.trim() ? t : '';
    this._save();
    return true;
  }

  // A message of yours went: the draft is cleared. draftCut: the words cleared were not the ones sent (typed in a box still
  // open elsewhere, or beside a resend) - the page that holds them may give them back (setDraft same).
  _draftSent(c, sent) {
    if (c.draft) c.draftCut = !String(sent || '').includes(c.draft.trim());
    c.draft = '';
  }

  // How many pictures and files a page holds for it, not sent (in its box, or put aside): the board has no copy of them,
  // only that they are there, so the conversation is not closed under them. Page by page: another page open on it has
  // none, and says nothing of this one's. Said again every minute by a page that still holds some. -> boolean
  setHeld(sid, page, n, now = Date.now()) {
    const c = this.map.get(sid);
    if (!c || !/^[\w-]{4,40}$/.test(String(page))) return false;
    const v = Math.max(0, Math.min(99, Math.floor(Number(n)) || 0)), h = Object.assign({}, c.held), was = h[page] ? h[page].n : 0;
    if (v) h[page] = { n: v, at: now }; else delete h[page];
    const keys = Object.keys(h).sort((a, b) => h[a].at - h[b].at); for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete h[k];
    c.held = h;
    if (was !== v) this._save();
    return true;
  }
  // freshMs: only what a page has said within that time (a page that went without a word is not told about for ever)
  held(c, freshMs, now = Date.now()) { return Object.values(c.held || {}).reduce((t, x) => t + (x && x.n > 0 && (!freshMs || now - x.at < freshMs) ? x.n : 0), 0); }

  // What was put aside from its box (Ctrl+S, as in a terminal): one place, put back when asked or after the next message
  // goes. '' = nothing. Too long to be kept whole: not kept at all, and said so (the page still has it). -> boolean
  setStash(sid, text) {
    const c = this.map.get(sid);
    if (!c) return false;
    const t = String(text || ''), v = t.trim() ? t : '';
    if (v.length > KEPT_MAX) return false;
    if ((c.stash || '') === v) return true;
    c.stash = v;
    this._save();
    return true;
  }

  remove(sid) {
    const c = this.map.get(sid);
    if (!c) return false;
    this._stopMonitors(c);
    this.stop(sid);
    if (Array.isArray(c.said) && c.said.length) this._settle(c, new Set(c.said.map((x) => x.id)));   // what Claude had not taken in: who sent it is told (onUnsent), while there still is a conversation to ask
    for (const res of c.listeners) { try { res.end(); } catch (e) {} }
    this.map.delete(sid);
    for (const x of (c.said || []).concat(c.unsent || [])) this._dropPics(x);
    this._save();
    if (this.onGone) { try { this.onGone(sid); } catch (e) {} }
    return true;
  }

  // busy = Claude is working; waiting = an approval is pending;
  // idle / off = the turn is over (off: no process, the next message resumes).
  // background = the turn is over, but subagents or background commands it
  //   started are still running. Claude Code wakes the conversation by itself
  //   when they finish and it reports then (measured 2026-11-12), so this is
  //   NOT idle: the process must be kept, and the page must not say "standing by".
  status(c) {
    if (c.pending.size) return 'waiting';
    if (c.state === 'busy') return 'busy';
    // The last background task ending is followed, a moment later, by the turn
    // in which Claude reports it. For that moment the conversation is neither
    // "has tasks" nor "busy" yet; wakeUntil bridges it so it is not shown (or
    // stopped) as idle in between.
    return this._bgWork(c) ? 'background' : 'idle';
  }

  // Conversations that would lose work if their process were ended now.
  active() {
    // (also one whose last message Claude has not taken in: between two turns it looks idle while the message waits in
    // Claude Code's queue - an update of the board then lost it. A couple of minutes at most - 2026-11-23)
    const waits = (c) => (c.said || []).some((x) => Date.now() - x.at < 120000);
    return [...this.map.values()].filter((c) => c.proc && (this.status(c) !== 'idle' || waits(c)))
      .map((c) => ({ sessionId: c.sessionId, title: c.title, status: this.status(c), tasks: c.tasks.size }));
  }

  _taskList(c) {
    // Running ones, then the ones that ended in the last DONE_KEEP_MS (so their output can still be looked at).
    const now = Date.now();
    c.doneTasks = (c.doneTasks || []).filter((t) => now - t.endedAt < DONE_KEEP_MS);
    const view = (t) => ({ id: t.id, kind: t.kind, name: t.name, description: t.description, lastTool: t.lastTool, toolUses: t.toolUses, startedAt: t.startedAt, background: t.background,
      done: !!t.endedAt, endedAt: t.endedAt || 0, status: t.status || '', canOpen: t.kind === 'command' && !!this._taskFile(c, t) });
    return [...c.tasks.values()].map(view).concat(c.doneTasks.map(view));
  }

  // Where a background command's output is being written. Claude Code names the file twice: in the result
  // of the tool call that started the command ("Output is being written to: …", while it runs), and in
  // the notice that it ended (output_file). Seen 2026-11-13.
  _taskFile(c, t) { return t.output || (t.toolUseId && c.bgOut && c.bgOut.get(t.toolUseId)) || ''; }

  // A background command, for looking at: {description, command, path, running, status, summary} or null.
  // The path is one this process learned from Claude Code for this conversation - never one a caller supplies.
  taskInfo(sid, id) {
    const c = this.map.get(sid);
    if (!c) return null;
    this._taskList(c);
    const t = c.tasks.get(id) || (c.doneTasks || []).find((x) => x.id === id);
    if (!t) return null;
    return { description: t.description, kind: t.kind, command: (t.toolUseId && c.bgCmd && c.bgCmd.get(t.toolUseId)) || '', path: this._taskFile(c, t), running: !t.endedAt, status: t.status || '', summary: t.summary || '', startedAt: t.startedAt, endedAt: t.endedAt || 0 };
  }

  // What the conversation has running besides the reply itself: subagents and
  // background commands, as Claude Code reports them (system/task_* events).
  // Work a subagent starts for itself is left out: its parent is what is shown.
  _onTask(c, e) {
    const before = JSON.stringify(this._taskList(c));
    const id = typeof e.task_id === 'string' ? e.task_id : '';
    const kindOf = (t) => (t === 'local_agent' ? 'agent' : 'command');
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    if (e.subtype === 'task_started' && id && !e.owned_by_subagent && !e.parent_task_id) {
      c.tasks.set(id, { id, kind: kindOf(e.task_type), name: str(e.subagent_type, 80), description: str(e.description, 200), lastTool: '', toolUses: 0, startedAt: Date.now(), background: !!e.is_backgrounded, toolUseId: str(e.tool_use_id, 80) });
    } else if (e.subtype === 'task_progress' && c.tasks.has(id)) {
      const t = c.tasks.get(id);
      t.lastTool = str(e.last_tool_name, 80);
      if (e.usage && Number.isFinite(e.usage.tool_uses)) t.toolUses = e.usage.tool_uses;
      if (typeof e.description === 'string' && e.description) t.doing = str(e.description, 200);
    } else if ((e.subtype === 'task_notification' && e.status) || (e.subtype === 'task_updated' && e.patch && e.patch.status && e.patch.status !== 'running')) {
      // Kept for a while after it ends, with where its output is: "what did that command print" is asked afterwards.
      const t = c.tasks.get(id);
      const done = (c.doneTasks = c.doneTasks || []);
      const rec = t || done.find((x) => x.id === id);
      if (rec) {
        rec.endedAt = rec.endedAt || Date.now();
        rec.status = str(e.status || (e.patch && e.patch.status), 40) || rec.status || 'completed';
        if (e.output_file) rec.output = str(e.output_file, 1000);
        if (e.summary) rec.summary = str(e.summary, 300);
        if (t) { done.unshift(t); if (done.length > 5) done.length = 5; }
      }
      c.tasks.delete(id);
    } else if (e.subtype === 'background_tasks_changed' && Array.isArray(e.tasks)) {
      // The authoritative list of what is still running in the background.
      const still = new Set(e.tasks.map((t) => t && t.task_id));
      for (const t of c.tasks.values()) if (t.background && !still.has(t.id)) c.tasks.delete(t.id);
      for (const t of e.tasks) {
        if (t && typeof t.task_id === 'string' && !c.tasks.has(t.task_id)) c.tasks.set(t.task_id, { id: t.task_id, kind: kindOf(t.task_type), name: str(t.subagent_type, 80), description: str(t.description, 200), lastTool: '', toolUses: 0, startedAt: Date.now(), background: true });
      }
    }
    if (JSON.stringify(this._taskList(c)) !== before) {
      if (!c.tasks.size && this.wakeGraceMs > 0) {
        c.wakeUntil = Date.now() + this.wakeGraceMs; c.wakeMid = c.state === 'busy';   // (over in the middle of a turn: that turn is not the one that reports it - _setState)
        // (a change that waited for this work, and no turn followed to bring it: now)
        const t = setTimeout(() => { if (this.map.get(c.sessionId) !== c) return; if (c.restartWhenIdle && c.state === 'idle' && !this._bgWork(c)) this._setState(c, 'idle'); else this._emit(c, { type: 'state', status: this.status(c) }); }, this.wakeGraceMs + 50);
        if (t.unref) t.unref();
      }
      c.changedAt = Date.now();
      this._emit(c, { type: 'tasks', tasks: this._taskList(c) });
      this._emit(c, { type: 'state', status: this.status(c) });
    }
  }

  // A provider background command (Codex background terminal, Copilot
  // async shell, Gemini is_background shell - lib/codex.js, lib/copilot.js,
  // lib/gemini.js) joins the same list Claude's task_* events feed, so the
  // info panel draws all four the same way. state: running | completed |
  // failed | killed, as the provider itself reported it.
  _providerBg(c, bg, description) {
    if (!bg || !bg.id || !bg.state) return;
    const before = JSON.stringify(this._taskList(c));
    if (bg.state === 'running') {
      if (!c.tasks.has(bg.id)) c.tasks.set(bg.id, { id: bg.id, kind: 'command', name: '', description: String(description || '').slice(0, 200), lastTool: '', toolUses: 0, startedAt: Date.now(), background: true });
    } else {
      const t = c.tasks.get(bg.id);
      if (t) {
        t.endedAt = Date.now(); t.status = bg.state;
        const done = (c.doneTasks = c.doneTasks || []);
        done.unshift(t); if (done.length > 5) done.length = 5;
        c.tasks.delete(bg.id);
      }
    }
    if (JSON.stringify(this._taskList(c)) !== before) {
      c.changedAt = Date.now();
      this._emit(c, { type: 'tasks', tasks: this._taskList(c) });
      this._emit(c, { type: 'state', status: this.status(c) });
    }
  }

  unread(c) { return c.lastResultAt > c.lastSeenAt; }

  seen(sid) {
    const c = this.map.get(sid);
    if (c && c.lastSeenAt < c.lastResultAt) { c.lastSeenAt = Date.now(); this._save(); }
  }

  // The original of a cross-provider handoff stays on the board, marked (lib/handoff.js, 2026-12-11):
  // nothing is deleted, and the mark is what stops it being handed over a second time.
  markHandedOff(sid, info) {
    const c = this.map.get(sid); if (!c) return false;
    c.handedOff = { toProvider: String(info && info.toProvider || ''), toSessionId: String(info && info.toSessionId || ''), at: (info && info.at) || Date.now(), summaryKind: String(info && info.summaryKind || '') };
    this._save();
    this._emit(c, { type: 'state', status: this.status(c) });
    return true;
  }

  // One turn, asked by the board itself, with the reply handed back as text (2026-12-11: the handoff
  // summary the old provider writes). Only at a turn boundary - a busy conversation's reply would be that
  // turn's, not this question's - and bounded, so a stuck turn rejects instead of holding a relay for ever.
  // The turn is a real one in the conversation (it shows there, and costs what a turn costs): hiding it
  // would make the original's history lie about what was asked of it.
  ask(sid, text, o = {}) {
    const c = this.map.get(sid);
    if (!c) return Promise.reject(new Error('no such channel'));
    if (c.proc && (this.status(c) === 'busy' || c.pending.size)) return Promise.reject(new Error('這一輪還沒結束'));
    const timeoutMs = o.timeoutMs === undefined ? 5 * 60000 : o.timeoutMs;
    return new Promise((resolve, reject) => {
      const parts = [];
      let settled = false;
      const res = {
        write: (line) => {
          let ev; try { ev = JSON.parse(String(line).replace(/^data: /, '')); } catch (e) { return; }
          if (ev.type === 'assistant' && ev.text) parts.push(ev.text);
          else if (ev.type === 'result') finish(ev.isError ? new Error(ev.text || '這一輪失敗了') : null);
          else if (ev.type === 'error' && !parts.length) finish(new Error(ev.text || '出錯了'));
        },
        on: () => {},
      };
      const timer = setTimeout(() => { if (o.stopOnTimeout) { try { this.stop(sid); } catch (e) {} } finish(new Error(o.stopOnTimeout ? '等太久了，這一項先結束' : '等太久了')); }, timeoutMs);
      if (timer.unref) timer.unref();
      const finish = (err) => {
        if (settled) return; settled = true;
        clearTimeout(timer);
        c.listeners.delete(res);
        if (err) reject(err); else resolve(parts.join('\n\n').trim());
      };
      c.listeners.add(res);
      const sent = this.send(sid, text, undefined, '', '', { internal: true });   // the one way into a board-internal conversation (send above)
      if (!sent.ok) finish(new Error(sent.error || '送不出去'));
    });
  }

  // Switch-time AI integration of hand-written hooks.json/AGENTS.md with the
  // converted output (2026-12-12, lib/portability.js integrateConflicts): run
  // when a relay/manual switch lands on Codex/Copilot/Gemini and on the first turn
  // that needs one of them. The asking is done by a throwaway conversation
  // under the TARGET provider - it is that provider's file being integrated,
  // and the conversation is removed afterwards so the board is not littered.
  // One integration at a time: a turn starting mid-integration shares the
  // promise instead of asking twice (the temp conversation's own turn sync
  // sees the same conflicts, and must not recurse). Never throws, never
  // blocks the switch: failures keep the hand-written file and are reported.
  // -> {merged: [{dest, backup}], failed: [{dest, why}], conflicts: n}
  integratePortability(provider, cwd, o = {}) {
    if (!isTurnProvider(provider)) return Promise.resolve({ merged: [], failed: [], conflicts: 0 });
    if (!isConverted(provider)) return Promise.resolve({ merged: [], failed: [], conflicts: 0 });   // a provider nothing is converted for: nothing to integrate, and lib/portability.js is not asked about one it would take for Codex and Copilot
    // One at a time, but each (provider, folder) its own: the same pair in flight is shared;
    // another pair waits its turn behind it instead of being handed the first one's result
    // (review 2026-12-12: a manual switch to Copilot during a Codex integration got the
    // Codex result and Copilot's files were never integrated). The in-flight mark goes up
    // BEFORE the work starts, so a turn starting meanwhile does not start another.
    const key = provider + '|' + String(cwd || '').toLowerCase();
    this._portaKeys = this._portaKeys || new Map();
    if (this._portaKeys.has(key)) return this._portaKeys.get(key);
    const behind = this._portaMerge || Promise.resolve();
    let settle;
    const run = new Promise((resolve) => { settle = resolve; });
    this._portaKeys.set(key, run);
    this._portaMerge = run;
    behind.catch(() => {}).then(() => (async () => {
      let report;
      try { report = Portability.syncPortability(this.homeDir, cwd || '', { provider, hooks: this.portabilityHooks() !== false }); }
      catch (e) { return { merged: [], failed: [], conflicts: 0 }; }
      if (!report.conflicts || !report.conflicts.length) return { merged: [], failed: [], conflicts: 0 };
      let temp = null;
      try {
        // Antigravity: not in a conversation of its own. A session's plan mode does not keep agy from writing files
        // (measured, lib/antigravity.js), so the one question is asked the way 順便問 asks it - a run started in the
        // board's folder where every tool is refused (lib/hookhandlers.js judgeCwd), the prompt whole, the answer as text.
        const askAgy = (prompt) => require('./aside').askOnce('antigravity', cwd || this.homeDir, prompt,
          { home: this.homeDir, bin: this.agyBin() || undefined, env: require('./keep').cleanEnv(process.env), spawn: o.spawn, timeLimit: o.timeoutMs || 5 * 60000 })
          .then((r) => { if (!r || !r.ok) throw new Error((r && r.error) || 'Antigravity 沒有回答'); return r.answer; });
        const ask = o.ask || this.portabilityAsk || (provider === 'antigravity' ? askAgy : null) || ((prompt) => {
          if (!temp) { temp = this.create(cwd || this.homeDir, undefined, { provider, title: '（看板）設定整合' }); temp.boardInternal = true; }   // read-only, no sync of its own (effectiveMode, _turnRun)
          return this.ask(temp.sessionId, prompt, { timeoutMs: o.timeoutMs === undefined ? 5 * 60000 : o.timeoutMs });
        });
        const result = await Portability.integrateConflicts(this.homeDir, cwd || '', ask,
          { report, provider, hooks: this.portabilityHooks() !== false, force: !!o.force,
            promptHooks: this.portabilityPromptHooks() !== false, modelMap: this.portabilityModelMap() || {} });
        if (this.onPortabilityMerge) { try { this.onPortabilityMerge(result, provider); } catch (e) {} }
        return result;
      } catch (e) {
        const result = { merged: [], failed: report.conflicts.map((c) => ({ dest: c.dest, why: 'AI 整合沒有完成（' + String((e && e.message) || e).slice(0, 120) + '），手寫原檔保留不動' })), conflicts: report.conflicts.length };
        if (this.onPortabilityMerge) { try { this.onPortabilityMerge(result, provider); } catch (x) {} }
        return result;
      } finally {
        if (temp) { try { this.remove(temp.sessionId); } catch (e) {} }
      }
    })()).then((result) => result, () => ({ merged: [], failed: [], conflicts: 0 })).then((result) => {
      this._portaKeys.delete(key);
      if (this._portaMerge === run) this._portaMerge = null;
      settle(result);
    });
    return run;
  }

  // While the board asks which files were handed over (askDelivered), neither the question nor the answer goes to a page,
  // and the conversation is shown as idle (asked 2026-12-27: 「在背景執行就好了」). A step, a permission asked for or an
  // error is shown as ever. c.ask: 'wait' its answer is to come, 'said' it came. You said something meanwhile (askTurn
  // off): only that answer is kept back, what follows it is said to you.
  shownStatus(c) { const s = this.status(c); return c.askTurn && s === 'busy' ? 'idle' : s; }
  _emit(c, ev) {
    if (ev.type === 'user' && Delivered.isAsk(ev.text)) return;
    if (c.ask && (ev.type === 'delta' || ev.type === 'thinking' || ev.type === 'assistant')) {
      if (ev.type === 'assistant') c.ask = c.askTurn ? 'said' : '';
      return;
    }
    if (ev.type === 'state') ev = Object.assign({}, ev, { status: this.shownStatus(c) });
    if (ev.type === 'result') ev = Object.assign({}, ev, { at: c.lastResultAt || 0 });   // (which reply this is: the page knows by it the list's is on it)
    const line = 'data: ' + JSON.stringify(ev) + '\n\n';
    for (const res of c.listeners) { try { res.write(line); } catch (e) {} }
    this._noteStatus(c);
  }

  // Whoever wants to know when a conversation goes from one state to another (the notification centre) sets
  // onStatus(c, from, to); onGone(sessionId) is called when one is taken off the board. Told at the moment it
  // happens - everything that changes a conversation's state passes through _emit.
  _noteStatus(c) {
    if (!this.onStatus) return;
    const to = this.status(c), from = c.lastStatus || 'idle';
    if (to === from) return;
    c.lastStatus = to;
    // (the board asking which files were handed over is no turn of yours: 「做完了」 said a moment ago stands, nothing rings twice)
    if (c.askTurn && from !== 'waiting' && to !== 'waiting') return;
    try { this.onStatus(c, from, to); } catch (e) {}
  }

  _setState(c, state) {
    // a change of permission mode asked for while it was busy (setBypass): the process is ended once the turn is over
    // (not while it has background work running - a subagent, a command: ending the process would lose it; it is ended
    // at the turn after that work is over - review 2026-12-10 - or, when no turn follows, a few seconds after: _onTask)
    // (work that ended in the middle of this turn: Claude may be about to report it in one of its own, waited for as
    // _bgWork does; the turn that did report it is over: now)
    if (state === 'busy' && c.state !== 'busy') c.wakeMid = false;
    if (state === 'idle' && c.restartWhenIdle && c.proc && !c.pending.size && !(c.tasks && c.tasks.size) && !(c.wakeMid && this._bgWork(c))) {
      c.restartWhenIdle = false; const p = c.proc; c.proc = null; this._endedByHand(c); try { p.stdin.end(); } catch (e) {} this.killTree(p); state = 'off';
    }
    // The flag names the process it was set on (2026-12-11): once that process is gone - ended by
    // itself, stopped, let go for a model/mode change - the next one starts with the change already
    // in it, and a flag left standing would end that new process at its first idle for nothing.
    if (state === 'off' || (state === 'idle' && !c.proc)) c.restartWhenIdle = false;
    if (c.state !== state) { c.state = state; c.changedAt = Date.now(); }
    this._emit(c, { type: 'state', status: this.status(c) });
  }

  subscribe(sid, res) {
    const c = this.map.get(sid);
    if (!c) return false;
    c.listeners.add(res);
    res.write('data: ' + JSON.stringify({ type: 'state', status: this.shownStatus(c) }) + '\n\n');
    res.write('data: ' + JSON.stringify({ type: 'tasks', tasks: this._taskList(c) }) + '\n\n');
    for (const p of c.pending.values()) res.write('data: ' + JSON.stringify(this._permissionEvent(p)) + '\n\n');
    res.write('data: ' + JSON.stringify({ type: 'shell', notes: c.shellNotes || [] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ type: 'unsent', list: this._unsentList(c) }) + '\n\n');
    res.on('close', () => c.listeners.delete(res));
    return true;
  }

  // Approval cards still up when their process ends (stop, death, turn
  // over): taken down on the page, not left asking about a dead request.
  _clearPending(c) {
    for (const [id, r] of c.pending) { r._dead = true; this._emit(c, { type: 'permission-done', requestId: id, allow: false }); }
    c.pending.clear();
  }

  // One notice sentence per event, not once per conversation for ever
  // (review 2026-12-21): the same thing happening again on a later turn
  // is said again - a downgrade noticed in January must not silence the
  // same downgrade in February - while repeats inside one event (an
  // unsupported request asked twice in one turn, a failed answer pressed
  // again at once) are still written once, so the log does not fill with
  // copies. scope 'warning' is an ongoing condition a provider repeats
  // every turn (a clamped hook timeout): that one cools down for half an
  // hour instead of following every turn. The event boundary is the turn
  // sequence (_turnRunBody/finish and a delivered answer advance it).
  // emit=false where the caller emits the event itself (applyEvents).
  _noticeOnce(c, text, emit = true, scope = 'event', extra, keyText) {
    const seen = c._noticeSeen || (c._noticeSeen = new Map());
    // keyText: dedupe on what the notice is about, not its wording - the
    // hook-trust card carries a count, and trusting one of three hooks
    // changed the text and re-carded inside the cooldown (red-blue 2026-12-22)
    const key = scope + '\n' + (keyText || text), prev = seen.get(key), now = Date.now();
    if (prev && (scope === 'warning' ? now - prev.at < 1800000
      : prev.seq === (c._noticeSeq || 0) && now - prev.at < 600000)) return false;
    seen.set(key, { at: now, seq: c._noticeSeq || 0 });
    if (seen.size > 100) seen.delete(seen.keys().next().value);   // bounded, as the log is
    // extra: a card's own fields (the Codex hook-trust card's copyable
    // command, 2026-12-22) ride in the log and the event alike, so the
    // button is still there after a reload, not only live. Only the board's
    // own fixed command may ride: a provider-supplied cmd would be a
    // copy-and-paste-into-your-terminal injection (red-blue 2026-12-22).
    const more = extra && extra.cmd === '/hooks' ? { cmd: '/hooks' } : {};
    this._turnLog(c, Object.assign({ role: 'notice', text }, more));
    if (emit) this._emit(c, Object.assign({ type: 'notice', text }, more));
    return true;
  }

  _permissionEvent(p) {
    // A provider's own approval request (Codex app-server, 2026-12-21): the
    // card text and scopes were built by its adapter from what it asked.
    if (p.card) return { type: 'permission', requestId: p.request_id, tool: p.card.tool, text: p.card.text, where: p.card.where, notes: p.card.notes, scopes: p.card.scopes };
    if (p.questions) return { type: 'permission', requestId: p.request_id, tool: 'AskUserQuestion', questions: p.questions };
    const r = p.request || {};
    const { toolSummary, questionsOf } = require('./history');
    // Claude asking you to choose (AskUserQuestion) arrives through the same
    // door as an approval. It is passed on as a form to fill in, not a yes/no.
    if (r.tool_name === 'AskUserQuestion' && questionsOf(r.input).length) return { type: 'permission', requestId: p.request_id, tool: 'AskUserQuestion', questions: questionsOf(r.input) };
    return { type: 'permission', requestId: p.request_id, tool: String(r.display_name || r.tool_name || ''), text: toolSummary(r.input) || String(r.description || '') };
  }

  _start(c) {
    if (!knownProvider(c.provider)) throw new Error(unknownProviderHint(c.provider));   // (waking, keeping alive: no Claude process for a provider this version does not know)
    // A board conversation is told where it runs (asked 2026-12-01: one told the user to press Shift+Tab, which the page
    // has no way to do, and so stayed stuck): no terminal, the permission mode is this computer's own
    // - a step the auto mode classifier stopped is authorized in words, naming what and
    // whom (measured 2026-12-01: "I authorize you to run closure_callback.sh and the other script, mailing me and the
    // fixed list of colleagues" was let through where the step had been stopped).
    // --include-partial-messages: the reply arrives a few characters at a time
    // (stream_event), so the page can show it being written instead of waiting
    // for each whole block.
    // --chrome: Claude in Chrome, as a session in a terminal has it. Without it a -p session has none of its tools
    // (measured 2026-11-21: claude -p 0 tools, no claude-in-chrome server; with --chrome 20 tools, connected) - a
    // conversation on the board said it could not open a page in Chrome.
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--chrome', '--append-system-prompt', c.boardInternal ? BOARD_NOTE : BOARD_NOTE + '\n' + Delivered.NOTE];
    if (!c.boardInternal) this._told(c);
    // A session with a transcript is resumed; a new one is created under the id
    // the channel already has, so the page knows the id before the first reply.
    // A copy of another session (forkOf) starts from that session's conversation under its own id, the first
    // time; once it has a transcript of its own it is carried on like any other.
    const has = this.transcriptOf(c.sessionId, c.cwd);
    // ... and from a given entry of it (resumeAt: a message edited and sent again, see lib/rewind.js), not its end
    if (!has && c.forkOf) args.push('--resume', c.forkOf, ...(c.resumeAt && /^[0-9a-f-]{36}$/i.test(c.resumeAt) ? ['--resume-session-at', c.resumeAt] : []), '--fork-session', '--session-id', c.sessionId);
    // A message edited and sent again (in place, 2026-11-28): the same session from the entry before it - Claude Code
    // writes what follows as a branch of the same transcript, as /rewind in a terminal does (measured on 2.1.332: same id,
    // the turn after that entry was not known). Its own fields, not resumeAt: conversations the board copied before
    // keep a resumeAt of their original's (review 2026-11-28). Only while nothing has been written since it went back
    // (rewindTo: the transcript's size then): once the edited message is in, it is carried on from its end like any other.
    else if (has && c.rewindAt && /^[0-9a-f-]{36}$/i.test(c.rewindAt) && sizeOf(has) <= (c.rewindTo || 0)) args.push('--resume', c.sessionId, '--resume-session-at', c.rewindAt);
    else { if (c.rewindAt) c.rewindAt = c.rewindTo = undefined; args.push(has ? '--resume' : '--session-id', c.sessionId); }
    // Its fixed name, every time: without it Claude Code names a resumed session after its latest title (which the status
    // line rewrites) or its folder, and whoever was given the old name no longer reaches it. Measured 2026-11-24 on
    // 2.1.331: with --name it stays, also across a resume and with another title written into the transcript meanwhile.
    let code = ''; try { code = String(this.codeOf(c.sessionId) || ''); } catch (e) {}
    if (code && !code.startsWith('-')) args.push('--name', code);
    c.authSaid = '';   // (_keptBlock)
    c.startedAs = code; c.procAt = Date.now(); c.quiet = c.cleared = c.askTurn = false; c.ask = ''; c.restartWhenIdle = false;   // started with the current mode/account: no restart owed (2026-12-11)
    c.startedBypass = this.bypasses(c); if (c.startedBypass) args.push('--dangerously-skip-permissions');
    // before it says so: with the flag it runs in bypass (a change back asked for in its first second waits for its answer),
    // without it what its settings say - not what the process before it said
    c.mode = c.startedBypass ? 'bypassPermissions' : undefined; c.modeForced = c.startedBypass || undefined;
    // Given every time, also when carrying a conversation on (measured 2026-11-15: both a new and a resumed one answer as the role).
    if (c.agent && ROLE_NAME.test(c.agent)) args.push('--agent', c.agent);
    // The model it runs on, when one was chosen for it (setModel); otherwise Claude Code's own default.
    if (c.model && /^[A-Za-z0-9][A-Za-z0-9._\[\]-]{0,60}$/.test(c.model)) args.push('--model', c.model);
    if (c.effort && EFFORTS.includes(c.effort)) args.push('--effort', c.effort);
    // Authorizations remembered (lib/authrules.js): rules for its auto mode classifier, the only way a board conversation
    // is given them - a project's settings files are not read for this. (none for one that asks for nothing)
    // The board's tool for writing to another conversation (lib/collabrelay.js):
    // --mcp-config for the server, allow rules in --settings so sending a
    // message never raises a card. None given (the secretary's): nothing added.
    let collabEntry = null;
    if (!c.boardInternal) {
      try { collabEntry = this.collabMcpFor(c.sessionId) || null; }
      catch (e) { this._emit(c, { type: 'error', text: '跟別的對話互傳的工具這次沒帶上（' + String((e && e.message) || e).slice(0, 120) + '）：這個對話暫時傳不了訊息給別的對話，下一則訊息會再試。' }); }
    }
    if (collabEntry) args.push(...CollabRelay.claudeArgs(collabEntry));
    let rules = []; try { rules = this.authFor(c.cwd) || []; } catch (e) {}
    const AR = AuthRules, st = AR.settingsArg(rules);
    if (!this.bypasses(c)) {
      const settings = st ? JSON.parse(st) : {};
      if (collabEntry) { const pm = settings.permissions = settings.permissions || {}; pm.allow = [...new Set((Array.isArray(pm.allow) ? pm.allow : []).concat(CollabRelay.claudeAllowRules()))]; }   // added to, never replacing, whatever else the settings carry
      if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings));
      // More than the command line takes (written into the settings by hand): told once in the conversation, not at every
      // start - and 設定 →「記住的授權」 says it where it stays (overLimit). Also when not one fits (st '').
      const { dropped } = AR.fitRules(rules), cut = dropped ? dropped + '/' + rules.length : '';
      if (cut && c.authCut !== cut) this._emit(c, { type: 'error', text: '記住的授權加起來太長，這次' + (rules.length - dropped ? '只帶了最新的 ' + (rules.length - dropped) + ' 條，較舊的 ' + dropped + ' 條沒帶' : '一條都沒帶到') + '：到 設定 →「記住的授權」刪掉用不到的' });
      c.authCut = cut || undefined;
    }
    const acct = this.accountEnv(), env = claudeEnv(); c.configDir = (acct && acct.configDir) || '';
    if (acct && acct.configDir) env.CLAUDE_CONFIG_DIR = acct.configDir;
    else delete env.CLAUDE_CONFIG_DIR;   // the default account: a profile handed to the board itself is not inherited
    c.accountId = acct ? acct.id : 'default';
    const p = this.spawn(CLAUDE_BIN, args, { cwd: c.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    c.proc = p;
    c.stderr = '';
    // Each process its own buffer, and what one let go of still says once another has taken over is not this
    // conversation's any more (review 2026-12-08: ended to start again - restartQuiet, setModel - its last half line was
    // joined to the new one's first, and a late result set the new one, at work, idle; ended by hand, a late line showed the
    // ended one at work). One that ended by itself is still read to its end - its exit can come before its last lines - but
    // only until another has taken over (review 2026-12-08: a message sent at once after it ended started one, and the ended
    // one's late result set that one idle) - and not again once that one has ended too: each process started is counted,
    // and one started after it lets it go for good, whether it has said anything since or not (review 2026-12-08).
    let buf = '', own = false;
    const gen = c.procGen = (c.procGen || 0) + 1;
    const stale = () => c.procGen !== gen || (c.proc !== p && !(own && !c.proc));
    const decoder = new (require('string_decoder').StringDecoder)('utf8');
    p.stdout.on('data', (d) => {
      if (stale()) return;
      buf += decoder.write(Buffer.isBuffer(d) ? d : Buffer.from(String(d)));
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k);
        buf = buf.slice(k + 1);
        if (line.trim()) this._onLine(c, line);
        if (stale()) return;
      }
    });
    p.stderr.on('data', (d) => { if (!stale()) c.stderr = (c.stderr + d).slice(-2000); });
    p.stdout.on('error', () => {}); p.stderr.on('error', () => {});
    // The process could not be started at all (claude is not installed, or not found from here), or broke off in a way
    // that gives no exit: without this the conversation kept its "working" look for ever and took no further message.
    p.on('error', (e) => {
      if (c.proc !== p) return;
      c.stderr = String((e && e.message) || e);
      own = true; c.proc = null; c.pending.clear(); this._settleSoon(c, null);
      if (c.tasks.size) { c.tasks.clear(); this._emit(c, { type: 'tasks', tasks: [] }); }
      this._emit(c, { type: 'error', text: (e && e.code === 'ENOENT' ? '啟動不了 Claude Code：找不到 claude 這個程式。請開一個終端機確認打 claude 能執行（還沒安裝，或看板啟動時的 PATH 裡沒有它），再把訊息送一次。' : '啟動不了 Claude Code：' + c.stderr.slice(0, 300)) });
      this._setState(c, 'off');
      this._save();
    });
    p.on('exit', (code) => {
      if (Number.isInteger(p.pid)) this.deadPids.add(p.pid);
      if (c.proc !== p) return;
      const wasBusy = c.state === 'busy' || c.pending.size > 0 || c.tasks.size > 0;
      own = true; c.proc = null; this._settleSoon(c, null);
      c.pending.clear();
      if (c.tasks.size) { c.tasks.clear(); this._emit(c, { type: 'tasks', tasks: [] }); }
      if (wasBusy) this._emit(c, { type: 'error', text: `對話程序中途結束了（結束碼 ${code}）。${c.stderr ? '最後的錯誤輸出：' + c.stderr.trim().slice(-400) : ''}` });
      this._setState(c, 'off');
      this._save();
    });
    p.stdin.on('error', () => {});
  }

  _onLine(c, line) {
    let e;
    try { e = JSON.parse(line); } catch (x) { return; }
    c.lastActivity = Date.now();
    // /clear: the same process goes on under a new session id (measured 2026-11-25 on 2.1.331: conversation_reset, then
    // every event with the new id; the old transcript stays as it was). Not followed, the board would read and, started
    // again, carry on the conversation from before it was cleared.
    if (e.type === 'system' && e.subtype === 'compact_boundary') c.authSaid = '';   // (_keptBlock)
    if (e.type === 'conversation_reset' && e.trigger === 'clear') { c.cleared = true; c.authSaid = ''; }
    else if (c.cleared && typeof e.session_id === 'string' && e.session_id !== c.sessionId && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(e.session_id)) { c.cleared = false; this._moveTo(c, e.session_id); }
    // Events that belong to a subagent carry the id of the tool call that
    // started it. Its chatter is not this conversation's reply: only the main
    // thread is shown (the subagent's result comes back as a tool result).
    // What a background command is and where its output goes, learned from the tool call that starts it and from that call's result.
    if (!require('./history').subLine(e) && e.message && Array.isArray(e.message.content)) {   // (not a subagent's: history.js subLine)
      for (const b of e.message.content) {
        if (e.type === 'assistant' && b && b.type === 'tool_use' && b.input && b.input.run_in_background && typeof b.input.command === 'string') {
          (c.bgCmd = c.bgCmd || new Map()).set(b.id, b.input.command.slice(0, 4000));
          if (c.bgCmd.size > 50) c.bgCmd.delete(c.bgCmd.keys().next().value);
        } else if (e.type === 'assistant' && b && b.type === 'tool_use' && b.name === 'Artifact') {
          (c.artAsked = c.artAsked || new Set()).add(b.id);
        } else if (e.type === 'user' && b && b.type === 'tool_result') {
          const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && x.text) || '').join('\n') : '';
          // a step the auto mode classifier stopped: the page shows it, with a way to authorize it in words
          const den = b.is_error === true && DENIED.exec(text);
          if (den) this._emit(c, { type: 'denied', useId: String(b.tool_use_id || ''), reason: den[1] || '' });
          else if (b.is_error === true) this._emit(c, { type: 'toolerr', useId: String(b.tool_use_id || '') });   // (failed, not refused: not a way round a refused step - the page)
          const pf = require('./history').peerFailed(b);   // a message to another conversation that did not get there
          if (pf) this._emit(c, { type: 'peerfail', useId: String(b.tool_use_id || ''), reason: pf });
          // a message that turned out, by its answer, to have gone to a subagent of this conversation (one called by its
          // name: not told when it was sent - lib/history.js toSub): the page draws it as 交代給子代理
          else if (require('./history').subReply(b)) this._emit(c, { type: 'peersub', useId: String(b.tool_use_id || '') });
          // a page of claude.ai put up by this conversation: opened as soon as it is there (asked 2026-11-23) - once, not at
          // every new version of it (the page open already shows those)
          if (c.artAsked && c.artAsked.delete(b.tool_use_id) && !b.is_error) {
            const a = /^Published [\s\S]{0,600}? at (https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]{6,64})(?![\w-])/.exec(text), seen = (c.artSeen = c.artSeen || new Set());
            if (a && !seen.has(a[1])) { seen.add(a[1]); const r = e.tool_use_result; if (!(r && r.updated === true)) { const art = { url: a[1], title: String((r && r.title) || '').slice(0, 120) }; this._emit(c, Object.assign({ type: 'artifact' }, art, { here: c.fromHere === true })); if (this.onArtifact) { try { this.onArtifact(c, art); } catch (x) {} } } }
          }
          const m = /Output is being written to:\s*(\S.*?\.output)(?=[\s.,;]|$)/.exec(text) || /Output is being written to:\s*(\S+?)[.,;]?(?=\s|$)/.exec(text);
          if (m) {
            (c.bgOut = c.bgOut || new Map()).set(b.tool_use_id, m[1]); if (c.bgOut.size > 50) c.bgOut.delete(c.bgOut.keys().next().value);
            // This comes after "task started": the page is told again, so the row can be opened while the command is still running.
            this._emit(c, { type: 'tasks', tasks: this._taskList(c) });
          }
        }
      }
    }
    // a message from another conversation, as it comes in: drawn as the transcript's is (lib/history.js peerIn), not only
    // once the transcript is read again (review 2026-12-08)
    if (e.type === 'user') {   // (a subagent's is left out by peerIn itself: history.js subLine)
      const pin = require('./history').peerIn(e);
      if (pin) this._emit(c, Object.assign({ type: 'peer', dir: 'in', id: typeof e.uuid === 'string' ? e.uuid : '', ts: Date.now() }, pin));
    }
    // one that came in the middle of a turn is not in the output at all: only that something queued was taken up
    if (e.type === 'command_lifecycle' && (e.state === 'started' || e.state === 'completed') && typeof e.command_uuid === 'string' && e.command_uuid) this._midPeer(c, e.command_uuid, e.state === 'completed' ? 4 : 0);   // (completed: one more look)
    if ((e.type === 'stream_event' || e.type === 'assistant') && require('./history').subLine(e)) return;   // (a subagent's: as itemsOf leaves it out)
    if (e.type === 'system' && /^(task_started|task_progress|task_updated|task_notification|background_tasks_changed)$/.test(e.subtype || '')) return this._onTask(c, e);
    // A turn can begin without a message from you: when background work
    // finishes, Claude Code starts one itself. Anything from the main thread
    // while the channel thinks it is idle means exactly that.
    // The permission mode this process runs in (default, acceptEdits, auto, bypassPermissions, plan …): shown on the page,
    // so that whether it will ask before changing a file is not a surprise.
    // (status: the mode changed while it runs - _askMode)
    if (e.type === 'system' && (e.subtype === 'init' || e.subtype === 'status') && typeof e.permissionMode === 'string') {
      const mode = e.permissionMode.slice(0, 40), forced = (mode === 'bypassPermissions' && !!c.startedBypass) || undefined;
      if (mode !== c.mode || forced !== c.modeForced) { c.mode = mode; c.modeForced = forced; this._save(); }
    }
    if (e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string' && e.model !== c.modelSeen) { c.modelSeen = e.model.slice(0, 60); this._save(); }   // the model its process says it runs on
    if (e.type === 'system' && e.subtype === 'init' && Array.isArray(e.agents)) {
      const list = e.agents.filter((n) => typeof n === 'string').slice(0, 300), key = String(c.cwd).toLowerCase();
      if (JSON.stringify(this.rolesSeen[key] || []) !== JSON.stringify(list)) { this.rolesSeen[key] = list; try { fs.writeFileSync(this.rolesFile, JSON.stringify(this.rolesSeen, null, 2)); } catch (x) {} }
    }
    if (c.state !== 'busy' && ((e.type === 'system' && e.subtype === 'init') || e.type === 'stream_event' || e.type === 'assistant')) this._setState(c, 'busy');
    if (e.type === 'stream_event') {
      const ev = e.event || {};
      // The reply as it is being written. The whole block follows later as an
      // `assistant` event, which is what the page keeps; these are only for showing progress.
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text) {
        this._emit(c, { type: 'delta', text: ev.delta.text });
      } else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'thinking') {
        this._emit(c, { type: 'thinking' });
      }
      return;
    }
    // the first reply after carrying on in place: from now on it is resumed from its end like any other
    if (e.type === 'assistant' && c.rewindAt) { c.rewindAt = c.rewindTo = undefined; this._save(); }
    if (e.type === 'assistant' && e.message && Array.isArray(e.message.content)) {
      const { toolSummary, toolDetail, peerOut } = require('./history'), { stepOf } = require('./bypass');
      for (const b of e.message.content) {
        if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) this._emit(c, { type: 'assistant', text: b.text });
        // a message to another conversation: drawn as a message, as the transcript's is (lib/history.js peerOut)
        else if (peerOut(b)) this._emit(c, Object.assign({ type: 'peer', dir: 'out', useId: String(b.id || ''), ts: Date.now() }, require('./history').peerNamed(peerOut(b), this.transcriptOf(c.sessionId, c.cwd))));
        // A question form shows up as its own card when the request to answer it arrives, not as a tool line.
        else if (b && b.type === 'tool_use' && b.name !== 'AskUserQuestion') this._emit(c, { type: 'tool', useId: String(b.id || ''), tool: String(b.name || ''), text: toolSummary(b.input), detail: toolDetail(b.name, b.input), ...stepOf(b.name, b.input) });
      }
    } else if (e.type === 'control_request' && e.request && e.request.subtype === 'can_use_tool') {
      // the same request id again does not overwrite the card already up
      // (as Codex's duplicate rpc id, review 2026-12-21): what the user
      // saw is what their answer answers
      if (c.pending.has(e.request_id)) return;
      c.pending.set(e.request_id, e);
      c.changedAt = Date.now();
      this._emit(c, this._permissionEvent(e));
      this._emit(c, { type: 'state', status: this.status(c) });
    } else if (e.type === 'result') {
      // Cost and tokens are not taken from here: what a resumed process reports holds everything before it (cc-statusline counts them, lib/stats.js).
      // How large each model's context is, is: what "context N%" is a percentage of.
      const mu = e.modelUsage && typeof e.modelUsage === 'object' ? e.modelUsage : {};
      for (const [model, m] of Object.entries(mu)) {
        const w = m && typeof m === 'object' ? m.contextWindow : 0;
        if (typeof w === 'number' && Number.isFinite(w) && w > 0 && this.modelWindows[model] !== w) { this.modelWindows[model] = w; this._saveWindows(); }
      }
      const yours = !c.quiet && !c.askTurn;   // (not a command of the board's own, nor its question about files: no reply to you)
      if (yours) c.lastResultAt = Date.now(); c.quiet = false;
      this._emit(c, { type: 'result', isError: !!e.is_error, text: e.is_error ? String(e.result || '') : '' });
      // the message a turn began with was taken in, the turn is over; one sent while it worked may still be waiting
      if (c.said) { for (const x of c.said) if (!x.mid) this._dropPics(x); c.said = c.said.filter((x) => x.mid); }
      this._setState(c, 'idle');   // the turn is over: your move
      c.askTurn = false; c.ask = '';
      if (yours && !e.is_error) this._turnDone(c);
      this._save();
      { const t = setTimeout(() => this._settle(c, null), this.settleMs); if (t.unref) t.unref(); }
    }
  }

  // images: pictures that go with the message, [{mime, data}] (data: base64), already checked by the caller. They
  // are handed to Claude Code as image blocks, each at its mark in the text (contentOf), the rest before the text.
  // What you ran yourself with "!" since your last message (server.js /api/shell): kept here, in memory only, and put in
  // front of the next message so that Claude knows what was run and what it printed. -> the note's id
  noteShell(sid, note) {
    const c = this.map.get(sid);
    if (!c) return null;
    if (!Array.isArray(c.shellNotes)) c.shellNotes = [];
    c.shellSeq = (c.shellSeq || 0) + 1;
    // (kept as it will be handed over: the end of each output - also what is written to the board's own file)
    const end = (s) => { s = String(s == null ? '' : s); const n = require('./shell').NOTE_LIMIT; return s.length > n ? s.slice(s.length - n) : s; };
    c.shellNotes.push({ id: c.shellSeq, command: String(note.command || ''), stdout: end(note.stdout), stderr: end(note.stderr), code: note.code === undefined ? null : note.code, at: Date.now() });
    if (c.shellNotes.length > 10) c.shellNotes.shift();
    this._shellChanged(c);
    return c.shellSeq;
  }
  // What you ran before and is not yet with Claude (server.js /api/shell sends it along at once) -> a copy, nothing changed
  peekShell(sid) { const c = this.map.get(sid); return c && Array.isArray(c.shellNotes) ? c.shellNotes.slice() : []; }
  // the id a command sent at once has (the next one), as one kept would have had
  // Those kept from before went with a command sent at once (server.js /api/shell): none kept now, and every page is told
  // which cards went (took) - the message shows them now; a page that did not send it had them drawn twice (review
  // 2026-12-02: another tab, or the phone). (A message you send takes them along too, but its words do not show them: there
  // they stay, marked as gone with it.)
  sentShell(sid, took) {
    const c = this.map.get(sid); if (!c) return;
    // (only those that went: one kept meanwhile by something else stays - review 2026-12-02; today nothing can come between
    // the peek and this, all of it runs at once, but it is not left to that)
    const went = new Set(Array.isArray(took) ? took : []);
    c.shellNotes = (Array.isArray(c.shellNotes) ? c.shellNotes : []).filter((x) => !went.has(x.id));
    this._emit(c, { type: 'shell', notes: c.shellNotes, took: [...went] }); this._save();
  }
  shellId(sid) { const c = this.map.get(sid); if (!c) return null; c.shellSeq = (c.shellSeq || 0) + 1; return c.shellSeq; }
  // id null: all of them. -> whether anything was thrown away
  dropShell(sid, id) {
    const c = this.map.get(sid);
    if (!c || !Array.isArray(c.shellNotes)) return false;
    const n = c.shellNotes.length;
    c.shellNotes = id == null ? [] : c.shellNotes.filter((x) => x.id !== id);
    if (c.shellNotes.length < n) this._shellChanged(c);
    return c.shellNotes.length < n;
  }
  // The page is told (it shows them at the end of the conversation, also after a reload), and they are written down
  // with the conversation, so that a restart of the board does not lose what you ran and have not sent yet.
  _shellChanged(c) { this._emit(c, { type: 'shell', notes: c.shellNotes || [] }); this._save(); }

  // echo: the id the page that sent it gave it, so that page does not show it twice (it drew it already)
  // pre: what stands in front of it for Claude and is not shown (one sent again, with what you had run with "!")
  // o.yours: you sent it (the box of the page, a resend you pressed, a 重來) - only then is the box's draft cleared and
  // what you ran with "!" put in front. What the board sends by itself (a schedule, 額度回來了, goal2 done, a room's
  // message) leaves both alone: they were cleared under you while you were typing (asked 2026-11-26).
  // o.keepBox: yours, but not from the box (「永久授權」 sending the authorization of a step - asked 2026-12-10): what you
  // ran with "!" goes in front as with any message of yours, and the box's draft is left as it is (review 2026-12-10: it
  // was cleared, and another page or device lost what you were typing)
  send(sid, text, images, echo, pre, o = {}) {
    const c = this.map.get(sid);
    if (!c) return { ok: false, error: 'no such channel' };
    // The board's own throwaway conversations (verify, integration) are
    // listed while they run, but a message of the user's must never run in
    // one: verify runs full-access with its seed hooks trusted (argsFor),
    // and that scope is the board's automation only, never a turn the user
    // typed (red-blue 2026-12-22). Only the board's own ask() gets in
    // (o.internal): an allowlist, not a list of the paths to refuse - the
    // "!" route sent without yours and ran a full-access verify turn
    // (review 2026-12-22).
    if (c.boardInternal && !o.internal) return { ok: false, error: '這是看板自己的驗證／整合對話，不能在這裡送訊息' };
    if (!knownProvider(c.provider)) return { ok: false, error: unknownProviderHint(c.provider) };   // not run as Claude's, nor as any other's
    // sent by the board itself - not by you (yours: from the box; hand: something you pressed): held to a number an hour (lib/autocap.js)
    if (!o.yours && !o.hand && !o.internal && this.autoCap) { const why = this.autoCap(c, o.auto); if (why) return { ok: false, error: why, capped: true }; }
    // something else is said while it answers the board (by you, a schedule, another conversation): from here on it is a turn like any, and shown as at work
    if (c.askTurn && !Delivered.isAsk(text)) { c.askTurn = false; if (c.ask === 'said') c.ask = ''; this._emit(c, { type: 'state', status: this.status(c) }); }
    const said = String(text || '');   // what is shown: not the notes of commands run, put in front below
    if (pre) text = pre + said;
    c.fromHere = c.fromHereNext === true; c.fromHereNext = false;   // asked for at this computer: this message, not the one a schedule sends after it
    // (what you ran with "!" and kept goes in front - and is let go only once the message went: not sent (the conversation
    // could not be started), it stays kept for the next - review 2026-12-02: it was cleared first, and marked as gone)
    const notesWith = o.yours && Array.isArray(c.shellNotes) && c.shellNotes.length ? c.shellNotes : null;
    if (notesWith) text = Shell.noteText(notesWith) + '\n' + String(text || '');
    let imgs = Array.isArray(images) && images.length ? images : null;
    // Codex/Copilot take no picture blocks the way Claude does, and their
    // sandbox cannot read a screenshot path outside the workspace (real run
    // 2026-12-18): attached pictures and image paths named in the text go
    // through the CLI's native image input (stageImages above).
    let imgCount = imgs ? imgs.length : 0;
    let imgFiles = null;
    if (isTurnProvider(c.provider)) {
      // o.imgFiles: staged pictures carried back by an unsent resend - the
      // files themselves, already staged; one gone missing is said, not dropped
      const carried = Array.isArray(o.imgFiles) ? o.imgFiles.filter((f) => typeof f === 'string' && f) : [];
      if (carried.length && carried.some((f) => !fs.existsSync(f))) return { ok: false, error: '附的圖已經不在了，重新貼一次再送' };
      // carried back for a resend: in use again, so the staged-copy cleanup
      // (pruneStaged) does not take one this very message is about to send
      for (const f of carried) if (STAGED_NAME.test(path.basename(f))) { try { const t = new Date(); fs.utimesSync(f, t, t); } catch (e) {} }
      // a path named in the text is only followed for the user's own words
      // (said - not the shell notes or other text put in front of them, and
      // never board-internal text)
      // a carried path cmd.exe/Codex would rewrite or split (staged before
      // the % fix, or a workspace original): its bytes are staged afresh
      // instead of handing the CLI that path
      const restage = carried.filter((f) => f.includes('%') || f.includes(','));
      const MIME_OF = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
      const extra = restage.map((f) => { try { return { mime: MIME_OF[path.extname(f).toLowerCase()] || '', data: fs.readFileSync(f).toString('base64') }; } catch (e) { return { mime: '', data: '' }; } });
      const st = stageImages(c.cwd, said, imgs, !!o.yours);
      const re = extra.length ? stageImages(c.cwd, '', extra, false) : { files: [], failed: 0 };
      if (st.failed || re.failed) return { ok: false, error: '有 ' + (st.failed + re.failed) + ' 張圖附不上去（格式不支援、太大，或存不下來），訊息沒有送出' };
      // o.offFiles: pictures taken off in an edit (2026-12-24). Words that still name one's path do not bring it back: the same
      // bytes, wherever they stand - the path may lead to a staged copy
      const digest = (f) => { try { return crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return ''; } };
      const off = new Set((Array.isArray(o.offFiles) ? o.offFiles : []).map(digest).filter(Boolean));
      if (off.size) st.files = st.files.filter((f) => !off.has(digest(f)));
      st.files = re.files.concat(st.files);
      // One picture once (review 2026-12-20): a resend carries the staged
      // file back AND its text may name the same picture's path, which
      // stageImages attaches again - the same file, or the same bytes
      // under the workspace original's path. Dedupe by resolved path, then
      // by content, so the CLI is handed each picture a single time.
      imgFiles = [];
      const seenPath = new Set(), seenBytes = new Set(), sizes = new Map();
      for (const f of carried.filter((x) => !restage.includes(x)).concat(st.files)) { try { const n = fs.statSync(f).size; sizes.set(n, (sizes.get(n) || 0) + 1); } catch (e) {} }
      for (const f of carried.filter((x) => !restage.includes(x)).concat(st.files)) {
        let key = f; try { key = fs.realpathSync(f); } catch (e) {}
        if (seenPath.has(key)) continue;
        seenPath.add(key);
        try {
          if ((sizes.get(fs.statSync(f).size) || 0) < 2) throw 0;   // no other picture this size: nothing to compare, nothing read
          const h = crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
          if (seenBytes.has(h)) continue;
          seenBytes.add(h);
        } catch (e) {}
        imgFiles.push(f);
        if (imgFiles.length >= IMG_MAX) break;
      }
      imgCount = imgFiles.length;
      imgFiles = imgFiles.length ? imgFiles : null;
      imgs = null;
    }
    // Gemini's pictures ride ACP image blocks (2026-12-21, promptParams);
    // staged to files above like the other providers, read back at send.
    // A message can be sent at any time, and it is handed to Claude Code at once - also while Claude is working, and
    // while an approval or a question is open. Claude Code takes it in as soon as the action in hand is done, in the
    // SAME turn: it does not wait for the turn to end. Measured 2026-11-16 on 2.1.325: a message written while the
    // first of three commands ran was read when that command finished, and Claude stopped the other two as told;
    // two messages and a picture written together were all read in that turn; so was one written while an approval
    // request was open. (The board used to hold such messages in a queue of its own until the turn ended, on the
    // belief that Claude Code would only merge them into the next turn. It does not.)
    // -> {ok, queued: false, mid}   mid: it went in while a turn was running
    const mid = !!c.proc && (c.state === 'busy' || c.pending.size > 0);
    const r = this._deliver(c, text, imgs, !!o.yours && !o.keepBox, imgFiles);
    if (r && r.ok && o.yours) c.yoursAt = Date.now();   // (keepBox too - 永久授權) a refused step before it is answered, though Claude has not read it yet (server.js)
    if (r.ok && notesWith) { const went = new Set(notesWith.map((x) => x.id)); const left = (Array.isArray(c.shellNotes) ? c.shellNotes : []).filter((x) => !went.has(x.id)); if (left.length !== (c.shellNotes || []).length) { c.shellNotes = left; this._shellChanged(c); } }   // (only those that went)
    if (r.ok && !isTurnProvider(c.provider)) this._track(c, said, String(text || ''), imgs, mid);   // a turn provider: the log below is the record, no transcript to settle against
    // Every page showing this conversation is told what was said, whoever said it: a message sent by the board itself (a
    // room's 處理, an approval, a schedule, a message from another session) was not shown until the transcript was read
    // again - the conversation stood empty under its first reply (asked 2026-11-21)
    // (pic: where the page gets its pictures until the transcript has them - picture() below; asked 2026-12-24: an edited
    // message sent again showed 「附了 1 張圖」 in place of its picture, the count being all the page was told)
    if (r.ok) this._emit(c, { type: 'user', text: said, images: imgCount, pic: imgCount ? this._holdPics(c.sessionId, imgFiles ? imgFiles.map((file) => ({ file })) : imgs) : undefined, echo: typeof echo === 'string' ? echo.slice(0, 40) : '' });
    return r.ok ? Object.assign(r, { mid }) : r;
  }

  // The pictures of what was just sent, held in memory for the pages showing the conversation: the newest PIC_HOLD_MAX
  // messages, PIC_HOLD_BYTES in all (the newest always). -> the id picture() finds them by
  _holdPics(sid, pics) {
    const id = crypto.randomUUID(), size = (x) => x.pics.reduce((n, p) => n + (p.data ? p.data.length : 0), 0);
    const held = (this.heldPics || []).concat([{ id, sid, pics }]).slice(-PIC_HOLD_MAX);
    while (held.length > 1 && held.reduce((n, x) => n + size(x), 0) > PIC_HOLD_BYTES) held.shift();
    this.heldPics = held;
    return id;
  }
  // One picture the board itself has, of a message not (or never) in a Claude transcript: just sent (_holdPics), not taken
  // in (unsent), or in the board's own log (Codex/Copilot/Gemini). -> {mime, bytes} or null
  picture(sid, id, i) {
    const c = this.map.get(sid); if (!c || !id || !Number.isInteger(i) || i < 0) return null;
    const by = (list) => (Array.isArray(list) ? list : []).find((x) => x && x.id === id), files = (x) => (Array.isArray(x.files) ? x.files.map((file) => ({ file })) : null);
    const held = (this.heldPics || []).find((x) => x.id === id && x.sid === sid), un = by(c.unsent), said = by(c.log);
    const p = ((held && held.pics) || (un && (this._pics(un) || files(un))) || (said && files(said)) || [])[i];
    if (!p) return null;
    if (!p.file) return /^image\/(png|jpeg|gif|webp)$/.test(String(p.mime)) ? { mime: p.mime, bytes: Buffer.from(String(p.data || ''), 'base64') } : null;
    try {
      const ext = path.extname(p.file).toLowerCase(), mime = PIC_MIME[ext];
      if (!mime || fs.statSync(p.file).size > IMG_BYTES) return null;
      const bytes = fs.readFileSync(p.file);
      return imgMagic(bytes, ext) ? { mime, bytes } : null;   // (the file may have been written over since)
    } catch (e) { return null; }
  }

  // What you kept with 「永久授權」, said beside this message (lib/authrules.js words): once for each process, again after a
  // compaction (the conversation above is a summary then) and when it changed. Not with a command ("/x", its words are
  // taken as they are), nor what another conversation or Claude Code put in, nor in the middle of a turn.
  _keptBlock(c, text) {
    if (c.boardInternal || this.bypasses(c) || c.state === 'busy' || /^\s*(\/|<(?!bash-))/.test(String(text))) return [];
    let rules = []; try { rules = this.authFor(c.cwd) || []; } catch (e) { return []; }
    const t = AuthRules.words(rules, c.authTold);
    if (c.authSaid === t) return [];
    c.authSaid = t; c.authTold = [...new Set((c.authTold || []).concat(AuthRules.spoken(rules)))].slice(-100);
    return t ? [{ type: 'text', text: t }] : [];
  }

  _deliver(c, text, images, yours, imgFiles) {
    if (isTurnProvider(c.provider)) return this._turnDeliver(c, text, yours, imgFiles);
    // Native assets whose origin is another provider convert INTO Claude
    // before a Claude turn (throttled; a running Claude process picks new
    // skills/agents up on its next start, files are in place either way).
    if (!c.boardInternal && Date.now() - (c._claudeSyncAt || 0) > 60000) {
      c._claudeSyncAt = Date.now();
      try { this.claudeSync(c.cwd); } catch (e) {}
    }
    // Lazy account switch (2026-12-10): the board's account changed while this process was running under the
    // old one. An idle process is ended now and this message starts it under the new account (the same
    // session resumed - the transcripts are shared between profiles); a busy one finishes its turn under the
    // old account and is ended at the turn's end, so the NEXT message is the new account's. A conversation
    // never spoken to again is never restarted, and never pays to rebuild its prompt cache.
    if (this._otherAccount(c)) {
      if (c.state === 'busy' || c.pending.size || this._bgWork(c)) c.restartWhenIdle = true;
      else { const p = c.proc; c.proc = null; this._endedByHand(c); this._settleSoon(c, p); try { p.stdin.end(); } catch (e) {} this.killTree(p); this._setState(c, 'off'); }
    }
    if (!c.proc) {
      try { this._start(c); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    }
    // (what you ran yourself with "!" stands in front of the message - see send() - and is not what the conversation is about)
    // (only a command run with "!", nothing said and no picture: no title - its first words will be one; it stood as
    // 「（圖片）」 for good - review 2026-12-02)
    if (!c.title) { const t = require('./secmark').bare(text).replace(/^(?:\s*<bash-(?:input|stdout|stderr)>[\s\S]*?<\/bash-(?:input|stdout|stderr)>)+/, '').replace(/\s+/g, ' ').trim().slice(0, 60); if (t || (images && images.length)) c.title = t || '（圖片）'; }
    c.lastActivity = Date.now();   // (not seen by that: most of what is sent here is the board's own - seen() is said where you send it, server.js)
    c.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: contentOf(text, images).concat(this._keptBlock(c, text)) } }) + '\n');
    if (yours) this._draftSent(c, text);   // sent: what was in the box is a message now (the board's own messages leave your box alone)
    this._setState(c, 'busy');
    this._save();
    return { ok: true, queued: false };
  }

  // ── Codex / Copilot / Gemini / Antigravity conversations (2026-12-11) ──
  // One process per turn, for both: a message sent while a turn runs waits in the board's own
  // queue (neither CLI has a mid-turn inbox to merge into, unlike Claude) and goes as the next
  // turn when this one ends. What differs per provider is only the adapter row below - where the
  // executable is, how a turn's argv is built, how its JSONL events normalize, and which field
  // holds the id to resume - so the turn machinery itself is written once.
  _adapter(c) {
    if (c.provider === 'gemini') return {
      word: 'Gemini', bin: () => this.geminiBin(), sync: () => this.geminiSync(c.cwd), hint: Gemini.INSTALL_HINT,
      rpc: 'acp', acp: ACP_OF.gemini, args: () => Gemini.argsFor({ model: c.model && c.model.startsWith('gemini') ? c.model : '' }),   // a Claude model name stored on it is not Gemini's to run
      normalize: (e, pending) => Gemini.normalizeAcp(e, pending), flush: (pending) => Gemini.flushPending(pending),
      spawnPlan: Gemini.spawnPlan, isQuotaError: Gemini.isQuotaError, idField: 'geminiSessionId', accessField: 'geminiAccess',
    };
    // Antigravity (2026-12-27): the same ACP path, its own half (lib/antigravity.js). Its argv is `acp` alone - plus the
    // ask-nothing flag for a conversation the board runs at full access. What the argv cannot carry rides in the
    // session: the MCP servers Claude's settings name (mcp - handed to session/new|load, never written into agy's
    // files) and the model (model - session/set_model once the session is open: one of agy's own stored on the
    // conversation, else Claude's settings model through the mapping; '' leaves agy's own choice). Neither for the
    // board's own integration conversation.
    if (c.provider === 'antigravity') return {
      word: 'Antigravity', bin: () => this.agyBin(), sync: () => this.agySync(c.cwd), hint: Antigravity.INSTALL_HINT,
      rpc: 'acp', acp: ACP_OF.antigravity, args: (access) => Antigravity.argsFor({ access }),
      mcp: () => (c.boardInternal ? {} : Portability.antigravityMcp(this.homeDir, c.cwd)),
      model: () => (c.boardInternal ? '' : c.model && /^gemini-[A-Za-z0-9._-]{1,70}$/.test(c.model) ? c.model : Portability.antigravityModel(this.homeDir, c.cwd, this.portabilityModelMap() || {})),
      normalize: (e, pending) => Antigravity.normalizeAcp(e, pending), flush: (pending) => Antigravity.flushPending(pending),
      spawnPlan: Antigravity.spawnPlan, isQuotaError: Antigravity.isQuotaError, idField: 'agySessionId', accessField: 'agyAccess',
      // fork (2026-12-28): 編輯重送 goes on in a branch of the session (session/fork), each message is given the branch
      // point before it (agyAt), and the role rides in the system prompt a session is opened with - asked of this
      // provider alone, by the names lib/antigravity.js has for them
      fork: true,
    };
    if (c.provider === 'copilot') return {
      word: 'Copilot', bin: () => this.copilotBin(), sync: () => this.copilotSync(c.cwd), hint: Copilot.INSTALL_HINT,
      rpc: 'copilot', args: () => Copilot.argsFor(),
      normalize: (e, pending) => Copilot.normalize(e, pending), spawnPlan: Copilot.spawnPlan, isQuotaError: Copilot.isQuotaError, idField: 'copilotSessionId',
    };
    if (c.provider === 'codex') return {
      word: 'Codex', bin: () => this.codexBin(), sync: () => this.codexSync(c.cwd), hint: Codex.INSTALL_HINT,
      // app-server JSON-RPC (2026-12-21): authorization is Codex's own and
      // its approval requests come back as cards; _turnRunBody drives the
      // handshake instead of ending stdin with the prompt.
      rpc: 'codex', args: () => {
        // the board's messaging tool rides as session-only -c
        // overrides (lib/collabrelay.js): pre-approved in Codex's own
        // approval vocabulary, nothing written into its config.toml
        let entry = null;
        if (!c.boardInternal) {
          try { entry = this.collabMcpFor(c.sessionId) || null; }
          catch (e) { this._emit(c, { type: 'error', text: '跟別的對話互傳的工具這次沒帶上（' + String((e && e.message) || e).slice(0, 120) + '）：這個對話暫時傳不了訊息給別的對話，下一則訊息會再試。' }); }
        }
        return Codex.argsFor({ trust: c.verifyMode ? c.verifyHookTrust : undefined, overrides: entry ? CollabRelay.codexOverrides(entry) : undefined });
      },   // verify only: the seed hooks trusted by key, nothing else (lib/codex.js)
      normalize: (method, params, pending) => Codex.normalize(method, params, pending),
      spawnPlan: Codex.spawnPlan, isQuotaError: Codex.isQuotaError, idField: 'threadId',
    };
    // None of the four: no executable ('' - so no turn is ever spawned for it), and the reason as its hint. It used to
    // fall through to Codex's row, and a conversation of a provider added later ran as Codex (2026-12-27).
    const hint = unknownProviderHint(c.provider);
    return {
      unknown: true, word: String(c.provider || '').slice(0, 40), bin: () => '', sync: () => ({ synced: [], skipped: [], errors: [] }), hint,
      rpc: '', args: () => [], normalize: () => [], spawnPlan: () => { throw new Error(hint); }, isQuotaError: () => false, idField: '',
    };
  }
  _turnLog(c, item) {
    if (!Array.isArray(c.log)) c.log = [];
    item = Object.assign({ id: crypto.randomUUID(), ts: Date.now() }, item);
    if (item.role === 'user' && Delivered.startsTurn(item.text)) c.turnAt = item.ts;
    if (item.role === 'assistant') { const g = Delivered.declaredIn(item.text); if (g.length) c.gave = (Array.isArray(c.gave) ? c.gave : []).concat(g.map((raw) => ({ raw, at: item.ts, id: item.id, turn: c.turnAt || 0 }))).slice(-300); }
    if (item && (item.role === 'user' || item.role === 'assistant')) {
      // the info line's 訊息 count: a counter, not the log's length - the log
      // keeps only its last 200 items (tools included), so a long conversation
      // counted from it reads far fewer than it has. A conversation from
      // before the counter starts from what its log still holds, marked a
      // floor when that log is already at the cap (red-blue 2026-12-22)
      if (typeof c.msgCount !== 'number') { c.msgCount = c.log.filter((x) => x.role === 'user' || x.role === 'assistant').length; if (c.log.length >= LOG_MAX_ITEMS) c.msgPartial = true; }
      c.msgCount++;
    }
    c.log.push(item);
    const all = c.log; c.log = trimLog(all); if (c.log.length < all.length) c.cutAt = all[all.length - c.log.length - 1].ts || c.cutAt;   // (cutAt: up to when it is no longer kept)   count / item / total caps (trimLog above, 2026-12-11)
    this._boardTranscript(c);   // hooks reading transcript_path see the log so far, Claude-shaped (phase 3)
  }
  // The Claude-shaped transcript copy of a board conversation, generated
  // from its log (lib/transcript.js): the shim is pointed at it by
  // SESSION_BOARD_TRANSCRIPT, and board-proxied hooks get it as
  // transcript_path. Best-effort - a failure returns '' and hooks fall back
  // to the provider's own path; it never blocks a turn.
  _boardTranscript(c) {
    if (!isTurnProvider(c.provider)) return '';
    if (!isConverted(c.provider)) return '';   // read by converted and board-fired hooks only
    try {
      return Transcript.writeBoardTranscript({
        stateDir: Portability.statePaths(this.homeDir).stateDir,
        provider: c.provider, sessionId: c.sessionId, cwd: c.cwd, log: c.log || [],
        entrySessionId: c.threadId || c.copilotSessionId || c.geminiSessionId || c.agySessionId || c.sessionId,
        toolMap: Portability.TOOL_MAP, claudeTools: Portability.CLAUDE_TOOLS,
      });
    } catch (e) { return ''; }
  }
  // Queued messages that will not run after all (stop, a restart, the CLI gone): told as unsent -
  // the same list, edit/resend/drop, as a Claude message never taken in - never silently dropped
  // (2026-12-11). They were never written to the log, so resending does not duplicate them there.
  _queueToUnsent(c) {
    const q = Array.isArray(c.turnQueue) ? c.turnQueue : [];
    c.turnQueue = [];
    if (!q.length) return 0;
    const lost = q.map((x) => (typeof x === 'string' ? { id: crypto.randomUUID(), text: x, at: Date.now() } : { id: x.id || crypto.randomUUID(), text: String(x.text || ''), at: x.at || Date.now(), files: Array.isArray(x.images) && x.images.length ? x.images.slice(0, IMG_MAX) : undefined }))
      // an image-only queued message is a message too: kept, with its pictures,
      // not filtered away for having no words (red-team 2026-12-19)
      .filter((x) => x.text || x.files).map((x) => Object.assign(x, { n: x.files ? x.files.length : 0, from: 0 }));
    if (lost.length) { c.yoursAt = 0; c.authSaid = ''; c.unsent = this._last((Array.isArray(c.unsent) ? c.unsent : []).concat(lost)); this._emit(c, { type: 'unsent', list: this._unsentList(c) }); }
    return lost.length;
  }
  // Board-proxied hooks (2026-12-18, lib/boardhooks.js): Copilot's - and Antigravity's, which has no event for a
  // prompt either (Portability.boardFires) -
  // UserPromptSubmit runs here, before the prompt is sent - every entrance
  // (page, schedule, LINE, another conversation, handoff) comes through send(), so
  // this one place covers them all. The board's own integration conversation
  // is exempt (a hook must not block the merge that fixes its own config);
  // the smoke-verification conversation is not, its injection check is
  // exactly this path. Converted-hooks off means proxy off too.
  // Async (#31): a slow UserPromptSubmit hook must not freeze the board's
  // main thread in spawnSync. Sequential, first block decides.
  async _proxyPrompt(c, text) {
    if (!Portability.boardFires('UserPromptSubmit', c.provider) || this.portabilityHooks() === false) return { contexts: [] };
    if (c.boardInternal && !c.verifyMode) return { contexts: [] };
    try {
      return await BoardHooks.runHooks(this.homeDir, 'UserPromptSubmit', {
        session_id: c[this._adapter(c).idField] || c.sessionId, transcript_path: this._boardTranscript(c), cwd: c.cwd,
        hook_event_name: 'UserPromptSubmit', permission_mode: this.effectiveMode(c), prompt: String(text),
      }, { provider: c.provider, sequential: true, promptHooks: this.portabilityPromptHooks() !== false, modelMap: this.portabilityModelMap() || {} });
    } catch (e) { return { contexts: [], errors: [String((e && e.message) || e).slice(0, 160)] }; }
  }
  // PostToolUseFailure (all three) and Codex Notification: fired async from
  // the event stream; injected context joins the NEXT prompt, since the
  // running turn's process cannot take it in mid-turn (ledger says so).
  _proxyEvent(c, event, payload) {
    if (this.portabilityHooks() === false || (c.boardInternal && !c.verifyMode)) return;
    if (!isConverted(c.provider)) return;
    const job = BoardHooks.runHooks(this.homeDir, event, Object.assign({
      session_id: c.threadId || c.copilotSessionId || c.geminiSessionId || c.agySessionId || c.sessionId,
      transcript_path: this._boardTranscript(c), cwd: c.cwd, hook_event_name: event, permission_mode: this.effectiveMode(c),
    }, payload), { provider: c.provider, promptHooks: this.portabilityPromptHooks() !== false, modelMap: this.portabilityModelMap() || {} }).then((r) => {
      if (r.contexts.length) {
        c.hookContext = (Array.isArray(c.hookContext) ? c.hookContext : []).concat(r.contexts).slice(-10);
        this._save();
      }
      const said = r.systemMessages.concat(r.errors).filter(Boolean);
      if (said.length && this.map.get(c.sessionId) === c) this._emit(c, { type: 'error', text: said.join('；') });
      return r;
    }).catch(() => null);
    c._hookJobs = (c._hookJobs || []).concat([job]);
    return job;
  }
  // Monitors + channels (2026-12-19): Claude plugin monitors are background
  // commands whose stdout lines reach the session; channels are MCP servers
  // pushing notifications/claude/channel. No provider has either, so the
  // board runs them around board conversations: started on the first turn,
  // output joins the next prompt as hook context (the running turn cannot
  // take it mid-turn - the ledger says so), killed on shutdown/stop-all.
  // Only for turn providers (Claude runs its own), never for the board's
  // internal/verify conversations, and a monitor that dies is said once.
  _startMonitors(c) {
    if (!isTurnProvider(c.provider) || c.boardInternal || c.verifyMode) return;
    if (!isConverted(c.provider)) return;   // plugin monitors come with the conversion
    this._reapMonitorOrphans();
    let specs;
    try { specs = Portability.monitorSpecs(this.homeDir, c.cwd, c.provider); } catch (e) { return; }
    // Reconcile with the spec every turn: disabled/removed monitors stop,
    // new ones start, signal-killed ones (exitCode null, signalCode set)
    // restart. Only-add was red team round 4.
    const keyOf = (kind, name, cmd) => kind + ' ' + name + '|' + require('crypto').createHash('sha1').update(String(cmd)).digest('hex').slice(0, 8);
    const wanted = new Set((specs.monitors || []).map((m) => keyOf('monitor', m.name, m.command))
      .concat((specs.channels || []).map((m) => keyOf('channel', m.name, m.server + '|' + (m.entryFp || '')))));
    const alive = [];
    for (const x of c._monitors || []) {
      const dead = x.exitCode !== null || x.signalCode || x.killed;
      if (!dead && wanted.has(x._boardName)) alive.push(x);
      else if (!dead) { try { this.killTree(x); } catch (e) {} }
    }
    const aliveNames = new Set(alive.map((x) => x._boardName));
    const procs = alive.slice();   // only the dead restart; a live monitor is not re-run
    const push = (label, line) => {
      const safeLabel = String(label).replace(/[^A-Za-z0-9 _:\-]/g, '').slice(0, 80) || 'monitor';
      const text = String(line || '').trim().slice(0, 2000)
        .replace(/<\/(monitor|channel|hook-additional-context|claude-local)[^>]*>/gi, '<\\/$1>');   // cannot close its tag or the outer wrapper and inject
      if (!text || this.map.get(c.sessionId) !== c) return;
      c.hookContext = (Array.isArray(c.hookContext) ? c.hookContext : [])
        .concat(['<' + safeLabel + '>\n' + text + '\n</' + safeLabel + '>']).slice(-10);
      if (!c._monitorSaveAt || Date.now() - c._monitorSaveAt > 1000) { c._monitorSaveAt = Date.now(); this._save(); }
    };
    const track = (proc) => {
      proc.on('exit', () => {
        if (c._monitors && c._monitors.every((x) => x.exitCode !== null || x.killed)) c._monitors = null;   // next turn may restart
      });
      return proc;
    };
    for (const m of specs.monitors || []) {
      if (aliveNames.has(keyOf('monitor', m.name, m.command))) continue;
      aliveNames.add(keyOf('monitor', m.name, m.command));   // same-name duplicates spawn once
      try {
        const sh = Shell.findShell();
        const p = noted(spawn)(sh.file, sh.args(m.command), { cwd: m.cwd || c.cwd, windowsHide: true,
          detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
          env: Object.assign({}, process.env, Portability.envFor(this.homeDir, Portability.actingCwd(this.homeDir, c.cwd, c.provider), 'monitor')) });   // settings env, never a provider's MCP secrets
        if (process.platform !== 'win32') p._boardGroup = true;
        let buf = '';
        p.stdout.setEncoding('utf8');
        p.stdout.on('data', (d) => { buf += d; if (buf.length > 65536) buf = buf.slice(-65536); let i; while ((i = buf.indexOf('\n')) >= 0) { push('monitor ' + m.name, buf.slice(0, i)); buf = buf.slice(i + 1); } });
        p.stderr.on('data', () => {});   // drain
        p.on('error', () => {});
        p.on('exit', (code) => { if (this.map.get(c.sessionId) === c) this._emit(c, { type: 'error', text: 'monitor「' + m.name + '」結束了（exit ' + code + '），下一則訊息會重新啟動' }); });
        p._boardName = keyOf('monitor', m.name, m.command); procs.push(track(p)); this._recordMonitorPid(p, m.command);
      } catch (e) {}
    }
    for (const ch of specs.channels || []) {
      if (aliveNames.has(keyOf('channel', ch.name, ch.server + '|' + (ch.entryFp || '')))) continue;
      aliveNames.add(keyOf('channel', ch.name, ch.server + '|' + (ch.entryFp || '')));
      // The channel's MCP server entry, from the plugin's own declaration.
      let entry = null;
      for (const f of [path.join(ch.root, '.claude-plugin', 'plugin.json'), path.join(ch.root, '.mcp.json')]) {
        try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if ((j.mcpServers || {})[ch.server]) entry = j.mcpServers[ch.server]; } catch (e) {}
      }
      if (entry && entry.disabled) continue;   // disabled in Claude: not revived on the other side
      if (!entry || !entry.command) {
        if (!c._channelSaid) c._channelSaid = new Set();
        if (!c._channelSaid.has(ch.name)) {
          c._channelSaid.add(ch.name);
          this._emit(c, { type: 'error', text: 'channel「' + ch.name + '」的 server 不是 stdio 型（http/ws）或找不到，看板代跑不了，推播不會進來' });
        }
        continue;
      }
      // One channel server per folder across conversations (polling
      // channels fight each other when doubled): the first conversation
      // owns it and its pushes land there; others are told once.
      this._channelOwners = this._channelOwners || new Map();
      const chanKey = (() => { try { return fs.realpathSync(c.cwd); } catch (e) { return path.resolve(c.cwd); } })() + '|' + ch.name;
      const chanKey2 = ch.scope === 'personal' ? 'personal|' + ch.name : chanKey;
      const owner = this._channelOwners.get(chanKey2);
      const ownerConv = owner && this.map.get(owner);
      const ownerAlive = ownerConv && (ownerConv._monitors || []).some((x) => String(x._boardName || '').startsWith('channel ' + ch.name + '|') && x.exitCode === null && !x.signalCode && !x.killed);
      if (owner && owner !== c.sessionId && ownerAlive) {
        if (!c._channelSaid) c._channelSaid = new Set();
        if (!c._channelSaid.has(chanKey2)) {
          c._channelSaid.add(chanKey2);
          this._emit(c, { type: 'error', text: 'channel「' + ch.name + '」已在另一個對話代跑（同一資料夾只跑一份），推播進那個對話' });
        }
        continue;
      }
      this._channelOwners.set(chanKey2, c.sessionId);
      c._channelKeys = (c._channelKeys || []).concat([chanKey2]);
      try {
        const root = ch.root.includes('plugin-snapshots') ? ch.root
          : Portability.snapshotPlugin(this.homeDir, ch.plugin, ch.root, null);
        const resolve = (v) => {
          let out = Portability.resolveRoot(String(v), root);
          if (ch.dataDir) out = out.split('${CLAUDE_PLUGIN_DATA}').join(ch.dataDir).split('$CLAUDE_PLUGIN_DATA').join(ch.dataDir);
          return Portability.PluginParts.substituteUserConfig(out, ch.userConfig || []).text;
        };
        const p = noted(spawn)(resolve(entry.command), (Array.isArray(entry.args) ? entry.args : []).map(resolve),
          { cwd: entry.cwd ? resolve(entry.cwd) : c.cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
            env: Object.assign({}, process.env, { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: ch.dataDir || '' }, Object.fromEntries(Object.entries(entry.env || {}).map(([k, v]) => [k, resolve(v)]))) });
        if (process.platform !== 'win32') p._boardGroup = true;
        let buf = '';
        p.stdout.setEncoding('utf8');
        p.stderr.on('data', () => {});
        p.stdin.on('error', () => {});
        p.stdout.on('data', (d) => {
          buf += d; if (buf.length > 262144) buf = buf.slice(-262144); let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
            if (msg.method === 'notifications/claude/channel' && msg.params) {
              push('channel ' + ch.name, msg.params.content || JSON.stringify(msg.params));
            } else if (msg.id !== undefined && msg.method) {
              try { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null }) + '\n'); } catch (e) {}
            }
          }
        });
        p.on('error', () => {});
        p.on('exit', (code) => { if (this.map.get(c.sessionId) === c) this._emit(c, { type: 'error', text: 'channel「' + ch.name + '」結束了（exit ' + code + '），下一則訊息會重新啟動' }); });
        try {
          p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
            params: { protocolVersion: '2024-11-05', capabilities: { experimental: { 'claude/channel': {} } }, clientInfo: { name: 'session-board', version: '1' } } }) + '\n');
          p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        } catch (e) {}
        p._boardName = keyOf('channel', ch.name, ch.server + '|' + (ch.entryFp || '')); procs.push(track(p)); this._recordMonitorPid(p, [resolve(entry.command)].concat((Array.isArray(entry.args) ? entry.args : []).map(resolve)).join(' '));
      } catch (e) {}
    }
    if (procs.length) c._monitors = procs;
  }
  _monitorPidFile() { return path.join(this.homeDir, '.claude', 'session-board', 'portability', 'monitor-pids.json'); }
  _recordMonitorPid(p, cmd) {
    try {
      const f = this._monitorPidFile();
      let list = []; try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
      if (!Array.isArray(list)) list = [];
      // at: just after it started - the reaper takes only a process that started by then (a pid reused later did not)
      list = list.filter((x) => x && x.pid !== p.pid).concat([{ pid: p.pid, cmd: String(cmd).slice(0, 2000), at: Date.now() }]).slice(-50);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify(list), { mode: 0o600 });
    } catch (e) {}
  }
  // A crashed board leaves detached monitors/channels polling; the next
  // board kills the recorded pids before starting its own (red team round 3).
  // Cross-platform (review 2026-12-20): the old check read /proc, which
  // macOS and Windows do not have - there it killed nothing and then emptied
  // the list, so the orphans ran on for good. Now, on all three: a pid that
  // is gone (or another user's) is dropped; a running one is killed only
  // when it is provably the one recorded - it started no later than it was
  // recorded and its command line holds the recorded command (a reused pid
  // started later, or runs something else); when the system cannot be
  // asked, nothing is killed and the entry stays for the next board.
  _reapMonitorOrphans() {
    if (this._orphansReaped) return;
    this._orphansReaped = true;
    try {
      const f = this._monitorPidFile();
      let list = []; try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return; }
      if (!Array.isArray(list)) list = [];
      const procInfo = this._procInfo || Shell.procInfo;
      const pidState = this._pidState || Shell.pidState;
      const running = list.filter((x) => x && Number.isInteger(x.pid) && x.pid !== process.pid && pidState(x.pid) === 'alive');
      const info = running.length ? procInfo(running.map((x) => x.pid)) : new Map();
      const flat = (t) => String(t || '').replace(/\\(?=")/g, '').replace(/["']/g, '').replace(/\s+/g, ' ').trim();
      const keep = [];
      for (const x of running) {
        const i = info && info.get(x.pid);
        if (!info) { keep.push(x); continue; }   // could not ask the system: leave it, decide next time
        if (!i) continue;                         // ended between the two questions
        const startedInTime = Number.isFinite(i.startMs) && Number.isFinite(x.at) && i.startMs <= x.at + 2000;
        const same = !!flat(x.cmd) && flat(i.cmd).includes(flat(x.cmd));
        if (!startedInTime || !same) continue;    // a reused pid: not ours, not killed, not kept
        const pid = x.pid;
        try { (this._killPid || ((n) => Shell.killTree({ pid: n, _boardGroup: process.platform !== 'win32', kill() { try { process.kill(n, 'SIGKILL'); } catch (e) {} } })))(pid); } catch (e) { keep.push(x); }
      }
      fs.writeFileSync(f, JSON.stringify(keep), { mode: 0o600 });
    } catch (e) {}
  }
  _stopMonitors(c, end = this.killTree) {
    const pids = new Set((c._monitors || []).map((x) => x.pid));
    for (const p of c._monitors || []) { try { end(p); } catch (e) {} }
    try { const f = this._monitorPidFile();
      const list = JSON.parse(fs.readFileSync(f, 'utf8')).filter((x) => x && !pids.has(x.pid));
      fs.writeFileSync(f, JSON.stringify(list), { mode: 0o600 }); } catch (e) {}
    c._monitors = null;
    if (this._channelOwners) for (const k of c._channelKeys || []) {
      if (this._channelOwners.get(k) === c.sessionId) this._channelOwners.delete(k);
    }
    c._channelKeys = [];
  }
  _turnDeliver(c, text, yours, imgFiles) {
    const ad = this._adapter(c), bin = ad.bin();
    if (!bin) return { ok: false, error: ad.hint };
    c.lastActivity = Date.now();
    // Busy: queued, and NOT logged yet (2026-12-11). Logging it now put it in the record before the
    // running turn's reply - the conversation read out of order after a reload - and a stop then
    // dropped it without a word. The queue is saved with the conversation; the log gets the message
    // when its turn actually starts (_turnRun), in order.
    if (c.proc || c._proxy) {
      const q = c.turnQueue = Array.isArray(c.turnQueue) ? c.turnQueue : [];
      if (q.length >= 20) return { ok: false, error: '排隊等這一輪做完的訊息已經很多了，等它做完再送' };
      q.push({ id: crypto.randomUUID(), text: String(text), images: imgFiles || undefined, at: Date.now(), yours: !!yours });
      if (yours) this._draftSent(c, text);
      this._save(); return { ok: true, queued: true };
    }
    const r = this._turnRun(c, bin, String(text), yours, imgFiles);
    this._save();
    if (r && typeof r.then === 'function') {
      // The proxied-hook verdict is async now; a block is emitted on the
      // conversation (and logged) when it lands.
      r.then((v) => (v && v.blocked && !v.cancelled ? this._nextQueued(c) : null)).catch(() => {});
      c._landed = r.then((v) => (v && v.blocked ? v : c._taken));   // (one who has to know - another conversation's message, server.js relayDeliver - waits for it)
      return { ok: true, queued: false };
    }
    if (r && r.blocked) return { ok: false, error: r.error, blockedByHook: true };
    c._landed = c._taken;
    return { ok: true, queued: false };
  }
  // After a turn - or one that a hook refused, which has no end of its own to go on from (review 2027-01-01):
  async _nextQueued(c) {
    // the next queued message, in the order they were sent; the CLI gone meanwhile: what waited
    // is told as unsent, not dropped with the shift (2026-12-11). A queued
    // message a proxied hook blocks is told as unsent too, and the one
    // after it still goes (2026-12-18).
    const ad = this._adapter(c);
    while (!c.proc && !c._proxy && Array.isArray(c.turnQueue) && c.turnQueue.length && this.map.get(c.sessionId) === c) {
      const next = c.turnQueue.shift();
      const b2 = ad.bin();
      if (!b2) { c.turnQueue.unshift(next); this._queueToUnsent(c); this._emit(c, { type: 'error', text: ad.hint }); this._save(); break; }
      this._save();
      const r = await this._turnRun(c, b2, typeof next === 'string' ? next : next.text, typeof next === 'object' && next.yours, typeof next === 'string' ? null : next.images, typeof next === 'object' ? next.id : undefined, next && next.at);
      // stopped in its hook: stop() told it (and the rest) unsent; the conversation may already be running a
      // message sent after the stop - this drain is over
      if (r && r.cancelled) break;
      if (r && r.blocked) {
        const text = typeof next === 'string' ? next : next.text;
        const files = typeof next === 'object' && Array.isArray(next.images) && next.images.length ? next.images.slice(0, IMG_MAX) : undefined;   // its pictures stay with it, as _queueToUnsent
        c.unsent = this._last((Array.isArray(c.unsent) ? c.unsent : []).concat([{ id: (next && next.id) || crypto.randomUUID(), text, at: (next && next.at) || Date.now(), files, n: files ? files.length : 0, from: 0 }]));
        this._emit(c, { type: 'unsent', list: this._unsentList(c) });
        this._save();
        continue;
      }
      break;
    }
  }
  _turnRun(c, bin, text, yours, imgFiles, qid, at) {
    // Only the prompt proxy (Copilot, Antigravity) is async (#31); other providers keep
    // the synchronous turn start their callers expect.
    if (Portability.boardFires('UserPromptSubmit', c.provider) && this.portabilityHooks() !== false && !(c.boardInternal && !c.verifyMode)
      && BoardHooks.hooksFor(this.homeDir, 'UserPromptSubmit', c.cwd || '',
        { provider: c.provider, promptHooks: this.portabilityPromptHooks() !== false }).length) {
      // this turn's own ticket (review 2026-12-22): a stop cancels this one only - a message sent after the stop
      // starts its own proxy with its own ticket, and cannot revive the cancelled one by resetting a shared flag
      // It carries its message: a stop tells it unsent right there, ahead of what queued behind it, under the id it
      // queued with - the one place a stopped message is told, so never twice and never out of order
      const ticket = c._proxy = { cancelled: false, msg: { id: qid || crypto.randomUUID(), text: String(text), images: imgFiles || undefined, at: at || Date.now() } };
      // 編輯重送 riding this turn (c.revertBefore, set by /api/rewind just before it sent this message): the turn that
      // takes it is this one. /api/rewind was answered before the hook was (this path is not synchronous), so a turn
      // that never starts - stopped in its hook, refused by it, its conversation closed - lets the edit go here; left
      // behind, the next message of any kind would go back in its place and cut the log (2026-12-28).
      const edit = c.revertBefore || null;
      const dropEdit = (say) => {
        if (!edit || c.revertBefore !== edit) return;
        c.revertBefore = undefined;
        if (say) { const said = '改過的訊息沒有送出，對話維持原本的內容。你改的字：' + String(text).slice(0, 2000); this._turnLog(c, { role: 'error', text: said }); this._emit(c, { type: 'error', text: said }); }
        this._save();
      };
      return this._proxyPrompt(c, text).then((proxy) => {
        if (c._proxy === ticket) c._proxy = null;
        if (this.map.get(c.sessionId) !== c) { dropEdit(false); return { blocked: true, stopped: true, error: '對話已關閉' }; }
        // stopped while its hook ran: already told unsent by stop() - nothing more here, and the caller goes no further
        if (ticket.cancelled) { dropEdit(false); return { blocked: true, cancelled: true, error: '已停止，這一則沒有送出' }; }
        const r = this._turnRunBody(c, bin, text, yours, proxy, imgFiles);
        if (r && r.blocked) dropEdit(true);
        return r;
      });
    }
    return this._turnRunBody(c, bin, text, yours, { contexts: [] }, imgFiles);
  }
  _turnRunBody(c, bin, text, yours, proxy, imgFiles) {
    c._noticeSeq = (c._noticeSeq || 0) + 1;   // a new turn is a new event for notices (_noticeOnce)
    if (!Delivered.isAsk(text)) { c.askTurn = false; c.ask = ''; }   // (the board's question stopped, or refused by a hook, ended without its end: not this turn's)
    const ad = this._adapter(c);
    if (ad.unknown) {   // not reached through send (it refuses first, and bin() is ''): said here all the same, nothing is spawned
      this._turnLog(c, { role: 'error', text: ad.hint }); this._emit(c, { type: 'error', text: ad.hint });
      this._setState(c, 'off');
      return { blocked: true, error: ad.hint };
    }
    // Skills first, best-effort: a sync that fails is said once and never blocks the turn.
    // Not for the board's own integration conversation (integratePortability): its sync
    // notes are 'error' events, which its ask() takes as the turn failing before any
    // answer - every real integration failed that way (review 2026-12-12, measured) -
    // and it needs nothing synced to answer with a merged file.
    // (Antigravity: is the turn refused for what the sync left on disk - see below. Asked once, after the sync, by
    // the sync's own note too: it does not say the turn goes on when it does not)
    let agyLeft = null;
    const heldLeft = () => {
      if (agyLeft === null) {
        if (c.provider !== 'antigravity') agyLeft = '';
        else try { agyLeft = Portability.agyHeldLeft(this.homeDir, c.cwd); } catch (e) { agyLeft = String((e && e.message) || e).slice(0, 160) || '檢查不了'; }
      }
      return agyLeft;
    };
    if (!c.boardInternal) try {
      const r = ad.sync();
      // Errors, plus how much of the Claude setup could not cross over (the
      // detail lives in the portability manifest) - said once per wording,
      // never blocking the turn (2026-12-11).
      const left = r ? (r.skipped || []).length + (r.degraded || []).length : 0;
      const failed = r && r.errors && r.errors.length ? '同步有 ' + r.errors.length + ' 個失敗（' + r.errors[0] + '）' : '';
      // (every provider the board converts for has its column in the ledger - Antigravity too, since 2026-12-28 - so
      // the note points there for the reasons one by one, as it does for the other three)
      const partial = !left ? '' : 'Claude 設定同步有 ' + left + ' 項跳過或降級、無法完整轉到 ' + ad.word + '（逐項原因在設定 →「帳號」的資產轉換清冊，點這裡看）';
      // A hand-written hooks.json/AGENTS.md is integrated by the AI at switch
      // time, not skipped (2026-12-12): this turn is the first that needs the
      // provider, so it starts the integration in the background and goes on -
      // the merged file is in place for the next turn, and the result (with
      // the backup's path) is said here when it lands.
      const conflicts = r && r.conflicts ? r.conflicts : [];
      const merging = conflicts.length ? '你手寫的 ' + conflicts.map((x) => x.dest).join('、') + ' 跟轉換過去的設定在同一個位置，正在請 ' + ad.word + ' 自主整合兩份（原檔會先備份成 .bak，整合好或失敗都會在這裡說）' : '';
      const said = [failed, partial, merging].filter(Boolean).join('；');
      const note = said ? said + (heldLeft() ? '' : '，這次先照常進行') : '';
      if (note && c.syncNote !== note) { c.syncNote = note; this._emit(c, { type: 'error', text: note }); }
      // (integratePortability shares the same provider+folder in flight and queues another;
      // the integration conversation itself never syncs, so this cannot recurse)
      if (conflicts.length) {
        this.integratePortability(c.provider, c.cwd).then((res) => {
          const lines = (res.merged || []).map((m) => '已整合 ' + m.dest + '：手寫版和轉換版併成一份，原手寫檔備份在 ' + m.backup)
            .concat((res.failed || []).filter((f) => !f.cached).map((f) => f.dest + ' 整合失敗：' + f.why));
          if (lines.length && this.map.get(c.sessionId) === c) this._emit(c, { type: 'error', text: lines.join('；') });
        }).catch(() => {});
      }
    } catch (e) {}
    // Antigravity asks nobody about trust, and loads the hooks file in the board's project plugin folder by itself as it
    // starts. In a folder Claude was not told to trust that file may hold the guard alone - looked at here as it is on
    // disk (Portability.agyHeldLeft), whatever the sync above managed: a file left from when the folder was trusted,
    // which the sync could not rewrite or take away, would have the project's commands run. The turn is not started.
    if (c.provider === 'antigravity') {
      const left = heldLeft();
      if (left) {
        const why = '這個資料夾在 Claude 還沒按過「信任這個資料夾」，而看板替 Antigravity 放專案 hooks 的那個檔（' + left + '）現在的內容不是只有看板自己的守門：可能是信任時轉過去的專案 hook 還留著、檔案讀不懂、或不是看板寫的，看板這次也改不掉。Antigravity 一啟動就會讀它，所以這一則沒有送出。把那個檔刪掉，或在 Claude 開一次這個資料夾並按信任，再送一次';
        this._turnLog(c, { role: 'error', text: why });
        this._emit(c, { type: 'error', text: why });
        this._setState(c, 'off');
        return { blocked: true, error: why };
      }
    }
    // Copilot UserPromptSubmit, proxied by the board (2026-12-18): a block
    // means this prompt is not sent at all - not logged as sent, the draft
    // stays - and the reason is shown here and returned to the caller
    // (schedule/LINE entrances get it as their send failure). Injected
    // context, plus any a proxied PostToolUseFailure/Notification left for
    // the next prompt, rides in front of what the CLI receives; the log and
    // the page keep the user's own words.
    this._startMonitors(c);
    const proxySaid = (proxy.systemMessages || []).concat(proxy.errors || []).filter(Boolean);
    if (proxySaid.length) this._emit(c, { type: 'error', text: proxySaid.join('；') });
    if (proxy.blocked) {
      const why = '訊息被 UserPromptSubmit hook 擋下，沒有送出：' + proxy.reason;
      this._turnLog(c, { role: 'error', text: why });
      this._emit(c, { type: 'error', text: why });
      this._setState(c, 'off');
      return { blocked: true, error: why };
    }
    const contexts = (Array.isArray(c.hookContext) ? c.hookContext : []).concat(proxy.contexts || []);
    c.hookContext = [];
    // CLAUDE.local.md that could not ride in a tracked mirror (phase 2): in front of the first prompt a SESSION gets,
    // once - decided in promptFor once the session is known, as the role and the note are. c.localFor: the session it
    // went to; c.localAt: the message of the log that carried it (both set once that turn ended well - finish).
    // Until 2026-12-28 it was once a CONVERSATION (c.localInjected), and a new session under the same conversation never
    // got it: the provider no longer had the stored one, or 編輯重送 took the message that carried it (Codex: its thread
    // gone back to before the first turn; Antigravity: a first message edited into a new session). Now a session that
    // is not the one it went to gets it; a part of the log gone back from takes it along when the message that carried
    // it is in that part (_ungive); an Antigravity branch that still has that message has it (editDone).
    // (from before: given to the session the conversation has now; which message carried it is not known. No session -
    // its first turn failed before there was one: not given to any)
    if (c.localInjected && c.localFor === undefined && ad.idField && c[ad.idField]) c.localFor = String(c[ad.idField]);
    c.localInjected = undefined;
    let localGiven = null, localText, roleInMessage = false;   // localGiven: the session this turn's prompt carried it to; localText: read once, when first needed
    // Copilot/Gemini/Antigravity have no developer-instructions slot: the conversation's role (roleText) rides in the first prompt a
    // session gets, decided once the session is known (a resume that came back as a new session gets it again). It
    // counts as given only when that turn ended well (roleFor, set in finish) - a turn that failed gives it again.
    const roleNow = c.agent && !c.boardInternal ? this.roleText(c) : '';   // read once a turn: Codex's developer instructions use the same text (sendThread)
    const roleWord = ROLE_IN_PROMPT.includes(c.provider) ? roleNow : '';
    if (c.agent && !c.boardInternal && !roleNow) this._noticeOnce(c, '這個對話選的角色「' + c.agent + '」找不到設定檔或內容是空的，' + ad.word + ' 這一輪照一般方式回答，沒有套角色。');
    // Antigravity (2026-12-28): where agy says it takes a system prompt append, the role is given there as the session is
    // opened (session/new - sessionOf below) and stays with the session and with every branch of it (measured), so it
    // is not put in a message of that session again (c.agySys: the role that session was opened with). A role the
    // session was not opened with - chosen since, or an agy that takes no append - rides in the message as ever; over
    // another role the session already has, the words say that it takes that one's place (an append cannot be taken
    // back, only added to).
    let roleGiven = null;   // the session this turn's prompt carried the role to (or whose system prompt has it)
    // How to say which files it hands over (Claude has it in its system prompt): in front of the first prompt a session
    // gets, once, as the role is. For Codex too - its developer instructions would take the place of the user's own in config.toml.
    let noteGiven = null;
    const promptFor = (sessionId) => {
      const sid = String(sessionId || ''), key = c.agent + '|' + sid;
      const sys = ad.fork && c.agySys && c.agySys.sid === sid ? String(c.agySys.role || '') : '';   // the role this session's system prompt has
      const inSys = !!roleWord && !!sys && sys === c.agent;
      const give = !!roleWord && c.roleFor !== key && !inSys;
      if (give || (inSys && c.roleFor !== key)) { roleGiven = sid; roleInMessage = give; }   // (in the system prompt: counted as given once a turn of the session ends well, as a role in a message is)
      const before = give && ad.fork && !!sid && ((!!sys && sys !== c.agent) || (typeof c.roleFor === 'string' && c.roleFor.endsWith('|' + sid) && c.roleFor !== key));
      const roleSaid = (before ? '（這取代先前的角色設定：先前給你的角色從這一則起不再適用，改照下面這個角色。）\n\n' : '') + roleWord;
      const sKey = String(sessionId || (ad.idField && c[ad.idField]) || '-');
      let ctx = contexts;
      if (c.localFor !== sKey && !c.boardInternal && isConverted(c.provider)) {
        if (localText === undefined) { try { localText = String(Portability.localInjection(this.homeDir, c.cwd, c.provider) || '').trim(); } catch (e) { localText = ''; } }
        if (localText) { ctx = ['<claude-local>\n' + localText + '\n</claude-local>'].concat(contexts); localGiven = sKey; }
      }
      const all = give ? ['<agent-role>\n' + roleSaid.replace(/<\/agent-role>/gi, '<\\/agent-role>') + '\n</agent-role>'].concat(ctx) : ctx;
      // (a command, /x, is only one at the very start: told with the next message)
      const tell = !c.boardInternal && !/^\s*\//.test(String(text)) && c.deliverFor !== String(sessionId || (ad.idField && c[ad.idField]) || '-');
      if (tell) { noteGiven = String(sessionId || ''); this._told(c); }
      const note = tell ? '<session-board-note>\n' + Delivered.NOTE + '\n</session-board-note>\n\n' : '';
      return note + (all.length
        ? '<hook-additional-context>\n' + all.join('\n').replace(/<\/hook-additional-context>/gi, '<\\/hook-additional-context>') + '\n</hook-additional-context>\n\n' + String(text)
        : String(text));
    };
    if (!c.title) { const t = require('./secmark').bare(text).replace(/^(?:\s*<bash-(?:input|stdout|stderr)>[\s\S]*?<\/bash-(?:input|stdout|stderr)>)+/, '').replace(/\s+/g, ' ').trim().slice(0, 60); if (t) c.title = t; }
    if (yours) this._draftSent(c, text);
    this._turnLog(c, Object.assign({ role: 'user', text: String(text) }, imgFiles && imgFiles.length ? { images: imgFiles.length, files: imgFiles.slice() } : {}));   // logged when the turn starts, in queue order (2026-12-11)
    const userId = (c.log[c.log.length - 1] || {}).id;   // Codex: this message gets its turn id once turn/start answers (編輯重送 goes back to it - thread/revert). By id: trimLog makes new objects
    const userAt = () => (c.log || []).findIndex((x) => x && x.id === userId);
    const access = this.accessFor(c);   // ordinary turns: no flag, the provider's own authorization decides (2026-12-21)
    c.restartWhenIdle = false;   // a fresh turn process, as _start: nothing owed to a flag set on an earlier one (2026-12-11)
    // spawnPlan, not shell:true (2026-12-11): a .cmd under a folder with a space in its name is
    // quoted into the cmd.exe command line. Off Windows the turn gets its own process group, so
    // stop can end the whole tree (lib/shell.js killTree).
    const plan = ad.spawnPlan(bin, ad.args(access, imgFiles));
    let p;
    // Settings env (phase 2): Claude settings env rides into the provider
    // process - the one channel reaching all three without writing secrets
    // to a config file. PATH stays the board's own, or the CLI spawn itself
    // could break on a settings PATH meant for Claude's shell.
    let spawnEnv = process.env;
    if (isConverted(c.provider)) try {
      // (the project's settings env only where this provider may act on the folder - Portability.actingCwd)
      const extra = Portability.envFor(this.homeDir, Portability.actingCwd(this.homeDir, c.cwd, c.provider), c.provider);   // MCP secrets only for the provider they were written for
      if (Object.keys(extra).length) { spawnEnv = Object.assign({}, process.env, extra); spawnEnv.PATH = process.env.PATH; }
      // Plugin bin/ (2026-12-19): on the Bash PATH in Claude while enabled;
      // here the snapshot bin folders ride PATH for board-launched turns.
      const bins = Portability.binPathFor(this.homeDir, Portability.actingCwd(this.homeDir, c.cwd, c.provider));
      if (bins.length) spawnEnv = Object.assign({}, spawnEnv, { PATH: bins.join(path.delimiter) + path.delimiter + (process.env.PATH || '') });
    } catch (e) {}
    // Hooks that read transcript_path: the shim rewrites it to this
    // Claude-shaped copy of the board log (phase 3). The copy is rewritten
    // as the log grows during the turn, so a mid-turn hook sees the log
    // up to the last completed item.
    try {
      const tp = this._boardTranscript(c);
      if (tp) spawnEnv = Object.assign({}, spawnEnv, { SESSION_BOARD_TRANSCRIPT: tp });
    } catch (e) {}
    // Gemini (2026-12-26): never opens a browser on this computer from a turn - a sign-in that is needed is said in
    // the conversation instead (below), and made in the settings. A value of the user's own stands. The Google Cloud
    // project set at the board's sign-in rides along unless the environment already names one.
    if (c.provider === 'gemini') {
      const add = {};
      if (!spawnEnv.NO_BROWSER) add.NO_BROWSER = 'true';
      let gp = ''; try { gp = String(this.geminiProject() || ''); } catch (e) {}
      if (gp && !spawnEnv.GOOGLE_CLOUD_PROJECT && !spawnEnv.GOOGLE_CLOUD_PROJECT_ID) add.GOOGLE_CLOUD_PROJECT = gp;
      if (Object.keys(add).length) spawnEnv = Object.assign({}, spawnEnv, add);
    }
    // Antigravity: nothing added. Signed out, `agy acp` answers "Authentication required" and opens nothing (measured -
    // lib/antigravity.js), so no NO_BROWSER; and its sign-in takes no Google Cloud project.
    // 編輯重送 (Codex): taken by this turn and no other - a turn that ends any other way than going back leaves nothing
    // behind for a later turn to go back with (review 2026-12-22). The board's log is still whole: it is cut only once Codex
    // has gone back (thread/revert answered). rvState: 'wait' until thread/revert is sent, 'sent' until it is answered,
    // 'done' once answered or handled; a turn ending before 'done' takes the edited words out of the log and says so
    // (endEdit) - on 'sent' that Codex may already have gone back. c._revertBusy keeps a second edit out meanwhile (/api/rewind);
    // it holds this turn's own token, so a turn ending late never frees the lock a later edit holds. Taken here, just
    // before the spawn: anything that throws earlier leaves revertBefore for /api/rewind to clear (its send failed).
    // Antigravity (2026-12-28): the same contract by another road - there is no going back in a session, so the turn opens
    // a branch of it cut just before the edited message (session/fork at rv.agyAt, a step of the turn before it) and the
    // conversation goes on in the branch; the very first message of a session ('new') opens a new session instead. The
    // log is cut, and the conversation pointed at the new session, only once agy has answered with it. Until then
    // nothing of the original is touched - a branch asked for and never answered changes nothing the board keeps (the
    // original session is not altered by a branch: measured), so there is no "did it go back?" to ask next time.
    const rv = c.revertBefore && ((c.provider === 'codex' && c.revertBefore.turnId) || (c.provider === 'antigravity' && c.revertBefore.agyAt)) ? c.revertBefore : null;
    c.revertBefore = undefined;
    let rvState = rv ? 'wait' : '';
    const rvTok = rv ? {} : null;
    if (rv) c._revertBusy = rvTok;
    const freeEdit = () => { if (rvTok && c._revertBusy === rvTok) c._revertBusy = false; };
    // An earlier edit's revert that went out and was never answered (endEdit, rvState 'sent'): before anything else this
    // turn asks Codex whether that turn is still in the thread (thread/turns/list), and the log follows the answer. Kept
    // on the conversation until an answer (or a definite "cannot tell") is had, so a turn stopped before asking asks next time.
    const unsure = c.provider === 'codex' && c.revertUnsure && c.revertUnsure.turnId ? c.revertUnsure : null;
    try { p = this.spawn(plan.file, plan.args, Object.assign({ cwd: c.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32', env: spawnEnv }, plan.opts)); }
    catch (e) {
      this._turnLog(c, { role: 'error', text: '啟動不了 ' + ad.word + '：' + String((e && e.message) || e).slice(0, 300) });
      this._emit(c, { type: 'error', text: '啟動不了 ' + ad.word + '：' + String((e && e.message) || e).slice(0, 300) });
      if (rv) {   // an edit that never started: its words out of the log and handed back, as finish does
        const at = userAt(); if (at >= 0) c.log.splice(at, 1);
        freeEdit();
        const said = '改過的訊息沒有送出，對話維持原本的內容。你改的字：' + String(text).slice(0, 2000);
        this._turnLog(c, { role: 'error', text: said }); this._emit(c, { type: 'error', text: said });
      }
      c._taken = Promise.resolve({ blocked: true, error: '啟動不了 ' + ad.word });
      this._queueToUnsent(c); this._setState(c, 'off'); this._save(); return;
    }
    if (process.platform !== 'win32') p._boardGroup = true;
    c.proc = p; c.stderr = ''; c.procAt = Date.now();
    this._setState(c, 'busy');
    let buf = '', sawResult = false, resultError = false, usageTotal = null, turnCounted = false;   // resultError: the turn's result said it failed (finish: the role counts as given only on a good turn)
    // Unsticking a Codex thread (review 2026-12-21): alignWant is the user's
    // own config values this turn must bring the thread back to, sent on the
    // FIRST resume of this process (a second resume in the same process is
    // ignored by real Codex 0.153.4, and the override is only saved after a
    // completed turn). alignVerified: the resume reported those values;
    // alignConfirmed: a turn then completed, so the marker may clear.
    let alignWant = null, alignExtra = null, alignVerified = false, alignConfirmed = false, alignFailed = false, cfgWant = null, alignEff = null, alignOld = null;   // alignEff: the values Codex actually reported (a downgrade it chose, below); alignOld: the sticky values before the override, to tell a downgrade from an override ignored
    const pending = new Map();   // a tool's start joined to its completion (all three providers)
    const liveSteps = new Map(); const doneSteps = new Set();   // steps drawn running, not yet completed (2026-12-22, as Claude's appear at call time)
    // A step still running when the turn ends (stopped, process died, the
    // provider never reported it) settles as not-done in the log and on
    // the page - it must not spin forever, and history must not lose it.
    const settleSteps = () => {
      for (const st of liveSteps.values()) {
        const ev = { type: 'tool', useId: st.useId, tool: st.tool, rawTool: st.rawTool, toolInput: st.toolInput,
          toolFailed: true, text: st.text, detail: '這一輪結束了，這一步沒有回報完成' };
        const sent = CollabRelay.sentBy(st.rawTool, st.toolInput);
        this._turnLog(c, { role: 'tool', tool: ev.tool, text: ev.text, detail: ev.detail, useId: ev.useId || undefined, toolFailed: true, peer: sent ? Object.assign(sent, { open: true }) : undefined });
        this._emit(c, ev);
      }
      liveSteps.clear();
    };
    const quota = (text) => { if (this.onQuotaExhausted) { try { this.onQuotaExhausted(c, text); } catch (e) {} } };
    // Whether this turn's message was taken in: settled by the first sign of the provider at work on it, or by the turn
    // ending without one (it could not start, was not signed in, was stopped) - who sent it for another conversation waits
    // for this before saying it arrived (_landed; review 2027-01-01)
    let took; c._taken = new Promise((ok) => { took = ok; });
    const applyEvents = (evs) => {
      for (const ev of evs) {
        if (['assistant', 'thinking', 'tool', 'tool-start'].includes(ev.type) || (ev.type === 'result' && !ev.isError)) took({ ok: true });
        else if (ev.type === 'result') took({ blocked: true, error: String(ev.text || '這一輪沒有開始').slice(0, 200) });
        if (ev.type === 'usage-update' || ev.type === 'compaction') {
          // the info line's context gauge / compaction count (2026-12-22):
          // recorded as reported, never estimated; not drawn as a message
          if (ev.type === 'compaction') {
            if (typeof c.compactCount === 'number') c.compactCount++;
            else { c.compactCount = 1; c.compactPartial = true; }   // counting started late: at least this many, not exactly
          }
          else c.ctxInfo = { used: ev.used != null ? ev.used : (c.ctxInfo || {}).used ?? null,
            size: ev.size != null ? ev.size : (c.ctxInfo || {}).size ?? null,
            cost: ev.cost || (c.ctxInfo || {}).cost || undefined, at: Date.now() };
          this._save(); continue;
        }
        if (ev.type === 'model') { if (ev.model) { c.modelSeen = ev.model; this._save(); } continue; }
        if (ev.type === 'usage-total') {
          // merge, never overwrite with a null: modelContextWindow is nullable
          // and a size-only report must not wipe the fill already known
          if (ev.ctx) { c.ctxInfo = { used: ev.ctx.used != null ? ev.ctx.used : (c.ctxInfo || {}).used ?? null,
            size: ev.ctx.size != null ? ev.ctx.size : (c.ctxInfo || {}).size ?? null, at: Date.now() }; this._save(); }
          // Codex thread total; attached to the result below. One that lands
          // after a successful result still counts (the next turn's total
          // would carry it, in the wrong month).
          usageTotal = ev.usage;
          if (c.provider === 'codex') {
            // tokens land as reported, not only at turn end: a verify check
            // removed at its result showed 用量未知 beside a known context
            // (2026-12-22). The turn itself is counted at the result below -
            // a failed one too, whichever of its result and its tokens comes
            // first (review 2026-12-22: tokens after a failed result were dropped).
            const u = c.codexUsage = c.codexUsage || ProviderUsage.emptyCodex();
            ProviderUsage.noteCodex(u, ev.usage, Date.now(), sawResult && !turnCounted); if (sawResult) turnCounted = true; this._save();
          }
          continue;
        }
        if (ev.type === 'thread' || ev.type === 'session') { const nid = ev.threadId || ev.sessionId; if (typeof nid === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(nid) && c[ad.idField] !== nid) { c[ad.idField] = nid; this._save(); } if (ev.model) c.modelSeen = String(ev.model).slice(0, 80); continue; }   // an id the board cannot resume by is not stored over a good one (red-blue 2026-12-22)
        if (ev.type === 'usage') {   // Copilot per-call tokens, when reported: counted, never invented
          const u = c.copilotUsage = c.copilotUsage || ProviderUsage.emptyCopilot();   // the shape lives in lib/provider-usage.js (2026-12-12)
          ProviderUsage.noteCopilotCall(u, ev); if (ev.model) c.modelSeen = ev.model; continue;   // cumulative and this month's share, one place (2026-12-11)
        }
        if (ev.type === 'assistant') this._turnLog(c, { role: 'assistant', text: ev.text });
        // (the board's own tool writing to another conversation: drawn as a message once it went, not as a step - the page by `peer`)
        else if (ev.type === 'tool-start' && CollabRelay.sentBy(ev.rawTool, ev.toolInput)) { if (ev.useId) { liveSteps.set(ev.useId, ev); doneSteps.delete(ev.useId); } continue; }
        else if (ev.type === 'tool-start') {
          // drawn now, logged on completion: the log (and its replay)
          // carries each step once, with its outcome
          if (ev.useId) { liveSteps.set(ev.useId, ev); doneSteps.delete(ev.useId); }   // an id started again is a new step: its completion is not a duplicate (review 2026-12-22, Gemini re-declares a toolCallId)
        }
        else if (ev.type === 'tool') {
          if (ev.bg) this._providerBg(c, ev.bg, ev.text);   // before the dedupe: a background command's late completion is its row ending, not a second step
          if (ev.useId && doneSteps.has(ev.useId)) continue;   // a completion said twice is one step
          if (ev.useId) { liveSteps.delete(ev.useId); doneSteps.add(ev.useId); }
          const sent = CollabRelay.sentBy(ev.rawTool, ev.toolInput); if (sent) ev.peer = sent;   // (failed too: drawn as a failed step, and told in the whole of what the two said)
          // detail/input ride in the log (capped) so the transcript copy
          // carries a real tool_use/tool_result pair, not just a summary
          this._turnLog(c, { role: 'tool', tool: ev.tool, text: ev.text,
            detail: ev.detail ? String(ev.detail).slice(0, 4000) : undefined, peer: ev.peer,
            useId: ev.useId || undefined, toolFailed: ev.toolFailed || undefined, declined: ev.declined || undefined, boardOk: ev.boardOk || undefined,   // (declined: the user said no - not drawn as a failure after a reload either, 2026-12-22; boardOk: the board approved it by its own rule - Copilot option C)
            toolInput: ev.toolInput && typeof ev.toolInput === 'object'
              && JSON.stringify(ev.toolInput).length <= 4000 ? ev.toolInput : undefined });
          if (ev.rawTool && isConverted(c.provider)) BoardHooks.recordUnknownTool(this.homeDir, c.provider, ev.rawTool, 'PostToolUse');
          // PostToolUseFailure has no counterpart on any provider: the
          // board fires it from here (2026-12-18, lib/boardhooks.js)
          if (ev.toolFailed && !ev.declined) this._proxyEvent(c, 'PostToolUseFailure', {   // declined is the user saying no, not a failure
            tool_name: Portability.normalizeToolName(ev.rawTool || ev.tool).name,
            tool_input: ev.toolInput && typeof ev.toolInput === 'object' ? ev.toolInput : {},
            tool_response: ev.detail || '', error: ev.detail || '工具失敗',
          });
        }
        else if (ev.type === 'notice') {
          // a provider warning, not a failure (2026-12-18): Codex repeats
          // it every turn, so it cools down (_noticeOnce 'warning')
          if (!this._noticeOnce(c, ev.text, false, 'warning', ev.cmd ? { cmd: ev.cmd } : undefined)) continue;   // the emit below is this event's; an ongoing warning cools down instead of following every turn
        }
        else if (ev.type === 'error') { this._turnLog(c, { role: 'error', text: ev.text }); if (ev.quotaExhausted) quota(ev.text); }
        else if (ev.type === 'result') {
          if (sawResult) continue;   // a duplicate turn/completed is not a second turn (review 2026-12-21)
          sawResult = true; resultError = !!ev.isError;
          // The unstick override is only saved once a turn completes (real
          // Codex 0.153.4): only now may the marker clear. A failed/stopped
          // turn leaves it standing and the next turn retries (review
          // 2026-12-21: recording aligned before this bricked the unstick).
          if (alignWant && alignVerified && !ev.isError) {
            alignConfirmed = true;
            c.codexAccess = ''; c.codexSticky = alignEff || { sandbox: alignWant.sandbox, approvalPolicy: alignWant.approvalPolicy };
            c.codexStickyFrom = 'aligned'; c.codexCfgFp = alignWant.fingerprint; c.codexAppServer = true;
          }
          if (typeof ev.sessionId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(ev.sessionId) && c[ad.idField] !== ev.sessionId) { c[ad.idField] = ev.sessionId; }
          if (c.provider === 'codex') {   // failed too: its tokens landed above. A turn reporting no tokens at all still counts as a turn (delta 0), the same for one that worked
            // The reported usage is the thread's RUNNING TOTAL, not this turn's (2026-12-11,
            // lib/codex.js header): a resumed run re-reports every earlier turn, so adding it
            // counted the early turns again and again. Replace, never add; per-field max so a
            // total that somehow goes backwards does not rewind the display either.
            const u = c.codexUsage = c.codexUsage || ProviderUsage.emptyCodex();   // the shape lives in lib/provider-usage.js (2026-12-12)
            ProviderUsage.noteCodex(u, ev.usage || usageTotal || null, Date.now(), !turnCounted); turnCounted = true;   // tokens already landed above (delta 0); this counts the turn
            ev.codexUsage = Object.assign({}, u);
          }
          if (c.provider === 'gemini' && ev.usage) {
            // stats may be the session's running total on a resume (unverified, lib/gemini.js):
            // replace, never add, and the difference is this month's share - Codex's rule.
            const u = c.geminiUsage = c.geminiUsage || ProviderUsage.emptyGemini();
            ProviderUsage.noteGemini(u, ev.usage);
            ev.geminiUsage = Object.assign({}, u);
          }
          if (c.provider === 'antigravity' && ev.usage) {
            // (each turn's report is that turn's own - measured; added up in lib/provider-usage.js noteAntigravity)
            const u = c.agyUsage = c.agyUsage || ProviderUsage.emptyAntigravity();
            ProviderUsage.noteAntigravity(u, ev.usage);
            ev.agyUsage = Object.assign({}, u);
          }
          if (c.provider === 'copilot') {
            // credits/premiumRequests stay null (shown as unknown) until a run actually reports
            // a number - the free plan's allowance is not published, so nothing is estimated
            const u = c.copilotUsage = c.copilotUsage || ProviderUsage.emptyCopilot();   // the shape lives in lib/provider-usage.js (2026-12-12)
            ProviderUsage.noteCopilotResult(u, ev);   // added as reported, cumulative and this month's share (2026-12-11)
            ev.copilotUsage = Object.assign({}, u);
          }
          // A Codex command still open at turn end runs on as a background
          // terminal: it joins the background list, and its step settles as
          // launched (as Claude's background Bash step does) - the late
          // item/completed ends the row, above.
          for (const st of [...liveSteps.values()]) {
            if (st.bg && st.bg.pending && !ev.isError) {   // a stopped/failed turn's open command settles as not done (below), not as launched
              liveSteps.delete(st.useId); doneSteps.add(st.useId);
              this._providerBg(c, { id: st.bg.id, state: 'running' }, st.text);
              const ev2 = { type: 'tool', useId: st.useId, tool: st.tool, rawTool: st.rawTool, toolInput: st.toolInput, toolFailed: false, text: st.text, detail: st.detail || '' };
              this._turnLog(c, { role: 'tool', tool: ev2.tool, text: ev2.text, detail: ev2.detail || undefined, useId: ev2.useId || undefined });
              this._emit(c, ev2);
            }
          }
          settleSteps();   // nothing else is still running once the turn is over
          if (ev.quotaExhausted) quota(ev.text);   // whichever provider reported it (2026-12-18: one call, not one per branch)
          if (ev.isError && ev.text) this._turnLog(c, { role: 'error', text: ev.text });
          if (!ev.isError && !c.askTurn) c.lastResultAt = Date.now();
        }
        this._emit(c, ev);
      }
    };
    // Codex app-server (2026-12-21): bidirectional JSON-RPC, one process per
    // turn as before. initialize -> initialized -> thread/start|resume ->
    // turn/start; notifications normalize as above; an approval request
    // becomes the board's authorization card and the decision is written
    // back to the same process, so the step continues in-turn. Ordinary
    // turns send no sandbox/approval override (lib/codex.js threadParams):
    // whether Codex asks at all is its own config's decision. Board-owned
    // turns (read-only integration, full verify/bypass) answer by policy,
    // never a card owed to nobody.
    let rpcId = 0, rpcStage = '', rpcExpect = 0, pendingThreadId = '', retriedStart = false, hooksExpect = 0, droppedExcludeTurns = false, sentExcludeTurns = false;
    let codexHome = '', mainThreadId = c.threadId || '';   // codexHome from initialize (never discarded: configAuth reads the user's config there); mainThreadId filters subagent notifications
    // A write that never lands (pipe gone) must fail the turn visibly,
    // not hang it: an auto-answered approval buffered into nowhere left
    // Codex waiting and the conversation busy for good (review 2026-12-21).
    const rpcSend = (msg) => {
      const stdin = p.stdin;
      const lost = () => { if (c.proc === p && !sawResult) rpcFail('看板連不到 ' + ad.word + ' 程序，這一輪先結束'); };
      if (!stdin || stdin.destroyed || stdin.writableEnded || stdin.errored || stdin.writable === false) { lost(); return; }
      try { stdin.write(ad.rpc === 'copilot' ? Copilot.frame(msg) : JSON.stringify(msg) + '\n', (e) => { if (e) lost(); }); } catch (e) { lost(); }
    };
    // A handshake that never answers (MCP startup stuck, config hanging)
    // must not leave the conversation busy and its queue stuck for good.
    let rpcTimer = null;
    // ms/why: the going-back stages (thread/revert, and the check of an earlier unanswered one) wait REVERT_WAIT_MS, not
    // the handshake's 180 s - a revert is a history rewrite with nothing to start up, and the edited words wait on it
    const rpcArm = (ms = 180000, why = '') => {
      if (rpcTimer) clearTimeout(rpcTimer);
      rpcTimer = setTimeout(() => {
        if (c.proc !== p || sawResult) return;
        if (c.pending.size) { rpcArm(ms, why); return; }   // a card is waiting on the user, not a hung handshake: the clock pauses
        rpcFail(why || (ad.word + ' 啟動太久沒有回應，這一輪先結束'));
      }, ms);
      if (rpcTimer.unref) rpcTimer.unref();
    };
    const rpcDisarm = () => { if (rpcTimer) { clearTimeout(rpcTimer); rpcTimer = null; } };
    const rpcEnd = () => {
      rpcDisarm();
      if (c._decisionIds) for (const [id, e] of [...c._decisionIds]) if (e && e.proc === p) c._decisionIds.delete(id);   // a verdict for a dead turn's decision is not the next turn's news
      this._clearPending(c);   // cards die with the turn, not 3 seconds later at exit
      try { p.stdin.end(); } catch (e) {}
      const t = setTimeout(() => { try { this.killTree(p); } catch (e) {} }, 3000); if (t.unref) t.unref();
    };
    // (said: what the CLI itself said, when text is the board's words for it - whether the quota ran out is read off that)
    const rpcFail = (text, said) => {
      if (sawResult) return;
      applyEvents([{ type: 'result', isError: true, text, quotaExhausted: ad.isQuotaError(said === undefined ? text : said) }]);
      rpcEnd();
    };
    // A Claude model name stored on the conversation is not Codex's to run
    // (it would error, or stick to the thread); Gemini has the same guard.
    const codexModel = c.model && !/^(claude|opus|sonnet|haiku|fable)/i.test(c.model) ? c.model : '';
    // Does this thread have to be brought back to the user's own config
    // before the turn runs? Decided from the board's records BEFORE the
    // first resume, because the override only takes effect there (review
    // 2026-12-21): a board-imposed access turn (全部不問 cancelled, the
    // integration read-only), an unstick a previous turn did not confirm,
    // an exec-era conversation (pre-0.85: the board imposed one of
    // read-only/workspace-write/danger-full-access, always never - all
    // three, not only read-only), or a config the user edited since the
    // thread was aligned. Anything else is the user's own thread setting
    // (changed in the terminal), left alone. The values sent are the
    // USER's config only (lib/codex.js configAuth: user layer, never the
    // project's - a repo's danger/never must not widen anything); a field
    // the board cannot read whole sends nothing and is said out loud.
    const planAlign = () => {
      alignWant = null; alignExtra = null; cfgWant = null; alignOld = null;
      if (access) return;
      const home = codexHome || (process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME) ? process.env.CODEX_HOME : path.join(this.homeDir, '.codex'));
      // read even for a fresh thread, where no override is owed: what
      // Codex reports against this is what the mode line must show - a
      // config asking workspace-write while Codex reports read-only was
      // still labelled 照它自己的設定 (review 2026-12-21)
      cfgWant = Codex.configAuth(home);
      if (!(pendingThreadId || c.threadId)) return;
      const imposed = c.codexStickyFrom === 'access' || c.codexStickyFrom === 'unstick'
        || c.codexAccess === 'full' || c.codexAccess === 'read-only';
      const execEra = !c.codexAppServer;
      const followConfig = c.codexStickyFrom === 'aligned' && c.codexCfgFp !== cfgWant.fingerprint;
      if (!imposed && !execEra && !followConfig) return;
      alignWant = cfgWant;
      alignOld = c.codexSticky ? { sandbox: c.codexSticky.sandbox, approvalPolicy: c.codexSticky.approvalPolicy } : null;
      alignExtra = {};
      if (alignWant.sandbox) alignExtra.sandbox = alignWant.sandbox;
      if (alignWant.approvalPolicy) alignExtra.approvalPolicy = alignWant.approvalPolicy;
      // in progress, NOT done: codexAccess and the exec-era marker stand
      // until a turn completes at these values (applyEvents), so a
      // failure/stop/error here retries next turn instead of bricking.
      // Even when nothing can be sent (config unreadable whole), the
      // conversation is labelled not-yet-aligned, not card-coming.
      c.codexStickyFrom = 'unstick'; this._save();
    };
    // 編輯重送 (2026-12-22): the thread goes back to just before the turn of the message edited, then this turn is the
    // edited one. Codex's own history is cut first (thread/revert, beforeTurnId); the board's log is cut the same way only
    // once Codex says it went back - its answer, or the thread/reverted notification, whichever comes first - so a revert
    // refused or never answered leaves the log whole. rvUpTo: the last entry of the part gone back from (the one before
    // this turn's own message), taken when the revert goes out - what a later check cuts to if it did go back.
    let rvUpTo = '';
    const goOn = () => {
      if (rv && (c.log || []).findIndex((x) => x && x.id === rv.atId) < 0) {
        // the earlier edit had gone back after all (settleUnsure cut it): the message edited now went with it
        const at = userAt(); rvState = 'done'; freeEdit();
        if (at >= 0) { c.log.splice(at, 1); this._save(); }
        rpcFail('你這次改的那一則已經不在對話裡（上一次編輯其實已經退回，它跟著一起拿掉了），改過的訊息沒有送出。你改的字：' + String(text).slice(0, 2000));
        return;
      }
      if (rv && c.threadId && pendingThreadId === c.threadId) {
        const at = userAt(); rvUpTo = at > 0 ? String((c.log[at - 1] || {}).id || '') : '';
        rpcStage = 'revert'; rpcArm(REVERT_WAIT_MS, 'Codex ' + Math.round(REVERT_WAIT_MS / 1000) + ' 秒沒有回覆退回的要求，這一輪先結束'); rvState = 'sent';
        rpcSend({ method: 'thread/revert', id: (rpcExpect = ++rpcId), params: { threadId: c.threadId, beforeTurnId: String(rv.turnId) } });
        return;
      }
      if (rv) {
        // the thread came back as another one (its resume failed): there is nothing to go back in, and the edit
        // is not sent as if it were an ordinary message
        const at = userAt(); rvState = 'done'; freeEdit();
        if (at >= 0) { c.log.splice(at, 1); this._save(); }
        rpcFail('Codex 接不回原本的對話，沒辦法退回到你改的那一則，改過的訊息沒有送出，對話維持原本的內容。你改的字：' + String(text).slice(0, 2000));
        return;
      }
      sendTurn();
    };
    // Codex went back (its answer to thread/revert, or thread/reverted - once, whichever is first): the board's log goes
    // back the same way, from the edited message up to this turn's own, and the edited words go
    const revertDone = () => {
      if (!rv || rvState !== 'sent' || sawResult || c.proc !== p) return;
      rvState = 'done'; freeEdit(); c.deliverFor = undefined;   // (what told it may be in the part gone back from: told again)
      const at = userAt(), from = (c.log || []).findIndex((x) => x && x.id === rv.atId);
      if (at >= 0 && from >= 0 && from < at) { this._ungive(c, c.log.splice(from, at - from)); this._save(); }
      else this._ungive(c, null);
      if (at >= 0 && from < 0) this._noticeOnce(c, '舊的那幾則已經不在看板紀錄裡，畫面上沒有拿掉；Codex 那邊已經退回到你改的那一則之前。');
      this._emit(c, { type: 'reverted' });   // the page reads the log again now, without the part gone back from
      sendTurn();
    };
    // The check of an earlier unanswered revert (c.revertUnsure): thread/turns/list, newest first, paged.
    let unsureAsked = false, unsurePages = 0;
    const unsureSeen = new Set(), UNSURE_MAX_PAGES = 40;
    const askUnsure = (cursor) => {
      unsurePages++;
      rpcStage = 'unsure'; rpcArm(REVERT_WAIT_MS, 'Codex ' + Math.round(REVERT_WAIT_MS / 1000) + ' 秒沒有回答上一次編輯有沒有退回，這一輪先結束，下一則訊息會再問一次');
      rpcSend({ method: 'thread/turns/list', id: (rpcExpect = ++rpcId),
        params: Object.assign({ threadId: c.threadId, limit: 100, sortDirection: 'desc', itemsView: 'notLoaded' }, cursor ? { cursor } : {}) });
    };
    // the turn of the user message just before the edited one, as the board knows it: still in the thread when it went back
    const unsurePrev = () => {
      const log = c.log || [], from = log.findIndex((x) => x && x.id === unsure.atId);
      for (let i = (from >= 0 ? from : 0) - 1; i >= 0; i--) if (log[i] && log[i].role === 'user' && log[i].turnId) return String(log[i].turnId);
      return '';
    };
    const settleUnsure = (how, why) => {
      if (c.revertUnsure === unsure) c.revertUnsure = undefined;
      let said;
      if (how === 'gone') {
        const log = c.log || [], from = log.findIndex((x) => x && x.id === unsure.atId), to = unsure.upToId ? log.findIndex((x) => x && x.id === unsure.upToId) : -1;
        const cut = from >= 0 && to >= from;
        this._ungive(c, cut ? c.log.splice(from, to - from + 1) : null);
        said = 'Codex 已經退回到你上次改的那一則之前（上次的退回其實有成功）'
          + (cut ? '，看板紀錄也拿掉了那一則和之後的內容' : '，但那幾則已經不在看板紀錄裡，畫面上沒有拿掉')
          + '。上次改過的字沒有送出，要送請再送一次（上次的錯誤訊息裡有你改的字）。';
        if (cut) this._emit(c, { type: 'reverted' });
      } else if (how === 'kept') {
        said = 'Codex 確認上次的編輯沒有退回：你改的那一則和之後的內容都還在 Codex 那邊，看板紀錄也維持原樣。上次改過的字沒有送出，要改請再編輯一次。';
      } else if (how === 'lost') {
        said = 'Codex 接不回原本的對話，沒辦法確認上次的編輯有沒有退回；看板紀錄維持原樣，這一輪在新的 Codex 對話裡跑。';
      } else {
        said = '看板沒辦法向 Codex 確認上次的編輯有沒有退回（' + String(why || '未知原因') + '），看板紀錄維持原樣，上次改過的字沒有送出。'
          + '如果 Codex 的回答跟畫面對不上，可以在終端機用 codex resume 打開這個對話看實際內容，或開一個新對話重來。';
      }
      this._turnLog(c, { role: 'notice', text: said }); this._emit(c, { type: 'notice', text: said });
      this._save();
    };
    const sendTurn = () => {
      rpcStage = 'turn'; rpcArm();
      rpcSend({ method: 'turn/start', id: (rpcExpect = ++rpcId),
        params: Codex.turnParams({ threadId: pendingThreadId || c.threadId, text: promptFor(''), images: imgFiles, effort: c.effort }) });
    };
    const sendThread = () => {
      rpcStage = 'thread'; rpcArm();
      const tp = Codex.threadParams({ threadId: pendingThreadId || c.threadId, cwd: c.cwd, model: codexModel || null, access });   // model:null - schema-nullable; clearing a chosen model asks for the default (whether Codex honors null as clear is unverified on a real CLI, DESIGN.md)
      if (droppedExcludeTurns) delete tp.excludeTurns;   // an older CLI rejected the field (below): resume the old way, its deprecation notice is dropped in normalize
      sentExcludeTurns = !!tp.excludeTurns;
      if (!access && tp.threadId && alignExtra) Object.assign(tp, alignExtra);   // the unstick override, on this process's first resume only
      if (roleNow) tp.developerInstructions = roleNow;   // the role, given every time as Claude's --agent is (roleText)
      rpcSend({ method: tp.threadId ? 'thread/resume' : 'thread/start', id: (rpcExpect = ++rpcId), params: tp });
    };
    const onRpc = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.method && msg.id !== undefined && msg.id !== null) {   // a server request: it waits for an answer
        const params = msg.params || {};
        // a subagent thread's request still gets its card (it blocks that
        // work), marked as the subagent's, not the main conversation's
        const subagent = !!(params.threadId && mainThreadId && params.threadId !== mainThreadId);
        if (Codex.APPROVAL_METHODS.includes(msg.method)) {
          if (access === 'full' || access === 'read-only') {
            rpcSend({ id: msg.id, result: Codex.approvalDecision(msg.method, params, access === 'full' ? 'once' : 'deny') });
            return;
          }
          // The card's board id is unique per card, never the rpc id: real
          // Codex restarts rpc ids from 0 in every process, so 'codex:0'
          // approved this turn's ls and, answered late from LINE, next
          // turn's rm -rf (review 2026-12-21). A stale id now matches
          // nothing. Same rpc id twice in one process: first card stands.
          if ([...c.pending.values()].some((r) => r.provider === 'codex' && r.proc === p && r.rpcId === msg.id)) return;
          const requestId = 'codex:' + crypto.randomUUID();
          const req = { request_id: requestId, provider: 'codex', proc: p, rpcId: msg.id, method: msg.method, params,
            card: Codex.approvalCard(msg.method, params, pending.get(String(params.itemId || '')), { subagent }) };
          c.pending.set(requestId, req);
          c.changedAt = Date.now();
          this._emit(c, this._permissionEvent(req));
          this._emit(c, { type: 'state', status: this.status(c) });
          return;
        }
        if (msg.method === 'item/tool/requestUserInput') {
          // Codex asking the user a question: the same form Claude's
          // AskUserQuestion gets, answers returned in Codex's shape, keyed
          // by question id. isSecret/isOther ride along so the form can
          // mask a secret and offer a free-text other (red-blue 2026-12-21).
          const questions = (Array.isArray(params.questions) ? params.questions : []).map((q) => ({
            id: String(q.id || ''), question: String(q.question || ''), header: String(q.header || ''),
            isSecret: !!q.isSecret, isOther: !!q.isOther,
            options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o.label || ''), description: String(o.description || '') })),
          })).filter((q) => q.question);
          if (questions.length && access !== 'full' && access !== 'read-only') {
            if ([...c.pending.values()].some((r) => r.provider === 'codex' && r.proc === p && r.rpcId === msg.id)) return;
            const requestId = 'codex:' + crypto.randomUUID();   // as the approval card: never the reusable rpc id
            const req = { request_id: requestId, provider: 'codex', proc: p, rpcId: msg.id, method: msg.method, params, questions };
            c.pending.set(requestId, req);
            c.changedAt = Date.now();
            this._emit(c, this._permissionEvent(req));
            this._emit(c, { type: 'state', status: this.status(c) });
            return;
          }
          rpcSend({ id: msg.id, result: { answers: {} } });
          return;
        }
        // Anything else the server asks (dynamic tools, elicitation, auth
        // refresh): not supported yet, answered with an error so the turn
        // fails visibly instead of hanging on a card nobody sees - and said
        // in the conversation, not only to the server (red-blue 2026-12-21).
        const unsupported = 'Codex 提出看板還不支援的請求（' + String(msg.method).slice(0, 80) + '），已回覆不支援，這一步可能失敗。';
        this._noticeOnce(c, unsupported);   // asked again, the same sentence is not written again
        rpcSend({ id: msg.id, error: { code: -32601, message: 'session-board does not support ' + String(msg.method).slice(0, 80) } });
        return;
      }
      if (msg.method) {   // a notification
        const params = msg.params || {};
        if (msg.method === 'serverRequest/resolved') {
          // Codex resolved a request itself (timeout, another client): the
          // card comes down instead of waiting for an answer nobody needs
          const entry = [...c.pending.entries()].find(([, r]) => r.provider === 'codex' && r.proc === p && r.rpcId === params.requestId);
          // The board's own answer reached Codex: answer() is waiting for
          // exactly this to call the approval delivered (2026-12-21).
          // It can arrive before the write's own callback, so it is noted
          // while the answer is being sent, not only once answer() waits.
          if (entry && entry[1]._answering) { entry[1]._resolvedSeen = true; if (entry[1]._onResolved) entry[1]._onResolved(); return; }
          // An answer written earlier whose confirmation came late: the
          // card comes down with the decision that was sent, not as denied.
          if (entry && entry[1]._sentAllow !== undefined && c.pending.delete(entry[0])) { this._emit(c, { type: 'permission-done', requestId: entry[0], allow: entry[1]._sentAllow }); this._emit(c, { type: 'state', status: this.status(c) }); return; }
          if (entry && c.pending.delete(entry[0])) { entry[1]._dead = true; this._emit(c, { type: 'permission-done', requestId: entry[0], allow: false }); this._emit(c, { type: 'state', status: this.status(c) }); }
          return;
        }
        // Codex says the thread went back (ThreadRevertedNotification { threadId }, codex-cli 0.153.4 generate-ts): the
        // edit's revert took even if its answer never comes - handled once, with whichever of the two lands first
        if (msg.method === 'thread/reverted') {
          if (rvState === 'sent' && (!params.threadId || params.threadId === c.threadId)) revertDone();
          return;
        }
        // Another thread's (a subagent's) turn/item/usage/error is not this
        // conversation's turn: it must not end it, bill it, or log into it.
        if (params.threadId && mainThreadId && params.threadId !== mainThreadId) return;
        const evs = ad.normalize(msg.method, msg.params, pending);
        applyEvents(evs);
        if (evs.some((ev) => ev.type === 'result')) rpcEnd();   // turn over: close stdin, the server exits on EOF
        return;
      }
      if (msg.id !== undefined && msg.id !== null) {   // a response to one of ours
        if (hooksExpect && msg.id === hooksExpect) {
          // The hook-trust check (2026-12-22): asked alongside the thread,
          // never in its way - an old CLI that does not know hooks/list,
          // an error, or no answer at all just means no card this turn,
          // never a stuck conversation. Untrusted hooks get the card
          // with the command to copy; the turn carries on either way.
          hooksExpect = 0;
          if (c.proc !== p && !sawResult) return;   // stopped meanwhile: no card after the fact
          const n = msg.error ? 0 : Codex.untrustedHookCount(msg.result);
          if (n > 0) { const note = Codex.hookTrustNotice(n); this._noticeOnce(c, note.text, true, 'warning', { cmd: note.cmd }, 'codex-hook-trust'); }
          return;
        }
        if (msg.id !== rpcExpect) return;   // not the stage we are in: a late or duplicate answer moves nothing
        if (msg.error) {
          const why = String((msg.error && msg.error.message) || '未知錯誤');
          // A thread id whose rollout never landed (stopped mid-handshake
          // under an older board): forget it and start fresh once, instead
          // of bricking the conversation on the same error every message.
          // An older CLI that does not know excludeTurns (2026-12-22)
          // rejects the resume whole: resend once without it. The failed
          // resume never took, so the unstick override on the resend is
          // still this process's first successful resume.
          // Not every old CLI names the field: serde-style rejections can
          // be a bare -32602 / "unknown field" / "invalid params"
          // (red-blue 2026-12-22). One resend without it is harmless even
          // when the real cause was something else - that error then
          // repeats and is shown. Only when we actually sent the field.
          if (rpcStage === 'thread' && !droppedExcludeTurns && sentExcludeTurns
            && (/excludeTurns/i.test(why) || (msg.error && msg.error.code === -32602)
              || /unknown field|invalid params|unexpected field|unrecognized (?:field|parameter)/i.test(why))) {
            droppedExcludeTurns = true;
            sendThread();
            return;
          }
          if (rpcStage === 'thread' && !retriedStart && /no rollout found/i.test(why)) {
            // the thread is gone, so its sticky settings are gone with it:
            // the fresh start sends no override and owes no unstick
            retriedStart = true; pendingThreadId = ''; c.threadId = '';
            alignWant = null; alignExtra = null; cfgWant = null;
            c.ctxInfo = undefined; c.compactCount = 0; c.compactPartial = undefined;   // a fresh thread: the old one's context is not its
            c.codexAccess = ''; c.codexSticky = undefined; c.codexStickyFrom = ''; c.codexActual = undefined; c.codexWant = undefined; c.codexAlignRetry = ''; this._save();
            sendThread();
            return;
          }
          if (rpcStage === 'unsure') {
            // asking whether an earlier revert took failed (an older CLI without thread/turns/list, an error): said as
            // it is, the log left whole, and this turn goes on - the question is not asked again every turn
            settleUnsure('unknown', why.slice(0, 200)); goOn();
            return;
          }
          if (rpcStage === 'revert') {
            // the edited words were never sent: taken out of the log, which is still what it was before the edit; the
            // words are in the error, to send again by hand
            const at = userAt(); rvState = 'done'; freeEdit();
            if (at >= 0) { c.log.splice(at, 1); this._save(); }
            rpcFail('Codex 沒能退回到你改的那一則，改過的訊息沒有送出，對話維持原本的內容（' + why.slice(0, 200) + '）。你改的字：' + String(text).slice(0, 2000));
            return;
          }
          rpcFail(ad.word + ' 這一輪失敗了：' + why.slice(0, 500));
          return;
        }
        const r = msg.result || {};
        if (rpcStage === 'initialize') {
          if (typeof r.codexHome === 'string' && r.codexHome) codexHome = r.codexHome;
          rpcSend({ method: 'initialized' });
          planAlign();   // before the first resume: the only resume an override takes effect on
          // Are any hooks still untrusted (2026-12-22)? Asked in parallel
          // with the thread, in every conversation of the user's - one
          // they run 全部不問 too: an untrusted hook does not run there
          // either (review 2026-12-22). The board's own conversations
          // (verify trusts its seeds itself, integration is read-only) owe
          // no card, and nothing waits on the answer.
          if (!c.boardInternal && !c.verifyMode) rpcSend({ method: 'hooks/list', id: (hooksExpect = ++rpcId), params: { cwds: [c.cwd] } });
          sendThread();
        } else if (rpcStage === 'thread') {
          const tid = r.thread && r.thread.id;
          // a fresh thread/start is never unstuck: Codex's own config/trust decides it, the board sends no override (project-trust bypass, red-blue 2026-12-21; planAlign only plans for a resume)
          if (typeof tid === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tid)) { pendingThreadId = tid; mainThreadId = tid; }
          if (typeof r.model === 'string' && r.model) c.modelSeen = r.model.slice(0, 80);
          const effSandbox = { readOnly: 'read-only', workspaceWrite: 'workspace-write', dangerFullAccess: 'danger-full-access' }[r.sandbox && r.sandbox.type] || '';
          const effApproval = typeof r.approvalPolicy === 'string' ? r.approvalPolicy : '';
          // Thread settings stick (measured 2026-12-21): a sandbox/approval
          // override from a board-owned turn, or an exec-era sandbox/never,
          // survives later resumes that send no override. planAlign already
          // sent the user's config values on this process's first resume;
          // here the reported effective values are checked against them.
          // Not honored: the turn does not run at the stuck values while
          // the page promises a card - it fails visibly and the marker
          // stands for the next turn (review 2026-12-21). A config the
          // board cannot read whole (profile/granular/on-failure/untrusted)
          // is not guessed: the sticky value stands, the conversation and
          // the mode line say so, and the marker stands too.
          const noticeOnce = (text) => this._noticeOnce(c, text);
          // What Codex actually reported, against the user's config at
          // that moment: recorded on every ordinary turn (fresh, aligned
          // or downgraded alike) so the mode line shows the actual
          // values whenever they differ from the config, not only in a
          // one-time notice (review 2026-12-21)
          if (!access && cfgWant && effSandbox && effApproval) {
            c.codexActual = { sandbox: effSandbox, approvalPolicy: effApproval };
            c.codexWant = { sandbox: cfgWant.sandbox, approvalPolicy: cfgWant.approvalPolicy, assumed: cfgWant.assumed };
          }
          if (!access && alignWant) {
            const effOf = { sandbox: effSandbox, approvalPolicy: effApproval };
            // A downgrade Codex itself chose is not a stuck thread (review
            // 2026-12-21): managed policy clamping danger-full-access to
            // workspace-write, or workspace-write to read-only, or never to
            // on-request, is narrower than the user's config - the turn
            // runs, cards still come, and the reported values are what gets
            // recorded, so the next turn does not retry the same unstick
            // for ever. Only a WIDER value than the config (or one the
            // board does not recognize) fails the turn. One exception to
            // wider: sandbox absent from the config is the board's assumed
            // read-only default, and Codex reporting workspace-write with
            // approval still asking is its own trusted-folder default -
            // accepted and said, not bricked; an explicit read-only in
            // the config is the user's word and workspace-write over it
            // still fails.
            const RANK = { sandbox: { 'read-only': 0, 'workspace-write': 1, 'danger-full-access': 2 },
              approvalPolicy: { untrusted: 0, 'on-request': 1, never: 2 } };
            const assumed = alignWant.assumed || [];
            const wider = ['sandbox', 'approvalPolicy'].filter((f) => alignWant[f] && effOf[f] && effOf[f] !== alignWant[f]
              && !(f === 'sandbox' && assumed.includes('sandbox') && effOf[f] === 'workspace-write')
              && !(RANK[f][effOf[f]] !== undefined && RANK[f][effOf[f]] < RANK[f][alignWant[f]]));
            const downgraded = ['sandbox', 'approvalPolicy'].some((f) => alignWant[f] && effOf[f] && effOf[f] !== alignWant[f]);
            // A stricter reported value that is exactly the old sticky
            // value is not evidence Codex chose a downgrade: it is what
            // an override being ignored looks like (review 2026-12-21).
            // That is retried once on the next process's first resume
            // instead of being recorded as a downgrade and never tried
            // again; the same values after the retry are then accepted
            // as Codex's actual (a managed clamp to the same value
            // cannot be told apart, and bricking the conversation
            // helps nobody), with the mode line showing the actual.
            const ignored = alignOld ? ['sandbox', 'approvalPolicy'].filter((f) => alignExtra && alignExtra[f]
              && effOf[f] && effOf[f] === alignOld[f] && effOf[f] !== alignWant[f]) : [];
            const retryKey = ignored.length ? JSON.stringify([alignOld, alignWant.sandbox, alignWant.approvalPolicy, effOf]) : '';
            if (ignored.length && !wider.length && c.codexAlignRetry !== retryKey) {
              c.codexAlignRetry = retryKey; alignFailed = true; this._save();
              rpcFail('Codex 沒有接受看板送回去的授權設定：這個對話還是 ' + (effSandbox || '未知') + '／' + (effApproval || '未知')
                + '，跟解除前一樣，你的設定是 ' + (alignWant.sandbox || '未知') + '／' + (alignWant.approvalPolicy || '未知')
                + '。這一輪先不跑，下一則訊息會再送一次；下一則還是同樣的值，看板就照 Codex 回報的實際值跑，並在標題下明寫實際值。');
              return;
            }
            if (wider.length) {
              alignFailed = true;
              rpcFail('Codex 授權沒有回到你自己的設定：這個對話還是 ' + (effSandbox || '未知') + '／' + (effApproval || '未知')
                + '，你的設定是 ' + (alignWant.sandbox || '未知') + '／' + (alignWant.approvalPolicy || '未知')
                + '。這一輪先不跑，免得畫面說會跳授權卡、實際卻不問。下一則訊息會再試一次；一直這樣請在終端機用 Codex 檢查這個對話的授權。');
              return;
            }
            if (alignWant.unknown.length) {
              noticeOnce('Codex 設定裡有看板讀不懂的授權設定（例如 profile 或 granular approval），這個對話維持目前的授權（'
                + (effSandbox || '未知') + '／' + (effApproval || '未知') + '），看板不猜、不放寬。要改請在終端機用 Codex 自己的設定改，改好下一則訊息就會回到你的設定。');
            } else if (effSandbox && effApproval) {
              alignVerified = true;   // confirmed only when this turn completes (applyEvents)
              alignEff = { sandbox: effSandbox, approvalPolicy: effApproval };
              if (!downgraded) c.codexAlignRetry = '';
              if (downgraded) noticeOnce(ignored.length
                ? 'Codex 仍回報解除前的授權（' + effSandbox + '／' + effApproval + '），看板送回去的設定（'
                + (alignWant.sandbox || '未知') + '／' + (alignWant.approvalPolicy || '未知')
                + '）沒有生效，而且已經重試過一次。這一輪照 Codex 回報的實際值跑，標題下會明寫實際值；想改回你的設定，請在終端機用 Codex 檢查這個對話的授權。'
                : assumed.includes('sandbox') && effSandbox === 'workspace-write' && alignWant.sandbox === 'read-only'
                ? 'Codex 回報這個對話的授權是 workspace-write／' + effApproval + '。你沒有在 Codex 設定裡寫 sandbox，這是它自己對這個資料夾的預設（只能寫這個資料夾、需要時跳授權卡），這一輪照它自己的設定跑，不會每一則訊息都重試解除。想改成唯讀，請在 Codex 設定裡明寫 sandbox_mode。'
                : 'Codex 把這個對話的授權降為 ' + effSandbox + '／' + effApproval
                + '（你的設定是 ' + (alignWant.sandbox || '未知') + '／' + (alignWant.approvalPolicy || '未知')
                + '）。降級只會更嚴、需要時還是會跳授權卡，所以這一輪照跑，不會每一則訊息都重試解除。想改回你的設定，請在終端機用 Codex 檢查它的授權設定。');
            } else {
              noticeOnce('Codex 沒有回報這個對話目前的授權，看板無法確認它已經回到你的設定；下一則訊息會再送一次你自己的設定值。');
            }
          } else if (!access && cfgWant && effSandbox && effApproval) {
            if (cfgWant.sandbox === effSandbox && cfgWant.approvalPolicy === effApproval) {
              // already at the user's config: record it, so a later config
              // edit is followed (fingerprint change re-aligns, planAlign)
              c.codexAccess = ''; c.codexSticky = { sandbox: effSandbox, approvalPolicy: effApproval };
              c.codexStickyFrom = 'aligned'; c.codexCfgFp = cfgWant.fingerprint; c.codexAppServer = true;
              c.codexAlignRetry = '';
            } else if (!cfgWant.unknown.length
                && ['sandbox', 'approvalPolicy'].some((f) => cfgWant[f] && !(cfgWant.assumed || []).includes(f) && ({ sandbox: effSandbox, approvalPolicy: effApproval })[f] !== cfgWant[f])) {
              // Codex reported something other than the config on an
              // ordinary turn (managed policy clamping workspace-write
              // to read-only, its trusted-folder default over an assumed
              // read-only): the actual values above are what the mode
              // line shows from here, and it is said in the conversation
              // too - with the warning cooldown, as this can repeat
              // every turn (review 2026-12-21). Nothing board-imposed
              // is stuck, so no unstick is owed or retried.
              this._noticeOnce(c, 'Codex 回報這個對話目前的授權是 ' + effSandbox + '／' + effApproval
                + '，跟你的 Codex 設定（' + (cfgWant.sandbox || '未知') + '／' + (cfgWant.approvalPolicy || '未知')
                + '）不一樣。這一輪照 Codex 回報的實際值跑，標題下也會明寫實際值，不會寫成照你的設定。', true, 'warning');
            }
            this._save();
          }
          if (access) {
            // Recorded at resume/start success, not at turn end: a full
            // turn that dies mid-way must not leave danger/never sticky
            // with nothing recorded to unstick it by (red-blue 2026-12-21).
            c.codexAccess = access;
            c.codexActual = undefined; c.codexWant = undefined;   // a board-imposed turn's values are not Codex's own actual
            c.codexSticky = access === 'full' ? { sandbox: 'danger-full-access', approvalPolicy: 'never' } : { sandbox: 'read-only', approvalPolicy: 'never' };
            c.codexStickyFrom = 'access'; c.codexAppServer = true;
            this._save();
          }
          // An earlier edit's unanswered revert: asked about first, on the thread it was sent in (askUnsure); the thread
          // back as another one cannot be asked
          if (unsure && !unsureAsked) {
            unsureAsked = true;
            if (c.threadId && pendingThreadId === c.threadId) { askUnsure(null); return; }
            settleUnsure('lost');
          }
          goOn();
        } else if (rpcStage === 'unsure') {
          // Is the earlier edit's turn still in the thread? Present: not gone back. Absent, with the turn before it still
          // there (or none known before it): gone back. Both absent, or a reply not understood: cannot tell - never a guess
          // that cuts the log.
          const data = Array.isArray(r.data) ? r.data : null;
          if (!data) { settleUnsure('unknown', 'Codex 的回覆看不懂'); goOn(); return; }
          for (const t of data) if (t && typeof t.id === 'string') unsureSeen.add(t.id);
          if (unsureSeen.has(String(unsure.turnId))) { settleUnsure('kept'); goOn(); return; }
          if (typeof r.nextCursor === 'string' && r.nextCursor) {
            if (unsurePages < UNSURE_MAX_PAGES) { askUnsure(r.nextCursor); return; }
            settleUnsure('unknown', '這個對話的回合太多，沒有查完'); goOn(); return;
          }
          const before = unsurePrev();
          if (before && !unsureSeen.has(before)) { settleUnsure('unknown', 'Codex 列出的回合裡連更早的那一則也找不到'); goOn(); return; }
          settleUnsure('gone'); goOn();
        } else if (rpcStage === 'revert') {
          revertDone();
        } else if (rpcStage === 'turn') {
          rpcStage = 'running'; rpcDisarm(); took({ ok: true });
          if (r.turn && typeof r.turn.id === 'string' && r.turn.id.length <= 120) { const at = userAt(); if (at >= 0) { c.log[at].turnId = r.turn.id; this._save(); } }
          // Only now is the thread real (its rollout exists): saving the id
          // at thread/start bricked conversations stopped mid-handshake.
          if (pendingThreadId && c.threadId !== pendingThreadId) c.threadId = pendingThreadId;
          if (!access && !c.codexAppServer && !alignWant) { /* ordinary fresh thread: app-server era from here; an owed unstick keeps its marker until a turn completes at the config values */ c.codexAppServer = true; }
          this._save();
        }
      }
    };

    // Copilot SDK / ACP - Gemini, Antigravity (2026-12-21): the same card machinery as
    // Codex - a provider's own approval request becomes the board card,
    // the decision returns in-turn. Board-owned turns answer by policy.
    let rpcSessionId = '';
    const makeCard = (rpcId, method, params, card, questions, sessionId) => {
      if (sawResult) return;   // a request after the turn ended gets no card on a dead turn
      if ([...c.pending.values()].some((r) => r.provider === c.provider && r.proc === p && r.rpcId === rpcId && r.method === method)) return;
      const requestId = c.provider + ':' + crypto.randomUUID();
      const req = { request_id: requestId, provider: c.provider, proc: p, rpcId, method, params, card, questions, sessionId: sessionId || rpcSessionId };
      c.pending.set(requestId, req); c.changedAt = Date.now();
      this._emit(c, this._permissionEvent(req));
      this._emit(c, { type: 'state', status: this.status(c) });
    };
    const rpcRequest = (method, params) => rpcSend({ jsonrpc: '2.0', method, id: (rpcExpect = ++rpcId), params });
    let copilotUnstick = false, acpUnstick = false, acpCaps = null, wantSessionId = '';
    let acpMcp, acpModel = '';   // ACP: the MCP servers handed to this turn's session (read once a turn), the model it is being switched to
    // acpNew: the session asked for is a new one (session/new), not one come back to; sysAsked: the role its system prompt
    // is opened with ('' none); forkServers: the MCP servers the original was loaded with, handed to its branch too
    let acpNew = false, sysAsked = '', forkServers = null;
    // The board's messaging tool for Copilot/Gemini/Antigravity
    // (lib/collabrelay.js): fetched once per turn, rides session params.
    let collabEntryCache;
    const collabEntry = () => {
      if (collabEntryCache !== undefined) return collabEntryCache;
      collabEntryCache = null;
      if (!c.boardInternal) {
        try { collabEntryCache = this.collabMcpFor(c.sessionId) || null; }
        catch (e) { this._emit(c, { type: 'error', text: '跟別的對話互傳的工具這次沒帶上（' + String((e && e.message) || e).slice(0, 120) + '）：這個對話暫時傳不了訊息給別的對話，下一則訊息會再試。' }); }
      }
      return collabEntryCache;
    };   // unstick owed until its mode/session answer lands; wantSessionId: the resume asked for, to say when context did not come back
    // Where this turn's shell stands (review 2026-12-23, recorded from the real CLI): Copilot keeps one shell
    // for the turn's process, and a step that moves it (Set-Location sub, approved on a card) leaves the next
    // request still naming the folder as its workingDirectory. So once any shell step ran that the board did
    // not approve itself - a card, Copilot's own saved approval, a hook, or one it approved whose command is not
    // known to stay put (Copilot.keepsShellPlace) - the board no longer knows where a
    // relative path points: shellMoved, and relative paths go to the card for the rest of the turn. The
    // process (and its shell) ends with the turn, so the next turn starts clean.
    const shellRuns = new Set(), boardShell = new Set();
    let shellMovedFlag = false;   // a hook-resolved shell step: it ran, the board never judged it
    const shellMoved = (curId) => shellMovedFlag || [...shellRuns].some((id) => id !== curId && !boardShell.has(id));
    // counted from the request (parallel calls: one waiting on its card can
    // still run before a later relative read - round 4), and taken back out
    // when the user refuses it (it never ran - red-blue 2026-12-24). No
    // latch: a refused step must not move the shell for the rest of the turn.
    const onCopilot = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.method === 'session.event') {
        const ev = msg.params && msg.params.event;
        if (!ev || typeof ev.type !== 'string') return;
        if (ev.type === 'tool.execution_start' && Copilot.isShellTool(ev.data && ev.data.toolName)) {
          shellRuns.add(String((ev.data && ev.data.toolCallId) || 'unknown:' + shellRuns.size));
        }
        if (ev.type === 'permission.requested') {
          const d = ev.data || {};
          if (d.resolvedByHook) {
            if (d.permissionRequest && d.permissionRequest.kind === 'shell') shellMovedFlag = true;   // a shell step the board did not judge
            // The user's own Copilot hook already decided it: nothing is owed
            // and nothing can be taken back. Read-only is the board's promise
            // that a non-read never runs (no SDK mode enforces it, above), so a
            // hook-resolved non-read ends the turn at once and says why,
            // rather than letting the turn go on past the guarantee.
            if (access === 'read-only' && Copilot.accessDecision(access, d.permissionRequest).kind !== 'approve-once') {
              const kind = String((d.permissionRequest && d.permissionRequest.kind) || '未知').slice(0, 40);
              rpcFail('Copilot 自己的 hook 已經處理了一個不是讀取的動作（' + kind + '），看板沒辦法攔下，唯讀的這一輪先結束');
              try { this.killTree(p); } catch (e) {}
            }
            return;
          }
          if (!d.requestId) { rpcFail('Copilot 要核准一個動作，卻沒有給請求編號，看板沒辦法把決定送回去，這一輪先結束，免得它一直等下去。'); return; }   // no id: no card could ever answer it, silence would hang the turn (red-blue 2026-12-22)
          const evSessionId = String((msg.params && msg.params.sessionId) || d.sessionId || rpcSessionId || '');
          // The board's own messaging tool never raises a card: approved
          // once, never for the session (lib/collabrelay.js isBoardToolName).
          // An ordinary conversation's reads, read-only commands and writes
          // inside its folder are approved by the board (option C,
          // 2026-12-22, lib/copilot.js autoApproves): once, and said on the
          // step's line (toolok live, boardOk in the log).
          if (d.permissionRequest && d.permissionRequest.kind === 'shell') shellRuns.add(String(d.permissionRequest.toolCallId || 'req:' + d.requestId));
          const policy = (!access && collabEntry() && CollabRelay.copilotBoardTool(d.permissionRequest))
            ? { kind: 'approve-once' } : Copilot.accessDecision(access, d.permissionRequest, { cwd: c.cwd, shellMoved: shellMoved(String((d.permissionRequest && d.permissionRequest.toolCallId) || '')) });
          if (policy) {
            const decisionId = 'board:' + crypto.randomUUID();
            (c._decisionIds = c._decisionIds || new Map()).set(decisionId, { policy: true, proc: p });
            rpcSend({ jsonrpc: '2.0', method: 'session.permissions.handlePendingPermissionRequest', id: decisionId, params: { sessionId: evSessionId, requestId: d.requestId, result: { kind: policy.kind } } });
            if (policy.board) {
              const useId = Copilot.noteBoardOk(pending, d.permissionRequest); if (useId) this._emit(c, { type: 'toolok', useId });
              if (useId && Copilot.keepsShellPlace(d.permissionRequest)) boardShell.add(useId);   // approved and known not to move the shell
            }
            return;
          }
          makeCard(d.requestId, 'permission.requested', d, Copilot.approvalCard(d.permissionRequest), undefined, evSessionId);
          return;
        }
        if (ev.type === 'permission.completed') {
          const entry = [...c.pending.entries()].find(([, r]) => r.provider === 'copilot' && r.proc === p && r.rpcId === (ev.data || {}).requestId);
          if (entry && c.pending.delete(entry[0])) { entry[1]._dead = true; this._emit(c, { type: 'permission-done', requestId: entry[0], allow: false }); this._emit(c, { type: 'state', status: this.status(c) }); }
          return;
        }
        if (ev.type === 'session.idle') {
          const evs = Copilot.normalize(ev, pending);
          applyEvents(evs.length ? evs : [{ type: 'result', isError: !!(ev.data && ev.data.aborted), text: ev.data && ev.data.aborted ? '這一輪被中止了' : '', sessionId: rpcSessionId }]);
          rpcEnd(); return;
        }
        const evs = Copilot.normalize(ev, pending);
        for (const e of evs) if (e.declined && e.useId) shellRuns.delete(e.useId);   // refused: it never ran, the shell did not move
        applyEvents(evs);
        if (evs.some((e) => e.type === 'result')) rpcEnd();
        return;
      }
      if (msg.method && msg.id !== undefined && msg.id !== null) {   // a server request
        const params = msg.params || {};
        if (msg.method === 'userInput.request' && params.question && !access) {
          const choices = Array.isArray(params.choices) ? params.choices : [];
          makeCard(msg.id, msg.method, params, null, [{ id: 'answer', question: String(params.question).slice(0, 2000), header: '',
            isSecret: false, isOther: params.allowFreeform !== false,
            options: choices.slice(0, 20).map((x) => ({ label: String(x && typeof x === 'object' ? x.label || '' : x).slice(0, 300), description: '' })).filter((o) => o.label) }]);
          return;
        }
        if (msg.method === 'userInput.request') { rpcSend({ jsonrpc: '2.0', id: msg.id, result: { answer: '', wasFreeform: true } }); return; }
        const unsupported = 'Copilot 提出看板還不支援的請求（' + String(msg.method).slice(0, 80) + '），已回覆不支援，這一步可能失敗。';
        this._noticeOnce(c, unsupported);
        rpcSend({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'session-board does not support ' + String(msg.method).slice(0, 80) } });
        return;
      }
      if (c._decisionIds && c._decisionIds.has(msg.id)) {   // the server's verdict on a decision: an error is said, not shown as approved, and the card comes back (red-blue 2026-12-22: removing it left the permission pending server-side and the turn hung)
        const entry = c._decisionIds.get(msg.id);
        c._decisionIds.delete(msg.id);
        if (msg.error) {
          entry.error = String((msg.error && msg.error.message) || '未知錯誤').slice(0, 300);
          if (entry.policy) { rpcFail('Copilot 沒有接受看板的授權決定（' + entry.error + '），那一步沒有放行，這一輪先結束。'); return; }
          if (entry.req && c.pending.has(entry.requestId)) return;   // answer() has not taken the card down yet: it reports the failure itself, card standing
          this._noticeOnce(c, 'Copilot 沒有接受剛才的授權決定（' + entry.error + '），那一步沒有放行，授權卡已經放回來，可以再按一次。');
          if (entry.req && c.proc === p && !sawResult && !c.pending.has(entry.requestId)) {
            entry.req._dead = false;
            c.pending.set(entry.requestId, entry.req); c.changedAt = Date.now();
            this._emit(c, this._permissionEvent(entry.req));
            this._emit(c, { type: 'state', status: this.status(c) });
          }
        }
        return;
      }
      if (msg.id === undefined || msg.id === null || msg.id !== rpcExpect) return;
      if (msg.error) {
        const why = String((msg.error && msg.error.message) || '未知錯誤');
        // a stored session the runtime no longer has: start fresh once
        if (rpcStage === 'session' && c.copilotSessionId && !retriedStart && /not found|no such|unknown session|does not exist/i.test(why)) {
          retriedStart = true; c.copilotSessionId = ''; wantSessionId = ''; c.ctxInfo = undefined; c.compactCount = 0; c.compactPartial = undefined; this._save();   // a fresh session: the old one's context/counts are not its
          this._noticeOnce(c, 'Copilot 以前的對話接不回來了，這一則從新的 Copilot 對話開始，它不會記得前面聊過的內容。');
          rpcStage = 'session'; rpcArm();
          rpcRequest('session.create', Copilot.sessionParams({ cwd: c.cwd, access: access || (copilotUnstick ? 'read-only' : ''), mcpEntry: collabEntry() }));
          return;
        }
        rpcFail('Copilot 這一輪失敗了：' + why.slice(0, 500)); return;
      }
      const r = msg.result || {};
      if (rpcStage === 'ping') {
        rpcStage = 'session'; rpcArm();
        // A board-imposed allow-all/manual may still be this session's mode
        // after 全部不問 is cancelled (red-blue 2026-12-22): an ordinary
        // turn then resumes in manual - every request surfaces as a card -
        // instead of silently running at the imposed mode. The marker
        // clears only when that resume lands (session stage below); the
        // next ordinary turn sends no mode again, Copilot's own decides.
        copilotUnstick = !access && !!c.copilotAccess;
        if (access) { c.copilotAccess = access; this._save(); }
        const sp = Copilot.sessionParams({ sessionId: c.copilotSessionId, cwd: c.cwd, access: access || (copilotUnstick ? 'read-only' : ''), mcpEntry: collabEntry() });
        wantSessionId = sp.sessionId || '';
        if (c.copilotSessionId && !wantSessionId) this._noticeOnce(c, 'Copilot 以前的對話編號看板存不下來，這一則從新的 Copilot 對話開始，它不會記得前面聊過的內容。');
        rpcRequest(sp.sessionId ? 'session.resume' : 'session.create', sp);
      } else if (rpcStage === 'session') {
        rpcSessionId = String(r.sessionId || c.copilotSessionId || '');
        if (wantSessionId && rpcSessionId && rpcSessionId !== wantSessionId) this._noticeOnce(c, 'Copilot 回來的不是以前那個對話，這一則從新的 Copilot 對話開始，它不會記得前面聊過的內容。');
        if (rpcSessionId && Copilot.sessionParams({ sessionId: rpcSessionId }).sessionId) { if (c.copilotSessionId !== rpcSessionId) { c.copilotSessionId = rpcSessionId; this._save(); } }
        else if (rpcSessionId) this._noticeOnce(c, 'Copilot 回報的對話編號看板存不下來，下一則訊息可能接不回這次的上下文。');
        if (copilotUnstick) { copilotUnstick = false; c.copilotAccess = ''; this._save(); this._noticeOnce(c, '這個對話之前被看板設成全部不問（或唯讀），這一輪先改回一般方式：讀檔、唯讀指令、這個資料夾裡的寫檔由看板自動核可，其他每個動作都跳授權卡，免得取消全部不問之後還默默放行。'); }
        if ((imgFiles || []).some((f) => !fs.existsSync(f))) { rpcFail('有圖片檔案不見了，這一輪先不送，免得 Copilot 沒看到圖卻照做。請重新附圖再送。'); return; }
        rpcStage = 'send'; rpcArm();
        rpcRequest('session.send', Copilot.sendParams({ sessionId: rpcSessionId, text: promptFor(rpcSessionId), images: imgFiles }));
      } else if (rpcStage === 'send') { rpcStage = 'running'; rpcDisarm(); took({ ok: true }); }
    };
    // One ACP agent's messages (Gemini CLI, Antigravity's agy): initialize -> session/new|load -> [session/set_mode] ->
    // session/prompt. A: the provider's half of the protocol (ad.acp); W: its name in what is said; idF / accF: the
    // fields of the conversation that hold its session id and the access the board last imposed on that session.
    const onAcp = (msg) => {
      const A = ad.acp, W = ad.word, idF = ad.idField, accF = ad.accessField;
      if (!msg || typeof msg !== 'object') return;
      // session/new|load params: with the MCP servers the adapter has for the session (Antigravity - lib/antigravity.js
      // sessionParams), read once a turn. One agy would not take (an http one, to an agy that does not say it takes
      // them) is said, not dropped without a word.
      const sessionOf = (o) => {
        if (!ad.mcp) return A.sessionParams(o);
        if (acpMcp === undefined) { try { acpMcp = ad.mcp() || {}; } catch (e) { acpMcp = {}; } }
        const http = !!(acpCaps && acpCaps.mcpCapabilities && acpCaps.mcpCapabilities.http === true);
        const dropped = A.mcpDropped ? A.mcpDropped(acpMcp, http) : [];
        if (dropped.length) this._noticeOnce(c, 'MCP「' + dropped.join('、') + '」這一輪沒有交給 ' + W + '：這個版本的 ' + W + ' 沒有說它接 HTTP 連線的 MCP。');
        // the role, in the system prompt of a session being opened - where this agy says it takes one (lib/antigravity.js
        // sessionParams puts it in session/new's params only; a session come back to is sent none)
        const systemAppend = ad.fork && roleNow && A.takesSystemAppend(acpCaps) ? roleNow : '';
        const sp = A.sessionParams(Object.assign({}, o, { mcp: acpMcp, http, systemAppend }));
        if (!sp.sessionId) sysAsked = sp._meta ? String(c.agent || '') : '';
        return sp;
      };
      const openSession = (sp) => { acpNew = !sp.sessionId; rpcRequest(acpNew ? 'session/new' : 'session/load', sp); };
      // 編輯重送 that cannot go on (the original would not come back, the branch was refused): the edited words were
      // never sent - out of the log, which is still what it was before the edit, and handed back in the error; the
      // conversation still points at its session. said: agy's own words, for reading a used-up quota off them.
      const editFail = (why, said) => {
        const at = userAt(); rvState = 'done'; freeEdit();
        if (at >= 0) { c.log.splice(at, 1); this._save(); }
        rpcFail(String(why).replace(/[。.]\s*$/, '') + '。改過的訊息沒有送出，對話維持原本的內容。你改的字：' + String(text).slice(0, 2000), said);
      };
      // ... and one that did: agy answered with the session the conversation goes on in (nid - the branch, or for the
      // first message a new session). Only now is the conversation pointed at it and the board's log cut, from the edited
      // message up to this turn's own; this turn's message takes the edited one's place, branch point and all.
      const editDone = (nid, fresh) => {
        rvState = 'done'; freeEdit();
        const was = String(c[idF] || '');
        c[idF] = nid;
        c.agyTip = fresh ? undefined : { sid: nid, step: rv.agyAt };   // the branch ends with the turn that step is in
        if (fresh) c.ctxInfo = undefined;   // a new session: the old one's context is not its
        const at = userAt(), from = (c.log || []).findIndex((x) => x && x.id === rv.atId);
        if (at >= 0 && from >= 0 && from < at) this._ungive(c, c.log.splice(from, at - from));
        else this._ungive(c, null);
        if (at >= 0 && from < 0) this._noticeOnce(c, '舊的那幾則已經不在看板紀錄裡，畫面上沒有拿掉；' + W + ' 那邊已經從你改的那一則之前接著跑。');
        // a branch holds the original up to the cut: CLAUDE.local.md's part, and a role a message carried, are in it when
        // the message that carried them is still in the log (_ungive let go of them otherwise) - not given to it again
        if (!fresh && was) {
          if (c.localAt && c.localFor === was) c.localFor = nid;
          // (whichever role it is: one chosen since then says that it takes that one's place - promptFor)
          if (c.roleAt && String(c.roleFor || '').endsWith('|' + was)) c.roleFor = c.roleFor.slice(0, -was.length) + nid;
        }
        const now = userAt(); if (now >= 0) c.log[now].agyAt = fresh ? 'new' : rv.agyAt;
        this._save();
        this._emit(c, { type: 'reverted' });   // the page reads the log again now, without the part gone back from
      };
      // the session is open (come back to, new, or a branch): its model where one is to be set, then the mode, then the prompt
      const afterOpen = (r) => {
        const seenModel = (r.models && r.models.currentModelId) || r.model || '';
        if (typeof seenModel === 'string' && seenModel) c.modelSeen = seenModel.slice(0, 80);
        // Antigravity: the model, before the mode (session/set_model {sessionId, modelId} answers {} - measured; a
        // model it does not have: -32602 "Unknown model ID"). Not asked when the session is on it already.
        try { acpModel = ad.model ? String(ad.model() || '') : ''; } catch (e) { acpModel = ''; }
        if (acpModel && acpModel !== seenModel) { rpcStage = 'model'; rpcArm(); rpcRequest('session/set_model', { sessionId: rpcSessionId, modelId: acpModel }); }
        else acpMode();
      };
      // after the session is open (and its model set, where one is): the mode, then the prompt
      const acpMode = () => {
        let mode = A.setModeParams({ sessionId: rpcSessionId, access });
        if (access) { c[accF] = access; this._save(); }
        else if (c[accF]) {   // a board-imposed yolo/plan must not stick after 全部不問 is cancelled; the marker clears only when set_mode lands (mode stage), a failed unstick retries next turn (Antigravity: after its plan - and after its ask-nothing flag too, which is the process's, though nothing measured says the session keeps none of it)
          acpUnstick = true;
          mode = { sessionId: rpcSessionId, modeId: 'default' };
        }
        if (mode) { rpcStage = 'mode'; rpcArm(); rpcRequest('session/set_mode', mode); }
        else sendAcpPrompt();
      };
      if (msg.method === 'session/request_permission' && msg.id !== undefined && msg.id !== null) {
        const params = msg.params || {};
        if (access) {   // board-owned: its mode (or agy's ask-nothing flag) already set, a request still asked is answered by policy
          const decision = A.approvalDecision(params, access === 'full' ? 'full' : 'deny');
          rpcSend({ jsonrpc: '2.0', id: msg.id, result: decision });
          // (full takes once only - a step it cancels for want of a once is said, in the provider's own words for it)
          if (access === 'full' && decision.outcome && decision.outcome.outcome === 'cancelled') this._noticeOnce(c, A.FULL_CANCELLED);
          return;
        }
        if (collabEntry() && A.boardTool(params)) {
          // the board's own messaging tool: once only, never a saved scope
          rpcSend({ jsonrpc: '2.0', id: msg.id, result: A.approvalDecision(params, 'once') });
          return;
        }
        makeCard(msg.id, msg.method, params, A.approvalCard(params));
        return;
      }
      if (msg.method === 'session/update') {
        if (rpcStage !== 'prompt') return;   // session/load replays history; not drawn again
        // a step of this turn, by agy's own id for it: what the next message's branch is cut at (編輯重送 - agyTip)
        if (ad.fork) { const st = A.stepOf(msg.params); if (st && c.agyTip && c.agyTip.sid === rpcSessionId && c.agyTip.step !== st) { c.agyTip = { sid: rpcSessionId, step: st }; this._save(); } }
        const evs = A.normalizeAcp(msg.params, pending);
        applyEvents(evs);   // usage-update included: it is the context gauge's source (2026-12-22)
        return;
      }
      if (msg.method && msg.id !== undefined && msg.id !== null) {
        const unsupported = W + ' 提出看板還不支援的請求（' + String(msg.method).slice(0, 80) + '），已回覆不支援，這一步可能失敗。';
        this._noticeOnce(c, unsupported);
        rpcSend({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'session-board does not support ' + String(msg.method).slice(0, 80) } });
        return;
      }
      if (msg.id === undefined || msg.id === null || msg.id !== rpcExpect) return;
      // An answer to a step before the prompt - opening the session, the branch, the model, the mode - that comes after this
      // turn was ended (the wait ran out, it failed) and before the process is gone: none of it is taken, whichever step it
      // is (a mode's went on to the prompt: nothing sent, stdin closed, and the branch point cleared as if it had been). The error already said the log and the session are as they
      // were - an edit's branch or new session coming now cut the log and pointed the conversation at it all the same, the
      // edited words left in the log and never sent (review 2026-12-28; Codex's revertDone does not go on after a result either).
      if (sawResult && rpcStage !== 'prompt') return;
      if (msg.error) {
        const why = String((msg.error && msg.error.message) || '未知錯誤');
        // 編輯重送: the original would not come back, the new session would not open, or the branch was refused - the edit
        // is not sent as if it were an ordinary message in some other session, and the session id is left as it is
        if (rv && rvState !== 'done' && rpcStage === 'session') {
          editFail(A.signedOutError(why) ? W + ' 還沒登入（到 設定 →「帳號」登入後再編輯一次）'
            : acpNew ? W + ' 沒有開出新的對話（' + why.slice(0, 200) + '）' : W + ' 接不回原本的對話（' + why.slice(0, 200) + '），沒辦法從你改的那一則之前分岔', why);
          return;
        }
        if (rpcStage === 'fork') { editFail(W + ' 沒能從你改的那一則之前分岔：' + A.forkFailText(why), why); return; }
        // an id from the stream-json era may not load over ACP: fresh once
        if (rpcStage === 'session' && c[idF] && !retriedStart && /not found|no such|unknown session|does not exist/i.test(why)) {
          retriedStart = true; c[idF] = ''; wantSessionId = ''; c.ctxInfo = undefined; this._save();   // a fresh session: the old one's context/cost is not its
          this._noticeOnce(c, W + ' 以前的對話接不回來了，這一則從新的 ' + W + ' 對話開始，它不會記得前面聊過的內容。');
          rpcStage = 'session'; rpcArm();
          openSession(sessionOf({ cwd: c.cwd, mcpEntry: collabEntry() }));
          return;
        }
        // the model it was to be switched to is not one this agy has (the mapping in the settings names it): said,
        // and the turn goes on with the model the session has
        if (rpcStage === 'model') {
          this._noticeOnce(c, W + ' 沒有切到「' + acpModel + '」這個型號（' + why.slice(0, 160) + '），這一輪用它目前的型號' + (c.modelSeen ? '「' + c.modelSeen + '」' : '') + '。型號對照在 設定 →「帳號」的資產轉換可以改。');
          acpModel = ''; acpMode(); return;
        }
        if (rpcStage === 'prompt') {   // the prompt itself failed: flush what arrived, end the turn
          applyEvents(A.flushPending(pending));
          applyEvents([{ type: 'result', isError: true, text: A.promptFailText(why), quotaExhausted: A.isQuotaError(why) }]);
          rpcEnd(); return;
        }
        // (an account Google will not serve in Gemini CLI, in Google's English: said as the settings say it - lib/gemini.js refusedAccount; Antigravity has no such sentence)
        if (A.refusedAccount(why)) { rpcFail(A.REFUSED_HINT, why); return; }
        rpcFail(A.signedOutError(why) ? A.SIGN_IN_HINT : W + ' 這一輪失敗了：' + why.slice(0, 500)); return;
      }
      const r = msg.result || {};
      if (rpcStage === 'initialize') {
        rpcStage = 'session'; rpcArm();
        acpCaps = r.agentCapabilities && typeof r.agentCapabilities === 'object' ? r.agentCapabilities : null;
        if (rv) {
          // 編輯重送 (Antigravity): what would stop the edited words after the cut is looked at before anything is cut -
          // its pictures gone, or an agy that takes none
          if ((imgFiles || []).some((f) => !fs.existsSync(f))) { editFail('這則訊息的圖片檔案不見了'); return; }
          const noPics = (imgFiles || []).length ? A.imageRefusal(acpCaps) : '';
          if (noPics) { editFail(noPics); return; }
          // the first message of its session: nothing before it to branch from - a new session, in the same conversation
          if (rv.agyAt === 'new') { wantSessionId = ''; openSession(sessionOf({ cwd: c.cwd, mcpEntry: collabEntry() })); return; }
          // any other: the original is come back to first (session/load), then branched in this same process
          const sp = sessionOf({ sessionId: rv.sid, cwd: c.cwd, mcpEntry: collabEntry() });
          if (!sp.sessionId || rv.sid !== c[idF]) { editFail('這個對話現在接的已經不是你編輯時的那個 ' + W + ' 對話，沒辦法從你改的那一則之前分岔'); return; }
          if (acpCaps && acpCaps.loadSession === false) { editFail('這個 ' + W + ' 版本不支援接回以前的對話，沒辦法從你改的那一則之前分岔'); return; }
          wantSessionId = sp.sessionId; forkServers = sp.mcpServers;
          openSession(sp);
          return;
        }
        const sp = sessionOf({ sessionId: c[idF], cwd: c.cwd, mcpEntry: collabEntry() });
        wantSessionId = sp.sessionId || '';
        if (c[idF] && !wantSessionId) this._noticeOnce(c, W + ' 以前的對話編號看板存不下來，這一則從新的 ' + W + ' 對話開始，它不會記得前面聊過的內容。');
        if (wantSessionId && acpCaps && acpCaps.loadSession === false) {
          wantSessionId = ''; c[idF] = ''; this._save();
          this._noticeOnce(c, '這個 ' + W + ' 版本不支援接回以前的對話，這一則從新的 ' + W + ' 對話開始，它不會記得前面聊過的內容。');
          openSession(sessionOf({ cwd: c.cwd, mcpEntry: collabEntry() }));
        } else openSession(sp);
      } else if (rpcStage === 'session') {
        rpcSessionId = String(r.sessionId || c[idF] || '');
        if (rv && rvState === 'wait') {
          if (rv.agyAt === 'new') {
            // the new session is there: the conversation goes on in it, from the start
            const nid = typeof r.sessionId === 'string' ? r.sessionId : '';
            if (!nid || nid === rv.sid || !A.sessionParams({ sessionId: nid }).sessionId) { editFail(W + ' 開了新的對話，但沒有回報看板存得下來的對話編號'); return; }
            rpcSessionId = nid; editDone(nid, true);
          } else {
            // the original came back: its branch, cut after the turn before the edited message (rv.agyAt, a step of that turn)
            if (acpNew || rpcSessionId !== rv.sid) { editFail(W + ' 回來的不是原本那個對話，沒辦法從你改的那一則之前分岔'); return; }
            const fp = A.forkParams({ sessionId: rpcSessionId, cwd: c.cwd, mcpServers: forkServers, messageId: rv.agyAt });
            if (!fp) { editFail('看板記下的分岔點（' + String(rv.agyAt).slice(0, 40) + '）送不出去'); return; }
            rpcStage = 'fork'; rvState = 'sent';
            rpcArm(REVERT_WAIT_MS, W + ' ' + Math.round(REVERT_WAIT_MS / 1000) + ' 秒沒有回覆分岔的要求，這一輪先結束');
            rpcRequest('session/fork', fp);
            return;
          }
        }
        if (wantSessionId && rpcSessionId && rpcSessionId !== wantSessionId) this._noticeOnce(c, W + ' 回來的不是以前那個對話，這一則從新的 ' + W + ' 對話開始，它不會記得前面聊過的內容。');
        if (rpcSessionId && A.sessionParams({ sessionId: rpcSessionId }).sessionId) { if (c[idF] !== rpcSessionId) { c[idF] = rpcSessionId; this._save(); } }
        else if (rpcSessionId) this._noticeOnce(c, W + ' 回報的對話編號看板存不下來，下一則訊息可能接不回這次的上下文。');
        if (ad.fork) {
          // a session just opened has nothing in it, and the system prompt it was opened with; one come back to is as its
          // last turn left it (agyTip). This turn's message is given what is before it - what 編輯重送 of it would branch
          // at: 'new' (nothing: a new session), a step of the turn before, 'none' (that turn said no step id) - or left
          // without one when the board does not know (a session from before it kept any)
          // (a session that is not the one come back to - new, or another id answered: none of the earlier messages is in
          // it, so none of them keeps a branch point: a step id of the old session would cut this one somewhere else)
          const other = acpNew || (!!wantSessionId && rpcSessionId !== wantSessionId);
          if (acpNew) c.agySys = sysAsked ? { sid: rpcSessionId, role: sysAsked } : undefined; else if (other) c.agySys = undefined;
          if (other) c.agyTip = undefined;
          const at = userAt();
          if (other) for (let k = 0; k < (at >= 0 ? at : (c.log || []).length); k++) if (c.log[k] && c.log[k].agyAt) delete c.log[k].agyAt;
          if (at >= 0 && !rv) {
            const v = acpNew ? 'new' : c.agyTip && c.agyTip.sid === rpcSessionId ? (c.agyTip.step || 'none') : '';
            if (v) c.log[at].agyAt = v; else delete c.log[at].agyAt;
          }
          this._save();
        }
        afterOpen(r);
      } else if (rpcStage === 'fork') {
        // the branch: a new session holding the original up to the turn before the edited message. The conversation goes
        // on in it - its model, its mode and the prompt are this new session's from here (rpcSessionId)
        const nid = typeof r.sessionId === 'string' ? r.sessionId : '';
        if (!nid || nid === rpcSessionId || !A.sessionParams({ sessionId: nid }).sessionId) { editFail(W + ' 分岔後沒有回報看板存得下來的新對話編號'); return; }
        const old = rpcSessionId; rpcSessionId = nid;
        if (c.agySys && c.agySys.sid === old) c.agySys = { sid: nid, role: c.agySys.role };   // the branch inherits the original's system prompt (measured)
        editDone(nid, false);
        afterOpen(r);
      } else if (rpcStage === 'model') {
        c.modelSeen = acpModel.slice(0, 80); this._save();
        acpMode();
      } else if (rpcStage === 'mode') {
        if (acpUnstick) { acpUnstick = false; c[accF] = ''; this._save(); }
        sendAcpPrompt();
      }
      else if (rpcStage === 'prompt') {
        applyEvents(A.flushPending(pending));
        const stop = String(r.stopReason || 'end_turn');
        applyEvents([{ type: 'result', isError: stop !== 'end_turn' && stop !== 'cancelled',
          text: stop === 'end_turn' || stop === 'cancelled' ? '' : W + ' 這一輪停在 ' + stop,
          sessionId: rpcSessionId, usage: r.usage ? A.usageOf(r.usage) : undefined }]);
        rpcEnd();
      }
    };
    const sendAcpPrompt = () => {
      const A = ad.acp, W = ad.word;
      rpcStage = 'prompt'; rpcDisarm();   // prompt resolves at turn end; the handshake clock must not kill a long turn
      const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
      const images = (imgFiles || []).map((f) => { try { return { data: fs.readFileSync(f).toString('base64'), mimeType: MIME[path.extname(f).toLowerCase()] || 'image/png' }; } catch (e) { return null; } }).filter(Boolean);
      if ((imgFiles || []).length && images.length < imgFiles.length) { rpcFail('有圖片檔案不見了，這一輪先不送，免得 ' + W + ' 沒看到圖卻照做。請重新附圖再送。'); return; }
      const noImages = images.length ? A.imageRefusal(acpCaps) : '';   // (Gemini: refused only when it says it takes none; Antigravity: sent only when it says it takes them)
      if (noImages) { rpcFail(noImages); return; }
      // (from here the session has this turn in it: until one of its steps says its id, there is none to branch at)
      if (ad.fork) { c.agyTip = { sid: rpcSessionId, step: '' }; this._save(); }
      rpcRequest('session/prompt', A.promptParams({ sessionId: rpcSessionId, text: promptFor(rpcSessionId), images }));
    };
    const onEvent = (e) => { if (ad.rpc === 'copilot') onCopilot(e); else if (ad.rpc === 'acp') onAcp(e); else if (ad.rpc) onRpc(e); else applyEvents(ad.normalize(e, pending)); };
    const decoder = new (require('string_decoder').StringDecoder)('utf8');   // a multi-byte character split across chunks is not mangled
    let frameBuf = Buffer.alloc(0);
    p.stdout.on('data', (d) => {
      if (c.proc !== p) return;
      if (ad.rpc === 'copilot') {
        frameBuf = Buffer.concat([frameBuf, Buffer.isBuffer(d) ? d : Buffer.from(String(d))]);
        const parsed = Copilot.parseFrame(frameBuf);
        frameBuf = parsed.rest;
        for (const m of parsed.messages) onEvent(m);
        if (parsed.error && !sawResult && /不同步/.test(parsed.error)) rpcFail(parsed.error + '，這一輪先結束');   // one non-JSON body is skipped, not a dead turn
        return;
      }
      buf += decoder.write(Buffer.isBuffer(d) ? d : Buffer.from(String(d))); let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch (x) {
          // Gemini asking for a sign-in in the middle of its protocol (its settings name the Google sign-in, the
          // credentials are gone): the turn would wait for a code for ever
          if (ad.rpc === 'acp' && !sawResult && ad.acp.asksSignIn(line)) { rpcFail(ad.acp.SIGN_IN_HINT); return; }   // (Antigravity's never does: signed out, agy answers in its protocol)
          continue;
        }
        try { onEvent(msg); } catch (x) {}
      }
    });
    p.stderr.on('data', (d) => { if (c.proc === p) c.stderr = (c.stderr + d).slice(-2000); });
    p.stdout.on('error', () => {}); p.stderr.on('error', () => {});   // a broken pipe is not a board crash
    // A last line with no trailing newline is still a line (red-team 2026-12-19:
    // Gemini's result, usage and all, sat in buf unparsed and the turn ended as
    // if nothing had been reported). Drained before the exit is judged, so a
    // result in it is not also reported as a death.
    const drainBuf = () => { const line = buf; buf = ''; if (line.trim()) { try { onEvent(JSON.parse(line)); } catch (x) {} } };
    // What arrived but was never completed - Gemini's delta text accumulates in
    // pending until a tool/error/result flushes it, so a death or a stop lost
    // the whole reply (red-team 2026-12-19). stop() reaches it through
    // c._turnFlush, because stop takes c.proc away before finish can run.
    const flushPending = () => {
      if (ad.flush) for (const ev of ad.flush(pending)) {
        took({ ok: true });   // (part of an answer had come: it was at work on it)
        if (ev.type === 'assistant') this._turnLog(c, { role: 'assistant', text: ev.text });
        else if (ev.type === 'tool') { this._turnLog(c, { role: 'tool', tool: ev.tool, text: ev.text }); if (ev.useId) liveSteps.delete(ev.useId); }
        this._emit(c, ev);
      }
      settleSteps();   // stopped or dead mid-step: the running steps settle, for every provider
    };
    c._turnFlush = flushPending;
    // an edit whose turn ended before Codex answered the revert (failed, timed out, stopped, died): the edited words
    // never went - out of the log, which is still what it was, and handed back. Called by finish and by the exit (a stop
    // clears c.proc first, so finish returns early there); once only.
    const endEdit = () => {
      if (!rv || rvState === 'done') return;
      const at = userAt(); if (at >= 0) c.log.splice(at, 1);
      // sent and not answered: Codex may have gone back. Remembered, and the next turn of this conversation asks Codex
      // first (settleUnsure) - an edit made again now would go back to a turn that may be gone already
      // (Antigravity: nothing to be unsure of - a branch asked for and not answered leaves the original session, which
      // the conversation still points at, as it was; at most a branch nobody uses is left in agy's own list)
      if (rvState === 'sent' && rv.turnId) c.revertUnsure = { turnId: String(rv.turnId), atId: rv.atId, upToId: rvUpTo || undefined };
      const said = (rv.agyAt
        ? (rvState === 'sent'
          ? '分岔的要求已經送給 Antigravity，但還沒等到回覆這一輪就結束了。原本的對話不受分岔影響，看板的紀錄和對話都維持原本的內容，改過的訊息沒有送出。你改的字：'
          : '還沒從你改的那一則之前接出新的 Antigravity 對話這一輪就結束了，改過的訊息沒有送出，對話維持原本的內容。你改的字：')
        : rvState === 'sent'
        ? '退回的要求已經送給 Codex，但還沒等到回覆這一輪就結束了，現在還不知道 Codex 那邊有沒有退回；看板的紀錄先不動，改過的訊息沒有送出。下一次這個對話開始時，看板會先向 Codex 確認，再照結果整理紀錄並告訴你。你改的字：'
        : '還沒退回到你改的那一則這一輪就結束了，改過的訊息沒有送出，對話維持原本的內容。你改的字：') + String(text).slice(0, 2000);
      rvState = 'done'; freeEdit();
      this._turnLog(c, { role: 'error', text: said }); this._emit(c, { type: 'error', text: said }); this._save();
    };
    // said: what the CLI itself printed, when errText is the board's words for it - whether the quota is used up is
    // read in the CLI's words (as rpcFail does)
    const finish = async (errText, said) => {
      if (c.proc !== p) return;
      c._noticeSeq = (c._noticeSeq || 0) + 1;   // the next occurrence after this turn is a new event (_noticeOnce)
      drainBuf();
      if (c._turnFlush === flushPending) c._turnFlush = null;
      if (!sawResult) flushPending();
      c.proc = null;
      // A provider background command lives in this process's tree, and the
      // board ends the process after every turn (rpcEnd): no late completion
      // can arrive once it is gone, so its row ends here instead of holding
      // the conversation in 'background' forever (review 2026-12-22).
      for (const id of [...c.tasks.keys()]) if (/^(codex|copilot|gemini|antigravity):/.test(id)) this._providerBg(c, { id, state: 'untracked' });
      rpcDisarm();
      if (c._decisionIds) for (const [id, e] of [...c._decisionIds]) if (e && e.proc === p) c._decisionIds.delete(id);
      this._clearPending(c);   // an approval card whose process is gone must not linger on the page
      // A quota error that only reached stderr (no JSONL error event) is still the relay signal -
      // but only from a turn that actually died (errText is set only then, never after a result),
      // and only on the narrow exhaustion wording, so a transient rate-limit line on stderr does
      // not mark the queue item used up (2026-12-11).
      if (errText && !sawResult && ad.isQuotaError(said === undefined ? errText : said)) quota(errText);
      if (noteGiven != null && !errText && sawResult && !resultError) c.deliverFor = String((ad.idField && c[ad.idField]) || noteGiven || '');
      if (roleGiven != null && !errText && sawResult && !resultError) {
        const end = '|' + (ad.idField ? String(c[ad.idField] || roleGiven) : roleGiven), prev = String(c.roleFor || '');
        if (!prev.endsWith(end)) c.roleWas = undefined;   // another session: nothing of the old one's is in it
        else if (c.roleAt && roleInMessage && prev !== c.agent + end) c.roleWas = (c.roleWas || []).concat({ role: prev.slice(0, -end.length), at: c.roleAt }).slice(-20);
        c.roleFor = c.agent + end; c.roleAt = roleInMessage ? userId : undefined;
      }
      if (localGiven != null && !errText && sawResult && !resultError) { c.localFor = String((ad.idField && c[ad.idField]) || localGiven); c.localAt = userId; }
      // The turn is over: the server is told once (finish runs once -- a second
      // call finds c.proc already gone), so a Codex turn's fresh rate_limits
      // snapshot is gathered now instead of at the next Claude reply or ↻.
      if (this.onTurnEnd) { try { this.onTurnEnd(c); } catch (e) {} }
      if (errText) { this._turnLog(c, { role: 'error', text: errText }); this._emit(c, { type: 'error', text: errText }); }
      took({ blocked: true, error: String(errText || '這一輪沒有開始').slice(0, 200) });
      endEdit();
      // An unstick this turn did not confirm (it failed, or the override
      // could not be verified): said once, and the marker stands so the
      // next turn retries - never silently left at the stuck values.
      if (alignWant && alignVerified && !alignConfirmed && !alignFailed) {
        this._noticeOnce(c, 'Codex 授權還沒確認回到你的設定（這一輪沒有跑完，解除只在跑完一輪後才保存），下一則訊息會再送一次你自己的設定值。');
      }
      if (!sawResult) this._emit(c, { type: 'result', isError: !!errText, text: errText || '' });
      this._setState(c, 'off');
      { const asked = c.askTurn; c.askTurn = false; c.ask = ''; if (!asked && !errText && sawResult && !resultError) this._turnDone(c); }
      this._save();
      // Codex has no Notification event: the board fires it as the turn ends
      // (2026-12-18), and Antigravity none either. Copilot/Gemini run their native one, not proxied (Portability.boardFires).
      if (Portability.boardFires('Notification', c.provider)) this._proxyEvent(c, 'Notification', {
        notification_type: errText ? 'error' : 'idle_prompt',
        message: errText || ad.word + ' 做完一輪，等你指示',
      });
      await this._nextQueued(c);
    };
    p.on('error', (e) => finish(e && e.code === 'ENOENT' ? ad.hint : '啟動不了 ' + ad.word + '：' + String((e && e.message) || e).slice(0, 300)));
    p.on('exit', (code) => {
      if (Number.isInteger(p.pid)) this.deadPids.add(p.pid);
      const none = setTimeout(() => took({ blocked: true, stopped: true, error: '這一輪停下來了，它還沒收下訊息' }), 1000); if (none.unref) none.unref();   // (what it said last, and why it ended, are read first)
      if (c.proc !== p) endEdit();   // stopped: finish will not run for this turn
      // Copilot exits nonzero when interrupted or the reply is empty; a result record already
      // said how the turn ended, so only a death with no result is reported here
      if (c.proc === p) drainBuf();   // a result in the last line counts before this exit is judged a death
      // exit 0 with no result is not success either: the turn ended
      // without saying how it went (red-blue 2026-12-21)
      // (Google's refusal of the account, printed as Gemini went: said as a turn says it, not 400 characters of it -
      // and the words it stands for are still what is read for a used-up quota: review 2026-12-27)
      const died = ad.word + ' 這一輪中途結束了（結束碼 ' + code + '），沒有回報結果。', tail = c.stderr ? '最後的錯誤輸出：' + c.stderr.trim().slice(-400) : '';
      const refused = !!c.stderr && ad.rpc === 'acp' && ad.acp.refusedAccount(c.stderr);   // (Gemini's alone: Antigravity's answers false)
      finish(!sawResult ? died + (refused ? ad.acp.REFUSED_HINT : tail) : '', refused ? died + tail : undefined);
    });
    p.stdin.on('error', () => {});
    if (ad.rpc === 'copilot') {
      rpcStage = 'ping'; rpcArm();
      rpcRequest('ping', { message: 'session-board' });
    } else if (ad.rpc === 'acp') {
      rpcStage = 'initialize'; rpcArm();
      rpcRequest('initialize', ad.acp.initializeParams());
    } else if (ad.rpc) {
      rpcStage = 'initialize'; rpcArm();
      rpcSend({ method: 'initialize', id: (rpcExpect = ++rpcId), params: { clientInfo: { name: 'session-board', title: 'Session Board', version: '1' } } });
    } else {
      try { p.stdin.end(promptFor(ad.idField ? c[ad.idField] : '')); } catch (e) {}
    }
  }

  // answers: for a question form, {question text: chosen label(s) or typed text}.
  // That is how Claude Code takes the reply to AskUserQuestion: the request is
  // allowed with the answers added to its input (measured 2026-11-12).
  // -> Promise<{ok, error?}>: ok only once the write has flushed to the
  // process's stdin. Reporting success when the line was merely buffered
  // showed 已核准 for decisions that never arrived (review 2026-12-21):
  // the process had just ended and the EPIPE callback put the card back
  // saying press again; stdin was already closed and the turn ended
  // seconds later saying only 中途結束; the process was stuck not
  // reading and the card vanished into 執行中. So the card stays up
  // until delivery is confirmed, a failed or unconfirmed write is an
  // honest failure with the card's real state, and a dead process takes
  // its card down instead of offering another press.
  async answer(sid, requestId, allow, answers, scope) {
    const c = this.map.get(sid);
    const req = c && c.pending.get(requestId);
    if (!req) return { ok: false, error: 'no such request' };
    const word = PROVIDER_WORD[req.provider] || 'Claude';
    // a question card (Codex's questions, Claude's AskUserQuestion) is answered or left
    // unanswered, not approved or denied: every text below says which was pressed
    // (an approval card keeps saying 授權 where it did - the LINE helper reads those)
    const asking = !!req.questions || !!(req.request && req.request.tool_name === 'AskUserQuestion');
    const verb = (a) => asking ? (a ? '回答' : '「不回答」') : (a ? '核准' : '拒絕');
    const what = asking ? verb(allow) : '授權';
    if (req._answering) return { ok: false, error: (asking ? '回答' : '授權') + '正在送出，還沒確認送達，請等一下' };   // (the earlier press: which one is not known here)
    // The request's process is gone (or has exited but not been cleaned
    // up yet): honest failure in Chinese for either provider, and the
    // dead card comes down instead of lingering as if it could still be
    // answered - it was Codex-only, a Claude card stayed up over a
    // 'no such request' (review 2026-12-21).
    const procDead = () => !c.proc || (c.proc.exitCode !== null && c.proc.exitCode !== undefined)
      || !!c.proc.signalCode || !!c.proc.killed || !!req._dead;
    const gone = () => {
      const had = c.pending.delete(requestId); c.changedAt = Date.now();
      if (had) this._emit(c, { type: 'permission-done', requestId, allow: false });   // not twice when finish already took it down
      this._emit(c, { type: 'state', status: this.status(c) });
      return { ok: false, error: word + ' 程序已經結束，' + what + '沒有送出去，這張卡已經收下' };
    };
    if (procDead()) return gone();
    if (req.provider && req.proc && req.proc !== c.proc) return gone();
    // Build the answer line first, so a malformed answer fails before
    // anything is written or taken down.
    let line, decisionEntry = null, decisionId = '';
    const acp = ACP_OF[req.provider] || null;   // an ACP provider's card (Gemini, Antigravity): answered by its own half
    if (req.provider === 'copilot' || acp) {
      const offered = (req.card && req.card.scopes || []).map((x) => x.id);
      // Allow with no scope picked (LINE approves once only, a generic
      // button) is 本次授權 only when that scope was offered, never the
      // first wider scope the card offered (red-blue 2026-12-22): picking
      // that instead could silently grant 這次對話/永久 while LINE says
      // 只核准這一次, and with no allow scope at all it cancelled the step
      // while the page showed 已核准. The card stands; deny still works.
      // The page always sends the scope it showed.
      if (allow && !req.questions && !offered.includes(scope) && !offered.includes('once')) {
        return { ok: false, error: word + ' 沒有「只核准這一次」的選項，這一步沒有放行。請到看板對話裡看授權卡上的範圍再選，或拒絕這一步。' };
      }
      const choice = allow ? (offered.includes(scope) ? scope : 'once') : 'deny';
      if (acp) {
        line = JSON.stringify({ jsonrpc: '2.0', id: req.rpcId, result: acp.approvalDecision(req.params, choice) }) + '\n';
      } else if (req.questions) {
        let answer = '';
        if (allow && answers && typeof answers === 'object') {
          const v = answers.answer !== undefined ? answers.answer : answers[req.questions[0].question];
          if (typeof v === 'string') answer = v.trim().slice(0, 2000);
        }
        line = Copilot.frame({ jsonrpc: '2.0', id: req.rpcId, result: { answer, wasFreeform: !(req.questions[0].options || []).some((o) => o.label === answer) } });
      } else {
        // the decision is its own RPC; its id only has to not collide with
        // the turn's, and the card's unique board id already settled which
        // request this answers (requestId in params)
        decisionId = 'board:' + crypto.randomUUID();
        decisionEntry = { req, requestId, proc: c.proc };
        (c._decisionIds = c._decisionIds || new Map()).set(decisionId, decisionEntry);
        line = Copilot.frame({ jsonrpc: '2.0', id: decisionId, method: 'session.permissions.handlePendingPermissionRequest',
          params: { sessionId: req.sessionId, requestId: req.rpcId, result: Copilot.approvalDecision(choice, (req.params || {}).permissionRequest) } });
      }
    } else if (req.provider === 'codex') {
      let result;
      if (req.questions) {
        const out = {};
        if (allow && answers && typeof answers === 'object' && !Array.isArray(answers)) {
          for (const q of req.questions) {
            const v = answers[q.id] !== undefined ? answers[q.id] : answers[q.question];   // keyed by question id (the page), question text still accepted
            if (typeof v === 'string' && v.trim()) out[q.id] = { answers: [v.trim().slice(0, 2000)] };
          }
        }
        result = { answers: out };
      } else {
        // scope is one the card offered (once/session/rule); anything
        // else is 'once' - never wider than the user picked
        const offered = (req.card && req.card.scopes || []).map((x) => x.id);
        const choice = allow ? (offered.includes(scope) ? scope : 'once') : 'deny';
        result = Codex.approvalDecision(req.method, req.params, choice);
      }
      line = JSON.stringify({ id: req.rpcId, result }) + '\n';
    } else {
      let input = req.request.input;
      if (allow && req.request.tool_name === 'AskUserQuestion') {
        const clean = {};
        if (answers && typeof answers === 'object' && !Array.isArray(answers)) {
          for (const q of (Array.isArray(input.questions) ? input.questions : [])) {
            const v = q && answers[q.question];
            if (typeof v === 'string' && v.trim()) clean[q.question] = v.trim().slice(0, 2000);
          }
        }
        if (!Object.keys(clean).length) return { ok: false, error: '沒有收到任何回答' };
        input = Object.assign({}, input, { answers: clean });
      }
      const response = allow
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: req.request.tool_name === 'AskUserQuestion' ? '使用者在看板上選擇不回答這些問題。' : '使用者在看板上拒絕了這個動作。' };
      line = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }) + '\n';
    }
    // Write it and wait for the flush. The card is removed only on a
    // confirmed write; every other outcome keeps or correctly takes
    // down the card and says which (review 2026-12-21, above).
    // a decision already written and not yet confirmed: Codex may still act on it, so another decision is not sent over it
    // (the confirmation that comes would be read as the second one's) - the same decision again is fine
    if (req.provider === 'codex' && req._sentAllow !== undefined && req._sentAllow !== !!allow) {
      return { ok: false, error: '剛才的' + verb(req._sentAllow) + '可能已經送到 Codex，還在等它確認收到，不能改成' + verb(allow) + '；要再按只能按同一個。' };
    }
    req._answering = true; req._resolvedSeen = false;
    if (req.provider === 'codex') req._sentAllow = !!allow;   // the decision a later serverRequest/resolved confirms
    try {
      const proc = c.proc, stdin = proc && proc.stdin;
      const closed = !stdin || stdin.destroyed || stdin.writableEnded || stdin.closed
        || stdin.errored || stdin.writable === false;
      if (closed) {
        if (procDead()) return gone();
        const text = word + ' 的輸入通道已經關了，' + what + '沒有送出去，卡片還在；這個程序已經收不到回答，這一輪結束時會再說明。';
        this._noticeOnce(c, text);
        this._emit(c, { type: 'state', status: this.status(c) });
        return { ok: false, error: text };
      }
      let outcome = await new Promise((resolve) => {
        let settled = false;
        const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); cleanup(); resolve(v); };
        const onExit = () => done('dead');
        const onStdinError = () => done(procDead() || c.proc !== proc ? 'dead' : 'failed');
        const cleanup = () => {
          if (proc.removeListener) proc.removeListener('exit', onExit);
          if (stdin.removeListener) { stdin.removeListener('error', onStdinError); stdin.removeListener('close', onStdinError); }
        };
        const timer = setTimeout(() => done('timeout'), this.answerMs);
        if (proc.once) proc.once('exit', onExit);
        if (stdin.once) { stdin.once('error', onStdinError); stdin.once('close', onStdinError); }
        try {
          stdin.write(line, (e) => done(e ? (procDead() || c.proc !== proc ? 'dead' : 'failed') : 'ok'));
        } catch (e) { done(procDead() || c.proc !== proc ? 'dead' : 'failed'); }
      });
      // A flushed write only means the bytes reached the pipe; Codex says
      // it has the answer with serverRequest/resolved (codex-cli 0.153.4
      // sends it 0-4 ms after the answer, measured 2026-12-21). Until
      // then the approval is not called delivered.
      if (outcome === 'ok' && req.provider === 'codex' && c.pending.get(requestId) === req && !req._resolvedSeen) {
        outcome = await new Promise((resolve) => {
          let settled = false;
          const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); req._onResolved = null; if (proc.removeListener) proc.removeListener('exit', onExit); resolve(v); };
          // ended after the answer was written but before it said so: it may
          // or may not have it - not "not sent" (it was), not approved either
          const onExit = () => done('exitedUnconfirmed');
          const timer = setTimeout(() => done('unconfirmed'), this.answerMs);
          req._onResolved = () => done('ok');
          if (req._resolvedSeen) done('ok');
          if (proc.once) proc.once('exit', onExit);
          if (procDead()) done('exitedUnconfirmed');
        });
      }
      // A write error can come just before the exit it is caused by: wait
      // a moment for that exit, so a dead process is not offered another press.
      if (outcome === 'failed' && !procDead() && !req._resolvedSeen) {
        await new Promise((resolve) => {
          const t = setTimeout(fin, 300);
          function fin() { clearTimeout(t); req._onResolved = null; if (proc.removeListener) proc.removeListener('exit', fin); resolve(); }
          if (proc.once) proc.once('exit', fin);
          req._onResolved = fin;   // Codex confirming in this moment: it has it after all (checked just below)
        });
      }
      if (outcome !== 'ok' && req.provider === 'codex' && req._resolvedSeen) outcome = 'ok';   // confirmed by Codex: it has it, whatever the write said
      if (outcome === 'ok' && decisionEntry && decisionEntry.error) {
        // Copilot's verdict beat the write flush: the decision was rejected,
        // so the card stands and nothing is shown as approved
        const text = 'Copilot 沒有接受剛才的授權決定（' + decisionEntry.error + '），那一步沒有放行，授權卡還在，可以再按一次。';
        this._noticeOnce(c, text);
        this._emit(c, { type: 'state', status: this.status(c) });
        return { ok: false, error: text };
      }
      if (outcome === 'ok') {
        c.pending.delete(requestId);
        c.changedAt = Date.now();
        c._noticeSeq = (c._noticeSeq || 0) + 1;   // a later failure is a new event, said again (_noticeOnce)
        this._emit(c, { type: 'permission-done', requestId, allow: !!allow });
        this._emit(c, { type: 'state', status: this.status(c) });
        return { ok: true };   // the turn goes on
      }
      if (outcome === 'exitedUnconfirmed') {
        const text = word + ' 在確認收到' + what + '之前就結束了，不確定它有沒有照做，這張卡已經收下。';
        this._noticeOnce(c, text);
        const had = c.pending.delete(requestId); c.changedAt = Date.now();
        if (had) this._emit(c, { type: 'permission-done', requestId, allow: false });
        this._emit(c, { type: 'state', status: this.status(c) });
        return { ok: false, error: text };
      }
      if (outcome === 'failed' || outcome === 'dead') delete req._sentAllow;
      if (outcome === 'dead' || procDead() || c.proc !== proc) {
        const text = word + ' 程序已經結束，剛才的' + what + '沒有送出去，這張卡已經收下。';
        this._noticeOnce(c, text);
        return gone();
      }
      // failed flush or no confirmation within answerMs (the process is
      // not reading): the decision is NOT shown as approved, the card
      // stays waiting so the state on the page is the real one, and
      // pressing again is possible - a duplicate decision for a request
      // Codex already resolved is ignored by it as an unknown id.
      const text = outcome === 'unconfirmed'
        ? '剛才的' + verb(allow) + '已寫給 ' + word + '，但它沒有回覆收到，先不算數，卡片還在；它之後確認收到，卡片會自己收下。'
        : outcome === 'timeout'
        ? '剛才的' + verb(allow) + '送出後沒有確認送達（' + word + ' 程序沒有在讀），先不算數，卡片還在，可以再按一次' + (req.provider === 'codex' ? '（它可能已經收到，只能按同一個）' : '') + '。'
        : '看板連不到 ' + word + ' 程序，剛才的' + what + '沒有送出去，卡片還在，可以再按一次。';
      this._noticeOnce(c, text);
      this._emit(c, { type: 'state', status: this.status(c) });
      return { ok: false, error: text };
    } finally { req._answering = false; req._onResolved = null; if (decisionId && c.pending.has(requestId) && c._decisionIds) c._decisionIds.delete(decisionId); }   // card still standing: this attempt's late verdict is not news; a confirmed write took the card down and its verdict is still tracked
  }

  // End the process. The session stays; the next message resumes it.
  // Run this conversation on another model from its next message on: the process it has now (started with the old
  // model) is ended, when it is not in the middle of a turn. -> {ok, error?}
  // effort: also given (undefined = left as it is).
  setModel(sid, model, effort) {
    const c = this.map.get(sid);
    if (!c) return { ok: false, error: 'no such channel' };
    if (c.proc && (c.state === 'busy' || c.pending.size)) return { ok: false, error: '它還在執行' };
    if (model !== undefined) c.model = String(model || '');
    if (effort !== undefined) c.effort = EFFORTS.includes(effort) ? effort : '';
    if (c.proc) { const p = c.proc; c.proc = null; this._endedByHand(c); this._settleSoon(c, p); try { p.stdin.end(); } catch (e) {} this.killTree(p); this._setState(c, 'off'); }
    else this._endedByHand(c);   // (not running - waiting to be woken again, after it kept ending: changed to put that right, tried at once)
    this._save();
    return { ok: true };
  }

  // Run this conversation without asking for approvals (bypassPermissions), or back to the default, from its next
  // process on. Asked for under the conversation's title (/api/mode), or by whoever starts a schedule;
  // the board's own messaging between conversations
  // does not need it (measured 2026-12-29: auto and bypass, both ways, delivered and answered). Claude Code's own
  // SendMessage, which one in a terminal uses, does hold a message between two modes. An idle
  // process is ended now; a busy one as soon as its turn is over - told at once to stop going without asking, as that may
  // not wait (_askMode). -> {ok, now: true | false (after this turn)}
  setBypass(sid, on) {
    const c = this.map.get(sid);
    if (!c) return { ok: false, error: 'no such channel' };
    // what its last process said came from being started so: no word on the mode it goes back to (_saidMode)
    if (!on && c.mode === 'bypassPermissions') c.modeForced = true;
    c.skipPermissions = !!on; this.freshModes(c);
    let now = true;
    if (c.proc) {
      if (c.state === 'busy' || c.pending.size || this._bgWork(c)) { c.restartWhenIdle = true; now = false; if (!isTurnProvider(c.provider)) this._askMode(c); }
      else { const p = c.proc; c.proc = null; this._endedByHand(c); this._settleSoon(c, p); try { p.stdin.end(); } catch (e) {} this.killTree(p); this._setState(c, 'off'); }
    } else { c.restartWhenIdle = false; this._endedByHand(c); }   // (as in setModel; no process, no restart owed - 2026-12-11)
    this._save();
    return { ok: true, now };
  }
  // The running process asked to go on in the mode it is to have from now on. Measured on 2.1.355 (2026-12-29): from bypass
  // to another it does at once and says so (system/status, read in _onLine); to bypass it refuses unless it was started
  // with the flag - it is never asked to, the restart brings it once its work is over. A subagent at work in the background goes over with it
  // (its next command was already in auto, as a PreToolUse hook was told). (It is still started again when it can be: the
  // remembered authorizations are given at the start only.)
  _askMode(c) {
    const mode = this.effectiveMode(c);
    if (mode === 'bypassPermissions') return;
    try { c.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'mode-' + crypto.randomUUID(), request: { subtype: 'set_permission_mode', mode } }) + '\n'); } catch (e) {}
  }

  stop(sid) {
    const c = this.map.get(sid);
    if (!c) return false;
    // between recycle and restart its old process is being ended already: stopped all the same - its monitors too, and the
    // restart that waited for that process is off (PR #60 review: its monitors ran on, and it was started again)
    const between = !!c._recycling && !c.proc; if (between) c._recycleOff = c._recycling;
    this._stopMonitors(c);   // stop means stop: monitors/channels too, even between turns
    // a turn still in its prompt proxy must not spawn after a stop/timeout: its ticket is cancelled and let go, so
    // the conversation is free for the next message
    const proxied = c._proxy;
    if (proxied) {
      proxied.cancelled = true; c._proxy = null;
      // the message in its hook first, then what queued behind it: unsent in the order they were sent
      if (proxied.msg) c.turnQueue = [proxied.msg].concat(Array.isArray(c.turnQueue) ? c.turnQueue : []);
    }
    if (!c.proc) {
      if (!proxied && !between) return false;
      // stopped while the prompt proxy ran: no process yet, but what queued behind it waits on a turn that will
      // never come - told as unsent, as a stop with a process does (review 2026-12-22)
      this._queueToUnsent(c); this._save();
      return true;
    }
    this._endedByHand(c);
    const p = c.proc;
    c.proc = null;
    // a turn provider's unfinished reply (Gemini delta text) is kept, not lost
    // with the process stop is about to end (red-team 2026-12-19, _turnRun)
    if (c._turnFlush) { const f = c._turnFlush; c._turnFlush = null; try { f(); } catch (e) {} }
    this._queueToUnsent(c);   // stopped: what waited does not go by itself, and is not dropped either - told as unsent (2026-12-11)
    if (c._decisionIds) for (const [id, e] of [...c._decisionIds]) if (e && e.proc === p) c._decisionIds.delete(id);
    this._clearPending(c);
    if (c.tasks.size) { c.tasks.clear(); this._emit(c, { type: 'tasks', tasks: [] }); }
    this._settleSoon(c, p);
    this.killTree(p);   // the whole tree: the outer shim alone left the CLI running (2026-12-11)
    this._setState(c, 'off');
    this._save();
    return true;
  }

  // A message from another conversation (or a subagent) taken up mid-turn: the output says only command_lifecycle with
  // its command_uuid, the transcript has the message as an attachment whose source_uuid is that id (measured 2026-12-22,
  // 2.1.355). Read there and told to the page, so it is not seen only once the transcript is read again. The line may be
  // written a moment after: looked for a few times, and again when it is done with (completed). Anything else taken up
  // (yours, a task's report) is let go of. It goes with the transcript's id: the page draws one it has already read
  // there only once.
  _midPeer(c, id, tries = 0) {
    const seen = (c.midSeen = c.midSeen || new Set()); if (seen.has(id)) return;
    const H = require('./history'), f = this.transcriptOf(c.sessionId, c.cwd), mark = Buffer.from(id);
    let hit = null;
    if (f) { try {
      H.eachLineBackward(f, 2 * 1024 * 1024, (line) => {
        if (line.indexOf(mark) < 0 || line.indexOf(H.QUEUED_MARK_TEXT) < 0) return true;
        let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { return true; }
        if (e.type === 'attachment' && e.attachment && e.attachment.source_uuid === id) { hit = e; return false; }
        return true;
      });
    } catch (x) {} }
    if (!hit) { if (tries < 4) { const t = setTimeout(() => { if (this.map.get(c.sessionId) === c) this._midPeer(c, id, tries + 1); }, 300); if (t.unref) t.unref(); } return; }
    seen.add(id); if (seen.size > 200) seen.delete(seen.values().next().value);   // (found: not looked for again, whatever it is)
    const pin = H.peerIn(hit); if (!pin) return;
    this._emit(c, Object.assign({ type: 'peer', dir: 'in', id: typeof hit.uuid === 'string' ? hit.uuid : '', ts: Date.parse(hit.timestamp) || Date.now() }, pin));
  }
  // ── What was sent and Claude has not taken in ──
  // A message sent while a turn runs waits in Claude Code's own queue until the action in hand is done. Ended before
  // that (you pressed stop), the queue goes with the process: the message is in no transcript and Claude never sees
  // it - while the page showed it as sent, could not edit it (it has no id), and let it go after two minutes (found
  // 2026-11-23: "I stopped it, why can I not edit it"). So each message is kept here until the transcript has it; when
  // the process ends, the ones it never got are told to the page, to be edited, sent again or thrown away. (A slash
  // command is not kept: the transcript records it in another form.)
  _track(c, shown, delivered, images, mid) {
    if (/^\s*\/(clear|reset|new)(?=\s|$)/.test(delivered)) c.clearAt = Date.now();
    if (/^\s*\//.test(delivered) || Delivered.isAsk(delivered)) return;   // (the board's question lost with its process: not a message of yours to send again)
    let from = 0; try { const f = this.transcriptOf(c.sessionId, c.cwd); if (f) from = fs.statSync(f).size; } catch (e) {}
    const pre = shown && delivered.endsWith(shown) ? delivered.slice(0, delivered.length - shown.length) : '', id = crypto.randomUUID();
    if (images) { try { const f = picFile(path.dirname(this.file), id); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(images)); } catch (e) {} }
    c.said = this._last((Array.isArray(c.said) ? c.said : []).concat([{ id, text: shown, pre, images: images || null, n: images ? images.length : 0, at: Date.now(), from, mid: !!mid }]));
    this._save();
  }
  // after the process has ended (p: the one being ended; null: it has), with a moment for its last lines to be there.
  // Only what was sent before now: a message sent right after the stop is another process's.
  _settleSoon(c, p) {
    const ids = new Set((c.said || []).map((x) => x.id)); if (!ids.size) return;
    let done = false;
    const go = () => { if (done) return; done = true; const t = setTimeout(() => this._settle(c, ids), this.settleMs); if (t.unref) t.unref(); };
    if (!p) return go();
    p.once('exit', go); const t = setTimeout(go, 3000); if (t.unref) t.unref();
  }
  // ended: the ids of the messages whose process has ended (null: it has not - the ones read are only let go of)
  _settle(c, ended, tries = 0) {
    const list = Array.isArray(c.said) ? c.said : []; if (!list.length || this.map.get(c.sessionId) !== c) return;
    const from = Math.min(...list.map((x) => x.from || 0));
    let heard = [], whole = true, upTo = 0;
    try {
      const f = this.transcriptOf(c.sessionId, c.cwd), size = f ? fs.statSync(f).size : 0;
      if (size > from) {
        // a piece at a time, whole lines (a long turn can write a lot before it is stopped)
        const fd = fs.openSync(f, 'r'), piece = Buffer.allocUnsafe(Math.min(SETTLE_PIECE, size - from)); let rest = [], restAt = from, pos = from;
        try {
          while (pos < size) {
            const n = fs.readSync(fd, piece, 0, Math.min(piece.length, size - pos), pos); if (n <= 0) break;
            const last = piece.lastIndexOf(10, n - 1);
            if (last < 0) rest.push(Buffer.from(piece.subarray(0, n)));
            else { const head = Buffer.concat([...rest, piece.subarray(0, last + 1)]); heard.push(...this._heard(head, restAt)); restAt = pos + last + 1; rest = [Buffer.from(piece.subarray(last + 1, n))]; }
            pos += n;
          }
        } finally { fs.closeSync(fd); }
        if (rest.length) heard.push(...this._heard(Buffer.concat(rest), restAt));
        upTo = restAt;
      }
    } catch (e) { whole = false; }
    // it cannot be read just now: again in a moment; still not, then told as not taken in - one shown that was is thrown
    // away with a press, one let go of is gone
    if (!whole && (!ended || tries < 3)) { if (ended) { const t = setTimeout(() => this._settle(c, ended, tries + 1), 1000); if (t.unref) t.unref(); } return; }
    const left = [];
    for (const x of list) {
      const t = tight(x.pre) + tight(x.text), i = heard.findIndex((h) => h && h.at >= (x.from || 0) && (t ? h.text === t || h.text.endsWith(t) : h.pics > 0));
      if (i >= 0) { heard[i] = null; this._dropPics(x); } else left.push(x);
      if (i < 0 && upTo > (x.from || 0)) x.from = upTo;   // not in what was read: the next look starts after it
    }
    const lost = ended ? left.filter((x) => ended.has(x.id)) : [];
    c.said = ended ? left.filter((x) => !ended.has(x.id)) : left;
    if (lost.length) { c.yoursAt = 0; c.authSaid = ''; c.unsent = this._last((Array.isArray(c.unsent) ? c.unsent : []).concat(lost)); this._emit(c, { type: 'unsent', list: this._unsentList(c) }); if (this.onUnsent) { try { this.onUnsent(c, lost.map((x) => x.text)); } catch (e) {} } }
    this._save();
  }
  // what a piece of a transcript has of what was said to Claude: [{text (no spaces), pics, at: where in the file}]
  _heard(buf, base) {
    const { queuedSaid, offMain } = require('./history'), out = [];
    for (let start = 0; start < buf.length;) {
      let end = buf.indexOf(10, start); if (end < 0) end = buf.length;
      const line = buf.subarray(start, end), at = base + start; start = end + 1;
      if (line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"queued_command"') < 0) continue;
      let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { continue; }
      const q = queuedSaid(e);
      if (q) { out.push({ text: tight(q.text), pics: q.blocks.filter((b) => b && b.type === 'image').length, at }); continue; }
      if (e.type !== 'user' || offMain(e) || !e.message) continue;   // (the main conversation's own only: lib/history.js offMain)
      const m = e.message.content, blocks = typeof m === 'string' ? [{ type: 'text', text: m }] : Array.isArray(m) ? m : [];
      if (blocks.some((b) => b && b.type === 'tool_result')) continue;
      out.push({ text: tight(blocks.filter((b) => b && b.type === 'text' && !AuthRules.isWords(b.text)).map((b) => b.text).join('')), pics: blocks.filter((b) => b && b.type === 'image').length, at });
    }
    return out;
  }
  _pics(x) { if (x.images) return x.images; if (!x.n) return null; try { const a = JSON.parse(fs.readFileSync(picFile(path.dirname(this.file), x.id), 'utf8')); return Array.isArray(a) && a.length ? a : null; } catch (e) { return null; } }
  // the latest 30 are kept; a picture goes with its message
  _last(list) { for (const x of list.slice(0, -30)) this._dropPics(x); return list.slice(-30); }
  // its process has ended: what Claude never took in is told now, not in a moment (a conversation about to be gone) -> Promise
  async settled(sid) { const c = this.map.get(sid); if (!c || !(c.said || []).length) return; const ids = new Set(c.said.map((x) => x.id)); await new Promise((r) => setTimeout(r, this.settleMs)); this._settle(c, ids); }
  _dropPics(x) { if (x.n) { try { fs.unlinkSync(picFile(path.dirname(this.file), x.id)); } catch (e) {} } }
  _unsentList(c) { return (Array.isArray(c.unsent) ? c.unsent : []).map((x) => ({ id: x.id, text: x.text, images: x.n || (Array.isArray(x.files) ? x.files.length : 0), kept: !!this._pics(x) || (Array.isArray(x.files) && x.files.length > 0), at: x.at })); }
  // what you sent that has not got there: in the queue, in its hook, or told as unsent (unsent: it will not go by itself). at: when you sent it
  waiting(sid) { const c = this.map.get(sid); return c ? [].concat(c.turnQueue || [], (c._proxy && c._proxy.msg) || [], c.unsent || []).filter((x) => x && x.text).map((x) => Object.assign({ text: String(x.text), at: x.at || 0 }, (c.unsent || []).includes(x) ? { unsent: true } : {})) : []; }
  // One that was never taken in: sent again (text: changed first), or thrown away. -> {ok, error?}
  unsent(sid, id, what, text) {
    const c = this.map.get(sid), list = c && Array.isArray(c.unsent) ? c.unsent : [], x = list.find((y) => y.id === id);
    if (!x) return { ok: false, error: '這則已經處理過了' };
    if (what !== 'drop' && what !== 'resend') return { ok: false, error: '不認得的動作' };
    const words = typeof text === 'string' ? text : x.text, pics = this._pics(x);
    if (what === 'resend' && !words.trim() && !pics && !(Array.isArray(x.files) && x.files.length)) return { ok: false, error: '訊息是空的' };
    c.unsent = list.filter((y) => y !== x);
    if (what === 'resend') {
      const r = this.send(sid, words, pics || undefined, '', x.pre, { yours: true, imgFiles: Array.isArray(x.files) ? x.files : undefined });
      if (!r.ok) { c.unsent = list; return r; }
      this.seen(sid);   // your own press
    }
    this._dropPics(x);
    this._emit(c, { type: 'unsent', list: this._unsentList(c) });
    this._save();
    return { ok: true };
  }

  // The slash commands available in one folder: [{name, description, argumentHint}].
  //
  // Which commands exist depends on the folder (its own .claude/, and the
  // plugins enabled for that project), so the list is asked from Claude Code
  // for that folder rather than guessed or borrowed from another one
  // (measured 2026-11-12: 94, 113 and 91 commands in three folders).
  // How: start a claude process there and send it the `initialize` control
  // request. It answers in a second or two without any message being sent, so
  // no turn runs, nothing is billed and no transcript is written; then the
  // process is ended. The answer is kept for COMMANDS_TTL_MS.
  // Kept until the settings that decide them change, not only for COMMANDS_TTL_MS (asked 2026-12-08: 透過外掛分析裝好了套件，
  // 你應該要及時刷新啊，不要讓我再等10分鐘): the user's and the folder's settings files and Claude Code's list of installed
  // plugins - what an install, an uninstall or a plugin switched on or off writes - each its size and time.
  commandStamp(cwd) {
    const home = this.home || os.homedir();
    return [path.join(home, '.claude', 'settings.json'), path.join(home, '.claude', 'plugins', 'installed_plugins.json'), ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])]
      .map((f) => { try { const st = fs.statSync(f); return st.size + ':' + st.mtimeMs; } catch (e) { return '-'; } }).join('|');
  }
  // (the folder however it is written - a slash at its end, / or \: an install from 外掛分析 names it as the page has it)
  // A request already in flight when it is forgotten is let go too, and its answer not kept: begun before the install, it
  // would be handed to whoever asks after it and put back as the folder's list (review 2026-12-08). (Its case folded on a
  // Mac as well: at worst a list asked for again.)
  forgetCommands(cwd) {
    const k = (x) => path.normalize(String(x || '')).replace(/[\\/]+$/, '').toLowerCase(), at = k(cwd);
    this.commandGen.set(at, (this.commandGen.get(at) || 0) + 1);
    for (const key of [...this.commandCache.keys()]) if (k(key) === at) this.commandCache.delete(key);
    for (const key of [...this.commandJobs.keys()]) if (k(key) === at) this.commandJobs.delete(key);
  }
  commandsFor(cwd) {
    const key = String(cwd || '').toLowerCase(), stamp = this.commandStamp(cwd);
    const genKey = path.normalize(String(cwd || '')).replace(/[\\/]+$/, '').toLowerCase(), gen = this.commandGen.get(genKey) || 0;
    const hit = this.commandCache.get(key);
    if (hit && hit.stamp === stamp && Date.now() - hit.at < COMMANDS_TTL_MS) return Promise.resolve({ commands: hit.commands });
    if (this.commandJobs.has(key)) return this.commandJobs.get(key);
    const job = new Promise((resolve) => {
      let p, buf = '', done = false;
      const finish = (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { if (p) p.kill(); } catch (e) {}
        if (p && Number.isInteger(p.pid)) this.deadPids.add(p.pid);
        if (r.commands && (this.commandGen.get(genKey) || 0) === gen) this.commandCache.set(key, { at: Date.now(), commands: r.commands, stamp });
        // A failed ask falls back to the last answer for this folder, however old.
        resolve(r.commands ? r : { commands: hit ? hit.commands : [], error: r.error });
      };
      const timer = setTimeout(() => finish({ error: 'Claude Code 沒有在時限內回答' }), 30000);
      try {
        const env = claudeEnv(), acct = this.accountEnv();
        if (acct && acct.configDir) env.CLAUDE_CONFIG_DIR = acct.configDir; else delete env.CLAUDE_CONFIG_DIR;
        p = this.spawn(CLAUDE_BIN, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
      } catch (e) { return finish({ error: String(e.message || e) }); }
      // This helper registers itself with Claude Code like any session. It is
      // not one: keep it off the board from its first moment, not only once it has ended.
      if (Number.isInteger(p.pid)) this.deadPids.add(p.pid);
      p.stdout.on('data', (d) => {
        buf += d;
        let k;
        while ((k = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, k);
          buf = buf.slice(k + 1);
          let e;
          try { e = JSON.parse(line); } catch (x) { continue; }
          if (e.type !== 'control_response') continue;
          const list = e.response && e.response.response && e.response.response.commands;
          if (!Array.isArray(list)) return finish({ error: 'Claude Code 的回答裡沒有指令清單' });
          const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
          return finish({ commands: list.filter((x) => x && typeof x.name === 'string' && x.name).slice(0, 800)
            .map((x) => ({ name: x.name.slice(0, 120), description: str(x.description, 300), argumentHint: str(x.argumentHint, 80) })) });
        }
      });
      p.on('error', (e) => finish({ error: String(e.message || e) }));
      p.on('exit', () => finish({ error: 'Claude Code 還沒回答就結束了' }));
      p.stdin.on('error', () => {});
      p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'commands', request: { subtype: 'initialize' } }) + '\n');
    }).finally(() => { if (this.commandJobs.get(key) === job) this.commandJobs.delete(key); });   // (not a newer one asked after forgetCommands)
    this.commandJobs.set(key, job);
    return job;
  }

  running(sid) {
    const c = this.map.get(sid);
    return !!(c && c.proc);
  }

  _reap() {
    const now = Date.now();
    // Not started and no page has it open: forgotten. (Two minutes' grace, for a page that is reloading.)
    for (const c of [...this.map.values()]) if (!c.listeners.size && now - (c.createdAt || 0) > UNSTARTED_MS && this.isEmpty(c)) this.remove(c.sessionId);
    for (const c of this.map.values()) {
      // One with a schedule of its own to come is not ended, and is started again (nothing is sent to it, so no turn and
      // no cost) when its process is gone - after a restart of the board, or a crash.
      let keep = false; try { keep = !!this.keepAlive(c.sessionId); } catch (e) {}
      if (keep) {
        if (!this._otherAccount(c)) c._dueHeldAt = 0;   // switched back meanwhile: the next switch waits its own five minutes
        if (!c.proc) this.wake(c.sessionId, now, this._dueSoon(c));   // a schedule about to fire does not wait out the wake backoff (review 2026-12-24)
        // now and then started again while nothing goes on in it: it would run an old Claude Code and old plugins for days
        // - and at once when the account in use is another one by now (2026-12-23): it goes on by itself (a schedule), with no
        // message sent that would start it again under the new account (send), and used up the one switched away from.
        else if (this.status(c) === 'idle' && !c.pending.size && !c.tasks.size && !(c.said || []).some((x) => now - x.at < 120000)
          && !c._proxy && !(c.turnQueue && c.turnQueue.length)
          && (this._otherAccount(c) ? !this._heldByDue(c, now) : now - (c.procAt || now) > RECYCLE_MS && now - c.lastActivity > IDLE_MS)) {
          // not stop() (review 2026-12-24: that turned queued messages
          // unsent and killed monitors/channels; a recycle is not a stop)
          const old = c.proc;
          c._recycling = old;
          const again = () => { if (c._recycling === old) c._recycling = null;
            if (c._recycleOff === old) { c._recycleOff = null; return; }   // stopped meanwhile (stop)
            let on = false; try { on = this.map.get(c.sessionId) === c && !!this.keepAlive(c.sessionId); } catch (e) {}
            if (on && !c.proc && !this.wake(c.sessionId, Date.now(), true)) this._noticeOnce(c, '換帳號後這個對話沒能自己重新啟動，下一則訊息或排程到時會再試。', true, 'warning'); };
          this._recycle(c);
          if (old.once) { old.once('exit', again);
            setTimeout(() => { if (c._recycling === old && c._recycleOff !== old && !c.proc && old.exitCode === null && !old.signalCode) this._noticeOnce(c, '舊帳號的程序還沒結束，這個對話先不重新啟動，免得兩個程序同時跑同一個對話。', true, 'warning'); }, 30000).unref?.();
          } else again();   // one at a time: after the old one is gone
        } else if (this._otherAccount(c) && this.status(c) !== 'off') {
          // said, not silent (review 2026-12-24): busy work, a queue or a
          // schedule about to fire can hold the old account a while - the
          // 一分鐘內 is only when nothing is in the way
          this._noticeOnce(c, '帳號已經切換，這個對話還在用舊帳號把手邊的工作做完（或等排程那一刻過去）；閒下來後會自己換成新帳號，不用你做什麼。', true, 'warning');
        }
        continue;
      }
      // Never while background work is running: ending the process would end that work with it.
      if (c.proc && c.state !== 'busy' && !c.pending.size && !c.tasks.size && !c._proxy && !(c.turnQueue && c.turnQueue.length) && now - c.lastActivity > IDLE_MS) {
        try { c.proc.stdin.end(); } catch (e) {}
      }
    }
  }

  // its process was started under an account that is not the one in use now
  _otherAccount(c) { try { return !!(c.proc && c.accountId && c.accountId !== this.accountEnv().id); } catch (e) { return false; } }
  // End the process to start it again (account switched, old plugins):
  // not stop() - monitors/channels keep running, queued messages stay
  // queued, nothing becomes unsent (review 2026-12-24). Callers have
  // already checked nothing is pending, tasked, queued or in a proxy.
  _recycle(c) {
    const p = c.proc; if (!p) return false;
    c.proc = null; this._endedByHand(c); this._settleSoon(c, p);
    try { p.stdin.end(); } catch (e) {}
    this.killTree(p); this._setState(c, 'off'); this._save();
    return true;
  }
  _dueSoon(c, onceOnly = false) { try { return !!this.dueSoon(c.sessionId, onceOnly); } catch (e) { return false; } }
  // Whether a schedule about to fire keeps the old account's process for now. A repeating one only for five minutes: one
  // every minute is about to fire at every look, and the switch never came (PR #60 review). Past that it may miss one
  // time and runs at the next; a one-shot, which has no next, is always waited for.
  _heldByDue(c, now) {
    if (!this._dueSoon(c)) { c._dueHeldAt = 0; return false; }
    if (!c._dueHeldAt) c._dueHeldAt = now;
    const held = now - c._dueHeldAt < 5 * 60000 || this._dueSoon(c, true);
    if (!held) c._dueHeldAt = 0;
    return held;
  }

  bypasses(c) { return !!c.skipPermissions; }
  // What access a Codex/Copilot/Gemini/Antigravity turn is spawned with (2026-12-21,
  // user: 「這邊應該沿用各家的授權模式」): an ordinary conversation gets no
  // permission flag at all - each CLI's own authorization settings decide,
  // Claude's mode is not mapped onto them and nothing is blanket-allowed.
  // The board only constrains its own conversations: the integration
  // conversation read-only (it only answers with text; review 2026-12-12:
  // it ran writable in the home folder), and full for smoke verification
  // (must actually run tools/hooks) and for a bypass the user explicitly
  // opted into (under its title, a schedule's 不問核可 - kept,
  // because that choice was the user's, not a board division).
  accessFor(c) {
    if (c.boardInternal && !c.verifyMode) return 'read-only';
    if (c.verifyMode || this.bypasses(c)) return 'full';
    return '';
  }
  // Why accessFor says what it says, for the page's words (red-blue
  // 2026-12-21): a smoke-verification conversation must not be described
  // as the user ticking 全部不問, and the integration conversation's
  // read-only is the board's, said as such.
  accessSourceFor(c) {
    if (c.boardInternal && !c.verifyMode) return 'integration';
    if (c.verifyMode) return 'verify';
    if (this.bypasses(c)) return 'bypass';
    // A Codex thread still carrying board-imposed values (exec-era, a
    // cancelled 全部不問, an unconfirmed unstick): the page must not
    // promise a card that the stuck never would prevent (review
    // 2026-12-21). The next turn aligns it before running.
    if (c.provider === 'codex' && (c.codexAccess || c.codexStickyFrom === 'access' || c.codexStickyFrom === 'unstick'
      || (c.threadId && !c.codexAppServer))) return 'legacy';
    // The same for Copilot/Gemini/Antigravity (red-blue 2026-12-22): a board-imposed
    // allow-all/yolo (or manual/plan) may still be the session's mode after
    // 全部不問 is cancelled; until the next turn unsticks it, the page must
    // not promise a card that mode would prevent.
    if ((c.provider === 'copilot' && c.copilotAccess) || (c.provider === 'gemini' && c.geminiAccess) || (c.provider === 'antigravity' && c.agyAccess)) return 'legacy';
    // Codex last reported values other than the user's config (its own
    // downgrade, a trusted-folder default, a config the board cannot
    // read whole): the page shows the actual values from
    // accessDetailFor, never 照它自己的設定 over a read-only it
    // reported against a workspace-write config (review 2026-12-21).
    // accessFor above stays '' - it is the spawn instruction, and
    // returning the downgraded value there would impose it as a board
    // restriction on the next turn instead of describing this one.
    if (c.provider === 'codex' && this.accessDetailFor(c)) {
      const d = this.accessDetailFor(c);
      if (!d.wantSandbox || !d.wantApproval || d.sandbox !== d.wantSandbox || d.approvalPolicy !== d.wantApproval) return 'actual';
    }
    return '';
  }
  // The values Codex last reported for this conversation, against the
  // user's config at that moment, for the page's mode line. Null until
  // Codex has reported (a conversation that has not run yet).
  accessDetailFor(c) {
    if (!c || c.provider !== 'codex' || !c.codexActual
      || typeof c.codexActual.sandbox !== 'string' || typeof c.codexActual.approvalPolicy !== 'string') return null;
    const w = c.codexWant || {};
    return { sandbox: c.codexActual.sandbox, approvalPolicy: c.codexActual.approvalPolicy,
      wantSandbox: w.sandbox || '', wantApproval: w.approvalPolicy || '',
      assumed: Array.isArray(w.assumed) ? w.assumed : [] };
  }
  // The Claude permission mode this conversation runs in, the one answer
  // (2026-12-11): bypass, else the mode its process last said, else the
  // one it starts in by itself (baseMode: its folder's, else the computer's defaultMode, else 'default'). Claude turns, the
  // sessions list reads this; provider
  // turns no longer do (accessFor above).
  effectiveMode(c) {
    if (c.boardInternal && !c.verifyMode) return 'plan';   // the integration conversation, as accessFor
    if (this.bypasses(c)) return 'bypassPermissions';
    return this._saidMode(c) || this.baseMode(c);
  }
  // (by the settings of the account its process runs under, or will: they are kept the same, but may differ for a while - lib/accounts.js)
  _computerMode(c) { let d = ''; try { d = String(this.defaultMode(c.proc ? c.configDir : this.accountEnv().configDir) || ''); } catch (e) {} return d || 'default'; }
  // Before a change is made or told: both settings read anew, not as they were a few seconds ago.
  freshModes(c) { this._folderModes.delete(String(c.cwd || '')); try { for (const d of new Set([c.configDir || '', this.accountEnv().configDir || ''])) this.defaultMode(d, true); } catch (e) {} }
  // The mode it is in when the board does not run it without asking: its folder's, else the computer's.
  baseMode(c) { return this.folderMode(c.cwd) || this._computerMode(c); }
  // What a folder's own settings say, '' = nothing. As Claude Code takes it (measured 2026-12-30, 2.1.355): the .local file
  // before the other, and auto or bypassPermissions written there does not count. Read from the files and not remembered
  // from its last process: one changed since would be gone back to, and could be the wider one. (kept a few seconds: the list asks for it at every look)
  folderMode(cwd) {
    const k = String(cwd || ''), hit = this._folderModes.get(k); if (!k) return '';
    if (hit && Date.now() - hit.at < 5000) return hit.v;
    let v = '';
    for (const n of ['settings.local.json', 'settings.json']) {
      if (n === 'settings.json' && path.resolve(k) === path.resolve(this.homeDir)) continue;   // (that one is the computer's)
      const m = settingsMode(path.join(k, '.claude', n)); if (['default', 'acceptEdits', 'plan', 'dontAsk'].includes(m)) { v = m; break; }
    }
    if (this._folderModes.size > 500) this._folderModes.clear();
    this._folderModes.set(k, { at: Date.now(), v });
    return v;
  }
  // Work of its own still running between turns, or over a moment ago: Claude may be about to go on with it.
  _bgWork(c) { return !!(c.tasks && c.tasks.size) || Date.now() < (c.wakeUntil || 0); }
  // The mode its process says it runs in, while that process runs, and when it is its own - not the one the board started it
  // in. Without a process it has none: the next one starts in what the settings say (measured 2026-12-29: resumed without
  // the flag, a conversation that ran in bypass is back in the computer's mode)
  _saidMode(c) { return !c.proc || c.modeForced ? '' : c.mode; }
  // Whether that mode is only the computer's default, its process not having said one yet (2026-12-11): the
  // page adds 「依這台電腦的 Claude Code 設定」 then - effectiveMode is never empty, so the page cannot tell by itself.
  inheritsMode(c) { return !this.bypasses(c) && !this._saidMode(c) && !this.folderMode(c.cwd); }   // (its folder's setting is not the computer's)
  // The mode the turn under way still runs in, when it was changed meanwhile and waits for the turn to end; '' otherwise.
  modeUntilDone(c) { const now = c.mode || this.baseMode(c); return c.proc && c.restartWhenIdle && now !== this.effectiveMode(c) ? now : ''; }
  // what replies gone back from said they handed over goes with them, and the turn is the last one still there
  // (and what rode in a message that is gone is not given any more: CLAUDE.local.md's part - where it rode not known, a
  // conversation from before 2026-12-28, it is taken as gone: twice rather than not at all - and a role a message carried.
  // gone null: the provider went back, and the part it went back from is not in the log any more: what rode in it is not
  // known either)
  _ungive(c, gone) {
    if (!gone) { c.localFor = c.localAt = undefined; if (c.roleAt) c.roleFor = c.roleAt = undefined; c.roleWas = undefined; return; }
    const ids = new Set(gone.map((x) => x && x.id)); c.gave = (c.gave || []).filter((x) => !ids.has(x.id));
    if (c.localFor !== undefined && (!c.localAt || ids.has(c.localAt))) { c.localFor = undefined; c.localAt = undefined; }
    // (the role an earlier message carried, still there, is the one the session has then)
    const was = (c.roleWas || []).filter((x) => x && !ids.has(x.at));
    if (c.roleAt && ids.has(c.roleAt)) {
      const back = was.pop(), f = String(c.roleFor || '');
      c.roleFor = back ? back.role + f.slice(f.lastIndexOf('|')) : undefined; c.roleAt = back ? back.at : undefined;
    }
    c.roleWas = was.length ? was : undefined;
    const last = (c.log || []).filter((x) => x && x.role === 'user' && Delivered.startsTurn(x.text)).pop(); c.turnAt = last ? last.ts : 0; }
  _told(c) { if (this.onTold) { try { this.onTold(c.sessionId); } catch (e) {} } }
  // A turn ended well: told a moment later (its last reply is in the transcript then), unless something followed it - you
  // said something, a step waits for you, work goes on in the background, a message is queued.
  _turnDone(c) {
    if (!this.onTurnDone || c.boardInternal) return;
    const n = c.doneSeq = (c.doneSeq || 0) + 1;
    const t = setTimeout(() => { if (c.doneSeq === n && this._still(c)) { try { this.onTurnDone(c); } catch (e) {} } }, this.turnDoneMs);
    if (t.unref) t.unref();
  }
  _still(c) { return this.map.get(c.sessionId) === c && this.status(c) === 'idle' && !(c.said && c.said.length) && !(c.turnQueue && c.turnQueue.length) && (isTurnProvider(c.provider) || !!c.proc); }
  // The board's question which files were handed over (lib/delivered.js ASK): not shown in the conversation (_emit), and no
  // turn of yours - no 「做完了」 a second time, nothing unread. -> whether it went
  askDelivered(sid, text) {
    const c = this.map.get(sid); if (!c || c.boardInternal || !this._still(c)) return false;
    c.askTurn = true; c.ask = 'wait';
    const r = this.send(sid, text);
    if (!r || !r.ok) { c.askTurn = false; c.ask = ''; return false; }
    if (!isTurnProvider(c.provider)) { c.askTurn = true; c.ask = 'wait'; }   // (_deliver may have had to start it anew: _start clears the mark)
    return true;
  }
  // A command of the board's own to an idle process (/rename): your draft, what you ran with "!" and what is unread are left
  // as they are, and its result is no reply.
  quietly(sid, text) {
    const c = this.map.get(sid); if (!c || isTurnProvider(c.provider) || !c.proc || this.status(c) !== 'idle') return false;   // a turn provider has no resident process to whisper to
    c.quiet = true; c.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n'); this._setState(c, 'busy');
    return true;
  }

  // The conversation goes on under another id: the same process, pages and settings, a transcript of its own.
  _moveTo(c, to) {
    const from = c.sessionId; if (this.map.has(to)) return;
    this.map.delete(from); c.sessionId = to; this.map.set(to, c);
    c.forkOf = c.resumeAt = c.rewinds = c.rewindAt = c.rewindTo = undefined; c.title = ''; c.lastResultAt = Date.now(); c.lastSeenAt = c.lastResultAt;   // (rewinds: ranges of the old transcript, not of the new one)
    // sent before the clear: read there, or gone with it; after: still waiting, and kept track of
    { const all = c.said || []; c.said = all.filter((x) => c.clearAt && x.at >= c.clearAt).map((x) => Object.assign(x, { from: 0 })); for (const x of all) if (!c.said.includes(x)) this._dropPics(x); }
    this._save();
    if (this.onMoved) { try { this.onMoved(from, to); } catch (e) {} }
    this._emit(c, { type: 'moved', sessionId: to });
  }

  // Ended by hand (stopped, another model, another permission mode), not by itself: not one that keeps ending, and one
  // kept running (a schedule to come) is started again at once, not minutes later - a schedule due
  // meanwhile would be missed (a one-shot one is not run when its time has passed by the time the process is back).
  _endedByHand(c) { c.wakeFails = 0; c.wokenAt = 0; }

  // Starts the process without sending anything. At most once every few minutes, and less and less often when nothing was
  // done in it since the last time (one that keeps ending).
  wake(sid, now = Date.now(), force = false) {
    const c = this.map.get(sid);
    if (!c || isTurnProvider(c.provider) || c.proc || this.isEmpty(c) || !fs.existsSync(c.cwd)) return false;   // a turn provider starts per turn, nothing to wake
    if (c._recycling && c._recycling.exitCode === null && !c._recycling.signalCode) return false;   // the old process is still there: never two on one conversation
    if (c.lastResultAt > (c.wokenAt || 0)) c.wakeFails = 0;   // worked since: not one that keeps ending
    // force: a schedule is about to fire, or this wake is the recycle's own
    // restart - the backoff must not eat that firing (review 2026-12-24)
    // a due schedule forces once, not a crash loop every minute (red-blue 2026-12-24) - after that it is an ordinary wake,
    // not a refused one (PR #60 review: ended by hand with a schedule due, it was held where an ordinary wake would start)
    if (force && c._forcedWakeAt && now - c._forcedWakeAt < 10 * 60000 && !(c.lastResultAt > c._forcedWakeAt)) force = false;
    if (force) c._forcedWakeAt = now;
    if (!force && now - (c.wokenAt || 0) < WAKE_MS * 2 ** (c.wakeFails || 0)) return false;
    c.wakeFails = c.wokenAt && !(c.lastResultAt > c.wokenAt) ? Math.min((c.wakeFails || 0) + 1, 4) : 0;   // (at most 80 minutes: a schedule waits on it - review 2026-12-02)
    c.wokenAt = now;
    try { this._start(c); } catch (e) { return false; }
    c.lastActivity = now;
    return true;
  }

  shutdown() {
    clearInterval(this.timer);
    if (this.saveOwed) this._save(); clearTimeout(this._saveAgain);   // (once more; no trying again after this)
    // waited for on Windows: the board exits right after, and an end only just begun went with it (measured 2026-12-25: what
    // does not leave by itself when its input closes ran on, 5 of 5). All of them in one go.
    const all = [], end = this.endAll ? (p) => { if (p.exitCode === null && !p.signalCode) all.push(p); } : this.killTree;
    for (const c of this.map.values()) {
      if (c.proc) end(c.proc);
      const old = c._recycling; if (old && old !== c.proc && old.exitCode === null && !old.signalCode) end(old);   // changed over just now, not gone yet (PR #60 review)
      this._stopMonitors(c, end);
    }
    if (all.length) this.endAll(all);
  }
}

module.exports = { BOARD_NOTE, DENIED, Channels, settingsMode, IDLE_MS, REVERT_WAIT_MS, contentOf, stageImages, pruneStaged, claudeEnv, trimLog, LOG_MAX_ITEMS, LOG_MAX_ITEM_CHARS, LOG_MAX_CHARS };
