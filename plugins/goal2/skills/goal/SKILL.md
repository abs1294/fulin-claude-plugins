---
name: goal
description: 當使用者要「先定一條可測量完成條件、再讓 Claude Code 的 goal 引擎做到完成為止」時觸發。觸發詞：「/goal2:goal」、「幫我定完成條件再跑」、「propose goal」、「用 goal 引擎做到完成」、「做到完成為止」、「定好驗收條件自動跑」、「把剛才沒做完的交給 goal2」。`/goal2:goal` 後面不接任務＝接續模式（從本對話前幾輪整理目標）；`--unattended`＝無人值守模式（排程用：不問問題、照建議、直接啟動）。不排程到 quota 之後（那是同 plugin 的 delaylocal skill）；也不是替使用者手打內建 /goal——本 skill 幫使用者推導條件、確認（或逾時自動採納）後，用 goal.js 起一個 headless 子程序 `claude -p "/goal …"` 跑官方引擎到達成，最後在本對話回報（本機有裝 wtf plugin 就套 wtf 的重講紀律寫回報）。
---

# goal — 定完成條件、讓官方 /goal 引擎做到完成

把「做到完成」的判定交給 Claude Code 的 `/goal` 引擎（本質是 session 級的 Stop hook：Claude 每次要停下時由檢查器驗證條件，未達成就被推回去繼續），但**條件由你（Claude）先推導、使用者過目**，不是直接把使用者的一句話丟給引擎。

| | 本 skill（`goal`） | 同 plugin 的 `delaylocal` |
|---|---|---|
| 何時跑 | propose 完直接起（預設）；設定檔開確認 timer 則等你確認或逾時 | 5h quota 重置後 |
| 引擎在哪跑 | 子程序 `claude -p`（headless session） | 同左，由排程當下起的獨立等待程序到點啟動（0.9.0 起不靠 cron） |
| 需要 cron | 預設不需要；只有開了確認 timer 才排一個 | 只有逾時 timer；任務本體由等待程序負責（plain 模式才另排任務 cron） |
| LINE 收尾 | 無；最終回報在本對話（有 wtf 就套 wtf 格式） | 有（選用） |

## 為什麼是子程序（讀完再動手，別想走捷徑）

- Claude 自己輸入不了斜線指令。
- **2.1.196 起，cron 排程 fire 的 prompt 不再解析 slash command**：開頭 `/goal` 只是純文字（官方 scheduled-tasks 文件、GitHub #75837）。跨 session 訊息、skill 內包 `/goal` 也一樣不執行。**禁止**再用 CronCreate 送 `/goal`。
- 唯一可由 Claude 啟動引擎的入口是 `claude -p "/goal …"`（官方 goal 文件；2.1.268 實測：Goal set → 第一回合故意做一半 → 引擎自動推第二回合 → 達成）。`goal.js --run` 就是在做這件事，並避開兩個坑：git-bash 會把開頭 `/goal` 轉成 Windows 路徑、巢狀 session 的 `CLAUDECODE` 環境變數。

## 架構（薄 skill + 確定性工具）

- `goal.js`：**準備**（建 run 目錄、落 `/goal` prompt、anchor、帳本模板，記下是哪個對話起的）→ **啟動**（`--start <run_dir>`：把 runner 起成獨立程序後立刻返回；runner 起子程序、收 stream、寫 result.json）→ **等待**（`--wait <run_dir>`：背景等到結束，最多 100 分鐘一輪）→ 隨時 **`--status <run_dir>`**（看進度，不阻塞）／**`--stop <run_dir>`**（先核對 pid 身分——啟動時間＋程式名——對得上才 `taskkill /T`；pid 已被別的程序重用就只把狀態收成 stopped、不殺任何東西）／**`--list`**（全機所有 run，含 `alive_state`：alive／dead／stale／unknown）／**`--prune [--dry-run] [--keep-hours N]`**（唯一允許的清理，四類且都要超過 N 小時（預設 24）：已結束且程序不在、`running` 但 pid 已死或被重用、`prepared` 從未啟動、沒有 meta 的壞目錄；活著或探測不明的一律不碰；單一目錄刪不掉會記進 `failed[]` 繼續）。
- `../../lib/`：`goal-head.js`（4000 字元門檻）、`cron-time.js`、`config.js`（設定檔）、`engine.js`（子程序引擎、wtf 偵測）。**本 skill 須整個 plugin 一起安裝**，只複製 `skills/goal/` 會找不到 lib（工具會明確報錯）。
- run 目錄：`~/.claude/goal2/runs/<時間戳-goal-隨機>/`，內含 `prompt.txt`（只有 `/goal 條件` 加一句指向錨定區，≤3900 字）、`anchor.md`（完成條件全文＋任務全文＋工作清單＋帳本規則，會放進子程序的系統提示）、`progress.md`（進度帳本，子程序邊做邊更新）、`meta.json`、`stream.jsonl`（子程序完整事件流）、`result.json`（summary）、`status.json`（每次 `--status` 順手寫一份；終端機是 cp950 中文糊掉時改用 Read 讀它）、`compact-log.txt`（壓縮後錨定 hook 有 fire 才出現）。要追查引擎做了什麼就看 stream.jsonl；要看它做到哪就看 progress.md；**要確認到底達成沒**，看 `result.json` 的 `goal_verdict`（來源是子程序自己的 transcript，路徑在 `child_transcript`）。

> `goal.js` 與這份 `SKILL.md` **同目錄**。執行時用「本 SKILL.md 所在目錄」組出 js 絕對路徑即可。

## 前置設定

