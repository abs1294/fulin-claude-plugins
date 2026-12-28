'use strict';
// The asset ledger in plain words (2026-12-24).
//
// Why: the ledger (lib/assets.js) gives each asset a mechanical status per
// provider (verified / converted / proxy / degraded / blocked) and a reason
// written for whoever built the converter. Read as a list it said "56 plugins
// cannot cross" when 48 of those were installed in another project and 8 were
// switched off by the user - nothing lost, nothing to do - and it never said
// what the reader should do about any row. Asked 2026-12-24: "why degraded,
// why unverified, what is it saying, so what do I do".
//
// This module answers the reader's question for one provider at a time:
//   todo     you have to do something (and what)
//   lost     does not cross (that provider has no such thing)
//   differs  crosses, behaves differently (and how)
//   na       not brought, and nothing is lost (off, other project, app-only)
//   ok       crosses; a "same" reason only says it is done another way, a
//            "board" reason that the board does it (in its own conversations)
// Reasons are grouped by cause, not by asset kind: several hundred rows fold
// into a few dozen causes, each with what it means and what to do.
//
// The catalogue matches the ledger's reason text. A reason it does not know
// falls back to the mechanical severity the ledger recorded (blocked -> lost,
// degraded -> differs, proxy -> board) under its own text, so a new reason is
// never dropped and never called fine: an unknown reason's "what to do" points
// at its own text, it does not say "nothing" (2026-12-24: it did, about a
// reserved name the reason itself said to change).
// An na reason speaks for the whole asset (switched off, another project) and
// then nothing else said about it matters; a "partial" one speaks for part of
// it (some of the variables) and never hides what was said about the rest.
// Pure: no file access, same on every OS.

const PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
const NONE = '不用處理。';
// Settings keys that only steer the Claude program itself (looks, updates,
// its own prompts): the other CLIs have their own, nothing to bring.
const APP_ONLY = ['theme', 'tui', 'autoUpdatesChannel', 'cleanupPeriodDays', 'extraKnownMarketplaces', 'skipDangerousModePermissionPrompt',
  'skipWorkflowUsageWarning', 'skipAutoPermissionPrompt', 'remoteControlAtStartup', 'agentPushNotifEnabled', 'switchModelsOnFlag',
  'autoDreamEnabled', 'autoCompactWindow', 'spinnerTipsEnabled', 'feedbackSurveyState', 'showTurnDuration', 'prefersReducedMotion',
  'editorMode', 'verbose', 'autoUpdates', 'companyAnnouncements', 'forceLoginMethod', 'forceLoginOrgUUID', 'apiKeyHelper', 'awsAuthRefresh',
  'awsCredentialExport', 'otelHeadersHelper', 'includeCoAuthoredBy', 'attribution', 'fileSuggestion', 'terminalProgressBarEnabled'];
const APP_ONLY_RE = new RegExp('^settings 的 (?:' + APP_ONLY.join('|') + ') 看板沒有轉過去');

