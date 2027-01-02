#!/usr/bin/env node
// SessionStart：學習迴路的開場一行回報（含淘汰候選）；同時登記新條目、算淘汰候選、清理 90 天前的紀錄。
//
// 【範本】由 /harness:init 複製到目標專案 `.claude/hooks/`，之後歸該專案自治（可自改；plugin 更新不會自動同步）。
// 接線（目標專案 .claude/settings.json）：
//   "SessionStart": [{ "hooks": [{ "type": "command",
//     "command": "node \"<專案絕對路徑>/.claude/hooks/learn-session-report.js\"", "timeout": 15, "statusMessage": "學習迴路：整理上次反思的結果" }] }]
//
// 輸出（SessionStart 的純文字 stdout 會進 context）：有東西才印一行，例如
//   [learn] 上次反思（10/09 14:20）寫入 2 筆（db-login-lockout：連庫前先確認帳號；…）、篩掉 4 筆、有 3 個建議要問你、
//   被拒 1 筆（格式 1）、淘汰候選 2 筆——清單：node .claude/hooks/learn-pending.js list；核可或駁回直接講就好，Claude 會代登記（也可以輸入「核可 <編號>」「駁回 <編號>」）
// 有篩過、寫好全文的建議（learn-screen.js 判 ask）時，一次最多帶 ASK_MAX 筆，連同規則全文交給 Claude：先做使用者交代的事，
// 回覆最後用白話問，使用者回「要」或「不要」，由 Claude 附原話代登記。同一筆問過 ASK_AGAIN_DAYS 天內不再帶出來。
// 還沒篩的不列給使用者看；篩不出來（滿次數仍不合格）的只報筆數。黃區寫入直接生效，舊版留下的 pending 黃區在這裡一次轉掉。
// - 上次 run 失敗（子程序錯、解析失敗）也印；反思暫停中印一次「反思暫停到 <日期>」——反沉默。
// - 上次 run 與上次篩選的結果只印一次（印過就把 last-run.json／last-screen.json 的 reported 設 true）；淘汰候選只要不是 0 每次都印。
// - 全部為 0 且上次 run 已回報過 → 不印任何東西。
// 順手做（設計稿 2.7、5 節）：
// - 登記：memory 目錄、`.claude/skills/*/`、兩支規則引擎 RULES／CHECKS 陣列裡的規則 id，沒登記過的補登記（試用期從登記起算）。
// - 淘汰候選：request 數 - 登記時的 request 數 ≥ TRIAL_REQUESTS 且 view+use=0 的 memory 與專案 skill
//   （MEMORY.md 索引行標 ⭐⭐ 以上的不列）；規則 id 過了試用期且 hits=0 的列「候選降級」。只列不動，清單寫進 learning/candidates.json。
// - 清理 learning/ 底下 90 天前的 runs、backups、session 檔（pending 引用中的備份不刪）。
//
// 遞迴防護：HARNESS_LEARN_CHILD 或 COMPACT_HANDOFF_CHILD 存在時直接 exit 0，不印。
// fail-open：任何例外 exit 0，stdout 印一行 `[learn-session-report] ERROR: …`（純文字會進 context，讓人知道壞了）。
//
// 自行決定的細節：
// - 上次 run 成功但沒有任何提案時，印一次「上次反思（…）沒有新提案」（設計稿只規定「全部為 0 且已回報過」不印）。
// - 登記或淘汰計算取不到鎖時略過這一段，回報其餘部分。

'use strict';
const fs = require('fs');
const path = require('path');

// ── init 填空區 ──────────────────────────────────────────────────────────────
// 淘汰試用期：登記後經過幾個 request 仍零使用，才列為淘汰候選。
const TRIAL_REQUESTS = 200;
// 一行回報最多逐筆列幾筆綠區寫入（其餘寫「…等 N 筆」）。
const SHOW_WRITES = 3;
// 一次最多帶幾個建議去問使用者；問過幾天內不再問同一個。
const ASK_MAX = 3;
const ASK_AGAIN_DAYS = 3;
// ────────────────────────────────────────────────────────────────────────────

