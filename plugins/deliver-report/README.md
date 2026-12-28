# deliver-report

把工作成果變成**對外產物**。六個 skill，共用同一套對外鐵則與同一套交付前自檢。

| skill | 產出什麼 | 什麼時候用 |
|-------|----------|-----------|
| **deliver-report** | 一段**訊息／信**（可整段複製） | 一批檔案已產好、要寫段話交給客戶／工程端／主管；或回覆對方的提問並附報告 |
| **test-report-docx** | 一份**測試報告 DOCX 檔** | 測試已做完、證據在手，要把結果文件化給 PM／客戶簽核轉發 |
| **daily-report** | 一封**工作日報**（核可後寄出） | 把當天散在各專案的工作，濃縮成主管／客戶看得懂的日報 |
| **to-checklist** | 一份**確認清單 PDF**（附 Markdown 原稿） | 有幾件事要對方拍板才能往下做，要在會議上逐項對齊或寄給對方逐項回覆（僅點名觸發） |
| **msproject-wbs** | 一份**WBS 專案時程**（MS Project 可匯入的 XML＋交付用 XLSX） | 要排開發時程、工作分解、甘特圖給對方，或要「能匯入 MS Project 的時程表」 |
| **check-before** | 一份**自檢結果**（不改檔） | 指定一份要交出去的文件（docx／pptx／xlsx／md／txt／pdf），交付前跑易讀性檢查與文件屬性檢查（標題、作者留著產生工具的預設值、含 AI 工具名稱就擋）；可選擇對照客戶最新來信（`--thread`）、與上一版比對合約條款（`--prev`），沒給就列成「這次沒檢查到」；pptx／docx／pdf 另做視覺檢查（用 PowerPoint／Word 實際排版抓疊字、字跑出方塊、超出頁面，每頁出圖逐張看）。它的腳本也已接進其他 subskill 的產檔／寄送腳本自動跑（這些呼叫端不跑視覺檢查） |

前兩者的分流判準一句：**對方收到的是「文字」還是「檔案」？** 兩者常前後接續——報告檔產好之後要寫段訊息把它交出去，就換 `deliver-report`。

## 為什麼這三個放在一起

因為它們是同一件事的三種形態：**把我方做的事，講給不懂技術、也不該知道我方流程的人聽。**

共通鐵則：**嚴禁 AI／內部流程／異動紀錄字眼**（紅藍對抗、QA、plugin、session、AI、「本次查核」、「第 N 輪」…）、**預設讀者不懂技術**、**只講交付物與結論，不講我方怎麼做出來的**。

這條鐵則兩邊都是**血淚換來的**，而且各自獨立踩過同一個坑——daily-report 的 `content_guard.py` docstring 記載：首次寄出的日報就含 9 處洩漏（「Claude Code 用量」「AI 工作流程」「plugin 推薦清單」）。

## 共用的東西

