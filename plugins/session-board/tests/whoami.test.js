'use strict';
require('./_nocli');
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

// (2026-12-15: never "signed out". 2026-12-26: said as usable, not left "not known" - not known, adding it is
// offered only through a ChatGPT sign-in, which such a Codex has no use for. Real codex-cli 0.153.4 with a
// config.toml naming a provider with requires_openai_auth = false answers just this: no account, requiresOpenaiAuth false.)
test('Codex set up with a provider of its own (no OpenAI sign-in needed): usable as it is, and said so', async () => {
  const f = fakeCodex(null, { needsAuth: false });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => '/bin/codex', spawn: f.spawn });
  w.codex(); await w.settle(2000);
  assert.deepStrictEqual(w.codex(), { loggedIn: true, kind: '自訂供應商（不用登入）', email: '', plan: '' });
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

// ---- Gemini (2026-12-26): asked whether a conversation would open ----
// `gemini --acp`, initialize, session/new - with NO_BROWSER set, so a sign-in it would start prints its address and
// waits instead of opening a browser. What the fake says is what Gemini CLI 0.74.1 said.
function fakeGemini(how) {
  const runs = [];
  const spawn = (file, args, opts) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.exitCode = null;
    const run = { file, args, opts, sent: [], ended: false, killed: 0 }; runs.push(run);
    p.kill = () => { run.killed++; p.exitCode = 1; setImmediate(() => p.emit('exit', 1)); };
    p.stdin = { on() {}, end: () => { run.ended = true; }, write: (s) => {
      for (const line of String(s).split('\n').filter(Boolean)) {
        const m = JSON.parse(line); run.sent.push([m.method, m.params]);
        if (how === 'silent') continue;
        if (how === 'leaves') { setImmediate(() => { p.exitCode = 1; p.emit('exit', 1); }); continue; }
        if (m.id === 1) setImmediate(() => p.stdout.emit('data', '\u001b[?25l' + JSON.stringify({ jsonrpc: '2.0', id: 1, result: { authMethods: [{ id: 'oauth-personal' }] } }) + '\n'));
        if (m.id === 2) setImmediate(() => p.stdout.emit('data',
          how === 'in' ? JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 's1' } }) + '\n'
          : how === 'out' ? JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Gemini API key is missing or not configured.' } }) + '\n'
          : how === 'asks' ? '\nPlease visit the following URL to authorize the application:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?x=1\n\nEnter the authorization code: '
          : how === 'tier' ? JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'IneligibleTierError: Your account is not eligible for this tier' } }) + '\n'
          : how === 'other' ? JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'Internal error' } }) + '\n'
          : how === 'refused' ? JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n\nIf you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/docs/get-started/authentication/#set-gcp' } }) + '\n'
          : JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.' } }) + '\n'));
      }
    } };
    return p;
  };
  return { spawn, runs };
}
const geminiWho = (f, o) => new WhoAmI(Object.assign({ claudeStatus: async () => null, geminiBin: () => '/bin/gemini', geminiEnv: () => ({ PATH: 'p', GOOGLE_CLOUD_PROJECT: 'my-team-123' }), geminiCwd: () => '/home/me', spawn: f.spawn }, o || {}));

