# git-commit

**讓 code review 在 commit「之前」就跑完，git 歷史不再留下「Fix → Revert → 再 Fix」的噪音——確認 commit message 的同時，兩軌審查同步進行，過了才 commit。**

並行審查模式的 Git 提交流程：**Stage → 三軌並行（使用者確認 message + Codex 審查 + code-reviewer 審查）→ 記錄審查結果 → Commit（本機）→ 使用者核可後才 Push**。

## 它解決什麼

傳統流程是「先 commit、再審查、發現問題又 revert」，git 歷史會留下 `Fix → Revert → 新 Fix` 的噪音。本 plugin 把兩軌 code review **前移到 commit 之前**，對著「尚未 commit 的 staged diff」審查：

- BLOCK 只需改程式碼 + 重新 stage，**無需 `git revert` / `git reset`**，歷史永遠乾淨。
- 使用者審閱 commit message 預覽的同時，兩軌審查同步在跑，**減少等待**。
- **AI 禁止直接執行 `git commit` / `git push` / `git add`**，一律走本 skill 完整流程——而且不只是規定：隨 plugin 安裝的 PreToolUse hook 會直接攔下繞過 `flow.sh` 建 commit 的指令（見下方「機制閘」）。

## 安裝

```
/plugin install git-commit@fulin-plugins
```

安裝後 **reload / 重啟 session** 才會生效。觸發詞：`commit`、`提交`、`上版`、`推上去`、`git push`、`commit and push` 等。

## 前置依賴

- **git CLI** — 整套流程的本體。
- **bash**（Windows 用 Git Bash，裝 Git for Windows 即附帶）— `flow.sh` 是 bash 腳本，主流程靠它落地。
- **（選用）codex plugin**（`codex@openai-codex`）— 僅 Codex 審查軌需要；未裝（或 Codex 確定不可用）時降為單軌（**額度／用量上限不算不可用**：要排額度恢復後重跑，`review-record` 會拒收理由含額度字樣的 skipped）：B 軌在 `review-record` 填 `skipped: <原因>`，只剩 C 軌（`code-reviewer` subagent）把關；兩軌都不可用則不會自動 commit，要使用者人工確認。
  - Codex 的模型被拿掉（`model is not supported`）時跑 `skills/git-commit/codex-model-sync.sh`：先要求把 Codex CLI 升到最新版，再從新清單挑夠用又省的模型（sol、terra 系列），不會自動換成最貴的 astra。

## 核心流程

| 階段 | 動作 |
|------|------|
| **Step 1** | 分析 + Stage → **三軌並行**（A 使用者確認 message ∥ B Codex 審查 ∥ C code-reviewer 審查）→ 匯流決策 → `review-record` 記下兩軌結果 |
| **Step 2** | `ship`：本機 Commit → 驗證；使用者當次明確核可才加 `--push` 推遠端 |

三軌（A/B/C）**必須在同一輪訊息內啟動**，才算真並行。匯流條件：

> **Codex 非 BLOCK ∧ code-reviewer 非 BLOCK ＋ 使用者未明確否決 → 才能 commit。**
>
> 匯流後要先用 `flow.sh review-record` 把兩軌回覆原文（或使用者的豁免理由）綁定到當下 staged diff 的 hash；`ship` 找不到對應紀錄、或 staged 內容在記錄後又變了，一律拒絕。

所有純 git / 檔案操作都包在 `flow.sh` 的子命令裡（完整用法：`bash skills/git-commit/flow.sh --help`）：

