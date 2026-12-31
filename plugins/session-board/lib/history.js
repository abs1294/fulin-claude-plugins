'use strict';
// Conversation history of one session, read from the END of its transcript.
//
// A transcript is mostly not conversation: a three-message exchange measured
// 440 KB (2026-11-12) because every API request is logged beside it, and long
// sessions reach hundreds of MB. So this walks backwards line by line, keeps
// only user / assistant lines, and stops once it has enough messages or has
// read `cap` bytes. Nothing here ever loads the whole file.
const fs = require('fs');
const Relay = require('./collabrelay');

const CHUNK = 1024 * 1024;

// Calls onLine(buffer, offset) for each complete line, last line first (offset: where the line starts in the file).
// onLine returns false to stop. Reads at most `cap` bytes.
// opt.end: read back from there, not from the end of the file (a line starts there: the place an earlier page stopped);
// opt.out: .start set to where it began, .pos to where in the file it read back to
// -> why it ended: 'stopped' (onLine said so), 'start' (the whole file read), 'cap' (more of it before, not read), 'error'
function eachLineBackward(file, cap, onLine, opt) {
  let fd;
  const out = (opt && opt.out) || {};
  let pos = 0;
  try {
    fd = fs.openSync(file, 'r');
    pos = fs.fstatSync(fd).size;
    if (opt && Number.isSafeInteger(opt.end) && opt.end >= 0 && opt.end < pos) pos = opt.end;
    out.pos = out.start = pos;
    let carry = Buffer.alloc(0);   // the start of a line whose beginning is in an earlier chunk
    let read = 0;
    while (pos > 0) {
      if (read >= cap) return 'cap';
      const len = Math.min(CHUNK, pos, cap - read);   // (never past the cap: one that is not a whole MB is kept too)
      pos -= len; out.pos = pos;
      const buf = Buffer.allocUnsafe(len);
      let got = 0;
      while (got < len) {
        const n = fs.readSync(fd, buf, got, len - got, pos + got);
        if (n <= 0) break;
        got += n;
      }
      read += got;
      const data = carry.length ? Buffer.concat([buf.subarray(0, got), carry]) : buf.subarray(0, got);
      let end = data.length;
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i] !== 10) continue;
        if (end > i + 1 && onLine(data.subarray(i + 1, end), pos + i + 1) === false) return 'stopped';
        end = i;
      }
      carry = Buffer.from(data.subarray(0, end));
      if (pos === 0 && carry.length && onLine(carry, 0) === false) return 'stopped';
    }
    return 'start';
  } catch (e) {
    return 'error';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} }
  }
}

const USER_MARK = Buffer.from('"type":"user"');
const ASSISTANT_MARK = Buffer.from('"type":"assistant"');
const QUEUED_MARK = Buffer.from('"type":"queued_command"');   // something said while a turn was running (queuedSaid)
const LOCAL_MARK = Buffer.from('"subtype":"local_command"');   // what a command you ran printed (cmdOut)

// Text the harness puts into user turns that the person did not type.
const { isWords } = require('./authrules');   // (the kept authorizations beside a message: not what you typed)
const NOT_TYPED = /^\s*<(kept-authorizations|system-reminder|task-notification|local-command-|command-name|command-message|command-args|user-prompt-submit-hook)/;

const oneLine = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

// What a tool call was about, in a few words, from whichever input field says it best.
function toolSummary(input) {
  if (!input || typeof input !== 'object') return '';
  for (const k of ['description', 'file_path', 'command', 'pattern', 'url', 'query', 'prompt', 'skill', 'path']) {
    if (typeof input[k] === 'string' && input[k]) return oneLine(input[k], 110);
  }
  for (const v of Object.values(input)) if (typeof v === 'string' && v) return oneLine(v, 110);
  return '';
}

// What a tool call was asked to do, in full enough to check it afterwards: the command of a Bash call, the content
// a Write put in a file, what an Edit replaced with what; for anything else its plain inputs. Bounded, since a
// file written can be large. '' when there is nothing to show.
function toolDetail(name, input) {
  if (!input || typeof input !== 'object') return '';
  const cut = (v, n) => { const t = String(v); return t.length > n ? t.slice(0, n) + '\n…（還有 ' + (t.length - n) + ' 個字沒有顯示）' : t; };
  const s = (k) => (typeof input[k] === 'string' ? input[k] : '');
  let out;
  if (s('command')) out = (s('description') ? '# ' + s('description') + '\n' : '') + cut(s('command'), 4000);
  else if (name === 'Write' && s('file_path')) out = s('file_path') + '\n\n' + cut(s('content'), 4000);
  else if (s('file_path') && (s('old_string') || s('new_string'))) out = s('file_path') + '\n\n－ 原本\n' + cut(s('old_string'), 2000) + '\n\n＋ 改成\n' + cut(s('new_string'), 2000);
  else out = Object.entries(input).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v) && v !== '').map(([k, v]) => k + ': ' + cut(v, 800)).join('\n');
  return out.slice(0, 9000);
}

// The detail of one tool call of a transcript, found by the id the page has for it ("<entry uuid>:<block index>").
// Read backward from the end, at most `cap` bytes. -> {tool, detail} or null.
function toolDetailAt(file, itemId, cap = 64 * 1024 * 1024) {
  const m = /^([0-9a-f-]{8,64}):(\d{1,3})$/i.exec(String(itemId || ''));
  if (!m || !file) return null;
  const needle = Buffer.from('"uuid":"' + m[1] + '"');
  let hit = null;
  eachLineBackward(file, cap, (line) => {
    if (line.indexOf(needle) < 0) return true;
    let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { return true; }
    if (e.uuid !== m[1] || !e.message || !Array.isArray(e.message.content)) return true;
    const b = e.message.content[Number(m[2])];
    if (b && b.type === 'tool_use') hit = { tool: String(b.name || ''), detail: toolDetail(b.name, b.input) };
    return false;
  });
  return hit;
}

// One picture of a message of a transcript: the entry by its uuid, the block by its index. Read backward from the
// end, at most `cap` bytes. -> {mime, bytes} or null.
function imageAt(file, uuid, index, cap = 256 * 1024 * 1024) {
  if (!file || !/^[0-9a-f-]{8,64}$/i.test(String(uuid)) || !(Number(index) >= 0)) return null;
  const needle = Buffer.from('"uuid":"' + uuid + '"');
  let hit = null;
  eachLineBackward(file, cap, (line) => {
    if (line.indexOf(needle) < 0) return true;
    let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { return true; }
    if (e.uuid !== uuid) return true;
    const list = e.message && Array.isArray(e.message.content) ? e.message.content : e.attachment && Array.isArray(e.attachment.prompt) ? e.attachment.prompt : null;   // a message, or one taken in mid-turn
    if (!list) return true;
    const b = list[Number(index)];
    const src = b && b.type === 'image' && b.source;
    if (src && src.type === 'base64' && typeof src.data === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(String(src.media_type))) hit = { mime: src.media_type, bytes: Buffer.from(src.data, 'base64') };
    return false;
  });
  return hit;
}