- `references/document-readability.md`（**plugin 層級共用一份**）：交付文件易讀性十六條鐵則＋交付前必做的十一項機械掃描。每一條都是使用者當面指出過 2~4 次的實案。
- `references/flowchart.py`：交付文件的流程圖產生器（Python＋Pillow，輸出 PNG），配合鐵則 16。存檔前檢查字超出方塊、方塊重疊、線穿過方塊、線壓到標題，不合格就報錯不寫檔。測試 `hooks/tests/flowchart.test.py`。
- `hooks/lib/transcript-io.js`：hook 讀 transcript 的唯一讀法，**不把整份 transcript 讀成字串**。只看本回合的 Stop hook 用 `readTurnLines`（從檔尾往回讀到最後一則使用者輸入就停，往回超過 64 MB 還沒找到就放行）；要看整個 session 的（upload-count 的跨回合清附件、daily-draft-gate 找草稿主旨）用 `readLineBatches` 分塊讀。起因：2026-11-11 長 session 的 transcript 到 360 MB，舊寫法每支 hook 峰值約 1.1 GB，Stop 時多支同時跑就 heap out of memory。新增讀 transcript 的 hook 一律用它。測試 `hooks/tests/transcript-io.test.js`（80 MB transcript、64 MB heap、峰值 RSS 上限）。
- `hooks/lib/readability-scan.core.js`：上述鐵則中「機器判得準」那幾項的**唯一實作**。Stop hook 與 `skills/check-before/scripts/check_doc.js` 都 require 它，判準改一處全部生效。`check_doc.js` 是 CLI（exit 0 通過／1 有硬缺陷／2 讀不到；本機沒有 Python 時 xlsx／pdf 內容與文件屬性列為「這次沒檢查到」並提醒安裝，不算 exit 2），已接進各 subskill 自己的腳本自動跑：to-checklist 的 `md_to_pdf.py`（轉檔前）、test-report-docx 的 `report_gate.verify_docx()`（閘三）、msproject-wbs 的 `mspdi-to-xlsx.py`（XLSX 產檔前）、daily-report 的 `send_common.prepare_send`（寄送前置）；daily-report 的 MCP 草稿路徑由 PreToolUse hook `hooks/daily-draft-gate.js` 在建立／更新 Gmail 草稿前跑內容閘與易讀性閘，沒過就拒絕建立。deliver-report 沒有產檔腳本，由下面的 Stop hook 掃本回合提到或寫過的交付檔（任何位置與格式）。
- `skills/check-before/scripts/visual_check.py`：視覺檢查。先用對方實際的軟體排版成 PDF（Windows：PowerPoint／Word；macOS：PowerPoint／Word，簡報另可退到 Keynote；各平台最後退到 LibreOffice），再讀每個字實際畫出的位置判疊字、字跑出方塊、超出頁面、字太小，每頁輸出 PNG。pptx 由 `check_doc.js` 預設呼叫，docx／pdf 要加 `--visual`（check-before 一律加）。回歸測試 `hooks/tests/visual/run_fixtures.py`。
- `hooks/visual-view-gate.js`：Stop hook，視覺檢查印出的每頁圖片都要在本回合被 Read 過，漏看就擋。機器只判得準字形互相壓到，SmartArt、圖片裡的字這類疊字要看圖才抓得到，寫在 SKILL.md 是自律、AI 會只看總覽，所以用 hook。測試 `hooks/tests/visual-view-gate.test.js`。
- `hooks/attach-handback-gate.js`：Stop hook，**附檔不准丟回給使用者自己拖**。本回合收尾那段回覆逐句看，同一句有附件對象（附件／附檔／檔案）又是叫使用者動手（拖進／拖入、你／您…附上／上傳、自行／手動附）就擋下，並列出三條代附路徑（預設：瀏覽器對草稿 viewUrl 的 file input 上傳；瀏覽器不能用才用 attachments base64——模型要逐字輸出整個檔案，13 KB 實測約 8 分鐘，看起來像卡住；真的不行時寫「無法代附：<理由>」）。引號內的例句、回顧／否定句、「我自己附」、markdown 表格列不算；同一回合第二次 Stop 改提醒放行。同一支也擋**問使用者可不可以下載附件**（要我／要不要／可以讓我…下載附件嗎、下載前要你同意、你回「可以」我就下載）——下載附件直接做，存到 scratchpad 新建的空資料夾；真的下載不了寫一行「無法代下載：<理由>」。測試 `hooks/tests/attach-handback.test.js`（含 2026-10-11、2026-11-02 實案句）。
- **稱謂行下一行直接接正文、不留空行**（使用者固定偏好；2026-11-04 實案：回覆草稿寫成「Hi Tina,」＋空行，先是 `create_draft` 的 `body`、Gmail 工具斷線後又在 Chrome 用 `javascript_tool` 寫 `["Hi Tina,","",…]`，截圖退件「怎麼又有信第二行是空白」）：`hooks/greeting-gate.js`（PreToolUse）擋 Gmail 寫入（`create_draft`／`update_draft`／`reply`／`send_message`）的 `body` 稱謂行下一行空行、`htmlBody` 稱謂行後 `<br><br>`／`<br>&nbsp;<br>`／`</div><div><br></div>`（剝掉引用區與簽名檔、只看開頭那一行），以及瀏覽器打字類工具（Chrome 擴充 `javascript_tool`／`computer`／`form_input`／`browser_batch`、Playwright `browser_type`／`browser_evaluate`／`browser_fill_form`／`browser_run_code_unsafe`）參數裡的「稱謂＋空行」（真換行、程式碼裡的字面 `

`、`<br><br>`、逐行陣列）。判準在 `hooks/lib/draft-checks.core.js` 的 `greetingGapText`／`greetingGapHtml`／`greetingGapInStrings`（測試 `hooks/tests/greeting-gate.test.js`）。
- **附件清單要和實際附的檔對得上**（2026-10-11 實案：信裡列 3 個檔、只附 2 個）：信裡的附件清單（「附件 N 份：」標題列＋`<ol>`／`<ul><li>`，只數第一層、含 `<a href>` 的項目視為雲端連結不計）有兩道閘把關。走 API 附檔時，`hooks/gmail-draft-attachment-gate.js`（PreToolUse）比對清單項數、標題份數、檔名與 `attachments`，不符就擋下、草稿不建立（測試 `hooks/tests/attachment-list.test.js`）；走瀏覽器上傳時，`hooks/upload-count-gate.js`（Stop）在本回合有成功上傳時，比對清單與建草稿後實際上傳成功的檔，少傳、傳錯、上傳後又被不帶附件的 `update_draft` 清掉都擋，同回合第二次改提醒放行；上傳歸給哪封草稿看上傳前那個分頁開的網址——草稿網址（`msg-a:`）、草稿匣的 `compose=<messageId>` 或對得上寫入回傳 `viewUrl` 的信串都認得；開著對不上任何寫入的信串或非 Gmail 網站就不歸屬、也不套「session 只寫過一封就是它」的推定（2026-11-04 誤判實案）（測試 `hooks/tests/upload-count.test.js`）。兩道閘共用 `hooks/lib/draft-checks.core.js` 的 `parseAttachmentList`／`compareAttachmentList`。
- **改既有草稿不得覆蓋使用者的手改**（2026-10-20 實案：使用者在 Gmail 介面刪掉的 repo 表格被上一版文字原樣寫回）：`hooks/gmail-draft-stale-gate.js`（PreToolUse，只掛 `update_draft`）——同一封草稿自上次 `create_draft`／`update_draft` 成功後，沒有帶 htmlBody 的 `get_draft` 讀回，就擋下這次 `update_draft`；記號 `stale:<draftId>` 由 `gmail-draft-posttool-gate.js` 在寫入成功時記、讀回帶 htmlBody 時銷，存在共用狀態檔 `~/.claude/deliver-report/draft-link-gate/warned.json`。閘只管「讀過沒」；讀回後要以它為底、只改被要求的幾處、改完切段比對，見 SKILL.md 第三步之三要點 6。測試 `hooks/tests/stale-draft.test.js`（實跑兩支 hook 子程序，狀態目錄隔離在暫存家目錄）。
- `hooks/doc-readability-gate.js`：Stop hook，把上述判準做成交付前機械閘。**deliver-report、test-report-docx、to-checklist、msproject-wbs 會觸發**（Skill 工具或斜線指令叫起都算）。掃兩種來源：本回合提到或寫過的交付檔（交付訊息裡的檔名、Write 寫出的檔；任何位置、docx／md／txt／pdf／pptx／xlsx，最多 6 份；文件屬性不在 Stop hook 範圍），以及目前目錄、`_work/`、`docs/`、`output/` 內近 6 小時改過的 docx 與 `checklist-*.md`；docx 有目錄時另檢查目錄頁碼（每次最多 2 份）。回合起點排除 `isMeta` 的 user 行——Skill 叫起後注入的說明內容與 Stop hook feedback 都是這種行，舊版把它當成起點，照真實行順序實測時閘不會觸發（回歸測試 `hooks/tests/turn-start.test.js`、`doc-gate-scope.test.js`）。本機沒有 Python 而讀不了的檔（xlsx、pdf）不擋，結束時提醒哪幾份沒檢查、要裝什麼。
- **草稿不得弄丟使用者的 Gmail 簽名檔**（2026-10-21 實案：建新信草稿後簽名檔不見；實測 `create_draft` 預設不帶簽名檔、`update_draft` 帶新內文會把簽名檔清掉）：`hooks/gmail-draft-signature-gate.js`（PreToolUse，`create_draft`／`update_draft`）——`create_draft` 沒帶 `includeSignature: true` 就擋；內文已有 `gmail_signature` 又帶 `true`（會兩份）也擋；`update_draft` 改了內文、新內文卻沒有 `gmail_signature`，而這封草稿原本有簽名就擋；原本有沒有簽名由 `gmail-draft-posttool-gate.js` 在 `get_draft` 讀回與寫入成功時記在共用狀態檔（`sig:<id>`／`nosig:<id>`），本 session 沒讀回過就要求先讀回，讀回確認原本沒簽名的草稿（舊草稿、網頁建的、帳號沒設簽名）直接放行。各道內容閘（posttool 的機敏字／網址／標籤白名單、Stop 閘、日報內容閘）掃描前都先用 `stripSignature()` 拿掉整段簽名檔，簽名裡的電話、email、網址、`<span style>` 不算本次寫的正文。判準在 `draft-checks.core.js` 的 `signatureProblem()`／`stripSignature()`（Stop 閘自帶一份副本，漂移比對在測試裡），測試 `hooks/tests/signature-gate.test.js`（42 例，實跑 hook 子程序）。範圍只到 `create_draft`／`update_draft`：`send_message`／`reply` 直接寄出的信、daily-report 的 SMTP／OAuth 直寄路徑都不經這道閘，也都不會自動帶簽名檔。
- `hooks/daily-draft-gate.js`：PreToolUse hook（`mcp__claude_ai_Gmail__create_draft`／`update_draft`）。主旨含「工作日報」的草稿，內文先跑 `content_guard.py` 與 `check_doc.js`，任一不過就拒絕建立草稿——daily-report 的 MCP 草稿路徑原本不經任何腳本、兩道閘只靠自律。回歸測試 `hooks/tests/daily-draft-gate.test.js`。
- `hooks/gmail-draft-link-gate.js`：Stop hook，**七項檢查、全部只提醒不硬擋**。守的是**寄出去就收不回來**的那一段——上面那支閘掃的是檔案，**草稿本身原本沒有任何人掃**，而它才是真正到外人手上的東西。只讀 transcript 裡已發生的工具呼叫與回傳（**不碰 Gmail API、不需憑證**）。
  ⚠ **這支在正常交付流程下幾乎不會開火**：它只掃「最後一則使用者輸入之後」的工具呼叫，而使用者通常會在建完草稿後再講一句話，草稿就全部落在掃描窗外。實際生效的是下一條的 PostToolUse，這支留作判準的回歸基準。七項檢查是：
  - **網址被改寫**（建了含網址的草稿卻沒讀回檢查／讀回的顯示文字裡驗出 `google.com/url?q=`）。`href` 被改寫是正常的、不算壞——偵測前先剝掉標籤屬性，避免把已正確處理的 `htmlBody` 草稿誤判
  - **掉出信串**（`update_draft` 後 threadId 變成自己的 id，送出去會變成新信，Gmail 介面看不出來）
  - **佔位符外流**（`<收件人>`、`[站台網址]`、`___`）
  - **Markdown 外流**（`**粗體**`／`## 標題`／`|表格|`，Gmail 純文字會原樣顯示）
  - **標籤白名單**（`htmlBody` 只准 `<br>` `<hr>` `<b>` `<i>` `<u>` `<ul>` `<ol>` `<li>` `<a>` `<pre>` `<table>` `<tr>` `<td>` `<th>`，另放行等價寫法 `<strong>` `<em>` `<code>` `<thead>` `<tbody>`；屬性同樣走白名單（href dir title target rel alt lang name id role aria-* 與表格屬性），禁 `<p>`／`class=`／`style=`／`data-*`／`on…=`——草稿要讓使用者在富文本編輯器裡微調，塞這些結構進去改一個字就跑版。`style=` 只有表格類標籤可帶，框線必須內嵌）
  - **手打序號／列點**（`htmlBody` 行首手打「1.」「2、」「(1)」「・」「- 」，同類兩處以上才報；`<pre>`、引用原信、小數不算——提醒改用 `<ol>`／`<ul><li>`。判準 `handTypedLists()`，兩份副本的漂移比對在 `tests/hand-typed-lists.test.js`）
  - **說有附檔卻沒帶**（僅 PostToolUse：內文寫附上／附件／attached，這次寫入卻沒帶 `attachments`；update_draft 另提醒不帶會清掉既有附件。引用的原信不算）
  - **機敏內容**（憑證／個資，共用 `banned-patterns.json`，命中值遮蔽）
  - **公文式敬稱**（advisory，措辭是「請確認」且不遮蔽——依易讀性鐵則 14，這組天生會誤判）