| 指令 | 動作 | 對應步驟 |
|------|------|---------|
| `flow.sh analyze <repo>` | git 狀態分類 + local-overrides 過濾 + 敏感字掃描 | 1.2 分析 |
| `flow.sh prepare <repo> <files...> [--allow-sensitive] [--allow-artifacts] [--allow-ai-trace]` | `git add`（只加列出的檔，不 `git add .`）→ 內容閘（敏感字／建置產物／AI 痕跡）沒過就不產生 diff hash、送不了審；誤判時帶 `--allow-*`，旗標綁定這份 diff，ship 沿用 → 產出 staged diff 供兩軌讀取，並印「審查第 N 輪」與兩軌這一輪各審哪個檔（第 1 輪審整份，第 2 輪起只審那一軌上次審完之後新改的部分）。index 已有不在清單內的 staged 項目（多半是別的 session stage 的）就拒絕；merge 進行中不檢查（合併進來的檔本來就屬於這顆 commit）。最後印出工作目錄層 `.claude/git-commit-reviewer-addendum.md` 的內容（C 軌的專案附加審查要求，逐字貼進 C 軌 prompt；沒有這個檔就印「無」） | 1.2 Stage |
| `flow.sh prepare <repo> --staged` | 不 `git add`，直接拿當下 index 送審（merge 收尾、自己切 hunk stage 時用） | 1.2 Stage／Merge 收尾 |
| `flow.sh check-msg <repo> <type> "<desc>" [--body "<一兩句>"]` | 只檢查 commit message（判準同 ship），預覽給使用者看之前先跑，免得核可後到 ship 才被擋 | 1.3a 預覽前 |
| `flow.sh review-record <repo> --codex "<回覆>" --reviewer "<回覆>"` | 把兩軌回覆原文綁定到當下 staged diff；回覆的結論行（第一個非空行，不是的話看最後一個；跟 hook 同一套規則）須為 `VERDICT: PASS`，不可用的那軌填 `skipped: <原因>`（兩軌都 skipped 不收；C 軌 code-reviewer 只收理由寫明 general-purpose 第三層也試過且失敗的；理由含 usage limit／quota／額度等字樣也不收——額度用完要排重跑）。豁免改用 `--exempt "<理由>"`，可加 `--qa "<QA 狀態>"`。專案有 `.claude/qa-gate.conf` 時另做兩道檢查：該 repo 的 staged 有行為類檔卻沒帶 `--qa "已QA：…"`／`--qa "分流例外：…"` 就拒絕記錄；設了 `block_staged_overrides=1` 時 staged 混進本機覆寫清單上的檔也拒絕，`--allow-overrides "<理由>"` 放行並記進流水帳。至少一軌 BLOCK、且這一輪的 Codex 仲裁回 `RULING: EDGE` 時加 `--edge "<剩下哪幾項>"`（兩軌都 BLOCK 也收）：寫成預設豁免紀錄；沒有仲裁結果或判 GENERAL 拒收。hook 抓到某一軌的回覆時，貼的結論要跟抓到的一致 | 1.4 匯流後 |
| `flow.sh ship <repo> <type> "<desc>" [--body "<一兩句>"] [--push \| --push-to <遠端分支>] [--new-commit "<理由>"]` | 真閘（AI 署名／單行 subject／message 與內文的痕跡與寬度／diff hash／敏感字／建置產物／AI 痕跡）→ `git commit` → 驗證。**預設只本機 commit，`--push` 或 `--push-to` 才推遠端**（需使用者當次核可）；分支沒有 upstream 時自動 `git push -u <remote> HEAD`，分支名跟 upstream 不同名時用 `--push-to <遠端分支>` 講明推去哪；沒有 `review-record` 紀錄就拒絕。**HEAD 是這一輪 flow.sh 剛建、還沒推上遠端時預設拒絕另開一顆**（同輪追加修正要 `amend` 併進 HEAD）；真要分開帶 `--new-commit "<理由>"`，理由寫進 review-log.tsv | Step 2 |
| `flow.sh amend <repo> --confirm-rewrite [--type <T> --desc <描述> [--body "<一兩句>"]]` | 改寫 HEAD：自動建備份分支、擋已 push 的 commit、沿用 ship 全部真閘、改寫後做 tree 級驗證，**通過即自動刪備份分支並印依據**（失敗才保留）；只本機改寫不 push | 歷史改寫 |
| `flow.sh audit <repo> [<range>]` | 唯讀體檢既有 commit 的 message（空 message／缺 Type／超長／痕跡／內文超過 3 行、過寬或含痕跡）；交付 patch 或推上游前跑一次 | 交付前 |

`<repo>` 是工作目錄底下的 git 子目錄名，或 `.`（工作目錄本身就是 repo）；不收絕對路徑。

