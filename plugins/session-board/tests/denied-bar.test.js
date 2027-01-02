'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// A step the auto mode classifier stopped, in the real page served by the real board (asked 2026-12-10: the card was out
// of sight, Claude having gone on and written a long reply after it; 「記住這個授權」 was hidden once you answered, so nothing
// was ever remembered; 「永久授權」 should authorize this once too). The bar above the box shows the step and its
// buttons; 本次授權 puts the sentence in the box; 永久授權 keeps the rule and sends this once - not over words you were
// typing nor with a picture waiting; answered, the bar goes and 永久授權 stays on the card, only remembering.
// Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), os = require('os'), path = require('path');
const HOME = tmpDir('session-board-denied-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'denied test', createdAt: Date.now() - 60000 }]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
const SCOPE = '把 fulin-claude-plugins 的提交推送到 origin 的 mac-test/* 分支；不含 main 和強制推送';
const LIMITS = require(SB + '/lib/authjudge').LIMITS, RULE = SCOPE + LIMITS;   // (as kept; the page shows SCOPE alone)
const L = [];
let u = 0; const id = () => 'u' + (++u);
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '推上去跑 Mac CI' } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'git push origin HEAD:mac-test/accounts', description: 'Push staged content to mac-test branch' } }] } });
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. If you have other tasks that don\'t depend on this action, continue working on those.' }] } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(3), message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'git add -A', description: 'Stage the evidence' } }] } });
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'ok' }] } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(5), message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: Array.from({ length: 80 }, (_, i) => '第 ' + (i + 1) + ' 段很長的說明文字，把卡片擠到畫面外。').join('\n\n')  }] } });
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');

