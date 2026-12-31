require('./_nocli');
// scripts/peer-wake-hook.js: a board conversation that is asleep is woken before a message is sent to it, and the hook
// waits for it to register (asked 2026-12-11: 我訊息都送出了，關掉的 session 還沒起來).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../scripts/peer-wake-hook');

const NAME = 'fulin-claude-plugins-59794583';

test('an entry left behind, its number another program\'s now, is nobody: the send is held until the one woken is there (2026-12-24)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'left-')), at = process.platform === 'win32' ? '\\\\.\\pipe\\LOCAL\\sb-left-' + process.pid : path.join(dir, 's');
  const send = (to) => ({ hook_event_name: 'PreToolUse', tool_name: 'SendMessage', session_id: 'me', tool_input: { to, message: 'hi' } });
  const o = { liveNames: () => H.liveNames(dir), leftBehind: (ids) => H.leftBehind(ids, dir), liveAddrs: () => H.liveAddrs(dir), waitMs: 80, stepMs: 10, board: async () => ({ found: [{ name: NAME, sessionId: 's', state: 'waking' }] }) };
  const inbox = require('net').createServer((s) => { s.on('error', () => {}); s.end(); });
  fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: 's', name: NAME, messagingSocketPath: at }));
  try {
    assert.match(await H.run(send(NAME), o), /還沒登記好/, 'not taken for open');
    assert.match(await H.run(send('uds:' + at), Object.assign({}, o, { board: async () => ({ found: [{ name: NAME, sessionId: 's', state: 'waking', asked: 'uds:' + at }] }) })), /還沒登記好/, 'nor by its address');
    await new Promise((r) => inbox.listen(at, r));
    assert.strictEqual(await H.run(send(NAME), o), '', 'its inbox is there: let go'); assert.strictEqual(await H.run(send('uds:' + at), o), '');
  } finally { inbox.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an old name of one that runs under another now is not one to send to (review 2026-12-31)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'left-')), pipe = (n) => process.platform === 'win32' ? '\\\\.\\pipe\\LOCAL\\sb-two-' + n + process.pid : path.join(dir, n);
  const inbox = require('net').createServer((s) => { s.on('error', () => {}); s.end(); }), OLD = 'old-59794583';
  // (the old one is read last: its name is not taken for the session's)
  fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: process.pid, sessionId: 's', name: NAME, messagingSocketPath: pipe('n') }));
  fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ pid: process.pid, sessionId: 's', name: OLD, messagingSocketPath: pipe('o') }));
  const o = { liveNames: () => H.liveNames(dir), leftBehind: (ids) => H.leftBehind(ids, dir), waitMs: 80, stepMs: 10, board: async () => ({ found: [{ name: NAME, sessionId: 's', state: 'up', asked: OLD }] }) };
  try {
    await new Promise((r) => inbox.listen(pipe('n'), r));
    const out = await H.run({ hook_event_name: 'PreToolUse', tool_name: 'SendMessage', session_id: 'me', tool_input: { to: OLD, message: 'hi' } }, o);
    assert.match(out, new RegExp('它的名字是 ' + NAME)); assert.ok(!out.includes('它的名字是 ' + OLD));
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ pid: process.pid, sessionId: 's', name: NAME, messagingSocketPath: pipe('o') }));
    assert.strictEqual((await H.leftBehind(['s'], dir)).size, 0, 'the same name, one entry of it alive: there');
  } finally { inbox.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('partsOf: only what is around "-" and 8 of an id is sent to the board (which says which names, if any)', () => {
  assert.strictEqual(H.partsOf('沒有名字，commit 442ff7a、x-ABCDEF12、x-1234567'), '', 'nothing of that form: the board is not asked');
  assert.strictEqual(H.partsOf('跟 ' + NAME + ' 說'), '跟 ' + NAME + ' 說');
  const long = 'x'.repeat(5000) + ' 跟 ' + NAME + ' 說 ' + 'y'.repeat(5000);
  const p = H.partsOf(long);
  assert.ok(p.includes(' 跟 ' + NAME + ' 說 ') && p.length < 300, 'a long prompt: only the part around it, with what is just before and after it - ' + p.length);
  assert.strictEqual(H.partsOf(Array.from({ length: 30 }, (_, i) => 'a-' + String(i).padStart(8, '0')).join(' ')).split('\n').length, 10, 'at most 10');
});

test('liveNames: the names of the sessions registered with a live pid', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-'));
  fs.writeFileSync(path.join(d, '1.json'), JSON.stringify({ pid: 1, sessionId: 'a', name: 'up-11111111' }));
  fs.writeFileSync(path.join(d, '2.json'), JSON.stringify({ pid: 2, sessionId: 'b', name: 'gone-22222222' }));
  fs.writeFileSync(path.join(d, '3.json'), '{ not json');
  fs.writeFileSync(path.join(d, 'x.json'), JSON.stringify({ pid: 1, name: 'other' }));
  const m = H.liveNames(d, (pid) => pid === 1);
  assert.deepStrictEqual([...m.entries()], [['up-11111111', 'a']]);
  assert.strictEqual(H.liveNames(path.join(d, 'none')).size, 0);
});