// The number of the mark "［圖N］" a picture's block stands after; 0: after none (dragged in, or from the + menu).
const tagOf = (blocks, i) => { const b = blocks[i - 1], m = b && b.type === 'text' ? /［圖(\d{1,2})］\s*$/.exec(String(b.text || '')) : null; return m ? Number(m[1]) : 0; };
// The pictures of a message, to be sent again (an edited message keeps them): the blocks asked for, in order, each with the
// number of the mark "［圖N］" it stands after, if it stands after one. -> [{mime, data, tag?}], or null (not all are there).
function picturesOf(file, uuid, indexes, cap = 256 * 1024 * 1024) {
  if (!file || !/^[0-9a-f-]{8,64}$/i.test(String(uuid))) return null;
  const needle = Buffer.from('"uuid":"' + uuid + '"'); let list = null;
  eachLineBackward(file, cap, (line) => {
    if (line.indexOf(needle) < 0) return true;
    let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { return true; }
    if (e.uuid !== uuid) return true;
    list = e.message && Array.isArray(e.message.content) ? e.message.content : e.attachment && Array.isArray(e.attachment.prompt) ? e.attachment.prompt : [];
    return false;
  });
  if (!list) return null;
  const out = [];
  for (const i of indexes) {
    const src = list[i] && list[i].type === 'image' && list[i].source;
    if (!src || src.type !== 'base64' || typeof src.data !== 'string' || !/^image\/(png|jpeg|gif|webp)$/.test(String(src.media_type))) return null;
    const tag = tagOf(list, i);
    out.push(Object.assign({ mime: src.media_type, data: src.data }, tag ? { tag } : {}));
  }
  return out;
}

