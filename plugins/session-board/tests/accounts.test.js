'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/accounts.test.js
// The account queue (lib/accounts.js, lib/relay.js, chat.js lazy switch), 2026-12-10.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const { Accounts, acctKeyOf } = require('../lib/accounts');
const Relay = require('../lib/relay');
const { Channels } = require('../lib/chat');
const { fileFor } = require('../lib/quota');

const made = [];
const tmp = () => { const d = tmpDir('session-board-accounts-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

const quota = (pct, resetsAt = 2000000000000) => pct === null
  ? { fiveHour: null, sevenDay: null, seenAt: 0, from: '' }
  : { fiveHour: { pct, resetsAt }, sevenDay: null, seenAt: 1, from: 'asked' };

function setup(quotas = {}) {
  const home = tmp(), data = path.join(home, '.claude', 'session-board');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}');
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# mine');
  const acc = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: home, dataDir: data,
    quotaOf: (a) => quotas[a.id] || quota(null),
  });
  return { home, data, acc, quotas };
}
const signIn = (acc, id) => fs.writeFileSync(path.join(acc.profileDir(id), '.credentials.json'), '{}');

test('a profile is made with the shared parts linked and the sign-in left alone', () => {
  const { acc } = setup();
  const r = acc.add('公司', 'Max');
  assert.strictEqual(r.ok, true);
  const dir = acc.profileDir(r.account.id);
  assert.ok(fs.lstatSync(path.join(dir, 'projects')).isSymbolicLink(), 'projects shared, so a conversation resumes under another account');
  assert.ok(fs.lstatSync(path.join(dir, 'settings.json')).isSymbolicLink() || fs.existsSync(path.join(dir, 'settings.json')));
  assert.strictEqual(fs.existsSync(path.join(dir, '.credentials.json')), false, 'no credentials are made or copied');
  assert.strictEqual(fs.existsSync(path.join(dir, '.claude.json')), false);
  assert.match(r.loginCmd, /CLAUDE_CONFIG_DIR/);
  assert.strictEqual(acc.signedIn(r.account.id), false);
  signIn(acc, r.account.id);
  assert.strictEqual(acc.signedIn(r.account.id), true);
  assert.deepStrictEqual(acc.envFor('default'), { id: 'default', configDir: '' }, 'the default account runs with no env, as before');
  assert.strictEqual(acc.envFor(r.account.id).configDir, dir);
});

test('the relay reminder only comes when another account can take over', () => {
  const { acc, quotas } = setup({ default: quota(99) });
  assert.strictEqual(acc.relayDue(), null, 'no second account: no reminder at all');
  const b = acc.add('公司', 'Max').account;
  assert.strictEqual(acc.relayDue(), null, 'not signed in yet: still no reminder');
  signIn(acc, b.id);
  quotas[b.id] = quota(100);
  assert.strictEqual(acc.relayDue(), null, 'the next one is used up too: no reminder');
  quotas[b.id] = quota(20);
  const due = acc.relayDue();
  assert.strictEqual(due.from.pct, 99);
  assert.strictEqual(due.to.id, b.id);
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed: this window is not asked again');
  quotas.default = quota(99, 2000003600000);
  assert.ok(acc.relayDue(), 'a new window asks again');
  quotas.default = quota(90, 2000007200000);
  assert.strictEqual(acc.relayDue(), null, 'under the 98% threshold');
  assert.strictEqual(acc.setThreshold(90).ok, true);
  assert.ok(acc.relayDue(), 'the threshold is the user\'s to set');
});

test('switching is recorded, and an unsigned account cannot be switched to', () => {
  const { acc } = setup();
  const b = acc.add('公司', '').account;
  assert.strictEqual(acc.switchTo(b.id).ok, false);
  signIn(acc, b.id);
  assert.strictEqual(acc.switchTo(b.id, 'relay').ok, true);
  assert.strictEqual(acc.state.current, b.id);
  assert.strictEqual(acc.state.switches.length, 1);
  assert.strictEqual(acc.remove(b.id).ok, false, 'the current account stays');
  assert.strictEqual(acc.switchTo('default').ok, true);
  assert.strictEqual(acc.remove(b.id).ok, true);
  assert.ok(fs.existsSync(acc.profileDir(b.id)), 'the profile folder is left on disk');
});

