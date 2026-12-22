# goal 引擎共用流程：propose 完成條件 → 確認 / 逾時採納 → 交給 /goal 引擎

> 本檔是 goal2 plugin 兩個 skill（`goal`、`delaylocal`）的**共用骨架**。skill 各自的 SKILL.md 只寫差異，通論在這裡。

## 1. 為什麼要先 propose

無人值守最大的風險是 AI 自以為做完就停了、其實漏了一半。Claude Code 的 `/goal` 引擎解這個問題——不是讓 AI 自己覺得「差不多了」，而是先定一條**可測量的完成條件**，引擎每回合用檢查器驗證、**做到達成為止**。

但完成條件寫得模糊，引擎會空轉燒 token；寫得好才能真正「做到完成」。所以由 Claude 先擬、使用者過目。使用者可能離線，故 **逾時無回覆即自動採納**，不讓流程卡在等確認。逾時分鐘數在 `~/.claude/goal2/config.json`（`goal.confirmTimeoutMinutes` 預設 **0**＝印出條件後直接啟動、`delaylocal.confirmTimeoutMinutes` 預設 10；結構見 `lib/config.js`、範本 `config.example.json`）。

**禁止沒把完成條件印給使用者看就啟動引擎。** goal skill 預設「印出即啟動」：條件必須先完整出現在回覆裡，啟動後使用者隨時可 `--stop`；這是設計選擇（CHANGELOG 0.3.0），不是漏了 propose。要「先看過再跑」就把 `goal.confirmTimeoutMinutes` 設 ≥1。

## 2. 可測量完成條件怎麼寫

條件只寫**驗收標準**，不寫任務本身。任務原文另放工作清單，條件是加在上面的一層。

| ✅ 可測量（有驗證方法） | ❌ 模糊（引擎會空轉） |
|---|---|
| `npm test` exit 0 | 測試都通過且程式品質良好 |
| `docs/` 下每個 `.md` 用 `npx markdown-link-check` 回報 0 個壞連結 | 壞連結修掉了 |
| 檔案 `out/report.docx` 存在，且用 Word COM 開啟成功、`Paragraphs.Count ≥ 40` | 報告產好了 |
| `curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/health` 回 200 | 服務正常 |
| `git diff --stat` 顯示只動了 `src/auth/` 底下的檔案 | 改動範圍合理 |

判準：**一個不知道任務脈絡的檢查器，能不能光靠跑指令 / 看檔案就判真假？** 不能就重寫。

多項條件用「且」串起來、逐項列出；不要寫「等等」「諸如此類」。

**條件要極端（等式＋全稱），不准自己放寬**：

| 使用者說 | ✅ 寫成 | ❌ 不准 |
|---|---|---|
| 把 A 類工作做完 | A 類未完成數 **= 0**（附算未完成數的指令或檔案）；例外清單內項目不計，每項附 blocker 類別＋證據＋原因 | 未完成數 < 0（永遠不成立）、≤ 1、「大部分完成」、沒有原因的例外 |
| 測試都要過 | `npm test` exit 0 **且**失敗數 = 0 **且**跳過數 = 0（或明列允許跳過的清單） | 「主要測試通過」、「失敗數明顯下降」 |
| 文件都修好 | 清單裡**每一份**（列出清單或產生清單的指令）皆… | 「重要的幾份」 |

**例外條款（允許，但要極端地明確）**：條件寫成「… = 0；**例外清單內的項目不計**」，例外清單由引擎在執行時建立，每一項必須同時滿足：(1) 屬於真 blocker——需使用者決策／授權的破壞性操作、外部系統不可用、缺只有使用者能給的祕密或資料、與任務書明文規範衝突；(2) 附證據（指令輸出、錯誤原文、檔案路徑）與一句原因；(3) 寫進進度帳本「決策與注意」並在最後回報以「例外清單」標題逐項列出。「太花時間」「不確定要不要」「看起來不重要」都不是例外。例外清單為空時就是純 = 0。**例外只能是局部的**：會讓整份產出失去意義的 blocker（做的對象不是要的版本、環境不是要的那套、得繞過開跑閘才跑得動）不是例外而是**中止條件**——引擎寫帳本【中止】後自己跑 `--stop --needs-user` 終止 run（規則在 `lib/engine.js` 的 `exceptionRules()`，進 anchor）；能在 propose 前查到的，propose 前就要查完（第 3 節 1a）。2026-10-21 實例：「上游動到 hack 檔就列例外」讓引擎在新舊混搭環境跑了 7 小時，全數作廢。這樣檢查器有明確依據放行，你事後也看得到每一個例外是為什麼。

