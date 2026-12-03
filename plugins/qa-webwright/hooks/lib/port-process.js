'use strict';
/**
 * port-process — 從 port 找到「此刻在 LISTEN 的 process」，推出它讀設定檔時會看的目錄。
 *
 * 為什麼：同一台機器常同時跑好幾套服務（主線、別的分支、別人的 session），環境檔寫的值要跟
 * **實際在跑、正在被測的那一套**比，而不是跟原始碼裡的某一份比——兩者可能不同步，
 * 也可能根本不是同一套。比錯對象時症狀從來不是「環境拿錯」，而是很後面的斷言紅燈。
 *
 * 取得方式（查不到一律回 null，呼叫端當「無從判斷」放行）：
 *   Windows       netstat -ano 找 LISTENING 的 pid（含 IPv6） → Get-CimInstance 取 ExecutablePath／CommandLine
 *   macOS／Linux  lsof -nP -iTCP:<port> -sTCP:LISTEN 取 pid → lsof -d cwd 取工作目錄（Linux 先試 /proc/<pid>/cwd）
 *                 → ps -o command= 取命令列
 * 候選目錄＝工作目錄 ＋ 命令列裡真的存在的路徑（檔案取其目錄）＋ 執行檔所在目錄；由近到遠往上找目標檔。
 *   路徑落在 node_modules 裡（vite 這類由套件啟動的工具）→ 改取 node_modules 外面那層，否則會把套件自己當專案根；
 *   路徑落在 bin 裡（.NET 建置輸出）→ 先試 bin 的上一層（dotnet run 讀的是專案目錄那份設定），再試原目錄。
 * 時間：所有子程序共用 LOOKUP_BUDGET_MS，用完就當查不到（fail-open），不讓 hook 被外層逾時砍掉；netstat 輸出同一次呼叫內共用。
 * LISTEN 判定：Windows 認狀態欄含 LISTEN，或對方位址是 :0（非英文系統的 netstat 會把狀態字樣在地化）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CALL_MS = 4000;
const LOOKUP_BUDGET_MS = 9000;
// 預算與 netstat 快取屬於「一次 hook 執行」：hook 每次都是新 process，自然重來；
// 長駐的呼叫端（測試框架反覆輪詢）要自己呼叫 reset()，否則會沿用舊快照、或預算早已用完
let started = Date.now();

function run(cmd, args) {
  const left = LOOKUP_BUDGET_MS - (Date.now() - started);
  if (left < 500) return null;
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: Math.min(CALL_MS, left), windowsHide: true });
    if (r.error || r.status !== 0) return null;
    return String(r.stdout || '');
  } catch (_) {
    return null;
  }
}

let netstatOut;

function pidOfPort(port) {
  if (!/^\d{1,5}$/.test(String(port))) return null;
  if (process.platform === 'win32') {
    if (netstatOut === undefined) netstatOut = run('netstat', ['-ano']); // 不加 -p TCP：那會漏掉只聽 IPv6（[::]:port）的服務
    const out = netstatOut;
    if (!out) return null;
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      // Proto  Local  Foreign  State  PID
      if (cols.length >= 5 && /^TCP/i.test(cols[0]) && (/LISTEN/i.test(cols[3]) || /:0$/.test(cols[2]))
        && new RegExp(':' + port + '$').test(cols[1]) && /^\d+$/.test(cols[4]) && cols[4] !== '0') return cols[4];
    }
    return null;
  }
  const out = run('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-Fp']);
  if (!out) return null;
  const m = /^p(\d+)$/m.exec(out);
  return m ? m[1] : null;
}

function infoOfPid(pid) {
  if (process.platform === 'win32') {
    const ps = "$p = Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "'; "
      + 'if ($p) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; '
      + '@{ exe = $p.ExecutablePath; cmd = $p.CommandLine } | ConvertTo-Json -Compress }';
    const out = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]); // portable-ok: 只在 win32 分支執行，macOS／Linux 走下方 lsof／ps
    if (!out || !out.trim()) return null;
    try {
      const j = JSON.parse(out.trim());
      return { pid, cwd: null, exe: j.exe || null, cmd: j.cmd || '' };
    } catch (_) {
      return null;
    }
  }
  let cwd = null;
  try {
    cwd = fs.readlinkSync('/proc/' + pid + '/cwd');
  } catch (_) {
    const out = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
    const m = out ? /^n(\/.*)$/m.exec(out) : null;
    cwd = m ? m[1] : null;
  }
  const cmd = (run('ps', ['-o', 'command=', '-p', String(pid)]) || '').trim();
  return { pid, cwd, exe: null, cmd };
}

// 命令列裡像路徑的字詞（去引號）；相對路徑以工作目錄解析。只收真的存在的。
function pathsInCommand(cmd, cwd) {
  const found = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) !== null) {
    let w = m[1] || m[2] || m[3] || '';
    w = w.replace(/^--?[\w-]+=/, ''); // --project=src/App 這種
    if (!/[\\/]/.test(w)) continue;
    const abs = path.isAbsolute(w) ? w : (cwd ? path.resolve(cwd, w) : null);
    if (!abs) continue;
    try {
      const st = fs.statSync(abs);
      found.push(st.isDirectory() ? abs : path.dirname(abs));
    } catch (_) {
      /* 不存在就不是線索 */
    }
  }
  return found;
}

