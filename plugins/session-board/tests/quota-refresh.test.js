'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// The 額度 card's ↻ (lib/quota.js refreshQuota): the asking is cc-statusline's (hooks/account-limits.js --refresh); the
// board only finds it, starts it, and makes presses while one is under way that one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Q = require('../lib/quota');

test('finds the cc-statusline that has --refresh: beside it, else the newest installed', () => {
  const d = tmpDir('sb-qr-');
  try {
    const here = path.join(d, 'plugins', 'session-board'), beside = path.join(d, 'plugins', 'cc-statusline');
    const old = path.join(d, 'cache', '1.10.1'), neu = path.join(d, 'cache', '1.11.0');
    const put = (root, text) => { fs.mkdirSync(path.join(root, 'hooks'), { recursive: true }); fs.writeFileSync(path.join(root, 'hooks', 'account-limits.js'), text); };
    const installed = path.join(d, 'installed.json');
    fs.writeFileSync(installed, JSON.stringify({ plugins: { 'cc-statusline@fulin-plugins': [{ version: '1.10.1', installPath: old }, { version: '1.11.0', installPath: neu }] } }));
    put(old, "process.argv[2] === '--ask'");
    assert.strictEqual(Q.findLimits({ here, installed }), null, 'only a version without it: none');
    put(neu, "process.argv[2] === '--refresh'");
    assert.strictEqual(Q.findLimits({ here, installed }), path.join(neu, 'hooks', 'account-limits.js'));
    put(beside, "process.argv[2] === '--refresh'");
    assert.strictEqual(Q.findLimits({ here, installed }), path.join(beside, 'hooks', 'account-limits.js'), 'the one beside it first (this repo)');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('presses while one is under way are that one; its answer is handed on', async () => {
  let started = 0, done = null;
  const run = (bin, args, opt, cb) => { started++; assert.deepStrictEqual(args, ['/x/account-limits.js', '--refresh']); done = cb; };
  const a = Q.refreshQuota({ tool: '/x/account-limits.js', run }), b = Q.refreshQuota({ tool: '/x/account-limits.js', run }), c = Q.refreshQuota({ tool: '/x/account-limits.js', run });
  assert.strictEqual(started, 1);
  done(null, 'noise\n{"ok":true,"asked":true,"at":5,"tried":4}\n');
  assert.deepStrictEqual(await Promise.all([a, b, c]), Array(3).fill({ ok: true, asked: true, at: 5, tried: 4 }));
  // once it is over, the next press starts another (cc-statusline itself does not ask again within 30 seconds)
  const d = Q.refreshQuota({ tool: '/x/account-limits.js', run }); assert.strictEqual(started, 2);
  done(null, '{"ok":true,"asked":false,"at":5,"tried":4}'); assert.deepStrictEqual(await d, { ok: true, asked: false, at: 5, tried: 4 });
});

test('no cc-statusline with it, or no answer: said so', async () => {
  const none = await Q.refreshQuota({ tool: null });
  assert.strictEqual(none.ok, false); assert.match(none.error, /1\.11\.0/);
  const silent = await Q.refreshQuota({ tool: '/x/a.js', run: (b, a, o, cb) => cb(Object.assign(new Error('x'), { killed: true }), '') });
  assert.strictEqual(silent.ok, false); assert.match(silent.error, /沒有回應.*70 秒/);
  // not even started (execFile threw): an answer, and the next press is not stuck behind it
  const threw = await Q.refreshQuota({ tool: '/x/a.js', run: () => { throw new Error('spawn EINVAL'); } });
  assert.deepStrictEqual([threw.ok, threw.asked, /沒有啟動.*EINVAL/.test(threw.error)], [false, false, true]);
  const next = await Q.refreshQuota({ tool: '/x/a.js', run: (b, a, o, cb) => cb(null, '{"ok":true,"asked":true,"at":7,"tried":6}') });
  assert.strictEqual(next.asked, true);
});

test('readProviderQuota: Codex windows read like Claude, unknown reason carried (2026-12-19)', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-quota-')), f = path.join(d, 'codex-limits.json'), now = Date.now();
  const sec = Math.floor(now / 1000);
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus', windows: [
    { used_percentage: 42.4, resets_at: sec + 3600, window_minutes: 300 },
    { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 },
    { used_percentage: 99, resets_at: sec - 10, window_minutes: 60 }] }));
  const q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.fiveHour.pct, q.sevenDay.pct, q.windows.length, q.plan], [42, 18, 2, 'plus'], 'running windows only, over one dropped');
  fs.writeFileSync(f, JSON.stringify({ v: 1, tried: now, unknown: '查不到的原因' }));
  assert.deepStrictEqual([Q.readProviderQuota('copilot', f, now).windows.length, Q.readProviderQuota('copilot', f, now).unknown], [0, '查不到的原因']);
  assert.strictEqual(Q.readProviderQuota('codex', path.join(d, 'nope.json'), now).from, '');
});


