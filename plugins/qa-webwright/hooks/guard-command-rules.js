#!/usr/bin/env node
/**
 * guard-command-rules — qa-webwright 的 PreToolUse(Bash|PowerShell) hook：參數化的指令守門。
 *
 * 為什麼：測試環境裡有些指令「寫錯一個參數」代價極高，而且當下看不出來——
 *   · 用高權限帳號連測試 DB、憑印象試密碼 → 觸發登入失敗鎖定，整台 DB 一段時間不能用；
 *   · 服務啟動少帶環境名 → 靜默跑成正式環境設定，照常 LISTEN、照常回 200，直到開畫面才出事。
 * 正解早就寫在文件裡，但文件擋不住「憑印象」；把「什麼情況下、什麼寫法不准」寫成規則交給本閘。
 *
 * 啟動條件：專案 tests/e2e/qa-webwright.json 有 command_guards（陣列）且至少一條規則；否則完全靜默。
 * 每條規則：{name, when_regex, deny_regex[], require_regex[], require_env[], message, enabled?,
 *            allow_values[], allow_hosts{}, require_cwd_under[], allow_marker}
 *   指令符合 when_regex 時才檢查：命中任一 deny_regex、缺任一 require_regex、或 require_env 沒設 → 擋。
 *   require_env 認：inline 前綴（X=v cmd）、同指令 export X=／set X=／$env:X=、以及目前 process env。
 *   allow_values：[{label, regex, values[], required?}]——regex 的第 1 個群組抽出值（全部出現處），
 *     任何一個值不在 values 裡就擋（例：只放行唯一正確的帳號）；required=true 時抽不到值也擋。
 *     訊息只印 label、不印抽到的值（值常是帳密）。
 *   allow_hosts：{hosts[], readonly_hosts[], write_regex[]}——會發出網路請求的指令（curl、wget、Invoke-WebRequest／irm、HTTPie、
 *     ssh／scp、同指令內嵌的 python／node 網路程式碼，含包裝層）連到的主機，解析見 lib/remote-targets.js；
 *     逐台判：本機（localhost／*.localhost／127.x／::1／0.0.0.0）與 hosts 放行；readonly_hosts 只放行唯讀請求
 *     （寫入＝送資料或用寫入動詞，由 lib/remote-targets.js 依各工具的選項規則判；write_regex 是額外再認的寫法）；
 *     其餘主機一律擋。echo、grep 這類只讀文字的指令裡出現網址不算。
 *   require_cwd_under：[相對專案根的路徑…]——命中 when_regex 的那一段指令執行時的目錄（含同指令 cd）必須在其中之一底下。
 *   allow_marker：標記名，例 "db"——指令帶 `# db-ok:<理由>`（理由去掉標點至少 4 字）時該條規則放行，
 *     並寫一行稽核到 tmpdir/qa-webwright/<專案>/command-guard-audit.log。
 *   比對對象＝去掉 heredoc 本文與註解後的指令（引號內容保留：連線字串常寫在引號裡）；放行標記看原始指令。
 * 擋下：permissionDecision=deny，一次列完所有規則的所有未過項，附規則自帶的 message（寫正解）與段的 message_extra
 *   （command_guards 是陣列，訊息尾註改寫在每條規則的 message_extra）。
 * FAIL-OPEN：規則型別壞、regex 編不起來 → 該條放行；hook 自身例外 → 放行但出聲（failOpen）。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('./lib/qa-gate-common.js');
const RT = require('./lib/remote-targets.js');
const WO = require('./lib/wrap-opts.js');


function auditFile(root) {
  const slug = String(root || 'default').replace(/[^A-Za-z0-9]/g, '-').replace(/-+/g, '-').slice(-120);
  return path.join(os.tmpdir(), 'qa-webwright', slug, 'command-guard-audit.log');
}

function audit(root, line) {
  try {
    const f = auditFile(root);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, new Date().toISOString() + ' ' + line.replace(/\s+/g, ' ') + '\n');
  } catch (_) {
    /* 稽核寫不進去不影響閘 */
  }
}

function validRule(rule) {
  if ((rule.deny_regex !== undefined && !G.strList(rule.deny_regex))
    || (rule.require_regex !== undefined && !G.strList(rule.require_regex))
    || (rule.require_env !== undefined && !G.strList(rule.require_env))
    || (rule.require_cwd_under !== undefined && !G.strList(rule.require_cwd_under))
    || (rule.message !== undefined && typeof rule.message !== 'string')
    || (rule.allow_marker !== undefined && (typeof rule.allow_marker !== 'string' || !/^[\w-]+$/.test(rule.allow_marker)))) return false;
  if (rule.allow_values !== undefined) {
    if (!Array.isArray(rule.allow_values)) return false;
    for (const a of rule.allow_values) {
      if (!G.isObj(a) || !G.re(a.regex) || !G.strList(a.values)) return false;
    }
  }
  if (rule.allow_hosts !== undefined) {
    const h = rule.allow_hosts;
    if (!G.isObj(h)) return false;
    for (const k of ['hosts', 'readonly_hosts', 'write_regex']) {
      if (h[k] !== undefined && !G.strList(h[k])) return false;
    }
  }
  return true;
}

