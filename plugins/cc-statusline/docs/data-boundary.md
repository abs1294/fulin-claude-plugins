# 資料界線：誰蒐集、誰匯總

適用對象：這個 repo 裡所有會用到「額度、token、花費、對話活動」的 plugin。
寫程式前先看這份；要新增資料來源或欄位，先改這份再寫程式。

## 最高原則

**cc-statusline 負責蒐集資料。匯總可以讓 cc-statusline 做，也可以各 plugin 自己做。**

一句話分辨：**碰到原始來源就是蒐集，只碰 cc-statusline 寫出來的檔就是匯總。**

| | 蒐集 | 匯總 | 顯示與決策 |
| --- | --- | --- | --- |
| 做什麼 | 讀原始來源、認出是什麼、去重、計價、記下時間、寫成檔 | 把已經蒐集好的資料加總、分組、排名、比較、換算成百分比 | 畫面、文字、提醒、擋不擋、等多久 |
| 誰做 | **只有 cc-statusline** | cc-statusline 或各 plugin | 各 plugin |
| 能碰的東西 | 原始來源 | 只有下面「公開介面」列的檔 | 匯總的結果 |

## 這份管的資料

| 資料 | 原始來源 |
| --- | --- |
| 帳號額度（5 小時、7 天） | 向 Claude Code 查（get_usage）、狀態列收到的額度 |
| Codex 帳號額度（5 小時、7 天） | cc-statusline 的 codex provider 向 Codex 自己的 app-server 查（`account/rateLimits/read`，2026-12-21 起），問不到退回它 session log 裡的 `rate_limits` 快照（見「非 Claude provider 的額度」） |
| token 用量、花費 | 對話紀錄裡每則回應的 usage、牌價表 |
| context 用掉多少 | 最近一則回應的 usage |
| 對話活動（訊息數、壓縮次數、子代理、skill、MCP、改過的檔、排程、摘要） | hook 收到的內容 |

**不在這份範圍**：對話的文字內容、標題、工具的輸入與輸出、檔案改動。那是「內容」不是「用量」，各 plugin 為了自己的功能可以直接讀對話紀錄（例如看板顯示對話、harness 健檢看同一個檔重複讀了幾次）。讀內容時順便遇到 usage，也不可以拿來加總或計價。

## 蒐集（cc-statusline 必須做到）

1. **不靠狀態列也要收得到**：看板裡的對話、`claude -p`、沒有開終端機的時候都要算，用 hook 收。
2. **每則只算一次**：同一則回應在對話紀錄裡會寫很多次、子代理的會抄進主對話、複製出來的對話會帶著舊內容，全部要去重。
   去重＝同一則的每一份逐欄取最大值，**不可以留第一份**：第一份常常是回覆剛開始時寫的，output 只有個位數（2026-12-24 查出 14 萬則這樣少算，幾乎全在子代理）。先寫進紀錄、後來才看到較大的那份時，回去改那一行。
   一則回應內重試過（`usage.iterations`，例如中途被拒答換模型）時，每次嘗試照自己的模型計價，不只算最後一次。
3. **帶時間**：每份檔都有 `at`（毫秒）＝資料真正取得的時間，不是寫檔的時間。收不到新的就留著舊的和舊的時間，不可以蓋新時間。
4. **分得出「沒有」和「還不知道」**：例如帳號沒有 5 小時額度是 null；有但沒在計時是另一種寫法。
5. **不寫對話內容**：公開介面只有數字、名稱、時間，例外是既有的訊息與摘要檔（見下表）。
6. **不花使用者的錢、不讓人等**：不跑模型、不送訊息；重的工作在背景做。
7. **單價只有一份**：Claude 是 `scripts/lib-price.js` 的牌價表，另外四家的模型是 `scripts/lib-tool-price.js`（1.23.0 起）。單價改變時要把算過的重算。
8. Windows、macOS、Linux 都要對；寫檔要整份換（先寫暫存檔再改名）。

## 匯總（誰都可以做，照這幾條選）

| 情況 | 放哪裡 |
| --- | --- |
| 兩個以上的 plugin 要同一個數字 | cc-statusline，公開成介面 |
| 需要原始來源才算得出來 | cc-statusline（這其實是蒐集） |
| 舊資料會被清掉、要長期留存的 | cc-statusline（例如每月用量：Claude Code 會清掉舊對話紀錄） |
| 只有自己的畫面用、從公開介面就算得出來 | 自己做 |

自己做匯總的規則：

- 輸入只能是公開介面。算出來的結果只給自己用，**不可以變成別的 plugin 的資料來源**；別人也要，就搬進 cc-statusline。
- 可以存自己的快取，但要記下根據的是哪個 `at`，來源更新了就重算。
- 同一個東西的合計要跟 cc-statusline 的合計相等；不相等就是 bug，先查再顯示。
- 不可以自己寫死單價；要計價就用介面檔裡附的 `prices`。

## 使用方的規則

1. 只讀「公開介面」列的檔與欄位。檔裡其他欄位是 cc-statusline 自己的，隨時會改。
2. 先看 `v`（介面版本）。沒有 `v`＝那個檔的產生版本太舊；`v` 比自己認得的大也照用（欄位只加不改）。
3. 讀不到、太舊：說清楚（沒裝、版本太舊、幾分鐘前的資料），**不可以退回去自己讀原始來源**。
4. 資料有新舊時顯示 `at`，或用它決定要不要提醒。
5. 不可以寫、改、刪 cc-statusline 的檔，也不可以去觸發它的掃描。例外只有下面「入口」列的指令：由 cc-statusline 自己去查、自己寫檔。
6. 缺欄位就來這份提需求、改 cc-statusline，不要在自己這邊先算一份頂著。

**例外：自己啟動的那一次執行。** plugin 自己跑了一次 `claude -p`，Claude Code 在結果裡回報這一次的花費或 token，可以直接拿來顯示「這一次花了多少」，因為那是自己那次呼叫的回傳值。限制：
- 那一次不可以是接續（`--resume`）或複製（`--fork-session`）別的對話：這時回報的是整個對話的累計，不是這一次（2026-11-24 實測 2.1.325：0.0039，接續後 0.0076，再接續 0.0098）。
- 不可以把很多次加總成「花了多少」；要合計就讀公開介面。

## 非 Claude provider 的用量（2026-12-11；邊界變更的理由補記 2026-12-12）

**這是一次明示的邊界變更，不是既有例外的自然延伸。** 原本的界線是「用量只由 cc-statusline 蒐集」；戰情室要把 Codex／Copilot／Gemini 跟 Claude 並排分家列，是使用者批准的新需求（批准戰情室 provider 用量列）；其中 Gemini 用量是 2026-12-18 的擴大——使用者當天要求把 Gemini 加進來（「還是要幫我做 Gemini」），同意它照同一條界線進分家列，這次擴大是經使用者同意的，不是靠既有例外往外推，而 cc-statusline 當時只蒐集 Claude Code 的用量、不收 Codex／Copilot／Gemini（2026-12-24 起三家都收，見本節末），所以這一段在過渡期間讓 session-board 保有「自己啟動回合的回報」的累計與按月分桶。過渡的條件與退場方式寫死在這裡，免得例外慢慢長成第二套蒐集：

