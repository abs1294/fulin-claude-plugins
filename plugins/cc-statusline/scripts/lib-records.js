// The usage records: one line for every API message on this machine, counted
// once, priced, kept for good. THE place token usage is collected from the
// transcripts; everything that adds figures up (our own all-usage-refresh.js,
// session-board's monthly page, harness's health check) reads these and never
// the transcripts (docs/data-boundary.md).
//
// Public, under ~/.claude/usage-data/records/ :
//   meta.json                  { v: 1, at, prices, modelIds, projects, months, records }
//       at        ms, when every transcript was last looked at (a conversation a hook named is in sooner)
//       prices    { key: { in, out, cw, cw1h, cr, exact } } USD per million tokens
//       modelIds  { model id as written by Claude Code: key }
//       projects  { project folder name: { path } } the real folder, when it could be told
//       months    ["2026-11", ...] the folders there are
//       unread    how many transcripts and folders could not be read the last time every one was looked at
//   <yyyy-mm>/<project>.jsonl  one record a line; the month is that of ts in UTC, the
//                              project is the folder name under ~/.claude/projects
//       id      message id; <message id>#1 ...: an attempt before it, by a model that declined part way (lib-price.js callsOf)
//       ts      ms
//       sid     session id
//       agent   '' the conversation itself, else the subagent's id
//       role    the subagent's role; for a conversation the role it was started as
//       team    1: a team member
//       file    transcript, relative to the project folder (left out: <sid>.jsonl)
//       line    its line there, from 1
//       model   id as written by Claude Code;  key: its price-table key ('' not a Claude model)
//       in out cw5 cw1 rd think   tokens: input, output, 5-minute and 1-hour cache write, cache read, thinking (part of out)
//       cost    USD at list price
//       flag    'approx' priced at a stand-in rate, 'unpriced' no price (cost 0); left out: exact
//       entry   Claude Code's entrypoint (cli, sdk-cli ...), when written
//       acct    which account produced it: acctKey() of that account's profile folder (CLAUDE_CONFIG_DIR, or
//               ~/.claude for the default account, so every account has a value to match against); the path
//               itself is never written. Stamped when a hook named the conversation (now, or before: accts.json), because only then
//               does this process's environment say which account ran it; left out = not known (collected by
//               a full scan, or before 2026-12-10), which is not the same as the default account
//       a number that is 0 and a text that is '' are left out
//   No conversation text. Fields are added, never changed. Lines are in the order they were collected.
// Our own (may change): .own/ -- how far each transcript was read (files.json), which messages are
// in (ids.txt), the prices the records were priced at (priced.json), raised.json (since when the greatest
// figures are kept: without it everything is read once more and the records before are put right), and dirty, there from the first
// record written until all of it is noted: a run that ended in between is mended by the next one.
//
// A transcript is read from where the last reading stopped. A message stands in it
// several times (once per content block), again in the parent when a subagent
// produced it, again in every copy of the conversation: one record, with the greatest
// of each figure (lib-price.js usageMax: the first can be written while the reply is
// still coming, the last can be zeros). Whose it is: the first one collected. Subagents before conversations, older files before younger ones; and what a
// copy says was another conversation's request is left to that one while it is there.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const priceLib = require('./lib-price');

const CLAUDE = path.join(os.homedir(), '.claude');
const ROOT = path.join(CLAUDE, 'projects');
const DIR = path.join(CLAUDE, 'usage-data', 'records');
const OWN = path.join(DIR, '.own');
const COMPACTS = path.join(OWN, 'compacts.json');   // how far each conversation was read for its compactions (lib-compacts.js)
const COMPACTS_V = 3;   // 2: a line is a message or a boundary by its parsed type only (1 told a boundary by the words in it); 3: autos
const COMPACT_AGE_MS = 30 * 86400000;   // conversations changed this recently have their compaction count published (the state files go after 30 days untouched)
const FILES = path.join(OWN, 'files.json'), IDS = path.join(OWN, 'ids.txt'), PRICED = path.join(OWN, 'priced.json'), DIRTY = path.join(OWN, 'dirty'), RAISED = path.join(OWN, 'raised.json'), LOCK = path.join(OWN, 'lock'), ACCTS = path.join(OWN, 'accts.json'), META = path.join(DIR, 'meta.json');
const LOCK_STALE_MS = 10 * 60000, LOCK_TOUCH_MS = 30000;   // a run that is at work says so this often
const FULL_EVERY_MS = 10 * 60000;   // every transcript is looked at this often; the one a hook names at once
const FLUSH = 20000;                // records held before they are written
const num = priceLib.num;
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch (e) { return null; } };
const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) {} };
// Whole or not at all. On Windows a file someone is reading cannot be replaced: tried again for a moment.
const writeWhole = (f, text) => {
  const tmp = f + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, text);
    for (let n = 0; ; n++) { try { fs.renameSync(tmp, f); return; } catch (e) { if (n >= 20 || !/^(EPERM|EBUSY|EACCES)$/.test(e.code)) throw e; sleep(50); } }
  } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
};
const hash = (id) => crypto.createHash('md5').update(id).digest('base64').slice(0, 12);
// Which account a record belongs to, as a value a reader can compute for a profile it knows without the
// records carrying anyone's folder paths (2026-12-10): the first 12 base64 chars of the md5 of the profile
// folder's absolute path. The board computes the same for each account in its queue to match records to it.
const acctKey = (dir) => hash(path.resolve(String(dir)));
// What tells a message from another: its id; one written without an id, by all that is known of it.
const keyOf = (r) => hash(r.id || [r.ts, r.model || '', r.in || 0, r.out || 0, r.cw5 || 0, r.cw1 || 0, r.rd || 0].join('|'));
const safeName = (p) => (p.length > 180 ? p.slice(0, 170) + '-' + crypto.createHash('md5').update(p).digest('hex').slice(0, 8) : p);
const monthOf = (ts) => new Date(ts).toISOString().slice(0, 7);

