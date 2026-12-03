---
description: 關閉開發服務：只停本 plugin 健檢腳本起的程序；別人起的服務先顯示佔用者、使用者明講才處理。
argument-hint: [服務名（tests/Project_Detail/SMOKE.json 的 services[].name）；省略＝全部]
---

關閉開發服務。範圍：

$ARGUMENTS

每次呼叫 `qa-flow.sh` 都帶 `CLAUDE_PROJECT_DIR=<Primary working directory>`（原封不動；理由見 `qa-run.md` 的落點鐵則）。
服務清單與 port 一律讀專案的 `tests/Project_Detail/SMOKE.json`（`services[]`），**本命令不寫死任何 port**。

1. **停本腳本起的**：`qa-flow.sh smoke-stop`——只停狀態檔記錄、且 PID 建立時間與身分相符的程序（`smoke-try`／`smoke-preflight` 起的）。
   上面指定了服務名時改跑 `qa-flow.sh smoke-stop --service <名>`（可重複帶多個），只停那幾個服務，其餘本腳本起的服務保持運行（它不會碰別人起的程序）。
2. **列出還佔著 port 的**：`smoke-stop` 停完之後會自己列出 `SMOKE.json` 各服務 port 上還在聽的程序（PID 與命令列，命令列裡的密碼、token 已遮罩）；
   沒有要停的也一樣會列。照它的輸出回報即可，**不要另外跑** `Get-CimInstance`／`ps` 看完整命令列——那會把沒遮罩的密碼、token 印進對話與紀錄。
3. **別人起的服務不自己殺**：把上一步的佔用者清單回報使用者；只有使用者**當次明講**要關哪一個，才關那一個，並在回報寫明關了什麼。
   不憑父子關係判斷「這是孤兒」——同一台機器可能有別的 session 正在用（見 `knowledge/pitfalls.md` N 段）。
4. 回報結果摘要：

| 服務 | port | 結果（已停止／本來就沒在跑／別人起的、未處理＋佔用者） |
|------|------|--------------------------------------------------------|
