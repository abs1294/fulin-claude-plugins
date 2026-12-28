# Changelog

本檔記錄 deliver-report 的版本變更，格式依 [Keep a Changelog](https://keepachangelog.com/)。

## [2.8.0] - 2026-12-28
### Changed
- 易讀性鐵則新增第 16 條「有流程就畫流程圖」（三步以上、分支、循環、跨系統往返要畫；清單與對照用表格；測試報告、信件、確認清單例外），規劃章節時就逐章判斷；check-before 人工判斷增為六條；新增流程圖產生器 references/flowchart.py（Python＋Pillow，字超出方塊、方塊重疊、線穿過方塊、線壓到文字就報錯不出圖）與 hooks/tests/flowchart.test.py。起因：一份規格書改寫第一版一張圖都沒有，自檢仍是硬缺陷 0 項

## [2.7.11] - 2026-12-17
### Fixed
- 「轉述資料來源」片語閘的瀏覽器版比照手打清單閘改看打字的分頁是哪個網站：信件網站（Gmail、Outlook 網頁版）的分頁鍵入「依網站介紹…」不必有稱謂行就擋（續打正文、稱謂前一次已打完也擋得到）；別的網站（Docs 等）帶稱謂也不擋；不知道網站才退回看稱謂行。原本片語閘只認稱謂行，2.7.9 清單閘改看分頁時沒跟上，兩邊都判錯。
- click 後的已知網站處置分兩邊：已知是信件網站時仍當信件網站——browser_batch 裡先 click（left／double／right／triple click、拖放）再打字照擋（先點內文框再打是很自然的操作，作廢會讓清單閘在它要擋的情境失效），單獨 click 的回傳認不出新網站時 recorder 也留著信件網站紀錄；已知是別的網站或不知道，click 可能點到連結換去信件網站，作廢已知網站、退回稱謂判準（Docs 先 click 再打帶稱謂清單會擋，接受）。回傳認得出新網站時一律以回傳為準；navigate 換頁照舊作廢。mouse_move、key 不換頁，不作廢。取捨：click 真的點連結離開信件網站、同一批在別站打清單／片語會誤擋。browser-site.test.js 23→58 例、source-attribution.test.js 95→98 例。

## [2.7.10] - 2026-12-16
### Fixed
- signature-gate.test.js 的「Stop 閘副本與 core 逐字一致」在 CRLF 安裝副本（git core.autocrlf=true）一定失敗：用 \n}\n 找函式結尾找不到。比對前先把換行統一成 LF。只改測試，閘的行為不變。

## [2.7.9] - 2026-12-16
### Changed
- 瀏覽器鍵入的手打清單閘改以「打字的分頁是哪個網站」為主：新增 PostToolUse 的 browser-tab-recorder 記下 Claude in Chrome 各分頁的主機名稱；信件網站（mail.google.com、outlook.live.com、outlook.office.com、outlook.office365.com、outlook.cloud.microsoft）的分頁打 ≥2 行手打清單就擋，不必有稱謂行；別的網站不擋；不知道網站（含 Playwright）才看稱謂行。2.7.8 靠稱謂行判斷，帶逗號的中文稱謂（「王經理，您好：」）與無稱謂的回信都漏掉。已知限制：清單拆成一行一次打擋不到；在 Gmail 分頁執行的 JavaScript 若有兩行以上以「- 」「* 」開頭（例如區塊註解、換行排版的乘法）也會被擋。清單以外的網頁信箱（Yahoo、公司自架 webmail 等）一旦知道網站就不再擋，2.7.8 有稱謂行時會擋。browser-site.test.js 23 例。
### Fixed
- 2.7.7 的「轉述資料來源」片語閘補審（兩軌，審查在推送之後才補做）抓到的缺陷：①誤擋叫對方照做的指示句（「請依官網說明完成設定」「請依照網站介紹填表」「麻煩您依照…」）、「參照／對照／拍照」的「照」、名詞複合詞（介紹頁、介紹影片、說明會）、技術敘述（依該網站顯示）；②漏擋被空白或 `<b>` 切斷的寫法、「依他網站上的介紹」。判準改為結構式：引導詞只認完整的根據／依據／依照／按照／依／據；依限定詞（第三者／其該／無）分別限制名詞與轉述動詞；同一子句命中點前有「請／煩」一律不擋（先切子句再比對，不設字數上限）；「數據／收據／佔據」的「據」不當引導詞。SKILL.md 改為描述性質、不再逐組列舉判準。source-attribution.test.js 29→95 例。
- 擋信閘的標籤正規式二次方最壞情況（`<` 或 `<div `、`<br ` 大量重複而沒有 `>` 時，單支閘卡 15～25 秒）：`draft-checks.core.js` 的剝標籤、區塊標籤、`handTypedLists` 切段、`stripSignature`，`gmail-draft-link-gate.js` 的 `stripSignature`／`handTypedLists` 副本、`daily-draft-gate.js` 的剝標籤，屬性段改 `[^<>]`。新增 gate-timing.test.js：hooks.json 裡掛在 create_draft 的每支 PreToolUse 閘，各以 7 種病態輸入端對端計時並確認正常結束。已量到仍存在的既有慢路徑（本版不處理，清單不保證完整）：未閉合的 `<!--`／`<pre`／`<blockquote` 大量重複時的剝除（約 5 秒內）；大量成對閉合的 `<ol>`（10 萬字元即超過 attachment 閘的 timeout 而放行）；只做提醒的 PostToolUse 路徑（超時只少掉提醒）。區塊標籤清單補 `<hr>`、`<h1>`～`<h6>`。
- gmail-draft-posttool-gate：PostToolUseFailure 整形改成只在沒有 tool_response 時才做，已有的不覆蓋（實測 harness 失敗事件只有 error、沒有 tool_response，行為不變）。stale-draft.test.js 補 1 例。
### Verified
- PostToolUseFailure 以全新 headless `claude -p` 實測：Read 失敗與 Gmail get_draft 失敗（error 為 "The requested draft could not be found."）都只送 PostToolUseFailure、payload 沒有 tool_response、不同時送 PostToolUse。2.7.7 CHANGELOG 的 HYPOTHESIS 至此已驗證。


## [2.7.8] - 2026-12-16
### Fixed
- 瀏覽器鍵入格式閘（2.7.6）判斷「像一封信」只認 Hi／Hello／Hey／Dear 起頭，中文稱謂開頭的信（「王經理 您好：」「您好，」）手打列點直接放行，跟稱謂閘認「X 您好／你好」的定義不一致。MAIL_GREETING_LINE_RE 補中文稱謂行判準：整行短、結尾是「您好／你好」加可選標點；YAML 的「greeting: 您好」、程式碼「您好世界」、文件句子「您好這是文件」不誤傷。代筆口吻閘的瀏覽器版共用同一判準，一併受惠。browser-list-gate.test.js 新增 11 例（36 例）、source-attribution.test.js 新增 1 例（29 例）。

## [2.7.7] - 2026-12-16
### Fixed
- 草稿已被使用者寄出後的防覆蓋閘死結（stale 閘）：get_draft 讀不到已寄出的草稿時，失敗事件是 PostToolUseFailure（只有 error 字串、沒有 tool_response），而 11-24 的「找不到就銷帳」只掛在 PostToolUse 且只認 tool_response.isError，所以記號永遠沒銷、同信 create_draft 一直被擋（2026-12-16 實案，草稿 r81174813665267251 已於 12/10 寄出）。gmail-draft-posttool-gate 現在把 PostToolUseFailure 的 error 轉成同一套判斷，hooks.json 新增 PostToolUseFailure matcher（get_draft／delete_draft）；配額等其他失敗與 delete_draft 失敗不銷帳。stale-draft.test.js 新增 5 例（49 例全綠；換回舊版閘門時 5 例失敗）。**真實 harness 是否送 PostToolUseFailure 待新 session 驗證（HYPOTHESIS）。**
### Added
- gmail-draft-format-gate 第 (4) 條：信件內文（htmlBody 剝掉引用區與簽名檔、或 body；瀏覽器鍵入的信件字串）含「依／據／根據／按／照＋網站、履歷、簡介、公開資料＋介紹／所載／所述／顯示／說明」或「網站上寫／提到」就 deny，訊息帶修法。新增 sourceAttribution()、sourceAttributionInStrings()、source-attribution.test.js（28 例）。起因：2026-12-16 推薦顧問的信寫成「依網站介紹，曾任 Shopee…」，使用者「我是要給客戶講耶，你要代替我寫」。「依您提供的履歷」「依官網公告」「網站上有多篇文章」不擋。
### Changed
- SKILL.md 第三步之三：新增「代筆＝寫的人就是使用者本人，不是第三者」規則——第一人稱／「我們」口吻、不站在旁觀者位置轉述（依網站介紹／據履歷顯示／團隊回覆如下／對方表示）、不寫我方作業過程、沒把握的事實不寫進信而在對話裡告訴使用者、被指出一句時整封信一次掃完。片語閘只是輔助，旁觀者口吻其餘變體仍靠此規則。

## [2.7.6] - 2026-12-16
### Fixed
- gmail-draft-format-gate 新增瀏覽器鍵入分支：Chrome／Playwright 打字類工具鍵入的信件內文（含 Hi／Dear 起頭行）手打序號或列點 ≥2 處即 deny，附 Ctrl+Shift+7／8 修法；新增 handTypedListsInStrings()、hooks.json matcher、browser-list-gate.test.js（25 例）、SKILL.md 補一條。起因：2026-12-16 Gmail 工具被擋改用網頁鍵入，列點全是手打、閘沒看到

## [2.7.5] - 2026-11-24
### Fixed
- 草稿被使用者在 Gmail 介面寄出（或刪掉）後，防覆蓋閘死結：該草稿的 `stale:<id>`／`staleref:` 記號還在，get_draft 回「The requested draft could not be found.」卻被 gmail-draft-posttool-gate 的 isToolError 直接放行、沒銷帳，於是同信 create_draft 永遠被擋、讀回又讀不到（2026-11-24 實案，回信草稿 r1700707986834566493）。現在 get_draft 失敗且訊息是找不到（could not be found／not found／404／找不到）就銷該草稿的 stale 與 staleref；配額等其他失敗不銷。stale-draft.test.js 新增 5 例（39 例全綠，其餘測試檔 exit 0）。

## [2.7.4] - 2026-11-23
### Fixed
- 日報萃取（extract_sessions.py）漏掉人說的話、又混進不是人說的。漏的：看板（session-board）裡的對話——看板用 claude -p 跑，逐字紀錄是 `sdk-cli`／`promptSource=sdk`，跟程式開的一樣，整場被丟掉（2026-11-21、22、23 萃取 0 場，實際 7、5、6 場；11-20 是 1 場，實際 6 場）；改成從看板自己的紀錄（`~/.claude/session-board/board.db`，唯讀）認哪些是它替人開的，小秘書自己開的不算，沒裝看板行為不變，裝了卻讀不到會在 stderr 說 WARN；執行中補打的話（`queued_command` 附件）從沒讀過；按建議送出的（`suggestion_accepted`）被濾掉；同一場先在終端機、後在看板接手的整場被丟。混進的：Stop hook 回饋與 skill 全文（`isMeta`）、續接摘要（`isCompactSummary`）、別的 session 傳來的舊格式訊息、看板自動送出的接續句、排程與自動健檢送進對話的那一句。新增 hooks/tests/extract-sessions.test.py。
- attach-handback-gate 把講功能的句子當成在問：功能清單裡的「另一台電腦預覽檔案可以下載」被擋，要求先下載附件。現在看得出是講功能的放行：「可以…下載」整句沒有你／我／請、沒有等待的意思，整行沒有附件、信件字眼，也沒有問號或嗎／呢，這一回合沒動信件。其他照舊擋；「請讓我下載附件」與「下載…嗎」後面還有字的也擋。同型一起改：「你可以上傳檔案」「你能把檔案拖進來」要有信件或附檔語境才算叫使用者自己附檔，指名自行／手動的照樣算。

## [2.7.3] - 2026-11-21
### Fixed
- 回覆草稿帶進原信附件沒有任何閘擋得住，模型還三次宣稱「讀回確認過沒帶入」。由來（2026-11-20 華邦合約回信）：用 `replyToMessageId` 掛原信串時，Gmail **伺服器端**會把原信附件整批複製進草稿——對方簽名檔的兩張 logo（image001.png／image002.png）就這樣進了回覆草稿；那些檔不在 `create_draft` 的 `attachments` 參數裡，PreToolUse 的 gmail-draft-attachment-gate 完全看不到。四道關卡同時失效：SKILL.md 寫了但只是文字提醒、PostToolUse 提醒連發三次沒被理、PreToolUse 看不到伺服器端加的檔、模型自己的「檢查」是無效驗證。**關鍵事實（實測三種 messageFormat 全部確認）：`create_draft`／`get_draft` 的回傳一律不含 `attachments`／`attachmentIds` 欄位（`FULL_CONTENT` 也沒有），`attachmentIds` 只出現在 `get_thread`／`search_threads` 讀既有信件時** —— 所以 `resultAttachmentCount` 對草稿恆回傳 0，「讀回沒看到附件」只代表欄位不存在，不代表附件區乾淨。做法：判準 `replyDraftsNeedingCleanup()` 加進 draft-checks.core.js（本回合成功建立且帶 `replyToMessageId` 的 `create_draft`，之後沒有導覽到該草稿 viewUrl 的 nav 事件 → 回報；`update_draft` 不觸發、上一回合建的不算、抽不到草稿 id 或呼叫失敗一律 fail-open），併進 Stop hook upload-count-gate（不另開一支：它本來就在讀 transcript、追草稿 id、比對附件，分開寫會把同一份解析複製兩份、各自演化再長出同型漏洞）；`mayTrigger` 加 `create_draft` 讓回覆草稿也能觸發全檔掃描。擋下時要求用 `browser_navigate` 開草稿 viewUrl 看附件區、點掉原信帶進來的檔；第二次 Stop（`stop_hook_active`）改提醒放行不卡死；瀏覽器工具在該 session 不可用時（新增 `browserAvailable()`：transcript 裡瀏覽器工具的呼叫是否全部回 error）自動退回提醒，並要求在回覆裡明講「這封是回覆草稿、可能已帶入原信附件，請在 Gmail 畫面上點掉」、**不得說「我確認過附件沒問題」**。SKILL.md 第三步之三要點 5 改寫：刪掉誤導的「`get_draft` 讀回檢查附件區也要看」（那句暗示 API 讀得到），改為明寫 API 驗不到、唯一有效檢查是開瀏覽器，並補上機械閘說明。新增 hooks/tests/reply-attachment.test.js（14 例：單元 11 ＋ evaluate 整合 3），以當日真實 transcript 實跑驗證——精確抓到該封草稿 r-1247992294936873129 與其回覆的原信 1a1ede924b06cddc，端對端確認 `decision: block` 與第二次放行皆正確；既有 22 支測試全綠。

## [2.7.2] - 2026-11-19
### Changed
- SKILL.md 第三步之三「格式」區：新增「`<th>`／`<td>` 上允許 `style="padding:上下px 左右px"`」為 `style=` 禁令的唯一例外，並固化 fulin 認可的表格樣式（`<table border="1" cellspacing="0">` + 每個 `<th>`／`<td>` 加 `style="padding:3px 8px"`）。由來（2026-11-19 擁樂三案款項信草稿）：使用者先問「表格的框線呢」（純 `<table>` 無框線像對齊散文），加 `cellpadding="8"` 後又說「字跟框線隔很遠」（`cellpadding` 四邊同寬、Gmail 顯示偏鬆散）；最終指定「左右 padding 8、上下 3」——而 HTML 的 `cellpadding` 無法分左右上下，只能用 CSS `padding` 兩個值的簡寫。只開放 `padding` 一個屬性、只開放在 `<th>`／`<td>` 上；內文段落標籤仍一律禁 `style`（原因不變：使用者在 Gmail 編輯器修字會跑版）。
### Fixed
- attach-handback-gate 誤擋：只靠「拖進／拖入」命中、沒有指名誰動手的句子，要同句有信件或附檔語境才算。由來（2026-11-16）：描述產品行為的「拖進不是圖片的檔案會被擋下」被當成叫使用者自己附檔。信件語境＝句子本身有信件字眼（認得「信裡／信中／寄」這類短說法；單一個「信」字不算，相信、信心也有），或這一回合真的動過 Gmail（Gmail 的工具，或瀏覽器開著 mail.google.com；別的服務的同名工具不算）。

## [2.7.0] - 2026-11-13
### Changed
- 依 2026-11-13 汎銓回信一案的錯誤補強草稿流程。(1) PostToolUse 草稿提醒輸出格式修正：舊版把 systemMessage 塞在 hookSpecificOutput 裡，官方文件確認模型只看得到 hookSpecificOutput.additionalContext、systemMessage 是最外層且只給使用者看——同一 session 建 7 次帶手打列點的草稿，提醒一次都沒送到模型；改為兩者都給。(2) 新 PreToolUse 閘 gmail-draft-skill-gate：session 沒載入過 deliver-report plugin 的任一 skill 就 create_draft → deny；只認 Skill tool_use、skill 載入訊息、使用者 slash command 的 JSON 結構（寫測試時自己的 Bash 指令提到字樣就曾被字串比對誤判為已載入）；放行後記 skillok:<session> 不再讀 transcript。SKILL.md description 與「何時用」放寬：任何要寄給外部的信都適用、不論有無附檔。(3) 新 PreToolUse 閘 gmail-draft-format-gate：只給 body 沒給 htmlBody、或 htmlBody 正文 <br> 手打序號／列點 ≥2 處 → deny（原本只提醒）。(4) 網址偵測補裸網域：bareDomains() 抓結尾是頂級網域的點號字串（logging.file.name），hasUrl 一併採用；PostToolUse 寫入時提醒用不帶屬性的 <span> 拆點號；不帶屬性的 <span> 移出白名單違規。讀回時比對正文 <a> 數量，比寫入時多就提醒（Gmail 自動加連結：字沒變但變藍色連結，舊版只查顯示文字有無 url?q= 查不到）。SKILL.md 更正實測表「htmlBody 顯示文字原封不動」為只保住字、不保證不加連結。(5) 結構提醒：正文 ≥400 字 ≥5 行卻無 <b>／<ol>／<ul>／<table> → 提醒分節加粗；SKILL.md 新增結構寫法規則。(6) 術語提醒：references/term-rules.json 新增 email_jargon（repo、jar、PR、profile…），正文首次出現沒中文括號說明 → 提醒，並併入 readability-scan 鐵則15。(7) SKILL.md 新增：使用者交代的說法寫進信前能查就查，查到有問題先停下告訴使用者、不自行改寫也不照寫；收件人預設沿用原信，原信 To／Cc 以外的人不自己加。新增 tests/draft-format-skill.test.js 44 例；attach-handback.test.js 改讀 additionalContext；全部 26 支測試 exit 0。

## [2.6.1] - 2026-11-13
### Fixed
- gmail-draft-stale-gate 擴大掛到 create_draft／delete_draft，堵「不讀回、開一封同信串的新草稿再刪舊的」繞過讀回閘。由來（2026-11-13 實案）：使用者在 Gmail 介面刪掉草稿開頭稱謂，模型改另一處時沒 get_draft，拿自己手上的舊文字 create_draft 開新的、再 delete_draft 刪舊的——原閘只掛 update_draft，整條路沒被攔，稱謂被寫回，且 delete_draft 為永久刪除、使用者那一版救不回。做法：posttool 寫入成功時除 stale:<id> 外另記 staleref:<id>|thread=／reply=／subj=（主旨剝 RE:／Fwd:／回覆:／轉寄: 前綴、不分大小寫與全半形冒號）；create_draft 若與仍未讀回的草稿同信串、同回覆對象（replyToMessageId 也比對舊稿 threadId）或主旨相同即 deny；delete_draft 對未讀回草稿 deny；get_draft 帶 htmlBody 讀回或 delete_draft 成功即一併銷帳，delete 失敗不銷。判準在 hooks/lib/draft-checks.core.js 新增 normSubject／draftRefs／addStaleRefs／clearStale／staleConflicts。hooks.json：PreToolUse 該閘 matcher 加 create_draft|delete_draft、PostToolUse posttool 閘加 delete_draft。SKILL.md 第三步之三要點 6 新增「禁止用開新草稿再刪舊的代替修改」並更新機械閘說明。tests/stale-draft.test.js 新增 18 例（含實案原形），34 例全綠；其餘 24 支測試全綠。

## [2.6.0] - 2026-11-13
### Changed
- 新增 mail-send-gate（PreToolUse 硬擋 Claude 自行寄信）：Gmail send_message／reply／forward、瀏覽器點傳送（Chrome 擴充 ref／action_summary、Playwright element／快照 ref）、網頁腳本點傳送、Gmail 頁 Ctrl+Enter；使用者本回合明講「你按傳送」「直接送出」才放行，「幫我寄給X」不算。起因：2026-11-13 Claude 在瀏覽器代按傳送寄出測試報告。附 19 項實跑測試 hooks/tests/mail-send-gate.test.js。

## [2.5.1] - 2026-11-11
### Fixed
- Stop hook 不再把整份 transcript 讀成字串：doc-readability／visual-view／daily-report-chain／gmail-draft-link／attach-handback 改從檔尾往回讀到本回合起點；upload-count 本回合沒有上傳或 update_draft 就只讀本回合，有才分塊掃全檔且只留相關行；daily-draft-gate 找草稿主旨改分塊讀。共用 hooks/lib/transcript-io.js。修長 session（數百 MB transcript）時多支 Stop hook 同時跑 heap out of memory（360 MB 實測每支峰值 1.1 GB → 約 50 MB）。新增 hooks/tests/transcript-io.test.js

