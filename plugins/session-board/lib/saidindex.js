'use strict';
// Everything said in every conversation on this computer - by you, by Claude, and what Claude did (the commands, the files
// and searches it named; not what they printed) - kept so a search looks at all of it (2026-11-23: the box said 「你說過的話」
// and only the first and the latest were looked at; then: 全對話都查). The transcripts are gigabytes; these words are some
// hundred megabytes: read once, in a process of its own (scripts/said-scan.js), and after that only what was added.
// Looked through in a thread of its own (the bottom of this file): a second of reading must not hold the board up.
// ~/.claude/session-board/said.db; it can be deleted at any time, it is made again.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const Db = require('./db');

const CHUNK = 4 * 1024 * 1024, MSG_MAX = 100000, FRESH_MS = 60000, VERSION = 2, ANSWER_MS = 25000, DAY_MS = 90000;
const YOU = 0, CLAUDE = 1, DID = 2;
const FIELDS = ['command', 'file_path', 'path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill', 'args', 'subject'], FIELD_MAX = 4000;

function openDb(file) {
  const db = Db.open(file);
  db.exec('PRAGMA journal_mode = WAL');   // the search reads while the scan writes
  db.exec('CREATE TABLE IF NOT EXISTS said_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
  const v = db.prepare("SELECT value FROM said_meta WHERE key = 'version'").get();
  if (!v || Number(v.value) !== VERSION) {   // made by another version: made again
    db.exec('BEGIN IMMEDIATE');
    db.exec("DROP TABLE IF EXISTS said; DROP TABLE IF EXISTS said_file; DELETE FROM said_meta");
    db.prepare("INSERT INTO said_meta (key, value) VALUES ('version', ?)").run(VERSION);
    db.exec('COMMIT');
  }
  db.exec('CREATE TABLE IF NOT EXISTS said_file (file TEXT PRIMARY KEY, sid TEXT NOT NULL, size INTEGER NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS said (file TEXT NOT NULL, who INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL)');
  db.exec('CREATE INDEX IF NOT EXISTS said_by_file ON said (file)');
  return db;
}

// The changes made to the database since VERSION 2: one SQL file each (lib/said-sql/NNN-*.sql), run in order by the scan
// (a process of its own: the first ones take a minute), how far it has got kept in said_meta 'sql'. Not VERSION: a board of
// an older version takes another version for a database to empty and make again (asked 2026-11-30: an update that changes
// the database must not break anybody's) - so every step only adds, and can be run again from the start (001's head).
const SQL_DIR = path.join(__dirname, 'said-sql');
const sqlSteps = () => { try { return fs.readdirSync(SQL_DIR).filter((n) => /^\d{3}-[\w-]+\.sql$/.test(n)).sort().map((n) => ({ n: Number(n.slice(0, 3)), file: path.join(SQL_DIR, n) })); } catch (e) { return []; } };
const sqlAt = (db) => { try { const r = db.prepare("SELECT value FROM said_meta WHERE key = 'sql'").get(); return r ? Number(r.value) : 0; } catch (e) { return 0; } };
function migrate(db) {
  for (const s of sqlSteps()) {
    if (s.n <= sqlAt(db)) continue;
    const text = fs.readFileSync(s.file, 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try { if (s.n > sqlAt(db)) { db.exec(text); db.prepare("INSERT OR REPLACE INTO said_meta (key, value) VALUES ('sql', ?)").run(s.n); } db.exec('COMMIT'); }   // (another scan may have done it meanwhile)
    catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; }
  }
}

// What a line of a transcript has for the search -> [{who, at, text}]
const ASSISTANT = Buffer.from('"type":"assistant"');
function wordsOf(line) {
  const Past = require('./past');
  if (line.indexOf(ASSISTANT) >= 0) {
    let j; try { j = JSON.parse(line.toString('utf8')); } catch (e) { return []; }
    if (j.type === 'assistant' && !j.isSidechain && j.message && Array.isArray(j.message.content)) {
      const at = Date.parse(j.timestamp) || 0, out = [];
      for (const b of j.message.content) {
        if (b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ who: CLAUDE, at, text: b.text.replace(/\s+/g, ' ').trim().slice(0, MSG_MAX) });
        else if (b && b.type === 'tool_use' && b.input && typeof b.input === 'object') {
          const t = FIELDS.map((k) => (typeof b.input[k] === 'string' ? b.input[k].slice(0, FIELD_MAX) : '')).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
          if (t) out.push({ who: DID, at, text: (b.name ? String(b.name) + ' ' : '') + t });
        }
      }
      return out;
    }
  }
  const t = Past.saidLine(line, MSG_MAX);
  return t && t.text && t.text !== '（圖片）' && !t.board ? [{ who: YOU, at: t.at, text: t.text }] : [];
}

