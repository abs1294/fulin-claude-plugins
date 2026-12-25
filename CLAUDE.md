# fulin-claude-plugins — 專案指令

## 你在哪：這個 repo 是什麼

fulin 的**自製 Claude Code plugin monorepo**。所有自製 plugin 集中在 `plugins/`，只有一個 repo、一個 marketplace。主角是 `plugin-manager`（管理所有 plugin 的 meta-plugin）。
完整介紹見 `README.md`。工作規範見 `plugins/plugin-manager/CONVENTIONS.md`。

**你在這個 repo 的主要工作**：開發/維護這些自製 plugin（改 skill/hook/agent → bump 版本 → 發布）。

---

## 這個專案由 Claude 全權負責（使用者 2026-12-25 授權）

- **做完就自己審查、commit、push，不停下來問**。走 `git-commit` 流程，兩路審查（Codex＋code-reviewer）照跑；兩路都通過就直接 `ship --push`，不等使用者確認 message，也不問「要不要推」。這一條就是該流程要的 push 核可，每次都算數，推到 `main` 也一樣（強制推送除外，見下）。
- **查到的問題自己判斷、直接修**。回報寫做了什麼、哪些沒做與原因，不要列一張選項單等回覆。
- **改本檔或其他規則不用先問**。先查那條規則的來歷（git log、memory），改完在回報講明改了哪條、為什麼。

仍然要先問的只有這幾種：

1. 救不回來的事：刪使用者的資料、改寫已經推上去的歷史、強制推送到 `main`。
2. 會影響別的專案的全域設定，或別的對話正在改的檔（先看 `git status`，不是這次的改動不要一起 commit）。
3. 只有使用者能做或知道的事：換金鑰、某台主機是不是正式環境、對外寄信。
4. 品味類決定（好不好看、命名、語氣）有兩種以上合理做法、選錯要重做。
5. 使用者的指令和你看到的事實矛盾。

要問就一次問完，每題附建議與選了會怎樣。

---

## 怎麼做事

- **幾步就做完的事自己做**（讀幾個檔、改幾處、簡單搜尋與驗證）。彼此獨立、份量夠大的工作才交給子代理，交出去時一次講清楚目標、範圍、回報格式，並帶上「搜尋限定專案目錄」。
- **只負責轉交或搬運的子代理指定便宜的模型**（例如把 diff 轉給 Codex 的那一支帶 `model: "haiku"`）。要判斷的工作才用主對話的模型。
- **驗證要實跑**，讀碼不算。commit 前的兩路審查算一次獨立複核，不必每次實作另外再找人驗。
- **同一種做法失敗兩次就換路**（二分法、換判準、改架構），不要第三次再猜。審查退件後的修改不算在這兩次裡：按根因類別一次修完，修到只剩極端情境為止。
- **修看板的顯示或版面問題，同一次改動補一條會實際開頁面檢查的測試**（`plugins/session-board/tests/` 的頁面測試）。這類問題 30 天內被使用者糾正過 10 次，其中兩次是修過仍沒好。
- 子代理不自行 commit、push、bump 版本。

---

## 硬規則（繞不過 or 血淚換來，別踩）

1. **搜尋限定專案目錄**（Glob／Grep 帶 path）；不對磁碟根或家目錄根遞迴搜尋。
2. **commit 一律走 `git-commit` skill**，不下裸 `git commit`；push 用同一個流程的 `ship --push`（先 commit、之後補推也是它）。message 不加任何 Claude 署名。
3. **改完 plugin 要 bump 版本**（`/plugin-manager-bump`）。發布：照第 2 條審查、推上去，再跑 `node plugins/plugin-manager/scripts/publish-finalize.js` 清掉「已改未推」標記（它檢查的是主 checkout：那邊有未提交改動或還沒推就不清，只印警告、結束碼仍是 0，要看輸出確認有沒有清）。CONVENTIONS.md 與 bump skill 寫的 `/plugin-manager-publish` 是免審的整包發布（5 分鐘沒回應視為同意），使用者點名才用；寫法不同時以本條為準。
4. **「一定要落地」的動作需機制閘**，不能只寫「必須」（skill 的「必須」是自律、AI 會繞；只有 hook 是他律）。範式：`qa-webwright` 的 qa-flow.sh + Stop hook、`git-commit` 流程。
5. **改既有檔前建 `.bak`；改動推上去後刪掉本次的 `.bak`。**
6. **用量資料只由 cc-statusline 蒐集**（額度、token、花費、context、對話活動）；匯總可以各自做。界線與公開介面：`plugins/cc-statusline/docs/data-boundary.md`。
7. **密碼、金鑰、權杖不直接寫在指令裡**，從環境變數或設定檔載入；專案文件沒記載的主機先問再連。

---

## 既有 plugin（別重造）

這個專案的對話會載入的（含使用者層啟用的）：`git-commit`、`goal2`、`deliver-report`、`cc-statusline`、`session-board`、`plugin-manager`。

repo 內另有 `red-blue-review`（對抗式驗證）、`qa-webwright`（瀏覽器 QA、可重跑測試）、`self-heal`、`harness`、`wtf`、`supplier-agents`（Winbond 供應商平台）等，這個專案沒啟用，要用先跑 `/setup-plugins`。細節看 `plugins/<name>/README.md`；沒有 README 的看該目錄的 `skills/`、`hooks/` 與 `CHANGELOG.md`。

---

## 記憶

跨對話的教訓寫進 auto-memory（`MEMORY.md` 索引每次自動載入）。2026-12-25 以前的制度檔（A～G）已歸檔在 `.claude/harness/archive-2026-12-25/`，不再是現行規則；流程健檢報告在 `.claude/harness/reviews/`。
