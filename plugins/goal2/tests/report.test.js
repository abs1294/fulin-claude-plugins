#!/usr/bin/env node
// goal2 0.8.0：獨立啟動（--start）、等待（--wait）、只回報一次（等待／看板／原對話 hook 搶 reported.json）。
// Run: node plugins/goal2/tests/report.test.js
//
// 用假引擎（tests/fixtures/fake-claude.js）與假的使用者目錄（USERPROFILE／HOME／APPDATA／LOCALAPPDATA 指到暫存目錄），
// 不碰真實的 ~/.claude/goal2/runs。不開視窗。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const GOAL = path.join(ROOT, 'skills', 'goal', 'goal.js');
const HOOK = path.join(ROOT, 'hooks', 'pending-report.js');
const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'g2r-'));
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
for (const k of ['USERPROFILE', 'HOME']) process.env[k] = HOME;
process.env.APPDATA = path.join(HOME, 'AppData', 'Roaming'); process.env.LOCALAPPDATA = path.join(HOME, 'AppData', 'Local');
process.env.GOAL2_CLAUDE_BIN = FAKE;
delete process.env.CLAUDE_PROJECT_DIR;
const E = require('../lib/engine.js');   // 環境變數設好後才載入：RUNS_DIR 由 os.homedir() 決定

let pass = 0, fail = 0;
const check = (ok, label, detail) => { ok ? pass++ : fail++; console.log('  ' + (ok ? 'PASS' : '** FAIL **').padEnd(12) + label + (ok ? '' : '  -> ' + detail)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const goal = (args, env = {}) => {
  const r = spawnSync(process.execPath, [GOAL, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  let j = null; try { j = JSON.parse(r.stdout); } catch (_) {}
  return { code: r.status, j, out: r.stdout, err: r.stderr };
};
const prepare = (sid, extra = []) => {
  const pf = path.join(HOME, `task-${Math.random().toString(16).slice(2)}.md`);
  fs.writeFileSync(pf, '## 任務\n在 work 目錄建立 a.txt。\n\n## 脈絡與約束\n測試用。\n');
  const r = goal(['--prompt-file', pf, '--goal', 'work/a.txt 存在', '--cwd', WORK, ...extra], sid ? { CLAUDE_CODE_SESSION_ID: sid } : { CLAUDE_CODE_SESSION_ID: '' });
  if (!r.j || !r.j.ok) throw new Error('prepare 失敗：' + r.out + r.err);
  return r.j;
};
const age = (rd, ms) => { const m = E.readMeta(rd); E.writeMeta(rd, { ...m, endedAt: new Date(Date.now() - ms).toISOString() }); };
const hook = (sid, event = 'UserPromptSubmit') => {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: sid, hook_event_name: event }), encoding: 'utf8', env: process.env, windowsHide: true });
  let j = null; try { j = JSON.parse(r.stdout); } catch (_) {}
  return { code: r.status, j, out: r.stdout };
};

