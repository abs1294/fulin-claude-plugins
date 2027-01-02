#!/usr/bin/env node
// Antigravity CLI's use on this computer (scripts/antigravity-usage.js) and its daily comparing (scripts/tool-check.js), in a
// made-up home folder: the databases are made here, their blobs written byte by byte as agy 1.6.4 writes them (the field
// numbers are in the script's head). The real ~/.gemini is not read.
// Run: node hooks/tests/antigravity-usage.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
let Database = null; { const w = process.emitWarning; process.emitWarning = () => {}; try { Database = require('node:sqlite').DatabaseSync; } catch (e) {} process.emitWarning = w; }
if (!Database) { console.log('skipped: this Node (' + process.version + ') has no node:sqlite to make the databases with (22.13 and later have)'); process.exit(0); }
const TOOL = path.resolve(__dirname, '..', '..', 'scripts', 'antigravity-usage.js'), CHECK = path.resolve(TOOL, '..', 'tool-check.js');
const H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ag-')), T = path.join(H, 'tmp'); fs.mkdirSync(T);
process.env.TEMP = process.env.TMP = process.env.TMPDIR = T;   // (the copies made in this process go there too)
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H, ANTIGRAVITY_CLI_HOME: '' });
const run = (args) => spawnSync(process.execPath, args, { env, encoding: 'utf8' });
const go = (flags = []) => { const r = run([...flags, TOOL, '--refresh']); try { return Object.assign(JSON.parse(r.stdout), { lines: r.stdout.split('\n').filter(Boolean).length, err: r.stderr, status: r.status }); } catch (e) { return { raw: r.stdout, err: r.stderr }; } };
const compare = () => { const r = run(['-e', 'console.log(JSON.stringify(require(' + JSON.stringify(CHECK) + ').checkTools({ now: true }).antigravity))']); try { return Object.assign(JSON.parse(r.stdout), { err: r.stderr }); } catch (e) { return r.stderr || r.stdout; } };   // (as usage-check.js starts it, once a day)
const U = path.join(H, '.claude', 'usage-data', 'antigravity'), read = (f) => JSON.parse(fs.readFileSync(f, 'utf8')), month = (m) => read(path.join(U, m + '.json'));
const of = (m, id) => { const s = m.sessions.find((x) => x[0] === id); return s && [s[1], s[3], s[4], s[6]]; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// protobuf, by hand: a number, a message or a text, eight fixed bytes
const varint = (n) => { const o = []; do { const c = n % 128; n = Math.floor(n / 128); o.push(n ? c + 128 : c); } while (n); return Buffer.from(o); };
const N = (f, n) => Buffer.concat([varint(f * 8), varint(n)]);
const M = (f, ...parts) => { const b = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p))); return Buffer.concat([varint(f * 8 + 2), varint(b.length), b]); };
const MINUS = Buffer.concat([varint(21 * 8), Buffer.from([255, 255, 255, 255, 255, 255, 255, 255, 255, 1])]), FIXED = Buffer.concat([varint(20 * 8 + 1), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])]);   // (a -1 and a fixed number beside: passed over)
const use = (i, o, cached = 0, think = 0) => [N(1, 7), N(2, i), N(3, o), ...(cached ? [N(5, cached)] : []), N(6, 3), N(9, o - think), ...(think ? [N(10, think)] : [])];
const when = (t) => M(1, N(1, Math.floor(t / 1000)), N(2, (t % 1000) * 1e6));
// by: the conversation that made the step (its 20.4, beside a trajectory id in 20.1); ids: those a gen_metadata row names (1.20, each .2)
const meta = (t, u, by) => Buffer.concat([when(t), M(3, '秘密'), FIXED, MINUS, ...(u ? [M(9, ...u)] : []), ...(by ? [M(20, M(1, 'traj-of-' + by), M(4, by))] : [])]);
const gen = (u, ids) => Buffer.concat([M(1, M(4, ...u), M(17, M(2, ...u)), M(19, 'gemini-4-helium'), ...(ids ? [M(20, ...ids.map((x) => M(2, x)))] : [])), M(3, M(28, 'gemini-helium-high'))]);
const TABLES = { steps: 'CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, step_payload blob, step_format integer NOT NULL DEFAULT 0)',
  gen_metadata: 'CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0)', trajectory_meta: 'CREATE TABLE trajectory_meta (trajectory_id text PRIMARY KEY, cascade_id text, trajectory_type integer, source integer)' };
