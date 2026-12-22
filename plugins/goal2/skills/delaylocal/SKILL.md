---
name: delaylocal
description: 當使用者要「把一段 prompt 排程到 5 小時 quota 重置之後自動在本機執行」時觸發。觸發詞：「/goal2:delaylocal」、「delaylocal」、「排程到 quota 之後」、「quota 重置後跑」、「延後到額度恢復再執行」、「等 5h 額度回來再跑」。要「現在就做、不等 quota」→ 用同 plugin 的 goal skill（/goal2:goal），不是本 skill。
---

# delaylocal — 排程 prompt 到 5h quota 重置後（工具化；goal2 plugin 的 delaylocal skill）

## 架構（薄 skill + 確定性工具）

確定性邏輯全在工具裡，skill 只負責「呼叫工具 → 拿結果 → 回報」（goal 模式工具自己起等待程序；只有 plain 模式才 CronCreate），不靠 AI 即興。

- `delaylocal.js`：算「帳號額度重置時間」（讀 cc-statusline >= 1.9.0 查到的 `~/.claude/cc-statusline/state/account-limits.json`：有 5 小時視窗等 5 小時的重置；**帳號沒有 5 小時視窗就改等 7 天額度**；7 天額度已用完時等兩者較晚的；沒裝或太舊的 cc-statusline 擋下並提示安裝，不退回讀 `rate-limit-snapshots.json`）。`CLAUDE_CODE_SESSION_ID` 用在 final_prompt 的 session 守衛與暫存報告檔名（缺了會拒絕）；額度是帳號層級，不看它。goal 模式（預設）：排程時就把引擎 prompt（只有 `/goal <條件>；已發 LINE` 加一句指向錨定區，≤3900 字）落到 `~/.claude/goal2/runs/<id>/prompt.txt`，任務全文、工作清單、報告格式、notify 指令全進同目錄 `anchor.md`（走系統提示，不受 /goal 的 4000 字元限制），**排程當下**工具就把 runner 起成獨立的等待程序（status `scheduled`），它睡到時間（每 30 秒對牆上時鐘，電腦睡醒立刻接著判斷）才起子程序 `claude -p "/goal …"` 跑官方引擎到達成——**不用 CronCreate**：cron 只活在對話的程式裡，看板對話閒置 15 分鐘就被結束、排程跟著消失（2026-11-28）。做完時看板或本 plugin 的 hook 把結果送回起它的對話。電腦重開、登出時等待程序就沒了（跟 cron 一樣），`--status`／`--wait` 會說「不會自動開始」。plain 模式：final_prompt 內建「session 守衛 + 無人值守文字紀律 + 任務 + LINE 通知」，不起子程序。
- **為什麼 goal 模式要繞子程序**：2.1.196 起 cron fire 的 prompt 不再解析 slash command，開頭 `/goal` 只是純文字（官方 scheduled-tasks 文件、GitHub #75837）；`claude -p "/goal …"` 是唯一入口（見 `../../lib/engine.js` 檔頭與 goal skill 的 SKILL.md）。
- `notify-line.js`：LINE push 通知工具（node https，處理中文 / emoji）。

> 本 skill 的 js（`delaylocal.js` / `notify-line.js`）與這份 `SKILL.md` **同目錄**。
> 執行時用「本 SKILL.md 所在目錄」組出 js 絕對路徑即可——user-level skill、symlink、plugin 安裝
> 三種情境都成立（不依賴 `CLAUDE_PLUGIN_ROOT` 是否存在）。
> `delaylocal.js` 另依賴 plugin 根層的 `../../lib/`（`goal-head.js`：/goal 第一行 4000 字元門檻；`cron-time.js`：cron 轉換與跨月警告；`config.js`：設定檔讀取；`engine.js`：子程序引擎；`quota.js`：額度重置時間），
> 與同 plugin 的 goal skill 共用。**須整個 plugin 一起安裝**，只複製 `skills/delaylocal/` 資料夾會找不到 lib（工具會明確報錯）。

## 前置設定（一次性，每台機器）

**需要 Node.js**（`delaylocal.js` 與 `notify-line.js` 皆為 node 腳本）：
- Windows：`winget install OpenJS.NodeJS` 或官網安裝包
- macOS：`brew install node`
- Linux：發行版套件管理器，或 nvm / nodenv