- **範圍只到看板自己啟動的回合**：看板不讀 Codex 的 rollout jsonl、不讀 Copilot／Gemini 的任何原始紀錄、不向任何一家查額度；終端機自己跑的用量不在看板自己的累計裡（全機的讀 cc-statusline，2026-12-24 起），只有這份累計可用時畫面要明說。（Codex 額度是另一回事：由 cc-statusline 蒐集，見下一節。）
- **只供看板自己的畫面**：不寫公開介面、不作其他 plugin 的來源、不跟 Claude 加總成一個總數、看板不計價（下面逐條；金額由 cc-statusline 算，見本節末 2027-01-02）。
- **退場**：哪天要「這台機器全部的 Codex／Copilot／Gemini 用量」或跨 plugin 的合計，就由 cc-statusline 去收原始來源、在這份另開介面，session-board 改讀介面、刪掉自己的累計；在那之前，任何擴大（新欄位、新來源、跨對話合計超出分家列）都要先改這份、經使用者同意，不可以靠「已經有例外了」往外推。

session-board 自己啟動的 Codex／Copilot／Gemini 回合（`lib/codex.js`、`lib/copilot.js`、`lib/gemini.js` 讀那一次執行的回報，`lib/chat.js` 累計、`public/index.html` 顯示），歸屬照「自己啟動的那一次執行」的例外，再加三條：

- 只做**該對話的累計顯示**（Codex／Gemini 的 token、Copilot 有回報時的 AI Credits／premium requests；沒回報就是未知，不估計），以及下面戰情室的分家列。這是為了讓人看得出用了多少，不是帳。
- **加總方式照各 CLI 回報的語意，不照「自己啟動的那一次執行」例外硬套**（2026-12-11）：Codex `turn.completed` 的 usage，resume 回報**可能**已含先前回合（未實測真 CLI 前不宣稱它的語意是整個 thread 累計），所以看板**取代**不加總——這是防重複算的保守作法：若回報含先前回合，加總會把早期回合重複算很多次，正是上面例外禁止 resume 累計加總的同一件事；若其實只是該回合，取代會少算，寧可少算不重複算。實測真 CLI 確認語意後，再改這份。Copilot 的 result usage（credits／premium requests）與 `assistant.usage` 是**該次執行／該次呼叫**的回報，才逐次加總；哪天查到它也是累計，就改成取代並改這份。Gemini 的 result `stats.models[].tokens`（2026-12-18）：未實測真 CLI 前不宣稱它在 `--resume` 時是該回合還是整個 session 累計，照 Codex 的保守作法**取代**不加總、月份記正差額；實測確認是該回合的，才改成逐次加總並改這份。
- **戰情室分家列**（2026-12-11）：戰情室可以把看板自己啟動的 Codex／Copilot／Gemini／Antigravity（2026-12-28 起）對話用量按月分家列出，跟 Claude 列並排（Claude 列照舊只讀 cc-statusline 的每則用量紀錄匯總）。各家**不加總成一個總數**、Codex／Copilot／Gemini／Antigravity 不計價、不寫進任何公開介面；畫面要說清楚只算看板上開的對話（終端機自己跑的不在裡面；對話從看板刪掉後，它的累計與 `months` 一起消失，那一列就不再含它——這是「只算看板上開的對話」的另一面，畫面也要說）。月份歸屬靠新欄位 `months`（在 `channels.json` 的 `codexUsage`／`copilotUsage`／`geminiUsage`／`agyUsage` 裡，`lib/provider-usage.js` 寫、`lib/chat.js` 在回合結束時呼叫）：`months['YYYY-MM']`（本機時間的月，跟戰情室月用量同一個月界）只從**同一次自己啟動的回報**長出來，不收新的原始用量——Codex 記的是取代後累計跟取代前的**正差額**（沿用上面取代防重複算的結論，差額不會把先前回合再算一次；回報若其實只是該回合，差額會少算，寧可少算）加回合數；Gemini 記取代後累計跟取代前的**正差額**（input／cached／output／thoughts／total，沿用上面取代防重複算的結論）加回合數；Copilot 記該次執行的 credits／premiumRequests（欄位名全程統一 `premiumRequests`，2026-12-12；舊 bucket 的 `premium` 讀得到、寫入時遷移；沒回報就是 null，未知）和該次呼叫回報的 token（有回報才標 `tokReported`，沒回報不假裝 0）加回合數。Claude 列的呼叫次數同理：舊月份的總計沒有記呼叫次數時是未知（null），不假裝 0（2026-12-12）。回合記在結束的那個月。**沒有 `months` 的舊累計分不出月份**：匯總時當未知（該月數字標未知或「至少」），不整包塞進本月，也不當 0；只有能確定舊用量都在該月之前（對話最後活動早於該月）或之後（對話在該月之後才建）才不影響該月。
- **戰情室的來源卡片與各對話清單**（2026-12-17，使用者同意的擴大）：分家列改用卡片呈現，有用量的各一張，用量是 0 的不出現，只剩一家有用量時整排不出現；未知不當 0，照樣出現。按 Codex／Copilot／Gemini／Antigravity（2026-12-28 起）的卡片時，可以逐筆列出那個月**看板上開的各對話**用了多少：對話名稱、token、回合數，Copilot 另有 credits／premium requests。數字全部取自上面同一份 `months`，不新增來源、不讀對話內容、不計價、不估計；沒回報的寫未知（premium requests 沒回報就不寫那一行），分不出月份的舊累計不列進清單。清單是 `lib/provider-usage.js` 回傳的 `list` 欄，只給看板自己的畫面用，其他限制（不加總各家、不寫公開介面、從看板刪掉的對話不再出現）照分家列。
- **不作其他 plugin 的來源**：別的 plugin 要 Codex／Copilot／Gemini 用量，先來這份提需求，不讀看板的累計或 `months`。

**Antigravity（2026-12-27）**：看板多了第五家 Antigravity（指令 `agy`；使用者當天決定看板要支援這一家）。用量比照 Gemini 2026-12-18 的界線，看板自己的累計有兩個用途：該對話自己的顯示，以及戰情室讀不到全機用量時的退路：`lib/antigravity.js` 讀看板自己啟動的那一回合回報的 token（回合結束時回覆裡的 `usage`），`lib/provider-usage.js` 用 Gemini 的同一種形狀記進 `channels.json` 的 `agyUsage`（含 `months`），`lib/chat.js` 在回合結束時呼叫。每一回合回報的是那一回合自己的，不是整個對話到目前為止的（2026-12-27 用真的 agy 1.6.4 在同一個對話連量三輪：第一輪合計 24,535、第三輪合計 25,144＝輸入 2,288＋快取 22,835＋輸出 21，跟那一輪最後一則 `usage_update` 裡的 `turnUsage` 完全相同），所以**逐輪加總**，跟 Codex／Gemini 的「取代不加總」不同；一輪只有一份回報，不會重複算。**2026-12-28 起進戰情室分家列**（使用者當天要求 Antigravity 比照其他家）：來源卡片、從哪裡叫的、各專案、各對話清單與比對結果都照 Gemini 的做法，讀 cc-statusline 的「Antigravity 全機用量」與它的對帳檔（見下一段與公開介面；看板這一側是 `lib/provider-usage.js` 的 `antigravityMonth`，由 `server.js` 的 `/api/usage` 呼叫，最多每分鐘請它蒐集一次）。讀不到那份（cc-statusline 舊於 1.22.0、這個月的檔還沒產生、Node 不到 22.13）才退回只算看板上開的 Antigravity 對話（`agyUsage.months`），畫面寫明只算看板上開的。其餘限制照上面各條：不計價、不估計、不寫公開介面、不作其他 plugin 的來源、不讀 Antigravity 自己的紀錄、看板不自己向它查額度（額度由 cc-statusline 的 `hooks/limits/antigravity.js` 問，見下一節）。

