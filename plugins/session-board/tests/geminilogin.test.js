'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/geminilogin.test.js
// Signing Gemini in from the board (lib/geminilogin.js, 2026-12-26): `gemini --acp` is asked to run Google's sign-in
// with NO_BROWSER set, so it prints an address and reads the code from its input instead of opening a browser on this
// computer. A fake process stands in; what it prints is what Gemini CLI 0.74.1 printed (the address shortened).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { GeminiLogin, whyNot, plain, METHOD } = require('../lib/geminilogin');

const URL1 = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode&access_type=offline&scope=a%20b&state=one&client_id=x.apps.googleusercontent.com';
const URL2 = URL1.replace('state=one', 'state=two');
// between the protocol's lines, with the terminal's own control codes around it; the prompt has no line end
const ask = (url) => '\u001b[?25l\u001b[2K\nPlease visit the following URL to authorize the application:\n\n' + url + '\n\n\u001b[?25hEnter the authorization code: ';
// Google's sentence for an account it will not serve, whole (measured 2026-12-27, Gemini CLI 0.74.1), and what the board says for it
const GOOGLE = 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n\nIf you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/docs/get-started/authentication/#set-gcp';
const REF = 'Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。個人的 Google 帳號（免費、Google AI Pro、Ultra）：Google 已經不讓個人登入 Gemini CLI，要個人改用另一套產品 Antigravity，看板也接得上：關掉這裡，在「＋ 加入帳號」改加「Antigravity」方案，用同一個 Google 帳號登入；要繼續用 Gemini CLI 就改加「Gemini · API key」方案（用付費的 Gemini API 金鑰）。公司或學校的帳號（要有 Gemini Code Assist 授權）：要指定 Google Cloud 專案，在下面填專案 ID（已經填了就確認有沒有填對），再按「用這個專案再登入」。要換另一個 Google 帳號登入，看板目前還做不到：Gemini 會沿用這台電腦上次登入的那個帳號。';
const INIT = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key' }, { id: 'vertex-ai' }, { id: 'gateway' }] } }) + '\n';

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
  let signed = 0; const ids = [];
  const L = new GeminiLogin(Object.assign({
    geminiBin: () => 'C:/x/gemini.cmd',
    spawnPlan: (bin, args) => ({ file: 'cmd.exe', args: ['/d', '/s', '/c', bin].concat(args), opts: { windowsVerbatimArguments: true } }),
    env: () => ({ PATH: 'p', GOOGLE_CLOUD_PROJECT: 'my-team-123' }), cwd: () => 'C:/home',
    spawn, platform: 'linux', onSignedIn: (id) => { signed++; ids.push(id); },
  }, o));
  return { L, calls, procs, signed: () => signed, ids };
}
const sent = (p) => p.wrote.filter((s) => s[0] === '{').map((s) => JSON.parse(s));