## [2.5.0] - 2026-11-05
### Changed
- 新增 greeting-gate（PreToolUse 硬擋）：稱謂行「Hi X,」下一行直接接正文、不留空行。由來（2026-11-04 實案）：規則自 0.x 起就在 SKILL.md 第一步要點 2 與第三步之三格式段，但只是自律；回覆草稿又寫成「Hi Tina,」＋空行——先是 create_draft 的 body 寫 "Hi Tina,\n\n…"（連線失敗沒建成），Gmail 工具斷線後改在 Chrome 用 javascript_tool 寫 ["Hi Tina,","",…] 進編輯器，兩條路都沒有閘看稱謂行，使用者截圖退件「怎麼又有信第二行是空白，我喜歡第一行 hi寫完下一行直接就是文字」。掃過整個 plugin：SKILL.md 的 7 個範本稱謂行都直接接正文（2.4.0 已改正），daily-report 寄信範本沒有稱謂行，hooks 裡沒有任何稱謂檢查。閘掛兩類工具：① Gmail create_draft／update_draft／reply／send_message——body 第一個非空行是稱謂行、下一行是空行；htmlBody 剝掉引用區與簽名檔後，開頭稱謂行到下一段文字之間 ≥2 個換行（<br><br>、<br>&nbsp;<br>、Gmail 編輯器存的 </div><div><br></div><div>；區塊結尾的 <br> 與連續 </div> 不算、空 <div></div> 不算、碰到清單等區塊標籤就停；只看前 6000 字元，惡意 250 KB 無 > 標籤海 <5 秒）；② 瀏覽器打字類工具（Chrome 擴充 javascript_tool／computer／form_input／browser_batch、Playwright browser_type／browser_evaluate／browser_fill_form／browser_run_code_unsafe）——參數裡任一字串值出現「稱謂＋空行」：真換行、程式碼裡的字面 \n\n（含 \r\n）、<br><br>、逐行陣列 "Hi X,","",；內容不經 Gmail 工具只有參數看得到，判準寬一點，誤擋代價只是拿掉空行。稱謂行＝Hi／Hello／Hey／Dear 開頭（可接稱呼與半形／全形逗號或冒號）或「X 您好／你好」；High、Hidden 不算；只看開頭那一行，引用區裡對方的稱謂與正文中間的 Hi 不管；<p> 分段停在 <p> 交給 paragraph-gate 不重複報。FAIL-OPEN：壞 JSON、空輸入、tool_input 非物件、body 非字串、沒有 tool_name 一律放行。判準在 hooks/lib/draft-checks.core.js 新增 isGreeting／greetingGapText／greetingGapHtml／greetingGapInStrings。新增 hooks/tests/greeting-gate.test.js（95 例：純文字 20、HTML 31、瀏覽器參數 19、hook 子程序 20（含兩個實案輸入原形各一組擋／改正放行）、fail-open 6，含效能）。既有 19 支測試全綠。SKILL.md 第一步要點 2 與第三步之三格式段、README、plugin.json 描述補閘說明。

## [2.4.1] - 2026-11-04
### Fixed
- upload-count-gate（Stop 閘）修「上傳歸給哪封草稿」的誤判：分頁開著的明確不是任何已知草稿時（Gmail 裡對不上任何寫入回傳的信串、非 Gmail 網站），上傳不歸屬、也不套「session 只寫過一封就是它」的推定。2026-11-04 實案：10/20 建的草稿是 session 唯一一封（清單 2 項、當時上傳 2 個）；今天 create_draft 連線失敗三次後改在 Chrome 開對方信串按回覆、上傳 1 個新版工項表，舊判準把它算給 10/20 那封，拿 10/20 的清單比對、連當時的 2 個一併累計，擋「清單列了 2 個檔，實際上傳了 3 個」；從草稿匣重開確認附件其實正確。同時補三種本來認不得的歸屬：草稿匣的 compose=<messageId>、對得上寫入回傳 viewUrl 的信串 thread-f（每次 update 換新的一組全部記下）、navigate 沒帶 tabId 時改讀回傳的「Executed on tabId」。先開 A 的草稿網址、再在同分頁開別串信才上傳，不再算給 A；跨回合清附件檢查用同一套歸屬。實跑兩份真實 transcript（汎銓 10/19–11/04、華邦 11/02–11/04）新版均放行；tests/upload-count.test.js 新增 10 例（46 例全綠），換回舊版 9 例轉紅。README 補歸屬規則一句。

## [2.4.0] - 2026-11-03
### Changed
- **Gmail 草稿 `htmlBody` 用 `<p>` 分段改為 PreToolUse 硬擋**（新 hook `hooks/gmail-draft-paragraph-gate.js`，掛 `create_draft|update_draft`）。由來（2026-11-03 實案，另一 session 轉來）：回覆草稿寫成 `<p>Hi Soloment,<br>…</p>\n\n<p>…</p>`，PostToolUse 閘當場提醒「■ htmlBody 用了白名單以外的標籤或屬性：<p>」（transcript 可查，建草稿後下一行就是），模型照樣交付；Gmail 把 `<p>` 上下邊距原樣顯示，收件人列和稱謂行之間空出一大段、每段之間也多一截，使用者截圖退件（原話「你為什麼有padding」）。同一 session 這句提醒出現 9 次都沒被理；0.18.0（2026-09-17，7 個 `<p>`，「我根本改不了」）是同一種錯。規則與偵測都早就有，缺的是他律——提醒擋不住就 deny。
  - 判準在 `hooks/lib/draft-checks.core.js` 新增三支：`paragraphTags()`（單趟字元掃描找 `<p>` 開頭標籤：註解裡的、屬性值裡的 `<p>`、`&lt;p&gt;`、`<pre>`／`<param>`／`<picture>` 不算；`<P>`、`<p\n…>`、`<p/>`、`<p title="a>b">` 都算；孤兒 `</p>` 不報）、`stripQuotedRegions()`（剝掉 `gmail_quote`／`gmail_extra`／`gmail_attr` 的 div 與 `blockquote`——`update_draft` 以 `get_draft` 讀回為底，原信若是 Outlook 寫的滿是 `<p class="MsoNormal">`，那是對方的）、`stripBalanced()`（兩者共用的配對剝除；`stripSignature()` 內文刻意不改寫成呼叫它，因為 `tests/signature-gate.test.js` 會與 Stop 閘的副本逐字比對）。簽名檔先用既有 `stripSignature()` 剝掉。
  - **只擋 `<p>`、不擋其餘白名單外標籤**：使用者在 Gmail 介面手改過的草稿讀回會帶編輯器自己產生的巢狀 `<div>`／`<span>`，整個白名單硬擋會讓「以讀回為底改草稿」（要點 6）走不下去；那些仍由 PostToolUse 提醒。
  - FAIL-OPEN：壞 JSON、空輸入、`tool_input` 非物件、`htmlBody` 非字串或空、載不到 core 一律放行、exit 0。刻意不放行的只有「引用區沒有配對的結束標籤」——剝不掉就照正文算，寧可多擋一次（修法只要把自己那段改掉），也不讓內容藏進沒收尾的引用區躲過閘。防手滑、不是沙箱：刻意把正文包進假 blockquote 不在範圍。
  - deny 訊息講出處數與樣本、為什麼（兩個實案）、修法（整封一層 `<div dir="ltr">`、段內 `<br>`、段落間 `<br><br>`、稱謂行 `Hi X,<br>` 直接接正文、清單照舊 `<ol>`／`<ul><li>`、不要改成每段一個 `<div>`）、引用區與簽名檔不算。
  - 寫 core 時踩到一次「語法合法但行為錯誤」：用字串拼 `new RegExp('<\\/?' + tag + '\\b…')`，寫進檔案後反斜線被吃成 `'\b'`（退格字元），三支剝除函式全部靜默不剝、`node -e` 煙霧測試才抓到；改為正則字面量 `DIV_PAIR_RE`／`BLOCKQUOTE_PAIR_RE` 傳入。
  - **獨立審查（fresh-context 子代理，對抗測試 39 例＋效能 11 例）抓到一項阻斷缺陷，已修**：第一版引用區剝除用正則 `/<div[^>]*class=…/` 配對，輸入裡沒有 `>` 時 `[^>]*` 吞到結尾再逐字回溯、整體 O(n²)——實測 `'<div '.repeat(50000)`（250 KB）19 秒、`'<div class="'.repeat(20000)` 21 秒、`'<div class="gmail_quote'.repeat(20000)` 超過 60 秒被 SIGTERM，全部超過 hook 的 15 秒 timeout → 被中止＝deny 閘靜默失效。改為 `scanTags()` 單趟字元掃描（與 `disallowedTags` 同型、線性），`stripQuotedRegions()` 與 `paragraphTags()` 共用；段落閘不再呼叫正則版 `stripSignature()`（它與 Stop 閘有逐字副本、不能改寫），簽名檔改由掃描器一併剝。同一批惡意輸入修後全部 <30ms、hook 子程序端對端 54ms。審查另抓到三個低嚴重度誤擋（引用區裡的自閉合 `<div/>`、屬性值裡的 `<div>`、註解裡的 `</div>` 被正則計入深度）一併由掃描器修掉；審查指出的設計邊界照舊：模型自己寫 `<blockquote>` 引客戶問題時裡面的 `<p>` 免檢（防手滑不是沙箱，hook 標頭已宣告）、沒關的引號會吞掉後面內容（與瀏覽器 tokenizer 一致）、只掃前 200000 字元（文件已補）。
  - 新增 `hooks/tests/paragraph-gate.test.js`（62 例，實跑 hook 子程序；合規寫法 8 例放行、`<p>` 變體 7 例擋、引用區／簽名檔 6 例、訊息內容 4 例、fail-open 8 例、core 判準 16 例（含審查的三個誤擋案例、`<p:custom>`、沒收尾的標籤、屬性區超長不當引用區開頭）、效能 13 例——審查提出的 9 組沒有 `>` 的惡意輸入各 <30ms、hook 子程序端對端 54ms）。實跑 2026-11-03 那封的 payload 形狀 → deny「共 3 處」；改成 `<br>` 寫法 → 放行。既有 13 支 JS 測試全綠（signature-gate 42、stale-draft 16、disallowed-tags 80、hand-typed-lists 22、attachment-gate 16、attachment-list 23、daily-draft-gate 16、detached-reply 20、banned-load 10、upload-count 36、attach-handback 45、turn-start 28、metadata-and-compare 103）。
- **SKILL.md 第三步之三格式段**：補「稱謂行寫 `Hi X,<br>` 直接接正文（不是 `<br><br>`）」——第一步要點 2 早就寫「稱謂行下面直接接正文，中間不留空行」是使用者固定偏好，但同一份 SKILL 的 HTML 寫法範例卻是 `Hi 暉東,<br><br>正式站…`，自己打自己；範例與「重點」行一併改正。禁 `<p>` 的理由 1 補上邊距實際長相（收件人列與稱謂行之間的空白）與 2026-11-03 實案，加「不要改成每段一個 `<div>`」（另一 session 建議改 `<div>` 分段，與 2026-09-16 使用者裁決的白名單衝突，不採）；加機械閘說明。
- 掃過 plugins/ 底下其餘會產 Gmail 內文的範本：daily-report 的 `send_gmail.py` md_to_html 自 0.18.0 起就是 `<br>` 收尾（`tests/md-to-html.test.py` 有「不可產生 `<p>`」斷言）、daily-report SKILL.md 沒有 `<p>` 範例；`gmail_oauth.py` 裡的 `<p>` 是本機 OAuth 完成頁、不是信件，不動。

## [2.3.1] - 2026-11-02
### Fixed
- msproject-wbs 的 mspdi-to-xlsx.py 交付前自檢修兩個放行／當掉的錯（2.3.0 事後審查實跑抓到）：① 判定改看 check_doc 的 pass，原本只看 bad 是否為空，找不到 Python 時文件屬性整項沒檢查（bad=[]、pass=false），作者＝openpyxl 的檔照樣產出、exit 0；現在沒檢查到也不產檔，並印出沒檢查到的項目。② 主控台是 cp950（Git Bash、輸出被導向）時，印「✗」就 UnicodeEncodeError 當掉、原因沒印、帶缺陷的 .checking.xlsx 留在交付檔旁；改為印不出的字換成 ?。另外：自檢逾時、輸出不是 JSON、os.replace 失敗（交付檔正在 Excel 開著）或任何例外都會清掉暫存檔；這些例外不再只丟 traceback，改走同一套失敗訊息（沒有產出＋舊檔過期提醒）；清暫存檔本身失敗（被鎖住）只印警告、不丟例外蓋掉原本的錯誤；自檢沒過時不再列出「沒給 --prev／--thread」（本腳本沒有這兩個參數）。自檢沒過時若上一版交付檔還在，提醒它已過期、不要拿去交付。暫存檔改放在交付檔所在資料夾裡、以 mkdtemp 建的本次專用資料夾（.chk<亂碼>/；同一顆磁碟、最後 os.replace 一次換掉，不碰系統暫存資料夾；改寫文件屬性在暫存檔上原地做、不另建檔，暫存路徑只比交付檔多 13 字元；Windows 上暫存放不下（暫存資料夾 248、暫存檔 260 字元，長度照 Windows 的 UTF-16 算（emoji 算 2 個字）；不看長路徑支援的登錄值，因為登錄開了不保證這個 Python 程序能用）時轉檔前就講明路徑太長、是哪一條上限，上一版交付檔照樣提醒過期；Windows 實測交付檔路徑 240 字元可產出）裡，檔名和交付檔相同，跑完整個資料夾刪掉：原本固定用 <輸出>.checking.xlsx，會覆寫、再刪掉使用者剛好同名的檔案（實跑重現：預先放的同名檔轉檔後不見）；也因為暫存檔名和交付檔名不同，XML 沒有專案 <Title> 時標題變成暫存檔名（實測「交付時程.checking」）、自檢提醒印暫存檔名、「標題和檔名看不出關聯」的提醒比對錯對象。改用同名後這三處自然正確，交付檔權限也照 umask（不用 mkstemp，它在 Linux／macOS 固定建 0600 並會被 os.replace 帶到交付檔）。輸出資料夾不存在、輸出位置不是 .xlsx 檔案（結尾斜線、沒有副檔名、檔名只有 .xlsx；暫存檔要和交付檔同名又要讓自檢認得格式）、輸出位置是資料夾時，轉檔前就講明、不產出；失敗訊息只在輸出位置合格時才提「舊檔已過期」。新增 hooks/tests/mspdi-to-xlsx.test.py（109 例：交付檔權限一例只在 POSIX 跑、長路徑十三例只在 Windows 跑；Windows 108 例全過，Linux 容器在 umask 022／002 各 96 例全過，實跑腳本子程序，每例各用一個資料夾；自檢輸出異常與例外路徑以子程序內替換函式模擬；判準、編碼保護、清暫存、過期提醒、例外受控、改寫文件屬性的清理、--prev 過濾、清理失敗不丟例外、資料夾措辭、JSON 毀損分支，以及暫存檔不放在交付檔旁、暫存檔與交付檔同名、暫存資料夾有刪、輸出資料夾不存在的檢查、路徑太長先擋（資料夾 248、檔案 260、UTF-16 長度各一）、.xlsx 檔名檢查、輸出位置是資料夾先擋、暫存資料夾建在交付檔所在資料夾，各自改回舊寫法都有測試轉紅）。

## [2.3.0] - 2026-11-02
### Changed
- msproject-wbs 併入成為第 6 個 skill（原獨立 plugin msproject-wbs 0.4.1，已從 marketplace 移除；已安裝者改裝 deliver-report）。WBS 交付用 XLSX 原本帶著 openpyxl 的預設文件屬性（作者＝openpyxl、應用程式＝Microsoft Excel Compatible / Openpyxl 3.1.5）交出去，對方按右鍵看內容就看得到：mspdi-to-xlsx.py 改為標題取 MSPDI 專案 <Title>（沒有用檔名）、作者／最後修改者用 --author（省略留空）、存檔後以字串替換改 docProps/app.xml 的應用程式為 Microsoft Excel；並先寫暫存檔跑同 plugin 的 check_doc.js，有硬缺陷就刪暫存檔、不產出、exit 1（沒有 node、找不到自檢腳本、讀不到檔一律不產出），提醒照印。doc-readability-gate 的受閘 skill 名單加入 msproject-wbs（turn-start.test.js 新增 Skill 工具與斜線指令兩例；名單改回舊版時兩例轉紅）。實測：範本 XML 轉出 16 列、Excel COM 開檔讀回 17 列；--author 帶 AI 工具名稱時擋下且不留檔。SKILL.md 補交付段（XLSX 自檢、XML 靠 PowerShell 驗證與實際匯入、交付信接 deliver-report），XLSX 指令改為直接跑 plugin 內的腳本。

## [2.2.3] - 2026-11-02
### Fixed
- attach-handback-gate 新增第二條判準：收尾回覆在問使用者可不可以下載附件就擋（要我／要不要／可以讓我…下載附件嗎、下載前要你同意、你回「可以」我就下載），下載附件直接做、存到 scratchpad 新建的空資料夾，真的下載不了寫一行「無法代下載：<理由>」；「無法代附」聲明不豁免下載詢問，「要不要」裡的「不要」不算否定。markdown 表格列不再判斷：2026-11-02 誤判實案是表格裡的客戶問題標題「碳排-手動上傳基本資料 檔案無法上傳」命中「手動＋上傳」被當成叫使用者自己附檔；描述閘判定的句子（被當成／當成／誤判／誤擋／命中）同樣不算，同日回報誤判時又被擋一次。測試 attach-handback 45 例（新增 19 例，含兩則實案句）；拿掉表格略過、拿掉「要不要」例外兩項變異各自轉紅。README 同步。

## [2.2.2] - 2026-10-21
### Fixed
- Gmail 草稿附件預設改用瀏覽器代上傳：attachments（base64）要模型逐字輸出整個檔案，2026-10-21 實測 13.4 KB zip 兩次建草稿各 486、498 秒才送出，畫面像當掉。SKILL.md 要點 5、6 改為 create_draft 先不帶附件、再用瀏覽器對草稿 viewUrl 的 file input 上傳，改內文後也用瀏覽器重傳；base64 只在瀏覽器不能用時才用，且先告訴使用者大小與預估時間。attach-handback-gate、posttool 提醒與 README 的代附路徑順序同步改為瀏覽器優先。Stop 閘 upload-count-gate 新增跨回合檢查：本 session 用瀏覽器上傳過附件的草稿，之後某回合 update_draft 沒帶 attachments（附件被清掉）且回合結束前沒重傳就擋下（舊版只在本回合有上傳時才檢查，新流程下「下一輪改內文」會完全漏掉）；上傳歸屬改成單一判準、兩段檢查（本回合清單比對、跨回合清附件）共用：只認瀏覽器導覽工具帶的草稿網址（viewUrl 的 msg-a:<草稿 id>），逐分頁（tabId）記錄各分頁開著哪封，導覽到非草稿頁（草稿匣列表等）只清該分頁；判斷不出時僅在 session 只寫過一封草稿時歸給它，否則不歸屬不檢查；本回合清單比對改為依草稿分組各自比對。舊判準「上傳前最近一次寫入」在多封草稿交錯時會擋錯對象（可能引導把 A 的附件傳進 B）、漏抓、誤認重傳。建草稿回傳抽不到 id 但 session 只有一封草稿時用那封的寫入比對。測試 upload-count 36 例（含多封交錯、兩個分頁、草稿匣點入、非導覽工具帶網址、兩封各比各的清單、抽不到 id；五條規則各自改回舊寫法都有測試轉紅）。posttool (H) 提醒改為提示下一步（□），不再把預期步驟標成缺陷。

## [2.2.1] - 2026-10-21
### Fixed
- daily-report 補寄件信箱（from_email）一直沒寫進設定檔：setup 讀 id_token 的那段因授權範圍沒有 openid 從未生效、doctor 改打 users/me/profile 實測回 403 Insufficient Permission 且錯誤被吞掉。兩處改從 sendAs 清單取 isPrimary 的信箱（gmail.settings.basic 範圍內），讀不到回 None 不中止；setup 一律以這次授權的帳號為準（換帳號重跑時覆寫舊值，讀不到就清掉舊值），刪除永遠拿不到 id_token 的死碼並改正錯誤註解。測試 daily-signature.test.py 26 例。

## [2.2.0] - 2026-10-21
### Changed
- daily-report 直寄的日報自動附上 Gmail 簽名檔：OAuth 授權新增 gmail.settings.basic（讀寄件帳號簽名，仍讀不到信件），SMTP 與 OAuth 兩條路寄送前讀簽名（只用實際寄件地址對得上的寄件身分：SMTP 用 smtp.user、OAuth 用 from_email；對不上就不附，以免附到另一個 Google 帳號的簽名；沒有寄件地址才用預設身分；逾時等任何網路例外都轉成「未附上」不中止），HTML 接 gmail_signature 區塊、純文字以「-- 」分隔附上；預覽與 doctor 多一行簽名檔狀態，舊授權／沒有 OAuth／帳號沒設簽名時照常寄送並寫明原因。測試 hooks/tests/daily-signature.test.py 22 例（含三項變異測試確認）；以舊授權實跑 doctor 與 send --dry-run 確認權限不足時不中止。

