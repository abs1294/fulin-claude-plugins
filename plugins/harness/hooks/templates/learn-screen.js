#!/usr/bin/env node
// harness-kind: cli（學習迴路的篩選；learn-reflect.js 做完反思後 require 呼叫，也能單獨當 CLI 跑，不是 hook、不接線）
/**
 * 問使用者之前先篩：把還沒篩過的紅區提案（規則、hook、升格…）交給背景 Claude 對照專案現有的規則與當時的對話，
 * 淘汰重複的、已經有規則的、同一件事算兩次的、一次性的；留下的要寫出「加在哪個檔、規則全文」才會變成 pending（等使用者回答）。
 * 順便把以前因 MEMORY.md 放滿而沒寫的筆記（flags 帶 index-full）比對一次，不重複的補寫進去。
 *
 * 【範本】由 /harness:init 複製到目標專案 `.claude/hooks/`，之後歸該專案自治（可自改；plugin 更新不會自動同步）。
 * CLI：
 *   node learn-screen.js                     照每日上限跑（同背景）
 *   node learn-screen.js --all               不看每日上限，篩到沒有為止（第一次導入、清積壓時用）
 *   node learn-screen.js --dry-run [--all]   只印判定，不改任何檔、不算每日上限
 * 結束碼：0 完成（含沒東西可篩）；1 有批次失敗；2 用法錯。
 *
 * 模型只給判定，能不能算數由程式決定（judge）：
 * - 說「已經有規則／已有筆記」要附檔名與那一句原文，程式在沙箱裡找得到才算；
 * - 說「使用者不要過」要附那一筆的編號，而且那一筆真的是駁回；
 * - 留下來的要有專案內的檔名、規則全文、白話說明，不含帳密、注入、外洩樣式，且全文還不在目標檔裡；
 * - 判定不合格的維持 unscreened 下次再篩，滿 3 次（learn-lib.js 的 SCREEN_MAX_TRIES）就停下來，由開場回報講「篩不出來」，不會默默消失。
 * 沒有淘汰的筆數限制，淘汰的都留在 pending.json（status screened-out、screen.reason），learn-pending.js list --screened 看得到，使用者可以翻案核可。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./learn-lib.js');

// ── init 填空區 ──────────────────────────────────────────────────────────────
// 篩選模型；一批幾筆；每批花費上限（美元）與逾時（毫秒）；背景每天最多叫幾次。
const MODEL = 'sonnet';
const BATCH = 6;
const BUDGET_USD = 1.5;
const TIMEOUT = 10 * 60 * 1000;
const MAX_CALLS_PER_DAY = 3;
// 每筆出處前後各帶幾筆對話、每筆最多幾字。
const AROUND = 8;
const EXCERPT_MAX = 500;
// ────────────────────────────────────────────────────────────────────────────

const PROMPT_FILE = path.join(__dirname, 'learn-screener-prompt.md');
const RULE_MAX = 2500;
const DROP_CODES = { covered: '已經有規則', noted: '筆記就夠了', 'same-incident': '同一件事算了兩次', 'one-off': '一次性的事', declined: '你不要過', obsolete: '已經不成立' };
const { needsScreen, isStuckNote: isStuck, isRedItem: isRed } = lib;

// ── 沙箱：反思那份（memory、知識筆記）再加現有規則 ──
function addRules(P, sb) {
  const add = (abs, rel) => {
    try { if (!fs.statSync(abs).isFile() || !lib.realInside(abs, [P.root])) return; } catch { return; }
    const dst = path.join(sb.dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(abs, dst);
    sb.files.push(rel.replace(/\\/g, '/'));
  };
  const walk = (dir, rel, re, depth) => {
    let list = []; try { list = fs.readdirSync(dir); } catch { return; }
    for (const n of list) {
      // 變更紀錄不是規則：上面寫「已加入」不代表規則檔裡真的有
      if (n === 'node_modules' || n.startsWith('.git') || /^changelog|\.changelog\.md$/i.test(n)) continue;
      const abs = path.join(dir, n), r = rel + '/' + n;
      let st; try { st = fs.statSync(abs); } catch { continue; }
      if (st.isDirectory()) { if (depth > 0) walk(abs, r, re, depth - 1); } else if (re.test(n)) add(abs, r);
    }
  };
  add(path.join(P.root, 'CLAUDE.md'), 'CLAUDE.md');
  add(path.join(P.root, '.claude', 'CLAUDE.md'), '.claude/CLAUDE.md');
  walk(path.join(P.root, '.claude', 'rules'), '.claude/rules', /\.md$/i, 3);
  walk(path.join(P.root, '.claude', 'agents'), '.claude/agents', /\.md$/i, 2);
  walk(path.join(P.root, '.claude', 'skills'), '.claude/skills', /\.md$/i, 4);
  walk(P.hooks, '.claude/hooks', /\.js$/i, 0);
  walk(P.harness, '.claude/harness', /^0.*\.md$/i, 0);
}
// 出處前後的對話，寫成 evidence/<id>.md 給它讀；找不到紀錄檔就照實寫
function writeEvidence(P, sb, it) {
  const known = Object.keys(lib.readJson(P.watermarks, {}) || {});
  const out = [];
  for (const e of it.evidence || []) {
    const m = String(e).match(/^(.+\.jsonl):(\d+)$/);
    if (!m) continue;
    const file = known.find((k) => path.basename(k) === m[1] && fs.existsSync(k)) || path.join(path.dirname(P.memoryDir), path.basename(m[1]));
    out.push('## ' + e);
    if (!fs.existsSync(file)) { out.push('（找不到這份對話紀錄）'); continue; }
    const at = Number(m[2]), near = [];
    let no = 0, after = 0, when = '';
    // 出處前後各 AROUND 筆有內容的紀錄（行號差很多時中間多半是工具結果）
    lib.readLineBatches(file, (batch) => {
      for (const l of batch) {
        no++;
        if (after >= AROUND || no < at - 400) continue;
        for (const x of lib.extractEntries([l], no)) {
          if (x.line <= at) { near.push(x); if (x.line < at) while (near.length > AROUND + 1) near.shift(); } else { near.push(x); after++; }
        }
        if (no === at) { try { when = JSON.parse(l).timestamp || ''; } catch {} }
      }
    });
    out.push('時間：' + (when || '不明'));
    for (const x of near) {
      if (lib.scanSecrets(x.text).length) { out.push('L' + x.line + ' [' + lib.KIND_LABEL[x.kind] + '] （這一筆含像帳密的內容，不提供）'); continue; }
      const c = [...x.text]; out.push('L' + x.line + ' [' + lib.KIND_LABEL[x.kind] + '] ' + (c.length > EXCERPT_MAX ? c.slice(0, EXCERPT_MAX).join('') + '…' : x.text));
    }
  }
  const rel = 'evidence/' + it.id + '.md';
  fs.mkdirSync(path.join(sb.dir, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(sb.dir, rel), out.join('\n') + '\n', 'utf8');
  sb.files.push(rel);
}

const flat = (s) => String(s || '').replace(/\s+/g, '');
const inside = (rel) => typeof rel === 'string' && !!rel.trim() && !/^([a-zA-Z]:|[\\/~])/.test(rel) && !rel.split(/[\\/]/).includes('..');
// 模型給的路徑正規化（./ 開頭、反斜線）；不在專案內回 null
const relOf = (rel) => { if (!inside(rel)) return null; const n = path.posix.normalize(rel.trim().replace(/\\/g, '/')); return n === '.' || n.endsWith('/') ? null : n; };
const readFileText = (abs) => { try { return fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; } };
// 一筆判定合不合格；回傳 { drop } | { ask } | { write } | { bad: 原因 }
function judge(v, it, sbDir, items, root) {
  if (!v || typeof v !== 'object') return { bad: '沒有回這一筆' };
  const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
  if (!reason) return { bad: '沒有寫理由' };
  const texts = [reason, v.what_happened, v.cite && v.cite.quote, v.rule && v.rule.text, v.rule && v.rule.where].filter((x) => typeof x === 'string').join('\n');
  if (lib.scanSecrets(texts).length || lib.scanInjection(texts) || lib.scanExfil(texts)) return { bad: '內容命中帳密、注入或外洩樣式' };
  if (v.verdict === 'drop') {
    if (!DROP_CODES[v.code]) return { bad: '淘汰原因不在清單' };
    if (v.code === 'covered' || v.code === 'noted') {
      const c = v.cite || {};
      const q = flat(c.quote), rel = relOf(c.file);
      if (!rel || [...q].length < 8 || /^evidence\//i.test(rel) || !flat(readFileText(path.join(sbDir, rel))).includes(q)) return { bad: '說已經有了，但引的那一句在檔案裡找不到' };
    }
    if (v.code === 'declined' && !items.some((x) => x.id === v.declined_id && x.status === 'rejected')) return { bad: '說使用者不要過，但找不到那一筆駁回' };
    return { drop: { code: v.code, reason, cite: v.cite && v.cite.file ? { file: v.cite.file, quote: v.cite.quote } : null,
      declinedId: v.code === 'declined' ? v.declined_id : undefined } };
  }
  if (isStuck(it)) return v.verdict === 'write' ? { write: { reason } } : { bad: '判定要是 write 或 drop' };
  if (v.verdict !== 'ask') return { bad: '判定要是 ask 或 drop' };
  const r = v.rule || {};
  const file = relOf(r.file);
  const text = typeof r.text === 'string' ? r.text.trim() : '', what = typeof v.what_happened === 'string' ? v.what_happened.trim() : '';
  if (!file || !text || [...text].length > RULE_MAX || !what || typeof r.where !== 'string' || !r.where.trim()) return { bad: '缺檔名、位置、規則全文或白話說明' };
  // 有些檔不放進沙箱（例如 settings，可能有帳密），所以連專案裡的那一份也比
  const real = root ? path.join(root, file) : null;
  if ([path.join(sbDir, file), real && lib.realInside(real, [root]) ? real : null].some((f) => f && flat(readFileText(f)).includes(flat(text)))) return { bad: '規則全文已經在目標檔裡' };
  return { ask: { reason, what, file, where: r.where.trim(), text } };
}

function buildPrompt(batch, items, files) {
  const view = (it) => ({ id: it.id, type: isStuck(it) ? '擱置的筆記' : (it.type === 'promotion' ? '升格' : '規則提案'), topic: it.topic, target: it.target,
    occurrences: it.occurrences || (it.evidence || []).length, evidence: it.evidence, summary: it.summary, content: it.content });
  const no = items.filter((x) => x.status === 'rejected' && isRed(x)).slice(-80).map((x) => x.id + '｜' + (x.topic || '-') + '｜' + x.summary);
  const others = items.filter((x) => !batch.includes(x) && ((isRed(x) && ['approved', 'pending', 'unscreened'].includes(x.status)) || isStuck(x) && x.status === 'pending')).slice(-80)
    .map((x) => x.id + '｜' + x.status + '｜' + (x.topic || '-') + '｜' + x.summary);
  return ['=== 要篩的項目 ===', JSON.stringify(batch.map(view), null, 1),
    '=== 使用者駁回過的 ===', no.join('\n') || '（無）',
    '=== 其他已核可或還在排隊的 ===', others.join('\n') || '（無）',
    '=== 沙箱檔案清單 ===', files.join('\n'), '',
    '逐筆查證後，只回一個 JSON 陣列，' + batch.length + ' 筆各一個判定。'].join('\n');
}

function screen(root, opt) {
  const o = opt || {};
  const P = lib.paths(root);
  const out = { at: lib.nowIso(), asked: 0, dropped: 0, written: 0, bad: 0, calls: 0, costUsd: 0, error: null, note: '', items: [] };
  const load = () => (lib.readJson(P.pending, lib.emptyPending()).items || []);
  if (!load().some(needsScreen)) return out;
  const lock = path.join(P.learn, 'screen.lock');
  if (!lib.acquire(lock, 0, 45 * 60 * 1000)) { out.error = '另一個篩選正在跑'; return out; }
  const seen = new Set(), planned = o.dryRun ? new Set() : null;   // planned：試跑時已經排定要補寫的檔名
  try {
    const { callClaude, buildSandbox, extractArray } = require('./learn-reflect.js');
    const sys = lib.readText(PROMPT_FILE);
    while (sys !== null) {
      const items = load();
      const batch = items.filter((x) => needsScreen(x) && !seen.has(x.id)).slice(0, BATCH);
      if (!batch.length) break;
      const allowed = o.all || o.dryRun || lib.updateJson(P.learn, 'last-screen.json', {}, (d) => {
        if (d.date !== lib.today()) { d.date = lib.today(); d.calls = 0; }
        if (d.calls >= MAX_CALLS_PER_DAY) return false;
        d.calls++; return true;
      });
      if (!allowed) break;
      batch.forEach((x) => seen.add(x.id));
      try { fs.utimesSync(lock, new Date(), new Date()); } catch {}   // 批數多時總時間會超過殘留判定，每批更新一次鎖的時間
      const run = lib.newRunId();
      const sb = buildSandbox(P, run);
      try {
        addRules(P, sb);
        for (const it of batch) writeEvidence(P, sb, it);
        const c = callClaude({ dir: sb.dir, sys, prompt: buildPrompt(batch, items, sb.files), model: MODEL, budget: BUDGET_USD, timeout: TIMEOUT });
        out.calls++; out.costUsd += c.costUsd || 0;
        const arr = c.ok ? extractArray(c.result) : null;
        if (!arr) { out.error = c.ok ? '回覆裡找不到判定' : c.error; break; }   // 整批沒結果不算在 screenTries，下次再篩
        const verdicts = batch.map((it) => [it, judge(arr.find((v) => v && v.id === it.id), it, sb.dir, items, P.root)]);
        const landed = [], before = JSON.stringify(out);
        const apply = (pd) => { for (const [b, j] of verdicts) { const it = pd.items.find((x) => x.id === b.id); if (it && needsScreen(it)) out.items.push(settle(P, it, j, run, out, planned, pd.items, landed)); } };
        if (o.dryRun) apply({ items: JSON.parse(JSON.stringify(items)) });
        else lib.updateJson(P.learn, 'pending.json', lib.emptyPending(), apply, (e) => {
          // 清單沒存進去：這一批寫的筆記無從還原，放回原狀；計數也退回
          for (const w of landed.reverse()) {
            const left = w.undo();
            if (left) e.message += '；' + left;
            try { lib.appendLedger(P, { run, action: 'rollback', target: w.target, level: null, result: left ? 'failed' : 'ok', reason: '清單存不進去，' + (left || '已收回補寫的筆記') + '：' + e.message, reasonClass: 'io', evidence: [], topic: null, item: w.id }); } catch {}
          }
          Object.assign(out, JSON.parse(before));
        });
      } finally { try { fs.rmSync(sb.dir, { recursive: true, force: true }); } catch {} }
    }
    if (sys === null) out.error = '找不到 learn-screener-prompt.md';
  } catch (e) { out.error = String((e && e.message) || e); } finally { lib.release(lock); }
  if (!o.dryRun) {
    try {
      lib.updateJson(P.learn, 'last-screen.json', {}, (d) => {
        // 還沒回報過的累加，免得連跑兩次時前一次的結果沒人講
        const keep = d.reported === false ? d : {};
        for (const k of ['asked', 'dropped', 'written', 'bad']) d[k] = (keep[k] || 0) + out[k];
        d.at = out.at; d.error = out.error; d.note = out.note || keep.note || ''; d.costUsd = out.costUsd; d.reported = false;
      });
    } catch {}
  }
  return out;
}

// 把一筆判定落到項目上（it 直接改）；回傳給 CLI 印的一筆
function settle(P, it, j, run, out, dry, items, landed) {
  const row = { id: it.id, topic: it.topic, result: '', text: '' };
  const log = (action, reason) => { if (!dry) lib.appendLedger(P, { run, action, target: it.target, level: it.level, result: 'ok', reason, reasonClass: '-', evidence: it.evidence || [], topic: it.topic, item: it.id }); };
  const bad = (why) => { it.screenTries = (it.screenTries || 0) + 1; it.screenError = why; out.bad++; row.result = '篩不出來'; row.text = why; return row; };
  const drop = (d) => {
    it.status = 'screened-out'; it.screen = Object.assign({ verdict: 'drop', at: lib.nowIso(), run }, d);
    out.dropped++; row.result = '淘汰（' + DROP_CODES[d.code] + '）'; row.text = d.reason + (d.cite ? '〔' + d.cite.file + '：' + d.cite.quote + '〕' : (d.declinedId ? '〔' + d.declinedId + '〕' : ''));
    log('screen-out', d.code + (d.declinedId ? ' ' + d.declinedId : '') + '：' + d.reason);
    return row;
  };
  if (j.bad) return bad(j.bad);
  if (j.drop) return drop(j.drop);
  if (j.write) {
    const r = require('./learn-promote.js').landMemory(P, it, run, { items, dry });
    if (r.undo) landed.push({ id: it.id, target: it.target, undo: r.undo });
    if (r.refused) return drop({ code: 'declined', reason: r.text, cite: null, declinedId: r.refused });
    if (r.exists) return drop({ code: 'noted', reason: r.text, cite: null });
    if (!r.ok) return bad(r.text);
    it.screen = { verdict: 'write', at: lib.nowIso(), run, reason: j.write.reason };
    out.written++; row.result = '補寫進筆記'; row.text = j.write.reason;
    if (r.note) { out.note = r.note; row.text += '\n  ' + r.note; }
    return row;
  }
  const a = j.ask;
  it.original = { target: it.target, summary: it.summary, content: it.content };
  Object.assign(it, { status: 'pending', target: a.file, summary: a.what, content: a.text,
    screen: { verdict: 'ask', at: lib.nowIso(), run, reason: a.reason, where: a.where } });
  out.asked++; row.result = '要問使用者'; row.text = a.what + '\n  理由：' + a.reason + '\n  加在：' + a.file + '（' + a.where + '）\n' + a.text.split('\n').map((l) => '    ' + l).join('\n');
  log('screen-ask', a.reason);
  return row;
}

module.exports = { screen, judge, DROP_CODES };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some((a) => !['--all', '--dry-run'].includes(a))) { console.error('用法：node learn-screen.js [--dry-run] [--all]'); process.exit(2); }
  const r = screen(lib.rootOf(__dirname), { all: args.includes('--all'), dryRun: args.includes('--dry-run') });
  for (const x of r.items) console.log(x.id + '｜' + (x.topic || '-') + '｜' + x.result + '\n  ' + x.text);
  console.log('要問使用者 ' + r.asked + ' 筆、淘汰 ' + r.dropped + ' 筆、補寫 ' + r.written + ' 筆、篩不出來 ' + r.bad + ' 筆（叫模型 ' + r.calls + ' 次，$' + r.costUsd.toFixed(2) + '）'
    + (r.error ? '；中斷：' + r.error : '') + (args.includes('--dry-run') ? '〔試跑，沒有改任何檔〕' : ''));
  process.exit(r.error ? 1 : 0);
}