// First match wins. `note: true` entries are looked for in a row's notes too
// (an action the ledger only mentioned in passing).
const CATALOGUE = [
  // ---- Antigravity (2026-12-28). Its column is worded from what the board does for it (lib/portability.js's
  // Antigravity branches) and what was measured (lib/antigravity.js); "not looked up" and "not tried with a real
  // Antigravity" are said as such. These are first: each pattern is a sentence only its column has, and several of
  // them would otherwise fall into a heading written about the other three.
  { id: 'agy-untrusted', re: /這個資料夾在 Claude 還沒按過「信任這個資料夾」/, level: 'lost', todo: true,
    title: '這個資料夾在 Claude 還沒按過信任：專案帶來會執行的東西，沒有交給 Antigravity',
    effect: 'Antigravity 開一個資料夾時，不會像另外三家那樣先問你「要不要信任這個資料夾」。所以看板改看 Claude：這個資料夾你在 Claude 按過信任，看板才把專案帶來、會執行的東西交給 Antigravity（專案的 hook、MCP、設定裡的環境變數與型號，還有專案 plugin 的執行檔、監看程式、推播頻道）。現在還沒按過，下面這幾項都沒有交給它。個人層的照常帶；skill、agent、指令、說明檔這些文字照常帶；專案設的 deny／ask 守門也照樣生效。',
    action: '在 Claude 開一次這個資料夾，它問要不要信任時按信任；之後從看板送給 Antigravity 的下一則訊息就會帶上，這一項會自己消失。你本來就不信任這個資料夾的話，不用處理。' },
  { id: 'agy-oauth', re: /交過去之後要在哪裡登入授權，看板沒有用真的 Antigravity 測過/, level: 'lost', todo: true,
    title: '要登入的 MCP：在 Antigravity 連不連得上，沒有測過',
    effect: '這些外接工具在 Claude 是你登入過的。登入憑證看板不會讀、也不會轉交給 Antigravity。設定是看板開對話時交給 Antigravity 的；交過去之後它會不會帶你重新登入，看板沒有用真的 Antigravity 測過，所以先算作連不上。',
    action: '從看板開一個 Antigravity 對話，請它用一次這個工具：它帶你登入、登入後能用就沒事；連不上的話，這個工具在 Antigravity 先不能用。' },
  { id: 'agy-env-missing', re: /沒有設（也沒有寫預設值），這個 server 不交給 Antigravity/, level: 'lost', todo: true,
    title: 'MCP 設定用到的環境變數沒有設，沒有交給 Antigravity',
    effect: '這個外接工具的設定裡用「錢字號加大括號」引用了環境變數。看板開對話時會替 Antigravity 把值代進去（用看板程式自己的環境變數，加上 Claude 設定檔 env 裡的）；每一項後面列的那幾個變數兩邊都沒有，設定裡也沒有寫預設值，代不出來，所以沒有交給 Antigravity。Claude 自己遇到這種設定也讀不了。',
    action: '把變數設起來：寫進 Claude 設定檔的 env，或設成系統環境變數後重新啟動看板；也可以在 MCP 設定裡替它寫一個預設值。' },
  { id: 'agy-rule-cap', re: /超過 Antigravity 每個規則檔 \d+ bytes 的上限/, level: 'differs', todo: true,
    title: '說明檔太長，Antigravity 只讀到前面一段',
    effect: 'Antigravity 把說明檔當規則檔讀，每個檔最多讀 24,000 bytes，超過的部分不讀（另外三家讀同一個檔沒有這個上限）。這份超過了，寫在後面的規則 Antigravity 看不到。',
    action: '把來源的 CLAUDE.md 縮短（過時的刪掉、細節搬到 skill），再從看板送一則訊息給 Antigravity 讓它重新同步。' },
  { id: 'agy-manual-only', re: /disable-model-invocation 在 Antigravity 沒有對應/, level: 'differs',
    title: '「只有你叫才跑」的限制沒帶到 Antigravity',
    effect: '這幾項在 Claude 設成只有你打指令才會跑。它們帶去 Antigravity 是放在 .agents/skills（跟 Codex 讀的是同一份）；Codex 的開關寫在 Codex 自己的檔裡，Antigravity 的 skill 格式裡看板沒有找到同樣的開關，所以在 Antigravity 可能自己判斷要用就跑起來。', action: NONE + '介意的話，這幾項在 Antigravity 用的時候自己留意。' },
  { id: 'agy-twin-rules', re: /Antigravity 會連同 AGENTS\.md 兩份都讀/, level: 'differs',
    title: '同一份說明，Antigravity 會讀到兩次',
    effect: '專案裡有 AGENTS.md 也有 GEMINI.md，兩份都是看板從同一份 CLAUDE.md 鏡像出來的（GEMINI.md 是給 Gemini 的）。Antigravity 兩個檔都讀，同樣的內容就佔它兩份規則額度；它常駐規則的額度是 20,000 tokens，超過時它只留檔案路徑、用到才去讀。', action: NONE + '說明檔不長的話沒有影響。' },
  { id: 'agy-memory-unmeasured', re: /Antigravity 會不會像 Claude 那樣做到相關的事就自己去打開這一份/, level: 'differs',
    title: '記憶筆記放在資料夾裡，Antigravity 會不會自己去讀沒有測過',
    effect: '看板帶記憶的做法：索引（MEMORY.md）寫進 AGENTS.md，每一則筆記的全文放在專案的資料夾裡，做到相關的事再去打開，跟 Claude 一樣。這個做法用真的 Codex、Copilot 對話測過會去讀；Antigravity 讀的是同一份 AGENTS.md，但它會不會照索引去打開筆記，看板沒有用真的 Antigravity 測過。',
    action: NONE + '一定要 Antigravity 知道的事，寫在 MEMORY.md 索引的那一行（索引它每次都讀），或直接寫進 CLAUDE.md。' },
  { id: 'agy-model-session', re: /^看板開對話時替這個對話切到對映的型號/, level: 'differs',
    title: '預設型號：看板開對話時替你切，沒有寫進 Antigravity 的設定',
    effect: '你在 Claude 設的預設型號，看板照對映表換成 Antigravity 的型號，在它開的每個 Antigravity 對話替你切過去。沒有寫進 Antigravity 自己的設定檔，所以你自己在終端機開的 agy，用的是它自己的預設型號。', action: NONE + '想換成別的型號，改下面的「模型對映」。' },
  { id: 'agy-env-board-only', re: /^看板沒有寫進 Antigravity 的設定檔：看板開的對話有帶/, level: 'differs',
    title: '環境變數：只有看板開的 Antigravity 對話才有',
    effect: '你在 Claude 設定檔 env 寫的環境變數，看板開 Antigravity 對話時會帶上；但沒有寫進 Antigravity 自己的設定檔，所以你自己在終端機開的 agy 不會有這幾個變數。', action: NONE + '在終端機開 agy 也要用到的話，自己在那個終端機設好這幾個變數。' },
  { id: 'agy-agent-renamed', re: /是 Antigravity 內建 agent 的名字，改名叫/, level: 'same',
    title: 'agent 跟 Antigravity 內建的同名，換了名字',
    effect: 'Antigravity 有幾個內建的 agent（self、browser、research）。你的 agent 跟它們同名，帶過去時看板在名字前面加了 claude-，免得撞名；內容一樣。', action: NONE + '在 Antigravity 要點名叫它時，用新名字。' },
  { id: 'agy-model-nowhere', re: /Antigravity 的 agent 檔沒有 model 欄位|那份檔沒有 model 欄位，Antigravity 用對話當時的型號/, level: 'same',
    title: '指定了型號的 agent／指令，在 Antigravity 跟著對話當時的型號',
    effect: '這幾項指定了型號，但帶去 Antigravity 的檔案沒有地方寫型號（agent 檔沒有這個欄位；指令是轉成 skill，skill 檔也沒有），所以跟著對話當時用的型號跑；其他內容照常帶過去。', action: NONE },
  { id: 'agy-agent-tools', re: /在 Antigravity 的 agent 工具清單裡沒有對應|Antigravity 的 agent 只能整支工具開或關|Antigravity 的 agent 只有一份「可用工具」清單/, level: 'differs',
    title: 'agent 的工具限制，有幾條在 Antigravity 表達不了',
    effect: 'Antigravity 的 agent 檔只有一份「可用工具」清單，工具也分得比 Claude 粗（讀檔、改檔、寫檔、跑指令、上網查這幾類）。對得上的看板直接寫進那份清單；對不上的寫在每一項後面：Antigravity 沒有對應的工具沒帶；「只准跑某幾種指令」這種帶範圍的沒帶（整支開會比 Claude 寬，所以不開）；「不准用某個工具」有幾條表達不了，這個 agent 在 Antigravity 仍可能用到。',
    action: '帶範圍的那幾條（例如只准 git 指令）想在 Antigravity 用，把 Claude 那邊改成不帶範圍再同步；其他的不用處理，用這個 agent 時自己留意。' },
  { id: 'agy-hook-post', re: /hook 加的補充說明會接在工具結果後面交給 Antigravity/, level: 'differs',
    title: '工具跑完後的 hook：補充說明接在結果後面，要它停它不會停',
    effect: '這幾條 hook 掛在「工具跑完之後」。在 Claude，hook 可以另外補一段說明給 AI，也可以叫整個對話停下來。Antigravity 的這個時機點只能把工具結果整段換掉，所以看板把 hook 的補充說明接在原本的結果後面交給它；hook 要求整個停下來時，Antigravity 沒有對應的回法，不會停。', action: NONE + '靠這條 hook 叫停的，在 Antigravity 要自己留意。' },
  { id: 'agy-agent-hook', re: /agent 型 hook 在 Antigravity 上不能自己讀檔查證/, level: 'differs',
    title: '會自己查證的 hook（agent 型）：在 Antigravity 只能看事件內容判斷',
    effect: '這種 hook 在 Claude 是交給 AI 判斷，而且 AI 可以自己去讀檔查證。看板請 Antigravity 判斷時，把它那一次執行的工具全部擋掉了（Antigravity 的一次性執行沒有唯讀模式，看板實測它在「計畫」模式照樣寫了檔），所以它只能憑 hook 收到的事件內容判斷，不能讀檔。', action: NONE },
  { id: 'agy-mcp-cwd', re: /^cwd 不帶過去（看板是在開對話時把 MCP 交給 Antigravity/, level: 'differs',
    title: 'MCP 指定的啟動資料夾沒帶過去',
    effect: '這個外接工具在 Claude 指定了要在哪個資料夾啟動。看板是在開對話時把 MCP 交給 Antigravity 的，那個交接格式沒有這一欄，所以它會在對話的資料夾啟動。', action: NONE + '工具在 Antigravity 起不來或找不到檔案時，把設定裡的相對路徑改成完整路徑。' },
  { id: 'agy-native-via-codex', re: /跑過 Codex 的同步它才讀得到那一份/, level: 'differs',
    title: 'Copilot、Gemini 手寫的 skill：看板不替 Antigravity 轉，要靠替 Codex 轉的那一份',
    effect: '這是你直接寫在 Copilot 或 Gemini 的 skill。看板替 Antigravity 同步時不轉另外三家手寫的東西；替 Codex 同步時會把它轉進 .agents/skills，那個位置 Antigravity 也讀，所以這台電腦用看板開過 Codex 對話的話，Antigravity 讀得到那一份。這是照兩邊各自的做法推出來的，沒有用真的 Antigravity 測過。', action: NONE + '要確定 Antigravity 有，就把這個 skill 在 Claude 也寫一份。' },
  { id: 'agy-native-none', re: /看板替 Antigravity 同步時不轉另外三家手寫的/, level: 'lost',
    title: 'Codex、Copilot、Gemini 手寫的 skill／agent／指令：看板沒有替 Antigravity 轉',
    effect: '這是你直接寫在 Codex、Copilot 或 Gemini 的東西。看板會把它們轉給 Claude 和另外兩家，但沒有替 Antigravity 轉。', action: NONE + 'Antigravity 也要用的話，在 Claude 寫一份，看板會帶過去。' },
  { id: 'agy-theme', re: /Antigravity 有自己的 theme 格式/, level: 'lost',
    title: '自訂佈景：Antigravity 有自己的格式，看板沒有轉',
    effect: 'Claude 的自訂佈景是整個介面的配色。Antigravity 有它自己的佈景格式，看板沒有把 Claude 的顏色欄位一個一個對過去，所以沒帶，Antigravity 用它自己的佈景。', action: NONE },
  { id: 'agy-keybindings', re: /Antigravity 的快捷鍵怎麼設定，看板沒有查/, level: 'lost',
    title: '自訂快捷鍵：沒有帶到 Antigravity',
    effect: '你在 Claude 自訂的快捷鍵沒有帶到 Antigravity。Antigravity 能不能自訂、寫在哪裡，看板沒有查，也沒有做轉換。', action: NONE },
  { id: 'agy-statusline', re: /Antigravity 有自己的 statusLine 設定/, level: 'lost',
    title: '自訂狀態列：Antigravity 有這個功能，看板沒有轉',
    effect: 'Antigravity 可以自己設一支指令來畫狀態列，但它傳給那支程式的資料跟 Claude 傳的不一樣，Claude 的狀態列程式直接搬過去讀不到它要的欄位，所以看板沒有帶。', action: NONE + '想在 Antigravity 也有自訂狀態列，要照 Antigravity 傳的資料另外寫一支。' },

  // ---- you have to do something
  { id: 'codex-hook-trust', note: true, re: /第一次要在 \/hooks 信任過才會跑/, level: 'same', todo: true,
    title: 'Codex 的 hook 要你先按一次「信任」',
    effect: 'Codex 規定每一條 hook 都要你本人看過、按信任之後才會跑。沒按之前，帶過去的 hook 一條都不會跑（你在 Claude 靠 hook 擋下的危險指令、收尾檢查，在 Codex 都沒有作用）；hook 的內容改過，也要再按一次。清冊目前不會去查你按了沒（Codex 其實查得到，這個還沒做），所以這一項會一直列著。',
    action: '在終端機開 Codex，打 /hooks，把列出來的項目按信任。按過、之後內容沒變的就不用再按。' },
  { id: 'copilot-folder-trust', note: true, re: /Copilot 自己讀專案 \.mcp\.json，資料夾要先信任/, level: 'same', todo: true,
    title: 'Copilot 要先信任這個資料夾，才會讀專案的 MCP',
    effect: '專案裡的 MCP（外接工具）Copilot 自己會讀，但它只讀你信任過的資料夾；沒信任的資料夾它會整份跳過。',
    action: '把這個資料夾加進 ~/.copilot/config.json 的 trustedFolders。要確認有沒有被跳過：在這個資料夾打 copilot mcp list，被跳過時它會寫出來。信任之後，Copilot 也會自己跑這個專案 .claude/settings 檔裡的 hook，跟看板帶過去的那一份各跑一次；加了之後清冊會列出是哪幾條。' },
  { id: 'copilot-folder-unknown', note: true, re: /Copilot 自己讀專案 \.mcp\.json，只讀它信任的資料夾；讀不到它的信任清單/, level: 'same', todo: true,
    title: '專案的 MCP：不知道 Copilot 信不信任這個資料夾',
    effect: '專案裡的 MCP（外接工具）Copilot 自己會讀，但它只讀你信任過的資料夾。信任清單記在 ~/.copilot/config.json 的 trustedFolders，看板這次讀不懂那個檔，所以不知道這個資料夾算不算。',
    action: '在這個資料夾打 copilot mcp list：專案的 MCP 有列出來就不用處理；被跳過時它會寫出來，這時把這個資料夾加進 ~/.copilot/config.json 的 trustedFolders。' },
  { id: 'copilot-folder-trusted', note: true, re: /Copilot 自己讀專案 \.mcp\.json，這個資料夾它已經信任/, level: 'same',
    title: '專案的 MCP：Copilot 自己會讀',
    effect: '專案裡的 MCP（外接工具）Copilot 自己會讀，但只讀它信任過的資料夾。這個資料夾已經在它的信任清單裡（~/.copilot/config.json 的 trustedFolders），所以讀得到。',
    action: NONE },
  { id: 'copilot-hook-twice', re: /專案 settings 的這條 hook 它自己也會跑：它自己跑一次，看板那一份再跑一次，每次共兩次/, level: 'differs',
    title: '這條 hook 在 Copilot 每次會跑兩次',
    effect: 'Copilot 信任這個資料夾（它在 ~/.copilot/config.json 的 trustedFolders 裡），信任的資料夾它會自己讀專案 .claude/settings 檔裡的 hook。所以這條 hook 每次跑兩次：Copilot 自己跑一次，看板帶過去的那一份再跑一次。腳本如果會寫檔、發通知、記紀錄，這些事會做兩次。Copilot 自己那一次跟在 Claude 不完全一樣（在 Copilot CLI 1.0.129、Windows 實際跑過：它用 PowerShell 跑指令，Claude 用 Git Bash；hook 要加進對話的內容它不採用；送出前的 hook 擋不住送出；讀檔、改檔的 hook 拿到的欄位不一樣），看板那一份才是照 Claude 的方式跑的。',
    action: '多跑一次沒有影響就不用處理。有影響的話二選一：一、把這條 hook 從專案的 .claude/settings 檔搬到你個人的 ~/.claude/settings.json（Copilot 的說明寫它不讀個人的那一份），就只剩看板那一次；搬過去之後它在你每個專案都會跑。二、把這個資料夾從 ~/.copilot/config.json 的 trustedFolders 拿掉，Copilot 就不會自己跑專案的 hook；代價是它也不再讀這個專案的 MCP（外接工具）。' },
  { id: 'copilot-hook-unmeasured', re: /這一種它自己會不會跑，看板沒有量過/, level: 'differs',
    title: '這條 hook 在 Copilot 可能會跑兩次（這一種沒有量過）',
    effect: 'Copilot 信任這個資料夾，信任的資料夾它會自己讀專案 .claude/settings 檔裡的 hook。常見的六種（對話開始、送出前、用工具前後、一輪結束、對話結束）量過，它自己都會跑；這一條是其他種類或不是指令型，它自己會不會跑沒有量過。會跑的話，就跟看板帶過去的那一份各跑一次。',
    action: '要確認的話，在這個專案開 Copilot 做一次會觸發它的事，看這條 hook 跑了幾次。跑兩次又有影響時，把它搬到你個人的 ~/.claude/settings.json（Copilot 的說明寫它不讀個人的那一份）。' },
  { id: 'copilot-hook-unknown', re: /讀不到 Copilot 的信任清單/, level: 'differs',
    title: '這條 hook 在 Copilot 可能會跑兩次（讀不到它的信任清單）',
    effect: 'Copilot 只在它信任過的資料夾自己跑專案 .claude/settings 檔裡的 hook。信任清單記在 ~/.copilot/config.json 的 trustedFolders，看板這次讀不懂那個檔，所以不知道這個資料夾算不算。信任的話，這條 hook 每次跑兩次：Copilot 自己一次，看板帶過去的那一份一次。',
    action: '打開 ~/.copilot/config.json 看 trustedFolders 裡有沒有這個資料夾（或它的上層）。沒有就不用處理。有、多跑一次又有影響時，把這條 hook 搬到你個人的 ~/.claude/settings.json，或把這個資料夾從 trustedFolders 拿掉。' },
  { id: 'copilot-hook-unwritten', note: true, re: /它自己那一次照樣會跑；看板那一份沒有寫進去/, level: 'differs',
    title: '這條 hook 看板沒有帶，但 Copilot 自己照樣會跑',
    effect: 'Copilot 信任這個資料夾，會自己讀專案 .claude/settings 檔裡的 hook，所以這一條它照樣會跑一次。少掉的是看板帶過去的那一份；Copilot 自己那一次跟在 Claude 不完全一樣（在 Windows 它用 PowerShell 跑指令，hook 要加進對話的內容它不採用，讀檔、改檔的 hook 拿到的欄位不一樣）。',
    action: NONE },
  { id: 'oauth', re: /OAuth 登入是物理限制/, level: 'lost', todo: true,
    title: '要登入的 MCP：到那家要重新登入一次',
    effect: '這些外接工具在 Claude 是你登入過的。登入憑證看板不會讀、也不會轉交給別家，所以設定帶得過去，但還連不上。',
    action: '換到那家之後，第一次用到這個工具時照它的指示重新登入授權。' },
  { id: 'skill-budget', re: /個 skill 的描述估計約/, level: 'differs',
    title: 'skill 的說明總量，估計超過 Codex 留的空間',
    effect: 'Codex 只留固定的空間放「有哪些 skill、各自什麼時候用」的說明。看板估算你的 skill 說明加起來超過這個空間，超過時 Codex 可能縮短說明，判斷不出什麼時候該用哪一個。這是估算出來的數字，不是在 Codex 裡實際量到的。',
    action: NONE + '發現 Codex 該用某個 skill 卻沒用時，直接點名叫它；常發生再停用用不到的 skill 或 plugin。' },
  { id: 'userconfig-empty', re: /還沒填也沒有預設值/, level: 'differs', todo: true,
    title: 'plugin 有設定你還沒填',
    effect: '這個 plugin 有一格要你填的設定是空的，用到它的工具在那家可能起不來（在 Claude 也一樣）。',
    action: '在 Claude 的 plugin 設定裡把這一格填好，再同步。' },
  { id: 'userconfig-secret', re: /敏感值存在系統憑證庫|是敏感值（存在系統憑證庫|是敏感值或還沒填|敏感值看板不讀/, level: 'lost', todo: true,
    title: '密碼類的設定：到那家要自己再填一次',
    effect: '這類設定（金鑰、密碼）存在系統的憑證庫裡，看板不讀也不轉交。用到它的工具在那家可能起不來。',
    action: '換到那家之後，在那家自己的設定裡把這個值再填一次。' },
  { id: 'file-broken', re: /這個檔案讀不懂（JSON 壞掉|mcpServers 不是物件|設定讀不懂|檔讀不懂|settings\.json 讀不懂/, level: 'lost', todo: true,
    title: '設定檔壞了，裡面的東西這次沒帶',
    effect: '這個檔案的格式有錯、讀不出來，所以裡面的東西這次都沒帶過去（原檔沒有動，之前帶過去的也沒刪）。',
    action: '把這個檔案的格式修好，再同步一次。' },
  { id: 'bin-noexec', re: /沒有執行權限/, level: 'differs', todo: true,
    title: '執行檔沒有執行權限',
    effect: '這個檔案沒有被標成可執行，帶過去也跑不了。',
    action: '給它執行權限（chmod +x），再同步。' },
  { id: 'skill-link-version', re: /是連結，指到 plugin 的原始碼/, level: 'differs',
    title: '連結型的 skill：帶過去的是已安裝的那一版，不是連結指到的這一份',
    effect: '這個 skill 是一個連結，指到某個 plugin 的原始碼資料夾（通常是你正在改的那一份）。同步不跟連結，帶過去的是這個 plugin 已安裝的版本；兩份內容不一樣，所以你還沒發布的修改，那家看不到。',
    action: NONE + '要那家用到最新的內容：把修改發布、更新 plugin 之後再同步。' },
  { id: 'skill-link', re: /是連結，同步不跟連結/, level: 'lost', todo: true,
    title: '用連結掛進來的 skill 沒帶過去',
    effect: '這個 skill 在 skills 資料夾裡只是一個連結，指到別的地方。同步不會跟著連結去複製，所以那家沒有它。',
    action: '把連結換成真的資料夾（複製一份進來），或把它所屬的 plugin 裝到這個專案。' },
  { id: 'channel-off', re: /Claude channel 是逐次啟用的/, level: 'lost', todo: true,
    title: '推播頻道（channel）沒有設成常駐，看板不代跑',
    effect: '這個推播來源在 Claude 是每次開的時候才指定的，看板不會自己替你開，所以那家收不到它的推播。',
    action: '想讓它在別家也收得到：在 settings.json 開 channelsEnabled，或把它列進 allowedChannelPlugins。' },
  // (2026-12-28: the MCP server of a channel the board runs is registered with no provider - lib/portability.js
  // mcpSources withoutChannels. Its MCP row used to read as carried.)
  { id: 'channel-server', re: /是 channel「[^」]*」的 server：看板自己跑一份來收推播/, level: 'lost',
    title: '推播頻道（channel）自己的 MCP：看板跑一份來收推播，沒有再交給那家',
    effect: '這個 MCP 是某個推播頻道用來收推播的程式。看板已經自己跑一份，推播才進得來；再交給那家會同時跑兩份、互相搶。所以看板開的那家對話收得到它的推播，但用不到它提供的工具（例如從對話回覆那個頻道）。', action: NONE },

  // ---- memory (2026-12-24). Codex and Copilot open the notes themselves (index in the mirror, notes in a folder of the
  // project - measured with real conversations); what is left here is the inline way: Gemini, and a project whose
  // .agents/claude-memory cannot be had. The 24 KB is the board's own figure, not any provider's limit.
  { id: 'memory-unlisted', re: /這一則沒列在索引裡，對面不會知道要去讀/, level: 'differs', todo: true,
    title: '記憶的索引太長，後面幾則那家不知道要讀',
    effect: '這幾則記憶的全文有放到那家讀得到的資料夾，但那家是靠索引（MEMORY.md）知道有哪些記憶的；索引太長、看板寫進說明檔時被截掉了後面，這幾則剛好沒列到。',
    action: '把 MEMORY.md 整理短一點（過時的刪掉、相近的合併），再同步一次。' },
  { id: 'memory-index-cut', re: /索引（MEMORY\.md）超過看板在說明檔留的 \d+ KB/, level: 'differs', todo: true,
    title: '記憶的索引太長，只寫進去前面一段',
    effect: '索引（MEMORY.md）是那家每次對話都會讀的部分，看板留給它的空間是 24 KB（看板自己訂的，免得把你的規則擠出說明檔）。超過的那幾行沒有寫進去，那幾行指到的記憶那家就不知道要讀。',
    action: '把 MEMORY.md 整理短一點（過時的刪掉、相近的合併），再同步一次。' },
  { id: 'memory-unreadable', re: /這份 memory 讀不到或超過 2 MB/, level: 'lost',
    title: '讀不到或太大的記憶檔', effect: '這幾個記憶檔看板讀不到，或單一檔超過 2 MB，沒有複製過去。', action: NONE + '檔案太大的話把它拆開。' },
  { id: 'memory-out', re: /說明檔留給 memory 的空間只有 \d+ KB，放不下這一份/, level: 'lost',
    title: '這一家還用舊做法帶記憶，放不下的沒帶過去',
    effect: 'Codex 與 Copilot 已經改成跟 Claude 一樣：索引每次都讀，各篇放在專案的 .agents/claude-memory/ 資料夾，用到才打開，存再多也沒關係。會出現在這裡的是還用舊做法的情況：Gemini（它的讀檔工具不讀被 git 排除的檔，而這台電腦沒登入 Gemini，換別的放法沒辦法實測，所以沒有改），或這個專案的 .agents/claude-memory 沒辦法安全地放（原因寫在該項後面）。舊做法是把記憶整段抄進說明檔，空間是看板自己訂的 24 KB：先放索引，再照檔名放到滿，其餘沒有帶過去。',
    action: '這一家也要記得某件事：把重點直接寫進 MEMORY.md 索引那一行（索引最先放）。沒放進去的，在這一家就是沒有。' },
  { id: 'memory-cut', re: /這一份只放得下前面一段，後面省略/, level: 'differs',
    title: '記憶只帶過去前面一段',
    effect: '這一家還用舊做法（把記憶抄進說明檔，空間是看板自己訂的 24 KB），這一份比剩下的空間大，只放得下前面一段。', action: NONE + '把它拆短，或把最重要的移到最前面。' },
  { id: 'memory-empty', re: /這份 memory 是空的/, level: 'na',
    title: '空的記憶檔', effect: '這幾個記憶檔裡沒有內容，沒有東西要帶。', action: NONE },

  // ---- not brought, nothing lost
  { id: 'mcp-rejected-row', re: /disabledMcpjsonServers 裡（你拒絕過），不轉過去復活/, level: 'na',
    title: '你在 Claude 拒絕過的專案 MCP',
    effect: '這個外接工具你在 Claude 按過拒絕。看板不會把它帶到那家讓它活過來。', action: NONE + '想帶過去就先在 Claude 把它重新允許。' },
  { id: 'plugin-on-here', re: /這個 plugin 在個人設定是關的、這個專案的設定又把它打開/, level: 'differs',
    title: 'plugin 在個人設定關掉、這個專案又打開：只帶了它的 MCP 和零件',
    effect: '這個 plugin 你在個人設定是關的，這個專案的設定又把它打開，所以在 Claude 的這個專案裡它是整個開著的。看板目前只把它的 MCP 和零件（LSP、bin、monitors、channels）當成這個專案的帶過去；它的 skills、agents、指令和 hooks 沒有帶。',
    action: '要讓它的 skills、agents、指令和 hooks 也帶過去：在個人設定把這個 plugin 打開，或把它直接裝在這個專案。' },
  { id: 'plugin-off', re: /這個 plugin 在 Claude 是關閉的/, level: 'na',
    title: '你在 Claude 關掉的 plugin',
    effect: '你關掉的東西不會帶過去，免得在那家反而跑起來。', action: NONE + '想帶過去就先在 Claude 把它打開。' },
  { id: 'plugin-elsewhere', re: /裝在別的專案（/, level: 'na',
    title: '裝在別的專案的 plugin',
    effect: '這些 plugin 是裝給別的資料夾用的，跟現在看的這個專案無關。到那個專案開對話時，才會跟著那個專案帶過去。', action: NONE },
  { id: 'plugin-oldver', re: /不是目前用的版本，不轉/, level: 'na',
    title: 'plugin 留在電腦裡的舊版本',
    effect: '同一個 plugin 的舊版本還留在電腦裡，帶過去的是目前在用的那一版。', action: NONE },
  { id: 'settings-app', re: APP_ONLY_RE, level: 'na',
    title: 'Claude 程式自己的開關（外觀、更新、登入方式、提示視窗、commit 署名）',
    effect: '這幾項是管 Claude 這個程式本身的（佈景、自動更新、怎麼登入、要不要跳提示、commit 要不要署名）。別家有它自己的一套，沒有東西可以帶。', action: NONE },
  { id: 'env-path', re: /^env 的 PATH：看板開對話時程序用的是看板自己的 PATH/, level: 'differs',
    title: '設定裡的 PATH：看板開對話時用的是自己的',
    effect: '你在 Claude 個人設定的 env 裡有 PATH。看板開對話時，程序用的是看板自己的 PATH（前面再加上 plugin 的 bin），不是這個值：設定裡的 PATH 是寫給 Claude 的殼層用的，直接套上去可能連程式本身都起不來。Codex 和 Gemini 另外有一份寫進它們自己的設定檔（config.toml、.gemini/.env），那一份它們怎麼用看板沒有測過；Copilot 和 Antigravity 沒有寫。',
    action: NONE + '需要特定的 PATH 時，自己在終端機或那家的設定裡設。' },
  { id: 'env-board', re: /不帶過去（SESSION_BOARD_ 開頭的是看板自己的開關/, level: 'na', partial: true,
    title: '看板自己用的環境變數',
    effect: 'SESSION_BOARD_ 開頭的環境變數是看板自己的開關，不是給別家程式的設定，所以不帶。其他環境變數照常帶過去。', action: NONE },
  { id: 'env-own', re: /不帶過去（Claude\/Anthropic 自己的變數/, level: 'na', partial: true,
    title: 'Claude 自己用的環境變數',
    effect: '這幾個環境變數是寫給 Claude 程式看的，別家不認得，所以不帶。其他環境變數照常帶過去。', action: NONE },
  { id: 'mcp-disabled', re: /Claude 那邊是停用的，不轉|在 Claude 是停用的，不代跑/, level: 'na',
    title: '你在 Claude 停用的 MCP／推播頻道',
    effect: '你停用的東西不會帶過去，免得在那家反而跑起來。', action: NONE + '想帶過去就先在 Claude 啟用它。' },
  { id: 'style-unused', re: /不是目前選用的 outputStyle/, level: 'na',
    title: '沒在用的輸出風格',
    effect: '只有你目前選用的那一份輸出風格會帶過去；沒選的不帶。', action: NONE + '選了它之後就會帶。' },
  { id: 'skill-file', re: /是檔案，不是 skill/, level: 'na',
    title: 'skills 資料夾裡不是 skill 的檔案',
    effect: '這是放在 skills 資料夾裡的一般檔案（例如工具自己的設定檔），不是 skill，沒有東西要帶。', action: NONE },
  { id: 'skill-link-dup', re: /是連結，(?:指向的本體|內容相同的 skill)/, level: 'na',
    title: '連結型的 skill：本體已經另外帶過去',
    effect: '這個 skill 在 skills 資料夾裡只是一個連結，它的本體（或內容一模一樣的那一份）已經帶過去了，不用再帶一次。', action: NONE },
  { id: 'memory-off', re: /autoMemoryEnabled 是 false/, level: 'na',
    title: '你關掉的自動記憶',
    effect: '你在 Claude 關掉了自動記憶，Claude 自己也不讀寫它，沒有東西可帶。', action: NONE },
  { id: 'foreign-handwritten', re: /看板不自動轉到其他家/, level: 'na',
    title: '不是在 Claude 寫的 hook／MCP：只留在原本寫的地方',
    effect: '這是你直接寫在另一家設定裡的 hook 或 MCP。它們會執行指令、可能帶著金鑰，各家的意思又不一樣，看板不會自動搬來搬去，留在原本寫的地方照常用。', action: NONE + '這裡也要用的話，在這裡自己再寫一份。' },
  { id: 'not-seen-here', re: /還沒在這家(?:發生|看過)/, level: 'na', note: true,
    title: '', effect: '', action: '' },   // a per-provider filler note on rows about another provider: never listed

  // ---- crosses, done another way (nothing lost)
  { id: 'renamed', re: /^轉過去叫「/, level: 'same',
    title: '到那家換了名字',
    effect: '功能一樣，只是在那家的名字不同：放在子資料夾裡的會把最外層資料夾名接在前面（名字太長時，中間的資料夾改成後面一小段代碼），跟別人同名的會改名、兩份都留著。新名字寫在每一項後面。', action: NONE + '在那家要點名叫它時，用新名字。' },
  { id: 'model-mapped', re: /^model「.*」對映成 /, level: 'same',
    title: '指定的 Claude 型號，換成那家的對應型號',
    effect: '設定裡寫的 opus／sonnet／haiku 是 Claude 自己的型號代稱，別家不用這個寫法，所以換成那家對應等級的型號（對映表在這一頁最下面）。換到別家本來就是換成那家的模型，這裡只是把「用哪一級」照樣帶過去。', action: NONE + '想換成別的型號，改下面的「模型對映」。' },
  { id: 'model-copilot-own', re: /Copilot 有自己的 model 設定/, level: 'same',
    title: '你設的預設型號沒有寫進 Copilot',
    effect: 'Copilot 有自己的型號設定（設定檔的 model、啟動時的 --model、對話裡的 /model）。看板沒有替你把 Claude 的預設型號寫進去，Copilot 照它目前選的型號跑；agent 與指令檔裡指定的型號有照對映帶過去。',
    action: '想固定型號，就在 Copilot 對話裡打 /model 選一次。' },
  { id: 'model-unpinned', re: /不釘過去（用 |對映的模型釘不上去|Copilot 判斷時不釘 model/, level: 'same',
    title: '指定了型號的，改用那家的預設型號',
    effect: '這幾項指定了型號，但那家這個位置沒有地方寫型號（或型號看板不認得、你把對映清空了），所以用那家的預設型號跑；其他內容照常帶過去。', action: NONE },
  { id: 'manual-only-codex', re: /disable-model-invocation 寫成 agents\/openai\.yaml/, level: 'same',
    title: '「只有你叫才跑」的限制：Codex 有帶過去',
    effect: '這幾項在 Claude 設成只有你打指令才會跑。Codex 有對應的開關，已經照樣設好，不會自己跑起來。', action: NONE },
  { id: 'plugin-split', re: /plugin 是拆開來帶的：/, level: 'same',
    title: 'plugin 拆開來帶',
    effect: 'plugin 裡面的 skill、agent、指令、hook、MCP 是一個一個帶過去的，功能都在。別家其實也有 plugin：Codex 與 Copilot 還能直接安裝 Claude 格式的 plugin（它們的官方原始碼與說明都有寫），Gemini 有它自己的 extension。看板目前還是用拆開帶的做法；要不要改用那家原生安裝，還沒決定。', action: NONE,
    by: { antigravity: { effect: 'plugin 裡面的 skill、agent、指令、hook、MCP 是一個一個帶過去的，功能都在。Antigravity 也有自己的 plugin 資料夾；看板只在裡面放一個自己的，用來裝轉過去的 agent 與 hook，沒有把你的 Claude plugin 整包裝成 Antigravity 的 plugin。' } } },
  { id: 'enabled-plugins', re: /啟用清單不帶過去/, level: 'same',
    title: 'plugin 的開關清單不用帶',
    effect: 'plugin 是拆開來帶的，所以「哪些 plugin 開著」這張清單不用另外帶：開著的 plugin 內容照常帶過去，關掉的不帶，效果一樣。', action: NONE },
  { id: 'snapshot-pending', re: /scripts 快照尚未做/, level: 'same',
    title: 'plugin 的程式檔還沒複製一份備用',
    effect: '看板會把 plugin 的程式檔複製一份，這樣原本的 plugin 被刪掉或改名，帶過去的東西照樣能跑。這幾個還沒複製，目前直接用原本的檔案。', action: NONE + '下次用那家開對話時，看板會自己補做。' },
  { id: 'snapshot-over', re: /超過 scripts 快照上限|快照不跟連結/, level: 'differs',
    title: 'plugin 太大或含連結，程式檔沒辦法複製一份備用',
    effect: '帶過去的 hook／skill 直接用原本 plugin 裡的檔案。之後把這個 plugin 刪掉或改名，帶過去的東西就會失效。', action: NONE + '只要別刪掉或搬走這個 plugin 就沒事。' },
  { id: 'mcp-above', re: /^定義在上層資料夾的 \.mcp\.json/, level: 'lost',
    title: '上層資料夾定義的 MCP：看板沒有轉',
    effect: 'Claude 在這個專案會從專案資料夾一路往上，讀每一層資料夾的 .mcp.json（實測 Claude Code 2.1.355）。看板只轉專案資料夾自己那一份，上層定義的這個外接工具沒有帶過去。', action: '那家也要用的話：把它複製到這個專案資料夾自己的 .mcp.json，再重新整理。' },
  { id: 'mcp-above-unreadable', re: /^上層資料夾的 \.mcp\.json 讀不懂/, level: 'lost',
    title: '上層資料夾的 .mcp.json 讀不懂',
    effect: '這個專案上層的資料夾裡有一份 .mcp.json，格式壞了。Claude 在這個專案也會讀上層的 .mcp.json；這一份看板沒有轉。', action: '用得到就把那個檔修好再重新整理；用不到就不用管。' },
  { id: 'mcp-rejected-noproject', re: /^disabledMcpjsonServers：沒有選專案/, level: 'na',
    title: '拒絕清單只管專案的 MCP，現在沒有選專案',
    effect: '這份清單記的是你在專案裡拒絕過的外接工具。現在沒有選專案，所以沒有東西要帶；選了專案之後，這裡會照那個專案重新列。', action: NONE },
  { id: 'mcp-rejected-unreadable', re: /^disabledMcpjsonServers：這個專案的 \.mcp\.json 讀不懂/, level: 'na',
    title: '專案的 .mcp.json 讀不懂，看不出拒絕清單擋到哪些',
    effect: '這個專案的 .mcp.json 格式壞了，看板讀不出裡面有哪些外接工具，所以看不出這一層的拒絕清單擋到哪些。專案的 MCP 這次都不會轉。', action: '把 .mcp.json 修好之後重新整理，這裡會重新列。' },
  { id: 'mcp-rejected-none', re: /^disabledMcpjsonServers：這一層的清單裡沒有這個專案/, level: 'na',
    title: '這一層的拒絕清單沒有擋到這個專案的 MCP',
    effect: '這一層設定的拒絕清單是空的，或裡面的名字不在這個專案的 .mcp.json 裡，所以這一層沒有擋到這個專案的外接工具，沒有東西要帶。別層設定有拒絕到的話，會另外列一項。', action: NONE },
  { id: 'mcp-rejected', re: /^settings 的 disabledMcpjsonServers 看板沒有轉過去/, level: 'same',
    title: '你拒絕過的專案 MCP 不會帶過去',
    effect: '專案裡你在 Claude 拒絕過的 MCP（外接工具），看板不會帶到那家讓它活過來，效果是一樣的。（那家有自己的停用寫法，看板沒有另外寫進去，因為被拒絕的本來就沒帶。）', action: NONE,
    by: { antigravity: { effect: '專案裡你在 Claude 拒絕過的 MCP（外接工具），看板不會交給 Antigravity 讓它活過來，效果是一樣的。' } } },
  { id: 'status-message', re: /^statusMessage（執行中顯示的字）/, level: 'same',
    title: 'hook 執行時顯示的那行字不會顯示',
    effect: 'hook 照常跑，只是它在 Claude 執行時會顯示的那一行提示字，在別家看不到。（Codex 的 hook 其實有同樣的欄位，看板目前沒有帶過去。）', action: NONE,
    by: { antigravity: { effect: 'hook 照常跑，只是它在 Claude 執行時會顯示的那一行提示字，在 Antigravity 看不到。（Antigravity 的 hook 有沒有同樣的欄位，看板沒有查。）' } } },
  { id: 'mcp-secret-env', re: /的值不原文寫進 settings\.json，改放/, level: 'same',
    title: 'MCP 的金鑰改放在另一個受保護的檔案',
    effect: '金鑰不會原文寫進 Gemini 的設定檔，改放在只有你讀得到的 .env 檔，設定檔裡用變數名稱引用它。功能一樣。', action: NONE },

  // ---- crosses, behaves differently
  { id: 'allowed-tools', re: /^allowed-tools (?:限制)?不帶過去/, level: 'differs',
    title: '「這幾個工具不用再問」的預先核准沒帶過去',
    effect: '這幾項在 Claude 寫了 allowed-tools：用到清單裡的工具時不用再問你（清單以外的工具照樣能用，只是照一般的授權）。這個預先核准看板沒有帶到那家，那家用到工具時照它自己的授權設定問你。不是工具變多，是可能多問幾次。（Copilot 的 skill 與指令有同名欄位，看板沒有確認帶過去的那一份在 Copilot 會不會照著預先核准。）', action: NONE,
    by: { antigravity: { effect: '這幾項在 Claude 寫了 allowed-tools：用到清單裡的工具時不用再問你（清單以外的工具照樣能用，只是照一般的授權）。這個預先核准看板沒有帶到 Antigravity，Antigravity 用到工具時照它自己的授權設定問你。不是工具變多，是可能多問幾次。' } } },
  { id: 'manual-only-lost', re: /disable-model-invocation 在這家沒有對應/, level: 'differs',
    title: '「只有你叫才跑」的限制沒帶過去',
    effect: '這幾項在 Claude 設成只有你打指令才會跑，在這一家可能自己判斷要用就跑起來。Gemini 沒有對應的開關。Copilot 自己認這個設定：skill 是整份複製過去的，設定還在；但指令（command）是看板改寫成 Copilot 的格式，改寫時沒有帶這個設定，所以指令在 Copilot 會出現在這裡。（Codex 有對應的寫法，看板已經轉。）', action: NONE + '介意的話，這幾項在這一家用的時候自己留意。' },
  { id: 'paths-always', re: /^paths 條件沒有跟著帶/, level: 'differs',
    title: '「只在特定資料夾才生效」的規則，變成永遠生效',
    effect: '這幾份規則在 Claude 只有碰到指定路徑的檔案時才會讀。看板是把規則整段併進那家的說明檔，條件沒有跟著帶，所以每次對話都會讀到。各家其實有自己的做法（Copilot 會自己讀專案的 .claude/rules 並認 paths 條件；Codex、Gemini 可以在子資料夾放各自的說明檔），看板目前沒有用。', action: NONE },
  { id: 'perm-allow', re: /^permissions\.allow（/, level: 'differs',
    title: '你預先核准過的指令清單沒帶過去',
    effect: '你在 Claude 設過「這些指令不用問我」。這張清單不會帶到別家，所以那家第一次用到時會照它自己的規則再問你一次；只會多問，不會比 Claude 寬鬆。', action: NONE + '那家問的時候照它的選項核准就好。' },
  { id: 'perm-mode', re: /^defaultMode「/, level: 'differs',
    title: '授權模式用那家自己的',
    effect: '你在 Claude 選的授權模式（例如自動）不會套到別家。每一家照它自己設定檔裡的授權方式問你。', action: NONE + '想改某一家多常問你，到那家自己的設定改。' },
  { id: 'perm-other', re: /^permissions\.\S+ 看板沒有轉過去|^permissionMode「/, level: 'differs',
    title: '其他授權設定沒帶過去',
    effect: '這幾項授權設定看板沒有轉成那家的設定，那家照它自己的預設。那家有沒有對應的寫法要看是哪一項（例如「多開放幾個資料夾」三家各有自己的設定），看板沒有逐項轉。', action: NONE,
    by: { antigravity: { effect: '這幾項授權設定看板沒有轉成 Antigravity 的設定，Antigravity 照它自己的預設。Antigravity 有沒有對應的寫法，看板沒有逐項查。' } } },
  { id: 'async-hook', re: /^async hook 轉過去在背景跑/, level: 'differs',
    title: '背景執行的 hook：結果不會回到對話裡',
    effect: '這幾條 hook 在別家一樣會在背景跑，但它跑出來的結果沒辦法擋下動作，也不會補進對話。', action: NONE },
  { id: 'gemini-bang', re: /在 Gemini 不會先跑/, level: 'differs',
    title: '指令裡「先跑一段指令再開始」的寫法，Gemini 不會先跑',
    effect: '這幾個指令在 Claude 會先執行一小段指令、把結果帶進去。Gemini 的指令檔有它自己的寫法可以做到同樣的事，但看板沒有把 Claude 的寫法轉過去，所以 Gemini 不會先跑，它看到的是那段指令的原文。', action: NONE + '在 Gemini 用到時，請它自己先跑那段指令。' },
  { id: 'cmd-context', re: /看板沒有轉成那家的寫法，轉過去在主對話跑/, level: 'differs',
    title: '原本在分身裡跑的指令，改在主對話裡跑',
    effect: '這幾個指令在 Claude 會另外開一個分身（或指定的 agent）去做，不佔主對話的空間。看板沒有把這個寫法轉成那家的（Copilot 的 skill 欄位表裡沒有這兩欄；Codex、Gemini 看板沒有逐一查），改成直接在主對話裡做，內文有加一句提醒。', action: NONE,
    by: { antigravity: { effect: '這幾個指令在 Claude 會另外開一個分身（或指定的 agent）去做，不佔主對話的空間。指令帶去 Antigravity 是轉成一份 skill；Antigravity 的 skill 有沒有「在分身裡跑」的寫法，看板沒有查，也沒有轉，改成直接在主對話裡做，內文有加一句提醒。' } } },
  { id: 'agent-skills', re: /^預載 skills 改成內文一句提醒/, level: 'differs',
    title: 'agent 預先載入的 skill，改成提醒它自己去載',
    effect: '這個 agent 在 Claude 一開始就會帶著指定的 skill。看板改成在它的說明裡寫一句「先載入某某 skill」，靠它自己照做。（Codex、Gemini 的 agent 沒有預載 skill 的欄位；Copilot 的自訂 agent 有 skills 欄位，看板沒有用。）', action: NONE,
    by: { antigravity: { effect: '這個 agent 在 Claude 一開始就會帶著指定的 skill。看板改成在它的說明裡寫一句「先載入某某 skill」，靠它自己照做。（Antigravity 的 agent 檔有沒有預載 skill 的欄位，看板沒有查。）' } } },
  { id: 'agent-main', re: /「plugin 指定主 agent」這個設定看板沒有轉/, level: 'differs',
    title: 'plugin 指定的主 agent 不會自動當主角',
    effect: '這個 plugin 在 Claude 會讓某個 agent 當主對話的主角。這個設定看板沒有轉成那家的；那個 agent 本身有帶過去，要用時自己點名派它。', action: NONE },
  { id: 'env-copilot', re: /^Copilot 的設定檔有 env 欄位/, level: 'differs',
    title: '環境變數：在終端機自己開的 Copilot 沒有',
    effect: '你設的環境變數，看板開的 Copilot 對話有帶。Copilot 的設定檔其實有 env 欄位可以放，但看板沒有寫進去，所以你在終端機自己開的 Copilot 沒有。', action: NONE + '在終端機用 Copilot 又需要這些變數時，自己加到 Copilot 設定檔的 env 欄位，或在終端機先設好。' },
  { id: 'mcp-env-literal', re: /變數引用 (?:Codex|Copilot|Gemini) 不會展開/, level: 'differs',
    title: 'MCP 設定裡夾在字串中間的變數，那家不會代換',
    effect: '這個外接工具的設定裡，有一個值是「一段字裡面夾著 $變數」的寫法。Claude 會換成實際的值，那家不會，它拿到的是字面上的那串字，工具可能因此連不上。（Gemini 自己會代換，不會出現在這裡。Copilot 的官方文件寫明會代換環境變數與標頭；指令、參數、網址在逐欄說明裡沒有寫（另一頁有一句概括的「設定值支援環境變數展開」），看板保守當作不會。Codex 都不代換，但「整個值就是一個同名變數」的環境變數，看板會改用 Codex「從環境變數讀」的方式帶過去。）',
    action: 'Codex：把那個環境變數改成「整個值就是一個同名的變數」（例如 API_KEY 的值寫 ${API_KEY}，需要的前後綴放進變數本身），再同步。寫在指令、參數、網址裡的，改成由環境變數傳進去。不要為了這個把金鑰明文寫進設定檔。', todo: true },
  { id: 'mcp-var-rename', re: /env_vars 只能用原名轉送/, level: 'differs', todo: true,
    title: 'MCP 的環境變數引用了別的名字，Codex 轉交不了',
    effect: '這個外接工具有一個環境變數，值是引用另一個名字的變數。Codex 只能把變數照原名轉交、不能改名，所以這個變數沒有帶過去，工具可能起不來。',
    action: '在環境裡直接設那個名字的變數，或把 Claude 那邊的引用改成同一個名字（寫法在每一項後面），再同步。' },
  { id: 'mcp-field', re: /^欄位 .+ 看板沒有轉，不帶過去|^timeout 不帶過去|headersHelper 沒有意義|userConfig 值不代入指令字串/, level: 'differs',
    title: 'MCP 設定裡有幾個欄位沒帶過去',
    effect: '這個外接工具本身有帶過去，但設定裡有幾個欄位看板沒有轉（那家沒有同樣的欄位，或有但意思、單位不同，例如逾時在 Codex 分成「啟動」和「每次呼叫」兩個），沒有帶。', action: NONE + '工具在那家連不上時，再看是不是少了這幾個欄位。',
    by: { antigravity: { effect: '這個外接工具本身有帶過去，但設定裡有幾個欄位沒有帶：看板是在開對話時把 MCP 交給 Antigravity 的，那個交接格式沒有這幾欄（例如逾時），或是看板不認得的欄位。' } } },
  { id: 'codex-budget-config', re: /config\.toml.*(?:預算|max_context_tokens|skill 清單關掉)|^預算還沒寫入/, level: 'differs',
    title: 'Codex 設定檔裡「留多少空間給 skill 說明」，看板沒辦法替你調大',
    effect: 'Codex 的設定檔（config.toml）決定留多少空間放 skill 的說明，看板平常會替你調大。這幾種情況它不動（那一行是你手寫的、檔案讀不懂、檔案是連結，或還沒同步過），所以 skill 的說明可能被 Codex 縮短。這是照設定推算的，不是在 Codex 裡實際量到的。',
    action: '想調大：照每一項後面寫的改 config.toml。沒發現 Codex 漏用 skill 就不用管。' },
  { id: 'import-skipped', re: /^@import /, level: 'differs',
    title: '說明檔裡用 @import 接進來的檔案，有幾個沒有接過去',
    effect: 'CLAUDE.md 可以用 @import 把別的檔案的內容接進來。帶到那家時看板會把內容抄進那家的說明檔；這幾個沒有抄（檔案不存在、在專案和家目錄以外、看起來是憑證檔、層數太深或繞圈），那家的說明檔缺這幾段。',
    action: '檔案不存在的，把路徑改對或拿掉那一行，再同步；其餘是為了安全才不抄，不用處理。' },
  { id: 'plugin-data', re: /找不到這個 plugin 的資料目錄|分不出就不猜/, level: 'differs',
    title: 'plugin 自己存資料的資料夾，沒有接到那家',
    effect: 'plugin 會把自己的資料存在一個固定的資料夾。看板找不到這個 plugin 的資料夾，或分不出是哪一個 plugin 的，所以沒有接過去；用到它的 hook／MCP 在那家可能找不到資料。',
    action: '在 Claude 用過這個 plugin、資料夾建出來之後再同步一次。' },
  { id: 'unknown-tool', re: /出現過不認得的工具名/, level: 'differs',
    title: '那家有看板還不認得的工具',
    effect: '那家用過幾個看板對不上 Claude 工具名稱的工具。針對特定工具寫的 hook，碰到這幾個工具可能不會觸發。', action: NONE },
  { id: 'transcript-fail', re: /的 transcript 翻不出 Claude 格式/, level: 'differs',
    title: '會讀對話紀錄的 hook：有幾次拿到的是那家的原始格式',
    effect: '有些 hook 會去讀對話紀錄。看板會先把那家的紀錄翻成 Claude 的格式給它，這幾次沒翻成功，hook 當時讀到的是那家的原始格式，可能讀不懂。', action: NONE },
  { id: 'dest-handwritten', re: /目的地已有手寫的同名/, level: 'differs',
    title: '那家已經有你自己寫的同名版本',
    effect: '看板不會蓋掉你直接寫在那家的東西，所以那家用的是你手寫的那一份，不是 Claude 這一份。', action: NONE + '想改用 Claude 這一份，把那家的同名檔刪掉再同步。' },
  { id: 'workflow', re: /^轉成 skill 帶著腳本/, level: 'differs',
    title: '工作流程腳本：改成照著腳本一步一步做',
    effect: 'Claude 有專門跑工作流程腳本的環境，它的腳本格式別家不能直接跑（Copilot 有自己的 dynamic workflows，還在實驗階段、格式不同，看板沒有轉成那個；Codex、Gemini 看板沒有查到同類功能）。帶過去的是一份 skill 加上原本的腳本，那家會照著腳本的步驟自己一步一步做，不保證跟 Claude 跑出來一樣。', action: NONE,
    by: { antigravity: { effect: 'Claude 有專門跑工作流程腳本的環境，腳本是照 Claude 的格式寫的（Antigravity 有沒有同類的功能，看板沒有查）。帶過去的是一份 skill 加上原本的腳本，Antigravity 會照著腳本的步驟自己一步一步做，不保證跟 Claude 跑出來一樣。' } } },
  { id: 'monitor-cond', re: /看板代行只跑常駐型/, level: 'lost',
    title: '有條件才啟動的監看程式，看板不代跑',
    effect: '監看程式（monitor）看板沒有轉成那家原生的功能。常駐型的看板會代跑，這幾個是有條件才啟動的，看板不代跑。', action: NONE },
  { id: 'theme-partial', re: /個顏色欄位沒有對應/, level: 'differs',
    title: '佈景的部分顏色帶不過去',
    effect: '這份佈景轉成了 Gemini 的格式，但有幾個顏色欄位 Gemini 沒有，那幾個顏色用它的預設。', action: NONE },

  // ---- does not cross
  { id: 'no-event-map', re: /不在看板的對映表裡/, level: 'lost',
    title: '這個時機點看板沒有對映，掛在上面的 hook 沒有帶過去',
    effect: 'hook 是掛在某個時機點上的。這幾條掛的時機點不在看板的對映表裡，三家都沒有轉過去。這不代表那家一定沒有這個時機點（例如「對話壓縮完」Codex 就有），是看板還沒接。', action: NONE + '需要的話跟我說是哪一條，把對映補上。',
    by: { antigravity: { effect: 'hook 是掛在某個時機點上的。這幾條掛的時機點不在看板的對映表裡，沒有轉給 Antigravity（另外三家也沒有）。Antigravity 有沒有這個時機點，看板沒有查。' } } },
  { id: 'no-event', re: /沒有 \S+ 對應事件（物理限制/, level: 'lost',
    title: '那家沒有這個時機點，掛在上面的 hook 不會跑',
    effect: 'hook 是掛在某個時機點上的。那家的 hook 沒有這個時機點（例如 Gemini 沒有「子代理開始／結束」「要求權限」），所以這幾條 hook 在那家不會跑。', action: NONE + '這是那家的限制，看板補不了。',
    by: { antigravity: { effect: 'hook 是掛在某個時機點上的。Antigravity 的 hook 只有六個時機點（SessionStart、PreToolUse、PostToolUse、PreInvocation、PostInvocation、Stop），這幾條掛的那一個不在裡面（例如對話結束、子代理結束、壓縮前），所以在 Antigravity 不會跑。' } } },
  { id: 'style-builtin', re: /是內建風格或找不到檔案/, level: 'lost',
    title: '你選的輸出風格帶不過去',
    effect: '你選的輸出風格是 Claude 內建的（或找不到它的檔案），沒有內容可以抄進那家的說明檔，那家照它自己的方式回話。',
    action: '想在那家也照這個風格回話：把風格的內容存成自己的 output style 檔（~/.claude/output-styles/），在 Claude 選它，再同步。' },
  { id: 'env-refused', re: /沒有帶過去（會改變程式載入方式的變數/, level: 'lost',
    title: '有幾個環境變數看板不帶',
    effect: '這幾個環境變數看板不會放進那家的程序，所以那家沒有。原因是下面其中一種：它會改變程式的載入方式（例如 NODE_OPTIONS、LD_PRELOAD）；它寫在專案的設定裡，而且會改掉家目錄、PATH 或設定檔的位置（例如 HOME、PATH、CODEX_HOME、XDG_ 開頭的）；或它的名稱、值不是一般文字。',
    action: '那家真的需要這幾個變數時，自己在終端機或那家的設定裡設。' },
  { id: 'prompt-hook-off', re: /目前是關的，這條不轉/, level: 'lost',
    title: '交給 AI 判斷的 hook（prompt／agent 型）：這個功能你關著，沒有帶',
    effect: '這種 hook 不是跑一段程式，是把當下的情況交給 AI 判斷要不要擋。帶到那家要請那家的 AI 判斷，每次會花那家一小段額度；看板設定裡這個功能目前是關的，所以這幾條沒有帶過去。',
    action: '要帶過去：到設定 →「帳號」打開「prompt／agent 型 hooks」。不想花那家的額度就維持現狀。' },
  { id: 'secret-in-url', re: /url 裡帶帳號密碼|query 帶密鑰參數/, level: 'lost', todo: true,
    title: '網址裡直接寫了帳號密碼或金鑰，看板不帶',
    effect: '這個外接工具（或 hook）的網址裡直接帶著帳號密碼或金鑰。看板不把密鑰寫進帶過去的檔案，所以這一項沒有帶過去。',
    action: '把密鑰從網址移到 headers，再同步。' },
  { id: 'reserved-name', re: /保留名/, level: 'lost', todo: true,
    title: 'MCP 的名字跟看板自己的工具撞名',
    effect: '這個外接工具用了看板合作傳訊工具的名字，帶過去會跟看板放進去的工具撞名，所以跳過。', action: '把這個 MCP 改個名字，再同步。' },
  { id: 'ssrf', re: /雲端 metadata/, level: 'lost',
    title: '指向雲端主機內部位址的 hook，看板拒絕代送',
    effect: '這條 hook 的網址指向雲端主機的內部位址。為了安全，看板不替它送出。', action: NONE },
  { id: 'plugin-link', re: /目錄是連結|是連結或不是一般檔案|在 plugin 資料夾外/, level: 'lost',
    title: 'plugin 裡用連結掛的檔案或資料夾沒帶',
    effect: '連結可以指到任何地方，看板不會跟著連結去讀 plugin 資料夾以外的東西。這幾個是連結（或指到 plugin 外面），沒有帶過去。',
    action: '要帶過去就把連結換成真的檔案或資料夾，再同步。' },
  { id: 'plugin-settings-key', re: /plugin settings 文件只列/, level: 'lost',
    title: 'plugin 的 settings.json 裡，Claude 文件沒列的鍵',
    effect: 'Claude 的文件只說 plugin 的 settings.json 可以放 agent 和 subagentStatusLine。其他的鍵 Claude 自己認不認不一定，看板不帶。', action: NONE },
  { id: 'statusline-copilot', re: /Copilot 有自己的 statusLine 設定/, level: 'lost',
    title: '自訂狀態列：Copilot 有這個功能，看板沒有轉',
    effect: 'Copilot 可以自己設一支指令來畫狀態列（設定檔的 statusLine，它會把目前對話的狀態用 JSON 傳給那支程式）。它傳的資料跟 Claude 傳的是不是同一套欄位，官方說明沒有逐項列，看板也還沒驗過，所以沒有直接搬過去。',
    action: '想在 Copilot 也有自訂狀態列：把同一支程式設在 Copilot 設定檔的 statusLine 試試看，顯示不對再照 Copilot 傳的資料改。' },
  { id: 'statusline', re: /^statusLine：對面沒有自訂狀態列指令|^statusLine 腳本本身/, level: 'lost',
    title: '自訂狀態列',
    effect: '這一家沒有「自己寫一支程式來畫狀態列」的功能，只能開關它內建的欄位（Codex、Gemini 都是這樣；Copilot 有，另外列）。', action: NONE },
  { id: 'settings-none', re: /^settings 的 \S+ 看板沒有轉過去|^subagentStatusLine：看板沒有/, level: 'lost',
    title: '看板沒有轉的 Claude 設定',
    effect: '這幾項是 Claude 的行為設定（例如回覆語言、思考深度、自動模式的規則）。看板沒有把它們轉成那家的設定，那家照它自己的預設運作。那家有沒有類似的設定，看板沒有逐項查過（有些是有的，例如思考深度在 Codex 是 model_reasoning_effort）。', action: NONE + '想在那家有同樣的效果，到那家自己的設定裡找對應的選項。',
    by: { antigravity: { effect: '這幾項是 Claude 的行為設定（例如回覆語言、思考深度、自動模式的規則）。看板沒有把它們轉成 Antigravity 的設定，Antigravity 照它自己的預設運作。Antigravity 有沒有類似的設定，看板沒有逐項查過。' } } },
  { id: 'copilot-cloud-memory', re: /Memory 存在 GitHub 雲端/, level: 'lost',
    title: 'Copilot 自己記的東西拿不出來',
    effect: 'Copilot 的記憶存在 GitHub 的雲端，電腦裡沒有檔案；官方的匯出功能只開給組織或企業的擁有者，看板沒有接，所以帶不到其他家。（Claude 的記憶帶去 Copilot 不受影響。）', action: NONE },
  { id: 'mcp-copilot-nofile', re: /沒有看板能寫的 Copilot MCP 檔/, level: 'lost',
    title: '專案的 MCP：Copilot 這邊沒有看板能寫的專案設定檔',
    effect: '這個外接工具要寫進 Copilot 的專案設定才帶得過去（它來自專案的 plugin，或用了 Copilot 自己讀不了的連線方式），但這個專案沒有看板能寫的那個檔；寫到個人層又會讓你所有專案都用到，所以看板不寫。',
    action: 'Copilot 也要用的話，在 Copilot 自己的設定裡加這個工具。' },
  { id: 'mcp-rejected-copilot-norepo', re: /^這個專案不在 git repo 裡，Copilot 會不會讀上層的 \.mcp\.json/, level: 'differs', todo: true,
    title: '你在 Claude 拒絕過的上層 MCP：Copilot 讀不讀得到，官方沒有寫',
    effect: '這個專案不在 git repo 裡。Copilot 的官方說明只寫它會從工作資料夾往上讀到 repo 根目錄的 .mcp.json，沒有寫不在 repo 裡的時候會不會讀上層資料夾的；看板沒有驗證。你在 Claude 對這個外接工具按過拒絕，那個選擇記在 Claude 的設定裡，看板沒有替你寫進 Copilot 的設定。',
    action: '在 Copilot 對話裡打 /mcp 看它有沒有被列出來；有，而且不想讓 Copilot 用它，就打 /mcp disable <名稱>。' },
  { id: 'mcp-rejected-copilot', re: /看板沒有替你在 Copilot 停用/, level: 'differs', todo: true,
    title: '你在 Claude 拒絕過的專案 MCP，Copilot 可能照樣載入',
    effect: 'Copilot 會自己讀專案裡的 .mcp.json（從工作資料夾往上讀到 repo 根目錄）。你在 Claude 對這個外接工具按過拒絕，但那個選擇記在 Claude 的設定裡，看板沒有替你寫進 Copilot 的設定，所以 Copilot 信任這個資料夾之後可能照樣載入它。看板不會去查你在 Copilot 停用了沒，停用之後這一項還是會列著。',
    action: '不想讓 Copilot 用它：在 Copilot 對話裡打 /mcp disable <名稱>（或在終端機跑 copilot mcp disable <名稱>）。' },
  { id: 'mcp-copilot-scope', re: /本機私人的設定不寫進共用的 \.mcp\.json|已被 git 追蹤，本機私人的設定不寫進去/, level: 'lost',
    title: '只給這台電腦、這個專案用的 MCP：看板找不到安全的地方放',
    effect: '這個外接工具你設成只在這台電腦的這個專案用。看板在那家找不到同樣範圍、又不會被 commit 的設定檔；寫到共用的檔案會被 commit 出去，寫到個人層又會讓所有專案都用到，所以看板不寫。', action: NONE + '那家也要用的話，在那家自己的個人設定裡加。' },
  { id: 'mcp-local-gitignore', re: /沒辦法排除在 git 之外（專案的 \.gitignore 有規則把它加回來），本機私人的設定不寫進去/, level: 'lost',
    title: '只給這台電腦、這個專案用的 MCP：專案的 .gitignore 讓那個設定檔藏不住',
    effect: '這個外接工具你設成只在這台電腦的這個專案用，設定裡可能有金鑰。看板原本會把它寫進專案裡那家的設定檔，再讓 git 不列出那個檔；但這個專案的 .gitignore 有一條把檔案加回來的規則（開頭是驚嘆號的那種，例如 !*.toml），它蓋過看板的排除，git 還是看得到那個檔，所以看板不寫。',
    action: NONE + '那家也要用的話，二選一：把 .gitignore 裡那條規則拿掉或改窄，讓它不包含那家的設定檔，再同步一次；或在那家自己的個人設定裡加這個外接工具。' },
  { id: 'mcp-source-not-in-git', re: /這一份 \.mcp\.json 的 MCP 都不抄/, level: 'lost', todo: true,
    title: '專案的 .mcp.json 還沒進 git（或進了之後又改過）：那家的設定檔 git 看得到，看板不抄過去',
    effect: '專案裡那家的設定檔已經放進 git，或專案的 .gitignore 有一條把檔案加回來的規則（開頭是驚嘆號的那種）；而這個專案的 .mcp.json 目前的內容 git 裡沒有（還沒提交、提交後又改過、被排除在 git 之外，或 git 裡存的是加密過的版本）。照抄過去，git 還沒有的內容（裡面可能有金鑰）就會跟著那家的設定檔被 commit，所以這一份 .mcp.json 裡的外接工具看板都不抄，不管設定裡有沒有金鑰。',
    action: '那家也要用的話，二選一：.mcp.json 本來就要給團隊共用，就先把它提交到 git，再同步一次；.mcp.json 是你自己私人的（或是加密後才放進 git 的），就讓 git 不再追蹤（或不再加回）那家的設定檔，再同步一次。' },
  { id: 'mcp-literal-git', re: /這條帶 literal secret，不寫進去/, level: 'lost',
    title: '設定裡直接寫著金鑰的外接工具：那家的設定檔 git 看得到，看板不寫進去',
    effect: '這個外接工具的設定裡，金鑰是直接寫在裡面的（不是用 ${變數名} 引用）。專案裡那家的設定檔已經放進 git，或專案的 .gitignore 有一條把檔案加回來的規則（開頭是驚嘆號的那種），照抄過去金鑰就會被 git 看到，所以看板不寫這一條；同一個檔裡沒帶金鑰的其他外接工具照常帶過去。',
    action: NONE + '那家也要用的話：把設定裡那個金鑰改成 ${變數名} 引用、值放在環境變數，再同步一次。' },
  { id: 'local-hook-git', re: /settings\.local\.json 的 hooks 不寫進去/, level: 'lost',
    title: '只放在這台電腦的 hook：那家的 hook 檔 git 看得到，看板不寫進去',
    effect: '這條 hook 寫在 settings.local.json，是你這台電腦私人的指令，裡面可能有金鑰。那家的 hook 檔已經放進 git，或專案的 .gitignore 有一條把檔案加回來的規則（開頭是驚嘆號的那種），寫進去就會被 git 看到，所以看板不寫。',
    action: NONE + '那家也要跑這條 hook 的話：確認指令裡沒有金鑰之後，把它搬到專案共用的 .claude/settings.json；或讓 git 不再追蹤、不再加回那家的 hook 檔，再同步一次。' },
  { id: 'theme-nomatch', re: /對(?:不|得)上 Gemini (?:的 )?theme 格式/, level: 'lost',
    title: '自訂佈景的顏色，對不上 Gemini 佈景的格式',
    effect: '這份佈景的顏色欄位沒有一個對得上 Gemini 佈景的格式，所以沒有轉過去，Gemini 用它自己的佈景。', action: NONE },
  { id: 'theme-none', re: /只有內建 theme 名稱|theme 是語法上色主題/, level: 'lost',
    title: '自訂佈景',
    effect: 'Claude 的自訂佈景是整個介面的配色。Copilot 只能選內建的佈景，沒有自訂佈景檔；Codex 的 theme 設定是程式碼上色的主題（內建名稱或自訂檔，狀態列的顏色也跟著它），沒有獨立的介面配色設定。所以顏色帶不過去。', action: NONE },
  { id: 'keybindings', re: /快捷鍵都是固定的/, level: 'lost',
    title: '自訂快捷鍵：Copilot 不能改',
    effect: 'Copilot 的快捷鍵是固定的，它的官方說明寫明不能自訂，也沒有設定檔可以寫。', action: NONE },
  { id: 'keybindings-own', re: /的快捷鍵要寫在/, level: 'lost',
    title: '自訂快捷鍵：那家有自己的設定檔，看板沒有轉',
    effect: '這一家可以自訂快捷鍵（Codex 寫在 ~/.codex/config.toml 的 [tui.keymap]，Gemini 寫在 ~/.gemini/keybindings.json），但格式跟 Claude 的不一樣，看板沒有做這個轉換，所以沒帶過去。',
    action: '想在那家用同樣的快捷鍵，到上面那個檔自己設。' },
  { id: 'worktreeinclude', re: /Claude 建 worktree 時複製 gitignored 檔的清單/, level: 'lost',
    title: '建工作副本時要一起複製的檔案清單',
    effect: '這張清單是 Claude 自己開工作副本（worktree）時用的，看板不帶。Codex CLI、Gemini CLI 的程式碼裡查不到讀這個檔的地方；Copilot 會不會讀，官方說明裡查不到。', action: NONE,
    by: { antigravity: { effect: '這張清單是 Claude 自己開工作副本（worktree）時用的，看板不帶。Antigravity 會不會讀這個檔，看板沒有查。' } } },
  { id: 'channel-cant', re: /channel server/, level: 'lost',
    title: '推播頻道（channel）帶不過去',
    effect: '這個推播來源看板代跑不了（找不到、已停用，或不是看板能代跑的型態），那家收不到它的推播。', action: NONE },
  { id: 'empty-name', re: /名稱整理後是空的|不認得，轉不過去|型沒有 (?:url|prompt|command)|url 只接受|url 型態跟|handler 不是物件|設定不是物件|條目不是物件|args 不是(?:文字陣列|清單)|裡有不是文字的值|名稱有看板不轉的字元|條目沒有 command|宣告沒有 server|裡有不是路徑的項目|宣告的路徑不是文字|形狀讀不懂|設定檔不存在|宣告的路徑不存在/, level: 'lost',
    title: '寫法有問題，帶不過去',
    effect: '這幾項的名稱或內容不完整、或格式不對（名稱是空的或有不能用的字、沒寫要跑什麼或要連哪裡、該是文字的地方不是文字、宣告的檔案不存在），沒辦法帶過去。', action: '照每一項後面寫的把它補完整，再同步；不用它的話可以刪掉。', todo: true },
  { id: 'codex-no-command', re: /Codex 沒有 command 檔/, level: 'lost',
    title: '不是在 Claude 寫的指令，看板沒有替 Codex 改寫',
    effect: '看板帶指令去 Codex 的做法是轉成 skill。這一條是你直接寫在另一家的指令，沒有自動改寫成 skill。', action: NONE + 'Codex 也要用的話，改寫成 skill。' },
];