## [2.1.0] - 2026-10-21
### Changed
- 草稿不得弄丟使用者的 Gmail 簽名檔：新增 PreToolUse 閘 gmail-draft-signature-gate（create_draft 沒帶 includeSignature: true 就擋；內文已有 gmail_signature 又帶 true 會變兩份也擋；update_draft 改內文卻沒保留 gmail_signature 就擋），update_draft 依草稿原本有沒有簽名判斷（posttool 閘在 get_draft 讀回／寫入成功時記 sig:/nosig: 狀態，沒讀回過要求先讀回，原本沒簽名的草稿放行）；posttool、Stop 閘與日報內容閘掃描前先用 stripSignature() 剝掉簽名檔，簽名裡的電話／email／網址不再被當成正文誤報或擋下。判準 draft-checks.core.js signatureProblem()／stripSignature()，測試 hooks/tests/signature-gate.test.js 42 例（含八項變異測試確認）。簽名 div 沒有配對結尾時不剝，避免把後面的內容藏起來躲過內容閘；純文字草稿讀回記為沒簽名。deliver-report SKILL.md 改正舊說法「Gmail 會自動附上簽名」（實測 create_draft 預設不加、update_draft 會清掉），daily-report MCP 草稿路徑補 includeSignature: true。2026-10-21 實案：建新信草稿後簽名檔不見。

## [2.0.0] - 2026-10-21
### Changed
- test-report-docx 情境順序改照業務流程：情境改用不變的 key 識別，依 STAGES 分階段由 arrange() 排序並自動編號，補測插回所屬階段不再加在最後；新增 stage_rows／stage_starts／ref／conclusion，驗證範圍表、結論句、交叉引用由程式產生不手寫。排序閘擋空引用、漏排、重複、收容區階段名（補測／其他）；閘二要求 CASES 為 arrange() 回傳物件、同階段連續、scope 非空；閘三新增階段標題精確比對、驗證範圍表逐列比對、引用越界檢查。自測改為每種違規須被預期理由擋下（排序閘 12、閘二 14、閘三 4 種）。不相容：舊生成腳本（手寫 id、無 STAGES）會被閘二擋下，需改寫。

## [1.10.0] - 2026-10-20
### Changed
- 改既有草稿不得覆蓋使用者的手改：新增 PreToolUse 閘 gmail-draft-stale-gate（update_draft 前必須有帶 htmlBody 的 get_draft 讀回，否則擋下；記號 stale:<draftId> 由 gmail-draft-posttool-gate 在寫入成功時記、讀回時銷）；SKILL.md 第三步之三新增要點 6（以讀回版本為底、列出使用者改了什麼、改完切段比對）；README 補說明；新增 hooks/tests/stale-draft.test.js（16 例，實跑兩支 hook 子程序、狀態目錄隔離）。2026-10-20 實案：使用者在 Gmail 介面刪掉的 repo 表格被上一版文字原樣寫回。

## [1.9.1] - 2026-10-14
### Fixed
- deliver-report：稱謂行下直接接正文不留空行（三個形狀骨架與範例一、二、四移除空行，第一步收件人規則補註）

## [1.9.0] - 2026-10-11
### Changed
- 附件清單比對機械閘：htmlBody 的附件清單（「附件 N 份：」標題列＋<ol>／<ul><li>）第一層項數、標題份數、<li> 裡的檔名與這次 attachments 對不上，PreToolUse 閘（gmail-draft-attachment-gate）直接擋下、草稿不建立（2026-10-11 實案：清單列 3 個檔只附 2 個）；含 <a href> 的項目視為雲端連結不計、inline 圖不計、子清單不計、引用原信不檢查；attachments 為空時只查標題份數 vs 項數（瀏覽器上傳流程）。posttool (H) 提醒改為列出清單各項供逐項附滿。SKILL.md 要點 5 補附件清單寫法（一項一檔、檔名開頭）。新增 hooks/tests/attachment-list.test.js（23 例，含實跑 hook 子程序）。
- 瀏覽器上傳的收尾閘：新增 Stop hook upload-count-gate——本回合有成功的瀏覽器上傳（file_upload／browser_file_upload）時，拿最近一次帶 htmlBody、未帶 attachments 的草稿寫入裡的附件清單，比對那之後成功上傳的檔（跨回合累計、同名去重、失敗不算）的個數與檔名，不符就擋；上傳後又呼叫不帶 attachments 的草稿寫入（附件會被清掉）也擋；同回合第二次改提醒放行。清單解析拆成 parseAttachmentList／compareAttachmentList，與 PreToolUse 閘共用。新增 hooks/tests/upload-count.test.js（17 例，以真實 transcript 形狀造行並實跑 hook）。

## [1.8.0] - 2026-10-11
### Changed
- Gmail 草稿格式改為預設給 htmlBody（白名單標籤）並附 body 當純文字退路；序號一律 <ol><li>、列點一律 <ul><li>，禁止手打，子行用 <br> 接在同一個 <li> 裡；移除「排版靠空行與破折號／項目：值一行一條」；網址改寫改列為走 htmlBody 的理由之一。兩支草稿閘新增手打序號提醒（handTypedLists，附 22 例測試與兩份副本漂移比對），Markdown 提醒的改法同步改成 <b>／清單標籤。
- 附檔不丟回：新增 Stop hook attach-handback-gate（收尾回覆叫使用者自己拖／附檔就擋，同回合第二次改提醒）；posttool 閘新增 (H) 內文說有附檔卻沒帶 attachments 的提醒（update_draft 另提醒會清掉既有附件）；SKILL.md 要點 5 補瀏覽器上傳做法（viewUrl 切帳號、file_upload、儲存並關閉後從草稿匣確認）。

## [1.7.0] - 2026-10-06
### Changed
- 建草稿要點5：reply 附件帶入清除＋附件 25MB 上限與替代路徑；gmail-draft-posttool-gate 新增 (G) reply 附件帶入檢查（寫入記帳、讀回提醒/銷帳）；新增 PreToolUse 閘 gmail-draft-attachment-gate（附件合計 >25MB 直接擋下並列三條替代路徑）

## [1.6.0] - 2026-10-04
### Changed
- daily-report 的「能不能自動寄出」改由設定檔一個開關 `require_approval` 決定，並由寄送腳本強制：`true`（預設；沒寫、值不是 true/false、設定檔讀不到或格式壞了、最外層與舊位置 schedule 裡寫了不同值，都算這個）＝每封都要使用者說「寄」才寄，帶 `--auto` 的寄送（send_gmail.py、gmail_oauth.py send）一律拒寄並印出要改哪個檔的哪個值；`false`＝確認窗口到期沒人喊停就自動寄，照舊檢查未呈現、窗口未到期、已喊停、呈現後內容被改。不帶 `--auto`（使用者親口說寄）不受影響。修正前這個值只寫在 SKILL.md 與範本，沒有任何腳本讀它，第 5 步又不分設定一律開默許窗口並在喚醒後自動寄，與「沒有默許自動寄」的原則互相矛盾。
- 開關寫在專案 `.claude/daily-report.json` 或家目錄 `config.json` 的最外層（專案優先，兩邊都沒寫＝需人工核可）；舊版寫在專案 `schedule.require_approval` 的值仍讀得到，但與最外層是同一個開關。config.example.json 新增此鍵與說明，專案範本把它從 schedule 區塊搬到最外層。
- confirm_gate.py 新增 `policy` 子命令（exit 0＝允許自動寄、14＝需人工核可）與 check 的新狀態 `approval-required`（exit 14）；需人工核可時 `arm` 不再提示排喚醒。SKILL.md 核心原則改為「預設需人工核可；設定允許時才有默許窗口」，第 5 步依開關分成 5A（呈現後停下等「寄」，不 arm、不排喚醒）與 5B（照原窗口流程），定時觸發一節改為引用同一開關；README 與首次設定選項說明同步。
- 新增測試 hooks/tests/auto-send-switch.test.py（28 項，全程 dry-run、暫存家目錄，不寄信）：開關 true＋--auto 拒寄、false＋已到期放行、false＋已喊停拒寄、設定檔壞掉或不存在拒寄、不帶 --auto 不受影響，另含沒寫、字串 "false"、舊位置、新舊矛盾、家目錄與專案分層、窗口未到期、未 arm、內容被改。用修改前的腳本跑同一支測試為 13 過 15 失敗。

## [1.5.0] - 2026-10-02
### Changed
- check-before 新增「代號先用後定義」：代號（方案 A／B、B 案、情境 1、C1、E15、(g1)）第一次出現處沒有認得出的定義就提醒，附首次出現與定義的頁碼／段落；只提醒、不擋交付（「算不算定義」機器判不準，交付前審查三輪都找到會被誤擋的正常寫法），由新加的人工判斷確認；另加鐵則15「術語首次出現沒有中文說明」提醒（snake_case、camelCase、全大寫縮寫；白名單在 references/term-rules.json）；document-readability.md 鐵則4 擴充、新增鐵則15、必掃改十一項；check-before 人工判斷加「從第一頁讀起，代號與術語第一次出現就看得懂嗎」；新增 hooks/tests/term-order.test.js（40 項）

## [1.4.0] - 2026-09-29
### Changed
- check-before 新增文件屬性檢查：docx／pptx／xlsx 讀 docProps（標題、主旨、作者、最後修改者、描述、公司、應用程式），pdf 讀文件資訊。產生工具沒改掉的預設值（references/banned-patterns.json 新增 generator_defaults 組，欄位＋值成對比對）、AI 工具名稱、憑證／個資算硬缺陷；沒有標題、標題與檔名看不出關聯只提醒。預設值清單照實際產出的檔案讀出來寫：PptxGenJS 4.0.1（標題／主旨「PptxGenJS Presentation」、作者／最後修改者／公司「PptxGenJS」；只設標題時主旨仍是預設值；用 PowerPoint 轉成 PDF 後標題、作者、主旨原樣帶進 PDF）、python-pptx 1.0.2（描述 generated using python-pptx、最後修改者 Steve Canny）、python-docx 1.2.0（作者 python-docx、描述 generated by python-docx）、openpyxl 3.1.5（作者 openpyxl、應用程式 Microsoft Excel Compatible / Openpyxl 版號）。Chrome 列印的 PDF（to-checklist 的產出：Creator HeadlessChrome、Producer Skia/PDF）實測不擋。md／txt 沒有文件屬性，註明不適用；屬性檔解不開時記成提醒「文件屬性未檢查」，不當成檢查過。屬性值在訊息、表頭與 --json 一律遮蔽憑證／個資；PDF 的 Creator 標為「PDF 建立程式」，不和作者混用。Stop hook 不跑這項。
- check-before 新增兩個選用參數：--thread 給客戶信件串文字檔，列出文件每條「待確認／TBD」（第幾段＋原句）與信件最新日期，信裡算不算已答覆由人逐條判讀；--prev 給上一版，比對票期、付款、驗收、保固、報價有效期、稅別、金額、交期、違約九類條款，整段消失或數字變動都列出。兩者都只提醒、不擋。docx／pptx／xlsx／pdf 沒給參數時列在新的「這次沒檢查到的」段落（--json 另有 unchecked 欄位），不算通過；md／txt 不列，日報寄送與確認清單轉檔的輸出不會多出這段。信件最新日期有 Date:／寄件日期標頭時只看標頭（標頭只認年月日、「日 月名 年」、「月名 日, 年」三種寫法，年份限 19xx／20xx，月名只認完整拼法或標準縮寫；沒寫年份、空白或 2 月 31 日這類不存在的日期都不算，也不跨行抓內文），沒有標頭才用內文日期並排除晚於明天的日期；條款數字去掉句首項次編號（句點後接數字的小數不算項次）、依出現次數比對；印出的原句與數字都先遮蔽憑證／個資。
- 支援 xlsx：每一列的儲存格（共用字串去掉拼音標註、內嵌字串、數值、公式結果）接成一行，另讀工作表名稱、沒被引用的共用字串與儲存格註解（Excel 與 openpyxl 兩種存放位置，以及工作表關聯到的註解檔，不論檔名）。xlsx 內容與 docx／pptx／xlsx 的文件屬性交給新的 hooks/lib/office_xml.py 讀，用 Python 標準庫（zipfile＋xml.etree），不需安裝套件、不引入 npm 依賴；改用完整的 XML 解析器是使用者的決定，先前用正則與自寫解析器時，命名空間前綴、CDATA、深層巢狀等寫法每補一處都還有漏讀的。截斷、格式錯、含 DTD 宣告一律算讀不到（DTD 由解析器判斷，UTF-16 編碼的檔也擋得到）；命名空間前綴不限寫法（<x:row>、<d:creator>、中文前綴）、CDATA 包住的值都照 XML 標準讀到；共用字串索引只收純數字（空白、0x0 算引用不存在）；同一個文件屬性出現兩次、屬性檔的根元素不對都算讀不到；資料格的 V2、S3、#4 這類代碼降為提醒；隱藏與深度隱藏的工作表照樣掃並列名稱提醒；工作表、共用字串、儲存格註解有任何一塊讀不到（解不開、不是合格的 XML、根元素不對、儲存格引用的共用字串不存在、工作表關聯的註解檔不在），整份記為讀不到（check-before exit 2），不只掃其餘部分就放行。check_doc.js 找檔、Stop hook 的交付檔掃描都跟著支援 xlsx（格式清單取自 core 的 SUPPORTED）。Excel 原生存出的檔案實測讀得到隱藏工作表與註解。
- 本機沒有 Python 時不擋，但一定提醒缺什麼、怎麼裝（這個 plugin 不只一台機器在用）：找不到能用的 Python（含 Windows 上開 Microsoft Store 的 python 捷徑、找不到直譯器的 py 啟動器）或讀 pdf 缺 pypdf 時，check-before 把沒讀到的文件內容、讀不了的 --thread／--prev 附帶檔列進「這次沒檢查到的」並附安裝方式，硬缺陷那行改寫成「0 項——但文件內容沒有讀取」，不 exit 2；文件屬性記成提醒「文件屬性未檢查」並附安裝方式。Stop hook 原本遇到讀不到的檔一律靜默略過，現在缺 Python 而沒檢查的檔會在結束時提醒檔名與安裝方式（不擋）；檔案本身壞掉的仍照舊略過。判斷不看錯誤訊息文字：先讓候選的 python／python3／py 印出約定字串，印得出來而且版本 3.8 以上的才算能用的 Python（python 指到 Python 2 時會接著試 python3）；套件以 importlib.util.find_spec 查有沒有裝，裝了但載入失敗（例如 DLL 壞掉）、查詢逾時或故障都算真正的錯誤（exit 2），不當成沒裝；讀文件內容或文件屬性時 Python 本身沒跑成（逾時、異常結束、查不出套件裝了沒、輸出不完整）一律 exit 2，不降成提醒（屬性檔本身壞掉、同一欄位出現兩次仍記成提醒；pdf 檔本身讀不了——壞掉、屬性資料損毀——同樣是資料問題，不算 Python 沒跑成：內容讀不到 exit 2 並寫明「PDF 內容讀不到」，Stop hook 照舊略過，屬性記成提醒），Stop hook 對這類沒檢查到的檔列出檔名提醒（不擋）；pdf 正文前先印分隔標記、只取標記之後，啟動設定（sitecustomize）印的字不會混進文件內容；每個讀取 Python 輸出的地方（約定字串、套件查詢結果、分隔標記、文件屬性與 xlsx 的 JSON）都先印一個換行，啟動設定印字不換行時也不會黏進判讀的那一行（視覺檢查 visual_check.py 的 JSON 輸出同樣先換行）。視覺檢查要程序正常結束（0 通過、1 有缺陷）才採用它印的結果；印完結果後才逾時、被終止或異常結束算沒跑完（exit 2）。Python 帶回來的錯誤原文（例外訊息、stderr 最後一行、視覺檢查回報的錯誤）與視覺檢查缺陷、提醒引用的原文片段，印出前一律先遮蔽憑證與個資。視覺檢查的引用片段要先遮蔽再截短（先截的話，被截斷的號碼比對不到遮蔽規則、會殘留前幾碼）：check-before 呼叫 visual_check.py 時帶 --raw-quotes（命令列旗標，不用會被繼承的環境變數），片段改以完整原文加標記交回（帶原本的截短長度），check-before 遮蔽後照原長度截，並把清單檔（visual-manifest.json）改寫成遮蔽後的版本、改寫不了算視覺未驗證（exit 2）；輸出資料夾改由 check-before 指定，沒拿到遮蔽好的結果（寫完清單才異常結束、改寫不了）就刪掉清單檔，刪不掉在錯誤訊息講明位置；7 天前舊輸出的清理改為不論有沒有給 --out 都會跑（只清專用資料夾底下、本工具命名格式的子資料夾，本次的輸出資料夾與它的祖先不清——除了比路徑字串，也依實際檔案身分比對，經大小寫別名、8.3 短檔名指定的 --out 同樣認得；--out 路徑上任一層是連結（符號連結、junction）時這次不清，連結可以一層接一層，無法可靠推出路徑經過哪些資料夾，舊輸出留到下次再清；專用資料夾本身與它的上層是連結不算，例如 macOS 暫存路徑經過的 /var，清理照常進行；舊輸出資料夾本身是連結或裡面含連結時不刪——本工具的輸出不會含連結，含連結代表可能有別的路徑借道經過；check-before 呼叫視覺檢查時把 TEMP／TMP／TMPDIR 統一成自己放輸出的暫存路徑，Windows 上 TMPDIR 與 TEMP 不同時清理仍清得到。已知限制：使用者自己在別處建連結指進本工具某個 7 天前的舊輸出資料夾，或把暫存資料夾本身設成目標字串繞經舊輸出（例如以 .. 跳回上層）的符號連結時，那個舊輸出仍會被清掉、連結隨之斷掉——都要刻意把連結接到本工具的暫存輸出上才會發生）；直接執行 visual_check.py 的行為不變。DR_PYTHON 可指定 Python 執行檔（測試用它模擬沒裝 Python）。視覺檢查同樣處理：找不到 Python 或缺 PyMuPDF／Pillow 時列進「這次沒檢查到的」並附安裝方式，不 exit 2；環境齊了還跑不成（沒有排版軟體、開檔失敗、套件載入失敗）仍 exit 2。內容、文件屬性、視覺檢查、--thread／--prev 附帶檔任何一項因此沒檢查時，--json 的 pass 為 false（exit 仍是 0，只看 pass 的程式不會把沒檢查的檔當成通過）；內容沒讀時 --thread／--prev 不拿空內容比對（否則每條舊條款都會被報成消失），改列進「這次沒檢查到的」。
- test-report-docx：python-docx 範本的作者與描述現在會被閘三擋下，SKILL.md 的 DOCX 技術要點補上設定文件屬性的寫法（實測設定後 0 項硬缺陷）。
- 新增測試 metadata-and-compare（103 項，含 Stop hook 掃 xlsx、不跑文件屬性、缺 Python 時提醒、Python 異常結束時提醒與屬性 exit 2），zip-and-check-doc 增為 44 項（視覺檢查缺 Python、缺 PyMuPDF／Pillow、pdf 缺 pypdf 都不擋，以不帶套件的 venv 實測；套件裝了但載入失敗、查不出裝了沒都仍 exit 2；啟動時先印含禁詞的字的 Python 照常認得且不混進正文；版本不到 3.8 當成沒有 Python；啟動設定印字不換行時 pdf、xlsx 的內容與屬性照常讀到、視覺檢查照常跑完；Stop hook 對查不出套件、抽文字輸出不完整的 pdf 列出提醒、對壞掉的 pdf 照舊略過；pdf 屬性資料損毀記成提醒、讀屬性沒回傳結果 exit 2；正文剛好含讀不到標記字串的 pdf 照常讀；視覺檢查印完結果後才異常結束 exit 2；三條錯誤路徑印出的例外原文都先遮蔽個資；視覺檢查的錯誤與缺陷引用片段都先遮蔽個資；引用片段長於截短長度時缺陷、提醒與清單檔都不殘留號碼；寫完清單才異常結束時清單檔刪掉；直接執行 visual_check.py 不印標記字元；check-before 指定輸出資料夾時仍清掉 7 天前的舊輸出、不動別的名稱；--out 指到格式相符的舊資料夾或它底下時不被清掉、經 junction 指定時——含 junction 指向舊資料夾底下的子目錄、兩層 junction 串接穿過舊資料夾、junction 指向另一個 junction——也一樣；--out 用 8.3 短檔名指到舊資料夾時也不被清掉，磁碟沒有 8.3 短檔名時這項跳過；暫存資料夾經過連結時照常清掉舊輸出、--out 指到的舊資料夾不清；暫存資料夾經舊輸出裡的連結繞回時那個舊輸出不刪；TMPDIR 與 TEMP 不同時仍清得到），banned-load 增為 10 項（只套 metadata 的組不影響文件規則數；誤加 docx 時 ruleCoverage 會報不一致）。對新程式做 113 種破壞，各自都有測試變紅：office_xml.py 26 種（不去拼音標註、註解只認 Excel 路徑、讀不到的工作表當空白、關聯 id 找不到的工作表略過、共用字串檔解不開當空白、引用的共用字串不存在時靜默略過、註解檔解不開當空白、關聯的註解檔不在時略過、根元素不對當讀到、不去命名空間前綴、關聯到的註解檔不依檔名就不讀、屬性讀取失敗吞掉、格式錯的 XML 當空白工作表、工作表關聯檔解不開當沒有、隱藏工作表當可見、不讀新式討論串、不讀數值儲存格、不讀沒被引用的共用字串、不讀內嵌字串、重複的屬性欄位只取一個、DTD 改回只比對位元組、屬性檔根元素不對當讀到、共用字串索引不限純數字、共用字串索引不限位數（超長數字串在 Python 3.11 起轉整數會拋錯，資料問題被當成 Python 沒跑成）、位數上限不先去前導零（0000000000 被當成不存在）、只有屬性欄位不去命名空間），core 22 種（2 月 31 日進位成 3 月 3 日、19xx／20xx 以外的四位數當年份、英文月名標頭不認、非月名英文字當成月名、空白標頭跨行抓內文、有標頭也看內文、內文不排除未來日期、中文日期標頭不認、不去項次編號、小數被當成項次編號、改回集合比較、條款消失不報、條款原句不遮蔽、欄位不成對比對、屬性訊息不遮蔽、沒有標題不提醒、中英文標題當成無關、屬性含 AI 工具名稱不擋、xlsx 有部分讀不到照樣掃其餘、工作表名稱不掃、註解不掃、屬性同一句重複報），缺 Python 的處理 65 種（Stop hook 回到靜默略過、check-before 回到 exit 2、附帶檔讀不了回到 exit 2、找不到 Python 時丟一般讀取錯誤、缺套件時丟一般讀取錯誤、pdf 不先查 pypdf、查套件改成真的匯入、拿掉約定字串檢查、約定字串改回整段完全相等、不查 Python 版本、探測結果不分環境變數的值、查不出套件裝了沒當成沒裝、讀內容時不分辨查不出、視覺檢查不分辨查不出、pdf 正文不用分隔標記、約定字串前不先換行、套件查詢結果前不先換行、分隔標記前不先換行、pdf 屬性 JSON 前不先換行、office_xml.py 的 JSON 前不先換行、視覺檢查成功與失敗的 JSON 前不先換行、屬性讀取時 Python 沒跑成降成提醒、執行失敗改回一般讀取錯誤、查不出套件改回一般讀取錯誤、分隔標記找不到改回一般讀取錯誤、office_xml.py 沒回傳結果改回一般讀取錯誤、Stop hook 對 Python 沒跑成的檔靜默略過、pdf 屬性資料損毀當成 Python 沒跑成、讀 pdf 屬性沒回傳結果降成提醒、讀 pdf 屬性時不攔資料錯誤、pdf 讀不到當成 Python 沒跑成、抽 pdf 文字時不攔資料錯誤、先找讀不到標記再找正文標記、視覺檢查不看結束碼、pdf 屬性資料錯誤不遮蔽、pdf 讀不到的原因不遮蔽、stderr 不遮蔽、視覺檢查錯誤不遮蔽、視覺缺陷引用片段不遮蔽、呼叫視覺檢查不帶完整片段旗標、引用片段先截再遮蔽、視覺提醒不遮蔽、視覺缺陷不解開片段標記、不改寫清單檔、失敗時不刪清單檔、完整片段模式改回讀環境變數、給了 --out 就不清舊輸出、清理不排除本次輸出資料夾、排除時只比路徑字串、--out 經過連結時照樣清理、連結只認符號連結不認 junction、專用資料夾的上層是連結也跳過清理、含連結的舊輸出照刪、呼叫視覺檢查不統一暫存路徑、內容沒讀時硬缺陷那行照樣打勾、內容沒讀時仍比對上一版、內容沒讀時仍對照來信、pass 照樣 true、文件屬性沒查不影響 pass、附帶檔讀不了不影響 pass、視覺檢查找不到 Python 回到 exit 2、視覺檢查缺套件回到 exit 2、視覺檢查不查套件、視覺檢查沒跑時不列進「這次沒檢查到的」）；另有三種改了也分不出差別：只拿掉「內容沒讀」對 pass 的影響——內容因缺 Python 讀不了時，文件屬性必定也同樣讀不了，pass 照樣是 false；拿掉 office_xml.py 錯誤訊息的遮蔽——它回傳的錯誤只帶固定欄位名稱與 XML 解析器的訊息，不含文件內容，遮蔽是預防性的；拿掉清理排除的路徑字串比對——舊資料夾若是 --out 的祖先就必然存在，實際檔案身分比對一定比得到，字串比對與它重疊。
- Stop hook（doc-readability-gate.js）的註解與預設格式清單補上 pptx、xlsx。

