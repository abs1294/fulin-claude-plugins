#!/usr/bin/env node
/**
 * gmail-draft-format-gate「轉述資料來源」判準測試 —— 跑法：node hooks/tests/source-attribution.test.js
 *
 * 2026-12-16 實案：推薦顧問給客戶的信寫成「依網站介紹，曾任 Shopee…」，使用者「我是要給客戶講耶，你要代替我寫」。
 *   ① core sourceAttribution／sourceAttributionInStrings 逐案例  ② hook 子程序端對端（含 fail-open、既有路徑不退化）
 */
const path = require('path');
const { spawnSync } = require('child_process');
const C = require(path.join(__dirname, '..', 'lib', 'draft-checks.core.js'));
const GATE = path.join(__dirname, '..', 'gmail-draft-format-gate.js');

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  cond ? pass++ : fail++;
  console.log('  ' + (cond ? 'PASS' : '** FAIL **').padEnd(12) + label + (cond ? '' : '  → ' + (extra || '')));
}

console.log('=== core：sourceAttribution ===');
const CASES = [
  ['工程顧問 Max：履歷請見其個人網站。依網站介紹，曾任 Shopee 新加坡的數據追蹤與 SEO 技術', true, '實案原句'],
  ['據履歷顯示，曾任圖靈數位主管', true, '據履歷顯示'],
  ['根據其個人網站所載，有多篇教學文章', true, '根據其個人網站所載'],
  ['依其簡介說明，專精 GA4', true, '依其簡介說明'],
  ['他的網站上寫，曾負責所有 Shopee 網站的追蹤', true, '網站上寫'],
  ['依對方履歷表所述，帶領 10 人團隊', true, '依對方履歷表所述'],
  ['依您提供的履歷，我們會安排面談', false, '依您提供的履歷（對方給的資料，不是轉述來源）'],
  ['依官網公告的時程進行', false, '官網公告'],
  ['履歷請見其個人網站 https://example.com/', false, '附連結讓客戶自查'],
  ['網站上有多篇 GTM、GA4 教學文章', false, '網站上有（陳述有什麼，不是轉述）'],
  ['曾任 Shopee 新加坡的數據追蹤與 SEO 技術，負責所有 Shopee 網站的 GA 追蹤', false, '肯定句直述（正確寫法）'],
  ['', false, '空字串'],
  // 2026-12-16 reviewer 軌實跑抓到的誤擋：正常顧問信的指示句
  ['請依官網說明完成設定', false, '指示句：請依官網說明'],
  ['請依頁面顯示的步驟操作', false, '指示句：請依頁面顯示'],
  ['請先依簡介說明處理', false, '指示句：請先依簡介說明'],
  ['按簡介說明處理', false, '沒有第三者限定詞：簡介＋說明不算'],
  ['請在網站上寫入追蹤碼', false, '「寫入」不是「寫」'],
  ['網站上寫成 JSON 格式', false, '「寫成」不是「寫」'],
  ['我們網站上提到的方案', false, '沒有第三者限定詞：網站上提到不算'],
  ['依官網公告顯示的時程', false, '官網公告顯示：不在判準內'],
  // 漏擋：空白與標籤切斷
  ['依 網站 介紹，曾任主管', true, '中文字間有空白'],
  ['依　網站介紹，曾任主管', true, '全形空白'],
  ['據 履歷 顯示，曾任主管', true, '據履歷顯示（空白）'],
  ['他的網站上寫，曾任主管', true, '他的網站上寫'],
  // 2026-12-16 Codex 軌：雙字詞第二個字重試會躲過「請」的 lookbehind
  ['請根據履歷顯示的資料填表。', false, '指示句：請根據（雙字詞第二字不得重試）'],
  ['請依據網站介紹完成設定。', false, '指示句：請依據'],
  ['請先按照公開資料說明填寫。', false, '指示句：請先按照'],
  ['請先根據履歷顯示的日期更新表格。', false, '指示句：請先根據'],
  ['依據網站介紹，曾任主管', true, '依據網站介紹（正向）'],
  ['根據其個人網站所載，曾任主管', true, '根據其個人網站所載（正向）'],
  ['按照履歷顯示，曾任主管', true, '按照履歷顯示（正向）'],
  ['依該顧問網站所載，曾任主管', false, '「該顧問網站」中間多了字：窄判準不追（靠 SKILL.md 規則）'],
  // 2026-12-16 第二輪兩軌：依照／參照／對照、隔著「您」的指示句、名詞複合詞、技術句
  ['請依照官網介紹的步驟操作', false, '指示句：請依照'],
  ['請依照履歷顯示的資料填表', false, '指示句：請依照履歷'],
  ['請依照其官網說明完成設定', false, '指示句：請依照其官網'],
  ['煩請依照網站介紹的格式提供素材', false, '指示句：煩請依照'],
  ['麻煩您依照網站介紹操作', false, '指示句：麻煩您依照'],
  ['請您依官網介紹的步驟操作', false, '指示句：請您依'],
  ['請參照官網介紹', false, '參照'],
  ['對照網站介紹與型錄內容', false, '對照'],
  ['拍照網站介紹用的素材', false, '拍照'],
  ['按網站介紹區塊的數量計價', false, '單字「按」不當開頭'],
  ['我們會依網站介紹頁的需求調整版型', false, '名詞：介紹頁'],
  ['這次依官網介紹影片的長度收費', false, '名詞：介紹影片'],
  ['依公開資料說明會的決議辦理', false, '名詞：說明會'],
  ['依該網站顯示的錯誤訊息，我們判斷是快取問題', false, '技術句：依該網站顯示'],
  ['依其網站說明文件串接 API 即可', false, '技術句：說明文件'],
  ['依照網站介紹，曾任主管', true, '依照網站介紹（正向）'],
  ['按照官網介紹，曾任主管', true, '按照官網介紹（正向）'],
  ['依他網站上的介紹，曾任主管', true, '依他網站上的介紹'],
  ['履歷請見附件，依網站介紹，曾任主管', true, '「請」在前一個子句：照樣擋'],
];
for (const [t, want, label] of CASES) {
  const r = C.sourceAttribution(t, false);
  ok(!!r.length === want, label, JSON.stringify(r));
}
ok(C.sourceAttribution('<div>正文</div><blockquote>對方寫：依網站介紹，曾任主管</blockquote>', true).length === 0, '引用區（blockquote）內的不算');
ok(C.sourceAttribution('<div dir="ltr">Hi X,<br><ul><li>依網站介紹，曾任主管</li></ul></div>', true).length === 1, 'htmlBody 清單項內命中');
ok(C.sourceAttribution(null, true).length === 0, 'null 不炸');
ok(C.sourceAttribution('<div>Hi X,<br>依<b>網站介紹</b>，曾任主管</div>', true).length === 1, '行內標籤 <b> 切斷片語仍命中');
ok(C.sourceAttribution('<div>Hi X,<br>依&nbsp;網站&nbsp;介紹，曾任主管</div>', true).length === 1, '&nbsp; 間隔仍命中');
ok(C.sourceAttribution('<div>Hi X,<br>請依<b>官網說明</b>完成</div>', true).length === 0, '標籤＋指示句不誤擋');
ok(C.sourceAttribution('<ul><li>依</li><li>網站介紹</li></ul>', true).length === 0, '區塊標籤（li）是真的分隔，不黏起來');
{ const big = '依' + '網'.repeat(190000); const t0 = Date.now(); C.sourceAttribution(big, false); ok(Date.now() - t0 < 1500, '超長輸入不卡（ReDoS 防護）', (Date.now() - t0) + 'ms'); }
// 2026-12-16 Codex 軌＋實跑：200000 個 < 沒有 > 時，舊的 /<[^>]*>/ 跑了 24 秒（二次方）
{ const t0 = Date.now(); C.sourceAttribution('<'.repeat(200000), true); ok(Date.now() - t0 < 1500, '大量 < 無 > 的 HTML 不卡', (Date.now() - t0) + 'ms'); }
{ const t0 = Date.now(); C.sourceAttribution('<b '.repeat(60000), true); ok(Date.now() - t0 < 1500, '大量未閉合標籤不卡', (Date.now() - t0) + 'ms'); }
{ const t0 = Date.now(); C.sourceAttribution('<div>' + 'a<'.repeat(90000), true); ok(Date.now() - t0 < 1500, 'a< 交錯不卡', (Date.now() - t0) + 'ms'); }

