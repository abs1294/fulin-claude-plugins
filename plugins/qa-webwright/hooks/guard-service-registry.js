#!/usr/bin/env node
/**
 * guard-service-registry — qa-webwright 的服務登記簿 hook（同一支檔掛兩個事件，lib/service-registry.js 是登記簿本體）。
 *
 *   PostToolUse(Bash|PowerShell)：指令起了本機服務 → 把「port → PID → 本 session」寫進登記簿。
 *     判準：指令像在起服務（service_registry.start_regex，預設 dotnet run／*.dll、vite、npm|yarn|pnpm run dev|serve|preview|start、
 *     Start-Process、nohup、uvicorn、flask run、manage.py runserver、java -jar、跑 .ps1／.sh 腳本）；
 *     候選 port 取自指令字面與指令引用到的 .ps1／.sh 腳本內文；該 port 現在在 LISTEN，且 PID 啟動時間在
 *     max_age_min（預設 15）分鐘內才登記——老早就在跑的服務誰先「看到」都不算擁有者；查不到啟動時間就不登記（寧漏勿錯）。
 *     背景起法（Start-Process／nohup）時服務可能還沒 LISTEN：最多再等兩次、每次 1.5 秒。
 *   PreToolUse(Bash|PowerShell)：擋兩件事
 *     A. 殺別的 session 登記在案、還活著的服務：Stop-Process -Id／taskkill /PID／kill <pid>／kill-port <port>，
 *        以及用 port 反查 PID 再殺的寫法；Stop-Process -Name、taskkill /IM、pkill、killall 整批殺法，
 *        名字符合 kill_names_regex 且別的 session 有活的登記就擋。
 *     B. 拿別的 session 的服務跑測試：指令真的會執行 pytest（lib/runs-pytest.js），而 test_url_envs 列的環境變數
 *        （同指令 inline／export／source 的環境檔）指到的 port，登記的擁有者是別的 session。
 *     放行：目標沒登記（不知道是誰的，不猜）、擁有者就是本 session、登記的 PID 已死，或指令帶
 *        `# kill-ok:<理由>`（A）／`# port-ok:<理由>`（B），理由去掉標點至少 4 字；放行寫進稽核檔。
 *
 * 啟動條件：專案 tests/e2e/qa-webwright.json 的 service_registry.enabled === true（**預設關閉**；hook.enabled=false 全關）。
 * 極限（刻意不處理）：殺法藏在腳本檔裡看不到；PID 用變數帶且指令沒有 port 字樣 → 解析不出目標、放行；
 *   登記簿只收本 hook 認得的起法；子代理與主對話的 session_id 相同，主對話起的服務派 QA 去用不會被擋。
 * FAIL-OPEN：hook 自身例外 → 放行但出聲（systemMessage＋additionalContext）。
 */
'use strict';
const fs = require('fs');
const G = require('./lib/qa-gate-common.js');
const R = require('./lib/service-registry.js');
const RP = require('./lib/runs-pytest.js');
const RT = require('./lib/remote-targets.js');
const WO = require('./lib/wrap-opts.js');

// 起服務的判準：每段指令從執行檔開始比、開頭對齊（環境變數設定、包裝指令與其選項、if／then、. 由 exeIndex 跳過）。
// cat start.sh、git diff start.sh、grep 5173 vite.config.ts 只是讀檔——整條文字比會被當成起服務，
// 把近期起、還沒登記的別人服務錯登記成本 session 的。service_registry.start_regex 自訂時一樣從執行檔開始、開頭對齊比
const DEFAULT_START = String.raw`(?:\S*[\\/])?(?:dotnet(?:\.exe)?\s+(?:run\b|\S+\.dll\b)`
  + String.raw`|(?:npx(?:\.cmd)?\s+|node(?:\.exe)?\s+\S*[\\/])?vite(?:\.js|\.cmd)?(?:\s|$)`
  + String.raw`|(?:npm|yarn|pnpm)(?:\.cmd)?\s+(?:run\s+)?(?:dev|serve|preview|start)\b|Start-Process\b`
  + String.raw`|(?:python[\d.]*w?|py)(?:\.exe)?\s+(?:-m\s+(?:uvicorn|flask\s+run)\b|\S*manage\.py\s+runserver\b)`
  + String.raw`|uvicorn\b|flask\s+run\b|java(?:\.exe)?\s+(?:-\S+\s+)*?-jar\b`
  + String.raw`|(?:bash|sh|zsh|dash|ksh|pwsh|powershell|source)(?:\.exe)?\s+(?:\S+\s+)*?\S*\.(?:ps1|sh)(?:\s|$)`  // portable-ok: 只比對指令字面（辨識起服務的腳本），不執行
  + String.raw`|\S*\.(?:ps1|sh)(?:\s|$))`;