**Antigravity 全機用量（2026-12-28，1.22.0 起；使用者當天要求，比照 Gemini 全機用量）**：cc-statusline 的 `scripts/antigravity-usage.js` 讀 Antigravity CLI 自己的對話資料庫，把這台電腦上每一個 Antigravity 對話的 token 與訊息數算成每月一份（從別的對話分岔出來的對話，例如看板的編輯重送，資料庫一開始帶著原對話的步驟：每個步驟只算在做它的那個對話，不算兩次）（見公開介面的「Antigravity 全機用量」），每天再用另一種讀法對一次帳（`U/antigravity/check.json`）。這一段記的是量到什麼、沒量到什麼：

- **來源**：`~/.gemini/antigravity-cli/conversations/<對話 id>.db`，SQLite，一個對話一個檔；專案資料夾名與上層對話取自旁邊的 `conversation_summaries.db`（只讀 `conversation_id`、`workspace_uris`、`parent_conversation_id` 三欄，標題與預覽不讀）。資料庫裡的內容是 protobuf，Antigravity 沒有公開格式；欄位對應是 2026-12-28 在 agy 1.6.4、Windows 上量出來的，寫在腳本檔頭。環境變數 `ANTIGRAVITY_CLI_HOME` 可以把「家目錄」換成別的資料夾（底下一樣找 `.gemini/antigravity-cli`）：這是 cc-statusline 自己訂的、給測試用，不是 agy 的設定，agy 換了資料夾它不會跟著知道。
- **對過的數字**：同一個對話連跑三輪，agy 自己回報 24,535、49,759、25,144，跟資料庫裡四次模型呼叫的「輸入＋從快取讀的＋輸出」逐輪相同。這台電腦當時 26 個對話、21 次模型呼叫，兩種讀法的合計完全相同。
- **`in` 含從快取讀的**：Antigravity 把輸入分成「新送的」和「從快取讀的」兩個數字，寫出去的 `in` 是兩者相加、`cached` 是後者，跟 Gemini 那份「`cached` 含在 `in`」同一個意思，所以 `tokens`＝`in`＋`out` 就是 agy 自己回報的合計。
- **`turns` 跟 Gemini 不同的地方**：每一則送出的訊息都算一次。Gemini 那份會扣掉 `/` 和 `?` 開頭的指令，這裡沒有扣：要讀訊息文字才分得出來，而這支腳本不讀對話文字；Antigravity 的終端機介面會不會把指令記成一則訊息也沒有量到。
- **子對話是照欄位名推的，沒有實測**：`parent_conversation_id` 不是空的對話，tokens 算進最上層那個對話、送給它的訊息不算 `turns`（比照 Gemini 的子代理）。這台電腦沒有任何子對話可以驗證，也不知道子對話的用量會不會同時記在上層對話的資料庫裡；真的出現時要重新量。
- **只量過一種情境**：Windows；26 個對話全是經 ACP 或不開畫面的方式啟動的，沒有終端機互動畫面開的對話。macOS、Linux 的路徑是照 `agy acp --help` 的預設值（`--gemini-dir .gemini`、`--app-data-dir antigravity-cli`）推的，沒有在那兩個系統上跑過。agy 會不會自己清掉舊對話也沒有量到；被清掉的對話，算過的留著。
- **讀不懂就不給數字**：表不在、時間或用量欄位不是量到的形狀（agy 改版）時，那個對話這次算 `failed`、不進任何數字，下次再試；另一種讀法還讀得到它時，每日對帳會把它列成對不上。
- **不動 Antigravity 的檔**：agy 可能正在寫。腳本不在原地開資料庫（實測連唯讀開啟都會在旁邊留下 `-shm`、`-wal`），而是把資料庫和它的 `-wal` 複製到系統暫存資料夾裡自己的資料夾、讀完就刪；複製途中檔案又變了就重新複製，三次都不行這次就不讀。`.gemini` 底下不寫、不改、不刪任何東西。只讀有變的對話（看資料庫與 `-wal` 兩個檔的大小和修改時間）。
- **要 Node 22.13 以上**（內建的 SQLite；22.5 到 22.12 要加 `--experimental-sqlite`）。不夠時不讀，回 `ok:false` 加原因，已經算過的月份檔留著。
- **誰在讀這一份**：看板的戰情室（session-board 0.110.0 起，`lib/provider-usage.js` 的 `antigravityMonth`），只讀公開介面列的月份檔與對帳檔；看板對話自己的累計顯示仍然只算自己啟動的回合（上一段）。
- 不啟動 `agy`、不問網路、不讀 Antigravity 的登入檔與設定檔、不寫對話文字。金額照牌價換算（1.23.0 起，見下面 2027-01-02）。

**2026-12-24 起 Codex 例外**（使用者指出戰情室只算到 5 回合，實際 1,485）：戰情室的 Codex 改讀 cc-statusline 的「Codex 全機用量」（見公開介面），看板、Claude Code 裡叫的、codex exec、終端機都算；讀不到那份（cc-statusline 舊於 1.18.0）才退回只算看板上開的。同日 Copilot 也照辦（使用者同意）：改讀「Copilot 全機用量」（1.19.0 起），讀不到才退回。Gemini 也在同一天照辦（使用者要求）：改讀「Gemini 全機用量」（1.20.0 起），讀不到才退回。Antigravity 在 2026-12-28 照辦（使用者要求）：改讀「Antigravity 全機用量」（1.22.0 起），讀不到才退回。四家的退場條件都已滿足；看板自己的累計只剩兩個用途：該對話自己的顯示、以及 cc-statusline 太舊時的退路。以下是當時的理由：

理由：cc-statusline 蒐集的是 Claude Code 的用量。Codex 其實有原始來源——它自己的 rollout jsonl（`~/.codex/sessions` 底下的 rollout 檔）——但看板只顯示自己啟動回合的回報、不讀 rollout，cc-statusline 目前也不收它，所以「這台機器全部的 Codex／Copilot／Gemini 用量」還沒有來源，戰情室分家列也只算看板自己啟動的。哪天要跨 plugin 的合計，就在這份另開介面、由 cc-statusline 去收 rollout，不從看板的顯示數字長出來。