for (const tag of ['<div ', '<br ', '<blockquote ']) { const t0 = Date.now(); C.sourceAttribution(tag.repeat(30000), true); ok(Date.now() - t0 < 1500, '大量未閉合 ' + tag.trim() + ' 不卡', (Date.now() - t0) + 'ms'); }
console.log('=== core：sourceAttributionInStrings ===');
ok(!!C.sourceAttributionInStrings({ text: 'Hi Jerry,\n工程顧問依網站介紹，曾任主管' }), '瀏覽器鍵入：像信＋命中');
ok(!!C.sourceAttributionInStrings({ text: '王經理 您好：\n工程顧問依網站介紹，曾任主管' }), '瀏覽器鍵入：中文稱謂也算像信');
ok(!C.sourceAttributionInStrings({ text: '依網站介紹，曾任主管' }), '沒有稱謂：不像信，不判');
ok(!!C.sourceAttributionInStrings({ text: '依網站介紹，曾任主管' }, true), '已知信件網站（anyText）：沒有稱謂也判');
ok(!C.sourceAttributionInStrings({ text: '曾任主管，負責追蹤' }, true), '已知信件網站：肯定句不誤擋');
ok(!!C.sourceAttributionInStrings({ text: ['王經理 您好：', '依網站介紹，曾任主管'] }, false), '逐行陣列：稱謂與片語分行也判');
ok(!!C.sourceAttributionInStrings({ actions: [{ name: 'computer', input: { action: 'type', text: 'Hi X,\n據履歷顯示，曾任主管' } }] }), 'browser_batch 巢狀');

