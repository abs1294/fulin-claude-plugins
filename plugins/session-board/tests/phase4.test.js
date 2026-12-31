'use strict';
// Asset conversion phase 4 (2026-12-19): prompt/agent/http hook handlers,
// nested flattening with rename-on-collision, the model mapping, and the MCP
// stdio bridge proxy. Fake CLIs and fake ws/SSE/HTTP servers only - no real
// provider CLI, no network beyond 127.0.0.1.
const { tmpDir } = require('./_tmp');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const P = require('../lib/portability');
const H = require('../lib/hookhandlers');
const M = require('../lib/mcpproxy');
const B = require('../lib/boardhooks');
const A = require('../lib/assets');

const made = [];
const tmp = () => { const d = tmpDir('session-board-phase4-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const read = (f) => fs.readFileSync(f, 'utf8');
const listen = (server) => require('./_tmp').listenUsable(server);   // skips the ports browsers and fetch refuse

// A fake provider CLI: logs argv+stdin+judge-flag to $FAKE_LOG, answers the
// verdict in $FAKE_VERDICT (or sleeps past the timeout when $FAKE_SLEEP).
function fakeJudge(dir) {
  const f = path.join(dir, 'fake-cli');
  mk(f, '#!/usr/bin/env node\n'
    + "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{"
    + "if(process.env.FAKE_LOG)require('fs').appendFileSync(process.env.FAKE_LOG,JSON.stringify({argv:process.argv.slice(2),stdin:s,judge:process.env.SESSION_BOARD_HOOK_JUDGE||''})+'\\n');"
    + "if(process.env.FAKE_SLEEP){setTimeout(()=>{},Number(process.env.FAKE_SLEEP));return;}"
    + "if(process.env.FAKE_FAIL)process.exit(3);"
    + "console.log(process.env.FAKE_VERDICT||JSON.stringify({ok:true}));});\n");
  fs.chmodSync(f, 0o755);
  return f;
}

test('model map: tiers, full names, unknown/cleared pin nothing, overrides win', () => {
  assert.strictEqual(P.modelTier('opus'), 'opus');
  assert.strictEqual(P.modelTier('claude-sonnet-4-6'), 'sonnet');
  assert.strictEqual(P.modelTier('inherit'), '');
  assert.strictEqual(P.modelTier('some-other-model'), null);
  assert.ok(P.mapModel('opus', 'codex'));
  assert.strictEqual(P.mapModel('some-other-model', 'codex'), '', 'unknown never pinned');
  assert.strictEqual(P.mapModel('inherit', 'codex'), '');
  assert.strictEqual(P.mapModel('opus', 'codex', { codex: { opus: '' } }), '', 'cleared pins nothing');
  assert.strictEqual(P.mapModel('opus', 'codex', { codex: { opus: 'my-model-1' } }), 'my-model-1');
  assert.strictEqual(P.mapModel('opus', 'codex', { codex: { opus: 'bad model!' } }), '', 'invalid override not pinned');
  const report = { degraded: [] };
  assert.strictEqual(P.modelNote('agent', 'weird-9', 'gemini', {}, report), '');
  assert.ok(report.degraded.some((x) => /不釘/.test(x)), 'unknown said: ' + report.degraded);
});

test('codex default is not the dearest model, and an agent file written with the old default follows', () => {
  for (const tier of P.MODEL_TIERS) assert.strictEqual(P.mapModel(tier, 'codex'), 'gpt-6.2-sol', tier);
  const home = tmp(), proj = tmp(), dest = path.join(home, '.codex', 'agents', 'helper.toml');
  mk(path.join(home, '.claude', 'agents', 'helper.md'), '---\nname: helper\ndescription: d\nmodel: sonnet\n---\nbody\n');
  const old = { codex: Object.fromEntries(P.MODEL_TIERS.map((t) => [t, 'gpt-6.3-astra'])) };
  P.syncPortability(home, proj, { provider: 'codex', modelMap: old });
  assert.match(read(dest), /^model = "gpt-6\.3-astra"$/m);
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.match(read(dest), /^model = "gpt-6\.2-sol"$/m, 'the source did not change, the default did');
  P.syncPortability(home, proj, { provider: 'codex', modelMap: { codex: { sonnet: 'my-model-1' } } });
  assert.match(read(dest), /^model = "my-model-1"$/m, 'the user\'s own mapping stands over the default');
  // the line the board wrote into config.toml follows the same way
  const home2 = tmp(), conf = path.join(home2, '.codex', 'config.toml');
  mk(path.join(home2, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
  P.syncPortability(home2, proj, { provider: 'codex', modelMap: old });
  assert.match(read(conf), /^model = "gpt-6\.3-astra"$/m);
  P.syncPortability(home2, proj, { provider: 'codex' });
  assert.match(read(conf), /^model = "gpt-6\.2-sol"$/m);
});

test('claimNames: nested flatten, collision renames and coexists, mapping recorded', () => {
  const report = { skipped: [], degraded: [], mappings: [] };
  const claimed = P.claimNames([
    { name: 'review', folders: [], invocation: 'review', file: '/a' },
    { name: 'review', folders: ['qa'], invocation: 'qa:review', file: '/b' },
    { name: 'review', folders: [], plugin: 'plug', invocation: 'plug:review', file: '/c' },
    { name: 'review', folders: [], invocation: 'review', file: '/d' },
  ], report, 'agent');
  assert.deepStrictEqual(claimed.map((x) => x.outName), ['review', 'qa-review', 'plug-review', 'review-2']);
  assert.strictEqual(report.mappings.length, 3);
  assert.ok(report.degraded.every((x) => /改名|攤平/.test(x)));
  // Case-insensitive destinations (Windows/macOS): Review vs review rename,
  // and a Windows device name cannot be a folder.
  const r2 = { skipped: [], degraded: [], mappings: [] };
  const c2 = P.claimNames([
    { name: 'Review', folders: [], invocation: 'Review', file: '/a' },
    { name: 'review', folders: [], invocation: 'review', file: '/b' },
    { name: 'con', folders: [], invocation: 'con', file: '/c' },
  ], r2, 'agent');
  assert.deepStrictEqual(c2.map((x) => x.outName), ['Review', 'review-2', 'con-2']);
});

test('hook handlers: validation, SSRF refusal, header interpolation only for allowed vars', () => {
  assert.ok(H.handlerError({ type: 'prompt', prompt: '' }));
  assert.ok(H.handlerError({ type: 'http', url: 'http://169.254.169.254/latest' }), 'metadata refused');
  assert.ok(H.handlerError({ type: 'http', url: 'https://user:pw@example.com/x' }), 'userinfo refused');
  assert.ok(H.handlerError({ type: 'http', url: 'https://x.example.com', headers: { A: 'b\r\nInjected: 1' } }));
  assert.strictEqual(H.handlerError({ type: 'http', url: 'http://127.0.0.1:9/hook' }), '', 'localhost hook honoured');
  const out = H.interpolateHeaders(
    { Authorization: 'Bearer $TOK', Other: '$SECRET', Plain: 'x' }, ['TOK'],
    { TOK: 'abc', SECRET: 'shh' });
  assert.deepStrictEqual(out, { Authorization: 'Bearer abc', Other: 'Bearer '.slice(0, 0), Plain: 'x' });
  assert.ok(!JSON.stringify(out).includes('shh'), 'unlisted var never expanded');
});

test('judge argv: read-only everywhere, copilot model never pinned', () => {
  assert.ok(H.judgeArgs('codex', { model: 'gpt-x' }).join(' ').includes('-s read-only'));
  assert.ok(H.judgeArgs('codex', { model: 'gpt-x' }).includes('gpt-x'));
  assert.ok(H.judgeArgs('gemini', { model: 'gemini-x' }).join(' ').includes('--approval-mode plan'));
  assert.ok(!H.judgeArgs('copilot', { model: 'claude-x' }).join(' ').includes('claude-x'));
  assert.ok(H.judgeArgs('copilot', { type: 'prompt' }).join(' ').includes('--deny-tool=read,write,shell,url,memory'),
    'prompt judge gets no tools at all');
  assert.ok(H.judgeArgs('copilot', { type: 'agent' }).join(' ').includes('--allow-tool=read'),
    'agent judge may read');
});

test('prompt/agent judge: verdict blocks, failure and timeout never block', (t) => {
  if (process.platform === 'win32') return t.skip('fake judge is a POSIX script');
  const dir = tmp(), bin = fakeJudge(dir), log = path.join(dir, 'log');
  const env = Object.assign({}, process.env, { FAKE_LOG: log });
  let r = H.runHandlerSync({ type: 'prompt', prompt: '檢查 $ARGUMENTS', model: 'gpt-x' },
    { hook_event_name: 'Stop' }, { provider: 'codex', bin, env });
  assert.deepStrictEqual([r.blocked, r.error], [false, '']);
  const seen = JSON.parse(read(log).trim().split('\n').pop());
  assert.strictEqual(seen.judge, '1', 'recursion flag set inside the judge');
  assert.ok(seen.stdin.includes('hook_event_name'), 'payload reached the judge');
  r = H.runHandlerSync({ type: 'agent', prompt: '查證後判斷' }, {},
    { provider: 'codex', bin, env: Object.assign({}, env, { FAKE_VERDICT: '{"ok":false,"reason":"不行"}' }) });
  assert.deepStrictEqual([r.blocked, r.reason], [true, '不行']);
  r = H.runHandlerSync({ type: 'prompt', prompt: 'x' }, {},
    { provider: 'codex', bin, env: Object.assign({}, env, { FAKE_FAIL: '1' }) });
  assert.strictEqual(r.blocked, false);
  assert.ok(r.error, 'failure said, not blocking');
  r = H.runHandlerSync({ type: 'prompt', prompt: 'x', timeout: 1 }, {},
    { provider: 'codex', bin, env: Object.assign({}, env, { FAKE_SLEEP: '5000' }) });
  assert.strictEqual(r.blocked, false);
  assert.ok(/逾時/.test(r.error), 'timeout said: ' + r.error);
  r = H.runHandlerSync({ type: 'prompt', prompt: 'x' }, {},
    { provider: 'codex', bin: '', env: { PATH: '' } });
  assert.strictEqual(r.blocked, false);
  assert.ok(/找不到/.test(r.error));
});

test('http handler: block/context read, non-2xx and redirect never block, secret only via allowedEnvVars', async () => {
  // The server must live in a child process: runHandlerSync blocks this
  // process's event loop (as the shim blocks the provider's), so an
  // in-process server could never answer. Mode rides the path; the child
  // appends the headers it saw to a log file.
  const dir = tmp();
  const logFile = path.join(dir, 'seen.jsonl');
  const script = path.join(dir, 'http-hook-server.js');
  mk(script, "'use strict';\n"
    + "const http = require('http'), fs = require('fs');\n"
    + "const server = http.createServer((req, res) => {\n"
    + "  let body = '';\n"
    + "  req.on('data', (d) => { body += d; });\n"
    + "  req.on('end', () => {\n"
    + "    fs.appendFileSync(process.argv[2], JSON.stringify({ url: req.url, headers: req.headers, body }) + '\\n');\n"
    + "    if (req.url === '/block') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, reason: 'http 說不行' })); }\n"
    + "    else if (req.url === '/ctx') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ hookSpecificOutput: { additionalContext: '注入' } })); }\n"
    + "    else if (req.url === '/redirect') { res.writeHead(302, { location: 'http://127.0.0.1:9/elsewhere' }); res.end(); }\n"
    + "    else { res.writeHead(500); res.end('no'); }\n"
    + "  });\n"
    + "});\n"
    + "server.listen(Number(process.argv[3]), '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\\n'));\n");
  const child = spawn(process.execPath, [script, logFile, String(await require('./_tmp').freePort())], { stdio: ['ignore', 'pipe', 'pipe'] });   // a port fetch will connect to
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => { out += d; const n = parseInt(out, 10); if (n) resolve(n); });
      child.on('exit', () => reject(new Error('http hook server died: ' + out)));
      setTimeout(() => reject(new Error('http hook server never listened')), 5000);
    });
    const spec = (mode) => ({ type: 'http', url: 'http://127.0.0.1:' + port + '/' + mode,
      headers: { Authorization: 'Bearer $TOK', 'X-Other': '$SECRET' }, allowedEnvVars: ['TOK'] });
    const env = Object.assign({}, process.env, { TOK: 'tok-value', SECRET: 'shh-value' });
    let r = H.runHandlerSync(spec('block'), { prompt: 'hi' }, { env });
    assert.deepStrictEqual([r.blocked, r.reason], [true, 'http 說不行']);
    const seen = read(logFile).trim().split('\n').map((l) => JSON.parse(l));
    assert.strictEqual(seen[0].headers.authorization, 'Bearer tok-value');
    assert.ok(!String(seen[0].headers['x-other'] || '').includes('shh-value'),
      'unlisted var never expanded: ' + JSON.stringify(seen[0].headers['x-other']));
    r = H.runHandlerSync(spec('ctx'), {}, { env });
    assert.deepStrictEqual(r.contexts, ['注入']);
    r = H.runHandlerSync(spec('redirect'), {}, { env });
    assert.strictEqual(r.blocked, false);
    assert.ok(/轉址/.test(r.error));
    r = H.runHandlerSync(spec('fail'), {}, { env });
    assert.strictEqual(r.blocked, false);
    assert.ok(/500/.test(r.error) && !r.error.includes('tok-value'), 'error carries no secret');
  } finally { try { child.kill(); } catch (e) {} }
});

