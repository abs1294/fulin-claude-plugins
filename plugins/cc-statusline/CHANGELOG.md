# Changelog

本檔記錄 cc-statusline 的版本變更，格式依 [Keep a Changelog](https://keepachangelog.com/)。

## [1.23.0] - 2027-01-02
### Added
- **Codex、Copilot、Gemini、Antigravity 的用量也有金額和每日明細。** 以前每月檔只有整月的 token 總數，現在每次模型呼叫都記到它自己的那一天、模型和角色，子代理派了幾次也分得出來，所以看得出哪一天、哪個模型花最多。看板的戰情室靠這個把四家的頁做得跟 Claude 一樣。
  - 金額照 2027-01-02 的官方 API 牌價換算，不是實際被收的錢。Copilot 用它自己回報的點數（1 點＝$0.01），沒回報的才照牌價。
  - 牌價表上沒有的模型，用同一類裡版本最近的價格並標成暫估；同類也沒有的不算錢，也不當成 0 元。
  - 一次送超過 27 萬 2 千 token（OpenAI）或 20 萬（Gemini 3.1 Pro）會加價，照官方規則算。
  - 每個對話多了壓縮次數、最近一次的 context、訊息數；Gemini、Antigravity 不回報壓縮次數，留空。
- 第一次蒐集會把還在的紀錄全部重讀一次。紀錄檔早就刪掉的對話，token 留著，但分不出模型，沒有金額。

## [1.22.0] - 2026-12-28
### Added
- **蒐集這台電腦上所有 Antigravity CLI（Google 的 `agy`）的用量。** `scripts/antigravity-usage.js --refresh` 讀 Antigravity 自己的對話資料庫，每月一份 token 與訊息數，寫在 `usage-data/antigravity/`，格式跟 Gemini 那份相同。不只看板上開的，這台電腦上每一個 Antigravity 對話都算。不含對話文字、不估金額。
  - `in` 包含從快取讀的 token（另列在 `cached`），所以 `tokens` 就是 Antigravity 自己回報的合計。拿同一個對話連跑三輪的回報（24,535、49,759、25,144）逐輪對過，相同。
  - 不動 Antigravity 的檔：把資料庫複製到暫存資料夾再讀，讀完就刪。只讀有變的對話。
  - 讀不懂的對話（Antigravity 改版、資料不完整）這次不算，在結果的 `failed` 回報幾個，不會寫出猜的數字。
  - 要 Node 22.13 以上。版本不夠時不讀，結果裡寫明原因，以前算過的數字留著。
  - **從別的對話分岔出來的對話不重複算。** 看板的「編輯重送」會請 Antigravity 從原對話接出一個新對話；新對話的資料庫一開始就帶著原對話到分岔點為止的步驟（逐位元組相同）。每個步驟都記著是哪個對話做的，所以只算自己做的，複製來的留給原對話那一份算。拿 4 個一個接一個分岔出來的真對話量過：實際 6 則訊息、150,531 tokens（Antigravity 自己逐輪回報的合計），一個檔一個檔全算會變成 10 則、249,709；修正後是 6 則、150,531。這台電腦 30 個對話、19 則訊息，兩種讀法每個對話都對得上。原對話在被讀到之前就從 Antigravity 那邊清掉的話，複製來的那一段哪裡都不會算到。
  - 每一則送出的訊息都算一次 `turns`；Gemini 那份會扣掉指令，這裡沒有扣（不讀訊息文字就分不出來）。
  - 只在 Windows、agy 1.6.4 上實測過，而且當時的對話都不是從終端機互動畫面開的。macOS、Linux 的資料夾位置是照 `agy` 的說明推的，沒有實跑。子對話（一個對話再開出去的對話）這台電腦沒有樣本，算法是照欄位名稱推的：token 算進最上層的對話。
  - 讀這一份的畫面：看板 0.110.0 起戰情室的「Antigravity」卡片。狀態列不顯示它。
- **Antigravity 也每天自動對帳。** 跟 Codex、Copilot、Gemini 一樣一天一次：用資料庫裡另一張表把每個對話再算一次，對不上的先自動重讀，還對不上才寫進 `usage-data/antigravity/check.json`。

## [1.21.0] - 2026-12-27
### Added
- **查得到 Antigravity（Google 的 `agy`）的剩餘額度。** 有人請它查時（看板額度卡的 ↻、看板上 Antigravity 對話每一輪結束），它跑 Antigravity 自己的 `agy usage`，把「每週額度剩多少、什麼時候重置」寫進 `antigravity-limits.json`，格式跟 Codex 那份相同。
  - 不跑對話、不讀 Antigravity 的登入檔；是 Antigravity 自己的程式回答自己帳號的數字。約 1.5 秒。
  - 沒有背景排程：沒人請它查就不會啟動 `agy`。30 秒內查過不再查。
  - 沒裝或沒登入時寫的是原因（「Antigravity 沒有回報額度：可能還沒安裝或還沒登入…」），不是 0。
  - 在 agy 1.6.4、Windows、已登入的帳號上實測過，只看過「每週」這一種額度。沒登入時、額度用完時它印什麼，以及別種方案有沒有別的額度，沒有實測到；看不懂的行會跳過，不會寫出錯的數字。macOS 沒有實跑。

## [1.20.0] - 2026-12-24
### Added
- **蒐集這台電腦上所有 Gemini CLI 的用量。** `scripts/gemini-usage.js --refresh` 讀 Gemini 自己的紀錄，每月一份 token 與回合數，子代理的也算。Gemini 預設 30 天清掉自己的紀錄，算過的會留著。不含對話文字。
- **Codex、Copilot、Gemini 也每天自動對帳。** 用另一種算法把每個對話再算一次，對不上的先自動重讀，還對不上才寫進各家的 `check.json`。看板戰情室用它。

### Fixed
- **看板 0.96.0 到 0.97.1 又讀得到 Codex 和 Copilot 的全機用量。** 1.19.0 起它們找不到收集程式，戰情室退回只算看板上開的。
- **接續舊對話的 Codex 用量不再少算。** 接續後 Codex 的累計會從頭算；新的第一次比舊的累計還大時，以前只算到差額。更新後會自動重讀還在的紀錄補正。
- **每日對帳遇到不合格式的用量資料時，不再整個對話檔跳過。**

## [1.19.0] - 2026-12-24
### Added
- **每天自動對帳。** `scripts/usage-check.js` 一天一次用另一套讀法重讀原始對話，跟用量紀錄逐則、逐欄比對，把每個月少記、漏記、重複幾則、差多少 tokens 和費用寫進 `usage-data/check.json`。發現少記或漏記會先自動補回再比一次；更新後還沒重開的對話仍跑舊版程式、會少記，也由這一步補上。看板戰情室用它。
- **蒐集這台電腦上所有 Copilot CLI 的用量。** `scripts/copilot-usage.js --refresh` 讀 Copilot 自己的紀錄，每月一份 token、點數、高階模型請求與回合數。不含對話文字。
- **Codex 用量多記「沒回報 token 的回合數」。** 中途停掉或失敗的回合，Codex 不會寫下用了多少，現在數得出有幾次。

### Fixed
- **每則回覆的輸出 tokens 不再少算。** 同一則回覆在對話紀錄裡會寫好幾次，第一次常常是剛開始回答時寫的，輸出只有個位數；以前只留第一次，現在每個數字取最大的。少算的幾乎都在子代理。更新後第一次收集會把還在的對話紀錄全部重讀一遍，補正以前的月份（對話多的電腦約一到兩分鐘，在背景跑）。
- **回答到一半被拒、換模型重答的，兩次都算。** 以前只算最後一次；現在每次嘗試照它自己的模型計價。

## [1.18.0] - 2026-12-24
### Added
- **蒐集這台電腦上所有 Codex 的用量。** `scripts/codex-usage.js --refresh` 讀 Codex 自己的執行紀錄，每月一份 token 與回合數，分來源（看板、Claude Code 裡叫的、codex exec、終端機）與專案。不含對話文字、不估金額。看板戰情室用它。

### Fixed
- **第二個帳號的用量有帳號標記了。** 看板切到別的帳號時，hook 給的對話紀錄路徑在那個帳號的資料夾底下（連結回同一份），以前被當成不是自己的檔，整個帳號一筆都沒標記，戰情室顯示 0 次。
- **全掃先讀到的紀錄也標得出帳號。** 以前每 10 分鐘的全掃搶在 hook 前面讀到的就沒有標記，約占四成；現在照那個對話自己的 hook 說過的帳號標。從沒說過的照舊留空。

## [1.17.0] - 2026-12-21
### Added
- **Codex 額度主動查：provider 模組向 Codex 自己的 app-server 問。** 以前只能讀 Codex session log 裡上次回覆的 `rate_limits` 快照，按 ↻ 也只是重讀舊紀錄。現在 `hooks/limits/codex.js` 先用 `account/rateLimits/read` 向 Codex 自己的程序查即時額度（不跑回合、不花額度、不讀它的憑證），寫回同一個 `codex-limits.json` 形狀；問不到（舊版 CLI、沒裝、逾時、管線斷掉）退回 log 快照，回答形狀漂移（沒窗）也不會洗掉舊窗；程序問完就結束、逾時強制結束。背景蒐集只在數字缺失或太舊時才問，不會每次回覆都啟動 Codex。查額度一律在 cc-statusline 的 provider 模組，看板只讀檔。

### Fixed
- **Codex 額度部分回答不洗窗，訊號不丟。** 主動查只回部分視窗長度時，還在計時的舊窗保留，不讓 5 小時列消失；多桶回答取 `codex` 桶，`spendControlReached`／`ordinaryUsageAllowed:false` 映射成已達上限；`hasCredits:false`＋`balance:null` 是沒買過加值點數的常態、不當用完，同狀態寫成 `balance:"0"` 且視窗都已重置／未計時也一樣；主動查失敗（沒登入等）拉長下次主動查間隔（10→60 分鐘退避，↻ 不受影響），問完程序回收完才回報、不留孤兒；只回部分視窗時只保留還在計時的舊窗（未計時的舊窗不沿用、換方案不帶），合併後的時間照最舊那份、不把舊數字寫成剛剛；主動查沒回 `planType` 不繼承舊方案。介面檔加 `source`（asked／log），`v` 不升（舊讀取端忽略未知欄位）。查不到的原因涵蓋沒裝／版本太舊／未登入。
- **每個額度窗帶自己查到的時間，舊紀錄補得回窗。** 主動查只回部分視窗、舊窗補回來時，每一窗寫自己的 `at`，讀取端每列照自己的時間標年齡，剛查到的數字不再被標成補回來那一窗的年齡；整份的 `at` 照舊是最舊那份。舊紀錄沒記方案名、這次回答有方案名時，還在計時的舊窗可以補回來（以前要求兩邊都有方案名，那種紀錄的 5 小時列永遠補不回）；方案不同、或回答沒回方案，照舊不帶。點數餘額寫進介面檔一律是數字，來源寫成字串也換成數字，同一筆餘額不再因寫法不同被判成兩種。

- **主動查退避不被洗掉，`$CODEX_BIN` 真的讀，問完程序回收到底。** 主動查退避不再被新 log 快照洗掉：退避期間 log 蒐集照常寫新數字，失敗次數與下次主動查時間保留，間隔真的拉長到 60 分鐘（以前每次 log 更新就歸零、永遠停在第一階）。`$CODEX_BIN` 真的讀：失效的 `$CODEX_BIN` 不再遮住可用的 `$SESSION_BOARD_CODEX`，`~/...` 照家目錄讀，裸名照 PATH 找。介面檔 `v` 規則三個蒐集器一致（加欄位不升 `v`，account-limits 檔頭原本寫反）：重寫不降 `v`、不洗掉新版加的欄位。問完回收到底：Claude 額度 asking 跟 Codex 一樣，程序不走就強制結束並等它真的結束才回報，蒐集器 `process.exit` 不留孤兒；回收與逾時計時器都不 unref，裸程序也跑得到。

## [1.16.6] - 2026-12-20
### Fixed
- **Codex 額度蒐集讀 log 的成本降下來。** 以前每個 log 先讀尾端 2MB，48 個 log 一次蒐集最多讀 96MB，還把尾端每一行額度快照都解析一遍；現在先讀尾端 256KB（快照跟著每次回覆寫，本來就在尾端附近），找不到才往前倍增擴段（上限照舊 8MB），而且已經找到更新的快照之後，其他 log 裡不可能贏的快照行只看時間戳就跳過、不再整行解析。48 個 log 照舊全部看完、取時間最新的一份，檔案修改時間不代表快照新舊的規則不變。

## [1.16.5] - 2026-12-20
### Fixed
- **只有點數／已達上限、沒有額度窗的 Codex 快照不再被丟掉。** 點數制方案的快照 `primary`／`secondary` 是 null、只有 credits（或已達上限），以前蒐集器當成沒有數字，額度卡永遠未知；現在照實存，空殼點數照舊不算。快照的 `resets_at` 若是毫秒、`timestamp` 若是 epoch 數字，也照實讀，不再因為形狀不同整筆跳過。
- **沒裝 Codex（沒有 session log）時，Stop hook 不再起蒐集程序。** 以前每五分鐘起一個 node 程序去蒐集、找到空的就結束；現在先看 Codex 的 sessions 資料夾在不在，不在就什麼都不起、也不寫 claim。

## [1.16.4] - 2026-12-19
### Fixed
- **Claude 額度蒐集 claim 鎖重試窗同樣加到一秒**，跟 Codex 蒐集一致。

## [1.16.3] - 2026-12-19
### Fixed
- **provider 蒐集的驗形狀擋下空殼。** `collect` 回傳沒有視窗、只有空殼 `credits`（沒說有點數、不是無限、餘額也不是數字）或只有空白的 `reached` 時，以前會被當成查到了數字寫進介面檔；現在當這次沒查到，舊數字留著或寫查不到的原因。餘額不是數字（或數字字串）就當沒回報，不再原樣存一個判讀不了的字串；`reached` 前後空白去掉。Codex 快照裡的空殼點數、空白已達上限同樣讀成沒有。
- **hook 搶蒐集 claim 鎖的重試窗加到一秒。** 以前只等 200 毫秒，機器忙或 Windows 上寫檔慢時，持鎖的那個還沒做完就放棄、這次蒐集默默跳過；現在等滿一秒。對應測試改成等子程序就緒才開始計時，不再因為子程序啟動慢而假失敗；account-limits 測試的「沒有 quota 列」斷言也不再被 repo 分支名裡的 `-quota` 誤觸。

## [1.16.2] - 2026-12-19
### Fixed
- **Codex 額度蒐集再修一輪邊界。** 掃描涵蓋最近 31 天的日期資料夾，月視窗幾週前的最後一份快照也找得到（最新 48 個 log 的上限照舊，文件明說快照只在更舊 log 裡時看不到）。介面檔裡若有未來的 `at`，下一次蒐集會修掉，不再被它凍住永遠不更新。同長度視窗重複出現時先取還在計時的，過期的 100% 不再遮住還在跑的 40%。hook 觸發蒐集時若啟動失敗，會清掉 claim 不擋住下一次；搶 claim 鎖會短暫重試。重查時若顯示的是舊數字（剛蒐集過、或這次找到的比現有舊），回覆的說明照實寫。
- **provider 模組的 `collect` 回傳由 runner 驗形狀。** 未來的時間、百分比超出範圍、視窗不是陣列、回傳 Promise 這類不合契約的結果一律當這次沒查到，舊數字留著，不寫壞掉的介面檔；方案名稱正規化（去空白、小寫）。
- **更正上一版 `CODEX_HOME` 的說法。** 蒐集端把相對路徑從家目錄算，每次蒐集看同一個資料夾；但 Codex 本人可能從它執行的工作資料夾算相對路徑，兩邊保證一致的只有絕對路徑或 `~` 開頭。Windows 的 `C:cx`（drive-relative）和 `\cx`（root-relative）現在從家目錄所在磁碟算，不再拼成怪資料夾名。

## [1.16.1] - 2026-12-19
### Fixed
- **Codex 額度蒐集的邊界情況修齊。** 蒐集掃完最近 14 天日期資料夾裡最新 48 個 log、取時間最新的一份快照（不再看到一份夠新的就停，檔案修改時間不代表快照新舊），log 尾端分段往前讀到 8MB；時間戳在未來的快照不採；`CODEX_HOME` 相對路徑一律從家目錄算，看板、終端機 hook、按 ↻ 指到同一個地方。重查契約三家一致：30 秒節流（`tried` 在未來也算剛查過，不繞節流）、這次沒查到新數字但舊數字還在回 `ok` 加說明且不蓋掉舊數字、查到了但寫不進檔案回錯誤；provider 全部重查時每一家寫自己的檔，不共用。hook 觸發蒐集先寫下 claim 再啟動，一陣 Stop hook 只啟動一個蒐集程序。看板 Codex 回合結束也會觸發蒐集（入口寫在 docs/data-boundary.md）。

## [1.16.0] - 2026-12-19
### Added
- **Codex 的帳號額度也由 cc-statusline 蒐集。** 讀 Codex 自己 session log（`~/.codex/sessions/` 底下的 rollout 檔）尾端的 `rate_limits` 快照，只取額度數字，不讀對話內容，寫成公開介面 `state/codex-limits.json`（5 小時／7 天視窗、重置時間、方案、`at` 是那次回覆的時間）。回覆完在背景蒐集（最多 5 分鐘一次），`node hooks/provider-limits.js --refresh codex` 立即蒐集。session-board 切到 Codex 時額度卡畫的是 Codex 真的額度條，不再是「額度未知」。
- **額度蒐集做成可插拔的 provider 模組**（`hooks/limits/`，一家一個檔，統一介面：蒐集、回傳視窗與重置、或查不到的原因）。Claude 沿用既有查法、Codex 新做；Copilot 和 Gemini 查過了：剩餘額度都要讀使用者在那家登入檔裡的憑證去打未公開端點，不讀別人的憑證，所以明寫查不到的原因。未來新增一家只要加一個模組，步驟寫在 docs/data-boundary.md。

## [1.15.3] - 2026-12-15
### Changed
- **5h-quota 與 7d-quota 的顏色只看用得比時間快不快，跟看板同一套。** 以前用量到 50% 就黃、80% 就紅，再跟速度取較嚴的那個，週期快結束時用量本來就高，看起來像警告，跟看板左下額度條的顏色也會不一致。現在只看速度：用量超過這個週期已經過去的時間比例變黃，高出 20 個百分點以上變紅；週期剛開始、時間還沒過 10% 時先不判斷，沒有重置時間也不判斷。唯一的例外是用到 100%：那不是預警，是已經不能用了，所以一律紅色。context 那條的顏色沒變，照舊只看用量。

## [1.15.2] - 2026-12-11
### Changed
- docs/data-boundary.md 補上 Codex／Copilot 用量怎麼加總才不會重複算：Codex 回報的是整個對話的累計，看板照累計顯示、不再自己加一次；Copilot 回報的是一次一次的，才逐次加。只是文件補充，程式沒變。

## [1.15.1] - 2026-12-11
### Changed
- docs/data-boundary.md 新增「非 Claude provider 的用量」一節：session-board 自己啟動的 Codex／Copilot 回合用量只做該對話的累計顯示、不進戰情室的 Claude 帳、不作其他 plugin 的來源；`session-board/lib/codex.js`、`lib/copilot.js`、`lib/chat.js` 登記為 own-run。data-boundary 測試的掃描也涵蓋 Copilot 的用量欄位（`aiCredits`、`premiumRequests`），碰到沒登記一樣會擋。

## [1.15.0] - 2026-12-10
### Added
- 每則用量紀錄多一個 `acct` 欄位：產生該則的帳號 profile 識別（設定目錄路徑的 hash，路徑本身不寫進紀錄）。只在 hook 指名該對話收集時蓋章，全掃收集到的不蓋（不知道是哪個帳號就留空，不亂歸）。session-board 戰情室用它把本月用量依帳號歸戶。docs/data-boundary.md 同步說明。

## [1.14.0] - 2026-12-10
### Added
- 帳號額度分 profile 存：在別的 `CLAUDE_CONFIG_DIR` 下跑的對話（session-board 帳號佇列的另一個帳號），它的額度寫進該 profile 的 `cc-statusline/state/account-limits.json`，不覆蓋預設帳號的。`--refresh` 帶 `CLAUDE_CONFIG_DIR` 就是查那個帳號。docs/data-boundary.md 同步說明。

## [1.13.0] - 2026-12-08
### Added
- 壓縮次數的記錄檔（`claude-compacts-<session>.json`）多記兩個欄位：`autoPre` 是這個對話上次「自動」壓縮前的 context 量，`autoAt` 是那次壓縮的時間。資料來自紀錄檔裡壓縮邊界的 `compactMetadata`（`trigger: auto`、`preTokens`），手動 `/compact` 不算。沒設 `autoCompactWindow` 時，session-board 0.60.0 用它把 context 上限寫成「auto（約 N 萬）」。
- 記錄檔版本升到 3，舊檔會整份重掃一次，補上這兩個欄位。docs/data-boundary.md 的壓縮次數那一列同步補上。新增測試在 hooks/tests/compacts.test.js。

## [1.12.0] - 2026-12-04
### Changed
- 5h-quota 與 7d-quota 的顏色也看時間：用量比這個週期已經過去的時間比例高就變黃，高出 20 個百分點以上變紅（例如 7 天過了 2 天、時間 29%，用到 45% 黃、60% 紅）；原本只看用量的 50% 黃、80% 紅照舊，兩者取較嚴的那個。週期剛開始、時間還沒過 10% 時（7 天約前 17 小時、5 小時前 30 分鐘）也只看用量，免得一開始用一點就變黃；額度沒有在計時（沒有重置時間）時同樣只看用量。兩種排版都適用。新增 hooks/tests/quota-pace.test.js。

## [1.11.1] - 2026-11-28
### Changed
- docs/data-boundary.md：碰用量資料的名單拿掉 goal2/skills/delaylocal/delaylocal.js（goal2 0.9.0 起它不再在說明文字裡提到 run 的花費欄位）。macOS 上 data-boundary 測試因此報「登記了但不再碰」。

## [1.11.0] - 2026-11-28
### Added
- 壓縮次數承接前一段：從別的對話複製出來接續的對話（`claude --resume X --fork-session`，看板的分身、修改後重送、排程接續都是）是從 X 最後一次壓縮之後開始的，原本記在 X 的壓縮次數不會跟過來，看板因此顯示「壓縮 0 次」。現在 `claude-compacts-<sid>.json` 多 `v:1`、`inherited`（複製時 X 已經壓縮過幾次）、`from`（X 的 session id）、`inheritedAt`（帶過來的那次壓縮的時間）；`count` 的意思不變（這段自己的次數），畫面上顯示 `count + inherited`。X 在複製之後又壓縮的不算進來。回覆完、每 10 分鐘全機看一次對話紀錄時補上，已經發生過的對話也會補（實測這台電腦 30 天內 263 份對話紀錄、3.4 GB，第一次 6～10 秒）。
- 對話紀錄裡自己的壓縮邊界比 hook 記的次數多時（舊版的計數檔放在暫存資料夾被 Windows 清掉、或當時還沒裝），`count` 補到邊界數；只補最近 30 天有動的對話，hook 記的比較多時不改。
- 立即重查額度的入口：`node hooks/account-limits.js --refresh`（給看板的 ↻ 按鈕用）。不等平常的 5 分鐘，馬上向 Claude Code 查一次並寫進 `account-limits.json`，查完印一行結果（`asked` 表示這次有沒有真的去查）；30 秒內查過就不再查、直接回那次的結果，正在查就等它查完，所以連按幾次都只查一次。
- docs/data-boundary.md：壓縮次數一列登記新欄位；新增「入口」一節（別的 plugin 可以請 cc-statusline 現在去做的事，目前只有立即重查額度）。新增 hooks/tests/compacts.test.js，account-limits.test.js 加立即重查的測試。

## [1.10.1] - 2026-11-24
### Fixed
- 對話的花費：對話紀錄或子代理的紀錄一時讀不到、或被清掉時，已經算過的不再消失（原本恢復後也補不回來）；讀不到的時候不蓋上新的時間。路徑的大小寫、斜線寫法不同，或專案資料夾搬動，不會算成兩份。單價改變要整份重算時，已經被清掉的不在內。
- 用量紀錄：`meta.json` 多 `unread`（有幾份讀不到）；複製的對話在原本那個讀不到時不定案；meta 與 ids 同時不在也會修復。

## [1.10.0] - 2026-11-24
### Added
- 每個對話的花費與用量不再只靠狀態列更新：回覆完、送出訊息、子代理結束時（Stop、UserPromptSubmit、SubagentStop hook）在背景從對話紀錄接著算，看板（session-board）裡的對話、`claude -p` 也算得到，人不用等。這是其他 plugin 讀「這個對話用了多少」的唯一介面：`~/.claude/cc-statusline/state/claude-toksum2-<sid>.json` 的 `v`（介面版本）、`at`（更新時間，毫秒）、`total`（cost、tok、mainCost、mainTok、agentCost、agentTok、agentRuns、unpricedTok、approxTok）；欄位只加不改，其餘欄位是自己用的。
- 每則用量紀錄 `~/.claude/usage-data/records/`：全機每一則模型回應一行，去重、計價，按月再按專案分檔，只讀對話紀錄新增的部分，Claude Code 清掉對話紀錄之後仍留著（看板每月用量、健檢都讀它）。附回到對話紀錄的檔名與行號，不含對話內容。單價補到或改變時會把算過的重算；寫到一半中斷會自己修好，不會重複。第一次會在背景把全部對話整理一遍（實測 49.5 萬則、83 秒、占 145 MB），之後全部掃一次 2 秒。
- 單一對話用量加 `context`：最近一則回覆送進模型的量、模型、effort。
- 全機用量明細改從這份紀錄匯總，不再每次重讀全部對話紀錄；最多 15 分鐘更新一次（原本 6 小時），沒有終端機開著時也會跑。複製出來的對話，帶過來的內容算原本那個對話的（原本看檔名先後）。
- docs/data-boundary.md：誰蒐集、誰匯總的界線（cc-statusline 負責蒐集，匯總可以由它或各 plugin 做）、公開介面清單、使用規則、還沒搬的地方；hooks/tests/data-boundary.test.js 掃其他 plugin，沒登記就碰原始用量資料的會失敗。
### Fixed
- 對話從終端機搬進看板之後，花費停在搬進來那一刻（實例：顯示 1147，實際 1631）。
- 工作流程（workflow）派出的子代理在更深一層資料夾，對話的花費漏算（實例：顯示 54，實際 185）；複製出來的對話把帶過來的舊內容也算進去（實例：顯示 52，實際 0.25）。舊版算過的會自動重算一次。
- 新增 hooks/tests/session-usage.test.js

## [1.9.0] - 2026-11-24
### Added
- 額度改成真的去查：一段對話問答結束時（Stop hook，終端機與看板的對話都算），在背景用 Claude Code 的 get_usage 查一次 5 小時與 7 天額度，5 分鐘內查過（含沒查到）就不再查。不送訊息、不跑模型、不花 token、不載入使用者的任何設定，人不用等；帳號沒有這種額度（API key）時 1 小時才再看一次，而且不會蓋掉一天內的數字；查的是登入的那個帳號，不受單一 session 的 API key／Bedrock／Vertex 設定影響。結果在 ~/.claude/cc-statusline/state/account-limits.json，附真正查到的時間，這是所有 plugin 查額度的唯一介面（session-board、goal2 都讀它；欄位只加不改，`v` 是介面版本）。視窗是 null＝帳號沒有這個額度；`resets_at` 是 null＝有這個額度、目前沒有在計時。
- rate-limit-snapshots.json 每筆多一個 `seen`：兩個時間窗的數字各自最後一次變動的時間。原有欄位不變。
- 用量明細檔 `~/.claude/usage-data/cc-statusline-usage-detail.json`：`scripts/all-usage-refresh.js` 同一次全機掃描（每 6 小時、背景、本來就在跑）多寫一份「花在哪」的美元明細，給需要它的 plugin 讀（harness 的健檢）：按日、按模型、按專案（含每個專案每天的金額與四項成本）、按 session（含輸入／輸出／快取寫入／快取讀取四項金額、subagent 金額、開場固定底 token、thinking token），加上牌價快照 `prices` 與原始模型 id 對照 `modelIds`。金額是 API 等值金額（不是訂閱的實際扣款），跨檔去重（subagent 回應也被抄進主對話時只算一次）。另寫一個檔，不加大 statusline.js 每次渲染都讀的 `cc-statusline-all-usage.json`（它的欄位沒動）。明細檔不存在或牌價表變了時，即使總額檔還新鮮也會重掃，所以舊版升級後第一次會自動補出來。對帳：真實 13768 個逐字紀錄檔、1253 個 session，按日、按模型、按專案、按 session 的加總都等於總額。session 只列花最多的 1500 個，其餘的個數與合計在 `sessionsRest`。新增 hooks/tests/all-usage-detail.test.js。
### Fixed
- 狀態列的額度會停在舊值（實例：3%，官網 34%）：各 session 每 30 秒把自己上次被告知的數字重寫一次、蓋上新的時間。現在以查到的為準，查到之後才變動的 session 數字才會一起算；額度被重設變小也跟得上。重置倒數跟著採用的那個時間窗。還沒查到之前照舊。
- 新增 hooks/tests/account-limits.test.js

## [1.8.4] - 2026-11-11
### Fixed
- summary-updater 找最近一筆 custom-title 改成從檔尾分塊往回找，不再每次送出訊息都整份讀 transcript（360 MB 實測峰值 1072 MB → 49 MB）。新增 hooks/tests/summary-title.test.js

## [1.8.3] - 2026-11-05
### Fixed
- stacked 排版上半狀態面板無論終端多窄都維持三格一列，不再把欄降成整列。放不下時依序：進度條由 10 格縮到 5 格、拿掉 tokens 的 (all …) 總量、把前兩格較寬的一格截斷（尾端顯示 …，下限 26／24 格），最後才截第三格。columns 排版輸出不變

## [1.8.2] - 2026-11-04
### Fixed
- stacked 排版第三欄改成對齊的小網格：上列 tokens＋context、下列 compact＋7d-quota，「context」補齊成 8 格讓兩條進度條同格起（原本兩列各自串接，compact 起點比下方 7d-quota 偏右 2 格、兩條進度條也不齊）。
- stacked 有 5h quota 視窗時預設不畫 tokens，改成上列 context＋5h、下列 compact＋7d（5h／7d 上下疊），欄寬不爆；新設定 key `tokens_with_5h: true` 可保留 tokens（排成第四子欄）。columns 排版輸出不變。

## [1.8.1] - 2026-11-03
### Fixed
- stacked 排版的 agents／skills／mcp／crons 每列之間加分隔線（memory／edited 仍同一組），實測各寬度框線對齊

## [1.8.0] - 2026-11-03
### Changed
- 新增第二套排版「上下分」（stacked）：~/.claude/cc-statusline-rows.json 的 layout 鍵設 "stacked"（或 2）切換，預設 "columns" 為原本的左右分、畫面不變。上半為 3 欄 2 列狀態面板（dir／repo、model／cost、tokens／context＋quota），下半每類一列橫向排滿：agents、skills、mcp、crons 依序，項目以 · 分隔由新到舊，放不下的收成列尾 …+N；空類別整列不畫，高度隨活動 5～9 行；mcp 只顯示工具名不帶 server 前綴；agents／skills 名稱在此套預裁 34 字。終端太窄時上半由右往左把欄降成整列。環境變數 CC_STATUSLINE_LAYOUT 可一次性覆蓋。另修：5h 視窗已過期（resets_at 已過）時不再被當成有資料而畫 0% 空 bar——其他 session 快照裡留著過期數字就會觸發，實測發生過

## [1.7.0] - 2026-11-03
### Changed
- session 狀態檔（agents／skills／mcp 呼叫／編輯／歷史／摘要／compact／crons／token 累計）從系統暫存目錄搬到 ~/.claude/cc-statusline/state/：Windows 的 Storage Sense／磁碟清理會按檔齡清掉暫存檔，2026-11-03 實測所有三天前的狀態檔一次全沒，開了十天的 session 因此 agents／skills 歷史憑空消失。升級後舊 session 的暫存檔若較新會自動複製過來（超過 30 天的不搬）；message-tracker 每天掃一次、刪 30 天未更新的檔。中欄溢出標記分家：沒排進畫面的 MCP 工具數改顯示在 mcp 區塊標題（"mcp …+N"），agents 標題下的 "…+N" 只算 agents——原本兩者合算且標記掛在 agents 標題下，沒跑 agent 的 session 顯示 "agents / …+11" 被讀成 11 個 agent（其實是 11 個 MCP 工具）；只有欄高不足三格、mcp 區塊不畫時才併回。quota 列：所有 session 的 rate_limits.five_hour 都是 null（Ultra 方案自 2026-10-30 起取消 5 小時視窗）時整段不顯示、只留 7d-quota，不再畫 0% 的空 bar（要連 7d 一起關用 /cc-statusline-rows 的 quota 開關）

## [1.6.3] - 2026-09-25
### Fixed
- 單價回填背景程序的鎖改用原子改名接手，並在寫檔時合併，不再有兩支同時抓網頁或互相蓋掉紀錄；整次抓取加 45 秒總時限，伺服器慢速回應也不會卡住；表裡沒有的模型改用同系列版本最接近的單價暫估（原本用最新版，已退役舊型號會被少算，如 opus-3 以 $4 估、實價 $15）
- 版本比較改為每一層各佔獨立位數，兩位數次版本（如 4-10）不再被進位成 5；背景程序開始抓取前再確認一次鎖仍屬於自己，三方同時搶鎖時也只會有一支在抓
- 單價快取改用 hooks/lib-state 的 casMerge 合併寫入（兩支同時寫 200 次實測 400/400 筆不掉，舊寫法掉 193 筆）；背景程序的鎖改名 `.run.lock`，與 casMerge 的寫檔鎖分開。全量用量重掃（all-usage-refresh）原本也是 stat→刪除→建立的搶鎖寫法、結束時不分是誰的鎖就刪，一併改用同一套鎖
- 共用狀態檔的檔案鎖（hooks/lib-state）重寫：拿不到鎖時改為跳過該次更新，不再「不加鎖照寫」；鎖內記錄持有者 pid，只有持有者已結束（或鎖超過上限時間）才會被回收，且同一時間只有一個回收者，不會再刪到別人剛拿到的鎖。statusline.js 內那份同樣寫法的副本改用共用版（拿不到鎖時畫面照常顯示，只是這次不寫回）；message-tracker、cron-tracker、compact-monitor、file-tracker、summary-updater 原本讀改寫完全沒有鎖，一併改用。實測每支 hook 同時觸發 8 次、跑 3 輪：新版全部數量正確；舊版每輪有 4～6 項掉資料（例如壓縮次數 5/8、排程 4/8、同時刪除後排程殘留 2 筆）

## [1.6.2] - 2026-09-25
### Fixed
- cost 計價改為模型 id 精確比對：原本用子字串比對，新模型（Opus 5.5、Fable 5.1）被安靜地套上舊版單價，Opus 5.5 多算約 57%；表裡沒有的模型改以同系列單價暫估並標「~」，背景抓官方單價頁回填後自動重算。另補 1 小時快取寫入的獨立計價
- 回填只補內建表沒有的模型、不覆蓋內建單價；官方頁依表頭欄名解析，缺欄或不足 5 列就整批不寫
- 背景程序（全量用量重掃、單價回填）啟動失敗時，statusline 不再整條崩潰（原本 spawn 的非同步 error 事件沒接住，實測 exit 1）

## [1.6.1] - 2026-09-25
### Fixed
- cron-tracker 改從 tool_response.id 取 job id：原本只用 regex 找「task <id>」，但 hook 收到的是結構化物件，抓不到而落到 cron-<時間戳> 假 id，CronDelete 永遠對不上，statusline 持續顯示已刪除的排程

## [1.6.0] - 2026-09-21
### Added
- **新增 `mcps` 列：觀察 MCP 工具的呼叫活動**，顯示在 middle 欄 agents 區塊的**正下方**（與 skills／crons 同樣的「header ＋ 縮排項目」形狀）。每筆顯示 `Server__tool` ＋ 呼叫次數 ＋ 失敗數 ＋ 多久前，依最近呼叫排序取前 5 筆；本 session 沒有任何 MCP 呼叫時整區不顯示（不佔位、不留空 header）
- mcp 區塊採**欄底固定保留**（比照 crons 在第三欄的 `r3fixed` 做法），不是接在 agents 後面的流動內容。原因實測而來：middle 欄的**高度由左欄列數決定、與終端寬度無關**，實務上常只有 6 格，所以當 mcp 是流動內容時 agents 會吃光所有格，mcp 只剩 header ＋ `…+N`——COLUMNS=200、3 個 agent、5 筆呼叫的實測結果是**一個呼叫名稱都沒顯示出來**，整個功能等於看不到。改為保留欄底後 agents 先被截（它本來就有 `…+N` 機制）
- 保留格數上限為**欄高的一半**，兩個區塊都不會被對方吃光：先前試過固定保留 4 格，在 6 格欄裡反而把 agents 壓成只剩 header ＋ `…+N`，是同一個病換個方向犯。欄高不足 3 格時 mcp 區塊整個讓位
- 新增 `hooks/mcp-tracker.js`（第 8 支 tracker），掛 PostToolUse 的 `mcp__.*` matcher，以 `lib-state.js` 的鎖定 CAS 合併寫入 `claude-mcp-<sid>.json`，與 skill-tracker 同一套併發保護。MCP 工具無 Start/Stop 事件，PostToolUse 在呼叫後才觸發，故只記「呼叫過」沒有執行中狀態
- 顯示名在 **hook 端**就縮短成 `Server__tool`：砍掉 `mcp__` 前綴，再砍健康列也會砍的 `claude.ai `／`plugin:x:` 前綴（此處為底線變體），使兩處對同一 server 的稱呼一致。實測七個真實樣本：`mcp__claude_ai_Gmail__create_draft` → `Gmail__create_draft`、`mcp__claude-in-chrome__computer` → `claude-in-chrome__computer`、`mcp__claude_ai_Adobe_for_creativity__adobe_mandatory_init` → `Adobe_for_creativity__adobe_mandatory_init`
- 前綴比對以 **`__` 雙底線**為 server／tool 分界，且只在「砍掉前綴後 server 名仍非空」時才砍。開發中一度寫成字元類 `^plugin[:_][^:_]+[:_]` 與 `^claude[._]ai[._ ]`，把**單底線也當分隔符**，於是真的叫 `plugin_foo` 的 server 被吃掉自己的名字（`mcp__plugin_foo__bar` → `_bar`）、叫 `claude_ai` 的變成 `_ping`。已以 13 個樣本（7 真實 ＋ 6 對抗：`plugin_foo`／`claude_ai`／`plugin_x_y`／`claude_airtable`／`claude_aide`／`claude_ai_internal`）實跑驗證全部正確
- 名稱上限取 34 而非 agents/skills 用的 20，且省略號放在**名字中間**：實測縮短後仍有 19～42 字元，用 20 會把每個名字的 tool 半段整個吃掉——而 tool 半段正是要觀察的東西；中間省略讓 server 與 tool 兩端都留得住
- 失敗呼叫另計並標紅 `✘`（如 `Gmail__trash_message ✘ 2m ago`）。**失敗判定是 best-effort**：已驗證的是 transcript 的 `tool_result` 帶 `is_error`，但 hook 端 PostToolUse 對「失敗的 MCP 呼叫」的實際 payload 形狀**未經實測驗證**，故程式探測數種已知形狀（`is_error`／`isError`／`status`）後預設當成功。漏判只會少算紅字，不會讓該列壞掉

### Fixed
- **middle 欄溢位標記 `…+N` 改為計算真正被隱藏的「項目數」**。原式是「`totalAgentGroups` 減一個 header 列」，隱含假設該欄只有一個 header ＋ 一份清單；加入 mcp 區塊後該欄有兩個 header ＋ 兩份清單，算式低報——實測在 5 筆 MCP、只顯示得下 3 筆時顯示 `…+0`（明明少了 2 筆）。改版過程中一度改成「數被截掉的列數」，但那會**混用單位**：被截的列可能是區塊標題（`agents`／`mcp` 那行），標題不是項目，每有一個被截的標題就多報 1。最終作法是為 midRows 併行維護 `midIsHeader[]` 標記哪列是標題，只數被截列中的**非標題列**，再加上 agents 在 `AGENT_BUILD_CAP`(40) 前就被丟掉、根本沒進 midRows 的組數（且僅在 agents 列實際顯示時才加——關掉 agents 時那些組本來就不是這一欄的候選，加了會灌水）。與該欄有幾個區塊無關，日後再加區塊也不會再錯
- 上述修正的驗證方式：`…+N` 的真值**隨該欄可用格數變動**（格數由左欄列數決定，不由終端寬度決定），所以不綁單一數字，改以「畫面上實際看得見幾項」反推真值逐組比對——開發過程中以 50 個 agent 分組（超過 cap 40）＋ 5 筆 MCP 的情境確認過混用單位會多報 1，最終版的完整驗證見下方回歸驗證條目
- **`…+N` 不再只由「agents 溢位」決定**：改成欄底保留後，出現過「agents 全部放得下、但 mcp 有 3 筆放不下卻完全沒有標記」的靜默丟失（4 格欄顯示 2 筆、另 3 筆無聲消失）。現在只要 agents 溢位**或** mcp 有未顯示筆數就會出標記，且 N 同時涵蓋兩者
- 回歸驗證（最終版，全部在**隔離 HOME** 下執行，不碰使用者的 `~/.claude/cc-statusline-rows.json`）：
  1. **計數正確性**：720 組（agents 0～45 × MCP 0～9 × 兩列開關 × 寬度 100/115/130/150/200），每組從畫面實際可見的項目反推真值，比對 marker 數字 —— 380 組有欄渲染者 **0 問題**（無靜默丟失／無憑空多報／無數字錯誤），340 組為窄終端三欄收合（既有行為）
  2. **既有行為未破壞**：以 `git show HEAD:` 取改動前版本，8 種資料組合（含 agents 超 cap 的 45、skills 0～4、crons 0～2）× 6 種寬度 = 48 組，在 `mcps` 關閉時**逐位元組比對全等（48/48）**——這同時反證關閉時不再洩漏計數
  3. **差異歸因**：`mcps` 開啟時有 17 組與 HEAD 不同，逐組以機械判準檢查（skills 可見值、crons 可見值、左欄 quota／tokens／memory／cost 可見值是否改變、agents 消失是否有 marker 交代）—— **判定為回歸者 0**，差異全數來自 mcp 區塊本身、agents 讓位截斷與 marker
- **`…+N` 補上 `mcpItems` 顯示上限丟掉的工具數**：`mcps` 只取最近 5 個工具，但被 `slice` 丟掉的工具原本不計入標記——實測 9 個工具、可顯示 2 筆時標記寫 `…+3`（真值 7），少報 4。改為記下 slice 前的 `totalMcpTools`（對應 agents 既有的 `totalAgentGroups`）再計算，修正後同情境顯示 `…+7`；另測 9 工具 ＋ 8 agents、該欄可顯示 1 個 agent 與 2 筆 MCP 時顯示 `…+14`（7 個未顯示 agent ＋ 7 個未顯示 MCP），皆與真值相符
- 標記的標題判定由 `!midIsHeader[k]` 改為 `midIsHeader[k] === false`：越界索引取值為 `undefined`，用 `!` 會把它當成項目多算 1。改後不必再依賴「draw 迴圈不會給出越界索引」這個未驗證前提
- **關掉 `mcps` 列時 `…+N` 不再憑空多報**：`totalMcpTools` 與 `totalAgentGroups` 一樣是無條件從狀態檔算出（不受 `showRow` 保護），而 `hiddenMcp` 原本無條件使用它，於是使用者把該列關掉後、marker 仍把狀態檔裡每個工具算成隱藏。實測 `{"mcps": false}` ＋ 9 個工具 ＋ 2 個 agent：兩個 agent 全部顯示完、畫面還有空格，marker 卻印 `…+9`（真值 0）。改為以 `hasMcpContent` 閘住。此為修 slice 缺口時引入的新缺陷，且與稍早 `preCapHidden` 未閘 agents 開關是**同型錯**——已按同一判準掃過全檔，確認只有這兩個變數符合「從狀態檔算出、無 showRow 保護、被 marker 使用」，兩者現均已閘住
- **`…+N` 改為緊貼 agents 區塊下方**，不再浮在空白之後：agents 為空時該欄仍會顯示 `agents` 標題（既有設計），標記若落在流動區最後一格就會隔著一片空白出現，看起來像在交代 agents 的溢位，實際數的是 MCP 呼叫。改為取 `min(flowCells - 1, rightMsgs.length)`，貼在最後一列 agents（或其標題）正下方

### Changed
- `/cc-statusline-rows` skill 補上 `mcps` 的說明，並**把 `mcps` 與 `memory_mcp` 的語意分清楚**：前者是「呼叫了什麼」（本次新增），後者是「伺服器接不接得上」（既有）。該 skill 原本把 `memory_mcp` 描述成「MCP」，使用者說「MCP」時會對到錯的 key，現已在意圖對照表分列兩條

## [1.5.0] - 2026-09-10
### Added
- **面板寬度邊距改為可設定的個別設定，不再是寫死常數**：正確的邊距值取決於終端程式、字型與 TUI 自身的渲染邊距，**因機器而異**，腳本量不出來（1.4.0 的預設 4 只在單一台 Windows Terminal 上測得）。新增 `~/.claude/cc-statusline-rows.json` 的 `widthMargin` 鍵（與既有列開關同檔），值須為有限的非負數，小數無條件捨去；負數、字串（含 `"6"` 這類數字字串）、布林、`null`、物件陣列、`NaN` 與 `Infinity` 一律忽略並回到預設（判準是 `Number.isFinite`，故不轉型字串、也排除無限大）。無上界檢查：值過大時面板收斂到最小版面而非報錯
- 解析優先序：環境變數 `CC_STATUSLINE_MARGIN`（一次性試值）> 設定檔 `widthMargin`（該機器的固定值）> 預設 `4`
- `/cc-statusline-rows` skill 與 README 同步補上 widthMargin 的設定方式與**目視判準**（框線右端的 `┐` 是否出現、每列右端有無 TUI 折行記號 `…`、session 名字是否完整），並明訂此值只能由使用者目視回報、不得自行宣稱已對齊

## [1.4.0] - 2026-09-10
### Fixed
- **面板寬度預留安全邊距，修正右端被 TUI 截斷**：原本按 `COLUMNS` 全寬繪製（舊註解明寫「Don't subtract padding」），實測會超出視窗可用寬度，導致每一列被 TUI 折行，被切掉的正是最右端——也就是 session 名字所在處。實測證據：探針測得 `COLUMNS=179`（來源確為 Claude Code 匯出的環境變數，非 PowerShell 的假值 120），而視窗實際僅容得下約 175 格，`fulin-claude-plugins-89` 被截成 `fulin-claude-plugins…`、右框線消失、十列全部折行。改為排版寬度扣 4 格，可用環境變數 `CC_STATUSLINE_MARGIN` 覆寫（預設 4，設 0 即恢復舊行為）
- 那 4 格差距的確切成因**未經證實**：`settings.json` 的 `statusLine.padding` 已是 0，腳本輸出本身也不含前導空白（實測每列開頭即為框線字元），故非本腳本或該設定所致；推測與 TUI 自身的渲染邊距有關，但無法從腳本端驗證。邊距值因此設為可覆寫而非寫死
- 此為既有缺陷，非 1.3.0 引入——改動前尾端顯示的 session id 同樣會被截，只是截 UUID 不易察覺

## [1.3.0] - 2026-09-09
### Changed
- session summary 列右端由 session id 改顯示 **session 定址名**（`fulin-claude-plugins-13` 這類），即 ListAgents 列出、`SendMessage({to: ...})` 收的名字，看到就能直接貼去發訊息給該 session
- 名稱來源為 `~/.claude/sessions/<pid>.json` 的 `name` 欄位（以 payload 未清洗的 `session_id` 比對其 `sessionId`）——statusline payload 本身的 `session_name` 是對話標題不是定址名，不可用
- 顯示上限 24 格寬，超出截斷加 `…`（衍生短名普遍 ≤23 格不受影響；被使用者／Remote Control 命名成整句標題的 session 會截斷，該類名稱本就非短 handle）
- registry 查不到對應 entry 時退回原本的 session id 行為；一旦取到名字，各寬度下都顯示名字（窄終端縮短名字而非退回 id——截短的名字仍認得出視窗，UUID 認不出）
- 截斷寬度計算須扣掉 `…` 自身佔的一格（開發中實測抓到 off-by-one：`out` 累積滿 cap 後再附 `…` 會使實際寬度為 cap+1，撐破東亞寬字框線對齊）。已以 11 組邊界輸入（全形／中英混排／恰好等於上限／空字串／cap=12）實跑驗證輸出寬度全部 ≤ cap

## [1.2.0] - 2026-08-23
### Changed
- cost 改由 transcript 實算，不再取用 payload 的 total_cost_usd：新增官方 API 定價表（platform.claude.com，2026-08-23 查證；含 fable-5/mythos-5 $10/$50、opus-5/4.8 $5/$25、sonnet-5 $2/$10 與各自 cache write/read 費率），依 message.usage 四欄逐筆計價
- transcript 讀取器同時掃 subagent（<session-id>/subagents/*.jsonl），每檔各自 offset 增量續讀、message.id 跨檔去重 keep-first。實測單一 session 40 檔 1846.3M tokens，subagent 佔本機總花費 23.9%
- (all) 改為快取式全掃 ~/.claude/projects（新增 scripts/all-usage-refresh.js，單執行鎖＋6h 新鮮度，背景 detached 執行約 29s），取代原本只加總 cumulative store 的做法——舊法僅涵蓋 68/591 個主 session（11.5%）且不含 subagent，實測低估 3.2 倍（$26,085 vs 實際 $38,380）
- 無定價的模型不猜費率：其 token 記入 unpricedTok，(all) 顯示前綴 ~ 表示數字不完整；快取缺失時顯示 --

### Removed
- cum store 不再保存 cost 欄位，連同其 epoch/峰值/時戳防抖等專為 payload reset 而設的機制一併退出 cost 路徑（dur/add/rm/tok 仍沿用）；移除已無呼叫者的 cumTotal

### Fixed
- casMerge verify 原本斷言 mine.cost.peak，cost 退出 store 後會每次失敗並燒完 10 次重試，改為斷言 mine.tok.peak
- token state 檔更名 claude-toksum2-*（結構改為 per-file offset），舊 v1 檔自然失效重掃，不會被誤讀為「已掃完且零成本」

## [1.1.0] - 2026-08-07
### Changed
- tokens 列改真 session 用量——transcript usage 四欄增量累加（StringDecoder 串流、offset 快取、message.id 去重 keep-first、truncate 重掃、0-byte/目錄 fallback）、tok 退出 epoch 累計器改單調 max、payload 數值入口統一夾取、fmtTok 補 T 檔與進位；ctx% 不動（官方語意本就正確）。(all) 過渡期新舊混合、隨 session 讀取跳升至真值

## [1.0.2] - 2026-08-07
### Fixed
- 修 cost 累計天文數字（單 session 顯示一百萬美元）：併發 render 乒乓累加根治——累計帳改 epoch 峰值制（settled+peak，與 render 順序無關）＋深跌需持續 45s 的時戳防抖；累計檔 key 改完整 session id 並修新舊 key 雙算；新增 scripts/repair-cumulative.js（idempotent，修復被灌爆的歷史資料，含 --list-fixtures）；已知自癒取捨 B1/B2 註解在案

## [1.0.1] - 2026-08-01
### Fixed
- 修 agents/skills 欄同 session 莫名刷新：tracker prune 改名稱保底（done 每名稱至少留最新 1 筆、額度 20→40）不再擠掉整個 agent 名稱；tracker 寫入抽共用 lib-state.js 加跨程序檔案鎖，並發啟停掉資料歸零；running 超 4h 未收到 Stop 事件降級為 done 保留名稱

## [1.0.0] - 2026-07-31
### Changed
- 版面大改版：中間欄由對話歷史改為 agents 清單、skills 留最右欄且兩欄等寬（右側剩餘寬度對半分，餘數歸 agents）、crons 釘欄底；session summary 列橫跨全盒寬、右端顯示 session id、最多 1 列超長截斷；任何模式盒子撐滿終端寬；agents 超量末格 …+N 折疊；欄位常駐（無 agent 時不收合）；三欄模式需終端約 115 欄以上，不足整組收合單欄；修 100–114 欄混合態與 agents>5 無聲消失

## [0.4.0] - 2026-07-16
### Changed
- agents 列名字前加模型縮寫前綴 (f)/(o)/(s)/(h)：SubagentStart/Stop payload 無 model 欄位（實證＋官方文件確認），改由 statusline.js 渲染時 lazy 讀各 subagent transcript 前 256KB 抓 model id，快取到獨立 tmp 檔（不碰 tracker 狀態檔避免 CAS 競態）；前綴與名字共用原 20 字元預算，欄寬計算不變（0.4.0）

## [0.3.1] - 2026-07-09
### Fixed
- crons 區塊改條件顯示：有排程才佔 agents/skills 欄底兩 row，無排程不顯示不佔位（原 0.3.0 固定佔位＋— 佔位符移除）；README/rows skill 措辭同步

## [0.3.0] - 2026-07-09
### Changed
- 新增 crons 排程顯示：cron-tracker hook（PostToolUse CronCreate/CronDelete/ScheduleWakeup 寫 claude-crons 狀態檔）＋ statusline 第三欄（agents/skills）改 token 兩段式渲染、欄底固定兩 row 顯示排程（下一發時刻＋標籤，無排程顯示 —，一次性逾時自動剔除、循環顯示至刪除）；rows 開關加 crons key；README 資料源表同步 7 支 hooks

## [0.2.2] - 2026-07-09
### Fixed
- README 前置依賴段補全（git/claude CLI/PowerShell 各欄位降級行為）

## [0.2.1] - 2026-07-06
### Fixed
- 修右欄訊息歷史 off-by-one：summary 直接接分割區塊的版面下，totalSlots 把兼任 section 分隔與 split-open 的同一列分隔線計了兩次，導致最新一則訊息永遠不顯示（歷史僅 1 則時整欄空白）。只在 split 分隔線不兼任 section 分隔時才計 sectionDividers。

## [0.2.0] - 2026-07-05
### Changed
- 加入 6 支 tracker hooks（message/summary/file/skill/subagent/compact）並以 hooks/hooks.json 於安裝時自動註冊，補齊 status line 資料源；README 新增資料源與重複註冊警告、setup skill 加 hook 重複偵測步驟
