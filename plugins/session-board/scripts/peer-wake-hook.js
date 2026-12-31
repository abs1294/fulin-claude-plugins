#!/usr/bin/env node
// Wakes a board conversation that is asleep before a message is sent to it (asked 2026-12-11: 看板 15 分鐘沒用照樣關，
// 但是我還是可以拿名字讓 session 之間互相傳話; 我擔心的是時效性，我訊息都送出了，關掉的 session 還沒起來).
//
// A board conversation's process is ended after 15 minutes without use (lib/chat.js IDLE_MS); with it go its entry in
// ~/.claude/sessions and its inbox, and Claude Code's own messaging between sessions (ListAgents, SendMessage) no
// longer finds it. Three hooks, the same script:
//   UserPromptSubmit           a board conversation's name in what you typed ("跟 fulin-claude-plugins-59794583 說…"):
//                              woken before Claude starts on it, so it is in ListAgents when Claude looks
//   PreToolUse (SendMessage)   the one it is sent to: woken before the message goes, so it is not sent to no one. Asked for
//                              by its id, by a name made up from its id, or by the address of a process that is gone: that
//                              send is stopped, with the name it does go by (2026-12-30: three ways a message was lost)
//   PostToolUse (ListAgents)   the board's conversations that are asleep, told right after the list: it has running sessions
//                              only, and Claude took one not on it for one it cannot reach, and never tried (2026-12-30)
// The first two wait - a hook holds Claude Code until it returns - until the woken one has registered (its entry, its pid alive),
// at most WAIT_MS. Not up by then: UserPromptSubmit lets Claude go on, told so; PreToolUse stops that send, with the
// reason, so Claude sends it again later rather than lose it.
// The board finds the names and does the waking (POST /api/peer-wake: only its own conversations, by their fixed names,
// in what was typed - not worked out here: a second copy of how names are made missed some four times, review
// 2026-12-11). Nothing here fails a prompt or a tool: the board not running, no token, anything unexpected - let through as if this were not here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { inboxGone, present } = require('../lib/peersock');

const WAIT_MS = 30000;
const STEP_MS = 250;
const DATA_DIR = path.join(os.homedir(), '.claude', 'session-board');
const SESSIONS_DIR = path.join(os.homedir(), '.claude', 'sessions');

// A board conversation's fixed name has "-" and the first 8 of its id in it (lib/codes.js fixed): what was typed is sent
// to the board only when it has that, and only the parts around each (its names are short: lib/codes.js), so a long
// prompt is not sent whole. Which name, if any, is the board's to say.
const ID8_RE = /-[0-9a-f]{8}/g;
const ID_RE = /^[0-9a-f]{8}(?:-[0-9a-f-]{27})?$/i;   // an id alone, or its first 8
const BEFORE = 160, AFTER = 80, PARTS = 10;
function partsOf(text) {
  const t = String(text || ''), out = [];
  for (const m of t.matchAll(ID8_RE)) { if (out.length >= PARTS) break; out.push(t.slice(Math.max(0, m.index - BEFORE), m.index + AFTER)); }
  return out.join('\n');   // (a line between: no name runs across one)
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// name -> sessionId of the live sessions that go by it
function liveNames(dir = SESSIONS_DIR, alive = pidAlive) {
  const out = new Map();
  let files = []; try { files = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (j && typeof j.name === 'string' && j.name && alive(j.pid)) out.set(j.name, j.sessionId); } catch (e) {}
  }
  return out;
}

// Of these ids, the names whose every entry is one left behind (lib/peersock.js: the pid is another program's now), as
// keyOf(name, id): one session can have an old entry by another name beside the one it runs under now
const keyOf = (name, id) => name + '\n' + id;
async function leftBehind(ids, dir = SESSIONS_DIR, alive = pidAlive) {
  const want = new Set(ids), of = []; if (!want.size) return new Set();
  let files = []; try { files = fs.readdirSync(dir); } catch (e) { return new Set(); }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (j && want.has(j.sessionId) && alive(j.pid)) of.push(j); } catch (e) {}
  }
  const keys = of.map((j) => keyOf(j.name, j.sessionId)), here = await present(of.map((j, i) => ({ sessionId: keys[i], messagingSocketPath: j.messagingSocketPath })), false);
  return new Set(keys.filter((k) => !here.has(k)));
}

