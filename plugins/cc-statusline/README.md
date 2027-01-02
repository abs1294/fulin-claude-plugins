# cc-statusline

資訊密度高的 Claude Code status line。一次把當前狀態攤在眼前：目錄、git repo/branch、模型、本 session 成本、token 用量與 context 佔比、5h quota 額度與重置倒數、執行中的 subagent、觸發中的 skill、memory 與 MCP server 健康狀態、近期編輯過的檔案、動作歷史。

特點：

- **多欄排版**：左右分欄 + 全寬列混排，資訊多但不亂。
- **East-Asian 寬字對齊**：中文/emoji 等寬字元照 UAX #11 正確算寬，欄位不會歪。
- **原子寫入的跨進程狀態快取**：多個 Claude Code session 同時跑也不會寫壞共享狀態（CAS-style merge + rename 原子寫）。
- **逐列開關**：附 `/cc-statusline-rows` skill，用自然語言開關任一列或整條關閉，也可調面板寬度邊距。

---

> **別的 plugin 要用額度、token、花費、對話活動**：先看 [docs/data-boundary.md](docs/data-boundary.md)。cc-statusline 負責蒐集，其他 plugin 只讀公開介面、不碰原始來源；匯總兩邊都可以做。介面清單、使用規則、還沒搬的地方都在那份，`hooks/tests/data-boundary.test.js` 會掃。

## 資料從哪來：8 支 tracker hooks（裝 plugin 即自動註冊）

status line 上的 agents / MCP 呼叫 / skills / 近期編輯 / 動作歷史 / 頂部摘要 / compact 次數，不是 statusline.js 自己變出來的——它們由 8 支 tracker hooks 在對應事件時寫入狀態檔（`~/.claude/cc-statusline/state/claude-<kind>-<sid>.json`），statusline.js 只負責讀：

| hook | 事件 | 餵哪一列 |
|------|------|----------|
| `message-tracker.js` | UserPromptSubmit、Stop | history（動作歷史） |
| `summary-updater.js` | UserPromptSubmit | summary（頂部摘要） |
| `file-tracker.js` | PostToolUse (Write\|Edit) | edited（近期編輯檔案） |
| `skill-tracker.js` | PostToolUse (Skill) | skills（觸發中的 skill） |
| `subagent-tracker.js` | SubagentStart/Stop | agents（執行中的 subagent；名字前綴 `(f)/(o)/(s)/(h)` 標該 agent 用的模型＝fable/opus/sonnet/haiku——hook payload 沒有 model 欄位，statusline.js 渲染時 lazy 讀各 subagent transcript 前 256KB 抓 model id、快取於 `claude-agent-models-<sid>.json`；transcript 尚未寫入時暫無前綴、下次渲染補上） |
| `mcp-tracker.js` | PostToolUse (`mcp__.*`) | mcps（**MCP 工具呼叫活動**：呼叫過哪些 MCP 工具＋次數＋失敗數＋多久前，顯示在 agents 區塊正下方。名字在 hook 端就縮成 `Server__tool`——砍掉 `mcp__` 前綴與 `claude.ai `／`plugin:x:` 前綴，故 `mcp__claude_ai_Gmail__create_draft` → `Gmail__create_draft`；以 `__` 雙底線為 server／tool 分界，且只在砍完 server 名仍非空時才砍，故真的叫 `plugin_foo`／`claude_ai` 的 server 不會被吃掉自己的名字。顯示位置為該欄**欄底固定保留**（比照 crons），不是接在 agents 後面的流動內容——否則 agents 一有內容就會把格數吃光、呼叫名稱一個都顯示不出來。與 `memory_mcp` 的**連線健康**是兩回事） |
| `compact-monitor.js` | PreCompact | compact 計數 |
| `cron-tracker.js` | PostToolUse (CronCreate|CronDelete|ScheduleWakeup) | crons（排程狀態，有排程時佔 agents/skills 欄底兩行、無排程不佔位；一次性排程逾時自動視為已觸發剔除，循環排程顯示至刪除） |

這些 hooks 由本 plugin 的 `hooks/hooks.json` **在安裝啟用時自動註冊**（v0.2.0 起），不需手動設定。沒有它們，上述各列會永遠空白（其餘列如 dir/repo/model/cost 不受影響）。quota 沒有 hooks 也會顯示，但只有各 session 上次被告知的數字；有 hooks 時每次問答結束會在背景查一次真正的額度（5 分鐘內不重複、不花 token），結果在 `~/.claude/cc-statusline/state/account-limits.json`。要馬上重查（看板的 ↻）用 `node hooks/account-limits.js --refresh`，30 秒內查過就不再查。

