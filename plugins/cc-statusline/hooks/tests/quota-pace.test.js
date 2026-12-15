#!/usr/bin/env node
// quota-pace: a limit used faster than its time goes is colored so (2026-12-04, a coworker's idea:
// two days of seven gone and 88% used should be red).
// Run: node hooks/tests/quota-pace.test.js
//
// Yellow once the share used passes the share of the period gone, red 20 points past it or more;
// pace alone (2026-12-15: no 50% yellow / 80% red by share alone, matching session-board; 100% alone
// is always red - used up, not a warning).
// Everything runs in a home of its own.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const W = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-pace-'));
let pass = 0, fail = 0, n = 0;
const check = (ok, label, detail) => { ok ? pass++ : fail++; console.log('  ' + (ok ? 'PASS' : '** FAIL **').padEnd(12) + label + (ok ? '' : '  -> ' + JSON.stringify(detail))); };
const sec = () => Math.floor(Date.now() / 1000);
const COLOR = { '\x1b[32m': 'green', '\x1b[33m': 'yellow', '\x1b[31m': 'red' };
const DAY = 86400, H = 3600;

// the status line for one session told these limits: the color each limit's bar is drawn in
function colors(five, seven, layout) {
  const h = path.join(W, 'h' + (++n)); fs.mkdirSync(path.join(h, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(h, '.claude', 'cc-statusline-rows.json'), JSON.stringify({ layout: layout || 'columns' }));
  const limits = { five_hour: five && { used_percentage: five[0], resets_at: five[1] == null ? null : sec() + five[1] }, seven_day: seven && { used_percentage: seven[0], resets_at: seven[1] == null ? null : sec() + seven[1] } };
  const x = spawnSync(process.execPath, [path.join(ROOT, 'statusline.js')], {
    input: JSON.stringify({ session_id: 's' + n, cwd: W, model: { id: 'claude-opus-5-5', display_name: 'x' }, cost: {}, rate_limits: limits }),
    env: Object.assign({}, process.env, { HOME: h, USERPROFILE: h, NODE_OPTIONS: '', COLUMNS: '200' }), encoding: 'utf8', timeout: 60000,
  });
  const out = x.stdout || '', of = (label) => { const m = out.match(new RegExp(label + '\\x1b\\[0m (\\x1b\\[\\d+m)[\\u2588\\u2591]')); return m ? COLOR[m[1]] || m[1] : null; };
  return { five: of('5h-quota'), seven: of('7d-quota'), out: out.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300) };
}

console.log('7 days (5 days left: 29% of the time gone)');
let c = colors(null, [88, 5 * DAY]); check(c.seven === 'red', '88% used: red', c);
c = colors(null, [60, 5 * DAY]); check(c.seven === 'red', '60% used, 31 points ahead: red', c);
c = colors(null, [45, 5 * DAY]); check(c.seven === 'yellow', '45% used, 16 points ahead: yellow', c);
c = colors(null, [25, 5 * DAY]); check(c.seven === 'green', '25% used, behind the time: green', c);
c = colors(null, [60, 1 * H]); check(c.seven === 'green', 'near the end (99% gone), 60% used: green, pace alone', c);
c = colors(null, [95, 1 * H]); check(c.seven === 'green', 'near the end, 95% used, time further gone: green, pace alone', c);
c = colors(null, [100, 1 * H]); check(c.seven === 'red', 'used up near the end: red', c);
console.log('5 hours (4 hours left: 20% of the time gone)');
c = colors([30, 4 * H], [10, 6 * DAY]); check(c.five === 'yellow', '30% used, 10 points ahead: yellow', c);
c = colors([45, 4 * H], [10, 6 * DAY]); check(c.five === 'red', '45% used, 25 points ahead: red', c);
c = colors([10, 4 * H], [10, 6 * DAY]); check(c.five === 'green', '10% used: green', c);
console.log('the other layout (stacked)');
c = colors([45, 4 * H], [45, 5 * DAY], 'stacked'); check(c.five === 'red' && c.seven === 'yellow', '5h 45% (25 ahead) red, 7d 45% (16 ahead) yellow', c);
console.log('under a tenth of the period gone: not judged yet');
c = colors([30, 4 * H + 40 * 60], [40, 6.5 * DAY]); check(c.five === 'green' && c.seven === 'green', '5h 30% at 6.7% gone, 7d 40% at 7.1% gone: green', c);
c = colors([60, 4 * H + 40 * 60], [10, 6 * DAY]); check(c.five === 'green', '5h 60% at 6.7% gone: green, grace', c);
c = colors([100, 4 * H + 40 * 60], [100, 6.5 * DAY]); check(c.five === 'red' && c.seven === 'red', 'used up in the grace: red', c);
// (no reset time: aggMax shows no window at all, so there is no 100% bar to color - the red rule
// for a missing reset lives in ccQuota and on the board, where a figure can arrive without one)
c = colors([30, 4 * H + 29 * 60], [10, 6 * DAY]); check(c.five === 'yellow', '5h 30% at 10.33% gone: judged by time again, 19.67 ahead: yellow', c);
c = colors([31, 4 * H + 29 * 60], [10, 6 * DAY]); check(c.five === 'red', '5h 31% at 10.33% gone: 20.67 ahead: red', c);
console.log('near the 20-point line (a share with a fraction: 3h59m left of 5h, 20.33% gone)');
c = colors([40, 3 * H + 59 * 60], [10, 6 * DAY]); check(c.five === 'yellow', '40% used, 19.67 points ahead: yellow, not red', c);
c = colors([41, 3 * H + 59 * 60], [10, 6 * DAY]); check(c.five === 'red', '41% used, 20.67 points ahead: red', c);

console.log(`\n${pass} passed, ${fail} failed`);
try { fs.rmSync(W, { recursive: true, force: true }); } catch (e) {}
process.exit(fail ? 1 : 0);
