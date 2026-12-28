'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/antigravity-guards.test.js
// The fifth provider is never run or counted as another, and a provider nobody knows is never synced (2026-12-27). Before Antigravity the code said "not
// Codex, not Gemini: then Copilot" (or Gemini) in several places; each of those names its providers now, and one it
// does not know - Antigravity where the feature is not there yet, or a name nobody knows - is told so:
//   lib/hookhandlers.js  the one-run judge (prompt / agent hooks, and /btw through lib/aside.js)
//   lib/portability.js   the conversion of Claude's setup (and the skills sync beside it) - Antigravity's own since
//                        0.108.0 (tests/antigravity-portability.test.js), a provider nobody knows still none
//   lib/quota.js         the quota figures
// No CLI is run here: child_process is stood in for.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { tmpDir } = require('./_tmp');

const made = [];
const tmp = () => { const d = tmpDir('session-board-agy-guards-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
// every file under a folder, with its size: what a run that must write nothing is compared by
const filesIn = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(path.relative(dir, f) + ':' + fs.statSync(f).size); } }; walk(dir); return out.sort(); };

// lib/hookhandlers.js with spawnSync stood in for (it takes it at load): every start is recorded, none is real. The
// stand-in answers as each CLI does - Copilot's JSONL, or agy's stream (measured 2026-12-27, lib/hookhandlers.js header)
function handlers() {
  const starts = [], real = cp.spawnSync, file = require.resolve('../lib/hookhandlers');
  cp.spawnSync = (f, args, o) => {
    starts.push([f, args, o && o.input, o && o.cwd]);
    const verdict = '{"ok": false, "reason": "judged"}';
    const agy = (args || []).includes('--input-format');
    return { stdout: agy ? JSON.stringify({ event: 'init', conversation_id: 'c-1', init: {} }) + '\n' + JSON.stringify({ event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: verdict, num_turns: 1 } }) + '\n'
      : JSON.stringify({ type: 'assistant.message', data: { content: verdict } }) + '\n', stderr: '', status: 0 };
  };
  delete require.cache[file];
  let H; try { H = require('../lib/hookhandlers'); } finally { cp.spawnSync = real; delete require.cache[file]; }
  return { H, starts };
}

