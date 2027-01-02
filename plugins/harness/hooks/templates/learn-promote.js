#!/usr/bin/env node
// harness-kind: cli（學習迴路的確定性落地；learn-reflect.js 以 require 呼叫，也能單獨當 CLI 跑，不是 hook、不接線）
/**
 * 確定性落地（無 LLM）：反思子程序回的提案陣列 → 驗證 → 分級 → 寫入／待看／待核 → ledger、pending、升格計數。
 *
 * 【範本】由 /harness:init 複製到目標專案 `.claude/hooks/`，之後歸該專案自治（可自改；plugin 更新不會自動同步）。
 * 不必接線：learn-reflect.js 以 require('./learn-promote.js').promote(...) 呼叫。
 * CLI（測試與人工重放用）：
 *   node learn-promote.js --proposals <提案 JSON 檔> --transcript <transcript 路徑> --range <起行>-<迄行> [--run <run id>]
 *   印出落地結果 JSON；結束碼 0 成功、1 取不到鎖或寫入失敗（請重跑）、2 用法錯。
 *
 * 等級（不信模型，由 kind＋action＋目標實況判定；設計稿第 4 節）：
 *   綠＝memory 新檔（目標不存在、category 不是 correction）／知識筆記 append（單人模式）→ 驗證過就寫入
 *   黃＝memory correction、memory update 或目標已存在、知識筆記 update、團隊模式的知識筆記 append → 寫入（先備份）、直接生效，健檢時複審
 *   紅＝kind 是 rule／hook／agent／claude-md／settings、目標落在 CLAUDE.md／.claude/harness/0*.md／.claude/hooks/／
 *       .claude/agents/／.claude/settings*.json、或內容命中破壞性指令樣式 → 不寫入，保存 content 等篩選，篩過才問使用者
 *   拒收＝格式、帳密、注入、外洩、出處、線索、抄原文、矛盾未調和、超量、目標不合法、寫入失敗
 *
 * 自行決定的細節（設計稿沒寫到，選風險最小的做法）：
 * - 檢查順序：超量 → 欄位形狀 → 帳密 → 注入 → 外洩 → 出處 → 線索 → 抄原文 → 矛盾 → 紅區判定 → 目標 → 各類格式 → 寫入。
 *   帳密／注入／外洩／出處／線索／抄原文／矛盾對紅區一樣拒收（這幾項關乎安全與隱私，不能進 pending.json 存著）；
 *   紅區的「各類格式」不拒收，結果附在待核項目的 checks 欄。
 * - 知識筆記 action=create 當成 append（條目只會附加；學習迴路不建知識筆記檔本身）；memory 的 append 拒收 format。
 * - 知識筆記 update 不跑條目格式檢查（content 是替換片段，不一定是完整條目）；memory update 對替換後的整份檔跑格式檢查。
 * - memory 新建（綠或黃）都在 MEMORY.md 補索引行（只補綠區的話，黃區新檔不會被自動載入，等於沒寫）。
 *   補之前先量（lib.indexUsage）：MEMORY.md 加本筆索引行後位元組 > lib.MEMORY_INDEX_BYTES 或行數 > lib.MEMORY_INDEX_LINES
 *   任一成立就把索引行改寫到第二層 MEMORY-tier2.md（不自動載入、要用時 Grep），MEMORY.md 只留一行指過去；memory 檔照寫。
 *   舊做法是整筆不寫、留待核等使用者整併，實際上沒有人整併（一個專案積了 50 筆）。量的是位元組與行（官方載入上限的單位），不是字元。
 * - 黃區寫入直接生效（status accepted、decisionNote 以 auto: 開頭），不逐筆問使用者；健檢時用 learn-pending.js list --auto 複審，
 *   駁回照樣還原。要問使用者的只有紅區，而且先記成 unscreened，由 learn-screen.js 篩過、寫出規則全文才變成 pending。
 * - 使用者不要過的不再提：紅區（規則提案、升格、含破壞性指令的筆記）駁回過，就不再收同主題或同一份筆記的紅區提案與升格；同主題或同檔的寫入被還原過（或擱置時就駁回），就不再寫。
 * - 知識筆記的變更紀錄檔不存在就不補（不建檔），在 run 帳本 notes 記一句。
 * - 「第 2 次」計數：以「主題相同或目標 memory 檔相同」為同一件事；每筆 ledger 紀錄的出處集合跟先前已計的
 *   紀錄有任何重疊就不算新的一次（同一段被重讀、或一筆提案同時引兩行，都只算一次）。設計稿寫「不同出處數」，
 *   照字面會讓一筆引兩行的提案自己就升格，這裡取較保守的算法。
 * - 同一個 run 寫同一檔兩次時，備份檔名加 `~<序號>`，不互相覆蓋。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./learn-lib.js');

// ── init 填空區 ──────────────────────────────────────────────────────────────
// 一批最多收幾筆提案（第 MAX_PROPOSALS+1 筆起拒收 over-limit）。
const MAX_PROPOSALS = 5;
// 「不抄原文」門檻：去掉反引號片段後，連續幾個字與 transcript 片段相同就拒收。
const VERBATIM_MIN = 24;
// 每筆出處線索（clue）的字數上限。
const CLUE_MAX = 160;
// ────────────────────────────────────────────────────────────────────────────

const KINDS = ['memory', 'glossary', 'flows', 'qa-knowledge', 'rule', 'hook', 'agent', 'claude-md', 'settings'];
const ACTIONS = ['create', 'append', 'update'];
const CATEGORIES = ['correction', 'workaround', 'tool-pitfall', 'fact'];
const RED_KINDS = new Set(['rule', 'hook', 'agent', 'claude-md', 'settings']);
const KNOWLEDGE = new Set(['glossary', 'flows', 'qa-knowledge']);
const QA_SECTIONS = ['操作規則', '測試坑', '設計知識'];
// correction 只給 ⭐⭐：星等判準把 ⭐⭐⭐ 留給使用者明文裁定的鐵則，黃區寫入還沒經人審，不能自評為鐵則
// （⭐⭐ 以上又不進淘汰候選，自給 ⭐⭐⭐ 等於自發免死金牌）。使用者核可那一刻由 learn-lib.pendingAction 升為 ⭐⭐⭐。
const STARS = { correction: '⭐⭐', 'tool-pitfall': '⭐⭐', workaround: '⭐⭐', fact: '⭐' };
const REASONS = ['format', 'secret', 'injection', 'exfil', 'evidence', 'clue', 'verbatim', 'conflict', 'over-limit', 'target', 'declined', 'io'];
// 篩選淘汰過的升格，要再多出現幾次才重新提一次（使用者駁回過的永遠不再提）。
const RESURFACE_AFTER = 2;

function redPath(t) {
  const s = String(t || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return /(^|\/)CLAUDE\.md$/i.test(s) || /(^|\/)\.claude\/harness\/0[^/]*\.md$/i.test(s)
    || /(^|\/)\.claude\/(hooks|agents)\//i.test(s) || /(^|\/)\.claude\/settings[^/]*\.json$/i.test(s);
}
function eolOf(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }

// 在 heading 那一節的最後一行內容之後插入 block；heading 為 null 時插在檔尾（檔尾若是「變更紀錄見…」行就插在它前面）
function insertBlock(text, heading, block, blankBefore) {
  const eol = eolOf(text);
  const lines = text.split(/\r?\n/);
  let start = -1, end = lines.length;
  if (heading) {
    start = lines.findIndex((l) => heading.test(l));
    if (start < 0) return null;
    for (let j = start + 1; j < lines.length; j++) if (/^## /.test(lines[j]) || /^變更紀錄見/.test(lines[j])) { end = j; break; }
  } else {
    let last = lines.length - 1;
    while (last >= 0 && !lines[last].trim()) last--;
    if (last >= 0 && /^變更紀錄見/.test(lines[last])) end = last;
  }
  let k = end;
  while (k - 1 > start && !lines[k - 1].trim()) k--;
  const ins = (blankBefore ? [''] : []).concat(block.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n'));
  const after = lines.slice(k);
  if (after.length && after[0].trim()) ins.push('');
  return lines.slice(0, k).concat(ins, after).join(eol);
}

// ── 索引行要寫到哪（MEMORY.md 放不下就寫第二層）──
// 回傳要寫的檔 [{ path, next, line }]；line＝還原時要拿掉的那一行（MEMORY.md 裡指向第二層的那一行不隨個別筆記還原，line 為 null）。
const TIER2 = lib.MEMORY_TIER2;
const TIER2_POINTER = '- 放不進這份的筆記列在 [' + TIER2 + '](' + TIER2 + ')（不會自動載入；查坑、做沒做過的流程前先 Grep 它）';
const TIER2_HEAD = '# Memory Index 第二層（不自動載入，要用時 Grep）\n';
const TIER2_SECTION = '## 學習迴路自動加入';
const NO_POINTER = 'MEMORY.md 放滿了，而且沒有條目可以移走，新筆記只列在 ' + TIER2 + '、MEMORY.md 沒有指過去；請整理 MEMORY.md，留一行連到 ' + TIER2;
function planIndex(realDir, line) {
  const main = path.join(realDir, 'MEMORY.md'), second = path.join(realDir, TIER2);
  if (lib.indexFiles(main).length < 2) throw new Error('MEMORY.md 或 ' + TIER2 + ' 是捷徑，不寫（寫入會把捷徑換成一般檔）');
  const cur = lib.readText(main);
  const next = (cur === null ? '' : cur.replace(/\n*$/, cur.trim() ? '\n' : '')) + line + '\n';
  // 要有連到第二層的連結才算已經指過去；只是提到檔名、或那一行帶註解（載入時看不到註解）不算。認錯成沒有只是多一行，沒關係
  const pointed = cur !== null && lib.mentionLines(cur, TIER2).some((k) => !cur.split('\n')[k].includes('<!--'));
  const use = lib.indexUsage(next);
  if (use.bytes <= lib.MEMORY_INDEX_BYTES && use.lines <= lib.MEMORY_INDEX_LINES) return [{ path: main, next, line }];
  let t = lib.readText(second);
  if (t === null) t = TIER2_HEAD;
  if (!t.split(/\r?\n/).includes(TIER2_SECTION)) t = t.replace(/\s*$/, '\n\n') + TIER2_SECTION + '\n';
  const put = (l) => { t = insertBlock(t, new RegExp('^' + TIER2_SECTION + '\\s*$'), l, false); };
  put(line);
  const out = [{ path: second, next: null, line }];
  const t0 = t;
  if (!pointed) {
    // 插在第一個標題後面：一定落在會載入的範圍內
    const arr = (cur === null ? '' : cur).split('\n');
    const inert0 = lib.inertLines(arr), h = arr.findIndex((l, i) => !inert0[i] && /^# /.test(l));
    arr.splice(h + 1, 0, TIER2_POINTER);
    while (arr.length && !arr[arr.length - 1].trim()) arr.pop();
    const full = () => { const u = lib.indexUsage(arr.join('\n') + '\n'); return u.bytes > lib.MEMORY_INDEX_BYTES || u.lines > lib.MEMORY_INDEX_LINES; };
    // 補這一行反而超過上限時，把最後面的條目移到第二層：超過的部分本來就不會被載入
    while (full()) {
      // 有連到筆記的清單行，底下縮排的補充內容跟著一起搬；補充裡有程式碼區塊或註解的不搬，免得切成兩半
      const inert = lib.inertLines(arr);
      const size = (i) => { let n = 1; for (let j = i + 1; j < arr.length && (!arr[j].trim() || /^\s/.test(arr[j])); j++) if (arr[j].trim()) n = j - i + 1; return n; };
      const k = arr.findLastIndex((l, i) => l !== TIER2_POINTER && /^- .*\]\([^)]+\.md[^)]*\)/.test(l) && !inert.slice(i, i + size(i)).includes(true));
      if (k < 0) break;
      const n = size(k);
      put(arr.splice(k, n).map((l) => l.replace(/\r$/, '')).join('\n'));
    }
    // 全搬光還是放不下（都是一般文字）：主索引不動，免得把原本載得到的內容擠到上限外；由呼叫端請人整理
    if (full()) { t = t0; out[0].noPointer = true; } else out.push({ path: main, next: arr.join('\n') + '\n', line: null });
  }
  out[0].next = t;
  return out;
}
function indexLineOf(name, text, category, summary) {
  const desc = (text.match(/^description:[ \t]*(.*?)\s*$/m) || [])[1] || name;
  // 自己寫的索引行只會有一個連結：標題與摘要裡的連結、註解寫法拆開，截短剩一個的反引號拿掉
  const plain = (s) => s.replace(/\]\(/g, '] (').replace(/<!--/g, '<! --');
  let title = plain([...desc].slice(0, 40).join(''));
  if ((title.match(/`/g) || []).length % 2) title = title.replace(/`(?=[^`]*$)/, '');
  return '- ' + STARS[category] + ' [' + title + '](' + name + ') — ' + plain(summary);
}

// ── 各類格式（回傳錯誤說明陣列；空陣列＝通過）──
function checkMemory(text, name) {
  const t = String(text).replace(/\r\n/g, '\n');
  const m = t.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return ['沒有 frontmatter（--- 開頭與結尾）'];
  const fm = m[1], body = m[2], errs = [];
  const nm = fm.match(/^name:\s*(.+?)\s*$/m);
  if (!nm || !/^[a-z0-9][a-z0-9-]*$/.test(nm[1]) || nm[1] !== name) errs.push('name 要是 kebab-case 且等於檔名去 .md');
  const ds = fm.match(/^description:[ \t]*(.*?)\s*$/m);
  if (!ds || !ds[1] || /^[>|]/.test(ds[1])) errs.push('description 要是非空的單行');
  const ty = fm.match(/^metadata:[ \t]*\n[ \t]+type:[ \t]*(\S+)[ \t]*$/m);
  if (!ty || !['feedback', 'project', 'reference'].includes(ty[1])) errs.push('metadata.type 要是 feedback／project／reference');
  const bl = body.split('\n');
  const wi = bl.findIndex((l) => /^\*\*Why:\*\*/.test(l));
  if (bl.filter((l) => /^\*\*Why:\*\*/.test(l)).length !== 1 || bl.filter((l) => /^\*\*How to apply:\*\*/.test(l)).length !== 1) {
    errs.push('要有 **Why:** 與 **How to apply:** 各一行');
  }
  const facts = (wi < 0 ? bl : bl.slice(0, wi)).filter((l) => l.trim()).length;
  if (facts === 0) errs.push('本體是空的');
  if (facts > 10) errs.push('本體超過 10 行');
  return errs;
}
function checkEntry(kind, content, section) {
  const L = String(content).replace(/\r\n/g, '\n').trim().split('\n');
  if (kind === 'glossary') {
    const errs = [];
    if (!/^\*\*[^*\n]+\*\*\s*$/.test(L[0])) errs.push('第一行要是 **<詞>**');
    const ai = L.findIndex((l) => /^_避免_：/.test(l));
    if (ai < 0) errs.push('要有 _避免_： 行');
    const expl = L.slice(1, ai < 0 ? L.length : ai).join('').trim();
    if (!expl) errs.push('沒有說明');
    if ((expl.match(/[。！？!?]|\.(?=\s|$)/g) || []).length > 2) errs.push('說明超過 2 句');
    return errs;
  }
  if (kind === 'flows') {
    const errs = [];
    if (!/^## 鏈 /.test(L[0])) errs.push('要以「## 鏈 」開頭');
    if (!L.some((l) => /→|->/.test(l))) errs.push('要有箭頭流向行');
    if (!L.some((l) => /^\|\s*:?-{3,}/.test(l))) errs.push('要有層表');
    return errs;
  }
  if (kind === 'qa-knowledge') {
    const errs = [];
    if (L.length !== 1 || !/^- \*\*[^*]+\*\*/.test(L[0])) errs.push('要是一行、以「- **…**」開頭的列點');
    if (!QA_SECTIONS.includes(section)) errs.push('section 要是 ' + QA_SECTIONS.join('／') + ' 其一');
    return errs;
  }
  return [];
}

function promote(o) {
  // run id 會拼進備份路徑（backups/<run>/）：只收英數與連字號，免得 ../ 之類跳出 learning/
  if (typeof o.run !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(o.run)) throw new Error('run id 只能是英數與連字號（1～64 字）：' + JSON.stringify(o.run));
  const P = lib.paths(o.root);
  lib.ensureDir(P.learn);
  const run = o.run;
  const from = o.fromLine, to = o.toLine;
  // 片段裡實際抽出的紀錄行（使用者／助理文字、工具呼叫、工具錯誤）；出處必須指到其中一行。
  // 這只擋「指到空白行、meta 行、根本沒內容的行」的假出處；那一行是否真的支持提案內容無法機械判斷（不存原文），
  // 由開場回報列出每筆綠區寫入、learn-pending revert 可還原兜底。
  const entryLines = Array.isArray(o.entryLines) ? new Set(o.entryLines) : null;
  const res = { proposals: 0, written: 0, pendingReview: 0, pendingApproval: 0, rejected: 0, promotions: 0,
    rejectReasons: Object.fromEntries(REASONS.map((r) => [r, 0])), greenWrites: [], notes: [] };
  const list = Array.isArray(o.proposals) ? o.proposals : [];
  res.proposals = list.length;
  const set = lib.shingles(o.sourceText || '', VERBATIM_MIN);
  const team = lib.isTeam(P);
  let backupSeq = 0;
  const runRollbacks = [];   // 這次已寫入且登錄的每一筆：pending.json 最後寫不進去時整批回復

  // 出處存成 <檔名>:<行號>（去掉 L 前綴），升格計數比對出處重疊時同一行不會因寫法不同算兩次
  const sources = (p) => (p && Array.isArray(p.evidence) ? p.evidence.map((e) => e && e.source).filter((s) => typeof s === 'string').map((s) => s.replace(/(\.jsonl):L(\d+)$/, '$1:$2')) : []);
  const memName = (p) => String((p && p.target) || '');
  const display = (p) => {
    if (!p || typeof p !== 'object') return '';
    if (p.kind === 'memory') return 'memory/' + memName(p);
    if (KNOWLEDGE.has(p.kind)) return lib.knowledgeRel(P, p.kind);
    return String(p.target || '');
  };
  const topicOf = (p) => (p && typeof p.topic === 'string' && p.topic) || (p && p.kind === 'memory' ? memName(p).replace(/\.md$/, '') : null);
  const basenameOf = (p) => path.basename(display(p).replace(/\\/g, '/')).toLowerCase();

  lib.withLock(P.learn, 'pending.json', () => {
    const pd = lib.readJson(P.pending, lib.emptyPending());
    pd.items = pd.items || [];

    const reject = (p, cls, reason) => {
      res.rejected++; res.rejectReasons[cls] = (res.rejectReasons[cls] || 0) + 1;
      lib.appendLedger(P, { run, action: 'reject', target: display(p), level: null, result: 'ok', reason, reasonClass: cls,
        evidence: sources(p), topic: topicOf(p), item: null });
    };
    const backupName = (enc) => 'backups/' + run + '/' + enc + '~' + (++backupSeq);
    const backupOf = (abs, enc) => {
      if (!fs.existsSync(abs)) return null;
      const b = backupName(enc);
      lib.ensureDir(path.dirname(path.join(P.learn, b)));
      fs.copyFileSync(abs, path.join(P.learn, b));
      return b;
    };
    const encRel = (abs) => path.relative(P.root, abs).replace(/[\\/]/g, '__').replace(/^(\.\.__)+/, 'ext__');

    // 使用者駁回過同一件事的那一筆（同主題，或同一份 memory）。篩選改寫過的項目目標已經換成規則檔，比對要用原本的目標
    const origTarget = (it) => (it.original || it).target;
    const refusedRed = (topic, memT) => pd.items.find((it) => it.status === 'rejected' && lib.isRedItem(it)
      && ((topic && it.topic === topic) || (memT && origTarget(it) === memT)));

    const maybePromote = (p) => {
      const topic = topicOf(p);
      const memT = p.kind === 'memory' ? display(p) : null;
      const same = (r) => (topic && r.topic === topic) || (memT && r.target === memT);
      const all = lib.readLedger(P);
      // 回復紀錄以「run＋項目編號」對應：整批回復時 pending.json 沒存，同一天下一輪會重發同樣的編號
      const rolledBack = new Set(all.filter((r) => r.action === 'rollback' && r.item).map((r) => r.run + '|' + r.item));
      const recs = all.filter((r) => ['write', 'pending-review', 'pending-approval'].includes(r.action) && same(r) && !(r.item && rolledBack.has(r.run + '|' + r.item)));
      const seen = new Set(), occ = [];
      for (const r of recs) {
        const ev = Array.isArray(r.evidence) ? r.evidence : [];
        if (!ev.length) continue;
        const overlap = ev.some((s) => seen.has(s));
        ev.forEach((s) => seen.add(s));
        if (!overlap) occ.push(ev[0]);
      }
      if (occ.length < 2) return;
      if (refusedRed(topic, memT)) return;
      // 在排隊、核可過的不再提；篩選淘汰的，之後又多出現 RESURFACE_AFTER 次才重新提一次
      const prior = pd.items.filter((it) => it.type === 'promotion' && ((topic && it.topic === topic) || (memT && origTarget(it) === memT)));
      if (prior.some((it) => it.status !== 'screened-out' || occ.length < (it.occurrences || 2) + RESURFACE_AFTER)) return;
      const id = lib.nextPendingId(pd.items);
      const label = topic || memT;
      const item = { id, run, level: 'red', type: 'promotion', status: 'unscreened', target: memT || label, topic: topic || null, occurrences: occ.length,
        summary: '主題 ' + label + ' 已出現 ' + occ.length + ' 次，依 05 §6 提議升格為條款／機械閘',
        content: '最近一次的提案摘要：' + String(p.summary || ''), evidence: occ, backup: null, afterHash: null,
        createdAt: lib.nowIso(), decidedAt: null, decisionNote: null };
      pd.items.push(item);
      res.promotions++;
      lib.appendLedger(P, { run, action: 'promotion-proposal', target: item.target, level: 'red', result: 'ok', reason: item.summary,
        reasonClass: '-', evidence: item.evidence, topic: item.topic, item: id });
      runRollbacks.push({ id, target: item.target, rollback: () => '' });
    };

    try {
      list.forEach((p, idx) => {
        try {
          // 1. 超量
          if (idx >= MAX_PROPOSALS) return reject(p, 'over-limit', '一批最多 ' + MAX_PROPOSALS + ' 筆，第 ' + (idx + 1) + ' 筆起拒收');
          // 2. 欄位形狀
          if (!p || typeof p !== 'object' || Array.isArray(p)) return reject({}, 'format', '提案不是物件');
          if (!KINDS.includes(p.kind)) return reject(p, 'format', 'kind 不合法');
          if (!ACTIONS.includes(p.action)) return reject(p, 'format', 'action 不合法');
          if (typeof p.summary !== 'string' || !p.summary.trim() || p.summary.includes('\n')) return reject(p, 'format', 'summary 要是非空的一行');
          if (typeof p.content !== 'string' || !p.content.trim()) return reject(p, 'format', 'content 是空的');
          if (p.kind === 'memory' ? !CATEGORIES.includes(p.category) : (p.category !== undefined && p.category !== null && !CATEGORIES.includes(p.category))) {
            return reject(p, 'format', 'category 不合法');
          }
          if (p.topic !== undefined && p.topic !== null && !/^[a-z0-9][a-z0-9-]{0,80}$/.test(String(p.topic))) return reject(p, 'format', 'topic 要是 kebab-case');
          const ev = Array.isArray(p.evidence) ? p.evidence : [];
          const clues = ev.map((e) => (e && typeof e.clue === 'string' ? e.clue : ''));
          const scanText = [p.content, p.summary, p.replaces, p.target, p.section].filter((x) => typeof x === 'string').concat(clues).join('\n');
          // 3～5. 帳密、注入、外洩
          if (lib.scanSecrets(scanText).length) return reject(p, 'secret', '命中帳密樣式');
          if (lib.scanInjection(scanText)) return reject(p, 'injection', '命中指令注入樣式');
          if (lib.scanExfil(scanText)) return reject(p, 'exfil', '命中外洩樣式');
          // 6. 出處
          if (!ev.length) return reject(p, 'evidence', '沒有出處');
          for (const e of ev) {
            // 行號前可帶 L（輸入片段每筆前綴 L<行號>，模型常照抄）
            const m = e && typeof e.source === 'string' && e.source.match(/^(.+\.jsonl):L?(\d+)$/);
            if (!m || m[1] !== o.transcriptName) return reject(p, 'evidence', '出處要是 <本次 transcript 檔名>:<行號>');
            const ln = Number(m[2]);
            if (!(ln >= from && ln <= to)) return reject(p, 'evidence', '出處行號 ' + ln + ' 不在本次讀取範圍 ' + from + '-' + to);
            if (entryLines && !entryLines.has(ln)) return reject(p, 'evidence', '出處第 ' + ln + ' 行不是使用者／助理文字、工具呼叫或工具錯誤（沒有可引用的內容）');
            if (typeof e.clue !== 'string' || !e.clue.trim() || [...e.clue].length > CLUE_MAX) return reject(p, 'clue', 'clue 要是 1～' + CLUE_MAX + ' 字');
          }
          // 7. 抄原文
          for (const s of [p.content, p.summary].concat(clues)) {
            if (lib.hasVerbatim(s, set, VERBATIM_MIN)) return reject(p, 'verbatim', '與 transcript 片段有連續 ' + VERBATIM_MIN + ' 字以上相同');
          }
          // 8. 矛盾調和
          if (p.conflicts_with) {
            const fm = String(p.conflicts_with).match(/^(.+?\.(?:md|json|js))(?::|$)/i);
            const want = fm ? path.basename(fm[1].replace(/\\/g, '/')).toLowerCase() : null;
            const ok = want && list.some((q, j) => j !== idx && j < MAX_PROPOSALS && q && typeof q === 'object' && basenameOf(q) === want);
            if (!ok) return reject(p, 'conflict', '與 ' + p.conflicts_with + ' 矛盾，但同一批沒有改舊條款的提案');
          }
          // 9. 使用者不要過的不再提（見檔頭）；紅區看駁回、寫入看還原，兩者不互相影響
          const topic = topicOf(p);
          const memT = p.kind === 'memory' ? display(p) : null;
          const destructive = lib.scanDestructive(p.content + '\n' + p.summary);
          const targetRed = p.kind === 'memory' || RED_KINDS.has(p.kind) ? redPath(p.target) : false;
          const red = RED_KINDS.has(p.kind) || targetRed || destructive;
          const no = red ? refusedRed(topic, memT)
            : lib.refusedWrite(pd.items, topic, memT);
          if (no) return reject(p, 'declined', '使用者' + (no.status === 'rejected' ? '駁回' : '還原') + '過同一件事（' + no.id + '），不再提');
          // 10. 紅區
          if (red) {
            let checks = null;
            if (p.kind === 'memory') checks = checkMemory(p.content, memName(p).replace(/\.md$/, ''));
            else if (KNOWLEDGE.has(p.kind) && p.action !== 'update') checks = checkEntry(p.kind, p.content, p.section);
            const id = lib.nextPendingId(pd.items);
            pd.items.push({ id, run, level: 'red', type: 'proposal', status: 'unscreened', kind: p.kind, action: p.action,
              target: display(p), topic: topicOf(p), category: p.category || null, summary: p.summary, content: p.content,
              replaces: typeof p.replaces === 'string' ? p.replaces : null, section: p.section || null,
              evidence: sources(p), flags: destructive ? ['destructive'] : [], checks,
              backup: null, afterHash: null, createdAt: lib.nowIso(), decidedAt: null, decisionNote: null });
            res.pendingApproval++;
            lib.appendLedger(P, { run, action: 'pending-approval', target: display(p), level: 'red', result: 'ok',
              reason: destructive ? '內容含破壞性指令樣式，升紅區待核' : '紅區目標，只進待核', reasonClass: destructive ? 'destructive' : '-',
              evidence: sources(p), topic: topicOf(p), item: id });
            runRollbacks.push({ id, target: display(p), rollback: () => {} });
            maybePromote(p);
            return;
          }

          // 11. 目標與寫入
          let level, abs, newText, encName, addedLines = [], indexPlan = null, changelogInfo = null;
          if (p.kind === 'memory') {
            const name = memName(p);
            if (!/^[a-z0-9][a-z0-9-]{0,80}\.md$/.test(name) || ['memory.md', TIER2.toLowerCase()].includes(name.toLowerCase())) return reject(p, 'target', 'memory 檔名不合法');
            let realDir;
            try { realDir = fs.realpathSync(P.memoryDir); if (!fs.statSync(realDir).isDirectory()) throw new Error('not dir'); }
            catch { return reject(p, 'target', 'memory 目錄不存在'); }
            abs = path.join(realDir, name);
            const exists = fs.existsSync(abs);
            if (exists) {
              const rf = fs.realpathSync(abs);
              if (lib.normPath(path.dirname(rf)) !== lib.normPath(realDir) || !fs.statSync(rf).isFile()) return reject(p, 'target', 'memory 目標解析後不在 memory 目錄內');
            }
            if (p.action === 'append') return reject(p, 'format', 'memory 不支援 append（用 create 或 update）');
            if (p.action === 'update' && !exists) return reject(p, 'target', 'update 的 memory 檔不存在');
            const old = exists ? lib.readText(abs) : null;
            if (p.action === 'update' && typeof p.replaces === 'string' && p.replaces) {
              const parts = old.split(p.replaces);
              if (parts.length !== 2) return reject(p, 'target', 'replaces 在目標檔找不到或不唯一');
              newText = parts[0] + p.content + parts[1];
            } else newText = p.content.replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
            const errs = checkMemory(newText, name.replace(/\.md$/, ''));
            if (errs.length) return reject(p, 'format', 'memory 格式：' + errs.join('；'));
            level = (p.action === 'create' && !exists && p.category !== 'correction') ? 'green' : 'yellow';
            encName = 'memory__' + name;
            if (!exists) indexPlan = planIndex(realDir, indexLineOf(name, newText, p.category, p.summary));
          } else {
            const rel = lib.knowledgeRel(P, p.kind);
            abs = path.join(P.root, rel);
            if (!fs.existsSync(abs)) return reject(p, 'target', rel + ' 不存在（學習迴路不建知識筆記檔本身）');
            if (!lib.realInside(abs, [P.root]) || !fs.statSync(abs).isFile()) return reject(p, 'target', rel + ' 解析後不在專案內（symlink 指到外面），不寫');
            const old = lib.readText(abs);
            if (p.action === 'update') {
              if (typeof p.replaces !== 'string' || !p.replaces) return reject(p, 'target', 'update 要帶 replaces');
              const parts = old.split(p.replaces);
              if (parts.length !== 2) return reject(p, 'target', 'replaces 在目標檔找不到或不唯一');
              newText = parts[0] + p.content + parts[1];
              level = 'yellow';
            } else {
              const errs = checkEntry(p.kind, p.content, p.section);
              if (errs.length) return reject(p, 'format', p.kind + ' 條目格式：' + errs.join('；'));
              if (p.kind === 'glossary') newText = insertBlock(old, /^## 詞彙\s*$/, p.content.trim(), true) || insertBlock(old, null, p.content.trim(), true);
              else if (p.kind === 'flows') newText = insertBlock(old, null, p.content.trim(), true);
              else {
                const esc = p.section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                newText = insertBlock(old, new RegExp('^## ' + esc), p.content.trim(), false);
                if (newText === null) return reject(p, 'format', rel + ' 找不到「## ' + p.section + '」節');
              }
              level = team ? 'yellow' : 'green';
            }
            encName = encRel(abs);
            const cl = lib.changelogOf(P, p.kind);
            const clAbs = path.join(P.root, cl.rel);
            if (fs.existsSync(clAbs) && !lib.realInside(clAbs, [P.root])) res.notes.push(cl.rel + ' 解析後不在專案內（symlink 指到外面），變更紀錄沒補');
            else if (fs.existsSync(clAbs)) {
              changelogInfo = { path: clAbs, section: cl.section,
                line: '- ' + lib.today() + ' 學習迴路' + (p.action === 'update' ? '修改' : '新增') + '：' + p.summary
                  + '（起因：反思 run ' + run + '；' + (level === 'green' ? '綠區' : '黃區自主') + '）' };
            } else res.notes.push(cl.rel + ' 不存在，' + rel + ' 的變更紀錄沒補');
          }

          // 寫入（先備份）；任何一步失敗，已寫的檔全部回復到寫入前（新建的刪掉），不留半套
          let backup, afterHash;
          const written = [];
          const rollback = () => {
            const left = lib.restoreFiles(written);
            if (left) res.notes.push(left);
            return left;
          };
          // 先記下原內容再寫，寫到一半失敗也放得回去
          const keep = (f) => written.push({ path: f, old: fs.existsSync(f) ? fs.readFileSync(f) : null });
          try {
            backup = backupOf(abs, encName);
            keep(abs);
            lib.writeAtomic(abs, newText);
            afterHash = lib.sha1(newText);
            for (const x of indexPlan || []) {
              backupOf(x.path, 'memory__' + path.basename(x.path));
              keep(x.path);
              lib.writeAtomic(x.path, x.next);
              if (x.line) addedLines.push({ path: x.path, line: x.line });
            }
            if (indexPlan && indexPlan[0].noPointer) res.notes.push(NO_POINTER);
            else if (indexPlan && indexPlan.length > 1) res.notes.push('MEMORY.md 放滿了，之後的新筆記改列在 ' + TIER2 + '（MEMORY.md 有一行指過去），不必處理');
            else if (indexPlan && path.basename(indexPlan[0].path) === 'MEMORY.md') {
              const use = lib.indexUsage(indexPlan[0].next);
              if (use.pctBytes >= 80 || use.pctLines >= 80) res.notes.push('MEMORY.md 已到上限的 ' + Math.max(use.pctBytes, use.pctLines) + '%（'
                + use.bytes + '/' + lib.MEMORY_INDEX_BYTES + ' 位元組、' + use.lines + '/' + lib.MEMORY_INDEX_LINES + ' 行）');
            }
            if (changelogInfo) {
              const cur = lib.readText(changelogInfo.path);
              backupOf(changelogInfo.path, encRel(changelogInfo.path));
              keep(changelogInfo.path);
              let next = changelogInfo.section
                ? insertBlock(cur, new RegExp('^## ' + changelogInfo.section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'), changelogInfo.line, false)
                : null;
              if (next === null) next = cur.replace(/\n*$/, '\n') + (changelogInfo.section ? '\n## ' + changelogInfo.section + '\n' : '') + changelogInfo.line + '\n';
              lib.writeAtomic(changelogInfo.path, next);
              addedLines.push({ path: changelogInfo.path, line: changelogInfo.line });
            }
          } catch (e) {
            return reject(p, 'io', '寫入失敗（' + (rollback() || '已回復寫入前狀態') + '）：' + e.message);
          }
          const id = lib.nextPendingId(pd.items);
          try {
            lib.appendLedger(P, { run, action: level === 'green' ? 'write' : 'pending-review', target: display(p), level, result: 'ok',
              reason: level === 'green' ? '綠區寫入' : '黃區寫入，直接生效（健檢複審）', reasonClass: '-', evidence: sources(p), topic: topicOf(p), item: id });
          } catch (e) {
            rollback();   // 沒有紀錄的寫入不留
            throw e;
          }
          pd.items.push({ id, run, level, type: level === 'green' ? 'write' : 'write-review', status: 'accepted',
            kind: p.kind, action: p.action, target: display(p), targetPath: abs, topic: topicOf(p), category: p.category || null,
            summary: p.summary, evidence: sources(p), backup, afterHash, addedLines,
            createdAt: lib.nowIso(), decidedAt: level === 'green' ? null : lib.nowIso(), decisionNote: level === 'green' ? null : 'auto:黃區直接生效' });
          runRollbacks.push({ id, target: display(p), rollback });
          if (level === 'green') { res.written++; res.greenWrites.push({ topic: topicOf(p), summary: p.summary }); }
          else res.pendingReview++;
          maybePromote(p);
        } catch (e) {
          if (e && e.code === 'ELOCKED') throw e;
          reject(p, 'io', '處理失敗：' + (e && e.message));
        }
      });
      lib.writeJson(P.pending, pd);
    } catch (e) {
      // 中途丟出例外（取不到鎖、ledger 或待處理清單寫不進去）：這次寫入的檔都無從還原或核可，整批回復到寫入前，ledger 補記（盡力）
      for (const w of runRollbacks.reverse()) {
        const left = w.rollback();
        try { lib.appendLedger(P, { run, action: 'rollback', target: w.target, level: null, result: left ? 'failed' : 'ok', reason: '落地中途失敗，' + (left || '已回復寫入前狀態') + '：' + (e && e.message), reasonClass: 'io', evidence: [], topic: null, item: w.id }); } catch {}
      }
      throw e;
    }
  });
  return res;
}

// 把以前因 MEMORY.md 滿了而沒寫的 memory 提案（flags 帶 index-full）補寫；呼叫端已持有 pending.json 的鎖、負責存回 it。
// 回傳 { ok, text, undo }；寫到一半失敗會回復，undo 給呼叫端在清單存不進去時用（放掉鎖之前叫，全部放回回傳 ''）。同名筆記已經存在、或使用者還原、駁回過同一件事就不寫。
// o.items＝整份清單（查還原與駁回）；o.dry＝只檢查不寫，給一個 Set 記這次試跑已經排定要寫的檔名。
function landMemory(P, it, run, o) {
  const name = path.basename(String(it.target || ''));
  if (it.kind !== 'memory' || !/^[a-z0-9][a-z0-9-]{0,80}\.md$/.test(name) || ['memory.md', TIER2.toLowerCase()].includes(name)) return { ok: false, text: 'memory 檔名不合法' };
  let realDir;
  try { realDir = fs.realpathSync(P.memoryDir); } catch { return { ok: false, text: 'memory 目錄不存在' }; }
  const abs = path.join(realDir, name);
  const dry = o && o.dry;
  if (fs.existsSync(abs) || (dry && dry.has(name))) return { ok: false, exists: true, text: '同名筆記已經存在' };
  const no = lib.refusedWrite(o && o.items, it.topic, it.target, it.id);
  if (no) return { ok: false, refused: no.id, text: '使用者' + (no.status === 'rejected' ? '駁回' : '還原') + '過同一件事（' + no.id + '）' };
  const text = String(it.content || '').replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
  const errs = checkMemory(text, name.replace(/\.md$/, ''));
  if (errs.length) return { ok: false, text: 'memory 格式：' + errs.join('；') };
  if (dry) dry.add(name);
  if (dry) return { ok: true, text: '會寫入 ' + it.target };
  const undo = [];
  const rollback = () => lib.restoreFiles(undo);
  const addedLines = [];
  let note = '';
  try {
    const plan = planIndex(realDir, indexLineOf(name, text, STARS[it.category] ? it.category : 'fact', it.summary));
    if (plan[0].noPointer) note = NO_POINTER;
    undo.push({ path: abs, old: null });
    lib.writeAtomic(abs, text);
    for (const x of plan) { undo.push({ path: x.path, old: lib.readText(x.path) }); lib.writeAtomic(x.path, x.next); if (x.line) addedLines.push({ path: x.path, line: x.line }); }
    lib.appendLedger(P, { run, action: 'land', target: it.target, level: it.level, result: 'ok', reason: '補寫之前因索引放滿而擱置的筆記', reasonClass: '-',
      evidence: it.evidence || [], topic: it.topic, item: it.id });
  } catch (e) {
    return { ok: false, text: '寫入失敗（' + (rollback() || '已回復') + '）：' + e.message };
  }
  Object.assign(it, { type: it.level === 'yellow' ? 'write-review' : 'write', status: 'accepted', targetPath: abs, backup: null, afterHash: lib.sha1(text), addedLines,
    decidedAt: lib.nowIso(), decisionNote: it.level === 'yellow' ? 'auto:黃區直接生效' : null });
  return { ok: true, text: '已寫入 ' + it.target, note, undo: rollback };
}

module.exports = { promote, landMemory, planIndex, checkMemory, checkEntry, insertBlock, redPath, MAX_PROPOSALS, VERBATIM_MIN };

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const pf = get('--proposals'), tp = get('--transcript'), rg = get('--range');
  const m = rg && rg.match(/^(\d+)-(\d+)$/);
  if (!pf || !tp || !m) {
    console.error('用法：node learn-promote.js --proposals <提案 JSON 檔> --transcript <transcript 路徑> --range <起行>-<迄行> [--run <run id>]');
    process.exit(2);
  }
  try {
    const from = Number(m[1]), to = Number(m[2]);
    const proposals = JSON.parse(fs.readFileSync(pf, 'utf8'));
    // 只留 from..to 行；分塊讀，不把整份 transcript 讀成一個字串
    const lines = [];
    let no = 0;
    lib.readLineBatches(tp, (batch) => { for (const l of batch) { no++; if (no >= from && no <= to) lines.push(l); } });
    const entries = lib.extractEntries(lines, from);
    const out = promote({ root: lib.rootOf(__dirname), run: get('--run') || lib.newRunId(), transcriptName: path.basename(tp),
      fromLine: from, toLine: to, proposals, sourceText: entries.map((e) => e.text).join('\n'), entryLines: entries.map((e) => e.line) });
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    process.exit(0);
  } catch (e) {
    console.error('[learn-promote] ERROR: ' + (e && e.message) + (e && e.code === 'ELOCKED' ? '（請重跑）' : ''));
    process.exit(1);
  }
}