## [1.3.0] - 2026-09-29
### Changed
- 修正：deliver-report 的四支 hook（易讀性 Stop hook、日報接鏈閘、Gmail 草稿檢查與其共用模組）判斷回合起點時沒排除 isMeta 的 user 行——Skill 工具叫起 skill 後注入的說明內容、Stop hook feedback 都是這種行，被當成起點後 Skill 呼叫落在起點之前；照真實行順序實測，易讀性閘不會觸發（拿掉 isMeta 行才會擋）。易讀性 Stop hook 另支援斜線指令叫起的 skill。易讀性 Stop hook 的掃描範圍擴大到本回合提到或寫過的交付檔（交付訊息裡的檔名、Write 寫出的檔；任何位置、docx／md／txt／pdf／pptx，最多 6 份），docx 有目錄時另檢查目錄頁碼（每次最多 2 份，hook 逾時放寬到 120 秒）。新增 PreToolUse hook daily-draft-gate.js：主旨含「工作日報」的 Gmail 草稿，建立／更新前先跑內容閘與易讀性閘，沒過就拒絕建立（MCP 草稿路徑原本只靠自律）。新增回歸測試 turn-start（26 項）、doc-gate-scope（6 項）、daily-draft-gate（8 項）。
- 審查修正：只在文字裡提到的檔要 6 小時內改過才當交付檔，已擋過一次（stop_hook_active）且缺陷只在這類檔上時降為提醒——避免讀過的客戶原稿把收尾一直卡住；本回合寫出的檔每次都擋。目錄頁碼每份 35 秒、總預算 70 秒，hook 逾時 150 秒（避免 hook 被砍、Word 殘留）。daily-draft-gate：update_draft 沒帶主旨時從 transcript 找回原主旨、找不到再看內文；body 與 htmlBody 都掃；只改收件人的更新放行；兩支腳本各 25 秒、hook 逾時 90 秒；放行時暫存檔（日報內文）確實刪除。Write／Edit 的路徑直接採用不再拆解（含空白也抓得到）；交付檔同時在固定目錄內時照交付檔處理。
- 審查修正（第二輪）：擋過一次後降為提醒的範圍，擴大到「固定目錄裡近期改過的檔」——舊版因 isMeta 問題這條從未生效，修好後客戶給的 docx 放在目前目錄會每次收尾都擋；只有本回合 Write／Edit 寫出的檔每次都擋。Markdown 連結 [標籤](路徑) 另外抽網址部分（含 <> 包住的空白路徑）。daily-draft-gate：update_draft 沒帶主旨又找不到原主旨時失敗即擋，請帶主旨再更新。
- 審查修正（第三輪）：回傳 is_error 的 Write／Edit（找不到字串、沒權限）不算「寫出」，不會把客戶原稿變成每次硬擋；檔名帶半形括號（報告(v2).docx）也抓得到；Markdown 連結用 <> 包住時可含空白與括號；Write／Edit 給的完整路徑原樣採用，不做標點與括號清理。

## [1.2.0] - 2026-09-29
### Changed
- check-before 新增視覺檢查（visual_check.py）：用對方實際的軟體排版成 PDF（Windows：PowerPoint／Word；macOS：PowerPoint／Word，簡報另可退到 Keynote；各平台最後退到 LibreOffice），讀每個字實際畫出的位置判疊字、字跑出方塊外、超出頁面（硬缺陷），字太小、文字壓在圖上、字型沒內嵌、空白頁（提醒），每頁輸出 PNG 並標紅框。pptx 由 check_doc.js 預設跑，docx／pdf 加 --visual（check-before 一律加；測試報告閘、確認清單轉檔、日報寄送不跑，行為不變）。新增 Stop hook visual-view-gate.js：每頁圖片都要在本回合被 Read 過才能收尾。check_doc.js 支援 pptx 文字規則。docx 讀檔改用純 Node 解壓，不再依賴 PowerShell，Mac／Linux 也能跑；test-report-docx 閘三的易讀性自檢因此不再只限 Windows。實測：12 份測試文件（PowerPoint／Word）12/12 符合預期；6 份真實簡報與文件抓到 1 處真的疊字，實測中發現的 4 類誤報（箭頭符號抽不到字、方塊陰影被當成圖片、頁首頁尾每頁重複提醒、Calibri 誤報為被替換）已修正；14 份真實 docx 新舊讀檔內容與掃描結果完全一致；看圖閘單元測試 14/14。
- 非原生排版（LibreOffice、Keynote）時，疊字、字跑出方塊、超出頁面降為提醒（標「PowerPoint 可能正常，請在 PowerPoint 確認」）：實測兩份真實簡報在 PowerPoint 0 處疊字、在 LibreOffice 各多 6～7 處，都是字寬不同造成標題多換一行。「溢出時縮小文字」在非原生排版時改從檔案記錄的縮小比例推算字級（實測同一份簡報 PowerPoint 6.96pt、LibreOffice 自行重算成 11pt）。LibreOffice 26.8（Windows）實測 12 份測試文件 12/12 符合預期；macOS（PowerPoint、Keynote）尚未實測。
- 審查修正：看圖閘把 Stop hook 擋下後寫進記錄的回饋行（isMeta）當成新回合起點，第二次就放行、實際只擋得了一次，已排除；讀圖失敗的不算看過；圖檔已刪除的不要求；同一回合連擋 3 次沒進展改為放行並提醒，避免卡住。排版改開複本，不會關掉使用者正開著的同一份檔（Mac 上原本會丟失未存的修改）。Office 程序的歸屬改用視窗代號（HWND）查出確切程序編號：只有啟動前不存在的那個才算這次開的，才會 Quit 或在逾時時清掉；使用者本來開著的 PowerPoint 不會被關（實測：檢查前後同一個程序、使用者的簡報仍開著）。逾時時若還沒拿到視窗代號，一律不殺，只列出命令列帶 /Automation -Embedding 的候選程序請使用者手動確認——命令列特徵證明不了是這次開的。Word 不再改 Visible（程式啟動的 Word 預設就不顯示，實測）。歸屬另要求程序命令列帶 /Automation，排除「剛好在檢查啟動時使用者雙擊開了 PowerPoint」的情況；Word 先開一份空白文件判定歸屬，開檔失敗（例如有密碼）時也會關掉自己開的 Word（實測：有密碼的 docx 檢查結束後沒有殘留 Word）。軟體都在、是檔案本身打不開時，訊息改為「排版失敗」，不再叫人安裝 Office。「字屬於別的方塊」要上下左右都被包住才算，避免重複文字蓋掉真正的左右溢出。參數值若是另一個旗標（例如 `--out --json`）改為 exit 2。轉 PDF 失敗時也一定關掉開過的複本（接到使用者開著的 PowerPoint 時，原本複本會一直開在使用者的程式裡；實測修正後只剩使用者自己的簡報）。建立不了 COM 物件時訊息帶「沒有安裝」，沒裝 Office 的電腦仍會提示安裝（實測：未註冊的類別回報「沒有安裝」）。隱藏投影片不再讓頁碼對錯（原本會產生假的「文字被裁掉」硬缺陷）。旋轉頁面的 PDF 不再誤報超出頁面（原本還會因紅框座標反向而整份檢查失敗）。字從方塊左右溢出也會報。預設輸出資料夾加亂數避免同秒同名互相覆蓋，並清掉 7 天前的舊輸出。docx／pptx 讀檔支援 UTF-16（有 BOM）、解壓設上限、空段落不再吞下一段。新增 zip 讀取與 check_doc.js 視覺接線的測試（10 項），回歸測試增為 16 份；新測試都先用修正前的程式確認會失敗。看圖閘的提醒次數存不下來（寫不進去、或寫完讀不回來）時改為放行並提醒（否則沒有退出口）；新增逾時處理的單元測試（假程序模擬，3 項）；隱藏投影片也認 show="false"；空段落涵蓋 `<a:p />` 與帶屬性的寫法。

## [1.1.0] - 2026-09-29
### Changed
- AI 工具名稱改為 docx 也擋：新增 ai_tool_names 規則組（品牌／型號族寫法，一條涵蓋整個系列與未來版號），並在掃描時自動蒐集本機已安裝的 AI 工具名稱（Claude Code plugin／marketplace／MCP、描述標為 AI 的全域 npm CLI），新裝工具不必手動加。修正共用模組 loadBanned() 只讀 patterns、漏讀 subgroups 的問題。命中 AI 名稱時印原字（只有憑證、個資遮蔽）。易讀性必掃新增第 10 項「目錄頁碼」：docx 有目錄時用 Word 唯讀開檔比對更新前後，不存檔；Stop hook 不跑此項（會逾時）。全 repo「九項必掃」同步為「十項」，deliver-report 第三步之二的必掃表補齊第 8～10 項。
- 修正：共用模組讀規則檔時只讀 `patterns`、漏讀 `subgroups`（自 0.10.0 起潛伏；當時套在文件上的組都用 patterns，所以沒有可見錯誤）。新增載入完整性檢查 `ruleCoverage()`：用不同算法數出規則檔裡套在文件的規則數，與實際載入數比對；`check_doc.js` 對不上就回 exit 2 不掃，並新增 `hooks/tests/banned-load.test.js`（含「故意漏讀 subgroups 必須被抓到」的驗證器自測）。
- 審查修正：單獨的「GPT」（磁碟分割表）不再算 AI 名稱，docx 只擋帶版號的 GPT 與 ChatGPT，日報仍擋單獨的 GPT；全域 npm 位置改為一併查 npm_config_prefix、<node 目錄>/../lib/node_modules（macOS／Linux／nvm）與 Windows 預設位置；目錄檢查逾時時只清掉檢查器自己啟動的 Word（記錄程序編號，不碰使用者開著的 Word），開檔帶假密碼避免跳出密碼視窗；目錄比對改依條目順序，重複標題不再互相覆蓋；呼叫 PowerShell／Python 時錯誤訊息不再直接印到畫面。
- 審查修正：Grok（Logstash 日誌解析）、Kimi（人名）、Bard（詩人）改為帶 AI 語境才算；自動蒐集補讀專案層級 .mcp.json。
- 審查修正：目錄差異訊息印出的標題先遮蔽憑證／個資。

## [1.0.1] - 2026-09-29
### Fixed
- to-checklist 的 SKILL.md 內嵌 Changelog 段落移到 CHANGELOG.md；補上缺漏的 0.11.0 條目（2026-09-05 併入 to-questionnaire）。

## [1.0.0] - 2026-09-29
### Changed
- 波浪號全面改用半形 ~（原為全形，較耗 token）：deliver-report 的範例與收尾規則 8 處、to-checklist 的 md_to_pdf.py 訊息 1 處。
- to-questionnaire 改名 to-checklist，產出改為確認清單 PDF（形狀照實際開過會的規格對齊會議說明；新增 md_to_pdf.py：轉檔前驗議題與章節編號連續、轉檔後驗標題可抽出，並修正微軟正黑體經 Chrome 轉檔時「一、用、長」等字被寫成部首字元導致 PDF 搜尋不到的問題）。新增 check-before skill：指定一份文件（docx／md／txt／pdf）做交付前易讀性自檢。易讀性掃描抽成 hooks/lib/readability-scan.core.js 單一實作，Stop hook 與 check-before 的 check_doc.js 共用；Stop hook 納入 to-checklist（掃 checklist-*.md），docx 路徑行為不變（改前改後輸出逐位元組相同）。
- 易讀性檢查改成接進各 subskill 自己的腳本自動跑，SKILL.md 不再叫 AI 手動跑已有閘的檢查：to-checklist 在 `md_to_pdf.py` 轉檔前（硬缺陷不轉檔）、test-report-docx 在 `report_gate.verify_docx()` 閘三（硬缺陷閘三不過）、daily-report 在 `send_common.prepare_send` 寄送前置（硬缺陷拒寄，dry-run 預覽也會跑）。仍需手動的只剩沒有腳本可接的地方：daily-report 的 MCP 草稿路徑（content_guard 與易讀性兩支都要手動跑，原本這條路徑的 content_guard 也只是自律）、deliver-report 交付的非 docx 或不在 Stop hook 掃描目錄內的檔案。
- 修正：test-report-docx 的報告規定放在 `tests/reports/<主題>_<日期>/`，不在 Stop hook 的掃描目錄（目前目錄、`_work/`、`docs/`、`output/`）內，原本等於沒被易讀性閘掃到；改由閘三負責。

## [0.19.0] - 2026-09-17

### Added
- **新增第四支 hook `gmail-draft-posttool-gate.js`（PostToolUse）——草稿工具回傳當下就檢查，不再依賴回合切割。**
  起因是實案：既有的 Stop hook `gmail-draft-link-gate.js` **判準完全正確，但從未開火**。它的 `turnBlocks()` 只收「最後一則使用者輸入之後」的 `tool_use`，而真實交付流程長這樣——
  ```
  行 1461-2057  AI 建草稿 / 改草稿 / 讀回草稿   ← 該檢查的全在這
  行 2153       使用者又講了一句話              ← 掃描窗從這裡才開始
  行 2158       AI 呼叫 list_drafts（非 write）
  行 2166       Stop → writes 為空 → return allow()
  ```
  於是 `disallowedTags()` 一次都沒被呼叫。使用者收到的草稿帶著 **7 個 `<p>`**（原話：「這很明顯就是 `<p>` 元素啊，不說有說不准這種元素嗎，這種元素讓我根本改不了啊」），而且 `threadId === messageId` 已掉出原信串，寄出去會變成一封獨立新信。**四封草稿連續複製同一個錯誤，沒有任何一道閘出過聲。**
  失效條件很寬：**只要使用者在建完草稿後又講了任何一句話**，該回合的草稿就全部落在掃描窗外。而真實流程幾乎必然如此（建草稿 → 使用者看一眼 → 說點什麼 → 再收尾），所以這支 Stop hook 在正常使用下**結構性地不會開火**。
  新 hook 掛 `PostToolUse`，matcher `mcp__claude_ai_Gmail__(create_draft|update_draft|get_draft)`，在工具回傳當下就跑七項檢查。**不做「Stop 掃全檔」兜底**——使用者裁決：「乙沒攔到是你的問題，甲兜底會誤擾」（掃全檔會對早已定案的舊草稿反覆出聲）。
- **`detachedReplyDrafts()` — 掉串偵測的第二判準，補 `detachedThreads()` 的單次觀測盲區。**
  `detachedThreads()` 要「同一 draftId 至少兩次觀測」才判得出來（`hist.length < 2` 直接放行），但實案最常見的是**一次就錯**：`create_draft` 一次成形，回傳 `threadId === messageId`，主旨卻是「Re: …」。舊判準靜默放行。
  新判準三條件同時成立才報（避免對「本來就是新信」誤判）：① 回傳的 `threadId` 等於這封草稿自己的 id（`messageId` 有回就用它比，官方 schema 只保證 `id`／`threadId`，缺 `messageId` 時退回用 `id`——2026-09-18 審查實測：原本硬性要求該欄位存在，缺了整支判準靜默回 `[]`）；② 草稿自稱是回覆（主旨 `Re:`／`RE:`／`回覆` 開頭，或 input 帶 `replyToMessageId`／`threadId`）；③ 沒有第二次觀測（有的話交給 `detachedThreads`，不重複報）。
  兩支判準走**完全不同的證據**（單次回傳＋意圖訊號 vs 多次觀測的差異），一方的盲區不會同時是另一方的盲區——落實全域規則「驗證器不可與施作器同構」。
- 單測 `hooks/tests/detached-reply.test.js`，12 例新判準 ＋ 2 例 `detachedThreads` 回歸，2026-09-17 實跑 **14 passed, 0 failed**。

### Changed
- **判準抽出為 `hooks/lib/draft-checks.core.js`，供新的 PostToolUse hook `require`。**
  20 個判準函式（`disallowedTags`／`findPlaceholders`／`findMarkdown`／`scanBanned`／`inspectDraftResult`／`detachedThreads`／`detachedReplyDrafts`…）集中一處。
  ⚠ **本版尚未達成「單一來源」**：Stop hook 本次刻意不動（保留回歸基準），仍自帶一份判準副本，所以同一個 `disallowedTags` 目前有兩份。
  漂移風險改用機械閘守住而非靠自律——`tests/disallowed-tags.test.js` 新增**漂移偵測段**，拿全部 65 個案例同時餵兩份副本逐例比對輸出，任一邊改了判準沒同步就 `exit 1`。
  實證有效：2026-09-18 故意把 core 白名單的 `u` 拿掉，測試立刻紅 `** DRIFT ** u  link-gate: [] / core: ["<u>"]`、exit 1；還原後 **80 passed, 0 failed**。
  下一版把 Stop hook 改成 `require` 本檔後，該段比對即可移除。
  `gmail-draft-link-gate.js`（Stop）**本次未修改**，仍自帶完整判準——刻意不動它，避免在同一次改動裡同時搬動兩支 hook 而失去回歸基準；實跑 `diff` 確認與改動前位元組相同。

### Fixed
- **`lib/` 的 `banned-patterns.json` 相對路徑修正**：判準搬進 `hooks/lib/` 後 `__dirname` 深了一層，`path.join(__dirname,'..','references',...)` 會指向不存在的位置。實跑 `require` 確認載入 **15 條 hard ＋ 19 條 advisory**，非退回內建最小清單。
- **`PostToolUse` 的 `tool_response` 形狀轉接**（此坑靜態檢查完全驗不出）：`tool_response` 是**物件** `{type:'text', text:'…'}`，而共用的 `resultText()` 吃的是 transcript 的 `{content:…}` 形狀。少了轉接，六項內容檢查會全部拿到空字串而**靜默放行**——與本次修的 Stop hook 失效形狀一模一樣，且 `node --check` 與 grep 都不會報。`toResultShape()` 接三種形狀（物件／陣列／純字串），轉不出來回 `null` 當「判不出」放行。

