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
];
for (const [t, want, label] of CASES) {
  const r = C.sourceAttribution(t, false);
  ok(!!r.length === want, label, JSON.stringify(r));
}
ok(C.sourceAttribution('<div>正文</div><blockquote>對方寫：依網站介紹，曾任主管</blockquote>', true).length === 0, '引用區（blockquote）內的不算');
ok(C.sourceAttribution('<div dir="ltr">Hi X,<br><ul><li>依網站介紹，曾任主管</li></ul></div>', true).length === 1, 'htmlBody 清單項內命中');
ok(C.sourceAttribution(null, true).length === 0, 'null 不炸');

console.log('=== core：sourceAttributionInStrings ===');
ok(!!C.sourceAttributionInStrings({ text: 'Hi Jerry,\n工程顧問依網站介紹，曾任主管' }), '瀏覽器鍵入：像信＋命中');
ok(!!C.sourceAttributionInStrings({ text: '王經理 您好：\n工程顧問依網站介紹，曾任主管' }), '瀏覽器鍵入：中文稱謂也算像信');
ok(!C.sourceAttributionInStrings({ text: '依網站介紹，曾任主管' }), '沒有稱謂：不像信，不判');
ok(!!C.sourceAttributionInStrings({ actions: [{ name: 'computer', input: { action: 'type', text: 'Hi X,\n據履歷顯示，曾任主管' } }] }), 'browser_batch 巢狀');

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
