'use strict';
/**
 * runs-pytest — 判斷一段 Bash／PowerShell 指令「是否真的會執行 pytest」（不是 hook，不登錄 hooks.json）。
 *
 * 為什麼不用 regex 在字面上找 pytest：
 *   for c in 'cd tests/e2e && python -m pytest a.py'; do echo "$c"; done、echo "下一步：python -m pytest a.py"、
 *   grep -rn "python -m pytest" docs、# && pytest 註解——pytest 只出現在引號／echo／grep 參數／註解裡，不是在跑；
 *   反過來 env／xargs／find -exec／powershell -EncodedCommand／包一層的啟動腳本（python tools/run_by_folder.py、
 *   bash run.sh）真的會跑，字面比對又漏判，閘就不啟動。
 *
 * 做法（純 JS 輕量斷詞，無外部依賴）：
 *   1. 剝資料型 heredoc；餵給直譯器的 heredoc（bash <<EOF、python - <<EOF）本文是程式碼，另外判。PowerShell here-string 視為資料。
 *   2. 斷詞：單／雙引號、反斜線與反引號續行、# 與 <# #> 註解、重導向、命令替換（各自遞迴判）。
 *   3. 以 ; & && | || ( ) { } 換行切成簡單指令，跳過 X=1 賦值、if/then/do 等關鍵字、env／timeout／nohup／xargs／uv run 等前綴。
 *   4. 指令字：pytest／py.test → 是；python/py -m pytest（含 -X utf8、-3.12、-Bm）→ 是；
 *      bash/sh -c、cmd /c、powershell -Command／-EncodedCommand、eval／Invoke-Expression → 遞迴；
 *      find -exec、git bisect run、Start-Process -ArgumentList → 取被執行的那段遞迴；
 *      python x.py／bash x.sh／source x.sh／& x.ps1 → 檔案存在就讀檔判（.py 看 pytest.main／subprocess 呼叫）；
 *      echo "…" | bash 也遞迴。腳本鏈最深 4 層、單檔 512 KB 上限。
 *
 * 已知極限（刻意不處理）：執行期才組出的指令（eval "$CMD"、bash -c "$CMD"；例外：$PY -m pytest）、別名與函式、
 *   編碼後執行（-EncodedCommand 除外）、間接設定驅動（make test、tox、nox、npm test）、讀不到的腳本
 *   （路徑含變數、不在 cwd／專案根／tests/e2e 底下）、其他語言直譯器（node -e、perl -e）、遠端／容器（ssh、docker exec）。
 *
 * 匯出：runsPytest(cmd, { cwd, shell: 'ps'|'bash', roots: [腳本找檔的其他基準目錄] })、isToolsOnlyPytest（見檔尾）。
 */
const fs = require('fs');
const path = require('path');
const WO = require('./wrap-opts.js');

const MAX_DEPTH = 4;
const MAX_SCRIPT_BYTES = 512 * 1024;

const RUNNER_NAMES = new Set(['pytest', 'py.test', 'pytest-3', 'ptw', 'pytest-watch', 'pytest-watcher']);
const PY_RE = /^(?:python(?:\d+(?:\.\d+)*)?w?|py|pypy\d*(?:\.\d+)?)$/;
const SHELL_RE = /^(?:bash|sh|zsh|dash|ksh|ash|mksh)$/;
const PS_RE = /^(?:powershell|pwsh)$/;  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
const PYTEST_MODULES = new Set(['pytest', 'py.test', 'pytest.__main__']);

// 指令字正規化：去路徑、去副檔名、轉小寫
function norm(v) {
  return String(v).replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
}

