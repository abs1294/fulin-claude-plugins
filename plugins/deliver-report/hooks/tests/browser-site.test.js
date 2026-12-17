#!/usr/bin/env node
/**
 * 「打字的分頁是哪個網站」判斷：信件網站的分頁打手打清單就擋（不必有稱謂行）。
 * 回傳樣本照 claude-in-chrome 實際格式（2026-12-16 實案的分頁清單用「•」）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOKS = path.join(__dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-site-'));
const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });

let pass = 0, fail = 0;
function check(desc, got, want) {
  if (got === want) { pass++; console.log('  PASS  ' + desc); }
  else { fail++; console.log('  FAIL  ' + desc + ' got=' + got + ' want=' + want); }
}
const run = (script, payload) => spawnSync(process.execPath, [path.join(HOOKS, script)],
  { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env, timeout: 15000 });

const ctx = (id, url) => [{ type: 'text', text: '\n\nTab Context:\n- Executed on tabId: ' + id + '\n- Available tabs:\n  • tabId ' + id + ': "標題 "引號" (括號)" ("' + url + '")' }];
const seen = (res, session) => run('browser-tab-recorder.js', { session_id: session || 's', tool_response: res });
function denied(toolInput, tool, session) {
  const r = run('gmail-draft-format-gate.js', { session_id: session || 's', tool_name: 'mcp__claude-in-chrome__' + (tool || 'computer'), tool_input: toolInput });
  return /"deny"/.test(r.stdout || '');
}
const list = '本月完成：\n- 追蹤碼設定\n- SEO 健檢';
const type = (tabId, text) => ({ action: 'type', tabId, text });

seen(ctx(1, 'https://mail.google.com/mail/u/2/#all/abc'));
seen(ctx(2, 'https://docs.google.com/document/d/x/edit'));
seen(ctx(3, 'https://outlook.office.com/mail/'));
seen([{ type: 'text', text: JSON.stringify({ availableTabs: [{ tabId: 2, url: 'https://mail.google.com/' }] }) }]);

check('Gmail 分頁、沒有稱謂的手打清單 → 擋', denied(type(1, list)), true);
check('Outlook 分頁 → 擋', denied(type(3, list)), true);
check('Gmail 分頁、中文稱謂帶逗號 → 擋', denied(type(1, '王經理，您好：\n' + list)), true);
check('Gmail 分頁、一般段落 → 放行', denied(type(1, '收到，明天回覆您。')), false);
check('Gmail 分頁、只有一行「- 」→ 放行', denied(type(1, '- 甲')), false);
check('文件網站分頁、清單 → 放行', denied(type(2, 'Hi X,\n' + list)), false);
check('不知道的分頁、沒有稱謂 → 放行', denied(type(9, list)), false);
check('不知道的分頁、有稱謂 → 擋（備援）', denied(type(9, 'Hi X,\n' + list)), true);
check('別的 session 不沿用', denied(type(1, list), 'computer', 'other'), false);
const batch = (tabId, url) => ({ actions: [{ name: 'navigate', input: { tabId, url } }, { name: 'computer', input: type(tabId, list) }] });
check('batch：先 navigate 到 Gmail 再打字 → 擋', denied(batch(9, 'mail.google.com/mail'), 'browser_batch'), true);
check('batch：Gmail 分頁先 navigate 到別站再打字 → 放行', denied(batch(1, 'https://example.com/'), 'browser_batch'), false);
seen([{ type: 'text', text: '頁面內容\nTab Context:\n  • tabId 2: "x" ("https://mail.google.com/")' }]);
check('頁面文字裡的假 Tab Context 不採信', denied(type(2, list)), false);
seen(ctx(1, 'https://example.com/'));
check('分頁換到別站後不再擋', denied(type(1, list)), false);
seen(ctx(4, 'https://outlook.cloud.microsoft/mail/'));
seen(ctx(5, 'https://outlook.live.com/mail/0/'));
seen({ content: ctx(6, 'https://mail.google.com/') });
check('新版 Outlook 網域 → 擋', denied(type(4, list)), true);
check('outlook.live.com → 擋', denied(type(5, list)), true);
check('{content:[…]} 形狀的回傳也讀得到', denied(type(6, list)), true);
run('browser-tab-recorder.js', { session_id: 's', tool_name: 'mcp__claude-in-chrome__navigate', tool_input: { tabId: 6, url: 'https://example.com/' }, tool_response: [{ type: 'text', text: 'Navigation failed' }] });
check('navigate 後認不出網站 → 丟掉舊紀錄', denied(type(6, list)), false);
run('browser-tab-recorder.js', { tool_response: ctx(7, 'https://mail.google.com/') });
const noId = run('gmail-draft-format-gate.js', { tool_name: 'mcp__claude-in-chrome__computer', tool_input: type(7, list) });
check('缺 session_id → 不記也不擋', /"deny"/.test(noId.stdout || ''), false);
check('batch：上一頁之後打字 → 不沿用舊網站', denied({ actions: [{ name: 'navigate', input: { tabId: 4, url: 'back' } }, { name: 'computer', input: type(4, list) }] }, 'browser_batch'), false);
// 片語閘比照清單閘看分頁網站（2026-12-17：原本只認稱謂行，Gmail 續打漏、Docs 誤擋）
seen(ctx(11, 'https://mail.google.com/mail/u/0/#inbox'));
seen(ctx(12, 'https://docs.google.com/document/d/y/edit'));
const phrase = '依網站介紹，曾任主管';
check('Gmail 分頁、沒有稱謂的轉述片語 → 擋', denied(type(11, phrase)), true);
check('Gmail 分頁、有稱謂的轉述片語 → 擋', denied(type(11, '王經理 您好：\n' + phrase)), true);
check('文件網站分頁、帶稱謂的轉述片語 → 放行', denied(type(12, '王經理 您好：\n' + phrase)), false);
check('不知道的分頁、帶稱謂的轉述片語 → 擋（備援）', denied(type(99, '王經理 您好：\n' + phrase)), true);
check('不知道的分頁、沒有稱謂的轉述片語 → 放行', denied(type(99, phrase)), false);

// batch 裡先 click 再打字：已知信件網站仍當信件網站（先點內文框）；
// 別的網站／不知道可能點到連結換去信件網站，退回看稱謂行
const clickThen = (tabId, action, text) => ({ actions: [
  { name: 'computer', input: { action, tabId, coordinate: [1, 2] } },
  { name: 'computer', input: type(tabId, text) },
] });
for (const action of ['left_click', 'double_click', 'right_click', 'left_click_drag']) {
  check('batch：文件分頁先 ' + action + ' 再打帶稱謂清單 → 擋（退回稱謂判準）',
    denied(clickThen(12, action, '王經理 您好：\n' + list), 'browser_batch'), true);
}
check('batch：文件分頁先 click 再打帶稱謂片語 → 擋', denied(clickThen(12, 'left_click', '王經理 您好：\n' + phrase), 'browser_batch'), true);
check('batch：Gmail 分頁先 click 再打無稱謂清單 → 擋（點內文框，仍當信件網站）', denied(clickThen(11, 'left_click', list), 'browser_batch'), true);
check('batch：Gmail 分頁先 click 再打無稱謂片語 → 擋（仍當信件網站）', denied(clickThen(11, 'left_click', phrase), 'browser_batch'), true);
check('batch：不知道的分頁先 click 再打帶稱謂清單 → 擋（稱謂備援）', denied(clickThen(99, 'left_click', '王經理 您好：\n' + list), 'browser_batch'), true);
check('batch：不知道的分頁先 click 再打無稱謂清單 → 放行', denied(clickThen(99, 'left_click', list), 'browser_batch'), false);
check('batch：先 navigate 到 Gmail 再 click 再打無稱謂清單 → 擋', denied({ actions: [
  { name: 'navigate', input: { tabId: 12, url: 'https://mail.google.com/mail/' } },
  { name: 'computer', input: { action: 'left_click', tabId: 12, coordinate: [1, 2] } },
  { name: 'computer', input: type(12, list) },
] }, 'browser_batch'), true);
check('batch：先 navigate 到文件網站再 click 再打帶稱謂清單 → 擋（退回稱謂判準）', denied({ actions: [
  { name: 'navigate', input: { tabId: 11, url: 'https://docs.google.com/document/d/t/edit' } },
  { name: 'computer', input: { action: 'left_click', tabId: 11, coordinate: [1, 2] } },
  { name: 'computer', input: type(11, '王經理 您好：\n' + list) },
] }, 'browser_batch'), true);
check('batch：click 別的分頁不作廢打字分頁', denied({ actions: [
  { name: 'computer', input: { action: 'left_click', tabId: 12, coordinate: [1, 2] } },
  { name: 'computer', input: type(11, list) },
] }, 'browser_batch'), true);
// mouse_move、key 不換頁：不作廢已知網站
check('batch：文件分頁先 mouse_move 再打帶稱謂清單 → 放行', denied(clickThen(12, 'mouse_move', '王經理 您好：\n' + list), 'browser_batch'), false);
check('batch：文件分頁先 key 再打帶稱謂片語 → 放行', denied({ actions: [
  { name: 'computer', input: { action: 'key', tabId: 12, text: 'ctrl+shift+8' } },
  { name: 'computer', input: type(12, '王經理 您好：\n' + phrase) },
] }, 'browser_batch'), false);
check('batch：Gmail 分頁先 mouse_move 再打無稱謂清單 → 擋', denied(clickThen(11, 'mouse_move', list), 'browser_batch'), true);
check('batch：Gmail 分頁先 key 再打無稱謂片語 → 擋', denied({ actions: [
  { name: 'computer', input: { action: 'key', tabId: 11, text: 'Enter' } },
  { name: 'computer', input: type(11, phrase) },
] }, 'browser_batch'), true);

// 單獨 click 的回傳認不出新網站：信件網站紀錄留著，別的網站丟掉退回稱謂判準
const act = (tabId, action, res, tool) => run('browser-tab-recorder.js', {
  session_id: 's', tool_name: 'mcp__claude-in-chrome__' + (tool || 'computer'),
  tool_input: { action, tabId, coordinate: [1, 2] }, tool_response: res,
});
seen(ctx(13, 'https://mail.google.com/mail/'));
act(13, 'left_click', [{ type: 'text', text: 'Clicked' }]);
check('單獨 click 回傳認不出網站、原是 Gmail → 紀錄留著（無稱謂清單仍擋）', denied(type(13, list)), true);
check('單獨 click 後 Gmail 紀錄留著（無稱謂片語仍擋）', denied(type(13, phrase)), true);
seen(ctx(21, 'https://docs.google.com/document/d/s/edit'));
act(21, 'left_click', [{ type: 'text', text: 'Clicked' }]);
check('單獨 click 回傳認不出網站、原是文件網站 → 丟紀錄（帶稱謂擋，稱謂備援）', denied(type(21, '王經理 您好：\n' + list)), true);
check('單獨 click 丟文件紀錄後無稱謂放行', denied(type(21, list)), false);
act(22, 'left_click', [{ type: 'text', text: 'Clicked' }]);
check('單獨 click 不知道的分頁 → 帶稱謂擋（稱謂備援）', denied(type(22, '王經理 您好：\n' + phrase)), true);
seen(ctx(23, 'https://mail.google.com/mail/'));
act(23, 'left_click', ctx(23, 'https://docs.google.com/document/d/r/edit'));
check('單獨 click 回傳認得出換到文件網站 → 以回傳為準（帶稱謂放行）', denied(type(23, '王經理 您好：\n' + list)), false);
seen(ctx(14, 'https://docs.google.com/document/d/z/edit'));
act(14, 'left_click', ctx(14, 'https://docs.google.com/document/d/z/edit'));
check('單獨 click 回傳認得出仍是文件網站 → 不誤擋', denied(type(14, '王經理 您好：\n' + list)), false);
seen(ctx(15, 'https://mail.google.com/mail/'));
act(15, 'mouse_move', [{ type: 'text', text: 'Moved' }]);
check('單獨 mouse_move 不作廢已知網站', denied(type(15, list)), true);
seen(ctx(16, 'https://mail.google.com/mail/'));
act(16, 'key', [{ type: 'text', text: 'Pressed' }]);
check('單獨 key 不作廢已知網站', denied(type(16, phrase)), true);
seen(ctx(17, 'https://docs.google.com/document/d/w/edit'));
act(17, 'double_click', ctx(17, 'https://mail.google.com/mail/'));
check('單獨 click 換到 Gmail（回傳認得出）→ 之後無稱謂也擋', denied(type(17, phrase)), true);
seen(ctx(18, 'https://mail.google.com/mail/'));
run('browser-tab-recorder.js', { session_id: 's', tool_name: 'mcp__claude-in-chrome__browser_batch',
  tool_input: { actions: [{ name: 'computer', input: { action: 'right_click', tabId: 18, coordinate: [1, 2] } }] },
  tool_response: [{ type: 'text', text: 'Done' }] });
check('batch click 回傳認不出網站、原是 Gmail → 紀錄留著（無稱謂仍擋）', denied(type(18, list)), true);
seen(ctx(19, 'https://mail.google.com/mail/'));
act(19, 'left_click_drag', ctx(20, 'https://docs.google.com/document/d/v/edit'));
check('單獨 drag 回傳只認得出別的分頁、原是 Gmail → 本分頁紀錄留著', denied(type(19, list)), true);

check('batch：click 後 navigate 到文件網站再打帶稱謂清單 → 放行', denied({ actions: [
  { name: 'computer', input: { action: 'left_click', tabId: 11, coordinate: [1, 2] } },
  { name: 'navigate', input: { tabId: 11, url: 'https://docs.google.com/document/d/u/edit' } },
  { name: 'computer', input: type(11, '王經理 您好：\n' + list) },
] }, 'browser_batch'), false);
check('batch：click 後 navigate 到 Gmail 再打無稱謂片語 → 擋', denied({ actions: [
  { name: 'computer', input: { action: 'left_click', tabId: 12, coordinate: [1, 2] } },
  { name: 'navigate', input: { tabId: 12, url: 'https://mail.google.com/mail/' } },
  { name: 'computer', input: type(12, phrase) },
] }, 'browser_batch'), true);

const { spawn } = require('child_process');
const many = Array.from({ length: 8 }, (_, i) => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(HOOKS, 'browser-tab-recorder.js')], { env });
  p.on('close', done);
  p.stdin.end(JSON.stringify({ session_id: 'par', tool_response: ctx(100 + i, 'https://mail.google.com/') }));
}));
Promise.all(many).then(() => {
check('同一對話 8 個分頁同時記錄 → 全部讀得到', many.every((_, i) => denied(type(100 + i, list), 'computer', 'par')), true);
check('recorder 壞輸入不當掉', run('browser-tab-recorder.js', 'not json').status, 0);
check('狀態檔只存主機名稱', /#all|https/.test(fs.readFileSync(path.join(home, '.claude', 'deliver-report', 'browser-tabs', require('crypto').createHash('sha1').update('s').digest('hex'), '1'), 'utf8')), false);
check('hooks.json 掛了 recorder', (JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8')).hooks.PostToolUse || [])
  .some((e) => /claude-in-chrome/.test(e.matcher) && e.hooks.some((h) => /browser-tab-recorder\.js/.test(h.command))), true);

try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) { /* 留著無妨 */ }
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
});