**2027-01-02 起四家也有金額與每日明細**（使用者要求：「希望看到 Claude 有呈現的資訊，其他三家都有，只是數字會根據不同家 AI 而有所不同」）。這一條改掉上面各段的「不計價」「沒有金額」「沒有每天的明細」；那些句子只剩對看板自己的累計（退路）仍然成立。分工不變：

- **cc-statusline 蒐集並計價**（1.23.0 起）：四支 `scripts/<家>-usage.js` 把每次模型呼叫記到它自己的那一天、模型、角色，照 `scripts/lib-tool-price.js` 換成美元，寫進四家每月檔的 `models`、`roles`、`cells`、`stats`。
- **單價來源**（2027-01-02 讀）：OpenAI `developers.openai.com/api/docs/pricing`、Google `aistudio.google.com/docs/pricing`、Copilot 的 MAI 模型 `docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing`。表上沒有的模型用同一類裡版本最近的那個，並標成暫估；同類也沒有的不計價，不當 0 元。一次呼叫的輸入超過門檻（OpenAI 27 萬 2 千、Google 20 萬）的加價照官方算。單價是手動維護的，不會自己去查；改了之後，下次蒐集會把每個月的金額都重算一次。
- **Copilot 先用它自己回報的點數**（1 點＝$0.01），沒回報點數的呼叫才照牌價。
- **看板只匯總與顯示**：`lib/provider-usage.js` 的 `pageOf` 把每月檔整理成跟 Claude 那一頁同樣的形狀，同一段畫面程式畫；看板不讀單價、不讀各家的用量原始紀錄。對話的名稱是內容不是用量，看板自己讀：Codex 的 `session_index.jsonl`、Copilot 的 `workspace.yaml`；Gemini、Antigravity 沒有可以直接讀的名稱，顯示編號。
- **各家各自的預算**：看板讀同一份每月檔的 `cells` 加總，跟那一家自己的預算比，到門檻通知。各家仍然不加總成一個總數。
- **還是沒有的**：Copilot、Gemini 的剩餘額度（見下一節）；Gemini、Antigravity 不回報寫入快取與壓縮次數，寫 `null` 或 0 並在畫面顯示「—」；四家的紀錄都不寫是哪個帳號用的。

## 非 Claude provider 的額度（2026-12-19，使用者批准）

額度蒐集是**可插拔的 provider 模組**：`hooks/limits/<id>.js` 一家一個，統一介面
`{id, label, collect(o), unknownReason}`。`collect` 回傳
`{at, plan, windows: [{window_minutes, used_percentage, resets_at}], reached, credits}`，
或回傳 null 表示這家查不到、`unknownReason` 用使用者看得懂的話寫明為什麼。
runner（`hooks/provider-limits.js`）把每家寫成公開介面檔 `S/<id>-limits.json`；
讀的人（session-board 額度卡）只認這個形狀，不認得任何一家的原始來源。

**新增一家 provider 的步驟**：(1) 先在這份登記它的原始來源與介面檔；
(2) 寫 `hooks/limits/<id>.js` 實作 `collect`（同步函式；只碰原始來源、只寫
數字/名稱/時間、不讀對話內容、不讀別人的憑證、不花 token）；(3) 在
`hooks/limits/index.js` 登記；(4) 加測試（假的原始來源）。讀取端不用改。
`collect` 的回傳由 runner 驗（`provider-limits.js` 的 `validateCollect`）：
`at` 要是真的過去時間、`windows` 要是陣列且每窗的百分比在 0–1000、重置
不超過視窗長度加一天、`plan` 正規化（去空白、小寫）；不合形狀（包括回傳
Promise、未來的 `at`）一律當這次沒查到，舊數字留著或寫 `unknownReason`，
不寫壞掉的介面檔。同長度視窗重複出現時，先取還在計時的，其次取最高讀數。
沒有視窗時要靠 `credits` 或 `reached` 站得住：空殼 `credits`
（`has_credits` 不是 true、不是 `unlimited`、餘額也不是數字——沒買過
加值點數就是這樣，不判用完）跟只有空白的 `reached`
都不算數字，當這次沒查到；餘額不是數字字串就當沒回報。

各家現況：

- **Claude**：`hooks/account-limits.js` 向 Claude Code 查（既有），介面檔 `S/account-limits.json`（分 profile）。
- **Codex**：先由 provider 模組（`hooks/limits/codex.js`）向 Codex 自己的
  app-server 查（`account/rateLimits/read`，2026-12-21 起，使用者要求 ↻ 要能
  主動查）：不跑回合、不花額度、不讀 Codex 的憑證，是 Codex 自己的程序回答
  自己帳號的數字；看板不自己問，只讀介面檔（跟 Copilot／Gemini 同一分工）。
  啟動頻率界定：按 ↻／看板 Codex 回合結束時問一次；背景蒐集（最多 5 分鐘一次）
  只在數字缺失或超過 30 分鐘舊時才問，不會每次 Claude 回覆都啟動 Codex 程序。
  主動查用的 `CODEX_HOME` 跟 log 蒐集同一解讀（相對路徑從家目錄算、絕對化後
  傳給 app-server），所以問的帳號跟 log 的帳號一致；跟看板回合的相對路徑
  解讀可能不一致的 caveat 同下。
  問不到（舊版 CLI、沒裝、沒回應）才退回讀 Codex 自己 session log
  （`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`，`$CODEX_HOME` 換位置）尾端
  `token_count` 事件的 `rate_limits` 快照，只取那個物件，不讀對話內容、不記 token 數。
  `CODEX_HOME` 的解讀要說清楚：蒐集端把相對路徑一律從家目錄算（`~` 也是家目錄；
  Windows 的 `C:cx` 這種 drive-relative、`\cx` 這種 root-relative 從家目錄所在
  磁碟算），所以每次蒐集看的是同一個資料夾；但 Codex 本人可能把相對路徑從它
  執行時的工作資料夾算，看板或終端機的 Codex 回合就可能把 log 寫到別的地方、
  蒐集不到。兩邊保證一致的只有絕對路徑（或 `~` 開頭），相對路徑不保證。
  `limit_id` 不是 `codex` 的是單一模型的額度桶，跳過。`at` 是查到的時間
  （app-server 回答的時間；退回 log 時是那次回覆的時間），畫面要寫幾分鐘前。
  格式不是 OpenAI
  公開介面，解析防禦式：認不得就當沒有，不給錯數字；時間戳在未來的快照不採，
  介面檔裡若有未來的 `at`（時鐘被調過、檔案從別台複製來），下一次蒐集會修掉，
  不會被它凍住。掃最近 31 天的日期資料夾（月視窗的最後一份快照可能幾週前，
  還在計時），其中依檔案修改時間最新的 48 個 log 全部看完、取 `at` 最新的一份
  （檔案修改時間不代表快照新舊，不提早停；每檔先讀尾端一小段、找不到快照才
  往前擴段，已找到更新快照後不可能贏的行只看時間戳跳過，省的是讀取與解析
  成本，不是少看 log）；48 個上限是真的上限——快照若只在
  更舊的 log 裡，這次蒐集看不到，數字就停在上次的並寫明年齡。介面檔
  `S/codex-limits.json`。
