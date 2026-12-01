'use strict';
// The schedules a conversation made with Claude Code's CronCreate, read from its transcript - so the board can keep the
// conversation's process running until they are due (asked 2026-12-01: "make scheduling work").
//
// What Claude Code does, measured 2026-12-01 on 2.1.333:
// - a schedule lives in the conversation's process only ("Session-only ... dies when Claude exits"); it fires only while
//   the process is idle;
// - the transcript carries them: an attachment {type: 'session_cron_carry', tasks: [{id, cron, prompt, createdAt,
//   recurring}], ended?: [ids]} - and a process that resumes the conversation takes them up again: killed, then resumed
//   before its time, a one-shot schedule fired on time with no message sent;
// - resumed after its time, a one-shot schedule did not fire (it is gone).
// So the board keeps the process running (and resumes it when it ended) while a schedule is still to come; it never
// sends the schedule itself - Claude Code runs it, once.
const fs = require('fs');
const Cron = require('./cronnext');

const DAYS_30 = 30 * 86400000;   // Claude Code ends a recurring schedule after 30 days
const LATE_MS = 2 * 60000;       // a schedule this little past its time may still be about to fire (it waits for idle)

const CHUNK = 2 * 1024 * 1024;     // read a piece at a time: a transcript can be hundreds of MB
let LONG_LINE = 64 * 1024 * 1024;   // a line longer than this is not one of ours (a huge tool result): skipped

// The schedules as the transcript has them, read on from where it was read last (a transcript only grows; one that
// shrank is read anew). state: { pos, tasks: Map(id -> task), ask: Map(toolUseId -> {name, input}), rest: Buffer, skip }
// pos only moves past what was read and taken: a failure leaves the rest for the next read (review 2026-12-02: read in
// one piece, a transcript of over ~500 MB threw in toString after pos had been set to its end - never read again).
function readOn(file, state) {
  let st; try { st = fs.statSync(file); } catch (e) { return state; }
  if (!state || st.size < state.pos) state = { pos: 0, tasks: new Map(), ask: new Map(), rest: Buffer.alloc(0), skip: false };
  if (st.size === state.pos) return state;
  let fd; try { fd = fs.openSync(file, 'r'); } catch (e) { return state; }
  try {
    const buf = Buffer.alloc(Math.min(CHUNK, st.size - state.pos));
    while (state.pos < st.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - state.pos), state.pos);
      if (n <= 0) break;
      let piece = buf.subarray(0, n), start = 0;
      // (lines are cut at the newline byte, so a character of several bytes is never cut in two)
      for (let nl = piece.indexOf(10); nl >= 0; nl = piece.indexOf(10, start)) {
        const part = piece.subarray(start, nl);
        if (state.rest.length + part.length > LONG_LINE) state.skip = true;   // (one too long as a whole is not joined first)
        if (!state.skip) { const line = state.rest.length ? Buffer.concat([state.rest, part]) : part; if (mayMatter(line, state)) take(line.toString('utf8'), state); }
        state.rest = Buffer.alloc(0); state.skip = false; start = nl + 1;
      }
      if (start < n && !state.skip) {
        state.rest = Buffer.concat([state.rest, piece.subarray(start)]);   // (a line still being written, or longer than a piece)
        if (state.rest.length > LONG_LINE) { state.rest = Buffer.alloc(0); state.skip = true; }
      }
      state.pos += n;
    }
  } catch (e) {} finally { try { fs.closeSync(fd); } catch (e) {} }
  return state;
}

// (looked for in the bytes, before a line is made a string: most lines are not ours - a first read of 300 MB took 1.3 s
// with every line made a string - review 2026-12-02)
const B_CRON = Buffer.from('Cron'), B_CARRY = Buffer.from('session_cron_carry'), B_RESULT = Buffer.from('tool_result');
const mayMatter = (buf, state) => buf.indexOf(B_CRON) >= 0 || buf.indexOf(B_CARRY) >= 0 || (state.ask.size > 0 && buf.indexOf(B_RESULT) >= 0);

// A number read from the transcript: a time or a length of time, finite and above 0 - or 0, none (not "Infinity", kept
// for ever - review 2026-12-02)
const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
// When a schedule was made, for counting its days from: the earliest of what is known of it - the time Claude Code wrote
// for it, the one taken from an earlier line, and the time of the line it is in (it was made by then). So a carry that
// is written again (each time the conversation is resumed) never moves it later: a missing time taken from the line each
// time would have kept a recurring one for ever - review 2026-12-02. (A time Claude Code wrote that is after its own
// line cannot be: not taken.)
function startOf(written, before, lineAt) {
  const ok = [written && (!lineAt || written <= lineAt) ? written : 0, before || 0, lineAt || 0].filter((x) => x > 0);
  return ok.length ? Math.min(...ok) : 0;
}

