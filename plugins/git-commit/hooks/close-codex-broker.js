#!/usr/bin/env node
// SubagentStop：Codex 審查（B 軌、極端情境仲裁）結束後，關掉那個 repo 的 Codex 背景程序。
//
// 為什麼要：codex 外掛（openai-codex 1.0.3～1.0.6）替每個送審過的資料夾常駐一個背景程序（app-server-broker），
// 每審一次就在它底下多開一組 MCP 工具（一組 4 個 node），審完不關；它自己的 SessionEnd 只關「對話所在資料夾」的那個，
// 在 worktree 或別的 repo 送審的就一直留著。2026-12-25 實際累積到 160 個 node、記憶體用光、電腦當掉。
// 關掉不影響下一次審查：審查一律開全新對話，codex 外掛發現連不上會自己再開一個。
//
// 判準（全部成立才關，任何一項不成立就不動）：
//   ① 結束的是 codex 系代理，派工內容有 codex／arbiter 軌的審查單，登記處找得到它指向的 repo
//   ② codex 外掛的狀態目錄裡有這個 repo 的 broker.json，而且它的連線端點現在連得上（連不上＝早就結束，PID 可能已是別人的）
//   ③ pid 檔的內容跟 broker.json 一致
//   ④ 這個 repo 沒有其他還在跑的 codex 工作（別的對話同時在審同一個資料夾）——有就留著，由最後結束的那一個關
// fail-open：任何錯誤都靜默結束、exit 0，不擋代理結束。
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TICKET_RE = /\[git-commit 審查單 (gcf-[0-9a-f]{16}) (codex|arbiter)\]/;
const STALE_JOB_MS = 60 * 60 * 1000;   // 沒有 pid 可查的工作，超過這麼久沒更新就當成早已中斷

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

// 派工內容＝代理 transcript 的第一則使用者訊息（只讀開頭，後面可能有好幾 MB）
function promptOf(p) {
  if (!p) return '';
  const fd = fs.openSync(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p, 'r');
  let text;
  try { const b = Buffer.alloc(1024 * 1024); text = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); }
  for (const line of text.split('\n')) {
    let o; try { o = JSON.parse(line); } catch (e) { continue; }
    if (!o || o.type !== 'user' || !o.message) continue;
    const c = o.message.content;
    return typeof c === 'string' ? c : (Array.isArray(c) ? c.map((x) => (x && x.text) || '').join('\n') : '');
  }
  return '';
}

function repoOf(id) {
  const dirs = process.env.GIT_COMMIT_TICKET_DIR
    ? [process.env.GIT_COMMIT_TICKET_DIR]
    : [os.homedir(), process.env.HOME].filter(Boolean).map((h) => path.join(h, '.claude', 'git-commit-tickets'));
  const reg = dirs.map((d) => path.join(d, id)).find((f) => fs.existsSync(f));
  if (!reg) return '';
  const m = fs.readFileSync(reg, 'utf8').replace(/\r/g, '').match(/^state_dir=(.+)$/m);
  if (!m || path.basename(m[1]) !== 'git-commit-flow') return '';
  const gitDir = path.dirname(m[1]);
  const link = path.join(gitDir, 'gitdir');   // worktree：這個檔寫著它的 .git 在哪
  if (fs.existsSync(link)) return path.dirname(path.resolve(gitDir, fs.readFileSync(link, 'utf8').trim()));
  if (path.basename(gitDir) === '.git') return path.dirname(gitDir);
  const r = spawnSync('git', ['--git-dir', gitDir, 'config', 'core.worktree'], { encoding: 'utf8', timeout: 3000, windowsHide: true });   // submodule
  return r.status === 0 && r.stdout.trim() ? path.resolve(gitDir, r.stdout.trim()) : '';
}

// Windows 上同一個資料夾有 C:/x、C:\x、c:\x 幾種寫法
function same(a, b) {
  const n = (p) => { let r = path.resolve(p); try { r = fs.realpathSync.native(r); } catch (e) {} return process.platform === 'win32' ? r.toLowerCase() : r; };
  return !!a && !!b && n(a) === n(b);
}

