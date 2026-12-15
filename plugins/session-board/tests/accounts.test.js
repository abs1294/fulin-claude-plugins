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

// (restored 2026-12-11: from 92dbe92, lost when the branch was merged back from old copies)
test('macOS: signed in with the credentials in the Keychain - no credentials file, no figures yet - is still signed in', () => {
  const { acc } = setup();
  const id = acc.add('家裡', 'Pro').account.id, dir = acc.profileDir(id);
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ firstStartTime: '2026-12-10' }));
  assert.strictEqual(acc.signedIn(id), false, 'started once, not signed in');
  fs.writeFileSync(path.join(dir, '.claude.json'), '{ not json');
  assert.strictEqual(acc.signedIn(id), false, 'unreadable: not signed in');
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u-1' } }));
  assert.strictEqual(acc.signedIn(id), true, '/login wrote the account');
  assert.strictEqual(acc.switchTo(id, 'manual').ok, true, 'and can be switched to');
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

// ── review 2026-12-10 (92dbe92; restored 2026-12-11 after the merge from old copies dropped these tests) ──
test('a new account never takes the folder of one removed from the queue: its sign-in is still there', () => {
  const { acc } = setup();
  const a = acc.add('公司', '').account;
  signIn(acc, a.id);
  assert.strictEqual(acc.remove(a.id).ok, true);
  const b = acc.add('個人', '').account;
  assert.notStrictEqual(b.id, a.id, 'a folder of its own');
  assert.strictEqual(acc.signedIn(b.id), false, 'not signed in as the account removed');
  const again = acc.add('公司', '').account;
  assert.notStrictEqual(again.id, a.id, 'the same name again: a new folder all the same');
});

test('the account in use is told on every switch (the board\'s own env follows it)', () => {
  const told = [];
  const { home, data } = setup();
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, onSwitch: (e) => told.push(e) });
  const b = acc.add('公司', '').account;
  signIn(acc, b.id);
  acc.switchTo(b.id, 'manual');
  acc.switchTo('default', 'manual');
  assert.deepStrictEqual(told, [{ id: b.id, configDir: acc.profileDir(b.id) }, { id: 'default', configDir: '' }]);
});

test('a shared folder the default account has not made yet is made, so it is shared from the start', () => {
  const { acc, home } = setup();
  assert.strictEqual(fs.existsSync(path.join(home, '.claude', 'agents')), false);
  const r = acc.add('公司', '');
  assert.strictEqual(r.shared.find((s) => s.name === 'agents').how, 'link');
  fs.writeFileSync(path.join(home, '.claude', 'agents', 'mine.md'), 'x');
  assert.ok(fs.existsSync(path.join(acc.profileDir(r.account.id), 'agents', 'mine.md')), 'made later, seen in the profile');
});

test('the sign-in command: the profile only for that one claude, what the terminal had before put back', () => {
  const { acc } = setup();
  const id = acc.add('公司', '').account.id, cmd = acc.loginCmd(id);
  const { execFileSync } = require('child_process');
  if (process.platform !== 'win32') {
    // run in the Mac's shells, with claude an executable on PATH (as the real one is) that says what it was given
    const bin = tmp();
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "in=$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
    const shells = ['/bin/sh', '/bin/zsh', '/bin/bash'].filter((s) => fs.existsSync(s));
    for (const sh of shells) {
      const run = (before) => execFileSync(sh, ['-c', (before === null ? 'unset CLAUDE_CONFIG_DIR; ' : 'export CLAUDE_CONFIG_DIR="' + before + '"; ') +
        cmd + '; echo "after=${CLAUDE_CONFIG_DIR-}${CLAUDE_CONFIG_DIR+ (set)}"'],
      { encoding: 'utf8', env: Object.assign({}, process.env, { PATH: bin + path.delimiter + process.env.PATH }) }).trim().split('\n');
      assert.deepStrictEqual(run('/Users/me/mine'), ['in=' + acc.profileDir(id), 'after=/Users/me/mine (set)'], sh + ': one of your own: kept');
      assert.deepStrictEqual(run(null), ['in=' + acc.profileDir(id), 'after='], sh + ': none before: none after (not even set empty)');
    }
    return;
  }
  // run as PowerShell runs it, with claude standing in for a function that says what it was given
  const run = (before) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    (before === null ? 'Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; ' : '$env:CLAUDE_CONFIG_DIR = "' + before + '"; ') +
    'function claude { "in=" + $env:CLAUDE_CONFIG_DIR }; ' + cmd + '; "after=" + [string]$env:CLAUDE_CONFIG_DIR + "|set=" + (Test-Path Env:CLAUDE_CONFIG_DIR)'],
  { encoding: 'utf8', windowsHide: true, env: Object.assign({}, process.env, { CLAUDE_CONFIG_DIR: '' }) }).trim().split(/\r?\n/);
  // (set=: whether the variable is there at all - none before is none after, not one left set to nothing)
  assert.deepStrictEqual(run('C:\\mine'), ['in=' + acc.profileDir(id), 'after=C:\\mine|set=True'], 'one of your own: kept');
  assert.deepStrictEqual(run(null), ['in=' + acc.profileDir(id), 'after=|set=False'], 'none before: none after, not left set empty');
  // the sign-in stopped part-way (Ctrl+C, an error): what the window had is put back all the same (review 2026-12-10)
  const stopped = (before) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    (before === null ? 'Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; ' : '$env:CLAUDE_CONFIG_DIR = "' + before + '"; ') +
    'function claude { throw "stopped" }; try { ' + cmd + ' } catch {}; "after=" + [string]$env:CLAUDE_CONFIG_DIR + "|set=" + (Test-Path Env:CLAUDE_CONFIG_DIR)'],
  { encoding: 'utf8', windowsHide: true, env: Object.assign({}, process.env, { CLAUDE_CONFIG_DIR: '' }) }).trim().split(/\r?\n/);
  assert.deepStrictEqual(stopped('C:\\mine'), ['after=C:\\mine|set=True'], 'stopped: one of your own put back');
  assert.deepStrictEqual(stopped(null), ['after=|set=False'], 'stopped: none before, none after, not left set empty');
});