**skill 安裝（user-level symlink，三平台皆可）**：把 plugin 內的 skill 目錄連到 `~/.claude/skills/`：
- macOS / Linux：`ln -s <repo>/plugins/goal2/skills/delaylocal ~/.claude/skills/delaylocal`
- Windows（系統管理員 PowerShell）：`New-Item -ItemType SymbolicLink -Path $HOME\.claude\skills\delaylocal -Target <repo>\plugins\goal2\skills\delaylocal`
- 或三平台都可改用 `/plugin install goal2@fulin-plugins`（免手動 symlink，**建議**；觸發名為 `/goal2:delaylocal`）

（`delaylocal.js` / `notify-line.js` 以 `__dirname` 解析同目錄與 `../../lib`，Node 對 symlink 取真身路徑，所以 symlink、plugin 安裝、user-level 三情境都成立，不依賴執行平台。）

**必要**：cc-statusline 1.9.0 以上（額度資料由它查；沒裝或太舊會擋下並印安裝指令）。**先跑 `--show-config` 就看得到 `quota`**：`quota.ok` 是 false 時，propose 之前就把 `quota.message` 告訴使用者，不要問完一整輪才被擋。

**設定檔（選用）**：`~/.claude/goal2/config.json`（家目錄，重裝 plugin 不會被清掉；範本在 plugin 根層 `config.example.json`）。本 skill 用的欄位：`delaylocal.confirmTimeoutMinutes`（propose 後等使用者確認的逾時，**預設 10 分鐘**）、`delaylocal.bufferSeconds`（quota 重置後再等幾秒才 fire，**預設 900**，CLI 裸數字可臨時覆蓋）、`engine.permissionMode`（子程序權限模式，**預設 bypassPermissions**）、`engine.stopHookBlockCap`（引擎連續擋停上限，**預設 0＝做到達成為止**）、`engine.model`（預設 null＝跟著起它的對話的模型，0.10.0 起；**排程當下就記下**，之後切換對話模型不影響這輪）、`engine.autocompact`（子程序壓縮視窗，預設 auto；長任務可調大）、`engine.maxBudgetUsd`（子程序 `--max-budget-usd`，花到自停 `status: budget`，**預設 300**）、`engine.maxMinutes`（runner 時限，超過殺樹標 timeout，**預設 480**）。沒檔就用預設；檔案壞掉或欄位錯會直接報錯不靜默退回。`node "<skill_dir>/delaylocal.js" --show-config` 可看生效值與當下的 `confirm_timer_cron`。

LINE 通知為**選用**：**有設憑證就發、沒設就自動略過、完全不影響任務執行**。
要啟用通知再設定其一（憑證**不進 git**）：

- **環境變數（建議）**：設 `LINE_TOKEN`、`LINE_USER_ID`。plugin 安裝模式下 skill 目錄在 cache，重裝會被清掉，所以憑證放環境變數最穩。
- **或設定檔**：複製本 skill 目錄下的 `notify-line.config.example.json`
  成 `notify-line.config.json`（同目錄），填入你的 LINE Channel Access Token 與 userId。

沒設好的話，排程照常建立、任務照常無人值守執行；結束時 `notify-line.js` 只會印一行
`LINE SKIP …` 並以 exit 0 結束（不算失敗、不卡 goal）。

## 執行步驟

### 🧭 先看這張決策表（三選一，弱模型務必先分流再往下）

| 使用者的意圖 | 走哪條 | 關鍵動作 |
|--------------|--------|----------|
| 「直接排、別問」（趕 quota 視窗、明說不要問） | **fast-path**（下方⚡） | `--plain`，立刻排，唯一可停：args 為空 |
| 一般排程、要「做到完成」（預設） | **goal 模式** | 先 propose 完成條件 → 使用者確認 → `--goal` 排程 |
| 明確說「不要目標、就照文字跑」 | **plain 模式** | `--plain`，不要完成條件 |
| 要「現在就做、不等 quota」 | **不是本 skill** | 改用同 plugin 的 `goal` skill（`/goal2:goal`） |

