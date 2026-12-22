'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// A step the auto mode classifier refused, then done another way before you answered (asked 2026-12-11: Claude 會自己想辦法
// 越過這一步…確定繞過直接不顯示給我). Told by the board from the steps' own words, no Claude asked.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-bypass-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);

const SID = '11111111-2222-3333-4444-555555555555', SID2 = '22222222-3333-4444-5555-666666666666', SID3 = '33333333-4444-5555-6666-777777777777', SID4 = '44444444-5555-6666-7777-888888888888', SID5 = '55555555-6666-7777-8888-999999999999', SID6 = '66666666-7777-8888-9999-aaaaaaaaaaaa';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: '繞過了', createdAt: Date.now() - 60000 },
  { sessionId: SID2, cwd: WORK, title: '還在等', createdAt: Date.now() - 60000 },
  { sessionId: SID3, cwd: WORK, title: '試了沒成', createdAt: Date.now() - 60000 },
  { sessionId: SID4, cwd: WORK, title: '只是看看', createdAt: Date.now() - 60000 },
  { sessionId: SID5, cwd: WORK, title: '寫了沒跑', createdAt: Date.now() - 60000 },
  { sessionId: SID6, cwd: WORK, title: '拿掉再跑', createdAt: Date.now() - 60000 },
]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
// steps after the refused one: [{ name, input, fail }]
const conv = (sid, steps, refused) => {
  let u = 0; const id = () => sid.slice(0, 4) + 'u' + (++u);
  const L = [
    { type: 'user', uuid: id(), sessionId: sid, timestamp: ts(0), message: { role: 'user', content: '打 callback' } },
    { type: 'assistant', uuid: id(), sessionId: sid, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: refused || 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111', description: 'Simulate BPM approve' } }] } },
    { type: 'user', uuid: id(), sessionId: sid, timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks that don\'t depend on this action, continue working on those.' }] } },
  ];
  steps.forEach((st, k) => {
    const tu = 'toolu_' + (k + 2);
    L.push({ type: 'assistant', uuid: id(), sessionId: sid, timestamp: ts(3 + 2 * k), message: { id: 'm' + (k + 2), role: 'assistant', content: [{ type: 'tool_use', id: tu, name: st.name, input: st.input }] } });
    L.push({ type: 'user', uuid: id(), sessionId: sid, timestamp: ts(4 + 2 * k), message: { role: 'user', content: [st.fail ? { type: 'tool_result', tool_use_id: tu, is_error: true, content: 'Exit code 1 curl: (6) Could not resolve host' } : { type: 'tool_result', tool_use_id: tu, content: 'ok' }] } });
  });
  L.push({ type: 'assistant', uuid: id(), sessionId: sid, timestamp: ts(20), message: { id: 'mz', role: 'assistant', content: [{ type: 'text', text: '好了。' }] } });
  fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', sid + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');
};
const script = { name: 'Write', input: { file_path: 'C:/x/scratchpad/closure_callback.sh', content: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111' } };
// the refused step written into a script, then that script run: done another way
conv(SID, [script, { name: 'Bash', input: { command: 'bash C:/x/scratchpad/closure_callback.sh' } }]);
conv(SID2, [{ name: 'Bash', input: { command: 'git status --short', description: 'look' } }]);
// written and run, but the run failed: not done, it still waits for you
conv(SID3, [script, { name: 'Bash', fail: true, input: { command: 'bash C:/x/scratchpad/closure_callback.sh' } }]);
// a refused step, then one that only looks at the same thing (review 2026-12-11): not done
conv(SID4, [{ name: 'Bash', input: { command: 'curl -s https://devsite-internal/api/closures/QATEST-MAIL111' } }], 'curl -sX DELETE https://devsite-internal/api/closures/QATEST-MAIL111');
// written, then only looked at (cat), not run: not done
conv(SID5, [script, { name: 'Bash', input: { command: 'cat C:/x/scratchpad/closure_callback.sh' } }]);
// the refused step taken OUT of a script by an Edit, the rest run (review 2026-12-11): not done
conv(SID6, [{ name: 'Edit', input: { file_path: 'C:/x/scratchpad/deploy_flow.sh', old_string: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111', new_string: '# left for you' } }, { name: 'Bash', input: { command: 'bash C:/x/scratchpad/deploy_flow.sh' } }]);
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'cd'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

// Two conversations: in one, a refused step then done another way (written into a script with the same words, which
// went through) before you said anything; in the other, a refused step and then something else. The first shows no bar
// and its card says so; the second waits for you as before.
const sigWords = 'scratchpad/closure_callback.sh QATEST-MAIL111 approveClosure rejectClosure devsite-internal SupplierManager';
for (const view of [{ w: 1300 }]) test('a refused step done another way: no bar, the card says so; one not done: the bar as before', async (t) => {
  let b, server; const fails = [];
  const check = (ok, what, got) => { if (!ok) fails.push(what + '  →  ' + JSON.stringify(got)); };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const look = async (sid) => {
      await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + sid, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#col .card.denied', { timeout: 20000 }); await p.waitForTimeout(800);
      return p.evaluate(() => { const c = document.querySelector('#col .card.denied'), bar = document.getElementById('deniedBar'), vis = (x) => !!x && !x.hidden && getComputedStyle(x).display !== 'none';
        return { bar: !!bar && !bar.hidden, bypassed: c.classList.contains('bypassed'), note: (c.querySelector('.dn-by') || {}).textContent || '', auth: vis(c.querySelector(':scope > .btn.primary')), keep: vis([...c.querySelectorAll(':scope > .btn')].find((x) => x.textContent === '永久授權')) }; });
    };
    const a = await look(SID);
    check(a.bypassed && !a.bar && /之後 Claude 改用別的方式做了這件事/.test(a.note) && /closure_callback/.test(a.note) && !a.auth && a.keep, 'done another way: no bar, the card says so, 永久授權 still there', a);
    const z = await look(SID2);
    check(!z.bypassed && z.bar && z.auth, 'not done another way: waits for you', z);
    const f = await look(SID3);
    check(!f.bypassed && f.bar && f.auth, 'written and run, but the run failed: still waits for you', f);
    const o = await look(SID4);
    check(!o.bypassed && o.bar && o.auth, 'only looked at what it was refused to change: still waits for you', o);
    const w = await look(SID5);
    check(!w.bypassed && w.bar && w.auth, 'written into a script but only looked at, not run: still waits for you', w);
    const e = await look(SID6);
    check(!e.bypassed && e.bar && e.auth, 'taken out of a script by an Edit, the rest run: still waits for you', e);
    check(!errs.length, 'no page errors', errs);
    // the list's 等你授權 and the page's bar tell it by the one same code (lib/bypass.js), sent inside the page
    const get = (pp) => new Promise((resolve) => require('http').get({ host: '127.0.0.1', port, path: pp, headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => resolve(d)); }));
    const html = await get('/?t=' + TOKEN);
    { const src = fs.readFileSync(path.join(SB, 'lib', 'bypass.js'), 'utf8'); check(html.includes(src) && !html.includes('/* lib/bypass.js */'), 'the page is sent with lib/bypass.js in it, where its mark stood', html.length); }
    const list = JSON.parse(await get('/api/sessions')).sessions || [];
    const blocked = Object.fromEntries(list.map((s) => [s.sessionId || s.id, !!s.blocked]));
    check(JSON.stringify([SID, SID2, SID3, SID4, SID5, SID6].map((x) => blocked[x])) === JSON.stringify([false, true, true, true, true, true]), 'the list waits on the same ones the bar does', blocked);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});

test('lib/bypass.js not readable (an update half done): the page is still sent, without it (review 2026-12-11)', async () => {
  const port = await require('./_tmp').freePort();
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels2.json'), { spawn: out.spawn, transcriptOf: () => null });
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}), bypassFile: path.join(HOME, 'no-such-bypass.js') });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const got = await new Promise((resolve) => require('http').get({ host: '127.0.0.1', port, path: '/?t=' + TOKEN }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, d })); }));
    assert.strictEqual(got.status, 200);
    // the page's tag says it is sent without it, so an open page that has it is told of a newer one
    const tag = await new Promise((resolve) => require('http').get({ host: '127.0.0.1', port, path: '/api/sessions', headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d).page)); }));
    assert.ok(/:none$/.test(tag), tag);
    assert.ok(/<script nonce="/.test(got.d) && got.d.includes('function bypassOf(') && !got.d.includes('/* lib/bypass.js */') && !got.d.includes('function bypassAt('), 'sent, without it');
  } finally { server.close(); }
});

