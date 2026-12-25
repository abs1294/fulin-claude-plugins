'use strict';
// Run by account-follow.test.js in a process of its own: a real board server in a home folder of its own, walked
// through "my account -> another one -> my account", every program it starts replaced by a stand-in that notes which
// account folder (CLAUDE_CONFIG_DIR) it was really given. Prints one line: '@' + JSON.
// argv: the plugin's root (another version's can be given, to compare), 'other' to start while the other one is in use
const cp = require('child_process'), fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const ROOT = process.argv[2], START_OTHER = process.argv[3] === 'other';
const HOME = os.homedir(), DATA = path.join(HOME, '.claude', 'session-board'), LOG = path.join(HOME, 'calls.jsonl'), OTHER = 'account-2';
if (!fs.existsSync(path.join(HOME, 'WALK-HOME'))) throw new Error('not in a home folder of the test\'s own');

// ── the stand-in: says which account it runs under, and for each turn it is given ──
const FAKE = path.join(HOME, 'fake.js');
fs.writeFileSync(FAKE, `
const fs = require('fs'), kind = process.argv[2], args = process.argv.slice(3), who = process.env.CLAUDE_CONFIG_DIR || '';
const note = (what, x) => fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(Object.assign({ kind, what, who, pid: process.pid }, x)) + '\\n');
note('start', { args: args.join(' ').slice(0, 300) });
if (kind === 'goal') { if (args.includes('--prompt-file')) console.log(JSON.stringify({ ok: true, run_dir: 'x', run_id: 'r1' })); else console.log(JSON.stringify({ ok: true, runs: [] })); process.exit(0); }
if (kind !== 'claude') { console.log('{"ok":true}'); process.exit(0); }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: (who ? 'other' : 'me') + '@x.test', subscriptionType: 'max' })); process.exit(0); }
if (args[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0); }
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const result = () => say({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
if (!args.join(' ').includes('--input-format stream-json')) { process.stdin.resume(); process.stdin.on('end', () => { note('turn', { text: 'one-shot' }); result(); }); }
else {
  let buf = '';
  process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let j; try { j = JSON.parse(l); } catch (e) { continue; }
    if (j.type !== 'user') continue;
    const t = JSON.stringify(j.message.content); note('turn', { text: t.slice(0, 80) });
    say({ type: 'system', subtype: 'init', session_id: 's', slash_commands: [], commands: [] });
    setTimeout(result, t.includes('SLOW') ? 6000 : 20); } });
  process.stdin.on('end', () => process.exit(0));
}
`);
const real = { spawn: cp.spawn, execFile: cp.execFile };
const live = []; let at0 = '';
setTimeout(() => { console.error('stuck at: ' + at0 + '\n' + fs.readFileSync(LOG, 'utf8').slice(-1500)); for (const p of live) try { p.kill(); } catch (e) {} process.exit(2); }, 170000).unref();
const plan = (file, args) => {
  const b = path.basename(String(file)).toLowerCase(), a = (args || []).map(String);
  if (/^claude(\.exe|\.cmd)?$/.test(b)) return ['claude', a];
  if (b.startsWith('cmd') && a.some((x) => /claude(\.cmd|\.exe)?"?/i.test(x))) return ['claude', a.slice(-3)];
  if (a.some((x) => /goal\.js$/.test(x))) return ['goal', a.slice(1)];
  if (a.some((x) => /cc-statusline/.test(x))) return ['quota', a.slice(1)];
  return ['none', [b]];   // nothing else of this computer is run
};
cp.spawn = (file, args, o) => {
  if (/^taskkill/i.test(path.basename(String(file))) || (args || []).some((x) => /end-tree\.ps1$/.test(x))) return real.spawn(file, args, o);
  const [k, a] = plan(file, args), p = real.spawn(process.execPath, [FAKE, k, ...a], Object.assign({}, o, { shell: false, windowsVerbatimArguments: false }));
  if (k === 'claude') { p.who = ((o && o.env) || process.env).CLAUDE_CONFIG_DIR || ''; live.push(p); }
  return p;
};
cp.execFile = (file, args, o, cb) => { const [k, a] = plan(file, args); return real.execFile(process.execPath, [FAKE, k, ...a], o, cb); };
// nothing goes out to the internet
const no = () => { throw new Error('no network in this test'); };
require('https').request = no; require('https').get = no; globalThis.fetch = async () => no();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 300; i++) { if (f()) return; await wait(30); } throw new Error('waited too long: ' + what); };
const calls = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { return []; } };