test('Gemini: signed in when a conversation opens, signed out when it says the key is missing or starts a sign-in; anything else is not known', async () => {
  let f = fakeGemini('in'), w = geminiWho(f);
  assert.strictEqual(w.gemini(), null, 'not known on the first look');
  await w.settle(2000);
  assert.deepStrictEqual(w.gemini(), { loggedIn: true, kind: '', email: '', plan: '' });
  assert.deepStrictEqual(f.runs[0].args, ['--acp', '--skip-trust']);
  assert.strictEqual(f.runs[0].opts.env.NO_BROWSER, 'true', 'never a browser on this computer');
  assert.strictEqual(f.runs[0].opts.env.GOOGLE_CLOUD_PROJECT, 'my-team-123', 'asked with the project the board was given');
  assert.strictEqual(f.runs[0].opts.cwd, '/home/me');
  assert.deepStrictEqual(f.runs[0].sent.map((x) => x[0]), ['initialize', 'session/new']);
  assert.deepStrictEqual(f.runs[0].sent[1][1], { cwd: '/home/me', mcpServers: [] });
  assert.ok(f.runs[0].ended && f.runs[0].killed === 1, 'ended at once, not left to a grace');
  w.gemini(); assert.strictEqual(f.runs.length, 1, 'kept');
  assert.strictEqual(w.geminiWhy(), null, 'known: no "why it is not known"');
  for (const how of ['out', 'asks']) {
    f = fakeGemini(how); w = geminiWho(f); w.gemini(); await w.settle(2000);
    assert.deepStrictEqual(w.gemini(), { loggedIn: false, kind: '', email: '', plan: '' }, how);
    assert.strictEqual(f.runs[0].killed, 1, how + ': not left waiting for a code nobody will type');
  }
  // Google is signed in, but no conversation opens until a Google Cloud project is given: not usable, and why is kept for the page
  f = fakeGemini('project'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  const np = w.gemini();
  assert.deepStrictEqual([np.loggedIn, np.needs, np.kind, np.email], [false, 'project', '', '']);
  assert.match(np.why, /要另外指定 Google Cloud 專案才能用 Gemini/);
  // Google's sentence for an account it will not serve (lib/gemini.js refusedAccount): not "an error the board does not
  // know", shown cut and in English - known, and said as the sign-in says it; and not "a project is missing" either
  // (needs 'refused', not 'project'): it may be a personal account, which no project helps
  f = fakeGemini('refused'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  const nr = w.gemini();
  assert.deepStrictEqual([nr.loggedIn, nr.needs], [false, 'refused']);
  assert.strictEqual(nr.why, require('../lib/geminilogin').whyNot('migrate to the Antigravity').text);
  assert.match(nr.why, /^Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。/);
  assert.doesNotMatch(nr.why, /This client|no longer supported|If you are using/);
  assert.strictEqual(w.geminiWhy(), null, 'known: nothing kept as "why it is not known"');
  // a tier Google will not serve, without that sentence: the same - a personal account gets this too (review 2026-12-27)
  f = fakeGemini('tier'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  assert.deepStrictEqual([w.gemini().loggedIn, w.gemini().needs], [false, 'refused']);
  assert.match(w.gemini().why, /個人的帳號改加「Antigravity」方案，或「Gemini · API key」方案$/);
  f = fakeGemini('other'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  assert.strictEqual(w.gemini(), null, 'another error: not "signed out"');
  // ...and why it is not known is kept, for the page to say what happened and not "it never answered" (review 2026-12-26)
  assert.deepStrictEqual(w.geminiWhy(), { why: 'error', text: 'Internal error' }, 'Gemini\'s own words');
  f = fakeGemini('leaves'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  assert.strictEqual(w.gemini(), null, 'its program ended with no answer: not known');
  assert.deepStrictEqual(w.geminiWhy(), { why: 'left', text: '' });
  w = geminiWho({ spawn: () => { throw new Error('spawn\n  EPERM'); } }); w.gemini(); await w.settle(2000);
  assert.strictEqual(w.gemini(), null);
  assert.deepStrictEqual(w.geminiWhy(), { why: 'start', text: 'spawn EPERM' }, 'it did not start: why, on one line');
  f = fakeGemini('project'); w = geminiWho(f); w.gemini(); await w.settle(2000);
  assert.strictEqual(w.geminiWhy(), null, 'in want of a project is known, with its own words (why on the answer)');
  assert.strictEqual(geminiWho(fakeGemini('in'), { geminiBin: () => null }).gemini(), null, 'no Gemini here: nothing is started');
});

test('Gemini: signed in is asked again after half an hour; signed out after a few minutes while the settings are looked at, else half an hour; a look never waits for it to be asked again', async () => {
  const { GEMINI_TTL_MS } = require('../lib/whoami');
  let now = 1000;
  const f = fakeGemini('in'), w = geminiWho(f, { now: () => now });
  w.gemini(); await w.settle(2000);
  const tick = () => new Promise((r) => setImmediate(r));   // (the CLI is started a moment after the look that found the answer old)
  now += TTL_MS + 1000; w.gemini(); await tick();
  assert.strictEqual(f.runs.length, 1, 'signed in: not asked again after a few minutes');
  now += GEMINI_TTL_MS; assert.deepStrictEqual(w.gemini(), { loggedIn: true, kind: '', email: '', plan: '' }, 'the old answer meanwhile');
  await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(f.runs.length, 2, 'asked again after half an hour');
  // the second ask is under way (nothing answered yet): a look that settles is not held for it
  assert.strictEqual(f.runs[1].sent.length, 1, 'only initialize sent so far');
  let settled = false; w.settle(5000).then(() => { settled = true; });
  await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(settled, true, 'settle does not hold a look for the second ask');
  await new Promise((r) => setTimeout(r, 30));
  // signed out. Asking starts the whole CLI (review 2026-12-26: a Gemini merely installed was started every few
  // minutes for good): with nobody looking it is left half an hour like any answer; looked at (soon), a few minutes
  const g = fakeGemini('out'), v = geminiWho(g, { now: () => now });
  v.gemini(); await v.settle(2000);
  now += TTL_MS + 1000; v.gemini(); await tick();
  assert.strictEqual(g.runs.length, 1, 'signed out, nobody looking: not asked again after a few minutes');
  assert.deepStrictEqual(v.geminiKept(), { loggedIn: false, kind: '', email: '', plan: '' });
  v.gemini({ soon: true }); await tick();
  assert.strictEqual(g.runs.length, 2, 'the settings are looked at: asked again, so a sign-in made elsewhere shows soon');
  await new Promise((r) => setTimeout(r, 30));   // (asked again: a look does not wait for it, so settle would not)
  now += GEMINI_TTL_MS + 1000; v.gemini(); await tick();
  assert.strictEqual(g.runs.length, 3, 'nobody looking: asked again after half an hour');
  await new Promise((r) => setTimeout(r, 30));
  v.forget('gemini'); assert.strictEqual(v.gemini(), null, 'forgotten after a sign-in from the board: asked afresh');
  await v.settle(2000);
  // what was last heard, never asking
  const h = fakeGemini('in'), u = geminiWho(h, { now: () => now });
  assert.strictEqual(u.geminiKept(), null, 'never asked: nothing kept');
  await tick(); assert.strictEqual(h.runs.length, 0, 'and asking for what is kept starts nothing');
  u.gemini(); await u.settle(2000);
  now += 10 * GEMINI_TTL_MS;
  assert.deepStrictEqual(u.geminiKept(), { loggedIn: true, kind: '', email: '', plan: '' }, 'however old');
  await tick(); assert.strictEqual(h.runs.length, 1);
  assert.strictEqual(geminiWho(fakeGemini('in'), { geminiBin: () => null }).geminiKept(), null, 'no Gemini here');
});

test('Gemini that never answers: given up as not known, and ended', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeGemini('silent'), w = geminiWho(f);
  w.gemini();
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(require('../lib/whoami').GEMINI_ASK_MS + 10);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(w.gemini(), null);
  assert.ok(f.runs[0].ended && f.runs[0].killed === 1);
  assert.deepStrictEqual(w.geminiWhy(), { why: 'timeout', text: '' }, 'no answer in time is said as that');
});

test('Gemini: the answer being asked for can be waited for, at most so long (the moment after a sign-in from the board)', async (t) => {
  const IN = { loggedIn: true, kind: '', email: '', plan: '' };
  let f = fakeGemini('in'), w = geminiWho(f);
  assert.deepStrictEqual(await w.geminiAnswer(2000), IN, 'asked, and waited for');
  assert.deepStrictEqual(await w.geminiAnswer(2000), IN, 'kept: handed back');
  assert.strictEqual(f.runs.length, 1, 'asked once');
  w.forget('gemini');
  assert.deepStrictEqual(await w.geminiAnswer(2000), IN);
  assert.strictEqual(f.runs.length, 2, 'forgotten (a sign-in from the board): asked afresh, and that answer is the one waited for');
  assert.strictEqual(await geminiWho(fakeGemini('in'), { geminiBin: () => null }).geminiAnswer(50), null, 'no Gemini here: nothing is started');
  // no answer in time: not known - never held longer than asked
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f = fakeGemini('silent'); w = geminiWho(f);
  let got = 'pending'; w.geminiAnswer(60).then((v) => { got = v; });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(30); await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(got, 'pending', 'still waiting inside the time given');
  t.mock.timers.tick(40); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(got, null, 'time up: not known');
  t.mock.timers.tick(require('../lib/whoami').GEMINI_ASK_MS + 10);   // (the ask itself gives up, and ends its program)
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.ok(f.runs[0].ended);
  // Waited for a long time (the look after a sign-in: no answer means the sign-in is not taken for done), Gemini is
  // given nearly all of that time to answer, not the usual one - a Gemini slow to open its first conversation gets in
  const ASK = require('../lib/whoami').GEMINI_ASK_MS;
  f = fakeGemini('silent'); w = geminiWho(f);
  got = 'pending'; w.geminiAnswer(ASK * 3).then((v) => { got = v; });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(ASK + 1000); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(f.runs[0].ended, false, 'past the usual time: still being asked');
  assert.strictEqual(got, 'pending');
  t.mock.timers.tick(ASK * 2 - 3000); for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.ok(f.runs[0].ended, 'given up a little before the wait is over');
  assert.strictEqual(got, null);
});

// Ended with what it started (review 2026-12-26: session/new starts Gemini's own MCP servers, and ending Gemini alone
// left them). Not Windows: started in a group of its own, ended as a group - only for a real spawn: a test's made-up
// pid is never ended by number (2026-12-11: real programs were killed that way). Windows: lib/endtree.js, as before.
// The real thing has not been run on a Mac.
test('not Windows: Gemini asked in a group of its own and ended as one - never by number for a made-up process', () => {
  const { killTree, grouped } = require('../lib/codexlogin');
  const { spawn: realSpawn } = require('child_process');
  const { noted } = require('../lib/endtree');
  assert.strictEqual(grouped(noted(realSpawn), 'darwin'), true);
  assert.strictEqual(grouped(noted(realSpawn), 'linux'), true);
  assert.strictEqual(grouped(noted(realSpawn), 'win32'), false, 'Windows ends the tree its own way');
  assert.strictEqual(grouped(noted(() => ({})), 'darwin'), false, 'a test\'s spawn: no group, so nothing is ended by number');
  const was = process.kill, sent = [];
  process.kill = (pid, sig) => { sent.push([pid, sig]); };
  try {
    const mk = (o) => Object.assign({ pid: 4242, exitCode: null, signalCode: null, n: 0, kill() { this.n++; } }, o);
    let p = mk({ _boardGroup: true }); killTree(p, undefined, 'darwin');
    assert.deepStrictEqual(sent, [[-4242, 'SIGKILL']], 'the whole group');
    assert.strictEqual(p.n, 1);
    sent.length = 0; p = mk({}); killTree(p, undefined, 'darwin');
    assert.deepStrictEqual(sent, [], 'not started in a group (a made-up process): itself only');
    assert.strictEqual(p.n, 1);
    p = mk({ _boardGroup: true, exitCode: 0 }); killTree(p, undefined, 'darwin');
    assert.deepStrictEqual(sent, [], 'left already: its number may be another program\'s by now');
    p = mk({ _boardGroup: true, pid: undefined }); killTree(p, undefined, 'linux');
    assert.deepStrictEqual(sent, []);
  } finally { process.kill = was; }
  // the fakes of this file are made-up processes: none is started detached or marked
  const f = fakeGemini('in'), w = geminiWho(f);
  w.gemini();
  return w.settle(2000).then(() => { assert.strictEqual(f.runs[0].opts.detached, undefined); });
});

// Copilot (2026-12-27): its headless server is asked auth.getStatus, in the framing its conversations use
// (lib/copilot.js). What the real one answered (GitHub Copilot CLI 1.0.129): signed in {isAuthenticated: true,
// authType: 'gh-cli', host, login, statusMessage}; signed out {isAuthenticated: false, statusMessage}; and it ends
// by itself once its input is closed. The names here are made up.
const CopilotCli = require('../lib/copilot');
function fakeCopilot(answer, o = {}) {
  const runs = [];
  const spawn = (file, args, opts) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.exitCode = null;
    const run = { file, args, opts, sent: [], ended: false, killed: false }; runs.push(run);
    p.kill = () => { run.killed = true; p.exitCode = 1; setImmediate(() => p.emit('exit', 1)); };
    p.stdin = {
      write: (b) => {
        for (const m of CopilotCli.parseFrame(b).messages) {
          run.sent.push(m.method);
          if (o.silent) continue;
          let out = CopilotCli.frame(o.error ? { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'no' } } : { jsonrpc: '2.0', id: m.id, result: answer });
          if (o.lower) out = Buffer.from(String(out).replace('Content-Length', 'content-length'), 'utf8');
          if (o.ahead) out = Buffer.concat([Buffer.from(o.ahead, 'utf8'), Buffer.isBuffer(out) ? out : Buffer.from(String(out), 'utf8')]);   // (what a CLI may print before its first frame)
          // (in pieces when asked: a message does not arrive whole)
          if (o.pieces) { setImmediate(() => { p.stdout.emit('data', out.slice(0, 9)); setImmediate(() => p.stdout.emit('data', out.slice(9))); }); }
          else setImmediate(() => p.stdout.emit('data', out));
        }
      },
      end: () => { run.ended = true; if (!o.stayAfterEnd) { p.exitCode = 0; setImmediate(() => p.emit('exit', 0)); } },
    };
    return p;
  };
  return { spawn, runs };
}
const copilotWho = (f, o = {}) => new WhoAmI(Object.assign({ claudeStatus: async () => null, copilotBin: () => 'copilot', copilotEnv: () => ({}), spawn: f.spawn }, o));
const GH = { isAuthenticated: true, authType: 'gh-cli', host: 'https://github.com', statusMessage: 'Signed in', login: 'octo-test' };

test('Copilot: whether it is signed in, from auth.getStatus - how and as whom; the server is ended by closing its input', async () => {
  const f = fakeCopilot(GH, { pieces: true });
  const w = copilotWho(f, { copilotBin: () => 'C:/bin/copilot.cmd', spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }) });
  assert.strictEqual(w.copilot(), null, 'not known on the first look');
  await w.settle(2000);
  assert.deepStrictEqual(w.copilot(), { loggedIn: true, kind: '沿用 gh 的登入', email: 'octo-test', plan: '' }, 'only what is shown: not the host, not the status sentence');
  assert.deepStrictEqual(f.runs[0].args, ['/c', 'C:/bin/copilot.cmd', '--headless', '--no-auto-update', '--stdio'], 'the server its conversations run on, started the way the board starts Copilot');
  assert.strictEqual(f.runs[0].opts.windowsVerbatimArguments, true);
  assert.deepStrictEqual(f.runs[0].sent, ['auth.getStatus'], 'nothing else is asked: no conversation is opened, no quota read');
  assert.strictEqual(f.runs[0].ended, true, 'input closed: the server ends by itself');
  assert.strictEqual(f.runs[0].killed, false, 'not killed');
  w.copilot(); assert.strictEqual(f.runs.length, 1, 'kept: not asked again within a few minutes');
});

