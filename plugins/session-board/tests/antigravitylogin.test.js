'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/antigravitylogin.test.js
// Signing Antigravity in from the board (lib/antigravitylogin.js, 2026-12-27): `agy login --no-browser` prints an
// address and reads the code from its input. A fake process stands in; what it prints is what agy 1.6.4 printed on
// Windows (the address shortened). What it prints when Google takes the code was not measured: ending 0 is the sign.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { AntigravityLogin, whyNot, plansIn, ARGS } = require('../lib/antigravitylogin');

const URL1 = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=x.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=one';
const ask = (url) => 'Open this URL in a browser to sign in with Google:\n\n  ' + url + '\n\nPaste the authorization code (or full callback URL) and press Enter:\n';
const BAD_CODE = 'E1227 16:54:48.080133       1 unified_oauth.go:278] unifiedOAuth: token exchange failed\nError: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n';
// agy's question for the plan, as it printed it signing in through the browser (2026-12-27; the address made up) - the
// last line has a space after its colon and no line end. Whether the sign-in with no browser asks it was not measured.
const askPlan = (names) => 'Select a plan for someone@example.com:\n' + names.map((s, i) => '  ' + (i + 1) + '. ' + s + '\n').join('') + 'Enter plan number (1-' + names.length + ', or q to cancel): ';
const NO_CODE = 'Error: login cancelled: no authorization code was entered\n\nError: not signed in; run \'agy.exe login\' to sign in\n';

function fakeProc() {
  const p = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.wrote = []; p.ended = 0; p.killed = 0;
  p.stdin = { write: (s) => { p.wrote.push(String(s)); }, end: () => { p.ended++; }, on() {} };
  p.kill = () => { p.killed++; };
  return p;
}
function make(o = {}) {
  const calls = [], procs = [];
  const spawn = (file, args, opts) => { calls.push({ file, args, opts }); const p = fakeProc(); procs.push(p); return p; };
  let signed = 0;
  const L = new AntigravityLogin(Object.assign({
    agyBin: () => 'C:/x/agy.exe', env: () => ({ PATH: 'p' }), cwd: () => 'C:/home',
    spawn, platform: 'linux', onSignedIn: () => { signed++; },
  }, o));
  return { L, calls, procs, signed: () => signed };
}
const shown = (L, p, url = URL1) => { p.stdout.emit('data', Buffer.from(ask(url))); };

test('start: agy is asked to sign in with no browser; the address it prints is shown once it asks for the code', () => {
  const { L, calls, procs } = make();
  const r = L.start();
  assert.ok(r.ok && r.job.state === 'starting' && r.job.provider === 'antigravity' && r.job.url === '', JSON.stringify(r));
  assert.strictEqual(calls[0].file, 'C:/x/agy.exe');
  assert.deepStrictEqual(calls[0].args, ['login', '--no-browser']);
  assert.deepStrictEqual(ARGS, ['login', '--no-browser']);
  assert.deepStrictEqual(calls[0].opts.env, { PATH: 'p' });
  assert.strictEqual(calls[0].opts.cwd, 'C:/home');
  assert.strictEqual(calls[0].opts.windowsHide, true);
  const p = procs[0];
  assert.strictEqual(L.code(r.job.id, 'abc').ok, false, 'no code before the address is there');
  // in pieces, cut in the middle of the address: not shown until the line asking for the code is there
  const text = ask(URL1);
  p.stdout.emit('data', Buffer.from(text.slice(0, 120)));
  assert.strictEqual(L.view(r.job.id).state, 'starting');
  p.stdout.emit('data', Buffer.from(text.slice(120)));
  const v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.url, v.error, v.kind, v.note], ['waiting', URL1, '', '', '']);
  assert.deepStrictEqual(Object.keys(v).sort(), ['error', 'id', 'kind', 'note', 'provider', 'state', 'url'], 'the view Gemini\'s sign-in gives: one panel serves both');
  // a second start while this one waits: the same sign-in, no second process
  const again = L.start();
  assert.ok(again.already && again.job.id === r.job.id && procs.length === 1);
});

