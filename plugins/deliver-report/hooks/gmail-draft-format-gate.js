#!/usr/bin/env node
/**
 * gmail-draft-format-gate — 草稿格式硬擋（PreToolUse，掛 create_draft／update_draft）
 *
 * ── 為什麼會有這支（2026-11-13 實案）──────────────────────────
 * SKILL.md 第三步之三早就寫了「預設給 htmlBody」「序號與列點一律用清單標籤，禁止手打」，
 * PostToolUse 閘也會提醒——但那支閘的提醒輸出格式錯了（systemMessage 塞在 hookSpecificOutput 裡），
 * 一個 session 建了 7 次草稿，提醒一次都沒送到模型：
 *   1. 第一版只給純文字 body，設定名稱 logging.file.name 被 Gmail 改寫成 google.com/url?q=… 連結；
 *   2. 之後每一版都用 <br> 手打「1.」「- 」，使用者截圖退件「為什麼不用 OL LI」。
 * 提醒擋不住就改成 deny（與 gmail-draft-paragraph-gate 擋 <p> 同一個理由）。
 *
 * ── 行為 ─────────────────────────────────────────────────────
 *   (1) 只給 body、沒給 htmlBody → deny。
 *       create_draft：純文字裡的網址會被改寫、行首縮排會被吃掉、沒有清單標籤。
 *       update_draft：只帶 body 會把既有的 HTML 內文整段清掉（SKILL.md 第三步之三）。
 *   (2) htmlBody 正文（剝掉引用區與簽名檔）手打序號或列點 ≥2 處 → deny。
 *       判準沿用 draft-checks.core.js 的 handTypedLists()（<pre> 與引用區不算）。
 *
 *   (3) 瀏覽器打字類工具（Chrome 擴充 javascript_tool／computer／form_input／browser_batch、
 *       Playwright browser_type／browser_evaluate／browser_fill_form／browser_run_code_unsafe）：
 *       參數裡某個字串像一封信（有 Hi／Hello／Hey／Dear 起頭的行，或「王經理 您好：」這類中文稱謂行）且手打序號列點 ≥2 處 → deny；
 *       同一判準也管 (4) 的轉述片語（「依網站介紹…」）。
 *       打字的分頁是信件網站（lib/browser-tabs.js）時不必有稱謂行；是別的網站不擋；不知道網站才看稱謂行。
 *       同一批裡先 click 再打字：已知是信件網站時仍當信件網站（先點內文框再打是很自然的操作，
 *       作廢會讓這道閘在它要擋的情境失效）；已知是別的網站或不知道，才退回看稱謂行
 *       （click 可能點到連結換去信件網站）。mouse_move、key 不作廢。
 *       （2026-12-16 實案：Gmail 工具被擋、改在 Gmail 網頁鍵入，列點全是手打，這條路原本沒有閘。
 *        2026-12-17：片語閘原本只認稱謂行、不看分頁，Gmail 續打正文漏擋、Docs 帶稱謂誤擋，比照清單閘接上。）
 *
 * ★ 最高原則：FAIL-OPEN。解析不了輸入、載不到判準 → 放行。
 */

const path = require('path');

let C, T;
try {
  C = require(path.join(__dirname, 'lib', 'draft-checks.core.js'));
  T = require(path.join(__dirname, 'lib', 'browser-tabs.js'));
} catch (_) {
  process.exit(0);
}

let stdinData = '';
process.stdin.on('data', (c) => (stdinData += c));
process.stdin.on('end', () => {
  try { main(stdinData); } catch (_) { process.exit(0); }
});
process.stdin.on('error', () => process.exit(0));

const BROWSER_TYPE_TOOL = /(?:^|__)(?:javascript_tool|computer|form_input|browser_batch|browser_type|browser_evaluate|browser_fill_form|browser_run_code_unsafe)$/;

function deny(reason) {
  try {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }), () => process.exit(0));
  } catch (_) { process.exit(0); }
}

