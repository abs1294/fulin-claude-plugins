/**
 * draft-checks.core.js — Gmail 草稿檢查的判準模組
 *
 * **這裡不讀 stdin、不 process.exit、不決定輸出格式**，只提供判準函式。
 * 目前的使用者：
 *   - gmail-draft-posttool-gate.js  （PostToolUse，草稿工具回傳當下就掃）← require 本檔
 *   - gmail-draft-link-gate.js      （Stop，回合結束時掃）← **尚未接上，仍自帶一份副本**
 *
 * 抽出來的理由：2026-09-17 實案中 Stop hook 因回合切割（turnBlocks 只收
 * 「最後一則使用者輸入之後」的 tool_use）而從未開火，使用者手上的草稿帶著
 * 4 封 <p> 結構與 1 封掉串缺陷，檢查器本身完全正常卻一次都沒被呼叫。
 *
 * ⚠ **現況是兩份副本，不是單一來源。** Stop hook 刻意本次不動（保留回歸基準），
 * 所以 disallowedTags、handTypedLists 等判準在本檔與 gmail-draft-link-gate.js 各有一份。
 * 兩份是否一致由 tests/disallowed-tags.test.js 的「漂移偵測」段機械比對
 * （同一批輸入餵兩份、逐例比對輸出，不一致就 exit 1）。
 * 把 Stop hook 改成 require 本檔之後，那段比對即可移除。
 *
 * 呼叫端要自備的：turn 形狀 { uses: [{id,name,input}], results: Map(id -> {content}) }
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const STATE_DIR = path.join(os.homedir(), '.claude', 'deliver-report', 'draft-link-gate');

// Gmail 轉址連結的特徵。ust/sa 參數會變，只認前綴。
const REWRITE_MARK = 'google.com/url?q=';

const WRITE_TOOLS = ['create_draft', 'update_draft'];
const READ_TOOL = 'get_draft';

// ---- 共用禁用樣式（references/banned-patterns.json）----
// 與 doc-readability-gate.js、content_guard.py 讀同一份：改一次三邊生效。
// ★ FAIL-OPEN：讀不到 / 壞掉 → 回退到內建最小清單，絕不因此吵使用者。
//
// applies_to 的處理：這份檔的既有值是 'docx' / 'daily'，都沒有 'draft'。
// 草稿的風險輪廓最接近「對外交付」，故取 credentials / pii（外流不可逆）
// 與 formal_honorifics（advisory），不取 email / money（那是日報專屬的
// 內部資訊防護，交付信裡出現金額與信箱是正常的，套上去會全是誤報）。
const HARD_KEYS = ['credentials', 'pii'];
const ADVISORY_KEYS = ['formal_honorifics'];

function loadBanned() {
  const out = { hard: [], advisory: [] };
  try {
    const f = path.join(__dirname, '..', '..', 'references', 'banned-patterns.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const key of Object.keys(j)) {
      if (key.startsWith('_')) continue;
      const bucket = HARD_KEYS.indexOf(key) !== -1 ? 'hard'
                   : ADVISORY_KEYS.indexOf(key) !== -1 ? 'advisory' : null;
      if (!bucket) continue;
      const g = j[key] || {};
      for (const src of g.patterns || []) {
        // (?i) 前綴轉成 JS 的 i flag（JS 不支援行內 (?i)）
        let flags = 'g', body = src;
        if (body.startsWith('(?i)')) { body = body.slice(4); flags += 'i'; }
        try { out[bucket].push({ label: g.label || key, re: new RegExp(body, flags) }); }
        catch (_) { /* 單一 pattern 壞掉 → 略過該條，不影響其餘 */ }
      }
      for (const lit of g.literals || []) {
        out[bucket].push({ label: g.label || key, lit });
      }
    }
  } catch (_) { /* 讀不到就只剩內建 fallback */ }
  if (!out.hard.length) {
    // 最小內建：憑證形狀（誤判率極低，且外流不可逆）
    for (const src of ['GOCSPX-[A-Za-z0-9_-]{6,}', '\\bAIza[A-Za-z0-9_-]{20,}',
                       '\\bya29\\.[A-Za-z0-9_-]{10,}', '\\bsk-[A-Za-z0-9]{20,}',
                       '-----BEGIN [A-Z ]*PRIVATE KEY-----']) {
      try { out.hard.push({ label: '憑證與密碼', re: new RegExp(src, 'g') }); } catch (_) {}
    }
  }
  return out;
}
const BANNED = loadBanned();


// ---- 判定 helpers ----

// MCP 工具名長這樣：mcp__claude_ai_Gmail__create_draft。只比對尾段，
// 避免不同 MCP server 前綴（個人 / Workspace）就漏抓。
function isGmailTool(name, suffixes) {
  const n = safeStr(name);
  if (n.toLowerCase().indexOf('gmail') === -1) return false;
  const list = Array.isArray(suffixes) ? suffixes : [suffixes];
  return list.some((s) => n.endsWith(s));
}

// 草稿送出去的文字：body + htmlBody 都算（htmlBody 也可能有裸網址）。
// 簽名檔（使用者在 Gmail 設定的固定內容）不算本次寫的正文，先拿掉再掃。
function draftText(input) {
  if (!input || typeof input !== 'object') return '';
  return safeStr(input.body) + '\n' + stripSignature(input.htmlBody);
}

// 信裡有沒有網址。判準刻意寬鬆——漏提醒的代價遠高於多提醒一次。
// 抓 scheme 開頭、或裸的 www.x.y（Gmail 對後者也會改寫並自動補 http://，實測確認）。
function hasUrl(s) {
  if (!s) return false;
  if (/https?:\/\/\S/i.test(s)) return true;
  if (/\bwww\.[a-z0-9-]+\.[a-z]{2,}/i.test(s)) return true;
  if (bareDomains(s).length) return true;
  return false;
}

// 沒有 http／www、但結尾剛好是頂級網域的點號字串——Gmail 一樣會當網址包成連結。
// 2026-11-13 實案：設定名稱 logging.file.name（.name 是真的頂級網域）被改寫成
// https://www.google.com/url?q=http://logging.file.name…，原本的 hasUrl 只認 http／www 而漏掉。
// 只列常見頂級網域：清單外的（.properties／.enabled／.jar…）本來就不會被 Gmail 當網址。
// 前面接 @（email 網域）、/（路徑）、. 或英數字的不算，避免把 email 與路徑片段重複報。
const BARE_TLDS = ['com', 'net', 'org', 'io', 'app', 'dev', 'name', 'info', 'biz', 'tw', 'co', 'me',
                   'ai', 'xyz', 'site', 'online', 'tech', 'cloud', 'page', 'link', 'live', 'pro',
                   'top', 'cn', 'jp', 'us', 'uk', 'hk', 'sg', 'edu', 'gov', 'mobi', 'tv', 'cc', 'ly'];
const BARE_DOMAIN_RE = new RegExp(
  '(?<![A-Za-z0-9_@/.\\-])((?:[A-Za-z0-9-]+\\.)+(?:' + BARE_TLDS.join('|') + '))(?![A-Za-z0-9_\\-]|\\.[A-Za-z])', 'gi');
function bareDomains(s) {
  if (!s) return [];
  const out = [];
  try {
    const t = String(s).slice(0, 200000);
    BARE_DOMAIN_RE.lastIndex = 0;
    let m;
    while ((m = BARE_DOMAIN_RE.exec(t)) !== null) {
      if (out.indexOf(m[1]) === -1) out.push(m[1]);
      if (out.length >= 10) break;
    }
  } catch (_) { return []; }
  return out;
}

/**
 * 草稿「自己寫的正文」轉成逐行純文字：剝掉引用區與簽名檔，依 <br>／<li>／區塊標籤斷行。
 * 給易讀性掃描（術語首次出現、未解釋的開發術語）與結構檢查用。
 */
function ownBodyLines(html) {
  if (!html) return [];
  try {
    let s = stripQuotedRegions(String(html).slice(0, 200000));
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    const parts = s.split(/<br\s*\/?>|<\/?(?:div|li|ul|ol|pre|table|tr|td|th)\b[^<>]*>|\r?\n/i);
    return parts.map((p) => p.replace(/<[^<>]*>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim()).filter(Boolean);
  } catch (_) { return []; }
}

// 正文（剝掉引用區與簽名檔）裡 <a> 的顯示文字。讀回時與寫入時比對，多出來的就是 Gmail 自己加的連結。
function ownAnchorTexts(html) {
  if (!html) return [];
  try {
    const s = stripQuotedRegions(String(html).slice(0, 200000));
    const out = [];
    const re = /<a\b[^<>]*>([\s\S]*?)<\/a\s*>/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      out.push(m[1].replace(/<[^<>]*>/g, '').trim());
      if (out.length >= 50) break;
    }
    return out;
  } catch (_) { return []; }
}

/**
 * 正文是一大片文字、沒有任何結構標記（粗體小標、清單、表格）。
 * 2026-11-13 實案：回信七段純文字，使用者「很難看出重點」。
 * 判準：正文純文字 ≥ 400 字且 ≥ 5 行，卻沒有 <b>／<strong>／<ol>／<ul>／<table>。
 */
function lacksStructure(html) {
  if (!html) return false;
  try {
    const own = stripQuotedRegions(String(html).slice(0, 200000));
    if (/<(?:b|strong|ol|ul|table)\b/i.test(own)) return false;
    const lines = ownBodyLines(html);
    const len = lines.join('').length;
    return len >= 400 && lines.length >= 5;
  } catch (_) { return false; }
}

/**
 * 開發術語沒有白話說明：讀者不懂技術時看不懂（2026-11-13 實案：「jar 同目錄的外部檔案，不進 repo」，
 * 使用者「看不懂」）。readability-scan 的術語檢查只抓 snake_case／camelCase／全大寫，抓不到小寫單字，
 * 這裡用 references/term-rules.json 的 email_jargon 清單補。前後 30 字內有中文括號說明就算解釋過。
 * 回傳沒解釋的詞（去重、依出現順序）。只提醒：收件人是工程師時這些詞本來就看得懂。
 */