test('readProviderQuota: monthly windows, duplicates, 99.6, reached/credits, future at (2026-12-19 review)', async () => {
  const d = tmpDir('sb-pq-'), f = path.join(d, 'codex-limits.json'), now = Date.now();
  const sec = Math.floor(now / 1000);
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus' + 'x'.repeat(100),
    reached: 'primary', credits: { has_credits: false, unlimited: false, balance: '0' }, windows: [
      { used_percentage: 30, resets_at: sec + 3600, window_minutes: 300 },
      { used_percentage: 99.6, resets_at: sec + 3600, window_minutes: 300 },
      { used_percentage: 55, resets_at: sec + 20 * 86400, window_minutes: 43200 },
      { used_percentage: 10, resets_at: sec + 400 * 86400, window_minutes: 60 }] }));
  const q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual(q.windows.map((w) => w.minutes), [300, 43200], 'monthly window kept (>8 days), absurd reset dropped');
  assert.deepStrictEqual([q.fiveHour.pct, q.fiveHour.rawPct], [100, 99.6], 'duplicate keeps highest; shown 100, judged 99.6');
  assert.strictEqual(q.plan.length, 40);
  assert.strictEqual(q.reached, 'primary');
  assert.deepStrictEqual([q.credits.has_credits, q.credits.balance], [false, 0], 'balance "0" read as the number 0');
  // stamped in the future: not believed, and no unknown reason pasted over it
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now + 3600000, unknown: '不該出現', windows: [
    { used_percentage: 1, resets_at: sec + 3600, window_minutes: 300 }] }));
  const fut = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([fut.windows.length, fut.seenAt, fut.unknown], [0, 0, '']);
  // all windows over/idle: figures exist, nothing running, no unknown reason
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, windows: [
    { used_percentage: 90, resets_at: sec - 10, window_minutes: 300 },
    { used_percentage: 0, resets_at: null, window_minutes: 10080 }] }));
  const over = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([over.windows.length, over.seenAt > 0, over.unknown], [0, true, '']);
  // the id is a whitelist, not a path
  assert.strictEqual(Q.providerFile('../evil'), null);
  assert.strictEqual(Q.providerFile('codex'), path.join(os.homedir(), '.claude', 'cc-statusline', 'state', 'codex-limits.json'));
  const bad = await Q.refreshProviderQuota('../evil', { tool: '/x/provider-limits.js', run: () => { throw new Error('must not spawn'); } });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /不認得的 provider/);
});

test('readQuota: 99.6 shows 100 but rawPct is what is judged (2026-12-19 review)', () => {
  const d = tmpDir('sb-rq-'), f = path.join(d, 'account-limits.json'), now = Date.now();
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000,
    five_hour: { used_percentage: 99.6, resets_at: Math.floor(now / 1000) + 3600 }, seven_day: null }));
  const q = Q.readQuota(f, now);
  assert.deepStrictEqual([q.fiveHour.pct, q.fiveHour.rawPct], [100, 99.6]);
});

