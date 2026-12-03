#!/usr/bin/env node
/**
 * guard-qa-report — qa-webwright 的 SubagentStop hook：QA 回報閘。
 * qa-engineer 交回報告時，派工單【範圍展開】反向／終止分支格裡標為「適用」的每一種分支，回報都要逐條交代結果；
 * 寫 blocked／測不了的要附實跑證據。缺漏就擋下（decision:block，reason 交給 QA 本身當下一步指示）讓 QA 補做。
 * 派工閘（guard-qa-dispatch.js）只管「派出去」；本閘管「收回來」——兩閘的分支判定共用 lib/dispatch-judge.js。
 *
 * 啟動條件：專案 tests/e2e/qa-webwright.json 的 report_gate.enabled === true（**預設關閉**；hook.enabled=false 全關）；
 *   agent_type 符合 report_gate.agent_regex（預設 (^|:)qa-engineer$）。
 * 平台行為：輸入有 agent_type／agent_transcript_path／last_assistant_message／stop_hook_active；
 *   decision:"block" 讓 subagent 繼續跑並把 reason 當下一步指示；systemMessage 只給使用者看。
 *
 * 判準：
 *   1. 派工 prompt＝subagent transcript 第一則非 meta 的 user 文字訊息；切出【範圍展開】的反向／終止分支格，
 *      每種分支適用與否用 dispatch-judge 的 reverseKinds（退件與拒絕同一組）。
 *      派工單沒有【範圍展開】、反向格沒寫、或適用分支為 0 → 放行。派工單宣告不執行測試 → 放行。
 *   2. 回報＝last_assistant_message＋transcript 裡 SendMessage／SubagentHandback 的 message＋每輪收尾文字，
 *      再加上回報裡點名、且在本次派工後寫入的報告檔（絕對路徑 .md／.txt，< 400 KB，最多 3 份）。照抄派工單的行不算。
 *      收尾在等背景任務（有未完成的背景任務、收尾文字講等待）→ 這一下不是交回報，放行。
 *   3. 每個適用分支：回報要點名，且同一段要有結果字（綠／PASS／通過／FAIL＋原因／blocked＋原因）。
 *      blocked／測不了／未測／跳過 → 同一段要有實跑證據（錯誤原文、HTTP 狀態碼、exit code、SQL、pytest 輸出、log 檔、
 *      反引號包的指令或回應原文）；檔名:行號是程式碼引用、不是實跑證據。
 *      出現讀碼推論字眼（讀碼、看程式碼、推論、理論上、應該沒問題…）且沒有實跑證據 → 擋。
 *      派工列適用、回報改寫不適用 → 要附理由。
 *   4. 對齊類任務（派工單任務目標命中 compareGate）：回報要有逐項對照表（Markdown 表格，表頭點到欄位／元素、順序、
 *      值／行為、差異結論四軸，≥4 欄、≥2 列資料；派工單【對照表】順序列寫不適用時免順序軸）。
 *   5. 第二次以後仍不合格（stop_hook_active=true）：仍擋，但 reason 加出口——做不到就在回報開頭寫
 *      「【QA 回報閘未通過】<缺哪些分支、為什麼>」；回報含此標記時放行並發 systemMessage 給使用者。
 *   6. 讀不到 transcript／解析失敗：放行（fail-open），但發 systemMessage 告知，不靜默。
 *
 * 已知極限：結果字只驗有沒有、不驗真假；回報同一行寫兩種分支且沒用「；。」分開時共用同一段的結果字；
 *   transcript 非同步寫入，最後一刻的 SendMessage 可能還沒落檔（把逐條交代寫進最終訊息即可過）；
 *   對照表只驗形狀不驗窮舉；自承標記一開始就寫也會放行（但使用者看得到）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('./lib/qa-gate-common.js');
const J = require('./lib/dispatch-judge.js');

const MAX_OUT = 9000;
const MAX_FILES = 3;
const MARK = '【QA 回報閘未通過】';

// ── 派工端：反向／終止分支格 → 適用分支 ────────────────────────────────────────
// 格的切法對齊 dispatch-judge.js judgeScope（行首格名、可帶編號與粗體；同一行四格以「；」切）
function reverseCellOf(prompt) {
  for (const sec of J.sectionsOf(prompt, '範圍展開')) {
    const lines = [].concat(...[sec.head].concat(sec.body).map((l) => String(l).split(J.SCOPE_SPLIT)));
    let cell = null;
    for (const l of lines) {
      const t = J.SCOPE_LEAD(l);
      const slot = J.SCOPE_CELLS.findIndex((c) => c.re.test(t));
      if (slot === 1 && cell === null) { cell = [t.replace(J.SCOPE_CELLS[1].re, '').replace(/^[*_]+/, '').replace(/^\s*[:：]/, '')]; continue; }
      if (slot >= 0 && cell !== null) break;
      if (cell !== null) cell.push(l);
    }
    if (cell === null) {   // 沒寫格名、只寫編號：第 2 項
      let on = false;
      for (const l of lines) {
        const m = /^[ \t]{0,1}([1-4１-４])[.、．)）]\s*(.*)$/.exec(l);
        if (m) { if (on) break; if ('2２'.includes(m[1])) { on = true; cell = [m[2]]; } continue; }
        if (on) cell.push(l);
      }
    }
    if (cell !== null) {
      const noExec = J.NO_EXEC_HEAD.test(sec.head) && J.NO_EXEC_ORDER.test(prompt);
      return { text: cell.join('\n'), noExec };
    }
  }
  return null;
}
// 分支組（退件與拒絕同一組）與每種分支適用與否，判定來源＝dispatch-judge.js 的 REVERSE_GROUPS／reverseKinds
const GROUPS = J.REVERSE_GROUPS;
// 派工單列為適用（reverseKinds 的 applies＝'app'）的分支組
function applicableGroups(cellText) {
  let tpl = {};
  try { tpl = J.scopeTemplateHints(); } catch (e) { tpl = {}; }
  const { kinds } = J.reverseKinds(J.stripTemplateText(cellText, 1, { raws: tpl.raws }));
  return GROUPS.filter((g) => g.kinds.some((k) => kinds[k].applies === 'app'));
}

// ── 回報端 ─────────────────────────────────────────────────────────────────────
// 英文結果字分大小寫且要整字：程式碼裡的 `except: pass` 不是 PASS
const RESULT = /(?<![A-Za-z])(?:PASS(?:ED)?|FAIL(?:ED|S)?|XFAIL(?:ED)?|XPASS(?:ED)?|[Pp]ass(?:ed|es)|[Ff]ail(?:ed|s)|OK)(?![A-Za-z])|通過|綠(?!色)|紅燈|轉紅|🟢|🔴|🟡|✅|❌|✔|✗|失敗|如預期|符合預期/;
const OBSERVED = /擋下|被擋|攔下|導向|跳轉|轉址|一致|吻合|符合|正確|可見|看得到|看不到|不可點|可點擊?|消失|隱藏|不顯示|未顯示|實查(?:有|為|是)|讀回|(?<![A-Za-z])(?:(?:still\s+)?shows?|displayed|redirect(?:s|ed)?|is\s+(?:disabled|enabled|hidden|visible|blocked)|as\s+expected)(?![A-Za-z])/i;
// 「上一輪 blocked、本輪補跑」說的是上一輪的狀態，不是這次 blocked
const PRIOR_BLOCKED = /(?:上一?輪|前一?輪|上次|先前|之前|原本|原先)\s*(?:的\s*)?(?:blocked|未測|沒測|未執行|跳過)/gi;
const FAILWORD = /(?<![A-Za-z])(?:FAIL(?:ED|S)?|[Ff]ail(?:ed|s))(?![A-Za-z])|失敗|紅燈|轉紅|🔴|❌|✗/;
const BLOCKED = /blocked|測不了|無法(?:測|驗|執行|觸發|重現|造|跑)|做不到|未測|沒測|未執行|未驗|跳過|(?<![A-Za-z])skip(?:ped)?(?![A-Za-z])|擱置|卡住|受阻|阻塞|not\s+tested|未目視|未看到?|沒(?:有)?找到現成|找不到現成|畫面上沒(?:有)?(?:現成|可用)/i;
const NA_WORD = /不適用|(?<![A-Za-z])N\/?A(?![A-Za-z])|不涉及|無此(?:入口|路徑|分支)/i;
const INFER = /讀碼|讀程式|看程式碼?|看碼|從程式碼|依程式碼|程式碼(?:判斷|推論|確認|來看|上看|顯示)|靜態(?:判斷|分析|檢查|確認|審查)|推論|推斷|理論上|應該(?:沒問題|不會|會|是|可以|沒事)|code\s*review|by\s+inspection|看起來(?:沒問題|正常|對)/i;
// 實跑證據：HTTP 狀態、exit code、SQL、錯誤類別／原文、pytest 輸出、log／輸出檔、反引號裡的指令或回應
const RUN_EVIDENCE = [
  /(?:HTTP|status|狀態碼|回應碼|回傳|回(?:了)?|code)\s*[:：=]?\s*[1-5]\d\d(?!\d)/i,
  /(?<!\d)(?:200|201|204|302|400|401|403|404|405|409|415|422|429|500|502|503|504)(?!\d)\s*(?:[A-Za-z]|狀態|錯誤|回應)/,
  /exit\s*(?:code)?\s*[:=]?\s*-?\d+|退出碼\s*-?\d+|(?<![A-Za-z])rc\s*=\s*-?\d+|returncode/i,
  /(?<![A-Za-z])(?:SELECT|COUNT\s*\(|rows?\s+affected|sqlcmd)(?![A-Za-z])/i,
  /[A-Za-z]+(?:Error|Exception)(?![A-Za-z])(?=\s*[:：(]|\s+(?:at|in|from|was|is|raised|thrown)\b)|(?:拋|丟出?|噴|回)\s*`?[A-Za-z.]*(?:Error|Exception)|Traceback|ECONN[A-Z]+|ETIMEDOUT|ENOENT|Login failed|timed?\s*out after|錯誤訊息[:：「`"]|錯誤原文|error\s*[:：]/i,
  /\d+\s+(?:passed|failed|errors?|skipped|xfailed)(?![A-Za-z])|(?<![A-Za-z])(?:PASSED|FAILED|ERROR)(?:\s|$)|AssertionError|assert\s+\S/,
  /[\w\-]+\.(?:log|txt|png|jpg|har|json)(?![A-Za-z])|log\s*行|console\s*(?:error|log)|network\s*(?:請求|request|回應)/i,
  /`(?!\s*(?:N\/?A|TBD|TODO|none|null|skip(?:ped)?|blocked|n\/a)\s*`)[^`\n]*[A-Za-z0-9_.\-/]{4,}[^`\n]*`/i,
  /"code"\s*:\s*"?\w+|回應原文|network\s*原文|錯誤代碼\s*[:：]?\s*\w+/i,
];
const hasRunEvidence = (s) => RUN_EVIDENCE.some((re) => re.test(String(s)));
// 強證據（不含反引號與檔名兩條）：段落帶這些就等於寫出了觀察到的結果
const hasStrongEvidence = (s) => RUN_EVIDENCE.filter((re, i) => i !== 6 && i !== 7).some((re) => re.test(String(s)));
// 「不適用」的理由長度：拿掉分支名、結果字、空詞後的字數
const naReasonLen = (s) => J.reasonLen(String(s).replace(RESULT, ' ').replace(NA_WORD, ' '));

// 回報切段：每行再以「；。」切；含分支名的那一小段＋（是該行最後一段時）其後的縮排續行，最多 8 行
function segmentsFor(report, re) {
  const lines = String(report).split(/\r?\n/);
  const segs = [];
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(/(?<=[；;。])/);
    for (let p = 0; p < parts.length; p++) {
      if (!re.test(parts[p])) continue;
      // 同一行前面的總結句（「範圍展開四格：全綠。」）沒有點名其他分支時，算這一段的開頭
      const lead = parts.slice(0, p).join('');
      let seg = (lead && J.flatText(lead).length <= 40 && !GROUPS.some((g) => g.re.test(lead)) ? lead : '') + parts[p];
      if (p === parts.length - 1) {
        const ind = /^[ \t]*/.exec(lines[i])[0].length;
        const isItem = /^[ \t]*(?:[-*•+]|\d+[.)、．）]|#+|\|)/.test(lines[i]);
        for (let j = i + 1; j < lines.length && j <= i + 8; j++) {
          const l = lines[j];
          if (!l.trim()) break;
          const ind2 = /^[ \t]*/.exec(l)[0].length;
          const newItem = /^[ \t]*(?:[-*•+]|\d+[.)、．）]|#+|\|)/.test(l);
          if (/^\s*#/.test(l) || /^\s*\|/.test(l)) break;
          if (newItem && ind2 <= ind) break;
          if (!isItem && !newItem && ind2 <= ind && GROUPS.some((g) => g.re.test(l))) break;
          // 同層的下一行若是另一個標題句（「正向 PASS」「狀態序列：…」），不是這一段的續行
          if (ind2 <= ind && /^\s*(?:[*_]*[一-鿿A-Za-z（()）]{1,12}[*_]*\s*[：:]|(?:正向|反向|狀態序列|共用元件)|[一-鿿]{1,8}\s+(?:PASS|FAIL))/.test(l)) break;
          if (GROUPS.some((g) => g.re !== re && g.re.test(l)) && ind2 <= ind) break;
          seg += '\n' + l;
        }
      }
      segs.push(seg);
    }
  }
  return segs;
}
// 單段判定：回傳 null（合格）或缺失原因
function judgeSegment(seg) {
  const run = hasRunEvidence(seg);
  if (INFER.test(seg) && !run) return { rank: 4, why: '用讀碼／推論代替實測（「' + (INFER.exec(seg) || [''])[0] + '」），沒有實跑證據' };
  if (BLOCKED.test(String(seg).replace(PRIOR_BLOCKED, ' '))) return run ? null : { rank: 3, why: '寫 blocked／未測但沒附實跑證據（錯誤原文、HTTP 狀態、exit code、SQL 結果、log 行）——「環境不允許」「時間不足」不算' };
  if (NA_WORD.test(seg) && !RESULT.test(seg)) return naReasonLen(seg) >= 6 ? null : { rank: 2, why: '派工單列為適用，回報卻寫不適用且沒附理由' };
  // 觀察到的結果（「導向 /no-permission」「被擋下」）與實跑錯誤（`HTTPError 404`、collection error）本身就是結果
  if (OBSERVED.test(seg) || hasStrongEvidence(seg) || /collection error/i.test(seg)) return null;
  if (RESULT.test(seg)) {
    if (FAILWORD.test(seg) && !/PASS|[Pp]assed|通過|綠(?!色)|🟢|✅/.test(seg) && J.reasonLen(seg.replace(new RegExp(RESULT.source, 'g'), ' ')) < 4) return { rank: 1, why: '寫 FAIL 但沒附原因' };
    return null;
  }
  return { rank: 1, why: '有提到但沒寫結果（綠／PASS／FAIL＋原因／blocked＋證據）——只寫「已測」不算' };
}
function judgeReport(report, groups) {
  const bad = [];
  for (const g of groups) {
    const segs = segmentsFor(report, g.re);
    if (!segs.length) { bad.push({ group: g.name, why: '回報完全沒提到這個分支' }); continue; }
    const res = segs.map(judgeSegment);
    if (res.some((r) => r === null)) continue;
    const worst = res.sort((a, b) => b.rank - a.rank)[0];
    bad.push({ group: g.name, why: worst.why, quote: segs[0].split(/\r?\n/)[0].trim().slice(0, 60) });
  }
  return bad;
}
// ── 對齊類任務：回報要貼回逐項對照表（2026-10-08，03 矩陣 B10）────────────────────
// 派工單任務目標是對齊類（判定＝dispatch-judge.js 的 compareGate，與派工閘同一份）時，回報要有一張 Markdown 表格：
// 表頭點到「欄位／元素」「順序」「值／行為」「差異結論」四軸（值／行為軸也可用兩邊各一欄代替）、至少 4 欄、至少 2 列資料。派工單【對照表】的順序列寫不適用＋理由時免順序軸。
// 只認表格：逐項對照要能逐列對帳，散文描述「兩邊一致」正是 B10 要防的目測結論。
// 值／行為軸：表頭有值類字眼，或除了欄位／順序／結論欄之外還有 2 欄以上（兩邊各一欄，欄內放該側的值）
const CMP_AXES = [
  { name: '欄位／元素', re: /欄位|元素|項目|欄名|屬性|鍵|(?<![A-Za-z])(?:key|column|field)(?![A-Za-z])|表頭|規則|檢核|列舉|enum|頁面|元件/i },
  { name: '順序', re: /順序|序|位置|#|(?<![A-Za-z])(?:No\.?|index|order)(?![A-Za-z])|第幾/i },
  { name: '值／行為', re: /值|行為|內容|顯示|型別|格式|文字|回傳/, sides: true },
  { name: '差異結論', re: /差異|結論|一致|判定|相同|比對|吻合|處置/ },
];
const axisOk = (a, header) => a.re.test(header.join(' '))
  || (a.sides && header.filter((h) => !CMP_AXES.some((x) => !x.sides && x.re.test(h))).length >= 2);
// 回報裡的 Markdown 表格：[{ header: [欄名], rows: 資料列數 }]
function mdTables(report) {
  const out = [];
  const lines = String(report).split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^\s*\|.*\|\s*$/.test(lines[i]) || !/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) continue;
    let j = i + 2;
    while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) j++;
    out.push({ header: cells(lines[i]), rows: j - i - 2 });
    i = j - 1;
  }
  return out;
}
// 只驗表格本身（不看派工單）：回傳 null（有合格的逐項對照表）或 { why }；主對話的對齊閘也用這一份
function tableCheck(rep, orderNA) {
  const axes = CMP_AXES.filter((a) => !(orderNA && a.name === '順序'));
  const tables = mdTables(rep);
  const scored = tables.map((t) => ({ t, miss: axes.filter((a) => !axisOk(a, t.header)).map((a) => a.name), small: t.header.length < 4 || t.rows < 2 }));
  if (scored.some((s) => !s.miss.length && !s.small)) return null;
  const best = scored.sort((a, b) => a.miss.length - b.miss.length)[0];
  const why = !tables.length ? '回報沒有逐項對照表（Markdown 表格）'
    : '回報的表格不是逐項對照表：' + (best.miss.length ? '表頭缺「' + best.miss.join('」「') + '」' : '') + (best.small ? (best.miss.length ? '；' : '') + '至少要 4 欄、2 列資料' : '');
  return { why };
}
// 回傳 null（不適用或合格）或 { group: '對照表', why, cmp: true }
function compareCheck(prompt, rep) {
  const cg = J.compareGate(prompt);
  if (!cg) return null;
  const miss = tableCheck(rep, cg.orderNA);
  if (!miss) return null;
  return { group: '對照表', why: miss.why, cmp: true, quote: '任務目標命中「' + cg.hits[0].match + '」' };
}
// 整體判定（cases／語料校準共用）：{ skip: 原因 } 或 { groups, bad }
// 反向分支判定（evaluateReverse）之外，再加對照表判定；對照表合格或不適用時結果與只判反向分支相同
function evaluate(prompt, report) {
  const r = evaluateReverse(prompt, report);
  const cell = reverseCellOf(prompt);
  if (cell && cell.noExec) return r;
  const pf = J.flatText(prompt);
  const rep = String(report).split(/\r?\n/).filter((l) => { const f = J.flatText(l); return f.length < 8 || !pf.includes(f); }).join('\n');
  const c = compareCheck(prompt, rep.split(MARK).join(' '));
  if (!c) return r;
  const out = { groups: r.groups || [], bad: (r.bad || []).concat([c]) };
  if (rep.includes(MARK)) out.marked = true;
  return out;
}
function evaluateReverse(prompt, report) {
  const cell = reverseCellOf(prompt);
  if (!cell) return { skip: '派工單沒有【範圍展開】反向／終止分支格' };
  if (cell.noExec) return { skip: '派工單宣告不執行測試' };
  const groups = applicableGroups(cell.text);
  if (!groups.length) return { skip: '派工單反向分支全不適用' };
  // 回報裡照抄派工單的行（「權限不足：…應導向 `/no-permission`」）不算交代——那是派工單的預期，不是結果
  const pf = J.flatText(prompt);
  const rep = String(report).split(/\r?\n/).filter((l) => { const f = J.flatText(l); return f.length < 8 || !pf.includes(f); }).join('\n');
  // 標記本身含「通過」二字，判定前拿掉，免得替同一行的分支背書
  if (rep.includes(MARK)) return { groups, bad: judgeReport(rep.split(MARK).join(' '), groups), marked: true };
  return { groups, bad: judgeReport(rep, groups) };
}

