---
name: session-board
description: 啟動「session 看板」並用瀏覽器打開——一個只聽本機的網頁，左邊是這台電腦所有 Claude Code session 的清單，右邊是對話。每次叫都會先把這台電腦已裝的 fulin plugin 更新到最新（有裝 plugin-manager 時）、看板已在跑且版本與磁碟上相同就不重開、只打開頁面，版本不同才重開（跑的就是磁碟上最新的程式），並確認 Tailscale 那邊又連得到。當使用者打「/session-board」、說「開 session 看板」、「打開看板」、「啟動看板」、「重開看板」、「更新看板」、「看板網址是什麼」、「我有哪些 session 開著」、「哪個 session 在等我」時觸發。要停止或查狀態不要叫這個（一叫就會更新 plugin，版本不同還會重開看板），直接跑 scripts/start.js --stop／--status。
allowed-tools: Bash(node:*), Bash(echo:*)
---

# session-board：啟動看板

這個 skill 一載入就已經執行了 `scripts/start.js --refresh --open`，依序做三件事：

1. **更新 plugin**（有裝 plugin-manager 時；它是選配，沒裝就跳過這步，輸出會寫 not updated，要更新某個 fulin plugin 就跑 `claude plugin update <名稱>@fulin-plugins`）：用 plugin-manager 的 `update-all.js --apply` 把這台電腦已裝的 fulin plugin 全部更新到 marketplace 最新版——所有專案層與使用者層的安裝都算，不先列清單問、也不看看板設定裡「plugin 自動更新」開了沒。這是使用者明定的（2026-11-19：「指令除了啟動看板以外，要包含更新 plugin 與重啟網站、Tailscale」）；想先看清單再決定的時候用 `/plugin-manager-update`。最多跑 110 秒，超過就停下來回報、這次不重開看板（它起的安裝可能還在跑）；過一兩分鐘再打一次，會重新比對版本，已經更新好的不會重做（中途被切斷的那一筆會不會被當成落後重做：HYPOTHESIS，沒實測）。
2. **重開看板（版本不同時才做）**：看板已在跑、而且跑的版本跟磁碟上的一樣，就不重開，只打開頁面（重開會結束看板上對話還在跑的背景工作）。版本不同就請看板自己重開，跑的就是磁碟上現在的程式；沒在跑就直接啟動。看板上有對話正在做事（包括正在跑這個指令的對話自己、這一輪還沒講完）時不會馬上重開，而是排定「做完就重開」：看板自己等，最多 30 分鐘，這個指令馬上結束、不留東西在背景等。正在跑這個指令的對話，這一輪講完後它的背景工作不會擋住重開——它所有的背景工作（例如還在跑的測試）都會跟著看板一起結束，輸出裡不會列出來。
3. **Tailscale**：看板設定有開「從其他裝置連」時，確認它又在 Tailscale 位址上聽了。排定「做完就重開」時這步不檢查（輸出寫 `tailscale: not checked now`），看板重開後會自己再聽。

結果如下：

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/start.js" --refresh --open 2>&1 || echo "START-FAILED exit $?"`

## 回報

照上面的輸出逐行回報，不要再跑一次腳本：

- `plugins:` 那行：更新了哪些（版本從幾到幾、幾處）、仍落後或失敗的照原文給；有 `sessions to start again` 時列出要重開 Claude Code 的地方（新版 plugin 要重開 session 才生效，這步要使用者自己做）。
- `board:` 那幾行與 `session-board <版本> (pid …)`、網址：網址原樣給使用者（可以加到書籤）。
- `board: restart queued`：看板還沒重開，等它列的對話做完就會自己重開（`this conversation` 就是你現在這個對話，這一輪講完就不擋）。照列的告訴使用者，並提醒：這個對話如果還有背景工作在跑，重開時會一起結束。不用再打一次，也**不要自己開背景指令去等或去查**。背景指令不會擋重開，但重開時會被結束，什麼也等不到。
  - `a conversation began working just as it was restarting`：正要重開時有對話剛開始做事，所以取消、改成排定做完再重開，一樣照上面回報。
