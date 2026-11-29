'use strict';
// What a command printed when it failed (git, claude, plugin-manager's scripts), said as what went wrong and what to do
// about it, with the line that says so after it (asked 2026-11-29: an update that failed showed the last 400 characters
// of whatever the command printed - "說白話"). Only the common causes are named; anything else is its own error line.
//
// Read line by line, not as one text (review 2026-11-30): a Node crash ends in "Node.js v22.16.0" after its stack, and
// the stack's own words ("at listOnTimeout", a path with .claude in it) were taken for causes; the line shown was the
// version. So: the lines that are messages (not a stack frame, the version, a ^ marker, the file:line a crash names and
// the source line under it, a field of the error object, npm's log notes); of those, the error lines when there are
// any; the causes tried in order, the most particular first (git puts "unable to access" before a 403 as before a lost
// network); the line shown is the one that matched, else the first error line, else the last message line.

// A connection that failed, and this computer's own addresses: two things looked for on the same line, each anywhere in
// it - not one pattern of a format and an order (review 2026-11-30: git's "Failed to connect to github.com:443 over proxy
// 127.0.0.1 … Could not connect to server", "connect ENOENT …agent.sock", ::1 all slipped past one; "localhost-proxy.corp
// .com" and a pipe in an EBUSY were caught by it)
const CONN_FAIL = /ECONNREFUSED|ECONNRESET|connect ENOENT|Failed to connect|Could(n't| not) connect to server|Connection (refused|reset)/i;
// (each address standing alone - nothing of a host name next to it: "127.0.0.1-tools.example.com" is a host out there,
// review 2026-11-30)
const LOCAL = /(^|[^\w.-])127\.\d+\.\d+\.\d+(?![\w.-])|(^|[^\w.-])localhost(?![\w.-])|(^|[^\w:])::1(?=$|[^\w:]|:\d)|(^|[^\w.-])0\.0\.0\.0(?![\w.-])|\\\\\.\\pipe\\|[\\/][^\s'"\\/]*\.sock\b/i;
// (looked for outside what the line quotes or links: git prints the whole address it was asked for - 'https://github.com/
// localhost/x.git/' - and the place it could not reach is after it; a path or name in that address is not where it went:
// review 2026-11-30. A socket only as a path - "/run/agent.sock" - not ".sock" inside a host name.)
// (an address outside quotes keeps its host - "connect ECONNREFUSED http://127.0.0.1:7890" is going to this computer -
// only its path goes; the host is the host alone - not a user@ before it, not a ?query or #part after it)
// (an address with no host - unix:///run/x.sock, file:///… - is left as it is: its path is where it goes)
const outsideAddresses = (l) => l.replace(/'[^']*'/g, "''").replace(/\b[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#\s'"]*@)?([^/?#\s'"]+)\S*/gi, ' $1 ');
const localConn = { test: (l) => CONN_FAIL.test(l) && LOCAL.test(outsideAddresses(l)) };

// An HTTP status, however a tool writes it: "HTTP 403", "HTTP error 403", "returned error: 403", "status 403",
// "statusCode: 403", "status code 403" (review 2026-11-30: only some of these had been taken)
const status = (n) => new RegExp('(HTTP( error)?|returned error:?|status( ?code)?:?|statusCode:?)\\s*' + n + '\\b', 'i');
const anyOf = (...res) => ({ test: (l) => res.some((re) => re.test(l)) });

