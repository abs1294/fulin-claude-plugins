#!/usr/bin/env node
// Codex limits gathering (2026-12-19): rollout rate_limits -> codex-limits.json,
// and the pluggable provider modules around it. Run: node hooks/tests/codex-limits.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CL = require('../codex-limits');
const PL = require('../provider-limits');

const now = Date.now();
const line = (rl, atMs = now - 60000) => JSON.stringify({ timestamp: new Date(atMs).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: {}, rate_limits: rl } });
const rl = (five, seven, more = {}) => Object.assign({ limit_id: 'codex', plan_type: 'plus',
  primary: five === null ? null : { used_percent: five, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 },
  secondary: seven === null ? null : { used_percent: seven, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 345600 },
  credits: { has_credits: true, unlimited: false, balance: '12.5' }, rate_limit_reached_type: null }, more);

test('figures: 5h/7d picked by window length, plan and credits kept', () => {
  const f = CL.figures(rl(42, 18), now);
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(f.seven_day.used_percentage, 18);
  assert.strictEqual(f.plan, 'plus');
  assert.strictEqual(f.credits.balance, 12.5, 'a numeric-string balance is kept as its number (one type out)');
  assert.deepStrictEqual(f.windows.map((w) => w.window_minutes), [300, 10080]);
});

test('figures: weekly-only plan (primary is the week), old resets_in_seconds', () => {
  const f = CL.figures({ limit_id: 'codex', primary: { used_percent: 10, window_minutes: 10080, resets_in_seconds: 7200 }, secondary: null }, now);
  assert.strictEqual(f.five_hour, null);
  assert.strictEqual(f.seven_day.used_percentage, 10);
  assert.strictEqual(f.seven_day.resets_at, Math.round(now / 1000) + 7200);
});

test('figures: another model bucket and garbage yield nothing', () => {
  assert.strictEqual(CL.figures(rl(0, 0, { limit_id: 'codex_spark' }), now), null);
  assert.strictEqual(CL.figures(null, now), null);
  assert.strictEqual(CL.figures({ primary: { used_percent: 'x', window_minutes: 300 } }, now), null);
});

test('figures: credits/reached with no windows is still figures; ms resets and numeric stamps read (review 2026-12-20)', () => {
  const creditsOnly = CL.figures({ limit_id: 'codex', primary: null, secondary: null,
    credits: { has_credits: false, unlimited: false, balance: 0 }, rate_limit_reached_type: null }, now);
  assert.deepStrictEqual([creditsOnly.windows, creditsOnly.credits.balance], [[], 0], 'a credits-only plan is not nothing');
  const reachedOnly = CL.figures({ limit_id: 'codex', primary: null, secondary: null,
    credits: { has_credits: false, unlimited: false, balance: null }, rate_limit_reached_type: 'primary' }, now);
  assert.strictEqual(reachedOnly.reached, 'primary');
  const noCredits = CL.figures({ limit_id: 'codex', primary: null, secondary: null,
    credits: { has_credits: false, unlimited: false, balance: null }, rate_limit_reached_type: null }, now);
  assert.strictEqual(noCredits, null,
    'hasCredits:false/balance:null is an account that never bought add-on credits -- no figures, not exhaustion (review 2026-12-21)');
  assert.strictEqual(CL.figures({ limit_id: 'codex', primary: null, secondary: null,
    credits: {}, rate_limit_reached_type: null }, now), null,
    'a credits object saying nothing at all is still nothing');
  const msReset = CL.figures({ limit_id: 'codex', secondary: null,
    primary: { used_percent: 42, window_minutes: 300, resets_at: now + 3600000 } }, now);
  assert.strictEqual(msReset.five_hour.resets_at, Math.round((now + 3600000) / 1000), 'a millisecond resets_at is read as milliseconds, not dropped');
  const numeric = JSON.stringify({ timestamp: now - 60000, type: 'event_msg',
    payload: { type: 'token_count', info: {}, rate_limits: rl(42, 18) } });
  assert.strictEqual(CL.fromText(numeric, now).at, now - 60000, 'an epoch-ms timestamp is a stamp, not garbage');
});

test('fromText: newest token_count snapshot wins, other lines ignored', () => {
  const text = [line(rl(10, 5), now - 3600000), '{"type":"response_item","payload":{"type":"message","content":"rate_limits token_count"}}',
    'not json "rate_limits" "token_count"', line(rl(42, 18), now - 60000)].join('\n');
  const f = CL.fromText(text);
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(f.at, now - 60000);
});

test('gather + refresh: newest log snapshot written to the interface file', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const d0 = new Date(), dir = path.join(home, 'sessions', String(d0.getUTCFullYear()), String(d0.getUTCMonth() + 1).padStart(2, '0'), String(d0.getUTCDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-old.jsonl'), line(rl(10, 5), now - 3600000) + '\n');
  fs.writeFileSync(path.join(dir, 'rollout-new.jsonl'), '{"timestamp":"x"}\n' + line(rl(42, 18)) + '\n');
  const file = path.join(home, 'codex-limits.json');
  const r = await CL.refresh({ home, file });
  assert.strictEqual(r.ok, true);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.v, 1);
  assert.strictEqual(j.five_hour.used_percentage, 42);
  assert.strictEqual(j.seven_day.used_percentage, 18);
  const again = await CL.refresh({ home, file });
  assert.strictEqual(again.asked, false, 'within 30s: not gathered again');
});

test('refresh with no Codex logs: said, no figures invented', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-none-'));
  const r = await CL.refresh({ home, file: path.join(home, 'x.json') });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /找不到 Codex 的額度紀錄/);
});

test('provider modules: registry shape, copilot/gemini unknown with reason', async () => {
  assert.deepStrictEqual(PL.providers.map((p) => p.id), ['claude', 'codex', 'copilot', 'gemini', 'antigravity']);
  for (const p of PL.providers) { assert.strictEqual(typeof p.collect, 'function'); assert.ok(p.unknownReason); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-limits-'));
  for (const id of ['copilot', 'gemini']) {
    const r = await PL.refreshProvider(id, { dir });
    assert.strictEqual(r.ok, false);
    const j = JSON.parse(fs.readFileSync(path.join(dir, id + '-limits.json'), 'utf8'));
    assert.ok(j.unknown.length > 5, id + ' unknown reason written');
    assert.strictEqual(j.at, undefined);
  }
  assert.strictEqual((await PL.refreshProvider('nope', { dir })).ok, false);
});


test('gather scans every candidate log: the newest snapshot by at wins, no early break (2026-12-19 review)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-scan-'));
  const a = path.join(home, 'rollout-a.jsonl'), b = path.join(home, 'rollout-b.jsonl');
  // a's snapshot is fresh (< 5 min) but b's is newer: the old early break kept a's
  fs.writeFileSync(a, line(rl(10, 5), now - 120000) + '\n');
  fs.writeFileSync(b, line(rl(42, 18), now - 60000) + '\n');
  const f = CL.gather({ files: [a, b], now: () => now });
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(f.at, now - 60000);
  assert.ok(CL.MAX_FILES >= 48 && CL.TAIL_MAX_BYTES >= 8 * 1024 * 1024, 'scan bounds are the widened ones');
});