test('lazy switch: a conversation with background work running is not ended under it; it switches after that work', () => {
  const d = tmp(), log = [];
  let acct = { id: 'default', configDir: '' };
  const ch = new Channels(path.join(d, 'channels.json'), { spawn: fakeSpawn(log), transcriptOf: () => 'x', accountEnv: () => acct });
  const c = ch.create(d);
  ch.send(c.sessionId, '開個背景子代理', undefined, '', '', { yours: true });
  log[0].p.out({ type: 'system', subtype: 'task_started', task_id: 'bg1', task_type: 'local_agent', is_backgrounded: true, description: '背景工作' });
  log[0].p.out({ type: 'result', subtype: 'success', result: '開好了', session_id: c.sessionId });
  assert.strictEqual(ch.get(c.sessionId).tasks.size, 1, 'the background work is running');
  acct = { id: 'work', configDir: '/profiles/work' };
  ch.send(c.sessionId, '進度如何', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 1, 'not ended: the message goes to the process holding the work');
  assert.ok(!log[0].p.killed);
  log[0].p.out({ type: 'result', subtype: 'success', result: '還在跑', session_id: c.sessionId });
  assert.ok(!log[0].p.killed, 'its turn over, the work still running: still not ended');
  log[0].p.out({ type: 'system', subtype: 'task_notification', task_id: 'bg1', status: 'completed' });
  log[0].p.out({ type: 'result', subtype: 'success', result: '做完了', session_id: c.sessionId });
  assert.ok(log[0].p.killed, 'the work over, the turn after it over: ended');
  ch.send(c.sessionId, '下一句', undefined, '', '', { yours: true });
  assert.strictEqual(log.length, 2);
  assert.strictEqual(log[1].opts.env.CLAUDE_CONFIG_DIR, '/profiles/work', 'and the next message is the new account\'s');
  ch.timer && clearInterval(ch.timer);
});

test('compactLive: the progress counts every conversation gone through, the failed and skipped ones too', async () => {
  const seen = [];
  const chans = [{ sessionId: 'a', title: 'A', proc: {}, pending: new Map() }, { sessionId: 'c', title: 'C', proc: {}, pending: new Map() }];
  await Relay.compactLive({
    channels: { list: () => chans, get: (sid) => chans.find((c) => c.sessionId === sid), status: () => 'idle', send: () => ({ ok: false, error: '送不出去' }) },
    contextOf: (sid) => ({ a: 400000, c: 100000 })[sid], terminalLive: () => [],
    onProgress: (done, total) => seen.push(done + '/' + total),
  }, { pollMs: 1, waitMs: 50 });
  assert.strictEqual(seen[seen.length - 1], '2/2', 'both failed: the count still reaches the end - ' + seen.join(' '));
});