const DEFAULT_KILL_NAMES = 'dotnet|node|vite|java|python|uvicorn|gunicorn|ruby|php';
const KILL_TOKEN = /\bStop-Process\b|\btaskkill\b|\bkill-port\b|\bpkill\b|\bkillall\b|(?:^|[\s;|&(])kill\s+(?:-\w+\s+)*[\d$]/im; // portable-ok: 只比對指令字面，不執行
const sleep = (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* 同步等待：hook 不能 async 拖過 stdin end */ }
};

function okMarker(cmd, kind) {
  return G.okMarker(cmd, kind);
}

function killTargets(cmd) {
  const pids = new Set();
  const ports = new Set();
  const names = [];
  let m;
  const grab = (re, into) => {
    re.lastIndex = 0;
    while ((m = re.exec(cmd))) for (const x of m[1].split(/[\s,]+/)) if (/^\d+$/.test(x)) into.add(Number(x));
  };
  grab(/Stop-Process\b[^\n|;]*?-Id\s+((?:\d+\s*,?\s*)+)/gi, pids);
  grab(/Stop-Process\s+((?:\d+\s*,?\s*)+)(?![\w-])/gi, pids);
  grab(/taskkill\b[^\n|;]*?(?:\/\/?|-)PID\s+(\d+)/gi, pids); // portable-ok: 只比對指令字面，不執行
  grab(/(?:^|[\s;|&(])kill\s+(?:-\w+\s+)*((?:\d+\s+)*\d+)/gim, pids);
  grab(/kill-port\s+((?:\d{4,5}\s*,?\s*)+)/gi, ports);
  const nameRe = /Stop-Process\b[^\n|;]*?-Name\s+([\w.,*-]+)|taskkill\b[^\n|;]*?\/IM\s+([\w.*-]+)|\b(?:pkill|killall)\s+(?:-\w+\s+)*([\w.*-]+)/gi; // portable-ok: 只比對指令字面
  while ((m = nameRe.exec(cmd))) names.push((m[1] || m[2] || m[3]).toLowerCase());
  if (/Stop-Process\b[^\n]*\$|taskkill\b[^\n]*\$|kill\s+(?:-\w+\s+)*\$|OwningProcess|lsof\s[^\n]*-t/i.test(cmd)) { // portable-ok: 只比對指令字面
    for (const p of R.extractPorts(cmd)) ports.add(p);
  }
  return { pids, ports, names };
}

// 測試指向的 port：test_url_envs 列的變數（同指令 inline／export／source 環境檔、或 process env）的值裡的 :port
function testPorts(input, cmd, envs) {
  const ports = new Set();
  const sh = G.scanShell(cmd, G.shellOpts(input));
  const cwd = input.cwd || process.cwd();
  const dirAt = (i) => {
    const d = G.cdChain(sh, i, cwd);
    return typeof d === 'string' ? d : null;
  };
  // 每一次跑 pytest 的位置各取一次值（同一條指令中途改了網址變數，前後兩輪指向不同 port）；
  // 再加上整條指令最後的值（沒有可辨認的 pytest 字樣時的原行為）
  const at = [undefined];
  const runRe = /\b(?:pytest|py\.test)\b/gi;
  let rm;
  while ((rm = runRe.exec(cmd)) !== null) at.push(rm.index);
  for (const name of envs) {
    for (const beforeIdx of at) {
      const got = G.resolvedEnv(sh, name, { bases: [cwd], dirAt, beforeIdx });
      const v = got && got.value ? String(got.value) : '';
      const m = /:(\d{2,5})(?:[/?#]|$)/.exec(v) || /^(\d{2,5})$/.exec(v);
      if (m) ports.add(Number(m[1]));
    }
  }
  return [...ports];
}

function describe(e) {
  return 'port ' + e.port + '／PID ' + e.pid + '，session ' + R.shortSession(e.session) + ' 於 '
    + String(e.startedAt || e.registeredAt || '').replace('T', ' ').slice(0, 16) + ' 起'
    + (e.cmdline ? '（' + e.cmdline.slice(0, 120) + '）' : '');
}

function judgePre(input, sec, root) {
  const cmd = String((input.tool_input || {}).command || '');
  if (!cmd) return null;
  const session = String(input.session_id || '');
  const envs = G.strList(sec.test_url_envs) ? sec.test_url_envs : [];
  // bash 的引號只影響字怎麼拼（"kill" 111、ki"ll" 111 執行的是 kill）：殺程序的判斷對原文與去引號的文字都比、目標取聯集
  const cmdQ = WO.dequoteWords(cmd);
  const wantKill = KILL_TOKEN.test(cmd) || KILL_TOKEN.test(cmdQ);
  const wantTest = envs.length > 0 && RP.runsPytest(cmd, { cwd: input.cwd, shell: input.tool_name === 'PowerShell' ? 'ps' : 'bash', roots: [root] });  // portable-ok: 只比對指令字面（辨識 shell 種類），不執行
  if (!wantKill && !wantTest) return null;
  const lst0 = R.listeners();
  const loaded = R.load(root);
  const before = loaded.services.length;
  const reg = R.prune(loaded, lst0);
  if (reg.services.length !== before) {
    try {
      R.update(root, (r) => R.prune(r, lst0)); // 鎖內重讀再清，不蓋掉別的 session 剛寫的登記
    } catch (_) { /* 清過期項寫不回去不影響判定 */ }
  }
  const others = reg.services.filter((s) => s.session !== session);
  if (!others.length) return null;
  const lst = lst0;
  const pidOfPort = (port) => {
    const l = lst.find((x) => x.port === port);
    return l ? l.pid : null;
  };
  const audit = (kind, ok, hits) => R.audit(root, kind + '-ok session=' + R.shortSession(session) + ' reason=' + ok
    + ' targets=' + hits.map((e) => e.port + '/' + e.pid).join(','));

  if (wantKill) {
    const t = killTargets(cmd + '\n' + cmdQ);
    for (const port of t.ports) {
      const pid = pidOfPort(port);
      if (pid) t.pids.add(pid);
    }
    const hits = [];
    for (const pid of t.pids) {
      const e = R.ownerOfPid(reg, pid);
      if (e && e.session !== session) hits.push(e);
    }
    const nameRe = G.re(typeof sec.kill_names_regex === 'string' ? sec.kill_names_regex : DEFAULT_KILL_NAMES);
    for (const n of t.names) {
      if (nameRe && nameRe.test(n)) for (const e of others) if (!hits.includes(e)) hits.push(e);
    }
    if (hits.length) {
      const ok = okMarker(cmd, 'kill');
      if (ok) {
        audit('kill', ok, hits);
        return null;
      }
      return '[服務登記簿] 這條指令會殺掉別的 session 登記在案、還活著的服務：\n'
        + hits.map((e) => '  • ' + describe(e)).join('\n') + '\n'
        + '同一個專案開兩個 session 時，殺掉別人的服務＝對方正在跑的那輪測試整輪打到錯的碼（或整輪斷線）。\n'
        + '請改成：自己另起一個 port，或先確認對方那個 session 已經收工。\n'
        + '確定要殺（對方已收工、或那是殘留程序）就在指令尾加 `# kill-ok:<理由>`（理由至少 4 字），會寫進稽核檔 ' + R.auditFile(root)
        + (ok === '' ? '\n（你已帶 # kill-ok，但理由不足 4 字）' : '');
    }
  }
  if (wantTest) {
    const hits = [];
    for (const port of testPorts(input, cmd, envs)) {
      const e = R.ownerOfPort(reg, port);
      if (e && e.session !== session && !hits.includes(e)) hits.push(e);
    }
    if (hits.length) {
      const ok = okMarker(cmd, 'port');
      if (ok) {
        audit('port', ok, hits);
        return null;
      }
      return '[服務登記簿] 這次測試指向的服務是別的 session 起的：\n'
        + hits.map((e) => '  • ' + describe(e)).join('\n') + '\n'
        + '對方隨時可能重建、停掉或換成別的建置，整輪結果會跑錯碼。\n'
        + '請改用自己起的服務（環境檔的 ' + envs.join('／') + ' 指到自己的 port），或先確認對方那個 session 已經收工。\n'
        + '確定要共用就在指令尾加 `# port-ok:<理由>`（理由至少 4 字），會寫進稽核檔 ' + R.auditFile(root)
        + (ok === '' ? '\n（你已帶 # port-ok，但理由不足 4 字）' : '');
    }
  }
  return null;
}

// 這條指令有沒有起服務：任一段指令（從執行檔開始的那幾個字）開頭對上啟動判準，或執行檔前面有 nohup
function startsService(input, cmd, src) {
  const startRe = G.re('^(?:' + src + ')');
  if (!startRe) return false;
  const mode = input.tool_name === 'PowerShell' ? 'ps' : 'bash';  // portable-ok: 依工具名選斷詞規則，不執行
  const { cmds } = RP.tokenize(G.scanShell(cmd, G.shellOpts(input)).code, mode);
  return cmds.some((c) => {
    const w = c.words.filter((x) => x.t === 'w');
    const i = RT.exeIndex(w, mode);
    if (w.slice(0, i).some((x) => /^nohup$/i.test(String(x.v).replace(/^.*[\\/]/, '')))) return true;
    return i < w.length && startRe.test(w.slice(i).map((x) => x.v).join(' '));
  });
}

function recordPost(input, sec, root) {
  const cmd = String((input.tool_input || {}).command || '');
  if (!cmd || !startsService(input, cmd, typeof sec.start_regex === 'string' ? sec.start_regex : DEFAULT_START)) return null;
  const ports = new Set(R.extractPorts(cmd));
  for (const p of R.scriptPathsIn(cmd, input.cwd)) {
    try {
      for (const x of R.extractPorts(fs.readFileSync(p, 'utf8'))) ports.add(x);
    } catch (_) { /* 讀不到就略過 */ }
  }
  // service_registry.ports 有設就只登記這些 port（避免把資料庫、IDE 之類的 port 當成服務）
  const want = Array.isArray(sec.ports) && sec.ports.length && sec.ports.every((x) => /^\d{1,5}$/.test(String(x)))
    ? new Set(sec.ports.map(Number)) : null;
  const cands = [...ports].filter((p) => !want || want.has(p));
  if (!cands.length) return null;
  let lst = R.listeners();
  for (let i = 0; i < 2 && !cands.some((p) => lst.some((l) => l.port === p)); i++) {
    sleep(1500);
    lst = R.listeners();
  }
  const maxAge = (Number.isInteger(sec.max_age_min) && sec.max_age_min > 0 ? sec.max_age_min : 15) * 60 * 1000;
  const now = Date.now();
  // 查程序資訊（外部指令，慢）在鎖外先做完；鎖內只重讀、清過期、登記、寫回
  const snap = R.prune(R.load(root), lst);
  const entries = [];
  for (const port of cands) {
    const l = lst.find((x) => x.port === port);
    if (!l) continue;
    const have = R.ownerOfPort(snap, port);
    if (have && have.pid === l.pid) continue; // 已有活的登記，擁有者不變
    const info = R.procInfo(l.pid);
    if (!info || !info.startedAt) continue;
    const started = Date.parse(info.startedAt);
    if (!Number.isFinite(started) || now - started > maxAge) continue;
    entries.push({ port, pid: l.pid, session: String(input.session_id || ''), startedAt: info.startedAt,
      cmdline: info.cmdline || '', cwd: String(input.cwd || '') });
  }
  if (!entries.length) return null;
  const done = R.update(root, (reg) => {
    R.prune(reg, lst);
    return entries.filter((e) => R.register(reg, e)).map((e) => e.port + '→PID ' + e.pid);
  });
  if (!done.length) return null;
  return '[服務登記簿] 已登記為本 session（' + R.shortSession(input.session_id) + '）的服務：' + done.join('、')
    + '。別的 session 要殺它或拿它跑測試會被擋；登記簿：' + R.registryFile(root);
}

let INPUT = null;
function main() {
  const input = G.readInput();
  INPUT = input;
  if (!input || Array.isArray(input)) return;
  const got = G.loadOptIn(input, 'service_registry');
  if (!got) return;
  const ev = input.hook_event_name;
  if (ev === 'PostToolUse') {
    const msg = recordPost(input, got.sec, got.loc.root);
    if (msg) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } }));
    return;
  }
  if (ev && ev !== 'PreToolUse') return;
  const reason = judgePre(input, got.sec, got.loc.root);
  if (reason) G.deny(G.withExtra(reason, got.sec));
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    G.failOpen('服務登記簿', e, INPUT && INPUT.hook_event_name === 'PostToolUse' ? 'PostToolUse' : 'PreToolUse', INPUT);
  }
}
module.exports = { judgePre, recordPost, killTargets, testPorts };
