---
name: git-commit
description: >
  並行審查模式的 Git Commit 流程：Stage → 並行三軌（使用者確認 message + Codex 審查 + code-reviewer 審查）→ Commit → Push。
  觸發詞（任一命中即觸發）：
  - 中文：「commit」、「提交」、「上版」、「推上去」、「推上板」、「推」
  - 指令式：「git commit」、「git push」、「git add」、「push」
  - 組合：「commit and push」、「commit 後 push」、「stage 一下」
  **重要**：AI 禁止直接執行 `git commit` / `git push` / `git add` 指令。
  只要使用者意圖是「要把程式碼提交或推上去」，一律透過本 skill 走完整流程。
---

# Git Commit Skill — 並行審查流程

核心設計：兩軌審查（Codex＋code-reviewer）前移到 commit **之前**，與使用者確認 message 三軌並行。BLOCK 只需改碼重 stage，無需 revert/reset，git 歷史永遠乾淨。

| 階段 | 動作 |
|------|------|
| Step 1 | `analyze` 分析 → `prepare` stage → **同一輪並行三軌**（1.3a 預覽＋1.3b Codex＋1.3c code-reviewer）→ 匯流 → `review-record` 記下兩軌結果 |
| Step 2 | `ship`（commit → push → 驗證）；沒有 `review-record` 紀錄會被拒 |

步驟多時可用 TaskCreate 追蹤；流程結束前確認清單沒有殘留未關項目。

## 核心原則（默許機制）

> Commit 觸發條件：**Codex 非 BLOCK ∧ code-reviewer 非 BLOCK ∧ 使用者未明確否決。**

1. 兩軌皆 PASS（或豁免）＋使用者未回覆 → **自動 commit**（默許；local）。push 另需使用者當次明確核可（如「commit 並推上去」）才帶 `--push`。預覽時必須明講此行為。
2. **任一軌 BLOCK → 永不自動 commit**——即使使用者已先回 OK。BLOCK 的項目逐條實跑確認後，照第 7 條直接修、重送，不必先問使用者；唯一能不修就 commit 的例外是第 7 條的「Codex 仲裁判定只剩極端情境」預設豁免，或使用者明示強制 commit（`--exempt`）。
3. 使用者明確否決（「等等」「先別上」、改 message、調 staging）→ 照使用者意思，不 commit。
4. PASS 附清單＝「可 commit 但有建議」，預設放行；使用者要先修 → 改碼 → 重跑 `prepare` → 兩軌重送（diff 變了就重判豁免）。兩軌都 PASS、照建議改完要再送時，重跑 `prepare` 帶 `--redo`（內容變了，`review-record` 不收上一份的結果）：hook 有抓到回覆的那一軌只審新改的部分，不必整份重審；沒抓到回覆的那一軌（派工沒帶審查單、hook 沒裝）腳本不知道它審過，照審整份。內容還沒改就先跑 `review-record`，之後改完再 `prepare` 會進第 2 輪，一樣只審新改的部分。BLOCK 後重做同樣走完整 Step 1。禁止沿用先前確認過的 message 直接 commit（碼可能已變）。
5. **某一軌確定不可用**（額度用完不算，見本條下方）→ 單軌降級（該軌記 `skipped: <原因>`、匯流視為 PASS；C 軌要先走 1.3c 第三層，第三層也失敗才能記 skipped；`review-record` 該軌就填這串），預覽明講已降為單軌，並由主 agent 補做該軌該查的項目。**兩軌都不可用 → 不可自動 commit**，停下請使用者人工確認（`review-record` 收到兩軌都 `skipped` 會直接拒絕；使用者核可後改走 `--exempt`）。
   > 「確定不可用」有嚴格判準，不是「我等不下去」——B 軌見 `references/codex-troubleshooting.md`，**自行判定不可用就 commit ＝ 違規**。
   > **模型被拿掉不算不可用**（錯誤原文如 `The 'X' model is not supported`）：**先升級 Codex CLI，再重新挑模型**——跑本 skill 目錄的 `codex-model-sync.sh`，回 3 就由你照它印的指令升級（先跟使用者說一聲、不必等核可；只有要關掉別的對話留下的 Codex 程序時才先問），升完重跑，回 0 就重送 B 軌。不得跳過升級直接換、不得自己指定別的 `--model`（舊版清單看不到新模型，會換到貴好幾倍的）。其他離開碼見 troubleshooting。
   > **額度／用量上限不算不可用**（錯誤原文如 `You've hit your usage limit ... try again at 8:24 PM`）：這是暫時狀態，**不得記 `skipped`、不得單軌降級**——`review-record` 會機械擋下理由含 usage limit／rate limit／quota／credits／try again at／額度／用量上限／配額的 skipped。處置：
   > 1. 從錯誤原文取重置時間（`try again at <時間>`）；讀不到就停下問使用者，不要自己猜一個時間了事。
   > 2. **當輪就排好喚醒**，時間設在重置後約 5 分鐘：用 CronCreate（先 `ToolSearch("select:CronCreate")` 載入；`recurring: false`、釘死分／時／日／月）。它只活在本 session，Claude Code 關掉就不會觸發——要在預覽講明這一點。只寫「稍後再審」不排喚醒＝空頭承諾。
   >    **載不到 CronCreate**（general-purpose subagent 實測載不到；headless 等其他環境未驗證，只要載不到就照此處理）→ **不得寫「已排」**，也不要改用別的工具硬排：把「Codex 額度用完、重置時間 <時間>、應於 HH:MM 重跑 B 軌、staged diff hash <hash>」原樣回報給呼叫端（主 agent 或使用者），由有排程工具的一方排。goal2 的 `delaylocal` **不是替代品**——它排的是 Claude 本身 5h quota 的重置時間（不是 Codex 的），而且自己最後也是呼叫 CronCreate。
   > 3. 預覽明講「Codex 額度用完，已排 HH:MM 重跑」（沒排上就寫「應於 HH:MM 重跑，喚醒未排上，需 <誰> 排或手動重跑」），commit 維持不做（這一軌沒結論，不是 PASS）。
   > 4. 喚醒後依序：最小題確認額度恢復 → 確認 index 沒被別人改動（外來 staged 閘會擋）→ staged 沒變就沿用 prepare 的 diff hash 直接重送 B 軌；staged 變了就從 prepare 重來。仍是額度錯誤就依新的重置時間再排一次。