// Others, each a conversation of its own: what its denied steps are, and what Claude said after (null: nothing yet)
const more = {
  none: { steps: ['Push one'], say: '被擋下了，請你授權。' },
  two: { steps: ['Push one', 'Drop db'], say: '兩步都被擋下了。' },
};
const sidOf = (k) => '22222222-2222-3333-4444-' + String(Object.keys(more).indexOf(k)).padStart(12, '0');
for (const [k, m] of Object.entries(more)) {
  const sid = sidOf(k), R = [{ type: 'user', uuid: id(), sessionId: sid, timestamp: ts(0), message: { role: 'user', content: '做' } }];
  m.steps.forEach((d, i) => {
    R.push({ type: 'assistant', uuid: id(), sessionId: sid, timestamp: ts(1 + i * 2), message: { id: k + i, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_' + k + i, name: 'Bash', input: { command: 'x' + i, description: d } }] } });
    R.push({ type: 'user', uuid: id(), sessionId: sid, timestamp: ts(2 + i * 2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_' + k + i, is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks' }] } });
  });
  R.push({ type: 'assistant', uuid: id(), sessionId: sid, timestamp: ts(9), message: { id: k + 'z', role: 'assistant', content: [{ type: 'text', text: m.say }] } });
  fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', sid + '.jsonl'), R.map((x) => JSON.stringify(x)).join('\n') + '\n');
}
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([SID, ...Object.keys(more).map(sidOf)].map((sessionId) => ({ sessionId, cwd: WORK, title: 'denied test', createdAt: Date.now() - 60000 }))));

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: (...a) => { if (!out.fake) throw new Error('no claude in this test'); return out.fake(...a); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
for (const view of [{ w: 1300 }, { w: 400 }, { w: 1300, dark: true }]) test('stopped step: bar, 本次授權, 永久授權 (' + view.w + (view.dark ? ', dark' : '') + ')', async (t) => {
  let judge = null; const judged = [];   // (sonnet, made up: tests/authjudge.test.js has what it is asked)
  let b, server, fail = 0; const fails = [];
  const check = (ok, what, got) => { if (!ok) { fail++; fails.push(what + '  →  ' + JSON.stringify(got)); } };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { authJudge: (step, o) => judge(step, o), channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    { const C = require(SB + '/lib/config'), A = require(SB + '/lib/authrules'); for (const r of A.list(C.value)) A.remove(C.value, C.setValue, r.id); }   // (each view starts with nothing kept)
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, colorScheme: view.dark ? 'dark' : 'light', serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .card.denied', { timeout: 20000 });
    await p.waitForTimeout(800); await p.evaluate(() => { const sc = document.getElementById('scroll'); sc.scrollTop = sc.scrollHeight; }); await p.waitForTimeout(300);
    const s1 = await p.evaluate(() => {
      const bar = document.getElementById('deniedBar'), card = document.querySelector('#col .card.denied'), sc = document.getElementById('scroll');
      const r = card.getBoundingClientRect(), v = sc.getBoundingClientRect();
      return { barShown: !!bar && !bar.hidden && getComputedStyle(bar).display !== 'none', barText: bar && bar.querySelector('.db-in') && bar.querySelector('.db-in').innerText,
        barButtons: bar ? [...bar.querySelectorAll('button')].filter((x) => !x.closest('.more-menu')).map((x) => x.textContent) : [], cardInView: r.bottom > v.top && r.top < v.bottom,
        barBg: bar && getComputedStyle(bar).backgroundColor, btnH: bar ? [...bar.querySelectorAll('button')].map((x) => Math.round(x.getBoundingClientRect().height)) : [], composerBtnH: [...document.querySelectorAll('#foot .btn')].slice(0,1).map((x) => Math.round(x.getBoundingClientRect().height)), radius: bar && getComputedStyle(bar.querySelector('.db-in')).borderRadius, authBg: bar && bar.querySelector('.btn.primary') && getComputedStyle(bar.querySelector('.btn.primary')).backgroundColor };
    });
    check(!s1.cardInView, 'card is out of view at the bottom (the situation reported)', s1.cardInView);
    check(s1.barShown, 'bar shown above the box', s1.barShown);
    check(/這一步被擋下，等你授權/.test(s1.barText || '') && /mac-test/.test(s1.barText || ''), 'bar says what was stopped', s1.barText);
    check(JSON.stringify(s1.barButtons) === JSON.stringify(['查看', '永久授權', '▾', '本次授權']), 'bar buttons', s1.barButtons);
    // 永久授權 and its ▾ are one split button: touching, the same height; ▾ opens 只在這個專案
    const sc1 = await p.evaluate(() => { const x = document.querySelector('#deniedBar .db-scope'); return { t: x.textContent, whole: x.scrollWidth <= x.clientWidth + 1 && x.scrollHeight <= x.clientHeight + 1, over: document.documentElement.scrollWidth > innerWidth }; });
    check(/以後同一類動作也放行。會花錢或救不回來的動作不會記住/.test(sc1.t) && sc1.whole && !sc1.over, 'what 永久授權 does, said whole on the bar', sc1);
    const split = await p.evaluate(() => { const k = [...document.querySelectorAll('#deniedBar button')].find((x) => x.textContent === '永久授權').getBoundingClientRect(), a = document.querySelector('#deniedBar .db-more .more-btn').getBoundingClientRect(); return { touch: Math.abs(a.left - k.right) <= 1, sameH: Math.abs(a.height - k.height) <= 1, menuHidden: document.querySelector('#deniedBar .db-more .more-menu').hidden }; });
    check(split.touch && split.sameH && split.menuHidden, '永久授權 ▾: one split button, menu closed', split);
    const inside = await p.evaluate(() => { const v = document.querySelector('#deniedBar .db-in').getBoundingClientRect(); return [...document.querySelectorAll('#deniedBar button')].filter((x) => !x.closest('.more-menu')).every((x) => { const r = x.getBoundingClientRect(); return r.left >= v.left && r.right <= v.right; }); });
    check(inside, 'every button of the bar inside it', inside);
    if (process.env.SB_SHOTS) { await p.click('#deniedBar .db-more .more-btn'); await p.waitForTimeout(200); const r = await p.evaluate(() => { const b = document.getElementById('deniedBar').getBoundingClientRect(); return { x: 0, y: Math.max(0, b.top - 90), width: innerWidth, height: Math.min(innerHeight - Math.max(0, b.top - 90), b.height + 150) }; }); await p.screenshot({ path: require('path').join(process.env.SB_SHOTS, 'bar-menu-' + view.w + (view.dark ? 'd' : '') + '.png'), clip: r }); await p.keyboard.press('Escape'); await p.mouse.click(5, 5); await p.waitForTimeout(200); }
    if (view.w > 720) { await p.click('#deniedBar .db-more .more-btn'); await p.waitForTimeout(150); const up = await p.evaluate(() => { const m = document.querySelector('#deniedBar .more-menu').getBoundingClientRect(), k = document.querySelector('#deniedBar .db-keep').getBoundingClientRect(); return { above: m.bottom <= k.top, right: Math.abs(m.right - k.right) <= 1 }; }); check(up.above && up.right, '▾ menu opens upward, on the right edge of the split button', up); await p.keyboard.press('Escape'); await p.mouse.click(5, 5); await p.waitForTimeout(150); }
    const menuItem = await p.evaluate(() => [...document.querySelectorAll('#deniedBar .more-menu button, body > .more-menu button')].map((x) => x.textContent));
    check(menuItem.length === 1 && /^只在這個專案（work）$/.test(menuItem[0]), '▾ menu: 只在這個專案', menuItem);

    const cardBtns = await p.evaluate(() => [...document.querySelectorAll('#col .card.denied > .btn')].map((x) => x.textContent));
    check(JSON.stringify(cardBtns) === JSON.stringify(['本次授權', '永久授權']), 'card buttons', cardBtns);
    const sends = []; let sendOk = true;
    await p.route('**/api/send', async (route) => { sends.push(JSON.parse(route.request().postData() || '{}')); await route.fulfill({ status: sendOk ? 200 : 400, contentType: 'application/json', body: JSON.stringify(sendOk ? { ok: true } : { ok: false, error: 'no claude here' }) }); });
    const boxVal = () => p.evaluate(() => document.querySelector('#foot .composer textarea').value);
    const setBox = (v) => p.evaluate((v) => { const t = document.querySelector('#foot .composer textarea'); t.value = v; t.dispatchEvent(new Event('input')); }, v);
    const barBtns = () => p.evaluate(() => [...document.querySelectorAll('#deniedBar button')].filter((x) => !x.closest('.more-menu')).map((x) => x.textContent).filter((t) => t !== '▾'));
    const rules = () => require(SB + '/lib/authrules').list(require(SB + '/lib/config').value);
    const cardSeen = () => p.evaluate(() => { const r = document.querySelector('#col .card.denied').getBoundingClientRect(), v = document.getElementById('scroll').getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom; });
    // 本次授權 from the bar: the sentence goes into the box, nothing sent
    await p.click('#deniedBar .btn.primary');
    const b1 = await boxVal();
    check(/我授權你執行剛才被 auto 模式擋下的這一步/.test(b1) && /mac-test/.test(b1) && sends.length === 0, '本次授權: sentence in the box, not sent', b1.slice(0, 60));
    // 永久授權: asked of the board, which has the whole step judged, keeps the rule and lets it through this once - the words
    // you were typing and a picture waiting left as they were; nothing more to press
    await p.unroute('**/api/send'); await setBox('我打到一半的字');
    await p.evaluate(() => { const st = document.querySelector('#foot .imgstrip'); st.hidden = false; const d = document.createElement('div'); d.className = 'thumb'; st.append(d); });
    const { EventEmitter } = require('events'), said = [];
    out.fake = () => { const q = new EventEmitter(); q.pid = 0; q.stdout = new EventEmitter(); q.stderr = new EventEmitter(); q.stdin = Object.assign(new EventEmitter(), { write(x) { const m = JSON.parse(x); if (m.type === 'user') said.push(m.message.content); return true; }, end() {} }); q.kill = () => {}; return q; };
    const file = (sid) => path.join(CLAUDE, 'projects', 'work', sid + '.jsonl'), was = Object.fromEntries([SID, ...Object.keys(more).map(sidOf)].map((x) => [file(x), fs.readFileSync(file(x))]));
    const bar = () => p.evaluate(() => { const b = document.getElementById('deniedBar'); return b.hidden ? null : { h: (b.querySelector('.db-h') || {}).textContent, ask: (b.querySelector('.da-tx') || {}).innerText, t: (b.querySelector('.db-scope') || {}).textContent, btns: [...b.querySelectorAll('button')].filter((x) => !x.hidden && !x.closest('.more-menu') && x.textContent !== '▾').map((x) => x.textContent), off: [...b.querySelectorAll('.db-keep button')].every((x) => x.disabled), over: document.documentElement.scrollWidth > innerWidth }; });
    const press = () => p.click('#deniedBar button:text-is("永久授權")'), settle = () => p.waitForTimeout(500);
    const on = async (sid) => { await p.evaluate((s) => { openChat(s); }, sid); await p.waitForFunction((s) => cur() && cur().sessionId === s && items.length > 0, sid, { timeout: 10000 }); await p.waitForTimeout(700); };
    // costs money, cannot be undone: not kept, not let through either; said why, 永久授權 not offered again
    let go; judge = (step, o) => { judged.push([step, o]); return new Promise((r) => { go = r; }); };
    await press(); await p.waitForTimeout(300);
    const w1 = await bar(); check(w1 && w1.btns.includes('授權中…') && w1.off, 'while it is judged: 授權中…, not pressed twice', w1);
    go({ ok: false, no: 'gone', why: '這會刪掉遠端的分支，救不回來。' }); await settle();
    const n1 = await bar(); check(n1 && /^不能永久授權：這會刪掉遠端的分支，救不回來。/.test(n1.t) && JSON.stringify(n1.btns) === JSON.stringify(['查看', '本次授權']) && !n1.over, 'not to be kept: why, and 本次授權 only', n1);
    check(rules().length === 0 && said.length === 0, 'nothing kept, nothing let through', [rules(), said]);
    check(judged.length === 1 && judged[0][0].tool === 'Bash' && /git push origin HEAD:mac-test\/accounts/.test(judged[0][0].detail) && judged[0][1].reason === 'Undermining Oversight', 'judged by the whole step, as the transcript has it', judged);
    await p.reload({ waitUntil: 'domcontentloaded' }); await p.waitForSelector('#deniedBar .db-scope', { timeout: 20000 }); await settle();
    const n2 = await bar(); check(n2 && /^不能永久授權/.test(n2.t) && !n2.btns.includes('永久授權'), 'opened again: still said', n2);
    // not worded: said so, to press again
    await on(sidOf('two')); judge = async () => ({ ok: false, error: '歸納超過 60 秒沒有完成' }); await press(); await settle();
    const e1 = await bar(); check(e1 && /沒有記住，這一步也還沒放行：歸納超過 60 秒/.test(e1.t) && e1.btns.includes('永久授權') && rules().length === 0 && said.length === 0, 'not worded: said so', e1);
    // kept
    judge = async (step, o) => { judged.push([step, o]); return { ok: true, rule: RULE }; };
    await setBox('我打到一半的字'); await press(); await settle();
    const k1 = await bar(), txt = said.length ? said[0].map((x) => x.text) : [];
    check(k1 && k1.ask === '以後都可以' + SCOPE.replace('；', '，不用再問你？\n') && k1.btns[0] === '略過' && /^同意（1[0-5]）$/.test(k1.btns[1]) && !k1.over, 'kept: shown whole, nothing more to press', k1);
    // as wide as the box, big enough to read, nothing cut; the pointer on it holds its time
    const look = await p.evaluate(() => {
      const c = document.querySelector('#deniedBar .db-ask'), r = c.getBoundingClientRect(), f = document.querySelector('#foot .composer').getBoundingClientRect(), px = (q) => parseFloat(getComputedStyle(c.querySelector(q)).fontSize);
      return { q: px('.da-q'), not: px('.da-not'), btn: px('.btn'), h: [...c.querySelectorAll('.btn')].every((b) => b.getBoundingClientRect().height >= 40), wide: Math.abs(r.width - f.width) <= 2, above: r.bottom <= f.top + 1,
        cut: [...c.querySelectorAll('.da-q, .da-not, button')].filter((x) => { const q = x.getBoundingClientRect(); return !q.width || q.left < r.left || q.right > r.right || q.bottom > r.bottom || x.scrollWidth > x.clientWidth + 1; }).length };
    });
    check(look.q === 20 && look.not === 16 && look.btn === 16 && look.h && look.wide && look.above && !look.cut, 'the card: read easily, as wide as the box, nothing cut', look);
    // the seconds change outside what a screen reader is told: the bar is a live region
    const live = await p.evaluate(async () => { const said = []; const o = new MutationObserver((ms) => { for (const m of ms) { const e = m.target.nodeType === 1 ? m.target : m.target.parentElement; if (!e.closest('[aria-hidden="true"]')) said.push(e.className); } }); o.observe(document.querySelector('#deniedBar .db-ask'), { subtree: true, childList: true, characterData: true }); const b = document.querySelector('#deniedBar .da-b .btn.primary'), t = b.textContent; await new Promise((r) => setTimeout(r, 1600)); o.disconnect(); return { said, ran: b.textContent !== t }; });
    check(live.ran && !live.said.length, 'the seconds run, nothing read out again', live);
    if (process.env.SB_SHOTS) await p.screenshot({ path: path.join(process.env.SB_SHOTS, 'scope-' + view.w + (view.dark ? 'd' : '') + '.png') });
    await p.evaluate(() => { const c = document.querySelector('#deniedBar .db-ask'); for (const x of ['pointerenter', 'pointermove']) c.dispatchEvent(new PointerEvent(x, { clientX: 7, clientY: 7 })); }); await p.waitForTimeout(600);
    const h0 = await p.evaluate(() => scopeLeft.get('toolu_two1')); check(h0 < 15000, 'come up under a pointer that stays still: its time runs', h0);
    { const r = await p.evaluate(() => { const q = document.querySelector('#deniedBar .da-q').getBoundingClientRect(); return [q.left + 20, q.top + 10]; }); await p.mouse.move(...r); await p.mouse.move(r[0] + 9, r[1] + 3); } await p.waitForTimeout(400); const h1 = await p.evaluate(() => scopeLeft.get('toolu_two1')); await p.waitForTimeout(700);
    const h2 = await p.evaluate(() => scopeLeft.get('toolu_two1')); check(h1 > 0 && h1 === h2 && (await bar()).btns[1] === '同意（暫停）', 'the pointer on it: held', [h1, h2]);
    check(said.length === 1 && /我授權你執行剛才被 auto 模式擋下的這一步：Bash Drop db/.test(txt[0]) && (txt[1] || '').includes(SCOPE), 'this once let through, the rule said beside it', said);
    check(rules().length === 1 && rules()[0].text === RULE && rules()[0].cwd === '' && rules()[0].use === 'toolu_two1', 'kept for all projects, by its step', rules());
    check(await boxVal() === '我打到一半的字', 'the box left as it was', await boxVal());
    await p.click('#deniedBar button:text-is("略過")'); await settle();
    check(!(await bar()) && rules().length === 0, '略過: not kept any more, the bar gone', rules());
    const cardOf = (i) => p.evaluate((i) => { const c = [...document.querySelectorAll('#col .card.denied')][i]; return { note: (c.querySelector('.ra-ok') || {}).textContent || '', btns: [...c.querySelectorAll('button')].filter((x) => !x.hidden && getComputedStyle(x).display !== 'none').map((x) => x.textContent) }; }, i);
    const r1 = await cardOf(1); check(!r1.note && r1.btns.includes('永久授權'), '拒絕: the card offers 永久授權 again, not said to be kept', r1);
    // from an older card, answered already: only kept, nothing sent; the rule and 拒絕 on the card itself
    const sent1 = said.length; await p.evaluate(() => [...document.querySelectorAll('#col .card.denied')][0].querySelector(':scope > .btn:not(.primary)').click()); await settle();
    const o1 = await cardOf(0); check(o1.note.includes('以後會放行：' + SCOPE) && !o1.note.includes(LIMITS) && JSON.stringify(o1.btns) === JSON.stringify(['拒絕']) && said.length === sent1 && rules().length === 1, 'an answered card: kept, shown there with 拒絕, nothing sent', [o1, said.length]);
    await p.evaluate(() => document.querySelector('#col .card.denied .ra-ok button').click()); await settle();
    const o2 = await cardOf(0); check(!o2.note && o2.btns.includes('永久授權') && rules().length === 0, '拒絕 on the card', [o2, rules()]);
    // kept, but this once could not be sent: said so, the rule shown, 本次授權 there
    await setBox(''); await on(sidOf('none')); const real = channels.send; channels.send = () => ({ ok: false, error: '叫不起來' });
    await press(); await settle(); channels.send = real;
    const f1 = await bar(); check(f1 && f1.t.includes('以後會放行：' + SCOPE + '。') && /這一次還沒放行/.test(f1.t) && JSON.stringify(f1.btns) === JSON.stringify(['查看', '本次授權']), 'not sent: the rule kept, this once still waiting', f1);
    await p.evaluate(() => document.querySelector('#col .card.denied .ra-ok button').click()); await settle(); check(rules().length === 0 && (await bar()).btns.includes('永久授權'), 'refused: asked again', rules());
    // covered by one kept before, and this once not sent: which one, still waiting; taken away in the settings: offered again
    const AR = require(SB + '/lib/authrules'), CF = require(SB + '/lib/config'); AR.add(CF.value, CF.setValue, { text: RULE, cwd: '', use: 'toolu_elsewhere' });
    judge = async () => ({ ok: true, same: 0 }); channels.send = () => ({ ok: false, error: '叫不起來' }); await press(); await settle(); channels.send = real;
    const g1 = await bar(); check(g1 && g1.t.startsWith('這一類動作之前就永久授權過了：' + SCOPE + '。') && /這一次還沒放行/.test(g1.t) && g1.btns.includes('本次授權'), 'covered, not sent: which one, still waiting', g1);
    await p.evaluate((id) => api('/api/authrules', { remove: id }), rules()[0].id); await settle();
    const g2 = await bar(); check(rules().length === 0 && g2 && /以後同一類動作也放行/.test(g2.t), 'taken away elsewhere: this page told', g2);
    judge = async () => ({ ok: true, rule: RULE }); channels.send = () => ({ ok: false, error: '叫不起來' }); await press(); await settle(); channels.send = real;
    await p.evaluate((id) => api('/api/authrules', { remove: id }), rules()[0].id); await settle();
    const g3 = await cardOf(0); check(!g3.note && g3.btns.includes('永久授權'), 'taken away elsewhere: the card offers it again', g3);
    // a phone: ▾ opened with a first-time line up, and a while before pressing: the menu is where it was (it slid down under the finger, onto the box, 2027-01-02)
    if (view.w <= 720) {
      await setBox(''); await on(sidOf('none')); await p.evaluate(() => { document.activeElement && document.activeElement.blur(); tipEnd(); tipAt = 0; localStorage.setItem('sb.tour', '1'); localStorage.setItem('sb.tips', 'on'); localStorage.setItem('sb.tipsSeen', JSON.stringify(TIPS.map((x) => x[0]).filter((x) => x !== 'at'))); });
      await p.waitForSelector('.coach.dock:not([hidden])', { timeout: 6000 }); await p.click('#deniedBar .db-more .more-btn'); await p.waitForTimeout(450);   // (come up whole)
      const at = () => p.evaluate(() => { const m = document.querySelector('.more-menu:not([hidden])'); return m && Math.round(m.getBoundingClientRect().top); }), m0 = await at(); await p.waitForTimeout(1600); const m1 = await at();
      check(m0 !== null && m0 === m1, '▾ menu open with a line up: it stays where it is', [m0, m1]); await p.keyboard.press('Escape'); await p.evaluate(() => { if (moreOpen) document.querySelector('#deniedBar .more-btn').click(); tipEnd(); localStorage.setItem('sb.tips', 'off'); }); await p.waitForTimeout(200);
    }
    // only this project; the page on another conversation meanwhile: there when you come back; 知道了: put away, still kept
    await setBox(''); await on(sidOf('none')); judge = () => new Promise((r) => { go = r; });
    await p.click('#deniedBar .db-more .more-btn'); await p.waitForTimeout(150); await p.click('.more-menu:not([hidden]) button:has-text("只在這個專案")'); await p.waitForTimeout(200);
    await on(SID); go({ ok: true, rule: RULE }); await settle();
    // (what was sent, as Claude writes it into the transcript: the one made up does not)
    fs.appendFileSync(file(sidOf('none')), JSON.stringify({ type: 'user', uuid: id(), sessionId: sidOf('none'), timestamp: new Date().toISOString(), message: { role: 'user', content: said[said.length - 1] } }) + '\n');
    await on(sidOf('none'));
    const k2 = await bar(); check(k2 && /^以後在這個專案都可以/.test(k2.ask) && rules().length === 1 && path.resolve(rules()[0].cwd) === path.resolve(WORK), 'only this project, seen when back', [k2, rules()]);
    const note = await p.evaluate(() => (document.querySelector('#col .card.denied .ra-ok') || {}).textContent); check(/已永久授權（這個專案）/.test(note || ''), 'the card says so', note);
    if (k2) { await p.click('#deniedBar .da-b .btn.primary'); await settle(); }
    check(!(await bar()) && rules().length === 1, '同意: put away, still kept', rules());
    // not answered: its time runs out, agreed to
    await p.mouse.move(5, 5); await p.evaluate(() => { localStorage.removeItem('sb.scopeSeen'); scopeGone.clear(); scopeLeft.set('toolu_none0', 1500); drawDeniedBar(); }); await p.waitForTimeout(300);
    const q1 = await bar(); await p.waitForTimeout(2000); check(q1 && /^同意（[12]）$/.test(q1.btns[1]) && !(await bar()) && rules().length === 1, 'time run out: put away, still kept', [q1, rules()]);
    // taken away and pressed again for the same step: its card again, with all its time; covered by another: 知道了 alone
    await p.evaluate((id) => api('/api/authrules', { remove: id }), rules()[0].id); await settle(); await p.evaluate(() => scopeLeft.set('toolu_none0', 1500));
    judge = async () => ({ ok: true, rule: RULE }); await p.evaluate(() => document.querySelector('#col .card.denied > .btn:not(.primary)').click()); await settle();
    const q2 = await bar(); check(q2 && /^同意（1[0-5]）$/.test(q2.btns[1]) && rules().length === 1, 'pressed again: asked again, from the start', [q2, rules()]);
    // the tour lights this card itself, not as the bar that asks; its time waits while the tour stands over the page
    const tr = await p.evaluate(async () => { const a = tourTarget(['auth-ask']), d = tourTarget(['denied-bar']); tour = {}; await new Promise((r) => setTimeout(r, 300)); const x = scopeLeft.get('toolu_none0'); await new Promise((r) => setTimeout(r, 700)); const y = scopeLeft.get('toolu_none0'); tour = null; return { lit: a[0].className, exact: a[1], bar: d[1], still: x === y && x > 0 }; });
    check(tr.lit === 'db-ask' && tr.exact && !tr.bar && tr.still, 'the tour: lights the card, its time held', tr);
    await p.evaluate(() => { window.__asked = askedScope; askedScope = () => ({ use: 'toolu_y', again: '甲' + RULE_LIMITS }); drawDeniedBar(); });
    const q3 = await bar(); check(q3.ask === '之前就永久授權過了：甲' && q3.btns.length === 1 && /^知道了（\d+）$/.test(q3.btns[0]), 'covered before: 知道了 alone', q3);
    await p.evaluate(() => { askedScope = window.__asked; }); { const A = require(SB + '/lib/authrules'), C = require(SB + '/lib/config'); for (const r of A.list(C.value)) A.remove(C.value, C.setValue, r.id); A.add(C.value, C.setValue, { text: RULE, cwd: WORK, use: 'toolu_none0' }); }
    // one kept covers another step: no second one, this once let through; no 拒絕 (it is not this pressing's)
    for (const x of [SID, sidOf('two'), sidOf('none')]) channels.setDraft(x, '');   // (the next view starts with an empty box)
    out.fake = null; for (const [f, x] of Object.entries(was)) fs.writeFileSync(f, x);
    const c2 = channels.get(sidOf('two')); c2.said = []; c2.unsent = []; c2.proc = null; c2.state = 'off'; if (c2.log) c2.log = [];
    const same = await p.evaluate(async ([sid]) => (await api('/api/authrules', { keep: { sessionId: sid, useId: 'toolu_two0', all: false, once: '' } })).data, [(judge = async (s, o) => { judged.push([s, o]); return { ok: true, same: 0 }; }, sidOf('two'))]);
    check(same.ok && same.again && same.text.startsWith(SCOPE) && rules().length === 1 && judged[judged.length - 1][1].kept.length === 1, 'covered already: not a second one', same);
    const wide = await p.evaluate(async ([sid]) => (await api('/api/authrules', { keep: { sessionId: sid, useId: 'toolu_two0', all: true, once: '' } })).ok, [sidOf('two')]);
    check(judged[judged.length - 1][1].kept.length === 0, 'for every project: one of this project alone does not cover it', wide);
    const lost = await p.evaluate(async ([sid]) => { const r = await api('/api/authrules', { keep: { sessionId: sid, useId: 'toolu_nowhere', all: true, once: 'x' } }); return [r.ok, r.data.error]; }, [sidOf('two')]);
    check(lost[0] === false && /找不到這一步被擋下/.test(lost[1]), 'a step not in the transcript: not judged by less than all of it', lost);
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
