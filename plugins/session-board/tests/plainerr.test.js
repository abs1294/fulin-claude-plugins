'use strict';
require('./_nocli');
const test = require('node:test');
const assert = require('node:assert');
const { plain, failText } = require('../lib/plainerr');

test('what a failed command said, whole: the error it could not print, and nothing cut off first', () => {
  // not there at all: nothing printed, only the error says so
  const spawnErr = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  assert.match(plain(failText(spawnErr, '', '')), /^找不到要用的指令/);
  // stopped for taking too long: said, not "Command failed"
  const killed = Object.assign(new Error('Command failed: node x.js\n'), { killed: true, signal: 'SIGTERM' });
  assert.match(plain(failText(killed, '', 'some output')), /^跑太久/);
  // a long crash: its error line kept although far from the end
  const frames = Array.from({ length: 30 }, (_, i) => '    at frame' + i + ' (C:\\x\\update-all.js:' + i + ':5)').join('\n');
  const crash = 'C:\\x\\update-all.js:3\n  thing.go();\n        ^\n\nTypeError: thing.go is not a function\n' + frames + '\n\nNode.js v22.16.0';
  assert.ok(crash.length > 600);
  assert.strictEqual(plain(failText(Object.assign(new Error('Command failed: node update-all.js\n' + crash), { code: 1 }), '', crash)), 'TypeError: thing.go is not a function');
  // a stack alone says nothing to show: the caller says it failed
  assert.strictEqual(plain('    at a (x.js:1:1)\n\nNode.js v22.16.0'), '');
});

