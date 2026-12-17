#!/usr/bin/env node
/** PostToolUse：記下瀏覽器分頁開著哪個網站，供 gmail-draft-format-gate 判斷打字的地方是不是信件網站。 */
const tabs = require('./lib/browser-tabs.js');

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw);
    const ti = input.tool_input || {};
    const steps = Array.isArray(ti.actions) ? ti.actions : [{ name: input.tool_name, input: ti }];
    // navigate 換了網址：回傳認不出該分頁的新網站就丟掉舊紀錄。
    // click 分開傳：已知信件網站的紀錄留著（多半是點內文框），別的網站才丟掉退回稱謂判準。
    // mouse_move、key 不換頁，不作廢。
    const moved = steps
      .filter((s) => s && s.input && /navigate$/.test(String(s.name)))
      .map((s) => s.input.tabId);
    const clicked = steps
      .filter((s) => s && s.input && tabs.isClickStep(s.name, s.input))
      .map((s) => s.input.tabId);
    tabs.record(input.session_id, input.tool_response, moved, clicked);
  } catch (_) { /* FAIL-OPEN */ }
  process.exit(0);
});