test('conversion: prompt/http/agent hooks personal+project, spec 0600, secret not in config/report, off switch', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'prompt', prompt: '檢查有沒有做完', model: 'haiku' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'http', url: 'https://hooks.example.com/x',
      headers: { Authorization: 'Bearer literal-secret' }, allowedEnvVars: [] }] }],
  } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'agent', prompt: '查證' }] }],
  } }));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(r.errors, []);
  const hooks = JSON.parse(read(path.join(home, '.codex', 'hooks.json')));
  const cmds = JSON.stringify(hooks);
  assert.ok(cmds.includes('--handler'), 'handler hooks point at the shim: ' + cmds);
  assert.ok(!cmds.includes('literal-secret'), 'header secret not in provider config');
  assert.ok(!JSON.stringify(r).includes('literal-secret'), 'header secret not in report');
  assert.ok(r.proxy.some((x) => /token/.test(x)), 'token cost in report');
  const specDir = path.join(home, '.claude', 'session-board', 'portability', 'handlers');
  const specs = fs.readdirSync(specDir).filter((f) => f.endsWith('.json'));
  assert.ok(specs.length >= 3, 'personal+project specs: ' + specs);
  if (process.platform !== 'win32') {
    for (const f of specs) assert.strictEqual(fs.statSync(path.join(specDir, f)).mode & 0o777, 0o600, f);
  }
  assert.ok(fs.existsSync(path.join(home, '.claude', 'session-board', 'portability', 'hook-handlers.js')));
  assert.ok(fs.existsSync(path.join(home, '.claude', 'session-board', 'portability', 'mcp-proxy.js')));
  // off: prompt/agent gone from the converted config, http stays
  const off = P.syncPortability(home, proj, { provider: 'codex', promptHooks: false });
  const after = read(path.join(home, '.codex', 'hooks.json'));
  assert.ok(off.degraded.some((x) => /prompt/.test(x) && /關/.test(x)), 'off said: ' + off.degraded);
  const leftSpecs = fs.readdirSync(specDir).filter((f) => f.endsWith('.json'));
  assert.ok(leftSpecs.length < specs.length, 'judge specs swept when switched off');
  assert.ok(after.includes('--handler'), 'http handler remains');
});

