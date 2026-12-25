'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/acctlogin.test.js
// Signing a Claude account in from the board (lib/acctlogin.js, 2026-12-13): add + sign in in one step,
// no terminal. A fake `claude` stands in for `claude auth login` / `claude auth status --json`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Accounts } = require('../lib/accounts');
const { AccountLogin, planWord } = require('../lib/acctlogin');

function setup() {
  const home = tmpDir('session-board-acctlogin-'), data = path.join(home, '.claude', 'session-board');
  fs.mkdirSync(path.join(home, '.claude', 'projects', 'p1'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'projects', 'p1', 'talk.jsonl'), '{"keep":"me"}\n');
  fs.mkdirSync(path.join(home, '.claude', 'skills', 's1'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'skills', 's1', 'SKILL.md'), '# mine');
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{"a":1}');
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# mine');
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data });
  return { home, data, acc };
}
// everything in the default account a careless remove could take with it, as it stands
const sharedIntact = (home) => {
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'projects', 'p1', 'talk.jsonl'), 'utf8'), '{"keep":"me"}\n', 'the transcripts are untouched');
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'skills', 's1', 'SKILL.md'), 'utf8'), '# mine', 'the skills are untouched');
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'), '{"a":1}');
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# mine');
};

// A fake claude: `auth login` waits until the test ends it (login.finish(code, text)); `auth status`
// answers from statusOf(CLAUDE_CONFIG_DIR or '' for the default).
function fakeClaude(statusOf) {
  const calls = [], logins = [];
  const spawn = (bin, args, opts) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    const call = { bin, args, env: opts.env, input: '' };
    calls.push(call);
    p.stdin = { write: (s) => { call.input += s; }, end: () => {} };
    p.kill = () => { p.killed = true; setImmediate(() => p.emit('exit', null)); };
    if (args[1] === 'login') {
      logins.push({ p, call, finish: (code, text) => { if (text) p.stderr.emit('data', text); p.emit('exit', code); } });
      setImmediate(() => p.stdout.emit('data', "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?abc123\nPaste code here if prompted > "));
    } else {
      const st = statusOf(opts.env.CLAUDE_CONFIG_DIR || '');
      setImmediate(() => { p.stdout.emit('data', JSON.stringify(st)); p.emit('exit', 0); p.emit('close', 0); });
    }
    return p;
  };
  return { spawn, calls, logins };
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await tick(); } throw new Error('timed out'); };

test('the plan words: Max with its tier, others by their name', () => {
  assert.strictEqual(planWord('max', 'max_20x'), 'Max 20x');
  assert.strictEqual(planWord('max', 'max_5x'), 'Max 5x');
  assert.strictEqual(planWord('pro', ''), 'Pro');
  assert.strictEqual(planWord('', ''), '');
});

test('a new account: signed in from the board, it joins the queue with its email and plan - nothing typed', async () => {
  const { acc } = setup();
  const def = { loggedIn: true, email: 'me@home.test', subscriptionType: 'max', planTier: 'max_20x' };
  const work = { loggedIn: true, email: 'work@corp.test', subscriptionType: 'max', planTier: 'max_5x' };
  const f = fakeClaude((dir) => dir ? work : def);
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({ PATH: 'x', CLAUDE_CONFIG_DIR: '/somewhere/else' }), defaultEnv: () => ({ PATH: 'x' }) });
  const r = L.start({});
  assert.strictEqual(r.ok, true);
  const job = r.job;
  assert.strictEqual(job.isNew, true);
  assert.strictEqual(acc.queue().length, 1, 'not an account until the sign-in ends well');
  const dir = acc.profileDir(job.accountId);
  assert.ok(fs.existsSync(path.join(dir, 'projects', 'p1', 'talk.jsonl')), 'the profile shares the transcripts from the start');
  assert.deepStrictEqual(f.calls[0].args, ['auth', 'login']);
  assert.strictEqual(f.calls[0].env.CLAUDE_CONFIG_DIR, dir, 'the sign-in runs in the new profile, not wherever the board was');
  await until(() => L.view(job.id).url);
  assert.strictEqual(L.view(job.id).url, 'https://claude.ai/oauth/authorize?abc123', 'the address for another device');
  assert.strictEqual(L.view(job.id).opened, true);
  assert.strictEqual(L.start({}).job.id, job.id, 'one sign-in at a time: a second start gives the same one back');
  f.logins[0].finish(0);
  await until(() => L.view(job.id).state === 'done');
  const v = L.view(job.id);
  assert.deepStrictEqual(v.account, { id: job.accountId, name: 'work@corp.test', plan: 'Max 5x' });
  const a = acc.queue().find((x) => x.id === job.accountId);
  assert.strictEqual(a.email, 'work@corp.test');
  assert.strictEqual(acc.items().slice(-1)[0].id, 'claude:' + job.accountId, 'at the end of the relay queue');
  const statusCalls = f.calls.filter((c) => c.args[1] === 'status');
  assert.strictEqual(statusCalls[0].env.CLAUDE_CONFIG_DIR, dir, 'who signed in is asked in the same profile');
  assert.strictEqual(statusCalls[1].env.CLAUDE_CONFIG_DIR, undefined, 'the default account is asked in the env the board started with');
  assert.ok(fs.existsSync(dir), 'the profile stays');
  // the account is kept across a restart of the board
  const again = new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir });
  assert.strictEqual(again.queue().find((x) => x.id === job.accountId).email, 'work@corp.test');
});

