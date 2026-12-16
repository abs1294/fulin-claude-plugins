#!/usr/bin/env node
/**
 * stale-draft 閘的測試 — 改既有草稿前必須先讀回
 *
 * 由來：2026-10-20 實案。使用者在 Gmail 介面刪掉草稿裡的 repo 表格、改了小標，
 * 下一輪模型照自己上次送出的 htmlBody 重組再 update_draft，表格原樣寫回。
 *
 * 這組測試實跑兩支 hook 子程序（posttool 記帳／銷帳、PreToolUse 擋下），
 * 把 USERPROFILE／HOME 指到暫存目錄，狀態檔不碰真實家目錄：
 *   1. 沒寫過的草稿 → update_draft 放行（沒有「上一版」可覆蓋）
 *   2. create_draft／update_draft 成功後 → 下一次 update_draft 擋下
 *   3. get_draft 不帶 htmlBody（MINIMAL／PLAIN_TEXT）→ 仍擋
 *   4. get_draft 帶 htmlBody → 放行；放行後再寫一次 → 又要讀
 *   5. 寫入失敗（isError）不記帳；壞輸入放行
 *   6. 2026-11-13 實案：同信串／同主旨還有沒讀回的舊草稿 → create_draft 擋；
 *      沒讀回就 delete_draft 擋；讀回或刪除成功後銷帳放行
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOKS = path.join(__dirname, '..');
const PRE = path.join(HOOKS, 'gmail-draft-stale-gate.js');
const POST = path.join(HOOKS, 'gmail-draft-posttool-gate.js');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-stale-'));
const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });

let pass = 0, fail = 0;
function check(desc, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log('  PASS  ' + desc); }
  else { fail++; console.log('  FAIL  ' + desc + '\n        got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want)); }
}

function run(script, input) {
  const r = spawnSync('node', [script], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 10000, env,
  });
  if (r.error) throw r.error;
  return r.stdout || '';
}

function pre(draftId, tool) {
  const out = run(PRE, { tool_name: 'mcp__claude_ai_Gmail__' + (tool || 'update_draft'), tool_input: { draftId, htmlBody: '<div dir="ltr">x</div>' } });
  try {
    const o = JSON.parse(out);
    return (o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision === 'deny') ? 'deny' : 'allow';
  } catch (_) { return 'allow'; }
}

function post(tool, toolInput, result, opts) {
  const tr = Object.assign({ type: 'text', text: JSON.stringify(result) }, (opts && opts.isError) ? { isError: true } : {});
  run(POST, { tool_name: 'mcp__claude_ai_Gmail__' + tool, tool_input: toolInput, tool_use_id: 'u' + Math.random(), tool_response: tr });
}

function stateHas(key) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'deliver-report', 'draft-link-gate', 'warned.json'), 'utf8'));
    return Array.isArray(o.warned) && o.warned.indexOf(key) !== -1;
  } catch (_) { return false; }
}

console.log('=== 沒寫過的草稿 ===');
check('沒有任何記號 → update_draft 放行', pre('r-unknown'), 'allow');
check('壞 JSON → 放行', (() => { const out = run(PRE, '{not json'); return out ? 'something' : 'allow'; })(), 'allow');
check('沒有 draftId → 放行', (() => {
  const out = run(PRE, { tool_name: 'mcp__claude_ai_Gmail__update_draft', tool_input: {} });
  return out ? 'something' : 'allow';
})(), 'allow');

console.log('=== 寫入後沒讀回 → 擋 ===');
post('create_draft', { subject: 'hi', htmlBody: '<div dir="ltr">v1</div>' }, { id: 'r1', messageId: 'm1', threadId: 't1' });
check('create_draft 成功後狀態檔記了 stale:r1', stateHas('stale:r1'), true);
check('接著 update_draft r1 → deny', pre('r1'), 'deny');
check('同時 create_draft 不被擋', pre('r1', 'create_draft'), 'allow');
check('別封草稿 r2 不受影響', pre('r2'), 'allow');

console.log('=== 讀回不帶 htmlBody 不算 ===');
post('get_draft', { draftId: 'r1', messageFormat: 'MINIMAL' }, { id: 'r1', subject: 'hi', snippet: 'v1' });
check('MINIMAL 讀回後仍 deny', pre('r1'), 'deny');
post('get_draft', { draftId: 'r1', messageFormat: 'PLAIN_TEXT' }, { id: 'r1', plaintextBody: 'v1' });
check('PLAIN_TEXT（只有 plaintextBody）讀回後仍 deny', pre('r1'), 'deny');

console.log('=== 讀回帶 htmlBody → 放行；再寫又要讀 ===');
post('get_draft', { draftId: 'r1', messageFormat: 'FULL_CONTENT' }, { id: 'r1', htmlBody: '<div dir="ltr">v1 使用者改過</div>', plaintextBody: 'v1' });
check('FULL_CONTENT 讀回後狀態檔已銷 stale:r1', stateHas('stale:r1'), false);
check('讀回後 update_draft r1 → allow', pre('r1'), 'allow');
post('update_draft', { draftId: 'r1', htmlBody: '<div dir="ltr">v2</div>' }, { id: 'r1', messageId: 'm2', threadId: 't1' });
check('update_draft 成功後再次記 stale:r1', stateHas('stale:r1'), true);
check('沒再讀回就第二次 update_draft → deny', pre('r1'), 'deny');

console.log('=== 寫入失敗不記帳 ===');
post('update_draft', { draftId: 'r3', htmlBody: '<div dir="ltr">x</div>' }, { error: 'quota exceeded' }, { isError: true });
check('isError 的 update_draft 不記 stale:r3', stateHas('stale:r3'), false);
check('r3 update_draft 放行', pre('r3'), 'allow');

function preWith(tool, toolInput) {
  const out = run(PRE, { tool_name: 'mcp__claude_ai_Gmail__' + tool, tool_input: toolInput });
  try {
    const o = JSON.parse(out);
    return (o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision === 'deny') ? 'deny' : 'allow';
  } catch (_) { return 'allow'; }
}

console.log('=== 2026-11-13 實案：開新草稿再刪舊的，繞過 update_draft 閘 ===');
// 回覆草稿：replyToMessageId 是原信 id，回傳 threadId 與它相同（第一封信的 message id＝thread id）
post('create_draft', { replyToMessageId: '1a1ceea9582b7a0d', subject: 'RE: 環境設定', htmlBody: '<div>Dear Tina 您好，<br>v1</div>' },
  { id: 'rA', messageId: 'mA', threadId: '1a1ceea9582b7a0d' });
check('建立後記了 staleref thread', stateHas('staleref:rA|thread=1a1ceea9582b7a0d'), true);
check('建立後記了 staleref reply', stateHas('staleref:rA|reply=1a1ceea9582b7a0d'), true);
check('建立後記了 staleref subj（剝掉 RE:）', stateHas('staleref:rA|subj=環境設定'), true);
check('沒讀回就在同信串 create_draft → deny',
  preWith('create_draft', { replyToMessageId: '1a1ceea9582b7a0d', subject: 'RE: 環境設定', htmlBody: '<div>v2</div>' }), 'deny');
check('只有主旨相同（RE:/Re：大小寫與全形冒號）也 deny',
  preWith('create_draft', { subject: 'Re：環境設定', htmlBody: '<div>v2</div>' }), 'deny');
check('replyToMessageId 對上舊草稿的 threadId 也 deny',
  preWith('create_draft', { replyToMessageId: '1a1ceea9582b7a0d', subject: '別的主旨', htmlBody: '<div>v2</div>' }), 'deny');
check('不相干的信（不同信串、不同主旨）→ allow',
  preWith('create_draft', { replyToMessageId: 'zzz', subject: 'RE: 別的事', htmlBody: '<div>x</div>' }), 'allow');
check('沒讀回就 delete_draft rA → deny', preWith('delete_draft', { draftId: 'rA' }), 'deny');
check('不認識的草稿 delete_draft → allow', preWith('delete_draft', { draftId: 'r-nobody' }), 'allow');

post('get_draft', { draftId: 'rA', messageFormat: 'MINIMAL' }, { id: 'rA', snippet: 'v1' });
check('MINIMAL 讀回不算 → create_draft 仍 deny',
  preWith('create_draft', { replyToMessageId: '1a1ceea9582b7a0d', subject: 'RE: 環境設定' }), 'deny');

post('get_draft', { draftId: 'rA', messageFormat: 'FULL_CONTENT' }, { id: 'rA', htmlBody: '<div>使用者刪掉稱謂後的 v1</div>' });
check('FULL_CONTENT 讀回後 staleref 一併銷掉', stateHas('staleref:rA|subj=環境設定'), false);
check('讀回後同信串 create_draft → allow',
  preWith('create_draft', { replyToMessageId: '1a1ceea9582b7a0d', subject: 'RE: 環境設定' }), 'allow');
check('讀回後 delete_draft rA → allow', preWith('delete_draft', { draftId: 'rA' }), 'allow');

console.log('=== 刪除成功就銷帳，不讓已刪的舊稿誤擋 ===');
post('create_draft', { subject: 'RE: 會議記錄', htmlBody: '<div>x</div>' }, { id: 'rB', messageId: 'mB', threadId: 'tB' });
check('rB 建立後 create 同主旨 → deny', preWith('create_draft', { subject: '會議記錄' }), 'deny');
post('delete_draft', { draftId: 'rB' }, {});
check('delete_draft 成功後 stale:rB 已銷', stateHas('stale:rB'), false);
check('delete_draft 成功後 staleref 已銷', stateHas('staleref:rB|subj=會議記錄'), false);
check('刪除後 create 同主旨 → allow', preWith('create_draft', { subject: '會議記錄' }), 'allow');
post('create_draft', { subject: 'RE: 失敗案', htmlBody: '<div>x</div>' }, { id: 'rC', messageId: 'mC', threadId: 'tC' });
post('delete_draft', { draftId: 'rC' }, { error: 'not found' }, { isError: true });
check('delete_draft 失敗不銷帳', stateHas('stale:rC'), true);

process.stdout.write('=== 2026-11-24 實案：草稿已被使用者寄出，get_draft 回找不到 → 銷帳解死結 ===\n');
post('create_draft', { replyToMessageId: 'orig9', subject: 'RE: 已寄出案', htmlBody: '<div>x</div>' }, { id: 'rS', messageId: 'mS', threadId: 'orig9' });
check('rS 建立後同信 create → deny（死結前提）', preWith('create_draft', { replyToMessageId: 'orig9', subject: 'RE: 已寄出案' }), 'deny');
{
  const tr = { isError: true, content: [{ type: 'text', text: 'The requested draft could not be found.' }] };
  run(POST, { tool_name: 'mcp__claude_ai_Gmail__get_draft', tool_input: { draftId: 'rS', messageFormat: 'FULL_CONTENT' }, tool_use_id: 'uS', tool_response: tr });
}
check('get_draft 回找不到 → stale:rS 已銷', stateHas('stale:rS'), false);
check('get_draft 回找不到 → staleref 已銷', stateHas('staleref:rS|subj=已寄出案'), false);
check('銷帳後同信 create_draft → allow', preWith('create_draft', { replyToMessageId: 'orig9', subject: 'RE: 已寄出案' }), 'allow');
post('create_draft', { subject: 'RE: 配額案', htmlBody: '<div>x</div>' }, { id: 'rQ', messageId: 'mQ', threadId: 'tQ' });
post('get_draft', { draftId: 'rQ', messageFormat: 'FULL_CONTENT' }, { error: 'quota exceeded' }, { isError: true });
check('get_draft 因配額失敗（不是找不到）不銷帳', stateHas('stale:rQ'), true);
{
  const t = { isError: true, content: [{ type: 'text', text: 'Request failed with status 404: quota exceeded, resource not found for project' }] };
  run(POST, { tool_name: 'mcp__claude_ai_Gmail__get_draft', tool_input: { draftId: 'rQ' }, tool_use_id: 'uQ2', tool_response: t });
}
check('錯誤訊息含 404／not found 但不是草稿不存在 → 不銷帳', stateHas('stale:rQ'), true);
{
  const t = { isError: true, content: [{ type: 'text', text: '找不到這份草稿' }] };
  run(POST, { tool_name: 'mcp__claude_ai_Gmail__get_draft', tool_input: { draftId: 'rQ' }, tool_use_id: 'uQ3', tool_response: t });
}
check('中文「找不到這份草稿」→ 銷帳', stateHas('stale:rQ'), false);

process.stdout.write('=== 2026-12-16 實案：失敗的呼叫走 PostToolUseFailure（只有 error 字串、沒有 tool_response）===\n');
function failure(tool, toolInput, errorText) {
  run(POST, { hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__claude_ai_Gmail__' + tool, tool_input: toolInput, tool_use_id: 'f' + Math.random(), error: errorText });
}
post('create_draft', { replyToMessageId: 'orig10', subject: 'RE: 失敗事件案', htmlBody: '<div>x</div>' }, { id: 'rF', messageId: 'mF', threadId: 'orig10' });
check('rF 建立後同信 create → deny（死結前提）', preWith('create_draft', { replyToMessageId: 'orig10', subject: 'RE: 失敗事件案' }), 'deny');
failure('get_draft', { draftId: 'rF', messageFormat: 'FULL_CONTENT' }, 'The requested draft could not be found.');
check('PostToolUseFailure：get_draft 找不到 → stale:rF 已銷', stateHas('stale:rF'), false);
check('PostToolUseFailure：get_draft 找不到 → staleref 已銷', stateHas('staleref:rF|subj=失敗事件案'), false);
check('銷帳後同信 create_draft → allow', preWith('create_draft', { replyToMessageId: 'orig10', subject: 'RE: 失敗事件案' }), 'allow');
post('create_draft', { subject: 'RE: 失敗事件配額案', htmlBody: '<div>x</div>' }, { id: 'rG', messageId: 'mG', threadId: 'tG' });
failure('get_draft', { draftId: 'rG' }, 'Request failed with status 404: quota exceeded, resource not found for project');
check('PostToolUseFailure：配額錯誤含 404 → 不銷帳', stateHas('stale:rG'), true);
failure('get_draft', { draftId: 'rG' }, '找不到這份草稿');
check('PostToolUseFailure：中文找不到草稿 → 銷帳', stateHas('stale:rG'), false);
post('create_draft', { subject: 'RE: 失敗事件刪除案', htmlBody: '<div>x</div>' }, { id: 'rH', messageId: 'mH', threadId: 'tH' });
failure('delete_draft', { draftId: 'rH' }, 'The requested draft could not be found.');
check('PostToolUseFailure：delete_draft 失敗不銷帳（只有 get_draft 找不到才銷）', stateHas('stale:rH'), true);
run(POST, { hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__claude_ai_Gmail__create_draft', tool_input: { subject: 'RE: 不覆蓋案', htmlBody: '<div>x</div>' }, tool_use_id: 'uI', tool_response: { type: 'text', text: JSON.stringify({ id: 'rI', messageId: 'mI', threadId: 'tI' }) }, error: 'x' });
check('已有 tool_response 時不因 error 欄位被覆蓋成失敗（照常記帳）', stateHas('stale:rI'), true);
check('hooks.json 掛了 PostToolUseFailure → posttool 閘', (() => {
  const h = JSON.parse(fs.readFileSync(path.join(HOOKS, 'hooks.json'), 'utf8')).hooks.PostToolUseFailure || [];
  return h.some((e) => /get_draft/.test(e.matcher) && e.hooks.some((x) => /gmail-draft-posttool-gate\.js/.test(x.command)));
})(), true);

console.log('=== 狀態檔壞掉 → 放行（fail-open） ===');
fs.writeFileSync(path.join(home, '.claude', 'deliver-report', 'draft-link-gate', 'warned.json'), '\uFEFF{broken', 'utf8');
check('狀態檔不是 JSON → update_draft r1 放行', pre('r1'), 'allow');

try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) { /* 暫存目錄留著也無妨 */ }

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
