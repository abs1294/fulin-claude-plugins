'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/home-attach.test.js
// The first page's box takes pictures and files (asked 2026-12-17, from a phone: 「為什麼沒有左邊的+號 我怎麼加檔案」): ＋ at the
// left opens 上傳圖片 / 上傳檔案; each is a card with its mark in the words, sent with the first message; carried along to a
// conversation picked instead. Run in a real browser - headless, no window - with the real board; nothing is started.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-homeattach-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const SID = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: SB, title: 'open one', createdAt: Date.now() - 60000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
for (const view of [{ w: 1300 }, { w: 390, touch: true }, { w: 320, touch: true }]) test('the first page takes pictures and files (' + view.w + ')', async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server;
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return t.skip('no Chromium / Chrome / Edge here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await new Promise((r) => { const x = require('net').createServer(); x.listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)); }); });
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const sends = [], held = []; let sendOk = true, upload = null;
    await p.route('**/api/send', async (r) => { sends.push(JSON.parse(r.request().postData() || '{}')); await r.fulfill({ status: sendOk ? 200 : 409, contentType: 'application/json', body: JSON.stringify(sendOk ? { ok: true } : { ok: false, error: 'no claude here' }) }); });
    await p.route('**/api/held', async (r) => { held.push(JSON.parse(r.request().postData() || '{}').sessionId); await r.continue(); });
    await p.route('**/api/upload', async (r) => { if (upload) await upload; await r.continue(); });
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('#homeAsk', { timeout: 20000 }); await p.waitForTimeout(800);
    await p.evaluate((d) => { homeCwd = d; drawHome(); }, SB);   // (a folder picked: one under the temporary folder is never offered, and this repo may be there)
    const box = () => p.evaluate(() => ({ text: document.getElementById('homeAsk').value, cards: [...document.querySelectorAll('#homeStrip .thumb')].map((x) => x.querySelector('.tag') ? x.querySelector('.tag').textContent : x.textContent), go: !document.querySelector('.home-start').disabled }));
    const home = async () => { await p.evaluate(() => drawHome()); await p.locator('#homeAsk').waitFor(); };
    const pick = async (what, files) => { await p.click('.home-row .imgbtn'); const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.home-wrap .addmenu button:has-text("' + what + '")')]); await fc.setFiles(files); };
    const pic = { name: 'shot.png', mimeType: 'image/png', buffer: PNG }, doc = (n, s) => ({ name: n, mimeType: 'application/pdf', buffer: Buffer.from(s + view.w) });
    const cards = (n) => p.waitForFunction((n) => document.querySelectorAll('#homeStrip .thumb .tag').length === n && !document.querySelector('#homeStrip .up-now'), n, { timeout: 8000 });

    // the row: ＋ first, everything inside the box, the same height, nothing over another
    const row = await p.evaluate(() => { const r = (e) => { const x = e.getBoundingClientRect(); return { l: x.left, r: x.right, h: Math.round(x.height), w: Math.round(x.width), mid: Math.round(x.top + x.height / 2) }; }; return { plus: r(document.querySelector('.home-row .imgbtn')), chip: r(document.querySelector('.home-folder')), go: r(document.querySelector('.home-start')), box: r(document.querySelector('.home-ask')), bg: getComputedStyle(document.querySelector('.home-row .imgbtn')).backgroundColor, boxBg: getComputedStyle(document.querySelector('.home-ask')).backgroundColor }; });
    assert.ok(row.plus.l >= row.box.l && row.plus.r <= row.chip.l && row.chip.r <= row.go.l && row.go.r <= row.box.r, '＋, 要交給誰, send, in that order inside the box: ' + JSON.stringify(row));
    assert.ok(row.plus.h === row.plus.w && row.plus.h === row.go.h && Math.abs(row.plus.mid - row.go.mid) <= 1, 'round, as big as send, on its line: ' + JSON.stringify(row));
    assert.ok(row.chip.w >= 100, '要交給誰 still has room: ' + row.chip.w);
    if (view.touch) assert.ok(row.plus.h >= 44, 'big enough for a finger');
    assert.notStrictEqual(row.bg, row.boxBg, 'a button with a colour of its own');
    // its menu: in sight, the two things, closed by Esc
    await p.click('.home-row .imgbtn');
    const menu = await p.evaluate(() => { const m = document.querySelector('.home-wrap .addmenu'), r = m.getBoundingClientRect(); return { on: !m.hidden, t: [...m.querySelectorAll('.am-t')].map((x) => x.textContent), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0, top: document.elementFromPoint(r.left + 40, r.top + 20).closest('.addmenu') === m }; });
    assert.deepStrictEqual(menu, { on: true, t: ['上傳圖片', '上傳檔案'], inside: true, top: true });
    await p.keyboard.press('Escape'); assert.strictEqual(await p.evaluate(() => document.querySelector('.home-wrap .addmenu').hidden), true);

    // a picture and a file, words around them; send waits for the upload
    assert.strictEqual((await box()).go, false);
    await p.fill('#homeAsk', '看這張');
    await pick('上傳圖片', [pic]); await cards(1);
    let free; upload = new Promise((r) => { free = r; });
    await pick('上傳檔案', [doc('規格.pdf', 'spec')]);
    await p.waitForSelector('#homeStrip .up-now'); assert.strictEqual((await box()).go, false, 'not sent before the file is up');
    await p.evaluate(() => document.getElementById('homeAsk').focus()); await p.keyboard.press('Enter'); await p.waitForTimeout(150); assert.strictEqual(sends.length, 0, 'nor by Enter');
    free(); upload = null; await cards(2);
    assert.deepStrictEqual(await box(), { text: '看這張［圖1］［檔1］', cards: ['圖1', '檔1'], go: true });
    // × takes the card and its mark; the mark deleted takes the card
    await p.click('#homeStrip .thumb.file button'); assert.deepStrictEqual(await box(), { text: '看這張［圖1］', cards: ['圖1'], go: true });
    await pick('上傳檔案', [doc('規格.pdf', 'spec')]); await cards(2);
    const t1 = (await box()).text; await p.fill('#homeAsk', t1.replace('［圖1］', '')); assert.strictEqual((await box()).cards.length, 1, 'its mark deleted: the picture goes');
    await p.fill('#homeAsk', t1); assert.strictEqual((await box()).cards.length, 2, 'the mark back: it comes back');
    // drawn again, and left and come back to: all still there
    await home(); assert.deepStrictEqual((await box()).cards.length, 2); assert.strictEqual((await box()).text, t1);
    assert.strictEqual(await p.evaluate(() => { const t = document.getElementById('homeAsk'); t.focus(); t.setSelectionRange(2, 2); t.dispatchEvent(new Event('select')); drawHome(); return document.getElementById('homeAsk').selectionStart; }), 2, 'drawn again: the cursor where it was');
    await p.evaluate(() => { const t = document.getElementById('homeAsk'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.dispatchEvent(new Event('select')); });
    assert.ok(await p.evaluate(() => heldAnywhere()) === 2, 'counted before the page reloads by itself');

    // the mic speaking into the box: nothing new is added; a file that was still going up lands after the words heard, and stays
    let up; upload = new Promise((r) => { up = r; }); const before = (await box()).cards.length;
    await pick('上傳檔案', [doc('late.pdf', 'late')]); await p.waitForSelector('#homeStrip .up-now');
    const spoke = await p.evaluate(() => { const t = document.getElementById('homeAsk'); t.focus(); t.setSelectionRange(3, 3); Object.assign(voice, { sid: '', state: 'listening', target: t }, voiceAt(t)); voicePut(voiceJoin(voice.base, '聽到的'), false); homeAdd([new File(['x'], 'no.pdf')]); document.querySelector('#homeStrip .thumb button').click(); return t.value; });
    assert.ok(spoke.startsWith('看這張聽到的'), spoke); up(); upload = null; await cards(before + 1);
    await p.click('.home-start'); await p.evaluate((sid) => homeGoOn(sid), SID); assert.ok(sends.length === 0 && await p.$('#homeAsk'), 'not sent, not carried off, while it listens');
    const heard = await p.evaluate(() => { voicePut(voiceJoin(voice.base, '聽到的字'), true); Object.assign(voice, { state: '', target: null, base: '', heard: '', tail: '' }); return document.getElementById('homeAsk').value; });
    const late = (await box()).cards.filter((x) => x.startsWith('檔')).pop(); assert.ok(heard.startsWith('看這張聽到的字') && heard.includes('［' + late + '］'), heard);
    assert.strictEqual((await box()).cards.length, before + 1, 'its card stays, and the one picked while it listened was not taken');
    await p.evaluate((l) => { const t = document.getElementById('homeAsk'); t.value = t.value.replace('聽到的字', '').replace('［' + l + '］', ''); t.dispatchEvent(new Event('input')); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }, late);
    assert.strictEqual((await box()).cards.length, before);
    // Codex picked with a picture in it: no longer refused - lib/chat.js stages it (2026-12-18, covered in codex.test.js)
    // × on a card before the cursor: the cursor stays by the same word
    assert.deepStrictEqual(await p.evaluate(() => { const keep = [homeDraft, homeAt]; homeAt = [homeDraft.length, homeDraft.length]; const t = document.getElementById('homeAsk'); t.blur(); document.querySelector('#homeStrip .thumb button').click(); const r = homeCaret()[0] === homeDraft.length && homeDraft.length < keep[0].length; t.value = keep[0]; t.dispatchEvent(new Event('input')); return [r, homeDraft === keep[0]]; }), [true, true]);
    // a tap in the words moves where the next mark goes
    await p.evaluate(() => { const t = document.getElementById('homeAsk'); t.focus(); t.setSelectionRange(1, 1); }); await p.waitForTimeout(100);
    assert.deepStrictEqual(await p.evaluate(() => homeCaret()), [1, 1]);
    await p.evaluate(() => { const t = document.getElementById('homeAsk'); t.setSelectionRange(t.value.length, t.value.length); });
    assert.ok(await p.evaluate(() => { document.documentElement.dataset.glass = '1'; const b = document.querySelector('.home-ask'), was = getComputedStyle(b).boxShadow; b.classList.add('drop'); const r = getComputedStyle(b).boxShadow !== was; b.classList.remove('drop'); return r; }), 'a file held over it: the box says so, on glass too');

    // a picture dropped, one pasted
    await p.evaluate((b64) => { const f = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'd.png', { type: 'image/png' }), dt = new DataTransfer(); dt.items.add(f); document.querySelector('#homeAsk').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }, PNG.toString('base64')); await cards(3);
    await p.evaluate((b64) => { const f = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'p.png', { type: 'image/png' }), dt = new DataTransfer(); dt.items.add(f); document.querySelector('#homeAsk').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PNG.toString('base64')); await cards(4);

    // refused: the words, pictures and file are in the new conversation's box, not lost
    sendOk = false; await p.click('.home-start'); await p.waitForSelector('#foot .composer textarea'); await p.waitForFunction(() => document.querySelectorAll('#foot .imgstrip .thumb .tag').length === 4, null, { timeout: 8000 });
    const first = sends[0], words = (await p.evaluate(() => document.querySelector('#foot .composer textarea').value));
    assert.strictEqual(sends.length, 1); assert.deepStrictEqual(first.images.map((x) => x.tag).sort(), [1, 2, 3]); assert.ok(first.images.every((x) => x.mime === 'image/png' && x.data));
    const line = /\n\n［檔\d］ (.+)$/.exec(first.text); assert.ok(line && fs.existsSync(line[1]) && fs.readFileSync(line[1], 'utf8') === 'spec' + view.w, 'the file is on the board\'s computer, its path at the end: ' + first.text);
    assert.match(words, /^看這張/); assert.ok(!words.includes('uploads'), 'the box has the words, not the path line');
    // sent: the first page's box is empty, no card left
    await home(); assert.deepStrictEqual(await box(), { text: '', cards: [], go: false });
    sendOk = true; await pick('上傳圖片', [pic]); await cards(1); assert.strictEqual((await box()).go, true, 'a picture alone can go');
    await p.click('.home-start'); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    assert.strictEqual(sends.length, 2); assert.strictEqual(sends[1].images.length, 1); assert.strictEqual(await p.evaluate(() => document.querySelectorAll('#foot .imgstrip .thumb .tag').length), 0);

    // an open conversation picked instead: they go along, numbered after what is already waiting there
    await p.evaluate((sid) => openChat(sid), SID); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), (async () => { await p.click('#foot .imgbtn'); await p.click('#foot .addmenu button:has-text("上傳圖片")'); })()]); await fc.setFiles([pic]);
    await p.waitForFunction(() => document.querySelectorAll('#foot .imgstrip .thumb .tag').length === 1);
    await home(); await pick('上傳圖片', [pic]); await cards(1); await pick('上傳檔案', [doc('b.pdf', 'other')]); await cards(2);
    await p.evaluate((sid) => homeGoOn(sid), SID); await p.waitForFunction(() => document.querySelectorAll('#foot .imgstrip .thumb .tag').length === 3, null, { timeout: 8000 });
    const went = await p.evaluate(() => ({ t: document.querySelector('#foot .composer textarea').value, c: [...document.querySelectorAll('#foot .imgstrip .tag')].map((x) => x.textContent) }));
    // (its own ［圖1］ left the words when the conversation was left, the card stays: as before this)
    assert.deepStrictEqual(went, { t: '［圖2］［檔1］', c: ['圖1', '圖2', '檔1'] });
    await home(); assert.deepStrictEqual(await box(), { text: '', cards: [], go: false });
    // a file waiting there already, brought along again: one card, its mark the one it has
    await p.evaluate((sid) => { heldList(pendingFiles, '@home').push(Object.assign({}, pendingFiles.get(sid)[0], { tag: 5 })); homeDraft = '再看［檔5］'; drawHome(); homeGoOn(sid); }, SID); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    assert.deepStrictEqual(await p.evaluate((sid) => [pendingFiles.get(sid).length, document.querySelector('#foot .composer textarea').value.split('\n').pop()], SID), [1, '再看［檔1］']);
    await home();
    // more than 8 in all: what does not fit stays on the first page
    await p.evaluate(() => { for (let i = 1; i < 9; i++) { heldList(pendingImgs, '@home').push(Object.assign({}, pendingImgs.get('11111111-2222-3333-4444-555555555555')[0], { tag: i })); homeDraft += markOf('img', i); } drawHome(); }); assert.strictEqual((await box()).cards.length, 8);
    await p.evaluate((sid) => homeGoOn(sid), SID); await p.waitForFunction(() => document.querySelectorAll('#foot .imgstrip .thumb .tag').length === 9, null, { timeout: 8000 });
    await home(); assert.deepStrictEqual(await box(), { text: '［圖1］［圖2］', cards: ['圖1', '圖2'], go: true });
    // brought into a conversation whose mic is still on: the words and the file stay when the mic writes on, and when it ends
    await p.evaluate((sid) => openChat(sid), SID); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    await p.evaluate((sid) => { const t = document.querySelector('#foot .composer textarea'); t.value = '原本'; t.dispatchEvent(new Event('input')); t.focus(); t.setSelectionRange(2, 2); Object.assign(voice, { sid, state: 'listening', target: null }, voiceAt(t)); voicePut(voiceJoin(voice.base, '說到'), false); }, SID);
    await home(); await p.evaluate((sid) => { homeTake(); heldList(pendingFiles, '@home').push({ tag: 1, name: 'n.pdf', path: 'C:/n.pdf' }); homeDraft = '帶過去［檔1］'; drawHome(); homeGoOn(sid); }, SID); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    const on = await p.evaluate((sid) => { voicePut(voiceJoin(voice.base, '說到一半'), false); voicePut(voiceJoin(voice.base, '說完了'), true); Object.assign(voice, { state: '', sid: '', base: '', heard: '', tail: '' }); drawFoot(); const f = pendingFiles.get(sid).find((x) => x.path === 'C:/n.pdf'); return [document.querySelector('#foot .composer textarea').value, !!f && markOf('file', f.tag)]; }, SID);
    assert.strictEqual(on[0], '原本說完了\n帶過去' + on[1]);
    // an open conversation, the mic speaking into it: the same, a file still going up stays
    await p.evaluate((sid) => openChat(sid), SID); await p.waitForSelector('#foot .composer textarea'); await p.waitForTimeout(300);
    const chat = await p.evaluate((sid) => { const t = document.querySelector('#foot .composer textarea'); t.value = '前後'; t.dispatchEvent(new Event('input')); t.focus(); t.setSelectionRange(1, 1); Object.assign(voice, { sid, state: 'listening', target: null }, voiceAt(t)); voicePut(voiceJoin(voice.base, '說'), false); const put = voiceMark(t, '［檔7］') && voiceMark(t, '［檔8］'); voicePut(voiceJoin(voice.base, '說完'), true); Object.assign(voice, { state: '', sid: '', base: '', heard: '', tail: '' }); return [put, t.value]; }, SID);
    assert.deepStrictEqual(chat, [true, '前說完［檔7］［檔8］後']);
    await p.evaluate(() => syncHeld()); await p.waitForTimeout(200); assert.ok(!held.includes('@home'), 'the board is not told of the first page as if it were a conversation');
    // 已改選 Claude, said after a mouse press on send, survives the poll's redraw
    // (review 2026-12-21: the pick changing codex -> Claude changed the home
    // shape, the poll redrew ~0.3s later and washed the explanation away;
    // Enter kept it only because the caret held the redraw off)
    await home();
    await p.route('**/api/new', async (r) => { await r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'provider-not-installed', provider: 'codex', fallback: 'claude', installHint: '這台電腦還沒裝 Codex', error: '這台電腦還沒裝 Codex' }) }); });
    await p.evaluate((d) => { features.queue = [{ provider: 'claude', display: 'Claude · 預設帳號', enabled: true, current: false, runs: true, usable: true, status: '已登入', installed: true, signedIn: true, usedUp: false }, { provider: 'codex', display: 'Codex · Plus', enabled: true, current: true, runs: false, usable: false, status: '未安裝', installed: false, signedIn: false, usedUp: false }]; features.defaultProvider = 'codex'; homeProvider = 'codex'; homeCwd = d; homeDraft = ''; drawHome(); }, SB);
    await p.fill('#homeAsk', '做一件事');
    await p.click('.home-start');   // the mouse: focus leaves the box, nothing holds the redraw off
    await p.waitForFunction(() => document.querySelector('.home-pane .bad').textContent.includes('改選 Claude'), null, { timeout: 8000 });
    await p.evaluate(async () => { if (document.activeElement) document.activeElement.blur(); await poll(); });   // the poll that used to wash it away
    assert.match(await p.evaluate(() => document.querySelector('.home-pane .bad').textContent), /改選 Claude/, 'the explanation is still there after the redraw');
    await p.unroute('**/api/new');
    await p.evaluate(() => { homeProvider = null; homeClaudeFallback = false; homeBad = ''; homeDraft = ''; drawHome(); });
    // coming back to the first page does not pile up its old boxes (review
    // 2026-12-21: a detached #homeAsk kept per round): 15 rounds away and
    // back, then gone for good - at most the one still referenced, never 15
    await p.evaluate(() => { window.__homeRefs = []; });
    for (let i = 0; i < 15; i++) {
      await p.evaluate(() => { window.__homeRefs.push(new WeakRef(document.getElementById('homeAsk'))); drawOffice(); });
      await p.evaluate(() => drawHome()); await p.locator('#homeAsk').waitFor();
    }
    await p.evaluate(async () => { drawOffice(); await poll(); });
    let gcDone = false;
    try { const cdp = await ctx.newCDPSession(p); await cdp.send('HeapProfiler.enable'); await cdp.send('HeapProfiler.collectGarbage'); await p.waitForTimeout(150); await cdp.send('HeapProfiler.collectGarbage'); gcDone = true; } catch (e) {}
    if (gcDone) assert.ok(await p.evaluate(() => window.__homeRefs.filter((r) => r.deref()).length) <= 1, 'old home boxes are let go, not kept a round at a time');
    await home();
    assert.deepStrictEqual(errs, [], 'no page errors');
    await p.evaluate((sid) => { for (const k of [sid, '@home']) { pendingImgs.delete(k); pendingFiles.delete(k); } }, SID);
    await p.evaluate((sid) => { openChat(sid); const t = document.querySelector('#foot .composer textarea'); t.value = ''; t.dispatchEvent(new Event('input')); clearTimeout(draftTimers.get(sid)); return saveDraft(sid, ''); }, SID);   // (no draft left for the next width)
  } finally { await b.close(); if (server) await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
});