test('a sign-in that fails: said in Claude Code\'s own words, no account, the folder gone, the shared files untouched', async () => {
  const { acc, home } = setup();
  const f = fakeClaude(() => ({ loggedIn: false }));
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}) });
  const job = L.start({}).job, dir = acc.profileDir(job.accountId);
  await tick();
  f.logins[0].finish(1, "Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt.\n");
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /^沒登入成功：Couldn't log in: That code wasn't accepted/);
  assert.strictEqual(acc.queue().length, 1);
  assert.strictEqual(fs.existsSync(dir), false, 'nothing half-made left behind');
  sharedIntact(home);
});

test('cancelled: the sign-in is stopped, no account, the folder gone, the shared files untouched', async () => {
  const { acc, home } = setup();
  const f = fakeClaude(() => ({ loggedIn: false }));
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}) });
  const job = L.start({}).job, dir = acc.profileDir(job.accountId);
  await tick();
  assert.strictEqual(L.cancel(job.id).job.state, 'cancelled');
  assert.strictEqual(f.logins[0].p.killed, true);
  assert.strictEqual(fs.existsSync(dir), false);
  assert.strictEqual(acc.queue().length, 1);
  sharedIntact(home);
  await tick();
  assert.strictEqual(L.view(job.id).state, 'cancelled', 'the exit after the kill does not turn it into a failure');
});

test('the same account twice is refused: the default account, or one already in the queue', async () => {
  const { acc, home } = setup();
  let who = 'me@home.test';
  const f = fakeClaude((dir) => dir ? { loggedIn: true, email: who, subscriptionType: 'pro' } : { loggedIn: true, email: 'ME@home.test' });
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}), defaultEnv: () => ({}) });
  let job = L.start({}).job;
  await tick(); f.logins[0].finish(0);
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /就是預設帳號/);
  assert.strictEqual(fs.existsSync(acc.profileDir(job.accountId)), false);
  who = 'other@x.test';
  job = L.start({}).job;
  await tick(); f.logins[1].finish(0);
  await until(() => L.view(job.id).state === 'done');
  job = L.start({}).job;
  await tick(); f.logins[2].finish(0);
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /「other@x\.test」已經在佇列裡了/);
  assert.strictEqual(acc.queue().length, 2);
  sharedIntact(home);
});

test('the code from the sign-in page (typed on the phone) goes straight to the sign-in; a line break is refused', async () => {
  const { acc } = setup();
  const f = fakeClaude(() => ({ loggedIn: false }));
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}) });
  const job = L.start({}).job;
  await tick();
  assert.strictEqual(L.code(job.id, '  abc#def  ').ok, true);
  assert.strictEqual(f.logins[0].call.input, 'abc#def\n');
  assert.strictEqual(L.code(job.id, 'a\nb').ok, false);
  assert.strictEqual(L.code(job.id, '').ok, false);
  assert.strictEqual(L.code('nope', 'x').ok, false);
  L.cancel(job.id);
  assert.strictEqual(L.code(job.id, 'x').ok, false, 'not after it ended');
});

test('an account added before, not signed in: signed in again in its own folder, which is never removed', async () => {
  const { acc } = setup();
  const old = acc.add('公司', '').account;
  const dir = acc.profileDir(old.id);
  const f = fakeClaude((d) => d ? { loggedIn: true, email: 'work@corp.test', subscriptionType: 'team' } : { loggedIn: true, email: 'me@home.test' });
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}) });
  let job = L.start({ accountId: old.id }).job;
  assert.strictEqual(job.isNew, false);
  assert.strictEqual(f.calls[0].env.CLAUDE_CONFIG_DIR, dir);
  await tick(); f.logins[0].finish(1, 'Error: denied\n');
  await until(() => L.view(job.id).state === 'failed');
  assert.ok(fs.existsSync(dir), 'an account\'s own folder stays when its sign-in fails');
  job = L.start({ accountId: old.id }).job;
  await tick(); f.logins[1].finish(0);
  await until(() => L.view(job.id).state === 'done');
  const a = acc.queue().find((x) => x.id === old.id);
  assert.strictEqual(a.name, '公司', 'the name you gave is kept');
  assert.strictEqual(a.plan, 'Team');
  assert.strictEqual(a.email, 'work@corp.test');
  assert.strictEqual(acc.queue().length, 2);
  assert.strictEqual(L.start({ accountId: 'default' }).ok, false, 'not the default account');
  assert.strictEqual(L.start({ accountId: 'nope' }).ok, false);
});

