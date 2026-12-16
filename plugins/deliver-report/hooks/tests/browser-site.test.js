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
