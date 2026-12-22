#!/usr/bin/env node
// delaylocal 主工具（goal2 plugin 的 delaylocal skill）：算帳號額度重置時間（cc-statusline >= 1.9.0 查到的；沒有 5 小時視窗改等 7 天，見 ../../lib/quota.js），組裝排程用的 final prompt。
// /goal 第一行組裝與 cron 轉換抽在 plugin 根層 ../../lib/（goal-head.js、cron-time.js），與 goal skill 共用。
//
// 用法：
//   echo "<使用者要排的 prompt 原文>" | node delaylocal.js [bufferSeconds]
//   node delaylocal.js [bufferSeconds] --prompt-file <path>
//   node delaylocal.js [bufferSeconds] --prompt-file <path> --goal "<可測量完成條件>"
//     [--model <模型> --model-reason "<理由>"]   # propose 時採納的模型（0.10.0；--plain 不接受）
//   node delaylocal.js --start <run_dir>        # 排程準備完由工具自己呼叫（goal 模式）：把 runner 起成獨立程序（先睡到時間再起引擎；不受背景 Bash 2 小時上限、對話關掉也照跑），立刻返回
//   node delaylocal.js --wait <run_dir>         # 接著背景執行：等到引擎結束（最多 100 分鐘一輪，逾時回「還在跑」再等）
//   node delaylocal.js --run <run_dir>          # 內部：runner 本體，起 claude -p "/goal …" 子程序跑到完成（由 --start 起）
//   node delaylocal.js --show-config
//
// 設定檔（選用）：~/.claude/goal2/config.json 的 delaylocal 區段，結構與驗證見 ../../lib/config.js。
//   bufferSeconds（預設 900）：CLI 裸數字可覆蓋。confirmTimeoutMinutes（預設 10）：propose 確認逾時，
//   本檔據此算出 confirm_timer_cron 給 skill 直接 CronCreate，不讓 Claude 心算「現在＋N 分」。
//
// 兩種模式：
//   - 預設（--goal 必填）：排程時就把「/goal <完成條件>（含已發 LINE）+ 任務 + 報告 + notify」組成引擎 prompt
//     落到 ~/.claude/goal2/runs/<id>/prompt.txt，並當場 --start 起獨立的 runner：它先睡到時間（lib/engine.js holdUntil，
//     status scheduled），到點起 claude -p 子程序跑官方 goal 引擎。0.9.0 起不用 cron（對話的程式被結束、cron 就沒了）。
//     ⚠️ 2.1.196 起 cron fire 的 prompt 不再解析 slash command，開頭 /goal 只是純文字（GitHub #75837），
//        所以不能再把 /goal 放 cron prompt 第一行；唯一可用入口是 claude -p（見 ../../lib/engine.js）。
//   - --plain：final_prompt 內建「session 守衛 + 無人值守文字紀律 + 任務 + 發 LINE」，不需完成條件、不起子程序。
//
// 輸出：JSON { ok, sessionId, snapshotKey, quota_window, quota_idle, quota_source, quota_limits_at, quota_limits_age_minutes, quota_warning, resets_at_local, target_local, cron, cron_warning, fire_in_minutes, buffer_seconds, buffer_source,
//             confirm_timeout_minutes, confirm_timer_cron, confirm_timer_target_local, config_path, config_loaded, mode,
//             run_dir, run_command, wait_command, stop_command, engine, engine_prompt（goal 模式）, scheduled（goal 模式：起等待程序的結果）,
//             final_prompt（plain 模式 cron 用；goal 模式 null） }
// --run 模式輸出：{ mode:"ran", ok, goal_set, goal_achieved, continuations, num_turns, result_text, stream_path, … }
// plain 模式：skill 拿 cron + final_prompt 去 CronCreate({ recurring:false, durable:false })（durable 無效，一律 session-only）；goal 模式不 CronCreate。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

let versionFields = {}; // lib 載入後填入 plugin_version / plugin_root，讓錯誤輸出也看得出版本
function fail(msg) {
  console.log(JSON.stringify({ ok: false, error: msg, ...versionFields }, null, 2));
  process.exit(1);
}