**Merge 收尾**：沒有 merge 子命令。`git merge` 停在衝突或 `--no-commit` 時，解完衝突照一般流程走 `prepare`（或 `prepare --staged`）→ 三軌 → `review-record` → `ship <repo> Chore "合併 <分支>"`，MERGE_HEAD 存在時 ship 建出的就是雙 parent 的 merge commit。不要下 `git commit` 或 `git merge --continue`（hook 會擋）。

**機制閘（隨 plugin 安裝的 hook）**：

| hook | 攔什麼 |
|------|------|
| `hooks/block-bare-git-commit.sh`（PreToolUse：Bash／PowerShell） | 不經 `flow.sh` 建 commit 或改 ref：`git commit`（含 `--amend`）、`commit-tree`、`update-ref`、`symbolic-ref`、`branch -f/-M/-C`、`git merge --continue`。放行條件只有 `flow.sh` 自己匯出的環境變數，外部設不進來；hook 自身出錯一律放行（fail-open） |
| `hooks/guard-codex-diff-embed.js`（PreToolUse：Agent／Task） | **只在 Codex 讀不到檔的電腦上**擋：派給 Codex 的審查 prompt 附 diff 路徑或讀檔指示（擋下訊息附設定方法）。讀得到檔的電腦（macOS／Linux，或 Windows 的 `~/.codex/config.toml` 設了 `[windows]`＋`sandbox = "unelevated"`）放行，B 軌改用給路徑、可唯讀讀 repo 其他檔的範本。判斷規則在 `hooks/codex-sandbox.js`，`flow.sh prepare` 印的「Codex 讀檔：可以／不可以」用同一份。fail-open |
| `hooks/check-codex-cwd.js`（PreToolUse：Agent／Task） | 派給 Codex 的 prompt 沒指定 cd 目標、或目標不是 git repo（codex 拒絕在非 git 目錄啟動） |
| `hooks/capture-review-reply.js`（SubagentStop） | 不擋任何東西：審查代理（B 軌、C 軌、極端情境仲裁）結束時，派工內容有 `prepare` 印的審查單，就把交回的結論原文（有用 SubagentHandback 交回就取交回的，沒有才取最後一則文字訊息）存回那個 repo 的 `.git/git-commit-flow/`。flow.sh 以它為準：這一輪抓到 BLOCK 沒記類別不能重新 `prepare`（`--redo` 也不行）、`review-record` 貼的結論要跟抓到的一致、`--edge` 要有 Codex 仲裁的 `RULING: EDGE`。fail-open |
| `hooks/close-codex-broker.js`（SubagentStop） | 不擋任何東西：Codex 審查（B 軌、極端情境仲裁）結束時，關掉那個 repo 的 Codex 背景程序和它開的工具程式。同一個 repo 還有 Codex 工作在跑、或紀錄對不上時不動 |

## 重點規則

**三軌默許機制**（B + C 兩軌完成即可推進，不必等 A 軌）：

| 情境 | 行為 |
|------|------|
| 兩軌 PASS ＋ 使用者尚未回覆 | → **自動**本機 commit（默許，輸出時註明）；push 另需使用者當次明確核可 |
| 兩軌 PASS ＋ 使用者明確確認 ✅ | → 本機 commit；使用者說要推才 push |
| 兩軌 PASS ＋ 使用者明確否決 🖊（「等等」/「先別上」/改 message） | → 照使用者意思，不 commit |
| 兩軌**豁免**（Style/Docs）＋ 尚未回覆 | → **自動**本機 commit（豁免比照 PASS 默許；仍要跑 `review-record --exempt`） |
| **任一軌 BLOCK** ＋ 任何狀態 | → **絕不自動 commit**；逐條實跑確認後直接修、重送（以正確性為準修到底，預設不停下來問；按根因類別一次修完，架構問題改架構） |
| BLOCK 那一輪 | → `review-record --block-classes "<根因類別>"` 記下（機械閘：沒記不能開下一輪 `prepare`）；同一類別在同一批第二次出現會被拒收，要改架構／判準（`--rearchitect`）或派 Codex 仲裁判成極端情境（`--edge`），不再逐案補。hook 抓到這一輪 BLOCK 時，`prepare --redo` 也擋 |
| 主對話認為 BLOCK 的項目全是極端情境或誤報（一軌或兩軌） | → 不能自己判：派 Codex 仲裁一次。回 `RULING: EDGE` → `review-record --edge` 記成預設豁免，可 commit，不再追；預覽講明、剩下的項目寫進交接。回 `RULING: GENERAL` → 照一般問題修 |
| 專案設了 `review_ask_round=N`，第 N 輪仍 BLOCK、又沒達到預設豁免 | → 停下來請使用者選「修」或「記進交接」（記進交接走 `--exempt`）；預設 0＝不停 |

