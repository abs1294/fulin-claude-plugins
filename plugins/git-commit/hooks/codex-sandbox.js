#!/usr/bin/env node
// harness-kind: module
// 判斷「這台電腦的 Codex 沙箱讀不讀得到檔」——guard-codex-diff-embed.js 與 flow.sh prepare 共用這一份，不各寫一套。
//
// 規則：
//   - 非 Windows（macOS／Linux）：讀得到。這兩個平台的 codex 唯讀沙箱本來就能讀檔。
//   - Windows：Codex 設定檔有設 windows 沙箱才算讀得到。設定檔＝CODEX_HOME 指向的目錄（沒設就是家目錄的 .codex）底下的 config.toml。
//     認得三種寫法，值必須是 "unelevated" 或 "elevated"（大小寫照 codex，只收小寫）：
//       [windows]                          windows.sandbox = "unelevated"     windows = { sandbox = "unelevated" }
//       sandbox = "unelevated"             （放在任何 [表] 之前的頂層）        （頂層 inline table）
//     讀不到檔、沒設、值不認得、同一個鍵寫兩次（TOML 本身就不合法）→ 讀不到。
//   - 起因：Windows 沒設這個時，codex 起的 powershell／bash／cat 一律回 `blocked by policy`（2026-09 起實測）；
//     設了 [windows] sandbox = "unelevated" 後 `codex exec -s read-only` 與 companion 唯讀 task 都讀得到（2026-12-22／23 實測）。
//
// 範圍：防手滑，不是完整的 TOML parser。認得註解（# 到行尾，引號內的 # 不算）、表頭與鍵名的引號與空白、
// 單雙引號字串值；多行字串、陣列表 [[...]] 裡的同名鍵、跳脫字元、[profiles.x.windows] 這類 profile 設定都不處理
// （profile 只在指定 -p 時生效，git-commit 派工不指定，所以不算）。
//
// 測試用的環境變數（hook 案例用它注入，不依賴這台電腦的真設定）：
//   GIT_COMMIT_CODEX_PLATFORM：覆寫平台判斷（win32／darwin／linux）
//   CODEX_HOME、USERPROFILE（Windows）／HOME（其他）：照 codex 自己的找法決定設定檔位置
//
// 直接執行（flow.sh 用）：node codex-sandbox.js → 印一行「yes<TAB>理由」或「no<TAB>理由<TAB>設定檔路徑」，exit 0。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const OK_VALUES = ['unelevated', 'elevated'];

function platformOf(env) {
  return String(env.GIT_COMMIT_CODEX_PLATFORM || process.platform);
}

function configPathOf(env, platform) {
  if (env.CODEX_HOME) return path.join(env.CODEX_HOME, 'config.toml');
  const home = (platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  return path.join(home, '.codex', 'config.toml');
}

// 去掉行尾註解：引號外的 # 之後全部丟掉
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

// 鍵名正規化：去空白、去各段的引號；"windows" . sandbox → windows.sandbox
function normKey(k) {
  return k.split('.').map((s) => s.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')).join('.');
}

// 字串值：只收單行的 "..." 或 '...'；其他型別回 null
function strValue(v) {
  const m = v.trim().match(/^"([^"\\]*)"$|^'([^']*)'$/);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : null;
}

// 回傳 { readable, reason, configPath }
function check(env) {
  env = env || process.env;
  const platform = platformOf(env);
  if (platform !== 'win32') {
    return { readable: true, reason: '非 Windows（' + platform + '），codex 唯讀沙箱讀得到檔', configPath: null };
  }
  const configPath = configPathOf(env, platform);
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); }
  catch (e) { return { readable: false, reason: 'Windows，讀不到 Codex 設定檔', configPath }; }
  text = text.replace(/^\uFEFF/, '');

  let table = '';          // 目前所在的表；'' ＝頂層
  const found = [];        // 找到的 windows 沙箱設定值（原字串或 null＝型別不認得）
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^\[\[(.*)\]\]$/))) { table = '[[' + normKey(m[1]) + ']]'; continue; }
    if ((m = line.match(/^\[(.*)\]$/))) { table = normKey(m[1]); continue; }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = normKey(line.slice(0, eq));
    const val = line.slice(eq + 1);
    if (table === 'windows' && key === 'sandbox') found.push(strValue(val));
    else if (table === '' && key === 'windows.sandbox') found.push(strValue(val));
    else if (table === '' && key === 'windows') {
      const im = val.trim().match(/^\{(.*)\}$/);
      if (im) {
        for (const part of im[1].split(',')) {
          const e2 = part.indexOf('=');
          if (e2 >= 0 && normKey(part.slice(0, e2)) === 'sandbox') found.push(strValue(part.slice(e2 + 1)));
        }
      }
    }
  }
  if (found.length === 0) {
    return { readable: false, reason: 'Windows，Codex 設定檔沒有設 [windows] sandbox', configPath };
  }
  if (found.length > 1) {
    return { readable: false, reason: 'Windows，Codex 設定檔的 windows sandbox 寫了 ' + found.length + ' 次（TOML 不合法）', configPath };
  }
  const v = found[0];
  if (v === null || !OK_VALUES.includes(v)) {
    return { readable: false, reason: 'Windows，[windows] sandbox 的值不是 "unelevated" 或 "elevated"', configPath };
  }
  return { readable: true, reason: 'Windows，Codex 設定檔已設 [windows] sandbox = "' + v + '"', configPath };
}

// 讀不到時給人看的設定方法（hook 擋下訊息與 flow.sh 共用）
function howToEnable(configPath) {
  return '在 ' + (configPath || '~/.codex/config.toml') + ' 加這兩行：\n'
    + '[windows]\n'
    + 'sandbox = "unelevated"\n'
    + '設好後所有專案的 Codex 審查都能讀檔（這是這台電腦的 Codex 設定，不是專案設定）。';
}

module.exports = { check, howToEnable, configPathOf };

if (require.main === module) {
  let r;
  try { r = check(process.env); }
  catch (e) { r = { readable: false, reason: '判斷時出錯（' + e.message + '），當作讀不到', configPath: null }; }
  process.stdout.write((r.readable ? 'yes' : 'no') + '\t' + r.reason + (r.readable ? '' : '\t' + (r.configPath || '')) + '\n');
}