// Messages between conversations (asked 2026-12-08: 這類訊息應該比照合作那樣顯示). One from another conversation is put in
// this one by Claude Code as a user entry marked isMeta, with origin {kind:'peer', name, body} (seen 2026-12-08): it was
// left out with Claude Code's other lines. One sent from here is a SendMessage call {to, message}: it was a tool line.
// Both are drawn as messages, who from or to above them.
// A line of a subagent's, not of the conversation itself: marked so in the transcript (isSidechain), or, as it comes from
// the process, by the tool use it is inside (parent_tool_use_id). One rule for what is drawn as it comes in (chat.js
// _onLine), and what is drawn from the transcript (itemsOf) - review 2026-12-08.
const subLine = (e) => !!e && (e.isSidechain === true || !!e.parent_tool_use_id);
// Claude Code records one in two ways, by whether the conversation was working when it came (asked 2026-12-22, a picture:
// sent to 「?」 / 另一個對話 again): idle, a user entry with `origin`; in the middle of a turn, an attachment of type
// queued_command with the same `origin` inside it and the text in `prompt`. Every reader asks here, so neither is missed:
// only the first was known, and 40 of 137 messages in 14 days (20 from conversations, 20 from subagents) were not drawn,
// nor their sender's address known. -> {o: the origin, content} or null
function peerOrigin(e) {
  const a = e && e.type === 'attachment' && e.attachment && e.attachment.type === 'queued_command' ? e.attachment : null;
  const o = a ? a.origin : e && e.type === 'user' ? e.origin : null;
  return o && typeof o === 'object' && o.kind === 'peer' ? { o, content: a ? a.prompt : e.message && e.message.content } : null;
}
// What Claude Code adds to a message for the Claude that reads it, not the sender's words: that who wrote it had read an
// Artifact of other people's - a mark on a line of its own and one sentence, at the end of a conversation's message, at the
// start of a subagent's (all 27 of 147 in 14 days, seen 2026-12-23). Not shown; only there - one quoted in between stays.
const ART_MARK = '<artifact-content-authored-by-others/>';
function peerText(t) {
  t = String(t || ''); if (!t.includes(ART_MARK)) return t;
  if (t.startsWith(ART_MARK + '\n')) t = t.slice(ART_MARK.length + 1).replace(/^[^\n]*\n*/, '');
  const at = t.lastIndexOf('\n' + ART_MARK + '\n');
  return at >= 0 && !t.slice(at + ART_MARK.length + 2).trimEnd().includes('\n') ? t.slice(0, at).trimEnd() : t;
}
function peerIn(e) {
  // (a subagent's report handed back is marked so too, handback: true - this conversation's own helper, not another
  // conversation: left out as before)
  const got = subLine(e) ? null : peerOrigin(e), o = got && got.o.handback !== true ? got.o : null;
  if (!o) return null;
  const c = got.content, raw = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('') : '';
  // One of this conversation's own subagents writing to it while it works (SendMessage to "main"), not another
  // conversation (asked 2026-12-18: 這個應該是 subagent 傳過來的 - it was drawn as 另一個對話傳來): Claude Code marks it
  // senderTaskId and wraps it in <agent-message>; another conversation's has neither (<cross-session-message>, from an
  // address) - every one in 30 days of this computer's transcripts was one or the other (2026-12-18). The wrapper
  // decides; senderTaskId only when there is none (review 2026-12-18: one of the two alone is not taken for the other)
  const tag = (/^\s*(?:Another Claude session sent a message:\s*)?<(agent-message|cross-session-message)\b/.exec(raw) || [])[1];
  const sub = tag ? tag === 'agent-message' : !!o.senderTaskId;
  let text = typeof o.body === 'string' ? o.body : '';
  if (!text && raw) {   // (no body: the message's own text, between its tags)
    const m = /<(cross-session-message|agent-message)\b[^>]*>([\s\S]*?)(?:<\/\1>|$)/.exec(raw); text = m ? m[2].trim() : '';
  }
  // (put in by the board: whom it is from is said inside)
  const whole = typeof o.body === 'string' && o.body ? o.body : raw.replace(/^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message from=[^>]*>\s*/, '').replace(/\s*<\/cross-session-message>\s*$/, (m, at, all) => (all.indexOf('</cross-session-message>') < at ? '' : m));
  const by = sub ? null : Relay.inside(whole);   // (as it came: the helper reads nothing of other people's, so Claude Code adds nothing to it)
  if (by) return { name: by.name.slice(0, 120), text: by.text.slice(0, 20000), relayId: by.relayId };
  text = peerText(text);
  return text.trim() ? Object.assign({ name: String(o.name || '').slice(0, 120), text: text.slice(0, 20000) }, sub ? { sub: true } : {}) : null;   // (nothing in it: nothing to draw)
}
// the name of whom it went to: a name as it was given; an address (uds:…) is no name to show
const peerTo = (to) => (/^[a-z]+:/i.test(String(to || '')) ? '' : String(to || '').slice(0, 120));
// A message to this conversation's own subagent, not to another conversation (asked 2026-12-13: 標成「交代給子代理」、跟
// 對話之間的訊息分開，而且比較不重要). Claude Code writes recipient_kind "agent" on it (seen 2026-12-13 - not on every line:
// older transcripts and the request's copy have none), and a subagent's id is "a" and 16 hex (all 201 sent to an
// "agent" in 30 days of this computer's transcripts were). One called by the name it was given ("odsap-be") has neither:
// the answer to it says so (subReply), and `subs` holds the calls answered so.
const AGENT_ID = /^a[0-9a-f]{16}$/;
const toSub = (input) => !!input && (input.recipient_kind === 'agent' || AGENT_ID.test(String(input.to || '')));
// SendMessage's answer when a subagent took it (seen 2026-12-13): it names the subagent - pin {id: its id}, or
// resumedAgentId (all 249 answers with a pin in 30 days of this computer's transcripts had a subagent's id there; none
// of those to another conversation had one) - and says "Message queued for delivery to X at its next tool round",
// "Resuming agent X" (X its id or its name) or "Message sent to X's inbox". One that went to another conversation says
// "→ X (another Claude session on this machine)" instead.
const SUB_REPLY = /^(Message queued for delivery to \S+ at its next tool round|Resuming agent \S+|Message sent to \S+'s inbox)/;
function subReply(b) {
  if (!b || b.type !== 'tool_result' || b.is_error === true) return false;
  const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('') : '';
  if (!/^\s*\{/.test(t) || !/"success"\s*:\s*true/.test(t)) return false;
  try {
    const j = JSON.parse(t);
    return !!j && j.success === true && ((j.pin && AGENT_ID.test(String(j.pin.id || ''))) || AGENT_ID.test(String(j.resumedAgentId || '')) || (typeof j.message === 'string' && SUB_REPLY.test(j.message)));
  } catch (x) { return false; }
}
// the calls of an entry's answers that went to a subagent, into `subs` (a Set of tool use ids)
function noteSubs(e, subs) {
  const c = e && e.type === 'user' && e.message && Array.isArray(e.message.content) ? e.message.content : null;
  if (c && subs) for (const b of c) if (subReply(b) && b.tool_use_id) subs.add(String(b.tool_use_id));
}
// (nothing but blanks: not a message - as peerIn, review 2026-12-08)
// sub: to a subagent of this conversation (above) - subs: the calls known to have gone to one by their answer
// (or a call of the board's own messaging tool: lib/collabrelay.js)
const peerOut = (b, subs) => { const own = b && b.type === 'tool_use' && Relay.sentBy(b.name, b.input); return own || (b && b.type === 'tool_use' && b.name === 'SendMessage' && b.input && typeof b.input.message === 'string' && b.input.message.trim()
  ? Object.assign({ to: peerTo(b.input.to), text: b.input.message.slice(0, 20000) }, peerTo(b.input.to) || !b.input.to ? {} : { addr: String(b.input.to).slice(0, 300) }, toSub(b.input) || (subs && subs.has(String(b.id || ''))) ? { sub: true } : {}) : null); };
// An address (uds:…) is no name to show, but it is not nobody (asked 2026-12-21, a picture of it: 其他 session 傳過來會變問號):
// a conversation writes to an address when it answers one that wrote to it, and that message is in its own transcript - its
// origin says from (the address) and name ("HJ-46e75691", Claude Code's name for it). The name looked up there: ''
// when none is. Kept per transcript and address; one not found is looked for again only in what was written since.
const ADDR_NAMES = new Map();   // file \n address -> { size: how much of the file was looked through, name }
function addrName(file, addr) {
  addr = String(addr || ''); if (!file || !/^[a-z]+:/i.test(addr)) return '';
  let size = 0; try { size = fs.statSync(file).size; } catch (x) { return ''; }
  const k = file + '\n' + addr, had = ADDR_NAMES.get(k);
  if (had && (had.name || had.size >= size)) return had.name;
  const needle = Buffer.from((/[0-9a-f]{16,}/i.exec(addr) || [addr])[0]), peer = Buffer.from('"peer"');
  let name = '';
  // (the first look: the last 64 MB at most - an answer comes after what it answers, and a long transcript is not read whole
  // on the server's one thread; read back from where the file ended when measured, so lines written meanwhile are left for the next)
  // (looked for again: what was written since, and 1 MB before it - a line being written when the file was measured, cut there, is read whole this time)
  eachLineBackward(file, Math.min(size, had ? size - had.size + 1024 * 1024 : 64 * 1024 * 1024), (line) => {
    if (line.indexOf(needle) < 0 || line.indexOf(peer) < 0) return true;
    try { const got = peerOrigin(JSON.parse(line.toString('utf8'))), o = got && got.o; if (o && o.from === addr && typeof o.name === 'string' && o.name.trim()) { name = o.name.trim().slice(0, 120); return false; } } catch (x) {}
    return true;
  }, { end: size });
  ADDR_NAMES.set(k, { size, name }); if (ADDR_NAMES.size > 500) ADDR_NAMES.delete(ADDR_NAMES.keys().next().value);
  return name;
}
// An address nothing came from in this transcript: Claude Code's own register of the running sessions
// (~/.claude/sessions/<pid>.json) says which one listens there (messagingSocketPath) and its name. Second, not first: it
// holds only those running now, the transcript keeps the name for good. Read at most every 5 s.
// One found there is written down (keepNames: the board's own file, set when the server starts): the register forgets a
// session as it ends, and the message drawn with a name had none when read again (2026-12-23). The newest 500.
let regAt = 0, regDir = '', regNames = new Map(), keptFile = '', keptNames = new Map();
function keepNames(file) {
  keptFile = String(file || ''); keptNames = new Map();
  try { const a = JSON.parse(fs.readFileSync(keptFile, 'utf8')); if (Array.isArray(a)) for (const x of a) if (Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string' && x[1]) keptNames.set(x[0], x[1].slice(0, 120)); } catch (e) {}
}
function regName(addr, dir) {
  addr = String(addr || '');
  const now = regLive(addr, dir), had = keptNames.get(addr) || '';
  if (!now || now === had) return now || had;
  keptNames.delete(addr); keptNames.set(addr, now); while (keptNames.size > 500) keptNames.delete(keptNames.keys().next().value);
  if (keptFile) { try { const tmp = keptFile + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify([...keptNames])); fs.renameSync(tmp, keptFile); } catch (e) {} }
  return now;
}
function regLive(addr, dir) {
  const S = require('./sessions'); dir = dir || S.DEFAULTS.sessionsDir;
  if (dir !== regDir || Math.abs(Date.now() - regAt) > 5000) {
    regNames = new Map(); regDir = dir; regAt = Date.now();
    for (const r of S.readRegistry(dir)) if (typeof r.messagingSocketPath === 'string' && r.messagingSocketPath && typeof r.name === 'string') regNames.set('uds:' + r.messagingSocketPath, r.name.trim().slice(0, 120));
  }
  return regNames.get(addr) || '';
}
// a message to an address: to the name the address went by (addr not kept on the item)
const peerNamed = (it, file, dir) => { if (it && it.addr !== undefined) { if (!it.to) it.to = addrName(file, it.addr) || regName(it.addr, dir); delete it.addr; } return it; };
// SendMessage's answer when it did not get there: {"success":false,"message":"No agent named … is reachable"}
function peerFailed(b) {
  if (!b || b.type !== 'tool_result') return null;
  const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('') : '';
  if (b.is_error === true && t.startsWith(Relay.NOT_SENT)) return Relay.untag(t).slice(Relay.NOT_SENT.length, 300);   // the board's own tool
  // (a quick look first, the field anywhere in it - not only first: JSON keeps no order, review 2026-12-08)
  if (!/^\s*\{/.test(t) || !/"success"\s*:\s*false/.test(t)) return null;
  try { const j = JSON.parse(t); return j && j.success === false && typeof j.message === 'string' && /\b(agent|session|reachable|inbox)\b/i.test(j.message) ? j.message.slice(0, 300) : null; } catch (x) { return null; }
}
// What a command you ran yourself printed (asked 2026-12-23: 「我打的本機指令（例 /auto-mode-setup …）跑完的輸出，看板完全不
// 顯示」). Claude Code writes it in one of two ways, one per command (seen in 301 transcripts, 2026-12-23): a "system" line of
// subtype "local_command" (/auto-mode-setup), or a "user" line right after the command's own (/plugin, /model, /login, /mcp,
// /compact, /goal); either holds <local-command-stdout>…</local-command-stdout> (or -stderr). Drawn as Claude's side - it
// is not what you said. Empty ("(no content)") is not drawn, nor is the caveat Claude Code writes before the command (a
// line of its own, isMeta). Terminal colours taken out. -> the text, or '' when there is nothing to show
const CMD_OUT_MAX = 50000;
function cmdOut(text) {
  if (typeof text !== 'string' || !/^\s*<local-command-(stdout|stderr)>/.test(text)) return '';
  const parts = [];
  // each block runs to its LAST closing tag before the next block opens
  // (review 2026-12-24: output containing the closing tag itself was cut
  // there); terminal escapes of every kind out - colours (CSI) and window
  // titles / hyperlinks (OSC, BEL- or ST-ended) alike
  // blocks are separated only by a closing tag immediately followed by an
  // opening one; a tag named inside the output itself is output
  const segs = text.split(/<\/local-command-(?:stdout|stderr)>\s*(?=<local-command-(?:stdout|stderr)>)/);
  for (const seg of segs) {
    const m = /<local-command-(stdout|stderr)>/.exec(seg); if (!m) continue;
    let body = seg.slice(m.index + m[0].length);
    const close = '</local-command-' + m[1] + '>', at = body.lastIndexOf(close);
    if (at >= 0) body = body.slice(0, at);
    const t = body.replace(/\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b[()][0-9A-B]/g, '')
      .replace(/\s+$/, '').replace(/^\s*\n/, '');
    if (t.trim() && t.trim() !== '(no content)') parts.push(t);
  }
  const all = parts.join('\n');
  return all.length > CMD_OUT_MAX ? all.slice(0, CMD_OUT_MAX) + '\n…（輸出太長，只顯示前 ' + CMD_OUT_MAX + ' 字）' : all;
}

// The paths of a SendUserFile call: [string], at most 40.
function handedFiles(input) {
  const l = input && Array.isArray(input.files) ? input.files : [];
  return l.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 1000)).slice(0, 40);
}

// The questions of an AskUserQuestion call, reduced to what is shown: Claude
// asking you to choose, as a form with a few options per question.
function questionsOf(input) {
  const qs = input && Array.isArray(input.questions) ? input.questions : [];
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return qs.filter((q) => q && typeof q.question === 'string' && q.question).slice(0, 8).map((q) => ({
    question: str(q.question, 600), header: str(q.header, 60), multiSelect: !!q.multiSelect,
    options: (Array.isArray(q.options) ? q.options : []).filter((o) => o && typeof o.label === 'string' && o.label).slice(0, 12)
      .map((o) => ({ label: str(o.label, 200), description: str(o.description, 400) })),
  }));
}

// What you said while a turn was running. Claude Code does not write that as a "user" entry: it is an attachment of
// type "queued_command", its `prompt` a string or a list of blocks (text, pictures). The same record is used for
// things nobody typed - a background task reporting, a message from another session or from an agent - which are
// told apart by commandMode and by how the text begins. -> {text, blocks} or null
// A line that is not the main conversation's own: a subagent's (isSidechain), one the harness put in (isMeta), a
// compaction's summary, one shown in the transcript only. One test for every reader - what you said mid-turn
// (queuedSaid), the refusal and "Claude went on" (deniedOpen), the watchdog's ending (review 2026-12-04, Codex: the
// same exclusions had been written out at each reader, and one of them was missed)
const offMain = (e) => !!e && (e.isSidechain === true || e.isMeta === true || e.isCompactSummary === true || e.isVisibleInTranscriptOnly === true);
const NOT_SAID_MID = /^\s*<(task-notification|agent-message|cross-session|system-reminder|local-command-|command-name|command-message|command-args|user-prompt-submit-hook)/;
function queuedSaid(e) {
  const a = e && e.type === 'attachment' && !offMain(e) && e.attachment && e.attachment.type === 'queued_command' ? e.attachment : null;
  // (isMeta inside the attachment, not on the line: Claude Code's own words, e.g. "[Cross-session delivery notice] …" about a
  // message sent to another session - drawn as yours, asked 2026-12-24: 這不是我說的話. The same one taken in while idle is a
  // user entry with isMeta on the line, already left out by offMain)
  if (!a || a.isMeta === true || (a.commandMode && a.commandMode !== 'prompt') || peerOrigin(e)) return null;   // (one from another conversation, however its text begins: its origin says so)
  const blocks = typeof a.prompt === 'string' ? [{ type: 'text', text: a.prompt }] : Array.isArray(a.prompt) ? a.prompt.filter((b) => !(b && isWords(b.text))) : [];
  const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).reduce((a, t) => a + (a && !/［圖\d{1,2}］$/.test(a) ? '\n' : '') + t, '').trim();
  if (NOT_SAID_MID.test(text)) return null;
  return text || blocks.some((b) => b && b.type === 'image') ? { text, blocks } : null;
}

// One transcript entry -> zero or more display items. unasked: ids of question calls that never reached you (below);
// subs: ids of SendMessage calls a subagent took (noteSubs - read backward, a call's answer is met before it)
function itemsOf(e, unasked, subs) {
  const q = queuedSaid(e);
  if (q) {
    const imgAt = q.blocks.map((b, i) => (b && b.type === 'image' ? i : -1)).filter((i) => i >= 0), imgTag = imgAt.map((i) => tagOf(q.blocks, i));
    const it = { id: typeof e.uuid === 'string' ? e.uuid : '', role: 'user', text: q.text, mid: true, ts: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0 };
    return [imgAt.length ? Object.assign(it, { images: imgAt.length, imgAt, imgTag }) : it];
  }
  // (a command's output as a "system" line: before the test for a message, it has none - its text is `content`)
  if (e && e.type === 'system') {
    const t = e.subtype === 'local_command' && !subLine(e) && !offMain(e) ? cmdOut(e.content) : '';   // (the main conversation's own only: the same test as a message's)
    return t ? [{ id: typeof e.uuid === 'string' ? e.uuid : '', role: 'cmdout', text: t, ts: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0 }] : [];
  }
  const pin = peerIn(e);   // (before the test for a message: one that came mid-turn is an attachment, it has none)
  if (pin) return [Object.assign({ id: typeof e.uuid === 'string' ? e.uuid : '', role: 'peer', dir: 'in', name: pin.name, text: pin.text, ts: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0 }, pin.sub ? { sub: true } : pin.relayId ? { relayId: pin.relayId } : {})];
  if (!e || !e.message) return [];
  // not the main conversation's own (offMain): not drawn - except a compaction's summary, which becomes the marker below
  // (Claude Code also marks it transcript-only)
  if (subLine(e) || (offMain(e) && !(e.type === 'user' && e.isCompactSummary === true && e.isSidechain !== true && e.isMeta !== true))) return [];   // (subLine: as chat.js leaves out what comes in)
  const ts = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0;
  const id = typeof e.uuid === 'string' ? e.uuid : '';
  const c = e.message.content;
  const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
  const out = [];
  // When Claude Code compacts a conversation it writes the summary into the
  // transcript as a "user" entry (isCompactSummary). Nobody typed it: shown as
  // a bubble it was a screenful of system text (seen 2026-11-12). It becomes a
  // marker instead, so the page can draw a line where the compaction happened.
  if (e.type === 'user' && e.isCompactSummary) return [{ id, role: 'compact', ts }];
  if (e.type === 'user') {
    // a step the auto mode classifier stopped (its tool result says so): shown, with a way to authorize it in words
    blocks.forEach((b, i) => {
      if (!b || b.type !== 'tool_result' || b.is_error !== true) return;
      const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : '';
      const den = DENIED.exec(t);
      if (den) out.push({ id: id + ':d' + i, role: 'denied', useId: String(b.tool_use_id || ''), reason: den[1] || '', ts });
    });
    blocks.forEach((b, i) => { const f = peerFailed(b); if (f) out.push({ id: id + ':p' + i, role: 'peerfail', useId: String(b.tool_use_id || ''), reason: f, ts }); });
    // A slash command you ran (typed, or a 「下一步」 button such as 寫交付訊息) is written by Claude Code as its tags,
    // <command-message>x</command-message><command-name>/x</command-name>[<command-args>…</command-args>], not as what
    // was sent. Dropped with the other tags, the message was missing from the conversation altogether (asked
    // 2026-11-19: 「我按了你的提示寫交付訊息，但為什麼沒有這個訊息」). Shown as it was said: "/x args". The /rename the
    // board sends to name a conversation is its own doing, not yours, and stays out.
    const raw = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    // (the tags come in either order - lib/cmduse.js)
    const cname = /^\s*<command-(?:name|message|args)>/.test(raw) && /<command-name>(\/[^<\s]+)<\/command-name>/.exec(raw);
    if (cname) {
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw), a = args ? args[1].trim() : '';
      return cname[1] === '/rename' ? [] : [{ id, role: 'user', text: cname[1] + (a ? ' ' + a : ''), ts }];
    }
    // a command's output written as a "user" line (cmdOut): Claude's side, before anything said in the same entry
    blocks.forEach((b, i) => { const t = b && b.type === 'text' ? cmdOut(b.text) : ''; if (t) out.push({ id: id + ':o' + i, role: 'cmdout', text: t, ts }); });
    // (pieces that end in a picture's mark were one text, cut where the picture stands: put together again as they were)
    const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string' && !NOT_TYPED.test(b.text))
      .map((b) => b.text).reduce((a, t) => a + (a && !/［圖\d{1,2}］$/.test(a) ? '\n' : '') + t, '').trim();
    // pictures sent with it (pasted in a terminal, or sent from the board): counted, not carried - they can be megabytes
    // The pictures themselves are fetched one at a time when the message is drawn (imageAt below): imgAt says which
    // blocks of the entry they are.
    const imgAt = blocks.map((b, i) => (b && b.type === 'image' ? i : -1)).filter((i) => i >= 0);
    if (text || imgAt.length) out.push(imgAt.length ? { id, role: 'user', text, images: imgAt.length, imgAt, imgTag: imgAt.map((i) => tagOf(blocks, i)), ts } : { id, role: 'user', text, ts });
    // The answers to a question form. They come back as a tool result whose
    // sentence varies ("Your questions have been answered: ..." in one place,
    // "The user answered: ..." in another, both seen 2026-11-12), so the
    // sentence is not parsed: the entry also carries the answers as data.
    const ans = e.toolUseResult && e.toolUseResult.answers;
    if (ans && typeof ans === 'object' && !Array.isArray(ans)) {
      const pairs = Object.entries(ans).filter(([q, a]) => typeof q === 'string' && typeof a === 'string').slice(0, 8)
        .map(([q, a]) => ({ question: q.slice(0, 600), answer: a.slice(0, 1200) }));
      if (pairs.length) out.push({ id: id + ':a', role: 'answered', answers: pairs, ts });
    }
  } else if (e.type === 'assistant') {
    blocks.forEach((b, i) => {
      if (!b) return;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ id: id + ':' + i, role: 'assistant', text: b.text, ts });
      // A question form is not a tool call to fold away: it is Claude waiting on you.
      // (one that never reached you - stopped by a hook or refused as malformed before it was shown, and asked again after -
      // is not drawn: it looked like the same questions asked twice, one of them never answerable)
      else if (b.type === 'tool_use' && b.name === 'AskUserQuestion' && unasked && unasked.has(b.id)) return;
      else if (b.type === 'tool_use' && b.name === 'AskUserQuestion' && questionsOf(b.input).length) out.push({ id: id + ':' + i, role: 'ask', questions: questionsOf(b.input), ts });
      // Files handed to you (SendUserFile): Claude Code delivers them to its own apps - the desktop and phone ones that
      // can follow a session - and answers "N files delivered to user". On the board nothing arrived anywhere: the
      // files are where Claude wrote them, usually its scratch folder. So they are shown as what they are: files, with
      // their place, to open from here.
      else if (b.type === 'tool_use' && b.name === 'SendUserFile' && handedFiles(b.input).length) out.push({ id: id + ':' + i, role: 'files', files: handedFiles(b.input), caption: typeof b.input.caption === 'string' ? b.input.caption.slice(0, 600) : '', ts });
      else if (peerOut(b, subs)) out.push(Object.assign({ id: id + ':' + i, role: 'peer', dir: 'out', useId: String(b.id || ''), ts }, peerOut(b, subs)));
      else if (b.type === 'tool_use') out.push({ id: id + ':' + i, role: 'tool', useId: String(b.id || ''), tool: String(b.name || ''), text: toolSummary(b.input), ...stepOf(b.name, b.input), ts });
    });
  }
  return out;
}