test('start: Gemini over ACP with no browser, asked for the Google sign-in; the address it prints is shown and a code can be sent', () => {
  const { L, calls, procs } = make();
  const r = L.start();
  assert.ok(r.ok && r.job.state === 'starting' && r.job.provider === 'gemini' && r.job.url === '', JSON.stringify(r));
  assert.strictEqual(calls[0].file, 'cmd.exe');
  assert.deepStrictEqual(calls[0].args.slice(-2), ['--acp', '--skip-trust']);
  assert.strictEqual(calls[0].opts.windowsVerbatimArguments, true, 'the plan\'s own options are kept');
  assert.strictEqual(calls[0].opts.env.NO_BROWSER, 'true', 'no browser is opened on this computer');
  assert.strictEqual(calls[0].opts.env.GOOGLE_CLOUD_PROJECT, 'my-team-123', 'the project handed in rides along');
  assert.strictEqual(calls[0].opts.cwd, 'C:/home');
  const p = procs[0];
  assert.deepStrictEqual(sent(p).map((m) => m.method), ['initialize']);
  assert.strictEqual(L.code(r.job.id, 'abc').ok, false, 'no code before the address is there');
  p.stdout.emit('data', Buffer.from(INIT));
  assert.deepStrictEqual(sent(p).map((m) => [m.method, m.params && m.params.methodId]).pop(), ['authenticate', METHOD]);
  // the address comes in pieces, cut in the middle of it
  const text = ask(URL1);
  p.stdout.emit('data', Buffer.from(text.slice(0, 90)));
  assert.strictEqual(L.view(r.job.id).state, 'starting', 'not shown until the prompt for the code is there');
  p.stdout.emit('data', Buffer.from(text.slice(90)));
  const v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.url, v.note, v.error], ['waiting', URL1, '', '']);
  assert.ok(!/\u001b/.test(v.url), 'no control codes left');
  // the code goes to Gemini's input as one line, and is in nothing the page is given
  const c = L.code(r.job.id, '  4/0AbCdEf-ghi_JKL  ');
  assert.ok(c.ok && c.job.state === 'checking');
  assert.strictEqual(p.wrote[p.wrote.length - 1], '4/0AbCdEf-ghi_JKL\n');
  assert.ok(!JSON.stringify(L.view(r.job.id)).includes('AbCdEf'));
  assert.strictEqual(L.code(r.job.id, 'again').ok, false, 'one code at a time');
  // Gemini echoes the code, then answers
  p.stdout.emit('data', Buffer.from('4/0AbCdEf-ghi_JKL\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }) + '\n'));
  assert.strictEqual(L.view(r.job.id).state, 'done');
  assert.ok(p.killed >= 1 && p.ended >= 1, 'Gemini is not left running');
});

test('a code Google refuses: the new address replaces the old one, with a note that it is the last try; then the failure in plain words', () => {
  const { L, procs, signed } = make();
  const r = L.start(), p = procs[0];
  p.stdout.emit('data', INIT + ask(URL1));
  assert.ok(L.code(r.job.id, 'wrong-code').ok);
  p.stderr.emit('data', 'Failed to authenticate with authorization code:invalid_grant\n');
  p.stdout.emit('data', 'wrong-code\n' + ask(URL2));
  let v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.url], ['waiting', URL2]);
  assert.match(v.note, /Google 不接受.*最後一次/);
  assert.ok(L.code(r.job.id, 'wrong-again').ok);
  assert.strictEqual(L.view(r.job.id).note, '', 'the note goes once the next code is sent');
  p.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Failed to authenticate with user code.' } }) + '\n');
  v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.kind], ['failed', 'code']);
  assert.match(v.error, /代碼兩次都沒通過/);
  assert.strictEqual(signed(), 0);
  assert.ok(p.killed >= 1);
  assert.strictEqual(L.code(r.job.id, 'x').ok, false, 'over');
});