test('the cause behind "fetch failed", in a [cause]: line or a code field; a full path to claude; a silent exit', () => {
  const ff = (cause) => 'TypeError: fetch failed\n    at node:internal/deps/undici/undici:13510:13\n  [cause]: ' + cause;
  assert.match(plain(ff('Error: self-signed certificate in certificate chain')), /^連線的憑證驗證不過/);
  // what is behind "fetch failed" decides, not "fetch failed" itself (review 2026-11-30)
  assert.match(plain(ff('ConnectTimeoutError: Connect Timeout Error (attempted address: github.com:443, timeout: 10000ms)')), /^跑太久/);
  assert.match(plain(ff('Error: ETIMEDOUT')), /^跑太久/);
  assert.match(plain(ff('Error: getaddrinfo ENOTFOUND github.com')), /^連不上要連的地方.*ENOTFOUND github\.com/);
  // only "fetch failed", what failed in a cause no rule names: still the network, the cause line shown
  assert.strictEqual(plain(ff('Error: something unusual')), '連不上要連的地方（網路，或對方的伺服器）。網路通了再試一次（原文：[cause]: Error: something unusual）');
  // a crash placed in Node's own code: the source line under node:internal/…:N is not its error
  assert.strictEqual(plain('node:internal/url:816\n    href = bindingUrl.parse(input, base, true);\n                      ^\n\nTypeError: Failed to parse URL from not a url\n    at fetch (node:internal/deps/undici/undici:13510:13)\n\nNode.js v22.16.0'), 'TypeError: Failed to parse URL from not a url');
  assert.match(plain("Error: connect failed\n    at x (y.js:1:1) {\n  code: 'ETIMEDOUT'\n}"), /^跑太久.*connect failed · ETIMEDOUT/);
  const full = Object.assign(new Error('spawn C:\\Program Files\\Claude\\claude.exe ENOENT'), { code: 'ENOENT' });
  assert.match(plain(failText(full, '', '')), /^找不到要用的指令/);
  assert.strictEqual(plain(failText(Object.assign(new Error('Command failed: node x.js'), { code: 2 }), '', '')), 'Error: 指令結束碼 2，沒有印出原因');
  // the one-press update: stopped while it had printed a line of progress - said as stopped, not as that line
  const Plugins = require('../lib/plugins');
  const r = Plugins.updateResult('', 1, failText(Object.assign(new Error('Command failed: node update-all.js'), { killed: true, signal: 'SIGTERM', code: null }), '', 'Checking marketplace fulin-plugins...'));
  assert.match(r.error, /^跑太久/);
  // the real error on stdout, only progress on stderr: both read (review 2026-11-30)
  assert.match(Plugins.updateResult('Error: EBUSY: resource busy or locked, rename', 1, 'Checking marketplace fulin-plugins...').error, /^檔案被占用/);
  // git over ssh: the ssh: line says why, before its fatal line
  assert.match(plain('ssh: connect to host github.com port 22: Connection timed out\nfatal: Could not read from remote repository.'), /^跑太久/);
  // whoever refused is not guessed to be GitHub (review 2026-11-30: the marketplace or the claude service say these too)
  for (const t of ['Error: Authentication failed for the marketplace', 'Error: rate limit exceeded, retry later']) assert.doesNotMatch(plain(t), /GitHub/, t);
  // too many requests and no right to it: each its own way out
  assert.match(plain('Error: rate limit exceeded, retry later'), /^對方說要求太頻繁：過一陣子再試/);
  assert.match(plain("fatal: unable to access 'https://x/': The requested URL returned error: 429"), /^對方說要求太頻繁/);
  assert.match(plain("fatal: unable to access 'https://x/': The requested URL returned error: 403"), /^對方拒絕了：多半是沒有權限/);
  // the status however it is written
  for (const [t, re] of [['Error: Request failed with status 429', /^對方說要求太頻繁/], ['Error: statusCode: 429', /^對方說要求太頻繁/], ['Error: status code 429', /^對方說要求太頻繁/],
    ['Error: HTTP error 403 Forbidden', /^對方拒絕了/], ['Error: status code 403', /^對方拒絕了/], ['Error: statusCode 401', /^對方不給拿/], ['Error: Request failed with status 4290 bytes', /^Error: Request failed/]]) {
    assert.match(plain(t), re, t);
  }
  // a local service it could not reach is not GitHub
  assert.doesNotMatch(plain('Error: Failed to connect to the agent socket'), /GitHub/);
  // "fetch failed" shows its own [cause], not one of an earlier error
  assert.match(plain('Error: cache\n  [cause]: Error: cache miss detail\nTypeError: fetch failed\n  [cause]: Error: odd thing'), /odd thing）$/);
  // … and not one of a later error when it has none of its own
  assert.match(plain('TypeError: fetch failed\nError: other\n  [cause]: Error: odd thing of the other one'), /原文：TypeError: fetch failed）$/);
  // a connection is never guessed to be GitHub's; one to this computer itself is said as that (review 2026-11-30)
  for (const t of ['Error: connect ECONNREFUSED 127.0.0.1:7890', 'Error: connect ECONNRESET ::1 localhost:8080', 'Failed to connect to localhost port 7890 after 0 ms: Connection refused']) {
    assert.match(plain(t), /^連不上這台電腦上的某個服務/, t);
  }
  for (const t of ['Error: connect ECONNREFUSED 140.82.112.3:443', 'ssh: connect to host github.com port 22: Connection refused\nfatal: Could not read from remote repository.']) {
    assert.match(plain(t), /^連不上要連的地方/, t);
  }
  for (const t of ['Error: connect ECONNREFUSED 127.0.0.1:7890', 'fatal: unable to access x: Could not resolve host: github.com']) assert.doesNotMatch(plain(t), /GitHub/, t);
  // as git 2.56 and Node 22 really print them (review 2026-11-30): a dead proxy on this computer, ::1, a socket path after
  // the code - local; a pipe in a busy file, a remote host named localhost-something - not
  const ua2 = "fatal: unable to access 'https://github.com/octocat/Hello-World.git/': ";
  for (const t of [ua2 + 'Failed to connect to github.com:443 over proxy 127.0.0.1 after 16 ms: Could not connect to server',
    ua2 + 'Failed to connect to github.com:443 over proxy localhost after 3 ms: Could not connect to server',
    'TypeError: fetch failed\n  [cause]: Error: connect ECONNREFUSED ::1:7899', 'Error: connect ENOENT C:/nonexist/agent.sock',
    'Error: connect ECONNREFUSED /run/agent.sock', 'Error: connect ECONNREFUSED 127.0.1.1:7890', 'Error: connect ENOENT \\\\.\\pipe\\docker_engine']) {
    assert.match(plain(t), /^連不上這台電腦上的某個服務/, t);
  }
  assert.match(plain('Error: connect ECONNREFUSED 52.1.1.1:443 localhost-proxy.corp.com'), /^連不上要連的地方/);
  // the address git was asked for is not where it went: words like localhost in its path are not this computer
  for (const t of ["fatal: unable to access 'http://example.com:81/localhost/repo.git/': Failed to connect to example.com:81 after 21290 ms: Could not connect to server",
    "fatal: unable to access 'http://example.com:81/u/127.0.0.1-tools.git/': Failed to connect to example.com:81 after 21328 ms: Could not connect to server",
    "fatal: unable to access 'https://github.com/localhost/x.git/': Failed to connect to github.com:443 over proxy example.com after 21292 ms: Could not connect to server",
    'fatal: unable to access x: Failed to connect to my.sock.example.com port 443 after 9 ms: Could not connect to server',
    'fatal: unable to access x: Failed to connect to 127.0.0.1-tools.example.com port 443 after 9 ms: Could not connect to server',
    'request to https://auth.example.com?next=localhost failed, reason: connect ECONNREFUSED 10.0.0.1:443', 'connect ECONNREFUSED http://localhost@example.com/x',
    'connect ECONNREFUSED https://example.com?x=a@localhost']) {
    assert.match(plain(t), /^連不上要連的地方/, t);
  }
  for (const t of ['request to http://localhost:3000/ failed, reason: connect ECONNREFUSED 127.0.0.1:3000', 'Error: connect ECONNREFUSED http://127.0.0.1:7890', 'Error: ECONNREFUSED ws://localhost:9222/devtools',
    'Error: connect ECONNREFUSED unix:///var/run/docker.sock', 'Error: connect ENOENT file:///tmp/agent.sock', "fatal: unable to access 'http://localhost:3000/me/r.git/': Failed to connect to localhost port 3000 after 2 ms: Could not connect to server"]) {
    assert.match(plain(t), /^連不上這台電腦上的某個服務/, t);
  }
  assert.match(plain('Error: EBUSY: resource busy or locked (handle \\\\.\\pipe\\foo)'), /^檔案被占用/);
  for (const t of [ua2 + 'Failed to connect to github.com:443 after 21045 ms: Could not connect to server', ua2 + 'Recv failure: Connection reset by peer', ua2 + 'OpenSSL SSL_read: SSL_ERROR_SYSCALL, errno 10054']) {
    assert.match(plain(t), /^連不上要連的地方/, t);
  }
  assert.match(plain('git@github.com: Permission denied (publickey,password).\nfatal: Could not read from remote repository.'), /^對方不給拿/);
  // git over ssh refused the key: its own line, before the fatal one
  assert.match(plain('git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), /^對方不給拿/);
  // at most the length asked for, the … counted
  assert.strictEqual(plain('x'.repeat(500)).length, 200);
});

test('the line shown when no cause is named: an error line, not a remote: note or a hint', () => {
  assert.strictEqual(plain('remote: Enumerating objects: 5, done.\nerror: unable to unlink old \'a.txt\'\nfatal: something else'), "error: unable to unlink old 'a.txt'");
  assert.strictEqual(plain('C:\\dir with space\\t.js:1\nthrow "plain string thrown"\n^\nplain string thrown\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\n\nNode.js v22.16.0'), 'plain string thrown');
  assert.match(plain('npm error code EPERM\nnpm error Error: EPERM: operation not permitted, rename\nnpm error A complete log of this run can be found in: C:\\x.log'), /^檔案被占用/);
  assert.match(plain('Error: Marketplace file not found at C:\\U\\.claude\\plugins\\marketplaces\\m\\.claude-plugin\\marketplace.json'), /^外掛市集的清單檔/);
});

test('a failed command said in words, with the line that says so after them', () => {
  // (as git, claude and Node print them - git's "fatal: unable to access …:" comes before every HTTP status)
  const ua = "fatal: unable to access 'https://github.com/a/b/': ";
  const cases = [
    [ua + 'Could not resolve host: github.com', /^連不上要連的地方/],
    [ua + 'The requested URL returned error: 403', /^對方拒絕了/],
    [ua + 'The requested URL returned error: 401', /^對方不給拿/],
    [ua + 'SSL certificate problem: unable to get local issuer certificate', /^連線的憑證驗證不過/],
    ["remote: Repository not found.\nfatal: repository 'https://github.com/a/b/' not found", /^對方不給拿/],
    ['Error: connect ETIMEDOUT 140.82.112.3:443', /^跑太久/],
    ["Error: EBUSY: resource busy or locked, rename 'C:\\x'", /^檔案被占用/],
    ['Error: EPERM: operation not permitted, unlink', /^檔案被占用/],
    ['Plugin "foo" not found in marketplace "bar"', /^外掛市集裡找不到/],
    ["'claude' is not recognized as an internal or external command,\noperable program or batch file.", /^找不到要用的指令/],
    ['Error: spawn git ENOENT', /^找不到要用的指令/],
    ['Error: ENOSPC: no space left on device, write', /^磁碟空間不夠/],
  ];
  for (const [said, re] of cases) assert.match(plain(said), re, said);
  assert.match(plain(ua + 'The requested URL returned error: 403'), /（原文：fatal: unable to access .*403）$/);
});

test('a Node crash: its error line shown, not its version, and its stack not taken for a cause', () => {
  const crash = (msg, frames) => ['C:\\x\\update-all.js:12', '  const o = rows.length;', '            ^', '', msg, ...frames.map((f) => '    at ' + f), '', 'Node.js v22.16.0', ''].join('\n');
  // the stack says Timeout and the path says .claude: neither is what went wrong
  assert.strictEqual(plain(crash("TypeError: Cannot read properties of undefined (reading 'rows')", ['Timeout._onTimeout (C:\\x\\update-all.js:12:5)', 'listOnTimeout (node:internal/timers:588:17)'])), "TypeError: Cannot read properties of undefined (reading 'rows')");
  assert.strictEqual(plain(crash("Error: ENOENT: no such file or directory, open 'C:\\Users\\U\\.claude\\plugins\\x.json'", ['Object.openSync (node:fs:573:18)'])), "Error: ENOENT: no such file or directory, open 'C:\\Users\\U\\.claude\\plugins\\x.json'");
});

test('words that only look like a cause are not taken for one', () => {
  for (const t of ["error: pathspec 'docs/EPERM-notes.md' did not match any file(s) known to git", "error: unknown option 'timeout=30'", 'copied 403 files', 'opened C:\\Users\\U\\.git\\config: ENOENT']) {
    assert.doesNotMatch(plain(t), /^(檔案被占用|跑太久|對方|找不到要用的指令)/, t);
  }
  // nothing named: its error line, else its last line; nothing at all: nothing
  assert.strictEqual(plain('line one\nsomething odd happened\n\n'), 'something odd happened');
  assert.strictEqual(plain('working…\nerror: the thing broke\ncleaning up'), 'error: the thing broke');
  assert.strictEqual(plain(''), ''); assert.strictEqual(plain(null), '');
  assert.ok(plain('x'.repeat(500)).length <= 201);
});
