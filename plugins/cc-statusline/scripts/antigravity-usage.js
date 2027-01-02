#!/usr/bin/env node
// What Google Antigravity's CLI (agy) used on this computer, every conversation of it (asked 2026-12-28: only the board's own
// turns were counted): out of its own conversation databases (the home folder, .gemini/antigravity-cli/conversations/<id>.db,
// SQLite, one a conversation; $ANTIGRAVITY_CLI_HOME - ours, agy knows none - puts another folder for the home folder, for the
// tests), a public file a month:
//   ~/.claude/usage-data/antigravity/<yyyy-mm>.json   {v:1, at, month, turns, noTokens, tokens, in, cached, out, reason, runs,
//                                                      sessions: [[id, project folder, '', tokens, turns, last(ms), noTokens], ...]}
//   month: local time, by when each model call was made. tokens: in + out (cached - what was read from the cache - is part of
//   in, reason - its thinking - part of out). turns: messages sent (every one: whether one was a command cannot be told
//   without reading what it says, and that is not read); noTokens: those no model call with a count came for.
//   A subconversation's tokens are its conversation's (the topmost one), and what was sent to it is no turn.
// One cleared away (`agy conversations clean`; whether agy does that by itself was not measured) keeps what was counted of it.
// No conversation text, no price in money (Antigravity reports none).
//   node antigravity-usage.js --refresh   brings it up to date and prints one line {ok, at, files, read, failed?, error?}
//
// Measured 2026-12-28 on agy 1.6.4, Windows (macOS and Linux: the same path by `agy acp --help`'s defaults --gemini-dir .gemini
// and --app-data-dir antigravity-cli, NOT run there). The blobs are protobuf with no public schema: they are walked by their
// wire format alone, and a field is named here by its numbers (9.2 = field 2 of the message in field 9).
//   <id>.db   (<id> is trajectory_meta.cascade_id too, in all 26)  steps(idx, step_type, status, has_subtrajectory, metadata BLOB, ..., step_payload BLOB, step_format),
//             gen_metadata(idx, data BLOB, size), trajectory_meta(trajectory_id, cascade_id, trajectory_type, source) - all
//             26 here type 4 / source 17 (started over ACP or headless; none from the terminal's own screen was there to measure)
//   steps.step_type 14   a message sent. metadata 1.1 = when (Unix seconds), 1.2 = nanoseconds
//   steps.step_type 15   a model call. metadata 1.1/1.2 = when; 9 = its usage: 9.2 input tokens (without what was read from
//             the cache), 9.3 output tokens (thinking in it), 9.5 tokens read from the cache (not there when none),
//             9.9 the text part of the output, 9.10 its thinking part (9.9 + 9.10 = 9.3); 9.1 and 9.6 are small fixed
//             numbers of unknown use, not read. Of the 4 step types seen (14, 15, 101, 132) only 15 has a 9.
//   gen_metadata.data    one a model call, no time in it: 1.4 = the same usage message (1.17.2 a copy of it),
//             1.19 = the model's name behind (gemini-4-helium), 3.28 in some = the model chosen (gemini-helium-high)
//   conversation_summaries.db   conversation_summaries(conversation_id, workspace_uris TEXT - a JSON list of file:/// addresses,
//             one in each here -, parent_conversation_id - empty in all 30, the four branched ones among them (a branch is NOT listed as
//             coming from the other): NO subconversation was there to measure, ...)
//   a step's metadata 20.4 = the id of the conversation that MADE the step (20.1 its trajectory_id). A conversation branched
//             off another (ACP session/fork - session-board's 編輯重送) starts as a copy of the other's steps up to the branch,
//             byte for byte, each still naming the other; gen_metadata is copied with them (a row's 1.20, a list of ids in
//             its .2: the conversations the call was made in, the one it was copied into NOT among them). Measured
//             2026-12-28 on four real ones, one branched off the next: 6 messages and 150 531 tokens by agy's own count
//             were 10 and 249 709 counted a file at a time. So a step, and a gen_metadata row, that names other conversations
//             and not this one (nor one this one came from, a subconversation's - not measured, left as it was) is the
//             other's: counted in the other's own database, passed over here. All 54 steps of types 14 and 15 in the 30
//             conversations here have a 20.4 (46 their own, 8 copied); one with none counts as the file's own.
//             (The other gone from agy's list before it was ever read: what was copied of it is counted nowhere.)
// A turn's total as agy itself reports it over ACP = input + read from the cache + output, of every model call of the turn.
// One conversation of three turns, reported 24 535, 49 759 and 25 144; its four model calls in the database (input, output,
// read from the cache): (24474, 61, -), (2642, 90, 22114), (2177, 29, 22707), (2288, 21, 22835):
//   24474 + 61 = 24 535;  the second turn ran a tool, two calls: 24 846 + 24 913 = 49 759;  2288 + 22835 + 21 = 25 144.
// So in = 9.2 + 9.5 here, as Gemini's in has its cached in it. Over all 26 conversations (21 model calls) the steps and
// gen_metadata came to the same: 300 581 input, 234 576 read from the cache, 5 458 output.
//
// agy may be writing (the databases are in WAL mode). One is never opened where it is: that leaves a -shm and a -wal beside
// it (measured: a read-only connection does too). It and its -wal are copied to a folder of ours in the temporary folder, read
// there and the copy removed; nothing under .gemini is written, changed or deleted. Whether a log changed is told by the size
// and time of both files (measured on Windows: both are seen while another process has the file open and writes to it).
// node:sqlite: Node 22.13 and later (22.5 to 22.12 only with --experimental-sqlite); without it nothing is read and it says so.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { ymOf, collect, main, dirOf, addCall, split } = require('./lib-tool-usage');
const FIELDS = ['in', 'cached', 'out', 'reason'], TMP = 'cc-agy-db-', TMP_STALE_MS = 3600000, CALL_MAX = 1e9;
const NO_SQLITE = '讀 Antigravity 的對話紀錄要 Node 22.13 以上（22.5 到 22.12 要加 --experimental-sqlite），這裡是 ' + process.version;
const homeOf = () => path.join(path.resolve(os.homedir(), process.env.ANTIGRAVITY_CLI_HOME || ''), '.gemini', 'antigravity-cli');