test('the code is passed to agy as one line and nothing more; it ends 0: signed in, told once', () => {
  const { L, procs, signed } = make();
  const r = L.start(), p = procs[0];
  shown(L, p);
  for (const bad of ['', '   ', 'ab cd', 'ab\ncd', 'x'.repeat(4001)]) assert.strictEqual(L.code(r.job.id, bad).ok, false, JSON.stringify(bad.slice(0, 10)));
  assert.deepStrictEqual(p.wrote, [], 'nothing reached agy');
  const ok = L.code(r.job.id, '  4/0AbCd-efg_hij  ');
  assert.ok(ok.ok && ok.job.state === 'checking', JSON.stringify(ok));
  assert.deepStrictEqual(p.wrote, ['4/0AbCd-efg_hij\n']);
  assert.strictEqual(L.code(r.job.id, 'second').ok, false, 'one code a sign-in');
  assert.match(L.code(r.job.id, 'second').error, /還在確認/);
  // the whole address of the page Google came back to is taken as well (agy's own words: "or full callback URL")
  const { L: L2, procs: q } = make(); const r2 = L2.start(); shown(L2, q[0]);
  assert.ok(L2.code(r2.job.id, 'https://antigravity.google/oauth-callback?code=4/0AbCd&state=one').ok);
  p.emit('exit', 0);
  const v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.error], ['done', '']);
  assert.strictEqual(signed(), 1);
  assert.strictEqual(L.code(r.job.id, 'late').ok, false);
  assert.strictEqual(L.active(), null);
});

test('a code Google refuses: agy ends at once with no second try, and the page is told to start again', () => {
  const { L, procs, signed } = make();
  const r = L.start(), p = procs[0];
  shown(L, p); L.code(r.job.id, 'FAKECODE-not-a-real-code');
  p.stderr.emit('data', Buffer.from(BAD_CODE)); p.emit('exit', 1);
  const v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.kind], ['failed', 'code']);
  assert.strictEqual(v.error, 'Google 不接受這組代碼（貼錯、貼不完整，或放太久過期了）。再按一次登入，用新的連結重新來');
  assert.strictEqual(signed(), 0);
  // the same refusal printed on stdout, after the address (which of its two outputs agy uses was not told apart): read too
  { const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q.stdout.emit('data', Buffer.from(BAD_CODE)); q.emit('exit', 1);
    const w = m.L.view(s.job.id);
    assert.deepStrictEqual([w.state, w.kind], ['failed', 'code'], 'why it failed is not lost with the address');
    assert.ok(!/accounts\.google\.com/.test(JSON.stringify(w.error)), 'and the address is not in what is said'); }
  // stderr holding only a log line, the error on stdout: stdout is why
  { const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q.stderr.emit('data', Buffer.from('I1227 10:00:00.000000       1 x.go:1] starting\n')); q.stdout.emit('data', Buffer.from('Error: this account cannot use Antigravity yet\n')); q.emit('exit', 1);
    assert.strictEqual(m.L.view(s.job.id).error, 'Antigravity 沒登入成功：this account cannot use Antigravity yet'); }
  // stdout that names no error is never why: its question for the plan, then an end with nothing said
  { const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q.stdout.emit('data', Buffer.from(askPlan(['Antigravity Starter Quota']))); q.emit('exit', 1);
    const w = m.L.view(s.job.id);
    assert.deepStrictEqual([w.state, w.error], ['failed', 'Antigravity 沒登入成功'], 'not the name of a plan, not half a prompt');
    // and what agy prints after the end is not kept
    q.stdout.emit('data', Buffer.from('Signed in as someone@example.com (Google OAuth).\n'));
    assert.strictEqual(m.L.jobs.get(s.job.id).out, '');
    q.stderr.emit('data', Buffer.from('Signed in as someone@example.com (Google OAuth).\n'));
    assert.strictEqual(m.L.jobs.get(s.job.id).err, ''); }
  // the same, the question on stderr: still not why
  { const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q.stderr.emit('data', Buffer.from(askPlan(['Antigravity Starter Quota']))); q.emit('exit', 1);
    assert.strictEqual(m.L.view(s.job.id).error, 'Antigravity 沒登入成功'); }
  // the error standing right after the question for the number (that line has no line end): read, on either output
  for (const on of ['stdout', 'stderr']) {
    const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q[on].emit('data', Buffer.from(askPlan(['Antigravity Starter Quota']))); q[on].emit('data', Buffer.from('Error: this plan is not open to the account\n')); q.emit('exit', 1);
    assert.strictEqual(m.L.view(s.job.id).error, 'Antigravity 沒登入成功：this plan is not open to the account', on);
  }
  // nothing marked as the error anywhere, stderr silent: the last thing stdout said - and never half a prompt
  { const m = make(), s = m.L.start(), q = m.procs[0];
    q.stdout.emit('data', Buffer.from('Open this URL in a browser to sign in with Google:\n\n  ' + URL1 + '\n\nPaste the authorization code '));
    q.stdout.emit('data', Buffer.from('(or full callback URL) and press Enter:\n'));
    m.L.code(s.job.id, 'FAKECODE-not-a-real-code'); q.emit('exit', 1);
    assert.strictEqual(m.L.view(s.job.id).error, 'Antigravity 沒登入成功', 'the rest of the line asking for the code is not why');
    const m2 = make(), s2 = m2.L.start(), q2 = m2.procs[0];
    shown(m2.L, q2); m2.L.code(s2.job.id, 'FAKECODE-not-a-real-code'); q2.stdout.emit('data', Buffer.from('login cancelled by user\n')); q2.emit('exit', 1);
    assert.strictEqual(m2.L.view(s2.job.id).error, 'Antigravity 沒登入成功：login cancelled by user'); }
  // a line agy marked as the error is why whatever it looks like - and one standing after the line asking for the code is read
  assert.strictEqual(whyNot('Error: stdin closed before you could press Enter\n').text, 'Antigravity 沒登入成功：stdin closed before you could press Enter');
  assert.strictEqual(whyNot('Error: 1. is not a plan\n').text, 'Antigravity 沒登入成功：1. is not a plan');
  assert.strictEqual(whyNot('', '(or full callback URL) and press Enter: Error: something new\n').text, 'Antigravity 沒登入成功：something new');
  assert.strictEqual(whyNot('', 'Paste the authorization code (or full callback URL) and press Enter:\n').text, 'Antigravity 沒登入成功');
  // an address cut in two between two pieces of output is still taken out whole
  { const m = make(), s = m.L.start(), q = m.procs[0];
    shown(m.L, q); m.L.code(s.job.id, 'FAKECODE-not-a-real-code');
    q.stdout.emit('data', Buffer.from('Error: plan not available for someone@exa')); q.stdout.emit('data', Buffer.from('mple.com\n')); q.emit('exit', 1);
    assert.strictEqual(m.L.view(s.job.id).error, 'Antigravity 沒登入成功：plan not available for （帳號）'); }
  // a new sign-in can be started: a new process, a new address
  const r2 = L.start();
  assert.ok(r2.ok && !r2.already && r2.job.id !== r.job.id && procs.length === 2);
});