console.log('=== 第 2 輪審查：子句範圍、詞中的「據」、切段正規式 ===');
ok(C.sourceAttribution('請您先完成帳號開通與權限設定並把測試環境的追蹤碼全部部署完畢且逐一覆核確認沒有任何遺漏之後依網站介紹完成設定', false).length === 0, '「請」距命中點超過 40 字仍豁免');
ok(C.sourceAttribution('我們分析了數據網站介紹的部分', false).length === 0, '數據網站介紹 → 不擋');
ok(C.sourceAttribution('收據網站介紹已更新', false).length === 0, '收據網站介紹 → 不擋');
ok(C.sourceAttribution('佔據網站介紹版位', false).length === 0, '佔據網站介紹 → 不擋');
ok(C.sourceAttribution('工程顧問依網站介紹曾任主管請參考', false).length === 1, '「請」在命中點之後 → 仍擋');
for (const [name, fn, input] of [
  ['stripSignature 第二條', C.stripSignature, '<div class="gmail_signature">' + '<div '.repeat(30000)],
  ['handTypedLists 切段（div）', C.handTypedLists, '<div '.repeat(30000)],
  ['handTypedLists 切段（li）', C.handTypedLists, '<li '.repeat(30000)],
]) {
  const t0 = Date.now(); fn(input); const ms = Date.now() - t0;
  ok(ms < 800, name + ' 不二次方回溯', ms + 'ms');
}

ok(C.sourceAttribution('<div><a title="依網站介紹 <x">正常文字</a></div>', true).length === 0, '屬性值含 < 時不把屬性文字當正文');
ok(C.sourceAttribution('<div>請填 mode=" 後面接值。</div><div>依官網介紹，他很資深。</div><div><a href="https://x.tw">x</a></div>', true).length === 1, '正文裡不成對的引號不吃掉後面的正文');
for (const h of ['<b>mode="未閉合</b><i>依網站介紹，曾任主管</i><u title="x">結尾</u>',
  '<ul><li>填 a="</li><li>依官網介紹，他很資深。</li><li>b="</li></ul>']) {
  ok(C.sourceAttribution(h, true).length === 1, '行內／清單標籤分隔的不成對引號 → 仍抓得到', h);
}
ok(C.sourceAttribution('<div title = "依網站介紹 <x">正常</div>', true).length === 0, '等號前後有空白、值含 < → 不擋');
for (const [name, input] of [['未閉合引號屬性', '<a "'.repeat(50000)], ['超長標籤名', '<' + 'a'.repeat(200000)], ['大量屬性引號', '<a ' + 'x="1" '.repeat(33000)]]) {
  const t0 = Date.now(); C.sourceAttribution(input, true); const ms = Date.now() - t0;
  ok(ms < 800, name + ' 不二次方回溯', ms + 'ms');
}

