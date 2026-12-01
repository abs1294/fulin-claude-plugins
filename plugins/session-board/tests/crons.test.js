'use strict';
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
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-crons-')); made.push(d); return d; };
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