test('Copilot: signed out, a way of signing in with no word for it, an error, an answer that is not one, no Copilot', async () => {
  let w = copilotWho(fakeCopilot({ isAuthenticated: false, statusMessage: 'Not signed in' }));
  w.copilot(); await w.settle(2000);
  assert.deepStrictEqual(w.copilot(), { loggedIn: false, kind: '', email: '', plan: '' });
  w = copilotWho(fakeCopilot({ isAuthenticated: true, authType: 'something-new', login: 'octo-test' }));
  w.copilot(); await w.settle(2000);
  assert.deepStrictEqual(w.copilot(), { loggedIn: true, kind: '', email: 'octo-test', plan: '' }, 'signed in all the same, with no word for how');
  w = copilotWho(fakeCopilot({ isAuthenticated: true, authType: 'user', login: 'octo-test' }));
  w.copilot(); await w.settle(2000);
  assert.strictEqual(w.copilot().kind, 'GitHub 帳號');
  w = copilotWho(fakeCopilot(null, { error: true }));
  w.copilot(); await w.settle(2000);
  assert.strictEqual(w.copilot(), null, 'an error: not known - never "signed out"');
  for (const odd of [{}, { isAuthenticated: 'yes' }, null, 'signed in']) {
    w = copilotWho(fakeCopilot(odd));
    w.copilot(); await w.settle(2000);
    assert.strictEqual(w.copilot(), null, 'not an answer to the question: not known (' + JSON.stringify(odd) + ')');
  }
  w = copilotWho(fakeCopilot(GH), { copilotBin: () => null, spawn: () => { throw new Error('not to be run'); } });
  assert.strictEqual(w.copilot(), null, 'no Copilot: nothing asked, nothing said');
  assert.strictEqual(w.copilotKept(), null);
  assert.strictEqual(await w.copilotAnswer(50), null);
});

