/**
 * remote-targets — 從一條 shell 指令抽出「會連到哪些主機、是不是寫入請求」。guard-command-rules 的 allow_hosts 用它。
 *
 * 只看會發出網路請求的指令：curl、wget、Invoke-WebRequest／iwr、Invoke-RestMethod／irm、HTTPie（http／https／xh）、ssh、scp，
 * 以及寫在同一條指令裡的 python／node 程式碼（-c、-e、heredoc、餵給直譯器的 PowerShell here-string）中
 * 用 requests／httpx／urllib／http.client／fetch／axios／https.request 打出去的網址。
 * 包裝層（bash -c、powershell -Command、cmd /c、eval、Invoke-Expression、命令替換 $( )）遞迴判讀；
 * 工具名帶路徑或副檔名（curl.exe、/usr/bin/wget）照認；前置的環境變數設定、env、sudo、nohup、time 等略過。
 * grep／sed／cat／echo 這類只讀文字的指令裡出現網址不算——只有上述指令的參數才會被抽主機。
 *
 * 選項解析照各工具的規則：curl 的短選項群（-sSL、-XPOST、-dfoo、-sSo out.json）、長選項 --x=值、
 * wget 的 -Ovalue、PowerShell 的 -Param:value 與參數名縮寫（-Me Post）。寫入＝會送資料或用寫入動詞
 * （curl -d／--data*／--json／-F／-T／-X POST|PUT|PATCH|DELETE（-G 例外）；wget --post-*／--body-*／--method；
 * -Method Post|Put|Patch|Delete、-Body、-InFile、-Form；HTTPie 帶資料項或寫入動詞；ssh、scp；內嵌程式碼的 .post( 類呼叫）。
 *
 * 主機段抽不出（變數、命令替換，或其他靜態算不出的寫法，如 cmd 的 !HOST!）時一律回報成無法判斷（dynamic），由呼叫端擋；
 * port 段與帳密段的變數不影響主機判斷。
 * 同一條指令裡字面指派的變數（含 export／declare）會代入：同名多值各判一次（不分指派在使用點前後——迴圈、函式、
 * 重複的命令替換會在後段指派之後再跑一次）；使用點之前沒有任何指派時另記一筆無法判斷（值可能來自環境）。
 * 刻意不處理（已知限制）：執行腳本檔不讀檔內容；內嵌程式碼裡組出來的網址只抽字面網址；
 * 別名、函式、base64 編碼後執行、.NET 直呼認不出；只認 X=字面值 這種指派，用其他方式改值的不算
 * （B+=…、eval "B=…"、printf -v B、read B、declare -n；PowerShell 的 $u += …、Set-Variable、-replace、[string]$u = …、
 * splatting 的 @{Uri=…}），變數會照前面字面指派的值判。防手滑、不是完整的 shell 直譯器。
 *
 * 解析段落與來源專案的遠端主機守門同一份；本 plugin 另認 HTTPie，以及不帶點的單一標籤主機後接 :port 或 /（curl prodbox/api）。
 * 匯出：targetsOf(command, mode) → [{ host, write }]（同一主機任一處寫入就算寫入）、hostOf、isLocal。
 */
'use strict';

const shellLib = require('./runs-pytest.js');
const WO = require('./wrap-opts.js');

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const IPV6 = /^\[[0-9a-f:.]+\]$/;
const WRITE_VERB = /^(?:post|put|patch|delete)$/i;

// ═══ 主機正規化 ═════════════════════════════════════════════════════════