test('no claude on this computer: said, and nothing left behind', async () => {
  const { acc } = setup();
  const spawn = () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { write() {}, end() {} }; p.kill = () => {}; setImmediate(() => p.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }))); return p; };
  const L = new AccountLogin({ accounts: acc, spawn, env: () => ({}) });
  const job = L.start({}).job;
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /找不到 claude 指令/);
  assert.strictEqual(fs.existsSync(acc.profileDir(job.accountId)), false);
});

test('discard removes only a folder put aside in this run, never an account\'s', () => {
  const { acc, home } = setup();
  const a = acc.add('公司', '').account;
  assert.strictEqual(acc.discard(a.id), false);
  assert.ok(fs.existsSync(acc.profileDir(a.id)));
  const r = acc.reserve();
  assert.strictEqual(acc.discard(r.id), true);
  assert.strictEqual(fs.existsSync(r.dir), false);
  assert.strictEqual(acc.adopt(r.id, 'x', '', 'x@y').ok, false, 'a discarded one cannot be adopted');
  sharedIntact(home);
});

test('an account signed in from the board has the MCP servers at once, and its later edits sync (2026-12-15)', () => {
  const { acc, home } = setup();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx' } } }));
  const r = acc.reserve();
  // what the sign-in itself leaves in the folder is kept
  fs.writeFileSync(path.join(r.dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'new-one' } }));
  assert.strictEqual(acc.adopt(r.id, 'new@example.com', 'Max 5x', 'new@example.com').ok, true);
  const j = JSON.parse(fs.readFileSync(path.join(r.dir, '.claude.json'), 'utf8'));
  assert.ok(j.mcpServers && j.mcpServers.playwright, 'there before any switch or restart');
  assert.strictEqual(j.oauthAccount.accountUuid, 'new-one', 'the sign-in section is untouched');
  // a change in the default account reaches it, linked or copied
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{"a":2}');
  const rep = acc.syncShared();
  assert.ok(!rep.some((x) => x.how === 'conflict'), 'no conflict on a fresh account');
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'settings.json'), 'utf8'), '{"a":2}');
});

// Windows, where npm installs claude as a .cmd: started through cmd.exe, really run here (review 2026-12-15)
test('claude as a .cmd in a folder with a space: the sign-in and who signed in both work', { skip: process.platform !== 'win32' && 'a .cmd is Windows only' }, async () => {
  const Codex = require('../lib/codex');
  const { acc, home } = setup();
  const dir = path.join(home, 'npm bin'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'fake.js'), "const a = process.argv.slice(2);\nif (a[1] === 'status') console.log(JSON.stringify(process.env.CLAUDE_CONFIG_DIR ? { loggedIn: true, email: 'new@x.test', subscriptionType: 'max', planTier: 'max_5x' } : { loggedIn: false }));\nelse console.log('visit:\\nhttps://claude.ai/oauth/authorize?x');\n");
  const bin = path.join(dir, 'claude.cmd');
  fs.writeFileSync(bin, '@echo off\r\n"' + process.execPath + '" "%~dp0fake.js" %*\r\n');
  const L = new AccountLogin({ accounts: acc, bin, plan: (b, args) => Codex.spawnPlan(b, args), env: () => process.env });
  const id = L.start({}).job.id;
  for (let i = 0; i < 500 && ['waiting', 'checking'].includes(L.view(id).state); i++) await tick();
  const j = L.view(id);
  assert.strictEqual(j.state, 'done', j.error);
  assert.deepStrictEqual([j.account.name, j.account.plan], ['new@x.test', 'Max 5x']);
  assert.ok(j.url.startsWith('https://claude.ai/'));
});