test('a prompt / agent hook on Antigravity is judged by agy itself, in agy\'s own argv and reply shape; on a provider nobody knows no CLI is started - and it never blocks', () => {
  const { H, starts } = handlers();
  const spec = { type: 'prompt', prompt: 'is this fine? $ARGUMENTS' };
  // the stand-in really is what runs a judge: Copilot's goes through it and its verdict counts
  const ok = H.runHandlerSync(spec, { cwd: '' }, { provider: 'copilot', bin: '/made-up/copilot' });
  assert.deepStrictEqual([ok.blocked, ok.reason, starts.length, starts[0][0]], [true, 'judged', 1, '/made-up/copilot']);
  starts.length = 0;
  // Antigravity (0.108.0): agy, the prompt as one NDJSON message on stdin - never on argv - and started in the board's own
  // folder where a hook refuses every tool (agy has no read-only run: measured, lib/hookhandlers.js)
  const agyHome = tmp(), roDir = path.join(agyHome, '.claude', 'session-board', 'agy-readonly'), roPlug = path.join(roDir, '.agents', 'plugins', 'session-board-readonly');
  for (const type of ['prompt', 'agent']) {
    const r = H.runHandlerSync({ type, prompt: 'x $ARGUMENTS' }, { cwd: '', tool_name: 'Bash' }, { provider: 'antigravity', bin: '/made-up/agy', home: agyHome });
    assert.deepStrictEqual([r.blocked, r.reason, r.error], [true, 'judged', ''], type);
  }
  assert.strictEqual(starts.length, 2);
  for (const [bin, args, input, cwd] of starts) {
    assert.strictEqual(bin, '/made-up/agy');
    assert.strictEqual(cwd, roDir, 'not the conversation\'s folder');
    assert.deepStrictEqual(args, ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands']);
    const lines = String(input).split('\n');
    assert.deepStrictEqual([lines.length, lines[1]], [2, ''], 'one line, ended');
    const msg = JSON.parse(lines[0]);
    assert.deepStrictEqual([msg.event, msg.message.role, typeof msg.message.content], ['user', 'user', 'string']);
    assert.match(msg.message.content, /你是一個 hook 的判斷者/);
    assert.match(msg.message.content, /"tool_name":"Bash"/);
    assert.match(msg.message.content, /不要使用任何工具/, 'an agent judge too: no tool is to be had there');
    assert.doesNotMatch(msg.message.content, /唯讀／搜尋工具/);
  }
  { // the folder: one plugin, one hook for every tool, which answers deny by an echo (no program of ours to find)
    assert.deepStrictEqual(fs.readdirSync(path.join(roDir, '.agents', 'plugins')), ['session-board-readonly']);
    const hooks = JSON.parse(fs.readFileSync(path.join(roPlug, 'hooks.json'), 'utf8'));
    const group = hooks['session-board-readonly'].PreToolUse;
    assert.deepStrictEqual([Object.keys(hooks), Object.keys(hooks['session-board-readonly']), group.length, group[0].matcher, group[0].hooks.length], [['session-board-readonly'], ['PreToolUse'], 1, '*', 1]);
    const said = require('child_process').spawnSync(group[0].hooks[0].command, { shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', encoding: 'utf8' });
    assert.deepStrictEqual(JSON.parse(said.stdout), { decision: 'deny', reason: 'read-only run: the session board asks this without tools' }, 'run the way agy runs it: ' + said.stdout);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(roPlug, 'plugin.json'), 'utf8')).name, 'session-board-readonly');
    // put right when it was changed; and another plugin lying there is a run that is not started
    fs.writeFileSync(path.join(roPlug, 'hooks.json'), '{}');
    assert.strictEqual(H.judgeCwd('antigravity', '/elsewhere', { home: agyHome }), roDir);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(roPlug, 'hooks.json'), 'utf8')), hooks);
    fs.mkdirSync(path.join(roDir, '.agents', 'plugins', 'someone-elses'));
    const before = starts.length;
    const refused = H.runHandlerSync({ type: 'prompt', prompt: 'x' }, { cwd: '' }, { provider: 'antigravity', bin: '/made-up/agy', home: agyHome });
    assert.deepStrictEqual([refused.blocked, starts.length], [false, before], 'nothing was started');
    assert.match(refused.error, /準備不了 Antigravity 不用工具的執行資料夾（裡面多了不是看板放的「someone-elses」，在 .*agy-readonly.*），不在沒有這層保護下執行。這次不擋$/);
    fs.rmSync(path.join(roDir, '.agents', 'plugins', 'someone-elses'), { recursive: true });
    assert.strictEqual(H.judgeCwd('copilot', '/elsewhere', { home: agyHome }), '/elsewhere', 'the others run where the conversation is');
  }
  starts.length = 0;
  for (const type of ['prompt', 'agent']) {
    for (const provider of ['newcomer', '', undefined]) {
      const r = H.runHandlerSync({ type, prompt: 'x' }, { cwd: '' }, { provider, bin: '/made-up/copilot' });
      assert.strictEqual(r.blocked, false);
      assert.match(r.error, /這一家，沒有拿別家代跑。這次不擋$/, String(provider));
    }
  }
  assert.deepStrictEqual(starts, [], 'nothing was started for a provider nobody knows');
  // the pieces, each by itself
  assert.deepStrictEqual(H.JUDGE_PROVIDERS, ['codex', 'copilot', 'gemini', 'antigravity']);
  // agy is found by its own name and its own override - never under Copilot's
  assert.strictEqual(H.findCli('antigravity', { PATH: '', SESSION_BOARD_COPILOT: process.execPath, SESSION_BOARD_AGY: process.execPath }), process.execPath);
  assert.strictEqual(H.findCli('antigravity', { PATH: '', SESSION_BOARD_COPILOT: process.execPath, SESSION_BOARD_AGY: path.join(tmp(), 'no-such-agy') }), '', 'an override that is not a file is nothing - no other place is looked in');
  { // ...and where Google's installer puts it, which is not on PATH on Windows
    const home = tmp(), win = process.platform === 'win32';
    const dir = win ? path.join(home, 'AppData', 'Local', 'agy', 'bin') : path.join(home, '.local', 'bin');
    fs.mkdirSync(dir, { recursive: true });
    const bin = path.join(dir, win ? 'agy.exe' : 'agy');
    fs.writeFileSync(bin, ''); if (!win) fs.chmodSync(bin, 0o755);
    assert.strictEqual(H.findCli('antigravity', win ? { PATH: '', PATHEXT: '.EXE', LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : { PATH: '', HOME: home }), bin);
    assert.strictEqual(H.findCli('copilot', win ? { PATH: '', PATHEXT: '.EXE', LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : { PATH: '', HOME: home }), '', 'that folder is agy\'s alone');
  }
  assert.strictEqual(H.findCli('newcomer', { PATH: path.dirname(process.execPath) }), '');
  assert.deepStrictEqual(H.judgeArgs('antigravity', { type: 'prompt', model: 'gemini-helium-low' }).slice(-2), ['--model', 'gemini-helium-low']);
  assert.throws(() => H.judgeArgs('newcomer', { type: 'agent' }), /沒有拿別家代跑/);
  assert.throws(() => H.judgeArgs(undefined, {}), /沒有拿別家代跑/);
  assert.ok(H.judgeArgs('copilot', { type: 'prompt' }).includes('--no-ask-user'), 'Copilot\'s own argv is still Copilot\'s');
  assert.strictEqual(H.judgeInput('copilot', 'words'), 'words', 'the others take the prompt as it is');
  assert.strictEqual(H.judgeInput('antigravity', '/btw "x"\nline two'), '{"event":"user","message":{"role":"user","content":"/btw \\"x\\"\\nline two"}}\n', 'a newline in the prompt stays inside the one line');
  const copilotOut = JSON.stringify({ type: 'assistant.message', data: { content: 'a reply' } }) + '\n';
  const agyOut = JSON.stringify({ event: 'init', init: {} }) + '\n' + JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'agy says' } }) + '\n';
  const agyFailed = JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'no quota' } }) + '\n';
  assert.strictEqual(H.judgeText('copilot', copilotOut), 'a reply');
  assert.strictEqual(H.judgeText('antigravity', agyOut), 'agy says');
  assert.strictEqual(H.judgeText('antigravity', agyFailed), agyFailed, 'a failed run is no reply');
  assert.strictEqual(H.judgeText('antigravity', copilotOut), copilotOut, 'not read as Copilot\'s reply');
  assert.strictEqual(H.judgeText('copilot', agyOut), agyOut, 'nor Copilot\'s as agy\'s');
  assert.strictEqual(H.judgeText('newcomer', copilotOut), copilotOut);
  assert.strictEqual(H.notSupported('codex') + H.notSupported('copilot') + H.notSupported('gemini') + H.notSupported('antigravity'), '');
  assert.match(H.notSupported('newcomer'), /看板不認得「newcomer」這一家/);
});