// codex 外掛每個 workspace 一個狀態目錄；用工作紀錄裡的 workspaceRoot 認，不重算它的目錄名（那是它的內部規則）
function stateDirsOf(repo) {
  const roots = new Set([path.join(os.tmpdir(), 'codex-companion')]);
  const datas = [process.env.CLAUDE_PLUGIN_DATA && path.dirname(process.env.CLAUDE_PLUGIN_DATA),
    process.env.CLAUDE_CONFIG_DIR && path.join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'data'),
    path.join(os.homedir(), '.claude', 'plugins', 'data')].filter(Boolean);
  for (const d of datas) { let l = []; try { l = fs.readdirSync(d); } catch (e) {} for (const n of l) if (/^codex/.test(n)) roots.add(path.join(d, n, 'state')); }
  const out = new Map();
  for (const root of roots) {
    let l = []; try { l = fs.readdirSync(root); } catch (e) {}
    for (const n of l) {
      const dir = path.join(root, n), broker = readJson(path.join(dir, 'broker.json'));
      if (!broker || !Number.isInteger(broker.pid) || broker.pid <= 0 || !broker.endpoint) continue;
      const state = readJson(path.join(dir, 'state.json')), jobs = state && Array.isArray(state.jobs) ? state.jobs : [];
      if (jobs.some((j) => j && same(j.workspaceRoot, repo))) out.set(broker.pid, { dir, broker, jobs });
    }
  }
  return [...out.values()];
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function busy(jobs) {
  return jobs.some((j) => {
    if (!j || (j.status !== 'queued' && j.status !== 'running')) return false;
    if (Number.isInteger(j.pid) && j.pid > 0) return alive(j.pid);
    return Date.now() - Date.parse(j.updatedAt || j.createdAt || 0) < STALE_JOB_MS;
  });
}

function answers(endpoint) {
  const m = String(endpoint).match(/^(?:pipe|unix):(.+)$/);
  if (!m) return Promise.resolve(false);
  return new Promise((resolve) => {
    const s = net.createConnection({ path: m[1] });
    const end = (v) => { clearTimeout(t); s.destroy(); resolve(v); }, t = setTimeout(() => end(false), 1000);
    s.on('connect', () => end(true)); s.on('error', () => end(false));
  });
}

// Windows：先用系統自己的程序清單整組關（end-tree.ps1）。taskkill 是問 WMI 的，電腦忙的時候會只拿到一半、漏關底下的程式又不說，所以只當退路
function stopTree(pid) {
  if (process.platform === 'win32') {
    const o = { windowsHide: true, stdio: 'ignore' };
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'end-tree.ps1'), '-Root', String(pid)], { ...o, timeout: 9000 });
    // 3＝清單拿到了、也關過了：broker 的編號可能已經是別的程式，不再用編號關
    if (r.status !== 0 && r.status !== 3) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { ...o, timeout: 4000 });
    return;
  }
  // macOS／Linux：底下的工具程式可能自成一組，只結束 broker 那一組會漏掉，所以先列出整棵再逐一結束（列不出來就只結束那一組）
  const list = () => {   // pid → [上層 pid, 開始時間]
    const m = new Map();
    for (const l of String(spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart='], { encoding: 'utf8', timeout: 4000 }).stdout || '').split('\n')) {
      const x = l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/); if (x) m.set(Number(x[1]), [Number(x[2]), x[3]]);
    }
    return m;
  };
  const send = (p, sig) => { try { process.kill(p, sig); } catch (e) {} };
  const was = list(), all = new Set([pid]);
  for (const p of all) for (const [k, [parent]] of was) if (parent === p) all.add(k);
  for (const p of [-pid, ...all]) send(p, 'SIGTERM');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);   // 給它們自己收尾的時間，還在的才強制結束
  const is = list();
  for (const p of all) if (was.has(p) && is.has(p) && is.get(p)[1] === was.get(p)[1]) send(p, 'SIGKILL');   // 開始時間不同＝編號已經是別的程式
}

async function main(raw) {
  const input = JSON.parse(raw);
  if (input.hook_event_name && input.hook_event_name !== 'SubagentStop') return;
  if (!/codex/i.test(String(input.agent_type || ''))) return;
  const m = promptOf(input.agent_transcript_path).match(TICKET_RE);
  const repo = m && repoOf(m[1]);
  if (!repo) return;
  for (const { dir, broker, jobs } of stateDirsOf(repo)) {
    if (busy(jobs)) continue;
    let pid = 0; try { pid = Number(fs.readFileSync(broker.pidFile, 'utf8').trim()); } catch (e) {}
    if (pid !== broker.pid || !(await answers(broker.endpoint))) continue;
    // 連線那一下可能剛好有新的審查開始：關之前再看一次
    const now = readJson(path.join(dir, 'state.json'));
    if (!now || !Array.isArray(now.jobs) || busy(now.jobs)) continue;   // 讀不到（正在寫）也當成有
    stopTree(pid);
    let up = true;
    for (let i = 0; i < 20 && (up = await answers(broker.endpoint)); i++) await new Promise((r) => setTimeout(r, 50));
    if (up) continue;   // 沒關掉：紀錄留著，下一次審查結束再關
    // 等它結束的這段時間，新的審查可能已經開了新的並寫下新紀錄：只刪自己關掉的那一筆
    const file = path.join(dir, 'broker.json'), cur = readJson(file), sock = String(broker.endpoint).match(/^unix:(.+)$/);
    for (const f of [cur && cur.pid === pid && file, broker.pidFile, broker.logFile, sock && sock[1]]) { try { if (f) fs.unlinkSync(f); } catch (e) {} }
    try { if (broker.sessionDir) fs.rmdirSync(broker.sessionDir); } catch (e) {}
  }
}

let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => { main(raw).catch(() => {}).then(() => process.exit(0)); });
