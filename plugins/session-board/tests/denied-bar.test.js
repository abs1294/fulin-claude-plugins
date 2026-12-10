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
const L = [];
let u = 0; const id = () => 'u' + (++u);
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '推上去跑 Mac CI' } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'git push origin HEAD:mac-test/accounts', description: 'Push staged content to mac-test branch' } }] } });
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. If you have other tasks that don\'t depend on this action, continue working on those.' }] } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(3), message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'git add -A', description: 'Stage the evidence' } }] } });
L.push({ type: 'user', uuid: id(), sessionId: SID, timestamp: ts(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'ok' }] } });
L.push({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(5), message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: Array.from({ length: 80 }, (_, i) => '第 ' + (i + 1) + ' 段很長的說明文字，把卡片擠到畫面外。').join('\n\n') }] } });
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), L.map((x) => JSON.stringify(x)).join('\n') + '\n');

const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ef'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
for (const view of [{ w: 1300 }, { w: 400 }, { w: 1300, dark: true }]) test('stopped step: bar, 本次授權, 永久授權 (' + view.w + (view.dark ? ', dark' : '') + ')', async (t) => {
  let b, server, fail = 0; const fails = [];
  const check = (ok, what, got) => { if (!ok) { fail++; fails.push(what + '  →  ' + JSON.stringify(got)); } };
  if (!pw) return t.skip('no playwright');
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 900 }, colorScheme: view.dark ? 'dark' : 'light', serviceWorkers: 'block' });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN + '#' + SID, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#col .card.denied', { timeout: 20000 });
    await p.waitForTimeout(800); await p.evaluate(() => { const sc = document.getElementById('scroll'); sc.scrollTop = sc.scrollHeight; }); await p.waitForTimeout(300);
    const s1 = await p.evaluate(() => {
      const bar = document.getElementById('deniedBar'), card = document.querySelector('#col .card.denied'), sc = document.getElementById('scroll');
      const r = card.getBoundingClientRect(), v = sc.getBoundingClientRect();
      return { barShown: !!bar && !bar.hidden && getComputedStyle(bar).display !== 'none', barText: bar && bar.querySelector('.db-in') && bar.querySelector('.db-in').innerText,
        barButtons: bar ? [...bar.querySelectorAll('button')].map((x) => x.textContent) : [], cardInView: r.bottom > v.top && r.top < v.bottom,
        barBg: bar && getComputedStyle(bar).backgroundColor, btnH: bar ? [...bar.querySelectorAll('button')].map((x) => Math.round(x.getBoundingClientRect().height)) : [], composerBtnH: [...document.querySelectorAll('#foot .btn')].slice(0,1).map((x) => Math.round(x.getBoundingClientRect().height)), radius: bar && getComputedStyle(bar.querySelector('.db-in')).borderRadius, authBg: bar && bar.querySelector('.btn.primary') && getComputedStyle(bar.querySelector('.btn.primary')).backgroundColor };
    });
    check(!s1.cardInView, 'card is out of view at the bottom (the situation reported)', s1.cardInView);
    check(s1.barShown, 'bar shown above the box', s1.barShown);
    check(/這一步被擋下，等你授權/.test(s1.barText || '') && /mac-test/.test(s1.barText || ''), 'bar says what was stopped', s1.barText);
    check(JSON.stringify(s1.barButtons) === JSON.stringify(['查看', '永久授權', '本次授權']), 'bar buttons', s1.barButtons);
    const cardBtns = await p.evaluate(() => [...document.querySelectorAll('#col .card.denied > .btn')].map((x) => x.textContent));
    check(JSON.stringify(cardBtns) === JSON.stringify(['本次授權', '永久授權']), 'card buttons', cardBtns);
    const sends = []; let sendOk = true;
    await p.route('**/api/send', async (route) => { sends.push(JSON.parse(route.request().postData() || '{}')); await route.fulfill({ status: sendOk ? 200 : 400, contentType: 'application/json', body: JSON.stringify(sendOk ? { ok: true } : { ok: false, error: 'no claude here' }) }); });
    const boxVal = () => p.evaluate(() => document.querySelector('#foot .composer textarea').value);
    const setBox = (v) => p.evaluate((v) => { const t = document.querySelector('#foot .composer textarea'); t.value = v; t.dispatchEvent(new Event('input')); }, v);
    const barBtns = () => p.evaluate(() => [...document.querySelectorAll('#deniedBar button')].map((x) => x.textContent));
    // the card back to waiting: its note gone, its buttons back, the bar drawn again
    const fresh = () => p.evaluate(() => { const n = document.querySelector('#col .card.denied .ra-ok'); if (n) n.remove(); for (const x of document.querySelectorAll('#col .card.denied > .btn')) x.hidden = false; drawDeniedBar(); });
    const keepVia = async () => { await p.click('#deniedBar button:has-text("永久授權")'); await p.click('#col .card.denied .remember-auth .btn.primary'); await p.waitForSelector('#col .card.denied .ra-ok', { timeout: 5000 }); await p.waitForTimeout(300); };
    // 本次授權 from the bar: the sentence goes into the box, nothing sent
    await p.click('#deniedBar .btn.primary');
    const b1 = await boxVal();
    check(/我授權你執行剛才被 auto 模式擋下的這一步/.test(b1) && /mac-test/.test(b1) && sends.length === 0, '本次授權: sentence in the box, not sent', b1.slice(0, 60));
    // 永久授權: the form, once; the bar and the card no longer offer it while open
    await setBox('');
    await p.click('#deniedBar button:has-text("永久授權")'); await p.waitForTimeout(100);
    const open = { forms: await p.evaluate(() => document.querySelectorAll('#col .card.denied .remember-auth').length), bar: await barBtns(), card: await p.evaluate(() => [...document.querySelectorAll('#col .card.denied > .btn')].filter((x) => x.textContent === '永久授權' && !x.hidden).length), label: await p.evaluate(() => document.querySelector('#col .card.denied .remember-auth .btn.primary').textContent) };
    check(open.forms === 1 && JSON.stringify(open.bar) === JSON.stringify(['查看', '本次授權']) && open.card === 0 && open.label === '永久授權（這次也放行）', 'form open: one form, 永久授權 offered nowhere else, button says this once too', open);
    await p.click('#col .card.denied .remember-auth button:has-text("取消")'); await p.waitForTimeout(100);
    check(JSON.stringify(await barBtns()) === JSON.stringify(['查看', '永久授權', '本次授權']), 'cancelled: the bar offers 永久授權 again', await barBtns());
    // 永久授權 with words you were typing, a picture waiting and a quote waiting in the box: sent straight to the
    // conversation, the box and all in it left as they were
    await setBox('我打到一半的字');
    await p.evaluate(() => { const st = document.querySelector('#foot .imgstrip'); st.hidden = false; const d = document.createElement('div'); d.className = 'thumb'; st.append(d); });
    await keepVia();
    const d1 = { sends: sends.slice(), box: await boxVal(), pic: await p.evaluate(() => document.querySelectorAll('#foot .imgstrip > *').length), saved: require(SB + '/lib/authrules').list(require(SB + '/lib/config').value).length, note: await p.evaluate(() => document.querySelector('#col .card.denied .ra-ok').textContent), bar: await barBtns() };
    check(d1.sends.length === 1 && d1.sends[0].sessionId === SID && /我授權你執行剛才被 auto 模式擋下的這一步/.test(d1.sends[0].text) && /mac-test/.test(d1.sends[0].text) && !('images' in d1.sends[0]), '永久授權: this once sent to the conversation, alone', d1.sends);
    check(d1.box === '我打到一半的字' && d1.pic === 1, '永久授權: the box, its words and its picture left as they were', { box: d1.box, pic: d1.pic });
    check(d1.saved === 1 && /這一次也已經授權送出/.test(d1.note), '永久授權: rule kept, note says sent', { saved: d1.saved, note: d1.note });
    check(JSON.stringify(d1.bar) === JSON.stringify(['查看', '本次授權']), 'remembered: the bar no longer offers 永久授權', d1.bar);
    await setBox(''); await p.evaluate(() => { const st = document.querySelector('#foot .imgstrip'); st.textContent = ''; st.hidden = true; });
    // the board does not take it: not said to be sent
    await fresh(); sendOk = false;
    await keepVia();
    const d2 = { sends: sends.length, note: await p.evaluate(() => document.querySelector('#col .card.denied .ra-ok').textContent), bar: await p.evaluate(() => !document.getElementById('deniedBar').hidden) };
    check(d2.sends === 2 && !/這一次也已經授權/.test(d2.note) && d2.bar, 'send refused: not said to be sent, still waiting', d2);
    sendOk = true;
    // you answer (the board draws your message after the card): the bar goes, 本次授權 hidden, 永久授權 stays and only remembers
    await fresh();
    await p.evaluate(() => { const m = document.createElement('div'); m.className = 'msg user'; m.textContent = '好'; document.getElementById('col').append(m); }); await p.waitForTimeout(300);
    const s2 = await p.evaluate(() => {
      const card = document.querySelector('#col .card.denied'), vis = (x) => !!x && !x.hidden && getComputedStyle(x).display !== 'none';
      return { bar: !document.getElementById('deniedBar').hidden, auth: vis(card.querySelector(':scope > .btn.primary')), keep: vis([...card.querySelectorAll(':scope > .btn')].find((x) => x.textContent === '永久授權')), hint: [...card.querySelectorAll(':scope > .hint')].some(vis), after: getComputedStyle(card.querySelector('.q'), '::after').content };
    });
    check(!s2.bar && !s2.auth && !s2.hint && s2.keep && /之後你已回覆/.test(s2.after), 'answered: bar gone, 本次授權 hidden, 永久授權 there', s2);
    await p.click('#col .card.denied > .btn:has-text("永久授權")');
    const lab2 = await p.evaluate(() => document.querySelector('#col .card.denied .remember-auth .btn.primary').textContent);
    check(lab2 === '記住', 'answered: the form only remembers', lab2);
    await p.click('#col .card.denied .remember-auth .btn.primary');
    await p.waitForSelector('#col .card.denied .ra-ok', { timeout: 5000 }); await p.waitForTimeout(300);
    check(sends.length === 2, 'answered: nothing sent', sends.length);
    check(!errs.length, 'no page errors', errs);
    await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
