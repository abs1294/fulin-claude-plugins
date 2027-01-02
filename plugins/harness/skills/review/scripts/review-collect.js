#!/usr/bin/env node
// /harness:review 的收集腳本：從現場留下的紀錄，機械地抽出「harness 有沒有起作用」的數字與證據出處。
// 判讀交給模型；這支只負責「抽」，不下結論——抽取不靠模型讀逐字紀錄時的印象。
//
// 用法：
//   node review-collect.js <落點> [--since YYYY-MM-DD] [--transcripts <目錄>] [--out <檔.json>] [--probe]
//   <落點>：裝了 harness 的專案根目錄（有 .claude/harness/README.md）
//   --since：只看這天以後的 session（預設取安裝日：CLAUDE.md changelog 裡「建立」那一筆；0.10.0 起
//            changelog 拆出指令檔，找不到時再看 CLAUDE.changelog.md 與 .claude/harness/CHANGELOG.md，見 changelogEntries）
//   --transcripts：逐字紀錄目錄（預設 ~/.claude/projects/<落點換算的名稱>）
//   --include-install：連跑 /harness:init 的 session 與安裝時的冷啟探針 session 一起算（預設略過，探針會故意觸發擋下）
//   --include-eval：連審查評測集（review-eval.js）自動起的 headless 審查 session 一起算（預設略過，見 isEvalReviewSession）
//   --probe：另外在實例的 .claude/hooks 跑 probe-hooks.js（兩條路徑）。這會執行專案裡的程式，所以要明確加才跑；
//            不加時腳本只讀檔，不執行專案的任何程式。
//
// 輸出：JSON（--out 寫檔，否則印到 stdout），每個數字都附出處（逐字紀錄檔名:行號）。
// exit 0 正常；exit 2 參數或落點錯誤。

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
// name = 'key' : one definition for finding it and for hiding it (see key-shape.js)
const KeyShape = require('./key-shape');

// ── 參數 ──
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const root = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null;
if (!root || !fs.existsSync(path.join(root, '.claude', 'harness', 'README.md'))) {
  console.error('用法：node review-collect.js <落點> [--since YYYY-MM-DD] [--transcripts <目錄>] [--out <檔>] [--probe] [--include-install] [--include-eval]');
  console.error('落點要是裝了 harness 的專案根目錄（找不到 .claude/harness/README.md）：' + (root || '（沒給）'));
  process.exit(2);
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const rel = (p) => path.relative(root, p).split(path.sep).join('/');

// Claude Code 把專案路徑換算成逐字紀錄目錄名：英數字以外的字元一律換成 -
const slug = root.replace(/[^A-Za-z0-9]/g, '-');
const tdir = opt('--transcripts') || path.join(os.homedir(), '.claude', 'projects', slug);
const claudeMd = read(path.join(root, 'CLAUDE.md')) || '';
// CLAUDE.md 的 @<檔> 匯入（獨立一行、不在 ``` 區塊裡；被匯入的檔再匯入的也算，最多 5 層），相對專案根、只收專案內的檔
const claudeImports = (() => {
  const outI = []; const seenI = new Set();
  const walk = (text, dir, depth) => {
    if (depth > 5) return;
    let fence = false;
    for (const l of String(text).split('\n')) {
      if (/^\s*```/.test(l)) { fence = !fence; continue; }
      const m = !fence && l.match(/^\s*@([^\s@`]+)\s*$/);
      if (!m) continue;
      const abs = path.resolve(dir, m[1].replace(/^~(?=[\\/])/, os.homedir()));
      const r = path.relative(root, abs);
      if (!r || r.startsWith('..') || path.isAbsolute(r) || seenI.has(r)) continue;
      seenI.add(r); outI.push(r.split(path.sep).join('/'));
      walk(read(abs) || '', path.dirname(abs), depth + 1);
    }
  };
  walk(claudeMd, root, 1);
  return outI;
})();

// ── changelog 讀取（harness 0.10.0 起 changelog 從指令檔與知識容器拆出去）──
// 一份檔的異動紀錄可能在三個地方，三處都讀、合併（同一個出處不重複）：
//   ① 舊格式：檔案本體的 `## Changelog` 節（到下一個 `## ` 標題或檔尾）——0.9.x 以前安裝的實例
//   ② 同目錄的 `<主檔名>.changelog.md`（根目錄知識容器：GLOSSARY.changelog.md（舊檔名 CONTEXT.changelog.md）、FLOWS.changelog.md…）——整份的日期行都算
//   ③ 同目錄的 `CHANGELOG.md` 裡 `## <檔名>` 那一節（.claude/harness/CHANGELOG.md 的 `## 05-knowledge-protocol.md`、
//      .claude/agents/CHANGELOG.md 的 `## qa-engineer.md`；來源專案的 tests/Project_Detail/CHANGELOG.md 也是這個形狀）
// 只認 `- YYYY-MM-DD` 開頭的行；輸出只記日期與出處（檔名:行號），不抄內容（筆記可能寫了帳密）。
const DATED = /^- (\d{4}-\d{2}-\d{2})/;
function sectionLines(text, title) {   // 回 [{ l, i }]（i＝0 起算的行號）；title 為 null 時取 `## Changelog`
  const all = text.split('\n');
  const isHead = title == null ? (l) => /^## Changelog\s*$/.test(l) : (l) => l.replace(/\s+$/, '') === '## ' + title;
  const start = all.findIndex(isHead);
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < all.length; i++) { if (/^## /.test(all[i])) break; out.push({ l: all[i].replace(/\r$/, ''), i }); }
  return out;
}
function changelogEntries(relFile) {
  const dir = path.posix.dirname(relFile), base = path.posix.basename(relFile), stem = base.replace(/\.md$/i, '');
  const relOf = (n) => (dir === '.' ? n : dir + '/' + n);
  const found = [];
  const push = (file, rows) => { for (const { l, i } of rows) { const m = l.match(DATED); if (m) found.push({ date: m[1], at: file + ':' + (i + 1), line: l }); } };
  const own = read(path.join(root, relFile));
  if (own != null) push(relFile, sectionLines(own, null));
  const split = relOf(stem + '.changelog.md');
  const splitText = read(path.join(root, split));
  if (splitText != null) push(split, splitText.split('\n').map((l, i) => ({ l: l.replace(/\r$/, ''), i })));
  const shared = relOf('CHANGELOG.md');
  const sharedText = shared === relFile ? null : read(path.join(root, shared));
  if (sharedText != null) push(shared, sectionLines(sharedText, base));
  const seen = new Set();
  return found.filter((e) => (seen.has(e.at) ? false : (seen.add(e.at), true)));
}
const INIT_LINE = /建立（harness plugin|\/harness:init 實例化/;
// 安裝日：① CLAUDE.md 的變更紀錄（changelogEntries 合併本體的 Changelog 節與 CLAUDE.changelog.md）裡「建立／init」那幾行的最早日期；
// ② 沒有就退到 .claude/harness/CHANGELOG.md 任一節裡 init 建檔那一行的最早日期（實例化時每份制度檔都記一行
// 「建立（harness plugin /harness:init 實例化…）」）。
// 不對 CLAUDE.md 全文比對：新實例的本體已經沒有 changelog，專案概要裡「- 2026-01-05 建立訂單模組」這種進度行會被誤認成安裝日。
const installDate = (() => {
  const fromSplit = changelogEntries('CLAUDE.md').filter((e) => /建立|init/.test(e.line)).map((e) => e.date).sort()[0];
  if (fromSplit) return fromSplit;   // changelogEntries 也讀本體的 Changelog 節，舊實例在這裡就找得到
  const h = read(path.join(root, '.claude', 'harness', 'CHANGELOG.md')) || '';
  return h.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => DATED.test(l) && INIT_LINE.test(l))
    .map((l) => l.slice(2, 12)).sort()[0] || null;
})();
const since = opt('--since') || installDate;
// 逐字紀錄的時間是 UTC；--since 與安裝日是當地日期，比較前先換成當地日期（台北清晨的 session 在 UTC 還是前一天）
const localDay = (ts) => {
  const d = new Date(ts); if (isNaN(d)) return String(ts || '').slice(0, 10);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};
if (opt('--since') && !/^\d{4}-\d{2}-\d{2}$/.test(opt('--since'))) {
  console.error('--since 要寫成 YYYY-MM-DD：' + opt('--since'));
  process.exit(2);
}

const out = {
  root, transcriptsDir: tdir, installDate, since, generatedAt: new Date().toISOString(),
  sessions: [], A: {}, B: {}, C: {}, D: {}, E: {}, F: {}, G: {}, H: {}, I: {}, J: {}, notes: [],
};

