# Changelog

本檔記錄 qa-webwright 的版本變更，格式依 [Keep a Changelog](https://keepachangelog.com/)。

## [0.13.1] - 2027-01-02
### Fixed
- 遠端主機守門：PowerShell 指令只是把環境變數設成本機網址（例：`$env:VITE_API_URL='https://localhost:8099/'` 加一行列連接埠）時，不再因為括號判不準就擋。這種句子先拿掉，剩下的照原規則判，跟沒寫這一句結果一樣；別的主機、變數組的網址、後面有連線工具照舊擋

## [0.13.0] - 2026-12-24
### Changed
- 新增產品碼守門 guard-product-test-attr：在產品碼新增 data-testid、data-qa、data-cy、data-e2e 這類測試專用屬性，寫檔當下（Write／Edit／MultiEdit）就擋，提交時（流程腳本提交前看 staged、提交後看這次實際改了什麼）再查一次；主對話、實作代理與 QA 代理都管。有參數檔就啟動、不必另外設定，product_test_attr.enabled=false 才關閉。既有屬性照留、改值、移除都放行。規則文件拿掉「專案本來就有這慣例就可以加」的例外，QA 代理指示補上不改產品碼配合測試

## [0.12.0] - 2026-12-04
### Changed
- 缺參數檔時在使用當下偵測並提示建立：bootstrap 印 ACTION-REQUIRED: ask-user-create-config（說明缺檔時哪些檢查沒作用、建完預設開哪些閘），新增 qa-flow.sh init-config（既有 pytest 專案只補參數檔、tools/ 與 conftest 掛點，不建 feature、不動既有測試；舊版單一 catalog 改走 migrate）；瀏覽器早期提醒與寫測試資產 hook 在沒有參數檔時改為每 session 提示一次（原本早期提醒要參數檔才會啟動、資產 hook 完全靜默），各 hook 共用同一記號不重複提示；hook 提示改為先跑 bootstrap、只有印出 ask-user-create-config 才問使用者。只有 JS、沒有任何 pytest 資產的專案（與 bootstrap 決策訊號 js-existing 同一判準）不需參數檔，bootstrap 不另問、init-config 拒絕建立；有 pytest 資產的（含 tests/e2e 只有 JS 的混合專案）照 pytest-existing 問建立

## [0.11.0] - 2026-11-30

本版以一個長期使用本 plugin 的專案現行 QA 流程為正本逐項對齊：同名工具、hook、agent 與文件的行為改成與該專案一致；專案專屬的值（路徑、port、DB、模組名、分組規則、例外類別內容）一律改讀 `tests/e2e/qa-webwright.json`。目標是「只有 repo 原始碼的專案，裝上本 plugin 跑一次 QA，就長出同結構、可持續重用的測試資產」——一致的是結構、契約與閘；helper 名稱、連線寫法等專案程式碼各自長，長出的測試碼不保證能在兩個專案間直接互搬。

### Added
- **測試情境總覽報告**：新工具 `tools/coverage_overview.py`＋`qa-flow.sh overview [--out <路徑>]`。讀 `tests/e2e` 下每個資料夾的 `COVERAGE.md`（三欄「使用情境（白話）／白話使用情境／情境｜測試｜狀態」與四欄「使用情境｜預期結果｜測哪裡｜對應測試」兩種表頭；儲存格以未跳脫的 `|` 切分，去掉 `**` 與反引號），標記分成已覆蓋／部分（⚠️、🔴、xfail、skip）／未覆蓋（❌）／不適用或退役，產出單一自包含 HTML（KPI 六格、搜尋、狀態篩選 chip、分組＋可摺疊資料夾、深淺色、手機寬度可用、檔頭快照日期），預設 `tests/e2e/reports/coverage-overview.html`。分組讀 `overview.groups`（精確名優先、再最長前綴；鍵尾 `*` 只當前綴；沒設時依資料夾名第一段自動分組），站別讀 `overview.site_rules`（沒設時直接取「站別：」開頭那一行寫的站名（去掉反引號片段、括號內容與埠號，依 ＋、/、逗號、and 等切開（「與」「及」不切，含這兩字的整行當說明文字）；行首的 Markdown 清單、核取方塊、引言、標題符號與粗體照認，程式碼區塊裡的範例行不看（圍欄照 CommonMark 判；到檔尾沒關的圍欄分不出範例與真站別，標「未標」並點名）；只收最多 4 個、每個英數 20 字元或含中日韓字 8 字內的乾淨站名，寫成說明文字的整行不認、標「未標」並點名），不預設任何專案用語；命中多個站且沒設 `site_both_label` 時以「＋」相接）；沒設這兩段會印提示；沒有情境表的資料夾不列但會點名。SKILL.md 新增「測試情境總覽報告」節：何時產、指令、產完由主對話用 Artifact 發佈到 `overview.artifact_url`（同網址更新，沒有就新建並寫回設定檔）。
- **greenfield 骨架**：`qa-flow.sh scaffold <模組> pytest` 另建 `pytest.ini`、共用 fixtures 的 `conftest.py`、`helpers/`（`env.py` 站台設定與能力旗標、`identity.py` 身分反查、`db.py` 可插拔 connector、`api.py` 業務碼判定、`i18n.py`、`console_gate.py`）、`targets/localhost.toml`、`tests/e2e/README.md` 與 `tests/Project_Detail/` 知識層（PROJECT.md 路由中心、environment.md、CHANGELOG.md）；缺檔才建、不覆寫。新子指令 `qa-flow.sh init-knowledge`；`bootstrap` 缺知識層入口時印 `ACTION-REQUIRED: init-knowledge`；骨架待填值印 `ACTION-REQUIRED: fill-env`，由 QA 從 repo 推回並記出處。不預設複製的範例 helper 放 `templates/examples/`。
- 新命令 `/qa-webwright:stop`：只關本 session 起的開發服務，別人起的只列不關；`qa-flow.sh smoke-stop --service <名>`（可重複）只停指定服務。
- 新工具：`tools/run_batch.py`（批次 runner：探針、續跑、環境閘中止判定、逾時）、`tools/i18n_key_check.py`（譯文 key 存在性離線檢查）、`tools/i18n_migrate.py`（顯示文字定位器改寫成 i18n key）。
- 新 hook：`guard-qa-report.js`（SubagentStop：QA 回報缺反向分支逐條、以讀碼推論代替實跑、對照表或已讀清單缺項就擋回補報）、`guard-service-registry.js`（服務登記簿：殺或借用別的 session 起的 port 要放行標記並留稽核）；共用 `hooks/lib/runs-pytest.js`（判讀啟動腳本鏈是否在跑 pytest）、`lib/dispatch-judge.js`（派工單品質判準）、`lib/service-registry.js`。
- `hardcode_check.py`：例外類別正本 `--list-categories`、標籤格式 `# SCAN-REVIEWED: safe[<類別>] — <理由> — 證據 <產品端檔>:<行>`（證據檔:行要真的存在）、D 類代碼樣式、F 類 uppercase_alias 判準、全域單例表、跨身分 helper、I 類禁用函式與禁寫表、H-OTHER 身分欄位、修法文案可設定；baseline format 2。
- conftest 掛點：每輪開跑前的衛生閘（`hygiene_gate`，有新增阻擋類整輪中止）、批次名後綴、「最後執行」排除批次。
- 參數檔新段與鍵：`overview`、`env_prefix`、`targets_dir`、`api`、`landing_gate`、`early_nudge`、`knowledge_gate`、`report_gate`、`service_registry`、`hygiene_gate`、`batch`、`hook.quiet_failopen`、`coverage.count_mode`／`xfail_collect`／`skip_dirs`／`include_root`、`catalog.columns`／`static_sections`／`locked_source`、`runs.*`、`pretest.follow_scripts`／`exempt_dirs`／`module_name_like`／`source_map`／`file_from_port`、`command_guards[].allow_values`／`allow_hosts`／`allow_marker`／`require_cwd_under`、`dispatch_gate.profiles`／`acceptance`／`compare_table`／`report_back`、各段 `message_extra`；`qa_config.py` 補型別檢查，壞型別 exit 2。環境變數 `QA_WEBWRIGHT_CONFIG` 讓工具改讀另一份參數檔。
- qa-engineer agent 併入通用規則：開工前必讀與末行已讀清單、案例從程式碼推、缺格先回報、各層齊了再測、情境表逐列三態、可不測不可不報、audit 輸出貼回報、新坑寫回知識層；派工範本新增【背景】【已知的坑】【對照表】【驗收條件】格，三份（SKILL.md、qa-run.md、agent）逐字一致。
- 方法論：派工前驗環境歸屬（指揮官側）、長測試前景一次跑完、主 Agent 收報告查磁碟驗收、派工單寫法紀律；pitfalls 補 hot reload 與背景連坐殺、停跑測先確認程序。
- 範例 `templates/examples/identity_swap.example.py`：被測服務只在啟動時讀身分設定時，以指定身分重啟本輪自己起的服務、離開時一律以預設身分重啟還原（起不來也會收掉已起的程序）；找不到執行檔或起不來直接 fail（不 skip）；重啟後向服務查實際身分對帳，沒填對帳端點也 fail（沒對帳不能當成切換成功）；port 已被別的程序佔用就不重啟；測試行程結束（含被中斷）時以 atexit 收掉本輪起的服務，連跑兩次不留孤兒程序。
- 主 Agent 收報告的驗收補兩項：總覽報告存在且晚於派工（沒有就自己跑 `qa-flow.sh overview` 補產再發佈）；新增的 test 都標了 P0／P1／P2 等級 marker。qa-engineer Phase 2 完成判準與 test-plan-design.md 同步要求標等級。
- `qa-flow.sh` scaffold／bootstrap／migrate：參數檔的 `browser_guard.deny_hosts_regex` 還是範例的佔位網域時印 WARN（比不到任何真實主機＝沒有守門）。

### Changed
- `gen_catalog.py`：預設 10 欄（含「未登記⚠️」），情境數口徑 all_rows；`drift_check.py`、`runs_db.py`、`skip_audit.py`、`i18n_locator_check.py`、`run_by_folder.py`、`sweep_residue.py`、`env_gates.py` 的判準與輸出對齊正本專案。
- `hardcode_check.py`：E／H 兩類預設對所有表 fail-closed（`write_scope:"listed"` 才只看 biz_tables）；docstring 自由文字覆核註記、整檔豁免、`finally:` 豁免移除；只認「查無分支」裡的自種，函式開頭無條件造資料不放行後面的 `LIMIT 1`；G-REVIEWED 預設寬鬆（`g_reviewed_strict` 開嚴格）。
- `qa-landing-gate`、`qa-early-nudge`、`project-knowledge-gate` 改成參數檔該段 `enabled:true` 才啟動；`dispatch_gate:{}` 不再套預設八項；`hook.enabled=false` 關閉所有 hook。scaffold 建立的參數檔預設開啟上述各段。
- 所有閘的內部故障改為出聲（「這次沒檢查到」），可用 `hook.quiet_failopen` 改回靜默；長輸出上限 9,400 字元。
- 衛生閘可接專案自有稽核工具（`hygiene.tools`），逾時、預算用完、工具崩潰時出聲。
- `guard-pretest-env` 追蹤啟動腳本鏈、`tests/e2e/tools` 自測豁免、由被測 port 反查原始碼與副作用防線檔；`guard-qa-before-commit` 用 `-z` 讀檔名、Skill 路徑專屬放行語法、staged 禁止檔；`guard-report-output` 預設過程檔副檔名收斂。
- 骨架 `COVERAGE.md` 不再預建空的「🔒 鎖定 bug」表（all_rows 口徑會把空表表頭算成一列情境，與正本專案的骨架一致）；要鎖定缺陷時再加該節。
- `hardcode_check.py` 註解拿掉像 DB 帳號的範例字面值：專案的 DB 登入守門會讀被執行腳本的內容，把它當成錯誤帳密而擋下整支工具。新增回歸測試：會被複製進專案執行、又提到 DB 用戶端字樣的腳本，不得含像帳密的字面值。
- `coverage_overview.py`：e2e 根目錄下一份 `COVERAGE.md` 都找不到時改為 exit 1 並指出找的路徑，不再產出 0 條情境的空報告（直接執行 plugin 本體又沒設 `QA_E2E_ROOT` 時，舊行為會把 plugin 自己的目錄當成 e2e 根，安靜地產出空總覽）。
- `tests/test_docs.py` 版本常數改 0.11.0；`tests/test_greenfield_flow.py` 改照 10 欄 CATALOG 取欄；`tests/test_review_fixes.py` 的 B09、CR19_03 改成與正本一致的新行為。

### Fixed
- 共用狀態檔並行讀改寫會互蓋：新增 `hooks/lib/file-lock.js`（`<檔>.lock` 獨占建立＋過期接手；Windows 鎖檔刪除待決時的 EPERM／EACCES／EBUSY 視同有人在用、等待重試；收尾只刪自己那把鎖），服務登記簿（`lib/service-registry.js` 的 `update()`、`guard-service-registry.js`）與導向限速（`guard-browser-nav.js`）的「讀→改→寫」都在鎖內做，拿不到鎖照各閘原本的 FAIL-OPEN 放行；範例 `side_effect_budget.example.py` 的額度計數改成鎖內讀改寫＋原子替換，等不到鎖就讓該請求失敗，不放超額的信出去。
- 骨架 `helpers/db.py`：sqlcmd 密碼改由子程序環境變數 `SQLCMDPASSWORD` 傳入，SQL 改寫進帶 BOM 的暫存檔以 `-i` 執行、跑完刪除，兩者都不再出現在命令列（同機器的人看得到程序命令列；SQL 裡常內嵌測試資料。沒有 BOM 時 sqlcmd 依主控台字碼頁讀檔，中文會變亂碼且照樣成功）；查詢結果不再 strip 欄位、不再丟空行——sqlcmd 輸出的前後空白就是欄位值，舊寫法會把 `N'  a'` 讀成 `a`、把單欄空字串那一列整列丟掉。
- `coverage_overview.py`：實際路徑落在 e2e 根目錄外的 `COVERAGE.md`（symlink／junction 指出去）略過並點名，不收進可發佈的報告。
- 憑證信任改成同一條判準——只對本機（localhost、127.x、::1、*.localhost；DB 另含 `.`、`(local)`）放寬，遠端照常驗憑證與主機名，要放寬得在設定檔明寫：`env_gates.py` 與 `smoke.py` 的 HTTP 探測（逐跳判斷：本機服務導向遠端時，遠端那一跳照常驗憑證，不沿用本機的寬鬆設定；兩者共用 `env_gates.scoped_opener()`）；骨架 `conftest.py` 的瀏覽器與 API 請求（`[browser] ignore_https_errors` 沒寫時依網址判斷，原本預設一律略過；瀏覽器在 Chromium 改用只放寬本機的 `--allow-insecure-localhost`，見下方 Fixed 末條）；骨架 `helpers/db.py` 的 sqlcmd 與 ODBC 連線（原本一律帶 `-C`／`TrustServerCertificate=yes`，改為本機或 `db.trust_server_certificate: true` 才帶；`extra_args` 裡的 `-C` 不再算數）。判斷集中在骨架 `helpers/env.py` 的 `is_local_host()`／`tls_relaxed()`。
- `guard-qa-report.js`：回報點名的報告檔路徑也認 macOS／Linux 的 `/` 開頭絕對路徑（原本只認 `C:\`，其他平台的報告檔不會被讀，完整回報會被誤擋）；只讀實際位置（解開 symlink 後）落在專案目錄或系統暫存目錄內的檔，別處的 .md／.txt 不讀進來，被擋時的引句也不會帶出那些檔的內容。
- `project-knowledge-gate.js`：判斷「讀過入口檔」要求入口相對專案根的整段路徑（`tests/Project_Detail/PROJECT.md`）相連出現，前面接專案根資料夾名、`./` 或相對寫法的開頭。原本只比檔名（子目錄時目錄名與檔名分散在同一行也算），讀別處的同名檔、或別處同名的 `Project_Detail/PROJECT.md` 都會過關。
- `guard-command-rules.js` 的 `allow_hosts`：主機與寫入判斷改用新的共用模組 `hooks/lib/remote-targets.js`，解析段落與來源專案的遠端主機守門同一份——只看會發出網路請求的指令（curl、wget、Invoke-WebRequest／irm、HTTPie、ssh／scp、同指令內嵌的 python／node 網路程式碼），包裝層（bash -c、powershell -Command、cmd /c、eval）遞迴判讀，工具名帶路徑或 `.exe` 照認，前置的 env／sudo／nice／timeout 連同帶值的選項一起略過（`sudo -u qa curl …`、`env --unset VAR curl …`；短選項照 getopt 規則可合併、值可黏寫：`sudo -nu qa`、`sudo -uqa`），選項照各工具的規則解析（curl 短選項群 `-XPOST`／`-dfoo`／`-sSo out.json`、長選項 `--url=host`／`--request=DELETE`、PowerShell 的 `-Uri:host`／`-Method:Post`），沒寫 scheme 的目標（`curl host/x`、`curl prodbox/api`）也檢查，shell 重導向的目的檔不當主機；`readonly_hosts` 的寫入判斷由解析結果決定（`-G` 例外），`write_regex` 改成額外再認的寫法。原本只認 `scheme://host` 與 ssh／scp，寫入只靠幾條 regex，`curl.exe host`、`--request=DELETE`、`-Method:Post` 都判不到；echo、grep 這類只讀文字的指令裡出現網址也不再誤擋。
- `lib/runs-pytest.js`：餵給 python／shell 的 heredoc 前面帶環境變數設定或包裝指令（`env FOO=1 python - <<EOF`、`FOO=1 bash <<EOF`、`env -u VAR`、`env --unset VAR`、`sudo -u user`、`nice -n 10`、`timeout 30`、nohup、time、command；吃值的選項逐指令列）時也認得出來，裡面跑 pytest 會觸發環境閘；選項的寫法規則彼此互斥，帶大量選項的指令不會讓判斷卡住。直接下的指令（`sudo --user qa python -m pytest`、`doas -u qa pytest`）同樣認得；`exec` 帶選項（`exec -a 名稱 python - <<EOF`、`-c`、`-l`）接的 heredoc 也認得；指令位置除了行首與 `| ; & ( {`、`then`／`do` 之後，也認 `else`／`elif`、case 分支的 `)`、`!`、反引號、`coproc`、`xargs`（含選項）之後（原本 `else python - <<EOF` 這類寫法跑 pytest 不觸發環境閘）。包裝指令（env／sudo／doas／nice／timeout／time／command／exec／nohup）的旗標、吃值的選項清單與 getopt 解析規則集中在新的 `hooks/lib/wrap-opts.js`（`time -p curl …`、`command -p curl …` 的旗標不再被當成執行檔；`env -S` 與黏寫的 `-S"…"`／`--split-string=…` 的值當成指令遞迴判讀，主機判斷與 pytest 偵測都認），`lib/remote-targets.js` 的主機判斷、`lib/runs-pytest.js` 的 heredoc 指令位置與斷詞走訪三處共用同一份（原本三處各列一份，長選項帶獨立值、合併短選項在其中幾處認不得；清單是無原型物件，名叫 constructor、toString 的指令不會被誤認成包裝指令）。
- `env_gates.py` 的 `require_equal`：值不同時，網址照印（內嵌帳密與 token 類參數遮掉），其他值只印長度——比對對象可能是 token、密碼；比對時只有網址忽略尾斜線，其他值（`abc` 與 `abc/`）照原樣比。
- `i18n_locator_check.py`：判斷 `re.compile(...)` 是不是雙語寫法時，先把字串還原成 Python 的值，再照正規表示式語法切頂層選項；跳脫的 `\|` 與字元類裡的 `|` 不再被當成「或」，只有中文的定位器不會被誤放行；豁免只及於那個 re.compile，同一個呼叫另有寫死的中文（`page.locator("text=中文", has_text=re.compile("中文|English"))`）照報。
- `i18n_migrate.py`：判斷 helper 是否已 import 改比語法樹（模組層的 import 陳述），註解或 docstring 提到同一句不再算已 import（原本會漏插，改寫後執行時 NameError）；插入點放在模組 docstring 與 `from __future__ import` 之後（原本沒有 docstring 時插在檔案第一行，有 future import 的檔改寫後編譯失敗）。`--apply` 不改寫 symlink 檔與實際位置不在測試目錄底下的檔（含 Windows junction 帶進來的），列出略過清單（原本原地改寫會跟著連結寫到目錄外）。非 UTF-8 編碼的測試檔（例：宣告 `coding: cp950` 的舊檔）整檔跳過並列出，原本以替換字元讀進來再寫回 UTF-8，`script_class` 設成會比對到 ASCII 的範圍時，檔內中文註解與字串會永久變成亂碼。
- `run_batch.py`：等探針期間持續收手上已結束的平行項目，命中環境閘就停（rc 4），過了 `--deadline` 也停（rc 5），之後都不開下一項（原本等探針期間結束的項目要到後面才被發現、下一項已經開跑；探針一直失敗時會等到上限才以「探針中止」收場；截止時間在等探針期間不檢查）。探針等待上限改以實際經過時間計（原本只累加 sleep 的秒數，探針本身每次要跑很久時實際等待遠超過 `probe_wait_s`）。
- `guard-qa-dispatch.js` 的例外類別檢查：設定改為 `dispatch_gate.params.data_source.category_source: true`，類別正本固定由專案的 `tests/e2e/tools/hardcode_check.py --list-categories --json` 讀，與來源專案相同；不再執行設定檔給的任意指令（hook 在派工時自動執行，設定檔裡的指令不該在使用者沒下指令時被執行）。
- `i18n_key_check.py`：預篩認得函式名與括號之間有多個空白或 tab 的呼叫（`i18n_t  ("x")`），這種檔不再被整檔略過；只有動態組 key 的檔也要對得到 `i18n.key_dirs`，對不到照樣列為「沒驗」並 exit 2（原本這種檔在路由檢查前就被略過）。
- 骨架 `targets/localhost.example.toml`：`[browser] ignore_https_errors` 不再寫死 true（改成註解）——用 `QA_BASE_URL` 把預設目標改指到遠端站時，遠端照常驗憑證；本機仍自動放寬。骨架 `helpers/env.py` 的 `re.split` 改用關鍵字參數（Python 3.13 棄用警告）。
- 骨架 `helpers/db.py` 的 sqlcmd 參數替換：字串字面值、引號識別字、註解裡的 `?` 不再被當成佔位符。
- 0.10 寫出的 baseline 升版後照認：`skip_audit`（0.10 指紋含類別）、`drift_check`（0.10 資料夾段帶尾斜線）、`i18n_locator_check`（0.10 指紋是整個呼叫，現在預設改看該行）這三支的指紋組成改了，共用模組 `baseline.py` 新增 `upgrade()`，各工具對當下每一處命中算出它的 0.10 版指紋，`--baseline` 先把舊版指紋換成本版再比，`--write-baseline` 換過的不算新增並印出「[轉換]」。原本升版後所有存量都會被當成新增而擋下。`hardcode_check` 的指紋格式沒變（清單格式轉計數式另有轉換）。
- `command_guards` 的 `require_cwd_under`：`cd` 的目標含變數或命令替換、執行目錄靜態算不出時改為擋下並說明（原本直接略過目錄限制，用 `cd "$X"` 就能繞過）。`require_cwd_under` 與 `require_env` 改成對 `when_regex` 的每一處命中各判一次、只算那一處之前的 `cd`／`export`（原本只看第一處命中的目錄，環境變數則整條指令任何位置設過都算：`cd wt/a && dotnet run; cd ../../main && dotnet run`、`pytest; export X=1` 都會放行）。
- `allow_hosts` 的變數代入：同名變數的每個字面值各判一次，不分指派在使用點前後——迴圈本體、函式本體、重複的命令替換會在後段指派之後再執行（`B=允許主機; for …; do curl "$B"; B=禁用主機; done`、`f(){ curl "$B"; }; f; B=禁用主機; f`），只看前面最後一次會放行；使用點之前沒有任何指派時另記一筆無法判斷（`curl "$H"; H=允許主機` 的 `$H` 可能來自環境，擋下）；多個變數的組合超過 32 組時改成每個值至少判一次。原本取整條指令最後一個值，`B=禁用主機; curl "$B"; B=允許主機` 會放行。
- `allow_hosts` 的變數代入：一行串接時跟在關鍵字後面的指派（`if …; then B=…; fi`、`for …; do B=…; done`、`until`／`while`／`select` 的 `do B=…`、`! B=…`、`time B=…`）也收進候選值。原本只認出現在指令開頭的 `X=值`，`B=允許主機; if true; then B=禁用主機; fi; curl "$B/x"` 會放行；只在 then／do 裡指派允許主機再使用的寫法原本被判成算不出而擋，現在照值判。用其他方式改值的寫法（`B+=…`、`eval`、`printf -v`、`read`、PowerShell 的 `Set-Variable`、`+=`、型別指派、splatting）不認，寫進模組檔頭的已知限制。
- `hardcode_check.py` 的 I 類（禁用 helper 呼叫）：只認語法樹上真正的呼叫，名稱只出現在行尾註解或一般字串裡不再算命中（原本以整行文字比對，`x = 1  # 舊寫法 <禁用名>( 已不用` 會被擋）；跨行的 `obj` 換行後接 `.<禁用名>(` 記在名稱所在那一行；檔案有語法錯誤、解析不了時照原本整行比對（多擋、不漏放）。與來源專案正本同步修改。
- `coverage_md.py`：情境表頭與 xfail 表頭改看第一格內容判斷：第一格以表頭字開頭、且緊接的不是文字字元才算表頭（後接括號說明、空白、冒號、斜線都算，如「使用情境（白話）」「使用情境 / Scenario」「測試函式：」）。表頭寫成不帶空格的 `|使用情境（白話）|測試函式|覆蓋|` 也認得（原本只認 `| ` 後面有空格的寫法，緊湊表頭會被 all_rows 口徑算成一筆情境、xfail 匯集也把表頭當資料列）；資料列第一格剛好以表頭字開頭（「測試函式庫升級後仍可登入」）照算（原本以開頭比對，這種列會被當表頭丟掉）。與來源專案正本同步修改。
- 骨架 `helpers/console_gate.py`：寫進 `reports/console/*.jsonl` 的訊息內文也遮罩——內文裡的網址去掉查詢字串與內嵌帳密（結尾的 `:行號:欄` 保留），沒有 scheme 的相對路徑（`/api/x?code=…`）查詢字串換成 `…`；`Cookie`／`Set-Cookie` 的整串 `k=v; k=v`、`Authorization`／`Proxy-Authorization` 的 scheme 加憑證（`Token …`、`ApiKey …`、`Digest a=1, b=2`、值帶引號的 `Digest username="x", response="y"`）遮成 `***`，同一行後面的內容照留；`Bearer`／`Basic`／`NTLM`／`Negotiate` 憑證、JWT，以及 token／password／secret／api key／secret key／access key／private key／subscription key／functions key／credential／session、session id（含 `Session ID`、`sess_id`）／sid／otp／passcode／sig、signature／hmac／aspxauth 這類鍵（鍵名後可帶數字，如 `X-Hub-Signature-256`）（可帶前綴，如 `client_secret`、`x-api-key`、`userToken`、`AWS_SECRET_ACCESS_KEY`）後面的值遮成 `***`：引號包住的值整段遮（含有空白、跳脫引號也一樣；字串化兩次的 JSON `\"password\":\"…\"` 也認得），Cookie 名稱多數形（`.AspNetCore.Cookies=…`）也遮；Cookie 值中間帶引號（`a="x"; b=c`）整串照遮，沒加引號的值中間夾引號（`password=abc'def`）也整段遮；引號值超長或沒閉合時從引號遮到行尾（長度上限只為防回溯，不會變成只遮前半），連線字串 `Password=…;` 遮到分號為止（原本只遮網址欄，console 訊息原文照寫）；baseline 比對仍用原文。網址欄改用 `shown_location()`，`網址:行號:欄` 整串當一個位置處理。遮罩函式在 `helpers/env.py`，十萬字元的長字串也在 0.1 秒內處理完（不因比對回溯變慢）。與來源專案正本同步修改。
- `i18n_key_check.py`：`i18n_t(b"…")` 這類 bytes 字面（單一或相鄰相接）改算動態、不驗，原本相接時會丟 `TypeError` 中止整次檢查。與來源專案正本同步修改。
- `i18n_migrate.py`：跨行寫的 `assert (…)` 與 `expect(…)` 整個陳述都不改寫，原本只保護斷言的第一行，後面幾行的定位器會被換成 key。檔案解析不了時照原本逐行判斷。註解、單獨成句的字串（docstring）、以及內文寫著定位器的字串（說明文字裡的範例 `'page.get_by_text("儲存")'`）不改寫，原本這些地方的範例也會被換成 key；字串本身就是定位器參數的（`"text=儲存"`）照改；f-string 只看文字部分，插值 `{…}` 裡的定位器照程式碼改寫。檔內有 NUL 字元時跳過該檔（原本 Python 3.13 斷詞丟 SystemError，整次執行中斷）。與來源專案正本同步修改。
- `hardcode_check.py`：參數檔 `hardcode` 區段寫錯型別一律回 exit 2，不丟 Traceback。逐一檢查並指出欄位的有 `alias_context`、`alias_min_len`、`review_categories[].aliases`、`review_categories[].release` 的 `verbs`／`exclude_verbs`／`tables`／`forbidden_tables`、`global_singletons[].keys.<欄>`（原本丟 TypeError／AttributeError／ValueError）；其他沒逐一檢查到的欄位，設定階段丟出的這類例外也一律轉成設定錯誤，訊息附出錯的程式位置（取最後一個不在標準函式庫的位置；參數檔確認無誤時，可據以判斷是工具本身的錯）。`coverage.file`／`catalog.file` 寫成空字串、`.`、或以 `/` 結尾時回 exit 2（原本 gen_catalog、drift_check 丟 FileNotFoundError／PermissionError）。
- `allow_hosts`：port 段是變數的任何寫法（cmd 的 `%PORT%`、`!PORT!`、`%~1`，PowerShell 的 `$env:PORT`、`$script:port`，bash 的 `${PORT:-80}`）都照樣取出冒號前的主機判斷（原本只認列舉的幾種，其餘抽不出主機、整個目標被略過，等於放行）；主機段抽不出時（cmd 延遲展開的 `https://!HOST!/`、其他沒列到的變數寫法）一律判成無法判斷而擋，不再靠列舉變數符號判斷，只有 `file:` 網址不算；HTTPie 的 `:3000/x` 簡寫明確當成本機。與來源專案正本同步修改。
- `lib/runs-pytest.js`：heredoc 的指令位置另認行首縮排（`  python - <<EOF`）與 `if`／`while`／`until` 的條件位置（`if python - <<EOF`，含接在 `then`／`do`／`else` 之後的 `then if python - <<EOF`），原本這些寫法裡跑 pytest 不觸發環境閘；`echo if python …` 這類文字照舊不算。xargs 選項的判讀不分大小寫，`-I`／`-i`、`-E`／`-e`、`-L`／`-l`、`-P`／`-p` 分不出來，空一格的值改成選擇性（`xargs -p python - <<EOF` 不會把 python 當成選項值吞掉）。與來源專案正本同步修改。
- `lib/runs-pytest.js` 斷詞（主機判斷與 pytest 偵測共用）：PowerShell 引數位置的 `(…)`、`@(…)`、`@{…}`、`{…}` 整段當成一個值，內容另外遞迴判讀；原本當成分組符號，`Invoke-RestMethod -Method Post -Headers @{a=1} -Uri <網址>` 的網址被切到另一條沒有執行檔的指令，整條判成沒有目標而放行。與來源專案正本同步修改。
- `drift_check.py`：情境表「測試函式」欄只寫裸函式名（整格沒有檔名與說明文字）、而整個 e2e 都沒有同名函式時報成幽靈（`?::函式名`），原本只認帶檔名的完整寫法，文件宣稱有測試、實際沒有也照樣通過。與來源專案正本同步修改。
- `i18n_key_check.py`：只有動態 key 的檔也先載入對到的譯文檔，譯文檔遺失或壞掉照樣 exit 2（原本因為沒有字面 key 而回報成功）；與來源專案正本行為一致。
- `i18n_migrate.py --apply`：改寫結果先寫同目錄暫存檔再取代原檔，寫入中途失敗（磁碟滿、中斷）不會留下截斷的測試檔。與來源專案正本同步修改。
- `run_batch.py`：探針等待上限從第一次失敗那次探測的開始時間起算（原本從那次探測結束才算，單次探測最多 120 秒不計入上限）。
- 骨架 `helpers/api.py`：`assert_business_ok` 失敗時斷言訊息裡的後端訊息先遮罩再輸出（後端回顯的 token、密碼、連線字串不會寫進 junit 報告），遮法同 console 訊息。
- 骨架 `README.e2e.example.md` 與 `qa-flow.sh` 的安裝提示：註明 Windows 把 `python3` 換成 `python`（原本只在第一行註明，`python3 -m playwright install` 在 Windows 典型安裝下找不到指令）。
- `coverage_overview.py`：沒設 `overview.site_rules` 時的站別說明檢查只看真正收進報告的資料夾；`COVERAGE.md` 是指到 e2e 根目錄以外的連結時不再打開（原本外部檔讀不到或不是 UTF-8 會讓整份報告失敗）。
- `hardcode_check.py`：`write_scope="listed"` 時，E''（呼叫會寫 DB 的共用函式）的寫入也只看 biz／骨架表，與 E 類直接寫入同一套範圍（原本共用函式寫範圍外的表，呼叫它的測試照樣被擋）。
- 範例 `templates/examples/ui_lib.example.py`：下拉選單可見後要找的選項也等它出現（選項晚於選單渲染時原本會誤判找不到）；`click_tab` 找不到時丟帶名稱的 AssertionError（原本是看不出找什麼的逾時錯誤）。
- `hardcode_check.py`：原始碼一律只在 `\r\n`、`\r`、`\n` 換行（與 Python 相同）。原本用 `splitlines()`，檔內有換頁、NEL、U+2028 等字元時多斷行，說明文字旗標與語句範圍跟語法樹行號錯位：呼叫後接 docstring 的真呼叫漏判、只在 docstring 提到名稱的誤報，E 類資料庫寫入也會漏判。這類檔的行號改照 Python 行號回報。與來源專案正本同步修改。
- SKILL.md 主 Agent 驗收「本輪新增的測試都帶等級 marker」：改用 `pytest --collect-only -m "not P0 and not P1 and not P2"` 逐支列出沒標的測試（原本用 `grep -L` 看整個檔，同檔已有一支帶 marker 時新增沒標的會漏掉）。
- `allow_hosts` 的 HTTPie 判讀：`name==value` 是查詢參數，不算寫入（原本被當成送出資料，對唯讀主機的正常 GET 被擋）。網址改取第一個像網址或主機的位置參數，選項表沒收的帶值選項的值跳過續找；選項表補 `--max-redirects`、`--max-headers`、`--default-scheme`、`--response-charset`、`--response-mime`、`--ssl`、`--ciphers`（原本 `http --max-redirects 5 https://主機` 把 `5` 當網址、真正的網址被當成資料項而沒判主機）。
- `env_gates.py` 的 HTTP 探測：預期就是 4xx／5xx（`expect_status: 401`）時，回應本文照讀，`expect_regex` 照比（原本錯誤回應的本文被丟掉，設了 `expect_regex` 就一律判失敗）；探測失敗訊息與 `smoke.py` 的「被導向」訊息裡的網址一律經 `env_gates.shown_url()` 遮掉內嵌帳密與 token 類參數。
- `i18n_migrate.py` 檔頭說明：`:has-text("…")` 只認外層與內層引號不同的寫法，內層引號用反斜線跳脫的留人工（原說明寫成支援，與實際不符）。
- 骨架 `helpers/db.py`：註明 sqlcmd 文字輸出的限制——欄位值含換行時一列會被印成好幾行、這裡分不出來，要讀回這類欄位改用 pyodbc 或在 SQL 端先換掉換行。
- 參數檔的秒數欄位（名稱以 `_s` 結尾：`batch.probe_wait_s`、`dir_timeout_s`、`hygiene_gate.timeout_s`、`browser_guard.rate_limits[].window_s` 等）設成負數時，讀設定就 exit 2 明講。原本 `probe_wait_s` 負數會讓 `run_batch.py` 無限重探（累計等待不增反減、永遠到不了上限）；`run_batch.py` 另把間隔夾成至少 0.05 秒。
- 骨架 `helpers/i18n.py`：沒設 `<前綴>I18N_DIR` 時讀目標設定檔明寫的 `[source] i18n_dir`（相對 repo 根）。原本只有設了 `QA_TARGET` 才回填環境變數，走預設目標時設定值讀不到、一律報「未設」。
- `coverage_overview.py`：資料夾清單與覆蓋文件檔名改用與其他稽核工具同一份（`coverage_md.audit_folders`、`coverage.file`），根資料夾依 `coverage.include_root` 收、`coverage.skip_dirs` 略過（原本寫死只讀子資料夾的 `COVERAGE.md`）。
- `run_batch.py`：清單裡的額外變數（`KEY=VALUE`）寫進 `summary.jsonl` 時，名稱像 token／密碼的值與網址內嵌帳密照命令列同一套規則遮掉（子程序照樣拿到原值）。
- 骨架 `helpers/console_gate.py`：寫進 `reports/console/*.jsonl` 的 HTTP 錯誤網址去掉查詢字串與內嵌帳密（查詢字串常帶 token）；baseline 比對仍用完整網址。
- `coverage_overview.py` 內嵌進 `<script>` 的資料：所有 `<` 一律轉成 `\u003c`（原本只轉 `</`）。
- `install_tools.py skeleton`：直接呼叫時也驗 feature 名稱：只收英數字、`_`、`-`（不能含路徑，也不能含 `.`；`qa-flow.sh` 會先把 `.` 換成 `_`），不合法時一個檔都不建；feature 名稱數字開頭（`2fa`）時 Page Object 類別名補 `Feature` 前綴（原本產生 `class 2faPage`，無法匯入）。
- 測試範例與自測裡照抄來源專案的資料表、欄位、單據代碼、回呼路由、helper 函式名、模組名、資料夾名與畫面用語改成中性名稱（含寫死值檢查自測與其工具註解、派工閘註解、方法論與踩坑文件；清點方式是把 plugin 的識別字與來源專案的識別字取交集、濾掉通用函式庫也有的，再逐一判讀）；`test_review_fixes.py` 的 H3 禁用語彙補上這一類，之後帶回來就會紅。
- `install_tools.py status`：「最新」改成版號與內容都跟 plugin 本體相同才算；同版號但內容不同（例如發版前先裝過）顯示「可更新」。
- 衛生閘（`guard-test-asset-hygiene.js`）：改到 drift_check 不稽核的資料夾（`coverage.skip_dirs`，預設 tools、reports、_reports、outputs、node_modules、helpers）裡的檔時不跑 drift_check，不再白白提示「沒驗到」。
- `allow_hosts`：網址從檔案讀入的寫法（curl `-K`／`--config`、wget `-i`／`--input-file`，含併寫的 `-qi`、`-nvi`、`-ni`）目標主機靜態算不出，改為擋下並請改成把網址直接寫在指令上（原本視為沒有目標而放行）。主機段來自變數或命令替換而同一條指令裡沒有字面指派（`read H`、`$(…)`、反引號、`${BASE}`、PowerShell `$env:API`）也一樣擋下（原本直接略過＝放行，任何沒列舉到的指派寫法都繞得過）；`export`／`declare -x`／`readonly`／`local`／`typeset` 後面的字面指派照樣代入判斷；帳密段、port 段或路徑段的變數不影響主機判斷（`http://localhost:$PORT/x` 照判 localhost；原本 `https://u:$PW@主機` 會被當成算不出主機）；無協定的寫法主機段夾變數（`prod.example.com$X/x`、cmd 的 `blocked%HOST%.example.com/x`）也判成算不出。
- `install_tools.py skeleton`：寫入前確認實際位置仍在 `tests/e2e`（知識層檔在專案根）底下，feature 資料夾、`helpers/`、`targets/` 任何一層是連到外面的 symlink／junction 就拒絕寫入（原本只檢查 `tools/`，合法的 feature 名稱也能經由既有連結寫到目錄外）。新檔以獨占方式建立：檢查之後、寫入之前才冒出來的同名檔照樣保留不覆蓋（原本檢查與寫入分兩步，中間出現的檔會被蓋掉）；寫到一半失敗（磁碟滿、權限）時刪掉剛建的半截檔，重跑會重建（否則會被當成「已存在」而永遠不補）。
- 範例 `side_effect_budget.example.py`：判斷請求是否打到本機改用 `helpers/env.py` 的 `is_local_host()`（認 `[::1]`、`127.x`、`0.0.0.0`、`*.localhost`）。原本以子字串比對 `://localhost`／`://127.0.0.1`，`[::1]`、`127.0.0.2`、`0.0.0.0` 這類本機位址漏擋，網址含這段字樣的遠端請求（`https://localhost.example.com/`、查詢參數帶 `?next=http://localhost/`）被誤擋。
- 骨架 `helpers/env.py` 沒有 `tomllib` 時的備援 TOML 解析：段落表頭後接註解（`[browser]  # 瀏覽器設定`）照認段名；表頭格式不對時丟 ValueError 指出哪一行（原本整行當段名，註解被併進段名、該段的設定一律讀不到）。
- `project-knowledge-gate.js`：入口檔改以參數檔所在的專案根為準（與啟動判定同一個根）；原本從子目錄啟動時參數檔在上層被找到而啟動，入口卻在子目錄找、找不到就整個 session 永久放行。
- `command_guards` 逐處判斷 `require_cwd_under`／`require_env` 時，收集命中處沿用 `when_regex` 預設的不分大小寫（原本逐處收集只用 g 旗標，大寫寫法的指令整條規則被略過）。
- `run_batch.py`：清單每行的 `KEY=VALUE` 也套用到探針（原本只套到 pytest，各行指到不同目標時探針探的是共用環境）。
- `run_batch.py`：清單裡同一個名稱出現兩次（例如同一資料夾以不同環境各寫一行；只差大小寫也算，大小寫不分的檔案系統上是同一個結果檔）讀清單時就 exit 2 明講。結果檔與續跑都以名稱區分，原本兩行會互蓋結果、續跑時第二行被當成已跑過。分成兩份清單時，輸出目錄裡已有同名但目標或環境不同的結果也 exit 2，請改用不同的 `--out-dir`（原本會把第二份當成已跑過而略過）；被遮罩的值（token、密碼）不同也算不同（以本機金鑰 `~/.qa-webwright/resume.key` 對原值做 HMAC 簽章比對，金鑰第一次用到時自動產生（建立當下就只有本人可讀，兩支同時第一次執行不會互蓋）、不放在輸出目錄，summary 不寫明文；金鑰讀寫不了時該筆不記簽章、不中斷；換一台機器或金鑰被刪後續跑，被遮罩的值會被判成不同而 exit 2），名稱只差大小寫也算同名。
- `allow_hosts`：PowerShell here-string（`@'…'@`）被當成指令執行時（`powershell -Command @'…'@`、`iex @'…'@`、先存變數再 `Invoke-Expression`），內容裡的請求也判主機（原本內容被略過，連到不准的主機也放行）。
- `commit_gate.staged_deny`：要 commit 的 repo 目錄算不出（`git -C "$REPO" commit`）或讀不到 staged 時，查不了有沒有夾帶禁止的檔，改為要求「覆寫檔已確認」表態才放行（原本只要帶 QA 表態就放過）。
- 骨架 `helpers/identity.py`：token 解出的 claims 以 token 為快取鍵，測試中途換 token 切身分時取到新身分（原本沿用第一次的 claims）。
- `coverage_overview.py`：「有覆蓋文件但沒有可解析情境表」的點名改讀 `coverage.file` 與同一份資料夾清單（原本寫死 COVERAGE.md）。
- `guard-pretest-env` 的副作用防線：同一條指令跑多次 pytest、各自指向不同 port 時，每一處都檢查（原本只查第一處）。
- `guard-service-registry`：被測 port 依每一處 pytest 之前的環境變數設定各取一次（原本整條指令只取一次，連續改指向不同服務時漏判前面那次借用）。
- `lib/wrap-opts.js`：包裝指令後接選項結束符 `--`（`env -- python - <<EOF`、`sudo -- bash <<EOF`）照認，heredoc 裡的 pytest 不再漏判。
- `coverage_overview.py` 設了 `site_rules` 時：取第一個命中任一規則的「站別」行（原本取第一個含「站別」字樣的行，前面是「站別/頁面/API」標題時會套錯規則）。
- `i18n_key_check.py`：`i18n.key_dirs` 寫錯（缺鍵、型別不對、正規表示式壞掉）改為 exit 2 並指出第幾條（原本丟 KeyError／re.error）。
- 骨架 `helpers/env.py` 新增 `shown_url()`（去掉內嵌帳密與查詢字串）；`helpers/api.py` 的斷言失敗訊息改用它印網址（原本印完整網址，查詢字串裡的 token 會進測試報告），`helpers/console_gate.py` 改共用同一份。
- `smoke-stop`：停完列出 `SMOKE.json` 各服務 port 上還在聽的程序（命令列遮罩密碼與 token），狀態檔沒有紀錄時也列；`/qa-webwright:stop` 改照這份輸出回報，不再另跑 `Get-CimInstance`／`ps` 看完整命令列（那會印出未遮罩的密碼）。
- 參數檔範例說明的環境變數名 `QA_WEB_BASE_URL` 改正為實際讀取的 `QA_BASE_URL`。
- `env_gates.py` 的命令列遮罩（smoke 啟動指令、佔用者清單、批次紀錄共用）：網址內嵌密碼但帳號空白（`redis://:密碼@主機`）、引號內連線字串的 `Password=`／`Pwd=` 值含空白（遮到下一個 `;`）、`--key`／`--jwt`／`--cookie`／`--pin`／`--otp` 參數與 `Cookie:` 標頭也遮（只認名稱就是這幾個字、且前面接 `-` 或後面接 `=`／`:` 的參數；後面接 `=` 時前面可接底線，`DB_KEY=…`、`SESSION_COOKIE=…` 這類環境變數也遮；`--key-file`、`--pin-memory`、`--cookie-jar` 的值與 `pytest -k key` 後面的路徑照常顯示）。
- 環境變數取值（`hooks/lib/qa-gate-common.js`）：呼叫端沒傳 `dirAt` 時，`source` 的相對路徑也沿同一條指令前面的 `cd` 解析（原本只有部分呼叫端有傳；`file_from_port.port_env` 從 `cd tests/e2e && source _env.sh` 取值時讀不到檔，查到專案根那份防線而漏驗實際服務）。
- `env -S`／`--split-string` 把直譯器包在引號裡餵 heredoc（`env -S 'python -' <<EOF`）：pytest 偵測與 `allow_hosts` 照樣看 heredoc 本文（共用 `lib/wrap-opts.js` 的 `unwrapEnvSplit`）；`env -S` 的值之後還有參數時（`env -S 'curl -s' https://主機`）以「值＋後面的參數」判讀。
- `env_gates.py` 的 HTTP 探測快取只在單次 `fixture_env_problems` 檢查內有效，下一次檢查一律重探（不沿用上一次的失敗）。
- 衛生閘（`hygiene_gate`）印進 pytest 輸出的檢查器輸出、重跑指令與例外訊息先遮罩（寫死值檢查會原樣列出命中的那一行）。
- 骨架 `helpers/identity.py` 的 `other_user()`：以字串形式比對（環境變數是字串、JWT 的 user_id 可能是數字，原本同一人會被當成另一位）；token 裡代號是 `0` 也照常取用（原本當成帶不出來）。
- 範例 `test_fields_readback.example.py`：帶 `@pytest.mark.P1`，自己造的暫存單在 finally 走產品入口刪除（清理失敗只警告）；刪除改用 `api_context`（`authed_page.request` 不經 `page.route`，`inject=header`／`local_storage` 時不帶測試身分，清理會一律 401、資料留在站上）；conftest 骨架的 `api_context` 在 `inject=cookie` 時另帶同一個 cookie（原本只帶身分 header，只認 cookie 的後端收不到身分）。
- `hardcode_check.py` 的 E''（呼叫會寫 DB 的共用函式）：外層函式沒用到的巢狀函式（沒呼叫、也沒當 callback 傳出）裡的寫入與呼叫不再算到外層（原本呼叫外層函式的測試會被誤列 E''-B 阻擋）；有呼叫、傳出、帶裝飾器（`@request.addfinalizer`）照算，外層函式裡定義的 class 的方法也一律照算（以 `W().go()`、`with W():` 執行時名稱不會被讀取）。

- `lib/runs-pytest.js` 斷詞：PowerShell 的 `param(…)` 宣告結束這條指令，後面接的才是下一條指令（`function f { param($a) iwr https://… }`、`[CmdletBinding()] param($a) iwr …` 原本把 `iwr` 當成 param 的引數，抓不到連線目標）；引數位置的括號配對判不準（群組裡有 `#` 或 `<# #>` 註解、彎引號、或同時有雙引號與 `$(`）時，指令裡有連線工具字樣或網址就判成算不出主機而擋，不再退回舊切法放行。
- `lib/wrap-opts.js`：`env -S`／`--split-string` 另認與不吃值的短旗標併寫的 `-iS`、`-0vS` 等寫法（`env -iS 'curl https://…'`、`env -iS 'python -' <<EOF` 原本主機判斷與 pytest 偵測都看不到裡面的指令）。
- 骨架 `helpers/env.py` 遮罩：沒加引號的值裡有逗號時，逗號後緊接值字元仍算同一個值（`password=alpha,beta` 原本只遮到 `alpha`，`beta` 照樣寫進 console 紀錄與 junit 報告）；逗號後是空白或分隔符才算分隔，`password=alpha, user=bob` 的 `user=bob` 照常保留。
- `hardcode_check.py` 的 I 類禁寫表：改看整條語句（動詞與表名拆在不同行、MERGE、SELECT INTO 都算），本行文字比對只當補充；原本只逐行比對，`INSERT INTO` 與表名分兩行寫，再掛一般類別的放行標籤，禁寫表就整個放行（E 類也被同一個標籤放行）。
- `hardcode_check.py`：`review_categories[]` 與其 `release` 有不認得的鍵、或 `tables_from` 不是 `"dict_tables"` 時回 exit 2 並指出欄位（底線開頭的鍵當註解）。原本拼錯的鍵當成沒寫，該類別的機械限制靜默消失、放行任意資料表寫入。
- `lib/wrap-opts.js`：xargs 收進包裝指令選項表，主機判斷、pytest 偵測的斷詞走訪與 heredoc 指令位置都照同一套 getopt 規則跳過它的選項（`xargs -0I {} curl https://…`、`xargs -0I X python - <<EOF` 原本把 `{}` 當成執行檔；小寫 `-i`／`-l`／`-e` 只接黏寫的值，`xargs -i curl …` 的 curl 不再被當成值吃掉）。
- `hardcode_check.py`：`hardcode` 區段有不認得的鍵時回 exit 2 並列出鍵名（底線開頭的鍵當註解）。原本拼錯的鍵當成沒寫，例如 `forbidden_write_tables` 拼錯，I 類就靜默關掉。
- `lib/wrap-opts.js`：heredoc 指令位置判讀包裝指令選項時，值可以是帶引號、含空白的字串（`env -C "dir name" python - <<EOF`、`sudo -u 'qa user' bash <<EOF` 原本不觸發環境閘）；所有選項值的位置共用同一個值樣式。
- 範例 `templates/examples/test_assets.example.py`：上傳用測試檔改寫在每個程序自己的暫存子目錄，平行跑時同名不同內容的檔不會互相覆寫、也不會讀到別人寫一半的檔（檔名不變）。
- 骨架 `helpers/env.py` 遮罩：Cookie 與 Authorization 的值裡有逗號時（`lang=en,zh`、`prefs={"a":1,"b":2}`）照樣遮到整個值，後面那組 cookie 也遮（原本在第一個逗號就斷，`; auth_cookie=…` 原樣寫進紀錄）。
- `hardcode_check.py`：拆開的 SQL 第一段行尾帶註解（`"INSERT INTO "  # 說明` 下一行才是表名）時，E 類與 I 類照樣認出寫入（原本兩類都漏）。
- `hardcode_check.py`：`extra_blocking`、`retire_categories`、`reference_only` 寫了不認得的類別名、或 `g_reviewed_strict`／`max_plus_one`／`h_loose_promote`／`helper_scan` 不是 true／false 時回 exit 2（原本拼錯的類別被靜默忽略，`extra_blocking` 拼錯＝那一類維持不擋；寫成字串 "false" 會被當成開）。
- `coverage_overview.py`：認得設定檔 `coverage.header` 自訂的情境表表頭（原本只認內建的幾種表頭，自訂表頭的專案整張表漏出報告）。
- `i18n_migrate.py`：改寫沿用原字串的引號（原本一律改成雙引號，寫在 `f"…"` 裡的 `'儲存'` 改寫後在 Python 3.12 以前是語法錯誤）。
- `hardcode_check.py`：`review_categories[].release.columns_regex` 寫成空字串、0、清單等非字串值改報設定錯誤（原本當成沒設，欄位限制整個消失、放行更多寫入）；`insert_select_only` 不是 true／false 也報設定錯誤。
- README 的 `overview` 站名長度改成與程式一致（英數 20 字元、含中日韓字 8 字；原本寫 12 字）。
- 新增 `qa-flow.sh smoke-who <port>...`：列各 port 的 listener，PID 與遮罩後的命令列（密碼、token、連線字串遮掉；家目錄換成 `~`，其餘路徑完整保留，看得出是哪個 checkout），不需要 SMOKE.json。派工範本、`test-discipline.md`、`knowledge/pitfalls.md` 驗 port 歸屬一律改用它（原本要求自己跑 `Get-CimInstance`／`ps` 貼命令列全文，會把密碼、token 印進對話與紀錄，也與 `/qa:stop` 不貼未遮罩命令列的規則矛盾）；看沒佔 port 的程序時，命令列印出前先遮掉祕密。
- 骨架 `conftest.example.py`：測試身分 header 改成自己送（`route.fetch(…, max_redirects=0)`）再交回瀏覽器，轉址不再帶著 token（原本 `route.continue_(headers=…)` 改過的 header 會被瀏覽器沿用到轉址後的請求，API 轉到別的網域時 token 一起送過去）。同網域轉址後的請求也不帶，API 會自己轉址的把 api_root 指到轉址後的路徑。
- `run_by_folder.py`：`--timeout`、`--xdist` 不收負數（原本負的逾時把每個資料夾都記成逾時、負的 worker 數照傳給 pytest）。
- 範例 `test_assets.example.py` 的 `png()`／`text_file()` 只收檔名，含路徑分隔、`..`、磁碟代號一律拒絕（原本可寫到資產目錄外）。
- 指令守門 `allow_hosts`：經 `xargs` 執行的 curl／wget／ssh 等（`printf <網址> | xargs curl`、`xargs -a urls.txt curl`）判成「目標無法判斷」而擋下——xargs 會把標準輸入或檔案內容接成參數，真正的網址不在命令列上（原本只看命令列、算不到主機就放行）。
- `run_batch.py`：探針很慢又失敗、本身就超過等待上限時，先看截止時間與手上的平行項目再收場（原本一律記成探針逾時，截止時間或環境閘被蓋掉）。
- `i18n_migrate.py --apply` 與 COVERAGE 檔的寫入（`coverage_register`、`fill_orphans`、`gen_catalog`、`make_skeleton`、`migrate_catalog`）：覆寫既有檔時沿用原檔權限（原本暫存檔依 umask 新建後直接換過去，僅限本人讀、可執行的檔會變成預設權限）。Windows 只有唯讀旗標可帶，維持原行為。
- 骨架 `conftest.example.py`：`[identity] inject="header"` 只對 API 根網址底下的請求加測試身分 header——scheme、主機、port 要完全相同，路徑切在 `/` 邊界，明寫預設 port（`:443`／`:80`）與省略視為相同（原本只比字串開頭，`https://api.example.test.evil.test/` 這種同前綴的別的網域、`/v10` 之於 `/v1` 也會拿到 token）。
- `run_batch.py` 續跑：同名同目標同環境、但執行模式（par／seq）不同的紀錄也算衝突、要求換輸出目錄（原本 par 跑過的結果會讓這次的 seq 被當成已跑完而略過）。
- baseline 升級（`i18n_locator_check`／`drift_check`／`skip_audit`）：0.10 版把同一檔同寫法、呼叫內容相同的多處記成一筆，升級時換成本版的每一處（原本只換成最後一處，其餘既有定位器被當成新增而擋下）。
- `drift_check.py`：子資料夾以完整式（`test_x.py::test_y`）或續寫式交叉引用不稽核的資料夾（`coverage.include_root=false` 的根資料夾、`coverage.skip_dirs` 列的資料夾）裡的測試，不再誤報幽靈——不稽核只是不檢查那裡的 COVERAGE，測試本身仍存在；真的不存在的照樣報幽靈。
- 範例 `identity_swap.example.py`：還原預設身分時不從測試行程繼承切換用的身分變數（原本測試行程剛好設了同名變數，就還原不回預設身分）；`default_env` 有給的鍵照它。
- 指令守門 `allow_hosts`：bash 裡引號包住的包裝指令（`"env" curl …`、`'sudo' -u qa curl …`、`e"nv" curl …`、`"timeout" 5 curl …`）照樣拆開判斷後面的連線目標（原本引號包住就不當包裝指令，curl 的主機算不到而放行；bash 的引號只影響字怎麼拼，執行的仍是包裝指令）。PowerShell 指令位置上的引號字串是值不是指令，維持不拆。
- `hardcode_check.py` 放行標籤的證據檔：除了字面路徑，實際位置（跟著 symlink／junction 走到底）也要在專案根內、不在 tests／.claude／node_modules、副檔名是產品端（原本專案裡一個連到外面或連到測試目錄的連結就能當成產品端證據）。
- 範例 `identity_swap.example.py`：服務起了但健康檢查逾時時先收掉再報錯（原本還原那次失敗時，不健康的程序留著佔 port 直到測試行程結束）。
- `hardcode_check.py` I 類（禁寫表）：被引用的 .sql 檔裡的寫入也算（E 類本來就看）。原本把 SQL 搬進 .sql 檔、以別類標籤放行 E，寫禁寫表就沒人擋。
- 骨架 `conftest.py`：`api_context` 不跟轉址（`max_redirects=0`，轉址回應原樣交給測試）——身分 header 與 `ignore_https_errors` 套用到 context 的每個請求，跟著轉址走會把測試 token 送到別的主機、也對那台不驗憑證（實測 302 到另一台主機時 token 照送）。瀏覽器的自簽憑證放寬在 Chromium 改用 `--allow-insecure-localhost`（新增 `browser_type_launch_args` fixture）：只放寬 localhost、127.x、*.localhost、::1，頁面導向或載入的遠端 HTTPS 照常驗；原本 `ignore_https_errors` 是整個 browser context 的設定，前端是本機站時連遠端資源也不驗。Firefox／WebKit 沒有對應旗標，前端是本機站時維持整個 context 放寬；設定檔明寫 true／false 照寫的。
- 指令守門：bash 裡引號只影響字怎麼拼（`"python" - <<EOF`、`py'thon' - <<EOF`、`"env" -S 'python -' <<EOF`、`c"url" …`、`'wg'et …`），從原文辨識指令的地方一律也拿去掉引號的文字再比一次——heredoc 前面接的是不是 python／shell（pytest 偵測與 `allow_hosts` 看 heredoc 本文），以及 `command_guards` 規則的 `when_regex`／`deny_regex`／`require_regex`／寫入判斷（原文與去引號文字任一邊命中就算：when／deny／寫入判斷只會多判；require 在任一邊找到就算有，去引號拼出來的就是實際執行的那個字；去引號那份的命中位置對回原文，執行目錄與環境變數照原位置判）。原本引號包住的指令名認不出來，heredoc 本文被略過、規則不觸發。去引號只處理不含空白、`$`、反引號、反斜線的引號段（展開結果不是字面的不動）。與來源專案正本同步修改。
- `hardcode_check.py` 參數檔：`global_singletons[].keys` 寫成空物件、`review_categories[].release.verbs`／`tables` 寫成空陣列時回 exit 2（原本空的 keys 會把該表任何帶 WHERE 的取樣都當成全域單例放行，空的 verbs／tables 等於不限動詞、不限表；不限制就把整個鍵拿掉）。
- 綠地流程的測試身分：`helpers/identity.py` 的 `DEFAULT_TEST_TOKEN` 只抄 repo 已進版控（`git ls-files` 查得到）的測試 token；只在本機或被 ignore 的檔（`.env.local` 之類）裡的 token 不抄進測試碼，改設環境變數 `<前綴>TEST_TOKEN`（原本寫「repo 既有的測試 token」，沒進版控的也算，抄進來一提交就把本機祕密推上去）。`qa-engineer` 推回表、骨架 `environment.md`、`README.md` 與缺 token 時的錯誤訊息同步改寫。
- `guard-service-registry.js` 判斷指令有沒有起服務：從每段指令的執行檔開始比、開頭對齊（環境變數設定、包裝指令與其選項、if／then、`.` 先跳過；執行檔前有 nohup 也算）。原本整條指令文字比，`cat start.sh`、`git diff start.sh` 會被當成起服務、讀腳本取 port，把近期起、還沒登記的別人服務錯登記成本 session 的。`service_registry.start_regex` 自訂時同樣從執行檔開始、開頭對齊比；斷詞後的字已去掉引號，`"dotnet" run` 照樣認得。殺程序的判斷（`kill`／`Stop-Process`／`taskkill` 等）對原文與去引號的文字都比、目標取聯集（原本 `"kill" 111`、`ki"ll" 111` 認不出，殺別的 session 的服務不會被擋）。與來源專案正本同步修改。
- `project-knowledge-gate.js`：入口路徑前的專案根資料夾名前面要是路徑邊界——讀 `old-<專案名>/tests/Project_Detail/PROJECT.md` 這類別的資料夾的同名檔不算讀過入口。
- `lib/runs-pytest.js` heredoc 指令位置：then／do／else／elif／coproc／xargs 本身也要在行首或分隔符之後（原本只要是獨立的字就算，`echo then python - <<EOF` 被當成在跑 python、要求先設環境）。與來源專案正本同步修改。
- 數值不得為負：參數檔所有數值欄位（原本只擋名稱以 `_s` 結尾的秒數，負的 `batch.par_xdist` 被 runner 靜默改成序列執行）、`run_batch.py --max-parallel`（0 或負數原本靜默夾成 1）一律回 exit 2。
- `install_tools.py` 直接呼叫時 feature 名稱不收 `-`（資料夾會建成套件，`order-export` 不是合法的套件名，骨架的相對匯入會失敗；`qa-flow.sh scaffold` 原本就先換成 `_`，結果一致）。
- 骨架 `conftest.py`：`api_context` 只准打 `API_BASE_URL` 那台（同 scheme、主機、port），測試手寫別台的絕對網址或 `//主機/` 開頭的網址在送出前就擋下（身分 header 與 `ignore_https_errors` 是整個 request context 的設定，實測打別台時 token 照送）；同源判定抽成 `_same_origin`，與 header 注入的 `_under_api_root` 共用。收的網址只認兩種寫法、其他一律擋：相對路徑（單一 `/` 開頭，或開頭就是路徑字元、沒有 scheme）與 `scheme://主機` 的絕對網址（主機非空、不帶 `user@`、與 API 同源）；含空白、反斜線、控制字元的也擋。不嘗試推算網址最後打到哪台——Playwright 照 WHATWG 規則把 `///主機`、`http:///主機`、反斜線開頭的網址解析成別台，Python 的 urlsplit 卻判成同一台的路徑，實測 token 會送出去；網址用關鍵字傳（`get(url=…)`、`fetch(url_or_request=…)`）照樣檢查。
- `hardcode_check.py` 放行標籤的證據路徑：測試／制度層／第三方套件資料夾（`hardcode.evidence_forbidden_dirs` 與 node_modules）的比對不分大小寫——大小寫不分的檔案系統上 `Tests/…` 就是 `tests/…`（原本字面路徑那道大小寫有別，只靠實際位置那道擋；Windows 的 realpath 會還原實際大小寫，其他系統不一定）。與來源專案正本同步修改。
- `i18n_locator_check.py` 的雙語 regex 豁免：英文替代項要有真的字母，`\d`、`\w` 這類跳脫與 `[a-z]` 這類字元集合不算（原本 `re.compile("中文|\\d+")` 被當成雙語寫法放行，換語系照樣失效）。
- 骨架 `helpers/api.py`：`ApiRecorder.wait_for` 照說明回已攔到的第一筆（原本經由 `wait_for_count` 回最後一筆，與說明、踩坑紀錄不符）；要最新那筆用 `wait_for_count`（動作前 before＝count、動作後等 before+1）。
- `hooks/lib/remote-targets.js`（`command_guards[].allow_hosts`）：xargs 執行的是包裝層時（`xargs -I{} sh -c 'curl {}'`、`powershell -Command`、`cmd /c`、`eval`）或內嵌程式碼（`python -c`、`node -e` 裡有網路呼叫），參數同樣從標準輸入補進去，一律當成「網址從檔案讀入」擋下（原本只有 xargs 直接接 curl／wget 才算，包一層就漏）。
- `run_batch.py` 續跑：已跑紀錄改用與結果檔名同一套鍵（`safe_name` 後不分大小寫）——`orders/` 與 `orders` 寫的是同一個結果檔，原本被當成兩個名稱、略過衝突檢查直接覆寫；現在名稱寫法不同即列為衝突、要求換輸出目錄。
- `install_tools.py` 骨架：feature 名稱至少要有一個英數字（只有底線時 Page Object 類別名是空的，`page.py` 語法錯誤）。
- 骨架 `helpers/env.py` 的 Cookie 遮罩：第一組本身帶引號（`Cookie: "x"; sid=…`、`cookie: "a"=1; sid=…`）時，原本把那段引號當成整個值、後面的 cookie 原樣留下；現在引號後還接著 =、值字元或「; 下一組」就整串遮。與來源專案正本同步修改。
- `i18n_locator_check.py` line 指紋：改用畫面上那份遮罩過的該行文字（fill／type 的填入值、token／password 等鍵的值換成 ***），原本寫入原始碼整行，同一行的密碼、token 會進到要提交的 baseline。

## [0.10.0] - 2026-10-08
### Added
- **上線前健檢（smoke test）**：新命令 `/qa-webwright:smoke [等級]`，方法論 `methodology/smoke-run.md`（分級、起服務決策樹、自動套件優先再手動、執行規則四條、報告閘、FAIL 不自動修）。
- `qa-flow.sh` 新子命令 `smoke-try <服務名>`／`smoke-preflight`／`smoke-run <等級>`／`smoke-report`／`smoke-stop`，邏輯在新工具 `tools/smoke.py`（直接跑 plugin 本體）：
  - 專案設定放 `tests/Project_Detail/SMOKE.json`（欄位型別檢查，壞檔 exit 2 指出欄位）；服務要先 `smoke-try` 試起＋健康檢查通過才寫 `verified`（原子寫檔、綁設定指紋），`smoke-preflight` 只代起 verified 的服務。
  - port 被別的程序佔且健康檢查失敗：**不殺**，印佔用者 PID 與遮罩後命令列，exit 4。
  - 背景起服務脫離外層 shell 存活（Windows：不開視窗、自成 process group、能脫離外層 job 就脫離；POSIX：新 session），npm／npx 解析成 `.cmd`。
  - `smoke-run`：等級不在 `levels` exit 2；等級套件與 `always_run` 分兩次跑、不重複計數；手動 TC 依等級篩出另存本輪副本（避免沿用上一輪的結果）。
  - `smoke-report`：junit 不存在、自動案例 0 筆、手動 TC 有一列沒填結果或證據 → 拒絕產出（exit 3）；摘要由 junit 逐筆計數；FAIL 依日期區段追加到 `issues_log`（同日接表尾、同一輪不重複追加）。
  - `smoke-stop`：只停狀態檔記錄、且建立時間仍相符的本腳本起的 PID（含子程序）。
  - `smoke-report` 結論：有 FAIL →「需修正後重測」；沒有 FAIL 但 PASS 為 0（整個等級被 skip、手動全填 N.A.／Env Limit）→「未驗證」，不判上板就緒；其餘才是「上板就緒」。
- 範本 `templates/SMOKE.example.json`、`templates/SMOKE.example.md`、`templates/SMOKE-manual.example.md`。
- `knowledge/pitfalls.md` D 段：啟動設定檔名稱打錯靜默改聽預設 port、`--no-launch-profile` 時環境名要明帶、前端建置工具 mode 漏帶讀不到環境檔；N 段：http／https 打錯回 200 但其實是無權限頁。

### Changed
- `tools/env_gates.py` 的 `owners_of()` 加 `with_pid` 參數（預設行為不變），供健檢回報佔用者 PID。
- `tests/test_docs.py` 版本常數改 0.10.0。

## [0.9.2] - 2026-10-07
### Fixed
- 專案詞彙表兼容：優先讀 GLOSSARY.md，沒有才讀 CONTEXT.md

## [0.9.1] - 2026-09-27

### Fixed
- 派工範本（`skills/browser-qa/SKILL.md`、`agents/qa-engineer.md`、`commands/qa-run.md` 三份一致）與填好的範例補上【驗收條件】【回報格式】，【開工前必讀】一律寫出 `CLAUDE.md`（專案概要）、`CONTEXT.md`、`tests/Project_Detail/PROJECT.md`，專案沒有的寫「<檔名>：專案沒有這個檔」（harness 的檢查看檔名有沒有寫到，不看檔案在不在）。原因：在裝了 harness 的專案，harness 的派工檢查會剝掉 plugin 前綴，把 `qa-webwright:qa-engineer` 當 qa-engineer 檢查，照本範本填的派工會被擋（實跑確認）。沒裝 harness 的專案多這幾格不受影響；本 plugin 自己的 `guard-qa-dispatch` 不檢查這幾格。
- `tests/test_docs.py`：版本常數改 0.9.1；「最上面一筆版本紀錄」的檢查與「0.9.0 發布內容（三節＋六個缺陷）」的檢查拆開，後者固定驗 0.9.0 那一筆，不再要求每個小版本都長成那樣。
- 驗證：閘測試 `hooks/test-gate.mjs` 544 項全過（含「範本與範例的格子一致」）；`tests/` 全部 973 項通過、4 項略過；範例丟給 harness 的派工檢查，`qa-webwright:qa-engineer` 與 `qa-engineer` 兩種名稱都放行。

## [0.9.0] - 2026-09-24

吸收一個大型專案 QA 基礎設施中已驗證可泛化的機制（測試資產稽核工具、pytest 掛點、寫測試碼當下的衛生閘、QA 流程紀律閘、測試方法論），並修掉移植時發現的六個缺陷。來源專案的逐項對照與回修建議屬該專案內部文件，不隨 plugin 發布。

### Added
- **三層登記架構**（新專案預設）：`<模組>/COVERAGE.md` 手寫情境正本 ＋ `.runs/results.sqlite` 執行事實 ＋ 生成 `CATALOG.md` 薄索引。新工具 `gen_catalog.py`（生成前自檢：實計 0 拒絕、行首 def 與 AST 兩判準函式數不一致拒絕；✅⚠️❌統計、最後執行日期／批次／通過失敗、xfail 節與 🔒 鎖定節匯集）、`drift_check.py`（孤兒／幽靈／佔位，續行式登記、跨資料夾引用不算幽靈、佔位只認整格）、`make_skeleton.py`、`fill_orphans.py`、`coverage_register.py`、`migrate_catalog.py`
- **SQLite 執行事實層**：`runs_db.py` ＋ `qa_pytest_plugin.py`（conftest 掛點片段 `templates/conftest_snippet.py`）——makereport 收集、sessionfinish 寫入、批次名 `QA_BATCH`（相容 `E2E_BATCH`）、寫入失敗在總結區紅字不吞；每次 pytest 結束印 drift 狀態
- **skip 四分類＋A/D 整輪失敗閘**：`skip_audit.py`（C→D→B→A 判定順序、D 排除、AST 只抓執行期 skip、中英文內建判準、參數檔可擴充）；執行期 A（資料不存在）／D（共用狀態被佔）類 skip 讓整輪 exit 非 0
- **測試資產硬編檢查** `hardcode_check.py`：A 業務 Id 常數、B 人工種子依賴、C 還原他人資料（參考）、E/E' 直寫業務／骨架表、F/F' 寫死帳號與信箱、G helper 替產品補欄位（參考）、H/H' 借一筆現成資料且無自種後路；阻擋類與事件驅動升級規則（`hardcode.extra_blocking`）；`--md` 逐檔清單、`--review-db` G 類覆核總表
- **跳脫註記**：`# SCAN-REVIEWED: <safe|real> — <理由>`（上方最多 4 行連續註解或所屬函式 docstring）、`# G-REVIEWED: <safe|real> — <產品端證據>（YYYY-MM-DD）`、刻意值命名慣例、註解與 docstring 不計、【測試資料來源】理由段三條件整檔豁免、`finally:` 內寫入算還原；缺理由或格式錯的註記不放行並列入「覆核註記格式錯誤」
- **共用 baseline 模組** `baseline.py`：`--baseline` 只擋新增、`--write-baseline --why` 必填、集合差有新增拒寫（`--allow-raise` 例外）、只能全範圍重產、指紋不含行號、JSON 記 `generated_at`／`count`／`prev_count`／`why`
- **環境閘框架** `env_gates.py`：port 歸屬閘（`QA_EXPECT_WORKTREE`，Windows PowerShell／macOS·Linux `lsof` 兩條查法、都不可用 fail-open、不符 `pytest.exit(3)`）、依 collect 結果 `item.fixturenames` 判定的必要環境變數檢查（缺件 `UsageError`）、探測覆寫約定 `QA_<NAME>_AVAILABLE`（1/true/yes/on＝真、其他非空＝假、未設＝自動探測）
- **其他工具**：`sweep_residue.py`（前綴標記、dry-run 預設、`--apply` 前重查、子表先刪、DB 連線可插拔 `sqlite:` 或 `module:factory`）、`run_by_folder.py`（junit 逐筆計數、輸出目錄參數化）、`i18n_locator_check.py`（字元類可參數化、「有 assert 但只驗存在性」判定位器）
- **專案參數檔約定** `tests/e2e/qa-webwright.json`（範例 `templates/qa-webwright.example.json`）：業務／骨架表、刻意值前綴、測試資料前綴、port、殘留清掃登錄表、COVERAGE 表頭與佔位字面值、四類外部系統邊界關鍵字、skip 分類擴充、fixture→環境變數等；缺檔走預設、壞檔 exit 2 明確報錯
- **PostToolUse hook** `guard-test-asset-hygiene.js`：寫 `tests/e2e/**/*.py`（`tools/` 除外）當下對該資料夾跑 hardcode_check／drift_check／skip_audit（i18n 依參數檔 `i18n.hook_gate`），皆帶 `--baseline`；新增違規 exit 2；**只有專案存在參數檔才啟動，否則完全靜默**；自身錯誤與工具崩潰 fail-open；參考類提示每 session 上限 3 次
- **六支 PreToolUse 流程紀律閘**（泛化自來源專案的 QA 流程閘；規則與關鍵字全部參數化於 `tests/e2e/qa-webwright.json`，**只有參數檔存在且該段有設定才啟動，否則完全靜默**；自身錯誤 fail-open；一次列完所有未過項；共用 `hooks/lib/qa-gate-common.js`）：
  - `guard-qa-dispatch.js`（Agent／Task）：派 qa-engineer 的派工單表態——【增量分流】reuse／新TC、【目標環境】、【測試資料來源】a/b/c 明選＋b/c 理由（照抄選單、英文冠詞 a 不算表態）、【範圍外發現】必報、親自執行不得轉派、必讀清單；可加開【開工前對齊】【範圍展開】與自訂 regex（`dispatch_gate`）。SKILL.md 新增「派工範本」節，qa-run.md、agents/qa-engineer.md 同一份，測試驗三份一致且填好的範例一次過閘
  - `guard-qa-before-commit.js`（Bash／PowerShell／Skill）：行為類改動 commit 前必須帶「已QA：…」或「分流例外：…」表態，`require_sediment` 時另要「新 QA 坑：…／無」；認 `git commit`（含 `-C`、`cd … &&`、`-a`）、參數檔列的 commit 流程指令與 git-commit Skill；註解、引號內、heredoc 本文提到不算呼叫；表態只認該次呼叫自己那一段（`commit_gate`，**預設關閉**，範例開啟）
  - `guard-pretest-env.js`（Bash／PowerShell）：指令真的在跑 pytest／`qa-flow.sh run`／自訂測試指令時，檢查環境變數對齊（`required`／`equals_file`＋`regex`／`must_be_under`／`matches`；值來源依序 inline 前綴 → 同指令 source 的檔 → process env）與副作用防線檔（`require_regex`／`forbid_regex`／`block_regex`，檔讀不到＝擋）；`--collect-only`／`--fixtures`／`-h`、heredoc、echo/grep 提及放行；無豁免註解（`pretest`）
  - `guard-command-rules.js`（Bash／PowerShell）：`when_regex` 命中時 `deny_regex`／`require_regex`／`require_env`（認 inline、export、`$env:`、set、process env）；範例附高權限 DB 帳號禁止（生效）與服務啟動必帶環境名（示範，預設不生效）兩條（`command_guards`）
  - `guard-report-output.js`（Write／Edit／NotebookEdit、Bash／PowerShell 寫入動詞）：交付根層不准直接放檔、交付資料夾內過程格式檔必須在 `_work/`；`tests/e2e/reports/`（qa-flow.sh run 的 junit）一律不管（`report_hygiene`）
  - `guard-browser-nav.js`（browser_navigate／browser_tabs／claude-in-chrome navigate／tabs_create_mcp）：禁止導向正式站、對指定 host 滾動視窗限速（被擋那次不計數，狀態在 os.tmpdir()）、localhost 永遠放行（`browser_guard`）
  - `qa_config.py` 納入六段的預設值（＝靜默）與第二層型別檢查（壞型別工具端 exit 2 明講、hook 端 fail-open 靜默）；`hook.enabled=false` 成為所有 hook 閘的總開關
  - 回歸：`hooks/test-gate-pretool.mjs`（由 `test-gate.mjs` 匯入）涵蓋每支閘的無參數檔靜默、違規擋、合規放行、fail-open
- **qa-flow.sh 新子命令**：`tools-sync`（依版本標記＋本體雜湊更新已複製工具，本地修改只警告不覆蓋，`--force` 先備份）、`migrate`（舊 4 欄 catalog → 三層，列數對帳，舊檔改名保留）
- **方法論**：新增 `methodology/test-discipline.md`（核心鐵則、不打斷、整輪才出報告、直打界線、副作用邊界）與 `methodology/test-asset-hygiene.md`（三層登記、skip 四分類紀律、xfail 鎖定與反向紀律、故意保留紅燈、缺陷現場當定位錨、直寫 DB 例外判準框架、G 類五種 safe 性質穩定度表）；`test-plan-design.md` 新增 §8 探索七類、§9 失敗注入、§10 A/B 對照定位；`critical-points.md` 新增「斷言隔離度」；`knowledge/pitfalls.md` 新增 J～N 段
- **plugin 自測套件** `tests/`（pytest）：在暫存目錄建 greenfield 假專案實跑 bootstrap→scaffold→pytest→gen_catalog→drift_check，含各類違規樣本、每種跳脫註記、baseline 保護、A/D 閘、環境閘（含真 listener 的 port 歸屬查詢）、殘留清掃、migrate、tools-sync、大小寫不敏感防誤刪、可攜性掃描（bash 3.2／BSD 禁用語法、`# portable-ok:` 註記）、CRLF＝0
- **macOS 適用性**：qa-flow.sh 限用 bash 3.2＋BSD 工具語法；Python 一律挑 `python3`→`python`→`py` 並實測可跑；Git Bash 路徑轉原生格式（`cygpath`，macOS 原樣）；README 補 macOS 安裝與執行說明

### Changed
- `qa-flow.sh bootstrap` 回報登記模式 `MODE`（three-layer／legacy-catalog／three-layer-no-config／none），greenfield 不再自動建舊版單一 catalog；`scaffold pytest` 改建三層骨架（工具複製進 `tests/e2e/tools/` 並帶版本標記、參數檔、conftest 掛點、`<feature>/COVERAGE.md`），既有 conftest 不改寫只提示
- `qa-flow.sh catalog` 三層模式寫入 `<模組>/COVERAGE.md` 後重生 CATALOG；`audit` 三層模式改呼叫 drift_check（非本 plugin 版本的工具不代跑）；`run` 三層模式跑完重生 CATALOG
- **catalog 寫入重寫**：所有寫入改同目錄 tmp＋原子 rename，沒有任何對 catalog 檔名的 `rm`——Windows NTFS 與 macOS APFS 預設大小寫不敏感，`catalog.md` 與 `CATALOG.md` 是同一個檔
- Stop hook（`qa-landing-gate.js`）落地判定認三層：子目錄測試、`<模組>/COVERAGE.md` 資料列、任意大小寫的 catalog；生成的 CATALOG 不算登記
- SKILL.md、`agents/qa-engineer.md`、`commands/qa-run.md`：Phase 2 步驟與任務清單改用三層登記，codify 完成判準＝drift 0/0/0；硬規則④補 D 類
- 既有 hook 檔與 plugin.json 行尾統一為 LF；SKILL.md 與本檔行尾亦統一為 LF
- 測試報告格式新增「範圍外發現」節（派工範本要求 QA 回報範圍外看到的異常）

### Fixed（移植時在專案版發現、泛用版已修的六個缺陷）
1. **A/D 失敗閘未排除收集期 skip**：專案版 sessionfinish 對所有 skip 分類、terminal summary 卻排除收集期，兩處口徑不同——理由像 A 類的 `@pytest.mark.skipif` 會讓整輪變紅。泛用版在 makereport 當下以 pytest 的 skipped-by-mark 旗標判定收集期／執行期，終端計數與 exit 閘讀同一份清單
2. **hook 說 `BAD_*` 可豁免但工具的刻意值清單沒有 BAD**：泛用版刻意值前綴只有一個來源（參數檔 `intentional_prefixes`，預設含 BAD），hook 的修法提示直接取工具輸出的那一行
3. **hook 建議的 `--write-baseline` 沒帶 `--why` 會被工具拒**：hook 提示的重產指令一律帶 `--why "<這批清掉了什麼>"`
4. **skip_audit 的 baseline 零保護**：改用共用 baseline 模組，與其他稽核工具同等保護（理由必填、集合差拒寫、部分掃描拒寫）
5. **鎖定 bug 清單寫死在 CATALOG 生成器**：改由各 COVERAGE.md 的「🔒 鎖定」節匯集
6. **hardcode_check 的 `--probe` 只存在於 docstring**：泛用版不提供（需連特定 DB），傳入會明確拒絕（exit 2），文件不再宣稱
- 另修：Git Bash 在 `MSYS_NO_PATHCONV=1` 下把 `/c/...`、`/tmp/...` 原樣傳給原生 Windows Python/pytest（解讀成 `C:\c\...`，收集 0 筆）——`qa-flow.sh` 傳給 Python 的路徑一律轉原生格式
- 送審修正（四軌審查意見，每條以 `tests/test_review_fixes.py` 或 `hooks/test-gate-fixes.mjs` 先紅後綠）：
  - **不覆寫專案資產**：`gen_catalog.py` 遇到沒有生成標記的既有 CATALOG（專案自有索引）拒絕覆寫（exit 2），bootstrap／scaffold 會回報 `PROJECT-CATALOG`；AST 解析失敗拒絕生成、不再宣稱已自檢；`migrate --dry-run` 不寫任何檔（改用 plugin 本體工具先遷移、成功後才裝工具與參數檔，遷移失敗可直接重跑），原本沒有 conftest.py 時建立掛點；`run_tool` 只跑帶版本標記的本 plugin 工具；`run` 的 date 參數只收 YYYY-MM-DD
  - **寫入落點**：coverage_register／fill_orphans／make_skeleton／migrate_catalog 的資料夾參數拒絕 `..`、絕對路徑與 symlink／junction 逃出 tests/e2e
  - **baseline**：壞檔不再當成「沒有 baseline」——`--baseline` exit 2（`QA-TOOL-RESULT: baseline-error`，衛生閘據此擋）、`--write-baseline` 拒寫；直接改 baseline JSON 時衛生閘提示改用 `--write-baseline`
  - **Stop 閘**：COVERAGE 只有「待補」佔位列不算已登記；子目錄 stat／readdir 失敗視為不確定（放行）
  - **fail-open 破口**：commit 閘 git 無法啟動／逾時放行、讀不到 staged 時 shell 與 Skill 兩路徑一致要求表態（例外：`commit_gate.repos` 未設定、專案根本身不是 git repo 的多 repo 結構時不擋，拒絕訊息提示設定 repos）；派工閘 triage regex 壞掉該項放行；nav 閘狀態寫不進去放行；衛生閘缺某支工具其他照跑、不呼叫 process.exit（macOS pipe 截斷）、全部子程序共用 150 秒預算（低於 hooks.json 180 秒）；port 歸屬閘查詢逾時不當成「服務沒起」
  - **誤擋／漏擋**：報告閘改為逐段分詞只看寫入目標（ls／cat／rm 帶 `2>/dev/null` 不再被擋、`mv 違規檔 /tmp/` 放行、`_work/../x` 先消解、cp 到目錄以來源檔名判定、複合指令每段都檢查）；pretest 閘認得引號包住的執行檔、`echo qa-flow.sh run` 不算執行、`must_be_under` 展開 `$PWD`／`${VAR}` 並轉 Git Bash 路徑、拒絕訊息遮罩值；commit 閘不再把 `commit-tree` 當 commit、`cd a && cd b`／`git -C a -C b` 逐段累積、`git commit <path>` 與同指令先前的 `git add` 算進要 commit 的內容；nav 閘 host 尾端句點視同無句點、限速計數鍵含專案根
  - **工具判準**：teardown 失敗記 error 不記 passed；舊版 pytest 退回判準改看 skipif 條件是否成立；xdist 各 worker 共用 run_id；`skip_gate=false` 不再宣稱整輪失敗；覆核註記只認緊鄰註解或所屬函式 docstring（以 AST 判函式範圍，函式外常數不繼承）；小寫 `update` 也算直寫；刻意值命名的變數（`INVALID_USERNAME = "…"`）豁免 F 類；`--review-db` 保留 real 狀態與註記；`expect(get_by_text("送出"))` 判定位器；參數檔巢狀型別錯 exit 2；run_by_folder 輸出檔名以 `%2F` 編碼不相撞；同日多次 `tools-sync --force` 備份遞增不覆蓋；conftest 掛點改為註冊成獨立 plugin（貼在既有 conftest 尾端不再蓋掉專案自己的同名 hook）；只剩 COVERAGE 的資料夾照樣稽核（幽靈不消失）；覆蓋統計只看覆蓋欄；明確寫錯檔名的登記不退回他檔同名函式；migrate 同名多候選不猜（一列都不寫）、同一函式的其他情境照樣遷入；殘留清掃前綴當字面值（LIKE 跳脫＋startswith 複核）、帶 `--older-than-days` 但該表缺 `created_column` 時只列不刪、複查＋刪除包在交易；env_gates 支援 IPv6 網址、同 port 多 listener 全部檢查
  - **造被測狀態的紀律補齊**：硬規則 ① 不再以「產品本來就沒有入口」為門檻，改為直寫 DB 原則禁止、只接受專案的封閉例外清單；`test-asset-hygiene.md` §6 新增「判產品有沒有入口」四條判準（前提資料不存在≠沒入口、例外清單不擴充、追寫入端不靠畫面推論、別讓舊種子細節定義需求）、「不算例外的理由」清單、失敗注入的邊界（不得用來造前置狀態）、環境開通（權限／角色）也走產品入口；`test-discipline.md` 核心鐵則新增第 6 條；`test-plan-design.md` §9 補注入器邊界
  - **測試資料來源與派工紀律對齊「走真實業務流程，不論成本」**：派工閘的 b 選項改為封閉例外——只收產品外部系統產生、產品端沒有入口的前置，理由必須點名是哪一類外部系統邊界（內建：外部簽核回呼／上游推送／外部主檔 mock／目錄服務，另認參數檔 `external_system_keywords`）（後改為還須附產品端「檔名:行號」證據，見下方白名單條目）；`hardcode_check` 修法提示同步改寫。派工閘預設檢查由 5 項增為 8 項，新增【開工前對齊】、【範圍展開】（正向／反向／狀態序列／共用元件四格都要寫到）、`field_verification`【欄位級驗證】（要寫出拿什麼實值比對，DB 讀回或三方對照）；範本三份與範例同步加格。⚠ 既有專案的 `qa-webwright.json` 若明列了舊的五項 `checks`，要自己把三項加進去才會生效
  - **跑測前環境對齊可對照正在跑的服務**：`pretest.alignment` 新增 `port`／`port_env` ＋ `equals_process_file`（值要等於該 port 上此刻 LISTEN 的 process 實際讀的那份檔）與 `under_process_root`（路徑要落在該 process 的專案根底下）；新模組 `hooks/lib/port-process.js`（Windows netstat＋CIM、macOS／Linux lsof／ps，查不到就略過）
  - **第七～十輪重審修正**：b 的例外關鍵字不收裸字 mock／callback／回呼；查 process 時 node_modules 內的執行檔改取外層、bin 內的建置輸出先試上一層（專案目錄），切到磁碟根時補分隔符；所有查詢共用時間預算、netstat 同次共用，Windows 另以對方位址 `:0` 判 LISTEN（非英文系統的狀態字樣會在地化）；pretest 閘逾時 10→15 秒；qa-run.md 與 README 修法欄補三格；選項判定改為固定格式——【測試資料來源】第一行開頭必須是「選 a／選 b／選 c」（與【增量分流】「第一行開頭寫 reuse 或 新TC」同一套規則），取代自由文字判讀（試過五種判法都有破口：否定句被判成另一個選項、先說明後表態被判成沒選）；b 的類別／證據與 c 的理由只看「作答段」（第一行起到空行，或到 a./b./c.／（／⛔ 開頭的說明行為止），範本附在同一格下方的選項說明不得頂替作答（說明行帶 `- `、`> ` 前綴也截斷；擋下訊息講明只讀作答段）；c 的「理由：」後面要真的有內容——計數判準：刪掉佔位字詞（待補、TBD、TODO、N/A、OK、同上、…）與全部空白標點後，剩下至少 2 個字（不列舉句型）；參數 `data_source.reason_regex` 語意改為「出現即算有理由的關鍵字」，新增 `reason_marker_regex`（理由標記）；舊參數檔只覆寫 `reason_regex` 時維持舊語意（它就是唯一判準）；參數檔選項鍵大小寫不拘；範本佔位（可巢狀）剝到沒有變化為止
  - **b 的判定改為白名單**：理由必須點名外部系統類別，並附產品端證據的「檔名:行號」（全形冒號與 `#L行號` 也認；檔名可含 `@ [ ] + ~`，副檔名含 `.c／.h／.cpp`）；移除推託詞清單與剝除邏輯（推託的講法無限多，黑名單在第七～九輪每修一種句型就漏另一種、還誤擋正當描述）。已知取捨：點名類別又附證據、但順口提到「比較快」的派工單會放行；真正的防線在寫入衛生閘的 E 類（直寫業務表要三條件全中才豁免）
  - **方法論補齊**：`test-plan-design.md` §11 範圍展開四格與欄位級驗證；`test-asset-hygiene.md` §6 宣稱真例外的四步證據（含「順序能不能換」與實跑輸出）、「歷史相容性」列入不算例外的理由、借資料光跑過不算修好、既有 id 寫死進回歸測試會在空庫靜默消失；`test-discipline.md` §6 判斷與交付的證據要求（掩蓋手段一律停、每批三重重驗、red→green、ablation、parametrize 展開、掃描器盲區三問＋反向樣本、交付前自己跑衛生工具、teardown 清乾淨的計數），§5 補「防線靠本機未提交改動存在時版控乾淨是紅旗」
  - **文件**：README 新增「已知限制」節（字串層級 shell 解析不追的繞法逐條列出）；plugin.json 描述列出全部 10 支 hook；方法論與測試裡的來源專案語彙改為通用詞，禁字掃描擴充並涵蓋 CHANGELOG；hook 回歸測試不再寫死本機 transcript 路徑
  - **修正引入的退步**（最後一輪只審修正本身）：派工閘的否定判斷涵蓋雙字動詞（「無法使用 a」「不採用 a」「不選用 b」不再被當成明選）；hardcode F 類單獨的 `account`／`account_name`／`account_id` 改看值：像登入帳號（英文開頭、含小寫、無空白、無連續 6 位數字，如 `bob`）才算，帳號號碼、戶名、全大寫代號不算，前面有人員字樣（`user_account`、`login_account`）直接算；port 歸屬閘去掉命令列開頭的直譯器路徑再判落點（`/usr/bin/python3 manage.py runserver` 改看工作目錄）；安裝預檢拒絕同名一般檔案 `tools`；run_by_folder 根資料夾輸出 `%2E.xml`；衛生閘路徑比對不先轉小寫（避免 `İ` 等字元讓索引錯位）、專案自有工具的 baseline 不給不存在的重產指令
  - **整份重審**（測試 `test_FR_05`～`test_FR_14`）：skip 理由「資料已存在」「帳號／資料被佔用」歸 D 類（原本中文被排除成未分類、英文 already exists 卻判 D），「port／檔案被佔用」「port／address already in use」歸 B（中英一致；`email address already in use` 仍歸 D）、「無已存在的 X」「已存在的 X 不足」歸 A；port 歸屬閘遮罩 `-u`／`-U`／`--user` 的 `帳號:密碼`（含黏寫與引號內含空白）；Windows 查 listener 改認錯誤代號 `CmdletizationQuery_NotFound`（原本認類別 `ObjectNotFound`，缺 `Get-NetTCPConnection` 指令時會被誤當成沒人 listen 而擋跑），找不到 PowerShell 時當成查詢失敗（fail-open）；同一天第二次遷移舊 catalog 的備份加遞增序號、不覆蓋前一份；安裝時專案自有同名檔撞名，依賴它（含間接依賴）的本 plugin 工具一併不裝，訊息指出真正撞名的那支專案檔；安裝後才撞名的已裝舊版保留原檔並提示移除或改名，`install_tools.py status` 標出「撞名受阻」；skip 分類的編譯快取改為核對同一個設定物件（避免物件回收後 id 重用拿到舊判準）；`Email-Address`、`email  address`、`email<tab>address` 等寫法同樣視為信箱位址；安裝器的依賴推導改用 AST（認得括號多行、反斜線續行與 `import x as y`，解析失敗當成無依賴），`tools/` 底下有同名資料夾時略過而不丟例外（測試 `test_FR_13`、`test_FR_14`）；README 寫明 `report_hygiene.roots` 只接受子目錄、寫入衛生閘依版本標記代跑工具的信任前提
- 另修：「專案自有同名工具不代跑」原則有兩處沒落實——`guard-test-asset-hygiene.js` 只看檔案存在就代跑 `tools/` 下四支工具，`qa-flow.sh catalog` 寫完 COVERAGE 後直接跑 `tools/gen_catalog.py`。已有自家同名工具的專案一建參數檔，就會被 plugin 用它自己的參數契約去跑專案工具（hook 誤擋、或用專案生成器改寫 CATALOG）。兩處改為先檢查首行 `# qa-webwright-tool:` 版本標記，沒有就不代跑（hook 靜默、catalog 只寫 COVERAGE 並提示 CATALOG 由專案自行重生）

## [0.8.2] - 2026-09-09
### Added
- 硬規則由四條擴為**五條**，新增 ⑤「驗環境看 `response.url`，不信環境變數」：前端 dev server 的 API base URL 在啟動當下就寫死，測試端環境變數管不到瀏覽器裡的頁面——兩者指到不同後端時「環境變數看起來設對了、實際完全沒生效」，於是瀏覽器操作 A 庫、SQL 斷言讀 B 庫，值級三方比對全部不可信。前四條做得再好，打錯後端就整輪作廢。附三個同型陷阱：`ASPNETCORE_URLS` 會被 launchSettings 的 `applicationUrl` 蓋過（要用命令列 `--urls`）、身分類環境變數若由服務啟動時讀取則兩個 process 各要帶一份、多堆疊並存時 port 可能被別分支的 binary 佔著
### Changed
- `SKILL.md` 的摘要同步補 ⑤ 並改為五條；三處「四條硬規則」字樣一併更新
- 條號改為**只增不改**並在正本明寫：既有文件與工具訊息會引用「硬規則③」這種編號，重排會讓那些引用全部指錯
### Fixed
- 修一個跨檔複製造成的分歧：⑤ 先前只存在於某個專案的本地文件（`smoke-test-guide.md`），skill 這份是四條——同一套紀律兩個地方條數不同，照 skill 做的人會漏掉它。現正本收斂到本 skill，該專案本地檔改為一行指路、只留專案特有的補充

## [0.8.1] - 2026-09-08
### Added
- 四條硬規則③補「遷移時不可弱化比對強度」：`h1:text-is('X')`（精確）改成 `get_by_role(name=i18n_t(...))`（預設模糊）會 strict mode violation——頁面若同時有「X」與「已填寫X」就整包紅（2026-09-07 實測一次改壞 15 支）。遷移目標是換掉寫死文字，不是順便換定位方式：比對強度、`level=`、容器 scope 都要原樣保留

## [0.8.0] - 2026-09-07
### Added
- 新增「四條硬規則：測試不得依賴環境既有資料」（critical-points.md 完整判準＋SKILL.md 摘要入口＋步驟 2 草稿檢核點）：①前提資料走產品入口自造，不寫死既有 Id、不直接 INSERT（INSERT 造出的資料形狀產品永遠不會產生）②期望值查來源推導且不得抄被測程式那句查詢（同源＝後端錯時測試一起錯、突變存活）③定位錨語系無關，優先產品既有錨→i18n key 取譯文→測試端 setAttribute，禁在產品碼埋測試專用屬性④沒資料不准 skip 要自己生（A 資料缺自造／B 環境具名 skipif／C 結構變改 fail）。另補「紅燈歸屬先分流」：端點 grep 命中 0 即環境缺功能非測試債，不得改測試遷就
### Changed
- 斷言規範移除「可見文字」作為穩定條件的例示——多語系專案切語系即全失效，改列 role/狀態/業務碼/產品既有 id；髒資料紀律補「只刪自己造的、不要 UPDATE 回原值」
### Fixed
- 明示 `assert xxx.get_by_text("中文").count() > 0` 屬定位器而非斷言（有 assert 字樣不等於豁免語系失效）

## [0.7.1] - 2026-07-10
### Fixed
- 修正 qa-flow.sh run 落點守門員在 Windows 誤擋：canon_test 用 realpath(C:/) 比對 canon_expected_dir 的 pwd -P(/c/) 格式不一致→合法落點被擋；改成兩邊統一 cd+pwd -P

## [0.7.0] - 2026-07-06
### Changed
- 架構改「QA agent 一手包」：qa-engineer 設計+自跑 Playwright MCP+codify+報告+回填 catalog，主 Agent 只派工收結論不親跑 MCP、實作 agent 不自驗（qa-engineer.md/qa-run.md/qa-plan.md/SKILL.md/test-plan-design.md 五檔改寫）；allow-list 前提（sub-agent 無法回應 permission prompt，mcp__playwright__* 須在 permissions.allow）寫進 README+SKILL+agent；hooks 相容性 review：landing-gate 已掃 subagent transcripts 相容、early-nudge 純 cwd 相容、project-knowledge-gate 補掃 subagent transcripts（原只掃單檔會誤 deny）、landing-gate block 訊息同步 draft-first 步序，test-gate.mjs 回歸 14/14 過；qa-flow.sh 依 §4 不動

## [0.6.0] - 2026-07-06
### Changed
- Phase 2 改 draft-first：預擬 codify 草稿（grep 原始碼填真實值、拿不到標 TODO-EXPLORE）→ qa-flow.sh run 首跑收失敗清單 → 只對失敗 CP 定向探索補值（≤5 一批）；新增假綠燈紀律（禁弱化斷言/恆真/改 skip 轉綠）；任務清單 #4/#5/#6 重排，探索從起手式降為補洞手段

## [0.5.6] - 2026-07-06
### Fixed
- 修 hooks 載入失敗：plugin.json 移除多餘的 hooks 欄位——hooks/hooks.json 本就自動載入，manifest 再引用會觸發 Duplicate hooks file 錯誤導致整組 hook 失效

## [0.5.5] - 2026-07-06
### Fixed
- PROJECT.md 必讀改機械強制：新增 project-knowledge-gate（PreToolUse deny 最多兩次、FAIL-OPEN）＋ qa-early-nudge 併知識層軟提醒，先軟後硬

## [0.5.4] - 2026-07-05
### Fixed
- browser-qa 新增專案 QA 知識層約定（tests/Project_Detail/PROJECT.md 路由入口＋bootstrap PROJECT-KNOWLEDGE 訊號）；audit 加格式守門，非本 plugin 骨架的 catalog 跳過孤兒稽核防誤判改寫

## [0.5.3] - 2026-07-05
### Fixed
- browser-qa 補長流程 context 經濟規範：snapshot 節制、批次沉澱、進度落檔、compact 徵兆分段（SKILL.md Explore + pitfalls I 段）

## [0.5.2] - 2026-07-04
### Fixed
- **audit --fix 對 JS 措辭精確化**：孤兒列備註原寫「函式已不存在」，對 playwright-js（用測試標題非函式）語意不符。改為中性的「對應測試已不存在」，同時涵蓋 py（函式）與 js（測試標題）。純文字，不動判定邏輯。

## [0.5.1] - 2026-07-04
### Fixed
- **playwright-js runner 落地判定修復**：先前 `audit` 只掃 `test_*.py` 的 `def test_`、Stop hook（`qa-landing-gate.js`）落地判定只認 `test_*.py`——JS 專案即使正確落地 `*.spec.js` + junit xml，仍會被 audit 把 catalog 的 JS 列全判成孤兒（資料破壞）、被 hook 誤判「沒落地」而 block。現 `audit` 依 runner 同時蒐集 py 函式名與 js 測試標題（`test('…')`/`.only`/`.skip` 變體），hook 落地判定同時接受 `test_*.py` 與 `*.spec.js/ts`。pytest 原路徑不受影響。
  - 已知限制（邊界）：JS 測試標題含引號或用模板字串時 audit 抽取會失準（少數列可能誤判孤兒），落地判定本身不受影響（認副檔名）。
- **落點基準防呆**：寫入端（`qa-flow.sh` WORKSPACE_DIR）與稽核端（`qa-landing-gate.js` cwd）定位優先序刻意不同（hook 以 harness `input.cwd` 為首選、防 AI `export CLAUDE_PROJECT_DIR` 蓋掉稽核基準）。兩處加互指註解「改一處要改兩處」，並載明正常情況下兩端同源。

## [0.5.0] - 2026-07-03
架構強化版：紅藍對抗（architecture 面向）挖出多個結構性盲點，逐項修補。

### Added
- **`qa-flow.sh audit [--fix]`**：核對 catalog 的「對應測試函式」欄 vs `tests/e2e/` 內實際存在的 `def test_`，揪出孤兒列（函式已消失＝catalog 漂移成看似權威的錯誤索引）；`--fix` 把孤兒列標 ❌未覆蓋（不刪列）。`bootstrap` 結尾自動跑一次（只警告），把漂移暴露在每次 QA 起點——SSOT 防漂移由自律升為機械化
- **`bootstrap` 環境自檢**：偵測 node（缺→醒目警告「Stop hook 落地強制在本機不會生效」）與 pytest 執行方式，避免同事機器缺依賴導致他律靜默失效
- **`bootstrap` 舊版 catalog 遷移**：偵測 0.3.1 時代 root 落點的 `catalog.md`（含本 plugin 表頭）→ 搬移或合併去重到 `tests/e2e/`，舊檔改名 `.migrated-<date>`
- **PostToolUse hook `qa-early-nudge.js`**：第一次用瀏覽器工具、且尚未 scaffold 時注入提示引導先走落地流程（remind-once、fail-open），把「測完才發現無法沉澱」的浪費擋在發生前（他律不再只在 Stop 才生效）
- **`hooks/test-gate.mjs`**：hook 回歸測試（合成 fixtures + 真實語料 + 委派/長 session 情境），改 hook 後 `node hooks/test-gate.mjs` 一鍵驗證誤擋/漏擋

### Fixed
- **【HIGH】委派即隱形**：Stop hook 原只掃主 transcript，主 Agent 把瀏覽器 QA 委派給 subagent（`Agent` 工具）時，實際 tool_use 記在獨立的 `subagents/*.jsonl`，主檔看不到 → 整套他律歸零放行。現掃描納入 subagent transcripts。同時修 `hasQaTrigger` 只認 `Task`（真實工具名是 `Agent`）的死碼
- **【MEDIUM】長 session enforcement 靜默關閉**：hook 原只讀尾 2MB，長 session 前段的瀏覽器操作被截斷漏看 → 放行。改為全檔逐行 streaming 掃描（分塊 + 跨塊行緩衝 + early-exit + 記憶體防線），fail-open 不變
- `qa-flow.sh run` 守門員 canonical 比對改「任一解析失敗→放行不誤擋」（移除舊的 fallback 到原始字串比對，那是 Windows temp/短檔名/junction 誤擋合法落點的來源）；字串層落點鎖定仍在，canonical 只多抓 symlink 逃逸

### Changed
- **兩階段設計誠實化**：實戰顯示 qa-engineer 設計階段常被跳過而 hook 照樣全綠（閘保產物 floor、文檔賣品質 ceiling 的落差）。SKILL/README 明寫「機械保證僅及產物層，測試設計品質屬建議流程、無法機械強制」；hook 的 block/warn（僅本來就要提醒時）追加一句「未偵測到 qa-engineer 設計階段」的零噪音提示
- `qa-flow.sh run` 的 `<date>` 參數改為可省略（預設今天）——確定性資訊不交給 AI（曾有 AI 傳字面 `<date>` 佔位符）

### Note
- qa-flow.sh 與兩個 hook 的邏輯改動經多輪對抗審查；hook 修掉一個 fail-open 破口（來源讀到一半失敗被誤當「掃完沒命中」而進 block/warn）；qa-flow 修掉「bootstrap 吞掉 audit 真失敗」與「migrate 誤搬使用者 catalog」兩處。架構強化經紅藍對抗 R1→R2 複驗收斂（R2 零新 ≥MEDIUM 弱點）
- **已知取捨（ACCEPT）**：`run` 守門員的 symlink 逃逸偵測採 fail-open——canonical 路徑解析失敗時放行（不誤擋）。字串層已擋所有非 symlink 逃逸（絕對路徑 / `..` / tests-e2e 外）；殘餘風險僅「Linux/Mac 建了真 symlink 且 realpath 剛好失敗」的極窄縫。此取捨源於 Windows temp/短檔名/junction 曾誤擋合法落點的實際痛點，寧可漏擋不誤擋

## [0.4.1] - 2026-07-02
### Added
- `qa-flow.sh run` 自動偵測 pytest 執行方式（pytest / python -m pytest / python3 / py）——Windows 無 pytest 命令時免自建 shim；強制 `PYTHONIOENCODING=utf-8` 避免中文輸出 UnicodeEncodeError
### Changed
- Stop hook `hasQaTrigger` 加認「執行過 qa-flow.sh 子命令」為觸發（抓「跑了流程卻漏 catalog 回填」），並排除 echo/grep 等「提及非執行」誤判
- BLOCK 與 WARN 改共用提醒計數（上限 2 次，第 3 次靜默）；偵測到落地即重置計數（下一輪新 QA 又有完整額度）

## [0.4.0] - 2026-07-02
### Added
- 內建 Stop hook `qa-landing-gate.js`（他律強制落地）：觸發 QA + 用瀏覽器工具 + 無落地產物（test_*.py / reports/*.xml / catalog 有資料列）→ 硬擋；FAIL-OPEN 設計（任何自身失敗→放行，絕不卡死 session），經 3 輪對抗審查。plugin.json 宣告 `hooks`
- 純 prompt 的 MANDATORY 規範擋不住 AI 跳過整個流程手動測，此 hook 是繞不過的他律兜底

## [0.3.5] - 2026-07-02
### Added
- `qa-flow.sh run` 落點守門員：測試檔實體路徑不在啟動目錄的 tests/e2e/ 下（鑽子目錄）→ 報錯擋下
### Changed
- 明訂 `CLAUDE_PROJECT_DIR` 必須設為環境的 Primary working directory、禁止 AI 自改成子目錄；README 加「你在哪啟動就落在哪」對照表

## [0.3.4] - 2026-07-02
### Changed
- 明訂「把 CP 沉澱成 runner」為核心必做，禁止問使用者「要不要沉澱」；唯一可問的是 greenfield 空目錄的環境安裝同意

## [0.3.3] - 2026-07-02
### Changed
- 測試計畫輸出改單一 TC 表（TC / 情境 / 操作步驟 / 證據 / 預期 / 需求，每列一條）；覆蓋矩陣與紅隊漏測複查轉為設計內部動作、不寫進交付輸出

## [0.3.2] - 2026-07-02
### Changed
- catalog.md 落點從 session 根目錄改到 `tests/e2e/`（與它索引的 test 檔 / report 同層）；Phase 1 計畫固定輸出格式，統一各次產出

## [0.3.1] - 2026-07-01
### Added
- 擴充 QA 觸發詞，涵蓋「執行 / 跑 / 存測試案例」「跑 e2e / 端對端」「回歸測試」等自然語意圖

## [0.3.0] - 2026-07-01
### Added
- 新增 `qa-flow.sh` 機械閘（bootstrap / scaffold / run / catalog）：落點鎖 `CLAUDE_PROJECT_DIR`、防假綠燈 grep、catalog 機械回填——把「一定要落地的動作」從純 prompt 規範改為腳本強制
- SKILL.md Phase 2 強制 TaskCreate 8 步清單
### Changed
- 沉澱載體固定優先 pytest-playwright（既有別的 runner 或使用者不同意裝 Python 才退而 JS）

## [0.2.x] - 2026-06
### Note
- 早期方法論成形期：情境覆蓋索引（§0.5）、落地路徑白話化、多輪對齊稽核與紅藍對抗修內部一致性（詳見 git log）