// Every transcript there is: [{p, rel: [project, ...], size, mtime, birth}]
function transcripts() {
  const out = []; out.partial = 0;
  (function walk(d, rel) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') out.partial++; return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, rel.concat(e.name));
      else if (e.name.endsWith('.jsonl')) { const t = one(p, rel.concat(e.name)); if (t) out.push(t); else if (fs.existsSync(p)) out.partial++; }
    }
  })(ROOT, []);
  return out;
}
function one(p, rel) {
  try { const st = fs.statSync(p); return st.isFile() ? { p, rel, size: st.size, mtime: st.mtimeMs, birth: st.birthtimeMs } : null; } catch (e) { return null; }
}
// One conversation's: its transcript and everything beside it.
function ofSession(transcript) {
  let rel = path.relative(ROOT, transcript).split(path.sep);
  if (rel.length === 2 && (process.platform === 'win32' || process.platform === 'darwin')) {   // a hook may spell the names otherwise than the disk does
    const as = (d, n) => { try { const es = fs.readdirSync(d); return es.includes(n) ? n : es.find((x) => x.toLowerCase() === n.toLowerCase()) || n; } catch (e) { return n; } };
    const pr = as(ROOT, rel[0]); rel = [pr, as(path.join(ROOT, pr), rel[1])]; transcript = path.join(ROOT, ...rel);
  }
  // Another account's profile (CLAUDE_CONFIG_DIR) has its projects folder linked to this one: the hook spells the transcript
  // through that link, and it was taken for a file that is not ours - no record of that account was ever stamped (2026-12-24)
  if (rel[0] === '..' || path.isAbsolute(rel.join(path.sep))) {
    try { const real = path.relative(fs.realpathSync.native(ROOT), fs.realpathSync.native(transcript)); rel = real.split(path.sep); transcript = path.join(ROOT, real); } catch (e) {}
  }
  if (rel[0] === '..' || path.isAbsolute(rel.join(path.sep)) || !rel[rel.length - 1].endsWith('.jsonl')) return [];
  const out = []; const main = one(transcript, rel); if (main) out.push(main);
  (function walk(d, r) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, r.concat(e.name));
      else if (e.name.endsWith('.jsonl')) { const t = one(p, r.concat(e.name)); if (t) out.push(t); }
    }
  })(transcript.replace(/\.jsonl$/, ''), rel.slice(0, -1).concat(path.basename(transcript, '.jsonl')));
  return out;
}

// Whose record a transcript is: <project>/<sid>.jsonl a conversation, deeper ones a subagent's
// (the role is beside it, in <name>.meta.json; a team member's own name is in agentType and its role in customAgentType).
function whose(t) {
  const [project, ...rest] = t.rel;
  if (!rest.length) return { project: '（專案目錄外）', folder: '', sid: project.replace(/\.jsonl$/, ''), agent: '', role: '', team: 0, file: project };
  const sid = rest[0].replace(/\.jsonl$/, ''), sub = rest.length > 1;
  const w = { project: safeName(project), folder: project, sid, agent: sub ? path.basename(rest[rest.length - 1], '.jsonl') : '', role: '', team: 0, file: rest.join('/') };
  if (sub) { const j = readJson(t.p.replace(/\.jsonl$/, '.meta.json')); w.role = j ? String(j.customAgentType || j.agentType || '?').slice(0, 80) : '?'; w.team = j && j.teamName ? 1 : 0; }
  return w;
}