// 一個線索目錄 → 依序要試的目錄：node_modules 裡的取外層；bin 裡的先試 bin 上一層
function expand(d) {
  const abs = path.resolve(d);
  const parts = abs.split(/[\\/]/);
  // 切到磁碟根時要補分隔符：「C:」會被 path.resolve 解成該磁碟當下的工作目錄，不是根目錄
  const join = (arr) => {
    const s = arr.join(path.sep);
    if (!s) return path.sep;
    return /^[A-Za-z]:$/.test(s) ? s + path.sep : s;
  };
  const nm = parts.findIndex((x) => x.toLowerCase() === 'node_modules');
  if (nm > 0) return [join(parts.slice(0, nm))];
  let bin = -1;
  parts.forEach((x, i) => { if (x.toLowerCase() === 'bin') bin = i; });
  if (bin > 0) return [join(parts.slice(0, bin)), abs];
  return [abs];
}

function candidateDirs(info) {
  const dirs = [];
  const add = (d) => {
    if (!d) return;
    for (const e of expand(d)) if (!dirs.some((x) => path.resolve(x) === path.resolve(e))) dirs.push(e);
  };
  if (info.cwd) add(info.cwd);
  for (const d of pathsInCommand(info.cmd, info.cwd)) add(d);
  if (info.exe) add(path.dirname(info.exe));
  return dirs;
}

// 從候選目錄由近到遠往上找 rel（最多 up 層）；回第一個存在的絕對路徑
function findUp(dirs, rel, up) {
  for (const d of dirs) {
    let cur = path.resolve(d);
    for (let i = 0; i <= up; i++) {
      const f = path.join(cur, rel);
      if (fs.existsSync(f)) return f;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return null;
}

// Windows：命令列沒有路徑線索時（`dotnet App.dll` 在 build 目錄裡直接啟動、命令列只有相對檔名，CIM 也不給工作目錄），
// 改查該 process 已載入的模組路徑：ModuleName 符合 like（PowerShell -like 樣式，如 MyApp*）的第一個模組所在目錄。
// 其他平台已有工作目錄（/proc 或 lsof -d cwd），不需要這條。查不到回 null。
function moduleDirOfPid(pid, like) {
  if (process.platform !== 'win32' || !/^[\w.*?-]{1,80}$/.test(String(like || ''))) return null;
  const ps = '(Get-Process -Id ' + Number(pid) + ').Modules | Where-Object { $_.ModuleName -like \'' + like + '\' } | '
    + 'Select-Object -First 1 -ExpandProperty FileName';
  const out = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]); // portable-ok: 只在 win32 分支執行
  const f = out ? out.trim() : '';
  return f ? path.dirname(f) : null;
}

// 預算是否已用完（呼叫端拿來判斷「查不到」是真的沒有，還是沒時間查——後者要出聲說這條沒驗到）
function exhausted() {
  return LOOKUP_BUDGET_MS - (Date.now() - started) < 500;
}

const cache = new Map();

// 回 { pid, dirs, cmd, exe } 或 null（查不到）。opts.moduleLike：見 moduleDirOfPid
function lookup(port, opts) {
  const like = opts && typeof opts.moduleLike === 'string' ? opts.moduleLike : '';
  const key = String(port) + '|' + like;
  if (cache.has(key)) return cache.get(key);
  let res = null;
  const pid = pidOfPort(port);
  if (pid) {
    const info = infoOfPid(pid);
    if (info) {
      res = { pid, dirs: candidateDirs(info), cmd: info.cmd, exe: info.exe, cwd: info.cwd };
      if (like) {
        const md = moduleDirOfPid(pid, like);
        if (md) for (const e of expand(md)) if (!res.dirs.some((x) => path.resolve(x) === path.resolve(e))) res.dirs.unshift(e);
      }
    }
  }
  cache.set(key, res);
  return res;
}

// process 目錄 → 原始碼樹：source_map=[{from_regex, to}]。from_regex 比對正斜線絕對路徑，to 是相對專案根的目標
// （可用 $1…$9 帶入擷取群組）。目標不存在時，在目標的上一層找「去掉 -_. 後、不分大小寫」同名的目錄
// （build-feature-x 對回 wt/featurex 這類命名差異）。對應出的目錄排在原目錄之前（先找原始碼，再找建置產出）。
function mapDirs(dirs, map, root) {
  if (!Array.isArray(map) || !map.length) return dirs;
  const out = [];
  const norm = (s) => String(s).toLowerCase().replace(/[-_.]/g, '');
  for (const d of dirs) {
    const posix = path.resolve(d).replace(/\\/g, '/');
    for (const m of map) {
      if (!m || typeof m.from_regex !== 'string' || typeof m.to !== 'string') continue;
      let rx;
      try {
        rx = new RegExp(m.from_regex, 'i');
      } catch (_) {
        continue;
      }
      const hit = rx.exec(posix);
      if (!hit) continue;
      const target = path.resolve(root || '.', m.to.replace(/\$(\d)/g, (_a, n) => hit[Number(n)] || ''));
      let found = null;
      if (fs.existsSync(target)) found = target;
      else {
        try {
          const parent = path.dirname(target);
          const want = norm(path.basename(target));
          const name = fs.readdirSync(parent).find((x) => norm(x) === want);
          if (name) found = path.join(parent, name);
        } catch (_) {
          /* 上一層讀不到：這條對應不成立 */
        }
      }
      if (found && !out.some((x) => path.resolve(x) === path.resolve(found))) out.push(found);
    }
  }
  for (const d of dirs) if (!out.some((x) => path.resolve(x) === path.resolve(d))) out.push(d);
  return out;
}

function reset() {
  started = Date.now();
  netstatOut = undefined;
  cache.clear();
}

module.exports = { lookup, findUp, pathsInCommand, pidOfPort, candidateDirs, reset, expandDir: expand, mapDirs, exhausted, moduleDirOfPid };