// Last `max` display items, oldest first. `more` says older ones exist; `from`: the byte offset of the oldest line read
// (the page asks for the part before it next, o.before).
// o.hide: [[from, to], ...] byte ranges left out - a message edited and sent again carries the conversation on in place
// (Claude Code's --resume-session-at), and what had come after the place it went back to stays in the transcript as a
// branch nobody is on any more (the board keeps where it was: lib/chat.js rewinds). Not told by parentUuid: an ordinary
// transcript has entries with two children too (measured 2026-11-28: 5 to 20 in each of five large ones).
// One page at a time (asked 2026-12-08: 「只從上一頁停下的位置往前讀」): o.before - the items before that offset (an earlier
// page: read back from there, not from the end again); o.after - every item from that offset to the end (the newest part
// while earlier pages are on the page: up to `max` AFTER_MAX and `cap`; reached short of it, `from` says where it stopped).
// Before, "load earlier" asked for 360, 1 080, 3 000 items and each was read back from the end of the file: 815 MB read
// for 3 000 held the board 5.9 s, again every 3 s while a terminal conversation was watched, and still not its start.
const AFTER_MAX = 1000;
const LOOK_AFTER = 1024 * 1024;
// Just past the end of the line that holds `pos` (its newline; the end of the file if there is none), read forward at most
// `max` bytes; a line longer than that: where the one before it ends, so no part of a line is read as a line - or `pos`
// when that is not known either
function lineEndFrom(file, pos, max) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (pos >= size) return size;
    const buf = Buffer.allocUnsafe(64 * 1024);
    for (let at = pos; at - pos < max;) {
      const n = fs.readSync(fd, buf, 0, buf.length, at);
      if (n <= 0) return at;
      const i = buf.subarray(0, n).indexOf(10);
      if (i >= 0) return at + i + 1;
      at += n;
    }
    // (too long to reach its end: back to where it starts)
    for (let at = pos; at > 0;) {
      const len = Math.min(buf.length, at); at -= len;
      const n = fs.readSync(fd, buf, 0, len, at);
      const i = buf.subarray(0, n).lastIndexOf(10);
      if (i >= 0) return at + i + 1;
      if (pos - at > max) return pos;
    }
    return 0;
  } catch (e) {
    return pos;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} }
  }
}
const ERROR_MARK = Buffer.from('"is_error":true');
const SUB_MARK = Buffer.from('success');   // (in SendMessage's answer: noteSubs)
// (a hook that runs after it was shown - PostToolUse - is not one of these: those questions you saw)
const NEVER_SHOWN = /PreToolUse:[A-Za-z]+ hook error|InputValidationError|<tool_use_error>/;
// the calls whose failure came before anything was shown (see readHistory), from one entry
function noteUnasked(e, unasked) {
  if (!e || e.type !== 'user' || !e.message || !Array.isArray(e.message.content)) return;
  for (const b of e.message.content) {
    if (!b || b.type !== 'tool_result' || b.is_error !== true || typeof b.tool_use_id !== 'string') continue;
    const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : '';
    if (NEVER_SHOWN.test(t)) unasked.add(b.tool_use_id);
  }
}
function readHistory(file, o = {}) {
  const hide = Array.isArray(o.hide) ? o.hide.filter((r) => Array.isArray(r) && r[1] > r[0]) : [];
  const after = Number.isSafeInteger(o.after) && o.after >= 0 ? o.after : -1;
  const max = o.max || (after >= 0 ? AFTER_MAX : 120);
  const cap = o.cap || 32 * 1024 * 1024;
  const out = {};
  let from = -1;   // the oldest line read and done with (taken, or passed over)
  const groups = [];   // newest first; each group is one entry's items in order
  // A call's result comes after it in the file, so read backward it is met first: the failures that happen before anything
  // is shown (a hook's refusal, input Claude Code would not take) are noted, and the calls they belong to left out.
  // Your own 不回答 is a refusal too, but after you saw the questions: not one of these.
  const unasked = new Set();
  const subs = new Set();   // SendMessage calls a subagent took (noteSubs): drawn as 交代給子代理
  const before = Number.isSafeInteger(o.before) && o.before >= 0 ? o.before : undefined;
  // (an earlier page: the result of a call at its end can be just after it, on the page already loaded - the part right
  // after it is looked through for those too, up to a megabyte; review 2026-12-08: read alone, the page showed questions
  // that never reached you)
  // (to the end of the line a megabyte on, not into it: cut there, that line was not read whole and a refusal in it was
  // missed - review 2026-12-08)
  // (at most 4 MB past it: a refusal is a short line; a longer one ending there is left out, not read again for every page -
  // review 2026-12-08: a 31 MB line there cost 0.5-0.8 s a page)
  let nextOuts = [];   // the next entry's command outputs (dedupe below; declared before the lookahead - red-blue 2026-12-24 TDZ)
  const near = [];   // the lines at the start of the page already loaded, nearest last
  const look = before === undefined ? 0 : lineEndFrom(file, before + LOOK_AFTER, 4 * 1024 * 1024);
  if (before !== undefined) eachLineBackward(file, Math.max(0, look - before) + 1, (line, at) => {   // (+1: the newline before `before`, so the line starting there is read as one)
    if (at < before) return false;
    if (line.indexOf(USER_MARK) >= 0 || line.indexOf(ASSISTANT_MARK) >= 0 || line.indexOf(QUEUED_MARK) >= 0 || line.indexOf(LOCAL_MARK) >= 0) { near.push(Buffer.from(line)); if (near.length > 8) near.shift(); }
    if (line.indexOf(ERROR_MARK) >= 0 && line.indexOf(USER_MARK) >= 0) { try { noteUnasked(JSON.parse(line.toString('utf8')), unasked); } catch (x) {} }
    // (and the answers there that say a subagent took a message sent at this page's end)
    else if (line.indexOf(USER_MARK) >= 0 && line.indexOf(SUB_MARK) >= 0) { try { noteSubs(JSON.parse(line.toString('utf8')), subs); } catch (x) {} }
    return true;
  }, { end: look });
  // The first entry drawn on the page already loaded may carry this page's
  // last output again: noted here, or the duplicate showed once per page
  // boundary (review 2026-12-24). Only that entry - a later one is not next
  // to this page. Lines that draw nothing do not count (PR #60 review: the
  // page can begin at one, and the output after it was missed).
  while (near.length) {
    let its = []; try { its = itemsOf(JSON.parse(near.pop().toString('utf8')), unasked, subs); } catch (x) {}
    if (its.length) { nextOuts = its.filter((x) => x.role === 'cmdout'); break; }
  }
  let count = 0;
  let more = false;
  const { isAsk } = require('./delivered');
  let said = [];   // the entries read since the last thing said to it (reading backward): its answer, if that was the board's question
  const failed = [];
  const why = eachLineBackward(file, cap, (line, at) => {
    if (at < after) return false;   // (where the earlier pages on the page end)
    if (hide.some((r) => at >= r[0] && at < r[1])) { from = at; return true; }
    if (line.indexOf(USER_MARK) < 0 && line.indexOf(ASSISTANT_MARK) < 0 && line.indexOf(QUEUED_MARK) < 0 && line.indexOf(LOCAL_MARK) < 0) { from = at; return true; }
    let e;
    try { e = JSON.parse(line.toString('utf8')); } catch (x) { from = at; return true; }
    if (e.type !== 'user' && e.type !== 'assistant' && e.type !== 'attachment' && !(e.type === 'system' && e.subtype === 'local_command')) { from = at; return true; }
    noteUnasked(e, unasked); noteSubs(e, subs);
    // steps that failed (not refused): not ways round a refused step - for the page (drawDeniedBar bypassOf), apart from
    // the items so they take no place among those a page holds (review 2026-12-11: as items, a page held one fewer)
    if (e.type === 'user' && failed.length < 500 && Array.isArray(e.message && e.message.content)) for (const b of e.message.content) if (b && b.type === 'tool_result' && b.is_error === true && b.tool_use_id) { const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : ''; if (!DENIED.exec(t)) failed.push(String(b.tool_use_id)); }
    let items = itemsOf(e, unasked, subs);
    // The board's question which files were handed over, and the answer to it, are not shown (lib/delivered.js unshown).
    // Before the count: a page never begins between the two (but for an answer that took steps, cut among them).
    if (items.length && items.every((it) => it.role === 'user' && isAsk(it.text))) {
      for (const g of said) for (let i = g.length - 1; i >= 0; i--) if (g[i].role === 'assistant') { g.splice(i, 1); count--; }
      said = []; from = at; return true;
    }
    // (anything said to it ends an answer, drawn or not - a background task's notice begins a turn of its own)
    if (e.type === 'attachment' ? e.attachment && e.attachment.type === 'queued_command' : e.type === 'user' && !(Array.isArray(e.message && e.message.content) && e.message.content.some((b) => b && b.type === 'tool_result'))) said = [];
    if (!items.length) { from = at; return true; }   // draws nothing: what is around it is still next to each other (PR #60 review)
    for (const it of items) if (it.role === 'peer') peerNamed(it, file);
    // (a command's output met again - the same text, the entry just after it in the file had it too, within seconds: one
    // output written in both of Claude Code's ways; drawn once, as the user asked 2026-12-23: 「不要重複顯示」)
    if (nextOuts.length && items.some((it) => it.role === 'cmdout')) {
      const pool = nextOuts.slice();   // one for one: two identical blocks here, one there - one is drawn
      items = items.filter((it) => {
        if (it.role !== 'cmdout') return true;
        const k = pool.findIndex((n) => it.text === n.text && Math.abs(it.ts - n.ts) <= 10000);
        if (k < 0) return true; pool.splice(k, 1); return false;
      });
    }
    if (!items.length) { nextOuts = []; from = at; return true; }   // the second writing, left out: matched once, not again
    if (count >= max) { more = true; return false; }
    groups.push(items);
    if (e.type === 'assistant' && !e.isApiErrorMessage) said.push(items);
    count += items.length;
    nextOuts = items.filter((it) => it.role === 'cmdout');   // (all of this entry's: what the entry before it is next to)
    from = at;
    return true;
  }, { end: before, out });
  // (stopped at `cap` bytes with more of the file before them: there is more too - said as none, the page offered no
  // 「載入更早的對話」, asked 2026-12-08: 「為什麼我選不到最一開始的那一則留言」)
  if (why === 'cap') more = true;
  // (no whole line within `cap` - one longer than it: the next page starts where the reading stopped, that line left out,
  // so a page never asks for the same place again)
  // (none read at all: from where it began - nothing after o.after yet - or the start of the file)
  if (from < 0) from = why === 'cap' ? out.pos : why === 'stopped' ? out.start : 0;
  // (failed only when there are any: what a page carries stays as it was otherwise)
  return failed.length ? { items: groups.reverse().flat(), more, from, failed } : { items: groups.reverse().flat(), more, from };
}

