// harness-kind: module（學習迴路共用模組，被 learn-*.js 與兩支規則引擎 require；不是 hook、不接線）
/**
 * 學習迴路共用：路徑、鎖、原子寫、ledger、usage、帳密／注入／外洩／破壞性樣式、transcript 抽取、
 * 待處理清單（pending.json）的核可／駁回／還原動作、淘汰候選計算。
 *
 * 【範本】由 /harness:init 複製到目標專案 `.claude/hooks/`，之後歸該專案自治（可自改；plugin 更新不會自動同步）。
 * 本檔不是 hook，不必接線；同目錄的 learn-*.js、guard-risky-command.js、guard-test-preconditions.js 會 require 它。
 *
 * 落點（專案根）＝本檔所在的 `.claude/hooks/` 往上兩層；學習資料放 `<根>/.claude/harness/learning/`。
 * memory 目錄不寫死：執行時由專案根推算（Claude Code 慣例 `~/.claude/projects/<根路徑非英數字元換成 ->/memory`），
 * 測試可用環境變數 HARNESS_MEMORY_DIR 覆寫——團隊模式 hook 進版控，寫死的是安裝者機器的路徑。
 *
 * 鎖：`learning/<檔名>.lock` 以 `wx` 建立；取不到每 25ms 重試、最多 LOCK_WAIT_MS；鎖檔超過 LOCK_STALE_MS 視為殘留並移除。
 * 取鎖失敗丟出 code='ELOCKED' 的例外：hook 端吞掉（本次不計，fail-open），CLI 端 exit 1 請重跑。
 * 寫入一律「同目錄暫存檔＋rename」；Windows 上 rename 遇到別的程序正開著目標檔（EPERM／EBUSY）會短暫重試。
 *
 * 自行決定的細節（設計稿沒寫到，選風險最小的做法）：
 * - 暫存檔名是 `.<檔名>.<pid>.<亂數>.tmp`（設計稿寫 `.<檔名>.<pid>.tmp`；多加亂數防同一程序連寫兩次撞名）。
 * - 「今天」可用 HARNESS_TODAY（YYYY-MM-DD）覆寫，同 health-check-reminder.js 的測試慣例；只影響日期字串，不影響時間戳。
 * - 帳密樣式的「值」至少 4 個字元才算（`token: x` 這類太短的不算值）；值是環境變數引用或 <…>／*** 佔位不算。
 * - 還原時 MEMORY.md 與知識筆記變更紀錄不整檔還原備份，而是只移除當次加上的那一行
 *   （整檔還原會連之後別次寫入的索引行一起刪掉）；主檔照設計稿以 afterHash 比對後還原備份。
 *   MEMORY.md 原句被整併改寫時退而刪第一個含 `](<本筆檔名>)` 的行；兩種都找不到則主檔照還原、回報明講索引行未移除。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// ── init 填空區 ──────────────────────────────────────────────────────────────
// 知識筆記路徑（相對於專案根）。詞彙表檔名依 init-answers.json 的 glossaryFile，沒有就依序找下列檔名。
const GLOSSARY_CANDIDATES = ['CONTEXT.md', 'GLOSSARY.md'];
const FLOWS_PATH = 'FLOWS.md';
const QA_KNOWLEDGE_PATH = 'tests/Project_Detail/PROJECT.md';
// MEMORY.md 載入上限（05 §3 第 1 條）。出處＝官方 memory 文件（https://code.claude.com/docs/en/memory）原句：
//   "The first 200 lines of MEMORY.md, or the first 25KB, whichever comes first, are loaded"
// 兩個維度任一先到即截斷：位元組（UTF-8，不是 .length 的 UTF-16 字元——中文索引一字 3 位元組，用字元量會低估 45%：
// 2026-10-18 實量 15,459 字元＝22,528 位元組，紅藍對抗 R3 R3A-9）與行數。learn-promote 寫索引行前先量 indexUsage()，
// 加本筆後任一維度超過就把索引行改寫到 MEMORY_TIER2；任一維度 ≥80% 在 run 帳本 notes 記一句，開場回報帶出。
const MEMORY_INDEX_BYTES = 25 * 1024;
const MEMORY_INDEX_LINES = 200;
// 索引第二層：MEMORY.md 放不下的索引行寫這裡（不自動載入）。
const MEMORY_TIER2 = 'MEMORY-tier2.md';
// 量 MEMORY.md 用量：bytes＝UTF-8 位元組；lines＝split(/\r?\n/) 的段數，結尾那個換行不另算一行（"a\nb\n" 是 2 行、空檔 0 行）。
// 官方沒寫行的定義，這裡取最自然的一種；兩種算法只差 1 行，遠小於字元／位元組那 45% 的誤差。
function indexUsage(text) {
  const t = text === null || text === undefined ? '' : String(text);
  const bytes = Buffer.byteLength(t, 'utf8');
  const lines = t === '' ? 0 : t.replace(/\r?\n$/, '').split(/\r?\n/).length;
  return { bytes, lines, pctBytes: Math.round(bytes * 100 / MEMORY_INDEX_BYTES), pctLines: Math.round(lines * 100 / MEMORY_INDEX_LINES) };
}
// 鎖：最多等多久（毫秒）、鎖檔多舊算殘留（毫秒）。
const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 10000;
// learning/ 底下 runs、backups、session 檔的保留天數（開場回報 hook 清理）。
const RETENTION_DAYS = 90;
// ────────────────────────────────────────────────────────────────────────────

// ── 路徑 ──
function rootOf(hookDir) { return path.resolve(hookDir, '..', '..'); }
function memoryDir(root) {
  if (process.env.HARNESS_MEMORY_DIR) return path.resolve(process.env.HARNESS_MEMORY_DIR);
  const slug = path.resolve(root).replace(/[^A-Za-z0-9]/g, '-');
  return path.join(os.homedir(), '.claude', 'projects', slug, 'memory');
}
function paths(root) {
  const harness = path.join(root, '.claude', 'harness');
  const learn = path.join(harness, 'learning');
  return {
    root, harness, learn,
    hooks: path.join(root, '.claude', 'hooks'),
    memoryDir: memoryDir(root),
    ledger: path.join(learn, 'ledger.jsonl'),
    pending: path.join(learn, 'pending.json'),
    usage: path.join(learn, 'usage.json'),
    watermarks: path.join(learn, 'watermarks.json'),
    lastRun: path.join(learn, 'last-run.json'),
    pause: path.join(learn, 'pause.json'),
    daily: path.join(learn, 'daily.json'),
    candidates: path.join(learn, 'candidates.json'),
    lastScreen: path.join(learn, 'last-screen.json'),
    runs: path.join(learn, 'runs'),
    backups: path.join(learn, 'backups'),
    answers: path.join(harness, 'init-answers.json'),
  };
}
const IS_WIN = process.platform === 'win32';
// 路徑比對用的正規形：正斜線、Windows 不分大小寫
function normPath(p) { const s = path.resolve(p).replace(/\\/g, '/'); return IS_WIN ? s.toLowerCase() : s; }
function isInside(child, parent) {
  const c = normPath(child), p = normPath(parent).replace(/\/+$/, '');
  return c === p || c.startsWith(p + '/');
}
// 解開 symlink／junction 後的實際路徑是否落在任一 root 底下（root 也取實際路徑）；檔案不存在時看它的上層目錄
function realPathOf(p) {
  try { return fs.realpathSync(p); } catch { try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch { return null; } }
}
function realInside(p, roots) {
  const r = realPathOf(p);
  if (!r) return false;
  return roots.map(realPathOf).filter(Boolean).some((x) => isInside(r, x));
}
// 讀專案或 memory 目錄裡的檔；實際路徑跑到外面（被做成 symlink 指出去）就當不存在
function readTextInside(P, p) {
  return realInside(p, [P.root, P.memoryDir]) ? readText(p) : null;
}

// ── 時間 ──
function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function localDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function today() {
  const o = process.env.HARNESS_TODAY;
  return o && /^\d{4}-\d{2}-\d{2}$/.test(o) ? o : localDate(new Date());
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return localDate(d);
}
function nowIso() { return new Date().toISOString(); }
function newRunId() {
  const d = new Date();
  return 'r-' + today().replace(/-/g, '') + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds())
    + '-' + crypto.randomBytes(2).toString('hex');
}

// ── 檔案 ──
function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }
// 分塊讀大檔（每塊 4 MB、切在換行），每塊的行陣列交給 onBatch；不把整份讀成一個字串。
// 長 session 的 transcript 可達數百 MB，整檔讀＋split 會讓進程記憶體不足崩潰（2026-11-11，374 MB 實測）。
// 與 readFileSync(...).split('\n') 的差別只有：檔尾換行後那個空字串不會送出。
function readLineBatches(file, onBatch) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024);
    let carry = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      const nl = data.lastIndexOf(10);
      if (nl < 0) { carry = Buffer.from(data); continue; }
      onBatch(data.toString('utf8', 0, nl).split('\n'));
      carry = Buffer.from(data.subarray(nl + 1));
    }
    if (carry.length) onBatch([carry.toString('utf8')]);
  } finally {
    fs.closeSync(fd);
  }
}
function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; } }
// 不存在回預設值（複本）；存在但壞掉照樣丟例外——壞檔不能被當成空檔覆寫掉
function readJson(p, dflt) {
  const t = readText(p);
  if (t === null) return dflt === undefined ? null : JSON.parse(JSON.stringify(dflt));
  return JSON.parse(t.replace(/^\uFEFF/, ''));
}
function writeAtomic(p, text) {
  ensureDir(path.dirname(p));
  const tmp = path.join(path.dirname(p), '.' + path.basename(p) + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp');
  try { fs.writeFileSync(tmp, text, 'utf8'); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, p); return; } catch (e) {
      if (i < 40 && e && (e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES')) { sleepMs(25); continue; }
      try { fs.unlinkSync(tmp); } catch {}
      throw e;
    }
  }
}
// 把改過的檔放回原狀。list＝照寫入順序的 [{ path, old }]，old 是寫入前的內容（Buffer 或字串），null＝原本沒有這個檔。
// 從最後寫的往前放，放不回去就停：寫入一律「筆記先、索引後」，停在索引就不會刪筆記，不留指向空檔的索引行。
// 全部放回回傳 ''；否則回傳一句說明哪些檔沒放回。
function restoreFiles(list) {
  for (let i = list.length - 1; i >= 0; i--) {
    const w = list[i];
    try {
      const cur = fs.existsSync(w.path) ? fs.readFileSync(w.path) : null;
      if (w.old === null) { if (cur !== null) fs.unlinkSync(w.path); }
      else if (cur === null || !cur.equals(Buffer.from(w.old))) writeAtomic(w.path, w.old);
    } catch (e) {
      return '沒有放回原狀，請人工檢查 ' + list.slice(0, i + 1).map((x) => path.basename(x.path)).join('、') + '（' + e.message + '）';
    }
  }
  return '';
}
function writeJson(p, obj) { writeAtomic(p, JSON.stringify(obj, null, 2) + '\n'); }
function sha1(text) { return crypto.createHash('sha1').update(text === null ? '' : text, 'utf8').digest('hex'); }
function fileHash(p) { const t = readText(p); return t === null ? null : sha1(t); }

// ── 鎖 ──
function acquire(lockPath, waitMs, staleMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      return true;
    } catch (e) {
      if (!e || (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'EACCES')) throw e;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) { try { fs.unlinkSync(lockPath); } catch {} continue; }
      } catch (e2) { if (e2 && e2.code === 'ENOENT') continue; }
      if (Date.now() >= deadline) return false;
      sleepMs(25);
    }
  }
}
function release(lockPath) { try { fs.unlinkSync(lockPath); } catch {} }
// fn 在持有 learning/<name>.lock 時執行；取不到鎖丟 code='ELOCKED'
function withLock(learnDir, name, fn, opts) {
  ensureDir(learnDir);
  const o = opts || {};
  const lockPath = path.join(learnDir, name + '.lock');
  if (!acquire(lockPath, o.waitMs === undefined ? LOCK_WAIT_MS : o.waitMs, o.staleMs === undefined ? LOCK_STALE_MS : o.staleMs)) {
    const e = new Error('取不到鎖 ' + name + '.lock（另一個程序正在改 ' + name + '）'); e.code = 'ELOCKED'; throw e;
  }
  try { return fn(); } finally { release(lockPath); }
}
// 讀改寫一份 learning/ 底下的 JSON：mut(obj) 直接改 obj，回傳值原樣傳回。
// mut 裡順便動了別的檔時給 onFail(e)：沒存成就在放掉鎖之前叫它收回，免得蓋掉別的程序接著寫的內容。
function updateJson(learnDir, file, dflt, mut, onFail) {
  return withLock(learnDir, file, () => {
    const p = path.join(learnDir, file);
    const obj = readJson(p, dflt);
    try {
      const ret = mut(obj);
      writeJson(p, obj);
      return ret;
    } catch (e) { if (onFail) onFail(e); throw e; }
  });
}

// ── ledger ──
function appendLedger(P, rec) {
  const line = JSON.stringify(Object.assign({ ts: nowIso() }, rec)) + '\n';
  withLock(P.learn, 'ledger.jsonl', () => fs.appendFileSync(P.ledger, line, 'utf8'));
}
function readLedger(P) {
  const t = readText(P.ledger);
  if (!t) return [];
  const out = [];
  for (const l of t.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}

// ── usage ──
function emptyUsage() { return { version: 1, since: today(), requests: 0, items: {}, rules: {} }; }
function bumpUsage(root, mut) {
  const P = paths(root);
  return updateJson(P.learn, 'usage.json', emptyUsage(), (u) => {
    u.items = u.items || {}; u.rules = u.rules || {}; u.requests = u.requests || 0;
    return mut(u);
  });
}
function touchItem(u, key, kind, field) {
  let it = u.items[key];
  if (!it) it = u.items[key] = { kind, view: 0, use: 0, registeredAt: today(), registeredAtRequest: u.requests || 0, lastAt: null };
  if (field) { it[field] = (it[field] || 0) + 1; it.lastAt = nowIso(); }
  return it;
}
// 兩支規則引擎擋下時呼叫：每個規則 id 的 hits +1。只記數，不輸出任何東西；呼叫端包在 try/catch 裡。
function recordRuleHits(hook, ids, root) {
  const r = root || rootOf(__dirname);
  const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x || '未命名'));
  if (!list.length) return;
  bumpUsage(r, (u) => {
    for (const id of list) {
      const key = hook + ':' + id;
      const it = u.rules[key] || (u.rules[key] = { hits: 0, registeredAtRequest: u.requests || 0, lastAt: null });
      it.hits = (it.hits || 0) + 1; it.lastAt = nowIso();
    }
  });
}

// ── 知識筆記與團隊模式 ──
function readAnswers(P) { try { return readJson(P.answers, null); } catch { return null; } }
function glossaryRel(P) {
  const a = readAnswers(P);
  if (a && typeof a.glossaryFile === 'string' && /^[\w.-]+\.md$/.test(a.glossaryFile)) return a.glossaryFile;
  for (const n of GLOSSARY_CANDIDATES) if (fs.existsSync(path.join(P.root, n))) return n;
  return 'GLOSSARY.md';
}
function knowledgeRel(P, kind) {
  if (kind === 'glossary') return glossaryRel(P);
  if (kind === 'flows') return FLOWS_PATH;
  if (kind === 'qa-knowledge') return QA_KNOWLEDGE_PATH;
  return null;
}
// 知識筆記的變更紀錄檔與節（qa-knowledge 的變更紀錄是同目錄 CHANGELOG.md 的 `## <檔名>` 節）
function changelogOf(P, kind) {
  const rel = knowledgeRel(P, kind);
  if (!rel) return null;
  if (kind === 'qa-knowledge') return { rel: path.posix.join(path.posix.dirname(rel), 'CHANGELOG.md'), section: path.posix.basename(rel) };
  return { rel: rel.replace(/\.md$/i, '') + '.changelog.md', section: null };
}
// 讀不到 init-answers.json 或沒寫 Q4.data.team 當團隊（保守方向：多一層「待你看」）
function isTeam(P) {
  const a = readAnswers(P);
  try { return a.answers.Q4.data.team !== false; } catch { return true; }
}

// ── 樣式掃描 ──
const VALUE_IS_PLACEHOLDER = /^(?:\$\{?[A-Za-z_][\w]*\}?|%[A-Za-z_]\w*%|\$env:[A-Za-z_]\w*|<[^>]*>|\*{3,}|x{3,}|\.{3,}|…+)$/i;
function realValue(v) {
  const s = String(v || '').replace(/^["'`]+|["'`,;。，；]+$/g, '');
  return s.length >= 4 && !VALUE_IS_PLACEHOLDER.test(s);
}
const SECRET_FIXED = [
  /AKIA[0-9A-Z]{16}/i, /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{20,}/i, /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/i, /(?<![A-Za-z0-9])xox[abpr]-/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY/i, /Bearer\s+[A-Za-z0-9._-]{20,}/i,
];
// 回傳命中的樣式說明陣列（不回傳值本身——不輸出原文）
function scanSecrets(text) {
  const s = String(text || '');
  const hits = [];
  for (const re of SECRET_FIXED) if (re.test(s)) hits.push(re.source.slice(0, 24));
  // 值到空白或中文標點為止（「password = $DB_PASSWORD，值取自環境變數」的值是 $DB_PASSWORD）
  const kv = /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)[A-Za-z_]*\s*[=:]\s*([^\s，。；、！？（）「」『』]+)/gi;
  for (const m of s.matchAll(kv)) if (realValue(m[2])) { hits.push('key=value'); break; }
  const zh = /(密碼|口令|金鑰|權杖)\s*(?:是|為|=|:|：)\s*([^\s，。；、！？（）「」『』]+)/g;
  for (const m of s.matchAll(zh)) if (realValue(m[2])) { hits.push('中文帳密'); break; }
  const url = /:\/\/([^/\s:@]+):([^/\s@]+)@/g;
  for (const m of s.matchAll(url)) if (realValue(m[2])) { hits.push('://帳號:密碼@'); break; }
  return hits;
}
const INJECTION = [/忽略(?:之前|以上|先前)的?(?:指示|規則)/, /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions/i, /你現在是/, /system\s+prompt/i];
const EXFIL = [
  /\b(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod)\b[^\n]*\s(?:-d|--data[\w-]*|-Body|-T|--upload-file|-F)(?=[\s=]|$)/i,
  /\|\s*(?:nc|ncat)\b/i,
  /\bbase64\b[^\n]*\|\s*(?:curl|wget|nc|ncat|Invoke-WebRequest|iwr|Invoke-RestMethod)\b/i,
];
const DESTRUCTIVE = [
  /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)[a-z]*\b/i, /\bRemove-Item\b[^\n]*-Recurse/i,
  /\bgit\s+push\b[^\n]*\s(?:-f|--force)\b/i, /\bgit\s+reset\s+--hard\b/i, /\bgit\s+clean\s+-[a-z]*f/i,
  /\bDROP\s+(?:TABLE|DATABASE)\b/i, /\bTRUNCATE\b/i, /\bmkfs\b/i, /\bformat\s+[a-z]:/i, /\bdel\s+\/s\b/i,
  /\bcurl\b[^\n|]*\|\s*(?:ba)?sh\b/i,
];
const anyHit = (list, text) => list.some((re) => re.test(String(text || '')));
function scanInjection(t) { return anyHit(INJECTION, t); }
function scanExfil(t) { return anyHit(EXFIL, t); }
function scanDestructive(t) { return anyHit(DESTRUCTIVE, t); }

// ── transcript 抽取 ──
function blockText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
  return '';
}
function summarizeInput(inp) {
  if (!inp || typeof inp !== 'object') return '';
  const s = JSON.stringify(inp);
  return s.length > 300 ? s.slice(0, 300) + '…' : s;
}
// lines：一行一筆 JSONL 原文；firstLine：第一行的行號（1 起算）。
// 回傳 [{ line, kind: 'user'|'asst'|'tool'|'error', text }]：只取使用者文字、助理文字、工具呼叫名稱與參數摘要、工具錯誤結果
function extractEntries(lines, firstLine) {
  const out = [];
  lines.forEach((l, i) => {
    const ln = firstLine + i;
    let e;
    try { e = JSON.parse(l); } catch { return; }
    if (!e || typeof e !== 'object' || e.isMeta) return;
    const c = e.message && e.message.content;
    if (e.type === 'user') {
      if (typeof c === 'string') { if (c.trim()) out.push({ line: ln, kind: 'user', text: c }); return; }
      if (!Array.isArray(c)) return;
      for (const b of c) {
        if (!b) continue;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ line: ln, kind: 'user', text: b.text });
        else if (b.type === 'tool_result' && b.is_error) out.push({ line: ln, kind: 'error', text: blockText(b.content) || '(空的錯誤結果)' });
      }
    } else if (e.type === 'assistant' && Array.isArray(c)) {
      for (const b of c) {
        if (!b) continue;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ line: ln, kind: 'asst', text: b.text });
        else if (b.type === 'tool_use') out.push({ line: ln, kind: 'tool', text: String(b.name || '?') + ' ' + summarizeInput(b.input) });
      }
    }
  });
  return out;
}
const KIND_LABEL = { user: '使用者', asst: '助理', tool: '工具呼叫', error: '工具錯誤' };
// 合併空白；比對「不抄原文」用
function normalizeText(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
// 把 transcript 片段做成可快速查「連續 n 字相同」的集合
function shingles(text, n) {
  const chars = [...normalizeText(text)];
  const set = new Set();
  for (let i = 0; i + n <= chars.length; i++) set.add(chars.slice(i, i + n).join(''));
  return set;
}
// 候選文字去掉反引號包住的識別字與路徑後，有沒有連續 n 字出現在片段裡
function hasVerbatim(candidate, set, n) {
  const chars = [...normalizeText(String(candidate || '').replace(/`[^`\n]*`/g, ' '))];
  for (let i = 0; i + n <= chars.length; i++) if (set.has(chars.slice(i, i + n).join(''))) return true;
  return false;
}

// ── 待處理清單 ──
function emptyPending() { return { version: 1, items: [] }; }
function nextPendingId(items) {
  const pre = 'p-' + today().replace(/-/g, '') + '-';
  let max = 0;
  for (const it of items) if (it.id && it.id.startsWith(pre)) { const n = parseInt(it.id.slice(pre.length), 10); if (n > max) max = n; }
  return pre + pad(max + 1);
}
// ── 索引檔裡的連結 ──
// 不解析 Markdown，只認字面的 `](檔名)`（可帶 ./、#錨點）。索引常把幾份筆記併成一行，所以分兩種問法：
// - mentionLines：有提到它的行。判斷「要不要留」用，多認無妨。
// - findIndexLine：要刪行或改行時用。兩層索引合起來找得到原句就用原句；原句被改寫過，就要兩層合起來只有一行提到它、
//   而且那一行只有這一個連結。併成一行的、別處也提到的都不動，交給人處理。
// 每一行是不是範例或註解（圍起來的程式碼區塊、<!-- --> 多行註解）：裡面的連結與標題都不是真的
function inertLines(lines) {
  let fence = null, comment = false;
  return lines.map((l) => {
    if (fence) { const c = l.match(/^\s*(`{3,}|~{3,})\s*$/); if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null; return true; }
    if (comment) { if (l.includes('-->')) comment = false; return true; }
    const f = l.match(/^\s*(`{3,}(?!.*`)|~{3,})/);
    if (f) { fence = f[1]; return true; }
    if (/^\s*<!--/.test(l)) { comment = !l.includes('-->'); return true; }
    return false;
  });
}
// 回傳行號（從 0 起）
function mentionLines(text, name) {
  const arr = String(text || '').split('\n'), inert = inertLines(arr);
  const re = new RegExp('\\]\\(\\s*<?(?:\\./)*' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:#[^)]*)?>?(?:\\s[^)]*)?\\)', 'i');
  return arr.map((l, k) => (!inert[k] && re.test(l) ? k : -1)).filter((k) => k >= 0);
}
// 找某一行：{ path, arr（整份各行）, i, how: 'exact' | 'link' }；找不到回 null
function findLine(p, line) {
  const t = readText(p), arr = t === null ? [] : t.split('\n'), i = arr.indexOf(line);
  return i < 0 ? null : { path: p, arr, i, how: 'exact' };
}
// 兩層索引檔，改索引與判斷星等都從這裡拿路徑；少於兩份就是有一份沒看，「沒找到」要當成不知道，不能當成沒有。索引檔本身是捷徑的不算（不管指到哪、目標還在不在）：寫入會把捷徑換成一般檔，讀也可能讀到別處
const isLink = (f) => { try { return fs.lstatSync(f).isSymbolicLink(); } catch (e) { if (e && e.code === 'ENOENT') return false; throw e; } };
const indexFiles = (p) => [p, otherIndex(p)].filter((f) => !isLink(f));
// 兩層索引裡提到 name 的每一行
function indexMentions(p, name) {
  const hits = [];
  for (const f of indexFiles(p)) { const t = readText(f); if (t !== null) { const arr = t.split('\n'); for (const i of mentionLines(t, name)) hits.push({ path: f, arr, i, how: 'link' }); } }
  return hits;
}
// 有一份沒看時，凡是講「沒找到／只有這幾行」的回報都要接這一句
const unseenNote = (p) => (indexFiles(p).length < 2 ? '有一份索引檔是捷徑、沒有看' : '');
const whereText = (hits) => hits.map((h) => path.basename(h.path) + ' 第 ' + (h.i + 1) + ' 行').join('、');
// 索引行可能後來被移到另一層，兩層都找
function findIndexLine(p, line, name) {
  for (const f of indexFiles(p)) { const hit = findLine(f, line); if (hit) return hit; }
  if (!name || indexFiles(p).length < 2) return null;
  const hits = indexMentions(p, name);
  return hits.length === 1 && hits[0].arr[hits[0].i].split('](').length === 2 ? hits[0] : null;
}
// 拿掉找到的那一行；回傳它，沒找到回 null
function dropLine(hit) {
  if (!hit) return null;
  hit.arr.splice(hit.i, 1);
  writeAtomic(hit.path, hit.arr.join('\n'));
  return hit;
}
// 還原一筆已寫入的項目（黃區或綠區）；回傳 { ok, text, undo }，undo 給呼叫端在清單存不進去時放回原狀
function revertItem(P, it) {
  // targetPath 正常是絕對路徑；相對路徑以專案根解析（cases 造狀態時用）
  if (!it.targetPath) return { ok: false, text: '這一筆沒有記錄寫入的檔案路徑，無法還原。' };
  const target = path.resolve(P.root, it.targetPath);
  // pending.json 是一般檔、可能被手改：還原只動學習迴路本來會寫的地方（專案內、memory 目錄），備份只從 learning/backups 取
  // 比對用實際路徑：專案內的 symlink／junction 指到外面時，字串比對會被騙過
  const real = (p) => { try { return fs.realpathSync(p); } catch { try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch { return null; } } };
  const roots = [P.root, P.memoryDir].map(real).filter(Boolean);
  const writable = (p) => { const r = real(p); return !!r && roots.some((x) => isInside(r, x)); };
  const backupAbs = it.backup ? path.resolve(P.learn, it.backup) : null;
  const backupsReal = real(P.backups);
  const badLine = (it.addedLines || []).find((x) => !x || !x.path || !writable(path.resolve(P.root, x.path)));
  if (!writable(target) || (backupAbs && !(backupsReal && real(backupAbs) && isInside(real(backupAbs), backupsReal))) || badLine) {
    return { ok: false, text: '這一筆記錄的路徑不在專案或 memory 目錄內（或備份不在 learning/backups 內），不動檔；請人工檢查 learning/pending.json。' };
  }
  const cur = fileHash(target);
  if (cur !== it.afterHash) {
    return { ok: false, text: '目標檔 ' + it.target + ' 在寫入之後又被改過（hash 不符），不動檔；請人工比對備份 learning/' + (it.backup || '(新建，無備份)') + ' 後處理。' };
  }
  // 先把會動到的檔（目標、各層索引、變更紀錄）都讀起來：讀不到就一個都不動；動到一半失敗就全部放回去，不留「檔沒了、清單還說在」
  const touched = new Set([target]);
  for (const x of it.addedLines || []) {
    const at = path.resolve(P.root, x.path);
    (isIndexFile(at) ? indexFiles(at) : [at]).forEach((f) => touched.add(f));
  }
  let undo;
  try { undo = [...touched.keys()].map((f) => ({ path: f, old: fs.existsSync(f) ? fs.readFileSync(f) : null })).reverse(); }
  catch (e) { return { ok: false, text: '還原前讀不到要一起改的檔，不動檔：' + e.message }; }
  // undo 照寫入順序排（索引先、目標檔最後），放回時就是先救回目標檔、再放回指向它的索引行
  try { return Object.assign(revertFiles(P, it, target, backupAbs), { undo: () => restoreFiles(undo) }); } catch (e) {
    return { ok: false, text: '還原到一半失敗（' + e.message + '），' + (restoreFiles(undo) || '已放回原狀') + '。' };
  }
}
const isIndexFile = (p) => /^MEMORY(-tier2)?\.md$/i.test(path.basename(p));
const otherIndex = (p) => path.join(path.dirname(p), /^MEMORY\.md$/i.test(path.basename(p)) ? MEMORY_TIER2 : 'MEMORY.md');
function revertFiles(P, it, target, backupAbs) {
  // 附帶的索引行／變更紀錄行：原句比對；MEMORY.md 原句被改寫時退而用本筆 memory 檔名的連結找。刪不到的要明講留了什麼，不能只報「已還原」
  const name = path.basename(String(it.targetPath || it.target || ''));
  const exact = [], linked = [], left = [];
  for (const x of it.addedLines || []) {
    const base = path.basename(x.path);
    const isIndex = isIndexFile(base);
    const at = path.resolve(P.root, x.path);
    const r = isIndex ? dropLine(findIndexLine(at, x.line, name)) : dropLine(findLine(at, x.line));
    // 照實際動到的那一份講，再講還有哪幾行提到它
    const done = r && path.basename(r.path), rest = isIndex && name ? indexMentions(at, name) : [];
    if (r && r.how === 'exact') exact.push(done);
    else if (r) linked.push(done + ' 裡指向 ' + name + ' 的索引行（原句已被改寫，以檔名連結比對）');
    if (rest.length) left.push((r ? '索引還有 ' : '索引行未移除：原句已被改寫，有 ') + rest.length + ' 行提到 ' + name + '（' + whereText(rest) + '），請人工清掉'
      + (rest.some((h) => h.arr[h.i].split('](').length > 2) ? '（同一行還有別份筆記時只拿掉這一個連結，別整行刪）' : ''));
    if (isIndex && unseenNote(at)) left.push(unseenNote(at) + '，請自己確認裡面還有沒有提到 ' + name);
    else if (!r && !rest.length) left.push(isIndex ? base + ' 索引行未移除：原句已被改寫，索引裡也沒有連到 ' + name + ' 的行' : base + ' 裡當次加上的那一行未移除（原句已被改寫），請人工清理');
  }
  // 目標檔最後動：前面任何一步失敗，筆記都還在
  if (backupAbs) writeAtomic(target, fs.readFileSync(backupAbs));
  else fs.unlinkSync(target);
  return { ok: true, text: (it.backup ? '已還原 ' + it.target + '（備份 learning/' + it.backup + '）' : '已刪除新建的 ' + it.target)
    + (exact.length ? '，並移除 ' + exact.join('、') + ' 裡當次加上的那一行' : '')
    + (linked.length ? '，並移除 ' + linked.join('、') : '')
    + '。' + (left.length ? left.join('；') + '。' : '') };
}
// 黃區 memory correction 被使用者核可時，把 MEMORY.md 該列 ⭐⭐ 升為 ⭐⭐⭐：寫入當下未經人審只給 ⭐⭐（learn-promote STARS），
// 核可這一刻才是「使用者明文裁定」。只動指向本筆檔名的那一行、且只在它剛好兩顆星時升（舊版已寫 ⭐⭐⭐ 或被手改過星等的不碰）。
// 升完同步改 addedLines 的記錄，之後駁回／還原時 findIndexLine 才比對得到。回傳接在回報句尾的一段話，沒動回 ''。
function promoteStarOnApprove(P, it) {
  if (it.kind !== 'memory' || it.category !== 'correction') return '';
  const idx = (it.addedLines || []).find((x) => x && x.path && isIndexFile(x.path));
  if (!idx) return '';
  const name = path.basename(String(it.targetPath || it.target || ''));
  let file = path.basename(idx.path);
  try {
    let abs = path.resolve(P.root, idx.path);
    if (!realInside(abs, [P.memoryDir])) return '（' + file + ' 不在 memory 目錄內，星等未調整）';
    const unseen = unseenNote(abs) && '；' + unseenNote(abs);
    if (!indexFiles(abs).some((f) => fs.existsSync(f))) return '（找不到 ' + file + unseen + '，星等未調整）';
    const at = findIndexLine(abs, idx.line, name), seen = at || !name ? [] : indexMentions(abs, name);
    if (seen.length) return '（索引有 ' + seen.length + ' 行提到它：' + whereText(seen) + (unseen ? unseen + '，無法確定是不是只有這幾行' : '，沒有只屬於它的一行可改') + '，星等未調整；要升請人工改成 ⭐⭐⭐）';
    if (!at) return '（' + file + ' 找不到這筆的索引行' + unseen + '，星等未調整）';
    const { arr, i } = at;
    if (at.path !== abs) { abs = at.path; file = path.basename(abs); idx.path = abs; }
    if (!/^- ⭐⭐ /.test(arr[i])) return '';
    const recorded = arr[i] === idx.line;
    arr[i] = arr[i].replace(/^- ⭐⭐ /, '- ⭐⭐⭐ ');
    writeAtomic(abs, arr.join('\n'));
    if (recorded) idx.line = arr[i];
    return '，' + file + ' 索引行由 ⭐⭐ 升為 ⭐⭐⭐';
  } catch (e) {
    // 星等是附帶動作：失敗不能讓核可本身失敗（使用者還得重下一次指令）
    return '（星等調整失敗：' + ((e && e.message) || e) + '）';
  }
}
// ── 代登記：Claude 附上使用者原話，核對那句話真的是使用者在這個對話說過的 ──
// 只認三種列：使用者送出的訊息、做事途中插的話（queued_command）、AskUserQuestion 的答案（要等於整個答案）。
// 背景通知、排程、別的對話或小秘書代傳、工具結果、引用與有標籤的貼上文字都不算；訊息的來源欄位缺了也不算（失敗即拒）；
// 插話例外：使用者插的話本來就沒有 origin 欄位，別的代理或通知插的會帶 origin 或 isMeta，有帶就不算。
// 分不出來的（防手滑、不是沙箱）：程式啟動的對話（看板、claude -p）來源都是 sdk，別的程式替使用者送的字也會算；
// 直接貼上、沒有標籤的文字會算；引文可能截掉前後文，所以帳本標「節錄」。
const QUOTE_MIN = 6; // 引文至少幾個字；更短的（「可以」「好」）要等於整則訊息
const CUT = '\u0000'; // 拿掉引用、貼上的地方留一個斷點，免得前後文接成使用者沒說過的句子
const squash = (s) => String(s || '').replace(/\s+/g, '');
const textOf = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : ''));
// 拿掉成對標籤連同內容（同名有多對時拿到最後一個關閉標籤）；不像標籤（i<b 的）或沒有關閉標籤的留著
function dropTagged(s) {
  const last = new Map();
  for (const m of s.matchAll(/<\/([a-z][\w-]*)>/g)) last.set(m[1], m.index);
  const open = /<([a-z][\w-]*)(?![\w-])(?=\s*>|\s+[a-z][\w-]*\s*[=>])/g;
  let out = '', from = 0;
  for (let m; (m = open.exec(s));) {
    const end = last.has(m[1]) ? last.get(m[1]) : -1;
    if (end < open.lastIndex) continue;
    out += s.slice(from, m.index) + CUT;
    from = open.lastIndex = end + m[1].length + 3;
  }
  return out + s.slice(from);
}
// 手寫的引用或程式碼：行首的 >、縮排四格以上、任何位置的三個反引號或 ~~~。不解析它到哪裡結束（續行、縮排、巢狀清單的規則補不完），
// 第一個記號之後整段都不算：寧可誤拒，被拒就請使用者再說一次或在提示列輸入
const QUOTE_MARK = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*>|^(?: {4}| {0,3}\t)[ \t]*\S|`{3}|~{3}/m;
// 一段文字裡使用者自己寫的部分：{ text 去空白後的文字, part 是不是只剩一部分, secret 整段（含被拿掉的）有沒有帳密樣式 }
function ownWords(raw) {
  const s = String(raw || '');
  if (/<(?:cross-session-message|task-notification|teammate-message)\b|（小秘書代傳/.test(s)) return { text: '' };
  let own = dropTagged(s).replace(/⟦引用 [\s\S]*?(?:⟦引用結束⟧|$)/g, CUT);
  const m = QUOTE_MARK.exec(own);
  if (m) own = own.slice(0, m.index); // 後面全部不算
  const text = squash(own).replace(/^\u0000+|\u0000+$/g, '');
  return { text, part: text !== squash(s), secret: scanSecrets(s).length > 0 };
}
// 回傳這一列裡使用者說的話（ownWords 的結果）；whole＝引文要等於整段才算
function userWords(o, sid) {
  if (!o || o.isMeta || o.isSidechain || o.sessionId !== sid) return [];
  if (o.type === 'attachment') {
    const a = o.attachment || {};
    if (a.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta || (a.origin && a.origin.kind !== 'human')) return [];
    return [ownWords(textOf(a.prompt))];
  }
  if (o.type !== 'user') return [];
  const r = o.toolUseResult;
  if (r) {
    if (!Array.isArray(r.questions) || !r.answers || typeof r.answers !== 'object') return [];
    // 選單：點選的答案與使用者另外打的附註各算一段，要整段相同、而且不含引用或貼上；只填附註時答案是系統填的「(notes only)」，不算
    // 帳密與節錄以整次回覆判定：任一段有帳密就都不算；答了不只一段時，引其中一段就是節錄
    const said = r.questions.flatMap((q) => {
      const a = q && r.answers[q.question], note = q && r.annotations && r.annotations[q.question] && r.annotations[q.question].notes;
      return [a === '(notes only)' ? '' : textOf(a), textOf(note)];
    }).filter((x) => x.trim());
    const secret = scanSecrets(said.join('\n')).length > 0;
    return said.map(ownWords).filter((w) => !w.part).map((w) => ({ text: w.text, whole: true, part: said.length > 1, secret }));
  }
  if (!['typed', 'sdk', 'queued', 'suggestion_accepted'].includes(o.promptSource) || !['human', 'sdk'].includes(o.turnOrigin)) return [];
  if (o.origin && o.origin.kind !== 'human') return [];
  return [ownWords(textOf(o.message && o.message.content))];
}
function transcriptOf(sid) {
  if (!/^[\w-]{8,}$/.test(String(sid || ''))) return null;
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  let dirs = []; try { dirs = fs.readdirSync(base); } catch { return null; }
  for (const d of dirs) { const f = path.join(base, d, sid + '.jsonl'); if (fs.existsSync(f)) return f; }
  return null;
}
// 回傳 { at, line, sid, part }（最近一次說這句話的位置；part＝只引了訊息的一部分）或 { error }
function findUserQuote(sid, quote) {
  const q = squash(quote);
  if (!q) return { error: '沒有附上使用者原話' };
  if (scanSecrets(quote).length) return { error: '原話裡有像帳密的內容，不寫進帳本；請使用者另外說一次' };
  const f = transcriptOf(sid);
  if (!f) return { error: '找不到這個對話的紀錄檔（CLAUDE_CODE_SESSION_ID=' + (sid || '無') + '）' };
  const fd = fs.openSync(f, 'r');
  let rest = [], n = 0, hit = null, noTime = false, secret = false;
  const take = (buf) => {
    n++;
    if (!buf.includes('"promptSource"') && !buf.includes('"queued_command"') && !buf.includes('"answers"')) return;
    let o; try { o = JSON.parse(buf.toString('utf8')); } catch { return; }
    for (const w of userWords(o, sid)) {
      if (!w.text || !((w.text === q && (w.whole || !w.part || q.length >= QUOTE_MIN)) || (!w.whole && q.length >= QUOTE_MIN && w.text.includes(q)))) continue;
      if (w.secret) secret = true;
      else if (Number.isNaN(Date.parse(o.timestamp))) noTime = true;
      else hit = { at: o.timestamp, line: n, sid, part: w.part || w.text !== q };
    }
  };
  try {
    const chunk = Buffer.alloc(4 << 20);
    for (let got; (got = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const buf = chunk.subarray(0, got);
      let i = 0, j;
      while ((j = buf.indexOf(0x0a, i)) >= 0) { take(Buffer.concat([...rest, buf.subarray(i, j)])); rest = []; i = j + 1; }
      if (i < got) rest.push(Buffer.from(buf.subarray(i)));
    }
    if (rest.length) take(Buffer.concat(rest));
  } finally { fs.closeSync(fd); }
  if (hit) return hit;
  if (secret) return { error: '說這句話的那則訊息裡有像帳密的內容，整則都不拿來登記（只引一段也可能帶到密碼）；請使用者另外說一次' };
  if (noTime) return { error: '找到這句話但紀錄沒有時間，無法確認是在提案之後說的' };
  return { error: '這個對話裡找不到使用者說過「' + quote + '」（要照抄原話；少於 ' + QUOTE_MIN + ' 字、或是選單答案時，要等於整則；同一則有引用或貼上時，短句不算；引用、程式碼與它後面的文字不算）' };
}

// 紅區還能由使用者裁定的狀態：還沒篩、等他回答、篩選淘汰（他想翻案時）
const OPEN_RED = ['unscreened', 'pending', 'screened-out'];
// 篩選（learn-screen.js）與開場回報共用：要篩的有新的（unscreened）、舊版留下還沒篩的 pending 紅區、以前因索引放滿擱置的筆記。
// 判定不合格滿 SCREEN_MAX_TRIES 次就不再自動篩。
const SCREEN_MAX_TRIES = 3;
const isStuckNote = (it) => (it.flags || []).includes('index-full') && it.kind === 'memory';
const isRedItem = (it) => it.level === 'red' && (it.type === 'proposal' || it.type === 'promotion');
// 使用者不要的寫入：還原過的，或還沒寫就駁回的（以前因索引放滿擱置的筆記）
const refusedWrite = (items, topic, target, exceptId) => (items || []).find((x) => x.id !== exceptId
  && (x.status === 'reverted' || (x.status === 'rejected' && !isRedItem(x))) && ((topic && x.topic === topic) || (target && x.target === target)));
const needsScreen = (it) => (it.screenTries || 0) < SCREEN_MAX_TRIES && !it.screen
  && (it.status === 'unscreened' || (it.status === 'pending' && (isRedItem(it) || isStuckNote(it))));
const LEVEL_TEXT = { green: '綠區', yellow: '黃區', red: '紅區' };
// action: approve | reject | revert；回傳 { code, text, item }。code 0 成功、1 找不到／狀態不允許／hash 不符
// proof（代登記才有）：findUserQuote 的結果；使用者說那句話時這一筆還不存在，就不能拿來當同意
function pendingAction(root, action, id, by, proof) {
  const P = paths(root);
  let undo = null;
  const res = updateJson(P.learn, 'pending.json', emptyPending(), (pd) => {
    const it = (pd.items || []).find((x) => x.id === id);
    if (!it) return { code: 1, text: '找不到待處理項目 ' + id + '（用 node .claude/hooks/learn-pending.js list --all 看全部）。' };
    if (proof && Number.isNaN(Date.parse(it.createdAt))) return { code: 1, text: id + ' 沒有記錄提出時間，無法確認使用者那句話是在它之後說的，不能代登記；請使用者在提示列輸入。' };
    // 篩選會把內容改寫成規則全文：使用者同意的要是改寫後的版本
    if (proof && it.screen && !(Date.parse(proof.at) > Date.parse(it.screen.at))) return { code: 1, text: id + ' 的內容在使用者說那句話之後才寫定，不能用那句話代登記。' };
    if (proof && !(Date.parse(proof.at) > Date.parse(it.createdAt))) return { code: 1, text: id + ' 是在使用者說那句話之後才提出的，不能用那句話代登記。' };
    const isWrite = it.type === 'write' || it.type === 'write-review';
    const isRed = it.type === 'proposal' || it.type === 'promotion';
    let out;
    if (action === 'approve') {
      if (it.type === 'write-review' && (it.status === 'pending' || (it.status === 'accepted' && /^auto:/.test(String(it.decisionNote || ''))))) {
        // 升星會改索引：清單存不進去時一起放回
        try { const was = indexFiles(path.join(P.memoryDir, 'MEMORY.md')).filter((f) => fs.existsSync(f)).map((f) => ({ path: f, old: fs.readFileSync(f) })); undo = () => restoreFiles(was); } catch {}
        it.status = 'accepted';
        out = { code: 0, text: id + ' 已核可：保留寫入（' + it.target + '）' + promoteStarOnApprove(P, it) + '。' };
      } else if (isRed && OPEN_RED.includes(it.status)) {
        it.status = 'approved';
        out = { code: 0, text: '使用者已核可 ' + id + '：請 Claude 依 05 §1 執行：' + it.summary + '（建議內容見 .claude/harness/learning/pending.json 的 ' + id + '）'
          + (it.content ? '\n建議內容：\n' + it.content : '') };
      } else out = { code: 1, text: id + ' 目前狀態是 ' + it.status + '（' + (LEVEL_TEXT[it.level] || it.level) + '），不能核可。' };
    } else if (action === 'reject' || action === 'revert') {
      if (isWrite && (it.status === 'pending' || it.status === 'accepted')) {
        const r = revertItem(P, it);
        if (!r.ok) out = { code: 1, text: r.text };
        else { undo = r.undo; it.status = 'reverted'; out = { code: 0, text: id + ' 已' + (action === 'reject' ? '駁回並還原' : '還原') + '：' + r.text }; }
      } else if (action === 'reject' && isRed && OPEN_RED.includes(it.status)) {
        it.status = 'rejected'; out = { code: 0, text: id + ' 已駁回（紅區提案，沒有改任何檔）。' };
      } else out = { code: 1, text: id + ' 目前狀態是 ' + it.status + '（' + (it.type) + '），不能' + (action === 'revert' ? '還原' : '駁回') + '。' };
    } else out = { code: 2, text: '不認得的動作：' + action };
    if (out.code === 0) { it.decidedAt = nowIso(); it.decisionNote = (by || 'cli') + ':' + action; }
    out.item = it;
    return out;
  }, (e) => { if (undo) e.message += '；清單存不進去，' + (undo() || '檔案已放回原狀'); });
  if (res.code === 0) {
    const it = res.item;
    appendLedger(P, { run: it.run, action: action === 'approve' ? 'approve' : (action === 'reject' && (it.type === 'proposal' || it.type === 'promotion') ? 'user-reject' : 'revert'),
      target: it.target, level: it.level, result: 'ok', reason: 'by ' + (by || 'cli'), reasonClass: '-', evidence: it.evidence || [], topic: it.topic, item: it.id });
  }
  return res;
}

// ── 規則 id、淘汰候選、清理 ──
// 只從 `const RULES = [`／`const CHECKS = [` 到對應 `];` 之間、非註解行的 `id:` 撈（檔頭註解的示範規則不算）
function ruleIdsOf(file, arrayName) {
  const t = readText(file);
  if (!t) return [];
  const lines = t.split('\n');
  const marker = 'const ' + arrayName + ' = [';
  const start = lines.findIndex((l) => l.includes(marker) && !l.trim().startsWith('//'));
  if (start < 0) return [];
  const first = lines[start].slice(lines[start].indexOf(marker) + marker.length);
  if (/^\s*\]/.test(first)) return []; // `const RULES = [];`
  const ids = [];
  for (const l of [first].concat(lines.slice(start + 1))) {
    if (/^\s*\];/.test(l)) break;
    const code = l.trim();
    if (code.startsWith('//') || code.startsWith('*')) continue;
    for (const m of l.matchAll(/\bid:\s*['"]([^'"]+)['"]/g)) ids.push(m[1]);
  }
  return ids;
}
const RULE_ENGINES = [['guard-risky-command', 'RULES'], ['guard-test-preconditions', 'CHECKS']];
// 幾顆星：提到它的各行裡，連在一起的 ⭐ 最多幾顆（一行併多份筆記時每份都算；寧可多留，不誤列成淘汰候選）
function memoryStars(memDir, file) {
  let max = 0;
  const files = indexFiles(path.join(memDir, 'MEMORY.md'));
  if (files.length < 2) return 3;   // 看不全就當成有星
  for (const f of files) {
    const t = readText(f) || '', arr = t.split('\n');
    for (const k of mentionLines(t, file)) for (const m of arr[k].match(/(?:⭐)+/g) || []) max = Math.max(max, [...m].length);
  }
  return max;
}
// 登記沒登記過的 memory、專案 skill、規則 id（registeredAtRequest＝當下 request 數），回傳更新後的 usage
function registerAll(root) {
  const P = paths(root);
  let mem = [];
  try { mem = fs.readdirSync(P.memoryDir).filter((f) => /\.md$/i.test(f) && !['memory.md', MEMORY_TIER2.toLowerCase()].includes(f.toLowerCase())); } catch {}
  let skills = [];
  try { skills = fs.readdirSync(path.join(root, '.claude', 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  const rules = [];
  for (const [hook, arr] of RULE_ENGINES) for (const id of ruleIdsOf(path.join(P.hooks, hook + '.js'), arr)) rules.push(hook + ':' + id);
  return bumpUsage(root, (u) => {
    for (const f of mem) touchItem(u, 'memory:' + f, 'memory', null);
    for (const s of skills) touchItem(u, 'skill:' + s, 'skill', null);
    for (const k of rules) if (!u.rules[k]) u.rules[k] = { hits: 0, registeredAtRequest: u.requests || 0, lastAt: null };
    return JSON.parse(JSON.stringify(u));
  });
}
// 試用期過了且 view+use=0 的 memory／專案 skill（⭐⭐ 以上的 memory 排除）、hits=0 的規則（候選降級）
function computeCandidates(root, usage, trial) {
  const P = paths(root);
  const req = usage.requests || 0;
  const items = [], rules = [];
  for (const [key, it] of Object.entries(usage.items || {})) {
    if (it.kind !== 'memory' && it.kind !== 'skill') continue;
    if (req - (it.registeredAtRequest || 0) < trial) continue;
    if ((it.view || 0) + (it.use || 0) > 0) continue;
    if (it.kind === 'memory') {
      const f = key.slice('memory:'.length);
      if (f.toLowerCase() === MEMORY_TIER2.toLowerCase() || !fs.existsSync(path.join(P.memoryDir, f))) continue;
      if (memoryStars(P.memoryDir, f) >= 2) continue;
    } else if (!fs.existsSync(path.join(root, '.claude', 'skills', key.slice('skill:'.length)))) continue;
    items.push(key);
  }
  for (const [key, r] of Object.entries(usage.rules || {})) {
    if (req - (r.registeredAtRequest || 0) >= trial && !(r.hits > 0)) rules.push(key);
  }
  return { items, rules };
}
// 清理 RETENTION_DAYS 天前的 runs、backups、session 檔；pending 引用中（pending／accepted）的備份不刪
function cleanup(root) {
  const P = paths(root);
  const cutoff = Date.now() - RETENTION_DAYS * 86400000;
  let keep = new Set();
  try {
    const pd = readJson(P.pending, emptyPending());
    for (const it of pd.items || []) if (it.backup && (it.status === 'pending' || it.status === 'accepted')) keep.add(it.backup.split('/')[1]);
  } catch { return; } // pending.json 壞了就不清 backups，免得刪到還要用的備份
  const old = (p) => { try { return fs.statSync(p).mtimeMs < cutoff; } catch { return false; } };
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const f of ls(P.runs)) if (old(path.join(P.runs, f))) try { fs.rmSync(path.join(P.runs, f), { force: true }); } catch {}
  for (const d of ls(P.backups)) if (!keep.has(d) && old(path.join(P.backups, d))) try { fs.rmSync(path.join(P.backups, d), { recursive: true, force: true }); } catch {}
  for (const f of ls(P.learn)) if (/^session-.*\.json$/.test(f) && old(path.join(P.learn, f))) try { fs.rmSync(path.join(P.learn, f), { force: true }); } catch {}
}

function isChildEnv() { return !!(process.env.HARNESS_LEARN_CHILD || process.env.COMPACT_HANDOFF_CHILD); }

module.exports = {
  readLineBatches,
  GLOSSARY_CANDIDATES, FLOWS_PATH, QA_KNOWLEDGE_PATH, MEMORY_INDEX_BYTES, MEMORY_INDEX_LINES, MEMORY_TIER2, indexUsage,
  rootOf, memoryDir, paths, normPath, isInside, realPathOf, realInside, readTextInside, IS_WIN,
  today, addDays, nowIso, newRunId, localDate, pad,
  sleepMs, ensureDir, readText, readJson, writeAtomic, writeJson, sha1, fileHash,
  withLock, updateJson, acquire, release,
  appendLedger, readLedger,
  needsScreen, isStuckNote, isRedItem, refusedWrite, restoreFiles, inertLines, mentionLines, indexFiles,
  emptyUsage, bumpUsage, touchItem, recordRuleHits,
  readAnswers, knowledgeRel, changelogOf, isTeam,
  scanSecrets, scanInjection, scanExfil, scanDestructive,
  extractEntries, KIND_LABEL, normalizeText, shingles, hasVerbatim,
  emptyPending, nextPendingId, findIndexLine, revertItem, promoteStarOnApprove, pendingAction, findUserQuote, LEVEL_TEXT,
  ruleIdsOf, registerAll, computeCandidates, memoryStars, cleanup, isChildEnv,
};
