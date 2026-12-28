'use strict';
require('./_nocli');
// The side limits colored by pace (2026-12-04, a coworker's idea: two days of seven gone and 88% used should be red):
// warm once the share used passes the share of the period gone, hot 20 points past it or more;
// pace alone (2026-12-15: no 70% / 90% used thresholds; 100% alone is always hot - used up, not a
// warning). The page's own functions, taken out of public/index.html and run here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const grab = (re) => { const m = page.match(re); assert.ok(m, 'not found in the page: ' + re); return m[0]; };
const src = [
  grab(/const QUOTA_SPAN = [^\n]+/), grab(/const quotaTimePct = [^\n]+/), grab(/const QUOTA_AHEAD_HOT = [^\n]+/), grab(/const quotaPaced = [^\n]+/),
  grab(/function quotaHeat\(pct, timePct\) \{[\s\S]*?\n\}/), grab(/function quotaRunOut\(pct, timePct, span\) \{[\s\S]*?\n\}/),
  grab(/function quotaGap\(pct, timePct, span\) \{[\s\S]*?\n\}/),
].join('\n');
const { QUOTA_SPAN, quotaTimePct, quotaHeat, quotaRunOut, quotaGap } = new Function(src + '\nreturn { QUOTA_SPAN, quotaTimePct, quotaHeat, quotaRunOut, quotaGap };')();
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

test('used faster than time: warm, 20 points past it or more: hot - pace alone, however high the share', () => {
  assert.strictEqual(quotaHeat(88, 29), 'hot');     // the coworker's case
  assert.strictEqual(quotaHeat(49, 29), 'hot');     // 20 ahead
  assert.strictEqual(quotaHeat(48, 29), 'warm');    // 19 ahead
  assert.strictEqual(quotaHeat(30, 29), 'warm');    // just past the time
  assert.strictEqual(quotaHeat(29, 29), '');        // level with it
  assert.strictEqual(quotaHeat(10, 29), '');
  // near a line, judged on the share as it is (review 2026-12-04: rounded first, 40% with 20.33% gone was hot)
  assert.strictEqual(quotaHeat(40, 20.33), 'warm');
  assert.strictEqual(quotaHeat(30, 29.6), 'warm');
  assert.strictEqual(quotaHeat(75, 99), '');        // high share, time further gone: no color
  assert.strictEqual(quotaHeat(95, 99), '');
  assert.strictEqual(quotaHeat(95, 96), '');
  assert.strictEqual(quotaHeat(50, null), '');      // not counting down: no pace to judge
  assert.strictEqual(quotaHeat(95, null), '');
  assert.strictEqual(quotaHeat(100, 99), 'hot');     // used up: hot even level with the time
  assert.strictEqual(quotaHeat(100, null), 'hot');   // used up, no reset time to pace against
});

test('under a tenth of the period gone: not judged yet (asked 2026-12-04: 加寬限)', () => {
  assert.strictEqual(quotaHeat(30, 6.7), '');       // 20 minutes into 5 hours, 30% used: not yet judged by time
  assert.strictEqual(quotaHeat(40, 9.99), '');
  assert.strictEqual(quotaHeat(75, 5), '');         // grace: even 75% used is not judged yet
  assert.strictEqual(quotaHeat(100, 5), 'hot');      // but used up is hot even in the grace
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

test('how long it stays used up before the reset (asked 2026-12-07: 空窗幾天幾小時): days and hours, rounded down', () => {
  const W7 = QUOTA_SPAN['7 天'], H5 = QUOTA_SPAN['5 小時'];
  // 2 days gone, 45% used: out in 2.44 days, reset in 5: 2.56 days without (2 天 13 時)
  assert.strictEqual(quotaGap(45, 200 / 7, W7), '空窗約 2 天 13 時');
  // the coworker's case, 88% at 2 days: out in 6.5 hours, reset in 5 days: 4 天 17 時 (and a half)
  assert.strictEqual(quotaGap(88, 200 / 7, W7), '空窗約 4 天 17 時');
  assert.strictEqual(quotaGap(40, 20, H5), '空窗約 2 時');             // out in 1.5 hours, reset in 4: 2.5 (asked: no minutes)
  assert.strictEqual(quotaGap(25, 20, H5), '空窗約 1 時');             // out in 3 hours, reset in 4
  assert.strictEqual(quotaGap(21, 20, H5), '空窗不到 1 時');           // out in 225.7 minutes, reset in 240: 14.3 minutes
  assert.strictEqual(quotaGap(20, 19.99, H5), '空窗不到 1 時');        // level with the time, all but: seconds
  assert.strictEqual(quotaGap(2, 1.75, W7), '空窗約 21 時');           // exactly 21 hours, worked out as 75,599,999.99 ms
  assert.strictEqual(quotaGap(70, 50, W7), '空窗約 2 天 0 時');        // out in 1.5 days, reset in 3.5
  // the gap and the time to run out add up to the time to the reset, wherever it is said (used past the time gone);
  // days and hours only, never minutes
  for (const span of [W7, H5]) for (let tp = 10; tp < 100; tp += 0.7) for (let pct = Math.floor(tp) + 1; pct < 100; pct++) {
    // (the gap to the millisecond, as the page works it out: the times are no finer)
    const t = quotaGap(pct, tp, span), real = Math.round(span * (1 - tp / 100) - (tp / 100) * span * (100 - pct) / pct);
    assert.ok(!/分/.test(t), t);
    if (t === '空窗不到 1 時') { assert.ok(real < 3600e3, t + ' for ' + real); continue; }
    const m = t.match(/^空窗約 (?:(\d+) 天 (\d+) 時|(\d+) 時)$/);
    assert.ok(m, t);
    if (m[3] !== undefined) assert.ok(+m[3] >= 1 && +m[3] < 24, t);
    if (m[2] !== undefined) assert.ok(+m[2] < 24, t);
    const said = m[1] ? m[1] * 86400e3 + m[2] * 3600e3 : m[3] * 3600e3;
    assert.ok(said <= real && real - said < 3600e3, pct + '% at ' + tp + '%: ' + t + ' for ' + real);   // rounded down to the hour
  }
});