### Fixed（commit 前兩軌審查抓到，均已實跑驗證）
- **`detachedReplyDrafts()` 硬性要求回傳帶 `messageId`，缺了整支判準靜默回 `[]`。**
  `create_draft`／`update_draft` 的官方 schema 只保證回 `id` 與 `threadId`，`messageId` 只有部分實作才有。
  這支判準是本版主打功能，卻在缺該欄位的實作上完全沉默——**實測確認**：`{id:'d2', threadId:'d2'}`（典型掉串）回 `[]`。
  改為 `messageId` 缺席時退回用 `id` 比對（`threadId === id` 與 `threadId === messageId` 是同一件事）。
  補 6 個測試案例涵蓋此情境，並**反向驗證測試有效**：還原成舊行為後兩例立刻紅、`exit 1`。測試數 14 → **20 passed, 0 failed**。
- **工具回傳為錯誤時仍對 `tool_input` 跑檢查並出聲。**
  實測 `{"isError":true,"content":"quota exceeded"}` 會報 `<p>`——草稿根本沒建成，卻叫使用者去修一封不存在的草稿。
  新增 `isToolError()`，只認 MCP 的 `isError`／`is_error` 旗標（**不猜字串內容**：「error」「failed」可能正好出現在草稿正文裡）。重試成功時會重新觸發完整檢查，放行不會漏掉真缺陷。
- **`readState()` 遇到 BOM 會讓整份記帳靜默歸零。**
  `JSON.parse` 對 BOM 拋例外 → 被 catch 吃掉 → 回空清單 → 去重失效、同一封草稿每次呼叫都重報。
  2026-09-18 實測：用 git-bash 的 `echo > warned.json` 就會寫出 BOM，任何外部工具碰過這個檔都可能觸發。已加 `.replace(/^\uFEFF/, '')`，實測帶 BOM 的 state 現在讀得回全部鍵。

### Changed（審查後修正不實宣稱）
- **原文寫「Stop 與 PostToolUse 兩支 hook 共用單一來源」，與實際碼不符。**
  `gmail-draft-link-gate.js` 只 `require` `fs`／`os`／`path`，從未 `require` 本 lib——`disallowedTags` 等判準**各有一份副本**。
  CHANGELOG／README／`draft-checks.core.js` 檔頭三處宣稱均已改為據實描述「現況是兩份副本」。
- **漂移風險改用機械閘守住，而非靠自律。**
  `tests/disallowed-tags.test.js` 新增**漂移偵測段**：拿全部 65 個案例同時餵兩份副本逐例比對輸出，任一邊改了判準沒同步就 `exit 1`。
  **實證有效**：故意把 core 白名單的 `u` 拿掉，測試立刻紅 `** DRIFT ** u  link-gate: [] / core: ["<u>"]`、exit 1；還原後 **80 passed, 0 failed**。

### 已知限制（本版未修）
- **`noread:` 記帳鍵形狀兩支不一致**：`gmail-draft-link-gate.js:230` 用 `noread:<id1>,<id2>` 逗號串接，`gmail-draft-posttool-gate.js` 用 `noread:<id>` 單一 id。兩支共用同一個 `warned.json`，Stop 寫的串接鍵永遠不會被 PostToolUse 的銷帳邏輯清掉。
  影響有限（Stop hook 在正常流程下本就不開火），修它要動本次刻意保留為回歸基準的 Stop hook，故留待下一版連同「Stop 改為 require core」一併處理，屆時鍵形狀自然統一。
- **同一封草稿「報過 → 修好 → 又改回來」第三次不會再出聲**：`warned.json` 跨 session 持久，`once()` 的鍵只含 draftId 與問題類別，不含內容指紋。
- **`hooks.json` 的 matcher 寫死 `mcp__claude_ai_Gmail__` 前綴**，但 core 的 `isGmailTool()` 刻意做成不認前綴以支援其他 Gmail MCP server；換 server 時這支 hook 不會觸發，兩邊寬嚴不一致。
- **`readState`／`writeState` 是無鎖 read-modify-write**，多支 hook 併發時理論上會覆蓋彼此的鍵（實測 6 個並行程序未掉資料、JSON 未損毀；fail-open 下影響僅止於少提醒一次）。

### 驗證（實跑，非靜態檢查）
- 用轉錄檔第 2057 行那封**真實草稿的 payload** 餵新 hook，輸出同時命中兩項真缺陷：`■ 草稿掉出原信串了：r748399319062911997`、`■ htmlBody 用了白名單以外的標籤或屬性：<p>`
- 去重：同一封再跑一次 → 完全靜默
- 不誤擾：非 Gmail 工具（Bash）、`list_drafts`、正確格式草稿（`<br>` 分段＋掛原串）、本來就是新信（無 `Re:`）、`Re:` 且正確掛串 → 五種情境皆靜默
- fail-open：壞 JSON、空 stdin、缺 `tool_response` → 一律 exit 0 不崩
- 工具失敗時不誤擾：`{"isError":true,…}` → 靜默；同一份 `tool_input` 在成功回傳下仍正常出聲（確認不是整支被關掉）
- 缺 `messageId` 的掉串抓得到：`{id:'d2', threadId:'d2'}` ＋ 主旨 `Re:` → 命中；有掛原串與本來就是新信兩種情境不誤報
- BOM 防護：把帶 BOM 的 `warned.json` 餵給 `readState()` → 兩筆鍵完整讀回（未修前整份記帳歸零）
- 回歸：`disallowed-tags.test.js` **80 passed, 0 failed**（含漂移偵測 65 例）、`detached-reply.test.js` **20 passed, 0 failed**、`md-to-html.test.py` **26 passed, 0 failed**；三支 hook 語法檢查通過
- **反向驗證測試本身有效**（不只看綠燈）：故意還原 `messageId` 修正 → 新增的兩例立刻紅、exit 1；故意拿掉 core 白名單的 `u` → 漂移偵測立刻紅、exit 1。兩者還原後全綠
- 交付格式：本次異動的六個檔案 CRLF 計數皆為 **0**、無字面 BOM

## [0.18.0] - 2026-09-16

### Changed
- **`htmlBody` 改為標籤白名單，禁用 `<p>`**（使用者裁決）。只准 `<br>` `<b>` `<i>` `<u>` `<ul>` `<ol>` `<li>` `<a>` `<pre>` `<table>` `<tr>` `<td>` `<th>`，換行一律 `<br>`（空一行＝`<br><br>`），外層一個 `<div dir="ltr">`；禁 `class=`／`style=`／`<span>`／多層 `<div>`。
  **主因不是版面，是「這封草稿還能不能改」**——草稿的用途是讓使用者在 Gmail 富文本編輯器裡微調後自己送出，塞 `<p class=…>`／`<span style=…>` 進去，他改一個字就可能整段跑版。實測 `<div dir="ltr">` ＋ `<br>` 正是 Gmail 編輯器自己產生的結構，送進去讀回來**一個位元組都沒變**（`<b>` `<i>` `<ul>` `<li>` `<table>` 同此）；而 `<p>` 之間留空行會讀回 `</p>\r\n\r\n<p>`，也就是收件者看到的雙倍行距。`<table>` 依使用者決定**保留為例外**（需要表格才用）。
  SKILL.md 補白名單規則與一則完整寫法範例；hook 第七項檢查改為 `disallowedTags()`（抓白名單外的標籤與 `class=`／`style=`）。實際允許的一組是 `<br>` `<hr>` `<b>` `<i>` `<u>` `<strong>` `<em>` `<ul>` `<ol>` `<li>` `<a>` `<pre>` `<code>` `<table>` `<tr>` `<td>` `<th>` `<thead>` `<tbody>`（文件主推前一組常用的，`<strong>`／`<em>`／`<code>`／`<thead>`／`<tbody>` 是等價寫法，一併放行）。

### Fixed
- **`disallowedTags()` 改用單趟字元掃描，不用正則**（對抗審查實測後重寫，四項皆已重現）：
  - **ReDoS**：舊版 `/<\s*\/?\s*([A-Za-z][A-Za-z0-9]*)\b/g` 兩個相鄰的 `\s*` 造成二次方回溯，`"<" + " ".repeat(160000) + "!"` 要跑 **22.9 秒**、超過 15 秒 timeout 被中止（靜默失效，與本檔先前那次 23 秒事故同型）。改單趟掃描後同一份輸入 **0ms**
  - **五種假陽性**：信裡的純文字 `class=`／`style=`、屬性值裡的 `<p>`（`<a title="<p>">`）、HTML 註解裡的 `<p>`、屬性值裡的 `class=x style=y` ——舊版全部誤報。現在掃描時認得註解與引號，`class=`／`style=` 只在「真的位於標籤內且不在引號裡」才算
  - **標籤名截斷漏報**：`<b-widget>` 被 `\b` 截成 `b` 而誤放行；現在完整讀完標籤名（含 `-` `:`）
  - **`<div>` 判斷改用真正的巢狀深度**：舊版數匹配次數（`divSeen <= 2`），`<div><div>` 只有開標籤反而放行、完整平行 `<div>甲</div><div>乙</div>` 卻被擋。現在只有深度 > 1 才算違規
  - 另補 `on…=` 事件屬性偵測、200KB 長度上限（與 `scanBanned` 同一道不同判準的兜底）
  單測 `hooks/tests/disallowed-tags.test.js` 共 79 例（含上述全部案例）＋4 項效能量測，2026-09-16 實跑 `node` 結果 **79 passed, 0 failed**；最壞輸入（150 KB、50000 個未閉合 `</a`）16ms、500 KB base64 內嵌圖 3ms
- **屬性改走白名單（`ATTR_OK`），不再試圖「認出事件屬性」**（四輪對抗審查才收斂，走過兩次錯路，完整記在這裡免得重蹈）：
  - 第一輪：原本的 `/\son[a-z]+\s*=/i` 萬用式把 `one=1`／`once="y"`／`only="y"` 誤報成事件屬性（三者實測皆命中），正常信會被誤擋
  - 第二輪：我改成窮舉實際 handler 清單（`onclick`／`onmouse*`／`onkey*`…），**實測發現這個修法更糟**——漏掉 53 個真 handler，`onauxclick`／`onbeforeunload`／`onplay`／`onreset`／`onfocusin`／`onselectstart` 一律回 `[]`。消掉假陽性換來更大的漏報
  - 第三輪：改回萬用式＋`NOT_EVENT` 黑名單，又被抓到兩個問題——(a) **黑名單可以被用來遮蔽**：`attrs.match()` 只取第一個 `on…=` 命中，`once="1" onclick="alert(1)"` 的第一個是 `once`、被黑名單排掉就整條放棄，後面真的 `onclick` 再也不看（實測回 `[]`）；(b) 黑名單本身**漏 15/15 個**常見 on 開頭英文字（`onsite`／`onscreen`／`onboarding`／`ondemand`／`onetime`／`oneself`／`onstage`／`onshore`／`onyx`／`ontology`／`oncology`／`onion`／`onlook`／`onrush`／`onwards`）會誤報
  - **第四輪定案：換判準**。前三輪一直在補集合，但根因是**兩邊都是開放集合**——事件屬性瀏覽器持續新增，on 開頭的英文字也列不完。真正有限的是「Gmail 草稿裡合法的屬性」，就那十來個，所以白名單它：`href` `dir` `title` `target` `rel` `alt` `lang` 與表格的 `cellspacing` `cellpadding` `colspan` `rowspan` `align` `valign` `border` `width` `height` `bgcolor`，其餘一律報出屬性名。
    這一改同時解掉三件事：遮蔽路徑消失（每個屬性獨立判斷，沒有「第一個」可言）、黑名單漏字不再誤報、也不必再追瀏覽器新增的 handler。副作用是 `onsite=` 這類非標準屬性也會被報——**而那是對的**，它本來就不該出現在草稿裡，訊息說的是「不在允許清單內的屬性」而非「事件屬性」
- **提醒訊息的 8 項上限改為分層，雜屬性不再擠掉重要違規**（第五輪審查兩軌獨立指出）：舊版所有違規平等競爭同一個上限，於是單一標籤掛 8 個雜屬性就把 `<p>`／`<script>`／`onclick=` 整個擠出訊息——實測 `<p a1..a7>` 還看得到 `<p>`，加到 `a8` 就只剩 8 個 `aN=`；塞滿雜屬性即可讓真正的違規靜默。改為四層（超出時附「另有 N 項未列出」而非靜默截斷）。分層結構是**兩輪自攻才收斂的**：先改兩層，發現 14 個 `on…=` 塞滿重要層依舊把 `<script>` 擠掉（實測回傳不含 `<script>`）→ 標籤拉出來自成一層；再發現 10 個雜排版標籤（h1~h6／img／font／center／marquee）同層競爭下一樣把 `<script>` 擠掉 → `<script>`／`<iframe>`／`<form>`／`<object>` 這類**會執行或會外連**的再拉出來放第零層。最終四層：**危險標籤**（上限 8）＞**其餘標籤**（上限 8）＞**`class=`／`style=`／`on…=`**（上限 10）＞**其餘屬性**（上限 6）
- **「另有 N 項未列出」的 N 不再虛增**（第八輪審查 Important）：關閉標籤也走 `pushTag`，而超限項不在 `seen()` 裡，於是 `<zz8>` 與 `</zz8>` 各加一次——實測 9 危險＋9 普通標籤（真實違規 **18 項**）被宣稱成「列出 16 ＋另有 4」＝**20**，而自閉合版才是正確的 4。這個數字是講給使用者聽的**事實**，不能虛增，改成記名稱集合再取個數（修後實測 16＋2＝18，成對與自閉合皆為 4）
- **`DANGER_TAGS` 補上表單控制項**：`textarea`／`select`／`option`／`optgroup`／`label`／`fieldset`／`map`／`area`。`input`／`button` 本來就在危險層，同一次貼上裡 `<select>` 卻被當成不同嚴重度——**那正是危險層要修掉的不一致**（這筆與下方「已知限制」的差別：此處是補齊已有分類的遗漏，那邊是拒絕再擴大集合）
- **`aria-` 前綴收窄到與註解一致**：舊版 `name.indexOf('aria-') === 0` 就無條件 `continue`，連裸 `aria-` 與 `aria-onclick`／`aria-style`／`aria-class` 都放行（實測）。改為只認`/^aria-[a-z]+$/` 且排掉 `aria-on*`／`aria-style`／`aria-class`。瀏覽器不執行 `aria-*`、實害為零，但**判準不該寬於註解所宣稱的**
  - **已知限制（刻意不再補）**：分層只降低、不消除「擠掉」——**每一層內部仍會互擠**。實測二例：`<template>`／`<canvas>`／`<noscript>` 等不在 `DANGER_TAGS` 的標籤，在十個以上雜排版標籤壓境下會被擠出訊息；同理，**第零層內部也會互擠**：8 個 `<audio>`／`<video>`／`<svg>`／`<applet>` 擺在前面時，`<script>` 會被擠成「另有 1 項未列出」（實測 7 個時還在、8 個起消失）。**不補的理由**：這已是第三次補同一個集合（事件屬性已補過三次），而該路徑要求草稿同時含 10 個以上雜標籤才觸發——真實場景（Outlook 貼上 4 項、Google Docs 貼上 7 項）離上限還很遠，且本 hook 是 advisory、只提醒使用者自己，不是資安邊界。繼續補反而推高誤報風險，而誤報會訓練使用者忽略警告（易讀性鐵則 14）。若日後要根治，方向是把上限從「項數」改成「字元數」，而不是再加一層或再補一份清單
- **`ATTR_OK` 補上手寫草稿會用的合法屬性**（第五輪審查實測 24/24 全誤報）：加入 `name`（錨點）、`id`、`role`、`aria-*`、`scope`／`headers`／`abbr`／`summary`（無障礙表格）、`hreflang`／`download`／`type`／`value`／`start`／`nowrap`。理由與易讀性鐵則 14 同型——**誤報會訓練使用者忽略警告**，而這道閘真正要擋的是 `class=`／`style=`／事件屬性。`data-*` 維持報出（Gmail 草稿不該有）
  - 提醒訊息同步補上屬性白名單那一行，並把標題從「以外的標籤」改為「以外的標籤或屬性」；渲染後的實際文字已實跑確認
- **`md_to_html` 段落間的空行不再消失**（第三輪審查抓到，`<p>`→`<br>` 改動的回歸）：舊版遇空行直接 `continue`，於是 `段落一\n\n段落二` 產出 `段落一<br>\n段落二<br>`——兩段黏成連續行，而 `<p>` 本來自帶段落間距。改為記下 `pending_blank`、等下一段內容出現時才補 `<br>`（不在當下 append，否則結尾連續空行會拖出一串多餘的 `<br>`）
- **表格前的空行也不再被吞**（第四輪審查兩軌獨立指向同一處，B 軌判 BLOCK）：`_is_table_row` 分支在 `pending_blank` 被查看之前就 `continue`，於是「內文＋空行＋表格」與「內文＋表格」**產出位元組完全相同**（實測兩者 `==` 為 `True`），表格緊貼前段；而表格後接內文卻有 `<br>`，前後不對稱。daily-report 的典型版面（標題→內文→表格）必中。改為表格的**第一列**也消費 `pending_blank`（列與列之間不補、表格在開頭不補前導 `<br>`，三個邊界皆已實測）
- **新增 `hooks/tests/md-to-html.test.py`（26 例，逐字元完整比對）**：上面那個間距缺陷能溜過三輪審查中的兩輪，正是因為 `md_to_html` 當時**沒有任何測試覆蓋**——白名單那支測試只管「標籤合不合法」，管不到「版面對不對」。新測試涵蓋段落間距（含連續空行不疊、結尾空行不拖多餘標籤）、標題間距、表格前後間距、清單、行內語法與 HTML 跳脫、不可產生 `<p>`、產出標籤必須全在 hook 白名單內。失敗時 `exit 1`。2026-09-16 實跑 **26 passed, 0 failed**
- **`attrs` 改為把引號內容替換成一個空白，不是整段丟掉**（第二輪審查實測，一個成因造成三個漏報）：原本 `else attrs += c` 直接跳過引號內容，於是 `<a href="x"onclick="…">` 的 `attrs` 變成 ` href=onclick=`，`onclick` 前面沒有空白、錨定的 `(^|\s)` 不命中而漏報；`class=`／`style=` 同一個洞（`href="x"class="y"` 實測回 `[]`）。瀏覽器接受這種不留空白的寫法，所以它是真的規避路徑。補一個空白同時修好三個檢查，另補前導空白讓第一個屬性也能被錨定
- **單測失敗時會 exit 1**：原本只印 `N failed` 就結束，實測 `node … >/dev/null; echo $?` 得 **0**——接進 CI 或 hook 鏈會靜默通過。改為 `bad > 0 || ms > 3000` 時 `process.exit(1)`，並以注入一個必失敗斷言的探針實測確認退出碼由 0 變 1
- 先前一版曾用 `htmlTagGaps()` 偵測「標籤間空行」——那是**在幫一個不該存在的寫法擦屁股**，等於默認 `<p>` 合法。已改為從源頭禁 `<p>`，該函式移除（未進版）。

## [0.17.0] - 2026-09-15

### Added
- **`gmail-draft-link-gate.js` 擴為六項檢查**——守的是「寄出去就收不回來」的草稿本身。既有兩支閘掃的是檔案（.docx／待寄的 .md），**草稿沒有任何人掃**，而它才是真正到外人手上的東西。新增四項，全部只提醒不硬擋：
  - **掉出信串**：`update_draft` 後 threadId 變成草稿自己的 id ＝ 脫離原討論串，送出去會變成新信、Gmail 介面看不出來。實案重現（nuvoton：`1a0678c431c772e9` → `1a0a58271da7ab89`）。判準要求「前後都看得到且原本掛在別串」，避免把「新信本來就自成一串」誤報
  - **佔位符外流**：`[https 站台網址]`、`<收件人>`、`___`。只抓含填空字眼或純中文的形狀，HTML 標籤與信箱 `<a@b.com>` 排除——合法中括號（`[附件一]`）不報
  - **Markdown 外流**：`**粗體**`／`## 標題`／`|表格|`。實打驗證 Gmail 純文字原樣顯示成星號與井號。只抓成對／行首形狀，`3 * 4` 與 `#1` 不報
  - **機敏內容**：憑證／個資走共用的 `references/banned-patterns.json`（改一次三邊生效），命中值遮蔽避免提醒本身二次外洩；**公文式敬稱另走 advisory**，措辭寫成「請確認」且**不遮蔽**（遮成「貴司***」使用者無法判斷是否誤判，而這組依易讀性鐵則 14 天生會誤判）
  - 六項合成一則訊息輸出（分開 warn 只有第一則送得出去）；記帳鍵改為 draftId＋檢查類別，同一封的同一類只提醒一次
  - 取 credentials／pii／formal_honorifics，**不取 email／money**——那是日報專屬的內部資訊防護，交付信裡出現金額與信箱是正常的，套上去會全是誤報

