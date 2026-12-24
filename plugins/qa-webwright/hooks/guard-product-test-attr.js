#!/usr/bin/env node
/**
 * guard-product-test-attr — qa-webwright 的 PreToolUse(Write|Edit|MultiEdit、Bash|PowerShell)＋PostToolUse／PostToolUseFailure(Bash|PowerShell) hook：
 * 不准為了測試在產品碼新增測試專用屬性（data-testid、data-test、data-qa、data-cy、data-e2e 這一類）。
 *
 * 為什麼：測試要配合產品，產品不替測試留掛鉤。規則只寫在文件裡時照樣一路加進去——多半是寫功能的當下就加，
 * 不是 QA 才加；而且畫面上一旦有了，照著鄰近寫法又會再加。所以掛在「寫檔當下」，對主對話與子代理一視同仁。
 *
 * 啟動條件：專案有 tests/e2e/qa-webwright.json 就啟動，**不必另外設定**（其他閘要有自己的規則段，本閘例外：
 *   既有專案的參數檔沒有這一段，要求先設定等於沒有守門）。product_test_attr.enabled=false 或 hook.enabled=false 關閉。
 *   product_test_attr: { enabled, exclude_globs: ["相對專案根的路徑"], message_extra }
 * 攔截點：
 *   ① Write／Edit／MultiEdit 產品檔：寫入後的測試屬性比寫入前多 → 擋。只看「有沒有變多」：
 *      既有的照留、改值、移除都放行（要不要清掉既有的由使用者決定）。
 *      多出來的每一個在 HEAD 裡都找得到同一段（屬性＋值）→ 當成把既有元素搬檔、拆元件，放行；是不是真的搬，提交時再驗。
 *   ② 提交前（PreToolUse）：git-commit 流程的 flow.sh review-record／ship／amend → 掃 staged，有新增就擋（這個流程只提交 staged，範圍確定）。
 *      合併收尾（含 --squash）不檢查：別的分支早就提交過的不是這次新增。
 *   ③ 提交後（PostToolUse；整條指令失敗時是 PostToolUseFailure，例如提交成功但 push 被拒）：git commit、flow.sh ship／amend → 執行前先記下 HEAD 移動過幾次，執行後看這條指令真的建了哪些 commit、各改了什麼，有新增就要求修掉再 amend。
 *      直接下的 git commit 只靠這一步：add 路徑、pathspec、變數、heredoc 訊息寫法太多，從指令推算範圍會誤擋或漏擋。
 *   ②③ 裡同一批 diff 從別處搬來的（同一段屬性在別檔被刪掉）不算新增，刪一個抵一個；
 *      使用者同意保留時在該指令帶 `# test-attr-ok:<理由>`。
 * 只認「設定屬性」的寫法（清單見 SETTERS）；讀取、移除、選擇器、檔名網址、註解都不在清單內，自然不算。
 *   元件自己接收 data-testid（參數或 props 解構、型別）算新增：那就是產品在替測試留掛鉤。
 * 產品檔＝前端與樣板副檔名，且路徑上沒有測試目錄（tests、e2e-tests、Shop.Tests、UnitTests…）、檔名不是測試／stories／測試工具設定檔。
 * message_extra 附在拒絕訊息尾。
 * 已知限制：換成別的名字（如 class="qa-save"）認不出，靠規則文件；同一條指令 commit 完就 push 的，③ 發現時已經推出去；repo 或 worktree 是同一條指令才建的、merge --squash 與提交寫在同一條指令的，③ 分不出來；
 *   reset 後重新提交，使用者先前同意保留的會再問一次；同一個 repo 同時跑兩條提交指令，先跑完的那條 ③ 不檢查；
 *   不帶值的 <b data-testid> 不算；字串裡整段 HTML（如 html.includes('<b data-testid="x">')）分不出是不是要輸出，照算。
 * FAIL-OPEN：設定壞 → 靜默放行；git 讀不到 → 放行；hook 自身例外 → 放行但出聲。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const G = require('./lib/qa-gate-common.js');

const NAME = '(?:qa|cy|pw|e2e|selenium|automation|test(?:[-_]?id)?)(?:-[\\w-]+)?(?![\\w-])';
// 設定屬性的寫法，連同值一起取（比對「是不是同一段搬過去」用）。清單外的一律不算
const SETTERS = [
  // 標籤屬性：data-testid="x"、:data-testid="x"、data-testid={x}（前面是 [ 的是選擇器、? & # / . 的是網址或檔名；沒加引號的值要緊接等號，隔空格的是說明文字）
  '(?<![\\w\\-/.?&#\'"]|\\[\\s*|/\\s+)data-' + NAME + '\\s*=(?!=)(?:\\s*(?:"[^"]*"|\'[^\']*\'|\\{[^}]*\\})|[^\\s>"\'{]+)',
  // 物件鍵：{ 'data-testid': id }，解構接收 const { 'data-testid': id } = props 也算；case 'data-testid':、三元式 c ? 'data-qa' : x 不算
  '(?<!\\bcase\\s+|\\?\\s*)(["\'])data-' + NAME + '\\1\\s*\\??:\\s*[^,}\\n]+',
  // 設定屬性的呼叫：setAttribute('data-testid', id)、.attr('data-testid', id)、Attributes.Add("data-testid", id)
  '(?:setAttribute(?:NS)?|attr|Attributes\\.Add|MergeAttribute)\\(\\s*(["\'])data-' + NAME + '\\2\\s*,\\s*[^)\\n]+',
  // 索引賦值：attrs['data-testid'] = id
  '\\[\\s*(["\'])data-' + NAME + '\\3\\s*\\]\\s*=(?![=>])\\s*[^;\\n]+',
  '\\bdataset\\.(?:test[iI]d|qa|cy|e2e)\\s*=(?![=>])\\s*[^;\\n]+',
];
const ATTR = new RegExp(SETTERS.join('|'), 'gi');
// 前面緊貼文字、引號、} 或 * 的 /* 不是註解（accept="image/*"、"*/*"、`${base}/*`）
const COMMENT = /<!--[\s\S]*?-->|<%--[\s\S]*?--%>|@\*[\s\S]*?\*@|(?<![\w*"'`}])\/\*[\s\S]*?\*\/|^[ \t]*\*.*$|(?:^|\s)\/\/.*$/gm;
const PRODUCT_EXT = /\.(vue|svelte|astro|jsx?|tsx?|mjs|cjs|html?|cshtml|vbhtml|razor|aspx|ascx|master|php|erb|jspx?|ftl|hbs|ejs|twig|jinja2?|cs|java)$/i;
// 路徑任一段（含檔名）以 . _ - 切開後有測試字樣；或 UnitTests、LoginTests.cs、setupTests.ts 這種駝峰結尾
const TEST_WORD = /(^|[._-])(tests?|specs?|e2e|mocks?|cypress|playwright|vitest|jest|stories|storybook|cy|node_modules)([._-]|$)/i;
const TEST_CAMEL = /[a-z]Tests?(\.\w+)?$/;
const GIT_MS = 6000;

function attrs(s) {
  return String(s || '').replace(COMMENT, '').match(ATTR) || [];
}

// after 比 before 多出來的那些（逐個抵銷，同一段出現兩次算兩個）
function extra(before, after) {
  const left = before.slice();
  return after.filter((a) => {
    const i = left.indexOf(a);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

// 設定：找得到參數檔就啟動。先看目標自己所在的專案，再看 session 所在的專案（目標在另一個 worktree 時）
function loadConfig(input, dir) {
  const loc = G.findConfig({ cwd: dir }) || G.findConfig(input);
  if (!loc) return null;
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(loc.file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (_) {
    return null;
  }
  if (!G.isObj(cfg) || (G.isObj(cfg.hook) && cfg.hook.enabled === false)) return null;
  const sec = cfg.product_test_attr === undefined || cfg.product_test_attr === null ? {} : cfg.product_test_attr;
  if (!G.isObj(sec) || sec.enabled === false) return null;
  if (sec.exclude_globs !== undefined && !G.strList(sec.exclude_globs)) return null;
  return { root: loc.root, sec, exclude: (sec.exclude_globs || []).map(G.globToRegex) };
}

// base＝判斷「在不在測試目錄」的起點：專案根以上的目錄名（例如專案剛好放在 …/test/ 底下）不算
function isProduct(abs, conf, base) {
  let rel = G.toPosix(path.relative(conf.root, abs));
  if (rel.startsWith('../') || path.isAbsolute(rel)) rel = G.toPosix(path.relative(base, abs));
  const isTest = rel.split('/').some((s) => TEST_WORD.test(s) || TEST_CAMEL.test(s));
  return PRODUCT_EXT.test(rel) && !isTest && !conf.exclude.some((r) => r.test(rel));
}

function checkWrite(input, ti) {
  if (typeof ti.file_path !== 'string' || !ti.file_path) return null;
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const abs = path.resolve(cwd, G.nativePath(ti.file_path));
  let before = [];
  let after = [];
  if (typeof ti.content === 'string') {
    after = attrs(ti.content);
    if (!after.length) return null;
    try {
      before = attrs(fs.readFileSync(abs, 'utf8'));
    } catch (_) {
      /* 新檔 */
    }
  } else {
    for (const e of Array.isArray(ti.edits) ? ti.edits : [ti]) {
      if (!G.isObj(e)) continue;
      before = before.concat(attrs(e.old_string));
      after = after.concat(attrs(e.new_string));
    }
  }
  if (after.length <= before.length) return null;
  const conf = loadConfig(input, path.dirname(abs));
  if (!conf || !isProduct(abs, conf, cwd)) return null;
  const fresh = extra(before, after);
  if (allInHead(path.dirname(abs), fresh)) return null;
  return { conf, problems: [ti.file_path + '：這次寫入會多出 ' + (after.length - before.length) + ' 個測試專用屬性（' + show(fresh) + '）'] };
}

function show(list) {
  return [...new Set(list)].slice(0, 5).map((x) => x.slice(0, 80)).join('、');
}

// 多出來的每一段在 HEAD 都有一模一樣的（搬檔、拆元件）
function allInHead(dir, list) {
  if (!list.length || list.length > 200 || list.some((x) => /\n/.test(x))) return false;
  let d = dir;
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  const uniq = [...new Set(list)];
  const top = git(d, ['rev-parse', '--show-toplevel']);
  if (top === null) return false;
  const out = git(path.resolve(G.nativePath(top.trim())), ['grep', '-h', '-F'].concat(...uniq.map((x) => ['-e', x]), ['HEAD', '--']));
  return out !== null && uniq.every((x) => out.includes(x));
}

function git(dir, args) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off'].concat(args), {
    cwd: dir, encoding: 'utf8', timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  return r.error || r.status !== 0 ? null : String(r.stdout || '');
}

const DIFF_OPTS = ['-U0', '--no-color', '--no-ext-diff', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

// diff 裡「淨增加」測試屬性的產品檔
function scanDiff(root, out, conf) {
  const files = []; // 整檔刪除的（+++ /dev/null）也留著：它是搬移來源
  let cur = null;
  let header = false; // 標頭只在 diff --git 到第一個 @@ 之間：內容行也可能長成 --- 或 +++ 開頭
  for (const line of String(out || '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      header = true;
      cur = null;
    } else if (line.startsWith('@@')) header = false;
    else if (header) {
      if (!line.startsWith('+++ ')) continue;
      const f = line.slice(4).replace(/\t$/, '').replace(/^b\//, '');
      cur = files.find((v) => v.f === f && f !== '/dev/null');
      if (!cur) files.push(cur = { f, minus: [], plus: [] });
    } else if (cur && line[0] === '+') cur.plus.push(line.slice(1));
    else if (cur && line[0] === '-') cur.minus.push(line.slice(1));
  }
  // 各檔淨減少的才能抵別檔的新增，而且用一次少一個：刪一個不能換來到處都加
  let moved = [];
  for (const v of files) {
    v.plus = attrs(v.plus.join('\n'));
    v.minus = attrs(v.minus.join('\n'));
    if (v.minus.length > v.plus.length) moved = moved.concat(extra(v.plus, v.minus));
  }
  const bad = [];
  for (const v of files) {
    if (v.plus.length <= v.minus.length || !isProduct(path.join(root, v.f), conf, root)) continue;
    const added = extra(v.minus, v.plus);
    const fresh = extra(moved, added);
    moved = extra(added, moved);
    if (fresh.length) bad.push(v.f + '：多出 ' + Math.min(fresh.length, v.plus.length - v.minus.length) + ' 個（' + show(fresh) + '）');
  }
  return bad;
}

// 指令裡的提交動作 → [{ dir, flow }]；flow＝flow.sh 的子指令，直接下的 git commit 沒有這個值
function commitTargets(input, cmd) {
  const sh = G.scanShell(cmd, G.shellOpts(input));
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const targets = [];
  let m;
  const gitRe = /(?<![\w.-])git(?:\.exe)?((?:\s+(?:-C\s*(?:"[^"\n]*"|'[^'\n]*'|\S+)|-c\s+(?:"[^"\n]*"|'[^'\n]*'|\S+)|--[\w-]+(?:=\S+)?))*)\s+commit(?![\w-])/g;
  while ((m = gitRe.exec(sh.code)) !== null) {
    if (sh.kind[m.index] !== 0 || !G.atCommandPosition(sh, m.index)) continue;
    const from = m.index + m[0].length;
    if (/\s--dry-run(?=\s|$)/.test(sh.bare.slice(from, G.segmentEnd(sh, from)))) continue;
    let dir = G.cdChain(sh, m.index, cwd);
    for (const c of m[1].matchAll(/\s-C\s*("[^"\n]*"|'[^'\n]*'|\S+)/g)) {
      const v = G.unquote(c[1]);
      if (typeof dir === 'string') dir = /[$`]/.test(v) ? null : path.resolve(dir, G.nativePath(v));
    }
    if (typeof dir === 'string') targets.push({ dir });
  }
  // 腳本路徑常放在變數裡（F=…/flow.sh; bash "$F" ship .）
  const flowRe = /(?:flow\.sh|\$\{?\w+\}?)["']?\s+(review-record|ship|amend)\s+("[^"\n]*"|'[^'\n]*'|[^\s;&|]+)/g;
  while (/flow\.sh/.test(sh.code) && (m = flowRe.exec(sh.code)) !== null) {
    if (!G.atCommandPosition(sh, G.wordStart(sh, m.index))) continue;
    const base = G.cdChain(sh, m.index, cwd);
    const repo = G.unquote(m[2]);
    if (typeof base === 'string' && !/[$`]/.test(repo)) targets.push({ dir: path.resolve(base, G.nativePath(repo)), flow: m[1] });
  }
  return targets;
}

function gitPath(root, name) {
  const p = git(root, ['rev-parse', '--git-path', name]);
  return p === null ? null : path.resolve(root, G.nativePath(p.trim()));
}

// 合併收尾（含 --squash）
function merging(root) {
  return ['MERGE_HEAD', 'SQUASH_MSG'].some((f) => {
    const p = gitPath(root, f);
    return p !== null && fs.existsSync(p);
  });
}

// HEAD 移動紀錄目前有幾筆
function headMoves(root) {
  const p = gitPath(root, 'logs/HEAD');
  try {
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).length;
  } catch (_) {
    return 0; // 還沒有任何提交
  }
}

// 指令執行前記下 HEAD 移動過幾次，執行後多出來的才是「這條指令」做的（提交失敗、舊的 commit 都不會誤算）
function snapshot(root, id) {
  const file = gitPath(root, SNAPSHOT);
  if (!file || typeof id !== 'string' || !id) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ id, moves: headMoves(root), merging: merging(root) }));
  } catch (_) {
    /* 寫不進去 → 提交後不檢查 */
  }
}

// 這條指令建的每一顆 commit 改了什麼，接在一起算淨增加：前一顆加、後一顆又拿掉，最後沒留下就不算。
// 每顆都跟它提交前的 HEAD 比：只改訊息的 amend 差異為空
function committedDiff(root, id) {
  let snap;
  try {
    const file = gitPath(root, SNAPSHOT);
    snap = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (snap.id !== id) return null;
    fs.unlinkSync(file);
  } catch (_) {
    return null; // 沒有執行前的紀錄（例如 repo 是同一條指令才建的）→ 不猜
  }
  if (snap.merging) return null;
  const added = headMoves(root) - snap.moves;
  if (added <= 0) return null;
  const log = String(git(root, ['log', '-g', '-n', String(added + 1), '--format=%H%x09%gs', 'HEAD']) || '').trim();
  const moves = log ? log.split('\n').map((l) => l.split('\t')) : [];
  let out = '';
  for (let i = 0; i < Math.min(added, moves.length); i++) {
    if (!/^commit(?: \((?:amend|initial)\))?:/.test(moves[i][1] || '')) continue;
    out += (moves[i + 1] ? git(root, ['diff'].concat(DIFF_OPTS, [moves[i + 1][0], moves[i][0]]))
      : git(root, ['show', '--format='].concat(DIFF_OPTS, [moves[i][0]]))) || '';
  }
  return out;
}

const SNAPSHOT = 'qa-webwright-commit-base'; // 放在該 repo（或 worktree）自己的 git 目錄

function checkCommit(input, cmd, after) {
  if (!/\bcommit\b|flow\.sh/.test(cmd)) return null;
  const problems = [];
  const seen = new Set();
  let conf = null;
  for (const t of commitTargets(input, cmd)) {
    if (!fs.existsSync(t.dir) || (after && t.flow === 'review-record')) continue;
    const c = loadConfig(input, t.dir);
    const top = c && git(t.dir, ['rev-parse', '--show-toplevel']);
    if (!top) continue;
    const root = path.resolve(G.nativePath(top.trim()));
    if (!after && t.flow !== 'review-record') snapshot(root, input.tool_use_id);
    if ((!after && !t.flow) || seen.has(root)) continue;
    seen.add(root);
    const out = after ? committedDiff(root, input.tool_use_id)
      : merging(root) ? null : git(root, ['diff', '--cached'].concat(DIFF_OPTS));
    if (!out) continue;
    const bad = scanDiff(root, out, c);
    if (bad.length) conf = c;
    for (const b of bad) if (problems.indexOf(b) < 0) problems.push(b);
  }
  if (!problems.length) return null;
  const ok = G.okMarker(cmd, 'test-attr');
  if (ok) return null;
  return { conf, problems, commit: true, after, emptyReason: ok === '' };
}

let event = 'PreToolUse'; // failOpen 要知道這次是哪個事件、哪個專案
let input = null;
function main() {
  input = G.readInput();
  if (!input) return;
  const ti = G.isObj(input.tool_input) ? input.tool_input : {};
  // 整條指令失敗時觸發的是 PostToolUseFailure，但 commit 可能已經建好（commit 完 push 被拒）
  const after = /^PostToolUse(Failure)?$/.test(input.hook_event_name || '');
  if (after) event = input.hook_event_name;
  const hit = /^(Write|Edit|MultiEdit)$/.test(String(input.tool_name || '')) ? (after ? null : checkWrite(input, ti))
    : typeof ti.command === 'string' ? checkCommit(input, ti.command, after) : null;
  if (!hit) return;
  const todo = hit.after ? '這顆 commit 已經建好：拿掉這些屬性後併回同一顆（amend）；已經推上遠端的先告訴使用者，不要自行改寫。'
    : '拿掉這些屬性再' + (hit.commit ? '提交' : '寫入') + '。';
  const text = G.capText(G.withExtra(G.listMessage('[product-test-attr] 不准為了測試在產品碼新增測試專用屬性', hit.problems,
    todo + '畫面上其他元素已經有這類屬性也一樣，不是可以照著加的理由；換個名字的測試掛鉤也不行。\n'
    + '測試要找元素時依序用：\n'
    + '  1. 產品本來就有的：id、name、role／label、元件樣式名、路由、元素結構\n'
    + '  2. 語系鍵取當前語系的譯文\n'
    + '  3. 位置或順序（第 N 欄、第一個選項）\n'
    + '  4. 測試執行時自己 setAttribute 打標記，產品碼不動\n'
    + '元素真的沒有可辨認的 role 或 label，是產品本身的無障礙問題：回報給使用者，補的是給人用的 label，不是測試屬性。\n'
    + (hit.commit
      ? '使用者明確同意保留時，才在提交指令後面加 `# test-attr-ok:<使用者同意的理由>`；沒問過使用者不可自行加。' + (hit.emptyReason ? '（這次有帶標記但理由太短）' : '')
      : '不要改用 shell 寫檔繞過，提交時會再掃一次。確實需要（例如使用者決定採用這類屬性）先問使用者，由使用者決定要不要在 tests/e2e/qa-webwright.json 設 product_test_attr。')), hit.conf.sec));
  if (hit.after) {
    process.stderr.write(text); // PostToolUse 以 exit 2 回饋給模型
    process.exitCode = 2;
  } else G.deny(text);
}

try {
  main();
} catch (e) {
  G.failOpen('product-test-attr', e, event, input); // FAIL-OPEN，但出聲
}