> **狀態檔位置**（v1.7.0 起）：原本放在系統暫存目錄（`%TEMP%` / `/tmp`），Windows 的 Storage Sense／磁碟清理會按檔齡清掉，開了十天的 session 會發現 agents／skills 歷史憑空消失（實際發生於 2026-11-03：所有三天前的狀態檔一次全沒）。現改放 `~/.claude/cc-statusline/state/`，只有本 plugin 會動它；`message-tracker` 每天掃一次、刪 30 天未更新的檔。升級後舊 session 的 temp 檔會在較新時自動複製過來，不用手動搬。

> ⚠️ **重複註冊警告**：若你以前曾手動把這些 tracker 複製到 `~/.claude/hooks/` 並註冊在自己的 `settings.json`，啟用本 plugin 後同一事件會**跑兩份**（history 列會出現重複條目）。請二選一：移除 settings.json 裡的手動註冊，或不啟用本 plugin 的 hook（開發機直接把 settings.json 指向 repo 內路徑時，就不要同時啟用本 plugin）。

## cost 列怎麼算：官方牌價換算，新模型自動回填單價

`cost $X (all $Y) · N min` 各段：

- **`$X`**：本 session（主對話＋所有 subagent）照 API 牌價換算的等值金額。從 transcript 每一輪的 token 用量逐筆計價（依 message.id 去重），不是讀 Claude Code 給的 `total_cost_usd`（那個不含 subagent）。1.10.0 起不只狀態列會更新，回覆完、送出訊息、子代理結束時 hook 也在背景接著算，看板裡的對話、`claude -p` 都算得到；其他 plugin 一律讀 `~/.claude/cc-statusline/state/claude-toksum2-<sid>.json` 的 `v`、`at`、`total`，不自己算。
- **`(all $Y)`**：本機 `~/.claude/projects` 底下所有 session 的同一種換算加總。由背景的 `scripts/all-usage-refresh.js` 從每則用量紀錄（`~/.claude/usage-data/records/`，見 docs/data-boundary.md）匯總好寫進快取，最多每 15 分鐘一次。同時另外寫 `~/.claude/usage-data/cc-statusline-usage-detail.json`：按日、按模型、按專案、按 session 的美元明細（含輸入／輸出／快取寫入／快取讀取四項、開場固定底、thinking token）與牌價快照，給別的 plugin 查「花在哪」用（harness 的健檢讀它）；金額是 API 等值，不是訂閱的實際扣款。
- **`N min`**：本 session 開著的時間（Claude Code 給的 `total_duration_ms`，含閒置）。

單價表在 `scripts/lib-price.js`，分五種計價：輸入、輸出、5 分鐘快取寫入、1 小時快取寫入、快取讀取。模型 id 先正規化（`claude-opus-5-5`、`claude-haiku-4-5-20251001` → `opus-5-5`、`haiku-4-5`），**只認完全相同的 key**。

遇到表裡沒有的模型（通常是新版上線）時：
1. 暫時用同系列版本最接近的單價頂著算（例如沒見過的 `opus-6` 先用 Opus 5.5、已退役的 `opus-3` 先用 Opus 4；前後兩個版本一樣近時取較新的那個），金額前面加 **`~`**，表示這是暫估。
2. 背景起 `scripts/price-refresh.js` 抓官方單價頁（`platform.claude.com/docs/en/about-claude/pricing.md`），依表頭欄名解析後寫進 `~/.claude/usage-data/cc-statusline-prices.json`。回填只補內建表**沒有**的模型，不會覆蓋內建單價；表頭缺欄或解析不到 5 列就整批不寫。
3. 單價表一變，已快取的金額（本 session 累計、`(all)` 快取）自動作廢重算，`~` 消失。

官方頁也查不到的模型，6 小時內不會再重查，金額維持 `~`。每次抓取最多 45 秒，逾時記下失敗原因後結束；同一時間最多只有一支背景程序在抓。完全找不到同系列的模型不計價（算 0），也會標 `~`。

## 其他 CLI 的全機用量：Codex、Copilot、Gemini、Antigravity

狀態列本身只顯示 Claude Code 的花費，但 cc-statusline 也負責蒐集這台電腦上另外四家 CLI 的用量，給別的 plugin（例如看板的戰情室）讀。每家每月一份 `~/.claude/usage-data/<家>/<yyyy-mm>.json`：token、送出的訊息數、每個對話一列；1.23.0 起另有每天、每個模型的用量與照官方 API 牌價換算的美元（Copilot 用它自己回報的點數換算）。不含對話文字。欄位說明與誰可以讀見 `docs/data-boundary.md`。

| 家 | 立即蒐集的指令 | 讀它自己的什麼紀錄 |
| --- | --- | --- |
| Codex | `node scripts/codex-usage.js --refresh` | `~/.codex` 的 `sessions/`、`archived_sessions/` |
| Copilot | `node scripts/copilot-usage.js --refresh` | `~/.copilot/session-state/*/events.jsonl` |
| Gemini | `node scripts/gemini-usage.js --refresh` | `~/.gemini/tmp/*/chats/` |
| Antigravity（1.22.0 起） | `node scripts/antigravity-usage.js --refresh` | `~/.gemini/antigravity-cli/conversations/*.db` |