// --- plugin 共用 lib（__dirname 對 symlink 取真身路徑，symlink / plugin cache 兩種安裝都成立）---
const LIB = path.join(__dirname, '..', '..', 'lib');
let buildGoalHead, dateToCron, ceilToMinute, crossMonthWarning, loadConfig, prepareRun, runEngine, stopRun, runStatus, buildAnchor, ledgerRules, pluginVersion, PLUGIN_ROOT, selfSufficiency, inspectCwd, resolveQuota;
let userActionHints, userActionWarning, STATE_FIRST;
let startDetached, waitRun, parentSession, holdUntil, resolveEngineModel, validModelName;
try {
  ({ buildGoalHead } = require(path.join(LIB, 'goal-head.js')));
  ({ dateToCron, ceilToMinute, crossMonthWarning } = require(path.join(LIB, 'cron-time.js')));
  ({ loadConfig } = require(path.join(LIB, 'config.js')));
  ({ resolveQuota } = require(path.join(LIB, 'quota.js')));
  ({ userActionHints, userActionWarning, STATE_FIRST, prepareRun, runEngine, stopRun, runStatus, buildAnchor, ledgerRules, pluginVersion, PLUGIN_ROOT, selfSufficiency, inspectCwd, startDetached, waitRun, parentSession, holdUntil, resolveEngineModel, validModelName } = require(path.join(LIB, 'engine.js')));
} catch (e) {
  fail(`找不到 plugin 共用 lib（${LIB}）：本 skill 須整個 plugin 一起安裝（/plugin install goal2@fulin-plugins）或 symlink 指向 monorepo 內的 skill 目錄，不可只複製 skill 資料夾。` + e.message);
}
// 每個 JSON 輸出都帶版本與路徑：主 session 才看得出「載入的是 cache 舊版還是 repo 工作樹」
const VERSION_FIELDS = { plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT };
versionFields = VERSION_FIELDS;

// --- 暫存檔清理（防止 os.tmpdir() 無限累積、殘留任務報告等敏感內容）---
// 生命週期分析：
//   • delaylocal-report-*.txt：本檔在「排程時」決定路徑，但實際「寫入 + 由 notify-line.js 讀取」
//     發生在到點時（goal 模式：等待程序起的引擎；plain 模式：cron fire。額度重置後；沒有 5 小時額度或 7 天額度用完時可能是好幾天後，
//     最多 7 天）。所以「當下這次執行」不可刪任何 report 檔——可能是等待中排程的目標檔。安全窗：到點最遲在建立後 7 天加緩衝，故超過 CLEANUP_MAX_AGE_DAYS
//     的檔一定是已完成 / 已放棄的殘留，刪之安全。
//   • delaylocal-line-*.txt：notify-line.js 在「內容過長」時寫的完整內容備份，供使用者事後翻閱。
//     同樣以年齡為準清理（幾天後使用者若沒看即視為過期）。
// 策略：每次執行 delaylocal.js 時，掃 tmpdir 下「本工具自己前綴」的檔，刪掉 mtime 超過 N 天者。
//   — 只碰 delaylocal-report-* / delaylocal-line- * 這兩個專屬前綴，絕不動別的檔 / 別的目錄。
//   — 以 mtime 年齡為閾值，不刪近期（可能仍在等 fire 或剛寫入）的檔。
//   — 清理失敗一律吞掉（best-effort），不影響主流程。
const CLEANUP_MAX_AGE_DAYS = 9;
function sweepStaleTempFiles() {
  try {
    const dir = os.tmpdir();
    const cutoff = Date.now() - CLEANUP_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(dir)) {
      // 只清本工具自己產生的兩類暫存檔，前綴嚴格比對，避免誤刪同目錄他人檔案。
      if (!/^(delaylocal-(report|line|input|cond)|goal-(input|cond))-/.test(name)) continue;   // 含 0.4.0 起失敗路徑保留的中繼檔（input／cond）
      const fp = path.join(dir, name);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(fp);
      } catch (_) { /* 單檔失敗（權限/競態）忽略，繼續掃下一個 */ }
    }
  } catch (_) { /* 整體失敗（讀不到 tmpdir 等）忽略，不阻斷主流程 */ }
}
sweepStaleTempFiles();

// --- 設定檔（~/.claude/goal2/config.json 的 delaylocal 區段）---
let cfg;
try { cfg = loadConfig(); } catch (e) { fail(e.message); }
const dlConfig = cfg.config.delaylocal;