function sourceMsg(phrases, tool) {
  return `信的內文把資料來源當轉述寫給對方（${phrases.map((p) => '「' + p + '」').join('、')}），已先擋下這次 ${tool}。\n` +
    '你是在代筆：寫的人就是使用者本人，這封信每一句都是他對客戶說的話，不是第三者在轉述某個網頁；\n' +
    '他推薦、擔保的人選與內容，要用第一人稱／「我們」的口吻直接說；\n' +
    '「依網站介紹…」「據履歷顯示…」讀起來像「這些是網頁寫的、我沒確認」\n' +
    '（2026-12-16 實案：推薦顧問的信寫成「依網站介紹，曾任 Shopee…」，使用者「我是要給客戶講耶，你要代替我寫」）。\n' +
    '修法：改成肯定句直述事實（「曾任 Shopee 新加坡的數據追蹤與 SEO 技術…」）；客戶需要自己查證才附連結\n' +
    '（「個人網站：https://…」）。沒把握、查不到的事實不要寫進信，也不要用「依…」卸責，\n' +
    '改在對話裡告訴使用者，由他決定寫不寫。整封信一併掃：凡是「依／據…顯示／介紹／所述」都照此改。（SKILL.md 第三步之三 口吻）';
}

// 打字的分頁是信件網站 → 內文有手打清單／轉述片語就擋（不必稱謂行）；
// 是別的網站 → 不擋；不知道是哪個網站 → 退回看稱謂行。清單與片語共用同一套分頁判準。
function browserChecks(sessionId, toolName, ti) {
  const batch = /browser_batch$/.test(toolName) && Array.isArray(ti.actions);
  const moved = {};   // 同一批裡先換頁再打字，回傳還沒回來：tabId → 目的網址，null＝跳到哪裡還不知道
  const clickedMail = {};   // 已知信件網站的分頁被 click 過：之後的打字仍當信件網站
  let lists = null;
  let phrases = null;
  for (const step of batch ? ti.actions : [{ name: toolName, input: ti }]) {
    const name = C.safeStr(step && step.name);
    const args = (step && step.input && typeof step.input === 'object') ? step.input : {};
    if (/navigate$/.test(name) && args.url) {
      moved[args.tabId] = /^(?:back|forward)$/i.test(args.url) ? null : args.url;
      delete clickedMail[args.tabId];
      continue;
    }
    // click：已知信件網站仍當信件網站（多半是點內文框）；別的網站／不知道可能點到連結
    // 換去信件網站，作廢已知網站、之後的打字退回看稱謂行
    if (T.isClickStep(name, args)) {
      if (clickedMail[args.tabId] || T.isMailTab(sessionId, args.tabId, moved[args.tabId]) === true) {
        clickedMail[args.tabId] = true;
      } else {
        moved[args.tabId] = null;
      }
      continue;
    }
    // computer 的非打字動作（mouse_move、key、scroll…）不鍵入文字、不換頁：不掃、也不作廢已知網站
    if (/computer$/.test(name) && args.action && args.action !== 'type') continue;
    const mail = clickedMail[args.tabId] ? true : T.isMailTab(sessionId, args.tabId, moved[args.tabId]);
    if (mail === false) continue;
    if (!lists) lists = C.handTypedListsInStrings(args, mail === true);
    if (!phrases) phrases = C.sourceAttributionInStrings(args, mail === true);
    if (lists && phrases) break;
  }
  return { lists, phrases };
}