test('why a sign-in did not hold: the project a company or Code Assist account needs is asked for; anything else is said as Gemini said it', () => {
  assert.strictEqual(whyNot('This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var. See https://x').kind, 'project');
  // (whether Google's page comes a second time depends on the CLI's settings - read in its source, 0.74.1: neither is promised)
  const needs = whyNot('This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.').text;
  assert.match(needs, /在下面填專案 ID，再按一次登入。剛才在 Google 登入的多半還留著，不用再登入一次；如果又出現登入連結，就照著再做一次$/);
  assert.doesNotMatch(needs, /就會完成|Google 那邊已經登入好了/);
  assert.strictEqual(whyNot('Invalid Google Cloud Project ID: "123456". The GOOGLE_CLOUD_PROJECT ...').kind, 'project');
  assert.match(whyNot('Invalid Google Cloud Project ID: "123456".').text, /不是全是數字的專案編號/);
  // (a tier Google will not serve: a personal account gets this too, so it is not said as "a project is missing" - review 2026-12-27)
  assert.strictEqual(whyNot('Your account is not eligible for this tier').kind, 'refused');
  assert.strictEqual(whyNot('IneligibleTierError: no tier for this account').kind, 'refused');
  assert.strictEqual(whyNot('Authentication timed out').kind, 'timeout');
  // an account Google will not serve (its own sentence, whole, as Gemini CLI 0.74.1 handed it back 2026-12-27): said in
  // the reader's words for both accounts it is the answer to, none of the English, with the field for the project
  const refused = whyNot(GOOGLE);
  // (a kind of its own: the page gives the field for the project, and nothing says "a project is missing" of it)
  assert.deepStrictEqual(refused, { kind: 'refused', text: REF });
  assert.doesNotMatch(refused.text, /This client|no longer supported|If you are using|GOOGLE_CLOUD_PROJECT/, 'none of Google\'s sentence, cut or whole');
  assert.doesNotMatch(refused.text, /再試一次/, 'signing in again with another account is not offered: Gemini keeps the refused sign-in');
  assert.deepStrictEqual(whyNot(GOOGLE.slice(0, 200)), refused, 'cut at 200 characters, as the page once showed it');
  assert.deepStrictEqual(whyNot('To continue using Gemini, please migrate to the Antigravity suite of products'), refused, 'the second sentence alone is known too');
  // ...whatever else the same answer carries: the words of the lines below do not take it
  for (const more of ['IneligibleTierError: ', 'Your account is not eligible. ', 'Failed to authenticate with user code. ', 'Authentication timed out. ']) assert.deepStrictEqual(whyNot(more + GOOGLE), refused, more);
  assert.match(whyNot('Your account is not eligible for this tier').text, /個人的 Google 帳號，不管免費、Google AI Pro 還是 Ultra，都已經不能用.*再按「用這個專案再登入」；個人的帳號改加「Antigravity」方案，或「Gemini · API key」方案$/, 'the older answer says the same of personal accounts');
  assert.deepStrictEqual(whyNot('quota backend exploded'), { kind: '', text: 'Gemini 沒登入成功：quota backend exploded' });
  assert.deepStrictEqual(whyNot(''), { kind: '', text: 'Gemini 沒登入成功' });
  const { L, procs } = make();
  const r = L.start();
  procs[0].stdout.emit('data', INIT + ask(URL1));
  L.code(r.job.id, 'good');
  procs[0].stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.' } }) + '\n');
  assert.deepStrictEqual([L.view(r.job.id).state, L.view(r.job.id).kind], ['failed', 'project']);
});

test('Google will not serve this account: the sign-in ends failed with the reason in the reader\'s words, however Gemini says it', () => {
  // answered at once, the kept sign-in refused (as measured): no address was ever shown
  let x = make(), r = x.L.start();
  x.procs[0].stdout.emit('data', INIT + JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: GOOGLE } }) + '\n');
  let v = x.L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.kind, v.error, v.url], ['failed', 'refused', REF, '']);
  assert.strictEqual(x.signed(), 0, 'not signed in: the board is not told it was');
  assert.ok(x.procs[0].killed >= 1, 'Gemini is not left running');
  // after a code was sent
  x = make(); r = x.L.start();
  x.procs[0].stdout.emit('data', INIT + ask(URL1)); x.L.code(r.job.id, 'good');
  x.procs[0].stdout.emit('data', 'good\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: GOOGLE } }) + '\n');
  v = x.L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.kind, v.error], ['failed', 'refused', REF]);
  // Gemini ends by itself, the failed request printed as an object: the sentence in pieces over several lines, more after it
  const printed = "Ripgrep is not available. Falling back to GrepTool.\nError handling request {\n  jsonrpc: '2.0',\n  id: 2,\n  method: 'authenticate',\n  params: { methodId: 'oauth-personal' }\n} {\n  code: -32000,\n  message: 'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\\n' +\n    '\\n' +\n    'If you are using a Google Cloud or Enterprise account, ensure the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID environment variable is set to your Google Cloud Project ID. See https://geminicli.com/docs/get-started/authentication/#set-gcp',\n  data: undefined\n}\n    at Error: stack line\n";
  for (const said of [printed, 'noise\nTo continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google\n']) {
    x = make(); r = x.L.start();
    x.procs[0].stdout.emit('data', INIT + ask(URL1));
    x.procs[0].stderr.emit('data', said);
    x.procs[0].emit('exit', 1);
    v = x.L.view(r.job.id);
    assert.deepStrictEqual([v.state, v.kind, v.error], ['failed', 'refused', REF], said.slice(0, 40));
  }
});

