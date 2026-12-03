'use strict';
/**
 * service-registry — 服務登記簿：記「哪個 session 在哪個 port 起了哪個程序」（不是 hook，不登錄 hooks.json）。
 *
 * 為什麼：「port 上跑的是哪一份碼」查得到，「是哪個 session 在用」沒有任何地方知道。同一個專案開兩個 session，
 * 彼此都把對方的服務當成自己的：一邊看命令列判「舊建置」就殺掉換成自己的，另一邊正在跑的那輪測試整輪打到別人的碼。
 *
 * 登記簿放在 <os.tmpdir()>/qa-webwright/<專案根 slug>/service-registry.json（跨 session 共用、不在專案裡、
 * 不會被版控或搜尋掃到）。格式：
 *   { "services": [ { "port": 18080, "pid": 12345, "session": "<session_id>", "startedAt": "<ISO>", "registeredAt": "<ISO>",
 *                     "cmdline": "<命令列，截 300 字>", "cwd": "<登記當下的 cwd>" } ] }
 * 讀取時一律先 prune：PID 已死、或該 port 現在聽的是別的 PID，就視為過期刪掉；登記簿只會「漏」不會「錯」。
 *
 * 平台：Windows 用 netstat -ano 與 Get-CimInstance；macOS／Linux 用 lsof 與 ps。查不到一律當「沒有」。
 * 測試注入：QA_SERVICE_REGISTRY_FILE（登記簿檔）、QA_SERVICE_REGISTRY_FAKE_NETSTAT（每行「port pid」）、
 *   QA_SERVICE_REGISTRY_FAKE_ALIVE（pid 清單，逗號分隔）、QA_SERVICE_REGISTRY_FAKE_PROC（JSON {"<pid>": {cmdline, startedAt}}）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { withLock } = require('./file-lock.js');

function slug(root) {
  return String(root || 'default').replace(/[^A-Za-z0-9]/g, '-').replace(/-+/g, '-').slice(-120);
}
function registryFile(root) {
  return process.env.QA_SERVICE_REGISTRY_FILE || path.join(os.tmpdir(), 'qa-webwright', slug(root), 'service-registry.json');
}
function auditFile(root) {
  return registryFile(root).replace(/\.json$/, '') + '-audit.log';
}

function load(root) {
  try {
    const o = JSON.parse(fs.readFileSync(registryFile(root), 'utf8'));
    return o && Array.isArray(o.services) ? o : { services: [] };
  } catch (_) {
    return { services: [] };
  }
}
function save(root, reg) {
  const f = registryFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ services: reg.services }, null, 1));
  fs.renameSync(tmp, f); // 整檔換掉：不會寫出半截 JSON
}
// 讀改寫一律走這裡：鎖內重新讀檔→mutate(reg) 改它→寫回，別的 session 剛寫進去的登記不會被蓋掉。
// mutate 回傳值原樣回給呼叫端；拿不到鎖丟錯（呼叫端照 fail-open 處理）。
function update(root, mutate) {
  return withLock(registryFile(root), () => {
    const reg = load(root);
    const res = mutate(reg);
    save(root, reg);
    return res;
  });
}
function audit(root, line) {
  try {
    const f = auditFile(root);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, new Date().toISOString() + ' ' + line + '\n');
  } catch (_) {
    /* 稽核寫不進去不影響閘 */
  }
}

function run(cmd, args, ms) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: ms || 8000, windowsHide: true });
    if (r.error || r.status !== 0) return null;
    return String(r.stdout || '');
  } catch (_) {
    return null;
  }
}