function main() {
  const input = G.readInput();
  if (!input) return;
  const ti = G.isObj(input.tool_input) ? input.tool_input : {};
  if (typeof ti.command !== 'string' || !ti.command) return;
  const got = G.loadSection(input, 'command_guards', (s) => Array.isArray(s));
  if (!got || !got.sec.length) return;

  const sh = G.scanShell(ti.command, G.shellOpts(input));
  const text = sh.code;
  // bash 的引號只影響字怎麼拼（c"url"、'wg'et 執行的是 curl、wget）：規則的 regex 對原文與去引號的文字各比一次，
  // 任一邊命中就算（去引號那份的命中位置經對照表換回原文）。when／deny／寫入判斷因此只會多判；require 在任一邊找到就算有——
  // 去引號拼出來的就是實際執行的那個字（--dry"-run" 執行時是 --dry-run）。只去掉不含空白、$、反引號、反斜線的引號段
  const dq = WO.dequoteMap(text);
  const texts = [text, dq.text];
  const root = got.loc.root;
  const problems = [];
  const extras = [];
  for (const rule of got.sec) {
    if (!G.isObj(rule) || rule.enabled === false) continue;
    // 欄位型別錯（regex 清單寫成字串、message 不是字串）＝規則壞 → 整條略過（fail-open），不得只套一半
    if (!validRule(rule)) continue;
    const when = G.re(rule.when_regex);
    if (!when) continue;
    // 每一處命中各判一次（同一條指令可能在不同目錄、不同環境下跑好幾次）：
    // 執行目錄與環境變數都以「那一處之前」的指令為準，之後才 cd／export 的不算
    const hitSet = new Set();
    for (const [ti, t] of texts.entries()) {
      const whenAll = G.re(rule.when_regex, 'gi');
      let wm;
      while (whenAll && (wm = whenAll.exec(t)) !== null) {
        hitSet.add(ti === 0 ? wm.index : dq.map[wm.index]);
        if (wm[0] === '') whenAll.lastIndex++;
      }
    }
    const hits = [...hitSet].sort((a, b) => a - b);
    if (!hits.length) continue;
    const deny = G.strList(rule.deny_regex) ? rule.deny_regex : [];
    const req = G.strList(rule.require_regex) ? rule.require_regex : [];
    const env = G.strList(rule.require_env) ? rule.require_env : [];
    const compiled = deny.concat(req).map((s) => G.re(s));
    if (compiled.some((x) => x === null)) continue; // regex 壞 → 該條 fail-open
    const hostCfg = G.isObj(rule.allow_hosts) ? rule.allow_hosts : null;
    const writeRes = hostCfg && G.strList(hostCfg.write_regex) ? hostCfg.write_regex.map((s) => G.re(s)) : [];
    if (writeRes.some((x) => x === null)) continue;
    const miss = [];
    deny.forEach((s, i) => {
      if (texts.some((t) => compiled[i].test(t))) miss.push('命中禁止寫法：' + s);
    });
    req.forEach((s, i) => {
      if (!texts.some((t) => compiled[deny.length + i].test(t))) miss.push('缺必要寫法：' + s);
    });
    // 值的來源與 pretest 同一套：inline／export／source 的檔（以 source 當下的目錄解析）／process env；
    // 值引用別的變數（X="$Y"）先展開，展開後是空字串＝沒設
    const cwd = input.cwd || root;
    const dirAt = (i) => {
      const d = G.cdChain(sh, i, cwd);
      return typeof d === 'string' ? d : null;
    };
    for (const name of env) {
      for (const at of hits) {
        // inline 前綴（X=v cmd）寫在命中處之前、同一段裡，beforeIdx 取到命中處即涵蓋
        const v = G.resolvedEnv(sh, name, { bases: [cwd], dirAt, cwd, beforeIdx: at });
        if (v && v.value === null) continue; // 值未知（source 路徑展開不了、引用未設的變數）→ 不擋（無從判斷）
        if (!v || v.value === '') {
          miss.push('未設環境變數 ' + name + '（要在執行前設好：同一條指令用 ' + name + '=值 前綴、export ' + name + '=值、'
            + '$env:' + name + '="值" 或 set ' + name + '=值 皆可）');
          break;
        }
      }
    }
    if (Array.isArray(rule.allow_values)) {
      for (const a of rule.allow_values) {
        const r = G.re(a.regex, 'gi');
        const vals = [];
        let m;
        while ((m = r.exec(text))) {
          vals.push(G.unquote(m[1] !== undefined ? m[1] : m[0]));
          if (m[0] === '') r.lastIndex++;
        }
        const label = typeof a.label === 'string' && a.label ? a.label : a.regex;
        if (!vals.length && a.required === true) miss.push(label + '：沒有帶值（只放行指定值）');
        else if (vals.some((v) => !a.values.includes(v))) miss.push(label + '：值不在允許清單內（只放行指定值，訊息不印實際值）');
      }
    }
    if (hostCfg) {
      const ok = G.strList(hostCfg.hosts) ? hostCfg.hosts.map((h) => h.toLowerCase()) : [];
      const ro = G.strList(hostCfg.readonly_hosts) ? hostCfg.readonly_hosts.map((h) => h.toLowerCase()) : [];
      const extraWrite = writeRes.some((r) => texts.some((t) => r.test(t)));
      const mode = input.tool_name === 'PowerShell' ? 'ps' : 'bash';  // portable-ok: 比對 hook 輸入的工具名稱，不執行
      for (const t of RT.targetsOf(ti.command, mode)) {
        if (t.dynamic) {
          miss.push('目標主機來自變數或命令替換，靜態無法判斷；請把主機直接寫在指令上（或在同一條指令裡以字面值指派，例 H=https://主機; curl "$H"）');
          continue;
        }
        if (t.unknown) {
          miss.push('網址從檔案讀入（curl -K／--config、wget -i／--input-file），目標主機無法判斷；請把網址直接寫在指令上');
          continue;
        }
        const h = t.host.replace(/^\[|\]$/g, '');
        if (RT.isLocal(t.host) || ok.includes(h) || ok.includes(t.host)) continue;
        if (ro.includes(h) || ro.includes(t.host)) {
          if (t.write || extraWrite) miss.push('主機 ' + h + ' 只允許唯讀，這條指令會送資料或用寫入動詞');
          continue;
        }
        miss.push('主機 ' + h + ' 不在允許清單內（不在清單上的主機一律當正式環境）');
      }
    }
    if (G.strList(rule.require_cwd_under) && rule.require_cwd_under.length) {
      for (const idx of hits) {
        const at = dirAt(idx);
        if (at === null) {
          // cd 的目標含變數、命令替換、~、cd - 等靜態算不出的寫法：目錄限制無從判斷，當成不符（fail-closed），不放行
          miss.push('執行目錄無法判斷（cd 的目標不是寫死的路徑）；要在 ' + rule.require_cwd_under.join('、')
            + ' 底下執行，請直接寫出路徑');
          break;
        }
        const here = path.resolve(at);
        const under = rule.require_cwd_under.some((rel) => {
          const base = path.resolve(root, rel);
          const r = path.relative(base, here);
          return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
        });
        if (!under) {
          miss.push('執行目錄不在允許的位置（要在 ' + rule.require_cwd_under.join('、') + ' 底下；目前 '
            + (path.relative(root, here) || '.') + '）');
          break;
        }
      }
    }
    if (!miss.length) continue;
    const label = rule.name || rule.when_regex;
    if (typeof rule.allow_marker === 'string') {
      const why = G.okMarker(ti.command, rule.allow_marker);
      if (why) {
        audit(root, '[' + label + '] ' + rule.allow_marker + '-ok：' + why + '｜' + miss.join('；'));
        continue;
      }
      miss.push('確有例外（使用者當次同意）就在指令尾加 `# ' + rule.allow_marker + '-ok:<理由>`（理由至少 4 字），會寫進稽核檔 '
        + auditFile(root) + (why === '' ? '（你帶的標記理由不足 4 字）' : ''));
    }
    problems.push('[' + label + '] ' + miss.join('；')
      + (typeof rule.message === 'string' && rule.message ? '\n     正解：' + rule.message : ''));
    if (rule.message_extra !== undefined) extras.push(G.withExtra('', rule).replace(/^\n/, ''));
  }
  if (!problems.length) return;
  const msg = G.listMessage('[command-guard] 這條指令', problems,
    '照正解改寫後重發。規則來源：專案 tests/e2e/qa-webwright.json 的 command_guards；'
    + '若確有例外需求，先向使用者確認（不要自己換寫法繞過或試密碼）。');
  G.deny(G.capText(extras.length ? msg + '\n' + extras.join('\n') : msg));
}

try {
  main();
} catch (e) {
  G.failOpen('command-guard', e, 'PreToolUse');
}
