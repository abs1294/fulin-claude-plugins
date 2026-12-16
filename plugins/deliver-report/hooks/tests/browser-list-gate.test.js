#!/usr/bin/env node
/**
 * gmail-draft-format-gate 瀏覽器分支測試 —— 跑法：node hooks/tests/browser-list-gate.test.js
 *
 * 2026-12-16 實案：Gmail 工具被擋，改在 Gmail 網頁用 computer type 鍵入內文，「- 」「1.」全是手打，
 * 格式閘只掛 create_draft／update_draft，瀏覽器路徑沒人看。
 *   ① core handTypedListsInStrings 逐案例  ② hook 子程序端對端（含實案形狀、fail-open、既有 Gmail 路徑不退化）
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

// 2026-12-16 實案的內文形狀（Gmail 網頁鍵入）
const CASE_TEXT =
  'Hi Jerry & Lisa,\nLisa 提供的 3 題 GA4 情境題，人選們已作答完畢。\n\n一、Wilson 作答\n- 履歷內容與先前相同\n- 第 4–5 頁為書面作答\n\n' +
  '附件 2 份：\n1. Wilson_Kao_個人履歷.pdf — 履歷\n2. 鄭百均_個人履歷.pdf — 履歷\n';

console.log('=== core：handTypedListsInStrings ===');
const CORE = [
  [{ text: CASE_TEXT }, true, '實案：computer type 的 text'],
  [{ actions: [{ name: 'computer', input: { action: 'type', text: CASE_TEXT } }] }, true, 'browser_batch 巢狀'],
  [{ code: 'el.innerText = "Hi X,\\n- 甲\\n- 乙"' }, true, '字面 \\n 跳脫（javascript_tool）'],
  [{ lines: ['Hi X,', '- 甲', '- 乙'] }, true, '逐行陣列'],
  [{ text: 'Dear Jen,\n1. 甲\n2. 乙' }, true, 'Dear + 序號'],
  [{ text: 'Hi X,\n・甲\n・乙' }, true, '全形列點'],
  [{ text: '王經理 您好：\n- 甲\n- 乙' }, true, '中文稱謂行（王經理 您好：）+ 列點'],
  [{ text: '您好，\n1. 甲\n2. 乙' }, true, '中文稱謂行（您好，）+ 序號'],
  [{ text: '王經理您好\n- 甲\n- 乙' }, true, '中文稱謂無標點'],
  [{ lines: ['王經理 您好：', '- 甲', '- 乙'] }, true, '中文稱謂逐行陣列'],
  [{ code: 'el.innerText = "您好，\\n- 甲\\n- 乙"' }, true, '中文稱謂字面 \\n 跳脫'],
  [{ text: 'greeting: 您好\nitems:\n  - a\n  - b' }, false, 'YAML 值是您好：不是稱謂行，不誤傷'],
  [{ text: 'const s = "您好世界";\n- a\n- b' }, false, '程式碼您好世界：不誤傷'],
  [{ text: '您好這是文件\n- 甲\n- 乙' }, false, '文件句子您好這是文件：不誤傷'],
  [{ text: '# 您好\n- 甲\n- 乙' }, false, 'Markdown 標題您好：不誤傷'],
  [{ text: '1. 您好\n2. 甲' }, false, '序號項目本身是您好：不誤傷'],
  [{ text: 'Hi X,\n正文\n- 只有一處' }, false, '只有一處不報'],
  [{ text: 'Hi X,\n約 1.5 小時\n2.0 版' }, false, '小數不算'],
  [{ text: '- a\n- b\n- c' }, false, '沒有稱謂：不像信，不擋（YAML／Markdown 誤傷防護）'],
  [{ text: 'services:\n  - web\n  - db\nHighlight\n' }, false, 'Hi 開頭的普通字（Highlight）不是稱謂'],
  [{ text: 'Hi X,\n正文\n段落二' }, false, '沒有列點'],
  [{ text: 'Hi X,\n<pre>- a\n- b</pre>' }, false, '<pre> 內不算'],
  [{}, false, '空物件'],
  [null, false, 'null'],
];
for (const [o, expect, label] of CORE) {
  const r = C.handTypedListsInStrings(o);
  ok(!!(r && r.length) === expect, label, JSON.stringify(r));
}

console.log('=== hook 端對端 ===');
function run(payload) {
  const p = spawnSync(process.execPath, [GATE], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });
  let out = null; try { out = p.stdout ? JSON.parse(p.stdout) : null; } catch (_) {}
  return { status: p.status, out, deny: !!(out && out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny'), stdout: p.stdout };
}
const T = 'mcp__claude-in-chrome__';
let r;
r = run({ tool_name: T + 'computer', tool_input: { action: 'type', text: CASE_TEXT, tabId: 1 } });
ok(r.deny && /ol|Ctrl\+Shift/.test(r.out.hookSpecificOutput.permissionDecisionReason), '實案：computer type 手打列點 → deny（附修法）', r.stdout);
r = run({ tool_name: T + 'browser_batch', tool_input: { actions: [{ name: 'computer', input: { action: 'type', text: CASE_TEXT } }] } });
ok(r.deny, '實案：browser_batch 巢狀 type → deny', r.stdout);
r = run({ tool_name: 'mcp__playwright__browser_type', tool_input: { text: CASE_TEXT } });
ok(r.deny, 'Playwright browser_type → deny', r.stdout);
r = run({ tool_name: T + 'computer', tool_input: { action: 'type', text: '王經理 您好：\n附件如下\n- 甲\n- 乙' } });
ok(r.deny, '中文稱謂 computer type 手打列點 → deny', r.stdout);
r = run({ tool_name: T + 'computer', tool_input: { action: 'type', text: 'Hi Jerry & Lisa,\n正文一行\n\n正文二' } });
ok(!r.deny && r.status === 0, '沒有列點的信 → 放行', r.stdout);
r = run({ tool_name: T + 'computer', tool_input: { action: 'type', text: '一項文字' } });
ok(!r.deny, '單項清單內容（逐項 type 的正確做法）→ 放行', r.stdout);
r = run({ tool_name: T + 'computer', tool_input: { action: 'left_click', coordinate: [1, 2] } });
ok(!r.deny, '點擊類呼叫 → 放行', r.stdout);
r = run({ tool_name: T + 'navigate', tool_input: { url: 'https://example.com' } });
ok(!r.deny, '非打字類工具 → 放行', r.stdout);
r = run('not json');
ok(!r.deny && r.status === 0, '壞輸入 fail-open', r.stdout);

console.log('=== 既有 Gmail 路徑不退化 ===');
const G = 'mcp__claude_ai_Gmail__';
r = run({ tool_name: G + 'create_draft', tool_input: { body: 'Hi X,\n正文' } });
ok(r.deny, 'create_draft 只給 body → 仍 deny', r.stdout);
r = run({ tool_name: G + 'create_draft', tool_input: { htmlBody: '<div dir="ltr">Hi X,<br>1. 甲<br>2. 乙</div>', body: 'x' } });
ok(r.deny, 'create_draft htmlBody 手打序號 → 仍 deny', r.stdout);
r = run({ tool_name: G + 'create_draft', tool_input: { htmlBody: '<div dir="ltr">Hi X,<br><ol><li>甲</li><li>乙</li></ol></div>', body: 'x' } });
ok(!r.deny, 'create_draft 正確 <ol><li> → 放行', r.stdout);

console.log('\n' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
