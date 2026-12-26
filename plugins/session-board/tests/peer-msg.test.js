'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// A message from or to another conversation, in the real page served by the real board (asked 2026-12-11: 醜、要能快速
// 跳回去、快速知道來自哪個對話). Above it: the other conversation's face, its title, its folder and when; a button to
// open it. Claude Code names a conversation "<folder>-<first 8 of its id>"; one not on the board, or an address, has
// its name and no button.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-peer-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work', 'projects/sc']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const OTHER = path.join(HOME, 'Supplier_Code'); fs.mkdirSync(OTHER);
const SID = '11111111-2222-3333-4444-555555555555', SID2 = '6fb9c6eb-b458-47f2-9c1a-d99e1724257c';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([
  { sessionId: SID, cwd: WORK, title: '碳排頁', createdAt: Date.now() - 60000 },
  { sessionId: SID2, cwd: OTHER, title: '分頁統一', createdAt: Date.now() - 60000 },
]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
let u = 0; const id = () => 'u' + (++u);
const peer = (n, name, body) => ({ type: 'user', isMeta: true, uuid: id(), sessionId: SID, timestamp: ts(n), origin: Object.assign({ kind: 'peer', from: 'uds:\\\\.\\pipe\\LOCAL\\cc-msg-x', body }, name ? { name } : {}), message: { role: 'user', content: '<cross-session-message from="uds:x">' + body + '</cross-session-message>' } });
const L = [
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '改碳排頁' } },
  peer(1, 'Supplier_Code-6fb9c6eb', '內站前端的分頁統一已在本機提交，你可以改了。'),
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(2), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'SendMessage', input: { to: 'Supplier_Code-6fb9c6eb', message: '收到，我在那之後才改。' } }] } },
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"success":true}' }] } },
  peer(4, 'Gone-12345678', '一個不在看板上的對話。'),
  peer(5, '', '沒有名字的。'),
  // a reply naming conversations (asked 2026-12-11: "Supplier_Code-033526d5" in a reply - a button to go to it)
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(6), message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: [
    '這顆是碳排那個對話（Supplier_Code-6fb9c6eb）提交的。',
    '',
    '不是它的：x-6fb9c6eb、abc-6fb9c6ebx、commit 6fb9c6e，還有這個對話自己 work-11111111。',
  ].join('\n') }] } },
  // (one set of buttons per conversation in a message: the one in code in a message of its own)
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(7), message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: '- 寫在程式碼裡：`Supplier_Code-6fb9c6eb` 也一樣' }] } },
  // the end of an English sentence ("see X.") is fine; a file named after it is not it
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(8), message: { id: 'm4', role: 'assistant', content: [{ type: 'text', text: 'It was committed by Supplier_Code-6fb9c6eb.' }] } },
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(9), message: { id: 'm5', role: 'assistant', content: [{ type: 'text', text: 'A file: Supplier_Code-6fb9c6eb.jsonl only' }] } },
  // its name in the text and code that only has the same 8: the button by the name, at the end of the line - not by that code
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(10), message: { id: 'm6', role: 'assistant', content: [{ type: 'text', text: '分支 `fix-6fb9c6eb` 是 Supplier_Code-6fb9c6eb 開的' }] } },
  // to this conversation's own subagents (asked 2026-12-13: 標成「交代給子代理」、分開顯示、比較不重要): by its id, and by the
  // name it was given (told by the answer) - and a step, to compare with the 「N 個動作」 fold
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(10.5), message: { id: 'm6b', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'git status', description: 'Show status' } }] } },
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(11), message: { id: 'm7', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s1', name: 'SendMessage', input: { to: 'ae8496e35e346a963', message: '主對話即將改 wt/crs-be 的 3 個產品檔。\n收尾比對時把這 3 檔排除。', recipient_kind: 'agent' } }] } },
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(12), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s1', content: [{ type: 'text', text: '{"success":true,"message":"Message queued for delivery to ae8496e35e346a963 at its next tool round."}' }] }] } },
  { type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(13), message: { id: 'm8', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s2', name: 'SendMessage', input: { to: 'odsap-be', message: '追加一項：實測排序。' } }] } },
  { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(14), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s2', content: '{"success":true,"message":"Message sent to odsap-be\'s inbox"}' }] } },
  // from this conversation's own subagent while it works (asked 2026-12-18: it was drawn as 另一個對話傳來): as quiet, 子代理傳來
  { type: 'user', isMeta: true, uuid: id(), sessionId: SID, timestamp: ts(15), origin: { kind: 'peer', from: 'ae5b8bf2d2d395257', senderTaskId: 'ae5b8bf2d2d395257', name: 'qa-engineer', body: '環境阻擋：外站轉發到 8094。' }, message: { role: 'user', content: 'Another Claude session sent a message:\n<agent-message from="ae5b8bf2d2d395257">\n環境阻擋：外站轉發到 8094。\n</agent-message>' } },
  // your own message naming one (2026-12-26: its button stood outside the bubble, squeezed beside it)
  { type: 'user', uuid: 'mine1', sessionId: SID, timestamp: ts(16), message: { role: 'user', content: 'Session：Supplier_Code-6fb9c6eb 你去觀察一下這個session 他開工被卡住合理 但是為什麼他會一直問 正常問一次而已吧' } },
  // the same with a file, and with a quotation above it: the button after the words, before the file's card
  { type: 'user', uuid: 'mine2', sessionId: SID, timestamp: ts(17), message: { role: 'user', content: '看一下 Supplier_Code-6fb9c6eb 的檔\n\n［檔1］ C:\\x\\a.txt' } },
  { type: 'user', uuid: 'mine3', sessionId: SID, timestamp: ts(18), message: { role: 'user', content: '這是 Supplier_Code-6fb9c6eb 說的\n\n⟦引用 收件匣｜標題⟧\n原文一行\n⟦引用結束⟧' } },
];
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.writeFileSync(path.join(CLAUDE, 'projects', 'sc', SID2 + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'v1', sessionId: SID2, cwd: OTHER, timestamp: ts(0), message: { role: 'user', content: '統一分頁' } }) + '\n');

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
for (const view of [{ w: 1300 }, { w: 400 }, { w: 1300, dark: true }]) test('a message from another conversation: who, where from, a button to it (' + view.w + (view.dark ? ', dark' : '') + ')', async (t) => {
  let b, server, fail = 0; const fails = [];
  const check = (ok, what, got) => { if (!ok) { fail++; fails.push(what + '  →  ' + JSON.stringify(got)); } };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, colorScheme: view.dark ? 'dark' : 'light', serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .peer-msg', { timeout: 20000 }); await p.waitForTimeout(800);
    const rows = await p.evaluate(() => [...document.querySelectorAll('#col .peer-msg')].map((m) => ({ dir: m.classList.contains('in') ? 'in' : 'out', t: m.querySelector('.pm-who .t').textContent, m: m.querySelector('.pm-who .m').textContent, ava: m.querySelector('.pm-ava').textContent, go: m.querySelector('.pm-go') ? m.querySelector('.pm-go').textContent : null, body: m.querySelector('.cmt').textContent, goH: m.querySelector('.pm-go') ? Math.round(m.querySelector('.pm-go').getBoundingClientRect().height) : 0, goBg: m.querySelector('.pm-go') ? getComputedStyle(m.querySelector('.pm-go')).backgroundColor : '', page: getComputedStyle(document.getElementById('scroll')).backgroundColor, scheme: document.documentElement.dataset.scheme })));
    check(rows.length === 4, 'four messages between conversations', rows.length);
    const [a, o, g, n] = rows;
    // one told late, already read from the transcript: not drawn again; one not read yet: drawn, once (2026-12-23)
    const live = await p.evaluate((id) => { const n = () => document.querySelectorAll('#col .peer-msg').length, a = [n()], ev = (id) => onLive({ type: 'peer', dir: 'in', id, name: 'Supplier_Code-6fb9c6eb', text: '忙碌中送達', ts: Date.now() }); ev(id); a.push(n()); ev('u-new'); a.push(n()); ev('u-new'); a.push(n()); return a; }, L[1].uuid);
    check(live.join() === '4,4,5,5', 'told live: once, by its id', live);
    check(a && a.dir === 'in' && a.t === '分頁統一' && /^另一個對話傳來 · Supplier_Code · /.test(a.m) && a.ava === 'SU' && a.go === '前往對話' && /內站前端/.test(a.body), 'from a conversation on the board: its title, folder, a button', a);
    check(o && o.dir === 'out' && o.t === '分頁統一' && /^傳給這個對話 · Supplier_Code · /.test(o.m) && o.go === '前往對話', 'sent to it: the same, the other way', o);
    check(g && g.t === 'Gone-12345678' && /^另一個對話傳來 · Gone · /.test(g.m) && g.go === null, 'one not on the board: its name, no button', g);
    check(n && n.t === '另一個對話' && n.go === null, 'no name: no button', n);
    check(a && a.goBg && a.goBg !== 'rgba(0, 0, 0, 0)' && a.goBg !== a.page, 'the button has a colour of its own (DESIGN.md: 按鈕一定要有底色)', a && [a.goBg, a.page]);
    check(!!a && a.scheme === (view.dark ? 'dark' : 'light'), 'the scheme asked for', a && a.scheme);
    // to a subagent: one quiet folded line each, not a card - no face, no 前往對話; the id Claude Code made not shown, a name given is
    const subs = await p.evaluate(() => [...document.querySelectorAll('#col details.peer-sub')].map((d) => { const s = d.querySelector('summary'), cs = getComputedStyle(s); return { open: d.open, sum: s.textContent, to: d.querySelector('.ps-to') ? d.querySelector('.ps-to').textContent : null, card: !!d.querySelector('.pm-ava, .pm-go'), h: Math.round(s.getBoundingClientRect().height), color: cs.color, fs: cs.fontSize, ws: cs.whiteSpace }; }));
    const toolSum = await p.evaluate(() => { const s = document.querySelector('#col details.tools > summary'); return s ? { color: getComputedStyle(s).color, fs: getComputedStyle(s).fontSize } : null; });
    check(subs.length === 3, 'two messages to subagents and one from one, drawn apart from the four between conversations', subs);
    const [s1, s2, s3] = subs;
    check(s3 && !s3.open && /^子代理傳來qa-engineer 環境阻擋/.test(s3.sum) && s3.to === 'qa-engineer' && !s3.card, 'from a subagent: 子代理傳來, its name, folded, no card', s3);
    check(s1 && !s1.open && /^交代給子代理 主對話即將改 wt\/crs-be/.test(s1.sum) && s1.to === null && !/ae8496e35e346a963/.test(s1.sum) && !s1.card && s1.ws === 'nowrap', 'by its id: 交代給子代理 and the start of it, folded, no id, no card', s1);
    check(s2 && /^交代給子代理odsap-be 追加一項/.test(s2.sum) && s2.to === 'odsap-be' && !s2.card, 'by its name (told by the answer): the name shown', s2);
    check(s1 && s1.h < 60, 'one line, not a card', s1 && s1.h);
    check(s1 && toolSum && s1.color === toolSum.color && s1.fs === toolSum.fs, 'as quiet as the 「N 個動作」 fold: its colour and size', [s1 && s1.color, s1 && s1.fs, toolSum]);
    await p.click('#col details.peer-sub >> nth=0');
    const opened = await p.evaluate(() => { const d = document.querySelector('#col details.peer-sub'); return { open: d.open, text: d.querySelector('.cmt').textContent }; });
    check(opened.open && opened.text === '主對話即將改 wt/crs-be 的 3 個產品檔。\n收尾比對時把這 3 檔排除。', 'opened: the whole message', opened);
    if (process.env.SB_SHOTS) await (await p.$$('#col details.peer-sub'))[0].screenshot({ path: path.join(process.env.SB_SHOTS, 'peer-sub-' + view.w + (view.dark ? 'd' : '') + '.png') });
    if (process.env.SB_SHOTS) await (await p.$$('#col .peer-msg'))[0].screenshot({ path: path.join(process.env.SB_SHOTS, 'peer-test-' + view.w + (view.dark ? 'd' : '') + '.png') });
    // the button opens that conversation
    await p.click('#col .peer-msg .pm-go >> nth=0');
    await p.waitForFunction((sid) => location.hash === '#' + sid, SID2, { timeout: 10000 }).catch(() => {});
    const went = await p.evaluate(() => location.hash);
    check(went === '#' + SID2, '前往對話 opens the other conversation', went);
    // a conversation named in a reply: a button beside it to go to it; not for what only looks like one, nor this one
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .msg.assistant .rsm', { timeout: 20000 }).catch(() => {}); await p.waitForTimeout(800);
    const named = await p.evaluate(() => [...document.querySelectorAll('#col .msg.assistant p, #col .msg.assistant li')].filter((b) => /6fb9c6eb|11111111/.test(b.textContent)).map((b) => ({ text: b.textContent.slice(0, 30), btn: [...b.querySelectorAll('.rsm button')].map((x) => x.textContent), afterCode: !!(b.querySelector('code') && b.querySelector('code').nextSibling && b.querySelector('code').nextSibling.classList && b.querySelector('code').nextSibling.classList.contains('rsm')), last: !!(b.lastElementChild && b.lastElementChild.classList.contains('rsm')) })));
    // (the "→" of a button's label is drawn as an arrow: ICON_START)
    check(named.length === 6, 'six blocks naming ids', named);
    check(named[0] && named[0].btn.join() === '前往對話', 'a name in running text: a button to go to it', named[0]);
    check(named[1] && named[1].btn.length === 0, 'only "-" and 8 of its id, another id, a commit, this conversation itself: none', named[1]);
    check(named[2] && named[2].btn.join() === '前往對話' && named[2].afterCode, 'a name in code: the button right after it', named[2]);
    check(named[3] && named[3].btn.join() === '前往對話', 'at the end of a sentence, before its full stop', named[3]);
    check(named[4] && named[4].btn.length === 0, 'a file named after it: none', named[4]);
    check(named[5] && named[5].btn.join() === '前往對話' && !named[5].afterCode && named[5].last, 'code with only the same 8: the button by the name (the end of the line), not by that code', named[5]);
    // in your own message: inside the bubble, after the words, in a colour that is not the bubble's
    for (const mid of ['mine1', 'mine2', 'mine3']) {
      const mine = await p.evaluate((mid) => {
        const m = document.querySelector('#col .msg.user[data-id="' + mid + '"]'), bub = m && m.querySelector(':scope > div'), go = m && m.querySelector('.rsm button'); if (!go) return null;
        const a = bub.getBoundingClientRect(), g = go.getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(bub.querySelector('.own').firstChild); const w = [...r.getClientRects()].pop();
        const chip = bub.querySelector('.fchip'); go.focus({ focusVisible: true });
        return { n: m.querySelectorAll('.rsm button').length, t: go.textContent, inside: g.left >= a.left && g.right <= a.right && g.top >= a.top && g.bottom <= a.bottom, after: g.left >= w.right || g.top >= w.bottom - 1, chip: chip ? chip.getBoundingClientRect().top >= g.bottom : null, quoted: !!bub.querySelector('.quoted'), bubBg: getComputedStyle(bub).backgroundColor, goBg: getComputedStyle(go).backgroundColor, goInk: getComputedStyle(go).color, ring: getComputedStyle(go).outlineColor, bubInk: getComputedStyle(bub).color };
      }, mid);
      check(mine && mine.n === 1 && mine.t === '前往對話' && mine.inside && mine.after, mid + ', your own message: inside the bubble, after the words', mine);
      check(mine && mine.goBg !== 'rgba(0, 0, 0, 0)' && mine.goBg !== mine.bubBg && mine.goInk !== mine.goBg && mine.ring === mine.bubInk, mid + ': its colour is not the bubble\'s, its focus ring the bubble\'s ink', mine);
      check(mine && mine.chip === (mid === 'mine2' ? true : null) && mine.quoted === (mid === 'mine3'), mid + ': before the card of a file; under a quotation', mine);
    }
    if (process.env.SB_SHOTS) await (await p.$('#col .msg.user[data-id="mine2"]')).screenshot({ path: path.join(process.env.SB_SHOTS, 'mine-' + view.w + (view.dark ? 'd' : '') + '.png') });
    await p.click('#col .msg.assistant .rsm button >> nth=0');
    await p.waitForFunction((sid) => location.hash === '#' + sid, SID2, { timeout: 10000 }).catch(() => {});
    check((await p.evaluate(() => location.hash)) === '#' + SID2, 'its button opens that conversation', await p.evaluate(() => location.hash));
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