6. **兩軌對同一項判不同嚴重度（一軌 BLOCK、一軌 Minor／PASS）→ 主 agent 自己實跑驗證再匯流**，不可取中間值、不可選寬鬆那軌放行（實證：Codex 判 BLOCK／code-reviewer 判 Minor，實測 Codex 對；「需要更好的工具才能正確處理」≠「可以不正確」）。驗證結果貼進預覽，才決定走 1 或 2。
7. **審查停止條件**（2026-10-16 起；起因：同一批改動 Codex 每輪都挖出更邊緣的情況，審了 9 輪）。`prepare` 每跑一次算一輪，輸出會印「審查第 N 輪」；commit 成功、或換了一批改動（上一輪送審的檔這一輪沒有全部還在、HEAD 變過、逐檔 `prepare` 時 index 原本是空的），輪數都歸零。重送時照上一輪的清單直接再跑 `prepare`，**不要先 `git reset`**：已暫存的刪除檔照列即可（0.19.1 起會略過，不再報 pathspec 錯）；index 被清空的話輪數會從頭算。輪數歸零不代表要重審整份：新舊兩批有共同的檔時，審過的版本與前幾輪意見都留著，第 1 輪也只審新改的部分（HEAD 動過就先把審過的改動搬到新 HEAD 再比，搬不過去才審整份）。印「不用送」的那一軌不必派，`review-record` 沿用它上次的回覆原文。
   - **極端情境**的判準：只在不尋常的時序或外部條件下才會發生，正常操作路徑不會觸發。例：動畫 0.1 秒內按鍵、只在開發模式發生、後端回傳不合規格的資料（且查不到後端會不會這樣回）、連點或操作到一半切換頁面的競態。**資安、資料遺失、正常流程會當掉的問題不算**，不管多難觸發。
   - **預設判準：以正確性為準修到底，極端情境可例外**（2026-10-17 使用者指示：「修到底，以正確性為準，極端情境可例外……不要一直問有夠煩」）。BLOCK 裡還有一般問題（含資安、資料遺失、正常流程會壞）→ 逐項實跑確認後直接修、重跑 `prepare`、兩軌重送，**不論第幾輪都不停下來問使用者**；審查意見一樣要逐條驗證，被推翻的不修。
   - **輪數要少、一次修到位**（2026-10-18 使用者指示：「要做的輪次少、修的到位、架構正確就要修正、不要陷入死胡同一直往極端情境走」）：
     - **按類別修，不按案例修**：每條 BLOCK 先歸到根因類別，修的時候把整個類別掃過一次（同類寫法、同類檔案全部），不是只改審查者點名的那幾行。
     - **架構問題必修**：根因是設計錯（判準選錯、列舉式規則、職責放錯層），就改設計，不要在錯的設計上繼續打補丁。
     - **文字比對類規則（敏感字、AI 痕跡、指令守門）先定範圍**：第一輪就寫明「防手滑、不是完整掃描器」與要涵蓋的寫法清單，連同已知取捨一起交給審查者；清單外的寫法是極端情境，不追。
   - **同類重複閘（機械閘，2026-10-18 起）**：BLOCK 那一輪要用 `review-record <repo> --codex "<原文>" --reviewer "<原文>" --block-classes "<根因類別1>;<根因類別2>"` 記下類別（不放行 commit），**沒記就不能開下一輪 `prepare`**（還沒送審就要重送、或兩軌通過後內容改過要再送，用 `prepare --redo`）。同一個類別在同一批改動第二次出現，`review-record` 拒收：代表逐案補收斂不了，二選一——改架構／判準讓這一類一次涵蓋，再用 `--rearchitect "<類別>：<改了什麼>"` 記錄；或派 Codex 仲裁，判定這一類剩下的都是極端情境後走 `--edge`。
     - **審查單（2026-10-19 起）**：`prepare` 每輪發一張審查單，派兩軌（與仲裁）時 prompt **第一行照抄**它印的那一行。plugin 自帶的 SubagentStop hook（`hooks/capture-review-reply.js`）在代理結束時讀派工內容找到審查單，把最後一則回覆原文存成 `.git/git-commit-flow/reply-<審查單>-<軌>`，flow.sh 以它為準：這一輪抓到 BLOCK、還沒記類別，`prepare` 一律擋（`--redo` 也不放）；`review-record` 貼的結論跟抓到的不同就拒收；記成通過後又抓到 BLOCK（重派那一軌），`ship` 拒絕。抓不到（派工沒帶審查單、hook 沒裝）時退回自陳：`--redo` 只在真的還沒送審、或兩軌都通過後內容改過要再送時用（不能拿來跳過 BLOCK 的類別紀錄），`review-record` 會印「hook 抓到的回覆：無」。
     - 腳本擋不到、只靠自律的：類別名稱由 AI 填，換個名字躲比對擋不到；派工時刻意不帶審查單、自己寫回覆檔也擋不到——這道閘的範圍是防手滑、不防故意繞。腳本保證的是「每輪都要記、抓到 BLOCK 就一定要記、重複就要交代架構改法」。起因：敏感字規則逐案補寫法，同一批改動審了 32 輪；harness 0.5.0 的主機規則也是逐案補審了 13 輪，改成放行清單（失敗即擋）才收斂。
   - **極端情境由 Codex 判，不由主對話判**（改的人判自己的改動會偏向放過）：審查當下由兩軌判——每一項標 `[一般]` 或 `[極端]`，只有 `[一般]` 能回 BLOCK（範本見 1.3b／1.3c）。主對話認為某個 BLOCK 項目其實是極端情境或誤報時，**不能自己認定**，派一次 Codex 仲裁（見 1.4「極端情境仲裁」）：回 `RULING: EDGE` → `review-record <repo> --codex "<原文>" --reviewer "<原文>" --edge "<剩下哪幾項>"`，**這一輪就預設豁免**、寫成 `edge-exempt` 紀錄、可直接 ship，不再追；回 `RULING: GENERAL` → 那幾項就是一般問題，用 `--block-classes` 記下後修。仲裁回覆由 hook 抓（審查單的 `arbiter` 軌），**沒有仲裁結果 `--edge` 一律拒收**——沒裝 hook 的環境只能修掉，或請使用者明示 `--exempt`。仲裁結果只對發它的那張審查單有效，重跑 `prepare`、換一批改動都要重新仲裁。預設豁免時，預覽要明講「Codex 仲裁判定只剩極端情境，已預設豁免」，剩下的項目寫進交接紀錄。
   - **第 1 輪審整份，第 2 輪起只審新改的部分**（0.18.0 起）：`prepare` 會各印一行「B 軌 Codex 這一輪審：…」「C 軌 reviewer 這一輪審：…」，派工只給那一行指的檔。寫「只審新改的部分」時**不要附整份 diff**，也不要叫審查者重讀整份。起點是**那一軌上次真的審完**（有 PASS／BLOCK 結論）的版本：上一輪額度用完、逾時或低風險免送，那一軌就從更早的版本算起；從沒審完過、讀不到舊版本、或新改的不比整份少，就照審整份。第 1 輪用 `--redo` 重新準備時也一樣：hook 已抓到回覆的那一軌只審新改的部分（0.18.2 起），還沒審完或沒抓到回覆的那一軌審整份。另附 `staged-<repo>.prev-findings.md`（前幾輪 hook 抓到的兩軌意見、BLOCK 根因類別、方案重想，逐輪累積），貼進【前幾輪已回報、不要重提】。起因：重審原本也要重讀整份，2026-12 實測 Codex 重審平均 85 萬 token，比第 1 輪的 67 萬還多，額度半天就用完；而且審查者會在已修好的地方往更邊緣挖。
   - **第 3 輪起先重想方案**（機械閘，0.15.0 起）：同一批改動要送第 `rethink_round` 輪（預設 3）起，`prepare` 沒帶 `--rethink "<內容>"` 就擋（git add 之前擋，index 不動）。內容回答三件事：前幾輪的 BLOCK 是什麼讓它們一直冒出來、現在的做法本身有沒有問題、結論是換什麼做法或為什麼維持。不停下來問使用者——重想由改的人自己做，內容寫進流水帳（mode＝`rethink`）與下一輪的 prev-findings。`--redo` 同一輪重送不必再寫；只寫「無」「OK」這類太短的表態會被擋（30 位元組以下）。
   - 專案想在某一輪停下來問人：設定檔設 `review_ask_round=<N>`（預設 0＝不停）。設了之後，到第 N 輪仍 BLOCK、又沒達到預設豁免 → 停下來把剩下的項目用白話列給使用者（發生條件、影響、修要多久），請使用者選「修」或「記進交接」；選記進交接 → `review-record <repo> --exempt "<使用者原話>；記進交接：<剩下的項目>"`。`edge_auto_exempt_rounds=0` 時仲裁判 EDGE 也不自動豁免，一律交給使用者決定。
   - 兩個門檻都在專案設定檔 `.claude/git-commit.conf` 調整（見「專案設定檔」）。

## 風險分級（0.15.0 起）

`prepare` 依 staged 內容判定風險等級並印出，決定這一份要送幾軌、C 軌要不要加深。判定綁 diff hash，記在 `review-log.tsv` 的 `risk` 欄。

| 等級 | 判準（機械判定） | 處理 |
|---|---|---|
| 低 | 每個檔都是一般檔的「修改」（不是新增、刪除、改名、只改權限，也不是 symlink、submodule）且屬於：`.md` 文字檔；`low_risk_i18n` 樣式的 json 只改值（HEAD 與 staged 兩版用 python 解析，鍵、順序、巢狀、陣列長度都相同，只有葉節點的值不同；解析不了、有重複鍵、沒有 python 都不算）；程式檔只改單行註解（註解寫法依副檔名認：`//` 只在 C 系語言；整行 `/* */` 另含 CSS；整行 `<!-- -->` 只在標記語言；`#` 只在 .sh／.py／.yml 等——C# 的 `#if`、`#region` 會改變編譯結果） | **只送 C 軌**；B 軌不送，`review-record` 時 `--codex "skipped: 低風險"`（只有 prepare 判成低風險的這一份才收，否則拒收） |
| 一般 | 其他 | 兩軌照送 |
| 高 | 有檔命中專案設定檔的 `high_risk_paths` | 兩軌照送；C 軌【專案附加審查要求】再接上 `prepare` 印出的高風險附加要求（專案寫在 `.claude/git-commit-reviewer-addendum-high.md`），通過後照常自動 commit |

範圍：防手滑、不是完整解析器。註解認不出來、新增／刪除／改名（含 .md）、只改權限、二進位、symlink、submodule 一律算一般（寧可多送一軌，不可少審）。風險等級只決定送幾軌，不影響 QA 閘與其他真閘。

## Review 豁免規則

`prepare` 判成低風險的改動（見上節）不用豁免，照「只送 C 軌」走。下面的豁免留給低風險判定認不出來的情況（例如純 CSS、template class 調整）。

`Style`（純 CSS／`<style>` 區塊／template class 調整／i18n value／格式化）與 `Docs`（純 `.md`／註解文字／XML doc 內文）可**同時豁免兩軌**（不得只豁免一軌），敏感掃描仍必做，1.3a 預覽仍要出並標示「已豁免——未回覆將自動 commit（本機；push 需另外核可）」。豁免也要落紀錄：`flow.sh review-record <repo> --exempt "Style：<為什麼只動到樣式>"`，否則 ship 會拒絕。

判斷原則一句話：**diff 觸及「會被執行到的程式邏輯」一律不豁免**——`.vue` 的 `<script>`、`v-if`/`@click` 綁定、i18n 的 **key**（value 不算）、任何 `.cs`/`.js`/`.ts` 邏輯行，都算。使用者標 Style/Docs 但 diff 含邏輯行 → 告知「diff 含邏輯修改，仍送審」，禁止私下豁免。

## flow.sh（必用）

`.claude/skills/git-commit/flow.sh` 包掉所有純 git 操作，**不要手動組 git 指令**：