// --- 1. 參數 ---
const args = process.argv.slice(2);
let bufferSeconds = dlConfig.bufferSeconds; // 預設 900（15 分鐘）；設定檔可改；CLI 裸數字覆蓋
let bufferSource = cfg.loaded ? 'config' : 'default';
let promptFile = null;
let goalCondition = null; // 完成條件（預設 goal 模式必填；由 Claude propose、使用者確認後填入）
let goalFile = null;      // --goal-file <path>：條件含引號／$／反引號時用檔案傳，避免 shell 改寫
let plainMode = false;    // --plain 才退回舊的文字紀律模式
let showConfig = false;
let runDir = null;        // --run <run_dir>：內部用，runner 本體（由 --start 起成獨立程序）
let stopDir = null;       // --stop <run_dir>：終止進行中的引擎子程序
let forceStop = false;    // --stop … --force：程序狀態不明時只收狀態、不殺
let statusDir = null;     // --status <run_dir>：看進度（不阻塞）
let startDir = null;      // --start <run_dir>：獨立起 runner（排程準備完由工具自己呼叫；runner 會先睡到時間）
let waitDir = null;       // --wait <run_dir>：背景等結果
let waitMinutes = 100;    // --minutes N：等待一輪的上限（背景 Bash 最長 120 分鐘）
let modelArg = null, modelReason = null;   // --model / --model-reason：propose 時採納的模型與理由（0.10.0；plain 模式不用）
let cwdArg = null;        // --cwd <dir>：子程序工作目錄（一律明確帶；Bash 工具的 cwd 會漂移）
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--prompt-file') promptFile = args[++i];
  else if (args[i] === '--cwd') cwdArg = args[++i];
  else if (args[i] === '--model') { modelArg = args[++i]; if (!validModelName(modelArg)) fail(`--model 需為模型名稱（例 sonnet、claude-sonnet-5-5；收到：${modelArg}）`); }
  else if (args[i] === '--model-reason') { modelReason = args[++i]; if (!modelReason || modelReason.startsWith('--')) fail('--model-reason 後面要接一句理由'); }
  else if (args[i] === '--goal') goalCondition = args[++i];
  else if (args[i] === '--goal-file') goalFile = args[++i];
  else if (args[i] === '--plain') plainMode = true;
  else if (args[i] === '--show-config') showConfig = true;
  else if (args[i] === '--run') runDir = args[++i];
  else if (args[i] === '--start') { startDir = args[++i]; if (!startDir || startDir.startsWith('--')) fail('--start 後面要接 run 目錄路徑'); }
  else if (args[i] === '--wait') { waitDir = args[++i]; if (!waitDir || waitDir.startsWith('--')) fail('--wait 後面要接 run 目錄路徑'); }
  else if (args[i] === '--minutes') { const v = args[++i]; if (!/^\d+$/.test(String(v)) || +v < 1 || +v > 110) fail(`--minutes 需為 1–110 的整數（收到：${v}）`); waitMinutes = parseInt(v, 10); }
  else if (args[i] === '--stop') { stopDir = args[++i]; if (!stopDir || stopDir.startsWith('--')) fail('--stop 後面要接 run 目錄路徑'); }
  else if (args[i] === '--force') forceStop = true;
  else if (args[i] === '--status') statusDir = args[++i];
  else if (/^\d+$/.test(args[i])) { bufferSeconds = parseInt(args[i], 10); bufferSource = 'cli'; }
  else fail(`未知參數：${args[i]}（打錯旗標會讓 cwd 退回當下目錄、條件被忽略，所以直接拒絕）`);
}
// --- 1a. 終止 / 狀態 / 執行：這三個不需要 session id（使用者在自己的終端、或 Claude Code 已關掉後也能查／停）---
if (stopDir) {
  if (!fs.existsSync(path.join(stopDir, 'meta.json'))) fail(`--stop 目錄不存在或缺 meta.json：${stopDir}`);
  let r; try { r = stopRun(stopDir, { force: forceStop }); } catch (e) { fail(`終止失敗：${e.message}`); }
  console.log(JSON.stringify({ mode: 'stopped', ...r }, null, 2)); process.exit(r.ok ? 0 : 1);
}
if (statusDir) {
  if (!fs.existsSync(path.join(statusDir, 'meta.json'))) fail(`--status 目錄不存在或缺 meta.json：${statusDir}`);
  let r; try { r = runStatus(statusDir); } catch (e) { fail(`讀狀態失敗：${e.message}`); }
  console.log(JSON.stringify({ mode: 'status', ...r }, null, 2)); process.exit(0);
}
if (startDir) {
  if (!fs.existsSync(path.join(startDir, 'prompt.txt'))) fail(`--start 目錄不存在或缺 prompt.txt：${startDir}`);
  const self = path.resolve(__filename);
  startDetached(startDir, self).then((r) => {
    console.log(JSON.stringify({ mode: 'started', ...r, wait_command: `node "${self}" --wait "${startDir}"`, stop_command: `node "${self}" --stop "${startDir}"`, status_command: `node "${self}" --status "${startDir}"` }, null, 2));
    process.exit(r.ok ? 0 : 1);
  }).catch((e) => fail(`啟動失敗：${e.message}`));
  return;
}
if (waitDir) {
  if (!fs.existsSync(path.join(waitDir, 'meta.json'))) fail(`--wait 目錄不存在或缺 meta.json：${waitDir}`);
  const self = path.resolve(__filename);
  waitRun(waitDir, { minutes: waitMinutes }).then((r) => {
    const out = { ...r, wait_command: `node "${self}" --wait "${waitDir}"` };
    if (r.mode === 'waiting') out.next = '還在跑：先跟使用者說一句進度（summary_zh），然後立刻再背景執行同一個 wait_command 接著等';
    console.log(JSON.stringify(out, null, 2));
    process.exit(r.ok === false && r.mode !== 'ran' ? 1 : 0);
  }).catch((e) => fail(`等待失敗：${e.message}`));
  return;
}
if (runDir) {
  // 內部執行模式（runner 本體，由 --start 起成獨立程序）：起 claude -p 子程序跑官方 goal 引擎，阻塞到完成，寫 result.json
  if (!fs.existsSync(path.join(runDir, 'prompt.txt'))) fail(`--run 目錄不存在或缺 prompt.txt：${runDir}`);
  // 排程的 run：先在這個獨立程序裡睡到時間（holdUntil），再起引擎
  holdUntil(runDir).then((h) => {
    if (!h.ok) { console.log(JSON.stringify({ mode: 'not-started', ...h }, null, 2)); process.exit(h.cancelled ? 0 : 1); }
    let p; try { p = runEngine(runDir, cfg.config.engine); } catch (e) { fail(`引擎啟動前檢查失敗：${e.message}`); }
    return p;
  }).then((summary) => {
    if (!summary) return;
    console.log(JSON.stringify({ mode: 'ran', ...summary }, null, 2));
    process.exit(summary.ok ? 0 : 1);
  }).catch((e) => fail(`引擎執行失敗：${e.message}`));
  return; // 下面是排程準備流程
}

