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
  assert.deepStrictEqual(await H.wakeAndWait(NAME, { liveNames: other, board: said('up') }), { woken: [], late: [], none: true }, 'registered by another name: nothing waited for');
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
  assert.strictEqual(await H.run(send('uds:\\\\.\\pipe\\LOCAL\\cc-msg-ab'), { board: () => { throw new Error('not asked'); } }), '', 'an address');
  const held = JSON.parse(await H.run(send(NAME), { liveNames: world([], 1e9, []), board, stepMs: 10, waitMs: 60 }));
  assert.strictEqual(held.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(held.hookSpecificOutput.permissionDecisionReason, /還沒送出/);
  const again = JSON.parse(await H.run(send(NAME), { liveNames: world([], 1e9, []), board: said('up'), stepMs: 10, waitMs: 60 }));
  assert.strictEqual(again.hookSpecificOutput.permissionDecision, 'deny', 'sent again while it is still starting: held again, not let through');
  assert.strictEqual(await H.run(send(NAME), { liveNames: world([], 2, [NAME]), board: said('up'), stepMs: 10 }), '', 'and let through once it has registered');
  assert.strictEqual(await H.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: NAME } }, { board: () => { throw new Error('not asked'); } }), '', 'another tool');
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