test('the bell\'s relay notice: once for each relay - not again when it goes and comes back, nor after a restart', () => {
  const { acc } = setup();
  const n = (id) => { const r = acc.relayNotice(id); return (r.close ? 'close ' : '') + (r.open ? 'open' : ''); };
  assert.strictEqual(n('default:1>a'), 'open', 'first seen: opened');
  assert.strictEqual(n('default:1>a'), '', 'asked again: nothing');
  assert.strictEqual(n(''), 'close ', 'none due: the open one closed');
  assert.strictEqual(n('default:1>a'), '', 'back: not again');
  assert.strictEqual(n('default:1>b'), 'open', 'another relay: its own notice');
  assert.strictEqual(n('default:2>a'), 'close open', 'another window: the old closed, the new opened');
  const again = new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir });
  assert.strictEqual(again.relayNotice('default:2>a').open, false, 'started again: remembered');
  assert.strictEqual(again.relayNotice('default:1>b').close, true, 'started again: which one is open, remembered');
  for (let i = 0; i < 60; i++) again.relayNotice('x:' + i + '>a');
  assert.strictEqual(new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir }).state.relayNoticed.length, 50, 'the list kept short');
});

test('the bell\'s relay notice: one relay kept the earlier way (a single text) is still known', () => {
  const { acc } = setup();
  fs.mkdirSync(path.dirname(acc.file), { recursive: true });
  fs.writeFileSync(acc.file, JSON.stringify({ accounts: [], current: 'default', relayNoticed: 'default:1>a' }));
  const again = new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir });
  assert.strictEqual(again.relayNotice('default:1>a').open, false, 'not opened again');
  fs.writeFileSync(acc.file, JSON.stringify({ accounts: [], current: 'default', relayNoticed: '' }));
  assert.deepStrictEqual(new Accounts(acc.file, { homeDir: acc.homeDir, dataDir: acc.dataDir }).state.relayNoticed, [], 'none: none');
});

test('the sign-in command: a folder with $, quotes and spaces is given as it is, never run as part of the command', () => {
  const { execFileSync } = require('child_process');
  const data = path.join(tmp(), "we$HOME 'q $(echo hi) x", '.claude', 'session-board');
  fs.mkdirSync(data, { recursive: true });
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: tmp(), dataDir: data });
  const id = acc.add('公司', '').account.id, cmd = acc.loginCmd(id), dir = acc.profileDir(id);
  if (process.platform === 'win32') {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'function claude { "in=" + $env:CLAUDE_CONFIG_DIR }; ' + cmd],
      { encoding: 'utf8', windowsHide: true }).trim();
    assert.strictEqual(out, 'in=' + dir, 'PowerShell: the folder as it is (review 2026-12-10)');
    return;
  }
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "in=$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
  for (const sh of ['/bin/sh', '/bin/zsh', '/bin/bash'].filter((s) => fs.existsSync(s))) {
    const out = execFileSync(sh, ['-c', cmd], { encoding: 'utf8', env: Object.assign({}, process.env, { PATH: bin + path.delimiter + process.env.PATH }) }).trim();
    assert.strictEqual(out, 'in=' + dir, sh + ': the folder as it is');
  }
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

// ── shared setup across Claude accounts (2026-12-15, measured on the user's Windows machine) ──
// Simulate the Windows copy fallback on any platform: replace the linked file with a real copy.
function asCopy(acc, id, name) {
  const dst = path.join(acc.profileDir(id), name), src = path.join(acc.defaultDir(), name);
  fs.rmSync(dst, { force: true });
  fs.copyFileSync(src, dst);
  const st = fs.statSync(src); fs.utimesSync(dst, st.atime, st.mtime);
  acc.syncShared();   // the copies agree: this is the last-sync fingerprint later edits are judged against
  return dst;
}
const setTime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));

test('output-styles is shared, and a profile made before it was gets it on the next sync', () => {
  const { acc, home } = setup();
  fs.mkdirSync(path.join(home, '.claude', 'output-styles'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'output-styles', 'fulin.md'), '# style');
  const id = acc.add('公司', '').account.id;
  assert.ok(fs.existsSync(path.join(acc.profileDir(id), 'output-styles', 'fulin.md')), 'the style file is there under the new account');
  // a profile from before: no output-styles at all
  fs.rmSync(path.join(acc.profileDir(id), 'output-styles'), { recursive: true, force: true });
  acc.syncShared();
  assert.ok(fs.existsSync(path.join(acc.profileDir(id), 'output-styles', 'fulin.md')), 'linked in by the sync, not only at add time');
});

