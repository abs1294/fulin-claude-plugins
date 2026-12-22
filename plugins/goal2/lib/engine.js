// goal2 共用模組：把「以 /goal 開頭的 prompt」交給 Claude Code 官方 goal 引擎跑到完成。
//
// 為什麼要起子程序：Claude Code 2.1.196 起，排程（CronCreate）fire 的 prompt 被標 skipSlashCommands，
// 開頭的 /goal 只是純文字；跨 session 訊息、skill 內包 /goal 也一樣不執行（官方 scheduled-tasks 文件、
// GitHub #75837 / #91146）。唯一能由 Claude 自己啟動引擎的入口是 `claude -p "/goal …"`
// （官方 goal 文件：「Setting a goal with -p runs the loop to completion in a single invocation」，
// 2026-09-11 於 2.1.268 實測：Goal set → 第一回合故意做一半 → 引擎自動推第二回合 → 達成）。
//
// 兩個坑，本模組都避掉：
//   1. git-bash 會把開頭是 / 的參數轉成 Windows 路徑（/goal → D:/Program Files/Git/goal）。
//      這裡用 child_process.spawn 傳 argv 陣列、不經 shell，並另設 MSYS_NO_PATHCONV=1 保險。
//   2. 在 Claude Code 裡再起 claude 時，環境變數 CLAUDECODE=1 會被子程序繼承；這裡清掉。
//
// 流程：prepareRun() 在 ~/.claude/goal2/runs/<id>/ 放 prompt.txt + meta.json →
//       runEngine() 起 `claude -p <prompt> --output-format stream-json --verbose --permission-mode <m>`，
//       stdout 逐行寫 stream.jsonl，結束時解析出 summary 寫 result.json 並回傳。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { RUNS_DIR } = require('./config.js');

/** plugin 版本（plugin.json）：所有 JSON 輸出都帶，讓主 session 看得出「安裝版 ≠ repo 版」 */
let _pluginVersion = null;
function pluginVersion() {
  if (_pluginVersion) return _pluginVersion;
  try { _pluginVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || 'unknown'; }
  catch (_) { _pluginVersion = 'unknown'; }
  return _pluginVersion;
}
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function ts14() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 進度帳本規則（放進 anchor.md 與引擎 prompt，兩邊同一份文字）。
 * 為什麼要帳本：長任務跑到上下文滿會自動壓縮，壓縮後 Claude 常忘記做到哪、重做或偏離。
 * anchor.md 走系統提示（每回合重送、壓縮碰不到）保住「目標與任務」；progress.md 保住「做到哪」。
 */
function ledgerRules(runDir) {
  const p = path.join(runDir, 'progress.md');
  return `【進度帳本規則（長任務防漂移，必守）】
- 帳本檔：${p}
- 每完成一個里程碑（一個子任務、一個檔案、一個驗證通過）就更新帳本，格式固定三節：
  ## 已完成（一行一項，附驗證證據或路徑）
  ## 剩餘（一行一項，依順序）
  ## 決策與注意（做過的取捨、別再重做的事、踩過的坑）
- 上下文被壓縮後、或任何時候不確定「目標是什麼／做到哪」，**先讀 anchor.md 與帳本再動手**，不要憑印象猜。
- 帳本只寫事實，不寫鋪陳；已完成的項目不要重做。`;
}

/**
 * 組 anchor.md：放進子程序系統提示的錨。
 * /goal prompt 本身受 4000 字元限制（-p 路徑整段都算），所以任務全文、工作清單、報告格式、帳本規則全都放這裡。
 * @param {{ condition: string, conditionOverflow?: boolean, task: string, workList: string, runDir: string, extra?: string }} o
 *   conditionOverflow 為 true 時，/goal 第一行只放指針句，這裡的「完成條件全文」就是檢查器要對的清單，
 *   並要求引擎第一則回覆先把它貼進對話。
 */
/** 從任務原文抽出某個「## 標題」節（到下一個 ## 為止）；沒有就回 '' */
function extractSection(task, heading) {
  const m = String(task || '').match(new RegExp(`^##\\s*${heading}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|\\s*$(?![\\s\\S]))`, 'm'));
  return m ? m[1].trim() : '';
}
function extractItems(task) { return extractSection(task, '項目清單'); }
/** 「## 脈絡與約束」：主 session 對話裡已決定的事（決策、使用者更正、禁止動作、套用過的記憶條目、已知坑）——引擎看不到那段對話 */
function extractContext(task) { return extractSection(task, '脈絡與約束'); }
/** 任務原文是否自足：對話指涉（引擎在另一個 session，看不到本對話）且沒有項目清單 → 不自足 */
const CONVERSATIONAL_REF = /你掌握|你的建議|你建議|剛才|剛剛|上述|上面(提到|說)|前面(提到|說)|如上|這\s*\d+\s*(個|項|條)|那\s*\d+\s*(個|項|條)|按照你|照你說|之前討論|我們討論/;
function selfSufficiency(task) {
  const refs = (String(task || '').match(CONVERSATIONAL_REF) || []);
  const items = extractItems(task);
  const context = extractContext(task);
  return { conversational_refs: refs, has_items: !!items, items_count: items ? items.split('\n').filter((l) => /^\s*(\d+[.)、]|[-*])\s+/.test(l)).length : 0, has_context: !!context, self_sufficient: refs.length === 0 || !!items };
}

/**
 * 完成條件裡「常常只有使用者本人能做」的動作（寄信、付款、推送……）：準備時提醒，不阻擋。
 * 逐子句看：否定句（「沒有 git push」）與只到草稿的不算。
 */
const USER_ACTION = /寄出|寄送|寄信|寄給|寄回|重寄|發信|付款|匯款|轉帳|刷卡|下單|推送|推上|git\s+push|\bpush(?:ed)?\b|部署到|上線|簽核|核准|對外發布|\bsend\b[^，。；\n]{0,20}\be?mail/i;
function userActionHints(condition) {
  const out = [];
  for (const clause of String(condition || '').split(/[，。；;、\n（）()]/)) {
    const m = clause.match(USER_ACTION);
    if (!m || /草稿|待使用者|等使用者|由使用者/.test(clause)) continue;
    if (/不|未|沒|無|勿|禁|\bno\b|\bnot\b/i.test(clause.slice(0, m.index))) continue;
    out.push(clause.trim().slice(0, 80));
  }
  return out;
}
const userActionWarning = (hints) => `完成條件含可能只有使用者本人能做的動作：${hints.map((h) => `「${h}」`).join('、')}——若會被檢查擋下，引擎永遠達不到。對齊時應先問過使用者，並優先改寫成「草稿／內容已備好，等使用者執行」`;

/**
 * 條件字面與例外條款（兩種 condSection 共用）。
 * 中止條款的由來：2026-10-21 run 4536 查到兩個 worktree 切不到最新版，照「需使用者決策」列例外後
 * 在新舊混搭環境跑了 7 小時，產出全數作廢；同輪還自己強制探針旗標繞過開跑閘。例外只能是局部的。
 */
function exceptionRules(runDir) {
  const stopCmd = `node "${path.join(PLUGIN_ROOT, 'skills', 'goal', 'goal.js')}" --stop "${runDir}"`;
  return `條件裡的數量與全稱照字面：「= 0」就是 0、「每一項」就是全部，不得自行放寬成「差不多」「主要的」。條件若含「例外清單內的項目不計」：例外只限真 blocker（需使用者決策／授權、外部系統不可用、缺只有使用者能給的祕密或資料、與任務書規範衝突），每項附證據＋原因，寫進帳本「決策與注意」並在最後回報以「例外清單」逐項列出；「太花時間」「不重要」不是例外。
⛔ **例外只能是局部的；會讓整份產出失去意義的 blocker 是中止條件，不是例外**：例如做的對象不是任務要的版本（某部分切不到要測的版本）、環境不是任務要的那套、要跑下去得繞過開跑閘門或檢查（強制旗標、略過探針、改判定）。遇到這類，**不准列例外後照做其餘部分，也不准自己繞過**：立刻停手：先把「中止原因、證據原文、卡在哪、使用者要做什麼才能重跑」寫進帳本「決策與注意」最上方（標題寫【中止】），再用 Bash 前景執行 \`${stopCmd} --needs-user\` 終止本 run——不要只結束回合（完成條件的檢查器會把你推回去空轉），也不要先等或先收尾其他工作。沒有人能回答你的問題，跑下去只會燒掉整晚的額度換一份作廢的結果。任務書的「脈絡與約束」若已明寫某情況該怎麼處理，照任務書。
🙋 **只有使用者本人能做的動作（寄出信件、付款、推送、核准、裁決、給祕密……），或被權限／工具執行前的檢查擋下的動作**：不要重試、不要繞過；它擋住的只是那一步，**先把其餘能做的全部做完**（草稿、檔案、測試都備好）。做完後，剩下的若全都要使用者動手：
- 條件允許列例外 → 列進例外清單，照常結束回合一次讓檢查器判。
- 條件本身就要求那個動作，或檢查器不接受你的例外 → **不要再回覆一次同樣的話、也不要為了有動作而重複查證**：在帳本最上方寫【等使用者】（要使用者做什麼、做完怎麼確認、已備好的東西在哪），工作清單有收尾通知的先做完它，再用 Bash 前景執行 \`${stopCmd} --needs-user\` 結束本 run。
連續幾次未達成而你沒有任何新的工具動作，外層程式會直接終止本 run。`;
}