test('an account added from a terminal (no email kept) is not added twice, and a sign-in again as another account is said (2026-12-15)', async () => {
  const { acc } = setup();
  const old = acc.add('公司', '').account, mine = acc.profileDir(old.id);
  const who = { [mine]: 'work@corp.test' }; let next = 'work@corp.test';
  const f = fakeClaude((d) => ({ loggedIn: true, email: !d ? 'me@home.test' : who[d] || next, subscriptionType: 'pro' }));
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}), defaultEnv: () => ({}) });
  let job = L.start({}).job; await tick(); f.logins[0].finish(0);
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /已經在佇列裡了（公司）/);
  who[mine] = 'ME@home.test';
  job = L.start({ accountId: old.id }).job;
  assert.strictEqual(L.start({}).ok, false, 'another one asked for meanwhile is not handed this one');
  await tick(); f.logins[1].finish(0);
  await until(() => L.view(job.id).state === 'failed');
  assert.match(L.view(job.id).error, /跟預設帳號是同一個/);
  // the folder now holds the default account's sign-in: never relayed to or switched to, also after a restart
  const item = (A) => A.queueView().find((x) => x.accountId === old.id);
  fs.writeFileSync(path.join(mine, '.credentials.json'), '{}');
  for (const A of [acc, new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir })]) {
    assert.strictEqual(item(A).usable, false); assert.match(item(A).status, /跟「預設帳號」同一個帳號/);
    assert.strictEqual(A.nextItem(), null);
    assert.strictEqual(A.switchItem(item(A).id).ok, false);
  }
  who[mine] = 'work@corp.test';
  job = L.start({ accountId: old.id }).job; await tick(); f.logins[2].finish(0);
  await until(() => L.view(job.id).state === 'done');
  assert.strictEqual(item(acc).usable, true, 'signed in as its own account: back in the relay');
  assert.strictEqual(acc.nextItem().accountId, old.id);
  assert.ok(fs.existsSync(mine), 'its folder stays');
});

test('a folder left by a board that stopped half-way is cleared by the next; one of a running board, an account, or one without the mark is not (2026-12-15)', () => {
  const { acc, home, data } = setup();
  const open = () => new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data });
  const left = acc.reserve(), running = acc.reserve(), real = acc.reserve(), plain = acc.reserve();
  assert.strictEqual(acc.adopt(real.id, 'a', '', 'a@x.test').ok, true);
  const gone = require('child_process').spawnSync(process.execPath, ['-e', '0']).pid;
  fs.writeFileSync(path.join(left.dir, '.signing-in'), String(gone));
  fs.writeFileSync(path.join(running.dir, '.signing-in'), String(process.ppid));
  fs.unlinkSync(path.join(plain.dir, '.signing-in'));
  open();
  assert.deepStrictEqual([left, running, real, plain].map((r) => fs.existsSync(r.dir)), [false, true, true, true]);
  sharedIntact(home);
});

test('cancelled while checking who signed in: the duplicate is still marked, a new account is not adopted (2026-12-15)', async () => {
  const { acc } = setup();
  const old = acc.add('公司', '').account;
  const f = fakeClaude((d) => d ? { loggedIn: true, email: 'me@home.test', subscriptionType: 'pro' } : { loggedIn: true, email: 'me@home.test' });
  const L = new AccountLogin({ accounts: acc, spawn: f.spawn, env: () => ({}), defaultEnv: () => ({}) });
  let job = L.start({ accountId: old.id }).job;
  await tick(); f.logins[0].finish(0);   // sign-in done, checking who it was
  assert.strictEqual(L.cancel(job.id).job.state, 'cancelled');
  await until(() => acc.queue().find((x) => x.id === old.id).sameAs === '預設帳號');
  assert.strictEqual(L.view(job.id).state, 'cancelled', 'the end stays the cancel');
  // a new account cancelled at the same moment: not adopted, folder gone
  job = L.start({}).job;
  const dir = acc.profileDir(job.accountId);
  await tick(); f.logins[1].finish(0);
  L.cancel(job.id);
  await tick(); await tick();
  assert.strictEqual(acc.queue().length, 2, 'not adopted');
  assert.strictEqual(fs.existsSync(dir), false, 'no folder left behind');
});

// (review 2026-12-25: gathered to be ended in one go, the folder went first, with the sign-in still writing there)
test('the board closing: the folder put aside goes once the sign-in has ended, also when something else fails meanwhile', () => {
  const { together } = require('../lib/endtree');
  for (const fails of [false, true]) {
    const { acc, home } = setup(), f = fakeClaude(() => ({ loggedIn: false }));
    const L = new AccountLogin({ accounts: acc, spawn: (...a) => Object.assign(f.spawn(...a), { pid: 4242, exitCode: null }), platform: 'win32', plan: (bin, args) => ({ file: bin, args, opts: { windowsVerbatimArguments: true } }), env: () => ({}) });
    const { job } = L.start({}), dir = L.jobs.get(job.id).dir, ended = [];
    const close = () => together(() => { L.cancel(job.id, true); if (fails) throw new Error('no'); }, () => { ended.push(fs.existsSync(dir)); return { status: 0 }; });
    if (fails) assert.throws(close, /no/); else close();
    assert.deepStrictEqual(ended, [true], 'still there as it is ended'); assert.ok(!fs.existsSync(dir), 'gone after'); sharedIntact(home);
  }
});