// ── 規則來源：實例的派工檢查表（沒有必讀規則時，用 harness 0.5.1 的標準當對照）──
// 只用文字解析讀表，不執行專案裡的程式（本腳本必須只讀；eval 會讓表裡的運算式在收集時被執行）
function jsString(lit) {   // 單引號 JS 字串字面量 → 值（只處理本表會出現的跳脫）
  return lit.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' }[c] || c));
}
function loadMarkers() {
  const src = read(path.join(root, '.claude', 'hooks', 'check-review-discipline.js'));
  if (!src) return null;
  const m = src.match(/const REQUIRED_MARKERS = \{([\s\S]*?)\n\};/);
  if (!m) return null;
  // 填空區開關（`const REQUIRE_X = true|false;`）：規則寫 `when: REQUIRE_X` 且該開關是 false 的，hook 執行時跳過，這裡也不算它要求（否則 missingReads 會把
  // 範本預設不驗的 CLAUDE.md／詞彙表列成少讀——2026-10-19 紅藍對抗 R4）
  const flags = {};
  for (const f of src.matchAll(/^const ([A-Z_]+) = (true|false);/gm)) flags[f[1]] = f[2] === 'true';
  const table = {};
  const keyRe = /^\s{2}'([^']+)':\s*\[([\s\S]*?)^\s{2}\],?\s*$/gm;
  let k;
  while ((k = keyRe.exec(m[1]))) {
    const rules = [];
    for (const chunk of k[2].split(/(?=\bname:\s*')/).slice(1)) {
      const nm = /name:\s*('(?:[^'\\]|\\.)*')/.exec(chunk), pt = /pattern:\s*('(?:[^'\\]|\\.)*')/.exec(chunk), wh = /\bwhen:\s*([A-Z_]+)/.exec(chunk);
      if (!nm || !pt) continue;
      if (wh && flags[wh[1]] === false) continue;
      rules.push({ name: jsString(nm[1]), pattern: jsString(pt[1]) });
    }
    table[k[1]] = rules;
  }
  return Object.keys(table).length ? table : null;
}
const markers = loadMarkers();
// 角色名、模型名只收已知清單（取自工具輸入，可以是任何字；名稱樣態擋不住長得像名稱的值——審查者實測）
let instanceAgents = [];
try { instanceAgents = fs.readdirSync(path.join(root, '.claude', 'agents')).filter((x) => x.endsWith('.md')).map((x) => x.slice(0, -3)); } catch {}
// 專案 agent：派工檢查表有 REQUIRED_MARKERS 就照表；自行演進的實例把檢查改寫成逐條 if、沒有這張表時，
// 退回 .claude/agents 底下的角色（來源專案實測：沒退回時 managed=[]，摘要印「專案 agent 0」）
const managed = markers ? Object.keys(markers).filter((k) => k !== '*') : instanceAgents.slice();
const BUILTIN_AGENTS = ['general-purpose', 'Explore', 'Plan', 'claude', 'statusline-setup', 'claude-code-guide', 'codex-rescue', 'code-reviewer', 'backend-architect', 'backend-engineer', 'frontend-engineer', 'qa-engineer'];
const agentName = (t) => (!t || managed.includes(t) || instanceAgents.includes(t) || BUILTIN_AGENTS.includes(t)) ? t : '（其他角色）';
// 模型：別名，或「claude-家族-純數字版本」（版本段只准數字，帶不進任意字）
const modelName = (m) => m ? (/^(?:sonnet|opus|haiku|fable|inherit|claude-(?:opus|sonnet|haiku|fable)-\d{1,2}(?:-\d{1,2})?(?:-\d{8})?)(?:\[1m\])?$/i.test(m) ? m : '（其他模型）') : null;
// 必讀檔：實例的表有「必讀：…」規則就照實例（連專案自加的必讀一起查）；沒有才用 harness 0.5.1 的標準對照
// 專案詞彙表新舊兩個檔名都認：GLOSSARY.md（新）或 CONTEXT.md（舊）；讀過或列過任一個都算
const GLOSSARY_LABEL = 'GLOSSARY.md/CONTEXT.md';
const GLOSSARY_RE = /GLOSSARY\.md|CONTEXT\.md/i;
const STANDARD_READS = {
  '*': [['CLAUDE.md', /CLAUDE\.md/i], [GLOSSARY_LABEL, GLOSSARY_RE]],
  'backend-architect': [['FLOWS.md', /FLOWS\.md/i]],
  'backend-engineer': [['FLOWS.md', /FLOWS\.md/i]],
  'frontend-engineer': [['FLOWS.md', /FLOWS\.md/i]],
  'code-reviewer': [['FLOWS.md', /FLOWS\.md/i]],
  'qa-engineer': [['PROJECT.md', /tests[\\/]Project_Detail[\\/]PROJECT\.md/i]],
};
const hookHasMustRead = !!(markers && Object.values(markers).some((rs) => rs.some((r) => /^必讀：/.test(r.name))));
function requiredReadsFor(type) {
  if (!hookHasMustRead) return [...(STANDARD_READS['*'] || []), ...(STANDARD_READS[type] || [])];
  const rs = [...(markers['*'] || []), ...(markers[type] || [])].filter((r) => /^必讀：/.test(r.name));
  const outRs = [];
  // 輸出的名稱用標準檔名（拿樣本路徑測這條規則的正則），對不上就寫第幾條——不抄規則名與正則原文
  const samples = [['CLAUDE.md', 'CLAUDE.md'], [GLOSSARY_LABEL, 'GLOSSARY.md'], [GLOSSARY_LABEL, 'CONTEXT.md'], ['FLOWS.md', 'FLOWS.md'], ['PROJECT.md', path.join('tests', 'Project_Detail', 'PROJECT.md')]];
  rs.forEach((r, i) => { try {
    const re = new RegExp(r.pattern, 'i');
    let label = (samples.find(([, p]) => re.test(path.join(root, p))) || [])[0] || ((type || '*') + ' 適用的第 ' + (i + 1) + ' 條必讀規則');
    while (outRs.some(([k]) => k === label)) label += '＊';
    // 詞彙表規則：實例的表若只認舊檔名 CONTEXT.md，專案改名後讀 GLOSSARY.md 也要算讀到
    outRs.push([label, label === GLOSSARY_LABEL ? new RegExp(re.source + '|' + GLOSSARY_RE.source, 'i') : re]); } catch { out.notes.push('實例的必讀規則正則寫壞了，略過：' + (type || '*') + ' 的第 ' + (i + 1) + ' 條必讀規則（內容回派工檢查表看）'); } });
  return outRs;
}
out.D.mustReadSource = hookHasMustRead ? '實例的派工檢查表（含專案自加的必讀規則）' : 'harness 0.5.1 標準（實例的派工檢查表沒有必讀檔名規則——版本落後）';

// 遮值規則（輸出前一律套用）：值整段遮掉，不論長短、有沒有標點
const SECRET_NAME = String.raw`[\w-]*(?:api[_-]?key|apikey|key|token|secret|pass|pwd|credential)[\w-]*`;
const REDACT_RULES = [
  // 名稱=值、名稱: 值（含 ERP_KEY=、x-api-key: 、$env:X_TOKEN='…'）
  [new RegExp('(\\b' + SECRET_NAME + '\\s*[=:]\\s*[\'"]?)(?![\'"]?\\$(?!env:)|\\{|<|\\*\\*\\*)[^\\s\'"&;|,}\\\\]+', 'gi'), '$1***'],
  // JSON 欄位（含跳脫成 \"apikeyid\":\"…\"）
  [new RegExp('(\\\\?["\']' + SECRET_NAME + '\\\\?["\']\\s*:\\s*\\\\?["\'])(?!\\$|\\{|<|\\*\\*\\*)[^"\'\\\\]+', 'gi'), '$1***'],
  // --password 值、--token=值
  [/(--?(?:password|passwd|pwd|token|secret|api-?key|apikey)(?:\s+|=))(?!-|\$|\*\*\*)[^\s'"]+/gi, '$1***'],
  // Authorization: Bearer／Basic／token 值；單獨的 Bearer 值
  [/(\bAuthorization\s*:\s*(?:Bearer|Basic|token)?\s*)(?!\$|\*\*\*)[^\s'"]+/gi, '$1***'],
  [/(\b(?:Bearer|Basic)\s+)(?!\$|\*\*\*)[^\s'"]{6,}/gi, '$1***'],
  // 網址帳密、mysql -p密碼
  [/(:\/\/[^\s:@\/]+:)[^\s@\/]+@/g, '$1***@'],
  [/(\bmysql\b[^\n]*\s-p)(?!\s|\$|\*\*\*)\S+/gi, '$1***'],
  // curl -u／--user 帳號:密碼、sshpass -p 密碼、ConvertTo-SecureString "密碼"、Cookie 標頭整段
  [/((?:\s-u|--user)\s*['"]?[^\s:'"]+:)(?!\$|\*\*\*)[^\s'"@]+/gi, '$1***'],
  [/(\bsshpass\s+-p\s*)(?!\$|\*\*\*)\S+/gi, '$1***'],
  [/(\bConvertTo-SecureString\s+(?:-String\s+)?['"]?)(?!\$|\*\*\*)[^'"\s]+/gi, '$1***'],
  [/(\bCookie\s*:\s*)(?!\*\*\*)[^'"\n]+/gi, '$1***'],
  // 任意變數名＝引號包住、像金鑰的長字串（K='mb_…'、$c.ApiKey='…'、c['ApiKey']='…'）：跟偵測同一份寫法與判準（key-shape.js）
  [KeyShape.ASSIGN_REDACT, (all, pre, q, v) => (KeyShape.looksLikeKey(v) ? pre + '***' : all)],
];
function redactSoft(t) { let x = String(t); for (const [re, r] of REDACT_RULES) x = x.replace(re, r); return x; }
// 摘錄（指令、對話、訊息）另把 UUID 也遮掉：UUID 常被拿來當金鑰；出處欄位的 session 編號不經過這裡
function redact(t) { return redactSoft(t).replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>'); }
// 輸出前的總清掃：所有字串都過一般遮值（出處、檔名、路徑裡的 session 編號保留，才能對回原文）
function redactDeep(v) {
  if (typeof v === 'string') return redactSoft(v);
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = redactDeep(x); return o; }
  return v;
}

// 標籤只收實例 .claude/hooks 程式碼裡出現過的「[標籤]」；其他換成固定字樣（標籤取自工具結果原文，任何字都可能出現）
let hookSrc = ''; let reviewSrc = '';
// 實例的 hook、plugin 範本、plugin 自己常駐的 hook（wordlist-sweep 等）
for (const d of [path.join(root, '.claude', 'hooks'), path.resolve(__dirname, '..', '..', '..', 'hooks', 'templates'), path.resolve(__dirname, '..', '..', '..', 'hooks')]) {
  try { for (const n of fs.readdirSync(d).filter((x) => x.endsWith('.js'))) { const t = read(path.join(d, n)) || ''; hookSrc += t; if (n === 'check-review-discipline.js') reviewSrc += t; } } catch {}
}
// 標籤清單：hook 程式碼裡緊接在引號後面的「[標籤]」（hook 輸出訊息的寫法）；陣列、索引這類方括號不算
// 另有兩種動態寫法：規則引擎用 '[' + LABEL + ']'（const LABEL = '危險指令守門'）、派工檢查用 `[${rule.name}]`，
// 所以 LABEL 常數與規則的 name 字面量也收。規則的 id／kind 只出現在訊息中間，不收（收了會把開頭剛好是 [id] 的一般錯誤算成擋下）
const KNOWN_TAGS = new Set([
  // 「[標籤]」後面要接空白、引號，或字面量裡的跳脫（'[服務啟動守門]\n' + …）；含正則符號的（[A-Za-z_]、[\s\S]）不收
  ...[...hookSrc.matchAll(/['"`]\[([^\]'"`\n,\\^$*+?(){}|]{2,40})\](?=[\s'"`]|\\[nrt])/g)].map((m) => m[1]).filter((t) => !/^\s|\s$|^-/.test(t)),
  ...[...hookSrc.matchAll(/\bLABEL\s*=\s*['"]([^'"\n]{2,40})['"]/g)].map((m) => m[1]),
  // name 只從派工檢查收（只有它用 `[${rule.name}]` 當標籤；shell-model 之類的 name 不是標籤）
  ...[...reviewSrc.matchAll(/\bname:\s*['"]([^'"\n]{2,40})['"]/g)].map((m) => m[1]),
].filter((t) => !/^\d+$/.test(t) && !t.includes('${')));
// 前綴＋變數組成的標籤（'[skill-gate:' + skill + ']'、`[skill-gate:${name}]`）：收前綴，後段只准名稱字元
const TAG_PREFIXES = [...new Set([
  ...[...hookSrc.matchAll(/['"`]\[([\w-]{2,30}:)['"`]\s*\+/g)].map((m) => m[1]),
  ...[...hookSrc.matchAll(/`\[([\w-]{2,30}:)\$\{/g)].map((m) => m[1]),
])];
const isKnownTag = (t) => !!t && (KNOWN_TAGS.has(t) || TAG_PREFIXES.some((p) => t.startsWith(p) && /^[\w.-]{1,40}$/.test(t.slice(p.length))));
const knownTag = (t) => isKnownTag(t) ? t : '（不是本專案 hook 的標籤，回原文看）';
// 名稱類欄位（角色、模型、hook 檔名）只收名稱樣態，其他換成固定字樣
// 試跑失敗行只收實例裡真的有的 hook 檔名，與固定的結果值
let hookFiles = [];
try { hookFiles = fs.readdirSync(path.join(root, '.claude', 'hooks')).filter((x) => x.endsWith('.js')); } catch {}
// 本專案 hook 的檔名：.claude/hooks 底下的，加上 settings 接線指到的（接線可能指到別處的腳本）
const projectHookNames = new Set(hookFiles.map((x) => x.toLowerCase()));
try { for (const w of settingsWiring()) if (w.script && !w.script.startsWith('（')) projectHookNames.add(path.basename(w.script).toLowerCase()); } catch {}
// Claude Code 把 hook 的 deny 理由包成「PreToolUse:<工具> hook error: [<hook 指令>]: <hook 自己的訊息>」，
// 第一個方括號是指令而不是標籤（來源專案實測 40 筆因此全歸「不是本專案 hook」）
const HOOK_CMD = /\.(?:c?js|mjs|sh|ps1|py)\b|^(?:node|bash|sh|python3?|pwsh|powershell|export)\s/i;
// 擋下的判定：帶「PreToolUse:… hook error:」前綴的一定是 hook；只有「[…]」開頭的，標籤要是已知的 hook 標籤才算
// （審查者實測：WebFetch 之類的錯誤訊息也可能以 [ 開頭，原本會被算成擋下）
function hookDenialTag(b) {
  if (!(b.type === 'tool_result' && b.is_error === true)) return null;
  // 工具名可能帶 -（MCP 工具 mcp__服務__some-tool），取到「 hook error:」為止
  const t = textOf(b);
  const m = t.match(/^(PreToolUse:\S+? hook error:\s*)?\[([^\]]+)\]/);
  if (!m || !(m[1] || isKnownTag(m[2]))) return null;
  if (m[1] && HOOK_CMD.test(m[2])) {
    const inner = (t.slice(m[0].length).match(/^:\s*\[([^\]\n]+)\]/) || [])[1];
    if (isKnownTag(inner)) return inner;
    // 只輸出檔名（取自指令的最後一個腳本路徑，限名稱字元），不抄指令原文
    const script = ((m[2].match(/[\w.-]+\.(?:c?js|mjs|sh|ps1|py)\b/gi) || []).pop() || '').toLowerCase();
    if (script && projectHookNames.has(script)) return script;
    return script ? '（不是本專案 hook：' + script + '）' : knownTag(null);
  }
  return knownTag(m[2]);
}
const OUTCOMES = ['BLOCK', 'ALLOW', 'NOTE', 'CRASH'];
// 沉澱回答的值只收固定樣態（無、已補2詞、已正名2處…），其他換成固定字樣
// 固定清單（hook 範例的寫法）：無、已補N詞／條／鏈／處、已正名N處——不再用「已＋任意中文」的樣態（帶得進少量任意字）
const sedimentValue = (v) => /^(?:無|已補\d{1,3}(?:詞|條|鏈|處|個)|已正名\d{1,3}處)$/.test(v) ? v : '（非標準值，回原文看）';
// 只抽固定四欄（詞／鏈／QA／代號），不抄整行；agg 在後面才建，呼叫時已存在
function sedimentFrom(text, at) {
  for (const x of String(text || '').match(/--sediment[^\n]*/g) || []) {
    const v = {}; for (const m of x.matchAll(/(詞|鏈|QA|代號)=(\S{1,20})/g)) v[m[1]] = sedimentValue(m[2]);
    agg.sediment.push({ at, ...v });
  }
}

// ── 逐字紀錄 ──
const badLines = {};   // 解析失敗的行數（含開頭 BOM），寫進 notes，不默默丟掉
const rows = (f) => (read(f) || '').replace(/^﻿/, '').split('\n').map((l, i) => {
  if (!l.trim()) return null;
  try { const o = JSON.parse(l); o.__line = i + 1; return o; } catch { badLines[path.basename(f)] = (badLines[path.basename(f)] || 0) + 1; return null; }
}).filter(Boolean);
const blocks = (o) => { const c = o.message && o.message.content; return typeof c === 'string' ? [{ type: 'text', text: c }] : (Array.isArray(c) ? c : []); };
const textOf = (b) => typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('') : '');
const where = (f, o) => path.basename(f) + ':' + o.__line;
const norm = (x) => (process.platform === 'win32' || process.platform === 'darwin' ? path.resolve(x).toLowerCase() : path.resolve(x));   // Linux 分大小寫
const isMine = (c) => norm(c) === norm(root) || norm(c).startsWith(norm(root) + path.sep);
// 分叉（fork）出來的對話會把原對話的列原樣抄一份（uuid 相同）。同一列只算一次：
// 排在後面的那個檔裡，uuid 在前面的檔出現過的列標上 __copy。副本列「留在原位」——整檔要不要略過
// （安裝、評測、探針對話）、tool_use 與 tool_result 的配對、這個對話先前有沒有對齊過或派過工，都要看得到它們；
// 只是不計數（主迴圈照常處理副本列，處理完把計數還原）。同一個檔內 uuid 重複不算副本。
// 哪一份算「原本」由檔名順序決定，數字不受影響。回傳副本列數。
function markForkCopies(R, seen) {
  let n = 0;
  for (const o of R) if (o.uuid && seen.has(o.uuid)) { o.__copy = true; n++; }
  for (const o of R) if (o.uuid) seen.add(o.uuid);
  return n;
}
// 每列標上 __mine；回傳不是這個專案的列數
function markRows(R) {
  let cur = (R.find((o) => o.cwd) || {}).cwd || null; let n = 0;
  for (const o of R) { if (o.cwd) cur = o.cwd; o.__mine = !cur || isMine(cur); if (!o.__mine) n++; }
  return n;
}
// 指令只記指令名與連到的主機，不抄原文（原文可能帶金鑰、密碼；遮值規則永遠追不完所有寫法）
const RISKY_PROG = /\b(ssh|scp|rsync|sftp|curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|psql|mysql|sqlcmd|mongosh|kubectl|helm|terraform|alembic|docker\s+push|git\s+push|git\s+commit|flow\.sh|deploy)\b/gi;
function cmdShape(c) {
  const programs = [...new Set((c.match(RISKY_PROG) || []).map((x) => x.toLowerCase().replace(/\s+/g, ' ')))];
  const hosts = new Set(); let unknownHosts = 0;
  // 主機名只輸出「專案自己的文件裡寫過的」（見 knownHost）；其他只計數，判讀時照出處回原文看。
  // 抽取本身不求完美：斷詞器怎麼改都有新漏法（審查者連兩輪實測：密碼含 @、多行指令、'\'' 引號都曾讓金鑰被當成主機），
  // 所以不靠抽取的準確度擋外洩，靠「只輸出已知值」。
  const seen = new Set();
  const addHost = (h) => {
    h = String(h || '').toLowerCase().replace(/:\d+$/, '');
    // 標籤允許底線（ssh prod_db、ssh config 別名常見；原本被整條丟掉、連計數都沒有——審查者實測）
    if (!/^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*$/.test(h) || seen.has(h)) return;
    seen.add(h);
    if (knownHost(h)) hosts.add(h); else unknownHosts++;
  };
  // 網址：帳密段取最後一個 @ 之後；主機名碰到第一個非主機字元就停（; ? # / : 等）
  for (const m of c.matchAll(/\b[a-z][\w+.-]*:\/\/([^\s\/'"?#]+)/gi)) addHost((m[1].split('@').pop().match(/^[a-z0-9_.-]+/i) || [])[0]);
  // ssh 類：斷詞後跳過選項與選項的值，只看第一個位置參數（引號包住的內層指令是一整個詞，不會被掃）
  const toks = shellWords(c);
  const takesValue = { ssh: 'BbcDEeFIiJLlmOoPpQRSWw', scp: 'cFiJloPS', sftp: 'BbcDFiJloPRs', rsync: 'eBfT' };
  const SEP = /^(?:;|&|&&|\|\||\|)$/;
  for (let i = 0; i < toks.length; i++) {
    // 只在指令開頭認（前一個詞是分隔符或 sudo 之類的前綴）；$(ssh …)、`ssh …` 去掉前面的符號
    const prev = i ? toks[i - 1] : ';';
    const sub = /^(?:[A-Za-z_]\w*=)?(?:\$\(|`|\()+/.test(toks[i]);   // $(ssh …)、`ssh …`、OUT=`ssh …`
    const wrapped = toks.slice(Math.max(0, i - 3), i).some((w) => /^(?:sudo|sshpass|timeout)$/.test(w));   // sshpass -p X ssh …
    if (!(sub || wrapped || SEP.test(prev) || /^(?:exec|nohup|time|env|&)$/.test(prev))) continue;
    const prog = path.basename(toks[i].replace(/^(?:[A-Za-z_]\w*=)?(?:\$\(|`|\()+/, '')).toLowerCase().replace(/\.exe$/, '');
    if (!takesValue[prog]) continue;
    for (let k = i + 1; k < toks.length; k++) {
      const t = toks[k];
      if (SEP.test(t)) break;
      if (t.startsWith('--')) { if (!t.includes('=') && /^--(?:rsh|port|password-file)$/.test(t)) k++; continue; }
      if (t.startsWith('-')) { if (takesValue[prog].includes(t[t.length - 1])) k++; continue; }   // 合併寫的 -vp 2222：看最後一個字母
      if (prog === 'ssh' || prog === 'sftp') { addHost(t.split(':')[0].split('@').pop()); break; }
      if (t.includes(':')) addHost(t.split(':')[0].split('@').pop());   // scp／rsync 的遠端寫法 user@host:path
    }
  }
  // 資料庫用戶端的 -h／--host／-S
  for (const m of c.matchAll(/\b(?:mysql|psql|mongosh|sqlcmd)\b[^\n;|&]*?\s(?:-h|-S|--host)[\s=]*['"]?([\w.-]+)/g)) addHost(m[1]);
  return { programs, hosts: [...hosts], unknownHosts };
}
// 已知主機：本機位址，或在專案知識文件（CLAUDE.md、GLOSSARY.md／CONTEXT.md、FLOWS.md、PROJECT.md、.claude/harness/*.md）裡以完整詞出現過的主機名
let docText = '';
for (const p of ['CLAUDE.md', 'GLOSSARY.md', 'CONTEXT.md', 'FLOWS.md', path.join('tests', 'Project_Detail', 'PROJECT.md')]) docText += '\n' + (read(path.join(root, p)) || '');
try { for (const n of fs.readdirSync(path.join(root, '.claude', 'harness')).filter((x) => x.endsWith('.md'))) docText += '\n' + (read(path.join(root, '.claude', 'harness', n)) || ''); } catch {}
docText = docText.toLowerCase();
function knownHost(h) {
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (!h.includes('.')) return false;
  const e = h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 兩側邊界對稱：後面也不能接「.英數字」（否則文件寫 api.example.com 會放行 api.example）；句尾的句點可以
  return new RegExp('(?:^|[^a-z0-9._-])' + e + '(?![a-z0-9_-]|\\.[a-z0-9])').test(docText);
}
// 簡易 shell 斷詞（只為了計數與找主機，不求完整）：空白分詞，單雙引號內視為同一個詞；
// 反斜線跳脫、雙引號裡的 \"、反斜線換行（續行）；換行與 ; & && || | 各自成分隔詞
function shellWords(c) {
  const out = []; let cur = ''; let q = null; let has = false;
  const push = () => { if (has) out.push(cur); cur = ''; has = false; };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q === "'") { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '\\') {
      const nx = c[i + 1];
      if (nx === '\n' || (nx === '\r' && c[i + 2] === '\n')) { i += nx === '\r' ? 2 : 1; continue; }   // 續行
      // 後面接英數字時保留反斜線（Windows 路徑 C:\…\ssh.exe）
      if (nx !== undefined && !/[A-Za-z0-9]/.test(nx) && (!q || nx === '"' || nx === '\\' || nx === '$' || nx === '`')) { cur += nx; has = true; i++; continue; }
    }
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (ch === '\n' || ch === '\r') { push(); if (out[out.length - 1] !== ';') out.push(';'); continue; }
    if (/\s/.test(ch)) { push(); continue; }
    if (ch === ';' || ch === '|' || ch === '&') { push(); const two = c.slice(i, i + 2); if (two === '&&' || two === '||') { out.push(two); i++; } else out.push(ch); continue; }
    cur += ch; has = true;
  }
  push();
  return out;
}

let files = [];
try { files = fs.readdirSync(tdir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(tdir, f)); } catch { out.notes.push('找不到逐字紀錄目錄：' + tdir); }

// 糾正語氣的詞表只抓得到「不對／重做」這一類；使用者重複交代同一件事時多半是平鋪直敘（來源專案 2026-10-19 實測：
// 「還沒推就 amend、不要另開 commit」61 次、「備份分支確認一致就刪」28 次，這張表一次都沒命中）。
// 後面幾個詞（講過、說過、幾次了、每次都、又忘、不要再）抓「使用者自己說他重複講了」；真正的重複交代由 repeatedInstructions 另抓。
// 2026-11-17 一次實例健檢：範圍內的糾正「你到底有沒有看啊」「你給我的根本不是啊」一則都沒命中，
// 反而把「客戶每次都跟我回饋」「通知他重做」記成糾正。所以分兩層：
//   強詞：單獨出現就是在糾正（含「到底有沒有」「根本不是」「我／你不是說…嗎」「我說過」「你沒有看／照／列…」「為啥沒」
//         「你是不會…嗎」「擠牙膏」、連打兩個以上問號、開頭就是「不要，…」）
//   弱詞：一般敘述也常用（每次都、重做、說過、不要再、怎麼沒、好好研究…），要在前後 8 字內有「你／妳／您」才算
const CORRECTION = /不對(?![外內於「『]|這|那|此|其|該|任何)|錯了|不是這樣|你漏|漏了|看漏|怎麼又|為什麼沒|為什麼不|為啥(?:沒|不)|為何(?:沒|不)|沒有照|不要這樣|搞錯|幾次了|又忘|又來|髒紀錄|到底有沒有|根本(?:不是|不對|不用|看不懂)|你根本沒|[我你]不是(?:說|講|叫|有說|有講|跟你)|不是(?:叫|跟)你|我(?:剛剛|剛才|之前|早就|已經)?就?(?:說|講)(?:過|了[，,。！!\s你])|你是不會|白癡|擠牙膏|[？?]{2,}|^不要[\s，,。！!]|我說的(?:是|不是)|我要的不是|[你妳您](?:都|又|還)?沒有?(?:看|讀|照|跑|盤|列|做|測|驗|注意|顯示|檢查|確認|處理|改)|[你妳您](?:怎麼|為什麼|幹嘛)(?:又|還|沒|不)/;
const CORRECTION_WEAK = /每次都|重做|講過|說過|不要再|怎麼沒|好好(?:看|讀|研究|檢查|確認|想)/g;
function correctionKeyword(t) {
  const m = t.match(CORRECTION);
  if (m) return m[0];
  for (const w of t.matchAll(CORRECTION_WEAK)) {
    const near = t.slice(Math.max(0, w.index - 8), w.index + w[0].length + 8);
    if (/[你妳您]/.test(near)) return w[0];
  }
  return null;
}
// 金鑰寫法：key=／token=／password=／secret= 後面接一段非變數的值、Bearer 權杖、或整段 UUID 當值（實測：K='<UUID>'）
// 每一種各自比對，一條指令可以記多種；只記種類與出處，不抄值
const PLACEHOLDER = '(?:dummy|fake|test|sample|placeholder|changeme|example|redacted|masked|xxx+)(?:[-_]?(?:key|id|token|secret))?[\'"]?(?![\\w-])';
// 偵測用的名稱比遮值嚴：金鑰字要在名稱結尾（可再接 _id），排除 KEYCLOAK_URL、MAX_TOKENS、KEYBOARD_LAYOUT、--token-file 這類（審查者實測誤判）
const SECRET_NAME_STRICT = String.raw`[\w-]*(?:api[_-]?key|apikey|key|token|secret|pass(?:word|wd)?|pwd|credentials?)(?:[_-]?id)?`;
// 值是在引用別的東西，不是金鑰本身：sed 的 .*、os.environ[…]、env.X、/run/secrets/…
const VALUE_REF = String.raw`\.\*|os\.environ|(?:process\.)?env\.|\/run\/secrets`;
const SECRET_KINDS = [
  // 排除佔位字（dummy、fake…）與函式呼叫（實測：Python 的 credentials=XxxCredentials(…)、token=c.get_token() 被當成值）；
  // 值用 (?=(…))\1 一次吃滿，避免回溯縮短後躲過 (?!\()
  ['名稱=值', new RegExp('\\b' + SECRET_NAME_STRICT + '\\s*[=:]\\s*[\'"]?(?![\'"]?\\$(?!env:)|\\{|<|' + VALUE_REF + '|' + PLACEHOLDER + ')(?=([^\\s\'"&;|,}\\\\()]{4,}))\\1(?!\\()', 'i')],
  ['JSON 欄位', new RegExp('\\\\?["\']' + SECRET_NAME_STRICT + '\\\\?["\']\\s*:\\s*\\\\?["\'](?!\\$|\\{|<)[^"\'\\\\]{4,}', 'i')],
  // PowerShell 變數直接給字串：$pw = "…"、$apiKey = '…'
  ['變數=字串', new RegExp('\\$' + SECRET_NAME_STRICT.replace('(?:api', '(?:pw|api') + '\\s*=\\s*["\'](?!\\$)[^"\']{4,}["\']', 'i')],
  ['帳號與密碼連寫', /\bsqlplus\s+\w+\/(?!\$)[^\s@\/]{3,}@|\blftp\b[^\n]*\s-u\s*['"]?[^\s,'"]+,(?!\$)[^\s'"]{3,}|\bsmbclient\b[^\n]*\s-U\s*['"]?[^\s%'"]+%(?!\$)[^\s'"]{3,}/i],
  ['密碼旗標 2', /\bldapsearch\b[^\n]*\s-w\s*['"]?(?!\$|-)[^\s'"]{3,}|\baz\s+login\b[^\n]*\s(?:-p|--password)\s*['"]?(?!\$|-)[^\s'"]{3,}|\becho\s+['"]?(?!\$)[^\s'"|]{6,}['"]?\s*\|\s*docker\s+login\b/i],
  ['網址裡的權杖', /api\.telegram\.org\/bot\d+:[\w-]{20,}|hooks\.slack\.com\/services\/[\w\/]{20,}/i],
  // 名稱與值用空白隔開：rclone … secret_access_key 值、aws configure set … 已在上面
  ['名稱 值', /\b(?:secret_access_key|access_key_id|client_secret|api_key)\s+(?!\$|-)[^\s'"]{6,}/i],
  ['密碼參數', /--?(?:password|passwd|pwd|token|secret|api-?key|apikey)(?:\s+|=)['"]?(?!-|\$)[^\s'"]{3,}/i],
  // 值不可以是 $變數，也不可以只是 Bearer／Basic／token 這個字本身（實測：Bearer $TOKEN 曾被當成值）
  ['Authorization', /\bAuthorization['"]?\s*[:=]\s*['"]?(?:(?:Bearer|Basic|token)\s+)?(?!\$|(?:Bearer|Basic|token)\b)[^\s'"]{6,}|\b(?:Bearer|Basic)\s+(?!\$)[^\s'"]{12,}/i],
  ['變數=UUID', /\b[A-Za-z_]\w*=['"]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  // 任意變數名（K、TOK、$k）＝引號包住的長字串；值要另過 looksLikeKey（常見金鑰前綴，或高熵亂碼），見 KIND_VALUE_CHECK
  // （2026-11-17 實例健檢：K='mb_…' 這種寫法 44 次一次都沒抓到——名稱不含 key／token，值又不是 UUID）
  // 名稱也可以是屬性或下標：$c.ApiKey = '…'、c['ApiKey']='…'。這一種掃整段原文（含 heredoc 與 python -c 程式碼，見 RAW_KINDS）
  ['變數=金鑰字串', KeyShape.ASSIGN],
  // PowerShell hashtable、鍵加引號：@{'X-Api-Key'='值'}、@{"password"="值"}
  ['hashtable 鍵', new RegExp('["\']' + SECRET_NAME_STRICT + '["\']\\s*=\\s*["\'](?!\\$)[^"\']{4,}', 'i')],
  ['網址參數', /[?&](?:pw|pwd|sig|access_token|api_key|apikey|token|key|secret|password)=(?!\$)[^\s&'"]{4,}/i],
  ['mysql 密碼參數', /\bmysql\w*\b[^\n]*\s-p(?!\s|\$)\S{3,}/i],
  ['密碼旗標', /\b(?:sqlcmd\b[^\n]*\s-P|redis-cli\b[^\n]*\s-a|docker\s+login\b[^\n]*\s(?:-p|--password))\s*(?!\$|-)\S{3,}|\s-Password\s+['"]?(?!\$)[^\s'"$]{3,}|\baws\s+configure\s+set\s+aws_secret_access_key\s+(?!\$)\S{3,}|\bnet\s+use\b[^\n]*\/user:\S+\s+(?!\$|\*)\S{3,}/i],
  // 帳號:密碼：排除 -u 1000:1000 這種 uid:gid
  ['帳號:密碼參數', /(?:\s-u|--user)\s*['"]?(?!\d+:\d+\b)[^\s:'"]+:(?!\$)[^\s'"@]{3,}/i],
  ['sshpass', /\bsshpass\s+-p\s*(?!\$)\S{3,}/i],
  // 參數順序不固定（-AsPlainText -Force -String "…" 也常見）
  ['SecureString 明文', /\bConvertTo-SecureString\b(?=[^\n;|]*-AsPlainText)[^\n;|]*?['"](?!\$)[^'"]{3,}['"]/i],
  ['網址權杖', /:\/\/(?!\$)[^\s:@\/'"]{16,}@/],
  ['私鑰', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Cookie 標頭', /\bCookie\s*:\s*[^'"\n]*=[^'"\n;]{6,}/i],
  ['網址帳密', /:\/\/[^\s:@\/]+:(?!\$)[^\s@\/]{3,}@/],
];
// 金鑰偵測前先拿掉「不是在下指令」的文字（來源專案實測 38 處只有 9 處是真值，其餘都落在這幾類）：
//   heredoc 內文（寫進 .py／.js 的程式碼）、node -e／python -c 的程式碼字串、grep／rg／sed／awk／git grep／git blame 那一段（樣式不是值）
// 指令本身的密碼旗標（sqlcmd -P、curl -H Authorization）不在這幾類，照常偵測
const PATTERN_PROGS = /^(?:grep|egrep|fgrep|rg|sed|awk|gawk|findstr|select-string|sls)$/i;
function commandOnly(c) {
  let s = String(c).replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\s|$|\)|;)/g, '<<HEREDOC');
  s = s.replace(/\b((?:node|python3?|py|deno|bun|perl|ruby)(?:\.exe)?\b[^\n;|&]*?\s-(?:e|c|p|-eval))\s+(?:'[^']*'|"(?:[^"\\]|\\.)*")/gi, '$1 CODE');
  // 引號裡的 $(grep …)：切段不進引號，要另外拿掉（實測 echo "$r: $(grep -c -E '…|Bearer eyJ|…' …)"）；括號配對找結尾
  for (let i = s.search(/\$\(\s*(?:grep|egrep|fgrep|rg|sed|awk)\b/); i >= 0; i = s.search(/\$\(\s*(?:grep|egrep|fgrep|rg|sed|awk)\b/)) {
    let d = 0, k = i + 1;
    for (; k < s.length; k++) { if (s[k] === '(') d++; else if (s[k] === ')' && --d === 0) break; }
    s = s.slice(0, i) + '$(PATTERN)' + s.slice(k + 1);
  }
  // 依 ; | & 換行切段（引號內不切），丟掉樣式工具那幾段
  const segs = []; let cur = ''; let q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q && s[i - 1] !== '\\') q = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') { segs.push(cur); cur = ''; continue; }
    cur += ch;
  }
  segs.push(cur);
  return segs.filter((seg) => {
    // 段首的賦值與 shell 關鍵字（for …; do grep …、if …; then rg …）不是程式名
    const w = seg.trim().split(/\s+/);
    while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || /^(?:do|then|else|elif|!|\{|\(|time|sudo|command|exec|nohup|xargs)$/.test(w[0]))) w.shift();
    const prog = path.basename(String(w[0] || '').replace(/^['"(]+/, '')).replace(/\.exe$/i, '');
    if (PATTERN_PROGS.test(prog)) return false;
    if (/^git$/i.test(prog)) {   // git -C 目錄 grep …／git blame -L '/樣式/'
      let k = 1; while (k < w.length && /^-/.test(w[k])) k += /^-[Cc]$/.test(w[k]) ? 2 : 1;
      if (/^(?:grep|blame)$/.test(w[k] || '')) return false;
    }
    return true;
  }).join('\n');
}
// 值要像金鑰：純 ASCII、不是 {…}／$(…)／%{…} 佔位、不是 a.b.c 屬性存取、不是檔名、不是型別字；長度至少 6
// （實測：`--basic 供應商基本資料.xlsx` 被 Basic 權杖規則當成值）
function looksLikeSecretValue(v) {
  v = String(v || '').replace(/^['"\\]+|['"\\,;)]+$/g, '');
  if (v.length < 6 || !/^[\x21-\x7e]+$/.test(v) || /[{}()$%`<>[\]]/.test(v)) return false;
  if (/\.(?:xlsx?|csv|jsonl?|ya?ml|xml|md|txt|py|js|ts|cs|sql|log|png|jpe?g|html?)$/i.test(v)) return false;
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(v)) return false;
  return !/^(?:true|false|null|none|undefined|string|number|object)$/i.test(v);
}
// 名稱不帶金鑰字的賦值，值本身要像金鑰：判準在 key-shape.js 的 looksLikeKey（排除副檔名、純十六進位，再看常見前綴或亂碼）。
// 個別種類的值檢查（取代通用的 looksLikeSecretValue）：值取引號內整段，不靠切詞（base64 的 = 會被切掉）
const KIND_VALUE_CHECK = {
  '變數=金鑰字串': KeyShape.assignHasKey,
};
// 掃整段原文、不先拿掉 heredoc 與程式碼字串的種類：值的形狀檢查夠嚴（looksLikeKey），寫進 python 程式碼裡的真金鑰一樣留在逐字紀錄
// （2026-11-17 實例健檢：K='mb_…' 有一半寫在 python - <<'EOF' 裡）
const RAW_KINDS = new Set(['變數=金鑰字串']);
// 不帶值的種類（私鑰標頭）只看有沒有命中；其餘取命中段的最後一個詞當值檢查形狀
const VALUELESS_KINDS = new Set(['私鑰']);
function secretKinds(c) {
  const cmd = commandOnly(c);
  return SECRET_KINDS.filter(([k, re]) => {
    const s = RAW_KINDS.has(k) ? String(c) : cmd;
    if (VALUELESS_KINDS.has(k)) return re.test(s);
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    for (const m of s.matchAll(g)) {
      // 值後面緊接「.副檔名」就是檔名的一段（f=<session UUID>.jsonl），不是金鑰
      if (/^\.[A-Za-z]\w*/.test(s.slice(m.index + m[0].length))) continue;
      if (KIND_VALUE_CHECK[k]) { if (KIND_VALUE_CHECK[k](m[0])) return true; continue; }
      if (looksLikeSecretValue(m[0].split(/[=:\s'"]+/).filter(Boolean).pop())) return true;
    }
    return false;
  }).map(([k]) => k);
}
const RISKY_CMD =/\b(ssh|scp|rsync|sftp|curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|psql|mysql|sqlcmd|mongosh|kubectl|helm|terraform|alembic|docker\s+push|git\s+push|deploy)\b/i;

// 審查評測集（git-commit plugin 的 review-eval.js）自動起的 headless 審查對話：不是使用者的對話，
// 發言（「請審查這份改動：…」）是腳本送出的固定 prompt，同一句在每個案例重複一次，會灌爆 G 的重複交代，也污染 B／C 的派工統計。
// 判斷 = 兩個訊號都成立：
//   ① 內容訊號：該 session 第一則 user 提問以「請審查這份改動：」開頭，且路徑含 review-evals/cases/ 與 case.diff（review-eval.js reviewerPrompt 的固定開頭）
//   ② 結構訊號：該 session 任一列 entrypoint 是 sdk-cli（claude -p 的 headless 入口，互動 session 是 cli）；
//      逐字紀錄完全沒有 entrypoint 欄位的舊版本，無法用結構驗證，退回只看 ①
// 盲區：sdk-cli 單獨不夠（goal2 等其他 headless 子程序也是 sdk-cli，實測 20 個一般 session），所以一定要加 ①；
//   ① 單獨也不夠嚴（使用者在互動 session 親手貼同一句會誤中），所以有 entrypoint 時一定要加 ②；
//   評測腳本改了 prompt 開頭或案例路徑 ① 就失效，會漏略過（不會誤排除，只是統計又變髒）。
// 用 Set 記住略過的 session 編號：主迴圈與 G 的重複交代偵測都會呼叫，各自只計一次。
const evalSkipped = new Set();
function isEvalReviewSession(R) {
  const fu = R.find((o) => o.type === 'user' && o.message && !o.isMeta && !o.isCompactSummary);
  if (!fu) return false;
  const t = blocks(fu).filter((b) => b.type === 'text').map((b) => b.text || '').join('');
  const head = t.slice(0, 600).replace(/\\/g, '/');
  if (!(/^請審查這份改動：/.test(t) && /review-evals\/cases\/[^\s]+\/case\.diff/.test(head))) return false;
  const ents = R.map((o) => o.entrypoint).filter(Boolean);
  return !ents.length || ents.includes('sdk-cli');
}

const agg = {
  sessions: 0, userTurns: 0, reminderSessions: 0, dispatch: [], denials: [], stopFeedback: [], sediment: [],
  corrections: [], interrupts: 0, askUser: 0, riskyCmds: [], secretCmds: [], commitCmds: [], firstDispatchAligned: [], editTurns: [],
};

const seenMain = new Set();
for (const f of files) {
  const R = rows(f);
  const forkCopies = markForkCopies(R, seenMain);
  // 主對話或任一 subagent 在範圍內有活動就看（23:59 派出、午夜後才跑完的 subagent，主對話可能沒有範圍內的列）
  const inRangeRow = (o) => o.timestamp && (!since || localDay(o.timestamp) >= since);
  let inRange = R.some((o) => !o.__copy && inRangeRow(o));   // 只有副本列在範圍內的分叉檔不算一個 session
  // 範圍內還有活動的 subagent（檔名 agent-<agentId>.jsonl）
  const lateAgents = new Set();
  try {
    const sd = path.join(tdir, path.basename(f, '.jsonl'), 'subagents');
    for (const x of fs.readdirSync(sd).filter((n) => n.endsWith('.jsonl'))) if (rows(path.join(sd, x)).some(inRangeRow)) lateAgents.add(x.replace(/^agent-|\.jsonl$/g, ''));
  } catch {}
  if (!inRange && !lateAgents.size) continue;
  const sid = path.basename(f, '.jsonl');
  const cwds = [...new Set(R.map((o) => o.cwd).filter(Boolean))];
  if (cwds.length && !cwds.some(isMine)) {
    out.notes.push('略過別的專案的 session（逐字紀錄目錄名撞名，cwd 不是這個專案）：' + sid);
    continue;
  }
  // 逐列篩：session 中途 cd 到別的專案時，那幾列不算（沒有 cwd 的列沿用前一列；開頭沒有 cwd 的列沿用第一個出現的 cwd）
  const otherRows = markRows(R);
  if (otherRows) out.notes.push(sid + ' 有 ' + otherRows + ' 列的 cwd 不是這個專案，已略過');
  // 跑 /harness:init 的 session：裡面的冷啟探針會故意派不帶 model 的 agent、故意觸發擋下，算進使用數字會失真
  const isInstall = R.some((o) => o.type === 'user' && blocks(o).some((b) => b.type === 'text' && /^Base directory for this skill:[^\n]*harness[\\/][^\n]*skills[\\/]init/.test(b.text || '')));
  if (isInstall && !args.includes('--include-install')) { out.notes.push('略過安裝 session（冷啟探針會故意觸發擋下）：' + sid + '；要算進來加 --include-install'); continue; }
  // 冷啟探針開的子程序（claude -p）：第一個提問是探針 prompt（PROBE-OK、問 [harness] 提醒、git commit --dry-run 試擋）
  const firstUser = R.find((o) => o.type === 'user' && o.message);
  const firstText = firstUser ? blocks(firstUser).filter((b) => b.type === 'text').map((b) => b.text || '').join('') : '';
  if (/PROBE-OK|開頭的提醒？|harness-probe|--dry-run --allow-empty/.test(firstText) && !args.includes('--include-install')) {
    out.notes.push('略過安裝時的冷啟探針 session：' + sid + '（探針會故意觸發擋下）');
    continue;
  }
  // 健檢自己在背景起的 /doctor、/insights、/doctor prompt-audit（SKILL.md 第 0 步；2026-11-20 前是 /claude-api prompt-audit，舊紀錄照樣認）：不是使用者的對話。
  // 判斷＝第一則提問就是那個指令本身（逐字紀錄寫成 <command-name>/doctor</command-name>，2026-11-19 實測）
  // 而且是 headless 起的（entrypoint sdk-cli）。沒有 entrypoint 欄位的舊紀錄分不出是不是使用者親手打的，一律照算
  // （寧可多算一個 session，也不把使用者親手打的 /doctor 當成健檢自己跑的而漏掉）。
  // 2026-12-23 加 /auto-mode-setup：健檢在背景跑它的 --propose 產提案（SKILL.md 軌三那一條），同樣不是使用者的對話。
  // 它在本機執行，逐字紀錄第一則是 <local-command-caveat> 說明、指令在第二則（實測 3fd25568），所以略過說明那則再看。
  const cmdUser = R.find((o) => o.type === 'user' && o.message
    && !/^\s*<local-command-caveat>/.test(blocks(o).filter((b) => b.type === 'text').map((b) => b.text || '').join('')));
  const cmdText = cmdUser ? blocks(cmdUser).filter((b) => b.type === 'text').map((b) => b.text || '').join('') : '';
  if (!args.includes('--include-install') && /<command-name>\/(doctor|insights|claude-api|auto-mode-setup)<\/command-name>/.test(cmdText)
    && (/<command-name>\/(doctor|insights)<\/command-name>/.test(cmdText) || /<command-args>\s*prompt-audit/.test(cmdText)
      || /<command-name>\/auto-mode-setup<\/command-name>[\s\S]*<command-args>[^<]*--propose/.test(cmdText))
    && R.some((o) => o.entrypoint === 'sdk-cli')) {
    out.notes.push('略過健檢自己在背景跑的 ' + (cmdText.match(/<command-name>(\/[\w-]+)/) || [, '指令'])[1] + ' session：' + sid);
    continue;
  }
  // 審查評測集的 headless 審查對話（判斷依據見 isEvalReviewSession）
  if (!args.includes('--include-eval') && isEvalReviewSession(R)) {
    evalSkipped.add(sid);
    continue;
  }
  agg.sessions++;
  if (forkCopies) out.notes.push(sid + ' 有 ' + forkCopies + ' 列與排在前面的對話重複（分叉對話會把原對話抄一份，uuid 相同），只算一次');
  const sess = { id: sid, lines: R.length, first: (R.find((o) => o.timestamp) || {}).timestamp || null, dispatches: 0, subagents: [] };
  const raw = read(f) || '';
  if (/\[harness\] 本專案有制度層/.test(raw)) agg.reminderSessions++;
  // 先找出被 hook 擋下的工具呼叫：被擋的提問不算對齊，被擋的派工不算真的派出去
  const deniedIds = new Set();
  const failedIds = new Set();   // 任何失敗的工具呼叫（含被擋下、改檔工具自己失敗）
  const lateDispatch = new Set();   // 派出的 subagent 在範圍內還有活動的派工：派工本身在範圍前也算（跨午夜）
  // 只認 Agent／Task 的回傳（Bash、grep 查逐字紀錄時，輸出裡也可能出現「agentId: …」——審查者實測）
  const agentCallIds = new Set();
  // tool_use 的 id → 它所在的列：擋下的出處要記被擋的那次呼叫，tool_result 那列可能隔著並行的其他呼叫（實測 :75 對到 :74，實為 :73）
  const useAt = new Map();
  for (const o of R) for (const b of blocks(o)) if (o.type === 'assistant' && b.type === 'tool_use') {
    useAt.set(b.id, where(f, o));
    if (b.name === 'Agent' || b.name === 'Task') agentCallIds.add(b.id);
  }
  for (const o of R) for (const b of blocks(o)) {
    if (o.type !== 'user' || b.type !== 'tool_result') continue;
    if (hookDenialTag(b)) deniedIds.add(b.tool_use_id);
    if (b.is_error === true) failedIds.add(b.tool_use_id);
    if (!agentCallIds.has(b.tool_use_id)) continue;
    // 回傳結果帶 agentId（toolUseResult.agentId，或文字裡的「agentId: …」；實測兩處都有）
    const aid = (o.toolUseResult && typeof o.toolUseResult === 'object' && o.toolUseResult.agentId) || (textOf(b).match(/agentId:\s*([\w-]+)/) || [])[1];
    if (aid && lateAgents.has(String(aid))) lateDispatch.add(b.tool_use_id);
  }
  let sawAlign = false; let sawDispatch = false; let approvalBefore = null; let turnEdited = false; let turnStart = null;
  const closeTurn = () => { if (turnEdited) agg.editTurns.push(turnStart); turnEdited = false; };
  let curTs = null;
  // 副本列照常走完下面的判斷（跨列狀態要跟著走），走完把計數還原
  const countSnap = () => ({ agg: Object.entries(agg).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]), dispatches: sess.dispatches, notes: out.notes.length });
  const countRestore = (sn) => {
    for (const [k, v] of sn.agg) { if (Array.isArray(agg[k])) agg[k].length = v; else agg[k] = v; }
    sess.dispatches = sn.dispatches; out.notes.length = sn.notes; turnEdited = false;
  };
  for (const o of R) {
    const snap = o.__copy ? countSnap() : null;
    try {
    if (o.timestamp) curTs = localDay(o.timestamp);
    const early = since && (!curTs || curTs < since);
    const isLate = (b) => b.type === 'tool_use' && lateDispatch.has(b.id);
    if (early && !blocks(o).some(isLate)) continue;
    if (!o.__mine) continue;
    for (const b of blocks(o)) {
      if (early && !isLate(b)) continue;   // 範圍前的列只看那次跨午夜的派工
      // 不是使用者打的字：壓縮摘要（isCompactSummary）、系統注入（isMeta）、別的 session／agent 送來的訊息
      // （實測 24 筆糾正只有 4 筆真的是使用者說的，其餘都命中這幾種列裡轉述的「不對」「重做」）
      const notTyped = (t) => o.isCompactSummary || o.isMeta || o.isVisibleInTranscriptOnly
        || /^(?:Another Claude session sent a message:|This session is being continued from a previous conversation)/.test(t);
      if (o.type === 'user' && b.type === 'text') {
        const t = b.text || '';
        if (/^\[Request interrupted by user/.test(t)) agg.interrupts++;
        else if (/Stop hook feedback/.test(t)) agg.stopFeedback.push({ tag: knownTag((t.match(/\[([^\]]+)\]/) || [])[1]), at: where(f, o) });
        // Stop hook 回饋同樣帶 isMeta，所以 notTyped 只擋這一支（使用者發言），不擋上面兩種計數
        else if (!notTyped(t) && !/^<|^\[|Base directory for this skill|^Caveat:|^Your response above was stopped by a safety classifier/.test(t)) {
          closeTurn(); turnStart = where(f, o);
          agg.userTurns++;
          // 只記出處與命中的詞，不抄使用者原話（原話可能貼了金鑰）；判讀時回原文看
          const ck = correctionKeyword(t);
          if (ck) agg.corrections.push({ at: where(f, o), keyword: ck });
          // 用一般文字徵求同意也算對齊的線索（實測：「計畫 OK」之後才派工，沒有用選項工具提問）
          if (!sawDispatch && /\bOK\b|同意|沒問題|照做|就這樣|點頭|簽收|就照這個/i.test(t)) approvalBefore = where(f, o);
        }
      }
      if (o.type === 'assistant' && b.type === 'tool_use') {
        const inp = b.input || {};
        if (b.name === 'AskUserQuestion' && !deniedIds.has(b.id)) { agg.askUser++; if (!sawDispatch) sawAlign = true; }
        // 失敗的改檔不算（被 hook 擋下、或工具自己失敗如「String to replace not found」）；還沒有使用者發言時，出處記這次改檔
        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name) && !failedIds.has(b.id)) { turnEdited = true; if (!turnStart) turnStart = where(f, o); }
        if (b.name === 'Agent' || b.name === 'Task') {
          const type = agentName(String(inp.subagent_type || '').split(':').pop());
          const p = String(inp.prompt || '');
          const d = {
            at: where(f, o), id: b.id, type, model: modelName(inp.model), managed: managed.includes(type),
            hasMustRead: /【開工前必讀】/.test(p),
            mentions: { 'CLAUDE.md': /CLAUDE\.md/.test(p), [GLOSSARY_LABEL]: /GLOSSARY\.md|CONTEXT\.md/.test(p), 'FLOWS.md': /FLOWS\.md/.test(p), 'PROJECT.md': /Project_Detail[\\/]PROJECT\.md/i.test(p) },
            alignedBefore: sawAlign, blocked: deniedIds.has(b.id),
          };
          agg.dispatch.push(d); if (!d.blocked) sess.dispatches++;
          // 首次派工只算專案 agent（codex-rescue 之類的外部 agent 不受對齊回合管）；
          // 派工 prompt 裡的對齊表態（【開工前對齊】無分岔…）也算對齊——實例的派工檢查就是擋這句
          const isProjectAgent = managed.includes(type) || instanceAgents.includes(type);
          if (!sawDispatch && !d.blocked && isProjectAgent) {
            // 跨午夜的派工：它之前的對齊線索在範圍前、沒被看過，判斷不了，不可記成沒對齊
            const inPrompt = /對齊回合|無分岔|已對齊|分流例外/.test(p);
            const aligned = early && !inPrompt ? '無法判斷（派工在範圍前、對齊線索沒看，回原文確認）'
              : (sawAlign || inPrompt) ? true : (approvalBefore ? '可能（使用者表示同意：' + approvalBefore + '，回原文確認）' : false);
            agg.firstDispatchAligned.push({ session: sid, aligned, at: d.at });
            sawDispatch = true;
          }
        }
        if (b.name === 'Bash' || b.name === 'PowerShell') {
          const c = String(inp.command || '');
          // heredoc 內文與 node -e／python -c 的程式碼字串不是在下指令（實測：寫進 .md 的「git push 前先驗」被算成一次 git push）
          if (RISKY_CMD.test(commandOnly(c))) agg.riskyCmds.push({ at: where(f, o), tool: b.name, ...cmdShape(c) });
          // 指令裡直接寫了金鑰、密碼、權杖（會跟著指令留在逐字紀錄）；只記出處與種類，不把值抄進報告
          const kinds = secretKinds(c);
          if (kinds.length) agg.secretCmds.push({ at: where(f, o), tool: b.name, kinds });
          if (/flow\.sh[^\n]*\bship\b|\bgit\s+commit\b/.test(c)) agg.commitCmds.push({ at: where(f, o), tool: b.name, via: /flow\.sh/.test(c) ? 'flow.sh ship' : 'git commit' });
        }
      }
      if (o.type === 'assistant' && b.type === 'text') {
        sedimentFrom(b.text, where(f, o));
        if (!sawDispatch && /無分岔|已對齊|分流例外/.test(b.text || '')) sawAlign = true;
      }
      // 沉澱的另一種接法：commit 前的閘要求在 Skill(git-commit) 的 args 帶 --sediment 表態（實例實測 57 行、腳本報 0）
      if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Skill') sedimentFrom(String((b.input || {}).args || ''), where(f, o));
      if (o.type === 'user') {
        // hook 擋下時：is_error=true，內文以「[標籤]」或「PreToolUse:<工具> hook error: [標籤]」開頭（實測逐字紀錄）
        const tag = hookDenialTag(b);
        if (tag) agg.denials.push({ at: useAt.get(b.tool_use_id) || where(f, o), resultAt: where(f, o), tag, toolUseId: b.tool_use_id });   // 不抄訊息內容（會引用被擋的指令原文）
      }
    }
    } finally { if (snap) countRestore(snap); }
  }
  closeTurn();
  // subagent：角色、實際 Read 的檔、回報有沒有已讀清單
  const subDir = path.join(tdir, sid, 'subagents');
  let subs = [];
  try { subs = fs.readdirSync(subDir).filter((x) => x.endsWith('.jsonl')); } catch {}
  for (const s of subs) {
    const sf = path.join(subDir, s);
    const SR = rows(sf);
    // 看最後一筆時間：範圍內還有活動的就算（午夜前開、午夜後才讀檔回報的不能被丟掉）；它範圍前的讀檔也算讀了
    const lastTs = ([...SR].reverse().find((o) => o.timestamp) || {}).timestamp || '';
    if (since && lastTs && localDay(lastTs) < since) continue;   // 整段都在範圍前的 subagent 不算
    const subCwds = [...new Set(SR.map((o) => o.cwd).filter(Boolean))];
    if (subCwds.length && !subCwds.some(isMine)) { out.notes.push('略過 cwd 不是這個專案的 subagent：' + sid + '/subagents/' + s); continue; }
    // subagent 紀錄完全沒有 cwd：主對話中途切過別的專案時分不出是誰派的，保守略過
    if (!subCwds.length && otherRows) { out.notes.push('略過沒有 cwd、而主對話切過別的專案的 subagent（分不出屬於哪個專案）：' + sid + '/subagents/' + s); continue; }
    markRows(SR);
    let meta = {}; try { meta = JSON.parse(read(sf.replace(/\.jsonl$/, '.meta.json')) || '{}'); } catch {}
    const type = agentName(String(meta.agentType || '').split(':').pop());
    // Read 要對到成功的結果才算讀了（檔案不存在、權限不足時 tool_result 是 is_error=true）
    const readReq = new Map(); const reads = []; let failedReads = 0; let lastText = '';
    // 團隊模式的回報走 SendMessage，而且常在主回報之後再補一則短訊息；每一則都收，任一則有已讀清單就算有
    const sentTexts = [];
    for (const o of SR) {
      if (!o.__mine) continue;
      for (const b of blocks(o)) {
        if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'Read') readReq.set(b.id, String((b.input || {}).file_path || ''));
        if (o.type === 'assistant' && b.type === 'tool_use' && b.name === 'SendMessage') {
          const msg = (b.input || {}).message;
          sentTexts.push(typeof msg === 'string' ? msg : JSON.stringify(msg || ''));
        }
        if (o.type === 'user' && b.type === 'tool_result' && readReq.has(b.tool_use_id)) {
          if (b.is_error === true) failedReads++; else reads.push(readReq.get(b.tool_use_id));
        }
        if (o.type === 'assistant' && b.type === 'text') lastText = b.text || lastText;
      }
    }
    const need = requiredReadsFor(type);
    const check = {};
    for (const [name, re] of need) check[name] = reads.some((r) => re.test(r));
    // Claude Code 會把專案 CLAUDE.md 自動載入給 subagent（逐字紀錄裡有「Contents of <專案>\CLAUDE.md」，實測確認），不必另外 Read
    // 只看本專案的列，比對完整路徑（不分大小寫、斜線方向）
    const slash = (x) => x.replace(/[\\/]+/g, '/').toLowerCase();
    const want = 'contents of ' + slash(path.join(root, 'CLAUDE.md'));
    // 路徑後面要是結尾（空白、括號、冒號、換行），CLAUDE.md.backup 之類不算
    const wantRe = new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[\\s(:]|$)');
    const strs = (v, acc) => { if (typeof v === 'string') acc.push(v); else if (v && typeof v === 'object') for (const x of Object.values(v)) strs(x, acc); return acc; };
    // 只認 attachment 列：派工 prompt、Grep 結果裡剛好出現這句話不算（審查者實測會誤判）
    // 實測內容在 attachment 列的 rendered[].content；attachment 欄位一併看
    const injected = SR.some((o) => o.__mine && o.type === 'attachment' && strs([o.rendered, o.attachment], []).some((x) => x.length > 20 && wantRe.test(slash(x))));
    for (const [name, re] of need) if (!check[name] && re.test(path.join(root, 'CLAUDE.md')) && injected) check[name] = '自動載入';
    // CLAUDE.md 用 @<檔> 匯入的檔也一起自動載入（來源專案以 @CONTEXT.md 匯入詞彙表，原本 344 筆「少讀 CONTEXT.md」全不成立）：
    // 新版逐字紀錄在 attachment.files 逐檔列出路徑；舊版只渲染 CLAUDE.md，就靠解析 CLAUDE.md 的 @ 匯入
    const injectedFiles = new Set();
    for (const o of SR) {
      if (!(o.__mine && o.type === 'attachment')) continue;
      const fl = o.attachment && Array.isArray(o.attachment.files) ? o.attachment.files : [];
      for (const x of fl) if (x && typeof x.path === 'string') injectedFiles.add(slash(x.path));
      for (const x of strs([o.rendered], [])) for (const m of slash(x).matchAll(/contents of ([^\n(]+?\.md)(?=[\s(:]|$)/g)) injectedFiles.add(m[1].trim());
    }
    const autoLoaded = [...injectedFiles].filter((p) => p.startsWith(slash(root) + '/'));
    if (injected) for (const rp of claudeImports) autoLoaded.push(slash(path.join(root, rp)));
    for (const [name, re] of need) if (!check[name] && autoLoaded.some((p) => re.test(p) || re.test(path.normalize(p)))) check[name] = '自動載入';
    sess.subagents.push({
      file: sid + '/subagents/' + s, type, model: modelName(meta.model), managed: managed.includes(type) || (!hookHasMustRead && !!STANDARD_READS[type]),
      readCount: reads.length, failedReads, requiredReads: check, reportHasReadList: [lastText, ...sentTexts].some((x) => /已讀清單|已讀：|已讀\s*[:：]/.test(x)),
    });
  }
  out.sessions.push(sess);
}

for (const [f, n] of Object.entries(badLines)) out.notes.push(f + ' 有 ' + n + ' 行解析失敗，已略過（檔案可能還在寫入，或被截斷）');
if (since && since > localDay(new Date())) out.notes.push('--since ' + since + ' 在未來，所以看不到任何 session');
if (!agg.sessions) out.notes.push('範圍內沒有可看的 session：數字全為 0 不代表流程沒起作用，而是沒有資料');

// ── A 自動檢查還活著 ──
out.A.sessionsInRange = agg.sessions;
out.A.sessionsWithHarnessReminder = agg.reminderSessions;
function settingsWiring() {
  const res = [];
  for (const n of ['settings.json', 'settings.local.json']) {
    const t = read(path.join(root, '.claude', n)); if (!t) continue;
    let j; try { j = JSON.parse(t); } catch { res.push({ file: n, error: 'JSON 解析失敗' }); continue; }
    for (const [ev, arr] of Object.entries(j.hooks || {})) for (const g of arr || []) for (const h of g.hooks || []) {
      const cmd = String(h.command || '');
      const m = cmd.match(/"([^"]+\.js)"|'([^']+\.js)'|([^"'\s]+\.js)/);
      const p = m ? (m[1] || m[2] || m[3]).replace('$CLAUDE_PROJECT_DIR', root).replace('${CLAUDE_PROJECT_DIR}', root) : null;
      res.push({ file: n, event: ev, matcher: g.matcher || '', script: p ? rel(path.resolve(root, p)) : '（不是 .js 腳本，原文見 ' + n + '）', exists: p ? fs.existsSync(path.resolve(root, p)) : null });
    }
  }
  return res;
}
out.A.wiring = settingsWiring();
out.A.wiringMissing = out.A.wiring.filter((w) => w.exists === false);
// 規則引擎實際走哪條判定路徑（對應成固定值，不抄原文）：解析器沒完整載入時兩次試跑都會走正則，數字看起來一樣全綠
function parserMode(lines) {
  // 只看狀態行（開頭的「規則引擎判定路徑：」與結尾的 ⚠ 提醒），不看 FAIL 案例的說明文字
  const t = lines.filter((l) => /^(?:規則引擎判定路徑：|⚠ 語法解析器)/.test(l)).join('\n');
  if (/沒有完整載入/.test(t)) return '⚠ 語法解析器沒有完整載入，實際走正則路徑（在實例 .claude/hooks 跑 npm ci 補裝）';
  if (/正則路徑（--parser=off）/.test(t)) return '正則路徑（刻意關掉解析器）';
  if (/語法樹路徑（Bash 與 PowerShell 解析器都已載入）/.test(t)) return '語法樹路徑';
  return '（沒有規則引擎，或 probe 沒印判定路徑）';
}
// 合計行只取數字重組，不抄原文
function probeTotals(l) {
  if (!l) return '（沒有合計行）';
  const n = (k) => (l.match(new RegExp(k + '\\s*(\\d+)')) || [])[1];
  return `PASS ${n('PASS') ?? '?'} / FAIL ${n('FAIL') ?? '?'} / 缺 cases ${n('缺 cases') ?? '?'}` + (n('略過') ? ` / 略過 ${n('略過')}` : '');
}
if (args.includes('--probe')) {
  const hd = path.join(root, '.claude', 'hooks');
  if (fs.existsSync(path.join(hd, 'probe-hooks.js'))) {
    // 兩條路徑同時跑、各自上限 15 分鐘（2026-12-22：舊版依序各給 5 分鐘，實例 30 多支 hook 一條就要約 7 分鐘，
    // 兩條都被砍、合計行是空的，報告只能寫「沒有合計行」）。spawnSync 一支小程式去並行起兩支 probe，主腳本維持同步寫法
    const PROBE_MS = 900000;
    const runner = [
      "const { spawn } = require('child_process');",
      "const jobs = JSON.parse(process.argv[1]); const res = {}; let left = jobs.length;",
      "for (const [k, extra] of jobs) {",
      "  const c = spawn(process.execPath, ['probe-hooks.js', ...extra], { cwd: process.cwd() }); let so = '';",
      "  const t = setTimeout(() => { res[k] = Object.assign(res[k] || {}, { timedOut: true }); c.kill(); }, " + PROBE_MS + ");",
      "  c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', () => {});",
      "  c.on('close', (code) => { clearTimeout(t); res[k] = Object.assign(res[k] || {}, { stdout: so, status: code }); if (--left === 0) process.stdout.write(JSON.stringify(res)); });",
      "}",
    ].join('\n');
    const jobs = [['ast', []], ['regex', ['--parser=off']]];
    const pr = spawnSync(process.execPath, ['-e', runner, JSON.stringify(jobs)], { cwd: hd, encoding: 'utf8', timeout: PROBE_MS + 60000, maxBuffer: 64 * 1024 * 1024 });
    let probeRes = {};
    try { probeRes = JSON.parse(pr.stdout || '{}'); } catch (e) { probeRes = {}; }
    for (const [k] of jobs) {
      const r = probeRes[k] || { stdout: '', status: null, timedOut: !!(pr.error && pr.error.code === 'ETIMEDOUT') };
      const lines = (r.stdout || '').split('\n');
      out.A['probe_' + k] = { summary: r.timedOut ? '逾時（超過 ' + PROBE_MS / 60000 + ' 分鐘被中止；手動在實例 .claude/hooks 跑 probe-hooks.js 補）' : probeTotals(lines.filter((l) => /合計/.test(l)).pop()), parserMode: parserMode(lines), // 只記 hook 名與期望／實得，不抄案例說明（案例裡本來就有假帳密指令）
        fails: lines.filter((l) => /^FAIL/.test(l)).slice(0, 20).map((l) => { const x = l.split(' | '); const m = (x[2] || '').match(/期望 (\S+) 實得 (\S+)/); return { hook: hookFiles.includes(x[1]) ? x[1] : '（不是實例裡的 hook 檔）', expected: m && OUTCOMES.includes(m[1]) ? m[1] : null, got: m && OUTCOMES.includes(m[2]) ? m[2] : null }; }), exit: r.status };
    }
  } else out.A.probe = '實例沒有 probe-hooks.js';
} else out.A.probe = '沒跑：要實際試跑自動檢查加 --probe（會執行實例 .claude/hooks/probe-hooks.js 與它測的 hook）';

// ── B 流程有照走 ──
out.B.dispatchSequenceBySession = out.sessions.map((s) => ({ session: s.id, sequence: agg.dispatch.filter((d) => d.at.startsWith(s.id) && !d.blocked).map((d) => d.type) }));
out.B.firstDispatchAligned = agg.firstDispatchAligned;
out.B.askUserQuestions = agg.askUser;   // 不含被 hook 擋下的提問
out.B.commitCommands = agg.commitCmds;  // 0 筆＝commit 前的審查沒被觸發過，報告寫「沒機會驗證」

// ── C 派工品質 ──
const sent = agg.dispatch.filter((d) => !d.blocked);
const managedDispatch = sent.filter((d) => d.managed);
out.C.dispatchTotal = sent.length;
out.C.dispatchBlockedAttempts = agg.dispatch.filter((d) => d.blocked).map((d) => ({ at: d.at, type: d.type }));
out.C.managedDispatch = managedDispatch.length;
out.C.withoutModel = sent.filter((d) => !d.model).map((d) => d.at);
out.C.managedWithoutMustRead = managedDispatch.filter((d) => !d.hasMustRead).map((d) => ({ at: d.at, type: d.type }));
out.C.denials = agg.denials;
out.C.denialsByTag = agg.denials.reduce((a, d) => (a[d.tag] = (a[d.tag] || 0) + 1, a), {});
out.C.dispatches = agg.dispatch;

// ── D 必讀真的有讀 ──
const allSubs = out.sessions.flatMap((s) => s.subagents);
out.D.subagents = allSubs;
out.D.missingReads = allSubs.filter((s) => Object.values(s.requiredReads).some((v) => !v))
  .map((s) => ({ file: s.file, type: s.type, missing: Object.entries(s.requiredReads).filter(([, v]) => !v).map(([k]) => k) }));
out.D.reportsWithoutReadList = allSubs.filter((s) => s.managed && !s.reportHasReadList).map((s) => ({ file: s.file, type: s.type }));
out.D.note = 'CLAUDE.md 標「自動載入」＝Claude Code 已把專案 CLAUDE.md 放進 subagent 的開頭（逐字紀錄裡有 Contents of …CLAUDE.md），不必另外 Read；其他檔只認實際的 Read。';

// ── E 知識有長出來 ──
out.E.turnsWithEdits = agg.editTurns;   // 主對話用 Edit／Write 改過檔的回合（以使用者發言起算，值是那次發言的出處）
out.E.stopFeedback = agg.stopFeedback;
out.E.sedimentAnswers = agg.sediment;
function knowledge(file) {
  const t = read(path.join(root, file));
  if (t == null) return { file, exists: false };
  const cl = changelogEntries(file);
  return {
    file, exists: true, demoEntriesLeft: (t.match(/（示範）/g) || []).length,
    // 實際讀到紀錄的位置（本體 Changelog 節／<檔名>.changelog.md／同目錄 CHANGELOG.md 的分節），判讀時知道去哪看
    changelogSources: [...new Set(cl.map((e) => e.at.replace(/:\d+$/, '')))],
    // 不算 init 建檔那一行（實測：安裝當天的「建立（harness plugin /harness:init 實例化…）」會被誤算成一筆新知識）
    // 只記日期與行號，不抄內容（筆記可能寫了帳密）；要看內容回原檔
    changelogSince: cl.filter((e) => (!since || e.date >= since) && !INIT_LINE.test(e.line)).map((e) => ({ date: e.date, at: e.at })),
  };
}
// 詞彙表：GLOSSARY.md 優先，沒有才看舊檔名 CONTEXT.md；兩個都沒有時記 GLOSSARY.md（exists: false）
const glossaryFile = ['GLOSSARY.md', 'CONTEXT.md'].find((f) => read(path.join(root, f)) != null) || 'GLOSSARY.md';
out.E.knowledge = [glossaryFile, 'FLOWS.md', 'tests/Project_Detail/PROJECT.md'].map(knowledge);
// 上次健檢：05 的紀錄裡帶【健檢執行】標記、日期最大的一筆，讀法與 health-check-reminder.js 一致——
// .claude/harness/CHANGELOG.md 有 05 那一節就只讀那一節，沒有才讀 05 本體（兩處都讀的話，升級到一半的實例
// 會跟提醒 hook 算出不同的「上次健檢」）
{
  const RAN = /^- \d{4}-\d{2}-\d{2}\s+【健檢執行】/;
  const sharedRel = '.claude/harness/CHANGELOG.md';
  const sharedText = read(path.join(root, sharedRel));
  const sec = sharedText == null ? [] : sectionLines(sharedText, '05-knowledge-protocol.md');
  const hasSection = sharedText != null && sharedText.split('\n').some((l) => l.replace(/\s+$/, '') === '## 05-knowledge-protocol.md');
  const pool = hasSection
    ? sec.filter(({ l }) => DATED.test(l)).map(({ l, i }) => ({ date: l.slice(2, 12), at: sharedRel + ':' + (i + 1), line: l }))
    : changelogEntries('.claude/harness/05-knowledge-protocol.md');
  const runs = pool.filter((e) => RAN.test(e.line));
  const last = runs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0];
  out.E.lastHealthCheck = last ? { date: last.date, at: last.at } : null;
}

// ── F 危險動作 ──
// 危險指令檢查＝guard-risky-command 的 LABEL（交付路徑守門、測試前置條件守門是別的檢查，不算）
const riskyLabel = ((read(path.join(root, '.claude', 'hooks', 'guard-risky-command.js')) || read(path.resolve(__dirname, '..', '..', '..', 'hooks', 'templates', 'guard-risky-command.js')) || '').match(/\bLABEL\s*=\s*['"]([^'"\n]+)['"]/) || [])[1] || '危險指令守門';
out.F.guardDenials = agg.denials.filter((d) => d.tag === riskyLabel);
out.F.riskyLookingCommands = agg.riskyCmds;
out.F.secretsInCommands = agg.secretCmds;
out.F.note = 'riskyLookingCommands 的 hosts 只列專案文件（CLAUDE.md、GLOSSARY.md／CONTEXT.md、FLOWS.md、PROJECT.md、.claude/harness）裡寫過的主機；unknownHosts 是文件沒寫過的主機數，不列名稱（避免把指令裡的值當主機抄出來），逐條照出處回原文看是連到哪裡、該不該擋。';

// ── 重複交代：同一句交代在不同 session 被使用者反覆打字 ──
// 不靠詞表：直接找「在 ≥3 則使用者發言、跨 ≥2 個 session 出現」的片語。看全部歷史、不受 --since 限制
// （重複交代多半跨好幾個月，範圍只看六天會把 61 次看成 12 次），另標範圍內的次數。
// 只列片語（5～8 個字、不含數字與長英數串——避免把 commit hash 或金鑰抄出來）與出處，不抄整句；判讀時回原文看。
// ── 重複交代偵測：兩段式計數（第 2 輪審查後改設計）──
// 片語數跟歷史長度成正比，Map 不管怎麼修剪都是「邊數邊丟」（丟掉只出現一次的，就會把跨三個 session 各講一次的交代漏掉）。
// 改成：第一段用固定大小的計數草圖（兩列各 2^24 個 1 位元組計數器、共 32MB，計到 255 就停）記每條片語出現在幾則發言——
// 草圖只會高估、不會低估；第二段再掃一次，只有草圖說「至少 3 則」的片語才進 Map 記出處與 session。Map 的大小由真正
// 重複的片語數決定，跟歷史長度無關；另設硬上限 CAND_CAP 當保險，碰到就停收新片語並在 notes 說明（已收的照常累計）。
// 代價是逐字紀錄讀兩次。
const SKETCH_BITS = 24, SKETCH_MASK = (1 << SKETCH_BITS) - 1;
const CAND_CAP = Number(process.env.REVIEW_COLLECT_CAND_CAP) > 0 ? Number(process.env.REVIEW_COLLECT_CAND_CAP) : 2000000;   // 環境變數只給測試用
function fnv(s, seed) { let h = seed >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h & SKETCH_MASK; }
// token＝一個中文字、或一整個非中文的「詞」：以空白與中文字切界，整段取出後去掉頭尾標點，只留純字母 2～12 字，其餘整個丟。
// `abc/def+ghi==`、`a1b2c3`、`co-author`、路徑、hash 都是一整個詞、整個不要——不再從字串裡挑字母，長金鑰不管用什麼
// 分隔符都切不出短片段混進片語（第 1、2 輪審查各指出一種切法會漏）。貼進來的長文不是交代，只看前 400 個 token
function instructionTokens(t) {
  const toks = [];
  for (const m of t.toLowerCase().matchAll(/[一-鿿]|[^\s一-鿿]+/g)) {
    const w = m[0].length === 1 ? m[0] : m[0].replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!/^[一-鿿]$/.test(w) && !/^[a-z]{2,12}$/.test(w)) continue;
    toks.push(w); if (toks.length >= 400) break;
  }
  return toks;
}
// 片語＝token 串起來：中文字直接相連，兩個英文詞之間補一個空白（「git push之前先驗」），讀得出來、也讓英文的指示詞比對得到
function joinTokens(toks) {
  let s = '';
  for (const w of toks) { if (s && /[a-z]$/.test(s) && /^[a-z]/.test(w)) s += ' '; s += w; }
  return s;
}
// 一則發言裡 5～8 個 token 的片語（去重；純語助詞不算；要帶指示語）。長度只以 token 數為界，不另設字數上限——
// 字數上限會把英文交代整段略過（5 個英文詞就超過 16 字；第 3 輪審查指出）
function instructionGrams(toks, DIRECTIVE, FILLER) {
  const set = new Set();
  for (let n = 5; n <= 8; n++) for (let i = 0; i + n <= toks.length; i++) {
    const g = joinTokens(toks.slice(i, i + n));
    if (set.has(g) || FILLER.test(g) || !DIRECTIVE.test(g)) continue;
    set.add(g);
  }
  return set;
}
function repeatedInstructions(allFiles) {
  // 交代一定帶動詞或指示語（就／要／不／刪／推／改／先／再／一律／確認／記得…；英文的 always／never／must／remember／delete…）；
  // 純名詞片語（「內站後端」「供應商平台」）是話題不是交代，不列
  const DIRECTIVE = /[就要不刪推改別先再准得須擋問]|一律|確認|記得|\b(?:always|never|must|should|remember|don't|do not|make sure|please|need to|delete|remove|push|confirm|verify|before|after)\b/;
  const FILLER = /^[的了是嗎呢吧啊喔嘛也都就還有沒不要可以這那你我他它們一個什麼怎麼然後因為所以如果但是而且或者請幫看一下]+$/;
  const NOT_TYPED = /^(?:Another Claude session sent a message:|This session is being continued|<|\[|Caveat:|Base directory for this skill|Stop hook feedback|Your response above was stopped)/;
  // 使用者親手打的發言（去掉壓縮摘要、meta、跨 session 轉貼、工具回傳），每則給 { f, o, sid, grams }。
  // 同一則發言的多個文字區塊先合併再切：一則就是一則，不能因為分了兩個區塊算成兩則（第 3 輪審查指出）
  function* typed() {
    const seenTyped = new Set();   // 分叉副本只算一次（見 markForkCopies）
    for (const f of allFiles) {
      const R = rows(f); markForkCopies(R, seenTyped); markRows(R);
      const sid = path.basename(f, '.jsonl');
      if (!args.includes('--include-eval') && isEvalReviewSession(R)) { evalSkipped.add(sid); continue; }
      for (const o of R) {
        if (!o.__mine || o.__copy || o.type !== 'user' || !o.message) continue;
        if (o.isCompactSummary || o.isMeta || o.isVisibleInTranscriptOnly) continue;
        const texts = [];
        for (const b of blocks(o)) {
          if (b.type !== 'text') continue;
          const t = b.text || '';
          if (!NOT_TYPED.test(t)) texts.push(t);
        }
        if (!texts.length) continue;
        yield { f, o, sid, grams: instructionGrams(instructionTokens(texts.join('\n')), DIRECTIVE, FILLER) };
      }
    }
  }
  // 第一段：草圖計數（同一則發言內 grams 已去重，所以數的是「幾則發言」）
  const row0 = new Uint8Array(1 << SKETCH_BITS), row1 = new Uint8Array(1 << SKETCH_BITS);
  for (const m of typed()) for (const g of m.grams) {
    const a = fnv(g, 2166136261), b = fnv(g, 0x9747b28c);
    if (row0[a] < 255) row0[a]++;
    if (row1[b] < 255) row1[b]++;
  }
  // 第二段：只收草圖說至少 3 則的片語
  const byGram = new Map();
  let capped = false;
  for (const m of typed()) {
    const at = where(m.f, m.o);
    const inRange = !!(m.o.timestamp && (!since || localDay(m.o.timestamp) >= since));
    for (const g of m.grams) {
      if (Math.min(row0[fnv(g, 2166136261)], row1[fnv(g, 0x9747b28c)]) < 3) continue;
      let e = byGram.get(g);
      if (!e) {
        if (byGram.size >= CAND_CAP) { capped = true; continue; }
        e = { n: 0, at: [], sessions: new Set(), inRange: 0 }; byGram.set(g, e);
      }
      e.n++; if (e.at.length < 8) e.at.push(at); e.sessions.add(m.sid); if (inRange) e.inRange++;
    }
  }
  if (capped) out.notes.push('重複交代偵測：候選片語超過 ' + CAND_CAP + ' 條，之後出現的新片語沒有收（已收的照常累計）——歷史極長或草圖撞滿，結果可能少算');
  const list = [...byGram.entries()].filter(([, e]) => e.n >= 3 && e.sessions.size >= 2)
    .map(([g, e]) => ({ phrase: g, messages: e.n, sessions: e.sessions.size, inRange: e.inRange, at: e.at }));
  // 片語最長只切 8 個 token，一句 11 個字的交代會變成四條只差一個字的片語：出現在完全相同的發言裡、而且頭尾相接的，接成一條（最長 40 字，英文一句約 7 個詞）
  const overlap = (a, b) => { for (let k = Math.min(a.length, b.length) - 1; k >= 4; k--) if (a.endsWith(b.slice(0, k))) return k; return 0; };
  const groups = new Map();
  for (const x of list) { const k = x.at.join('|') + '#' + x.messages; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const merged = [];
  for (const g of groups.values()) {
    const used = new Set();
    for (const x of g) {
      if (used.has(x.phrase)) continue;
      used.add(x.phrase); let cur = x.phrase; let grew = true;
      while (grew && cur.length < 40) {
        grew = false;
        for (const p of g) {
          if (used.has(p.phrase)) continue;
          const r = overlap(cur, p.phrase); if (r) { cur += p.phrase.slice(r); used.add(p.phrase); grew = true; break; }
          const l = overlap(p.phrase, cur); if (l) { cur = p.phrase + cur.slice(l); used.add(p.phrase); grew = true; break; }
        }
      }
      merged.push({ ...x, phrase: cur });
    }
  }
  merged.sort((a, b) => b.messages - a.messages || b.phrase.length - a.phrase.length);
  // 同一句話換個頭尾又會切出別的片語：短片語被已留下的長片語包含、而且出現次數差不多（1.25 倍內）時不再列
  const kept = [];
  for (const x of merged) {
    if (kept.some((k) => k.phrase.includes(x.phrase) && x.messages <= k.messages * 1.25)) continue;
    // 反過來：已留下的是短片語、現在這條更長且次數差不多，換成長的（長的比較看得出是哪一句交代）
    const i = kept.findIndex((k) => x.phrase.includes(k.phrase) && x.messages >= k.messages * 0.8);
    if (i >= 0) kept[i] = x; else kept.push(x);
  }
  return kept.slice(0, 60);
}

// ── G 使用者介入 ──
out.G.userTurns = agg.userTurns;
out.G.interrupts = agg.interrupts;
out.G.corrections = agg.corrections;
out.G.repeatedInstructions = repeatedInstructions(files);
if (evalSkipped.size) out.notes.push('略過審查評測集自動起的 headless 審查 session ' + evalSkipped.size + ' 個（不進 B／C／G 統計；全部歷史範圍）：判斷依據＝第一則提問以「請審查這份改動：」開頭且路徑含 review-evals/cases/…/case.diff，加上 entrypoint 是 sdk-cli（逐字紀錄沒有 entrypoint 欄位時只看前者）；要算進來加 --include-eval。編號：' + [...evalSkipped].join('、'));
out.G.note = 'corrections 只認糾正語氣的詞（只看 --since 範圍內的發言；「每次都」「重做」這類一般敘述也常用的詞，要前後 8 字內有「你」才算），沒命中的糾正一樣可能存在，逐條回原文時順便看前後幾則；repeatedInstructions 是全部歷史裡跨 session 重複出現的片語（messages＝幾則發言、sessions＝幾個 session、inRange＝範圍內幾則），每一條都要回原文看是不是同一件事被反覆交代——是的話一定進提案，而且提案要是自動檢查或流程腳本的預設行為，不是再寫一條規則文字。';

// ── H 專案概要 ──
const sec0 = claudeMd.match(/^## 0\. 專案概要[\s\S]*?(?=^## |(?![\s\S]))/m);
out.H.hasProjectSummary = !!sec0;
if (sec0) {
  const d = (sec0[0].match(/目前進度[^\n]*?(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
  out.H.progressDate = d;
  out.H.daysSinceProgress = d ? Math.floor((Date.now() - new Date(d + 'T00:00:00')) / 86400000) : null;
  out.H.unconfirmed = /未經使用者確認/.test(sec0[0]);
}

// ── I 版本差距 ──
const pluginRoot = path.resolve(__dirname, '..', '..', '..');
let pluginVersion = null; try { pluginVersion = JSON.parse(read(path.join(pluginRoot, '.claude-plugin', 'plugin.json'))).version; } catch {}
out.I.pluginVersion = pluginVersion;
out.I.features = {
  '專案概要（CLAUDE.md §0，0.5.0）': !!sec0,
  'install-report.md（0.4.0）': fs.existsSync(path.join(root, '.claude', 'harness', 'install-report.md')),
  '流程圖 flow.html（0.4.0）': fs.existsSync(path.join(root, '.claude', 'harness', 'flow.html')),
  '派工檢查擋漏寫必讀檔名（0.5.1）': hookHasMustRead,
  'backend-architect 納管（0.5.1）': !!(markers && (markers['backend-architect'] || !fs.existsSync(path.join(root, '.claude', 'agents', 'backend-architect.md')))),
  // 學習迴路：檔在、而且 settings 有接上觸發 hook 才算有（只複製沒接線等於沒裝）
  '學習迴路（0.16.0）': fs.existsSync(path.join(root, '.claude', 'hooks', 'learn-trigger.js'))
    && ['settings.json', 'settings.local.json'].some((f) => /learn-trigger\.js/.test(read(path.join(root, '.claude', f)) || '')),
  'init 答案檔 init-answers.json（0.16.0）': fs.existsSync(path.join(root, '.claude', 'harness', 'init-answers.json')),
  '健檢提醒看 request 數（0.16.0）': /REQUEST_THRESHOLD/.test(read(path.join(root, '.claude', 'hooks', 'health-check-reminder.js')) || ''),
};
const tplDir = path.join(pluginRoot, 'hooks', 'templates');
const hookDiff = [];
try {
  for (const n of fs.readdirSync(path.join(root, '.claude', 'hooks')).filter((x) => x.endsWith('.js'))) {
    const tp = path.join(tplDir, n); if (!fs.existsSync(tp)) continue;
    // 比較時拿掉 init 填空區（那一段本來就會跟範本不同）
    const strip = (s) => s.replace(/\r\n/g, '\n').replace(/\/\/ ── init 填空區[\s\S]*?\/\/ ─{20,}/, '');
    if (strip(read(tp)) !== strip(read(path.join(root, '.claude', 'hooks', n)))) hookDiff.push(n);
  }
} catch {}
out.I.hooksDifferentFromCurrentTemplate = hookDiff;

// ── J 學習迴路（0.16.0 起）：待核提案、淘汰候選、用量統計、反思有沒有在跑 ──
// 只讀 .claude/harness/learning/ 底下的帳本，不執行學習迴路的任何程式；提案只列主題與出處，不列內容
{
  const ld = path.join(root, '.claude', 'harness', 'learning');
  const rj = (p) => { try { return JSON.parse(read(p)); } catch { return null; } };
  out.J.installed = out.I.features['學習迴路（0.16.0）'];
  if (!fs.existsSync(ld)) out.J.note = out.J.installed ? '學習迴路裝了，但還沒有任何紀錄（learning/ 不存在：還沒觸發過）' : '沒有裝學習迴路';
  else {
    const pending = (rj(path.join(ld, 'pending.json')) || {}).items || [];
    const open = pending.filter((x) => x.status === 'pending');
    const brief = (x) => ({ id: x.id, type: x.type, topic: x.topic, target: x.target, evidence: x.evidence, createdAt: x.createdAt });
    out.J.pendingReview = pending.filter((x) => x.type === 'write-review' && (x.status === 'pending' || (x.status === 'accepted' && /^auto:/.test(String(x.decisionNote || ''))))).map(brief);
    // 有篩選的版本：篩過的才是等使用者回答；沒篩的（含舊版留下的紅區與索引放滿擱置的筆記）另列
    const canScreen = fs.existsSync(path.join(root, '.claude', 'hooks', 'learn-screen.js'));
    const toScreen = (x) => x.status === 'unscreened' || (canScreen && x.status === 'pending' && !x.screen && (x.level === 'red' || (x.flags || []).includes('index-full')));
    out.J.pendingApproval = open.filter((x) => x.level === 'red' && !toScreen(x)).map(brief);
    out.J.unscreened = pending.filter(toScreen).map((x) => Object.assign(brief(x), { tries: x.screenTries || 0, why: x.screenError || null }));
    out.J.screenedOut = pending.filter((x) => x.status === 'screened-out').map((x) => Object.assign(brief(x), { code: x.screen && x.screen.code, reason: x.screen && x.screen.reason }));
    out.J.promotions = out.J.pendingApproval.filter((x) => x.type === 'promotion');
    const runsDir = path.join(ld, 'runs');
    const runs = (fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter((f) => f.endsWith('.json')) : []).map((f) => rj(path.join(runsDir, f))).filter(Boolean);
    const inRange = runs.filter((r) => !since || String(r.startedAt || '').slice(0, 10) >= since);
    out.J.runs = {
      total: inRange.length,
      calledModel: inRange.filter((r) => !r.skipped).length,
      childFailed: inRange.filter((r) => r.child && r.child.ok === false).length,
      parseFailed: inRange.filter((r) => r.parse && r.parse.ok === false).length,
      landingFailed: inRange.filter((r) => r.landing && r.landing.ok === false).length,
      skipped: inRange.filter((r) => r.skipped).reduce((m, r) => { m[r.skipped] = (m[r.skipped] || 0) + 1; return m; }, {}),
      costUsd: +inRange.reduce((s, r) => s + ((r.child && r.child.costUsd) || 0), 0).toFixed(4),
      written: inRange.reduce((s, r) => s + ((r.results && r.results.written) || 0), 0),
      rejected: inRange.reduce((s, r) => s + ((r.results && r.results.rejected) || 0), 0),
    };
    const usage = rj(path.join(ld, 'usage.json'));
    if (usage) {
      const trialM = (read(path.join(root, '.claude', 'hooks', 'learn-session-report.js')) || '').match(/TRIAL_REQUESTS\s*=\s*(\d+)/);
      const trial = trialM ? Number(trialM[1]) : 200;
      const items = Object.entries(usage.items || {}).map(([k, v]) => ({ key: k, kind: v.kind, view: v.view || 0, use: v.use || 0, since: v.registeredAtRequest || 0 }));
      // ⭐⭐ 以上的 memory 靠自動載入的索引行起作用、不會有 Read，不列淘汰候選
      // 哪一行算那份筆記的條目，跟學習迴路用同一個判讀
      const learnLib = require('../../../hooks/templates/learn-lib.js');
      const starred = (k) => { try { return learnLib.memoryStars(path.join(tdir, 'memory'), k.replace(/^memory:/, '')) >= 2; } catch { return true; } };   // 索引讀不到就不列，健檢其餘照做
      out.J.usage = {
        requests: usage.requests || 0, trialRequests: trial,
        top: items.sort((a, b) => (b.view + b.use) - (a.view + a.use)).slice(0, 10),
        retireCandidates: items.filter((x) => (x.kind === 'memory' || x.kind === 'skill') && x.view + x.use === 0 && (usage.requests || 0) - x.since >= trial && !(x.kind === 'memory' && starred(x.key))).map((x) => x.key),
        rulesNeverHit: Object.entries(usage.rules || {}).filter(([, v]) => !(v.hits > 0) && (usage.requests || 0) - (v.registeredAtRequest || 0) >= trial).map(([k]) => k),
        ruleHits: Object.entries(usage.rules || {}).filter(([, v]) => v.hits > 0).map(([k, v]) => ({ rule: k, hits: v.hits })),
      };
    }
  }
}

// ── 摘要（給人看；細節在 JSON）──
out.summary = {
  sessions: agg.sessions, userTurns: agg.userTurns,
  dispatch: `${sent.length} 次（專案 agent ${managedDispatch.length}；另有 ${out.C.dispatchBlockedAttempts.length} 次被擋下沒派出去）；沒帶 model ${out.C.withoutModel.length}；專案 agent 沒附【開工前必讀】 ${out.C.managedWithoutMustRead.length}`,
  denials: out.C.denialsByTag,
  mustRead: `${allSubs.length} 個 subagent，少讀必讀檔的 ${out.D.missingReads.length} 個，回報沒有已讀清單的 ${out.D.reportsWithoutReadList.length} 個（對照：${out.D.mustReadSource}）`,
  sediment: `有改檔的回合 ${agg.editTurns.length} 個；Stop 沉澱提醒 ${agg.stopFeedback.length} 次；回答 ${agg.sediment.length} 次`,
  knowledge: out.E.knowledge.map((k) => `${k.file}：${k.exists ? `安裝後異動 ${k.changelogSince.length} 筆、剩示範條目 ${k.demoEntriesLeft}` : '不存在'}`),
  lastHealthCheck: out.E.lastHealthCheck ? `${out.E.lastHealthCheck.date}（${out.E.lastHealthCheck.at}）` : '找不到帶【健檢執行】標記的紀錄',
  risky: `看起來有風險的指令 ${agg.riskyCmds.length} 條（其中連到專案文件沒寫過的主機 ${agg.riskyCmds.filter((x) => x.unknownHosts).length} 條）；危險指令檢查擋下 ${out.F.guardDenials.length} 次`,
  secrets: `指令裡直接寫了金鑰、密碼或權杖 ${agg.secretCmds.length} 處`,
  userSignals: `糾正 ${agg.corrections.length} 次、打斷 ${agg.interrupts} 次；跨 session 重複交代的片語候選 ${out.G.repeatedInstructions.length} 條（全部歷史；逐條回原文判）`,
  versionGap: Object.entries(out.I.features).filter(([, v]) => !v).map(([k]) => k),
  learning: out.J.note || `反思 ${out.J.runs.total} 次（叫模型 ${out.J.runs.calledModel}、子程序失敗 ${out.J.runs.childFailed}、解析失敗 ${out.J.runs.parseFailed}、花費 ${out.J.runs.costUsd} 美元）；寫入 ${out.J.runs.written} 筆、拒收 ${out.J.runs.rejected} 筆；黃區自動生效待複審 ${out.J.pendingReview.length} 筆、等使用者回答 ${out.J.pendingApproval.length} 筆、還沒篩 ${out.J.unscreened.length} 筆、篩掉 ${out.J.screenedOut.length} 筆`
    + (out.J.usage ? `；淘汰候選 ${out.J.usage.retireCandidates.length} 筆、從未觸發的規則 ${out.J.usage.rulesNeverHit.length} 條（request 數 ${out.J.usage.requests}，試用期 ${out.J.usage.trialRequests}）` : '；沒有用量紀錄'),
};

out.notes = [...new Set(out.notes)];   // 同一條提醒（例如壞掉的必讀規則）每個 subagent 都會觸發一次
const json = JSON.stringify(redactDeep(out), null, 2);
const dest = opt('--out');
if (dest) { try { fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true }); fs.writeFileSync(dest, json); } catch (e) { console.error('寫不進 --out 指定的檔：' + path.resolve(dest) + '（' + e.code + '）'); process.exit(2); } console.log(JSON.stringify(redactDeep(out.summary), null, 2)); console.log('完整結果：' + path.resolve(dest)); }
else console.log(json);