> **兩層時間別混淆**（弱模型最常錯的點；完整表見 `../../references/goal-propose-flow.md` 第 5 節）：
> - **第 1 層＝任務何時開始**：quota 重置後（`delaylocal.js` 算出的 `target_local`）。goal 模式由工具起的**獨立等待程序**負責，不用 CronCreate；plain 模式才用 CronCreate（⚠️ `durable` 無效，job 只活在本 process，對話的程式結束就沒了）。
> - **第 2 層＝goal 模式的 propose 確認 timer**（預設 10 分鐘，設定檔 `delaylocal.confirmTimeoutMinutes` 可調）：只在 goal 模式、且你 propose 完成條件後才有，是「等使用者確認」的短 timer（`durable:false`），與第 1 層是**不同的 job**。
> - fast-path 與 plain 模式**沒有**第 2 層。只有 goal 模式才需要處理 propose timer。

### ⚡ 無條件直接排程（fast-path，最高優先）

當使用者意圖是「直接排、別問」時（觸發詞：「直接排程」、「無條件放進排程」、「quota 快滿了先排」、「不要 propose」、「不要問直接排」，或單純就是要你立刻把 args 排進去），**立刻用 `--plain` 模式排程**，並**嚴禁**：
- ❌ 用 AskUserQuestion 反問「要不要排 / 怎麼排 / 是不是真任務」
- ❌ 走 goal propose → 確認 → 確認 timer 流程
- ❌ 要求使用者補完成條件

直接執行：
1. Write 把 args 原文寫進唯一名暫存檔（命名規則同下方步驟 2）。
2. `node "<skill_dir>/delaylocal.js" --prompt-file <檔> --plain`（讓工具讀**真實** `CLAUDE_CODE_SESSION_ID`，勿自設假值）。
3. 用輸出的 cron + final_prompt 直接 `CronCreate({ recurring:false, durable:false })`。
4. 依步驟 5 格式回報。

> **唯一可停下的情況**：args 完全為空 → 請使用者補。其餘一律直接排，不問。
> ⚠️ 排程是時間敏感操作（quota 視窗），任何反問都在浪費使用者的視窗——這就是本 fast-path 存在的理由。

---

**（一般情況）預設為 goal 模式。** 先做下方「goal 模式排程流程」的 propose → 確認，拿到使用者確認的**完成條件**，
再走下列步驟（步驟 3 會以 `--goal-file <條件檔>` 帶入完成條件）。只有在這個任務實在無法定義可測量條件時，
才改用 `--plain` 文字模式（可跳過 propose、不需完成條件）。
> 若使用者要求「無條件直接排」，**上方 fast-path 優先**，跳過本 goal propose 流程。

### 1. 取得使用者要排的 prompt 原文
`/delaylocal <prompt>` 的 args。空 → 請使用者補，停止。

### 2. 把 prompt 寫進「唯一名稱」的暫存檔（避免 shell escape + 並發覆寫）
用 Write 把 prompt 原文寫到暫存檔。**檔名必須每次唯一**，禁止用固定檔名（多 session 並發、或同 session 多次排程會互相覆寫）。