每支都只讀有變的紀錄，印一行結果（`ok`、讀了幾個檔、失敗時的原因）。紀錄被那一家自己清掉之後，算過的數字留著。每天一次，`scripts/tool-check.js` 會用另一種算法把每個對話再算一遍，對不上的寫進 `<家>/check.json`。

Antigravity 那一支的幾件事：

- 它的對話紀錄是 SQLite 資料庫，所以要 **Node 22.13 以上**（用 Node 內建的 SQLite）。版本不夠時不讀，結果裡會寫原因。
- 不動 Antigravity 的檔：把資料庫複製到系統暫存資料夾再讀，讀完就刪。
- 從別的對話分岔出來的對話（看板的「編輯重送」）一開始帶著原對話的步驟；每個步驟只算在做它的那個對話，不會算兩次。
- 資料庫的格式沒有公開文件，是實測對出來的（agy 1.6.4、Windows）。Antigravity 改版後讀不懂的對話不會算進去，結果的 `failed` 會說有幾個。
- macOS、Linux 的資料夾位置是照 `agy` 的說明推的，沒有在那兩個系統上實跑。

## ⚠️ 安裝需手動一步（plugin 無法自動接上 status line）

Claude Code **不支援由 plugin 自動設定主 status line**（plugin.json 沒有這個欄位，此為官方限制）。所以裝完 plugin 後，還需要在 `settings.json` 加一段 `statusLine` 指到本 plugin 帶的腳本——但**這步不必自己動手：直接跟 Claude 說「幫我設定 statusline」即可**，它會觸發 `/cc-statusline-setup` 替你寫入（先問你要寫哪個 scope、同意才寫）。想手動加的話照下方步驟。

好消息：可以用 `${CLAUDE_PLUGIN_ROOT}` 變數，它永遠指到「當前啟用版本」的 plugin 目錄，**升版也不會壞**，不用填含版本號的絕對路徑。

### 步驟

1. 安裝 plugin：

   ```text
   /plugin marketplace add abs1294/fulin-claude-plugins
   /plugin install cc-statusline@fulin-plugins
   ```

