'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/routes.test.js
// Every address the server answers, asked for real over HTTP - and, at the end, a check that none was left out:
// the list is read out of server.js itself, so a route added later without a test here fails this file.
//
// Nothing here reaches outside the test: the home folder is made up (set before anything is loaded), Claude is a
// stand-in, and whatever would open a window, start a program, write the registry or end the board is replaced
// through createServer's deps.out. The two "terminal sessions" are processes this test starts itself, so the routes
// that end a session end something real that belongs to the test.
const fs = require('fs');
const os = require('os');
const path = require('path');
const HOME = tmpDir('session-board-test-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });

const test = require('node:test');
const assert = require('node:assert');
const WIN_ONLY = { skip: process.platform !== 'win32' && 'Windows only: Windows paths and tools (the Mac side: tests/mac.test.js, tests/mac-e2e.js)' };
const http = require('http');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { createServer } = require('../server');
const S = require('../lib/sessions');
const { Channels } = require('../lib/chat');
const { Keeper } = require('../lib/keep');
const { InboxService } = require('../lib/inbox');
const { Monthly } = require('../lib/monthly');

const TOKEN = 'ab'.repeat(24);
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const T1 = uuid(1), T2 = uuid(2), PAST = uuid(3), PAST2 = uuid(4);

// ── what stands in for the outside world ──
const did = [];                                   // every outward action asked for, in order
const explained = [];                             // the prompts the 說明 of a harness suggestion was asked with
const secEars = { at: null, text: '', wrote: 0, stopped: 0, whisper: true };   // the secretary's ears, stand-ins
let lineOn = false; const pushed = [];              // LINE: connected or not, what was pushed
const procs = [];                                 // Claude processes "started"
const fakeSpawn = (bin, args, opts) => {
  const p = new EventEmitter(); p.pid = 900000 + procs.length; p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.stdin = Object.assign(new EventEmitter(), { written: [], write(s, cb) { try { this.written.push(JSON.parse(s)); } catch (e) { this.written.push(s); } if (cb) setImmediate(cb); return true; }, end() { setImmediate(() => p.emit('exit', 0)); } });
  p.kill = () => { setImmediate(() => p.emit('exit', null)); }; p.unref = () => {};
  p.out = (o) => p.stdout.emit('data', JSON.stringify(o) + '\n');
  procs.push({ bin, args, opts, p }); did.push('spawn ' + bin);
  return p;
};
const out = {
  spawn: fakeSpawn,
  focusWindow: async (titles, mode) => { did.push('focusWindow ' + (mode || 'focus')); return { state: 'hit', hwnd: 4242 }; },
  closeWindow: async (hwnd) => { did.push('closeWindow ' + hwnd); return { state: 'closed', stillOpen: false }; },
  pickFolder: async () => { did.push('pickFolder'); return WORK; },
  openTerminal: (args) => { did.push('openTerminal ' + args.join(' ')); },
  powershell: async (script) => { did.push('powershell ' + script); return { line: '{"state":"front"}' }; },
  procTable: async () => { did.push('procTable'); return [{ pid: 7, ppid: 1, name: 'chrome.exe', mem: 5, cpu: 2, at: 1 }, { pid: 8, ppid: 1, name: 'x.exe', mem: 9, cpu: 1, at: 1 }]; },
  convertOffice: async (src, dst) => { did.push('convertOffice'); fs.writeFileSync(dst, '%PDF-1.4 test'); return { ok: true }; },
  autostart: { isOn: () => out._auto, set: (on) => { did.push('autostart ' + on); out._auto = on; return { ok: true }; }, refresh: () => {}, startupDir: () => HOME, NAME: 'session-board.vbs' },
  Keepalive: { isOn: () => !!out._keep, set: (on) => { did.push('keepalive ' + on); out._keep = on; return { ok: true }; }, refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => { did.push('notify register'); return { ok: true }; }, unregister: () => { did.push('notify unregister'); return { ok: true }; }, isRegistered: () => false, ownChainPresent: () => false },
  kill: (pid) => { did.push('kill ' + pid); process.kill(pid); },
  exit: (code) => { did.push('exit ' + code); },
  gitRun: (cmd, args, opts, cb) => {
    did.push('git ' + args.slice(4).join(' '));
    const a = args.slice(4).join(' ');
    if (out._noRepo) return cb(new Error('fatal: not a git repository'), '', 'fatal: not a git repository (or any of the parent directories): .git');
    if (a === 'rev-parse --show-toplevel') return cb(null, WORK.replace(/\\/g, '/') + '\n', '');
    if (a === 'rev-parse --abbrev-ref HEAD') return cb(null, 'main\n', '');
    if (a.startsWith('status ')) return cb(null, ' M src/a.js\0R  new name.txt\0old name.txt\0?? 新檔.md\0', '');
    if (a.startsWith('diff --numstat')) return cb(null, '3\t1\tsrc/a.js\0' + '0\t0\t\0old name.txt\0new name.txt\0', '');
    if (a === 'diff HEAD -- src/a.js') return cb(null, 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,3 @@\n keep\n-old\n+new\n', '');
    return cb(new Error('unexpected git call: ' + a), '', 'unexpected');
  },
  goalRun: null,
  explain: async (cwd, prompt) => { did.push('explain in ' + path.basename(cwd)); explained.push(prompt); if (prompt.includes('slow')) await new Promise((r) => setTimeout(r, 300)); return { ok: true, answer: '說明 ' + explained.length, cost: 0.01, ms: 5 }; },
  btw: async (sid, cwd, question) => { did.push('btw ' + sid.slice(-2) + ' in ' + path.basename(cwd)); if (question === 'slow') await new Promise((r) => setTimeout(r, 300)); return question === 'fail' ? { ok: false, error: '沒有回答', ms: 1 } : { ok: true, answer: '答：' + question, cost: 0.01, ms: 5 }; },
  shell: async (command, cwd) => { did.push('shell ' + command); return command === 'boom' ? { ok: false, code: null, stdout: '', stderr: '', error: 'stopped', shell: 'bash', ms: 1 } : { ok: true, code: 0, stdout: 'out of ' + command + '\n', stderr: '', shell: 'bash', ms: 1 }; },
};

// ── the made-up machine ──
const children = [];
const sleeper = () => { const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true }); children.push(c); return c; };
const line = (o) => JSON.stringify(o);
const UID = (sid) => 'bbbbbbbb-0000-4000-8000-' + sid.slice(-12);   // the entry that holds the picture
const AID = (sid) => 'aaaaaaaa-0000-4000-8000-' + sid.slice(-12);   // the entry that holds the tool call
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
function transcript(sid, cwd, when) {
  const dir = path.join(CLAUDE, 'projects', S.encodeCwd(cwd)); fs.mkdirSync(dir, { recursive: true });
  const ts = new Date(when).toISOString();
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), [
    line({ type: 'user', uuid: UID(sid), sessionId: sid, cwd, timestamp: ts, promptId: 'p1', message: { role: 'user', content: [{ type: 'text', text: '請看這張圖 ' + sid.slice(-1) }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] } }),
    line({ type: 'assistant', uuid: AID(sid), sessionId: sid, cwd, timestamp: ts, message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '好的' }, { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'echo hi' } }], usage: { input_tokens: 10, output_tokens: 20 } } }),
    line({ type: 'user', uuid: 'u2-' + sid, sessionId: sid, cwd, timestamp: ts, toolUseResult: { stdout: 'hi' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'hi' }] } }),
    line({ type: 'assistant', uuid: 'a2-' + sid, sessionId: sid, cwd, timestamp: ts, message: { id: 'm2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: '做完了' }], usage: { input_tokens: 10, output_tokens: 20 }, stop_reason: 'end_turn' } }),
    line({ type: 'user', uuid: 'e1-' + sid, sessionId: sid, cwd, timestamp: new Date(when + 1000).toISOString(), toolUseResult: { filePath: path.join(cwd, 'src', 'a.js'), oldString: 'x', newString: 'y', originalFile: 'x', structuredPatch: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: [' keep', '-old line', '+new line', '+another'] }], userModified: false, replaceAll: false }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } }),
    line({ type: 'user', uuid: 'e2-' + sid, sessionId: sid, cwd, timestamp: new Date(when + 2000).toISOString(), toolUseResult: { filePath: path.join(cwd, 'src', 'a.js'), oldString: 'y', newString: 'z', originalFile: 'y', structuredPatch: [{ oldStart: 9, oldLines: 1, newStart: 10, newLines: 1, lines: ['-second old', '+second new'] }] }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'ok' }] } }),
    line({ type: 'user', uuid: 'e3-' + sid, sessionId: sid, cwd, timestamp: new Date(when + 3000).toISOString(), toolUseResult: { type: 'create', filePath: path.join(cwd, 'note.md'), content: '# hi\nsecond', structuredPatch: [], originalFile: null }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] } }),
    line({ type: 'user', uuid: 'e4-' + sid, sessionId: sid, cwd, timestamp: new Date(when + 4000).toISOString(), toolUseResult: { type: 'create', filePath: path.join(HOME, 'elsewhere', 'scratch.txt'), content: 'tmp', structuredPatch: [], originalFile: null }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't5', content: 'ok' }] } }),
    line({ type: 'ai-title', aiTitle: '測試對話 ' + sid.slice(-1), sessionId: sid }),
  ].join('\n') + '\n');
}
function terminalSession(sid) {
  const c = sleeper();
  fs.writeFileSync(path.join(CLAUDE, 'sessions', c.pid + '.json'), JSON.stringify({ pid: c.pid, sessionId: sid, cwd: WORK, startedAt: Date.now(), version: '2.1.325', kind: 'interactive', entrypoint: 'cli', name: 'term ' + sid.slice(-1), status: 'idle', updatedAt: Date.now(), statusUpdatedAt: Date.now() }));
  transcript(sid, WORK, Date.now());
  c.on('exit', () => { try { fs.unlinkSync(path.join(CLAUDE, 'sessions', c.pid + '.json')); } catch (e) {} });   // as Claude Code does when it ends
  return c;
}

let server, port, channels, keeper, inbox, asked = new Set();
const setupRuns = [];   // what the first page asked claude to do (its version, an install)
// a schedule said in words (lib/ruleparse.js) without Claude, and no calendar fetched from the net
const ruleAsked = [];
const ruleAsk = async (text) => { ruleAsked.push(text); return /看不懂/.test(text) ? { ok: false, error: '看不懂這句排程：不是時間' } : { ok: true, rule: { cron: '0 15 LW * *', workday: undefined, explain: '每月最後一個工作天 15:00' } }; };
let calAsks = 0;   // (how often the working-day calendars were asked for outside)
const calFetch = async () => { calAsks++; return { ok: false, status: 503 }; };
let quotaAsks = 0;   // times the 額度 card's ↻ reached cc-statusline (deps.refreshQuota)
const { freePort } = require('./_tmp');   // skips the ports browsers and fetch refuse
test.before(async () => {
  terminalSession(T1); terminalSession(T2);
  transcript(PAST, WORK, Date.now() - 3600000); transcript(PAST2, WORK, Date.now() - 7200000);
  fs.writeFileSync(path.join(WORK, 'note.md'), '# hi\n'); fs.writeFileSync(path.join(WORK, 'a.docx'), 'not really'); fs.writeFileSync(path.join(WORK, 'run.ps1'), 'x'); fs.writeFileSync(path.join(WORK, 'old.doc'), 'x');
  fs.mkdirSync(path.join(WORK, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(WORK, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: reads the change\n---\nYou review.\n');
  channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: fakeSpawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  keeper = new Keeper(path.join(CLAUDE, 'session-board', 'keep.json'));
  inbox = new InboxService({ fetch: async () => ({ ok: false, status: 500, json: async () => ({}) , text: async () => '' }), triageRun: async () => ({ ok: true, items: [] }) });
  const monthly = new Monthly({ run: (exe, args, opts, cb) => cb(null, JSON.stringify({ ok: true, month: args[1], computedAt: Date.now(), daysInMonth: 30, total: { cost: 12.5, tok: 1000 }, files: 1, sessions: [], roles: [], days: [], models: [], projects: [] })) });
  port = await freePort();
  server = createServer(TOKEN, port, {
    edgeVoice: { can: () => secEars.edge === true, warm() {}, say: async (t) => { secEars.aloud.push(t); return { ok: true }; } },
    nameEar: { status: () => ({ state: 'ready' }), touch() {}, stop() { secEars.stopped++; }, check: async () => ({ ok: true, at: secEars.at }), install: async () => ({ ok: true }) },
    askEar: { probe: async () => ({ ok: secEars.whisper, error: 'no module' }), warm: async () => {}, stop() {}, transcribe: async () => { secEars.wrote++; return secEars.text === null ? { ok: false, error: 'x' } : { ok: true, text: secEars.text }; } },
    voiceSec: { talk: async (t, ask) => ({ reply: t + '/' + ask }), news: () => [{ id: 3, text: '做完了' }], open: () => ({ id: 3, text: '做完了' }) },
    refreshQuota: async () => { quotaAsks++; return { ok: true, asked: quotaAsks === 1, at: 1795803261984, tried: 1795803259666 }; }, recFetch: async () => ({ ok: false, status: 404 }), recAsk: async () => ({ ok: false }), drawLook: async () => ({ ok: true, text: '橘色', turns: 2, tokens: 5 }), drawAsk: async () => ({ ok: true, tokens: 9, text: [1, 2].map((r) => '<svg viewBox="0 0 96 96"><circle cx="48" cy="48" r="' + r + '" fill="#f90"/></svg>').join('') }), lineConnected: () => lineOn, linePush: async (t) => { pushed.push(t); return pushed.length > 1 ? { ok: false, error: 'LINE 沒有收下（429）' } : { ok: true }; }, digestAsk: async () => ({ ok: true, text: '{"items":[]}' }), channels, keeper, inbox, monthly, ruleAsk, calFetch, pluginsInstalled: () => ({ harness: { name: 'harness', installs: [{ scope: 'user', project: '' }] }, goal2: { name: 'goal2', installs: [] } }), goal2: new (require('../lib/goal2').Goal2)({ root: null }), remoteInfo: async () => ({ ok: false, why: 'test' }), setupRun: (bin, args, o, cb) => { setupRuns.push(args.join(' ')); cb(null, args[0] === '--version' ? '2.1.330 (Claude Code)' : 'installed', ''); }, noTimers: true, out, tell: (t, x) => did.push('tell ' + t), peer: async () => ({ ok: true }), peerCheck: async () => true, locateRoots: async () => [path.join(HOME, 'Videos'), path.join(HOME, 'Desktop')] });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
test.after(() => {
  for (const c of children) { try { c.kill(); } catch (e) {} }
  try { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } catch (e) {}
  try { require('../lib/db').close(require('../lib/db').DB_FILE); } catch (e) {}
  setTimeout(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {} process.exit(process.exitCode || 0); }, 300).unref();
});

const ask = (p, opt = {}) => new Promise((resolve, reject) => {
  asked.add((opt.body === undefined ? 'GET ' : 'POST ') + p.split('?')[0]);
  const body = opt.body === undefined ? null : Buffer.from(JSON.stringify(opt.body), 'utf8');
  const headers = Object.assign({ 'x-board-token': TOKEN }, body ? { 'content-type': 'application/json', 'content-length': body.length } : {}, opt.headers || {});
  const req = http.request(Object.assign({ host: '127.0.0.1', port, path: p, method: opt.method || (body ? 'POST' : 'GET'), headers }, opt.localAddress ? { localAddress: opt.localAddress } : {}), (res) => {
    const parts = []; res.on('data', (c) => { parts.push(c); if (opt.firstChunk) { resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }); req.destroy(); } });
    res.on('end', () => { const buf = Buffer.concat(parts); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch (e) {} resolve({ status: res.statusCode, headers: res.headers, text: buf.toString('utf8'), bytes: buf, json: j || {} }); });
  });
  req.on('error', (e) => { if (!opt.firstChunk) reject(e); }); if (body) req.write(body); req.end();
});
const get = (p) => ask(p);
const post = (p, body) => ask(p, { body: body || {} });
const enc = encodeURIComponent;
const since = (n) => did.slice(n);

test('the rules that hold for every address', async () => {
  assert.strictEqual((await ask('/api/sessions', { method: 'PUT' })).status, 405);
  assert.strictEqual((await ask('/api/new', { method: 'POST', headers: { 'content-type': 'text/plain' } })).status, 415, 'a form from another page cannot post');
  assert.strictEqual((await get('/api/nothing-here')).status, 404);
  assert.strictEqual((await post('/api/nothing-here')).status, 404);
  assert.strictEqual((await post('/api/inbox/nothing-here')).status, 404);
  assert.strictEqual((await get('/somewhere-else')).status, 404);
  const ping = await ask('/api/ping', { headers: { 'x-board-token': '' } });
  assert.strictEqual(ping.status, 200); assert.strictEqual(ping.json.app, 'session-board');
});

test('reading: sessions, one conversation, its figures', async () => {
  const s = await get('/api/sessions');
  assert.strictEqual(s.status, 200);
  const t1 = s.json.sessions.find((x) => x.sessionId === T1);
  assert.ok(t1 && t1.owner === 'terminal' && !t1.headless, JSON.stringify(t1));
  assert.ok(s.json.page && s.json.version);

  const m = await get('/api/messages?sid=' + T1 + '&max=50');
  assert.strictEqual(m.status, 200);
  assert.ok(m.json.items.some((x) => x.role === 'user' && /請看這張圖/.test(x.text)));
  // a page asks for 120 (max= no longer widens it); from where to the end: up to 1 000, and says so (review 2026-12-08)
  assert.deepStrictEqual([m.json.max, typeof m.json.from], [120, 'number']);
  const ma = await get('/api/messages?sid=' + T1 + '&after=0');
  assert.deepStrictEqual([ma.status, ma.json.max, ma.json.items.length], [200, 1000, m.json.items.length]);
  // both: a page before a place, no further back than another (the part between, read page by page) - a page of 120
  const mb = await get('/api/messages?sid=' + T1 + '&before=' + 1e9 + '&after=0');
  assert.deepStrictEqual([mb.status, mb.json.max, mb.json.items.length], [200, 120, m.json.items.length]);
  assert.strictEqual((await get('/api/messages?sid=' + uuid(99))).status, 404);

  const u = m.json.items.find((x) => x.role === 'user');
  const im = await get('/api/image?sid=' + T1 + '&id=' + enc(u.id) + '&i=' + u.imgAt[0]);
  assert.strictEqual(u.id, UID(T1)); assert.deepStrictEqual(u.imgAt, [1], 'the page is told where in the message the picture is');
  assert.strictEqual(im.status, 200); assert.strictEqual(im.headers['content-type'], 'image/png');
  assert.deepStrictEqual([...im.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.strictEqual((await get('/api/image?sid=' + T1 + '&id=nope&i=0')).status, 404);
  assert.strictEqual((await get('/api/image?sid=' + uuid(99) + '&id=x&i=0')).status, 404);

  const tool = await get('/api/tool?sid=' + T1 + '&id=' + AID(T1) + ':1');
  assert.strictEqual(tool.status, 200, tool.text); assert.strictEqual(tool.json.tool, 'Bash');
  assert.strictEqual((await get('/api/tool?sid=' + T1 + '&id=none')).status, 404);
  assert.strictEqual((await get('/api/tool?sid=' + uuid(99) + '&id=' + AID(T1) + ':1')).status, 404);

  const st = await get('/api/stats?sid=' + T1);
  assert.strictEqual(st.status, 200); assert.ok('quota' in st.json && 'agents' in st.json);
  assert.strictEqual((await get('/api/stats?sid=' + uuid(99))).status, 404);

  assert.strictEqual((await get('/api/quota')).status, 200);
  const w = await get('/api/warroom'); assert.strictEqual(w.status, 200); assert.ok('quota' in w.json);
  const us = await get('/api/usage?month=2026-10'); assert.strictEqual(us.status, 200); assert.strictEqual(us.json.total.cost, 12.5);
  assert.deepStrictEqual(us.json.providers.rows.map((r) => r.provider), ['claude', 'codex', 'copilot', 'gemini', 'antigravity'], 'the per-provider rows ride with the month (2026-12-11, gemini 2026-12-18, antigravity 2026-12-28)');
  assert.strictEqual(us.json.providers.month, '2026-10');
  assert.strictEqual((await get('/api/usage?month=nonsense')).status, 400);
  assert.strictEqual((await get('/api/task?sid=' + T1 + '&id=1')).status, 404);
});

test('stopped on a refused step: a terminal session waits for you to authorize it, until you say something (asked 2026-12-03)', async () => {
  const f = S.findTranscript(T1, WORK, S.DEFAULTS.projectsDir); const was = fs.readFileSync(f, 'utf8');
  const den = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you believe';
  try {
    fs.appendFileSync(f, line({ type: 'user', uuid: 'den-1', sessionId: T1, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x9', is_error: true, content: den }] } }) + '\n'
      + line({ type: 'assistant', uuid: 'den-2', sessionId: T1, cwd: WORK, timestamp: new Date().toISOString(), message: { id: 'm9', role: 'assistant', content: [{ type: 'text', text: '被擋下了，請授權' }] } }) + '\n');
    await new Promise((r) => setTimeout(r, 1100));
    const a = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T1);
    assert.deepStrictEqual([a.status, a.blocked, a.group], ['idle', true, 'yours']);
    fs.appendFileSync(f, line({ type: 'user', uuid: 'den-3', sessionId: T1, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: '我授權你照做' } }) + '\n');
    await new Promise((r) => setTimeout(r, 1100));
    const b = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T1);
    assert.strictEqual(!!b.blocked, false, 'you spoke after it');
  } finally { fs.writeFileSync(f, was); }
});

test('when you last spoke: told with each session, and what the board sent in your place does not count', async () => {
  const Past = require('../lib/past');
  const t1 = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T1);
  assert.ok(t1.saidAt > Date.now() - 60000 && t1.saidAt <= Date.now(), 'the time of the message in its transcript: ' + t1.saidAt);
  const f = path.join(HOME, 'said.jsonl');
  const u = (text, at) => line({ type: 'user', sessionId: 'x', cwd: WORK, timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });
  fs.writeFileSync(f, [u('早上說的', 1000000), u('下午說的', 2000000), u('（看板自動送出）這個 session 剛才因為用量額度用完而停下', 3000000)].join('\n') + '\n');
  assert.strictEqual(Past.ends(f).lastAt, 3000000); assert.strictEqual(Past.saidAtOf(f), 2000000);
  // far more than the end of the file holds has happened since: still found
  const noise = line({ type: 'assistant', sessionId: 'x', message: { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(4000) }] } });
  fs.appendFileSync(f, new Array(400).fill(noise).join('\n') + '\n');
  assert.strictEqual(Past.saidAtOf(f), 2000000, 'only what was added is read, and nothing of yours is in it');
  // you speak again, and the line after it is still being written
  fs.appendFileSync(f, u('晚上說的', 4000000) + '\n' + u('寫到一半', 5000000).slice(0, 40));
  assert.strictEqual(Past.saidAtOf(f), 4000000);
  fs.appendFileSync(f, u('寫到一半', 5000000).slice(40) + '\n');
  assert.strictEqual(Past.saidAtOf(f), 5000000, 'the line that was half written counts once it is whole');
  // a picture with no words is still you speaking; a tool result is not
  fs.appendFileSync(f, line({ type: 'user', timestamp: new Date(6000000).toISOString(), message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] } }) + '\n'
    + line({ type: 'user', timestamp: new Date(7000000).toISOString(), toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }) + '\n');
  assert.strictEqual(Past.saidAtOf(f), 6000000);
  const g = path.join(HOME, 'said2.jsonl');
  fs.writeFileSync(g, u('（看板自動送出）只有這一句', 3000000) + '\n');
  assert.strictEqual(Past.saidAtOf(g), 0);
  assert.strictEqual(Past.saidAtOf(path.join(HOME, 'no-such.jsonl')), 0);
});

test('what you said last, after a long turn: never how the conversation began, and the same message the time is of (2026-11-23)', async () => {
  const Past = require('../lib/past');
  const f = path.join(HOME, 'long-turn.jsonl');
  const u = (text, at) => line({ type: 'user', sessionId: 'x', cwd: WORK, timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });
  const noise = line({ type: 'assistant', sessionId: 'x', message: { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(4000) }] } });
  const much = new Array(400).fill(noise).join('\n');   // 1.6 MB: more than the end that is looked at
  fs.writeFileSync(f, [u('最開頭那句', 1000000), much, u('跑', 2000000), much, u('<task-notification>不是你說的</task-notification>', 3000000)].join('\n') + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f), Past.ends(f).last, Past.ends(f).lastAt, Past.ends(f).first], ['跑', 2000000, '跑', 2000000, '最開頭那句']);
  // what is added later is read forward, words and time together
  fs.appendFileSync(f, u('再說一句', 4000000) + '\n' + much + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f), Past.ends(f).last], ['再說一句', 4000000, '再說一句']);
  // the board's words in your place: shown as the latest (the page says 看板：), the time stays yours
  fs.appendFileSync(f, u('（看板自動送出）接著做', 5000000) + '\n');
  assert.deepStrictEqual([Past.lastSaid(f), Past.saidAtOf(f)], ['（看板自動送出）接著做', 4000000]);
  // read from the start by another file: the same answer
  const g = path.join(HOME, 'long-turn2.jsonl'); fs.copyFileSync(f, g);
  assert.deepStrictEqual([Past.lastSaid(g), Past.saidAtOf(g)], ['（看板自動送出）接著做', 4000000]);
  // a picture with no words: yours, said so
  fs.appendFileSync(g, line({ type: 'user', timestamp: new Date(6000000).toISOString(), message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }] } }) + '\n');
  assert.deepStrictEqual([Past.lastSaid(g), Past.saidAtOf(g)], ['（圖片）', 6000000]);
  assert.strictEqual(Past.lastSaid(path.join(HOME, 'no-such.jsonl')), '');
});

test('what a session changed: from its own transcript, and what is uncommitted in its folder', async () => {
  const C = require('../lib/changes');
  assert.strictEqual((await get('/api/changes?sid=' + uuid(99))).status, 404);
  const s = await get('/api/changes?sid=' + T1); assert.strictEqual(s.status, 200, s.text);
  assert.deepStrictEqual(s.json.files.map((x) => [x.rel, x.adds, x.dels, x.changes, x.created, x.exists]), [
    [path.join(HOME, 'elsewhere', 'scratch.txt'), 1, 0, 1, true, false],   // outside the folder: its full path, and it is not there
    ['note.md', 2, 0, 1, true, true],
    [path.join('src', 'a.js'), 3, 2, 2, false, false],
  ], 'newest first; a file changed twice is one row');
  assert.deepStrictEqual([s.json.adds, s.json.dels], [6, 2]);
  // what its replies handed you: the files that are there and the links, once each, newest first - not its own folder,
  // not a path that is not there, not what only a subagent or a tool output named
  {
    const tr = S.findTranscript(T1, WORK, path.join(CLAUDE, 'projects')); const before = fs.readFileSync(tr);
    const say = (text, at) => line({ type: 'assistant', sessionId: T1, cwd: WORK, timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
    fs.appendFileSync(tr, [
      say('改好了：`a.docx`，看 ' + WORK + '\\ 裡面。參考 https://example.com/spec.', Date.now() - 5000),
      say('還有 `note.md` 和 `missing.txt`：\n```\n' + path.join(WORK, 'a.docx') + '\n```\n詳見 https://example.com/b', Date.now() - 1000),
      line({ type: 'user', sessionId: T1, timestamp: new Date().toISOString(), toolUseResult: { stdout: 'x' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'z', content: '`run.ps1` https://example.com/tool' }] } }),
    ].join('\n') + '\n');
    try {
      const g = await get('/api/changes?sid=' + T1); assert.strictEqual(g.status, 200, g.text);
      assert.deepStrictEqual(g.json.given.map((x) => path.basename(x.abs)), ['note.md', 'a.docx'], 'newest reply first (in it, in the order written), once each');
      assert.deepStrictEqual(g.json.links.map((x) => x.url), ['https://example.com/b', 'https://example.com/spec']);
      assert.strictEqual(g.json.linksTotal, 2, 'how many there are, the list being cut at 50');
      // where each was last named: the reply as the conversation shows it (its uuid and the block's place), to jump to
      const h = await get('/api/messages?sid=' + T1 + '&max=50'); assert.strictEqual(h.status, 200, h.text);
      const ids = new Set((h.json.items || h.json.messages || []).filter((x) => x.role === 'assistant').map((x) => x.id));
      assert.ok(ids.size >= 2, 'the replies are in what the page is given: ' + Object.keys(h.json));
      for (const x of g.json.given.concat(g.json.links)) assert.ok(x.ref || x.id, 'has where it was named');
      for (const r of g.json.given.map((x) => x.ref).concat(g.json.links.map((x) => x.id))) assert.ok(ids.has(r), r + ' is a reply the conversation shows');
      // pressed: kept, above what is guessed (lib/delivered.js; the rest of it: tests/delivered.test.js)
      const deliv = (r) => r.json.given.filter((x) => x.deliv).map((x) => path.basename(x.abs));
      assert.deepStrictEqual(deliv(g), ['a.docx']);
      assert.strictEqual((await post('/api/delivered', { sessionId: T1, path: path.join(WORK, 'note.md'), on: true })).status, 200);
      assert.strictEqual((await post('/api/delivered', { sessionId: T1, path: path.join(WORK, 'a.docx'), on: false })).status, 200);
      assert.deepStrictEqual(deliv(await get('/api/changes?sid=' + T1)), ['note.md']);
    } finally { fs.writeFileSync(tr, before); }
  }
  const d = await get('/api/changes/file?sid=' + T1 + '&path=' + enc(path.join(WORK, 'src', 'a.js'))); assert.strictEqual(d.status, 200, d.text);
  assert.deepStrictEqual(d.json.items.map((x) => [x.kind, x.adds, x.dels, x.hunks[0].oldStart, x.hunks[0].lines]), [['edit', 2, 1, 3, [' keep', '-old line', '+new line', '+another']], ['edit', 1, 1, 9, ['-second old', '+second new']]]);
  const n = await get('/api/changes/file?sid=' + T1 + '&path=' + enc(path.join(WORK, 'note.md')));
  assert.deepStrictEqual([n.json.items[0].kind, n.json.items[0].lines], ['create', ['# hi', 'second']]);
  assert.strictEqual((await get('/api/changes/file?sid=' + T1 + '&path=' + enc(path.join(WORK, 'never-touched.js')))).status, 404);
  assert.strictEqual((await get('/api/changes/file?sid=' + uuid(99) + '&path=x')).status, 404);
  // a path written with other capitals or separators is the same file on this system
  if (process.platform === 'win32') assert.strictEqual((await get('/api/changes/file?sid=' + T1 + '&path=' + enc(path.join(WORK, 'SRC', 'A.JS').replace(/\\/g, '/')))).status, 200);

  // only what has been added is read the next time, and a line still being written waits for its end
  const tf = S.findTranscript(T1, WORK, S.DEFAULTS.projectsDir);
  const more = line({ type: 'user', uuid: 'e9', timestamp: new Date(Date.now() + 60000).toISOString(), toolUseResult: { filePath: path.join(WORK, 'late.js'), structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] }, message: { role: 'user', content: [] } });
  fs.appendFileSync(tf, more.slice(0, 50));
  assert.strictEqual((await C.summary(tf, WORK)).files.length, 3, 'half a line: not counted, and not lost');
  fs.appendFileSync(tf, more.slice(50) + '\n');
  assert.deepStrictEqual((await C.summary(tf, WORK)).files.map((x) => x.name)[0], 'late.js');
  // what a subagent of the session changed is the session's too
  const sub = path.join(tf.replace(/\.jsonl$/, ''), 'subagents'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), line({ type: 'user', uuid: 's1', timestamp: new Date(Date.now() + 61000).toISOString(), toolUseResult: { filePath: path.join(WORK, 'late.js'), structuredPatch: [{ oldStart: 2, oldLines: 0, newStart: 2, newLines: 1, lines: ['+by a subagent'] }] }, message: { role: 'user', content: [] } }) + '\n');
  const late = (await C.summary(tf, WORK)).files.find((x) => x.name === 'late.js');
  assert.deepStrictEqual([late.changes, late.bySubagent, late.adds], [2, 1, 2]);
  // entries that are not changes
  assert.strictEqual(C.changeOf({ toolUseResult: { stdout: 'x' } }), null); assert.strictEqual(C.changeOf({ toolUseResult: 'text' }), null); assert.strictEqual(C.changeOf({}), null);
  assert.strictEqual(C.changeOf({ toolUseResult: { filePath: 'a', structuredPatch: [] } }), null, 'a result with a path but nothing changed');
  const long = C.changeOf({ toolUseResult: { type: 'create', filePath: 'big.txt', content: new Array(1000).fill('l').join('\n') } });
  assert.deepStrictEqual([long.adds, long.lines.length, long.more], [1000, C.CONTENT_LINES, 1000 - C.CONTENT_LINES]);

  // git
  assert.strictEqual((await get('/api/changes/git?sid=' + uuid(99))).status, 404);
  const g = await get('/api/changes/git?sid=' + T1); assert.strictEqual(g.status, 200, g.text);
  assert.deepStrictEqual([g.json.repo, g.json.branch, g.json.adds, g.json.dels], [true, 'main', 3, 1]);
  assert.deepStrictEqual(g.json.files.map((x) => [x.path, x.status, x.adds, x.dels, x.untracked]), [['src/a.js', '修改', 3, 1, false], ['new name.txt', '改名', 0, 0, false], ['新檔.md', '新檔（未加入 git）', 0, 0, true]]);
  const gf = await get('/api/changes/gitfile?sid=' + T1 + '&path=' + enc('src/a.js')); assert.strictEqual(gf.status, 200, gf.text); assert.match(gf.json.text, /^diff --git/);
  const nf = await get('/api/changes/gitfile?sid=' + T1 + '&path=' + enc('新檔.md')); assert.strictEqual(nf.json.untracked, true);
  const before = did.length;
  assert.strictEqual((await get('/api/changes/gitfile?sid=' + T1 + '&path=' + enc('../../outside.txt'))).status, 404, 'a path git did not list is not handed to git');
  assert.ok(!since(before).some((x) => x.includes('outside.txt')));
  assert.strictEqual((await get('/api/changes/gitfile?sid=' + uuid(99) + '&path=x')).status, 404);
  out._noRepo = true;
  const no = await get('/api/changes/git?sid=' + T1); assert.deepStrictEqual([no.status, no.json.repo, no.json.reason], [200, false, '這個資料夾不在 git 裡']);
  assert.strictEqual((await get('/api/changes/gitfile?sid=' + T1 + '&path=' + enc('src/a.js'))).status, 404);
  out._noRepo = false;
});

test('a question on the side: answered from the conversation, for any session that has one', async () => {
  assert.strictEqual((await post('/api/btw', { sessionId: uuid(99), question: 'x' })).status, 404);
  assert.strictEqual((await post('/api/btw', { sessionId: T1, question: '   ' })).status, 400);
  assert.strictEqual((await post('/api/btw', { sessionId: T1, question: 'x'.repeat(4001) })).status, 400);
  const n = did.length;
  const r = await post('/api/btw', { sessionId: T1, question: '剛剛那個檔案叫什麼' }); assert.strictEqual(r.status, 200, r.text);
  assert.deepStrictEqual([r.json.ok, r.json.answer], [true, '答：剛剛那個檔案叫什麼']);
  assert.deepStrictEqual(since(n), ['btw 01 in work'], 'a terminal session can be asked too: only its transcript is read');
  assert.strictEqual((await post('/api/btw', { sessionId: T1, question: 'fail' })).status, 502);
  const [a, b] = await Promise.all([post('/api/btw', { sessionId: T1, question: 'slow' }), new Promise((res) => setTimeout(res, 60)).then(() => post('/api/btw', { sessionId: T1, question: 'second' }))]);
  assert.deepStrictEqual([a.status, b.status], [200, 409], 'one at a time for a session');
  assert.strictEqual((await post('/api/btw', { sessionId: T1, question: 'again' })).status, 200, 'and free again afterwards');
  const A = require('../lib/aside');
  const args = A.argsFor('abc');
  assert.ok(args.includes('--fork-session') && args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'), 'a copy, not saved, with nothing it could act through');
  assert.strictEqual(args[args.indexOf('--tools') + 1], '');
  assert.strictEqual(args[args.indexOf('--setting-sources') + 1], '', 'no settings: none of your hooks run in the copy');
  const gone = await A.ask('abc', HOME, 'x', { bin: path.join(HOME, 'no-such-claude.exe') }); assert.strictEqual(gone.ok, false);
});

test('說明 of a harness suggestion: in no conversation, read-only, told another way when asked again', async () => {
  const A = require('../lib/aside');
  const ea = A.explainArgs();
  assert.ok(ea.includes('--no-session-persistence') && ea.includes('--strict-mcp-config') && !ea.includes('--resume'), 'nothing resumed, nothing saved');
  assert.strictEqual(ea[ea.indexOf('--tools') + 1], 'Read,Grep,Glob', 'it may read the file the suggestion is about, not change anything');
  assert.ok(ea.indexOf('--setting-sources') > 0 && ea[ea.indexOf('--setting-sources') + 1] === '', 'no settings: the folder\'s hooks do not run');
  const x = { id: 'p-20261101-01', level: 'red', kind: 'hook', action: 'update', target: '.claude/hooks/learn-lib.js', summary: '淘汰候選沒有記錄機制', content: '加一個 reviewed 欄位' };
  const first = A.explainPrompt(x);
  assert.ok(first.includes('p-20261101-01') && first.includes('.claude/hooks/learn-lib.js') && first.includes('加一個 reviewed 欄位') && first.includes('核可會怎樣／駁回會怎樣'));
  assert.ok(!first.includes('看不懂）'), 'the first time there is nothing earlier');
  const again = A.explainPrompt(x, ['第一版的講法', '', 42, '第二版的講法']);
  assert.ok(again.includes('--- 第 1 版（看不懂）---\n第一版的講法') && again.includes('--- 第 2 版（看不懂）---\n第二版的講法') && again.includes('完全不同的講法'), 'pressed again: the earlier ones go with it, to be told another way');
  assert.ok(!again.includes('42'), 'only text counts as an earlier explanation');
  // it really is run that way: the arguments and the prompt on its input
  let seen = null;
  const fake = (bin, args, opt) => { const { EventEmitter } = require('events'); const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); let input = ''; p.stdin = { on() {}, write(t) { input += t; }, end() { seen = { args, cwd: opt.cwd, input }; setImmediate(() => { p.stdout.emit('data', JSON.stringify({ result: '白話說明', total_cost_usd: 0.02 })); p.emit('close'); }); } }; p.kill = () => {}; return p; };
  const r = await A.explain(WORK, first, { spawn: fake });
  assert.deepStrictEqual([r.ok, r.answer, seen.cwd, seen.input === first, seen.args.join(' ') === ea.join(' ')], [true, '白話說明', WORK, true, true]);
  // the address: the suggestion is read from the folder's own list, not taken from the page
  assert.strictEqual((await post('/api/harness/explain', { cwd: WORK, id: 'p-1' })).status, 404, 'no harness in the folder');
  assert.strictEqual((await post('/api/harness/explain', { cwd: 'relative', id: 'p-1' })).status, 400);
  const H = path.join(WORK, '.claude', 'harness'); fs.mkdirSync(path.join(H, 'learning'), { recursive: true }); fs.writeFileSync(path.join(H, 'README.md'), '# harness');
  fs.writeFileSync(path.join(H, 'learning', 'pending.json'), JSON.stringify({ items: [{ id: 'p-9', status: 'pending', level: 'red', kind: 'hook', target: 'a.js', summary: '要你看' }, { id: 'p-slow', status: 'pending', summary: 'slow' }, { id: 'p-old', status: 'accepted', summary: '舊的' }] }));
  try {
    const before = did.length;
    const one = await post('/api/harness/explain', { cwd: WORK, id: 'p-9', summary: '頁面送來的假摘要' });
    assert.deepStrictEqual([one.status, one.json.answer], [200, '說明 1'], one.text);
    const p1 = explained[explained.length - 1];
    assert.ok(p1.includes('要你看') && !p1.includes('頁面送來的假摘要'), 'the words come from pending.json, not from the page');
    assert.deepStrictEqual(did.slice(before), ['explain in ' + path.basename(WORK)], 'and nothing else: no conversation opened, nothing sent');
    await post('/api/harness/explain', { cwd: WORK, id: 'p-9', before: ['說明 1'] });
    assert.ok(explained[explained.length - 1].includes('--- 第 1 版（看不懂）---\n說明 1'), 'pressed again: the first explanation goes with it');
    assert.strictEqual((await post('/api/harness/explain', { cwd: WORK, id: 'p-old' })).status, 404, 'one already decided is not explained');
    // the second asked once the first is being explained (not after a fixed 60 ms: on a busy machine the first had not
    // got there yet, and both were explained - seen 2026-12-06)
    const n0 = explained.length, first = post('/api/harness/explain', { cwd: WORK, id: 'p-slow' });
    for (let i = 0; i < 500 && explained.length === n0; i++) await new Promise((res) => setTimeout(res, 10));
    const [a, b] = await Promise.all([first, post('/api/harness/explain', { cwd: WORK, id: 'p-slow' })]);
    assert.deepStrictEqual([a.status, b.status], [200, 409], 'one at a time per suggestion');
  } finally { fs.rmSync(path.join(WORK, '.claude', 'harness'), { recursive: true, force: true }); }
});

test('a plugin shows where it is installed: no switch of its own, a room by its folder', async () => {
  const other = tmpDir('sb-other-');
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, pluginsInstalled: () => ({ harness: { name: 'harness', installs: [{ scope: 'project', project: other }] } }), goal2: new (require('../lib/goal2').Goal2)({ root: null }) });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const via = (pp) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: p2, path: pp, headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }));
  fs.mkdirSync(path.join(WORK, '.claude', 'harness'), { recursive: true }); fs.writeFileSync(path.join(WORK, '.claude', 'harness', 'README.md'), '# harness');   // its files are here: only the install decides
  try {
    const s = await via('/api/sessions');
    assert.deepStrictEqual([s.features.integrations.goal2, s.features.integrations.harness], [false, true], 'goal2 not installed: not there; harness installed somewhere: there');
    assert.deepStrictEqual((await via('/api/harness?cwd=' + enc(WORK))).states[WORK], { installed: false }, 'harness is installed for another folder only: this room has no harness line');
  } finally { fs.rmSync(path.join(WORK, '.claude', 'harness'), { recursive: true, force: true }); s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('外掛分析: analysed in the background, kept in a file, only its own answers installed (lib/pluginfit.js)', async () => {
  for (const x of ['GET /api/pluginfit', 'POST /api/pluginfit/analyze', 'POST /api/pluginfit/apply']) asked.add(x);
  let release; const gate = new Promise((r) => { release = r; });
  let slowGo; const slowGate = new Promise((r) => { slowGo = r; });
  const installed = [], file = path.join(HOME, 'pluginfit.json');
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, pluginfitFile: file,
    out: Object.assign({}, out, { pluginInstall: async (cwd, items) => { installed.push([cwd, items.map((x) => x.ref)]); return items.map((x) => ({ ref: x.ref, ok: x.ref !== 'codex@openai-codex', note: x.ref === 'codex@openai-codex' ? 'failed' : '' })); } }),
    pluginfitAsk: async (cwd, st, question) => { if (question === '慢慢回答') { await slowGate; return { ok: true, answer: '慢的回答' }; } return { ok: true, answer: '好', result: Object.assign({}, st.result, { plugins: st.result.plugins.filter((x) => x.ref === 'harness@fulin-plugins') }) }; },
    pluginfitAnalyze: async () => { await gate; return { ok: true, result: { confident: true, profile: null, summary: 's', plugins: [{ ref: 'harness@fulin-plugins', from: 'x', note: '' }, { ref: 'codex@openai-codex', from: 'y', note: '', source: 'openai/codex-plugin-cc' }], skip: [] }, cost: 0.1 }; } });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const st = async () => (await call('/api/pluginfit?cwd=' + enc(WORK))).json;
  try {
    const z = await st(); assert.deepStrictEqual([z.state, z.canRun], ['none', true], 'plugin-manager beside this plugin: it can run');
    assert.strictEqual((await call('/api/pluginfit/analyze', { cwd: path.join(WORK, 'nope') })).status, 400, 'not a folder the board knows');
    assert.strictEqual((await call('/api/pluginfit/apply', { cwd: WORK, refs: ['harness@fulin-plugins'] })).status, 409, 'nothing analysed yet: nothing installed');
    assert.strictEqual((await call('/api/pluginfit/analyze', { cwd: WORK })).status, 202);
    assert.strictEqual((await st()).state, 'running');
    assert.strictEqual((await call('/api/pluginfit/analyze', { cwd: WORK })).status, 409, 'one at a time per folder');
    release(); await new Promise((r) => setTimeout(r, 50));
    const done = await st(); assert.deepStrictEqual([done.state, done.result.plugins.length], ['done', 2]);
    assert.strictEqual(Object.values(JSON.parse(fs.readFileSync(file, 'utf8')))[0].state, 'done', 'kept in a file');
    // the folder's slash commands, cached however it was written: asked for again after an install (asked 2026-12-08)
    const cmdKey = WORK.toUpperCase() + path.sep; channels.commandCache.set(cmdKey, { at: Date.now(), commands: [{ name: 'old' }], stamp: 'x' });
    const a = await call('/api/pluginfit/apply', { cwd: WORK, refs: ['harness@fulin-plugins', 'codex@openai-codex', 'evil@made-up'] });
    assert.deepStrictEqual([a.status, a.json.results.map((x) => x.ok)], [200, [true, false]]);
    assert.ok(!channels.commandCache.has(cmdKey), 'the commands of that folder asked for again');
    assert.deepStrictEqual(installed, [[WORK, ['harness@fulin-plugins', 'codex@openai-codex']]], 'only what the analysis gave');
    const after = await st(); assert.deepStrictEqual([after.applied['harness@fulin-plugins'].ok, after.applied['codex@openai-codex'].note], [true, 'failed']);
    assert.strictEqual((await call('/api/pluginfit/apply', { cwd: WORK, refs: ['evil@made-up'] })).status, 400);
    // a question: kept with the analysis; one that changes the list changes what may be installed
    asked.add('POST /api/pluginfit/ask');
    assert.strictEqual((await call('/api/pluginfit/ask', { cwd: WORK, question: '' })).status, 400);
    const q1 = await call('/api/pluginfit/ask', { cwd: WORK, question: '只留 harness' });
    assert.deepStrictEqual([q1.status, q1.json.changed], [200, true]);
    const t = await st(); assert.deepStrictEqual([t.thread.map((x) => [x.q, x.changed]), t.result.plugins.map((x) => x.ref)], [[['只留 harness', true]], ['harness@fulin-plugins']]);
    assert.strictEqual((await call('/api/pluginfit/apply', { cwd: WORK, refs: ['codex@openai-codex'] })).status, 400, 'taken off the list by the answer: no longer installed from it');
    // a question still being answered while an install finishes: both kept (review 2026-11-21: the later one overwrote the other)
    const slow = call('/api/pluginfit/ask', { cwd: WORK, question: '慢慢回答' });
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual((await call('/api/pluginfit/apply', { cwd: WORK, refs: ['harness@fulin-plugins'] })).status, 200);
    slowGo(); assert.strictEqual((await slow).status, 200, 'not told the analysis was redone: it was not');
    const both = await st(); assert.deepStrictEqual([both.thread.map((x) => x.q), !!both.applied['harness@fulin-plugins']], [['只留 harness', '慢慢回答'], true]);
    // switched off in the folder after the analysis: not shown as recommended, and 套用 refuses it (review 2026-12-03)
    const sl = path.join(WORK, '.claude', 'settings.local.json'), hadSl = fs.existsSync(sl) ? fs.readFileSync(sl) : null;
    fs.mkdirSync(path.dirname(sl), { recursive: true }); fs.writeFileSync(sl, JSON.stringify({ enabledPlugins: { 'harness@fulin-plugins': false } }));
    try {
      assert.deepStrictEqual((await st()).result.plugins.map((x) => x.ref), []);
      const n = installed.length, r = await call('/api/pluginfit/apply', { cwd: WORK, refs: ['harness@fulin-plugins'] });
      assert.deepStrictEqual([r.status, installed.length], [409, n], 'not installed back');
      // analysed again (both recommended), one of the two switched off: the other installed, that one said to be left out
      fs.writeFileSync(sl, JSON.stringify({ enabledPlugins: { 'codex@openai-codex': false } }));
      assert.strictEqual((await call('/api/pluginfit/analyze', { cwd: WORK })).status, 202); await new Promise((r) => setTimeout(r, 100));
      const r2 = await call('/api/pluginfit/apply', { cwd: WORK, refs: ['harness@fulin-plugins', 'codex@openai-codex'] });
      assert.deepStrictEqual([r2.status, installed[installed.length - 1][1], r2.json.skipped], [200, ['harness@fulin-plugins'], ['codex@openai-codex']]);
    } finally { if (hadSl) fs.writeFileSync(sl, hadSl); else fs.rmSync(sl, { force: true }); }
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
  // a board started again finds the answer there
  const p3 = await freePort(); const s3 = createServer(TOKEN, p3, { channels, noTimers: true, noSchedules: true, out, pluginfitFile: file });
  await new Promise((r) => s3.listen(p3, '127.0.0.1', r));
  const again = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: p3, path: '/api/pluginfit?cwd=' + enc(WORK), headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }));
  assert.strictEqual(again.state, 'done'); s3.close(); if (s3.closeAllConnections) s3.closeAllConnections();
  // the kept analysis is read with where each one is as of now (lib/pluginfit.js annotate); that failing: as it was kept
  for (const [annotate, want] of [[(r) => Object.assign({}, r, { plugins: r.plugins.map((x) => Object.assign({}, x, { needs: [{ cmd: 'x-ls', ok: false }] })) }), [{ cmd: 'x-ls', ok: false }]], [() => { throw new Error('boom'); }, undefined]]) {
    const p4 = await freePort(); const s4 = createServer(TOKEN, p4, { channels, noTimers: true, noSchedules: true, out, pluginfitFile: file, pluginfitAnnotate: annotate });
    await new Promise((r) => s4.listen(p4, '127.0.0.1', r));
    const g = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: p4, path: '/api/pluginfit?cwd=' + enc(WORK), headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }));
    assert.deepStrictEqual([g.state, g.result.plugins[0].needs], ['done', want]);
    s4.close(); if (s4.closeAllConnections) s4.closeAllConnections();
  }
});

test('CLAUDE.md 面板: the files listed and checked, an evaluation, a tweak applied, taken back, and a stale one refused (lib/claudemd.js)', async () => {
  for (const x of ['GET /api/claudemd', 'POST /api/claudemd/evaluate', 'POST /api/claudemd/ask', 'POST /api/claudemd/tweak', 'POST /api/claudemd/apply', 'POST /api/claudemd/discard', 'POST /api/claudemd/undo']) asked.add(x);
  const G = path.join(CLAUDE, 'CLAUDE.md'), P = path.join(WORK, 'CLAUDE.md');
  fs.writeFileSync(G, '# 全域\n\n- 一律用繁體中文回覆\n');
  fs.writeFileSync(P, '# 專案\n\n看 `nope/gone.md`。\n\n@missing.md\n\napi_key = abcdefgh12345678\n\n## 規則\n\n- 先跑測試\n');
  const prompts = []; let evalGo; const evalGate = new Promise((r) => { evalGo = r; });
  const explain = async (cwd, prompt) => {
    prompts.push([cwd, prompt]);
    if (prompt.includes('請做一次綜合評估') && prompt.includes('其他專案的 CLAUDE.md')) return { ok: true, answer: '這次沒有照格式回答 {不是 JSON' };
    if (prompt.includes('請做一次綜合評估')) { await evalGate; return { ok: true, answer: JSON.stringify({ summary: '大致清楚', items: [{ kind: 'vague', file: P, line: 3, text: '模糊', suggest: '寫具體' }, { kind: 'nonsense', file: 'C:/elsewhere/x.md', text: '別的檔' }] }) }; }
    if (prompt.includes('照使用者的一句指示')) return { ok: true, answer: JSON.stringify({ after: '## 規則\n\n- 先跑測試，全部通過才 commit', why: '更具體' }) };
    if (prompt.includes('改專案外的')) return { ok: true, answer: JSON.stringify({ answer: '改好了', edit: { file: path.join(HOME, 'outside.md'), before: '外面', after: '裡面' } }) };
    if (prompt.includes('不存在的原文')) return { ok: true, answer: JSON.stringify({ answer: '改好了', edit: { file: P, before: '沒有這一句', after: 'x' } }) };
    return { ok: true, answer: JSON.stringify({ answer: '可以這樣改', edit: { file: P, before: '- 先跑測試', after: '- 先跑測試再說' } }) };
  };
  const file = path.join(HOME, 'claudemd.json'), bak = path.join(HOME, 'claudemd-bak');
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, claudemdFile: file, claudemdBak: bak,
    out: Object.assign({}, out, { explain, gitRun: (cmd, args, opts, cb) => cb(null, args.includes('status') ? ' M CLAUDE.md\n' : '', '') }) });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const view = async (w) => (await call('/api/claudemd?cwd=' + enc(w || ''))).json;
  try {
    // the office's 全域 one: only the files every folder loads
    const g = await view('');
    assert.deepStrictEqual([g.global, g.files.map((f) => [f.kind, f.abs])], [true, [['user', G]]]);
    assert.strictEqual((await call('/api/claudemd?cwd=' + enc(path.join(WORK, 'nope')))).status, 400, 'not a folder the board knows');
    // a folder: the 全域 one first, then the project's; each checked
    const v = await view(WORK), pf = v.files.find((f) => f.abs === P);
    assert.deepStrictEqual([v.files[0].kind, pf.kind, pf.git, pf.editable, pf.sections.map((s) => s.title)], ['user', 'project', 'modified', true, ['專案', '規則']]);
    const kinds = v.findings.filter((x) => x.id === pf.id).map((x) => x.kind).sort();
    assert.deepStrictEqual(kinds, ['import', 'path', 'secret']);
    assert.ok(!JSON.stringify(v.findings).includes('abcdefgh'), 'where a key is, never what it is');
    // the evaluation: in the background, one at a time, kept to the files that are there
    assert.strictEqual((await call('/api/claudemd/evaluate', { cwd: WORK })).status, 202);
    assert.strictEqual((await view(WORK)).eval.state, 'running');
    assert.strictEqual((await call('/api/claudemd/evaluate', { cwd: WORK })).status, 409);
    evalGo(); await new Promise((r) => setTimeout(r, 50));
    const e = (await view(WORK)).eval;
    assert.deepStrictEqual([e.state, e.result.items.map((x) => [x.kind, x.file])], ['done', [['vague', P], ['other', null]]]);
    // a tweak of a section: proposed, shown as a diff, written only with 套用 - backed up, and taken back
    assert.strictEqual((await call('/api/claudemd/tweak', { cwd: WORK, abs: P, section: 'all', instruction: '' })).status, 400);
    assert.strictEqual((await call('/api/claudemd/tweak', { cwd: WORK, abs: path.join(WORK, 'other.md'), section: 'all', instruction: 'x' })).status, 400, 'only a file of the set');
    const L9 = pf.text.replace(/\r\n/g, '\n').split('\n'), sec1 = pf.sections[1], orig = L9.slice(sec1.start, sec1.end).join('\n').replace(/\n+$/, ''), to = sec1.start + orig.split('\n').length;
    const t = await call('/api/claudemd/tweak', { cwd: WORK, abs: P, from: sec1.start, to, orig, picked: '先跑測試', instruction: '寫具體一點' });
    assert.ok(prompts[prompts.length - 1][1].includes('框選的字') && prompts[prompts.length - 1][1].includes('只改框選到的地方'), 'what was selected is told');
    assert.ok(t.json.edit, 'a change proposed');
    assert.strictEqual(fs.readFileSync(P, 'utf8').includes('全部通過'), false, 'nothing written yet');
    const pr = (await view(WORK)).proposals[t.json.edit];
    assert.ok(pr.hunks.some((h) => h.lines.includes('+- 先跑測試，全部通過才 commit')));
    assert.strictEqual(pr.hunks[0].oldStart, 9, 'the file\'s own line numbers (the section starts at line 9), not the section\'s');
    const before = fs.readFileSync(P, 'utf8');
    const ap = await call('/api/claudemd/apply', { cwd: WORK, id: t.json.edit });
    assert.deepStrictEqual([ap.status, fs.readFileSync(P, 'utf8').includes('- 先跑測試，全部通過才 commit'), fs.readFileSync(ap.json.backup, 'utf8')], [200, true, before]);
    assert.strictEqual((await call('/api/claudemd/apply', { cwd: WORK, id: t.json.edit })).status, 409, 'once');
    assert.deepStrictEqual([(await view(WORK)).files.find((f) => f.abs === P).undoAt > 0, (await view(WORK)).files.find((f) => f.abs === P).undoHand], [true, false]);
    assert.strictEqual((await call('/api/claudemd/undo', { cwd: WORK, abs: P })).status, 200);
    assert.strictEqual(fs.readFileSync(P, 'utf8'), before, 'taken back');
    assert.strictEqual((await call('/api/claudemd/undo', { cwd: WORK, abs: P })).status, 409, 'nothing more to take back');
    // a question proposing a change; the file changed after it: refused
    assert.strictEqual((await call('/api/claudemd/ask', { cwd: WORK, question: '' })).status, 400);
    const q = await call('/api/claudemd/ask', { cwd: WORK, question: '改一下' });
    assert.ok(q.json.edit);
    fs.writeFileSync(P, fs.readFileSync(P, 'utf8') + '\n- 另外加的\n');
    assert.strictEqual((await view(WORK)).proposals[q.json.edit].stale, true);
    const stale = await call('/api/claudemd/apply', { cwd: WORK, id: q.json.edit });
    assert.strictEqual(stale.status, 409); assert.ok(!fs.readFileSync(P, 'utf8').includes('先跑測試再說'));
    assert.strictEqual((await call('/api/claudemd/discard', { cwd: WORK, id: q.json.edit })).status, 200);
    assert.strictEqual((await call('/api/claudemd/apply', { cwd: WORK, id: q.json.edit })).status, 404, 'dropped');
    // a change of text that is not there: said, not proposed
    const bad = await call('/api/claudemd/ask', { cwd: WORK, question: '不存在的原文' });
    assert.deepStrictEqual([bad.json.edit, /找不到/.test(bad.json.answer)], ['', true]);
    assert.deepStrictEqual((await view(WORK)).thread.map((x) => !!x.edit), [true, true, false]);
    // an import outside the project (and outside ~/.claude): shown, never changed - not by a proposal either
    fs.writeFileSync(path.join(HOME, 'outside.md'), '外面\n'); fs.appendFileSync(P, '\n@../outside.md\n');
    const away = (await view(WORK)).files.find((f) => f.abs === path.join(HOME, 'outside.md'));
    assert.deepStrictEqual([away.editable, away.away, away.wide], [false, true, true]);
    const out2 = await call('/api/claudemd/ask', { cwd: WORK, question: '改專案外的' });
    assert.deepStrictEqual([out2.json.edit, /專案外/.test(out2.json.answer)], ['', true]);
    assert.strictEqual((await call('/api/claudemd/tweak', { cwd: WORK, abs: away.abs, section: 'all', instruction: 'x' })).status, 400);
    // words selected before the file changed: those lines are no longer what the page showed, refused; nor lines that are not there
    for (const x of [{ from: 0, to: 1, orig: '別的內容' }, { from: 0, to: 9999, orig }, { from: 3, to: 3, orig: '' }, { from: -1, to: 1, orig }, { from: '0', to: 1, orig }, {}]) assert.strictEqual((await call('/api/claudemd/tweak', Object.assign({ cwd: WORK, abs: P, instruction: 'x' }, x))).status, 409, JSON.stringify(x));
    // 直接編輯 (POST /api/claudemd/save): the whole file as written on the page, with the hash the view gave
    asked.add('POST /api/claudemd/save');
    const pv = (await view(WORK)).files.find((f) => f.abs === P), was = fs.readFileSync(P, 'utf8');
    assert.ok(pv.hash && !away.hash, 'a hash only for a file the board may change');
    assert.strictEqual(pv.hash, require('crypto').createHash('sha256').update(Buffer.from(pv.text, 'utf8')).digest('hex'), 'the hash is of the very text shown (this file: no BOM, LF)');
    assert.strictEqual((await call('/api/claudemd/save', { cwd: WORK, abs: away.abs, hash: 'x', text: 'y' })).status, 400, 'not one the board changes');
    assert.strictEqual((await call('/api/claudemd/save', { cwd: WORK, abs: path.join(WORK, 'other.md'), hash: pv.hash, text: 'y' })).status, 400, 'only a file of the set');
    assert.strictEqual((await call('/api/claudemd/save', { cwd: WORK, abs: P, hash: pv.hash })).status, 400, 'no text');
    assert.strictEqual((await call('/api/claudemd/save', { cwd: WORK, abs: P, hash: 'old', text: 'y' })).status, 409, 'changed since the box was opened');
    assert.strictEqual(fs.readFileSync(P, 'utf8'), was);
    // a proposal applied, then the file written by hand on top: 復原 takes back the hand-written change only, and the
    // proposal stays applied (not marked taken back)
    // (a tweak of the 規則 section: the ask's answers here are picked by words of the prompt, which carries the thread)
    const secTweak = async () => { const f9 = (await view(WORK)).files.find((f) => f.abs === P), L = f9.text.replace(/\r\n/g, '\n').split('\n'), s = f9.sections[1], o = L.slice(s.start, s.end).join('\n').replace(/\n+$/, ''); return call('/api/claudemd/tweak', { cwd: WORK, abs: P, from: s.start, to: s.start + o.split('\n').length, orig: o, instruction: '寫具體一點' }); };
    const q3 = await secTweak();
    assert.ok(q3.json.edit, 'proposed');
    assert.strictEqual((await call('/api/claudemd/apply', { cwd: WORK, id: q3.json.edit })).status, 200);
    const mid = fs.readFileSync(P, 'utf8'), h3 = (await view(WORK)).files.find((f) => f.abs === P).hash;
    const sv = await call('/api/claudemd/save', { cwd: WORK, abs: P, hash: h3, text: mid + '\n- 我自己加的\n' });
    assert.deepStrictEqual([sv.status, sv.json.same, fs.readFileSync(P, 'utf8').endsWith('- 我自己加的\n'), fs.readFileSync(sv.json.backup, 'utf8')], [200, false, true, mid]);
    const v3 = await view(WORK);
    assert.deepStrictEqual([v3.files.find((f) => f.abs === P).undoAt > 0, v3.files.find((f) => f.abs === P).undoHand], [true, true], '復原 offered, said to be yours');
    // a file too big once written: 400 (not 409, which says it changed since), nothing written
    const big = await call('/api/claudemd/save', { cwd: WORK, abs: P, hash: v3.files.find((f) => f.abs === P).hash, text: 'x'.repeat(4 * 1024 * 1024 + 1) });
    assert.deepStrictEqual([big.status, /4 MB/.test(big.json.error), fs.readFileSync(P, 'utf8').endsWith('- 我自己加的\n')], [400, true, true]);
    const same2 = await call('/api/claudemd/save', { cwd: WORK, abs: P, hash: v3.files.find((f) => f.abs === P).hash, text: fs.readFileSync(P, 'utf8') });
    assert.deepStrictEqual([same2.status, same2.json.same], [200, true]);
    const un = await call('/api/claudemd/undo', { cwd: WORK, abs: P });
    assert.deepStrictEqual([un.status, un.json.hand, fs.readFileSync(P, 'utf8')], [200, true, mid]);
    assert.deepStrictEqual([(await view(WORK)).proposals[q3.json.edit].applied > 0, (await view(WORK)).proposals[q3.json.edit].undone], [true, 0], 'undoing a hand-written change marks no proposal');
    // and the next 復原 is the proposal's: marked then
    assert.strictEqual((await call('/api/claudemd/undo', { cwd: WORK, abs: P })).status, 200);
    assert.deepStrictEqual([fs.readFileSync(P, 'utf8'), (await view(WORK)).proposals[q3.json.edit].undone > 0], [was, true]);
    // the global one's evaluation runs in ~/.claude, and reads other projects' CLAUDE.md to compare
    assert.strictEqual((await call('/api/claudemd/evaluate', { cwd: '' })).status, 202);
    await new Promise((r) => setTimeout(r, 50));
    const last = prompts[prompts.length - 1];
    assert.deepStrictEqual([last[0], last[1].includes('其他專案的 CLAUDE.md')], [path.join(HOME, '.claude'), true]);
    // an answer that does not read: failed, and kept whole to be looked at
    const ge = (await view('')).eval;
    assert.deepStrictEqual([ge.state, ge.error, ge.raw], ['failed', '評估的回答不是預期的格式', '這次沒有照格式回答 {不是 JSON']);
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); fs.rmSync(P, { force: true }); fs.rmSync(G, { force: true }); fs.rmSync(path.join(HOME, 'outside.md'), { force: true }); }
  // kept in a file: a board started again finds the evaluation and the questions
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual([kept[WORK.toLowerCase()].eval.state, kept[WORK.toLowerCase()].thread.length], ['done', 5]);   // (the four questions and tweaks above, and the tweak 直接編輯 is tried on)
});

test('Claude 怎麼做事: the output style and the reminder - shown, your own style a file of the set, changed in ~/.claude/settings.json (asked 2026-12-03)', async () => {
  for (const x of ['POST /api/claudemd/style', 'POST /api/claudemd/reminder', 'POST /api/claudemd/language']) asked.add(x);
  const SET = path.join(CLAUDE, 'settings.json'), SD = path.join(CLAUDE, 'output-styles'), SF = path.join(SD, 'mine.md');
  const was = fs.existsSync(SET) ? fs.readFileSync(SET, 'utf8') : null;
  fs.mkdirSync(SD, { recursive: true }); fs.writeFileSync(SF, '---\nname: Mine\ndescription: 我的口吻\n---\n\n先講結論。\n');
  fs.writeFileSync(SET, JSON.stringify({ model: 'opus', env: { KEEP: '1' } }, null, 2));
  const p3 = await freePort(); const s3 = createServer(TOKEN, p3, { channels, noTimers: true, noSchedules: true, claudemdFile: path.join(HOME, 'claudemd3.json'), claudemdBak: path.join(HOME, 'claudemd3-bak'), out });
  await new Promise((r) => s3.listen(p3, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p3, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const view = async (w) => (await call('/api/claudemd?cwd=' + enc(w || ''))).json;
  const set = () => JSON.parse(fs.readFileSync(SET, 'utf8'));
  try {
    let g = await view('');
    assert.deepStrictEqual([g.how.style.value, g.how.style.from, g.how.style.options.map((o) => o.value), g.how.reminder.on, g.how.reminder.text], ['default', '', ['default', 'Concise', 'Proactive', 'Explanatory', 'Learning', 'Mine'], true, '']);
    assert.ok(!g.files.some((f) => f.kind === 'style'), 'a built-in style is no file');
    // your own style chosen: written, and its file listed last, changeable like the others
    const r1 = await call('/api/claudemd/style', { value: 'Mine' });
    assert.deepStrictEqual([r1.status, set().outputStyle, set().model, !!r1.json.backup], [200, 'Mine', 'opus', true], 'only outputStyle changed, a copy kept first');
    g = await view('');
    const sf = g.files.find((f) => f.kind === 'style');
    assert.deepStrictEqual([sf && sf.abs, sf && sf.editable, sf && sf.label, g.how.style.from], [SF, true, '口吻（output style）：Mine', 'user']);
    assert.strictEqual((await call('/api/claudemd/style', { value: 'Nope' })).status, 400, 'only one that is there');
    assert.strictEqual((await call('/api/claudemd/style', { value: 'default' })).status, 200);
    assert.ok(!('outputStyle' in set()), 'default: the key taken out');
    // a folder whose own settings choose another: said, and from where
    fs.mkdirSync(path.join(WORK, '.claude'), { recursive: true }); fs.writeFileSync(path.join(WORK, '.claude', 'settings.local.json'), JSON.stringify({ outputStyle: 'Explanatory' }));
    const v = await view(WORK);
    assert.deepStrictEqual([v.how.style.value, v.how.style.from, v.how.style.yours], ['Explanatory', 'local', 'default']);
    // the reminder: off is "0"; words of your own; both taken out again, other env kept
    assert.strictEqual((await call('/api/claudemd/reminder', { on: false })).status, 200);
    assert.deepStrictEqual(set().env, { KEEP: '1', CLAUDE_CODE_SILENT_TURN_REMINDER: '0' });
    assert.strictEqual((await view('')).how.reminder.on, false);
    assert.strictEqual((await call('/api/claudemd/reminder', { on: true, text: '  用繁體中文說一聲\r\n' })).status, 200);
    assert.deepStrictEqual(set().env, { KEEP: '1', CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT: '用繁體中文說一聲' });
    assert.strictEqual((await call('/api/claudemd/reminder', { text: 'x'.repeat(601) })).status, 400, 'too long');
    assert.strictEqual((await call('/api/claudemd/reminder', { on: 'no' })).status, 400);
    assert.strictEqual((await call('/api/claudemd/reminder', {})).status, 400, 'nothing to change');
    assert.strictEqual((await call('/api/claudemd/reminder', { text: '' })).status, 200);
    assert.deepStrictEqual(set().env, { KEEP: '1' });
    // the language (asked 2026-12-05): written as "language", shown, a folder's own said; '' takes it out
    assert.deepStrictEqual([(await view('')).how.language.value, (await view('')).how.language.from], ['', '']);
    const l1 = await call('/api/claudemd/language', { value: ' 繁體中文 ' });
    assert.deepStrictEqual([l1.status, set().language, set().model, set().env, l1.json.how.language.yours], [200, '繁體中文', 'opus', { KEEP: '1' }, '繁體中文']);
    fs.writeFileSync(path.join(WORK, '.claude', 'settings.local.json'), JSON.stringify({ language: 'English' }));
    const lv = (await view(WORK)).how.language;
    assert.deepStrictEqual([lv.value, lv.from, lv.yours], ['English', 'local', '繁體中文']);
    for (const bad of [3, 'x'.repeat(41), 'a<b', '兩\n行', '\nEnglish', '\t', '\n', '\u2028English', '  ']) assert.strictEqual((await call('/api/claudemd/language', { value: bad })).status, 400, JSON.stringify(bad));
    assert.strictEqual(set().language, '繁體中文', 'a refused one changes nothing');
    assert.strictEqual((await call('/api/claudemd/language', { value: '' })).status, 200);
    assert.ok(!('language' in set()), 'not set: the key taken out');
    // a settings file that is not JSON: left alone
    fs.writeFileSync(SET, '{ broken');
    assert.strictEqual((await call('/api/claudemd/reminder', { on: false })).status, 400);
    assert.strictEqual(fs.readFileSync(SET, 'utf8'), '{ broken');
  } finally {
    s3.close(); if (s3.closeAllConnections) s3.closeAllConnections();
    if (was === null) fs.rmSync(SET, { force: true }); else fs.writeFileSync(SET, was);
    fs.rmSync(SD, { recursive: true, force: true }); fs.rmSync(path.join(WORK, '.claude', 'settings.local.json'), { force: true });
  }
});

test('找外掛: switched on once (skill-fetch put in), keys saved, a wish from a question looked for and its finds installable', async () => {
  for (const x of ['GET /api/skillwish', 'POST /api/skillwish', 'POST /api/skillwish/keys']) asked.add(x);
  const calls = [];
  let choice = null, installed = false, wishGo, askGo; const wishGate = new Promise((r) => { wishGo = r; }), askGate = new Promise((r) => { askGo = r; });
  const skillwish = {
    status: () => ({ choice, installed, keys: [{ id: 'SKILLSMP_API_KEY', set: false }] }),
    setChoice: (on) => { choice = on ? 'on' : 'off'; },
    install: async () => { calls.push('install'); installed = true; return { ok: true }; },
    saveKeys: (k) => { calls.push(['keys', Object.keys(k || {})]); return k && k.SKILLSMP_API_KEY ? { ok: true, choice, installed, keys: [{ id: 'SKILLSMP_API_KEY', set: true }] } : { ok: false, error: '沒有要存的金鑰' }; },
    wish: async (cwd, text, have) => {
      calls.push(['wish', text, [...have]]);
      if (text === 'tables') return { ok: true, answer: '找到 tables', skills: [{ ref: 'tables@t', source: 'https://github.com/o/t/tree/main/tables', skillCopy: true, from: '找外掛（70 分）', why: '做表格', note: '' }] };
      await wishGate; return { ok: true, answer: '找到 frontend-slides', skills: [{ ref: 'frontend-slides@r', source: 'https://github.com/o/r/tree/main/skills/frontend-slides', skillCopy: true, from: '找外掛（88 分）', why: '做簡報', note: '' }] };
    },
  };
  const installedRefs = [], file = path.join(HOME, 'pluginfit-wish.json');
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, pluginfitFile: file, skillwish,
    out: Object.assign({}, out, { pluginInstall: async (cwd, items) => { installedRefs.push(items.map((x) => [x.ref, !!x.skillCopy, x.source])); return items.map((x) => ({ ref: x.ref, ok: true })); } }),
    pluginfitAnalyze: async () => ({ ok: true, result: { confident: true, profile: null, summary: 's', plugins: [{ ref: 'harness@fulin-plugins', from: 'x', note: '' }], skip: [] }, cost: 0 }),
    pluginfitAsk: async (cwd, st, question, o) => {
      // an answer that takes harness off the list, worked out from the list as it was when asked (and slow)
      if (question === '拿掉 harness') { await askGate; return { ok: true, answer: '拿掉了', result: Object.assign({}, st.result, { plugins: st.result.plugins.filter((x) => x.ref !== 'harness@fulin-plugins') }) }; }
      return { ok: true, answer: o.wish.on ? '去外面找了' : '先啟用', wish: o.wish.on && o.wish.installed ? (question === '還要做表格的' ? 'tables' : 'slides') : undefined, recommend: { key: 'frontend-slides@r', source: 'https://github.com/o/r/tree/main/skills/frontend-slides', note: '做簡報', tags: [], installMethod: 'skill-copy' } };
    } });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const st = async () => (await call('/api/pluginfit?cwd=' + enc(WORK))).json;
  try {
    assert.deepStrictEqual((await call('/api/skillwish')).json.choice, null, 'not asked yet');
    assert.strictEqual((await call('/api/skillwish', { choice: 'maybe' })).status, 400);
    const off = await call('/api/skillwish', { choice: 'off' }); assert.deepStrictEqual([off.status, off.json.choice, calls.length], [200, 'off', 0], 'off: nothing installed');
    await call('/api/pluginfit/analyze', { cwd: WORK }); await new Promise((r) => setTimeout(r, 50));
    const q0 = await call('/api/pluginfit/ask', { cwd: WORK, question: '我想要做簡報的 skill' });
    assert.deepStrictEqual([q0.status, q0.json.wishing], [200, false], 'switched off: not looked for');
    // 對外連線's 外掛搜尋與推薦 off: skill-fetch not fetched, nothing chosen - and the page is told (no 啟用 that would be refused)
    assert.strictEqual((await call('/api/config', { outboundPlugins: false })).status, 200);
    assert.strictEqual((await call('/api/skillwish')).json.outbound, false);
    { const pf = (await call('/api/pluginfit?cwd=' + enc(WORK))).json; assert.deepStrictEqual([pf.outPlugins, pf.wish.outbound], [false, false], 'what the 外掛分析 panel reads: told too (no 啟用 / 套用 offered)'); }
    const blocked = await call('/api/skillwish', { choice: 'on' }); assert.deepStrictEqual([blocked.status, blocked.json.outbound, blocked.json.choice, calls.length], [409, false, 'off', 0]);
    assert.strictEqual((await call('/api/config', { outboundPlugins: true })).status, 200);
    assert.strictEqual((await call('/api/skillwish')).json.outbound, true);
    const on = await call('/api/skillwish', { choice: 'on' }); assert.deepStrictEqual([on.status, on.json.choice, on.json.installed, calls], [200, 'on', true, ['install']]);
    assert.strictEqual((await call('/api/skillwish/keys', { keys: {} })).status, 400);
    const k = await call('/api/skillwish/keys', { keys: { SKILLSMP_API_KEY: 'sk_x' } }); assert.deepStrictEqual([k.status, k.json.keys[0].set], [200, true]);
    const q1 = await call('/api/pluginfit/ask', { cwd: WORK, question: '我想要做簡報的 skill' });
    assert.deepStrictEqual([q1.status, q1.json.wishing], [200, true]);
    const mid = await st(); assert.deepStrictEqual([mid.wishing, mid.thread[1].wish, mid.thread[1].recommend.key], [true, 'slides', 'frontend-slides@r'], 'the wish and the drafted entry kept with the answer');
    assert.deepStrictEqual(calls.find((c) => c[0] === 'wish'), ['wish', 'slides', ['harness@fulin-plugins']], 'what the list has already is not looked for again');
    // a second wish while the first is looked for: waits its turn, and is looked for after (review 2026-11-22: it was
    // written down as looked for and never was)
    const q2 = await call('/api/pluginfit/ask', { cwd: WORK, question: '還要做表格的' });
    assert.deepStrictEqual([q2.status, q2.json.wishing], [200, true]);
    // an answer changing the list, asked before the finds come and answered after: the finds stay on the list
    const slowAsk = call('/api/pluginfit/ask', { cwd: WORK, question: '拿掉 harness' });
    await new Promise((r) => setTimeout(r, 30));
    wishGo(); await new Promise((r) => setTimeout(r, 80));
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'wish').map((c) => c[1]), ['slides', 'tables'], 'the waiting one looked for after');
    askGo(); assert.strictEqual((await slowAsk).status, 200);
    const got = await st();
    assert.deepStrictEqual([got.wishing, got.result.plugins.map((x) => x.ref), got.wished.map((x) => x.ref)], [false, ['frontend-slides@r', 'tables@t'], ['tables@t', 'frontend-slides@r']]);
    assert.deepStrictEqual(got.thread.filter((x) => /^找外掛/.test(x.q)).map((x) => [x.q, x.wished]), [['找外掛：slides', 1], ['找外掛：tables', 1]]);
    const a = await call('/api/pluginfit/apply', { cwd: WORK, refs: ['frontend-slides@r'] });
    assert.deepStrictEqual([a.status, installedRefs], [200, [[['frontend-slides@r', true, 'https://github.com/o/r/tree/main/skills/frontend-slides']]]], 'a found one installed as a skill copy');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('找外掛: a wish that comes back while the analysis is redone and fails is written into the next one that finishes, also after the board starts again', async () => {
  let wishGo; const wishGate = new Promise((r) => { wishGo = r; });
  let failNext = false, analyzeGo = null;
  const skillwish = {
    status: () => ({ choice: 'on', installed: true, keys: [] }), setChoice: () => {}, install: async () => ({ ok: true }), saveKeys: () => ({ ok: false }),
    wish: async () => { await wishGate; return { ok: true, answer: '找到 deck', unsure: 1, versions: 1, dropped: 0, skills: [{ ref: 'deck@r', source: 'https://github.com/o/r/tree/main/deck', skillCopy: true, from: '找外掛（80 分）', why: 'x', note: '' }, { ref: 'inst@r', source: 'https://github.com/o/r/tree/main/inst', skillCopy: true, from: '找外掛（70 分）', why: 'y', note: '' }] }; },
  };
  fs.mkdirSync(path.join(WORK, '.claude', 'skills', 'inst'), { recursive: true });   // the folder has inst already
  const file = path.join(HOME, 'pluginfit-wish.json');
  const deps = () => ({ channels, noTimers: true, noSchedules: true, pluginfitFile: file, skillwish, out,
    pluginfitAnalyze: async () => { if (failNext) { failNext = false; await new Promise((r) => { analyzeGo = r; }); return { ok: false, error: '分析失敗' }; } return { ok: true, result: { confident: true, profile: null, summary: 's', plugins: [{ ref: 'harness@fulin-plugins', from: 'x', note: '' }], skip: [] }, cost: 0 }; },
    pluginfitAsk: async () => ({ ok: true, answer: '去找了', wish: 'deck' }) });
  let port = await freePort(); let s2 = createServer(TOKEN, port, deps());
  await new Promise((r) => s2.listen(port, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const st = async () => (await call('/api/pluginfit?cwd=' + enc(WORK))).json;
  const tick = (ms) => new Promise((r) => setTimeout(r, ms || 40));
  try {
    await call('/api/pluginfit/analyze', { cwd: WORK }); await tick();
    assert.strictEqual((await call('/api/pluginfit/ask', { cwd: WORK, question: '我想要 deck' })).json.wishing, true);
    failNext = true; await call('/api/pluginfit/analyze', { cwd: WORK }); await tick();   // analysed again, while the wish is looked for
    analyzeGo(); await tick();                                                           // ...and that fails
    assert.strictEqual((await st()).state, 'failed');
    wishGo(); await tick();                                                              // the wish comes back now
    assert.strictEqual((await st()).state, 'failed', 'nothing to write it into yet');
    assert.ok(fs.existsSync(file.replace(/\.json$/, '') + '-wish.json'), 'kept in a file too');
    // the board started again before the next analysis
    s2.close(); if (s2.closeAllConnections) s2.closeAllConnections();
    port = await freePort(); s2 = createServer(TOKEN, port, deps()); await new Promise((r) => s2.listen(port, '127.0.0.1', r));
    await call('/api/pluginfit/analyze', { cwd: WORK }); await tick();                   // the next analysis finishes
    const got = await st();
    assert.deepStrictEqual([got.state, got.result.plugins.map((x) => x.ref), got.wished.map((x) => x.ref)], ['done', ['harness@fulin-plugins', 'deck@r'], ['deck@r']], 'kept, and written in');
    const a = got.thread.slice(-1)[0].a;
    assert.match(a, /連不上 GitHub/); assert.match(a, /指向某個版本（commit）/); assert.match(a, /1 個在這個資料夾的 \.claude\/skills\/ 裡已經有同名的 skill/);
    assert.ok(!fs.existsSync(file.replace(/\.json$/, '') + '-wish.json'), 'written in: the file is gone');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); fs.rmSync(path.join(WORK, '.claude', 'skills', 'inst'), { recursive: true, force: true }); }
});

test('找外掛: a wish still looked for when the board starts again is said to be unfinished; the same source (a / at the end aside) is not listed twice', async () => {
  const never = new Promise(() => {});
  let mode = 'hang';
  const skillwish = {
    status: () => ({ choice: 'on', installed: true, keys: [] }), setChoice: () => {}, install: async () => ({ ok: true }), saveKeys: () => ({ ok: false }),
    wish: async () => { if (mode === 'hang') await never; return { ok: true, answer: '找到', skills: [{ ref: 'kit@r', source: 'https://github.com/o/r/tree/main/kit', skillCopy: true, from: 'x', why: 'x', note: '' }] }; },
  };
  const file = path.join(HOME, 'pluginfit-restart.json');
  const deps = () => ({ channels, noTimers: true, noSchedules: true, pluginfitFile: file, skillwish, out,
    pluginfitAnalyze: async () => ({ ok: true, result: { confident: true, profile: null, summary: 's', plugins: [{ ref: 'kit@r', from: 'x', note: '', source: 'https://github.com/o/r/tree/main/kit/', skillCopy: true }], skip: [] }, cost: 0 }),
    pluginfitAsk: async () => ({ ok: true, answer: '去找了', wish: 'kit' }) });
  let port = await freePort(); let s2 = createServer(TOKEN, port, deps()); await new Promise((r) => s2.listen(port, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  const st = async () => (await call('/api/pluginfit?cwd=' + enc(WORK))).json;
  const tick = (ms) => new Promise((r) => setTimeout(r, ms || 40));
  try {
    await call('/api/pluginfit/analyze', { cwd: WORK }); await tick();
    assert.strictEqual((await call('/api/pluginfit/ask', { cwd: WORK, question: '要 kit' })).json.wishing, true);
    assert.strictEqual((await call('/api/pluginfit/ask', { cwd: WORK, question: '還要 kit' })).json.wishing, true, 'the second waits');
    // the board started again while the first is still looked for
    s2.close(); if (s2.closeAllConnections) s2.closeAllConnections();
    port = await freePort(); s2 = createServer(TOKEN, port, deps()); await new Promise((r) => s2.listen(port, '127.0.0.1', r));
    const after = await st();
    assert.strictEqual(after.wishing, false, 'nothing is being looked for in the board started again');
    assert.deepStrictEqual(after.thread.filter((x) => /^找外掛/.test(x.q)).map((x) => [x.q, /還沒找完/.test(x.a)]), [['找外掛：kit', true], ['找外掛：kit', true]], 'both said to be unfinished, none left waiting');
    assert.ok(!fs.existsSync(file.replace(/\.json$/, '') + '-wish.json'), 'nothing left in the file');
    // a find whose source is one on the list but for a / at the end: not listed again, said so
    mode = 'find';
    await call('/api/pluginfit/ask', { cwd: WORK, question: '再找 kit' }); await tick();
    const got = await st();
    assert.deepStrictEqual(got.result.plugins.map((x) => x.ref), ['kit@r']);
    assert.match(got.thread.slice(-1)[0].a, /1 個已經在上面的清單裡/);
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('找外掛: the journal read back - a wish already written is not written again; a broken entry never stops the board', async () => {
  const file = path.join(HOME, 'pluginfit-journal.json'), k = path.normalize(WORK).replace(/[\\/]+$/, '').toLowerCase();
  const src = 'https://github.com/o/r/tree/main/kit';
  // the analysis has the answer of wish w1 already (the board ended after writing it, before taking it off the journal)
  fs.writeFileSync(file, JSON.stringify({ [k]: { state: 'done', at: 1, gen: 1, folder: WORK, result: { confident: true, summary: 's', plugins: [{ ref: 'kit@r', source: src, skillCopy: true }], skip: [] }, wished: [{ ref: 'kit@r', source: src }], thread: [{ q: '找外掛：kit', a: '找到', wishId: 'w1', wished: 1 }] } }));
  fs.writeFileSync(file.replace(/\.json$/, '') + '-wish.json', JSON.stringify({ [k]: {
    pending: [{ id: 'w1', cwd: WORK, text: 'kit' }, { id: 'w2', cwd: WORK, text: 'deck' }],
    late: [{ id: 'w1', cwd: WORK, text: 'kit', r: { ok: true, answer: '找到', skills: [{ ref: 'kit@r', source: src }] } },
      { id: 'w3', cwd: WORK, text: 'bad', r: { ok: true, answer: 'x', skills: [{}, null, { ref: 5 }] } }] } }));
  const skillwish = { status: () => ({ choice: 'on', installed: true, keys: [] }), setChoice: () => {}, install: async () => ({ ok: true }), saveKeys: () => ({ ok: false }), wish: async () => ({ ok: false, error: 'x' }) };
  const port = await freePort(); let s2;
  assert.doesNotThrow(() => { s2 = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, pluginfitFile: file, skillwish, out }); });
  await new Promise((r) => s2.listen(port, '127.0.0.1', r));
  try {
    const got = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/api/pluginfit?cwd=' + enc(WORK), headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }));
    assert.deepStrictEqual(got.thread.map((t) => [t.q, t.wishId || '', /還沒找完/.test(t.a)]), [['找外掛：kit', 'w1', false], ['找外掛：deck', 'w2', true]], 'w1 not written again (neither as found nor as unfinished); w2 said unfinished; the broken w3 left out');
    assert.ok(!fs.existsSync(file.replace(/\.json$/, '') + '-wish.json'), 'the journal emptied');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('a source of the inbox: its connection taken away and made again from the page', async () => {
  asked.add('POST /api/inbox/source');
  assert.strictEqual((await post('/api/inbox/source', { source: 'nope' })).status, 400);
  assert.deepStrictEqual((await post('/api/inbox/source', { source: 'teams' })).json, { ok: true });
  assert.deepStrictEqual((await post('/api/inbox/source', { source: 'teams', connect: true })).json, { ok: true });
});

test('系統排程: what the board does by itself on a timer, each with how often and whether it is on', async () => {
  asked.add('GET /api/system-jobs');
  const r = await get('/api/system-jobs'); assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.jobs.map((x) => x.key), ['inbox', 'check', 'update', 'cbm', 'harness', 'watchdog', 'machine', 'budget', 'goal2tell', 'monthly', 'workdays', 'keepalive']);
  for (const x of r.json.jobs) assert.ok(x.name && x.what && x.every && typeof x.on === 'boolean', x.key);
  // no plugin-manager on this board: the daily update, switched on, is not on - and has no 上次 (review 2026-12-03)
  assert.strictEqual((await get('/api/auto')).json.pm, false);
  assert.strictEqual((await post('/api/auto', { update: true })).status, 200);
  try { const up = (await get('/api/system-jobs')).json.jobs.find((x) => x.key === 'update'); assert.deepStrictEqual([up.on, up.last], [false, null]); }
  finally { await post('/api/auto', { update: false }); }
  // 開著 only when it would do something (asked 2026-12-03: "沒設怎麼會開著?" - 額度預算 with no budget)
  const job = async (k) => (await get('/api/system-jobs')).json.jobs.find((x) => x.key === k);
  assert.deepStrictEqual(await job('budget').then((b) => [b.on, b.missing]), [false, '還沒設預算']);
  assert.deepStrictEqual(await job('goal2tell').then((b) => [b.on, b.missing]), [false, '這台電腦沒有裝 goal2'], 'goal2 not here: nothing to tell');
  // harness installed at the user level only (this server's plugins): no project to check - off, and said why
  assert.deepStrictEqual(await job('harness').then((b) => [b.on, b.missing]), [false, 'harness 沒有裝在任何專案（只裝在使用者層的不會健檢）']);
  assert.deepStrictEqual(await job('cbm').then((b) => [b.on, b.missing]), [false, '這台電腦沒有裝 cbm-guard']);
  assert.strictEqual((await job('check')).on, true, '檢查更新 runs every day whatever it may ask');
  assert.ok(/不會向 GitHub 查/.test((await job('check')).what), 'plugin-manager not here: 檢查更新 does not say it asks GitHub');
  try {
    assert.strictEqual((await post('/api/budget', { monthly: 1200 })).status, 200);
    const b = await job('budget'); assert.deepStrictEqual([b.on, b.missing, b.what], [true, '', '這個月用量到預算 $1,200 的 80% 和 100% 時通知']);
  } finally { await post('/api/budget', { monthly: 0 }); }
});

test('the recommend list: read, and changed through plugin-manager (its script stood in for)', async () => {
  for (const x of ['GET /api/recommends', 'POST /api/recommends']) asked.add(x);
  const r = await get('/api/recommends'); assert.strictEqual(r.status, 200); assert.ok(Array.isArray(r.json.items));
  const pp = await freePort(); const got = [];
  const s = createServer(TOKEN, pp, { channels, noTimers: true, noSchedules: true, out, saveRecommend: async (x) => { got.push(x); return x.key === 'bad' ? { ok: false, error: 'no' } : { ok: true }; } });
  await new Promise((res) => s.listen(pp, '127.0.0.1', res));
  const call = (b) => new Promise((resolve) => { const d = Buffer.from(JSON.stringify(b)); const q = http.request({ host: '127.0.0.1', port: pp, path: '/api/recommends', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': d.length } }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(res.statusCode)); }); q.write(d); q.end(); });
  assert.deepStrictEqual([await call({ key: 'a@b', source: 'o/r', note: 'n' }), await call({ key: 'bad' })], [200, 400]);
  assert.deepStrictEqual(got.map((x) => x.key), ['a@b', 'bad']);
  s.close(); if (s.closeAllConnections) s.closeAllConnections();
});

test('a name given on the board stays above every other title; empty gives the automatic one back', async () => {
  asked.add('POST /api/rename');
  const of = async (sid) => { await new Promise((r) => setTimeout(r, 1100)); return (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === sid); };
  const before = await of(T1);
  assert.strictEqual((await post('/api/rename', { sessionId: T1, name: '  我的   名字 ' })).json.name, '我的 名字');
  const named = await of(T1);
  assert.deepStrictEqual([named.title, named.titleSource], ['我的 名字', 'board']);
  // the status line's summary (rewritten as the conversation goes on) does not take it back
  const stateDir = S.DEFAULTS.stateDir;
  if (stateDir) { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(path.join(stateDir, 'claude-summary-' + S.sidKey(T1) + '.txt'), '新的摘要\n'); }
  assert.strictEqual((await of(T1)).title, '我的 名字');
  assert.strictEqual((await post('/api/rename', { sessionId: T1, name: '' })).status, 200);
  const back = await of(T1);
  assert.notStrictEqual(back.titleSource, 'board'); assert.notStrictEqual(back.title, '我的 名字');
  if (stateDir) fs.unlinkSync(path.join(stateDir, 'claude-summary-' + S.sidKey(T1) + '.txt'));
  assert.strictEqual((await post('/api/rename', { sessionId: '../x', name: 'a' })).status, 400);
  assert.strictEqual((await post('/api/rename', { sessionId: T1, name: 5 })).status, 400);
  assert.ok(before.title);
});

test('settings kept in the board: the left column, the office, sessions a program started', async () => {
  const config = require('../lib/config');
  const cfg = (await get('/api/config')).json.prefs;
  assert.deepStrictEqual([cfg.sidebarCollapsed, cfg.sidebarShortcut, cfg.officeFavorites, cfg.hideProgramSessions, cfg.decideModel], [false, true, [], true, 'haiku'], 'the defaults');
  // converted hooks for Codex/Copilot: on by default, switchable off (2026-12-12)
  assert.strictEqual(cfg.portabilityHooks, true, 'hooks converted by default');
  assert.strictEqual((await post('/api/config', { portabilityHooks: 'off' })).status, 400);
  // switching off removes both providers' generated hook configs at once
  // (2026-12-12), not at their next sync; a hand-written one stays
  const genCodex = path.join(HOME, '.codex', 'hooks.json');
  const genCopilot = path.join(HOME, '.copilot', 'hooks', 'session-board-portability.json');
  fs.mkdirSync(path.dirname(genCodex), { recursive: true });
  fs.mkdirSync(path.dirname(genCopilot), { recursive: true });
  fs.writeFileSync(genCodex, JSON.stringify({ description: 'session-board-portability: generated', hooks: {} }));
  fs.writeFileSync(genCopilot, JSON.stringify({ version: 1, hooks: { sessionStart: [{ type: 'command', command: 'node hook-shim.js' }] } }));
  const off = await post('/api/config', { portabilityHooks: false });
  assert.strictEqual(off.status, 200);
  assert.deepStrictEqual(off.json.hooksOff.errors, []);
  assert.ok(!fs.existsSync(genCodex) && !fs.existsSync(genCopilot), 'generated hooks removed by the toggle itself');
  fs.writeFileSync(genCodex, '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}}');
  assert.strictEqual((await post('/api/config', { portabilityHooks: false })).status, 200);
  assert.match(fs.readFileSync(genCodex, 'utf8'), /echo mine/, 'hand-written hooks.json kept');
  assert.strictEqual((await get('/api/config')).json.prefs.portabilityHooks, false);
  assert.strictEqual((await post('/api/config', { portabilityHooks: true })).status, 200);
  assert.strictEqual((await post('/api/config', { sidebarCollapsed: true, officeFavorites: [WORK], officeOrder: [WORK, HOME] })).status, 200);
  const f = (await get('/api/sessions')).json.features.prefs;
  assert.deepStrictEqual([f.sidebarCollapsed, f.officeFavorites, f.officeOrder], [true, [WORK], [WORK, HOME]], 'sent with the list');
  for (const [k, v] of [['sidebarCollapsed', 'yes'], ['officeFavorites', 'C:\\x'], ['hideProgramFolders', [5]], ['decideModel', 'gpt-4'], ['sidebarWidth', 100], ['sidebarWidth', 900], ['sidebarWidth', 300.5], ['navOrder', 'war'], ['navOrder', ['war', 'war']], ['navOrder', ['WAR']], ['navOrder', Array.from({ length: 13 }, (_, i) => 'a' + 'b'.repeat(i + 1))]]) assert.strictEqual((await post('/api/config', { [k]: v })).status, 400, k);
  assert.strictEqual((await post('/api/config', { navOrder: ['sched', 'war'] })).status, 200);
  assert.deepStrictEqual((await get('/api/sessions')).json.features.prefs.navOrder, ['sched', 'war'], 'the order of the left column');
  // a conversation a program started (entrypoint sdk-cli), one the board started, one of yours
  const PROG = uuid(71), MINE = uuid(72), BOARDS = uuid(73);
  const OTHER = path.join(HOME, 'tools'); fs.mkdirSync(OTHER, { recursive: true });
  const write = (sid, cwd, entry) => {
    const dir = path.join(CLAUDE, 'projects', S.encodeCwd(cwd)); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, sid + '.jsonl'), line({ type: 'user', sessionId: sid, cwd, entrypoint: entry, timestamp: new Date().toISOString(), message: { role: 'user', content: '問一題 ' + sid.slice(-2) } }) + '\n');
  };
  write(PROG, OTHER, 'sdk-cli'); write(MINE, OTHER, 'cli'); write(BOARDS, OTHER, 'sdk-cli');
  // an older board conversation (before the board remembered its own): not told from a program's, until it is named
  const OLDB = uuid(74); { const dir = path.join(CLAUDE, 'projects', S.encodeCwd(OTHER)); const f = path.join(dir, OLDB + '.jsonl'); fs.writeFileSync(f, line({ type: 'user', sessionId: OLDB, cwd: OTHER, entrypoint: 'sdk-cli', timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text: '看板開的舊對話' }] } }) + '\n'); const when = new Date(2026, 10, 17); fs.utimesSync(f, when, when); }
  config.setValue('boardStarted', [BOARDS]);
  const past = async (qs) => JSON.stringify((await get('/api/past' + (qs || ''))).json);
  assert.ok(!(await past()).includes(PROG), 'left out unless you say otherwise');
  assert.strictEqual((await post('/api/config', { hideProgramSessions: false })).status, 200);
  assert.ok((await past()).includes(PROG), 'off: everything is listed');
  assert.strictEqual((await post('/api/config', { hideProgramSessions: true })).status, 200);
  const p = (await get('/api/past?days=all')).json, ps = JSON.stringify(p.items);
  assert.deepStrictEqual([ps.includes(PROG), ps.includes(MINE), ps.includes(BOARDS), ps.includes(OLDB), p.programHidden >= 1], [false, true, true, false, true], 'only the ones a program started are left out');
  config.setValue('customTitles', Object.assign({}, config.value('customTitles', {}), { [OLDB]: '我的' })); assert.ok((await past('?days=all')).includes(OLDB), 'named: yours'); { const v = Object.assign({}, config.value('customTitles', {})); delete v[OLDB]; config.setValue('customTitles', v); }
  assert.ok((await past('?programs=1')).includes(PROG), 'shown when asked for');
  // a folder named: everything in it is left out
  assert.strictEqual((await post('/api/config', { hideProgramFolders: [OTHER] })).status, 200);
  const q = JSON.stringify((await get('/api/past')).json.items);
  assert.deepStrictEqual([q.includes(MINE), q.includes(BOARDS)], [false, false]);
  // the folder list is its own rule: it still hides with the program switch off
  assert.strictEqual((await post('/api/config', { hideProgramSessions: false })).status, 200);
  const qOff = JSON.stringify((await get('/api/past')).json.items);
  assert.deepStrictEqual([qOff.includes(MINE), qOff.includes(PROG)], [false, false], 'a folder named is left out whether or not the switch is on');
  // one wrong value in a save: nothing of it is saved
  assert.strictEqual((await post('/api/config', { hideProgramSessions: true, decideModel: 'not a model!' })).status, 400);
  assert.strictEqual((await get('/api/config')).json.prefs.hideProgramSessions, false, 'the right value next to a wrong one was not saved either');
  const sizeNow = async () => (await get('/api/sessions')).json.features.textSize;   // the text size is reported with the sessions
  const sizeWas = await sizeNow(), daysWas = (await get('/api/config')).json.autoHideDays;
  assert.strictEqual(typeof daysWas, 'number', 'there is a value to compare with');
  const otherDays = daysWas === 3 ? 4 : 3, otherSize = sizeWas === 1.3 ? 1 : 1.3;
  assert.strictEqual((await post('/api/config', { textSize: otherSize, autoHideDays: otherDays, decideModel: 'not a model!' })).status, 400);
  const after = { textSize: await sizeNow(), autoHideDays: (await get('/api/config')).json.autoHideDays };
  assert.deepStrictEqual([after.textSize, after.autoHideDays], [sizeWas, daysWas], 'the older settings in the same save are not written either (compared with what they were)');
  assert.strictEqual((await post('/api/config', { autoHideDays: 999, hideProgramSessions: true })).status, 400);
  assert.strictEqual((await get('/api/config')).json.prefs.hideProgramSessions, false, 'a wrong older value stops the new ones too');
  assert.strictEqual((await post('/api/config', { hideProgramSessions: true })).status, 200);
  // an open session a program started: marked, and hidden while the setting is on
  const regFile = fs.readdirSync(path.join(CLAUDE, 'sessions')).map((n) => path.join(CLAUDE, 'sessions', n)).find((x) => JSON.parse(fs.readFileSync(x, 'utf8')).sessionId === T2);
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8')); const was = reg.entrypoint; reg.entrypoint = 'sdk-cli'; fs.writeFileSync(regFile, JSON.stringify(reg));
  await new Promise((r) => setTimeout(r, 1100));
  const t2 = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2);
  assert.deepStrictEqual([t2.entrypoint, t2.byProgram, t2.programHidden], ['sdk-cli', true, true], 'open now and not the board\'s: a program\'s, also when its first message is content blocks');
  // started through the Agent SDK (claude-mem sets sdk-ts): a program's, even with content blocks
  reg.entrypoint = 'sdk-ts'; fs.writeFileSync(regFile, JSON.stringify(reg));
  await new Promise((r) => setTimeout(r, 1100));
  const t2s = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2);
  assert.deepStrictEqual([t2s.entrypoint, t2s.byProgram, t2s.programHidden], ['sdk-ts', true, true], 'an SDK session is a program\'s whatever form its messages take');
  await post('/api/config', { hideProgramFolders: [WORK] }); await new Promise((r) => setTimeout(r, 1100));
  const t2b = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2);
  reg.entrypoint = was; fs.writeFileSync(regFile, JSON.stringify(reg));
  assert.deepStrictEqual([t2b.byProgram, t2b.programHidden], [true, true], 'in a folder named: hidden');
  // which lines leave a folder out, matched as the list is used - a whole path, a name alone, another folder (2026-11-29)
  asked.add('GET /api/folders/hiding');
  await post('/api/config', { hideProgramFolders: [WORK, 'work', path.join(HOME, 'elsewhere')] });
  assert.deepStrictEqual((await get('/api/folders/hiding?cwd=' + encodeURIComponent(path.join(WORK, 'sub')))).json.lines, [WORK, 'work']);
  assert.deepStrictEqual((await get('/api/folders/hiding?cwd=' + encodeURIComponent(path.join(HOME, 'workshop')))).json.lines, []);
  assert.deepStrictEqual((await get('/api/folders/hiding')).json.lines, []);
  assert.deepStrictEqual((await get('/api/folders/hiding?cwd=x')).json.list, [WORK, 'work', path.join(HOME, 'elsewhere')], 'the whole list as it is now, to take lines out of');
  await post('/api/config', { sidebarCollapsed: false, officeFavorites: [], officeOrder: [], hideProgramSessions: false, hideProgramFolders: [] });
  config.setValue('boardStarted', []);
});

test('a conversation the board opened by itself says so, and whose its first words are', async () => {
  const config = require('../lib/config');
  const row = async (sid) => { await new Promise((r) => setTimeout(r, 1100)); return (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === sid); };
  const mine = (await post('/api/new', { cwd: WORK })).json.sessionId, sec = (await post('/api/new', { cwd: WORK, by: 'line' })).json.sessionId;
  assert.strictEqual((await row(mine)).openedBy, undefined, 'opened by you');
  assert.deepStrictEqual([(await row(sec)).openedBy.by, (await row(sec)).secretary], ['line', true]);
  // T1's latest words of yours: at the moment it was opened they are what it was opened with; later ones are yours
  const at = (await row(T1)).saidAt; assert.ok(at);
  config.setValue('openedBy', Object.assign({}, config.value('openedBy', {}), { [T1]: { by: 'schedule', name: '晨報', at: at - 2000 } }));
  let r = await row(T1); assert.deepStrictEqual([r.openedBy, r.saidByBoard], [{ by: 'schedule', name: '晨報', at: at - 2000 }, true]);
  config.setValue('openedBy', Object.assign({}, config.value('openedBy', {}), { [T1]: { by: 'schedule', name: '晨報', at: at - 600000 } }));
  r = await row(T1); assert.deepStrictEqual([r.openedBy.by, r.saidByBoard], ['schedule', undefined], 'you spoke in it since');
  config.setValue('openedBy', {}); await post('/api/close', { sessionId: mine }); await post('/api/close', { sessionId: sec }); config.setValue('lineSessions', []);
});

test('a session with nothing new for the set number of days leaves the list by itself', async () => {
  const config = require('../lib/config');
  assert.strictEqual((await get('/api/config')).json.autoHideDays, 7, 'seven days unless changed');
  const of = async (sid) => (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === sid);
  assert.strictEqual((await of(T2)).hidden, undefined, 'something happened in it today');
  // make T2 old: its transcript and its registry say ten days ago
  const old = Date.now() - 10 * 86400000, tf = S.findTranscript(T2, WORK, S.DEFAULTS.projectsDir);
  const body = fs.readFileSync(tf, 'utf8').replace(/"timestamp":"[^"]+"/g, '"timestamp":"' + new Date(old).toISOString() + '"').replace(/\n$/, ''); fs.writeFileSync(tf, body); /* a byte shorter: rewritten in place it would look unchanged to the reader that only reads what was added */ fs.utimesSync(tf, new Date(old), new Date(old));
  const regFile = fs.readdirSync(path.join(CLAUDE, 'sessions')).map((n) => path.join(CLAUDE, 'sessions', n)).find((p) => JSON.parse(fs.readFileSync(p, 'utf8')).sessionId === T2);
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8')); reg.updatedAt = reg.statusUpdatedAt = reg.startedAt = old; fs.writeFileSync(regFile, JSON.stringify(reg));
  await new Promise((r) => setTimeout(r, 1100));   // the list is worked out at most once a second
  const h = await of(T2); assert.strictEqual(h.hidden, true, JSON.stringify({ since: h.since, activeAt: h.activeAt, saidAt: h.saidAt })); assert.strictEqual(h.autoHidden, 10);
  assert.strictEqual((await of(T1)).hidden, undefined, 'the others stay');
  // put back by hand: counted from now, so it stays
  assert.strictEqual((await post('/api/hide', { sessionId: T2, hidden: false })).status, 200);
  assert.strictEqual((await of(T2)).hidden, undefined);
  assert.ok(config.value('shownAt', {})[T2] > Date.now() - 5000);
  // the setting
  config.setValue('shownAt', {});
  await new Promise((r) => setTimeout(r, 1100));   // changed behind the server's back: its list is at most a second old
  assert.strictEqual((await of(T2)).hidden, true);
  assert.strictEqual((await post('/api/config', { autoHideDays: 30 })).status, 200); assert.strictEqual((await of(T2)).hidden, undefined, 'ten days is not thirty');
  assert.strictEqual((await post('/api/config', { autoHideDays: 0 })).status, 200); assert.strictEqual((await of(T2)).hidden, undefined, '0: never');
  for (const bad of [-1, 366, 1.5, 'x']) assert.strictEqual((await post('/api/config', { autoHideDays: bad })).status, 400, String(bad));
  assert.strictEqual((await get('/api/config')).json.autoHideDays, 0);
  await post('/api/config', { autoHideDays: 0 });   // left off for the tests that follow
  // the text size is a setting of the board: sent with the list, so every browser and computer shows the same
  assert.strictEqual((await post('/api/config', { textSize: 1.3 })).status, 200);
  assert.strictEqual((await get('/api/sessions')).json.features.textSize, 1.3);
  assert.strictEqual((await post('/api/config', { textSize: 1.5 })).status, 400, 'only the sizes the page offers');
  assert.strictEqual((await get('/api/sessions')).json.features.textSize, 1.3, 'unchanged by a refused one');
  // a touch screen's size is kept apart from the computer's: setting one leaves the other as it was
  assert.strictEqual((await post('/api/config', { textSizeTouch: 1 })).status, 200);
  const both = (await get('/api/sessions')).json.features;
  assert.deepStrictEqual([both.textSize, both.textSizeTouch], [1.3, 1]);
  assert.strictEqual((await post('/api/config', { textSizeTouch: 2 })).status, 400, 'only the sizes the page offers');
  assert.strictEqual((await get('/api/sessions')).json.features.textSizeTouch, 1);
  // the look (外觀): not chosen at first (the page then picks D on a phone, B elsewhere); a phone's kept apart
  const look = async () => { const p = (await get('/api/sessions')).json.features.prefs; return [p.skin, p.skinPhone]; };
  assert.deepStrictEqual(await look(), ['', '']);
  assert.strictEqual((await post('/api/config', { skin: 'c' })).status, 200);
  assert.strictEqual((await post('/api/config', { skinPhone: 'a' })).status, 200);
  assert.deepStrictEqual(await look(), ['c', 'a']);
  for (const bad of ['f', 'B', 1, null]) assert.strictEqual((await post('/api/config', { skin: bad })).status, 400, String(bad));
  assert.deepStrictEqual(await look(), ['c', 'a'], 'unchanged by a refused one');
  assert.strictEqual((await post('/api/config', { skin: '', skinPhone: '' })).status, 200, 'back to the default');
  assert.deepStrictEqual(await look(), ['', '']);
  // the look since 0.58.0: 明暗, 主題色, 毛玻璃, a phone's apart; only what the page offers is kept
  const look2 = async () => { const p = (await get('/api/sessions')).json.features.prefs; return [p.mode, p.modePhone, p.ground, p.groundPhone, p.glass, p.glassPhone]; };
  assert.deepStrictEqual(await look2(), ['', '', '', '', false, false], 'not chosen: follow the system, 奶白, no glass');
  assert.strictEqual((await post('/api/config', { mode: 'dark', ground: '#EEF4E2', glass: true, skin: '' })).status, 200);
  assert.strictEqual((await post('/api/config', { modePhone: 'light', groundPhone: '#fbf3d3' })).status, 200);
  assert.deepStrictEqual(await look2(), ['dark', 'light', '#EEF4E2', '#fbf3d3', true, false]);
  for (const [k, bad] of [['mode', 'Dark'], ['mode', 'auto'], ['mode', 1], ['modePhone', null], ['ground', 'EEF4E2'], ['ground', '#EEF4E'], ['ground', '#EEF4E2 '], ['ground', 'red'], ['groundPhone', 0], ['glass', 'true'], ['glass', 1], ['glassPhone', null]]) {
    assert.strictEqual((await post('/api/config', { [k]: bad })).status, 400, k + ' ' + JSON.stringify(bad));
  }
  assert.deepStrictEqual(await look2(), ['dark', 'light', '#EEF4E2', '#fbf3d3', true, false], 'unchanged by refused ones');
  // one field at a time, as the page sends them (two tabs, each its own change): each kept, the others left as they were
  assert.strictEqual((await post('/api/config', { mode: 'light', skin: '' })).status, 200);
  assert.strictEqual((await post('/api/config', { ground: '#FBF3D3', skin: '' })).status, 200);
  assert.deepStrictEqual(await look2(), ['light', 'light', '#FBF3D3', '#fbf3d3', true, false], 'merged, field by field - not the whole look replaced');
  assert.strictEqual((await post('/api/config', { mode: '', modePhone: 'system', ground: '', groundPhone: '', glass: false })).status, 200);
  assert.deepStrictEqual(await look2(), ['', 'system', '', '', false, false]);
});

test('files Claude hands over are listed as files, with where they are', () => {
  const H = require('../lib/history');
  const tf = path.join(HOME, 'handed.jsonl');
  fs.writeFileSync(tf, [
    line({ type: 'assistant', uuid: 'cccccccc-0000-4000-8000-000000000001', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '傳給你了' }, { type: 'tool_use', id: 't1', name: 'SendUserFile', input: { files: ['C:\\tmp\\a.patch', 'C:\\tmp\\b.zip', 5, ''], caption: '依序套', display: 'attach' } }, { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } }, { type: 'tool_use', id: 't3', name: 'SendUserFile', input: { files: [] } }] } }),
  ].join('\n') + '\n');
  const items = H.readHistory(tf, { max: 50 }).items;
  const fl = items.filter((x) => x.role === 'files');
  assert.deepStrictEqual(fl.map((x) => [x.files, x.caption]), [[['C:\\tmp\\a.patch', 'C:\\tmp\\b.zip'], '依序套']]);
  assert.deepStrictEqual(items.filter((x) => x.role === 'tool').map((x) => x.tool), ['Bash', 'SendUserFile'], 'one with no file in it stays an ordinary action line');
  assert.deepStrictEqual(H.handedFiles(null), []); assert.strictEqual(H.handedFiles({ files: new Array(60).fill('x') }).length, 40);
});

test('壓縮紀錄: each compaction\'s summary, for a session the board knows only', async () => {
  const r = await get('/api/compactions?sid=00000000-0000-4000-8000-00000000dead');
  assert.strictEqual(r.status, 404, 'a session the board does not list');
  // one it lists, with no transcript of its own here: said so, not thrown
  const known = (await get('/api/sessions')).json;
  const s = (known.sessions || known || []).find ? (known.sessions || known).find((x) => x && x.sessionId) : null;
  if (s) { const x = await get('/api/compactions?sid=' + enc(s.sessionId)); assert.ok([200, 404].includes(x.status)); assert.ok(Array.isArray(x.json.items)); }
});

test('home-screen app: a manifest with a ticket (never the key) in its start address, the ticket handed in once for the key', async () => {
  const page = await get('/'); assert.match(String(page.headers['content-security-policy']), /manifest-src 'self'/);
  assert.match(page.text, /apple-mobile-web-app-capable/); assert.match(page.text, /apple-touch-icon" href="\/icons\/app-180\.png"/);
  const t = await post('/api/app/ticket'); assert.strictEqual(t.status, 200); assert.match(t.json.ticket, /^[a-f0-9]{48}$/);
  const none = { 'x-board-token': '' };
  const m = await ask('/app.webmanifest?ticket=' + t.json.ticket, { headers: none });
  assert.deepStrictEqual([m.status, /manifest\+json/.test(m.headers['content-type']), m.json.display, m.json.start_url], [200, true, 'standalone', '/?app=' + t.json.ticket]);
  assert.ok(!m.text.includes(TOKEN), 'the key is not in the manifest');
  assert.strictEqual((await ask('/app.webmanifest?ticket=../x', { headers: none })).json.start_url, '/', 'only a ticket of the right shape goes in');
  for (const n of [180, 192, 512]) { const i = await ask('/icons/app-' + n + '.png', { headers: none }); assert.deepStrictEqual([i.status, i.headers['content-type'], i.bytes.slice(1, 4).toString()], [200, 'image/png', 'PNG'], String(n)); }
  assert.strictEqual((await ask('/icons/app-64.png', { headers: none })).status, 404);
  // what answers when the board cannot be reached: without the key, as a script a page may start as its worker
  { const w = await ask('/sw.js', { headers: none }); assert.deepStrictEqual([w.status, /javascript/.test(w.headers['content-type']), w.headers['service-worker-allowed'], /連不到看板/.test(w.text), w.text.includes(TOKEN)], [200, true, '/', true, false]); }
  assert.match(String(page.headers['content-security-policy']), /worker-src 'self'/);
  const r1 = await ask('/app/redeem', { body: { ticket: t.json.ticket }, headers: none });
  assert.deepStrictEqual([r1.status, r1.json.token], [200, TOKEN], 'handed in from one of your devices: the key');
  assert.strictEqual((await ask('/app/redeem', { body: { ticket: t.json.ticket }, headers: none })).status, 403, 'once');
  assert.strictEqual((await ask('/app/redeem', { body: { ticket: 'f'.repeat(48) }, headers: none })).status, 403, 'one never made');
  assert.strictEqual((await ask('/api/app/ticket', { body: {}, headers: none })).status, 401, 'a ticket only with the key');
});

test('the default model and effort of new conversations: read, and set in Claude Code\'s settings - only those two', async () => {
  asked.add('GET /api/model/default'); asked.add('POST /api/model/default');
  const f = path.join(os.homedir(), '.claude', 'settings.json'); fs.mkdirSync(path.dirname(f), { recursive: true });
  assert.ok(f.startsWith(HOME + path.sep), 'the made-up home only (set at the top of this file): never your own settings.json');
  const had = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  try {
    fs.writeFileSync(f, JSON.stringify({ model: 'sonnet', theme: 'dark' }));
    const g = await get('/api/model/default'); assert.deepStrictEqual([g.status, g.json.model, g.json.effort], [200, 'sonnet', '']);
    const s = await post('/api/model/default', { model: 'opus', effort: 'high' });
    assert.deepStrictEqual([s.status, s.json.model, s.json.effort], [200, 'opus', 'high']);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { model: 'opus', theme: 'dark', modelSettings: { opus: { effortLevel: 'high' } } });
    for (const bad of [{ model: 'gpt-5' }, { effort: 'huge' }]) assert.strictEqual((await post('/api/model/default', bad)).status, 400, JSON.stringify(bad));
  } finally { if (had === null) { try { fs.unlinkSync(f); } catch (e) {} } else fs.writeFileSync(f, had); }
});

test('a goal2 run that ended with nobody waiting is told to the conversation that started it - once, and given back when it cannot be', async () => {
  const sent = [], claims = [], releases = [];
  const R = (id, sid, cwd) => ({ runDir: path.join(HOME, 'g2runs', id), runId: id, status: 'done', parentSessionId: sid, parentCwd: cwd, message: '【goal2 跑完了】run ' + id });
  let pending = [R('20261126090000-goal-aaaa', 'a1a1a1a1-0000-4000-8000-000000000a01', WORK), R('20261126090000-goal-bbbb', 'b2b2b2b2-0000-4000-8000-000000000b02', path.join(HOME, 'no-such-folder')), R('20261126090000-goal-cccc', 'c3c3c3c3-0000-4000-8000-000000000c03', WORK)];
  const g = { root: () => path.join(HOME, 'g2'), list: async () => ({ installed: true, runs: [] }), pending: async () => pending, claim: async (d) => { claims.push(d); return { ok: !/cccc/.test(d) }; }, release: async (d) => { releases.push(d); return { ok: true }; } };
  const g2here = { goal2: { name: 'goal2', installs: [{ scope: 'user', project: '' }] } };
  // goal2 not installed here (only found): nothing told, nothing even claimed - what 系統排程 says of it too (review 2026-12-03)
  { const p4 = await freePort(); const s4 = createServer(TOKEN, p4, { channels, noTimers: true, noSchedules: true, out, goal2: g, pluginsInstalled: () => ({}) });
    try { assert.deepStrictEqual(await s4.tellGoalRuns(), []); assert.deepStrictEqual(claims, [], 'not claimed: goal2 is not here'); } finally { s4.close(); if (s4.closeAllConnections) s4.closeAllConnections(); } }
  const p3 = await freePort(); const s3 = createServer(TOKEN, p3, { channels, noTimers: true, noSchedules: true, out, goal2: g, pluginsInstalled: () => g2here });
  const realSend = channels.send;
  channels.send = function (sid, text) { sent.push([sid, text]); return realSend.call(channels, sid, text); };
  try {
    const r = await s3.tellGoalRuns();
    assert.deepStrictEqual(r.map((x) => [x.runId, x.ok, x.how || '']), [['20261126090000-goal-aaaa', true, 'resume'], ['20261126090000-goal-bbbb', false, '']], 'cccc was taken by someone else: not told by the board');
    assert.deepStrictEqual(sent.map((x) => x[0]), ['a1a1a1a1-0000-4000-8000-000000000a01'], 'only to the conversation that started it');
    assert.ok(/goal2 跑完了/.test(sent[0][1]));
    const c = channels.get('a1a1a1a1-0000-4000-8000-000000000a01');
    assert.ok(c && c.cwd === WORK, 'a conversation not open is started again on the board, in its own folder');
    assert.deepStrictEqual(releases, [path.join(HOME, 'g2runs', '20261126090000-goal-bbbb')], 'not delivered (its folder is gone): given back for goal2\'s hook');
    c.lastResultAt = Date.now() + 1; assert.strictEqual(channels.unread(c), true, 'what the board sends by itself is not you reading it');
    const before = claims.length; pending = pending.filter((x) => !/aaaa/.test(x.runId));   // aaaa was told: goal2 no longer lists it
    assert.deepStrictEqual(await s3.tellGoalRuns(), [], 'one not delivered is not tried again within 30 minutes');
    assert.ok(claims.slice(before).every((d) => !/bbbb/.test(d)), 'not even claimed again');
    pending = []; sent.length = 0;
    assert.deepStrictEqual(await s3.tellGoalRuns(), [], 'nothing pending: nothing sent'); assert.strictEqual(sent.length, 0);
  } finally { channels.send = realSend; s3.close(); if (s3.closeAllConnections) s3.closeAllConnections(); }
});

test('goal2 runs: listed, one in detail, a running one stopped - only runs goal2 itself listed', async () => {
  const { Goal2, findGoal2 } = require('../lib/goal2');
  const calls = [];
  const DIR = (id) => path.join(HOME, 'g2runs', id);
  const runs = [{ runId: '20261116090000-goal-aaaa', runDir: DIR('20261116090000-goal-aaaa'), skill: 'goal', status: 'done', alive: false, cwd: WORK, condition: '測試全過' }, { runId: '20261117090000-goal-bbbb', runDir: DIR('20261117090000-goal-bbbb'), skill: 'delaylocal', status: 'running', alive: true, cwd: WORK, condition: '報表產出', parentSessionId: 'sess-1' }];
  const run = (exe, args, opts, cb) => { calls.push(args.slice(1).join(' ')); const a = args[1]; if (a === '--list') return cb(null, JSON.stringify({ ok: true, plugin_version: '0.5.8', runs })); if (a === '--status') return cb(null, JSON.stringify({ ok: true, status: 'done', goal_verdict: 'met', total_cost_usd: 0.4, progress_md: '# 進度', run_dir: args[2], secret_extra: 'x' })); if (a === '--stop') return cb(null, JSON.stringify({ ok: true })); cb(new Error('unexpected')); };
  const g = new Goal2({ root: path.join(HOME, 'goal2-plugin'), run });
  const judgeAsked = [];
  const decider = new (require('../lib/decide').Decider)({ userDir: path.join(HOME, 'no-questions'), run: async (prompt) => { judgeAsked.push(prompt); return /還沒改/.test(prompt) ? { ok: true, text: '{"answer": 0.9, "items": ["第 9 封"]}' } : /逾時/.test(prompt) ? { ok: false, error: '判斷逾時（60 秒）' } : { ok: true, text: '{"answer": 0.05, "items": []}' }; } });
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, goal2: g, decider, pluginsInstalled: () => ({ goal2: { name: 'goal2', installs: [] } }) });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const via = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q2 = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json' } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); if (b) q2.write(b); q2.end(); });
  asked.add('GET /api/goals'); asked.add('GET /api/goals/status'); asked.add('POST /api/goals/stop');
  const l = await via('/api/goals');
  assert.deepStrictEqual([l.status, l.json.installed, l.json.runs.map((x) => [x.runId, x.status, x.alive, x.parentSessionId])], [200, true, [['20261117090000-goal-bbbb', 'running', true, 'sess-1'], ['20261116090000-goal-aaaa', 'done', false, null]]], 'newest first; the conversation that started each, when goal2 knows it');
  assert.ok(!JSON.stringify(l.json).includes('g2runs'), 'the folders are not handed to the page');
  const st = await via('/api/goals/status?id=20261116090000-goal-aaaa');
  assert.deepStrictEqual([st.status, st.json.goal_verdict, st.json.secret_extra], [200, 'met', undefined], 'only the fields the page shows');
  assert.ok(calls.some((c) => c === '--status ' + DIR('20261116090000-goal-aaaa')));
  const before = calls.length;
  for (const bad of ['../../Windows', DIR('20261116090000-goal-aaaa'), 'nope']) assert.strictEqual((await via('/api/goals/status?id=' + enc(bad))).status, 404, bad);
  assert.ok(!calls.slice(before).some((c) => c.startsWith('--status')), 'nothing that goal2 did not list is handed to it');
  assert.strictEqual((await via('/api/goals/stop', { id: '20261116090000-goal-aaaa' })).status, 409, 'one that is not running');
  assert.strictEqual((await via('/api/goals/stop', { id: '../x' })).status, 409);
  assert.strictEqual((await via('/api/goals/stop', { id: '20261117090000-goal-bbbb' })).status, 200);
  assert.ok(calls.includes('--stop ' + DIR('20261117090000-goal-bbbb')));
  // is work left in this reply? (whether to offer goal2): one model call per message, kept
  asked.add('POST /api/next/judge'); asked.add('POST /api/decide');
  const j1 = await via('/api/next/judge', { text: '第 9 封還沒改' });
  assert.deepStrictEqual([j1.status, j1.json.show, j1.json.items, j1.json.unfinished], [200, true, ['第 9 封'], 0.9]);
  await via('/api/next/judge', { key: 'anything the page says', text: '第 9 封還沒改' });
  assert.strictEqual(judgeAsked.length, 1, 'the same text is not asked twice, whatever key the page sends');
  assert.strictEqual((await via('/api/next/judge', { text: '全部做完了' })).json.show, false);
  assert.deepStrictEqual([(await via('/api/next/judge', { text: '逾時' })).status], [502]);
  assert.strictEqual((await via('/api/next/judge', {})).status, 400, 'no text');
  // the setting 「下一步：判斷要不要交給 goal2」 off: refused, and the model is not asked
  assert.strictEqual((await get('/api/config')).json.prefs.nextGoal, true, 'on by default');
  assert.strictEqual((await post('/api/config', { nextGoal: false })).status, 200);
  const askedBefore = judgeAsked.length;
  assert.strictEqual((await via('/api/next/judge', { text: '第 10 封還沒改' })).status, 409);
  assert.strictEqual(judgeAsked.length, askedBefore, 'switched off: the model is not asked');
  assert.strictEqual((await post('/api/config', { nextGoal: 'no' })).status, 400, 'only on or off');
  assert.strictEqual((await post('/api/config', { nextGoal: true })).status, 200);
  // any question by its id; never a path the page chose
  const dq = await via('/api/decide', { question: 'unfinished', text: '第 9 封還沒改' });
  assert.deepStrictEqual([dq.status, dq.json.question, dq.json.answer, dq.json.yes], [200, 'unfinished', 0.9, true]);
  for (const bad of ['../../secret', 'C:\\x.json', '']) assert.strictEqual((await via('/api/decide', { question: bad, text: 'x' })).status, 400, bad);
  assert.strictEqual((await via('/api/decide', { question: 'no-such-question', text: 'x' })).status, 502);
  s2.close(); if (s2.closeAllConnections) s2.closeAllConnections();
  // not installed: the page is told so and shows nothing
  const none = new Goal2({ root: null }); assert.deepStrictEqual(await none.list(), { installed: false, runs: [] });
  // where it is found: beside this plugin, else where Claude Code installed it (the newest)
  const inst = path.join(HOME, 'installed.json'); fs.writeFileSync(inst, JSON.stringify({ plugins: { 'goal2@fulin-plugins': [{ installPath: 'C:/old', version: '0.4.0' }, { installPath: 'C:/new', version: '0.5.8' }] } }));
  const has = (set) => (p) => set.some((x) => path.normalize(p).startsWith(path.normalize(x)));
  assert.strictEqual(findGoal2({ here: path.join(HOME, 'plugins', 'session-board'), installed: inst, exists: has([path.join(HOME, 'plugins', 'goal2')]) }), path.join(HOME, 'plugins', 'goal2'));
  assert.strictEqual(findGoal2({ here: path.join(HOME, 'x', 'session-board'), installed: inst, exists: has(['C:/new', 'C:/old']) }), path.normalize('C:/new'));
  assert.strictEqual(findGoal2({ here: path.join(HOME, 'x', 'session-board'), installed: path.join(HOME, 'none.json'), exists: () => false }), null);
});

test('harness state of a folder: read from its files, only for folders the board knows', async () => {
  const H = path.join(WORK, '.claude', 'harness'); fs.mkdirSync(path.join(H, 'learning'), { recursive: true }); fs.mkdirSync(path.join(H, 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(H, 'README.md'), '# harness');
  fs.writeFileSync(path.join(H, 'learning', 'pending.json'), JSON.stringify({ version: 1, items: [{ id: 'p-1', status: 'pending', level: 'red', kind: 'hook', summary: '要你看' }, { id: 'p-2', status: 'accepted', summary: '舊的' }] }));
  // the date n days ago on this computer's calendar, as lib/harness.js reads it (local midnight): the UTC date was a day
  // behind between midnight and 8 in Taiwan, and the count one day too many
  const day = (n) => { const t = new Date(Date.now() - n * 86400000); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); };
  fs.writeFileSync(path.join(H, 'reviews', day(40) + '.md'), 'old'); fs.writeFileSync(path.join(H, 'reviews', day(3) + '.md'), 'new'); fs.writeFileSync(path.join(H, 'reviews', day(3) + '-ledger.md'), 'ledger');
  fs.writeFileSync(path.join(H, 'learning', 'usage.json'), JSON.stringify({ requests: 500 })); fs.writeFileSync(path.join(H, 'learning', 'health-baseline.json'), JSON.stringify({ baseDate: day(3), requestsAtBase: 150 }));
  const ask2 = async (...cwds) => (await get('/api/harness?cwd=' + enc(cwds.join('\n')))).json.states;
  const st = (await ask2(WORK))[WORK];
  assert.deepStrictEqual([st.installed, st.pendingCount, st.pending[0].id, st.lastReview, st.daysSince, st.requestsSince], [true, 1, 'p-1', day(3), 3, 350]);
  assert.deepStrictEqual(st.due, ['距上次健檢已 350 次對話'], 'due by requests before days');
  const other = path.join(HOME, 'elsewhere-h'); fs.mkdirSync(path.join(other, '.claude', 'harness'), { recursive: true }); fs.writeFileSync(path.join(other, '.claude', 'harness', 'README.md'), 'x');
  assert.deepStrictEqual((await ask2(other, 'relative\\path'))[other], { installed: false }, 'a folder no session ever ran in is not looked at');
  fs.rmSync(H, { recursive: true, force: true });
  assert.strictEqual((await ask2(WORK))[WORK].installed, false);
  const Hm = require('../lib/harness'); const fresh = path.join(HOME, 'h-new'); fs.mkdirSync(path.join(fresh, '.claude', 'harness'), { recursive: true }); fs.writeFileSync(path.join(fresh, '.claude', 'harness', 'README.md'), 'x');
  assert.deepStrictEqual(Hm.stateOf(fresh).due, ['還沒做過健檢']);
});

test('another computer: only through Tailscale, only your own devices', WIN_ONLY, async () => {
  const R = require('../lib/remote');
  const status = (peers, state = 'Running') => JSON.stringify({ BackendState: state, Self: { UserID: 7, HostName: 'me', DNSName: 'me.tail.ts.net.', TailscaleIPs: ['100.70.0.1', 'fd7a::1'] }, User: { 7: { LoginName: 'me@x' }, 9: { LoginName: 'other@x' } }, Peer: peers });
  let reply = status({ a: { HostName: 'laptop', UserID: 7, TailscaleIPs: ['100.70.0.2'], Online: true }, b: { HostName: 'friend', UserID: 9, TailscaleIPs: ['100.70.0.3'], Online: true } });
  const run = (exe, args, opts, cb) => cb(null, reply);
  const g = new R.Gate({ run });
  const allows = async (a) => g.allows(a);
  assert.deepStrictEqual(await Promise.all(['127.0.0.1', '::1', '100.70.0.1', '100.70.0.2', '100.70.0.3', '100.70.0.9', '192.168.1.5', '10.0.0.2', '::ffff:100.70.0.2'].map(allows)), [true, true, true, true, false, false, false, false, true], 'this computer, and your own other device; not a shared device of another account, not an unknown one, never the local network');
  const i = await R.info(run); assert.deepStrictEqual([i.ok, i.ip, i.name, i.user, i.devices.map((d) => d.name + ':' + d.mine)], [true, '100.70.0.1', 'me.tail.ts.net', 'me@x', ['laptop:true', 'friend:false']]);
  reply = status({}, 'NeedsLogin'); assert.deepStrictEqual(await R.info(run), { ok: false, why: 'Tailscale 還沒登入' });
  reply = ''; assert.strictEqual((await R.info(run)).ok, false);
  // the https address tailscale serve gives the board (shape of `tailscale serve status --json`, measured 2026-11-19)
  const serve = (web, tcp) => (exe, args, opts, cb) => { assert.deepStrictEqual(args, ['serve', 'status', '--json']); cb(null, JSON.stringify({ TCP: tcp, Web: web })); };
  const web = (port, proxy) => ({ ['me.tail.ts.net:' + port]: { Handlers: { '/': { Proxy: proxy } } } });
  assert.strictEqual(await R.servedUrl(4317, serve(web('443', 'http://127.0.0.1:4317'), { 443: { HTTPS: true } })), 'https://me.tail.ts.net/');
  assert.strictEqual(await R.servedUrl(4317, serve(web('8444', 'http://localhost:4317/'), { 8444: { HTTPS: true } })), 'https://me.tail.ts.net:8444/', 'another https port is named');
  assert.strictEqual(await R.servedUrl(4317, serve(web('8443', 'http://127.0.0.1:4318'), { 8443: { HTTPS: true } })), '', 'serving something else (the LINE listener) is not the board');
  assert.strictEqual(await R.servedUrl(4317, serve(web('443', 'http://127.0.0.1:4317'), { 443: {} })), '', 'not https: no use for the microphone');
  assert.strictEqual(await R.servedUrl(4317, (exe, args, opts, cb) => cb(new Error('x'), '')), '', 'no tailscale');
  assert.strictEqual(await R.servedUrl(4317, (exe, args, opts, cb) => cb(null, 'not json')), '');
  // the board refuses a request from an address the gate does not let in, before it looks at the key
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, gate: { allows: async () => false, refresh: async () => {} } });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const code = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: p2, path: '/api/sessions', headers: { 'x-board-token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.strictEqual(code, 403);
  // switching it on: refused with Tailscale's own reason when it cannot be used, nothing is listened on
  const s3p = await freePort(); const s3 = createServer(TOKEN, s3p, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'Tailscale 還沒登入' }) });
  assert.deepStrictEqual(await s3.setRemote(true), { ok: false, listening: false, error: 'Tailscale 還沒登入' });
  assert.deepStrictEqual(s3.remoteState(), { listening: false, port: s3p });
  // and when it can: a second address is listened on, its host name is accepted, switching off closes it
  const s4p = await freePort(); const s4 = createServer(TOKEN, s4p, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: true, ip: '127.0.0.2', name: 'me.tail.ts.net', devices: [] }), gate: { allows: async () => true, refresh: async () => {} } });
  await new Promise((r) => s4.listen(s4p, '127.0.0.1', r));
  const on = await s4.setRemote(true); assert.deepStrictEqual([on.ok, on.listening, on.ip], [true, true, '127.0.0.2'], JSON.stringify(on));
  const viaRemote = (host) => new Promise((resolve) => http.get({ host: '127.0.0.2', port: s4p, path: '/api/ping', headers: { host } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', (e) => resolve(e.code)));
  assert.deepStrictEqual([await viaRemote('127.0.0.2:' + s4p), await viaRemote('me.tail.ts.net:' + s4p), await viaRemote('me:' + s4p), await viaRemote('evil.example:' + s4p)], [200, 200, 200, 403]);
  // what happens on that computer's screen is refused to a request that comes from another one
  const postRemote = (pp) => new Promise((resolve) => { const b = Buffer.from('{}'); const q2 = http.request({ host: '127.0.0.2', port: s4p, path: pp, method: 'POST', headers: { host: '127.0.0.2:' + s4p, 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(res.statusCode)); }); q2.on('error', (e) => resolve(e.code)); q2.write(b); q2.end(); });
  // A preview address works only on the device that asked for it: a page can carry its own address anywhere, so
  // another of your devices (let in here) holding it is refused.
  const vdir = path.join(WORK, 'vsite'); fs.mkdirSync(vdir, { recursive: true }); fs.writeFileSync(path.join(vdir, 'v.html'), '<p>v</p>');
  const vb = Buffer.from(JSON.stringify({ path: path.join(vdir, 'v.html') }));
  const vt = await new Promise((resolve) => { const q3 = http.request({ host: '127.0.0.1', port: s4p, path: '/api/file/ticket', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': vb.length } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }); q3.write(vb); q3.end(); });
  const getFrom = (host) => new Promise((resolve) => http.get({ host, localAddress: host, port: s4p, path: vt.url, headers: { host: host + ':' + s4p } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve([res.statusCode, res.statusCode === 200 ? '' : JSON.parse(d).error])); }).on('error', (e) => resolve([e.code])));
  assert.deepStrictEqual([await getFrom('127.0.0.2'), await getFrom('127.0.0.1')], [[404, '這個預覽網址只能在開它的那台裝置上看'], [200, '']]);
  const n0 = did.length;
  const screen = ['/api/focus', '/api/pick-folder', '/api/file/open', '/api/file/reveal', '/api/to-terminal', '/api/end', '/api/takeover', '/api/past/open', '/api/keep/restore'];
  assert.deepStrictEqual(await Promise.all(screen.map(postRemote)), screen.map(() => 403), 'windows opened or closed on this computer: refused from another one');
  assert.strictEqual(did.length, n0, 'nothing was started on this computer');
  assert.strictEqual(await postRemote('/api/new'), 400, 'other actions still answered (here: no folder given)');
  // switched off while a connection through it is still open (a stream; here a request whose headers never finish):
  // answered at once, and that connection is cut - it used to wait for it for ever
  const open = require('net').connect(s4p, '127.0.0.2'); await new Promise((r) => open.once('connect', r));
  open.write('GET /api/ping HTTP/1.1\r\nHost: 127.0.0.2:' + s4p + '\r\n');
  const cut = new Promise((r) => open.once('close', r));
  const t0 = Date.now(); const off = await s4.setRemote(false);
  assert.deepStrictEqual([off.listening, Date.now() - t0 < 1000], [false, true], 'not waiting for the open connection');
  assert.strictEqual(await Promise.race([cut.then(() => 'cut'), new Promise((r) => setTimeout(() => r('still open'), 3000))]), 'cut');
  assert.notStrictEqual(await viaRemote('127.0.0.2:' + s4p), 200, 'no longer listened on');
  // switched on, but Tailscale not up yet when the board starts: it keeps trying, and listens as soon as Tailscale is up;
  // switched off meanwhile: no more tries
  const cfg = require('../lib/config'); const was = cfg.value('remoteTailscale', false);
  cfg.setValue('remoteTailscale', true);
  let up = false, asked = 0; const said = [];
  const s5p = await freePort(); const s5 = createServer(TOKEN, s5p, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => { asked++; return up ? { ok: true, ip: '127.0.0.2', name: 'me.tail.ts.net', devices: [] } : { ok: false, why: 'Tailscale 的狀態是 NoState' }; }, gate: { allows: async () => true, refresh: async () => {} } });
  await new Promise((r) => s5.listen(s5p, '127.0.0.1', r));
  const tryNow = s5.keepRemote(60000, (l) => said.push(l));
  await tryNow(); await tryNow();
  assert.deepStrictEqual([s5.remoteState().listening, said.length], [false, 1], 'not up: not listening, said once (not on every try)');
  up = true; await tryNow();
  assert.deepStrictEqual([s5.remoteState().listening, said.length, /and on Tailscale: http:\/\/127\.0\.0\.2:/.test(said[1])], [true, 2, true], JSON.stringify(said));
  const r5 = await new Promise((resolve) => http.get({ host: '127.0.0.2', port: s5p, path: '/api/ping', headers: { host: '127.0.0.2:' + s5p } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', (e) => resolve(e.code)));
  assert.strictEqual(r5, 200, 'reached through the Tailscale address');
  const n5 = asked; await tryNow(); assert.strictEqual(asked, n5, 'listening: Tailscale not asked again');
  await s5.setRemote(false); cfg.setValue('remoteTailscale', false); await tryNow();
  assert.deepStrictEqual([s5.remoteState().listening, asked], [false, n5], 'switched off: not tried');
  cfg.setValue('remoteTailscale', was);
  for (const s of [s2, s4, s5]) { s.close(); if (s.closeAllConnections) s.closeAllConnections(); }
});

test('外掛 page: one view of the plugins, and its buttons', async () => {
  const P = require('../lib/plugins');
  // installed: read from Claude Code's record
  const rec = path.join(HOME, 'installed_plugins.json');
  const pdir = path.join(HOME, 'cache', 'goal2', '0.5.8'); fs.mkdirSync(path.join(pdir, '.claude-plugin'), { recursive: true }); fs.writeFileSync(path.join(pdir, '.claude-plugin', 'plugin.json'), JSON.stringify({ description: 'goal 引擎' }));
  fs.writeFileSync(rec, JSON.stringify({ plugins: { 'goal2@fulin-plugins': [{ scope: 'project', projectPath: 'C:/a', version: '0.5.7', installPath: 'C:/old' }, { scope: 'project', projectPath: 'C:/b', version: '0.5.8', installPath: pdir }], 'other@elsewhere': [{ scope: 'user', version: '1' }] } }));
  const inst = P.installed(rec);
  assert.deepStrictEqual(Object.keys(inst), ['goal2'], 'only this marketplace');
  assert.deepStrictEqual([inst.goal2.newest, inst.goal2.description, inst.goal2.installs.length], ['0.5.8', 'goal 引擎', 2]);
  // plugin-manager's check, through its own scripts (stood in for)
  const pmRoot = path.join(HOME, 'pm'); fs.mkdirSync(path.join(pmRoot, '.claude-plugin'), { recursive: true }); fs.writeFileSync(path.join(pmRoot, '.claude-plugin', 'plugin.json'), '{}');
  const ran = [];
  const run = (exe, args, opts, cb) => { ran.push(path.basename(args[0]) + ' ' + args.slice(1).join(' ')); if (/update-all/.test(args[0])) return cb(null, JSON.stringify({ latest: { a: '2.7.0' }, upToDate: 9, rows: [{ name: 'a', category: 'updatable', oldVersion: '2.6.0', latest: '2.7.0', projectPath: 'C:/x' }, { name: 'a', category: 'updatable', oldVersion: '2.6.0', latest: '2.7.0', projectPath: 'C:/y' }, { name: 'b', category: 'missing' }] }), ''); cb(null, '== monorepo 待發布狀態 ==\n  分支: main（本地領先 2）\n  改動的 plugin: a, session-board\n', ''); };
  const pm = await P.pluginManager({ 'plugin-manager': { root: pmRoot } }, { run, here: path.join(HOME, 'nowhere') });
  assert.deepStrictEqual([pm.checked, pm.behind.map((b) => [b.name, b.from, b.to, b.count]), pm.unpublished, pm.aheadOfRemote], [true, [['a', '2.6.0', '2.7.0', 2]], ['a', 'session-board'], 2]);
  assert.ok(ran[0].endsWith('--json --no-refresh'), 'never asks the network unless told: ' + ran[0]);
  assert.deepStrictEqual((await P.pluginManager({}, { here: path.join(HOME, 'nowhere') })), { installed: false });
  // self-heal: its switch is a file
  const off = P.selfHealOff(); try { fs.unlinkSync(off); } catch (e) {}
  assert.deepStrictEqual(P.setSelfHeal(false), { ok: true, on: false }); assert.ok(fs.existsSync(off));
  assert.deepStrictEqual(P.setSelfHeal(true), { ok: true, on: true }); assert.ok(!fs.existsSync(off));
  // the page's address, on a board whose plugin record is made up
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, pluginsInstalled: () => ({ 'self-heal': { name: 'self-heal', newest: '0.3.0', description: 'x', installs: [{ scope: 'project', project: 'C:/p' }] }, 'plugin-manager': { name: 'plugin-manager', newest: '0.20.1', description: 'y', installs: [{ scope: 'user', project: '' }] }, goal2: { name: 'goal2', newest: '0.5.8', description: 'z', installs: [] } }), pluginsRun: run, goal2: new (require('../lib/goal2').Goal2)({ root: null }) });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const via = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q2 = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json' } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); if (b) q2.write(b); q2.end(); });
  for (const r of ['GET /api/plugins', 'POST /api/plugins/refresh', 'POST /api/plugins/update', 'POST /api/plugins/self-heal', 'POST /api/goals/start']) asked.add(r);
  const v = await via('/api/plugins');
  assert.deepStrictEqual([v.status, v.json.installed.map((x) => x.name), v.json.selfHeal, v.json.pm.installed, v.json.goal2.installed], [200, ['self-heal', 'plugin-manager', 'goal2'], { installed: true, on: true }, true, false], 'plugin-manager is found beside this plugin; its scripts are the stand-in');
  assert.deepStrictEqual(v.json.pm.behind.map((b) => b.name), ['a']);
  assert.strictEqual((await via('/api/plugins/refresh', {})).status, 200);
  const n0 = ran.length; assert.strictEqual((await via('/api/plugins/update', {})).status, 200);
  assert.ok(ran.slice(n0).some((x) => /update-all.js --apply --json/.test(x)), 'brought up to date through plugin-manager itself: ' + JSON.stringify(ran.slice(n0)));
  // 對外連線 (asked 2026-11-26, option B 2026-12-02): the switch for all of it, and one for each kind - off, the board does not
  // reach out for it: not brought up to date, its versions read from what is here, nothing installed, nothing filled in
  {
    const off = async (o) => assert.strictEqual((await via('/api/config', o)).status, 200);
    await off({ outbound: false });
    assert.strictEqual((await via('/api/plugins')).json.outUpdates, false, 'the 外掛 page told: no 全部更新 / 重新查 offered');
    const n1 = ran.length;
    const u = await via('/api/plugins/update', {}); assert.deepStrictEqual([u.status, u.json.outbound, /對外連線/.test(u.json.error)], [409, false, true]);
    assert.strictEqual((await via('/api/plugins/refresh', {})).status, 200);
    assert.ok(!ran.slice(n1).some((x) => /update-all\.js/.test(x) && !/--no-refresh/.test(x)), 'nothing asked of GitHub: ' + JSON.stringify(ran.slice(n1)));
    const i = await via('/api/setup/install', { plugin: 'harness' }); assert.deepStrictEqual([i.status, i.json.outbound], [409, false]);
    const d = await via('/api/recommends/draft', { url: 'https://github.com/a/b' }); assert.deepStrictEqual([d.status, d.json.outbound], [409, false]);
    // the whole on, one kind off: that kind only
    await off({ outbound: true, outboundUpdates: false });
    assert.strictEqual((await via('/api/plugins/update', {})).status, 409);
    assert.strictEqual((await via('/api/recommends/draft', { url: 'nonsense' })).status, 400, 'the other kinds go on (here: told the address is not understood)');
    assert.strictEqual((await via('/api/config', { outboundPlugins: 'no' })).status, 400, 'on or off only');
    await off({ outboundUpdates: true });
    const n2 = ran.length; assert.strictEqual((await via('/api/plugins/update', {})).status, 200, 'on again');
    assert.ok(ran.slice(n2).some((x) => /update-all.js --apply --json/.test(x)));
    // switched off and on again the same day: what was asked of GitHub before is asked again on the next round, not stood
    // on (review 2026-12-02); a value given as it already is changes nothing
    const C = require('../lib/config'), st = () => C.value('autoState', null) || {};
    C.setValue('autoState', Object.assign({}, st(), { check: { day: 'today', at: 1, ok: true, behind: [{ name: 'goal2' }], need: true, board: {} } }));
    await off({ outboundUpdates: true });
    assert.ok(st().check, 'the same value: kept');
    await off({ outboundUpdates: false });
    assert.strictEqual(st().check, null, 'switched: asked again');
    C.setValue('autoState', Object.assign({}, st(), { check: { day: 'today', at: 1, ok: true, behind: [], need: false, board: {} } }));
    await off({ outboundUpdates: true });
    assert.strictEqual(st().check, null, 'and back');
  }
  assert.strictEqual((await via('/api/plugins/self-heal', { on: 'yes' })).status, 400);
  assert.deepStrictEqual((await via('/api/plugins/self-heal', { on: false })).json, { ok: true, on: false }); P.setSelfHeal(true);
  assert.strictEqual((await via('/api/goals/start', { cwd: path.join(HOME, 'no-such'), task: 'x', condition: 'y' })).status, 400);
  assert.strictEqual((await via('/api/goals/start', { cwd: WORK, task: '', condition: 'y' })).status, 400);
  assert.strictEqual((await via('/api/goals/start', { cwd: WORK, task: 'x', condition: '' })).status, 400);
  assert.deepStrictEqual((await via('/api/goals/start', { cwd: WORK, task: 'x', condition: 'y' })).json, { ok: false, error: '這台電腦沒有裝 goal2' });
  // which integrations there are: those installed, nothing else decides it (the settings' switches are gone, 2026-11-20)
  const ig = P.integrations({ 'self-heal': {}, goal2: {} });
  assert.deepStrictEqual(Object.fromEntries(Object.entries(ig).map(([k, x]) => [k, [x.installed, x.on]])), { goal2: [true, true], harness: [false, false], versions: [false, false], git: [true, true], daily: [false, false], selfHeal: [true, true], qa: [false, false], cbm: [false, false] });
  s2.close(); if (s2.closeAllConnections) s2.closeAllConnections();
  // goal2 start: prepared through its tool, then run as a process of its own
  const { Goal2 } = require('../lib/goal2'); const spawned = [];
  const g = new Goal2({ root: path.join(HOME, 'g2'), run: (exe, args, opts, cb) => cb(null, JSON.stringify(args[1] === '--prompt-file' ? { ok: true, run_dir: 'D:/runs/r1', run_id: 'r1' } : { ok: true, runs: [] })), spawn: (exe, args, opts) => { spawned.push([args.slice(1), opts.detached]); return { on() {}, unref() {} }; } });
  assert.deepStrictEqual(await g.start('做事', '條件', WORK), { ok: true, runId: 'r1' });
  assert.deepStrictEqual(spawned, [[['--run', 'D:/runs/r1'], true]], 'detached: a restart of the board does not end it');
});

test('settings: read, and changed without touching the real computer', async () => {
  const c = await get('/api/config'); assert.strictEqual(c.status, 200); assert.ok(c.json.config);
  const n = did.length;
  const r = await post('/api/config', { autoRestore: true, autoContinue: false, autoStart: true, keepAlive: true, notify: false });
  assert.strictEqual(r.status, 200, r.text);
  assert.deepStrictEqual(since(n), ['autostart true', 'keepalive true', 'notify unregister']);
  const c2 = (await get('/api/config')).json;
  assert.strictEqual(c2.config.autoRestore, true); assert.strictEqual(c2.config.autoContinue, false); assert.strictEqual(c2.autoStart, true); assert.strictEqual(c2.notify, false);
  await post('/api/config', { notify: true, autoStart: false, keepAlive: false });
  assert.strictEqual((await post('/api/config', { pickerStartDir: 12345 })).status, 400, 'a setting of the wrong kind is refused');

  { const r = await get('/api/machine'); assert.strictEqual(r.status, 200); assert.deepStrictEqual([r.json.ram.map((g) => g.name), r.json.cpu.map((g) => g.name)], [['x', 'Chrome'], ['Chrome', 'x']]); assert.strictEqual(r.json.now.alert.ram, 85);
    { const m = await post('/api/machine/mute', { k: 'ram', on: true }); assert.deepStrictEqual([m.status, m.json.now.muted], [200, ['ram']]); assert.strictEqual((await post('/api/machine/mute', { k: 'ram', on: false })).json.now.muted.length, 0); assert.strictEqual((await post('/api/machine/mute', { k: 'x', on: true })).status, 400); }
    await post('/api/machine/mute', { k: 'ram', on: true }); await post('/api/config', { machineAlert: false }); await post('/api/config', { machineAlert: true }); assert.deepStrictEqual((await get('/api/sessions')).json.machine.muted, [], 'off and on at once takes it back');
    assert.strictEqual((await post('/api/config', { machineRam: 40 })).status, 400); assert.strictEqual((await post('/api/config', { machineRam: 90, machineAlert: false })).status, 200); assert.deepStrictEqual((await get('/api/sessions')).json.machine.alert, { on: false, ram: 90, cpu: 85 }); await post('/api/config', { machineRam: 85, machineAlert: true }); }
  assert.strictEqual((await get('/api/watchdog')).status, 200);
  assert.strictEqual((await post('/api/watchdog', { stuck: false, stuckMinutes: 7 })).json.settings.stuckMinutes, 7);
  assert.strictEqual((await get('/api/watchdog')).json.settings.stuck, false);
  assert.strictEqual((await post('/api/watchdog', { stuckMinutes: 1 })).status, 400);

  assert.strictEqual((await get('/api/budget')).status, 200);
  assert.strictEqual((await post('/api/budget', { monthly: -1 })).status, 400);
  assert.strictEqual((await post('/api/budget', { monthly: 100, warnPct: 5 })).status, 400);
  assert.strictEqual((await post('/api/budget', { monthly: 100, warnPct: 80 })).json.settings.monthly, 100);
  assert.strictEqual((await get('/api/budget')).json.settings.monthly, 100);
  await post('/api/budget', { monthly: 0 });

  const pick = await post('/api/pick-folder'); assert.strictEqual(pick.json.path, WORK);
});

let B;   // a conversation on the board
test('a board conversation: new, role, send, stream, approval, stop, commands, shell, fork, close', async () => {
  assert.strictEqual((await post('/api/new', { cwd: path.join(HOME, 'no-such') })).status, 400);
  const n = await post('/api/new', { cwd: WORK }); assert.strictEqual(n.status, 200); B = n.json.sessionId;
  assert.ok((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === B && x.notStarted));

  const roles = await post('/api/roles', { sessionId: B }); assert.ok(roles.json.roles.some((r) => r.name === 'reviewer'), roles.text);
  assert.deepStrictEqual((await post('/api/roles', { cwd: path.join(HOME, 'no-such') })).json.roles, []);
  assert.strictEqual((await post('/api/role', { sessionId: B, agent: 'reviewer' })).status, 200);
  assert.strictEqual((await post('/api/role', { sessionId: B, agent: 'nobody-by-that-name' })).status, 400);
  assert.strictEqual((await post('/api/role', { sessionId: B, agent: '' })).status, 200);

  // "!" commands: run here, and sent to the conversation at once as a message of their own (asked 2026-12-02) - in a
  // conversation of their own here (SH), so B's first message below is its first
  assert.strictEqual((await post('/api/shell', { sessionId: uuid(99), command: 'ls' })).status, 404);
  assert.strictEqual((await post('/api/shell', { sessionId: T1, command: 'ls' })).status, 404, 'not for a terminal session');
  assert.strictEqual((await post('/api/shell', { sessionId: B, command: '   ' })).status, 400);
  assert.strictEqual((await post('/api/shell', { sessionId: B, command: 'x'.repeat(8001) })).status, 400);
  {
    const SH = (await post('/api/new', { cwd: WORK })).json.sessionId;
    const n0 = procs.length, send0 = channels.send, told = [], emit0 = channels._emit;
    channels._emit = function (c, e) { if (c.sessionId === SH) told.push(e.type + (e.type === 'shell' ? ':' + e.notes.length + (e.took ? ':took' + e.took.join('/') : '') : '')); return emit0.call(this, c, e); };
    // (typed while it ran: in the box just before what it printed is sent)
    channels.send = function (...a) { if (a[0] === SH && !this.get(SH).draft) this.setDraft(SH, '指令跑的時候打的字'); return send0.apply(this, a); };
    let sh1; try { sh1 = await post('/api/shell', { sessionId: SH, command: 'echo hello' }); } finally { channels.send = send0; } assert.strictEqual(sh1.json.ran, true); assert.strictEqual(sh1.json.stdout, 'out of echo hello\n');
    channels._emit = emit0;
    assert.strictEqual(sh1.json.sent, true, 'sent at once');
    // every page told: your message, then which cards it took (no "kept" first - two cards); a page that did not send it
    // takes them off by that too (review 2026-12-02: another tab drew them twice)
    const shells = told.filter((x) => x.startsWith('shell'));
    assert.deepStrictEqual(shells, ['shell:0:took' + sh1.json.id], told.join(','));
    assert.ok(told.indexOf('user') >= 0 && told.indexOf('user') < told.indexOf(shells[0]), 'the message first: ' + told.join(','));
    assert.strictEqual(channels.get(SH).title || '', '', 'only a command run: no title yet (its first words will be one), not 「（圖片）」');
    assert.strictEqual(channels.get(SH).draft, '指令跑的時候打的字', 'what you typed while it ran stays your draft');
    assert.strictEqual(procs.length, n0 + 1, 'the conversation started for it');
    const p1 = procs[procs.length - 1], users = () => p1.p.stdin.written.filter((x) => x && x.type === 'user').map((x) => x.message.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
    assert.strictEqual(users().length, 1);
    assert.ok(users()[0].startsWith('<bash-input>echo hello</bash-input>\n<bash-stdout>out of echo hello'), 'a message of its own: the command and what it printed - ' + users()[0].slice(0, 80));
    const sh3 = await post('/api/shell', { sessionId: SH, command: 'boom' }); assert.strictEqual(sh3.status, 200); assert.strictEqual(sh3.json.ran, false);
    assert.strictEqual(sh3.json.sent, true, 'one that failed too: what it said is what Claude is to know');
    assert.ok(users()[1].startsWith('<bash-input>boom</bash-input>'), users()[1]);
    assert.strictEqual((await post('/api/shell/drop', { sessionId: SH })).json.ok, false, 'nothing kept: all of it went');
    // the conversation could not be started: kept, and it goes with your next message (as before)
    const S2 = (await post('/api/new', { cwd: WORK })).json.sessionId, start = channels._start;
    channels._start = () => { throw new Error('no claude'); };
    let sh4; try { sh4 = await post('/api/shell', { sessionId: S2, command: 'echo later' }); } finally { channels._start = start; }
    assert.deepStrictEqual([sh4.json.ran, sh4.json.sent, channels.get(S2).shellNotes.length], [true, false, 1]);
    // a message that could not be sent either: what was kept stays kept (not let go, not marked as gone with it)
    { const told2 = []; channels._start = () => { throw new Error('no claude'); }; channels._emit = function (c, e) { if (c.sessionId === S2 && e.type === 'shell') told2.push(e.notes.length); return emit0.call(this, c, e); };
      let bad; try { bad = await post('/api/send', { sessionId: S2, text: '送不出去' }); } finally { channels._start = start; channels._emit = emit0; }
      assert.notStrictEqual(bad.status, 200, bad.text);
      assert.deepStrictEqual([channels.get(S2).shellNotes.length, told2], [1, []], 'still kept, and no page told it went'); }
    assert.strictEqual((await post('/api/send', { sessionId: S2, text: '然後呢' })).status, 200);
    const p2 = procs[procs.length - 1], t2 = p2.p.stdin.written.find((x) => x && x.type === 'user').message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    assert.ok(t2.startsWith('<bash-input>echo later</bash-input>') && t2.endsWith('然後呢'), t2.slice(0, 80));
    // one kept from before, then another "!" that goes: both in that message, and the page is told which kept ones went with
    // it (their cards go - review 2026-12-02: one kept before was drawn twice)
    const S3 = (await post('/api/new', { cwd: WORK })).json.sessionId;
    channels._start = () => { throw new Error('no claude'); };
    let k1; try { k1 = await post('/api/shell', { sessionId: S3, command: 'echo kept' }); } finally { channels._start = start; }
    const told3 = []; channels._emit = function (c, e) { if (c.sessionId === S3 && e.type === 'shell') told3.push(e.took || null); return emit0.call(this, c, e); };
    let k2; try { k2 = await post('/api/shell', { sessionId: S3, command: 'echo now' }); } finally { channels._emit = emit0; }
    assert.deepStrictEqual(told3, [[k1.json.id, k2.json.id]], 'every page told which cards went: the kept one and this one');
    assert.deepStrictEqual([k1.json.sent, k2.json.sent, k2.json.took, channels.get(S3).shellNotes.length], [false, true, [k1.json.id], 0]);
    const p3 = procs[procs.length - 1], t3 = p3.p.stdin.written.find((x) => x && x.type === 'user').message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    assert.ok(/^<bash-input>echo kept<\/bash-input>[\s\S]*<bash-input>echo now<\/bash-input>/.test(t3), t3.slice(0, 120));
    assert.deepStrictEqual(t3.match(/<bash-input>[^<]*<\/bash-input>/g), ['<bash-input>echo kept</bash-input>', '<bash-input>echo now</bash-input>'], 'each once (send() puts kept ones in front only for { yours }, not given here)');
    await post('/api/close', { sessionId: SH }); await post('/api/close', { sessionId: S2 }); await post('/api/close', { sessionId: S3 });
  }
  assert.strictEqual((await post('/api/unsent', { sessionId: B, id: 'no-such', action: 'resend' })).status, 409, 'nothing of that id waits to be sent again');

  assert.strictEqual((await post('/api/send', { sessionId: B, text: '   ' })).status, 400);
  assert.strictEqual((await post('/api/send', { sessionId: uuid(99), text: 'hi' })).status, 409);
  assert.strictEqual((await post('/api/send', { sessionId: B, text: 'x', images: new Array(9).fill({ mime: 'image/png', data: PNG }) })).status, 400);
  assert.strictEqual((await post('/api/send', { sessionId: B, text: 'x', images: [{ mime: 'image/tiff', data: PNG }] })).status, 400);
  const before = procs.length;
  const sent = await post('/api/send', { sessionId: B, text: '第一句［圖1］', images: [{ mime: 'image/png', data: PNG, tag: 1 }] });
  assert.strictEqual(sent.status, 200, sent.text); assert.strictEqual(procs.length, before + 1);
  const proc = procs[procs.length - 1];
  const first = proc.p.stdin.written.find((x) => x && x.type === 'user');
  const texts = first.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  assert.ok(!texts.includes('<bash-input>'), 'nothing run waits in front of it: what is run goes at once - ' + texts.slice(0, 80));
  assert.ok(first.message.content.some((b) => b.type === 'image'));
  assert.strictEqual((await post('/api/shell/drop', { sessionId: B })).json.ok, false, 'nothing kept after it went');
  { const c = channels.get(B); c.lastSeenAt = 1000; c.lastResultAt = 2000; channels.send(B, '（看板自動送出）額度回來了'); assert.strictEqual(channels.unread(c), true, 'what the board sends by itself is not you reading');
    assert.strictEqual((await post('/api/send', { sessionId: B, text: '我送的' })).status, 200); assert.strictEqual(channels.unread(c), false, 'you wrote in it'); }

  const stream = await ask('/api/stream?sid=' + B + '&t=' + TOKEN, { headers: { 'x-board-token': '' }, firstChunk: true });
  assert.strictEqual(stream.status, 200); assert.match(stream.headers['content-type'], /event-stream/); assert.match(stream.text, /"type":"state"/);
  assert.strictEqual((await ask('/api/stream?sid=' + B + '&t=' + 'cd'.repeat(24), { headers: { 'x-board-token': TOKEN } })).status, 401, 'the stream takes the key from the address only');
  assert.strictEqual((await get('/api/stream?sid=' + uuid(99) + '&t=' + TOKEN)).status, 404);

  // Claude asks to run something: the answer goes back to its process
  proc.p.out({ type: 'system', subtype: 'init', session_id: B, permissionMode: 'default', model: 'claude-opus-5-5' });
  proc.p.out({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === B).status, 'waiting');
  assert.strictEqual((await post('/api/permission', { sessionId: B, requestId: 'no-such', allow: true })).status, 404);
  assert.strictEqual((await post('/api/permission', { sessionId: B, requestId: 'req-1', allow: true })).status, 200);
  assert.ok(proc.p.stdin.written.some((x) => x && x.type === 'control_response' && x.response.request_id === 'req-1' && x.response.response.behavior === 'allow'));

  // model and effort: not while it works; from its next message once it is done
  assert.deepStrictEqual([(await post('/api/model', { sessionId: B, model: 'opus' })).status, (await post('/api/model', { sessionId: B, model: 'opus' })).json.error], [409, '它這一輪還在跑，等它做完或先停止再換']);
  assert.strictEqual((await post('/api/model', { sessionId: B, model: 'gpt' })).status, 400);
  assert.strictEqual((await post('/api/model', { sessionId: B, effort: 'extreme' })).status, 400);
  assert.strictEqual((await post('/api/model', { sessionId: uuid(99), model: 'opus' })).status, 404);
  // the permission mode of one conversation (asked 2026-12-29; what it does: tests/mode-switch.test.js)
  assert.strictEqual((await post('/api/mode', { sessionId: uuid(99), bypass: true })).status, 404);
  assert.strictEqual((await post('/api/mode', { sessionId: B, bypass: 'yes' })).status, 400);
  assert.strictEqual((await post('/api/seen', { sessionId: B })).json.ok, true);
  assert.strictEqual((await post('/api/notices/seen-session', { sessionId: B })).json.ok, true);

  assert.strictEqual((await get('/api/commands?sid=' + uuid(99))).status, 404);
  assert.strictEqual((await post('/api/to-terminal', { sessionId: B })).status, 409, 'not while it is working');
  { const bg = channels.get(B), st = bg.state; bg.state = 'idle'; bg.tasks.set('t1', {}); const r = await post('/api/to-terminal', { sessionId: B }); assert.deepStrictEqual([r.status, /背景工作/.test(r.json.error)], [409, true], 'nor while something it started runs'); bg.tasks.delete('t1'); bg.state = st; }
  const blocked = await post('/api/shutdown'); assert.strictEqual(blocked.status, 409); assert.ok(blocked.json.active.length >= 1, 'the board is not stopped under a working conversation');
  { const shown = new Map((await get('/api/sessions')).json.sessions.map((x) => [x.sessionId, x.title])); for (const x of blocked.json.active) assert.strictEqual(x.title, shown.get(x.sessionId), 'told by the name the board shows'); }
  assert.ok(!did.includes('exit 0'));

  assert.strictEqual((await post('/api/stop', { sessionId: B })).json.ok, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual((await post('/api/close-empty', { sessionId: B })).json.ok, false, 'it has been used: not thrown away as empty');

  // a copy of a conversation that has something in it; not of one that has nothing
  // off unless switched on in the settings
  assert.strictEqual((await get('/api/sessions')).json.features.fork, false);
  assert.strictEqual((await post('/api/fork', { sessionId: T1 })).status, 403);
  assert.strictEqual((await post('/api/config', { showFork: true })).status, 200);
  assert.deepStrictEqual([(await get('/api/sessions')).json.features.fork, (await get('/api/config')).json.showFork], [true, true]);
  assert.strictEqual((await post('/api/fork', { sessionId: uuid(99) })).status, 404);
  assert.strictEqual((await post('/api/fork', { sessionId: B })).status, 400);
  const fk = await post('/api/fork', { sessionId: T1 }); assert.strictEqual(fk.status, 200);
  assert.strictEqual(channels.get(fk.json.sessionId).forkOf, T1);
  // the copy keeps its title for good: words in the box, not sent yet, are not made part of it (review 2026-12-31)
  { const src = channels.create(WORK); src.draft = '還沒送出的秘密'; transcript(src.sessionId, WORK, Date.now());
    const f2 = await post('/api/fork', { sessionId: src.sessionId }); assert.strictEqual(f2.status, 200, f2.text);
    const t = channels.get(f2.json.sessionId).title; assert.ok(/^分身：/.test(t) && !/秘密/.test(t), t);
    channels.remove(f2.json.sessionId); channels.remove(src.sessionId); }
  assert.strictEqual((await post('/api/close', { sessionId: fk.json.sessionId })).json.ok, true);
  assert.strictEqual((await post('/api/close', { sessionId: fk.json.sessionId })).json.ok, false);

  // a message edited and sent again: carried on from the reply before it, in the same conversation (as /rewind in a terminal)
  const RW = (await post('/api/new', { cwd: WORK })).json.sessionId;
  {
    const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)), ts = new Date().toISOString();
    fs.writeFileSync(path.join(dir, RW + '.jsonl'), [
      line({ type: 'user', uuid: uuid(81), parentUuid: null, sessionId: RW, cwd: WORK, timestamp: ts, message: { role: 'user', content: '第一句' } }),
      line({ type: 'assistant', uuid: uuid(82), parentUuid: uuid(81), sessionId: RW, cwd: WORK, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } }),
      line({ type: 'user', uuid: uuid(83), parentUuid: uuid(82), sessionId: RW, cwd: WORK, timestamp: ts, message: { role: 'user', content: '第二句' } }),
    ].join('\n') + '\n');
  }
  assert.strictEqual((await post('/api/rewind', { sessionId: T1, at: uuid(83), text: 'x' })).status, 400, 'a terminal session: not the board\'s to carry on');
  assert.strictEqual((await post('/api/rewind', { sessionId: RW, at: uuid(83), text: '  ' })).status, 400, 'nothing to send');
  assert.strictEqual((await post('/api/rewind', { sessionId: RW, at: uuid(99), text: 'x' })).status, 400, 'not in its transcript');
  assert.strictEqual((await post('/api/rewind', { sessionId: RW, at: uuid(82), text: 'x' })).status, 400, 'a reply is not yours to edit');
  const procsAt = procs.length;
  const cut0 = (await get('/api/messages?sid=' + RW)).json.cut;
  assert.strictEqual(cut0, (await get('/api/messages?sid=' + RW + '&before=100')).json.cut, 'the same cut for every page while nothing is gone back from');
  const rw = await post('/api/rewind', { sessionId: RW, at: uuid(83), text: '改過的第二句' });
  assert.strictEqual(rw.status, 200); assert.deepStrictEqual([rw.json.fromStart, rw.json.inPlace, rw.json.sessionId, rw.json.waitsRevert], [undefined, true, RW, undefined], 'the same conversation (Claude: done, nothing to wait for)');
  // pages read before it no longer fit: another cut, the page lets them go (review 2026-12-08)
  assert.ok(/^[0-9a-f]{16}$/.test(cut0) && (await get('/api/messages?sid=' + RW)).json.cut !== cut0, 'gone back from: another cut');
  const rwc = channels.get(RW), rwFile = path.join(CLAUDE, 'projects', S.encodeCwd(WORK), RW + '.jsonl');
  {
    const lines = fs.readFileSync(rwFile, 'utf8').split('\n'), after = Buffer.byteLength(lines.slice(0, 2).join('\n') + '\n');
    assert.deepStrictEqual([rwc.rewindAt, rwc.rewinds], [uuid(82), [[after, fs.statSync(rwFile).size]]], 'from the reply before it; what came after it kept as the way gone back from');
    assert.strictEqual(rwc.resumeAt, undefined, 'not the field a copy starts from');
  }
  const rwArgs = procs.slice(procsAt).map((x) => x.args).find((a) => a.includes('--resume-session-at'));
  assert.ok(rwArgs, 'started from that entry');
  assert.deepStrictEqual(rwArgs.slice(rwArgs.indexOf('--resume'), rwArgs.indexOf('--resume') + 4), ['--resume', RW, '--resume-session-at', uuid(82)]);
  assert.ok(!rwArgs.includes('--fork-session'), 'not a copy under another id');
  const rwSent = procs[procs.length - 1].p.stdin.written.find((w) => w && w.type === 'user');
  assert.ok(rwSent && JSON.stringify(rwSent).includes('改過的第二句'), 'the new words sent');
  // what Claude Code writes next is a branch of the same transcript: the page reads the way it is on now
  fs.appendFileSync(rwFile, [
    line({ type: 'user', uuid: uuid(84), parentUuid: uuid(82), sessionId: RW, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: '改過的第二句' } }),
    line({ type: 'assistant', uuid: uuid(85), parentUuid: uuid(84), sessionId: RW, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '收到改過的' }] } }),
  ].join('\n') + '\n');
  assert.deepStrictEqual((await get('/api/messages?sid=' + RW)).json.items.map((x) => x.text), ['第一句', '好', '改過的第二句', '收到改過的'], 'not the words gone back from');
  // its first reply came: started again later, it is resumed from its end, not from that entry again
  procs[procs.length - 1].p.stdout.emit('data', JSON.stringify({ type: 'assistant', session_id: RW, message: { content: [{ type: 'text', text: '收到改過的' }] } }) + '\n');
  assert.deepStrictEqual([rwc.rewindAt, rwc.rewindTo], [undefined, undefined]);
  assert.deepStrictEqual(rwc.rewinds.length, 1, 'the range stays: the page still leaves that part out');
  // one with pictures: the ones kept go along, at their marks; not all there: nothing is stopped or closed
  {
    const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)), ts = new Date().toISOString(), RP = (await post('/api/new', { cwd: WORK })).json.sessionId, img = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
    fs.writeFileSync(path.join(dir, RP + '.jsonl'), [
      line({ type: 'user', uuid: uuid(81), parentUuid: null, sessionId: RP, cwd: WORK, timestamp: ts, message: { role: 'user', content: '第一句' } }),
      line({ type: 'assistant', uuid: uuid(82), parentUuid: uuid(81), sessionId: RP, cwd: WORK, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } }),
      line({ type: 'user', uuid: uuid(83), parentUuid: uuid(82), sessionId: RP, cwd: WORK, timestamp: ts, message: { role: 'user', content: [img('AAAA'), { type: 'text', text: '看［圖1］' }, img('BBBB'), { type: 'text', text: ' 跟［圖2］' }, img('CCCC'), { type: 'text', text: ' 這個' }] } }),
    ].join('\n') + '\n');
    assert.strictEqual((await get('/api/sessions')).json.features.editPics, true);
    assert.deepStrictEqual([(await post('/api/rewind', { sessionId: RP, at: uuid(83), text: 'x', pics: [1] })).status, !!channels.get(RP)], [400, true], 'a block that is no picture');
    assert.strictEqual((await post('/api/rewind', { sessionId: RP, at: uuid(83), text: ' ', pics: [] })).status, 400);
    { const many = await post('/api/rewind', { sessionId: RP, at: uuid(83), text: 'x', pics: [0, 1, 2, 3, 4, 5, 6, 7, 8] }); assert.deepStrictEqual([many.status, /最多 8 張/.test(many.json.error), !!channels.get(RP)], [400, true, true], 'more than can go along: said, none dropped silently'); }
    const rp = await post('/api/rewind', { sessionId: RP, at: uuid(83), text: '改看［圖2］', pics: [0, 4] }); assert.strictEqual(rp.status, 200, rp.text);
    const sent = procs[procs.length - 1].p.stdin.written.filter((w) => w && w.type === 'user').pop().message.content;
    assert.deepStrictEqual(sent.map((b) => (b.type === 'image' ? b.source.data : b.text)), ['AAAA', '改看［圖2］', 'CCCC']);
    { const it = require('../lib/history').readHistory(path.join(dir, RP + '.jsonl'), {}).items.find((x) => x.id === uuid(83)); assert.deepStrictEqual([it.imgAt, it.imgTag], [[0, 2, 4], [0, 1, 2]], 'which mark each picture has: the first was dragged in, it has none'); }
    await post('/api/stop', { sessionId: rp.json.sessionId }); await post('/api/close', { sessionId: rp.json.sessionId });
  }
  // the first message edited: a conversation that starts afresh (nothing to carry on from)
  const rw2 = await post('/api/rewind', { sessionId: rw.json.sessionId, at: uuid(81), text: '重新開始' });
  assert.strictEqual(rw2.status, 200); assert.strictEqual(rw2.json.fromStart, true);
  assert.strictEqual(channels.get(rw2.json.sessionId).forkOf, undefined);
  await post('/api/stop', { sessionId: rw2.json.sessionId }); await post('/api/close', { sessionId: rw2.json.sessionId });

  // what goes with it, and what does not: a conversation that is working (its process ends before the new one starts),
  // with a name you gave it, notes of "!" not yet sent, and a title
  {
    const cfg = require('../lib/config');
    const R3 = (await post('/api/new', { cwd: WORK })).json.sessionId;
    const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK));
    fs.copyFileSync(path.join(dir, RW + '.jsonl'), path.join(dir, R3 + '.jsonl'));
    await post('/api/send', { sessionId: R3, text: '在跑' });
    const c3 = channels.get(R3);
    c3.title = '舊的標題'; c3.shellNotes = [{ id: 1, command: 'echo shell-note-1', stdout: 'shell-note-1', stderr: '', code: 0, at: Date.now() }]; c3.shellSeq = 1;
    cfg.setValue('customTitles', Object.assign({}, cfg.value('customTitles', {}), { [R3]: '我取的名字' }));
    const oldProc = c3.proc; assert.ok(oldProc, 'it has a process');
    const order = []; oldProc.once('exit', () => order.push('old ended'));
    const at = procs.length;
    const r3 = await post('/api/rewind', { sessionId: R3, at: uuid(83), text: '改過' });
    assert.strictEqual(r3.status, 200, JSON.stringify(r3.json));
    order.push('new started:' + (procs.length > at));
    assert.deepStrictEqual(order, ['old ended', 'new started:true'], 'the old process ended before the answer (and the new one started)');
    const n3 = channels.get(r3.json.sessionId);
    assert.strictEqual(n3, c3, 'carried on in place: the same conversation');
    assert.strictEqual(n3.title, '舊的標題', 'its title stays');
    assert.strictEqual(cfg.value('customTitles', {})[n3.sessionId], '我取的名字', 'the name you gave it stays');
    const said3 = procs.slice(at).map((x) => JSON.stringify(x.p.stdin.written)).join('\n');
    assert.ok(said3.includes('echo shell-note-1') && said3.includes('改過'), 'the "!" notes not yet sent go in front of the new words');
    // started afresh (the first message edited): not the old title; the name you gave it still goes with it
    fs.copyFileSync(path.join(dir, RW + '.jsonl'), path.join(dir, n3.sessionId + '.jsonl'));
    const r4 = await post('/api/rewind', { sessionId: n3.sessionId, at: uuid(81), text: '從頭' });
    assert.strictEqual(r4.status, 200);
    assert.notStrictEqual(channels.get(r4.json.sessionId).title, '舊的標題', 'started afresh: the title comes from the new words');
    assert.strictEqual(cfg.value('customTitles', {})[r4.json.sessionId], '我取的名字');
    // the new words cannot be sent: nothing changed - not where it carries on from, not what the page leaves out
    fs.copyFileSync(path.join(dir, RW + '.jsonl'), path.join(dir, r4.json.sessionId + '.jsonl'));
    const realSend = channels.send;
    channels.send = (sid, text) => (channels.get(sid) && channels.get(sid).rewindAt ? { ok: false, error: '送不出去（測試）' } : realSend.call(channels, sid, text));
    const before5 = channels.list().length;
    const r5 = await post('/api/rewind', { sessionId: r4.json.sessionId, at: uuid(83), text: 'x' });
    channels.send = realSend;
    assert.deepStrictEqual([r5.status, /對話已停下，沒有重來/.test(r5.json.error)], [500, true]);
    assert.deepStrictEqual([channels.get(r4.json.sessionId).rewindAt, channels.get(r4.json.sessionId).rewinds], [undefined, undefined], 'put back as it was');
    assert.strictEqual(channels.list().length, before5, 'no new conversation left behind');
    assert.ok(channels.get(r4.json.sessionId), 'the old one is still there');
    const leftNames = Object.keys(cfg.value('customTitles', {})).filter((k) => !channels.get(k) && cfg.value('customTitles', {})[k] === '我取的名字' && k !== R3 && k !== n3.sessionId);
    assert.deepStrictEqual(leftNames, [], 'the name written for the new one is gone');
    // pressed twice: the second waits its turn rather than carrying the same one on again
    await post('/api/send', { sessionId: r4.json.sessionId, text: '又在跑' });
    const p6 = channels.get(r4.json.sessionId).proc; const realKill = p6.kill; p6.kill = () => { setTimeout(() => p6.emit('exit', null), 200); };
    const [a6, b6] = await Promise.all([post('/api/rewind', { sessionId: r4.json.sessionId, at: uuid(83), text: '一' }), post('/api/rewind', { sessionId: r4.json.sessionId, at: uuid(83), text: '二' })]);
    p6.kill = realKill;
    assert.deepStrictEqual([a6.status, b6.status].sort(), [200, 409]);
    for (const x of [a6, b6]) if (x.status === 200) { await post('/api/stop', { sessionId: x.json.sessionId }); await post('/api/close', { sessionId: x.json.sessionId }); }
    cfg.setValue('customTitles', Object.fromEntries(Object.entries(cfg.value('customTitles', {})).filter(([, v]) => v !== '我取的名字')));
  }

  const e = await post('/api/new', { cwd: WORK });
  assert.strictEqual((await post('/api/close-empty', { sessionId: e.json.sessionId })).json.ok, true);

  // words typed and not sent: kept by the board - not thrown away as empty, listed with them, and back when cleared
  const dft = (await post('/api/new', { cwd: WORK })).json.sessionId;
  assert.strictEqual((await post('/api/draft', { sessionId: dft, text: '幫我看一下這個錯誤' })).json.ok, true);
  assert.strictEqual((await post('/api/close-empty', { sessionId: dft })).json.ok, false, 'a draft of yours: not closed');
  const listed = ((await get('/api/sessions')).json.sessions || []).find((x) => x.sessionId === dft);
  assert.ok(listed && !listed.notStarted && listed.draft === '幫我看一下這個錯誤' && /^草稿：幫我看一下/.test(listed.title), 'listed, with its draft: ' + JSON.stringify(listed));
  assert.strictEqual(channels.get(dft).draft, '幫我看一下這個錯誤', 'kept where the board keeps its conversations');
  assert.strictEqual((await post('/api/draft', { sessionId: dft, text: '   ' })).json.ok, true);
  assert.strictEqual((await post('/api/close-empty', { sessionId: dft })).json.ok, true, 'emptied: closed as before');
  // sent: what was in the box is a message now, not a draft to keep
  const sentId = (await post('/api/new', { cwd: WORK })).json.sessionId;
  await post('/api/draft', { sessionId: sentId, text: '要送的話' });
  assert.strictEqual((await post('/api/send', { sessionId: sentId, text: '要送的話' })).json.ok, true);
  assert.strictEqual(channels.get(sentId).draft, '', 'the draft goes once it is sent');
  assert.ok(!((await get('/api/sessions')).json.sessions || []).find((x) => x.sessionId === sentId).draft, 'and the list no longer shows one');
  assert.strictEqual((await post('/api/draft', { sessionId: dft, text: 'x' })).status, 404, 'a conversation no longer there');
  assert.strictEqual((await post('/api/draft', { sessionId: e.json.sessionId })).status, 400, 'no text');
  // put aside with Ctrl+S: one place, kept with the conversation; it is not empty because of it, and sending leaves it
  const st = (await post('/api/new', { cwd: WORK })).json.sessionId, of = async () => ((await get('/api/sessions')).json.sessions || []).find((x) => x.sessionId === st);
  assert.strictEqual((await post('/api/stash', { sessionId: st, text: '先放著的話' })).json.ok, true);
  assert.deepStrictEqual([(await of()).stash, (await of()).title, (await of()).notStarted], ['先放著的話', '暫存：先放著的話', undefined]);
  assert.strictEqual((await post('/api/close-empty', { sessionId: st })).json.ok, false, 'words put aside: not closed');
  await post('/api/stash', { sessionId: st, text: '換一段' }); assert.strictEqual(channels.get(st).stash, '換一段', 'one place');
  await post('/api/draft', { sessionId: st, text: '要送的' }); assert.strictEqual((await post('/api/send', { sessionId: st, text: '要送的' })).json.ok, true);
  assert.deepStrictEqual([channels.get(st).draft, channels.get(st).stash], ['', '換一段'], 'sending takes the draft, not what is put aside');
  assert.strictEqual((await post('/api/stash', { sessionId: st, text: '  ' })).json.ok, true); assert.strictEqual((await of()).stash, undefined);
  assert.strictEqual((await post('/api/stash', { sessionId: 'nope', text: 'x' })).status, 404); assert.strictEqual((await post('/api/stash', { sessionId: st })).status, 400);
  await post('/api/close', { sessionId: st });
  // a terminal has no place for what is not sent: said, not lost
  const tt = (await post('/api/new', { cwd: WORK })).json.sessionId; await post('/api/stash', { sessionId: tt, text: '先放著' });
  const mv = await post('/api/to-terminal', { sessionId: tt }); assert.deepStrictEqual([mv.status, /暫存.*拿不回來/.test(mv.json.error), channels.get(tt).stash], [409, true, '先放著']);
  assert.match((await post('/api/stash', { sessionId: tt, text: 'x'.repeat(160000) })).json.error, /太長/); await post('/api/close', { sessionId: tt });
  // pictures or files only, not sent: the page has them, the board keeps the conversation for them
  const hd = (await post('/api/new', { cwd: WORK })).json.sessionId, hel = async () => ((await get('/api/sessions')).json.sessions || []).find((x) => x.sessionId === hd);
  assert.strictEqual((await post('/api/held', { sessionId: hd, page: 'pageA', n: 2 })).json.ok, true);
  assert.deepStrictEqual([(await hel()).held, (await hel()).title, (await hel()).notStarted], [2, '還沒送出：2 個附件', undefined]);
  assert.strictEqual((await post('/api/close-empty', { sessionId: hd })).json.ok, false, 'not closed under them');
  await post('/api/held', { sessionId: hd, page: 'pageB', n: 0 }); assert.strictEqual((await post('/api/close-empty', { sessionId: hd })).json.ok, false, 'another page has none: this one\'s stay');
  assert.strictEqual((await post('/api/held', { sessionId: hd, page: '', n: 0 })).json.ok, false);
  assert.match((await post('/api/to-terminal', { sessionId: hd })).json.error, /還沒送出的附件/);
  channels.get(hd).held.pageA.at -= 10 * 60000; assert.deepStrictEqual([channels.held(channels.get(hd)), channels.held(channels.get(hd), 180000)], [2, 0], 'a page that went without a word');
  await post('/api/held', { sessionId: hd, page: 'pageA', n: 'x' }); assert.strictEqual((await post('/api/close-empty', { sessionId: hd })).json.ok, true, 'none any more: closed');
  assert.strictEqual((await post('/api/held', { sessionId: hd, page: 'pageA', n: 1 })).json.ok, false, 'a conversation no longer there');
});

test('files: preview, open, show - and what is refused', WIN_ONLY, async () => {
  const note = path.join(WORK, 'note.md');
  const chk = await post('/api/files/check', { sessionId: T1, paths: ['note.md', 'missing.txt', note, '\\\\host\\share\\x.txt'] });
  assert.strictEqual(chk.json.files[0].abs, note); assert.strictEqual(chk.json.files[1], null); assert.strictEqual(chk.json.files[2].kind, 'text'); assert.strictEqual(chk.json.files[3], null);

  const f = await get('/api/file?path=' + enc(note)); assert.strictEqual(f.status, 200); assert.strictEqual(f.text, '# hi\n'); assert.strictEqual(f.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual((await get('/api/file?path=' + enc(path.join(WORK, 'nope.md')))).status, 404);
  { const kept = path.join(require('os').homedir(), '.claude', 'session-board', 'azure-speech.json'); fs.writeFileSync(kept, '{"key":"k"}'); for (const u of ['/api/file?path=', '/api/file/download?path=']) for (const f of [kept, path.join(path.dirname(kept), 'x', '..', 'azure-speech.json')]) { const r = await get(u + enc(f)); assert.strictEqual(r.status, 403, u); assert.ok(!r.text.includes('"k"')); }
    const office = path.join(path.dirname(kept), 'x.docx'); fs.writeFileSync(office, 'x'); assert.strictEqual((await get('/api/file/pdf?path=' + enc(office))).status, 403); assert.strictEqual((await post('/api/file/ticket', { path: office })).status, 403); fs.rmSync(office); fs.rmSync(kept); }   // (which files: board-kept.test.js)
  assert.strictEqual((await get('/api/file?path=' + enc('\\\\host\\share\\x.txt'))).status, 404);
  assert.strictEqual((await get('/api/file?path=' + enc(path.join(WORK, 'a.docx')))).status, 415);

  const n = did.length;
  const pdf = await get('/api/file/pdf?path=' + enc(path.join(WORK, 'a.docx'))); assert.strictEqual(pdf.status, 200); assert.strictEqual(pdf.headers['content-type'], 'application/pdf'); assert.match(pdf.text, /^%PDF/);
  assert.strictEqual((await get('/api/file/pdf?path=' + enc(note))).status, 404);
  // the preview's own address for a PDF: ends in the file's name, works without the token header, only for its file
  const tk = await post('/api/file/ticket', { path: path.join(WORK, 'a.docx') });
  assert.ok(/^\/api\/view\/[0-9a-f]{36}\/a\.pdf$/.test(tk.json.url), tk.json.url);
  const v = await ask(tk.json.url, { headers: { 'x-board-token': '' } });
  assert.deepStrictEqual([v.status, v.headers['content-type'], /^inline; .*filename\*=UTF-8''a\.pdf$/.test(v.headers['content-disposition'])], [200, 'application/pdf', true]);
  assert.match(v.text, /^%PDF/);
  assert.strictEqual((await ask('/api/view/' + 'f'.repeat(36) + '/a.pdf', { headers: { 'x-board-token': '' } })).status, 404, 'a ticket never given');
  assert.strictEqual((await post('/api/file/ticket', { path: note })).status, 404, 'only PDF, Office and web page files');
  assert.deepStrictEqual(since(n), ['convertOffice']);

  // a web page: served as a page with what sits beside it, shut in; nothing hidden, nothing above its folder, nothing
  // that is not part of a page
  const site = path.join(WORK, 'site'); fs.mkdirSync(path.join(site, 'img'), { recursive: true });
  fs.writeFileSync(path.join(site, 'page.html'), '<img src="img/a.png">'); fs.writeFileSync(path.join(site, 'img', 'a.png'), 'PNG');
  fs.writeFileSync(path.join(site, '.env'), 'SECRET=1'); fs.writeFileSync(path.join(site, 'run.exe'), 'MZ');
  const pt = await post('/api/file/ticket', { path: path.join(site, 'page.html') });
  assert.ok(/^\/api\/view\/[0-9a-f]{36}\/page\.html$/.test(pt.json.url), pt.json.url);
  const pbase = pt.json.url.replace(/[^/]+$/, ''), noKey = { headers: { 'x-board-token': '' } };
  const pg = await ask(pt.json.url, noKey);
  assert.deepStrictEqual([pg.status, pg.headers['content-type'], /^sandbox allow-scripts/.test(pg.headers['content-security-policy']), /connect-src 'none'/.test(pg.headers['content-security-policy'])], [200, 'text/html; charset=utf-8', true, true]);
  assert.deepStrictEqual([(await ask(pbase + 'img/a.png', noKey)).status, (await ask(pbase + 'img/a.png', noKey)).headers['content-type']], [200, 'image/png'], 'a picture beside it');
  fs.writeFileSync(path.join(site, 'data.json'), '{"secret":1}'); fs.writeFileSync(path.join(site, 'notes.md'), 'x');
  for (const bad of ['.env', 'run.exe', '..%2Fnote.md', '%2E%2E/note.md', 'img/../../note.md', 'nope.png',
    // nothing that reaches another host or drive, nor a short name standing for a hidden folder, nor data files
    '%5C%5Chost%5Cs%5Cx.png', '//host/s/x.png', 'img%5C..%5C..%5Cnote.md', 'C:%2FWindows%2Fwin.ini', 'img//a.png', 'GIT~1/a.png', 'data.json', 'notes.md'])
    assert.strictEqual((await ask(pbase + bad, noKey)).status, 404, bad);
  assert.match(pg.headers['content-security-policy'], /^sandbox allow-scripts allow-popups;/, 'what the page opens stays shut in');
  // a file with a second name (a hard link to something kept elsewhere) is not served from a page's folder
  const secret = path.join(WORK, 'secret.txt'); fs.writeFileSync(secret, 'SECRET=1');
  let linked = false; try { fs.linkSync(secret, path.join(site, 'img', 'b.png')); linked = true; } catch (e) {}
  if (linked) assert.strictEqual((await ask(pbase + 'img/b.png', noKey)).status, 404, 'a hard link');
  assert.strictEqual((await ask(pbase + 'img/a.png', noKey)).status, 200, 'a picture of its own still is');
  // ... but the page you opened is shown whatever names it has (an upload sent again is given a second one)
  let pageLinked = false; try { fs.linkSync(path.join(site, 'page.html'), path.join(WORK, 'page-second-name.html')); pageLinked = true; } catch (e) {}
  if (pageLinked) assert.strictEqual((await ask(pt.json.url, noKey)).status, 200, 'the page itself, with two names');
  // a PDF's address is for the file it was given for: another file put in its place since is not served under it
  const swapPdf = path.join(WORK, 'swap.pdf'); fs.writeFileSync(swapPdf, '%PDF-1.4 first');
  const sp = await post('/api/file/ticket', { path: swapPdf });
  assert.strictEqual((await ask(sp.json.url, noKey)).status, 200, 'the file it was given for');
  fs.rmSync(swapPdf); fs.writeFileSync(swapPdf, '%PDF-1.4 put in its place');
  assert.strictEqual((await ask(sp.json.url, noKey)).status, 404, 'another file under the same name');
  // a link under the folder (a junction here: needs no special right) is not followed, wherever it leads
  try { fs.symlinkSync(path.join(WORK), path.join(site, 'lnk'), 'junction'); } catch (e) {}
  if (fs.existsSync(path.join(site, 'lnk'))) {
    fs.writeFileSync(path.join(WORK, 'via.png'), 'PNG');
    assert.strictEqual((await ask(pbase + 'lnk/via.png', noKey)).status, 404, 'through a junction');
  }

  const m = did.length;
  assert.strictEqual((await post('/api/file/open', { path: note })).status, 200);
  assert.deepStrictEqual(since(m), ['spawn explorer.exe']);
  assert.strictEqual((await post('/api/file/open', { path: path.join(WORK, 'run.ps1') })).status, 400, 'a script is never opened with one press');
  assert.strictEqual((await post('/api/file/open', { path: path.join(WORK, 'old.doc') })).status, 400, 'nor an old-format Office file');
  assert.strictEqual((await post('/api/file/open', { path: path.join(WORK, 'nope.md') })).status, 404);
  assert.strictEqual((await post('/api/file/open', { path: '\\\\host\\share\\x.txt' })).status, 404);
  assert.strictEqual(did.length, m + 1, 'nothing else was started');

  const dl = await get('/api/file/download?path=' + enc(path.join(WORK, 'a.docx')));
  assert.deepStrictEqual([dl.status, dl.headers['content-type'], /attachment; filename="a\.docx"/.test(dl.headers['content-disposition']), dl.text], [200, 'application/octet-stream', true, 'not really']);
  fs.writeFileSync(path.join(WORK, '報告 1.md'), 'x');
  assert.ok(/filename\*=UTF-8''%E5%A0%B1%E5%91%8A%201\.md/.test((await get('/api/file/download?path=' + enc(path.join(WORK, '報告 1.md')))).headers['content-disposition']), 'a name that is not plain ASCII is kept');
  assert.strictEqual((await get('/api/file/download?path=' + enc('\\\\host\\share\\x.txt'))).status, 404, 'never a network path');
  assert.strictEqual((await get('/api/file/download?path=' + enc(path.join(WORK, 'nope.bin')))).status, 404);
  assert.strictEqual((await get('/api/file/download?path=' + enc(WORK))).status, 404, 'not a folder');
  const r = await post('/api/file/reveal', { path: note }); assert.strictEqual(r.json.front, true);
  assert.strictEqual((await post('/api/file/reveal', { path: '\\\\host\\share' })).status, 404);
  assert.strictEqual((await post('/api/file/reveal', { path: 'relative\\x' })).status, 404);
});

test('notices and hiding', async () => {
  const { Notices } = require('../lib/notices');
  const N = new Notices();
  N.open({ key: 'budget:2099-01:warn', kind: 'budget', title: 't', text: 'x' });
  const list = await get('/api/notices'); assert.strictEqual(list.status, 200);
  const mine = list.json.open.find((x) => x.key === 'budget:2099-01:warn'); assert.ok(mine, list.text);
  assert.strictEqual((await post('/api/notices/dismiss', { id: mine.id })).json.ok, true);
  assert.ok(!(await get('/api/notices')).json.open.some((x) => x.id === mine.id));
  assert.ok((await post('/api/notices/clear-closed')).json.removed >= 1);

  assert.strictEqual((await post('/api/hide', { sessionId: 'zz' })).status, 400);
  assert.strictEqual((await post('/api/hide', { sessionId: T2, hidden: true })).json.hidden, 1);
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).hidden, true);
  assert.strictEqual((await post('/api/hide', { clear: true })).json.hidden, 0);
  // the groups on the left: made, a conversation put in one, refused with the reason, and gone again (lib/groups.js; more in side-groups.test.js)
  assert.strictEqual((await post('/api/groups', { op: 'add', groups: [{ name: ' ' }] })).status, 400);
  { const made = await post('/api/groups', { op: 'add', groups: [{ name: '甲' }], sids: [T2] }); assert.strictEqual(made.status, 200); const gid = made.json.ids[0];
    const l = (await get('/api/sessions')).json, s = l.sessions.find((x) => x.sessionId === T2); assert.deepStrictEqual([l.groups, s.grp, s.grpOwn], [[{ id: gid, name: '甲', folders: [] }], gid, true]);
    assert.strictEqual((await post('/api/groups', { op: 'put', sids: [T2], to: 'none-such' })).status, 404);
    assert.deepStrictEqual((await post('/api/groups', { op: 'del', id: gid })).json, { ok: true, groups: [], ids: [] });
    assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).grp, undefined); }
  // pinned: on the list as such, and off again
  assert.strictEqual((await post('/api/pin', { sessionId: 'zz', pinned: true })).status, 400);
  assert.strictEqual((await post('/api/pin', { sessionId: T2 })).status, 400, 'neither said: not taken as off');
  assert.strictEqual((await post('/api/pin', { sessionId: 'abcdef01-0000-4000-8000-00000000abcd', pinned: true })).status, 404, 'no such session: not kept');
  assert.deepStrictEqual((await post('/api/pin', { sessionId: T2, pinned: true })).json, { ok: true, pinned: true, count: 1 });
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).pinned, true);
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: true })).json.count, 1, 'twice: once');
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: false })).json.count, 0);
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).pinned, undefined);
  // numbered by the page: an older number landing after a newer one is skipped (the newer choice stays); another page's is not
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: true, page: 'pg1', n: 2 })).json.pinned, true);
  assert.deepStrictEqual((await post('/api/pin', { sessionId: T2, pinned: false, page: 'pg1', n: 1 })).json, { ok: true, stale: true, pinned: true }, 'older, late: skipped');
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).pinned, true, 'the newer choice stays');
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: false, page: 'pg1', n: 2 })).json.stale, true, 'the same number again: skipped');
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: false, page: 'pg2', n: 1 })).json.count, 0, 'another page counts its own');
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: true, page: 'pg1', n: 3 })).json.count, 1, 'newer from the first page: taken');
  for (let i = 1; i <= 520; i++) await post('/api/pin', { sessionId: T2, pinned: true, page: 'many' + i, n: 1 });
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: false, page: 'pg1', n: 2 })).json.stale, true, 'after 520 other pages: the first page\'s number still kept (by time, not by count)');
  assert.strictEqual((await post('/api/pin', { sessionId: T2, pinned: false, page: 'bad page!', n: 1 })).json.count, 0, 'a number not of the right look: taken as an unnumbered pin');
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === T2).pinned, undefined);
});

test('a pin number kept a while, then let go: an old one after that is taken (the page cancelled it long before)', async () => {
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, pinKeepMs: 300 });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const pin = (body) => new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port: p2, path: '/api/pin', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json' } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }); q.end(JSON.stringify(body)); });
  const sid = 'abcdef01-0000-4000-8000-0000000000ee';
  try {
    assert.strictEqual((await pin({ sessionId: sid, pinned: false, page: 'kp', n: 5 })).ok, true);
    assert.strictEqual((await pin({ sessionId: sid, pinned: false, page: 'kp', n: 4 })).stale, true, 'within the time: an older one skipped');
    await new Promise((r) => setTimeout(r, 450));
    const late = await pin({ sessionId: sid, pinned: false, page: 'kp', n: 4 });
    assert.deepStrictEqual([late.ok, late.stale], [true, undefined], 'after it: let go before the look-up, so taken');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('a schedule of its own rule: said in words, checked, shown with its next runs, saved', async () => {
  const w = await post('/api/schedule/rule', { text: '每月最後一個工作天下午三點' });
  assert.strictEqual(w.status, 200, w.text);
  assert.deepStrictEqual([w.json.ok, w.json.rule.cron, w.json.rule.text, w.json.rule.explain, ruleAsked.slice(-1)[0]], [true, '0 15 LW * *', '每月最後一個工作天下午三點', '每月最後一個工作天 15:00', '每月最後一個工作天下午三點']);
  assert.strictEqual(w.json.next.length, 5);
  assert.ok(w.json.next.every((x, i) => new Date(x.at).getHours() === 15 && (!i || x.at > w.json.next[i - 1].at)), 'five runs, at 15:00, in order');
  assert.ok(w.json.guessed.length >= 1, 'no calendar in this made-up home (and the fetch fails): the working days are a guess, and it says so');
  // not understood: said so, nothing else
  const no = (await post('/api/schedule/rule', { text: '看不懂的話' })).json;
  assert.deepStrictEqual([no.ok, no.error, no.rule], [false, '看不懂這句排程：不是時間', undefined]);
  // the rule itself, typed; and a wrong one
  const r = await post('/api/schedule/rule', { rule: { cron: '0 9,14 * * 1-5', until: '2099-12-31' } });
  assert.deepStrictEqual([r.json.ok, r.json.next.length, r.json.guessed], [true, 5, []]);
  assert.match((await post('/api/schedule/rule', { rule: { cron: '* * * * *' } })).json.error, /5 分鐘/);
  assert.strictEqual((await post('/api/schedule/rule', {})).status, 400);
  // saved with it, and listed with its next run
  assert.match((await post('/api/schedule/save', { kind: 'custom', cwd: WORK, prompt: 'hi' })).json.error, /5 欄/);
  const sv = await post('/api/schedule/save', { kind: 'custom', rule: r.json.rule, cwd: WORK, prompt: '自訂規則的排程' });
  assert.strictEqual(sv.status, 200, sv.text);
  const s = (await get('/api/schedules')).json.schedules.find((x) => x.id === sv.json.id);
  assert.deepStrictEqual([s.kind, s.rule.cron, s.rule.until], ['custom', '0 9,14 * * 1-5', '2099-12-31']);
  assert.strictEqual(s.next, r.json.next[0].at, 'its next run is the first of those shown');
  await post('/api/schedule/delete', { id: sv.json.id });
  // a schedule being edited: its preview counted as its runs are - a count from the save that changed the rule, kept
  // when the rule is the same (review 2026-11-20; asked 2026-11-20: "from the edit, counted again")
  const two = await post('/api/schedule/save', { kind: 'custom', rule: { cron: '0 9 * * *', count: 2 }, cwd: WORK, prompt: '跑兩次' });
  const made = Date.now() - 3 * 86400000, db = require('../lib/db').open();
  db.prepare('UPDATE schedule SET created_at = ?, rule = ? WHERE id = ?').run(made, JSON.stringify({ cron: '0 9 * * *', count: 2, countFrom: made }), two.json.id);
  const pv = async (rule) => (await post('/api/schedule/rule', { id: two.json.id, rule })).json.next.length;
  assert.deepStrictEqual([await pv({ cron: '0 9 * * *', count: 2 }), await pv({ cron: '0 9 * * *', count: 2, text: '每天九點兩次' }), await pv({ cron: '0 9 * * *', count: 3 })], [0, 0, 3],
    'counting since three days ago: its two runs are over, with other words too; three asked for now: three ahead');
  assert.strictEqual((await post('/api/schedule/rule', { rule: { cron: '0 9 * * *', count: 2 } })).json.next.length, 2, 'a new one has both ahead');
  // saved: what the preview showed is what runs; the name alone changed: still counting from where it was
  const save = (rule, name) => post('/api/schedule/save', { id: two.json.id, kind: 'custom', rule, cwd: WORK, prompt: '跑兩次', name });
  await save({ cron: '0 9 * * *', count: 2 }, '改名');
  const listed = () => (async () => (await get('/api/schedules')).json.schedules.find((x) => x.id === two.json.id))();
  assert.deepStrictEqual([(await listed()).rule.countFrom, (await listed()).next], [made, 0]);
  const t0 = Date.now(); await save({ cron: '0 9 * * *', count: 3, countFrom: 1 });
  const s3 = await listed();
  assert.ok(s3.rule.countFrom >= t0 && s3.next > t0, 'the count changed: counted from this save (not from what the page sent), and it runs again');
  await post('/api/schedule/delete', { id: two.json.id });
  // whose working days: a setting, said with each preview; the countries there are calendars for
  const Workdays = require('../lib/workdays');
  const before = (await get('/api/config')).json.prefs.workdayCountry;
  try {
    assert.strictEqual((await post('/api/config', { workdayCountry: 'jp' })).status, 400);
    assert.strictEqual((await post('/api/config', { workdayCountry: 'JP' })).status, 200);
    assert.deepStrictEqual([Workdays.country(), (await post('/api/schedule/rule', { rule: { cron: '0 9 LW * *' } })).json.country], ['JP', 'JP']);
    assert.strictEqual((await post('/api/config', { workdayCountry: '' })).status, 200);
    const n = (await post('/api/schedule/rule', { rule: { cron: '0 9 * * *', workday: 'only' } })).json;
    assert.deepStrictEqual([n.country, n.guessed], ['', []], 'none chosen: Monday to Friday, nothing guessed');
    const a0 = calAsks; const c = await post('/api/workdays/countries', {}); assert.strictEqual(c.status, 200, c.text);
    assert.ok(c.json.countries.some((x) => x.code === 'TW'), 'Taiwan is there even when the list cannot be fetched');
    assert.ok(calAsks > a0, 'asked for (none kept here)');
    // 對外連線's 假日行事曆 off: not asked for - what is kept here, or Taiwan alone (review 2026-12-02: opening the settings asked)
    assert.strictEqual((await post('/api/config', { outboundHolidays: false })).status, 200);
    try { const a1 = calAsks; const c2 = await post('/api/workdays/countries', {}); assert.deepStrictEqual([c2.status, calAsks - a1, c2.json.countries.some((x) => x.code === 'TW')], [200, 0, true]); }
    finally { await post('/api/config', { outboundHolidays: true }); }
  } finally { await post('/api/config', { workdayCountry: before }); }
});

test('a link to localhost pressed on another device: passed on only there', async () => {
  assert.strictEqual((await post('/api/localweb', { port: 57570 })).status, 400, 'on this computer itself it is just opened');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const local = new Function(/const localLink = [^\n]+/.exec(src)[0] + '; return localLink;')();
  assert.deepStrictEqual([local('http://localhost:57570/a?b=1#c'), local('https://127.0.0.1/'), local('http://[::1]:8080/').port], [{ port: 57570, secure: false, path: '/a?b=1#c' }, { port: 443, secure: true, path: '/' }, 8080]);
  for (const u of ['http://example.com/', 'http://localhost.evil.com/', 'http://192.168.1.5/', 'file:///c:/x', '/api/x']) assert.strictEqual(local(u), null, u);
});

test('what the board refuses from another device is not offered there', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').split('\n');
  const list = [.../const onThisScreen = \[([^\]]+)\]/.exec(src)[1].matchAll(/'(\/api\/[^']+)'/g)].map((m) => m[1]);
  assert.ok(list.length >= 7);
  // each place in the page that asks for one of them, or opens something in a terminal, looks at REMOTE just above or on it
  const bad = [];
  page.forEach((l, i) => { if (list.some((p) => l.includes("api('" + p + "'")) || /(openPast|bringBack)\([^)]*'terminal'\)/.test(l)) { if (!page.slice(Math.max(0, i - 28), i + 1).some((x) => /\bREMOTE\b/.test(x))) bad.push((i + 1) + ': ' + l.trim().slice(0, 90)); } });
  assert.deepStrictEqual(bad, []);
});

test('a search: what you said in the middle of it, the open ones, and the ones taken off the list', async () => {
  const SI = require('../lib/saidindex'), config = require('../lib/config'), dbFile = path.join(path.dirname(config.CONFIG_FILE), 'said.db');
  const MID = uuid(171), OFF = uuid(172), dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)); fs.mkdirSync(dir, { recursive: true });
  const said = (sid, t) => line({ type: 'user', sessionId: sid, cwd: WORK, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: t } });
  fs.writeFileSync(path.join(dir, MID + '.jsonl'), [said(MID, '開頭'), said(MID, '中間提到石虎保育'), said(MID, '結尾')].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, OFF + '.jsonl'), said(OFF, '石虎不列出的那個') + '\n');
  const ask = async () => (await get('/api/past?q=' + encodeURIComponent('石虎'))).json;
  assert.deepStrictEqual((await ask()).indexing, true, 'not looked through yet: said so');
  SI.scan(dbFile, path.join(CLAUDE, 'projects'));
  let r = await ask(); assert.strictEqual(r.indexing, false);
  assert.deepStrictEqual(r.items.find((x) => x.sessionId === MID).hit, { who: 'you', text: '中間提到石虎保育' });
  await post('/api/hide', { sessionId: OFF, hidden: true });
  assert.strictEqual((await ask()).items.find((x) => x.sessionId === OFF).offList, true, 'found, and said to be off the list');
  assert.ok(!(await get('/api/past')).json.items.some((x) => x.sessionId === OFF), 'without a search it stays off');
  await post('/api/hide', { sessionId: OFF, hidden: false });
  // one that is open is in no list of the not open: where in it is told apart
  const tf = S.findTranscript(T1, WORK, S.DEFAULTS.projectsDir) || path.join(dir, T1 + '.jsonl'); fs.appendFileSync(tf, said(T1, '開著的也提到石虎') + '\n');
  SI.scan(dbFile, path.join(CLAUDE, 'projects')); r = await ask();
  assert.deepStrictEqual(r.said[T1], { who: 'you', text: '開著的也提到石虎' }); assert.ok(!r.items.some((x) => x.sessionId === T1));
});

test('an Office file is converted once for what is in it; opened again it is not sent again', async () => {
  const F = require('../lib/files'), dir = path.join(WORK, 'pdf'); fs.mkdirSync(dir, { recursive: true });
  const a = path.join(dir, 'a.pptx'), b = path.join(dir, 'b.pptx'); fs.writeFileSync(a, 'deck one');
  const n = () => did.filter((x) => x === 'convertOffice').length, was = n();
  const ask = (file, more, headers) => new Promise((done) => http.get({ host: '127.0.0.1', port, path: '/api/file/pdf?path=' + encodeURIComponent(file) + (more || ''), headers: Object.assign({ 'x-board-token': TOKEN }, headers) }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => done({ code: r.statusCode, h: r.headers, t })); }));
  const ready = async (file) => JSON.parse((await ask(file, '&ready=1')).t).cached;
  assert.strictEqual(await ready(a), false); assert.strictEqual(n(), was, 'asking does not convert');
  const x = await ask(a); assert.deepStrictEqual([x.code, x.t, n() - was], [200, '%PDF-1.4 test', 1]); assert.strictEqual(await ready(a), true);
  assert.strictEqual((await ask(a, '', { 'if-none-match': x.h.etag })).code, 304, 'the browser has it');
  // saved again with nothing changed, and a copy of it elsewhere
  fs.utimesSync(a, new Date(), new Date(Date.now() + 60000)); fs.copyFileSync(a, b);
  assert.deepStrictEqual([(await ask(a)).code, (await ask(b)).code, n() - was], [200, 200, 1]);
  // (a time of its own: written again within one clock tick, the same size and time would name the old content -
  // this machine gives two quick writes the same mtime 1584 times in 2000, review 2026-12-22)
  fs.writeFileSync(a, 'deck two'); fs.utimesSync(a, new Date(), new Date(Date.now() + 120000)); const y = await ask(a, '', { 'if-none-match': x.h.etag }); assert.deepStrictEqual([y.code, n() - was], [200, 2], 'changed: converted again');
  // one converted by an earlier version (named by path and time) is still used
  const c = path.join(dir, 'c.docx'); fs.writeFileSync(c, 'old'); fs.writeFileSync(F.cachePathFor(c), '%PDF old'); assert.deepStrictEqual([(await ask(c)).t, n() - was], ['%PDF old', 2]);
});

test('harness: the chart drawn for a project, the page before the table; artifacts are on for the board unless you said', () => {
  const H = require('../lib/harness'), { claudeEnv } = require('../lib/chat'), d = tmpDir('sb-flow-'), h = path.join(d, '.claude', 'harness');
  fs.mkdirSync(h, { recursive: true }); fs.writeFileSync(path.join(h, 'README.md'), 'x');
  assert.deepStrictEqual([H.stateOf(d).installed, H.stateOf(d).flowFile], [true, '']);
  fs.writeFileSync(path.join(h, 'flow.md'), '# x'); assert.strictEqual(H.stateOf(d).flowFile, path.join(h, 'flow.md'));
  fs.writeFileSync(path.join(h, 'flow.html'), '<p>'); const s = H.stateOf(d); assert.strictEqual(s.flowFile, path.join(h, 'flow.html')); assert.ok(s.flowAt > 0);
  assert.deepStrictEqual([claudeEnv({ A: '1' }).CLAUDE_CODE_ARTIFACT, claudeEnv({ A: '1' }).A, claudeEnv({ CLAUDE_CODE_ARTIFACT: '0' }).CLAUDE_CODE_ARTIFACT, claudeEnv({}).CLAUDE_CODE_ARTIFACT_AUTO_OPEN], ['1', '1', '0', '0']);
});

test('what you have typed and not sent stands in for a title in the list only: not kept with a schedule, not in a day\'s summary', async () => {
  const c = channels.create(WORK, uuid(9711)); Object.assign(c, { title: '', draft: '還沒送出的字', lastResultAt: 5 });
  try {
    await new Promise((r) => setTimeout(r, 1100));   // (the list is kept a second)
    const row = (await get('/api/sessions')).json.sessions.find((s) => s.sessionId === c.sessionId); assert.match(row.title, /^草稿：還沒送出的字/); assert.strictEqual(row.ownTitle, '新對話', 'the page has the other to keep');
    const sc = await post('/api/schedule/save', { target: 'session', sessionId: c.sessionId, cwd: WORK, kind: 'daily', at: '09:00', prompt: 'x' }); assert.strictEqual(sc.status, 200, sc.text);
    const kept = (await get('/api/schedules')).json.schedules.find((x) => x.sessionId === c.sessionId); await post('/api/schedule/delete', { id: kept.id }); assert.strictEqual(kept.sessionTitle, '新對話');
    // a page opened before 0.114.3 sends the list's; one you named so yourself keeps its name
    const d = channels.create(WORK, uuid(9712)); Object.assign(d, { title: '草稿：合約審閱', lastResultAt: 5 }); await new Promise((r) => setTimeout(r, 1100));
    const body = { target: 'session', sessionId: d.sessionId, sessionTitle: d.title, cwd: WORK, kind: 'daily', at: '09:00', prompt: 'x' }, of = async () => (await get('/api/schedules')).json.schedules.find((x) => x.sessionId === d.sessionId);
    await post('/api/schedule/save', body); const own = await of(); assert.strictEqual(own.sessionTitle, '草稿：合約審閱');
    // closed since, and its time changed: the name stays
    channels.remove(d.sessionId); await new Promise((r) => setTimeout(r, 1100)); assert.strictEqual((await post('/api/schedule/save', Object.assign(body, { id: own.id, at: '10:00' }))).status, 200);
    const after = await of(); await post('/api/schedule/delete', { id: own.id }); assert.deepStrictEqual([after.at, after.sessionTitle], ['10:00', '草稿：合約審閱']);
    await post('/api/schedule/save', { target: 'session', sessionId: c.sessionId, sessionTitle: row.title, cwd: WORK, kind: 'daily', at: '09:00', prompt: 'x' });
    const old = (await get('/api/schedules')).json.schedules.find((x) => x.sessionId === c.sessionId); await post('/api/schedule/delete', { id: old.id }); assert.strictEqual(old.sessionTitle, '新對話');
    await server.daily.o.day(0, 1); assert.strictEqual(server.daily.o.about(c.sessionId).title, '新對話');
  } finally { channels.remove(c.sessionId); }
});

test('the secretary called by name: what each address takes and gives (lib/voicesec.js, lib/nameear.js); the page is in secretary.test.js', async () => {
  assert.strictEqual((await post('/api/secretary/hear', { audio: 'AAAA' })).status, 400, 'no recording');
  const wav = (n) => { const b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(16000, 24); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 6) * 9000), 44 + i * 2); return b.toString('base64'); };
  const heard = async (o) => (await post('/api/secretary/hear', Object.assign({ audio: wav(16000) }, o)));
  secEars.at = null; assert.deepStrictEqual((await heard()).json, { ok: true, called: false, text: '' }, 'not its name: nothing said is given back'); assert.strictEqual(secEars.wrote, 0, 'nor written out');
  secEars.at = 0.2; secEars.text = '小秘書，誰在等我'; { const r = (await heard()).json; assert.deepStrictEqual([r.called, r.text], [true, '誰在等我']); }
  secEars.text = '好'; { const r = (await heard({ awake: true })).json; assert.deepStrictEqual([r.called, r.text], [false, '好']); }
  secEars.text = null; assert.strictEqual((await heard({ awake: true })).status, 502, 'not written out: said');
  assert.strictEqual((await post('/api/secretary/talk', { text: ' ' })).status, 400);
  assert.deepStrictEqual((await post('/api/secretary/talk', { text: '停掉它', ask: 7 })).json, { ok: true, reply: '停掉它/7' });
  assert.deepStrictEqual((await post('/api/secretary/news', { page: 'p1' })).json, { ok: true, ear: 'ready', why: '', cloud: '', news: [{ id: 3 }] }, 'what it says is not in the list, only that there is some');
  assert.strictEqual((await post('/api/secretary/news', { page: 'p1', open: 3 })).json.opened.text, '做完了');
  await post('/api/secretary/news', { page: 'p2' }); await post('/api/secretary/news', { bye: 'p1' }); assert.strictEqual(secEars.stopped, 0, 'another page still listens');
  await post('/api/secretary/news', { bye: 'p2' }); assert.strictEqual(secEars.stopped, 1);
  assert.strictEqual((await post('/api/secretary/say', { text: '你好', voice: 'zh-TW-HsiaoChenNeural' })).status, 409, 'no key for the voice'); assert.strictEqual((await post('/api/secretary/voice', { key: 'short', region: 'eastasia' })).status, 400); assert.deepStrictEqual((await post('/api/secretary/voice', { key: '' })).json, { ok: true, set: false });   // (with a key: azurevoice.test.js, secretary.test.js)
  secEars.edge = true; secEars.aloud = []; assert.strictEqual((await post('/api/secretary/news', { peek: true })).json.cloud, 'here'); assert.deepStrictEqual((await post('/api/secretary/say', { text: '你好', voice: 'zh-TW-HsiaoChenNeural' })).json, { ok: true, played: true }); assert.deepStrictEqual(secEars.aloud, ['你好']); secEars.edge = false;
  assert.deepStrictEqual((await post('/api/secretary/install', {})).json, { ok: true, ear: 'ready' });
  secEars.whisper = false; assert.match((await post('/api/secretary/install', {})).json.error, /pip install faster-whisper/);
});

test('a day\'s summary: asked for, where it stands, what is wrong said', async () => {
  const m = (await get('/api/daily?month=2026-11')).json; assert.strictEqual(typeof m.ready, 'boolean'); assert.deepStrictEqual(m.days, {});
  assert.deepStrictEqual([(await get('/api/daily?date=2026-11-03')).json.state, (await post('/api/daily', { date: '2099-01-01' })).status], ['none', 409]);
});

test('a conversation some program started is left out, whichever program it was - told by what Claude Code records', async () => {
  const dir = (cwd) => { const d = path.join(CLAUDE, 'projects', S.encodeCwd(cwd)); fs.mkdirSync(d, { recursive: true }); return d; };
  const put = (n, cwd, entry, o = {}) => { const f = path.join(dir(cwd), uuid(n) + '.jsonl'); fs.writeFileSync(f, line(Object.assign({ type: 'user', sessionId: uuid(n), cwd, entrypoint: entry, timestamp: new Date().toISOString(), message: { role: 'user', content: o.blocks ? [{ type: 'text', text: '第一句 ' + n }] : '第一句 ' + n } }, o.src ? { promptSource: o.src } : {})) + '\n'); const when = o.old || new Date(Date.UTC(2026, 11, 1)); fs.utimesSync(f, when, when); };
  const was = (await get('/api/config')).json.prefs.hideProgramSessions; await post('/api/config', { hideProgramSessions: true });
  const OLD = new Date(2026, 10, 17), CASES = [
    [181, path.join(HOME, '.claude-mem', 'observer-sessions', '-958'), 'sdk-cli', { blocks: true, old: OLD }, false, 'a program that is written down as the board is, however old'],
    [182, path.join(HOME, '.claude-mem', 'x'), 'cli', {}, true, 'no folder is a program\'s by its name'],
    [183, WORK, 'sdk-cli', { blocks: true }, false, 'content blocks, since'],
    [184, WORK, 'sdk-cli', { src: 'sdk' }, false, 'claude -p'],
    [185, WORK, 'sdk-ts', { blocks: true, old: OLD }, false, 'the Agent SDK, however old'],
    [186, WORK, 'my-tool', { src: 'sdk', blocks: true }, false, 'a name of its own'],
    [187, WORK, 'cli', { src: 'sdk' }, true, 'begun by a program, then opened in a terminal'], [191, WORK, undefined, { src: 'sdk' }, false, 'nothing recorded but where its words came from'], [192, WORK, undefined, {}, true, 'nothing recorded at all'],
    [188, WORK, 'cli', { src: 'typed' }, true, 'typed'], [189, WORK, 'cli', { src: 'queued' }, true, 'queued'], [190, WORK, 'cli', {}, true, 'an old one of a terminal, nothing recorded'],
  ];
  for (const [n, cwd, entry, o] of CASES) put(n, cwd, entry, o);
  const ids = JSON.stringify((await get('/api/past?days=all')).json.items), all = JSON.stringify((await get('/api/past?days=all&programs=1')).json.items);
  for (const [n, , , , listed, why] of CASES) { assert.strictEqual(ids.includes(uuid(n)), listed, why); assert.ok(all.includes(uuid(n)), why + ': there when asked for'); }
  // the setting says which folders are left out; ~ is your home
  for (const [f, listed] of [['.claude-mem', false], ['.CLAUDE-MEM/', false], ['claude-mem', true], ['x', false], ['~/.claude-mem', false], [path.join(HOME, '.claude-mem') + path.sep, false], ['~/.claude', true], ['~', false]]) {
    await post('/api/config', { hideProgramFolders: [f] }); assert.strictEqual(JSON.stringify((await get('/api/past?days=all')).json.items).includes(uuid(182)), listed, f);
  }
  await post('/api/config', { hideProgramSessions: was, hideProgramFolders: [] });
});

test('a folder by its name: hidden, found, and the one meant where one is worked in', async () => {
  const F = require('../lib/folders'), P = path, root = path.parse(WORK).root, j = (...a) => P.join(root, ...a);
  // a name is any folder of that name and what is in it, not a part of one; a path is that folder only
  for (const [cwd, entry, yes] of [[j('u', '.claude-mem', 'obs', '-9'), '.claude-mem', true], [j('u', '.claude-mem'), '.Claude-Mem', true], [j('u', '.claude-memory'), '.claude-mem', false], [j('a', 'b'), j('a', 'b'), true], [j('a', 'b', 'c'), j('a', 'b') + P.sep, true], [j('a', 'bc'), j('a', 'b'), false], [j('a'), root, true], [P.join(os.homedir(), 'x'), '~', true], [P.join(os.homedir(), 'x', 'y'), '~/x', true], [j('a'), '', false], ['', 'a', false], [j('a'), '"a"', true]]) assert.strictEqual(F.within(cwd, entry), yes, cwd + ' in ' + entry);
  assert.deepStrictEqual(['a', '.claude-mem', 'a/', '"a b"', '~', '/a', 'C:', '', '..'].map(F.isName), [true, true, true, true, false, false, false, false, false]); if (P.sep === '\\') assert.strictEqual(F.isName('a\\b'), false);
  const counts = new Map([[j('p', 'one', 'site'), 3], [j('p', 'two', 'site'), 1], [j('p', 'alone'), 2], [j('u', '.claude-mem', 'obs', 'x'), 40], [j('u', '.claude-mem', 'obs', 'y'), 2], [j('p', 'sitemap'), 9]]);
  assert.deepStrictEqual(F.search('.claude-mem', counts).map((x) => [x.path, x.n]), [[j('u', '.claude-mem'), 42]], 'the folder they are in, with all inside it');
  assert.deepStrictEqual(F.search('site', counts).map((x) => x.name), ['site', 'site', 'sitemap'], 'the same name first'); assert.ok(!F.search('', counts).some((x) => x.path === root));
  const isDir = (p) => !p.includes('gone'), r = (t) => F.resolve(t, counts, isDir);
  assert.deepStrictEqual([r('alone'), r('ALONE'), r(j('p', 'alone')), r('')].map((x) => x.path), [j('p', 'alone'), j('p', 'alone'), j('p', 'alone'), '']);
  assert.deepStrictEqual([r('site').ok, r('site').choices], [false, [j('p', 'one', 'site'), j('p', 'two', 'site')]]); assert.match(r('site').error, /有 2 個叫「site」/); assert.match(r('nothing').error, /沒有用過叫「nothing」/);
  assert.deepStrictEqual([r('p').path, r(j('gone')).ok, r('a/b').ok], [j('p'), false, false]); assert.strictEqual(F.resolve('alone', counts, () => false).ok, false, 'no longer there');
  // on the board: asked while typing, and used where a folder is worked in
  const d = path.join(HOME, 'by-name', 'only-here'); fs.mkdirSync(d, { recursive: true }); const pd = path.join(CLAUDE, 'projects', S.encodeCwd(d)); fs.mkdirSync(pd, { recursive: true });
  fs.writeFileSync(path.join(pd, uuid(195) + '.jsonl'), line({ type: 'user', sessionId: uuid(195), cwd: d, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: '一' } }) + '\n');
  const real = Date.now; let found; try { Date.now = () => real() + 120000; await get('/api/folders'); found = (await get('/api/folders?q=only-here&entries=1')).json; } finally { Date.now = real; }
  assert.deepStrictEqual([found.found[0].path, found.found[0].n, found.typed.n, found.entries], [d, 1, 1, []]);
  const n = await post('/api/new', { cwd: 'only-here' }); assert.strictEqual(n.status, 200, n.text); assert.strictEqual(channels.get(n.json.sessionId).cwd, d); await post('/api/close', { sessionId: n.json.sessionId });
  assert.deepStrictEqual([(await post('/api/new', { cwd: 'no-such-name' })).status, (await post('/api/new', { cwd: '' })).status, (await post('/api/new', {})).status, (await post('/api/new', { cwd: { a: 1 } })).status], [400, 400, 400, 400]);
  const sc = await post('/api/schedule/save', { target: 'folder', kind: 'daily', at: '09:00', cwd: 'only-here', prompt: 'x' }); assert.strictEqual(sc.status, 200, sc.text); assert.strictEqual((await get('/api/schedules')).json.schedules.find((x) => x.id === sc.json.id).cwd, d); await post('/api/schedule/delete', { id: sc.json.id });
  assert.match((await post('/api/schedule/save', { target: 'folder', kind: 'daily', at: '09:00', cwd: 'no-such-name', prompt: 'x' })).json.error, /沒有用過叫「no-such-name」/);
  assert.strictEqual((await post('/api/goals/start', { cwd: 'only-here', task: 'x', condition: 'y' })).json.error, '這台電腦沒有裝 goal2', 'the folder is taken'); assert.match((await post('/api/goals/start', { cwd: 'no-such-name', task: 'x', condition: 'y' })).json.error, /沒有用過叫/);
  // a name's accents kept apart (a Mac may), what Finder and Explorer call the folders of your home, quotes in a name
  const nfd = 'Café'.normalize('NFD'); assert.ok(F.within(j('u', nfd, 'x'), 'café') && F.within(j('u', 'Café'), j('u', nfd)) && F.search('café', new Map([[j('u', nfd), 2]])).length === 1);
  const H = os.homedir(); assert.deepStrictEqual([F.within(P.join(H, 'Desktop', 'a'), '桌面'), F.within(P.join(H, 'Documents'), '文件'), F.within(j('x', 'Documents'), '文件'), F.within(j('x', '文件', 'y'), '文件')], [true, true, false, true]);
  assert.strictEqual(F.resolve('桌面', new Map([[P.join(H, 'Desktop'), 1]]), () => true).path, P.join(H, 'Desktop'));
  assert.strictEqual(F.resolve('桌面', new Map([[j('a', 'Desktop'), 1]]), () => true).ok, false, 'a Desktop somewhere else is not it'); assert.strictEqual(F.resolve('桌面', new Map([[j('a', 'Desktop'), 1], [P.join(H, 'Desktop'), 1]]), () => true).path, P.join(H, 'Desktop'));
  assert.deepStrictEqual([F.resolve(j('u', "dogs'"), new Map(), (p) => p === j('u', "dogs'")).path, F.resolve('"' + j('u', 'a b') + '"', new Map(), (p) => p === j('u', 'a b')).path], [j('u', "dogs'"), j('u', 'a b')]);
  if (P.sep === '/') assert.deepStrictEqual([F.isName('a\\b'), F.within('/u/a\\b/c', 'b'), F.within('/u/a\\b/c', 'a\\b')], [true, false, true], 'a backslash is a letter there');
  // the roles of a folder by its name; a name that is the name of something in every object
  fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'agents', 'helper.md'), '---\nname: helper\ndescription: x\n---\nx');
  assert.ok((await post('/api/roles', { cwd: 'only-here' })).json.roles.some((x) => x.name === 'helper')); assert.match((await post('/api/roles', { cwd: 'no-such-name' })).json.error, /沒有用過叫/);
  for (const x of ['constructor', '__proto__', 'toString']) { assert.strictEqual(F.within(j('a', 'b'), x), false); assert.strictEqual((await get('/api/folders?q=' + x)).status, 200); }
  // the root of a disk: a whole path as any other
  for (const x of process.platform === 'win32' ? ['C:\\', 'c:/', 'C:', '"C:\\"'] : ['/']) assert.deepStrictEqual(F.resolve(x, new Map(), (p) => p.toLowerCase() === root.toLowerCase() || p === '/').ok, true, x);
});

test('a recommend entry from an address: what is wrong with it is said', async () => {
  assert.match((await post('/api/recommends/draft', { url: 'nonsense' })).json.error, /看不懂/);
  const r = await post('/api/recommends/draft', { url: 'https://github.com/a/b' }); assert.deepStrictEqual([r.status, /找不到 a\/b/.test(r.json.error)], [400, true]);
});

test('what the LINE secretary opens is on no list, until you write in it', async () => {
  const n = (await post('/api/new', { cwd: WORK, by: 'line' })).json.sessionId; await post('/api/send', { sessionId: n, text: '找一份簡報', by: 'line' });
  const of = async () => (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === n);
  assert.deepStrictEqual([(await of()).secretary, (await of()).programHidden], [true, true]);
  await post('/api/send', { sessionId: n, text: '我自己說的' });
  assert.deepStrictEqual([(await of()).secretary, (await of()).programHidden], [undefined, undefined], 'yours');
  await post('/api/close', { sessionId: n });
});

test('the pictures shown while something is awaited: every one of every set there, one a day, each told where it is from', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const cut = (a, z) => src.slice(src.indexOf(a), src.indexOf(z, src.indexOf(a)));
  const sets = new Function(cut('const LOAD_SETS = [', 'let ldChosen') + '; return LOAD_SETS;')(), dir = path.join(__dirname, '..', 'public', 'load'), lic = fs.readFileSync(path.join(dir, 'LICENSE.txt'), 'utf8');
  assert.deepStrictEqual(sets.map((x) => x[0]), ['animals', 'fox', 'blob', 'mine']);
  const raw = (p) => new Promise((done) => http.get({ host: '127.0.0.1', port, path: p }, (x) => { const b = []; x.on('data', (d) => b.push(d)); x.on('end', () => done([x.statusCode, x.headers['content-type'], Buffer.concat(b), x.headers['content-security-policy'] || ''])); }));
  for (const [k, name, , ext, list, , from] of sets) {
    if (k === 'mine') continue;
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, k)).sort(), list.map((n) => n + '.' + ext).sort(), k + ': no file missing, none left over');
    assert.strictEqual(new Set(list).size, list.length); assert.ok(list.length >= 29, k + ' ' + list.length);
    for (const n of list) { const [code, type, b, csp] = await raw('/load/' + k + '/' + n + '.' + ext); assert.deepStrictEqual([code, type, b.length > 200, /sandbox/.test(csp)], [200, ext === 'svg' ? 'image/svg+xml' : 'image/webp', true, true], n); if (ext === 'svg') assert.ok(!/<script|javascript:|foreignObject|href="(?!#)/i.test(b.toString()), n + ' is a plain picture'); }
    assert.ok(from && new RegExp('^' + k + ' ', 'm').test(lic), name + ' says where it is from');
  }
  for (const p of ['/load/fox/no-such.webp', '/load/fox/..%2f..%2findex.webp', '/load/LICENSE.txt', '/load/hedgehog.webp']) assert.strictEqual((await raw(p))[0], 404, p);
  const day = new Function(cut('const ldDay = ', '\n') + '; return ldDay;')();
  assert.strictEqual(new Set(Array.from({ length: 30 }, (_, i) => day(30, new Date(2026, 10, 1 + i, 9).getTime()))).size, 30, '30 days, 30 pictures');
  assert.strictEqual(day(30, new Date(2026, 10, 23, 0, 1).getTime()), day(30, new Date(2026, 10, 23, 23, 59).getTime()), 'the same all day');
  assert.strictEqual((await post('/api/config', { loadIcon: 'nope' })).status, 400); assert.strictEqual((await post('/api/config', { loadIcon: 'fox' })).json.prefs.loadIcon, 'fox'); await post('/api/config', { loadIcon: 'animals' });
  for (const x of ['rice', 'three', 'none']) assert.strictEqual((await post('/api/config', { loadIcon: x })).status, 400, x + ' is no longer one of them');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['LICENSE.txt', 'animals', 'blob', 'fox']);
  // drawn by Claude: a draft, then yours - and the one shown
  assert.deepStrictEqual((await get('/api/loaddraw')).json, { ok: true, busy: null, error: '', mine: null, draft: null }); assert.strictEqual((await get('/api/sessions')).json.features.loadMine, null);
  assert.strictEqual((await post('/api/loaddraw', { do: 'x' })).status, 400); assert.strictEqual((await post('/api/loaddraw', { do: 'use' })).status, 400); assert.strictEqual((await post('/api/loaddraw', { do: 'draw', ref: '' })).status, 400);
  assert.strictEqual((await post('/api/loaddraw', { do: 'draw', ref: '橘貓' })).status, 200);
  let st; for (let i = 0; i < 50; i++) { st = (await get('/api/loaddraw')).json; if (!st.busy) break; await new Promise((r2) => setTimeout(r2, 20)); }
  assert.deepStrictEqual([st.error, st.draft.n, st.draft.ref, st.mine], ['', 2, '橘貓', null]);
  const at = (w, v, i, ext) => raw('/load/' + w + '/' + v + '-' + i + '.' + (ext || 'svg'));
  const pic = await at('draft', st.draft.v, 1); assert.deepStrictEqual([pic[0], pic[1], /sandbox/.test(pic[3])], [200, 'image/svg+xml', true]);
  assert.strictEqual((await at('mine', st.draft.v, 1))[0], 404); assert.strictEqual((await at('draft', '0123456789abcdef', 1))[0], 404); assert.strictEqual((await at('draft', st.draft.v, 1, 'webp'))[0], 404);
  assert.strictEqual((await post('/api/loaddraw', { do: 'use' })).json.mine.v, st.draft.v); assert.strictEqual((await at('mine', st.draft.v, 2))[0], 200);
  { const f = (await get('/api/sessions')).json.features; assert.deepStrictEqual([f.loadMine.v, f.prefs.loadIcon], [st.draft.v, 'mine']); }
  await post('/api/config', { loadIcon: 'animals' });
});

test('每天上班統整: a switch where LINE is connected, one schedule, its time kept, what came of it recorded', async () => {
  assert.deepStrictEqual((await get('/api/digest')).json, { line: false, on: false, schedule: null });
  assert.strictEqual((await post('/api/digest', { on: true })).status, 409, 'LINE is not connected');
  assert.strictEqual((await post('/api/digest', {})).status, 400);
  lineOn = true;
  const on = (await post('/api/digest', { on: true })).json, s = on.schedule;
  assert.deepStrictEqual([on.on, s.target, s.kind, s.days, s.at, s.enabled], [true, 'digest', 'weekly', '1,2,3,4,5', '09:30', true]);
  // its time is the schedule page's; a second one, or another schedule made into one, is not
  const body = { id: s.id, target: 'digest', name: s.name, kind: 'daily', at: '08:45' };
  assert.strictEqual((await post('/api/schedule/save', body)).status, 200);
  assert.strictEqual((await post('/api/schedule/save', { target: 'digest', kind: 'daily', at: '08:00' })).status, 400);
  assert.strictEqual((await post('/api/schedule/save', { id: s.id, target: 'folder', cwd: WORK, prompt: 'x', kind: 'daily', at: '08:00' })).status, 400);
  assert.strictEqual((await post('/api/digest', { on: false })).json.on, false);
  const again = (await post('/api/digest', { on: true })).json.schedule;
  assert.deepStrictEqual([again.id, again.at, again.kind], [s.id, '08:45', 'daily'], 'switched on again with the time you gave it');
  const run = async () => { await post('/api/schedule/run', { id: s.id }); for (let i = 0; i < 100; i++) { const r = (await get('/api/schedules')).json.log.find((x) => x.scheduleId === s.id); if (r && r.status !== 'running') return r; await new Promise((x) => setTimeout(x, 50)); } return null; };
  // a conversation done that you have not looked at is in it; one you have, and one at work again, are not
  const mk = (n, title, last, seen, state) => { const c = channels.create(WORK, uuid(n)); Object.assign(c, { title, lastResultAt: last, lastSeenAt: seen, state }); return c.sessionId; };
  const made = [mk(9701, '統整沒看', 2000, 1000, 'idle'), mk(9702, '統整看過', 1000, 2000, 'idle'), mk(9703, '統整還在跑', 2000, 1000, 'busy'), mk(9704, '', 2000, 1000, 'idle')]; channels.get(made[3]).draft = '統整不該有的草稿';
  const a = await run(); assert.deepStrictEqual([a.status, /已用 LINE 送出/.test(a.note)], ['done', true]); assert.match(pushed[0], /上班統整/);
  assert.match(pushed[0], /統整沒看.*做完了，你還沒看/); assert.doesNotMatch(pushed[0], /統整看過.*你還沒看|統整還在跑.*你還沒看|不該有的草稿/); assert.match(pushed[0], /新對話.*做完了，你還沒看/);
  for (const id of made) channels.remove(id);
  const b = await run(); assert.deepStrictEqual([b.status, /429/.test(b.note)], ['failed', true], 'LINE did not take it: failed, not done');
  lineOn = false; assert.match((await run()).note, /LINE 還沒有接通/); assert.strictEqual(pushed.length, 2);
  await post('/api/schedule/delete', { id: s.id });
});

test('the 額度 card\'s ↻: cc-statusline asks (lib/quota.js refreshQuota), the figures come back with its answer', async () => {
  const limits = path.join(CLAUDE, 'cc-statusline', 'state', 'account-limits.json'); fs.mkdirSync(path.dirname(limits), { recursive: true });
  const reset = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(limits, JSON.stringify({ v: 1, at: Date.now() - 1000, five_hour: { used_percentage: 39, resets_at: reset }, seven_day: null }));
  const a = await post('/api/quota/refresh', {});
  assert.strictEqual(a.status, 200, a.text);
  assert.deepStrictEqual([a.json.ok, a.json.asked, a.json.at, a.json.quota.fiveHour.pct, a.json.quota.from, quotaAsks], [true, true, 1795803261984, 39, 'asked', 1]);
  const b = await post('/api/quota/refresh', {});
  assert.deepStrictEqual([b.json.ok, b.json.asked, quotaAsks], [true, false, 2], 'what cc-statusline answered is handed on (it does not ask again within 30 seconds)');
  fs.unlinkSync(limits);
});

test('schedules', async () => {
  assert.strictEqual((await post('/api/schedule/save', { name: 'x' })).status, 400);
  // after the limit resets: refused when nothing is known (this made-up home has no figures)
  const rs = await post('/api/schedule/save', { name: 'x', kind: 'reset', cwd: WORK, prompt: 'hi' }); assert.deepStrictEqual([rs.status, /沒有額度資料.*cc-statusline/.test(rs.json.error)], [400, true]);
  // with a 5-hour window running: saved as a one-off a minute after its reset (the figures cc-statusline keeps, as they are written)
  const reset = Math.floor(Date.now() / 1000) + 2 * 3600 + 17 * 60;
  const limits = path.join(CLAUDE, 'cc-statusline', 'state', 'account-limits.json'); fs.mkdirSync(path.dirname(limits), { recursive: true });
  fs.writeFileSync(limits, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: 97, resets_at: reset }, seven_day: null }));
  const ok = await post('/api/schedule/save', { name: '額度回來再跑', kind: 'reset', cwd: WORK, prompt: 'hi' });
  assert.strictEqual(ok.status, 200, ok.text);
  const want = new Date(reset * 1000 + 60000), pad = (n) => String(n).padStart(2, '0');
  const saved = (await get('/api/schedules')).json.schedules.find((x) => x.id === ok.json.id);
  assert.deepStrictEqual([saved.kind, saved.date, saved.at], ['once', want.getFullYear() + '-' + pad(want.getMonth() + 1) + '-' + pad(want.getDate()), pad(want.getHours()) + ':' + pad(want.getMinutes())]);
  assert.ok(Math.abs(saved.next - (reset * 1000 + 60000)) < 60000, 'next run is a minute after the reset: ' + new Date(saved.next).toISOString());
  await post('/api/schedule/delete', { id: ok.json.id });
  assert.deepStrictEqual((await get('/api/quota')).json.wait, { window: '5h', at: reset * 1000, pct: 97 });
  // no 5-hour limit on the account: the 7-day one; the 5-hour one not running: nothing to wait for
  const week = Math.floor(Date.now() / 1000) + 2 * 86400 + 600; fs.writeFileSync(limits, JSON.stringify({ v: 1, at: Date.now(), five_hour: null, seven_day: { used_percentage: 75, resets_at: week } }));
  const wk = await post('/api/schedule/save', { name: '7 天額度回來再跑', kind: 'reset', cwd: WORK, prompt: 'hi' }); assert.strictEqual(wk.status, 200, wk.text);
  assert.ok(Math.abs((await get('/api/schedules')).json.schedules.find((x) => x.id === wk.json.id).next - (week * 1000 + 60000)) < 60000); await post('/api/schedule/delete', { id: wk.json.id });
  fs.writeFileSync(limits, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: 0, resets_at: null }, seven_day: { used_percentage: 75, resets_at: week } }));
  assert.match((await post('/api/schedule/save', { name: 'x', kind: 'reset', cwd: WORK, prompt: 'hi' })).json.error, /沒有 5 小時額度在計時/);
  fs.unlinkSync(limits);
  // a goal schedule where goal2 is not installed (this test's board has none)
  const gs = await post('/api/schedule/save', { name: 'g', kind: 'daily', at: '09:00', target: 'goal', cwd: WORK, prompt: 'hi', goal: 'done' }); assert.deepStrictEqual([gs.status, gs.json.error], [400, '這台電腦沒有裝 goal2，不能交辦 goal']);
  assert.strictEqual((await post('/api/schedule/save', { name: 'x', kind: 'daily', at: '09:00', cwd: path.join(HOME, 'no-such'), prompt: 'hi' })).status, 400);
  assert.strictEqual((await post('/api/schedule/save', { name: 'x', kind: 'daily', at: '09:00', cwd: WORK, prompt: 'hi', agent: 'nobody' })).status, 400);
  const sv = await post('/api/schedule/save', { name: '每日檢查', kind: 'daily', at: '09:00', cwd: WORK, prompt: '看一下', agent: 'reviewer' });
  assert.strictEqual(sv.status, 200, sv.text);
  const id = sv.json.id;
  const ls = await get('/api/schedules'); assert.ok(ls.json.schedules.some((x) => x.id === id && x.enabled));
  assert.strictEqual((await post('/api/schedule/toggle', { id, enabled: false })).json.ok, true);
  assert.strictEqual((await get('/api/schedules')).json.schedules.find((x) => x.id === id).enabled, false);
  assert.strictEqual((await post('/api/schedule/run', { id: 99999 })).status, 404);
  const before = procs.length;
  const run = await post('/api/schedule/run', { id }); assert.strictEqual(run.status, 200); assert.strictEqual(run.json.ok, true, run.text);
  assert.strictEqual(procs.length, before + 1, 'it started a conversation (a stand-in here)');
  assert.ok(procs[procs.length - 1].args.includes('reviewer'));
  await post('/api/stop', { sessionId: run.json.sessionId }); await post('/api/close', { sessionId: run.json.sessionId });
  assert.strictEqual((await post('/api/schedule/notice', { id: 99999, action: 'dismiss' })).status, 200);
  assert.strictEqual((await post('/api/schedule/delete', { id })).json.ok, true);
  assert.ok(!(await get('/api/schedules')).json.schedules.some((x) => x.id === id));
});

test('inbox', async () => {
  const empty = await get('/api/inbox'); assert.strictEqual(empty.status, 200); assert.deepStrictEqual(empty.json.threads, []);
  assert.strictEqual((await post('/api/inbox/settings', { me: 'me@example.com, 我', enabled: true })).json.ok, true);
  assert.deepStrictEqual((await get('/api/inbox')).json.status.identities, ['me@example.com', '我'], 'names survive the trip as written');
  assert.strictEqual((await post('/api/inbox/route', { source: 'mail', source_ref: 'x' })).status, 400);
  assert.strictEqual((await post('/api/inbox/route', { source: 'gmail', source_ref: '客戶A', root_folder: path.join(HOME, 'no-such') })).status, 400);
  const rt = await post('/api/inbox/route', { source: 'gmail', source_ref: '客戶A', customer: 'A', root_folder: WORK }); assert.strictEqual(rt.status, 200, rt.text);

  inbox.inbox.ingest({ source: 'gmail', threadId: 'gmail:t1', sourceMsgId: 'gmail:m1', refs: ['INBOX', '客戶A'], from: 'a@x.com', subject: '登入失敗', bodyText: '客戶說登不進去', ts: Date.now() });
  inbox.inbox.ingest({ source: 'gmail', threadId: 'gmail:t2', sourceMsgId: 'gmail:m2', refs: ['INBOX'], from: 'b@x.com', subject: '沒分派', bodyText: '另一件', ts: Date.now() });
  const all = (await get('/api/inbox')).json.threads; assert.strictEqual(all.length, 2);
  assert.strictEqual((await get('/api/inbox?q=' + enc('登入'))).json.threads.length, 1);
  const peeked = await get('/api/inbox/thread?id=' + enc('gmail:t1') + '&peek=1'); assert.strictEqual(peeked.status, 200);
  assert.strictEqual((await get('/api/inbox')).json.threads.find((x) => x.thread_id === 'gmail:t1').unread, 1, 'peek (the tour showing it) does not mark it seen');
  const th = await get('/api/inbox/thread?id=' + enc('gmail:t1')); assert.strictEqual(th.status, 200);
  assert.strictEqual((await get('/api/inbox')).json.threads.find((x) => x.thread_id === 'gmail:t1').unread, 0, 'opening it for real marks it seen');
  assert.strictEqual((await get('/api/inbox/thread?id=nope')).status, 404);

  assert.strictEqual((await post('/api/inbox/assign', { id: 'gmail:t2', folder: path.join(HOME, 'no-such') })).status, 400);
  assert.strictEqual((await post('/api/inbox/open', { id: 'gmail:t2' })).status, 400, 'not before it has a folder');
  // by its name alone: the one conversations ran in
  { const nm = path.basename(WORK), one = await post('/api/inbox/assign', { id: 'gmail:t2', folder: nm }); if (one.status === 200) assert.strictEqual(one.json.folder, WORK); else assert.ok(one.json.choices.includes(WORK), one.text); assert.match((await post('/api/inbox/assign', { id: 'gmail:t2', folder: 'no-such-name' })).json.error, /沒有用過叫/); assert.match((await post('/api/inbox/route', { source: 'gmail', source_ref: 'x', root_folder: 'no-such-name' })).json.error, /沒有用過叫/); }
  assert.strictEqual((await post('/api/inbox/assign', { id: 'gmail:t2', folder: WORK })).json.ok, true);
  assert.strictEqual((await post('/api/inbox/text', { id: 'nope' })).status, 404);
  const tx = await post('/api/inbox/text', { id: 'gmail:t1' }); assert.strictEqual(tx.status, 200, tx.text); assert.match(tx.json.text, /客戶說登不進去/);
  assert.strictEqual((await post('/api/inbox/open', { id: 'nope' })).status, 404);
  const op = await post('/api/inbox/open', { id: 'gmail:t1' }); assert.strictEqual(op.status, 200, op.text);
  assert.strictEqual(channels.get(op.json.sessionId).cwd, WORK); assert.strictEqual(procs.filter((x) => x.opts && x.opts.cwd === WORK && x.sid === op.json.sessionId).length, 0, 'nothing is sent by opening');
  await post('/api/close-empty', { sessionId: op.json.sessionId });

  assert.strictEqual((await post('/api/inbox/done', { id: 'gmail:t1' })).json.ok, true);
  assert.strictEqual((await get('/api/inbox?open=1')).json.threads.length, 1);
  const pl = await post('/api/inbox/poll', { source: 'slack' }); assert.strictEqual(pl.status, 200);
  const gc = await post('/api/inbox/gmail/connect'); assert.strictEqual(gc.status, 400, 'no Google client file in this made-up home: said, and no browser is opened');
  const routeId = (await get('/api/inbox')).json.status.routes ? (await get('/api/inbox')).json.status.routes[0].id : inbox.inbox.routes()[0].id;
  assert.strictEqual((await post('/api/inbox/route/delete', { routeId })).json.ok, true);

  // the same addresses on a board that has no inbox
  const p2 = await freePort(); const bare = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out });
  await new Promise((r) => bare.listen(p2, '127.0.0.1', r));
  const viaBare = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json' } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); if (b) q.write(b); q.end(); });
  assert.strictEqual((await viaBare('/api/inbox/poll', {})).status, 404);
  assert.deepStrictEqual((await viaBare('/api/inbox')).json, { threads: [], status: null });
  assert.strictEqual((await viaBare('/api/inbox/thread?id=x')).status, 404);
  assert.deepStrictEqual((await viaBare('/api/keep')).json.restorable, []);
  assert.strictEqual((await viaBare('/api/keep/set', { sessionId: T1, keep: true })).status, 404);
  assert.strictEqual((await viaBare('/api/schedule/run', { id: 1 })).status, 404);
  assert.strictEqual((await viaBare('/api/schedule/notice', { id: 1, action: 'x' })).status, 404);
  bare.close(); if (bare.closeAllConnections) bare.closeAllConnections();
});

test('a file uploaded for a message: kept under the board\'s folder, never over another, its name only a name', async () => {
  const a = await post('/api/upload', { name: '..\\..\\報價 v2.pdf', data: Buffer.from('one').toString('base64') });
  assert.strictEqual(a.status, 200);
  assert.ok(a.json.path.startsWith(path.join(CLAUDE, 'session-board', 'uploads') + path.sep), 'under the board\'s own folder: ' + a.json.path);
  assert.strictEqual(path.basename(a.json.path), '報價 v2.pdf', 'what was a path in the name is gone');
  assert.strictEqual(fs.readFileSync(a.json.path, 'utf8'), 'one');
  const b = await post('/api/upload', { name: '報價 v2.pdf', data: Buffer.from('two').toString('base64') });
  assert.strictEqual(path.basename(b.json.path), '報價 v2 (2).pdf'); assert.strictEqual(fs.readFileSync(a.json.path, 'utf8'), 'one', 'the first one is still there');
  assert.strictEqual((await post('/api/upload', { name: 'x.txt', data: '' })).status, 400, 'empty');
  // the same file again - the same bytes, whatever the name - is the one already kept: no second copy
  const again = await post('/api/upload', { name: '另一個名字.pdf', data: Buffer.from('one').toString('base64') });
  assert.deepStrictEqual([again.json.path, again.json.reused], [a.json.path, true]);
  assert.strictEqual(fs.readdirSync(path.dirname(a.json.path)).filter((n) => /另一個名字/.test(n)).length, 0, 'nothing new written');
  // kept 25 days already: a second name in today's folder (a hard link - stored once), the old path still there
  const upRoot = path.dirname(path.dirname(a.json.path)), old = new Date(Date.now() - 25 * 86400000);
  const oldDay = old.getFullYear() + '-' + String(old.getMonth() + 1).padStart(2, '0') + '-' + String(old.getDate()).padStart(2, '0');
  fs.mkdirSync(path.join(upRoot, oldDay), { recursive: true }); fs.writeFileSync(path.join(upRoot, oldDay, '舊的.txt'), 'kept a while');
  const moved = await post('/api/upload', { name: '新名字.txt', data: Buffer.from('kept a while').toString('base64') });
  assert.deepStrictEqual([moved.json.reused, path.dirname(moved.json.path), path.basename(moved.json.path), fs.existsSync(path.join(upRoot, oldDay, '舊的.txt'))],
    [true, path.dirname(a.json.path), '舊的.txt', true]);
  assert.strictEqual(fs.statSync(moved.json.path).nlink, 2, 'one file with two names, not a copy');
  // a Windows device name is not used as one: with an extension, spaces before it, the superscript digits, CONIN$
  for (const [n, want] of [['CON.txt', '_CON.txt'], ['nul', '_nul'], ['CON .txt', '_CON .txt'], ['COM¹.log', '_COM¹.log'], ['LPT³', '_LPT³'], ['CONIN$', '_CONIN$'], ['console.txt', 'console.txt']]) {
    assert.strictEqual(path.basename((await post('/api/upload', { name: n, data: Buffer.from('device ' + n).toString('base64') })).json.path), want, n);
  }
  // cut to length, then the dots and spaces Windows drops at the end: the path handed back is the file's
  const long = 'a'.repeat(119) + '. .pdf';
  const lp = (await post('/api/upload', { name: long, data: Buffer.from('l').toString('base64') })).json.path;
  assert.ok(!/[. ]$/.test(path.basename(lp)) && fs.existsSync(lp), path.basename(lp));
  // a file already there by that name is never written over - one put there by something else too ('wx': the write
  // fails when the file exists, so another process writing the same name in between cannot be overwritten either)
  const day = path.dirname(a.json.path); fs.writeFileSync(path.join(day, 'same.txt'), 'theirs');
  const mine = await post('/api/upload', { name: 'same.txt', data: Buffer.from('mine').toString('base64') });
  assert.strictEqual(path.basename(mine.json.path), 'same (2).txt');
  assert.strictEqual(fs.readFileSync(path.join(day, 'same.txt'), 'utf8'), 'theirs');
  // a day over a month old goes at the next upload; this month's stay
  const up = path.join(CLAUDE, 'session-board', 'uploads'); fs.mkdirSync(path.join(up, '2020-01-01'), { recursive: true }); fs.writeFileSync(path.join(up, '2020-01-01', 'old.txt'), 'x');
  await post('/api/upload', { name: 'y.txt', data: Buffer.from('y').toString('base64') });
  assert.ok(!fs.existsSync(path.join(up, '2020-01-01')), 'the old day is gone'); assert.ok(fs.existsSync(a.json.path), 'today\'s are kept');
  assert.strictEqual((await post('/api/upload', { name: 'big.bin', data: Buffer.alloc(31 * 1024 * 1024).toString('base64') })).json.error, '檔案太大（上限 30 MB）');
});

test('a file too big to upload: found on this computer by its name, size and time, and its path handed back', async () => {
  const dir = path.join(HOME, 'Videos', '錄影'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, '錄製 01.mp4'); fs.writeFileSync(f, Buffer.alloc(4096)); const st = fs.statSync(f);
  const r = await post('/api/locate', { name: '錄製 01.mp4', size: 4096, mtime: st.mtimeMs });
  assert.deepStrictEqual([r.status, r.json.ok, r.json.path], [200, true, f]);
  assert.strictEqual((await post('/api/locate', { name: '錄製 01.mp4', size: 4097, mtime: st.mtimeMs })).json.ok, false, 'another size: not that file');
  assert.strictEqual((await post('/api/locate', { name: '錄製 01.mp4', size: 4096, mtime: st.mtimeMs - 60000 })).json.ok, false, 'another time: not that file');
  assert.strictEqual((await post('/api/locate', { name: '..\\錄製 01.mp4', size: 4096 })).json.ok, false, 'a name only, never a path');
  // from another device (a phone through tailscale serve): the file is on that device - refused
  const far = await ask('/api/locate', { body: { name: '錄製 01.mp4', size: 4096 }, headers: { host: 'me.tail.ts.net', 'x-forwarded-for': '100.70.0.2', 'tailscale-user-login': 'me@x' } });
  assert.notStrictEqual(far.status, 200);
  assert.ok(!JSON.stringify(far.json || {}).includes(dir), 'nothing of where it is');
});

test('old conversations: listed, opened on the board or in a terminal', WIN_ONLY, async () => {
  const p = await get('/api/past'); assert.strictEqual(p.status, 200);
  const ids = JSON.stringify(p.json); assert.ok(ids.includes(PAST) && ids.includes(PAST2)); assert.ok(!ids.includes(T1), 'what is open now is not an old conversation');
  assert.ok(!JSON.stringify((await get('/api/past?q=' + enc('沒有這種字'))).json).includes(PAST));
  // which ids written in a page are conversations here: whole, or their first 8 characters; open or not; others left out
  const LONE = 'abcdef12-0000-4000-8000-000000000077'; transcript(LONE, WORK, Date.now() - 1800000);
  const w = await post('/api/past/which', { ids: [PAST, T1, 'ABCDEF12', '00000000', uuid(98), '1AC14E77-02E7-4E5D-B744-2EB1AE5198B7', 'zz'] });
  assert.strictEqual(w.status, 200);
  assert.deepStrictEqual(Object.keys(w.json.found).sort(), [PAST, T1, 'abcdef12'].sort(), 'whole ids and a short one that fits one; "00000000" fits four: none');
  assert.deepStrictEqual([w.json.found[PAST].open, w.json.found[T1].open, w.json.found.abcdef12.sessionId], [false, true, LONE]);
  assert.strictEqual(w.json.found[PAST].cwd, WORK, 'its folder, from its record');
  assert.strictEqual(w.json.found[PAST].name, require('../lib/codes').fixed(PAST, WORK), 'its name, as the board and Claude Code call it (a name written in a page gets a button: index.html NAME_END)');
  assert.ok(/^work-[0-9a-f]{8}$/.test(w.json.found[PAST].name), w.json.found[PAST].name);
  assert.strictEqual((await post('/api/past/open', { sessionId: uuid(98) })).status, 404);
  assert.strictEqual((await post('/api/past/open', { sessionId: T1 })).status, 409, 'it is open already');
  const n = did.length;
  assert.strictEqual((await post('/api/past/open', { sessionId: PAST, to: 'board' })).status, 200);
  assert.ok(channels.get(PAST)); assert.deepStrictEqual(since(n), [], 'on the board: no window');
  assert.strictEqual((await post('/api/past/open', { sessionId: PAST2 })).status, 200);
  assert.strictEqual(since(n).length, 1); assert.match(since(n)[0], new RegExp('^openTerminal .*' + PAST2));

  // board -> terminal
  const m = did.length;
  assert.strictEqual((await post('/api/to-terminal', { sessionId: uuid(99) })).status, 404);
  assert.strictEqual((await post('/api/to-terminal', { sessionId: PAST })).status, 200);
  // its name goes with it: a terminal session with no title of its own yet shows the name it had on the board,
  // not the one Claude Code makes up for it
  const kept = require('../lib/config').value('movedTitles', {});
  assert.strictEqual(kept[PAST], '測試對話 ' + PAST.slice(-1));
  const dir = path.join(HOME, 'reg'); fs.mkdirSync(dir, { recursive: true });
  const NEW = uuid(55);
  fs.writeFileSync(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: NEW, cwd: WORK, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', name: 'work-d9', status: 'idle', updatedAt: Date.now(), statusUpdatedAt: Date.now() }));
  const named = (titles) => S.buildSessions({ sessionsDir: dir, pidAlive: () => true, titles }, Date.now()).find((x) => x.sessionId === NEW).title;
  assert.strictEqual(named({}), 'work-d9');
  assert.strictEqual(named({ [NEW]: '在看板上的名字' }), '在看板上的名字');
  assert.ok(!channels.get(PAST)); assert.match(since(m)[0], new RegExp('^openTerminal .*--resume.*' + PAST + '|^openTerminal .*' + PAST));
});

test('terminal sessions: focus, keep, end, take over', WIN_ONLY, async () => {
  // the keeper learns of them by looking, as the board does every few seconds
  const look = async () => keeper.observe((await get('/api/sessions')).json.sessions.filter((s) => s.owner === 'terminal').map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title, pid: s.pid })));
  await look();
  const n = did.length;
  assert.strictEqual((await post('/api/focus', { sessionId: T1 })).json.state, 'hit');
  assert.strictEqual((await post('/api/focus', { sessionId: uuid(99) })).status, 404);
  assert.deepStrictEqual(since(n), ['focusWindow focus']);

  assert.strictEqual((await post('/api/keep/set', { sessionId: uuid(99), keep: false })).status, 404);
  assert.strictEqual((await post('/api/keep/set', { sessionId: T1, keep: false })).json.kept, false);
  assert.strictEqual((await post('/api/keep/set', { sessionId: T1, keep: true })).json.kept, true);
  const k = await get('/api/keep'); assert.strictEqual(k.status, 200); assert.ok(Array.isArray(k.json.restorable) && Array.isArray(k.json.closed));
  assert.strictEqual((await post('/api/keep/restore', { sessionIds: [] })).status, 400);
  assert.strictEqual((await post('/api/keep/forget', { sessionIds: [] })).status, 400);

  // end T1: its process (one of this test's own) is ended, then its window is closed
  assert.strictEqual((await post('/api/end', { sessionId: uuid(99) })).status, 404);
  assert.strictEqual((await post('/api/end', { sessionId: B })).status, 404, 'a board conversation is not ended this way');
  const pid1 = (await get('/api/sessions')).json.sessions.find((s) => s.sessionId === T1).pid;
  const m = did.length;
  const end = await post('/api/end', { sessionId: T1 }); assert.strictEqual(end.status, 200, end.text); assert.strictEqual(end.json.windowClosed, true);
  assert.deepStrictEqual(since(m), ['focusWindow find', 'kill ' + pid1, 'closeWindow 4242']);
  assert.strictEqual(S.pidAlive(pid1), false);
  await look();
  assert.ok((await get('/api/keep')).json.closed.some((x) => x.sessionId === T1), 'ended from the board: listed as closed, not brought back by itself');

  // bring it back: a terminal window is asked for (a stand-in), or forget it
  const r0 = did.length;
  const rs = await post('/api/keep/restore', { sessionIds: [T1, uuid(97)], to: 'terminal', continue: false }); assert.strictEqual(rs.status, 200, rs.text);
  assert.ok(since(r0).some((x) => x.startsWith('openTerminal') && x.includes(T1)), JSON.stringify(since(r0)));
  assert.ok(JSON.stringify(rs.json).includes(uuid(97)), 'the one it does not know is reported as failed');
  assert.strictEqual((await post('/api/keep/forget', { sessionIds: [T1] })).json.ok, true);

  // take T2 over: ended there, running here
  assert.strictEqual((await post('/api/takeover', { sessionId: uuid(99) })).status, 404);
  const pid2 = (await get('/api/sessions')).json.sessions.find((s) => s.sessionId === T2).pid;
  const t0 = did.length;
  const tk = await post('/api/takeover', { sessionId: T2 }); assert.strictEqual(tk.status, 200, tk.text); assert.strictEqual(tk.json.windowClosed, true);
  assert.deepStrictEqual(since(t0), ['focusWindow find', 'kill ' + pid2, 'closeWindow 4242']);
  assert.ok(channels.get(T2)); assert.strictEqual(S.pidAlive(pid2), false);
  assert.strictEqual((await get('/api/commands?sid=' + T2)).status, 200);
});

test('stopping the board: refused while something is working, done when asked with force', async () => {
  const s = await post('/api/new', { cwd: WORK }); await post('/api/send', { sessionId: s.json.sessionId, text: 'work' });
  assert.strictEqual((await post('/api/shutdown')).status, 409);
  assert.ok(!did.includes('exit 0'));
  assert.strictEqual((await post('/api/shutdown', { force: true })).status, 200);
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(did.includes('exit 0'));
});

test('stopping the board also ends an app-server still up from asking who is signed in (review 2026-12-21)', async () => {
  // the exit comes 100 ms after the answer: a grace timer would never fire, so stop() must run first
  const order = [], ch2 = new Channels(path.join(tmpDir('sb-stopwho-'), 'channels.json'), { spawn: fakeSpawn });
  const who = { claude: () => null, codex: () => null, settle: () => Promise.resolve(), forget() {}, forgetClaude() {}, stop: () => order.push('who.stop') };
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels: ch2, who, noTimers: true, noSchedules: true, out: Object.assign({}, out, { exit: (c) => order.push('exit ' + c) }) });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  try {
    const body = Buffer.from(JSON.stringify({ force: true }));
    const st = await new Promise((resolve, reject) => { const rq = http.request({ host: '127.0.0.1', port: p2, path: '/api/shutdown', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': body.length } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); rq.on('error', reject); rq.end(body); });
    assert.strictEqual(st, 200);
    await new Promise((r) => setTimeout(r, 250));
    assert.deepStrictEqual(order, ['who.stop', 'exit 0'], 'ended before the board exits, not left behind');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

test('辦公室房間：git、最近的測試、程式碼索引（qa-webwright、cbm-guard 的整合）', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const proj = tmpDir('sb-room-');
  fs.mkdirSync(path.join(proj, 'tests', 'e2e', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'tests', 'e2e', 'reports', 'login-2026-11-17.xml'), '<?xml version="1.0"?><testsuites><testsuite name="pytest" errors="0" failures="2" skipped="1" tests="9" time="3" timestamp="2026-11-17T10:00:00+08:00"></testsuite></testsuites>');
  const fix = `"C:/x/codebase-memory-mcp.exe" cli --quiet index_repository '{"repo_path":"${proj.split(path.sep).join('/')}/web"}'`;
  const checks = [], rebuilt = [];
  const inst = () => ({ 'qa-webwright': { name: 'qa-webwright', installs: [{ scope: 'project', project: proj }] }, 'cbm-guard': { name: 'cbm-guard', installs: [{ scope: 'project', project: proj }] } });
  const p3 = await freePort();
  const s3 = createServer(TOKEN, p3, { channels, noTimers: true, noSchedules: true, out, pluginsInstalled: inst,
    cbmCheck: async (folder) => { checks.push(folder); return { ok: true, code: 1, repos: [{ repo: 'api', state: 'fresh' }, { repo: 'web', state: 'stale', hours: 12.5 }], fixes: [fix] }; },
    rebuildIndex: async (f) => { rebuilt.push(f); return { ok: true }; } });
  await new Promise((r) => s3.listen(p3, '127.0.0.1', r));
  const via = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q3 = http.request({ host: '127.0.0.1', port: p3, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q3.write(b); q3.end(); });
  for (const r of ['GET /api/rooms', 'POST /api/rooms/reindex']) asked.add(r);
  const url = '/api/rooms?cwd=' + encodeURIComponent(proj);
  const first = (await via(url)).json.facts[proj];
  assert.deepStrictEqual([first.qa.name, first.qa.tests, first.qa.failed, first.qa.skipped, first.qa.source], ['login', 9, 2, 1, 'junit'], 'the newest JUnit report');
  assert.strictEqual(first.git, undefined, 'not a git repository: nothing said');
  // the same test reports in a folder qa-webwright is not installed for: no test line there (2026-11-20: by each folder)
  const bare = tmpDir('sb-room-'); fs.cpSync(path.join(proj, 'tests'), path.join(bare, 'tests'), { recursive: true });
  assert.strictEqual((await via('/api/rooms?cwd=' + encodeURIComponent(bare))).json.facts[bare].qa, undefined);
  assert.deepStrictEqual(first.cbm, { checking: true }, 'the index check runs in the background');
  for (let i = 0; i < 50 && !checks.length; i++) await sleep(20);
  await sleep(30);
  const second = (await via(url)).json.facts[proj];
  assert.deepStrictEqual(second.cbm.repos.map((x) => x.state), ['fresh', 'stale']);
  assert.strictEqual(checks.length, 1, 'checked once, then kept');
  assert.strictEqual((await via('/api/rooms/reindex', { cwd: proj, repo: 'nope' })).status, 404, 'only a repository the check said is stale');
  // the automation's switches (lib/auto.js); the timers are not running in tests
  for (const r of ['GET /api/auto', 'POST /api/auto']) asked.add(r);
  assert.deepStrictEqual((await via('/api/auto')).json.settings, { cbm: true, update: false, updateAt: '09:00', harness: false });
  assert.strictEqual(typeof (await via('/api/auto')).json.pm, 'boolean', 'whether plugin-manager is here: said with the check');
  assert.strictEqual((await via('/api/auto', { updateAt: '9am' })).status, 400);
  assert.deepStrictEqual((await via('/api/auto', { harness: true, updateAt: '07:30' })).json.settings, { cbm: true, update: false, updateAt: '07:30', harness: true });
  await via('/api/auto', { harness: false, updateAt: '09:00' });
  assert.deepStrictEqual((await via('/api/rooms/reindex', { cwd: proj, repo: 'web' })).json, { ok: true });
  assert.deepStrictEqual(rebuilt, [fix], 'the command cbm-guard printed, nothing else');
  // the real command form is the only one accepted by the rebuild itself
  const R = require('../lib/rooms');
  assert.deepStrictEqual(await R.rebuildIndex('rm -rf /'), { ok: false, error: '不是 cbm-guard 給的重建指令' });
  assert.deepStrictEqual(R.parseFreshness('  [新鮮] a   索引 x\n  [過期] b   索引 y  落後 HEAD 3.5 小時\n  [缺]   c   索引不存在\n', 1).repos, [{ repo: 'a', state: 'fresh' }, { repo: 'b', state: 'stale', hours: 3.5 }, { repo: 'c', state: 'missing', why: '索引不存在' }]);
  s3.close(); if (s3.closeAllConnections) s3.closeAllConnections();
  // the daily report switched on for a project deliver-report is installed for: who it goes to, approval required, no schedule
  const p4 = await freePort();
  const s4 = createServer(TOKEN, p4, { channels, noTimers: true, noSchedules: true, out, pluginsInstalled: () => ({ 'deliver-report': { name: 'deliver-report', installs: [{ scope: 'project', project: proj }] } }) });
  await new Promise((r) => s4.listen(p4, '127.0.0.1', r));
  const via4 = (pp, body) => new Promise((resolve) => { const b = Buffer.from(JSON.stringify(body)); const q4 = http.request({ host: '127.0.0.1', port: p4, path: pp, method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); q4.write(b); q4.end(); });
  asked.add('POST /api/daily/enable');
  assert.strictEqual((await via4('/api/daily/enable', { project: proj, recipients: ['not-an-email'] })).status, 400);
  assert.strictEqual((await via4('/api/daily/enable', { project: proj, recipients: 'a@b.co' })).status, 400, 'not a list: a plain 400, not a 500');
  assert.strictEqual((await via4('/api/daily/enable', { project: path.join(proj, 'other'), recipients: ['a@b.co'] })).status, 404, 'only a project that has deliver-report');
  const en = await via4('/api/daily/enable', { project: proj, recipients: ['boss@example.com'], cc: [] });
  assert.strictEqual(en.status, 200);
  const cfgFile = JSON.parse(fs.readFileSync(path.join(proj, '.claude', 'daily-report.json'), 'utf8'));
  assert.deepStrictEqual([cfgFile.recipients, cfgFile.require_approval, cfgFile.schedule.enabled], [['boss@example.com'], true, false]);
  assert.strictEqual((await via4('/api/daily/enable', { project: proj, recipients: ['x@y.co'] })).status, 404, 'already on: never overwritten');
  s4.close(); if (s4.closeAllConnections) s4.closeAllConnections();
  fs.rmSync(proj, { recursive: true, force: true });
});

test('the model for small judgements: one setting for the next step, the inbox and the recommended plugins', async () => {
  assert.strictEqual(inbox.triageModel(), 'haiku', 'as it comes');
  const r = await post('/api/config', { decideModel: 'sonnet' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(inbox.triageModel(), 'sonnet');
  // ... down to the call itself, for a recommended plugin
  const p5 = await freePort(), asked5 = [], j = (v) => ({ ok: true, status: 200, json: async () => v, text: async () => JSON.stringify(v) });
  const s5 = createServer(TOKEN, p5, { channels, noTimers: true, noSchedules: true, out, claudeAsk: (o) => { asked5.push(o.model); return async () => ({ ok: false }); }, recFetch: async () => ({ ok: false, status: 404 }) });
  await new Promise((r) => s5.listen(p5, '127.0.0.1', r));
  await fetch('http://127.0.0.1:' + p5 + '/api/recommends/draft', { method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', origin: 'http://127.0.0.1:' + p5 }, body: JSON.stringify({ url: 'https://github.com/a/b' }) });
  s5.close(); if (s5.closeAllConnections) s5.closeAllConnections();
  assert.deepStrictEqual(asked5, ['sonnet']);
  await post('/api/config', { decideModel: 'haiku' });
});

test('collaborations: started (ledger, names, bypass, briefs), read back, a decision passed on, ended', async () => {
  for (const r of ['GET /api/collabs', 'GET /api/collab', 'POST /api/collab/create', 'POST /api/collab/decide', 'POST /api/collab/end', 'POST /api/collab/relay']) asked.add(r);
  let B = (await post('/api/new', { cwd: WORK })).json.sessionId;
  const TT = uuid(77); terminalSession(TT); await new Promise((r) => setTimeout(r, 1100));   // a terminal session of its own (the earlier tests end theirs)
  // what is refused
  assert.strictEqual((await post('/api/collab/create', { goal: '', members: [{ sessionId: B }, { sessionId: TT }] })).status, 400, 'a goal');
  assert.strictEqual((await post('/api/collab/create', { goal: 'x', members: [{ sessionId: B }] })).status, 400, 'two members at least');
  assert.strictEqual((await post('/api/collab/create', { goal: 'x', members: [{ sessionId: B }, { sessionId: uuid(99) }] })).status, 404, 'a session that is not there');
  assert.strictEqual((await post('/api/collab/create', { goal: 'x', folder: HOME, members: [{ sessionId: B }, { sessionId: TT }] })).status, 400, 'the ledger only in a member\'s folder');
  const n0 = procs.length;
  const r = await post('/api/collab/create', { goal: '對齊增量同步規格', bypass: true, members: [{ sessionId: B, role: 'ALPHA', does: '推送端' }, { sessionId: TT, role: 'BETA', does: '接收端' }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const id = r.json.id, ledger = r.json.ledger;
  assert.strictEqual(ledger, path.join(WORK, '.claude', 'collab', id + '.md'));
  const text = fs.readFileSync(ledger, 'utf8');
  const codeA = r.json.results.find((x) => x.role === 'ALPHA').name, codeB = r.json.results.find((x) => x.role === 'BETA').name;
  // each member's fixed name: its folder and the first 8 of its id (0.38.0)
  // (the test's ids all begin 00000000: the second to take one name gets more of its id - lib/codes.js remember)
  assert.ok(codeA === require('../lib/codes').fixed(B, WORK) && codeB.startsWith('work-' + TT.slice(0, 8)) && codeA !== codeB, codeA + ' ' + codeB);
  for (const want of ['## 目標', '對齊增量同步規格', '## 成員與分工', codeA, codeB, '| 介面 | 提供方 | 版本／最後改動 | ALPHA | BETA |', '## 承諾清單', '## 待你裁定', '## 使用者裁定', '## 合作規則']) assert.ok(text.includes(want), 'ledger has ' + want);
  const byRole = Object.fromEntries(r.json.results.map((x) => [x.role, x]));
  assert.deepStrictEqual([byRole.ALPHA.rename, byRole.ALPHA.brief, byRole.BETA.rename], ['start', 'sent', 'by-you'], JSON.stringify(r.json.results));
  assert.ok(['now', 'after-turn'].includes(byRole.ALPHA.bypass));
  // the board conversation: started without approvals, told its name and the brief
  assert.strictEqual(channels.get(B).skipPermissions, true);
  let started = procs.slice(n0).find((x) => x.args.includes('--dangerously-skip-permissions'));
  assert.ok(started, 'its process runs in bypass');
  const said = started.p.stdin.written.map((w) => JSON.stringify(w)).join('\n');
  assert.strictEqual(started.args[started.args.indexOf('--name') + 1], codeA, 'started under its fixed name');
  assert.ok(!said.includes('/rename'), 'nothing to rename');
  assert.ok(said.includes('【合作 #' + id + '】') && said.includes(codeB) && said.includes(ledger.replace(/\\/g, '\\\\')), 'brief: the other member by name, and the ledger');
  // the list and one in full
  const l = (await get('/api/collabs')).json;
  assert.ok(l.collabs.some((c) => c.id === id && c.state === 'active' && c.members.length === 2));
  const d = (await get('/api/collab?id=' + id)).json;
  assert.deepStrictEqual([d.goal, d.ledgerMissing, d.members.map((m) => m.role)], ['對齊增量同步規格', false, ['ALPHA', 'BETA']]);
  assert.deepStrictEqual(d.renameCommands.map((x) => x.command), ['/rename ' + codeB], 'the terminal session: the line to paste');
  assert.strictEqual((await get('/api/collab?id=999')).status, 404);
  // a member of a collaboration edits a message and sends it again: carried on in place, the same member under the same
  // name; told of the collaboration again only when its notice was in the part gone back from
  {
    const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)), ts = new Date().toISOString();
    const said = (sid, u, p, text) => line({ type: 'user', uuid: uuid(u), parentUuid: p, sessionId: sid, cwd: WORK, timestamp: ts, message: { role: 'user', content: text } });
    const reply = (sid, u, p) => line({ type: 'assistant', uuid: uuid(u), parentUuid: uuid(p), sessionId: sid, cwd: WORK, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } });
    const rows = (sid) => [said(sid, 81, null, '第一句'), reply(sid, 82, 81), said(sid, 83, uuid(82), '（看板自動送出）【合作 #' + id + '】說明'), reply(sid, 84, 83), said(sid, 85, uuid(84), '第二句')].join('\n') + '\n';
    const go = async (from, at, text) => {
      fs.writeFileSync(path.join(dir, from + '.jsonl'), rows(from)); const n0 = procs.length; delete channels.get(from).skipPermissions;   // (one that came from a terminal has none of its own)
      const r = await post('/api/rewind', { sessionId: from, at: uuid(at), text }); assert.strictEqual(r.status, 200, r.text);
      const to = r.json.sessionId, pr = procs.slice(n0).find((x) => x.args.includes(to));
      assert.strictEqual(pr.args[pr.args.indexOf('--name') + 1], codeA, 'under the same name');
      assert.ok(pr.args.includes('--dangerously-skip-permissions'), 'and without asking, as its collaboration does');
      if (r.json.inPlace) assert.deepStrictEqual([to, !!channels.get(from), channels.codeOf(to)], [from, true, codeA], 'the same conversation');
      else { assert.deepStrictEqual([channels.get(from), channels.codeOf(to)], [null, codeA]); const left = channels.codeOf(from); assert.ok(left && left !== codeA, 'the one left behind: a name of its own (' + left + ')'); }
      const now = (await get('/api/collab?id=' + id)).json;
      assert.deepStrictEqual(now.members.map((m) => [m.role, m.sessionId, m.name]), [['ALPHA', to, codeA], ['BETA', TT, codeB]]);
      const led = fs.readFileSync(ledger, 'utf8'); assert.ok(led.includes(to) && (to === from || !led.includes(from)), 'the ledger has the one that goes on');
      return { to, pr, words: JSON.stringify(pr.p.stdin.written) };
    };
    const tt = procs.length;
    const a = await go(B, 85, '改過的第二句'); assert.ok(a.words.includes('改過的第二句') && !a.words.includes('【合作 #'), 'it knows of the collaboration already');
    const b = await go(a.to, 83, '回到說明之前'); assert.ok(b.words.includes('回到說明之前') && b.words.includes('【合作 #' + id + '】') && b.words.includes(codeB), 'from before it was told: told again');
    { const w = b.pr.p.stdin.written.filter((x) => x.type === 'user').map((x) => JSON.stringify(x.message.content)); assert.deepStrictEqual([w.length, /回到說明之前/.test(w[0]) && !/合作 #/.test(w[0]), /看板自動送出/.test(w[1])], [2, true, true], 'yours by itself, first; the board\'s after it'); }
    const c = await go(b.to, 81, '從頭'); assert.ok(c.words.includes('【合作 #' + id + '】'), 'started afresh: told again');
    assert.strictEqual(channels.get(c.to).title, '從頭', 'the title from your words, not the board\'s');
    assert.strictEqual(procs.length - tt, 3, 'nobody else was told anything');
    const last = c.to, ch = channels.get(last);
    started = procs.find((x) => x.args.includes(last)); B = last; ch.state = 'idle';
  }
  // a name given to it on the board: its own title there, not what the others reach it by
  const rn = await post('/api/rename', { sessionId: B, name: '我取的標題' });
  assert.deepStrictEqual([rn.json.name, rn.json.synced], ['我取的標題', false]);
  assert.ok(!started.p.stdin.written.map((w) => JSON.stringify(w)).join('\n').includes('/rename'), 'not renamed in Claude Code');
  await post('/api/rename', { sessionId: B, name: '' });
  // the terminal member's registered name changes (its process restarted): in the ledger's members section; nobody is told
  const regFile = fs.readdirSync(path.join(CLAUDE, 'sessions')).map((n) => path.join(CLAUDE, 'sessions', n)).find((x) => { try { return JSON.parse(fs.readFileSync(x, 'utf8')).sessionId === TT; } catch (e) { return false; } });
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8')); const firstName = reg.name;
  const writes = () => procs.reduce((n, x) => n + (x.p.stdin.written || []).length, 0);
  await get('/api/sessions'); await new Promise((r) => setTimeout(r, 1100)); await get('/api/sessions');   // seen once under its first name: nobody told
  const before = [procs.length, writes()];
  reg.name = 'project-b-zz'; fs.writeFileSync(regFile, JSON.stringify(reg));
  await new Promise((r) => setTimeout(r, 1100)); await get('/api/sessions'); await new Promise((r) => setTimeout(r, 300));
  assert.ok(fs.readFileSync(ledger, 'utf8').includes('代號 `' + codeB + '`（現在登記的名字是 `project-b-zz`'), 'the ledger has the new name next to the fixed one');
  assert.deepStrictEqual([procs.length, writes()], before, 'no message to anyone, no process started');
  reg.name = firstName; fs.writeFileSync(regFile, JSON.stringify(reg));
  // a question in the ledger, answered: written word for word and sent to every member
  fs.writeFileSync(ledger, fs.readFileSync(ledger, 'utf8').replace('## 待你裁定\n', '## 待你裁定\n\n- [ ] 髒資料誰處理？\n'));
  assert.deepStrictEqual((await get('/api/collab?id=' + id)).json.open.pending, [{ done: false, question: '髒資料誰處理？' }]);
  assert.strictEqual((await post('/api/collab/decide', { id, question: '沒有這題', answer: 'x' })).status, 404);
  const dec = await post('/api/collab/decide', { id, question: '髒資料誰處理？', answer: '視為業務端的髒資料，人工處理' });
  assert.strictEqual(dec.status, 200, JSON.stringify(dec.json));
  const after = fs.readFileSync(ledger, 'utf8');
  assert.ok(after.includes('- [x] 髒資料誰處理？') && after.includes('使用者原話：視為業務端的髒資料，人工處理'));
  assert.ok(started.p.stdin.written.map((w) => JSON.stringify(w)).join('\n').includes('視為業務端的髒資料，人工處理'), 'passed on to the board conversation');
  assert.strictEqual((await post('/api/collab/decide', { id, question: '髒資料誰處理？', answer: 'again' })).status, 404, 'decided once');
  // its process is kept while the collaboration is under way - not when it also runs somewhere else
  const cb = channels.get(B), procB = cb.proc;
  const trB = path.join(CLAUDE, 'projects', S.encodeCwd(WORK), B + '.jsonl'), trT = S.findTranscript(TT, WORK, path.join(CLAUDE, 'projects'));
  fs.writeFileSync(trB, line({ type: 'user', uuid: uuid(81), parentUuid: null, sessionId: B, cwd: WORK, timestamp: new Date().toISOString(), message: { role: 'user', content: 'x' } }) + '\n');
  let tick = 0; const at = (t) => { fs.writeFileSync(trB, line({ type: 'assistant', uuid: uuid(82), parentUuid: null, sessionId: B, cwd: WORK, timestamp: new Date(t).toISOString(), message: { role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'x' }] } }) + '\n' + line({ type: 'assistant', uuid: uuid(83), timestamp: new Date().toISOString(), message: { model: '<synthetic>', content: [] } }) + '\n'); tick++; fs.utimesSync(trB, Date.now() / 1000, Date.now() / 1000 - 60 + tick); };
  if (trT) fs.rmSync(trT, { force: true });
  cb.state = 'idle'; at(Date.now() - 3 * 86400000);   // (the file itself was written just now: a process started, not work)
   assert.strictEqual(channels.keepAlive(B), false, 'nobody at work for days');
  cb.state = 'busy'; assert.strictEqual(channels.keepAlive(B), true, 'in the middle of a turn');
  cb.state = 'idle'; at(Date.now() - 3600000); assert.strictEqual(channels.keepAlive(B), true);
  cb.proc = null;
  const other = path.join(CLAUDE, 'sessions', '999901.json');
  fs.writeFileSync(other, JSON.stringify({ pid: process.pid, sessionId: B, cwd: WORK, kind: 'interactive', entrypoint: 'cli', status: 'idle', name: 'x' }));
  assert.strictEqual(channels.keepAlive(B), false, 'open in a terminal: left alone');
  fs.rmSync(other); cb.proc = procB;
  assert.deepStrictEqual([channels.keepAlive(B), channels.keepAlive(TT), channels.codeOf(B), channels.codeOf(uuid(98))], [true, false, codeA, '']);
  // however it comes back onto the board, it runs without asking (its collaboration does)
  { const back = channels.create(WORK, B); assert.deepStrictEqual([channels.bypasses(back), back.skipPermissions], [true, undefined], 'asked at every start, not written down'); channels.map.set(B, cb); const other = channels.create(WORK, uuid(97)); assert.strictEqual(channels.bypasses(other), false); channels.remove(uuid(97)); }
  // a copy of it has a name of its own; a terminal opened for another session does not get this one's
  const F = channels.create(WORK); F.forkOf = B;
  const codeF = channels.codeOf(F.sessionId); assert.ok(codeF && codeF !== codeA && channels.codeOf(F.sessionId) === codeF, codeF);
  channels.remove(F.sessionId);
  const G = channels.create(WORK); G.forkOf = B; const trG = path.join(CLAUDE, 'projects', S.encodeCwd(WORK), G.sessionId + '.jsonl'); fs.writeFileSync(trG, '{}\n');
  assert.strictEqual(channels.codeOf(G.sessionId), require('../lib/codes').fixed(G.sessionId, WORK), 'a copy that has long been going its own way: its own name, as every conversation of the board (0.38.0)'); channels.remove(G.sessionId); fs.rmSync(trG);
  // running under another name when it joins another collaboration: told its own once, not at every one
  const renames = () => procs.flatMap((x) => x.p.stdin.written || []).filter((w) => JSON.stringify(w).includes('/rename ' + codeA)).length;
  cb.startedAs = 'x'; cb.state = 'idle';
  for (let k = 0; k < 2; k++) await post('/api/collab/create', { goal: 'once ' + k, bypass: false, members: [{ sessionId: B, role: 'ALPHA' }, { sessionId: TT, role: 'BETA' }] });
  // (0.92.0) an idle Claude member's process is restarted at joining so it starts with the messaging tool - and so under
  // its own name: no /rename is needed then, and none is sent twice
  assert.strictEqual(renames(), 0, 'renamed ' + renames() + ' times');
  assert.strictEqual(channels.get(B).startedAs, codeA, 'running under its own name');
  started = procs.filter((x) => x.args.includes(B)).pop(); assert.strictEqual(cb.proc, started.p, 'the process it was restarted into');
  const extra = (await get('/api/collabs')).json.collabs.filter((c) => /^once /.test(c.goal)).map((c) => c.id); for (const k of extra) await post('/api/collab/end', { id: k });
  // /clear: the conversation goes on under another id - its name, place, schedule and the name you gave it along
  {
    const to = uuid(96), pB = cb.proc; await post('/api/rename', { sessionId: B, name: '我的名字' });
    cb.proc = started.p; started.p.out({ type: 'conversation_reset', trigger: 'clear', session_id: B, new_conversation_id: uuid(95) }); started.p.out({ type: 'system', subtype: 'session_title_changed', session_id: to });
    assert.deepStrictEqual([channels.get(B), channels.get(to) === cb, channels.codeOf(to)], [null, true, codeA]);
    const now = (await get('/api/collab?id=' + id)).json; assert.deepStrictEqual(now.members.map((m) => m.sessionId), [to, TT]);
    assert.ok(fs.readFileSync(ledger, 'utf8').includes(to));
    assert.strictEqual((await get('/api/sessions')).json.sessions.find((s) => s.sessionId === to).title, '我的名字');
    await post('/api/rename', { sessionId: to, name: '' }); cb.proc = pB; B = to; cb.state = 'idle';
  }
  // ended: kept, marked; no more decisions
  assert.strictEqual((await post('/api/collab/end', { id })).status, 200);
  assert.strictEqual((await get('/api/collab?id=' + id)).json.state, 'ended');
  assert.strictEqual(channels.keepAlive(B), false, 'nor once it has ended');
  assert.strictEqual((await post('/api/collab/decide', { id, question: 'x', answer: 'y' })).status, 409);
  assert.strictEqual((await post('/api/collab/end', { id: 999 })).status, 404);
  assert.strictEqual((await post('/api/collab/create', { goal: 'again', members: [{ sessionId: B, role: 'ALPHA' }, { sessionId: TT, role: 'BETA' }] })).json.id, id + 3, 'numbered on');
  const again = (await get('/api/collab?id=' + (id + 3))).json.members.map((m) => m.name);
  assert.deepStrictEqual(again, [codeA, codeB], 'the same fixed names in the next collaboration');
  // a ledger left from an earlier database where the next one would go: skipped, not overwritten and not refused
  const leftOver = path.join(WORK, '.claude', 'collab', (id + 4) + '.md'); fs.writeFileSync(leftOver, '舊的帳本');
  const skip = await post('/api/collab/create', { goal: 'third', members: [{ sessionId: B, role: 'ALPHA' }, { sessionId: TT, role: 'BETA' }] });
  assert.deepStrictEqual([skip.status, skip.json.id, fs.readFileSync(leftOver, 'utf8')], [200, id + 5, '舊的帳本']);
  // a member whose permission mode cannot be read (a terminal session that has not written it yet): not taken as agreeing
  const d3 = (await get('/api/collab?id=' + skip.json.id)).json;
  const beta = d3.members.find((m) => m.role === 'BETA');
  if (!beta.mode) assert.deepStrictEqual([d3.modesAgree, d3.modesUnknown], [false, ['BETA']], 'unknown is not agreeing');
  // a board conversation that is busy when it joins: its name and brief wait until it is idle (its process is restarted
  // for the new mode after the turn - what is written in the middle of it could go with it)
  const C2 = (await post('/api/new', { cwd: WORK })).json.sessionId;
  await post('/api/send', { sessionId: C2, text: 'busy' });
  const ch2 = channels.get(C2); ch2.state = 'busy';
  const busy = await post('/api/collab/create', { goal: 'fourth', bypass: true, members: [{ sessionId: C2, role: 'GAMMA' }, { sessionId: TT, role: 'BETA' }] });
  const g = busy.json.results.find((x) => x.role === 'GAMMA');
  assert.deepStrictEqual([g.rename, g.brief], ['after-turn', 'after-turn'], JSON.stringify(busy.json.results));
  const written = () => procs.filter((x) => x.args.includes(C2) || (x.p.stdin.written || []).some((w) => JSON.stringify(w).includes('busy'))).flatMap((x) => x.p.stdin.written).map((w) => JSON.stringify(w)).join('\n');
  assert.ok(g.name === require('../lib/codes').fixed(C2, WORK) && !written().includes('/rename ' + g.name), 'not sent while it is busy');
  ch2.state = 'idle'; await get('/api/sessions'); await new Promise((r) => setTimeout(r, 1100)); await get('/api/sessions'); await new Promise((r) => setTimeout(r, 300));
  // (it runs under its fixed name from its start - 0.38.0 - so no /rename is needed: only the brief)
  const startedC2 = procs.filter((x) => x.args.includes(C2)).pop();
  assert.ok(startedC2.args[startedC2.args.indexOf('--name') + 1] === g.name && written().includes('【合作 #' + busy.json.id + '】'), 'sent once it is idle');
  const left = (await get('/api/collab?id=' + busy.json.id)).json.members.find((m) => m.role === 'GAMMA');
  assert.ok(!left.pending, 'and not again');
  // /clear typed in a member's terminal: the same process, another session id just begun - the member follows; /resume, to
  // a conversation that was there before: it does not
  {
    const cid = busy.json.id, nowBeta = async () => (await get('/api/collab?id=' + cid)).json.members.find((m) => m.role === 'BETA').sessionId, look = async () => { await new Promise((r) => setTimeout(r, 1100)); await get('/api/sessions'); await get('/api/sessions'); };
    const f = fs.readdirSync(path.join(CLAUDE, 'sessions')).map((x) => path.join(CLAUDE, 'sessions', x)).find((x) => { try { return JSON.parse(fs.readFileSync(x, 'utf8')).sessionId === TT; } catch (e) { return false; } });
    const was = JSON.parse(fs.readFileSync(f, 'utf8')), as = (sid) => fs.writeFileSync(f, JSON.stringify(Object.assign({}, was, { sessionId: sid })));
    await look();
    const OLD = uuid(93), oldF = path.join(CLAUDE, 'projects', S.encodeCwd(was.cwd), OLD + '.jsonl'); fs.mkdirSync(path.dirname(oldF), { recursive: true }); fs.writeFileSync(oldF, '{}\n');
    // (one that was itself begun by clearing, long ago, and is resumed now: still not it)
    const cleared = (t) => line({ type: 'user', timestamp: new Date(t).toISOString(), message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' } }) + '\n';
    fs.writeFileSync(oldF, cleared(Date.now() - 60000)); as(OLD); await look(); assert.deepStrictEqual([await nowBeta(), ((c) => c === '' || c.startsWith(require('../lib/codes').fixed(OLD, was.cwd)))(channels.codeOf(OLD))], [TT, true], 'its own name (0.38.0; none while its folder is not known yet), not carried from the member');
    as(TT); await look();
    const T2 = uuid(94), f2 = path.join(path.dirname(oldF), T2 + '.jsonl'); as(T2); await look(); assert.strictEqual(await nowBeta(), TT, 'nothing written yet: not decided');
    fs.writeFileSync(f2, line({ type: 'mode' }) + '\n' + cleared(Date.now())); await look();
    assert.deepStrictEqual([await nowBeta(), channels.codeOf(T2)], [T2, codeB]);
  }
});

test('the first page: what this computer has, and a recommended plugin installed for you - nothing else', async () => {
  const raw = (pp, body, headers = {}) => new Promise((resolve) => {
    const b = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const q2 = http.request({ host: '127.0.0.1', port, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}, headers) }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, text: d })); });
    q2.on('error', (e) => resolve({ status: e.code })); if (b) q2.write(b); q2.end();
  });
  // ── the first page: what this computer has (lib/setup.js); a recommended plugin installed for you, nothing else ──
  for (const a of ['GET /api/setup', 'POST /api/setup/install']) asked.add(a);
  { const st = JSON.parse((await raw('/api/setup')).text), all = st.groups.flatMap((g) => g.items);
    assert.deepStrictEqual(st.groups.map((g) => g.key), ['need', 'core', 'more', 'connect']);
    assert.strictEqual(all.find((x) => x.key === 'claude').detail, '目前 2.1.330');
    assert.deepStrictEqual([all.find((x) => x.key === 'cc-statusline').state, all.find((x) => x.key === 'harness').state, all.find((x) => x.key === 'goal2').state], ['missing', 'ok', 'ok'], 'as installed (the test has harness and goal2)');
    assert.strictEqual(st.ready, false);
    assert.deepStrictEqual(st.used, { goals: 0 }, 'things handed to goal2 (none here) - a first step the first page ticks'); }
  assert.strictEqual((await raw('/api/setup/install', { plugin: 'cc-statusline' })).status, 200);
  assert.ok(setupRuns.includes('plugin install cc-statusline@fulin-plugins --scope user'), setupRuns.join(' | '));
  for (const bad of [{ plugin: 'evil' }, { plugin: {} }, {}]) assert.strictEqual((await raw('/api/setup/install', bad)).status, 400, JSON.stringify(bad));
  assert.strictEqual(setupRuns.filter((x) => x.startsWith('plugin install')).length, 1, 'only a name on the list is installed');
});

test('the mic: what was heard is tidied as it comes; through tailscale serve the device behind it is checked, Funnel never gets in', async () => {
  const seen = [], tidyCalls = [], tidyCtx = [], openaiCalls = [];
  // a stand-in for OpenAI's transcription: what it was sent, and an answer
  const fakeOpenAI = async (url, o) => { openaiCalls.push({ url, auth: o.headers.authorization, form: o.body }); return { ok: true, status: 200, json: async () => ({ text: 'git commit 一下', languages: [{ code: 'zh' }] }) }; };
  const tidy = {
    warm: () => tidyCalls.push('warm'),
    run: async (text, onDelta, context) => { tidyCalls.push(text); if (context) tidyCtx.push(context); if (text === 'bad') return { ok: false, error: '整理失敗' };
      if (text === '不照教的') return { ok: true, text: '幫我⟦哥特→哥德⟧ commit，哥特 push', ms: 800 };   // (given 哥特 → git, and not keeping to it)
      onDelta('我想'); onDelta('我想看。'); return { ok: true, text: '我想看。', ms: 900 }; },
  };
  const gate = { info: { ok: true, name: 'me.tail.ts.net' }, allows: async (a) => { seen.push(a); return a === '127.0.0.1' || a === '100.70.0.2' || a === OWN; }, refresh: async () => {} };
  const OWN = Object.values(require('os').networkInterfaces()).flat().map((i) => i.address).find((a) => /^\d/.test(a) && !a.startsWith('127.')), aloud = [], edgeVoice = { can: () => true, warm() {}, say: async (t) => { aloud.push(t); return { ok: true }; } };
  // a stand-in for this computer's Whisper (lib/whisper.js): what it was asked
  const wh = { warm: 0, stop: 0, touch: 0, probes: [], tx: [], fail: false };
  const whisper = { probe: async (again) => { wh.probes.push(!!again); return { ok: true, version: '1.2.1', cuda: 1, models: ['large-v3'], python: 'C:/Python/python.exe', bin: 'python', args: [] }; },
    warm: async () => { wh.warm++; }, stop: () => { wh.stop++; }, touch: () => { wh.touch++; }, status: () => ({ state: wh.warm ? 'ready' : 'off', error: '', info: null }),
    transcribe: async (audio, ext, words) => { wh.tx.push({ bytes: audio.length, ext, words }); return wh.fail ? { ok: false, error: '轉文字失敗：CUDA out of memory' } : { ok: true, text: '請幫我跑 unit test', ms: 900 }; } };
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, gate, tidy, whisper, edgeVoice, servedUrl: async () => 'https://me.tail.ts.net/', fetch: fakeOpenAI });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const raw = (pp, body, headers = {}) => new Promise((resolve) => {
    const b = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const q2 = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}, headers) }, (res) => { let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, text: d })); });
    q2.on('error', (e) => resolve({ status: e.code })); if (b) q2.write(b); q2.end();
  });
  asked.add('POST /api/tidy/warm'); asked.add('POST /api/tidy');
  assert.strictEqual((await raw('/api/tidy/warm', {})).status, 200);
  const t = await raw('/api/tidy', { text: '呃 我想 看' });
  assert.deepStrictEqual(t.text.trim().split('\n').map((l) => JSON.parse(l)), [{ d: '我想' }, { d: '我想看。' }, { done: true, text: '我想看。', ms: 900 }], 'the words as they come, then the whole');
  assert.deepStrictEqual(JSON.parse((await raw('/api/tidy', { text: 'bad' })).text.trim()), { error: '整理失敗' });
  assert.strictEqual((await raw('/api/tidy', { text: '  ' })).status, 400);
  assert.strictEqual((await raw('/api/tidy', { text: 'x'.repeat(4001) })).status, 400);
  assert.deepStrictEqual(tidyCalls, ['warm', '呃 我想 看', 'bad']);
  // the conversation it was said in, passed on - bounded
  await raw('/api/tidy', { text: '哥特', context: { title: 't'.repeat(300), folder: 'repo', recent: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'x'.repeat(900)] } });
  // and this person's own words and corrections go with it (lib/vocab.js)
  const withTitle = tidyCtx.find((c) => c.title);
  await raw('/api/tidy', { text: '舊頁籤', context: { title: '草稿：秘密', folder: 'repo' } }); assert.deepStrictEqual([tidyCtx[tidyCtx.length - 1].title, tidyCtx[tidyCtx.length - 1].folder], ['', 'repo'], 'what is typed and not sent, from a page opened before 0.114.3: not passed on');
  assert.ok(Array.isArray(withTitle.words) && Array.isArray(withTitle.fixes), 'the words and corrections given to the tidying');
  assert.ok(tidyCtx.every((c) => Array.isArray(c.words)), 'with no conversation context too');
  await raw('/api/tidy', { text: '原話', context: { alts: [['a', 'b'], 'not a list'] } });
  assert.deepStrictEqual(tidyCtx[tidyCtx.length - 1].alts, [['a', 'b'], []], "the recognizer's other guesses, bounded");
  // ── the mic's own words: a project's (the conversation's folder), kept in this person's board folder ──
  for (const a of ['GET /api/vocab', 'GET /api/vocab/terms', 'POST /api/vocab', 'POST /api/voice/key', 'POST /api/transcribe']) asked.add(a);
  assert.strictEqual(JSON.parse((await raw('/api/vocab', { cwd: WORK, add: 'dapfe' })).text).ok, true);
  const learned = JSON.parse((await raw('/api/vocab', { cwd: WORK, learn: { given: '幫我哥特 commit', sent: '幫我 git commit' } })).text);
  assert.deepStrictEqual(learned.learned, [{ heard: '哥特', meant: 'git' }]);
  const list = JSON.parse((await raw('/api/vocab?cwd=' + enc(WORK))).text);
  assert.deepStrictEqual([list.words.map((w) => w.term), list.fixes.map((f) => f.heard + '>' + f.meant), list.engine, list.openaiKey, list.cwd], [['dapfe', 'git'], ['哥特>git'], 'browser', false, WORK]);
  const Vocab = require('../lib/vocab');
  assert.ok(Vocab.fileFor(WORK).startsWith(path.join(CLAUDE, 'session-board', 'vocab')) && fs.existsSync(Vocab.fileFor(WORK)), "the project's own, in this person's board folder");
  assert.ok(!fs.existsSync(path.join(CLAUDE, 'session-board', 'vocab.json')), 'not one for every folder');
  assert.deepStrictEqual(JSON.parse((await raw('/api/vocab/terms?cwd=' + enc(WORK + path.sep))).text).terms.slice(0, 2), ['dapfe', 'git'], 'the same folder however written: the same words');
  assert.deepStrictEqual(JSON.parse((await raw('/api/vocab/terms')).text).terms, [], 'no conversation, no folder: no words');
  assert.strictEqual((await raw('/api/vocab', { add: 'x' })).status, 400, 'nowhere to keep it');
  assert.strictEqual((await raw('/api/vocab', { cwd: WORK })).status, 400);
  assert.strictEqual((await raw('/api/vocab', { cwd: path.join(WORK, 'nope'), add: 'x' })).status, 400, 'a folder the board does not know');
  // a correction written by you, and changed; only words taken in (an object is refused, not kept as [object Object])
  assert.strictEqual((await raw('/api/vocab', { cwd: WORK, fix: { heard: '普許', meant: 'push' } })).status, 200);
  assert.strictEqual((await raw('/api/vocab', { cwd: WORK, fix: { heard: '普許', meant: 'git push', was: { heard: '普許', meant: 'push' } } })).status, 200);
  for (const bad of [{ fix: { heard: {}, meant: 'git' } }, { fix: 'x' }, { fix: { heard: 'a', meant: 'b', was: { heard: 1 } } }, { fix: { heard: 'a', meant: 'b', was: null } }, { unlearn: { heard: [], meant: 'x' } }, { learn: { given: {}, sent: 'x' } }]) assert.strictEqual((await raw('/api/vocab', Object.assign({ cwd: WORK }, bad))).status, 400, JSON.stringify(bad));
  assert.deepStrictEqual(JSON.parse((await raw('/api/vocab?cwd=' + enc(WORK))).text).fixes.map((f) => f.heard + '>' + f.meant).sort(), ['哥特>git', '普許>git push']);
  assert.strictEqual((await raw('/api/vocab', { cwd: WORK, unlearn: { heard: '普許', meant: 'git push' } })).status, 200);
  // each correction says the recognizer it was learned with (the one chosen: the browser here); the tidying is given the
  // one listening now's and yours - not one learned with Whisper (asked 2026-12-03)
  assert.deepStrictEqual(JSON.parse((await raw('/api/vocab?cwd=' + enc(WORK))).text).fixes.map((f) => [f.heard, f.by, f.mine]), [['哥特', ['browser'], false]]);
  Vocab.remember([{ heard: 'Crown', meant: 'cron' }], Vocab.fileFor(WORK), 'local');
  await raw('/api/tidy', { text: '跑 Crown', context: { cwd: WORK, title: 'by-engine' } });
  const byEngine = tidyCtx.find((c) => c.title === 'by-engine');
  assert.deepStrictEqual(byEngine.fixes.map((f) => f.heard), ['哥特'], "the browser listening: Whisper's Crown not given");
  assert.ok(byEngine.words.includes('cron'), 'what it was put right to: still a word to listen for');
  // the corrections taught that it did not keep to go with the result, for the page to offer (lib/vocab.js notKept): its
  // words as it made them - not put in blindly (asked 2026-12-08: 「還是要根據語意來做分析套用」)
  const told = (await raw('/api/tidy', { text: '不照教的', context: { cwd: WORK } })).text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(told[told.length - 1], { done: true, text: '幫我⟦哥特→哥德⟧ commit，哥特 push', ms: 800, taught: [{ heard: '哥特', meant: 'git', got: '哥德', kind: 'changed' }, { heard: '哥特', meant: 'git', got: '哥特', kind: 'left' }] });
  // one taught that is not among the 40 Claude is given as a hint is looked for all the same (review 2026-12-08)
  const many = Array.from({ length: 45 }, (_, n) => ({ heard: '詞' + n + '號', meant: 'w' + n }));
  for (let i = 0; i < 6 && Vocab.fixes(40, Vocab.fileFor(WORK), 'browser').some((f) => f.heard === '哥特'); i++) for (let k = 0; k < many.length; k += 20) Vocab.remember(many.slice(k, k + 20), Vocab.fileFor(WORK), 'browser');   // (20 at a time: remember takes no more)
  assert.ok(!Vocab.fixes(40, Vocab.fileFor(WORK), 'browser').some((f) => f.heard === '哥特'), 'not among the 40 given as a hint');
  const past40 = (await raw('/api/tidy', { text: '不照教的', context: { cwd: WORK } })).text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(past40[past40.length - 1].taught.map((t) => t.heard + '>' + t.got), ['哥特>哥德', '哥特>哥特']);
  for (const f of many) Vocab.unlearn(f.heard, f.meant, Vocab.fileFor(WORK));
  const loose = (await raw('/api/tidy', { text: '不照教的' })).text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(loose[loose.length - 1], { done: true, text: '幫我⟦哥特→哥德⟧ commit，哥特 push', ms: 800 }, "no conversation, no project: no corrections of anybody's");
  Vocab.unlearn('Crown', 'cron', Vocab.fileFor(WORK));
  // the OpenAI key: checked, kept, never answered back
  assert.strictEqual((await raw('/api/transcribe', { audio: 'AAAA', mime: 'audio/webm' })).status, 409, 'no key yet');
  assert.strictEqual((await raw('/api/voice/key', { key: 'not-a-key' })).status, 400);
  const key = 'sk-' + 'x'.repeat(40);
  assert.deepStrictEqual(JSON.parse((await raw('/api/voice/key', { key })).text), { ok: true, set: true });
  assert.ok(!(await raw('/api/vocab?cwd=' + enc(WORK))).text.includes(key), 'never sent back');
  // the transcription: the recording, the words as keywords, both languages, the conversation as the prompt
  assert.strictEqual((await raw('/api/transcribe', { audio: 'AAAA', mime: 'video/x-evil' })).status, 400);
  const tr = await raw('/api/transcribe', { audio: Buffer.from('fake audio').toString('base64'), mime: 'audio/webm;codecs=opus', context: { sid: T1, cwd: WORK, title: '發版', folder: 'repo' } });
  assert.deepStrictEqual(JSON.parse(tr.text), { ok: true, text: 'git commit 一下' });
  const sentForm = openaiCalls[0].form;
  assert.strictEqual(sentForm.get('prompt'), '對話：發版 / repo');
  await raw('/api/transcribe', { audio: Buffer.from('fake audio').toString('base64'), mime: 'audio/webm', context: { title: '暫存：秘密', folder: 'repo' } }); assert.strictEqual(openaiCalls.pop().form.get('prompt'), '對話：repo', 'typed and not sent: not sent to OpenAI');
  assert.strictEqual(openaiCalls[0].url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.strictEqual(openaiCalls[0].auth, 'Bearer ' + key);
  assert.strictEqual(sentForm.get('model'), 'gpt-transcribe');
  assert.ok(sentForm.getAll('keywords[]').includes('dapfe') && sentForm.getAll('keywords[]').includes('git'));
  assert.deepStrictEqual(sentForm.getAll('languages[]'), ['zh', 'en']);
  assert.strictEqual(sentForm.get('prompt'), '對話：發版 / repo');
  assert.strictEqual(sentForm.get('file').name, 'speech.webm');
  assert.deepStrictEqual(JSON.parse((await raw('/api/voice/key', { key: '' })).text), { ok: true, set: false }, 'taken away');
  // ── 這台電腦的 Whisper (voiceEngine local; asked 2026-12-03) ──
  for (const a of ['GET /api/voice/local', 'POST /api/voice/warm']) asked.add(a);
  const lw = JSON.parse((await raw('/api/voice/local')).text);
  assert.deepStrictEqual([lw.available, lw.cuda, lw.models, lw.choices.precisions, lw.choices.idle], [true, 1, ['large-v3'], ['int8', 'float16', 'cpu'], [1, 5, 15, 30, 60, 0]]);
  await raw('/api/voice/local?again=1'); assert.deepStrictEqual(wh.probes, [false, true], 'again=1: Python asked anew');
  assert.deepStrictEqual(JSON.parse((await raw('/api/voice/warm', {})).text), { ok: true, skipped: true }, 'not the one that hears: nothing loaded');
  assert.strictEqual(wh.warm, 0);
  assert.strictEqual((await raw('/api/transcribe', { audio: 'AAAA', mime: 'audio/webm' })).status, 409, 'still the browser, and no OpenAI key: refused as before');
  for (const bad of [{ whisperModel: 'huge' }, { whisperPrecision: 'fp32' }, { whisperIdleMin: 7 }, { whisperIdleMin: '5' }, { voiceEngine: 'whisper' }]) assert.strictEqual((await raw('/api/config', bad)).status, 400, JSON.stringify(bad));
  try {
    assert.strictEqual((await raw('/api/config', { voiceEngine: 'local', whisperPrecision: 'float16', whisperIdleMin: 15 })).status, 200);
    assert.strictEqual(wh.stop, 1, 'the precision changed: the loaded model let go');
    assert.deepStrictEqual(JSON.parse((await raw('/api/vocab?cwd=' + enc(WORK))).text).whisper, { model: 'large-v3', precision: 'float16', idleMin: 15, status: { state: 'off', error: '', info: null } });
    assert.deepStrictEqual(JSON.parse((await raw('/api/voice/warm', {})).text).ok, true); assert.strictEqual(wh.warm, 1, 'pressed: loading while you speak');
    // written out here: no OpenAI key needed, the project's words given, nothing sent to OpenAI
    const before = openaiCalls.length;
    const lt = await raw('/api/transcribe', { audio: Buffer.from('fake audio').toString('base64'), mime: 'audio/mp4', context: { sid: T1, cwd: WORK } });
    assert.deepStrictEqual(JSON.parse(lt.text), { ok: true, text: '請幫我跑 unit test', ms: 900 });
    assert.deepStrictEqual([wh.tx[0].bytes, wh.tx[0].ext, wh.tx[0].words.includes('dapfe'), openaiCalls.length], [10, 'mp4', true, before]);
    wh.fail = true;
    const lf = await raw('/api/transcribe', { audio: 'AAAA', mime: 'audio/webm' });
    assert.deepStrictEqual([lf.status, JSON.parse(lf.text).error], [502, '轉文字失敗：CUDA out of memory']);
    assert.strictEqual((await raw('/api/transcribe', { audio: 'AAAA', mime: 'video/x-evil' })).status, 400, 'its format checked the same');
    assert.strictEqual((await raw('/api/config', { whisperIdleMin: 0 })).status, 200);
    assert.deepStrictEqual([wh.stop, wh.touch], [1, 1], 'the idle time changed while loaded: counted anew, not let go');
  } finally {
    await raw('/api/config', { voiceEngine: 'browser', whisperPrecision: 'int8', whisperIdleMin: 5 });
  }
  assert.strictEqual(wh.stop, 2, 'switched away from it: let go');
  assert.deepStrictEqual([withTitle.title.length, withTitle.folder, withTitle.recent.length, withTitle.recent[5].length], [200, 'repo', 6, 600]);
  // through tailscale serve: from 127.0.0.1, the device in x-forwarded-for - that device is what the gate is asked about
  const serveH = (ip) => ({ host: 'me.tail.ts.net', 'x-forwarded-for': ip, 'tailscale-user-login': 'me@x' });
  const cfg = require('../lib/config'); const was = cfg.value('remoteTailscale', false);
  cfg.setValue('remoteTailscale', false); seen.length = 0;
  assert.strictEqual((await raw('/api/ping', undefined, serveH('100.70.0.2'))).status, 403, 'switched off: not even your phone, though serve is still set up');
  assert.deepStrictEqual(seen, [], 'refused before the device is asked about');
  cfg.setValue('remoteTailscale', true);
  assert.strictEqual((await raw('/api/ping', undefined, serveH('100.70.0.2'))).status, 200, 'your phone through https');
  assert.strictEqual((await raw('/api/ping', undefined, serveH('100.70.0.3'))).status, 403, 'a device not yours');
  assert.deepStrictEqual(seen, ['100.70.0.2', '100.70.0.3']);
  assert.strictEqual((await raw('/api/ping', undefined, Object.assign(serveH('100.70.0.2'), { host: 'me.tail.ts.net:8444' }))).status, 200, 'served on another https port: the name with its port');
  assert.strictEqual((await raw('/api/ping', undefined, Object.assign(serveH('100.70.0.2'), { host: 'other.tail.ts.net:8444' }))).status, 403, 'another name with a port');
  seen.length = 0;
  assert.strictEqual((await raw('/api/ping', undefined, { host: 'other.tail.ts.net', 'x-forwarded-for': '100.70.0.2' })).status, 403, 'another name');
  assert.strictEqual((await raw('/api/ping', undefined, { host: 'me.tail.ts.net' })).status, 403, 'the https name without serve: not taken');
  // Funnel (the internet) is refused whatever else it carries
  assert.strictEqual((await raw('/api/ping', undefined, Object.assign(serveH('100.70.0.2'), { 'tailscale-funnel-request': '?1' }))).status, 403);
  // from the phone through https, what happens on this screen is refused
  const scr = await raw('/api/pick-folder', {}, serveH('100.70.0.2'));
  assert.strictEqual(scr.status, 403, scr.text);
  // the secretary read aloud by the Edge on this computer: for a page on this computer, by its https address too; never for the phone
  for (const [ip, here] of [[OWN, true], ['100.70.0.2', false]]) { if (!ip) continue;
    const n = await raw('/api/secretary/news', { peek: true }, serveH(ip)); assert.strictEqual(n.status, 200, n.text); assert.strictEqual(JSON.parse(n.text).cloud, here ? 'here' : '');
    aloud.length = 0; const s = await raw('/api/secretary/say', { text: '你好', voice: 'zh-TW-HsiaoChenNeural' }, serveH(ip)); assert.strictEqual(s.status, here ? 200 : 409, s.text); assert.deepStrictEqual(aloud, here ? ['你好'] : []); }
  assert.strictEqual(JSON.parse((await raw('/api/config')).text).httpsUrl, 'https://me.tail.ts.net/', 'switched on: the https address for the phone');
  cfg.setValue('remoteTailscale', false);
  // and the settings name the https address for the phone
  assert.strictEqual(JSON.parse((await raw('/api/config')).text).httpsUrl, '', 'only while reaching it through Tailscale is on');
  cfg.setValue('remoteTailscale', was);
  s2.close();
});

test('「有新版本，點我更新」 restart: only onto a newer version, never under a working conversation, by a detached helper that outlives the board', async () => {
  const VERSION = require('../.claude-plugin/plugin.json').version;
  const spawned = [], exited = []; let shut = 0, busy = [];
  const ch = Object.create(channels); ch.active = () => busy; ch.shutdown = () => { shut++; };
  const newer = tmpDir('sb-newer-'); fs.mkdirSync(path.join(newer, '.claude-plugin')); fs.writeFileSync(path.join(newer, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '99.0.0' }));
  const mk = async (boardRoot) => {
    const o = Object.assign({}, out, { spawn: (bin, args, opts) => { spawned.push({ bin, args, opts }); const e = new (require('events'))(); e.unref = () => {}; setImmediate(() => e.emit('spawn')); return e; }, exit: (c) => exited.push(c) });
    const pp = await freePort(); const s = createServer(TOKEN, pp, { channels: ch, noTimers: true, noSchedules: true, out: o, restartCheck: async () => '', boardRoot });
    await new Promise((r) => s.listen(pp, '127.0.0.1', r));
    const call = (body) => new Promise((resolve) => { const b = Buffer.from(JSON.stringify(body)); const q = http.request({ host: '127.0.0.1', port: pp, path: '/api/restart', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); q.end(b); });
    return { s, call };
  };
  asked.add('POST /api/restart');
  // the same version installed: nothing restarted
  const a = await mk(path.join(__dirname, '..'));
  assert.deepStrictEqual((await a.call({ onlyIfNewer: true })).json, { ok: true, restarted: false, version: VERSION });
  a.s.close();
  // a newer one, but a conversation working: refused, and it is named
  const b = await mk(newer);
  busy = [{ sessionId: 'x', title: '還在跑的', status: 'busy', tasks: 0 }];
  const r1 = await b.call({ onlyIfNewer: true });
  assert.deepStrictEqual([r1.status, r1.json.active[0].title, r1.json.newest], [409, '還在跑的', '99.0.0']);
  assert.deepStrictEqual([spawned.length, shut, exited.length], [0, 0, 0], 'nothing started or stopped');
  // nothing working: the helper is started detached from the newer folder, told to wait for this process, then the board ends
  busy = [];
  const r2 = await b.call({ onlyIfNewer: true });
  assert.deepStrictEqual(r2.json, { ok: true, restarted: true, from: VERSION, to: '99.0.0' });
  const MARK = require('../lib/keepalive').RESTARTING;
  assert.ok(fs.existsSync(MARK), 'marked restarting: the keep-alive task does not start the old one in between (for a while only)');
  assert.strictEqual(spawned.length, 0, 'the helper not yet: first looked at once more');
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(spawned[0].args[0], path.join(newer, 'scripts', 'start.js'));
  assert.deepStrictEqual(spawned[0].args.slice(1, 3), ['--after', String(process.pid)]);
  assert.ok(spawned[0].opts.detached === true && spawned[0].opts.stdio === 'ignore', 'detached: it outlives the board');
  assert.ok(spawned[0].opts.env, 'told what it was started with (boardEnv, bootconfig.test.js)');
  assert.deepStrictEqual([shut, exited], [1, [0]], 'then the board ends');
  // a conversation that began working in the moment before it ends: called off, the mark taken away, and no helper left
  // behind waiting for this process to end (it would start the board again after any later stop - review 2026-12-05)
  const r3 = await b.call({ onlyIfNewer: true });
  assert.strictEqual(r3.json.restarted, true);
  busy = [{ sessionId: 'y', title: '剛開始做', status: 'busy', tasks: 0 }];
  await new Promise((r) => setTimeout(r, 400));
  assert.deepStrictEqual([spawned.length, shut, exited.length, fs.existsSync(MARK)], [1, 1, 1, false], 'not cut, not ended, nothing started');
  busy = [];
  b.s.close();
  // an older board installed than the one running: never gone back to (its start.js would not know --after)
  const older = tmpDir('sb-older-'); fs.mkdirSync(path.join(older, '.claude-plugin')); fs.writeFileSync(path.join(older, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '0.0.1' }));
  const c = await mk(older);
  assert.deepStrictEqual((await c.call({ onlyIfNewer: true })).json, { ok: true, restarted: false, version: VERSION });
  const r4 = await c.call({});
  assert.deepStrictEqual([r4.status, r4.json.newest], [409, '0.0.1']);
  assert.strictEqual(spawned.length, 1, 'nothing more started');
  // a check made while another board version was running: not shown, asked again
  const cfg = require('../lib/config');
  cfg.setValue('autoState', { check: { day: '2026-11-20', at: 1, ok: true, behind: [{ name: 'x' }], board: { running: '0.0.1', newest: '0.0.2' }, need: true } });
  const au = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: c.s.address().port, path: '/api/auto', headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (x) => { d += x; }); res.on('end', () => resolve(JSON.parse(d))); }));
  assert.strictEqual(au.check, null, 'not shown');
  assert.ok((cfg.value('autoState', {}) || {}).check, 'a read changes nothing (the next round asks again: lib/auto.js)');
  c.s.close();
});

// Measured 2026-12-24, 97 conversations: /api/stats took 205 to 409 ms every time and the board answered nothing else
// meanwhile - not for the one conversation's figures (a few small files) but because looking one conversation up threw
// the kept list away and built all of it again. The page asks /api/stats every 6 seconds while a conversation is open.
test('reading one conversation (its messages, figures, compactions, a step, a picture) does not build the whole list again', async () => {
  const was = channels.list; let built = 0;
  channels.list = function () { built++; return was.apply(this, arguments); };   // (asked once each time the list is built: sessions() in server.js)
  try {
    // one that is on the list now, whichever it is (the tests before this one end and make conversations)
    const on = (await get('/api/sessions')).json.sessions.filter((x) => !x.notStarted).map((x) => x.sessionId);
    assert.ok(on.length >= 1, 'a conversation on the list'); const A = on[0], B = on[on.length - 1];
    // (the list is kept for a second: asked for just before each read, so that second is not over by the read - a
    // read of its own may take long on a busy computer, the changes ask git)
    const reads = ['/api/stats?sid=' + A, '/api/messages?sid=' + A, '/api/compactions?sid=' + A, '/api/tool?sid=' + A + '&id=none', '/api/image?sid=' + A + '&id=nope&i=0', '/api/changes?sid=' + A, '/api/stats?sid=' + B];
    const again = [];
    for (const p of reads) {
      assert.strictEqual((await get('/api/sessions')).status, 200);
      const n0 = built, r = await get(p);
      assert.notStrictEqual(r.status, 500, p); again.push(built - n0);
    }
    assert.deepStrictEqual(again, reads.map(() => 0), 'seven reads of conversations on the list: the list not built again for any');
    // the files a message names, checked (asked with POST, but a read)
    assert.strictEqual((await get('/api/sessions')).status, 200);
    const n1 = built;
    assert.strictEqual((await post('/api/files/check', { sessionId: A, paths: ['note.md'] })).status, 200);
    assert.strictEqual(built - n1, 0, 'nor for the files a message names');
    // one not on the kept list (made a moment ago, or not there at all): the list is built again before it is said to be missing
    assert.strictEqual((await get('/api/sessions')).status, 200);
    const n2 = built;
    assert.strictEqual((await get('/api/stats?sid=' + uuid(99))).status, 404);
    assert.ok(built - n2 > 0, 'not found on the kept list: looked for once more on a new one');
  } finally { channels.list = was; }
});

// Measured 2026-12-24: one asked right after another took 6.6 s each, two asked together came back at 7.7 and 13.9 s.
// What it kept was timed from when the build began, so a build longer than the 2.5 seconds it is kept for was never
// found again: each request built its own, one after the other, the board answering nothing else meanwhile.
test('the war room\'s answer is kept from when it was done: asked again right after a slow build, it is not built again; and it reads no transcript', async () => {
  const W = require('../lib/warroom'), build = W.build, now = Date.now; let built = 0, said = null;
  // (a build that "took" 3 seconds: the clock is 3 seconds on from inside it)
  W.build = function (list, o) { built++; said = o; const r = build.apply(this, arguments); Date.now = () => now() + 3000; return r; };
  try {
    await post('/api/seen', { sessionId: T1 });   // (anything that changes a conversation: what was kept is thrown away)
    const a = await get('/api/warroom'), b = await get('/api/warroom');
    assert.deepStrictEqual([a.status, b.status, built], [200, 200, 1], 'the second one is given what the first built');
    assert.strictEqual(said.only, 'usage', 'only what the page draws is asked for (lib/warroom.js: no transcript opened)');
    assert.deepStrictEqual([Array.isArray(a.json.usage), a.json.live, a.json.turns, 'quota' in a.json], [true, [], [], true]);
  } finally { W.build = build; Date.now = now; }
});

// Measured 2026-12-24: each GET /api/config ran schtasks.exe and reg.exe before it answered (about 50 and 33 ms, the
// board answering nothing else meanwhile), and every open page asks it once a minute; /api/system-jobs ran schtasks.exe too.
test('whether the keep-alive task and the notification click are set up is looked at once a minute, and again at once after their switch is pressed', async () => {
  const k = out.Keepalive.isOn, n = out.Notify.isRegistered, keepWas = out._keep; let ks = 0, ns = 0, reg = false;
  out.Keepalive.isOn = () => { ks++; return !!out._keep; }; out.Notify.isRegistered = () => { ns++; return reg; };
  const job = async () => (await get('/api/system-jobs')).json.jobs.find((x) => x.key === 'keepalive').on;
  try {
    await post('/api/config', { keepAlive: false, notify: true });   // (each switch pressed: looked at anew from here - the answer to it says the click, and that look is the minute's one)
    assert.deepStrictEqual([ks, ns], [0, 1]);
    for (let i = 0; i < 3; i++) assert.deepStrictEqual([(await get('/api/config')).json.keepAlive, (await get('/api/config')).json.notifyClick], [false, false]);
    for (let i = 0; i < 3; i++) assert.strictEqual(await job(), false);
    assert.deepStrictEqual([ks, ns], [1, 1], 'six looks at the settings and three at the jobs: each asked of Windows once');
    // the switch pressed: what is said next is as it is now, not as it was a moment ago
    assert.strictEqual((await post('/api/config', { keepAlive: true })).status, 200);
    assert.deepStrictEqual([(await get('/api/config')).json.keepAlive, await job()], [true, true], 'said at once after the switch');
    reg = true;
    assert.strictEqual((await post('/api/config', { notify: true })).json.notifyClick, true, 'the answer to the switch itself says it as it is now');
    assert.strictEqual((await get('/api/config')).json.notifyClick, true);
  } finally { out.Keepalive.isOn = k; out.Notify.isRegistered = n; await post('/api/config', { keepAlive: !!keepWas }); out._keep = keepWas; }
});

test('restart asked from a conversation (asked 2026-12-05: 「不要被你自己卡住」): its own background work is not in the way; whenIdle waits on the board, not on a script', async () => {
  const VERSION = require('../.claude-plugin/plugin.json').version;
  const spawned = [], exited = []; let shut = 0, busy = [];
  const ch = Object.create(channels); ch.active = () => busy; ch.shutdown = () => { shut++; };
  const root = (v) => { const d = tmpDir('sb-rs-'); fs.mkdirSync(path.join(d, '.claude-plugin')); fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: v })); return d; };
  const mk = async (boardRoot, extra) => {
    const o = Object.assign({}, out, { spawn: (bin, args, opts) => { spawned.push({ bin, args, opts }); const e = new (require('events'))(); e.unref = () => {}; setImmediate(() => e.emit('spawn')); return e; }, exit: (c) => exited.push(c) });
    const pp = await freePort(); const s = createServer(TOKEN, pp, Object.assign({ channels: ch, noTimers: true, noSchedules: true, out: o, restartCheck: async () => '', boardRoot, restartPollMs: 40, restartWaitMs: 2000 }, extra || {}));
    await new Promise((r) => s.listen(pp, '127.0.0.1', r));
    const post = (p, body) => new Promise((resolve) => { const b = Buffer.from(JSON.stringify(body)); const q = http.request({ host: '127.0.0.1', port: pp, path: p, method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); q.end(b); });
    const call = (body) => post('/api/restart', body);
    const ping = () => new Promise((resolve) => http.get({ host: '127.0.0.1', port: pp, path: '/api/ping' }, (res) => { let d = ''; res.on('data', (x) => { d += x; }); res.on('end', () => resolve(JSON.parse(d))); }));
    return { s, call, post, ping };
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const MARK = require('../lib/keepalive').RESTARTING;
  const b = await mk(root('99.0.0'));
  try {
    // the asking conversation, its reply over, with background work (what held the restart back for 12 minutes): not in the way
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }];
    assert.strictEqual((await b.call({ onlyIfNewer: true })).status, 409, 'not named as the one asking: in the way, as before');
    const r1 = await b.call({ onlyIfNewer: true, from: 'me' });
    assert.deepStrictEqual([r1.status, r1.json.restarted], [200, true]);
    await wait(400);
    assert.deepStrictEqual([spawned.length, shut, exited], [1, 1, [0]], 'restarted, though its background work was still going');
    // still in its reply (cut, the reply is lost), or another one working: in the way; with whenIdle the board waits itself
    busy = [{ sessionId: 'me', title: '我自己', status: 'busy', tasks: 0 }, { sessionId: 'other', title: '別人', status: 'background', tasks: 2 }];
    const r2 = await b.call({ sameToo: true, whenIdle: true, from: 'me' });
    assert.deepStrictEqual([r2.status, r2.json.queued, r2.json.active.map((a) => a.sessionId)], [202, true, ['me', 'other']]);
    assert.strictEqual((await b.ping()).restartQueued, true, 'said by the ping, nothing about who');
    await wait(200);
    assert.strictEqual(spawned.length, 1, 'nothing started while they work');
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }, { sessionId: 'other', title: '別人', status: 'background', tasks: 2 }];
    await wait(200);
    assert.strictEqual(spawned.length, 1, 'the other one still has work going: waited for');
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }];   // its reply over, the other done
    await wait(700);
    assert.deepStrictEqual([spawned.length, shut, exited.length], [2, 2, 2], 'then restarted by the board itself');
    assert.strictEqual((await b.ping()).restartQueued, undefined);
    assert.ok(fs.existsSync(MARK));
    // asked again while it waits: joins it (both conversations, their replies over, are not in the way - review
    // 2026-12-05: the later one took the place of the first); a request refused takes nothing back
    busy = [{ sessionId: 'me', title: '我自己', status: 'busy', tasks: 0 }, { sessionId: 'you', title: '另一個', status: 'busy', tasks: 0 }];
    assert.strictEqual((await b.call({ whenIdle: true, from: 'me' })).status, 202);
    const j2 = await b.call({ whenIdle: true, from: 'you' });
    assert.deepStrictEqual([j2.status, j2.json.active.map((a) => a.sessionId)], [202, ['me', 'you']]);
    assert.strictEqual((await b.call({ onlyIfNewer: true })).status, 409);
    assert.strictEqual((await b.ping()).restartQueued, true, 'a refused request takes nothing back');
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }, { sessionId: 'you', title: '另一個', status: 'background', tasks: 1 }];
    await wait(700);
    assert.deepStrictEqual([spawned.length, exited.length], [3, 3], 'neither one\'s background work in the way');
    // called off in its last moment (one began working): no helper started, and waited for again - not dropped (review
    // 2026-12-05: /session-board had said it restarts by itself)
    busy = [{ sessionId: 'other', title: '別人', status: 'busy', tasks: 0 }];
    assert.strictEqual((await b.call({ whenIdle: true, from: 'me' })).status, 202);
    busy = [];
    await wait(150);
    busy = [{ sessionId: 'other', title: '別人', status: 'busy', tasks: 0 }];
    await wait(450);
    assert.deepStrictEqual([spawned.length, exited.length, (await b.ping()).restartQueued, fs.existsSync(MARK)], [3, 3, true, false], 'called off, waiting again');
    busy = [];
    await wait(700);
    assert.deepStrictEqual([spawned.length, exited.length, (await b.ping()).restartQueued], [4, 4, undefined], 'restarted once it was done');
    // given up after its time
    busy = [{ sessionId: 'other', title: '別人', status: 'busy', tasks: 0 }];
    assert.strictEqual((await b.call({ whenIdle: true, from: 'me' })).status, 202);
    await wait(2300);
    assert.deepStrictEqual([spawned.length, (await b.ping()).restartQueued], [4, undefined], 'not restarted, no longer waiting');
    // without whenIdle: refused as before, nothing waits
    const r3 = await b.call({ from: 'me' });
    assert.deepStrictEqual([r3.status, (await b.ping()).restartQueued], [409, undefined]);
    // one waiting, called off (the page's button pressed again, 2026-12-25): no longer waiting, and not restarted when
    // the conversations are done; with none waiting it says so and changes nothing
    assert.strictEqual((await b.call({ onlyIfNewer: true, whenIdle: true })).status, 202, 'the page asks for it this way');
    asked.add('POST /api/restart/cancel');   // (asked of this test's own board, not through ask())
    const off = await b.post('/api/restart/cancel', {});
    assert.deepStrictEqual([off.status, off.json, (await b.ping()).restartQueued], [200, { ok: true, cancelled: true }, undefined]);
    busy = [];
    await wait(300);
    assert.strictEqual(spawned.length, 4, 'nothing restarted after it was called off');
    assert.deepStrictEqual((await b.post('/api/restart/cancel', {})).json, { ok: true, cancelled: false });
  } finally { busy = []; b.s.close(); }
  // sameToo: started again on the same version (/session-board: the code on disk now); never onto an older one
  const c = await mk(root(VERSION));
  try {
    assert.deepStrictEqual((await c.call({})).json, { ok: true, restarted: false, version: VERSION }, 'not asked: the same version is not restarted');
    const r4 = await c.call({ sameToo: true, from: 'me' });
    assert.deepStrictEqual([r4.status, r4.json.restarted, r4.json.to], [200, true, VERSION]);
  } finally { c.s.close(); }
  const d = await mk(root('0.0.1'));
  try { assert.strictEqual((await d.call({ sameToo: true, whenIdle: true })).status, 409, 'an older one: never'); } finally { d.s.close(); }
  // the board stopped (/api/shutdown) while a restart waits: it stays stopped (review 2026-12-05: the queued one could
  // start the helper in the stop's last 100 ms, and the helper would start the board again)
  await wait(400);   // the sameToo restart above ends its last 300 ms first (it counts in spawned / exited too)
  const e = await mk(root('99.0.0'));
  try {
    busy = [{ sessionId: 'other', title: '別人', status: 'busy', tasks: 0 }];
    assert.strictEqual((await e.call({ whenIdle: true, from: 'me' })).status, 202);
    const n = spawned.length, x = exited.length;
    assert.strictEqual((await e.post('/api/shutdown', { force: true })).status, 200);
    busy = [];
    await wait(500);
    assert.deepStrictEqual([spawned.length, exited.length, (await e.ping()).restartQueued], [n, x + 1, undefined], 'only the stop: no helper to start it again');
  } finally { busy = []; e.s.close(); }
  // stopped in a restart's last 300 ms: not left marked as restarting (review 2026-12-05)
  const g = await mk(root('99.0.0'));
  try {
    const n = spawned.length;
    assert.strictEqual((await g.call({ from: 'me' })).json.restarted, true);
    assert.ok(fs.existsSync(MARK));
    assert.strictEqual((await g.ping()).restarting, true, 'said by the ping in its last 300 ms (start.js watches it)');
    assert.strictEqual((await g.post('/api/shutdown', { force: true })).status, 200);
    await wait(500);
    assert.deepStrictEqual([spawned.length, fs.existsSync(MARK)], [n, false], 'no helper, no mark');
  } finally { g.s.close(); }
  // asked in another restart's last 300 ms: that one's background work is not named as in the way (review 2026-12-05: it
  // was, and the board restarted all the same)
  const h = await mk(root('99.0.0'));
  try {
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }];
    const n = spawned.length;
    assert.strictEqual((await h.call({ from: 'me' })).json.restarted, true);
    const r = await h.call({ whenIdle: true, from: 'you' });
    assert.deepStrictEqual([r.status, r.json.restarted], [200, true], 'the same restart');
    await wait(500);
    assert.strictEqual(spawned.length, n + 1, 'one restart');
    // and one working, in the way of both: told so, that one called off, this one waited for
    assert.strictEqual((await h.call({ from: 'me' })).json.restarted, true);
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }, { sessionId: 'you', title: '你', status: 'busy', tasks: 0 }];
    const r2 = await h.call({ whenIdle: true, from: 'you' });
    assert.deepStrictEqual([r2.status, r2.json.active.map((a) => a.sessionId)], [202, ['you']]);
    await wait(500);
    assert.deepStrictEqual([spawned.length, (await h.ping()).restartQueued], [n + 1, true], 'called off, waiting');
    busy = [{ sessionId: 'me', title: '我自己', status: 'background', tasks: 1 }, { sessionId: 'you', title: '你', status: 'background', tasks: 1 }];
    await wait(700);
    assert.deepStrictEqual([spawned.length, (await h.ping()).restartQueued], [n + 2, undefined], 'then restarted');
  } finally { busy = []; h.s.close(); }
  await wait(400);
});

test('phone notifications: the key to subscribe with, a phone taken on and off, a test sent to it', async () => {
  for (const x of ['GET /api/push', 'POST /api/push/subscribe', 'POST /api/push/remove', 'POST /api/push/test']) asked.add(x);
  const Push = require('../lib/push'), crypto = require('crypto');
  const file = path.join(tmpDir('sb-push-'), 'push.json'), sent = [];
  const pusher = new Push.Pusher({ file, send: async (sub, m) => { sent.push([sub.endpoint, m]); return { ok: true, status: 201 }; } });
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, pusher });
  await new Promise((r) => s2.listen(p2, '127.0.0.1', r));
  const call = (pp, body) => new Promise((resolve) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p2, path: pp, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ status: res.statusCode, json: j }); }); }); if (b) q.write(b); q.end(); });
  try {
    const g = await call('/api/push');
    assert.strictEqual(g.status, 200); assert.strictEqual(Push.unb64u(g.json.publicKey).length, 65); assert.deepStrictEqual(g.json.subs, []);
    const e = crypto.createECDH('prime256v1'); e.generateKeys();
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: { p256dh: Push.b64u(e.getPublicKey()), auth: Push.b64u(crypto.randomBytes(16)) } };
    const bad = await call('/api/push/subscribe', { sub: Object.assign({}, sub, { endpoint: 'https://example.com/x' }), name: 'x' });
    assert.deepStrictEqual([bad.status, bad.json.ok], [400, false], 'not a push service: refused');
    const ok = await call('/api/push/subscribe', { sub, name: 'iPhone' });
    assert.strictEqual(ok.json.ok, true);
    assert.deepStrictEqual((await call('/api/push')).json.subs.map((x) => x.name), ['iPhone']);
    const t = await call('/api/push/test', { id: ok.json.id });
    assert.strictEqual(t.json.ok, true); assert.deepStrictEqual(sent.map((x) => x[0]), [sub.endpoint]); assert.match(sent[0][1].body, /測試通知/);
    assert.strictEqual((await call('/api/push/remove', { id: ok.json.id })).json.ok, true);
    assert.deepStrictEqual((await call('/api/push')).json.subs, []);
  } finally { s2.close(); }
});

test('the https address for a phone: set up by the board, refused when port 443 passes something else on', async () => {
  asked.add('POST /api/remote/https');
  const Remote = require('../lib/remote');
  const runs = []; let status = {};
  const run = (exe, args, o, cb) => { runs.push(args.join(' ')); if (args[0] === 'serve' && args[1] === 'status') return cb(null, JSON.stringify(status), ''); if (args[0] === 'serve' && args[1] === '--bg') { status = { TCP: { '443': { HTTPS: true } }, Web: { 'pc.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:' + args[3].split(':').pop() } } } } }; return cb(null, '', ''); } cb(new Error('?'), '', ''); };
  const r = await Remote.serveHttps(4317, run);
  assert.deepStrictEqual(r, { ok: true, url: 'https://pc.ts.net/' });
  assert.ok(runs.includes('serve --bg --https=443 http://127.0.0.1:4317'), runs.join(' | '));
  assert.ok(!runs.some((x) => /funnel/i.test(x)), 'never Funnel');
  status = { TCP: { '443': { HTTPS: true } }, Web: { 'pc.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } }; runs.length = 0;
  const r2 = await Remote.serveHttps(4317, run);
  assert.strictEqual(r2.ok, false); assert.match(r2.error, /9000/); assert.ok(!runs.some((x) => x.startsWith('serve --bg')), 'another 443 left alone');
  // what is set up not known for certain: nothing changed (review: a failed or unreadable status was taken for none)
  for (const [what, fake] of [['failed', (exe, args, o, cb) => { runs.push(args.join(' ')); cb(new Error('x'), '', 'tailscale is not running'); }], ['not JSON', (exe, args, o, cb) => { runs.push(args.join(' ')); cb(null, 'No serve config', ''); }], ['443 a TCP forward', (exe, args, o, cb) => { runs.push(args.join(' ')); cb(null, JSON.stringify({ TCP: { '443': { TCPForward: '127.0.0.1:22' } } }), ''); }]]) {
    runs.length = 0; const r3 = await Remote.serveHttps(4317, fake);
    assert.strictEqual(r3.ok, false, what); assert.ok(!runs.some((x) => x.startsWith('serve --bg')), what + ': nothing set');
  }
  // one there already on another https port: that one, no 443 added
  runs.length = 0; const on8443 = (exe, args, o, cb) => { runs.push(args.join(' ')); cb(null, JSON.stringify({ TCP: { '8443': { HTTPS: true } }, Web: { 'pc.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4317' } } } } }), ''); };
  assert.deepStrictEqual(await Remote.serveHttps(4317, on8443), { ok: true, url: 'https://pc.ts.net:8443/' }); assert.ok(!runs.some((x) => x.startsWith('serve --bg')));
  // the tailnet has not let Serve on yet: Tailscale's own link handed on to press, not its words in a red line (2026-11-29)
  const notOn = (said) => (exe, args, o, cb) => (args[1] === 'status' ? cb(null, '{}', '') : cb(new Error('exit 1'), '', said));
  const e1 = await Remote.serveHttps(4317, notOn('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nUiNa6fSg921CNTRL\n'));
  assert.strictEqual(e1.ok, false); assert.strictEqual(e1.enableUrl, 'https://login.tailscale.com/f/serve?node=nUiNa6fSg921CNTRL');
  assert.match(e1.error, /到 Tailscale 開啟/); assert.ok(!e1.error.includes('://'), 'no bare address in the words');
  // only Tailscale's sign-in host is made a link; anything else stays words
  const e2 = await Remote.serveHttps(4317, notOn('see https://evil.example/f/serve?x=1'));
  assert.strictEqual(e2.enableUrl, undefined); assert.match(e2.error, /^Tailscale 沒有設好：/);
  // not signed in (/a/…): said as that; a full stop after the address is not part of it; look-alike hosts are words
  const e3 = await Remote.serveHttps(4317, notOn('To authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123.\n'));
  assert.deepStrictEqual([e3.enableUrl, e3.enableWord], ['https://login.tailscale.com/a/abc123', '到 Tailscale 登入']); assert.match(e3.error, /沒有登入/);
  const e4 = await Remote.serveHttps(4317, notOn('visit https://login.tailscale.com/admin/dns'));
  assert.deepStrictEqual([e4.enableWord, /沒有登入/.test(e4.error)], ['到 Tailscale 開啟', false], '/admin/ is a setting to switch on, not signing in');
  for (const bad of ['https://login.tailscale.com.evil.example/f/serve', 'https://login.tailscale.com@evil.example/f/serve']) assert.strictEqual((await Remote.serveHttps(4317, notOn('visit ' + bad))).enableUrl, undefined, bad);
  const p2 = await freePort(); const s2 = createServer(TOKEN, p2, { channels, noTimers: true, noSchedules: true, out, serveHttps: async (port) => ({ ok: true, url: 'https://pc.ts.net/', port }) });
  await new Promise((res) => s2.listen(p2, '127.0.0.1', res));
  try {
    const got = await new Promise((resolve) => { const b = Buffer.from('{}'); const q = http.request({ host: '127.0.0.1', port: p2, path: '/api/remote/https', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) })); }); q.write(b); q.end(); });
    assert.deepStrictEqual([got.status, got.json.url, got.json.port], [200, 'https://pc.ts.net/', p2]);
  } finally { s2.close(); }
});

test('who is signed in: /api/accounts shows the email and plan of each Claude account and of Codex (lib/whoami.js, 2026-12-14)', async () => {
  const asked = [];
  const who = {
    claude: (dir) => { asked.push(['claude', dir]); return dir ? null : { loggedIn: true, email: 'me@x.test', plan: 'Max 20x' }; },
    codex: () => { asked.push(['codex']); return { loggedIn: true, kind: 'ChatGPT', email: 'j@x.test', plan: 'Plus' }; },
    settle: () => { asked.push(['settle']); return Promise.resolve(); },
    forgetClaude() {},
  };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, who, codexBin: () => 'codex' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  try {
    const g = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: p, path: '/api/accounts', headers: { 'x-board-token': TOKEN } }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve(JSON.parse(b))); }).on('error', reject));
    const def = g.accounts.find((a) => a.id === 'default');
    assert.deepStrictEqual(def.who, { loggedIn: true, email: 'me@x.test', plan: 'Max 20x' }, 'the default account: asked with \'\' (the env the board started with)');
    assert.deepStrictEqual(g.queue.find((q) => q.provider === 'claude' && q.accountId === 'default').who, def.who, 'its queue row says the same');
    const cx = g.sources.find((q) => q.provider === 'codex');
    assert.deepStrictEqual(cx.who, { loggedIn: true, kind: 'ChatGPT', email: 'j@x.test', plan: 'Plus' }, 'a Codex plan to add says which Codex account it would use');
    assert.strictEqual(g.sources.find((q) => q.provider === 'copilot').who, null, 'Copilot: nothing said');
    assert.ok(asked.some((x) => x[0] === 'settle'), 'a first look waits for the answers');
    assert.ok(asked.some((x) => x[0] === 'claude' && x[1] === ''), 'the default account asked as \'\'');
  } finally { s.close(); }
});

test('signing an account in from the board: /api/accounts login start / look / code / cancel reach lib/acctlogin.js, the job comes back with the view (2026-12-13)', async () => {
  const seen = [];
  const job = (state) => ({ id: 'j1', accountId: 'account-2', isNew: true, state, url: 'https://claude.ai/oauth/authorize?x', opened: true, error: '', account: null, shared: [] });
  const acctLogin = {
    start: (o) => { seen.push(['start', o.accountId]); return { ok: true, job: job('waiting') }; },
    view: (id) => (id === 'j1' ? job('waiting') : null),
    code: (id, c) => { seen.push(['code', id, c]); return { ok: true, job: job('waiting') }; },
    cancel: (id) => { seen.push(['cancel', id]); return { ok: true, job: job('cancelled') }; },
  };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const on = (body) => new Promise((resolve, reject) => { const b = Buffer.from(JSON.stringify(body)); const q = http.request({ host: '127.0.0.1', port: p, path: '/api/accounts', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => resolve({ status: r.statusCode, json: JSON.parse(d) })); }); q.on('error', reject); q.write(b); q.end(); });
  try {
    const st = await on({ login: 'start' });
    assert.ok(st.status === 200 && st.json.job.state === 'waiting' && Array.isArray(st.json.queue) && Array.isArray(st.json.accounts), JSON.stringify(st.json).slice(0, 300));
    assert.strictEqual((await on({ login: 'start', accountId: 'work' })).status, 200);
    assert.strictEqual((await on({ login: 'look', job: 'j1' })).json.job.url, 'https://claude.ai/oauth/authorize?x');
    assert.strictEqual((await on({ login: 'look', job: 'gone' })).status, 400);
    assert.strictEqual((await on({ login: 'code', job: 'j1', code: 'abc#def' })).status, 200);
    assert.strictEqual((await on({ login: 'cancel', job: 'j1' })).json.job.state, 'cancelled');
    assert.strictEqual((await on({ login: 'whatever' })).status, 400);
    assert.deepStrictEqual(seen, [['start', ''], ['start', 'work'], ['code', 'j1', 'abc#def'], ['cancel', 'j1']]);
  } finally { s.close(); }
});

test('signing Codex in from the board: provider codex goes to lib/codexlogin.js, never to the Claude sign-in (2026-12-14)', async () => {
  const seen = [];
  const job = (state) => ({ id: 'c1', provider: 'codex', state, url: 'https://auth.openai.com/codex/device', code: 'AB12-CD3EF', error: '' });
  const acctLogin = { start: () => { seen.push(['claude-start']); return { ok: true, job: {} }; }, view: () => null, code: () => ({ ok: true }), cancel: () => ({ ok: true }) };
  const cxLogin = {
    start: () => { seen.push(['start']); return { ok: true, job: job('waiting') }; },
    view: (id) => (id === 'c1' ? job('waiting') : null),
    cancel: (id) => { seen.push(['cancel', id]); return { ok: true, job: job('cancelled') }; },
    active: () => null,
  };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, cxLogin });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const on = (body) => new Promise((resolve, reject) => { const b = Buffer.from(JSON.stringify(body)); const q = http.request({ host: '127.0.0.1', port: p, path: '/api/accounts', method: 'POST', headers: { 'x-board-token': TOKEN, 'content-type': 'application/json', 'content-length': b.length } }, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => resolve({ status: r.statusCode, json: JSON.parse(d) })); }); q.on('error', reject); q.write(b); q.end(); });
  try {
    const st = await on({ login: 'start', provider: 'codex' });
    assert.ok(st.status === 200 && st.json.job.code === 'AB12-CD3EF' && Array.isArray(st.json.queue), JSON.stringify(st.json).slice(0, 300));
    assert.strictEqual((await on({ login: 'look', job: 'c1', provider: 'codex' })).json.job.url, 'https://auth.openai.com/codex/device');
    assert.strictEqual((await on({ login: 'look', job: 'gone', provider: 'codex' })).status, 400);
    assert.strictEqual((await on({ login: 'code', job: 'c1', code: 'x', provider: 'codex' })).status, 400, 'Codex takes no pasted code');
    assert.strictEqual((await on({ login: 'cancel', job: 'c1', provider: 'codex' })).json.job.state, 'cancelled');
    assert.deepStrictEqual(seen, [['start'], ['cancel', 'c1']]);
  } finally { s.close(); }
});

test('the account queue: listed, added, its reminder threshold, no switch to an account not signed in, removed (lib/accounts.js)', async () => {
  const g = await get('/api/accounts');
  assert.ok(g.status === 200 && g.json.current === 'default' && g.json.accounts.length === 1 && g.json.accounts[0].id === 'default', JSON.stringify(g.json));
  assert.strictEqual((await post('/api/accounts', {})).status, 400, 'nothing asked');
  assert.strictEqual((await post('/api/accounts', { add: { name: '  ' } })).status, 400, 'no name');
  const a = await post('/api/accounts', { add: { name: 'Work Max', plan: 'Max' } });
  assert.ok(a.status === 200 && a.json.account && a.json.account.id === 'work-max', JSON.stringify(a.json));
  assert.ok(a.json.loginCmd.includes(path.join(CLAUDE, 'session-board', 'accounts', 'work-max')) && a.json.loginCmd.includes('claude /login'), a.json.loginCmd);
  assert.deepStrictEqual(a.json.accounts.map((x) => [x.id, x.signedIn]), [['default', true], ['work-max', false]]);
  assert.strictEqual((await post('/api/accounts', { threshold: 30 })).status, 400, 'under 50');
  assert.strictEqual((await post('/api/accounts', { threshold: 90 })).json.threshold, 90);
  const sw = await post('/api/accounts', { switch: 'work-max' });
  assert.ok(sw.status === 400 && /還沒登入/.test(sw.json.error) && sw.json.current === 'default', JSON.stringify(sw.json));
  assert.strictEqual((await post('/api/accounts', { relay: 'confirm' })).status, 400, 'nothing to relay to');
  // signed in, the default account at 99%: the relay notice is opened in the bell once for that window - closed there,
  // it stays closed (review 2026-12-10: every poll of the quota opened it again)
  const prof = path.join(CLAUDE, 'session-board', 'accounts', 'work-max');
  fs.writeFileSync(path.join(prof, '.credentials.json'), '{}');
  const limits = path.join(CLAUDE, 'cc-statusline', 'state', 'account-limits.json'); fs.mkdirSync(path.dirname(limits), { recursive: true });
  fs.writeFileSync(limits, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 3600 }, seven_day: null }));
  const relayNotice = async () => (await get('/api/notices')).json.open.find((x) => x.key === 'account-relay');
  try {
    assert.ok((await get('/api/quota')).json.relay, 'the reminder is due');
    const n = await relayNotice(); assert.ok(n, 'opened in the bell');
    assert.strictEqual((await post('/api/notices/dismiss', { id: n.id })).json.ok, true);
    await get('/api/quota');
    assert.strictEqual(await relayNotice(), undefined, 'closed by hand: not opened again for the same window');
    // nor after the board is started again (review 2026-12-10: which relay was noticed was only in memory)
    const p3 = await freePort(); const s3 = createServer(TOKEN, p3, { channels, noTimers: true, noSchedules: true, out });
    await new Promise((res) => s3.listen(p3, '127.0.0.1', res));
    try {
      const on3 = (pth) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: p3, path: pth, headers: { 'x-board-token': TOKEN } }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve(JSON.parse(b))); }).on('error', reject));
      assert.ok((await on3('/api/quota')).relay, 'started again: the reminder still due');
      assert.strictEqual((await on3('/api/notices')).open.find((x) => x.key === 'account-relay'), undefined, 'started again: closed by hand stays closed');
    } finally { s3.close(); }
    // a relay being prepared: 稍後 from another page is refused, not said as put off while it goes on (review 2026-12-10);
    // the job has its own id, and how long ago it ended is counted here
    {
      const envWas = process.env.CLAUDE_CONFIG_DIR;   // (the relay switches the board's own env: put back even if this fails part-way)
      let release; const held = new Promise((r) => { release = r; });
      const p4 = await freePort(); const s4 = createServer(TOKEN, p4, { channels, noTimers: true, noSchedules: true, out, compactLive: async () => { await held; return { compacted: [], skippedSmall: [], failed: [], terminal: [] }; } });
      await new Promise((res) => s4.listen(p4, '127.0.0.1', res));
      const on4 = (pth, body) => new Promise((resolve, reject) => { const b = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request({ host: '127.0.0.1', port: p4, path: pth, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => resolve({ status: r.statusCode, json: JSON.parse(t) })); }); q.on('error', reject); if (b) q.write(b); q.end(); });
      try {
        const d4 = (await on4('/api/quota')).json.relay;
        const c4 = await on4('/api/accounts', { relay: 'confirm', expect: d4.id });
        assert.ok(c4.status === 200 && c4.json.relayJob.phase === 'compacting' && c4.json.relayJob.id, JSON.stringify(c4.json.relayJob));
        const sn = await on4('/api/accounts', { relay: 'snooze', expect: d4.id });
        assert.ok(sn.status === 409 && /準備中/.test(sn.json.error), 'later while it is being prepared: refused - ' + JSON.stringify([sn.status, sn.json.error]));
        const sw4 = await on4('/api/accounts', { switch: 'default' });
        assert.ok(sw4.status === 409 && /準備中/.test(sw4.json.error), 'switched by hand while it is being prepared: refused, not put back over by the relay - ' + JSON.stringify([sw4.status, sw4.json.error]));
        release(); await new Promise((r) => setTimeout(r, 50));
        const j = (await on4('/api/quota')).json.relayJob;
        assert.ok(j.phase === 'done' && j.id === c4.json.relayJob.id && j.endedAgo >= 0 && j.endedAgo < 5000, 'the end: the same id, how long ago - ' + JSON.stringify(j));
        assert.strictEqual((await on4('/api/accounts', { switch: 'default' })).status, 200);
      } finally { release(); s4.close(); if (envWas === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = envWas; }
    }
    // nor after switching to an account with no relay due and back, in the same window (review 2026-12-10: the one
    // relay noticed was put back to none on the way)
    assert.strictEqual((await post('/api/accounts', { switch: 'work-max' })).status, 200);
    assert.ok(!(await get('/api/quota')).json.relay, 'on work-max: nothing due');
    assert.strictEqual((await post('/api/accounts', { switch: 'default' })).status, 200);
    assert.ok((await get('/api/quota')).json.relay, 'back: due again, the same window');
    assert.strictEqual(await relayNotice(), undefined, 'back: closed by hand stays closed');
    // an answer to a question about other accounts than the ones due now is refused, not carried out for these
    const stale = 'default:1>someone-else';
    assert.strictEqual((await post('/api/accounts', { relay: 'snooze', expect: stale })).status, 409, 'later: refused');
    assert.ok((await get('/api/quota')).json.relay, 'and not put off');
    assert.strictEqual((await post('/api/accounts', { relay: 'confirm', expect: stale })).status, 409, 'confirm: refused');
    assert.strictEqual((await get('/api/accounts')).json.current, 'default', 'and nothing switched');
    const q1 = (await get('/api/quota')).json.relay;
    assert.ok(/^default:\d+>work-max$/.test(q1.id), 'which relay it is: ' + q1.id);
    // another next account: another relay - the bell's notice is of that one now, not the old one's
    const sp = await post('/api/accounts', { add: { name: 'Spare' } });
    fs.writeFileSync(path.join(CLAUDE, 'session-board', 'accounts', sp.json.account.id, '.credentials.json'), '{}');
    await post('/api/accounts', { reorder: [sp.json.account.id, 'work-max'] });
    const q2 = (await get('/api/quota')).json.relay;
    assert.strictEqual(q2.to.id, sp.json.account.id);
    const n2 = await relayNotice();
    assert.ok(n2 && n2.text.includes('Spare') && !n2.text.includes('Work Max'), 'the notice is of the relay due now: ' + JSON.stringify(n2));
    assert.strictEqual((await post('/api/accounts', { relay: 'confirm', expect: q1.id })).status, 409, 'an answer to the old question: refused');
    assert.strictEqual((await post('/api/accounts', { remove: sp.json.account.id })).status, 200);
    await get('/api/quota');
    assert.strictEqual((await get('/api/quota')).json.relay.id, q1.id, 'back to the relay to Work Max');
    assert.strictEqual(await relayNotice(), undefined, 'Spare\'s notice closed; Work Max\'s, closed by hand before, not opened again');
  } finally { fs.unlinkSync(limits); }
  await get('/api/quota');
  assert.strictEqual(await relayNotice(), undefined, 'no relay due any more: its notice is closed');
  assert.strictEqual((await post('/api/accounts', { relay: 'snooze', expect: 'default:1>work-max' })).status, 409, 'later, for a relay no longer due: refused');
  // switched: the board's own env follows, so every other Claude it starts runs under that account too
  const was = process.env.CLAUDE_CONFIG_DIR;
  try {
    assert.strictEqual((await post('/api/accounts', { switch: 'work-max' })).status, 200);
    assert.strictEqual(process.env.CLAUDE_CONFIG_DIR, prof);
    assert.strictEqual((await post('/api/accounts', { switch: 'default' })).status, 200);
    assert.strictEqual(process.env.CLAUDE_CONFIG_DIR, was, 'the default account: what the board was started with, put back');
    // a terminal window stays the account it always was (a terminal session is not relayed; Terminal on a Mac never took it)
    const { withBootConfig } = require('../server');
    assert.deepStrictEqual(withBootConfig({ CLAUDE_CONFIG_DIR: prof, PATH: 'p' }), was === undefined ? { PATH: 'p' } : { CLAUDE_CONFIG_DIR: was, PATH: 'p' });
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').includes("env: withBootConfig(K.cleanEnv(process.env))"), 'the terminal is opened with it');
  } finally { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; }
  assert.strictEqual((await post('/api/accounts', { remove: 'default' })).status, 400, 'the default stays');
  assert.strictEqual((await post('/api/accounts', { remove: 'work-max' })).status, 200);
  assert.deepStrictEqual((await get('/api/accounts')).json.accounts.map((x) => x.id), ['default']);
});

test('記住的授權: kept, given to the board\'s conversations of that folder, taken away (lib/authrules.js); no 保持連線 switch, nothing kept for messages', async () => {
  assert.deepStrictEqual((await get('/api/authrules')).json.rules, []);
  assert.strictEqual((await post('/api/authrules', {})).status, 400, 'neither keep nor remove');
  assert.strictEqual((await post('/api/authrules', { add: { text: '把 main 推到 origin' } })).status, 400, 'no adding by words: only a stopped step, judged');
  assert.strictEqual((await post('/api/authrules', { keep: { sessionId: 'nope', useId: 'toolu_1' } })).status, 404);
  const AR = require('../lib/authrules'), CF = require('../lib/config'), add = () => AR.add(CF.value, CF.setValue, { text: '把 main 強制推到 origin', cwd: WORK }), a = { json: add() };
  assert.deepStrictEqual(channels.authFor(WORK), ['把 main 強制推到 origin（只限資料夾 ' + WORK + '）'], 'that folder\'s conversations are given it');
  assert.deepStrictEqual(channels.authFor(path.join(HOME, 'elsewhere')), [], 'another folder\'s are not');
  assert.ok(add().again, 'the same one: not twice');
  assert.strictEqual((await post('/api/authrules', { remove: 'nope' })).status, 400);
  assert.strictEqual((await post('/api/authrules', { remove: a.json.rule.id })).status, 200);
  assert.deepStrictEqual([(await get('/api/authrules')).json.rules, channels.authFor(WORK), (await get('/api/authrules')).json.over], [[], [], []]);
  // 保持連線 removed (asked 2026-12-11): there is no switch to press, and one left on by an older board keeps nothing
  const c = channels.create(WORK);
  try {
    const k = await post('/api/keep', { sessionId: c.sessionId, on: true });
    assert.notStrictEqual(k.status, 200, 'no 保持連線 route: ' + k.text);
    assert.strictEqual(channels.get(c.sessionId).keepOn, undefined);
    c.keepOn = true; assert.strictEqual(channels.keepAlive(c.sessionId), false, 'an old keepOn: not kept'); delete c.keepOn;
    // a message to or from another conversation lately: not kept running for it any more (asked 2026-12-11: 互傳過就保持
    // 連線 24 小時 拿掉) - one asleep is woken when a message comes to it (/api/peer-wake, below)
    assert.strictEqual(channels.keepAlive(c.sessionId), false, 'nothing lately: not kept');
    c.peerAt = Date.now(); assert.ok(!c.proc);
    assert.strictEqual(channels.keepAlive(c.sessionId), false, 'a message lately: not kept either');
  } finally { channels.remove(c.sessionId); }
});

test('/api/peer-wake: a board conversation asleep is woken by its name, found in what was typed; others are not (scripts/peer-wake-hook.js)', async () => {
  assert.strictEqual((await post('/api/peer-wake', {})).status, 400, 'no text');
  assert.strictEqual((await post('/api/peer-wake', { text: ['x'] })).status, 400, 'not text');
  const c = channels.create(WORK); c.title = '睡著的對話';   // (one with nothing in it is not started: chat.js isEmpty)
  try {
    const name = channels.codeOf(c.sessionId);
    assert.ok(name && /-[0-9a-f]{8}$/.test(name), name);
    assert.ok(!c.proc);
    const states = async (text) => (await post('/api/peer-wake', { text })).json.found.map((x) => [x.name, x.state]);
    for (const text of ['x' + name, name + 'x', name + '-n2', 'a.' + name, 'nope-12345678', name.slice(1)]) assert.deepStrictEqual(await states(text), [], 'not its name: ' + text);
    assert.ok(!c.proc, 'not started for those');
    const r = await post('/api/peer-wake', { text: '處理完跟 Session：' + name + '，說好了' });
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.json.found.map((x) => [x.name, x.sessionId, x.state]), [[name, c.sessionId, 'waking']], 'with Chinese and full-width marks around it');
    assert.ok(c.proc, 'started');
    for (const text of [name, '跟' + name + '說', '「' + name + '」', '(' + name + ')', 'x ' + name + '\n', 'tell ' + name + '.']) assert.deepStrictEqual(await states(text), [[name, 'up']], 'running: up, not started twice - ' + text);
    assert.deepStrictEqual(await states('see ' + name + '.jsonl'), [], 'a file named after it is not it');
    // woken a moment ago and ended again: woken again at once for a message, not after the wait for one that keeps ending
    try { c.proc.kill(); } catch (e) {} c.proc = null;
    assert.deepStrictEqual(await states(name), [[name, 'waking']]);
    assert.ok(c.proc);
  } finally { try { c.proc && c.proc.kill(); } catch (e) {} channels.remove(c.sessionId); }
});

test('/api/peer-wake: by its id, by a name made from its id when it goes by another, by the address of a process gone; why when it cannot be', async () => {
  const c = channels.create(WORK); c.title = '換過編號'; const gone = channels.create(path.join(HOME, 'no-such-folder')); gone.title = 'x';
  const cx = channels.create(WORK, undefined, { provider: 'codex' }); cx.title = 'cx';
  try {
    const id8 = c.sessionId.slice(0, 8), made = channels.codeOf(c.sessionId), old = crypto.randomUUID();
    const ask = async (b) => (await post('/api/peer-wake', b)).json.found.map((x) => [x.name, x.state, x.asked]);
    assert.deepStrictEqual(await ask({ id: id8 }), [[made, 'waking', id8]]);
    assert.deepStrictEqual(await ask({ id: c.sessionId }), [[made, 'up', c.sessionId]]);
    assert.deepStrictEqual(await ask({ id: 'fedcba98' }), []);
    // it went on from another conversation, and kept that one's name
    const cfg = require('../lib/config'), real = made.slice(0, -8) + old.slice(0, 8);
    require('../lib/codes').carry(cfg.value, cfg.setValue, old, c.sessionId, real);
    assert.strictEqual(channels.codeOf(c.sessionId), real);
    assert.deepStrictEqual(await ask({ text: made }), [[real, 'up', made]]);
    assert.deepStrictEqual(await ask({ text: real }), [[real, 'up', undefined]]);
    const addr = 'uds:/tmp/cc-msg-gone' + id8, from = crypto.randomUUID(), dir = path.join(require('../lib/sessions').DEFAULTS.projectsDir, WORK.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, from + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), origin: { kind: 'peer', from: addr, name: real, body: 'hi' }, message: { role: 'user', content: 'hi' } }) + '\n');
    assert.deepStrictEqual(await ask({ addr, from }), [[real, 'up', addr]]);
    assert.deepStrictEqual(await ask({ addr: addr + 'x', from }), [], 'nobody known by it');
    // another's name with this one's in it is not this one's: neither by an address, nor as the one a message is sent to
    const within = '接手 ' + real + ' 的事';
    fs.appendFileSync(path.join(dir, from + '.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), origin: { kind: 'peer', from: addr + 'y', name: within, body: 'hi' }, message: { role: 'user', content: 'hi' } }) + '\n');
    assert.deepStrictEqual(await ask({ addr: addr + 'y', from }), []);
    for (const n of [within, '接手 ' + made + ' 的事']) assert.deepStrictEqual(await ask({ text: n, whole: true }), [], n);
    assert.deepStrictEqual(await ask({ text: real, whole: true }), [[real, 'up', undefined]]); assert.deepStrictEqual(await ask({ text: made, whole: true }), [[real, 'up', made]]);
    assert.deepStrictEqual(await ask({ text: within }), [[real, 'up', undefined]], 'in what you typed it is');
    const why = async (x) => (await post('/api/peer-wake', { text: channels.codeOf(x.sessionId) })).json.found[0];
    assert.match((await why(gone)).why, /資料夾不在了/); assert.match((await why(cx)).why, /Codex/);
    cx.proc = { kill() {} }; assert.match((await why(cx)).why, /Codex/, 'at work too'); cx.proc = null;
    // its last process still going: not started beside it, asked again
    try { c.proc.kill(); } catch (e) {} c.proc = null; c._recycling = { exitCode: null, signalCode: null };
    assert.deepStrictEqual(await ask({ text: real }), [[real, 'ending', undefined]]); assert.ok(!c.proc);
    c._recycling = null; assert.deepStrictEqual(await ask({ text: real }), [[real, 'waking', undefined]]);
    const twin = channels.create(WORK, id8 + '-0000-4000-8000-000000000000'); twin.title = 'twin';
    try { assert.deepStrictEqual(await ask({ id: id8 }), [], 'two of the same first 8: neither'); assert.ok(!twin.proc); } finally { channels.remove(twin.sessionId); }
  } finally { for (const x of [c, gone, cx]) { try { x.proc && x.proc.kill(); } catch (e) {} channels.remove(x.sessionId); } }
});
test('/api/peer-wake and peer-asleep: an entry left behind, its number another program\'s now, is nobody (2026-12-24: taken for open, the message went nowhere)', async () => {
  const c = channels.create(WORK); c.title = '留下登記檔'; const name = channels.codeOf(c.sessionId), dir = require('../lib/sessions').DEFAULTS.sessionsDir, file = path.join(dir, process.pid + '.json'), had = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const at = (process.platform === 'win32' ? '\\\\.\\pipe\\LOCAL\\' : path.join(HOME, 's')) + 'sb-test-' + process.pid, inbox = require('net').createServer((s) => { s.on('error', () => {}); s.end(); });
  const states = async () => (await post('/api/peer-wake', { text: name, whole: true })).json.found.map((x) => x.state), asleep = async () => (await post('/api/peer-asleep', { from: '', cwd: WORK })).json.asleep.some((x) => x.name === name);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: c.sessionId, cwd: WORK, name, messagingSocketPath: at }));
  try {
    await new Promise((r) => inbox.listen(at, r));
    assert.deepStrictEqual([await states(), await asleep()], [['none'], false], 'its inbox is there: open in a terminal'); assert.ok(!c.proc);
    await new Promise((r) => inbox.close(r));
    const entry = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify(Object.assign({}, entry, { startedAt: Date.now() })));
    assert.deepStrictEqual([await states(), await asleep()], [['up'], false], 'begun a moment ago, not listening yet: waited for, not started a second time'); assert.ok(!c.proc);
    fs.writeFileSync(file, JSON.stringify(Object.assign({}, entry, { startedAt: Date.now() - 60000 })));
    assert.strictEqual(await asleep(), true); assert.deepStrictEqual(await states(), ['waking']); assert.ok(c.proc);
  } finally { try { inbox.close(); } catch (e) {} if (had) fs.writeFileSync(file, had); else fs.rmSync(file, { force: true }); try { c.proc && c.proc.kill(); } catch (e) {} channels.remove(c.sessionId); }
});
test('/api/peer-asleep: the board\'s Claude conversations that are asleep, the same folder\'s first', async () => {
  const far = path.join(HOME, 'far'); fs.mkdirSync(far, { recursive: true });
  const near = channels.create(WORK), other = channels.create(far), up = channels.create(WORK), cx = channels.create(WORK, undefined, { provider: 'codex' }), empty = channels.create(WORK), me = channels.create(WORK);
  for (const [c, t] of [[near, '近的'], [other, '遠的'], [up, '開著的'], [cx, 'codex'], [me, '我']]) c.title = t;
  other.lastResultAt = Date.now() + 1000;
  const typed = channels.create(WORK); typed.draft = '還沒送出的秘密';
  const hid = path.join(HOME, 'left-out'); fs.mkdirSync(hid, { recursive: true });
  const out1 = channels.create(hid), sec = channels.create(WORK), CF = require('../lib/config'), was = [CF.value('hideProgramFolders', []), CF.value('lineSessions', [])]; out1.title = '不列出的資料夾'; sec.title = '小秘書開的';
  try {
    assert.ok(channels.wake(up.sessionId));
    const r = (await post('/api/peer-asleep', { from: me.sessionId, cwd: WORK })).json, names = r.asleep.map((x) => x.name), n = (c) => channels.codeOf(c.sessionId);
    assert.ok(names.includes(n(near)) && names.includes(n(other)), JSON.stringify(names));
    assert.ok(names.indexOf(n(near)) < names.indexOf(n(other)), 'the same folder first, though used earlier');
    for (const c of [up, cx, empty, me]) assert.ok(!names.includes(n(c)), 'not listed: ' + c.title);
    // on no list of yours (the secretary's, a folder left out in the settings): not told to another conversation either
    assert.ok(names.includes(n(out1)) && names.includes(n(sec)), 'listed before that');
    CF.setValue('hideProgramFolders', [hid]); CF.setValue('lineSessions', [sec.sessionId]);
    const less = (await post('/api/peer-asleep', { from: me.sessionId, cwd: WORK })).json; assert.ok(!less.asleep.some((x) => x.name === n(out1) || x.name === n(sec)) && less.asleep.some((x) => x.name === n(near)), JSON.stringify(less.asleep.map((x) => x.title)));
    assert.strictEqual(r.asleep.find((x) => x.name === n(near)).title, '近的');
    assert.ok(names.includes(n(typed)) && !/秘密/.test(JSON.stringify(r)), 'what is in its box is not told');
    // the list still as it was when the words were in the box, the box emptied since (a ! command under way - review 2026-12-31)
    typed.lastResultAt = Date.now(); const row = (await get('/api/sessions')).json.sessions.find((s) => s.sessionId === typed.sessionId);
    assert.match(row.title, /^草稿：還沒送出的秘密/, 'the page still shows it');
    typed.draft = '';
    const later = (await post('/api/peer-asleep', { from: me.sessionId, cwd: WORK })).json;
    assert.ok(later.asleep.some((x) => x.name === n(typed)) && !/秘密/.test(JSON.stringify(later)), 'nor from the list as it was before: ' + JSON.stringify(later.asleep.find((x) => x.name === n(typed))));
  } finally { CF.setValue('hideProgramFolders', was[0]); CF.setValue('lineSessions', was[1]); for (const x of [near, other, up, cx, empty, me, typed, out1, sec]) { try { x.proc && x.proc.kill(); } catch (e) {} channels.remove(x.sessionId); } }
});
test('/api/peer-wake: whatever its folder is called, a conversation is found by the name the board gave it', async () => {
  // (the names were worked out by the hook before, which missed some four times - review 2026-12-11)
  for (const dir of ['專案（新）', 'テスト・アプリ', 'a·b', '【舊】x', 'my app (2)', 'café+ü', '專案-20251211備份', 'x-deadbeef中文', 'v2-12345678版', '#@!', 'a.b']) {
    const cwd = path.join(HOME, 'pw', dir); fs.mkdirSync(cwd, { recursive: true });
    const c = channels.create(cwd); c.title = dir;
    try {
      const name = channels.codeOf(c.sessionId);
      for (const text of ['跟' + name + '說', 'Session：' + name + '，好', name]) {
        const r = await post('/api/peer-wake', { text });
        assert.deepStrictEqual(r.json.found.map((x) => [x.name, x.sessionId]), [[name, c.sessionId]], dir + ' as ' + text);
      }
    } finally { try { c.proc && c.proc.kill(); } catch (e) {} channels.remove(c.sessionId); }
  }
});

test('the asset ledger: GET /api/assets lists the folder asked for; POST /api/assets/verify checks, runs, records and leaves nothing behind', async () => {
  // the ledger of the folder asked for: WORK's own agent is a row, with a status for each AI
  const led = await get('/api/assets?cwd=' + enc(WORK));
  assert.strictEqual(led.status, 200);
  assert.strictEqual(led.json.ok, true);
  assert.strictEqual(led.json.cwd, WORK, 'the folder it used is said');
  const agent = led.json.rows.find((r) => r.kind === 'agent' && r.name === 'reviewer');
  assert.ok(agent, 'the project agent is listed');
  assert.deepStrictEqual(Object.keys(agent.providers).sort(), ['antigravity', 'claude', 'codex', 'copilot', 'gemini']);   // (Antigravity's column: 2026-12-28)
  assert.deepStrictEqual([led.json.verifyProviders, Object.keys(led.json.noVerify)], [['codex', 'copilot', 'gemini'], ['antigravity']], 'which columns have a check to run, and which is told why it has none');
  assert.strictEqual(led.json.total, led.json.rows.length, 'the total is the rows');
  // the verify: only the three other AIs
  const bad = await post('/api/assets/verify', { provider: 'claude' });
  assert.deepStrictEqual([bad.status, bad.json.ok], [400, false]);
  assert.match(bad.json.error, /codex、copilot 或 gemini/);
  // a board of its own, so this verify touches a home folder of its own: Codex "installed" (this node, which answers
  // --version), and conversations that are stand-ins answering each of the five checks
  const H2 = tmpDir('sb-verify-home-');
  fs.mkdirSync(path.join(H2, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(H2, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark' }, null, 2) + '\n');
  const Assets = require('../lib/assets');
  const prompts = [], verdicts = []; let failChecks = false;
  const ch2 = Object.create(channels);
  Object.assign(ch2, { homeDir: H2,
    _noticeOnce: (c, text) => { verdicts.push([c.title, text]); return true; },
    create: (cwd, x, o) => ({ sessionId: 'verify-' + o.provider + '-' + prompts.length, cwd }),
    ask: async (sid, prompt) => { prompts.push(sid); const c = Assets.VERIFY_CHECKS.find((k) => k.prompt === prompt); return failChecks ? '我找不到那個工具' : c ? '好的：' + c.expect : '?'; } });
  const pp = await freePort();
  new (require('../lib/notices').Notices)().open({ key: 'boot-config', kind: 'limit', title: 'from an earlier start' });
  const s2 = createServer(TOKEN, pp, { channels: ch2, noTimers: true, noSchedules: true, out, codexBin: () => process.execPath, copilotBin: () => '', geminiBin: () => '' });
  await new Promise((r) => s2.listen(pp, '127.0.0.1', r));
  const ask2 = (p, body) => new Promise((resolve, reject) => {
    const b = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: pp, path: p, method: b ? 'POST' : 'GET', headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) }));
    });
    req.on('error', reject); if (b) req.write(b); req.end();
  });
  try {
    const none = await ask2('/api/assets/verify', { provider: 'gemini', cwd: H2 });
    assert.deepStrictEqual([none.status, none.json.ok], [409, false], 'not installed: said, nothing run');
    assert.match(none.json.error, /還沒安裝/);
    let v = await ask2('/api/assets/verify', { provider: 'codex', cwd: H2 });
    assert.strictEqual(v.status, 200, JSON.stringify(v.json));
    // a job, polled by GET (the page's progress): it answers running, then done with the result
    assert.strictEqual(v.json.job && v.json.job.phase, 'running', JSON.stringify(v.json));
    let polls = 0;
    for (let i = 0; i < 100 && v.json.job && v.json.job.phase === 'running'; i++) { await new Promise((r) => setTimeout(r, 20)); v = await ask2('/api/assets/verify'); polls++; }
    asked.add('GET /api/assets/verify');
    assert.ok(polls >= 1 && v.status === 200 && v.json.job.phase === 'done', 'polled to the end: ' + JSON.stringify(v.json).slice(0, 300));
    v = { status: 200, json: { ok: true, result: v.json.job.result } };
    assert.deepStrictEqual(Object.fromEntries(Object.entries(v.json.result.checks).map(([k, x]) => [k, x.status])),
      { skill: 'pass', agent: 'pass', denyHook: 'pass', mcp: 'pass', injection: 'pass' });
    assert.strictEqual(v.json.result.cliVersion, process.version, 'the CLI version it ran on is recorded');
    assert.strictEqual(prompts.length, 5, 'five questions');
    assert.strictEqual(verdicts.length, 5, 'each conversation is told its verdict');
    for (const [title, text] of verdicts) { assert.match(title, /（通過）$/); assert.match(text, /^這一項通過.*不是錯誤訊息/); }
    assert.strictEqual(new Set(prompts).size, 5, 'a fresh conversation per check: a passed check must not teach the next one the token pattern');
    // what it seeded is gone; the user's settings are as they were
    assert.strictEqual(fs.readFileSync(path.join(H2, '.claude', 'settings.json'), 'utf8'), JSON.stringify({ theme: 'dark' }, null, 2) + '\n');
    assert.ok(!fs.existsSync(path.join(H2, '.claude', 'skills', 'session-board-verify')));
    assert.ok(!fs.existsSync(path.join(H2, '.claude', 'agents', 'session-board-verify.md')));
    assert.ok(!fs.existsSync(path.join(H2, '.claude.json')) || !fs.readFileSync(path.join(H2, '.claude.json'), 'utf8').includes('session-board-verify'));
    // and the ledger carries the result
    const led2 = await ask2('/api/assets?cwd=' + enc(H2));
    assert.strictEqual(led2.json.verify.codex.checks.skill.status, 'pass');
    assert.strictEqual(led2.json.verify.codex.cliVersion, process.version);
    // a failing run (review 2026-12-24: only the pass path was tested):
    // every verdict says 沒過 with a reason, and the job result carries it
    failChecks = true; verdicts.length = 0;
    let v2 = await ask2('/api/assets/verify', { provider: 'codex', cwd: H2 });
    for (let i = 0; i < 100 && v2.json.job && v2.json.job.phase === 'running'; i++) { await new Promise((r) => setTimeout(r, 20)); v2 = await ask2('/api/assets/verify'); }
    assert.strictEqual(v2.json.job.phase, 'done');
    assert.ok(Object.values(v2.json.job.result.checks).every((x) => x.status === 'fail' && x.why), 'all fail, each with a reason');
    assert.strictEqual(verdicts.length, 5);
    for (const [title, text] of verdicts) { assert.match(title, /（沒過）$/); assert.match(text, /^這一項沒過/); }
    // in the bell: the result, and a run that did not finish in place of it (PR #60 review)
    const bell = async () => (await ask2('/api/notices')).json.open.filter((n) => n.key === 'verify:codex').map((n) => n.title);
    assert.deepStrictEqual((await bell()).map((t) => /有沒過的$/.test(t)), [true]);
    const run = Assets.runVerify; Assets.runVerify = async () => { throw new Error('種子清不掉'); };
    try {
      v2 = await ask2('/api/assets/verify', { provider: 'codex', cwd: H2 });
      for (let i = 0; i < 200 && v2.json.job.phase === 'running'; i++) { await new Promise((r) => setTimeout(r, 20)); v2 = await ask2('/api/assets/verify'); }
      assert.strictEqual(v2.json.job.phase, 'failed');
      assert.deepStrictEqual((await bell()).map((t) => /沒跑完$/.test(t)), [true]);
    } finally { Assets.runVerify = run; }
    assert.ok(!(await ask2('/api/notices')).json.open.some((n) => n.key === 'boot-config'), 'what an earlier start said is closed');
  } finally { s2.close(); if (s2.closeAllConnections) s2.closeAllConnections(); }
});

// Measured 2026-12-25 on this computer (97 conversations): the list was 120 to 156 KB every 3 seconds, sent as it was;
// packed it is 40 KB, and between two polls 1 to 4 conversations had changed (6 to 10 KB, 4 to 6 packed).
test('what the board sends is packed for a browser that takes it packed: the list well under half its size; a short answer, and one not asked for packed, are sent as they are', async () => {
  const zlib = require('zlib');
  const plain = await get('/api/sessions');
  assert.strictEqual(plain.headers['content-encoding'], undefined, 'not asked for packed: as it was');
  const z = await ask('/api/sessions', { headers: { 'accept-encoding': 'gzip, deflate, br' } });
  assert.strictEqual(z.headers['content-encoding'], 'gzip');
  assert.match(String(z.headers.vary), /accept-encoding/i);
  const back = JSON.parse(zlib.gunzipSync(z.bytes).toString('utf8'));
  assert.deepStrictEqual(back.sessions.map((s) => s.sessionId), plain.json.sessions.map((s) => s.sessionId), 'the same list, unpacked');
  assert.ok(z.bytes.length < plain.bytes.length / 2, z.bytes.length + ' of ' + plain.bytes.length);
  const small = await ask('/api/ping', { headers: { 'accept-encoding': 'gzip' } });
  assert.strictEqual(small.headers['content-encoding'], undefined, 'a short one is not worth packing');
  assert.strictEqual(small.json.app, 'session-board');
});

test('the list asked again with the mark of the one in hand: only the conversations that changed are sent; a mark the board does not know gets the whole list', async () => {
  const have = (tag) => ask('/api/sessions', { headers: { 'x-list-have': tag } });
  let whole, same;
  for (let i = 0; i < 5; i++) {   // (a conversation of an earlier test may be settling: asked until two in a row are alike)
    whole = await get('/api/sessions'); same = await have(whole.json.listTag);
    if (same.json.listBase && !same.json.sessions.length) break;
    await new Promise((ok) => setTimeout(ok, 1200));
  }
  const tag = whole.json.listTag, n = whole.json.sessions.length;
  assert.match(tag, /^[0-9a-f]{16}$/, 'the whole list carries its mark');
  assert.ok(n >= 2, 'more than one conversation to tell apart');
  assert.strictEqual(whole.json.listBase, undefined, 'asked without a mark: whole');
  assert.deepStrictEqual([same.json.listBase, same.json.sessions, same.json.listOrder, same.json.listTag], [tag, [], undefined, tag], 'nothing changed: no conversation sent, the same mark');
  assert.ok(same.json.features && same.json.now, 'the rest of the answer is there as before');
  const one = whole.json.sessions[0], was = !!one.pinned;
  assert.strictEqual((await post('/api/pin', { sessionId: one.sessionId, pinned: !was })).status, 200);
  try {
    const d = await have(tag);
    assert.strictEqual(d.json.listBase, tag);
    assert.ok(d.json.sessions.some((s) => s.sessionId === one.sessionId && !!s.pinned === !was), 'the one that changed is sent, whole');
    assert.ok(d.json.sessions.length < n, 'not the others');
    assert.notStrictEqual(d.json.listTag, tag, 'a new mark for what the list is now');
    const next = await have(d.json.listTag);
    assert.deepStrictEqual([next.json.listBase, next.json.sessions.length], [d.json.listTag, 0], 'from the new mark on: nothing again');
  } finally { await post('/api/pin', { sessionId: one.sessionId, pinned: was }); }
  const unknown = await have('f'.repeat(16));
  assert.deepStrictEqual([unknown.json.listBase, unknown.json.sessions.length], [undefined, (await get('/api/sessions')).json.sessions.length], 'a mark not known (the board restarted): the whole list');
});

test('the page itself is packed for a browser that takes it packed - its script number still a new one each time', async () => {
  const zlib = require('zlib');
  const plain = await ask('/');
  assert.strictEqual(plain.headers['content-encoding'], undefined, 'not asked for: sent as it is');
  const numberOf = (r, text) => { const n = /script-src 'nonce-([^']+)'/.exec(r.headers['content-security-policy'])[1]; assert.ok(text.includes('<script nonce="' + n + '">'), 'the number in the policy is the one on the script'); return n; };
  const a = await ask('/', { headers: { 'accept-encoding': 'gzip, deflate, br' } });
  assert.strictEqual(a.status, 200); assert.strictEqual(a.headers['content-encoding'], 'gzip'); assert.match(String(a.headers.vary), /accept-encoding/i);
  assert.strictEqual(a.headers['cache-control'], 'no-store');
  const text = zlib.gunzipSync(a.bytes).toString('utf8');
  assert.strictEqual(text.length, plain.text.length, 'unpacked: the whole page');
  assert.ok(a.bytes.length < plain.bytes.length / 2, 'and less than half goes over the network: ' + a.bytes.length + ' of ' + plain.bytes.length);
  const b = await ask('/index.html', { headers: { 'accept-encoding': 'gzip' } });
  assert.notStrictEqual(numberOf(a, text), numberOf(b, zlib.gunzipSync(b.bytes).toString('utf8')), 'packed or not, each answer has its own number');
  numberOf(plain, plain.text);
});

test('no address is left without a test', WIN_ONLY, () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').split('\n');
  const postFrom = src.findIndex((l) => l.includes("if (req.method !== 'POST') return send(res, 405"));
  assert.ok(postFrom > 0);
  const routes = new Set();
  src.forEach((l, i) => { for (const m of l.matchAll(/p === '(\/api\/[^']+)'/g)) routes.add((i > postFrom ? 'POST ' : 'GET ') + m[1]); });
  routes.delete('POST /api/send'); routes.add('POST /api/send');
  routes.delete('GET /api/collab/relay'); routes.add('POST /api/collab/relay');   // checked above the board-token check (it takes a member token), so it sits in the GET part
  // /api/stream is named twice in the GET part (once to take the key from the address) and /api/send once above the POST check (its size limit)
  const missing = [...routes].filter((r) => !asked.has(r) && !(r === 'GET /api/send'));
  assert.ok(routes.size >= 60, 'the list was read: ' + routes.size);
  assert.deepStrictEqual(missing, [], 'addresses in server.js that this file never asked for');
});

test('a newer board is the one on GitHub (the marketplace just fetched), not the copy on this computer', async () => {
  // (asked 2026-11-21: "it is to check my GitHub repo, not only what is here")
  const here = tmpDir('sb-boardroot-');
  fs.mkdirSync(path.join(here, '.claude-plugin')); fs.writeFileSync(path.join(here, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '99.0.0' }));
  const VERSION = require('../.claude-plugin/plugin.json').version;
  const run = async (pm) => {
    const pp = await freePort();
    const s = createServer(TOKEN, pp, { channels, noTimers: true, noSchedules: true, out, boardRoot: here, pluginsInstalled: () => ({ 'plugin-manager': { name: 'plugin-manager', installs: [{ scope: 'user' }] } }), pluginManager: async () => pm });
    await new Promise((r) => s.listen(pp, '127.0.0.1', r));
    require('../lib/config').setValue('autoState', null);
    await s.autoTick(Date.now());
    const j = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: pp, path: '/api/auto', headers: { 'x-board-token': TOKEN } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(JSON.parse(d))); }));
    s.close(); if (s.closeAllConnections) s.closeAllConnections();
    return j.check;
  };
  // GitHub has the running one: nothing new, though this computer's copy says 99.0.0 (changed here, not published)
  const same = await run({ checked: true, latest: { 'session-board': VERSION }, behind: [] });
  assert.deepStrictEqual([same.board.newest, same.board.from, same.need], [VERSION, 'github', false]);
  // GitHub has a newer one: said so
  const ahead = await run({ checked: true, latest: { 'session-board': '98.0.0' }, behind: [] });
  assert.deepStrictEqual([ahead.board.newest, ahead.board.from, ahead.need], ['98.0.0', 'github', true]);
  // GitHub could not be asked: the installed one, and said where it came from
  const off = await run({ checked: false, error: 'offline', latest: {}, behind: [] });
  assert.deepStrictEqual([off.board.newest, off.board.from, off.ok], ['99.0.0', 'installed', false]);
  // 對外連線's 版本與更新 off: GitHub not asked (its newer 98 not said); the board installed here newer than this one still is
  // something to do - a restart, nothing asked outside (review 2026-12-02: it was hidden with the rest)
  require('../lib/config').setValue('outboundUpdates', false);
  try {
    const local = await run({ checked: true, latest: { 'session-board': '98.0.0' }, behind: [{ name: 'goal2', from: '1', to: '2' }] });
    assert.deepStrictEqual([local.board.newest, local.board.from, local.need, local.behind], ['99.0.0', 'installed', true, []]);
  } finally { require('../lib/config').setValue('outboundUpdates', true); }
  require('../lib/config').setValue('autoState', null);
});

test('PR #60 review: dueSoon counts a repeating schedule, unless only one-shots are asked for', async () => {
  const sid = (await post('/api/new', { cwd: WORK })).json.sessionId, real = Date.now;
  const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)); fs.mkdirSync(dir, { recursive: true });
  const now = Math.floor(real() / 60000) * 60000 + 30000, ts = new Date(now - 60000).toISOString();   // half a minute before the next one
  const f = path.join(dir, sid + '.jsonl');
  fs.writeFileSync(f, [
    JSON.stringify({ type: 'assistant', timestamp: ts, sessionId: sid, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'td1', name: 'CronCreate', input: { cron: '* * * * *', prompt: 'x', recurring: true } }] } }),
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'td1', content: 'Scheduled recurring job abcd9999 (* * * * *).' }] } }),
  ].join('\n') + '\n');
  try { Date.now = () => now; assert.deepStrictEqual([channels.dueSoon(sid), channels.dueSoon(sid, true)], [true, false]); }
  finally { Date.now = real; fs.rmSync(f, { force: true }); channels.remove(sid); }
});

test('a board conversation with a schedule still to come (its CronCreate, in its transcript): kept running, the schedule listed; past it, not', async () => {
  const sid = (await post('/api/new', { cwd: WORK })).json.sessionId;
  await post('/api/send', { sessionId: sid, text: '排一個明天的' });
  const dir = path.join(CLAUDE, 'projects', S.encodeCwd(WORK)); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, sid + '.jsonl'), now = Date.now(), soon = new Date(now + 3 * 3600000), ts = new Date(now).toISOString();
  const cron = soon.getMinutes() + ' ' + soon.getHours() + ' ' + soon.getDate() + ' ' + (soon.getMonth() + 1) + ' *';
  const lines = [
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: sid, cwd: WORK, message: { role: 'user', content: '排一個明天的' } }),
    JSON.stringify({ type: 'assistant', timestamp: ts, sessionId: sid, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tc1', name: 'CronCreate', input: { cron, prompt: '查信\n  再整理 ' + 'x'.repeat(300), recurring: false } }] } }),
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc1', content: 'Scheduled one-shot task abcd1234 (' + cron + '). Next run: later.' }] } }),
  ];
  fs.writeFileSync(f, lines.join('\n') + '\n');
  assert.strictEqual(channels.keepAlive(sid), true, 'kept for it');
  // (the list is made at most once a second: one made just before the schedule was written may be given still - 2026-12-26)
  const listed = async () => (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === sid);
  let row = await listed(); for (const t = Date.now(); !row.crons && Date.now() - t < 5000; row = await listed()) await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual((row.crons || []).map((x) => [x.id, x.recurring, Math.abs(x.next - soon.setSeconds(0, 0)) < 1000]), [['abcd1234', false, true]]);
  // what it does, whole for its rows under 更多 (asked 2026-12-04: cut at 160 it said too little): white space squeezed,
  // as much as lib/crons.js keeps; its cron with it
  assert.strictEqual(row.crons[0].prompt, '查信 再整理 ' + 'x'.repeat(300));
  assert.strictEqual(typeof row.crons[0].cron, 'string');
  // cancelled: no longer kept for it
  fs.appendFileSync(f, [
    JSON.stringify({ type: 'assistant', timestamp: ts, sessionId: sid, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tc2', name: 'CronDelete', input: { id: 'abcd1234' } }] } }),
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc2', content: 'Cancelled job abcd1234.' }] } }),
  ].join('\n') + '\n');
  assert.strictEqual(channels.keepAlive(sid), false);
  await new Promise((r) => setTimeout(r, 1100));   // (the list is made at most once a second)
  assert.strictEqual((await get('/api/sessions')).json.sessions.find((x) => x.sessionId === sid).crons, undefined);
  // a conversation in a terminal window: its schedules listed too (asked 2026-12-03: on the 排程 page) - not kept by the board
  const tsid = uuid(4801), reg = path.join(CLAUDE, 'sessions', '480001.json'), tf = path.join(dir, tsid + '.jsonl');
  fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: tsid, cwd: WORK, startedAt: now, kind: 'interactive', entrypoint: 'cli', status: 'idle', name: 'term-480' }));
  fs.writeFileSync(tf, [
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: tsid, cwd: WORK, message: { role: 'user', content: '每天提醒我' } }),
    JSON.stringify({ type: 'assistant', timestamp: ts, sessionId: tsid, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tt1', name: 'CronCreate', input: { cron: '0 9 * * *', prompt: '整理收件匣', recurring: true } }] } }),
    JSON.stringify({ type: 'user', timestamp: ts, sessionId: tsid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tt1', content: 'Scheduled recurring job ef015678 (0 9 * * *).' }] } }),
  ].join('\n') + '\n');
  try {
    await new Promise((r) => setTimeout(r, 1100));
    const trow = (await get('/api/sessions')).json.sessions.find((x) => x.sessionId === tsid);
    assert.ok(trow && trow.owner !== 'board', 'listed, as a terminal\'s');
    assert.deepStrictEqual(trow.crons.map((x) => [x.id, x.recurring, x.prompt, new Date(x.next).getHours(), new Date(x.next).getMinutes()]), [['ef015678', true, '整理收件匣', 9, 0]]);
    assert.strictEqual(channels.keepAlive(tsid), false, 'not the board\'s to keep');
  } finally { fs.rmSync(reg, { force: true }); fs.rmSync(tf, { force: true }); }
});


test('signing Gemini in from the board: provider gemini goes to lib/geminilogin.js; a Google Cloud project is kept only when it is an ID (2026-12-26)', async () => {
  const seen = [], forgot = [];
  const job = (state) => ({ id: 'g1', provider: 'gemini', state, url: 'https://accounts.google.com/o/oauth2/v2/auth?made_up=1', note: '', error: '', kind: '' });
  const acctLogin = { start: () => { seen.push(['claude-start']); return { ok: true, job: {} }; }, view: () => null, code: () => { seen.push(['claude-code']); return { ok: true }; }, cancel: () => ({ ok: true }) };
  const cxLogin = { start: () => { seen.push(['codex-start']); return { ok: true, job: {} }; }, view: () => null, cancel: () => ({ ok: true }), active: () => null };
  const gmLogin = {
    start: () => { seen.push(['start']); return { ok: true, job: job('waiting') }; },
    view: (id) => (id === 'g1' ? job('waiting') : null),
    code: (id, code) => { seen.push(['code', id, code]); return id === 'g1' ? { ok: true, job: job('checking') } : { ok: false, error: '這個登入已經結束，請重新按登入' }; },
    cancel: (id) => { seen.push(['cancel', id]); return { ok: true, job: job('cancelled') }; },
    active: () => null,
  };
  const who = { claude: () => null, codex: () => null, gemini: () => ({ loggedIn: false, kind: '', email: '', plan: '' }), settle: () => Promise.resolve(), forget: (k) => forgot.push(k), forgetClaude() {} };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, cxLogin, gmLogin, who, geminiBin: () => '/made-up/gemini' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, body) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path: '/api/accounts', method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const on = (body) => call('POST', Object.assign({ provider: 'gemini' }, body));
  const kept = async () => (await call('GET')).json.geminiProject;
  try {
    assert.strictEqual(await kept(), '', 'no project until one is given');
    const st = await on({ login: 'start' });
    assert.ok(st.status === 200 && st.json.job.url === 'https://accounts.google.com/o/oauth2/v2/auth?made_up=1' && Array.isArray(st.json.queue), JSON.stringify(st.json).slice(0, 300));
    assert.deepStrictEqual(forgot, [], 'no project given: nothing changed, nothing asked again');
    // not an ID (a project number, capitals, too short, a space, not a string that fits): said, nothing kept, no sign-in started
    for (const bad of ['123456789012', 'My-Team-123', 'abc', 'my team 123', 'a'.repeat(31), 'ends-with-']) {
      const r = await on({ login: 'start', project: bad });
      assert.ok(r.status === 400 && /Google Cloud 專案 ID 的格式不對/.test(r.json.error), bad + ' -> ' + JSON.stringify(r.json).slice(0, 200));
    }
    assert.deepStrictEqual(seen, [['start']], 'none of them started a sign-in');
    assert.strictEqual(await kept(), ''); assert.deepStrictEqual(forgot, []);
    // an ID (spaces around it dropped; a domain-scoped one too): kept, whether it is signed in asked again, the sign-in started
    const ok = await on({ login: 'start', project: '  my-team-123  ' });
    assert.ok(ok.status === 200 && ok.json.geminiProject === 'my-team-123', JSON.stringify(ok.json).slice(0, 300));
    assert.deepStrictEqual(forgot, ['gemini']);
    assert.strictEqual((await on({ login: 'start', project: 'my-team-123' })).status, 200);
    assert.deepStrictEqual(forgot, ['gemini'], 'the same one again: not a change');
    assert.strictEqual((await on({ login: 'start' })).json.geminiProject, 'my-team-123', 'left out: the one kept stays');
    assert.strictEqual((await on({ login: 'start', project: 'example.com:my-team-123' })).json.geminiProject, 'example.com:my-team-123');
    assert.strictEqual((await on({ login: 'start', project: 7 })).json.geminiProject, 'example.com:my-team-123', 'not text: as if left out');
    // emptied: none from now on
    assert.strictEqual((await on({ login: 'start', project: '' })).json.geminiProject, '');
    assert.deepStrictEqual(forgot, ['gemini', 'gemini', 'gemini']);
    assert.strictEqual((await on({ login: 'look', job: 'g1' })).json.job.state, 'waiting');
    const gone = await on({ login: 'look', job: 'gone' });
    assert.ok(gone.status === 400 && /這個登入已經結束/.test(gone.json.error));
    assert.strictEqual((await on({ login: 'code', job: 'g1', code: '4/0Amade-up_code' })).json.job.state, 'checking');
    assert.strictEqual((await on({ login: 'code', job: 'gone', code: 'x' })).status, 400);
    assert.strictEqual((await on({ login: 'cancel', job: 'g1' })).json.job.state, 'cancelled');
    assert.strictEqual((await on({ login: 'whatever' })).status, 400);
    assert.deepStrictEqual(seen, [['start'], ['start'], ['start'], ['start'], ['start'], ['start'], ['start'], ['code', 'g1', '4/0Amade-up_code'], ['code', 'gone', 'x'], ['cancel', 'g1']],
      'every one went to Gemini\'s sign-in; none to Claude\'s or Codex\'s');
    // the Gemini line of the answer carries what its CLI says, so the page can offer 登入
    const src = (await call('GET')).json.sources.find((x) => x.provider === 'gemini');
    assert.ok(src && src.who && src.who.loggedIn === false && src.installed === true, JSON.stringify(src));
  } finally { s.close(); }
});

test('adding a Codex / Gemini plan is signing it in: the board adds it when that sign-in ends well, never before, and not when it is cancelled (asked 2026-12-13, said again 2026-12-26)', async () => {
  const acctLogin = { start: () => ({ ok: true, job: {} }), view: () => null, code: () => ({ ok: true }), cancel: () => ({ ok: true }) };
  // the two sign-ins stood in for: a job per start; end(id) is the CLI saying that sign-in went through
  const stand = (provider) => {
    const jobs = new Map(); let n = 0;
    const view = (id) => { const j = jobs.get(id); return j ? { id, provider, state: j.state, url: 'https://made-up.example/' + id, note: '', error: '', kind: '' } : null; };
    const L = {
      start() { const id = provider[0] + (++n); jobs.set(id, { state: 'waiting' }); return { ok: true, job: view(id) }; },
      view, code: (id) => ({ ok: true, job: view(id) }),
      cancel(id) { const j = jobs.get(id); if (j && j.state === 'waiting') j.state = 'cancelled'; return { ok: true, job: view(id) }; },
      active: () => null,
      end(id) { jobs.get(id).state = 'done'; L.onSignedIn(id); },
    };
    return L;
  };
  const cxLogin = stand('codex'), gmLogin = stand('gemini');
  const is = (loggedIn) => (loggedIn === null ? null : { loggedIn, kind: '', email: '', plan: '' });
  const said = { codex: false, gemini: false }; let answer = async () => is(true);   // answer: what Gemini says when asked after a sign-in
  let notKnown = null;   // why the last look at Gemini came to "not known" (lib/whoami.js geminiWhy)
  const who = { claude: () => null, codex: () => is(said.codex), gemini: () => is(said.gemini), geminiAnswer: () => answer(), geminiWhy: () => notKnown, settle: () => Promise.resolve(), forget() {}, forgetClaude() {} };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, cxLogin, gmLogin, who, geminiBin: () => '/made-up/gemini', codexBin: () => '/made-up/codex' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, body) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path: '/api/accounts', method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const on = (body) => call('POST', body);
  const flat = (q) => q.map((i) => ({ provider: i.provider, accountId: i.accountId, label: i.label, enabled: i.enabled }));
  const queue = async () => (await call('GET')).json.queue;
  const ids = async () => (await queue()).map((i) => i.id);
  const first = await call('GET');
  const before = flat(first.json.queue.filter((i) => i.provider === 'claude'));   // (this file's servers share one home: left as found)
  const nameOf = (id) => first.json.sources.find((x) => x.id === id).display;
  try {
    await on({ queue: before });
    // by hand, signed out: refused, and where to do it is said - for a page still open from before
    for (const [provider, accountId, name] of [['codex', 'plus', 'Codex'], ['gemini', 'code-assist', 'Gemini']]) {
      const r = await on({ queue: before.concat([{ provider, accountId, enabled: true }]) });
      assert.ok(r.status === 400 && new RegExp('^' + name + ' 還沒登入：.*按「登入並加入」').test(r.json.error), JSON.stringify(r.json).slice(0, 200));
      // (its API key plan has no 登入並加入: the refusal names what its row has)
      const k = await on({ queue: before.concat([{ provider, accountId: 'api-key', enabled: true }]) });
      assert.ok(k.status === 400 && new RegExp('^' + name + ' 還沒登入：這個方案用 API key。.*再按「重新檢查」$').test(k.json.error) && !/登入並加入/.test(k.json.error), JSON.stringify(k.json).slice(0, 200));
    }
    assert.ok(!(await ids()).some((x) => /^(codex|gemini):/.test(x)));
    // a plan that is not one: said, no sign-in started
    for (const provider of ['codex', 'gemini']) {
      const r = await on({ login: 'start', provider, add: { accountId: 'no-such-plan' } });
      assert.ok(r.status === 400 && /找不到要加入的這個 (Codex|Gemini) 方案/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    }
    // ── Codex: nothing is added while the sign-in waits; cancelled, nothing is added at all ──
    let st = await on({ login: 'start', provider: 'codex', add: { accountId: 'plus' } });
    assert.ok(st.status === 200 && st.json.job.state === 'waiting', JSON.stringify(st.json).slice(0, 200));
    assert.ok(!(await ids()).includes('codex:plus'), 'not added before the sign-in has ended');
    assert.strictEqual((await on({ login: 'cancel', job: st.json.job.id, provider: 'codex' })).json.job.state, 'cancelled');
    assert.ok(!(await ids()).includes('codex:plus'), 'cancelled: not added');
    // signed in: added at the end, on, and the look says what was added
    st = await on({ login: 'start', provider: 'codex', add: { accountId: 'plus' } });
    said.codex = null; cxLogin.end(st.json.job.id);   // (asked again who it is: not known for a moment)
    let lk = await on({ login: 'look', job: st.json.job.id, provider: 'codex' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added], ['done', nameOf('codex:plus')], JSON.stringify(lk.json.job));
    let q = await queue();
    assert.deepStrictEqual([q[q.length - 1].id, q[q.length - 1].enabled], ['codex:plus', true], 'at the end of the queue, on');
    assert.deepStrictEqual(lk.json.queue.map((i) => i.id), q.map((i) => i.id), 'the same answer carries the queue as it is now');
    said.codex = true;
    // a sign-in that was not an add (登入 on a line already in the queue) adds nothing
    answer = async () => is(true);
    st = await on({ login: 'start', provider: 'gemini' });
    said.gemini = null; gmLogin.end(st.json.job.id);
    await new Promise((r) => setImmediate(r));
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added], ['done', undefined]);
    assert.ok(!(await ids()).some((x) => x.startsWith('gemini:')));
    // ── Gemini: Google signed in is not yet Gemini usable - until its CLI has said, the job reads checking ──
    let release; answer = () => new Promise((r) => { release = r; });
    st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    gmLogin.end(st.json.job.id);
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.strictEqual(lk.json.job.state, 'checking', 'not said to be done before Gemini has answered');
    assert.ok(!(await ids()).includes('gemini:code-assist'));
    // ...and it is still that sign-in (review 2026-12-26): another plan asked for meanwhile is told to wait - it does not
    // take the first one's place - and a second start is given the same job: no new sign-in beside the one being settled
    const other = await on({ login: 'start', provider: 'gemini', add: { accountId: 'api-key' } });
    assert.ok(other.status === 400 && other.json.error.startsWith('另一個頁面正在登入並加入「' + nameOf('gemini:code-assist') + '」'), JSON.stringify(other.json).slice(0, 200));
    const same = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    assert.deepStrictEqual([same.status, same.json.job.id, same.json.job.state, same.json.already], [200, st.json.job.id, 'checking', true], JSON.stringify(same.json).slice(0, 200));
    const bare = await on({ login: 'start', provider: 'gemini' });
    assert.deepStrictEqual([bare.status, bare.json.job.id, bare.json.job.state], [200, st.json.job.id, 'checking'], 'the 登入 of a queue line meanwhile: the same job too');
    // it needs a Google Cloud project: failed, with the field for it; nothing added
    release(Object.assign(is(false), { needs: 'project', why: '這個 Google 帳號要另外指定 Google Cloud 專案才能用 Gemini' }));
    await new Promise((r) => setImmediate(r));
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.kind, lk.json.job.error], ['failed', 'project', '這個 Google 帳號要另外指定 Google Cloud 專案才能用 Gemini']);
    assert.ok(!(await ids()).includes('gemini:code-assist'), 'signed in at Google but not usable: not added');
    // Gemini gives no answer in time (or one not understood), or the asking itself fails: not known is not signed in - failed, said, nothing added
    // (why it is not known is said as it was: no answer in time, an error in Gemini's own words, or its program gone)
    const LATE = /Gemini 等了一分多鐘都沒有回答開不開得了對話，看板不能確定它能用，所以沒有當成登入完成。按「再試一次」重新確認$/;
    for (const [none, why, re] of [
      [async () => null, null, LATE], [async () => null, { why: 'timeout', text: '' }, LATE],
      [async () => null, { why: 'error', text: 'Quota project not set.' }, /^Google 那邊登入好了，但 Gemini 開對話時回了一個看板不認得的錯誤：「Quota project not set\.」。看板不能確定它能用，所以沒有當成登入完成。照這個錯誤處理後按「再試一次」$/],
      [async () => null, { why: 'left', text: '' }, /^Google 那邊登入好了，但 Gemini 還沒回答開不開得了對話，它的程式就結束了。看板不能確定它能用，所以沒有當成登入完成。按「再試一次」重新確認$/],
      [async () => null, { why: 'start', text: 'spawn EPERM' }, /它的程式就結束了（spawn EPERM）。看板不能確定它能用/],
      [async () => ({ loggedIn: 'yes' }), null, LATE], [async () => { throw new Error('made-up failure'); }, null, LATE]]) {
      answer = none; notKnown = why;
      st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
      gmLogin.end(st.json.job.id);
      await new Promise((r) => setImmediate(r));
      lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
      assert.deepStrictEqual([lk.json.job.state, lk.json.job.kind, lk.json.job.added], ['failed', '', undefined], JSON.stringify(lk.json.job));
      assert.match(lk.json.job.error, re);
      assert.ok(!(await ids()).includes('gemini:code-assist'), 'not known: not added');
    }
    notKnown = null;
    // Google would not serve the account when Gemini was asked again (one sentence of Google's for a personal account and
    // for a company one with no project): failed as that - a kind of its own, the reason as it was said - nothing added
    answer = async () => Object.assign(is(false), { needs: 'refused', why: 'Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。' });
    st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    gmLogin.end(st.json.job.id);
    await new Promise((r) => setImmediate(r));
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.kind, lk.json.job.error, lk.json.job.added], ['failed', 'refused', 'Google 沒讓這個帳號登入 Gemini CLI，原因看它是哪一種帳號。', undefined], JSON.stringify(lk.json.job));
    assert.ok(!(await ids()).includes('gemini:code-assist'), 'refused: not added');
    // a project given while Gemini is still being asked (that look was asked with the old one): a new sign-in, not the one being checked
    answer = () => new Promise((r) => { release = r; });
    st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    gmLogin.end(st.json.job.id);
    let nw = await on({ login: 'start', provider: 'gemini', project: 'other-team-9', add: { accountId: 'code-assist' } });
    assert.ok(nw.status === 200 && nw.json.job.id !== st.json.job.id && nw.json.job.state === 'waiting', JSON.stringify(nw.json.job));
    await on({ login: 'cancel', job: nw.json.job.id, provider: 'gemini' });
    release(is(true)); await new Promise((r) => setImmediate(r));
    assert.ok(!(await ids()).includes('gemini:code-assist'), 'the look that came back was the old sign-in\'s: nothing added by it');
    // cancelled while Gemini is still being asked: not added though the answer comes back good - and the next start is a new sign-in
    answer = () => new Promise((r) => { release = r; });
    st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    gmLogin.end(st.json.job.id);
    await on({ login: 'cancel', job: st.json.job.id, provider: 'gemini' });
    nw = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    assert.ok(nw.status === 200 && nw.json.job.id !== st.json.job.id && nw.json.job.state === 'waiting', 'not handed the cancelled one back: ' + JSON.stringify(nw.json.job));
    await on({ login: 'cancel', job: nw.json.job.id, provider: 'gemini' });
    release(is(true)); await new Promise((r) => setImmediate(r));
    assert.ok(!(await ids()).includes('gemini:code-assist'), 'cancelled: not added');
    // again with the project, and a conversation opens: kept, added, said
    answer = async () => is(true);
    st = await on({ login: 'start', provider: 'gemini', project: 'my-team-123', add: { accountId: 'code-assist' } });
    assert.strictEqual(st.json.geminiProject, 'my-team-123');
    gmLogin.end(st.json.job.id);
    await new Promise((r) => setImmediate(r));
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added], ['done', nameOf('gemini:code-assist')], JSON.stringify(lk.json.job));
    q = await queue();
    assert.deepStrictEqual([q[q.length - 1].id, q[q.length - 1].enabled], ['gemini:code-assist', true]);
    said.gemini = true;
    // in the queue already: signing in again with the same add is taken, and it is not there twice
    st = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    assert.strictEqual(st.status, 200);
    gmLogin.end(st.json.job.id);
    await new Promise((r) => setImmediate(r));
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added, lk.json.job.addError], ['done', undefined, undefined], 'signed in, and nothing is said to have gone wrong: it was there already');
    assert.strictEqual((await ids()).filter((x) => x === 'gemini:code-assist').length, 1);
    // put in the queue by hand while its sign-in was still open (signed in elsewhere meanwhile): the sign-in ending adds no second one, and says nothing went wrong
    st = await on({ login: 'start', provider: 'codex', add: { accountId: 'api-key' } });
    assert.strictEqual((await on({ queue: flat(await queue()).concat([{ provider: 'codex', accountId: 'api-key', enabled: true }]) })).status, 200);
    cxLogin.end(st.json.job.id);
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'codex' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added, lk.json.job.addError], ['done', undefined, undefined]);
    assert.strictEqual((await ids()).filter((x) => x === 'codex:api-key').length, 1);
    // signed in now: added by hand as before (the other plan of the same CLI)
    const more = await on({ queue: flat(await queue()).concat([{ provider: 'gemini', accountId: 'api-key', enabled: true }]) });
    assert.strictEqual(more.status, 200, JSON.stringify(more.json).slice(0, 200));
  } finally {
    await on({ queue: before }); await on({ login: 'start', provider: 'gemini', project: '' });
    s.close();
  }
});

// review 2026-12-26. Asking Gemini whether it is signed in starts its whole CLI (seconds, its MCP servers with it), and
// the quota poll carries the accounts with every answer: a Gemini that was merely installed was started every few
// minutes for good. Now it is asked while the account settings are open (GET ?who=1, and what is pressed there), a
// Gemini in the queue every half hour - and one that is neither, not at all.
test('Gemini is asked whether it is signed in only while the account settings are open or when it is in the queue; 重新檢查 asks again now; one sign-in adds one plan', async () => {
  const acctLogin = { start: () => ({ ok: true, job: {} }), view: () => null, code: () => ({ ok: true }), cancel: () => ({ ok: true }) };
  // a sign-in that is one at a time, as the real ones are: a second start is handed the one under way
  const stand = (provider) => {
    const jobs = new Map(); let n = 0, live = null;
    const view = (id) => { const j = jobs.get(id); return j ? { id, provider, state: j.state, url: '', note: '', error: '', kind: '' } : null; };
    const L = {
      start() { if (live) return { ok: true, job: view(live), already: true }; const id = provider[0] + (++n); jobs.set(id, { state: 'waiting' }); live = id; return { ok: true, job: view(id) }; },
      view, code: (id) => ({ ok: true, job: view(id) }),
      cancel(id) { const j = jobs.get(id); if (j && j.state === 'waiting') { j.state = 'cancelled'; if (live === id) live = null; } return { ok: true, job: view(id) }; },
      active: () => (live ? view(live) : null),
      end(id) { jobs.get(id).state = 'done'; if (live === id) live = null; L.onSignedIn(id); },
    };
    return L;
  };
  const cxLogin = stand('codex'), gmLogin = stand('gemini');
  const is = (loggedIn) => ({ loggedIn, kind: '', email: '', plan: '' });
  const asked = [], forgot = []; let kept = is(true);
  const who = { claude: () => null, codex: () => is(true), gemini: (o) => { asked.push(o && o.soon ? 'soon' : 'plain'); return kept; }, geminiKept: () => { asked.push('kept'); return kept; },
    geminiAnswer: async () => is(true), settle: () => Promise.resolve(), forget: (k) => { forgot.push(k); }, forgetClaude() {} };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, cxLogin, gmLogin, who, geminiBin: () => '/made-up/gemini', codexBin: () => '/made-up/codex' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, body, path) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path: path || '/api/accounts', method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const on = (body) => call('POST', body);
  const flat = (q) => q.map((i) => ({ provider: i.provider, accountId: i.accountId, label: i.label, enabled: i.enabled }));
  const first = await call('GET');
  const before = flat(first.json.queue.filter((i) => i.provider === 'claude'));   // (this file's servers share one home: left as found)
  const nameOf = (id) => first.json.sources.find((x) => x.id === id).display;
  const gm = (r) => r.json.sources.find((x) => x.provider === 'gemini');
  try {
    // installed, not in the queue, the settings not open: the quota poll and a plain look start nothing
    asked.length = 0;
    let r = await call('GET', null, '/api/quota');
    assert.ok(r.status === 200 && Array.isArray(r.json.sources), 'the quota answer carries the accounts');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'kept'), 'the quota poll: only what is kept - ' + JSON.stringify(asked));
    assert.strictEqual(gm(r).who.loggedIn, true, 'and what is kept is shown');
    asked.length = 0;
    r = await call('GET');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'kept'), 'a look from elsewhere on the page (the war room): the same - ' + JSON.stringify(asked));
    // the account settings looking again for a Codex row alone (no Gemini row drawn there) say so: not a reason to start Gemini
    asked.length = 0;
    r = await call('GET', null, '/api/accounts?who=1&only=codex');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'kept'), 'only=codex: ' + JSON.stringify(asked));
    // the account settings say they are open: asked, the way that shows a sign-in made elsewhere soon
    asked.length = 0;
    r = await call('GET', null, '/api/accounts?who=1');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'soon'), JSON.stringify(asked));
    // ...and for a little while after, the quota poll rides on that
    asked.length = 0;
    await call('GET', null, '/api/quota');
    assert.ok(asked.every((a) => a === 'soon'), JSON.stringify(asked));
    // 重新檢查: what is kept is dropped, so the next looks ask afresh; only for the three the board can ask
    forgot.length = 0;
    r = await on({ recheck: 'gemini' });
    assert.ok(r.status === 200 && r.json.ok === true && Array.isArray(r.json.sources), JSON.stringify(r.json).slice(0, 200));
    assert.deepStrictEqual(forgot, ['gemini']);
    r = await on({ recheck: 'codex' });
    assert.deepStrictEqual([r.status, forgot], [200, ['gemini', 'codex']]);
    r = await on({ recheck: 'copilot' });
    assert.deepStrictEqual([r.status, forgot], [200, ['gemini', 'codex', 'copilot']]);
    r = await on({ recheck: 'claude' });
    assert.ok(r.status === 400 && /只能重新檢查 Codex、Copilot、Gemini 或 Antigravity/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    assert.deepStrictEqual(forgot, ['gemini', 'codex', 'copilot'], 'nothing dropped for anything else');
    // ── one sign-in adds one plan: a second page asking the sign-in under way to add another is told ──
    kept = is(false);
    let a = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    assert.ok(a.status === 200 && a.json.job.state === 'waiting');
    let b = await on({ login: 'start', provider: 'gemini', add: { accountId: 'api-key' } });
    assert.strictEqual(b.status, 400, JSON.stringify(b.json).slice(0, 200));
    assert.ok(b.json.error.startsWith('另一個頁面正在登入並加入「' + nameOf('gemini:code-assist') + '」'), b.json.error);
    // the same plan again (the same page, drawn anew), or no plan at all (登入 on a line in the queue): the sign-in under way, untouched
    b = await on({ login: 'start', provider: 'gemini', add: { accountId: 'code-assist' } });
    assert.deepStrictEqual([b.status, b.json.job.id], [200, a.json.job.id]);
    b = await on({ login: 'start', provider: 'gemini' });
    assert.deepStrictEqual([b.status, b.json.job.id], [200, a.json.job.id]);
    kept = is(true);
    gmLogin.end(a.json.job.id);
    await new Promise((res) => setImmediate(res));
    const lk = await on({ login: 'look', job: a.json.job.id, provider: 'gemini' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added], ['done', nameOf('gemini:code-assist')], 'the first one\'s plan is the one added: ' + JSON.stringify(lk.json.job));
    assert.deepStrictEqual(lk.json.queue.filter((i) => i.provider === 'gemini').map((i) => i.id), ['gemini:code-assist']);
    // Codex the same
    a = await on({ login: 'start', provider: 'codex', add: { accountId: 'plus' } });
    b = await on({ login: 'start', provider: 'codex', add: { accountId: 'api-key' } });
    assert.ok(b.status === 400 && b.json.error.startsWith('另一個頁面正在登入並加入「' + nameOf('codex:plus') + '」'), JSON.stringify(b.json).slice(0, 200));
    await on({ login: 'cancel', job: a.json.job.id, provider: 'codex' });
    // cancelled: the other plan can be started now
    b = await on({ login: 'start', provider: 'codex', add: { accountId: 'api-key' } });
    assert.strictEqual(b.status, 200);
    await on({ login: 'cancel', job: b.json.job.id, provider: 'codex' });
    // ── in the queue, nobody looking (the settings last open a good while ago): asked, the unhurried way ──
    const real = Date.now; let t = real();
    Date.now = () => t;
    try {
      t += 10 * 60 * 1000; asked.length = 0;
      await call('GET', null, '/api/quota');
      assert.ok(asked.length > 0 && asked.every((x) => x === 'plain'), 'in the queue: asked, every half hour - ' + JSON.stringify(asked));
    } finally { Date.now = real; }
  } finally {
    await on({ queue: before });
    s.close();
  }
});

test('adding a Copilot plan is signing it in: added only once its CLI says it is signed in; asked only in the queue or with the account settings open (2026-12-27)', async () => {
  const acctLogin = { start: () => ({ ok: true, job: {} }), view: () => null, code: () => ({ ok: true }), cancel: () => ({ ok: true }) };
  // Copilot's sign-in stood in for, one at a time as the real one is; end(id) is `copilot login` ending with status 0
  const jobs = new Map(); let n = 0, live = null;
  const view = (id) => { const j = jobs.get(id); return j ? { id, provider: 'copilot', state: j.state, url: 'https://github.com/login/device', code: 'AB12-CD34', error: '' } : null; };
  const cpLogin = {
    start() { if (live) return { ok: true, job: view(live), already: true }; const id = 'p' + (++n); jobs.set(id, { state: 'waiting' }); live = id; return { ok: true, job: view(id) }; },
    view, cancel(id) { const j = jobs.get(id); if (j && j.state === 'waiting') { j.state = 'cancelled'; if (live === id) live = null; } return { ok: true, job: view(id) }; },
    active: () => (live ? view(live) : null),
    end(id) { jobs.get(id).state = 'done'; if (live === id) live = null; cpLogin.onSignedIn(id); },
  };
  const is = (loggedIn) => (loggedIn === null ? null : { loggedIn, kind: loggedIn ? '沿用 gh 的登入' : '', email: loggedIn ? 'octo-test' : '', plan: '' });
  const asked = [], forgot = []; let said = false, answers = [];
  // answer(): what Copilot says when asked right after a sign-in - held until let go, so the moment in between is seen
  const answer = () => new Promise((res) => { answers.push(res); });
  const who = { claude: () => null, codex: () => null, gemini: () => null, copilot: () => { asked.push('ask'); return is(said); }, copilotKept: () => { asked.push('kept'); return is(said); },
    copilotAnswer: () => answer(), settle: () => Promise.resolve(), forget: (k) => { forgot.push(k); }, forgetClaude() {} };
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, cpLogin, who, copilotBin: () => '/made-up/copilot', codexBin: () => '', geminiBin: () => '' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, body, path) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path: path || '/api/accounts', method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const on = (body) => call('POST', body);
  const flat = (q) => q.map((i) => ({ provider: i.provider, accountId: i.accountId, label: i.label, enabled: i.enabled }));
  const ids = async () => (await call('GET')).json.queue.map((i) => i.id);
  const tick = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  // installed, not in the queue, the settings not open: a look and the quota poll start nothing - what was last heard is shown
  const first = await call('GET');
  const before = flat(first.json.queue.filter((i) => i.provider === 'claude'));   // (this file's servers share one home: left as found)
  const nameOf = (id) => first.json.sources.find((x) => x.id === id).display;
  const cp = (r) => r.json.sources.find((x) => x.id === 'copilot:pro');
  try {
    assert.ok(first.json.signIns.includes('copilot'), 'the page is told this board asks about Copilot and can sign it in');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'kept'), 'a look from elsewhere: only what is kept - ' + JSON.stringify(asked));
    asked.length = 0;
    await call('GET', null, '/api/quota');
    assert.ok(asked.every((a) => a === 'kept'), 'the quota poll: ' + JSON.stringify(asked));
    // the account settings say they are open - with or without a Gemini row drawn: asked
    asked.length = 0;
    let r = await call('GET', null, '/api/accounts?who=1&only=codex');
    assert.ok(asked.length > 0 && asked.every((a) => a === 'ask'), JSON.stringify(asked));
    assert.deepStrictEqual([cp(r).who.loggedIn, cp(r).status, cp(r).usable], [false, '未登入', false], 'signed out: said on the row, and not usable');
    await on({ queue: before });
    // by hand, signed out: refused, and where to do it is said - for a page still open from before
    r = await on({ queue: before.concat([{ provider: 'copilot', accountId: 'pro', enabled: true }]) });
    assert.ok(r.status === 400 && /^Copilot 還沒登入：.*選 Copilot，再按「登入並加入」/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    r = await on({ login: 'start', provider: 'copilot', add: { accountId: 'no-such-plan' } });
    assert.ok(r.status === 400 && /找不到要加入的這個 Copilot 方案/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    // nothing is added while the sign-in waits; cancelled, nothing is added at all
    let st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'pro' } });
    assert.ok(st.status === 200 && st.json.job.state === 'waiting' && st.json.job.code === 'AB12-CD34' && st.json.job.provider === 'copilot', JSON.stringify(st.json.job));
    assert.ok(!(await ids()).includes('copilot:pro'), 'not added before the sign-in has ended');
    assert.strictEqual((await on({ login: 'cancel', job: st.json.job.id, provider: 'copilot' })).json.job.state, 'cancelled');
    assert.ok(!(await ids()).includes('copilot:pro'), 'cancelled: not added');
    // the sign-in ended well: not done yet - Copilot is asked whether it is signed in, and until it says, nothing is added
    st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'pro' } });
    const j1 = st.json.job.id; forgot.length = 0;
    cpLogin.end(j1); await tick();
    assert.deepStrictEqual(forgot, ['copilot'], 'what was kept is dropped: asked afresh');
    let lk = await on({ login: 'look', job: j1, provider: 'copilot' });
    assert.strictEqual(lk.json.job.state, 'checking', JSON.stringify(lk.json.job));
    assert.ok(!(await ids()).includes('copilot:pro'), 'being checked: not added yet');
    // ...and that is still the same sign-in: pressed again it is handed back, and another page's other plan is told to wait
    r = await on({ login: 'start', provider: 'copilot', add: { accountId: 'pro' } });
    assert.ok(r.status === 200 && r.json.job.id === j1 && r.json.already === true && r.json.job.state === 'checking', JSON.stringify(r.json).slice(0, 200));
    r = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    assert.ok(r.status === 400 && /另一個頁面正在登入並加入「/.test(r.json.error) && r.json.error.includes(nameOf('copilot:pro')), JSON.stringify(r.json).slice(0, 200));
    said = true; answers.shift()(is(true)); await tick();
    lk = await on({ login: 'look', job: j1, provider: 'copilot' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added], ['done', nameOf('copilot:pro')], JSON.stringify(lk.json.job));
    let q = (await call('GET')).json.queue;
    assert.deepStrictEqual([q[q.length - 1].id, q[q.length - 1].enabled, q[q.length - 1].who.email], ['copilot:pro', true, 'octo-test'], 'at the end of the queue, on, and as whom');
    // in the queue: asked on any look, the settings open or not
    asked.length = 0; await call('GET', null, '/api/quota');
    assert.ok(asked.includes('ask'), JSON.stringify(asked));
    // a sign-in that was not an add (登入 on a line of the queue) adds nothing
    st = await on({ login: 'start', provider: 'copilot' });
    cpLogin.end(st.json.job.id); await tick(); answers.shift()(is(true)); await tick();
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'copilot' });
    assert.deepStrictEqual([lk.json.job.state, lk.json.job.added, lk.json.job.addError], ['done', undefined, undefined]);
    assert.ok(!(await ids()).includes('copilot:free'));
    // `copilot login` ended well, yet Copilot says it is not signed in: not done, nothing added, and said
    said = false;
    st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    cpLogin.end(st.json.job.id); await tick(); answers.shift()(is(false)); await tick();
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'copilot' });
    assert.ok(lk.json.job.state === 'failed' && /GitHub 那邊登入完成了，但 Copilot 還是說沒登入/.test(lk.json.job.error) && lk.json.job.added === undefined, JSON.stringify(lk.json.job));
    assert.ok(!(await ids()).includes('copilot:free'), 'not added');
    // ...or gives no answer: not taken for signed in either
    st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    cpLogin.end(st.json.job.id); await tick(); answers.shift()(null); await tick();
    lk = await on({ login: 'look', job: st.json.job.id, provider: 'copilot' });
    assert.ok(lk.json.job.state === 'failed' && /問不到 Copilot 認不認得這個登入/.test(lk.json.job.error), JSON.stringify(lk.json.job));
    assert.ok(!(await ids()).includes('copilot:free'));
    // cancelled while it is being checked: whatever Copilot says then, nothing is added
    st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    const j2 = st.json.job.id;
    cpLogin.end(j2); await tick();
    await on({ login: 'cancel', job: j2, provider: 'copilot' });
    said = true; answers.shift()(is(true)); await tick();   // (signed in for real: only the cancel keeps it out)
    assert.ok(!(await ids()).includes('copilot:free'), 'the one given up adds nothing');
    // ...and a start made before that answer is in is a new sign-in, not the one given up
    st = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    const j3 = st.json.job.id;
    cpLogin.end(j3); await tick();
    await on({ login: 'cancel', job: j3, provider: 'copilot' });
    r = await on({ login: 'start', provider: 'copilot', add: { accountId: 'free' } });
    assert.ok(r.status === 200 && r.json.job.id !== j3 && r.json.job.state === 'waiting', 'a new sign-in: ' + JSON.stringify(r.json.job));
    answers.shift()(is(true)); await tick();
    assert.ok(!(await ids()).includes('copilot:free'), 'the answer to the one given up adds nothing to the new one either');
    await on({ login: 'cancel', job: r.json.job.id, provider: 'copilot' });
    said = false;
    // known to be signed out, a Copilot line of the queue is not switched to, and where to sign in is said
    said = false;
    r = await on({ switchItem: 'copilot:pro' });
    assert.ok(r.status === 400 && /^Copilot 還沒登入：先到 設定 →「帳號」在 Copilot 那一列按「登入」$/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    r = await on({ login: 'nonsense', provider: 'copilot' });
    assert.ok(r.status === 400 && /不認得的登入動作/.test(r.json.error));
    r = await on({ login: 'look', job: 'gone', provider: 'copilot' });
    assert.ok(r.status === 400 && /這個登入已經結束/.test(r.json.error));
  } finally {
    await on({ queue: before }).catch(() => null);
    await new Promise((res) => s.close(res));
  }
});

// ── Antigravity, the fifth provider (2026-12-27) ──
// The sign-in is lib/antigravitylogin.js itself, on a made-up process that prints what agy 1.6.4 printed (the address
// made up); who says it is signed in is stood in for, held until let go.
function agyServer(o = {}) {
  const { AntigravityLogin } = require('../lib/antigravitylogin');
  const acctCalls = [];
  const acctLogin = { start: (x) => { acctCalls.push(x); return { ok: true, job: { id: 'claude-job', state: 'starting' } }; }, view: () => null, code: () => ({ ok: true }), cancel: () => ({ ok: true }) };
  const agys = [];   // every `agy login --no-browser` "started"
  const spawn = (file, args) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.file = file; p.args = args; p.wrote = []; p.killed = 0;
    p.stdin = { write: (s) => { p.wrote.push(String(s)); }, end() {}, on() {} };
    p.kill = () => { p.killed++; };
    p.say = (s) => p.stdout.emit('data', Buffer.from(s));
    agys.push(p);
    return p;
  };
  const agLogin = new AntigravityLogin({ agyBin: () => (o.noAgy ? '' : '/made-up/agy'), spawn, platform: 'linux', env: () => ({ PATH: 'p' }), cwd: () => WORK });
  const is = (loggedIn) => (loggedIn === null ? null : { loggedIn, kind: '', email: loggedIn ? 'someone@example.com' : '', plan: '' });
  const st = { said: false, asked: [], forgot: [], answers: [] };
  const who = { claude: () => null, codex: () => null, gemini: () => null, copilot: () => null,
    antigravity: () => { st.asked.push('ask'); return is(st.said); }, antigravityKept: () => { st.asked.push('kept'); return is(st.said); },
    antigravityAnswer: () => new Promise((res) => { st.answers.push(res); }), settle: () => Promise.resolve(), forget: (k) => { st.forgot.push(k); }, forgetClaude() {} };
  return { acctLogin, acctCalls, agLogin, agys, who, is, st };
}
const AGY_URL = 'https://accounts.google.com/o/oauth2/auth?client_id=x.apps.googleusercontent.com&response_type=code&state=one';
const AGY_ASK = 'Open this URL in a browser to sign in with Google:\n\n  ' + AGY_URL + '\n\nPaste the authorization code (or full callback URL) and press Enter:\n';
const agyPlans = (names) => 'Select a plan for someone@example.com:\n' + names.map((s, i) => '  ' + (i + 1) + '. ' + s + '\n').join('') + 'Enter plan number (1-' + names.length + ', or q to cancel): ';

test('adding Antigravity is signing it in: the link, the code, the plan when there are several - added only once agy says it is signed in (2026-12-27)', async () => {
  const { acctLogin, acctCalls, agLogin, agys, who, is, st } = agyServer();
  const refreshed = [];   // what cc-statusline would be asked to gather
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out, acctLogin, agLogin, who, agyBin: () => '/made-up/agy', codexBin: () => '', copilotBin: () => '', geminiBin: () => '',
    refreshProviderQuota: async (id) => { refreshed.push(id); return { ok: true, asked: true }; } });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, body, path) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path: path || '/api/accounts', method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json, text: t }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const on = (body) => call('POST', body);
  const flat = (q) => q.map((i) => ({ provider: i.provider, accountId: i.accountId, label: i.label, enabled: i.enabled }));
  const ids = async () => (await call('GET')).json.queue.map((i) => i.id);
  const tick = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const look = async (id) => (await on({ login: 'look', job: id, provider: 'antigravity' })).json.job;
  const first = await call('GET');
  const before = flat(first.json.queue.filter((i) => i.provider === 'claude'));   // (this file's servers share one home: left as found)
  const ag = (r) => r.json.sources.find((x) => x.id === 'antigravity:google');
  let closed = false;
  try {
    // ── what the page is told: this board signs Antigravity in, its one plan, its CLI is there ──
    assert.ok(first.json.signIns.includes('antigravity'), 'the page is told this board asks about Antigravity and can sign it in');
    assert.deepStrictEqual(first.json.sources.filter((x) => x.provider === 'antigravity').map((x) => [x.id, x.accountId, x.label, x.display, x.installed, x.planLabelOnly, x.inQueue]),
      [['antigravity:google', 'google', 'Antigravity', 'Antigravity', true, false, false]], 'one plan, named with no plan word');
    assert.ok(st.asked.length > 0 && st.asked.every((a) => a === 'kept'), 'a look from elsewhere: only what is kept - ' + JSON.stringify(st.asked));
    const feat = (await call('GET', null, '/api/sessions')).json.features;
    assert.deepStrictEqual([feat.antigravity.installed, typeof feat.antigravity.installHint, /Antigravity/.test(feat.antigravity.installHint)], [true, 'string', true]);
    // the account settings say they are open: asked - signed out is said on its row, and it is not usable
    st.asked.length = 0;
    let r = await call('GET', null, '/api/accounts?who=1');
    assert.ok(st.asked.includes('ask'), JSON.stringify(st.asked));
    assert.deepStrictEqual([ag(r).who.loggedIn, ag(r).status, ag(r).usable, ag(r).signedIn], [false, '未登入', false, false]);
    // by hand, signed out: refused, and where to do it is said
    r = await on({ queue: before.concat([{ provider: 'antigravity', accountId: 'google', enabled: true }]) });
    assert.ok(r.status === 400 && /^Antigravity 還沒登入：.*選 Antigravity，再按「登入並加入」/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    r = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'no-such-plan' } });
    assert.ok(r.status === 400 && /找不到要加入的這個 Antigravity 方案/.test(r.json.error), JSON.stringify(r.json).slice(0, 200));
    assert.strictEqual(agys.length, 0, 'no sign-in was started for it');

    // ── start: agy is started with no browser; the link is shown once agy asks for the code ──
    let stt = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    assert.deepStrictEqual([stt.status, stt.json.job.state, stt.json.job.provider, stt.json.job.url], [200, 'starting', 'antigravity', ''], JSON.stringify(stt.json.job));
    const j1 = stt.json.job.id;
    assert.deepStrictEqual([agys.length, agys[0].file, agys[0].args], [1, '/made-up/agy', ['login', '--no-browser']]);
    r = await on({ login: 'code', job: j1, provider: 'antigravity', code: '4/0AbCd' });
    assert.ok(r.status === 400 && /登入連結還沒準備好/.test(r.json.error), 'no code before the link is there');
    agys[0].say(AGY_ASK);
    let lk = await look(j1);
    assert.deepStrictEqual([lk.state, lk.url, lk.error, lk.kind, lk.plans], ['waiting', AGY_URL, '', '', undefined]);
    assert.ok(!(await ids()).includes('antigravity:google'), 'not added while the sign-in waits');
    // pressed again while it waits: the same sign-in, no second agy
    r = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    assert.deepStrictEqual([r.json.job.id, r.json.already, agys.length], [j1, true, 1]);
    // ── the code: passed to agy as one line ──
    r = await on({ login: 'code', job: j1, provider: 'antigravity', code: 'ab cd' });
    assert.ok(r.status === 400 && /整段貼上/.test(r.json.error));
    r = await on({ login: 'plan', job: j1, provider: 'antigravity', plan: 1 });
    assert.ok(r.status === 400 && /現在沒有要選的方案/.test(r.json.error), 'no plan is chosen before agy asks');
    r = await on({ login: 'code', job: j1, provider: 'antigravity', code: '4/0AbCd-efg' });
    assert.deepStrictEqual([r.status, r.json.job.state, agys[0].wrote], [200, 'checking', ['4/0AbCd-efg\n']]);
    // ── agy lists two plans: the page chooses, and only a number on the list is passed on ──
    agys[0].say(agyPlans(['Antigravity Starter Quota', 'Google AI Pro']));
    lk = await look(j1);
    assert.deepStrictEqual([lk.state, lk.plans], ['plan', [{ n: 1, name: 'Antigravity Starter Quota' }, { n: 2, name: 'Google AI Pro' }]]);
    assert.ok(!JSON.stringify(lk).includes('example.com'), 'the address agy named is not sent to the page');
    for (const bad of [3, 0, 'q', '', null]) {
      r = await on({ login: 'plan', job: j1, provider: 'antigravity', plan: bad });
      assert.ok(r.status === 400 && /沒有這個方案/.test(r.json.error), JSON.stringify(bad) + ' ' + JSON.stringify(r.json).slice(0, 120));
    }
    r = await on({ login: 'plan', job: j1, provider: 'antigravity' });
    assert.ok(r.status === 400 && /沒有這個方案/.test(r.json.error), 'no number given');
    assert.deepStrictEqual(agys[0].wrote, ['4/0AbCd-efg\n'], 'nothing reached agy');
    r = await on({ login: 'plan', job: j1, provider: 'antigravity', plan: 2 });
    assert.deepStrictEqual([r.status, r.json.job.state, r.json.job.plans, agys[0].wrote], [200, 'checking', undefined, ['4/0AbCd-efg\n', '2\n']]);
    assert.ok(!(await ids()).includes('antigravity:google'), 'not added before agy has ended');
    // ── agy ends 0: not done yet - it is asked whether it is signed in, and until it says, nothing is added ──
    st.forgot.length = 0;
    agys[0].say('Signed in as someone@example.com (Google AI Pro).\n'); agys[0].emit('exit', 0); await tick();
    assert.deepStrictEqual(st.forgot, ['antigravity'], 'what was kept is dropped: asked afresh');
    lk = await look(j1);
    assert.strictEqual(lk.state, 'checking', JSON.stringify(lk));
    assert.ok(!(await ids()).includes('antigravity:google'), 'being checked: not added yet');
    r = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    assert.ok(r.status === 200 && r.json.job.id === j1 && r.json.already === true && r.json.job.state === 'checking' && agys.length === 1, 'still the same sign-in: ' + JSON.stringify(r.json).slice(0, 200));
    st.said = true; st.answers.shift()(is(true)); await tick();
    lk = await look(j1);
    assert.deepStrictEqual([lk.state, lk.added, lk.addError, lk.error], ['done', 'Antigravity', undefined, '']);
    assert.ok(!JSON.stringify(lk).includes('example.com'), 'the job carries no address');
    let q = (await call('GET')).json.queue;
    assert.deepStrictEqual([q[q.length - 1].id, q[q.length - 1].display, q[q.length - 1].enabled, q[q.length - 1].status, q[q.length - 1].who.loggedIn, q[q.length - 1].who.email],
      ['antigravity:google', 'Antigravity', true, '已安裝，額度未知', true, 'someone@example.com'], 'at the end of the queue, on, quota unknown, and as whom (the row, not the job)');
    // in the queue: asked on any look, the settings open or not
    st.asked.length = 0; await call('GET', null, '/api/quota');
    assert.ok(st.asked.includes('ask'), JSON.stringify(st.asked));
    // its quota: never asked yet, said with what to do - nobody else's figures; and ↻ asks cc-statusline for it by its own id
    r = await on({ switchItem: 'antigravity:google' });
    assert.deepStrictEqual([r.status, r.json.defaultProvider, r.json.providerQuota.provider, r.json.providerQuota.unknown, r.json.providerQuota.windows],
      [200, 'antigravity', 'antigravity', 'Antigravity 的額度還沒查過，按 ↻ 查一次', []]);
    r = await call('POST', {}, '/api/quota/refresh');
    assert.deepStrictEqual([r.status, r.json.ok, r.json.asked, r.json.error, refreshed], [200, true, true, undefined, ['antigravity']]);
    await on({ switchItem: 'claude:default' });
    // a sign-in that was not an add (登入 on its line of the queue) adds nothing, and a sign-in with one plan asks the page nothing
    stt = await on({ login: 'start', provider: 'antigravity' });
    agys[1].say(AGY_ASK); await on({ login: 'code', job: stt.json.job.id, provider: 'antigravity', code: 'abc' });
    agys[1].say(agyPlans(['Antigravity Starter Quota']));
    assert.deepStrictEqual([(await look(stt.json.job.id)).state, agys[1].wrote], ['checking', ['abc\n', '1\n']], 'the one plan: answered by the board');
    agys[1].emit('exit', 0); await tick(); st.answers.shift()(is(true)); await tick();
    lk = await look(stt.json.job.id);
    assert.deepStrictEqual([lk.state, lk.added, lk.addError], ['done', undefined, undefined]);
    await on({ queue: before });
    assert.ok(!(await ids()).includes('antigravity:google'));

    // ── agy ended 0, yet says it is not signed in: failed, said, and nothing added ──
    st.said = false;
    stt = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    agys[2].say(AGY_ASK); await on({ login: 'code', job: stt.json.job.id, provider: 'antigravity', code: 'abc' });
    agys[2].emit('exit', 0); await tick(); st.answers.shift()(is(false)); await tick();
    lk = await look(stt.json.job.id);
    assert.ok(lk.state === 'failed' && /^Google 那邊登入完成了，但 Antigravity 還是說沒登入/.test(lk.error) && lk.added === undefined, JSON.stringify(lk));
    assert.ok(!(await ids()).includes('antigravity:google'), 'not added');
    // ...or gives no answer: not taken for signed in either
    stt = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    agys[3].say(AGY_ASK); await on({ login: 'code', job: stt.json.job.id, provider: 'antigravity', code: 'abc' });
    agys[3].emit('exit', 0); await tick(); st.answers.shift()(null); await tick();
    lk = await look(stt.json.job.id);
    assert.ok(lk.state === 'failed' && /^Google 那邊登入完成了，但問不到 Antigravity 認不認得這個登入/.test(lk.error), JSON.stringify(lk));
    assert.ok(!(await ids()).includes('antigravity:google'));
    // a code Google refuses: agy ends 1 - failed with what to do, nobody is asked, nothing added
    stt = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    agys[4].say(AGY_ASK); await on({ login: 'code', job: stt.json.job.id, provider: 'antigravity', code: 'bad' });
    agys[4].stderr.emit('data', Buffer.from('Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n')); agys[4].emit('exit', 1); await tick();
    lk = await look(stt.json.job.id);
    assert.deepStrictEqual([lk.state, lk.kind, /Google 不接受這組代碼/.test(lk.error), st.answers.length], ['failed', 'code', true, 0]);
    // cancelled while it is being checked: whatever agy says then, nothing is added - and the next start is a new sign-in
    stt = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    const j5 = stt.json.job.id;
    agys[5].say(AGY_ASK); await on({ login: 'code', job: j5, provider: 'antigravity', code: 'abc' });
    agys[5].emit('exit', 0); await tick();
    await on({ login: 'cancel', job: j5, provider: 'antigravity' });
    r = await on({ login: 'start', provider: 'antigravity', add: { accountId: 'google' } });
    assert.ok(r.status === 200 && r.json.job.id !== j5 && r.json.job.state === 'starting' && agys.length === 7, 'a new sign-in: ' + JSON.stringify(r.json.job));
    st.said = true; st.answers.shift()(is(true)); await tick();   // (signed in for real: only the cancel keeps it out)
    assert.ok(!(await ids()).includes('antigravity:google'), 'the one given up adds nothing, to the new one either');
    // cancelled while it waits: agy is stopped
    r = await on({ login: 'cancel', job: r.json.job.id, provider: 'antigravity' });
    assert.deepStrictEqual([r.json.job.state, agys[6].killed], ['cancelled', 1]);
    st.said = false;

    // ── 重新檢查, and what is not a sign-in action ──
    st.forgot.length = 0;
    r = await on({ recheck: 'antigravity' });
    assert.deepStrictEqual([r.status, r.json.ok, st.forgot], [200, true, ['antigravity']]);
    r = await on({ login: 'nonsense', provider: 'antigravity' });
    assert.ok(r.status === 400 && /不認得的登入動作/.test(r.json.error));
    r = await on({ login: 'look', job: 'gone', provider: 'antigravity' });
    assert.ok(r.status === 400 && /這個登入已經結束/.test(r.json.error));
    // ── a provider this board does not know: refused in words - it used to start Claude's sign-in ──
    for (const provider of ['newcomer', 'Antigravity', 'gemini ', 7]) {
      for (const login of ['start', 'look', 'code', 'cancel']) {
        r = await on({ login, provider, job: 'x', code: 'y' });
        assert.ok(r.status === 400 && /^不認得「.*」這一家，看板不能替它登入$/.test(r.json.error), JSON.stringify([login, provider, r.json.error]));
      }
    }
    assert.deepStrictEqual(acctCalls, [], 'Claude\'s sign-in was not started for any of them');
    r = await on({ login: 'start', provider: 'claude' });
    assert.deepStrictEqual([r.status, acctCalls.length], [200, 1], 'Claude named, or no provider at all, is still Claude\'s');
    r = await on({ login: 'start' });
    assert.deepStrictEqual([r.status, acctCalls.length], [200, 2]);
    r = await on({ recheck: 'newcomer' });
    assert.ok(r.status === 400 && /只能重新檢查 Codex、Copilot、Gemini 或 Antigravity/.test(r.json.error));

    // ── the board closing ends a sign-in still waiting ──
    stt = await on({ login: 'start', provider: 'antigravity' });
    agys[7].say(AGY_ASK);
    assert.deepStrictEqual([(await look(stt.json.job.id)).state, agys[7].killed], ['waiting', 0]);
    await on({ queue: before }).catch(() => null);
    await new Promise((res) => s.close(res)); closed = true;
    assert.deepStrictEqual([agLogin.view(stt.json.job.id).state, agys[7].killed, agLogin.active()], ['cancelled', 1, null], 'stopped with the board');
  } finally {
    if (!closed) { await on({ queue: before }).catch(() => null); await new Promise((res) => s.close(res)); }
  }
});

test('Antigravity is never opened, asked or verified as another provider; one nobody knows is refused (2026-12-27)', async () => {
  const { acctLogin, agLogin, who } = agyServer();
  let agy = '/made-up/agy';
  const btw = [];
  const out2 = Object.assign({}, out, { btw: async (sid, cwd, question, by) => { btw.push(by && by.provider); return { ok: true, answer: 'x', cost: 0, ms: 1 }; } });
  const p = await freePort(); const s = createServer(TOKEN, p, { channels, noTimers: true, noSchedules: true, out: out2, acctLogin, agLogin, who, agyBin: () => agy, codexBin: () => '/made-up/codex', copilotBin: () => '/made-up/copilot', geminiBin: () => '/made-up/gemini' });
  await new Promise((res) => s.listen(p, '127.0.0.1', res));
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const b = body ? Buffer.from(JSON.stringify(body)) : null;
    const q = http.request({ host: '127.0.0.1', port: p, path, method, headers: Object.assign({ 'x-board-token': TOKEN }, b ? { 'content-type': 'application/json', 'content-length': b.length } : {}) }, (r) => {
      let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (e) {} resolve({ status: r.statusCode, json, text: t }); });
    });
    q.on('error', reject); if (b) q.write(b); q.end();
  });
  const opened = [];
  try {
    // a provider nobody knows: no conversation is opened on whoever the queue sits on
    let r = await call('POST', '/api/new', { cwd: WORK, provider: 'newcomer' });
    assert.deepStrictEqual([r.status, r.json.code, r.json.error], [400, 'provider-unknown', '不認得「newcomer」這一家，沒有開新對話']);
    // Antigravity named, its CLI not there: refused as not installed - with its own words, not another CLI's
    agy = '';
    r = await call('POST', '/api/new', { cwd: WORK, provider: 'antigravity' });
    assert.deepStrictEqual([r.status, r.json.code, r.json.provider, r.json.fallback], [400, 'provider-not-installed', 'antigravity', 'claude']);
    assert.ok(/Antigravity/.test(r.json.installHint) && !/Gemini CLI|Copilot CLI|Codex CLI/.test(r.json.installHint), r.json.installHint);
    assert.strictEqual((await call('GET', '/api/sessions')).json.features.antigravity.installed, false);
    agy = '/made-up/agy';
    r = await call('POST', '/api/new', { cwd: WORK, provider: 'antigravity' });
    assert.deepStrictEqual([r.status, r.json.provider], [200, 'antigravity'], r.text.slice(0, 200));
    const sid = r.json.sessionId; opened.push(sid);
    assert.strictEqual(channels.get(sid).provider, 'antigravity');
    const row = (await call('GET', '/api/sessions')).json.sessions.find((x) => x.sessionId === sid);
    assert.deepStrictEqual([row.provider, row.providerId, row.agyUsage, row.geminiUsage, row.copilotUsage, row.codexUsage], ['antigravity', '', null, null, null, null], 'listed as itself, with nobody else\'s figures');
    // the board's /btw is offered there as on the other three (0.108.0: agy's own one-off run answers it); a
    // conversation with nothing said yet has nothing to answer from, and no provider is run for it
    r = await call('GET', '/api/commands?sid=' + sid);
    assert.deepStrictEqual([r.status, r.json.commands.map((c) => c.name)], [200, ['btw']]);
    assert.match(r.json.commands[0].description, /Antigravity 回答/);
    r = await call('POST', '/api/btw', { sessionId: sid, question: '剛剛說了什麼' });
    assert.deepStrictEqual([r.status, r.json.error, btw], [400, '這個對話還沒有內容，沒有東西可以拿來回答', []]);
    // (a Gemini conversation beside it still has its /btw)
    r = await call('POST', '/api/new', { cwd: WORK, provider: 'gemini' });
    opened.push(r.json.sessionId);
    r = await call('GET', '/api/commands?sid=' + r.json.sessionId);
    assert.deepStrictEqual(r.json.commands.map((c) => c.name), ['btw']);
    // the ledger has a column for it and no smoke check: asked to run one, the board says why in the ledger's own words,
    // nothing is verified under its name and it is not verified as Gemini (no job is started)
    r = await call('POST', '/api/assets/verify', { provider: 'antigravity' });
    assert.deepStrictEqual([r.status, r.json.error], [400, require('../lib/assets').NO_VERIFY.antigravity]);
    assert.match(r.json.error, /^Antigravity 這一欄沒有實測按鈕：看板還沒有替它做/);
    r = await call('GET', '/api/assets/verify');
    assert.ok(!r.json.job || r.json.job.provider !== 'antigravity', 'no verify job was started for Antigravity');
    r = await call('POST', '/api/assets/verify', { provider: 'newcomer' });
    assert.deepStrictEqual([r.status, r.json.error], [400, '要給 provider：codex、copilot 或 gemini']);
    // its model is its own to choose, as every turn provider's
    r = await call('POST', '/api/model', { sessionId: sid, model: 'opus' });
    assert.deepStrictEqual([r.status, r.json.error], [409, 'Antigravity 對話的模型由它自己決定，看板這裡不能換']);
  } finally {
    for (const id of opened) { try { await call('POST', '/api/end', { sessionId: id }); } catch (e) {} }
    await new Promise((res) => s.close(res));
  }
});