const CHUNK = 1 << 20;
const USAGE = Buffer.from('"usage"'), AS = Buffer.from('"agentSetting"');
const MARK = 256;   // bytes before where the last reading stopped, kept as a hash: a file rewritten since is read again from the start
function markOf(fd, off) {
  const n = Math.min(MARK, off); if (!n) return '';
  const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, off - n);
  return crypto.createHash('md5').update(b).digest('base64').slice(0, 12);
}
// Reads what was added to t since st = {off, line, mark}, whole lines only; on(line object, number).
function readNew(t, st, on) {
  let fd; try { fd = fs.openSync(t.p, 'r'); } catch (e) { return false; }
  try { if (st.off > t.size || (st.off && st.mark !== markOf(fd, st.off))) { st.off = 0; st.line = 0; delete st.as; } } catch (e) { try { fs.closeSync(fd); } catch (_) {} return false; }
  const buf = Buffer.allocUnsafe(CHUNK);
  let carry = [], pos = st.off;
  try {
    while (pos < t.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, t.size - pos), pos);
      if (n <= 0) break;
      let from = 0;
      for (let i = buf.indexOf(10, 0); i >= 0 && i < n; i = buf.indexOf(10, from)) {
        const piece = buf.subarray(from, i), l = carry.length ? Buffer.concat([...carry, piece]) : piece;
        carry = []; from = i + 1; st.line++;
        st.off = pos + from;
        if (l.indexOf(USAGE) >= 0 || l.indexOf(AS) >= 0) { let j = null; try { j = JSON.parse(l.toString('utf8')); } catch (e) {} if (j && typeof j === 'object') on(j, st.line); }
        if (from >= n) break;
      }
      if (from < n) carry.push(Buffer.from(buf.subarray(from, n)));
      pos += n;
    }
    st.mark = markOf(fd, st.off);
  } catch (e) { return false; } finally { try { fs.closeSync(fd); } catch (e) {} }
  return true;
}

// The real folder of a project not known yet, from the head of one of its conversations.
function pathsOf(list, projects) {
  const tried = new Map();   // project -> how many of its conversations were looked into (its folder cannot always be told)
  for (const t of list) {
    if (t.rel.length !== 2) continue;
    const name = safeName(t.rel[0]);
    if (projects[name] || (tried.get(name) || 0) >= 3) continue;
    tried.set(name, (tried.get(name) || 0) + 1);
    let fd;
    try {
      fd = fs.openSync(t.p, 'r');
      const b = Buffer.alloc(65536), n = fs.readSync(fd, b, 0, b.length, 0);
      for (const m of b.toString('utf8', 0, n).matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) { let c = ''; try { c = JSON.parse(m[1]); } catch (e) {} if (c && c.replace(/[^a-zA-Z0-9]/g, '-') === t.rel[0]) { projects[name] = { path: c }; break; } }
    } catch (e) {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch (e) {} }
  }
}

// Every record file: [{month, project, p}]
function recordFiles(months) {
  const out = [];
  let ms; try { ms = fs.readdirSync(DIR).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort(); } catch (e) { return out; }
  for (const m of ms) {
    if (months && !months.includes(m)) continue;
    let fs2; try { fs2 = fs.readdirSync(path.join(DIR, m)); } catch (e) { continue; }
    for (const f of fs2) if (f.endsWith('.jsonl')) out.push({ month: m, project: f.slice(0, -6), p: path.join(DIR, m, f) });
  }
  return out;
}
// Reads one record file; a line that cannot be read (being written) is passed over.
function eachRecord(p, on) {
  let text; try { text = fs.readFileSync(p, 'utf8'); } catch (e) { return; }
  let from = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', from)) {
    const l = text.slice(from, i); from = i + 1;
    if (!l) continue;
    let r; try { r = JSON.parse(l); } catch (e) { continue; }
    if (r && typeof r === 'object') on(r);
  }
}

// After a run that did not finish: the part of a line at the end of a file goes, and which messages are in, how many,
// and which models, are read from the records. What cannot be read now is a reason to try again later, not to go on.
function repair(modelIds, mine) {
  const ids = new Set();
  let count = 0;
  for (const f of recordFiles()) {
    mine();
    const text = fs.readFileSync(f.p, 'utf8');
    if (text && !text.endsWith('\n')) writeWhole(f.p, text.slice(0, text.lastIndexOf('\n') + 1));
    eachRecord(f.p, (r) => { ids.add(keyOf(r)); count++; if (r.model && r.key) modelIds[r.model] = r.key; });
  }
  writeWhole(IDS, [...ids].join('\n') + (ids.size ? '\n' : ''));
  return { ids, count };
}

