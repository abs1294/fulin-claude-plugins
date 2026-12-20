'use strict';
// Transcript translation, phase 3 (2026-12-19): hooks that read
// transcript_path and parse Claude's JSONL shape get a Claude-shaped copy
// when they run under Codex/Copilot/Gemini, instead of the provider's own
// format they cannot parse.
//
// Two sources, one shape:
//   - a board-launched conversation: the board's own message log (lib/chat.js
//     c.log) is the record, and the board rewrites the copy as the log grows;
//     the shim is pointed at it by SESSION_BOARD_TRANSCRIPT.
//   - a terminal session the board never saw: the shim translates the
//     provider's transcript file itself (three defensive parsers below -
//     Codex rollout JSONL, Copilot session events, Gemini chat JSON/JSONL;
//     none of the three formats is a stable public contract, so anything
//     unrecognised is skipped, and a file that yields nothing falls back to
//     the original path and is recorded for the ledger).
//
// The copy lives in the portability state folder (transcripts/), mode 0600,
// written atomically, and bounded: at most MAX_FILES copies / MAX_BYTES in
// total / MAX_AGE_MS old, oldest out first. It is a read-only view for
// hooks: a hook writing back into transcript_path writes into the copy, not
// into the provider's session - that is not supported, and the ledger says
// so. Nothing here ever throws into a conversation: every failure returns
// ''/null and the caller keeps the original path.
//
// This file is also emitted verbatim beside the hook shim
// (transcript-translate.js in the state folder, lib/portability.js) so the
// shim can require it inside a provider process: keep it self-contained -
// fs/path/crypto only, no board modules. The session-board-portability mark
// in this comment is how the sync recognises its own copy.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILES = 50;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_READ = 16 * 1024 * 1024;    // provider transcript tail read per translation
const MAX_ENTRIES = 2000;
const MAX_TEXT = 20000;               // per entry, as the board log's own cap

const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const cut = (s, n = MAX_TEXT) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? t.slice(0, n) + '…（太長，後面省略）' : t;
};
// A deterministic uuid for an entry that has none, so re-translating the
// same log yields the same file (the fingerprint check below relies on it).
const uuidOf = (seed) => {
  const h = sha1(seed);
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
};
const isoOf = (ts) => {
  const n = typeof ts === 'number' ? ts : Date.parse(String(ts || ''));
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : new Date().toISOString();
};

// Provider tool name -> Claude name. The full table lives in
// lib/portability.js (TOOL_MAP); callers that have it pass it in (the shim
// carries it, lib/chat.js requires it), this fallback only covers the
// spellings the parsers below meet most.
const FALLBACK_TOOLS = {
  bash: 'Bash', shell: 'Bash', run_shell_command: 'Bash', exec_command: 'Bash',
  view: 'Read', read_file: 'Read', create: 'Write', write_file: 'Write',
  edit: 'Edit', replace: 'Edit', apply_patch: 'Edit', glob: 'Glob', grep: 'Grep',
  web_fetch: 'WebFetch', web_search: 'WebSearch', google_web_search: 'WebSearch',
};
function toolName(raw, o = {}) {
  const name = String(raw || '');
  if (!name) return 'Tool';
  const map = o.toolMap || FALLBACK_TOOLS;
  if (map[name]) return map[name];
  if ((o.claudeTools || []).includes(name)) return name;
  let m = /^mcp__(.+)__(.+)$/.exec(name);
  if (m) return name;
  m = /^mcp_([^_]+)_(.+)$/.exec(name) || /^([^/:]+)[/:](.+)$/.exec(name) || /^([^_]+)__(.+)$/.exec(name);
  if (m) return 'mcp__' + m[1] + '__' + m[2];
  return name;
}
const inputOf = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    // A tool input can be megabytes (a whole file write); the copy is
    // bounded like every other entry text, or one call blows the cap.
    try {
      const raw = JSON.stringify(v);
      if (raw.length > MAX_TEXT) return { _truncated: cut(raw) };
    } catch (e) { return {}; }
    return v;
  }
  if (typeof v === 'string' && v.trim()) {
    try { const j = JSON.parse(v); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch (e) {}
    return { command: cut(v, 4000) };
  }
  return {};
};
const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => {
      if (typeof b === 'string') return b;
      if (!b || typeof b !== 'object') return '';
      if (typeof b.text === 'string') return b.text;
      if (typeof b.content === 'string') return b.content;
      return '';
    }).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
};

