'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/saidsql.test.js
// The changes to said.db as SQL files (lib/said-sql): only added, so a board of an older version on the same database goes
// on; the search through the index finds what it found line by line; the ends of the transcripts kept for a board just started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const SI = require('../lib/saidindex');
const Past = require('../lib/past');
const S = require('../lib/sessions');
const Db = require('../lib/db');

const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const you = (text, cwd) => JSON.stringify({ type: 'user', cwd: cwd || 'C:\\w', timestamp: new Date().toISOString(), message: { role: 'user', content: text } });
const made = () => {
  const d = tmpDir('saidsql-'), projects = path.join(d, 'projects', 'C--w'); fs.mkdirSync(projects, { recursive: true });
  const dbFile = path.join(d, 'said.db'), projectsDir = path.join(d, 'projects');
  return { dbFile, put: (n, lines) => fs.writeFileSync(path.join(projects, uuid(n) + '.jsonl'), lines.join('\n') + '\n'), file: (n) => path.join(projects, uuid(n) + '.jsonl'), scan: () => SI.scan(dbFile, projectsDir), db: () => Db.open(dbFile), done: () => Db.close(dbFile) };
};
// the search as an older board does it: every line
const lineByLine = (db, want) => new Set(db.prepare("SELECT f.sid AS sid FROM said s JOIN said_file f ON f.file = s.file WHERE s.text LIKE ? ESCAPE '\\' GROUP BY s.file").all('%' + want.replace(/[\\%_]/g, (c) => '\\' + c) + '%').map((r) => r.sid));
const sids = (dbFile, want) => new Set(SI.look(dbFile, want).map(([sid]) => sid));

test('the steps: run once, in order, only adding; the version an older board checks stays 2', () => {
  const m = made(); m.put(1, [you('星河卡的簡報')]);
  m.scan();
  const db = m.db(), meta = Object.fromEntries(db.prepare('SELECT key, value FROM said_meta').all().map((r) => [r.key, Number(r.value)]));
  assert.strictEqual(meta.version, 2, 'an older board would empty the database at any other version');
  const steps = fs.readdirSync(path.join(__dirname, '..', 'lib', 'said-sql')).filter((n) => /^\d{3}-.+\.sql$/.test(n));
  assert.strictEqual(meta.sql, steps.length, 'every step run');
  const names = db.prepare("SELECT name FROM sqlite_master").all().map((r) => r.name);
  for (const n of ['said', 'said_file', 'said_meta', 'said_fts', 'said_fts_ai', 'said_fts_ad', 'past_head']) assert.ok(names.includes(n), n);
  // every step only adds: no ALTER, no DROP of a table an older board uses
  for (const n of steps) {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'lib', 'said-sql', n), 'utf8').replace(/--[^\n]*/g, '');
    assert.ok(!/\bALTER\s+TABLE\b/i.test(sql), n + ': no ALTER');
    for (const t of ['said', 'said_file', 'said_meta']) assert.ok(!new RegExp('DROP\\s+TABLE\\s+(IF\\s+EXISTS\\s+)?' + t + '\\s*;', 'i').test(sql), n + ': ' + t + ' not dropped');
  }
  assert.deepStrictEqual(m.scan(), { files: 1, read: 0, failed: 0 }, 'run again: nothing to do');
  m.done();
});

test('an older board writing into said as before: the index keeps up (triggers), and its reset is followed', () => {
  const m = made(); m.put(1, [you('第一句')]); m.scan();
  const db = m.db(), sid = uuid(1), file = m.file(1);
  // as 0.29.1 does it: a plain INSERT into said, a DELETE by file
  db.prepare('INSERT INTO said (file, who, at, text) VALUES (?, 0, ?, ?)').run(file, Date.now(), '舊版寫進來的 KMS 出向');
  assert.ok(sids(m.dbFile, 'KMS 出向').has(sid), 'found through the index');
  db.prepare('DELETE FROM said WHERE file = ?').run(file);
  assert.strictEqual(sids(m.dbFile, 'KMS 出向').size, 0, 'gone from the index too');
  // an older board at a version of its own empties said_meta and makes said again: the steps run again from the start
  db.exec("UPDATE said_meta SET value = 1 WHERE key = 'version'");
  m.put(1, [you('重新做過的 Supplier 平台')]); m.scan();
  assert.ok(sids(m.dbFile, 'Supplier').has(sid), 'the index made again with said');
  assert.strictEqual(Number(db.prepare("SELECT value FROM said_meta WHERE key = 'version'").get().value), 2);
  m.done();
});

test('through the index: the same conversations as line by line, whatever is asked', () => {
  const m = made();
  const words = ['幫我看 KMS 出向的介面', 'kms 入向', '100% 完成', 'a_b_c 檔名', '看板的小秘書', 'session-board 0.35', 'Supplier 平台', '石頭', 'ÄBC 大寫'];
  words.forEach((w, i) => m.put(i + 1, [you(w)]));
  m.scan();
  const db = m.db();
  for (const q of ['KMS', 'kms', 'KMS 出向', '100%', 'a_b', '_', '%', '小秘書', '看板', '板', 'session-board', 'supplier', '石虎', 'äbc', 'ÄBC']) {
    assert.deepStrictEqual([...sids(m.dbFile, q)].sort(), [...lineByLine(db, q)].sort(), q);
  }
  // the place shown: the words round what was found
  const got = new Map(SI.look(m.dbFile, 'KMS'));
  assert.match(got.get(uuid(1)).text, /KMS 出向/);
  m.done();
});

