'use strict';
// The side limits colored by pace (2026-12-04, a coworker's idea: two days of seven gone and 88% used should be red):
// warm once the share used passes the share of the period gone, hot 20 points past it or more; 70% / 90% used as before;
// the worse one. The page's own functions, taken out of public/index.html and run here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const grab = (re) => { const m = page.match(re); assert.ok(m, 'not found in the page: ' + re); return m[0]; };
const src = [
  grab(/const QUOTA_SPAN = [^\n]+/), grab(/const quotaTimePct = [^\n]+/), grab(/const QUOTA_AHEAD_HOT = [^\n]+/), grab(/const quotaPaced = [^\n]+/),
  grab(/function quotaHeat\(pct, timePct\) \{[\s\S]*?\n\}/), grab(/function quotaRunOut\(pct, timePct, span\) \{[\s\S]*?\n\}/),
].join('\n');
const { QUOTA_SPAN, quotaTimePct, quotaHeat, quotaRunOut } = new Function(src + '\nreturn { QUOTA_SPAN, quotaTimePct, quotaHeat, quotaRunOut };')();
const DAY = 86400e3, H = 3600e3;

test('the share of the period gone, from when it resets', () => {
  const now = Date.now();
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, a + ' is not ' + b);
  near(quotaTimePct({ resetsAt: now + 5 * DAY }, QUOTA_SPAN['7 天']), 200 / 7);   // not rounded
  near(quotaTimePct({ resetsAt: now + 4 * H }, QUOTA_SPAN['5 小時']), 20);
  assert.strictEqual(quotaTimePct({ resetsAt: now + 8 * DAY }, QUOTA_SPAN['7 天']), 0);   // (more left than the period: none gone)
  assert.strictEqual(quotaTimePct({ resetsAt: now - 1000 }, QUOTA_SPAN['7 天']), null);  // over: not counting down
  assert.strictEqual(quotaTimePct({ resetsAt: now }, QUOTA_SPAN['7 天']), null);         // just now: over, not past 100%
  assert.strictEqual(quotaTimePct({ resetsAt: 0 }, QUOTA_SPAN['7 天']), null);
  assert.strictEqual(quotaTimePct({ resetsAt: now + DAY }, undefined), null);
});

test('used faster than time: warm, 20 points past it or more: hot - or by the share used, the worse one', () => {
  assert.strictEqual(quotaHeat(88, 29), 'hot');     // the coworker's case
  assert.strictEqual(quotaHeat(49, 29), 'hot');     // 20 ahead
  assert.strictEqual(quotaHeat(48, 29), 'warm');    // 19 ahead
  assert.strictEqual(quotaHeat(30, 29), 'warm');    // just past the time
  assert.strictEqual(quotaHeat(29, 29), '');        // level with it
  assert.strictEqual(quotaHeat(10, 29), '');
  // near a line, judged on the share as it is (review 2026-12-04: rounded first, 40% with 20.33% gone was hot)
  assert.strictEqual(quotaHeat(40, 20.33), 'warm');
  assert.strictEqual(quotaHeat(30, 29.6), 'warm');
  assert.strictEqual(quotaHeat(75, 99), 'warm');    // by its share, as before
  assert.strictEqual(quotaHeat(95, 99), 'hot');
  assert.strictEqual(quotaHeat(50, null), '');      // not counting down: by its share alone
  assert.strictEqual(quotaHeat(72, null), 'warm');
});

test('under a tenth of the period gone: by the share used alone (asked 2026-12-04: 加寬限)', () => {
  assert.strictEqual(quotaHeat(30, 6.7), '');       // 20 minutes into 5 hours, 30% used: not yet judged by time
  assert.strictEqual(quotaHeat(40, 9.99), '');
  assert.strictEqual(quotaHeat(75, 5), 'warm');     // by its share, as before
  assert.strictEqual(quotaHeat(30, 10), 'hot');     // a tenth gone: judged by time (20 ahead)
  assert.strictEqual(quotaHeat(15, 10), 'warm');
});

test('when it runs out at this pace (asked 2026-12-04, shortened 2026-12-05: 約 2 天後用完): one unit, rounded down', () => {
  const W7 = QUOTA_SPAN['7 天'], H5 = QUOTA_SPAN['5 小時'];
  assert.strictEqual(quotaRunOut(45, 200 / 7, W7), '約 2 天後用完');      // 2 days gone, 45% used: 2.4 more
  assert.strictEqual(quotaRunOut(88, 200 / 7, W7), '約 6 小時後用完');    // the coworker's case: 6.5 hours
  assert.strictEqual(quotaRunOut(40, 20, H5), '約 1 小時後用完');         // 1 hour gone, 40%: 1.5 more
  assert.strictEqual(quotaRunOut(90, 10, H5), '約 3 分鐘後用完');         // 30 minutes, 90%: 3.3 more
  assert.strictEqual(quotaRunOut(99, 10, H5), '不到 1 分鐘就用完');      // 18 seconds: not said as a minute
  // never said later than it would run out (nor so than the reset), wherever it is said (used past the time gone)
  for (const span of [W7, H5]) for (let tp = 10; tp < 100; tp += 0.7) for (let pct = Math.floor(tp) + 1; pct < 100; pct++) {
    const t = quotaRunOut(pct, tp, span), m = t.match(/約 (\d+) (天|小時|分鐘)/), real = (tp / 100) * span * (100 - pct) / pct;
    assert.ok(/^(約 \d+ (天|小時|分鐘)後用完|不到 1 分鐘就用完)$/.test(t), t);   // the short form only (no 照這個速度)
    if (!m) { assert.ok(/不到 1 分鐘/.test(t) && real < 60e3, t + ' for ' + real); continue; }
    const said = m[1] * { 天: 86400e3, 小時: 3600e3, 分鐘: 60e3 }[m[2]];
    assert.ok(said <= real && real < span * (1 - tp / 100), pct + '% at ' + tp + '%: ' + m[0] + ' is past ' + real);
  }
});