- **AI 禁直接 git**：不手動組 `git status` / `git add` / `git commit`，一律走 `flow.sh`。
- **BLOCK 不 commit**：BLOCK 永遠不默許，即使使用者已先回「OK」也不行；修完直接在 working tree 改 → 重跑 `prepare` → 兩軌重審，無 revert、無 reset。
- **commit message 格式**：`{Type}: {中文描述}`（Type 首字大寫，允許 `Feat`／`Modify`／`Style`／`Refactor`／`Perf`／`Chore`／`Docs`／`Test`／`Fix`／`Hotfix`）；描述單行、內文選填最多 3 行（`--body`），**顯示寬度預設 ≤72**（全形字算 2，只算描述），由 `check-msg`／`ship` 機械擋下、無豁免旗標；repo 慣例不同（`minor:`／無前綴、英文訊息要更長）時在 `.claude/git-commit.conf` 設定；只寫「改了什麼」，禁止把 `P0`/`紅藍對抗`/`Codex`/`PoC` 等對話脈絡寫進 message。
- **多議題自動拆 commit**：一輪 dirty 涵蓋多個不相關議題時直接拆，不問使用者偏好。
- **禁用**：`--no-verify`、force push（`flow.sh` 不提供這些旗標）；唯一 `--no-verify` 例外是 pre-commit hook 環境本身故障（須手動補跑檢查 + 留 `[skip-verify]` 標記 + 經使用者同意）。改寫 HEAD 不直接下 `git commit --amend`（hook 會擋），走 `flow.sh amend --confirm-rewrite`（需使用者明示）；已 push 的 commit 禁止改寫。
- **禁 AI 署名**：commit message 不得含 `Co-Authored-By: Claude` 等任何 AI 參與標記。

### 豁免規則

為避免瑣碎變更浪費審查資源，**`Style`（純 CSS／`<style>`／template class／i18n value／格式化）與 `Docs`（純 `.md`／註解）可同時豁免 B、C 兩軌**（不得只豁免一軌；仍須 1.3a 預覽 + 敏感字掃描）。豁免也要落紀錄：`flow.sh review-record <repo> --exempt "<為什麼只動到樣式或文件>"`，否則 `ship` 會拒絕。

**反豁免（治本把關）**：只要 diff 觸及「會被執行到的程式邏輯」一律不豁免——例如 `Style` 卻動了 `.vue` 的 `<script>` / `v-if` / `@click`、或改了 i18n 的 **key**（非 value）。AI 偵測到就強制送兩軌，並告知使用者。

## 專案層設定檔

下列設定檔都放在**工作目錄層的 `.claude/`**（你啟動 Claude 的那個目錄；`CLAUDE_PROJECT_DIR` 有設就以它為準，沒設就是執行 `flow.sh` 時的目錄）。例外（0.11.1 起）：沒設 `CLAUDE_PROJECT_DIR`、又是 cd 進某個 repo 再用 `.` 時，從 repo 頂層的上一層往上找第一個有 `.claude/local-overrides.yml` 的目錄，若這個 repo 是 linked worktree、或該清單有 `repo: <此 repo 相對路徑>`，就把它當工作區——送審 diff 檔與流水帳（`.git-commit-tmp/`）一律寫到那裡（審查紀錄、diff hash、補推標記、審查輪數自 0.13.0 起改存在該 repo 的 `.git/git-commit-flow/`，用子目錄名或 cd 進去用 `.` 都是同一份），檔名與流水帳的 repo 欄改用相對工作區的路徑（如 `wt/dapfe`）；當下目錄沒有自己的 `local-overrides.yml` 時也改讀那份，不在 repo 裡自動建空範本。找到的第一份清單不符合就停，不再往上；單一 repo 專案的行為不變；其中 `qa-gate.conf` 另外會依序從 repo 目錄（經過 symlink 的字面路徑、實體路徑）、主 repo 目錄（worktree 時）、工作目錄各自往上逐層找，取第一個找到的、不合併——repo 自帶一份就會蓋過工作目錄層的，往上也可能走到家目錄的 `.claude/`，所以 cd 進 repo 再用 `.` 也找得到。一份管工作目錄底下所有 repo。**都是選用的**——沒有這些檔，流程照常走。