// Node's own SQLite, or null where there is none. (It warns that it is experimental as it is loaded: that one warning is kept
// off the screen, the line printed is all this says.)
let SQLITE;
function sqlite() {
  if (SQLITE !== undefined) return SQLITE;
  const warn = process.emitWarning;
  process.emitWarning = function (w, ...a) { const type = typeof a[0] === 'string' ? a[0] : (a[0] && a[0].type) || (w && w.name); if (type === 'ExperimentalWarning' && /sqlite/i.test(String((w && w.message) || w))) return; return warn.call(process, w, ...a); };
  try { SQLITE = require('node:sqlite').DatabaseSync || null; } catch (e) { SQLITE = null; } finally { process.emitWarning = warn; }
  return SQLITE;
}

// A database and its -wal as they are now: [size, mtime, the -wal's size, its mtime]
const stateOf = (file) => { const a = fs.statSync(file); let b = null; try { b = fs.statSync(file + '-wal'); } catch (e) {} return [a.size, a.mtimeMs, b ? b.size : 0, b ? b.mtimeMs : 0]; };
// (what is new may be in the -wal alone, the database itself as it was: both tell whether it changed)
const statOf = (file) => { const s = stateOf(file); return { size: s[0] + s[2], mtimeMs: Math.max(s[1], s[3]) }; };

// fn(a copy of this database, opened). The copy is taken again when the database changed while it was copied, three times at
// most; it is removed whatever happens.
function withCopy(file, fn) {
  const Database = sqlite(); if (!Database) throw new Error(NO_SQLITE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), TMP)), to = path.join(dir, 'c.db');
  try {
    for (let n = 0; ; n++) {
      const was = stateOf(file);
      fs.copyFileSync(file, to);
      try { fs.copyFileSync(file + '-wal', to + '-wal'); } catch (e) { if (e.code !== 'ENOENT') throw e; fs.rmSync(to + '-wal', { force: true }); }
      if (JSON.stringify(stateOf(file)) === JSON.stringify(was)) break;
      if (n >= 2) throw new Error('changing');
    }
    const db = new Database(to, { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  } finally { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) {} }   // (one that could not be removed: sweep(), the next time)
}
// copies a run that was killed left behind
function sweep() {
  let names = []; try { names = fs.readdirSync(os.tmpdir()); } catch (e) {}
  for (const n of names) if (n.startsWith(TMP)) { const p = path.join(os.tmpdir(), n); try { if (Date.now() - fs.statSync(p).mtimeMs > TMP_STALE_MS) fs.rmSync(p, { recursive: true, force: true }); } catch (e) {} }
}

