'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/board-stalls.test.js
// The board stopped answering for seconds at a time (measured 2026-12-24 with 97 conversations on this computer: one
// /api/warroom took 4.8 to 6.6 s and a /api/ping sent with it waited 7.2 s; /api/stats took 205 to 409 ms each time).
// What was found, and is held here:
//  - the war room read every conversation's transcript for figures its page does not draw (only `usage` is drawn);
//  - the page asked for the war room again every 3 seconds though the one before had not come back;
//  - the cache of pages read kept 40, and with more conversations than that each pushed another out: none was ever found.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const W = require('../lib/warroom');
const H = require('../lib/history');
const S = require('../lib/sessions');

const made = [];
const tmp = () => { const d = tmpDir('sb-stalls-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const user = (text, id) => JSON.stringify({ type: 'user', uuid: id, timestamp: '2026-11-12T06:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text }] } });
const asst = (text, id) => JSON.stringify({ type: 'assistant', uuid: id, timestamp: '2026-11-12T06:00:05.000Z', message: { id: 'm' + id, model: 'claude-x', role: 'assistant', content: [{ type: 'text', text }] } });

test('the war room\'s figures for its page are built without opening one transcript', () => {
  const d = tmp();
  const o = { projectsDir: path.join(d, 'p'), stateDir: path.join(d, 'st') };
  fs.mkdirSync(o.stateDir, { recursive: true });
  const cwd = 'C:\\w\\proj', pdir = path.join(o.projectsDir, S.encodeCwd(cwd));
  fs.mkdirSync(pdir, { recursive: true });
  const sessions = [];
  for (let i = 0; i < 12; i++) {
    const sid = String(i).padStart(8, 'a') + '-1111-0000-0000-00000000000a';   // (told apart by their first part: the tracker files are named by it)
    fs.writeFileSync(path.join(pdir, sid + '.jsonl'), [user('問 ' + i, 'u' + i), asst('答 ' + i, 'a' + i)].join('\n') + '\n');
    fs.writeFileSync(path.join(o.stateDir, `claude-compacts-${S.sidKey(sid)}.json`), JSON.stringify({ count: i, last: 1 }));
    fs.writeFileSync(path.join(o.stateDir, `claude-msgcount-${S.sidKey(sid)}`), String(10 + i));
    sessions.push({ sessionId: sid, cwd, title: 't' + i, folder: 'proj', owner: 'board', status: i < 3 ? 'busy' : 'idle', group: i < 3 ? 'running' : 'quiet', since: 1 });
  }
  const open = fs.openSync, read = fs.readFileSync; let opened = 0;
  const isLog = (f) => typeof f === 'string' && f.endsWith('.jsonl');
  fs.openSync = function (f) { if (isLog(f)) opened++; return open.apply(fs, arguments); };
  fs.readFileSync = function (f) { if (isLog(f)) opened++; return read.apply(fs, arguments); };
  let w;
  try { w = W.build(sessions, Object.assign({ only: 'usage' }, o), Date.now()); } finally { fs.openSync = open; fs.readFileSync = read; }
  assert.strictEqual(opened, 0, 'no transcript opened for what the page does not draw');
  assert.strictEqual(w.usage.length, 12);
  const by = new Map(w.usage.map((u) => [u.sessionId, u]));
  assert.deepStrictEqual([by.get(sessions[5].sessionId).compacts, by.get(sessions[5].sessionId).messages], [5, 15], 'the figures the page joins in are all there');
  assert.deepStrictEqual([w.live, w.turns], [[], []], 'the parts not built are empty lists, not missing');
  // asked for whole (nothing said), it is as it was: the live rows and the finished turns
  const whole = W.build(sessions, o, Date.now());
  assert.deepStrictEqual([whole.live.length, whole.turns.length, whole.usage.length], [3, 9, 12]);
});

test('the cache of pages read keeps every conversation of a long list: 60 read twice are found 60 times the second time', () => {
  const d = tmp(), files = [];
  for (let s = 0; s < 60; s++) { const f = path.join(d, 's' + s + '.jsonl'); files.push(f); fs.writeFileSync(f, [user('q', 'u'), asst('a', 'a')].join('\n') + '\n'); }
  const first = files.map((f) => H.cachedHistory(f, { max: 120 }));
  const again = files.map((f) => H.cachedHistory(f, { max: 120 }));
  assert.strictEqual(again.filter((r, i) => r === first[i]).length, 60, 'every one given from the cache the second time round');
});