// a registry that a woken one joins after `after` looks at it
// (a name's session id here: the name itself)
const world = (live0, after, joins) => { let n = 0; return () => { n++; const m = new Map(live0.map((x) => [x, x])); if (n > after) for (const x of joins) m.set(x, x); return m; }; };
const said = (state, name) => async () => ({ found: [{ name: name || NAME, sessionId: name || NAME, state }] });

test('wakeAndWait: nothing of the board\'s, the board not running, or registered already - nothing waited for', async () => {
  let asked = '';
  assert.deepStrictEqual(await H.wakeAndWait('沒有名字', { board: async () => { throw new Error('not asked'); } }), { woken: [], late: [], none: true });
  assert.deepStrictEqual(await H.wakeAndWait('跟 nope-12345678 說', { liveNames: world([], 0, []), board: async (t) => { asked = t; return { found: [] }; } }), { woken: [], late: [], none: true });
  assert.strictEqual(asked, '跟 nope-12345678 說', 'what was typed, around it');
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: world([], 0, []), board: async () => null }), { woken: [], late: [], none: true }, 'the board not running: let through');
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: world([], 0, []), board: async () => ({ found: [{ name: NAME, sessionId: NAME, state: 'none' }] }) }), { woken: [], late: [], none: true }, 'none: in a terminal, or not to be started');
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: world([NAME], 0, []), board: said('up') }), { woken: [], late: [], none: true }, 'running and registered');
});

test('wakeAndWait: woken, waited for until it has registered; by the name the board gives', async () => {
  const board = said('waking', NAME);
  const t = Date.now();
  const r = await H.wakeAndWait('跟' + NAME + '說', { liveNames: world([], 5, [NAME]), board, stepMs: 20, waitMs: 2000 });
  assert.deepStrictEqual(r, { woken: [NAME], late: [] });
  assert.ok(Date.now() - t >= 40, 'it waited');
  const late = await H.wakeAndWait(NAME, { liveNames: world([], 1e9, []), board, stepMs: 20, waitMs: 120 });
  assert.deepStrictEqual(late, { woken: [], late: [NAME] }, 'not up in time');
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: world([], 2, [NAME]), board: said('up'), stepMs: 10, waitMs: 2000 }), { woken: [NAME], late: [] }, 'running but not registered yet (woken a moment ago): waited for too');
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: world([], 1e9, []), board: said('up'), stepMs: 10, waitMs: 60 }), { woken: [], late: [NAME] }, 'and still late: held again');
  const other = () => new Map([['renamed', NAME]]);
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: other, board: said('up') }), { woken: [], late: [], none: true, renamed: [{ asked: NAME, name: 'renamed' }] }, 'registered by another name: nothing waited for, that name told');
});