- `hooks/gmail-draft-paragraph-gate.js`：**PreToolUse hook，硬擋 `<p>`**。matcher `mcp__claude_ai_Gmail__(create_draft|update_draft)`，`htmlBody` 剝掉簽名檔（`gmail_signature`）與引用區（`gmail_quote`／`gmail_extra`／`gmail_attr` 的 div、`blockquote`——原信若是 Outlook 寫的滿是 `<p class="MsoNormal">`，那是對方的）之後還有 `<p>` 開頭標籤就 deny：`create_draft` 草稿不會建立、`update_draft` 既有草稿不會被改。為什麼要硬擋：SKILL.md 自 0.18.0 就禁 `<p>`、PostToolUse 白名單也會報，但 2026-11-03 回覆草稿寫成 `<p>Hi Soloment,<br>…</p>` 被當場提醒卻照樣交付（同一 session 這句提醒出現 9 次），Gmail 把 `<p>` 邊距原樣顯示、收件人列和稱謂行之間空一大段，使用者截圖退件。只擋 `<p>`、不擋其餘白名單外標籤：使用者在介面手改過的草稿讀回會帶編輯器自己的巢狀 `<div>`／`<span>`，硬擋會讓「以讀回為底改草稿」走不下去。判準 `paragraphTags()`／`stripQuotedRegions()`，兩者共用 `scanTags()` 單趟字元掃描（線性；註解、屬性值裡的 `<p>`、`&lt;p&gt;`、`<pre>`／`<param>`／`<p:custom>`、沒有收尾 `>` 的標籤不算；`<P>`、`<p\n…>`、`<p/>` 都算；引用區沒收尾就照正文算；只掃前 200000 字元）。**不用正則剝引用區、也不呼叫正則版 `stripSignature()`**：2026-11-03 獨立審查實測正則版在 `'<div '.repeat(50000)` 這類沒有 `>` 的輸入上二次方回溯、跑 19 秒，超過 15 秒 timeout 被中止＝閘靜默失效；改掃描器後同一批輸入全部 <50ms。測試 `tests/paragraph-gate.test.js`（62 例，實跑子程序，含審查提出的 13 組惡意輸入計時）。
- `hooks/gmail-draft-posttool-gate.js`：**PostToolUse hook，這才是實際生效的那一道**。matcher `mcp__claude_ai_Gmail__(create_draft|update_draft|get_draft)`，在草稿工具**回傳當下**就跑上述七項檢查，完全不經過回合切割，所以不會被「使用者又講了一句話」沖掉。判準放在 `hooks/lib/draft-checks.core.js`。
  ⚠ **Stop hook 目前尚未接上這個模組**（本次刻意不動它，保留回歸基準），所以同一個判準有兩份副本。兩份是否一致由 `tests/disallowed-tags.test.js` 的漂移偵測段機械比對——同一批 65 個案例餵兩份、逐例比對輸出，不一致就 `exit 1`（已用人工注入漂移實測有效）。
  - 掉串偵測有**兩支不同證據的判準**：`detachedThreads()` 比對同一草稿多次觀測間 threadId 的變動；`detachedReplyDrafts()` 只看單次回傳——主旨是 `Re:`／`回覆` 或 input 帶 `replyToMessageId`，卻回傳的 `threadId` 等於這封草稿自己的 id，就是一次就掉串（`messageId` 有回就用它比，缺了退回用 `id`）。前者要兩次觀測才判得出來，後者補的正是這個盲區。
  - 同一封草稿的同一項問題**只講一次**（狀態記在 `~/.claude/deliver-report/draft-link-gate/warned.json`），不對早已定案的舊草稿反覆出聲。
  - PostToolUse 無法阻擋（工具已經跑完），一律 exit 0；解析失敗、判不出來一律放行。
