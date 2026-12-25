#!/usr/bin/env bash
# 0.17.0「審查完關掉 Codex 背景程序」的實跑測試。用法：bash test_close_codex_broker.sh
# 用假的背景程序（一支聽連線的 node，底下再開一個子程序）與假的狀態目錄，不碰這台電腦真的 Codex。
set -u
HOOK="$(cd "$(dirname "$0")/../../../hooks" && pwd)/close-codex-broker.js"
winp() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }
ROOT="$(winp "$(mktemp -d)")"
trap 'node "$ROOT/run.js" clean 2>/dev/null; rm -rf "$ROOT"' EXIT
cat > "$ROOT/broker.js" <<'JS'
const net = require('net'), fs = require('fs'), { spawn } = require('child_process');
const [endpoint, dir] = process.argv.slice(2);
// 底下再開一個、那一個底下再開一個、自成一組、還不理會結束訊號（真的 Codex 底下也是好幾層）：記最裡面那個
const kid = spawn(process.execPath, ['-e', "const k = require('child_process').spawn(process.execPath, ['-e', 'process.on(\\'SIGTERM\\', () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true }); require('fs').writeFileSync(process.argv[1], String(k.pid)); setInterval(() => {}, 1000)", dir + '/kid.pid'], { stdio: 'ignore', windowsHide: true });
net.createServer((s) => s.on('error', () => {})).listen(endpoint, () => { fs.writeFileSync(dir + '/mid.pid', String(kid.pid)); fs.writeFileSync(dir + '/broker.pid', process.pid + '\n'); });
JS
cat > "$ROOT/run.js" <<'JS'
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process');
const ROOT = __dirname, HOOK = process.argv[2], HOME = path.join(ROOT, 'home'), TK = path.join(ROOT, 'tickets');
const all = path.join(ROOT, 'pids'), gone = path.join(ROOT, 'gone');   // gone：已經結束的，編號可能已是別的程式，收尾不碰
if (HOOK === 'clean') { const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '').split('\n').filter(Boolean), over = new Set(read(gone)); for (const p of read(all).filter((x) => !over.has(x))) { try { process.kill(Number(p), 'SIGKILL'); } catch (e) {} } process.exit(0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return false; } };
fs.mkdirSync(TK, { recursive: true });
let n = 0, bad = 0;
const git = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', windowsHide: true }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
// 一個 repo、它的背景程序與狀態目錄；o.jobs：工作紀錄、o.worktree：在 worktree 送審、o.pid：broker.json 記的 pid（預設是真的那個）
const make = async (o = {}) => {
  const id = ++n; let repo = path.join(ROOT, 'repo' + id); fs.mkdirSync(repo); git(repo, 'init', '-q');
  if (o.worktree) { git(repo, 'commit', '-q', '--allow-empty', '-m', 'x'); git(repo, 'worktree', 'add', '-q', '-b', 'w', path.join(ROOT, 'tree' + id)); repo = path.join(ROOT, 'tree' + id); }
  const run = path.join(ROOT, 'cxc-' + id), dir = path.join(HOME, '.claude', 'plugins', 'data', 'codex-x', 'state', 'r-' + id); fs.mkdirSync(run); fs.mkdirSync(dir, { recursive: true });
  const at = process.platform === 'win32' ? '\\\\.\\pipe\\gctest-' + process.pid + '-' + id : path.join(run, 's.sock');
  const child = spawn(process.execPath, [path.join(ROOT, 'broker.js'), at, run], { detached: true, stdio: 'ignore', windowsHide: true }); child.unref();
  for (let i = 0; i < 100 && !(fs.existsSync(path.join(run, 'kid.pid')) && fs.existsSync(path.join(run, 'broker.pid'))); i++) await wait(50);
  const kid = Number(fs.readFileSync(path.join(run, 'kid.pid'), 'utf8')); fs.appendFileSync(all, [child.pid, fs.readFileSync(path.join(run, 'mid.pid'), 'utf8'), kid].join('\n') + '\n');
  if (o.dead) { process.kill(child.pid); await wait(300); }
  fs.writeFileSync(path.join(dir, 'broker.json'), JSON.stringify({ endpoint: (process.platform === 'win32' ? 'pipe:' : 'unix:') + at, pidFile: path.join(run, 'broker.pid'), logFile: path.join(run, 'broker.log'), sessionDir: run, pid: o.pid || child.pid }));
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ jobs: [{ status: 'completed', workspaceRoot: repo.replace(/\\/g, '/'), pid: null, updatedAt: now }].concat((o.jobs || []).map((j) => Object.assign({ workspaceRoot: repo, updatedAt: now }, j))) }));
  const ticket = 'gcf-' + String(id).padStart(16, '0'), gd = git(repo, 'rev-parse', '--absolute-git-dir'); fs.writeFileSync(path.join(TK, ticket), 'state_dir=' + gd + '/git-commit-flow\nid=' + ticket + '\n');
  return { ticket, pid: child.pid, mid: Number(fs.readFileSync(path.join(run, 'mid.pid'), 'utf8')), kid, dir };
};
const stop = (ticket, track, agent) => {
  const t = path.join(ROOT, 'tr.jsonl'); fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: ticket ? '[git-commit 審查單 ' + ticket + ' ' + track + ']\n請審查' : '幫我查一個問題' } }) + '\n');
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: agent, agent_transcript_path: t }), encoding: 'utf8', windowsHide: true,
    env: Object.assign({}, process.env, { USERPROFILE: HOME, HOME, GIT_COMMIT_TICKET_DIR: TK, CLAUDE_PLUGIN_DATA: '', CLAUDE_CONFIG_DIR: '', TMP: ROOT, TEMP: ROOT, TMPDIR: ROOT }) });
  if (r.status !== 0 || r.stdout) { bad++; console.log('FAIL  hook 應安靜結束：exit ' + r.status + ' ' + r.stdout); }
};
const expect = async (what, x, closed) => {
  for (let i = 0; i < 20 && closed && (alive(x.pid) || alive(x.kid)); i++) await wait(100);
  const got = [alive(x.pid), alive(x.kid), fs.existsSync(path.join(x.dir, 'broker.json'))].join(), want = closed ? 'false,false,false' : 'true,true,true';
  for (const p of [x.pid, x.mid, x.kid]) if (!alive(p)) fs.appendFileSync(gone, p + '\n');
  if (got === want) console.log('PASS  ' + what); else { bad++; console.log('FAIL  ' + what + '（背景程序,子程序,紀錄＝' + got + '，應為 ' + want + '）'); }
};
(async () => {
  const C = 'codex:codex-rescue', other = await make();
  let x = await make(); stop(x.ticket, 'codex', C); await expect('Codex 審完：整組關掉', x, true);
  x = await make({ worktree: true }); stop(x.ticket, 'codex', C); await expect('在 worktree 送審：一樣關掉', x, true);
  x = await make(); stop(x.ticket, 'arbiter', C); await expect('仲裁結束：關掉', x, true);
  x = await make({ jobs: [{ status: 'running', pid: 999999 }] }); stop(x.ticket, 'codex', C); await expect('留著一筆早已中斷的工作：照樣關掉', x, true);
  x = await make({ jobs: [{ status: 'running', pid: process.pid }] }); stop(x.ticket, 'codex', C); await expect('同一個 repo 還有別的審查在跑：不關', x, false);
  x = await make({ jobs: [{ status: 'queued', pid: null }] }); stop(x.ticket, 'codex', C); await expect('有剛排進去的工作：不關', x, false);
  x = await make(); stop(x.ticket, 'reviewer', 'git-commit:code-reviewer'); await expect('code-reviewer 結束：不關', x, false);
  x = await make(); stop('', '', C); await expect('不是 git-commit 派的 Codex 工作：不關', x, false);
  x = await make({ pid: process.pid }); stop(x.ticket, 'codex', C); await expect('紀錄的 pid 跟 pid 檔對不上：不關', x, false);
  await expect('別的 repo 的背景程序：全程沒動到', other, false);
  // 背景程序早就沒了，它的 pid 被別的程式用走：連不上就不動那個 pid
  x = await make({ dead: true }); const innocent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }); fs.appendFileSync(all, innocent.pid + '\n');
  const bf = path.join(x.dir, 'broker.json'), b = JSON.parse(fs.readFileSync(bf, 'utf8')); b.pid = innocent.pid; fs.writeFileSync(bf, JSON.stringify(b)); fs.writeFileSync(b.pidFile, String(innocent.pid));
  stop(x.ticket, 'codex', C); await wait(300); if (alive(innocent.pid)) console.log('PASS  pid 已是別的程式：不動它'); else { bad++; console.log('FAIL  關到別的程式'); } innocent.kill();
  console.log(bad ? '\n失敗 ' + bad + ' 項' : '\n全部通過'); process.exit(bad ? 1 : 0);
})();
JS
node "$ROOT/run.js" "$(winp "$HOOK")"