// One transcript: what was added since the last look. The size looked at is read and written in one transaction, so two
// boards doing this at once do not put the same words in twice.
function scanFile(db, f) {
  db.exec('BEGIN IMMEDIATE');
  let fd;
  try {
    const had = db.prepare('SELECT size FROM said_file WHERE file = ?').get(f.file);
    let from = had ? Number(had.size) : 0;
    if (from > f.size) { db.prepare('DELETE FROM said WHERE file = ?').run(f.file); from = 0; }   // written anew, shorter
    if (from < f.size) {
      const put = db.prepare('INSERT INTO said (file, who, at, text) VALUES (?, ?, ?, ?)');
      fd = fs.openSync(f.file, 'r');
      const buf = Buffer.allocUnsafe(CHUNK); let rest = [], pos = from;
      for (;;) {
        const n = fs.readSync(fd, buf, 0, CHUNK, pos); if (n <= 0) break;
        let start = 0;
        for (;;) {
          const end = buf.indexOf(10, start); if (end < 0 || end >= n) break;
          let line = buf.subarray(start, end);
          if (rest.length) { rest.push(Buffer.from(line)); line = Buffer.concat(rest); rest = []; }
          for (const w of wordsOf(line)) put.run(f.file, w.who, w.at, w.text);
          start = end + 1; from = pos + start;
        }
        if (start < n) rest.push(Buffer.from(buf.subarray(start, n)));
        pos += n;
      }
    }
    db.prepare('INSERT OR REPLACE INTO said_file (file, sid, size) VALUES (?, ?, ?)').run(f.file, f.sessionId, from);   // whole lines only
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; } finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (x) {} } }
}

// All of them. -> {files, read, failed}
function scan(dbFile, projectsDir) {
  // (another board's scan on the same database may hold it a while - the first index takes a minute: this one, in a process
  // of its own, waits for it rather than give up - from its first write on; what still fails is done again by the next scan)
  Db.open(dbFile, { busyMs: 120000 });
  const db = openDb(dbFile), list = require('./past').files(projectsDir, 0);
  try { migrate(db); } catch (e) {}
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) {}   // (a step can leave hundreds of MB in the -wal file - review 2026-11-30: 481 MB here)
  try { db.exec('CREATE INDEX IF NOT EXISTS said_by_at ON said (at)'); } catch (e) {}   // (here, in a process of its own: it takes a while the first time)
  const known = new Map(db.prepare('SELECT file, size FROM said_file').all().map((r) => [r.file, Number(r.size)]));
  let failed = 0, read = 0;
  for (const f of list) { const k = known.get(f.file); known.delete(f.file); if (k === f.size) continue; try { scanFile(db, f); read++; } catch (e) { failed++; } }
  for (const file of known.keys()) { if (fs.existsSync(file)) continue; db.prepare('DELETE FROM said WHERE file = ?').run(file); db.prepare('DELETE FROM said_file WHERE file = ?').run(file); }
  if (!failed) db.prepare("INSERT OR REPLACE INTO said_meta (key, value) VALUES ('done', ?)").run(Date.now());
  try { heads(db, list); } catch (e) {}
  return { files: list.length, read, failed };
}