test('why it did not hold: the board\'s words where it has them, agy\'s own line otherwise - whole, no log lines', () => {
  assert.deepStrictEqual(whyNot(BAD_CODE), { kind: 'code', text: 'Google 不接受這組代碼（貼錯、貼不完整，或放太久過期了）。再按一次登入，用新的連結重新來' });
  assert.deepStrictEqual(whyNot(NO_CODE), { kind: 'code', text: 'Antigravity 沒有收到代碼就結束了。再按一次登入' });
  assert.deepStrictEqual(whyNot(''), { kind: '', text: 'Antigravity 沒登入成功' });
  const other = whyNot('I1227 10:00:00.000000       1 x.go:1] starting\n\u001b[31mError: this account cannot use Antigravity yet\u001b[0m\nError: not signed in; run \'agy login\' to sign in\n');
  assert.deepStrictEqual(other, { kind: '', text: 'Antigravity 沒登入成功：this account cannot use Antigravity yet' });
  // no line marked as the error: the last thing it said
  assert.strictEqual(whyNot('something went wrong\n').text, 'Antigravity 沒登入成功：something went wrong');
  // two outputs: a line marked as the error wins over a last line, stderr's over stdout's
  assert.strictEqual(whyNot('just a note\n', 'Error: from stdout\n').text, 'Antigravity 沒登入成功：from stdout');
  assert.strictEqual(whyNot('Error: from stderr\n', 'Error: from stdout\n').text, 'Antigravity 沒登入成功：from stderr');
  assert.strictEqual(whyNot('just a note\n', 'said on stdout\n').text, 'Antigravity 沒登入成功：just a note');
  assert.deepStrictEqual(whyNot('', BAD_CODE), whyNot(BAD_CODE), 'a refusal the board knows, on either output');
  // a long line is kept to 300 characters, not 200 (a sentence cut at 200 was asked about: "他寫這個是什麼意思")
  assert.strictEqual(whyNot('Error: ' + 'x'.repeat(500)).text.length, 'Antigravity 沒登入成功：'.length + 300);
});