test('copied settings.json/CLAUDE.md: the side that changed since the last sync wins, at start and before a switch', () => {
  const { acc, home, data } = setup();
  const id = acc.add('公司', '').account.id;
  const profSettings = asCopy(acc, id, 'settings.json'), profMd = asCopy(acc, id, 'CLAUDE.md');
  const defSettings = path.join(home, '.claude', 'settings.json'), defMd = path.join(home, '.claude', 'CLAUDE.md');
  const t0 = Date.now() - 60000;
  // changed under the default account since the copy: reaches the profile
  fs.writeFileSync(defSettings, '{"enabledPlugins":{"x":true}}'); setTime(defSettings, t0 + 10000); setTime(profSettings, t0);
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(profSettings, 'utf8'), '{"enabledPlugins":{"x":true}}');
  // changed under the profile: reaches the default account, not overwritten by it
  fs.writeFileSync(profMd, '# changed under the profile'); setTime(profMd, t0 + 20000); setTime(defMd, t0);
  const again = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, quotaOf: () => quota(null) });
  assert.strictEqual(fs.readFileSync(defMd, 'utf8'), '# changed under the profile', 'board start syncs it back');
  // before a switch, too
  signIn(again, id);
  fs.writeFileSync(defSettings, '{"outputStyle":"Fulin"}'); setTime(defSettings, t0 + 30000); setTime(profSettings, t0 + 10000);
  assert.strictEqual(again.switchTo(id, 'manual').ok, true);
  assert.strictEqual(fs.readFileSync(profSettings, 'utf8'), '{"outputStyle":"Fulin"}', 'synced before the switch lands');
});

test('copied files changed on both sides at once: neither is overwritten, and it is reported', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'CLAUDE.md'), def = path.join(home, '.claude', 'CLAUDE.md');
  const t0 = Date.now() - 60000;
  fs.writeFileSync(def, '# default edit'); setTime(def, t0);
  fs.writeFileSync(prof, '# profile edit'); setTime(prof, t0 + 500);
  const report = acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '# default edit');
  assert.strictEqual(fs.readFileSync(prof, 'utf8'), '# profile edit', 'a near-simultaneous edit is a conflict, not a race');
  assert.ok(report.some((r) => r.id === id && r.name === 'CLAUDE.md' && r.how === 'conflict'), 'and it is said, not silent');
});

test('user-level MCP servers follow to the profile; the sign-in section is untouched', () => {
  const { acc, home } = setup();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { accountUuid: 'default-uuid' },
    mcpServers: { skillsmp: { command: 'npx' }, playwright: { command: 'npx', args: ['-y', '@playwright/mcp'] } },
  }));
  const id = acc.add('公司', '').account.id;
  const file = path.join(acc.profileDir(id), '.claude.json');
  let j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(Object.keys(j.mcpServers).sort(), ['playwright', 'skillsmp'], 'both servers are there from the start');
  assert.strictEqual(j.oauthAccount, undefined, 'no sign-in data is carried over');
  // the profile signs in and adds a server of its own; the default account changes one of its own
  j.oauthAccount = { accountUuid: 'profile-uuid' };
  j.mcpServers.mine = { command: 'mine' };
  fs.writeFileSync(file, JSON.stringify(j));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { skillsmp: { command: 'npx', args: ['-y', 'skillsmp-mcp-server'] } } }));
  acc.syncShared();
  j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.oauthAccount.accountUuid, 'profile-uuid', 'the profile sign-in is untouched');
  assert.deepStrictEqual(j.mcpServers.skillsmp.args, ['-y', 'skillsmp-mcp-server'], 'the default account\'s change wins its name');
  assert.ok(j.mcpServers.mine, 'a server added under the profile alone is kept');
  assert.ok(j.mcpServers.playwright, 'a deletion in the default account does not propagate');
  assert.ok(fs.readdirSync(path.dirname(file)).some((n) => n.startsWith('.claude.json.bak-board-')), 'the profile file was backed up (timestamped) before it changed');
  // an unreadable profile file is left exactly as it is
  fs.writeFileSync(file, '{ not json');
  const report = acc.syncShared();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ not json');
  assert.ok(report.some((r) => r.name === 'mcpServers' && r.how === 'kept'));
});