test('Gemini answers at once (the Google sign-in was already kept): done with no address ever shown', () => {
  const { L, procs, signed, ids } = make();
  const r = L.start();
  procs[0].stdout.emit('data', INIT + JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }) + '\n');
  assert.deepStrictEqual([L.view(r.job.id).state, L.view(r.job.id).url], ['done', '']);
  assert.strictEqual(signed(), 1, 'the board is told, so it asks Gemini again whether it is signed in');
  assert.deepStrictEqual(ids, [r.job.id], 'and which sign-in it was: the plan that one was to add is the one added');
});

test('what cannot go on: no Gemini, a Gemini with no Google sign-in, one that will not start, one that ends by itself', () => {
  assert.deepStrictEqual(make({ geminiBin: () => null }).L.start(), { ok: false, error: '這台電腦還沒裝 Gemini CLI' });
  let x = make(), r = x.L.start();
  x.procs[0].stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 1, result: { authMethods: [{ id: 'gemini-api-key' }] } }) + '\n');
  assert.match(x.L.view(r.job.id).error, /沒有提供 Google 帳號登入/);
  x = make(); r = x.L.start();
  x.procs[0].stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'bad protocol' } }) + '\n');
  assert.match(x.L.view(r.job.id).error, /bad protocol/);
  x = make({ spawn: () => { throw new Error('EPERM nope'); } }); r = x.L.start();
  assert.ok(r.ok && r.job.state === 'failed' && /開不了 Gemini 登入：EPERM nope/.test(r.job.error), JSON.stringify(r));
  x = make(); r = x.L.start();
  x.procs[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  assert.strictEqual(x.L.view(r.job.id).error, '找不到 gemini 指令');
  x = make(); r = x.L.start();
  x.procs[0].stdout.emit('data', INIT + ask(URL1));
  x.procs[0].stderr.emit('data', 'some noise\nError: This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.\n');
  x.procs[0].emit('exit', 1);
  assert.deepStrictEqual([x.L.view(r.job.id).state, x.L.view(r.job.id).kind], ['failed', 'project'], 'ended by itself: its last words say why');
});

test('a code is one run of characters: empty, with a space or a line break in it, or far too long is not passed on', () => {
  const { L, procs } = make();
  const r = L.start(), p = procs[0];
  p.stdout.emit('data', INIT + ask(URL1));
  const before = p.wrote.length;
  for (const bad of ['', '   ', 'two words', 'line\nbreak', 'tab\there', 'x'.repeat(2001), null, undefined]) assert.strictEqual(L.code(r.job.id, bad).ok, false, JSON.stringify(bad));
  assert.strictEqual(p.wrote.length, before, 'nothing written');
  assert.strictEqual(L.view(r.job.id).state, 'waiting');
  assert.strictEqual(L.code('nope', 'abc').ok, false);
});

test('one sign-in at a time; cancelled ends Gemini and says nothing went wrong; an ended one is kept a few minutes for a last look', () => {
  let now = 1000;
  const { L, procs, calls } = make({ now: () => now });
  const a = L.start(), b = L.start();
  assert.ok(b.already && b.job.id === a.job.id && calls.length === 1);
  procs[0].stdout.emit('data', INIT + ask(URL1));
  assert.strictEqual(L.active().id, a.job.id);
  const c = L.cancel(a.job.id);
  assert.deepStrictEqual([c.job.state, c.job.error], ['cancelled', '']);
  assert.ok(procs[0].killed >= 1 && procs[0].ended >= 1);
  procs[0].stdout.emit('data', ask(URL2));
  procs[0].emit('exit', 1);
  assert.strictEqual(L.view(a.job.id).state, 'cancelled', 'what a cancelled one prints or how it ends changes nothing');
  assert.strictEqual(L.active(), null);
  assert.strictEqual(L.cancel('nope').ok, false);
  const d = L.start();
  assert.ok(!d.already && d.job.id !== a.job.id && calls.length === 2);
  now += 6 * 60 * 1000;
  L.cancel(d.job.id); now += 6 * 60 * 1000; L.start();
  assert.strictEqual(L.view(a.job.id), null, 'swept');
});