const FALLBACK = {
  blocked: { level: 'lost', effect: '這一項沒有帶過去，原因寫在下面每一項後面。',
    action: '看每一項後面寫的原因：寫著要你改的（改名、補欄位、修檔案）照它改完再同步；沒寫的是那家做不到，不用處理。' },
  degraded: { level: 'differs', effect: '這一項有帶過去，但跟在 Claude 不完全一樣，差在哪裡寫在下面每一項後面。',
    action: '看每一項後面寫的差別：寫著要你改的照它改完再同步；沒寫的不用處理。' },
  // (Antigravity: several of these are not "it has no such thing" but "handed to it as a conversation opens, written
  // into no file of its own" - MCP servers, the settings env - and the guard example below is not its case)
  proxy: { level: 'board', title: '那家本身沒有的功能，由看板替你做',
    by: { antigravity: { title: 'Antigravity 本身沒有、或看板開對話時才交給它的，由看板替你做',
      effect: '這幾項由看板替你做（做法寫在每一項後面）：有的是 Antigravity 沒有這個功能，看板在它開的對話裡代做；有的是看板開對話時才交給 Antigravity（例如 MCP、環境變數），不寫進它自己的設定檔。所以多半只在看板開的 Antigravity 對話有效，你自己在終端機開的 agy 沒有；每一項後面有寫。' } },
    effect: '這幾項由看板在它開的對話裡替你做（做法寫在每一項後面）：多半是那家本身沒有這個功能，少數是那家有、但看板為了幾家做法一致改用自己的（每一項後面有寫）。只在看板開的對話有效：你自己在終端機開那家的程式時，沒有看板幫忙，這部分就沒有（例如你設的「這些指令不准跑」，在終端機開的那家不會擋）。',
    action: NONE + '要有這些功能，就從看板開那家的對話。' },
};