function buildAnchor({ condition, conditionOverflow = false, task, workList, runDir, cwd = '', extra = '' }) {
  const items = extractItems(task);
  const context = extractContext(task);
  const condSection = conditionOverflow
    ? `## 完成條件全文（/goal 第一行因 4000 字元上限只放指針句；引擎據此逐項驗收）
${condition}

${exceptionRules(runDir)}

⚠️ 你的第一則回覆必須先把上面「完成條件全文」逐項原文貼出，再開始做事——檢查器要在對話裡看得到它。`
    : `## 完成條件（引擎據此驗收；達成才准停）
${condition}

${exceptionRules(runDir)}`;
  // <!-- goal2:sec=… --> 是給 hooks/compact-anchor.js 切節用的標記（HTML 註解，對引擎是雜訊但無害）；任務書或條件裡自帶的「## 」標題不會被誤當節邊界
  return `# goal2 錨定（本區塊在系統提示中，每回合重送、上下文壓縮也不會消失）

<!-- goal2:sec=cwd -->
## 工作目錄
${cwd || '（未指定；以子程序啟動時的 cwd 為準）'}
所有相對路徑以此為準；不要 cd 到別的專案。
開工前先讀本專案的 CLAUDE.md（含它指定要先讀的 harness／制度檔）與自動記憶 MEMORY.md（若存在）——你是另一個 session，主 session 讀過的東西你沒讀過。
⚠️ **有背景任務在跑時不准結束回合**：Claude Code 在你結束回合時若還有背景 shell（Bash run_in_background）或背景 agent，會把完成條件的檢查「延後」，而 headless 模式不會再叫醒你——你的成果就永遠不會被驗收。跑測試、建置、長指令一律前景執行（用 timeout 調長，不用 run_in_background）；真的起了背景任務，結束回合前必須等它完成（收到 task-notification）或 TaskStop 它。

<!-- goal2:sec=condition -->
${condSection}

${context ? `<!-- goal2:sec=context -->\n## 脈絡與約束（主 session 對話裡已決定的事；你看不到那段對話，以此為準、不要重新推導或推翻）\n${context}\n\n` : ''}${items ? `<!-- goal2:sec=items -->\n## 項目清單（完成條件對著這份清單算；每一項都要處理到，例外照條件裡的例外條款）\n${items}\n\n` : ''}<!-- goal2:sec=task -->
## 任務全文
${task}

<!-- goal2:sec=worklist -->
## 工作清單（依序）
${workList}
${extra ? `\n<!-- goal2:sec=extra -->\n## 補充\n${extra}\n` : ''}
<!-- goal2:sec=ledger -->
${ledgerRules(runDir)}
`;
}

/** 工作清單第一步共用：會改到外部狀態的事，先查是不是已經做完（使用者可能在對話外自己做了） */
const STATE_FIRST = '寄信、推送、付款、部署、送審這類會改到外部的事，動手前先查現況（信件狀態、遠端分支、訂單紀錄……），不要只憑任務書或紀錄判斷；已經做完的不要再做（使用者自己做的也算完成），把查到的證據原文貼進回覆（檢查器只看得到對話）並記進帳本。';

/**
 * 建立 run 目錄並落地 prompt / anchor / 帳本模板。
 * @param {{ skill: 'goal'|'delaylocal', prompt: string, cwd: string, meta?: object, anchor?: string }} o
 * @returns {{ runDir: string, promptPath: string, metaPath: string, anchorPath: string, progressPath: string, runId: string }}
 */
const GOAL_PROMPT_HARD_MAX = 3900; // 與 goal-head.js 的 GOAL_PROMPT_MAX 一致；-p 路徑整段都算進條件
function prepareRun({ skill, prompt, cwd, meta = {}, anchor = null }) {
  if (!prompt.startsWith('/goal ')) throw new Error('prepareRun: prompt 第一行必須以 "/goal " 開頭');
  // 同一棵工作樹已有活著的 run 只當資訊回報（activeRunsInTree），不阻擋——使用者常在同一專案並行多個調整。
  const activeRunsInTree = findActiveRunsIn(cwd).map((r) => ({ runId: r.runId, pid: r.pid, cwd: r.cwd, skill: r.skill }));
  if (prompt.length > GOAL_PROMPT_HARD_MAX) {
    throw new Error(`prepareRun: /goal prompt 共 ${prompt.length} 字，超過 ${GOAL_PROMPT_HARD_MAX}（Claude Code 在 claude -p 下把 /goal 後整段都算進 4000 字元上限）。任務全文與工作清單應放 anchor.md，不要塞進 prompt。`);
  }
  if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(`prepareRun: 工作目錄不存在或不是目錄：${cwd}（請用 --cwd 明確指定專案根目錄）`);
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  // 同秒並發時靠 4 位隨機區分；真撞名就換隨機重試，絕不靜默共用同一個 run 目錄（mkdir 不加 recursive 才會在 EEXIST 時報錯）
  let runId, runDir;
  for (let attempt = 0; ; attempt++) {
    runId = `${ts14()}-${skill}-${Math.random().toString(16).slice(2, 6)}`;
    runDir = path.join(RUNS_DIR, runId);
    try { fs.mkdirSync(runDir); break; }
    catch (e) { if (e.code !== 'EEXIST' || attempt >= 8) throw new Error(`prepareRun: 建立 run 目錄失敗（${e.code}）：${runDir}`); }
  }
  const promptPath = path.join(runDir, 'prompt.txt');
  const metaPath = path.join(runDir, 'meta.json');
  const anchorPath = path.join(runDir, 'anchor.md');
  const progressPath = path.join(runDir, 'progress.md');
  // prompt 內的 <RUN_DIR> 佔位換成真實路徑（呼叫端組 prompt 時還不知道 runDir）
  const finalPrompt = prompt.split('<RUN_DIR>').join(runDir);
  fs.writeFileSync(promptPath, finalPrompt, 'utf8');
  if (anchor) fs.writeFileSync(anchorPath, anchor.split('<RUN_DIR>').join(runDir), 'utf8');
  fs.writeFileSync(progressPath, `# 進度帳本（${runId}）\n\n## 已完成\n（尚無）\n\n## 剩餘\n（開工時依任務拆解填入）\n\n## 決策與注意\n（無）\n`, 'utf8');
  fs.writeFileSync(metaPath, JSON.stringify({ runId, skill, cwd, createdAt: new Date().toISOString(), status: 'prepared', hasAnchor: !!anchor, ...meta }, null, 2) + '\n');
  return { runDir, promptPath, metaPath, anchorPath, progressPath, runId, activeRunsInTree };
}

/** 讀 meta.json；另一個程序正在原子替換時可能瞬間讀到空／半截，重試一次再放棄 */
function readMeta(runDir) {
  const p = path.join(runDir, 'meta.json');
  for (let attempt = 0; ; attempt++) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { if (attempt >= 2) throw new Error(`meta.json 讀取失敗（${e.code || e.message}）：${p}`); sleepMs(60); }
  }
}
/** 原子寫 meta.json（先寫 tmp 再 rename）：多 session 同時 --status 不會讀到半截 */
function writeMeta(runDir, meta) {
  const p = path.join(runDir, 'meta.json');
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n');
  try { fs.renameSync(tmp, p); }
  catch (e) {
    // Windows 上目標被別的程序短暫鎖住時 rename 會 EPERM；退一步直接覆寫（非原子但不丟資料）
    try { fs.writeFileSync(p, JSON.stringify(meta, null, 2) + '\n'); } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  }
}

/**
 * 程序身分：pid 之外再記啟動時間與程式名，避免 pid 被作業系統回收給別的程序後
 * --stop 殺錯樹、--list 誤報活著（Windows 重用 pid 很常見）。拿不到就回 null（舊版 meta、平台不支援）。
 */