檔名規則：`delaylocal-input-<14位時間戳>-<4位隨機>.txt`，放在**系統暫存目錄**（不要寫死使用者名，一律用該機器展開後的絕對路徑）：
- **Windows**：`%TEMP%`，通常 `C:\Users\<你的帳號>\AppData\Local\Temp\`
- **macOS**：`$TMPDIR`（通常 `/var/folders/.../T/`）或 `/tmp`
- **Linux**：`$TMPDIR` 或 `/tmp`

例如 Windows `%TEMP%\delaylocal-input-20260520213045-7f3a.txt`；macOS `$TMPDIR/delaylocal-input-20260520213045-7f3a.txt`

> 步驟 3、收尾的 `node "<skill_dir>/..."` 與 `cat "<path>" | node ...` 指令在 macOS / Linux 原生 shell（bash / zsh）即可執行；Windows 則在 git-bash 下執行（語法相同）。

> 此中繼檔在**排程準備成功後**才由 `delaylocal.js` 刪除；驗證失敗（缺 --goal、cwd 不存在、超長）會保留，補參數重跑即可。

### 3. 跑主工具拿 JSON
```bash
# <skill_dir> = 本 SKILL.md 所在目錄
# 預設 goal 模式：帶 --goal-file <條件檔>（使用者已確認的完成條件）
node "<skill_dir>/delaylocal.js" [bufferSeconds] --prompt-file <步驟2的唯一檔名> --goal-file <條件檔> --cwd "<專案根目錄>" [--model <模型> --model-reason "<理由>"]
# 條件先用 Write 寫進 delaylocal-cond-<時間戳>-<隨機>.txt 再以 --goal-file 傳（含引號／$／反引號／路徑時 --goal "<條件>" 會被 shell 改寫）；一句話純文字的條件才用 --goal "<條件>"
# 文字模式（少數無法定義可測量條件時）：改帶 --plain、省略 --goal
```
- **`--cwd` 必帶**（goal 模式），且要是 CLAUDE.md／自動記憶所在的專案根（不是子目錄）：輸出的 `cwd_inspection`／`warnings` 會告訴你子程序載得到哪些 CLAUDE.md、記憶、project-scope plugin；有警告就改傳祖先目錄。任務書同樣要有 `## 脈絡與約束` 節（對話裡已決定的事；沒有只警告）。不帶 `--cwd` 會退回 Bash 工具當下的 cwd，那會漂移。同一棵工作樹已有活著的 run 不會擋，JSON 的 `active_runs_in_tree` 會列出來，排程回報時一併提醒。**並行時路徑不重疊不代表沒干擾**（共用 DB／測試結果／dev server port／git 工作樹），任務書要寫明本 run 的範圍切分與「別的 run 可能同時在動什麼」。`--stop` 殺不到引擎內用 `&`／nohup 起、已脫離父子鏈的背景服務，停完提醒使用者查 port。
- `bufferSeconds` 預設 900（15 分），可在設定檔 `~/.claude/goal2/config.json` 的 `delaylocal.bufferSeconds` 改預設；要臨時不同緩衝就帶數字（例 `1800`=30 分，CLI 優先於設定檔）。輸出的 `buffer_source` 說明用了哪個（cli / config / default）。
- 準備成功後工具才刪 `--prompt-file`／`--goal-file`；失敗保留。未知旗標（例 `--cwdd`）直接報錯，不會靜默吃掉。
- 工具輸出 JSON：`{ ok, plugin_version, plugin_root, sessionId, snapshotKey, quota_window（five_hour｜seven_day）, quota_idle（true＝不用等）, quota_source, quota_limits_at, quota_limits_age_minutes, quota_warning, resets_at_local, target_local, cron, cron_warning, fire_in_minutes, buffer_seconds, buffer_source, confirm_timeout_minutes, confirm_timer_cron, confirm_timer_target_local, config_path, config_loaded, mode, run_dir, run_command, wait_command, stop_command, engine, engine_model, engine_model_source, model_notice_zh, engine_prompt, final_prompt, scheduled }`。goal 模式時 `run_dir` 已建好、`engine_prompt`（`/goal` 開頭）已落在裡面，`scheduled` 是起等待程序的結果（`{ ok, status: 'scheduled'｜'running', runner_pid, runner_log, error?, runner_log_tail? }`），`cron` 與 `final_prompt` 是 null；plain 模式 `run_dir`／`run_command`／`scheduled` 為 null，用 `cron`＋`final_prompt`。
- `ok:false` → 把 error 告訴使用者，停止。

### 4. 排程
- **goal 模式**：步驟 3 的工具已經把等待程序起好了（`JSON.scheduled.status` 是 `scheduled`，或額度早已重置、已經是 `running`）。**不要 CronCreate**、不要再跑 `run_command`。`JSON.ok:false`（等待程序起不來）→ 把 `error` 與 `JSON.scheduled.runner_log_tail` 告訴使用者，停止。
- **plain 模式**：用工具輸出的 cron + final_prompt 排程：
```
CronCreate({
  cron: <JSON.cron>,
  prompt: <JSON.final_prompt>,   // 守衛 + 紀律 + 任務 + LINE
  recurring: false,
  durable: false                 // durable 在目前版本無效，填 true 也是 session-only；誠實寫 false
})
```
**禁止**自己把 `/goal` 放進 cron 的 prompt——到點時它只是純文字，不會啟動引擎。