- **Copilot**：查不到。剩餘 AI Credits 只有 GitHub 未公開的內部端點，要讀使用者
  在 Copilot 登入檔裡的 OAuth token——不讀別人的憑證，所以不做，`unknownReason` 明說。
- **Gemini**：查不到。它的 `/stats` 向 Google Code Assist 端點查，要用使用者的
  OAuth access token——同上不做，`unknownReason` 明說。
- **Antigravity**（2026-12-27，1.21.0 起；使用者當天決定看板要支援這一家）：
  provider 模組（`hooks/limits/antigravity.js`）跑 Antigravity CLI 自己的 `agy usage`：
  不跑回合、不讀 Antigravity 的登入檔，是它自己的程序回答自己帳號的數字（跟 Codex 的
  app-server 同一分工）。實測 agy 1.6.4（Windows、已登入）約 1.5 秒、結束碼 0，一行一個
  額度、tab 分隔：`Gemini Models`、`Weekly Limit Remaining`、`97%`、重置時間（ISO）。
  「剩餘」換成「已用」寫進視窗；額度名稱看不出視窗長度、或既不是剩餘也不是已用的行
  跳過，不給錯數字。兩個模型群組同長度的額度，照 runner 的規則取讀數最高的。
  只在有人請它查時才啟動（看板按 ↻、看板上 Antigravity 回合結束；30 秒內查過不再查），
  沒有背景排程。
  沒量到的：沒登入、額度用完時印什麼，別種方案有沒有別的額度；查不到就寫
  `unknownReason`。介面檔 `S/antigravity-limits.json`。

哪天 Copilot/Gemini 出了不用憑證的本機來源，就在它們的模組裡實作 `collect`，
其他都不用改。（session-board 的接力佇列有 Gemini 項目，看板照這裡的 `unknownReason`
寫「額度未知：原因」，不宣稱查得到。）

## 公開介面

位置：`S`＝`~/.claude/cc-statusline/state`，`U`＝`~/.claude/usage-data`；`<sid>`＝session id 去掉非英數字後的前 24 字。
帳號 profile（2026-12-10，session-board 帳號佇列）：對話在別的 `CLAUDE_CONFIG_DIR` profile 下跑時，那是另一個帳號，它的「帳號額度」寫在該 profile 的 `cc-statusline/state/account-limits.json`（即 `S` 換成 `<CLAUDE_CONFIG_DIR>/cc-statusline/state`），不覆蓋預設帳號的。其餘介面不分 profile 存（對話紀錄在 profile 間共享，單一對話的數字跟誰跑無關）；但「每則用量紀錄」每則帶 `acct` 標明是哪個帳號產生的（見下表），要分帳號匯總就照它分。讀某個帳號的額度，就是讀它 profile 下的那份；沒有 profile（預設帳號）讀原本的 `S/account-limits.json`。
規則：欄位只加不改，加欄位不升 `v`（舊讀取端忽略未知欄位）；`v` 只標形狀世代，舊欄位的意思不變；非改不可時另開一個檔名，並先通知所有使用方。