const cache = new Map();
// Bounded by bytes too, not only by count: a page of a conversation of very long replies holds up to the 32 MB read for
// it, and the pages read back to the start were all kept - measured 2026-12-08, 8 pages of 600 KB replies held 234 MB of
// the heap, 40 such would hold over 1.2 GB (review 2026-12-08). The size of an entry is what it holds - its items written
// out - not the part of the file read for it: a page of tool results reads megabytes and keeps little, and counted as
// read, the war room's twenty conversations pushed each other out and every look read them all again (review
// 2026-12-08: 0 of 20 found, 300 ms each time). A page of 32 MB of Chinese takes the whole budget and more: not kept, read
// again when asked for - what it really takes, not counted as less to keep it.
const CACHE_BYTES = 64 * 1024 * 1024;
const CACHE_ENTRIES = 400;
// What the items take in memory, near enough: a string with any character past Latin-1 is kept at two bytes a character,
// one at one byte (review 2026-12-08: counted as characters, a page of Chinese replies held twice its count - 44.5 MB
// counted, 88 MB of heap); each item's own fields - its id, role, time - counted with it.
const heapOf = (items) => { let n = 0; for (const it of items) { const s = JSON.stringify(it); n += s.length * (/[^\x00-\xff]/.test(s) ? 2 : 1) + 64; } return n; };
let cacheBytes = 0;
const cacheDrop = (k) => { const c = cache.get(k); if (c) { cacheBytes -= c.bytes; cache.delete(k); } };
function cachedHistory(file, o) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return { items: [], more: false, from: 0 }; }
  const key = file + '|' + ((o && o.max) || '') + '|' + ((o && o.before) ?? '') + '|' + ((o && o.after) ?? '') + '|' + JSON.stringify((o && o.hide) || []);
  const c = cache.get(key);
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.res;
  const res = readHistory(file, o);
  cacheDrop(key);
  const bytes = heapOf(res.items);
  cache.set(key, { size: st.size, mtimeMs: st.mtimeMs, res, bytes }); cacheBytes += bytes;
  // One entry per page of a session being looked at; drop the oldest beyond that, or beyond the bytes. The bytes are the
  // bound that matters (above); the count was 40 and, with more conversations than that on the list, each one read pushed
  // another out and none was ever found again (measured 2026-12-24, 97 conversations: 94 read, 0 found, every round).
  while (cache.size > CACHE_ENTRIES || cacheBytes > CACHE_BYTES) cacheDrop(cache.keys().next().value);
  return res;
}
cachedHistory.held = () => ({ entries: cache.size, bytes: cacheBytes });