### 5. 回報使用者（只回報以下欄位，格式固定）
- goal 模式：`JSON.run_dir`、等待程序 pid（`JSON.scheduled.runner_pid`）；plain 模式：Cron Job ID
- 開始時間：`JSON.target_local`（約 `JSON.fire_in_minutes` 分鐘後）
- goal 模式：這輪用的模型，`JSON.model_notice_zh` 原文照講（例：「這輪引擎會用 claude-opus-5-5（跟著起它的這個對話）。」）
- **plain 模式若 `JSON.cron_warning` 非 null → 必須把它原文一併回報給使用者**（跨月/跨年時 cron 可能 fire 到非預期年份的警告；請使用者核對觸發時間是否為預期那天）。為 null 或 goal 模式則略過此行。
- quota 重置時間：`JSON.resets_at_local`、緩衝秒數；先看 `JSON.quota_idle`：true 時只講「不用等，緩衝時間後就跑」；不是的話，`JSON.quota_window` 是 `seven_day` 時要明講等的是 7 天額度、為什麼（沒有 5 小時額度，或 7 天額度已用完，照 `quota_warning`）、約 N 天後才會跑（`fire_in_minutes` 換算）；`JSON.quota_warning` 不是 null 就照實轉述
- **擋下時**（`ok:false`，錯誤訊息帶代碼）：`cc-statusline-missing`／`cc-statusline-too-old`＝把訊息裡的安裝／更新指令原文給使用者（這是使用者裁定：擋下並提示安裝，**不准**自己改去讀 `rate-limit-snapshots.json` 或猜一個時間排）；`no-limits`＝這個帳號沒有額度限制，沒有重置可等，建議改用 `goal` skill 立即跑；`limits-stale`（資料超過一天）／`limits-not-answered`＝這一輪回答結束後 cc-statusline 才會查，照訊息說明、請使用者再說一句就重跑一次；`limits-unreadable`＝格式不認得，把訊息裡的安裝／更新指令給使用者；`no-window`＝照訊息說明，請使用者稍後重試
- 綁定 session：`JSON.sessionId`；goal 模式另報 `JSON.run_dir`
- 提醒（純陳述事實，不加 offer）：
  - goal 模式：等待程序獨立於這個對話，對話關掉（含看板閒置 15 分鐘結束程式）也照常開始；電腦重開或登出就沒了。到點會另起子程序跑官方 /goal 引擎做到達成，做完由看板或下一次在這個對話打字時送回結果；完成 / 中止會嘗試發 LINE 總結（未設 LINE 憑證則自動略過、不影響任務）
  - plain 模式：cron 只活在本 Claude Code process，且 REPL idle 才 fire（`durable` 無效，關掉程式排程就沒了）；final prompt 內建 **session 守衛**
- 取消：goal 模式 `node "<skill_dir>/delaylocal.js" --stop <run_dir>`（JSON.stop_command）；plain 模式 `CronDelete <id>`

### 6. 等結果（goal 模式；選用）
1. 不用做任何事：做完時看板或本 plugin 的 hook 會把結果送回這個對話（細節見 goal skill 4c）。使用者要你守著等時，才用下一步。
2. 用 Bash、`run_in_background: true`、`timeout: 7200000` 執行 `wait_command`（`--wait <run_dir>`；排程中與執行中都會等）。等待一輪最多 100 分鐘：`mode:"waiting"` → 一句話講進度（`summary_zh`）後立刻再背景執行同一條；`mode:"lost"` → 回報 `error`；`mode:"ran"` 才是結束（`report:"already"` 表示別人已回報過，不要重複）。這個背景等待沒了（對話被關掉）也沒關係：結束時看板或本 plugin 的 hook 會把結果送回這個對話（細節見 goal skill 4c）。（「等待程序」在本 skill 專指排程的那個程序：它不在了，排程就不會自動開始，跟背景等待是兩回事。）
3. `mode:"ran"` 時讀 JSON：**`status` 與 `goal_verdict`**（`done`＝檢查器確認達成；`unverified`＝正常結束但沒有達成判定，**不可當作達成**，要明講；`needs_user`＝等使用者處理，第一句講要他做什麼；`impossible`／`failed`／`timeout`／`budget`／`unknown` 各照 goal skill 步驟 5 的說法講）、`continuations`、`compactions`／`anchor_injections`（壓縮次數與壓縮後錨定注回次數）、`num_turns`、`total_cost_usd`、`result_text`（引擎最後一則回覆＝報告全文，**原文保留**）、`run_dir`（`stream.jsonl` 可追查、`progress.md` 是進度帳本、`child_transcript` 是檢查器紀錄）。固定格式回報，不加提問或 offer。
4. `runs/` 目錄全機共用，**禁止整批 rm**；清理只能 `goal.js --prune`（見 goal skill；排程中的 run 等待程序在就不會被清，不在了以 meta 的 `scheduledFor` 起算）。排程中或進行中要終止：`node "<skill_dir>/delaylocal.js" --stop <run_dir>`（排程中：結束等待程序、引擎不起；進行中：先核對 pid 身分再殺整棵子程序樹、標 stopped；多個活著的 run 時先問停哪一個；`--stop`／`--status` 不需要 `CLAUDE_CODE_SESSION_ID`，使用者在自己的終端也能用）；要看進度：`--status <run_dir>`，回報時第一句直接用它的 `summary_zh`（狀態＋回合＋擋停次數＋壓縮次數＋最後動作＋最後一句，已是人話），再貼 `progress_md` 的已完成／剩餘；欄位對照見 goal skill 的 SKILL.md 4b。TaskStop 背景的等待不會停掉引擎（0.8.0 起引擎是獨立程序），要停一律 `--stop`。