| 檔案 | 誰讀、何時讀 | 用途 |
|------|------|------|
| `.claude/local-overrides.yml` | `flow.sh analyze`；不存在時 `analyze` 會從 `skills/git-commit/local-overrides.example.yml` 自動建一份空範本 | 列出本機常駐覆寫檔（Mock 切換、本地 DB 連線、測試 JWT），`analyze` 把這些檔排除在告警與建議 stage 清單外（`prepare` 只 stage 你列出的檔，本身不讀這份）。格式見範本檔內說明 |
| `.claude/git-commit-reviewer-addendum.md`（0.10.0 起） | `flow.sh prepare` 跑完時整份原文印出；AI 照 SKILL.md 1.3c 逐字貼進 C 軌（code-reviewer）prompt 的【專案附加審查要求】段 | 補上通用範本不會有的**專案專屬審查步驟**。不存在或為空時 `prepare` 印「無」，C 軌 prompt 就不帶這段 |
| `.claude/qa-gate.conf`（0.11.0 起） | `flow.sh review-record` 每次記錄前讀 | 專案的 QA 表態閘（設定檔位置：依序從 repo 目錄（經過 symlink 的字面路徑、實體路徑）、主 repo 目錄（worktree 時）、工作目錄各自往上逐層找 `.claude/qa-gate.conf`，取第一個找到的、不合併（先 cd 進 repo 再用 `.`、沒設 `CLAUDE_PROJECT_DIR` 也找得到）；`block_staged_overrides` 讀同一層的 `local-overrides.yml`，用 git 的實際身分比對：清單每一區（設定檔所在目錄＋repo 值或區塊 key）若跟這次的 repo 是同一個（git 共用目錄相同，worktree 也算），該區的檔換算成 repo 內路徑再跟 staged 比；git 設了 `core.ignorecase` 時不分大小寫。cd 進子目錄、路徑大小寫不同、worktree、經 symlink 進入都認得；區塊目錄解析得出 git repo 卻不是這次的 repo，就當成別的 repo 跳過（`repo:` 值優先於 key，例如寫成 `巢狀名:` 加 `repo: .` 時以 `.` 為準、指的是設定檔那一層的 repo；由 key 推出的目錄必須本身是 repo 根目錄，上層 repo 裡同名的普通資料夾不算）；目錄不存在或不是 git repo（例如清單用 remote 名稱當 key）才退回比名稱，`.` 不算名稱。key 或 `repo:` 值等於這次 repo 的 remote（origin）名稱時，即使同名目錄是另一份 clone 也照樣擋。`repo:` 值也可以寫絕對路徑（`/x/y`、`C:/x`））。`behavior_ext`（行為類副檔名，空白分隔、帶點、不分大小寫）、`exclude`（不算行為類的路徑，空白分隔的 ERE，區分大小寫）、`block_staged_overrides`（1＝staged 混進本機覆寫檔就拒絕）。staged 有行為類檔時 review-record 必須帶 `--qa "已QA：…"` 或 `--qa "分流例外：…"`（冒號或空白後要有內容）。在 flow.sh 裡判斷而不是在指令層攔：review-record 是 ship 前必經的一步，函式、變數、Invoke-Expression 這類間接呼叫最後都會走到這裡被查。harness 的 `/harness:init` 會依專案盤點產生這個檔 |
| `.claude/git-commit.conf`（0.13.0 起） | `flow.sh` 的 `check-msg`／`prepare`／`review-record`／`ship`／`amend`／`audit` 讀（找法同 `qa-gate.conf`） | repo 的 commit 慣例：`types=`（允許的 Type；列 `none` 表示可不加前綴）、`max_width=`（描述與內文每行寬度上限，預設 72）、`review_ask_round=`（第幾輪仍 BLOCK 就停下來問使用者，預設 0＝不停、修到只剩極端情境）、`edge_auto_exempt_rounds=`（Codex 仲裁判只剩極端情境就預設豁免，預設 2＝開啟；0＝關閉、交給使用者決定；舊版的「連續幾輪」已不再數）。範本 `skills/git-commit/git-commit.conf.example`；寫錯的值直接報錯，不靜默套預設 |