### Fixed
- **對抗審查抓到的三項偵測缺陷（皆已實測重現並修復）**：
  - **剝 HTML 標籤取可見文字的方式不足**，四種正常 HTML 會被誤判成壞掉——屬性值含 `>`（`<a title="1 > 0" href="…url?q=…">`）、HTML 註解含 `>`、`<script>`／`<style>` 的不可見內容、未閉合標籤。改成先整段移除註解與 script/style，再用能吃掉引號內 `>` 的標籤正則，最後丟掉尾端殘缺標籤。8 例驗證（4 假陽性全消、2 真陽性仍中）
  - **`detachedThreads` 以首筆為基準會漏報**：`[自成一串 → 掛入 T → 又自成一串]` 這種歷程會被「本來就是新信」跳過。改成以「最後一次之前、最近一次真的掛在別串」的觀測當基準。6 例驗證
  - **佔位符與 Markdown 判準過寬且有漏報**：`[公司] 欄位已完成`、`<備註>`、網址裡的 `a___b`、`2 ** 3 ** 2`、`# 123 號訂單`、`|x|` 全會誤報；而 `<TODO>`／`<xxx>` 這些列在 HINT 裡的反而因「英文開頭視為 HTML 標籤」被漏掉。收窄 HINT（拿掉「公司/單位/名稱」等正常語句也會用的詞）、底線要求前後非英數、粗體排除純算式、標題要求 `#` 後非數字、表格要求兩個以上分隔欄。18 例驗證
- **ReDoS：正常的信會讓 hook 超時被 harness 砍掉（阻擋級）**。共用樣式 `references/banned-patterns.json` 的 `[A-Za-z0-9_-]+\.apps\.googleusercontent\.com` 是災難性回溯形狀——無上界量詞掃過長連續字元後尾端失配，逐位重試。實測 160k 字元要 **23.6 秒**，而 `hooks.json` 給的 timeout 是 15 秒；端到端重現（一封內嵌 base64 簽名檔小圖的**正常信**，16 萬字元）修前 21.8 秒、修後 **109ms**。修法兩道且判準不同：①樣式加上界 `{1,64}`（三邊共用，`doc-readability-gate` 與 `content_guard.py` 一併受惠，偵測結果不變）②`scanBanned` 加 200KB 長度上限當兜底——施作與驗證用同一套判準時盲區同構，必須另加一條不同判準
- **狀態記帳碰撞造成永久靜默**：拿不到 draftId 時舊版退成 `link:(未知 draftId)` 或 `turn:<行號>`，於是**第二封不同的壞草稿完全不再提醒**。改成拿不到穩定 draftId 就**不記帳**（`once()` 支援 null key）——寧可重複提醒，不可讓真問題無聲無息
- **(A) 的讀回判定過寬，兩種漏報**：①用全域計數而非逐封比對，讀了 A 草稿會讓沒讀的 B 草稿一起被當成已檢查 ②`messageFormat: MINIMAL` 的回傳不含 body 欄位，卻被當成已檢查，導致 (A)(B) 同時失效。改為逐 draftId 比對，且只認「回傳真的帶 `htmlBody`/`plaintextBody`」的讀回（新增 `resultHasBody()`）
- **內容類檢查曾被網址閘擋在門外**：`if (!risky.length) return allow()` 會讓「不含網址的草稿」完全跳過佔位符／Markdown／機敏內容三項。改為網址名單只決定 (A)(B) 兩項，其餘照掃

## [0.16.0] - 2026-09-15

### Added
- **`gmail-draft-link-gate.js`：Gmail 草稿網址改寫的 Stop hook（提醒不硬擋）**。不碰 Gmail API、不需憑證——只讀 transcript 裡已發生的工具呼叫與回傳。兩種提醒：(A) 本回合建/改過含網址的草稿卻沒 `get_draft` 讀回檢查；(B) 讀回的**顯示文字**裡驗出 `google.com/url?q=`。關鍵判準是**先剝掉 HTML 標籤屬性再找特徵字**——`href` 被改寫是正常的，少了這步會把「已按規則處理好的 htmlBody 草稿」誤判成壞掉。同一封草稿只提醒一次（狀態以 draftId 為鍵），任何解析失敗/判不出一律 fail-open

### Fixed
- **三支 Stop hook 的回合切割全部失效（含既有兩支，靜默壞著）**：舊版用 `o.promptId !== pid` 過濾本回合的 tool_use。實測本機 transcript（Claude Code 2.x）**assistant 行根本沒有 promptId 欄位**——65 個 tool_use 全部沒有，只有工具回傳所在的 user 行有，於是過濾後一個 tool_use 都抓不到：`daily-report-chain-gate` 的 (A)(B) 兩條判定形同全滅、`doc-readability-gate` 的觸發條件永遠為 false。改用行位置切回合（起點＝最後一則 `type==='user'` 且有 promptId 且無 `toolUseResult` 的行），並排除 `isSidechain` 的 subagent 呼叫。**此錯通過 `node --check`、通過 grep 複查，只有實跑才抓得到**（見全域 CLAUDE.md 驗證層級紀律）

### Added（skill 規範）
- **Gmail 草稿的網址改寫坑（第三步之三新增一節）**：Gmail 建草稿時會把純文字 `body` 裡的網址自動改寫成自家轉址連結（`https://www.google.com/url?q=...&source=gmail&ust=...&sa=E`），對方照貼會貼到錯的位址——nginx 設定的轉址目標變成 Google、curl 指令打到 Google；多行設定另外還會被擠成同一行貼不了。實打 Gmail 建草稿驗證六種寫法：純文字下「網址直接寫 / 去掉 https:// / 包 [ ] 或 < > / 縮排四格 / 塞零寬空格」全部被改寫（零寬空格還被吃進網址裡），只有 `htmlBody` 能保住——顯示文字原封不動，只有 `href` 被改寫。故新增規則：信裡有要對方複製貼上的網址或指令時一律走 `htmlBody`、可貼內容包 `<pre>`、`body` 純文字版把可貼內容換成指路句、建完用 `get_draft` FULL_CONTENT 檢查顯示文字有沒有 `google.com/url?q=`。無法用 HTML 時才退成「指到報告第 N 節」並在信裡說明原因，禁止默默拿掉網址或代換成 `[站台網址]` 佔位符（2026-09-15 使用者當面退過）。同步把前面「預設只給純文字」那條的例外從一項擴為兩項，避免兩處規則打架

## [0.14.1] - 2026-09-15
### Fixed
- **`send_common.py` 在 cp950 主控台印字會 `UnicodeEncodeError` 中斷寄送**。`_run_gate` 轉印各閘腳本的輸出時，`✓` `✗` `⚠` 等字元在繁中 Windows 的預設編碼下編不出來；**輸出被導向（pipe／檔案）時 `errors=strict`，直接拋例外**——連完全乾淨、零命中的日報都會掛在「印字」而不是「檢查」。
  - 根因：daily-report 的**六支閘腳本各自都有**把 stdout 轉 UTF-8 的處理，只有 `send_common.py` 漏了——而它正是轉印那些輸出的人。
  - 修法照既有慣例（同樣的 `reconfigure(encoding="utf-8")` 條件式），另加第二道保險 `errors="replace"`：轉換失敗或環境仍編不出時降級為 `?`，**寄送流程不因印字失敗而中斷**。
  - 驗證（實跑）：修復前 `assert_content_clean()` 對乾淨日報在 `PYTHONIOENCODING=cp950` 下拋 `UnicodeEncodeError`；修復後同一條指令 exit 0、`✓` 正常印出。回歸四情境於 cp950 下全對（乾淨／敬稱／成本中心不中斷、真禁字仍中止 code=3），預設編碼下亦正常，`content_guard --selftest` 綠。
  - **範圍修正紀錄**：初判以為 6 支閘腳本都缺這個保護，插入後才發現它們本來就有（我的插入會被既有程式碼覆蓋、等於無效碼），已全部還原，最終只改 `send_common.py` 一處。

## [0.14.0] - 2026-09-15
### Added
- **易讀性鐵則 14：稱呼對方一律用「您們」（單人「您」），不用公文式敬稱**。禁用貴司／貴公司／貴中心／貴單位／貴部門／貴部／貴院／貴局／貴處／貴校／貴廠／貴組／貴方／您司，自稱不用敝司／敝公司／敝中心／本司／本中心，改寫「我們」。需要指名單位時直接寫單位名稱（「資訊室」「桃園廠」），不加「貴」字。理由：這類敬稱是公文腔、讀起來有距離感，交付訊息與報告要像人講話。使用者原話：「我很不喜歡看到 貴中心，貴司 這種稱呼，就用您們就好了，比較親近」。
- `references/banned-patterns.json` 新增 `formal_honorifics` 組（19 條，`applies_to: ["docx","daily"]`），**歸 ADVISORY：掃描並提醒，但不擋交付**。
- 鐵則 8 必掃表新增第 9 項（公文式敬稱，標明「＝提醒，不擋」，要求逐一判斷是敬稱還是正常詞）。
- `skills/deliver-report/SKILL.md`「術語密度」節新增稱呼條款；`fable-quote` plugin 同步加入同一條規範並修掉範例裡的「貴司」。

### Changed
- **`hooks/doc-readability-gate.js`：`scan()` 回傳由 `bad[]` 改為 `{bad, notes}`，新增 warn／block 分流**。判得準的硬缺陷進 `bad` → `block`（維持原行為）；判不準的進 `notes` → `warn`（`systemMessage`，不擋結束）。敬稱命中集中收集、去重後**併成一行**輸出（每條 pattern 各自成 group，逐條回報會吐十幾行幾乎相同的訊息）。
- **`skills/daily-report/scripts/content_guard.py`：新增 `ADVISORY_KEYS` / `ADVISORY_GROUPS` 與 `split_hits()`**，敬稱命中不計入 `hits`、不影響 exit code，改以 `⚠ 提醒（不擋寄送）` 輸出；`--json` 模式新增 `advisory` 欄位與 `hits` 分離。
  - **判定以 `banned-patterns.json` 的「鍵」（`formal_honorifics`）為準，不是 label 的中文字面值**。初版寫死 `ADVISORY_GROUPS = {"公文式敬稱"}`，只要有人把 label 改成「公文式敬稱（提醒）」就會**靜默退回硬閘**、毫無錯誤訊息（Node 端一開始就用 key 比對，Python 端本次比照）。實測：改 label 後 `ADVISORY_GROUPS` 自動跟著變、敬稱仍 exit 0。
  - `suggest_aliases()` 跳過 advisory 組——否則標題「成本中心改版」的日報會被問「這個專案對外要怎麼稱呼？」，而那是誤判。
- **`content_guard.py --selftest`：5 個情境（乾淨／敬稱只提醒／誤判詞不該擋／真禁字要擋／混合）＋ 3 項耦合檢查**（ADVISORY_GROUPS 由 JSON 鍵推導、suggest_aliases 跳過 advisory、且沒跳過頭讓真禁字標題漏報）。照 `report_gate.py --selftest` 的既有慣例。
  - 存在理由：本輪的缺陷**全部不在正則本身，而在跨函式耦合**——label 字串耦合、`suggest_aliases` 掃到 advisory 組、常數定義順序覆蓋 loader 賦值。三者都通過語法檢查與單點實跑，只有整組情境一起跑才抓得到。改 `BANNED` 形狀後請重跑。
  - **自測本身經反向驗證**：故意移除 `suggest_aliases` 的 advisory 跳過 → 紅 1 項；故意清空 `ADVISORY_KEYS`（等同改回硬閘）→ 紅 7 項；還原後恢復綠。不是裝飾性測試。
- `skills/daily-report/scripts/send_common.py`：`assert_content_clean()` docstring 補敬稱例外（原寫「無豁免」）。`_run_gate` 只看 returncode、成功時轉印 stdout，**這條路徑天然相容**：提醒會顯示給使用者且不中止寄送，實跑驗證過。
- `skills/daily-report/SKILL.md` 與 plugin `README.md` 補「公文式敬稱只提醒、不擋寄送」的例外說明（原本寫「不可豁免」「命中 exit 1」，對敬稱組已不成立）。
- 全 repo 計數同步：「十三條鐵則」→「十四條」（7 處，含根 README.md）、鐵則 8 的「五項必掃」→「九項必掃」（第 6~8 項早於本次就已加入、標題未同步，本次擴大落差故一併修）。根 README.md 的 deliver-report 條目另修「三個 skill」→「四個 skill」（漏列 to-questionnaire，屬既有落差）。

### Notes
- **為什麼是提醒而不是硬閘（初版判斷錯誤，已推翻）**：初稿把這組寫成「固定字串、沒有語意歧義，搜到就是要改」並做成硬閘。審查時實跑，**全組 19 條、28 個誘餌測試全部誤判**——`貴司`→「貴司機」、`本中心`→「**成本中心**」（ERP／會計標準名詞）、`本司`→「本司法／本司令」、`貴方`→「貴方案／貴方向」。逐條加負向前瞻是打地鼠（對 `本司` 加了兩次排除仍漏「本司令」）；改用右界限定（後接標點或助詞）則漏抓 15/19，連「貴司查收」都放掉。**中文沒有詞邊界，這組詞無法用正則可靠判準**，故照鐵則 13 的同一判準處置：誤判會訓練使用者忽略警告，比漏抓更難補救。
- **`該中心`／`該單位` 不列入**：它們是第三人稱指稱（「該單位已於上週回覆」講的是不在場的第三方），改成「您們」會變更語意。歸鐵則 14 的邊界條款靠自檢。
- **判準的邊界**：這條管的是**面向對方的稱呼**。說明理由或引述第三方視角時出現的「你們」（例：「出事後歸因會是『你們沒講』」）不是稱呼，不在禁用清單也不在閘裡。
- **這次的教訓**：把「我認為不會誤判」寫進 note 與鐵則正文當成事實，被實跑推翻兩次（第一次漏 `本司法`，補了前瞻後第二次仍漏 `成本中心`）。**判斷某組樣式能不能進硬閘，必須先跑誤判測試集**——正常中文的必放行案例，而且要對**整組**跑，不是只對被點名的那一條。
- **已知落差（既有問題，不在本次修，記錄以免遺忘）**：
  - `skills/daily-report/docs/daily-report-flow.html` 的「內容閘」節點仍標 `不可豁免`（3 處）。該標籤對 AI／憑證／個資組仍然成立，只有敬稱組是例外；那是 826 KB 的產生式 HTML，硬改風險高於收益。
  - `fable-quote` bump 到 0.2.0 但該 plugin 沒有 CHANGELOG.md（本來就沒有），其異動只記在本檔。
- 驗證方式（全部實跑，非讀碼）：
  - Node 端三情境：敬稱→WARN、成本中心→WARN、乾淨→ALLOW
  - Python 端四情境 exit code：敬稱 0、成本中心 0、乾淨 0、真禁字「Claude」**1**（硬閘仍有效）
  - **整條寄送路徑** `send_common.assert_content_clean()`：前三者不中止且提醒正確轉印、真禁字中止 code=3
  - label 改名情境：改成「公文式敬稱（提醒）」後仍正確歸 advisory
  - `suggest_aliases` 誤判情境：標題「成本中心改版」＋真禁字 → `need_alias: []`、`passed: False`

## [0.13.0] - 2026-09-14
### Changed（test-report-docx）
- **`test-report-docx` 測試結果版面改為「總覽表＋逐項展開」，廢除舊的「測試表一節、實測畫面一節」**。舊版面把情境與它的證據放在文件兩處，中間只靠圖說那句「對應第 N 項」牽線——單向、無約束，於是「情境 7 沒有任何圖」「圖 9 對不到任何情境」在版面上看不出來（表是滿的、圖也是滿的），只有讀者交叉比對才會發現。**分兩節是對不上的成因，不是表現**，加欄位或加掃描都只是讓錯誤比較容易被抓到，不是讓它不會發生。
- 新版面：總覽表只有三欄（編號／測試情境／判定，供簽核者一眼掃完），預期／實測／證據全部移進逐項段落，每項的圖就在該項標題底下；圖號改為 `N-M`（情境號－該情境內序號），自帶情境號，孤兒圖與缺圖在版面上直接露餡。
- 〔實測畫面〕構件降為〈截圖紀律〉小節併入〔測試結果〕，原有紀律（等 DOM 載入不用 sleep、敏感區裁切、三方一致採證、圖寬 16.5cm）全數保留未刪。

### Added（test-report-docx）
- **鐵則 10：每個進報告的情境都必須指得出證明，形式不限圖片**（使用者裁定：「一定要有證明，不管證明是不是圖片」）。可接受六種形式：實機截圖／資料庫查詢結果／系統傳輸紀錄／執行紀錄／信件實體／匯出檔案。判定欄的「通過」與實測欄的「已驗證」「正常」這類無指涉詞不算證據；補不出證據的情境從報告移除、走交付揭露。
- **`skills/test-report-docx/scripts/report_gate.py`：三道機械閘**，保證總表每一列與逐項標題 100% 對應。
  - **閘一（結構性，最強）**：情境只在 `CASES` 定義一次，總表與逐項段落由同一個 list 渲染（`summary_rows()` / `detail_title()`）——兩邊拿的是同一個 `title` 變數，對不上在結構上不可能發生。
  - **閘二（產出前）**：`validate_cases()` 擋編號非 1..N 連續、情境名重複、缺欄位、實測欄是無指涉詞、判定值非法、**情境無證據**、證據缺 caption、非圖片證據缺 content、截圖檔不存在、截圖 < 20 KB（疑似空白頁）。不通過 `raise GateError`（繼承 `SystemExit`）**不產出任何檔案**。
  - **閘三（產出後）**：`verify_docx()` 用**不同判準**反向讀 DOCX 對帳（抽總表第一欄、抽 Heading 3、數 inline_shapes），再以 **Word COM 實開**。理由是施作與驗證共用同一份判準時盲區完全同構，且 python-docx 開得了 ≠ Word 開得了。
- `report_gate.py --selftest`：8 種違規案例的自測，改閘後必跑。

### Notes（test-report-docx）
- **閘為什麼不能只做「產出後掃描 DOCX」**：掃描抓得到「我寫錯」，抓不到「我根本沒寫」——而使用者要防的「有漏」正是後者。唯一有效的做法是讓兩節共用同一份資料源。
- **實跑驗證**（非僅語法檢查）：`--selftest` 合法案例放行、8 種違規全數攔下；閘三另以實際產出的 DOCX 實測三種情境——正向一致通過（含 Word COM 實開成功）、逐項標題被竄改為「意思像但字不同」時擋下並指出第 2 項兩邊不一致、逐項漏一項時擋下並指出「編號 2 在總表有、逐項沒有」。
- CRLF 檢查：`report_gate.py` 與 `SKILL.md` 二進位計數 CRLF 皆為 0。
- 連帶同步 `SKILL.md` 四處舊版面引用（frontmatter 九條鐵則→十條、鐵則 8 標題的「測試表」、證據盤點段、組裝決定二）與一處「鐵則 8」引用歧義（明確限定為 readability 文件的鐵則 8）。

### Added（daily-report）
- **日報信支援 markdown 表格**（`send_gmail.py` 的 `md_to_html`，SMTP 與 Gmail API 兩條路徑共用）。工時、明細這類內容本來就是表格，而郵件客戶端對無框線 `<table>` 的預設渲染會糊成一團，所以框線與表頭底色必須內嵌（Gmail 會剝掉 `<style>` 區塊，只認 inline style）。
- 樣式固定不可調：1px `#d0d0d0` 框線、`#f4f4f4` 表頭底、Arial 13px、`cellpadding=8`、`width:100%`、資料格 `vertical-align:top`。抄自使用者實際寄出並認可的信件；**可調樣式等於重新打開「華麗 HTML」的門**，故不給旋鈕。
- **修正 markdown 對齊分隔列被當成資料列渲染的缺陷**：`|:-:|:-:|` 是語法不是資料，未攔截時會在表格裡多出一行 `:-:`（實際寄出過）。
- 合計列不特殊處理——md 寫 `|  |  | Total hours | 40.0 |  |` 就照一般列渲染，轉換器不懂「合計」這件事。
- `md_to_html` 原本反裝飾的設計意圖保留未刪，改為限定「表格是例外，且只是表格該有的框線」。
- **`schedule` 設定區塊：用 Claude Code 內建 CronCreate 定時觸發日報，架構是「自續鏈」**（`daily-report.project.example.json`，與 recipients 同層綁專案）。寄成功 → 立刻排下一次（`recurring:false` 一次性 job）→ 到點觸發 → 產稿 → 核可 → 寄出 → 再排下一次，**任何時刻只有一個 job 活著**。欄位：`enabled`／`cron`（只有分、時、星期三欄有意義，本機時區，預設避開 :00 與 :30）／`require_approval`（預設 true＝產完只進確認窗口等人核可）／`lookback_days`（候補檢查回溯天數，預設 30）。
- **不用 `recurring:true` 的理由**（兩個都是結構性的，不是偏好）：① 防爆量在 recurring 下只能靠 Claude 記得先 `CronList` 查重——那是自律會被繞過；自續鏈只在「寄成功」這單一時點排，結構上不可能重複。② `recurring` job 7 天自動過期（工具契約：`Recurring tasks auto-expire after 7 days`），過期就斷且要有人記得重排；一次性 job 不受此限。
- **`hooks/daily-report-chain-gate.js`：第二支 Stop hook，講完話就觸發**。自續鏈的「寄成功要記得排下一次」若只寫在 SKILL.md 就是自律，會被漏掉，而鏈一斷就是靜默地永遠斷著。依本 repo 既有範式（`qa-webwright` 的 qa-landing-gate、本 plugin 的 doc-readability-gate）做成他律：
  - **本回合寄出成功卻沒呼叫 CronCreate → 硬擋**（`decision:block`），訊息直接給補排指令。
  - **過去有該寄而沒寄的日期 → 只警告**，列出缺口；補不補是使用者的選擇，不卡住結束對話。
  - **每個日報週期只提醒一次**（使用者明定）：狀態檔記下上次提醒時的寄送快照，沒有新寄送就靜默——一次執行或一次排程觸發後最多問一次。
  - 觸發條件收窄成「**本回合**（最後一個 promptId 區段）真的跑過 daily-report 腳本」，抄 doc-readability-gate 的教訓（用「session 曾經跑過」會讓之後每句話都被檢查）。
  - **FAIL-OPEN**：讀檔失敗、解析例外、判斷不確定一律放行。