| 介面 | 檔案 | 欄位 | 多久更新 | 產生者 |
| --- | --- | --- | --- | --- |
| 帳號額度 | `S/account-limits.json` | `v:1`、`at`、`tried`、`none`、`five_hour`、`seven_day`；視窗是 `{used_percentage, resets_at(秒或 null)}` 或 null。null＝帳號沒有這個額度；`resets_at` 是 null＝有、目前沒在計時；`none:true`＝這個帳號沒有這種額度（API key） | 每次回覆完，最多 5 分鐘一次 | `hooks/account-limits.js`（1.9.0 起） |
| Codex 帳號額度 | `S/codex-limits.json` | `v:1`、`at`（查到的時間；退回 log 時是那次回覆的時間）、`plan`、`five_hour`、`seven_day`、`windows`（全部視窗，`{used_percentage, resets_at(秒或 null), window_minutes, at}`，短到長；同長度重複出現先取還在計時的、其次最高的那個；每窗的 `at`＝那一窗數字查到的時間，補回的舊窗帶它原本的時間，讀取端每列照自己的 `at` 標年齡，新窗不繼承舊窗的年齡；沒有 `at` 的舊檔照整份的 `at`）、`reached`、`credits`（`has_credits:false` 且 `balance:null` 是沒買過加值點數的常態，寫成 null、不判用完；同狀態寫成 `balance:"0"` 且視窗都已重置／未計時也一樣寫成 null、不判用完，只有完全沒回報視窗的點數制方案餘額 0 才保留；`balance` 寫進介面檔一律是數字或 null，來源寫成數字字串也換成數字，同一筆餘額不因寫法不同被判成兩種）、`source`（`asked`＝app-server 主動查、`log`＝session log 快照；1.17.0 起加，`v` 不升：舊讀取端忽略未知欄位）、`tried`；視窗 null＝方案沒有這個視窗。主動查只回部分視窗長度時，只保留還在計時、且不是別的方案的舊窗（未計時的舊窗不沿用、方案不同不帶；舊紀錄沒記方案名、而這次回答有方案名時可以補，否則那種舊紀錄的 5 小時列永遠補不回來），合併後整份 `at` 照最舊那份、每窗照自己的 `at`；主動查沒回 plan 時不繼承舊 plan、也不帶入任何舊窗（證明不了是同一個帳號）。主動查連續失敗（沒登入等）拉長下次主動查間隔（10→60 分鐘退避，log 蒐集與按 ↻ 不受影響）。其他 provider 同形狀：`S/<id>-limits.json`，查不到時是 `{v:1, tried, unknown: 原因}` | Claude 回覆完（Stop hook 觸發，最多 5 分鐘一次）、看板 Codex 回合結束（看板請 cc-statusline 重查，見「入口」）、按 ↻ 立即 | `hooks/codex-limits.js`／`hooks/provider-limits.js`（1.16.0 起） |
| 單一對話用量 | `S/claude-toksum2-<sid>.json` | `v:1`、`at`、`total`：`cost`、`tok`、`mainCost`、`mainTok`、`agentCost`、`agentTok`、`agentRuns`、`unpricedTok`、`approxTok`（後兩個大於 0＝有一部分沒有單價或是暫估單價）；`context`：`{tokens, model, effort, at}`，最近一則回覆送進模型的量，還沒回覆過是 null | 回覆完、送出訊息、子代理結束、狀態列刷新 | `scripts/lib-session-usage.js`（1.10.0 起） |
| 每則用量紀錄 | `U/records/meta.json`、`U/records/<yyyy-mm>/<專案>.jsonl`（專案＝對話紀錄的資料夾名，超過 180 字的縮短，跟 `meta.projects` 同名） | 一行一則，已去重、已計價。行只增不減，但既有行會改寫：同一則後來讀到較大的 token 數、或牌價變了，就改那一行的 token 與費用（1.19.0 起；快取這些檔的人要看檔案時間，不能只讀新增的部分）。`id` 後面有 `#n` 的是同一則回覆裡第 n 次、被拒前已有輸出的嘗試，照它自己的模型計價。欄位：`id`、`ts`、`sid`、`agent`、`role`、`team`、`file`、`line`、`model`、`key`、`in`、`out`、`cw5`、`cw1`、`rd`、`think`、`cost`、`flag`、`entry`、`acct`；0 與空字串省略；月份照 `ts` 的 UTC。`acct`（1.15.0 起，2026-12-10）＝產生該則的帳號 profile 識別：該 profile 設定目錄絕對路徑的 md5 base64 前 12 字（`scripts/lib-records.js` 的 `acctKey(dir)`；預設帳號算 `~/.claude` 的，所以每個帳號都有值可對應；路徑本身不寫進紀錄）。依據是 hook 指名該對話來收集時的 `CLAUDE_CONFIG_DIR`（那就是該對話跑的帳號），從什麼時候起是哪個帳號另記在 `U/records/.own/accts.json`；全掃收集到的（1.18.0 起）照那個對話自己的 hook 說過的、那一則當時的帳號蓋章，不看全掃程序自己的環境（它不代表那些對話的帳號，蓋了會歸錯）。沒有 `acct`＝不知道是哪個帳號（舊紀錄、那個對話的 hook 從沒說過的、早於它第一次說的），匯總時當未知，不要當預設帳號。`meta.json`：`v:1`、`at`、`prices`、`modelIds`、`projects`、`months`、`records`、`unread`（上次全部看過時有幾份讀不到，不是 0 就代表可能少算）。逐欄說明在 `scripts/lib-records.js` 檔頭。Claude Code 清掉對話紀錄之後仍留著 | 該對話回覆完、送出訊息、子代理結束；全部對話最多 10 分鐘一次（`meta.at`＝上次全部看過的時間） | `scripts/lib-records.js`（1.10.0 起） |
| 全機用量明細 | `U/cc-statusline-usage-detail.json` | `v:1`、`at`、`sig`、`tz`、`prices`、`modelIds`、`byDay`、`byModel`、`byProject`、`sessions`、`sessionsTotal`、`sessionsRest` | 最多 15 分鐘一次（1.9.x 是 6 小時） | `scripts/all-usage-refresh.js`：從每則用量紀錄匯總（1.9.0 起） |
| Codex 全機用量 | `U/codex/<yyyy-mm>.json` | `v:1`、`at`、`month`（本機時間）、`turns`、`tokens`（＝`in`＋`out`；`cached` 含在 `in`、`reason` 含在 `out`）、`in`、`cached`、`out`、`reason`、`runs`、`noTokens`（1.19.0 起：Codex 沒寫下 token 的回合數，多半是中途停掉或失敗；它們用了多少不在任何數字裡）、`sessions`：`[id, 專案資料夾名, 來源, tokens, turns, 最後時間(毫秒), noTokens]`，tokens 多到少。來源：`board` 看板、`claude` Claude Code 裡叫的、`exec` codex exec、`terminal` 終端機、`other`。沒有對話文字；1.23.0 起另有 `models`、`roles`、`cells`、`stats`（每天、每個模型的用量與金額，見表下「四家每月檔的每日明細」） | 有人請它蒐集時（見入口） | `scripts/codex-usage.js`（1.18.0 起）：讀 Codex 自己的執行紀錄 `sessions/`、`archived_sessions/` 的 rollout 檔；紀錄檔被刪後，算過的留著 |
| Copilot 全機用量 | `U/copilot/<yyyy-mm>.json` | `v:1`、`at`、`month`（本機時間）、`turns`、`noTokens`、`tokens`（＝`in`＋`out`；`cached`、`written` 含在 `in`，`reason` 含在 `out`）、`in`、`cached`、`written`、`out`、`reason`、`credits`（AI Credits）、`noCredits`（沒回報 credits 的呼叫數）、`premiumRequests`（只算由你的訊息開始的呼叫，跟 Copilot 自己的結算相同）、`runs`、`sessions`：`[id, 專案資料夾名, '', tokens, turns, 最後時間(毫秒), noTokens, credits, premiumRequests]`。沒有對話文字；1.23.0 起另有 `models`、`roles`、`cells`、`stats`（每天、每個模型的用量與金額，見表下「四家每月檔的每日明細」） | 有人請它蒐集時（見入口） | `scripts/copilot-usage.js`（1.19.0 起）：讀 Copilot CLI 自己的紀錄 `session-state/*/events.jsonl`；紀錄被刪後，算過的留著 |
| Gemini 全機用量 | `U/gemini/<yyyy-mm>.json` | `v:1`、`at`、`month`（本機時間）、`turns`（送出的訊息，`/` 和 `?` 開頭的指令不算）、`noTokens`（沒等到帶 token 數的回覆）、`tokens`（＝`in`＋`out`；`cached` 含在 `in`、`reason` 含在 `out`；工具結果另佔的 token 算在 `in`）、`in`、`cached`、`out`、`reason`、`runs`、`sessions`：`[id, 專案資料夾名, '', tokens, turns, 最後時間(毫秒), noTokens]`。子代理的 tokens 算在它的對話裡。沒有對話文字；1.23.0 起另有 `models`、`roles`、`cells`、`stats`（每天、每個模型的用量與金額，見表下「四家每月檔的每日明細」） | 有人請它蒐集時（見入口） | `scripts/gemini-usage.js`（1.20.0 起）：讀 Gemini CLI 自己的紀錄 `.gemini/tmp/*/chats/`；Gemini 預設 30 天清掉自己的紀錄，算過的留著 |
| Antigravity 全機用量 | `U/antigravity/<yyyy-mm>.json` | `v:1`、`at`、`month`（本機時間）、`turns`（送出的訊息；跟 Gemini 不同，指令沒有另外扣掉）、`noTokens`（沒等到帶 token 數的模型呼叫）、`tokens`（＝`in`＋`out`；`cached` 含在 `in`、`reason` 含在 `out`）、`in`（新送的加上從快取讀的）、`cached`（從快取讀的）、`out`、`reason`、`runs`、`sessions`：`[id, 專案資料夾名, '', tokens, turns, 最後時間(毫秒), noTokens]`，跟 Gemini 那份同形狀；`id` 是 Antigravity 的對話 id。子對話的 tokens 算在最上層那個對話裡、送給它的訊息不算 `turns`（沒有實測，見「非 Claude provider 的用量」）。沒有對話文字；1.23.0 起另有 `models`、`roles`、`cells`、`stats`（每天、每個模型的用量與金額，見表下「四家每月檔的每日明細」） | 有人請它蒐集時（見入口）；每天對帳時也會先蒐集一次 | `scripts/antigravity-usage.js`（1.22.0 起）：讀 Antigravity CLI 自己的對話資料庫 `.gemini/antigravity-cli/conversations/*.db`（複製出來讀，不動原檔）；對話被清掉後，算過的留著。要 Node 22.13 以上。只在 Windows、agy 1.6.4 量過 |
| 用量對帳 | `U/check.json` | `v:1`、`at`、`unread`（這次讀不到的對話檔數）、`months`：`{yyyy-mm（本機時間）: {records, compared, gone, low, missing, twice, in, out, cw, rd, think, tok, cost}}`。`records`＝紀錄則數、`compared`＝跟原始對話逐欄比過的、`gone`＝原始對話已被 Claude Code 清掉、無從比對的、`low`／`missing`／`twice`＝記少、漏記、重複的則數，其餘是少算的量。三個都是 0＝一致。`low`／`missing` 是自動補過一次之後還剩的 | 一天一次，跟著全機用量更新 | `scripts/usage-check.js`（1.19.0 起）：用另一套讀法重讀原始對話，不共用收集時的程式 |
| Codex／Copilot／Gemini／Antigravity 對帳 | `U/codex/check.json`、`U/copilot/check.json`、`U/gemini/check.json`、`U/antigravity/check.json` | `v:1`、`at`、`unread`（這次讀不到的紀錄檔數）、`months`：`{yyyy-mm（本機時間）: {runs, compared, gone, off, tok}}`。`runs`＝那個月有用量的執行紀錄數、`compared`＝紀錄還在、這次讀得到而比過的、`gone`＝紀錄已被清掉、無從比對的、`off`＝兩種算法對不上的（自動重讀過一次之後還剩的）、`tok`＝差多少 tokens（多或少都算）。比的是整份紀錄的總數，分不出差在哪個月，所以跨月的紀錄對不上時，它涵蓋的每個月都列、差額相同，各月不可以相加。沒用過的那家沒有這個檔，或 `months` 是空的 | 一天一次，接在用量對帳後面 | `scripts/tool-check.js`（1.20.0 起；Antigravity 1.22.0 起）：Codex 用每次呼叫的數字對累計值，Copilot 用它的結算對逐次紀錄，Gemini 用每則的總數對各分項，Antigravity 用它另外記下的每次模型呼叫（資料庫的 `gen_metadata` 表）對各步驟上記的數字（`steps` 表）；Antigravity 蒐集時讀不懂、這一種讀法卻讀得到的對話也列在 `off`（歸在那個檔最後修改的月份），兩種都讀不到的算 `unread` |
| 壓縮次數 | `S/claude-compacts-<sid>.json` | `count`＝這段對話自己壓縮幾次、`last`＝最近一次（毫秒）；沒有檔＝0 次。1.11.0 起加 `v:1`、`inherited`＝從哪段對話複製出來時、那段當時已經壓縮過幾次（`--fork-session` 從那段最後一次壓縮接著開始，0＝不是）、`from`＝那段的 session id（認不出來是空字串或沒有）、`inheritedAt`＝帶過來的那次壓縮的時間。畫面上的「壓縮幾次」＝`count + inherited`。1.13.0 起加 `autoPre`＝這段對話自己最近一次**自動**壓縮時 context 有多少 tokens（對話紀錄壓縮邊界的 `compactMetadata.preTokens`；你下的 /compact 不算）、`autoAt`＝那次的時間（毫秒）；沒自動壓縮過就沒有這兩欄。autoCompactWindow 是 auto 或沒設時，Claude Code 在哪裡壓縮沒有寫在任何設定裡，這是它實際壓縮的位置。對話紀錄裡自己的壓縮邊界比 hook 記的多（狀態檔被清過、當時沒裝）時，`count` 補到邊界數；只補最近 30 天有動的對話 | 壓縮時；回覆完、每 10 分鐘全機看一次對話紀錄時補上 | `hooks/compact-monitor.js`、`scripts/lib-compacts.js`（由 `scripts/lib-records.js` 執行） |
| 訊息數 | `S/claude-msgcount-<sid>` | 純文字的整數 | 送出訊息時 | `hooks/summary-updater.js` |
| 最近訊息 | `S/claude-msgs-<sid>.json` | `[{r:'u' 或 'a', t:文字}]`，最多 30 則（含對話文字） | 送出訊息、回覆完 | `hooks/message-tracker.js` |
| 摘要 | `S/claude-summary-<sid>.txt` | 一行文字（含對話文字） | Claude 更新時 | `hooks/summary-updater.js` 提示、由 Claude 寫 |
| 子代理 | `S/claude-agents-<sid>.json` | `{id: {name, status:'running'或'done', started, finished}}`；只留最近的，不是全部 | 子代理開始、結束 | `hooks/subagent-tracker.js` |
| skill | `S/claude-skills-<sid>.json` | `{名稱: {count, last}}`；只留最近的 | 用到時 | `hooks/skill-tracker.js` |
| MCP 呼叫 | `S/claude-mcp-<sid>.json` | `{名稱: {count, errors, last}}`；只留最近的 | 用到時 | `hooks/mcp-tracker.js` |
| 改過的檔 | `S/claude-files-<sid>.json` | 檔名陣列，最近 8 個 | 改檔時 | `hooks/file-tracker.js` |