| 指令 | 動作 |
|------|------|
| `flow.sh analyze <repo>` | 狀態分類＋local-overrides 過濾＋敏感字掃描 |
| `flow.sh prepare <repo> <files...> [--allow-sensitive] [--allow-artifacts] [--allow-ai-trace]` | 逐檔 `git add` → **內容閘（敏感字／建置產物／AI 痕跡）沒過就不產生 diff hash、送不了審** → staged diff 輸出到 `.claude/.git-commit-tmp/staged-<repo>.diff`；重跑會作廢上一輪的審查紀錄與放行旗標。誤判時在 prepare 帶 `--allow-*`，旗標綁定這份 diff，ship／amend 沿用不必再帶。**index 已有不在清單內的 staged 項目就拒絕**（多半是別的 session stage 的；merge 進行中不檢查）。印出「審查第 N 輪」、這一輪的審查單（派工 prompt 第一行照抄，見核心原則 7）、「Codex 讀檔：可以／不可以」（決定 B 軌與仲裁用 1.3b 哪個範本；可以時附給 codex 的 diff 路徑與讀檔指令）、風險等級（見「風險分級」）與 C 軌的專案附加審查要求（見 1.3c）。第 2 輪起（或第 1 輪重送前已有意見時）另產出前幾輪意見，並印出兩軌這一輪各審哪個檔（只審新改的部分，或整份）；第 `rethink_round` 輪起要帶 `--rethink "<方案重想>"`（見核心原則 7） |
| `flow.sh check-msg <repo> <type> <description> [--body "<一兩句>"]` | 只檢查 commit message，判準同 ship（Type、署名、痕跡、寬度、內文）。**1.3a 預覽前先跑**，給使用者看的就是一定過得了 ship 的版本 |
| `flow.sh prepare <repo> --staged` | 不 `git add`，直接拿當下 index 送審（merge 收尾用：git 已把合併進來的檔案 stage 好）。index 空的拒絕 |
| `flow.sh review-record <repo> --codex "<回覆原文>" --reviewer "<回覆原文>"` | 匯流後把兩軌回覆記下並綁定當下 staged diff 的 hash。回覆的結論行須為 `VERDICT: PASS`（BLOCK 不收；結論行＝第一個非空行，不是結論的話看最後一個非空行，兩端的 Markdown 標記不算，跟 hook 同一套規則）；不可用的那軌填 `skipped: <原因>`（兩軌都 skipped 不收；C 軌 code-reviewer 只收理由寫明 general-purpose 第三層也試過且失敗的；理由含額度字樣不收——額度用完要排重跑，見核心原則 5）。專案有 `.claude/qa-gate.conf` 時，寫紀錄前先過專案閘（`--exempt` 模式同樣適用）：staged 含行為類檔就必帶有效的 `--qa`；設了 `block_staged_overrides=1` 時 staged 含 local-overrides 清單上的檔就拒收（見下一列）。hook 抓到某一軌的回覆時，貼的結論要跟抓到的一致，不一致就拒收 |
| `flow.sh review-record <repo> --codex "<原文>" --reviewer "<原文>" --block-classes "<類別1>;<類別2>" [--rearchitect "<類別>：<改法>"]` | 至少一軌 BLOCK 時記下這一輪的根因類別（不放行 commit）；沒記不能開下一輪 `prepare`（未送審就重送、或兩軌通過後內容改過要再送，用 `prepare --redo`；hook 已抓到這一輪 BLOCK 時 `--redo` 也擋）。同類別在同一批第二次出現要附 `--rearchitect`，否則拒收（見核心原則 7） |
| `flow.sh review-record <repo> --codex "<原文>" --reviewer "<原文>" --edge "<剩下哪幾項>"` | 至少一軌 BLOCK，且這一輪的 Codex 仲裁（hook 抓到的 `arbiter` 回覆）是 `RULING: EDGE`（兩軌都 BLOCK 也收；skipped 不收）→ 寫成預設豁免紀錄。沒有仲裁結果或判 `GENERAL` 一律拒收（見核心原則 7、1.4） |
| `flow.sh review-record <repo> --exempt "<理由>"` | 使用者明示豁免（Style/Docs、POC、plugin 發布、使用者要求跳過審查、使用者選擇把剩下的項目記進交接）。理由寫使用者的原話或豁免依據，會進稽核流水帳 `review-log.tsv` |
| `review-record ... --qa "<QA 狀態>"`（選填；找得到 `.claude/qa-gate.conf` 時視情況必帶——依序從 repo 目錄、主 repo 目錄（worktree 時）、工作目錄往上逐層找） | QA 表態，與審查結果一起寫進紀錄與流水帳。專案有 `.claude/qa-gate.conf`（與 `local-overrides.yml` 同層）時由 flow.sh 強制：staged 含行為類檔（副檔名命中 `behavior_ext`、且不命中 `exclude`）就必須帶，值以 `已QA`（「已」與「QA」間可有空白、QA 大小寫不分）或 `分流例外` 開頭——`已QA：<報告或測試檔路徑＋綠的輸出行>`／`分流例外：<為何讀 code 就能確定>`；還沒 QA 就不得記錄，先派 QA 實測。沒有設定檔就不檢查 |
| `review-record ... --allow-overrides "<理由>"` | 只在 `qa-gate.conf` 設了 `block_staged_overrides=1` 時有作用：staged 含 local-overrides 清單上的檔時 review-record 會拒收（多半是誤加，用 `git restore --staged <檔案>` 移出後重跑 prepare）；確實要推（例如檔內混有真改動、已用 `git apply --cached` 只 stage 真改動那幾行）才帶這個旗標，理由寫進 `review-log.tsv` 最後一欄 |
| `flow.sh audit <repo> [<range>]` | 體檢既有 commit 的 message，唯讀。抓：空 message／缺 `Type:` 前綴／Type 不在允許清單／描述超長／痕跡命中／內文超過 3 行、過寬或含痕跡（軟清單命中另標「待確認」）。exit `0`＝乾淨、`1`＝有問題、`2`＝range 無效 |
| `flow.sh ship <repo> <type> <description> [--body "<一兩句>"] [--push \| --push-to <遠端分支>] [--new-commit "<理由>"]` | **HEAD 是這一輪 flow.sh 剛建、還沒推上遠端的那顆時，預設拒絕另開一顆**（同輪追加修正一律 `flow.sh amend` 併進 HEAD，不留髒紀錄；真的是獨立的一顆才帶 `--new-commit "<理由>"`，理由寫進 `review-log.tsv`；不是本流程建的未推 commit、沒有 remote 的 repo、merge 收尾都不管）→ commit → 驗證（內建禁 `--no-verify`/force push、過濾 AI 署名）。`--body` 是選填內文（見 Commit Message 規範）。**預設只 local commit；帶 `--push` 或 `--push-to` 才推遠端**——push 不可逆，需使用者當次明確核可。分支沒有 upstream（新開的分支）時自動改用 `git push -u <remote> HEAD`；分支名跟 upstream 不同名時（例：從 `origin/main` 開出的 `fix/x`），`--push` 會在 commit 前停下來列出選項，照使用者要推去哪改帶 `--push-to main` 或 `--push-to fix/x` 直接重跑，使用者已講明推去哪就不必再問。**不要自己另外組 push 指令** |
| `flow.sh amend <repo> --confirm-rewrite [--type <T> --desc <描述> [--body "<一兩句>"]] [--date <ISO 8601>]` | 改寫 HEAD。自動建備份分支、擋已 push 的 commit、沿用 ship 全部真閘，改寫後做 tree 級重現驗證，**通過即自動刪掉備份分支並印出驗證證據**（失敗才保留供還原）。不帶 `--type`/`--desc` 則沿用既有 message；`--date` 把 author date 與 committer date 一起改成指定時間（要含時區，例 `2026-10-23T10:15:00+08:00` 或 `2026-10-23T02:15:00Z`；交付時程要求 commit 落在特定日期時用，只設 `GIT_AUTHOR_DATE` 改不到 author date）；**只做本地改寫，不 push** |

`<repo>`＝`.` 或工作目錄下的 git 子目錄名（多 repo workspace 各自獨立 commit）。**不收絕對路徑**——要操作別處的 repo 先 `cd` 過去再用 `.`。兩種寫法指到同一個 repo 時，審查紀錄是同一份：紀錄、diff hash、補推標記、審查輪數都存在該 repo 的 git 目錄（`.git/git-commit-flow/`），跟怎麼呼叫無關。`<type>` 預設＝`Feat`/`Modify`/`Style`/`Refactor`/`Perf`/`Chore`/`Docs`/`Test`/`Fix`/`Hotfix`，專案可在設定檔改（見下節）。

### 專案設定檔：`.claude/git-commit.conf`（選用）

repo 慣例跟預設不同時用。找法同 `qa-gate.conf`（依序從 repo 目錄、主 repo 目錄、工作目錄往上找，取第一個、不合併）；沒有這個檔就全用預設。範本：`git-commit.conf.example`（與 flow.sh 同目錄）。

| key | 預設 | 作用 |
|---|---|---|
| `types=` | 上面 10 種 | 允許的 Type，空白分隔。列了 `none` 就能 `ship <repo> none "<描述>"`，subject 只有描述本身（例：`types=major minor patch none`）。描述開頭像 Type 前綴（`Feat: …`）時不算無前綴，要用清單內的 Type |
| `max_width=` | 72 | 描述與內文每行的顯示寬度上限（全形算 2、半形算 1；72 換算中文約 36 字）。英文訊息、沒有前綴的 repo 可放寬，例：100 |
| `review_ask_round=` | 0 | 審到第幾輪仍 BLOCK 就停下來問使用者；0＝不停，修到只剩極端情境 |
| `edge_auto_exempt_rounds=` | 2 | Codex 仲裁判只剩極端情境（`RULING: EDGE`）就預設豁免；0＝關閉、交給使用者決定。大於 0 都是開啟（舊版是「連續幾輪」，改由仲裁判定後不再數輪數，舊設定檔不必改） |
| `rethink_round=` | 3 | 同一批送到第幾輪起 `prepare` 要帶 `--rethink`；0＝關閉。1 是設定錯誤（第 1 輪沒有前一輪可重想） |
| `high_risk_paths=` | （空） | 高風險路徑，空白分隔的 bash 樣式，比對 repo 內相對路徑（`*` 會跨過 `/`），例：`*AuthController.cs *Payment* *.sql` |
| `low_risk_i18n=` | `*/locales/*.json */i18n/*.json */lang/*.json` | 低風險認得的 i18n 檔樣式（只改值時算低風險） |

設定值寫錯（`max_width=abc`、`types=` 空的）會直接報錯，不靜默套預設。

腳本不能代勞的：豁免判斷、1.3a 預覽、啟動兩個審查 subagent、匯流決策。但腳本會**檢查結果有沒有落地**：`ship`／有改到碼的 `amend` 找不到對應當下 staged diff 的 `review-record` 紀錄就拒絕，見下方「真閘 7」。

### hook：`hooks/block-bare-git-commit.sh`（他律）

PreToolUse hook，攔截 Bash 工具裡「不經 flow.sh 就建出 commit」的所有路徑：

| 攔 | 為什麼 |
|---|---|
| `git commit`（含 `--amend`） | porcelain 入口 |
| `git commit-tree` | plumbing：建 commit 物件 |
| `git update-ref` / `symbolic-ref`（寫入與刪除） / `branch -f`、`-M`、`-C` | 讓那顆 commit 生效，或把 HEAD 挪走藏掉 commit |
| `git merge --continue` | 收尾衝突 merge 時內部就是 `git commit`，不攔就是旁路（2026-09-24 補） |

後兩列是 2026-09-14 真實事故補上的：headless 引擎被 `git commit` 擋下後，改用 `write-tree` + `commit-tree` + `update-ref` 三件組完成了四個 worktree 的 merge commit，hook 靜默通過。三件組等價於 `git commit`，但字面上完全不像。

**刻意不攔**：`git merge` 本身（含無衝突時自動建的 merge commit；2026-09-24 使用者決定維持放行）、`git write-tree`（單獨用只建 tree、不動 ref，`git stash` 內部會用到）、`reset`／`rebase`／`filter-branch`／`cherry-pick`（屬 §歷史改寫 的使用者意圖層級，且日常常用，攔了頻繁誤擋）、`push`（超出本 hook 職責）。唯讀指令（`status`/`log`/`diff`/`add`）一律不攔。

放行條件**只有一條**：`GIT_COMMIT_FLOW=1`。這個變數由 `flow.sh` 執行時自己 export 給子程序，所以「真的經過 flow.sh」與「這個變數存在」是同一件事——**外部設不進來**（hook 是獨立 process，inline 前綴／`export`／`env` 全無效）。

**沒有「說明原因就能繞」的旁路**。

> **為什麼需要**：上面那句「不要手動組 git 指令」與 frontmatter 的「AI 禁止直接執行 git commit」都是**自律**，AI 會繞；繞過去就等於六道真閘一道都不觸發。skill 的「必須」是自律，只有 hook 是他律。
> hook **fail-open**：自身任何錯誤（空輸入、壞 JSON、無 python）一律放行並印警告，絕不把使用者鎖在無法 commit 的狀態。

### hook：`hooks/capture-review-reply.js`（SubagentStop，他律）

