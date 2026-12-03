# e2e 測試（pytest-playwright）

> 本檔是**操作摘要**，不是完整紀律。執行紀律與測試設計方法論的正本是 qa-webwright plugin 的 `browser-qa` skill
> （`methodology/`、`knowledge/pitfalls.md`）；本檔只寫本專案怎麼跑、放哪、環境怎麼配，**條文不重述**——
> 重述的兩份很快就會分歧。專案特有的 QA 知識（踩坑、環境、UI 操作規範）放 `tests/Project_Detail/`，入口 `PROJECT.md`。
>
> 標 `<待填>` 的地方由 QA 從 repo 推回後填寫（出處一併寫進 `tests/Project_Detail/environment.md`）。

## 安裝（一次）

本檔指令以 macOS／Linux 的 `python3` 寫；Windows 一律換成 `python`（或 `py`）。

```bash
python3 -m pip install pytest-playwright
python3 -m playwright install chromium
```

## 前置：服務要起著

<待填：要起哪些服務、各自的 port 與健康檢查網址>。起法正本：`tests/Project_Detail/SMOKE.json`（`/qa-webwright:smoke` 用）或專案 CLAUDE.md；本檔不抄指令。

## 跑

```bash
# 單一資料夾（一律經 qa-flow.sh：先驗測試函式真的寫入，再出 junit 報告、記 .runs/results.sqlite、重生 CATALOG）
CLAUDE_PROJECT_DIR=<專案根> bash <browser-qa skill>/qa-flow.sh run <模組> <模組>/test_<模組>.py
# 直接 pytest（在 tests/e2e 下）
python3 -m pytest <模組>/test_<模組>.py -q
python3 -m pytest -m P0                       # 依等級
QA_BATCH=<批次名> python3 -m pytest ...        # 執行紀錄的批次名（.runs/results.sqlite）
```

批次總覽與各模組最後執行結果見 `CATALOG.md`（生成檔，禁手改）；情境正本是各 `<模組>/COVERAGE.md`。

## 順序與狀態隔離

寫入型測試（會改共用狀態的）序列跑，讀取型才可以並行。細節見 skill 的 `knowledge/pitfalls.md` N 段。<待填：本專案已知不能並行的資料夾>

## 結構（復用機制）

| 路徑 | 角色 | 復用點 |
|------|------|--------|
| `conftest.py` | 共用 fixtures（`base_url`／`authed_page`／`api`／`api_context`／console 閘）＋ qa-webwright 掛點 | 每支測試直接用 fixture，不重寫 setup |
| `helpers/env.py` | 目標站台設定（`targets/<站台>.toml`）＋環境變數覆寫＋能力旗標 | 網址、能力一律從這裡取，不在測試檔寫死 |
| `helpers/identity.py` | 測試身分從當前 token 反查 | 換 token 測試照樣綠 |
| `helpers/db.py` | DB 連線（`qa-webwright.json` 的 `db` 段＋環境變數） | 讀回驗證、teardown |
| `helpers/api.py` | `ApiRecorder`、`assert_business_ok` | 等 API 回來、看業務碼 |
| `helpers/i18n.py` | `t(key)` 取譯文（匯入成 `i18n_t`，`tools/i18n_key_check.py` 才驗得到 key） | 定位與斷言不寫死顯示文字 |
| `<模組>/page.py` | Page Object：導航與操作封成語意方法 | 測試檔只描述步驟與斷言 |
| `<模組>/test_*.py` | 測試本體 | — |
| `<模組>/COVERAGE.md` | 情境正本（白話情境 ↔ 測試函式 ↔ 覆蓋狀態） | `qa-flow.sh catalog` 登記、`audit` 驗 drift 0/0/0 |

新增測試放哪：同一個頁面／功能的進同一個 `<模組>/`；新頁面用 `qa-flow.sh scaffold <模組> pytest` 建資料夾骨架。

## 寫測試前必讀：空庫可跑通