test('acctKey: the stamp cc-statusline puts on usage records, matched from the profile dir (2026-12-10)', () => {
  const { acc, home } = setup();
  const b = acc.add('公司', 'Max').account;
  const v = acc.view();
  // the default account is hashed from ~/.claude, the others from their profile dir - as cc-statusline
  // hashes path.resolve() of the CLAUDE_CONFIG_DIR it was given
  const stamp = (dir) => crypto.createHash('md5').update(path.resolve(dir)).digest('base64').slice(0, 12);
  assert.strictEqual(v[0].acctKey, stamp(path.join(home, '.claude')));
  assert.strictEqual(v[1].acctKey, stamp(acc.profileDir(b.id)));
  assert.notStrictEqual(v[0].acctKey, v[1].acctKey);
  assert.strictEqual(v[1].acctKey.length, 12);
  // the same dir written another way - a trailing slash, a detour through .. - is the same key, because
  // both sides resolve before hashing; the case of the path is not folded (cc-statusline does not fold it)
  assert.strictEqual(acctKeyOf(acc.profileDir(b.id) + path.sep), v[1].acctKey);
  assert.strictEqual(acctKeyOf(path.join(acc.profileDir(b.id), '..', b.id)), v[1].acctKey);
  assert.strictEqual(acctKeyOf(acc.envFor(b.id).configDir), v[1].acctKey, 'the env the board hands a conversation stamps its records with this account');
});

test('quota figures are read per profile', () => {
  assert.match(fileFor(''), /account-limits\.json$/);
  assert.strictEqual(fileFor('/x/profile'), path.join('/x/profile', 'cc-statusline', 'state', 'account-limits.json'));
});

function fakeSpawn(log) {
  return (bin, args, opts) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.stdin = Object.assign(new EventEmitter(), { written: [], write(s) { this.written.push(JSON.parse(s)); return true; }, end() { p.emit('exit', 0); } });
    p.kill = () => { p.killed = true; p.emit('exit', null); };
    p.out = (o) => p.stdout.emit('data', JSON.stringify(o) + '\n');
    log.push({ bin, args, opts, p });
    return p;
  };
}

test('lazy switch: an idle conversation restarts under the new account on its next message, a busy one after its turn', () => {
  const d = tmp(), log = [];
  let acct = { id: 'default', configDir: '' };
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fakeSpawn(log), transcriptOf: () => 'x', accountEnv: () => acct });
  const c = ch.create(d);
  ch.send(c.sessionId, '第一句', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].opts.env.CLAUDE_CONFIG_DIR, undefined, 'default account: no env');
  log[0].p.out({ type: 'result', subtype: 'success', result: '好', session_id: c.sessionId });
  acct = { id: 'work', configDir: '/profiles/work' };
  ch.send(c.sessionId, '第二句', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 2, 'idle under the old account: restarted before the message');
  assert.strictEqual(log[1].opts.env.CLAUDE_CONFIG_DIR, '/profiles/work');
  assert.ok(log[1].args.includes('--resume'), 'the same session resumed');
  // busy under work, switched back: the message goes to the running turn, the restart waits for its end
  acct = { id: 'default', configDir: '' };
  ch.send(c.sessionId, '第三句', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 2, 'busy: not interrupted');
  log[1].p.out({ type: 'result', subtype: 'success', result: '好', session_id: c.sessionId });
  ch.send(c.sessionId, '第四句', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 3, 'the next message starts under the account now current');
  assert.strictEqual(log[2].opts.env.CLAUDE_CONFIG_DIR, undefined);
  ch.timer && clearInterval(ch.timer);
});

test('compactLive: largest first, small skipped, terminal listed, a failure does not stop the rest', async () => {
  const sent = [];
  const mk = (sid, title, busy) => ({ sessionId: sid, title, proc: {}, pending: new Map() });
  const chans = [mk('a', '大對話'), mk('b', '小對話'), mk('c', '中對話')];
  const channels = {
    list: () => chans,
    get: (sid) => chans.find((c) => c.sessionId === sid),
    status: (c) => (sent.includes(c.sessionId) ? 'idle' : 'idle'),
    send: (sid, text) => { sent.push(sid); assert.strictEqual(text, '/compact'); return sid === 'c' ? { ok: false, error: '送不出去' } : { ok: true }; },
  };
  const r = await Relay.compactLive({
    channels,
    contextOf: (sid) => ({ a: 400000, b: 10000, c: 100000 })[sid],
    terminalLive: () => [{ sessionId: 't', title: '終端機的' }],
  }, { pollMs: 1, waitMs: 1000 });
  assert.deepStrictEqual(sent, ['a', 'c'], 'largest first; the small one is not compacted');
  assert.deepStrictEqual(r.compacted.map((x) => x.sid), ['a']);
  assert.deepStrictEqual(r.skippedSmall.map((x) => x.sid), ['b']);
  assert.deepStrictEqual(r.failed.map((x) => x.sid), ['c']);
  assert.deepStrictEqual(r.terminal.map((x) => x.sessionId), ['t'], 'terminal sessions are said, not passed over');
});