- **需要 Node.js**，且 `claude` 在 PATH（子程序就是它；不在 PATH 時設環境變數 `GOAL2_CLAUDE_BIN` 指到可執行檔）。
- **每個 JSON 輸出都帶 `plugin_version` 與 `plugin_root`**。回報「已啟動」時要講版本；若 `plugin_root` 是 `~/.claude/plugins/cache/...` 而 repo 工作樹版本更新，代表安裝版落後：問使用者要不要更新，同意後由 Claude 跑非互動 CLI `claude plugin marketplace update fulin-plugins` → `claude plugin update goal2@fulin-plugins --scope <scope>`（scope 用 `claude plugin list --json` 查這筆安裝紀錄；輸入框的 slash 版 `/plugin` 沒有 update 子指令），跑完請使用者重開 session（2026-09-12 兩個 session 都在跑 0.3.1、審的卻是 0.3.3）。
- 安裝：`/plugin install goal2@fulin-plugins` → `/reload-plugins`。
- ⚠️ **不要**把本 skill symlink 成 `~/.claude/skills/goal`——user-level 名字會與內建 `/goal` 撞名。plugin 安裝後的觸發名是 `/goal2:goal`。
- **設定檔（選用）**：`~/.claude/goal2/config.json`（家目錄，重裝 plugin 不會被清掉；範本在 plugin 根層 `config.example.json`）。本 skill 用的欄位：
  - `engine.permissionMode`：子程序權限模式，**預設 bypassPermissions**（無人值守遇到權限提示就會卡死；保守可改 acceptEdits）。
  - `engine.stopHookBlockCap`：引擎連續擋停幾次後 Claude Code 強制結束回合，**預設 0＝不設上限**（Claude Code 自己的預設是 8）。
  - `engine.model`：子程序模型。預設 null＝**跟著起它的這個對話用的模型**（0.10.0 起；讀不到對話模型才用電腦預設）；寫了就固定用它。
  - `engine.autocompact`：子程序的上下文自動壓縮視窗，`auto` 或 100000–1000000 tokens 的整數，**預設 auto**。長任務想讓壓縮晚一點發生就調大；壓縮後的錨定另有三層（見運作原理）。
  - `engine.maxBudgetUsd`：子程序的 `--max-budget-usd`，花到就自己停、`status: budget`，**預設 300**（實測正常任務約 0.5 USD/分鐘，300 ≈ 10 小時；使用者的長任務跑過 115 分鐘≈60 USD）；null 不設。
  - `engine.maxMinutes`：runner 時限（≤10080），超過就殺整棵子程序樹、`status: timeout`，**預設 480**（8 小時）；null 不設。這兩個是無人值守的總量煞車（條件寫錯或永遠達不到時，沒有它們會跑到 quota 用光；實例：一個 16 分鐘 12.62 USD 零產出的 run）。
  - `engine.maxIdleChecks`：空轉煞車，**預設 3**。檢查器連續判未達成、期間引擎沒有任何新的工具動作，到這個次數就由 runner 終止、`status: needs_user`；0 關閉。只讀本機對話紀錄，不叫模型、不花 token。限制：引擎若一直重複查證（有工具動作），它不會觸發，靠錨定規則要求引擎自己收尾。
  - `goal.confirmTimeoutMinutes`：**預設 0＝不等確認，propose 完直接啟動引擎**（使用者隨時可終止）；設 ≥1 則排確認 timer、逾時自動採納。
  - `goal.grill`：propose 前先一次問完所有決策，**預設 true**（false = 不問直接起）；事實層（項目清單）不受此開關影響。
  - 沒檔就用預設；檔案壞掉、值錯、欄位名打錯會直接報錯不靜默退回。`node "<skill_dir>/goal.js" --show-config` 可看生效值與 wtf 偵測結果。

## 執行步驟

通用流程（propose 怎麼寫、timer 怎麼收斂、引擎契約、兩層時間）在 `../../references/goal-propose-flow.md`，**先讀第 2、3 節**。以下只寫本 skill 的具體動作。

### 1. 取得任務原文（三種模式）

先看 args 開頭有沒有 `--unattended`，有就拿掉它、記下「無人值守」，剩下的才是任務原文。看板排程送進**終端機 session** 時，訊息第一行是「【看板排程「…」#N】」、第二行才是 `/goal2:goal --unattended …`——這種也算無人值守，任務原文是第二行 `--unattended` 後面那段（含之後各行；空的就照接續模式整理）。只有帶 `--unattended` 的 `/goal2:goal` 才算；同一個標頭底下的其他排程訊息照它自己的內容處理。

| 模式 | 怎麼進來 | 任務原文從哪來 | 問題（2b grill） | 啟動（步驟 4） |
|---|---|---|---|---|
| 一般 | `/goal2:goal <任務>` | args | 照設定檔 `goal.grill` | 照設定檔 `goal.confirmTimeoutMinutes` |
| **接續** | `/goal2:goal`（args 空） | **從本對話前幾輪整理**（見下） | 照設定檔 `goal.grill` | 照設定檔 `goal.confirmTimeoutMinutes` |
| **無人值守** | `/goal2:goal --unattended [<任務>]`（看板排程送出時自動加） | args；args 空時照接續模式整理（整理不出未完成的事 → 照接續模式回報後停止，不啟動） | **不問**：每題直接採你的建議答案 | 有任務就**一律直接啟動**（不排確認 timer、不等任何回覆） |

**接續模式——從對話整理任務原文**（args 空時；不再回「請補任務」）：回顧本對話，以使用者**最後一次要求的事**為目標，寫出一份自足的任務原文（更早的要求還沒做完、而且使用者沒有說不做了的，也列進項目清單、標「較早的要求」；最後一次要求已經做完時，目標就是這些較早的未完成項）：
- 第一行一句話講目標，接著 `## 項目清單`：還沒做完的每一項（編號、內容、驗收方式、來源——使用者原話或本對話裡你回報過的「未完成／待辦／還沒驗證」那一句）。對話裡已經做完並有證據的不列。
- `## 脈絡與約束`：同步驟 2a 的要求（決策與理由、使用者更正、禁止動作、已知坑、相關檔絕對路徑）。
- **上一輪 goal2 停在 `needs_user`（等使用者處理）、`stopped`、`timeout`、`budget` 而使用者說「繼續」「我做好了」**：停掉的 run 不能重啟，要準備新的一輪。先讀舊 run 的 `progress.md`，再**實際查外部現況**（信件是不是已寄出、分支是不是已推送、訂單是不是已成立……），不要只憑帳本或使用者的話：查到已完成的不列進項目清單，把證據與使用者的原話（例：「信我寄了」）寫進 `## 脈絡與約束`；**完成條件要重寫**：已完成的那項拿掉，非留不可時只寫現在的狀態（「信件目前為已寄出，誰寄的都算」），不要沿用舊條件裡「由引擎／由某程式做」的寫法——檢查器會要求證明是誰做的，永遠過不了；全部都完成了就直接回報達成、不起新的 run；查不到的才問使用者。
- 回顧後**找不到任何還沒完成的事** → 不準備 run，直接回報「這段對話沒有看到還沒完成的事，請在 `/goal2:goal` 後面寫要做到完成的事」，停止。
- 回報時第一句講明「這是從對話整理出的目標」，並把整理出的項目清單原文列出，讓使用者在 grill／propose 時就能看出整理錯了哪裡。之後的 2a-2、2b、2c、3、4 照一般模式、照設定檔（帶 `--unattended` 時改照下面的無人值守規則：不問、直接啟動）。