test('logs: only recent date folders are scanned (2026-12-19 review)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-logs-'));
  const put = (when, name) => {
    const d = new Date(when), dir = path.join(home, 'sessions', String(d.getUTCFullYear()),
      String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), line(rl(1, 1), when) + '\n');
    return path.join(dir, name);
  };
  const recent = put(now - 86400000, 'rollout-recent.jsonl');
  put(now - 60 * 86400000, 'rollout-ancient.jsonl');
  fs.mkdirSync(path.join(home, 'sessions', 'junk'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', 'junk', 'rollout-junk.jsonl'), line(rl(2, 2)) + '\n');
  assert.deepStrictEqual(CL.logs(home, now), [recent]);
});

test('fromText: a future-stamped snapshot is refused, an older true one stands (2026-12-19 review)', () => {
  const text = [line(rl(42, 18), now - 60000), line(rl(99, 99), now + 3600000)].join('\n');
  const f = CL.fromText(text, now);
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(CL.fromText(line(rl(99, 99), now + 3600000), now), null);
});

test('figures: duplicate windows keep the highest; plan/reached/credits are capped and typed', () => {
  const f = CL.figures({ limit_id: 'codex', plan_type: 'p'.repeat(100),
    primary: { used_percent: 30, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 },
    secondary: { used_percent: 80, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 },
    rate_limit_reached_type: 'r'.repeat(200),
    credits: { has_credits: 1, unlimited: 0, balance: 'b'.repeat(100) } }, now);
  assert.strictEqual(f.windows.length, 1);
  assert.strictEqual(f.five_hour.used_percentage, 80, 'the higher duplicate, not the last');
  assert.strictEqual(f.plan.length, 40);
  assert.strictEqual(f.reached.length, 80);
  // third review: a non-numeric balance was not reported (null), however long
  assert.deepStrictEqual([f.credits.has_credits, f.credits.unlimited, f.credits.balance], [true, false, null]);
  const g = CL.figures(rl(10, 5, { credits: { has_credits: true, balance: { evil: 1 } } }), now);
  assert.strictEqual(g.credits.balance, null, 'a balance of the wrong type is not kept');
});

test('codexHome: CODEX_HOME resolves the same whoever asks (2026-12-19 review)', () => {
  assert.strictEqual(CL.codexHome({}), path.join(os.homedir(), '.codex'));
  assert.strictEqual(CL.codexHome({ CODEX_HOME: '  ' }), path.join(os.homedir(), '.codex'));
  assert.strictEqual(CL.codexHome({ CODEX_HOME: '~/cx' }), path.join(os.homedir(), 'cx'));
  assert.strictEqual(CL.codexHome({ CODEX_HOME: 'relative/cx' }), path.join(os.homedir(), 'relative/cx'),
    'relative is from home, never from the asker cwd');
  assert.strictEqual(CL.codexHome({ CODEX_HOME: '/abs/cx' }), '/abs/cx');
});

test('fromFile reads backwards in segments when the tail has no snapshot', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-seg-'));
  const f = path.join(home, 'rollout-big.jsonl');
  fs.writeFileSync(f, line(rl(42, 18)) + '\n' + ('x'.repeat(500) + '\n').repeat(20));
  const got = CL.fromFile(f, now, { tailBytes: 1024, tailMaxBytes: 16384 });
  assert.strictEqual(got.five_hour.used_percentage, 42);
  assert.strictEqual(CL.fromFile(f, now, { tailBytes: 1024, tailMaxBytes: 2048 }), null, 'bounded: past the cap, nothing');
});

test('gather cost: small first tail, doubling segments, floor skips parses not snapshots (review 2026-12-20)', () => {
  assert.ok(CL.TAIL_BYTES <= 256 * 1024, 'first tail segment is small: 48 logs are not 96 MB a gathering');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-cost-'));
  const filler = ('x'.repeat(1023) + '\n').repeat(400);   // ~400 KB with no snapshot
  // snapshot beyond the first tail segment: the doubled second segment reaches it
  const deep = path.join(home, 'rollout-deep.jsonl');
  fs.writeFileSync(deep, line(rl(42, 18)) + '\n' + filler);
  assert.strictEqual(CL.fromFile(deep, now).five_hour.used_percentage, 42, 'doubling segments still find it');
  // a valid snapshot no newer than the floor ends the read: nothing beats the floor here
  assert.strictEqual(CL.fromFile(deep, now, { floor: now }), null, 'floor: older snapshot does not win');
  // out-of-order lines: the newest by at still wins, floor or not -- a line
  // stamped newer than the best is parsed, not skipped by its position
  const a = path.join(home, 'rollout-a.jsonl'), b = path.join(home, 'rollout-b.jsonl');
  fs.writeFileSync(a, line(rl(42, 18), now - 60000) + '\n');
  fs.writeFileSync(b, [line(rl(77, 18), now - 30000), line(rl(10, 5), now - 3600000)].join('\n') + '\n');
  const f = CL.gather({ files: [a, b], now: () => now });
  assert.deepStrictEqual([f.five_hour.used_percentage, f.at], [77, now - 30000],
    'the out-of-order newer snapshot in the second log still wins');
  assert.strictEqual(CL.fromText([line(rl(77, 18), now - 30000), line(rl(10, 5), now - 3600000)].join('\n'), now).five_hour.used_percentage, 77,
    'fromText keeps newest-by-at, not last-in-file');
});

test('refresh: old figures standing is ok with a note; a future tried does not bypass the throttle', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-old-'));
  const file = path.join(home, 'codex-limits.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 3600000, plan: 'plus', tried: now - 3600000,
    windows: [{ used_percentage: 42, resets_at: Math.floor(now / 1000) + 3600, window_minutes: 300 }] }));
  const r = await CL.refresh({ home, file });   // no logs: nothing new found
  assert.deepStrictEqual([r.ok, r.asked], [true, true]);
  assert.match(r.note, /上次的數字/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).at, now - 3600000, 'old figures not wiped');
  // tried stamped ahead of this clock: still throttled, not a free gathering
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 60000, tried: Date.now() + 60000, windows: [] }));
  const t = await CL.refresh({ home, file });
  assert.deepStrictEqual([t.ok, t.asked], [true, false]);
  assert.strictEqual(CL.throttled({ tried: now + 60000 }, now), true);
  assert.strictEqual(CL.throttled({ tried: now + 3600000 }, now), false, 'absurdly far ahead: a gathering may repair it');
  const AL = require('../account-limits');
  assert.strictEqual(AL.throttled({ tried: now + 60000 }, now), true, 'the Claude gatherer throttles the same way');
});

