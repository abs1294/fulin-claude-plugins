'use strict';
// node --test plugins/session-board/tests/account-follow.test.js
// My account -> another one -> my account: every Claude the board starts is then mine again (asked 2026-12-23). A real
// board server in a home folder of its own, the programs it starts replaced by one that notes the account it was given
// (tests/_accountwalk.js). Both ways a board can have started: under my account, and again while the other one was in use
// (it inherits that account's folder - 11 kinds stayed on the other one then, for good).
const fs = require('fs'), path = require('path'), test = require('node:test'), assert = require('node:assert');
const { execFile } = require('child_process');
const { tmpDir } = require('./_tmp');

const walk = (start) => new Promise((resolve, reject) => {
  const home = tmpDir('sb-follow-'); fs.writeFileSync(path.join(home, 'WALK-HOME'), '');
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home });
  for (const k of ['CLAUDE_CONFIG_DIR', 'SESSION_BOARD_CLAUDE']) delete env[k];
  if (start === 'other') env.CLAUDE_CONFIG_DIR = path.join(home, '.claude', 'session-board', 'accounts', 'account-2');
  execFile(process.execPath, [path.join(__dirname, '_accountwalk.js'), path.join(__dirname, '..'), start], { env, encoding: 'utf8', timeout: 180000, windowsHide: true },
    (e, out, err) => (e ? reject(new Error(String(err || e).slice(-3000))) : resolve(JSON.parse(out.split('\n@').pop()))));
});
const KINDS = ['btw', 'commands list', 'conversation: new', 'conversation: opened at the start', 'decide', 'explain', 'goal2 run', 'LINE, daily, digest', 'quota', 'rule parser', 'tidy', 'triage'];
const all = (o, who) => { for (const [k, v] of Object.entries(o)) assert.deepStrictEqual(v, [k === 'terminal' ? 'me' : who], k); for (const k of KINDS) assert.ok(o[k], k + ' was tried'); };

for (const start of ['me', 'other']) test('switched away and back, the board started under ' + (start === 'me' ? 'my account' : 'the other account'), async () => {
  const r = await walk(start);
  all(r.first, start); all(r.other, 'other'); all(r.back, 'me');   // (a terminal window is always yours: server.js withBootConfig)
  assert.strictEqual(r.keptProc, 'me', 'kept running for a schedule: taken over at the switch, nothing sent');
  assert.deepStrictEqual(r.busyWhileWorking, ['other', 'busy'], 'a turn under way is not cut off');
  assert.strictEqual(r.busyProc, 'me', '...and is taken over once it is done');
  assert.deepStrictEqual([r.dueProc, r.dueProcAfter], ['other', 'me'], 'not while its one-time schedule is about to run');
  assert.strictEqual(r.defaultWho.email, 'me@x.test', 'the email shown for the default account');
});

test('a goal is carried out under the account it was made under, switched meanwhile', async () => {
  const { Goal2 } = require('../lib/goal2'); let now = 'me'; const seen = [];
  const g = new Goal2({ root: __dirname, env: () => ({ who: now }),
    run: (bin, args, o, cb) => { seen.push(o.env.who); now = 'other'; cb(null, JSON.stringify({ ok: true, run_dir: 'd', run_id: 'r' })); },
    spawn: (bin, args, o) => { seen.push(o.env.who); return { on() {}, unref() {} }; } });
  assert.strictEqual((await g.start('t', 'c', __dirname)).ok, true);
  assert.deepStrictEqual(seen, ['me', 'me']);
  await g.claim('d'); assert.strictEqual(seen[2], 'other', 'the next thing asked follows the switch');
});