**四家每月檔的每日明細**（`U/codex`、`U/copilot`、`U/gemini`、`U/antigravity` 的 `<yyyy-mm>.json`，1.23.0 起；`v` 仍是 1，只加欄位，舊檔沒有這四欄時當作「還沒有」，不當 0）：

- `models`：`[模型名, 單價是否確定(1/0), 有沒有單價(1/0)]`。模型名空字串＝紀錄沒寫是哪個模型。同一個模型的呼叫單價情形不同（Copilot 只有一部分回報點數）時會有好幾列，顯示時要自己併。
- `roles`：`''`＝對話自己，其他是子代理的名稱，`'?'`＝子代理但不知道名稱。一個子代理一列，所以同名的會有好幾列；要數派了幾次就數列數。
- `cells`：`[日, sessions 的第幾個, models 的第幾個, roles 的第幾個, 輸入(不含快取), 輸出, 寫入快取, 讀取快取, 美元, 呼叫次數]`，索引從 0 起。`輸入＋寫入快取＋讀取快取` 加總＝那個月的 `in`，`輸出` 加總＝`out`。沒有單價的那幾列美元是 0，要看 `models` 的第三欄分辨，不可以當成免費。
- `home`（只有 Codex、Copilot）：這次讀的是哪個資料夾（已解開 `CODEX_HOME`／`COPILOT_HOME`）。要在那裡找別的東西（例如對話名稱）就用它，不要自己再解一次。
- `stats`：跟 `sessions` 同順序，`[壓縮次數, 最近一次呼叫的輸入 tokens, 模型視窗大小, 送出的訊息數]`，是整個對話到現在的，不只這個月；那一家不回報的是 `null`。
- 紀錄檔在 1.23.0 之前就被刪掉的（對話自己的或它子代理的那一份），那一份的整個月記在它最後那一天、模型名空字串、沒有金額。