(async () => {
  console.log('goal2 report tests  (HOME=' + HOME + ')');

  // ── 1. 準備：記下起它的對話、指令改成 --start / --wait ──
  const p1 = prepare('parent-A');
  const m1 = E.readMeta(p1.run_dir);
  check(m1.parentSessionId === 'parent-A', '準備時記下起它的對話 id', JSON.stringify(m1));
  check(/--start "/.test(p1.run_command) && /--wait "/.test(p1.wait_command || ''), 'run_command 是 --start、另有 wait_command', p1.run_command + ' | ' + p1.wait_command);

  // ── 2. --start：立刻返回、runner 是獨立程序、啟動者結束後仍在跑 ──
  const t0 = Date.now();
  const s1 = goal(['--start', p1.run_dir], { FAKE_SLEEP_MS: '8000' });
  check(s1.code === 0 && s1.j && s1.j.mode === 'started' && s1.j.status === 'running', '--start 回 started／running', s1.out + s1.err);
  check(Date.now() - t0 < 15000, '--start 不等引擎跑完就返回（' + (Date.now() - t0) + ' ms）', '');
  check(s1.j && alive(s1.j.runner_pid), '啟動者結束後 runner 仍在跑', s1.j && s1.j.runner_pid);
  const again = goal(['--start', p1.run_dir]);
  check(again.code !== 0 && /已啟動過/.test(again.out), '同一個 run 不能 --start 兩次', again.out);

  // ── 3. --wait：先逾時回「還在跑」，再等一次拿到結果並搶到回報權 ──
  const w0 = await E.waitRun(p1.run_dir, { minutes: 0.03, pollMs: 300 });   // 約 2 秒
  check(w0.mode === 'waiting' && w0.still_running === true, '等待逾時回 waiting／still_running', JSON.stringify(w0).slice(0, 300));
  check(fs.existsSync(path.join(p1.run_dir, E.WAIT_FILE)), '等待中寫心跳 waiting.json', '');
  const w1 = await E.waitRun(p1.run_dir, { minutes: 1, pollMs: 300 });
  check(w1.mode === 'ran' && w1.report === 'yours', '引擎結束：等待拿到結果、回報權歸它', JSON.stringify(w1).slice(0, 300));
  check(w1.result_text === '做完了（假引擎）' && w1.status === 'unverified', '結果是 result.json 的內容（假引擎沒有 transcript → unverified）', w1.status + ' / ' + w1.result_text);
  check(!alive(s1.j.runner_pid), 'runner 收尾後結束', s1.j.runner_pid);
  const w2 = await E.waitRun(p1.run_dir, { minutes: 1, pollMs: 300 });
  check(w2.mode === 'ran' && w2.report === 'already', '第二次等待：已有人回報、不要重複', JSON.stringify(w2).slice(0, 200));
  age(p1.run_dir, 10 * 60000);
  check(E.pendingReports({ sessionId: 'parent-A' }).length === 0, '等待接走的 run 不會再被列成待補報', '');

  // ── 4. 沒人等：心跳／寬限期內不補報，過了才補；hook 只補一次、只補給起它的對話 ──
  const p2 = prepare('parent-B');
  const s2 = goal(['--start', p2.run_dir], { FAKE_SLEEP_MS: '500' });
  check(s2.j && s2.j.ok, '第二個 run 啟動', s2.out);
  for (let i = 0; i < 60 && !fs.existsSync(path.join(p2.run_dir, 'result.json')); i++) await sleep(250);
  check(fs.existsSync(path.join(p2.run_dir, 'result.json')), '沒人等也會跑完、寫 result.json', '');
  check(E.pendingReports({ sessionId: 'parent-B' }).length === 0, '剛結束（寬限期內）不補報', '');
  age(p2.run_dir, 2 * 60000);
  fs.writeFileSync(path.join(p2.run_dir, E.WAIT_FILE), JSON.stringify({ pid: 1, at: new Date().toISOString() }));
  check(E.pendingReports({ sessionId: 'parent-B' }).length === 0, '有新鮮等待心跳（兩輪等待之間）不補報', '');
  fs.writeFileSync(path.join(p2.run_dir, E.WAIT_FILE), JSON.stringify({ pid: 1, at: new Date(Date.now() - 6 * 60000).toISOString() }));
  const pend = goal(['--pending']);
  const row = pend.j && pend.j.runs.find((r) => r.runDir === p2.run_dir);
  check(!!row && row.parentSessionId === 'parent-B' && /goal2 跑完了/.test(row.message), '--pending 列出它、帶起它的對話與要送的話', pend.out.slice(0, 400));
  check(!hook('someone-else').j, 'hook：別的對話打字不會收到', '');
  const h1 = hook('parent-B');
  check(h1.code === 0 && h1.j && /goal2 跑完了/.test(h1.j.hookSpecificOutput.additionalContext) && h1.j.hookSpecificOutput.hookEventName === 'UserPromptSubmit', 'hook：起它的對話打字時補上回報', h1.out);
  check(!hook('parent-B').j, 'hook：只補一次', '');
  check((E.reportInfo(p2.run_dir) || {}).by === 'hook:parent-B', '回報權記在 hook 名下', JSON.stringify(E.reportInfo(p2.run_dir)));

  // ── 5. 看板用的搶／放：只有搶到的能放，放回後 hook 還能補 ──
  const p3 = prepare('parent-C');
  goal(['--start', p3.run_dir], { FAKE_SLEEP_MS: '300' });
  for (let i = 0; i < 60 && !fs.existsSync(path.join(p3.run_dir, 'result.json')); i++) await sleep(250);
  age(p3.run_dir, 2 * 60000);
  const c1 = goal(['--claim', p3.run_dir, '--by', 'board']);
  check(c1.code === 0 && c1.j.ok, '看板搶到回報權', c1.out);
  const c2 = goal(['--claim', p3.run_dir, '--by', 'board']);
  check(c2.code !== 0 && c2.j.already && c2.j.already.by === 'board', '第二次搶：已被搶走', c2.out);
  const r1 = goal(['--release', p3.run_dir, '--by', 'someone']);
  check(r1.code !== 0, '不是搶到的人不能放', r1.out);
  check(!hook('parent-C').j, '被看板搶著時 hook 不補', '');
  const r2 = goal(['--release', p3.run_dir, '--by', 'board']);
  check(r2.code === 0 && r2.j.ok, '看板送不出去時放回', r2.out);
  check(!!hook('parent-C', 'SessionStart').j, '放回後 hook（重新打開對話）補上', '');
  check(goal(['--claim', p3.run_dir]).code !== 0, '--claim 沒帶 --by 拒絕', '');

  // ── 6. 不是從對話起的（看板排程、舊版）沒有可送回的對話：不列 ──
  const p4 = prepare(null);
  goal(['--start', p4.run_dir], { FAKE_SLEEP_MS: '300' });
  for (let i = 0; i < 60 && !fs.existsSync(path.join(p4.run_dir, 'result.json')); i++) await sleep(250);
  age(p4.run_dir, 2 * 60000);
  check(!E.pendingReports().some((r) => r.runDir === p4.run_dir), '沒有起它的對話：不列為待補報', '');

  // ── 6b. delaylocal：排程當下就起獨立的等待程序（不用 CronCreate：對話被關掉排程也還在），到點才起引擎 ──
  {
    const DELAY = path.join(ROOT, 'skills', 'delaylocal', 'delaylocal.js');
    const lim = path.join(HOME, '.claude', 'cc-statusline', 'state', 'account-limits.json');
    fs.mkdirSync(path.dirname(lim), { recursive: true });
    const limits = (resetIn) => fs.writeFileSync(lim, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: 10, resets_at: Math.floor(Date.now() / 1000) + resetIn }, seven_day: { used_percentage: 10, resets_at: Math.floor(Date.now() / 1000) + 86400 * 3 } }));
    const pf = () => { const p = path.join(HOME, 'dl-task-' + Math.random().toString(36).slice(2) + '.md'); fs.writeFileSync(p, '## 任務\n建立 b.txt。\n\n## 脈絡與約束\n測試用。\n'); return p; };
    const env = { ...process.env, TEMP: HOME, TMP: HOME, TMPDIR: HOME, CLAUDE_CODE_SESSION_ID: 'parent-D', FAKE_SLEEP_MS: '500' };
    const run = (args) => { const r = spawnSync(process.execPath, [DELAY, ...args], { encoding: 'utf8', env, windowsHide: true }); let j = null; try { j = JSON.parse(r.stdout); } catch (_) {} return { j, out: (r.stdout + r.stderr).slice(0, 500) }; };
    // an hour away: scheduled, the waiting process there, nothing started; --stop cancels it
    limits(3600);
    const a = run(['--prompt-file', pf(), '--goal', 'work/b.txt 存在', '--cwd', WORK]);
    check(!!a.j && a.j.ok && a.j.scheduled && a.j.scheduled.status === 'scheduled' && a.j.cron === null && a.j.final_prompt === null, 'delaylocal：排程當下起等待程序（status scheduled），不再給 cron／final_prompt', a.out);
    if (a.j && a.j.ok) {
      const m = E.readMeta(a.j.run_dir);
      check(m.parentSessionId === 'parent-D' && !!m.waiterPid && !m.pid, 'delaylocal：記下起它的對話與等待程序，引擎還沒起', JSON.stringify(m).slice(0, 300));
      check(m.proposedModel === null, 'delaylocal：沒帶 --model 時 proposedModel 是 null', String(m.proposedModel));
      check(a.j.engine_model_source === 'default' && /^這輪引擎會用/.test(a.j.model_notice_zh || ''), 'delaylocal：排程輸出帶 model_notice_zh（讀不到對話模型→電腦預設）', JSON.stringify({ m: a.j.engine_model, s: a.j.engine_model_source, n: a.j.model_notice_zh }));
      const am = run(['--prompt-file', pf(), '--goal', 'work/b.txt 存在', '--cwd', WORK, '--model', 'haiku', '--model-reason', '只是建一個檔']);
      const amm = am.j && am.j.ok ? E.readMeta(am.j.run_dir) : {};
      check(!!am.j && am.j.ok && amm.proposedModel === 'haiku' && am.j.engine_model_source === 'proposed' && /haiku（提出完成條件時採納的建議：只是建一個檔）/.test(am.j.model_notice_zh || ''), 'delaylocal：--model 記進 meta、排程輸出說明採納的模型', am.out);
      if (am.j && am.j.run_dir) run(['--stop', am.j.run_dir]);
      const ar = run(['--prompt-file', pf(), '--goal', 'x', '--cwd', WORK, '--model-reason', '只是理由']);
      check((!ar.j || !ar.j.ok) && /--model-reason 要跟 --model 一起帶/.test(ar.out), 'delaylocal：只帶 --model-reason 拒絕', ar.out);
      const ap = run(['--prompt-file', pf(), '--plain', '--model', 'haiku']);
      check((!ap.j || !ap.j.ok) && /--plain 模式.*--model 沒有作用/.test(ap.out), 'delaylocal：--plain 帶 --model 拒絕', ap.out);
      const st = run(['--status', a.j.run_dir]).j;
      check(!!st && st.status === 'scheduled' && st.waiter_state === 'alive' && st.alive === true && /已排程/.test(st.summary_zh), 'delaylocal --status：已排程、等待程序在（alive 看等待程序）', st && st.summary_zh);
      check(E.findActiveRunsIn(WORK).some((x) => x.runDir === a.j.run_dir), '排程中的 run 算在工作樹裡活著的 run', '');
      const sp = run(['--stop', a.j.run_dir]).j;
      await sleep(800);
      let gone = true; try { process.kill(m.waiterPid, 0); gone = false; } catch (_) {}
      check(!!sp && sp.ok && E.readMeta(a.j.run_dir).status === 'stopped' && gone && !fs.existsSync(path.join(a.j.run_dir, 'stream.jsonl')), 'delaylocal --stop：取消排程、等待程序結束、引擎沒起', JSON.stringify(sp));
      age(a.j.run_dir, 2 * 60000);
      check(!E.pendingReports().some((r) => r.runDir === a.j.run_dir), 'delaylocal：取消的排程不會被當成跑完了送回對話', '');
    }
    // reset already passed: the time it waits for comes, then the engine runs; --wait gets the result
    limits(-60);
    const b = run(['0', '--prompt-file', pf(), '--goal', 'work/b.txt 存在', '--cwd', WORK]);
    check(!!b.j && b.j.ok && b.j.scheduled && b.j.scheduled.ok, 'delaylocal：額度已重置也照樣排（到下一分鐘）', b.out);
    if (b.j && b.j.ok) {
      const w = spawnSync(process.execPath, [DELAY, '--wait', b.j.run_dir, '--minutes', '3'], { encoding: 'utf8', env: process.env, windowsHide: true });
      let wj = null; try { wj = JSON.parse(w.stdout); } catch (_) {}
      check(!!wj && wj.mode === 'ran' && wj.report === 'yours' && wj.result_text === '做完了（假引擎）', 'delaylocal：到點起引擎，--wait 拿到結果', (w.stdout + w.stderr).slice(0, 300));
      { const m = E.readMeta(b.j.run_dir); check(Date.parse(m.startedAt) >= Date.parse(m.scheduledFor) - 1000, 'delaylocal：引擎不早於排定時間起', m.startedAt + ' / ' + m.scheduledFor); }
    }
    // the waiting process gone (a restart): --wait says so rather than waiting for ever
    limits(3600);
    const c = run(['--prompt-file', pf(), '--goal', 'work/b.txt 存在', '--cwd', WORK]);
    if (c.j && c.j.ok) {
      const pid = E.readMeta(c.j.run_dir).waiterPid; try { process.kill(pid); } catch (_) {}
      await sleep(800);
      const st = run(['--status', c.j.run_dir]).j;
      check(!!st && st.waiter_state === 'dead' && /不會自動開始/.test(st.summary_zh), 'delaylocal：等待程序不在了，--status 說不會自動開始', st && st.summary_zh);
      run(['--stop', c.j.run_dir]);
    } else check(false, 'delaylocal：第三個排程', c.out);
    // two --start at the same moment on one prepared run: one schedules it, the other is told so (not two waiting processes)
    {
      const p = E.prepareRun({ skill: 'delaylocal', prompt: '/goal work/c.txt 存在', cwd: WORK, meta: { parentSessionId: 'parent-E', scheduledFor: new Date(Date.now() + 3600e3).toISOString(), pluginVersion: '0.9.0' } });
      const go = () => new Promise((res) => { const ch = spawn(process.execPath, [DELAY, '--start', p.runDir], { env: process.env, windowsHide: true }); let out = ''; ch.stdout.on('data', (d) => out += d); ch.on('close', () => { let j = null; try { j = JSON.parse(out); } catch (_) {} res(j); }); });
      const [r1, r2] = await Promise.all([go(), go()]);
      const oks = [r1, r2].filter((r) => r && r.ok).length, m = E.readMeta(p.runDir);
      check(oks === 1 && m.status === 'scheduled' && [r1, r2].some((r) => r && r.ok && r.runner_pid === m.waiterPid), 'delaylocal：同時兩次 --start，只有一個排上、回報的 pid 就是等待程序', JSON.stringify([r1 && { ok: r1.ok, pid: r1.runner_pid, e: r1.error }, r2 && { ok: r2.ok, pid: r2.runner_pid, e: r2.error }, m.waiterPid]));
      await sleep(1500);
      run(['--stop', p.runDir]);
    }
    // starting at the time and cancelling claim one file: whichever is first is what happens
    {
      const prep = (sec) => E.prepareRun({ skill: 'delaylocal', prompt: '/goal work/d.txt 存在', cwd: WORK, meta: { scheduledFor: new Date(Date.now() + sec * 1000).toISOString(), pluginVersion: '0.9.1' } }).runDir;
      // its time came, then its waiting process died before the engine (a restart): --stop still takes it off
      const d1 = prep(3600);
      E.writeMeta(d1, { ...E.readMeta(d1), status: 'scheduled', waiterPid: 999999, scheduledAt: new Date().toISOString(), heldUntil: new Date().toISOString() });
      fs.writeFileSync(path.join(d1, 'decided.claim'), 'start');
      const s1 = E.stopRun(d1);
      check(s1.ok && E.readMeta(d1).status === 'stopped', 'delaylocal --stop：到點後等待程序已不在，照樣收成 stopped', JSON.stringify(s1));
      // a --stop that claimed first: the waiting process ends at its time without starting
      const d2 = prep(5);   // 取程序身分要起 PowerShell，電腦忙時會超過 1.5 秒
      const h2 = E.holdUntil(d2, { pollMs: 200 });
      await sleep(300);
      fs.writeFileSync(path.join(d2, 'decided.claim'), 'stop');
      const r2 = await h2, m2 = E.readMeta(d2);
      check(!r2.ok && r2.cancelled && !m2.heldUntil, 'delaylocal：取消先搶到，到點的等待程序不起引擎', JSON.stringify(r2));
      E.writeMeta(d2, { ...m2, status: 'stopped' });
      // a claim left by a waiting process that ended before it wrote scheduled: taken again a minute on
      const d3 = prep(1.5), cl = path.join(d3, 'waiter.claim');
      fs.writeFileSync(cl, ''); const old = new Date(Date.now() - 120000); fs.utimesSync(cl, old, old);
      const r3 = await E.holdUntil(d3, { pollMs: 200 }), m3 = E.readMeta(d3);
      check(r3.ok && r3.waited && m3.status === 'scheduled' && !!m3.heldUntil, 'delaylocal：留下的舊排程權一分鐘後可重搶', JSON.stringify(r3));
      E.writeMeta(d3, { ...m3, status: 'stopped' });
      // a fresh claim is someone's: not taken
      const d4 = prep(3600); fs.writeFileSync(path.join(d4, 'waiter.claim'), '');
      const r4 = await E.holdUntil(d4, { pollMs: 200 });
      check(!r4.ok && E.readMeta(d4).status === 'prepared', 'delaylocal：剛建的排程權是別人的，不搶', JSON.stringify(r4));
      // an old claim and five --start at once: one of them schedules it (none deletes another's)
      {
        const d5 = prep(3600), c5 = path.join(d5, 'waiter.claim');
        fs.writeFileSync(c5, ''); const o5 = new Date(Date.now() - 120000); fs.utimesSync(c5, o5, o5);
        const go = () => new Promise((res) => { const ch = spawn(process.execPath, [DELAY, '--start', d5], { env: process.env, windowsHide: true }); let out = ''; ch.stdout.on('data', (x) => out += x); ch.on('close', () => { let j = null; try { j = JSON.parse(out); } catch (_) {} res(j); }); });
        const rs = await Promise.all([1, 2, 3, 4, 5].map(go));
        await sleep(2000);
        const m5 = E.readMeta(d5), oks = rs.filter((r) => r && r.ok);
        const alive = rs.map((r) => r && r.runner_pid).filter(Boolean).filter((pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } });
        check(oks.length === 1 && oks[0].runner_pid === m5.waiterPid && alive.length === 1, 'delaylocal：舊排程權＋同時 5 個 --start，只排上一個、只剩一個等待程序', JSON.stringify({ oks: oks.length, alive: alive.length }));
        run(['--stop', d5]);
      }
      // its time came and its waiting process (alive) is starting the engine: --stop, even --force, does not kill it
      {
        const d6 = prep(3600);
        const ch = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { windowsHide: true });
        await sleep(500);
        const id = E.procIdentity(ch.pid);
        E.writeMeta(d6, { ...E.readMeta(d6), status: 'scheduled', waiterPid: ch.pid, waiterPidStart: id ? new Date(id.start).toISOString() : null, scheduledAt: new Date().toISOString(), heldUntil: new Date().toISOString() });
        fs.writeFileSync(path.join(d6, 'decided.claim'), 'start');
        const ws6 = E.waitState(E.readMeta(d6)), s6 = E.stopRun(d6, { force: true });
        let up = true; try { process.kill(ch.pid, 0); } catch (_) { up = false; }
        check(ws6 === 'alive' && !s6.ok && up && E.readMeta(d6).status === 'scheduled', 'delaylocal --stop --force：到點正在起引擎的等待程序不殺', JSON.stringify({ ws6, s6: s6.error, up }));
        // another --stop is already cancelling it: this one says so (ok), not 「已經開始」
        const d7 = prep(3600);
        E.writeMeta(d7, { ...E.readMeta(d7), status: 'scheduled', waiterPid: ch.pid, waiterPidStart: id ? new Date(id.start).toISOString() : null, scheduledAt: new Date().toISOString() });
        fs.writeFileSync(path.join(d7, 'decided.claim'), 'stop');
        const s7 = E.stopRun(d7);
        check(s7.ok && /另一個 --stop/.test(s7.note || ''), 'delaylocal：兩個 --stop 同時，晚到的那個說已經在取消', JSON.stringify(s7));
        try { ch.kill(); } catch (_) {}
        E.writeMeta(d6, { ...E.readMeta(d6), status: 'stopped' }); E.writeMeta(d7, { ...E.readMeta(d7), status: 'stopped' });
      }
    }
  }

  // ── 6b. 模型跟著起它的對話（0.10.0）：設定檔 > 對話的模型 > 電腦預設；準備時就說會用哪個 ──
  {
    const projDir = path.join(HOME, '.claude', 'projects', 'C--fake-proj'); fs.mkdirSync(projDir, { recursive: true });
    const lines = [
      { type: 'user', message: { role: 'user', content: 'hi' } },
      { type: 'assistant', message: { model: 'claude-opus-5-5', content: [] } },
      { type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [] } },
      { type: 'assistant', message: { model: '<synthetic>', content: [] } }
    ];
    fs.writeFileSync(path.join(projDir, 'parent-M.jsonl'), lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
    check(E.sessionModel('parent-M', null) === 'claude-sonnet-5-5', 'sessionModel：取最後一則真回覆的模型、跳過 <synthetic>', String(E.sessionModel('parent-M', null)));
    check(E.sessionModel('no-such-session', null) === null, 'sessionModel：找不到 transcript 回 null', '');
    const r1 = E.resolveEngineModel({ model: 'haiku' }, { parentModel: 'claude-sonnet-5-5' });
    check(r1.model === 'haiku' && r1.source === 'config' && r1.pass, '設定檔 engine.model 優先於對話', JSON.stringify(r1));
    const r2 = E.resolveEngineModel({ model: null }, { parentModel: 'claude-sonnet-5-5' });
    check(r2.model === 'claude-sonnet-5-5' && r2.source === 'parent-session' && r2.pass && /跟著起它的這個對話/.test(r2.notice_zh), '沒設定檔就跟著對話', JSON.stringify(r2));
    fs.writeFileSync(path.join(HOME, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
    const r3 = E.resolveEngineModel({ model: null }, { parentModel: null, cwd: WORK });
    check(r3.model === 'opus' && r3.source === 'default' && !r3.pass && /使用者層/.test(r3.notice_zh), '都沒有：不帶 --model、說明電腦預設', JSON.stringify(r3));

    const pm = prepare('parent-M');
    check(E.readMeta(pm.run_dir).parentModel === 'claude-sonnet-5-5', '準備時把對話的模型記進 meta.parentModel', JSON.stringify(E.readMeta(pm.run_dir)));
    check(pm.engine_model === 'claude-sonnet-5-5' && pm.engine_model_source === 'parent-session' && /claude-sonnet-5-5/.test(pm.model_notice_zh || ''), '準備輸出帶 model_notice_zh', JSON.stringify({ m: pm.engine_model, s: pm.engine_model_source, n: pm.model_notice_zh }));
    const argvOut = path.join(HOME, 'argv-' + Date.now() + '.json');
    const sm = goal(['--start', pm.run_dir], { FAKE_SLEEP_MS: '300', FAKE_ARGV_OUT: argvOut });
    check(sm.code === 0, '--start 成功', sm.out + sm.err);
    for (let i = 0; i < 100 && !fs.existsSync(argvOut); i++) await sleep(100);
    let argv = []; try { argv = JSON.parse(fs.readFileSync(argvOut, 'utf8')); } catch (_) {}
    const mi = argv.indexOf('--model');
    check(mi >= 0 && argv[mi + 1] === 'claude-sonnet-5-5', '引擎實際收到 --model claude-sonnet-5-5', JSON.stringify(argv).slice(0, 300));
    for (let i = 0; i < 100 && !['done', 'unverified', 'failed'].includes(E.readMeta(pm.run_dir).status); i++) await sleep(100);
    const mm = E.readMeta(pm.run_dir);
    check(mm.model === 'claude-sonnet-5-5' && mm.modelSource === 'parent-session' && mm.modelPassed === true, 'meta 記下實際用的模型與來源', JSON.stringify({ model: mm.model, src: mm.modelSource, passed: mm.modelPassed }));

    const pn = prepare('parent-unknown');
    check(pn.engine_model === 'opus' && pn.engine_model_source === 'default', '讀不到對話模型：準備輸出說電腦預設 opus', JSON.stringify({ m: pn.engine_model, n: pn.model_notice_zh }));
    const argvOut2 = path.join(HOME, 'argv2-' + Date.now() + '.json');
    goal(['--start', pn.run_dir], { FAKE_SLEEP_MS: '300', FAKE_ARGV_OUT: argvOut2 });
    for (let i = 0; i < 100 && !fs.existsSync(argvOut2); i++) await sleep(100);
    let argv2 = null; try { argv2 = JSON.parse(fs.readFileSync(argvOut2, 'utf8')); } catch (_) {}
    check(Array.isArray(argv2) && !argv2.includes('--model'), '讀不到對話模型：不帶 --model', JSON.stringify(argv2).slice(0, 300));
    for (let i = 0; i < 100 && !['done', 'unverified', 'failed'].includes(E.readMeta(pn.run_dir).status); i++) await sleep(100);
    // propose 時採納的模型：排在設定檔與對話之前，引擎實際收到
    const r0 = E.resolveEngineModel({ model: 'haiku' }, { proposedModel: 'sonnet', proposedReason: '只改 2 個檔', parentModel: 'claude-opus-5-5' });
    check(r0.model === 'sonnet' && r0.source === 'proposed' && r0.pass && /只改 2 個檔/.test(r0.notice_zh), 'propose 採納的模型優先於設定檔與對話', JSON.stringify(r0));
    const pp = prepare('parent-M', ['--model', 'sonnet', '--model-reason', '只改 2 個檔、有現成測試']);
    const mp = E.readMeta(pp.run_dir);
    check(mp.proposedModel === 'sonnet' && mp.proposedModelReason === '只改 2 個檔、有現成測試' && mp.parentModel === 'claude-sonnet-5-5', '--model／--model-reason 記進 meta', JSON.stringify({ p: mp.proposedModel, r: mp.proposedModelReason }));
    check(pp.engine_model === 'sonnet' && pp.engine_model_source === 'proposed' && /提出完成條件時採納的建議：只改 2 個檔/.test(pp.model_notice_zh || ''), '準備輸出說明是採納的建議＋理由', pp.model_notice_zh);
    const argvOut3 = path.join(HOME, 'argv3-' + Date.now() + '.json');
    goal(['--start', pp.run_dir], { FAKE_SLEEP_MS: '300', FAKE_ARGV_OUT: argvOut3 });
    for (let i = 0; i < 100 && !fs.existsSync(argvOut3); i++) await sleep(100);
    let argv3 = []; try { argv3 = JSON.parse(fs.readFileSync(argvOut3, 'utf8')); } catch (_) {}
    check(argv3[argv3.indexOf('--model') + 1] === 'sonnet' && argv3.filter((x) => x === '--model').length === 1, '引擎實際收到 --model sonnet（只有一個 --model）', JSON.stringify(argv3).slice(0, 300));
    for (let i = 0; i < 100 && !['done', 'unverified', 'failed'].includes(E.readMeta(pp.run_dir).status); i++) await sleep(100);
    check(E.readMeta(pp.run_dir).modelSource === 'proposed', 'meta.modelSource＝proposed', E.readMeta(pp.run_dir).modelSource);
    const bad = goal(['--prompt-file', path.join(HOME, 'x.md'), '--goal', 'x', '--cwd', WORK, '--model', 'sonnet; rm -rf /']);
    check(bad.code !== 0 && /--model 需為模型名稱/.test(bad.out + bad.err), '--model 值不像模型名稱就拒絕', bad.out + bad.err);
    const bad3 = goal(['--prompt-file', path.join(HOME, 'x.md'), '--goal', 'x', '--cwd', WORK, '--model-reason', '只是理由']);
    check(bad3.code !== 0 && /--model-reason 要跟 --model 一起帶/.test(bad3.out + bad3.err), '只帶 --model-reason 拒絕', bad3.out + bad3.err);
    const bad2 = goal(['--model']);
    check(bad2.code !== 0, '--model 沒給值拒絕', bad2.out + bad2.err);
    fs.unlinkSync(path.join(HOME, '.claude', 'settings.json'));
  }

  // ── 8. 空轉煞車與「等你處理」──
  {
    const until = async (rd) => { for (let i = 0; i < 120 && !fs.existsSync(path.join(rd, 'result.json')); i++) await sleep(250); return JSON.parse(fs.readFileSync(path.join(rd, 'result.json'), 'utf8')); };
    const start = (sid, steps, extra = {}) => { const p = prepare('parent-S'); const r = goal(['--start', p.run_dir], { FAKE_SID: sid, FAKE_STEPS: steps, FAKE_SLEEP_MS: '9000', ...extra }); if (!r.j || !r.j.ok) throw new Error(r.out + r.err); return p.run_dir; };
    // 五個 run 同時跑（各等引擎十秒左右）
    const stuck = start('s-stuck', 'tool,unmet,unmet,unmet,unmet', { FAKE_SLEEP_MS: '60000' });
    const busy = start('s-busy', 'unmet,unmet,tool,unmet,unmet,tool,unmet,unmet,met');
    const fine = start('s-fine', 'tool,unmet,met');
    const byUser = start('s-user', 'tool,unmet', { FAKE_SLEEP_MS: '60000' });
    const byEngine = start('s-engine', 'tool,unmet', { FAKE_SLEEP_MS: '60000' });
    const su = goal(['--stop', byUser]), se = goal(['--stop', byEngine, '--needs-user']);
    check(su.j && su.j.ok && se.j && se.j.ok, '--stop 與 --stop --needs-user 都殺得掉', su.out + se.out);
    const [a, b, c, d, e] = [await until(stuck), await until(busy), await until(fine), await until(byUser), await until(byEngine)];
    check(a.status === 'needs_user' && a.needs_user_by === 'watchdog' && /信還在草稿/.test(a.needs_user_reason) && a.duration_seconds < 30, '連續 3 次未達成、沒有新動作 → 自動停、附檢查器理由', JSON.stringify(a).slice(0, 500));
    check(!alive(E.readMeta(stuck).pid), '煞車後引擎程序已不在', '');
    check(a.last_text === 'Goal set: fake', '被停的 run 附最後一則回覆', a.last_text);
    check(b.status === 'done', '中間有新動作就重算：未達成 6 次也不誤停', JSON.stringify(b).slice(0, 300));
    check(c.status === 'done', '正常達成不受影響', c.status);
    check(d.status === 'stopped' && d.stopped === true, '使用者手動停止仍是 stopped', d.status);
    check(e.status === 'needs_user' && e.needs_user_by === 'engine', '引擎自己收尾 → needs_user', JSON.stringify(e).slice(0, 300));
    const st = goal(['--status', stuck]);
    check(/等你處理/.test(st.j.summary_zh) && /信還在草稿/.test(st.j.summary_zh), '--status 說等你處理與還缺什麼', st.j.summary_zh);
    age(stuck, 2 * 60000);
    check(E.pendingReports({ sessionId: 'parent-S' }).some((r) => r.runDir === stuck && /本人處理/.test(E.reportMessage(r))), '對話不在時會補報「要你處理」', '');
    // 關閉煞車、讀到一半的行
    const cfgP = path.join(HOME, '.claude', 'goal2', 'config.json'), had = fs.existsSync(cfgP) ? fs.readFileSync(cfgP, 'utf8') : null;
    fs.writeFileSync(cfgP, JSON.stringify({ engine: { maxIdleChecks: 0 } }));
    const off = await until(start('s-off', 'unmet,unmet,unmet,unmet,unmet', { FAKE_SLEEP_MS: '6000' }));
    if (had === null) fs.unlinkSync(cfgP); else fs.writeFileSync(cfgP, had);
    check(off.status === 'unverified', 'maxIdleChecks 0＝關閉煞車', off.status);
    const g = JSON.stringify({ attachment: { type: 'goal_status', met: false, reason: '缺信' } }) + '\n', f = path.join(HOME, 'half.jsonl');
    const w = new E.StallWatch(); fs.writeFileSync(f, g + g.slice(0, 25));
    check(w.poll(f) === 1, '寫到一半的行先不算', w.idle);
    fs.appendFileSync(f, g.slice(25)); check(w.poll(f) === 2 && w.poll(f) === 2, '補完後只算一次', w.idle);
  }

  // ── 9. 條件含「可能要你本人做」的動作 → 提醒 ──
  {
    const H = E.userActionHints;
    check(H('測試全過，且信已寄出').length === 1 && H('已付款；分支已 git push').length === 2, '寄信、付款、推送會提醒', '');
    check(H('沒有 git push，且草稿已備好、待使用者寄出').length === 0 && H('npm test exit 0').length === 0, '否定句、只到草稿、一般條件不提醒', JSON.stringify(H('沒有 git push，且草稿已備好、待使用者寄出')));
    const pf = path.join(HOME, 'mail.md'); fs.writeFileSync(pf, '寄信\n\n## 脈絡與約束\n測試\n');
    const r = goal(['--prompt-file', pf, '--goal', 'draft.txt 存在，且信已寄出', '--cwd', WORK]);
    check(r.j && r.j.ok && r.j.user_action_hints.length === 1 && r.j.warnings.some((x) => /使用者本人/.test(x)), '準備輸出帶提醒、但不擋', r.out.slice(0, 300));
    const anchor = fs.readFileSync(r.j.anchor_path, 'utf8');
    check(/--needs-user\` 結束本 run/.test(anchor) && /先查現況/.test(anchor) && !/<RUN_DIR>/.test(anchor), '錨定區含收尾規則與先查現況', '');
  }

  // ── 7. 參數 ──
  check(goal(['--wait', p1.run_dir, '--minutes', '200']).code !== 0, '--minutes 超過 110 拒絕', '');
  check(goal(['--start']).code !== 0, '--start 沒給目錄拒絕', '');

  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