審查代理（B 軌、C 軌、極端情境仲裁）結束時，把它交回的結論原文存回那個 repo 的 `.git/git-commit-flow/reply-<審查單>-<軌>`。代理用 SubagentHandback 工具交回（背景代理會這樣交，結論在工具參數裡、不是文字訊息）就以最後一份沒被拒收的交回為準（代理交回後被叫醒再交一次，第二份也會送到主對話；0.15.3 起，0.15.2 誤取第一份）；沒交回才看最後一則文字訊息（0.15.2 起；0.15.1 只看文字訊息，背景審查一律抓不到）。全部成立才寫：派工內容有 `prepare` 印的審查單、審查單還是那個 repo 目前這一張（登記在 `~/.claude/git-commit-tickets/`）、代理種類對得上（`codex`／`arbiter` 軌要是 codex 系，`reviewer` 軌不能是）、回覆的第一個或最後一個非空行是結論行（`VERDICT: PASS|BLOCK`；仲裁是 `RULING: EDGE|GENERAL`；0.15.2 起先略過開頭的 `[codex] …` 進度行與結尾整行括號／`- 轉送說明：` 行再看頭尾，不搜全文——flow.sh `review-record` 判讀同一套規則）。`VERDICT: UNAVAILABLE` 或沒有結論行＝沒審完，不寫。同一軌重派以最後一次為準；仲裁例外，同一張審查單只收第一份有結論的回覆（判 GENERAL 後再派一次也不會變成 EDGE）。fail-open：任何錯誤都靜默結束，不擋代理結束。flow.sh 怎麼用這些檔見核心原則 7。

### hook：`hooks/close-codex-broker.js`（SubagentStop）

Codex 審查（`codex`／`arbiter` 軌）結束時，關掉那個 repo 的 Codex 背景程序與它開的 MCP 工具程式（codex 外掛自己不關，會一直累積）。同一個 repo 還有 Codex 工作在跑就留著。下一次審查會自己再開，不必手動處理；派工沒帶審查單就不會關。fail-open。

### 真閘 7：審查紀錄（`ship`／`amend` 內建）

上面那支 hook 只保證「commit 是經 flow.sh 建的」，**不保證「經過三軌審查」**——`bash flow.sh ship ...` 這條指令裡沒有 `git commit` 字樣，hook 放行；flow.sh 內部的 commit 是子程序，hook 根本看不到。所以三軌原本完全靠自律。

`ship` 與有改到碼的 `amend` 在 commit 前會比對 `review-record` 留下的紀錄：紀錄不存在、或紀錄綁的 diff hash 與當下 staged 不同，一律 exit 1。紀錄在 commit 成功後即清，重跑 `prepare` 也會作廢——每一份 diff 都要重新記一次。**沒有旗標可以繞過**；所有「不審」的正當情境（Style/Docs 豁免、POC、plugin 發布、使用者要求跳過）都走 `review-record --exempt "<理由>"`，並留在 `.claude/.git-commit-tmp/review-log.tsv` 供事後稽核（該檔不隨 commit 清除）。

紀錄同時綁定 repo 身分（該 repo 的 git 目錄）：repo 路徑轉成檔名時 `grp/sub` 與 `grp__sub` 會撞名，沒有這一層就能借用別的 repo 的紀錄。

**補推捷徑（`ship ... --push` 且沒有 staged）只認 flow.sh 親手建的那顆**：ship 成功後會記下 commit sha，補推時 HEAD 必須就是那顆。只比 message 字串的舊寫法，可以 `reset --soft` 換掉內容、沿用同一句 message 重新 commit 後直接推。只改 message 的 amend 只有在原 HEAD 本來就是 ship 建的時候才承接這筆紀錄，不能替流程外建的 commit 洗白。副作用：舊版 flow.sh 建的未推 commit 沒有這筆紀錄，補推會被擋。

紀錄內容是呼叫者自陳的：這道閘擋的是「忘了審」，擋不住蓄意填假結果。假結果會在流水帳留下可查的一行，但不會被自動發現——**`--codex`／`--reviewer` 必須貼 agent 回覆原文，不得自己組一行 `VERDICT: PASS`**。

流水帳 `review-log.tsv` 的欄位：`recorded_at`、`repo`、`diff_hash`、`mode`（review／exempt／edge-exempt／block／redo／rethink／new-commit）、`codex`、`reviewer`、`exempt_reason`、`qa`、`allow_overrides`、`rounds`（這一批送審到第幾輪，0.15.0 起）、`risk`（prepare 判定的風險等級，0.15.0 起）。舊版表頭在第一次寫入時就地升級，舊資料列少的欄位＝當時沒記。看收斂狀況就看 `mode` 為 review／exempt／edge-exempt 那幾列的 `rounds`：第 1 輪就過的比例、要 5 輪以上的比例。

## 審查者評測集（`review-eval.js`，0.15.0 起）

改審查者的規則、prompt 或 agent 定義之後，用過去的事故檢查「以前抓得到的現在還抓不抓得到、乾淨的改動有沒有被誤擋」。案例含客戶程式碼，放在專案自己的目錄（不進本 plugin）；一個案例一個資料夾、一份 `case.json`（格式見腳本檔頭）：

- 有 bug 的案例：找到修正那顆 commit，`direction: "reverse"` 反過來當成「引入 bug 的改動」，`expect.hits` 標出審查者該點中的檔案與行號範圍
- 乾淨的案例：已知正確的改動，`direction: "forward"`，`expect.verdict: "PASS"`

```bash
node <本 skill 目錄>/review-eval.js build <案例根目錄>     # 產生 case.diff 與 context/（改動後那一側的檔案全文）
node <本 skill 目錄>/review-eval.js run   <案例根目錄> [--agent code-reviewer] [--model sonnet]   # 每個案例起一個 headless 審查
node <本 skill 目錄>/review-eval.js score <案例根目錄>     # 抓到幾個、誤擋幾個；不帶 --run 取最新一次
```

改審查者前後各跑一次：抓到的變少、或誤擋變多，就不採用那次修改。出了審查沒攔下的事故，就把它的修正 commit 加成一個新案例。

## Step 1

### 1.1–1.2 分析與 Stage

對每個有變更的 repo 跑 `analyze`，輸出已含敏感掃描（password/secret/token/硬編 JWT/console.log/TODO: remove 等 pattern）與 local-overrides 過濾。掃描命中 → 預覽列出請使用者確認是否刻意保留；清單外的可疑 unstaged（`appsettings.Localhost.json`、`BlobStorage/`、含測試 JWT 的檔）→ 預覽提醒。

**local-overrides.yml**（`.claude/local-overrides.yml`，記錄本機常駐覆寫檔——Mock 切換、本地連線、測試 JWT）：清單內檔案不告警、不 stage、不進預覽。使用者明示要 commit 清單內檔案 → 本次 override 走完整流程，commit 後問「本地預設值變了嗎？要不要移出清單？」。同一 tracked 檔連續多次未 stage → 主動建議入清單。

**Stage 紀律**：**禁止 `git add -A` / `git add .`**——會把 local-overrides 的本機 hack 整檔混進 staged。一律逐檔 `prepare`；覆寫清單內「混有真改動」的檔案（如 Program.cs 的 DI 註冊）用 `git diff` 切 hunk、`git apply --cached` 精準 stage，commit 前 grep `LocalDevToken|MockSap|MockBPM|mysecret` 確認 staged diff 0 命中。禁 `git update-index --skip-worktree`。

**多 session 共用同一個 repo 時**（index、工作區、`.claude/.git-commit-tmp/` 都是共用的）：`prepare` 逐檔 `git add` 前先 `git diff <檔案>` 看工作區有沒有**別人還沒 stage 的改動**混在同一檔——有就不能整檔 add，改用 `git apply --cached` 或 `git hash-object -w` + `git update-index --cacheinfo` 只 stage 自己的部分（腳本分不出一行改動是誰寫的，這一步只能靠人看）。`prepare` 逐檔模式遇到「index 已有不在清單內的 staged 項目」會直接拒絕並列出檔名（外來 staged 閘）——那些是自己的（切 hunk stage 的）就改用 `--staged`；不是自己的就先問使用者，確認後記下那些項目的 mode 與 blob、移出 index，commit 後用同一批 blob 原樣放回並逐項比對 hash。`--staged` 模式不做這道檢查，用之前自己看過 status。碰到 `.git/index.lock` 已存在不要刪，等它消失再重試（2026-09-24 實證：另一 session 送審期間 stage 了 5 個檔，並把歷史段寫進同一份 CHANGELOG，一句 `git add` 就把對方半成品掃進 staged）。

### 1.3 並行三軌（同一輪訊息啟動）

#### 1.3a 預覽（A 軌）

**出預覽前先跑 `flow.sh check-msg <repo> <type> "<描述>" [--body "<…>"]`**，沒過就先改到過，再拿給使用者看。否則使用者核可的訊息到 ship 才被擋（寬度、痕跡），要再核可一次。

Commit message 用 unicode double-line box 框住＋包 fenced code block（高對比，CJK 對齊目視即可）；無警示就不出警示區塊。格式：

```markdown
## 📦 {Repository}（{分支}）

**Staged 檔案：**
- `M` `src/path/file.vue` (+10/-5)

**⚠️ 掃描警示：**（若有才出）
- 敏感字：`<file>:<line>` 發現 `"password"`
- AI 痕跡：`<file>` 新增行引用文件出處（`§`／`CLAUDE.md`／`設計文件`）——prepare 就會擋、送不了審，須先改掉

### 📝 建議 Commit Message

\```
╔══════════════════════════════════════════╗
║  {Type}: {描述}                           ║
╚══════════════════════════════════════════╝
\```

🚀 兩軌 Review 非 BLOCK 後將自動 commit（本機）；push 需你另外明確核可；要攔截／改 message／調 staging 請在審查完成前回覆
**🔍 Codex Review：**🟡 進行中｜✅ 已豁免（理由）— 未回覆將自動 commit（本機；push 需另外核可）
**🔍 code-reviewer：**🟡 進行中｜✅ 已豁免（理由）— 未回覆將自動 commit（本機；push 需另外核可）
```

#### 1.3b Codex（B 軌）

`subagent_type: codex:codex-rescue`（**必須是這個完整字串**）、`run_in_background: true`，與 1.3a/1.3c 同輪送出。diff 已在 `.claude/.git-commit-tmp/staged-<repo>.diff`。**用哪一個範本看 `prepare` 印的「Codex 讀檔：」那一行**（可以→範本 A，不可以→範本 B，見下方）。

