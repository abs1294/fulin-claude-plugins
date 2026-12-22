# goal2 🎯

**把「想做的事」變成「可驗證的完成條件」，交給 Claude Code 的 goal 引擎做到達成為止——現在就做（`goal`），或排到 5 小時 quota 重置後無人值守做（`delaylocal`）。**

無人值守最大的風險是 AI 自以為做完就停了、其實漏了一半。goal 引擎解這個問題：不是讓 AI 自己覺得「差不多了」，而是先定一條**可測量的完成條件**（每回合用 Haiku 檢查器驗證），**做到達成為止**。關鍵在前一步：**你只給原始 prompt，由 Claude 幫你推導出完成條件、先 propose 給你過目**（逾時沒回覆就自動採納、不卡流程；逾時分鐘數可在設定檔調）。

> plugin 名叫 `goal2` 是為了避開 Claude Code 內建的 `/goal` 指令；兩個 skill 的觸發名是 `/goal2:goal` 與 `/goal2:delaylocal`。

## 兩個 skill

> **wtf 整合**：`goal` skill 的最終回報，若本機裝了 `wtf` plugin（重講紀律：一句話一件事、關係畫表、事實不漏），會套它的格式寫，寬度用 wtf 記的視窗寬。這是使用者授權的例外——wtf 本身禁止模型自行呼叫，這裡不呼叫它，只套規則。沒裝 wtf 時用固定欄位列點回報，並在結尾提示一行「想更精簡就 `/plugin install wtf@fulin-plugins`」。

| | `goal` | `delaylocal` |
|---|---|---|
| 一句話 | 定好完成條件，**現在**就讓引擎做到完成 | 定好完成條件，**quota 重置後**在本機無人值守做到完成 |
| 觸發 | `/goal2:goal <任務>`、「幫我定完成條件再跑」、「用 goal 引擎做到完成」 | `/goal2:delaylocal <任務>`、「排程到 quota 之後」、「等 5h 額度回來再跑」 |
| 引擎何時起 | 先把項目清單落檔（任務不自足會被拒）、grill 到沒有默默假設的決策（`goal.grill`），propose 印給你看完就直接起；想先確認可在設定檔開 timer | 5h quota 重置後 + 緩衝（預設 15 分），由排程當下起的獨立等待程序自己起（0.9.0 起不靠 cron）；確認逾時預設 10 分鐘 |
| 中途終止／看進度 | 說「停」→ `goal.js --stop`（核對 pid 身分後殺整棵子程序樹；多個 run 時先問停哪個）；`--status` 看帳本；`--list` 看全機所有 run | `delaylocal.js --stop`／`--status` 同上（不需 session id） |
| 達成怎麼判 | 讀子程序 transcript 的檢查器紀錄（`goal_verdict`：met／impossible／unverified／deferred／no_transcript）；`status: done` 只在 `met` 時。`deferred`＝引擎在背景任務還在跑時結束回合，/goal 檢查被延後而 -p 不會再叫醒它（背景 Bash 甚至直接被殺）——現在 `hooks/bg-guard.js`（Stop hook）會把這種結束擋回去等到背景任務完成，實測 block 一次後 `met` | 同左 |
| 煞車 | `engine.maxIdleChecks`（預設 3：連續未達成又沒有新動作 → `status: needs_user`，等你處理）、`engine.maxBudgetUsd`（預設 300 USD → `status: budget`）、`engine.maxMinutes`（預設 480）；能停它的只有這三個、引擎自己收尾與 `--stop`；**0.8.0 起關掉 Claude Code 不會停掉引擎**（`--start` 起的是獨立程序，實測對話結束、整棵 Claude 程序樹被殺後仍在跑），要停一律 `--stop` | 同左 |
| 並行 | 不擋；準備時列出同棵樹（含祖先／子孫目錄）活著的 run（`active_runs_in_tree`）提醒你。路徑不重疊仍會共用 DB／port／測試結果，任務書要寫範圍切分；`--stop` 殺不到 `&`／nohup 起的背景服務 | 同左 |
| 引擎在哪跑 | 子程序 `claude -p "/goal …"`（headless session），log 在 `~/.claude/goal2/runs/<id>/` | 同左，由等待程序到點啟動（對話關掉也照常；電腦重開、登出就沒了） |
| 設定 | `~/.claude/goal2/config.json` 的 `engine`、`goal` 區段 | 同檔的 `engine`、`delaylocal` 區段（`bufferSeconds` 也可用 CLI 裸數字臨時覆蓋） |
| cron | 只有確認逾時 timer（session-only） | 只有確認 timer（session-only）；任務由等待程序負責。plain 模式才有任務 cron（session-only，`durable` 無效） |
| 最終回報 | 本對話；本機有 wtf plugin 就套 wtf 的重講紀律寫；不發 LINE | 子程序寫報告檔並發 LINE（選用，未設憑證自動略過），主對話再讀 summary 回報 |
| 其他模式 | 無 | `--plain` 文字紀律模式、fast-path「直接排別問」 |

