# 測試環境知識（從 repo 推回）

> QA 第一次在本專案跑測試時，從 repo 讀設定檔推回下列值並寫進來；**每一列都附出處（檔:行）**，值以出處為準。
> 帳號密碼、token 本體不寫在這裡：只寫「在哪個檔、哪個鍵」與「放哪個環境變數」。正式環境的主機一律不碰，比對時讀出處確認。
> 推回的值同步填進 `tests/e2e/targets/localhost.toml`、`tests/e2e/qa-webwright.json`（`db`、`api` 段）與 `tests/e2e/helpers/identity.py`。

## 服務與 port

| 服務 | 起法（指令） | port／scheme | 健康檢查 | 出處 |
|------|--------------|--------------|----------|------|
| <待填> | | | | <例：後端啟動設定、前端 package.json scripts、vite.config.*> |

起服務的坑（環境名漏帶會回退預設設定、hot reload 會中斷測試等）見 browser-qa skill 的 `knowledge/pitfalls.md` D 段；本專案特有的寫進 `test-pitfalls.md`。

## DB 連線

| 項目 | 值或位置 | 出處 |
|------|----------|------|
| 測試庫位址／庫名 | <待填> | <例：後端本機環境設定檔的連線字串> |
| 測試帳號 | <待填：只寫帳號名，密碼放環境變數 QA_DB_PASSWORD> | |
| connector | <sqlite:… ／ helpers.db:sqlcmd_connector ／ helpers.db:pyodbc_connector ／ 專案自訂> | `tests/e2e/qa-webwright.json` 的 `db.connector` |

這顆庫是不是專用測試庫（可破壞）：<待填；不是的話寫清楚哪些表不能動>

## 測試身分

| 項目 | 值或位置 | 出處 |
|------|----------|------|
| 測試 token 來源 | <待填：repo 內已進版控的測試 token 檔案（沒進版控的寫檔名＋改設環境變數 `<前綴>TEST_TOKEN`），或 dev 模式自動登入、或登入畫面> | |
| token 怎麼交給前端 | <none／local_storage／cookie／header> | `targets/localhost.toml` 的 `[identity] inject` |
| payload 欄位名 | <帳號、email 的鍵名> | `helpers/identity.py` 的 `CLAIMS` |

## 業務碼

後端成功回應的業務碼與鍵名：<待填>（出處：<統一回應包裝類別或錯誤碼列舉>）→ `qa-webwright.json` 的 `api.ok_code`／`api.code_field`

## 外部系統與副作用

| 外部系統 | 本機是 mock 還是真連 | 測試會不會觸發真實副作用 | 出處 |
|----------|----------------------|--------------------------|------|
| <待填> | | | |