// The words Claude Code gives a tool call the auto mode classifier refused, at the start of an error result (2.1.333:
// "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted
// Actions]. ..."). Only there: a file, a diff or a log that merely holds the words is not a refusal (review 2026-12-01).
// lib/chat.js uses this one.
const DENIED = /^\s*Permission for this action was denied by the Claude Code auto mode classifier\.(?:\s*Reason:\s*\[([^\]\n]{1,80})\])?/;

// What tells a refused step done another way - a step's words, the file it wrote, the files it ran, and the rule over
// them: lib/bypass.js, the one copy the page runs too (asked 2026-12-11)
const { sigOf, sigScore, wroteOf, wroteSig, ranOf, stepOf, bypassAt } = require('./bypass');

// Whether a conversation's last turn stopped on a refused step you have not answered yet: the end of its transcript holds
// a refusal (the main thread's, not a subagent's) with no message of yours after it - what you typed, or one you sent
// while it worked - and not done another way after it (lib/bypass.js bypassAt, the page's rule too). -> '' | the
// refusal's reason ('?' when it gave none). Kept by size and time.
const deniedCache = new Map();
// Read once, then only what was added since: a refusal still waits however much was written after it (2026-12-22: only the
// last 256 KB was looked at, so a conversation that went on working soon said nothing was waiting while its bar asked).
const DENIED_TAIL = 256 * 1024;   // the first look: this far back when nothing was refused since your last message
// Where the first look starts: at your last message (it answers all before it) when a step was refused after it, however
// far back (review 2026-12-22: 4 MB back at most, a refusal before that was forgotten when the board was started again)
function deniedFrom(file, size) {
  let refused = false, from = 0;
  eachLineBackward(file, size + 1, (line, at) => {   // (up to size only: what is written meanwhile is the next look's)
    if (line.includes('auto mode classifier')) refused = true;
    if (!line.includes('"type":"user"') && !line.includes('"type":"queued_command"')) return true;
    const st = { open: [0], seen: new Map() }; deniedLine(line.toString('utf8'), st);
    if (st.open.length) return true;
    from = at; return false;
  }, { end: size });
  return refused ? from : Math.max(from, size - DENIED_TAIL);
}
const yoursLine = (t) => !!t.trim() && !NOT_SAID_MID.test(t) && !/^\s*Stop hook feedback\b/.test(t);
function readAt(fd, from, len) { const b = Buffer.allocUnsafe(len); let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, from + got); if (n <= 0) break; got += n; } return b.subarray(0, got); }
// One line of the transcript into st: {open: [{reason, at, step, steps: [{kind, useId, wrote, wsig, ran, does, key, ok}]}], seen: tool_use id ->
// its step, until its result comes}. Each refusal not yet answered, with the steps Claude took after it: it no longer waits
// for you once lib/bypass.js bypassAt tells it done another way - the same rule the page's bar uses (asked 2026-12-11).
function deniedLine(line, st) {
  if (line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"queued_command"') < 0 && line.indexOf('"type":"assistant"') < 0) return;
  let e; try { e = JSON.parse(line); } catch (x) { return; }
  // the main conversation's own lines only (offMain), the same ones lib/watchdog.js ending() reads - for what you said
  // mid-turn, the refusal and "Claude went on" alike (review 2026-12-04, Codex)
  if (offMain(e)) return;
  if (queuedSaid(e)) { st.open = []; return; }
  if (!e.message) return;
  const m = e.message.content;
  if (e.type === 'assistant') {
    if (Array.isArray(m)) for (const x of m) if (x && x.type === 'tool_use' && x.id) {
      const step = { kind: 'tool', useId: String(x.id), ...stepOf(x.name, x.input), ok: false };
      st.seen.set(step.useId, step); if (st.seen.size > 2000) st.seen.delete(st.seen.keys().next().value);
      for (const o of st.open) o.steps.push(step);
    }
    return;
  }
  if (e.type !== 'user') return;
  if (typeof m === 'string') { if (yoursLine(m)) st.open = []; return; }
  if (!Array.isArray(m)) return;
  for (const x of m) {
    if (x && x.type === 'tool_result') {
      const t = x.is_error === true ? (typeof x.content === 'string' ? x.content : Array.isArray(x.content) ? x.content.map((y) => (y && y.text) || '').join('\n') : '') : '';
      const id = String(x.tool_use_id || ''), d = x.is_error === true && DENIED.exec(t), step = st.seen.get(id);
      st.seen.delete(id);
      if (d && step) step.refused = true;
      if (d) { st.open.push({ reason: d[1] || '?', step: step ? { sig: step.sig, does: step.does, key: step.key } : null, steps: [], at: Date.parse(e.timestamp) || 0 }); if (st.open.length > 20) st.open.shift(); }
      else if (step && x.is_error !== true) step.ok = true;   // (a step's result: it went through - an error leaves it not)
      if (step) step.sig = undefined;
    } else if (x && ((x.type === 'text' && typeof x.text === 'string' && yoursLine(x.text)) || x.type === 'image')) st.open = [];
  }
}
// when the refusal deniedOpen tells was written (0: none)
const deniedAt = (file) => (deniedOpen(file) ? (deniedCache.get(file) || {}).at || 0 : 0);
function deniedOpen(file) {
  let st; try { st = fs.statSync(file); } catch (e) { return ''; }
  let c = deniedCache.get(file); if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.v;
  let v = '', at = 0, fd;
  try {
    if (!st.size) return '';
    fd = fs.openSync(file, 'r');
    // the same file, grown: what stood just before the place read to is still there
    if (c && !(st.size >= c.pos && c.pos > 0 && readAt(fd, c.pos - c.mark.length, c.mark.length).equals(c.mark))) c = null;
    let from = c ? c.pos : deniedFrom(file, st.size), b = readAt(fd, from, st.size - from);
    if (!c) {
      if (from > 0 && readAt(fd, from - 1, 1)[0] !== 10) { const n = b.indexOf(10) + 1; from += n || b.length; b = b.subarray(n || b.length); }   // (cut in the middle of a line)
      c = { open: [], seen: new Map(), pos: from, mark: Buffer.alloc(0) };
    }
    // whole lines; a last one without its end is taken when it is whole all the same, else left for the next look
    let end = b.lastIndexOf(10) + 1;
    if (end < b.length) { try { JSON.parse(b.subarray(end).toString('utf8')); end = b.length; } catch (e) {} }
    for (const line of b.subarray(0, end).toString('utf8').split('\n')) deniedLine(line, c);
    if (end) { c.pos = from + end; c.mark = Buffer.from(b.subarray(Math.max(0, end - 64), end)); }
    // the newest refusal still waiting (not done another way): one done so does not hide one before it that was not
    for (let i = c.open.length - 1; i >= 0 && !v; i--) if (bypassAt(c.open[i].step, c.open[i].steps) < 0) { v = c.open[i].reason; at = c.open[i].at; }
  } catch (e) { deniedCache.delete(file); return ''; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} } }
  deniedCache.delete(file); deniedCache.set(file, Object.assign(c, { size: st.size, mtimeMs: st.mtimeMs, v, at })); if (deniedCache.size > 300) deniedCache.delete(deniedCache.keys().next().value);
  return v;
}

module.exports = { NOT_SAID_MID, addrName, regName, peerNamed, peerText, keepNames, AFTER_MAX, DENIED, sigOf, sigScore, wroteOf, wroteSig, ranOf, offMain, subLine, peerIn, peerOut, peerFailed, subReply, noteSubs, deniedOpen, deniedAt, handedFiles, queuedSaid, QUEUED_MARK_TEXT: '"type":"queued_command"', eachLineBackward, itemsOf, toolSummary, toolDetail, toolDetailAt, imageAt, picturesOf, questionsOf, readHistory, cachedHistory, heapOf };