test('health check syncs every account once more, and reports in plain words (2026-12-15)', () => {
  const { acc, home } = setup();
  const a = acc.add('公司', '').account.id, b = acc.add('家裡', '').account.id;
  const t0 = Date.now() - 60000;
  for (const id of [a, b]) {
    const prof = asCopy(acc, id, 'settings.json');
    setTime(prof, t0);
  }
  const def = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(def, '{"enabledPlugins":{"y":true}}'); setTime(def, t0 + 10000);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { skillsmp: { command: 'npx' } } }));
  const { lines } = acc.syncForHealthCheck();
  for (const id of [a, b]) {
    assert.strictEqual(fs.readFileSync(path.join(acc.profileDir(id), 'settings.json'), 'utf8'), '{"enabledPlugins":{"y":true}}', 'each profile caught up at the health check');
    assert.ok(JSON.parse(fs.readFileSync(path.join(acc.profileDir(id), '.claude.json'), 'utf8')).mcpServers.skillsmp, 'MCP too');
  }
  assert.ok(lines.some((l) => l.includes('公司') && l.includes('settings.json')), 'the report names the account and file: ' + lines.join(' / '));
  const clean = acc.syncForHealthCheck();
  assert.ok(clean.lines[0].includes('2 個帳號都跟預設帳號一致'), 'a clean check says so: ' + clean.lines[0]);
});

test('platform rules are injectable: Windows copy/login path, macOS symlink/login path (2026-12-15)', () => {
  for (const [platform, login] of [['win32', /\$env:CLAUDE_CONFIG_DIR/], ['darwin', /^CLAUDE_CONFIG_DIR='/]]) {
    const home = tmp(), data = path.join(home, '.claude', 'session-board');
    fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}');
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# mine');
    const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, platform, quotaOf: () => quota(null) });
    const id = acc.add('公司', '').account.id;
    assert.match(acc.loginCmd(id), login, platform + ' login command');
    // whichever link kind the platform makes, the shared folder resolves to the same content,
    // and a copied settings file reconciles the same way on both
    assert.ok(fs.existsSync(path.join(acc.profileDir(id), 'projects')), platform + ' shared folder present');
    const prof = asCopy(acc, id, 'CLAUDE.md'), def = path.join(home, '.claude', 'CLAUDE.md');
    const t0 = Date.now() - 60000;
    fs.writeFileSync(def, '# newer on ' + platform); setTime(def, t0 + 10000); setTime(prof, t0);
    acc.syncForHealthCheck();
    assert.strictEqual(fs.readFileSync(prof, 'utf8'), '# newer on ' + platform);
    assert.strictEqual(fs.existsSync(path.join(acc.profileDir(id), '.credentials.json')), false, 'sign-in never made or copied on ' + platform);
  }
});


test('both sides changed hours apart: a conflict, neither overwritten, the old content kept (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'settings.json'), def = path.join(home, '.claude', 'settings.json');
  const t0 = Date.now() - 7200000;
  fs.writeFileSync(def, '{"hooks":{"a":1}}'); setTime(def, t0);            // hooks added under the default account
  fs.writeFileSync(prof, '{"enabledPlugins":{"x":true}}'); setTime(prof, t0 + 3600000);   // a plugin toggled an hour later under the profile
  const report = acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '{"hooks":{"a":1}}', 'the older edit is not silently overwritten');
  assert.strictEqual(fs.readFileSync(prof, 'utf8'), '{"enabledPlugins":{"x":true}}');
  assert.ok(report.some((r) => r.name === 'settings.json' && r.how === 'conflict'), 'and it is reported as a conflict');
  // resolving by making both the same records a fresh baseline; the next one-sided edit propagates
  fs.copyFileSync(def, prof);
  acc.syncShared();
  fs.writeFileSync(prof, '{"hooks":{"a":1},"outputStyle":"Fulin"}');
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '{"hooks":{"a":1},"outputStyle":"Fulin"}');
  const bak = fs.readdirSync(path.dirname(def)).find((n) => n.startsWith('settings.json.bak-board-'));
  assert.strictEqual(fs.readFileSync(path.join(path.dirname(def), bak), 'utf8'), '{"hooks":{"a":1}}', 'the overwritten side was backed up first');
});

test('two profiles changed differently: the second conflicts instead of overwriting the first (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const a = acc.add('公司', '').account.id, b = acc.add('家裡', '').account.id;
  const pa = asCopy(acc, a, 'CLAUDE.md'), pb = asCopy(acc, b, 'CLAUDE.md');
  const def = path.join(home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(pa, '# from 公司');
  fs.writeFileSync(pb, '# from 家裡');
  const report = acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '# from 公司', 'the first profile reached the default account');
  assert.strictEqual(fs.readFileSync(pb, 'utf8'), '# from 家裡', 'the second was not overwritten by it');
  assert.ok(report.some((r) => r.id === b && r.how === 'conflict'));
});