const REASON_TEXT = { format: '格式', secret: '帳密', injection: '注入', exfil: '外洩', evidence: '出處', clue: '線索', verbatim: '抄原文',
  conflict: '矛盾未調和', 'over-limit': '超量', target: '目標不合法', declined: '你不要過', io: '寫入失敗' };

try {
  if (process.env.HARNESS_LEARN_CHILD || process.env.COMPACT_HANDOFF_CHILD) process.exit(0);
  try { fs.readFileSync(0, 'utf8'); } catch {}
  const lib = require('./learn-lib.js');
  const root = lib.rootOf(__dirname);
  const P = lib.paths(root);

  try { lib.cleanup(root); } catch {}
  let cand = { items: [], rules: [] };
  try {
    const usage = lib.registerAll(root);
    cand = lib.computeCandidates(root, usage, TRIAL_REQUESTS);
    lib.writeJson(P.candidates, Object.assign({ at: lib.nowIso(), trialRequests: TRIAL_REQUESTS, requests: usage.requests || 0 }, cand));
  } catch (e) { if (!(e && e.code === 'ELOCKED')) throw e; }

  const parts = [];
  const last = lib.readJson(P.lastRun, null);
  const runRef = (r) => 'learning/runs/' + r.run + '.json';
  if (last && last.run && !last.reported) {
    const d = new Date(last.endedAt || last.startedAt || Date.now());
    const when = lib.pad(d.getMonth() + 1) + '/' + lib.pad(d.getDate()) + ' ' + lib.pad(d.getHours()) + ':' + lib.pad(d.getMinutes());
    if (last.child && last.child.ok === false) {
      parts.push('上次反思失敗：子程序失敗（' + String(last.child.error || '').slice(0, 80) + '；詳見 ' + runRef(last) + '）');
    } else if (last.parse && last.parse.ok === false) {
      parts.push('上次反思失敗：解析失敗（詳見 ' + runRef(last) + '）');
    } else if (last.landing && last.landing.ok === false) {
      parts.push('上次反思失敗：落地失敗，已回復寫入前狀態（' + String(last.landing.error || '').slice(0, 80) + '；詳見 ' + runRef(last) + '）');
    } else {
      const res = last.results || {};
      const gw = Array.isArray(last.greenWrites) ? last.greenWrites : [];
      if (res.written) {
        const shown = gw.slice(0, SHOW_WRITES).map((g) => (g.topic ? g.topic + '：' : '') + g.summary);
        parts.push('上次反思（' + when + '）寫入 ' + res.written + ' 筆（' + shown.join('；') + (res.written > shown.length ? '；…等 ' + res.written + ' 筆' : '') + '）');
      } else if (!res.pendingReview && !res.pendingApproval && !res.rejected) {
        parts.push('上次反思（' + when + '）沒有新提案');
      } else parts.push('上次反思（' + when + '）');
      if (res.rejected) {
        const rr = Object.entries(last.rejectReasons || {}).filter(([, n]) => n > 0).map(([k, n]) => (REASON_TEXT[k] || k) + ' ' + n);
        parts.push('被拒 ' + res.rejected + ' 筆（' + rr.join('、') + '）');
      }
      for (const n of last.notes || []) parts.push(n);
    }
  }
  const ls = lib.readJson(P.lastScreen, null);
  if (ls && ls.reported === false) {
    if (ls.dropped) parts.push('篩掉 ' + ls.dropped + ' 筆不必問你的建議（清單：learn-pending.js list --screened）');
    if (ls.written) parts.push('補寫之前擱置的筆記 ' + ls.written + ' 筆');
    if (ls.note) parts.push(ls.note);
    if (ls.error) parts.push('上次篩選失敗：' + String(ls.error).slice(0, 80));
  }
  // 讀改寫在同一把鎖裡：挑這次要問的並記下 askedAt；取不到鎖就只讀不記（頂多下次再問一次）
  let ask = [], stuck = 0, waiting = 0;
  const pick = (pd) => {
    const items = pd.items || [];
    for (const x of items) if (x.type === 'write-review' && x.status === 'pending') { x.status = 'accepted'; x.decidedAt = lib.nowIso(); x.decisionNote = 'auto:黃區直接生效（開場轉換）'; }
    const ready = items.filter((x) => x.status === 'pending' && x.screen && x.screen.verdict === 'ask');
    const open = items.filter((x) => (x.status === 'unscreened' || x.status === 'pending') && !x.screen);
    waiting = open.filter(lib.needsScreen).length; stuck = open.length - waiting;
    const before = Date.now() - ASK_AGAIN_DAYS * 86400000;
    // 沒問過的先問，再來是最久以前問的：前幾個一直沒回答也不會擋住後面的
    ask = ready.filter((x) => !(Date.parse(x.askedAt) > before)).sort((a, b) => (Date.parse(a.askedAt) || 0) - (Date.parse(b.askedAt) || 0)).slice(0, ASK_MAX);
    for (const x of ask) x.askedAt = lib.nowIso();
  };
  if (lib.readText(P.pending) !== null) {
    try { lib.updateJson(P.learn, 'pending.json', lib.emptyPending(), pick); }
    catch (e) { if (!(e && e.code === 'ELOCKED')) throw e; pick(lib.readJson(P.pending, lib.emptyPending())); }
  }
  if (ask.length) parts.push('有 ' + ask.length + ' 個建議要問使用者');
  if (stuck) parts.push(stuck + ' 筆建議篩了幾次都篩不出結果，健檢時人工看（learn-pending.js list）');

  const pause = lib.readJson(P.pause, null);
  const pauseActive = pause && pause.until && pause.until > lib.today();
  if (pauseActive && !pause.reported) parts.push('反思暫停到 ' + pause.until + '：' + (pause.lastError || '連續失敗'));

  const nCand = cand.items.length + cand.rules.length;
  if (nCand) parts.push('淘汰候選 ' + nCand + ' 筆' + (cand.rules.length ? '（含規則候選降級 ' + cand.rules.length + ' 筆）' : ''));

  const tail = '——清單：node .claude/hooks/learn-pending.js list';
  if (parts.length) console.log('[learn] ' + parts.join('、') + tail);
  if (ask.length) {
    console.log('下面 ' + ask.length + ' 個建議已經篩過（不重複、現有規則沒管到）。先把使用者這次交代的事做完，在那則回覆的最後問他，不要打斷工作、不要用 AskUserQuestion。'
      + '每個建議用白話講發生過什麼、照貼規則全文、講加在哪個檔，編上 1、2、3，請他回「要」或「不要」；不必提編號 p-…，也不必請他去看板。'
      + '他回答之後由你登記：node .claude/hooks/learn-pending.js approve|reject <編號> … --quote \'<他的原話>\'，同意的接著照全文寫進那個檔。他沒回這件事就不要追問、也不要當成同意。');
    for (const x of ask) {
      console.log('◆ ' + x.id + '\n  發生過什麼：' + x.summary + '\n  為什麼要加：' + x.screen.reason + '\n  加在：' + x.target + '（' + x.screen.where + '）\n  規則全文：');
      for (const l of String(x.content).split('\n')) console.log('    ' + l);
    }
  }
  if (ls && ls.reported === false) { try { lib.updateJson(P.learn, 'last-screen.json', {}, (o) => { if (o.at === ls.at) o.reported = true; }); } catch {} }
  if (last && last.run && !last.reported) {
    try {
      lib.updateJson(P.learn, 'last-run.json', {}, (o) => { if (o.run === last.run) o.reported = true; });
      const rp = path.join(P.runs, last.run + '.json');
      const rr = lib.readJson(rp, null);
      if (rr) { rr.reported = true; lib.writeJson(rp, rr); }
    } catch {}
  }
  if (pauseActive && !pause.reported) {
    try { lib.updateJson(P.learn, 'pause.json', {}, (o) => { o.reported = true; }); } catch {}
  }
  process.exit(0);
} catch (e) {
  console.log('[learn-session-report] ERROR: 開場回報故障——' + ((e && e.message) || e) + '（學習迴路 hook 鏽蝕要修，勿靜默忽略）');
  process.exit(0);
}