引擎與檢查器不得把 `= 0` 讀成「差不多 0」；不在例外清單裡的未完成項就是未達成。2026-09-12 實例：使用者要「A 類完成」，propose 出來的是「A 類未完成數 < 0」——這種條件一出現就重寫。

**子程序看不到本對話**：引擎在另一個 headless session 跑，任務原文與完成條件必須自足（路徑寫絕對路徑、需要的脈絡寫進任務）。

**條件不要寫只有使用者本人能做的動作**（寄出信件、付款、推送、核准）：被檢查擋下時引擎永遠達不到，只會反覆回報同一句話。寫成「草稿已備好（附件與收件人都對），等使用者按傳送」。非寫不可時，先確認沒有檢查會擋。工具會在 `user_action_hints`／`warnings` 提醒，不阻擋。

## 3. propose → timer → 收斂（通用骨架）

1. **理解任務 → 事實層**：讀懂目的與範圍；任務原文含對話指涉（「你掌握的」「你的建議」「這 N 個」「上述」）或指向一份文件說「把沒做完的做完」→ **先把項目逐條展開成任務書的 `## 項目清單`**（編號、內容、驗收方式、來源）。引擎在另一個 session，看不到本對話；工具對不自足的任務會拒絕。事實自己查（讀檔、派 sub-agent），不問使用者。**另寫 `## 脈絡與約束`**：對話裡已決定的事（決策與理由、使用者更正、禁止動作、套用過的記憶／harness 判準、已知坑、相關檔絕對路徑）——子程序有 CLAUDE.md／記憶／輸出風格／plugin（依 `--cwd` 載入，所以 cwd 必須是專案根），唯獨沒有這段對話。
1a. **有效性前提實查**（一律做，grill 前做完；細節見 `skills/goal/SKILL.md` 2a-2）：列出「一旦不成立整份產出就作廢」的前提（版本、環境、開跑閘、權限／祕密），每條在本 session 實跑查完；無害可修的當場修好附證據，要使用者決定或動手的變成 grill 題目，結果寫進 `## 脈絡與約束`。不准寫成「遇到再說」交給引擎。
1b. **決策層（grill）**：`goal.grill`（預設 true）——把任務當設計樹走完，**第一則就把所有問題列完**，每題附建議答案（題數多就用文字清單，不受選單一次 4 題的限制）；要看前面答案的題也一起列，標明「Q1 選 A 才要答」。使用者可以只回「照建議」或「Q3 改 B，其他照建議」。只有回答帶出事先想不到的新分岔才問第二輪，同樣一次問完；**禁止擠牙膏**（一次一題、先問幾題再補問）；格式 ❓/➡️；常見分岔：範圍邊界、驗收方式、例外條款、禁止動作、並行共用資源、產出落點、1a 查出不成立的有效性前提、**要使用者本人做的動作**（寄信、付款、推送……：做到哪裡算完成，建議「草稿備好，等你執行」）。**禁止條件式題目**（「若遇到 X 就 Y」而 X 現在查得到 → 先查再問具體的）；「停下來回報／問使用者」引擎做不到，每個「遇到 X」只能落到「中止整輪」或「列例外、其餘照做」，會讓產出作廢的一律中止。事實自己查，只問決策；使用者說「直接跑」就停、未答照建議。fast-path／plain／使用者說「直接跑」跳過。goal skill 的**無人值守模式**（`--unattended`，看板排程送出時自動加）不問、每題採建議並寫進 `## 脈絡與約束`，且一律直接啟動；**接續模式**（args 空）只是任務原文改由對話整理，問題與啟動照設定檔（見 `skills/goal/SKILL.md` 步驟 1）。
2. **propose ＋ 排確認 timer**：
   - 一次 propose 出來：**完成條件**（核心，照第 2 節寫）、任務拆解、**建議模型＋理由**、（delaylocal 另有）緩衝秒數 / 預計 fire 時間。
   - **建議模型**（0.10.0）：引擎模型的決定順序＝準備時的 `--model`（propose 採納的建議）> 設定檔 `engine.model` > 起它的對話用的模型 > 電腦預設。propose 時由讀懂任務的你建議、使用者確認時一起確認，而不是由程式看字面判斷（字面看不出難度，判錯成小模型的代價是反覆擋停、做不完，比多花錢貴）。設定檔已固定模型就照它、不建議別的；拿不準就「跟著對話」（不帶 `--model`）；理由要引用項目清單裡查得到的事實。各 skill 的寫法見 `skills/goal/SKILL.md` 步驟 2d。
   - **goal skill 預設（`confirmTimeoutMinutes` = 0）不排 timer**：propose 印給使用者後直接啟動，錯了用 `--stop` 終止再改。設 ≥1 才走下面的 timer。delaylocal 一律走 timer（預設 10 分）。
   - 走 timer 時：**同時** `CronCreate` 一個 `recurring:false` 的確認 timer，**記下 job id**。timer 的 cron 由各 skill 的 js 算（不要心算）；timer 的 prompt 是**給未來的自己的文字指令**，兩個 skill 不同（見下表）。
   - 回報使用者：完成條件全文、（有 timer 時）job id 與「N 分鐘內沒回覆將自動採納」、run_dir、終止方式。