let JARGON = null;
function emailJargon() {
  if (JARGON) return JARGON;
  JARGON = ['repo', 'jar', 'commit', 'branch', 'merge', 'push', 'pull request', 'PR', 'deploy', 'build',
            'profile', 'config', 'pipeline', 'runtime', 'classpath', 'endpoint', 'payload', 'schema',
            'migration', 'rollback', 'hotfix', 'staging', 'scheduler', 'cron'];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'references', 'term-rules.json'), 'utf8'));
    if (Array.isArray(j.email_jargon) && j.email_jargon.every((x) => typeof x === 'string') && j.email_jargon.length) {
      JARGON = j.email_jargon;
    }
  } catch (_) { /* 用內建清單 */ }
  return JARGON;
}
function unexplainedJargon(lines) {
  const out = [];
  try {
    const text = (lines || []).join('\n').slice(0, 100000);
    for (const w of emailJargon()) {
      const re = new RegExp('(?<![A-Za-z0-9_./\\-])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_\\-]|\\.[A-Za-z])', 'i');
      const m = re.exec(text);
      if (!m) continue;
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 30);
      const before = text.slice(Math.max(0, m.index - 30), m.index);
      const glossed = /^\s*[（(][^）)\n]*[一-鿿]/.test(after) || /[一-鿿][^（(\n]{0,20}[（(]\s*$/.test(before);
      if (!glossed) out.push(m[0]);
    }
  } catch (_) { return []; }
  return out;
}

/**
 * 掉出信串的草稿 id。判準純機械：同一個 draftId 在本回合出現過兩個不同的 threadId，
 * 而且最後那個 threadId 等於它自己的 messageId（＝這封草稿自成一串）。
 *
 * 實案（2026-09-15 nuvoton）：
 *   create_draft → {"id":"r714…","messageId":"1a0a57d7811cfb39","threadId":"1a0678c431c772e9"}
 *   update_draft → {"id":"r714…","messageId":"1a0a58271da7ab89","threadId":"1a0a58271da7ab89"}
 * 後者 threadId === messageId，且與前者的 threadId 不同 → 脫串。
 *
 * 只有「前後都看得到」才判定：單獨一次 create_draft 的 threadId===messageId 是
 * **新信的正常樣子**，不能算脫串（否則每封新信都會誤報）。
 */
function detachedThreads(turn) {
  const seen = new Map();   // draftId -> [{threadId, messageId}, ...]
  for (const b of turn.uses) {
    if (!isGmailTool(b.name, WRITE_TOOLS)) continue;
    const res = turn.results.get(b.id);
    const s = resultText(res);
    if (!s) continue;
    let o;
    try { o = JSON.parse(s); } catch (_) { continue; }
    if (!o || typeof o.id !== 'string') continue;
    if (typeof o.threadId !== 'string' || typeof o.messageId !== 'string') continue;
    if (!seen.has(o.id)) seen.set(o.id, []);
    seen.get(o.id).push({ threadId: o.threadId, messageId: o.messageId });
  }

  const out = [];
  for (const [id, hist] of seen) {
    if (hist.length < 2) continue;                       // 只有一次 → 判不出，放行
    const last = hist[hist.length - 1];
    if (last.threadId !== last.messageId) continue;      // 最後仍掛在某串下 → 沒掉出去

    // ★ 基準是「最後一次之前，最近一次真的掛在別串上」的觀測，不是第一筆。
    //   2026-09-15 對抗審查抓到的漏洞：用 hist[0] 當基準時，
    //   [自成一串 → 掛入 T → 又自成一串] 這種歷程會被「本來就是新信」跳過，
    //   漏掉中間那次真的掉串。
    let attached = null;
    for (let i = hist.length - 2; i >= 0; i--) {
      if (hist[i].threadId !== hist[i].messageId) { attached = hist[i]; break; }
    }
    if (!attached) continue;                             // 從頭到尾都沒掛過串 → 沒有串可掉
    if (attached.threadId === last.threadId) continue;   // 串沒變 → 正常
    out.push(id);
  }
  return out;
}

/**
 * detachedReplyDrafts — 掉串偵測的**第二判準**（與 detachedThreads 盲區不同構）
 *
 * 為什麼要第二支：detachedThreads 要「同一 draftId 至少兩次觀測」才判得出來
 * （hist.length < 2 直接放行）。但實案中最常見的形狀是**一次就錯**：
 *   2026-09-17 nuvotonForum：create_draft 一次成形，回傳
 *   {"id":"r748399319062911997","messageId":"1a0afc52a3cf3145",
 *    "threadId":"1a0afc52a3cf3145"}  ← threadId 等於這封自己的 id，自成一串
 *   而 subject 是「Re: …」、同串前幾封的 threadId 都是 1a0678c431c772e9。
 *   detachedThreads 因為只有一次觀測而靜默放行，使用者差點把「看起來是回覆、
 *   實際是新信」的草稿寄出去。
 *
 * 判準（三者同時成立才報，避免對「本來就是新信」誤判）：
 *   1. 這次回傳的 threadId 等於這封草稿自己的 id（自成一串）
 *      ——messageId 有回就用它比，沒回就用 id 比，兩者講的是同一件事
 *   2. 這封草稿**自稱是回覆**：subject 以 Re:／RE:／回覆 開頭，
 *      或 input 帶了 replyToMessageId／threadId
 *   3. 沒有第 2 次觀測（有的話交給 detachedThreads，不重複報）
 *
 * 全域規則「驗證器不可與施作器同構」的落實：本函式與 detachedThreads
 * 走的是完全不同的證據（單次回傳＋意圖訊號 vs 多次觀測的差異），
 * 一方的盲區不會同時是另一方的盲區。
 */
function detachedReplyDrafts(turn) {
  const obsCount = new Map();
  const cand = [];

  for (const b of turn.uses) {
    if (!isGmailTool(b.name, WRITE_TOOLS)) continue;
    const s = resultText(turn.results.get(b.id));
    if (!s) continue;
    let o;
    try { o = JSON.parse(s); } catch (_) { continue; }
    if (!o || typeof o.id !== 'string') continue;
    if (typeof o.threadId !== 'string') continue;
    // messageId 只有部分實作會回（官方 schema 只保證 id 與 threadId）。
    // 缺席時退回用 id 比對：threadId === id 與 threadId === messageId 講的是
    // 同一件事——這封草稿自成一串。2026-09-18 審查實測：原本硬性要求 messageId
    // 存在，缺了就整支判準靜默回 []，而那正是本判準要抓的情境。
    const selfId = typeof o.messageId === 'string' ? o.messageId : o.id;

    obsCount.set(o.id, (obsCount.get(o.id) || 0) + 1);
    if (o.threadId !== selfId) continue;                 // 有掛在串上 → 不是這條管的

    const inp = (b.input && typeof b.input === 'object') ? b.input : {};
    const subj = safeStr(inp.subject).trim();
    const claimsReply =
      /^(re\s*:|回覆|回复)/i.test(subj) ||
      !!safeStr(inp.replyToMessageId) ||
      !!safeStr(inp.threadId);
    if (!claimsReply) continue;                          // 本來就是新信 → 正常

    cand.push({ id: o.id, subject: subj });
  }

  const out = [];
  const pushed = new Set();
  for (const c of cand) {
    if ((obsCount.get(c.id) || 0) >= 2) continue;        // 交給 detachedThreads，不重複
    if (pushed.has(c.id)) continue;
    pushed.add(c.id);
    out.push(c);
  }
  return out;
}

/**
 * 找出殘留的填空佔位符。
 *
 * ★ 誤判防護：中括號與角括號在正常信裡有合法用途（法規條號、程式碼片段、
 *   <pre> 等 HTML 標籤），硬抓會全是誤報，而誤報會訓練使用者忽略警告
 *   （見易讀性鐵則 14 的同型教訓）。所以只抓**明顯是填空提示**的形狀：
 *     - 內含「收件人 / 公司 / 姓名 / 網址 / 日期 / 金額 / 名稱 / xxx / TODO」等填空字眼
 *     - 或整段是底線（___）
 *   HTML 標籤（<p>、<pre>、</a>…）以「第一個字元是英文字母或斜線」排除。
 */
function findPlaceholders(text) {
  const out = [];
  // 只認「明顯是填空提示」的字眼。刻意不含「公司／單位／名稱」這類
  // 正常語句也會用的詞——2026-09-15 對抗審查實測，`[公司] 欄位已完成`
  // 這種正常句子會被誤報，而誤報會訓練使用者忽略警告。
  const HINT = /(收件人|待填|請填|填入|TODO|xxx|XXX|ooo|OOO|某某|站台網址|公司名稱|單位名稱)/;
  const push = (v) => { if (out.indexOf(v) === -1 && out.length < 20) out.push(v); };

  let m;
  const sq = /\[([^\]\n]{1,30})\]/g;
  while ((m = sq.exec(text)) !== null) {
    if (HINT.test(m[1])) push(m[0]);
  }
  const ang = /<([^>\n]{1,30})>/g;
  while ((m = ang.exec(text)) !== null) {
    const inner = m[1];
    if (inner.indexOf('@') !== -1) continue;              // <a@b.com> 是信箱寫法
    // HINT 命中就算（含 <TODO>、<xxx> 這類全 ASCII 的填空提示——
    // 舊版用「開頭是英文字母就跳過」排除 HTML 標籤，連帶把它們一起漏掉了）。
    if (HINT.test(inner)) { push(m[0]); continue; }
    if (/^[A-Za-z/!]/.test(inner)) continue;              // 其餘英文開頭視為 HTML 標籤
  }
  // 連續底線：排除網址/識別字裡的 a___b，只抓「前後不是英數」的填空線
  if (/(^|[^0-9A-Za-z\u4e00-\u9fa5])_{3,}([^0-9A-Za-z\u4e00-\u9fa5]|$)/.test(text)) push('___');
  return out;
}


/**
 * 找出會原樣顯示的 Markdown 語法。2026-09-15 實測：Gmail 純文字不渲染，
 * `**粗體測試**` 與 `## 標題` 原封不動出現在收件者眼前。
 *
 * 只抓三種高信心形狀，且都要求「成對 / 行首」，避免把
 * 「3 * 4 * 5」或「# 1 案」誤判。
 */
/**
 * 找出 htmlBody 裡「白名單以外」的標籤與屬性。
 *
 * 為什麼是白名單而不是抓特定壞寫法（2026-09-16 使用者裁決）：
 * 草稿的用途是**讓使用者在 Gmail 富文本編輯器裡微調後自己送出**。塞 <p class=…>、
 * <span style=…> 這類結構進去，他改一個字就可能整段跑版——這比版面小瑕疵嚴重，
 * 因為它動到的是「這封信還能不能改」。
 *
 * 允許的那組正好是 Gmail 編輯器自己會產生的東西：實測 <br>/<b>/<i>/<ul>/<li>/<table>
 * 送進去讀回來一個位元組都沒變。<p> 則會在標籤間留空行時讀回 </p>\r\n\r\n<p>（雙倍行距）。
 *
 * ★ 用單趟字元掃描，不用正則（2026-09-16 對抗審查實測後改寫）：
 *   舊版用 /<\s*\/?\s*([A-Za-z][A-Za-z0-9]*)\b/g，兩個相鄰的 \s* 造成二次方回溯——
 *   `"<" + " ".repeat(160000) + "!"` 要跑 22.9 秒，超過 15 秒 timeout 被中止（靜默失效）。
 *   單趟掃描是線性的，同一份輸入 0ms。
 * ★ 掃描時要認得三種「看起來像標籤但不是」的東西，否則全是假陽性（皆已實測重現）：
 *   - HTML 註解 `<!-- <p> -->`：註解裡的標籤不會被瀏覽器當標籤
 *   - 屬性值 `<a title="<p>">`：引號內的 < 是文字
 *   - 純文字裡的 `class=` / `style=`：信裡寫「請搜尋 class= 這段」不該被當成屬性
 *   所以 class=/style= 只在「真的位於標籤內、且不在引號裡」時才算。
 */