function take(line, state) {
  // (only lines that can matter are parsed: a carry, a call of CronCreate / CronDelete, and - while one waits for its
  // answer - a tool result, whose line need not name the tool)
  if (line.indexOf('session_cron_carry') < 0 && line.indexOf('CronCreate') < 0 && line.indexOf('CronDelete') < 0 && !(state.ask.size && line.indexOf('tool_result') >= 0)) return;
  let e; try { e = JSON.parse(line); } catch (x) { return; }
  if (!e || e.isSidechain) return;
  if (e.type === 'attachment' && e.attachment && e.attachment.type === 'session_cron_carry') {
    // what the conversation holds now, as Claude Code wrote it: the whole of it
    const a = e.attachment, was = state.tasks, lineAt = pos(Date.parse(e.timestamp));
    state.tasks = new Map();
    for (const t of Array.isArray(a.tasks) ? a.tasks : []) {
      if (!t || !t.id || !t.cron) continue;
      const id = String(t.id), before = was.get(id) || {};
      state.tasks.set(id, { id, cron: String(t.cron), prompt: String(t.prompt || '').slice(0, 2000), createdAt: startOf(pos(t.createdAt), before.createdAt, lineAt), recurring: t.recurring === true, maxAgeMs: pos(t.maxAgeMs) || before.maxAgeMs || 0, nextAt: before.nextAt || 0 });
    }
    for (const id of Array.isArray(a.ended) ? a.ended : []) state.tasks.delete(String(id));
    return;
  }
  const blocks = e.message && Array.isArray(e.message.content) ? e.message.content : [];
  for (const b of blocks) {
    if (e.type === 'assistant' && b && b.type === 'tool_use' && (b.name === 'CronCreate' || b.name === 'CronDelete')) {
      state.ask.set(b.id, { name: b.name, input: b.input || {} });
      if (state.ask.size > 100) state.ask.delete(state.ask.keys().next().value);
    } else if (e.type === 'user' && b && b.type === 'tool_result' && state.ask.has(b.tool_use_id)) {
      const ask = state.ask.get(b.tool_use_id); state.ask.delete(b.tool_use_id);
      if (b.is_error === true) continue;
      const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && x.text) || '').join('\n') : '';
      if (ask.name === 'CronCreate') {
        const m = /\bScheduled\b[^\n]*?\b(?:task|job)\s+([0-9a-z]{4,40})\b/i.exec(text); if (!m) continue;
        const at = Date.parse(e.timestamp) || 0;
        // (what Claude Code says of it, when the line has it - {id, recurring, nextFireAt}: its own time, not one worked out
        // from when the line was written - review 2026-12-02)
        const said = e.toolUseResult && typeof e.toolUseResult === 'object' && String(e.toolUseResult.id) === m[1] ? e.toolUseResult : {};
        state.tasks.set(m[1], { id: m[1], cron: String(ask.input.cron || ''), prompt: String(ask.input.prompt || '').slice(0, 2000), createdAt: at, recurring: typeof said.recurring === 'boolean' ? said.recurring : ask.input.recurring !== false, nextAt: pos(said.nextFireAt), maxAgeMs: pos(said.maxAgeMs) });
      } else {
        const m = /\bCancelled\b[^\n]*?\b(?:job|task)\s+([0-9a-z]{4,40})\b/i.exec(text); if (m) state.tasks.delete(m[1]);
      }
    }
  }
}

// Those still to come: [{id, cron, prompt, recurring, next}] by time. A one-shot one: its time after it was made, not yet
// past (or only just: it waits for the conversation to be idle). A recurring one: within its days - those Claude Code gave
// it (maxAgeMs, in what it said of it), or its 30.
function pending(state, now = Date.now()) {
  if (!state) return [];
  const out = [];
  for (const t of state.tasks.values()) {
    // (made more than a day after now: the clock was wrong when it was written - no time to count from, not kept)
    if (t.createdAt > now + 86400000) continue;
    if (t.recurring) {
      // (one with no time to count from is not kept: its days would never end - review 2026-12-02)
      if (!t.createdAt || now - t.createdAt > (t.maxAgeMs || DAYS_30)) continue;
      // (its next time from now: it always has one within its days, so it is listed throughout - and a time just past is
      // not shown as the next - review 2026-12-02)
      const next = Cron.next(t.cron, now); if (!next) continue;
      out.push({ id: t.id, cron: t.cron, prompt: t.prompt, recurring: true, next });
    } else {
      // (from the moment it was made: the minute it was made in is not its time - made at 09:00:30, "0 9 * * *" is tomorrow's
      // 09:00, as Claude Code has it - review 2026-12-01)
      // (neither its time as Claude Code gave it nor when it was made: not kept - counted from now, "7 * * * *" would always
      // have a time to come - review 2026-12-02)
      if (!t.nextAt && !t.createdAt) continue;
      const next = t.nextAt || Cron.next(t.cron, t.createdAt); if (!next || next < now - LATE_MS) continue;
      out.push({ id: t.id, cron: t.cron, prompt: t.prompt, recurring: false, next });
    }
  }
  return out.sort((a, b) => a.next - b.next);
}

module.exports = { readOn, pending, LATE_MS, _longLine: (n) => { const was = LONG_LINE; LONG_LINE = n; return was; } };   // (_longLine: for the tests)