(async () => {
  const dir = path.join(DATA, 'accounts', OTHER), work = path.join(HOME, 'work');
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(dir, '.credentials.json'), '{}');
  const start = START_OTHER ? OTHER : 'default';
  fs.writeFileSync(path.join(DATA, 'accounts.json'), JSON.stringify({ accounts: [{ id: OTHER, name: 'other' }], current: start, currentItem: 'claude:' + start,
    queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'claude', accountId: OTHER, enabled: true }] }));
  // goal2 and cc-statusline as installed plugins (only looked for: what is run of them is the stand-in)
  const plugs = {};
  for (const [name, tool] of [['goal2', 'skills/goal/goal.js'], ['cc-statusline', 'hooks/account-limits.js']]) {
    const at = path.join(HOME, 'plugs', name); fs.mkdirSync(path.dirname(path.join(at, tool)), { recursive: true }); fs.writeFileSync(path.join(at, tool), "'--refresh'");
    plugs[name + '@fulin-plugins'] = [{ scope: 'user', installPath: at, version: '99.0.0' }];
  }
  fs.mkdirSync(path.join(HOME, '.claude', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: plugs }));
  const { Channels } = require(path.join(ROOT, 'lib', 'chat'));
  let ch; const create = Channels.prototype.create; Channels.prototype.create = function (...a) { ch = this; return create.apply(this, a); };
  const S = require(path.join(ROOT, 'server')), T = 'a'.repeat(48);
  const srv = await new Promise((ok) => { const p0 = http.createServer().listen(0, '127.0.0.1', () => { const port = p0.address().port; p0.close(() => { const s = S.createServer(T, port, { noSchedules: true }); s.listen(port, '127.0.0.1', () => ok({ s, port })); }); }); });
  const ask = (p, body) => new Promise((ok, bad) => {
    const r = http.request({ host: '127.0.0.1', port: srv.port, path: p, method: body ? 'POST' : 'GET', headers: { 'x-board-token': T, 'content-type': 'application/json', origin: 'http://127.0.0.1:' + srv.port } }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = b; } ok({ status: res.statusCode, json: j }); }); });
    r.on('error', bad); r.end(body ? JSON.stringify(body) : undefined);
  });
  const good = (r, what) => { if (r.status !== 200) throw new Error(what + ': ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 300)); return r.json; };
  const open = async () => good(await ask('/api/new', { cwd: work, provider: 'claude' }), 'new').sessionId;
  const status = (sid) => ch.status(ch.get(sid));
  const say = async (sid, text, end = true) => { good(await ask('/api/send', { sessionId: sid, sid, text }), 'send'); if (end) await until(() => status(sid) !== 'busy', 'turn of ' + text); };
  const to = async (id) => good(await ask('/api/accounts', { switch: id }), 'switch');
  // every kind of Claude the board starts, once each -> {what: [accounts it ran under]}
  const kinds = async (sids) => {
    const out = {}, one = async (name, f, kind = 'claude') => { const n = calls().length; at0 = name; await f(); await wait(120); out[name] = [...new Set(calls().slice(n).filter((c) => c.kind === kind && !(name.startsWith('conversation') && c.what === 'start')).map((c) => c.who))]; };
    for (const [n, sid] of Object.entries(sids)) await one('conversation: ' + n, () => say(sid, 'hello'));
    await one('conversation: new', async () => say(await open(), 'hello'));
    await one('commands list', async () => { const w = fs.mkdtempSync(path.join(HOME, 'w-')), n = calls().length; ch.commandsFor(w).catch(() => {}); await until(() => calls().length > n, 'commands'); });
    const Aside = require(path.join(ROOT, 'lib', 'aside'));
    await one('btw', () => Aside.ask('s', work, 'q'));
    await one('explain', () => Aside.explain(work, 'q'));
    await one('decide', () => require(path.join(ROOT, 'lib', 'decide')).callModel('p', 's'));
    await one('triage', () => require(path.join(ROOT, 'lib', 'inbox', 'triage')).callClaude('p'));
    await one('LINE, daily, digest', () => require(path.join(ROOT, 'lib', 'line'))._claudeAsk({})('s', 'p'));
    await one('rule parser', () => require(path.join(ROOT, 'lib', 'ruleparse')).ask('every day'));
    await one('tidy', async () => { const r = await ask('/api/tidy', { text: 'hello there', sid: 'one' }); if (r.status !== 200) throw new Error('tidy ' + r.status + JSON.stringify(r.json)); });
    await one('goal2 run', async () => { good(await ask('/api/goals/start', { cwd: work, task: 't', condition: 'c' }), 'goal'); await until(() => calls().slice(-4).some((c) => c.kind === 'goal' && /--run/.test(c.args || '')), 'goal run'); }, 'goal');
    await one('quota', async () => { await ask('/api/quota/refresh', {}); }, 'quota');
    out.terminal = [S.withBootConfig(process.env).CLAUDE_CONFIG_DIR || ''];
    return out;
  };
  const short = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.map((x) => (x === '' ? 'me' : path.resolve(x) === path.resolve(dir) ? 'other' : x))]));
  const res = {};
  const mine = await open(); await say(mine, 'before');
  res.first = short(await kinds({ 'opened at the start': mine }));
  if (!START_OTHER) await to(OTHER);
  const theirs = await open(); await say(theirs, 'under the other');
  const kept = await open(); await say(kept, 'has a schedule');
  const busy = await open(); await say(busy, 'also a schedule');
  const soon = await open(); await say(soon, 'its one-time schedule is due any moment');
  ch.keepAlive = (sid) => [kept, busy, soon].includes(sid); ch.dueSoon = (sid) => sid === soon;
  res.other = short(await kinds({ 'opened at the start': mine, 'opened under the other': theirs }));
  await say(busy, 'SLOW', false);
  await to('default');
  // the ones that go on by themselves (a schedule): their process is taken over to the account in use, nothing sent
  const at = (sid) => { const c = ch.get(sid); return !c.proc ? 'none' : c.proc.who === '' ? 'me' : 'other'; };
  res.busyWhileWorking = [at(busy), status(busy)];
  await until(() => at(kept) === 'me', 'the one with a schedule taken over').catch(() => {});
  res.keptProc = at(kept);
  await until(() => status(busy) !== 'busy', 'the slow turn'); await wait(100); ch._reap(); await until(() => at(busy) === 'me', 'the busy one taken over').catch(() => {});
  res.busyProc = at(busy);
  res.dueProc = at(soon);
  ch.dueSoon = () => false; ch._reap(); await until(() => at(soon) === 'me', 'the due one taken over').catch(() => {});
  res.dueProcAfter = at(soon);
  res.back = short(await kinds({ 'opened at the start': mine, 'opened under the other': theirs, 'with a schedule': kept, 'was at work': busy }));
  const v = good(await ask('/api/accounts'), 'accounts');
  res.emails = JSON.stringify(v).match(/(me|other)@x\.test/g);
  res.defaultWho = ((v.accounts || v.queue || []).find((a) => a.id === 'default' || a.accountId === 'default') || {}).who;
  process.stdout.write('\n@' + JSON.stringify(res) + '\n');
  ch.shutdown(); srv.s.close(); for (const p of live) try { p.kill(); } catch (e) {}
  setTimeout(() => process.exit(0), 200);
})().catch((e) => { console.error(e.stack || e); for (const p of live) try { p.kill(); } catch (x) {} process.exit(1); });