function disallowedTags(html) {
  if (!html) return [];
  const ALLOWED = ['br', 'hr', 'b', 'i', 'u', 'strong', 'em',
                   'ul', 'ol', 'li', 'a', 'pre', 'code',
                   'table', 'tr', 'td', 'th', 'thead', 'tbody'];
  // 表格類標籤可以帶 style=：郵件客戶端對無框線 <table> 的預設渲染會糊成一團，
  // 框線與表頭底色必須內嵌（2026-09-14 使用者裁定，daily-report 的 _TBL_STYLE 即依此）。
  // 其餘標籤仍禁 style=——那才是會讓使用者在富文本編輯器裡改到跑版的東西。
  const STYLE_OK = ['table', 'tr', 'td', 'th', 'thead', 'tbody'];
  // ★ 分三層，避免「塞滿某一類就讓真正的違規靜默」（2026-09-16 第五、六輪審查）：
  //   第五輪：所有違規平等競爭一個 8 格上限，單一標籤掛 8 個雜屬性就能把
  //           <p>／<script>／onclick= 整個擠掉（實測 <p a1..a7> 還在、a8 就沒了）。
  //   第六輪（自攻）：改兩層之後仍可互擠——14 個 on…= 屬性塞滿重要層，
  //           <script> 一樣被擠掉（實測 含 <script> ? false）。
  //   所以標籤自成最高層：它才是「這封信長什麼樣」的關鍵，屬性再多也不該蓋過它。
  // 會執行或會外連的標籤永遠排第一——它們和 <h1>／<font> 這種純排版標籤
  // 不是同一個嚴重度（2026-09-16 第六輪自攻：10 個雜標籤就把 <script> 擠掉了）。
  const DANGER_TAGS = ['script', 'iframe', 'object', 'embed', 'form', 'input',
                       'button', 'link', 'meta', 'base', 'style', 'svg', 'math',
                       'frame', 'frameset', 'applet', 'audio', 'video', 'source',
                       // 表單控制項與已列的 input／button 同類，不該被分開處理
                       // （2026-09-16 第八輪審查：<select> 與 <input> 出現在同一次
                       //  貼上卻被當成不同嚴重度，正是危險層要修掉的那種不一致）
                       'textarea', 'select', 'option', 'optgroup', 'label',
                       'fieldset', 'map', 'area'];
  const danger = [];    // 第零層：會執行／會外連的標籤
  const tags = [];      // 第一層：其餘白名單外的標籤（<p>／<span>／<h2>…）
  const out = [];       // 第二層：class=／style=／事件屬性
  const minor = [];     // 第三層：其餘非白名單屬性

  // ★ dropped 要去重，不能直接 ++（2026-09-16 第八輪審查實測）：
  //   超限的項目不會進任何一層，於是它也不在 seen() 裡——同一個成對標籤的
  //   <zz8> 與 </zz8> 會各加一次，數字剛好變兩倍。實測 9 危險＋9 普通標籤
  //   （真實違規 18 項）被宣稱成「列出 16 ＋ 另有 4」＝20；自閉合版才是正確的 4。
  //   這個數字是講給使用者聽的事實，不能虛增，所以改記名稱集合再取 size。
  const over = [];      // 超出上限而未列出的項目名稱（去重後才算數）
  const seen = (v) => danger.indexOf(v) !== -1 || tags.indexOf(v) !== -1 ||
                      out.indexOf(v) !== -1 || minor.indexOf(v) !== -1 ||
                      over.indexOf(v) !== -1;
  const overflow = (v) => { if (over.indexOf(v) === -1) over.push(v); };
  const pushTag = (v) => {
    if (seen(v)) return;
    if (DANGER_TAGS.indexOf(v.slice(1, -1)) !== -1) {
      if (danger.length < 8) danger.push(v); else overflow(v);
      return;
    }
    if (tags.length < 8) tags.push(v); else overflow(v);
  };
  const push = (v) => {
    if (seen(v)) return;
    if (out.length < 10) out.push(v); else overflow(v);
  };
  const pushMinor = (v) => {
    if (seen(v)) return;
    if (minor.length < 6) minor.push(v); else overflow(v);
  };
  try {
    const src = String(html);
    // 長度上限：與 scanBanned 同一道兜底（不同判準，避免施作/驗證同構盲區）
    const s = src.length > 200000 ? src.slice(0, 200000) : src;
    const n = s.length;
    let i = 0, divDepth = 0, maxDivDepth = 0;

    while (i < n) {
      const lt = s.indexOf('<', i);
      if (lt < 0) break;

      // HTML 註解：整段跳過（裡面的標籤不是標籤）
      if (s.startsWith('<!--', lt)) {
        const close = s.indexOf('-->', lt + 4);
        i = close < 0 ? n : close + 3;
        continue;
      }

      let j = lt + 1;
      if (s[j] === '/') j++;                       // 結束標籤
      const isClose = s[lt + 1] === '/';
      // 標籤名：字母開頭，允許字母數字與 - :（完整讀完，不可截斷成 b-widget→b）
      if (!/[A-Za-z]/.test(s[j] || '')) { i = lt + 1; continue; }
      let k = j;
      while (k < n && /[A-Za-z0-9:-]/.test(s[k])) k++;
      const tag = s.slice(j, k).toLowerCase();

      // 掃到這個標籤的結尾 '>'，期間記住引號狀態，順便看標籤內有沒有 class=/style=
      //
      // ★ 引號內容替換成一個空白，不是整段丟掉（2026-09-16 第二輪審查實測）：
      //   原本 `else attrs += c` 把引號內容跳過，於是 <a href="x"onclick="…"> 的
      //   attrs 變成 ` href=onclick=`——onclick 前面沒有空白，錨定的 (^|\s) 不命中而漏報。
      //   class=／style= 同一個洞（`href="x"class="y"` 實測回 []）。瀏覽器接受這種
      //   不留空白的寫法，所以它是真的規避路徑。補一個空白就同時修好三個檢查。
      let q = 0, attrs = '';
      let e = k;
      while (e < n) {
        const c = s[e];
        if (q) { if (c === q) { q = 0; attrs += ' '; } }   // 引號結束 → 補回分隔空白
        else if (c === '"' || c === "'") q = c;
        else if (c === '>') break;
        else attrs += c;                           // 只累積「不在引號裡」的字元
        e++;
      }
      attrs = ' ' + attrs;                         // 補前導空白，第一個屬性也能被 \s 錨定

      // 屬性一律走白名單：不在允許清單內的屬性名一概報出來。
      //
      // ★ 為什麼是屬性白名單，不是「抓事件屬性」（2026-09-16 走過兩次錯路才收斂）：
      //   第一輪 /\son[a-z]+=/ 萬用式 → 把 one=／once=／only= 誤報成事件屬性
      //   第二輪 改窮舉 handler 清單 → 漏掉 53 個真 handler（onauxclick／onplay／
      //           onreset／onfocusin／onbeforeunload 等一律不命中），比誤報更糟
      //   第三輪 改回萬用式＋NOT_EVENT 黑名單 → 黑名單字擺在真 handler 前面可以
      //           「遮蔽」偵測（`once="1" onclick="alert(1)"` 回 []），而且黑名單本身
      //           漏 15/15 個常見 on 開頭英文字（onsite／onscreen／onboarding／
      //           ondemand／onetime…）會誤報
      //   根因是**兩邊都是開放集合**：事件屬性瀏覽器一直加，on 開頭的英文字也列不完。
      //   真正有限的是「Gmail 草稿裡合法的屬性」——就那幾個，所以白名單它。
      //   副作用是 onsite= 這類非標準屬性也會被報，而那是對的：它本來就不該出現在
      //   草稿裡，訊息說的是「不在允許清單內的屬性」而不是「事件屬性」。
      // 手寫草稿裡合理會出現的屬性都放行——誤報會訓練使用者忽略警告（易讀性鐵則 14
      // 的同型教訓，2026-09-16 第五輪審查指出 name/id/scope/headers/aria-*/role 皆
      // 屬合法卻 24/24 全被報）。這裡寧可寬一點：真正要擋的是 class=/style=/事件屬性。
      const ATTR_OK = ['href', 'dir', 'title', 'target', 'rel', 'alt', 'lang',
                       'name', 'id', 'role', 'hreflang', 'download', 'type', 'value',
                       'cellspacing', 'cellpadding', 'colspan', 'rowspan',
                       'align', 'valign', 'border', 'width', 'height', 'bgcolor',
                       'scope', 'headers', 'abbr', 'summary', 'start', 'nowrap'];
      const attrRe = /\s([A-Za-z][A-Za-z0-9:_-]*)\s*=/g;
      let am;
      while ((am = attrRe.exec(attrs)) !== null) {
        const name = am[1].toLowerCase();
        if (name === 'class') { push('class='); continue; }
        if (name === 'style') { if (STYLE_OK.indexOf(tag) === -1) push('style='); continue; }
        if (ATTR_OK.indexOf(name) === -1) {
          // aria-* 放行（無障礙標記，手寫表格會用）。但只認 aria- 後面接字母的
          // 真 ARIA 屬性，且不放行 aria-on*／aria-style／aria-class——第八輪審查
          // 實測舊版無條件 continue，連裸 aria- 與 aria-onclick 都過；那比註解
          // 宣稱的寬。瀏覽器不執行 aria-*，實害為零，但判準要與註解一致。
          if (/^aria-[a-z]+$/.test(name) &&
              !/^aria-(on|style|class)/.test(name)) continue;
          // on 開頭的一律當重要（它們是唯一會「執行」的屬性）；其餘雜屬性殿後，
          // 免得塞滿雜屬性就把 <p>／<script>／onclick= 擠出提醒訊息。
          if (/^on[a-z]/.test(name)) push(name + '='); else pushMinor(name + '=');
        }
      }

      if (tag === 'div') {
        // 用真正的巢狀深度判斷：只允許一層外層 div
        if (isClose) { if (divDepth > 0) divDepth--; }
        else { divDepth++; if (divDepth > maxDivDepth) maxDivDepth = divDepth; }
      } else if (tag === 'span' && !/=/.test(attrs)) {
        // 不帶任何屬性的 <span>：只用來拆開會被 Gmail 當成網址的點號（logging<span>.</span>file<span>.</span>name），
        // 不影響排版，放行（2026-11-13 實案：不拆就被包成 google.com/url?q= 連結）。帶屬性的 <span> 照報。
      } else if (ALLOWED.indexOf(tag) === -1) {
        pushTag('<' + tag + '>');
      }
      i = e < n ? e + 1 : n;
    }
    if (maxDivDepth > 1) pushTag('<div>巢狀');
  } catch (_) { return []; }
  const merged = danger.concat(tags, out, minor);
  if (over.length > 0) merged.push('另有 ' + over.length + ' 項未列出');
  return merged;
}

/**
 * htmlBody 裡手打的序號與列點（「1.」「2、」「(1)」「①」「・」「- 」）。
 *
 * ★ 為什麼要擋：手打的序號在 Gmail 富文本編輯器裡只是文字，不是清單——
 *   使用者增刪一項就得自己重編號，子行縮排也對不齊；改用 <ol>／<ul><li>，
 *   編輯器會自動編號、按 Tab 就能縮排。2026-09-11 使用者把草稿手動改成 ul/li
 *   後要求「序號或是列點要用 ol li」；但該規則只寫進快取版而遺失，
 *   2026-10-11 回信草稿又在 htmlBody 裡手打 1. 2. 3.，才補這道機械檢查。
 *
 * 判準：把內文按「行首」切開（<br>、<div>、<li>、清單與表格結束標籤、換行），
 * 行首（略過空白、&nbsp; 與 <b>/<i>/<u> 這類行內標籤）是序號或列點符號的才算。
 * 同一類至少兩處才報——單獨一行「1. 」可能只是引用某條規定，報了只會吵。
 * - <pre> 整段排除：指令與設定檔本來就可能以「- 」開頭，那是要對方原樣貼上的內容。
 * - HTML 註解排除。
 * - 引用的原信排除（<blockquote> 與 gmail_quote 之後）：那是對方寫的，不歸我們改。
 * - 「1.5 小時」「2.0 版」不算：序號後面緊接數字就是小數。
 * - ※ 不算：那是附註記號，不是列點。
 * 只看 htmlBody；純文字 body 是退路，本來就只能手打。
 */
function handTypedLists(html) {
  if (!html) return [];
  try {
    let s = String(html);
    if (s.length > 200000) s = s.slice(0, 200000);
    const q = s.indexOf('gmail_quote');
    if (q !== -1) {
      const lt = s.lastIndexOf('<', q);
      s = s.slice(0, lt === -1 ? q : lt);
    }
    s = s.replace(/<!--[\s\S]*?-->/g, '')
         .replace(/<pre\b[\s\S]*?<\/pre\s*>/gi, '')
         .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, '');
    const segs = s.split(/<br\s*\/?>|<div\b[^<>]*>|<li\b[^<>]*>|<\/(?:ul|ol|li|table|div)\s*>|\n/i);
    const NUM = /^(?:\d{1,2}[.．、)）](?!\d)|[（(]\d{1,2}[)）]|[①-⑳])/;
    const BUL = /^(?:[・•●▪◦‧]|[-－*]\s)/;
    const num = [], bul = [];
    for (const seg of segs) {
      const t = seg.replace(/^(?:\s|&nbsp;|<\/?(?:b|i|u|strong|em)\s*>)+/i, '');
      const isNum = NUM.test(t);
      if (!isNum && !BUL.test(t)) continue;
      const sample = t.replace(/<[^<>]*>/g, '').slice(0, 12);
      if (isNum) num.push(sample); else bul.push(sample);
    }
    const out = [];
    if (num.length >= 2) out.push('手打序號 ' + num.length + ' 處（例：「' + num[0] + '」）');
    if (bul.length >= 2) out.push('手打列點 ' + bul.length + ' 處（例：「' + bul[0] + '」）');
    return out;
  } catch (_) { return []; }
}

/**
 * 信裡說有附檔，這次寫入卻沒帶 attachments。
 *
 * 2026-10-11 實案：回信內文寫「附上三份檔案」，create_draft 沒帶 attachments，
 * 回覆改叫使用者自己拖。這裡在草稿寫入當下就提醒，免得事後才發現。
 * update_draft 尤其要注意：不帶 attachments 會把草稿既有附件整批清掉（工具說明明載）。
 *
 * 只看我方自己寫的內文：htmlBody 切掉 gmail_quote／<blockquote> 之後的引用原信，
 * body 去掉「> 」開頭的引用行與「On … wrote:」之後——原信寫「如附件」不歸這封信負責。
 * 回傳 '' 表示沒問題，否則回傳命中的那個詞。
 */