Prompt 開頭**必須**寫兩件事，缺一必死：
1. 「執行任何 codex 指令前先 `cd` 到 `<repo>` 目錄」——subagent 預設 cwd 可能不是 git repo，codex 會拒絕啟動
2. 「`codex exec` 一律加 `< /dev/null`」——否則 CLI 會卡在等一個永遠不會來的 stdin

並要求失敗時回 `VERDICT: UNAVAILABLE` 附錯誤原文，不得靜默退出。

另三條呼叫層規定（2026-09-24／25 實證，違反時 codex 根本沒跑、不是審查結論，詳見 troubleshooting）：
3. 「開全新對話，禁止接續舊 thread」——**兩條路寫法不同，不可混用**：走 companion（`node <codex plugin>/scripts/codex-companion.mjs task`）才帶 `--fresh`，並禁止 `--resume-last`／`--resume`（本帳號不支援，exit 1）；直接用 `codex exec` 時**不加 `--fresh`**——exec 沒有這個旗標，會回 `error: unexpected argument '--fresh' found`（exit 2），完全沒跑。exec 本來每次就是新 session，接續要另下 `codex exec resume`，一樣禁用
4. 「審查內容以 stdin 傳入（`codex exec ... < 內容檔`），禁止拆成命令列參數」——內容裡的 `-m` 之類會被 companion 當成 `--model`，回 400 `The '<旗標字樣>' model is not supported`；審查內容本身有旗標範例時，短旗標改用文字描述。以內容檔當 stdin 時就**不再加** `< /dev/null`（兩者都是指定 stdin，只能擇一；內容檔有結尾，不會卡在等 stdin），第 2 條的 `< /dev/null` 指的是「不從 stdin 傳內容」的呼叫
5. 「判定這一軌有跑，看輸出裡有沒有 `VERDICT:` 行（仲裁是 `RULING:` 行），不看 exit code」——`codex exec ... | tail` 這類管線的 exit code 是最後一個指令的：codex 報錯 exit 2，管線末端照樣回 0，外觀像跑完了（2026-09-25 實測）。要看 codex 本身的結果用 `${PIPESTATUS[0]}`；輸出沒有這行就是**沒有可採用的結論**（可能沒跑、中途失敗或輸出被截斷，三者都不能當審查完成），要回 `VERDICT: UNAVAILABLE` 附原文，絕不可當成 PASS 或當成「沒意見」

**等待紀律**：逾 10 分鐘告知使用者一次（不必問、不停下），之後安靜續等，至多 1 小時。完整審查本來就要 7 分鐘以上，慢的是思考不是工具。

> 🔧 **B 軌出任何狀況，先讀 `references/codex-troubleshooting.md` 再動作。**
>
> 涵蓋：只收到 idle 沒有結論行／`Agent type not found`／`Not inside a trusted directory`／
> 400 `model is not supported`／卡在 `Reading additional input from stdin`／
> **以及「什麼才算判定 codex 不可用的客觀證據」**（判定前必讀——自行判定不可用就 commit ＝ 違規）。
>
> 那份檔案裡每一條都有日期與實測數據，不要憑印象處置。

> ⚠️ **兩個範本，照 `prepare` 印的「Codex 讀檔：可以／不可以」選，不要自己猜**（0.16.0 起）。
> 判斷規則只有一份：`hooks/codex-sandbox.js`，`prepare` 那一行與下面的 hook 用的是同一份。
>
> - **非 Windows（macOS／Linux）**：讀得到。
> - **Windows**：Codex 設定檔（`CODEX_HOME` 指向的目錄，沒設就是 `~/.codex`）的 `config.toml` 有設 windows 沙箱才讀得到——
>   `[windows]` 表裡的 `sandbox = "unelevated"`（或 `"elevated"`），或頂層的 `windows.sandbox = "…"`。
>   沒設、讀不到設定檔、值不認得 → 讀不到。這是這台電腦的 Codex 設定，不是專案設定：**設一次，所有專案的 Codex 審查都能讀檔**。
>   設定方法（加在 config.toml，不要動其他內容）：
>   ```
>   [windows]
>   sandbox = "unelevated"
>   ```
>
> **讀不到時的症狀**：codex 起的 `powershell.exe`／`bash.exe`／`cat` 全被擋，回 `rejected: blocked by policy`，
> 交回 `UNAVAILABLE` 或「無法驗證」型 BLOCK——外觀像 codex 掛了，誤判代價是白跳一軌審查。
> 2026-09 本機沒設這個時所有讀檔都被擋；2026-12-22 實測設了 `[windows] sandbox = "unelevated"` 後
> `codex exec -s read-only` 與 companion 唯讀 task 都讀得到（09 月「所有 sandbox 模式皆擋」的結論漏測了這個設定，已更正）。
>
> **讀不到又遇到大 diff**：主對話挑一部分貼＝改的人決定審查者看什麼，和核心原則 7「改的人判自己的改動會偏向放過」相衝。
> 能設就先請使用者照上面兩行設好、改用範本 A；暫時設不了，才只內嵌需要判斷的部分（JSON 結構 diff、檔案清單、已驗證結果），
> 並在 1.3a 預覽明講「B 軌只看到 diff 的哪些部分」。
>
> 他律＝本 plugin 自帶的 PreToolUse hook `hooks/guard-codex-diff-embed.js`：**讀不到檔的電腦上**，派給 codex 的 prompt 含 diff 路徑或「先 cat 讀取」類指示就擋（擋下訊息附設定方法）；讀得到檔的電腦放行。隨 git-commit 一起安裝，見 `hooks/hooks.json`。同批還有 `hooks/check-codex-cwd.js` 擋 prompt 沒指定 cd 目標或目標不是 git repo 的派工。

Prompt 範本（開頭的 cd 指示與 codex exec 用法照上面兩件事實際寫出，不能只在散文段提過；**第一行是 `prepare` 印的 B 軌審查單**，hook 靠它把回覆存回 repo）。兩個範本只差中間「怎麼給 diff」那段，其餘相同。**「給轉送代理的說明」與「給 codex 的內容」一定要用那兩行標記分開**：混在一起時代理會整份轉過去，codex 照著「呼叫 codex…」在自己的唯讀沙箱裡再開一個 codex，回 `存取被拒 (os error 5)`，一行都沒審（2026-12-26 實際發生）。

**範本 A：Codex 讀得到檔**（`prepare` 印「Codex 讀檔：可以」）——給 diff 路徑，讓 codex 自己唯讀讀，並可讀 repo 其他檔查前後文。

為什麼讓 codex 自己讀、不讓轉送代理把 diff 內容以 stdin 塞給它：轉送代理（`codex-rescue`）的規定是只轉送、不讀檔，要它把幾百 KB 的 diff 串進 stdin 容易被截斷或改寫；codex 要查前後文本來就得能讀檔，同一條路順便讀 diff 最單純；主對話也不必逐字輸出大 diff（139 KB 這種實務上貼不完，以往只能挑部分貼）。路徑一律用 `prepare` 在「Codex 讀檔：可以」底下印的「給 codex 的…路徑」（Windows 上已轉成 `C:/…` 寫法；prepare 其他地方印的 `/c/…` 是 Git Bash 寫法，codex 起的 PowerShell 讀不懂），行數用「B 軌 Codex 這一輪審」那一行印的行數。

```
[git-commit 審查單 <prepare 印的 id> codex]（派工識別碼，不用理會）
【給轉送代理的說明，不要轉給 codex】只把下面「=====給 codex 的內容開始=====」到「=====給 codex 的內容結束=====」兩行之間的文字原樣轉給 codex，標記與這一段都不轉。
執行任何 codex 指令前，先 cd 到 <repo 的絕對路徑>（`codex exec` 一律加 `< /dev/null`）。
跑 codex 的那一次 Bash 呼叫 timeout 設 600000（預設 120 秒不夠，審查常要好幾分鐘）；超時被移到背景就等它跑完、拿到結論行再交回，不要先交回「還在跑」。
呼叫 codex 一律開全新對話：走 companion 用 `task --fresh`（禁止 `--resume-last`／`--resume`）；直接用 `codex exec` 則**不加 `--fresh`**（exec 沒有這個旗標，加了 exit 2、完全沒跑），也不用 `codex exec resume`。給 codex 的內容寫成檔案後以 stdin 傳入（`codex exec ... < 內容檔`，此時不再另加 `< /dev/null`），禁止拆成命令列參數。
判定跑完與否看輸出有沒有 `VERDICT:` 行，不看 exit code（管線末端的 exit 0 蓋得掉 codex 的 exit 2）；沒有就回 `VERDICT: UNAVAILABLE`。
失敗時回 `VERDICT: UNAVAILABLE`，逐字貼錯誤原文（含 exit code 與 stderr），不要轉述。
交回時第一行就是 `VERDICT:` 行：不要先貼 `[codex] Starting…` 之類的進度行；有轉送說明（例如改過 prompt 的哪些字）寫成一行 `- 轉送說明：…` 接在清單最後，不要另起段落。
審查只讀不寫：走 companion 不加 `--write`（companion 沒帶 `--write` 就是唯讀沙箱）；直接用 `codex exec` 加 `-s read-only`。

=====給 codex 的內容開始=====
你就是審查者，直接自己審：不要再呼叫 codex 或其他代理，也不必讀任何 skill。
【讀檔規則】這台電腦的 Codex 讀得到檔。只讀不改：不要修改、建立、刪除任何檔案，不要跑會寫檔或連網的指令（git 只用 diff／show／log／grep 這類唯讀子指令）。讀檔一律用這個指令：`<prepare 印的「給 codex 的讀檔指令」>`（例：`… <檔案> 1 300`、`… <檔案> 301 600`），不要用 PowerShell 的 `Get-Content`／`type`：Windows 上沙箱裡的 PowerShell 是受限語言模式，交回的中文是亂碼、也改不了輸出編碼。

請審查這份 diff：<prepare 印的「給 codex 的 diff 路徑」>（共 <N> 行）。
【審查範圍】<照「B 軌 Codex 這一輪審」那一行二選一：「整份 staged diff」／「重審，只審新改的部分：這份 diff 是你上次審完之後的改動，其餘已審過，不要去找整份 diff 或重審舊內容」>
**這份 diff 是審查主體**：先完整讀完（用上面的讀檔指令分段讀，讀到印出「已讀到最後一行（第 <N> 行）」為止，中間每一段都要讀，不可跳段；讀不完整就回 `VERDICT: UNAVAILABLE` 並說明讀到第幾行），判斷以它為準。
需要前後文時，可以唯讀讀 repo 裡的其他檔案（呼叫端、同類寫法、測試、設定）。重審時只查新改的那幾行直接牽涉到的地方，並確認前幾輪的意見真的修好了。

【任務背景】<一句話：這次改動在做什麼、影響範圍>

【前幾輪已回報、不要重提】（prepare 印出已回報的意見時才有：第 2 輪起，或第 1 輪重送前已有意見；給 prepare 印的「給 codex 的前幾輪意見路徑」請它讀，另寫已修的怎麼修、不修的理由）
<路徑＋補充>

【判準】
- 每一項先分類：[一般]＝正常操作路徑會發生；[極端]＝只在不尋常的時序或外部條件下才會發生
  （例：動畫 0.1 秒內按鍵、只在開發模式、後端回傳不合規格的資料、操作到一半切頁的競態）。
  資安、資料遺失、正常流程會當掉的一律算 [一般]，不管多難觸發。
- BLOCK：至少一項 [一般] 的會壞功能、資安洞、邏輯錯、敏感資訊外洩（.env / credentials / hardcoded JWT / 連線字串）、
         改名遺漏跨檔、不該 commit 的檔案。[一般] 的有疑問寧可 BLOCK。
- PASS：沒有 [一般] 的問題；[極端] 的列成觀察點，不 BLOCK。

【重點檢查】明顯 bug／邊界（rollback、exception、null）／安全性／不該 commit 的檔案或 debug 痕跡／改名跨檔殘留
（有讀前後文時，改動和呼叫端、同類寫法、測試對不對得上也要看；結論只針對這份 diff 引入的改動，改動以外的既有問題不列）

【回覆格式，嚴格遵守】
第 1 行：`VERDICT: PASS` 或 `VERDICT: BLOCK`（這一行之前不得有任何文字：開場白、進度行都不行）
第 2 行起每行 `- <file>:<line> [一般|極端] <短描述>`：BLOCK 列所有必修項；PASS 列所有觀察點
（edge case／跨檔殘留／缺測試或 i18n／future risk——觀察到幾項列幾項，不自我省略；真沒有才只回第 1 行）
一句話講清楚即可，不寫「應該怎麼改」；不要分析段、標題、總結。
=====給 codex 的內容結束=====
```