test('refresh: figures that cannot be written are an error, not a success', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-nowrite-'));
  const dirAsFile = path.join(home, 'a-directory');
  fs.mkdirSync(dirAsFile);
  const r = await CL.refresh({ home, file: dirAsFile });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /寫不進去/);
});

test('kick claims before spawning: a burst spawns one gatherer, and --ask gathers the claim', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-kick-'));
  const d0 = new Date(), dir = path.join(home, 'sessions', String(d0.getUTCFullYear()),
    String(d0.getUTCMonth() + 1).padStart(2, '0'), String(d0.getUTCDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-a.jsonl'), line(rl(42, 18)) + '\n');
  const file = path.join(home, 'codex-limits.json');
  let spawned = 0;
  const fakeSpawn = () => { spawned++; return { on() { return this; }, unref() {} }; };
  assert.strictEqual(CL.kick({ file, home, spawn: fakeSpawn }), true);
  assert.strictEqual(CL.kick({ file, home, spawn: fakeSpawn }), false, 'the claim is on disk: no second spawn');
  assert.strictEqual(spawned, 1);
  const claimed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(claimed.kick_at && claimed.next > Date.now(), 'next/kick_at written before spawning');
  assert.strictEqual(await CL.main({ home, file }), true, 'the claimed gathering runs despite next');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.five_hour.used_percentage, 42);
  assert.strictEqual(j.kick_at, undefined, 'the claim is spent');
  assert.strictEqual(CL.kick({ file, home, spawn: fakeSpawn }), false, 'gathered just now: not due');
});

test('provider refresh: 30s throttle, old figures kept with a note, refreshAll shares no file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-throttle-'));
  const r1 = await PL.refreshProvider('copilot', { dir });
  assert.deepStrictEqual([r1.ok, r1.asked], [false, true]);
  const r2 = await PL.refreshProvider('copilot', { dir });
  assert.deepStrictEqual([r2.ok, r2.asked], [false, false], 'within 30s: not gathered again');
  assert.match(r2.error, /AI Credits/);
  // older figures standing when collect finds nothing: kept, ok with a note
  const file = path.join(dir, 'copilot-limits.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 3600000, tried: now - 3600000, plan: 'free',
    windows: [{ used_percentage: 10, resets_at: Math.floor(now / 1000) + 3600, window_minutes: 300 }] }));
  const r3 = await PL.refreshProvider('copilot', { dir });
  assert.deepStrictEqual([r3.ok, r3.asked], [true, true]);
  assert.match(r3.note, /上次的數字/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).at, now - 3600000);
  // refreshAll: o.file is one provider's, never every provider's
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-all-'));
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-empty-'));
  const shared = path.join(dir2, 'shared.json');
  const all = await PL.refreshAll({ dir: dir2, file: shared, home: emptyHome, agyBin: path.join(emptyHome, 'no-agy') });   // (no real agy is run: a path with nothing at it)
  assert.strictEqual(fs.existsSync(shared), false, 'the shared file was never written');
  for (const id of ['codex', 'copilot', 'gemini', 'antigravity']) {
    assert.ok(fs.existsSync(path.join(dir2, id + '-limits.json')), id + ' has its own file');
    assert.ok(all.providers[id], id + ' reported');
  }
  assert.strictEqual(PL.fileFor('../evil', dir2), null, 'provider id is a whitelist, not a path');
  assert.strictEqual(PL.fileFor('codex', dir2), path.join(dir2, 'codex-limits.json'));
});

test('second review D/H: future at in the interface file heals; kept figures carry a note', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-future-'));
  const d0 = new Date(), dir = path.join(home, 'sessions', String(d0.getUTCFullYear()), String(d0.getUTCMonth() + 1).padStart(2, '0'), String(d0.getUTCDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-a.jsonl'), line(rl(42, 18)) + '\n');
  const file = path.join(home, 'codex-limits.json');
  // future figures + a fresh tried: refresh must repair, not throttle over them
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now + 3600000, tried: now, plan: 'plus',
    windows: [{ used_percentage: 99, resets_at: Math.floor(now / 1000) + 3600, window_minutes: 300 }] }));
  const r = await CL.refresh({ home, file });
  assert.deepStrictEqual([r.ok, r.asked], [true, true], 'future at does not freeze the file');
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).five_hour.used_percentage, 42, 'real figures replace the future ones');
  // future figures and nothing to gather: honest empty, not future figures kept
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-future2-'));
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now + 3600000, tried: now - 3600000, windows: [] }));
  const r2 = await CL.refresh({ home: emptyHome, file });
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).at, undefined, 'future at dropped');
  // gathering finds only an older snapshot: ok, with a note saying old figures stand
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 60000, tried: now - 3600000, plan: 'plus',
    windows: [{ used_percentage: 42, resets_at: Math.floor(now / 1000) + 3600, window_minutes: 300 }] }));
  const r3 = await CL.refresh({ home, file });
  assert.strictEqual(r3.ok, true);
  assert.match(r3.note || '', /上次的數字/, 'kept figures are said as kept, not as freshly found');
  // throttled with figures older than the last gathering: note says so
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 3600000, tried: Date.now(), windows: [] }));
  const r4 = await CL.refresh({ home, file });
  assert.deepStrictEqual([r4.ok, r4.asked], [true, false]);
  assert.match(r4.note || '', /上次的數字/);
});

test('second review G/I/J: running duplicate first, drive-relative CODEX_HOME, monthly log scan', () => {
  const sec = Math.floor(now / 1000);
  const f = CL.figures({ limit_id: 'codex', plan_type: ' Plus ',
    primary: { used_percent: 100, window_minutes: 300, resets_at: sec - 10 },
    secondary: { used_percent: 40, window_minutes: 300, resets_at: sec + 3600 } }, now);
  assert.strictEqual(f.five_hour.used_percentage, 40, 'over duplicate does not shadow the running one');
  assert.strictEqual(f.plan, 'plus', 'plan normalized at gather time');
  // drive-relative and root-relative Windows forms
  assert.strictEqual(CL.codexHome({ CODEX_HOME: 'C:cx' }, 'C:\\Users\\x'), 'C:\\Users\\x\\cx');
  assert.strictEqual(CL.codexHome({ CODEX_HOME: 'D:cx' }, 'C:\\Users\\x'), 'D:\\cx');
  assert.strictEqual(CL.codexHome({ CODEX_HOME: '\\cx' }, 'C:\\Users\\x'), 'C:\\cx');
  assert.strictEqual(CL.codexHome({ CODEX_HOME: 'C:\\cx' }, 'C:\\Users\\x'), 'C:\\cx');
  assert.strictEqual(CL.codexHome({ CODEX_HOME: '\\\\srv\\share\\cx' }, 'C:\\Users\\x'), '\\\\srv\\share\\cx');
  // a monthly window's snapshot 20 days old is inside the scan; 40 days is not
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-month-'));
  const put = (when, name) => {
    const d = new Date(when), dir = path.join(home, 'sessions', String(d.getUTCFullYear()),
      String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), line(rl(1, 1), when) + '\n');
    return path.join(dir, name);
  };
  const monthly = put(now - 20 * 86400000, 'rollout-monthly.jsonl');
  put(now - 40 * 86400000, 'rollout-ancient.jsonl');
  assert.deepStrictEqual(CL.logs(home, now), [monthly], '31-day scan covers a monthly window');
  assert.strictEqual(CL.LOG_DAYS, 31);
});