**無人值守模式**——沒有人會回答你，也沒有人會在跑之前看條件：
- 2a、2a-2 照做。2a-2 查出「不成立、又要使用者動手或決定」的前提 → **不準備 run**，把查到的事實原文與「使用者要做什麼才能跑」寫成回報後停止（排程的結果會顯示在看板上）；能無害自修的照常修。
- 2b 不問：照常把所有決策想完，每題直接採 ➡️ 建議答案，並把「題目＋採用的答案」逐條寫進 `## 脈絡與約束`，開頭註明「無人值守：以下決策未經使用者確認、照建議採用」。
- 步驟 4 一律 `direct`：就算設定檔 `goal.confirmTimeoutMinutes` ≥1 也**不排確認 timer**（沒有人會回覆，等待只是空轉）。
- 結尾回報照步驟 5，但**不要問任何問題**。

### 2. 事實層 → 決策層（grill）→ propose

**2a. 事實層（一律做，不問使用者）**：引擎在另一個 headless session，看不到本對話。任務原文若含「你掌握的」「你的建議」「這 N 個」「上述」「剛才」這類對話指涉，或指向一份交接文件說「把裡面沒做完的做完」——先把「集合」落檔：讀該文件／回顧本對話，把要做的項目**逐條展開成任務書的 `## 項目清單` 節**（每項：編號、內容、驗收方式、來源檔:行），不確定算不算的項目也列進去、標「待決」。`goal.js` 對「含對話指涉又沒有 `## 項目清單`」的任務會直接拒絕（`任務不自足`）。這一步就是 grilling 的「facts are your job」——事實自己查，不拿去問使用者。

**同時寫 `## 脈絡與約束` 節**（引擎是另一個 session，它有 CLAUDE.md／記憶／輸出風格／plugin，但**沒有這段對話**）：把對話裡已經決定的事逐條寫進去——你和使用者做過的決策與理由、使用者的更正（「不要 X」「改成 Y」）、禁止動作、你在本對話套用過的記憶條目與 harness 判準、已知的坑與繞法、相關檔案的絕對路徑。沒有這節 `goal.js` 只警告（`warnings`），但**回報時要把警告講出來**；有這節它會進系統提示、壓縮後注回。2026-09-12 兩個 session 的四次呼叫全是「請把你掌握到的未完成項目做完」「我同意按照你的建議開始執行」「把這 6 個補完」，引擎收到的就是那十幾個字。

**2a-2. 有效性前提實查（一律做，grill 之前做完）**：先問自己「**哪些前提一旦不成立，引擎跑完的整份產出就沒有意義？**」——不是某一項做不完，而是全部白做。典型：測的對象不是使用者要的版本（要測最新版、某 worktree 卻切不過去）、環境不是任務要的那一套（服務跑的是舊 binary、連錯庫、連錯 port）、開跑閘門會擋（VPN／DB／外部服務探針）、需要的權限或祕密不在。**每一條都在本 session 實跑指令查完**（`git diff --stat HEAD origin/<分支> -- <會擋切版的檔>`、探針、binary 時間 vs HEAD……），不要寫成「遇到再說」交給引擎。查出不成立的：能自己無害修好的（如三方合併切版、只差重 build）就在本 session 修好並附證據；修不了或要使用者動手的（開 VPN、給 token、選怎麼解衝突）→ 變成 2b 的題目，附查到的事實原文。實查結果（成立的也算）寫進 `## 脈絡與約束`，讓引擎知道起跑時的狀態。
2026-10-21 實例：grill 問了「上游動到 hack 檔就停下來回報、不 checkout」，沒先查；引擎果然查到兩個 worktree 被動到，照條款列例外，在新舊混搭的環境跑了 7 小時 20 分整夜，使用者要的是最新版，整份結果作廢。那個 diff 在 grill 當下一行指令就查得到，而且上游改動與本機改動不重疊、`git checkout -m` 一步零衝突。同一輪 VPN 也沒先查，引擎看到網卡停用就自己用強制旗標繞過開跑閘照跑。

**2b. 決策層（grill；設定檔 `goal.grill`，預設 true）**：把這個任務當**設計樹**——每個決策底下掛著它衍生的決策。先在心裡把整棵樹走完，再**第一則就把所有問題列完**，每題附建議答案（題數多就用文字清單，不受選單一次 4 題的限制）；要看前面答案的題也一起列，標明「Q1 選 A 才要答」。使用者可以只回「照建議」或「Q3 改 B，其他照建議」。只有回答帶出事先想不到的新分岔才問第二輪，同樣一次問完。**禁止擠牙膏**：不准一次只給一題、不准先問「最重要的幾題」再補問、不准因為某題依賴前一題就留到下一輪。目標是一輪問完，結束時沒有任何決策是你默默假設的。事實類的問題自己查（讀檔、派 sub-agent），只有決策才問使用者。使用者說「直接跑」「照建議」→ 立刻停止 grill、未答的題全照你的建議。下面是這類任務最常漏掉的分岔，當起手式而不是題庫（沒有分岔的不問，樹長出來的別漏）：
1. 範圍邊界：清單裡哪些「待決」項算、哪些明確不算（附你的判斷）
2. 驗收方式：每類項目用什麼指令／檔案判真假（附你擬的指令）
3. 例外條款：允許哪類 blocker 進例外清單（附預設：需你決策／外部系統／缺祕密／與規範衝突）
4. 禁止動作：不准改 DB、不准 git push、不准動哪些目錄（附你從專案 CLAUDE.md 讀到的）
5. 並行：同棵樹還有別的 run 時，本 run 只動哪些目錄／表／port（`--list` 查得到就附）
6. 產出落點：報告寫哪、commit 不 commit
7. 有效性前提：2a-2 查出不成立、需要使用者決定或動手的每一條（附查到的事實與你建議的解法）
8. **要使用者本人做的動作**：任務或條件碰到寄信、付款、推送、部署、簽核這類常被擋、或規定只能本人做的 → 固定問一題「這步可能要你本人做，做到哪裡算完成？」，➡️ 建議改成「草稿／內容已備好，等你執行」。使用者堅持由引擎做 → 先在本 session 確認沒有檢查會擋，再照原樣寫。無人值守模式直接採建議。準備輸出的 `user_action_hints` 非空而這題沒問過 → 停下來補問，不要直接啟動