**附加審查要求檔的寫法**：純 Markdown、不要 frontmatter，內容就是要對審查者說的話，條列步驟即可。各 repo 要求不同時在檔內分段寫明適用哪個 repo。範例：

```markdown
1. 後端（.cs）變更：審查第一步跑 `node .claude/scripts/rule-scan.js <repo根目錄>`，每筆命中逐筆裁決並引 RULE 編號。
2. 前端變更：註明 rule-scan 不適用，改走 code-review skill 的前端清單。
```

**為什麼要有這個檔**：有些專案用 hook 檢查「派給 code-reviewer 的 prompt 有沒有帶某些步驟」，通用範本逐字照填也會被擋（供應商平台實測：缺 rule-scan 被擋，近 10 個 session 擋了 15 次）。所以把專案要求放在專案自己的檔裡，由 `prepare` 印出來貼進去。檔內容會被**逐字**貼上，因為專案 hook 可能逐字比對其中的關鍵字，不要讓 AI 摘要或改寫。

**目前在用的專案**：供應商平台 `Winbond\Supplier_Code\.claude\git-commit-reviewer-addendum.md`（rule-scan、前端不適用、註解規範三點；該專案 `.claude` 的純度閘白名單已收錄此檔名）。改這個機制（檔名、位置、印出格式）時要一併通知該專案，否則它的 C 軌會被自己的 hook 擋下。

## 回歸測試

改 `flow.sh` 或 `hooks/` 之後跑下面這幾套，全綠才算數（語法檢查過不算）。都在暫時目錄建臨時 git repo 實跑，不動你的 repo。

一次跑完全部：`bash skills/git-commit/tests/run_all.sh <flow.sh 的路徑> [留紀錄的目錄]`，互不相關的部分會同時跑，最後列出每一支的結果與耗時。

