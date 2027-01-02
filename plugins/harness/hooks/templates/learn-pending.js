#!/usr/bin/env node
// harness-kind: cli（學習迴路的待處理清單工具，手動執行，不是 hook、不接線）
/**
 * 學習迴路清單的查看與處理：等使用者回答的建議（紅區，已篩過）、篩掉的、自動寫入的。
 *
 * 【範本】由 /harness:init 複製到目標專案 `.claude/hooks/`，之後歸該專案自治（可自改；plugin 更新不會自動同步）。
 * 用法：
 *   node .claude/hooks/learn-pending.js list            列 pending（紅區含建議內容與出處）＋淘汰候選
 *   node .claude/hooks/learn-pending.js list --all      連已處理與綠區寫入也列
 *   node .claude/hooks/learn-pending.js list --screened 列篩掉的與理由（覺得篩錯了可以 approve 翻案）
 *   node .claude/hooks/learn-pending.js list --auto     列黃區自動生效的寫入（健檢複審；不對的用 reject 還原）
 *   node .claude/hooks/learn-pending.js approve <id>    黃區：保留寫入；紅區：標 approved 並印給 Claude 的執行指示（不改任何規則檔）
 *   node .claude/hooks/learn-pending.js reject <id>     黃／綠區：目標檔 hash 與寫入後相同才還原備份（新建的刪掉）；紅區：標 rejected
 *   node .claude/hooks/learn-pending.js revert <id>     黃／綠區：同 reject 的還原
 *   node .claude/hooks/learn-pending.js <approve|reject|revert> <id> [<id> …] --quote '<使用者原話>'  Claude 代使用者登記（單引號：雙引號裡的 $ 會被 shell 展開）
 * 結束碼：0 成功；1 找不到 id／狀態不允許／hash 不符／取不到鎖／在 Claude 的工具裡沒附原話或原話對不上；2 用法錯。
 *
 * 核可只認使用者原話（設計稿 4.5、審查 R14）：偵測到 CLAUDECODE 環境變數（Claude Code 的工具執行的子程序會帶）時，
 * approve／reject／revert 要附 --quote '<使用者原話>'（2027-01-02 使用者裁定可以代登記）：到這個對話的紀錄檔核對那句話
 * 真的是使用者本人說的、而且說在該筆提出之後，才執行；ledger 記「claude-proxy」與原話、出處。沒附或對不上就拒絕。
 * 這是防手滑、不是沙箱：核對得了「使用者說過這句話」，核對不了「這句話是不是在同意這幾筆」——後者由 Claude 負責，
 * 使用者沒有明講同意哪些項目時要先問。使用者自己在提示列輸入「核可 <id>」仍可用（learn-approve.js）。list 不受限。
 *
 * 自行決定的細節：
 * - 「淘汰候選」從 learning/candidates.json 讀（由開場回報 hook 算好寫入；這支不重算，免得兩處試用期設定漂移）。
 * - list 的建議內容每行縮排印出，超過 LIST_CONTENT_MAX 字截斷（完整內容在 pending.json）。
 */
'use strict';
const lib = require('./learn-lib.js');

// ── init 填空區 ──────────────────────────────────────────────────────────────
// list 時每筆建議內容最多印幾個字。
const LIST_CONTENT_MAX = 1200;
// ────────────────────────────────────────────────────────────────────────────

const TYPE_TEXT = { write: '已寫入', 'write-review': '自動生效（黃區）', proposal: '建議', promotion: '升格提案' };