**禁止條件式題目**：「若遇到 X 就 Y」而 X 現在查得到 → 先查，改問具體的那一題。**「停下來回報／問使用者」不是引擎做得到的動作**——它在無人值守的 headless session，沒有人可以問；寫進任務書的每個「遇到 X」只能落到兩種動作之一：**中止整輪**（X 會讓整份產出失去意義時，一律選這個）或**列例外、其餘照做**（X 只影響那一項時）。題目與建議答案都要明寫是哪一種。
`goal.grill` 為 false、delaylocal fast-path／plain、或使用者說「直接跑／不用問」→ 跳過 2b（2a-2 照做，查出不成立的仍要先講、不可默默起跑）。**無人值守模式**不跳過思考、只跳過提問：題目照算，答案一律採建議並寫進 `## 脈絡與約束`（見步驟 1）；這條優先於 `goal.grill: false`——沒有人能事後問，所以就算設定檔關掉提問，無人值守仍要把題目想完、把採用的答案寫下來。

**格式**（固定）：每題 `❓ **Q1** - **標題**：內容` 接 `➡️ 建議答案`，題間 `---`。

**2c. propose**：依 references 第 2 節寫出**可測量、有驗證方法、極端**的完成條件（對著 `## 項目清單` 算：「清單內未完成數 = 0；例外清單內項目不計」）。先不要跑。

**極端＝把使用者的意圖翻成等式與全稱，不留放寬空間**：使用者說「把 A 類做完」→ 條件是「A 類未完成數 **= 0**」（不是 `< 0`、`≤ 1`、「大部分」「主要的」）；「測試都過」→「`npm test` exit 0 且失敗數 = 0」；「文件都修」→「每一份（列出清單或列出產生清單的指令）皆…」。**例外條款要寫進條件**：「… = 0；例外清單內的項目不計」，例外由引擎執行時建立，每項必須是真 blocker（需使用者決策／外部系統不可用／缺祕密／與任務書規範衝突）＋證據＋原因，寫進帳本並在最後回報以「例外清單」逐項列出；「太花時間」「不重要」不是例外。**例外只能是局部的**：blocker 若讓整份產出失去意義（測錯版本、環境不是要的那套、得繞過開跑閘才跑得動），它不是例外，是中止條件——任務書要明寫「遇到就中止整輪」，引擎錨定區也有同一條規則（`lib/engine.js` 的 `exceptionRules()`：引擎遇到就寫帳本【中止】並自己跑 `--stop … --needs-user` 終止本 run，回報時 `status: needs_user`，讀帳本最上方的【中止】段告訴使用者要做什麼才能重跑）。回報時把例外清單原文貼給使用者。2026-09-12 實例：使用者要「A 類完成」，propose 出來的判準卻是「A 類未完成數 < 0」，等於永遠不成立／或被解讀成隨便，這種條件不准出現。

**2d. 建議模型（跟完成條件一起 propose）**：完成條件下面固定多一行 `🤖 建議模型：<模型>——理由：<一句，引用項目清單／2a-2 查到的具體事實>`。規則（細節見 references 第 3 節「建議模型」）：
- 設定檔 `engine.model` 已固定 → 這行寫「設定檔固定 <模型>」，**不建議別的、不帶 `--model`**；只有使用者在對話裡明講這輪要換，才照他說的帶。
- 沒固定時三選一：**小模型（sonnet／haiku）**＝項目少、改動集中、驗收是現成指令（測試、grep、檔案存在）、不用做設計取捨；**opus**＝跨多個子系統、要做設計判斷、原因不明的 debug、預估超過 1 小時、條件難驗證；**跟著對話**（不帶 `--model`）＝判斷不出來時。判錯成小模型的代價大於多花一點錢，拿不準就不降。
- 理由要是查得到的事實（「只動 `lib/a.js` 一個檔，驗收是 `npm test`」），不寫「任務簡單」這種感覺。
- 使用者改模型 → 用他說的；已經準備過 run 就重新準備（模型在準備時記進 meta）。無人值守模式照建議、把建議與理由寫進 `## 脈絡與約束`。
- 採納後步驟 3 帶 `--model <模型> --model-reason "<理由>"`（理由一句純文字，不含引號、`$`、反引號）；「跟著對話」就兩個都不帶。

### 3. 準備 run 目錄
用 Write 把任務原文寫到**唯一名**暫存檔：`goal-input-<14位時間戳>-<4位隨機>.txt`，放系統暫存目錄（用該機器展開後的絕對路徑）。工具**準備成功後才刪它**；任何驗證失敗（缺 --goal、cwd 不存在、超長）都保留原檔，補參數重跑即可、不必重寫任務書。

**完成條件一律也用檔案傳**：寫到 `goal-cond-<同時間戳>-<隨機>.txt`，用 `--goal-file <path>`（同樣成功後才刪）。條件常含引號、`$`、反引號、Windows 路徑，走 `--goal "<條件>"` 會被 shell 改寫而引擎照錯條件宣告達成；`--goal` 只留給一句話、純文字的條件。

```bash
# <skill_dir> = 本 SKILL.md 所在目錄；--cwd 一律明確帶「專案根目錄的絕對路徑」
node "<skill_dir>/goal.js" --prompt-file <暫存檔> --goal-file <條件檔> --cwd "<專案根目錄>" [--model <模型> --model-reason "<理由>"]   # 2d 採納了明確模型才帶
```
**`--cwd` 必帶，而且要是「CLAUDE.md／自動記憶所在的專案根」，不是任務碰到的子目錄**：子程序的 CLAUDE.md、自動記憶（`~/.claude/projects/<cwd 編碼>/memory/`）、project-scope plugin 都依 cwd 決定——傳 `tests/e2e` 會載到一份空記憶、少掉專案層 plugin（2026-09-12 run d15a 實例）。不帶會退回 Bash 工具當下的 cwd（會漂移）。輸出的 `cwd_inspection` 列出子程序會載到的 CLAUDE.md、記憶目錄（幾條）、project-scope plugin；`warnings` 非空（記憶或 plugin「祖先有、cwd 沒有」）→ 改傳祖先目錄重跑。回報時把 `cwd`、`cwd_inspection.memory`、`warnings` 講出來。