| 測試檔 | 涵蓋 | 用法 |
|------|------|------|
| `skills/git-commit/tests/test_review_gate.sh` | 審查紀錄閘（真閘 7）：無紀錄／紀錄後 staged 變動／BLOCK 不收／豁免／補推捷徑只認 ship 建的 commit／QA 表態／`prepare` 印出專案附加審查要求（T42） | `bash skills/git-commit/tests/test_review_gate.sh <flow.sh 的路徑>` |
| `skills/git-commit/tests/test_qa_gate.sh` | review-record 的 QA 閘（`.claude/qa-gate.conf`）：沒有設定檔照舊、行為類檔沒帶 `--qa` 被拒、`已QA`／`分流例外` 的寫法、`--exempt` 同樣要求、exclude 與多 repo、本機覆寫夾帶與 `--allow-overrides`、設定檔註解與空白處理 | `bash skills/git-commit/tests/test_qa_gate.sh <flow.sh 的路徑>` |
| `skills/git-commit/tests/test_merge_support.sh` | 裸 commit 偵測器語料（含 `git merge --continue` 的攔／放行）、git 行為依據、hook 端到端、merge 收尾（`prepare --staged`、未解衝突檢查）、外來 staged 閘（含 rename 併筆、repo 設定藏起 submodule 更新、無 HEAD 的 repo）、絕對路徑錯誤訊息、`--help` | `bash skills/git-commit/tests/test_merge_support.sh <flow.sh 的路徑>` |
| `skills/git-commit/tests/test_feedback_0_13.sh` | 分成 5 段同時跑，只跑其中一段用 `TEST_PART=1`～`5`。0.13.0 使用回饋各項：新分支 `push -u`（含補推、無 remote、多 remote、唯一非 origin remote）、`--push-to` 與 push 失敗的原因說明、`check-msg`、敏感字不誤擋 React／JS 識別字、內容閘提前到 prepare 與 `--allow-*` 沿用、`--body`、`git-commit.conf`（types／none／max_width／寫錯報錯／BOM＋CRLF）、審查輪數與 `--edge` 預設豁免、子目錄名與 `.` 共用同一份紀錄 | `bash skills/git-commit/tests/test_feedback_0_13.sh <flow.sh 的路徑>` |
| `skills/git-commit/tests/test_codex_read_mode.sh` | 0.16.0「Codex 讀不讀得到檔」：`prepare` 印的「Codex 讀檔：可以／不可以」在七種環境（Windows 沒設定檔／沒設／設 `[windows] sandbox`／頂層 `windows.sandbox`／值不認得、macOS、Linux）都對，且跟 `guard-codex-diff-embed.js` 對同一環境的判斷一致；可以時印出讀檔指令，`read-lines.js` 讀中文檔輸出 UTF-8、分段與「已讀到最後一行」都對。環境用 `CODEX_HOME`／`GIT_COMMIT_CODEX_PLATFORM` 注入，不讀這台電腦的真設定。另逐份檢查 SKILL.md 三個派工範本（審查 A／B、仲裁）：轉送說明與給 codex 的內容有沒有用標記分開、結論行對不對、等待時間有沒有寫 | `bash skills/git-commit/tests/test_codex_read_mode.sh <flow.sh 的路徑>` |
| `skills/git-commit/tests/test_close_codex_broker.sh` | 0.17.0「審查完關掉 Codex 背景程序」：審完／worktree／仲裁會整組關掉；還有別的審查在跑、不是本流程派的、別的 repo、紀錄對不上都不動（用假的背景程序，不碰真的 Codex） | `bash skills/git-commit/tests/test_close_codex_broker.sh` |
| `skills/git-commit/tests/test_codex_model_sync.sh` | 0.19.0「模型被拿掉時先升級 CLI 再重挑」：用假的 codex／npm 實跑，涵蓋還能用不動、舊版先要求升級、只自動選 sol／terra、額度用完或網路錯誤不換；以及 `codex-model-check.sh` 的離開碼 | `bash skills/git-commit/tests/test_codex_model_sync.sh` |
| `hooks/cases/*.json` | hook 的正反案例（guard-codex-diff-embed 兩種環境共 30 組、check-codex-cwd 13 組），用 harness plugin 的 `hooks/templates/probe-hooks.js` 跑：把它複製到 `hooks/` 的副本旁邊執行 | `node probe-hooks.js guard-codex-diff-embed.js check-codex-cwd.js` |

參數是 `flow.sh` 的路徑；`test_merge_support.sh` 另外從 `flow.sh` 的位置往上找 `hooks/`，所以要測改過的版本時，把整個 plugin 目錄（`hooks/` 與 `skills/`）一起複製。

## 適用情境

- 想把 review 前移、保持 git 歷史乾淨（不留 Fix→Revert 噪音）。
- 單一 git repo，或工作目錄底下多個 git 子目錄的 multi-repo workspace（各自獨立 commit）。
- 需要 Codex 與 code-reviewer 雙軌把關、又不想每次純樣式/文件變更都被審查拖慢。

> 前置：`flow.sh` 走 bash，需可執行 shell；Codex 軌透過 `codex:codex-rescue` subagent，C 軌透過 `code-reviewer` subagent——本 plugin 自帶通用版 `agents/code-reviewer.md`（設計品質 11 條＋通用工程守則＋資安基線，Critical 只留給資安洞／必錯邏輯／破壞架構邊界）；C 軌先叫 `code-reviewer`（專案自訂），not found 再叫 `git-commit:code-reviewer`（本 plugin 通用版）——plugin 的 agent 只能用帶前綴的名字叫到，裸名只解析到專案層。
