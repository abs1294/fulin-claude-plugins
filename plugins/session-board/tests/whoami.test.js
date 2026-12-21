'use strict';
// node --test plugins/session-board/tests/whoami.test.js
// Who is signed in where (lib/whoami.js, 2026-12-14): the email and plan shown for each Claude account
// and for Codex, asked of the CLIs themselves; a fake Codex app-server stands in.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { WhoAmI, TTL_MS } = require('../lib/whoami');

// a fake `codex app-server`: answers initialize, then account/read with `account`; records how it ended
function fakeCodex(account, o = {}) {
  const runs = [];
  const spawn = (file, args, opts) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.exitCode = null;
    const run = { file, args, opts, sent: [], ended: false, killed: false }; runs.push(run);
    p.kill = () => { run.killed = true; p.exitCode = 1; setImmediate(() => p.emit('exit', 1)); };
    p.stdin = {
      write: (s) => {
        for (const line of String(s).split('\n').filter(Boolean)) {
          const m = JSON.parse(line); run.sent.push(m.method);
          if (o.silent) continue;
          if (m.id === 1) setImmediate(() => p.stdout.emit('data', JSON.stringify({ id: 1, result: {} }) + '\n'));
          if (m.id === 2) setImmediate(() => p.stdout.emit('data', JSON.stringify(o.error ? { id: 2, error: { message: 'no' } } : { id: 2, result: { account, requiresOpenaiAuth: o.needsAuth !== false } }) + '\n'));
        }
      },
      end: () => { run.ended = true; if (!o.stayAfterEnd) { p.exitCode = 0; setImmediate(() => p.emit('exit', 0)); } },
    };
    return p;
  };
  return { spawn, runs };
}

test('Codex: who is signed in, from account/read - the email, how, and the plan; the server is ended by closing its input', async () => {
  const f = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'C:/bin/codex.cmd', spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }), spawn: f.spawn });
  assert.strictEqual(w.codex(), null, 'not known on the first look');
  await w.settle(2000);
  assert.deepStrictEqual(w.codex(), { loggedIn: true, kind: 'ChatGPT', email: 'j@x.test', plan: 'Plus' });
  assert.deepStrictEqual(f.runs[0].args, ['/c', 'C:/bin/codex.cmd', 'app-server'], 'run the way the board runs Codex (spawnPlan)');
  assert.strictEqual(f.runs[0].opts.windowsVerbatimArguments, true);
  assert.deepStrictEqual(f.runs[0].sent, ['initialize', 'initialized', 'account/read']);
  assert.strictEqual(f.runs[0].ended, true, 'input closed: the server ends by itself');
  assert.strictEqual(f.runs[0].killed, false, 'not killed');
  w.codex(); assert.strictEqual(f.runs.length, 1, 'kept: not asked again within a few minutes');
});

test('Codex: an API key sign-in, not signed in, no Codex, an error', async () => {
  let w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: fakeCodex({ type: 'apiKey' }).spawn });
  w.codex(); await w.settle(2000);
  assert.deepStrictEqual(w.codex(), { loggedIn: true, kind: 'API key', email: '', plan: '' });
  w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: fakeCodex(null).spawn });
  w.codex(); await w.settle(2000);
  assert.deepStrictEqual(w.codex(), { loggedIn: false, kind: '', email: '', plan: '' });
  w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => null, spawn: () => { throw new Error('not to be run'); } });
  assert.strictEqual(w.codex(), null, 'no Codex: nothing asked, nothing said');
  w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: fakeCodex(null, { error: true }).spawn });
  w.codex(); await w.settle(2000);
  assert.strictEqual(w.codex(), null);
});

test('Codex that never answers: given up, its input closed, and killed only if it is still running after that', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeCodex(null, { silent: true, stayAfterEnd: true });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: f.spawn });
  w.codex();
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(15000);
  await Promise.resolve();
  assert.strictEqual(f.runs[0].ended, true);
  assert.strictEqual(f.runs[0].killed, false);
  t.mock.timers.tick(3000);
  assert.strictEqual(f.runs[0].killed, true);
});

test('Claude: each account asked in its own folder, the default one with \'\'; the plan in words; asked again after a sign-in', async () => {
  const asked = [];
  let email = 'me@x.test';
  const w = new WhoAmI({ claudeStatus: async (dir) => { asked.push(dir); return dir ? { loggedIn: false } : { loggedIn: true, email, subscriptionType: 'max', planTier: 'max_20x' }; } });
  assert.strictEqual(w.claude(''), null);
  w.claude('/p/work');
  await w.settle(2000);
  assert.deepStrictEqual(w.claude(''), { loggedIn: true, email: 'me@x.test', plan: 'Max 20x' });
  assert.deepStrictEqual(w.claude('/p/work'), { loggedIn: false, email: '', plan: '' });
  assert.deepStrictEqual(asked, ['', '/p/work']);
  email = 'other@x.test';
  w.claude(''); await w.settle(100);
  assert.strictEqual(w.claude('').email, 'me@x.test', 'kept within a few minutes');
  w.forgetClaude('');
  w.claude(''); await w.settle(2000);
  assert.strictEqual(w.claude('').email, 'other@x.test', 'asked again after a sign-in');
});