test('/btw answered from the board\'s log (lib/aside.js): Antigravity is asked through agy\'s own one-off run, and a run that fails is said - never answered by another CLI', async () => {
  const Aside = require('../lib/aside');
  const { EventEmitter } = require('events');
  const runs = [];
  // a stand-in process: records what it was started with and written, answers as agy's stream does
  const spawnAs = (out, code = 0) => (file, args, o) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    const run = { file, args, input: '', judge: o.env.SESSION_BOARD_HOOK_JUDGE, cwd: o.cwd };
    runs.push(run);
    p.stdin = new EventEmitter(); p.stdin.write = (s) => { run.input += s; }; p.stdin.end = () => setImmediate(() => { p.stdout.emit('data', out); p.emit('close', code); });
    p.kill = () => {};
    return p;
  };
  const log = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }];
  const good = JSON.stringify({ event: 'init', init: {} }) + '\n' + JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '你說了 hi' } }) + '\n';
  const home = tmp();
  const r = await Aside.askLog('antigravity', process.cwd(), log, '我剛剛說了什麼', { spawn: spawnAs(good), env: { PATH: '' }, bin: process.execPath, home });
  assert.deepStrictEqual([r.ok, r.answer], [true, '你說了 hi']);
  assert.deepStrictEqual(runs[0].args, ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands']);
  assert.strictEqual(runs[0].judge, '1', 'converted hooks do not fire inside it');
  assert.strictEqual(runs[0].cwd, path.join(home, '.claude', 'session-board', 'agy-readonly'), 'in the folder where every tool is refused, not the conversation\'s');
  assert.ok(fs.existsSync(path.join(runs[0].cwd, '.agents', 'plugins', 'session-board-readonly', 'hooks.json')));
  const sent = JSON.parse(runs[0].input.trim());
  assert.strictEqual(sent.event, 'user');
  assert.match(sent.message.content, /使用者順便問：我剛剛說了什麼$/);
  assert.match(sent.message.content, /使用者："hi"/);
  // a run that ended in an error: its words, not an answer
  const bad = JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'Authentication required' } }) + '\n';
  const f = await Aside.askLog('antigravity', process.cwd(), log, 'q', { spawn: spawnAs(bad, 1), env: { PATH: '' }, bin: process.execPath, home });
  assert.strictEqual(f.ok, false);
  assert.match(f.error, /Authentication required/);
  // agy not on this computer: said, nothing started, no other program looked for under its name
  const before = runs.length;
  const none = await Aside.askLog('antigravity', process.cwd(), log, 'q', { spawn: spawnAs(good), env: { PATH: '', SESSION_BOARD_AGY: path.join(tmp(), 'no-such-agy'), SESSION_BOARD_COPILOT: process.execPath } });
  assert.deepStrictEqual([none.ok, none.error, runs.length], [false, '找不到 Antigravity 這個程式', before]);
  // a provider nobody knows: nothing is started under another's name
  const nc = await Aside.askLog('newcomer', process.cwd(), log, 'q', { spawn: spawnAs(good), env: { PATH: '' } });
  assert.deepStrictEqual([nc.ok, runs.length], [false, before]);
});