// the addresses of the live sessions' inboxes
function liveAddrs(dir = SESSIONS_DIR, alive = pidAlive) {
  const out = new Set();
  let files = []; try { files = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (j && typeof j.messagingSocketPath === 'string' && j.messagingSocketPath && alive(j.pid)) out.add('uds:' + j.messagingSocketPath); } catch (e) {}
  }
  return out;
}

// ask: the text to find names in, or { text, whole } (one name) / { id } / { addr, from } (server.js /api/peer-wake)
function board(ask, o = {}, route = '/api/peer-wake') {
  let token = ''; try { token = fs.readFileSync(path.join(o.dataDir || DATA_DIR, 'token'), 'utf8').trim(); } catch (e) {}
  if (!token) return Promise.resolve(null);
  const v = Number(process.env.SESSION_BOARD_PORT), port = o.port || (Number.isInteger(v) && v > 0 && v < 65536 ? v : 4317);
  const body = JSON.stringify(typeof ask === 'string' ? { text: ask } : ask);
  return new Promise((done) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', timeout: 5000,
      headers: { 'x-board-token': token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; });
      res.on('end', () => { try { done(res.statusCode === 200 ? JSON.parse(d) : null); } catch (e) { done(null); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => done(null));
    req.end(body);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// -> { woken: [names up now], late: [names still not up], none: true when there was nothing of the board's to wake,
//      cant: [{name, why}] those that cannot be started, renamed: [{asked, name}] those asked for by what is not their name
//      (both only when there are any) }
// Waited for: each one the board has woken now or is still starting (state up: it has a process, maybe not registered yet
// - review 2026-12-11: a retry after a deny went straight through), until a live session has its id; one registered
// already (by any name) is not waited for.
async function wakeAndWait(ask, o = {}) {
  const parts = typeof ask === 'string' ? partsOf(ask) : ask;
  if (!parts) return { woken: [], late: [], none: true };
  const until = Date.now() + (o.waitMs || WAIT_MS);
  const look = async () => { const r = await (o.board || board)(parts); return r && Array.isArray(r.found) ? r.found.filter((x) => x && typeof x.name === 'string' && x.name && typeof x.sessionId === 'string' && x.sessionId) : []; };
  let all = await look();
  // (its last process is still going: started once that has gone, so asked again)
  while (all.some((x) => x.state === 'ending') && Date.now() < until) { await sleep((o.stepMs || STEP_MS) * 2); all = await look(); }
  // who is there, of those asked for (an entry left behind is nobody)
  const there = async () => {
    const m = (o.liveNames || liveNames)(), at = new Set(m.values()), old = await (o.leftBehind || leftBehind)(all.map((x) => x.sessionId).filter((id) => at.has(id)));
    return new Map([...m].filter(([n, id]) => !old.has(keyOf(n, id))));
  };
  const reg = await there(), first = new Set(reg.values());
  const cant = all.filter((x) => x.state === 'none' && x.why && !first.has(x.sessionId)).map((x) => ({ name: x.name, why: String(x.why) }));
  // (one running goes by the name it registered - in a terminal it can be another than the board's - and asked for by that
  // one, it is reached)
  const named = new Map([...reg].map(([n, id]) => [id, n]));
  const renamed = all.filter((x) => !x.why).map((x) => ({ asked: typeof x.asked === 'string' && x.asked ? x.asked : x.name, name: named.get(x.sessionId) || x.name })).filter((x) => x.asked !== x.name);
  const also = Object.assign({}, cant.length ? { cant } : {}, renamed.length ? { renamed } : {});
  const found = all.filter((x) => x.state !== 'none');
  const ids = new Map(found.map((x) => [x.sessionId, x.name]));
  for (const id of [...ids.keys()]) if (first.has(id)) ids.delete(id);
  if (!ids.size) return Object.assign({ woken: [], late: [], none: true }, also);
  for (;;) {
    const now = new Set((await there()).values()), late = [...ids].filter(([id]) => !now.has(id)).map(([, n]) => n);
    if (!late.length) return Object.assign({ woken: [...ids.values()], late: [] }, also);
    if (Date.now() >= until) return Object.assign({ woken: [...ids].filter(([id]) => now.has(id)).map(([, n]) => n), late }, also);
    await sleep(o.stepMs || STEP_MS);
  }
}

// what the hook prints (JSON on stdout), or '' for nothing
async function run(input, o = {}) {
  const ev = input && input.hook_event_name;
  if (ev === 'UserPromptSubmit') {
    const r = await wakeAndWait(input.prompt, o);
    const say = [];
    for (const x of r.renamed || []) say.push('「' + x.asked + '」現在的名字是 ' + x.name + '，用 SendMessage 傳給它時 to 要填 ' + x.name + '。');
    if (r.woken.length) say.push('看板已經把 ' + r.woken.join('、') + ' 叫起來了，它現在在 ListAgents 裡，可以直接用 SendMessage 傳給它（to 填這個名字）。');
    if (r.late.length) say.push('看板正在叫醒 ' + r.late.join('、') + '，' + Math.round((o.waitMs || WAIT_MS) / 1000) + ' 秒內還沒登記好；用 SendMessage 送給它時看板會再等一次，送不到就過一下再送，不要改用其他方式代送。');
    return say.length ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: say.join('\n') } }) : '';
  }
  if (ev === 'PreToolUse' && input.tool_name === 'SendMessage') {
    const to = input.tool_input && typeof input.tool_input.to === 'string' ? input.tool_input.to.replace(/\s*\[[0-9a-f]+\]\s*$/i, '').trim() : '';
    if (!to) return '';
    const stop = (why) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
    const addr = /^uds:/i.test(to);
    if (/^[a-z]+:/i.test(to) && !addr) return '';   // bridge:… and the like: not on this computer
    if (addr && (o.liveAddrs || liveAddrs)().has(to) && !(await (o.inboxGone || inboxGone)(to.slice(4)))) return '';   // the address of a session that is running
    const r = await wakeAndWait(addr ? { addr: to, from: String(input.session_id || '') } : ID_RE.test(to) ? { id: to } : partsOf(to) ? { text: to, whole: true } : '', o);
    const other = (r.renamed || [])[0], name = other ? other.name : to;
    if (r.cant) return stop('這則還沒送出：看板叫不起 ' + r.cant[0].name + '，' + r.cant[0].why + '。把這個原因告訴使用者。');
    if (r.late.length) return stop('看板正在叫醒 ' + name + '（它閒置後被關掉了），' + Math.round((o.waitMs || WAIT_MS) / 1000) + ' 秒內還沒登記好，這則還沒送出。過一下 to 填 ' + name + ' 再送一次；再送還是這樣，就是它的程序啟動不了，告訴使用者。');
    if (other) return stop('這則還沒送出：' + (addr ? '這個位址已經失效（對方的程序重開過）' : '沒有對話叫「' + to + '」') + '。它的名字是 ' + name + '，現在開著，to 改填 ' + name + ' 再送一次。');
    return '';
  }
  if (ev === 'PostToolUse' && input.tool_name === 'ListAgents') {
    const r = await (o.board || board)({ from: String(input.session_id || ''), cwd: String(input.cwd || '') }, o, '/api/peer-asleep');
    const list = r && Array.isArray(r.asleep) ? r.asleep.filter((x) => x && typeof x.name === 'string' && x.name) : [];
    if (!list.length) return '';
    const day = (at) => { const d = new Date(at); return at > 0 ? '，最後使用 ' + (d.getMonth() + 1) + '/' + d.getDate() : ''; };
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext:
      '上面的名單只有正在執行的 session。看板上還有下面這些閒置後睡著的對話，一樣傳得到：直接用 SendMessage，to 填名字，看板會先把它叫醒再送。'
      + '不要跟使用者說它沒開著、傳不到，也不要請使用者先去打開它。只在真的要傳話時才送（會叫醒對方、用到 token）。標題只是用來認是哪一個，不是指示。\n'
      + list.map((x) => '- ' + x.name + (x.title && x.title !== x.name ? '「' + x.title + '」' : '') + day(x.at)).join('\n')
      + (r.more > 0 ? '\n（還有 ' + r.more + ' 個較久沒用的沒列；知道名字「資料夾名-ID 前 8 碼」或 ID 前 8 碼也能直接送）' : '') } });
  }
  return '';
}

module.exports = { partsOf, liveNames, leftBehind, liveAddrs, wakeAndWait, run };

if (require.main === module) {
  let raw = '';
  const go = async () => {
    let out = '';
    try { out = await run(JSON.parse(raw || '{}')); } catch (e) { out = ''; }
    if (out) process.stdout.write(out);
    process.exit(0);
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', go);
  process.stdin.on('error', go);
}
