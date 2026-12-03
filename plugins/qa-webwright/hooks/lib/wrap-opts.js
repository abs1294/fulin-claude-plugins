'use strict';
// 包裝指令（env／sudo／doas／nice／timeout／xargs）吃值的選項：唯一一份清單。
// 指令辨識要跳過包裝層才看得到真正的執行檔（sudo -u qa curl …、env --unset VAR python -m pytest …），
// 值要連選項一起跳過，否則值會被當成執行檔。lib/remote-targets.js（主機判斷）與 lib/runs-pytest.js
// （pytest 偵測的指令位置 regex 與斷詞走訪）都讀這一份，不各自列。
//
// 解析照 getopt：短選項可合併（sudo -nu qa），群內第一個吃值的字母之後還有字就是黏寫的值（sudo -uqa），
// 沒有才吃下一個字；長選項 --name=值 黏寫不吃下一個字，--name 值 才吃。

// 無原型的物件：WRAP[n] 對 constructor、toString 這類名稱不得成立
const WRAP = Object.assign(Object.create(null), {
  env: { short: 'uCS', long: ['unset', 'chdir', 'split-string'] },
  sudo: { short: 'ugUhpCDrtT', long: ['user', 'group', 'other-user', 'host', 'prompt', 'close-from', 'chdir', 'role', 'type', 'command-timeout'] },
  doas: { short: 'uC', long: [] },
  nice: { short: 'n', long: ['adjustment'] },
  timeout: { short: 'ks', long: ['kill-after', 'signal'] },
  // xargs：-a -d -E -I -L -n -P -s 吃值；小寫 -i -l -e 只接黏寫的值（-i{}），空一格的下一個字是指令
  xargs: { short: 'adEILnPs', long: ['arg-file', 'delimiter', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'] },
  // 沒有吃值選項、但會帶旗標的包裝：旗標也要跳過（time -p curl …、command -p curl …）
  time: { short: 'fo', long: ['format', 'output'] },
  command: { short: '', long: [] },
  exec: { short: 'a', long: [] },
  nohup: { short: '', long: [] },
});

// 接回指令字串時的單一字：含空白或 shell 特殊字元就用單引號包住（裡面的單引號照 shell 寫法跳脫）
function shellWord(v) {
  return /^[\w@%+=:,./-]+$/.test(v) ? v : "'" + String(v).replace(/'/g, "'\\''") + "'";
}

// env -S／--split-string 的值會被拆開當指令執行，後面的參數接在那串指令之後：
// `env -S 'curl -s' https://h` 實際跑的是 `curl -s https://h`。回傳整串指令（找不到回 null）。
// -S 可與不吃值的短旗標 -i -0 -v 併寫（env -iS 'curl …'）。
// words 為 [{v}]，從 env 的下一個字看起
function envSplitString(words, start) {
  const rest = (k) => words.slice(k).map((w) => ' ' + shellWord(w.v)).join('');
  for (let j = start; j < words.length; j++) {
    const v = words[j].v;
    if (v === '--' || !/^-|^[A-Za-z_]\w*=/.test(v)) return null;
    if (/^(?:-[i0v]*S|--split-string)$/.test(v)) return j + 1 < words.length ? words[j + 1].v + rest(j + 2) : null;
    const m = /^(?:-[i0v]*S|--split-string=)(.+)$/.exec(v);
    if (m) return m[1] + rest(j + 1);
    if (takesNext('env', v)) j++;
  }
  return null;
}

// token 是 name 的選項時，它的值是不是下一個字
function takesNext(name, token) {
  const spec = WRAP[name];
  if (!spec || !/^-/.test(token) || token === '-' || token === '--') return false;
  if (/^--/.test(token)) return token.indexOf('=') < 0 && spec.long.includes(token.slice(2));
  for (let k = 1; k < token.length; k++) if (spec.short.includes(token[k])) return k === token.length - 1;
  return false;
}

// 選項的值：引號片段（可含空白）或非空白字元重複出現（env -C "dir name"、sudo -u 'qa user'、-I{}）。
// 三種開頭字元互斥，重複時不回溯
const VAL = String.raw`(?:"[^"\n]*"|'[^'\n]*'|[^\s"'])+`;
// 給 regex 用：「 選項（含它吃的值）」重複零到多次。四種寫法互斥（短選項群以吃值字母結尾且後接獨立的值、
// 長選項帶獨立的值、長選項、其他短選項），同一段字只有一種吃法，指令不匹配時不會指數回溯。
// 選項之後可再接一個單獨的「--」（選項結束：env -- cmd、sudo -- bash）。
function optsPattern(name) {
  const spec = WRAP[name];
  const end = String.raw`(?:\s+--(?=\s))?`;
  if (!spec.short && !spec.long.length) return String.raw`(?:\s+-[A-Za-z0-9][\w-]*)*` + end;
  const longVal = spec.long.length ? String.raw`|--(?:` + spec.long.join('|') + String.raw`)\s+(?!-)` + VAL : '';
  return String.raw`(?:\s+(?:-[A-Za-z0-9]*[` + spec.short + String.raw`]\s+(?!-)` + VAL + longVal
    + String.raw`|--[\w-]+(?:=(?:` + VAL + String.raw`)?)?|-[A-Za-z0-9](?:[\w-]|"[^"\n]*"|'[^'\n]*')*))*` + end;
}

// 以文字比對指令開頭的地方（heredoc 餵給誰）：env -S／--split-string 的值就是要執行的指令，
// 把 `env -S 'python -'`、`env --split-string="bash"`、`env -S'python -'`、`env -S python -` 還原成 `env python -`，
// 之後照一般寫法判（斷詞走訪那條路用上面的 envSplitString，兩邊認同一種寫法）
function unwrapEnvSplit(s) {
  return String(s)
    .replace(/(\benv\b[^\n;&|]*?)\s(?:-[i0v]*S|--split-string)(?:=|\s*)(["'])([^"'\n]*)\2/g, '$1 $3')
    .replace(/(\benv\b[^\n;&|]*?)\s(?:-[i0v]*S|--split-string)(?:=|\s+)?(?=[^\s"'=])/g, '$1 ');
}

// bash 的引號只影響字怎麼拼："python"、e"nv"、'sudo' 執行的就是 python、env、sudo。
// 從原文辨識指令名（heredoc 前面接的是不是 python／shell）之前，先把不含空白的引號段去掉引號；
// 含空白的（env -S 'python -' 的值）留給 unwrapEnvSplit 處理。$、反引號、反斜線開頭的段不動（展開結果不是字面）
const DEQ_RE = /(["'])([^\s"'`$\\]*)\1/g;
// 去引號後的文字＋每個字元在原文的位置（map[i]＝text[i] 在原文的索引，尾端多一格＝原文長度）：
// 在去引號的文字上比對到的位置換算回原文（執行目錄、環境變數以原文位置判斷）
function dequoteMap(s) {
  s = String(s);
  let text = '';
  const map = [];
  let last = 0;
  for (const m of s.matchAll(DEQ_RE)) {
    for (let i = last; i < m.index; i++) { text += s[i]; map.push(i); }
    for (let i = 0; i < m[2].length; i++) { text += m[2][i]; map.push(m.index + 1 + i); }
    last = m.index + m[0].length;
  }
  for (let i = last; i < s.length; i++) { text += s[i]; map.push(i); }
  map.push(s.length);
  return { text, map };
}
function dequoteWords(s) {
  return dequoteMap(s).text;
}

module.exports = { WRAP, VAL, takesNext, optsPattern, envSplitString, unwrapEnvSplit, dequoteWords, dequoteMap };