兩者共用 `references/goal-propose-flow.md`（propose 流程、可測量條件寫法、/goal 引擎契約、兩層時間）與 `lib/`（`engine.js` 子程序引擎、`goal-head.js` 4000 字元門檻、`cron-time.js`、`config.js`）。

## 典型情境

- 「這件事幫我定好驗收條件，然後做到完成再叫我」→ `goal`
- 「quota 快滿了，這個任務排到額度回來再自動跑」→ `delaylocal`
- 「排好就去睡，跑完用 LINE 通知我結果」→ `delaylocal`

## 執行流程（`/goal2:goal <任務>` 主線）

| 步 | 誰 | 做什麼 | 你看到什麼 |
|---|---|---|---|
| 0 | Claude | `goal.js --show-config` 讀設定（`goal.grill`、`confirmTimeoutMinutes`、`engine.*`），回報 `plugin_version`；安裝版落後 repo 就先提醒升級 | 版本一行 |
| 1 事實層 | Claude | 讀交接文件／回顧對話，把要做的項目**逐條展開**成任務書的 `## 項目清單`（編號、內容、驗收方式、來源檔:行）；不確定的標「待決」。另寫 `## 脈絡與約束`：對話裡已決定的事（決策、你的更正、禁止動作、套用過的記憶）——引擎有 CLAUDE.md／記憶／輸出風格／plugin，唯獨沒有這段對話。事實自己查（讀檔、派 sub-agent），**不問你** | 沒有對話，只有 Claude 在讀檔 |
| 2 grill | Claude↔你 | 把任務當設計樹走完，**第一則就把所有問題列完**，每題 ❓ 編號＋➡️ 建議答案，依賴題標明條件；只有回答帶出新分岔才問第二輪；固定含「哪些步驟要你本人做」；**問到沒有任何決策是默默假設的**。你說「直接跑／照建議」→ 立刻停，未答照建議。`goal.grill: false` 也跳過 | 通常一輪問答 |
| 3 propose | Claude | 寫**極端**完成條件：「`## 項目清單` 內未完成數 **= 0**（附算法）；例外清單內項目不計」＋例外條款（限真 blocker＋證據＋原因）＋禁止動作。印給你看 | 條件全文 |
| 4 準備 | Claude | 任務書寫 `goal-input-<ts>-<rnd>.txt`、條件寫 `goal-cond-…txt`，跑 `goal.js --prompt-file … --goal-file … --cwd <專案根>`。工具檢查：`/goal` prompt ≤3900、cwd 存在、**任務自足**（含對話指涉又無清單 → 拒絕，Claude 回去補清單）、`cwd_inspection`（子程序會載到哪些 CLAUDE.md／記憶／project-scope plugin；傳成子目錄會警告）、同棵樹活著的 run（只提醒） | 若被拒，你看到 Claude 自己補清單重跑 |
| 5 啟動 | Claude | `confirmTimeoutMinutes` = 0（預設）→ Bash 跑 `run_command`（`--start`，把引擎起成獨立程序、幾秒返回）→ 立刻背景跑 `wait_command`（`--wait`，最多 100 分鐘一輪，還在跑就再等）；等 10–15 秒 `--status` 看到 `goal_set:true` 才說「已啟動」（拒收會在幾秒內死掉，先講「在跑」會讓你白等） | 「已啟動」＋條件＋run_dir＋停法 |
| 6 引擎 | 子程序 | `claude -p "/goal <條件>；…"`，`--append-system-prompt-file anchor.md`（工作目錄、條件、項目清單、任務全文、工作清單、帳本規則，每回合重送、壓縮碰不到）、`--max-budget-usd`（預設 300）、runner 時限（預設 480 分）、`bypassPermissions`、擋停上限 0。工作清單：①拆里程碑進 `progress.md` ②執行 ③收尾寫簡短回報。每次它想停，`/goal` 檢查器對條件驗收，未達成推回去；壓縮後 hook 注回條件＋清單＋帳本 | 什麼都不用做 |
| 7 中途 | 你 | 「做到哪」→ `--status`：`summary_zh` 一句人話＋帳本已完成／剩餘。「停」→ 只有一個 run 直接 `--stop`（核對 pid 身分再殺樹）；多個活著的就問你停哪個 | 進度或已停 |
| 8 收尾 | runner | 讀子程序 transcript 最後一筆 `goal_status` → `goal_verdict`：`met`→`done`；只有 sentinel→`unverified`（**不算達成**）；`failed:true`→`impossible`；另有 `needs_user`（等你處理）／`timeout`／`budget`／`stopped`／`failed`／`unknown`。寫 `result.json`、meta | — |
| 9 回報 | Claude | 依 `status`／`goal_verdict` 講達成沒（`unverified` 明講不可當達成）、回合數、花費、`result_text` 原文（含例外清單）、run_dir；有 wtf 就套版面、事實不刪。結尾不加 offer | 最終報告 |