test('nothing is synced on behalf of a provider nobody knows: no settings, hooks, MCP or skills written - where Antigravity has its own sync, and no provider at all still means Codex and Copilot', () => {
  const P = require('../lib/portability');
  const home = tmp(), cwd = tmp();
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nbody\n');
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# mine\n');
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), '# project\n');
  const before = [filesIn(home), filesIn(cwd)];
  let skillsRan = 0;
  const skills = () => { skillsRan++; return { synced: ['x'], skipped: [], errors: [] }; };
  for (const provider of ['newcomer', 'windsurf']) {
    for (const where of ['', cwd]) {
      const r = P.syncPortability(home, where, { provider });
      assert.deepStrictEqual([r.provider, r.synced, r.removed, r.conflicts, r.errors, r.degraded], [provider, [], [], [], [], []]);
      assert.ok(r.unsupported, 'and why is said: ' + r.unsupported);
      const a = P.syncAll(home, where, { provider, skills });
      assert.deepStrictEqual([a.provider, a.synced, a.conflicts, a.errors], [provider, [], [], []]);
    }
  }
  assert.match(P.syncPortability(home, '', { provider: 'newcomer' }).unsupported, /newcomer/);
  assert.strictEqual(skillsRan, 0, 'the skills half is not run either');
  assert.deepStrictEqual([filesIn(home), filesIn(cwd)], before, 'not one file written, in the home folder or the project');
  assert.deepStrictEqual([P.noSyncFor('codex'), P.noSyncFor('copilot'), P.noSyncFor('gemini'), P.noSyncFor('antigravity'), P.noSyncFor('claude'), P.noSyncFor(''), P.noSyncFor(undefined)], ['', '', '', '', '', '', '']);
  assert.ok(P.SYNC_PROVIDERS.includes('antigravity'));
  // Antigravity is synced as itself: its hooks land in the board's plugin folder of agy's, not in Codex's or Copilot's files
  const own = P.syncAll(home, '', { provider: 'antigravity', skills });
  assert.deepStrictEqual([own.provider, own.unsupported, own.errors, skillsRan], ['antigravity', undefined, [], 1]);
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'config', 'plugins', 'session-board-portability', 'hooks.json')), 'its Stop hook, in its own place');
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'hooks.json')) && !fs.existsSync(path.join(home, '.copilot')), 'and nothing written as another provider\'s');
  fs.rmSync(path.join(home, '.gemini'), { recursive: true, force: true });
  // the old meaning of "no provider" is kept: that sync does write (so the check above is not passing on a sync that writes nothing anyway)
  const r = P.syncPortability(home, '', {});
  assert.strictEqual(r.provider, '');
  assert.ok(r.synced.length > 0 && filesIn(home).length > before[0].length, 'no provider named: Codex and Copilot are written, as before');
});