2. **設定 `settings.json`**。兩種方式擇一：

   **(a) 讓 skill 幫你設（推薦）**——裝完後直接跟 Claude 說「幫我設定 statusline」，會觸發 `/cc-statusline-setup`。它會**先問你**要寫全域還是單一專案、若已有 statusLine 會問你要不要覆蓋，**同意才寫**，不自動改設定。

   **(b) 手動加**——在你的 `~/.claude/settings.json`（使用者層，全域生效）加入：

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "node \"${CLAUDE_PLUGIN_ROOT}/statusline.js\"",
       "padding": 0,
       "refreshInterval": 30
     }
   }
   ```

   > 只想在單一專案啟用就寫進該專案的 `.claude/settings.json`（同一段內容）。
   > 已經有 `statusLine` 設定的話，改掉 `command` 那行即可。

3. 重載讓設定生效（送出下一則訊息、或 `/reload` 一類的重整動作）。約 30 秒（`refreshInterval`）刷新一次。

前置依賴：
- **Node.js** — statusline.js 與 7 支 tracker hooks 都是 node 腳本（缺 node 整條 status line 空白）。
- **git CLI** — repo/branch/變更行數那列用；缺 git 該列留空、其餘正常。
- **claude CLI** — 選配的 MCP 狀態刷新跑 `claude mcp list`（見下方選配段）；缺就顯示最後快取或留空。
- **PowerShell**（僅 Windows）— 個別欄位輔助查詢用；非 Windows 或缺少時該欄位安全降級。

---

## 逐列開關 `/cc-statusline-rows`

裝好 plugin 後，直接用自然語言調整顯示，例如：

- 「關掉 status line 的 cost 那列」
- 「status line 只留 dir、repo、model、quota」
- 「隱藏 quota」
- 「關掉整條 status line」
- 「重設 status line 顯示（全部打開）」

背後改寫 `~/.claude/cc-statusline-rows.json`；**此檔不存在 = 全部顯示**。可開關的列：

`summary`（頂部摘要）、`dir`、`repo`、`model`、`cost`、`usage`、`quota`、`agents`、`mcps`（MCP 工具呼叫活動，在 agents 正下方）、`skills`、`crons`（排程狀態，有排程時佔 agents/skills 欄底兩行）、`memory_mcp`（MCP server 連線健康，與 `mcps` 不同）、`edited`、`history`，外加總開關 `enabled`。

也可手動編那個 JSON——只寫要關的 key 即可，例如 `{ "cost": false, "history": false }`。

### 排版套組 `layout`（v1.8.0 起）

同一個 JSON 的 `layout` 鍵決定用哪一套版面，兩套共用上面的列開關：

| `layout` | 版面 |
|-----------|------|
| `"columns"`（預設） | **左右分**：左面板（dir／repo／model／cost／tokens／quota）＋右側 agents 與 skills 兩欄，mcp 呼叫固定在 agents 欄底。右欄高度等於左面板列數，所以 agents／mcp 各只看得到 2～3 筆 |
| `"stacked"` | **上下分**：上半是 3 欄 2 列的狀態面板（第三欄是對齊的小網格：tokens／context 在上、compact／7d-quota 在下，兩條進度條同格起；有 5h 視窗時改成 context／5h 在上、compact／7d 在下，tokens 預設不畫），下半每類一列橫向排滿整個寬度——agents、skills、mcp、crons 依序，項目用 `·` 分隔由新到舊，放不下的收成 `…+N`。沒內容的類別不畫，高度隨活動 5～9 行。mcp 只顯示工具名（server 名在 memory_mcp 列看得到）。上半無論終端多窄都維持三格一列，放不下時依序：進度條由 10 格縮到 5 格、拿掉 tokens 的 `(all …)` 總量、把前兩格較寬的一格截斷（尾端顯示 `…`，下限 26／24 格），最後才截第三格 |

說「換成上下分」「切換排版」即由 `/cc-statusline-rows` 代寫；要先試看不改設定檔，設環境變數 `CC_STATUSLINE_LAYOUT=stacked`。有 5h 視窗時仍想看 tokens，在同一個設定檔加 `"tokens_with_5h": true`。

### 面板寬度邊距 `widthMargin`

面板依 `COLUMNS` 繪製，但實際可用寬度通常比它少幾格（TUI 自身的渲染邊距），**差幾格因機器而異**——終端程式、字型、視窗設定都有影響。畫太寬會讓每一列被 TUI 折行，被切掉的是每列最右端（session 名字所在處）。

繪製寬度 = `COLUMNS - widthMargin`，預設 `4`：

```json
{ "widthMargin": 6 }
```

**值必須是數字**，不是字串也不是布林——`"6"`（加引號）、`true` 都會被靜默忽略而回到預設 4。小數無條件捨去（`3.7` → 3），負數與非數字忽略。設太大不會報錯，面板會靜默收斂到最小版面（約 87 格）並在右側留一大片空白——看到這個症狀就是值給太大了。

**該設多少只能目視**，腳本量不出來。看最上面那條 `┌───…┐` 的右端 `┐` 是否出現、每列右端有沒有多出 `…`（TUI 的折行記號）、session 名字是否完整。被切就每次加 2 重試；右側空白過多就往下調。

臨時試值可用環境變數 `CC_STATUSLINE_MARGIN`（優先於設定檔），確認好再寫進 JSON。優先序：環境變數 > 設定檔 > 預設 4。

---

## 選配：MCP 狀態即時刷新

`memory_mcp` 那列會顯示 MCP server 的連線健康（✔ 連線 / ✘ 失敗 / △ 待授權）。這份資料由背景刷新腳本 `hooks/mcp-status-refresh.js`（跑 `claude mcp list` 寫快取）產生。

> 注意：這是**伺服器接不接得上**。想看**實際呼叫了哪些 MCP 工具**是另一列 `mcps`（由 `mcp-tracker.js` 餵，顯示在 agents 區塊正下方），不需要這個刷新腳本也能運作。

**限制**：`statusline.js` 目前**只在 `~/.claude/hooks/mcp-status-refresh.js` 這個固定位置**找刷新腳本（找不到就靜默跳過，其餘欄位完全不受影響）。因此若你要 MCP 那列會自動更新，需手動把本 plugin 的刷新腳本複製過去一次。

從本 repo 直接複製最簡單：

```bash
cp <你 clone 的 repo>/plugins/cc-statusline/hooks/mcp-status-refresh.js ~/.claude/hooks/mcp-status-refresh.js
```

若只裝了 plugin 沒 clone repo，檔案在 plugin cache 裡（路徑含版本號、升版會變）：

```bash
# 先找出實際路徑
ls ~/.claude/plugins/cache/*/cc-statusline/*/hooks/mcp-status-refresh.js
# 再 cp 到 ~/.claude/hooks/
```

不做這步也沒關係——MCP 那列會顯示最後一次的快取或留空，status line 其餘所有欄位一切正常。

---

## 相容性

- 路徑全用 `os.homedir()`，Windows / macOS / Linux 皆可攜，無硬編個人路徑。
- 所有讀外部檔的地方都有 try/catch 兜底，缺任何配置檔都會安全降級，不會讓 status line 掛掉。