test('second review L: windows empty falls back, pct range, running duplicate first, Copilot first reason', () => {
  const d = tmpDir('sb-pq2-'), f = path.join(d, 'codex-limits.json'), now = Date.now();
  const sec = Math.floor(now / 1000);
  // windows: [] but five_hour/seven_day picks present: the picks are read
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, plan: ' Plus ', windows: [],
    five_hour: { used_percentage: 42, resets_at: sec + 3600 },
    seven_day: { used_percentage: 18, resets_at: sec + 345600 } }));
  let q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.fiveHour.pct, q.sevenDay.pct, q.plan], [42, 18, 'plus'],
    'empty windows falls back to the picks; plan normalized');
  // duplicate length: over 100 does not shadow running 40; absurd pct dropped
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus', windows: [
    { used_percentage: 100, resets_at: sec - 10, window_minutes: 300 },
    { used_percentage: 40, resets_at: sec + 3600, window_minutes: 300 },
    { used_percentage: 9999, resets_at: sec + 3600, window_minutes: 60 },
    { used_percentage: -5, resets_at: sec + 3600, window_minutes: 120 }] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual(q.windows.map((w) => [w.minutes, w.pct]), [[300, 40]]);
  // Copilot before any gathering: the reason is said from the first look
  q = Q.readProviderQuota('copilot', path.join(d, 'nope.json'), now);
  assert.match(q.unknown, /AI Credits 查不到/);
  assert.strictEqual(Q.readProviderQuota('codex', path.join(d, 'nope.json'), now).unknown, '');
});

test('third review: copilot future at keeps its reason; reached history dropped; shell credits/blank reached', () => {
  const d = tmpDir('sb-pq3-'), f = path.join(d, 'copilot-limits.json'), now = Date.now();
  const sec = Math.floor(now / 1000);
  // a future-stamped copilot file: figures not believed, but the standing
  // reason there are none is still said, not a bare unknown
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now + 3600000, windows: [
    { used_percentage: 1, resets_at: sec + 3600, window_minutes: 300 }] }));
  let q = Q.readProviderQuota('copilot', f, now);
  assert.deepStrictEqual([q.windows.length, q.seenAt], [0, 0]);
  assert.match(q.unknown, /AI Credits 查不到/, 'future at: copilot reason kept');
  // reached from a snapshot whose windows have all reset is history
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, reached: 'primary', windows: [
    { used_percentage: 100, resets_at: sec - 10, window_minutes: 300 }] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.windows.length, q.reached], [0, null], 'windows over: reached is history, dropped (2026-12-19 rule restored 2026-12-21) -- the card says 已重置, not used up for a day');
  // reached with no windows reported at all stands (a reached-only plan)
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, reached: ' primary ', windows: [] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.strictEqual(q.reached, 'primary', 'no windows reported: reached kept, trimmed');
  // an empty-shell credits and a whitespace reached are no figures
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, reached: '   ',
    credits: { has_credits: false, unlimited: false, balance: null }, windows: [] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.reached, q.credits], [null, null], 'blank reached is nothing; has_credits:false with no balance is an account that never bought add-on credits, not figures (review 2026-12-21)');
  // the same shell as balance:"0" beside windows that have all reset/idle
  // (an old file written while a window still ran): dropped like reached
  // history, never judged used up; no windows at all keeps the zero
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus',
    credits: { has_credits: false, unlimited: false, balance: '0' }, windows: [
      { used_percentage: 0, resets_at: null, window_minutes: 300 },
      { used_percentage: 100, resets_at: sec - 10, window_minutes: 10080 }] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.windows.length, q.fiveHourState, q.credits], [0, 'idle', null],
    'idle/over windows + balance "0": credits shell dropped');
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000,
    credits: { has_credits: false, unlimited: false, balance: '0' }, windows: [] }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.credits.has_credits, q.credits.balance], [false, 0],
    'credits-only, no window reported: balance "0" stands, as the number 0');
  // a non-numeric balance was not reported
  fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, windows: [],
    credits: { has_credits: true, unlimited: false, balance: 'abc' } }));
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.credits.has_credits, q.credits.balance], [true, null]);
});