輸出 JSON：`{ ok, mode:"prepared", plugin_version, plugin_root, items_count, has_items_section, has_context_section, warnings, cwd_inspection, grill, start_mode, run_dir, run_command, wait_command, stop_command, status_command, cwd, cwd_source, confirm_timeout_minutes, confirm_timer_cron, confirm_timer_target_local, goal_overflow, goal_prompt_length, anchor_path, progress_path, engine_model, engine_model_source, model_notice_zh, final_prompt, … }`。`ok:false` → 把 error 告訴使用者，停止。

**同一棵工作樹已有活著的 run 時不會擋**（使用者常在同一專案並行多個調整），但 JSON 會多 `active_runs_in_tree`（run id、pid、cwd）。回報「已啟動」時把它一併講出來（例：「注意：同一棵樹還有 2 個 run 在跑：…」），讓使用者知道有並行；不要自作主張停別人的 run。**並行時路徑不重疊不代表沒干擾**：共用的 DB、測試 DB／結果檔、dev server port、`git` 工作樹狀態都會互相污染。有並行時，任務書裡要寫明本 run 的範圍切分（只動哪些目錄／表／port）與「別的 run 可能同時在動什麼」，讓引擎遇到不是自己改的差異時不要去修它。

### 4. 啟動（看 `start_mode`）

**啟動前先說一句這輪用哪個模型**：把 `JSON.model_notice_zh` 原文講給使用者（例：「這輪引擎會用 claude-opus-5-5（跟著起它的這個對話）。」），再執行 `run_command`。模型的決定順序（`lib/engine.js` 的 `resolveEngineModel`）：準備時帶了 `--model`（2d 採納的建議）→ 用它；設定檔 `engine.model` 有寫 → 用它；都沒有 → 跟著起它的對話（準備時讀它 transcript 最後一則回覆的模型，記在 meta 的 `parentModel`）；這也讀不到 → 不帶 `--model`、用電腦預設。`engine_model_source`：`proposed`／`config`／`parent-session`／`default`。

**`direct`（預設，`goal.confirmTimeoutMinutes` = 0）**：不排 timer、不等確認。依序做三件事：
1. 用 Bash **前景**執行 `<JSON.run_command>`（就是 `--start`）：它把 runner 起成獨立程序、等 run 標成 running 就返回（幾秒），印 `{ mode:"started", status, runner_pid, wait_command, … }`。`ok:false` → 把 `error`／`runner_log_tail` 告訴使用者，停止。
2. **立刻**用 Bash、`run_in_background: true`、`timeout: 7200000` 執行 `<JSON.wait_command>`（見 4c）。**這一步不可省**：沒有它，引擎跑完不會有人通知這個對話。
3. 等 10–15 秒跑一次 `<JSON.status_command>`，看到 `goal_set: true` 才回報「已啟動」（步驟 5）；若 `goal_error` 非 null 或 `status` 已是 `failed`／`spawn_failed`，直接回報失敗原因。引擎被拒收是 0 回合幾秒內就結束的事，先講「正在跑」再收到死亡通知會讓使用者白等。使用者看到條件不對，隨時說「停」就跑 `<JSON.stop_command>`。

**不要再用背景 Bash 直接跑 `--run`**（0.7.x 以前的做法）：引擎會變成那個背景指令的子程序——Claude Code 的背景指令最長 2 小時（`timeout` 上限 7200000 毫秒），到時連引擎一起被殺；對話被關掉也一起死（2026-11-26 一個跑了 2 小時的 run 就是這樣斷的）。`--start` 起的 runner 不在對話的程序樹上：實測（2026-11-26）`claude -p` 正常結束、以及 `taskkill /T /F` 強制殺掉整棵 Claude 程序樹之後，runner 與引擎都還在跑。

**`confirm-timer`（設定檔設 ≥1 分鐘；無人值守模式不走這條，一律照 `direct` 啟動）**：排逾時 timer（prompt 是**文字指令**給未來的你，不是 `/goal`）：
```
CronCreate({ cron: <JSON.confirm_timer_cron>, recurring: false, durable: false,
  prompt: "[goal2 逾時自動採納] 使用者自 propose 後未回覆，視為採納完成條件。請立刻用 Bash 前景執行：<JSON.run_command>，接著用 Bash（run_in_background: true、timeout: 7200000）執行：<JSON.wait_command>，之後依 goal SKILL 步驟 4c 與 5 等待、回報。" })
```
**記下 timer 的 job id**，回報「已準備」並說明「`confirm_timeout_minutes` 分鐘內未回覆將於 `confirm_timer_target_local` 自動啟動」。收斂：同意 → `CronDelete` 後照 `direct` 的 1–3 步執行（`run_command` 再接 `wait_command`）；要改條件 → `CronDelete` → 重寫暫存檔 → 重跑步驟 3；取消 → `CronDelete`；逾時 → timer fire 照指令執行。