test('it ends without a code having been sent, never starts, or is cancelled: said, and never read as signed in', () => {
  // ended by itself while the address was shown
  let m = make(), r = m.L.start(), p = m.procs[0];
  shown(m.L, p); p.stderr.emit('data', Buffer.from(NO_CODE)); p.emit('exit', 1);
  assert.deepStrictEqual([m.L.view(r.job.id).state, m.L.view(r.job.id).error], ['failed', 'Antigravity 沒有收到代碼就結束了。再按一次登入']);
  // the program is not there after all
  m = make(); r = m.L.start(); m.procs[0].emit('error', Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' }));
  assert.deepStrictEqual([m.L.view(r.job.id).state, m.L.view(r.job.id).error], ['failed', '找不到 agy 指令']);
  // not installed: no job at all
  m = make({ agyBin: () => null }); r = m.L.start();
  assert.deepStrictEqual(r, { ok: false, error: '這台電腦還沒裝 Antigravity CLI' });
  // spawn itself throws
  m = make({ spawn: () => { throw new Error('nope'); } }); r = m.L.start();
  assert.deepStrictEqual([r.job.state, r.job.error], ['failed', '開不了 Antigravity 登入：nope']);
  // cancelled while waiting: its input is closed and it is stopped; what it prints afterwards changes nothing
  m = make(); r = m.L.start(); p = m.procs[0]; shown(m.L, p);
  const c = m.L.cancel(r.job.id);
  assert.deepStrictEqual([c.ok, c.job.state, p.ended, p.killed], [true, 'cancelled', 1, 1]);
  p.emit('exit', 0);
  assert.strictEqual(m.L.view(r.job.id).state, 'cancelled');
  assert.strictEqual(m.signed(), 0);
  assert.deepStrictEqual(m.L.cancel('nope'), { ok: false, error: '沒有這個登入' });
});

test('no address within a minute and a half, or no end within twelve: stopped and said so', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let m = make(), r = m.L.start(), p = m.procs[0];
  t.mock.timers.tick(90 * 1000);
  assert.deepStrictEqual([m.L.view(r.job.id).state, m.L.view(r.job.id).kind, p.killed], ['failed', 'timeout', 1]);
  assert.match(m.L.view(r.job.id).error, /一分半鐘內沒有給登入連結/);
  m = make(); r = m.L.start(); p = m.procs[0]; shown(m.L, p);
  t.mock.timers.tick(90 * 1000);
  assert.strictEqual(m.L.view(r.job.id).state, 'waiting', 'the address is there: the short limit is over');
  t.mock.timers.tick(12 * 60 * 1000);
  assert.deepStrictEqual([m.L.view(r.job.id).state, m.L.view(r.job.id).kind, p.killed], ['failed', 'timeout', 1]);
  assert.match(m.L.view(r.job.id).error, /太久沒有完成登入/);
});

test('agy asks which plan after the code: one plan is answered by the board itself, and no address is shown', () => {
  const { L, procs, signed } = make();
  const r = L.start(), p = procs[0];
  shown(L, p); L.code(r.job.id, '4/0AbCd');
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n']);
  // the question in pieces, cut inside the list: nothing is answered until the line asking for the number is there
  const q = askPlan(['Antigravity Starter Quota']);
  p.stdout.emit('data', Buffer.from(q.slice(0, 60)));
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n']);
  p.stdout.emit('data', Buffer.from(q.slice(60)));
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n', '1\n'], 'the one plan there is: chosen, as one line');
  let v = L.view(r.job.id);
  assert.strictEqual(v.state, 'checking');
  assert.deepStrictEqual(Object.keys(v).sort(), ['error', 'id', 'kind', 'note', 'provider', 'state', 'url'], 'no list to choose from: the view is Gemini\'s');
  assert.ok(!JSON.stringify(v).includes('example.com'), 'the address agy named is not in the view');
  assert.ok(!JSON.stringify([...L.jobs.values()].map((j) => [j.ask, j.plans])).includes('example.com'), 'nor kept');
  assert.strictEqual(L.plan(r.job.id, 1).ok, false, 'nothing to choose');
  p.stdout.emit('data', Buffer.from('Signed in as someone@example.com (Antigravity Starter Quota).\n'));
  p.emit('exit', 0);
  v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.error, signed()], ['done', '', 1]);
  assert.ok(!JSON.stringify(v).includes('example.com'));
  // the same question on its other output (which of the two it comes on was not told apart): answered the same
  const m = make(), r2 = m.L.start(), p2 = m.procs[0];
  shown(m.L, p2); m.L.code(r2.job.id, 'abc');
  p2.stderr.emit('data', Buffer.from(askPlan(['Antigravity Starter Quota']).replace(/\n/g, '\r\n')));
  assert.deepStrictEqual(p2.wrote, ['abc\n', '1\n']);
  // asked again after the board's answer: not answered a second time by itself - the page is shown the list
  p2.stderr.emit('data', Buffer.from('\n' + askPlan(['Antigravity Starter Quota'])));
  assert.deepStrictEqual(p2.wrote, ['abc\n', '1\n']);
  assert.deepStrictEqual([m.L.view(r2.job.id).state, m.L.view(r2.job.id).plans], ['plan', [{ n: 1, name: 'Antigravity Starter Quota' }]]);
  // it ends some other way after the question: what is said carries no address
  p2.stderr.emit('data', Buffer.from('Error: plan not available for someone@example.com\n')); p2.emit('exit', 1);
  assert.deepStrictEqual([m.L.view(r2.job.id).state, m.L.view(r2.job.id).error], ['failed', 'Antigravity 沒登入成功：plan not available for （帳號）']);
  assert.strictEqual(m.signed(), 0);
});