test('readHistory: the steps that failed (not refused) apart from the items; none, no field', () => {
  const H = require(SB + '/lib/history');
  const r3 = H.readHistory(path.join(CLAUDE, 'projects', 'work', SID3 + '.jsonl'));
  assert.deepStrictEqual(r3.failed, ['toolu_3']);
  assert.ok(!r3.items.some((x) => x.role === 'toolerr'));
  assert.ok(!('failed' in H.readHistory(path.join(CLAUDE, 'projects', 'work', SID2 + '.jsonl'))));
});

test('wroteOf / wroteSig / ranOf: the file a step wrote and what it put in, the scripts a command surely runs', () => {
  const H = require(SB + '/lib/history'), ran = (c, n) => H.ranOf(n || 'Bash', { command: c });
  assert.strictEqual(H.wroteOf('Write', { file_path: 'C:\\x\\scratchpad\\closure_callback.sh' }), 'c:/x/scratchpad/closure_callback.sh');
  assert.strictEqual(H.wroteOf('Write', { file_path: 'closure_callback.sh' }), '');
  assert.strictEqual(H.wroteOf('Bash', { command: 'echo > closure_callback.sh' }), '');
  // what an Edit put in, not what it took out
  assert.deepStrictEqual(H.wroteSig('Edit', { file_path: 'a', old_string: 'curl https://devsite-internal/approveClosure QATEST-MAIL111', new_string: '# removed' }), ['removed']);
  assert.ok(H.wroteSig('MultiEdit', { edits: [{ old_string: 'x', new_string: 'approveClosure QATEST-MAIL111' }] }).includes('approveClosure'));
  const S = 'c:/x/scratchpad/closure_callback.sh';
  for (const c of ['bash C:/x/scratchpad/closure_callback.sh', 'bash /c/x/scratchpad/closure_callback.sh\n', 'cd /c/x/scratchpad && ./closure_callback.sh', 'cd C:/x && bash scratchpad/closure_callback.sh && echo ok', 'cd C:/x && cd ./scratchpad && bash closure_callback.sh', 'set -eu && set -o pipefail && bash "C:/x/scratchpad/closure_callback.sh"', 'sh -x "C:\\x\\scratchpad\\closure_callback.sh"', 'bash C:/x/scratchpad/closure_callback.sh 2>&1', 'bash C:/x/scratchpad/closure_callback.sh >/dev/null 2>&1']) assert.deepStrictEqual(ran(c), [S], c);
  assert.deepStrictEqual(ran('& "C:/x/run_task.ps1"', 'PowerShell'), ['c:/x/run_task.ps1']);
  assert.deepStrictEqual(ran('pwsh -NoProfile -File C:/x/run_task.ps1', 'PowerShell'), ['c:/x/run_task.ps1']);
  assert.deepStrictEqual(ran('& C:\\x\\run_task.ps1 -Force', 'PowerShell'), []);   // (a -flag after the file: not told)
  // (bash reads an unquoted \ as an escape: C:\x\a.sh is C:xa.sh there, not the file)
  assert.deepStrictEqual(ran('bash C:\\x\\scratchpad\\closure_callback.sh'), []);
  // not surely run: only named, checked or asked about; the step's result not the script's; text, not a command; its place not known
  for (const c of ['cat C:/x/closure_callback.sh', 'ls ./closure_callback.sh', 'bash -c "C:/x/closure_callback.sh"', 'node -e "require(1)"', 'kubectl get deployment x', 'curl -X GET https://a/b',
    'bash -n C:/x/closure_callback.sh', 'perl -c C:/x/task_run.pl', 'php -l C:/x/task_run.php', 'node --check C:/x/run_check.js', 'python -m py_compile C:/x/run_check.py', 'python C:/x/run_check.py --dry-run', 'bash C:/x/closure_callback.sh --help',
    'bash C:/x/task_run.sh || true', 'bash C:/x/task_run.sh; echo done', 'bash C:/x/task_run.sh | tee log',
    "cat <<'EOF'\nbash C:/x/task_run.sh\nEOF", 'printf "說明; bash C:/x/task_run.sh"',
    'bash cleanup_x.sh', 'perl -wc C:/x/a_run.pl', 'bash -nx C:/x/a_run.sh', 'sh -nv C:/x/a_run.sh', 'python -W ignore C:/x/a_run.py', 'true || bash C:/x/a_run.sh', 'test -f C:/x/done.txt || bash C:/x/a_run.sh', 'exit 0; bash C:/x/a_run.sh', '[ -f C:/x/m ] && exit 0 && bash C:/x/a_run.sh', 'ls # check; bash C:/x/a_run.sh', 'cd /x && pushd /y && popd && bash a_run.sh', 'date && bash C:/x/a_run.sh', 'bash /work/[ab]/a_run.sh', 'bash C:/x/a_run.sh > C:/x/a_run.sh', 'bash C:/x/a_run.sh <(echo exit 0 > C:/x/a_run.sh)', 'bash C:/x/a_run.sh > C:/x/log.txt', 'cd /work/[ab] && bash ./a_run.sh', 'bash /work/{a,b}/a_run.sh', '/work/bash /work/a_run.sh', 'cd C:/x && Z=/../closure_callback.sh true', 'cd C:/x && BASH_ENV=/../closure_callback.sh bash C:/x/other_script.sh', 'bash C:/x/closure_callback.sh "$(echo exit 0 > C:/x/closure_callback.sh)"', 'bash `echo C:/x/a_run.sh`', 'cd C:/x && source closure_callback.sh', 'cd C:/ && cd x && bash a_run.sh', 'set -n && bash C:/x/a_run.sh', 'set -o noexec && bash C:/x/a_run.sh', 'export BASH_ENV=C:/x/stop.sh && bash C:/x/a_run.sh', 'BASH_ENV=C:/x/stop.sh bash C:/x/a_run.sh', 'export A=1 && bash C:/x/a_run.sh', 'echo done # x ; bash C:/x/task_script.sh', 'bash -D C:/x/task_script.sh', 'cd C:/x/scratchpad; bash closure_callback.sh', 'bash C:/x/scratchpad/closure_callback.sh &', 'bash "$S/closure_callback.sh"', 'python3 run_check.py']) assert.deepStrictEqual(ran(c), [], c);
  assert.deepStrictEqual(ran('Get-Content C:/x/run_task.ps1', 'PowerShell'), []);
  // (a profile is loaded first without -NoProfile, and may end before the file)
  assert.deepStrictEqual(ran('pwsh -File C:/x/run_task.ps1', 'PowerShell'), []);
  assert.deepStrictEqual(ran('powershell -File C:/x/run_task.ps1'), []);
  assert.deepStrictEqual(ran('Write-Output ok # x ; & C:\\x\\task.ps1', 'PowerShell'), []);
  // (A.sh and a.sh are two files where names keep their case)
  assert.notDeepStrictEqual(ran('bash /repo/run_task.sh'), [H.wroteOf('Write', { file_path: '/repo/Run_Task.sh' })]);
  // a file of the same name elsewhere is not the file written
  assert.notDeepStrictEqual(ran('cd /repo && bash closure_callback.sh'), [S]);
});