### 4b. 進行中：終止與看進度
- 使用者說「停」「終止」「取消」→ **先看有幾個活著的 run**：本對話只起過一個就直接跑 `<JSON.stop_command>`；本對話起過多個、或 `--list` 顯示同棵樹有多個 `alive_state: alive` 的 run，就列出各 run 的 `condition` 摘要與 run id 問「停哪一個」（這是消歧問題，不是步驟 5 禁止的結尾 offer）。`--stop` 會先核對 pid 身分再 `taskkill /T`／kill 群組、meta 標 `stopped`，帳本與 stream.jsonl 保留；JSON 有 `killed`、`alive_state`。`alive_state: stale`（pid 被別的程序重用）→ 只收狀態、沒殺東西，如實講；`unknown` → 工具拒絕動手：先再跑一次 `--status`（每次都會重探身分，PowerShell 慢半拍時第二次通常就明朗），仍不明就請使用者手動確認引擎已不在（工作管理員找 claude.exe），確認後跑 `--stop <run_dir> --force`（只把狀態收成 stopped、不殺任何程序；pid 仍是活著的 claude 時會拒絕）。**同一個 run 目錄只准啟動一次**：再 `--start` 會被拒，要重做就重新準備。背景中的 `wait_command` 會在幾秒內收到 `status: stopped` 的結果。**殺不到的東西**：引擎內用 `&`／`nohup` 起、已脫離父子鏈的 dev server、watch 程序不在這棵樹上，`--stop` 後提醒使用者檢查 port。
- 使用者問「做到哪」「進度」「還在跑嗎」→ 跑 `<JSON.status_command>`（不阻塞）。**回報要講人話，不准把 JSON 欄位丟給使用者**：第一句直接用 `summary_zh`（工具已組好：狀態＋回合數＋擋停次數＋壓縮次數＋最後一個動作＋最後一句），接著貼 `progress_md` 的「已完成」與「剩餘」兩節原文。欄位對照（要解釋時用）：

  | 欄位 | 白話 |
  |---|---|
  | `status` | `prepared` 還沒啟動／`running` 進行中／`done` 檢查器確認達成／`unverified` 正常結束但**沒有任何達成判定，不可當作達成**／`impossible` 檢查器判條件不可能達成而放行／`failed` 引擎拒收或異常結束／`stopped` 被終止／`timeout` 超過 `engine.maxMinutes`／`needs_user` 卡住、剩下的要使用者處理（已停止）／`budget` 花費達 `engine.maxBudgetUsd` 引擎自停、未達成／`unknown` stream 被刪無從判定／`spawn_failed` 起不來（含找不到 claude） |
  | `alive` / `alive_state` | 子程序此刻在不在：`alive` 在且身分對得上／`dead` 不在／`stale` pid 在但已是別的程序（引擎早已不在）／`unknown` 探測不到 |
  | `goal_verdict` | 結束後才有：`met`／`impossible`／`unverified`／`deferred`／`no_transcript`，來源是子程序 transcript 的檢查器紀錄，這才是「達成沒」的依據。`deferred`＝引擎在背景任務還在跑時結束回合，Claude Code 把檢查延後、-p 不會再叫醒它，判定從未發生（run 55a0／89c2／0296 都是這樣）；status 仍是 `unverified` |
  | `num_turns` | 引擎總回合數（結束後才有）；進行中看 `assistant_messages`（目前幾則回覆） |
  | `continuations` | 引擎的檢查器擋停、要求繼續的次數；0 表示還沒被打回過 |
  | `compactions` / `anchor_injections` | 上下文壓縮次數／壓縮後錨定注回次數（兩者應相等） |
  | `last_tool` / `last_text` | 引擎最後一個工具動作／最後一句話（它此刻在做什麼） |
  | `last_event_at` | 最後一個事件的時間，久沒動就可疑 |

### 4c. 等待（啟動後一定要做）

`wait_command`（`--wait <run_dir>`，預設最多等 100 分鐘一輪）用 Bash `run_in_background: true`、`timeout: 7200000` 執行。它結束時你會收到通知，讀它印的 JSON 看 `mode`：

| `mode` | 意思 | 你要做的 |
|---|---|---|
| `waiting` | 100 分鐘到了、引擎還在跑（`still_running: true`） | 用一句話告訴使用者進度（照抄 `summary_zh`），**然後立刻再背景執行同一個 `wait_command`**。不要停下來問、不要等使用者開口 |
| `ran` 且 `report: "yours"` | 引擎結束，回報權是你的 | 照步驟 5「引擎結束後」回報 |
| `ran` 且 `report: "already"` | 引擎結束，但已有別人接手回報（`already_reported_by`，例如看板已把結果送進這個對話） | 不要重複完整回報；最多一句「結果已在上面回報過」 |
| `lost` | runner 與引擎都不在、狀態卻還是 running（關機或程序被殺） | 把 `error` 告訴使用者，跑 `stop_command` 收狀態 |

為什麼一輪 100 分鐘：Claude Code 的背景指令最長 2 小時，逾時會被殺；留 20 分鐘餘裕。`--minutes` 可改（1–110）。

**對話不在時誰回報**：背景等待（`--wait`）每輪寫心跳（run 目錄的 `waiting.json`）。引擎結束時若沒有新鮮心跳（對話被關掉、等待被殺），結果會送回**起它的那個對話**（準備時記在 meta 的 `parentSessionId`）：
- 看板有開：看板發現後把「goal2 跑完了，請回報」送進那個對話（關掉的會重新打開），對話自己讀結果回報。
- 看板沒開：本 plugin 的 `hooks/pending-report.js`（UserPromptSubmit、SessionStart resume）在使用者下次於那個對話打字或重新打開它時，把同一段話塞給你——收到 `【goal2 跑完了】` 開頭的提示就先照步驟 5 回報，再處理使用者這次說的話。
- 只回報一次：等待、看板、hook 搶同一個 `reported.json`，搶到的才回報。

### 5. 回報使用者

**已啟動（direct）**：完成條件全文、這輪用的模型（`model_notice_zh`，啟動前已講過就不必重複）、run_dir、終止方式（說「停」即可，對應 `stop_command`）；並說「結束時這個對話會自動回報；對話被關掉也會在下次打開時補上」。
**已準備（confirm-timer）**：完成條件全文、`model_notice_zh`、timer job id 與自動啟動時間、run_dir、取消方式（`CronDelete <id>`）。