// --- 2. 當前 session id（排程準備才需要：final_prompt 的 session 守衛與暫存檔名；額度是帳號層級，不看它）---
const envId = process.env.CLAUDE_CODE_SESSION_ID || '';
if (!envId) fail('CLAUDE_CODE_SESSION_ID 環境變數不存在，無法在排程的 prompt 裡寫明由哪個 session 執行');
const snapshotKey = envId.replace(/-/g, '').slice(0, 24);
// propose 確認逾時 timer 的 cron：現在 + confirmTimeoutMinutes，向上取整到整分（同 goal.js 的取整理由）。
// --show-config 也輸出它：skill 在 propose 當下跑 --show-config 就能直接拿 cron 去 CronCreate timer。
const confirmTarget = ceilToMinute(Math.floor(Date.now() / 1000) + dlConfig.confirmTimeoutMinutes * 60);
const confirmTimerCron = dateToCron(new Date(confirmTarget * 1000));
if (showConfig) {
  console.log(JSON.stringify({
    ok: true, mode: 'show-config', ...VERSION_FIELDS, config_path: cfg.path, config_loaded: cfg.loaded, delaylocal: dlConfig, goal: cfg.config.goal, engine: cfg.config.engine,
    confirm_timeout_minutes: dlConfig.confirmTimeoutMinutes, confirm_timer_cron: confirmTimerCron,
    confirm_timer_target_local: new Date(confirmTarget * 1000).toLocaleString(), buffer_seconds_default: dlConfig.bufferSeconds,
    quota: resolveQuota()   // 額度現在排不排得了：ok 是 false 時 message 說為什麼（propose 之前就該告訴使用者）
  }, null, 2));
  process.exit(0);
}
let userPrompt = '';
if (promptFile) {
  try { userPrompt = fs.readFileSync(promptFile, 'utf8'); } catch (e) { fail(`讀 --prompt-file 失敗：${e.message}`); }
  // 中繼檔到排程準備成功後才刪（見下方 prepareRun 之後）：任何驗證失敗都保留原檔，重跑不必重寫任務書
} else {
  try { userPrompt = fs.readFileSync(0, 'utf8'); } catch (_) { userPrompt = ''; }
}
userPrompt = (userPrompt || '').trim();
if (!userPrompt) fail('沒有收到要排程的 prompt（請用 stdin 或 --prompt-file 傳入）');
if (goalFile) {
  if (goalCondition) fail('--goal 與 --goal-file 只能擇一。');
  try { goalCondition = fs.readFileSync(goalFile, 'utf8').replace(/\r\n/g, '\n').trim(); } catch (e) { fail(`讀 --goal-file 失敗：${e.message}`); }
}
if (modelReason && !modelArg) fail('--model-reason 要跟 --model 一起帶（只有理由、沒有模型時理由無處可用）');
if (plainMode && modelArg) fail('--plain 模式在這個對話裡執行、不起引擎子程序，--model 沒有作用；要指定模型就用預設的 goal 模式。');
if (!plainMode && !goalCondition) fail('delaylocal 預設為 goal 模式：需提供完成條件 --goal "<可測量完成條件>" 或 --goal-file <path>。請先把完成條件 propose 給使用者、確認後再排程。若確實要用無目標的文字紀律模式，加 --plain。');
// 事實層閘（goal 模式）：含對話指涉又沒有「## 項目清單」→ 不自足（plain 模式不檢查：它本來就是照文字跑）
const suff = selfSufficiency(userPrompt);
if (!plainMode && !suff.self_sufficient) fail(`任務不自足：原文含對話指涉「${suff.conversational_refs.join('、')}」但沒有「## 項目清單」節。引擎到點時在另一個 headless session 跑，看不到本對話——這是 Claude（主 session）的工作、不要回去問使用者：從本對話與相關文件把要做的項目逐條展開成「## 項目清單」（編號、內容、驗收方式、來源檔:行）寫進任務書，再重跑。`);