判準一句話：**把業務資料清空、只留 schema 與字典，這支測試仍該能跑通**；換一顆 token、換一個測試身分，也要照樣綠。
條文見 skill 的 `methodology/critical-points.md`「五條硬規則」，**本檔不重述**。

## 造被測狀態：不得繞過產品入口

直接寫業務主體表造狀態原則上違規；例外判準、放行註記格式（`# SCAN-REVIEWED:`）見 skill 的 `methodology/test-asset-hygiene.md` §6。
本專案的例外類別清單：

| 類別 | 產品端證據（檔:行） | 由誰裁定 |
|------|---------------------|----------|
| <待填，沒有就寫「無」> | | 使用者 |

## 測試資料硬編禁令

機械閘＝`tools/hardcode_check.py`（寫測試檔當下由 hook 跑；交付前自己跑一次 `python3 tools/hardcode_check.py <模組> --baseline` 並貼輸出）。
類別與判準見該工具 `--help` 與 skill 的 `methodology/test-asset-hygiene.md`；G 類覆核註記 `# G-REVIEWED:` 見同檔 §7。

## 身分怎麼取得

<待填：測試身分的來源（repo 內已進版控的測試 token 檔案、環境變數、dev 模式自動登入、或登入畫面）；換身分時要改哪裡>

## 環境變數總表

讀取處（檔:行）是唯一權威：表格與程式不符時以程式為準，並回頭修表。前綴＝`qa-webwright.json` 的 `env_prefix`（預設 `QA_`）。

| 變數 | 讀取處 | 未設時 | 設錯的症狀 |
|------|--------|--------|------------|
| `QA_TARGET` | `helpers/env.py` | `localhost` | 找不到 `targets/<名稱>.toml` 直接報錯 |
| `QA_BASE_URL` | `helpers/env.py` | 站台設定檔的 `web_base_url` | 導航 `ERR_CONNECTION_REFUSED` |
| `QA_API_URL` | `helpers/env.py` | 站台設定檔的 `api_base_url` | `api_context` 打錯後端 |
| `QA_TEST_TOKEN` | `helpers/identity.py` | 站台 token 檔 → `identity.DEFAULT_TEST_TOKEN` | 401／權限不足 |
| `QA_DB_CONNECTOR`／`QA_DB_*` | `helpers/db.py` | `qa-webwright.json` 的 `db` 段 | 連線失敗、查錯庫 |
| `QA_I18N_DIR`、`QA_LOCALE` | `helpers/i18n.py` | 未設 I18N_DIR 直接報錯；語系用站台設定檔 | 定位器 timeout |
| `QA_CONSOLE_GATE` | `helpers/console_gate.py` | `warn` | — |
| `QA_BATCH` | qa-webwright 掛點 | 自動命名 | 執行紀錄批次名錯 |
| <待填：專案自己加的變數> | | | |

## 目標站台

`targets/<站台>.toml` 一份就是一個站台；`QA_TARGET=<名稱>` 選。其他地方一律問能力旗標（`env.capability("db_access")`），不問站台名字。
站台沒有 DB 存取時：整支只能靠 DB 驗的標 `@pytest.mark.needs_db("理由")`，局部斷言用 `if env.db_readback("…"):` 包住——沒驗的會在總結區列出。

| 站台 | 能力差異 | 限制 |
|------|----------|------|
| localhost | <待填> | |

## codify 閉環

探索 → 預擬草稿（每個 critical point 一行 assert）→ `qa-flow.sh run` → `qa-flow.sh catalog` 登記 → `qa-flow.sh audit` 確認 drift 0/0/0。
完成判準與兩原則（能走 UI 就走 UI；成功判準看業務碼＋寫入必讀回）見 skill 的 `SKILL.md`「執行清單（完成判準）」。

## 並行的已知限制

<待填：哪些資料夾共用狀態、不能同時跑；沒有就寫「無」>

## 已知問題（待修，非測試問題）

<待填>