- `skills/daily-report/scripts/content_guard.py`：日報**寄送前**的硬閘（Python 掃 .md，命中 exit 1），另含憑證／個資 pattern。**公文式敬稱組例外**：只印提醒、exit 0 不擋（`ADVISORY_GROUPS`，理由見易讀性鐵則 14）。
- `references/banned-patterns.json`（**兩道閘共用的單一事實來源**）：憑證／個資／AI 工具名稱／AI 工具鏈字眼／異動紀錄用語的禁用樣式。兩支閘各自讀這一份，**改一次兩邊生效**。
  AI 工具名稱（`ai_tool_names`，docx 與日報都套）用品牌族寫法，不逐一列版本；另外 `readability-scan.core.js` 的 `harvestLocalAiNames()` 每次掃描時自動蒐集本機已安裝的 AI 工具名稱（Claude Code plugin／marketplace／MCP、描述標為 AI 的全域 npm CLI），新裝的工具不必手動加。
  每組帶 `applies_to` 標明適用產物——`credentials`／`pii` 兩邊都套；`ai_toolchain`／`email`／`money` 只套日報；`revision_history` 只套文件。兩支閘的**實作**仍是兩份（語言與掃描對象不同：Node 掃 .docx、Python 掃待寄的 .md），但**規則**只有一份。
  兩邊都保留內建 fallback：共用檔讀不到或壞掉時照樣運作，不因少一個檔而整個失效。