console.log('=== hook 端對端 ===');
function run(payload) {
  const r = spawnSync(process.execPath, [GATE], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });
  let out = null;
  try { out = r.stdout ? JSON.parse(r.stdout) : null; } catch (_) {}
  return { code: r.status, out };
}
const denied = (r) => r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.permissionDecision === 'deny';
const reason = (r) => (r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.permissionDecisionReason) || '';
const T = 'mcp__claude_ai_Gmail__create_draft';

const bad = run({ tool_name: T, tool_input: { to: ['a@b.c'], subject: 's', htmlBody: '<div dir="ltr">Hi X,<br>工程顧問依網站介紹，曾任 Shopee 新加坡的數據追蹤。</div>', body: 'Hi X,\n工程顧問依網站介紹，曾任 Shopee' } });
ok(denied(bad), 'create_draft htmlBody 轉述來源 → deny', JSON.stringify(bad));
ok(/依網站介紹/.test(reason(bad)) && /代替/.test(reason(bad)) || /直述/.test(reason(bad)), 'deny 訊息帶片語與修法', reason(bad).slice(0, 80));

const good = run({ tool_name: T, tool_input: { to: ['a@b.c'], subject: 's', htmlBody: '<div dir="ltr">Hi X,<br>工程顧問曾任 Shopee 新加坡的數據追蹤。個人網站：https://example.com/</div>', body: 'Hi X,\n工程顧問曾任 Shopee 新加坡的數據追蹤。' } });
ok(!denied(good) && good.code === 0, '肯定句直述 → 放行', JSON.stringify(good));

const upd = run({ tool_name: 'mcp__claude_ai_Gmail__update_draft', tool_input: { draftId: 'r1', htmlBody: '<div dir="ltr">Hi X,<br>據履歷顯示，曾任主管</div>', body: 'Hi X,\n據履歷顯示，曾任主管' } });
ok(denied(upd), 'update_draft 同樣擋', JSON.stringify(upd));

const br = run({ tool_name: 'mcp__claude-in-chrome__computer', tool_input: { action: 'type', text: 'Hi X,\n工程顧問依網站介紹，曾任主管' } });
ok(denied(br), '瀏覽器鍵入 → deny', JSON.stringify(br));

const brOk = run({ tool_name: 'mcp__claude-in-chrome__computer', tool_input: { action: 'type', text: 'Hi X,\n工程顧問曾任主管' } });
ok(!denied(brOk), '瀏覽器鍵入肯定句 → 放行', JSON.stringify(brOk));

const quote = run({ tool_name: T, tool_input: { to: ['a@b.c'], subject: 's', htmlBody: '<div dir="ltr">Hi X,<br>收到。<blockquote class="gmail_quote">對方：依網站介紹，曾任主管</blockquote></div>', body: 'Hi X,\n收到。' } });
ok(!denied(quote), '對方引用原信裡的不算 → 放行', JSON.stringify(quote));

const garbage = run('not json');
ok(garbage.code === 0 && !garbage.out, 'fail-open：壞輸入放行');
const other = run({ tool_name: 'Read', tool_input: { file_path: 'x' } });
ok(other.code === 0 && !other.out, '無關工具放行');

// 既有路徑不退化：手打列點仍擋
const lists = run({ tool_name: T, tool_input: { to: ['a@b.c'], subject: 's', htmlBody: '<div dir="ltr">Hi X,<br>- 甲<br>- 乙</div>', body: 'Hi X,\n- 甲\n- 乙' } });
ok(denied(lists) && /手打/.test(reason(lists)), '既有：手打列點仍擋', reason(lists).slice(0, 60));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
