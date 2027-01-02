# Harness 制度總覽（導航頁）

> 建立：{{YYYY-MM-DD}}，由 harness plugin 的 `/harness:init` 產生。
> 用途：讓 Claude（不論用哪一級模型）照同一套規則穩定地自己把事做完。workspace 根的 `CLAUDE.md` 會指引 Claude 來讀這個目錄。
> 這裡放的是開發流程的基本規則（做事紀律、依本專案調整過的判斷標準、各角色的分工、會自動擋下危險動作的檢查）加上 init 時查證過的本專案事實。它是基本架構加上讓它越用越完整的方法，還不是成熟的 harness：因特定事故而定的規則、踩坑紀錄、自動測試、每個模組測到哪裡的登記（形狀見 `05-knowledge-protocol.md` §5.1），要從本專案自己踩過的坑累積，方法見 `05-knowledge-protocol.md` 的「升格協議」一節。

## 檔案清單與用途

| 檔案 | 用途 | 誰在什麼時候讀 |
|------|------|----------------|
| `02-model-dispatch.md` | 派工規則：什麼工作用哪一級模型、哪些情況主對話必須交給 agent 做而不自己動手、派工單必寫的三件事（目標、驗收條件、回報格式）、寫程式的和驗收的不能是同一個 | 主對話每次要派工或卡關時 |
| `03-judgment-matrix.md` | 判斷規則：什麼情況該停下來換方法、怎樣才算做完、哪些情況要停下來問使用者 | 所有模型；卡關時、說「做完了」之前、想問使用者之前 |
| `04-delegation-templates.md` | 派工單範本 | 主對話派 agent 前，複製後填空 |
| `05-knowledge-protocol.md` | 哪些檔案改之前要先問、踩坑怎麼記、定期健檢清單、同類坑重複出現時怎麼寫進正式規則、產物放哪、變更紀錄寫哪、01／06 何時建 | 踩坑後要記錄時；想改本目錄任何檔案時 |
{{註解規範那一題選「建」時加這一列；選「沿用」也加，檔案欄改寫既有文件的路徑（例：`../../docs/comment-rules.md`（沿用既有）），用途欄依既有文件實際寫了什麼改寫（只寫它真的有的內容，例：它沒有處理 doc 註解工具的那一節、init 也沒補，就不寫「編譯器或 linter 要求寫 doc 註解時怎麼處理」）；選「不建」才刪本行：| `07-comment-guide.md` | 程式註解怎麼寫、哪些註解算缺陷（不補空殼 doc、不留 AI 參與痕跡）、編譯器或 linter 要求寫 doc 註解時怎麼處理 | 寫程式的 agent 動手寫或改註解前；審查的 agent 審註解時 |}}
{{有產生本機覆寫說明時加這一列，否則刪本行：| `local-overrides-guide.md` | 本機覆寫每個檔該填什麼值、漏補時的症狀、開新工作樹後的自檢指令（清單「哪些檔」的正本仍是 `.claude/local-overrides.yml`） | 服務起不來、端點整批回授權錯誤、測試信寄出去這類環境異常時（03 A9）；開新工作樹或新分支後 |}}
{{動手前必讀那一題有規則檔選「精煉成自有正本」時加這一列，否則刪本行：| `review-rules.md` | 精煉自 <原檔路徑> 的規則（原檔是給別的 AI 工具讀的，Claude 不直接讀）＋已知矛盾表 | 寫程式的 agent 動手前；審查的 agent 照「改到哪類檔就照哪份規則審」表審 |}}
| `CHANGELOG.md` | 本目錄各檔的變更紀錄，依檔名分節（指令檔本身不放 changelog，理由見 05 §4） | 想知道某條規則何時、為何改的時候；健檢提醒 hook 讀 `## 05-knowledge-protocol.md` 節算上次健檢日 |

**本目錄以外、init 一起建立的東西**：