test('nested agents/commands/skills flatten, collisions rename, disable-model yaml', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'agents', 'review.md'), '---\nname: review\ndescription: a\nmodel: sonnet\n---\nA\n');
  mk(path.join(home, '.claude', 'agents', 'qa', 'review.md'), '---\nname: review\ndescription: b\n---\nB\n');
  mk(path.join(home, '.claude', 'commands', 'deploy.md'), '---\ndescription: d\ndisable-model-invocation: true\nmodel: opus\n---\nrun $ARGUMENTS\n');
  mk(path.join(home, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: s\n---\nS\n');
  mk(path.join(home, '.claude', 'skills', 'tools', 'lint', 'SKILL.md'), '---\nname: lint\ndescription: l\ndisable-model-invocation: true\n---\nL\n');
  const r = P.syncAll(home, proj, { provider: 'codex' });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'review.toml')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'agents', 'qa-review.toml')), 'nested flattened');
  assert.ok(r.mappings.some((x) => x.from === 'qa:review' && x.to === 'qa-review'), 'mapping: ' + JSON.stringify(r.mappings));
  // command deploy vs skill deploy: the command-skill renames, both exist
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'deploy', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'deploy-2', 'SKILL.md')), 'command-skill renamed');
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'deploy-2', 'agents', 'openai.yaml')), 'command disable-model yaml');
  // nested skill flattened with name rewritten + yaml
  const lint = read(path.join(home, '.agents', 'skills', 'tools-lint', 'SKILL.md'));
  assert.ok(/name: tools-lint/.test(lint), 'skill name rewritten: ' + lint);
  assert.ok(read(path.join(home, '.agents', 'skills', 'tools-lint', 'agents', 'openai.yaml')).includes('allow_implicit_invocation: false'));
  // agent model mapped in the TOML
  assert.ok(/model = "gpt-/.test(read(path.join(home, '.codex', 'agents', 'review.toml'))));
});

