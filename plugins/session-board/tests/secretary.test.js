'use strict';
const { tmpDir, inTmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// 小秘書 called by name on the board's page (asked 2026-12-30): in real browsers, headless. The microphone is a tone the test
// turns up and down (no real one is opened), the ears and the mind on the board's side are stand-ins, so is the voice.
const SB = require('path').join(__dirname, '..');
const fs = require('fs'), path = require('path');
const HOME = tmpDir('session-board-secretary-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
const WORK = path.join(HOME, 'work'); fs.mkdirSync(WORK);
const SID = '11111111-2222-3333-4444-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: WORK, title: 'voice test', createdAt: Date.now() - 60000 }]));
const t0 = Date.now() - 50000, ts = (n) => new Date(t0 + n * 1000).toISOString();
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), [
  { type: 'user', uuid: 'u1', sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '幫我看一下' } },
  { type: 'assistant', uuid: 'u2', sessionId: SID, timestamp: ts(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '好，我看一下。' }] } },
].map((x) => JSON.stringify(x)).join('\n') + '\n');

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
const ear = { at: null, text: '', heard: [], state: 'ready', stopped: 0 }, mind = { said: [], asks: [], news: [], opened: [], answers: {} };
const nameEar = { status: () => ({ state: ear.state, error: '' }), touch() {}, stop() { ear.stopped++; }, check: async () => { ear.heard.push('name'); return { ok: true, at: ear.at }; }, install: async () => { ear.state = 'ready'; return { ok: true }; } };
const askEar = { probe: async () => ({ ok: true }), warm: async () => {}, stop() {}, transcribe: async (w) => { ear.heard.push('words'); const t = w.length < 63000 && ear.cut ? ear.cut : ear.text; return { ok: true, text: t }; } };
const voiceSec = { talk: async (t, ask) => { mind.said.push(t); mind.asks.push(ask); return mind.answers[t] || { reply: '回答：' + t, speak: '回答。', ask: 0 }; }, news: (read) => { mind.news = mind.news.filter((x) => x.id !== read); return mind.news; }, open: (id) => { mind.opened.push(id); return mind.news.find((y) => y.id === id) || null; } };
const SIZES = [['computer', { viewport: { width: 1300, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]];
for (const kind of ['chromium', 'webkit']) for (const [size, view] of SIZES) test('小秘書: ' + kind + ', ' + size, async (t) => {
  if (!pw) return t.skip('no playwright');
  let b, server; const fails = [], check = (ok, what, got) => { if (!ok) fails.push(what + '  →  ' + JSON.stringify(got)); };
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, kind === 'chromium' ? { args: ['--mute-audio'] } : {}, o))); break; } catch (e) {} }
  if (!b) return t.skip('no ' + kind + ' here');
  try {
    const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
    const port = await require('./_tmp').freePort();
    server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, nameEar, askEar, voiceSec, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    const ctx = await b.newContext(Object.assign({ serviceWorkers: 'block' }, view)); ctx.setDefaultTimeout(10000);
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {}
      const md = navigator.mediaDevices || {}; window.__stops = 0;
      md.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), g = ac.createGain(), d = ac.createMediaStreamDestination(); g.gain.value = 0; o.connect(g).connect(d); o.start(); ac.resume(); window.__mic = g; const tr = d.stream.getAudioTracks()[0], st = tr.stop.bind(tr); tr.stop = () => { window.__stops++; st(); }; return d.stream; };
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: md });
      window.__talk = (ms) => { __mic.gain.value = 0.4; return new Promise((r) => setTimeout(() => { __mic.gain.value = 0; r(); }, ms)); };
      window.__spoken = []; window.__cut = 0; window.__hold = false;
      const sy = { getVoices: () => [{ name: 'Test', lang: 'zh-TW', voiceURI: 'x', localService: true }], speak(u) { if (!String(u.text).trim()) return; __spoken.push(u.text); if (!__hold) setTimeout(() => u.onend && u.onend(), 60); }, cancel() { __cut++; } };
      Object.defineProperty(window, 'speechSynthesis', { value: sy, configurable: true }); window.SpeechSynthesisUtterance = function (x) { this.text = x; };
    });
    const p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const sends = []; p.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(send|new)\b/.test(r.url())) sends.push(r.url()); });
    const st = () => p.evaluate(() => sec.st), till = async (f, what) => { for (let i = 0; i < 100; i++) { if (await f()) return true; await p.waitForTimeout(80); } check(false, what, { st: await st(), panel: await panel(), heard: ear.heard, said: mind.said }); return false; };
    const panel = () => p.evaluate(() => { const x = document.querySelector('.sec-panel'); return x && [...x.querySelectorAll('.sec-st, .sec-heard, .sec-reply')].map((y) => (y.hidden ? '' : y.textContent)); });
    const talk = async (at, text, ms = 700) => { ear.at = at; ear.text = text; await p.evaluate((n) => __talk(n), ms); };
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' }); await p.waitForSelector('#homeAsk'); await p.waitForTimeout(600);
    Object.assign(ear, { at: null, text: '', heard: [], state: 'ready' }); mind.said = []; mind.asks = []; mind.news = []; mind.opened = [];
    // (Playwright's WebKit has no sound on Windows: it says it cannot, and the panel is looked at as drawn)
    if (await p.evaluate(() => !window.AudioContext)) {
      await p.evaluate(() => secStart(true)); check((await st()) === 'off' && /不能用小秘書/.test(await p.evaluate(() => document.querySelector('#said').textContent)), 'no sound here: said so', await st());
      const o = await p.evaluate(() => { sec.st = 'speak'; sec.heard = '現在有什麼在跑'; sec.reply = '有三個對話在跑。\n'.repeat(60); secDraw(); const r = document.querySelector('.sec-panel').getBoundingClientRect(), b = [...document.querySelectorAll('.sec-panel button')].map((x) => x.getBoundingClientRect()); return { in: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, btn: b.every((x) => x.left >= r.left && x.right <= r.right && x.top < innerHeight) }; });
      check(o.in && o.btn, 'a long answer stays within the page, its buttons too', o); check(!errs.length, 'no page errors', errs); await ctx.close(); assert.deepStrictEqual(fails, []); return;
    }
    // its button: on, and it listens at once; what is said is asked, and answered aloud
    if (await p.locator('#secBtn').isVisible()) await p.click('#secBtn'); else await p.evaluate(() => { secStart(true); });
    await till(async () => (await st()) === 'listen', 'pressed: it listens'); const box = await p.evaluate(() => { const r = document.querySelector('.sec-panel').getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.top >= 0]; }); check(box.every(Boolean), 'the panel is within the page', box);
    await talk(null, '現在有什麼在跑'); await till(async () => mind.said.length === 1, 'asked'); await till(async () => (await st()) === 'listen', 'answered, it listens again without its name');
    check((await p.evaluate(() => __spoken)).join() === '回答。', 'read aloud once', await p.evaluate(() => __spoken)); { const x = await panel(); check(x[1] === '你：現在有什麼在跑' && x[2] === '回答：現在有什麼在跑', 'on the screen', x); }
    // a yes it waits for, without the name
    mind.answers['停掉週報'] = { reply: '要我這樣做嗎？', speak: '要我這樣做嗎？', ask: 31 }; await talk(null, '停掉週報'); await till(async () => (await panel() || [])[0] === '說「好」或「不要」', 'it waits for a yes'); await talk(null, '好。', 400); await till(async () => mind.said[2] === '好。', 'the yes is given'); check(mind.asks.join() === '0,0,31', 'with the number of what it answers', mind.asks);
    await till(async () => (await st()) === 'listen', 'after the yes');
    // that is all: it rests; talk in the room is looked at for the name only, and neither written out nor asked
    await talk(null, '沒事了'); await till(async () => (await st()) === 'wait' && !(await panel()), 'it rests'); check(mind.said.length === 3, 'not asked', mind.said);
    ear.heard = []; await talk(null, '中午吃什麼'); await till(async () => ear.heard.length === 1, 'looked at'); await p.waitForTimeout(300); check(ear.heard.join() === 'name' && (await st()) === 'wait' && !(await panel()), 'the room is not written out', ear.heard);
    // called: its name alone; then its name and the question in one breath, on another screen of the board
    await talk(1.2, ''); await till(async () => (await st()) === 'listen', 'its name wakes it');
    // put away, a question of its is no longer open; talk begun before it was turned to is looked at for its name only
    await talk(null, '停掉週報'); await till(async () => (await panel() || [])[0] === '說「好」或「不要」', 'it asks again'); await p.click('.sec-rest'); ear.heard = []; await p.evaluate(() => { __mic.gain.value = 0.4; }); await p.waitForTimeout(700); await p.evaluate(() => { secWake(); __mic.gain.value = 0; }); ear.at = null; ear.text = '隔壁的閒聊'; await p.waitForTimeout(1700); check(!ear.heard.includes('words') && mind.said.length === 4, 'the room before the press is not taken for yours', [ear.heard, mind.said]);
    await talk(null, '好', 400); await till(async () => mind.said.length === 5, 'a yes later'); check(mind.asks[4] === 0, 'a yes after it was put away is to nothing', mind.asks); await till(async () => (await st()) === 'listen', 'answered'); await p.click('.sec-rest'); mind.said.length = 3; mind.asks.length = 3; await p.evaluate((sid) => { location.hash = sid; }, SID); await p.waitForSelector('#foot textarea');
    await p.evaluate(() => { __hold = true; __spoken.length = 0; }); await talk(0.3, '嘿，小秘書，誰在等我？', 1900); await till(async () => mind.said[3] === '誰在等我？', 'name and question in one breath'); await till(async () => (await st()) === 'speak', 'it reads');
    { const r = await p.evaluate(async () => { const tone = new Float32Array(32000).map((_, i) => Math.sin(i / 6) * 0.3); return (await api('/api/secretary/hear', { audio: secWav([tone], 16000) })).data; }); check(r.called, 'called', r); ear.text = '隔壁的閒聊誰在等我？'; ear.cut = '書……-1 是什麼？'; const q = await p.evaluate(async () => { const tone = new Float32Array(32000).map((_, i) => Math.sin(i / 6) * 0.3); return (await api('/api/secretary/hear', { audio: secWav([tone], 16000) })).data; }); check(q.called && q.text === '-1 是什麼？', 'its name left out of what was written: the question is kept, the room before it is not', q); ear.cut = ''; }
    // while it reads: a voice in the room (its own) is not taken for yours; its name stops it
    await talk(null, '好'); await p.waitForTimeout(900); check(mind.said.length === 4 && (await st()) === 'speak', 'its own voice is not an answer', [mind.said, await st()]);
    await talk(0.7, ''); await till(async () => (await st()) === 'listen', 'its name stops the reading'); await p.evaluate(() => { __hold = false; }); await p.click('.sec-rest');
    // pressed while it hears you: what you are saying goes on. Pressed while the room talks: that sentence is not for it, a short stop in it neither
    await p.evaluate(() => secWake()); mind.said = []; ear.at = null; ear.text = '講到一半又按'; await p.waitForTimeout(400); await p.evaluate(() => { __mic.gain.value = 0.4; }); await p.waitForTimeout(500); await p.evaluate(() => secWake()); await p.waitForTimeout(300); await p.evaluate(() => { __mic.gain.value = 0; }); await till(async () => mind.said.length === 1, 'pressed again: still heard'); await till(async () => (await st()) === 'listen', 'answered'); await p.click('.sec-rest');
    ear.text = '房間裡的'; await p.evaluate(() => { window.__chime = []; const was = secChime; secChime = () => { __chime.push(sec.st + sec.skipping); was(); }; __mic.gain.value = 0.4; }); await p.waitForTimeout(500); await p.evaluate(() => secWake()); await p.waitForTimeout(400); check((await panel())[0] === '等這句講完…' && !(await p.evaluate(() => __chime.length)), 'it says it waits, no chime yet', await panel()); await p.evaluate(() => { __mic.gain.value = 0; }); await p.waitForTimeout(300); await p.evaluate(() => { __mic.gain.value = 0.4; }); await p.waitForTimeout(500); await p.evaluate(() => { __mic.gain.value = 0; }); await p.waitForTimeout(1900); check(mind.said.length === 1 && (await panel())[0] === '我在，請說' && (await p.evaluate(() => __chime.join())) === 'listenfalse' && !(await p.evaluate(() => sec.talking)), 'the room is not asked, and it listens then', [mind.said, await panel()]);
    // a sentence over for a while before the press is no reason to wait; broken in on while it reads: what you say right after is yours
    await p.click('.sec-rest'); ear.text = '接著說的'; await p.evaluate(() => __talk(500)); await p.waitForTimeout(450); await p.evaluate(() => secWake()); await p.waitForTimeout(250); await talk(null, '接著說的'); await till(async () => mind.said.length === 2, 'the next sentence is heard'); await till(async () => (await st()) === 'listen', 'answered');
    await p.evaluate(() => { __hold = true; sec.reply = '很長的回答'; secSpeak('很長的回答'); __mic.gain.value = 0.4; }); await p.waitForTimeout(500); await p.evaluate(() => { window.__chime = []; __mic.gain.value = 0; __hold = false; secWake(); }); check((await panel())[0] !== '我在，請說' && !(await p.evaluate(() => __chime.length)), 'not said to listen before it does', await panel()); await till(async () => (await panel())[0] === '我在，請說', 'then it is'); check(await p.evaluate(() => sec.from > sec.n - 2), 'from the end of its chime on', 0); check((await p.evaluate(() => __chime.join())) === 'listenfalse', 'the chime with it', 0); await talk(null, '打斷之後', 300); await till(async () => mind.said.length === 3, 'after breaking in: heard'); await till(async () => (await st()) === 'listen', 'answered');
    // called by its name alone, then pressed again: one chime each, and it does not hear them as you
    await p.click('.sec-rest'); await p.evaluate(() => { __chime = []; window.__own = null; const was = secChime; secChime = () => { was(); setTimeout(() => { __own = sec.from > sec.n - 3; }, 60); }; }); await talk(0.7, ''); await till(() => p.evaluate(() => __chime.length === 1), 'its name alone: a chime'); await till(() => p.evaluate(() => __own !== null), 'looked'); check(await p.evaluate(() => __own), 'you from the end of that chime on', 0); await p.waitForTimeout(400); await p.evaluate(() => secWake()); await till(() => p.evaluate(() => __chime.length === 2), 'pressed again: a chime');
    // you began before the chime: none, and what you say is all there. A block of sound just begun: it waits to see
    await p.waitForTimeout(500); const wait = await p.evaluate(() => { secWake(); sec.node.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.4) } }); return [__chime.length, sec.cue]; }); check(wait[0] === 2 && wait[1] === true, 'no chime over a sound just begun', wait); await till(() => p.evaluate(() => __chime.length === 3), 'it was nothing: the chime');
    await p.waitForTimeout(500); const had = mind.said.length; await p.evaluate(() => { __hold = true; sec.reply = '很長的回答'; secSpeak('很長的回答'); }); await p.waitForTimeout(300); ear.at = null; ear.text = '馬上就說'; await p.evaluate(async () => { __chime = []; __hold = false; secWake(); await new Promise((r) => setTimeout(r, 180)); await __talk(800); }); await till(async () => mind.said.length === had + 1, 'said right after breaking in: heard'); check(!(await p.evaluate(() => __chime.length)), 'and no chime over it', 0); await till(async () => (await st()) === 'listen', 'answered');
    // broken in on while the mic still holds its own voice as a sentence: the chime does not wait for that to be over; and a short word said whole in that moment is heard
    const read = () => p.evaluate(() => { __chime = []; __hold = true; sec.reply = '很長的回答'; secSpeak('很長的回答'); });
    await p.waitForTimeout(500); await read(); await p.evaluate(async () => { const was = secChime; secChime = () => { window.__late = sec.n - sec.from; was(); }; await __talk(600); await new Promise((r) => setTimeout(r, 150)); __hold = false; secWake(); }); await till(() => p.evaluate(() => __chime.length === 1), 'broken in on after its own voice: the chime'); check((await p.evaluate(() => __late)) <= 6, 'at once', await p.evaluate(() => __late));
    await p.waitForTimeout(500); await read(); ear.text = '好'; const n0 = mind.said.length; await p.evaluate(async () => { __hold = false; secWake(); await new Promise((r) => setTimeout(r, 270)); const ear = sec.node.onaudioprocess; for (let i = 0; i < 2; i++) ear({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.4) } }); sec.node.onaudioprocess = null; for (let i = 0; i < 600 && sec.st !== 'listen'; i++) await new Promise((r) => setTimeout(r, 5)); sec.node.onaudioprocess = ear; });   // (the mic's own blocks held back until it listens: with two of them in between, by chance, the word was too long ago)
    await till(async () => mind.said.length === n0 + 1, 'a short word right after breaking in: heard'); check(!(await p.evaluate(() => __chime.length)), 'and no chime over that', 0); await till(async () => (await st()) === 'listen', 'answered');
    await p.evaluate(() => { sec.reply = ''; }); ear.at = null;
    // kept for the keyboard: from one of its buttons to another it stays, out of it it goes
    await p.evaluate(() => { sec.reply = '看一下'; document.querySelector('.sec-rest').focus(); sec.shown = true; sec.st = 'wait'; secDraw(); document.querySelector('.sec-off').focus(); }); check(!!(await panel()), 'stays while the focus is in it', 0); await p.evaluate(() => document.activeElement.blur()); check(!(await panel()), 'goes with it', await panel());
    // told by itself: not in the middle of something; broken in on, it is told again; a yes is for it once it is read
    mind.news = [{ id: 6, text: '等你核准', speak: '等你核准。', ask: 44 }]; await p.evaluate(() => secWake()); await p.evaluate(() => secNews()); check(!mind.opened.length, 'not while you talk with it', mind.opened); await p.click('.sec-rest');
    await p.evaluate(() => { __hold = true; secNews(); }); await till(async () => (await st()) === 'speak', 'it tells'); await p.evaluate(() => { secWake(); }); await p.waitForTimeout(200); check(mind.news.length === 1 && await p.evaluate(() => sec.ask === 0), 'broken in on: not read, nothing to say yes to', mind.news); await p.click('.sec-rest');
    await p.evaluate(() => { __hold = false; secNews(); }); await till(async () => (await panel() || [])[0] === '說「好」或「不要」', 'read, it waits for the yes'); await till(async () => !mind.news.length, 'read'); mind.asks = []; await talk(null, '好', 400); await till(async () => mind.asks.length === 1, 'yes'); check(mind.asks[0] === 44, 'the yes is for it', mind.asks); await till(async () => (await st()) === 'listen', 'after it'); await p.click('.sec-rest');
    // stopped by you, or not read aloud: no yes for what it told by itself
    mind.news = [{ id: 8, text: '等你核准', speak: '等你核准。', ask: 45 }]; await p.evaluate(() => { __hold = true; secNews(); }); await till(async () => (await st()) === 'speak', 'it tells'); await p.click('.sec-hush'); await till(async () => (await st()) === 'listen', 'stopped'); check(await p.evaluate(() => sec.ask === 0 && /不會核准/.test(sec.note)), 'stopped before its end: no yes to it', await panel()); await p.evaluate(() => { __hold = false; }); await p.click('.sec-rest');
    // no voice of this device's own: nothing goes to one of the network's by itself; what it tells stays until you put it away
    await p.evaluate(() => { window.__gv = speechSynthesis.getVoices; speechSynthesis.getVoices = () => [{ name: 'Net', lang: 'zh-TW', voiceURI: 'net', localService: false }]; __spoken.length = 0; }); mind.news = [{ id: 5, text: '沒聲音也要看到', speak: '沒聲音。', ask: 0 }]; await p.evaluate(() => secNews()); await till(async () => (await st()) === 'listen', 'shown'); await p.evaluate(() => secRest(true)); check((await panel() || [])[2] === '沒聲音也要看到' && mind.news.length === 1 && !(await p.evaluate(() => __spoken.length)), 'stays on the screen, not sent out', [await panel(), mind.news]); check(await p.evaluate(() => { const was = secVoice(); secKeep('voice', 'none'); const v = secVoice(); secKeep('voice', ''); return !was && !v; }), 'not read, when you want none', 0);
    check(await p.evaluate(() => { secKeep('voice', 'net'); const v = secVoice(); secKeep('voice', ''); return v && v.name === 'Net'; }), 'picked by you: used', 0); await p.click('.sec-rest'); await till(async () => !mind.news.length && !(await panel()), 'put away: read'); await p.evaluate(() => { speechSynthesis.getVoices = __gv; });
    mind.news = [{ id: 7, text: '「週報」做完了', speak: '週報做完了。' }]; await p.evaluate(() => secNews()); await till(async () => (await panel() || [])[2] === '「週報」做完了', 'told when done'); await p.evaluate(() => secNews()); await till(async () => (await st()) === 'listen', 'told'); check((await p.evaluate(() => __spoken)).filter((x) => /做完了/.test(x)).length === 1, 'told once', await p.evaluate(() => __spoken));
    // the mic of an input box: its words are the box's
    await p.click('.sec-rest'); ear.heard = []; await p.evaluate(() => { voice.state = 'listening'; }); await talk(0.7, ''); await p.waitForTimeout(900); await p.evaluate(() => { voice.state = ''; }); check(!ear.heard.length, 'not while a box is dictated to', ear.heard);
    // turned off while a sentence is being written out, and on again: not stuck
    await p.evaluate(() => { secStop('', true); sec.writing = true; secStart(true); }); await till(async () => (await st()) === 'listen', 'on again'); check(!(await p.evaluate(() => sec.busy)), 'not busy', 0); await p.evaluate(() => secStop('', true)); await p.evaluate(() => { sec.writing = false; __stops = 0; return secStart(true); }); ear.stopped = 0;
    // off: the microphone let go, nothing heard; on again by /voice, which is not sent
    await p.evaluate(() => secWake()); await p.click('.sec-off'); const off = await p.evaluate(() => ({ st: sec.st, stops: __stops, on: localStorage.getItem('sb.sec.on') || '', panel: !!document.querySelector('.sec-panel') })); check(off.st === 'off' && off.stops === 1 && !off.on && !off.panel, 'off: the microphone is let go', off); await till(async () => ear.stopped === 1, 'and what listens for the board');
    await p.fill('#foot textarea', '/voice'); await p.evaluate(() => { const x = document.querySelector('.cmds'); if (x) x.remove(); }); await p.click('#foot .sendbtn'); await till(async () => (await st()) === 'listen', '/voice opens it'); check(!sends.length, '/voice is not sent', sends); await p.evaluate(() => secStop('', true));
    // on in another page: this one, opened again by itself, waits; pressed, it says where it is on
    { const p2 = await ctx.newPage(); await p2.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'load' }); await p2.waitForSelector('#homeAsk'); await p2.evaluate(() => secStart(true)); await p.evaluate(() => { secStart(false); }); await p.waitForTimeout(500); check((await st()) === 'on' && !(await p.evaluate(() => document.querySelector('#secBtn').classList.contains('on'))), 'waits, not shown as listening', await st());
      await p.evaluate(() => secStart(true)); check((await st()) === 'off' && /另一個分頁/.test(await p.evaluate(() => document.querySelector('#said').textContent)) && !(await panel()), 'pressed: said where it is', await st()); await p2.close(); }
    // its ear gone: it says so and stops
    await p.evaluate(() => secStart(true)); ear.state = 'off'; await p.evaluate(() => secNews()); check((await st()) === 'off', 'its ear gone: off', await st());
    // not installed: the settings say so, and install it
    ear.state = 'none'; await p.evaluate(() => { secStart(true); }); await p.waitForSelector('#setSec'); const inst = p.locator('button', { hasText: '安裝（下載' }); await inst.waitFor(); await inst.click(); await p.locator('button', { hasText: '打開小秘書' }).waitFor(); check((await st()) === 'off', 'installed, not on by itself', await st());
    check(!errs.length, 'no page errors', errs); await ctx.close();
  } finally { try { await b.close(); } catch (e) {} try { server.close(); } catch (e) {} }
  assert.deepStrictEqual(fails, []);
});