// ── transcript 讀取 ────────────────────────────────────────────────────────────
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n') : '');
// p 的實際位置（解開 symlink／junction 後）是否落在 roots 任一個目錄底下；Windows 不分大小寫
function underAny(p, roots) {
  const real = (x) => { try { return fs.realpathSync.native(x); } catch (_) { return path.resolve(x); } };
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const rp = fold(real(p));
  return roots.some((r) => {
    const base = fold(real(r)).replace(/[\\/]+$/, '');
    return !!base && (rp === base || rp.startsWith(base + path.sep));
  });
}

// opts.readRoots＝回報點名的報告檔只讀這些目錄底下的（另加系統暫存目錄）；沒給時用目前工作目錄
function fromTranscript(file, lastMsg, opts) {
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  const first = rows.find((o) => o.type === 'user' && !o.isMeta && o.message && textOf(o.message.content).trim()
    && !(Array.isArray(o.message.content) && o.message.content.some((c) => c && c.type === 'tool_result')));
  if (!first) throw new Error('transcript 找不到派工 prompt（第一則 user 文字訊息）');
  const parts = [];
  // 背景任務：subagent 等背景任務（run_in_background、逾時轉背景、Monitor）時會先結束 turn、完成通知再喚醒它繼續做——
  // 那一下不是交回報（「Waiting for the background pytest run…」→ end_turn → <task-notification> 喚醒）。
  // 啟動 ID 取自 tool_result 原文，完成取自通知的 <task-id>＋<status>
  const launched = new Set(), done = new Set();
  for (const o of rows) {
    if (o.type !== 'user' || !o.message) continue;
    const ct = o.message.content;
    if (Array.isArray(ct)) {
      for (const c of ct) {
        if (!c || c.type !== 'tool_result') continue;
        const t = typeof c.content === 'string' ? c.content : textOf(c.content);
        const m = /background with ID:\s*(\w+)|moved to the background \(ID:\s*(\w+)\)|Monitor started \(task\s+(\w+)/.exec(t);
        if (m) launched.add(m[1] || m[2] || m[3]);
      }
    }
    const t = textOf(ct);
    if (t.includes('<task-notification>')) {
      const re = /<task-id>(\w+)<\/task-id>[\s\S]*?<status>(\w+)<\/status>/g;
      let n;
      while ((n = re.exec(t))) done.add(n[1]);
    }
  }
  const pending = Array.from(launched).filter((x) => !done.has(x));
  // 每一輪的收尾文字：串流拆塊時 stop_reason 常是 null，故以「下一則非 tool_result 的 user 訊息（新指示、hook 回饋）或檔尾」
  // 之前的最後一段 assistant 文字當該輪結論
  let lastText = '';
  for (const o of rows) {
    if (o.type === 'user' && o.message && !(Array.isArray(o.message.content) && o.message.content.some((c) => c && c.type === 'tool_result'))) {
      if (lastText) parts.push(lastText);
      lastText = '';
      continue;
    }
    if (o.type !== 'assistant' || !o.message || !Array.isArray(o.message.content)) continue;
    const tx = textOf(o.message.content);
    if (tx.trim()) lastText = tx;
    for (const c of o.message.content) {
      if (c && c.type === 'tool_use' && /^(?:SendMessage|SubagentHandback)$/.test(c.name) && c.input) {
        const m = typeof c.input.message === 'string' ? c.input.message : typeof c.input.content === 'string' ? c.input.content : '';
        if (m) parts.push(m);
      }
    }
  }
  if (lastText) parts.push(lastText);
  if (lastMsg && String(lastMsg) !== lastText) parts.push(String(lastMsg));
  // 回報點名的報告檔（本次派工之後寫入的 .md／.txt）
  const since = Date.parse(first.timestamp || '') || 0;
  const readRoots = (opts && Array.isArray(opts.readRoots) && opts.readRoots.length ? opts.readRoots : [process.cwd()]).concat([os.tmpdir()]);
  const seen = new Set();
  const all = parts.join('\n');
  // Windows（C:\ 或 C:/）與 macOS／Linux（/ 開頭）的絕對路徑都認；斜線前接字元的（相對路徑中段、網址）不算絕對路徑
  const re = /(?:[A-Za-z]:[\\/]|(?<![\w.\-/\\~:])\/)[^\s`'"「」（）()<>|*?]+?\.(?:md|txt)(?![A-Za-z])/g;
  let m;
  // 點名了卻沒併進判定的檔記下來：被擋時告訴 QA 是哪幾份沒讀到、為什麼，不讓他猜。
  // 只記不改判定——讀哪幾份的條件與順序跟原本相同（前 3 份合格的）。早於派工的舊檔多半是 QA 引用的既有文件，只計數不列名。
  const unread = [];
  const noted = new Set();
  let stale = 0;
  while ((m = re.exec(all))) {
    const p = m[0];
    const k = p.toLowerCase();
    if (seen.has(k) || noted.has(k)) continue;
    let why = '';
    try {
      const s = fs.statSync(p);
      if (!s.isFile()) why = '不是檔案';
      else if (!underAny(p, readRoots)) why = '不在專案目錄或暫存目錄內';
      else if (s.size >= 400000) why = '超過 400 KB';
      else if (s.mtimeMs < since - 60000) { noted.add(k); stale++; continue; }
      else if (seen.size >= MAX_FILES) why = '已讀滿 ' + MAX_FILES + ' 份上限';
      else { seen.add(k); parts.push(fs.readFileSync(p, 'utf8')); continue; }
    } catch (e) { why = '檔案不存在或讀不到'; }
    noted.add(k);
    unread.push({ path: p, why });
  }
  // 這一輪收尾是在等背景任務：有未完成的背景任務，且收尾文字講的是等待
  const closing = String(lastMsg || lastText);
  const waiting = pending.length > 0 && WAIT_RE.test(closing.replace(NO_WAIT_RE, ' ')) && closing.length < 600;
  return { prompt: textOf(first.message.content), report: parts.join('\n\n'), waiting, pending, unread, stale };
}
// 「no further tool calls or waiting」「不再等待」是收工宣告，不是在等
const NO_WAIT_RE = /(?<![A-Za-z])(?:no|not|without|stop(?:ped)?|never)(?![A-Za-z])[^.。\n]{0,40}?(?:wait(?:ing)?|notif\w*)|不(?:再|用|必|會)?等(?:待)?|無需等|不需等/gi;
const WAIT_RE =/(?<![A-Za-z])wait(?:ing)?(?![A-Za-z])|notif(?:y|ied|ication)|等待|等(?:它|背景|結果|通知|跑完|測完|完成)|通知(?:到|後|喚醒|回來)|完成後(?:再|繼續|回報)/i;
// hook 與語料校準共用：讀 transcript → 判定
function evaluateTranscript(file, lastMsg, opts) {
  const t = fromTranscript(file, lastMsg, opts);
  if (t.waiting) return { skip: '收尾在等背景任務（' + t.pending.join('、') + '），不是交回報', t };
  return Object.assign(evaluate(t.prompt, t.report), { t });
}

// files＝fromTranscript 回傳的 { unread, stale }；沒有點名卻沒讀到的檔時，輸出與不傳這個參數逐字相同
function blockReason(allBad, second, files) {
  const bad = allBad.filter((b) => !b.cmp);
  const cmp = allBad.filter((b) => b.cmp);
  const lines = bad.map((b) => '\n · ' + b.group + '——' + b.why + (b.quote ? '（回報原文：「' + b.quote + '」）' : ''));
  let s = !bad.length ? '' : '[QA 回報閘] 派工單【範圍展開】反向／終止分支格列為「適用」的分支，回報沒有逐條交代完整：' + lines.join('')
    + '\n\n要做的：適用的分支逐條實測（該做就做），回報每條一行寫「分支名：怎麼觸發 → 結果（綠／PASS／FAIL＋原因／blocked＋證據）」。'
    + 'blocked 要貼實跑證據（錯誤原文、HTTP 狀態碼、exit code、SQL 查詢結果、log 行）；讀碼推論、「環境不允許」「時間不足」不算。'
    + '已用 SendMessage 回報過的話，補測後再送一次，並把逐條結果也寫在最終訊息。'
    + '\n範例：- 權限不足：用沒有 `orders.view` 的帳號開 `/orders` → 導向 `/no-permission`，PASS（snapshot 第 12 行）'
    + '\n範例：- 逾時：blocked——`POST /backend/schedule/run` 回 HTTP 404，本機沒掛排程端點（貼回應原文）';
  if (cmp.length) {
    s += (s ? '\n\n' : '') + '[QA 回報閘·對照表] 派工單的任務目標是對齊類（' + cmp[0].quote + '），' + cmp[0].why + '。'
      + '\n要做的：程式化抓兩邊的全部項目（DTO 屬性、匯出檔表頭、DOM 表頭、enum 值，不目測、不抽樣），逐項貼成一張表，每個差異標「已消除」或「刻意保留＋理由」。'
      + '已用 SendMessage 回報過的話，補表後再送一次，並把表也寫在最終訊息。'
      + '\n範例：'
      + '\n| # | 欄位／元素 | A 側（順序／值） | B 側（順序／值） | 差異結論 |'
      + '\n|---|---|---|---|---|'
      + '\n| 1 | 文件號碼 | 畫面第 1 欄／`QA-001` | Excel 第 1 欄／`QA-001` | 一致 |'
      + '\n| 2 | 負責部門 | 畫面第 7 欄／`D040` | Excel 缺 | 差異：已補上 |';
  }
  const unread = (files && files.unread) || [];
  if (unread.length) {
    s += '\n\n[QA 回報閘·報告檔] 回報點名的報告檔有 ' + unread.length + ' 份沒被讀進來，裡面的內容這次沒算進判定：'
      + unread.slice(0, 5).map((u) => '\n · ' + u.path + '——' + u.why).join('') + (unread.length > 5 ? '\n · …其餘 ' + (unread.length - 5) + ' 份' : '')
      + (files.stale ? '\n（另有 ' + files.stale + ' 份修改時間早於本次派工，視為既有文件、不採計。）' : '')
      + '\n閘只讀：專案目錄或系統暫存目錄內、絕對路徑的 .md／.txt、本次派工後寫入、小於 400 KB、最多 3 份。逐條結果若寫在上面這些檔裡，改成直接寫進最終訊息，或把路徑改對後再回報。';
  }
  if (second) {
    s += '\n\n⚠ 這是第二次以上被擋。真的做不到時，在回報（SendMessage 給 main 的訊息與最終訊息）開頭加一行「' + MARK
      + ' <逐條寫哪個分支沒交代、為什麼>」照實交代，主對話會看到並自行處理；加了這行即可收工。不得用這行跳過做得到的分支。';
  }
  return s.length > MAX_OUT ? s.slice(0, MAX_OUT - 20) + '\n…（截斷）' : s;
}

function out(o) {
  if (o) process.stdout.write(JSON.stringify(o));
  process.exitCode = 0;
}

function main() {
  const input = G.readInput();
  if (!input || Array.isArray(input)) return out(null);
  const got = G.loadOptIn(input, 'report_gate');
  if (!got) return out(null);
  const sec = got.sec;
  const agentRe = G.re(typeof sec.agent_regex === 'string' ? sec.agent_regex : '(^|:)qa-engineer$');
  if (!agentRe || !agentRe.test(String(input.agent_type || ''))) return out(null);
  try {
    const tp = input.agent_transcript_path;
    if (!tp) throw new Error('輸入沒有 agent_transcript_path');
    const r = evaluateTranscript(String(tp), input.last_assistant_message, { readRoots: [got.loc.root] });
    if (r.skip || !r.bad.length) return out(null);
    if (r.marked) {
      return out({ systemMessage: ('[QA 回報閘] ' + (input.agent_type || '') + ' 回報自承未通過（含「' + MARK + '」），已放行。閘判定缺：'
        + r.bad.map((b) => b.group + '（' + b.why + '）').join('；') + '——驗收時逐條補問或補派。').slice(0, MAX_OUT) });
    }
    return out({ decision: 'block', reason: G.withExtra(blockReason(r.bad, input.stop_hook_active === true, r.t), sec).slice(0, MAX_OUT + 600) });
  } catch (e) {
    return out({ systemMessage: ('[QA 回報閘] ⚠ 檢查故障已放行（' + String((e && e.message) || e).split('\n')[0]
      + '）：這次 qa-engineer 回報的反向分支沒被機械檢查，請主對話驗收時自行逐條對照派工單【範圍展開】。').slice(0, MAX_OUT) });
  }
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    G.failOpen('QA 回報閘', e, 'SubagentStop');
  }
}
module.exports = { reverseCellOf, applicableGroups, judgeReport, judgeSegment, evaluate, evaluateReverse, compareCheck, tableCheck,
  mdTables, evaluateTranscript, fromTranscript, blockReason, segmentsFor, MARK };