---

# skill：msproject-wbs（WBS 專案時程）

產生 MS Project 可直接匯入的 WBS 時程 XML（MSPDI 格式）：模組→主條目→細部工項三層、工期、負責資源、前置依賴、資源指派，日期照依賴鏈自動展開成甘特圖；支援依賴鏈自動排與週次／天粒度落位兩種排程、里程碑、貫穿全期工項、預計完成% 公式欄。手刻 MSPDI XML 極易踩雷（打不開／日期全塌到起始日／工期顯示 0），這些雷已編碼進 `skills/msproject-wbs/scripts/generate-wbs.mjs`（含 Task 子元素順序白名單＋生成期自檢）。流程與雷區清單見 `skills/msproject-wbs/SKILL.md`。

觸發詞：「WBS」「工作分解」「專案時程」「甘特圖」「MS Project 檔」「排一份 N 天 / N 人的開發計畫」。

**交付用 XLSX**：`skills/msproject-wbs/scripts/mspdi-to-xlsx.py` 直接從 XML 轉出內容與 MS Project 匯出一致的 XLSX（階層縮排、層級配色、凍結窗格、可摺疊大綱），免去「匯入 MS Project → 存 MPP → 另存 XLSX」的手工。產檔前自動跑 `check_doc.js`（同一套易讀性與文件屬性判準），有硬缺陷就不產出、exit 1；文件屬性的標題取專案名稱、作者用 `--author` 指定（省略留空）、應用程式寫成 Microsoft Excel，不留 openpyxl 的預設值。這支要直接從 plugin 目錄執行，複製出去找不到自檢腳本會拒絕產檔。判定看 check_doc 的 `pass`：有硬缺陷、或因環境缺東西（例如找不到 Python）沒檢查到文件內容／屬性，都不產出；自檢沒過、逾時或任何例外都走同一套失敗訊息（不只丟 traceback）、不留下暫存檔（清不掉時只印警告，不蓋掉原本的錯誤），上一版交付檔還在時會提醒它已過期。暫存檔放在交付檔所在資料夾裡本次專用的暫存資料夾、檔名和交付檔相同（Windows 上路徑太長、暫存放不下時先講明），跑完整個刪掉，不會覆寫或刪掉旁邊的同名檔，交付檔權限跟一般新檔案一樣；XML 沒有專案名稱時標題取交付檔名；輸出資料夾不存在、輸出位置不是 .xlsx 檔案或是資料夾時，轉檔前就講明、不產出。測試 `hooks/tests/mspdi-to-xlsx.test.py`（109 例，交付檔權限一例只在 POSIX 跑、長路徑十三例只在 Windows 跑，實跑腳本子程序，每例各用一個資料夾：含 cp950 主控台與找不到 Python 兩種實案、自檢輸出不是 JSON／JSON 毀損、逾時、改寫文件屬性出錯、覆寫失敗、清暫存失敗、旁邊有同名檔、沒有專案名稱、英文標題、輸出資料夾不存在）。

