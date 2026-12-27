'use strict';
// node --test plugins/session-board/tests/antigravity-guards.test.js
// The fifth provider is never run, synced or counted as another (2026-12-27). Before Antigravity the code said "not
// Codex, not Gemini: then Copilot" (or Gemini) in several places; each of those names its providers now, and one it
// does not know - Antigravity where the feature is not there yet, or a name nobody knows - is told so:
//   lib/hookhandlers.js  the one-run judge (prompt / agent hooks, and /btw through lib/aside.js)
//   lib/portability.js   the conversion of Claude's setup (and the skills sync beside it)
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

// lib/hookhandlers.js with spawnSync stood in for (it takes it at load): every start is recorded, none is real
function handlers() {
  const starts = [], real = cp.spawnSync, file = require.resolve('../lib/hookhandlers');
  cp.spawnSync = (f, args) => { starts.push([f, args]); return { stdout: JSON.stringify({ type: 'assistant.message', data: { content: '{"ok": false, "reason": "judged"}' } }) + '\n', stderr: '', status: 0 }; };
  delete require.cache[file];
  let H; try { H = require('../lib/hookhandlers'); } finally { cp.spawnSync = real; delete require.cache[file]; }
  return { H, starts };
}

test('a prompt / agent hook on Antigravity, or on a provider nobody knows: no CLI is started - not Copilot\'s, not its own - and it never blocks', () => {
  const { H, starts } = handlers();
  const spec = { type: 'prompt', prompt: 'is this fine? $ARGUMENTS' };
  // the stand-in really is what runs a judge: Copilot's goes through it and its verdict counts
  const ok = H.runHandlerSync(spec, { cwd: '' }, { provider: 'copilot', bin: '/made-up/copilot' });
  assert.deepStrictEqual([ok.blocked, ok.reason, starts.length, starts[0][0]], [true, 'judged', 1, '/made-up/copilot']);
  starts.length = 0;
  for (const type of ['prompt', 'agent']) {
    // (a program handed in as well: that is when it used to be started with Copilot's flags)
    for (const o of [{ provider: 'antigravity' }, { provider: 'antigravity', bin: '/made-up/agy' }, { provider: 'antigravity', bin: '/made-up/copilot' }]) {
      const r = H.runHandlerSync({ type, prompt: 'x' }, { cwd: '' }, o);
      assert.deepStrictEqual([r.blocked, r.error], [false, type + ' hook 沒有判斷：Antigravity 還不支援這個功能（看板還沒有接上 agy 的一次性執行）。這次不擋'], JSON.stringify(o));
    }
    for (const provider of ['newcomer', '', undefined]) {
      const r = H.runHandlerSync({ type, prompt: 'x' }, { cwd: '' }, { provider, bin: '/made-up/copilot' });
      assert.strictEqual(r.blocked, false);
      assert.match(r.error, /這一家，沒有拿別家代跑。這次不擋$/, String(provider));
    }
  }
  assert.deepStrictEqual(starts, [], 'nothing was started');
  // the pieces, each by itself: no program is found for it, no argv is made for it, no line of its output is a reply
  assert.deepStrictEqual(H.JUDGE_PROVIDERS, ['codex', 'copilot', 'gemini']);
  assert.strictEqual(H.findCli('antigravity', { PATH: path.dirname(process.execPath), SESSION_BOARD_COPILOT: process.execPath, SESSION_BOARD_AGY: process.execPath }), '');
  assert.strictEqual(H.findCli('newcomer', { PATH: path.dirname(process.execPath) }), '');
  assert.throws(() => H.judgeArgs('antigravity', { type: 'prompt' }), /Antigravity 還不支援這個功能/);
  assert.throws(() => H.judgeArgs('newcomer', { type: 'agent' }), /沒有拿別家代跑/);
  assert.throws(() => H.judgeArgs(undefined, {}), /沒有拿別家代跑/);
  assert.ok(H.judgeArgs('copilot', { type: 'prompt' }).includes('--no-ask-user'), 'Copilot\'s own argv is still Copilot\'s');
  const copilotOut = JSON.stringify({ type: 'assistant.message', data: { content: 'a reply' } }) + '\n';
  assert.strictEqual(H.judgeText('copilot', copilotOut), 'a reply');
  assert.strictEqual(H.judgeText('antigravity', copilotOut), copilotOut, 'not read as Copilot\'s reply');
  assert.strictEqual(H.judgeText('newcomer', copilotOut), copilotOut);
  assert.strictEqual(H.notSupported('codex') + H.notSupported('copilot') + H.notSupported('gemini'), '');
});

test('/btw answered from the board\'s log (lib/aside.js) starts nothing for Antigravity, with or without a program handed in', async () => {
  const Aside = require('../lib/aside');
  let started = 0;
  const spawn = () => { started++; throw new Error('must not be started'); };
  const log = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }];
  const env = { PATH: '' };
  const r = await Aside.askLog('antigravity', process.cwd(), log, 'q', { spawn, env });
  assert.deepStrictEqual([r.ok, started], [false, 0], 'no program is looked for under another name');
  let threw = '';
  try { await Aside.askLog('antigravity', process.cwd(), log, 'q', { spawn, env, bin: '/made-up/copilot' }); } catch (e) { threw = String(e.message); }
  assert.match(threw, /Antigravity 還不支援這個功能/);
  assert.strictEqual(started, 0);
});

test('nothing is synced on Antigravity\'s behalf: no settings, hooks, MCP or skills written - where no provider at all still means Codex and Copilot', () => {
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
  for (const provider of ['antigravity', 'newcomer']) {
    for (const where of ['', cwd]) {
      const r = P.syncPortability(home, where, { provider });
      assert.deepStrictEqual([r.provider, r.synced, r.removed, r.conflicts, r.errors, r.degraded], [provider, [], [], [], [], []]);
      assert.ok(r.unsupported, 'and why is said: ' + r.unsupported);
      const a = P.syncAll(home, where, { provider, skills });
      assert.deepStrictEqual([a.provider, a.synced, a.conflicts, a.errors], [provider, [], [], []]);
    }
  }
  assert.strictEqual(P.syncPortability(home, '', { provider: 'antigravity' }).unsupported, 'Antigravity 這一版不同步設定和 skill');
  assert.strictEqual(skillsRan, 0, 'the skills half is not run either');
  assert.deepStrictEqual([filesIn(home), filesIn(cwd)], before, 'not one file written, in the home folder or the project');
  assert.deepStrictEqual([P.noSyncFor('codex'), P.noSyncFor('copilot'), P.noSyncFor('gemini'), P.noSyncFor('claude'), P.noSyncFor(''), P.noSyncFor(undefined)], ['', '', '', '', '', '']);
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