function procIdentity(pid) {
  if (!pid) return null;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p=Get-Process -Id ${pid} -ErrorAction Stop; Write-Output ($p.StartTime.ToUniversalTime().ToString('o') + '|' + $p.ProcessName)`], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      if (r.status !== 0) return null;
      const [start, name] = String(r.stdout || '').trim().split('|');
      return start && name ? { start: Date.parse(start), name } : null;
    }
    const r = spawnSync('ps', ['-o', 'lstart=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 8000 });
    if (r.status !== 0) return null;
    const line = String(r.stdout || '').trim();
    const m = line.match(/^(.+?\d{4})\s+(\S+)$/);
    return m ? { start: Date.parse(m[1]), name: path.basename(m[2]) } : null;
  } catch (_) { return null; }
}

/**
 * 判活（給 meta 而不是裸 pid）：
 *   alive   pid 在、且啟動時間與程式名對得上（或 meta 沒記身分：舊版 run，只能信 pid）
 *   stale   pid 在但身分對不上 → pid 已被別的程序重用，不是我們的引擎
 *   dead    pid 不在
 *   unknown 探測被拒（EPERM）——不當活著，也不殺
 */
function aliveState(meta) {
  const pid = meta && meta.pid;
  if (!pid) return 'dead';
  try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM' ? 'unknown' : 'dead'; }
  const id = procIdentity(pid);
  if (!meta.pidStart) {
    // 0.4.0 起啟動時會記身分；啟動當下沒抓到（PowerShell 慢／不在 PATH）就每次判活時重探：
    // 程式名像 claude/node 且啟動時間落在本 run startedAt 之後 2 分鐘內 → 認定是我們的引擎；抓不到身分 → unknown；舊版 meta（無 pluginVersion）退回只信 pid
    if (!meta.pluginVersion) return 'alive';
    if (!id) return 'unknown';
    const t0 = Date.parse(meta.startedAt || meta.createdAt || 0);
    const nameOk = /claude|node/i.test(id.name);
    const timeOk = Number.isFinite(t0) && id.start >= t0 - 5000 && id.start <= t0 + 120000;
    return nameOk && timeOk ? 'alive' : 'stale';
  }
  if (!id) return 'unknown';
  const sameStart = Math.abs(id.start - Date.parse(meta.pidStart)) < 3000;
  const sameName = !meta.pidName || id.name.toLowerCase().replace(/\.exe$/, '') === String(meta.pidName).toLowerCase().replace(/\.exe$/, '');
  return sameStart && sameName ? 'alive' : 'stale';
}

/** 找 claude 可執行檔：環境變數 GOAL2_CLAUDE_BIN（非標準安裝路徑／測試用假引擎）> PATH 裡的 claude / claude.exe > ~/.local/bin，找不到就回 'claude' 交給 spawn 報錯。
 *  Windows 只認 .exe：Node 22 起 spawn .cmd/.bat 不經 shell 會 EINVAL，而 -p 後面那段 prompt 走 shell 引號會被改寫，所以不走 .cmd。 */
function locateClaude() {
  if (process.env.GOAL2_CLAUDE_BIN && fs.existsSync(process.env.GOAL2_CLAUDE_BIN)) return process.env.GOAL2_CLAUDE_BIN;
  const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
    }
  }
  const home = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  if (fs.existsSync(home)) return home;
  return 'claude';
}

/** 從 stream.jsonl 解析摘要（不依賴引擎的內部訊息格式，只用 stream-json 的公開事件） */
function summarizeStream(streamPath) {
  const out = {
    goal_set: false,            // stream 裡看到引擎回「Goal set: …」
    goal_error: null,           // 引擎拒收目標的訊息（例：Goal condition is limited to 4000 characters (got N)）
    continuations: 0,           // 引擎擋停、要求繼續的次數（"Stop hook feedback" 使用者訊息）
    compactions: 0,             // 上下文壓縮次數（system 事件 subtype 含 compact）
    anchor_injections: 0,       // 壓縮後 compact-anchor hook 成功注回錨定的次數
    num_turns: null,
    result_subtype: null,       // success | error_* …
    is_error: null,
    terminal_reason: null,
    result_text: null,          // 最後一則 assistant 文字（引擎達成後的收尾回報）
    session_id: null,
    total_cost_usd: null,
    permission_denials: 0,
    stream_missing: false       // stream.jsonl 不在（被刪／從未產生）：與「引擎沒設目標」是兩回事，不可判成失敗
  };
  let lines;
  try { lines = fs.readFileSync(streamPath, 'utf8').split('\n').filter(Boolean); } catch (_) { out.stream_missing = true; return out; }
  const GOAL_ERR_RE = /Goal condition is limited to \d+ characters \(got \d+\)/;
  let assistantTexts = 0;
  for (const l of lines) {
    let o; try { o = JSON.parse(l); } catch (_) { continue; }
    if (o.type === 'system' && o.subtype === 'init') out.session_id = o.session_id || out.session_id;
    if (o.type === 'system' && /compact/i.test(o.subtype || '') && !/hook/.test(o.subtype || '')) out.compactions++;
    if (o.type === 'system' && o.subtype === 'hook_response' && /goal2 壓縮後錨定/.test(String(o.output || o.stdout || ''))) out.anchor_injections++;
    if (o.type === 'assistant') {
      for (const c of (o.message && o.message.content) || []) {
        if (c.type !== 'text') continue;
        assistantTexts++;
        if (/^Goal set: /.test(c.text)) out.goal_set = true;
        // 拒收訊息只可能出現在「第一則」回覆（引擎收到 /goal 的立即回應）。之後的回合若引述這句
        // （例如任務本身在檢視別的 run 的失敗紀錄）不算——2026-09-12 run 5cd6 就因此被誤判 ok:false。
        if (assistantTexts === 1) { const m = c.text.match(GOAL_ERR_RE); if (m) out.goal_error = m[0]; }
      }
    }
    if (o.type === 'result' && typeof o.result === 'string' && !out.goal_set) { const m = o.result.match(GOAL_ERR_RE); if (m) out.goal_error = m[0]; }
    if (o.type === 'user') {
      const c = o.message && o.message.content;
      const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join('') : '';
      if (/^Stop hook feedback:/.test(txt)) out.continuations++;
    }
    if (o.type === 'result') {
      out.num_turns = o.num_turns ?? null;
      out.result_subtype = o.subtype ?? null;
      out.is_error = o.is_error ?? null;
      out.terminal_reason = o.terminal_reason ?? null;
      out.result_text = typeof o.result === 'string' ? o.result : null;
      out.total_cost_usd = o.total_cost_usd ?? null;
      out.permission_denials = Array.isArray(o.permission_denials) ? o.permission_denials.length : 0;
    }
  }
  return out;
}

/**
 * 子程序自己的 transcript：~/.claude/projects/<cwd 編碼>/<session_id>.jsonl。
 * 編碼規則（實測 2.1.268）：cwd 內所有非英數字元各換成一個 '-'（C:\Users\x\a_b → C--Users-x-a-b）。
 * 找不到就掃 projects 底下每個專案目錄一層（只看檔名，不遞迴）。
 */
function findChildTranscript(cwd, sessionId) {
  if (!sessionId) return null;
  const base = path.join(os.homedir(), '.claude', 'projects');
  const enc = String(cwd || '').replace(/[^A-Za-z0-9]/g, '-');
  const direct = path.join(base, enc, `${sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const d of fs.readdirSync(base)) {
      const p = path.join(base, d, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch (_) {}
  return null;
}

/**
 * 從子程序 transcript 讀 /goal 檢查器的真實判定。
 * 每次 Stop 檢查引擎都會寫一筆 attachment {type:'goal_status', met, failed?, reason?}（stream-json 裡沒有這個訊號，
 * 只在 transcript）。Goal set 當下那筆是 sentinel:true、met:false，不算檢查。
 * @returns {{ verdict: 'met'|'impossible'|'unverified'|'no_transcript', checks: number, last_reason: string|null, transcript_path: string|null }}
 */
function goalVerdictFromTranscript(transcriptPath) {
  const out = { verdict: 'no_transcript', checks: 0, last_reason: null, transcript_path: transcriptPath || null, deferred_at_end: false, last_stop_hook_count: null };
  if (!transcriptPath) return out;
  let lines; try { lines = fs.readFileSync(transcriptPath, 'utf8').split('\n'); } catch (_) { return out; }
  out.verdict = 'unverified';
  let last = null, sentinelCondition = null, lastSummary = null;
  for (const l of lines) {
    if (l.includes('"goal_status"')) {
      let o; try { o = JSON.parse(l); } catch (_) { continue; }
      const a = o.attachment;
      if (!a || a.type !== 'goal_status') continue;
      if (a.sentinel) { if (typeof a.condition === 'string') sentinelCondition = a.condition; continue; }
      out.checks++;
      last = a;
    } else if (l.includes('"stop_hook_summary"')) {
      let o; try { o = JSON.parse(l); } catch (_) { continue; }
      if (o.type === 'system' && o.subtype === 'stop_hook_summary') lastSummary = o;
    }
  }
  if (last) {
    if (last.met === true) out.verdict = 'met';
    else if (last.failed === true) out.verdict = 'impossible';
    else out.verdict = 'unverified';
    out.last_reason = typeof last.reason === 'string' ? last.reason.slice(0, 1500) : null;
  }
  // 「延後」偵測：最後一次 Stop 的 hook 清單裡沒有 goal 的 prompt hook（Claude Code 在還有背景任務時會把它暫時移出 registry），
  // 而 goal 有設（sentinel 在）且沒有任何判定 → 判定被延後、-p 收尾前沒再判過。2.1.269 起 transcript 才有 stop_hook_summary。
  if (lastSummary && sentinelCondition && !last) {
    const infos = Array.isArray(lastSummary.hookInfos) ? lastSummary.hookInfos : [];
    out.last_stop_hook_count = infos.length;
    const head = sentinelCondition.slice(0, 40);
    const hasGoalHook = infos.some((h) => typeof h.command === 'string' && head && h.command.includes(head.slice(0, 20)));
    if (!hasGoalHook) { out.deferred_at_end = true; out.verdict = 'deferred'; }
  }
  return out;
}

/**
 * 空轉偵測（0.11.0）：檢查器連續判未達成、期間引擎沒有任何新的工具動作的次數。
 * 只看「有沒有動作」、不比對理由文字：理由是模型寫的，同一件事每次措辭都不同。
 * 實例：2026-11-24 run 79af 30 秒內 5 次，每次只重講同一段話、重讀約 42 萬 token 快取。
 * feed() 吃 transcript 新增的完整行；idle 是目前的連續次數。
 */
class StallWatch {
  constructor() { this.idle = 0; this.reason = null; this.offset = 0; }
  feed(text) {
    for (const l of text.split('\n')) {
      const isGoal = l.includes('"goal_status"');
      if (!isGoal && !l.includes('"tool_use"')) continue;
      let o; try { o = JSON.parse(l); } catch (_) { continue; }
      if (o.type === 'assistant') {
        const c = o.message && o.message.content;
        if (Array.isArray(c) && c.some((x) => x.type === 'tool_use')) { this.idle = 0; this.reason = null; }
        continue;
      }
      const a = o.attachment;
      if (!a || a.type !== 'goal_status' || a.sentinel) continue;
      if (a.met === true || a.failed === true) { this.idle = 0; this.reason = null; continue; }
      this.idle++;
      if (typeof a.reason === 'string') this.reason = a.reason.slice(0, 1500);
    }
    return this.idle;
  }
  /** 只讀上次之後新增的部分，停在最後一個換行（寫到一半的那行留到下次） */
  poll(file) {
    const size = fs.statSync(file).size;
    if (size <= this.offset) return this.idle;
    const buf = Buffer.alloc(size - this.offset);
    const fd = fs.openSync(file, 'r');
    let n; try { n = fs.readSync(fd, buf, 0, buf.length, this.offset); } finally { fs.closeSync(fd); }
    const end = buf.subarray(0, n).lastIndexOf(10);
    if (end < 0) return this.idle;
    this.offset += end + 1;
    return this.feed(buf.toString('utf8', 0, end));
  }
}

/**
 * 子程序在這個 cwd 起來會載到什麼（給準備階段回報、給 SKILL 判「傳的是不是專案根」）：
 *   claude_md   cwd 與每一層祖先的 CLAUDE.md／CLAUDE.local.md／.claude/CLAUDE.md（Claude Code 會全部載）
 *   memory      cwd 對應的自動記憶目錄（~/.claude/projects/<cwd 編碼>/memory/）存不存在、MEMORY.md 幾條；祖先目錄若有而 cwd 沒有 → 多半傳成子目錄了
 *   plugins     installed_plugins.json 裡 scope=project 且 projectPath 等於 cwd 的 plugin；祖先有而 cwd 沒有 → 同上
 *   warnings    上述兩種「祖先有、cwd 沒有」的警告
 */
function inspectCwd(cwd) {
  const out = { cwd, claude_md: [], memory: null, ancestor_memory: [], plugins_project_scope: [], ancestor_plugins: [], warnings: [] };
  try {
    const chain = []; let d = path.resolve(cwd); for (;;) { chain.push(d); const p = path.dirname(d); if (p === d) break; d = p; }
    for (const dir of chain) for (const f of ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]) { const p = path.join(dir, f); if (fs.existsSync(p)) out.claude_md.push(p); }
    const projects = path.join(os.homedir(), '.claude', 'projects');
    const memInfo = (dir) => { const md = path.join(projects, dir.replace(/[^A-Za-z0-9]/g, '-'), 'memory', 'MEMORY.md'); if (!fs.existsSync(md)) return null; const lines = fs.readFileSync(md, 'utf8').split('\n').filter((l) => /^\s*- /.test(l)).length; return { path: md, entries: lines }; };
    out.memory = memInfo(chain[0]);
    for (const dir of chain.slice(1)) { const m = memInfo(dir); if (m) out.ancestor_memory.push({ dir, ...m }); }
    if (!out.memory && out.ancestor_memory.length) out.warnings.push(`cwd 沒有自動記憶，但祖先目錄 ${out.ancestor_memory[0].dir} 有（${out.ancestor_memory[0].entries} 條）——你傳的可能是子目錄，子程序會載不到那份記憶`);
    try {
      const ip = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
      const norm = (p) => path.resolve(String(p)).toLowerCase();
      for (const [name, arr] of Object.entries(ip.plugins || {})) for (const e of (Array.isArray(arr) ? arr : [arr])) {
        if (e.scope !== 'project' || !e.projectPath) continue;
        const pp = norm(e.projectPath);
        if (pp === norm(chain[0])) out.plugins_project_scope.push(`${name}@${e.version}`);
        else if (chain.slice(1).some((a) => norm(a) === pp)) out.ancestor_plugins.push({ dir: e.projectPath, plugin: `${name}@${e.version}` });
      }
      if (out.plugins_project_scope.length === 0 && out.ancestor_plugins.length) out.warnings.push(`cwd 沒有 project-scope plugin，但祖先目錄有 ${out.ancestor_plugins.map((x) => x.plugin).join('、')}——子程序載不到它們`);
    } catch (_) {}
  } catch (_) {}
  return out;
}

/** 組 claude 的 argv（抽出來讓測試不用真的起子程序） */
function buildEngineArgs(prompt, engine, { anchorPath = null, hookScript = null, bgGuardScript = null } = {}) {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', engine.permissionMode];
  if (engine.model) args.push('--model', engine.model);
  if (Number.isInteger(engine.autocompact)) args.push('--autocompact', String(engine.autocompact));
  if (engine.maxBudgetUsd != null) args.push('--max-budget-usd', String(engine.maxBudgetUsd));
  // 長任務防漂移三層：
  //  ① anchor.md 進系統提示（每回合重送，壓縮碰不到）
  if (anchorPath) args.push('--append-system-prompt-file', anchorPath);
  //  ③ 只對這個子程序掛 SessionStart(compact) hook，壓縮後把條件＋帳本注回（fail-open）
  const hooks = {};
  if (anchorPath && hookScript) hooks.SessionStart = [{ matcher: 'compact', hooks: [{ type: 'command', command: `node "${hookScript}"`, timeout: 15 }] }];
  //  ④ bg-guard：Stop 時還有背景 Bash 在跑就 block 把引擎推回去等——否則 Claude Code 會把 /goal 檢查延後，而 -p 不等 local_bash、
  //     回合一結束就退出殺掉它們，判定永遠不會發生（實測 run 9af9；真實 run 55a0／89c2／0296）
  if (bgGuardScript) hooks.Stop = [{ hooks: [{ type: 'command', command: `node "${bgGuardScript}"`, timeout: 20 }] }];
  if (Object.keys(hooks).length) args.push('--settings', JSON.stringify({ hooks }));
  //  ② 帳本規則在 anchor 內，由 Claude 執行
  return args;
}

/**
 * 跑引擎（阻塞到子程序結束）。
 * @param {string} runDir  prepareRun 建的目錄
 * @param {{ permissionMode: string, stopHookBlockCap: number, model: string|null, autocompact: string|number, maxBudgetUsd: number|null, maxMinutes: number|null }} engine
 * @returns {Promise<object>} summary（也寫進 runDir/result.json）
 *
 * 結果判定（0.4.0 起）：
 *   goal_verdict  來自子程序 transcript 的 goal_status（met / impossible / unverified / no_transcript），
 *                 不再用「exit 0 且 subtype success」推定達成——2026-09-12 run 55a0 就是那樣被記成達成但條件根本沒滿足。
 *   status        done（met）｜impossible（檢查器判不可能）｜unverified（正常結束但沒有任何檢查器判定）｜
 *                 failed（引擎拒收／非零退出／error）｜stopped（--stop）｜timeout（超過 maxMinutes）｜unknown（stream 被刪，無從判定）
 */
function runEngine(runDir, engine) {
  const promptPath = path.join(runDir, 'prompt.txt');
  const streamPath = path.join(runDir, 'stream.jsonl');
  const stderrPath = path.join(runDir, 'stderr.txt');
  const resultPath = path.join(runDir, 'result.json');
  const writeResult = (summary) => { try { fs.writeFileSync(resultPath, JSON.stringify(summary, null, 2) + '\n'); } catch (_) {} return summary; };

  // meta 讀不到（被刪、半截）：不炸 stack trace，留一個 spawn_failed 的 meta 讓 --list/--prune 認得它
  let meta;
  try { meta = readMeta(runDir); }
  catch (e) {
    const now = new Date().toISOString();
    try { writeMeta(runDir, { runId: path.basename(runDir), skill: 'unknown', status: 'spawn_failed', createdAt: now, endedAt: now, error: e.message, pluginVersion: pluginVersion() }); } catch (_) {}
    return Promise.resolve(writeResult({ ok: false, error: `runEngine: ${e.message}`, run_dir: runDir, status: 'spawn_failed', plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT }));
  }
  // R3-1：同一 run 目錄只准啟動一次。第二次 --run 會覆寫 pid、重開 stream.jsonl，把第一個引擎變成找不到的孤兒。
  // (scheduled: only its own waiting process, at the time - lib holdUntil)
  if (meta.status !== 'prepared' && !(meta.status === 'scheduled' && meta.waiterPid === process.pid)) {
    const st = meta.status === 'running' ? aliveState(meta) : null;
    const hint = meta.status === 'running'
      ? (st === 'alive' ? '它正在跑；要看進度用 --status，要停用 --stop'
        : !meta.pid ? '它正在啟動（還沒記到 pid），幾秒後用 --status 看'
        : st === 'unknown' ? '狀態 running 但無法確認程序是否還在；先 --status 重探，仍不明再依 SKILL 處理'
        : `狀態 running 但程序已不在（${st}）；先 --stop 收掉狀態，要重做就重新準備一個 run`)
      : '要重做請重新準備一個 run（同目錄重跑會覆寫 stream.jsonl 與結果）';
    // 不寫 result.json：那是第一次執行的結果，覆寫掉會把 result_text 弄丟
    return Promise.resolve({ ok: false, error: `runEngine: 這個 run 已啟動過（status=${meta.status}）——${hint}`, run_dir: runDir, status: meta.status, alive_state: st, plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT, reentry_refused: true });
  }
  const prompt = fs.readFileSync(promptPath, 'utf8');
  if (!prompt.startsWith('/goal ')) throw new Error(`runEngine: ${promptPath} 第一行不是 /goal，拒絕執行`);
  if (prompt.length > GOAL_PROMPT_HARD_MAX) throw new Error(`runEngine: ${promptPath} 共 ${prompt.length} 字，超過 ${GOAL_PROMPT_HARD_MAX}——Claude Code 會以「Goal condition is limited to 4000 characters」拒收（-p 路徑整段都算）。請縮短完成條件或 tail；任務全文應在 anchor.md。`);

  if (meta.cwd && !fs.existsSync(meta.cwd)) {
    const now = new Date().toISOString();
    try { writeMeta(runDir, { ...meta, status: 'spawn_failed', endedAt: now, error: `工作目錄不存在：${meta.cwd}` }); } catch (_) {}
    return Promise.resolve(writeResult({ ok: false, status: 'spawn_failed', error: `工作目錄不存在：${meta.cwd}（準備後被移除／改名？worktree 被清？）——重新準備一個 run 並用 --cwd 指到現存目錄`, run_dir: runDir, plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT }));
  }
  const anchorPath = path.join(runDir, 'anchor.md');
  const hasAnchor = fs.existsSync(anchorPath);
  const hookScript = path.join(__dirname, '..', 'hooks', 'compact-anchor.js');
  const bgGuard = path.join(__dirname, '..', 'hooks', 'bg-guard.js');
  const modelPick = resolveEngineModel(engine, { proposedModel: meta.proposedModel || null, proposedReason: meta.proposedModelReason || null, parentModel: meta.parentModel || null, cwd: meta.cwd || null });
  const args = buildEngineArgs(prompt, { ...engine, model: modelPick.pass ? modelPick.model : null }, { anchorPath: hasAnchor ? anchorPath : null, hookScript: fs.existsSync(hookScript) ? hookScript : null, bgGuardScript: fs.existsSync(bgGuard) ? bgGuard : null });

  const env = { ...process.env };
  delete env.CLAUDECODE;                       // 避免子程序被當成巢狀 session
  env.MSYS_NO_PATHCONV = '1';                  // 保險：即使經 shell 也不轉 /goal
  env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = String(engine.stopHookBlockCap);
  env.GOAL2_RUN_DIR = runDir;                  // compact-anchor hook 靠它找 run 目錄
  // -p 收尾時若還有背景任務（背景 shell／agent），Claude Code 會把 /goal 檢查「延後」（把 goal 的 Stop hook 暫時移出 registry），
  // 互動 session 會再 check-in，non-interactive 不會；接著 -p 只等背景任務 600 秒就終止 → 判定永遠沒發生（run 55a0／89c2／0296）。
  // 這個等待只涵蓋背景 agent（二進位 Em(e) 明寫排除 local_bash）：背景 Bash 一律不等、回合一結束就退出並殺掉（實測 run 9af9）。
  // 設 0 讓背景 agent 的情況能等到完成（task-notification 會讓引擎再開回合）；背景 Bash 靠 hooks/bg-guard.js（Stop hook）擋住不讓它結束回合。上限交給 engine.maxMinutes。
  if (!('CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS' in env)) env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = '0';

  const startedAt = new Date().toISOString();
  writeMeta(runDir, { ...meta, status: 'running', startedAt, permissionMode: engine.permissionMode, stopHookBlockCap: engine.stopHookBlockCap, model: modelPick.model, modelSource: modelPick.source, modelPassed: modelPick.pass, autocompact: engine.autocompact, maxBudgetUsd: engine.maxBudgetUsd ?? null, maxMinutes: engine.maxMinutes ?? null, anchorInSystemPrompt: hasAnchor, pluginVersion: pluginVersion(), runnerPid: process.pid });

  return new Promise((resolve) => {
    const outFd = fs.openSync(streamPath, 'w');
    const errFd = fs.openSync(stderrPath, 'w');
    let child;
    try {
      const bin = locateClaude();
      // GOAL2_CLAUDE_BIN 指到 .js 時以 node 執行（測試用假引擎、或自製包裝器）；其餘直接執行
      const isJs = /\.[cm]?js$/i.test(bin);
      child = spawn(isJs ? process.execPath : bin, isJs ? [bin, ...args] : args, { cwd: meta.cwd || process.cwd(), env, stdio: ['ignore', outFd, errFd], windowsHide: true });
    } catch (e) {
      fs.closeSync(outFd); fs.closeSync(errFd);
      const summary = { ok: false, error: `無法啟動 claude：${e.message}`, run_dir: runDir, status: 'spawn_failed', plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT };
      writeMeta(runDir, { ...readMeta(runDir), status: 'spawn_failed', endedAt: new Date().toISOString() });
      return resolve(writeResult(summary));
    }
    // 記 PID＋身分：--stop / --status / --list 靠它殺程序樹、判活；身分防 pid 重用
    const recordIdent = (ident) => { try { writeMeta(runDir, { ...readMeta(runDir), pid: child.pid, pidStart: ident ? new Date(ident.start).toISOString() : null, pidName: ident ? ident.name : null }); } catch (_) {} };
    let ident = procIdentity(child.pid); recordIdent(ident);
    // 第一次抓不到（PowerShell 慢半拍）就 500ms 後再試一次；沒有身分的 running meta 會被 aliveState 判成 unknown 而不是 alive
    if (!ident) { const t = setTimeout(() => { if (child.exitCode === null) recordIdent(procIdentity(child.pid)); }, 500); if (t.unref) t.unref(); }
    child.on('error', (e) => {
      fs.writeFileSync(stderrPath, `spawn error: ${e.message}\n`, { flag: 'a' });
    });
    // 子程序的 session_id 在 stream 第一筆 init 事件；每 2 秒讀一次、抓到就記進 meta（stream 之後被刪也找得到 transcript），最多等 60 秒
    let childSid = null;
    let sidTimer = null; const sidDeadline = Date.now() + 60000;
    const pollSid = () => {
      try {
        const head = fs.readFileSync(streamPath, 'utf8').split('\n').find((l) => l.includes('"init"'));
        const o = head ? JSON.parse(head) : null;
        if (o && o.type === 'system' && o.subtype === 'init' && o.session_id) { childSid = o.session_id; writeMeta(runDir, { ...readMeta(runDir), childSessionId: o.session_id }); return; }
      } catch (_) {}
      if (Date.now() < sidDeadline && child.exitCode === null) { sidTimer = setTimeout(pollSid, 2000); if (sidTimer.unref) sidTimer.unref(); }
    };
    sidTimer = setTimeout(pollSid, 2000); if (sidTimer.unref) sidTimer.unref();
    // 時限煞車：超過 maxMinutes 殺整棵樹並標 timeout（總量煞車；另一個是 --max-budget-usd 由引擎自己執行，空轉煞車在下面）
    let timer = null;
    if (engine.maxMinutes != null && engine.maxMinutes > 0) {
      timer = setTimeout(() => {
        try { writeMeta(runDir, { ...readMeta(runDir), status: 'timeout', timeoutAt: new Date().toISOString(), timeoutNote: `超過 engine.maxMinutes=${engine.maxMinutes} 分鐘，由 runner 終止` }); } catch (_) {}
        killTree(child.pid);
      }, engine.maxMinutes * 60 * 1000);
      if (timer.unref) timer.unref();
    }
    // 空轉煞車：連續 maxIdleChecks 次未達成、期間沒有新的工具動作 → 終止並標 needs_user。只讀本機檔案，不叫模型、不花 token
    let stallTimer = null;
    if (engine.maxIdleChecks > 0) {
      const watch = new StallWatch(); let file = null;
      stallTimer = setInterval(() => {
        try {
          if (!childSid || child.exitCode !== null) return;
          file = file || findChildTranscript(meta.cwd, childSid);
          if (!file || watch.poll(file) < engine.maxIdleChecks) return;
          const m = readMeta(runDir);
          if (m.status !== 'running') return;   // 已被 --stop／時限收掉
          writeMeta(runDir, { ...m, status: 'needs_user', needsUserBy: 'watchdog', needsUserAt: new Date().toISOString(), needsUserReason: watch.reason, needsUserNote: `檢查器連續 ${watch.idle} 次判未達成、期間引擎沒有任何新動作，由 runner 終止（engine.maxIdleChecks=${engine.maxIdleChecks}）` });
          clearInterval(stallTimer);   // 寫成功才停止輪詢：寫失敗下一輪再試
          killTree(child.pid);
        } catch (_) {}
      }, 2000);
      if (stallTimer.unref) stallTimer.unref();
    }
    child.on('close', (code, signal) => {
      if (stallTimer) clearInterval(stallTimer);
      if (timer) clearTimeout(timer); if (sidTimer) clearTimeout(sidTimer);
      fs.closeSync(outFd); fs.closeSync(errFd);
      const s = summarizeStream(streamPath);
      let stderr = ''; try { stderr = fs.readFileSync(stderrPath, 'utf8').trim(); } catch (_) {}
      const endedAt = new Date().toISOString();
      let prevSid = null; try { prevSid = readMeta(runDir).childSessionId || null; } catch (_) {}
      const transcript = findChildTranscript(meta.cwd, s.session_id || prevSid);
      const v = goalVerdictFromTranscript(transcript);
      // 執行中 meta.json 被別的 session 刪掉／砍壞：不要讓 runner 崩在收尾，仍寫 result.json，狀態退回 unknown
      let prev; try { prev = readMeta(runDir); } catch (e) { prev = { ...meta, status: 'unknown', metaLost: e.message }; }
      const ranOk = code === 0 && s.result_subtype === 'success' && !s.goal_error && !s.stream_missing;
      let status, error;
      if (prev.metaLost) { status = 'unknown'; error = `執行中 meta.json 遺失（${prev.metaLost}），結果無從對照；子程序 transcript：${transcript || '未知'}`; }
      else if (prev.status === 'stopped' && !(ranOk && v.verdict === 'met')) status = 'stopped';   // --stop 落在引擎已達成、正在收尾之後 → 仍算 done
      else if (prev.status === 'needs_user' && !(ranOk && v.verdict === 'met')) { status = 'needs_user'; error = prev.needsUserNote; }
      else if (prev.status === 'timeout' && !(ranOk && v.verdict === 'met')) { status = 'timeout'; error = prev.timeoutNote; }
      else if (s.stream_missing) { status = 'unknown'; error = 'stream.jsonl 不在（被刪或從未產生），無法判定結果；請看子程序 transcript'; }
      else if (s.goal_error) { status = 'failed'; error = `引擎拒收目標：${s.goal_error}（/goal prompt 整段超過 4000 字元；這版工具已把任務與工作清單移到 anchor.md，若仍出現代表條件本身或 tail 太長）`; }
      else if (s.result_subtype === 'error_max_budget_usd') { status = 'budget'; error = `花費達到 engine.maxBudgetUsd（${engine.maxBudgetUsd} USD）引擎自行停止，條件未達成；實花 ${s.total_cost_usd ?? '?'} USD。要續做請重新準備一個 run（可調高預算）`; }
      else if (!s.goal_set && code !== 0 && /^spawn .*ENOENT/m.test(stderr)) { status = 'spawn_failed'; error = `找不到 claude 可執行檔（${stderr.split('\n')[0]}）：確認 claude 在 PATH（Windows 需 .exe，npm 的 .cmd 不行）或設 GOAL2_CLAUDE_BIN`; }
      else if (!ranOk) { status = 'failed'; error = `引擎異常結束（exit ${code}${signal ? ' / ' + signal : ''}，subtype ${s.result_subtype}）`; }
      else if (v.verdict === 'met') status = 'done';
      else if (v.verdict === 'impossible') { status = 'impossible'; error = '檢查器判定完成條件不可能達成而放行結束（條件寫錯或環境不允許）'; }
      else if (v.verdict === 'deferred') { status = 'unverified'; error = `引擎在還有背景任務（背景 shell／agent）時結束回合，Claude Code 把 /goal 檢查延後、-p 模式不會再 check-in，收尾前判定從未發生（最後一次 Stop 的 hook 清單裡沒有 goal 檢查器；${/Background tasks still running/.test(stderr) ? 'stderr 亦有「Background tasks still running…terminating」' : 'stderr 無 600 秒終止訊息'}）。不可當作已達成；請看 result_text 與帳本自行核對`; }
      else { status = 'unverified'; error = v.verdict === 'no_transcript' ? '引擎正常結束但找不到子程序 transcript，無法確認是否達成' : '引擎正常結束但檢查器沒有留下任何達成判定（可能未經檢查就 end_turn），不可當作已達成'; }
      const achieved = status === 'done';
      const summary = {
        ok: achieved,
        status,
        error,
        goal_error: s.goal_error,
        goal_verdict: v.verdict,
        goal_checks: v.checks,
        goal_verdict_reason: v.last_reason,
        child_transcript: transcript,
        run_dir: runDir,
        run_id: meta.runId,
        skill: meta.skill,
        plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT,
        exit_code: code,
        signal: signal || null,
        goal_set: s.goal_set,
        goal_achieved: achieved,     // 只認子程序 transcript 最後一筆 goal_status.met === true
        stopped: status === 'stopped' || undefined,
        needs_user_by: status === 'needs_user' ? prev.needsUserBy : undefined,         // watchdog（外層煞車）｜engine（引擎自己收尾，看帳本【等使用者】／【中止】）
        needs_user_reason: status === 'needs_user' ? (prev.needsUserReason || v.last_reason) : undefined,
        last_text: s.result_text == null ? lastActivity(streamPath).last_text : undefined,   // 被終止的 run 沒有 result 事件，改給最後一則回覆
        continuations: s.continuations,
        compactions: s.compactions,
        anchor_injections: s.anchor_injections,
        progress_path: path.join(runDir, 'progress.md'),
        num_turns: s.num_turns,
        result_subtype: s.result_subtype,
        terminal_reason: s.terminal_reason,
        permission_denials: s.permission_denials,
        total_cost_usd: s.total_cost_usd,
        child_session_id: s.session_id || prevSid,
        started_at: startedAt,
        ended_at: endedAt,
        duration_seconds: Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000),
        result_text: s.result_text,
        stderr_tail: stderr ? stderr.slice(-800) : '',
        stream_path: streamPath
      };
      try { writeMeta(runDir, { ...prev, status, endedAt, exitCode: code, goalVerdict: v.verdict, childSessionId: s.session_id || prevSid, childTranscript: transcript }); } catch (e) { summary.meta_write_error = e.message; }
      resolve(writeResult(summary));
    });
  });
}