// Records of a model whose price changed are priced again. -> whether every file could be written
function reprice(changed, resolve, mine) {
  let ok = true;
  const set = new Set(changed);
  for (const f of recordFiles()) {
    mine();
    let text; try { text = fs.readFileSync(f.p, 'utf8'); } catch (e) { ok = false; continue; }
    if (!changed.some((k) => text.includes('"key":"' + k + '"'))) continue;
    const out = text.split('\n').map((l) => {
      if (!l) return l;
      let r; try { r = JSON.parse(l); } catch (e) { return l; }
      return set.has(r.key) ? JSON.stringify(priced(r, resolve(r.model))) : l;
    });
    mine();
    try { writeWhole(f.p, out.join('\n')); } catch (e) { ok = false; }
  }
  return ok;
}
function priced(r, res) {
  const pr = res.pr, n = (x) => x || 0;
  const cost = pr ? (n(r.in) * pr.in + n(r.out) * pr.out + n(r.cw5) * pr.cw + n(r.cw1) * pr.cw1h + n(r.rd) * pr.cr) / 1e6 : 0;
  delete r.cost; delete r.flag;
  if (cost) r.cost = Math.round(cost * 1e9) / 1e9;
  if (!pr) r.flag = 'unpriced'; else if (!res.exact) r.flag = 'approx';
  return r;
}

// A message's figures as Claude Code writes them, out of a record; and the other way round, into it.
const usageOf = (r) => ({ input_tokens: r.in, output_tokens: r.out, cache_read_input_tokens: r.rd, cache_creation_input_tokens: num(r.cw5) + num(r.cw1), cache_creation: { ephemeral_1h_input_tokens: r.cw1 }, output_tokens_details: { thinking_tokens: r.think } });
const figuresOf = (u) => { const cw = num(u.cache_creation_input_tokens), cw1 = Math.min(cw, num(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens)); return { in: num(u.input_tokens), out: num(u.output_tokens), cw5: cw - cw1, cw1, rd: num(u.cache_read_input_tokens), think: num(u.output_tokens_details && u.output_tokens_details.thinking_tokens) }; };
// A record against another copy of its message: raised to the greater figures and priced again. -> whether anything was greater
function raise(r, u, resolve) {
  const to = figuresOf(priceLib.usageMax(usageOf(r), u));
  if (!Object.keys(to).some((k) => to[k] !== num(r[k]))) return false;
  for (const k of Object.keys(to)) if (to[k]) r[k] = to[k]; else delete r[k];
  priced(r, resolve(r.model || ''));
  return true;
}
// The same for messages already written down. want: {id: {ts, project, u}}. Looked for in the months around its time, its own project
// first. A file that cannot be read or replaced now is an error: how far the transcripts were read is not noted then, and it is done again.
function raiseWritten(want, resolve, mine) {
  const months = new Set(), left = new Map(want); let raised = 0;
  for (const x of want.values()) for (const d of [-3600000, 0, 3600000]) months.add(monthOf(x.ts + d));
  const own = new Set([...want.values()].map((x) => x.project)), files = recordFiles([...months]);
  for (const f of files.filter((x) => own.has(x.project)).concat(files.filter((x) => !own.has(x.project)))) {
    if (!left.size) break;
    mine();
    const lines = fs.readFileSync(f.p, 'utf8').split('\n'); let changed = false;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('{"id":"')) continue;
      const id = lines[i].slice(7, lines[i].indexOf('"', 7)), x = left.get(id);
      if (!x) continue;
      let r; try { r = JSON.parse(lines[i]); } catch (e) { continue; }
      left.delete(id);
      if (raise(r, x.u, resolve)) { lines[i] = JSON.stringify(r); changed = true; raised++; }
    }
    if (changed) { mine(); writeWhole(f.p, lines.join('\n')); }
  }
  return raised;
}