test('a broken settings.json never propagates over a good one (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'settings.json'), def = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(prof, '{"enabledPlugins":');   // half-written, and newer
  const { lines } = acc.syncForHealthCheck();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '{}', 'the good file stands');
  assert.ok(lines.some((l) => l.includes('settings.json') && l.includes('讀不懂')), 'said in the health-check report: ' + lines.join(' / '));
  // fixing it propagates from the same baseline
  fs.writeFileSync(prof, '{"enabledPlugins":{"x":true}}');
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '{"enabledPlugins":{"x":true}}');
  // deleting a broken copy restores the good one instead of deleting it
  fs.writeFileSync(prof, '{ broken again');
  acc.syncShared();
  fs.rmSync(prof);
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(def, 'utf8'), '{"enabledPlugins":{"x":true}}', 'the good file was not deleted');
  assert.strictEqual(fs.readFileSync(prof, 'utf8'), '{"enabledPlugins":{"x":true}}', 'and the gap was filled from it');
});

test('output-styles as a copied folder: a deleted style file does not come back (review 2026-12-15)', () => {
  const { acc, home } = setup();
  fs.mkdirSync(path.join(home, '.claude', 'output-styles'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'output-styles', 'fulin.md'), '# style');
  const id = acc.add('公司', '').account.id;
  const profDir = path.join(acc.profileDir(id), 'output-styles');
  fs.rmSync(profDir, { recursive: true, force: true });
  fs.mkdirSync(profDir);
  fs.copyFileSync(path.join(home, '.claude', 'output-styles', 'fulin.md'), path.join(profDir, 'fulin.md'));
  acc.syncShared();   // copies agree: the baseline
  fs.rmSync(path.join(home, '.claude', 'output-styles', 'fulin.md'));
  acc.syncShared();
  assert.strictEqual(fs.existsSync(path.join(profDir, 'fulin.md')), false, 'the deletion propagated into the copied folder');
});

test('a deleted copied file stays deleted, either side (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'CLAUDE.md'), def = path.join(home, '.claude', 'CLAUDE.md');
  fs.rmSync(def);
  acc.syncShared();
  assert.strictEqual(fs.existsSync(def), false, 'not resurrected from the profile');
  assert.strictEqual(fs.existsSync(prof), false, 'the deletion propagated');
  assert.ok(fs.readdirSync(path.dirname(prof)).some((n) => n.startsWith('CLAUDE.md.bak-board-')), 'backed up before the propagated deletion');
  // and from the profile side, once it exists again on both
  fs.writeFileSync(def, '# back');
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(prof, 'utf8'), '# back', 'a new file propagates as a new file');
  fs.rmSync(prof);
  acc.syncShared();
  assert.strictEqual(fs.existsSync(def), false, 'deleted under the profile, deleted under the default too');
});

test('one file failing does not stop the MCP sync, and leaves no tmp behind (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'settings.json');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { skillsmp: { command: 'npx' } } }));
  fs.rmSync(prof); fs.mkdirSync(prof);   // unreadable as a file, as a locked one is unwritable
  const report = acc.syncShared();
  assert.ok(report.some((r) => r.name === 'settings.json' && r.how === 'failed'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(acc.profileDir(id), '.claude.json'), 'utf8')).mcpServers.skillsmp, 'MCP still synced');
  const leftovers = fs.readdirSync(acc.profileDir(id)).filter((n) => n.includes('.tmp-'));
  assert.deepStrictEqual(leftovers, [], 'no tmp files left behind');
});

test('a missing profile folder is restored from the default account, never read as a deletion (review 2026-12-15)', () => {
  const { acc, home, data } = setup();
  const a = acc.add('公司', '').account.id, b = acc.add('家裡', '').account.id;
  for (const id of [a, b]) { asCopy(acc, id, 'settings.json'); asCopy(acc, id, 'CLAUDE.md'); }
  fs.rmSync(acc.profileDir(a), { recursive: true, force: true });   // the whole folder, by hand
  const again = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, quotaOf: () => quota(null) });   // board restart
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'), '{}', 'the default settings stand');
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# mine', 'the default CLAUDE.md stands');
  assert.strictEqual(fs.readFileSync(path.join(again.profileDir(a), 'CLAUDE.md'), 'utf8'), '# mine', 'the missing profile was filled back in');
  assert.strictEqual(fs.readFileSync(path.join(again.profileDir(b), 'CLAUDE.md'), 'utf8'), '# mine', 'the other account was not deleted along with it');
});