test('run: UserPromptSubmit tells Claude it is up; PreToolUse holds the send until it is, and stops it when it is not', async () => {
  const board = said('waking', NAME);   // (the board's name for what was asked)
  const up = JSON.parse(await H.run({ hook_event_name: 'UserPromptSubmit', prompt: '處理完跟 Session：' + NAME + ' 說' }, { liveNames: world([], 2, [NAME]), board, stepMs: 10 }));
  assert.strictEqual(up.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(up.hookSpecificOutput.additionalContext, /已經把 fulin-claude-plugins-59794583 叫起來了/);
  assert.strictEqual(await H.run({ hook_event_name: 'UserPromptSubmit', prompt: '沒有名字' }, { board: () => { throw new Error('not asked'); } }), '');

  const send = (to) => ({ hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to, message: 'hi' } });
  assert.strictEqual(await H.run(send(NAME), { liveNames: world([], 2, [NAME]), board, stepMs: 10 }), '', 'up in time: let the send go');
  assert.strictEqual(await H.run(send(NAME + ' [7c75ec]'), { liveNames: world([NAME], 0, []), board }), '', 'a listed name with its ref');
  assert.strictEqual(await H.run(send('uds:\\\\.\\pipe\\LOCAL\\cc-msg-ab'), { liveAddrs: () => new Set(['uds:\\\\.\\pipe\\LOCAL\\cc-msg-ab']), inboxGone: async () => false, board: () => { throw new Error('not asked'); } }), '', 'the address of one that is running');
  const held = JSON.parse(await H.run(send(NAME), { liveNames: world([], 1e9, []), board, stepMs: 10, waitMs: 60 }));
  assert.strictEqual(held.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(held.hookSpecificOutput.permissionDecisionReason, /還沒送出/);
  const again = JSON.parse(await H.run(send(NAME), { liveNames: world([], 1e9, []), board: said('up'), stepMs: 10, waitMs: 60 }));
  assert.strictEqual(again.hookSpecificOutput.permissionDecision, 'deny', 'sent again while it is still starting: held again, not let through');
  assert.strictEqual(await H.run(send(NAME), { liveNames: world([], 2, [NAME]), board: said('up'), stepMs: 10 }), '', 'and let through once it has registered');
  assert.strictEqual(await H.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: NAME } }, { board: () => { throw new Error('not asked'); } }), '', 'another tool');
});

test('run: asked for by what is not its name (its id, a name made from its id, the address of a process gone) - stopped, with the name it has', async () => {
  const REAL = 'fulin-claude-plugins-563bc4da', MADE = 'fulin-claude-plugins-f50d5699', ADDR = 'uds:\\\\.\\pipe\\LOCAL\\cc-msg-757f57f7', asks = [];
  const board = (asked, state) => async (a) => { asks.push(a); return { found: [Object.assign({ name: REAL, sessionId: REAL, state, asked })] }; };
  const send = (to) => ({ hook_event_name: 'PreToolUse', tool_name: 'SendMessage', session_id: 'me', tool_input: { to, message: 'hi' } });
  const why = async (to, o) => JSON.parse(await H.run(send(to), Object.assign({ stepMs: 5, waitMs: 500, liveAddrs: () => new Set() }, o))).hookSpecificOutput;
  for (const [to, said] of [[MADE, /沒有對話叫/], ['f50d5699', /沒有對話叫/], [ADDR, /位址已經失效/]]) {
    for (const [state, live] of [['waking', world([], 3, [REAL])], ['up', world([REAL], 0, [])]]) {
      const h = await why(to, { board: board(to, state), liveNames: live });
      assert.strictEqual(h.permissionDecision, 'deny', to);
      assert.match(h.permissionDecisionReason, said); assert.ok(h.permissionDecisionReason.includes('to 改填 ' + REAL), h.permissionDecisionReason);
    }
  }
  assert.deepStrictEqual(asks[2], { id: 'f50d5699' }); assert.deepStrictEqual(asks[4], { addr: ADDR, from: 'me' });
  const term = () => new Map([['my-term', REAL]]), no = (asked) => board(asked, 'none');   // runs in a terminal, by a name of its own
  assert.ok((await why('f50d5699', { board: no('f50d5699'), liveNames: term })).permissionDecisionReason.includes('to 改填 my-term'), 'the name it is reached by now');
  assert.ok((await why(REAL, { board: no(undefined), liveNames: term })).permissionDecisionReason.includes('to 改填 my-term'), 'asked for by the board\'s name: told too');
  assert.strictEqual(await H.run({ hook_event_name: 'UserPromptSubmit', prompt: '跟 ' + MADE + ' 說' }, { liveNames: () => new Map(), board: async () => ({ found: [{ name: REAL, sessionId: REAL, state: 'none', asked: MADE, why: '它是 Codex 對話' }] }) }), '', 'one that cannot be reached: not told to send to it');
  assert.strictEqual(await H.run(send('my-term'), { board: no('my-term'), liveNames: term }), '', 'asked for by that name: let through');
  // the one it is sent to is one whole name, not words to find a name in (review 2026-12-31)
  const sent = []; await H.run(send('接手 ' + NAME + ' 的事'), { liveNames: world([], 0, []), board: async (q) => { sent.push(q); return { found: [] }; } });
  assert.deepStrictEqual(sent, [{ text: '接手 ' + NAME + ' 的事', whole: true }]);
  assert.strictEqual(await H.run(send(ADDR), { liveAddrs: () => new Set([ADDR]), inboxGone: async () => false, board: () => { throw new Error('not asked'); } }), '', 'the address of one running: let through');
  assert.strictEqual(await H.run(send(ADDR), { liveAddrs: () => new Set(), liveNames: world([], 0, []), board: async () => ({ found: [] }) }), '', 'nobody known by it: Claude Code says so itself');
  const p = JSON.parse(await H.run({ hook_event_name: 'UserPromptSubmit', prompt: '跟 ' + MADE + ' 說' }, { board: board(MADE, 'up'), liveNames: world([REAL], 0, []) }));
  assert.ok(p.hookSpecificOutput.additionalContext.includes('to 要填 ' + REAL));
});