// --- 3. 讀 quota 重置時間（帳號額度，來源是 cc-statusline >= 1.9.0 查到的 account-limits.json）---
// 使用者裁定（2026-11-24）：沒有 5 小時視窗就改等 7 天額度；沒裝或太舊的 cc-statusline 擋下並提示安裝，
// 不退回讀 rate-limit-snapshots.json（那個檔會把舊數字用新時間重寫，見 ../../lib/quota.js 檔頭）。
const now = Math.floor(Date.now() / 1000);
const quota = resolveQuota({ now });
if (!quota.ok) fail(`${quota.message}（代碼：${quota.code}）`);
let base = quota.base;
// 若 resets_at 已過期 → 用 now（quota 應已重置）
if (base < now) base = now;

const target = base + bufferSeconds;
const d = new Date(target * 1000);
const cron = dateToCron(d);

// --- 跨月/跨年防呆 ---
// CronCreate 只吃 5 欄 cron（分 時 日 月 週），無年份欄、亦不支援絕對時間戳（已查官方
// scheduled-tasks 文件確認）。recurring:false 的一次性任務會在「cron 下一個符合的時間點」fire。
// 問題：若 target 落在與「現在」不同的月/年（例：現在 8/1、目標算到隔年或另一月的 7/31），
// `31 7 * *` 這種週期式表達的「下一個符合時間」可能被引擎解讀成「明年的 7/31」→ 排到錯年份。
// 修法（在 5 欄限制下能做的最強防呆）：偵測 target 與 now 不同月/年時，於輸出附 cron_warning，
// 讓 skill / 使用者知道這個一次性 cron 是週期式表達、fire 時點依引擎「下一個符合」語意，
// 若跨到非預期年份需人工確認。純加提示，不改 cron 值（避免破壞短任務的既有行為）。
const nowD = new Date(now * 1000);
const cronWarning = crossMonthWarning(d, nowD, cron); // 文案與判定在 lib/cron-time.js

// notify-line.js 與本檔同目錄；用 __dirname 取絕對路徑，plugin 裝在哪都能找到。
const notifyPath = path.join(__dirname, 'notify-line.js');
// 報告檔放系統暫存目錄（os.tmpdir()）→ 不綁特定使用者名、換機器也寫得進去（#1 可攜性）；
// 檔名帶 snapshotKey + 時間戳 → 多 session / 同 session 多次排程並發時不互相覆寫（#3 唯一化，
// 對齊步驟 2 prompt 中繼檔「檔名每次唯一」的原則）。
const reportPath = path.join(os.tmpdir(), `delaylocal-report-${snapshotKey}-${Date.now()}.txt`);