// ---- normalised entries -> Claude-shaped JSONL ----
// Entry: {role:'user'|'assistant'|'system', text, thinking, toolUse:{id,
// name, input}, toolResult:{id, content, isError}, ts, uuid, model}
function entriesToClaude(entries, o = {}) {
  const sessionId = String(o.sessionId || '');
  const cwd = String(o.cwd || '');
  const lines = [];
  let parent = null;
  const list = (Array.isArray(entries) ? entries : []).slice(-MAX_ENTRIES);
  const seenUuid = new Set();
  list.forEach((e, i) => {
    if (!e || typeof e !== 'object') return;
    let uuid = /^[0-9a-f-]{36}$/i.test(String(e.uuid || '')) ? String(e.uuid)
      : uuidOf(sessionId + '|' + i + '|' + (e.role || '') + '|' + String(e.text || '').slice(0, 200));
    // One source message can split into several entries sharing its uuid;
    // duplicates break the parent chain hooks walk.
    if (seenUuid.has(uuid)) uuid = uuidOf(uuid + '|' + i);
    seenUuid.add(uuid);
    const base = {
      parentUuid: parent, isSidechain: false, userType: 'external',
      cwd, sessionId, version: 'session-board', gitBranch: '',
      uuid, timestamp: isoOf(e.ts),
    };
    let line = null;
    if (e.toolResult) {
      line = Object.assign({}, base, {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: String(e.toolResult.id || ''), content: cut(e.toolResult.content), ...(e.toolResult.isError ? { is_error: true } : {}) }] },
        toolUseResult: cut(e.toolResult.content),
      });
    } else if (e.role === 'system') {
      line = Object.assign({}, base, { type: 'system', subtype: 'session_board_note', content: cut(e.text) });
    } else if (e.role === 'assistant' || e.toolUse || e.thinking) {
      const content = [];
      if (e.thinking) content.push({ type: 'thinking', thinking: cut(e.thinking) });
      if (e.text) content.push({ type: 'text', text: cut(e.text) });
      if (e.toolUse) content.push({ type: 'tool_use', id: String(e.toolUse.id || ('toolu_' + sha1(uuid).slice(0, 20))), name: toolName(e.toolUse.name, o), input: inputOf(e.toolUse.input) });
      if (!content.length) return;
      line = Object.assign({}, base, {
        type: 'assistant', requestId: 'req_' + sha1(uuid).slice(0, 20),
        message: { id: 'msg_' + sha1(uuid).slice(0, 20), type: 'message', role: 'assistant', model: String(e.model || o.provider || ''), content, stop_reason: e.toolUse ? 'tool_use' : 'end_turn' },
      });
    } else if (e.role === 'user') {
      if (!String(e.text || '').trim()) return;
      line = Object.assign({}, base, { type: 'user', message: { role: 'user', content: cut(e.text) } });
    }
    if (line) { lines.push(JSON.stringify(line)); parent = uuid; }
  });
  return lines.length ? lines.join('\n') + '\n' : '';
}