// Python 程式碼內容是否會呼叫 pytest（pytest.main、subprocess/os.system 帶 pytest）
function pyCodeRunsPytest(code) {
  const src = String(code).replace(/^[ \t]*#.*$/gm, '');
  return /\bpytest\s*\.\s*(?:main|console_main)\s*\(/.test(src) ||
    /["']-m["']\s*,\s*["']pytest["']/.test(src) ||
    /\[\s*["'](?:[^"'\s]*[\\/])?(?:pytest|py\.test)(?:\.exe)?["']/.test(src) ||
    /\b(?:os\s*\.\s*system|os\s*\.\s*popen|subprocess\s*\.\s*\w+)\s*\(\s*[frbu]?["'](?:[^"'\n]*?[\s;&|/\\])?(?:pytest|py\.test)(?:\.exe)?(?![\w.-])/.test(src);
}

// ── heredoc ─────────────────────────────────────────────────────────────
// 回傳 { text, hit }：text 為剝掉資料型 heredoc 主體後的指令；hit 為餵給 python 的 heredoc 是否跑 pytest。
const HEREDOC = /^([^\n]*?)<<-?[ \t]*(["']?)([A-Za-z_][\w.-]*)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\r?\n|$)/gm;
// 指令位置：行首或分隔符之後，可再接環境變數設定（FOO=1）與常見包裝指令，再接路徑前綴。
// 包裝指令的選項可帶值（env -u VAR、sudo -u user、sudo --user user、nice -n 10、timeout -s KILL 30）：
// 吃值的選項清單與解析規則在 lib/wrap-opts.js（與 remote-targets.js、下方斷詞走訪共用同一份）。
// exec 也是包裝指令（exec -a 名稱 python、exec -- bash），選項照同一份清單跳過。
// 指令位置的前置：分隔符 | ; & ( { 之外，還有 case 分支的 )、反引號、!，以及 then／do／else／elif／coproc 與 xargs（含選項）之後——
// 這幾個字本身也要在指令位置（行首或分隔符之後），echo then python、echo xargs python 是在印字，不是在跑 python。
// xargs 的選項分三種、彼此不重疊（吃值的選項：值黏寫或空一格；長選項；其餘旗標），重疊會讓重複選項的指令指數回溯
// 行首或分隔符之後可有縮排；任一前置之後都可再接 if／while／until（條件位置也是指令位置：if python <<EOF、
// then if python <<EOF、do while bash <<EOF），這三個關鍵字本身要在指令位置（echo if python 不算）。
// xargs 吃值的選項（可接在不吃值的旗標後併寫：-0I {}）：值可黏寫或空一格，空一格的值是選擇性的——判讀用的正則不分大小寫，-I 與 -i、-E 與 -e、
// -L 與 -l、-P 與 -p 分不出來，小寫那幾個不吃值（xargs -p python）；值不得以 - 開頭，重複選項才不會指數回溯
const AT_CMD = String.raw`(?:^|[|;&({)\`!])\s*(?:(?:then|do|else|elif|coproc)\s+`
  + String.raw`|xargs(?:\s+(?:-[^\sIEdLnPsa-]*[IEdLnPsa](?:` + WO.VAL + String.raw`|(?:\s+(?!-)` + WO.VAL + String.raw`)?)|--[\w-]*(?:=(?:` + WO.VAL + String.raw`)?)?|-[^\sIEdLnPsa-][^\sIEdLnPsa]*))*\s+)*`
  + String.raw`(?:(?:if|while|until)\s+)*`
  + String.raw`(?:(?:exec` + WO.optsPattern('exec')
  + String.raw`|env` + WO.optsPattern('env')
  + String.raw`|sudo` + WO.optsPattern('sudo')
  + String.raw`|doas` + WO.optsPattern('doas')
  + String.raw`|nice` + WO.optsPattern('nice')
  + String.raw`|timeout` + WO.optsPattern('timeout') + String.raw`\s+\d\S*`
  + String.raw`|nohup` + WO.optsPattern('nohup') + String.raw`|time` + WO.optsPattern('time')
  + String.raw`|command` + WO.optsPattern('command') + String.raw`)\s+`
  + String.raw`|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)*`
  + String.raw`(?:\S*[\\/])?`;
const HD_SHELL = new RegExp(AT_CMD + String.raw`(?:bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?(?=[\s;|&)]|$)`, 'i');  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
const HD_PY = new RegExp(AT_CMD + String.raw`(?:python(?:\d+(?:\.\d+)*)?w?|py)(?:\.exe)?(?=[\s;|&)]|$)`, 'i');
// 寫進檔案的 heredoc（cat > run.sh <<EOF、tee run.py <<EOF）記在 ctx.virtual，同一條指令稍後執行該檔時拿來判
const HD_FILE = /(?:>>?|\btee\s+(?:-a\s+)?)\s*(["']?)([^\s;&|<>"']+)\1/;
function stripHeredocs(s, ctx) {
  let hit = false;
  const text = s.replace(HEREDOC, (m, pre, _q, _id, post, body) => {
    const around = WO.unwrapEnvSplit(WO.dequoteWords(pre + ' ' + post));
    const fm = HD_FILE.exec(around);
    if (fm && ctx) ctx.virtual.set(path.basename(toWinPath(fm[2])).toLowerCase(), body);
    if (HD_SHELL.test(around)) return pre + post + '\n' + body + '\n';
    if (HD_PY.test(around)) { if (pyCodeRunsPytest(body)) hit = true; return pre + post; }
    return pre + post;
  });
  return { text, hit };
}

// ── 斷詞 ─────────────────────────────────────────────────────────────────
// 找配對的右括號（從 s[i] === '(' 之後開始），略過引號；找不到回 -1
// PowerShell 指令裡每個 ( 與 { 配對的右括號位置（左括號位置 → 右括號位置），整條只掃一次；
// 略過引號（單引號原樣、雙引號內反引號跳脫）。沒配到的左括號不在表裡。
// 逐個左括號各自往後掃會變成二次方（兩萬個沒配對的 @{ 要兩秒）
function psBracketPairs(s) {
  const pairs = new Map();
  const st = { '(': [], '{': [] };
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === "'") { const k = s.indexOf("'", j + 1); if (k < 0) break; j = k; continue; }
    if (c === '"') { for (j++; j < s.length && s[j] !== '"'; j++) if (s[j] === '`') j++; continue; }
    if (c === '`') { j++; continue; }
    if (c === '(' || c === '{') st[c].push(j);
    else if (c === ')' && st['('].length) pairs.set(st['('].pop(), j);
    else if (c === '}' && st['{'].length) pairs.set(st['{'].pop(), j);
  }
  return pairs;
}

function matchParen(s, i) {
  let depth = 1;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === "'") { const k = s.indexOf("'", j + 1); if (k < 0) return -1; j = k; continue; }
    if (c === '"') {
      for (j++; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
      continue;
    }
    if (c === '\\') { j++; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return j; }
  }
  return -1;
}

// 回傳 { cmds: [{ words:[{v,q}], herestr, pipedFrom }], subs: [string] }
function tokenize(s, mode) {
  const ps = mode === 'ps';
  const bs = mode === 'bash';   // 反斜線跳脫只在 bash；PowerShell／cmd 的反斜線是路徑分隔  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
  const tokens = [];   // {t:'w',v,q} | {t:'op',v} | {t:'redir',v}
  const subs = [];
  let cur = null;      // 目前累積中的字 {v,q}
  const flush = () => { if (cur) { tokens.push({ t: 'w', v: cur.v, q: cur.q, lead: cur.lead, start: cur.start, end: i }); cur = null; } };
  // lead：字的第一個字元不在引號裡（判 X=1 賦值用；Y="a b" 是賦值，"Y=a" 不是）
  const add = (ch, quoted) => { if (!cur) cur = { v: '', q: false, lead: !quoted, start: i }; cur.v += ch; if (quoted) cur.q = true; };
  const op = (v) => { flush(); tokens.push({ t: 'op', v }); };
  let psPairs = null;   // ps 模式的括號配對表，第一次用到才算
  let psUncertain = false;   // ps 模式引數括號判不準（配不到、群組內有註解或彎引號、字串裡夾 $(…)）
  // 這條指令到目前為止的字（含累積中的那個字）
  const cmdWordsSoFar = () => {
    const out = cur ? [cur.v] : [];
    for (let k = tokens.length - 1; k >= 0 && tokens[k].t !== 'op'; k--) if (tokens[k].t === 'w') out.unshift(tokens[k].v);
    return out;
  };
  // 目前位置是不是在一條指令的引數裡（這條指令已經有字）
  const inArgs = () => {
    if (cur) return true;
    for (let k = tokens.length - 1; k >= 0; k--) { if (tokens[k].t === 'op') return false; if (tokens[k].t === 'w') return true; }
    return false;
  };

  // 命令替換：從 s[i] 開始，回傳結束後的位置；失敗回 -1
  const takeSub = (i) => {
    if (s.startsWith('$((', i)) {           // 算術展開，不是指令
      const e = matchParen(s, i + 2);
      return e < 0 ? -1 : (s[e + 1] === ')' ? e + 2 : e + 1);
    }
    const open = s[i] === '(' ? i : i + 1;
    const e = matchParen(s, open);
    if (e < 0) return -1;
    subs.push(s.slice(open + 1, e));
    return e + 1;
  };
  const takeBacktickSub = (i) => {
    const e = s.indexOf('`', i + 1);
    if (e < 0) return -1;
    subs.push(s.slice(i + 1, e));
    return e + 1;
  };

  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    // 續行
    if (c === '\\' && bs && (n === '\n' || (n === '\r' && s[i + 2] === '\n'))) { i += n === '\n' ? 2 : 3; continue; }
    if (c === '`' && (n === '\n' || (n === '\r' && s[i + 2] === '\n'))) { i += n === '\n' ? 2 : 3; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { flush(); i++; continue; }
    if (c === '\n') { op('\n'); i++; continue; }
    // 註解（只在字首）
    if (!cur && c === '<' && n === '#') { const e = s.indexOf('#>', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    if (!cur && c === '#') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === "'") {
      const e = s.indexOf("'", i + 1);
      if (e < 0) { add(s.slice(i + 1), true); i = s.length; continue; }
      add(s.slice(i + 1, e), true);
      if (!cur) cur = { v: '', q: true, lead: false, start: i };
      i = e + 1;
      continue;
    }
    if (c === '"') {
      if (!cur) cur = { v: '', q: true, lead: false, start: i };
      cur.q = true;
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        const d = s[j];
        if (d === '\\' && bs && j + 1 < s.length && '"\\$`'.includes(s[j + 1])) { add(s[j + 1], true); j += 2; continue; }
        if (d === '`' && (ps || s[j + 1] === '"')) { if (j + 1 < s.length) add(s[j + 1], true); j += 2; continue; }
        if (d === '`') { const e = takeBacktickSub(j); if (e > 0) { add('$SUB', true); j = e; continue; } }
        if (d === '$' && s[j + 1] === '(') { const e = takeSub(j); if (e > 0) { add('$SUB', true); j = e; continue; } }
        add(d, true);
        j++;
      }
      i = j + 1;
      continue;
    }
    if (c === '\\' && bs) {
      // 只把 shell 特殊字元當跳脫；其餘保留反斜線（Windows 路徑 C:\Python312\python.exe）
      if (n !== undefined && ' \t;&|()<>"\'`$#{}\\*?'.includes(n)) { add(n, true); i += 2; continue; }
      add(c); i++; continue;
    }
    if (c === '`') {
      if (ps) { if (n !== undefined) add(n, true); i += 2; continue; }
      const e = takeBacktickSub(i);
      if (e > 0) { add('$SUB'); i = e; continue; }
      add(c); i++; continue;
    }
    if (c === '$' && n === '(') { const e = takeSub(i); if (e > 0) { add('$SUB'); i = e; continue; } }
    if (c === '$' && n === '{') { const e = s.indexOf('}', i + 2); if (e > 0) { add(s.slice(i, e + 1)); i = e + 1; continue; } }
    if ((c === '<' || c === '>') && n === '(' && !ps) { const e = takeSub(i); if (e > 0) { add('$SUB'); i = e; continue; } }
    if (c === '>' || c === '<' || (c === '&' && n === '>')) {
      if (cur && /^\d+$/.test(cur.v) && !cur.q) cur = null;   // 2>&1 的 2
      if (cur && cur.v === '*' && ps) cur = null;              // PowerShell *>&1  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
      flush();
      let j = i;
      if (s[j] === '&') j++;
      const startCh = s[j];
      while (j < s.length && s[j] === startCh) j++;
      if (s[j] === '&' || s[j] === '|') j++;
      tokens.push({ t: 'redir', v: s.slice(i, j) });
      i = j;
      continue;
    }
    if (c === ';' || c === '&' || c === '|') {
      let v = c;
      if ((c === '&' || c === '|' || c === ';') && n === c) v = c + c;
      else if (c === '|' && n === '&') v = '|&';
      op(v); i += v.length; continue;
    }
    // PowerShell 引數位置的 (…)、@(…)、@{…}、{…} 是一個值（子運算式、陣列、雜湊表、指令區塊），不是分組：
    // 整段當成一個字，內容收進子指令遞迴判讀（子運算式與指令區塊裡可能有指令）；配不到右括號照舊處理。
    // 原本當成分組符號，-Headers @{a=1} -Uri <網址> 的網址被切到另一條沒有執行檔的指令、整條判成沒有目標
    if (ps && (c === '(' || c === '{' || (c === '@' && (n === '(' || n === '{'))) && inArgs()) {
      const o = c === '@' ? i + 1 : i;
      if (!psPairs) psPairs = psBracketPairs(s);
      const e = psPairs.has(o) ? psPairs.get(o) : -1;
      const g = e > 0 ? s.slice(o + 1, e) : '';
      // 配對表只認一般引號與反引號跳脫：群組內有註解（# 與 <# #>）、彎引號，或雙引號字串裡夾 $(…)，
      // 右括號可能配錯；配不到也一樣——標成不確定，由呼叫端決定要不要擋（主機判斷據此判成無法判斷）
      if (e < 0 || /[#\u2018\u2019\u201C\u201D]/.test(g.replace(/'[^']*'|"(?:[^"`]|`.)*"/g, '')) || (/"/.test(g) && /\$\(/.test(g))) psUncertain = true;
      if (e > 0) {
        subs.push(g);
        // param(…)（前面只有 [屬性]）是參數宣告，不是 param 指令的引數值：取完就結束這條指令，
        // 後面另起一條（{ param($a) iwr <網址> } 的 iwr 才會被當成指令判讀）
        const ws = cmdWordsSoFar().filter((v) => !/^\[.*\]$/.test(v));
        if (ws.length === 1 && /^param$/i.test(ws[0])) { op(';'); i = e + 1; continue; }
        add('$SUB'); i = e + 1; continue;
      }
    }
    if (c === '(' || c === ')') { op(c); i++; continue; }
    if (c === '{' && !cur && (ps || n === undefined || /\s/.test(n))) { op('{'); i++; continue; }
    if (c === '{' && cur && ps) { op('{'); i++; continue; }
    if (c === '}' && (ps || !cur)) { op('}'); i++; continue; }
    add(c);
    i++;
  }
  flush();

  // 切成簡單指令
  const cmds = [];
  let words = [];
  let herestr = null;
  let stdinFile = null;
  let piped = false;
  let pendingRedir = null;
  const end = (nextPiped) => {
    if (words.length || herestr !== null) cmds.push({ words, herestr, stdinFile, src: s, pipedFrom: piped ? cmds.length - 1 : -1 });
    words = []; herestr = null; stdinFile = null; piped = nextPiped;
  };
  for (const t of tokens) {
    if (t.t === 'redir') { pendingRedir = t.v; continue; }
    if (t.t === 'w') {
      if (pendingRedir) {
        if (pendingRedir === '<<<') herestr = t.v;
        else if (pendingRedir === '<') stdinFile = t.v;
        pendingRedir = null;
        continue;
      }
      words.push(t);
      continue;
    }
    pendingRedir = null;
    end(t.v === '|' || t.v === '|&');
  }
  end(false);
  return { cmds, subs, uncertain: psUncertain };
}

// ── 腳本讀檔 ─────────────────────────────────────────────────────────────
function toWinPath(p) {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? m[1].toUpperCase() + ':' + (m[2] || '/') : p;
}
function resolveScript(p, ctx) {
  if (!p || /[$*?]/.test(p)) return null;
  const pp = toWinPath(p.replace(/^~(?=[\\/])/, process.env.USERPROFILE || process.env.HOME || '~'));
  const bases = path.isAbsolute(pp) ? [''] : [ctx.dir, ctx.cwd].concat(ctx.roots || []);
  for (const b of bases) {
    const f = b ? path.resolve(b, pp) : pp;
    try {
      const st = fs.statSync(f);
      if (st.isFile() && st.size <= MAX_SCRIPT_BYTES) return f;
    } catch { /* 換下一個 */ }
  }
  return null;
}
function scriptRunsPytest(p, kind, ctx, depth) {
  if (!p || /[$*?]/.test(p)) return false;
  // 同一條指令前面用 heredoc 寫出來的檔（此時還不在磁碟上）優先
  const vkey = path.basename(toWinPath(p)).toLowerCase();
  let f = null;
  let body = ctx.virtual.has(vkey) && !ctx.seen.has('virtual:' + vkey) ? ctx.virtual.get(vkey) : null;
  if (body !== null) { f = p; ctx.seen.add('virtual:' + vkey); }
  else {
    f = resolveScript(p, ctx);
    if (!f || ctx.seen.has(f)) return false;
    ctx.seen.add(f);
    try { body = fs.readFileSync(f, 'utf8'); } catch { return false; }
  }
  let k = kind;
  if (!k) {
    if (/\.py$/i.test(f) || /^#!.*python/.test(body)) k = 'py';
    else if (/\.ps1$/i.test(f)) k = 'ps';
    else if (/\.(?:bat|cmd)$/i.test(f)) k = 'cmd';
    else k = 'bash';
  }
  if (k === 'py') return pyCodeRunsPytest(body);
  return check(body, depth + 1, ctx, k);
}

// ── 指令判讀 ─────────────────────────────────────────────────────────────
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', 'esac', 'in', 'try', 'finally', 'begin', 'process', 'end']);
const isOpt = (w) => /^-/.test(w.v) && w.v.length > 1;
const joinV = (ws) => ws.map((w) => w.v).join(' ');

// 從 words[i] 起略過選項；valueOpts 是要吃下一個字當值的選項
function skipOpts(words, i, valueOpts) {
  while (i < words.length && isOpt(words[i])) {
    const o = words[i].v;
    if (o === '--') return i + 1;
    i++;
    // valueOpts：regex（整個選項字）或包裝指令名（照 lib/wrap-opts.js 的 getopt 規則判斷）
    const takes = typeof valueOpts === 'string' ? WO.takesNext(valueOpts, o)
      : (valueOpts && !o.includes('=') && valueOpts.test(o));
    if (takes) i++;
  }
  return i;
}

// python 參數：回傳 true（跑 pytest）、false、或 {script, rest}
function pythonArgs(words, i, ctx, depth) {
  while (i < words.length) {
    const v = words[i].v;
    if (v === '--') { i++; break; }
    if (!/^-./.test(v) || /^--/.test(v)) {
      if (/^--/.test(v)) { i++; continue; }
      break;
    }
    // 單橫線選項，可合併（-Bm pytest、-Xutf8、-3.12、-V:3.12）
    if (/^-\d|^-V:/.test(v)) { i++; continue; }
    let consumed = false;
    for (let k = 1; k < v.length; k++) {
      const ch = v[k];
      if ('mcXWQ'.includes(ch)) {
        let val = v.slice(k + 1);
        if (!val) { i++; val = i < words.length ? words[i].v : ''; }
        if (ch === 'm') {
          if (PYTEST_MODULES.has(val)) return true;
          if (val === 'coverage') return coverageArgs(words, i + 1, ctx, depth);
          return false;
        }
        if (ch === 'c') return pyCodeRunsPytest(val);
        consumed = true;
        break;
      }
    }
    i++;
    if (consumed) continue;
  }
  if (i >= words.length) return false;               // 互動式或讀 stdin（stdin 另外判）
  if (words[i].v === '-') return false;
  return scriptRunsPytest(words[i].v, 'py', ctx, depth);
}
function coverageArgs(words, i, ctx, depth) {
  if (i >= words.length || words[i].v !== 'run') return false;
  i++;
  while (i < words.length && isOpt(words[i])) {
    const v = words[i].v;
    if (v === '-m') return i + 1 < words.length && PYTEST_MODULES.has(words[i + 1].v);
    i++;
    if (/^--(?:rcfile|source|include|omit|data-file|context|concurrency)$/.test(v)) i++;
  }
  return i < words.length ? scriptRunsPytest(words[i].v, 'py', ctx, depth) : false;
}

// 管線前一段送進 stdin 的字面內容（echo／printf／cat 檔／PowerShell 字串）
// 讀檔內容：同一條指令前面 heredoc 寫出的檔優先，其次磁碟；讀不到回 null
function readText(p, ctx) {
  if (!p || /[$*?]/.test(p)) return null;
  const vkey = path.basename(toWinPath(p)).toLowerCase();
  if (ctx.virtual.has(vkey)) return ctx.virtual.get(vkey);
  const f = resolveScript(p, ctx);
  try { return f ? fs.readFileSync(f, 'utf8') : null; } catch { return null; }
}
function stdinText(cmd, cmds, ctx) {
  if (cmd.herestr !== null) return cmd.herestr;
  if (cmd.stdinFile) return readText(cmd.stdinFile, ctx);             // bash < run.sh、python < x.py
  const prev = cmd.pipedFrom >= 0 ? cmds[cmd.pipedFrom] : null;
  if (!prev || !prev.words.length) return null;
  const n0 = norm(prev.words[0].v);
  const args = prev.words.slice(1).filter((w) => !/^-[neE]+$/.test(w.v));
  if (n0 === 'echo' || n0 === 'write-output' || n0 === 'printf') return joinV(args).replace(/\\n/g, '\n');
  if (n0 === 'cat' || n0 === 'type' || n0 === 'get-content' || n0 === 'gc') {
    return args.length ? readText(args[args.length - 1].v, ctx) : null;
  }
  if (prev.words.length === 1 && prev.words[0].q) return prev.words[0].v;   // PowerShell "pytest" | powershell -Command -  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
  return null;
}

function cmdRunsPytest(cmd, cmds, ctx, depth, mode) {
  let words = cmd.words;
  let i = 0;
  for (let guard = 0; guard < 64 && i < words.length; guard++) {
    const w = words[i];
    const v = w.v;
    const n = norm(v);
    if (w.lead && /^[A-Za-z_]\w*\+?=/.test(v)) { i++; continue; }            // X=1、Y="a b"
    if (!w.q && KEYWORDS.has(v.toLowerCase())) { i++; continue; }
    if (mode === 'ps' && w.q && i === 0 && !cmd.callOp) return false;          // PowerShell 裸字串是值，不是指令  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行

    switch (n) {
      case 'cd': case 'pushd': case 'chdir': case 'set-location': case 'sl': {
        const a = words.slice(i + 1).filter((x) => !isOpt(x) && !/^\/d$/i.test(x.v));
        if (a.length) {
          const t = toWinPath(a[0].v);
          if (!/[$*?]/.test(t)) ctx.dir = path.resolve(ctx.dir, t);
        }
        return false;
      }
      case 'env': {
        // env -S "pytest -q"：-S 的值會被拆開當指令執行
        const split = WO.envSplitString(words, i + 1);
        if (split && check(split, depth + 1, ctx, 'bash')) return true;
        i = skipOpts(words, i + 1, 'env');
        continue;
      }
      case 'timeout': {
        i = skipOpts(words, i + 1, 'timeout');
        if (i < words.length && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i].v)) i++;
        continue;
      }
      case 'nohup': case 'time': case 'exec':
        i = skipOpts(words, i + 1, n); continue;
      case 'coproc': case 'builtin': case 'winpty': case 'unbuffer':
      case 'chronic': case 'caffeinate': case 'entr': case 'call':
        i = skipOpts(words, i + 1, /^-a$/); continue;
      case 'command':
        if (words[i + 1] && /^-[vV]$/.test(words[i + 1].v)) return false;
        i = skipOpts(words, i + 1); continue;
      case 'nice':
        i = skipOpts(words, i + 1, 'nice'); continue;
      case 'ionice': case 'stdbuf': case 'chrt': case 'taskset':
        i = skipOpts(words, i + 1, /^-(?:n|c|p)$/);
        if (n === 'chrt' || n === 'taskset') i++;
        continue;
      case 'sudo': case 'doas':
        i = skipOpts(words, i + 1, n); continue;
      case 'xargs':
        i = skipOpts(words, i + 1, 'xargs'); continue;
      case 'parallel':
        i = skipOpts(words, i + 1, /^-(?:j|S|a|n|N|L)$|^--(?:jobs|arg-file|joblog|results)$/); continue;
      case 'watch':
        i = skipOpts(words, i + 1, /^-(?:n|d)$|^--interval$/); continue;
      case 'watchexec': {
        const dd = words.findIndex((x, k) => k > i && x.v === '--');
        i = dd > 0 ? dd + 1 : skipOpts(words, i + 1, /^-(?:w|e|r|s|d|i|f)$|^--(?:watch|exts|signal|debounce|ignore|filter)$/);
        continue;
      }
      case 'uvx': case 'pipx': case 'uv': case 'poetry': case 'pipenv': case 'pdm': case 'hatch':
      case 'rye': case 'conda': case 'mamba': case 'micromamba': case 'pixi': {
        let j = i + 1;
        const VAL = /^-(?:n|p|e|w)$|^--(?:with|python|name|prefix|env|from|group|extra|directory|project|cwd|environment|spec|index-url|with-requirements|manifest-path)$/;
        if (n !== 'uvx') {
          j = skipOpts(words, j, VAL);
          if (words[j] && words[j].v === 'tool') j++;
          if (!words[j] || words[j].v !== 'run') return false;   // uv pip install pytest、poetry add pytest
          j++;
        }
        i = skipOpts(words, j, VAL);
        continue;
      }
      case 'git': {
        const b = words.findIndex((x, k) => k > i && x.v === 'bisect');
        if (b > 0 && words[b + 1] && words[b + 1].v === 'run') { i = b + 2; continue; }
        return false;
      }
      case 'find': {
        for (let k = i + 1; k < words.length; k++) {
          if (!/^-(?:exec|execdir|ok|okdir)$/.test(words[k].v)) continue;
          let e = k + 1;
          while (e < words.length && words[e].v !== ';' && words[e].v !== '+') e++;
          if (cmdRunsPytest({ words: words.slice(k + 1, e), herestr: null, pipedFrom: -1 }, cmds, ctx, depth, mode)) return true;
          k = e;
        }
        return false;
      }
      case 'eval': case 'invoke-expression': case 'iex': {
        const rest = words.slice(i + 1);
        if (!rest.length) return false;
        return check(joinV(rest), depth + 1, ctx, n === 'eval' ? 'bash' : 'ps');
      }
      case 'start-process': case 'saps': case 'start': {
        const rest = words.slice(i + 1);
        const al = rest.findIndex((x) => /^-(?:argumentlist|args?)$/i.test(x.v));
        const fp = rest.findIndex((x) => /^-(?:filepath|path)$/i.test(x.v));
        if (n !== 'start' || al >= 0 || fp >= 0 || mode === 'ps') {
          // Start-Process：位置參數 0＝FilePath、1＝ArgumentList；帶值的具名參數要連值一起略過
          const VALP = /^-(?:filepath|path|argumentlist|args?|workingdirectory|redirectstandard\w+|windowstyle|verb|credential)$/i;
          const pos = [];
          for (let k = 0; k < rest.length; k++) {
            if (isOpt(rest[k]) && !rest[k].q) { if (VALP.test(rest[k].v)) k++; continue; }
            pos.push(rest[k]);
          }
          const file = fp >= 0 ? rest[fp + 1] : pos.shift();
          if (!file) return false;
          const argW = al >= 0 ? rest[al + 1] : pos[0];
          const args = argW ? argW.v.split(/\s*,\s*/).join(' ') : '';
          return check('"' + file.v + '" ' + args, depth + 1, ctx, 'bash');
        }
        // cmd 的 start ["title"] [/opts] command
        let j = i + 1;
        if (words[j] && words[j].q) j++;
        while (words[j] && /^\//.test(words[j].v)) j += /^\/d$/i.test(words[j].v) ? 2 : 1;
        i = j;
        continue;
      }
      case 'source': case '.': {
        const a = words[i + 1];
        if (!a) return false;
        return scriptRunsPytest(a.v, /\.ps1$/i.test(a.v) ? 'ps' : 'bash', ctx, depth);
      }
      case 'coverage': return coverageArgs(words, i + 1, ctx, depth);
      default: break;
    }

    if (RUNNER_NAMES.has(n)) return true;
    // $PY -m pytest、& $python -m pytest：直譯器放在變數裡，但 -m pytest 已足以判定
    if (/^\$/.test(v) && words[i + 1] && /^-m(?:pytest)?$/.test(words[i + 1].v) &&
        (words[i + 1].v === '-mpytest' || (words[i + 2] && PYTEST_MODULES.has(words[i + 2].v)))) return true;
    if (PY_RE.test(n)) {
      if (i + 1 >= words.length || (words[i + 1].v === '-' && words.length === i + 2)) {
        const t = stdinText(cmd, cmds, ctx);
        if (t !== null && pyCodeRunsPytest(t)) return true;
      }
      return pythonArgs(words, i + 1, ctx, depth) === true;
    }
    if (SHELL_RE.test(n)) {
      let j = i + 1;
      while (j < words.length && isOpt(words[j])) {
        const o = words[j].v;
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(o)) return words[j + 1] ? check(words[j + 1].v, depth + 1, ctx, 'bash') : false;
        j += /^(?:-o|--rcfile|--init-file)$/.test(o) ? 2 : 1;
      }
      if (j < words.length) return scriptRunsPytest(words[j].v, 'bash', ctx, depth);
      const t = stdinText(cmd, cmds, ctx);
      return t !== null && check(t, depth + 1, ctx, 'bash');
    }
    if (n === 'cmd') {
      const k = words.findIndex((x, idx) => idx > i && /^\/\/?[ck]$/i.test(x.v));
      if (k < 0 || k + 1 >= words.length) return false;
      // cmd /c 取原文（字的值會丟掉引號邊界）；原文以引號開頭時 cmd 會剝掉第一個與最後一個引號
      // （cmd /c ""C:\Program Files\…\python.exe" -m pytest"）
      let raw = joinV(words.slice(k + 1));
      const a = words[k + 1];
      const z = words[words.length - 1];
      if (cmd.src && a.start !== undefined && z.end !== undefined) {
        raw = cmd.src.slice(a.start, z.end).trim();
        if (/^"/.test(raw) && raw.lastIndexOf('"') > 0) {
          const last = raw.lastIndexOf('"');
          raw = raw.slice(1, last) + raw.slice(last + 1);
        }
      }
      return check(raw, depth + 1, ctx, 'cmd');
    }
    if (PS_RE.test(n)) {
      let j = i + 1;
      while (j < words.length) {
        const o = words[j].v;
        if (!/^[-/]/.test(o) || o === '-') break;
        const lo = o.replace(/^\//, '-').toLowerCase();
        if (/^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/.test(lo)) {
          const rest = words.slice(j + 1);
          if (rest.length === 1 && rest[0].v === '-') { const t = stdinText(cmd, cmds, ctx); return t !== null && check(t, depth + 1, ctx, 'ps'); }
          return check(joinV(rest), depth + 1, ctx, 'ps');
        }
        if (/^-(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/.test(lo)) {
          const b = words[j + 1];
          if (!b) return false;
          let dec = '';
          try { dec = Buffer.from(b.v, 'base64').toString('utf16le'); } catch { return false; }
          return check(dec, depth + 1, ctx, 'ps');
        }
        if (/^-f(?:i(?:l(?:e)?)?)?$/.test(lo)) return words[j + 1] ? scriptRunsPytest(words[j + 1].v, 'ps', ctx, depth) : false;
        j += /^-(?:ex|ep|executionpolicy|w|windowstyle|wd|workingdirectory|configurationname|of|outputformat|if|inputformat|v|version|psconsolefile|custompipename|settingsfile)$/.test(lo) ? 2 : 1;
      }
      if (j >= words.length) { const t = stdinText(cmd, cmds, ctx); return t !== null && check(t, depth + 1, ctx, 'ps'); }
      if (n === 'pwsh') return scriptRunsPytest(words[j].v, 'ps', ctx, depth);  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
      return check(joinV(words.slice(j)), depth + 1, ctx, 'ps');
    }
    // 直接執行腳本（./run.sh、tests/x.ps1、C:\…\run.py）
    if (/[\\/]/.test(v) || /\.(?:sh|bash|ps1|py|bat|cmd)$/i.test(v)) return scriptRunsPytest(v, null, ctx, depth);
    return false;
  }
  return false;
}

function check(text, depth, ctx, mode) {
  if (depth > MAX_DEPTH) return false;
  const { text: body, hit } = stripHeredocs(String(text), ctx);
  if (hit) return true;
  // PowerShell here-string 是資料
  const noHere = body.replace(/@(["'])[ \t]*\r?\n[\s\S]*?\r?\n\1@/g, ' ');
  const { cmds, subs } = tokenize(noHere, mode);
  for (const sub of subs) if (check(sub, depth + 1, ctx, mode)) return true;
  // PowerShell 呼叫運算子 & 之後的引號字串是要執行的指令
  if (mode === 'ps') markCallOps(noHere, cmds);
  for (const cmd of cmds) if (cmdRunsPytest(cmd, cmds, ctx, depth, mode)) return true;
  return false;
}

// PowerShell 模式下，以 & 或 . 開頭的引號字是被呼叫的執行檔；tokenize 已把 & 當分隔符吃掉，這裡補標記
function markCallOps(text, cmds) {
  for (const cmd of cmds) cmd.callOp = true;   // 保守：PowerShell 裡被 & 切開的段無法回溯，一律視為可執行  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
  // 只有整段只是一個裸字串（例如 "pytest" | Out-File）時才當值：該段僅一字、帶引號、且原文未以 & 引導
  const re = /(^|[;|\n{(])\s*(["'])((?:(?!\2).)*)\2/g;
  let m;
  const bare = new Set();
  while ((m = re.exec(text)) !== null) bare.add(m[3]);
  for (const cmd of cmds) {
    if (cmd.words.length && cmd.words[0].q && bare.has(cmd.words[0].v)) cmd.callOp = false;
  }
}

function runsPytest(raw, opts) {
  const o = opts || {};
  const cwd = o.cwd || process.cwd();
  const ctx = { cwd, dir: cwd, seen: new Set(), virtual: new Map(), roots: Array.isArray(o.roots) ? o.roots.filter(Boolean) : [] };
  const mode = o.shell === 'ps' || /^powershell$/i.test(o.shell || '') ? 'ps' : 'bash';  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
  return check(String(raw || ''), 0, ctx, mode);
}

// ── 不碰服務的 pytest（工具自測）──────────────────────────────────────────────
// tests/e2e/tools/ 底下的工具自測不載入 tests/e2e/conftest.py（那份才有碰服務的 session fixture），
// 不需要環境對齊。放行判準（每一次 pytest 呼叫都要成立，且把這些呼叫換掉後整條指令不再執行 pytest）：
//   ① 至少一個目標，且每個目標（去掉 ::nodeid 後）解析到 exempt 目錄底下（依同一條指令裡的 cd 追蹤工作目錄）；
//   ② conftest 被截斷：--confcutdir 解析到 exempt 目錄或其子目錄，或帶 --noconftest；
//   ③ 沒有夾帶目標或外掛的旁門：-p 只准 no:xxx、-o addopts 只准空值、不得 -c／--config-file、--pyargs，
//      指令裡不得出現 PYTEST_ADDOPTS／PYTEST_PLUGINS。
// 判不出來的寫法（bash -c 包裝、uv run、xargs…）一律不放行。
const PY_EXE = /^(?:python(?:\d+(?:\.\d+)*)?w?|py)$/;
const PYTEST_VALUE_OPTS = new Set(['-k', '-m', '-W', '-r', '-n', '--maxfail', '--tb', '--basetemp', '--rootdir', '--deselect',
  '--ignore', '--ignore-glob', '--junitxml', '--junit-xml', '--durations', '--durations-min', '--log-level', '--log-file',
  '--log-cli-level', '--log-format', '--log-file-level', '--import-mode', '--base-url', '--browser', '--browser-channel',
  '--timeout', '--cov', '--cov-report', '--capture', '--dist', '--numprocesses', '--color', '--code-highlight', '--tracing',
  '--video', '--screenshot', '--output', '--slowmo', '--device', '--html', '--reruns', '--reruns-delay', '--lfnf',
  '--last-failed-no-failures', '--junit-prefix', '--log-date-format', '--log-cli-format', '--log-file-format']);
const exeName = (v) => String(v).replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
function insideAny(abs, dirs) {
  return dirs.some((d) => {
    const rel = path.relative(d, abs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}
function resolveArg(dir, p) {
  if (!dir || !p || /[$~*?`]/.test(p)) return null;
  return path.resolve(dir, toWinPath(p));
}
function toolsOnlyArgs(args, dir, dirs) {
  let confcut = null;
  let noconf = false;
  const targets = [];
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    let m;
    if (v === '--') { for (k++; k < args.length; k++) targets.push(args[k].v); break; }
    if (v === '--noconftest') { noconf = true; continue; }
    if ((m = /^--confcutdir(?:=([\s\S]*))?$/.exec(v))) { confcut = m[1] !== undefined ? m[1] : (args[++k] || {}).v; continue; }
    if ((m = /^-p([\s\S]*)$/.exec(v))) {
      const val = m[1] !== '' ? m[1].replace(/^=/, '') : (args[++k] || {}).v;
      if (!/^no:/.test(String(val || ''))) return false;
      continue;
    }
    if (/^(?:-c|--config-file|--inifile)(?:=|$)/.test(v) || /^-c./.test(v) || v === '--pyargs') return false;
    if ((m = /^(?:-o|--override-ini)(?:=([\s\S]*))?$/.exec(v)) || (m = /^-o([\s\S]+)$/.exec(v))) {
      const val = m[1] !== undefined ? m[1] : (args[++k] || {}).v;
      if (/^\s*addopts\s*=\s*\S/i.test(String(val || '').replace(/["']/g, ''))) return false;
      continue;
    }
    if (/^--[\w-]+=/.test(v)) continue;
    if (/^-/.test(v) && v.length > 1) { if (PYTEST_VALUE_OPTS.has(v)) k++; continue; }
    targets.push(v);
  }
  if (!targets.length) return false;
  for (const t of targets) {
    const abs = resolveArg(dir, t.replace(/::[\s\S]*$/, ''));
    if (!abs || !insideAny(abs, dirs)) return false;
  }
  if (noconf) return true;
  const cut = resolveArg(dir, confcut);
  return !!cut && insideAny(cut, dirs);
}
// exemptDirs：絕對路徑清單（如 <專案>/tests/e2e/tools）
function isToolsOnlyPytest(command, cwd, mode, exemptDirs) {
  const dirs = (exemptDirs || []).filter(Boolean).map((d) => path.resolve(d));
  if (!dirs.length) return false;
  if (/PYTEST_ADDOPTS|PYTEST_PLUGINS/i.test(command)) return false;
  const { cmds } = tokenize(command, mode);
  let dir = cwd;
  const spans = [];
  for (const cmd of cmds) {
    const w = cmd.words;
    let i = 0;
    for (; i < w.length; i++) {
      const v = w[i].v;
      if (w[i].lead && /^[A-Za-z_]\w*\+?=/.test(v)) continue;
      if (!w[i].q && /^(?:if|then|else|elif|do|while|until|!|time|nohup|exec|command)$/i.test(v)) continue;
      if (exeName(v) === 'env') { while (i + 1 < w.length && (/^-/.test(w[i + 1].v) || /^[A-Za-z_]\w*=/.test(w[i + 1].v))) i++; continue; }
      if (exeName(v) === 'timeout') { while (i + 1 < w.length && /^-/.test(w[i + 1].v)) i++; if (i + 1 < w.length && /^\d/.test(w[i + 1].v)) i++; continue; }
      break;
    }
    if (i >= w.length) continue;
    const n = exeName(w[i].v);
    if (/^(?:cd|pushd|chdir|set-location|sl)$/.test(n)) {
      const a = w.slice(i + 1).filter((x) => !/^-/.test(x.v) && !/^\/d$/i.test(x.v));
      dir = a.length ? resolveArg(dir, a[0].v) : null;
      continue;
    }
    let argStart = -1;
    if (n === 'pytest' || n === 'py.test') argStart = i + 1;
    else if (PY_EXE.test(n)) {
      for (let j = i + 1; j < w.length && /^-/.test(w[j].v); j++) {
        const o = w[j].v;
        if (o === '-mpytest') { argStart = j + 1; break; }
        if (o === '-m') { if (w[j + 1] && w[j + 1].v === 'pytest') argStart = j + 2; break; }
        if (o === '-X' || o === '-W') j++;
      }
    }
    if (argStart < 0) continue;
    if (!toolsOnlyArgs(w.slice(argStart), dir, dirs)) return false;
    spans.push([w[0].start, w[w.length - 1].end]);
  }
  if (!spans.length) return false;
  let rest = command;
  for (const [a, b] of spans.sort((x, y) => y[0] - x[0])) rest = rest.slice(0, a) + 'true' + rest.slice(b);
  return !runsPytest(rest, { cwd, shell: mode });
}

module.exports = { runsPytest, isToolsOnlyPytest, pyCodeRunsPytest, tokenize, stripHeredocs };