test('the 5-hour window state is reported even when it is not running, so the row can stay (2026-12-21)', () => {
  const d = tmpDir('sb-5h-'), f = path.join(d, 'codex-limits.json'), now = Date.now(), sec = Math.floor(now / 1000);
  const put = (j) => fs.writeFileSync(f, JSON.stringify(Object.assign({ v: 1, at: now - 60000, plan: 'plus' }, j)));
  // 5h over, 7d running (the screenshot): the 5h window was reported, so its state says over
  put({ windows: [{ used_percentage: 30, resets_at: sec - 3600, window_minutes: 300 },
    { used_percentage: 13, resets_at: sec + 345600, window_minutes: 10080 }] });
  let q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.fiveHour, q.fiveHourState, q.sevenDay.pct, q.sevenDayState], [null, 'over', 13, 'running']);
  // 7-day idle/over is reported too, so the war-room column is not a bare dash
  put({ windows: [{ used_percentage: 0, resets_at: null, window_minutes: 300 },
    { used_percentage: 13, resets_at: null, window_minutes: 10080 }] });
  assert.deepStrictEqual([Q.readProviderQuota('codex', f, now).sevenDay, Q.readProviderQuota('codex', f, now).sevenDayState], [null, 'idle']);
  put({ windows: [{ used_percentage: 13, resets_at: sec - 3600, window_minutes: 10080 }] });
  q = Q.readProviderQuota('codex', f, now);
  assert.deepStrictEqual([q.fiveHourState, q.sevenDayState], ['none', 'over'], 'weekly-only: no 5h row invented, 7-day state still said');
  // 5h idle (reported, none running): idle
  put({ windows: [{ used_percentage: 0, resets_at: null, window_minutes: 300 },
    { used_percentage: 13, resets_at: sec + 345600, window_minutes: 10080 }] });
  q = Q.readProviderQuota('codex', f, now);
  assert.strictEqual(q.fiveHourState, 'idle');
  // weekly-only plan: no 5h window reported at all, no row invented
  put({ plan: 'pro', windows: [{ used_percentage: 13, resets_at: sec + 345600, window_minutes: 10080 }] });
  q = Q.readProviderQuota('codex', f, now);
  assert.strictEqual(q.fiveHourState, 'none');
  // Claude the same: idle/over reported, none when the account has no such limit
  const cf = path.join(d, 'account-limits.json');
  const cput = (five) => fs.writeFileSync(cf, JSON.stringify({ v: 1, at: now - 60000, five_hour: five,
    seven_day: { used_percentage: 13, resets_at: sec + 345600 } }));
  cput({ used_percentage: 0, resets_at: null });
  assert.deepStrictEqual([Q.readQuota(cf, now).fiveHour, Q.readQuota(cf, now).fiveHourState], [null, 'idle']);
  cput({ used_percentage: 30, resets_at: sec - 3600 });
  assert.strictEqual(Q.readQuota(cf, now).fiveHourState, 'over');
  cput(null);
  assert.strictEqual(Q.readQuota(cf, now).fiveHourState, 'none');
});