// (2026-12-27, the same day: cc-statusline 1.21.0 gathers them - hooks/limits/antigravity.js asks `agy usage`)
test('Antigravity\'s quota is read as every provider\'s: its own file only, asked of cc-statusline by its id, an old cc-statusline said plainly', async () => {
  const Q = require('../lib/quota');
  const dir = tmp(), now = Date.now(), reset = Math.round(now / 1000) + 6 * 86400;
  // never asked: no file yet, and what to do about it - nobody else's figures under its name
  const none = Q.readProviderQuota('antigravity', path.join(dir, 'antigravity-limits.json'), now);
  assert.deepStrictEqual([none.unknown, none.fiveHour, none.sevenDay, none.windows, none.seenAt], ['Antigravity 的額度還沒查過，按 ↻ 查一次', null, null, [], 0]);
  // what cc-statusline writes for the line agy 1.6.4 printed (97% of the week remaining): the weekly row, nothing else
  const file = path.join(dir, 'antigravity-limits.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now, plan: '', five_hour: null, seven_day: { used_percentage: 3, resets_at: reset, window_minutes: 10080, at: now },
    windows: [{ used_percentage: 3, resets_at: reset, window_minutes: 10080, at: now }], reached: null, credits: null, tried: now }));
  const q = Q.readProviderQuota('antigravity', file, now);
  assert.deepStrictEqual([q.unknown, q.fiveHour, q.sevenDay && q.sevenDay.pct, q.sevenDayState, q.seenAt], ['', null, 3, 'running', now]);
  // the gatherer's own reason, once written, is the one carried (signed out, not installed)
  fs.writeFileSync(file, JSON.stringify({ v: 1, tried: now, unknown: 'Antigravity 沒有回報額度：可能還沒安裝或還沒登入' }));
  assert.strictEqual(Q.readProviderQuota('antigravity', file, now).unknown, 'Antigravity 沒有回報額度：可能還沒安裝或還沒登入');
  // ↻: cc-statusline's runner is started with the id - the board starts no agy itself
  const ran = [];
  const ok = await Q.refreshProviderQuota('antigravity', { tool: '/made-up/tool.js', run: (file, args, o, cb) => { ran.push(args); cb(null, JSON.stringify({ ok: true, asked: true, at: now, tried: now }) + '\n'); } });
  assert.deepStrictEqual([ok.ok, ok.asked, ran], [true, true, [['/made-up/tool.js', '--refresh', 'antigravity']]]);
  // a cc-statusline from before its module (< 1.21.0) says it does not know the id: told as what to do
  const old = await Q.refreshProviderQuota('antigravity', { tool: '/made-up/tool.js', run: (file, args, o, cb) => cb(null, JSON.stringify({ ok: false, asked: false, error: '不認得的 provider：antigravity' }) + '\n') });
  assert.deepStrictEqual(old, { ok: false, asked: false, error: '這台電腦的 cc-statusline 還不會查 antigravity 的額度，更新 cc-statusline 後再按一次' });
  // ...and in the queue: figures are its own, a week used up blocks it as any provider's
  const { Accounts } = require('../lib/accounts');
  const home = tmp(), data = path.join(home, 'data');
  const item = { id: 'antigravity:google', provider: 'antigravity', accountId: 'google', label: 'Antigravity', enabled: true };
  const accOf = (f) => new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, agyInstalled: () => true, antigravitySignedIn: () => true, now: () => now,
    providerQuotaOf: (id) => Q.readProviderQuota(id, f, now) });
  const unknown = accOf(file).availability(item);
  assert.deepStrictEqual([unknown.usable, unknown.status, unknown.quotaKnown, unknown.usedUp], [true, '已安裝，額度未知', false, false]);
  const full = path.join(dir, 'full.json');
  fs.writeFileSync(full, JSON.stringify({ v: 1, at: now, plan: '', seven_day: { used_percentage: 100, resets_at: reset, window_minutes: 10080, at: now },
    windows: [{ used_percentage: 100, resets_at: reset, window_minutes: 10080, at: now }], tried: now }));
  const up = accOf(full).availability(item);
  assert.deepStrictEqual([up.usable, up.usedUp, /^額度用完/.test(up.status)], [false, true, true]);
});