3. **收斂（兩種）**：
   - **a. 使用者逾時前回覆** → **先 `CronDelete <timer id>`**，再依回覆處理：同意 → 進第 4 步；要改 → 調整條件、重新 propose（並重排新 timer）；取消 → 到此結束。
   - **b. 逾時無回覆** → timer fire → **自動採納** propose 的條件，進第 4 步。
4. **啟動引擎**：用各 skill 的 js 把 `/goal` prompt 交給子程序（見第 4 節）。

| | `goal` skill（現在就做） | `delaylocal` skill（quota 重置後做） |
|---|---|---|
| 準備 | `goal.js --prompt-file … --goal … --cwd <專案根>` → run_dir + `run_command`（--start）+ `wait_command` + `confirm_timer_cron` | `delaylocal.js --show-config` 拿 `confirm_timer_cron`；確認後 `delaylocal.js … --goal … --cwd <專案根>` → run_dir，並當場起獨立的等待程序（status scheduled） |
| 並行 | 不擋；`active_runs_in_tree` 列出同棵樹活著的 run，回報時提醒。路徑不重疊仍會共用 DB／port／測試結果，任務書要寫範圍切分；`--stop` 殺不到 `&`／nohup 起的背景服務 | 同左 |
| timer 的 prompt | （預設不排）開啟時：文字指令「[goal2 逾時自動採納] …請用 Bash 執行 `<run_command>`，再背景執行 `<wait_command>`」 | 文字指令：「[delaylocal 逾時自動採納] …請以 --goal-file 跑 delaylocal.js」（它自己起等待程序，不再 CronCreate） |
| 使用者同意後 | `CronDelete` timer → Bash 執行 `run_command`（--start）→ 背景執行 `wait_command` | `CronDelete` timer → `delaylocal.js --goal`（當場起等待程序） |
| 引擎何時起 | propose 完立刻（或開 timer 時：同意／逾時） | 等待程序睡到 quota 重置＋緩衝自己起引擎（不靠對話：看板對話閒置被結束也照常）；結果送回起它的對話 |
| 終止／進度 | `goal.js --stop <run_dir>`／`--status <run_dir>`；多個活著的 run 時先問停哪一個 | `delaylocal.js --stop <run_dir>`（排程中：取消、引擎不起）／`--status <run_dir>`（不需 session id） |
| 煞車 | `engine.maxIdleChecks`（預設 3，空轉 → `status: needs_user`）、`engine.maxBudgetUsd`（預設 300，觸發 → `status: budget`）、`engine.maxMinutes`（預設 480，≤10080）；0.8.0 起引擎是獨立程序：TaskStop 等待或關掉 Claude Code 都不會停掉它，要停一律 `--stop`；預算在回合邊界才對帳 | 同左 |
| 任務何時開始 | 無（立刻） | quota 重置後 + `delaylocal.bufferSeconds`（預設 900），由獨立的等待程序負責（不是 cron：對話關掉也照常；電腦重開、登出就沒了）。plain 模式才是 session-only 的 cron＋session 守衛 |
| 收尾 | 主 session 讀 summary 回報（有 wtf 就套 wtf 格式）；不發 LINE | 子程序寫報告檔 + `notify-line.js` 發 LINE（選用）；主 session 再讀 summary 回報 |