不是公開介面（只有 cc-statusline 自己用）：`~/.claude/rate-limit-snapshots.json`、`U/cc-statusline-all-usage.json`、`U/cc-statusline-cumulative.json`、`U/cc-statusline-prices.json`、`U/records/.own/`、`U/codex/.own.json`、`U/copilot/.own.json`、`U/gemini/.own.json`、`U/antigravity/.own.json`、`U/<codex｜copilot｜gemini｜antigravity>/.check.json`、`S/claude-crons-*`、`S/claude-agent-models-*`。

## 入口（請 cc-statusline 現在做）

| 入口 | 指令 | 做什麼 | 限制 | 版本 |
| --- | --- | --- | --- | --- |
| 立即重查 provider 額度 | `node <cc-statusline>/hooks/provider-limits.js --refresh <provider-id>` | 馬上蒐集那一家的額度、寫進 `S/<id>-limits.json`，印一行 `{ok, asked, at, tried, error?, note?}`（契約與下面 Claude 的一樣）。Codex 先向它自己的 app-server 主動查（`account/rateLimits/read`，1.17.0 起；多桶取 `codex` 桶，`spendControlReached`／`ordinaryUsageAllowed:false` 映射成 `reached`），查不到才退回重讀 session log；Antigravity 跑它自己的 `agy usage`（1.21.0 起，約 1.5 秒）；查不到的家回 `ok:false` 加原因（沒裝／版本太舊／未登入都在原因裡）。Claude 不走這條：它分 profile 查（下面那條），在這裡問只回報現有數字（`asked:false`）、不寫檔 | 30 秒內蒐集過就不再蒐集（每一家各自算，`tried` 在未來也算剛蒐集過，不繞節流）。不花 token | 1.16.0 起 |
| 立即蒐集 Codex 用量 | `node <cc-statusline>/scripts/codex-usage.js --refresh` | 把新的 Codex 執行紀錄算進 `U/codex/<yyyy-mm>.json`，印一行 `{ok, at, files, read, failed?, error?}`。只讀有變的檔 | 不問網路 | 1.18.0 |
| 立即蒐集 Copilot 用量 | `node <cc-statusline>/scripts/copilot-usage.js --refresh` | 把新的 Copilot 對話紀錄算進 `U/copilot/<yyyy-mm>.json`，印的跟上一條同形狀 | 不問網路 | 1.19.0 |
| 立即蒐集 Gemini 用量 | `node <cc-statusline>/scripts/gemini-usage.js --refresh` | 把新的 Gemini CLI 對話紀錄算進 `U/gemini/<yyyy-mm>.json`，印的跟上面同形狀 | 不問網路 | 1.20.0 |
| 立即蒐集 Antigravity 用量 | `node <cc-statusline>/scripts/antigravity-usage.js --refresh` | 把新的 Antigravity CLI 對話算進 `U/antigravity/<yyyy-mm>.json`，印的跟上面同形狀（`failed`＝這次讀不懂、沒有算進去的對話數）。只讀有變的對話。Node 不到 22.13 而且有對話可讀時，回 `ok:false`、`error` 寫明要哪一版，已經算過的檔不動 | 不問網路、不啟動 `agy`、不動 `.gemini` 底下的檔 | 1.22.0 |
| 看板 Codex 回合結束 | 看板呼叫上面那條 `--refresh codex`（不是新入口） | 看板自己啟動的 Codex 回合結束時，那次回覆剛把新快照寫進 Codex 的 log，看板請 cc-statusline 現在蒐集，額度卡與接力提醒不用等下一次 Claude 回覆或按 ↻。看板只觸發、不讀 log | 看板端 30 秒節流（節流內結束的回合排一次 trailing 蒐集、不丟掉；蒐集失敗自動重試兩次；看板自己的整合對話不占名額），cc-statusline 端同樣 30 秒節流；不花 token、不等它查完 | 1.16.1 起 |
| 立即重查額度 | `node <cc-statusline>/hooks/account-limits.js --refresh` | 不等平常的 5 分鐘，馬上向 Claude Code 查一次額度、寫進 `S/account-limits.json`，查完印一行 `{ok, asked, at, tried, error?, note?}`（`asked`＝這次有沒有真的去查）。帶 `CLAUDE_CONFIG_DIR` 跑，就是查那個 profile 帳號的額度、寫進它自己的那份（2026-12-10） | 30 秒內查過（含別人觸發的）就不再查、直接回那次的結果；正在查就等它查完。不花 token，約 2 秒 | 1.11.0 起；舊版不印任何東西 |

三條重查入口同一個契約：這次沒查到新數字但舊數字還在，是 `ok:true` 加 `note`
明說顯示的是舊數字（舊數字不被「查不到」蓋掉）；完全沒有數字、或查到了但
寫不進介面檔，是 `ok:false` 加 `error`。

「單一對話用量」與「每則用量紀錄」的同一個對話，合計相同；例外是 2.1.32x 之前複製出來的對話：前者把帶過來的舊內容也算進去，後者算原本那個對話的。

## 現況登記

`hooks/tests/data-boundary.test.js` 會掃其他 plugin 的程式，凡是碰到 token 欄位、花費欄位、額度來源的檔都要登記在下面，沒登記就失敗；登記了但已經不碰的也會失敗。格式：`檔案 | 種類 | 說明`。種類只有兩種：

- `own-run`：符合上面「自己啟動的那一次執行」的例外。
- `gap`：不符合界線，還沒搬。新程式不可以登記成 gap，要使用者同意。

```boundary
goal2/lib/engine.js | own-run | 一個 run 自己的花費（同一個 run 內累計，不跨 run 加總）
session-board/lib/goal2.js | own-run | 轉述 goal2 的 run 紀錄
session-board/public/index.html | own-run | 顯示 goal2 的 run 花費
session-board/lib/aside.js | own-run | 單次執行的花費；接續對話的不顯示
session-board/lib/decide.js | own-run | 單次執行的花費
session-board/lib/inbox/triage.js | own-run | 單次執行的花費
session-board/lib/codex.js | own-run | 看板自己啟動的 Codex 回合回報的 token，只做該對話累計顯示（見「非 Claude provider 的用量」）
session-board/lib/copilot.js | own-run | 看板自己啟動的 Copilot 回合回報的 AI Credits／premium requests，只做該對話累計顯示（見「非 Claude provider 的用量」）
session-board/lib/gemini.js | own-run | 看板自己啟動的 Gemini 回合回報的 token，只做該對話累計顯示（見「非 Claude provider 的用量」）
session-board/lib/antigravity.js | own-run | 看板自己啟動的 Antigravity 回合回報的 token，只做該對話累計顯示與戰情室讀不到全機用量時的退路（見「非 Claude provider 的用量」）
session-board/lib/provider-usage.js | own-run | 自己啟動回合回報的累計形狀、按月分桶與戰情室分家匯總（lib/chat.js 只呼叫它，2026-12-12 起不再自己碰用量欄位），不讀 rollout（見「非 Claude provider 的用量」）
session-board/lib/line.js | own-run | 單次執行的 token
harness/hooks/templates/compact-handoff.js | own-run | 單次執行的花費
harness/hooks/templates/learn-reflect.js | own-run | 單次執行的花費
```