// ---- the board's own log -> entries ----
// c.log items (lib/chat.js): {id, ts, role:'user'|'assistant'|'tool'|'error',
// text, tool, detail, toolInput, useId, toolFailed}. A tool item is one
// completed call: it becomes the assistant tool_use line and the user
// tool_result line Claude would have written around it.
function logToEntries(log) {
  const out = [];
  for (const item of Array.isArray(log) ? log : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.role === 'user') out.push({ role: 'user', text: item.text, ts: item.ts, uuid: item.id });
    else if (item.role === 'assistant') out.push({ role: 'assistant', text: item.text, ts: item.ts, uuid: item.id });
    else if (item.role === 'error') out.push({ role: 'system', text: item.text, ts: item.ts, uuid: item.id });
    else if (item.role === 'tool') {
      const id = String(item.useId || ('toolu_' + sha1(String(item.id || '')).slice(0, 20)));
      out.push({ role: 'assistant', ts: item.ts, uuid: item.id, toolUse: { id, name: item.tool || 'Tool', input: item.toolInput || (item.text ? { command: item.text } : {}) } });
      out.push({ role: 'user', ts: item.ts, toolResult: { id, content: item.detail || item.text || '', isError: !!item.toolFailed } });
    }
  }
  return out;
}

// ---- provider transcript parsers (defensive: skip what is not recognised) ----
// Already Claude-shaped lines pass through as entries, whichever provider
// file they were found in.
function claudeLine(j) {
  if (!j || (j.type !== 'user' && j.type !== 'assistant') || !j.message) return null;
  const c = j.message.content;
  if (typeof c === 'string') return { role: j.type, text: c, ts: j.timestamp, uuid: j.uuid };
  if (!Array.isArray(c)) return null;
  const out = [];
  for (const b of c) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text') out.push({ role: j.type, text: b.text, ts: j.timestamp, uuid: j.uuid });
    else if (b.type === 'thinking') out.push({ role: 'assistant', thinking: b.thinking, ts: j.timestamp, uuid: j.uuid });
    else if (b.type === 'tool_use') out.push({ role: 'assistant', ts: j.timestamp, uuid: j.uuid, toolUse: { id: b.id, name: b.name, input: b.input } });
    else if (b.type === 'tool_result') out.push({ role: 'user', ts: j.timestamp, uuid: j.uuid, toolResult: { id: b.tool_use_id, content: textOf(b.content), isError: !!b.is_error } });
  }
  return out.length ? out : null;
}

function parseCodex(lines) {
  const out = [], fallback = [];
  let sessionId = '', cwd = '';
  for (const j of lines) {
    if (!j || typeof j !== 'object') continue;
    const p = j.payload && typeof j.payload === 'object' ? j.payload : {};
    if (j.type === 'session_meta') { sessionId = String(p.id || sessionId); cwd = String(p.cwd || cwd); continue; }
    if (j.type === 'turn_context') { cwd = String(p.cwd || cwd); continue; }
    if (j.type === 'event_msg') {
      if (p.type === 'user_message' && p.message) fallback.push({ role: 'user', text: p.message, ts: j.timestamp });
      else if (p.type === 'agent_message' && p.message) fallback.push({ role: 'assistant', text: p.message, ts: j.timestamp });
      continue;
    }
    if (j.type !== 'response_item') continue;
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = textOf(p.content);
      // Codex seeds a user-role context block (instructions/environment):
      // it is not something the user said, and Claude's transcript would
      // not carry it as a user turn either.
      if (text && !(p.role === 'user' && /^<(environment_context|user_instructions|system-reminder)>/.test(text.trim()))) {
        out.push({ role: p.role, text, ts: j.timestamp });
      }
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      const input = p.type === 'local_shell_call'
        ? { command: Array.isArray(p.action && p.action.command) ? p.action.command.join(' ') : String((p.action && p.action.command) || '') }
        : inputOf(p.arguments !== undefined ? p.arguments : p.input);
      out.push({ role: 'assistant', ts: j.timestamp, toolUse: { id: p.call_id || p.id, name: p.name || 'shell', input } });
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      out.push({ role: 'user', ts: j.timestamp, toolResult: { id: p.call_id, content: textOf(p.output) || String(p.output || '') } });
    } else if (p.type === 'reasoning') {
      const text = textOf(p.summary) || textOf(p.content);
      if (text) out.push({ role: 'assistant', thinking: text, ts: j.timestamp });
    }
  }
  return { entries: out.length ? out : fallback, sessionId, cwd };
}

