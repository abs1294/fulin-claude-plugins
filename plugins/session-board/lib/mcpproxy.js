'use strict';
// MCP stdio bridge proxy (phase 4, 2026-12-19): a Claude MCP server whose
// transport a provider cannot speak - ws for all three, SSE for Codex - or
// whose headers come from a headersHelper command Copilot/Gemini cannot
// run, is converted to a stdio server that runs this script. The provider
// talks JSON-RPC lines on stdin/stdout; this script talks to the real
// server over ws / SSE / streamable HTTP and relays both ways.
//
// The converted config entry names only this script and a spec file in the
// portability state folder (0600): the URL, static headers and the
// headersHelper command live in the spec, never in the provider's config
// and never in a report. headersHelper runs here at startup (and once more
// if the server answers 401/403), its stdout parsed as a JSON header map;
// its stderr is discarded, not relayed - a helper that prints a token to
// stderr must not leak it into the provider's logs. OAuth is not carried:
// no Claude credential is read or forwarded, and a server that needs OAuth
// has to be logged into again on the target side (said in the ledger).
//
// Lifecycle: this process is the provider CLI's child. Stdin EOF (the CLI
// ended or closed the server), SIGTERM/SIGINT, or the remote side closing
// all end it - it never daemonises and holds no port. Failure is reported
// on stderr in generic words (no URL query, no header values) and the
// process exits non-zero, so the provider shows the server as failed
// instead of hanging a turn on a dead bridge.
//
// Emitted beside the hook shim (mcp-proxy.js in the state folder) and run
// as `node mcp-proxy.js <spec.json>`; also required by tests, which drive
// it against fake ws/SSE/HTTP servers. Dependency-free: the ws client is
// hand-rolled over http/https upgrade because Node's global WebSocket
// cannot set the Authorization header these servers usually need.
const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const log = (s) => { try { process.stderr.write('session-board mcp proxy: ' + s + '\n'); } catch (e) {} };

// Static headers with ${VAR} expanded from the environment (Claude expands
// these in .mcp.json; a value that is only a variable reference must not
// travel as the literal text), then headersHelper's map over them.
function expandHeaders(headers, env) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    out[k] = String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (m, a, def, b) => { const name = a || b; const val = (env || process.env)[name]; return val !== undefined && val !== '' ? val : (def || ''); });
  }
  return out;
}
function helperHeaders(spec, env) {
  if (!spec.headersHelper) return {};
  let run;
  try {
    run = spawnSync(String(spec.headersHelper), {
      shell: true, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
      env: env || process.env, windowsHide: true,
    });
  } catch (e) { log('headersHelper 跑不起來，改用靜態 headers'); return {}; }
  if (run.error || run.status !== 0) { log('headersHelper 失敗，改用靜態 headers'); return {}; }
  try {
    const j = JSON.parse(String(run.stdout || '').trim());
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('shape');
    const out = {};
    for (const [k, v] of Object.entries(j)) {
      if (typeof v === 'string' && !/[\r\n]/.test(v) && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(k)) out[k] = v;
    }
    return out;
  } catch (e) { log('headersHelper 回的不是 JSON headers，改用靜態 headers'); return {}; }
}
const headersFor = (spec, env) => Object.assign(expandHeaders(spec.headers, env), helperHeaders(spec, env));