// 固定報告格式（兩種模式共用）
const REPORT_FORMAT = `[delaylocal 完成] <一句話結論>

■ 任務
<一句話描述這次做了什麼專案 / 修了什麼>

■ 執行結果
- <項目>：<完成 / Pass / Fail / 未做原因>

■ 決策記錄
- <做了什麼決策>：<理由>（沒有就寫「無」）

■ 發現問題
- BUG-1 [Critical/Major/Minor]：<描述>（沒有就寫「無」）

■ 產出
- <檔案路徑 / commit / PR / 啟動方式>

■ 下一步建議
- <建議>（沒有就寫「無」）`;

// --- 4. 組裝 final prompt ---
let finalPrompt;
let enginePrompt = null;   // goal 模式：交給子程序引擎的 prompt（已落 run 目錄）
let runDirOut = null;
let runCommandOut = null;
let stopCommandOut = null;
let waitCommandOut = null;
let activeRunsOut = [];
let cwdInspectionOut = null;
if (!plainMode) {
  // === goal 模式（預設）===
  // 第一行 = /goal <完成條件>，把「已發 LINE」納入條件（goal 達成後自動清除、不接後續，
  // 所以發 LINE 必須是達成條件的一部分，goal 引擎才會強迫自己發完才停）。
  // session 守衛改成工作清單第①項（不搶 /goal 的第一行位置）。
  //
  // ⚠️ Claude Code 的 /goal 完成條件有 4000 字元硬上限（超過會回
  //    "Goal condition is limited to 4000 characters"、cron fire 進 REPL 時卡死）。
  //    goalCondition 由使用者傳入、長度不可控，故：
  //    - 第一行（含收尾通知尾巴）≤ 安全閾值 → 照舊整段放第一行（短任務行為不變、向後相容）。
  //    - 超過 → 第一行換成固定「指針句」（指向工作清單的完成條件全文），完整 goalCondition
  //      原封不動下放到工作清單步驟 0，避免機械截斷破壞語意。
  const GOAL_TAIL = '並且已將完整報告寫入暫存檔、執行 notify-line.js 完成收尾通知（只要已「嘗試發送」即視為此步完成：有設憑證就發出、未設則自動略過；即使 API 回非 200 或 token 失效，notify-line.js 也回 exit 0，此步同樣視為完成——絕不可因為沒收到 LINE、或發送未回 200 就重試或卡住）';
  // /goal prompt 只放「條件＋tail＋指向錨定區的一句」——claude -p 路徑下整段都算進 4000 字元上限（見 lib/goal-head.js 檔頭）。
  // 工作清單、任務全文、報告格式、帳本規則全進 anchor.md（系統提示）。
  let head;
  try { head = buildGoalHead({ condition: goalCondition, tail: GOAL_TAIL }); } catch (e) { fail(e.message); }
  const { goalPrompt, overflow: goalOverflow } = head;
  // 引擎 prompt（交給 claude -p 子程序；它就是為這個任務起的，沒有 session 守衛的問題）
  enginePrompt = goalPrompt;
  const workList = `1. [開工] 先把任務拆成里程碑寫進進度帳本的「剩餘」節，再開始做。${STATE_FIRST}${goalOverflow ? '（開工前先照上方要求把「完成條件全文」貼進第一則回覆。）' : ''}
2. [執行任務] 完成「任務全文」（持續做到完成；遇真正 blocker 先把其餘能做的做完再記錄）。全程繁體中文、無人值守：不停下來問使用者、需要決定時自己選風險最小做法。
3. [收尾通知] 把帳本「剩餘」清空、「已完成」補齊；把依「報告格式」填好的報告寫進 "${reportPath}"，再執行：
   cat "${reportPath}" | node "${notifyPath}"
   （notify-line.js 走 node https，自動拆多則、可帶中文/emoji。LINE 為選用：有設憑證就發出；未設則自動略過並回 exit 0、不算失敗——報告已寫入暫存檔即視為此步完成，別因為沒收到 LINE 就重試或卡住。）
   最後一則回覆貼上報告全文（主 session 會讀取它當最終回報素材），不要追加任何提問或 offer。`;
  const engineCwd = path.resolve(cwdArg || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  cwdInspectionOut = inspectCwd(engineCwd);
  const anchor = buildAnchor({
    condition: goalCondition, conditionOverflow: goalOverflow, task: userPrompt, workList, runDir: '<RUN_DIR>', cwd: engineCwd,
    extra: `報告格式（步驟 3 用，嚴格照填、不增不減）：

${REPORT_FORMAT}`
  });
  let prepared;
  try { prepared = prepareRun({ skill: 'delaylocal', prompt: enginePrompt, cwd: engineCwd, anchor, meta: { sessionId: envId, ...parentSession(), parentSessionId: envId, proposedModel: modelArg, proposedModelReason: modelArg ? modelReason : null, condition: goalCondition, overflow: goalOverflow, cwdSource: cwdArg ? 'cli' : (process.env.CLAUDE_PROJECT_DIR ? 'env:CLAUDE_PROJECT_DIR' : 'process.cwd'), pluginVersion: pluginVersion(), scheduledFor: d.toISOString() } }); } catch (e) { fail(e.message); }
  enginePrompt = fs.readFileSync(prepared.promptPath, 'utf8');
  // 準備成功、任務全文已落進 run 目錄 → 中繼檔才可刪
  if (promptFile) { try { fs.unlinkSync(promptFile); } catch (_) {} }
  if (goalFile) { try { fs.unlinkSync(goalFile); } catch (_) {} }
  runDirOut = prepared.runDir;
  activeRunsOut = prepared.activeRunsInTree || [];
  runCommandOut = `node "${path.resolve(__filename)}" --start "${prepared.runDir}"`;
  waitCommandOut = `node "${path.resolve(__filename)}" --wait "${prepared.runDir}"`;
  stopCommandOut = `node "${path.resolve(__filename)}" --stop "${prepared.runDir}"`;

  // 0.9.0 起 goal 模式不排 cron（等待程序由下面的 startDetached 起），沒有 final prompt
  finalPrompt = null;
} else {
  // === 文字紀律模式（--plain，選用 fallback）===
  finalPrompt = `[delaylocal 排程任務 — 綁定 session ${envId}]

== Session 守衛（第一步，務必先做）==
這個排程綁定建立它的 session（${envId}）。多 session 環境下其他 session 可能也會 fire 到本任務。
請先確認環境變數 CLAUDE_CODE_SESSION_ID 是否等於 ${envId}：
  - 若「不等於」→ 立刻停止，不執行任何後續、不發 LINE（這是別的 session 誤觸發）。
  - 若「等於」→ 繼續往下執行。

== 執行模式：無人值守（UNATTENDED，嚴格遵守）==
前提假設：使用者「不在線、不會看訊息、不會回覆」。整個任務期間沒有任何人可以問、可以確認。
1. 假設無人值守：絕不停下來問使用者問題、絕不等待回覆或確認。需要做決定時，自己選最合理、風險最小的做法繼續，事後在報告 / LINE 說明。
2. 持續執行直到「再也沒有任何可執行項目」為止——把任務拆到底、逐項做完，包含實作、驗證 / 測試、收尾。
3. 【結束前的強制自問】每一次你想收尾 / 結束前，都必須先把下列問題問自己一遍，全部答「否（沒有了）」才可以結束：
   - 原始需求的每一項都完成了嗎？有沒有漏掉的子項？
   - 還有沒有「下一個可執行的項目」、未驗證 / 未測試的部分、寫了一半的 TODO？
   - 有沒有「想留到之後再做」、但其實現在就能做的事？
   只要任何一項答案是「還有」，就回去繼續做，不可結束。確認真的全部做完才進入結束流程。
4. 唯一可結束的另一種情況＝遇到「真正的 blocker」：需使用者明確授權的破壞性操作、外部系統不可用、缺少只有使用者能提供的祕密 / 決策。遇到時也不是停著乾等，而是先把不受該 blocker 影響、所有還能做的事做完，再把 blocker 寫進報告後結束。
5. 全程繁體中文；若專案有 CLAUDE.md 規範務必全部遵守。

== 實際任務 ==
${userPrompt}

== 結束時必做：收尾通知（LINE 選用）==
無論「全部完成」或「遇到 blocker 中止」，最後一步把報告寫進暫存檔，再用 stdin 管道發出：
  cat "${reportPath}" | node "${notifyPath}"
（notify-line.js 走 node https，自動把長內容拆多則，每則 4800 字、最多 5 則；超過則完整內容存本機並附路徑。可直接帶中文 / emoji。LINE 為選用：有設憑證就發出；未設則自動略過並回 exit 0、不算失敗——報告仍已寫入暫存檔，照常結束。）

報告**必須嚴格照以下固定格式**填寫，只填這些區塊、不增不減：

${REPORT_FORMAT}`;
}

// plain 模式沒有 run 目錄；final_prompt 已含任務全文，中繼檔此時可刪
if (plainMode && promptFile) { try { fs.unlinkSync(promptFile); } catch (_) {} }

const actionHints = plainMode ? [] : userActionHints(goalCondition);
const OUT = {
  ok: true,
  user_action_hints: actionHints,
  ...VERSION_FIELDS,
  sessionId: envId,
  snapshotKey,
  quota_window: quota.window,                    // five_hour｜seven_day（帳號沒有 5 小時視窗、或 7 天額度用完時等 7 天）
  quota_idle: !!quota.idle,                      // true＝要看的那個額度目前沒在計時（沒用到，或剛重置）：不用等
  quota_source: quota.source,
  quota_limits_at: quota.limits_at,
  quota_limits_age_minutes: quota.limits_age_minutes,
  quota_warning: quota.warning,                  // 非 null 時要照實告訴使用者（改等 7 天、資料偏舊）
  resets_at_local: new Date(base * 1000).toLocaleString(),
  target_local: d.toLocaleString(),
  cron,
  cron_warning: cronWarning,
  fire_in_minutes: Math.round((target - now) / 60),
  buffer_seconds: bufferSeconds,
  buffer_source: bufferSource,
  confirm_timeout_minutes: dlConfig.confirmTimeoutMinutes,
  confirm_timer_cron: confirmTimerCron,
  confirm_timer_target_local: new Date(confirmTarget * 1000).toLocaleString(),
  config_path: cfg.path,
  config_loaded: cfg.loaded,
  mode: plainMode ? 'plain' : 'goal',
  run_dir: runDirOut,
  ...(() => {
    // 0.10.0：到點時會用哪個模型（設定檔 > 起它的對話 > 電腦預設）；模型在排程當下就記下，之後切換對話模型不影響這輪
    if (plainMode || !runDirOut) return {};
    let m = {}; try { m = JSON.parse(fs.readFileSync(path.join(runDirOut, 'meta.json'), 'utf8')); } catch (_) {}
    const pick = resolveEngineModel(cfg.config.engine, { proposedModel: m.proposedModel || null, proposedReason: m.proposedModelReason || null, parentModel: m.parentModel || null, cwd: m.cwd || null });
    return { engine_model: pick.model, engine_model_source: pick.source, model_notice_zh: pick.notice_zh };
  })(),
  run_command: runCommandOut,
  wait_command: waitCommandOut,
  stop_command: stopCommandOut,
  engine_cwd: runDirOut ? require(path.join(runDirOut, 'meta.json')).cwd : null,
  active_runs_in_tree: activeRunsOut,
  items_count: suff.items_count,
  has_items_section: suff.has_items,
  has_context_section: suff.has_context,
  warnings: plainMode ? [] : [
    ...(suff.has_context ? [] : ['任務書沒有「## 脈絡與約束」節：引擎到點時看不到本對話，對話裡已決定的事它不會知道——建議補上再排程']),
    ...(actionHints.length ? [userActionWarning(actionHints)] : []),
    ...((cwdInspectionOut && cwdInspectionOut.warnings) || [])
  ],
  cwd_inspection: cwdInspectionOut,
  grill: cfg.config.goal.grill,
  engine: cfg.config.engine,
  engine_prompt: enginePrompt,
  final_prompt: finalPrompt
};
if (plainMode) console.log(JSON.stringify(OUT, null, 2));
else {
  // goal 模式：現在就起獨立的等待程序（runner 先睡到 target 才起引擎），不用 CronCreate——對話被關掉（看板閒置 15 分鐘）
  // 排程也還在（2026-11-28）。結果做完時由看板或本 plugin 的 hook 送回這個對話。
  startDetached(runDirOut, path.resolve(__filename)).then((r) => {
    console.log(JSON.stringify({ ...OUT, ok: !!r.ok, scheduled: r, cron: null, cron_warning: null, final_prompt: null, error: r.ok ? undefined : `排程的等待程序起不來：${r.error || r.status}` }, null, 2));
    process.exit(r.ok ? 0 : 1);
  }).catch((e) => fail(`排程的等待程序起不來：${e.message}`));
}