test('an answer older than a few minutes is asked again in the background, the old one shown meanwhile', async () => {
  let now = 1000, n = 0;
  const w = new WhoAmI({ now: () => now, claudeStatus: async () => ({ loggedIn: true, email: 'e' + (++n) + '@x.test' }) });
  w.claude(''); await w.settle(1000);
  assert.strictEqual(w.claude('').email, 'e1@x.test');
  now += TTL_MS + 1;
  assert.strictEqual(w.claude('').email, 'e1@x.test', 'the old answer while asking again');
  await w.settle(1000);
  assert.strictEqual(w.claude('').email, 'e2@x.test');
});

test('settle gives up waiting after its time, never longer', async () => {
  const w = new WhoAmI({ claudeStatus: () => new Promise(() => {}) });
  w.claude('');
  const t0 = Date.now(); await w.settle(50);
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(w.claude(''), null);
});

test('Codex set up with a provider of its own (no OpenAI sign-in needed): not known, never "signed out" (2026-12-15)', async () => {
  const f = fakeCodex(null, { needsAuth: false });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => '/bin/codex', spawn: f.spawn });
  w.codex(); await w.settle(2000);
  assert.strictEqual(w.codex(), null);
});

test('Codex answered but stays up after its input closes: reaped after the grace (review 2026-12-21)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' }, { stayAfterEnd: true });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: f.spawn });
  w.codex();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.runs[0].ended, true, 'input closed on the answer');
  assert.strictEqual(f.runs[0].killed, false, 'given its grace first');
  t.mock.timers.tick(3000);
  assert.strictEqual(f.runs[0].killed, true, 'still running after the grace: killed, not left in the board');
});

test('the reap timer is ref’d: a bare process closing inside the grace still reaps the server (review 2026-12-21)', () => {
  // unref’d, the timer was the only handle left once the answer resolved:
  // a board closed inside the 3 s grace exited before it fired and the
  // answered app-server was orphaned. In a bare child nothing masks it:
  // the kill must happen, and the process must still end (bounded grace).
  const path = require('path');
  const t0 = Date.now();
  const bare = require('child_process').spawnSync(process.execPath, ['-e',
    'const { WhoAmI } = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'whoami')) + ');'
    + 'const { EventEmitter } = require("events");'
    + 'const spawn = () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.exitCode = null;'
    + ' p.kill = () => { console.log("reaped"); p.exitCode = 1; };'
    + ' p.stdin = { write(s) { for (const line of String(s).split("\\n").filter(Boolean)) { const m = JSON.parse(line);'
    + '   if (m.id === 1) setImmediate(() => p.stdout.emit("data", JSON.stringify({ id: 1, result: {} }) + "\\n"));'
    + '   if (m.id === 2) setImmediate(() => p.stdout.emit("data", JSON.stringify({ id: 2, result: { account: { type: "chatgpt", email: "j@x.test", planType: "plus" } } }) + "\\n")); } },'
    + ' end() {} }; return p; };'
    + 'const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => "codex", spawn });'
    + 'w.codex(); w.settle(2000).then(() => console.log("answered"));'],
    { encoding: 'utf8', timeout: 10000 });
  assert.strictEqual(bare.stdout.trim(), 'answered\nreaped',
    'the process stayed for the grace and reaped the server instead of exiting on the answer');
  assert.ok(Date.now() - t0 < 9000, 'and still ended: the grace is bounded, the board is not held open');
});

test('the board exiting ends an app-server still in its grace, at once (review 2026-12-21: left running after a restart)', async () => {
  const f = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' }, { stayAfterEnd: true });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: f.spawn });
  w.codex(); await w.settle(2000);
  assert.deepStrictEqual([f.runs[0].ended, f.runs[0].killed, w.live.size], [true, false, 1], 'answered, input closed, inside its grace');
  w.stop();
  assert.strictEqual(f.runs[0].killed, true, 'killed now: process.exit follows, the grace timer would never fire');
  assert.strictEqual(w.live.size, 0);
  // one that already left is not killed again
  const g = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' });
  const v = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: g.spawn });
  v.codex(); await v.settle(2000); await new Promise((r) => setImmediate(r));
  assert.strictEqual(v.live.size, 0, 'gone on its own: no longer tracked'); v.stop(); assert.strictEqual(g.runs[0].killed, false);
});