// One protobuf message by its wire format alone -> Map(field number -> [[wire type, value], ...]). A length-delimited value
// stays bytes (a message, a text, packed numbers: only what is asked for is opened), a fixed one is passed over.
// What does not fit throws.
function fieldsOf(b) {
  const out = new Map(); let i = 0;
  const varint = () => { let v = 0, m = 1; for (let n = 0; n < 10; n++) { if (i >= b.length) throw new Error('shape'); const c = b[i++]; v += (c & 127) * m; m *= 128; if (c < 128) return v; } throw new Error('shape'); };
  while (i < b.length) {
    const key = varint(), field = Math.floor(key / 8), wire = key % 8; let v = null;
    if (field < 1) throw new Error('shape');
    if (wire === 0) v = varint(); else if (wire === 2) { const n = varint(); v = b.subarray(i, i + n); i += n; } else if (wire === 1) i += 8; else if (wire === 5) i += 4; else throw new Error('shape');
    if (i > b.length) throw new Error('shape');
    if (!out.has(field)) out.set(field, []); out.get(field).push([wire, v]);
  }
  return out;
}
// the one value of a field, of that wire type: undefined when the field is not there, anything else throws
const only = (m, field, wire) => { const l = m.get(field); if (!l) return undefined; if (l.length !== 1 || l[0][0] !== wire) throw new Error('shape'); return l[0][1]; };
const partOf = (m, field) => { const b = only(m, field, 2); return b === undefined ? null : fieldsOf(b); };
const countOf = (m, field, max) => { const v = only(m, field, 0); if (v === undefined) return 0; if (!Number.isSafeInteger(v) || v >= max) throw new Error('shape'); return v; };
const blobOf = (x) => { if (!(x instanceof Uint8Array)) throw new Error('shape'); return fieldsOf(x); };
// when a step was (ms), out of its metadata
const whenOf = (m) => { const t = partOf(m, 1), secs = t ? countOf(t, 1, 4102444800) : 0; if (!(secs >= 1e9)) throw new Error('shape'); return secs * 1000 + Math.floor(countOf(t, 2, 1e9) / 1e6); };
// One model call's usage message -> what it adds to each figure. One with no input at all, or more thinking than output, is
// not the message measured: thrown, not guessed at.
function usageOf(u) {
  const fresh = countOf(u, 2, CALL_MAX), cached = countOf(u, 5, CALL_MAX), out = countOf(u, 3, CALL_MAX), reason = countOf(u, 10, CALL_MAX);
  if (!(fresh + cached > 0) || reason > out) throw new Error('shape');
  return { in: fresh + cached, cached, out, reason };
}

// The folder each conversation was in and the one it came from, out of agy's list of them: Map(id -> {dir, parent}).
// Read once while that list stays as it is; one that cannot be read gives no folder names, the figures do not hang on it.
const folderOf = (uris) => {
  let l; try { l = JSON.parse(uris); } catch (e) { return ''; }
  let p = (Array.isArray(l) && typeof l[0] === 'string' ? l[0] : '').replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, '').replace(/[\\/]+$/, '');
  try { p = decodeURIComponent(p); } catch (e) {}
  return path.win32.basename(p).slice(0, 120);
};
let LIST = { key: '', by: new Map() };
function listOf(home) {
  const file = path.join(home, 'conversation_summaries.db'); let key;
  try { key = file + '|' + stateOf(file).join(); } catch (e) { return new Map(); }
  if (LIST.key === key) return LIST.by;
  const by = new Map();
  try { withCopy(file, (db) => { for (const r of db.prepare('SELECT conversation_id AS id, workspace_uris AS at, parent_conversation_id AS parent FROM conversation_summaries').all()) by.set(String(r.id), { dir: folderOf(r.at), parent: typeof r.parent === 'string' ? r.parent : '' }); }); } catch (e) { by.clear(); }
  LIST = { key, by }; return by;
}