test('settings model: codex board-owned line, hand-written kept, gemini env, copilot not pinned', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
  mk(path.join(home, '.codex', 'config.toml'), 'model = "hand-picked"\n');
  let r = P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(read(path.join(home, '.codex', 'config.toml')).includes('model = "hand-picked"'), 'hand-written model kept');
  assert.ok(r.degraded.some((x) => /手寫/.test(x) && /model/.test(x)), 'kept said: ' + r.degraded);
  const home2 = tmp();
  mk(path.join(home2, '.claude', 'settings.json'), JSON.stringify({ model: 'haiku' }));
  P.syncPortability(home2, proj, { provider: 'gemini' });
  assert.ok(/GEMINI_MODEL="?gemini-/.test(read(path.join(home2, '.gemini', '.env'))), 'gemini model in .env');
  r = P.syncPortability(home2, proj, { provider: 'copilot' });
  assert.ok(r.degraded.some((x) => /Copilot/.test(x) && /不釘/.test(x)), 'copilot not pinned said');
  // cleared mapping removes the board-owned codex line again
  const home3 = tmp();
  mk(path.join(home3, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
  P.syncPortability(home3, proj, { provider: 'codex' });
  assert.ok(/^model = /m.test(read(path.join(home3, '.codex', 'config.toml'))));
  P.syncPortability(home3, proj, { provider: 'codex', modelMap: { codex: { opus: '' } } });
  // (the line was all there was in the file, and the board made the file: nothing left, so no empty config.toml stays)
  assert.ok(!fs.existsSync(path.join(home3, '.codex', 'config.toml')), 'cleared mapping unpins: the board\'s line was all of it, the file goes');
  // with something of the user's in the file: their line stays, the board's line goes
  const home4 = tmp();
  mk(path.join(home4, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
  mk(path.join(home4, '.codex', 'config.toml'), 'approval_policy = "on-request"\n');
  P.syncPortability(home4, proj, { provider: 'codex' });
  assert.ok(/^model = /m.test(read(path.join(home4, '.codex', 'config.toml'))));
  P.syncPortability(home4, proj, { provider: 'codex', modelMap: { codex: { opus: '' } } });
  const left = read(path.join(home4, '.codex', 'config.toml'));
  assert.ok(!/^model = /m.test(left) && /^approval_policy = "on-request"$/m.test(left), 'cleared mapping unpins, their line stays: ' + JSON.stringify(left));
});

test('board-proxied prompt/http hooks: block, inject, off switch, failure does not block', async (t) => {
  if (process.platform === 'win32') return t.skip('fake judge is a POSIX script');
  const home = tmp();
  const bin = fakeJudge(home);
  const env = Object.assign({}, process.env, { SESSION_BOARD_COPILOT: bin, FAKE_VERDICT: '{"ok":false,"reason":"判斷擋下"}' });
  const oldEnv = process.env.SESSION_BOARD_COPILOT;
  const oldCodex = process.env.SESSION_BOARD_CODEX;
  process.env.SESSION_BOARD_COPILOT = bin;
  process.env.SESSION_BOARD_CODEX = bin;   // the async leg judges as codex; never the real CLI
  process.env.FAKE_VERDICT = '{"ok":false,"reason":"判斷擋下"}';
  try {
    mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'prompt', prompt: '檢查' }] }],
      PostToolUseFailure: [{ hooks: [{ type: 'agent', prompt: '查證' }] }],
    } }));
    let r = B.runHooksSync(home, 'UserPromptSubmit', { session_id: 's', cwd: home, prompt: 'hi' }, { provider: 'copilot' });
    assert.deepStrictEqual([r.blocked, r.reason], [true, '判斷擋下']);
    r = B.runHooksSync(home, 'UserPromptSubmit', { session_id: 's', cwd: home, prompt: 'hi' },
      { provider: 'copilot', promptHooks: false });
    assert.strictEqual(r.blocked, false, 'off switch covers the board proxy too');
    const asyncR = await B.runHooks(home, 'PostToolUseFailure',
      { session_id: 's', cwd: home, tool_name: 'Bash', error: 'x' }, { provider: 'codex' });
    assert.ok(asyncR && typeof asyncR.blocked === 'boolean');
  } finally {
    if (oldEnv === undefined) delete process.env.SESSION_BOARD_COPILOT; else process.env.SESSION_BOARD_COPILOT = oldEnv;
    if (oldCodex === undefined) delete process.env.SESSION_BOARD_CODEX; else process.env.SESSION_BOARD_CODEX = oldCodex;
    delete process.env.FAKE_VERDICT;
  }
});

