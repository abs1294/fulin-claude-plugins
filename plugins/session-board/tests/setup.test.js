'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/setup.test.js - the first page: what this computer has (lib/setup.js)
const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/setup');

const NOW = Date.parse('2026-11-28T08:00:00Z');
const all = { 'cc-statusline': { newest: '1.11.1' }, 'plugin-manager': { newest: '0.20.1' }, goal2: { newest: '0.9.1' } };
const base = { platform: 'win32', node: '22.16.0', claude: '2.1.330', terminal: true, installed: all, latest: {}, limitsAt: NOW - 60e3, now: NOW, remote: { on: false }, inbox: {}, line: false };
const find = (r, k) => r.groups.flatMap((g) => g.items).find((x) => x.key === k);

test('everything everybody needs there: ready; the rest are a choice and do not count', () => {
  const r = S.check(base);
  assert.strictEqual(r.ready, true);
  assert.deepStrictEqual(r.groups.map((g) => g.key), ['need', 'core', 'more', 'connect']);
  assert.strictEqual(find(r, 'harness').state, 'missing');
  assert.strictEqual(find(r, 'phone').state, 'off');
  // plugin-manager is for those who use many of the plugins: missing, still ready (asked 2026-12-03)
  const inst = Object.assign({}, all); delete inst['plugin-manager'];
  const n = S.check(Object.assign({}, base, { installed: inst }));
  assert.deepStrictEqual([n.ready, n.groups.find((g) => g.items.some((x) => x.key === 'plugin-manager')).key], [true, 'more']);
  // goal2 optional too (asked 2026-12-03): not installed at all, still ready
  const ng = Object.assign({}, all); delete ng.goal2;
  const g = S.check(Object.assign({}, base, { installed: ng }));
  assert.deepStrictEqual([g.ready, find(g, 'goal2').state, g.groups.find((x) => x.items.some((y) => y.key === 'goal2')).key], [true, 'missing', 'more']);
});

test('a plugin everybody should have missing: not ready, with what it gives, what is missing without it, and an install', () => {
  const inst = Object.assign({}, all); delete inst['cc-statusline'];
  const r = S.check(Object.assign({}, base, { installed: inst }));
  const cs = find(r, 'cc-statusline');
  assert.strictEqual(r.ready, false);
  assert.deepStrictEqual([cs.state, cs.ok, cs.action], ['missing', false, { kind: 'install', plugin: 'cc-statusline' }]);
  assert.match(cs.gives, /額度/); assert.match(cs.without, /空的/);
});

test('對外連線 off for plugins: still listed as missing, but no install button (it would only be refused) - and says where to switch it on', () => {
  const inst = Object.assign({}, all); delete inst['plugin-manager'];
  const r = S.check(Object.assign({}, base, { installed: inst, outPlugins: false }));
  const pm = find(r, 'plugin-manager');
  assert.deepStrictEqual([pm.state, pm.action], ['missing', null]);
  assert.match(pm.detail, /對外連線.*外掛搜尋與推薦/);
  assert.deepStrictEqual(find(S.check(Object.assign({}, base, { installed: inst })), 'plugin-manager').action, { kind: 'install', plugin: 'plugin-manager' }, 'on: the button');
  // the switch for all of it off: that one named (the kind's is greyed then, not off - review 2026-12-02)
  const whole = find(S.check(Object.assign({}, base, { installed: inst, outPlugins: false, outAll: false })), 'plugin-manager');
  assert.match(whole.detail, /打開「對外連線」$/);
  const upd = find(S.check(Object.assign({}, base, { installed: Object.assign({}, all, { 'cc-statusline': { newest: '1.9.0' } }), outUpdates: false, outAll: false })), 'cc-statusline');
  assert.match(upd.detail, /（對外連線關著，不在這裡更新）/);
});

test('對外連線 off for versions: a newer one asked of GitHub before is not said to be new, and no update button', () => {
  let r = S.check(Object.assign({}, base, { latest: { goal2: '0.9.2' }, outUpdates: false }));
  assert.deepStrictEqual([find(r, 'goal2').state, find(r, 'goal2').action], ['ok', null]);
  r = S.check(Object.assign({}, base, { installed: Object.assign({}, all, { 'cc-statusline': { newest: '1.9.0' } }), outUpdates: false }));
  assert.deepStrictEqual([find(r, 'cc-statusline').state, find(r, 'cc-statusline').action], ['old', null], 'too old for the board (known here): still said, no button');
  assert.match(find(r, 'cc-statusline').detail, /版本與更新/);
});

test('cc-statusline older than the board needs, or a newer one out: an update', () => {
  let r = S.check(Object.assign({}, base, { installed: Object.assign({}, all, { 'cc-statusline': { newest: '1.9.0' } }) }));
  assert.deepStrictEqual([find(r, 'cc-statusline').state, find(r, 'cc-statusline').action.kind], ['old', 'update']);
  assert.match(find(r, 'cc-statusline').detail, /1\.11\.0 以上/);
  assert.strictEqual(r.ready, false, 'cc-statusline is needed: an old one is something missing');
  r = S.check(Object.assign({}, base, { latest: { goal2: '0.9.2' } }));
  assert.deepStrictEqual([find(r, 'goal2').state, find(r, 'goal2').action.kind], ['old', 'update']);
  // goal2 optional (2026-12-03): its update still offered, but nothing missing on this computer
  assert.strictEqual(r.ready, true);
  assert.ok(r.groups.find((g) => g.key === 'more').items.some((x) => x.key === 'goal2'), 'goal2 among the optional');
});