// The conversation a file is, the topmost one it came from, and both with all between (its kin: a step naming one of them is
// counted in this file, as before)
function kinOf(file) {
  const own = path.basename(file).replace(/\.db$/i, ''), list = listOf(path.dirname(path.dirname(file))), kin = new Set([own]);
  let id = own; for (let n = 0; n < 16; n++) { const p = (list.get(id) || {}).parent; if (!p || p === own) break; id = p; kin.add(id); }
  return { own, id, kin, list };
}
// the texts in field `inner` of every message in field `outer` (those that are messages and texts; anything else is passed over)
function namesIn(m, outer, inner) {
  const out = [];
  for (const [wire, v] of m.get(outer) || []) {
    if (wire !== 2) continue;
    let p; try { p = fieldsOf(v); } catch (e) { continue; }
    for (const [w, x] of p.get(inner) || []) if (w === 2 && x.length && x.length <= 128) out.push(Buffer.from(x).toString('latin1'));
  }
  return out;
}
// Is what names these conversations another conversation's - copied in by a branch? (naming none: this file's own)
const copied = (names, kin) => names.length > 0 && !names.some((x) => kin.has(x));
// Which model each call ran on: gen_metadata has the name (1.19), the steps have the time; both have the call's own figures, and
// by those the two are put together (measured 2027-01-02: 31 calls in 30 conversations, as many rows in one as in the other).
// -> (a call's figures) -> the name, '' when it cannot be told. (Names only: a table that cannot be read takes no figure with it.)
function modelsOf(db, kin) {
  const by = new Map(), key = (u) => [u.in, u.cached, u.out, u.reason].join();
  try {
    for (const r of db.prepare('SELECT data FROM gen_metadata ORDER BY idx').all()) {
      const call = partOf(blobOf(r.data), 1), u = call && partOf(call, 4), name = call && only(call, 19, 2);
      if (!u || !name || copied(namesIn(call, 20, 2), kin)) continue;
      const k = key(usageOf(u)); if (!by.has(k)) by.set(k, []); by.get(k).push(Buffer.from(name).toString('utf8').slice(0, 80));
    }
  } catch (e) {}
  return (u) => (by.get(key(u)) || []).shift() || '';
}
// One conversation's database -> {id, dir, src, last, months: {ym: {turns, noTokens, in, cached, out, reason, last}}}.
// A table that is not there, a step that cannot be read as measured: thrown (collect() counts it failed and reads it again
// the next time), no figure is made of half of it. None yet said in it: no months.
function readRun(file) {
  const { own, id, kin, list } = kinOf(file);
  const sub = id !== own, months = {}; let last = 0, open = 0;
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = { turns: 0, noTokens: 0, in: 0, cached: 0, out: 0, reason: 0, last: 0 }); m.last = Math.max(m.last, ts); last = Math.max(last, ts); return m; };
  const stat = {};
  withCopy(file, (db) => {
    const modelOf = modelsOf(db, kin);
    for (const r of db.prepare('SELECT step_type AS type, metadata FROM steps WHERE step_type IN (14, 15) ORDER BY idx').all()) {
      const m = blobOf(r.metadata);
      if (copied(namesIn(m, 20, 4), kin)) continue;   // (a branch's copy of the conversation it was cut from: that one's)
      const ts = whenOf(m);
      if (r.type === 14) { if (!sub) { if (open) month(open).noTokens++; open = ts; month(ts).turns++; } continue; }
      const u = partOf(m, 9); if (!u) continue;   // (a call with no count: the message before it stays without one)
      const x = usageOf(u), t = month(ts); open = 0;
      for (const k of FIELDS) t[k] += x[k];
      addCall(t, ts, modelOf(x), sub ? '?' : '', Object.assign({ out: x.out }, split(x.in, x.cached, 0))); if (!sub) stat.context = x.in;
    }
  });
  if (open) month(open).noTokens++;
  return { id, dir: (list.get(own) || {}).dir || (list.get(id) || {}).dir || '', src: '', last, months, stat };
}

const TOOL = { name: 'antigravity', v: 2, fields: FIELDS, read: readRun, stat: statOf, isSub: (key, r) => r.id !== key,
  files: (home = homeOf()) => { const at = path.join(home, 'conversations'); let names = []; try { names = fs.readdirSync(at); } catch (e) {} return names.filter((n) => /\.db$/i.test(n)).map((n) => [n.slice(0, -3), path.join(at, n)]); },
  // The other way to the same figure (tool-check.js): what agy wrote down of each model call in gen_metadata, added up here on
  // its own, not by what reads the steps
  // (a row a branch copied in is told by the row itself - the conversations it names - not by the steps)
  recountFile: (file) => withCopy(file, (db) => {
    const { kin } = kinOf(file);
    const sum = { in: 0, cached: 0, out: 0, reason: 0 }, n = (u, f) => { const l = u.get(f); return l && l.length === 1 && l[0][0] === 0 && l[0][1] < CALL_MAX ? l[0][1] : 0; };
    for (const r of db.prepare('SELECT data FROM gen_metadata ORDER BY idx').all()) {
      const call = partOf(blobOf(r.data), 1), u = call && partOf(call, 4); if (!u) continue;
      if (copied(namesIn(call, 20, 2), kin)) continue;
      sum.in += n(u, 2) + n(u, 5); sum.cached += n(u, 5); sum.out += n(u, 3); sum.reason += n(u, 10);
    }
    return { last: 0, sum };
  }) };
// (this Node cannot read them, and there are some: said, and what was counted before stays as it is)
const refresh = (o) => { if (!sqlite() && TOOL.files().length) return { ok: false, error: NO_SQLITE }; sweep(); return collect(TOOL, o); };

if (require.main === module) main('antigravity-usage.js', refresh, '--refresh');   // (the word has to be in this file: session-board 0.96.0 to 0.97.1 knows by it that this can be asked)
module.exports = { refresh, readRun, TOOL, DIR: dirOf('antigravity') };