const AT = (home) => path.join(home, '.gemini', 'antigravity-cli'), fileOf = (home, id) => path.join(AT(home), 'conversations', id + '.db');
// said: ['u', when] a message sent, ['m', when, usage or none] a model call, ['x', when] a tool's step, [type, when, metadata as it is]
// o: {gens: the usages in gen_metadata when not those of the steps, without: tables left out, open: left open, to be written on}
// (in WAL mode, as agy's are: one opened where it is, even only to read, leaves a -shm and a -wal beside it)
function conv(home, id, said, o = {}) {
  const f = fileOf(home, id); fs.mkdirSync(path.dirname(f), { recursive: true });
  const db = new Database(f); db.exec('PRAGMA journal_mode=WAL');
  for (const [name, sql] of Object.entries(TABLES)) if (!(o.without || []).includes(name)) db.exec(sql);
  const has = (t) => !(o.without || []).includes(t); let n = 0, g = 0;
  const add = (s) => {
    const type = s[0] === 'u' ? 14 : s[0] === 'm' ? 15 : s[0] === 'x' ? 101 : s[0], blob = s.length > 2 && !Array.isArray(s[2]) ? s[2] : meta(s[1], s[0] === 'm' ? s[2] : null);
    if (has('steps')) db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, 3, ?, ?)').run(n++, type, blob, Buffer.from('秘密'));
    if (!o.gens && s[0] === 'm' && Array.isArray(s[2]) && has('gen_metadata')) db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(g++, gen(s[2]));
  };
  said.forEach(add);
  if (has('gen_metadata')) for (const u of o.gens || []) db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(g++, Buffer.isBuffer(u) ? u : gen(u));
  if (has('trajectory_meta')) db.prepare('INSERT INTO trajectory_meta VALUES (?, ?, 4, 17)').run('t', id);
  if (o.open) return { db, add, file: f, gen: (u) => db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(g++, gen(u)) };
  db.close(); return f;
}
// agy's list of them: {id: [the workspace addresses, the conversation it came from]}
function listed(home, rows) {
  const f = path.join(AT(home), 'conversation_summaries.db'); fs.mkdirSync(AT(home), { recursive: true }); fs.rmSync(f, { force: true });
  const db = new Database(f); db.exec('PRAGMA journal_mode=WAL'); db.exec('CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT "", workspace_uris text NOT NULL, parent_conversation_id text NOT NULL DEFAULT "")');
  for (const [id, [uris, parent]] of Object.entries(rows)) db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run(id, '秘密', typeof uris === 'string' ? uris : JSON.stringify(uris), parent || '');
  db.close();
}
const shot = (d) => { const out = []; (function walk(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) walk(p); else { const st = fs.statSync(p); out.push(path.relative(d, p) + '|' + st.size + '|' + st.mtimeMs); } } })(d); return out.sort().join('\n'); };
const nov = new Date(2026, 10, 30, 23, 50).getTime(), dec = new Date(2026, 11, 1, 0, 10).getTime(), at = (n) => dec + n * 60000, NOV = '2026-11', DEC = '2026-12';
let open = null;
try {
  let r = go(); check(r.ok === true && r.files === 0 && r.lines === 1, 'Antigravity not here: nothing, no error', r);
  // the conversation that was measured: three turns agy itself reported 24 535, 49 759 and 25 144 for; the second ran a tool,
  // two model calls; the first call read nothing from the cache
  conv(H, 'A', [['u', at(0)], ['m', at(1), use(24474, 61)], ['u', at(2)], ['m', at(3), use(2642, 90, 22114)], ['x', at(4)], ['m', at(5), use(2177, 29, 22707)], ['u', at(6)], ['m', at(7), use(2288, 21, 22835)]]);
  // over midnight: each month has its own; thinking is part of the output
  conv(H, 'B', [['u', nov], ['m', nov, use(100, 10, 50, 4)], ['u', at(0)], ['m', at(1), use(40, 4)]]);
  // stopped before a reply came, twice; then a model call that wrote no count; a count in a step that is no model call is not taken
  conv(H, 'C', [['u', at(0)], ['u', at(1)], ['u', at(2)], ['m', at(3)], [101, at(4), meta(at(4), use(9, 9))]]);
  conv(H, 'F', []);   // opened, nothing said
  // a subconversation: its tokens are A's, what was sent to it is no turn
  conv(H, 'S', [['u', at(8)], ['m', at(9), use(10, 1)]]);
  listed(H, { A: [['file:///c:/w/my%20proj']], B: [['file:///home/me/work/', 'file:///home/me/other']], S: [['file:///c:/w/my%20proj'], 'A'], F: ['not a list'] });
  const before = shot(path.join(H, '.gemini'));
  r = go(); check(r.ok === true && r.files === 5 && r.read === 5 && !r.failed && r.lines === 1 && r.status === 0, 'read', r);
  check(r.err === '', 'nothing but the one line, no warning either', r.err);
  check(shot(path.join(H, '.gemini')) === before, 'nothing written, changed or left beside agy\'s own files', [before, shot(path.join(H, '.gemini'))]);
  check(same(fs.readdirSync(T), []), 'the copies are removed', fs.readdirSync(T));
  let n = month(NOV), d = month(DEC);
  check(same([n.v, n.month, n.turns, n.noTokens, n.tokens, n.in, n.cached, n.out, n.reason, n.runs], [1, NOV, 1, 0, 160, 150, 50, 10, 4, 1]) && same(of(n, 'B'), ['work', 160, 1, 0]), 'the month before', n);
  check(same(of(d, 'A'), ['my proj', 24535 + 49759 + 25144 + 11, 3, 0]), 'the three turns as agy reported them, the subconversation\'s tokens with them', d.sessions);
  check(!of(d, 'S') && !of(d, 'F') && same(of(d, 'B'), ['work', 44, 1, 0]), 'no row for the subconversation, none for the empty one', d.sessions);
  check(same(of(d, 'C'), ['', 0, 3, 3]), 'no count came: told, and no folder known', d.sessions);
  check(d.runs === 3 && d.turns === 7 && d.noTokens === 3 && d.tokens === 99449 + 44 && d.tokens === d.in + d.out && d.cached === 22114 + 22707 + 22835 && d.in === 24474 + 2642 + 2177 + 2288 + d.cached + 10 + 40 && d.out === 201 + 1 + 4, 'this month: what was read from the cache is part of in', d);
  check(same(d.sessions.map((s) => s.length), [7, 7, 7]) && d.sessions[0][2] === '' && d.sessions[0][5] === at(9) && d.cost === undefined, 'a row as Gemini\'s, no price', d.sessions);
  { const i = d.sessions.findIndex((s) => s[0] === 'A'), c = d.cells.filter((x) => x[1] === i).map((x) => [d.models[x[2]], d.roles[x[3]], ...x.slice(4, 8), x[9]]), sum = d.cells.reduce((s, x) => [s[0] + x[4] + x[6] + x[7], s[1] + x[5]], [0, 0]);
    check(same(sum, [d.in, d.out]) && same(c, [[['gemini-4-helium', 1, 1], '', 24474 + 2642 + 2177 + 2288, 201, 0, 22114 + 22707 + 22835, 4], [['gemini-4-helium', 1, 1], '?', 10, 1, 0, 0, 1]]), 'by model, each call\'s name out of gen_metadata; the subconversation apart', [c, sum]);
    const a = d.cells.find((x) => x[1] === i); check(Math.abs(a[8] - (31581 * 1.5 + 67656 * 0.075 + 201 * 7.5) / 1e6) < 1e-8, 'what it costs', a);
    check(same(d.stats[i], [null, 2288 + 22835, null, 3]), 'compacted and the window not told', d.stats[i]); }
  check(!fs.readdirSync(U).some((f) => fs.readFileSync(path.join(U, f), 'utf8').includes('秘密')), 'no conversation text');
  // the second way comes to the same
  const { readRun, TOOL: its } = require(TOOL);
  for (const id of ['A', 'B', 'C', 'F', 'S']) { const p = fileOf(H, id), x = its.recountFile(p).sum, mine = { in: 0, cached: 0, out: 0, reason: 0 }; for (const m of Object.values(readRun(p).months)) for (const k of Object.keys(mine)) mine[k] += m[k]; check(same(x, mine), 'counted a second way: ' + id, [x, mine]); }
  check(readRun(fileOf(H, 'S')).id === 'A' && readRun(fileOf(H, 'A')).dir === 'my proj', 'whose it is, where it was', readRun(fileOf(H, 'S')));
  r = go(); check(r.read === 0 && r.files === 5, 'nothing new: nothing read', r);
  // what was counted of a subconversation before calls were told apart is still a subconversation's
  { const own = path.join(U, '.own.json'), was = fs.readFileSync(own, 'utf8'), j = JSON.parse(was); for (const x of Object.values(j.files.S.months)) delete x.cells; fs.writeFileSync(own, JSON.stringify(j)); go(); const m = month(DEC);
    check(same(m.cells.filter((x) => m.roles[x[3]] === '?').map((x) => [m.models[x[2]][0], x[4], x[5]]), [['', 10, 1]]), 'a subconversation without its calls', [m.roles, m.cells]); fs.writeFileSync(own, was); go(); }
  let c = compare(), k = read(path.join(U, 'check.json'));
  check(c.ok && c.bad === 0 && c.err === '' && k.v === 1 && k.unread === 0 && same(k.months[DEC], { runs: 4, compared: 4, gone: 0, off: 0, tok: 0 }) && same(k.months[NOV], { runs: 1, compared: 1, gone: 0, off: 0, tok: 0 }), 'compared: agrees', [c, k]);
  check(same(fs.readdirSync(T), []) && shot(path.join(H, '.gemini')) === before, 'comparing leaves nothing either', fs.readdirSync(T));

  // agy is writing: what is new is in the -wal alone, the database itself as it was
  open = conv(H, 'W', [['u', at(0)], ['m', at(1), use(300, 30)]], { open: true });
  const main = () => { const st = fs.statSync(open.file); return [st.size, st.mtimeMs]; }, was = main(), live = shot(path.join(H, '.gemini'));
  check(fs.existsSync(open.file + '-wal') && fs.statSync(open.file + '-wal').size > 0, 'made as meant: a -wal is there', fs.readdirSync(path.dirname(open.file)));
  r = go(); check(r.read === 1 && same(of(month(DEC), 'W'), ['', 330, 1, 0]), 'read while it is open', [r, month(DEC).sessions]);
  check(shot(path.join(H, '.gemini')) === live && same(fs.readdirSync(T), []), 'an open one is left as it was', [live, shot(path.join(H, '.gemini'))]);
  open.add(['m', at(2), use(50, 5)]);
  check(same(main(), was), 'made as meant: only the -wal grew', [was, main()]);
  r = go(); check(r.read === 1 && same(of(month(DEC), 'W'), ['', 385, 1, 0]), 'what is in the -wal alone is seen', [r, month(DEC).sessions]);
  r = go(); check(r.read === 0, 'and not read again after', r);
  open.db.close(); open = null;

  // the two ways do not agree: told, by how much, whichever side it is
  conv(H, 'G', [['u', at(0)], ['m', at(1), use(300, 30)]], { gens: [use(300, 31)] });
  conv(H, 'K', [['u', at(0)], ['m', at(1), use(200, 20)]], { gens: [use(250, 20)] });
  go(); c = compare(); k = read(path.join(U, 'check.json')); const off = read(path.join(U, '.check.json')).off;
  check(c.ok && c.bad === 2 && c.fixed === 0 && k.months[DEC].off === 2 && k.months[DEC].tok === 51 && k.months[DEC].runs === 7 && k.months[NOV].off === 0, 'compared: off, by how much', [c, k]);
  check(same(off.G && off.G[2], [['out', 30, 31]]) && same(off.K && off.K[2], [['in', 200, 250]]), 'which figure', off);

  // cannot be read as measured: failed, no figure made of it, the others are not touched
  const good = [month(NOV), month(DEC)].map((m) => JSON.stringify(Object.assign({}, m, { at: 0 })));
  conv(H, 'D', [['u', at(0)], [15, at(1), meta(at(1), use(500, 50)).subarray(0, 30)]], { gens: [use(500, 50)] });   // a blob cut off
  conv(H, 'E', [['u', at(0)]], { without: ['steps', 'gen_metadata'] });   // another version's: no such tables
  r = go(); check(r.ok === true && r.files === 10 && r.failed === 2 && r.read === 0 && r.status === 0, 'a blob cut off, a table gone: failed', r);
  check(same([month(NOV), month(DEC)].map((m) => JSON.stringify(Object.assign({}, m, { at: 0 }))), good) && !of(month(DEC), 'D') && !of(month(DEC), 'E'), 'no figure of them', month(DEC).sessions);
  r = go(); check(r.failed === 2 && r.read === 0, 'tried again the next time', r);
  c = compare(); k = read(path.join(U, 'check.json'));
  { const now = new Date(), ym = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');   // (no time known of it: the month its file was last written in)
    check(c.ok && c.bad === 3 && k.unread === 1 && k.months[ym].off === (ym === DEC ? 3 : 1) && k.months[ym].tok >= 550, 'compared: the one the other way can read is told off, the other unread', [c, k]); }
  check(same(fs.readdirSync(T), []), 'a failed one leaves no copy', fs.readdirSync(T));
  // each of these is not what was measured
  { const V = path.join(H, 'v'), bad = { 'no time': Buffer.concat([M(3, 'x'), M(9, ...use(5, 1))]), 'a time that is none': Buffer.concat([M(1, N(1, 5)), M(9, ...use(5, 1))]), 'usage a number': Buffer.concat([when(dec), N(9, 5)]), 'usage twice': Buffer.concat([when(dec), M(9, ...use(5, 1)), M(9, ...use(5, 1))]),
      'no input': Buffer.concat([when(dec), M(9, N(1, 7), N(3, 5))]), 'more thinking than output': Buffer.concat([when(dec), M(9, N(2, 5), N(3, 1), N(10, 2))]), 'a count out of all reason': Buffer.concat([when(dec), M(9, N(2, 5e9), N(3, 1))]),
      'a count that is a text': Buffer.concat([when(dec), M(9, M(2, 'x'), N(3, 1))]), 'no metadata': null, 'a wire type there is none of': Buffer.concat([when(dec), M(9, ...use(5, 1)), varint(30 * 8 + 3), Buffer.from([1])]), 'a part cut off': Buffer.concat([when(dec), M(9, N(2, 5), N(3, 1))]).subarray(0, -2) };
    for (const [what, blob] of Object.entries(bad)) {
      const f = path.join(AT(V), 'conversations', 'x.db'); fs.rmSync(f, { force: true }); fs.mkdirSync(path.dirname(f), { recursive: true });
      const db = new Database(f); db.exec('PRAGMA journal_mode=WAL'); db.exec(TABLES.steps); db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (0, 15, ?)').run(blob); db.close();
      let got = null; try { got = readRun(f); } catch (e) { got = 'thrown'; } check(got === 'thrown', 'not read: ' + what, got);
    }
    const f = conv(V, 'ok', [['u', dec], ['m', dec, use(5, 1)]]); check(readRun(f).months[DEC].in === 5 && readRun(f).dir === '', 'read: as measured, with no list of them', readRun(f));
    check(same(fs.readdirSync(T), []), 'none of them leaves a copy', fs.readdirSync(T));
    // written on while it is copied: copied again; on and on: not read, rather than half of it
    const copy = fs.copyFileSync; let left = 1, made = 0; fs.copyFileSync = (a, b) => { copy(a, b); if (a === f) { made++; if (left-- > 0) { const t = new Date(Date.now() + made * 5000); fs.utimesSync(f, t, t); } } };
    try { let got; try { got = readRun(f).months[DEC].in; } catch (e) { got = 'thrown'; } check(got === 5 && made === 2, 'changed while it was copied: copied again', [got, made]);
      left = Infinity; made = 0; try { got = readRun(f); } catch (e) { got = 'thrown'; } check(got === 'thrown' && made === 3 && same(fs.readdirSync(T), []), 'changing all the time: not read', [got, made]); } finally { fs.copyFileSync = copy; } }

  // cleared away since: what it used stays, nothing to compare with
  fs.rmSync(fileOf(H, 'B')); go(); check(month(NOV).tokens === 160 && same(of(month(DEC), 'B'), ['work', 44, 1, 0]), 'a conversation cleared away: what it used stays', month(NOV));
  compare(); k = read(path.join(U, 'check.json')); check(same(k.months[NOV], { runs: 1, compared: 0, gone: 1, off: 0, tok: 0 }), 'compared: gone', k);

  // a copy a killed run left is cleared away after an hour, one of now is another run's
  { const old = path.join(T, 'cc-agy-db-old'), now = path.join(T, 'cc-agy-db-now'); for (const p of [old, now]) { fs.mkdirSync(p); fs.writeFileSync(path.join(p, 'c.db'), 'x'); } const t = new Date(Date.now() - 2 * 3600000); fs.utimesSync(old, t, t);
    go(); check(!fs.existsSync(old) && fs.existsSync(now), 'a copy left behind', fs.readdirSync(T)); fs.rmSync(now, { recursive: true }); }

  // a Node with no SQLite in it: said, in one line, and what was counted stays
  if (process.allowedNodeEnvironmentFlags.has('--no-experimental-sqlite')) {
    const kept = fs.readFileSync(path.join(U, DEC + '.json'), 'utf8'); conv(H, 'N', [['u', at(0)], ['m', at(1), use(7, 1)]]);
    r = go(['--no-experimental-sqlite']); check(r.ok === false && /Node 22\.13/.test(r.error) && r.lines === 1 && r.err === '' && r.status === 1 && fs.readFileSync(path.join(U, DEC + '.json'), 'utf8') === kept, 'no node:sqlite: said', r);
    c = run(['--no-experimental-sqlite', '-e', 'console.log(JSON.stringify(require(' + JSON.stringify(CHECK) + ').checkTool("antigravity", { now: true })))']); check(/"ok":false/.test(c.stdout) && /Node 22\.13/.test(c.stdout) && c.stderr === '', 'no node:sqlite: the comparing says so too', [c.stdout, c.stderr]);
    env.ANTIGRAVITY_CLI_HOME = path.join(H, 'none'); r = go(['--no-experimental-sqlite']); check(r.ok === true && r.files === 0, 'no node:sqlite and no Antigravity: nothing, no error', r); env.ANTIGRAVITY_CLI_HOME = '';
    r = go(); check(r.ok === true && same(of(month(DEC), 'N'), ['', 8, 1, 0]), 'read once there is one', r);
  } else console.log('not checked: this Node cannot be started without its SQLite (--no-experimental-sqlite)');

  // A conversation branched off another (session/fork - the board's 編輯重送): it starts as a copy of the other's steps and
  // gen_metadata rows up to the branch, each still naming the other. As measured on real ones (2026-12-28): P two turns;
  // Q cut off P after its first turn, one turn of its own; R cut off Q after Q's own turn, one more. Each message and
  // each call is counted once, in the conversation that made it - and the other way of counting comes to the same.
  {
    const FK = path.join(H, 'fork'), u1 = use(1000, 10), u2 = use(200, 20, 1000), u3 = use(300, 30, 1000), u4 = use(400, 40, 1300);
    const st = (type, t, u, by) => [type, t, meta(t, u, by)];
    conv(FK, 'FP', [st(14, at(0), null, 'FP'), st(15, at(1), u1, 'FP'), st(14, at(2), null, 'FP'), st(15, at(3), u2, 'FP')], { gens: [gen(u1, ['FP', 'traj-of-FP']), gen(u2, ['FP', 'traj-of-FP'])] });
    conv(FK, 'FQ', [st(14, at(0), null, 'FP'), st(15, at(1), u1, 'FP'), st(14, at(4), null, 'FQ'), st(15, at(5), u3, 'FQ')], { gens: [gen(u1, ['FP', 'traj-of-FP']), gen(u3, ['FQ', 'FP', 'traj-of-FQ'])] });
    conv(FK, 'FR', [st(14, at(0), null, 'FP'), st(15, at(1), u1, 'FP'), st(14, at(4), null, 'FQ'), st(15, at(5), u3, 'FQ'), st(14, at(6), null, 'FR'), st(15, at(7), u4, 'FR')], { gens: [gen(u1, ['FP', 'traj-of-FP']), gen(u3, ['FQ', 'FP', 'traj-of-FQ']), gen(u4, ['FR', 'FQ', 'traj-of-FR'])] });
    // one whose steps name nobody (an agy that writes none) and one whose 20 is a fixed number alone: their own, as ever
    conv(FK, 'FN', [['u', at(8)], ['m', at(9), use(50, 5)]]);
    // a subconversation whose steps name the one it came from (not measured: none here): a step naming one of the file's
    // kin is the file's, as before the branches were told apart - its tokens the top one's, what was sent to it no turn
    conv(FK, 'FS', [st(14, at(10), null, 'FN'), st(15, at(11), use(7, 1), 'FN')], { gens: [gen(use(7, 1), ['FN', 'traj-of-FN'])] });
    listed(FK, { FP: [['file:///c:/w/proj']], FQ: [['file:///c:/w/proj']], FR: [['file:///c:/w/proj']], FN: [['file:///c:/w/proj']], FS: [['file:///c:/w/proj'], 'FN'] });
    env.ANTIGRAVITY_CLI_HOME = FK;
    const was = month(DEC); r = go(); const fm = month(DEC);   // (what was counted of the conversations before stays in the month: the difference is these four)
    check(r.ok === true && r.files === 5 && r.read === 5 && !r.failed, 'branches: read', r);
    check(same([of(fm, 'FP'), of(fm, 'FQ'), of(fm, 'FR'), of(fm, 'FN')], [['proj', 1010 + 1220, 2, 0], ['proj', 1330, 1, 0], ['proj', 1740, 1, 0], ['proj', 55 + 8, 1, 0]]), 'branches: each message and call counted once, where it was made (a subconversation\'s steps naming the one above it: its own)', fm.sessions);
    check(same([fm.turns - was.turns, fm.tokens - was.tokens, fm.noTokens - was.noTokens], [5, 1010 + 1220 + 1330 + 1740 + 55 + 8, 0]), 'branches: the month grew by what was used, not by what was copied', [fm.turns - was.turns, fm.tokens - was.tokens]);
    const cmp = compare(); check(cmp && cmp.ok === true && !Object.keys((read(path.join(U, '.check.json')).off) || {}).some((k) => /^F[PQRNS]$/.test(k)), 'branches: the other way of counting agrees', [cmp, read(path.join(U, '.check.json')).off]);
    // (with the copies counted too this would be 2+2+3 messages and 2230+2340+4080 tokens)
    env.ANTIGRAVITY_CLI_HOME = '';
  }
  conv(path.join(H, 'gh'), 'Z', [['u', at(0)], ['m', at(1), use(30, 3)]]); listed(path.join(H, 'gh'), { Z: [['file:///c:/w/proj']] }); env.ANTIGRAVITY_CLI_HOME = path.join(H, 'gh');
  r = go(); check(r.files === 1 && same(of(month(DEC), 'Z'), ['proj', 33, 1, 0]), 'ANTIGRAVITY_CLI_HOME', [r, month(DEC).sessions]);
  // one that cannot be read, written on in its -wal alone: the comparing sees that too
  open = conv(path.join(H, 'gh'), 'X', [['u', at(0)], [15, at(1), meta(at(1), use(500, 50)).subarray(0, 30)]], { gens: [use(500, 50)], open: true });
  const theirs = () => { const o = read(path.join(U, '.check.json')).off.X; return o && o[2].find((x) => x[0] === 'in'); };
  r = go(); compare(); check(r.failed === 1 && same(theirs(), ['in', 0, 500]), 'compared: one that failed', [r, theirs()]);
  open.gen(use(7, 1)); compare(); check(same(theirs(), ['in', 0, 507]), 'compared: and what came after in its -wal', theirs());
  open.db.close(); open = null;
} finally { if (open) try { open.db.close(); } catch (e) {} fs.rmSync(H, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