// The same cause said about different assets groups under one heading: names,
// paths and counts are taken out of the text.
// A path ends at a space on every OS: the Windows form ran on to the next comma and took the words after the path with it.
const normalise = (s) => String(s || '').replace(/「[^」]*」/g, '「…」').replace(/[A-Za-z]:[\\/][^，；。）)\s]*/g, '…').replace(/(^|[\s（(])[~.]?\/[^，；。）)\s]*/g, '$1…').replace(/\d+/g, 'N');

function classify(text, sev, fromNote) {
  for (const c of CATALOGUE) {
    if (fromNote && !c.note) continue;
    if (c.re.test(text)) return c;
  }
  if (fromNote) return null;
  const f = FALLBACK[sev] || FALLBACK.degraded;
  return { id: 'other:' + sev + ':' + (sev === 'proxy' ? '' : normalise(text)), level: f.level, title: f.title || normalise(text).slice(0, 80), effect: f.effect, action: f.action, by: f.by, fallback: true };
}

const RANK = { ok: 0, na: 1, differs: 2, lost: 3 };
const WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' };
// The catalogue says 那家／別家／這家 ("that provider"); the reader picked one, so its name is said.
// A space each side of the name, as the rest of the page writes it, none against punctuation or an edge.
const named = (text, p) => String(text || '').replace(/ ?(?:那家|別家|這一家|這家) ?/g, ' ' + WORD[p] + ' ')
  .replace(/ +([，。；：、）」）])/g, '$1').replace(/([（「，。；：、]) +/g, '$1').replace(/ {2,}/g, ' ').trim();