/** 殺掉整棵程序樹（Windows 用 taskkill /T，其餘用 kill 群組 + 本體）。
 *  注意：taskkill /T 只沿父子鏈找；引擎內用 `cmd &`／nohup 起、已被 re-parent 的背景服務抓不到。 */
function killTree(pid) {
  if (process.platform === 'win32') {
    // 不回傳 taskkill 的文字（中文 Windows 是 cp950，塞進 JSON 一律亂碼），只回 exit code
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return { ok: r.status === 0, detail: `taskkill /T /F exit ${r.status}` };
  }
  let ok = false, detail = '';
  try { process.kill(-pid, 'SIGTERM'); ok = true; } catch (e) { detail += `group: ${e.message}; `; }
  try { process.kill(pid, 'SIGTERM'); ok = true; } catch (e) { detail += `pid: ${e.message}; `; }
  return { ok, detail };
}

/**
 * 終止一個進行中的 run：殺子程序樹（claude -p 與它的工具子程序），meta 標 stopped。
 * runner（goal.js --run 那個 node）會因 child close 事件正常收尾並寫 result.json。
 */
function stopRun(runDir, { force = false, needsUser = false } = {}) {
  const meta = readMeta(runDir);
  const out = { run_dir: runDir, run_id: meta.runId, previous_status: meta.status, pid: meta.pid || null, plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT };
  // 排程中（等待程序睡到時間才起引擎）：結束等待程序，引擎從沒起過
  if (meta.status === 'scheduled') {
    // its time came and it is starting the engine this moment: killed now, the engine it just started would go on unseen
    const ws = waitState(meta), now = new Date().toISOString();
    // (only while its waiting process is still there: gone after its time came, the run would never leave scheduled otherwise)
    if (meta.heldUntil && ws === 'alive') return { ...out, ok: false, error: '排程剛到點、引擎正在啟動，幾秒後用 --status 看，再 --stop 一次' };
    if (ws === 'unknown' && !force) return { ...out, ok: false, alive_state: ws, error: `無法確認 pid ${meta.waiterPid} 是不是本 run 的等待程序，為避免殺錯程序不動它；確認後加 --force 只收狀態` };
    // (starting at its time and cancelling claim the same file, made only if it is not there: whichever makes it first is what
    // happens - the waiting process that made it starts the engine and is not killed; one that finds it made ends without starting)
    const decided = path.join(runDir, DECIDE_FILE);
    const cancelled = (m) => m.status === 'stopped' && m.neverStarted ? { ...out, ok: true, alive_state: ws, note: '排程已經取消過，引擎沒有啟動' } : null;
    const mine = decide(runDir, 'stop');
    if (mine instanceof Error) return { ...out, ok: false, error: `取消排程失敗：${mine.message}` };
    // (another --stop made it first: that one is cancelling it)
    if (!mine && ws === 'alive' && decidedBy(runDir) === 'stop') return { ...out, ok: true, alive_state: ws, note: '另一個 --stop 已經在取消這個排程，引擎不會啟動' };
    if (!mine && ws === 'alive') return { ...out, ok: false, error: '排程剛好到點、已經開始；用 --status 看，要停再 --stop 一次' };
    { const before = readMeta(runDir); if (cancelled(before)) return cancelled(before); if (before.status !== 'scheduled') return { ...out, ok: false, error: `排程剛好到點、已經開始（status=${before.status}）；用 --status 看，要停再 --stop 一次` }; }
    if (ws === 'alive') { try { process.kill(meta.waiterPid); } catch (e) { if (mine) { try { fs.unlinkSync(decided); } catch (_) {} } return { ...out, ok: false, error: `結束等待程序 ${meta.waiterPid} 失敗：${e.message}` }; } }
    // (looked at again: its time may have come while it was being probed - started, it is an engine to stop, not a schedule)
    const again = readMeta(runDir);
    if (cancelled(again)) return cancelled(again);
    if (again.status !== 'scheduled') return { ...out, ok: false, error: `排程剛好到點、已經開始（status=${again.status}）；用 --status 看，要停再 --stop 一次` };
    writeMeta(runDir, { ...again, status: 'stopped', stoppedAt: now, endedAt: now, neverStarted: true, stopNote: ws === 'alive' ? '排程取消：結束等待程序，引擎沒有啟動' : `排程取消：等待程序已不在（${ws}），引擎沒有啟動` });
    claimReport(runDir, 'stop:排程取消');   // nothing ran: not reported back to the conversation as 「跑完了」 (pending-report hook, the board)
    return { ...out, ok: true, alive_state: ws, note: '排程已取消，引擎沒有啟動' };
  }
  // running／timeout 可停；stopped 但程序其實還活著（上次沒殺乾淨、或被 --force 誤收）也允許再殺一次
  if (meta.status !== 'running' && !(['timeout', 'stopped', 'needs_user'].includes(meta.status) && meta.pidStart && aliveState(meta) === 'alive')) return { ...out, ok: false, error: `run 不在執行中（status=${meta.status}），沒有東西可終止` };
  if (!meta.pid) return { ...out, ok: false, error: 'meta.json 沒有 pid（可能是舊版準備的 run），請手動找 claude 子程序終止' };
  const state = aliveState(meta);
  const now = new Date().toISOString();
  if (state === 'dead' || state === 'stale') {
    // pid 不在、或 pid 已被別的程序重用：都不能殺，只把狀態收掉
    const note = state === 'dead' ? 'pid 已不存在' : `pid ${meta.pid} 已被別的程序重用（啟動時間／程式名對不上），未殺任何程序`;
    writeMeta(runDir, { ...meta, status: 'stopped', stoppedAt: now, endedAt: now, stopNote: note });
    return { ...out, ok: true, alive_state: state, note: `子程序早已結束（${note}），僅更新狀態為 stopped` };
  }
  if (state === 'unknown') {
    if (!force) return { ...out, ok: false, alive_state: state, error: `無法確認 pid ${meta.pid} 是不是本 run 的引擎（探測被拒或拿不到程序身分），為避免殺錯程序不動它。先再跑一次 --status（每次都會重探身分）；仍不明且手動確認引擎已不在，才用 --stop <run_dir> --force 只把狀態收成 stopped（不殺任何程序；pid 仍是活著的 claude 時會拒絕）` };
    // --force 的安全閥：pid 探得到且程式名像 claude → 很可能就是引擎（本 run 或別 run 的），拒絕收狀態
    let probeOk = false; try { process.kill(meta.pid, 0); probeOk = true; } catch (_) {}
    const id = probeOk ? procIdentity(meta.pid) : null;
    if (id && /claude|node/i.test(id.name)) return { ...out, ok: false, alive_state: state, error: `--force 拒絕：pid ${meta.pid} 仍是活著的 ${id.name}（啟動於 ${new Date(id.start).toISOString()}），可能就是本 run 的引擎；要停它請用工作管理員／taskkill 後再 --stop --force` };
    // pid 探得到卻拿不到身分（PowerShell／ps 不可用）：閥失明，不敢收——拿不到身分的 pid 若是受保護的系統程序，探測本身就會被拒（EPERM），不會走到這裡
    if (probeOk && !id) return { ...out, ok: false, alive_state: state, error: `--force 拒絕：pid ${meta.pid} 還在但拿不到程序身分（PowerShell／ps 不可用？），無法排除它就是引擎；修好身分探測或以工作管理員確認後再試` };
    writeMeta(runDir, { ...meta, status: 'stopped', stoppedAt: now, endedAt: now, stopNote: `--force：pid ${meta.pid} 狀態不明，由使用者確認後強制收狀態，未殺任何程序` });
    return { ...out, ok: true, alive_state: state, forced: true, note: '未殺任何程序，僅把狀態收成 stopped（--force）' };
  }
  const mark = needsUser ? { status: 'needs_user', needsUserBy: 'engine', needsUserAt: now, needsUserNote: '引擎把能做的做完（或遇到中止條件）後自行停止：剩下的要使用者處理，見進度帳本【等使用者】／【中止】' } : { status: 'stopped' };
  writeMeta(runDir, { ...readMeta(runDir), ...mark, stoppedAt: now }); // 先標，讓 runner 的 close 不會蓋成 failed（重讀：別蓋掉 pollSid 剛寫的 childSessionId）
  const k = killTree(meta.pid);
  const deadline = Date.now() + 5000;
  while (aliveState(meta) === 'alive' && Date.now() < deadline) sleepMs(100);
  const alive = aliveState(meta) === 'alive';
  if (!alive) { try { const m = readMeta(runDir); if (!m.endedAt) writeMeta(runDir, { ...m, endedAt: new Date().toISOString() }); } catch (_) {} }
  return { ...out, ok: !alive, killed: !alive, alive_state: alive ? 'alive' : 'dead', kill_detail: k.detail.trim(), note: alive ? '5 秒後程序仍在，請手動終止' : '子程序樹已終止；進度帳本與 stream.jsonl 保留在 run 目錄。注意：引擎內用 & / nohup 起的背景服務（dev server 等）不在這棵樹上，請自行檢查 port' };
}