// ---- MCP proxy against fake servers ----
function wsFrame(text) {
  const payload = Buffer.from(text);
  const head = payload.length < 126
    ? Buffer.from([0x81, payload.length])
    : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
}
function fakeWsServer(onText) {
  const server = http.createServer((req, res) => { res.writeHead(426); res.end(); });
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    server.seenHeaders = req.headers;
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const len0 = buf[1] & 0x7f;
        let off = 2, len = len0;
        if (len0 === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        const masked = buf[1] & 0x80;
        const mask = masked ? buf.slice(off, off + 4) : null;
        if (masked) off += 4;
        if (buf.length < off + len) return;
        const opcode = buf[0] & 0x0f;
        const payload = Buffer.from(buf.slice(off, off + len));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        buf = buf.slice(off + len);
        if (opcode !== 0x1) continue;   // close/ping frames are not messages
        const reply = onText(payload.toString());
        if (reply) socket.write(wsFrame(reply));
      }
    });
    socket.on('error', () => {});
  });
  return server;
}
const runProxyChild = (spec) => {
  const dir = tmp();
  const specFile = path.join(dir, 'spec.json');
  mk(specFile, JSON.stringify(spec));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'lib', 'mcpproxy.js'), specFile],
    { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return { child, out: () => out, err: () => err,
    waitFor: (pred) => new Promise((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        if (pred(out, err)) return resolve();
        if (Date.now() - started > 8000) return reject(new Error('timeout; out=' + out + ' err=' + err));
        setTimeout(check, 25);
      };
      check();
    }) };
};