test('second review K: kick spawn failure clears the claim; lock contention retries', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-kickfail-'));
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const file = path.join(home, 'codex-limits.json');
  const boom = () => { throw new Error('spawn EINVAL'); };
  assert.strictEqual(CL.kick({ file, home, spawn: boom }), false, 'spawn threw: kick reports false');
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(after.kick_at, undefined, 'claim cleared after spawn failure');
  assert.strictEqual(after.next, undefined, 'next restored: gathering not held off');
  // async spawn error also clears
  let onError = null;
  const asyncBoom = () => ({ on(ev, cb) { if (ev === 'error') onError = cb; return this; }, unref() {} });
  assert.strictEqual(CL.kick({ file, home, spawn: asyncBoom }), true);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).kick_at, 'claim on disk');
  onError(new Error('spawn ENOENT'));
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).kick_at, undefined, 'async error clears the claim');
  // a lock held briefly by a live process: kick retries and claims once free
  // (a child removes it -- kick's retry sleep blocks this process's timers).
  // The child says it is up (ready file) before the clock starts: spawning
  // node can take longer than the old 200 ms retry window on a loaded
  // machine, and the test flaked on the spawn, not on the lock (third
  // review, K). The window itself is a second now.
  let spawned = 0;
  const okSpawn = () => { spawned++; return { on() { return this; }, unref() {} }; };
  fs.writeFileSync(file + '.kick', String(process.ppid));
  const ready = path.join(home, 'lock-child-ready');
  require('child_process').spawn(process.execPath,
    ['-e', 'const fs=require("fs");fs.writeFileSync(process.argv[2],"1");setTimeout(() => { try { fs.unlinkSync(process.argv[1]); } catch (e) {} }, 60)', file + '.kick', ready],
    { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 200 && !fs.existsSync(ready); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  assert.ok(fs.existsSync(ready), 'the lock child is up before kick starts waiting');
  assert.strictEqual(CL.kick({ file, home, spawn: okSpawn }), true, 'kick waited out the brief lock');
  assert.strictEqual(spawned, 1);
});

test('second review L/D/H: generic collect contract enforced, older collect kept with note', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-contract-'));
  const file = path.join(dir, 'copilot-limits.json');
  const good = { at: now - 60000, plan: ' Free ', windows: [{ window_minutes: 300, used_percentage: 42, resets_at: Math.floor(now / 1000) + 3600 }] };
  let r = await PL.refreshProvider('copilot', { dir, collect: () => good });
  assert.strictEqual(r.ok, true);
  let j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual([j.plan, j.five_hour.used_percentage], ['free', 42], 'plan normalized, figures written');
  // garbage collects count as finding nothing: old figures stand with a note
  for (const bad of [
    () => Promise.resolve(good),
    () => ({ at: now + 3600000, windows: good.windows }),
    () => ({ at: now, windows: 'nope' }),
    () => ({ at: now, windows: [{ window_minutes: 300, used_percentage: 9999, resets_at: Math.floor(now / 1000) + 3600 }] }),
    () => ({ windows: good.windows }),
    () => { throw new Error('boom'); },
  ]) {
    fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 60000, tried: now - 3600000, plan: 'free', windows: good.windows }));
    r = await PL.refreshProvider('copilot', { dir, collect: bad });
    assert.strictEqual(r.ok, true, 'old figures stand');
    assert.match(r.note || '', /上次的數字/);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).at, now - 60000, 'not overwritten by garbage');
  }
  // an older collect does not replace newer figures
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 60000, tried: now - 3600000, plan: 'free', windows: good.windows }));
  r = await PL.refreshProvider('copilot', { dir, collect: () => Object.assign({}, good, { at: now - 3600000 }) });
  assert.match(r.note || '', /上次的數字/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).at, now - 60000);
  // future at in the file heals through a provider refresh too
  fs.writeFileSync(file, JSON.stringify({ v: 1, at: now + 3600000, tried: now, windows: good.windows }));
  r = await PL.refreshProvider('copilot', { dir, collect: () => null });
  assert.strictEqual(r.ok, false);
  j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.at, undefined, 'future figures dropped, unknown written');
  assert.ok(j.unknown.length > 5);
  // duplicate windows in collect: running first
  const v = PL.validateCollect({ at: now, windows: [
    { window_minutes: 300, used_percentage: 100, resets_at: Math.floor(now / 1000) - 10 },
    { window_minutes: 300, used_percentage: 40, resets_at: Math.floor(now / 1000) + 3600 }] }, now);
  assert.strictEqual(v.windows[0].used_percentage, 40);
});