**嚴禁**在回報結尾追加任何「建議 / 下一步 / 要不要我改用別的方式」之類的提問或 offer。
回報到「取消方式」就結束。

### goal 模式排程流程（propose →（確認 / 逾時自動採納）→ 排程）⚠️ 必守

goal 是**預設模式**。通用骨架（為什麼要 propose、可測量條件怎麼寫、timer 怎麼收斂、/goal 引擎契約）在 `../../references/goal-propose-flow.md`，**先讀第 2、3 節**。`delaylocal.js` 在「非 --plain 又沒給 --goal」時會直接報錯，提醒先 propose——**禁止未經 propose 就排任務**。

本 skill 的具體差異（對照 references 第 3 節的表）：

0. **事實層＋有效性前提實查＋grill**（同 goal skill 步驟 2a／2a-2／2b；quota 重置後跑、你不在場，2a-2 查不完的前提更不准留給引擎）：任務原文含對話指涉（「你掌握的」「這 N 個」「你的建議」）就先把項目逐條展開成任務書的 `## 項目清單`（`delaylocal.js` 對不自足的任務會拒絕）；再依 `goal.grill`（預設 true）一次問完：第一則就列完所有問題、附建議答案、依賴題標明條件（含「要使用者本人做的動作做到哪裡算完成」），沒有默默假設的決策才 propose。fast-path 與 plain 模式跳過這一步。
1. **propose 時**一併給：**建議模型＋理由**（同 goal skill 步驟 2d：設定檔固定就照設定檔、不建議別的；拿不準就跟著對話；採納後第 4 步帶 `--model <模型> --model-reason "<理由>"`）、完成條件（照 references 第 2 節，**極端**：等式與全稱，`= 0`／每一項，不用 `<`、`≤`、「大部分」；條件內含例外條款「例外清單內的項目不計」，例外限真 blocker＋證據＋原因，回報時逐項列出）、任務拆解、**緩衝秒數 / 預計 fire 時間**。
2. **確認 timer 的 cron 由工具算，不要心算**：先跑 `node "<skill_dir>/delaylocal.js" --show-config`，拿 `confirm_timer_cron`（= 現在 + 設定檔 `delaylocal.confirmTimeoutMinutes`，預設 10 分鐘，向上取整到整分）與 `confirm_timeout_minutes`。timer 的 prompt 是**文字指令**（不是任務本體）：`CronCreate({ cron: <confirm_timer_cron>, recurring:false, durable:false, prompt: "[delaylocal 逾時自動採納] 若使用者自此 propose 後尚未回覆，視為自動採納，直接完成排程。完成條件：<condition 全文>；任務：<task>；buffer：<秒>。請把條件寫進條件檔後跑 delaylocal.js --goal-file … --cwd … [--model <建議模型> --model-reason <理由>]（propose 有建議明確模型才帶；goal 模式它自己起等待程序，不要 CronCreate），照步驟 5 回報。" })`。**記下 timer 的 job id。**回報時把 `confirm_timeout_minutes` 講給使用者（「N 分鐘內沒回覆將自動採納」）。
3. **收斂**：使用者回覆 → 先 `CronDelete <timer id>` 再處理（同意 → 第 4 步；改 → 重 propose 並重排 timer）；逾時 → timer fire 自動採納，進第 4 步。
4. **排程任務**：把採納的完成條件寫進條件檔，跑 `delaylocal.js … --goal-file <條件檔> --cwd <專案根> [--model <模型> --model-reason "<理由>"]`（採納了明確模型才帶；`--plain` 不接受 `--model`）：工具準備好 run 目錄並當場起獨立的等待程序（到 quota 重置後才起引擎），照步驟 5 回報。確認 timer（CronCreate）與任務的等待程序是**兩回事**。