test('mcp proxy: ws echo with headers, stdin EOF ends the process (no orphan)', async () => {
  const server = fakeWsServer((text) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { echo: JSON.parse(text).method } }));
  const port = await listen(server);
  const { child, out, waitFor } = runProxyChild({
    type: 'ws', url: 'ws://127.0.0.1:' + port + '/mcp', headers: { Authorization: 'Bearer abc' },
  });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
    await waitFor((o) => o.includes('tools/list'));
    assert.strictEqual(server.seenHeaders.authorization, 'Bearer abc');
    child.stdin.end();
    const code = await new Promise((r) => child.on('exit', r));
    assert.strictEqual(code, 0, 'stdin EOF ends the proxy');
  } finally { try { child.kill(); } catch (e) {} server.close(); }
});

test('mcp proxy: SSE endpoint/message relay', async () => {
  let posted = null;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: endpoint\ndata: /messages?session=1\n\n');
      server.sseRes = res;
    } else {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        posted = body;
        res.writeHead(202); res.end();
        server.sseRes.write('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: 2, result: 'sse-ok' }) + '\n\n');
      });
    }
  });
  const port = await listen(server);
  const { child, waitFor } = runProxyChild({ type: 'sse', url: 'http://127.0.0.1:' + port + '/sse' });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n');
    await waitFor((o) => o.includes('sse-ok'));
    assert.ok(posted.includes('ping'));
    child.stdin.end();
    await new Promise((r) => child.on('exit', r));
  } finally { try { child.kill(); } catch (e) {} server.close(); }
});

test('mcp proxy: streamable http + session id + headersHelper refresh on 401', async () => {
  let calls = 0;
  const seenAuth = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      calls++;
      seenAuth.push(req.headers.authorization || '');
      if (calls === 1) { res.writeHead(401); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 3, result: 'http-ok' }));
    });
  });
  const port = await listen(server);
  const dir = tmp();
  const counter = path.join(dir, 'count');
  const helper = 'node -e "const fs=require(\'fs\');const f=process.argv[1];'
    + 'let n=0;try{n=Number(fs.readFileSync(f,\'utf8\'))}catch(e){}n++;fs.writeFileSync(f,String(n));'
    + 'console.log(JSON.stringify({Authorization:\'Bearer tok-\'+n}))" ' + JSON.stringify(counter);
  const { child, waitFor } = runProxyChild({
    type: 'http', url: 'http://127.0.0.1:' + port + '/mcp', headersHelper: helper,
  });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }) + '\n');
    await waitFor((o) => o.includes('http-ok'));
    assert.deepStrictEqual(seenAuth, ['Bearer tok-1', 'Bearer tok-2'], 'helper re-run once after 401');
    child.stdin.end();
    await new Promise((r) => child.on('exit', r));
  } finally { try { child.kill(); } catch (e) {} server.close(); }
});