// Brings the records up to date. o.transcript: only that conversation (and everything, when that is due); else everything.
// o.again: every transcript from its beginning, and which messages are in told from the records themselves (usage-check.js, when it found some short).
// -> {added, raised: records put up to a greater figure, everything, missing: price keys to look up, stale: keys whose records could not be priced again yet} or null: another run is at it.
function collect(o = {}) {
  fs.mkdirSync(OWN, { recursive: true });
  if (!priceLib.acquireRunLock(LOCK, LOCK_STALE_MS)) return null;
  let touched = Date.now();
  // Still ours? (a machine that slept may have lost it) Nothing is written once it is not.
  const mine = () => {
    if (!priceLib.ownsRunLock(LOCK)) throw new Error('the lock was taken over');
    const now = Date.now();
    if (now - touched > LOCK_TOUCH_MS) { touched = now; try { const d = new Date(now); fs.utimesSync(LOCK, d, d); } catch (e) {} }
  };
  try {
    mine();
    const { table } = priceLib.loadTable(), resolve = priceLib.makeResolver(table);
    const own = readJson(FILES) || {}, state = own.files && typeof own.files === 'object' ? own.files : {}, kept = readJson(META), meta = kept || {};
    if (!kept) own.full = undefined;   // gone, or cannot be read: made again, and everything is looked at
    const now = Date.now();
    // Kept before 2026-12-24 at the first figure seen: every transcript is read from its beginning once, and what is greater goes in.
    const again0 = !!o.again || !fs.existsSync(RAISED);
    const everything = again0 || !o.transcript || !(Number.isFinite(own.full) && own.full <= now && now - own.full < FULL_EVERY_MS);
    const modelIds = meta.modelIds && typeof meta.modelIds === 'object' ? meta.modelIds : {}, projects = meta.projects && typeof meta.projects === 'object' ? meta.projects : {};
    let count = Number.isFinite(meta.records) ? meta.records : 0, at = Number.isFinite(meta.at) ? meta.at : 0, unreadN = Number.isFinite(meta.unread) ? meta.unread : 0, ids = null;

    const mend = () => { const r = repair(modelIds, mine); ids = r.ids; count = r.count; };
    if (o.again || fs.existsSync(DIRTY) || (!kept && (fs.existsSync(IDS) || recordFiles().length))) mend();
    const known = () => {
      if (!ids) { if (!fs.existsSync(IDS)) mend(); else ids = new Set(fs.readFileSync(IDS, 'utf8').split('\n').filter(Boolean)); }
      return ids;
    };

    // ── prices: the records are brought to today's before any is added ──
    const pricedAt = readJson(PRICED) || {};
    const priceNow = (key) => { const id = Object.keys(modelIds).find((m) => modelIds[m] === key), r = id ? resolve(id) : null; return r && r.pr ? ['in', 'out', 'cw', 'cw1h', 'cr'].map((x) => r.pr[x]).join(',') + (r.exact ? '' : '~') : ''; };
    let stale = new Set();   // priced otherwise than today, and it could not be put right now: tried again next time
    const changed = [...new Set(Object.values(modelIds))].filter((k) => (pricedAt[k] === undefined ? null : pricedAt[k]) !== priceNow(k));
    const notePriced = () => { for (const k of new Set(Object.values(modelIds))) if (!stale.has(k)) pricedAt[k] = priceNow(k); writeWhole(PRICED, JSON.stringify(pricedAt)); };
    if (changed.length) { if (reprice(changed, resolve, mine)) notePriced(); else stale = new Set(changed); }

    const writeMeta = () => {
      const prices = {};
      for (const [model, key] of Object.entries(modelIds)) { const r = resolve(model); if (r.pr) prices[key] = Object.assign({}, r.pr, { exact: r.exact }); }
      writeWhole(META, JSON.stringify({ v: 1, at, prices, modelIds, projects, months: [...new Set(recordFiles().map((f) => f.month))], records: count, unread: unreadN }));
    };

    let held = new Map(), heldBy = new Map(), heldIds = [], n = 0, added = 0, want = new Map(), raised = 0;
    const missing = new Set();
    // Everything that belongs to the records held is written, and noted, before dirty goes.
    const flush = () => {
      mine();
      if (n) {
        fs.writeFileSync(DIRTY, String(process.pid));
        for (const [f, lines] of held) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, lines.map((r) => JSON.stringify(r) + '\n').join('')); }
        fs.appendFileSync(IDS, heldIds.join('\n') + '\n');
        count += n;
      }
      if (want.size) { raised += raiseWritten(want, resolve, mine); want = new Map(); }
      notePriced();
      writeMeta();
      writeWhole(FILES, JSON.stringify({ full: own.full, files: state }));
      try { fs.unlinkSync(DIRTY); } catch (e) {}
      held = new Map(); heldBy = new Map(); heldIds = []; n = 0;
    };

    // The account stamp (2026-12-10): only a conversation a hook named can be stamped, because only then
    // is this process running under that conversation's account (CLAUDE_CONFIG_DIR inherited from it; no
    // CLAUDE_CONFIG_DIR, or one pointing at ~/.claude, is the default account and is stamped as itself).
    // A full scan's environment says nothing about the other conversations it collects, so theirs stay
    // unstamped (not known) rather than being attributed to whoever happened to trigger the scan -- and
    // that includes the rest of a full scan a named conversation set off.
    const namedList = o.transcript ? ofSession(o.transcript) : [];
    const named = new Set(namedList.map((t) => t.rel.join('/')));
    const acct = named.size ? acctKey(process.env.CLAUDE_CONFIG_DIR || CLAUDE) : '';
    // Which account each conversation was under, and since when, as its own hooks said it (2026-12-24): a full scan that comes
    // to its lines before its hook does stamps them by this - about two in five had been left unknown for being read first.
    // {sid: [[from(ms), acct], ...]}, oldest first. Said by nobody: still not known.
    const accts = readJson(ACCTS) || {}; let acctsNew = false;
    const namedSid = named.size ? namedList[0].rel[1].replace(/\.jsonl$/, '') : '';
    if (namedSid) {
      const said = Array.isArray(accts[namedSid]) ? accts[namedSid] : [], prev = said[said.length - 1];
      if (!prev || prev[1] !== acct) { accts[namedSid] = said.concat([[Number(o.at) || now, acct]]).sort((a, b) => a[0] - b[0]).slice(-20); acctsNew = true; }
    }
    const acctAt = (sid, ts, isNamed) => { const said = Array.isArray(accts[sid]) ? accts[sid] : []; for (let i = said.length - 1; i >= 0; i--) if (ts >= said[i][0]) return said[i][1]; return isNamed ? acct : ''; };
    const list = everything ? transcripts() : namedList;
    list.sort((a, b) => (a.rel.length > 2 ? 0 : 1) - (b.rel.length > 2 ? 0 : 1) || a.birth - b.birth || (a.p < b.p ? -1 : 1));
    const known0 = new Set(Object.keys(state).filter((k) => k.split('/').length === 2).map((k) => k.slice(k.indexOf('/') + 1, -6)));   // seen before, also when its folder cannot be read now
    const there = new Set(list.filter((t) => t.rel.length === 2).map((t) => t.rel[1].slice(0, -6)));
    const conversations = there;
    const isThere = (sid, t) => conversations.has(sid) || known0.has(sid) || fs.existsSync(path.join(path.dirname(t.p), sid + '.jsonl'));

    const put = (w, r, h) => {
      const res = resolve(r.model || '');
      if (res.key) { modelIds[r.model] = res.key; if (!res.exact) missing.add(res.key); }
      const ts = r.ts;
      for (const x of Object.keys(r)) if (r[x] === 0 || r[x] === '') delete r[x];
      priced(r, res);
      const f = path.join(DIR, monthOf(ts), w.project + '.jsonl');
      if (!held.has(f)) held.set(f, []);
      held.get(f).push(r); heldBy.set(h, r); heldIds.push(h); n++; added++;
    };
    // Carried over by a copy, and left to the conversation it says it was said in: the copy's after all when that one,
    // once everything was read, does not have it. Until that is settled the copy is marked to be read again (again),
    // so a run that ends before loses nothing.
    const left = [], unread = new Set();
    // Another copy of a message that is in. last: the message a transcript's reading stopped at, as far as it is known ([id, figures]):
    // the usual case is that nothing is greater, told without looking into the records.
    const seenAgain = (id, h, ts, u, w, st) => {
      const r = heldBy.get(h); if (r) { raise(r, u, resolve); return; }
      const x = want.get(id), was = st.last && st.last[0] === id ? st.last[1] : null;
      if (!x && was && JSON.stringify(figuresOf(priceLib.usageMax(usageOf(was), u))) === JSON.stringify(figuresOf(usageOf(was)))) return;
      if (x) x.u = priceLib.usageMax(x.u, u); else want.set(id, { ts, project: w.project, u: priceLib.usageMax(u, {}) });
    };

    for (const t of list) {
      const k = t.rel.join('/');
      let st = state[k];
      const again = everything && st && (st.again || again0);
      if (st && !again && st.size === t.size && st.mtime === t.mtime) continue;
      mine();
      const leftBefore = left.length;
      st = st && !again ? { again: st.again, off: st.off, line: st.line, mark: st.mark, as: st.as, last: st.last } : { off: 0, line: 0 };
      const w = whose(t), seen = known();
      const note = (id, u) => { if (id) st.last = [id, figuresOf(st.last && st.last[0] === id ? priceLib.usageMax(usageOf(st.last[1]), u) : u)]; };
      const ok = readNew(t, st, (j, line) => {
        if (j.type === 'agent-setting' && typeof j.agentSetting === 'string') { st.as = j.agentSetting.slice(0, 80); return; }
        const m = j.message, u = m && typeof m === 'object' ? m.usage : null;
        if (!u || typeof u !== 'object') return;
        if (m.model === '<synthetic>') return;   // written by the program: nothing was called
        const ts = Date.parse(j.timestamp);
        if (!(ts >= 1e12 && ts < 4102444800000)) return;   // not a time (2001 to 2100)
        for (const c of priceLib.callsOf(m)) take(j, line, ts, typeof c.model === 'string' ? c.model : '', typeof c.id === 'string' ? c.id : '', c.usage);
      });
      function take(j, line, ts, model, id, u) {
        let carried = '';
        if (id && seen.has(hash(id))) { seenAgain(id, hash(id), ts, u, w, st); note(id, u); return; }   // most lines: told before anything else is worked out
        if (!w.agent && typeof j.requestSessionId === 'string' && j.requestSessionId && j.requestSessionId !== w.sid && /^[\w-]+$/.test(j.requestSessionId) && isThere(j.requestSessionId, t)) carried = j.requestSessionId;
        if (typeof j.cwd === 'string' && w.folder && !projects[w.project] && j.cwd.replace(/[^a-zA-Z0-9]/g, '-') === w.folder) projects[w.project] = { path: j.cwd };
        const res = resolve(model), g = figuresOf(u);
        const r = { id, ts, sid: w.sid, agent: w.agent, role: w.role || st.as || '', team: w.team, file: w.file === w.sid + '.jsonl' ? '' : w.file, line, model, key: res.key,
          in: g.in, out: g.out, cw5: g.cw5, cw1: g.cw1, rd: g.rd, think: g.think, entry: typeof j.entrypoint === 'string' ? j.entrypoint.slice(0, 20) : '' };
        const h = keyOf(r);
        if (seen.has(h)) return;
        note(id, u);
        if (carried) { left.push({ w, r, h, u, of: carried, st }); return; }   // said in the original conversation, not this one: no stamp, whoever settles it later does not know its account
        const stamp = acctAt(w.sid, ts, named.has(k));
        if (stamp) r.acct = stamp;
        seen.add(h);
        put(w, r, h);
      }
      if (!ok) { unread.add(w.agent ? k : w.sid); left.length = leftBefore; continue; }   // could not be read now: tried again next time
      st.size = t.size; st.mtime = t.mtime; if (!st.as) delete st.as;
      if (left.length > leftBefore) st.again = 1; else if (again || !st.again) delete st.again;
      state[k] = st;
      if (n >= FLUSH) flush();
    }
    if (everything) {
      const open = new Set();
      for (const x of left) {
        if (known().has(x.h)) { if (heldBy.has(x.h)) raise(heldBy.get(x.h), x.u, resolve); else if (x.r.id) { const y = want.get(x.r.id); if (y) y.u = priceLib.usageMax(y.u, x.u); else want.set(x.r.id, { ts: x.r.ts, project: x.w.project, u: x.u }); } continue; }
        if (unread.has(x.of) || (list.partial && !there.has(x.of))) { open.add(x.st); continue; }   // the original could not be read this time: not settled
        known().add(x.h); put(x.w, x.r, x.h);
      }
      for (const x of left) if (!open.has(x.st)) delete x.st.again;
    }
    if (everything) {
      pathsOf(list, projects);
      const names = new Set(list.map((t) => t.rel.join('/')));
      if (!list.partial) for (const s of Object.keys(accts)) if (!there.has(s)) { delete accts[s]; acctsNew = true; }
      if (!list.partial) for (const k of Object.keys(state)) if (!names.has(k)) delete state[k];   // cleared away by Claude Code; its records stay
      own.full = now; at = now; unreadN = list.partial + unread.size;
    }
    if (acctsNew) { mine(); writeWhole(ACCTS, JSON.stringify(accts)); }
    flush();
    // (one that could not be read this time may hold a greater figure: the daily comparison finds it once it can be read, not every hook from now on)
    if (again0) writeWhole(RAISED, JSON.stringify({ v: 1, at: now, raised }));
    try { compactions(list, everything, mine, now); } catch (e) { if (/lock was taken/.test(String(e && e.message))) throw e; }   // a failure here costs the usage records nothing
    return { added, raised, everything, missing: [...missing], stale: [...stale] };
  } finally { priceLib.releaseRunLock(LOCK); }
}