test('without the index (an older database, or a step that failed): line by line, as before', () => {
  const m = made(); m.put(1, [you('沒有索引也找得到 KMS')]); m.scan();
  const db = m.db(); db.exec("DELETE FROM said_meta WHERE key = 'sql'");
  assert.ok(sids(m.dbFile, 'KMS').has(uuid(1)));
  m.done();
});

test('the ends of each transcript kept, and taken by a board just started only while the transcript is as it was', () => {
  const m = made(); m.put(1, [you('第一次說的', 'C:\\proj\\a'), you('最後說的', 'C:\\proj\\a')]); m.put(2, [you('乙', 'C:\\proj\\b')]);
  m.scan();
  const rows = SI.pastHeads(m.dbFile);
  assert.strictEqual(rows.length, 2);
  const one = rows.find((r) => r.file === m.file(1));
  assert.strictEqual(one.ends.cwd, 'C:\\proj\\a'); assert.strictEqual(one.ends.first, '第一次說的'); assert.strictEqual(one.size, fs.statSync(m.file(1)).size);
  assert.ok(one.titles && typeof one.titles === 'object');
  // changed since: written again by the next scan; a transcript gone: taken out
  fs.appendFileSync(m.file(1), you('又說了') + '\n'); fs.unlinkSync(m.file(2)); m.scan();
  const again = SI.pastHeads(m.dbFile);
  assert.deepStrictEqual(again.map((r) => r.file), [m.file(1)]);
  assert.strictEqual(again[0].size, fs.statSync(m.file(1)).size);
  // taken by lib/past.js only while size and time are the same: a kept row for another size is not used
  const fake = { file: m.file(1), size: 1, mtime: 1, ends: { cwd: 'C:\\wrong', first: '錯的', last: '', lastAt: 0 }, titles: { custom: '錯的名字', ai: null, scanned: 0 } };
  Past.prime([fake]); S.primeTitles([fake]);
  const e = Past.ends(m.file(1)); assert.strictEqual(e.cwd, 'C:\\proj\\a', 'read again, not the kept row');
  assert.notStrictEqual(S.cachedTitles(m.file(1)).custom, '錯的名字');
  assert.deepStrictEqual(SI.pastHeads(path.join(path.dirname(m.dbFile), 'none.db')), [], 'nothing kept yet');
  m.done();
});

test('another scan holding the database: this one waits for it, and does all of it, rather than fail', async () => {
  const m = made(); m.put(1, [you('等一下再寫 KMS')]);
  const { spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const hold = new DatabaseSync(m.dbFile); hold.exec('PRAGMA busy_timeout = 5000');   // (the scan may be reading just as this lets go: 'database is locked' once, 2026-12-26)
  hold.exec('CREATE TABLE IF NOT EXISTS said_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)'); hold.exec('BEGIN IMMEDIATE');
  const out = await new Promise((done) => {
    let s = ''; const p = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'said-scan.js'), m.dbFile, path.dirname(path.dirname(m.file(1)))], { stdio: ['ignore', 'pipe', 'ignore'] });
    p.stdout.on('data', (d) => { s += d; }); p.on('exit', () => done(s));
    setTimeout(() => { hold.exec('COMMIT'); hold.close(); }, 4000);   // (longer than the board's usual 3 seconds)
  });
  assert.deepStrictEqual(JSON.parse(out), { files: 1, read: 1, failed: 0 });
  assert.ok(sids(m.dbFile, 'KMS').has(uuid(1)), 'and its index made');
  m.done();
});

test('the ends kept are taken only when read by the rules of this version; ones of another, read again by the next scan (review 2026-12-07)', () => {
  const m = made(); m.put(1, [you('前一句', 'C:\\proj\\a')]); m.scan();
  const db = m.db(), row = () => SI.pastHeads(m.dbFile).find((r) => r.file === m.file(1));
  assert.strictEqual(row().ends.v, Past.ENDS_V);
  // as an older board's scan writes it (its rules, no v), the transcript unchanged since - and again after a scan of ours
  for (let i = 0; i < 2; i++) {
    db.prepare('UPDATE past_head SET ends = ? WHERE file = ?').run(JSON.stringify({ cwd: 'C:\\old', first: '舊的', last: '舊的', lastAt: 0 }), m.file(1));
    const st = fs.statSync(m.file(1));
    assert.strictEqual(Number(db.prepare('SELECT size FROM past_head WHERE file = ?').get(m.file(1)).size), st.size, 'size and time as they were');
    Past.prime([row()]);
    assert.notStrictEqual(Past.ends(m.file(1)).first, '舊的', 'not taken by a board just started');
    m.scan();
    assert.deepStrictEqual([row().ends.v, row().ends.last], [Past.ENDS_V, '前一句'], 'read again by the scan');
  }
  // a board just started (transcripts not read by it yet): of the kept ones, those of this version only
  const kept = (n, v) => { m.put(n, [you('真的第' + n + '句', 'C:\\proj\\a')]); const st = fs.statSync(m.file(n)); return { file: m.file(n), size: st.size, mtime: st.mtimeMs, ends: Object.assign({ cwd: 'C:\\kept', first: '留著的', last: '留著的', lastAt: 0 }, v === undefined ? {} : { v }), titles: {} }; };
  Past.prime([kept(2), kept(3, Past.ENDS_V - 1), kept(4, Past.ENDS_V)]);
  assert.deepStrictEqual([2, 3, 4].map((n) => Past.ends(m.file(n)).first), ['真的第2句', '真的第3句', '留著的']);
  assert.ok(!('v' in Past.ends(m.file(4))), 'given out as they were read');
  m.done();
});