/** 從 stream.jsonl 取「引擎最後在做什麼」：最後一則 assistant 文字、最後一個工具呼叫、最後事件時間 */
function lastActivity(streamPath) {
  const out = { last_text: null, last_tool: null, last_event_at: null, assistant_messages: 0 };
  let lines; try { lines = fs.readFileSync(streamPath, 'utf8').split('\n').filter(Boolean); } catch (_) { return out; }
  for (const l of lines) {
    let o; try { o = JSON.parse(l); } catch (_) { continue; }
    if (o.timestamp) out.last_event_at = o.timestamp;
    if (o.type === 'assistant') {
      out.assistant_messages++;
      for (const c of (o.message && o.message.content) || []) {
        if (c.type === 'text' && c.text.trim()) out.last_text = c.text.trim();
        if (c.type === 'tool_use') {
          const inp = c.input || {};
          const brief = String(inp.description || inp.command || inp.file_path || inp.pattern || '').split('\n')[0].trim();
          out.last_tool = `${c.name}${brief ? '：' + brief.slice(0, 100) + (brief.length > 100 ? '…' : '') : ''}`;
        }
      }
    }
  }
  return out;
}

/** 把狀態講成一句人話（給主 session 直接轉述用；欄位本身也保留） */
const WAITER_FILE = 'waiter.claim', DECIDE_FILE = 'decided.claim';
/** 到點開始與取消搶同一個檔（只在不存在時建得出來），檔裡寫是誰：'start'／'stop' -> true 搶到 | false 別人先搶 | Error */
function decide(runDir, who) {
  let fd; try { fd = fs.openSync(path.join(runDir, DECIDE_FILE), 'wx'); } catch (e) { return e.code === 'EEXIST' ? false : e; }
  try { fs.writeSync(fd, who); } finally { fs.closeSync(fd); }
  return true;
}
/** 誰先搶到（剛建、還沒寫進去的那一瞬間：稍等再讀） */
function decidedBy(runDir) {
  for (let i = 0; i < 20; i++) { let t = ''; try { t = fs.readFileSync(path.join(runDir, DECIDE_FILE), 'utf8').trim(); } catch (_) {} if (t) return t; sleepMs(50); }
  return '';
}
/** 排程中的等待程序是否還在（pid＋啟動時間，同引擎的判法） */
function waitState(meta) {
  return meta && meta.waiterPid ? aliveState({ pid: meta.waiterPid, pidStart: meta.waiterPidStart || null, pluginVersion: meta.pluginVersion, startedAt: meta.scheduledAt, createdAt: meta.createdAt }) : 'dead';
}