test('mcp conversion: plugin + local + oauth ledger, spec swept on removal', () => {
  const home = tmp(), proj = tmp();
  const plug = path.join(home, 'plug');
  mk(path.join(plug, '.mcp.json'), JSON.stringify({ mcpServers: {
    plugsrv: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/srv.js'] },
    sock: { type: 'ws', url: 'wss://x.example.com' },
  } }));
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({ plugins: { 'p@m': [{ installPath: plug }] } }));
  mk(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { oauthsrv: { type: 'http', url: 'https://o.example.com', oauth: { clientId: 'x' } } },
    projects: { [proj]: { mcpServers: { local1: { command: 'node' } } } },
  }));
  const r = P.syncPortability(home, proj, { provider: 'codex' });
  const toml = read(path.join(home, '.codex', 'config.toml'));
  assert.ok(toml.includes('plugsrv') && toml.includes('plugin-snapshots'), 'plugin mcp root resolved to snapshot');
  assert.ok(/\[mcp_servers\.sock\][\s\S]*mcp-proxy\.js/.test(toml), 'plugin ws bridged');
  assert.ok(read(path.join(proj, '.codex', 'config.toml')).includes('local1'), 'local scope converted');
  assert.ok(r.degraded.some((x) => /OAuth/.test(x) && /重新登入/.test(x)), 'oauth said: ' + r.degraded);
  const inv = A.inventory(home, proj);
  const oauth = inv.rows.find((x) => x.kind === 'mcp' && x.name === 'oauthsrv');
  for (const p of A.PROVIDERS) {
    assert.strictEqual(oauth.providers[p].status, 'blocked', 'oauth red for ' + p);
    assert.ok(oauth.providers[p].reasons.some((x) => /物理限制/.test(x)));
  }
  // removing the plugin server sweeps its proxy spec
  const specDir = path.join(home, '.claude', 'session-board', 'portability', 'mcp-proxy-specs');
  const before = fs.readdirSync(specDir).filter((f) => f.endsWith('.json'));
  assert.ok(before.length >= 1);
  mk(path.join(plug, '.mcp.json'), JSON.stringify({ mcpServers: {} }));
  P.syncPortability(home, proj, { provider: 'codex' });
  const after = fs.readdirSync(specDir).filter((f) => f.endsWith('.json'));
  assert.ok(after.length < before.length, 'orphan spec swept: ' + before + ' -> ' + after);
});

test('mcp proxy: ws 401 re-runs headersHelper once, then connects', async () => {
  let upgrades = 0;
  const seenAuth = [];
  const server = http.createServer((req, res) => { res.writeHead(426); res.end(); });
  server.on('upgrade', (req, socket) => {
    upgrades++;
    seenAuth.push(req.headers.authorization || '');
    if (upgrades === 1) { socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'); socket.destroy(); return; }
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.on('data', () => socket.write(wsFrame(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'ws-ok' }))));
    socket.on('error', () => {});
  });
  const port = await listen(server);
  const dir = tmp();
  const counter = path.join(dir, 'count');
  const helper = 'node -e "const fs=require(\'fs\');const f=process.argv[1];'
    + 'let n=0;try{n=Number(fs.readFileSync(f,\'utf8\'))}catch(e){}n++;fs.writeFileSync(f,String(n));'
    + 'console.log(JSON.stringify({Authorization:\'Bearer tok-\'+n}))" ' + JSON.stringify(counter);
  const { child, waitFor } = runProxyChild({
    type: 'ws', url: 'ws://127.0.0.1:' + port + '/mcp', headersHelper: helper,
  });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
    await waitFor((o) => o.includes('ws-ok'));
    assert.deepStrictEqual(seenAuth, ['Bearer tok-1', 'Bearer tok-2'], 'helper re-run once after ws 401, pending replayed');
    child.stdin.end();
    await new Promise((r) => child.on('exit', r));
  } finally { try { child.kill(); } catch (e) {} server.close(); }
});

