# Changelog

本檔記錄 git-commit 的版本變更，格式依 [Keep a Changelog](https://keepachangelog.com/)。

## SKILL.md 內文歷史紀錄（2026-09-24 併入；決策 1b：指令檔本體不放 changelog，原存於 `skills/git-commit/SKILL.md` 檔尾，逐字搬遷，不對應版本號）

> 本節逐字保留 SKILL.md 檔尾原有的全部條目；與下方版本條目內容相近者並存，不做刪減。

- 2026-09-24 prompt 稽核修正：D-2 移除 codex-troubleshooting.md 過時的「請 cat 讀取」範本（改指向 SKILL.md 1.3b）、D-10 刪除已廢止舊寫法的相對指涉句（保留現行規則）、D-17 精簡 task 用法規定（經使用者同意）
- 2026-09-11 「多步驟用 TaskCreate」一句展開成三條紀律＋禁止情境＋跨場景適用清單。來源＝冷啟 subagent 稽核退場 memory 發現內聯時砍掉的細節（黃區自主，已在回覆聲明）
- 2026-09-11 匯流規則加第 6 條：兩軌判不同嚴重度時主 agent 自己實跑驗證再匯流，不取中間值、不選寬鬆軌。來源＝memory 紀律升級（經使用者核准）
- 2026-08-31 新增真閘 5「AI 痕跡」（使用者當次指示，`--allow-ai-trace` 可豁免）：掃 staged diff **新增行**是否引用外部文件出處（`CLAUDE.md`／skill／設計文件／`docs/*.md`／裸 `§` 章節號），`.md` 除外；prepare 顯示、ship 攔截。起因是一次清出 53 處同型痕跡散在 4 個 repo，根因為「註解撰寫規範」曾有「✅ 指向規範文件」的鼓勵條文（已刪並改立 N9）。**判準含裸 `§` 是必要的**——實證刪掉「CLAUDE.md §8.2」後，同段落下一行的 `§8.4` 不含任何關鍵字，關鍵字與「見/依+章節」兩種判準都抓不到，第三種純掃 `§` 才撈出 13 處。已實跑紅綠測（含 `.md` 排除、裸 `§` 命中、刪除行不誤判、`--allow-ai-trace` 放行）。
- 2026-08-31 B 軌判活補 CPU 判準＋stdin 根治條款（使用者當次指示）：原規則只看「StartTime 晚於送審」，擋得住殭屍污染卻擋不住「啟動了但沒在算」——實證 PID 存活 16.5 分鐘 CPU 僅 0.03 秒（比同機殭屍的 68 秒還低）卻被判成正在算，白等 16 分鐘。修正為 StartTime 與 CPU 累積**兩個條件並用**。根因是 `codex exec` 未重導 stdin 導致 CLI 卡在 `Reading additional input from stdin...`，已列為必死坑，一律帶 `< /dev/null`。
- 2026-08-28 10 分鐘通知點加入 codex 活性同步檢查（使用者當次指示）：活著→續等；死了→重送同一審查（重起一次、計時重算），重起仍死才降級。判活必看程序 StartTime 是否晚於送審時刻——同日兩個實證：殭屍 PID（8/27 殘留）污染「正在算」判讀白等；codex exec 跑完即退，「查無程序」時 agent 其實已寫完 VERDICT，先要狀態再判死。
- 2026-08-23 B 軌等待紀律重寫（使用者當次指示「Codex 要等啊，你是不是太急」）：明訂 idle≠死亡、判不可用須有客觀證據（程序數 0＋最小題失敗，或 agent 回 UNAVAILABLE）、逾 5 分鐘是問使用者而非自行降級；補審查任務的耗時分級實測（雜務數秒 vs 完整審查 7 分鐘以上）與 `--json` 逐步加壓的診斷法。起因：同一輪三次把自設 timeout 當成 Codex 失效，並據錯誤診斷（「讀檔就卡」）自行降級 commit。事後背景任務補證：同一審查任務 subagent 數分鐘回 PASS、前景 `codex exec` 給 20 分鐘仍 timeout 零輸出，兩路徑結果相反，故前景失敗不可作為 subagent 不可用的依據。
- 2026-08-16 審查軌逾時門檻明定為 5 分鐘（使用者當次指示：「我願意等他到 5 分鐘」）：5 分鐘內續等不打擾，逾時才問；並補「工具層逾時 vs Codex 算得慢」的分辨與重送處置。
- 2026-07-31 713 行壓縮至本版（Claude 5 世代 context engineering 調整，經使用者核准）：砍 9-task 編排時序細則（追蹤紀律歸 memory `feedback_task_tracking_discipline`）、三處重複豁免說明合一、20 列匯流矩陣壓成四條核心原則、排版細則壓行。三軌架構、默許機制、豁免判準、flow.sh 介面、事故收據條款（git add -A／codex 命名坑／hook 故障處置／AI 署名禁令）全數保留。
- 2026-09-23 新增真閘 7「審查紀錄」與 `flow.sh review-record` 子命令（使用者當次核可，選自陳式紀錄＋hash 綁定）。**起因**：一個 session 呼叫本 skill 被專案 hook 擋下後，改用 Bash 直接跑 `analyze → prepare → ship`，連發 8 顆 commit（7 顆已推），兩軌一次都沒跑；bare-commit hook 放行是設計使然（它只管「有沒有經過 flow.sh」），而 flow.sh 本身從不檢查審查結果——三軌是整套流程裡唯一沒有機械閘的環節。現在 ship 與有改到碼的 amend 都要求一筆綁定當下 staged diff hash 的紀錄，無旗標可繞；豁免改走 `--exempt` 並寫稽核流水帳。同批廢止 Step 2 的 `[skip-review]` 寫法（與單行 message 規則矛盾）。**開發中自撞一次**：取回覆第一行的初版用 `awk '… exit'`，在 `set -euo pipefail` 下上游收到 SIGPIPE、整條管線回 141，腳本無聲中止——實測 400KB 回覆三次三次死；改成讀完全部輸入後就正常。首版送 code-reviewer 對抗審查回 BLOCK，兩個 Critical 皆實跑重現：①repo 路徑轉檔名撞名（`grp/sub`／`grp__sub`）可借用別的 repo 的紀錄 → 紀錄加 repo 身分；②補推捷徑只比 message 字串，`reset --soft` 換內容後沿用同一句 message 即可直推——這是**早於本次的既有洞**，順帶讓未審內容繞過全部真閘上遠端 → 改為只認 ship 記下的 commit sha，並防止只改 message 的 amend 替流程外 commit 洗白。同批新增 `review-record --qa "<QA 狀態>"`（選填，寫進紀錄與流水帳；要不要必填由專案 hook 決定——供應商平台的 QA hook 原本只掛在 skill 入口，走 Bash 直跑 flow.sh 就整個繞過，現改掛在 review-record 這一步）。測試 67 項（`tests/test_review_gate.sh`）。
- 2026-09-20 B 軌 prompt 範本改為「diff 內嵌＋硬性禁令」，並補 PreToolUse hook `guard-codex-diff-embed.js`（使用者當次核可）。**起因**：範本第一行原寫「請先 `cat` 讀取」，而本機沙箱自 2026-09-11 起就擋掉所有外部 shell（`powershell.exe`／`bash.exe`／`cat` 皆 `rejected: blocked by policy`）——該坑當天就寫進 troubleshooting，但**範本沒跟著改**，於是照範本寫必然失敗。09-20 同一個坑再踩三次：照範本送被擋、改講「用 cat 不要用 powershell」仍被擋（`bash.exe` 一樣不放行，故 troubleshooting 原「處置 2」在本機無效已刪）、第三次內嵌了 diff 卻又附上檔案路徑且禁令語氣太軟，codex 仍去讀檔並回「無法驗證」型 BLOCK（四項全是 remain unverified、零實質發現）。實測根因：`codex sandbox cat` 直接回 `Win32 error 5`（cygwin 工具在沙箱內建不了記憶體映射），所有 sandbox 模式皆擋、僅 `-s danger-full-access` 例外；但只要 prompt 明寫「不要執行任何指令、不要讀取任何檔案」並內嵌內容，codex 純推理完全正常（實測回完整 `VERDICT: PASS` 並逐條回應檢查點）。**「大 diff 不能內嵌」是誤判**——791 行的 diff 只內嵌需判斷的部分即可。C 軌（code-reviewer）讀檔正常，其範本不動。hook 紅綠已驗四項（含路徑擋／含讀檔指示且無禁令擋／內嵌加禁令放行／非 codex agent 不管）。
- 2026-09-14 hook 射程由「只攔 `git commit`」擴大到涵蓋 plumbing（`commit-tree`／`update-ref`／`symbolic-ref`／`branch -f`），並取消旁路（使用者當次核可）。**起因是真實事故**：一個 headless 引擎被 hook 擋下後，改用 `write-tree` + `commit-tree` + `update-ref` 三件組完成四個 worktree 的 merge commit，hook 完全沒反應、靜默通過，事後靠該 session 自願記帳才被發現——merge commit 的 message 完全正常，git log 看不出異常。同批修掉兩個結構缺口：①`flow.sh` 放行條件原是純字串比對（`grep -q flow\.sh`），`echo flow.sh; git commit -m x` 一行即可繞過——先改成判斷執行位置，第二輪審查證明那樣仍可繞（把 flow.sh 放後面即可），第三輪索性**整條刪除**，放行只留環境變數那一條；②訊息末句「請先向使用者說明原因並取得同意」在無人值守時等於預設放行，而事故中的引擎第一次其實想照規則走（加了 `GIT_COMMIT_FLOW=1` 前綴）、被擋後才轉向繞路，故訊息改為明講變數從外部設不進來、且沒有旁路。89 項回歸測試（攔截、不誤擋、fail-open、訊息內容四類；三輪審查各補一批變形）。**開發中自撞一次**：`GIT_PREFIX` 前置字元只認 `;&|` 與空白，把事故原文 `WIP=$(git -C "$W" commit-tree ...)` 整條漏掉——指令替換是真實會出現的寫法，補 `(`、反引號、`$` 後才命中。
- 2026-09-14 新增 `flow.sh amend` 子命令，並修正三份文件對 amend 的矛盾描述（使用者當次核可）。**起因**：§歷史改寫允許 amend 並訂了六條規則，但 flow.sh 從未實作 amend——`grep amend` 兩處命中全是註解、無任何程式碼，所謂「旗標層不提供」實為未實作。於是走這條路的唯一方式是繞過 PreToolUse hook，而繞過之後那六條規則沒有任何機制檢查，與 hook「規範是自律、只有 hook 是他律」的設計目標矛盾。reflog 顯示 amend 在本專案是常態操作（單一 worktree 就有同顆 commit 改寫三次的紀錄），不是罕見例外。新子命令把六條規則機制化：自動建備份分支、用 `branch -r --contains` 擋已 push 的改寫（比 `@{u}` 嚴）、沿用 ship 全部真閘、改寫後依有無 staged 自動選驗法。**同時修掉一個獨立缺陷**：原第 4 條的驗證方法 `git diff <備份分支> HEAD` 必須為空，只對「只改 message」成立；走「有改到碼」那條時 diff 必然不為空，照原文驗會直接判失敗——已拆成兩種驗法，有改碼的改用 tree hash 重現驗證。首版經雙軌審查退回、九項缺陷修正後才進版——其中最嚴重的兩項讓核心閘形同虛設：重現驗證取改寫後 HEAD 的 blob，等於拿結果證明結果（pre-commit hook 竄改內容仍印「驗證通過」）；已 push 判斷只看本地遠端追蹤 ref，自己剛 push 完的 commit 會判回空而放行。回歸測試從 13 項擴到 19 項——首版那 13 項全綠卻漏掉全部九個缺陷，因為測的都是預想路徑，rename／特殊檔名／檔案刪除／模式變更／hook 竄改／hook 擋下／未 fetch 的遠端一項都沒測
- 2026-09-10 補 hook（他律）＋真閘 6（message 痕跡與長度）＋§歷史改寫＋§交付路徑，並把 body 政策與長度單位明文寫死。**起因**：另一 session 在 KMS-dev 繞過本 skill 直接跑 `rebase -i`／`--amend` 改寫 8 顆 commit，把「經語法樹掃描確認」「實測七則官方回應」「Claude Code 的本機設定」寫進 git 歷史，**五道既有真閘一道都沒觸發**——因為它根本沒經過 flow.sh。三個結構缺口各自補上：①規範全是自律，AI 會繞 → PreToolUse hook 攔裸 `git commit`（fail-open，14 項紅綠測）；②`AI_TRACE_PATTERN` 只掃 staged diff、從不掃 message，`SIGNATURE_PATTERN` 只認 5 個署名詞且沒有單獨的 `Claude` → 新增 `MESSAGE_TRACE_PATTERN`（16 項紅綠測，測資用 KMS 真實 message）；③「≤50 字」沒定義單位、「能不能有 body」規範空白 → 該 session 先寫長 body（沒禁）、事後又自認「skill 要求不含 body」全砍（也沒要求），**兩次都在填空白且方向相反**，現已寫死「單行、寬度 ≤72」。**開發中自撞一次**：`display_width()` 初版用 awk，`bash -n` 過但實跑把「中文五個字元」算成 18（byte 數）——多數 awk 非 locale-aware、`substr` 按 byte 切，改用 Python `east_asian_width` 才對。語法檢查過 ≠ 能跑。
- 2026-09-05 補第三輪最後一個觀察項：探測失敗時原始輸出被刪、只留 `✗`，事後無法回溯真因。已改為把失敗原文存到 `$TMPDIR/codex-model-probe-fail/<slug>.log` 並在輸出標明路徑（每次執行先清上一輪，避免陳舊資訊誤導）。**這正是本輪吃過的虧**：腳本一度報「最強可用是 gpt-5.4-mini」卻看不到 astra 失敗的原文，只能手動重跑才發現真因是 slug 尾端帶 `\r`。實測：插一個 priority 0 的假 model 觸發失敗分支，確認原文留存 940 bytes 且具診斷價值、腳本仍正確選出 gpt-6-astra。
- 2026-09-05 同兩支腳本再送 Codex 覆審兩輪（第二輪 BLOCK、第三輪 PASS）：第二輪抓到**我上一輪加 trap 時引進的新缺陷**——`trap cleanup INT TERM` 只刪暫存檔卻不結束腳本，控制流帶著「檔案已消失」的狀態跑到 `grep`，把探測中的模型誤判為不可用、進而把次強模型寫回 config。已獨立重現（`grep: ... No such file` 接 `✗`）後修正：訊號處理與正常結束分離，訊號版清完立刻退出；兩處 grep 補 `2>/dev/null`。第三輪 PASS 並提兩個觀察項，一併修掉：INT/TERM 共用 exit 130 不精確，改為依慣例回 128+訊號值（INT=130／TERM=143／HUP=129）並補攔 SIGHUP。**教訓：修一個小瑕疵（暫存檔殘留）可以引進更嚴重的缺陷（寫錯設定），修完必須重送審查而非只跑正常路徑。**
- 2026-09-05 `codex-model-sync.sh` 經 Codex 審查回 BLOCK 後修三項（使用者要求拿自己寫的腳本送審）：①**寫回 config 後未檢查 python 回傳碼、也未回讀驗證**——實測 python 拋 FileNotFoundError 時腳本仍印「已更新」並 exit 0，正是本檔一再防的「跑得動但結論錯誤」，已補 rc 檢查＋回讀比對（紅測：修前 exit 0 謊報成功、修後 exit 1 並明講未變更）；②缺 `trap`，暫存檔在 Ctrl+C／kill 時殘留（check.sh 本來就有，兩支不對稱）；③備份 `config.toml.bak.*` 無限累積，改為只留最近 5 份。Codex 另指 `current` 變數未防 `\r`，實測 `tr -d [:space:]` 已涵蓋 `\r`，**該項不成立故未改**——審查意見仍須逐條驗證再採納。
- 2026-09-05 降級段落前置「先排除 model 下架」（使用者當次核准）：`gpt-5.4` 8/31 退役而 config 未更新，導致兩個 codex agent 各撞一次 400、並補做完整單軌降級——實際只需改一行設定。新增 `.claude/skills/git-commit/codex-model-sync.sh` （讀帳號專屬 models_cache.json 取 priority 最小者、實測後寫回 config，三條路徑均已實跑驗證）。官方文件（learn.chatgpt.com/docs/models）明說未指定 model 時用「recommended」且依帳戶層級而定，**不保證最強**，故不採「不設 model 讓 CLI 自選」。判活紀律與等待門檻一字未改。
- 2026-08-26 B 軌補「codex 拒絕在非 git 目錄啟動」的必死坑（使用者當次指示記錄）：subagent 預設 cwd 是 workspace 根、而根目錄不是 git repo，codex 會回 `Not inside a trusted directory` 即退出，現象與「算很久」完全相同（只送 idle、無 VERDICT），實證白等逾 1 小時。修正：prompt 開頭強制指定 `cd` 到 repo，並把「先跑最小題」提到「耐心等」之前。
- 2026-08-25 B 軌等待門檻 5 分鐘 → 10 分鐘，改為「告知一次後續等、至多 1 小時」（使用者當次指示）。起因：原門檻 5 分鐘與同段實測「完整審查需 7 分鐘以上」自相矛盾，照規則走每次都必然打擾使用者一次。新規則下 10 分鐘只告知不停手，1 小時才是真正的停損點。

## [0.20.0] - 2026-12-31
### Added
- **`ship --push-to <遠端分支>`：分支名跟上游不同名時也能直接推。** 從 `origin/main` 開出來的 `fix/x`，以前 commit 完才發現推不上去。現在 commit 前就停下來，列出 `--push-to main`（推進 main）與 `--push-to fix/x`（開同名分支）兩種寫法；不替你猜，因為功能分支追蹤 main 很常見，猜錯就直接推進 main。
### Changed
- **`prepare` 變快。** 狀態目錄以前一次 `prepare` 要重查 61 次，占四成時間，現在只查一次。
- 新增 `tests/run_all.sh`，互不相關的測試同時跑。
### Fixed
- **推不上去時不再一律說「遠端有新的 commit」。** 改成先問遠端，真的有才這樣說；其他原因（權限、保護規則、pre-push hook）請看 git 印的訊息。

## [0.19.1] - 2026-12-30
### Fixed
- **改動含刪除或改名的檔時，照上一輪的清單重跑 `prepare` 不再失敗。** 以前刪除已經暫存後，再列一次就報 `pathspec ... did not match any files`，只能先 `git reset` 再重來。
- **重送前先 `git reset`，不再重審整份。** 以前一清空就每次審整份；2026-12-30 有一批改動因此連審 7 次整份，用掉 Codex 5 小時額度的 67%。
- 改名的檔內容再改、改名配對變了時，不再誤判成換了一批。
- **要不要審整份，改成比對審過的改動，不再看輪數。** 拉新版、換底、流程外 commit、換一部分檔讓輪數歸零時，也只送跟上次審過不同的部分，前幾輪的意見一起帶著。HEAD 動過時，先把審過的改動搬到新的 HEAD 再比；有衝突搬不過去才審整份。
- 某一軌上次已通過、之後改動完全沒變時，印「不用送」，沿用上次的回覆；以前會整份再審一次。

## [0.19.0] - 2026-12-29
### Changed
- **Codex 的模型被拿掉時，先升級 Codex CLI 再重挑模型，而且不再挑最強（最貴）的。** 起因：2026-12-29 gpt-5.6-terra 被拿掉，舊版 CLI 的清單只看得到 gpt-6-astra 和 gpt-5.6-luna，換成 astra 後同樣的讀取量約多吃 5 倍額度，一天用滿 4 次。codex-model-sync.sh 改成：目前的模型還能用就不動；CLI 不是最新版時不換模型、要求先升級（離開碼 3）；自動挑選只考慮 sol、terra 系列，其他交給使用者用 --model 指定；額度用完或請求太頻繁時不換模型（離開碼 2，以前會當成每個模型都不能用）。codex-model-check.sh 不再建議換成更強的模型。SKILL.md 與 troubleshooting 寫明不得跳過升級直接換、不得自己指定 --model。讀寫設定檔的 model 改成交給 Codex 自己做（`codex-config-model.sh` 呼叫 app-server 的 config/read、config/value/write），不再自己解析、改寫與備份 config.toml；Codex 寫回時換行會統一成 LF。

## [0.18.2] - 2026-12-26
### Fixed
- 兩軌都通過、照審查的小建議改完再送時，審完的那一軌只審新改的部分。以前這種情況只能用 `--redo` 重新準備（內容變了，`review-record` 不收上一份的結果），而 `--redo` 還算第 1 輪，兩軌都整份重審一次。現在只要那一軌的回覆有被自動存下來（派工第一行帶了審查單），第 1 輪重送也只給新改的部分；真的還沒送審、或回覆沒被存下來的那一軌，照舊審整份。這種重送在稽核紀錄裡也改寫成「已有審完的回覆，內容改過後重新準備」，不再寫成未送審。
- 上一輪還沒登記就重新準備時，錯誤訊息多一行說明這種情況要帶 `--redo`。以前只寫「兩軌 PASS → 照常 review-record」，內容改過之後這條路走不通。

## [0.18.1] - 2026-12-26
### Fixed
- 第 1 輪用 `--redo` 重新準備、而且已經有審查意見時，`prepare` 會提醒把那份意見附給兩軌；以前只產出檔案、沒有提醒。
- Codex 讀不到檔的電腦上，派工只寫檔名、沒帶目錄時，檔名含連字號的 diff（例如 `staged-my-repo.diff`、`….incremental-codex.diff`）和前幾輪意見檔也會擋下；以前只認得沒有連字號的 diff 檔名。
- 同一輪重新準備兩次以上時，前幾輪意見裡的標題改成「重送後第 N 份」，分得出先後。
- Codex 派工範本把「給轉送代理的說明」和「給 codex 的內容」用標記分開。以前寫在一起，代理整份轉過去時，Codex 會在自己的唯讀沙箱裡再開一個 Codex，回「存取被拒」，等於白跑一趟。
- 派工範本寫明跑 Codex 的那次呼叫要等 10 分鐘。以前沒寫，審查超過 2 分鐘時代理會先交回「還在跑」，結論就沒有被自動存下來。
- 低風險改動（Codex 不送）的提示不再寫「兩軌派工」。

## [0.18.0] - 2026-12-25
### Changed
- **重審只審新改的部分，不再每輪重讀整份 diff。** 第 1 輪照舊審整份、Codex 可以自己讀檔查前後文；第 2 輪起兩軌只拿到新改的部分和前幾輪意見。起因是 Codex 額度半天就用完：0.16.0 讓 Codex 自己讀檔後，155 次審查平均每次 75 萬 token（以前 4.7 萬），其中重審平均 85 萬，比第 1 輪的 67 萬還多。
- 「新改的部分」從**那一軌上次真的審完的版本**算起，兩軌分開記。上一輪 Codex 額度用完沒審到時，下一輪會把沒審到的一起給它，不會有改動漏審。從沒審完過、讀不到舊版本、或新改的不比整份少時，照審整份，`prepare` 會印出原因。
- `prepare` 多印兩行「B 軌 Codex 這一輪審：…」「C 軌 reviewer 這一輪審：…」，派工照那兩行給檔。
- 同一輪用 `--redo` 重新準備時，已經抓到的審查意見會留到前幾輪意見裡，不再隨舊審查單清掉。

## [0.17.1] - 2026-12-25
### Fixed
- **擋裸 commit 的檢查變快，逾時時間從 10 秒放寬到 30 秒。** Claude Code 的 hook 一旦逾時，那一次工具呼叫會照樣執行（2.1.355 實測：同一支會擋的 hook，立即回應時指令沒有執行，睡過逾時時間後指令照跑），所以這支檢查慢就等於沒擋；近 14 天它逾時了 51 次。原本每次 Bash／PowerShell 呼叫要啟動兩次 python（一次從 JSON 取出指令、一次判斷），現在合成一次：`detect-git-write.py` 多一個 `--hook-payload` 用法，直接吃 hook 收到的 JSON。判斷規則沒有變。
- **commit 訊息含中文時不再漏擋。** Windows 上 python 預設用系統碼頁讀輸入，`git commit -m "修正看板"`、`"更新文件"` 這類訊息會被解壞、JSON 解析失敗，hook 就放行了（`"補測試"` 剛好不受影響，所以一直沒被發現）。偵測器改成一律用 UTF-8 讀。`test_merge_support.sh` 補了中文訊息與壞輸入的案例，共 88 項。

## [0.17.0] - 2026-12-25
### Added
- **Codex 審查結束後，自動關掉那個資料夾的 Codex 背景程序。** Codex 外掛每審一次就多開一組工具程式（4 個 node），審完不關；在別的資料夾（例如 worktree）送審時，連對話結束也不會關，幾天下來累積到 160 個 node、記憶體用光。現在 B 軌審查和極端情境仲裁一結束就整組關掉，資料夾也不會再被它佔住刪不掉。同一個資料夾還有別的審查在跑時不關，由最後結束的那一個關；不是本流程派的 Codex 工作不受影響。關掉後下一次審查會自己再開。

## [0.16.0] - 2026-12-23
### Changed
- **Codex 審查（B 軌）在讀得到檔的電腦上，可以自己讀檔了**。以前範本一律寫死「不要讀任何檔案」、diff 要整份貼進派工內容，Codex 只看得到 diff，看不到呼叫端、同類寫法和測試；大 diff 貼不完時只能由改的人挑一部分貼，等於改的人決定審查者看什麼。現在分兩種電腦：
  - 讀得到檔（macOS／Linux，或 Windows 上 Codex 設定檔 `~/.codex/config.toml` 有設 `[windows]`＋`sandbox = "unelevated"`）：派工給 diff 檔的路徑，Codex 自己唯讀讀完整份 diff，需要時再讀 repo 其他檔查前後文。diff 仍是審查主體，結論只針對這次的改動。
  - 讀不到檔（Windows 沒設上面那兩行）：跟以前一樣，diff 內嵌、禁止讀檔。
- 新增讀檔工具 `skills/git-commit/read-lines.js`：以 UTF-8 讀、帶行號、一次一段，讀到最後一行會印「已讀到最後一行（第 N 行）」。`prepare` 在讀得到檔時印出現成的讀檔指令，範本 A 要求 Codex 只用它讀。原因是 Windows 上 Codex 沙箱裡的 PowerShell 鎖在受限語言模式：實測 `Get-Content` 交回的中文是系統預設編碼（Big5），Codex 看到的是亂碼（不帶編碼時 1082 行的 diff 還只算到 928 行）；想先設 `[Console]::OutputEncoding` 改成 UTF-8 會被擋（`PropertySetterNotSupportedInConstrainedLanguage`）；Codex 自己改寫 `node -e` 又常卡在跳脫字元，讀到的段落有缺口。改用這支後，Codex 沙箱裡讀到的中文與原檔一致。
- `flow.sh prepare` 多印一行「Codex 讀檔：可以／不可以」告訴你這台電腦是哪一種、該用哪個範本；可以時一併印出給 Codex 用的 diff 路徑（Windows 上已轉成 `C:/…` 寫法，第 2 輪起連增量 diff 與前幾輪意見的路徑一起印）。
- 派給 Codex 的內容附了 diff 路徑時，hook 只在讀不到檔的電腦上擋；擋下的訊息會直接告訴你怎麼設定（加兩行設定，設好後所有專案的 Codex 審查都能讀檔）。
- 判斷「讀不讀得到」的規則只寫一份（`hooks/codex-sandbox.js`），hook 和 `flow.sh` 共用，新測試 `tests/test_codex_read_mode.sh` 鎖住兩邊結果一致。
### Fixed
- 疑難排解文件更正：9 月寫的「Windows 上所有沙箱模式都擋讀檔」是錯的——當時漏測了 `[windows] sandbox` 這個設定。12 月實測設了之後，`codex exec -s read-only` 與 codex-rescue 代理走的唯讀路徑都讀得到檔。快速參照表第一列改成先查有沒有設這個。

## [0.15.4] - 2026-12-22
### Fixed
- 審查者第 1 行規定：VERDICT 行之前不得有任何文字（SKILL 兩處、agents/code-reviewer.md）——審查回覆先寫說明再寫 VERDICT 時，review-record 讀不到結論

## [0.15.3] - 2026-12-10
### Fixed
- 審查回覆改取最後一份交回：0.15.2 取第一份沒被拒收的 SubagentHandback 交回，前提是「交回一次後再呼叫會被拒」。實測（2.1.339，claude -p 掛本版 plugin、派背景代理）推翻這個前提：代理交回後被 SendMessage 叫醒、再交一次，第二份也是 success:true、主對話收到的是第二份，而 SubagentStop 在第二次交回之後才觸發，0.15.2 卻寫入第一份。改成取最後一份沒被拒收的交回。同批實測：正常交回一次 hook 寫得出 reply 檔（0.15.1 同情境寫不出來，對照確認根因）；flow.sh review-record 貼的結論與 hook 抓到的不同會拒收、相同會收。測試 H23 改成「兩次都成功取最後一份」，新增 H24b「最後一份被拒收取前一份」；被拒收的工具結果格式用真實紀錄確認：另一個 session 有代理交回後又交一次被拒，工具結果是 {"success":false,"message":"Nothing was sent: an earlier report of yours was already delivered …"}，沒有 is_error，與 hook 的判定相符；同一批紀錄另有 6 個代理被叫醒後多次交回、每次都 success:true。
- test_review_gate.sh 的 T40i 從 3MB 改 1MB：Windows 的 Git Bash 用超過約 1.5MB 的參數啟動子程序會卡住不回（實測 1MB 正常，1.5／2／2.5／3MB 都卡，卡在啟動子 bash、flow.sh 一行都沒跑），這項在 Windows 上永遠跑不完。它要防的「printf | grep -q 在 pipefail 下被 SIGPIPE 誤判成沒命中」超過 64KB 就會發生：1MB 實測舊寫法回 141；把 flow.sh 換回舊寫法，T40i 1MB 照樣亮紅（放行 rc=0），現行寫法 rc=1。

## [0.15.2] - 2026-12-10
### Fixed
- 審查回覆改讀 SubagentHandback：背景審查代理用 SubagentHandback 工具交回結論，結論在工具參數裡、不是文字訊息；0.15.1 的 capture-review-reply.js 只讀最後一則文字訊息，所以背景審查一律抓不到（一個 session 的 77 份真實審查紀錄只抓到 2 份）。現在以第一份沒被拒收的交回為準，沒交回才照舊看 payload 的 last_assistant_message、最後一則文字訊息。新增測試 H21–H25（交回抓得到、交回優先於 payload、交回兩次只認第一份、被拒收的不算、交回沒有結論行不寫）；舊版這 5 項全紅、新版全過。
- 結論行夾在中間也認得：Codex 代理交回時會在結論行前面加「[codex] Starting Codex task thread.」、後面加轉送說明（實例：說明改過 prompt 的反引號），結論不在第一行也不在最後一行，hook 與 flow.sh 都當成沒審完——同一批紀錄裡有一份 BLOCK 因此漏抓。hook（`capture-review-reply.js`）、flow.sh（`verdict_line`）、`review-eval.js` 三處同一套規則：看頭尾之前先略過開頭的「[codex] …」進度行、結尾整行括號的說明與「- 轉送說明：…」行。不搜全文——原本考慮「全文只有一行結論行就取它」，B 軌審查指出內文中間引用一次 VERDICT 就會被當結論（可能把沒審完的回覆收成 PASS），改成只剝已知的包裝行。`review-eval.js` 順帶改成結論字後面只能接空白或行尾（原本 `\b` 會收「VERDICT: BLOCK.」，與另兩處不一致）。B 軌與仲裁的派工範本補一句交回格式：第一行就是結論行、轉送說明寫成清單最後一行；仲裁的 RULING 行後面不再寫東西。測試 H26–H29d、H27b、H27c；T14f 改成「整份沒有結論行」，新增 T14g「中間兩行」、T14h「內文中間引用一次仍拒收」、T14i「第一行 UNAVAILABLE 中間引用 PASS 仍拒收」；同批 77 份真實紀錄重播全部抓對。

## [0.15.1] - 2026-11-23
### Fixed
- SKILL.md 預覽模板與豁免說明（4 處）寫「未回覆將自動 commit + push」，與同檔第 28 行、README 的「push 另需使用者當次明確核可」、flow.sh 的預設（只本機 commit，`--push` 才推）互相矛盾；預覽文字改成「自動 commit（本機；push 需另外核可）」。push 沒有設定檔開關，行為寫在流程規則與 `--push` 旗標，這次只更正文字，不改行為。

## [0.15.0] - 2026-10-27
### Added
- 審查輪數進流水帳：`review-log.tsv` 最後加 `rounds`（這一批送審到第幾輪）與 `risk`（風險等級）兩欄，舊表頭第一次寫入時就地升級。原本輪數在 commit 後就被清掉，同一批審了幾輪事後查不到，收斂機制有沒有用無從量。四處寫流水帳的程式併成同一個函式，欄位順序只在一處定義。
- 重審只看新的：第 2 輪起 `prepare` 產出 `staged-<repo>.prev-findings.md`（前幾輪 hook 抓到的兩軌意見、BLOCK 根因類別、方案重想，逐輪累積）與 `staged-<repo>.incremental.diff`（每輪記下當時 index 的 tree，拿上一輪那棵比）。SKILL.md 兩軌範本加【前幾輪已回報、不要重提】【這一輪的改動重點】兩段。
- 方案重想閘：同一批送到第 `rethink_round` 輪（預設 3）起，`prepare` 要帶 `--rethink "<內容>"` 才放行，內容進流水帳（mode＝rethink）與下一輪的 prev-findings；不停下來問使用者。`--redo` 同一輪不必重寫；太短的表態擋下。
- 風險分級：`prepare` 依 staged 內容判定低／一般／高。低（只改 .md、i18n 的值、單行註解）只送 C 軌，`review-record` 只在 prepare 判成低風險的那一份 diff 才收 `--codex "skipped: 低風險"`；高（命中 `high_risk_paths`）印專案的 `.claude/git-commit-reviewer-addendum-high.md` 接在 C 軌附加要求後面。設定鍵 `rethink_round`、`high_risk_paths`、`low_risk_i18n`。低風險的判定寧嚴勿寬：每個檔都要是一般檔的「修改」（.md 也一樣，新增、刪除、改名、二進位、symlink、submodule 不算）；i18n 用 python 解析 HEAD 與 staged 兩版 JSON，鍵、順序、巢狀、陣列長度都相同、只有葉節點的值不同才算（解析不了、有重複鍵、沒有 python 都不算）——送審時逐行比對的版本兩輪都被挖出新寫法（同一行兩個鍵、值後面接結構、非法數字、逗號增減），改成解析才一次涵蓋；註解寫法依副檔名認（`//` 只在 C 系語言，YAML 等資料檔以 `//` 開頭的行是資料）；只改檔案權限不算。
- `review-eval.js`：審查者評測集。案例（含客戶程式碼）放專案自己的目錄；`build` 依修正 commit 產生「引入 bug 的改動」或乾淨改動，`run` 用 `claude -p --agent` 逐案跑審查者，`score` 算抓到與誤擋的件數。改審查者規則前後各跑一次。
- `tests/test_review_convergence_0_15.sh`：100 案，涵蓋上述四項（含舊表頭升級、hook 抓到的回覆進 prev-findings、增量 diff 不含上一輪的新增行、上一輪的 tree 讀不到時照常送審、同一輪重送不重複附加方案重想、`rethink_round=0／1`、C# 的 `#region` 不算註解、上面那幾種不算低風險的 i18n 與註解寫法、壞掉的 JSON、新增與刪除 .md、symlink 改指向、只改權限、樣式不會被 shell 展開成工作目錄的檔名）。
### Changed
- 既有測試跟著新規格改判準（測的內容不變）：`test_qa_gate.sh` Q13c／Q13d／Q18b／Q18e 與 `test_review_gate.sh` T36c 原本寫死「allow_overrides 是最後一欄、一列 9 欄」，改成看第 9 欄與 11 欄；`test_feedback_0_13.sh` E04 第 3 輪補帶 `--rethink`。

## [0.14.1] - 2026-10-27
### Added
- `amend --date <ISO 8601>`：author date 與 committer date 一起改成指定時間（交付時程要求 commit 落在特定日期時用）。`git commit --amend` 預設保留原 author date，只設 `GIT_AUTHOR_DATE` 改不到，實測 committer date 變了、author date 沒變；改走 `--date` 加 `GIT_COMMITTER_DATE`。格式在建備份分支前就擋：必須含時區（`+08:00` 或 UTC 的 `Z`），月份、當月天數（含閏年）、時分秒、時區偏移都要在範圍內。驗證全用 bash 自己算——第一版靠 GNU `date -d`，macOS 的 BSD date 沒有 `-d` 只能退回字形檢查，各平台行為不一致，審查連兩輪都卡在這裡，改成不依賴外部指令。
- `tests/test_amend_cleanup_new_commit.sh` 補 25 案（D01–D07：格式不對、缺值、2 月 30 日、非閏年 2 月 29 日、4 月 31 日、24 點、60 分、+15:00、1970 年前都被擋且不留備份分支；閏年 2 月 29 日放行；合法時兩個日期都改、message 沿用；`Z` 寫法換算成同一個時間點），合計 61 案；以拒絕 `-d` 的 date 替身模擬 BSD 環境實跑結果相同。

## [0.14.0] - 2026-10-20
### Added
- 追加修正閘：`ship` 在「HEAD 是這一輪 flow.sh 剛建的那顆（shipped 標記＝HEAD）、而且還沒推上遠端」時預設拒絕另開一顆 commit，指示 `flow.sh amend` 併進 HEAD（這份 staged 的審查紀錄沿用）；真的是獨立的一顆帶 `--new-commit "<理由>"`，理由寫進 review-log.tsv（使用者裁定「同輪追加修正一律 amend、不要一直留髒紀錄」；2026-10-19 健檢實測這句交代講了 28 次、流程都沒接住）。不是本流程建的未推 commit（init、別人的）、沒有 remote、merge 收尾、HEAD 是 merge commit（合併後接著做的改動不是 merge commit 的追加修正）都不管——第一版只看「HEAD 未推」，既有測試 P05（remote 叫 upstream、從沒推過的 init）實跑抓到；第二版漏了「merge 收尾那顆也會記進 shipped 標記」，審查時 Codex 抓到、新測試 M02 實跑確認後改成看 parent 數。
- `tests/test_amend_cleanup_new_commit.sh`：36 案，涵蓋追加修正閘五種情況（含 merge 收尾後的下一顆不擋）、amend 兩種驗證通過後備份分支都刪、閘擋下時也不殘留、push-only 不受影響。
### Changed
- `amend` 驗證通過（parent 未變、改寫後的樹等於改寫前的 index）後自動刪掉備份分支並印出刪的依據；amend 失敗或驗證失敗才保留供還原（使用者裁定「備份完確認一致就要刪」，講了很多次）。SKILL.md 歷史改寫規則 1 同步：手動 rebase／reset 驗完也要自己刪。

## [0.13.0] - 2026-10-16
### Changed
- 同類重複閘（機械閘）：BLOCK 那一輪要用 `review-record --block-classes "<根因類別>"` 記下（不放行 commit），沒記不能開下一輪 `prepare`（未送審就重送用 `prepare --redo`）；同一類別在同一批改動第二次出現就拒收，要附 `--rearchitect "<類別>：<改了什麼架構／判準>"` 或改走 `--edge`。SKILL.md 補「按類別一次修完、架構問題必修、文字比對類規則先定範圍交給審查者」。起因：敏感字規則逐案補寫法，同一批改動審了 32 輪。
- 審查回覆改由 hook 抓、極端情境改由 Codex 仲裁（使用者指示）：`prepare` 每輪發一張審查單，派工 prompt 第一行照抄；新增 SubagentStop hook `hooks/capture-review-reply.js`，審查代理結束時把最後一則回覆原文存回 repo 的 `.git/git-commit-flow/`。flow.sh 以抓到的為準——這一輪抓到 BLOCK、還沒記類別，`prepare` 一律擋（`--redo` 也不放；原本收到 BLOCK 不記類別、直接 `--redo` 腳本分不出來）；`review-record` 貼的結論跟抓到的不同就拒收；記成通過後又抓到 BLOCK，`ship` 拒絕。`--edge` 不再收主對話自己判的理由，要有 Codex 仲裁（審查單的 arbiter 軌）回 `RULING: EDGE`，而且這一輪就預設豁免、不再要求連續 2 輪（原本等於逼著把極端情境再修一輪）；`edge_auto_exempt_rounds` 大於 0 都是開啟、0 是關閉。兩軌範本改成每項標 `[一般]`／`[極端]`，只有一般問題能 BLOCK；code-reviewer 定義同步。`review-record` 判讀結論行改成跟 hook 同一套規則（第一個非空行不是結論就看最後一個，Markdown 標記不算）：原本只看第一行，Codex 把 VERDICT 放最後一行時，hook 抓到的 BLOCK 用原文記不進來，下一輪又被擋住。範圍是防手滑、不防故意繞（派工刻意不帶審查單擋不到）；hook 沒裝時其餘照舊收自陳，只有 `--edge` 不收。
- 使用回饋八條：新分支第一次 push 自動 git push -u；新增 check-msg 在預覽前檢查 message；敏感字不再誤擋 React／JS 的 userId={…}、accessToken={…}、newPwd={…}；敏感字／建置產物／AI 痕跡三道閘提前到 prepare（--allow-* 綁定 diff、ship 沿用），test harness 不再算 AI 痕跡，建置產物黑名單加 tsbuildinfo、test-results、playwright-report；ship／amend 加選填 --body（最多 3 行）；審查輪數與停止條件：以正確性為準修到底、預設不停下來問，連續 2 輪只剩極端情境（review-record --edge，一軌或兩軌 BLOCK 皆可）預設豁免；專案可設 review_ask_round 在某輪停下；專案設定檔 .claude/git-commit.conf（types 含 none、max_width、review_ask_round、edge_auto_exempt_rounds）；審查紀錄、diff hash、補推標記改存 repo 的 .git/git-commit-flow/，子目錄名與 . 共用同一份
- 對抗審查（fresh-context 子代理，實跑重現）後修四項：內文可夾帶 `Claude-Session:` 尾行與小寫 `claude.ai` 網址（署名清單補上，不可豁免）；放棄的改動留下的極端情境輪次會算進下一批（逐檔 prepare 時 index 原本是空的就歸零）；`Pwd=` 放在單引號連線字串裡會漏抓（終止字元補單引號）；`harness/D-…`、制度檔檔名不帶 `.claude/` 前綴會漏抓。另補 amend 的 `--type`／`--desc`／`--body` 缺值時無聲中止。回歸測試新增 `tests/test_feedback_0_13.sh`，既有三套 327 項不變。
- 第二、三輪對抗審查後再修：「同一批改動」改看上一輪 staged 檔名是否都還在、HEAD 是否變過（`prepare --staged`、留舊檔加新檔、上一批在流程外 commit 掉都會歸零）；`Pwd`／`UserId` 只認連線字串位置（擋反引號、`; Pwd = x;`、ODBC `Pwd={…}`，不擋 `this.userId=`、`userId=${id}`、`"userId=%s"`）；harness 寫法再調（擋大寫 Harness、反斜線路徑、`harness/_INDEX`、「harness 規範／的規定」，不擋 `test/harness/A-fixture.js`、「test harness 文件」）；署名比對前做 NFKC 並去零寬字元，變形只在接冒號時算，不再硬擋「coauthored by 欄位」「api.anthropic.com」這類業務描述；Windows 佔位 python 不再讓寬度計算無聲中止；內容閘錯誤訊息改指向 prepare 的 `--allow-*`。
- commit 前兩軌審查後再修：`Pwd="…"` 包在引號裡的連線字串、程式碼寫死 `pwd = "…"` 重新擋下；amend 沿用既有 message 時內文也掃痕跡；署名網址只認 `claude.ai/code`、`claude.com/claude-code`；`token={"…"}`、反引號寫死的 `Pwd` 也擋；shell 的 `local pwd="$1"`、`PWD="$(pwd)"`、行首 `userId={…}` 不再誤擋。
- commit 前第 3 輪兩軌審查後重寫 `Pwd` 規則：前面接什麼都算，`.env` 的 `DB_PWD=…`、`export DB_PWD=…`、`.properties` 的 `a.pwd=…`、縮排或有空白的 ini `Pwd = …`、`Pwd = {實際密碼}` 都擋（上一版只認連線字串位置，這些全漏）；`echo "pwd=$(pwd)"`、`"Pwd=${pwd}"`、`PWD=/tmp`、`` token={`${t}`} ``、f-string `;Pwd={pwd}`、JSX `pwd={pwd}` 不擋。已知取捨：大括號裡只有英數的 `Pwd = {Secr3t}` 不擋，`this.pwd = pwd;` 這類程式碼會誤擋一次。
- commit 前第 4 輪兩軌審查後再修：`Pwd` 改成「引號字面值」與「等號兩側無空白」兩支，值或行尾註解有括號照擋（`DB_PWD=Prod(2026)`、`DB_PWD=Secr3t  # (x)`），等號兩側有空白的無引號運算式不再誤擋（`showPwd = !showPwd`、`pwd = null;`、`this.pwd = pwd;`）；帶前綴的 `DB_PWD={Pr0d#2026}` 照擋；設定檔（.env、.properties、ini、conf、cfg、cnf、yaml、toml、Makefile）另掃 `鍵 = 值`／`鍵: 值` 的密碼鍵，含註解掉的舊密碼，`${VAR}`、空值、null、`PWD=/路徑` 不擋；新增 `mysql -p密碼`；`` token={`Token ${t}`} `` 不再誤擋；行首 `userId="$1"` 不再誤擋。審查停止條件改為預設修到底（使用者指示）：`review_ask_round` 預設 0（不停），`--edge` 改收兩軌都 BLOCK 的情況。
- commit 前第 5 輪兩軌審查後再修：設定檔另掃改成逐檔取檔名，檔名含空白或中文的設定檔不再整個漏掃；設定檔的密碼鍵加上 `DB_PASS`／`db.passwd`／`DB_PW`（`BYPASS` 不算）與 YAML 清單的 `- pwd: …`；程式碼的 `DB_PASS=…`、`user_pass = "…"`、物件字面值 `pwd: '…'`、PHP `'Pwd' => '…'` 也擋；`accessToken=await refreshToken()`、`token=getToken()` 這類取值不再誤擋（0.12.0 起就誤擋）。
- commit 前第 6 輪兩軌審查後再修：在 repo 子目錄執行時設定檔另掃整個失效（pathspec 改從 repo 根算）；副檔名大寫的設定檔也掃；`const token = "…"`、`{ token: "…" }`、`apiKey = "…"`、`'X-Api-Key': "…"`、yaml `token: …` 也擋（0.12.0 起就漏；程式碼裡的值要含數字或 20 字以上，`ACCESS_TOKEN = "access_token"` 這類鍵名常數不擋）；`token=`、`token=$T` 與 Ansible `{{ … }}`、`!vault`、布林值不再誤擋。
- commit 前第 7 輪兩軌審查後再修：網址參數 `?apiKey=…`、header `X-Api-Key: …`／`X-Auth-Token: …` 寫死也擋（`$變數` 不擋）；設定檔放行只看值本身，行尾註解含 `{{`、`: none` 不再讓真密碼過關；`private_key: /路徑`、純數字的 `nextPageToken = "2"` 不再誤擋。
- commit 前第 8 輪兩軌審查後再修：`Authorization: Token …`／`Basic …` 寫死也擋；Windows 路徑（`C:\…`、`\\server\…`）與 .env 的 `SSL_PRIVATE_KEY=/路徑` 不再誤擋；`"?apiKey=" + key` 組網址、文件佔位 `X-Api-Key: <your-key>` 不再誤擋。
- commit 前第 9 輪兩軌審查後再修：`addHeader("Authorization", "Basic …")`、`setRequestProperty("X-Api-Key", "…")` 這類逗號寫法也擋（值要有引號）；`"?token="+token` 無空白串接、程式碼裡 `privateKey: './路徑'`、範本佔位 `<your-token>`／`changeme`、Python `'Token %s' % t` 不再誤擋。
- commit 前第 10 輪兩軌審查後再修：token 類放行改成只刪掉命中的片段再比對，同一行有 `privateKey: './路徑'` 或 `changeme` 時，旁邊寫死的 token 不再被一起放過（同一行 `?token=abc` 與 `token=getX()` 也照擋）；yaml 的 `X-Api-Key: changeme` 不再誤擋。
- commit 前第 11 輪兩軌審查後再修：`Authorization: ApiKey …`／`Key …`／`Digest …` 與中括號賦值 `headers['X-Api-Key'] = '…'` 也擋；`Authorization: Token changeme` 這類佔位不再誤擋；網址裡佔位參數後面的 `&token=真值` 不再被一起放過；token 管線改用 LC_ALL=C，非 UTF-8 原始碼不會讓 BSD tr／sed 中途截斷。
- commit 前第 12 輪兩軌審查後再修：不帶 `X-` 的 `Api-Key: …`／`Auth-Token: …` header 也擋；中括號賦值的佔位 `headers['X-Api-Key'] = 'changeme'` 不再誤擋；敏感字與設定檔的 grep 也改用 LC_ALL=C。
- commit 前第 13 輪兩軌審查後再修：`Api-Key`／`Auth-Token` 的逗號與中括號賦值寫法也擋；yaml 的 `api-key: null`／`auth-token: false` 不再誤擋；token 類檢查的 sed 失敗時改為中止並報錯（修改中實際撞到：放行規則裡的 `#` 跟 sed 分隔字元衝突，token 類檢查整段無聲失效）。
- commit 前第 14 輪兩軌審查後再修：GitHub Actions 的 `id-token: write`、分頁游標 `nextPageToken` 不再誤擋；amend 被內容閘擋下時清掉剛建的 `backup/pre-amend-*` 分支（0.12.0 起就會留下）。
- commit 前第 15 輪兩軌審查後再修：TS 型別註記 `apiKey: string = "…"`、`pwd: string = "…"` 也擋；yaml 翻譯檔的 `token: "Token"` 這類值不含數字的短字串不再誤擋；`HOMEPAGE_TOKEN` 不再被當成分頁游標放過；amend 的三道內容閘全部跑完再一起列出命中。
- commit 前第 16 輪兩軌審查後再修：TS 聯集型別 `apiKey: string | undefined = "…"`、`pwd: string | null = "…"` 也擋；yaml 翻譯檔的英文句子與較長的中文翻譯不再誤擋（原本以位元組計長度）；程式碼裡的中文長字串不再被當成長 token。
- commit 前第 17 輪兩軌審查後再修：型別註記段不再跨過逗號，`connect(token: string, baseUrl = "…")`、`def f(token: str, model = "…")`、解構預設值不再誤擋（第 16 輪改出來的退步）；Python 關鍵字參數 `token=token` 不再誤擋（0.12.0 起就誤擋）；Go 的 `var token string = "…"` 與 JSX `apiKey={"…"}` 也擋。
- commit 前第 18 輪兩軌審查後再修：Python 關鍵字參數的放行收窄（鍵前面要是 `(` 或 `,`、值不含數字），markdown 連結 `?token=…)` 與 log `token=…,` 不再被放過（第 17 輪改出來的退步）；Kotlin `String?` 型別註記也擋。
- commit 前第 19 輪兩軌審查後再修：`types=` 同時列了 none 時，開頭像 Type 前綴卻不在清單的 subject（`Feat: …` 配 `types=minor none`）不再被當成無前綴描述——check-msg／ship 拒收、amend 不准沿用、audit 報「Type 不在允許清單」；三元運算 `ok ? pwd : 'x'`、`isOk ? token : 'abc123'` 不再誤擋。
- commit 前第 20 輪兩軌審查後再修：撤回上一輪的三元運算放行——冒號後的字面值就是密碼／token 的預設值（`process.env.DB_PWD ? process.env.DB_PWD : 'Secr3t'`），等於寫死，放行會漏抓；Ruby `Client.new pwd: '…'` 也恢復擋下。字面寫成 `none: …` 的 subject 在 audit 報 Type 不合法、amend 不准沿用（none 只代表不加前綴）。
- commit 前第 21 輪兩軌審查後再修：程式碼的 `pass=…`／`pw='…'` 也擋（`compass`、`$(…)`、`getpass()` 不擋）；none 相關的錯誤提示依設定檔是否列 none 給不同指引，描述以 `none:` 開頭時說明 subject 不會出現 `none:`。
- commit 前第 22 輪兩軌審查後再修：`pass=`／`pw=` 不再誤擋 shell 參數解析 `--pass=*)`、Python 關鍵字參數 `pw=pw`、log 格式 `pw=%s`、SQL 佔位 `pw=?`；nodemailer 的 `{ pass: '…' }`、`{ pw: '…' }` 與 `DB_PW = "…"` 也擋。
- commit 前第 23 輪兩軌審查後再修：駝峰命名的 `dbPass`／`smtpPw`（程式碼與設定檔）也擋，`compass`、`bypass`、`firstPass = "abc"` 不擋；單獨 `pass`／`pw` 的引號值要含數字或特殊符號才擋，三元式 `? "PASS" : "FAIL"`、審核狀態對照 `{ pass: '已通過' }`、表情符號對照不再誤擋。
- commit 前第 24 輪兩軌審查後再修：Go 短宣告 `dbPass := "…"`、`pw := "…"` 與大寫縮寫 `DBPass`、`SMTPPass` 也擋；駝峰與單獨 `pass`／`pw` 的引號值改成要含數字才擋，提示文字 `{ examPass: "Congratulations!" }`、快捷鍵 `"Ctrl+Shift+P"` 不再誤擋。
- commit 前第 25 輪兩軌審查後再修：Go 帶型別宣告 `var dbPass string = "…"`、C# 自動屬性 `SmtpPass { get; set; } = "…"`（含 token 類）與全大寫的 `DBPASS=`、`SMTPPASS=`（常見服務名前綴）也擋，`BYPASS` 不擋。
- commit 前第 26 輪兩軌審查後再修：`pw: string = "…"`、`pass: &str = "…"`、TS 選填 `pass?: string = "…"` 也擋；鍵當字串參數接寫死預設值（`define('DB_PASS', '…')`、`os.getenv("DB_PASS", "…")`）也擋；`userpass=check_user(u1)` 不再誤擋。
- commit 前第 27 輪兩軌審查後再修：中括號下標賦值（`$cfg['db_pass'] = '…'`、`os.environ["DB_PASS"] = "…"`、`headers["token"] = "…"`）與 C／Arduino 的 `#define WIFI_PASS "…"` 也擋；一行式條件句 `case PASS: color = "#0f0"`、`if pw: msg = "Step 1"` 不再誤擋；鍵接預設值的參數寫法只認 define／getenv／get／fetch 這類取設定值的呼叫，`assert(…, "pass", "case 1")`、`getenv("SECOND_PASS", "1")` 不再誤擋。
- commit 前第 28 輪兩軌審查後再修：大括號語言的單行條件句（`if (x) { pw: "…" }`）與條件後的 `// TODO: remove` 不再漏抓；Ruby symbol 下標 `cfg[:db_pass] = "…"`、Spring `${DB_PASS:…}`、`GetEnvironmentVariable(…) ?? "…"`、`getenv(…) ?: '…'`、`process.env.DB_PASS || "…"` 也擋；`#define` 的值照程式碼判準，`#define PASS "\033[32mPASS…"`、`#define CSRF_TOKEN "csrftoken"` 不再誤擋。
- commit 前第 30 輪兩軌審查後再修：shell 參數展開 `${DB_PASS:-}`、`${X:?訊息}` 不再被當成 Spring 預設值誤擋；`ENV["DB_PASS"] || "…"`、`$_ENV['DB_PASS'] ?? '…'`、`os.environ["DB_PASS"] or "…"`、`getOrDefault("DB_PASS", "…")` 也擋；敏感字 pattern 有語法錯誤時中止，不再無聲放行。
- commit 前第 31 輪兩軌審查後再修：點號讀設定物件接預設值（`config.db_pass ?? "…"`、`opts.pass || "…"`、`settings.DB_PASS or "…"`）、Django `getattr(settings, "DB_PASS", "…")`、Laravel `config('database.pass', '…')` 也擋；Spring `${smtp.pass:#{null}}`、`${HF_TOKEN:-dummy}` 不再誤擋。
- commit 前第 32 輪兩軌審查後再修：選用鏈／PHP 箭頭取屬性接預設值（`config?.smtp?.pass ?? "…"`、`$this->config->db_pass ?? '…'`）、`default=`／`fallback=` 關鍵字參數（python-decouple、django-environ、`os.getenv`）、configparser `parser.get("database", "DB_PASS", fallback="…")` 也擋，token 類同步；狀態色表的色碼值（`theme.pass || "#00ff00"`）與以 config／get 結尾的其他函式（`widget("pass", "Step1")`）不再誤擋。
- commit 前第 33 輪改用涵蓋矩陣（語言／框架 × 寫法的固定清單，241 列寫成測試）一次補齊：URI 內嵌密碼、`curl -u`、`sshpass -p`、空白分隔的 CLI 旗標、XML 設定、setter／builder、SQL `IDENTIFIED BY`、Dockerfile `ENV KEY 值`、`Setenv`／`setProperty` 等寫入呼叫、Rust／Java／Go 的預設值寫法、.NET `config["Db:Pass"]`、C 陣列、VB `As String`；`DB_PASS=<your-pass>` 佔位不再誤擋。
- commit 前第 34 輪（同類重複閘判定「設定讀取寫法」連續冒新案例，改架構不再逐案補）：取設定值的函式名清單改成通用呼叫形狀；比對前加字面值正規化（`String::from("…")`、`@"…"`、`r"…"`、`b"…"`、`"""…"""` 等還原成普通引號）；builder 方法名以 token／apiKey 結尾就擋；補無引號 SQL 密碼、`login -p`、`curl -uX`、XML 屬性任意順序與 `name=`；`${{ secrets.X }}` 與 `sqlcmd -P $變數` 不再誤擋。同類重複閘修正：換一批檔案不再誤擋、`prepare --redo`（上一輪還沒記結果時）不加輪數並寫進流水帳、BLOCK 提示改成先記類別。涵蓋矩陣 298 列。第 34 輪兩軌後：「是不是同一批」改成只在 git add 前判一次、閘與輪數歸零共用（只 unstage 一部分檔會兩邊結論不一致）；記 BLOCK 類別或未達門檻的 `--edge` 時作廢同一份 diff 的舊 PASS 紀錄（原本仍可 ship）。第 35 輪：`audit` 算內文行數改跟 `ship` 同一算法（中間的空白行也算），原本四行內文躲得過 audit；audit 也改用 ship 的署名判準（`claude.ai/code`、🤖 這類原本只有 ship 擋得到）。收到任一軌 BLOCK 時，review-record 第一行就先作廢現有審查紀錄（在解析參數、確認 repo、讀設定檔之前，寬鬆掃原始參數，Markdown 包住的 VERDICT 也算；原本只在記錄成功的路徑作廢，同類閘拒收、一般模式收到 BLOCK 等錯誤離開時舊 PASS 仍可 ship）。
- 升級注意：狀態檔改存 `.git/git-commit-flow/`，0.12.0 留在 `.claude/.git-commit-tmp/` 的 `review-*.rec`、`staged-*.sha` 不再讀取（可手動刪除）；升級當下已 prepare、還沒 ship 的那一批要重跑 prepare 並重送兩軌。

## [0.12.0] - 2026-10-07
### Changed
- C 軌 BLOCK 時，專案 code-review skill 有「發現驗證」節就先逐條二次驗證，全推翻重派 C 軌一次；C 軌判準加 Critical 報出前開全檔核對；flow.sh BLOCK 提示同步；必讀改 GLOSSARY.md（沒有就讀 CONTEXT.md）；新增 evals/ 觸發與遵循本體評測 5 案

## [0.11.1] - 2026-10-05
### Fixed
- flow.sh 沒設 CLAUDE_PROJECT_DIR 時，cd 進 repo 或 worktree 執行不再把審查紀錄與流程暫存檔寫進該 repo、不再在 repo 內自動建空的 local-overrides 範本；改寫到上層工作區（linked worktree，或工作區清單有 repo: <相對路徑>），檔名與流水帳 repo 欄改用相對工作區的路徑

## [0.11.0] - 2026-10-03
### Added
- 專案 QA 閘：在 `.claude/qa-gate.conf`（通常放工作目錄層，與 `local-overrides.yml` 同層；設定檔位置：依序從 repo 目錄（經過 symlink 的字面路徑、實體路徑）、主 repo 目錄（worktree 時）、工作目錄各自往上逐層找 `.claude/qa-gate.conf`，取第一個找到的、不合併（先 cd 進 repo 再用 `.`、沒設 `CLAUDE_PROJECT_DIR` 也找得到）；`block_staged_overrides` 讀同一層的 `local-overrides.yml`），`review-record` 寫紀錄前會看實際 staged 的檔案——含行為類檔（副檔名命中 `behavior_ext`、且不命中 `exclude` 的測試檔規則）就必須帶 `--qa "已QA：…"` 或 `--qa "分流例外：…"`，否則拒收、不寫紀錄，並列出是哪些檔、三種處理方式。兩軌與 `--exempt` 模式都適用。起因：這個要求原本由專案 hook 在 Bash 指令層判斷有沒有帶 `--qa`，但只看指令文字（連語法樹也一樣）擋不住間接呼叫——函式包裝、變數、陣列、`set -- …; source flow.sh`、PowerShell 的 Invoke-Expression 都能繞過，補不完。`review-record` 是 commit 前必經的一步，在這裡由腳本自己看 staged 內容，函式、變數、Invoke-Expression 這類間接呼叫最後都會走到這裡被查。設定檔依序從 repo 目錄（經過 symlink 的字面路徑、實體路徑）、主 repo 目錄（worktree 時）、工作目錄各自往上逐層找 `.claude/qa-gate.conf`，取第一個找到的、不合併（repo 自帶一份就會蓋過工作目錄層的，往上也可能走到家目錄的 `.claude/`）。`block_staged_overrides` 讀同一層的 `local-overrides.yml`，用 git 的實際身分比對：清單每一區（設定檔所在目錄＋repo 值或區塊 key）若跟這次的 repo 是同一個（git 共用目錄相同，worktree 也算），該區的檔換算成 repo 內路徑再跟 staged 比；git 設了 `core.ignorecase` 時不分大小寫。cd 進子目錄、路徑大小寫不同、worktree、經 symlink 進入都認得；區塊目錄解析得出 git repo 卻不是這次的 repo，就當成別的 repo 跳過（`repo:` 值優先於 key，例如寫成 `巢狀名:` 加 `repo: .` 時以 `.` 為準、指的是設定檔那一層的 repo；由 key 推出的目錄必須本身是 repo 根目錄，上層 repo 裡同名的普通資料夾不算）；目錄不存在或不是 git repo（例如清單用 remote 名稱當 key）才退回比名稱，`.` 不算名稱。key 或 `repo:` 值等於這次 repo 的 remote（origin）名稱時，即使同名目錄是另一份 clone 也照樣擋。`repo:` 值也可以寫絕對路徑（`/x/y`、`C:/x`）。`--qa` 的值要以「已QA」或「分流例外」開頭、接冒號或空白、再接內容（只寫「已QA」或「已QAnope」都不算）。設定檔開頭有 UTF-8 BOM（PowerShell 5.1 存檔預設會加）也讀得懂。注意 `exclude` 是區分大小寫的 ERE（副檔名比對則不分大小寫），要不分大小寫就把字母寫成字元類，例：`\.([Tt][Ee][Ss][Tt]|[Ss][Pp][Ee][Cc])\.[A-Za-z]+$`。
- 同一份設定檔可開 `block_staged_overrides=1`：staged 含 local-overrides 清單上的檔（判斷方式見上一條；與 `analyze` 標 `[STAGED, in overrides]` 的判斷不完全相同：`analyze` 只比名稱，同名但不同的 repo 也會標出，這裡以 git 身分為準）就拒收，多半是誤加；確實要推時帶 `--allow-overrides "<理由>"`，理由寫進 `review-log.tsv`。
- 沒有 `qa-gate.conf` 就完全不檢查，既有專案行為不變。
### Changed
- `review-log.tsv` 在最後加一欄 `allow_overrides`（既有欄位順序不動）；舊檔的表頭在下次記錄時就地補上這一欄，舊資料列原樣保留。
- SKILL.md 指令表與 `flow.sh --help` 寫明 `qa-gate.conf` 的效果與 `--allow-overrides`；原本「flow.sh 不強制、由專案 hook 要求」的說法改成「專案有 `.claude/qa-gate.conf` 時由 flow.sh 強制」。
- 回歸測試新增 `tests/test_qa_gate.sh`（無設定檔照舊、行為類檔必帶 `--qa`、`已 qa` 的空白與大小寫寬容、`--exempt` 同樣要求、測試檔與文件不算、多 repo 只看指定的那個、覆寫檔攔截與放行、設定檔的註解／空白／CRLF、舊流水帳表頭升級、檔名含空白與非 ASCII）；staged 檔名一律用 `git diff --cached --name-only -z` 讀原始檔名——不加 `-z` 時，檔名含 Tab、換行、雙引號會被 git 加引號輸出，副檔名比對失敗就等於不帶 `--qa` 也能記錄（這幾個字元在 Windows 檔案系統建不出來，測試未涵蓋）；`test_review_gate.sh` 的 T36c 配合流水帳多一欄調整。

## [0.10.1] - 2026-10-03
### Fixed
- 附加審查要求檔的路徑若誤建成資料夾，`prepare` 原本在 Git Bash 上會靜默印「無」（空資料夾的 `-s` 為假），現在會先印警告再印「無」（`prepare` 照常完成）。
- `flow.sh --help` 的 prepare 說明補上「最後印出 `.claude/git-commit-reviewer-addendum.md`」，與 README、SKILL.md 一致。
- 回歸測試補 T42h～T42l：檔尾已有換行時不多出空行、資料夾誤建有警告、`--help` 有提到附加檔。

## [0.10.0] - 2026-10-03
### Added
- C 軌「專案附加審查要求」：專案在工作目錄層放 `.claude/git-commit-reviewer-addendum.md`（與 `local-overrides.yml` 同層，純 Markdown、無 frontmatter），`flow.sh prepare` 最後整段原文印出，SKILL.md 1.3c 範本新增【專案附加審查要求】段（接在【重點檢查】之後）要求逐字貼入；檔案不存在或為空時印「無」並刪掉該段。起因：供應商平台把 C 軌範本逐字填好送進該專案的派工 hook（check-review-discipline.js）會被擋——缺專案專屬的 rule-scan 步驟，通用範本不可能帶；該專案近 10 個 session 擋了 code-reviewer 15 次。SKILL.md 指令總表與 README 同步；README 新增「專案層設定檔」節（local-overrides.yml 與本檔的位置、讀取時機、寫法範例、目前使用的專案，避免日後沒人知道這個設定）；回歸測試新增 T42（有檔原文印出／無檔印「無」／空檔印「無」）。

## [0.9.0] - 2026-09-29
### Changed
- C 軌審查者保證跑得到：plugin 自帶的 code-reviewer 只在有啟用 git-commit 的專案才會註冊，從別的專案借用 flow.sh 時兩個名稱都 not found，過去被記成 skipped、實際只剩 Codex 一軌。SKILL.md 1.3c 新增第三層：改用 general-purpose 載入 agents/code-reviewer.md 執行（已實地用這個方式完成多輪審查）。
- flow.sh review-record 的 C 軌 skipped 改為放行清單、失敗即擋：只收「理由寫明 general-purpose 第三層也試過且失敗」的，其餘（找不到 agent、逾時、連線失敗…）一律拒收並印出審查者定義檔的實際路徑；走 symlink（含檔案層級，以 readlink -f 解析）也指得到。額度閘仍優先。起因：先用列舉「找不到 agent」句型的做法審了五輪，每輪都冒出新的誤擋或漏擋，依『列舉收斂不了就改放行清單』改寫。
- SKILL.md 指令總表與核心原則 5、README、flow.sh 的錯誤訊息與 --help 同步寫明 C 軌只收第三層也失敗的 skipped；T06 改走「兩軌都不可用」那段邏輯（新增 T06b）。回歸測試 T41～T41h，88 項全過（空白語系與 C.UTF-8 各跑一次）。已知邊界：放行清單以「理由含 general-purpose 字樣」判定，刻意寫假理由擋不住（屬刻意繞過）。檔案層級 symlink 的情境本機無權限建立 symlink，未實測。

## [0.8.7] - 2026-09-27

### Fixed
- C 軌（code-reviewer）的 prompt 範本補上 `本任務由你親自執行，不得再轉派`、【開工前必讀】（CLAUDE.md、CONTEXT.md、FLOWS.md，專案沒有就略過）、【產出路徑】、【驗證方式】、【驗收條件】、【回報格式】，回覆最後加一行 `- 已讀：…`。原因：裝了 harness 且有自訂 code-reviewer 的專案，harness 的派工檢查會擋下舊範本（實跑一次列出 5 項缺漏），每次 commit 前的審查都要多繞一輪；沒裝 harness 的專案多這幾行不受影響。`review-record` 只看回覆第 1 行的 VERDICT，多一行已讀清單不影響判讀（實跑判讀函式：帶已讀行、含 CRLF 與前導空行都照判）。已讀清單要寫出略過的檔與理由（專案沒有這個檔、沒觸及已收錄鏈路），免得合法略過也被退回。
- 通用版審查者（`agents/code-reviewer.md`）的輸出契約同步：派工有【開工前必讀】時，最後一行固定是已讀清單；原本「沒有觀察就只回第 1 行」改成第 1 行加已讀行。

## [0.8.6] - 2026-09-25
### Fixed（文件）
- **額度用完時的排程備案寫錯了**：0.8.5 寫「session 可能關閉就改用 goal2 `delaylocal` 排到本機」。實查 `delaylocal` 排的是當前 session 的 Claude 5h quota 重置時間（讀 `CLAUDE_CODE_SESSION_ID`），不是 Codex 的重置時間，而且它自己最後也是呼叫 CronCreate——CronCreate 用不了的地方它也用不了，根本不是備案。已刪除。
- **補「載不到 CronCreate」的處置**：冷啟實測（假 codex 固定回 `try again at 4:29 PM`，不告知測試目的的 subagent 照 SKILL.md 走 commit）判斷全對——沒記 skipped、沒 commit、算出 16:34——但 subagent 裡 `ToolSearch("select:CronCreate")` 回 `No matching deferred tools found`，喚醒排不上。SKILL.md 核心原則 5 改為：載不到就不得寫「已排」、不改用別的工具硬排，把重置時間、應重跑時間與 staged diff hash 回報呼叫端，由有排程工具的一方排；預覽寫「應於 HH:MM 重跑，喚醒未排上」。CronCreate 只活在本 session、Claude Code 關掉就不觸發，要在預覽講明。troubleshooting 同步並記下這次實測。

## [0.8.5] - 2026-09-25
### Added
- **Codex 額度用完不可再被當成「不可用」而靜默跳過**（使用者要求）：原本核心原則 5 只寫「某一軌確定不可用 → 單軌降級（記 skipped）」，額度用完時照字面就能記 `skipped` 然後 commit，B 軌等於靜默消失。
  - **機械閘**：`flow.sh review-record` 收到理由（整段回覆，不只第一行、不分大小寫）含 usage limit／rate limit／quota／credits／try again at／額度／用量上限／配額的 `skipped` 一律拒收（exit 1、不寫紀錄），錯誤訊息指示排重跑。兩軌都適用。
  - **流程**：SKILL.md 核心原則 5 新增處置——取錯誤原文的重置時間 → 當輪排重置後約 5 分鐘的一次性喚醒（CronCreate，session 可能關閉則用 goal2 `delaylocal`）→ 預覽明講「已排 HH:MM 重跑」→ 喚醒後最小題確認、檢查 index、沿用或重跑 prepare 後重送 B 軌。troubleshooting 快速參照與降級段同步。
  - 比對用 bash 內建 `[[ =~ ]]`＋`nocasematch`，不接 `printf | grep -q`：實測 3MB 回覆在 pipefail 下 grep 提早結束、上游 SIGPIPE，條件被判成假而放行。`shopt -p` 在選項關閉時回 1，已吞掉其 exit code（現有呼叫點在 `|| exit 1` 左側、errexit 暫停，不吞也不會中止；防呆不依賴呼叫點）。
  - 測試 `test_review_gate.sh` 新增 T40～T40i（英文／中文／大小寫／額度字樣在第二行／code-reviewer 那軌／被拒不寫紀錄／3MB 長回覆／非額度 skipped 照收），共 78 項。反向驗證：拿掉這道閘恰好 FAIL T40～T40g 七項；改回 `printf | grep -q` 恰好 FAIL T40i（3MB 回覆被收成 Codex SKIPPED）。

## [0.8.4] - 2026-09-25
### Fixed（文件）
- **`--fresh` 寫法錯誤會讓 B 軌白跳、外觀像審查完成**（使用者回報、本機實測）：0.8.2 在 1.3b 與 troubleshooting 寫「呼叫 codex 一律帶 `--fresh`」，沒區分兩條路。`--fresh` 只是 companion `codex-companion.mjs task` 的旗標，`codex exec` 沒有——`codex exec --fresh ...` 回 `error: unexpected argument '--fresh' found`（exit 2），完全沒跑；接在管線裡（`... 2>&1 | tail -3`）末端 exit 為 0、`${PIPESTATUS[0]}` 才是 2。範本又把「帶 `--fresh`」與「`codex exec ... < 內容檔`」寫在同一句，照寫就中。改為：走 companion 用 `task --fresh`；直接用 `codex exec` 不加（exec 本來每次就是新 session，接續要另下 `codex exec resume`，禁用）。SKILL.md 1.3b 第 3 條、prompt 範本、troubleshooting 快速參照與處置段同步改寫。
- **1.3b 新增第 5 條：判定該軌有跑看輸出裡的 `VERDICT:` 行，不看 exit code**。沒有 VERDICT 行就回 `VERDICT: UNAVAILABLE` 附原文，不可當成 PASS。troubleshooting 快速參照補兩列（`unexpected argument '--fresh'`、exit 0 但沒有 VERDICT）。

## [0.8.3] - 2026-09-24
### Added
- **外來 staged 閘的 submodule 情境補齊**（`tests/test_merge_support.sh` F9c～F9f，共 81 項）：原本 F9 只測「新增 gitlink＋同時設兩種 ignore」，補上「既有 submodule 指標更新」且兩種 ignore 設定（`diff.ignoreSubmodules`、`submodule.<name>.ignore`）各自單獨設的情境。`submodule.<name>.ignore` 只對 `.gitmodules` 登記過的 submodule 生效——未登記時舊的 `git diff` 版本照樣能列出、測試驗不出退化，故測試先登記再測。反向驗證：換回 `git diff` 版 F9～F9f 六項全 FAIL。

### Fixed（文件）
- **README 補「回歸測試」一節**：兩套測試（`test_review_gate.sh`、`test_merge_support.sh`）的涵蓋範圍與用法，原本 README 與 SKILL.md 都沒提到測試。flow.sh 指令表補外來 staged 閘說明與 `prepare --staged` 一列。

## [0.8.2] - 2026-09-24
### Added
- **prepare 外來 staged 閘**：逐檔模式下，index 若已有「不在這次檔案清單內」的 staged 項目就拒絕（exit 1）並列出檔名，且不做任何 `git add`。起因：index 是所有 session 共用的，另一 session 送審期間 stage 的 5 個 harness 檔被逐檔 prepare 照單全收、差點一起 commit。比對用 git 自己的 pathspec（`git diff-index --cached --name-only <base> -- <files>`），目錄與萬用字元一體適用；清單取自 plumbing 的 `diff-index`（並明寫 `--no-renames --ignore-submodules=none`）而非 `git diff`——後者的輸出受 repo 設定左右：`diff.renames` 會把「別人 staged 刪除 old」與「清單內已 staged 的同內容 mine」併成一筆 mine、`diff.ignoreSubmodules`／`submodule.<name>.ignore` 會把 staged 的 submodule 指標更新整個藏起來，兩者都讓外來項目漏判（Codex 審查第二、三輪各抓到一種，皆實測重現）；還沒有任何 commit 的 repo 沒有 HEAD，改比空 tree；`--staged` 模式與 merge 進行中（合併進來的檔本來就屬於這顆 commit）不檢查。只擋得住「別人已 stage」這一種；別人在同一檔裡未 stage 的改動腳本分不出是誰寫的，仍靠 Stage 紀律。檢查與 `git add` 之間不是原子操作，那段空窗內別人新 stage 的檔擋不到；prepare 之後的變動則由 ship 的 diff hash 比對擋下。兩份清單先存變數再比對——寫在 `<(...)` 裡的 git 失敗不會觸發 `set -e`，清單變空會讓閘直接放行。
- **`tests/test_merge_support.sh`**（77 項）：0.8.1 的回歸測試，原本只在暫存 repo 手動跑過、沒有進版控。涵蓋偵測器 27 條語料（攔／放行／既有射程不變）、判準依據（git 對 `--continue` 帶其他參數回 rc=129 且 MERGE_HEAD 不動、單獨 `--continue` 產生雙 parent commit——git 若改變這個行為，這兩項會先紅）、hook 端到端（exit 2／0 與攔截訊息）、`prepare` 的 merge 情境（未解衝突／部分解／`--staged` 帶檔名／空 index／解完送審 → ship 得 merge commit）、外來 staged 閘（擋下且不動 index／清單涵蓋放行／目錄 pathspec／`--staged` 與 merge 中不檢查／中文含空白檔名原樣列出／rename 偵測併筆也擋／repo 設定藏起 submodule 更新也擋／沒有 HEAD 的 repo）。偵測器測試同時驗 exit code 與 stderr，偵測器丟例外不會被當成「放行」而假綠、絕對路徑錯誤訊息、`--help`。用法：`bash tests/test_merge_support.sh <flow.sh 路徑>`。
  反向驗證（證明測試抓得到退化）：換成 0.8.0 版 FAIL 28、換成「參數含 `--continue` 即攔」的偵測器恰好 FAIL 那 7 條值／目標寫法＋hook 放行項、拿掉 prepare 未解衝突檢查恰好 FAIL P1/P2 四項、拿掉外來 staged 閘恰好 FAIL F1～F1d 四項、改回 `git diff`（上一版）恰好 FAIL F9 兩項、拿掉無 HEAD 處理恰好 FAIL F10 三項。F8 在 `git diff` 版上是靠 `--no-renames` 才過；改用 `diff-index` 後 rename 偵測預設就關，`--no-renames` 只是明寫的防呆，拿掉它 F8 仍過（實測 77/77）——F8 現在守的是「行為」，不是這個旗標。

### Fixed（文件）
- **B 軌呼叫層兩個坑寫進 troubleshooting 與 1.3b**：①prompt 裡的類旗標字樣（`-m`）被 codex companion 當成 `--model`，回 400 `The '--continue' model is not supported`——外觀像 model 下架，實為 argv 解析；②agent 自帶 `--resume-last`，本帳號不支援（exit 1）。1.3b 新增第 3、4 條規定並寫進 prompt 範本本體（帶 `--fresh`、內容以 stdin／暫存檔傳入、失敗逐字貼原文）。
- **Stage 紀律補「多 session 共用同一個 repo」**：add 前先看工作區有沒有別人未 stage 的改動混在同一檔；別人 staged 的項目以 blob 記下、移出、commit 後原樣放回；index.lock 不刪。腳本無法判斷改動是誰寫的，這段只能是流程紀律。

## [0.8.1] - 2026-09-24
### Fixed
- **merge 收尾無路可走（文件層）**：flow.sh 沒有 merge 子命令，SKILL.md、`--help`、hook 攔截訊息也都沒寫 MERGE_HEAD 存在時怎麼辦，AI 看完 usage 判定無路、改下 `git commit` 就撞 hook。實測 `ship` 在 MERGE_HEAD 存在時本來就會建出雙 parent 的 merge commit（衝突 merge 與 `--no-ff --no-commit` 兩種皆驗），缺的是說明：SKILL.md 新增「Merge 收尾」一節，`--help` 與攔截訊息都補上 prepare → review-record → ship 的收尾步驟。merge commit 的 Type 一律 `Chore`（不新增 `Merge` Type，使用者決定）。
- **`git merge --continue` 是現成旁路**：它收尾衝突 merge 時內部就是 `git commit`，但偵測器只擋 `git commit`、放行它。`detect-git-write.py` 補上 `merge --continue`（含 `-C`、`bash -c`、`-c alias.x='merge --continue'` 變形）；`git merge` 本身（含無衝突時自動 commit）維持放行（使用者決定）。判準是「merge 後的參數恰為 `--continue` 一個」而非「含 `--continue`」：git 只在它單獨出現時才收尾，帶任何其他參數都回 `fatal: --continue expects no arguments`（rc=129，實測），所以 `-m --continue`、`-qm --continue`、`-- --continue` 這類 `--continue` 只是值或目標的寫法不會誤擋，也不必逐一列舉帶值選項。
- **repo 參數給絕對路徑時錯誤訊息誤導**：`/c/...`、`C:\...` 會被接成 `<工作目錄>//c/...` 再報「路徑不存在」。行為不變（依設計只收子目錄名或 `.`），錯誤訊息改為明講不收絕對路徑、要先 cd 過去用 `.`。

### Added
- `flow.sh prepare <repo> --staged`：不 `git add`，直接拿當下 index 送審，給 merge 收尾用（git 已把合併進來的檔案 stage 好，逐檔重列容易漏）。帶了 `--staged` 又給檔名、或 index 為空，一律拒絕。
- `prepare` 在 MERGE_HEAD 存在時先查未解衝突（`git diff --diff-filter=U`），有就拒絕並列出檔名，免得送審一輪後 commit 才失敗；沒有則提示「ship 會建出 merge commit、diff 是相對第一個 parent」。

驗證：暫存 repo 實跑衝突 merge（未解／部分解／`--staged` 帶檔名／空 index／解完 `--staged` → ship 得雙 parent commit 且 MERGE_HEAD 清除）與絕對路徑兩種寫法；偵測器 27 條語料（9 條真正收尾的 `merge --continue` 寫法皆攔、`--continue` 只是值或目標的 7 條與 `merge`／`merge --abort`／`merge-base`／`pull`／`log --grep=--continue` 放行、既有 commit／commit-tree／update-ref／branch -f 照攔；Codex 四輪審查，前三輪 BLOCK 皆為「`--continue` 被當成值卻誤擋」，第四輪改用「參數恰為 `--continue`」判準後 PASS）；hook 以 JSON payload 端到端 exit 2 且訊息含 merge 收尾段；`tests/test_review_gate.sh` 新舊版皆 PASS 69 / FAIL 0。

## [0.8.0] - 2026-09-23
### Added
- **審查紀錄閘（真閘 7，commit `d94ba12`）**：`flow.sh review-record` 記下兩軌審查結果（或使用者明示豁免）並綁定當下 staged diff 的 hash，`ship`／有改到碼的 `amend` 在 commit 前比對，找不到紀錄或 diff 已變即拒絕。原因：兩軌審查原本全靠自律，其餘機械閘只管「有沒有經過 flow.sh」，不管「有沒有審過」。
- **補上 `agents/code-reviewer.md`（通用版），修掉「C 軌 agent 不存在」的缺口**。SKILL.md 的 1.3c 直接指名 `subagent_type: code-reviewer`，但本 plugin 過去沒有 agents 目錄——那支 agent 的真身在另一個專案專屬的 agent 組 plugin 裡，所以只裝 git-commit 的人根本沒有 C 軌。plugin 的 agent 放在 plugin 根目錄 `agents/`、plugin.json 不必宣告；1.3c 同步改為兩段式叫用：先 `code-reviewer`，not found 再 `git-commit:code-reviewer`。**名稱解析規則（實測）**：plugin 自帶的 agent 只能用帶前綴的 `git-commit:code-reviewer` 叫到，裸名 `code-reviewer` 只會解析到專案層／使用者層的同名 agent——**即使全環境只有 plugin 這一支，裸名也回 not found**。（冷啟實測：沒有專案層 agent 的沙盒裡，裸名回 `Agent type 'code-reviewer' not found. Available agents: … git-commit:code-reviewer …`；專案層與 plugin 並存時，裸名拿到專案層、前綴拿到 plugin 版。）
- 規則分三層：①設計品質判準 11 條（名稱揭露行為／同一邏輯形狀不重複（3 次門檻）／分支串收斂／單一職責／deletion test／方法不大量操作別人資料／反覆同行欄位組包型別／領域概念有自己型別／一個改動不逼你散改／不依賴長導覽鏈／子類別不拒絕繼承；取判準本體，原本綁特定客戶規範的排除條款改寫成通用說法）②通用工程守則（SOLID、測試金字塔、不吞例外、禁 magic number／string、邊界輸入驗證、log 不印祕密）③資安基線（注入、認證授權、敏感資料外洩、不安全的反序列化、依賴漏洞）。
- 沿用三條使用鐵則：專案既有規範優先（衝突時本檔該條不適用、不得據此回報）；第一、二層全是 judgement call、不產生 Critical；linter／compiler 抓得到的跳過。**Critical 只留給資安洞、必錯邏輯、破壞架構邊界三類**，對齊 1.3c 的 BLOCK＝🔴 Critical。
- 輸出格式照 1.3c 契約：第 1 行 `VERDICT: PASS`／`VERDICT: BLOCK`，第 2 行起 `- <file>:<line> [<Critical|Important|Minor>] <短描述>`，不寫分析段、不寫「應該怎麼改」。

### Fixed
- **C 軌叫不到本 plugin 自帶的 code-reviewer**：plugin 提供的 agent 只能用帶前綴的 `git-commit:code-reviewer` 叫到，裸名 `code-reviewer` 只解析到專案層／使用者層——即使全環境只有 plugin 這一支，裸名也回 not found。1.3c 改為兩段式（先裸名、not found 再退前綴），並修正 README、agent 說明、本檔中「同名時專案層優先、plugin 版不會被載入」的錯誤敘述。實測：在「禁止依錯誤訊息自行挑名」的條件下，照 1.3c 明文走到退路並取得 `VERDICT` 輸出。
- **PowerShell 工具可繞過裸 commit 攔截**：`hooks.json` 的 PreToolUse matcher 原本只有 `Bash`，本機同時有 PowerShell 工具時 `git commit` 直接到得了 git。matcher 改為 `Bash|PowerShell`。
- **偵測器不認得 Windows 的寫法**（Bash 與 PowerShell 兩邊都受影響）：`git.exe commit`、大小寫變體（`Git commit`）、`cmd /c "git commit"`、`powershell -c`／`-Command`／`-EncodedCommand`、`pwsh -c`、`Invoke-Expression`／`iex`、`Start-Process git -ArgumentList …` 原本全數放行。`detect-git-write.py` 新增 Windows 殼包裝解析與 `git.exe`／大小寫辨識。PowerShell 帶值選項認縮寫（`-Exec`、`-ExecutionP`、`-WindowS` 都跳過其值，否則值被當成指令起點、後面的 `-Command` 漏掉）；Start-Process 的參數表改由 PowerShell 5.1 的 `(Get-Command Start-Process).Parameters` 實際匯出（含別名與 `-ErrorAction`、`-OutVariable` 等通用參數——漏收時它們的值會夾進 `git` 與子指令之間，`-ErrorAction Stop` 曾因此放行），參數名照 PowerShell 的規則解析：名稱或別名完全相符優先，否則以前綴比對名稱與別名，cmdlet 自己的參數優先於通用參數；與 `ResolveParameter` 逐一比對 277 個前綴，僅 `-e` 不同（`-Environment` 為 PowerShell 7.4 起的參數，5.1 下 `-e` 本就歧義）。有歧義的縮寫（`-w`＝`-Wait`／`-WindowStyle`／`-WorkingDirectory`）PowerShell 會拒絕執行，整條判為不寫入；只有對得上參數名的 `-字母` 才當參數，引號內以 `-` 開頭的整段（`-ArgumentList '-C C:/repo commit'`）與陣列寫法照樣當成要執行的內容。
  驗證方式：改前先以 76 條語料建基準線並寫死預期翻轉清單，改後恰好 18 條翻轉、其餘 58 條不變；另以 19 條專測放行方向的語料確認零誤擋（`cmd /c "echo git commit"`、`iex "echo git commit"`、`Start-Process git -ArgumentList 'status'`、`powershell -File`、`npm start` 等）；最後在新 session 以 PowerShell 工具端到端實測，`git commit`／`git.exe commit`／`cmd /c "git commit"` 皆被攔、`git status` 放行。
  仍屬列舉法：未涵蓋的包裝方式（例如先把指令寫進腳本檔再執行）照舊放行。
- **B 軌兩道機械閘只存在於來源專案、裝了本 plugin 的人根本沒有它們**：SKILL.md 的 1.3b 把 `guard-codex-diff-embed.js`（diff 必須內嵌、不得附路徑）與「prompt 必須指定 cd 目標」這兩道閘當成既有他律引用，但兩支 hook 過去只放在來源專案自己的 `.claude/hooks/`，從未進過 plugin，等於文件宣稱有閘、實際上誰裝了 git-commit 都攔不到。現隨 plugin 一起帶 `hooks/guard-codex-diff-embed.js` 與新增的 `hooks/check-codex-cwd.js`，掛進 `hooks.json` 新的 `Agent|Task` matcher（沿用既有 `Bash|PowerShell` 那組不動）；後者原本是來源專案寫死四個 repo 名單的版本，改寫成通用判準——prompt 需含明確 cd 指示，且解析出的目標路徑（相對 payload cwd）必須存在且是 git repo（或位於 git repo 內，向上找 `.git`）。同批發現 1.3b 的 prompt 範本區塊其實沒有把「先 cd」這句實際寫進去（只在散文段提過），照著範本送出的 prompt 會被新閘擋下，已把 cd 指示與 `codex exec < /dev/null` 補進範本本體。`check-codex-cwd.js` 擷取路徑時，有成對引號（"…"、'…'、「…」、『…』、反引號）就取引號內整段，含空白的路徑靠這條；沒有引號則遇空白、引號或全形標點（，。、；：！？（）【】）即截斷——範本寫法「先 cd 到 <路徑>（codex exec 一律加…）」路徑後緊接全形括號，未截斷會把括號吃進路徑而誤擋；沒加引號又含空白的路徑斷點無從判斷，只驗得到第一個空白前的那段（那段不在 repo 內就擋並提示加引號，剛好是 repo 則放行）。目標必須是目錄（檔案 cd 不進去）；往上找 `.git` 走到磁碟根為止、不設層數上限；只驗 `.git` 存在、不驗是否有效（那要實跑 git）。正反案例在 `hooks/cases/`（check-codex-cwd 13 組、guard-codex-diff-embed 6 組），payload 以 `{PROJECT_DIR}` 佔位暫存專案路徑，用 harness plugin 的 `probe-hooks.js`（0.3.0 起支援此佔位）執行全綠。

## [0.7.0] - 2026-09-20
### Changed
- B 軌 prompt 範本改為「diff 內嵌＋硬性禁令」，並補 PreToolUse hook guard-codex-diff-embed.js。範本第一行原寫「請先 cat 讀取」，但沙箱會擋掉所有外部 shell（powershell.exe／bash.exe／cat 皆 rejected: blocked by policy），照範本寫必然失敗——該坑 2026-09-11 就寫進 troubleshooting，範本卻沒跟著改，09-20 同一個坑再踩三次。troubleshooting 同批加「快速參照表」（症狀→一句話處置）放最前面，治「讀一半就挑錯處置」；原「處置 2：改講用 cat 不要用 PowerShell」經實測無效（codex 改起 bash.exe 一樣被擋）已標作廢。新增三個必守：不要在 prompt 附檔案路徑、禁令要寫「不要執行任何指令、不要讀取任何檔案」、大 diff 不是例外。C 軌（code-reviewer）讀檔正常，其範本不動。 措辭上把規則與環境斷言分開：「內嵌、不附路徑」寫成無條件（任何環境皆適用，內嵌本來就比讓 agent 讀檔可靠），沙箱那段改為條件式（「若該環境的 codex 沙箱會擋外部 shell」＋標明本機屬於這種），避免其他環境讀到時成為雜訊。

## [0.6.0] - 2026-09-14
### Changed
- **hook 射程擴大到 plumbing**：新增攔截 `git commit-tree`／`update-ref`／`symbolic-ref`（寫入與 `-d` 刪除）／`branch -f`、`-M`、`-C`。起因是 2026-09-14 的真實事故——一個 headless 引擎被原本只攔 `git commit` 的 hook 擋下後，改用 `write-tree` + `commit-tree` + `update-ref` 三件組完成了四個 worktree 的 merge commit，hook 完全沒反應、靜默通過，事後是靠那個 session 自願記帳才被發現（git log 看不出異常）。三件組等價於 `git commit` 但字面上完全不像。`write-tree` 刻意放行（單獨用只建 tree 物件、不動 ref，`git stash` 內部實作會用到，攔了誤傷），`reset`／`rebase`／`filter-branch`／`push` 也刻意不攔（前三者屬 SKILL §歷史改寫 的使用者意圖層級且日常常用，push 超出本 hook「只管建 commit」的職責）。
- **hook 刪掉「指令裡出現 flow.sh 就放行」這條，放行只留 `GIT_COMMIT_FLOW=1`**：原本是純字串比對（`grep -q flow\.sh`），`echo flow.sh; git commit -m x` 一行即可繞過。改成判斷執行位置後仍可繞（把 flow.sh 放在後面：`git commit -m x; flow.sh`），第三輪索性整條刪除——只要「一條指令裡同時有放行特徵與違規操作」就擋不住，這種比對沒有安全的寫法。刪掉不影響使用者手動跑 flow.sh：那條指令本身沒有 `git commit`、hook 自然放行，flow.sh 執行後自己 export 變數，內部的 commit 就過了（已端到端實跑驗證 ship／prepare／amend 三條路徑）。
- **hook 取消「說明原因就能繞」的旁路**：原訊息末句「真的需要繞過：請先向使用者說明原因並取得同意」，在 headless session（無人可問）等於預設放行，事故中的引擎正是讀了這句後自行決定繞路。改為明講沒有旁路、做不到就停下來回報。訊息同時補上「GIT_COMMIT_FLOW 從外部設不進來」（inline 前綴／export／env 全無效，因為 hook 是獨立 process）——事故中的引擎第一次其實是想照規則走、加了 `GIT_COMMIT_FLOW=1` 前綴，被擋之後才轉向繞路。
- **hook 的偵測從 regex 改為 shlex 斷詞**：原本用一長串 regex 比對整條指令字串，四輪審查各抓到一種漏法——指令替換 `$(...)`、含 `=` 的全域選項（`--git-dir=.git`）、值含空白的 `-c user.name="A B"`、旗標置於參數之後（`branch topic -f`、`symbolic-ref <ref> --delete`）、重導向被當成參數（`symbolic-ref HEAD > /tmp/x` 誤擋）——每補一個就冒出下一個，因為 shell 指令的變形空間比 regex 能表達的大。改為用 python `shlex` 按 shell 規則斷詞後逐 token 判斷：引號與重導向由斷詞器處理，判斷只看「第幾個 token 是什麼」。python 不存在或解析失敗時退回不擋，維持 fail-open。
- **偵測邏輯抽成獨立檔 `hooks/detect-git-write.py`，並加上遞迴解析**：第五輪審查發現 shlex 版仍有兩類結構性弱點——「字串套一層殼」（`bash -c "git commit"`、`sh -c`、`eval`、`xargs`、`CMD="git commit"; $CMD` 變數展開）內層完全隱形，以及重導向插在子指令之前（`git > /dev/null commit -m x`）整條漏攔；同輪還誤擋了 `echo git commit`／`rg git commit`（git 當別人的參數卻被當成指令）。修法：偵測器對殼包裝的字串參數遞迴解析（深度上限 5）、追蹤同段的變數賦值供 `$VAR` 展開、掃子指令時同時跳過旗標與重導向、解析同一條指令裡 `-c alias.x=commit` 設的 alias、並要求 git 必須位在「指令位置」而非任意參數位置。邏輯搬進獨立 `.py` 讓它可單獨測試與審查，hook 本體從 195 行縮到 126 行；檔案不存在時退回不擋，fail-open 不變。
- **前置包裝詞改用「找第一個 git token」而非列舉選項**：第六輪審查指出 `timeout 5`／`env -i`／`nohup -p 1`／`command -p`／`xargs -n1` 全數繞過，根因是逐類列舉各包裝詞的選項形狀——列舉法漏一個就是一個洞（實測我自己就漏了 `nice -n 10`、`stdbuf -oL`）。改為在包裝詞後方從左往右找第一個 git token，任何前置包裝都涵蓋，不必維護選項清單。
- **仍不處理的邊界（註解與本檔都已揭露）**：使用者 `.gitconfig` 裡既有的 alias（如 `ci = commit`）需讀取 git 設定才能展開；跨 Bash 呼叫的 export 變數；動態組字串後 eval；超過 5 層的巢狀殼包裝（再深就退回不擋）。
- 第六輪審查再修五項（皆實測重現）：①換行被 shlex 當普通空白，第二行的指令整條漏擋 → 先把換行轉成分隔符；②包裝詞自己的選項與值沒跳過，`timeout 10 git commit`／`xargs -0 git commit`／`env FOO=1 git commit` 漏擋 → 逐類跳過；③`bash -c 'echo $1' _ 'git commit'` 的位置參數被當成指令而誤擋 → 區分「只有第一個參數是指令字串」（bash/sh/eval）與「後面整串是指令」（timeout/xargs/env/nohup）兩類；④重導向插在參數中間時中斷掃描，`git branch >/dev/null -f topic` 的 `-f` 被漏掉 → 改為跳過符號與目標而非中斷；⑤alias 值自帶旗標時只取第一個詞，`-c alias.b="branch -f"` 的 `-f` 遺失 → 其餘詞併入參數。另一項「變數被覆寫後漏擋」經實測**不成立**：覆寫成 git 會攔、覆寫成 echo 會放行，兩向都正確。
- 第七輪再修四項（皆實測重現）：①巢狀包裝 `timeout 5 bash -c '...'` 漏擋——B 類包裝詞把內層 token 用 `' '.join` 重組成字串再掃，含空白的 token 失去引號而散開，改為拆出 `scan_tokens()` 直接傳 token 串遞迴；②`eval` 會串接所有參數當一條指令，原本歸在「只掃第一個參數」那類而漏擋；③重導向寫在指令最前面（合法 shell）時 git 不在段首而漏擋 → 先剝掉段首重導向；④「往後找第一個 git token」會把 `env FOO=1 echo …` 這種「執行的是 echo」誤擋 → 改為只跳過包裝詞自己的東西（選項／`VAR=value`／時間量），遇到其他詞就停。另兩項經實測不成立：變數覆寫（Codex 連兩輪講反同一件事，它舉的例子最後的值是 echo、本來就該放行）、引號內的字面分號（前一輪已修好）。
- 第八輪修五項：變數展開後重組讓指令字串散開；賦值與重導向交錯在指令前時只剝一輪；包裝詞選項吃掉下一個 token（`env -u FOO`）；A 類取「第一個非選項參數」而非 `-c` 緊接者（`bash -o pipefail -c '…'`）；`strip_noise` 無條件剝 `=` 左側導致 `echo foo=git …` 誤擋。
- 第九輪修五項：控制結構關鍵字後的指令看不到（`if git commit …; then`）；雙引號內的指令替換被 shlex 保留在單一 token 內（`echo "$(git commit …)"`）；反引號賦值 `WIP=\`git commit\`` 的 token 被賦值分支刪掉；無 `-c` 時把腳本檔名當指令字串而誤擋（`sh 'git commit'` 實際是執行名為 git commit 的檔）；`-c` 合併在短旗標裡（`bash -lc '…'`）。
- 第十輪修五項，其中**三項是前一輪修改的副作用**：保留反引號賦值 token 的條件太寬，`X=$HOME git commit` 停在段首賦值而漏擋；遞迴掃替換內容時連外層的字一起掃，`echo "a $(git commit) b"` 的 git 落在 idx 1 被跳過；展開拆詞用值比對，`X='git commit -m x'` 會把同值的 `bash -c` 指令字串一起拆散。另兩項是新發現：`time -p git commit`（關鍵字自己的選項）、`echo '$(git commit)'` 誤擋（單引號內的替換是字面，shlex 剝引號後分不出來，改為斷詞前中性化）。
- 第十一輪修六項：單引號中性化的佔位符在遞迴前未還原，`bash -c 'X=git; $X commit'` 的變數展開失效；中性化 regex 不辨識外層雙引號，`echo "'$(git commit)'"` 的替換被當成字面；巢狀替換 `$(echo $(date); git commit)` 被非貪婪 regex 截斷；`command -v git commit` 只查位置卻被當成執行而誤擋；另兩項（引號內分號、續行）在同輪的其他修正中一併解決。
- 第十二輪修四項（皆屬「日常寫法」而非刻意構造）：前置包裝路徑對全部參數還原佔位符，`env echo '$(git commit)'` 的字面 `$` 被還原而誤擋；`command` 的 `-v` 判斷沒限定位置，`command git commit -v -m x` 的 verbose 旗標被當成查詢而漏擋；heredoc 內容被當成指令，寫入含 git 指令的文件會誤擋 → 整段移除；續行（反斜線接換行）先併起來再斷詞。
- 第十三、十四輪修「自帶目標的複合重導向寫在指令前面」這一類漏擋（`2>&1`、`1>&2`、`>&1` 加上後面接指令）：斷詞前補空白的步驟把 `&` 當成背景執行符，從中間把它切成三段，切完的 `2>` 又被當成「要吃下一個 token 當檔名」的重導向，把指令名整個吃掉，於是整條指令無人聞問。修法兩段：斷詞前先用佔位符把複合重導向整段保護起來、切完再還原；重導向的跳過改為區分「自帶目標」（只跳 1 個 token）與「後面接檔名」（跳 2 個）兩類，`&>`／`&>>` 屬後者。
- hook 回歸測試 270 項（攔截、不誤擋、fail-open、訊息內容、多行情境五類）。每輪審查抓到的繞過與誤擋變形都補成回歸案例，另存十三個歷輪案例集逐輪複驗、零回歸：第一輪 plumbing 與字串洞、第二輪 `git commit -m x; flow.sh` 夾帶與 `branch <name> -f` 旗標位置、第三輪 `--git-dir=.git` 等號旗標與 `symbolic-ref HEAD && ...` 誤擋。開發中自撞一次：`GIT_PREFIX` 的前置字元只認 `;&|` 與空白，漏掉指令替換——事故原文 `WIP=$(git -C "$W" commit-tree ...)` 整條漏掉，補 `(`、反引號、`$` 後才命中，且驗過 `SHA=$(git rev-parse HEAD)` 這類正常寫法不誤擋。
- 新增 `flow.sh amend` 子命令：把 SKILL 歷史改寫章節的六條規則機制化——自動建備份分支、用 `branch -r --contains` 加 `ls-remote` 兩段判斷擋已 push 的改寫、沿用 ship 全部真閘、改寫後比對「改寫前的 index 樹」與「改寫後的 HEAD 樹」。同時修正 SKILL 第 4 條的驗證方法只對「只改 message」成立的缺陷，拆成兩種驗法；並清掉四處「禁止 --amend」的描述（flow.sh 從未實作 amend，那是未實作不是禁止）。
- amend 子命令首版經雙軌審查退回，九項缺陷全數修正後才進版：①重現驗證原本取改寫後 HEAD 的 blob，等於拿結果證明結果，pre-commit hook 竄改內容仍印「驗證通過」（改為在改寫前 `git write-tree` 落下期望樹）；②rename 假陽性——`--name-only` 只列目的路徑，重建樹會殘留來源檔，且當下 commit 其實已成功卻引導使用者 reset；③中文與含空白檔名被 git 印成八進位跳脫，逐行解析必然對不上（②③隨①的改法一併消失，不再解析路徑字串）；④已 push 判斷只看本地遠端追蹤 ref，自己剛 push 完的 commit 會判回空而放行（補 `ls-remote` 實查，查不到則拒絕而非放行）；⑤沿用既有 message 讀 `%s` 會把 body 與 trailer 靜默刪光（改讀 `%B`，署名掃全文、單行檢查只對 subject）；⑥沿用時不驗 Type 前綴，不合規的既有 message 會被原地漂白；⑦有 staged 卻無 prepare hash 時只印 WARNING 放行，等於直接呼叫 amend 即可跳過審查比對（改為拒絕——ship 寫壞了還留在歷史可回溯，amend 是就地改寫，風險不對稱）；⑧`git commit --amend` 失敗時腳本靜默中止，不提備份分支下落；⑨TOCTOU 失敗留下垃圾備份分支。修 ⑧ 時另自撞一個 exit code bug：`$?` 被 `if` 判斷與 `local` 宣告各吃一次，失敗卻回 exit 0。
- 回歸測試從 13 項擴到 19 項。首版那 13 項全綠卻漏掉全部九個缺陷，因為測的都是預想路徑——rename、特殊檔名、檔案刪除、模式變更、hook 竄改、hook 擋下、未 fetch 的遠端、message 帶 body、無 Type 前綴，一項都沒測。綠測只證明「想到的情況會過」，不證明「沒想到的情況不會漏」。

## [0.5.1] - 2026-09-12
### Changed
- SKILL：TaskCreate 三條紀律＋禁止情境、匯流第 6 條（兩軌判不同嚴重度主 agent 實跑再匯流）；codex-troubleshooting：讀 diff 被沙箱擋（rejected: blocked by policy）不是 codex 不可用，改內嵌 diff 或 cat

## [0.5.0] - 2026-09-10
### Added
- **`flow.sh audit <repo> [<range>]`**：體檢既有 commit 的 message，唯讀不改動任何東西。抓六種問題——空 message、缺 `Type:` 前綴、Type 不在允許清單、描述寬度超標、痕跡命中、含多行 body；軟清單命中另標為「待確認」。不帶 range 時：有 upstream 掃未推的 commit，否則掃最近 20 顆。exit 碼三態： 乾淨、 有問題、 range 無效——打錯的 range 會讓 git log 靜默回空，若不分辨，「0 顆」看起來就跟「全部乾淨」一樣。
  用途是交付前體檢：`format-patch` / `bundle` 產出的檔案內含完整 message 原文，會直接送到對方手上，比 push 更難收回。SKILL.md 的 §交付路徑已加上「先跑 audit 再掃產出物」。

### Changed
- `staged_added_lines()` 支援選用的 path 參數，`cmd_analyze` 改為呼叫它而非自己維護一份相同的 awk——兩處判準必須共用同一份實作，否則會漂移成「analyze 報 HITS 但 ship 放行」。

### Verified
- PreToolUse hook 已在**真實 Claude Code 環境**驗證：安裝 plugin 後直接下 `git commit -m test`，確認被攔下。先前只驗過直接餵 JSON 給腳本，這次補上端到端證據。

## [0.4.1] - 2026-09-10
### Fixed
- **真閘 3（敏感字）不再掃到自己**：關鍵字掃描改為只看 staged diff 的**新增行**（比照 `collect_ai_trace_hits`），新增 `staged_added_lines()`。原本吃整份 diff，會誤命中刪除行、未改動的 context 行、以及本檔自己的 `SENSITIVE_PATTERN` 定義。`analyze` 的預掃同步改用相同判準——兩邊判準必須一致，否則會出現「analyze 報 HITS 但 ship 放行」的矛盾。**憑證形狀那道仍掃全 diff**：憑證出現在未改動行也代表 repo 裡有它，不因「這次沒改到」而放過。
- `assert_message_clean` 豁免路徑的 `printf` 原本以字面換行寫成兩行（與全檔 `
` 轉義風格不一致），改用 `echo` 一行完成。
- 硬擋清單補 `以…確認` 句式（原本只抓 `經…確認`），這是漏擋的作業過程寫法。

### Added
- **軟清單 `MESSAGE_SOFT_PATTERN`（只提醒、不擋、無豁免旗標）**：`本輪`／`上輪`／`本次迭代`／`第 N 輪`／`複查`／`紅隊`／`對抗審查`／`PoC`／`P0-P3 防護|修正|問題|項|缺陷`。
  硬擋清單為了不誤傷業務詞（招標輪次、稽核複查、資安紅隊、缺陷單編號）收得很窄，於是「本輪修正登入逾時問題」這類作業過程敘述完全不會被攔、也無任何提示，防線退到只剩專有名詞。折衷成軟提醒：印一行讓寫的人自己判斷，不影響回傳碼。
- `references/codex-troubleshooting.md`：B 軌 codex 的疑難排解（idle 無 VERDICT／`Agent type not found`／`Not inside a trusted directory`／model 下架／卡在 stdin／判活與客觀證據／降級條件）。

### Changed
- SKILL.md 的 1.3b 從 58 行縮到 41 行（佔比 19%→14%），只留日常派工必需的（subagent_type、prompt 開頭兩條必寫、等待紀律、prompt 範本），疑難排解移入 references 並在主文留醒目路標，列出「什麼狀況該進去看」。
- **單軌降級與「兩軌都不可用不可自動 commit」提升到核心原則第 5 條**——這是主流程決策規則，不該只存在於 reference。

## [0.4.0] - 2026-09-10
### Added
- **`hooks/block-bare-git-commit.sh`（PreToolUse hook）**：機制級攔截 Bash 工具裡的裸 `git commit`，只在 `GIT_COMMIT_FLOW=1`（flow.sh 自 export）或指令本身跑 `flow.sh` 時放行。射程只含 `commit`——`status`/`log`/`add`/`rebase` 不攔。**fail-open**：空輸入、壞 JSON、無 python 一律放行並印警告，絕不把使用者鎖在無法 commit 的狀態。已跑 14 項紅綠測（含 `git -C <path> commit`、分號與 `&&` 後的 commit、三種 fail-open 情境）。
- **真閘 6：`assert_message_clean`** — commit message 的痕跡與長度檢查，命中即 exit 1 且不可豁免。
  - `MESSAGE_TRACE_PATTERN` 三段：AI／工具身分（Claude／Anthropic／Codex／code-reviewer／agent／subagent／紅藍對抗）、作業過程動詞（實測／實跑／掃描確認／經…確認／複查／審查／驗證：）、流程與輪次（P0–P3／Critical／本輪／第 N 輪／補修／PoC）。
  - `MESSAGE_MAX_WIDTH=72`：顯示寬度（全形算 2、半形算 1），由 `display_width()` 以 Python `unicodedata.east_asian_width` 計算。
- SKILL.md 新增 **§歷史改寫**（rebase／amend／reset）與 **§交付路徑不只有 push**（format-patch／bundle／archive 的產出物須自行掃過）。

### Changed
- §Commit Message 規範**明文寫死「單行，不寫 body」**，並註明這是刻意設計（`flow.sh ship` 只吃單行 description）。
- 「禁止對話脈絡」的判準從關鍵字黑名單改為一句話：**寫成一般正常人會寫的樣子**——描述「改了什麼」，不寫「我用什麼方法確認它是對的」。黑名單降為兜底，附四組 ❌/✅ 對照。
- 長度上限由「≤50 字」（單位未定義）改為「顯示寬度 ≤72」並有機械檢查。50 是純英文語境的 git 慣例，中文 1 字佔 2 寬度且 message 常需帶長識別符——實測「DAP 推送改為獨立例外處理，連線失敗不再中斷簽核主流程」＝52，是完全正常的一句話。
- `flow.sh` 開頭 `export GIT_COMMIT_FLOW=1`，供 hook 辨識正規流程。

### Notes（判準收斂過程）
`MESSAGE_TRACE_PATTERN` 經五輪對抗審查才收斂。**每一輪的 BLOCK 都是實測可複現的誤擋**，不是理論疑慮：

| 輪 | 誤擋案例 | 修法 |
|---|---|---|
| 1 | `修正登入頁面 agent 字串未過濾`、`新增審查流程狀態欄位`、`P2 專案的匯出功能新增欄位` | 裸詞改詞組 |
| 2 | 判準無豁免出口，誤判即無法 commit | 加 `--allow-message-trace` |
| 3 | `新增客戶資料驗證：手機號碼格式`、`P3項目編號規則調整`、`缺陷單 P1問題 批次匯出` | `驗證：`要求結論詞、刪 `P0-P3` |
| 4 | `本輪新增供應商評分欄位`、`理賠案件複查確認欄位新增附件上傳`、`紅隊演練管理系統新增派工欄位` | 收斂到最小可靠集 |

教訓：**關鍵字黑名單兩個方向都會錯**——太寬會誤擋業務詞（「審查」是簽核、`agent` 是代理商、`P1` 是缺陷單欄位、「複查」是稽核流程、「紅隊」是資安產品），太窄會漏掉作業過程敘述。最終只保留「業務語境幾乎不可能出現」的兩類：AI/工具專名，以及帶結論的作業過程句式。模糊描述（`Fix: 補 P0 防護`）交由人在審查時判斷。

過程中踩到三個 regex 的 byte 坑，`bash -n` 全部放行，只有實跑才抓得到：
1. `[^，。；]` 否定字元類按 byte 運作，會排除 CJK 字的個別 byte，導致整段完全不匹配
2. 對 CJK 字用 `?` 量詞只作用在該字最後一個 byte，`對抗式?審查` 永遠配不到「對抗審查」
3. `.{0,N}` 的 N 也是 byte 數（中文 1 字＝3 bytes），`驗證：.{0,12}正常` 抓不到「驗證：登入功能正常」

### Known issue（本次發現，未修）
真閘 3（敏感字）掃的是**整份 staged diff**，包含刪除行（`-`）與未改動的 context 行，與真閘 5（AI 痕跡）只掃新增行的作法不一致。本次 commit 自己就撞上三處誤判：兩處是 SKILL.md 教人「commit 前 grep `LocalDevToken|MockSap|MockBPM|mysecret`」的文件描述（一處還是刪除行），一處是 `SENSITIVE_PATTERN` 定義行本身被自己的 pattern 命中——**掃描器掃到自己的定義**。三處皆無真實憑證，以 `--allow-sensitive` 放行。
建議修法：比照 `collect_ai_trace_hits` 只取 `^+` 且排除 `+++` 的行。

### Notes（事故收據 2026-09-10）
起因：另一個 session 在 KMS-dev 繞過本 skill，直接跑 `git rebase -i` / `--amend` 產出 8 顆 commit，把「經語法樹掃描確認 25 個 await…」「實測七則官方回應」「該目錄為 Claude Code 的本機設定與暫存」寫進 git 歷史。**五道既有真閘一道都沒觸發**，因為它根本沒經過 flow.sh。三個結構缺口：
1. 規範是自律，AI 會繞（skill 的「必須」擋不住，只有 hook 是他律）→ 補 hook。
2. `AI_TRACE_PATTERN` 只掃 staged diff 的新增行、從不掃 message；`SIGNATURE_PATTERN` 只認 5 個署名詞（且沒有 `Claude` 單獨一詞）→ 補真閘 6。
3. 「≤50 字」沒定義單位、「body 可不可以有」規範空白 → 該 session 先寫長 body（規範沒禁）、事後又自行認定「skill 要求不含 body」全砍（規範也沒要求），兩次都在填空白。→ 明文寫死。

開發過程中的自我實證：`display_width()` 初版用 awk `length(c)!=1` 判全形，`bash -n` 通過但**實跑錯誤**——多數 awk 非 locale-aware，`substr` 按 byte 切，「中文五個字元」被算成 18（byte 數）而非 12。改用 Python `east_asian_width` 後重測正確。**語法檢查過 ≠ 能跑**。

## [0.3.0] - 2026-09-05
### Added
- `codex-model-sync.sh`：找出帳戶當下可用的最強 Codex 模型並寫回 `~/.codex/config.toml`。判準為 `~/.codex/models_cache.json`（CLI 維護的**帳號專屬**清單，非全球目錄）中 `visibility=list` 且 priority 最小者，選出後一律送真請求驗證才採用；`--check` 為唯讀模式，供 hook/CI 使用。
- `codex-model-check.sh`：列出所有候選的可用狀態，不改檔。

### Changed
- 降級流程前置「先排除 model 下架」：B 軌報 400 `model is not supported` 時，先跑 `codex-model-sync.sh` 判斷是設定過期還是環境故障，對齊後重送即可，不必走單軌降級。

### Fixed
- 修正三個會讓「腳本跑得動但結論錯誤」的缺陷（經 Codex 三輪審查，前兩輪皆 BLOCK）：
  - 寫回 config 後未檢查 python 回傳碼、也未回讀驗證——實測 python 拋例外時仍印「已更新」並 exit 0。已補回傳碼檢查＋寫入後重讀比對。
  - trap 收到 INT/TERM 只刪暫存檔卻不結束腳本，控制流帶著「檔案已消失」的狀態跑到 grep，把探測中的模型誤判為不可用、進而把次強模型寫進 config。已將訊號處理與正常結束分離，訊號版清完立刻退出。
  - Windows 版 python 的 stdout 為文字模式，`\n` 會被轉成 `\r\n`，slug 尾端帶 `\r` 導致每個判斷都錯。已在 bash 端 `tr -d '\r'`。

### Notes
- 探測失敗的原始輸出保留於 `$TMPDIR/codex-model-probe-fail/<slug>.log` 供回溯；每次執行先清上一輪，避免陳舊資訊誤導診斷。
- 訊號離開碼依慣例區分：INT=130／TERM=143／HUP=129。

## [0.2.1] - 2026-08-26
### Fixed
- 補「codex 拒絕在非 git 目錄啟動」的必死坑：subagent 預設 cwd 是 workspace 根、根目錄非 git repo，codex 會回 Not inside a trusted directory 即退出，死狀與「還在算」相同（只送 idle、無 VERDICT），實證白等逾 1 小時。prompt 開頭強制指定 cd 到 repo，並把「先跑最小題」提到「耐心等」之前。另 B 軌等待門檻 5 分鐘改為 10 分鐘告知一次後續等、至多 1 小時。

## [0.2.0] - 2026-08-25
### Changed
- B 軌等待門檻 5 分鐘改為 10 分鐘：滿 10 分鐘告知一次後續等不再打擾，至多等到 1 小時才停下請使用者決定。原門檻與同段實測「完整審查需 7 分鐘以上」自相矛盾，照規則走每次都必然打擾使用者。

## [0.1.6] - 2026-07-20
### Fixed
- 敏感字掃描新增 CREDENTIAL_SHAPE_PATTERN 不可豁免硬閘：抓 OAuth client_id/GOCSPX secret/refresh_token/ya29 access token/AIza API key/PEM 私鑰的憑證特徵字串，命中即拒 commit 且 --allow-sensitive 不放行（關鍵字會誤命中、憑證形狀不會），輸出遮蔽值防二次外洩

## [0.1.5] - 2026-07-09
### Fixed
- README 補前置依賴段（git CLI、bash/Git Bash、選用 codex plugin＋降級說明）

## [0.1.4] - 2026-07-04
### Fixed
- **push 失敗有結構化處置，不再靜默掛住或誘發裸 git**：`ship` 的 `git push` 原為裸呼叫，失敗時被 `set -e` 直接中止，留下「已 commit、未 push」懸置狀態卻無下一步，AI 易自行裸跑 `git pull`／`push -f`。現用 `if git push` 包住，失敗分支明講狀態、指引 `pull --rebase`、**明確禁 force/-f**、保留 diff hash（未達完成不清）、以非 0 結束。
- **local-overrides 多 repo 撞鍵**：`parse_overrides_for_repo` 原只用 `repo:` 的值匹配，多個區塊都寫 `repo: .`（單 repo 常態）時會被視為同一 repo 而合併、互相污染清單。現改以「頂層 YAML key（天生唯一）或 `repo:` 值任一命中」匹配，範本說明頂層 key 才是識別鍵；向後相容既有 `repo:` 值寫法。

### Added
- **Codex 軌不可用時的降級規範 + 三軌 timeout**：SKILL.md 原教了 `subagent_type` 正確寫法，卻沒說 Codex 軌根本叫不到（未裝/環境缺）時怎麼辦。補：確認叫不到後降為單軌（B 軌記 `skipped: codex-unavailable`、預覽明講少一道）、A+B 兩軌都失效則不可自動 commit 須人工確認；background 審查軌逾時不無限等，告知使用者選「續等或以現有結果決策」，禁逾時自動當 PASS。

## [0.1.3] - 2026-07-04
### Fixed
- **署名防護從「假機制」升為真閘（機制級攔截）**：先前 `flow.sh` 僅在 commit 附近寫註解「HEREDOC 內禁止任何 AI 署名」，文件三處聲稱「腳本內已過濾」，但實際上 `$desc` 原樣進 commit、零過濾——屬「文件謊報機制存在」，比單純沒做更危險。現 `ship` 在 commit 前實際攔截（`assert_no_signature`）：命中 `Co-Authored-By|Generated with Claude|🤖|noreply@anthropic|Claude Code` 即 `exit 1` 不 commit；並拒絕多行 commit message（署名常見夾帶載體）。
- **敏感字掃描從「只印不擋」升為真閘**：先前 `analyze` 命中敏感字只 `echo HITS` 後正常結束、`ship` 不重掃，能否攔截全靠 AI 自願讀輸出。現 `ship` commit 前重掃 staged diff，命中即 `exit 1`，除非顯式帶 `--allow-sensitive`。`analyze` 仍為提示用途。

### Added
- **TOCTOU 防護（diff hash 校驗）**：`prepare` 記錄被審查的 staged diff hash，`ship` 重算當下 staged diff hash 並比對，不符即拒——確保實際 commit 的內容就是三軌審查看過的那份，防「審查後偷改 index 掉包」。commit+push 成功後自動清理該 hash。

### Changed
- 頂部語義說明與 `--help` Notes 改為與實作相符：明列 ship 會機制級攔截署名/敏感字/diff 掉包，不再只是「規範」宣稱。