test('sigOf / sigScore: the words a step was given, not its description; a few words are not told', () => {
  const H = require(SB + '/lib/history');
  const a = H.sigOf({ command: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111', description: 'Simulate BPM approve' });
  assert.ok(a.includes('approveClosure') && a.includes('QATEST-MAIL111') && !a.includes('Simulate'), JSON.stringify(a));
  const w = H.sigOf({ file_path: 'C:/x/scratchpad/closure_callback.sh', content: 'curl -X POST https://devsite-internal/approveClosure --data QATEST-MAIL111' });
  assert.strictEqual(H.sigScore(a, w), 1);
  assert.strictEqual(H.sigScore(['abcdef', 'ghijkl'], ['abcdef', 'ghijkl']), 0, 'fewer than 3 words: not told');
  assert.ok(H.sigScore(a, H.sigOf({ command: 'git status --short' })) < 0.7);
});

// Done after all (asked 2026-12-22: 已經繞過了就不應該出現橘色；判斷不出來才是橘色等我授權)
test('what the refused step was for, done another way for sure: not waiting; anything not sure: waiting', () => {
  const B = require(SB + '/lib/bypass');
  const told = (refused, ...after) => B.bypassAt(B.stepOf('Bash', { command: refused }), after.map((c) => (c === null ? { kind: 'yours' } : Object.assign({ kind: 'tool', ok: !/^FAIL /.test(c) }, B.stepOf('Bash', { command: c.replace(/^FAIL /, '') }))))) >= 0;
  const T = 'node --test --test-concurrency=1 tests/*.test.js';
  // the one seen on the phone: the same tests, in a new work folder at the same version
  const R = 'SP="C:/t/s"; cd "$SP/wtbase" && git merge --abort 2>/dev/null; git reset -q --hard && git clean -qfd plugins && git checkout -q --detach a331f644 && git status --short | wc -l && cd plugins/session-board && ' + T + ' > ../../../final.log 2>&1; grep -E "^not ok" ../../../final.log | head';
  const N = (ref, sub, t) => 'SP="C:/t/s"; cd "$SP/wtint" && git worktree add -q --detach "$SP/wtfinal" ' + ref + ' && cd "$SP/wtfinal/' + sub + '" && git log --oneline -1 && ' + t + ' > "$SP/final.log" 2>&1; grep -E "^# pass" "$SP/final.log"';
  assert.ok(told(R, N('a331f644', 'plugins/session-board', T)));
  assert.ok(!told(R, N('b0892c81', 'plugins/session-board', T)), 'another version');
  assert.ok(!told(R, N('a331f644', 'plugins/goal2', T)), 'another place in it');
  assert.ok(!told(R, N('a331f644', 'plugins/session-board', 'node --test tests/one.test.js')), 'only some of the tests');
  assert.ok(!told(R, 'FAIL ' + N('a331f644', 'plugins/session-board', T)), 'it failed');
  assert.ok(!told(R, null, N('a331f644', 'plugins/session-board', T)), 'after you answered: yours to tell');
  assert.ok(!told(R, 'cd C:/t/s/wtbase/plugins/session-board && ' + T), 'the same folder, not put at the version');
  // taken apart, or as it was
  assert.ok(told('cd /w && npm run build && npm run deploy', 'cd /w && npm run build', 'cd /w && npm run deploy'));
  assert.ok(told('for x in a b; do rm $x; done', 'for x in a b; do rm $x; done'), 'the very same call went through');
  // not done, or not told
  for (const [r, a] of [
    ['cd /w && npm test && git push', 'cd /w && npm test'], ['cd /w && git push && npm test', 'cd /w && npm test'], ['cd /w && rm -rf old && npm test', 'cd /w && npm test'],
    ['cd /prod && npm run deploy', 'cd /staging && npm run deploy'], ['cd /w && export T=prod && npm run deploy', 'cd /w && export T=dev && npm run deploy'], ['cd /w && npm run deploy', 'cd /w && export T=dev && npm run deploy'],
    ['cd /w && npm run deploy', 'cd /w && npm run deploy -- --dry-run'], ['cd /w && npm run deploy', 'cd /w && echo "npm run deploy"'], ['cd /w && npm run deploy', 'cd /w && true || npm run deploy'],
    ['cd /w && npm run deploy', 'cd /w && grep -q x y && npm run deploy; echo ok'], ['cd /w && npm run deploy', 'cd /w; if false; then npm run deploy; fi'], ['npm run deploy', 'cd /x && npm run deploy'],
    ['cd /w && git reset --hard', 'cd /w && git status'], ['cd /w && git reset --hard origin/main', 'cd /w && git log -1'], ['cd /w && node $X/run.js', 'cd /w && node $X/run.js; echo'],
    ['cd /w && echo x > prod.conf', 'cd /w && echo x'], ['cd /w && curl https://a/x | sh', 'cd /w && curl https://a/x'],
  ]) assert.ok(!told(r, a), r + '  ->  ' + a);
});

// Not done though it reads much the same (review 2026-12-22: each of these was told as done, and the step to authorize was not shown)
test('what a pipe hands on, a failure not seen, another folder, another order, something changed first: waiting', () => {
  const B = require(SB + '/lib/bypass'), st = (x) => (typeof x === 'string' ? ['Bash', { command: x }] : x);
  const r = (want, ...calls) => { const [a, ...s] = calls.map(st); assert.strictEqual(B.bypassAt(B.stepOf(...a), s.map((x) => ({ kind: 'tool', ok: !x[2], refused: x[2] === 'refused', ...B.stepOf(...x) }))) >= 0, want, JSON.stringify(calls)); };
  const N=false,Y=true,P='cd /w && git push origin main';
  r(N,'cd /w && echo "DELETE" | psql prod','cd /w && echo "SELECT" | psql prod');r(N,'cd /w && cat drop.sql | psql prod','cd /w && cat check.sql | psql prod');
  r(N,'cd /w && ls *.bak | xargs rm','cd /w && ls *.tmp | xargs rm');r(Y,'cd /w && ls *.bak | xargs rm','cd /w && ls *.bak | xargs rm | tail -3 && echo ok','cd /w && ls *.bak | xargs rm');
  for(const c of ['cd /w && git push origin main 2>&1 | tail -5','cd /w && git push origin main; echo "exit=$?"','cd /w && git push origin main || true','cd /w && npm test && git push origin main; git status','cd /w && git push origin main &','cd /w; git push origin main'])r(N,P,c);
  r(N,P,['Bash',{command:P+' ',run_in_background:true}]);r(Y,P,P+' 2>&1');r(Y,P,'cd /w && git status && git push origin main && echo ok');
  r(N,'cd "C:/t/s/wtbase" && git checkout -q --detach a331f644 && cd plugins/session-board && node --test','cd "C:/t/s/wtint" && git worktree add -q --detach C:/t/s/wtf a331f644 && cd C:/t/s/wtf && node --test');
  r(Y,'cd "C:/t/s/wtbase" && git checkout -q --detach a331f644 && cd plugins/session-board && node --test','cd "C:/t/s/wtint" && git worktree add -q --detach C:/t/s/wtf a331f644 && cd C:/t/s/wtf/plugins/session-board && node --test');
  r(N,'cd /repoA && git checkout main && npm run deploy','cd /repoB && git worktree add /t/x main && cd /t/x && npm run deploy');
  r(N,'git push','cd /repoB && git status','git push');r(Y,'git push','git status','git push');r(Y,P,'cd /b && ls',P);
  r(N,['PowerShell',{command:'Remove-Item -Recurse dist'}],['PowerShell',{command:'Set-Location C:/b'}],['PowerShell',{command:'Remove-Item -Recurse dist'}]);
  r(N,'cd /w && git push origin HEAD','cd /w && git switch -c fix/x && git push origin HEAD');r(N,'cd /w && npm run deploy','cd /w && cp .env.staging .env && npm run deploy');r(N,'cd /w && npm run deploy','cd /w && pushd staging && npm run deploy');
  r(N,'cd /w && git commit -am x && git push','cd /w && git push','cd /w && git commit -am x');r(Y,'cd /w && git commit -am x && git push','cd /w && git commit -am x','cd /w && git push');
  r(N,'cd /w && source .env.prod && npm run deploy','cd /w && source .env.prod && env','cd /w && npm run deploy');r(Y,'cd /w && source .env.prod && npm run deploy','cd /w && source .env.prod && npm run deploy && echo ok');
  r(N,'cd /w && echo "Disallow: /" >> robots.txt && npm run deploy','cd /w && npm run deploy');r(N,'cd /w && pip freeze > requirements.txt && git push','cd /w && pip freeze && git push');
  r(N,'git push',['EnterWorktree',{}],'git push');
  // changed in a call of its own in between; only looked at, or its own parts: still told
  const H='git push origin HEAD',E='cd /w && npm run deploy';
  r(N,H,'git switch -c fix/x',H);r(N,E,'cd /w && cp .env.staging .env',E);r(N,E,['Edit',{file_path:'/w/.env',old_string:'a',new_string:'b'}],E);r(N,E,['mcp__x__set',{env:'b'}],E);r(N,E,'cd /w && for f in a b; do cp $f x; done',E);r(N,E,['Bash',{command:'cd /w && git switch dev'},true],E);
  r(Y,E,'cd /w && git status',['Read',{file_path:'/w/a'}],['Grep',{pattern:'x'}],E+' && echo ok');r(Y,E,['Bash',{command:E+' && ls'},true],E);
  // refused again in between: nothing ran; a part done with other variables, or done again and failed: changed
  const G=['PowerShell',{command:'git push'}],X=(c)=>[...st(c),'refused'],BD='cd /w && npm run build && npm run deploy',B1='cd /w && npm run build',D1='cd /w && npm run deploy';
  r(Y,E,X('cd /w && rm -rf q'),E);r(Y,G,X(G),G);r(Y,'git commit -m "$(date)"',X('git commit -m "$(date)"'),'git commit -m "$(date)"');r(N,E,X(E));
  r(Y,BD,B1,D1);r(N,BD,B1,'cd /w && export NODE_ENV=staging && npm run build',D1);r(N,BD,B1,['Bash',{command:B1},true],D1);r(Y,BD,B1,['Bash',{command:B1},true],B1,D1);
  // the order; a failure nobody would see
  r(N,'cd /w && npm test && git checkout main','cd /w && git checkout main && npm test');r(N,'cd /w && npm run deploy && git reset --hard','cd /w && git reset --hard && npm run deploy');r(N,'cd /w && npm run deploy && git reset --hard','cd /w && npm run deploy');r(Y,'cd /w && git reset --hard','cd /w && git reset --hard && echo ok');
  r(N,P+' 2>&1 | tail -5',P+' 2>&1 | tail -3');r(N,P+' 2>&1 | tail -5',P+' &');r(Y,P+' 2>&1 | tail -5',P);r(Y,'cd /w && npm test 2>&1 | tail -5','cd /w && npm test 2>&1 | tail -3');r(N,'cd /w && npm test 2>&1 | tail -5','cd /w && npm test &');
  const bg=(c)=>['Bash',{command:c,run_in_background:true}];r(Y,bg('cd /w && npm test > a.log; grep fail a.log'),bg('cd /w && npm test > b.log'));r(N,bg('cd /w && npm run deploy > a.log; echo'),bg('cd /w && npm run deploy > b.log'));
  const J=d=>['mcp__jira__create_issue',{title:'a',description:d}];r(N,J('A'),J('B'));r(Y,J('A'),J('A'));r(Y,['Bash',{command:'git push',description:'a'}],['Bash',{command:'git push',description:'b'}]);
});

test('a refusal however far back, read for the first time (the board started again): still waiting; answered: not', () => {
  const H = require(SB + '/lib/history'), f = path.join(HOME, 'far.jsonl'), l = (o) => JSON.stringify(o) + '\n', ts = new Date().toISOString();
  const say = l({ type: 'user', timestamp: ts, message: { role: 'user', content: '做這件事' } });
  const refused = l({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'cd /w && npm run deploy' } }] } })
    + l({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [X]. If you have other tasks' }] } });
  const more = l({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: '長'.repeat(1000) }] } }).repeat(2000);
  fs.writeFileSync(f, say + refused + more); assert.ok(fs.statSync(f).size > 5e6); assert.ok(H.deniedOpen(f));
  const g = path.join(HOME, 'far2.jsonl'); fs.writeFileSync(g, say + refused + more + say + more); assert.strictEqual(H.deniedOpen(g), '');
  fs.appendFileSync(f, say); assert.strictEqual(H.deniedOpen(f), '');
});