test('third review: validateCollect refuses empty-shell credits and blank reached', () => {
  // no windows and nothing but a shell: not a credits-only plan, no figures
  for (const shell of [
    { credits: {} },
    { credits: { balance: '' } },
    { reached: '   ' },
    { reached: ' \t ', credits: {} },
  ]) {
    assert.strictEqual(PL.validateCollect(Object.assign({ at: now, windows: [] }, shell), now), null,
      JSON.stringify(shell) + ' is not figures');
  }
  // real credits/reached with no windows still stand, trimmed and typed
  let v = PL.validateCollect({ at: now, windows: [], credits: { has_credits: false, unlimited: false, balance: '0' } }, now);
  assert.deepStrictEqual([v.credits.has_credits, v.credits.balance], [false, 0], 'balance 0 is figures, as the number 0');
  // balance "0" beside windows that have all reset/idle is the never-bought
  // shell in string form, not exhaustion: dropped, the windows stand.
  // Beside a running window it is kept as reported, like reached.
  v = PL.validateCollect({ at: now, credits: { has_credits: false, unlimited: false, balance: '0' }, windows: [
    { window_minutes: 300, used_percentage: 0, resets_at: null },
    { window_minutes: 10080, used_percentage: 13, resets_at: Math.floor(now / 1000) - 10 }] }, now);
  assert.deepStrictEqual([v.windows.length, v.credits], [2, null], 'idle/over windows + balance "0": no credits shell');
  v = PL.validateCollect({ at: now, credits: { has_credits: false, unlimited: false, balance: '0' }, windows: [
    { window_minutes: 300, used_percentage: 40, resets_at: Math.floor(now / 1000) + 3600 }] }, now);
  assert.deepStrictEqual([v.credits.has_credits, v.credits.balance], [false, 0], 'running window: balance "0" kept, as the number 0');
  // the same judgment in a Codex snapshot (log and app-server shapes)
  const idleSnap = CL.figures({ limit_id: 'codex', plan_type: 'plus',
    primary: { used_percent: 0, window_minutes: 300, resets_at: null },
    secondary: { used_percent: 13, window_minutes: 10080, resets_at: null },
    credits: { has_credits: false, unlimited: false, balance: '0' }, rate_limit_reached_type: null }, now);
  assert.deepStrictEqual([idleSnap.windows.length, idleSnap.credits], [2, null], 'snapshot idle windows + balance "0": shell dropped');
  const askedIdle = CL.figuresFromAppServer({ rateLimits: { limitId: 'codex', planType: 'plus',
    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null }, secondary: null,
    credits: { hasCredits: false, unlimited: false, balance: '0' }, rateLimitReachedType: null } }, now);
  assert.strictEqual(askedIdle.credits, null, 'app-server idle window + balance "0": shell dropped');
  v = PL.validateCollect({ at: now, windows: [], reached: ' primary ' }, now);
  assert.strictEqual(v.reached, 'primary', 'reached trimmed');
  v = PL.validateCollect({ at: now, windows: [], credits: { has_credits: true, balance: 'abc' } }, now);
  assert.deepStrictEqual([v.credits.has_credits, v.credits.balance], [true, null], 'non-numeric balance not reported');
  // a shell beside real windows is dropped, the windows stand
  v = PL.validateCollect({ at: now, credits: {}, reached: '  ', windows: [
    { window_minutes: 300, used_percentage: 40, resets_at: Math.floor(now / 1000) + 3600 }] }, now);
  assert.deepStrictEqual([v.windows.length, v.credits, v.reached], [1, null, null]);
  // the same shell in a Codex snapshot reads as no credits, blank reached as none
  const f = CL.figures(rl(42, 18, { credits: {}, rate_limit_reached_type: '   ' }), now);
  assert.deepStrictEqual([f.credits, f.reached], [null, null]);
});

test('kick: no Codex session logs, no gatherer process and no claim (review 2026-12-20)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-absent-'));
  const file = path.join(home, 'codex-limits.json');
  let spawned = 0;
  const fakeSpawn = () => { spawned++; return { on() { return this; }, unref() {} }; };
  assert.strictEqual(CL.kick({ file, home, spawn: fakeSpawn }), false, 'no sessions folder: kick does nothing');
  assert.strictEqual(spawned, 0, 'no node process started');
  assert.ok(!fs.existsSync(file), 'no claim written either');
  // sessions present but a file, not a folder: still nothing to gather from
  fs.writeFileSync(path.join(home, 'sessions'), 'x');
  assert.strictEqual(CL.kick({ file, home, spawn: fakeSpawn }), false);
  assert.strictEqual(spawned, 0);
});

test('app-server asking lives in the codex provider module; figures mapped, logs are the fallback (2026-12-21)', async () => {
  const provider = require('../limits/codex');
  const { EventEmitter } = require('events');
  const sec = Math.floor(now / 1000);
  const rateLimits = { limitId: 'codex', planType: 'plus',
    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null },
    secondary: { usedPercent: 13, windowDurationMins: 10080, resetsAt: sec + 345600 },
    credits: { hasCredits: true, unlimited: false, balance: '12.5' }, rateLimitReachedType: null };
  // a fake app-server: answers initialize, then account/rateLimits/read
  const sent = [];
  let killed = false;
  const fakeSpawn = (file, args) => {
    assert.deepStrictEqual(args, ['app-server']);
    const child = new EventEmitter(); child.exitCode = null;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { write(s) { sent.push(JSON.parse(s));
      const m = sent[sent.length - 1];
      if (m.method === 'initialize') setImmediate(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ id: m.id, result: {} }) + '\n')));
      if (m.method === 'account/rateLimits/read') setImmediate(() => child.stdout.emit('data',
        Buffer.from(JSON.stringify({ method: 'account/rateLimits/updated', params: {} }) + '\n' + JSON.stringify({ id: m.id, result: { rateLimits } }) + '\n')));
    }, end() {} });
    child.kill = () => { killed = true; };
    return child;
  };
  const got = await provider.askRateLimits({ bin: 'codex', spawn: fakeSpawn, timeoutMs: 2000, reapMs: 10 });
  assert.deepStrictEqual(got, { rateLimits }, 'the provider asks Codex itself, whole response kept, notifications skipped');
  assert.deepStrictEqual(sent.map((m) => m.method), ['initialize', 'initialized', 'account/rateLimits/read']);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(killed, 'the asking process is ended, not left running');
  const f = CL.figuresFromAppServer(got, now);
  assert.deepStrictEqual([f.plan, f.five_hour.used_percentage, f.five_hour.resets_at, f.seven_day.used_percentage, f.credits.balance],
    ['plus', 0, null, 13, 12.5], 'camelCase answer mapped into the file shape; an idle 5h window is kept as reported');
  // a silent app-server times out and is killed; gatherAndKeep then falls back to the logs
  let killed2 = false;
  const silent = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.exitCode = null; c.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} }); c.kill = () => { killed2 = true; }; return c; };
  assert.strictEqual(await provider.askRateLimits({ bin: 'codex', spawn: silent, timeoutMs: 50 }), null);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(killed2, 'timeout kills the process');
  // the timeout timer must be ref'd: beside a silent child it can be the
  // only handle left, and unref'd the process exited before it fired --
  // the promise never resolved (this test's flake, masked by the test
  // runner's own handles). In a bare child process nothing masks it.
  const bare = require('child_process').spawnSync(process.execPath, ['-e',
    'const provider = require(' + JSON.stringify(path.join(__dirname, '..', 'limits', 'codex')) + ');'
    + 'const { EventEmitter } = require("events");'
    + 'const silent = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();'
    + ' c.exitCode = null; c.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} });'
    + ' c.kill = () => { c.exitCode = 0; }; return c; };'
    + 'provider.askRateLimits({ bin: "codex", spawn: silent, timeoutMs: 50 })'
    + ' .then((v) => console.log("resolved", v));'],
    { encoding: 'utf8', timeout: 10000 });
  assert.strictEqual(bare.stdout.trim(), 'resolved null',
    'a bare process stays alive until the asking timeout resolves it');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ask-'));
  const file = path.join(d, 'codex-limits.json');
  const log = path.join(d, 'rollout-x.jsonl'); fs.writeFileSync(log, line(rl(42, 18)) + '\n');
  const r = await CL.gatherAndKeep({}, { file, files: [log], now: () => now, askRateLimits: async () => null });
  assert.strictEqual(r.found, true);
  assert.strictEqual(CL.read(file).five_hour.used_percentage, 42, 'app-server silent: the log snapshot stands');
  const r2 = await CL.gatherAndKeep(CL.read(file), { file, files: [log], live: true, now: () => now + 60000, askRateLimits: async () => rateLimits });
  assert.strictEqual(r2.found, true);
  assert.deepStrictEqual([CL.read(file).at, CL.read(file).seven_day.used_percentage], [now + 60000, 13],
    'app-server answered: live figures replace the log snapshot');
});