- **`scripts/schedule_gate.py`：缺口判定與下次時間計算**（供 hook 與人工呼叫）。**不依賴 cron 有沒有觸發，只比對 `sent/` 目錄裡事實上哪幾天沒有寄出紀錄**：`check` 列缺口（exit 20）、`next` 算下一次該排的時間。四種斷鏈成因都抓得到：使用者 veto、內容閘擋下、cron 到點時 REPL 不是 idle（工具契約：`Jobs only fire while the REPL is idle`）、Claude Code 被關掉。
- SKILL.md 新增「定時觸發」章：候補檢查必跑、寄成功後接鏈、`require_approval` 兩種行為，以及三項硬限制（`recurring:false`、prompt 寫自然語言不寫 slash、不傳 `durable`）。

### Fixed（daily-report）
- SKILL.md 兩個章節都編號「### 5.」（呈現與核可、交付），後者改為 6，編號回復連續（readability 鐵則 3）。
- SKILL.md 確認窗口那段寫 `CronCreate({ recurring:false, durable:false })`——`durable` 依工具契約**無效**（`Has no effect — durable persistence is not available`），保留會誤導成「可以持久化」。已移除並加註說明。
- 「界線」章原寫「**不自動排程**」，加了 `schedule` 後該句已不成立，改寫為「排程只到 session 級」並說明關掉 Claude Code 就失效、7 天過期。

### Notes（daily-report）
- **session 級排程的邊界已寫進設定檔與 SKILL.md**：CronCreate 的 job 只活在當前 session（工具契約原文：`Jobs live only in this Claude session — nothing is written to disk`），關掉 Claude Code 就沒了，且 recurring job 7 天自動過期。要無人值守仍須系統排程器。
- 這批補上了 `confirm_gate.py` docstring 裡明文承認的缺口：「模型有沒有真的去排喚醒無法由腳本強制」。兩道檢查分工：`confirm_gate` 管「arm 之後沒寄」，`schedule_gate check` 管「根本沒觸發所以沒 arm」。
- **`daily-report-chain-gate.js` 實跑驗證**（spawn 真行程、餵真 stdin、看真 exit code，18 項）：FAIL-OPEN 五種（stdin 非 JSON／空／無 transcript_path／transcript 不存在／transcript 壞 JSON）全部放行；觸發條件兩種（只有 Read、跑別的 python）正確不管；`enabled:false` 不管；寄了沒排正確 block；**每週期只問一次**——第二、三次靜默，寫入新的寄送紀錄後可再提醒一次，之後又靜默；寄了也排了放行；`--dry-run` 不算寄出；缺口只 warn 不 block；block 訊息含補排指令與「刻意不續排」的出口，exit code 0。
  > 過程中測試腳本本身失敗三次（case 之間的 sent/state 互相污染），依定位紀律停止修補丁、改為每個 case 用獨立臨時專案目錄（scope key 不同，天然隔離）後一次通過。hook 邏輯自始正確，失敗全在測試設計。
- **`schedule_gate.py` 實跑驗證**：cron 星期欄位解析 12 種寫法（`1-5`／`*`／單日／`1,3,5`／`0`／`7`＝週日／`6,0`／跨週 `5-1`／`mon-fri`／步進 `*/2` 安全退成每天／欄位不足／空字串）全部符合預期；`cron_hhmm` 五種含非法值正確；python weekday（0=週一）→ cron dow（0=週日）換算以 2026-09-14(一)、2026-09-13(日) 實證；缺口計算用真的臨時檔案與真的日期驗——週末正確排除、今天不算缺口、已寄日期正確扣除；`next_fire` 平日與跨週末（週五 20:00 → 下週一 17:57）皆正確。CLI 在「未設定 schedule」時正確退場不亂報（exit 0）。
- **實跑驗證**（非僅語法檢查）：`md_to_html` 十組實測全過——timesheet 原樣轉換、五種對齊列寫法皆被正確丟棄、無對齊列表格、表格後接內文的關閉順序、兩表格夾內文、原有語法回歸（標題／清單／粗體／code／hr 不變）、HTML 注入跳脫（`<script>` → `&lt;script&gt;`）、內文單一 `|` 不誤判成表格、cell 內粗體、清單後接表格的 `</ul>` 順序。另以程式化字串比對確認產出的 `<table>`／`<th>`／`<td>` 三項屬性與使用者認可的信件原文**逐字元一致**。Gmail API 路徑（`gmail_oauth.py` 的 `from send_gmail import md_to_html`）實跑確認同步生效。

## [0.12.0] - 2026-09-13
### Added
- 新增易讀性鐵則 13：我方的內部推導過程不進對外文件（定價折扣、人天估算擺盪、工期 buffer、候選方案比較、內部風險分級與人員配置、與其他客戶的比較基準六類）；照 hook 既有慣例歸入「判不準只提醒不擋」（同一金額在「折後 320,000」要擋、在「總價 320,000」是必要欄位，正則分不出，誤判比漏抓難補救），改以鐵則 8 必掃表第 8 列的自檢落地；連帶同步全 repo 7 處「十二條」為「十三條」

## [0.11.0] - 2026-09-05
### Added
- 併入 to-questionnaire skill：把「自己答不了的決策」變成給第三方逐題填的問卷 Markdown。2026-08-07 引進自 mattpocock/skills 的 productivity/to-questionnaire（經使用者核准；frontmatter 中文化、補 deliver-report 銜接註記，正文保留原文）。1.0.0 改名為 to-checklist。

## [0.10.0] - 2026-08-30
### Added
- **`references/banned-patterns.json`：兩道閘共用的禁用樣式單一來源**。`doc-readability-gate.js`（Node，掃 .docx）與 `content_guard.py`（Python，掃待寄的 .md）改為讀同一份，改一次兩邊生效。每組帶 `applies_to` 標明適用產物，因為兩種產物該擋的東西不同（金額與 email 只擋日報；異動紀錄用語只擋文件）。
- **交付文件檢查補上憑證與個資掃描**：`doc-readability-gate.js` 先前只查易讀性（異動紀錄用語、編號、代號），完全沒有憑證偵測——但測試報告的截圖說明、資料修正紀錄、參數對照表都是常見落點。現在會擋 GOCSPX-／AIza／ya29.／sk-／PEM 私鑰／Bearer／`1//` refresh token／googleusercontent.com 用戶端 id，以及身分證字號、信用卡號、手機號碼。**命中一律遮蔽值本身再回報**（訊息會出現在終端機，不該把憑證再印一次）。

### Notes
- 兩邊都保留內建 fallback：共用檔讀不到或 JSON 壞掉時照樣運作。Node 端退回最小清單（該閘會影響 session 能否結束，必須 fail-open）；Python 端退回完整內建清單（寄信前的最後一道，不降級）。
- **實跑驗證**（非僅語法檢查）：Node 端以含 api_key／身分證／googleusercontent.com 的 .docx 實測——三類全部命中且值已遮蔽；乾淨文件正確放行；共用檔改壞後不崩潰、正確 fail-open。Python 端實測——真實日報通過、只有共用檔才有的 `1//` token 被擋、AI 字眼回歸測試仍擋；共用檔壞掉與檔案不存在兩種情境都正確回退且不降級。
- 施作過程踩到兩個「語法檢查與 grep 都會過」的坑，均由實跑抓出：① 以 heredoc 產生 Python 時 `\b` 被吃成 `b`，正則邊界消失；② 載入器用了 `io.open` 但該檔沒有 `import io`，`NameError` 被 bare except 吞掉，靜默回退 fallback（`_shared is None` 才發現）。前者改用檔案讀寫避開跳脫、後者改用內建 `open`。

## [0.9.1] - 2026-08-30
### Fixed
- 修正「八條鐵則」的過時說法：`references/document-readability.md` 正本實際有 **12 條**（檔案開頭自述「這十二條就適用」），但外部引用仍寫八條——鐵則 9~12（視覺標記成套一致／能腳本化就不叫人手動／改文件前先讀實際樣貌／做完的事寫成做完）是後續踩坑陸續補上的，引用處沒跟著更新。
- 掃全 repo 後共修 6 處：`marketplace.json`、`plugin.json`、plugin `README.md`、`skills/deliver-report/SKILL.md`（frontmatter + 內文各一）、`skills/test-report-docx/SKILL.md`、根 `README.md`。
- **未改**正本第 339 行的「這八條」——該處是歷史敘述（記錄初版 8 條的由來與使用者原話），不是現況宣稱。「五項機械掃描」經核對與正本鐵則 8 的「五項必掃」一致，無需更動。

## [0.9.0] - 2026-08-29
### Added
- **併入 daily-report 成為第三個 skill**（`skills/daily-report/`，plugin 名維持 `deliver-report`）。三個 skill 都是「把工作成果變成對外產物」：交付訊息、測試報告 DOCX、工作日報。
- 併入理由：日報同樣是**對外產物**，同樣不能出現 AI／工具鏈字眼與異動紀錄用語——daily-report 自己就有 `content_guard.py` 硬閘（其 docstring 記載首次寄出的日報含 9 處洩漏）。規則同源，該放一起管。
- scope 由 user 改為 project：查證 `extract_sessions.py` 後確認日報**預設就是掃單一專案**（`--all-projects` 才掃全機），本來就是 per-project 設計，user scope 只是安裝位置而非功能需求。

### Notes
- daily-report 的腳本路徑全走 `${CLAUDE_PLUGIN_ROOT}/skills/daily-report/scripts/`，skill 資料夾名不變故無需改寫；腳本間 import 走 `__file__` 相對路徑，`check_no_secrets.py` 的 repo 上溯深度亦不變。
- 設定檔位置不變（`~/.claude/daily-report/`、專案層 `.claude/daily-report.json`），既有使用者的 OAuth／SMTP 設定不受影響。
- **兩份禁字實作仍是兩份**：`content_guard.py`（Python 掃 .md）與 `doc-readability-gate.js`（Node 掃 .docx）掃描對象與時機不同，併 plugin 不會自動去重。後續若要單一事實來源，需另抽資料檔讓兩邊讀。


## [0.8.0] - 2026-08-29
### Changed
- **拆成兩個 skill**：`deliver-report`（交付訊息）與 `test-report-docx`（測試報告 DOCX）。原本測試報告是主 skill 的一個「模式」、靠 `references/test-report-docx.md` 分流——但那個分流是 prompt 層的自律指令（「請讀 references/…」），沒有機制保證會被執行；且寫報告時仍全載主檔 511 行，其中約 320 行（四個決定／三種形狀／四個範例）完全用不到。改成獨立 skill 後，分流交給 harness 的 skill 選擇機制，各自只載需要的。
- **`document-readability.md` 上移至 plugin 層級**（`plugins/deliver-report/references/`），兩個 skill 以 `../../references/` 共用同一份，不複製、不漂移。本 repo 有前例：plugin-manager 的 skill 以 `../../CONVENTIONS.md` 引用 plugin 層級檔案。
- **Stop hook 的 skill 偵測改成明確清單**（`GATED_SKILLS` + `isGatedSkill()`）。舊版 `indexOf('deliver-report')` 是子字串比對，新 skill 命名為 `test-report-docx`（不帶前綴）時完全比不中——閘門看起來還在、實際不觸發，是最糟的失敗模式。新版支援裸名、`plugin:skill` 前綴、`/` 分隔三種形式。
- 主 skill 移除「模式分流」整節，改為一句判準（對方收到的是文字還是檔案）＋指向 `test-report-docx`；`test-report-docx` 內原有七處「主文」相對稱謂改為明確指名 skill。

### Verified
- Hook **實跑驗證**（非僅語法檢查）：以合成 transcript ＋ 含鐵則 5 禁字的 .docx 實測五種情境——`deliver-report`／`test-report-docx`／`deliver-report:test-report-docx` 三者皆正確 block，`git-commit` 與「本回合未調用 skill」皆正確放行。

## [0.7.0] - 2026-08-25
### Added
- **新增 Stop hook `doc-readability-gate.js`**：把 document-readability.md 中「機器判得準」的鐵則做成交付前機械閘（純 prompt 規範擋不住——實證：該文件寫完鐵則 8「修完一類要全文重掃」後，作者接著又在同一批文件犯了三次同類問題）
  - **會擋**：鐵則 3 編號缺號／小數點式編號、鐵則 4 未定義代號（§N / #N / S,V）、鐵則 5 異動紀錄用語、鐵則 8 交叉引用失效、鐵則 9 樣式一致性（⚠※◆★ 樣式分歧、主標字級小於子標、節標題顏色不一）、鐵則 9d 表格窄欄塞長字
  - **只提醒不擋**：鐵則 1／2／6／10（需語意理解，機器判不準）
  - FAIL-OPEN：任何讀檔失敗或例外一律放行；同一 session 最多擋 2 次避免迴圈
  - 實測：對含已知缺陷的舊版正確擋下（⚠ 5 種樣式、主標 18 < 子標 26、節標題 3 種顏色、表格窄欄 16 字），對修正後的現行文件正確放行

## [0.6.0] - 2026-08-25
### Added
- `document-readability.md` 新增**鐵則 9：視覺標記要成套且一致**——括號符號只能有一種用途（實案：`【】` 同時當等級／標題／嚴重度用，等級本身有 8 種寫法）；四種標記各司其職並在文件開頭給圖例（⚠ 陷阱紅字／◆ 這裡要做選擇／※ 備註灰字小一級／▼▶ 指令）；標題階層字級遞減顏色一致（實案：主標 sz24 比子標 sz26 還小）；表格窄欄不塞長文字（實案：2268 dxa 放 26 字擠成直排）
- 新增**鐵則 10：能寫成腳本的就不要叫人手動做**——三/四支腳本標準結構（precheck／apply／apply_db／verify）、哪些不該自動化（會靜默毀資料的序列化欄位、需對方帳號、牽涉判斷）、**腳本沒實跑過不算交付**（附實跑抓到的 6 個真 bug）
- 鐵則 8 的機械掃描 5 項 → **7 項**（補樣式一致性、表格欄寬）；SKILL.md 自檢章節同步

### Changed
- 開頭總綱補上一段自白：初版寫完鐵則 8「修完一類要全文重掃」後，作者接著又在同一批文件犯了三次同類問題才補出鐵則 9——**知道規則不等於做得到，所以要求的是機械掃描而非自律**

## [0.5.0] - 2026-08-25
### Added
- 新增 `references/document-readability.md`：交付文件易讀性八條鐵則（不要兩邊對照／同一件事放一起／編號＝執行順序不得有小數點缺號／不得出現未定義代號／不寫異動紀錄用語／能自查不丟給讀者／不重複不冗長／交付前全文機械掃描），每條附使用者實案原話
- SKILL.md 新增「第三步之二：交付前自檢」：五項機械掃描（符號代號／編號連續性／交叉引用／重複偵測／異動紀錄用語）＋跨文件一致性；含三個 .docx 實作陷阱（zipfile 驗證不足須加 XML parse 與 Word 實開、編號替換被 TLS1.0 咬字、檢查腳本自己過時）

### Fixed
- **測試報告編號改純序號，移除 A-/B-/C- 前綴規定**（與 0.4.0 條款衝突）：使用者問「A-N 是啥」＝沒過關。圖說格式同步改為「對應第 N 項「情境名」」，讓讀者不必回頭查表
- 來源：單一專案 20 次易讀性指正，歸為 7 類且**沒有一類只講一次**——因為當時只修被指的那一處、未做同類全掃

## [0.4.4] - 2026-08-18
### Fixed
- 測試報告誠實邊界改制：測試限制/缺陷/後續建議不進交付檔，改交付前對使用者揭露；缺陷先修再交付

## [0.4.3] - 2026-08-18
### Fixed
- 測試報告交付位置改為只放專案內慣用路徑，不主動複製到桌面（使用者否決桌面副本）

## [0.4.2] - 2026-08-13
### Fixed
- 測試報告模式補鐵則 7、8：不寫我方修了什麼 bug（缺陷修復章/既有回歸列一律不進報告，除非交付物本身就是缺陷修復說明）；測試表宣稱須逐項對得上實際檢核（不可用畫面欄位數充當驗證數）。並修正鐵則 6 邊界條款——原寫「修正前後屬交付物內容要保留」與鐵則 7 衝突

## [0.4.1] - 2026-08-13
### Fixed
- 測試報告模式補鐵則 6：只寫最終狀態、不寫我方作業時序（禁字：複驗/重跑/補行/第 N 輪/報告產出前/當時）；並標明「修正前後」屬交付物內容不在禁列，判準為「講系統狀態還是講我做了什麼」

## [0.4.0] - 2026-08-12
### Changed
- 新增測試報告 DOCX 輸出模式：references/test-report-docx.md——與主文同哲學，不定固定格式，改為「組裝決定 ×5＋段落構件庫」按需組裝（白話對照/測試表值層級證據/實機截圖/資料修正紀錄/測試限制/執行程序），加鐵則（禁字清單/meta 句不寫/誠實邊界）與 python-docx 技術要點；SKILL.md 加模式分流與觸發詞

## [0.3.5] - 2026-07-27
### Fixed
- **分級額度給錯密度**（0.3.4 的 40 字/檔實測是「一行一檔」的密度 38，而決定一「主體」要求的「展開子項」實測是 88 字/檔）：等於額度只夠買規則自己拿來當降級懲罰的那種寫法，主體信只要檔案一多就仍然只能全壓成一行，把「主體／佐證」的差別抹平。改為**一行帶過加 40、要展開子項加 90**，並要求先決定哪幾份要展開再算額度（只有對方要拿去審/簽核/照著做的才展開）
- **修「順位 1、2 永遠不會消失」與砍法第 4 階的直接矛盾**：第 4 階原寫「只留最嚴重的一項＋一句其餘 N 項在第 N 章」＝一句話蓋掉 N 項，與「每項壓成半句、不會整項不見」對同一個超限狀態給出相反承諾。改為第 4 階只砍順位 4、5，新增第 5 階「一句總述＋點名最嚴重的幾項＋其餘計數指路」，底線是對方知道「有這類問題、有幾項、在哪一章」，不會以為不存在
- **補「一件事同時符合多個順位」的規則**：取數字最小者。例「舊版金鑰 8/31 停用」既是分眾共通項（順位 3）又是「不換就連不上」（順位 1）→ 算順位 1 絕不砍；原本兩種歸法導出相反砍法，且位置規則說它必須獨立存在、優先序規則卻允許砍掉它
- **補字數的計數範圍**（原本完全未定義）：只數中文字，檔名/網址/英文/數字不計（範例一含檔名共 774 字元、中文 473，上限對的是後者）；分眾信三區合計。並補可操作的代理指標——精確計數不是重點，用「是否明顯比範例長」與行數（範例 12/16/14 行，超過 20 行就太長）判斷
- **400 字檢查點改為「七成」**：0.3.4 把上限改成浮動（550＋分級額度）後，固定的 400 沒跟著浮動——20 檔時 400/1150 只有 35%，信寫三分之一就被要求停下來檢查，連續誤報會讓檢查點被整體忽略
- **形狀 C 骨架的「最多一到兩句」與三句常態上限打架**：骨架比規則更嚴，而骨架才是實際照抄的那個。改為標明「＝常態三句；遇前提校正或對方要拿去報預算的數字可到五句」
- **移除三個形狀標題的決定組合標籤**（「形狀 A：逐檔導讀（檔案主體 + 無提問 + 單受眾）」→「形狀 A：逐檔導讀」）：標籤把「四個決定 → 形狀」變成可查表的映射，讀者定完決定後掃標題括號找相符的就照抄骨架——正是文件在範例區明文禁止的「比對標籤挑最接近的照抄」，卻在形狀區留了同一個門。改為敘述性說明並註明「不要拿括號當索引照抄」

- **堵安全性「另案建議」的逃逸路徑**：原條款用「與本次交付有無因果關係」當門檻，但因果關係取決於對方交付後會怎麼動系統——那正是我方不知道的事，且判斷權落在有動機降級的一方。改為舉證責任反轉（**說得出「交付前後完全一樣、且對方照這次內容操作不會碰到」才算無關，說不出來就進信**），並明訂三種一律不得歸另案：①本次交付的文件或設定檔教對方去動到那裡 ②本次上線會改變該風險的觸發條件 ③靜默型（出事沒有訊息、沒人會發現）。歸另案時須在信裡留下**項目計數**，不能只寫「另有一些」
- **刪掉信件範句裡的「跟這次交付無關」**：那句話寫在 Claude 會照抄進客戶信的模板裡，等於主動勸對方別看，而我方並不知道他的環境裡那項會不會出事。改為「不影響這次上線，但建議另外找時間處理」
- **新增降級揭露**：若有項目被歸另案、被壓成指路、或被判定前提失效改寫過，**在訊息之外（不寫進信裡）告知使用者一行**，讓他有覆核機會——把不可消除的主觀判斷交給人覆核，而不是用更多條文去消除
- 補一句說明分級額度與砍法第 3 階**不衝突**（兩者用同一判準挑同一批檔案，額度先算可展開幾份、第 3 階是額度仍不夠時再收）——原本兩處作用在同一塊文字上、方向看似相反