const RULES = [
  [anyOf(status(401), /Authentication failed|could not read Username|Permission denied \(publickey[,)]|Repository not found|repository '[^']*' not found/i),
    '對方不給拿：要登入，或這個庫是私有的、已經不在了'],   // (not said to be GitHub's: a marketplace or the claude service says it too - review 2026-11-30),
  // (too many requests and no right to it are two things to do: each said on its own - review 2026-11-30)
  [anyOf(status(429), /rate limit|too many requests/i), '對方說要求太頻繁：過一陣子再試'],
  [status(403), '對方拒絕了：多半是沒有權限，要換一個有權限的帳號；也可能是要求太頻繁，過一陣子再試'],
  [/SSL certificate|certificate verify|self[- ]signed certificate|UNABLE_TO_VERIFY_LEAF_SIGNATURE|unable to get local issuer certificate/i,
    '連線的憑證驗證不過：公司網路的代理或防火牆常會這樣。換個網路，或請網管看一下'],
  // (a timeout before a lost network: "Connect Timeout" is not a host that is not there - review 2026-11-30)
  [/\bETIMEDOUT\b|\btimed out\b|ConnectTimeoutError|UND_ERR_CONNECT_TIMEOUT|Connect Timeout Error/i, '跑太久被中止了，多半是網路慢。稍後再試一次'],
  // (a lost connection is not guessed to be GitHub's - the line shown says where it was going: review 2026-11-30, a proxy
  // on this computer that was not running had been said as GitHub. Going to this computer itself is said as that.)
  [localConn, '連不上這台電腦上的某個服務（多半是代理程式或背景程式沒開）。把它打開後再試'],
  // (git/curl's "Failed to connect to <host>…" and its ways of saying a connection broke; not "Failed to connect" alone,
  // which a local service it could not reach also says)
  [/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH)\b|getaddrinfo|Could not resolve host(name)?|Failed to connect to \S+(:\d+| port\b| over proxy\b| after\b)|Could(n't| not) connect to server|network is unreachable|Connection (refused|reset)|Recv failure|SSL_ERROR_SYSCALL|GnuTLS recv error/i,
    '連不上要連的地方（網路，或對方的伺服器）。網路通了再試一次'],
  [/\b(EBUSY|EPERM|EACCES)[:,]|resource busy|being used by another process|Access is denied|operation not permitted/i,
    '檔案被占用或沒有權限：多半是開著的 Claude Code 正在用外掛的檔案。關掉那些視窗後再試'],
  [/\bENOSPC[:,]|no space left/i, '磁碟空間不夠了。清出空間後再試'],
  [/Marketplace file not found|marketplace\.json/i, '外掛市集的清單檔缺了或壞了。稍後再試；一直這樣就重新加入那個市集'],
  [/Plugin .*not found|not found in marketplace|marketplace .*not found|Unknown marketplace/i,
    '外掛市集裡找不到它：名稱可能打錯，或這台電腦的市集清單太舊'],
  [/spawn .*?\b(claude|git)(\.exe|\.cmd)? ENOENT|'(claude|git)(\.exe)?' is not recognized|\b(claude|git): command not found/i,
    '找不到要用的指令（claude 或 git）：確認有裝，而且開得起來'],
  // last: words that only wrap a cause ("fetch failed" - what failed is in its [cause]: line): taken only when nothing
  // more particular was found (review 2026-11-30: a timeout behind it was said as a lost network)
  [/fetch failed/i, '連不上要連的地方（網路，或對方的伺服器）。網路通了再試一次', 'wrap'],
];