- `board: already running <版本>, the version on disk（或 it starts from） - left running, not restarted`：重開也不會變新，所以沒有重開，只打開頁面。使用者明講要重開（例如開發中改了程式但版號沒動）才跑 `node "${CLAUDE_PLUGIN_ROOT}/scripts/start.js" --refresh --restart --open`；**不要自己加 `--restart`**。
- `board: left running X, not restarted - the folder it starts from has another version now, Y`：看板執行的資料夾現在是更舊的 Y，不會換回舊版，跑的還是 X。照下一行 `NOT the newest` 列的告訴使用者（一樣不要自己去更新那個資料夾）；加 `--restart` 也不會重開。
- `board: restarted A -> B`：已經重開。
- `board: NOT the newest`：看板跑的不會是最新版（沒重開、已重開、排定重開都可能印這行）。照列的告訴使用者新版是幾版、看板從哪個資料夾執行、那裡還是幾版，要先把那個資料夾更新再打一次。不要自己去更新那個資料夾：裡面可能有還沒 commit 的改動。
- `the new one (…) cannot be started; it keeps running …`、`board: NOT updated - the new one (…) did not come up …`（exit 1）：新版起不來，看板還在、跑的是原來那版。照列的說，原因看 `~/.claude/session-board/server.log` 最後幾行 `restart` 與它前面的錯誤，讀了再告訴使用者。
- `board: NOT restarted`（exit 2），四種原因，照它印的寫：
  - `it was called off elsewhere`：重開前有人在看板頁面上按了取消，跑的還是原來那版。要重開就再打一次。
  - 看板上有對話在做事（舊版看板才會這樣回）：看板沒有重開、還是舊版在跑。把它列的對話告訴使用者，等它們做完再打一次 /session-board；**不要自己加 `--force`**。
  - 裝好的看板比正在跑的舊：照原文給，不會換回舊版。
  - `plugins:` 那行寫更新超過 110 秒被停下：它起的安裝可能還在跑，所以這次沒重開。請使用者過一兩分鐘再打一次。
- `board: NOT started (it was not running)`（exit 2）：看板原本就沒在跑，更新又超過 110 秒被停下，所以這次沒有啟動，現在沒有看板可開。請使用者過一兩分鐘再打一次 /session-board。
- `tailscale:` 那行：照原文給（在聽就給位址；`not listening yet` 代表 Tailscale 還沒起來，看板會自己定時重試；`off` 代表看板設定沒開從其他裝置連）。
- 重開或停止沒有完成（exit 1，上面會有 `START-FAILED exit 1`），照它印的寫，再照下一條讀 server.log 找原因：
  - `board: asked to restart (A -> B) but no new one answered within 30 s`：30 秒內沒等到新的看板。先看 server.log 最後幾行 `restart`：`done, X is running` 是後來開好了；`starting the one before again` 是新版起不來、正在換回原來那版；`the board before is still ending …` 是舊看板還在結束對話啟動的程序，等它結束就會開新的，過一下再看；`stopped on purpose meanwhile` 是等的時候有人停了看板，新的沒有開或開了又關（寫 `could not be ended again and runs on` 就是關不掉、還在跑）；`no new one started: something is on port …` 是埠被不回應的程式佔著，所以沒有開新的。五種都沒有、`--status` 也說沒在跑，才是真的沒起來。看板設定「選用功能」裡有開「看板沒在跑時自動把它開回來」時，那個排程每 10 分鐘檢查一次，看板不在就啟動（重開時寫的「正在重開」標記 2 分鐘後才失效，失效前不會啟動），所以大約 12 分鐘內會回來；沒開這個設定、或不想等，就請使用者再打一次 /session-board。
  - `board: not restarted yet - it is still trying …`：看板還在，正在試新版開不開得起來，試完會自己重開或留在原版。過一下用下一條的 `--status` 看。
  - `board: no answer to the request to restart (gave it 35 s)`：重開的請求沒有回應，前後 35 秒內都看不出有沒有重開。它可能還是會自己重開，所以這個指令沒有去停它。請使用者過一下再打一次 /session-board，或用 `node "${CLAUDE_PLUGIN_ROOT}/scripts/start.js" --status` 看現在跑的是哪一版。
  - `not answering: something is on port … but does not answer`：那個埠有程式接連線，但等了 15 秒都沒回應，多半是看板正在關閉或忙著。這次什麼都沒做（外掛沒更新，也沒停止或啟動看板）。請使用者過一兩分鐘再打一次 /session-board；一直這樣才讀 server.log 找原因。
  - `board: no answer to the request to stop; it keeps running …`：出現在 0.55.0 以前的看板（或看板對重開的請求回了錯誤、改走先停再啟動時）：它沒回應停止的請求，還是舊版在跑。
  - `board: asked to stop (answer …) but still running after 15 s`：出現在 0.55.0 以前的看板（或看板對重開的請求回了錯誤、改走先停再啟動時）：它答應停止，但 15 秒後還在跑。
- **失敗**（上面有 `START-FAILED`，且不是 exit 2）：讀 `~/.claude/session-board/server.log` 的最後幾行找原因，把錯誤原文給使用者。最常見是 4317 埠被別的程式佔用：可以用 `node "${CLAUDE_PLUGIN_ROOT}/scripts/start.js" --open --port <其他埠號>` 改用別的埠。
- 不要替使用者解讀看板上的內容（那是他自己看的畫面）。