test('pollWar: not asked again while the one before has not come back, nor every 3 seconds after; opening the page asks at once', async () => {
  const a = page.indexOf('async function pollWar'), b = page.indexOf('function tickWar', a);
  assert.ok(a > 0 && b > a, 'pollWar is there');
  const pend = []; let drawn = 0, clock = 1000000;
  const g = { view: 'war', war: null, warShape: '', sessions: [], drawMonth() { drawn++; }, JSON, Date: { now: () => clock }, api: () => new Promise((r) => pend.push(r)) };
  vm.createContext(g); vm.runInContext(page.slice(a, b) + ';this.pollWar = pollWar;', g);
  const tick = () => new Promise((r) => setImmediate(r));
  g.pollWar(true); g.pollWar(); g.pollWar();
  assert.strictEqual(pend.length, 1, 'one asked, the others not while it is out');
  g.pollWar(true);
  assert.strictEqual(pend.length, 1, 'not even the page opening again asks a second while one is out');
  pend[0]({ ok: true, data: { usage: [{ sessionId: 'x', messages: 1 }] } }); await tick(); await tick();
  assert.strictEqual(g.war.usage[0].sessionId, 'x'); assert.strictEqual(drawn, 1);
  clock += 3000; g.pollWar();
  assert.strictEqual(pend.length, 1, 'the next poll, 3 seconds on: not asked');
  clock += 13000; g.pollWar();
  assert.strictEqual(pend.length, 2, '16 seconds on: asked');
  pend[1]({ ok: false, data: {} }); await tick(); await tick();
  g.pollWar(true);
  assert.strictEqual(pend.length, 3, 'the page opened: asked at once, and a failed answer does not hold the next');
  g.view = 'home'; pend[2]({ ok: true, data: { usage: [] } }); await tick(); await tick();
  assert.strictEqual(g.war.usage.length, 1, 'answered after the page was left: not taken');
  g.view = 'war'; clock += 20000; g.pollWar();
  assert.strictEqual(pend.length, 4, 'and it is not left held for ever by that');
});

// The button "有新版本，點我更新" with a conversation at work said 「做完再按一次這個鈕」 and left it to you to remember; the
// board has waited by itself since 0.55.0 (whenIdle), only /session-board used it.
const fab = (() => { const a = page.indexOf('function restartSaid('), b = page.indexOf('(function () {', a); return a > 0 && b > a ? page.slice(a, b) : ''; })();
test('the update button: conversations at work, the board is asked to restart by itself once they are done, and it is said so', () => {
  assert.ok(fab, 'restartSaid is there');
  assert.match(page, /api\('\/api\/restart', \{ onlyIfNewer: true, whenIdle: true \}\)/, 'the button asks the board to wait by itself');
  const g = {}; vm.createContext(g); vm.runInContext(fab + ';this.restartSaid = restartSaid;', g);
  const q = g.restartSaid({ status: 202, ok: true, data: { ok: true, restarted: false, queued: true, active: [{ sessionId: 'a', title: '甲' }, { sessionId: 'b', title: '乙' }], waitMinutes: 30, version: '0.95.2', newest: '0.98.3' } }, '都已是最新版');
  assert.strictEqual(q.state, 'queued');
  assert.match(q.text, /「甲」、「乙」/); assert.match(q.text, /自己重開/); assert.match(q.text, /30 分鐘/); assert.match(q.text, /0\.98\.3/);
  assert.doesNotMatch(q.text, /已是最新版 0\.95\.2/, 'not said to be the newest: it is waiting');
  assert.strictEqual(q.bad, false);
  // the others, as they were said before
  const same = g.restartSaid({ status: 200, ok: true, data: { ok: true, restarted: false, version: '0.98.3' } }, 's');
  assert.deepStrictEqual([same.state, same.text], ['same', 'plugin：s。看板已是最新版 0.98.3']);
  const going = g.restartSaid({ status: 200, ok: true, data: { ok: true, restarted: true, from: '0.95.2', to: '0.98.3' } }, 's');
  assert.deepStrictEqual([going.state, going.text], ['going', 'plugin：s。看板從 0.95.2 換成 0.98.3，重開中…']);
  const refused = g.restartSaid({ status: 409, ok: false, data: { ok: false, active: [{ sessionId: 'a', title: '甲' }], version: '0.95.2', newest: '0.98.3' } }, 's');
  assert.strictEqual(refused.state, 'blocked'); assert.match(refused.text, /「甲」 還在做事/); assert.strictEqual(refused.bad, true);
  const older = g.restartSaid({ status: 409, ok: false, data: { ok: false, error: '裝好的看板 0.0.1 比正在跑的 0.95.2 舊，不換回去' } }, 's');
  assert.deepStrictEqual([older.state, older.bad], ['failed', true]); assert.match(older.text, /不換回去/);
});