test('run: one that cannot be started says why; one whose last process is still going is asked for again until it has gone', async () => {
  const send = { hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to: NAME, message: 'hi' } };
  const no = JSON.parse(await H.run(send, { liveNames: world([], 0, []), board: async () => ({ found: [{ name: NAME, sessionId: NAME, state: 'none', why: '它的資料夾不在了' }] }) }));
  assert.match(no.hookSpecificOutput.permissionDecisionReason, /叫不起.*它的資料夾不在了/);
  let n = 0;
  const board = async () => ({ found: [{ name: NAME, sessionId: NAME, state: ++n < 3 ? 'ending' : 'waking' }] });
  assert.strictEqual(await H.run(send, { liveNames: () => new Map(n < 3 ? [] : [[NAME, NAME]]), board, stepMs: 5, waitMs: 1000 }), '');
  assert.strictEqual(n, 3);
  const held = JSON.parse(await H.run(send, { liveNames: world([], 0, []), board: said('ending'), stepMs: 5, waitMs: 40 }));
  assert.match(held.hookSpecificOutput.permissionDecisionReason, /還沒登記好/, 'still going at the end: held');
});

test('run: after ListAgents, the board\'s conversations that are asleep are told', async () => {
  let ask; const input = { hook_event_name: 'PostToolUse', tool_name: 'ListAgents', session_id: 'me', cwd: 'C:/x' };
  const board = (r) => async (a, o, route) => { ask = [a, route]; return r; };
  const h = JSON.parse(await H.run(input, { board: board({ asleep: [{ name: NAME, title: '訂單交期', at: 0 }], more: 3 }) })).hookSpecificOutput;
  assert.deepStrictEqual(ask, [{ from: 'me', cwd: 'C:/x' }, '/api/peer-asleep']);
  assert.strictEqual(h.hookEventName, 'PostToolUse');
  assert.ok(h.additionalContext.includes('- ' + NAME + '「訂單交期」') && /還有 3 個/.test(h.additionalContext) && /一樣傳得到/.test(h.additionalContext));
  for (const r of [null, {}, { asleep: [] }]) assert.strictEqual(await H.run(input, { board: board(r) }), '', 'none, or no board: nothing said');
  const hooks = require('../hooks/hooks.json').hooks;
  assert.ok(hooks.PostToolUse.some((x) => new RegExp('^(?:' + x.matcher + ')$').test('ListAgents') && /peer-wake-hook/.test(x.hooks[0].command)), 'and it is hooked up');
});

test('the script itself: bad input, or no board, lets everything through with nothing printed', () => {
  const { spawnSync } = require('child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pwh-'));
  const env = Object.assign({}, process.env, { USERPROFILE: home, HOME: home });
  for (const input of ['not json', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to: NAME } })]) {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'peer-wake-hook.js')], { input, env, encoding: 'utf8', timeout: 10000 });
    assert.deepStrictEqual([r.status, r.stdout], [0, '']);
  }
});