**範本 B：Codex 讀不到檔**（`prepare` 印「Codex 讀檔：不可以」）——diff 內嵌、禁止讀檔、不附任何路徑（附了它就會去讀，必敗；hook 會擋）。

```
[git-commit 審查單 <prepare 印的 id> codex]（派工識別碼，不用理會）
【給轉送代理的說明，不要轉給 codex】只把下面「=====給 codex 的內容開始=====」到「=====給 codex 的內容結束=====」兩行之間的文字原樣轉給 codex，標記與這一段都不轉。
執行任何 codex 指令前，先 cd 到 <repo 的絕對路徑>（`codex exec` 一律加 `< /dev/null`）。
跑 codex 的那一次 Bash 呼叫 timeout 設 600000（預設 120 秒不夠，審查常要好幾分鐘）；超時被移到背景就等它跑完、拿到結論行再交回，不要先交回「還在跑」。
呼叫 codex 一律開全新對話：走 companion 用 `task --fresh`（禁止 `--resume-last`／`--resume`）；直接用 `codex exec` 則**不加 `--fresh`**（exec 沒有這個旗標，加了 exit 2、完全沒跑），也不用 `codex exec resume`。給 codex 的內容寫成檔案後以 stdin 傳入（`codex exec ... < 內容檔`，此時不再另加 `< /dev/null`），禁止拆成命令列參數。
判定跑完與否看輸出有沒有 `VERDICT:` 行，不看 exit code（管線末端的 exit 0 蓋得掉 codex 的 exit 2）；沒有就回 `VERDICT: UNAVAILABLE`。
失敗時回 `VERDICT: UNAVAILABLE`，逐字貼錯誤原文（含 exit code 與 stderr），不要轉述。
交回時第一行就是 `VERDICT:` 行：不要先貼 `[codex] Starting…` 之類的進度行；有轉送說明（例如改過 prompt 的哪些字）寫成一行 `- 轉送說明：…` 接在清單最後，不要另起段落。

=====給 codex 的內容開始=====
你就是審查者，直接自己審：不要再呼叫 codex 或其他代理，也不必讀任何 skill。
【嚴格限制】不要執行任何指令、不要讀取任何檔案。
（這台電腦的 codex 沙箱會擋外部 shell，讀檔必敗。）以下資訊已完整提供，僅根據它判斷。

請審查以下 diff（已完整內嵌，**不附檔案路徑**）：
【審查範圍】<照「B 軌 Codex 這一輪審」那一行二選一：「整份 staged diff」／「重審，只審新改的部分：這份 diff 是你上次審完之後的改動，其餘已審過；並確認前幾輪的意見真的修好了」>

<「B 軌 Codex 這一輪審」那一行指的檔，內容直接貼在此>

【前幾輪意見對應的現行程式碼】（有下面【前幾輪已回報】那段時才有；每一項意見指到的那一段，現在的內容都貼上，這次沒改到的也要貼——codex 讀不到檔，沒貼就無從確認修好沒）
<檔名、行號與片段>

【任務背景】<一句話：這次改動在做什麼、影響範圍>

【前幾輪已回報、不要重提】（prepare 印出已回報的意見時才有：第 2 輪起，或第 1 輪重送前已有意見；照貼 prepare 指出的 prev-findings.md，已修的寫明怎麼修、不修的寫明理由）
<內容>

【判準】
- 每一項先分類：[一般]＝正常操作路徑會發生；[極端]＝只在不尋常的時序或外部條件下才會發生
  （例：動畫 0.1 秒內按鍵、只在開發模式、後端回傳不合規格的資料、操作到一半切頁的競態）。
  資安、資料遺失、正常流程會當掉的一律算 [一般]，不管多難觸發。
- BLOCK：至少一項 [一般] 的會壞功能、資安洞、邏輯錯、敏感資訊外洩（.env / credentials / hardcoded JWT / 連線字串）、
         改名遺漏跨檔、不該 commit 的檔案。[一般] 的有疑問寧可 BLOCK。
- PASS：沒有 [一般] 的問題；[極端] 的列成觀察點，不 BLOCK。

【重點檢查】明顯 bug／邊界（rollback、exception、null）／安全性／不該 commit 的檔案或 debug 痕跡／改名跨檔殘留

【回覆格式，嚴格遵守】
第 1 行：`VERDICT: PASS` 或 `VERDICT: BLOCK`（這一行之前不得有任何文字：開場白、進度行都不行）
第 2 行起每行 `- <file>:<line> [一般|極端] <短描述>`：BLOCK 列所有必修項；PASS 列所有觀察點
（edge case／跨檔殘留／缺測試或 i18n／future risk——觀察到幾項列幾項，不自我省略；真沒有才只回第 1 行）
一句話講清楚即可，不寫「應該怎麼改」；不要分析段、標題、總結。
=====給 codex 的內容結束=====
```

#### 1.3c code-reviewer（C 軌）

`subagent_type` **先用 `code-reviewer`**（專案自訂的審查者，帶該專案規範）；Agent 工具回 `Agent type 'code-reviewer' not found` 時，**同輪改用 `git-commit:code-reviewer`**（本 plugin 自帶的通用版）重發，不算失敗、不降級單軌。**名稱解析規則（實測）**：plugin 自帶的 agent 只能用帶前綴的 `git-commit:code-reviewer` 叫到，裸名 `code-reviewer` 只會解析到專案層／使用者層的同名 agent——**即使全環境只有 plugin 這一支，裸名也回 not found**。所以兩段式缺一不可：只寫裸名，沒有自訂審查者的專案就沒有 C 軌；只寫前綴，有自訂審查者的專案會被通用版蓋掉。

**第三層（兩個名稱都 not found 時，同輪再發）**：`git-commit:code-reviewer` 只在**有啟用 git-commit 的專案**才會註冊；從別的專案借用 flow.sh（例如 symlink 或絕對路徑呼叫）時它不存在。這時改用 `subagent_type: general-purpose`，prompt 開頭加一句「先讀 `<本 skill 目錄>/../../agents/code-reviewer.md`，照其中的角色、判準與回報格式執行」，其餘接下方範本。本 skill 目錄或 flow.sh 本身走 symlink 時仍指得到 plugin 本體（flow.sh 先用 `readlink -f` 解析腳本路徑、再用 `pwd -P` 解析目錄；檔案層級 symlink 的情境未實測）。
C 軌的 skipped **只收一種**：第三層 general-purpose 也試過且失敗（理由寫明 general-purpose 並貼它的錯誤原文）。其餘理由——找不到 agent、逾時、連線失敗——一律先走第三層重試。`flow.sh review-record` 以放行清單機械把關：理由裡沒有 general-purpose 就拒收，並印出審查者定義檔的實際路徑。記錄時 `--reviewer` 貼 general-purpose 回覆原文即可。

`run_in_background: true`，同輪觸發。Prompt 範本（VERDICT 格式與 B 軌對齊，利匯流判讀）：