test('quota files are parsed once per version, state still judged per look (review 2026-12-21)', () => {
  const d = tmpDir('sb-qr-cache-');
  try {
    const f = path.join(d, 'account-limits.json'), now = Date.now(), sec = Math.floor(now / 1000);
    const put = (pct, mtime) => {
      fs.writeFileSync(f, JSON.stringify({ v: 1, at: now - 60000, five_hour: { used_percentage: pct, resets_at: sec + 3600 }, seven_day: null }));
      fs.utimesSync(f, new Date(mtime), new Date(mtime));
    };
    put(42, now - 10000);
    assert.strictEqual(Q.readQuota(f, now).fiveHour.pct, 42);
    assert.strictEqual(Q.readQuota(f, now).fiveHour.pct, 42, 'same version: the kept parse');
    // judged per look, not cached as a result: after the reset the same
    // parse reads as over, with no rewrite in between
    assert.strictEqual(Q.readQuota(f, now + 3700000).fiveHour, null);
    assert.strictEqual(Q.readQuota(f, now + 3700000).fiveHourState, 'over');
    put(77, now - 5000);
    assert.strictEqual(Q.readQuota(f, now).fiveHour.pct, 77, 'rewritten (new mtime): re-read, never the stale parse');
    fs.rmSync(f);
    assert.strictEqual(Q.readQuota(f, now).from, '', 'gone: nothing served from the cache');
    // provider file the same
    const pf = path.join(d, 'codex-limits.json');
    fs.writeFileSync(pf, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus', windows: [{ used_percentage: 42, resets_at: sec + 3600, window_minutes: 300 }] }));
    assert.strictEqual(Q.readProviderQuota('codex', pf, now).fiveHour.pct, 42);
    fs.writeFileSync(pf, JSON.stringify({ v: 1, at: now - 60000, plan: 'plus', windows: [{ used_percentage: 88, resets_at: sec + 3600, window_minutes: 300 }] }));
    fs.utimesSync(pf, new Date(now - 1000), new Date(now - 1000));
    assert.strictEqual(Q.readProviderQuota('codex', pf, now).fiveHour.pct, 88, 'provider rewrite re-read');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('readProviderQuota: each window ages by its own time (review 2026-12-21)', () => {
  const d = tmpDir('sb-qr-age-');
  try {
    const file = path.join(d, 'codex-limits.json'), now = Date.now(), sec = Math.floor(now / 1000);
    // a fresh 5-hour answer beside a kept 6-hour-old weekly window: the
    // merged figures carry the oldest at, each row its own seenAt
    fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 6 * 3600000, plan: 'plus', source: 'asked',
      windows: [
        { used_percentage: 10, resets_at: sec + 3600, window_minutes: 300, at: now },
        { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080, at: now - 6 * 3600000 }],
      five_hour: { used_percentage: 10, resets_at: sec + 3600, window_minutes: 300, at: now },
      seven_day: { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080, at: now - 6 * 3600000 },
      reached: null, credits: null }));
    const q = Q.readProviderQuota('codex', file, now);
    assert.deepStrictEqual(q.windows.map((w) => [w.minutes, w.seenAt]),
      [[300, now], [10080, now - 6 * 3600000]], 'the fresh window does not inherit the old one’s age');
    assert.deepStrictEqual([q.fiveHour.seenAt, q.sevenDay.seenAt, q.seenAt],
      [now, now - 6 * 3600000, now - 6 * 3600000]);
    // an idle 5-hour window ages by its own time too; a window with no
    // at of its own (an old file) is as old as the figures
    fs.writeFileSync(file, JSON.stringify({ v: 1, at: now - 6 * 3600000, plan: 'plus', source: 'asked',
      windows: [
        { used_percentage: 0, resets_at: null, window_minutes: 300, at: now },
        { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 }],
      five_hour: { used_percentage: 0, resets_at: null, window_minutes: 300, at: now },
      seven_day: { used_percentage: 18, resets_at: sec + 345600, window_minutes: 10080 },
      reached: null, credits: null }));
    const q2 = Q.readProviderQuota('codex', file, now);
    assert.deepStrictEqual([q2.fiveHourState, q2.fiveHourSeenAt, q2.sevenDay.seenAt],
      ['idle', now, now - 6 * 3600000], 'idle row fresh, at-less window as old as the figures');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