// The ends of each transcript changed since the last scan, kept for a board just started (002; lib/past.js prime).
function heads(db, list) {
  if (sqlAt(db) < 2) return;
  const Past = require('./past'), S = require('./sessions');
  // (read by the rules of another version - an older board's scan on the same database: read again, lib/past.js ENDS_V)
  const ruled = (s) => { try { return JSON.parse(s).v === Past.ENDS_V; } catch (e) { return false; } };
  const known = new Map(db.prepare('SELECT file, size, mtime, ends FROM past_head').all().map((r) => [r.file, r]));
  const put = db.prepare('INSERT OR REPLACE INTO past_head (file, size, mtime, ends, titles) VALUES (?, ?, ?, ?, ?)'), drop = db.prepare('DELETE FROM past_head WHERE file = ?');
  let n = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const f of list) {
      const k = known.get(f.file); known.delete(f.file);
      if (k && Number(k.size) === f.size && Number(k.mtime) === f.mtimeMs && ruled(k.ends)) continue;
      put.run(f.file, f.size, f.mtimeMs, JSON.stringify(Object.assign({}, Past.ends(f.file, f), { v: Past.ENDS_V })), JSON.stringify(S.cachedTitles(f.file)));
      if (++n % 200 === 0) { db.exec('COMMIT'); db.exec('BEGIN IMMEDIATE'); }   // (not one long hold on the database)
    }
    for (const file of known.keys()) drop.run(file);   // (transcripts gone)
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; }
}
// What 002 keeps, for the board to start with -> [{file, size, mtime, ends, titles}] (nothing kept yet: [])
function pastHeads(dbFile) {
  if (!fs.existsSync(dbFile)) return [];
  try { return Db.open(dbFile).prepare('SELECT file, size, mtime, ends, titles FROM past_head').all().map((r) => ({ file: r.file, size: Number(r.size), mtime: Number(r.mtime), ends: JSON.parse(r.ends), titles: JSON.parse(r.titles) })); } catch (e) { return []; }
}

const SecMark = require('./secmark');
// -> [[session id, {who, text}]]: for each conversation the latest place, yours before Claude's before what Claude did
function look(dbFile, want) {
  const db = openDb(dbFile), like = '%' + want.replace(/[\\%_]/g, (c) => '\\' + c) + '%', low = want.toLowerCase(), out = new Map();
  // Through the index (001) when it is there and the words are 3 characters or more with no % or _ in them (its LIKE with
  // an ESCAPE is not looked up through it), and they are in no more than FEW lines: then only those lines are read (2026-11-30,
  // this computer: KMS, 7 681 lines, 50 ms against 440). Words in very many lines are faster read line by line (Supplier,
  // 123 387 lines: 700 ms through the index, 490 without), as are the shorter ones - as before.
  const FEW = 20000;
  let rows = null;
  if (sqlAt(db) >= 1 && [...want].length >= 3 && !/[\\%_]/.test(want)) {
    const ids = db.prepare('SELECT rowid AS id FROM said_fts WHERE text LIKE ? LIMIT ' + (FEW + 1)).all('%' + want + '%').map((r) => r.id);
    if (ids.length <= FEW) {
      // the best line of each conversation from who and when alone, then only those lines' words
      const best = new Map();
      for (const r of db.prepare('SELECT rowid AS id, file, who, at FROM said WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid').all(JSON.stringify(ids))) {
        const k = Number(r.who) * 100000000000000 - Number(r.at), h = best.get(r.file);
        if (!h || k < h.best) best.set(r.file, { best: k, id: r.id, who: Number(r.who) });
      }
      const text = db.prepare('SELECT text FROM said WHERE rowid = ?'), sid = db.prepare('SELECT sid FROM said_file WHERE file = ?');
      rows = [];
      for (const [file, x] of best) { const f = sid.get(file), t = text.get(x.id); if (f && t) rows.push({ sid: f.sid, who: x.who, best: x.best, text: t.text }); }
    }
  }
  if (!rows) rows = db.prepare("SELECT f.sid AS sid, s.who AS who, s.text AS text, MIN(s.who * 100000000000000 - s.at) AS best FROM said s JOIN said_file f ON f.file = s.file WHERE s.text LIKE ? ESCAPE '\\' GROUP BY s.file").all(like);
  for (const r of rows) {
    const f = r; if (!f.sid) continue; r.who = Number(r.who); const whole = r.text; r.text = SecMark.is(whole) && SecMark.bare(whole).toLowerCase().includes(low) ? SecMark.bare(whole) : whole;
    const i = r.text.toLowerCase().indexOf(low), a = Math.max(0, i - 24), had = out.get(f.sid);
    if (!had || r.best < had.best) out.set(f.sid, { best: r.best, who: r.who === 0 && SecMark.is(whole) ? 'sec' : ['you', 'claude', 'did'][r.who], text: (a ? '…' : '') + r.text.slice(a, a + 90) + (a + 90 < r.text.length ? '…' : '') });
  }
  return [...out].map(([sid, x]) => [sid, { who: x.who, text: x.text }]);
}