// ---- ws client (RFC 6455, client side only) ----
function wsConnect(url, headers, onMessage, onClose) {
  const u = new URL(url);
  const secure = u.protocol === 'wss:';
  const key = crypto.randomBytes(16).toString('base64');
  const req = (secure ? https : http).request({
    hostname: u.hostname, port: u.port || (secure ? 443 : 80),
    path: u.pathname + u.search, method: 'GET',
    headers: Object.assign({}, headers, {
      Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
    }),
  });
  let socket = null, closed = false;
  const queue = [];   // messages sent before the upgrade lands are held, not dropped
  const close = (why) => { if (closed) return; closed = true; try { if (socket) socket.destroy(); } catch (e) {} onClose(why); };
  req.on('upgrade', (res, sock) => {
    socket = sock;
    let buf = Buffer.alloc(0), frags = [];
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) {
          if (buf.length < 10) return;
          const big = buf.readBigUInt64BE(2);
          if (big > 64n * 1024n * 1024n) { close('訊息太大'); return; }
          len = Number(big); off = 10;
        }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len);
        buf = buf.slice(off + len);
        if (op === 0x8) { close(''); return; }
        if (op === 0x9) { sendFrame(0xA, payload); continue; }   // ping -> pong
        if (op === 0xA) continue;
        frags.push(payload);
        if (frags.reduce((n, f) => n + f.length, 0) > 64 * 1024 * 1024) { close('訊息太大'); return; }
        if (fin) { const whole = Buffer.concat(frags); frags = []; onMessage(whole.toString('utf8')); }
      }
    });
    sock.on('error', () => close('連線中斷'));
    sock.on('close', () => close(''));
    while (queue.length) sendFrame(0x1, queue.shift());
    api.ready();
  });
  req.on('response', (res) => {
    res.resume();
    // 401/403 is the stale-headersHelper case, same signal http/SSE give,
    // so runProxy refreshes the helper once instead of giving up.
    close(res.statusCode === 401 || res.statusCode === 403 ? 'auth'
      : '伺服器回了 ' + res.statusCode + '，沒有接受 ws 連線');
  });
  req.on('error', () => close('連不上 ws 伺服器'));
  req.end();
  function sendFrame(op, payload) {
    if (!socket || closed) return false;
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    const mask = crypto.randomBytes(4);
    let head;
    if (data.length < 126) { head = Buffer.alloc(2); head[1] = 0x80 | data.length; }
    else if (data.length < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(data.length, 2); }
    else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
    head[0] = 0x80 | op;
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
    try { socket.write(Buffer.concat([head, mask, masked])); return true; } catch (e) { return false; }
  }
  const api = {
    ready: () => {},
    send: (text) => { if (!socket && !closed) { queue.push(text); return true; } return sendFrame(0x1, text); },
    close: () => { try { sendFrame(0x8, Buffer.alloc(0)); } catch (e) {} close(''); },
  };
  return api;
}

// ---- SSE transport (the classic MCP HTTP+SSE): GET the stream, learn the
// POST endpoint from its `endpoint` event, POST client messages there,
// relay `message` events to stdout. ----
function sseConnect(url, headers, onMessage, onClose) {
  let endpoint = '', closed = false, req = null;
  const queue = [];
  const close = (why) => { if (closed) return; closed = true; try { if (req) req.destroy(); } catch (e) {} onClose(why); };
  const post = (text) => {
    if (!endpoint) { queue.push(text); return; }
    let u;
    try { u = new URL(endpoint, url); } catch (e) { log('SSE endpoint 不合法'); return; }
    // The endpoint event is server-controlled: a cross-origin endpoint
    // would receive the configured headers (Authorization included) at an
    // address nobody configured. Same origin only.
    if (u.origin !== new URL(url).origin) { log('SSE endpoint 指向別的 origin，拒絕（headers 不外送）'); close('SSE endpoint 跨 origin'); return; }
    const body = Buffer.from(text, 'utf8');
    const r = (u.protocol === 'https:' ? https : http).request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST',
      headers: Object.assign({}, headers, { 'Content-Type': 'application/json', 'Content-Length': body.length }),
    }, (res) => {
      let data = '';
      res.on('data', (d) => { data = (data + d).slice(-1024 * 1024); });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) { close('auth'); return; }
        if (res.statusCode >= 400) log('SSE POST 回了 ' + res.statusCode);
        else if (data.trim()) onMessage(data.trim());   // some servers answer the POST directly
      });
    });
    r.on('error', () => log('SSE POST 連不上'));
    r.end(body);
  };
  const u = new URL(url);
  req = (u.protocol === 'https:' ? https : http).request({
    hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: u.pathname + u.search, method: 'GET',
    headers: Object.assign({}, headers, { Accept: 'text/event-stream' }),
  }, (res) => {
    if (res.statusCode === 401 || res.statusCode === 403) { res.resume(); close('auth'); return; }
    if (res.statusCode !== 200) { res.resume(); close('SSE 伺服器回了 ' + res.statusCode); return; }
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0 || (i = buf.indexOf('\r\n\r\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + (buf.startsWith('\r\n\r\n', i) ? 4 : 2));
        let event = 'message'; const data = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (!data.length) continue;
        if (event === 'endpoint') {
          const raw = data.join('\n').trim();
          let u = null;
          try { u = new URL(raw, url); } catch (e) {}
          // Server-controlled: only http(s), same origin, no embedded
          // credentials - anything else would send our headers elsewhere.
          if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password
            || u.origin !== new URL(url).origin) {
            log('SSE endpoint 不合法或跨 origin，拒絕（headers 不外送）');
            close('SSE endpoint 不合法');
            return;
          }
          endpoint = raw;
          while (queue.length) post(queue.shift());
        } else if (event === 'message') onMessage(data.join('\n'));
      }
    });
    res.on('end', () => close('SSE 連線結束'));
    res.on('error', () => close('SSE 連線中斷'));
  });
  req.on('error', () => close('連不上 SSE 伺服器'));
  req.end();
  return { send: post, close: () => close('') };
}