function main(raw) {
  let input;
  try { input = JSON.parse(raw); } catch (_) { return process.exit(0); }
  if (!input || typeof input !== 'object') return process.exit(0);

  const toolName = C.safeStr(input.tool_name);

  // (3) 瀏覽器打字類工具：Gmail 工具斷線或被擋、改在網頁編輯器鍵入內文時，
  //     同樣不准手打序號列點、也不准轉述資料來源；兩道都看打字的分頁是哪個網站
  if (BROWSER_TYPE_TOOL.test(toolName)) {
    const ti0 = (input.tool_input && typeof input.tool_input === 'object') ? input.tool_input : {};
    const { lists, phrases } = browserChecks(input.session_id, toolName, ti0);
    if (!lists || !lists.length) {
      return phrases && phrases.length ? deny(sourceMsg(phrases, toolName.split('__').pop())) : process.exit(0);
    }
    return deny(
      `要鍵進頁面的信件內文手打序號或列點（${lists.join('、')}），已先擋下這次 ${toolName.split('__').pop()}。\n` +
      '手打的「1.」「- 」在 Gmail 編輯器裡只是文字，不是清單，使用者增刪一項得自己重編號\n' +
      '（2026-12-16 實案：Gmail 工具被擋、改用網頁鍵入，列點全是手打的「- 」，信已寄出，使用者問「為什麼不用 ol li」）。\n' +
      '修法（網頁編輯器）：條列前先按工具列的「項目符號清單」（Ctrl+Shift+8）或「編號清單」（Ctrl+Shift+7），\n' +
      '再逐項鍵入內容、項與項之間按 Enter、不要自己打「1.」「- 」；清單結束按兩次 Enter 跳出。\n' +
      '有順序用編號清單、沒順序用項目符號清單；附件清單用編號清單，一項一檔。\n' +
      '鍵入時把每個清單項目拆成獨立的 type 呼叫（先按清單鈕或快速鍵、再 type 該項文字）。（SKILL.md 第三步之三 格式）'
    );
  }

  const suffix = C.isGmailTool(toolName, 'create_draft') ? 'create_draft'
    : C.isGmailTool(toolName, 'update_draft') ? 'update_draft' : '';
  if (!suffix) return process.exit(0);

  const ti = (input.tool_input && typeof input.tool_input === 'object') ? input.tool_input : {};
  const html = C.safeStr(ti.htmlBody);
  const body = C.safeStr(ti.body);

  // (1) 只有純文字
  if (!html.trim() && body.trim()) {
    return deny(
      `這次 ${suffix} 只帶了純文字 body、沒有 htmlBody，已先擋下。\n` +
      '純文字草稿的三個坑都是實案：①看起來像網址的字串會被 Gmail 改寫成 google.com/url?q= 連結\n' +
      '（2026-11-13：設定名稱 logging.file.name 被改寫，對方照貼會貼錯）；②行首縮排會被吃掉；\n' +
      '③沒有清單標籤，序號與列點只能手打。' +
      (suffix === 'update_draft' ? '另外 update_draft 只帶 body 會把草稿既有的 HTML 內文整段清掉。\n' : '\n') +
      '修法：htmlBody 與 body 都給——htmlBody 是對方實際看到的版本（整封包一層 <div dir="ltr">，\n' +
      '段落用 <br>、清單用 <ol>／<ul><li>、小標用 <b>），body 放同一份內容的純文字當退路。\n' +
      '（SKILL.md 第三步之三 格式）'
    );
  }

  // (2) 手打序號／列點
  if (html.trim()) {
    const lists = C.handTypedLists(C.stripQuotedRegions(html));
    if (lists.length) {
      return deny(
        `htmlBody 用 <br> 手打序號或列點（${lists.join('、')}），已先擋下這次 ${suffix}。\n` +
        '有順序的用 <ol><li>，沒順序的用 <ul><li>；同一點的補充行用 <br> 接在同一個 <li> 裡。\n' +
        '手打的「1.」「- 」在 Gmail 編輯器裡只是文字，使用者增刪一項就得自己重編號、子行也對不齊\n' +
        '（2026-11-13 實案：使用者截圖退件「為什麼不用 OL LI」）。\n' +
        '純文字 body 退路照常手打「1.」即可——這道閘只看 htmlBody。（SKILL.md 第三步之三 格式）'
      );
    }
  }

  // (4) 把資料來源當轉述寫給對方（「依網站介紹…」）
  const src = C.sourceAttribution(html.trim() ? html : body, !!html.trim());
  if (src.length) return deny(sourceMsg(src, suffix));

  return process.exit(0);
}