test('Copilot on a model provider of the user\'s own (COPILOT_PROVIDER_BASE_URL): no GitHub sign-in to miss - usable, and said so', async () => {
  // (copilot help providers-env: "GitHub authentication isn't required"; auth.getStatus says false there all the same - measured)
  const f = fakeCopilot({ isAuthenticated: false, statusMessage: 'Not signed in' });
  let w = copilotWho(f, { copilotEnv: () => ({ COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9/v1', COPILOT_MODEL: 'm' }) });
  w.copilot(); await w.settle(2000);
  assert.deepStrictEqual(w.copilot(), { loggedIn: true, kind: '自訂供應商（不用登入）', email: '', plan: '' });
  assert.strictEqual(f.runs[0].opts.env.COPILOT_PROVIDER_BASE_URL, 'http://127.0.0.1:9/v1', 'asked in the environment the board\'s Copilot runs in');
  w = copilotWho(fakeCopilot({ isAuthenticated: false }), { copilotEnv: () => ({ COPILOT_PROVIDER_BASE_URL: '   ' }) });
  w.copilot(); await w.settle(2000);
  assert.strictEqual(w.copilot().loggedIn, false, 'set to nothing: not a provider');
  w = copilotWho(fakeCopilot(GH), { copilotEnv: () => ({ COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9/v1' }) });
  w.copilot(); await w.settle(2000);
  assert.strictEqual(w.copilot().kind, '沿用 gh 的登入', 'signed in as well: said as that');
});

test('Copilot that never answers: given up as not known, its input closed, killed only if still running after the grace', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeCopilot(GH, { silent: true, stayAfterEnd: true });
  const w = copilotWho(f);
  w.copilot();
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(15000);
  await Promise.resolve();
  assert.strictEqual(f.runs[0].ended, true);
  assert.strictEqual(f.runs[0].killed, false);
  t.mock.timers.tick(3000);
  assert.strictEqual(f.runs[0].killed, true);
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(w.copilot(), null);
});

test('Copilot: what was last heard without asking; and the answer being asked for, waited for at most so long (after a sign-in from the board)', async (t) => {
  const IN = { loggedIn: true, kind: '沿用 gh 的登入', email: 'octo-test', plan: '' };
  let f = fakeCopilot(GH), w = copilotWho(f);
  assert.strictEqual(w.copilotKept(), null);
  await new Promise((r) => setImmediate(r));   // (asking starts the CLI a moment later: waited for, so that it would be seen)
  assert.strictEqual(f.runs.length, 0, 'kept: never starts the CLI');
  assert.deepStrictEqual(await w.copilotAnswer(2000), IN, 'asked, and waited for');
  assert.deepStrictEqual(w.copilotKept(), IN);
  assert.deepStrictEqual(await w.copilotAnswer(2000), IN, 'kept: handed back');
  assert.strictEqual(f.runs.length, 1, 'asked once');
  w.forget('copilot');
  assert.deepStrictEqual(await w.copilotAnswer(2000), IN);
  assert.strictEqual(f.runs.length, 2, 'forgotten (a sign-in from the board, 重新檢查): asked afresh');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f = fakeCopilot(GH, { silent: true }); w = copilotWho(f);
  let got = 'pending'; w.copilotAnswer(60).then((v) => { got = v; });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(30); await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(got, 'pending', 'still waiting inside the time given');
  t.mock.timers.tick(40); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(got, null, 'time up: not known');
  t.mock.timers.tick(15000); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.ok(f.runs[0].ended, 'the ask itself gives up, and ends its program');
});

test('the board exiting ends a Copilot server still up from being asked, at once', async () => {
  const f = fakeCopilot(GH, { silent: true, stayAfterEnd: true });
  const w = copilotWho(f);
  w.copilot();
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual([w.live.size, f.runs[0].killed], [1, false]);
  w.stop();
  assert.strictEqual(f.runs[0].killed, true, 'killed now: process.exit follows');
  assert.strictEqual(w.live.size, 0);
});

test('Copilot: what it prints ahead of its first frame is not a broken frame (review 2026-12-27: a line and a blank one came to "not known")', async () => {
  for (const ahead of ['A newer Copilot CLI is out.\n\n', 'notice\r\n\r\n', 'one line\n']) {
    const f = fakeCopilot(GH, { ahead });
    const w = copilotWho(f);
    w.copilot(); await w.settle(2000);
    assert.deepStrictEqual(w.copilot(), { loggedIn: true, kind: '沿用 gh 的登入', email: 'octo-test', plan: '' }, JSON.stringify(ahead));
  }
  // (header names are not told apart by case - lib/copilot.js parseFrame)
  const f = fakeCopilot(GH, { ahead: 'x\n\n', lower: true });
  const w = copilotWho(f);
  w.copilot(); await w.settle(2000);
  assert.strictEqual(w.copilot().loggedIn, true);
});

test('Codex is asked in the environment handed in (server.js cliEnv: what its conversations start with), the board\'s own when none is', async () => {
  const f = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' });
  const w = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', codexEnv: () => ({ PATH: 'p', CODEX_HOME: 'C:/made-up/codex' }), spawn: f.spawn });
  w.codex(); await w.settle(2000);
  assert.deepStrictEqual(f.runs[0].opts.env, { PATH: 'p', CODEX_HOME: 'C:/made-up/codex' });
  const g = fakeCodex({ type: 'chatgpt', email: 'j@x.test', planType: 'plus' });
  const v = new WhoAmI({ claudeStatus: async () => null, codexBin: () => 'codex', spawn: g.spawn });
  v.codex(); await v.settle(2000);
  assert.ok(!('env' in g.runs[0].opts), 'no env named: the board\'s own');
});

test('the board asks each CLI, and signs it in, in what its conversations start with: the env of the personal Claude settings rides along (review 2026-12-27)', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const P = require('../lib/portability');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-clienv-'));
  try {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const base = { PATH: 'board-path', KEPT: '1' };
    assert.strictEqual(P.cliEnv(home, 'copilot', base), base, 'no settings env: the board\'s own, as it is');
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9/v1', PATH: 'claude-only' } }));
    const env = P.cliEnv(home, 'copilot', base);
    assert.deepStrictEqual(env, { PATH: 'board-path', KEPT: '1', COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9/v1' }, 'the settings env on top, PATH the board\'s own (as a conversation\'s - lib/chat.js)');
    assert.deepStrictEqual(base, { PATH: 'board-path', KEPT: '1' }, 'the board\'s own is not written to');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  // and server.js hands exactly that to every look and every sign-in (read off the source: a board that asks real CLIs is not started here)
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const piece of ["codexEnv: () => cliEnv('codex')", "copilotEnv: () => cliEnv('copilot')", "const env = cliEnv('gemini');", "spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => cliEnv('codex'),", "spawnPlan: (bin, args) => Codex.spawnPlan(bin, args), env: () => cliEnv('copilot'),", "return Portability.cliEnv(home, provider);"]) {
    assert.strictEqual(src.split(piece).length - 1, 1, 'server.js: ' + piece);
  }
});

// ── Antigravity (2026-12-27): `agy login --status` - how it ends and its one line are the answer ──
// a fake of that run: prints what it is given and ends with the code given (what agy 1.6.4 printed, the address made up)
const AGY_IN = 'Signed in as someone@example.com (Google OAuth).\n';
const AGY_OUT = 'Error: not signed in; run \'agy.exe login\' to sign in\n';
function fakeAgy(how = {}) {
  const runs = [];
  const spawn = (file, args, opts) => {
    if (how.throws) throw new Error('spawn agy ENOENT');
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.exitCode = null; p.stdin = null;
    const run = { file, args, opts, killed: false }; runs.push(run);
    p.kill = () => { run.killed = true; p.exitCode = 1; setImmediate(() => { p.emit('exit', null); p.emit('close', null); }); };
    if (!how.silent) setImmediate(() => {
      if (how.out) p.stdout.emit('data', Buffer.from(how.out));
      if (how.err) p.stderr.emit('data', Buffer.from(how.err));
      if (how.error) return p.emit('error', new Error('nope'));
      p.exitCode = how.code;
      p.emit('exit', how.code);
      if (!how.noClose) p.emit('close', how.code);
    });
    return p;
  };
  return { spawn, runs };
}
const agyWho = (f, o = {}) => new WhoAmI(Object.assign({ claudeStatus: async () => null, agyBin: () => 'C:/x/agy.exe', antigravityEnv: () => ({ PATH: 'p' }), antigravityCwd: () => 'C:/home', spawn: f.spawn }, o));

test('Antigravity: signed in with the address agy names, signed out, or not known - asked with `agy login --status`, in the environment handed in', async () => {
  let f = fakeAgy({ code: 0, out: AGY_IN }), w = agyWho(f);
  assert.strictEqual(w.antigravity(), null, 'not known on the first look');
  await w.settle(2000);
  assert.deepStrictEqual(w.antigravity(), { loggedIn: true, kind: '', email: 'someone@example.com', plan: '' });
  assert.strictEqual(f.runs.length, 1, 'kept: not asked again');
  assert.strictEqual(f.runs[0].file, 'C:/x/agy.exe');
  assert.deepStrictEqual(f.runs[0].args, ['login', '--status']);
  assert.deepStrictEqual([f.runs[0].opts.env, f.runs[0].opts.cwd, f.runs[0].opts.windowsHide], [{ PATH: 'p' }, 'C:/home', true]);
  assert.deepStrictEqual(f.runs[0].opts.stdio, ['ignore', 'pipe', 'pipe'], 'it is given nothing to read');
  assert.strictEqual(f.runs[0].killed, false, 'it ended by itself: nothing to stop');
  assert.strictEqual(w.live.size, 0);
  // signed out: its line comes on either output
  for (const how of [{ code: 1, err: AGY_OUT }, { code: 1, out: AGY_OUT }]) {
    f = fakeAgy(how); w = agyWho(f); w.antigravity(); await w.settle(2000);
    assert.deepStrictEqual(w.antigravity(), { loggedIn: false, kind: '', email: '', plan: '' }, JSON.stringify(how));
  }
  // not known - never read as signed out: another ending, an ending 1 that does not say so, it did not start, no agy
  for (const how of [{ code: 2, err: 'Error: network unreachable\n' }, { code: 1, err: 'Error: something else\n' }, { code: 1 }, { error: true }, { throws: true }]) {
    f = fakeAgy(how); w = agyWho(f); w.antigravity(); await w.settle(2000);
    assert.strictEqual(w.antigravity(), null, JSON.stringify(how));
  }
  f = fakeAgy({ code: 0, out: AGY_IN }); w = agyWho(f, { agyBin: () => '' });
  assert.deepStrictEqual([w.antigravity(), w.antigravityKept(), await w.antigravityAnswer(50), f.runs.length], [null, null, null, 0], 'not installed: nothing is started');
  // signed in with no address on its line: signed in all the same, as nobody
  f = fakeAgy({ code: 0, out: 'ok\n' }); w = agyWho(f); w.antigravity(); await w.settle(2000);
  assert.deepStrictEqual(w.antigravity(), { loggedIn: true, kind: '', email: '', plan: '' });
  // its output never closes after it has ended: read as it stands a moment later, not left unanswered
  f = fakeAgy({ code: 0, out: AGY_IN, noClose: true }); w = agyWho(f);
  assert.deepStrictEqual(await w.antigravityAnswer(5000), { loggedIn: true, kind: '', email: 'someone@example.com', plan: '' });
  // run the way the board runs a CLI (spawnPlan)
  f = fakeAgy({ code: 0, out: AGY_IN }); w = agyWho(f, { agyBin: () => 'C:/bin/agy.cmd', spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }) });
  await w.antigravityAnswer(2000);
  assert.deepStrictEqual([f.runs[0].file, f.runs[0].args, f.runs[0].opts.windowsVerbatimArguments], ['cmd.exe', ['/c', 'C:/bin/agy.cmd', 'login', '--status'], true]);
});

test('Antigravity: what was last heard without asking; the answer being asked for, waited for at most so long; forgotten, asked afresh', async (t) => {
  const IN = { loggedIn: true, kind: '', email: 'someone@example.com', plan: '' };
  let f = fakeAgy({ code: 0, out: AGY_IN }), w = agyWho(f);
  assert.strictEqual(w.antigravityKept(), null);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(f.runs.length, 0, 'kept: never starts the CLI');
  assert.deepStrictEqual(await w.antigravityAnswer(2000), IN, 'asked, and waited for');
  assert.deepStrictEqual(w.antigravityKept(), IN);
  assert.deepStrictEqual(await w.antigravityAnswer(2000), IN, 'kept: handed back');
  assert.strictEqual(f.runs.length, 1, 'asked once');
  w.forget('antigravity');
  assert.strictEqual(w.antigravityKept(), null, 'forgotten');
  assert.deepStrictEqual(await w.antigravityAnswer(2000), IN);
  assert.strictEqual(f.runs.length, 2, 'forgotten (a sign-in from the board, 重新檢查): asked afresh');
  // older than a few minutes: asked again in the background, the old answer shown meanwhile
  let now = 1000; f = fakeAgy({ code: 0, out: AGY_IN }); w = agyWho(f, { now: () => now });
  await w.antigravityAnswer(2000);
  now += TTL_MS + 1;
  assert.deepStrictEqual(w.antigravity(), IN);
  await w.settle(2000);
  assert.strictEqual(f.runs.length, 2);
  // no answer: the wait ends at its time with "not known"; the ask itself gives up after its own and the program is ended
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f = fakeAgy({ silent: true }); w = agyWho(f);
  let got = 'pending'; w.antigravityAnswer(60).then((v) => { got = v; });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(30); await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(got, 'pending', 'still waiting inside the time given');
  t.mock.timers.tick(40); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(got, null, 'time up: not known');
  assert.deepStrictEqual([w.live.size, f.runs[0].killed], [1, false], 'still being asked');
  t.mock.timers.tick(15000); for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(f.runs[0].killed, false, 'given up: left a grace to go by itself');
  t.mock.timers.tick(3000);
  assert.strictEqual(f.runs[0].killed, true, 'still there after the grace: stopped');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.strictEqual(w.antigravity(), null, 'no ending: not known, not signed out');
});

test('the board exiting ends an `agy login --status` still running, at once', async () => {
  const f = fakeAgy({ silent: true });
  const w = agyWho(f);
  w.antigravity();
  await Promise.resolve(); await Promise.resolve();
  assert.deepStrictEqual([w.live.size, f.runs[0].killed], [1, false]);
  w.stop();
  assert.strictEqual(f.runs[0].killed, true, 'killed now: process.exit follows');
  assert.strictEqual(w.live.size, 0);
});
