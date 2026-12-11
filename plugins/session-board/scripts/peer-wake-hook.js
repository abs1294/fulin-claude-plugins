#!/usr/bin/env node
// Wakes a board conversation that is asleep before a message is sent to it (asked 2026-12-11: 看板 15 分鐘沒用照樣關，
// 但是我還是可以拿名字讓 session 之間互相傳話; 我擔心的是時效性，我訊息都送出了，關掉的 session 還沒起來).
//
// A board conversation's process is ended after 15 minutes without use (lib/chat.js IDLE_MS); with it go its entry in
// ~/.claude/sessions and its inbox, and Claude Code's own messaging between sessions (ListAgents, SendMessage) no
// longer finds it. Two hooks, the same script:
//   UserPromptSubmit           a board conversation's name in what you typed ("跟 fulin-claude-plugins-59794583 說…"):
//                              woken before Claude starts on it, so it is in ListAgents when Claude looks
//   PreToolUse (SendMessage)   the one it is sent to: woken before the message goes, so it is not sent to no one
// Both wait - a hook holds Claude Code until it returns - until the woken one has registered (its entry, its pid alive),
// at most WAIT_MS. Not up by then: UserPromptSubmit lets Claude go on, told so; PreToolUse stops that send, with the
// reason, so Claude sends it again later rather than lose it.
// The board finds the names and does the waking (POST /api/peer-wake: only its own conversations, by their fixed names,
// in what was typed - not worked out here: a second copy of how names are made missed some four times, review
// 2026-12-11). Nothing here fails a prompt or a tool: the board not running, no token, anything unexpected - let through as if this were not here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const WAIT_MS = 30000;
const STEP_MS = 250;
const DATA_DIR = path.join(os.homedir(), '.claude', 'session-board');
const SESSIONS_DIR = path.join(os.homedir(), '.claude', 'sessions');

// A board conversation's fixed name has "-" and the first 8 of its id in it (lib/codes.js fixed): what was typed is sent
// to the board only when it has that, and only the parts around each (its names are short: lib/codes.js), so a long
// prompt is not sent whole. Which name, if any, is the board's to say.
const ID8_RE = /-[0-9a-f]{8}/g;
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

function board(text, o = {}) {
  let token = ''; try { token = fs.readFileSync(path.join(o.dataDir || DATA_DIR, 'token'), 'utf8').trim(); } catch (e) {}
  if (!token) return Promise.resolve(null);
  const v = Number(process.env.SESSION_BOARD_PORT), port = o.port || (Number.isInteger(v) && v > 0 && v < 65536 ? v : 4317);
  const body = JSON.stringify({ text });
  return new Promise((done) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/peer-wake', method: 'POST', timeout: 5000,
      headers: { 'x-board-token': token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; });
      res.on('end', () => { try { done(res.statusCode === 200 ? JSON.parse(d) : null); } catch (e) { done(null); } });
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => done(null));
    req.end(body);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// -> { woken: [names up now], late: [names still not up], none: true when there was nothing of the board's to wake }
// Waited for: each one the board has woken now or is still starting (state up: it has a process, maybe not registered yet
// - review 2026-12-11: a retry after a deny went straight through), until a live session has its id; one registered
// already (by any name) is not waited for.
async function wakeAndWait(text, o = {}) {
  const parts = partsOf(text);
  if (!parts) return { woken: [], late: [], none: true };
  const r = await (o.board || board)(parts);
  const found = r && Array.isArray(r.found) ? r.found.filter((x) => x && typeof x.name === 'string' && x.name && typeof x.sessionId === 'string' && x.sessionId && x.state !== 'none') : [];
  const ids = new Map(found.map((x) => [x.sessionId, x.name]));
  const live = () => new Set((o.liveNames || liveNames)().values());
  const first = live();
  for (const id of [...ids.keys()]) if (first.has(id)) ids.delete(id);
  if (!ids.size) return { woken: [], late: [], none: true };
  const until = Date.now() + (o.waitMs || WAIT_MS);
  for (;;) {
    const now = live(), late = [...ids].filter(([id]) => !now.has(id)).map(([, n]) => n);
    if (!late.length) return { woken: [...ids.values()], late: [] };
    if (Date.now() >= until) return { woken: [...ids].filter(([id]) => now.has(id)).map(([, n]) => n), late };
    await sleep(o.stepMs || STEP_MS);
  }
}

// what the hook prints (JSON on stdout), or '' for nothing
async function run(input, o = {}) {
  const ev = input && input.hook_event_name;
  if (ev === 'UserPromptSubmit') {
    const r = await wakeAndWait(input.prompt, o);
    if (r.none) return '';
    const say = [];
    if (r.woken.length) say.push('看板已經把 ' + r.woken.join('、') + ' 叫起來了，它現在在 ListAgents 裡，可以直接用 SendMessage 傳給它（to 填這個名字）。');
    if (r.late.length) say.push('看板正在叫醒 ' + r.late.join('、') + '，' + Math.round((o.waitMs || WAIT_MS) / 1000) + ' 秒內還沒登記好；用 SendMessage 送給它時看板會再等一次，送不到就過一下再送，不要改用其他方式代送。');
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: say.join('\n') } });
  }
  if (ev === 'PreToolUse' && input.tool_name === 'SendMessage') {
    const to = input.tool_input && typeof input.tool_input.to === 'string' ? input.tool_input.to.replace(/\s*\[[0-9a-f]+\]\s*$/i, '').trim() : '';
    if (!to || /^[a-z]+:/i.test(to)) return '';   // an address (uds:..., bridge:...) or nothing: not a name to wake
    const r = await wakeAndWait(to, o);
    if (r.none || !r.late.length) return '';
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
      permissionDecisionReason: '看板正在叫醒 ' + to + '（它閒置後被關掉了），' + Math.round((o.waitMs || WAIT_MS) / 1000) + ' 秒內還沒登記好，這則還沒送出。過一下用同樣的 to 再送一次。' } });
  }
  return '';
}

module.exports = { partsOf, liveNames, wakeAndWait, run };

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