const STATUS_TEXT = { unscreened: '還沒篩', pending: '等使用者回答', 'screened-out': '篩掉了' };
function list(all, only) {
  const P = lib.paths(lib.rootOf(__dirname));
  const pd = lib.readJson(P.pending, lib.emptyPending());
  const items = (pd.items || []).filter((x) => (only === 'screened' ? x.status === 'screened-out'
    : only === 'auto' ? x.type === 'write-review' && x.status === 'accepted' && /^auto:/.test(String(x.decisionNote || ''))
      : all || x.status === 'pending' || x.status === 'unscreened'));
  const out = [];
  if (!items.length) out.push(all || only ? '（沒有任何項目）' : '（沒有待處理項目；--all 看全部、--screened 看篩掉的、--auto 看黃區自動生效的）');
  for (const it of items) {
    out.push(it.id + ' | ' + (lib.LEVEL_TEXT[it.level] || it.level) + ' | ' + (TYPE_TEXT[it.type] || it.type) + ' | ' + (STATUS_TEXT[it.status] || it.status)
      + ' | ' + (it.topic || '-') + ' | ' + it.target);
    out.push('    摘要：' + it.summary);
    if (it.screen) out.push('    篩選：' + it.screen.reason + (it.screen.where ? '；加在：' + it.screen.where : '') + (it.screen.cite ? '；依據 ' + it.screen.cite.file + '：「' + it.screen.cite.quote + '」' : '') + (it.screen.declinedId ? '；之前駁回或還原的是 ' + it.screen.declinedId : ''));
    else if (it.screenError) out.push('    篩選：' + it.screenTries + ' 次沒有合格的判定（' + it.screenError + '）');
    if (it.evidence && it.evidence.length) out.push('    出處：' + it.evidence.join('、'));
    if (it.flags && it.flags.length) out.push('    標記：' + it.flags.join('、') + (it.flags.includes('destructive') ? '（內容含破壞性指令樣式）' : '')
      + (it.flags.includes('index-full') ? '（舊版因 MEMORY.md 放滿而沒寫；篩選時不重複就會補寫）' : ''));
    if (it.checks && it.checks.length) out.push('    格式檢查：' + it.checks.join('；'));
    if (it.content && (it.type === 'proposal' || it.type === 'promotion')) {
      const c = [...it.content].length > LIST_CONTENT_MAX ? [...it.content].slice(0, LIST_CONTENT_MAX).join('') + '…（完整內容見 pending.json）' : it.content;
      out.push('    建議內容：');
      for (const l of c.split('\n')) out.push('      ' + l);
    }
    if (it.backup) out.push('    備份：learning/' + it.backup);
  }
  const cand = lib.readJson(P.candidates, null);
  if (cand && ((cand.items || []).length || (cand.rules || []).length)) {
    out.push('', '淘汰候選（' + cand.at + ' 算的；試用期 ' + cand.trialRequests + ' 個 request，只列不動）：');
    for (const k of cand.items || []) out.push('  - ' + k + '（零使用）');
    for (const k of cand.rules || []) out.push('  - ' + k + '（候選降級：試用期內一次都沒擋過）');
  }
  out.push('', '核可或駁回：使用者用一般的話同意即可，Claude 附原話代登記（approve|reject <id> … --quote \'<原話>\'）；使用者也可以直接在提示列輸入「核可 <編號>」「駁回 <編號>」「還原 <編號>」。');
  console.log(out.join('\n'));
  return 0;
}

function main(argv) {
  const [cmd] = argv;
  const qi = argv.indexOf('--quote');
  const quote = qi >= 0 ? argv.slice(qi + 1).join(' ').trim() : '';
  const ids = argv.slice(1, qi >= 0 ? qi : undefined);
  if (cmd === 'list') return list(argv.includes('--all'), argv.includes('--screened') ? 'screened' : (argv.includes('--auto') ? 'auto' : null));
  if (!['approve', 'reject', 'revert'].includes(cmd) || !ids.length || !ids.every((x) => /^p-[\w-]+$/.test(x))) {
    console.error('用法：node learn-pending.js list [--all|--screened|--auto] ｜ approve|reject|revert <id> [<id> …] [--quote \'<使用者原話>\']（id 形如 p-20261009-01）');
    return 2;
  }
  let by = 'cli', proof = null;
  if (process.env.HARNESS_LEARN_CHILD) { console.error('[learn-pending] 拒絕：背景反思不能核可、駁回或還原。'); return 1; }
  if (process.env.CLAUDECODE || qi >= 0) {
    const word = cmd === 'approve' ? '核可' : (cmd === 'reject' ? '駁回' : '還原');
    if (!quote) {
      console.error('[learn-pending] 拒絕：' + cmd + ' 要由使用者本人決定。使用者在這個對話同意過，就附上他的原話代登記：--quote \'<原話>\'；還沒同意就先問，或請使用者在提示列輸入「' + word + ' ' + ids.join(' ') + '」。');
      return 1;
    }
    proof = lib.findUserQuote(process.env.CLAUDE_CODE_SESSION_ID, quote);
    if (proof.error) { console.error('[learn-pending] 拒絕：' + proof.error + '。'); return 1; }
    by = 'claude-proxy「' + quote + '」' + (proof.part ? '（節錄）' : '') + '@' + proof.sid + '.jsonl:' + proof.line;
  }
  let code = 0;
  for (const id of ids) {
    const r = lib.pendingAction(lib.rootOf(__dirname), cmd, id, by, proof);
    (r.code === 0 ? console.log : console.error)(r.text);
    if (r.code) code = r.code;
  }
  return code;
}

try { process.exit(main(process.argv.slice(2))); } catch (e) {
  console.error('[learn-pending] ERROR: ' + ((e && e.message) || e) + (e && e.code === 'ELOCKED' ? '（請重跑）' : ''));
  process.exit(1);
}