function parseCopilot(lines) {
  const out = [];
  let sessionId = '', cwd = '';
  const starts = new Map();   // toolCallId -> {name, input}
  for (const j of lines) {
    if (!j || typeof j !== 'object') continue;
    const d = j.data && typeof j.data === 'object' ? j.data : j;
    const ts = j.timestamp || d.timestamp;
    const type = String(j.type || '');
    if (type === 'session.start' || type === 'session_start') {
      sessionId = String(d.sessionId || d.session_id || sessionId);
      cwd = String((d.context && d.context.cwd) || d.cwd || cwd);
    } else if (type === 'user.message' || type === 'user_message') {
      const text = textOf(d.content !== undefined ? d.content : d.text);
      if (text) out.push({ role: 'user', text, ts });
    } else if (type === 'assistant.message' || type === 'assistant_message') {
      const text = textOf(d.content !== undefined ? d.content : d.text);
      if (text) out.push({ role: 'assistant', text, ts, model: d.model });
      for (const t of Array.isArray(d.toolRequests) ? d.toolRequests : []) {
        out.push({ role: 'assistant', ts, toolUse: { id: t.toolCallId || t.id, name: t.name || t.toolName, input: inputOf(t.arguments) } });
      }
    } else if (type === 'tool.execution_start' || type === 'tool_execution_start') {
      starts.set(String(d.toolCallId || d.id || ''), { name: d.toolName || d.name, input: inputOf(d.arguments) });
    } else if (type === 'tool.execution_complete' || type === 'tool_execution_complete') {
      const id = String(d.toolCallId || d.id || '');
      const was = starts.get(id) || {};
      const result = d.result && typeof d.result === 'object' ? d.result : {};
      out.push({ role: 'assistant', ts, toolUse: { id, name: was.name || d.toolName || d.name, input: was.input || inputOf(d.arguments) } });
      out.push({
        role: 'user', ts,
        toolResult: { id, content: textOf(result.content) || String(result.content || d.output || d.error || ''), isError: d.success === false || !!d.error },
      });
    }
  }
  return { entries: out, sessionId, cwd };
}

function geminiMessage(m) {
  if (!m || typeof m !== 'object') return [];
  const out = [];
  const ts = m.timestamp || m.ts;
  const type = String(m.type || m.role || '');
  const text = textOf(m.content !== undefined ? m.content : m.parts);
  if (type === 'user') { if (text) out.push({ role: 'user', text, ts, uuid: m.id }); }
  else if (type === 'gemini' || type === 'model' || type === 'assistant') {
    if (text) out.push({ role: 'assistant', text, ts, uuid: m.id, model: m.model });
    const thoughts = Array.isArray(m.thoughts) ? m.thoughts.map((t) => (t && (t.description || t.text)) || '').filter(Boolean).join('\n') : '';
    if (thoughts) out.push({ role: 'assistant', thinking: thoughts, ts });
  } else if (type === 'error' || type === 'info') {
    if (text) out.push({ role: 'system', text, ts });
  }
  for (const t of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id || '');
    out.push({ role: 'assistant', ts, toolUse: { id, name: t.name, input: inputOf(t.args) } });
    const result = t.resultDisplay !== undefined ? t.resultDisplay : t.result;
    if (result !== undefined || t.status) {
      out.push({
        role: 'user', ts,
        toolResult: { id, content: typeof result === 'string' ? result : textOf(result) || JSON.stringify(result || ''), isError: !!(t.status && t.status !== 'success') },
      });
    }
  }
  return out;
}
function parseGemini(text, lines) {
  // Gemini's chat file is one JSON object; checkpoints may be JSONL.
  try {
    const j = JSON.parse(text);
    if (j && Array.isArray(j.messages)) {
      return { entries: j.messages.flatMap(geminiMessage), sessionId: String(j.sessionId || ''), cwd: '' };
    }
    if (Array.isArray(j)) return { entries: j.flatMap(geminiMessage), sessionId: '', cwd: '' };
  } catch (e) {}
  const out = [];
  for (const j of lines) out.push(...geminiMessage(j));
  return { entries: out, sessionId: '', cwd: '' };
}