## 4. /goal 引擎契約（實測整理，2.1.268）

- **引擎本質**：官方 hooks 文件明寫 `/goal` 是「內建的 session 級 prompt-based Stop hook」——Claude 每次要停下，檢查器驗證條件，未達成就把回饋塞回去要求繼續。
- **誰能啟動它**：只有互動輸入框的 `/goal …`，以及 **`claude -p "/goal …"`**（官方 goal 文件：「Setting a goal with -p runs the loop to completion in a single invocation」；本機實測 Goal set → 故意做一半 → 引擎推第二回合 → 達成）。以下**都不行**：CronCreate 排程 prompt 開頭放 `/goal`（2.1.196 起被標 skipSlashCommands，只是純文字；GitHub #75837、官方 scheduled-tasks 文件）、跨 session 訊息、skill／custom command 內包 `/goal`（#91146）、任何工具。所以兩個 skill 都走子程序，實作在 `lib/engine.js`。
- **子程序的兩個坑**（engine.js 已處理）：git-bash 會把開頭 `/goal` 的參數轉成 Windows 路徑（實測變 `D:/Program Files/Git/goal`），engine.js 用 `spawn` 傳 argv 陣列並設 `MSYS_NO_PATHCONV=1`；巢狀 session 會繼承 `CLAUDECODE=1`，engine.js 清掉。
- **第一行必須以 `/goal ` 開頭**，其後即完成條件；可含多行 args（第二行起是工作清單）。
- **4000 字元硬上限，-p 路徑算整段 prompt**：超過回 `Goal condition is limited to 4000 characters (got N)`、0 回合就退。2026-09-12 實測：第一行 156 字、整段 6368 字 → got 6361 被拒（2.1.195 互動模式只算第一行，所以舊版「下放步驟 0」曾有效；-p 不行）。goal2 的做法：`/goal` prompt 只放「條件（含 tail）＋一句指向系統提示錨定區」，任務全文／工作清單／報告格式／帳本規則全在 anchor.md；`lib/goal-head.js` 與 `engine.js` 對整段 prompt 做 ≤3900 硬檢查。條件本身超長 → 第一行換指針句「已逐項達成本 run 錨定區「完成條件全文」列出的每一項」，全文放 anchor 並要求引擎第一則回覆先貼出（讓檢查器在對話裡看到）。引擎拒收時 summary 有 `goal_error`。
- **達成後自動清除、不接後續指示**：任何「一定要做的收尾」必須**寫進完成條件**，引擎才會強迫做完才停。delaylocal 的「已執行 notify-line.js」tail 就是這樣來的；goal skill 沒有必做收尾，所以沒有 tail。
- **連續擋停上限**：Claude Code 對 Stop hook 連續 block 有上限（程式碼 `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP ?? 8`，`cap > 0` 才生效，超過就強制結束回合並警告）。engine.js 依設定檔 `engine.stopHookBlockCap` 設此環境變數給子程序，**預設 0＝不設上限**。
- **空轉煞車（0.11.0）**：檢查器連續 `engine.maxIdleChecks`（預設 3）次判未達成、期間 transcript 沒有新的 tool_use → runner 殺掉引擎、`status: needs_user`。引擎自己判斷「剩下的只有使用者能做」時也走同一個狀態（`--stop <run_dir> --needs-user`）。實例：run 79af 30 秒內 5 次未達成，每次重讀約 42 萬 token 快取。
- **背景任務會讓驗收落空**：Stop 時若還有背景 shell／agent，Claude Code 把 /goal 檢查延後（hook 暫時移出 registry），互動 session 會 check-in、`-p` 不會；`-p` 預設只等背景任務 600 秒就終止 → 判定從未發生（真實 run 55a0／89c2／0296）。-p 對背景 Bash 甚至不等、直接殺。goal2 以 `hooks/bg-guard.js`（Stop hook）擋住「還有背景 Bash 就結束回合」（實測 block 一次後等到通知、`met`）、子程序帶 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`（背景 agent 用）、anchor 禁止背景任務中結束回合、收尾偵測為 `goal_verdict: deferred`。
- **達成判定只認子程序 transcript**：stream-json 裡沒有檢查器判定；transcript（`~/.claude/projects/<cwd 編碼>/<session>.jsonl`）每次 Stop 檢查寫一筆 `attachment {type:"goal_status", met, failed?, reason?}`（Goal set 當下那筆 `sentinel:true` 不算）。engine.js 收尾時讀最後一筆 → `goal_verdict`：`met`→`done`；`failed:true`→`impossible`；只有 sentinel 或沒有→`unverified`（引擎未經檢查就 end_turn，不可當達成）；找不到 transcript→`no_transcript`。2026-09-12 實測三種結局都出現過（達成／判不可能放行／未經檢查結束），舊版全記成達成。
- **檢查器會為了達成改系統狀態**：bypassPermissions 下，條件「Z 槽下某檔存在」被擋 2 次後引擎用 `subst` 造出 Z 槽達成（實測）。條件與任務書要寫清楚不准動什麼；`maxBudgetUsd`／`maxMinutes` 是最後煞車。
- **`durable` 無效**：CronCreate 的 `durable` 參數由遠端旗標控制、目前關閉（工具 schema 明寫「Has no effect — all jobs are session-only」；六月與現在皆如此）。用 CronCreate 排的（確認 timer、delaylocal plain 模式的任務 cron）只活在本 Claude Code process；delaylocal goal 模式的任務不是 cron，而是獨立的等待程序（0.9.0 起）。
- **到點時 REPL 忙碌**（Claude 在跑、或使用者剛送出訊息）→ 排程器等下一個 idle 再 fire、不會漏掉（依 CronCreate 工具說明）。
- **runs 目錄是全機共用的**：`~/.claude/goal2/runs/` 被所有 session、所有專案共用。禁止整批刪除；清理只能 `goal.js --prune`（只刪已結束且程序不在的）。同一棵工作樹（相同／祖先／子孫目錄）已有活著的 run 時不阻擋（使用者的工作型態就是同一專案並行多個調整），但準備輸出的 `active_runs_in_tree` 會列出來，回報時要提醒使用者兩個引擎可能互相改檔。
- **長任務與上下文壓縮**：引擎的完成條件存在 app state（`activeGoal`＋session 級 Stop hook），壓縮不影響驗收；會流失的是任務細節與進度。goal2 三層錨定：① `anchor.md` 以 `--append-system-prompt-file` 進系統提示（每回合重送）；② `progress.md` 進度帳本（引擎 prompt 規定里程碑更新、壓縮後先讀）；③ `hooks/compact-anchor.js` 以 `--settings` 只掛在該子程序的 SessionStart(compact)，壓縮後把 ①＋② 注回。`engine.autocompact` 可把壓縮視窗調到 100k–1M tokens。summary 的 `compactions`／`anchor_injections` 回報這兩件事發生了幾次。**實測**（2.1.268）：autocompact=100000、每回合 25KB 輸出 → 3 次壓縮、3 次注回、壓縮後從帳本接續零重做，但第 3 次後被 Claude Code 的 `rapid_refill_breaker` 熔斷（壓縮空轉保護）；autocompact 別設太小、大檔分小塊讀。

## 5. 兩層時間別混淆（弱模型最常錯的點）

| 層 | `goal` skill | `delaylocal` skill |
|---|---|---|
| 第 1 層＝引擎何時起 | 使用者同意當下（或 timer 逾時） | 等待程序睡到 quota 重置後 + 緩衝（plain 模式：任務 cron 到點） |
| 第 2 層＝propose 確認逾時 | 預設沒有（直接起）；設 ≥1 分才有確認 timer | 確認 timer（預設 10 分，逾時就跑 delaylocal.js 起等待程序），與第 1 層是**不同的東西**（timer 是 cron，任務不是） |

delaylocal 的 fast-path 與 plain 模式**沒有**第 2 層，也不起子程序。

## 6. 回報紀律

- 只回報固定欄位（各 SKILL.md 列的那幾項），格式固定。
- 引擎結束後的回報要含 `status`／`goal_verdict`（`unverified` 必須明講不可當達成；`needs_user` 第一句講使用者要做什麼）、`continuations`、`compactions`、`num_turns`、`total_cost_usd`、`result_text`（**原文保留**）、`run_dir`、`plugin_version`；被終止的要標明 `stopped`／`timeout` 並說做到哪。
- 「停」的消歧問題（多個活著的 run 時問停哪一個）不算下面禁止的 offer。
- **嚴禁**在回報結尾追加「建議 / 下一步 / 要不要我改用別的方式」之類的提問或 offer。
- 排程是時間敏感操作，任何多餘的反問都在浪費使用者的視窗。