test('both copied files gone at once under a profile: restored, not propagated back (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const profS = asCopy(acc, id, 'settings.json'), profM = asCopy(acc, id, 'CLAUDE.md');
  fs.rmSync(profS); fs.rmSync(profM);
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# mine', 'the default side was not deleted');
  assert.strictEqual(fs.readFileSync(profM, 'utf8'), '# mine', 'and the profile got its copies back');
  // one file alone is still a deletion that propagates (as a copy again: the restore may
  // have brought the link back, and removing a link is not deleting the file)
  asCopy(acc, id, 'CLAUDE.md');
  fs.rmSync(profM);
  acc.syncShared();
  assert.strictEqual(fs.existsSync(path.join(home, '.claude', 'CLAUDE.md')), false, 'a single deletion still propagates');
});

test('both copied files gone at once under the default account: restored from a profile, other profiles untouched (2026-12-15)', () => {
  const { acc, home } = setup();
  const a = acc.add('公司', '').account.id, b = acc.add('家裡', '').account.id;
  for (const id of [a, b]) { asCopy(acc, id, 'settings.json'); asCopy(acc, id, 'CLAUDE.md'); }
  const defS = path.join(home, '.claude', 'settings.json'), defM = path.join(home, '.claude', 'CLAUDE.md');
  fs.rmSync(defS); fs.rmSync(defM);   // both at once, by hand
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(defS, 'utf8'), '{}', 'the default settings were filled back in');
  assert.strictEqual(fs.readFileSync(defM, 'utf8'), '# mine', 'the default CLAUDE.md was filled back in');
  assert.strictEqual(fs.readFileSync(path.join(acc.profileDir(a), 'CLAUDE.md'), 'utf8'), '# mine', 'the first profile kept its copy');
  assert.strictEqual(fs.readFileSync(path.join(acc.profileDir(b), 'CLAUDE.md'), 'utf8'), '# mine', 'the second profile was not deleted along with it');
  // one file alone under the default account is still a deletion that propagates
  asCopy(acc, a, 'CLAUDE.md');
  fs.rmSync(defM);
  acc.syncShared();
  assert.strictEqual(fs.existsSync(path.join(acc.profileDir(a), 'CLAUDE.md')), false, 'a single deletion still propagates');
});

test('board-made sync backups are pruned to the newest 10 within 30 days, the user\'s own .bak kept (2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  asCopy(acc, id, 'CLAUDE.md');
  const def = path.join(home, '.claude', 'CLAUDE.md'), dir = path.dirname(def);
  const stamp = (daysAgo, sec) => {
    const d = new Date(Date.now() - daysAgo * 86400000), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(sec);
  };
  for (let i = 0; i < 12; i++) fs.writeFileSync(def + '.bak-board-' + stamp(1, i), '# recent ' + i);
  fs.writeFileSync(def + '.bak-board-' + stamp(31, 0), '# old');
  fs.writeFileSync(def + '.bak-20260830-003612', '# my own old timestamped backup');
  fs.writeFileSync(def + '.bak', '# my own backup');
  fs.writeFileSync(def + '.bak-mine', '# also mine');
  acc.syncShared();
  const left = fs.readdirSync(dir).filter((n) => n.startsWith('CLAUDE.md.bak'));
  assert.strictEqual(left.filter((n) => /^CLAUDE\.md\.bak-board-\d{8}-\d{6}/.test(n)).length, 10, 'only the newest 10 board backups stay');
  assert.ok(!left.some((n) => fs.readFileSync(path.join(dir, n), 'utf8') === '# old'), 'the one past 30 days went');
  assert.strictEqual(fs.readFileSync(def + '.bak', 'utf8'), '# my own backup', 'the user\'s own .bak stands');
  assert.strictEqual(fs.readFileSync(def + '.bak-mine', 'utf8'), '# also mine', 'a non-timestamp suffix is not ours to delete');
  assert.strictEqual(fs.readFileSync(def + '.bak-20260830-003612', 'utf8'), '# my own old timestamped backup', 'an old-format .bak-<stamp> of the user\'s own is never pruned (review 2026-12-15)');
});

test('backups are timestamped and never overwrite a .bak of the user\'s own (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'CLAUDE.md'), def = path.join(home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(def + '.bak', '# my own backup');
  fs.writeFileSync(prof, '# profile edit');
  acc.syncShared();
  assert.strictEqual(fs.readFileSync(def + '.bak', 'utf8'), '# my own backup', 'the user\'s own .bak stands');
  const bak = fs.readdirSync(path.dirname(def)).find((n) => /^CLAUDE\.md\.bak-board-\d{8}-\d{6}/.test(n));
  assert.ok(bak, 'a board-named backup was left beside it');
  assert.strictEqual(fs.readFileSync(path.join(path.dirname(def), bak), 'utf8'), '# mine');
});