### Known
- 對抗審查已達 round_cap（5 輪）強制停止。經評估**可接受、不建議再改**的已知限制：①**形狀與範例的結構同構**——它們本來就是從範例歸納出來的，已移除「決定組合標籤」消除查表映射，殘餘同構是歸納法的正常產物 ②**550 這個數值的精確性**——它是意圖聲明而非可驗收門檻，實際約束來自行數等代理指標 ③**LLM 無法在寫作中精確計數**——屬模型能力限制，文件已提供可數的代理指標 ④**「會不會受損」判準的殘餘主觀性**——再收窄會回到「凡安全性一律進信」的過度修正，改以降級揭露交人覆核 ⑤**範例只覆蓋 8 種決定組合裡的 3 種**——已明文承認缺口並為最危險的組合寫專屬指引；補「沒有使用者背書」的新範例反而會降低範例區權威性 ⑥**「對方要拿去報預算的數字」這個三句例外的邊界偏寬**

## [0.3.4] - 2026-07-27
### Fixed
- **上限咬錯地方**（0.3.3 的總長上限實測 binding，但咬住的是正常需求而非要修的病）：紅方實測三封模擬信——「主體＋8 檔」照規則 7 展開子項的信 802 字，**每一個必寫項都壓到極限後仍 621 字**，而唯一能回到 550 的做法是把逐檔清單壓成一行一檔，那正是直接違反規則 7 與決定一「主體」的寫法欄。原因是砍的三階全針對「警示類同類項」，對「逐檔說明本身吃掉 57% 預算」完全無效。改為**基準 550 字、五份檔以內適用，每多一份檔加 40 字且該額度只能用在逐檔說明上**——上限要咬住規則堆疊出的贅句，不是咬住對方唯一想要的檔案清單
- 砍的順序新增第 3 階「**逐檔說明分級**」（只展開對方要拿去審/簽核/照著做的，其餘一行帶過），並明訂**這一步比砍警示優先**（警示砍掉是實害，檔案說明壓短只是少點方便）
- 補「最嚴重」與「同類項」的判準（原本兩詞皆無定義）：最嚴重照保留順位表、同順位比「出事後多久會發現」（越晚發現越嚴重）；同類項須「同順位且對方會採同一動作處理」才可合併（一項改設定＋一項要給資料不可合併）
- **新增跨類保留優先序表**（原本三套必寫清單共用一個上限，只有同類項內部壓縮規則、沒有跨清單取捨）：順位 1 對方不知道就會受損（絕不砍）→ 2 卡住對方下一步 → 3 分眾共通項 → 4 帶數字結論與逐檔說明 → 5 範圍邊界/負面結論/版本差異；並明訂順位 1、2 最多壓成「半句＋指路」，不會整項消失
- 修 **550 與 500 的自我矛盾**：0.3.3 補上限時漏改一處，「主體＋有提問」組合寫的是 500，同一個上限兩個數值
- 修「每題最多三句」與範例四的矛盾：範例四第 2 題實測 5 句，卻在兩處被指名為「每題最多三句」的示範。改為明訂三句是常態上限、遇前提校正或對方要拿去報預算的數字可放寬到五句，並在範例四標註該題是刻意的例外
- 修「四件事各自獨立決定、可自由組合」的錯誤宣稱（三輪修改已累積四處耦合：密度由檔案地位推導、規則 7 由決定一 gate、兩處版面由決定組合決定）。改為明訂**決定順序（地位→提問→受眾→密度）**並說明密度是前三者的結果，先定密度再回頭套地位會得到互斥取值
- 形狀 B 骨架補上「跨受眾共通項」的格位（規則要求它獨立一行放在開場後、第一個 ▌ 前，但骨架與範例三都沒有那一格，Claude 照骨架填時必然漏掉，共通事實會被塞進某一區而其他受眾漏看）
- 「主體＋有提問」組合補省法指引（該組合最容易超長，且明文禁止壓縮逐檔說明——補：省在逐題回答只留結論＋指路、檔案超過四份時只展開對方要用的）

## [0.3.3] - 2026-07-27
### Fixed
- **修掉 0.3.1 的過度修正（實測回歸）**：0.3.1 新增的八條規則全部單向往「多寫」推、且沒有任何反向制動。實際模擬一封八條全觸發的信實測 1,437 個中文字，而結構最接近的範例三只有 189 字（7.6 倍）、被標為「高壓縮」的範例四 539 字也被推到 898 字——等於把信推回舊版被連退三次的長度區間。修法不是撤回那八條（它們補的是真缺陷），而是補上缺的那一半
- 新增**總長上限 550 中文字（400 字就該檢查）**，並明訂「這條贏過所有『必寫』『一律進信』『要留』的規則」——所有必寫項在上限內競爭，不是各自加一段；超過時照「合併同類項→只留是什麼＋在哪章→只留最嚴重一項＋其餘合併指路」順序砍。上限值取自四個使用者滿意範例的實測（189/473/526/539），與範例自我一致
- 收窄兩個無上界的閘門：①「有疑慮時一律進信」→ 改為「進信但受總長上限管制，形式可只是半句＋指路」，並要求判準落在「說得出誰在什麼情況損失什麼」而非「我不確定」②「凡是安全性失效一律進信」→ 區分「本次交付會觸發或放大的」（進信）與「盤點順手看到、與本次交付無因果關係的」（歸另案建議、合併一句指路），並要求用白話講後果不用術語講手法（原條文與寫法規則 1 把 SQL injection 列為只留工程端那一檔直接矛盾）
- 收窄密度判準的「或對現況產生錯誤認知」：明訂「錯誤認知 ≠ 認知不完整」，要到「會據此形成具體而錯誤的結論」才算，擋掉補充說明性質的句子（原措辭不可證偽，邏輯終點是「所有真實資訊都必須寫」）
- 補「檔案主體＋有提問」的**排版**裁決（0.3.1 只裁了密度沒裁排版，導致逐檔清單放開頭與題目當骨架互斥）：題目骨架放前面、逐檔說明合併成結尾一區只寫一次、不拆進各題

## [0.3.2] - 2026-07-27
### Fixed
- **觸發詞補齊**：0.3.0 把「決定二」的問題來源放寬到會議待決事項、驗收檢核項、反覆追問的疑慮、反方向的阻塞型待回覆，但 description 的觸發語全部錨在「交付」二字，放寬的能力實際碰不到。補上「回覆會議留的待決事項」「答覆驗收檢核項」「對方追問的那個疑慮要回他」「寫信請對方回覆才能繼續」「這案子卡在對方還沒給資料」等觸發語
- 補英文觸發語句（原本只有 `deliver`／`handoff` 兩個裸單詞）：`write a handoff note`、`draft the delivery email`
- description 補上排除線索作為第一道篩：明訂前提「已有一批產出檔案」，並列出不該用的情境與「工作日報請用 daily-report」的消歧（原本只有正向清單，「交付」在軟體語境也指部署交付，且「交付報告給 PM 講 sprint 做了什麼」會正向命中但正文明文排除）
- 三處描述（SKILL.md frontmatter／plugin.json／marketplace.json）內容互不覆蓋，已同步；frontmatter 補上原本沒提的「七條寫法規則」與「四個範例」
- **README 修正**：plugin README 仍在教 `Hi <收件人>，`——正文鐵則①三處明文禁止的佔位符，且該規則在 0.1.1 就改掉了、README 落後四個版本。整份改寫為 0.3.x 的四決定結構。repo 層 README 的描述仍是「固定骨架順序」（0.3.0 的反面），一併更新
- **補回 0.3.0／0.3.1 的 CHANGELOG 條目**（版號已 bump 但變更紀錄沒跟，CHANGELOG 最新條目還停在 0.2.0，內容甚至與現行行為相反）
- 修匿名化造成的語意破損：「B 論壇論壇」（重複字）、「我方 這邊」「我方 認同」（替換遺留空格，且「我方」是公文用語，與「像同事交接不是公文」的語氣規則衝突）——範例四是唯一的高壓縮密度標竿，破損會被當語氣範本學走
- 刪除 plugin 目錄內兩個 `.bak`（內含匿名化前的真實人名與 DB 主機名；雖已被 .gitignore 排除不會外流，但會誤導維護者以為已廢除的選型表還在用）

## [0.3.1] - 2026-07-27
### Fixed
- 經對抗審查修掉兩項實害級缺陷：①誠實邊界仲裁表原以「會不會阻斷對方下一步」分流，漏掉「對方不必動作、沿用現狀就會受害」的潛伏型風險，且原示例把「登入憑證安全屬性靜默失效」判為不必進信——改為以「對方不知道會不會有人受損」分流，新增硬規則「凡安全性失效一律進信，不因是我方施作紀律而降級」＋「有疑慮時一律進信」②「前提校正」原只給客觀失效的例子、無防呆，會被讀成授權擅自改寫對方的問題（實測會寫出「先校正一下前提：這批資料不需要清理」而對方要的工時數字整封信沒出現）——補「先答再建議」正確寫法、三類不可校正情形、「拿不準時一律照答再建議」
- 密度判準由「會做錯決定嗎」擴為「會做錯事或對現況產生錯誤認知」，點名四類原本會被砍掉的必寫內容（潛伏型風險、阻塞型待回覆、負面結論、範圍邊界）
- 明禁拿決定組合去比對範例標籤挑最接近的照抄（8 種組合僅 3 種有範例，差一維照抄即是換皮的選型表）；改為「範例只抄語氣用詞、不抄結構」
- 補三處覆蓋缺口：分眾的跨受眾共通區（停用日這類所有人都要知道的事原無位置）、「主體＋有提問」的密度仲裁（原兩條規則結論相反且無範例）、決定一補「交付物本身就是答案」與「進度型交付」兩種歸類（含狀態標記慣例）
- 反方向的「阻塞型待回覆」（我方提問、對方不回就停工）改為獨立一區、放結論後、逐條編號並寫明回覆後時程，不再塞進「需別人配合確認」的附屬區
- 範例全面匿名化：移除真實客戶名、網域、內部 IP、DB 主機名與人名（原本會隨公開 repo 外流）

## [0.3.0] - 2026-07-27
### Changed
- **拆掉三型選型表**（簡潔型／展開敘事型／多受眾分流型），改為「動筆前先定四件事」：檔案是主體還是佐證、有沒有對方的問題要回、單一收件人還是多類分眾、內文密度；四者各自獨立、可自由組合，形狀自然長出來。原因：選型表要窮舉情境（窮舉不完），且逼模型先做分類決策，分類錯後面全錯
- 原三個骨架降級為「常見形狀參考」（形狀 A 逐檔導讀／B 分眾／C 逐題回覆），明示「是產物不是規範，組合跟哪個都不同就自己長」
- 新增「逐題回覆」形狀與第四個範例，補上舊版完全沒有的「按對方題號組織整封信」能力（含題目標籤照抄對方用詞、以最新來信原文核對題數、前提失效先校正再答）
- 語氣規則按面向重排為七條，第 7 條標明僅限「檔案為主體」時適用（原本兩條擴張性規則會被誤用到高壓縮的信上，是舊版寫太長的主因）
- 起因：舊版寫的交付信被連退三次——太長、細節太多、沿用已失效的提問框架

## [0.2.0] - 2026-07-06
### Changed
- 新增第三型「多受眾分流型」（▌ 按受眾切區塊：該讀哪幾份＋閱讀順序＋一行重點＋範圍邊界聲明）＋選型規則表（判準=收件人結構非檔案數）；語氣規則加「分流型術語分級按區塊不按檔」；收錄碳排模組信為範例三 few-shot 並擴充提煉要點（同檔可跨區塊、重點行=濃縮先修、邊界先講）

## [0.1.2] - 2026-07-03
### Fixed
- 加第二個展開敘事型範本(OppTrack)：開場回應委託、逐檔展開子項、結論改帶判斷的敘事(核心/風險最高優先/零流量可移除)、誠實講做不到；骨架改為可有機展開非填空格；新增硬規則：對外說明嚴禁任何內部術語與流程字眼(紅藍對抗/QA/code-review/adopt/bump/skill/plugin/session/AI…)

## [0.1.1] - 2026-07-03
### Fixed
- 收件人沒指定改輸出乾淨的 Hi，（不再留 <收件人> 佔位符，忘改會難看）；強化語氣規則：預設讀者不懂技術，術語只留給工程端那一檔、其餘白話，少用英文縮寫

## [0.1.0] - 2026-07-03
### Added
- 首版：交付訊息產生器。把本次 session 的交付產出寫成一段口語、務實、逐檔導讀的交付訊息，固定 fulin 慣用格式與語氣（Hi 稱呼→一句話交代這批是什麼→逐檔白話清單→背景範圍與帶數字的重點結論→有前版才寫的差異＋原因→導讀動線→輕鬆收尾）。
- 語氣規則明列：口語務實、技術詞翻人話（專有名詞只留在給工程端那一檔）、結論先講帶數字、變動要給原因不只報數字、輕鬆收尾。
- 收件人不預填人名（使用者要求）。
- 寫訊息前順手整理交付清單：列實際檔案、檢查版本一致性、依「彙總→明細→原始資料→實作/設定」邏輯排序，不擅自改檔。
- 內建 few-shot 範例（AWS WAF 交付），作為語氣與密度的對齊基準。

---

## 併入前的 daily-report 版本紀錄（獨立 plugin 時期，至 0.6.4）

併入時原樣保留，供追溯 Gmail OAuth／Workspace 帳號等踩雷紀錄。

## [0.6.4] - 2026-07-22
### Fixed
- README 補公司 Workspace 帳號現實：交付路徑表的 app password 標註「公司帳號多半不可用」，新增 Workspace 警告塊（管理員預設停用 app password、頁面顯示 setting not available、判斷方式、OAuth 在 Workspace 也可能被限制需 IT 放行）；補「client_id/secret 可直接給 Claude、桌面 app secret 非機密」提示；已知風險段的 app password 條補上個人 vs 公司帳號的差別

## [0.6.3] - 2026-07-22
### Fixed
- 把公司 Workspace 帳號的現實編進引導（實測踩雷：作者公司帳號 app password 頁顯示 setting not available）：① app_password 選項標籤與代價明標「公司 Workspace 帳號多半被管理員停用，別白試、直接走 OAuth」② app_password guide 新增步驟 0 帳號類型前置判斷，公司帳號看到 not available 就停 ③ 修正誤導措辭——桌面 app 的 client_id/secret 按 Google 設計就不是機密（隨程式散佈本來就藏不住），可直接請使用者貼給腳本，不必遮掩造成卡關錯覺；app password 才是真憑證仍不進對話

## [0.6.2] - 2026-07-22
### Fixed
- README 與程式對齊 0.6.0 收件人紀律：README 到處說「寄給設定檔指定的收件人」但實際收件人只認專案層、家目錄不當預設——修正 README 開頭與新增「憑證與收件人分兩層」段講清楚兩層設定；config.example 移除誤導的家目錄 recipients（程式已不採用），新增 daily-report.project.example.json 專案設定範本；doctor 收件人檢查同步改只認專案層（原本讀家目錄 recipients，會顯示借用來的收件人為綠燈誤導使用者）；doctor 檢查項 README 從 5 改 6（補寄件帳號）；setup 完成提示不再說「設定檔補 recipients」改說「各專案自設」

## [0.6.1] - 2026-07-21
### Fixed
- SKILL.md 呈現核可步驟明訂：寄送資訊每一項（尤其主旨）必須顯示 dry-run 印出的實際值，不准用「（日報前綴）」這類佔位符或示意文字——否則使用者核可的是示意版而非真正會寄的內容，呈現核可形同虛設。起因：呈現時用佔位符代替實際主旨給使用者看

## [0.6.0] - 2026-07-21
### Changed
- 收件人紀律修正（安全）：收件人只認專案層 .claude/daily-report.json，家目錄的 recipients 不再當預設——沒設收件人的專案改為拒寄並走引導，不再默默借用家目錄收件人寄給不相干的人（起因：測試時未設專案收件人的專案直接寄給家目錄的 aa22942072）；send_common.resolve_recipients 與 setup_gate.detect 同步此紀律。郵件排版拿掉手刻 HTML（卡片/強調條/inline style/置中 table 全砍），md_to_html 改輸出最基本的 p/ul/li/b，交給 Gmail 預設渲染——華麗 HTML 讓信不像個人寫的；移除連帶用不到的 build_meta 與樣式常數

## [0.5.1] - 2026-07-20
### Fixed
- 重構：抽出 send_common.py 統一兩條寄送路徑的前置契約（展開路徑/解析收件人/內容閘/確認窗口閘/sent 去重/scope_key）。原本 send_gmail 與 gmail_oauth 各自實作同一套檢查，紅隊已證實對等性靠複製貼上必然失衡（SMTP 曾漏兩道閘）；現在兩路徑跑同一份 prepare_send，各腳本只保留「怎麼把郵件送出去」（SMTP 連線 vs REST 呼叫）。scope_key/sent_path 單一事實來源移入 send_common，confirm_gate 改為 import 而非重實作，消除雜湊不一致導致去重漏接的風險。行為經 OAuth/SMTP 雙路徑實測一致（內容閘 exit 3、確認閘 exit 5、乾淨內容通過、arm→check→auto 全鏈路）

## [0.5.0] - 2026-07-20
### Changed
- 紅藍對抗（對外釋出視角，2 個獨立 fresh-context 紅隊）修 3 CRITICAL + 4 HIGH/MEDIUM：① SMTP 路徑補齊 --auto 確認閘與 sent 去重（原本只有 OAuth 路徑有，選 app_password 的使用者等於零核可保護、可無限重寄）② content_guard 擴充憑證/個資/金額偵測（原本只擋 AI 詞彙，含明文密碼與身分證字號的日報被判通過；密碼 pattern 要求值具密碼特徵以免誤判正常敘述）③ confirm_gate 狀態改以「日期+專案雜湊」為鍵（原本只用日期，多專案同日互相覆蓋/TOCTOU 比對錯檔/veto 連坐/誤判已寄——而多專案分設收件人正是主打功能）④ setup_gate channel 明示優先於憑證偵測（mcp_draft 選項原本永遠無法完成設定）⑤ 四支腳本補 expanduser（SKILL.md 用 ~ 開頭路徑，PowerShell/subprocess 不展開）⑥ arm 補建 reports/ 目錄 ⑦ README 修正與實況矛盾的「絕不自動寄」描述、補列 setup_gate/content_guard/confirm_gate、界線改為誠實說明語意層機密與私人 session 過濾的自律本質

## [0.4.0] - 2026-07-20
### Changed
- extract 預設只掃當前專案（--project/--all-projects，用 session cwd 判歸屬，輸出檔名帶專案識別）；收件人支援專案層覆寫（<專案>/.claude/daily-report.json 只能覆寫 recipients/cc/subject_prefix/from_name，憑證強制只從家目錄讀，已實測專案層假憑證被忽略）；gmail_oauth 新增 doctor 子命令：實打 API 逐項驗證（設定檔/用戶端/授權換 token/Gmail API 是否啟用/收件人），失敗輸出 Google 原始錯誤與連結而非寫死的 Console 路徑——起因是作者自己照引導跑仍漏掉啟用 Gmail API 而被 403；SKILL.md 與 guide 改為「doctor 判定、不信自我回報、Console 路徑以 Google 即時訊息為準」

## [0.3.0] - 2026-07-20
### Added
- setup_gate.py 機制閘：把首次設定從「模型自律講清楚」改成腳本產生內容。`status`（四種未完成情境統一判定，exit 10=需引導、0=可交付）、`options`（三選項的 label/description 由腳本輸出，權限/有效期/設定成本/代價四欄固定不可摘要，供模型原文填進 AskUserQuestion）、`guide <channel>`（逐步引導含每步「確認」判準）。
- check_no_secrets.py：掃 repo 內 JSON 範本有無真憑證（`--staged` 供 pre-commit）。
- .gitignore 擋 daily-report 真設定檔路徑。

### Changed
- SKILL.md 第 5 步改為「先跑 setup_gate status，退出碼決定走哪條」，禁止自行讀檔推論或直接詢問使用者；首次設定引導改為搬運腳本輸出，並明訂兩條紅線（憑證不進對話、範本不填真值）。

## [0.2.0] - 2026-07-20
### Added
- Gmail API OAuth 路徑（gmail_oauth.py）：`setup` 引導式授權（loopback redirect + PKCE S256 + state 防 CSRF，瀏覽器自動開、使用者按一下允許即完成，refresh_token 自動寫入 config）、`send`（refresh→access token 現換不落盤、Gmail API users.messages.send）、`status`（授權健檢）。零外部套件（urllib 直打 endpoint），scope 僅 gmail.send（能寄不能讀）。
- 交付管道三選一自動判斷（oauth → smtp → MCP 草稿），依使用者 config 內容決定，不重複詢問。
- SKILL.md 新增首次設定引導：Claude 逐步帶使用者開 GCP 專案→啟用 Gmail API→同意畫面→測試使用者→建桌面用戶端→執行授權，含「未驗證應用程式」警告畫面與測試模式 7 天過期的預先說明。

### Changed
- 刻意不內建任何 OAuth 憑證（選項 B）：避免配額/驗證狀態/撤銷風險綁在單一發布者，也避免個人憑證進公開 repo 的 git 歷史。

## [0.1.0] - 2026-07-20
### Added
- 初版：extract_sessions.py（掃 session jsonl → 按專案分組中間 JSON；mtime 預過濾、isSidechain/SDK/promptSource 系統注入過濾、ai-title 直取、prompt 截 400 字）＋ send_gmail.py（Gmail SMTP 應用程式密碼寄送，--dry-run 預覽、plain+HTML 雙格式、收件人設定檔管理）＋ SKILL.md 流程（萃取→生成→人工核可→寄送；統計僅本機顯示；私人 session 預設略過）