// 目前在 LISTEN 的 [{ port, pid }]
function listeners() {
  if (process.env.QA_SERVICE_REGISTRY_FAKE_NETSTAT) {
    try {
      return fs.readFileSync(process.env.QA_SERVICE_REGISTRY_FAKE_NETSTAT, 'utf8').split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/)).filter((a) => a.length >= 2 && /^\d+$/.test(a[0]) && /^\d+$/.test(a[1]))
        .map((a) => ({ port: Number(a[0]), pid: Number(a[1]) }));
    } catch (_) {
      return [];
    }
  }
  const res = [];
  if (process.platform === 'win32') {
    const out = run('netstat', ['-ano'], 10000);
    if (!out) return res;
    for (const line of out.split(/\r?\n/)) {
      const c = line.trim().split(/\s+/);
      if (c.length >= 5 && /^TCP/i.test(c[0]) && (/LISTEN/i.test(c[3]) || /:0$/.test(c[2])) && /^\d+$/.test(c[4]) && c[4] !== '0') {
        const m = /:(\d+)$/.exec(c[1]);
        if (m) res.push({ port: Number(m[1]), pid: Number(c[4]) });
      }
    }
    return res;
  }
  const out = run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], 10000);
  if (!out) return res;
  let pid = null;
  for (const line of out.split(/\r?\n/)) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
    const m = /^n.*:(\d+)$/.exec(line);
    if (m && pid) res.push({ port: Number(m[1]), pid });
  }
  return res;
}
function alive(pid) {
  if (process.env.QA_SERVICE_REGISTRY_FAKE_ALIVE !== undefined) {
    return process.env.QA_SERVICE_REGISTRY_FAKE_ALIVE.split(',').map((s) => Number(s.trim())).includes(Number(pid));
  }
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return !!(e && e.code === 'EPERM');
  }
}
// 程序命令列與啟動時間；查不到回 null（只在登記或要印訊息時叫）
function procInfo(pid) {
  if (process.env.QA_SERVICE_REGISTRY_FAKE_PROC) {
    try {
      const m = JSON.parse(fs.readFileSync(process.env.QA_SERVICE_REGISTRY_FAKE_PROC, 'utf8'));
      return m[String(pid)] || null;
    } catch (_) {
      return null;
    }
  }
  if (process.platform === 'win32') {
    const ps = '$ErrorActionPreference="SilentlyContinue"; $p = Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '"; '
      + 'if ($p) { [Console]::Out.Write(($p.CreationDate.ToUniversalTime().ToString("o")) + "|" + $p.CommandLine) }';
    const out = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], 8000); // portable-ok: 只在 win32 分支執行
    if (!out) return null;
    const i = out.indexOf('|');
    if (i < 0) return null;
    return { startedAt: out.slice(0, i).trim(), cmdline: out.slice(i + 1).trim().slice(0, 300) };
  }
  const out = run('ps', ['-o', 'lstart=', '-o', 'command=', '-p', String(pid)], 5000);
  if (!out || !out.trim()) return null;
  // lstart 固定 24 字元（例：Mon Nov 30 10:00:00 2026）
  const s = out.trim();
  const t = Date.parse(s.slice(0, 24));
  return { startedAt: Number.isFinite(t) ? new Date(t).toISOString() : '', cmdline: s.slice(24).trim().slice(0, 300) };
}

function prune(reg, lst) {
  const l = lst || listeners();
  const byPort = new Map(l.map((x) => [x.port, x.pid]));
  reg.services = reg.services.filter((s) => alive(s.pid) && (!byPort.has(s.port) || byPort.get(s.port) === s.pid));
  return reg;
}
// 同 port 同 pid 已有活的登記就不動（先登記的是擁有者，後來只是「看到它」的 session 搶不走）
function register(reg, entry) {
  if (reg.services.find((s) => s.pid === entry.pid && s.port === entry.port)) return false;
  reg.services = reg.services.filter((s) => s.port !== entry.port);
  reg.services.push(Object.assign({ registeredAt: new Date().toISOString() }, entry));
  return true;
}
const ownerOfPid = (reg, pid) => reg.services.find((s) => s.pid === Number(pid)) || null;
const ownerOfPort = (reg, port) => reg.services.find((s) => s.port === Number(port)) || null;
const shortSession = (s) => String(s || '').slice(0, 8) || '（未知）';

// 從指令字面抓 port（--urls、--port、-p N、localhost:N、-LocalPort、findstr／grep ":N"）；只收 1024～65535
function extractPorts(text) {
  const t = String(text || '');
  const found = new Set();
  const res = [
    /--urls[=\s]+["']?[^\s"']*?:(\d{4,5})/gi,
    /--port[=\s]+(\d{4,5})/gi,
    /(?:^|\s)-p\s+(\d{4,5})(?!\d)/g,
    /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{4,5})(?!\d)/gi,
    /-LocalPort\s+((?:\d{4,5}\s*,?\s*)+)/gi,
    /(?:findstr|grep(?:\s+-\w+)*)\s+["']?:(\d{4,5})\b/gi,
  ];
  for (const re of res) {
    let m;
    while ((m = re.exec(t))) {
      for (const p of m[1].split(/[\s,]+/)) {
        const n = Number(p);
        if (n >= 1024 && n <= 65535) found.add(n);
      }
    }
  }
  return [...found];
}
// 指令裡引用到的 .ps1／.sh 腳本（展開同指令裡 X="..."／$x='...' 的簡單變數；相對路徑以 cwd 解析）；只回存在的檔
function scriptPathsIn(cmd, cwd) {
  const t = String(cmd || '');
  const vars = {};
  let m;
  const assign = /(?:^|[;\s])\$?(\w+)\s*=\s*["']([^"']+)["']/g;
  while ((m = assign.exec(t))) vars[m[1]] = m[2];
  const expanded = t.replace(/\$\{?(\w+)\}?/g, (all, v) => (vars[v] !== undefined ? vars[v] : all));
  const out = new Set();
  const re = /((?:[A-Za-z]:[\\/]|\/)?[^\s"'`;&|<>]+\.(?:ps1|sh))(?![\w.])/g;
  while ((m = re.exec(expanded))) {
    let p = m[1].replace(/\\/g, '/');
    if (process.platform === 'win32' && /^\/[a-z]\//i.test(p)) p = p[1].toUpperCase() + ':' + p.slice(2);
    const abs = path.isAbsolute(p) ? p : path.resolve(cwd || process.cwd(), p);
    try {
      if (fs.statSync(abs).isFile()) out.add(abs);
    } catch (_) {
      /* 不存在就略過 */
    }
  }
  return [...out];
}

module.exports = { registryFile, auditFile, load, save, update, audit, listeners, alive, procInfo, prune, register,
  ownerOfPid, ownerOfPort, shortSession, extractPorts, scriptPathsIn };
