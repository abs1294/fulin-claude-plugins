#!/usr/bin/env node
/**
 * 擋信閘的病態輸入計時測試 — hooks.json 裡掛在 create_draft 的每一支 PreToolUse 閘都端對端跑一次。
 *
 * 由來：2.7.8 審查三輪都在補「標籤正規式二次方」，每次只修被點名的那一支。
 * 閘跑超過 timeout 就等於沒擋，所以改成量每一支的實際耗時，新掛的閘也自動納入。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOKS = path.join(__dirname, '..');
const LIMIT_MS = 6000; // 最短的閘 timeout 是 15 秒

const gates = [];
for (const e of JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8')).hooks.PreToolUse) {
  if (!/create_draft/.test(e.matcher)) continue;
  for (const h of e.hooks) {
    const m = h.command.match(/([\w.-]+\.js)/);
    if (m && !gates.includes(m[1])) gates.push(m[1]);
  }
}

const inputs = {
  '<': '<'.repeat(200000),
  '<div ': '<div '.repeat(40000),
  '<br ': '<br '.repeat(50000),
  '<li ': '<li '.repeat(50000),
  '<a ': '<a '.repeat(66000),
  '<ol ': '<ol '.repeat(50000),
  '<ul ': '<ul '.repeat(50000),
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-timing-'));
const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });

let pass = 0, fail = 0;
if (gates.length < 5) { fail++; console.log('  FAIL  只找到 ' + gates.length + ' 支閘：' + gates.join(', ')); }
for (const gate of gates) {
  for (const [name, html] of Object.entries(inputs)) {
    const payload = JSON.stringify({
      tool_name: 'mcp__claude_ai_Gmail__create_draft',
      tool_input: { to: ['a@b.c'], subject: 't', includeSignature: true, htmlBody: '<div dir="ltr">Hi X,<br>' + html, body: 'Hi X,\nx' },
    });
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(HOOKS, gate)], { input: payload, encoding: 'utf8', timeout: 20000, env });
    const ms = Date.now() - t0;
    // 閘一啟動就當掉也會「很快」，所以要同時確認正常結束
    if (ms < LIMIT_MS && r.status === 0 && !r.error && !/Error:/.test(r.stderr || '')) pass++;
    else { fail++; console.log('  FAIL  ' + gate + ' ← 大量 ' + name + '：' + ms + 'ms status=' + r.status + ' ' + String(r.stderr || r.error || '').slice(0, 200)); }
  }
}
try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) { /* 暫存目錄留著也無妨 */ }

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