**可以停下來的點**：步 2 任何一輪你說「直接跑」；步 4 工具拒收（超長、cwd 不存在、不自足）；步 5 起跑後拒收；步 7 隨時 `--stop`；步 8 煞車（`engine.maxBudgetUsd`／`engine.maxMinutes`）。

**delaylocal 的差異**：步 0 多算帳號額度重置時間（資料來自 cc-statusline >= 1.9.0；沒有 5 小時視窗的帳號改等 7 天額度；沒裝或太舊就擋下並提示安裝）；步 2–3 同（fast-path「直接排別問」與 `--plain` 跳過 1–3）；步 3 條件尾巴多「已執行 notify-line.js」；步 4 的 `delaylocal.js` 建 run 目錄後當場起獨立的等待程序（status `scheduled`，睡到 quota 重置＋900 秒才起引擎），只有 10 分鐘確認 timer 是 CronCreate；步 5 不用做（要守著等才背景 `--wait`），結果做完由看板或 hook 送回；步 8 引擎收尾多寫報告檔＋發 LINE；步 9 同。排程中、等待程序還在的 run 不會被 prune；取消用 `--stop`。

**全程的他律**：`hooks/runs-guard.js`（PreToolUse）——任何裝了 goal2 的 session 對 `~/.claude/goal2/runs/` 的整批／萬用字元／迴圈式刪除、`--prune --keep-hours <2` 直接攔。`hooks/bg-guard.js`（Stop，只掛在引擎子程序）——引擎還有背景 Bash 在跑就不准結束回合，否則 /goal 檢查會被延後且 headless 不會再叫醒它。

## 運作原理

確定性邏輯全在工具裡，skill 只負責「呼叫工具 → 拿結果 → 回報」（delaylocal 的 goal 模式由工具自己起等待程序，只有 plain 模式才 CronCreate），不靠 AI 即興：