// ---- streamable HTTP (only for headersHelper servers Copilot/Gemini
// cannot run natively): POST each message, relay a JSON answer or the
// message events of an SSE answer, carry mcp-session-id both ways. ----
function httpConnect(url, headers, onMessage, onClose, session) {
  const state = session || { id: '' };
  let closed = false;
  const send = (text) => {
    const u = new URL(url);
    const body = Buffer.from(text, 'utf8');
    const r = (u.protocol === 'https:' ? https : http).request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST',
      headers: Object.assign({}, headers, {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Content-Length': body.length,
        ...(state.id ? { 'mcp-session-id': state.id } : {}),
      }),
    }, (res) => {
      if (res.headers['mcp-session-id']) state.id = String(res.headers['mcp-session-id']);
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data = (data + d).slice(-4 * 1024 * 1024); });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) { if (!closed) { closed = true; onClose('auth'); } return; }
        if (res.statusCode >= 400) { log('HTTP MCP 回了 ' + res.statusCode); return; }
        const type = String(res.headers['content-type'] || '');
        if (type.includes('text/event-stream')) {
          for (const block of data.split(/\r?\n\r?\n/)) {
            const lines = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, ''));
            if (lines.length) onMessage(lines.join('\n'));
          }
        } else if (data.trim()) onMessage(data.trim());
      });
    });
    r.on('error', () => log('連不上 HTTP MCP 伺服器'));
    r.end(body);
  };
  return { send, close: () => { closed = true; } };
}

function runProxy(spec, io = {}) {
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const env = io.env || process.env;
  let headers = headersFor(spec, env);
  let retriedAuth = false, done = false;
  const finish = (code, why) => {
    if (done) return; done = true;
    if (why) log(why);
    if (io.onExit) io.onExit(code);
    else process.exit(code);
  };
  // Messages sent since the last answer: if the server refuses auth, they
  // were not processed, so the one retry replays them instead of losing the
  // request that discovered the stale token.
  let pending = [];
  const session = { id: '' };   // mcp-session-id survives the auth reconnect (#34)
  const onMessage = (text) => {
    let line = String(text).trim();
    // Stdio MCP is one JSON object per line: a pretty-printed ws/SSE
    // message would break the provider's line parser, so compact it.
    if (line.includes('\n')) { try { line = JSON.stringify(JSON.parse(line)); } catch (e) {} }
    if (line) {
      // Only a response to a pending request clears it; a notification
      // must not drop the request an auth retry needs to replay.
      try {
        const j = JSON.parse(line);
        if (j && j.id !== undefined && (j.result !== undefined || j.error !== undefined)) {
          pending = pending.filter((p) => { try { return JSON.parse(p).id !== j.id; } catch (e) { return true; } });
        }
      } catch (e) {}
      try { stdout.write(line + '\n'); } catch (e) {}
    }
  };
  let transport = null;
  const connect = () => {
    const onClose = (why) => {
      // A stale headersHelper token is the common 401: refresh once, then
      // give up loudly rather than loop against the server.
      if (why === 'auth' && spec.headersHelper && !retriedAuth && !done) {
        retriedAuth = true;
        headers = headersFor(spec, env);
        log('認證被拒，重新跑 headersHelper 再連一次');
        connect();
        for (const line of pending) if (transport) transport.send(line);
        return;
      }
      finish(why ? 1 : 0, why === 'auth' ? '伺服器拒絕認證（401/403）；OAuth 登入不跟著轉換過去，要在這邊重新登入授權' : why);
    };
    try {
      transport = spec.type === 'ws' ? wsConnect(spec.url, headers, onMessage, onClose)
        : spec.type === 'sse' ? sseConnect(spec.url, headers, onMessage, onClose)
        : httpConnect(spec.url, headers, onMessage, onClose, session);
    } catch (e) { finish(1, 'proxy 連線設定不合法'); }
  };
  connect();
  let buf = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line && transport) { pending.push(line); transport.send(line); }
    }
  });
  const shutdown = () => { try { if (transport) transport.close(); } catch (e) {} finish(0); };
  stdin.on('end', shutdown);
  stdin.on('error', shutdown);
  if (!io.stdin) {
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }
  return { shutdown, transport: () => transport };
}

if (require.main === module) {
  let spec = null;
  try { spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); } catch (e) {}
  if (!spec || !spec.url || !['ws', 'sse', 'http'].includes(spec.type)) {
    log('spec 讀不懂或型態不對，proxy 不啟動');
    process.exit(1);
  }
  runProxy(spec);
}

module.exports = { runProxy, wsConnect, sseConnect, httpConnect, expandHeaders, helperHeaders, headersFor };