test('the MCP rewrite keeps the profile .claude.json permissions (review 2026-12-15)', { skip: process.platform === 'win32' && 'POSIX modes only' }, () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const file = path.join(acc.profileDir(id), '.claude.json');
  fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'profile-uuid' } }), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { skillsmp: { command: 'npx', env: { KEY: 'secret' } } } }));
  acc.syncShared();
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.skillsmp, 'MCP synced');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'still owner-only after the rewrite');
});

test('adding an account does not make another account\'s conflict notice vanish (review 2026-12-15)', () => {
  const { acc, home } = setup();
  const id = acc.add('公司', '').account.id;
  const prof = asCopy(acc, id, 'CLAUDE.md'), def = path.join(home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(def, '# default edit');
  fs.writeFileSync(prof, '# profile edit');
  acc.sharedSync = acc.syncShared();
  assert.ok(acc.sharedSync.some((r) => r.id === id && r.how === 'conflict'));
  acc.add('家裡', '');
  assert.ok(acc.sharedSync.some((r) => r.id === id && r.how === 'conflict'), 'the conflict is still said in settings');
});

test('a duplicate mark comes off by itself on a terminal sign-in; out of the queue it unblocks but is kept (2026-12-15)', () => {
  const { acc } = setup();
  const a = acc.add('公司', '').account, b = acc.add('家裡', '').account;
  acc.noteSignIn(b.id, 'home@x.test', 'Pro');
  acc.noteSame(a.id, '家裡');
  // still the same email: stays; unknown: stays
  assert.strictEqual(acc.recheckSame({ default: { loggedIn: true, email: 'me@x.test' }, [a.id]: { loggedIn: true, email: 'home@x.test' }, [b.id]: { loggedIn: true, email: 'home@x.test' } }), false);
  assert.strictEqual(acc.recheckSame({}), false);
  // signed in again in a terminal as its own account: cleared, email/plan follow
  assert.strictEqual(acc.recheckSame({ default: { loggedIn: true, email: 'me@x.test' }, [a.id]: { loggedIn: true, email: 'work@x.test', plan: 'Max 5x' }, [b.id]: { loggedIn: true, email: 'home@x.test' } }), true);
  const aa = acc.queue().find((x) => x.id === a.id);
  assert.strictEqual(aa.sameAs, ''); assert.strictEqual(aa.email, 'work@x.test'); assert.strictEqual(aa.plan, 'Max 5x');
  // taking the duplicated account out of the queue unblocks the row, but the mark stays:
  // putting it back blocks again (review 2026-12-15: clearing it let both rows relay)
  signIn(acc, a.id); signIn(acc, b.id);
  acc.noteSame(a.id, '家裡');
  assert.strictEqual(acc.signedIn(a.id), false, 'blocked while the duplicated account is queued');
  acc.setQueue([{ provider: 'claude', accountId: 'default' }, { provider: 'claude', accountId: a.id }]);
  assert.strictEqual(acc.queue().find((x) => x.id === a.id).sameAs, '家裡', 'the mark is kept');
  assert.strictEqual(acc.signedIn(a.id), true, 'usable while the duplicated account is out of the queue');
  acc.setQueue([{ provider: 'claude', accountId: 'default' }, { provider: 'claude', accountId: a.id }, { provider: 'claude', accountId: b.id }]);
  assert.strictEqual(acc.signedIn(a.id), false, 'blocked again once it is back in the queue');
  assert.strictEqual(acc.availability({ provider: 'claude', accountId: a.id }).usable, false);
  // recheckSame marks a duplicate back even if the mark was lost (an older build cleared it)
  acc.queue().find((x) => x.id === a.id).sameAs = '';
  acc.state.accounts.find((x) => x.id === a.id).sameAs = '';
  assert.strictEqual(acc.recheckSame({ default: { loggedIn: true, email: 'me@x.test' }, [a.id]: { loggedIn: true, email: 'home@x.test' }, [b.id]: { loggedIn: true, email: 'home@x.test' } }), true);
  assert.strictEqual(acc.signedIn(a.id), false, 'marked again, still blocked');
  // removing the duplicated account: the mark stays but blocks nothing
  assert.strictEqual(acc.remove(b.id).ok, true);
  assert.strictEqual(acc.signedIn(a.id), true, 'usable once the duplicated account is gone');
});
