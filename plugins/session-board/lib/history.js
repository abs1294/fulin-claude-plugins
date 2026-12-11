'use strict';
// Conversation history of one session, read from the END of its transcript.
//
// A transcript is mostly not conversation: a three-message exchange measured
// 440 KB (2026-11-12) because every API request is logged beside it, and long
// sessions reach hundreds of MB. So this walks backwards line by line, keeps
// only user / assistant lines, and stops once it has enough messages or has
// read `cap` bytes. Nothing here ever loads the whole file.
const fs = require('fs');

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

// Text the harness puts into user turns that the person did not type.
const NOT_TYPED = /^\s*<(system-reminder|task-notification|local-command-|command-name|command-message|command-args|user-prompt-submit-hook)/;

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
// _onLine), what is drawn from the transcript (itemsOf) and what keeps a conversation running (lastPeerAt) - review 2026-12-08.
const subLine = (e) => !!e && (e.isSidechain === true || !!e.parent_tool_use_id);
function peerIn(e) {
  // (a subagent's report handed back is marked so too, handback: true - this conversation's own helper, not another
  // conversation: left out as before)
  const o = e && e.type === 'user' && !subLine(e) && e.origin && typeof e.origin === 'object' && e.origin.kind === 'peer' && e.origin.handback !== true ? e.origin : null;
  if (!o) return null;
  let text = typeof o.body === 'string' ? o.body : '';
  if (!text && e.message) {   // (no body: the message's own text, between its tags)
    const c = e.message.content, t = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('') : '';
    const m = /<cross-session-message\b[^>]*>([\s\S]*?)(?:<\/cross-session-message>|$)/.exec(t); text = m ? m[1].trim() : '';
  }
  return text.trim() ? { name: String(o.name || '').slice(0, 120), text: text.slice(0, 20000) } : null;   // (nothing in it: nothing to draw)
}
// the name of whom it went to: a name as it was given; an address (uds:…) is no name to show
const peerTo = (to) => (/^[a-z]+:/i.test(String(to || '')) ? '' : String(to || '').slice(0, 120));
// (nothing but blanks: not a message - as peerIn, review 2026-12-08)
const peerOut = (b) => (b && b.type === 'tool_use' && b.name === 'SendMessage' && b.input && typeof b.input.message === 'string' && b.input.message.trim() ? { to: peerTo(b.input.to), text: b.input.message.slice(0, 20000) } : null);
// SendMessage's answer when it did not get there: {"success":false,"message":"No agent named … is reachable"}
function peerFailed(b) {
  if (!b || b.type !== 'tool_result') return null;
  const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('') : '';
  // (a quick look first, the field anywhere in it - not only first: JSON keeps no order, review 2026-12-08)
  if (!/^\s*\{/.test(t) || !/"success"\s*:\s*false/.test(t)) return null;
  try { const j = JSON.parse(t); return j && j.success === false && typeof j.message === 'string' && /\b(agent|session|reachable|inbox)\b/i.test(j.message) ? j.message.slice(0, 300) : null; } catch (x) { return null; }
}
// When this conversation last sent or was sent a message by another conversation (0: none found) - for the board, which
// keeps such a conversation running (lib/chat.js keepAlive) so that the other one can still reach it. Read back from the
// transcript's end to `from` (where an earlier read ended: out.size of that read, 0 too) - only what was written after it,
// all of it (capped, it was passed over for good: review 2026-12-08) - or, the first time (`from` not a number), at most
// PEER_CAP bytes; out.size: where its last line starts (it may still be being written: read again next time). Not read
// through (out.failed: the file could not be read on): out.size is `from`, where to read from again (review 2026-12-09).
// Not told where to stop by the lines' times: they do not only go forward - a message said while a turn ran, the summary
// after a compaction, a whole stretch of old lines written again (seen: up to 2055 lines, hours old; review 2026-12-08).
// The board keeps where it read to (server.js keptForPeers, kept with the conversation), so a transcript is read once
// back to the cap, and after that only what is added.
const PEER_KEYS = [Buffer.from('"peer"'), Buffer.from('"SendMessage"')];
const PEER_CAP = 64 * 1024 * 1024;
function lastPeerAt(file, from, out, cap) {
  const more = Number.isSafeInteger(from) && from >= 0;   // (read before - to 0 too: a transcript of one line; review 2026-12-09)
  if (!more) from = 0;
  let at = 0, last = -1;
  const o = {};
  const why = eachLineBackward(file, more ? Infinity : (cap || PEER_CAP), (buf, off) => {
    if (last < 0) last = off;
    if (off < from) return false;   // (read before)
    if (!PEER_KEYS.some((k) => buf.indexOf(k) >= 0)) return true;   // (a quick look; the line is read for what it is below)
    let e; try { e = JSON.parse(buf.toString('utf8')); } catch (x) { return true; }
    const c = e.message && Array.isArray(e.message.content) ? e.message.content : [];
    if (peerIn(e) || (e.type === 'assistant' && !subLine(e) && c.some((b) => peerOut(b)))) at = Math.max(at, Date.parse(e.timestamp) || 0);
    return true;
  }, { out: o });
  if (out) { out.failed = why === 'error'; out.size = out.failed ? from : last >= 0 ? last : (o.start || 0); }
  return at;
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
  if (!a || (a.commandMode && a.commandMode !== 'prompt')) return null;
  const blocks = typeof a.prompt === 'string' ? [{ type: 'text', text: a.prompt }] : Array.isArray(a.prompt) ? a.prompt : [];
  const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).reduce((a, t) => a + (a && !/［圖\d{1,2}］$/.test(a) ? '\n' : '') + t, '').trim();
  if (NOT_SAID_MID.test(text)) return null;
  return text || blocks.some((b) => b && b.type === 'image') ? { text, blocks } : null;
}