test('relayNotice: once per relay, persisted, closed when it is another relay (92dbe92, kept 2026-12-11)', () => {
  const { home, data, acc } = setup();
  assert.deepStrictEqual(acc.relayNotice('a:1>b'), { close: false, open: true });
  assert.deepStrictEqual(acc.relayNotice('a:1>b'), { close: false, open: false }, 'the same relay is not opened twice');
  assert.deepStrictEqual(acc.relayNotice(''), { close: true, open: false }, 'no relay due: the open notice is another one, closed');
  assert.deepStrictEqual(acc.relayNotice('a:1>b'), { close: false, open: false }, 'closed by hand / gone and back: still not reopened');
  const again = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, quotaOf: () => quota(null) });
  assert.deepStrictEqual(again.relayNotice('a:1>b'), { close: false, open: false }, 'and it survives a restart');
  assert.deepStrictEqual(again.relayNotice('b:2>c'), { close: false, open: true }, 'a different relay opens');
});

test('onSwitch is told the Claude account now in use; plan labels say they do not switch credentials (2026-12-11)', () => {
  const { home, data } = setup();
  const seen = [];
  const acc = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: home, dataDir: data, quotaOf: () => quota(null),
    codexInstalled: () => true, copilotInstalled: () => true, onSwitch: (e) => seen.push(e),
  });
  const b = acc.add('公司', 'Max').account; signIn(acc, b.id);
  assert.strictEqual(acc.switchTo(b.id, 'manual').ok, true);
  assert.deepStrictEqual(seen[seen.length - 1], { id: b.id, configDir: acc.profileDir(b.id) }, 'the board env follows the account');
  assert.strictEqual(acc.switchItem('codex:plus', 'manual').ok, false, 'not in the queue yet');
  acc.setQueue([{ provider: 'claude', accountId: b.id }, { provider: 'codex', accountId: 'plus' }, { provider: 'codex', accountId: 'api-key' }]);
  const view = acc.queueView();
  const plus = view.find((i) => i.id === 'codex:plus'), api = view.find((i) => i.id === 'codex:api-key');
  assert.deepStrictEqual([plus.credentialSwitch, plus.planLabelOnly], [false, true], 'Plus is a label, not a sign-in');
  assert.deepStrictEqual([api.credentialSwitch, api.planLabelOnly], [false, true], 'API key likewise: relaying there does not change credentials');
  assert.strictEqual(view.find((i) => i.provider === 'claude').credentialSwitch, true, 'a Claude profile does switch');
  // no plan picked: no label to explain, so planLabelOnly is false (2026-12-11)
  assert.deepStrictEqual([acc.availability({ provider: 'codex', accountId: '' }).planLabelOnly,
    acc.availability({ provider: 'copilot', accountId: '' }).planLabelOnly], [false, false]);
  assert.strictEqual(acc.availability({ provider: 'codex', accountId: 'plus' }).planLabelOnly, true);
  // the login command quotes the profile folder (a quote in the path cannot break out of it)
  if (process.platform !== 'win32') assert.match(acc.loginCmd(b.id), /^CLAUDE_CONFIG_DIR='[^']*' claude \/login$/);
});

test('noteExhausted: the same exhaustion twice is one report; after snooze a fresh one asks again (2026-12-11)', () => {
  const { home, data } = setup();
  let now = 1000;
  const acc = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: home, dataDir: data, quotaOf: () => quota(null), now: () => now, copilotInstalled: () => true,
  });
  acc.setQueue([{ provider: 'claude', accountId: 'default' }, { provider: 'copilot', accountId: 'free' }]);
  acc.switchItem('copilot:free', 'manual');
  assert.strictEqual(acc.noteExhausted('copilot', 'AI Credits exhausted'), true);
  const id1 = acc.state.exhausted.at;
  now = 2000;
  assert.strictEqual(acc.noteExhausted('copilot', 'AI Credits exhausted'), false, 'error event + result record: one report');
  assert.strictEqual(acc.state.exhausted.at, id1, 'the relay id does not churn');
  acc.snooze();
  now = 3000;
  assert.strictEqual(acc.noteExhausted('copilot', 'AI Credits exhausted'), true, 'snoozed, then reported again: asks again');
  assert.strictEqual(acc.state.exhausted.at, 3000);
});