// The compaction counts (lib-compacts.js): each conversation of the list read on for its compaction boundaries, and the
// public claude-compacts-<sid>.json written where what it says is behind - its own count lower than the boundaries in
// its transcript, or what it carried over from the conversation it was copied from not in it yet. Under the records' lock.
function compactions(list, everything, mine, now) {
  const Compacts = require('./lib-compacts');
  const { casMerge, stateFile } = require('../hooks/lib-state');
  // (v: how lines are told apart; a file of another version is read again from the start)
  const kept = readJson(COMPACTS), cps = kept && kept.v === COMPACTS_V && kept.files && typeof kept.files === 'object' ? kept.files : {};
  const changed = new Set(), mtimes = new Map();
  let dirty = false;
  for (const t of list) {
    if (t.rel.length !== 2) continue;   // a conversation's own transcript, not a subagent's
    const k = t.rel.join('/'), sid = t.rel[1].slice(0, -6);
    mtimes.set(k, t.mtime);
    if (now - t.mtime > COMPACT_AGE_MS && !cps[k]) continue;   // long untouched: its count is not published any more
    const st = cps[k];
    if (st && st.off === t.size) { if (!everything) changed.add(k); continue; }
    mine();
    const next = Compacts.scan(t, st, sid);
    if (!next) continue;   // could not be read now: next time
    cps[k] = next; changed.add(k); dirty = true;
  }
  if (everything && !list.partial) for (const k of Object.keys(cps)) if (!mtimes.has(k)) { delete cps[k]; dirty = true; }   // cleared away by Claude Code
  // The conversation a copy was made from, read up to now before what it had is worked out - wherever it is (its own
  // project folder first, then any: a copy may be made in another), and the one that was copied from in turn. Not left
  // to a run that read every transcript before (there may have been none yet, or the original compacted since).
  let folders = null;
  const locate = (sid, project) => {
    const at = (d) => one(path.join(ROOT, d, sid + '.jsonl'), [d, sid + '.jsonl']);
    let t = at(project); if (t) return t;
    if (!folders) { try { folders = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) { folders = []; } }
    for (const d of folders) if (d !== project && (t = at(d))) return t;
    return null;
  };
  const upToDate = (sid, project, depth) => {
    if (depth > 8 || !/^[0-9a-zA-Z-]{8,80}$/.test(sid)) return;
    const t = locate(sid, project); if (!t) return;   // gone: what its public file says is all there is
    const k = t.rel.join('/');
    if (!cps[k] || cps[k].off !== t.size) { mine(); const next = Compacts.scan(t, cps[k], sid); if (next) { cps[k] = next; dirty = true; } }
    if (cps[k] && cps[k].head && cps[k].from) upToDate(cps[k].from, t.rel[0], depth + 1);
  };
  for (const k of Object.keys(cps)) {
    const st = cps[k];
    if (st.head && st.from && (everything || changed.has(k))) upToDate(st.from, k.split('/')[0], 0);
  }
  mine();
  if (dirty || !kept || kept.v !== COMPACTS_V) writeWhole(COMPACTS, JSON.stringify({ v: COMPACTS_V, files: cps }));
  const hooks = new Map();
  const hook = (sid) => {
    if (!hooks.has(sid)) { let j = null; try { j = JSON.parse(fs.readFileSync(stateFile('claude-compacts-' + sid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) + '.json'), 'utf8')); } catch (e) {} hooks.set(sid, j && typeof j === 'object' && !Array.isArray(j) ? j : null); }
    return hooks.get(sid);
  };
  for (const k of Object.keys(cps)) {
    const st = cps[k];
    if (!st.n && !st.head) continue;
    if (!everything && !changed.has(k)) continue;
    if (mtimes.has(k) && now - mtimes.get(k) > COMPACT_AGE_MS) continue;
    const [project, file] = k.split('/'), sid = file.slice(0, -6);
    const f = Compacts.figures(cps, project, sid, hook), cur = hook(sid) || {};
    const last = st.ts.length ? st.ts[st.ts.length - 1] : 0;
    const behind = f.count > (Number(cur.count) || 0) || f.inherited !== (Number(cur.inherited) || 0) || f.from !== (cur.from || '') || f.inheritedAt !== (Number(cur.inheritedAt) || 0) || f.autoAt !== (Number(cur.autoAt) || 0);
    if (!behind) continue;
    mine();
    casMerge(stateFile('claude-compacts-' + sid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) + '.json'), (s) => {
      s.v = 1;
      s.count = Math.max(Number(s.count) || 0, f.count);
      if (!Number(s.last) && last) s.last = last;
      s.inherited = f.inherited;
      if (f.from) s.from = f.from; else delete s.from;
      if (f.inheritedAt) s.inheritedAt = f.inheritedAt; else delete s.inheritedAt;
      if (f.autoAt) { s.autoPre = f.autoPre; s.autoAt = f.autoAt; } else { delete s.autoPre; delete s.autoAt; }
    }, (a) => a.v === 1 && a.inherited === f.inherited && Number(a.count) >= f.count && (Number(a.autoAt) || 0) === f.autoAt);
    hooks.delete(sid);
  }
}

module.exports = { collect, recordFiles, eachRecord, DIR, META, safeName, monthOf, acctKey };