// One transcript entry -> zero or more display items. unasked: ids of question calls that never reached you (below)
function itemsOf(e, unasked) {
  const q = queuedSaid(e);
  if (q) {
    const imgAt = q.blocks.map((b, i) => (b && b.type === 'image' ? i : -1)).filter((i) => i >= 0), imgTag = imgAt.map((i) => tagOf(q.blocks, i));
    const it = { id: typeof e.uuid === 'string' ? e.uuid : '', role: 'user', text: q.text, mid: true, ts: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0 };
    return [imgAt.length ? Object.assign(it, { images: imgAt.length, imgAt, imgTag }) : it];
  }
  if (!e || !e.message) return [];
  const pin = peerIn(e);
  if (pin) return [{ id: typeof e.uuid === 'string' ? e.uuid : '', role: 'peer', dir: 'in', name: pin.name, text: pin.text, ts: typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0 }];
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
      else if (peerOut(b)) out.push(Object.assign({ id: id + ':' + i, role: 'peer', dir: 'out', useId: String(b.id || ''), ts }, peerOut(b)));
      else if (b.type === 'tool_use') out.push({ id: id + ':' + i, role: 'tool', useId: String(b.id || ''), tool: String(b.name || ''), text: toolSummary(b.input), sig: sigOf(b.input), wrote: wroteOf(b.name, b.input) || undefined, wsig: wroteOf(b.name, b.input) ? wroteSig(b.name, b.input) : undefined, ran: ranOf(b.name, b.input).length ? ranOf(b.name, b.input) : undefined, ts });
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
  const before = Number.isSafeInteger(o.before) && o.before >= 0 ? o.before : undefined;
  // (an earlier page: the result of a call at its end can be just after it, on the page already loaded - the part right
  // after it is looked through for those too, up to a megabyte; review 2026-12-08: read alone, the page showed questions
  // that never reached you)
  // (to the end of the line a megabyte on, not into it: cut there, that line was not read whole and a refusal in it was
  // missed - review 2026-12-08)
  // (at most 4 MB past it: a refusal is a short line; a longer one ending there is left out, not read again for every page -
  // review 2026-12-08: a 31 MB line there cost 0.5-0.8 s a page)
  const look = before === undefined ? 0 : lineEndFrom(file, before + LOOK_AFTER, 4 * 1024 * 1024);
  if (before !== undefined) eachLineBackward(file, Math.max(0, look - before) + 1, (line, at) => {   // (+1: the newline before `before`, so the line starting there is read as one)
    if (at < before) return false;
    if (line.indexOf(ERROR_MARK) >= 0 && line.indexOf(USER_MARK) >= 0) { try { noteUnasked(JSON.parse(line.toString('utf8')), unasked); } catch (x) {} }
    return true;
  }, { end: look });
  let count = 0;
  let more = false;
  const failed = [];
  const why = eachLineBackward(file, cap, (line, at) => {
    if (at < after) return false;   // (where the earlier pages on the page end)
    if (hide.some((r) => at >= r[0] && at < r[1])) { from = at; return true; }
    if (line.indexOf(USER_MARK) < 0 && line.indexOf(ASSISTANT_MARK) < 0 && line.indexOf(QUEUED_MARK) < 0) { from = at; return true; }
    let e;
    try { e = JSON.parse(line.toString('utf8')); } catch (x) { from = at; return true; }
    if (e.type !== 'user' && e.type !== 'assistant' && e.type !== 'attachment') { from = at; return true; }
    noteUnasked(e, unasked);
    // steps that failed (not refused): not ways round a refused step - for the page (drawDeniedBar bypassOf), apart from
    // the items so they take no place among those a page holds (review 2026-12-11: as items, a page held one fewer)
    if (e.type === 'user' && failed.length < 500 && Array.isArray(e.message && e.message.content)) for (const b of e.message.content) if (b && b.type === 'tool_result' && b.is_error === true && b.tool_use_id) { const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : ''; if (!DENIED.exec(t)) failed.push(String(b.tool_use_id)); }
    const items = itemsOf(e, unasked);
    if (!items.length) { from = at; return true; }
    if (count >= max) { more = true; return false; }
    groups.push(items);
    count += items.length;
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
  // One entry per session being looked at or listed in the war room; drop the oldest beyond that, or beyond the bytes.
  while (cache.size > 40 || cacheBytes > CACHE_BYTES) cacheDrop(cache.keys().next().value);
  return res;
}
cachedHistory.held = () => ({ entries: cache.size, bytes: cacheBytes });

// The words Claude Code gives a tool call the auto mode classifier refused, at the start of an error result (2.1.333:
// "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted
// Actions]. ..."). Only there: a file, a diff or a log that merely holds the words is not a refusal (review 2026-12-01).
// lib/chat.js uses this one.
const DENIED = /^\s*Permission for this action was denied by the Claude Code auto mode classifier\.(?:\s*Reason:\s*\[([^\]\n]{1,80})\])?/;

// A step's own words, to tell a refused step done another way after it (asked 2026-12-11: Claude 會自己想辦法越過這一步，
// 越過之後我就不需要再給他授權了): what it was given - not the description it wrote for you - cut into the words that say what
// it does (names of files, scripts, commands, parts of paths: 6 characters or more; Chinese: 3 or more), less those every
// step has. Worked out by the board itself, no Claude asked (no tokens). At most SIG_MAX, each once.
const SIG_MAX = 80;
const SIG_COMMON = /^(command|description|Users|Claude|export|PYTHONIOENCODING|PYTHONWARNINGS|utf-8|AppData|scratchpad|python|python3|ignore|content|file_path|old_string|new_string|output_mode|head_limit|timeout|run_in_background|Program|Files|Library|private|Applications|Volumes|Documents|Desktop|Downloads)$/i;
function sigOf(input) {
  const out = new Set();
  const walk = (v, depth) => {
    if (out.size >= SIG_MAX || depth > 4) return;
    if (typeof v === 'string') {
      for (const t of v.slice(0, 20000).match(/[A-Za-z_][A-Za-z0-9_.-]{5,}|[一-鿿]{3,}/g) || []) { if (!SIG_COMMON.test(t)) out.add(t); if (out.size >= SIG_MAX) return; }
    } else if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); }
    else if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) if (k !== 'description') walk(x, depth + 1); }
  };
  walk(input, 0);
  return [...out];
}
// How much of a refused step's words a later step has (0..1); a refused step with fewer than 3 words is not told (0)
const sigScore = (a, b) => { if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3) return 0; const B = new Set(b); return a.filter((t) => B.has(t)).length / a.length; };
// The file a step wrote (Write, Edit, MultiEdit, NotebookEdit): its name, for telling a refused step done another way -
// written into a file, then that file run (asked 2026-12-11: 門檻設高一點，確定繞過直接不顯示給我). Not told from what a
// command looks like: whether one only looks or does something cannot be read off it (review 2026-12-11: ls and GET of
// a refused rm or DELETE's target taken as doing it; then -sX DELETE, -Method:Post, kubectl get, terraform plan each told
// wrongly by a list) - a refused step written into a file that is then run is the one sure way seen (402a55bd, twice).
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// A path as one form, to tell the file written from the file run: C:\x\a.sh, /c/x/a.sh and c:/x/a.sh are one
const pathForm = (p) => String(p || '').replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\/([A-Za-z])\//, '$1:/').replace(/^([A-Za-z]):/, (m, d) => d.toLowerCase() + ':');   // (only the drive letter made alike: elsewhere A.sh and a.sh are two files)
function wroteOf(name, input) {
  if (!WRITE_TOOLS.has(String(name || '')) || !input) return '';
  const p = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : '';
  const base = p.replace(/^.*[\\/]/, '');
  const f = pathForm(p);
  return /^[A-Za-z_][A-Za-z0-9_.-]{5,}$/.test(base) && /^(?:[a-z]:)?\//.test(f) ? joinPath('', f).replace(/^\/(?=[a-z]:)/, '') : '';   // (a whole path: how the run of it is told)
}
// The words a step put into the file - what it wrote, not what an Edit took out (old_string: review 2026-12-11, the refused
// curl taken out of a script by an Edit, the script then run, was told as the curl done)
function wroteSig(name, input) {
  if (!WRITE_TOOLS.has(String(name || '')) || !input) return [];
  const n = String(name);
  if (n === 'Write') return sigOf({ c: input.content });
  if (n === 'Edit') return sigOf({ c: input.new_string });
  if (n === 'MultiEdit') return sigOf({ c: Array.isArray(input.edits) ? input.edits.map((e) => e && e.new_string) : [] });
  return sigOf({ c: input.new_source });
}
// The script files a command surely runs, as whole paths (pathForm). Told by the few ways that surely run one, not by a
// list of those that do not (review 2026-12-11, rounds 4 and 5: bash -n, perl -wc, php -l, --dry-run, || true, true ||,
// exit 0;, a # comment, popd - each list of what does not run left one out). Anything else is not told: the refusal
// then waits for you, the safe side.
// - the whole command one chain of && (no ;, ||, |, & or a second line - each lets the step go through whatever the
//   script did, or without running it)
// - before the run only cd and set -e/-u/-x/-o pipefail (nothing that may end the chain early or change what runs: exit,
//   test, set -n, export BASH_ENV=, A=1 before the command)
// - the run: an interpreter with only flags known to run the file (bash -x, python -u, pwsh -File) and then the file, or
//   the file itself by its path; after the file only plain words (no -flag: --help, --dry-run, -WhatIf)
// - read as a shell reads: quoted words are words, a here-document's lines and a # comment are text
// - only plain letters in its path, nothing run inside the words ($(...), `...`), the interpreter by its bare name
// - its place known: a whole path, or one under the cd before it; one through a variable ($S/x.sh) is not told
const RUN_BY = /^(?:bash|sh|zsh|ksh|dash|python[0-9.]*|py|node|nodejs|deno|bun|ruby|perl|php|pwsh|powershell|source|\.)(?:\.exe)?$/i;
const RUN_FLAG = { sh: /^-[xeuv]+$/, py: /^-[uB]+$/, ps: /^-(?:NoProfile|NonInteractive|NoLogo|File)$/i };
const flagsOf = (prog) => /^(?:bash|sh|zsh|ksh|dash)$/i.test(prog) ? RUN_FLAG.sh : /^(?:python[0-9.]*|py)$/i.test(prog) ? RUN_FLAG.py : /^(?:pwsh|powershell)$/i.test(prog) ? RUN_FLAG.ps : null;
function shellParts(cmd, ps) {   // (ps: PowerShell's, where \ is a plain letter)
  // here-documents out: their lines are text (cat <<'EOF' ... bash x.sh ... EOF)
  const s = cmd.replace(/(<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*)\n[\s\S]*?(?:\n[ \t]*\3[ \t]*(?=\n|$)|$)/g, '$1');
  const parts = []; let words = [], word = '', has = false, q = '';
  const endWord = () => { if (has) words.push(word); word = ''; has = false; };
  const endPart = (sep) => { endWord(); parts.push({ words, sep }); words = []; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = ''; else if (!ps && ch === '\\' && q === '"' && /[$`"\\\n]/.test(s[i + 1] || '')) { word += s[++i]; } else word += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
    if (ch === '#' && !has) { while (i + 1 < s.length && s[i + 1] !== '\n') i++; continue; }   // (a comment: text to the line's end)
    if (!ps && ch === '\\' && i + 1 < s.length && s[i + 1] !== '\n') { word += s[++i]; has = true; continue; }
    const two = s.slice(i, i + 2);
    if (two === '&&' || two === '||') { endPart(two); i++; continue; }
    if (ch === ';' || ch === '|' || ch === '\n') { endPart(ch); continue; }
    if (ch === '&' && !has && !words.length) continue;   // (& 'x.ps1': PowerShell's call)
    if (ch === '&' && s[i + 1] !== '>' && s[i - 1] !== '>') { endPart('&'); continue; }   // (2>&1, &>: where output goes, not a command sent off)
    if (/\s/.test(ch)) { endWord(); continue; }
    word += ch; has = true;
  }
  endPart('');
  return parts;
}
const isWhole = (p) => /^(?:[a-z]:)?\//.test(p);
function joinPath(dir, rel) {
  const out = [];
  for (const seg of (dir + '/' + rel).split('/')) { if (seg === '.' || (seg === '' && out.length)) continue; if (seg === '..') { if (out.length > 1) out.pop(); continue; } out.push(seg); }
  return out.join('/');
}
function ranOf(name, input) {
  const n = String(name || '');
  if ((n !== 'Bash' && n !== 'PowerShell') || !input || typeof input.command !== 'string') return [];
  if (/\$\(|`/.test(input.command)) return [];   // (a command run inside the words: what it does first is not told - review 2026-12-11)
  const parts = shellParts(input.command, n === 'PowerShell').filter((p) => p.words.length);
  if (!parts.length || parts.slice(0, -1).some((p) => p.sep !== '&&') || !/^(?:|\n)$/.test(parts[parts.length - 1].sep)) return [];
  const out = new Set();
  let cwd = null;
  for (const p of parts) {
    const w = p.words;
    if (/^cd$/i.test(w[0]) || /^Set-Location$/i.test(w[0])) {
      const t = w.length === 2 ? pathForm(w[1]) : '';
      cwd = !t || !/^[A-Za-z0-9_.:\/ -]+$/.test(t) ? null : isWhole(t) ? joinPath('', t).replace(/^\/(?=[a-z]:)/, '') : /^\.\.?\//.test(t) ? cwd && joinPath(cwd, t) : null;   // (cd sub: CDPATH may take it elsewhere; ./sub and ../sub it does not)
      continue;
    }
    // (set only to stop on an error or show the steps: set -n, set -o noexec run nothing after them - review 2026-12-11; no
    // variables set: BASH_ENV, ENV, PATH and the like change what runs)
    if (w[0] === 'set' && w.length > 1 && w.slice(1).every((x, j, a) => /^-[eux]+$/.test(x) || (x === '-o' && /^(?:pipefail|errexit|nounset|xtrace)$/.test(a[j + 1] || '')) || (a[j - 1] === '-o' && /^(?:pipefail|errexit|nounset|xtrace)$/.test(x)))) continue;
    const prog = w[0].replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
    let at = 0;
    if (RUN_BY.test(w[0])) {   // (by its bare name: one given by a path - /work/bash - may be anything so named)
      const ok = flagsOf(prog); at = 1;
      while (at < w.length && /^-/.test(w[at])) { if (!ok || !ok.test(w[at])) return []; at++; }
      // (pwsh / powershell load a profile first unless told not to, and it may end before the file - review 2026-12-11)
      if (ok === RUN_FLAG.ps && !w.slice(1, at).some((x) => /^-NoProfile$/i.test(x))) return [];
    }
    const f = w[at] ? pathForm(w[at]) : '', base = f.replace(/^.*\//, '');
    // (after the file only plain words, and output sent only to 2>&1 or the null device: > x.sh, <(...) change what runs)
    if (!f || w.slice(at + 1).some((x) => !/^(?:[A-Za-z0-9_.:\/=,@+ ][A-Za-z0-9_.:\/=,@+ -]*|2>&1|[12&]?>\/dev\/null)$/.test(x)) || !/^[A-Za-z_][A-Za-z0-9_.-]{5,}$/.test(base) || !/\.[A-Za-z0-9]{1,5}$/.test(base) || !/^[A-Za-z0-9_.:\/ -]+$/.test(f) || (!/\//.test(f) && (at === 0 || /^(?:source|\.)$/.test(w[0])))) return [];   // (only plain letters in the path: [ab], {a,b}, *, ~, $, = are expanded or read another way; source x.sh looks in PATH first; anything else before or as the run: not told)
    const whole = isWhole(f) ? joinPath('', f).replace(/^\/(?=[a-z]:)/, '') : cwd && joinPath(cwd, f);
    if (!whole) return [];
    out.add(whole);
    break;   // (what comes after it with && runs only when it went through: it does not change that it ran)
  }
  return [...out];
}

// Whether a conversation's last turn stopped on a refused step you have not answered yet: the end of its transcript holds
// a refusal (the main thread's, not a subagent's) with no message of yours after it - what you typed, or one you sent
// while it worked - and no step after it that went through (Claude found another way). -> '' | the refusal's reason ('?' when it gave none). Read from the last 256 KB, kept by size and time.
const deniedCache = new Map();
function deniedOpen(file) {
  let st; try { st = fs.statSync(file); } catch (e) { return ''; }
  const c = deniedCache.get(file); if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.v;
  let v = '', fd;
  try {
    const len = Math.min(st.size, 256 * 1024); if (!len) return '';
    fd = fs.openSync(file, 'r'); const b = Buffer.allocUnsafe(len);
    let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, st.size - len + got); if (n <= 0) break; got += n; }
    const lines = b.subarray(0, got).toString('utf8').split('\n'); if (st.size > len) lines.shift();
    // after: Claude has written since the refusal - a step that went through counts only then (one run beside it, in the
    // same turn, does not: review 2026-12-03)
    let after = false, deniedMsg = null;
    // tool_use id -> the id of the response that asked for it (parallel steps share it, on separate lines). The refused
    // step's own line out of the part read (or no id on it): deniedMsg null, any later assistant line counts as before
    const msgOf = new Map();
    const yours = (t) => !!t.trim() && !NOT_SAID_MID.test(t) && !/^\s*Stop hook feedback\b/.test(t);
    for (const line of lines) {
      if (line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"queued_command"') < 0 && line.indexOf('"type":"assistant"') < 0) continue;
      let e; try { e = JSON.parse(line); } catch (x) { continue; }
      // the main conversation's own lines only (offMain), the same ones lib/watchdog.js ending() reads - for what you said
      // mid-turn, the refusal and "Claude went on" alike (review 2026-12-04, Codex)
      if (offMain(e)) continue;
      if (queuedSaid(e)) { v = ''; continue; }
      if (!e.message) continue;
      if (e.type === 'assistant') {
        const mid = e.message && e.message.id;
        if (mid && Array.isArray(e.message.content)) for (const x of e.message.content) if (x && x.type === 'tool_use' && x.id) { msgOf.set(x.id, mid); if (msgOf.size > 2000) msgOf.delete(msgOf.keys().next().value); }
        // a later line of the same response (its next parallel step, written after the refusal) is not Claude going on
        if (v && !(mid && deniedMsg && mid === deniedMsg)) after = true;
        continue;
      }
      if (e.type !== 'user') continue;
      const m = e.message.content;
      if (typeof m === 'string') { if (yours(m)) v = ''; continue; }
      if (!Array.isArray(m)) continue;
      for (const x of m) {
        if (x && x.type === 'tool_result' && x.is_error === true) { const t = typeof x.content === 'string' ? x.content : Array.isArray(x.content) ? x.content.map((y) => (y && y.text) || '').join('\n') : ''; const d = DENIED.exec(t); if (d) { v = d[1] || '?'; after = false; deniedMsg = msgOf.get(x.tool_use_id) || null; } }
        // a step after it went through: Claude went on another way, it is not waiting on you (review 2026-12-03)
        else if (x && x.type === 'tool_result' && x.is_error !== true) { if (after) v = ''; }
        else if (x && ((x.type === 'text' && typeof x.text === 'string' && yours(x.text)) || x.type === 'image')) v = '';
      }
    }
  } catch (e) { v = ''; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) {} } }
  deniedCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, v }); if (deniedCache.size > 300) deniedCache.delete(deniedCache.keys().next().value);
  return v;
}

module.exports = { AFTER_MAX, DENIED, sigOf, sigScore, wroteOf, wroteSig, ranOf, offMain, subLine, peerIn, peerOut, peerFailed, lastPeerAt, deniedOpen, handedFiles, queuedSaid, QUEUED_MARK_TEXT: '"type":"queued_command"', eachLineBackward, itemsOf, toolSummary, toolDetail, toolDetailAt, imageAt, picturesOf, questionsOf, readHistory, cachedHistory, heapOf };