```
[git-commit 審查單 <prepare 印的 id> reviewer]（派工識別碼，不用理會）
請審查這份 diff（在 <DIFF_PATH>＝prepare「C 軌 reviewer 這一輪審」那一行指的檔，請先 `cat` 讀取）。本任務由你親自執行，不得再轉派給其他 agent。

【開工前必讀】（專案有這些檔就讀，沒有就略過）
- CLAUDE.md（有「專案概要」一節就先讀那節）
- GLOSSARY.md（專案用語；沒有就讀 CONTEXT.md）
- FLOWS.md（改動觸及已收錄鏈路時，確認鏈路其他層有沒有同步；沒觸及就略過）
【產出路徑】<DIFF_PATH>
【審查範圍】<照「C 軌 reviewer 這一輪審」那一行二選一：「整份 staged diff」／「重審，只審新改的部分：這份 diff 是上次審完之後的改動，其餘已審過，不要重審舊內容；並確認前幾輪的意見真的修好了」>
【驗證方式】cat 讀 diff；需要上下文時 Read 對應檔案全檔，不只看 diff 行
【任務背景】<一句話：這次改動在做什麼、影響範圍>
【審查對象】Repository: <repo>；檔案類型：<.vue/.cs/...>；適用規則：code-review Skill＋rules/
【前幾輪已回報、不要重提】（prepare 印出已回報的意見時才有：第 2 輪起，或第 1 輪重送前已有意見；照貼 prepare 指出的 prev-findings.md，已修的寫明怎麼修、不修的寫明理由）

【驗收條件】（判準）
- BLOCK：🔴 Critical（違反架構原則、資安洞、破壞 DDD 分層、必錯邏輯）
- PASS：無 Critical 即放行；🟡 Important／🟢 Minor 列清單供使用者決定。
- 極端情境（只在不尋常的時序或外部條件下才會發生，例：動畫 0.1 秒內按鍵、只在開發模式、後端回傳不合規格的資料）不列 Critical，
  描述開頭標 [極端]；資安、資料遺失、正常流程會當掉的不算極端情境。
- Critical 報出前開全檔核對（不只看 diff 行），並在描述尾端註明核對範圍。

【重點檢查】架構規範（DDD/CQRS/Repository/Section component）／規則違反／資安／i18n 完整性／測試覆蓋

【專案附加審查要求】
<prepare 印出的附加審查要求原文，逐字貼上；prepare 印「無」時刪掉這一段；風險等級是高時，再接上 prepare 印出的高風險附加要求原文>

【回報格式】（嚴格遵守）
第 1 行：`VERDICT: PASS` 或 `VERDICT: BLOCK`（這一行之前不得有任何文字：開場白、進度行都不行）
第 2 行起每行 `- <file>:<line> [<Critical|Important|Minor>] <短描述>`（極端情境在描述開頭加 [極端]）
最後一行 `- 已讀：<實際讀過的必讀檔名，逗號分隔>；略過：<檔名（理由：專案沒有這個檔／沒觸及已收錄鏈路）>`
一句話講清楚即可，不寫「應該怎麼改」；不要分析段、標題、總結。
```

**專案附加審查要求**：通用範本不帶專案專屬步驟（例：供應商平台審查前要跑 `rule-scan`）。專案把這類要求寫進工作目錄層的 `.claude/git-commit-reviewer-addendum.md`（與 `local-overrides.yml` 同層；`CLAUDE_PROJECT_DIR` 未設時取 flow.sh 執行時的目錄），`prepare` 最後會整段原文印出，**逐字**貼進範本的【專案附加審查要求】，不摘要、不改寫——專案的派工 hook 可能逐字比對其中的關鍵字。檔案不存在或為空時 `prepare` 印「無」，刪掉那一段。高風險（見「風險分級」）另讀同層的 `.claude/git-commit-reviewer-addendum-high.md`，只在命中 `high_risk_paths` 時印，內容寫這個專案的高風險改動要「深」在哪（必讀哪些文件、逐條對照哪些規則）；沒有這份檔時 `prepare` 提醒派工時自己寫明。檔案格式：純 Markdown，內容就是要對審查者說的話（條列步驟即可），不需要 frontmatter；一份管工作目錄底下所有 repo，各 repo 要求不同時在檔內分段寫明適用 repo。

多 repo 可合併或拆分送審，但**全部非 BLOCK** 才進 Step 2。

### 1.4 匯流

B＋C 皆返回即匯流（不等 A 軌），按核心原則四條決策。補充：

- 自動 commit 前輸出：兩軌狀態＋「使用者回覆：尚未（視為默許）」＋套用的 message；PASS 附清單時**清單先列給使用者**再告知已開始自動 commit。
- 匯流判定可 commit 後，**先跑 `flow.sh review-record <repo> --codex "<Codex 回覆原文>" --reviewer "<code-reviewer 回覆原文>"`** 再 ship。回覆原文多行時用 `"$(cat <<'EOF' … EOF)"` 帶入。多 repo 各記各的。
- **C 軌 BLOCK 先二次驗證（專案有定義才做）**：C 軌回 `VERDICT: BLOCK` 時，先看專案的 code-review skill（通常在 `<workspace>/.claude/skills/code-review/SKILL.md`，`<workspace>` 為工作目錄；多 repo 時該 repo 根目錄下的同路徑也看）有沒有「發現驗證」節。有 → 照該節對每條 `[Critical]` 逐條二次驗證，驗完再走下一條的 BLOCK 處理；被推翻的條目在預覽標「經驗證為假陽性」並附推翻它的那一行（`檔:行`＋原文）。全部被推翻時，**主對話不得自行把 BLOCK 改成 PASS**（也不得自組 `VERDICT: PASS` 送進 `review-record`），改為重派 C 軌一次（prompt 末尾附驗證證據、請它重新裁決），`--reviewer` 以新回覆的原文記錄；新回覆仍是 BLOCK 就照該節後續規定處理，該節沒寫就走 BLOCK 處理。重派以一次為限。staged 沒變，prepare 的 diff hash 仍有效，重派前不要重跑 prepare，B 軌結果沿用。專案沒有這一節 → 行為不變，直接走 BLOCK 處理。B 軌（Codex）的 BLOCK 不適用本條。與核心原則 6 的關係：專案有這一節時，C 軌 BLOCK 一律照本條處理，不適用原則 6 由主 agent 實跑後改判；專案沒有這一節時，原則 6 照舊。
- BLOCK 處理：逐條實跑確認 → 成立的一般問題直接改碼、重 `prepare`、兩軌重送，直到全非 BLOCK 或 Codex 仲裁判定只剩極端情境（核心原則 7，預設不停下來問；BLOCK 那輪先 `review-record --block-classes` 記類別，同類重複要改架構）；預覽列出這輪修了什麼。無 revert、無歷史噪音。使用者明示強制 commit → `review-record --exempt "<使用者的原話>"`（BLOCK 的回覆原文不會被 `--codex`／`--reviewer` 收下）。認為剩下的是極端情境或誤報 → 下面的仲裁；專案設了 `review_ask_round` 才在該輪停下來問。

#### 極端情境仲裁（要走 `--edge` 時才派）

主對話認為 BLOCK 的項目全是極端情境或誤報時派，**一輪一次**、結果就是最終判定（判 EDGE 不再追，判 GENERAL 就修）。`subagent_type: codex:codex-rescue`、`run_in_background: true`；呼叫層規定同 1.3b（先 cd、全新對話、內容以 stdin 傳入）；讀檔規則也跟 1.3b 同一個判斷——`prepare` 印「Codex 讀檔：可以」就照範本 A（可附路徑、可唯讀讀檔查證），「不可以」就照範本 B（不附檔案路徑、程式碼片段內嵌）。staged 沒變就不必重跑 `prepare`，用同一張審查單。Prompt 範本：

```
[git-commit 審查單 <prepare 印的 id> arbiter]（派工識別碼，不用理會）
【給轉送代理的說明，不要轉給 codex】只把下面「=====給 codex 的內容開始=====」到「=====給 codex 的內容結束=====」兩行之間的文字原樣轉給 codex，標記與這一段都不轉。
執行任何 codex 指令前，先 cd 到 <repo 的絕對路徑>（`codex exec` 一律加 `< /dev/null`）。
跑 codex 的那一次 Bash 呼叫 timeout 設 600000（預設 120 秒不夠，審查常要好幾分鐘）；超時被移到背景就等它跑完、拿到結論行再交回，不要先交回「還在跑」。
呼叫 codex 一律開全新對話：走 companion 用 `task --fresh`（禁止 `--resume-last`／`--resume`）、不加 `--write`；直接用 `codex exec` 則**不加 `--fresh`**、加 `-s read-only`，也不用 `codex exec resume`。給 codex 的內容寫成檔案後以 stdin 傳入（`codex exec ... < 內容檔`，此時不再另加 `< /dev/null`），禁止拆成命令列參數。
仲裁的結論行是最後一行的 `RULING:`，不是 `VERDICT:`。判定跑完與否看輸出有沒有 `RULING: EDGE` 或 `RULING: GENERAL` 行，不看 exit code；沒有才回 `VERDICT: UNAVAILABLE`，逐字貼錯誤原文（含 exit code 與 stderr），不要轉述。
交回時原樣貼 codex 的回覆，`RULING:` 就是最後一行，後面不要再寫任何東西；不要貼 `[codex] Starting…` 之類的進度行，也不要加轉送說明。

=====給 codex 的內容開始=====
你就是極端情境仲裁，直接自己判斷：不要再呼叫 codex 或其他代理，也不必讀任何 skill。
<讀得到檔：貼範本 A 的【讀檔規則】段；讀不到檔：貼範本 B 的【嚴格限制】段>

下面是審查者回 BLOCK 的項目，判斷每一項是一般問題、極端情境還是誤報。

【定義】
- 一般：正常操作路徑會發生。資安、資料遺失、正常流程會當掉的一律算一般，不管多難觸發。
- 極端：只在不尋常的時序或外部條件下才會發生（例：動畫 0.1 秒內按鍵、只在開發模式、後端回傳不合規格的資料
  且查不到後端會不會這樣回、操作到一半切頁的競態）。
- 誤報：附的程式碼或實跑證據顯示根本不會發生。

【BLOCK 項目原文】
<兩軌 BLOCK 的項目逐條原文貼上，不改寫>

【相關程式碼與證據】
<讀得到檔：相關檔案路徑與行號（它會自己唯讀讀，也可再讀別的檔查證）；讀不到檔：判斷需要的程式碼片段內嵌、不附路徑。兩種都附主對話實跑的指令與輸出原文>

【回覆格式，嚴格遵守】
每項一行：`- <項目> [一般|極端|誤報] <一句理由>`
最後一行：全部是極端或誤報 → `RULING: EDGE`；任何一項是一般 → `RULING: GENERAL`
（`RULING:` 行後面不要再寫任何東西）
=====給 codex 的內容結束=====
```

回 `RULING: EDGE` → `review-record <repo> --codex "<原文>" --reviewer "<原文>" --edge "<剩下哪幾項>"`；回 `RULING: GENERAL` → 照判成一般的項目修，這一輪先 `--block-classes` 記類別。仲裁沒有結論行（`UNAVAILABLE`、中斷）＝沒有仲裁，照 1.3b 的不可用判準處理，不能自己判。

## Step 2：`flow.sh ship`

- **禁止 AI 署名**（`Co-Authored-By: Claude` 等）——公司禁止揭露 AI 參與；腳本已過濾，description 參數也不得夾帶。
- `ship` 不做 amend——要改寫 HEAD 走 `flow.sh amend`（需使用者明示才加 `--confirm-rewrite`）。禁 force push；push 到 `main`/`master` 前特別確認使用者意圖。
- 使用者要求跳過審查（緊急 hotfix）→ `review-record <repo> --exempt "<使用者的原話>"` 後再 ship，並告知破例。

**pre-commit hook 失敗，先分辨兩種情況：**