/**
 * 排程（delaylocal）：runner 先睡到 scheduledFor 才起引擎——等待也在這個獨立程序裡，不靠對話裡的 cron
 * （看板對話閒置 15 分鐘會被結束，CronCreate 跟著消失：2026-11-28）。等待期間 status=scheduled，記下等待程序的身分；
 * 用牆上時鐘比對絕對時間（電腦睡醒後立刻接著判斷，不是睡固定毫秒）。被 --stop 改了狀態就不起。到點時狀態維持 scheduled、
 * 由同一個程序的 runEngine 接手（它只認自己的等待程序）。重開機、登出：程序不在，排程就沒了（跟 cron 一樣），
 * --status／--wait 會說。 -> {ok, waited} | {ok:false, cancelled, status}
 */
async function holdUntil(runDir, { pollMs = 30000 } = {}) {
  const meta = readMeta(runDir), at = Date.parse(meta.scheduledFor || '');
  if (meta.status !== 'prepared' || !Number.isFinite(at) || at <= Date.now()) return { ok: true, waited: false };
  // (scheduled first, so whoever started it is answered at once; the identity - a PowerShell on Windows, seconds - after)
  // (one waiting process per run: the claim is a file made only if it is not there yet - of two --start at the same moment
  // the system lets one make it; the other ends without writing anything)
  // (a claim left by a waiting process that ended before it wrote scheduled - the run still prepared a minute on - is not
  // deleted, the next one is made instead: two taking it at once both go to the next, and one of them makes it)
  let err = null;
  for (let i = 1; i <= 5; i++) {
    const claim = path.join(runDir, i === 1 ? WAITER_FILE : `${WAITER_FILE}.${i}`);
    try { fs.closeSync(fs.openSync(claim, 'wx')); err = null; break; } catch (e) { err = e; }
    if (err.code !== 'EEXIST') break;
    let age = 0; try { age = Date.now() - fs.statSync(claim).mtimeMs; } catch (_) {}
    if (!(age > 60000 && readMeta(runDir).status === 'prepared')) break;
  }
  if (err) return { ok: false, cancelled: true, status: 'scheduled', error: err.code === 'EEXIST' ? '已經有別的等待程序' : err.message };
  const first = readMeta(runDir);
  if (first.status !== 'prepared') return { ok: false, cancelled: true, status: first.status };
  writeMeta(runDir, { ...first, status: 'scheduled', waiterPid: process.pid, waiterPidStart: null, scheduledAt: new Date().toISOString() });
  const id = procIdentity(process.pid);
  if (id) { const m = readMeta(runDir); if (m.status === 'scheduled' && m.waiterPid === process.pid) writeMeta(runDir, { ...m, waiterPidStart: new Date(id.start).toISOString() }); }
  for (;;) {
    let m; try { m = readMeta(runDir); } catch (e) { return { ok: false, error: e.message }; }
    if (m.status !== 'scheduled' || m.waiterPid !== process.pid) return { ok: false, cancelled: true, status: m.status };
    // the time: it stays scheduled, and runEngine (this same process) takes it on - no moment as prepared that a second
    // --start could take, and a --stop meanwhile is still the cancelling of a schedule
    if (Date.now() >= at) {
      const now = readMeta(runDir);   // (read again just before writing: a --stop meanwhile is not written over)
      if (now.status !== 'scheduled' || now.waiterPid !== process.pid) return { ok: false, cancelled: true, status: now.status };
      // (a --stop that made the file first cancels it: this one ends without starting - see stopRun)
      const d = decide(runDir, 'start');
      if (d !== true) return { ok: false, cancelled: true, status: now.status, error: d === false ? '排程已被取消' : d.message };
      writeMeta(runDir, { ...now, heldUntil: new Date().toISOString() }); return { ok: true, waited: true };
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1000, at - Date.now()))));
  }
}