test('more than one plan: the page is given the list, and only a number on it is passed to agy', () => {
  const { L, procs, signed } = make();
  const r = L.start(), p = procs[0];
  // before the code is sent there is nothing to choose, whatever is printed
  p.stdout.emit('data', Buffer.from(askPlan(['A', 'B'])));
  assert.strictEqual(L.view(r.job.id).state, 'starting');
  shown(L, p);
  assert.strictEqual(L.plan(r.job.id, 1).error, '現在沒有要選的方案');
  L.code(r.job.id, '4/0AbCd');
  p.stdout.emit('data', Buffer.from(askPlan(['Antigravity Starter Quota', 'Google AI Pro'])));
  let v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.plans], ['plan', [{ n: 1, name: 'Antigravity Starter Quota' }, { n: 2, name: 'Google AI Pro' }]]);
  assert.deepStrictEqual(Object.keys(v).sort(), ['error', 'id', 'kind', 'note', 'plans', 'provider', 'state', 'url']);
  assert.ok(!JSON.stringify(v).includes('example.com'), 'the address agy named is not in the view');
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n'], 'nothing chosen for the user');
  assert.ok(L.active() && L.active().id === r.job.id, 'still the sign-in under way');
  assert.strictEqual(L.code(r.job.id, 'again').error, '代碼已經通過了，現在要選方案');
  // a number that is not on the list, or not a number: refused, and nothing reaches agy
  for (const bad of [3, 0, -1, 1.5, '3', 'q', '', '1; rm', null, undefined, {}]) {
    const x = L.plan(r.job.id, bad);
    assert.deepStrictEqual([x.ok, x.error], [false, '沒有這個方案，從清單裡選一個'], JSON.stringify(bad));
  }
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n']);
  assert.strictEqual(L.view(r.job.id).state, 'plan');
  const ok = L.plan(r.job.id, '2');
  assert.ok(ok.ok && ok.job.state === 'checking' && ok.job.plans === undefined, JSON.stringify(ok));
  assert.deepStrictEqual(p.wrote, ['4/0AbCd\n', '2\n']);
  assert.strictEqual(L.plan(r.job.id, 1).ok, false, 'one choice a question');
  p.emit('exit', 0);
  assert.deepStrictEqual([L.view(r.job.id).state, signed()], ['done', 1]);
  assert.deepStrictEqual(L.plan(r.job.id, 1), { ok: false, error: '這個登入已經結束，請重新按登入' });
  // cancelled while the plan is being chosen: stopped as at any other moment
  const m = make(), r2 = m.L.start(), p2 = m.procs[0];
  shown(m.L, p2); m.L.code(r2.job.id, 'abc'); p2.stdout.emit('data', Buffer.from(askPlan(['A', 'B'])));
  const c = m.L.cancel(r2.job.id);
  assert.deepStrictEqual([c.job.state, c.job.plans, p2.killed], ['cancelled', undefined, 1]);
  assert.strictEqual(m.L.active(), null);
});

test('the plans in agy\'s question: read only when the whole question is there', () => {
  assert.deepStrictEqual(plansIn(askPlan(['Antigravity Starter Quota'])), [{ n: 1, name: 'Antigravity Starter Quota' }]);
  assert.deepStrictEqual(plansIn('Select a plan for someone@example.com:\n  1. A\n'), [], 'the line asking for the number is not there yet');
  assert.deepStrictEqual(plansIn('Enter plan number (1-1, or q to cancel): '), []);
  assert.deepStrictEqual(plansIn(''), []);
  assert.deepStrictEqual(plansIn(askPlan(['A', 'B', 'C']).replace(/\n/g, '\r\n')).map((x) => x.n), [1, 2, 3]);
  // a plan's name is cut at 80 characters and carries no address
  assert.deepStrictEqual(plansIn(askPlan(['x'.repeat(200)]))[0].name.length, 80);
  assert.strictEqual(plansIn(askPlan(['Plan of someone@example.com']))[0].name, 'Plan of （帳號）');
});