## 運作原理（why，不是執行步驟）

- **算哪個額度**：帳號層級，不分 session。額度資料來自 cc-statusline 在每次回答結束時向 Claude Code 查的結果（5 分鐘內不重複，約 2 秒、不花 token），不是各終端機 session 最後一次被告知的數字（那個會停在舊值）。`CLAUDE_CODE_SESSION_ID`（去 dash 取前 24 字元 = snapshot key）用來讓暫存報告檔名不重複，以及 session 守衛。
- **排到哪個 session 執行**：goal 模式不經 cron，等待程序到點自己起引擎，結果送回 meta 的 `parentSessionId`（起它的對話）。plain 模式的 cron 是 session-only（`durable` 無效），fire 時以 final prompt 第一步的 session 守衛保險 → 只有目標 session 執行。
- **無人值守（unattended）**：plain 模式的 final prompt 內建紀律——假設使用者不在線、不停下來問、持續執行直到無可執行項目、每次收尾前強制自問清單全「否」才可結束、只有真 blocker 才停。goal 模式則交給官方引擎的檢查器。
- **goal 引擎在子程序**：/goal 引擎契約（第一行必須是 `/goal`、4000 字元上限、達成後自動清除、本質是 Stop hook）見 `../../references/goal-propose-flow.md` 第 4 節。2.1.195 時 cron 送 `/goal` 曾能啟動引擎；**2.1.196 起不再解析**（GitHub #75837），所以現在分兩層：
  - **排程**（0.9.0 起）：準備完當場由工具 `--start` 起 runner；runner 先在 `holdUntil` 睡到時間（status `scheduled`），到點同一個程序接著起引擎。不經 cron，所以對話被關掉（看板閒置 15 分鐘結束程式）也照常。
  - **引擎 prompt**（排程時落在 `run_dir/prompt.txt`，由 runner（`--start` 起的獨立程序）交給 `claude -p`）：**第一行** = `/goal <完成條件>；並且已執行 notify-line.js 完成收尾通知（…）`——把「已收尾通知」**納入完成條件**：goal 達成後會自動清除、不接後續指示，唯有把這步寫進條件，引擎才會強迫做完才停（未設憑證時 notify-line.js 回 exit 0，同樣算達成、不卡）。⚠️ -p 路徑下 4000 字元上限算的是**整段 prompt**（2026-09-12 實測），所以任務、工作清單、報告格式一律在 anchor.md；條件本身超長時 `lib/goal-head.js` 把第一行換成指針句、全文放 anchor「完成條件全文」並要求引擎第一則回覆先貼出。工作清單（在 anchor）= ①開工先拆里程碑進帳本 ②執行任務 ③補帳本＋寫報告＋發 LINE。子程序沒有 session 守衛的問題（它就是為這個任務起的）。
  - **長任務防漂移**：`anchor.md`（條件＋任務＋帳本規則）進子程序系統提示、`progress.md` 帳本邊做邊更新、SessionStart(compact) hook 壓縮後注回——與 goal skill 同一套，細節見 goal skill 的 SKILL.md「運作原理」與 references 第 4 節。
- **為什麼 goal 要先 propose**：見 references 第 1 節。無法定義可測量條件的少數任務，才加 `--plain` 退回文字版紀律（不需條件、跳過 propose）。
- **LINE 通知（選用）**：goal 模式由引擎在收尾時呼叫 `notify-line.js`（寫在完成條件裡）；plain 模式由 final prompt 結尾呼叫。未設憑證則自動略過、不影響完成。

## 注意

- 額度檔 `account-limits.json` 的 `resets_at` 是絕對時間；`quota_limits_age_minutes` 超過 60 會附警告，仍可用；要看的額度沒在計時（或重置時間已過）而資料滿一天，會擋（`limits-stale`）。
- goal 模式不用 CronCreate（等待程序由工具起）；plain 模式只用 CronCreate 排程，不可用 SQL 偽造。
- LINE 憑證放本機 `notify-line.config.json` 或環境變數，**不進 git**（已被 .gitignore 排除）。