// text -> {entries, sessionId, cwd}. Provider names the parser; an unknown
// or mismatched shape still gets the other parsers tried before giving up
// (a terminal session's file is whatever that CLI wrote, and the payload
// only names the provider).
function parseProviderTranscript(text, provider) {
  const raw = String(text || '');
  const lines = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { lines.push(JSON.parse(line)); } catch (e) { /* a torn last line is normal mid-turn */ }
  }
  const claude = [];
  for (const j of lines) { const e = claudeLine(j); if (e) claude.push(...e); }
  if (claude.length) return { entries: claude, sessionId: '', cwd: '' };
  const order = provider === 'copilot' ? ['copilot', 'codex', 'gemini']
    : provider === 'gemini' ? ['gemini', 'codex', 'copilot']
    : ['codex', 'copilot', 'gemini'];
  for (const which of order) {
    const r = which === 'codex' ? parseCodex(lines) : which === 'copilot' ? parseCopilot(lines) : parseGemini(raw, lines);
    if (r.entries.length) return r;
  }
  return { entries: [], sessionId: '', cwd: '' };
}

// ---- the copies on disk ----
const transcriptsDir = (stateDir) => path.join(stateDir, 'transcripts');
function writeAtomic600(dest, content) {
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = dest + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.renameSync(tmp, dest);
    try { fs.chmodSync(dest, 0o600); } catch (e) {}
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (x) {}
    throw e;
  }
}
// Oldest copies out first; the copy just written is never the one removed.
// Only this folder's own .jsonl/.meta.json/tmp files are touched.
function cleanupTranscripts(stateDir, keepFile = '', o = {}) {
  const dir = transcriptsDir(stateDir);
  const maxFiles = o.maxFiles || MAX_FILES, maxBytes = o.maxBytes || MAX_BYTES, maxAge = o.maxAgeMs || MAX_AGE_MS;
  const now = o.now || Date.now();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return { removed: [] }; }
  const files = [];
  for (const n of names) {
    const f = path.join(dir, n);
    let st; try { st = fs.lstatSync(f); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (n.endsWith('.tmp')) { if (now - st.mtimeMs > 60 * 60 * 1000) { try { fs.rmSync(f, { force: true }); } catch (e) {} } continue; }
    if (n.endsWith('.jsonl')) files.push({ f, size: st.size, mtimeMs: st.mtimeMs });
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);   // newest first
  const removed = [];
  let total = 0;
  files.forEach((x, i) => {
    total += x.size;
    const tooOld = now - x.mtimeMs > maxAge;
    if (x.f !== keepFile && (tooOld || i >= maxFiles || total > maxBytes)) {
      try { fs.rmSync(x.f, { force: true }); fs.rmSync(x.f + '.meta.json', { force: true }); removed.push(x.f); total -= x.size; } catch (e) {}
    }
  });
  // orphan metas (their copy already gone)
  for (const n of names) {
    if (n.endsWith('.jsonl.meta.json') && !fs.existsSync(path.join(dir, n.slice(0, -'.meta.json'.length)))) {
      try { fs.rmSync(path.join(dir, n), { force: true }); } catch (e) {}
    }
  }
  return { removed };
}

const safeSeg = (v) => String(v || 'x').replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.{2,}/g, '-').slice(0, 40) || 'x';
const boardTranscriptPath = (stateDir, provider, sessionId) =>
  path.join(transcriptsDir(stateDir), 'board-' + safeSeg(provider) + '-' + sha1(String(sessionId || '')).slice(0, 12) + '.jsonl');

