'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/crons.test.js
// The schedules a conversation made (Claude Code's CronCreate), read from its transcript (lib/crons.js), and when a cron
// expression next matches (lib/cronnext.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../lib/crons');
const N = require('../lib/cronnext');

const made = [];
const tmp = () => { const d = tmpDir('sb-crons-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
const iso = (t) => new Date(t).toISOString();
const use = (id, name, input, t, side) => JSON.stringify({ type: 'assistant', isSidechain: !!side, timestamp: iso(t), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, text, t, err, side) => JSON.stringify({ type: 'user', isSidechain: !!side, timestamp: iso(t), message: { role: 'user', content: [Object.assign({ type: 'tool_result', tool_use_id: id, content: text }, err ? { is_error: true } : {})] } });
const carry = (tasks, ended, t) => JSON.stringify({ type: 'attachment', timestamp: iso(t), attachment: Object.assign({ type: 'session_cron_carry', tasks }, ended ? { ended } : {}) });

test('cron expressions: the next minute they match', () => {
  const from = at(2026, 12, 1, 22, 0);
  const n = (e) => { const x = N.next(e, from); return x ? new Date(x) : 0; };
  assert.deepStrictEqual([n('17 7 2 12 *').getDate(), n('17 7 2 12 *').getHours(), n('17 7 2 12 *').getMinutes()], [2, 7, 17]);
  assert.strictEqual(N.next('*/5 * * * *', from), at(2026, 12, 1, 22, 5));
  assert.strictEqual(N.next('0 9 * * 1-5', from), at(2026, 12, 2, 9, 0), 'Wednesday');
  assert.strictEqual(N.next('0 9 * * 0', from), at(2026, 12, 6, 9, 0), 'Sunday as 0');
  assert.strictEqual(N.next('0 9 * * 7', from), at(2026, 12, 6, 9, 0), 'and as 7');
  assert.strictEqual(N.next('30 14 28 2 *', from), at(2027, 2, 28, 14, 30), 'over the year');
  assert.strictEqual(N.next('0 0 1 1 *', from), at(2027, 1, 1, 0, 0));
  // 29 February: the next one can be years off (8 over 2100, which is no leap year)
  assert.strictEqual(N.next('0 9 29 2 *', at(2026, 3, 1, 0, 0)), at(2028, 2, 29, 9, 0));
  assert.strictEqual(N.next('0 9 29 2 *', at(2096, 3, 1, 0, 0)), at(2104, 2, 29, 9, 0));
  for (const bad of ['bad', '0 0 31 2 *', '60 * * * *', '* * *', '@daily', '0 9 * JAN *']) assert.strictEqual(N.next(bad, from), 0, bad);
});

test('cron expressions where the clocks change: the first matching minute after the one asked from, never one before it, and never stuck', () => {
  // Each zone in a process of its own (the time zone is set before anything in it reads a date), with a time limit: a
  // search that went back and forth would never end. Every start around each change of 2026 is checked against a
  // minute-by-minute search. New York's 01:00 comes twice; Chatham's clocks go back from 03:45 to 02:45 (the hour that
  // comes twice crosses an o'clock); Lord Howe's by half an hour.
  const code = "process.env.TZ = process.argv[2]; const N = require(process.argv[1]); const bad = [];" +
    "const off = (t) => new Date(t).getTimezoneOffset(); const fits = (e, m) => { const c = N.parse(e), d = new Date(m); const dom = c.domAny && c.dowAny ? true : c.domAny ? c.dow.has(d.getDay()) : c.dowAny ? c.dom.has(d.getDate()) : c.dom.has(d.getDate()) || c.dow.has(d.getDay()); return c.mon.has(d.getMonth() + 1) && dom && c.hour.has(d.getHours()) && c.min.has(d.getMinutes()); };" +
    "const first = (e, a) => { for (let m = Math.floor(a / 60000) * 60000 + 60000; m < a + 3 * 86400000; m += 60000) if (fits(e, m)) return m; return 0; };" +
    "for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 3600000) if (off(t) !== off(t + 3600000)) for (let a = t - 6 * 3600000; a < t + 6 * 3600000; a += 37 * 60000 + 7000) for (const e of ['* * * * *', '*/20 1-3 * * *', '30 1 * * *', '45 2 * * *', '0 3 * * *', '30 3 * * *', '0 5 * * *', '0 0 * * *', '30 0 * * *', '10 0 5,6,7 * *', '0 0 * * 0']) { const r = N.next(e, a), b = first(e, a); if (!(r > a) || (b ? r !== b : !(r >= a + 3 * 86400000 && fits(e, r)))) bad.push(e + ' ' + new Date(a).toISOString()); }" +
    "process.stdout.write(JSON.stringify({ zone: String(new Date(Date.UTC(2026, 6, 1))), bad: bad.slice(0, 5), count: bad.length }));";
  const run = (zone) => { const r = require('child_process').spawnSync(process.execPath, ['-e', code, require.resolve('../lib/cronnext'), zone], { encoding: 'utf8', timeout: 30000 }); assert.ok(!r.error && r.status === 0, zone + ': ' + (r.error ? r.error.code : r.stderr)); return JSON.parse(r.stdout); };
  for (const [zone, mark] of [['America/New_York', /GMT-0400/], ['Pacific/Chatham', /GMT\+1245/], ['Australia/Lord_Howe', /GMT\+1030/], ['America/Santiago', /GMT-0400/]]) {   // (Santiago: its midnight is not there the night the clocks go on)
    const j = run(zone);
    assert.match(j.zone, mark, 'the zone took: ' + j.zone);
    assert.deepStrictEqual([j.count, j.bad], [0, []], zone);
  }
  // the two that were seen: in Chatham, from the second 02:50, "30 3 * * *" (back and forth for ever, review 2026-12-02);
  // from the first 02:52, "45 2 * * *" is the second 02:45 that night, not the next night's
  const one = (zone, e, a) => { const r = require('child_process').spawnSync(process.execPath, ['-e', "process.env.TZ = process.argv[2]; process.stdout.write(String(require(process.argv[1]).next(process.argv[3], Number(process.argv[4]))))", require.resolve('../lib/cronnext'), zone, e, String(a)], { encoding: 'utf8', timeout: 10000 }); assert.ok(!r.error, e + ' ended'); return Number(r.stdout); };
  assert.strictEqual(one('Pacific/Chatham', '30 3 * * *', Date.UTC(2026, 3, 4, 14, 5)), Date.UTC(2026, 3, 4, 14, 45));
  assert.strictEqual(one('Pacific/Chatham', '45 2 * * *', Date.UTC(2026, 3, 4, 13, 7)), Date.UTC(2026, 3, 4, 14, 0));
});

test('the schedules a transcript holds: what Claude Code carried, then made and cancelled after it; a subagent\'s and failed ones not', () => {
  const d = tmp(), f = path.join(d, 't.jsonl'), t0 = at(2026, 12, 1, 19, 43);
  fs.writeFileSync(f, [
    carry([{ id: 'old00001', cron: '17 20 1 12 *', prompt: '已過的', createdAt: t0 - 3600000, recurring: false }, { id: 'keep0001', cron: '47 21 1 12 *', prompt: '今晚', createdAt: t0, recurring: false }], null, t0),
    carry([{ id: 'keep0001', cron: '47 21 1 12 *', prompt: '今晚', createdAt: t0, recurring: false }], ['old00001'], t0 + 1000),
    use('u1', 'CronCreate', { cron: '17 7 2 12 *', prompt: '明早查信', recurring: false }, t0 + 60000),
    res('u1', 'Scheduled one-shot task 2bc1415f (17 7 2 12 *). Next run: Dec 2 7:17am. Session-only (not written to disk, dies when Claude exits).', t0 + 61000),
    use('u2', 'CronCreate', { cron: '19 8 2 12 *', prompt: '取消的', recurring: false }, t0 + 62000),
    res('u2', [{ type: 'text', text: 'Scheduled one-shot task ec03110b (19 8 2 12 *).' }], t0 + 63000),
    use('u3', 'CronDelete', { id: 'ec03110b' }, t0 + 64000),
    res('u3', 'Cancelled job ec03110b.', t0 + 65000),
    use('u4', 'CronCreate', { cron: '7 * * * *' }, t0 + 66000),
    res('u4', 'Scheduled recurring job 5c14cf9a (Every hour at :07). Auto-expires after 30 days. Use CronDelete to cancel sooner.', t0 + 67000),
    use('u5', 'CronCreate', { cron: '0 6 2 12 *', prompt: '失敗的', recurring: false }, t0 + 68000),
    res('u5', 'Error: too many', t0 + 69000, true),
    use('s1', 'CronCreate', { cron: '0 5 2 12 *', prompt: '子代理的', recurring: false }, t0 + 70000, true),
    res('s1', 'Scheduled one-shot task deadbeef (0 5 2 12 *).', t0 + 71000, false, true),
  ].join('\n') + '\n');
  const st = C.readOn(f, null);
  assert.deepStrictEqual([...st.tasks.keys()].sort(), ['2bc1415f', '5c14cf9a', 'keep0001']);
  // at 22:00 that evening: 21:47 is past (and more than a moment ago); the morning one and the hourly one to come
  const p = C.pending(st, at(2026, 12, 1, 22, 0));
  assert.deepStrictEqual(p.map((x) => [x.id, x.recurring]), [['5c14cf9a', true], ['2bc1415f', false]]);
  assert.strictEqual(p[1].next, at(2026, 12, 2, 7, 17));
  // a minute past its time it may still be about to fire (it waits for the conversation to be idle): still listed; later not
  assert.ok(C.pending(st, at(2026, 12, 2, 7, 18)).some((x) => x.id === '2bc1415f'));
  assert.ok(!C.pending(st, at(2026, 12, 2, 7, 30)).some((x) => x.id === '2bc1415f'));
  // a one-shot one made in the minute its cron names: its time is the next match after that, not this minute
  const g = path.join(d, 'g.jsonl'), made = at(2026, 12, 2, 9, 0) + 30000;
  fs.writeFileSync(g, [use('m1', 'CronCreate', { cron: '0 9 * * *', prompt: 'p', recurring: false }, made), res('m1', 'Scheduled one-shot task 0909aaaa (Every day at 9am).', made), ''].join(String.fromCharCode(10)));
  assert.strictEqual(C.pending(C.readOn(g, null), made + 5 * 60000)[0].next, at(2026, 12, 3, 9, 0));
  // what Claude Code said of it in the line (toolUseResult): its time, as it has it
  const k = path.join(d, 'k.jsonl'), said = JSON.parse(res('k1', 'Scheduled one-shot task 0a0a0a0a (0 9 * * *).', made));
  said.toolUseResult = { id: '0a0a0a0a', recurring: false, durable: false, nextFireAt: at(2026, 12, 2, 9, 0) };
  fs.writeFileSync(k, [use('k1', 'CronCreate', { cron: '0 9 * * *', prompt: 'p' }, made), JSON.stringify(said), ''].join(String.fromCharCode(10)));
  assert.deepStrictEqual(C.pending(C.readOn(k, null), made).map((x) => [x.recurring, x.next]), [[false, at(2026, 12, 2, 9, 0)]], 'its time, and one-shot though the call did not say');
  // a recurring one whose days Claude Code gave (maxAgeMs): those, not 30
  const r7 = path.join(d, 'r7.jsonl'), r7said = JSON.parse(res('r7', 'Scheduled recurring job 7a7a7a7a (Every hour at :07).', t0));
  r7said.toolUseResult = { id: '7a7a7a7a', recurring: true, durable: false, maxAgeMs: 7 * 86400000 };
  fs.writeFileSync(r7, [use('r7', 'CronCreate', { cron: '7 * * * *', prompt: 'p' }, t0), JSON.stringify(r7said), ''].join(String.fromCharCode(10)));
  const s7 = C.readOn(r7, null);
  assert.ok(C.pending(s7, t0 + 6 * 86400000).length === 1 && C.pending(s7, t0 + 8 * 86400000).length === 0, 'kept 7 days, not 30');
  // numbers that are no time ("Infinity", a string, below 0): none - a one-shot one is not kept for ever, a recurring one has its 30 days
  const inf = path.join(d, 'inf.jsonl'), infOne = JSON.parse(res('i1', 'Scheduled one-shot task 1f1f1f1f (0 9 2 12 *).', t0)), infRec = JSON.parse(res('i2', 'Scheduled recurring job 2f2f2f2f (Every hour at :07).', t0));
  infOne.toolUseResult = { id: '1f1f1f1f', recurring: false, nextFireAt: 'Infinity' };
  infRec.toolUseResult = { id: '2f2f2f2f', recurring: true, maxAgeMs: 'Infinity' };
  fs.writeFileSync(inf, [use('i1', 'CronCreate', { cron: '0 9 2 12 *', prompt: 'p', recurring: false }, t0), JSON.stringify(infOne), use('i2', 'CronCreate', { cron: '7 * * * *', prompt: 'p' }, t0), JSON.stringify(infRec), carry([{ id: '3f3f3f3f', cron: '7 * * * *', prompt: 'p', createdAt: 'Infinity', recurring: true, maxAgeMs: -5 }], null, t0 + 1000), ''].join(String.fromCharCode(10)));
  const sInf = C.readOn(inf, null);
  assert.deepStrictEqual([...sInf.tasks.values()].map((x) => [x.id, x.createdAt, x.maxAgeMs]), [['3f3f3f3f', t0 + 1000, 0]], 'a carry: the whole of it; no time it was made - the line\'s');
  assert.ok(C.pending(sInf, t0 + 29 * 86400000).length === 1 && C.pending(sInf, t0 + 31 * 86400000).length === 0, 'and its days end');
  // what is kept always ends: one with no time to count from at all (a carry line with no timestamp) is not kept, a
  // one-shot or a recurring one - counted from now, "7 * * * *" would have a time to come for ever (review 2026-12-02)
  const nt = path.join(d, 'nt.jsonl');
  fs.writeFileSync(nt, JSON.stringify({ type: 'attachment', attachment: { type: 'session_cron_carry', tasks: [{ id: 'o1o1o1o1', cron: '7 * * * *', prompt: 'p', createdAt: 'Infinity', recurring: false }, { id: 'o2o2o2o2', cron: '0 9 2 12 *', prompt: 'p', createdAt: -5, recurring: false }, { id: 'r1r1r1r1', cron: '7 * * * *', prompt: 'p', recurring: true }] } }) + String.fromCharCode(10));
  const sNt = C.readOn(nt, null);
  assert.deepStrictEqual([...sNt.tasks.keys()], ['o1o1o1o1', 'o2o2o2o2', 'r1r1r1r1'], 'read');
  for (const later of [0, 400 * 86400000]) assert.deepStrictEqual(C.pending(sNt, t0 + later), [], 'not kept, ' + later);
  // a carry written again and again (each time the conversation is resumed - the board waking it is one), the time it was
  // made missing each time: counted from the first line, not moved on by each - its days end (review 2026-12-02)
  const rc = path.join(d, 'rc.jsonl'), rcLine = (day) => carry([{ id: 'r9r9r9r9', cron: '7 * * * *', prompt: 'p', recurring: true }], null, t0 + day * 86400000);
  fs.writeFileSync(rc, rcLine(0) + String.fromCharCode(10));
  let sRc = C.readOn(rc, null);
  for (const day of [25, 50, 75]) { fs.appendFileSync(rc, rcLine(day) + String.fromCharCode(10)); sRc = C.readOn(rc, sRc); }
  assert.strictEqual(sRc.tasks.get('r9r9r9r9').createdAt, t0, 'from the first line it was seen in');
  assert.ok(C.pending(sRc, t0 + 29 * 86400000).length === 1 && C.pending(sRc, t0 + 76 * 86400000).length === 0, 'its 30 days from then');
  // the same carry read anew (the board restarted): the same
  assert.strictEqual(C.readOn(rc, null).tasks.get('r9r9r9r9').createdAt, t0);
  // a time it was made after its own line, or years ahead (a clock that was wrong): not one to count from
  const fu = path.join(d, 'fu.jsonl');
  fs.writeFileSync(fu, [carry([{ id: 'f1f1f1f1', cron: '7 * * * *', prompt: 'p', createdAt: at(2099, 1, 1, 0, 0), recurring: true }], null, t0), JSON.stringify({ type: 'attachment', timestamp: iso(at(2099, 1, 1, 0, 0)), attachment: { type: 'session_cron_carry', tasks: [{ id: 'f2f2f2f2', cron: '7 * * * *', prompt: 'p', recurring: true }] } }), ''].join(String.fromCharCode(10)));
  const sFu = C.readOn(fu, null);
  assert.deepStrictEqual(C.pending(sFu, t0).map((x) => x.id), [], 'the line ahead of now: not kept');
  fs.writeFileSync(fu, carry([{ id: 'f1f1f1f1', cron: '7 * * * *', prompt: 'p', createdAt: at(2099, 1, 1, 0, 0), recurring: true }], null, t0) + String.fromCharCode(10));
  assert.deepStrictEqual(C.readOn(fu, null).tasks.get('f1f1f1f1').createdAt, t0, 'a time after its own line: the line\'s');
  fs.writeFileSync(inf, [use('i1', 'CronCreate', { cron: '0 9 2 12 *', prompt: 'p', recurring: false }, t0), JSON.stringify(infOne), use('i2', 'CronCreate', { cron: '7 * * * *', prompt: 'p' }, t0), JSON.stringify(infRec), ''].join(String.fromCharCode(10)));
  const sInf3 = C.readOn(inf, null);
  assert.deepStrictEqual([...sInf3.tasks.values()].map((x) => [x.id, x.nextAt, x.maxAgeMs]), [['1f1f1f1f', 0, 0], ['2f2f2f2f', 0, 0]]);
  assert.deepStrictEqual(C.pending(sInf3, at(2026, 12, 2, 12, 0)).map((x) => x.id), ['2f2f2f2f'], 'the one-shot one past its time (worked out, not "Infinity"): not kept');
  assert.deepStrictEqual(C.pending(sInf3, t0 + 31 * 86400000).map((x) => x.id), [], 'the recurring one: its 30 days');
  // a recurring one: not after its 30 days
  assert.ok(!C.pending(st, t0 + 31 * 86400000).some((x) => x.id === '5c14cf9a'));
  // a recurring one just past its minute: the next shown is the one to come, not the one just gone
  assert.strictEqual(C.pending(st, at(2026, 12, 1, 22, 7) + 30000).find((x) => x.id === '5c14cf9a').next, at(2026, 12, 1, 23, 7));
  // read on: only what was added; a carry is the whole of what is held
  const before = st.pos;
  fs.appendFileSync(f, carry([{ id: 'zzzz0001', cron: '0 12 2 12 *', prompt: 'x', createdAt: t0, recurring: false }], null, t0 + 80000) + '\n');
  const st2 = C.readOn(f, st);
  assert.ok(st2.pos > before);
  assert.deepStrictEqual([...st2.tasks.keys()], ['zzzz0001']);
  // a line still being written is kept for the next read
  fs.appendFileSync(f, use('u9', 'CronCreate', { cron: '0 13 2 12 *', prompt: 'y', recurring: false }, t0 + 90000) + '\n' + res('u9', 'Scheduled one-shot task 9a9a9a9a (0 13 2 12 *).', t0 + 91000).slice(0, 40));
  C.readOn(f, st2);
  assert.ok(!st2.tasks.has('9a9a9a9a'));
  fs.appendFileSync(f, res('u9', 'Scheduled one-shot task 9a9a9a9a (0 13 2 12 *).', t0 + 91000).slice(40) + '\n');
  C.readOn(f, st2);
  assert.ok(st2.tasks.has('9a9a9a9a'), 'the rest of the line read: taken');
  // no transcript: nothing
  assert.deepStrictEqual(C.pending(C.readOn(path.join(d, 'none.jsonl'), null)), []);
});

test('a big transcript is read a piece at a time: lines across the pieces, characters of several bytes cut nowhere', () => {
  const d = tmp(), f = path.join(d, 'big.jsonl'), t0 = at(2026, 12, 1, 19, 43);
  // 3 MB of lines in Chinese (3 bytes a character), the first piece of 2 MB ending inside one of them
  const filler = JSON.stringify({ type: 'user', message: { role: 'user', content: '排程'.repeat(200000) } });
  fs.writeFileSync(f, [filler, filler, use('b1', 'CronCreate', { cron: '0 9 2 12 *', prompt: '早上查信', recurring: false }, t0), filler, res('b1', 'Scheduled one-shot task b1b1b1b1 (0 9 2 12 *).', t0 + 1000), ''].join('\n'));
  assert.ok(fs.statSync(f).size > 3 * 1024 * 1024);
  const st = C.readOn(f, null);
  assert.strictEqual(st.pos, fs.statSync(f).size);
  assert.deepStrictEqual(C.pending(st, at(2026, 12, 1, 22, 0)).map((x) => [x.id, x.prompt, x.next]), [['b1b1b1b1', '早上查信', at(2026, 12, 2, 9, 0)]]);
  // a line too long to be one of ours is passed over, whether its end comes in a later piece or in the same one; the
  // lines after it are read
  const was = C._longLine(1000);
  try {
    for (const cut of [false, true]) {
      const g = path.join(d, 'long' + cut + '.jsonl'), long = use('l1', 'CronCreate', { cron: '0 8 2 12 *', prompt: 'x'.repeat(3000), recurring: false }, t0);
      fs.writeFileSync(g, [long, res('l1', 'Scheduled one-shot task 11111111 (0 8 2 12 *).', t0 + 1000), use('l2', 'CronCreate', { cron: '0 10 2 12 *', prompt: '短的', recurring: false }, t0 + 2000), res('l2', 'Scheduled one-shot task 22222222 (0 10 2 12 *).', t0 + 3000), ''].join('\n'));
      let s2 = null;
      if (cut) { const all = fs.readFileSync(g), h = path.join(d, 'half' + cut + '.jsonl'); fs.writeFileSync(h, all.subarray(0, 600)); s2 = C.readOn(h, null); fs.writeFileSync(h, all); s2 = C.readOn(h, s2); }
      else s2 = C.readOn(g, null);
      assert.deepStrictEqual([...s2.tasks.keys()], ['22222222'], 'cut: ' + cut);
    }
  } finally { C._longLine(was); }
});