- **為什麼走子程序**：Claude 自己輸入不了斜線指令，而且 **Claude Code 2.1.196 起，cron 排程 fire 的 prompt 不再解析 slash command**——開頭 `/goal` 只是純文字（官方 scheduled-tasks 文件、GitHub #75837）。跨 session 訊息、skill 內包 `/goal` 也不行。唯一可由 Claude 啟動引擎的入口是 `claude -p "/goal …"`（官方 goal 文件），`lib/engine.js` 用它另起一個 headless session 跑到達成，並避開 git-bash 把 `/goal` 轉成路徑、巢狀 session 環境變數兩個坑。2.1.268 實測：Goal set → 第一回合故意做一半 → 引擎自動推第二回合 → 達成。
- **`goal.js`**：準備（建 run 目錄、落 `/goal` prompt、算確認 timer cron）與執行兩段式。執行分三個指令：`--start` 把 runner 起成獨立程序（不受背景 Bash 2 小時上限、對話關掉也照跑）後立刻返回；`--wait` 由對話背景執行、等到結束（最多 100 分鐘一輪）；`--run` 是 runner 本體（起子程序、收 stream、寫 result.json）。對話已不在等時，結果由看板（`--pending`／`--claim`）或 `hooks/pending-report.js` 送回起它的對話，三方搶 `reported.json` 只回報一次。確認 timer 的 prompt 是給未來 Claude 的文字指令「去執行 run_command、再等 wait_command」。
- **`delaylocal.js`**：讀 cc-statusline 查到的帳號額度算重置時間（5 小時視窗優先，沒有就等 7 天；沒裝或太舊的 cc-statusline 擋下並提示安裝）。排程時就把引擎 prompt（`/goal <條件>；已發 LINE` + 任務 + 寫報告 + `notify-line.js`）落到 run 目錄，並當場起獨立的等待程序（`--start`；runner 先睡到時間，到點才起引擎），不經 cron。「已嘗試發 LINE」寫進完成條件，引擎才不會在通知前提早結束。
- **連續擋停上限**：`/goal` 本質是 Stop hook，Claude Code 預設連續 8 次擋停就放棄；設定檔 `engine.stopHookBlockCap` 預設 0 = 不設上限，做到達成為止。
- **達成不是猜的**：`claude -p` 的事件流裡沒有檢查器判定，只有子程序自己的 transcript 有（每次 Stop 檢查一筆 `goal_status`）。engine.js 收尾時讀它：`met` 才算 `done`；正常結束但沒有任何判定記 `unverified`（不可當達成）；檢查器判不可能記 `impossible`。0.3.x 用「exit 0」推定達成，曾把 130 回合、報告檔根本不存在的 run 記成達成。
- **空轉煞車**：檢查器連續 `engine.maxIdleChecks` 次判未達成、期間引擎沒有新的工具動作 → runner 終止、`status: needs_user`，附檢查器說的缺什麼。只讀本機對話紀錄，不花 token。引擎一直重複查證時不會觸發，那種靠錨定規則要求它自己收尾（同樣是 `needs_user`）。被煞車停掉的引擎來不及做收尾步驟，delaylocal 的 LINE 通知不會送；結果照樣回報到原對話。
- **煞車**：`engine.maxBudgetUsd`（傳給子程序 `--max-budget-usd`）與 `engine.maxMinutes`（runner 超時殺整棵樹、`status: timeout`）。無人值守下條件寫錯或永遠達不到時，沒有它們引擎會跑到 quota 用光。預算是回合邊界才對帳（實測 0.05 上限實花 0.28 才停），不是硬上限。0.8.0 起引擎是獨立程序：關掉 Claude Code 或 TaskStop 背景的等待都不會停掉它，要停一律 `--stop`（0.7.x 以前主 Claude Code 退出時 runner 與引擎會一起死）。
- **長任務不忘目標**：上下文滿了會自動壓縮，壓縮後 Claude 常忘記最初目標或做到哪。goal2 三層錨定：`anchor.md`（條件＋任務＋帳本規則）放進子程序的系統提示，每回合重送、壓縮碰不到；`progress.md` 進度帳本邊做邊更新；壓縮一結束由只掛在該子程序的 SessionStart(compact) hook 把兩者注回。引擎自己的完成條件也存在對話之外，做不到就停不下來。run 目錄裡的 `progress.md` 隨時能看它做到哪。
- **4000 字元上限（整段 prompt 都算）**：`claude -p` 路徑下 `/goal` 後面整段文字都算進條件長度，超過就 0 回合退場。所以 goal2 只把「條件＋一句指向錨定區」放進 prompt（≤3900，工具硬檢查），任務全文、工作清單、報告格式都走 anchor.md 的系統提示；條件本身太長就換指針句、全文放 anchor 並要引擎第一則回覆先貼出。