test('a pipe breaking mid-asking resolves null, never crashes the gatherer (red-blue 2026-12-21)', async () => {
  const provider = require('../limits/codex');
  const { EventEmitter } = require('events');
  const fakeSpawn = () => {
    const child = new EventEmitter(); child.exitCode = null;
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), {
      write(s) { const m = JSON.parse(s);
        if (m.method === 'initialize') setImmediate(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ id: 1, result: {} }) + '\n')));
        else setImmediate(() => child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
      }, end() {} });
    child.kill = () => { child.exitCode = 0; };
    return child;
  };
  assert.strictEqual(await provider.askRateLimits({ bin: 'codex', spawn: fakeSpawn, timeoutMs: 2000 }), null);
});

test('a drifted app-server answer with no windows never washes the log windows away (red-blue 2026-12-21)', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-drift-'));
  const file = path.join(d, 'codex-limits.json');
  const log = path.join(d, 'rollout-x.jsonl'); fs.writeFileSync(log, line(rl(42, 18)) + '\n');
  const drifted = { limitId: 'codex', planType: null,
    primary: { used_percent: 42, window_minutes: 300 }, secondary: null,
    credits: { hasCredits: true, unlimited: false, balance: '1' }, rateLimitReachedType: null };
  const r = await CL.gatherAndKeep({}, { file, files: [log], live: true, now: () => now, askRateLimits: async () => drifted });
  assert.strictEqual(r.found, true);
  assert.deepStrictEqual([CL.read(file).five_hour.used_percentage, CL.read(file).source], [42, 'log'],
    'windows from the log stand; the drifted answer is not adopted');
});