test('cc-statusline installed but its figures not coming in: not ok, and says why', () => {
  let r = S.check(Object.assign({}, base, { limitsAt: 0 }));
  assert.deepStrictEqual([find(r, 'cc-statusline').state, r.ready], ['stale', false]);
  // old, with nothing answered since: as it should be, not a fault (2026-12-01)
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3 }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok', 'quiet hours: nothing missing');
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3, limitsTried: NOW - 3 * 3600e3 }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok', 'last asked and answered at the same time, long ago: just quiet');
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3, limitsTried: NOW - 3 * 3600e3 + 20 * 60e3 }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok', 'asked again within the half hour: not yet failing');
  // asked an hour after its last answer, and not answered: the asking is failing
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3, limitsTried: NOW - 2 * 3600e3 }));
  assert.deepStrictEqual([find(r, 'cc-statusline').state, r.ready], ['stale', false]);
  assert.match(find(r, 'cc-statusline').detail, /查不到.*2 小時前.*沒有查到.*3 小時前/);
  // an asking under way (tried written before it asks, at after): let finish, not a failure
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3, limitsTried: NOW - 1000 }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok', 'asking now');
  // an old cc-statusline without tried: as quiet
  r = S.check(Object.assign({}, base, { limitsAt: NOW - 3 * 3600e3 }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok');
  // an account with no limits (an API key): nothing to read, not missing
  r = S.check(Object.assign({}, base, { limitsAt: 0, limitsNone: true }));
  assert.strictEqual(find(r, 'cc-statusline').state, 'ok'); assert.match(find(r, 'cc-statusline').detail, /沒有額度限制/);
});

test('what is needed to run: Node too old, no claude, no terminal', () => {
  const r = S.check(Object.assign({}, base, { node: '22.4.1', claude: '', terminal: false, platform: 'darwin' }));
  assert.deepStrictEqual(['node', 'claude', 'terminal'].map((k) => find(r, k).state), ['old', 'missing', 'missing']);
  assert.strictEqual(find(r, 'terminal').name, 'Terminal');
  assert.strictEqual(r.ready, false);
});

test('the phone: off, on and listening, on but not reached', () => {
  assert.strictEqual(find(S.check(Object.assign({}, base, { remote: { on: true, listening: true } })), 'phone').state, 'ok');
  const p = find(S.check(Object.assign({}, base, { remote: { on: true, listening: false } })), 'phone');
  assert.deepStrictEqual([p.state, p.action], ['stale', null]);
  assert.deepStrictEqual(find(S.check(Object.assign({}, base, { remote: { on: false } })), 'phone').action, { kind: 'phone' });
  assert.match(find(S.check(Object.assign({}, base, { inbox: { gmail: true, teams: true } })), 'inbox').detail, /Gmail、Teams/);
});

test('where a plugin is: for some projects only it says so; cc-statusline there only is not ok (other projects have no figures)', () => {
  const inst = Object.assign({}, all, { goal2: { newest: '0.9.1', installs: [{ scope: 'project', project: 'C:/a' }, { scope: 'project', project: 'C:/b' }] }, 'cc-statusline': { newest: '1.11.1', installs: [{ scope: 'project', project: 'C:/a' }] } });
  const r = S.check(Object.assign({}, base, { installed: inst }));
  assert.deepStrictEqual([find(r, 'goal2').state, find(r, 'goal2').detail], ['ok', '目前 0.9.1，只裝在 2 個專案']);
  const cs = find(r, 'cc-statusline');
  assert.deepStrictEqual([cs.state, cs.action], ['stale', { kind: 'install', plugin: 'cc-statusline' }]);
  assert.match(cs.detail, /其他專案的對話不會有/);
  assert.strictEqual(r.ready, false);
});

test('a newer one out but no plugin-manager to update it with: no update button, and it says what to install first', () => {
  const inst = Object.assign({}, all); delete inst['plugin-manager'];
  const g = find(S.check(Object.assign({}, base, { installed: inst, latest: { goal2: '0.9.2' } })), 'goal2');
  assert.deepStrictEqual([g.state, g.action], ['old', null]);
  assert.match(g.detail, /claude plugin update goal2@fulin-plugins.*或裝 plugin-manager/);
  assert.ok(S.MORE.every((x) => x.without), 'every one says what is missing without it');
});

test('cc-statusline for a project only and old as well: installed for you, not updated (an update would leave it where it was)', () => {
  const inst = Object.assign({}, all, { 'cc-statusline': { newest: '1.9.0', installs: [{ scope: 'project', project: 'C:/a' }] } });
  const cs = find(S.check(Object.assign({}, base, { installed: inst, latest: { 'cc-statusline': '1.11.1' } })), 'cc-statusline');
  assert.deepStrictEqual([cs.state, cs.action], ['stale', { kind: 'install', plugin: 'cc-statusline' }]);
});