// a file:line a crash names (a whole path with no words after it)
const FILE_LINE = /^(?:(?:[A-Za-z]:[\\/]|\/)\S.*|node:\S+):\d+(?::\d+)?$/;   // (node:internal/…:13510 too)
// not a message: a stack frame, Node's version or hint, a ^ marker, a field of the error object, npm's log notes
const NOISE = [
  /^at\s/, /^Node\.js v\d/, /^\(Use `node --trace/, /^[\^~\s]*$/, /^[{}[\]]+,?$/,
  /^(errno|code|syscall|path|dest|address|port|signal|cmd|killed|status): ['"\d[{-]/,
  /^npm (ERR!|error) (A complete log|code |errno |syscall |path |dest )/, /A complete log of this run/,
];
// ([cause]: is where Node puts what is behind "fetch failed" - a certificate, a timeout: review 2026-11-30)
// (ssh: is git's own transport saying what went wrong - "Connection timed out" before its fatal line)
// (and "git@github.com: Permission denied (publickey).": ssh's own refusal, on a line of its own before the fatal one)
const ERRORISH = /^(\w*Error\b|fatal\b|error\b|ERROR\b|remote:|ssh:|\S+: Permission denied \(publickey[,)]|npm (ERR!|error)|\[cause\]:|✘)/i;
// an error object's code field (code: 'ETIMEDOUT'): looked in for the cause, never shown
const CODE_FIELD = /^code: '([A-Z][A-Z0-9_]+)'/;
// shown when nothing matched: these first - a remote: line is for finding the cause in, not to show (review 2026-11-30)
const SHOWN = /^(\w*Error\b|fatal\b|error\b|ERROR\b|npm (ERR!|error)|✘)/i;

function cut(l, n) { return l.length > n ? '…' + l.slice(-(n - 1)) : l; }   // (n at most, the … counted)

function messageLines(text) {
  const all = String(text || '').split(/\r?\n/).map((l) => l.trim());
  return all.filter((l, i) => l && !FILE_LINE.test(l) && !NOISE.some((re) => re.test(l))
    // (the source line a crash prints under its file:line, with ^ under it)
    && !(/^[\^~\s]+$/.test(all[i + 1] || '') && FILE_LINE.test(all[i - 1] || '')));
}

// -> the words to show, or '' when nothing printed says anything (a stack alone): the caller says it failed
function plain(text) {
  const m = messageLines(text);
  if (!m.length) return '';
  const errs = m.filter((l) => ERRORISH.test(l));
  // (the lines a cause is looked for in: git's "remote: …" lines go with its "fatal:" ones)
  const pool = errs.length ? errs : m;
  const codes = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => CODE_FIELD.test(l));
  for (const [re, words, wrap] of RULES) {
    const hit = pool.find((l) => re.test(l));
    // (a wrapping line shows what it wraps when that is there: the [cause]: line names the host)
    // (its own [cause]: the first one after it - not one of an earlier, unrelated error)
    // (… up to the next error line that is not a [cause]: - past it, a cause is that error's)
    const own = () => { for (const l of pool.slice(pool.indexOf(hit) + 1)) { if (/^\[cause\]:/.test(l)) return l; return null; } return null; };
    if (hit) return words + '（原文：' + cut((wrap && own()) || hit, 160) + '）';
    // the cause only in the code field: said, with the error line it belongs to
    const c = codes.find((l) => re.test(CODE_FIELD.exec(l)[1]));
    if (c) return words + '（原文：' + cut((errs[0] || m[m.length - 1]) + ' · ' + CODE_FIELD.exec(c)[1], 160) + '）';
  }
  return cut(m.find((l) => SHOWN.test(l)) || m[m.length - 1], 200);
}

// What a command that failed said, whole: what it printed and, from the error itself, what it could not print - the
// command not there ("spawn claude ENOENT": nothing printed at all) or stopped for taking too long (review 2026-11-30:
// both were lost, and what was printed had been cut to its end first, a crash's error line with it). -> text for plain()
function failText(e, stdout, stderr) {
  const parts = [String(stdout || ''), String(stderr || '')];
  if (e && e.killed) parts.push('Error: timed out (stopped after running too long)');
  // the error's own words only when they tell something: a code of its own (ENOENT, a buffer overrun …), or nothing
  // printed at all - not "Command failed: …" / "exit 1" beside what it printed, which would stand in for its real line
  // (an exit code and nothing printed: said as that, not as "Command failed: <the whole command line>")
  else if (e && typeof e.code === 'number' && !(parts[0] + parts[1]).trim()) parts.push('Error: 指令結束碼 ' + e.code + '，沒有印出原因');
  else if (e && e.message && (typeof e.code === 'string' || !(parts[0] + parts[1]).trim())) parts.push('Error: ' + String(e.message).split(/\r?\n/)[0].replace(/^Error:\s*/, ''));
  return parts.join('\n').trim();
}

module.exports = { plain, failText, RULES };