## 設定（選用）

設定都在 `~/.claude/goal2/config.json`（家目錄，重裝 plugin 不會被清掉）。複製 plugin 根層的 `config.example.json` 過去改即可，所有欄位選填：

```json
{
  "engine":     { "permissionMode": "bypassPermissions", "stopHookBlockCap": 0, "model": null, "autocompact": "auto",
                  "maxBudgetUsd": 300, "maxMinutes": 480 },
  "goal":       { "confirmTimeoutMinutes": 0, "grill": true },
  "delaylocal": { "confirmTimeoutMinutes": 10, "bufferSeconds": 900 }
}
```

| 欄位 | 意思 | 預設 |
|---|---|---|
| `engine.permissionMode` | 子程序 `claude -p` 的權限模式。無人值守遇到權限提示就會卡死，所以預設全放行；保守可改 `acceptEdits` | bypassPermissions |
| `engine.stopHookBlockCap` | 引擎連續擋停幾次後 Claude Code 強制結束回合（Claude Code 自己預設 8）；0 = 不設上限 | 0 |
| `engine.model` | 子程序用的模型。null＝跟著起它的對話用的模型（讀不到才用電腦預設）；寫了就固定用它。每次 run 是獨立 session、有固定開銷（極簡任務實測約 0.8 USD），要省就把對話切成小模型、或在這裡固定小模型。準備時會先說一句這輪用哪個模型。另外 propose 時 Claude 會建議這輪用哪個模型＋理由，採納後以 `--model` 傳給工具、優先於這裡（這裡有寫時 Claude 不建議別的） | null（跟著對話） |
| `engine.autocompact` | 子程序的上下文自動壓縮視窗：`auto` 或 100000–1000000 tokens。長任務想讓壓縮晚點發生就調大 | auto |
| `engine.maxBudgetUsd` | 子程序的 `--max-budget-usd`，花到就自己停（`status: budget`）；實測正常任務約 0.5 USD/分鐘，300 ≈ 10 小時；null 不設 | 300 |
| `engine.maxMinutes` | runner 時限（分鐘，≤10080），超過殺整棵子程序樹、`status: timeout`；null 不設 | 480 |
| `engine.maxIdleChecks` | 空轉煞車：連續幾次未達成且沒有新動作就停（`status: needs_user`）；0 關閉 | 3 |
| `goal.confirmTimeoutMinutes` | 0 = propose 完直接啟動、不等確認（隨時可停）；≥1 = 等你確認幾分鐘，逾時自動採納 | 0 |
| `goal.grill` | propose 前把任務當設計樹走完，第一則一次列完所有問題（每題附建議答案，不答照建議）；false = 不問直接起；項目清單落檔不受此影響 | true |
| `delaylocal.confirmTimeoutMinutes` | propose 後等你確認幾分鐘；逾時自動採納並排程 | 10 |
| `delaylocal.bufferSeconds` | quota 重置後再等幾秒才 fire（`/goal2:delaylocal` 帶裸數字可臨時覆蓋） | 900 |

檔案不存在就全用預設；存在但 JSON 壞掉、值型別錯、或有打錯的欄位名，工具會直接報錯而不是靜默用預設。`node <skill_dir>/goal.js --show-config` 或 `delaylocal.js --show-config` 可看生效值。`claude` 不在 PATH 時設環境變數 `GOAL2_CLAUDE_BIN`。

所有 JSON 輸出都帶 `plugin_version` 與 `plugin_root`：安裝版（`~/.claude/plugins/cache/...`）落後 repo 時以安裝版行為為準，先更新再看文件：`claude plugin marketplace update fulin-plugins` → `claude plugin update goal2@fulin-plugins --scope <該安裝的 scope>`（scope 用 `claude plugin list --json` 查；輸入框的 slash 版 `/plugin` 沒有 update 子指令）→ 重開 session。