**引擎結束後**（`wait_command` 印的 JSON、或 `【goal2 跑完了】` 提示裡指的 result.json）：必含
- 達成與否：看 **`status` 與 `goal_verdict`**，不要只看 `goal_achieved`（它現在等於 `status === "done"`，而 done 的唯一來源是子程序 transcript 最後一筆 `goal_status.met === true`）。`unverified` 要明講「引擎正常結束但檢查器沒留下達成判定，不可當作達成，請看 result_text 與帳本核對」（2026-09-12 run 55a0 就是這樣：130 回合、12.62 USD、報告檔根本不存在，舊版卻回報達成）；`impossible` 講「檢查器判條件不可能達成」；`timeout` 講「超過時限被終止」；`budget` 講「花費達 N USD 引擎自停、未達成，實花 M USD；要續做重新準備（可調高 `engine.maxBudgetUsd`）」（2026-09-13 實測：引擎在**回合結束後**才對帳，`maxBudgetUsd` 0.05 實花 0.28 才停，result 為 `subtype: error_max_budget_usd`、`is_error: true`、`terminal_reason: budget_exhausted`、`errors: ["Reached maximum budget ($0.05)"]`——所以預算是「超過後下一個回合邊界停」，不是硬上限）；`unknown` 講「stream 被刪，看 `child_transcript`」。`goal_set` 為 false 代表引擎根本沒設目標，這是異常，要講。
- 回合數 `num_turns`、被推回去續行的次數 `continuations`、上下文壓縮次數 `compactions` 與壓縮後錨定注回次數 `anchor_injections`（壓縮發生但注回 0 次是異常，要講）、耗時、`total_cost_usd`
- `result_text`：引擎最後一則回覆（做了什麼／怎麼驗證／未完成項），**原文保留不摘要**
- `run_dir`（要追查看 `stream.jsonl`；`progress_path` 是進度帳本，長任務中途想知道做到哪就讀它）
- `status: needs_user` → **等使用者處理**，已停止、不再耗用額度。第一句就講「卡在哪、你要做什麼」；`needs_user_by`：`engine`＝引擎把能做的做完後自己停的，照帳本最上方【等使用者】（或【中止】）講；`watchdog`＝檢查器連續數次判未達成、引擎沒有新動作，被外層煞車停掉，講 `needs_user_reason`（檢查器說還缺什麼）與 `last_text`。再貼帳本的「已完成」。最後一句固定寫「做完後回來說『繼續』，會先查現況再接著做」（這是說明下一步，不算下面禁止的提問或 offer）
- `stopped: true` → 是被終止的，講清楚終止時做到哪（讀 `progress_path`）
- `permission_denials` 非 0 或 `ok:false` → 原文列出，說明可能要調 `engine.permissionMode`
- `terminal_reason` 不是 `completed` → 原文列出並解釋。已知：`rapid_refill_breaker`＝Claude Code 判定壓縮空轉（壓縮後 3 回合內又滿、連續 3 次）主動終止，通常是單次工具輸出太大或 `engine.autocompact` 設太小；`result_text` 會是引擎的英文說明，一併原文貼出

**回報格式——本機有 wtf plugin 時套它的重講紀律**（使用者已明確授權本 skill 在此步套用；wtf 本身是 `disable-model-invocation: true`，**不要**用 Skill 工具去呼叫它，也不要跑它的問寬度流程）：
1. JSON 的 `wtf.installed` 為 true → **不必讀整份 `wtf.skill_md`**（41KB，每次回報都讀是浪費），照這六條寫：先一句脈絡、一句話一件事、關係一律畫 ASCII 表格或箭頭圖、砍鋪陳與重複、事實一件不能少、證據原文逐字保留；寬度上限用 `wtf.terminal_width`（null 就用 80，不要問）。**優先序**：wtf 只管版面；「事實一件不能少、證據原文逐字保留、上面的必含欄位」是本 skill 的規則，兩者衝突時本 skill 贏（wtf 的「不為了完整而全部攤開」不適用於引擎結果）。
2. `wtf.installed` 為 false → 用上面的必含欄位以列點回報，**結尾固定加一行**（這是唯一允許的附註，不算 offer）：`回報格式想更精簡（一句一事、關係畫表、寬度貼合你的視窗）→ 裝 wtf plugin：/plugin install wtf@fulin-plugins，之後 goal 的回報會自動套用。`

**不發 LINE**（本 skill 沒有 LINE 收尾）。**嚴禁**在回報結尾追加任何提問或 offer。

## 運作原理（why）