前置依賴：Node.js（生成 XML、跑自檢）；Python 3＋openpyxl（轉 XLSX）；PowerShell（XML 結構驗證；非 Windows 可改用任何嚴格 XML parser）；MS Project（收件人端匯入驗收）。

> 本 skill 原為獨立 plugin `msproject-wbs`（最後版本 0.4.1），deliver-report 2.3.0 起併入；舊 plugin 已從 marketplace 移除，已安裝的請改裝 deliver-report。

---

# skill：test-report-docx（測試報告 DOCX）

規格與段落構件庫見 `skills/test-report-docx/SKILL.md`：九條鐵則（禁字清單／不寫 meta 句／讀者不懂技術／實機截圖為主證據／缺陷走交付揭露不進報告／只寫最終狀態不寫我方作業時序／不寫我方修了什麼 bug／宣稱須逐項對得上實際檢核／易讀性鐵則適用），以及按需取用的段落構件庫。**前提是測試已做完、證據在手**——還沒跑的測試先用 qa 系 skill 執行，本 skill 只做結果文件化。

前置依賴：python-docx。

---

# skill：deliver-report（交付訊息）

## 解決的痛

每次要把一批檔案（分析報告 + 明細 + 原始資料 + 實作/設定檔）交給收件人時，都要手寫一段導讀訊息。語氣有既定偏好，但每次重寫很煩、還容易漏掉版本一致性檢查。更常見的失敗是**寫太長**——把報告摘要一遍，收件人不看。

## 觸發

說「寫交付訊息」、「交付這批檔案」、「產出交付信」、「幫我寫給客戶/工程端的說明」、「整理成交付訊息」、「回覆對方的提問並附報告」、「回覆會議留的待決事項」、「deliver」、「handoff」即觸發。

## 怎麼運作：動筆前先定四件事