function attachmentClaimWithoutFiles(input) {
  if (!input || typeof input !== 'object') return '';
  if (Array.isArray(input.attachments) && input.attachments.length > 0) return '';
  try {
    let html = typeof input.htmlBody === 'string' ? input.htmlBody : '';
    const q = html.indexOf('gmail_quote');
    if (q !== -1) {
      const lt = html.lastIndexOf('<', q);
      html = html.slice(0, lt === -1 ? q : lt);
    }
    html = html.replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, '').replace(/<[^<>]*>/g, ' ');
    let body = typeof input.body === 'string' ? input.body : '';
    const w = body.search(/\nOn [^\n]{0,200}wrote:|\n-{2,}\s*Original Message|\n寄件者[:：]/i);
    if (w !== -1) body = body.slice(0, w);
    body = body.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
    const m = /附上|附件|附檔|請詳附|如附|attached|attachment|enclosed/i.exec(html + '\n' + body);
    return m ? m[0] : '';
  } catch (_) { return ''; }
}

function findMarkdown(text) {
  const out = [];
  // 三條都要求「像 Markdown 而不像算式/編號」——2026-09-15 對抗審查實測，
  // 舊版會把 `2 ** 3 ** 2`、`# 123 號訂單`、`|x|` 誤報。
  // 粗體：** 後面第一個字不能是空白，內容至少兩字且不得只有數字與運算子
  if (/\*\*[^\s*][^*\n]{0,60}\*\*/.test(text) &&
      !/^\s*[\d\s*+\-/().]+$/.test(text)) out.push('**粗體**');
  // 標題：# 後面接空白再接「非數字」——`# 123 號訂單` 是編號不是標題
  if (/^#{1,6}\s+[^\s\d]/m.test(text)) out.push('## 標題');
  // 表格：一行裡至少要有兩個 | 分隔出的欄位，且整行長度 > 4，排除 |x|
  if (/^\s*\|[^|\n]+\|[^|\n]*\|/m.test(text)) out.push('|表格|');
  return out;
}


/**
 * 掃共用禁用樣式，回傳可讀的命中清單。
 *
 * `doMask` 分流：憑證／個資要遮蔽（否則提醒訊息本身變成第二次外洩），
 * 但敬稱這類**本來就不機敏**的詞不能遮——遮成「貴司***」使用者根本看不出
 * 命中的是哪個詞，也就無法判斷是不是誤判（而這組天生就會誤判）。
 */
function scanBanned(text, rules, doMask) {
  const out = [];
  // 長度上限：正則掃描的成本隨內容長度成長，而信裡內嵌 base64 圖片動輒數十萬字元。
  // 2026-09-15 對抗審查實測：共用樣式中一條無上界量詞的規則，在 160k 字元要跑 23.6 秒，
  // 超過 hooks.json 給的 15 秒 timeout → 這支閘會被逾時中止（靜默失效，正是最該防的）。
  // 該規則已加上界，但這裡再加一道**不同判準**的兜底：施作與驗證用同一套判準時，
  // 驗證器對施作器的盲區完全同構，不可能發現漏掉什麼。
  // 只掃前 200KB：機敏內容幾乎都在信件正文開頭，尾端多半是內嵌圖片的 base64。
  if (typeof text === 'string' && text.length > 200000) text = text.slice(0, 200000);
  for (const r of rules || []) {
    let hit = null;
    if (r.lit) {
      if (text.indexOf(r.lit) !== -1) hit = r.lit;
    } else if (r.re) {
      try { r.re.lastIndex = 0; const m = r.re.exec(text); if (m) hit = m[0]; } catch (_) { continue; }
    }
    if (!hit) continue;
    const v = doMask === false ? `「${hit}」` : `${r.label}：${mask(hit)}`;
    if (out.indexOf(v) === -1 && out.length < 10) out.push(v);
  }
  return out;
}

// 遮蔽命中值，避免提醒訊息本身變成第二次外洩。
function mask(s) {
  const t = String(s);
  if (t.length <= 8) return t.slice(0, 2) + '***';
  return t.slice(0, 4) + '***' + t.slice(-2);
}

// 這筆 get_draft 的回傳是否真的帶了信件內容欄位。
// `messageFormat: MINIMAL` / `METADATA_ONLY` 不含 htmlBody / plaintextBody，
// 拿它當「已檢查」會讓 (A)(B) 兩項同時失效（2026-09-15 對抗審查實測）。
function resultHasBody(res) {
  const s = resultText(res);
  if (!s) return false;
  try {
    const o = JSON.parse(s);
    if (o && typeof o === 'object') {
      return typeof o.htmlBody === 'string' || typeof o.plaintextBody === 'string';
    }
  } catch (_) { /* 非 JSON → 下面走字串比對 */ }
  return s.indexOf('htmlBody') !== -1 || s.indexOf('plaintextBody') !== -1;
}

// create_draft / update_draft 的回傳裡的 draft id。
function resultDraftId(res) {
  const s = resultText(res);
  if (!s) return null;
  try {
    const o = JSON.parse(s);
    if (o && typeof o.id === 'string') return o.id;
  } catch (_) { /* 不是 JSON 就算了 */ }
  const m = s.match(/"id"\s*:\s*"([^"]+)"/);
  return m ? m[1] : null;
}

/**
 * 檢查一筆 get_draft 回傳：true=顯示文字被改寫 / false=乾淨 / null=判不出。
 *
 * 核心步驟是**先剝掉標籤屬性再找特徵字**。Gmail 對 htmlBody 的處理是
 * 「href 換成轉址連結、顯示文字不動」，所以 href 裡有 url?q= 完全正常；
 * 只有剝完還留著，才代表對方會複製到錯的東西。
 */
function inspectDraftResult(res) {
  const s = resultText(res);
  if (!s) return null;
  if (s.indexOf(REWRITE_MARK) === -1) return false;   // 整包都沒有 → 乾淨

  let html = null, plain = null;
  try {
    const o = JSON.parse(s);
    if (o && typeof o === 'object') {
      html = typeof o.htmlBody === 'string' ? o.htmlBody : null;
      plain = typeof o.plaintextBody === 'string' ? o.plaintextBody : null;
    }
  } catch (_) { /* 非 JSON（截斷、外溢檔路徑…）→ 下面走保守路徑 */ }

  if (html === null && plain === null) {
    // 解析不出結構化欄位。這時無法區分 href 與顯示文字，硬判會製造假陽性
    // （正確處理好的 htmlBody 草稿也會命中）——依 fail-open 原則放棄判定。
    return null;
  }

  if (html !== null && visibleTextHasMark(html)) return true;

  // 只有純文字草稿（沒有 htmlBody）時才看 plaintextBody。
  // 有 htmlBody 的情況下 plaintextBody 是退路副本，依 SKILL.md 那裡本來就
  // 不該放可貼內容，不拿它當判準，否則會對「已按規則處理」的草稿誤報。
  if (html === null && plain !== null && plain.indexOf(REWRITE_MARK) !== -1) return true;

  return false;
}

/**
 * 取出 HTML 的「可見文字」，再找特徵字。
 *
 * ★ 不能只用 `replace(/<[^>]*>/g,'')` 一招——2026-09-15 對抗審查實測，
 *   四種正常 HTML 會被誤判成壞掉（而 href 被改寫本來就是正常的）：
 *     - 屬性值裡有 `>`：`<a title="1 > 0" href="…url?q=…">` 只刪到 title 的第一個 `>`，href 留下
 *     - HTML 註解裡有 `>`：`<!-- 說明 > …url?q=… -->` 同理
 *     - `<script>` / `<style>` 內容：只刪起訖標籤，不可見的程式碼留下
 *     - 未閉合標籤：`<a href="…url?q=…`（結尾被截斷）整段留下
 *
 * 所以順序是：先整段移除 註解 / script / style，再移除「完整標籤」
 * （標籤的正則要能吃掉引號內的 `>`），最後把尾端未閉合的 `<…` 一併丟掉。
 */
function visibleTextHasMark(html) {
  let text;
  try {
    text = String(html);
    text = text.replace(/<!--[\s\S]*?-->/g, ' ');                     // HTML 註解（含內部的 >）
    text = text.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' '); // 不可見內容整段
    text = text.replace(/<(script|style)\b[\s\S]*$/i, ' ');            // 未閉合的 script/style
    // 完整標籤：屬性值用引號包住時，允許其中出現 `>`
    text = text.replace(/<\/?[A-Za-z!?][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/g, ' ');
    text = text.replace(/<[^<>]*$/, ' ');                               // 尾端未閉合的殘缺標籤
  } catch (_) { return false; }
  // &amp; 在顯示文字裡會還原成 &，特徵字前綴本身不含 &，不受影響。
  return text.indexOf(REWRITE_MARK) !== -1;
}

// tool_result 的 content 可能是字串，也可能是 [{type:'text',text:...}]。
function resultText(res) {
  if (!res) return '';
  const c = res.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    let out = '';
    for (const b of c) {
      if (b && typeof b.text === 'string') out += b.text;
      else if (typeof b === 'string') out += b;
    }
    return out;
  }
  return '';
}


// ---- 狀態（同一封草稿只提醒一次）----

function statePath() {
  return path.join(STATE_DIR, 'warned.json');
}

function readState() {
  const empty = { warned: [] };
  try {
    // 剝 BOM：JSON.parse 遇到 BOM 會拋，被下面 catch 吃掉後整份記帳靜默歸零
    // ——去重失效、同一封草稿每次呼叫都重報。2026-09-18 實測：用 git-bash 的
    // `echo > warned.json` 就會寫出 BOM，任何外部工具碰過這個檔都可能觸發。
    const raw = fs.readFileSync(statePath(), 'utf8').replace(/^\uFEFF/, '');
    const o = JSON.parse(raw);
    return { warned: Array.isArray(o.warned) ? o.warned.filter((x) => typeof x === 'string') : [] };
  } catch (_) { return empty; }
}

function writeState(st) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    // 只留最近 200 筆，避免清單無限膨脹。
    const warned = (st.warned || []).slice(-200);
    fs.writeFileSync(statePath(), JSON.stringify({ warned }), 'utf8');
  } catch (_) { /* 寫不進去只會讓下輪再提醒一次，不影響正確性 */ }
}

/**
 * 這一行是不是「真正的使用者輸入」＝ 本回合的起點。
 *
 * 三個條件都不可少（2026-09-15 對抗審查後補強，三項皆已實測重現）：
 *   1. type==='user' 且有 promptId
 *   2. **沒有 toolUseResult 這個「欄位」**——用 `in` 判存在，不能用 `!o.toolUseResult`
 *      判真假值：實測 `toolUseResult: null` 的工具回傳行會被假值判定誤當成使用者輸入，
 *      於是起點落在工具回傳上，本回合前半段的 tool_use 全被漏掉。
 *   3. **不是 sidechain**——subagent 的 user 行若當上起點，主線的 tool_use 會被切在
 *      起點之前而漏掉。收集階段跳過 isSidechain 還不夠，起點搜尋也要排除。
 *
 * 另外對 o 做完整防護：transcript 裡若出現一行合法 JSON 的 `null`（或字串、陣列），
 * `o.type` 會直接拋 TypeError。雖然外層 try/catch 會接住而 fail-open（exit 0），
 * 但那代表**這支閘從該行起靜默停止檢查**——正是本 plugin 最想避免的失效形狀。
 */
function isUserPromptLine(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  if (o.type !== 'user' || !o.promptId) return false;
  if ('toolUseResult' in o) return false;
  if (o.isSidechain === true) return false;
  // isMeta:true 的 user 行不是使用者輸入：Skill 工具叫起 skill 後注入的說明內容、Stop hook 擋下後的
  //「Stop hook feedback」、斜線指令的 caveat 都是這種行（type=user、有 promptId、無 toolUseResult）。
  // 當成起點的話，Skill 呼叫會落在起點之前——實測真實順序的 transcript＋有缺陷的 docx，閘第一次就放行。
  if (o.isMeta === true) return false;
  return true;
}

function safeStr(x) { return typeof x === 'string' ? x : ''; }


// ---- 附件（2026-10-06 實案：reply 草稿帶入原信 9 張截圖，使用者自己發現）----