| 位置 | 用途 | 誰在什麼時候讀 |
|------|------|----------------|
| `.claude/agents/` | 開發流程各角色的 agent 定義（{{本專案用到的 agent 名單，名稱加中文職稱}}） | 派工時由 Agent tool 載入；改職責前先讀 |
| `.claude/hooks/` ＋ `{{settings 檔：單人＝.claude/settings.local.json、團隊＝.claude/settings.json，照 Phase 3 Q4 只寫實際那一個}}` | 自動檢查：Claude 每次執行指令或派工前自動跑，命中就擋下（{{已安裝的每項檢查，各一句講它擋什麼}}） | 被擋時看擋下訊息；健檢時拿來試跑 |
| workspace 根 `GLOSSARY.md`（沒有就讀 `CONTEXT.md`） | 本專案特有詞彙表（詞是什麼，不是怎麼做） | 每個角色開工前必讀（派工檢查會擋漏列的）；詞義不清、詞義衝突時當場查與補 |
{{有裝學習迴路（形狀目錄第 31～35 列）時加這一列，否則刪本行：| `.claude/harness/learning/`（不進版控，第一次背景整理時才建立） | 學習迴路的紀錄：每次背景整理的帳本、自動寫入的與要問使用者的建議（先篩過）、用量計數。整理是背景另開一個只能讀檔的 Claude 讀這段對話提建議，由 `.claude/hooks/learn-promote.js` 照 05 §1 分級寫入 | 開對話第一行的回報讀它；`node .claude/hooks/learn-pending.js list` 看清單；要加規則時 Claude 會在對話裡附全文問你，回「要」或「不要」就好 |}}
{{有產生 `.claude/rules/` 時加這一列，否則刪本行：| `.claude/rules/`（{{逐份列：檔名＋paths}}） | 只跟特定程式區域有關的規範：Claude 讀、寫、改到 paths 相符的檔時才整份載入（沒寫 paths 的每個 session 都載入）；目錄裡只放規則檔 | 自動載入，不必先讀；改規範直接改對應的檔，新增或刪掉一份時同步 CLAUDE.md 路由表與本表 |}}
{{有 skill 宣告 `paths:` 時加這一列，否則刪本行：| 宣告 `paths:` 的專案 skill（{{逐支列：名稱＋paths}}） | 改到 paths 涵蓋的檔之前要先載入的規範；{{裝了 guard-required-skill 時寫：沒載入就改會被擋下，擋下訊息會說先讀哪個檔、再載入哪支；沒裝時寫：只會把名稱列進可用清單，不保證被讀}} | 改相符的檔之前；要讓某支 agent 啟動就帶著，寫進它定義檔的 `skills:`（只在這個 session 已讀過相符的檔時生效） |}}
| `.claude/harness/init-answers.json` | init 時每一題的答案（問了什麼、答了什麼、哪天、是不是我先替你決定的） | 重裝 harness 時當每一題的預設答案；想知道當初某個設定為什麼這樣選時查 |
| workspace 根 `FLOWS.md` | 跨模組流程圖（只收出過問題、或橫跨兩個以上模組的流程） | 要改到已收錄流程的任何一段之前必讀 |
| `tests/Project_Detail/PROJECT.md` | 測試時踩過的坑與測試設計知識 | 測試用的 agent（qa-engineer）開工前必讀 |
{{選裝 skill 那一題有選、或有產生本機覆寫說明時加這一列，否則刪本行：| `.claude/skills/<每支實際建立的 skill>/` | 選裝的專案 skill（{{逐支列：名稱＋一句做什麼＋什麼時候會被叫到}}）；每支的變更紀錄在同目錄 `CHANGELOG.md` | 碰到它 description 寫的情境時，Claude 自動叫用；架構保養這類高成本的只有你明說才跑 |}}
| 變更紀錄檔：`.claude/agents/CHANGELOG.md`、workspace 根 `CLAUDE.changelog.md`／`GLOSSARY.changelog.md`（沿用舊檔名時 `CONTEXT.changelog.md`）／`FLOWS.changelog.md`、`tests/Project_Detail/CHANGELOG.md` | 上面各檔的變更紀錄（規則見 05 §4） | 改了上面任一檔時補一行；想查某段何時改的時候 |

（沒有 `01-diagnosis.md`（專案痛點診斷）與 `06-handover-letter.md`（交接信）：這兩份要等本專案累積出自己的問題才寫得出來。何時該建、照什麼結構建，見 `05-knowledge-protocol.md` §7。）

## 生效範圍限制（實話）

{{照實填，用白話寫兩件事：①開 session 時那段「本專案有制度層」的提醒從哪裡來——由 harness plugin 提供（要在本專案啟用 harness plugin），或寫在本專案 .claude/settings.json 裡；②自動檢查只在 workspace 根（{{路徑}}）開 session 時才會跑，在子 repo 裡開 session 時，CLAUDE.md 仍會被讀到（上層目錄的也會讀），但自動檢查不會跑。}}

`.claude/hooks/` 裡的自動檢查是 init 當下**從 harness plugin 複製過來的**，之後屬於本專案：可以自己改，代價是 plugin 更新時不會自動同步過來（要同步就對照 plugin 的 `hooks/templates/` 手動合併）。自動檢查本身出錯時放行並印出錯誤，不會把工作卡死；代價是它壞掉時不會主動告訴你規則已經失效，所以定期健檢要拿它試跑一次（見 `05-knowledge-protocol.md` 的「定期健檢」一節）。

## 修改權限

本目錄的檔案改之前要先問過使用者（團隊則走 PR 審查）；只有在 `04-delegation-templates.md` 新增模板可以直接改，但要在當次回覆講明改了什麼、為什麼。完整分級見 `05-knowledge-protocol.md` 的「檔案分級制」一節。

變更紀錄見同目錄 `CHANGELOG.md` 的 `## README.md` 節