test('an Antigravity member or conversation is said as Antigravity - the ledger, the message timeline, the LINE secretary - and one nobody knows as itself, never as Claude', () => {
  const Collab = require('../lib/collab'), Relay = require('../lib/collabrelay'), { Secretary } = require('../lib/line');
  const m = (provider, extra) => Object.assign({ owner: 'board', provider, role: 'R-' + provider, name: 'S-' + provider, sessionId: provider, cwd: 'C:/w' }, extra);
  assert.deepStrictEqual(['claude', undefined, 'codex', 'copilot', 'gemini', 'antigravity', 'newcomer'].map((p) => Collab.providerWord(m(p))),
    ['Claude', 'Claude', 'Codex', 'Copilot', 'Gemini', 'Antigravity', 'newcomer']);
  assert.strictEqual(Collab.providerWord(m('antigravity', { owner: 'terminal' })), '終端機 Claude', 'a terminal member is a Claude session whatever it carries');
  const members = [m('antigravity'), m('claude'), m('newcomer')];
  const out = Relay.mergeTimeline([
    { collabId: 1, at: 1000, deliveredAt: 2000, fromName: 'S-antigravity', fromRole: 'R-antigravity', toName: 'S-claude', toRole: 'R-claude', text: 'a', state: 'delivered' },
    { collabId: 1, at: 3000, deliveredAt: 4000, fromName: 'S-newcomer', fromRole: 'R-newcomer', toName: 'S-antigravity', toRole: 'R-antigravity', text: 'b', state: 'delivered' },
  ], [], members);
  assert.deepStrictEqual(out.map((x) => [x.fromProvider, x.toProvider]), [['Antigravity', 'Claude'], ['newcomer', 'Antigravity']]);
  assert.deepStrictEqual([undefined, {}, { provider: 'claude' }, { provider: 'codex' }, { provider: 'copilot' }, { provider: 'gemini' }, { provider: 'antigravity' }, { provider: 'newcomer' }].map((s) => Secretary.who(s)),
    ['Claude', 'Claude', 'Claude', 'Codex', 'Copilot', 'Gemini', 'Antigravity', 'newcomer']);
});