function describeStatus(st) {
  const runningDesc = {
    alive: '進行中',
    dead: '狀態寫 running 但子程序已不在（runner 被殺或關機），結果未收尾；用 --stop 收掉狀態，結果看子程序 transcript',
    stale: `狀態寫 running 但 pid ${st.pid} 已被別的程序重用，引擎早已不在；用 --stop 收掉狀態`,
    unknown: '狀態寫 running，但無法確認 pid 是否還是本 run 的引擎'
  }[st.alive_state || (st.alive ? 'alive' : 'dead')];
  const state = {
    prepared: '已準備、還沒啟動',
    scheduled: st.waiter_state === 'alive' ? `已排程，${st.scheduled_for ? new Date(st.scheduled_for).toLocaleString() : '到時'}自動開始（等待程序在跑，對話關掉也照常）`
      : st.waiter_state === 'unknown' ? '已排程，但無法確認等待程序還在不在'
      : '已排程，但等待程序已不在（電腦重開、登出或被結束），不會自動開始；要做請重新排程',
    running: runningDesc,
    done: '已完成，檢查器確認完成條件達成（goal_status met:true）',
    unverified: '引擎正常結束，但檢查器沒有留下達成判定——不能當作已達成，請看 result_text 與帳本自行核對',
    impossible: '檢查器判定條件不可能達成而放行結束（條件寫錯或環境不允許），未達成',
    failed: st.goal_error ? `引擎拒收目標：${st.goal_error}` : '已結束但失敗（看 result.json 的 error / terminal_reason / result_text）',
    stopped: st.alive_state === 'alive' ? '狀態是 stopped 但子程序仍在跑（上次沒殺乾淨或被 --force 誤收）——用 --stop 再殺一次' : '被 --stop 終止',
    needs_user: st.alive_state === 'alive' ? '等你處理，但子程序仍在跑（沒殺乾淨）——用 --stop 再殺一次' : `等你處理：${st.needs_user_note || '剩下的事要你本人做'}${st.needs_user_reason ? `；檢查器說還缺：${st.needs_user_reason.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`,
    timeout: st.alive_state === 'alive' ? '超過 engine.maxMinutes 時限，runner 已嘗試終止但子程序仍在——用 --stop 再殺一次' : '超過 engine.maxMinutes 時限，被 runner 終止',
    budget: '花費達到 engine.maxBudgetUsd 引擎自行停止，條件未達成（要續做請重新準備、可調高預算）',
    unknown: 'stream.jsonl 不在，結果無從判定（看子程序 transcript）',
    spawn_failed: '子程序起不來（看 stderr.txt / meta.json 的 error）'
  }[st.status] || `狀態 ${st.status}`;
  const parts = [state];
  if (st.status === 'running' && !st.goal_set && st.assistant_messages === 0) parts.push('引擎尚未回第一則（剛啟動或還在載入）');
  if (st.num_turns != null) parts.push(`共 ${st.num_turns} 回合`);
  else if (st.assistant_messages) parts.push(`目前 ${st.assistant_messages} 則回覆`);
  parts.push(st.continuations ? `被檢查器擋停要求繼續 ${st.continuations} 次` : '尚未被擋停過');
  if (st.compactions) parts.push(`上下文壓縮 ${st.compactions} 次、錨定注回 ${st.anchor_injections} 次`);
  if (st.last_tool) parts.push(`最後一個動作：${st.last_tool}`);
  if (st.last_text) parts.push(`最後一句：「${st.last_text.replace(/\s+/g, ' ').slice(0, 160)}${st.last_text.length > 160 ? '…' : ''}」`);
  return parts.join('；') + '。';
}

/** 列出 runs 目錄裡所有 run 的摘要（meta 為準，pid 探活） */
const FINISHED_STATUSES = ['done', 'failed', 'stopped', 'spawn_failed', 'timeout', 'budget', 'unknown', 'impossible', 'unverified', 'needs_user'];

function listRuns() {
  let names = []; try { names = fs.readdirSync(RUNS_DIR); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    const rd = path.join(RUNS_DIR, n);
    let dirMtime = null, isDir = false; try { const st = fs.statSync(rd); dirMtime = st.mtime.toISOString(); isDir = st.isDirectory(); } catch (_) {}
    if (!isDir || !/^\d{14}-[a-z]+-[0-9a-z]{4}$/.test(n)) { out.push({ runDir: rd, runId: n, status: 'foreign', alive: false, alive_state: 'dead', foreign: true, dirMtime }); continue; }   // 不是 run 目錄的東西：列出但 prune 不碰
    let meta; try { meta = JSON.parse(fs.readFileSync(path.join(rd, 'meta.json'), 'utf8')); } catch (_) { out.push({ runDir: rd, runId: n, status: 'broken', alive: false, alive_state: 'dead', broken: true, dirMtime }); continue; }
    // 只有 running 才需要探活（探身分要起 PowerShell，避免對每個歷史 run 都做）
    // running／timeout／stopped 都要探活：timeout 殺不死、stopped 被 --force 誤收，引擎可能還在跑（探身分要起 PowerShell，其餘狀態不做）
    const probe = meta.status === 'running' || (['timeout', 'stopped', 'needs_user'].includes(meta.status) && meta.pidStart);   // 舊版 meta 沒身分：stopped/timeout 不探活（pid 重用會把無關程序當引擎）
    const state = meta.status === 'scheduled' ? waitState(meta) : probe && meta.pid ? aliveState(meta) : 'dead';
    out.push({ runDir: rd, runId: meta.runId || n, skill: meta.skill, status: meta.status, cwd: meta.cwd || null, pid: meta.pid || null, alive: state === 'alive', alive_state: state, createdAt: meta.createdAt || null, scheduledFor: meta.scheduledFor || null, startedAt: meta.startedAt || null, endedAt: meta.endedAt || meta.stoppedAt || null, pluginVersion: meta.pluginVersion || null, condition: typeof meta.condition === 'string' ? meta.condition.slice(0, 120) : null, parentSessionId: meta.parentSessionId || null, dirMtime });
  }
  return out;
}

/** 同一棵工作樹（相同、祖先或子孫目錄）是否已有活著的 run——兩個引擎在同一棵樹裡會互相改檔、搶測試 */
function findActiveRunsIn(cwd) {
  const norm = (p) => path.resolve(String(p || '')).toLowerCase().replace(/[\\/]+$/, '');
  const a = norm(cwd);
  const overlaps = (b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
  return listRuns().filter((r) => r.alive && r.cwd && overlaps(norm(r.cwd)));
}

/**
 * 安全清理。可刪的只有這四類，且都要「最後一次活動」超過 keepHours 小時：
 *   a. 已結束（FINISHED_STATUSES）且程序不在
 *   b. status=running 但 pid 已死或被重用（runner 被殺／關機留下的殘骸）——這類永遠不會自己變成 done
 *   c. prepared 但從未啟動（skill 準備後沒執行 run_command）
 *   d. 沒有 meta.json 的壞目錄
 * 活著的、探測不明（unknown）的一律不碰。單一目錄刪不掉（EBUSY 等）不中斷，記進 failed 繼續。
 * 這是唯一被允許的清理方式——2026-09-12 曾因人手 rm 整個 runs 目錄，把另一個 session 正在跑的 run 一起刪掉。
 */
function pruneRuns({ keepHours = 24, dryRun = false } = {}) {
  const now = Date.now();
  const removed = [], kept = [], failed = [];
  const olderThan = (iso) => iso ? (now - Date.parse(iso)) > keepHours * 3600 * 1000 : false;
  // run id 開頭 14 位就是建立時間（本機時間）：壞目錄／刪到一半的殘骸沒有 meta 可看，用它判年齡，不用 dirMtime（刪一半會把 mtime 刷新）
  const idTime = (runId) => { const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/.exec(runId || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString() : null; };
  for (const r of listRuns()) {
    let kind = null, reason = null;
    if (r.foreign) reason = '不是 run 目錄（名稱不符 <14位時間戳>-<skill>-<4位>），不碰';
    else if (r.broken) { if (olderThan(idTime(r.runId) || r.dirMtime)) kind = 'broken'; else reason = '壞目錄但未滿保留時數'; }
    else if (r.alive_state === 'alive') reason = '程序仍在';
    else if (r.alive_state === 'unknown') reason = '無法確認程序狀態，不碰';
    else if (FINISHED_STATUSES.includes(r.status)) { if (olderThan(r.endedAt || r.dirMtime)) kind = 'finished'; else reason = '結束未滿保留時數'; }
    else if (r.status === 'running') { if (olderThan(r.dirMtime)) kind = 'stale-running'; else reason = 'running 但程序不在；未滿保留時數（可能剛被殺）'; }
    else if (r.status === 'prepared' || r.status === 'scheduled') {   // (scheduled here: its waiting process is gone - never started)
      // delaylocal 排程的 run 在 quota 重置後才會被 --run（可能等 5 小時以上）：以預計 fire 時間（scheduledFor）為起算點，沒有就用 createdAt
      const created = r.createdAt || r.dirMtime;
      const since = r.scheduledFor && Date.parse(r.scheduledFor) > Date.parse(created || 0) ? r.scheduledFor
        : (r.skill === 'delaylocal' && created ? new Date(Date.parse(created) + 6 * 3600e3).toISOString() : created);   // 舊版 delaylocal meta 沒記 fire 時間：quota 週期 5h＋緩衝，保守給 6h
      if (olderThan(since)) kind = 'never-started'; else reason = r.scheduledFor ? `${r.status}，預計 ${r.scheduledFor} 啟動，未滿保留時數` : 'prepared 未滿保留時數（可能等著被 --run）';
    }
    else reason = `未知狀態 ${r.status}`;
    if (!kind) { kept.push({ runId: r.runId, status: r.status, alive_state: r.alive_state, reason }); continue; }
    if (!dryRun) {
      try { fs.rmSync(r.runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
      catch (e) { failed.push({ runId: r.runId, kind, error: `${e.code || ''} ${e.message}`.trim() }); continue; }
    }
    removed.push({ runId: r.runId, kind });
  }
  return { ok: failed.length === 0, dry_run: dryRun, keep_hours: keepHours, removed, kept, failed, plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT };
}

/** 讀一個 run 的即時狀態（不阻塞）。同時寫一份 status.json 到 run 目錄——終端機是 cp950 時中文會糊掉，可改用 Read 讀檔 */
function runStatus(runDir) {
  const meta = readMeta(runDir);
  const streamPath = path.join(runDir, 'stream.jsonl');
  const s = summarizeStream(streamPath);
  const la = lastActivity(streamPath);
  let progress = ''; try { progress = fs.readFileSync(path.join(runDir, 'progress.md'), 'utf8'); } catch (_) {}
  const probe = meta.status === 'running' || (['timeout', 'stopped', 'needs_user'].includes(meta.status) && meta.pidStart);
  // (scheduled: alive is its waiting process - what reads alive sees one that will still start)
  const state = meta.status === 'scheduled' ? waitState(meta) : probe && meta.pid ? aliveState(meta) : 'dead';
  const st = {
    ok: true, run_dir: runDir, run_id: meta.runId, skill: meta.skill, status: meta.status, plugin_version: pluginVersion(), plugin_root: PLUGIN_ROOT, run_plugin_version: meta.pluginVersion || null,
    pid: meta.pid || null, alive: state === 'alive', alive_state: state, started_at: meta.startedAt || null, ended_at: meta.endedAt || null,
    goal_set: s.goal_set, goal_error: s.goal_error, goal_verdict: meta.goalVerdict || null, needs_user_by: meta.needsUserBy || null, needs_user_note: meta.needsUserNote || null, needs_user_reason: meta.needsUserReason || null, stream_missing: s.stream_missing,
    continuations: s.continuations, compactions: s.compactions, anchor_injections: s.anchor_injections,
    num_turns: s.num_turns, assistant_messages: la.assistant_messages, total_cost_usd: s.total_cost_usd,
    last_event_at: la.last_event_at, last_tool: la.last_tool, last_text: la.last_text,
    progress_md: progress,
    scheduled_for: meta.scheduledFor || null, waiter_pid: meta.waiterPid || null, waiter_state: meta.status === 'scheduled' ? waitState(meta) : null,
    parent_session_id: meta.parentSessionId || null, reported_by: (reportInfo(runDir) || {}).by || null,
    status_path: path.join(runDir, 'status.json')
  };
  st.summary_zh = describeStatus(st);
  try { fs.writeFileSync(st.status_path, JSON.stringify(st, null, 2) + '\n'); } catch (_) {}
  return st;
}

// ── 獨立啟動與回報 ──────────────────────────────────────────────────────────────
// 為什麼：舊做法是主 session 用背景 Bash 跑 --run，引擎就成了那個 Bash 的子程序——背景 Bash 最長 2 小時（逾時連引擎一起殺），
// 主 session 被關掉也一起死（2026-11-26 一個 run 跑到 2 小時被砍）。現在 --start 把 runner 起成獨立程序（detached、啟動者立刻結束），
// 主 session 只用 --wait 等結果；等待被殺了引擎照跑。
// 回報只做一次，三方搶同一個標記檔 reported.json（O_EXCL 建檔，搶到的才回報）：
//   1. 還在等的對話（--wait）                    — 引擎一結束就接走
//   2. 看板（goal.js --pending / --claim）          — 對話已不在等：看板把結果送回起它的那個對話
//   3. 原對話的 hook（hooks/pending-report.js）    — 看板也沒開：你下次在那個對話打字時補上
// 等待中的對話每輪寫 waiting.json（心跳）；心跳 WAIT_FRESH_MS 內的 run 只留給它，別人不搶（兩輪等待之間的空檔也算在內）。
const REPORT_FILE = 'reported.json';
const WAIT_FILE = 'waiting.json';
const WAIT_FRESH_MS = 5 * 60 * 1000;
const REPORT_GRACE_MS = 60 * 1000;          // 結束後先留一分鐘：等 result.json 落檔、讓剛好在兩輪之間的等待接回去
const REPORT_MAX_AGE_MS = 7 * 86400 * 1000; // 超過 7 天還沒人接的不再補報（多半是那個對話早就不用了）

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }
function reportInfo(runDir) { return readJson(path.join(runDir, REPORT_FILE)); }

/** 搶回報權：建檔成功（O_EXCL）才算搶到；已有人搶走回 { ok:false, already } */
function claimReport(runDir, by) {
  const p = path.join(runDir, REPORT_FILE);
  let fd;
  try { fd = fs.openSync(p, 'wx'); }
  catch (e) { return e.code === 'EEXIST' ? { ok: false, already: reportInfo(runDir) || { by: 'unknown' } } : { ok: false, error: `${e.code || ''} ${e.message}`.trim() }; }
  try { fs.writeSync(fd, JSON.stringify({ by: String(by || 'unknown'), at: new Date().toISOString(), pid: process.pid }) + '\n'); } finally { fs.closeSync(fd); }
  return { ok: true, by: String(by || 'unknown') };
}
/** 放回回報權：只放自己搶到的（by 相同）——送不出去時讓下一方（hook）還能補報 */
function releaseReport(runDir, by) {
  const cur = reportInfo(runDir);
  if (!cur || cur.by !== String(by)) return { ok: false, error: cur ? `回報權在 ${cur.by} 手上，不是 ${by}` : '沒有人搶過' };
  try { fs.unlinkSync(path.join(runDir, REPORT_FILE)); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
}
/** 這個 run 現在該不該由「等待以外」的人補報：已結束、沒人搶、沒有新鮮的等待心跳、結束超過 REPORT_GRACE_MS、未滿 7 天 */
function reportDue(runDir, meta, now = Date.now()) {
  if (!meta || !FINISHED_STATUSES.includes(meta.status)) return false;
  if (fs.existsSync(path.join(runDir, REPORT_FILE))) return false;
  const ended = Date.parse(meta.endedAt || meta.stoppedAt || 0);
  if (!Number.isFinite(ended) || now - ended < REPORT_GRACE_MS || now - ended > REPORT_MAX_AGE_MS) return false;
  const w = readJson(path.join(runDir, WAIT_FILE));
  if (w && now - Date.parse(w.at || 0) < WAIT_FRESH_MS) return false;
  return true;
}
/** 所有該補報的 run（可只看某個對話起的）。只讀 meta、不探程序，夠快給每次打字的 hook 用 */
function pendingReports({ sessionId = null, now = Date.now() } = {}) {
  let names = []; try { names = fs.readdirSync(RUNS_DIR); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    if (!/^\d{14}-[a-z]+-[0-9a-z]{4}$/.test(n)) continue;
    const rd = path.join(RUNS_DIR, n);
    const meta = readJson(path.join(rd, 'meta.json'));
    if (!meta || !meta.parentSessionId) continue;          // 0.8.0 以前準備的、或不是從對話起的（看板排程）：沒有可送回的對話
    if (sessionId && meta.parentSessionId !== sessionId) continue;
    if (!reportDue(rd, meta, now)) continue;
    out.push({ runDir: rd, runId: meta.runId || n, skill: meta.skill, status: meta.status, endedAt: meta.endedAt || meta.stoppedAt || null, parentSessionId: meta.parentSessionId, parentCwd: meta.parentCwd || meta.cwd || null, condition: typeof meta.condition === 'string' ? meta.condition.slice(0, 200) : null });
  }
  return out;
}

const STATUS_WORD = { done: '達成', unverified: '結束了，但檢查器沒有留下達成判定（不能當作已達成）', impossible: '檢查器判定條件不可能達成', failed: '失敗', stopped: '被停止', needs_user: '卡住了，多半剩下的要使用者本人處理（已停止，不再耗用額度）', timeout: '超過時限被終止', budget: '花費到上限停止', unknown: '結果無從判定', spawn_failed: '沒有啟動成功' };
/** 補報時送進原對話的那段話（看板與 hook 共用同一段，主 session 照 SKILL 的回報節處理） */
function reportMessage(p) {
  const tool = path.join(PLUGIN_ROOT, 'skills', 'goal', 'goal.js');
  return `【goal2 跑完了】這個對話先前啟動的 goal2（${p.skill || 'goal'}，run ${p.runId}）在沒有人等的時候結束了：${STATUS_WORD[p.status] || p.status}。` +
    (p.condition ? `完成條件：「${p.condition}」。` : '') +
    `\n請先回報它：讀 ${path.join(p.runDir, 'result.json')}（或跑 node "${tool}" --status "${p.runDir}"），照 goal2 goal skill「回報」那節的格式向使用者說明結果；回報權已由這則訊息接下，不必再 --wait。`;
}

/** 起 runner 成獨立程序（不是呼叫者的子程序樹的一部分：啟動者結束後它的父程序就不在了），等它把 meta 標成 running 才回 */
async function startDetached(runDir, script, { waitMs = 20000 } = {}) {
  const meta = readMeta(runDir);
  if (meta.status !== 'prepared') return { ok: false, error: `這個 run 已啟動過（status=${meta.status}），不能再啟動；要看進度用 --status、要等結果用 --wait`, run_dir: runDir, status: meta.status };
  const logPath = path.join(runDir, 'runner.log');
  const logFd = fs.openSync(logPath, 'a');
  let child;
  try {
    // detached：Windows 是 DETACHED_PROCESS＋新程序群組、不進 libuv 的「父程序結束就殺」job；macOS／Linux 是 setsid。windowsHide：不跳視窗
    child = spawn(process.execPath, [script, '--run', runDir], { detached: true, stdio: ['ignore', logFd, logFd], windowsHide: true, cwd: RUNS_DIR, env: { ...process.env, GOAL2_DETACHED: '1' } });
  } catch (e) { fs.closeSync(logFd); return { ok: false, error: `起不了 runner：${e.message}`, run_dir: runDir }; }
  fs.closeSync(logFd);
  let exited = null;
  child.on('exit', (code) => { exited = code; });
  child.on('error', (e) => { exited = `error: ${e.message}`; });
  child.unref();
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    let m; try { m = readMeta(runDir); } catch (_) { continue; }
    // (scheduled by another runner started at the same moment: not this one's)
    if (m.status === 'scheduled' && m.waiterPid && m.waiterPid !== child.pid) return { ok: false, run_dir: runDir, runner_pid: child.pid, status: m.status, error: `已經有別的等待程序（pid ${m.waiterPid}）在排這個 run` };
    if (m.status !== 'prepared') return { ok: !['spawn_failed', 'failed'].includes(m.status), run_dir: runDir, runner_pid: child.pid, status: m.status, engine_pid: m.pid || null, runner_log: logPath };
    if (exited !== null) break;
  }
  let log = ''; try { log = fs.readFileSync(logPath, 'utf8').slice(-800); } catch (_) {}
  return { ok: false, run_dir: runDir, runner_pid: child.pid, error: exited !== null ? `runner 沒把 run 標成 scheduled 或 running 就結束了（${exited}）` : `${Math.round(waitMs / 1000)} 秒內 runner 沒把 run 標成 scheduled 或 running`, runner_log: logPath, runner_log_tail: log };
}

/**
 * 等一個 run 結束（主 session 用背景 Bash 跑）。最多等 minutes 分鐘：
 *   結束 → 搶回報權，回 result.json 的內容（mode: 'ran'；report: 'yours' 才要回報，'already' 表示別人已送進來）
 *   還在跑 → 回 mode: 'waiting'，主 session 回一句「還在跑」後立刻再等（背景 Bash 最長 2 小時，所以預設 100 分鐘一輪）
 *   runner 與引擎都不在、狀態卻還是 running → mode: 'lost'
 */
async function waitRun(runDir, { minutes = 100, pollMs = 5000 } = {}) {
  const deadline = Date.now() + minutes * 60000;
  const hb = path.join(runDir, WAIT_FILE);
  const beat = () => { try { fs.writeFileSync(hb, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), sessionId: process.env.CLAUDE_CODE_SESSION_ID || null }) + '\n'); } catch (_) {} };
  let lastProbe = Date.now();
  for (;;) {
    let meta; try { meta = readMeta(runDir); } catch (e) { return { ok: false, mode: 'wait', error: e.message, run_dir: runDir }; }
    beat();
    if (FINISHED_STATUSES.includes(meta.status)) {
      // runner 先寫終態 meta、緊接著寫 result.json；--stop 收殘骸的路徑則永遠不會有 result.json：最多等 30 秒
      const resPath = path.join(runDir, 'result.json');
      for (let i = 0; i < 60 && !fs.existsSync(resPath); i++) await new Promise((r) => setTimeout(r, 500));
      const res = readJson(resPath) || { ...runStatus(runDir), result_missing: true };
      const c = claimReport(runDir, `wait:${process.env.CLAUDE_CODE_SESSION_ID || process.pid}`);
      return { ...res, mode: 'ran', run_dir: runDir, report: c.ok ? 'yours' : 'already', already_reported_by: c.ok ? undefined : (c.already && c.already.by) || c.error, report_note: c.ok ? '由你回報' : `已由 ${(c.already && c.already.by) || '別人'} 接手回報（例如看板已把結果送進對話），不要重複回報` };
    }
    // 每分鐘探一次活：引擎不在、runner 也不在，狀態卻停在 running → 不會有人收尾了
    if (meta.status === 'scheduled' && Date.now() - lastProbe > 60000) {
      lastProbe = Date.now();
      if (['dead', 'stale'].includes(waitState(meta))) return { ok: false, mode: 'lost', run_dir: runDir, run_id: meta.runId, status: meta.status, error: '排程的等待程序已不在（電腦重開、登出或被結束），引擎不會自動開始；要做請重新排程' };
    }
    if (meta.status === 'running' && Date.now() - lastProbe > 60000) {
      lastProbe = Date.now();
      const engine = meta.pid ? aliveState(meta) : 'dead';
      let runner = false; if (meta.runnerPid) { try { process.kill(meta.runnerPid, 0); runner = true; } catch (e) { runner = e.code === 'EPERM'; } }
      if (engine === 'dead' && !runner && meta.pid) return { ok: false, mode: 'lost', run_dir: runDir, run_id: meta.runId, status: meta.status, error: '引擎與 runner 都已不在，但狀態還是 running（電腦重開或程序被殺）。用 --stop 收掉狀態；結果看子程序 transcript' };
    }
    if (Date.now() >= deadline) {
      const st = runStatus(runDir);
      return { ok: true, mode: 'waiting', still_running: true, run_dir: runDir, run_id: meta.runId, status: meta.status, summary_zh: st.summary_zh, started_at: meta.startedAt || null, waited_minutes: minutes };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** 準備 run 時記下「是哪個對話起的」：session id 與那個對話的工作目錄（看板要用它把對話重新開起來） */
function parentSession() {
  const sid = process.env.CLAUDE_CODE_SESSION_ID || null;
  if (!sid) return { parentSessionId: null, parentCwd: null };
  let cwd = null;
  try {
    const dir = path.join(os.homedir(), '.claude', 'sessions');
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith('.json')) continue;
      const r = readJson(path.join(dir, n));
      if (r && r.sessionId === sid && r.cwd) { cwd = r.cwd; break; }
    }
  } catch (_) {}
  const parentCwd = cwd || process.env.CLAUDE_PROJECT_DIR || null;
  return { parentSessionId: sid, parentCwd, parentModel: sessionModel(sid, parentCwd) };
}

/**
 * 某個對話目前用的模型：讀它 transcript 尾端，取最後一則回覆紀錄的 message.model（跳過 <synthetic> 這類系統產生的）。
 * 只讀最後 4MB（長對話的 transcript 可能上百 MB）；被切半的第一行 parse 失敗就略過。讀不到回 null。
 */
function sessionModel(sessionId, cwd) {
  const p = findChildTranscript(cwd, sessionId);
  if (!p) return null;
  try {
    const size = fs.statSync(p).size;
    const len = Math.min(size, 4 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(p, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"assistant"')) continue;
      let o; try { o = JSON.parse(lines[i]); } catch (_) { continue; }
      const m = o && o.type === 'assistant' && o.message && o.message.model;
      if (typeof m === 'string' && m.trim() && !m.startsWith('<')) return m;
    }
  } catch (_) {}
  return null;
}

/** --model 的值：別名（opus／sonnet／haiku）或完整模型 id（claude-sonnet-5-5、可帶 [1m]）；擋掉空白、引號、shell 字元 */
function validModelName(v) { return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]{0,99}$/.test(v); }

/** 沒帶 --model 時 claude -p 會用的預設：依序看 專案本機層 → 專案層 → 使用者層 settings.json 的 model（只為了說明，不影響參數） */
function defaultModelSetting(cwd) {
  const layers = [];
  if (cwd) layers.push([path.join(cwd, '.claude', 'settings.local.json'), '專案本機層'], [path.join(cwd, '.claude', 'settings.json'), '專案層']);
  layers.push([path.join(os.homedir(), '.claude', 'settings.json'), '使用者層']);
  for (const [p, label] of layers) {
    const j = readJson(p);
    if (j && typeof j.model === 'string' && j.model.trim()) return { model: j.model.trim(), layer: label, path: p };
  }
  return null;
}

/**
 * 決定引擎用哪個模型（0.10.0 起）：
 *   1. propose 時採納的模型（goal.js／delaylocal.js 的 --model，記進 meta.proposedModel）→ 這一輪明確選的
 *      （設定檔已固定模型時，SKILL 規定只有使用者在對話裡明講這輪要換才帶 --model）
 *   2. 設定檔 engine.model 有寫 → 用它
 *   3. 起它的對話的模型（準備 run 時記進 meta.parentModel）→ 跟著對話
 *   4. 都沒有 → 不帶 --model，用這台電腦的預設（說明用：ANTHROPIC_MODEL 或 settings.json 的 model）
 * @returns {{ model: string|null, source: 'proposed'|'config'|'parent-session'|'default', pass: boolean, notice_zh: string }}
 *   pass = 是否真的帶 --model；notice_zh = 啟動前要跟使用者說的那一句
 */
function resolveEngineModel(engine, { proposedModel = null, proposedReason = null, parentModel = null, cwd = null } = {}) {
  if (proposedModel) return { model: proposedModel, source: 'proposed', pass: true, notice_zh: `這輪引擎會用 ${proposedModel}（提出完成條件時採納的建議${proposedReason ? '：' + proposedReason : ''}）。` };
  if (engine && engine.model) return { model: engine.model, source: 'config', pass: true, notice_zh: `這輪引擎會用 ${engine.model}（設定檔 ~/.claude/goal2/config.json 的 engine.model 指定）。` };
  if (parentModel) return { model: parentModel, source: 'parent-session', pass: true, notice_zh: `這輪引擎會用 ${parentModel}（跟著起它的這個對話）。` };
  if (process.env.ANTHROPIC_MODEL) return { model: process.env.ANTHROPIC_MODEL, source: 'default', pass: false, notice_zh: `這輪引擎會用這台電腦的預設模型 ${process.env.ANTHROPIC_MODEL}（環境變數 ANTHROPIC_MODEL；讀不到起它的對話用什麼模型）。` };
  const d = defaultModelSetting(cwd);
  if (d) return { model: d.model, source: 'default', pass: false, notice_zh: `這輪引擎會用這台電腦的預設模型 ${d.model}（${d.layer} settings.json 的 model；讀不到起它的對話用什麼模型）。` };
  return { model: null, source: 'default', pass: false, notice_zh: '這輪引擎會用 Claude Code 內建的預設模型（設定裡沒指定、也讀不到起它的對話用什麼模型）。' };
}

/** 偵測 wtf plugin（重講紀律）：找 plugin cache 裡最新版的 skills/wtf，回 SKILL.md 路徑與 terminalWidth */
function detectWtf() {
  const base = path.join(os.homedir(), '.claude', 'plugins', 'cache');
  let best = null;
  let bestWithWidth = null; // 版本最高、且自己資料夾裡有寬度的那份（wtf 0.17.x 以前的存法）
  try {
    for (const mp of fs.readdirSync(base)) {
      const wtfDir = path.join(base, mp, 'wtf');
      if (!fs.existsSync(wtfDir)) continue;
      for (const ver of fs.readdirSync(wtfDir)) {
        const skill = path.join(wtfDir, ver, 'skills', 'wtf', 'SKILL.md');
        const cfg = path.join(wtfDir, ver, 'skills', 'wtf', 'config.json');
        if (!fs.existsSync(skill)) continue;
        let width = null;
        try { width = JSON.parse(fs.readFileSync(cfg, 'utf8')).terminalWidth ?? null; } catch (_) {}
        const cand = { installed: true, version: ver, skill_md: skill, config_json: fs.existsSync(cfg) ? cfg : null, terminal_width: width };
        if (!best || ver.localeCompare(best.version, undefined, { numeric: true }) > 0) best = cand;
        if (typeof width === 'number' && width > 0 &&
            (!bestWithWidth || ver.localeCompare(bestWithWidth.version, undefined, { numeric: true }) > 0)) bestWithWidth = cand;
      }
    }
  } catch (_) {}
  // wtf 0.18.0 起寬度改存使用者層（升版不再清空）；有值就以它為準，
  // 沒有就退回舊版資料夾裡最近一次填過的值（與 wtf 的 width.js 搬遷規則相同）
  if (best) {
    const userCfg = path.join(os.homedir(), '.claude', 'wtf', 'config.json');
    let w = null;
    try { w = JSON.parse(fs.readFileSync(userCfg, 'utf8')).terminalWidth; } catch (_) {}
    if (typeof w === 'number' && w > 0) { best.terminal_width = w; best.config_json = userCfg; }
    else if (!(typeof best.terminal_width === 'number' && best.terminal_width > 0) && bestWithWidth) {
      best.terminal_width = bestWithWidth.terminal_width; best.config_json = bestWithWidth.config_json;
    }
  }
  return best || { installed: false };
}

module.exports = { StallWatch, userActionHints, userActionWarning, STATE_FIRST, holdUntil, waitState, prepareRun, runEngine, stopRun, runStatus, listRuns, findActiveRunsIn, pruneRuns, summarizeStream, locateClaude, detectWtf, extractItems, extractContext, extractSection, selfSufficiency, inspectCwd, readMeta, writeMeta, buildAnchor, ledgerRules, pluginVersion, PLUGIN_ROOT, aliveState, procIdentity, findChildTranscript, goalVerdictFromTranscript, buildEngineArgs, describeStatus, FINISHED_STATUSES,
  claimReport, releaseReport, reportInfo, reportDue, pendingReports, reportMessage, startDetached, waitRun, parentSession, sessionModel, resolveEngineModel, validModelName, REPORT_FILE, WAIT_FILE, WAIT_FRESH_MS, REPORT_GRACE_MS };