test('plain: the terminal\'s control codes are taken out, the text is not', () => {
  assert.strictEqual(plain('\u001b[?25l\u001b[2Khello \u001b[94mworld\u001b[0m'), 'hello world');
  assert.strictEqual(plain(null), '');
});

// review 2026-12-26: a second address was always taken for "your code was refused" - also when no code had been sent
test('the address printed again with no code sent is no refused code: the new address, and no warning', () => {
  const { L, procs } = make();
  const r = L.start(), p = procs[0];
  p.stdout.emit('data', Buffer.from(INIT + ask(URL1)));
  p.stdout.emit('data', Buffer.from(ask(URL2)));
  let v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.url, v.note], ['waiting', URL2, ''], 'nothing was refused: nothing is said');
  // a code sent, then a new address: that one was refused
  assert.ok(L.code(r.job.id, 'abc').ok);
  p.stdout.emit('data', Buffer.from('abc\n' + ask(URL1)));
  v = L.view(r.job.id);
  assert.strictEqual(v.url, URL1);
  assert.ok(/不接受/.test(v.note) && /最後一次/.test(v.note), v.note);
  // printed once more with nothing sent in between: the warning that this is the last try still holds
  p.stdout.emit('data', Buffer.from(ask(URL2)));
  v = L.view(r.job.id);
  assert.strictEqual(v.url, URL2);
  assert.ok(/最後一次/.test(v.note), 'the warning stays');
  L.cancel(r.job.id);
});

// review 2026-12-26: a Gemini that gives neither an address nor an answer left the panel reading "asking Gemini for
// the address" for the whole twelve minutes
test('no address in a minute and a half: given up, Gemini ended, and said so; one that gave its address has the long time', (t) => {
  const { START_MS, LOGIN_MS } = require('../lib/geminilogin');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let { L, procs } = make();
  let r = L.start(), p = procs[0];
  p.stdout.emit('data', Buffer.from(INIT));
  t.mock.timers.tick(START_MS - 10);
  assert.strictEqual(L.view(r.job.id).state, 'starting');
  t.mock.timers.tick(20);
  let v = L.view(r.job.id);
  assert.deepStrictEqual([v.state, v.kind], ['failed', 'timeout']);
  assert.ok(/沒有給登入連結/.test(v.error) && /再試一次/.test(v.error), v.error);
  assert.ok(p.killed >= 1, 'not left running');
  ({ L, procs } = make());
  r = L.start(); p = procs[0];
  p.stdout.emit('data', Buffer.from(INIT + ask(URL1)));
  t.mock.timers.tick(START_MS + 10);
  assert.strictEqual(L.view(r.job.id).state, 'waiting', 'the address is there: the code may take its time');
  t.mock.timers.tick(LOGIN_MS);
  assert.strictEqual(L.view(r.job.id).state, 'failed');
});

// Not Windows, a real spawn: Gemini is started in a group of its own, so ending it ends what it started too
// (lib/codexlogin.js killTree; tests/whoami.test.js has the ending). A made-up process is never marked.
test('a made-up process is not started detached or marked for ending by number', () => {
  const { L, calls, procs } = make();   // (platform linux, a spawn of the test's own)
  const r = L.start();
  assert.strictEqual(calls[0].opts.detached, undefined);
  assert.strictEqual(procs[0]._boardGroup, undefined);
  L.cancel(r.job.id);
});