// 結尾的 port 段：字面數字，或以變數／展開符號（$ % ! `）開頭的任何寫法（localhost:$PORT、:${PORT:-80}、
// :!PORT!、:%1、:$script:port 的主機都仍是冒號前那段）。不逐一列舉變數寫法：列舉不完，漏一種主機就抽不出
const PORT_TAIL = /:(?:\d*|[$%!`][^/]*)$/;
// 網址的主機段（去掉 scheme、帳密、路徑與 port；帳密段與 port 段的變數不影響主機判斷）
function authOf(s) {
  const t = String(s).trim().replace(/^["']|["']$/g, '');
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]*)/i.exec(t);
  const a = (m ? m[1] : t.split(/[/?#\s]/)[0]).replace(/^.*@/, '');
  if (a.startsWith('[')) { const e = a.indexOf(']'); return e > 0 ? a.slice(0, e + 1) : a; }
  return a.replace(PORT_TAIL, '');
}
// 抽不出主機時要不要回報成無法判斷（targetsOf 據此擋，不當成沒有目標）
// 判準是「抽不出主機」本身，不列舉變數寫法（cmd 的 !HOST!、%1 之類列舉不完，漏一種就等於放行）；
// 只有 file: 網址與空字串不算（不連網路）
function isDynamicHost(s) {
  const t = String(s).trim().replace(/^["']|["']$/g, '');
  return !!t && !/^file:/i.test(t);
}
// 從網址或 host[:port] 取出主機；抽不出（含變數、命令替換、不合主機名格式）回 null
function hostOf(s) {
  const auth = authOf(s);
  // 主機段含變數或命令替換就放棄（路徑段的變數不影響）
  if (/[$%{}`!]/.test(auth)) return null;
  let host;
  if (auth.startsWith('[')) { const e = auth.indexOf(']'); host = e > 0 ? auth.slice(0, e + 1) : auth; }
  else host = auth.replace(/:\d*$/, '');
  host = host.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  if (IPV6.test(host)) return host;
  if (!HOSTNAME.test(host)) return null;
  return host;
}
function isLocal(h) {
  return h === 'localhost' || /\.localhost$/.test(h) || /^127(?:\.\d{1,3}){3}$/.test(h) || h === '[::1]' || h === '0.0.0.0';
}
// 無協定的位置參數像不像主機（curl example.com/x、curl localhost:8080/x）
function looksLikeBareHost(v) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return true;
  // port 段是變數（prod.example.com:$PORT/x）：主機仍是字面值，port 換成數字後照下面的規則判
  const first = v.split(/[/?#]/)[0].replace(/:[$%!`].*$/, ':1');
  // 主機段本身有變數或命令替換（"$HOST"、"$(cat h)/x"、"$env:API/x"、prod.example.com$X、pr${X}od…，
  // 以及 cmd 的 %HOST%、blocked%HOST%.example.com）：主機算不出，交給 targetsOf 判成無法判斷
  // cmd 另有延遲展開 !HOST! 與批次參數 %1、%~1
  if (/^[\w.-]*(?:\$|`|%[A-Za-z_~\d]|![A-Za-z_]\w*!)/.test(first) || /^[%!][A-Za-z_~\d]/.test(v)) return true;
  if (/^localhost(?::\d+)?$/i.test(first) || /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(first) || /^\[[0-9a-f:]+\](?::\d+)?$/i.test(first)) return true;
  // 不帶點的單一標籤主機（內網機器名）：後面要接 :port 或 /，單獨一個字不算（多半是說明文字或檔名）
  if (/^[A-Za-z0-9][\w-]*(?::\d+)?$/.test(first) && v.length > first.length) return v[first.length] === '/';
  if (/^[A-Za-z0-9][\w-]*:\d+$/.test(first)) return true;
  if (!/^(?:[\w-]+\.)+[A-Za-z]{2,}(?::\d+)?$/.test(first)) return false;
  // 檔名（out.json、a.txt）不是主機
  return !/\.(?:json|txt|html?|xml|csv|log|md|js|ts|py|sh|ps1|zip|gz|tar|png|jpe?g|pdf|xlsx?|docx?|bin|exe|msi|cfg|conf|ini|yml|yaml|sql|out|tmp)(?::\d+)?$/i.test(first);
}

// ═══ 指令解析 ═══════════════════════════════════════════════════════════
const exeOf = (v) => String(v).replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
function exeIndex(w, mode) {
  let i = 0;
  for (; i < w.length; i++) {
    const v = w[i].v;
    const n = exeOf(v);
    if (w[i].lead && /^[A-Za-z_]\w*\+?=/.test(v)) continue;
    // 包裝指令（env／sudo／doas／nice／timeout／xargs／time／command／exec／nohup）的旗標與選項值要一起跳過
    // （env -u VAR、sudo --user qa、time -p、command -p），否則旗標或值會被當成執行檔、後面真正的指令不解析
    // （本 plugin 補的；來源專案只跳過指令名本身）。清單與 getopt 解析規則在 lib/wrap-opts.js（與 runs-pytest.js 共用）
    // bash 的引號只影響字怎麼拼，"env"、'sudo'、e"nv" 執行的照樣是包裝指令；
    // PowerShell 指令位置上的引號字串是值不是指令，不拆
    if (WO.WRAP[n] && !(mode === 'ps' && w[i].q)) {
      while (i + 1 < w.length && (/^-/.test(w[i + 1].v) || (n === 'env' && /^[A-Za-z_]\w*=/.test(w[i + 1].v)))) {
        i++;
        if (w[i].v === '--') break;
        if (WO.takesNext(n, w[i].v) && i + 1 < w.length) i++;
      }
      if (n === 'timeout' && i + 1 < w.length && /^\d/.test(w[i + 1].v)) i++;
      continue;
    }
    if (!w[i].q && /^(?:if|then|else|elif|do|while|until|!|winpty|call|&|\.)$/i.test(v)) continue;
    break;
  }
  return i;
}

// curl：帶值的選項（值不是網址）。-x／--proxy 的值是代理主機，另外收
const CURL_VAL = new Set(['-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--json',
  '-F', '--form', '--form-string', '-X', '--request', '-u', '--user', '-A', '--user-agent', '-e', '--referer', '-o', '--output',
  '-b', '--cookie', '-c', '--cookie-jar', '-w', '--write-out', '-T', '--upload-file', '-K', '--config', '-m', '--max-time',
  '--connect-timeout', '-x', '--proxy', '-E', '--cert', '--key', '--cacert', '--capath', '-r', '--range', '--retry', '--retry-delay',
  '--retry-max-time', '--resolve', '--connect-to', '-D', '--dump-header', '--output-dir', '-U', '--proxy-user', '--url', '-Y', '-y',
  '--limit-rate', '-z', '--time-cond', '--interface', '--max-filesize', '-C', '--continue-at', '--oauth2-bearer', '--aws-sigv4',
  '--cert-type', '--key-type', '--ciphers', '-Q', '--quote', '--max-redirs', '--trace', '--trace-ascii', '--stderr', '-t', '--telnet-option',
  '--variable', '--expand-data', '--expand-url', '--noproxy', '--proxy-header', '--happy-eyeballs-timeout-ms', '--keepalive-time']);
const CURL_DATA = /^(?:-d|--data(?:-raw|-binary|-urlencode|-ascii)?|--json|-F|--form(?:-string)?|-T|--upload-file|--expand-data)$/;
function parseCurl(args) {
  const urls = [];
  let write = false, get = false, method = null, fromFile = false;
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    if (v === '--') { for (const x of args.slice(k + 1)) urls.push(x.v); break; }
    if (/^--/.test(v)) {
      const eq = v.indexOf('=');
      const name = eq > 0 ? v.slice(0, eq) : v;
      if (name === '--get') { get = true; continue; }
      if (!CURL_VAL.has(name)) continue;
      const val = eq > 0 ? v.slice(eq + 1) : (args[++k] || {}).v;
      if (CURL_DATA.test(name)) write = true;
      if (name === '--request') method = val;
      if (name === '--config') fromFile = true;
      if (name === '--url' || name === '--proxy') urls.push(val || '');
      continue;
    }
    if (/^-[A-Za-z0-9#:]/.test(v) && v.length >= 2) {
      // 短選項群：-sSL、-XPOST、-H"x"、-sX POST
      for (let j = 1; j < v.length; j++) {
        const o = '-' + v[j];
        if (o === '-G') { get = true; continue; }
        if (!CURL_VAL.has(o)) continue;
        const val = j + 1 < v.length ? v.slice(j + 1) : (args[++k] || {}).v;
        if (CURL_DATA.test(o)) write = true;
        if (o === '-X') method = val;
        if (o === '-K') fromFile = true;
        if (o === '-x') urls.push(val || '');
        break;
      }
      continue;
    }
    if (looksLikeBareHost(v)) urls.push(v);
  }
  if (get) write = false;
  if (method && WRITE_VERB.test(String(method).replace(/^["']|["']$/g, ''))) write = true;
  return { urls, write, fromFile };
}
const WGET_VAL = new Set(['-O', '--output-document', '-o', '--output-file', '-a', '--append-output', '-P', '--directory-prefix', '--header',
  '--post-data', '--post-file', '--method', '--body-data', '--body-file', '-U', '--user-agent', '--user', '--password', '-e', '--execute',
  '-i', '--input-file', '-t', '--tries', '-T', '--timeout', '-w', '--wait', '-Q', '--quota', '--referer', '--load-cookies', '--save-cookies']);
function parseWget(args) {
  const urls = [];
  let write = false, fromFile = false;
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    if (/^-[A-Za-z]/.test(v) && v.length > 2) {
      // 短選項群：-qi list、-nvi list、-iurls、-O-；逐字元掃，遇到帶值的選項就吃值（同 curl 的寫法）
      // -n 後面接 v／c／d／H／p 是一個選項（-nv、-nc、-nd、-nH、-np）；接其他字母時那個字母照一般短選項判（-ni 當成帶 -i）
      for (let j = 1; j < v.length; j++) {
        if (v[j] === 'n' && /[vcdHp]/.test(v[j + 1] || '')) { j++; continue; }
        const o = '-' + v[j];
        if (!WGET_VAL.has(o)) continue;
        if (j + 1 >= v.length) k++;   // 值沒黏在後面：下一個參數是值，不當網址
        if (o === '-i') fromFile = true;
        break;
      }
      continue;
    }
    if (/^-/.test(v)) {
      const eq = v.indexOf('=');
      const name = /^--/.test(v) && eq > 0 ? v.slice(0, eq) : v;
      if (!WGET_VAL.has(name)) continue;
      const val = eq > 0 && /^--/.test(v) ? v.slice(eq + 1) : (v.length > 2 && !/^--/.test(v) ? v.slice(2) : (args[++k] || {}).v);
      if (/^--(?:post|body)-(?:data|file)$/.test(name)) write = true;
      if (name === '--method' && WRITE_VERB.test(String(val || ''))) write = true;
      if (name === '-i' || name === '--input-file') fromFile = true;
      continue;
    }
    if (looksLikeBareHost(v)) urls.push(v);
  }
  return { urls, write, fromFile };
}
// Invoke-WebRequest／Invoke-RestMethod：不帶值的開關參數
const PS_SWITCH = /^-(?:usebasicparsing|usedefaultcredentials|passthru|disablekeepalive|skipcertificatecheck|skipheadervalidation|skiphttperrorcheck|proxyusedefaultcredentials|allowunencryptedauthentication|preservefileauthorizationonredirect|resume|nobody|verbose|debug|whatif|confirm)$/i;
function parsePsWeb(args) {
  const urls = [];
  let write = false, positional = true;
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    if (/^-[A-Za-z]/.test(v) && !args[k].q) {
      const ci = v.indexOf(':');
      const name = ci > 0 ? v.slice(0, ci) : v;
      if (PS_SWITCH.test(name)) continue;
      const val = ci > 0 ? v.slice(ci + 1) : (args[++k] || {}).v;
      if (/^-uri$/i.test(name)) { urls.push(val || ''); positional = false; }
      else if (/^-me(?:t(?:h(?:o(?:d)?)?)?)?$/i.test(name) || /^-custommethod$/i.test(name)) { if (WRITE_VERB.test(String(val || '').replace(/^["']|["']$/g, ''))) write = true; }
      else if (/^-(?:body|inf(?:i(?:l(?:e)?)?)?|form)$/i.test(name)) write = true;
      continue;
    }
    if (positional && looksLikeBareHost(v)) { urls.push(v); positional = false; }
  }
  return { urls, write };
}
const SSH_VAL = new Set(['-p', '-i', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-b', '-c', '-E', '-e', '-m', '-O', '-Q', '-S', '-W', '-w', '-B', '-P']);
function parseSsh(args, scp) {
  const urls = [];
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    if (/^-/.test(v)) { if (SSH_VAL.has(v.slice(0, 2)) && v.length === 2) k++; continue; }
    if (scp) {
      const m = /^(?:scp:\/\/)?(?:[^@/\s]+@)?(\[[^\]]+\]|[^:/\\\s]+):/.exec(v);
      if (m && !/^[A-Za-z]$/.test(m[1])) urls.push(m[1]);
      continue;
    }
    urls.push(v.replace(/^ssh:\/\//, ''));
    break;   // ssh 第一個位置參數是目標，後面是遠端指令
  }
  return { urls, write: true };
}

// 內嵌程式碼（python／node）
const NET_CODE = /\brequests\s*\.|\bhttpx\b|\burllib\b|\burlopen\b|\bhttp\.client\b|\bHTTPS?Connection\b|\bfetch\s*\(|\baxios\b|\bhttps?\.(?:request|get)\s*\(|\baiohttp\b|\bwebsocket/i;
const CODE_WRITE = /\.(?:post|put|patch|delete)\s*\(|\bmethod\s*[=:]\s*["']?(?:post|put|patch|delete)\b|\b(?:data|json|content|files)\s*=(?!=)|\bbody\s*:/i;
function scanCode(code, out, via) {
  const s = String(code);
  if (!NET_CODE.test(s)) return;
  const write = CODE_WRITE.test(s);
  for (const m of s.matchAll(/\b(?:https?|wss?):\/\/([^\s'"`<>()\\]+)/gi)) out.push({ raw: m[0], write, via });
  for (const m of s.matchAll(/HTTPS?Connection\s*\(\s*["']([^"']+)["']/g)) out.push({ raw: m[1], write, via });
}