/**
 * 讀回草稿的頂層附件數。
 *
 * 必須 parse JSON 取頂層 attachments / attachmentIds 欄位——不能字串搜「attachment」：
 * reply 草稿的 htmlBody 引文區帶著原信內嵌圖片的 URL（…view=fimg&attid=…），
 * 字串搜會把「引文顯示圖」誤判成「草稿附件」，而那種不是附件、寄出不多掛檔案。
 * parse 不出來回 null（判不出），呼叫端當作「不知道」而不出聲。
 */
function resultAttachmentCount(res) {
  const t = resultText(res);
  if (!t) return null;
  let o;
  try { o = JSON.parse(t); } catch (_) { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  if (Array.isArray(o.attachments)) return o.attachments.length;
  if (Array.isArray(o.attachmentIds)) return o.attachmentIds.length;
  return 0;
}

/**
 * tool_input.attachments 的合計位元組數（base64 → bytes 粗估：len * 3/4）。
 * 非陣列、content 不是字串 → 當 0 計（fail-open：估不出就不擋）。
 */
function attachmentsTotalBytes(input) {
  if (!input || !Array.isArray(input.attachments)) return 0;
  let total = 0;
  for (const a of input.attachments) {
    if (a && typeof a.content === 'string') total += Math.floor(a.content.length * 3 / 4);
  }
  return total;
}


/**
 * 信裡的附件清單（<ol>／<ul><li>）與這次實際帶的 attachments 對不上。
 *
 * 2026-10-11 使用者回報：信裡的附件清單列了 3 個檔，草稿實際只附 2 個。
 * 序號已經強制用 <ol><li>（handTypedLists），清單項數因此可以機械數出來，
 * 拿來對 attachments 的個數與檔名。
 *
 * 認定「附件清單」：清單開頭標籤之前最後一個非空行（行界：<br>／<div>／清單結束）
 *   整行是短標題（LIST_LABEL）——對應範本「附件 N 份：」「隨信附上三份檔案：」。
 *   只看我方內文（切掉 gmail_quote／<blockquote>／<pre>／註解）。
 * 項數只數第一層 <li>（子清單是該檔的補充說明）；含 <a href> 的項目當成連結交付（雲端硬碟等），不計入。
 *
 * 回傳 null＝沒有附件清單或判不出（放行）；否則
 *   { items, labelCount, attached, problems: [字串…] }，problems 為空表示對得上。
 * 判準（任一成立即列入 problems）：
 *   ① 標題寫的份數（附件 3 份）≠ 清單項數
 *   ② 有帶 attachments，但清單項數 ≠ 實際附件數（inline 圖不算）
 *   ③ 有帶 attachments，清單項目裡寫了檔名（有副檔名），附件裡卻沒有這個檔
 * attachments 為空時只查 ①——走瀏覽器上傳的流程會先建無附件草稿，個數交給 (H) 提醒。
 */
// 標題列整行就是一個短標題：「附件 3 份：」「隨信附上三份檔案：」「附件如下」「Attachments:」。
// 中間有逗號句號的是一般句子（「附件裡的報告比較了三方案，步驟如下：」），不算。
const LIST_LABEL = /^(?:(?:隨信|另|一併|本信)?附(?:件|檔|上)[^，。,.!！？?]{0,12}[：:]?|(?:attachments?|attached)[^.,]{0,20}:?)$/i;
const CN_NUM = { 一: 1, 兩: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const FILE_TOKEN = /[^\s<>「」『』"'，、：:（()）]+\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|7z|rar|txt|md|png|jpe?g|gif|sql|json|xml|html?|log|py|js|sh|bat|ps1|conf|ini|yml|yaml)(?![\w])/gi;

function decodeEntities(s) {
  return s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
function visible(s) { return decodeEntities(String(s).replace(/<[^<>]*>/g, '')); }

function parseCount(label) {
  const m = /(\d{1,2}|[一兩二三四五六七八九十]+)\s*(?:份|個|件|支|項|檔)/.exec(label);
  if (!m) return null;
  if (/^\d+$/.test(m[1])) return parseInt(m[1], 10);
  const t = m[1];
  if (t === '十') return 10;
  if (t.length === 2 && t[0] === '十') return 10 + (CN_NUM[t[1]] || 0);
  if (t.length === 1) return CN_NUM[t] || null;
  return null;
}

/** htmlBody → 附件清單 { items:[{html,text,isLink,files}], labelCount }；沒有附件清單回 null。 */
function parseAttachmentList(html) {
  let s = typeof html === 'string' ? html : '';
  if (!s) return null;
  if (s.length > 200000) s = s.slice(0, 200000);
  const q = s.indexOf('gmail_quote');
  if (q !== -1) {
    const lt = s.lastIndexOf('<', q);
    s = s.slice(0, lt === -1 ? q : lt);
  }
  s = s.replace(/<!--[\s\S]*?-->/g, '')
       .replace(/<pre\b[\s\S]*?<\/pre\s*>/gi, '')
       .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, '');

  const raw = [];
  let labelCount = null;
  let found = false;
  const listOpen = /<(ol|ul)\b[^<>]*>/gi;
  let m;
  while ((m = listOpen.exec(s))) {
    const before = s.slice(0, m.index);
    // 已經在別的清單裡面（巢狀）就不是標題列
    const depthBefore = (before.match(/<(?:ol|ul)\b/gi) || []).length - (before.match(/<\/(?:ol|ul)\s*>/gi) || []).length;
    if (depthBefore > 0) continue;
    // 標題列＝清單開頭之前最後一個非空的行（行界：<br>、<div>、清單／表格結束）
    const lines = before.split(/<br\s*\/?>|<div\b[^<>]*>|<\/(?:ol|ul|li|div|table)\s*>/i);
    let label = '';
    for (let i = lines.length - 1; i >= 0 && !label; i--) label = visible(lines[i]).trim();
    if (!LIST_LABEL.test(label)) continue;

    // 走到配對的結束標籤，收第一層 <li> 的內容
    const tagRe = /<(\/?)(ol|ul|li)\b[^<>]*>/gi;
    tagRe.lastIndex = m.index + m[0].length;
    let depth = 1, liStart = -1, t, end = s.length;
    while ((t = tagRe.exec(s))) {
      const closing = t[1] === '/', name = t[2].toLowerCase();
      if (name === 'li') {
        if (depth !== 1) continue;
        if (!closing) {
          if (liStart !== -1) raw.push(s.slice(liStart, t.index));   // 沒寫 </li> 的上一項
          liStart = t.index + t[0].length;
        } else if (liStart !== -1) { raw.push(s.slice(liStart, t.index)); liStart = -1; }
        continue;
      }
      if (!closing) { depth++; continue; }
      depth--;
      if (depth === 0) { end = t.index; break; }
    }
    if (liStart !== -1) raw.push(s.slice(liStart, end));
    const n = parseCount(label);
    if (n !== null) labelCount = (labelCount || 0) + n;
    found = true;
    listOpen.lastIndex = end;
  }
  if (!found) return null;
  const items = raw.map((h) => {
    const text = visible(h);
    return {
      html: h,
      text: text.trim().slice(0, 60),
      isLink: /<a\b[^<>]*href=/i.test(h),
      files: (text.match(FILE_TOKEN) || []).map((x) => x.toLowerCase()),
      lower: text.toLowerCase(),
    };
  });
  return { items, labelCount };
}

/**
 * 清單 vs 實際交付的檔名（attachments 的 filename，或瀏覽器上傳的檔名）。
 * what：「附了」／「上傳了」，只影響訊息用字。回傳 problems 陣列（空＝對得上）。
 */
function compareAttachmentList(list, filenames, what) {
  const problems = [];
  const fileItems = list.items.filter((it) => !it.isLink);
  const names = filenames.map((n) => String(n || '').toLowerCase());
  if (list.labelCount !== null && list.labelCount !== list.items.length) {
    problems.push(`標題寫 ${list.labelCount} 份，清單卻列了 ${list.items.length} 項`);
  }
  if (!filenames.length) return problems;
  if (fileItems.length !== filenames.length) {
    problems.push(`清單列了 ${fileItems.length} 個檔，實際${what} ${filenames.length} 個`);
  }
  for (const it of fileItems) {
    for (const tok of it.files) {
      if (!names.some((nm) => nm && (nm === tok || nm.endsWith(tok) || tok.endsWith(nm)))) {
        problems.push(`清單寫了「${tok}」，${what}的檔裡沒有它`);
      }
    }
  }
  if (problems.length) {
    const text = fileItems.map((it) => it.lower).join('\n');
    for (let i = 0; i < names.length; i++) {
      if (names[i] && text.indexOf(names[i]) === -1) problems.push(`「${filenames[i]}」清單裡沒寫到`);
    }
  }
  return problems;
}

function attachmentListMismatch(input) {
  if (!input || typeof input !== 'object') return null;
  try {
    const list = parseAttachmentList(input.htmlBody);
    if (!list) return null;
    const atts = Array.isArray(input.attachments) ? input.attachments.filter((a) => a && a.inline !== true) : [];
    const attached = atts.map((a) => (typeof a.filename === 'string' && a.filename) || '(未命名)');
    return {
      items: list.items.map((it) => it.text),
      labelCount: list.labelCount, attached,
      problems: compareAttachmentList(list, attached, '附了'),
    };
  } catch (_) { return null; }
}


/**
 * 回覆草稿的原信附件殘留（replyDraftsNeedingCleanup）
 *
 * ── 為什麼會有這條（2026-11-20 實案）─────────────────────────
 * 用 replyToMessageId 掛原信串時，Gmail 伺服器端會把**原信的附件整批複製**進新草稿，
 * 那些檔不在 create_draft 的 attachments 參數裡，PreToolUse 完全看不到。
 * 這次對方信的簽名檔有兩張 logo（image001.png／image002.png）跟著進了回覆草稿，
 * 模型三次宣稱「讀回確認沒帶入」，使用者在 Gmail 畫面上才發現。
 *
 * ★ 關鍵事實（2026-11-20 實測三種 messageFormat 全部確認）：
 *   create_draft／get_draft 的回傳**一律不含 attachments／attachmentIds 欄位**
 *   （FULL_CONTENT 也沒有）。attachmentIds 只出現在 get_thread／search_threads
 *   讀既有信件時。**所以 API 永遠驗不到草稿附件，resultAttachmentCount 對草稿恆為 0。**
 *   任何「我讀回確認過附件沒帶入」的說法都是假的——只能從瀏覽器看。
 *
 * ── 判準 ─────────────────────────────────────────────────────
 * 本回合（start 之後）有成功的 create_draft 且 tool_input.replyToMessageId 非空
 *   → 該草稿必有原信附件殘留的風險，要求「實際去瀏覽器看過」：
 *      合格證據＝該草稿建立之後，有一次導覽到它的 viewUrl（nav 事件 draft 命中）。
 *      沒有 → 列為 problem。
 * 瀏覽器工具不可用時由呼叫端退回「提醒」（見 upload-count-gate 的 browserSeen）。
 *
 * @param events  collect() 產出的事件陣列（含 kind/idx/input/draft/isUpdate）
 * @param ok      (e) => 該事件沒出錯
 * @param start   本回合起點 index
 * @returns {Array<{draft:string, replyTo:string}>} 需要查看而沒查看的回覆草稿
 */
function replyDraftsNeedingCleanup(events, ok, start) {
  if (!Array.isArray(events)) return [];
  const need = [];
  for (const e of events) {
    if (!e || e.kind !== 'write' || e.idx <= start) continue;
    if (e.isUpdate) continue;                       // 只有 create_draft 會觸發伺服器端複製
    if (typeof ok === 'function' && !ok(e)) continue;
    const replyTo = safeStr(e.input && e.input.replyToMessageId);
    if (!replyTo) continue;
    const draft = safeStr(e.draft);
    if (!draft) continue;                           // 抽不到 id 就放行（fail-open）
    const visited = events.some((n) => n && n.kind === 'nav' && n.idx > e.idx && safeStr(n.draft) === draft);
    if (!visited) need.push({ draft, replyTo });
  }
  const seen = new Set();
  return need.filter((n) => (seen.has(n.draft) ? false : (seen.add(n.draft), true)));
}


// ---- 簽名檔 ----
// 2026-10-21 實測：create_draft 預設不帶 Gmail 網頁簽名檔，要 includeSignature: true 才會附上
// （回覆草稿同樣有效）；update_draft 沒有這個參數，帶新的 htmlBody／body 會整段取代內文、
// 簽名檔跟著消失。簽名檔在 htmlBody 裡是 <div class="gmail_signature">。
const SIGNATURE_MARK = /class\s*=\s*["'][^"']*\bgmail_signature\b/i;

function hasSignature(html) { return SIGNATURE_MARK.test(safeStr(html)); }

// 把 htmlBody 裡整段簽名檔（<div class="gmail_signature" …> 到配對的 </div>）拿掉。
// 內容掃描（機敏字、佔位符、標籤白名單、日報內容閘）掃的是「這次寫的正文」——簽名檔是使用者
// 自己在 Gmail 設定的固定內容，裡面的電話、email、<span style> 不是本次產出，不該被報。
// （本函式與 gmail-draft-link-gate.js 的副本逐字相同，由 tests/signature-gate.test.js 比對，所以不改寫。
//   屬性段用 [^<>]，大量 '<div ' 沒有 '>' 時不會二次方回溯。段落閘不呼叫它，改用下方 scanTags。）
function stripSignature(html) {
  let s = safeStr(html);
  // 每輪剝掉一份、s 一定變短，所以迴圈必然結束；上限只是保險
  for (let guard = 0; guard < 1000; guard++) {
    const m = /<div\b[^<>]*class\s*=\s*["'][^"'<]*\bgmail_signature\b[^<>]*>/i.exec(s);
    if (!m) break;
    const re = /<\/?div\b[^<>]*>/gi;
    re.lastIndex = m.index;
    let depth = 0, end = -1, t;
    while ((t = re.exec(s))) {
      depth += t[0][1] === '/' ? -1 : 1;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    // 找不到配對的 </div> 就不剝：寧可把簽名當正文多報，也不要把後面的內容一起藏起來躲過內容閘
    if (end === -1) break;
    s = s.slice(0, m.index) + s.slice(end);
  }
  return s;
}

/**
 * 單趟掃出 htmlBody 裡「真正的標籤」，逐個回呼 cb({ name, isClose, selfClose, start, end, inner })。
 *   name：小寫標籤名（完整讀到底：<pre>／<param>／<p:custom> 不是 'p'）
 *   start／end：標籤在字串裡的 [起點, 終點)；inner：標籤名之後到 '>' 之前的原文（屬性區）
 * 規則：
 *   - HTML 註解整段跳過（<!-- <p> --> 不是標籤）
 *   - 標籤內引號裡的 > 不算結尾、屬性值裡的 <p>（<a title="<p>">）不是標籤
 *   - 沒有收尾 '>' 的「標籤」（掃到字串結尾）不算標籤，瀏覽器也不會把它當標籤渲染
 *   - &lt;p&gt; 是文字，不算
 * ★ 為什麼是字元掃描、不是正則（2026-11-03 獨立審查實測）：
 *   引用區原本用 /<div\b[^>]*class=…/ 這類正則剝，輸入裡沒有 '>' 時 [^>]* 吞到結尾再逐字回溯，
 *   每個起點 O(n)、整體 O(n²)——'<div '.repeat(50000)（250 KB）要跑 19 秒、超過 hook 的 15 秒
 *   timeout 被中止＝deny 閘靜默失效。單趟掃描每個字元只看一次，同一輸入 <100 ms。
 *   stripSignature()（既有、Stop 閘有逐字副本）仍是正則版，段落閘不呼叫它，改由本掃描器一併剝簽名檔。
 */
function scanTags(s, cb) {
  const n = s.length;
  let i = 0;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    if (s.startsWith('<!--', lt)) {
      const close = s.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    let j = lt + 1;
    const isClose = s[j] === '/';
    if (isClose) j++;
    if (!/[A-Za-z]/.test(s[j] || '')) { i = lt + 1; continue; }
    let k = j;
    while (k < n && /[A-Za-z0-9:-]/.test(s[k])) k++;
    const name = s.slice(j, k).toLowerCase();
    let q = 0, e = k;
    while (e < n) {
      const c = s[e];
      if (q) { if (c === q) q = 0; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '>') break;
      e++;
    }
    if (e >= n) break;                         // 沒有收尾的 '>'：不是標籤，後面也不會再有完整標籤
    const inner = s.slice(k, e);
    const selfClose = !isClose && inner.trimEnd().endsWith('/');
    cb({ name, isClose, selfClose, start: lt, end: e + 1, inner });
    i = e + 1;
  }
}

// 引用區與簽名檔：回覆草稿 get_draft 讀回時，原信整段包在 <div class="gmail_quote …">（內含 <blockquote>），
// 舊版 Gmail 另有 <div class="gmail_extra">、署名行是 <div class="gmail_attr">；簽名檔是
// <div class="gmail_signature">。對方用 Outlook 寫的原信裡滿是 <p class="MsoNormal">、簽名檔裡也可能有
// <p>——那都不是本次寫的正文，段落閘不能擋它。
// 配對規則：開頭之後同名標籤開一個深度加一、關一個減一，回到 0 就整段剝掉；自閉合（<div/>）不計深度。
// 找不到配對的結束標籤就不剝：寧可把那段當正文多報，也不要把後面的內容一起藏起來躲過閘。
// 判斷「是不是引用區開頭」只看該標籤自己的屬性區，且屬性區超過 2000 字元就不當引用區開頭
// （Gmail 真實的 gmail_quote／gmail_signature 標籤都很短；超長屬性區只會是惡意或壞掉的輸入，
//   讓正則去跑它才會變成二次方）。
const QUOTE_CLASS_RE = /class\s*=\s*["'][^"']*\bgmail_(?:quote|extra|attr|signature)/i;
function stripQuotedRegions(html) {
  const s = safeStr(html);
  const drop = [];
  let region = null;
  try {
    scanTags(s, (t) => {
      if (!region) {
        if (t.isClose || t.selfClose) return;
        const isQuoteDiv = t.name === 'div' && t.inner.length <= 2000 && QUOTE_CLASS_RE.test(t.inner);
        if (isQuoteDiv || t.name === 'blockquote') region = { name: t.name, start: t.start, depth: 1 };
        return;
      }
      if (t.name !== region.name || t.selfClose) return;
      if (t.isClose) {
        region.depth--;
        if (region.depth === 0) { drop.push([region.start, t.end]); region = null; }
      } else {
        region.depth++;
      }
    });
  } catch (_) { return s; }
  if (!drop.length) return s;
  let out = '', pos = 0;
  for (const [a, b] of drop) { out += s.slice(pos, a); pos = b; }
  return out + s.slice(pos);
}

/**
 * htmlBody 裡真正的 <p> 開頭標籤（回傳每一處的標籤原文，例如 '<p>'、'<p class="MsoNormal">'）。
 *
 * 為什麼單獨一支、而且要硬擋（2026-11-03 實案）：
 *   SKILL.md 自 0.18.0 就寫「禁止用 <p>」，PostToolUse 閘的標籤白名單也會報 <p>——但那是提醒。
 *   2026-11-03 回覆草稿寫成 <p>Hi Soloment,<br>…</p>\n\n<p>…</p>，PostToolUse 當場提醒了
 *   「白名單以外：<p>」，模型照樣交付；Gmail 把 <p> 的上下邊距原樣顯示，收件人列和稱謂行之間
 *   空出一大段、每段之間也多一截，使用者截圖退件（原話「你為什麼有padding」）。
 *   同一個 session 這句提醒出現過 9 次都沒被理。提醒擋不住就改成 PreToolUse deny。
 *
 * 判準走 scanTags 的單趟掃描：大小寫不分（<P>）、換行後接屬性（<p\nclass=…>）、自閉合（<p/>）都算；
 * 只看開頭標籤，孤兒 </p> 不報（沒有開頭就不會撐出邊距）。只掃前 200000 字元（與 scanBanned 同一道
 * 長度兜底；Gmail 草稿正文遠小於此）。呼叫端先用 stripQuotedRegions 把引用區與簽名檔剝掉再餵進來。
 */
function paragraphTags(html) {
  const found = [];
  try {
    const src = safeStr(html);
    const s = src.length > 200000 ? src.slice(0, 200000) : src;
    scanTags(s, (t) => {
      if (t.name !== 'p' || t.isClose) return;
      const raw = s.slice(t.start, t.end);
      found.push(raw.length > 40 ? raw.slice(0, 40) + '…' : raw);
    });
  } catch (_) { return []; }
  return found;
}

// 每封草稿的簽名狀態記在共用狀態檔：sig:<id>＝目前有簽名檔、nosig:<id>＝讀回確認沒有。
// 由 gmail-draft-posttool-gate 在 get_draft 讀回／寫入成功時記，gmail-draft-signature-gate 讀。
function signatureState(st, draftId) {
  if (!st || !draftId) return null;
  if (st.warned.indexOf('sig:' + draftId) !== -1) return 'sig';
  if (st.warned.indexOf('nosig:' + draftId) !== -1) return 'nosig';
  return null;
}
function setSignatureState(st, draftId, has) {
  if (!st || !draftId) return false;
  const on = (has ? 'sig:' : 'nosig:') + draftId, off = (has ? 'nosig:' : 'sig:') + draftId;
  let changed = false;
  const i = st.warned.indexOf(off);
  if (i !== -1) { st.warned.splice(i, 1); changed = true; }
  if (st.warned.indexOf(on) === -1) { st.warned.push(on); changed = true; }
  return changed;
}

// 回傳問題字串；沒問題回 null。toolSuffix：'create_draft'／'update_draft'。
// sigState：update_draft 用，這封草稿目前的簽名狀態（'sig'／'nosig'／null＝不知道）。
function signatureProblem(toolSuffix, input, sigState) {
  if (!input || typeof input !== 'object') return null;
  const html = safeStr(input.htmlBody);
  const hasMark = hasSignature(html);
  if (toolSuffix === 'create_draft') {
    if (input.includeSignature === true) {
      return hasMark ? 'htmlBody 已含簽名檔（gmail_signature），又帶 includeSignature: true，會出現兩份' : null;
    }
    return hasMark ? null : '沒帶 includeSignature: true，草稿不會有使用者的簽名檔（create_draft 預設不加）';
  }
  if (toolSuffix === 'update_draft') {
    const touchesBody = html.trim() !== '' || safeStr(input.body).trim() !== '';
    if (!touchesBody || hasMark) return null;
    if (sigState === 'nosig') return null;     // 讀回確認原本就沒有簽名檔，沒東西可弄丟
    if (sigState === null || sigState === undefined) {
      return '不知道這封草稿目前有沒有簽名檔（狀態檔裡沒有它的讀回紀錄），update_draft 會整段取代內文';
    }
    return html.trim() === ''
      ? '只帶 body（純文字）會清掉 HTML 內文，簽名檔一起消失'
      : '新的 htmlBody 沒有簽名檔（gmail_signature）；update_draft 會整段取代內文，簽名檔會消失';
  }
  return null;
}


/* ───────────────────────────── 稱謂行後不留空行（greeting-gate） ─────────────────────────────
 * 使用者固定偏好（SKILL.md 第一步要點 2、第三步之三格式）：稱謂行「Hi X,」下一行直接接正文，中間不空行。
 * 規則自 0.x 起就寫在 SKILL.md，但只是自律：2026-11-04 回覆草稿又寫成「Hi Tina,」＋空行（先是
 * create_draft 的 body 寫 "Hi Tina,\n\n…"，Gmail 工具斷線後改在 Chrome 用 javascript_tool 寫
 * ["Hi Tina,","",…]，兩條路都沒有閘），使用者截圖退件「怎麼又有信第二行是空白」。改成機制閘。
 *
 * 三個判準，三種輸入：
 *   greetingGapText(body)      純文字（Gmail 的 body）：第一個非空行是稱謂行、下一行是空行
 *   greetingGapHtml(html)      HTML（Gmail 的 htmlBody）：剝掉引用區與簽名檔後，開頭的稱謂行到下一段文字之間
 *                              有兩個以上的換行（<br><br>、<br>&nbsp;<br>、</div><div><br></div><div>…）
 *   greetingGapInStrings(obj)  瀏覽器打字類工具的參數：任一字串值裡「稱謂＋空行」（真換行、字面 \n\n、
 *                              <br><br>、逐行陣列 "Hi X,","",）——內容不經 Gmail 工具，只能從工具參數看
 * 稱謂行：Hi／Hello／Hey／Dear 開頭（後面可接稱呼、半形或全形逗號／冒號），或「X 您好／你好」。
 * 只看「開頭那一行」（純文字與 HTML）：引用區裡對方信的稱謂、正文中間引述的「Hi」都不算。
 * 全部 FAIL-SAFE：輸入不是字串／解析不了 → 回 null（放行）。
 */
const GREETING_LINE_RE = /^(?:(?:hi|hello|hey|dear)\b[^,，:：]{0,60}|[^,，:：]{0,20}(?:您好|你好))\s*[,，:：]?\s*$/i;
function isGreeting(line) {
  const t = safeStr(line).replace(/\u00a0/g, ' ').trim();
  return t.length > 0 && t.length <= 80 && GREETING_LINE_RE.test(t);
}

function greetingGapText(body) {
  const lines = safeStr(body).slice(0, 20000).replace(/\r\n?/g, '\n').split('\n');
  const blank = (l) => !safeStr(l).replace(/\u00a0/g, ' ').trim();
  let i = 0;
  while (i < lines.length && blank(lines[i])) i++;
  if (i >= lines.length || !isGreeting(lines[i])) return null;
  if (i + 1 >= lines.length || !blank(lines[i + 1])) return null;
  return { greeting: lines[i].trim(), how: '稱謂行的下一行是空行' };
}

const GREETING_INLINE_TAGS = new Set(['span', 'font', 'b', 'strong', 'i', 'em', 'u', 'a', 'small', 'sup', 'sub', 'wbr']);
const GREETING_STOP_TAGS = new Set(['ol', 'ul', 'table', 'pre', 'blockquote', 'hr', 'p', 'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
function decodeEntities(t) {
  return t.replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&amp;/gi, '&');
}
/**
 * 把 HTML 開頭依「行」建模：稱謂文字 → 到下一段文字之間算幾個換行。
 *   <br>：+1；但 <br> 後面緊接 </div>（區塊結尾的 br）瀏覽器不畫，+0
 *   區塊邊界：連續的 </div>／<div …>（中間只有空白）算一次 +1（</div><div> 是換行；<div><br></div> 是空行，
 *             由「邊界 +1、br 被收掉、再一個邊界 +1」合計 2 抓到）
 *   行內標籤（span／b／a…）與空白、&nbsp; 不算
 *   碰到清單／表格等區塊標籤就停，用當下的計數判
 * 換行 ≥ 2 ＝ 稱謂行與正文之間有空行。只看前 6000 字元（稱謂在開頭；也避免長輸入拖慢）。
 */
function greetingGapHtml(html) {
  const own = stripQuotedRegions(safeStr(html)).slice(0, 6000);
  const tokens = [];
  let pos = 0;
  try {
    scanTags(own, (t) => {
      if (t.start > pos) tokens.push({ text: own.slice(pos, t.start) });
      tokens.push({ tag: t.name, isClose: t.isClose, selfClose: t.selfClose });
      pos = t.end;
    });
  } catch (_) { return null; }
  if (pos < own.length) tokens.push({ text: own.slice(pos) });
  const isWs = (tok) => tok.text !== undefined && !decodeEntities(tok.text).replace(/\u00a0/g, ' ').trim();
  const isInline = (tok) => tok.tag !== undefined && GREETING_INLINE_TAGS.has(tok.tag);
  const isBoundary = (tok) => tok.tag === 'div' && !tok.selfClose;

  // 第一階段：收集開頭的文字直到第一個換行／區塊邊界／停止標籤
  let k = 0, greeting = '', started = false;
  for (; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.text !== undefined) { const d = decodeEntities(tok.text); if (d.trim()) started = true; greeting += d; continue; }
    if (isInline(tok)) continue;
    if (tok.tag === 'br') break;
    if (isBoundary(tok)) { if (started) break; continue; }   // 開頭的包裹 <div dir="ltr"> 跳過
    if (GREETING_STOP_TAGS.has(tok.tag)) break;
    // 其他標籤（font／style…）當行內
  }
  if (!isGreeting(greeting)) return null;

  // 第二階段：數到下一段文字之前有幾個換行
  let breaks = 0, inBoundaryRun = false;
  const nextNonWs = (from) => { for (let j = from; j < tokens.length; j++) if (!isWs(tokens[j])) return tokens[j]; return null; };
  for (; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.text !== undefined) { if (isWs(tok)) continue; break; }   // 下一段文字：停
    if (isInline(tok)) { inBoundaryRun = false; continue; }
    if (tok.tag === 'br') {
      inBoundaryRun = false;
      const nx = nextNonWs(k + 1);
      if (!(nx && nx.tag === 'div' && nx.isClose)) breaks++;
      continue;
    }
    if (isBoundary(tok)) { if (!inBoundaryRun) { breaks++; inBoundaryRun = true; } continue; }
    if (GREETING_STOP_TAGS.has(tok.tag)) break;
    inBoundaryRun = false;
  }
  if (breaks < 2) return null;
  return { greeting: greeting.trim(), how: '稱謂行和正文之間有 ' + breaks + ' 個換行（多出 ' + (breaks - 1) + ' 個空行）' };
}

// 瀏覽器打字類工具的參數裡，任一字串值出現「稱謂＋空行」。四種空行寫法：
//   真換行 \n\n、程式碼字串裡的字面 \\n\\n（含 \\r\\n）、<br><br>（中間可夾空白或 &nbsp;）、逐行陣列 "Hi X,","",
const GREETING_GAP_INLINE_RE = /(?:^|[\n"'`>\]\(])[ \t]*((?:Hi|Hello|Hey|Dear)(?:[ \u3000][^\n"'`<>,，:：\\]{1,60})?[,，:：]?)(?:\r?\n[ \t]*\r?\n|(?:\\r)?\\n[ \t]*(?:\\r)?\\n|<br\s*\/?>(?:\s|&nbsp;)*<br|["'`][ \t]*,[ \t]*(["'`])[ \t]*\2)/i;
function greetingGapInStrings(obj) {
  const seen = [];
  let budget = 300000;
  const walk = (v, depth) => {
    if (seen.length || depth > 12 || budget <= 0) return;
    if (typeof v === 'string') {
      budget -= v.length;
      const m = GREETING_GAP_INLINE_RE.exec(v.slice(0, 200000));
      if (m) seen.push({ greeting: m[1].trim(), how: '稱謂行後面接著空行' });
    } else if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); }
    else if (v && typeof v === 'object') { for (const key of Object.keys(v)) walk(v[key], depth + 1); }
  };
  try { walk(obj, 0); } catch (_) { return null; }
  return seen[0] || null;
}

/**
 * 瀏覽器打字類工具的參數裡，某個字串是「信的內文」且手打序號／列點（gmail-draft-format-gate 的瀏覽器分支）。
 *
 * ★ 為什麼要有：2026-12-16 實案——Gmail 工具被擋，改在 Gmail 網頁用 computer type 鍵入內文，
 *   「- 」「1.」全是手打；gmail-draft-format-gate 只掛 create_draft／update_draft，瀏覽器這條路沒人看，
 *   信就帶著手打列點寄出（使用者原話「為什麼不用 ol li」）。greeting-gate 早就把瀏覽器路徑納入，
 *   格式閘漏了同一件事。
 * 判準：字串必須「像一封信」（某行以 Hi／Hello／Hey／Dear 起頭，或中文稱謂行），再用 handTypedLists()
 *   的同一套判準（同類 ≥2 處才報）。不要求有稱謂就擋會誤傷在網頁裡鍵入的程式碼、YAML、Markdown。
 * 中文稱謂行（2026-12-16 補：2.7.6 只認英文起頭，「王經理 您好：」「您好，」開頭的中文信手打列點
 *   直接放行，跟稱謂閘 GREETING_LINE_RE 認「X 您好／你好」的定義不一致）：整行短（稱呼至多兩段、每段 ≤12 字），
 *   結尾是「您好／你好」加可選標點，後面就是換行／字串結尾／引號／標籤。稱呼裡不准有冒號、等號、
 *   引號、列點符號等——YAML 的「greeting: 您好」、程式碼的「您好世界」、文件句子「您好這是文件」
 *   都不算（後兩者「您好」後面還接著字，不是稱謂行結尾）。
 * 限制：每個字串各算各的——把每一行拆成很多次 type 呼叫就看不到；這是防手滑，不是沙箱。
 * 字面 \\n（程式碼字串裡的跳脫）先還原成真換行再判。
 */
const MAIL_GREETING_LINE_RE = /(?:^|[\n"'`>])[ \t]*(?:(?:Hi|Hello|Hey|Dear)(?![A-Za-z])|[^ \t\n"'`<>,，:：;；。！!？?\-—=.()[\]{}#*+/\\|]{0,12}?(?:[ \t][^ \t\n"'`<>,，:：;；。！!？?\-—=.()[\]{}#*+/\\|]{0,12}?)?[ \t]*(?:您好|你好)[ \t]*[,，:：。！!]?(?=[ \t]*(?:\n|$|["'`<>])))/i;
// anyText=true：呼叫端已知打字的地方是信件網站，不必再靠稱謂行判斷是不是信
function handTypedListsInStrings(obj, anyText) {
  let found = null;
  let budget = 300000;
  const walk = (v, depth) => {
    if (found || depth > 12 || budget <= 0) return;
    if (typeof v === 'string') {
      budget -= v.length;
      const s = v.slice(0, 200000).replace(/(?:\\r)?\\n/g, '\n');
      if (!anyText && !MAIL_GREETING_LINE_RE.test(s)) return;
      const r = handTypedLists(s);
      if (r.length) found = r;
    } else if (Array.isArray(v)) {
      // 逐行陣列 ["Hi X,","- 甲","- 乙"]：串成多行再判
      if (v.length && v.every((x) => typeof x === 'string')) {
        const joined = v.join('\n');
        budget -= joined.length;
        if (anyText || MAIL_GREETING_LINE_RE.test(joined)) { const r = handTypedLists(joined); if (r.length) { found = r; return; } }
      }
      for (const x of v) walk(x, depth + 1);
    } else if (v && typeof v === 'object') { for (const key of Object.keys(v)) walk(v[key], depth + 1); }
  };
  try { walk(obj, 0); } catch (_) { return null; }
  return found;
}

/**
 * 信裡把「資料來源」當轉述寫給客戶：「依網站介紹，曾任…」「據履歷顯示…」（gmail-draft-format-gate）。
 *
 * ★ 為什麼要有：2026-12-16 實案——使用者要把一位顧問推薦給客戶，我整理的內文寫成
 *   「依網站介紹，曾任 Shopee…」。信是以使用者的名義寄給客戶，使用者是在「推薦並擔保」這位人選，
 *   不是在轉述某個網頁；「依網站介紹」把推薦寫成旁觀者的轉述，等於當著客戶的面說「這些是網頁寫的，我沒確認」。
 *   使用者原話：「我是要給客戶講耶，你要代替我寫。」
 * 判準（窄，避免誤傷）：「依／據／根據／按／照」＋（其／該／對方…）＋（個人）網站／履歷／簡介／公開資料／頁面，
 *   後面緊接「介紹／所載／所述／所示／顯示／說明／寫的」；另有「網站上寫／提到」。
 *   「依您提供的履歷」「依官網公告」不算（中間有別的字、或後面不是這組詞）。
 * 做法：改成肯定句直述事實（「曾任 Shopee 新加坡的…」），來源只在需要讓客戶自己查證時附連結
 *   （「個人網站：https://…」）。查不到、沒把握的事實不要寫進信，而不是加「依…」來卸責——
 *   那類事實要在對話裡跟使用者說，由他決定寫不寫。
 * 只看我方寫的內文：htmlBody 剝掉引用區與簽名檔、去標籤；body 原樣。回傳命中的片語（最多 3 個），空陣列＝沒問題。
 */
// 判準分三個部分（寫太寬會誤擋正常信件，逐字補例外又永遠補不完，所以用結構排除）：
//  開頭：根據／依據／依照／按照／依／據。單字的「按」「照」不當開頭（參照、對照、拍照、按數量計價都不是轉述）
//  P1 明指第三者（他的／她的／對方／顧問）＋任何來源名詞＋轉述動詞：「依他的網站介紹」
//  P2 「其／該」只接人物類來源（個人網站、履歷、簡介）：「依其個人網站所載」；「依該網站顯示的錯誤訊息」是技術句
//  P3 沒有限定詞：網站／官網／頁面／簡介＋介紹（實案原句「依網站介紹」）
//  P4 沒有限定詞：履歷／簡歷／公開資料＋所載／所述／顯示／介紹／說明
//  P5 「其／該／他的…網站上寫／提到／所載」；「寫入」「寫成」不算
// 「介紹頁／介紹區塊／介紹影片／說明會／說明文件」是名詞，不算。
// 指示句（同一個子句裡出現「請」或「煩」）不算，由 sourceAttribution() 排除。
const SRC_LEAD = '(?:根據|依據|依照|按照|依|(?<![根依數收單票憑佔占])據)';
const SRC_PERSON = '(?:他的?|她的?|對方的?|顧問的?)';
const SRC_VERB = '(?:所載|所述|所示|顯示|寫的|寫道|的?介紹(?![頁區影文欄])|說明(?![會文頁書欄]))';
const SOURCE_ATTRIBUTION_RE = new RegExp(
  SRC_LEAD + SRC_PERSON + '(?:個人)?(?:網站|網頁|官網|履歷表?|簡歷|簡介|公開資料|頁面)(?:上的?|中的?)?' + SRC_VERB +
  '|' + SRC_LEAD + '[其該](?:個人(?:網站|網頁)|履歷表?|簡歷|簡介)(?:上的?|中的?)?' + SRC_VERB +
  '|' + SRC_LEAD + '(?:個人)?(?:網站|網頁|官網|頁面|簡介)(?:上的?|中的?)?的?介紹(?![頁區影文欄])' +
  '|' + SRC_LEAD + '(?:個人)?(?:履歷表?|簡歷|公開資料)(?:上的?|中的?)?(?:所載|所述|所示|顯示|的?介紹(?![頁區影文欄])|說明(?![會文頁書欄]))' +
  '|(?:其|該|他的?|她的?|對方的?|顧問的?)(?:個人)?(?:網站|網頁)上(?:寫(?![入作成])|提到|所載|所述)', 'g');
const SRC_CLAUSE_BREAK = /[\n。，、；：！？,;:!?()（）「」]/;
function sourceAttribution(text, isHtml) {
  try {
    let s = String(text || '');
    if (s.length > 200000) s = s.slice(0, 200000);
    if (isHtml) {
      // 區塊標籤換成換行、行內標籤（<b> 等）直接拿掉：「依<b>網站介紹</b>」不能被標籤切開
      s = stripSignature(stripQuotedRegions(s))
        // 先只認「完整的標籤」並把引號當一個整體：屬性值裡的 '<'、'>' 不會留下半個開標籤，
        // 正文裡不成對的引號在標籤外，碰不到。認不出來的殘缺標籤交給下一步。
        .replace(/<\/?([A-Za-z][A-Za-z0-9:-]*)(?![A-Za-z0-9:-])(?:[^<>"']|"[^"]*"|'[^']*')*>/g,
          (m, name) => (/^(?:br|hr|div|li|p|ul|ol|tr|td|th|table|blockquote|h[1-6])$/i.test(name) ? '\n' : ''))
        .replace(/<[^<>]*>/g, '');   // [^<>]：遇到下一個 < 就停，避免大量 < 沒有 > 時每個起點都掃到結尾（二次方）
    } else {
      const cut = s.search(/\n[ \t]*On .{0,200}wrote:|\n[ \t]*>/);
      if (cut !== -1) s = s.slice(0, cut);
    }
    s = s.replace(/(?:\\r)?\\n/g, '\n');
    // 中文字之間的空白不影響語意：「依 網站 介紹」視同「依網站介紹」
    s = s.replace(/&nbsp;/g, ' ').replace(/([一-鿿])[ \t 　]+(?=[一-鿿])/g, '$1');
    const out = [];
    // 先按標點切成子句再比對：同一子句裡、命中點之前有「請／煩」＝叫對方照做的指示句
    // （請依…、麻煩您依照…、煩請參考依…）。整個子句都算，不設回看字數上限。
    for (const clause of s.split(SRC_CLAUSE_BREAK)) {
      const ask = clause.search(/[請煩]/);
      for (const m of clause.matchAll(SOURCE_ATTRIBUTION_RE)) {
        if (ask !== -1 && ask < m.index) break;
        if (!out.includes(m[0])) out.push(m[0]);
        if (out.length >= 3) return out;
      }
    }
    return out;
  } catch (_) { return []; }
}
/**
 * 瀏覽器鍵入版：字串要「像一封信」（英文稱謂起頭或中文稱謂行）才判，同 handTypedListsInStrings。
 * anyText=true：呼叫端已知打字的地方是信件網站，不必再靠稱謂行判斷是不是信
 * （2026-12-17 補：片語閘原本只認稱謂行，Gmail 分頁續打正文無稱謂就漏、Docs 分頁帶稱謂反而誤擋；
 * 清單閘 2.7.9 已改看分頁網站，片語閘比照）。
 */
function sourceAttributionInStrings(obj, anyText) {
  let found = null;
  let budget = 300000;
  const walk = (v, depth) => {
    if (found || depth > 12 || budget <= 0) return;
    if (typeof v === 'string') {
      budget -= v.length;
      const s = v.slice(0, 200000).replace(/(?:\\r)?\\n/g, '\n');
      if (!anyText && !MAIL_GREETING_LINE_RE.test(s)) return;
      const r = sourceAttribution(s, false);
      if (r.length) found = r;
    } else if (Array.isArray(v)) {
      // 逐行陣列 ["王經理 您好：","依網站介紹…"]：串成多行再判，同 handTypedListsInStrings
      if (v.length && v.every((x) => typeof x === 'string')) {
        const joined = v.join('\n');
        budget -= joined.length;
        if (anyText || MAIL_GREETING_LINE_RE.test(joined)) {
          const r = sourceAttribution(joined, false);
          if (r.length) { found = r; return; }
        }
      }
      for (const x of v) walk(x, depth + 1);
    } else if (v && typeof v === 'object') { for (const key of Object.keys(v)) walk(v[key], depth + 1); }
  };
  try { walk(obj, 0); } catch (_) { return null; }
  return found;
}

/**
 * ── 「開新草稿再刪舊的」繞過 stale 閘（gmail-draft-stale-gate 的延伸）──
 *
 * 2026-11-13 實案：使用者在 Gmail 介面刪掉草稿開頭的稱謂，模型要改另一處時沒有
 * update_draft，而是拿自己手上的舊文字 create_draft 開一封新的、再 delete_draft
 * 刪掉舊的——stale 閘只掛 update_draft，整條路完全沒被攔，使用者的修改被洗掉，
 * 而且 delete_draft 是永久刪除，原本那一版救不回來。
 *
 * 做法：寫入成功時除了 stale:<id>，再記幾筆「這封未讀回草稿的身分」：
 *   staleref:<id>|thread=<threadId>   回傳的信串
 *   staleref:<id>|reply=<replyToMessageId>   建立時回覆的那封信
 *   staleref:<id>|subj=<正規化主旨>
 * create_draft 前比對這些身分，命中「還沒讀回」的舊草稿就擋；
 * delete_draft 前看 stale:<id>，沒讀回就擋。讀回帶 htmlBody 或刪除成功時一併銷帳。
 */
function normSubject(s) {
  let t = safeStr(s).trim();
  // 反覆剝掉回覆／轉寄前綴，「RE: 環境設定」與「環境設定」視為同一封
  for (let i = 0; i < 5; i++) {
    const n = t.replace(/^(?:re|fw|fwd|回覆|回复|轉寄|转发)\s*[:：]\s*/i, '');
    if (n === t) break;
    t = n;
  }
  return t.replace(/\s+/g, ' ').toLowerCase();
}

// 這次寫入（或即將寫入）的草稿可辨識身分，回傳 ['thread=…','reply=…','subj=…'] 的子集
function draftRefs(toolInput, resultObj) {
  const refs = [];
  const ti = (toolInput && typeof toolInput === 'object') ? toolInput : {};
  const ro = (resultObj && typeof resultObj === 'object') ? resultObj : {};
  const thread = safeStr(ro.threadId) || safeStr(ti.threadId);
  if (thread) refs.push('thread=' + thread);
  const reply = safeStr(ti.replyToMessageId);
  if (reply) refs.push('reply=' + reply);
  const subj = normSubject(ti.subject);
  if (subj) refs.push('subj=' + subj);
  return refs;
}

function addStaleRefs(st, draftId, refs) {
  let changed = false;
  for (const r of refs) {
    const key = 'staleref:' + draftId + '|' + r;
    if (st.warned.indexOf(key) === -1) { st.warned.push(key); changed = true; }
  }
  return changed;
}

// 讀回／刪除後銷掉這封草稿的 stale 與全部 staleref
function clearStale(st, draftId) {
  const before = st.warned.length;
  const pre = 'staleref:' + draftId + '|';
  st.warned = st.warned.filter((k) => k !== 'stale:' + draftId && k.indexOf(pre) !== 0);
  return st.warned.length !== before;
}

/**
 * 即將 create_draft 的這封，和哪些「寫入後還沒讀回」的草稿是同一封信？
 * 比對規則：新草稿的 reply 對上舊草稿的 reply 或 thread（第一封信的 message id 常等於 thread id）、
 * 或兩者主旨正規化後相同。只回傳 stale:<id> 仍在的（已讀回的不算衝突）。
 */
function staleConflicts(st, toolInput) {
  const ti = (toolInput && typeof toolInput === 'object') ? toolInput : {};
  const want = new Set();
  const reply = safeStr(ti.replyToMessageId);
  if (reply) { want.add('reply=' + reply); want.add('thread=' + reply); }
  const thread = safeStr(ti.threadId);
  if (thread) want.add('thread=' + thread);
  const subj = normSubject(ti.subject);
  if (subj) want.add('subj=' + subj);
  if (!want.size) return [];
  const hits = [];
  for (const k of st.warned) {
    if (k.indexOf('staleref:') !== 0) continue;
    const body = k.slice('staleref:'.length);
    const bar = body.indexOf('|');
    if (bar <= 0) continue;
    const id = body.slice(0, bar);
    if (!want.has(body.slice(bar + 1))) continue;
    if (st.warned.indexOf('stale:' + id) === -1) continue;
    if (hits.indexOf(id) === -1) hits.push(id);
  }
  return hits;
}


module.exports = {
  // 草稿覆蓋防護（gmail-draft-stale-gate）
  normSubject, draftRefs, addStaleRefs, clearStale, staleConflicts,
  // 簽名檔
  SIGNATURE_MARK, signatureProblem, hasSignature, stripSignature, signatureState, setSignatureState,
  // 引用區與段落標籤（gmail-draft-paragraph-gate）
  scanTags, stripQuotedRegions, paragraphTags,
  // 稱謂行後不留空行（greeting-gate）
  isGreeting, greetingGapText, greetingGapHtml, greetingGapInStrings,
  // 瀏覽器鍵入的手打序號列點（gmail-draft-format-gate 瀏覽器分支）
  handTypedListsInStrings,
  // 轉述資料來源的語氣（gmail-draft-format-gate）
  sourceAttribution, sourceAttributionInStrings,
  // 常數
  REWRITE_MARK, WRITE_TOOLS, READ_TOOL, BANNED, STATE_DIR,
  // 工具名 / 取值
  isGmailTool, draftText, hasUrl, safeStr, bareDomains,
  // 草稿正文結構與易讀性（gmail-draft-posttool-gate／gmail-draft-format-gate）
  ownBodyLines, ownAnchorTexts, lacksStructure, unexplainedJargon, emailJargon,
  // 七項判準
  detachedThreads, detachedReplyDrafts,
  findPlaceholders, disallowedTags, handTypedLists, findMarkdown, scanBanned,
  inspectDraftResult, resultHasBody, resultDraftId, resultText, visibleTextHasMark,
  // 狀態
  statePath, readState, writeState,
  // transcript
  isUserPromptLine,
  // 附件
  resultAttachmentCount, attachmentsTotalBytes, attachmentClaimWithoutFiles, attachmentListMismatch,
  parseAttachmentList, compareAttachmentList,
  replyDraftsNeedingCleanup,
};