## 安裝

```
/plugin install goal2@fulin-plugins
/reload-plugins
```

### 前置（一次性）

1. **需要 Node.js**（三支工具皆為 node 腳本）。Windows `winget install OpenJS.NodeJS`、macOS `brew install node`、Linux 套件管理器。
2. **LINE 通知為選用**（只有 `delaylocal` 用；有設就發、沒設自動略過、不影響執行）。要啟用設定其一，憑證**不進 git**：
   - 複製 `skills/delaylocal/notify-line.config.example.json` → `notify-line.config.json`（同目錄），填 LINE Channel Access Token 與 userId；**或**
   - 設環境變數 `LINE_TOKEN`、`LINE_USER_ID`（plugin 安裝模式下 config 檔放在 cache 目錄、重裝會被清掉，**建議用環境變數**）。

> ⚠️ 兩個 skill 都依賴 plugin 根層的 `lib/`，須整個 plugin 一起安裝。開發期若要 symlink，只連 `skills/delaylocal`（Node 會以真身路徑解析 `../../lib`）；**不要**把 `skills/goal` 連成 `~/.claude/skills/goal`，會與內建 `/goal` 撞名。

### 從舊的 `delaylocal` plugin 遷移

`delaylocal` plugin（≤ 0.1.5）已整個併入本 plugin 成為 `delaylocal` skill，當時功能、CLI、輸出 JSON 與 final_prompt 逐字不變，只有觸發名改為 `/goal2:delaylocal`（之後的變更見 CHANGELOG；0.9.0 起 goal 模式不再輸出 cron／final_prompt，改起等待程序並輸出 `scheduled`）。

```
/plugin marketplace update fulin-plugins
/plugin uninstall delaylocal@fulin-plugins
/plugin install goal2@fulin-plugins
/reload-plugins
```

若之前有 `~/.claude/skills/delaylocal` 的 symlink，它已指向不存在的路徑，請刪掉（或重指到 `plugins/goal2/skills/delaylocal`）。

## 用法

```
/goal2:goal <要做到完成的任務>
/goal2:delaylocal <要排程的 prompt 原文>
# 自然語言：「幫我定完成條件再跑」→ goal；「排到 quota 重置後再跑」→ delaylocal
# delaylocal 直接排不囉嗦：「直接排程 / 不要問直接排」→ fast-path，立刻排不反問
```

goal 啟動後回報完成條件與 run_dir，說「停」就終止（`goal.js --stop <run_dir>`），問「做到哪」就看進度（`--status`）。`~/.claude/goal2/runs/` 全機共用、跨 session：**不要整批刪**，清理用 `goal.js --prune`（只清已結束且程序不在、running 但 pid 已死或被重用、prepared 從未啟動、壞目錄四類，且都超過保留時數，預設 24 小時；活著的一律不碰）。plugin 附 PreToolUse hook `runs-guard`：Bash／PowerShell 對 runs 目錄的整批、萬用字元、迴圈式刪除與 `--prune --keep-hours <2` 會被直接攔下，只放行指名完整 run id 的單筆刪除。delaylocal 排程後回報 run_dir、開始時間、完成條件；取消（排程中或已在跑）一律 `delaylocal.js --stop <run_dir>`。

> ⚠️ 0.9.0 起 delaylocal（goal 模式）的排程是獨立的等待程序，不靠 cron：到點前關掉對話或 Claude Code 都照常開始，結束時結果由看板或 hook 送回起它的對話；電腦重開、登出時等待程序就沒了，`--status` 會說「不會自動開始」。引擎也是獨立程序：TaskStop 背景的等待或關掉整個 Claude Code 都不會停掉它（要停用 `--stop`）。plain 模式仍是 cron：只活在本 Claude Code process（`durable` 無效），且 REPL idle 時才會 fire，到點前關掉就不會跑。