const HEREDOC = /^([^\n]*?)<<-?[ \t]*(["']?)([A-Za-z_][\w.-]*)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\r?\n|$)/gm;
const PY = /^(?:python[\d.]*w?|py|pypy\d*)$/;
const JS = /^(?:node|deno|bun)$/;
const SH = /^(?:bash|sh|zsh|dash|ksh)$/;

// 變數的「算不出」值：指派值本身含變數／命令替換，或使用點之前沒有任何指派（值來自環境、read、外部檔）
const DYN = '\u0000dyn';
const COMBO_CAP = 32;

// 把環境變數設成字面本機網址的整句（$env:VITE_API_URL='https://localhost:8099/'，值可用分號並列多個）：不帶來任何連線對象，
// PowerShell 括號判不準時先拿掉這種句子，剩下的照原規則判——結果跟沒寫這一句一樣，不必去認後面的指令會不會連線。
// 只認 $env:，不認一般變數：下面代入變數時會用到 $u 的字面值，$u 之後改成別的值就不再等同沒寫；$env: 不參與代入
const LOCAL_URL = 'https?:\\/\\/(?:localhost|127(?:\\.\\d{1,3}){3}|\\[::1\\]|0\\.0\\.0\\.0)(?::\\d+)?(?:[/?#][\\w\\-./?#=&%~+:]*)?';
const LOCAL_ASSIGN = new RegExp('(^|[;\\n])[ \\t]*\\$env:\\w+[ \\t]*=[ \\t]*([\'"])' + LOCAL_URL + '(?:;' + LOCAL_URL + ')*\\2[ \\t]*(?=[;\\r\\n]|$)', 'gi');

// 收集 { raw, write, via }。parentVars：外層傳進來的候選值表（變數名 → Set，DYN＝算不出）
// inXargs：這段文字是 xargs 執行的指令（或其包裝層裡的內容）——參數會從標準輸入補上，目標不全在命令列上
function walk(text, mode, out, depth, parentVars, inXargs) {
  if (depth > 4) return;
  const vars = new Map(parentVars || []);
  let body = String(text);
  body = body.replace(HEREDOC, (m0, pre, _q, _id, post, hd) => {
    const around = ' ' + WO.unwrapEnvSplit(WO.dequoteWords(pre + ' ' + post)) + ' ';
    if (/[\s;&|(](?:\S*[\\/])?(?:python[\d.]*|py|node)(?:\.exe)?(?=[\s;&|)])/i.test(around)) scanCode(hd, out, 'heredoc');
    else if (/[\s;&|(](?:\S*[\\/])?(?:bash|sh|zsh|dash|ksh)(?:\.exe)?(?=[\s;&|)])/i.test(around)) walk(hd, 'bash', out, depth + 1);
    else if (/[\s;&|(](?:\S*[\\/])?(?:pwsh|powershell)(?:\.exe)?(?=[\s;&|)])/i.test(around)) walk(hd, 'ps', out, depth + 1);  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
    return pre + post;
  });
  const hereStrings = [];
  body = body.replace(/@(["'])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/g, (m0, _q, hs) => { hereStrings.push(hs); return " '__HERESTRING__' "; });
  const { cmds, subs, uncertain } = shellLib.tokenize(body, mode === 'cmd' ? 'cmd' : mode);
  // PowerShell 引數括號判不準（斷詞器標記）而這段有網路指令或網址：目標可能被切丟，記一筆無法判斷（失敗即擋）
  if (uncertain && /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget|ssh|scp|xh)\b|:\/\//i.test(body.replace(LOCAL_ASSIGN, '$1'))) out.push({ raw: '?', write: false, via: 'ps-bracket' });
  // 同一條指令裡的字面變數指派（B=https://host; curl "$B/x"、$b = 'https://host'）：值是字面就代入，含變數的不代
  // （2026-11-13 重放：三次測試站寫入全是這個寫法，不代入就整批放行）
  // 候選值＝這一層所有指派的值，不分在使用點前後：迴圈本體、函式本體、重複的命令替換會在後段指派之後再執行
  // （B=本機; for …; do curl "$B"; B=正式站; done 第二趟連的是正式站），只取「前面最後一次」會漏判。
  // 同名多值各判一次，哪一個值連到不准的主機都算（寧可多判，不可讓某一個值替其他值放行）。
  // 使用點之前沒有任何指派（curl "$H"; H=允許）另加一個 DYN：前段的 $H 可能來自環境，交給呼叫端擋。
  const assigns = [];
  const assign = (k, v, pos) => assigns.push({ k, v, pos });
  for (const c of cmds) {
    const w = c.words;
    if (!w.length) continue;
    let m = null;
    // 一行串接時指派可能跟在關鍵字後面（if x; then B=…; fi、for …; do B=…; done、! B=…、time B=…）：先跳過關鍵字
    // export／declare／typeset／local／readonly（含 -x 這類旗標）後面的 X=值 同樣是指派
    let s = 0;
    while (s < w.length && !w[s].q && /^(?:if|then|else|elif|do|while|until|!|time|\{)$/.test(w[s].v)) s++;
    if (s < w.length && !w[s].q && /^(?:export|declare|typeset|local|readonly)$/.test(w[s].v)) {
      s++;
      while (s < w.length && /^-/.test(w[s].v)) s++;
    }
    if (s < w.length && w[s].lead && (m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w[s].v))) {
      for (let k = s; k < w.length && w[k].lead && (m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w[k].v)); k++) assign(m[1], m[2], w[k].start);
    } else if ((m = /^\$([A-Za-z_]\w*)=([\s\S]+)$/.exec(w[0].v)) && w.length === 1) assign('ps:' + m[1].toLowerCase(), m[2], w[0].start);
    else if (/^\$[A-Za-z_]\w*$/.test(w[0].v) && w[1] && w[1].v === '=' && w.length === 3) assign('ps:' + w[0].v.slice(1).toLowerCase(), w[2].v, w[0].start);
  }
  const own = new Map();        // 變數 → 這一層所有指派的值（含變數或命令替換的值記成 DYN）
  const firstPos = new Map();   // 變數 → 這一層第一次指派的位置
  for (const x of assigns) {
    if (!own.has(x.k)) own.set(x.k, new Set());
    own.get(x.k).add(/[$`]/.test(x.v) ? DYN : x.v);
    if (!firstPos.has(x.k) || x.pos < firstPos.get(x.k)) firstPos.set(x.k, x.pos);
  }
  const keyOf = (name) => {
    if (vars.has(name) || own.has(name)) return name;
    const pk = 'ps:' + name.toLowerCase();
    return mode === 'ps' && (vars.has(pk) || own.has(pk)) ? pk : null;
  };
  // 位置 pos 的使用點能拿到的候選值；這一層與外層都沒指派過回 null（原樣保留 $X，由主機判斷記成無法判斷）
  const candAt = (key, pos) => {
    const s = new Set([...(vars.get(key) || []), ...(own.get(key) || [])]);
    if (!s.size) return null;
    if (!vars.has(key) && !(firstPos.get(key) < pos)) s.add(DYN);
    return [...s];
  };
  // 傳給內層（命令替換、env -S）的候選值表
  const varsAt = (pos) => {
    const at = new Map();
    for (const k of new Set([...vars.keys(), ...own.keys()])) at.set(k, new Set(candAt(k, pos)));
    return at;
  };
  const VAR_RE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g;
  // 一組字串裡用到的變數各取候選值，展開成多組；組合超過上限時改成每個變數輪自己的值、其他變數取第一個值
  // （每個值至少判到一次）。回傳 [[展開後字串…], …]
  const expandAll = (strs, pos) => {
    const names = [];
    for (const u of strs) for (const m of String(u).matchAll(VAR_RE)) {
      const k = keyOf(m[1] || m[2]);
      if (k && !names.some((x) => x[0] === k)) names.push([k, candAt(k, pos)]);
    }
    let combos = [new Map()];
    for (const [k, vs] of names) {
      const next = [];
      for (const base of combos) for (const v of vs) next.push(new Map(base).set(k, v));
      combos = next;
      if (combos.length > COMBO_CAP) break;
    }
    if (combos.length > COMBO_CAP) {
      combos = [];
      for (const [k, vs] of names) for (const v of vs) {
        const c = new Map(names.map(([k2, vs2]) => [k2, vs2[0]]));
        c.set(k, v);
        combos.push(c);
      }
    }
    return combos.map((c) => strs.map((u) => String(u).replace(VAR_RE, (m0, a, b) => {
      const k = keyOf(a || b);
      const v = k ? c.get(k) : undefined;
      return v !== undefined && v !== DYN ? v : m0;
    })));
  };
  // 命令替換的位置：以它在原文第一次出現的位置為準（$(…) 內容是字串、不帶位置）；
  // 同一段文字重複出現時取最早那次，「之前有沒有指派」的判斷因此偏嚴，候選值本來就不分前後
  for (const sub of subs) { const p = body.indexOf(sub); walk(sub, mode, out, depth + 1, varsAt(p < 0 ? 0 : p), inXargs); }
  let interpStdin = false;
  for (const c of cmds) {
    const w = c.words;
    // env -S／--split-string 的值會被拆開當指令執行：當成一條 shell 指令遞迴判讀
    // 只看指令位置上的 env（前面只有變數指派與其他包裝指令）：echo env -S … 只是文字
    // xargs 會把標準輸入或 -a 檔案裡的字串接在指令後面當參數：真正的目標不在命令列上
    let viaXargs = !!inXargs;
    for (let k = 0, wrap = null; k < w.length; k++) {
      const v = w[k].v;
      if (w[k].lead && /^[A-Za-z_]\w*\+?=/.test(v)) continue;
      if (wrap && /^-/.test(v)) { if (v === '--') break; if (WO.takesNext(wrap, v)) k++; continue; }
      if (wrap === 'env' && /^[A-Za-z_]\w*=/.test(v)) continue;
      if (wrap === 'timeout' && /^\d/.test(v)) { wrap = 'timeout-done'; continue; }
      const n = exeOf(v);
      if ((mode === 'ps' && w[k].q) || !WO.WRAP[n]) break;
      wrap = n;
      if (n === 'xargs') viaXargs = true;
      if (n === 'env') {
        const inner = WO.envSplitString(w, k + 1);
        if (inner) for (const [s] of expandAll([inner], w[k].start)) walk(s, 'bash', out, depth + 1, varsAt(w[k].start), viaXargs);
      }
    }
    const i = exeIndex(w, mode);
    if (i >= w.length) continue;
    const raw = String(w[i].v).replace(/^.*[\\/]/, '').toLowerCase();
    const n = exeOf(w[i].v);
    const tail = w.slice(i + 1);
    // 參數裡的變數各取候選值展開成多組，每一組各判一次（下面各分支的 continue 是換下一組）
    for (const ev of expandAll(tail.map((x) => x.v), w[i].start)) {
      const args = tail.map((x, j) => (ev[j] === x.v ? x : Object.assign({}, x, { v: ev[j] })));
      // 網址從檔案讀入（curl -K／--config、wget -i／--input-file）：目標靜態算不出，記一筆「無法判斷」交給呼叫端擋
      const push = (r, via) => {
        for (const u of r.urls) out.push({ raw: u, write: r.write, via });
        if (r.fromFile || viaXargs) out.push({ raw: '', write: r.write, via, fromFile: true });
      };
      // xargs 執行的內嵌程式碼：參數從標準輸入補進來，程式碼裡有網路呼叫時目標就可能不在命令列上，記一筆「無法判斷」
      const scanArg = (code, via) => {
        scanCode(code, out, via);
        if (viaXargs && NET_CODE.test(String(code))) out.push({ raw: '', write: CODE_WRITE.test(String(code)), via, fromFile: true });
      };
      if (n === 'curl' || n === 'wget') {
        // PowerShell 5.1 裡不帶 .exe 的 curl／wget 是 Invoke-WebRequest 的別名；看參數長相決定用哪套解析
        const psAlias = mode === 'ps' && !/\.exe$/.test(raw) && args.some((x) => /^-(?:uri|method|body|infile|headers|outfile|usebasicparsing)\b/i.test(x.v));
        push(psAlias ? parsePsWeb(args) : (n === 'curl' ? parseCurl(args) : parseWget(args)), n);
        continue;
      }
      if (/^(?:invoke-webrequest|iwr|invoke-restmethod|irm)$/.test(n)) { push(parsePsWeb(args), n); continue; }
      if (n === 'ssh') { push(parseSsh(args, false), 'ssh'); continue; }
      if (n === 'scp') { push(parseSsh(args, true), 'scp'); continue; }
      if (n === 'http' || n === 'https' || n === 'xh') { push(parseHttpie(args), n); continue; }
      if (PY.test(n)) {
        const ci = args.findIndex((x) => /^-[A-Za-z]*c$/.test(x.v));
        if (ci >= 0) { if (args[ci + 1]) scanArg(args[ci + 1].v, 'python -c'); continue; }
        if (!args.some((x) => !/^-/.test(x.v)) || args.some((x) => x.v === '-')) interpStdin = true;
        continue;
      }
      if (JS.test(n)) {
        const ei = args.findIndex((x) => /^(?:-e|--eval|-p|--print)$/.test(x.v));
        if (ei >= 0) { if (args[ei + 1]) scanArg(args[ei + 1].v, n + ' -e'); continue; }
        if (!args.some((x) => !/^-/.test(x.v)) || args.some((x) => x.v === '-')) interpStdin = true;
        continue;
      }
      if (SH.test(n)) {
        const ci = args.findIndex((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x.v));
        if (ci >= 0 && args[ci + 1]) walk(args[ci + 1].v, 'bash', out, depth + 1, null, viaXargs);
        continue;
      }
      if (n === 'powershell' || n === 'pwsh') {  // portable-ok: 只比對指令字面，不執行
        const ci = args.findIndex((x) => /^[-/]c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(x.v));
        if (ci >= 0) walk(args.slice(ci + 1).map((x) => x.v).join(' '), 'ps', out, depth + 1, null, viaXargs);
        continue;
      }
      if (n === 'cmd') {
        const ci = args.findIndex((x) => /^\/\/?[ck]$/i.test(x.v));
        if (ci >= 0) walk(args.slice(ci + 1).map((x) => x.v).join(' '), 'cmd', out, depth + 1, null, viaXargs);
        continue;
      }
      if (n === 'eval') { walk(args.map((x) => x.v).join(' '), 'bash', out, depth + 1, null, viaXargs); continue; }
      if (n === 'invoke-expression' || n === 'iex') { walk(args.map((x) => x.v).join(' '), 'ps', out, depth + 1, null, viaXargs); continue; }
    }
  }
  if (interpStdin) hereStrings.forEach((h) => scanCode(h, out, 'here-string'));
  // here-string 也可能被當成指令執行（powershell -Command @'…'@、iex @'…'@、$s=@'…'@; iex $s）：
  // 內容一律再以 PowerShell 判讀一次（只是資料時裡面沒有網路指令，不會多出目標；寧可多判）
  hereStrings.forEach((h) => walk(h, 'ps', out, depth + 1, null, inXargs));
}


// HTTPie（http／https／xh）：[METHOD] URL [資料項…]；帶資料項（key=value、key:=json、field@file）或寫入動詞＝寫入
const HTTPIE_VAL = new Set(['-a', '--auth', '-A', '--auth-type', '-o', '--output', '--session', '--session-read-only', '--cert',
  '--cert-key', '--verify', '--proxy', '--timeout', '--print', '-p', '--pretty', '-s', '--style', '--format-options', '--boundary',
  '--max-redirects', '--max-headers', '--default-scheme', '--response-charset', '--response-mime', '--ssl', '--ciphers']);
function parseHttpie(args) {
  const urls = [];
  let write = false, url = null;
  for (let k = 0; k < args.length; k++) {
    const v = args[k].v;
    if (/^-/.test(v)) {
      const eq = v.indexOf('=');
      const name = eq > 0 && /^--/.test(v) ? v.slice(0, eq) : v;
      if (/^(?:-f|--form|--multipart)$/.test(name)) write = true;
      if (HTTPIE_VAL.has(name) && eq < 0) k++;
      continue;
    }
    if (url === null) {
      if (/^[A-Za-z]+$/.test(v) && /^(?:get|head|options|post|put|patch|delete)$/i.test(v)) { if (WRITE_VERB.test(v)) write = true; continue; }
      // 網址＝第一個像網址／主機的位置參數；不像的（選項表沒收的帶值選項的值，如 --max-redirects 5）跳過續找，
      // 不能把它當成網址、讓真正的網址掉進資料項分支而沒被判
      // :3000/x 是 HTTPie 的本機簡寫（localhost:3000/x）
      if (/^:\d|^:\//.test(v)) { url = v; urls.push('localhost' + v); } else if (looksLikeBareHost(v)) { url = v; urls.push(v); }
      continue;
    }
    if (/^[^=:@\s]+==/.test(v)) continue;   // name==value 是查詢參數（GET 照樣帶），不是送出的資料
    if (/^[^=:@\s]+(?::=|=@|:=@|=|@)/.test(v)) write = true;
  }
  return { urls, write };
}

// 主函式：command 原文（不需先剝 heredoc 或註解），mode＝'bash'｜'ps'
function targetsOf(command, mode) {
  const found = [];
  walk(String(command || ''), mode === 'ps' ? 'ps' : 'bash', found, 0);
  const merged = new Map();
  let unknown = null;
  let dynamic = null;
  for (const f of found) {
    if (f.fromFile) { unknown = (unknown || false) || !!f.write; continue; }
    const h = hostOf(f.raw);
    if (!h) {
      // 主機段是同一條指令裡沒有字面指派的變數（export 以外的來源、read、$(…)、環境檔）：
      // 算不出就回報成無法判斷，由呼叫端擋下（原本直接略過＝放行，任何沒列舉到的指派寫法都繞得過）
      if (isDynamicHost(f.raw)) dynamic = (dynamic || false) || !!f.write;
      continue;
    }
    merged.set(h, (merged.get(h) || false) || !!f.write);
  }
  const res = [...merged].map(([host, write]) => ({ host, write }));
  if (unknown !== null) res.push({ host: '', write: unknown, unknown: true });
  if (dynamic !== null) res.push({ host: '', write: dynamic, unknown: true, dynamic: true });
  return res;
}

module.exports = { targetsOf, hostOf, isLocal, exeIndex };