test('handler spec referenced by a hand-written hooks file is not swept', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'http', url: 'https://hooks.example.com/x',
      headers: { Authorization: 'Bearer literal-secret' } }] }],
  } }));
  P.syncPortability(home, proj, { provider: 'codex' });
  const specDir = path.join(home, '.claude', 'session-board', 'portability', 'handlers');
  const specs = fs.readdirSync(specDir).filter((f) => f.endsWith('.json'));
  assert.strictEqual(specs.length, 1);
  // The user takes the generated hooks file over by hand (mark removed, the
  // shim command - with its base64 spec path - kept), and the Claude hook
  // goes away: the spec the hand file still points at must survive the sweep.
  const hooksFile = path.join(home, '.codex', 'hooks.json');
  mk(hooksFile, read(hooksFile).replace(/session-board-portability/g, 'mine'));
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {} }));
  P.syncPortability(home, proj, { provider: 'codex' });
  assert.ok(fs.existsSync(path.join(specDir, specs[0])), 'referenced spec kept');
});

test('board-proxied async prompt hook: background, never blocks the send', async (t) => {
  if (process.platform === 'win32') return t.skip('fake judge is a POSIX script');
  const home = tmp();
  const bin = fakeJudge(home);
  const log = path.join(home, 'judge-log');
  const old = { c: process.env.SESSION_BOARD_COPILOT, v: process.env.FAKE_VERDICT, l: process.env.FAKE_LOG };
  process.env.SESSION_BOARD_COPILOT = bin;
  process.env.FAKE_VERDICT = '{"ok":false,"reason":"判斷擋下"}';
  process.env.FAKE_LOG = log;
  try {
    mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'prompt', prompt: '檢查', async: true }] }],
    } }));
    const r = B.runHooksSync(home, 'UserPromptSubmit', { session_id: 's', cwd: home, prompt: 'hi' }, { provider: 'copilot' });
    assert.strictEqual(r.blocked, false, 'async output cannot block');
    assert.strictEqual(r.ran, 1);
    const deadline = Date.now() + 8000;
    while (!fs.existsSync(log) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 50));
    assert.ok(fs.existsSync(log), 'the judge still ran in the background');
  } finally {
    if (old.c === undefined) delete process.env.SESSION_BOARD_COPILOT; else process.env.SESSION_BOARD_COPILOT = old.c;
    if (old.v === undefined) delete process.env.FAKE_VERDICT; else process.env.FAKE_VERDICT = old.v;
    if (old.l === undefined) delete process.env.FAKE_LOG; else process.env.FAKE_LOG = old.l;
  }
});

test('ledger red items are physical limits with reasons', () => {
  const home = tmp(), proj = tmp();
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: 'x' },
    hooks: {
      SubagentStart: [{ hooks: [{ type: 'command', command: 'echo a' }] }],
      SubagentStop: [{ hooks: [{ type: 'prompt', prompt: '檢查' }] }],
    },
  }));
  const inv = A.inventory(home, proj);
  const start = inv.rows.find((r) => r.kind === 'hook' && /SubagentStart/.test(r.name));
  assert.strictEqual(start.providers.gemini.status, 'blocked');
  assert.ok(start.providers.gemini.reasons.some((x) => /物理限制/.test(x)));
  const status = inv.rows.find((r) => r.kind === 'settings' && r.name === 'statusLine');
  for (const p of A.PROVIDERS) {
    assert.strictEqual(status.providers[p].status, 'blocked');
    // (2026-12-24: Copilot has a statusLine setting of its own - a command fed JSON on stdin, copilot help config -
    // so "the other side has none" is said for Codex and Gemini only; for Copilot the ledger says it is not converted)
    // (2026-12-28: Antigravity's column says what the sync says of it - lib/portability.js: a statusLine setting of its
    // own, fed other data - and not the sentence about the two that have only switches)
    assert.ok(status.providers[p].reasons.some((x) => (p === 'copilot' ? /Copilot 有自己的 statusLine 設定/ : p === 'antigravity' ? /^statusLine：Antigravity 有自己的 statusLine 設定（自訂指令），它傳給腳本的資料跟 Claude 的不同，看板沒有帶過去$/
      : /沒有自訂狀態列指令的設定（Codex、Gemini 只有內建欄位開關）/).test(x)), p + ': ' + status.providers[p].reasons.join(' | '));
  }
  for (const r of inv.rows) for (const p of A.PROVIDERS) {
    const st = r.providers[p];
    if (st.status === 'blocked' || st.status === 'degraded') {
      assert.ok(st.reasons.length, r.kind + ' ' + r.name + ' ' + p + ' has a reason');
    }
  }
});