**沒有「型」可選**（0.3.0 拆掉了舊的三型選型表）。四件事各自獨立決定、可自由組合，形狀自然長出來：

1. **檔案是主體還是佐證** — 對方要的是「這批成果本身」（逐檔清單放開頭、可展開），還是「答案」（附件退到結尾、一句話帶過）？
2. **有沒有對方的問題要回** — 有的話骨架就長成那組問題的形狀。來源不限來信提問：會議待決事項、反覆追問的疑慮、驗收檢核項都算。反方向（你有問題要問對方、他不回就沒法繼續）獨立一區。
3. **單一收件人還是多類分眾** — 判準是「不同人是否只讀不同子集」，不是檔案數量。
4. **內文密度** — 每句都要過「這句不寫，對方會不會做錯事、或對現況產生錯誤認知」。

定完之後才看範例——**範例是抄語氣與用詞密度的，不是抄結構的**。

## 三種常見形狀（是產物，不是模板）

| 形狀 | 決定組合 |
|------|----------|
| 逐檔導讀 | 檔案主體 + 無提問 + 單受眾 |
| 分眾（`▌` 按對象切區塊） | 檔案主體 + 無提問 + 多類分眾 |
| 逐題回覆 | 檔案佐證 + 有提問 + 高壓縮 |

組合跟哪個都不同時，照四個決定自己長，別硬套。

## 特點

- **語氣固定，形狀依情境而定**：這是使用者要固定的核心。
- **技術詞翻人話**：專有名詞只保留在「給工程端那一檔」的說明裡，其餘白話。
- **收件人沒指定就寫 `Hi，`**：**絕不留 `<收件人>` 這類佔位符**（忘了改會很難看）。
- **誠實邊界有硬規則**：依「對方不知道會不會有人受損」決定進信或只留指路；**凡安全性失效一律進信**，不因「是我方施作紀律」而降級。
- **不擅自改寫對方的問題**：前提客觀失效才校正；只是「我認為他該問別的」一律照答再建議。
- **寫前順手整理**：列實際檔案、檢查版本一致性、依邏輯排序（彙總→明細→原始資料→實作/設定），但不擅自改檔。

前置依賴：無（daily-report skill 另有依賴，見該節）。

---

# skill：daily-report（工作日報）

## 怎麼用

跟 Claude 說「產今天的日報」「昨天的日報補寄」即觸發。流程：

1. 掃描 `~/.claude/projects/` 當日 session（自動濾掉 subagent、程式驅動的、系統注入雜訊，只留人的工作；在看板 session-board 裡打的、執行中補打的都算）
2. 按專案分組生成日報（做了什麼＋待辦/未完成；統計數據只在對話顯示、不寄出）
3. **呈現給你過目**
4. 交付：預設**你說「寄」才寄**，沒回就不寄。運作順利後，可以在設定檔把 `require_approval` 改成 `false`（專案的 `.claude/daily-report.json` 或家目錄 `config.json` 最外層），之後每次呈現會開一段確認窗口（預設 30 分鐘，`confirm_wait_minutes` 可調），**窗口內沒喊停就自動寄出**。這個開關由寄送腳本強制：沒改成 `false` 前，自動寄一律被拒；設定檔讀不到也當作要人工核可

## 三條交付路徑（依你的設定檔自動判斷，不會每次問你）

| 你的 config 有什麼 | 走哪條 | 前置設定 |
|---|---|---|
| `oauth.refresh_token` | **Gmail API OAuth**（推薦） | 一次性：開 GCP 專案 + 一鍵授權（Claude 會逐步帶你做） |
| `smtp.app_password` | **SMTP 直寄** | 兩步驟驗證 + 產生 16 碼應用程式密碼（⚠ 公司帳號多半不可用，見下） |
| 都沒有（且有 Gmail MCP） | **MCP 建草稿** | 零設定，你自己在 Gmail 按送出 |

**為什麼推薦 OAuth**：權限只有 `gmail.send`（寄信）與 `gmail.settings.basic`（讀你在 Gmail 設好的簽名檔、附在日報結尾；2026-10-21 起）——讀不到你任何信件；token 會過期、可隨時撤銷。舊授權沒有後者時照常寄送，只是不附簽名，預覽與 `doctor` 會提示重跑 `setup`。SMTP 路徑寄送時也借同一組 OAuth 讀簽名，沒有 OAuth 就不附。測試 `hooks/tests/daily-signature.test.py`。應用程式密碼則等同**整個信箱的完整存取權且永不過期**（Google 官方立場是不推薦）。

