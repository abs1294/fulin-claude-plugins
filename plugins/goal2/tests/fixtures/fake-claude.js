#!/usr/bin/env node
// 測試用假引擎（GOAL2_CLAUDE_BIN 指到這裡）：印 init → 睡 FAKE_SLEEP_MS → 印收尾與 result，exit 0。
// 不碰網路（參數只在設了 FAKE_ARGV_OUT 時寫出）；session_id 固定字串，transcript 找不到 → runner 判 unverified（測的是啟動／等待／回報，不是判定）。
// FAKE_STEPS：照劇本寫子程序 transcript（測空轉煞車），例 "unmet,tool,unmet,met"；每步間隔 FAKE_STEP_MS（預設 300）；FAKE_SID 指定 session id。
'use strict';
const ms = Number(process.env.FAKE_SLEEP_MS || 1000);
// FAKE_ARGV_OUT：把收到的參數寫到這個檔（測 --model 有沒有帶對）
if (process.env.FAKE_ARGV_OUT) require('fs').writeFileSync(process.env.FAKE_ARGV_OUT, JSON.stringify(process.argv.slice(2)));
const SID = process.env.FAKE_SID || 'fake-engine-session';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'system', subtype: 'init', session_id: SID, timestamp: new Date().toISOString() });
out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Goal set: fake' }] }, timestamp: new Date().toISOString() });
if (process.env.FAKE_STEPS) {
  const fs = require('fs'), path = require('path'), os = require('os');
  const dir = path.join(os.homedir(), '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
  const line = (o) => fs.appendFileSync(path.join(dir, SID + '.jsonl'), JSON.stringify(o) + '\n');
  const goal = (x) => line({ type: 'attachment', attachment: { type: 'goal_status', ...x } });
  goal({ sentinel: true, met: false, condition: 'fake' });
  process.env.FAKE_STEPS.split(',').forEach((s, i) => setTimeout(() => {
    if (s === 'tool') line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
    else { line({ type: 'assistant', message: { content: [{ type: 'text', text: '還在等' }] } }); goal({ met: s === 'met', reason: s === 'met' ? 'ok' : '信還在草稿，第 ' + (i + 1) + ' 次' }); }
  }, (i + 1) * Number(process.env.FAKE_STEP_MS || 300)));
}
setTimeout(() => {
  out({ type: 'assistant', message: { content: [{ type: 'text', text: '做完了（假引擎）' }] }, timestamp: new Date().toISOString() });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '做完了（假引擎）', total_cost_usd: 0 });
  process.exit(0);
}, ms);