- **子程序而非本 session**：本 session 的對話會被引擎佔用直到達成；子程序讓你在本對話保持可對話，且引擎的完整事件流留在 `stream.jsonl` 可追查。代價是子程序看不到本對話的上下文，所以任務原文與完成條件必須自足。
- **為什麼預設直接啟動、不等確認**：條件已經印給使用者看了，等確認只是多一段空轉；有 `--stop` 可隨時終止，錯了就停再改，比每次都等更省。要保守就把 `goal.confirmTimeoutMinutes` 設成 ≥1。
- **為什麼 timer 的 prompt 是文字指令**：它 fire 進來就是普通回合，你照指令起子程序即可；放 `/goal` 反而沒用。
- **`stopHookBlockCap` 預設 0**：官方引擎預設連續 8 次擋停就放棄；無人值守要的是做到達成，所以關掉上限（CLI 程式碼 `cap ?? 8`，`cap > 0` 才生效，0 就是不設限）。真正的煞車是 `engine.maxIdleChecks`（空轉）、`engine.maxBudgetUsd`／`engine.maxMinutes`（總量）。不用 `stopHookBlockCap` 擋空轉，是因為它連有在做事的續行也一起算。
- **背景任務會讓驗收落空（0.5.4 起處理）**：Claude Code 在 Stop 時若還有背景 shell／agent，會把 /goal 檢查延後（goal 的 Stop hook 暫時移出 registry、log `[goal] evaluation deferred — background work still running`），互動 session 稍後 check-in，**non-interactive（-p）不會**；-p 收尾預設只等背景任務 600 秒就終止（stderr `Background tasks still running after 600s; terminating`）。三個真實 run（55a0／89c2／0296）都是引擎把測試丟背景、結束回合「等通知」而落空。而且 -p 對背景 Bash 根本不等（只等背景 agent），回合一結束就退出並殺掉它們。goal2 現在：`hooks/bg-guard.js` 以 Stop hook 掛在子程序上，還有背景 Bash 在跑就 block 把引擎推回去等（最多 30 次；run 目錄有 `bg-guard-log.txt`），沒有才放行讓 /goal 檢查真的跑（實測 run 93b0：block 一次後等到通知、`met`）；子程序帶 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`（背景 agent 用）；anchor 明寫「有背景任務在跑不准結束回合、測試一律前景跑」；收尾偵測最後一次 Stop 的 hook 清單沒有 goal 檢查器 → `goal_verdict: deferred`。
- **達成判定的來源（0.4.0 起）**：`claude -p` 的 stream-json 裡**沒有**檢查器的判定；它只寫在子程序自己的 transcript（`~/.claude/projects/<cwd 編碼>/<child_session_id>.jsonl`）的 `attachment.type === "goal_status"`：Goal set 當下一筆 `sentinel:true`，之後每次 Stop 檢查一筆 `met:true/false`，判「不可能」時 `failed:true`。engine.js 結束時去讀最後一筆決定 `goal_verdict`／`status`。舊版用「exit 0 且 subtype success」推定達成，會把「檢查器根本沒跑就 end_turn」的 run 記成 done（實例 55a0）。實測（2026-09-12）：條件寫「Z 槽下某檔存在」→ 檢查器擋 2 次、引擎跑去 `subst` 造出 Z 槽達成（所以 bypassPermissions 下它會為了達成改系統狀態，條件要寫清楚不准動什麼）；條件註明「不可能達成」→ 檢查器 `failed:true` 放行、0 次擋停。
- **引擎不再跟著對話死（0.8.0 起）**：0.7.x 以前 runner 是背景 Bash 的子程序，2026-09-13 實測主程式（headless `claude -p`）一退出 runner 與引擎就一起消失；2026-11-26 一個 run 跑滿背景指令的 2 小時上限被砍。0.8.0 的 `--start` 用 detached 起 runner（Windows：DETACHED_PROCESS＋新程序群組、不進「父程序結束就殺」的 job；macOS／Linux：setsid），啟動者立刻結束，runner 的父程序就不在了。2026-11-26 Windows 實測兩種情況 runner 與引擎都存活：`claude -p` 正常結束、`taskkill /T /F` 強制殺掉整棵 Claude 程序樹（同一個 Bash 裡的 `sleep` 一起死了）。**代價**：關掉 Claude Code 不會停掉引擎，要停一律 `--stop`；能自動停它的只有 `maxIdleChecks`、`maxMinutes`、`maxBudgetUsd`。macOS 未實跑（HYPOTHESIS：setsid 後不在 Claude Code 的程序群組裡，行為應相同）。
- **成本**：每次 run 是一個獨立 session，任務再小也有固定開銷（實測極簡任務約 0.8 USD）；預設跟著起它的對話的模型，所以想省可以先把對話切成小模型再叫 goal，或在設定檔固定 `engine.model`。
- **壓縮空轉熔斷（實測）**：`engine.autocompact` 設 100000 且每回合灌 25KB 工具輸出時，Claude Code 在第 3 次壓縮後以 `rapid_refill_breaker` 終止（「Autocompact is thrashing」）。這是引擎的保護，不是漂移；錨定在那三次壓縮都正常注回、沒有重做。對策：不要把 autocompact 調太小、任務裡讀大檔要分小塊、必要時提高 autocompact。
- **4000 字元上限算的是整段 prompt，不只第一行**（2026-09-12 實測：第一行 156 字、整段 6368 字 → `Goal condition is limited to 4000 characters (got 6361)`，0 回合 0 成本就退；使用者實際踩到 got 12511）。所以 `/goal` prompt 只放條件＋一句指向錨定區，任務全文、工作清單、帳本規則全走 anchor.md 的系統提示；`lib/goal-head.js` 與 `engine.js` 對整段 prompt 做 ≤3900 硬檢查，超過直接報錯不上車。條件本身超長 → 第一行換指針句、全文放 anchor「完成條件全文」，並要求引擎第一則回覆先把它貼進對話（檢查器在對話裡看得到）。summary 若出現 `goal_error` 就是引擎拒收，`ok:false`、`goal_set:false`。
- **長任務防漂移（上下文壓縮後不忘目標）**，三層缺一不可：
  1. `anchor.md`（完成條件＋任務全文＋帳本規則）用 `--append-system-prompt-file` 放進子程序的**系統提示**——系統提示每回合重送，壓縮只動對話紀錄，碰不到它。
  2. `progress.md` 進度帳本：引擎 prompt 規定開工先拆里程碑寫進「剩餘」、每完成一項就搬到「已完成」附證據；壓縮後或不確定時先讀 anchor 與帳本再動手。
  3. `hooks/compact-anchor.js`：engine.js 用 `--settings` **只對這個子程序**掛 SessionStart（matcher `compact`）hook，壓縮一結束就把「完成條件那一節＋帳本＋任務書外置檔路徑」以 additionalContext 注回（不重送整份 anchor——它本來就還在系統提示裡），並在 run 目錄記 `compact-log.txt`。`source !== "compact"`、沒有 `GOAL2_RUN_DIR`、任何錯誤一律靜默放行。
  **任務書外置時**（使用者常把 10–20KB 任務書放在某個 .md，anchor 只寫「先讀那個檔」）：壓縮後最容易丟的就是那份檔的細節，hook 會把錨定區「任務全文」提到的檔案路徑列出來要求重讀；任務書裡的禁令／規範若非常重要，仍建議直接貼進任務原文，讓它進系統提示。
  另外引擎自己的完成條件存在 app state（不在對話裡），壓縮不影響驗收，所以就算敘事漂了，做不到條件也停不下來。

## Non-goals
不發 LINE、不算 quota、沒有 plain 模式、不在本 session 內跑引擎。

## 注意
- 只用 CronCreate 排逾時 timer，不可用 SQL 偽造；`CronList` 可查。
- cron 到點時你正在打字或 Claude 正在跑：排程器只在 REPL idle 時 fire，會等下一個空檔，不會漏掉（依 CronCreate 工具說明）。
- 背景的 `wait_command` 最多 100 分鐘就會回來一次（`mode: waiting`），引擎跑很久是正常的，照 4c 再等。要中途停一律用 `--stop`（會殺整棵樹、把狀態收好）。**TaskStop 那個背景等待不會停掉引擎**（0.8.0 起引擎是獨立程序），只是沒人等了——結束時會改由看板或 hook 送回這個對話。
- **`~/.claude/goal2/runs/` 是全機共用、跨 session 的。禁止用 rm／rmSync 整批清它**——別的 session 可能正有 run 在跑，刪了它的 run 目錄會讓那個引擎的帳本、stream、summary 全部消失（2026-09-12 實際發生）。要清一律 `goal.js --prune`（只清已結束且程序不在的），想先看會刪什麼加 `--dry-run`。**plugin 附 `hooks/runs-guard.js`（PreToolUse）會直接攔**：對 runs 目錄的整批／萬用字元／迴圈式刪除、`--prune --keep-hours <2` 都過不了，只有指名完整 run id 的單筆刪除放行。
- 幫使用者查「現在有哪些在跑」用 `--list`（看 `alive_state`，`stale` 代表 pid 已被別的程序重用、引擎早就不在）。
- `status: running` 但 `alive_state: dead/stale` 的 run 是 runner 被殺、關機留下的殘骸，不會自己變 done：用 `--stop` 收掉狀態（不會殺到別人），結果看 `child_transcript`。
- 安裝版本（`plugin_version`／`plugin_root`）與 repo 工作樹不一致時，以安裝版的行為為準，先升級再套本文件描述的流程。