test('red-blue: partial drift keeps the missing window; bucket/spend/ordinary mapped; asked plan not inherited', async () => {
  const sec = Math.floor(now / 1000);
  // rateLimitsByLimitId codex bucket wins; spendControlReached is a reached
  const wrapped = CL.figuresFromAppServer({
    rateLimits: { limitId: 'codex', planType: 'plus', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: sec + 3600 }, secondary: null },
    rateLimitsByLimitId: { codex: { limitId: 'codex', planType: 'pro', spendControlReached: true,
      primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: sec + 3600 }, secondary: null },
      spark: { limitId: 'spark', primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: sec + 3600 } } },
    ordinaryUsageAllowed: true,
  }, now);
  assert.deepStrictEqual([wrapped.plan, wrapped.five_hour.used_percentage, wrapped.reached], ['pro', 55, 'spend_control_reached']);
  const ordinary = CL.figuresFromAppServer({ rateLimits: { limitId: 'codex', primary: null, secondary: null }, ordinaryUsageAllowed: false }, now);
  assert.strictEqual(ordinary.reached, 'ordinary_usage_not_allowed');
  // partial drift with no planType: the answer cannot prove the standing
  // figures are the same account, so no old window is carried in and no
  // plan is inherited (planType missing must not bring another account's
  // window in)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-drift-'));
  const file = path.join(d, 'codex-limits.json');
  const base = { v: 1, at: now - 60000, plan: 'plus', source: 'asked', tried: now - 60000,
    five_hour: { used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 },
    seven_day: { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 },
    windows: [{ used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 },
      { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 }],
    reached: null, credits: null };
  const asked = { rateLimits: { limitId: 'codex', planType: null, primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  const r = await CL.gatherAndKeep(base, { file, files: [], live: true, now: () => now, askRateLimits: async () => asked });
  assert.strictEqual(r.found, true);
  const kept = CL.read(file);
  assert.deepStrictEqual([kept.five_hour && kept.five_hour.used_percentage, kept.seven_day.used_percentage],
    [null, 20], 'no planType: the other account\'s 5h window is not carried in');
  assert.strictEqual(kept.plan, '', 'asked answer without planType does not inherit the old plan');
  assert.strictEqual(kept.at, now, 'nothing kept, so the figures are as old as the asking');
  // same plan named: the running 5h window standing is kept, not washed away
  const askedPlus = { rateLimits: { limitId: 'codex', planType: 'plus', primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  await CL.gatherAndKeep(base, { file, files: [], live: true, now: () => now, askRateLimits: async () => askedPlus });
  const keptPlus = CL.read(file);
  assert.deepStrictEqual([keptPlus.five_hour && keptPlus.five_hour.used_percentage, keptPlus.seven_day.used_percentage, keptPlus.plan],
    [40, 20, 'plus'], 'same plan: the missing 5h window is kept, not washed away');
  assert.strictEqual(keptPlus.at, now - 60000, 'a kept old window makes the merged figures as old as the donor, never 剛剛 (review 2026-12-21)');
});

test('review 2026-12-21: idle old window not carried, plan-mismatch donor skipped, asking backs off, CODEX_BIN read, reaping before resolve', async () => {
  const provider = require('../limits/codex');
  const sec = Math.floor(now / 1000);
  const weekly = { rateLimits: { limitId: 'codex', planType: 'pro', primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  const mkBase = (five, plan) => ({ v: 1, at: now - 6 * 3600000, plan, source: 'asked', tried: now - 6 * 3600000,
    five_hour: five, seven_day: { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 },
    windows: [five, { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 }].filter(Boolean),
    reached: null, credits: null });
  // weekly-only answer + an idle 5h window standing from before: no fake
  // 5-hour row is carried forward, however often this gathers
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-review-'));
  const file = path.join(d, 'codex-limits.json');
  const idle5 = { used_percentage: 0, resets_at: null, window_minutes: 300 };
  await CL.gatherAndKeep(mkBase(idle5, 'pro'), { file, files: [], live: true, now: () => now, askRateLimits: async () => weekly });
  assert.deepStrictEqual([CL.read(file).five_hour, CL.read(file).windows.map((w) => w.window_minutes), CL.read(file).at],
    [null, [10080], now], 'idle old 5h window not carried; weekly-only stays weekly-only');
  // a running old window from another plan (account switched) is not
  // carried under the new plan either
  const running5 = { used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 };
  await CL.gatherAndKeep(mkBase(running5, 'plus'), { file, files: [], live: true, now: () => now, askRateLimits: async () => weekly });
  assert.strictEqual(CL.read(file).five_hour, null, 'another plan\'s running window does not ride across the switch');
  // same plan, running: kept, and the merged at is the donor's (6h old),
  // so the card ages it honestly instead of 剛剛
  const weeklyPlus = { rateLimits: { limitId: 'codex', planType: 'plus', primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  await CL.gatherAndKeep(mkBase(running5, 'plus'), { file, files: [], live: true, now: () => now, askRateLimits: async () => weeklyPlus });
  assert.deepStrictEqual([CL.read(file).five_hour.used_percentage, CL.read(file).at], [40, now - 6 * 3600000],
    'kept running window carries its own age');
  // asking backoff: a failed asking pushes the next periodic one out;
  // before then the app-server is not spawned again, a hand refresh asks
  let asks = 0;
  const failAsk = async () => { asks++; return null; };
  await CL.gatherAndKeep({}, { file, files: [], now: () => now, askRateLimits: failAsk });
  const backed = CL.read(file);
  assert.deepStrictEqual([asks, backed.ask_fails], [1, 1]);
  assert.ok(backed.ask_next >= now + 10 * 60000, 'first failure already lengthens past the 5-minute kick');
  await CL.gatherAndKeep(backed, { file, files: [], now: () => now + 5 * 60000, askRateLimits: failAsk });
  assert.strictEqual(asks, 1, 'backed off: no app-server spawned at the next kick');
  await CL.gatherAndKeep(CL.read(file), { file, files: [], live: true, now: () => now + 5 * 60000, askRateLimits: failAsk });
  assert.strictEqual(asks, 2, 'asked by hand: backoff does not block ↻');
  assert.strictEqual(CL.read(file).ask_fails, 2, 'failures accumulate');
  await CL.gatherAndKeep(CL.read(file), { file, files: [], live: true, now: () => now + 6 * 60000, askRateLimits: async () => weeklyPlus });
  assert.strictEqual(CL.read(file).ask_fails, undefined, 'a usable answer clears the backoff');
  // $CODEX_BIN is read (the comment always said so), before the board's name
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bin-'));
  const named = path.join(binDir, 'my-codex'); fs.writeFileSync(named, '#!/bin/sh\n'); fs.chmodSync(named, 0o755);
  assert.strictEqual(provider.findCodex({ env: { CODEX_BIN: named, PATH: '' }, homeDir: binDir }), named);
  assert.strictEqual(provider.findCodex({ bin: 'codex', env: { PATH: '' }, homeDir: binDir }), 'codex',
    'a bin named outright is taken as it stands: injected fakes need no real codex on PATH');
  // reaping: the promise resolves only after a stuck process is killed,
  // so the gatherer's process.exit cannot orphan it
  const { EventEmitter } = require('events');
  let killedAt = 0;
  const stuck = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.exitCode = null; c.stdin = Object.assign(new EventEmitter(), { write(s) {
      const m = JSON.parse(s);
      if (m.method === 'initialize') setImmediate(() => c.stdout.emit('data', Buffer.from(JSON.stringify({ id: 1, result: {} }) + '\n')));
      if (m.method === 'account/rateLimits/read') setImmediate(() => c.stdout.emit('data',
        Buffer.from(JSON.stringify({ id: 2, result: { rateLimits: { limitId: 'codex' } } }) + '\n')));
    }, end() {} });
    c.kill = () => { killedAt = Date.now(); }; return c; };
  const got = await provider.askRateLimits({ bin: 'codex', spawn: stuck, timeoutMs: 2000, reapMs: 10, killWaitMs: 10 });
  assert.ok(got && got.rateLimits, 'the answer still comes back');
  assert.ok(killedAt > 0 && killedAt <= Date.now(), 'and the stuck process was killed before the promise resolved');
});

test('review 2026-12-21 (suggestions): backoff survives a newer log, CODEX_BIN fallthrough, v never lowered', async () => {
  const provider = require('../limits/codex');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-suggest-'));
  const file = path.join(d, 'codex-limits.json'), log = path.join(d, 'rollout-x.jsonl');
  let asks = 0; const failAsk = async () => { asks++; return null; };
  fs.writeFileSync(log, line(rl(40, 10), now - 3600000) + '\n');
  await CL.gatherAndKeep({}, { file, files: [log], now: () => now, askRateLimits: failAsk });
  assert.deepStrictEqual([asks, CL.read(file).ask_fails], [1, 1]);
  // backed off, and a newer log snapshot lands: the backoff state is not
  // wiped by the log write, so failures keep accumulating (10 -> 20 -> 40)
  fs.writeFileSync(log, line(rl(41, 10), now + 4 * 60000) + '\n');
  await CL.gatherAndKeep(CL.read(file), { file, files: [log], now: () => now + 5 * 60000, askRateLimits: failAsk });
  assert.strictEqual(asks, 1, 'backed off: not asked');
  assert.deepStrictEqual([CL.read(file).ask_fails, CL.read(file).ask_next], [1, now + 10 * 60000],
    'the newer log snapshot did not wipe the backoff');
  // past the backoff horizon and stale again: asked, and the failure
  // count continues from where it was, not from one
  await CL.gatherAndKeep(CL.read(file), { file, files: [log], now: () => now + 40 * 60000, askRateLimits: failAsk });
  assert.deepStrictEqual([asks, CL.read(file).ask_fails], [2, 2], 'failures accumulate across log writes');
  assert.ok(CL.read(file).ask_next >= now + 40 * 60000 + 20 * 60000, 'the interval lengthened to 20 minutes');
  // $CODEX_BIN: a stale one does not shadow a valid $SESSION_BOARD_CODEX,
  // and '~' is the home folder
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bin2-'));
  const good = path.join(binDir, 'good-codex'); fs.writeFileSync(good, '#!/bin/sh\n'); fs.chmodSync(good, 0o755);
  assert.strictEqual(provider.findCodex({ env: { CODEX_BIN: path.join(binDir, 'gone'), SESSION_BOARD_CODEX: good, PATH: '' }, homeDir: binDir }), good,
    'stale CODEX_BIN falls through to SESSION_BOARD_CODEX');
  assert.strictEqual(provider.findCodex({ env: { CODEX_BIN: '~/good-codex', PATH: '' }, homeDir: binDir }), good,
    'tilde CODEX_BIN is read from the home folder');
  assert.strictEqual(provider.findCodex({ env: { CODEX_BIN: 'gone-name', SESSION_BOARD_CODEX: good, PATH: '' }, homeDir: binDir }), good,
    'a bare CODEX_BIN not on PATH falls through too');
  // v: a newer gatherer's file rewritten here keeps its v and its fields
  const sec = Math.floor(now / 1000);
  const base = { v: 2, at: now - 3600000, plan: 'plus', future_field: { x: 1 }, tried: now - 3600000,
    five_hour: { used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 }, seven_day: null,
    windows: [{ used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 }], reached: null, credits: null };
  fs.writeFileSync(log, line(rl(42, 10), now - 60000) + '\n');
  await CL.gatherAndKeep(base, { file, files: [log], live: true, now: () => now, askRateLimits: async () => null });
  const after = CL.read(file);
  assert.deepStrictEqual([after.v, after.future_field], [2, { x: 1 }], 'v not lowered, unknown fields carried');
  assert.strictEqual(CL.vOf({ v: 1 }), 1); assert.strictEqual(CL.vOf({}), 1); assert.strictEqual(CL.vOf({ v: 'x' }), 1);
});

test('review 2026-12-21: old record with no plan named gives its window back; each window ages by its own time; balance one type', async () => {
  const sec = Math.floor(now / 1000);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-review2-'));
  const file = path.join(d, 'codex-limits.json');
  const base = (plan, at) => ({ v: 1, at, plan, source: 'log', tried: at,
    five_hour: { used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 },
    seven_day: { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 },
    windows: [{ used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 },
      { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 }],
    reached: null, credits: null });
  // figures gathered before the plan was recorded (plan ''), the answer
  // names its plan and reports only the weekly window: the running
  // 5-hour window standing is kept, not lost for good
  const weeklyOnly = { rateLimits: { limitId: 'codex', planType: 'plus', primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  await CL.gatherAndKeep(base('', now - 6 * 3600000), { file, files: [], live: true, now: () => now, askRateLimits: async () => weeklyOnly });
  let kept = CL.read(file);
  assert.deepStrictEqual([kept.five_hour && kept.five_hour.used_percentage, kept.seven_day.used_percentage, kept.plan],
    [40, 20, 'plus'], 'no plan on the old record, plan on the answer: the 5-hour window is kept');
  // each window its own time: the kept 5-hour row is 6 hours old, the
  // fresh weekly row is now -- neither wears the other's age
  assert.deepStrictEqual([kept.five_hour.at, kept.seven_day.at, kept.at],
    [now - 6 * 3600000, now, now - 6 * 3600000],
    'per-window at; the merged figures still carry the oldest at');
  // the answer naming no plan still carries nothing, planless donor or not
  const noPlan = { rateLimits: { limitId: 'codex', planType: null, primary: null,
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec + 345600 } } };
  await CL.gatherAndKeep(base('', now - 60000), { file, files: [], live: true, now: () => now, askRateLimits: async () => noPlan });
  assert.strictEqual(CL.read(file).five_hour, null, 'answer with no planType: no window carried in');
  // the other direction of the age rule: a fresh 5-hour answer beside a
  // kept 6-hour-old weekly window -- the 5-hour figure is not "6 hours old"
  const fiveOnly = { rateLimits: { limitId: 'codex', planType: 'plus',
    primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: sec + 3600 }, secondary: null } };
  await CL.gatherAndKeep(base('plus', now - 6 * 3600000), { file, files: [], live: true, now: () => now, askRateLimits: async () => fiveOnly });
  kept = CL.read(file);
  assert.deepStrictEqual([kept.five_hour.used_percentage, kept.five_hour.at, kept.seven_day.used_percentage, kept.seven_day.at],
    [10, now, 18, now - 6 * 3600000], 'fresh window fresh, kept window old, each by its own at');
  // validateCollect keeps a sane per-window at, repairs an insane one
  const v = PL.validateCollect({ at: now, plan: 'plus', windows: [
    { used_percentage: 10, resets_at: sec + 3600, window_minutes: 300, at: now - 3600000 },
    { used_percentage: 20, resets_at: sec + 345600, window_minutes: 10080, at: now + 86400000 }] }, now);
  assert.deepStrictEqual(v.windows.map((w) => w.at), [now - 3600000, now],
    'a kept window’s at rides along; a future at is the figures’ time');
  // balance: one type out. Has credits, balance 0, both windows idle:
  // the string "0" and the number 0 are kept the same, as the number.
  const idleWin = { primary: { used_percent: 0, window_minutes: 300, resets_at: null },
    secondary: { used_percent: 0, window_minutes: 10080, resets_at: null } };
  for (const balance of ['0', 0]) {
    const f = CL.figures(Object.assign({ limit_id: 'codex', plan_type: 'plus',
      credits: { has_credits: true, unlimited: false, balance }, rate_limit_reached_type: null }, idleWin), now);
    assert.deepStrictEqual([f.credits.has_credits, f.credits.balance], [true, 0],
      'has credits, idle windows, balance ' + JSON.stringify(balance) + ': kept, as the number 0');
    // no credits, balance 0, idle windows: the standing judgment, either form
    const g = CL.figures(Object.assign({ limit_id: 'codex', plan_type: 'plus',
      credits: { has_credits: false, unlimited: false, balance }, rate_limit_reached_type: null }, idleWin), now);
    assert.strictEqual(g.credits, null,
      'no credits, idle windows, balance ' + JSON.stringify(balance) + ': shell dropped, as before');
  }
  // the asking reap timer is ref’d: answered, server stays, nothing else
  // holds the bare process -- it must stay until the reap resolves it
  const bare = require('child_process').spawnSync(process.execPath, ['-e',
    'const provider = require(' + JSON.stringify(path.join(__dirname, '..', 'limits', 'codex')) + ');'
    + 'const { EventEmitter } = require("events");'
    + 'const fake = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.exitCode = null;'
    + ' c.stdin = Object.assign(new EventEmitter(), { write(s) { const m = JSON.parse(s);'
    + '   if (m.method === "initialize") setImmediate(() => c.stdout.emit("data", Buffer.from(JSON.stringify({ id: 1, result: {} }) + "\\n")));'
    + '   if (m.method === "account/rateLimits/read") setImmediate(() => c.stdout.emit("data", Buffer.from(JSON.stringify({ id: 2, result: { rateLimits: {} } }) + "\\n"))); }, end() {} });'
    + ' c.kill = () => { console.log("killed"); c.exitCode = 0; }; return c; };'
    + 'provider.askRateLimits({ bin: "codex", spawn: fake, timeoutMs: 5000, reapMs: 50, killWaitMs: 10 })'
    + ' .then(() => console.log("resolved"));'],
    { encoding: 'utf8', timeout: 10000 });
  assert.strictEqual(bare.stdout.trim(), 'killed\nresolved',
    'a bare process stays alive until the reap timer kills the server and resolves');
});