// rows: the ledger's rows (lib/assets.js). Sets st.level on every row's three
// providers and returns { summary, groups } keyed by provider.
function build(rows) {
  const summary = {}, groups = {};
  for (const p of PROVIDERS) {
    summary[p] = { ok: 0, differs: 0, lost: 0, na: 0, todo: 0, tested: 0, board: 0 };
    const byId = new Map();
    rows.forEach((row, i) => {
      const st = row.providers && row.providers[p];
      if (!st) return;
      const sevOf = (k) => (st.sev && st.sev[k]) || (st.status === 'blocked' ? 'blocked' : st.status === 'degraded' ? 'degraded' : 'proxy');
      let level = 'ok', whole = false, part = 0, rest = 0, board = false;
      const add = (c, kind, k) => {
        if (!c || !c.title) return;
        let g = byId.get(c.id);
        // an uncatalogued reason's heading is the ledger's own sentence: it names providers itself, nothing to put in
        // (`by`: a cause whose heading or advice names the providers it was written about says it in this provider's
        // own words where those differ - 2026-12-28, the Antigravity column)
        const own = (c.by && c.by[p]) || {};
        const say = (k) => (own[k] !== undefined ? own[k] : c[k]);
        if (!g) { g = { id: c.id, level: c.level, todo: !!c.todo, title: c.fallback && c.level !== 'board' ? c.title : named(say('title'), p), effect: named(say('effect'), p), action: named(say('action'), p), items: [] }; byId.set(c.id, g); }
        g.items.push([i, kind, k]);
      };
      (st.reasons || []).forEach((text, k) => {
        const c = classify(text, sevOf(k), false);
        add(c, 'r', k);
        if (c.level === 'na') { if (c.partial) part++; else whole = true; return; }
        rest++;
        if (c.level === 'board') board = true;
        else if (c.level !== 'same' && RANK[c.level] > RANK[level]) level = c.level;
      });
      (st.notes || []).forEach((text, k) => { const c = classify(text, '', true); add(c, 'n', k); if (c && c.level === 'na') whole = true; });
      // Not brought at all: whatever else was said about it is moot. Part of it not brought (some variables are
      // Claude's own): the rest decides, and only when there is no rest is the asset "not brought".
      st.level = whole || (part && !rest) ? 'na' : level;
      summary[p][st.level]++;
      if (board && st.level === 'ok') summary[p].board++;
      if (st.status === 'verified') summary[p].tested++;
    });
    // One asset can sit in a group twice (two reasons of one cause): count assets.
    const ORDER = { lost: 0, differs: 1, board: 2, same: 3, na: 4 };
    groups[p] = [...byId.values()].map((g) => Object.assign(g, { count: new Set(g.items.map((x) => x[0])).size }))
      .sort((a, b) => (Number(b.todo) - Number(a.todo)) || (ORDER[a.level] - ORDER[b.level]) || (b.count - a.count) || a.title.localeCompare(b.title));
    summary[p].todo = groups[p].filter((g) => g.todo).length;
  }
  return { summary, groups };
}

module.exports = { build, classify, normalise, CATALOGUE, PROVIDERS, APP_ONLY };