// The board's copy for one conversation, rewritten as its log grows.
// Unchanged content is not rewritten (a meta sidecar holds the hash).
// -> the path, or '' when it could not be written (never throws).
function writeBoardTranscript(o) {
  try {
    const dest = boardTranscriptPath(o.stateDir, o.provider, o.sessionId);
    const content = entriesToClaude(logToEntries(o.log),
      Object.assign({}, o, { sessionId: o.entrySessionId || o.sessionId }));
    const fp = sha1(content);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(dest + '.meta.json', 'utf8')); } catch (e) {}
    if (meta && meta.fp === fp && fs.existsSync(dest)) return dest;
    // Append-only fast path (#33): a growing conversation's new transcript
    // starts with the old bytes, so only the delta is written instead of
    // rewriting the whole file on every message. Same inode, no meta
    // rewrite (meta is advisory), no cleanup scan per message.
    let existing = null;
    try { existing = fs.readFileSync(dest, 'utf8'); } catch (e) {}
    if (existing !== null && content.length > existing.length && content.startsWith(existing)) {
      fs.appendFileSync(dest, content.slice(existing.length));
      return dest;
    }
    if (existing === content) return dest;
    writeAtomic600(dest, content);
    writeAtomic600(dest + '.meta.json', JSON.stringify({ fp, at: new Date().toISOString() }) + '\n');
    cleanupTranscripts(o.stateDir, dest);
    return dest;
  } catch (e) { return ''; }
}

// A terminal session's provider transcript -> Claude-shaped copy. Cached by
// the source's size+mtime: hooks fire per tool call, and re-parsing a
// growing file every time is only needed when it actually grew.
// -> {path, cached} or null (unreadable / nothing recognised: the caller
// keeps the original path and records why).
function translateFile(o) {
  const src = String(o.srcPath || '');
  if (!src) return null;
  let st;
  try { st = fs.statSync(src); } catch (e) { return null; }
  if (!st.isFile()) return null;
  const dest = path.join(transcriptsDir(o.stateDir),
    safeSeg(o.provider) + '-' + sha1(path.resolve(src)).slice(0, 12) + '.jsonl');
  // Parser version + inode in the fingerprint: a board upgrade that
  // changes translation, or a same-size/same-mtime replacement file,
  // must not be served the old cached copy forever.
  const fp = 'v2:' + st.size + ':' + Math.round(st.mtimeMs) + ':' + (st.ino || 0);
  try {
    const meta = JSON.parse(fs.readFileSync(dest + '.meta.json', 'utf8'));
    if (meta && meta.fp === fp && meta.src === path.resolve(src) && fs.existsSync(dest)) return { path: dest, cached: true };
  } catch (e) {}
  let text;
  try {
    if (st.size <= MAX_READ) text = fs.readFileSync(src, 'utf8');
    else {
      const fd = fs.openSync(src, 'r');
      try {
        const buf = Buffer.alloc(MAX_READ);
        const n = fs.readSync(fd, buf, 0, MAX_READ, st.size - MAX_READ);
        text = buf.toString('utf8', 0, n);
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);   // the first line is torn
      } finally { fs.closeSync(fd); }
    }
  } catch (e) { return null; }
  const parsed = parseProviderTranscript(text, o.provider);
  if (!parsed.entries.length) return null;
  const content = entriesToClaude(parsed.entries, {
    sessionId: o.sessionId || parsed.sessionId, cwd: o.cwd || parsed.cwd,
    provider: o.provider, toolMap: o.toolMap, claudeTools: o.claudeTools,
  });
  if (!content) return null;
  try {
    writeAtomic600(dest, content);
    writeAtomic600(dest + '.meta.json', JSON.stringify({ fp, src: path.resolve(src), at: new Date().toISOString() }) + '\n');
  } catch (e) { return null; }
  cleanupTranscripts(o.stateDir, dest);
  return { path: dest, cached: false };
}

module.exports = {
  MAX_FILES, MAX_BYTES, MAX_AGE_MS,
  entriesToClaude, logToEntries, parseProviderTranscript, toolName,
  transcriptsDir, boardTranscriptPath, writeBoardTranscript, translateFile, cleanupTranscripts,
};