// everything said between two times, in order -> [{file, sid, who: 0 you | 1 Claude | 2 what it did, at, text}] (lib/daily.js)
const dayRows = (dbFile, from, to) => openDb(dbFile).prepare('SELECT s.file AS file, f.sid AS sid, s.who AS who, s.at AS at, s.text AS text FROM said s JOIN said_file f ON f.file = s.file WHERE s.at >= ? AND s.at < ? ORDER BY s.at').all(from, to).map((r) => ({ file: r.file, sid: r.sid, who: Number(r.who), at: Number(r.at), text: r.text }));

class SaidIndex {
  constructor(o) { this.dbFile = o.dbFile; this.projectsDir = o.projectsDir; this.spawn = o.spawn || spawn; this.at = 0; this.busy = null; this.worker = null; this.n = 0; this.asked = new Map(); }
  // in a process of its own, at most once a minute. -> Promise
  refresh(now = Date.now()) {
    if (this.busy) return this.busy;
    if (now - this.at < FRESH_MS) return Promise.resolve();
    this.at = now;
    this.busy = new Promise((done) => {
      let p; try { p = this.spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'said-scan.js'), this.dbFile, this.projectsDir], { windowsHide: true, stdio: 'ignore' }); } catch (e) { return done(); }
      p.on('error', () => done()); p.on('exit', () => done());
    }).finally(() => { this.busy = null; });
    return this.busy;
  }
  // has every conversation been looked at, once?
  ready() { try { return !!openDb(this.dbFile).prepare("SELECT value FROM said_meta WHERE key = 'done'").get(); } catch (e) { return false; } }
  // -> Promise of Map session id -> {who: 'you'|'sec' (the secretary, for you)|'claude'|'did', text: the words around it}
  search(q) {
    const want = String(q || '').replace(/\s+/g, ' ').trim();
    if (!want) return Promise.resolve(new Map());
    return this._worker({ want }).then((rows) => new Map(rows || []));
  }
  // -> the rows, or null: they could not be read (not the same as nothing said that day)
  day(from, to) { return this._worker({ day: [from, to] }, DAY_MS); }
  // the thread that reads; nothing back in time, or no thread: null
  _worker(what, ms = ANSWER_MS) {
    return new Promise((done) => {
      if (!this.worker) {
        try { this.worker = new Worker(__filename, { workerData: { saidDb: this.dbFile } }); } catch (e) { return done(null); }
        this.worker.unref();
        this.worker.on('message', (m) => { const f = this.asked.get(m.id); if (f) f(m.rows); });
        const gone = () => { this.worker = null; for (const f of [...this.asked.values()]) f(null); };
        this.worker.on('error', gone); this.worker.on('exit', gone);
      }
      const id = ++this.n, t = setTimeout(() => finish(null), ms); if (t.unref) t.unref();
      const finish = (rows) => { if (!this.asked.delete(id)) return; clearTimeout(t); done(rows || null); };
      this.asked.set(id, finish);
      // (one not started on yet is for words since typed over: answered empty, not looked for)
      this.worker.postMessage(Object.assign({ id }, what));
    });
  }
  async close() { const w = this.worker; this.worker = null; if (w) await w.terminate(); }
}

if (!isMainThread && workerData && workerData.saidDb) {
  let next = null;
  parentPort.on('message', (m) => {
    if (m.day) { let rows = null; try { rows = dayRows(workerData.saidDb, m.day[0], m.day[1]); } catch (e) {} return parentPort.postMessage({ id: m.id, rows }); }
    if (next) parentPort.postMessage({ id: next.id, rows: [] });
    const start = !next; next = m;
    if (start) setImmediate(() => { const x = next; next = null; let rows = []; try { rows = look(workerData.saidDb, x.want); } catch (e) { /* not there yet: the titles are searched all the same */ } parentPort.postMessage({ id: x.id, rows }); });
  });
}

module.exports = { SaidIndex, scan, look, pastHeads, migrate };