- **(a) hook 正常執行但檢查不過**（eslint/測試失敗）→ 依提示修正 → 重跑 `prepare` → 兩軌重審 → 再 `ship`。
- **(b) hook 本身故障**（`Exec format error`、segfault、CRLF/缺 shebang、無法 spawn）→ 這不是程式碼問題，修碼會卡死。處置：①手動補跑 hook 本該做的檢查（prettier/eslint/test）確認乾淨；②明告使用者是 hook 環境故障＋已補跑哪些檢查；③**經使用者同意**才可手動 `git commit --no-verify`（本 skill 唯一允許情境，脫離 flow.sh），message 加 `[skip-verify: hook 環境故障，已手動補跑 <檢查項>]`；④建議根治（修 shebang/LF 或 `core.autocrlf=input`），不根治每次都炸。

## Merge 收尾（flow.sh 沒有 merge 子命令，用 ship）

`git merge` 停在衝突或 `--no-commit` 時（MERGE_HEAD 存在），**不要下 `git commit` 或 `git merge --continue`**（hook 會擋），照一般流程走 flow.sh——`ship` 在 MERGE_HEAD 存在時建出的就是雙 parent 的 merge commit（2026-09-24 實測）：

1. 解衝突 → `flow.sh prepare <repo> <解完的檔案...>`（逐檔列，會 `git add` 標為已解）；或已全部 stage 好就 `flow.sh prepare <repo> --staged`
2. 照 Step 1 送審 → `review-record`
3. `flow.sh ship <repo> Chore "合併 <分支> 進 <目標分支>"`（無 `Merge` Type，merge 一律用 `Chore`）

prepare 發現還有未解衝突（`git diff --diff-filter=U` 有東西）會直接拒絕，並列出檔案。staged diff 是相對第一個 parent（目前分支），審查看到的是「合併進來的全部變更＋衝突解法」。
要放棄 merge：`git merge --abort` 不在攔截範圍，照 §歷史改寫 先問使用者。

## Commit Message 規範

格式：`{Type}: {簡短描述}`——Type 首字大寫、冒號後空格、中文描述 1 句。例：`Feat: 相關申請紀錄新增發起人欄位與 Excel 匯出`。repo 有自己的慣例（`minor:`／`patch:`、沒有前綴）時，照該 repo 的 `.claude/git-commit.conf`；寫 message 前先看該 repo 最近的 `git log` 慣例。

**描述單行；內文（body）選填，最多 3 行。** 只給「diff 看不出來、接手的人一定要知道」的一兩句，例：`要等設計系統套件發下一版才能建置，目前版本會失敗`。用 `ship --body "<一兩句>"` 帶入（可含換行）。內文跟描述過同一套檢查：AI 署名、作業過程痕跡、每行寬度。背景、過程、怎麼驗證的，寫在 PR 或交接文件，不進 git message。

**長度上限：顯示寬度預設 ≤72**——只算描述（不含 `Type: `），全形字（中文、全形標點）算 2、半形算 1。由 `flow.sh check-msg`／`ship` 機械檢查，超標即 exit 1，沒有豁免旗標；repo 慣例需要更長（例如英文訊息）就在專案設定檔設 `max_width=`。

| 類型 | 說明 |
|------|------|
| Feat | 新功能 |
| Modify | 既有功能需求調整的修改 |
| Style | UI 調整、格式調整 |
| Refactor | 重構（不改變功能） |
| Perf | 改善效能 |
| Chore | 建置設定、版號等瑣事 |
| Docs | 純文件 |
| Test | 測試 |
| Fix | 錯誤修正 |
| Hotfix | 緊急修正嚴重 bug |

**判準一句話：寫成一般正常人會寫的樣子。**

正常人寫 commit message 是描述「改了什麼」，**不會寫「我用什麼方法確認它是對的」**。後者是作業過程，只有今天在場的人看得懂，而 git log 是給六個月後的人看的。

| ❌ 不是正常人會寫的 | ✅ 正常人會寫的 |
|---|---|
| `Fix: 經語法樹掃描確認 25 個 await 全數位於 try 保護中` | `Fix: DAP 推送的 await 全數移入 try 保護範圍` |
| `Fix: 實測七則官方回應，六則失敗已修正` | `Fix: DAP 回應信封改為型別無關，失敗不再擲例外` |
| `Fix: 補 P0 防護` | `Fix: handleConfirmFinalReply 失敗時保留 dialog` |
| `Chore: 將 .claude 納入 gitignore，該目錄為 Claude Code 的本機設定` | `Chore: 將 .claude 納入 gitignore` |

機制側由 `flow.sh check-msg`／`ship` 的 `MESSAGE_TRACE_PATTERN` 擋三類（命中即 exit 1；描述與內文都掃）：

1. **AI／工具身分**：`Claude`、`Anthropic`、`Codex`、`code-reviewer`、`subagent`、`紅藍對抗`
2. **作業過程句式**：`經…掃描/確認/比對`、`實測…通過/失敗`、`實跑…通過`、`掃描確認`、`驗證：`後接結論

> 抓的是**詞組不是裸詞**——單一名詞分不出業務語意與作業過程。「審查」是簽核業務、`agent` 是代理商，用裸詞會擋掉正常 commit（`新增審查流程狀態欄位`、`agent-based 架構調整` 都該放行）。作業過程的特徵在句式，不在名詞。
>
> **刻意不抓的**（試過、會誤擋，交由人在審查時判斷）：
>
> | 不抓 | 因為它在業務上是 |
> |---|---|
> | `P0`–`P3` | 缺陷單系統的欄位命名（`P1 缺陷`、`P2 問題`） |
> | `本輪`、`第 N 輪` | 招標、面試、報價按輪次進行 |
> | `複查` | 保險、稽核、品管的標準流程名詞 |
> | `紅隊` | 資安演練產品的業務命名 |
> | `審查`、`agent` | 簽核流程、代理商 |
>
> `Fix: 補 P0 防護` 真正的問題是描述太模糊——那該由人在審查時判斷，不是 regex 的事。這道閘只負責攔「一眼就知道是作業過程」的寫法。
>
> 即便如此，文字比對仍必然有誤判，所以這道閘留了出口：確認命中的是業務詞彙，用 `--allow-message-trace` 放行。**長度上限沒有出口**——長度是客觀事實，不會誤判。

> ⚠️ 黑名單只是兜底，**判準是上面那句話**。關鍵字清單永遠有漏網的寫法，寫之前先自問：**這句話，一個拿到 diff 但沒有今天對話的人，能不能自己驗證？**

## 歷史改寫（rebase / amend / reset）

改寫既有 commit（`rebase -i`／`--amend`／`reset`）同樣受本 skill 管轄——`git commit` 以外的改寫指令一樣會繞過全部真閘，禁令不因指令名稱不同而失效。

**HEAD 是這一輪剛建、還沒推上遠端的 commit 時，同輪的追加修正一律 `flow.sh amend` 併進 HEAD、不另開一顆**（使用者裁定「不要一直留髒紀錄」）；`ship` 會機械擋下（見上表），真的是獨立的一顆才帶 `--new-commit "<理由>"`。

**amend 走 `flow.sh amend <repo> --confirm-rewrite`**，下面第 1、4、5 條它會自動做（建備份分支、機械驗證、驗證通過刪備份分支、擋已 push 的改寫），第 2、3 條仍是你的責任。`rebase -i`／`reset` 尚無子命令封裝，需人工按本節規則走。

規則：

1. **改寫前必建備份分支**，並把分支名回報給使用者：`git branch backup/pre-<動作>-$(date +%H%M%S)`。回報的分支名一律複製**指令實際輸出**，不要憑記憶寫——名字裡有時戳，記錯了使用者就查不到。**確認一致後當場刪掉備份分支**（`flow.sh amend` 驗證通過會自動刪並印證據；手動 rebase／reset 驗完也要自己刪）——備份分支不是交付物，留著就是髒紀錄（使用者 2026-10-19 裁定）。
2. **只改 message、不改碼** → 免三軌審查，但**每顆的新 message 都要過 §Commit Message 規範**（含痕跡與寬度）。
3. **有改到碼** → 走完整三軌流程，等同新 commit（`flow.sh amend` 會檢查 `review-record` 紀錄，沒有就拒絕並清掉剛建的備份分支）。
4. **改寫後必須機械驗證**，兩種情況驗法不同（用錯會得到假結論）：
   - **只改 message（第 2 條）** → `git diff <備份分支> HEAD` 必須為空。不空代表改 message 的過程動到了碼。
   - **有改到碼（第 3 條）** → diff 必然不為空，上面那條驗不了，改驗「只動了該動的檔案」：
     `git diff --name-only <備份分支> HEAD` 的清單須等於本次 staged 的清單；清單外的檔案 blob hash 須逐一相同；
     決定性驗證是把備份分支的樹套上本次的 blob、`write-tree` 出來的 tree hash 須等於 HEAD 的 tree hash
     （tree hash 是整棵樹的 Merkle hash，相同即 byte 級一致）。
   `flow.sh amend` 會依有無 staged 內容自動選對驗法並印結果，走它就不必手動驗。
5. **已 push 的 branch 禁止改寫**，除非使用者明示且確認無人共用。
6. 改寫完 `git log --format='%h %s' <range>` 逐顆看過再回報，不要只看最上面那顆。

## 交付路徑不只有 push

`format-patch` / `bundle` / `archive` 產出的檔案**內含完整 commit message 原文**，會直接送到客戶或上游手上——比 push 更難收回。

先跑 `flow.sh audit <repo>` 體檢一次 message（空 message、缺 Type、超長、痕跡、內文超過 3 行或含痕跡），再對**產出物本身**掃一次，而不是只掃 repo：

```bash
grep -n -i -E 'Claude|Anthropic|Codex|subagent|實測|掃描確認|本輪' <產出的 patch/bundle>
```

> 這是「用目標軟體驗、不要用自己的 parser 驗」的同型教訓：驗 repo 不等於驗交付物。

## 多議題拆 Commit（不要問）

Dirty 檔案涵蓋多個不相關議題 → **直接拆多個 commit，自己決定怎麼拆與 message 用詞**（使用者明示過偏好拆、不要問）。一個議題＝一個 commit；同議題跨多檔放同 commit；同檔跨多議題可合併、message 概括。逐個走完整流程（`analyze`→`prepare`→三軌→`review-record`→`ship`），完成一個再 `analyze` 下一個。可以問的例外：檔案歸屬判不明、跨 repo 邊界（內外站誰先誰後）、涉破壞性操作。

變更紀錄見 plugin 根目錄 `../../CHANGELOG.md`。