> ⚠ **公司 Google Workspace 帳號請直接走 OAuth，別試 app password。** Workspace 管理員預設會停用應用程式密碼——你到 `myaccount.google.com/apppasswords` 只會看到「The setting you are looking for is not available for your account」。這是公司政策，不是設定錯誤，plugin 繞不過。判斷方式：信箱是公司發的（`you@公司網域`）就是 Workspace 帳號。（同理，OAuth 在 Workspace 也可能被管理員限制第三方 app 授權——若授權被擋，需請 IT 放行，或改用個人 Gmail 寄。）

> 💡 **走 OAuth 時，client_id / client_secret 可以直接給 Claude**（當參數餵給 setup 腳本）。桌面應用程式類型的 secret 按 Google 設計就不是機密（隨程式散佈到每台電腦、本來就藏不住），不必遮掩。**只有 app password 是真憑證**——那個請自己填進設定檔，別貼進對話。

## 憑證與收件人分兩層（重要）

設定分兩個位置，刻意分開：

| 放什麼 | 放哪 | 進 git？ |
|---|---|---|
| **憑證**（oauth / smtp）＋帳號層預設（channel、subject_prefix、from_name） | 家目錄 `~/.claude/daily-report/config.json` | 否（機密） |
| **收件人**（recipients / cc） | **各專案** `<專案>/.claude/daily-report.json` | 由你決定 |

**收件人為什麼綁專案、不放家目錄**：憑證跟「人」綁定（你就一組 Gmail 授權），收件人跟「專案」綁定（Winbond 的日報不該寄給另一個客戶的窗口）。如果家目錄的收件人被當預設，一個還沒設收件人的新專案會**默默借用**家目錄的收件人寄出去——寄給不相干的人。所以家目錄的 `recipients` **不會被採用**；沒設專案收件人的專案，`status` 會回 `SETUP_REQUIRED`、寄送會被拒（要臨時寄用 `--to a@x`）。範本見 `daily-report.project.example.json`。

**首次使用不用自己看文件**：跟 Claude 說產日報，它偵測到沒設定會問你要哪條路，選 OAuth 就**一步一步帶你做完**（建專案 → 啟用 API → 設定同意畫面 → 建用戶端 → 執行授權），最後那步瀏覽器自動跳出、按個「允許」就完成，refresh token 自動寫進設定檔。

**設定對不對不靠猜——跑 `gmail_oauth.py doctor`**：它實際打 Gmail API 逐項驗證（設定檔、用戶端、授權能否換 token、API 是否已啟用、寄件帳號、收件人），哪一項沒過就指出來，並附上 **Google 當下回傳的**錯誤與修復連結。做這個是因為作者自己照引導跑一遍，仍漏掉「啟用 Gmail API」直到寄信被 403——**引導文字會被漏讀、Console 路徑會改版，實測不會**。

**分享給別人用**：這個 plugin **不內建任何 OAuth 憑證**（刻意的——避免配額、驗證狀態、撤銷風險全綁在單一人身上）。對方裝了之後跑同樣的引導、開自己的 GCP 專案即可；或你把自己的 client_id/secret 給他填，他只需跑最後一步授權。

**憑證怎麼確保不會外流**（設定檔與範本長得一樣，只差值空不空，所以靠機制不靠自律）：

1. 真設定檔在 `~/.claude/daily-report/config.json`（**家目錄**），plugin 從 marketplace 裝下來只會進 `~/.claude/plugins/cache/`，兩者不相干——別人下載 plugin 不會拿到任何人的憑證。
2. `.gitignore` 擋掉誤複製進 repo 的真設定檔。
3. `git-commit` plugin 的 commit 硬閘（0.1.6+）掃 staged diff 的**憑證特徵字串**（`*.apps.googleusercontent.com`、`GOCSPX-`、`1//` refresh token、`ya29.`、`AIza`、PEM 私鑰），命中即拒絕 commit 且**不可用 `--allow-sensitive` 豁免**，輸出還會遮蔽值本身。
4. `check_no_secrets.py` 可獨立掃全 repo 的 JSON 範本作二次確認。

## 前置依賴

- Python 3（純 stdlib，零套件安裝——OAuth 流程也是自己實作，不需 google-api-python-client）
- 家目錄設定檔（憑證）：`~/.claude/daily-report/config.json`（範本 `skills/daily-report/config.example.json`）。**含機密，只放家目錄、絕不進 git**
- 專案設定檔（收件人）：`<專案>/.claude/daily-report.json`（範本 `skills/daily-report/daily-report.project.example.json`）
