'use strict';
const { inTmpDir } = require('./_tmp');   // the browser's own temporary folders, taken away when this file's tests end
// The look, one since 0.58.0 (asked 2026-12-06): 明暗 (跟系統／淺色／深色), 主題色 (the ground every surface is worked out
// from), 輔色 (the accent) and 毛玻璃. Measured in a real browser (headless) with no board behind it, from what the page
// works out and puts on: every text colour at 7:1 on every surface it lands on, the colours of things without text
// (bars, dots) at 3:1 against what is round them, your messages a solid 輔色 with text at 7:1, 淺色／深色 winning over the
// system's, and the looks saved before 0.58.0 carried over (深色控制台 -> 深色, 玻璃 -> 毛玻璃).
// SB_THEME_PAGE: another copy of the page to measure (used to see these fail on the page before 0.58.0).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function playwright() {
  try { return require('playwright'); } catch (e) {}
  try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; }
}
const PAGE = fs.readFileSync(process.env.SB_THEME_PAGE || path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const GROUNDS = { 奶白: '#F7F1E4', 奶黃: '#FBF3D3', 奶綠: '#EEF4E2', 純白: '#F7F7F5', 灰: '#EEF1F5' };

const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// a colour as the browser gives it back: rgb(), rgba(), color(srgb ...) -> [r, g, b, a]
function parse(s) {
  let m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(String(s).trim());
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  m = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(String(s).trim());
  if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]];
  return null;
}
const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));

test('the sheet: one look - no colours of the old looks; the bars and dots take the colours made for them', () => {
  assert.deepStrictEqual(PAGE.match(/:root\[data-skin="[acde]"\]/g), null, 'no rules of looks A, C, D, E left');
  // what carries no text: its fill a --fill-* (or a dot's) colour, never the text colours (0.56.0 deepened those for text:
  // the bars came out ink green)
  for (const sel of ['.mfill {', '.mfill.warm {', '.mfill.hot {', '.mbudget .bbar i {', '.info .chips .bar i {', '.bars .b {', '.bars .b.today {', '.liverow.stuck .dot {', '.src-chip .dot {', '.axis .kept::after {']) {
    // (every rule for exactly this selector: at a line's start or after another rule on the same line)
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), rx = new RegExp('(?:\\n\\s*|\\} )' + esc + '([^}]*)\\}', 'g');
    const rules = [...PAGE.matchAll(rx)].map((m) => m[1]);
    assert.ok(rules.length > 0, sel + ' is in the sheet');
    assert.ok(rules.some((r) => /background:\s*var\(--fill-(ok|warn|bad|accent)\)/.test(r)), sel + ' takes a --fill colour');
    assert.ok(!rules.some((r) => /background:\s*var\(--(green|amber|red|accent)\)/.test(r)), sel + ' no longer a text colour');
  }
});

async function browse(t, fn) {
  const pw = playwright();
  if (!pw) { t.skip('這台沒有 Playwright，跳過瀏覽器測試'); return; }
  let browser, why = '';
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try { browser = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true }, o))); break; } catch (e) { why = String(e.message || e).split('\n')[0]; }
  }
  if (!browser) { t.skip('開不了瀏覽器（Playwright 的 Chromium、Chrome、Edge 都試過）：' + why); return; }
  try { await fn(browser); } finally { await browser.close(); }
}
// the page, from a made-up address (no board there: everything else it asks for fails; the look is put on first), with
// this browser's saved values and the system's light or dark -> what it measured
// (media: features the browser is told the system has, e.g. prefers-reduced-transparency - Playwright's emulateMedia has no
// such option, so through Chromium's own Emulation.setEmulatedMedia, before the page loads; extra: [fn, arg] run in the
// page after it has loaded, its answer as seen.extra)
// (api: an address's answer, as the board would give it, for the ones a test needs)
// (drive: async (page) => what it found, after extra, as seen.driven - for what needs the mouse)
// (page: another page to serve than PAGE)
// The board's settings as the board answers them: every setting there is, its default where none is kept (server.js:
// pref() over PREFS) - so a look's fixture of only { skin: 'c' } reaches the page as the board would send it, mode '' and
// glass false beside it (round 11 of 0.58.0: a fixture of { skin: 'c' } alone hid that the page took glass false as a
// look saved since 0.58.0). The defaults read from server.js itself, not written here.
const SERVER_SRC = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const PREF_DEFAULTS = {};
for (const k of ['mode', 'modePhone', 'ground', 'groundPhone', 'glass', 'glassPhone', 'skin', 'skinPhone']) {
  const m = new RegExp('^\\s+' + k + ": \\{ def: ('[^']*'|false|true),", 'm').exec(SERVER_SRC);
  if (!m) throw new Error('server.js PREFS: no default found for ' + k);
  PREF_DEFAULTS[k] = m[1] === 'false' ? false : m[1] === 'true' ? true : m[1].slice(1, -1);
}
const boardPrefs = (kept) => Object.assign({}, PREF_DEFAULTS, kept);
async function open(browser, { store = {}, system = 'light', ua, media, extra, api = {}, drive, page = PAGE } = {}) {
  const ctx = await browser.newContext(Object.assign({ colorScheme: system }, ua ? { userAgent: ua } : {}));
  const p = await ctx.newPage();
  if (media) { const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setEmulatedMedia', { features: media.concat([{ name: 'prefers-color-scheme', value: system }]) }); }
  await p.route('**/*', async (r) => {
    const at = new URL(r.request().url()).pathname;
    if (at === '/') return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page });
    // (an answer, for a read; or a function of the method and what was sent -> the answer, or null: no answer - or a
    // promise of either, for an answer that takes its time)
    const a = api[at], req = r.request();
    const v = await (typeof a === 'function' ? a(req.method(), req.method() === 'POST' ? req.postDataJSON() : null) : a && req.method() === 'GET' ? a : null);
    if (v) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v) });
    return r.abort();
  });
  await p.addInitScript((kv) => { try { for (const k in kv) localStorage.setItem(k, kv[k]); } catch (e) {} }, store);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e.message || e)));
  await p.goto('http://board.test/').catch(() => {});
  // (a test's own round of the board's settings, syncLook({...}) in the page: as the board sends them, every one there)
  await p.evaluate((d) => { if (typeof syncLook !== 'function') return; const own = syncLook; syncLook = (q) => own(q && Object.assign({}, d, q)); }, PREF_DEFAULTS).catch(() => {});
  let extraSeen;
  if (extra) extraSeen = await p.evaluate(extra[0], extra[1]);
  let driven; if (drive) driven = await drive(p);
  const seen = await p.evaluate(() => {
    const probe = document.createElement('i'); document.body.append(probe);
    const tok = (n) => { probe.style.color = 'var(' + n + ')'; return getComputedStyle(probe).color; };
    const names = ['--bg', '--side', '--active', '--bubble', '--btn', '--btn-h', '--code', '--fill', '--line', '--ink', '--dim', '--faint', '--accent', '--green', '--amber', '--red',
      '--btn-ink', '--accent-ink', '--me', '--me-ink', '--note-fill', '--note-ink', '--bad-fill', '--bad-ink', '--dgr', '--dgr-h', '--dgr-ink',
      '--fill-ok', '--fill-warn', '--fill-bad', '--fill-accent', '--dot-run', '--dot-wait', '--dot-stuck', '--dot-done', '--dot-idle', '--blob1', '--blob2', '--blob3', '--glass-thick'];
    const t = {}; for (const n of names) t[n] = tok(n);
    // a few real elements, as the sheet draws them: a quota bar, your message (a conversation's and a chat's)
    const host = document.createElement('div'); host.innerHTML = '<div class="mbar"><div class="mfill"></div></div><div class="msg user"><div>你送出的</div></div><div class="tmsg chat out"><div class="body">你送出的</div></div><pre><span class="hl-k">const</span></pre><div class="item"><div class="m"><span class="by auto">排程開的</span></div></div>';
    document.body.append(host);
    const cs = (sel) => getComputedStyle(host.querySelector(sel));
    return { t, glass: document.documentElement.hasAttribute('data-glass'), scheme: getComputedStyle(document.documentElement).colorScheme,
      body: getComputedStyle(document.body).backgroundColor, mfill: cs('.mfill').backgroundColor, track: cs('.mbar').backgroundColor,
      msg: [cs('.msg.user > div').backgroundColor, cs('.msg.user > div').color], chat: [cs('.tmsg .body').backgroundColor, cs('.tmsg .body').color],
      hl: cs('.hl-k').color, auto: cs('.by.auto').backgroundColor, blobs: getComputedStyle(document.body, '::before').backgroundImage, sideRaw: getComputedStyle(document.documentElement).getPropertyValue('--side').trim() };
  });
  await ctx.close();
  seen.errors = errors; seen.extra = extraSeen; seen.driven = driven;
  return seen;
}
const TEXT = ['--ink', '--dim', '--faint', '--accent', '--green', '--amber', '--red'];
const UNDER = ['--bg', '--side', '--active', '--bubble', '--btn', '--btn-h', '--code'];
// (every --fill-* and --dot-* the page has: the test below of the sheet's names holds this list to them)
const FILLS = ['--fill-ok', '--fill-warn', '--fill-bad', '--fill-accent', '--dot-run', '--dot-wait', '--dot-stuck', '--dot-done', '--dot-idle'];
const PAIRS = [['--btn-ink', '--btn'], ['--btn-ink', '--btn-h'], ['--accent-ink', '--accent'], ['--me-ink', '--me'], ['--note-ink', '--note-fill'], ['--bad-ink', '--bad-fill'], ['--dgr-ink', '--dgr'], ['--dgr-ink', '--dgr-h']];
// every check of one measured look -> the ones that fail, said
function fails(name, s) {
  const out = [], c = (n) => parse(s.t[n]);
  for (const n of TEXT.concat(UNDER, FILLS, ['--me', '--me-ink'])) if (!c(n)) out.push(name + ': ' + n + ' 不是顏色（' + s.t[n] + '）');
  if (out.length) return out;
  const bg = c('--bg');
  // the surfaces text lands on (a see-through side: laid on the page and, with glass, on each light behind it)
  const under = UNDER.map((n) => [n, c(n)[3] < 1 ? over(c(n), bg) : c(n)]);
  if (s.glass) for (const b of ['--blob1', '--blob2', '--blob3']) if (c(b)) under.push(['--side over ' + b, over(c('--side'), c(b))]);
  for (const tn of TEXT) for (const [un, u] of under) { const r = ratio(c(tn), u); if (r < 7) out.push(name + ': ' + tn + ' on ' + un + ' ' + r.toFixed(2)); }
  for (const [a, b] of PAIRS) { const r = ratio(c(a), c(b)); if (r < 7) out.push(name + ': ' + a + ' on ' + b + ' ' + r.toFixed(2)); }
  // a bar or a dot: against the page, the side, a bar's track (the grey fill, a line), a selected row, a card (a bubble,
  // code); with glass, the glass and the thick glass over each light
  const round = ['--bg', '--side', '--fill', '--line', '--active', '--bubble', '--code'].map((un) => [un, c(un)[3] < 1 ? over(c(un), bg) : c(un)]);
  if (s.glass) for (const b of ['--blob1', '--blob2', '--blob3']) if (c(b)) round.push(['--side over ' + b, over(c('--side'), c(b))], ['--glass-thick over ' + b, over(c('--glass-thick'), c(b))]);
  for (const fn of FILLS) for (const [un, u] of round) { const r = ratio(c(fn), u); if (r < 3) out.push(name + ': ' + fn + ' against ' + un + ' ' + r.toFixed(2)); }
  // the quota bar drawn: its fill the bright one, not the text green
  const mf = parse(s.mfill);
  if (!mf || mf.slice(0, 3).join() !== c('--fill-ok').slice(0, 3).join()) out.push(name + ': 額度條是 ' + s.mfill + '，不是 --fill-ok ' + s.t['--fill-ok']);
  // your message: solid 輔色, its text at 7:1
  for (const [k, [b, f]] of [['對話', s.msg], ['聊天', s.chat]]) {
    const pb = parse(b), pf = parse(f);
    if (!pb || pb[3] < 1 || pb.slice(0, 3).join() !== c('--me').slice(0, 3).join()) out.push(name + ': ' + k + '泡泡底色 ' + b + ' 不是實色的 --me ' + s.t['--me']);
    else if (ratio(pf, pb) < 7) out.push(name + ': ' + k + '泡泡字 ' + ratio(pf, pb).toFixed(2));
  }
  if (s.errors.length) out.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
  return out;
}

test('every 主題色, light and dark, with and without glass: text 7:1 on every surface, bars and dots 3:1, your messages solid', async (t) => {
  await browse(t, async (browser) => {
    const bad = [];
    for (const [nm, g] of Object.entries(GROUNDS)) for (const mode of ['light', 'dark']) for (const glass of [false, true]) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: g, glass }) }, system: mode });
      const name = nm + ' ' + (mode === 'dark' ? '深色' : '淺色') + (glass ? ' 毛玻璃' : '');
      bad.push(...fails(name, s));
      if (s.glass !== glass) bad.push(name + ': 毛玻璃 ' + s.glass);
      const dark = lum(parse(s.t['--bg'])) < 0.1;
      if (dark !== (mode === 'dark')) bad.push(name + ': 底色 ' + s.t['--bg']);
    }
    // a 輔色 of one's own, and one from the wheel for the ground
    for (const [acc, g] of [['#16A34A', '#F7F1E4'], ['#CA8A04', '#EEF1F5'], ['#DC2626', '#3355FF']]) for (const mode of ['light', 'dark']) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: g, glass: false }), 'sb.accent': acc }, system: mode });
      bad.push(...fails(acc + ' on ' + g + ' ' + mode, s));
    }
    assert.deepStrictEqual(bad, []);
  });
});

test('淺色 and 深色 win over the system; 跟系統 follows it', async (t) => {
  await browse(t, async (browser) => {
    const darkLum = (s) => lum(parse(s.body)) < 0.1;
    for (const [mode, system, dark] of [['dark', 'light', true], ['light', 'dark', false], ['system', 'dark', true], ['system', 'light', false]]) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass: false }) }, system });
      const k = mode + ' under a ' + system + ' system';
      assert.strictEqual(darkLum(s), dark, k + ': the page is ' + s.body);
      assert.strictEqual(s.scheme, dark ? 'dark' : 'light', k + ': color-scheme');
      // a rule of the sheet's own dark ones (排程開的 label: lilac in the dark, deep violet in the light): on as the page is
      assert.strictEqual(s.auto, dark ? 'rgb(201, 182, 240)' : 'rgb(91, 60, 153)', k + ': the sheet\'s dark rules');
      assert.deepStrictEqual(s.errors, [], k);
    }
  });
});

test('the looks saved before 0.58.0: 深色控制台 is 深色, 玻璃 is 毛玻璃, the others plain; on a computer and on a phone', async (t) => {
  await browse(t, async (browser) => {
    for (const [ua, key] of [[undefined, 'sb.skin'], [PHONE, 'sb.skinPhone']]) {
      for (const [old, dark, glass] of [['c', true, false], ['e', false, true], ['a', false, false], ['b', false, false], ['d', false, false], ['', false, false]]) {
        const s = await open(browser, { store: old ? { [key]: old } : {}, system: 'light', ua });
        const k = (ua ? 'phone ' : 'computer ') + (old || '(none)');
        assert.strictEqual(lum(parse(s.body)) < 0.1, dark, k + ': the page is ' + s.body);
        assert.strictEqual(s.glass, glass, k + ': glass');
        if (glass) assert.match(s.blobs, /radial-gradient/, k + ': the lights behind');
        assert.deepStrictEqual(s.errors, [], k);
      }
    }
  });
});

// ── what the page draws, measured on the element: its text colour against the colour under it (each background from the
// element up laid one on another, as the browser paints them - see-through ones included) ──
// (in the page: a 1 x 1 canvas paints any colour the sheet can give - oklch, color-mix - into its red, green, blue)
function measureIn({ html, wraps }) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const px = (layers) => { cx.globalCompositeOperation = 'copy'; cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, 1, 1); cx.globalCompositeOperation = 'source-over'; for (const c of layers) { cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } return Array.from(cx.getImageData(0, 0, 1, 1).data).slice(0, 3); };
  const clear = (b) => !b || b === 'transparent' || /^rgba\(.*,\s*0\)$/.test(b);
  const under = (el) => { const ls = []; for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (!clear(b)) ls.unshift(b); } return ls; };
  const out = [];
  for (const [wn, wbg] of wraps) {
    const w = document.createElement('div'); w.style.background = wbg; w.innerHTML = html; document.body.append(w);
    for (const el of w.querySelectorAll('[data-t]')) {
      const pseudo = el.dataset.p || null, cs = getComputedStyle(el, pseudo), ls = under(el);
      if (pseudo && !clear(cs.backgroundColor)) ls.push(cs.backgroundColor);
      out.push({ what: el.dataset.t + ' on ' + wn, fg: px(ls.concat(cs.color)), bg: px(ls) });
    }
    w.remove();
  }
  return out;
}
// the places with words on a state's colour, or in one (the faces, the tags, the list's words, the title's)
const ON_STATES = '<div class="desks">'
  + ['run', 'done', 'wait', 'stuck', 'sched'].map((k) => '<div class="desk ' + k + '"><span class="face" data-t="desk.' + k + ' face">AB<i></i></span><span class="tag" data-t="desk.' + k + ' tag">字</span></div>').join('')
  + '</div>'
  + ['run', 'done', 'wait', 'stuck', 'sched'].map((k) => '<div class="rail-t ' + k + '"><span class="face" data-t="rail-t.' + k + ' face">AB<i' + (k === 'stuck' ? ' data-t="rail-t.stuck !" data-p="::before"' : '') + '></i></span></div>').join('')
  + '<div class="head"><div class="who"><div class="s">' + ['review', 'sched', 'running', 'yours'].map((k) => '<b class="' + k + '" data-t="head b.' + k + '">字</b>').join('') + '</div></div></div>'
  + ['wait', 'stuck', 'sched', 'run', 'done'].map((k) => '<div class="lrow ' + k + '"><em data-t="lrow.' + k + ' em">字</em></div>').join('')
  + '<div class="more-row need"><small data-t="more-row.need small">字</small></div>'
  + ['yours review', 'yours', 'stuck'].map((k) => '<div class="item ' + k + '"><div class="m" data-t="item.' + k.replace(' ', '.') + ' .m">字</div></div>').join('')
  + '<div class="collab-open behind" data-t="collab-open.behind">字</div>';
const SURFACES = [['the page', 'var(--bg)'], ['the side', 'var(--side)'], ['a selected row', 'var(--active)']];
const LOOKS = [];
for (const [nm, g] of Object.entries(GROUNDS)) for (const mode of ['light', 'dark']) LOOKS.push([nm + ' ' + (mode === 'dark' ? '深色' : '淺色'), { mode, ground: g, glass: false }]);

test('words on a state colour, or in one: 7:1 on what they sit on (faces, tags, the list, the title), every 主題色, light and dark', async (t) => {
  await browse(t, async (browser) => {
    const bad = []; let n = 0;
    const lows = {}, low = (k, r, nm) => { if (!lows[k] || r < lows[k][0]) lows[k] = [r, nm]; };
    for (const [name, look] of LOOKS) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify(look) }, system: look.mode, extra: [measureIn, { html: ON_STATES, wraps: SURFACES }] });
      for (const m of s.extra) { n++; const r = ratio(m.fg, m.bg); low(m.what.replace(/ on .*/, ''), r, name); if (r < 7) bad.push(name + ': ' + m.what + ' ' + r.toFixed(2)); }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    for (const k in lows) t.diagnostic('lowest ' + k + ': ' + lows[k][0].toFixed(2) + ' (' + lows[k][1] + ')');
    assert.ok(n > 300, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});

// code's colours, on code and the page; a folder's face in 協作 at every hue; a chat sender's face (white on its hue)
const HL = ['c', 's', 'k', 'n', 'f', 't', 'p'];
const avaAt = (h) => '<div class="cw-sect" style="--hue:' + h + '"><span class="cw-ava" style="--hue:' + h + '" data-t="cw-ava ' + h + ' in its group">AB</span></div><span class="cw-ava" style="--hue:' + h + '" data-t="cw-ava ' + h + '">AB</span>';
test('colours written out: code\'s, a folder\'s face, a chat sender\'s face - 7:1 on what is under them, every 主題色, light and dark', async (t) => {
  // a chat sender's circle, as the page makes it (the hue put into what it writes)
  const m = /av\.style\.background = '([^']*)' \+ hue\(who\) \+ '([^']*)'/.exec(PAGE);
  assert.ok(m, 'the sender\'s circle is made from its hue');
  const hues = Array.from({ length: 36 }, (_, i) => i * 10);
  const html = '<pre style="background: var(--code)">' + HL.map((k) => '<span class="hl-' + k + '" data-t="hl-' + k + '">x</span>').join('') + '</pre>'
    + HL.map((k) => '<span class="hl-' + k + '" data-t="hl-' + k + ' (plain)">x</span>').join('')
    + hues.map(avaAt).join('')
    + hues.map((h) => '<div class="tc-av" style="background:' + m[1] + h + m[2] + '" data-t="tc-av ' + h + '">AB</div>').join('');
  await browse(t, async (browser) => {
    const bad = []; let n = 0;
    const lows = {}, low = (k, r, nm) => { if (!lows[k] || r < lows[k][0]) lows[k] = [r, nm]; };
    for (const [name, look] of LOOKS) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify(look) }, system: look.mode, extra: [measureIn, { html: '<div class="cw-dlg">' + html + '</div>', wraps: SURFACES.slice(0, 2) }] });
      for (const x of s.extra) { n++; const r = ratio(x.fg, x.bg); low(x.what.replace(/ on .*/, '').replace(/ \(plain\)$/, '').replace(/ \d+( in its group)?$/, '$1'), r, name); if (r < 7) bad.push(name + ': ' + x.what + ' ' + r.toFixed(2)); }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    for (const k in lows) t.diagnostic('lowest ' + k + ': ' + lows[k][0].toFixed(2) + ' (' + lows[k][1] + ')');
    assert.ok(n > 1000, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});

test('another session\'s message put in a conversation or a thread: not your solid bubble', async (t) => {
  const html = '<div class="msg user from-other"><div data-t="msg">x</div></div><div class="fit-thread"><div class="msg user from-other" data-t="fit-thread">x</div></div>';
  await browse(t, async (browser) => {
    for (const mode of ['light', 'dark']) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass: false }) }, system: mode, extra: [(h) => {
        const w = document.createElement('div'); w.innerHTML = h; document.body.append(w);
        const me = getComputedStyle(document.documentElement).getPropertyValue('--me').trim();
        const probe = document.createElement('i'); probe.style.color = me; document.body.append(probe);
        return { me: getComputedStyle(probe).color, got: Array.from(w.querySelectorAll('[data-t]')).map((e) => [e.dataset.t, getComputedStyle(e).backgroundColor]) };
      }, html] });
      for (const [k, b] of s.extra.got) assert.notStrictEqual(b, s.extra.me, mode + ': ' + k + ' has your bubble\'s ' + b);
    }
  });
});

test('a 主題色 being dragged on the wheel: the board\'s settings coming in meanwhile do not take it back', async (t) => {
  await browse(t, async (browser) => {
    const config = { config: { autoContinue: false, autoRestore: false, pickerStartDir: '' }, file: '', keepAlive: false, keepAliveEvery: 5, autoStart: false, autoStartFile: '', notify: {}, notifyOwnChain: false, prefs: boardPrefs({}), remote: {}, showFork: false, httpsUrl: '', autoHideDays: 0 };
    const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode: 'light', ground: '#F7F1E4', glass: false }) }, system: 'light', api: { '/api/config': config }, extra: [async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      // (the settings, drawn without a board: what it asks the board for fails, the 外觀 section does not need it)
      let why = ''; const drawn = drawSettings().catch((e) => { why = String(e && e.message || e); });
      let pick = null;
      for (let i = 0; i < 50 && !pick; i++) { await wait(100); pick = document.querySelector('.skins label.own input'); }
      await Promise.race([drawn, wait(500)]);
      if (!pick) return { none: true, why, h3: Array.from(document.querySelectorAll('h3')).map((h) => h.textContent) };
      const bgNow = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      pick.value = '#3355ff'; pick.dispatchEvent(new Event('input', { bubbles: true }));
      const dragged = bgNow();
      // what the board sends on each look round (poll): the look kept before the drag
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' }); await wait(50);
      return { dragged, after: bgNow(), ground: LOOK.ground };
    }] });
    assert.ok(!s.extra.none, 'the wheel is in the settings: ' + JSON.stringify(s.extra));
    assert.deepStrictEqual(s.errors, []);
    assert.strictEqual(s.extra.ground, '#3355FF', 'the look being chosen is kept (the page went back to ' + s.extra.after + ' from ' + s.extra.dragged + ')');
    assert.strictEqual(s.extra.after, s.extra.dragged, 'the page stays as dragged');
  });
});

test('less transparency asked by the system (毛玻璃 on): nothing see-through, every 主題色, light and dark', async (t) => {
  await browse(t, async (browser) => {
    const bad = [];
    for (const [name, look] of LOOKS) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify(Object.assign({}, look, { glass: true })) }, system: look.mode, media: [{ name: 'prefers-reduced-transparency', value: 'reduce' }], extra: [() => {
        const root = document.documentElement, see = [];
        // every colour the look put on, as written
        for (let i = 0; i < root.style.length; i++) { const k = root.style[i], v = root.style.getPropertyValue(k).trim(); const a = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(v); if (a && +a[1] < 1) see.push(k + ' ' + v); }
        // and the places drawn with them
        const w = document.createElement('div'); w.innerHTML = '<div class="side"><div class="side-quota">x</div></div><div class="more-menu sheet">x</div><div class="composer">x</div><div class="lgroup">x</div>'; document.body.append(w);
        for (const e of w.querySelectorAll('div')) { const b = getComputedStyle(e).backgroundColor, a = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(b) || /^(?:rgb|color)\([^)]*\/\s*([\d.]+)\)$/.exec(b); if (a && +a[1] > 0 && +a[1] < 1) see.push('.' + e.className.replace(/ /g, '.') + ' ' + b); }
        return { asked: matchMedia('(prefers-reduced-transparency: reduce)').matches, glass: root.hasAttribute('data-glass'), lights: getComputedStyle(document.body, '::before').display, see };
      }] });
      assert.ok(s.extra.asked, name + ': the browser was told less transparency');
      if (!s.extra.glass) bad.push(name + ': 毛玻璃 not on');
      if (s.extra.lights !== 'none') bad.push(name + ': the lights behind still shown');
      for (const x of s.extra.see) bad.push(name + ': ' + x);
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    assert.deepStrictEqual(bad, []);
  });
});

// (round 8 of 0.58.0) every rule of the glass that gives a background, with its states (pointed at, chosen, the cursor in
// it): with less transparency asked, what shows at each place is solid - its own background, or (none of its own) the first
// one under it. Each such rule of the sheet has to be drawn here: one added later and not drawn fails, said.
const GLASS_PLACES = '<div class="app"><div class="main" data-p="main">'
  + '<div class="lgroup" data-p="lgroup"><button class="lrow" data-p="lrow">r</button><button class="lrow on" data-p="lrow.on">r</button></div>'
  + '<div class="of-sticky stuck" data-p="of-sticky.stuck"><div class="of-filters">f</div></div>'
  + '<div class="set-scroll"><div class="set-jump" data-p="set-scroll set-jump"><button class="more-btn" data-p="set-jump more-btn">b</button></div></div>'
  + '<div class="set-scroll wide"><div class="set-jump" data-p="set-jump (wide)">j</div></div>'
  + '<div class="home-ask" data-p="home-ask">a</div><div class="home-cap" data-p="home-cap">c</div><div class="tabbar" data-p="tabbar">t</div>'
  + '<div class="past-tools"><div class="past-bar" data-p="past-bar">p</div></div>'
  + '<div class="composer" tabindex="0" data-p="composer"><div class="mic-pop" data-p="mic-pop">m</div></div>'
  + '<div class="fit-ask"><textarea data-p="fit-ask textarea">a</textarea></div>'
  + '</div><div class="main"><div class="head" data-p="head">h</div><div class="head pt-a scrolled" data-p="head.pt-a.scrolled">h</div></div>'
  + '<div class="side" data-p="side"><div class="side-quota" data-p="side-quota">q</div></div><div class="top" data-p="top">t</div></div>'
  + ['pickbox', 'tipbox', 'bell-pop', 'pop', 'cmds', 'modelpop', 'addmenu', 'bpop', 'cw-dlg', 'more-menu', 'more-menu sheet'].map((k) => '<div class="' + k + '" data-p="' + k + '">x</div>').join('')
  + '<div id="machineBar" data-p="#machineBar">x</div><div id="peek" data-p="#peek">x</div><div id="said" data-p="#said">x</div><div id="said" class="bad" data-p="#said.bad">x</div>';
async function glassPlaces(p) {
  await p.evaluate((html) => { const h = document.createElement('div'); h.id = 'gp'; h.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto'; h.innerHTML = html; document.body.append(h); }, GLASS_PLACES);
  // (a change of state fades in: read once its fades here are done)
  const settled = () => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#gp')).map((a) => a.finished.catch(() => {}))));
  const read = (state) => p.evaluate((state) => {
    // (as the browser writes a colour back: rgb(), rgba(), or color(srgb ...) for a color-mix - with / a when see-through)
    const alpha = (c) => { if (!c || c === 'transparent') return 0; const m = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(c) || /^(?:rgb|color)\([^)]*\/\s*([\d.]+)\)$/.exec(c); return m ? +m[1] : /^(?:rgb|color)\(/.test(c) ? 1 : -1; };
    // what shows at an element: its own background, else the first one under it (its parents')
    const shown = (e, pseudo) => { let b = getComputedStyle(e, pseudo).backgroundColor; if (alpha(b) !== 0 || pseudo) return b; for (let x = e.parentElement; x; x = x.parentElement) { b = getComputedStyle(x).backgroundColor; if (alpha(b) > 0) return b; } return 'transparent'; };
    const out = {};
    for (const e of document.querySelectorAll('#gp [data-p]')) {
      out[e.dataset.p + state] = shown(e);
      // (a ::before with a background of its own: a line's has none and shows nothing)
      if (getComputedStyle(e, '::before').content !== 'none' && alpha(getComputedStyle(e, '::before').backgroundColor) !== 0) out[e.dataset.p + '::before' + state] = shown(e, '::before');
    }
    // the sheet's glass rules that give a background, and whether any place drawn here is one they apply to
    const rules = [], walk = (list) => { for (const r of list) { if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText && /data-glass/.test(r.selectorText) && (r.style.background || r.style.backgroundColor || r.style.backgroundImage)) rules.push(r.selectorText); } };
    for (const s of document.styleSheets) walk(s.cssRules);
    const hit = {}; for (const sel of rules) { try { hit[sel] = [...document.querySelectorAll('#gp [data-p], body')].some((e) => e.matches(sel.replace(/::before/g, ''))); } catch (err) { hit[sel] = false; } }
    return { out, hit, alphaOf: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, alpha(v)])) };
  }, state);
  const seen = [await read('')];
  for (const sel of ['.lrow:not(.on)', '.lrow.on']) {
    await p.hover('#gp ' + sel, { force: true }); await settled();
    if (!await p.evaluate((sel) => document.querySelector('#gp ' + sel).matches(':hover'), sel)) throw new Error(sel + ' is not pointed at');
    seen.push(await read(' :hover'));
  }
  await p.mouse.move(0, 0); await p.focus('#gp .composer'); await settled(); seen.push(await read(' :focus-within'));
  return seen;
}

test('less transparency asked (毛玻璃 on): every glass rule with a background, pointed at, chosen, with the cursor in it - solid where it shows', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], covered = {};
    for (const [name, look] of LOOKS) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify(Object.assign({}, look, { glass: true })) }, system: look.mode, media: [{ name: 'prefers-reduced-transparency', value: 'reduce' }], drive: glassPlaces });
      for (const r of s.driven) {
        for (const [k, a] of Object.entries(r.alphaOf)) if (a !== 1) bad.push(name + ': ' + k + ' ' + r.out[k]);
        for (const [sel, h] of Object.entries(r.hit)) covered[sel] = covered[sel] || h;
      }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    const rules = Object.keys(covered);
    assert.ok(rules.length >= 15, 'the glass rules with a background, found ' + rules.length);
    assert.ok(rules.some((x) => /\.lrow:hover/.test(x)), 'the pointed-at row of the list is among them');
    assert.deepStrictEqual(rules.filter((x) => !covered[x]), [], 'every glass rule with a background is drawn here');
    assert.deepStrictEqual(bad, []);
  });
});

// ── 明暗 by the root's mark (round 7 of 0.58.0): the sheet's dark rules are written for :root[data-scheme="dark"], which
// the setting puts on - no media of the system's in the sheet, nothing of the page's sheets rewritten or watched ──
const styleOf = (html) => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
// the one use of the system's media a sheet may have: for the moment before the script, on a root with no data-scheme yet
// (the script always puts one on) - its rules' selectors, or null when the sheet has any other
function beforeScriptOnly(css, k) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const hits = bare.match(/prefers-color-scheme/g) || [];
  assert.strictEqual(hits.length, 1, k + ': prefers-color-scheme once, found ' + hits.length);
  const m = /@media \(prefers-color-scheme: dark\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/.exec(bare);
  assert.ok(m, k + ': the media block');
  const sels = [...m[1].matchAll(/([^{}]+)\{[^{}]*\}/g)].map((x) => x[1].trim());
  for (const sel of sels) assert.ok(sel === ':root:not([data-scheme])' || sel === ':root:not([data-scheme]) body', k + ': only for a root with no data-scheme yet, not ' + sel);
  assert.ok(sels.includes(':root:not([data-scheme])'), k + ': the root');
  return sels;
}
test('the sheet: prefers-color-scheme only for the moment before the script (:root:not([data-scheme])) - the dark rules are by the root\'s data-scheme, the mark weighing nothing; the system asked once, in the script', () => {
  const css = styleOf(PAGE);
  assert.ok(css.length > 10000, 'the sheet found');
  beforeScriptOnly(css, 'the page');
  // every mark inside :where() - on the root itself (:root:where(...), html:where(...)) or before what is under it - so each
  // rule weighs what it did as @media (prefers-color-scheme: dark)
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const all = (bare.match(/\[data-scheme="dark"\]/g) || []).length, weightless = (bare.match(/:where\(:?(root)?\[data-scheme="dark"\]\)/g) || []).length;
  assert.ok(all >= 14, 'the dark rules are there: ' + all);
  assert.strictEqual(weightless, all, 'every mark in :where()');
  assert.deepStrictEqual(bare.match(/\[data-scheme="light"\]/g), null, 'nothing written for light but the plain rules');
  // the script: the system asked in one place (for 跟系統)
  const js = PAGE.slice(PAGE.indexOf('<script>'));
  assert.strictEqual((js.match(/prefers-color-scheme/g) || []).length, 1, 'the system asked once');
  for (const w of ['schemeRuns', 'mediaText', 'adoptedStyleSheets', 'replaceSync']) assert.ok(!js.includes(w), w + ' gone');
  // the page shown when the board cannot be reached (public/sw.js): the same, by this browser's copy of the look
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  beforeScriptOnly(styleOf(sw), 'the offline page');
  assert.match(sw, /:root\[data-scheme="dark"\]/);
});

// the page the moment before its script has run (the same page with its script taken out: a slow network, or Safari,
// may draw that far before the script comes): a dark system's page and body are dark - no white flash - and a light one's light
const OFFLINE = (() => { const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8'); return new Function(sw.slice(sw.indexOf('const PAGE'), sw.indexOf('const WAIT_MS')) + ' return PAGE;')(); })();
const noScript = (html) => html.replace(/<script>[\s\S]*?<\/script>/g, '');
test('before the script has run: a dark system gets a dark page at once (the board\'s page and the offline one), a light system a light one', async (t) => {
  await browse(t, async (browser) => {
    const bad = [];
    for (const [nm, html] of [['the page', PAGE], ['the offline page', OFFLINE]]) {
      const bare = noScript(html);
      assert.ok(!/<script/.test(bare), nm + ': its script taken out');
      for (const system of ['dark', 'light']) {
        const s = await open(browser, { page: bare, system, extra: [() => ({ scheme: document.documentElement.getAttribute('data-scheme'), html: getComputedStyle(document.documentElement).backgroundColor, body: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color, cs: getComputedStyle(document.documentElement).colorScheme })] });
        const r = s.extra, k = nm + ' under a ' + system + ' system';
        if (r.scheme !== null) bad.push(k + ': data-scheme ' + r.scheme + ' (the script ran)');
        const dark = system === 'dark';
        // (the html element's own background: none is drawn as the body's - the canvas takes the body's then)
        const html0 = parse(r.html), body0 = parse(r.body);
        const page = html0 && html0[3] > 0 ? html0 : body0;
        if (!body0 || (lum(body0) < 0.1) !== dark) bad.push(k + ': the body ' + r.body);
        if (!page || (lum(page) < 0.1) !== dark) bad.push(k + ': the page ' + r.html);
        if (dark && (!parse(r.ink) || lum(parse(r.ink)) < 0.5)) bad.push(k + ': the words ' + r.ink);
        if (dark && r.cs !== 'dark') bad.push(k + ': color-scheme ' + r.cs);
      }
    }
    assert.deepStrictEqual(bad, []);
  });
});

// (in the page: the colours of a few places as drawn - the page, the side, a button, code, your message, the sheet's own
// dark rules (排程開的 label, a menu's edge) - and the root's mark)
function schemeRead() {
  const host = document.createElement('div');
  host.innerHTML = '<div class="side" data-t="side">x</div><button class="btn" data-t="btn">按鈕</button><pre class="code"><span class="hl-k" data-t="hl">const</span></pre>'
    + '<div class="msg user"><div data-t="bubble">你送出的</div></div><div class="item"><div class="m"><span class="by auto" data-t="auto">排程開的</span></div></div><div class="pickbox" data-t="pickbox">x</div>';
  document.body.append(host);
  const root = document.documentElement, o = { scheme: root.getAttribute('data-scheme'), cs: getComputedStyle(root).colorScheme, dark: isDark(), body: [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color] };
  for (const e of host.querySelectorAll('[data-t]')) { const c = getComputedStyle(e); o[e.dataset.t] = [c.backgroundColor, c.color, c.borderTopColor]; }
  host.remove();
  return o;
}
// what one read should be, light or dark -> the ones that are not
function schemeFails(k, r, dark) {
  const out = [], L = (x) => lum(parse(x));
  const say = (ok, what) => { if (!ok) out.push(k + ': ' + what); };
  say(r.scheme === (dark ? 'dark' : 'light'), 'data-scheme ' + r.scheme);
  say(r.cs === (dark ? 'dark' : 'light'), 'color-scheme ' + r.cs);
  say(r.dark === dark, 'isDark() ' + r.dark);
  say(dark ? L(r.body[0]) < 0.1 && L(r.body[1]) > 0.5 : L(r.body[0]) > 0.5 && L(r.body[1]) < 0.1, 'the page ' + r.body);
  say(dark ? L(r.side[0]) < 0.1 : L(r.side[0]) > 0.5, 'the side ' + r.side[0]);
  say(dark ? L(r.btn[0]) < 0.15 && L(r.btn[1]) > 0.4 : L(r.btn[0]) > 0.4 && L(r.btn[1]) < 0.15, 'a button ' + r.btn);
  say(dark ? L(r.hl[1]) > 0.3 : L(r.hl[1]) < 0.15, 'code ' + r.hl[1]);
  say(ratio(parse(r.bubble[0]), parse(r.bubble[1])) >= 7, 'your message ' + r.bubble);
  say(r.auto[0] === (dark ? 'rgb(201, 182, 240)' : 'rgb(91, 60, 153)'), '排程開的 ' + r.auto[0]);
  say((r.pickbox[2] === 'rgb(58, 58, 58)') === dark, 'a menu\'s edge ' + r.pickbox[2]);
  return out;
}
test('淺色 under a dark system, 深色 under a light one, 跟系統 as the system turns (no reload): the page, the side, buttons, code, your messages', async (t) => {
  await browse(t, async (browser) => {
    const bad = [];
    for (const [mode, system] of [['light', 'dark'], ['dark', 'light'], ['system', 'light'], ['system', 'dark']]) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass: false }) }, system, drive: async (p) => {
        const seen = [[system, await p.evaluate(schemeRead)]];
        // the system turns, and turns back: 跟系統 follows at once, 淺色／深色 stay
        for (const turn of [system === 'light' ? 'dark' : 'light', system]) { await p.emulateMedia({ colorScheme: turn }); await p.waitForTimeout(150); seen.push([turn, await p.evaluate(schemeRead)]); }
        return seen;
      } });
      for (const [sys, r] of s.driven) bad.push(...schemeFails(mode + ' with the system ' + sys, r, mode === 'system' ? sys === 'dark' : mode === 'dark'));
      if (s.errors.length) bad.push(mode + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    assert.deepStrictEqual(bad, []);
  });
});

// ── the same colours as before the rules were rewritten: the page with its dark rules written for the root's mark, and the
// same page with them written back as @media (prefers-color-scheme: dark) (or the page before, SB_THEME_OLD), read place
// by place, value by value - a rule that came to weigh more or less would show here ──
function asMedia(html) {
  const a = html.indexOf('<style>') + 7, b = html.indexOf('</style>', a);
  const css = html.slice(a, b).replace(/\/\*[\s\S]*?\*\//g, '').replace(/([^{}]*\[data-scheme="dark"\][^{}]*)\{([^{}]*)\}/g, (all, sel, decl) =>
    '@media (prefers-color-scheme: dark) {' + sel.replace(/:where\(:root\[data-scheme="dark"\]\) /g, '').replace(/:where\(\[data-scheme="dark"\]\)/g, '') + '{' + decl + '} }');
  return html.slice(0, a) + css + html.slice(b);
}
const SAME_AT = '<div class="side" data-t="side">x</div><div class="pickbox" data-t="pickbox"><button class="pick-opt" data-t="pick-opt">x</button></div><div class="tipbox on" data-t="tipbox">x</div>'
  + '<pre class="code">' + ['c', 's', 'k', 'n', 'f', 't', 'p'].map((k) => '<span class="hl-' + k + '" data-t="hl-' + k + '">x</span>').join('') + '</pre>'
  + '<div class="cw-ava" data-t="cw-ava" style="--hue: 140">AB</div><button class="upd-fab" data-t="upd-fab" data-h="1">有新版本</button><button class="btn primary" data-t="btn.primary" data-h="1">主要</button>'
  + '<button class="btn" data-t="btn" data-h="1">按鈕</button><button class="btn dgr" data-t="btn.dgr">刪</button><div class="item"><div class="m"><span class="by auto" data-t="by.auto">排程</span><span class="fold" data-t="fold">▸</span></div></div>'
  + '<div class="war"><div><div class="kpi" data-t="kpi:first-child">12<span class="l" data-t="kpi .l">字</span><span class="kdelta" data-t="kpi .kdelta">+3%</span></div><div class="kpi" data-t="kpi">3</div></div></div>'
  + '<span class="chip bad" data-t="chip.bad">錯</span><input type="text" data-t="input" value="x"><textarea data-t="textarea">x</textarea><select data-t="select"><option>x</option></select>'
  + '<input type="checkbox" checked data-t="checkbox"><input type="radio" checked data-t="radio"><button class="sw on" data-t="sw.on"></button><button class="sw" data-t="sw"></button>'
  + '<div class="msg user"><div data-t="msg.user">你<a data-t="msg.user a">連結</a><span class="quoted" data-t="msg.user .quoted">引</span></div></div><div class="tmsg chat out"><div class="body" data-t="tmsg.out .body">你</div></div>'
  + '<div class="seg"><button class="on" data-t="seg .on">字</button><button data-t="seg button">字</button></div><button class="src-chip on" data-t="src-chip.on">字</button><button class="of-chip" data-t="of-chip">字</button>'
  + '<button class="item active" data-t="item.active">字</button><div class="item yours review"><div class="m" data-t="item.yours.review .m">字</div></div>'
  + ['run', 'wait', 'stuck', 'sched'].map((k) => '<div class="desk ' + k + '"><span class="face" data-t="desk.' + k + ' face">AB</span><span class="tag" data-t="desk.' + k + ' tag">字</span></div>').join('')
  + '<div class="bell"><span class="badge" data-t="bell .badge">3</span></div><div class="trow cols"><span class="sorth"><span class="arr" data-t="sorth .arr">▾</span></span></div>'
  + '<div class="mbar" data-t="mbar"><div class="mfill" data-t="mfill"></div></div><div class="pick-date"><button class="pd-d on" data-t="pd-d.on">5</button></div><button class="cmd sel" data-t="cmd.sel">字</button>'
  + ['wait', 'stuck', 'run'].map((k) => '<div class="lrow ' + k + '"><em data-t="lrow.' + k + ' em">字</em></div>').join('')
  + '<div class="head"><div class="who"><div class="s"><b class="review" data-t="head b.review">字</b></div></div></div><button class="more-btn" data-t="more-btn">⋯</button><div class="reply" data-t="reply">字</div>'
  + '<div class="cm-blk cm-picked" data-t="cm-picked">字</div><div class="rail-p on" data-t="rail-p.on">字</div><button class="turn active" data-t="turn.active">字</button><span class="fchip" data-t="fchip">字</span>'
  + '<div class="peek-note" data-t="peek-note">字</div><div class="composer"><button class="sendbtn" data-t="sendbtn">→</button></div>';
// (in the page: each place's colours, and every custom property of the sheet as the root has it)
function sameRead(html) {
  const box = document.createElement('div'); box.id = 'sameBox';
  box.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; overflow: auto; background: var(--bg)';
  box.innerHTML = html;
  const still = document.createElement('style'); still.textContent = '#sameBox, #sameBox * { transition: none !important; animation: none !important; }'; document.head.append(still);
  document.body.append(box);
  const PROPS = ['color', 'background-color', 'border-top-color', 'border-bottom-color', 'outline-color', 'box-shadow', 'background-image'];
  window.__sameOf = (el) => { const c = getComputedStyle(el), o = {}; for (const k of PROPS) o[k] = c.getPropertyValue(k); return o; };
  const out = {};
  for (const el of box.querySelectorAll('[data-t]')) out[el.dataset.t] = window.__sameOf(el);
  out.body = window.__sameOf(document.body);
  const root = getComputedStyle(document.documentElement), names = new Set();
  for (const sh of document.styleSheets) { try { const walk = (rs) => { for (const r of rs) { if (r.style) for (let i = 0; i < r.style.length; i++) if (r.style[i].startsWith('--')) names.add(r.style[i]); if (r.cssRules) walk(r.cssRules); } }; walk(sh.cssRules); } catch (e) {} }
  out[':root'] = {}; for (const n of [...names].sort()) out[':root'][n] = root.getPropertyValue(n).trim();
  out[':root']['color-scheme'] = root.colorScheme;
  return out;
}
test('the same colours as with the media rules: 40 and more places, value by value, light and dark (and hovered)', async (t) => {
  const OLD = process.env.SB_THEME_OLD ? fs.readFileSync(process.env.SB_THEME_OLD, 'utf8') : asMedia(PAGE);
  assert.ok(!process.env.SB_THEME_OLD ? styleOf(OLD).split('prefers-color-scheme').length > 14 : true, 'written back as media');
  await browse(t, async (browser) => {
    const bad = []; let n = 0, places = 0;
    // (the page before had its own 淺色／深色 through the media; written back, 跟系統 only)
    const runs = [['system', 'light'], ['system', 'dark']].concat(process.env.SB_THEME_OLD ? [['dark', 'light'], ['light', 'dark']] : []);
    for (const [mode, system] of runs) {
      const read = async (html) => open(browser, { page: html, store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass: false }) }, system, extra: [sameRead, SAME_AT], drive: async (p) => {
        const out = {}, hs = p.locator('#sameBox [data-h]');
        for (let i = 0, k = await hs.count(); i < k; i++) { const h = hs.nth(i); await h.hover({ force: true, timeout: 3000 }); const v = await h.evaluate((el) => [el.dataset.t, window.__sameOf(el)]); out[v[0] + ' (hover)'] = v[1]; }
        await p.mouse.move(0, 0);
        return out;
      } });
      const a = await read(PAGE), b = await read(OLD);
      const A = Object.assign({}, a.extra, a.driven), B = Object.assign({}, b.extra, b.driven), k = mode + ' with the system ' + system;
      places = Math.max(places, Object.keys(A).length - 1);
      for (const place of new Set(Object.keys(A).concat(Object.keys(B)))) {
        for (const prop of new Set(Object.keys(A[place] || {}).concat(Object.keys(B[place] || {})))) {
          n++;
          const x = (A[place] || {})[prop], y = (B[place] || {})[prop];
          if (x !== y) bad.push(k + ': ' + place + ' ' + prop + ': ' + x + ' (now) / ' + y + ' (media)');
        }
      }
      for (const s of [a, b]) if (s.errors.length) bad.push(k + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    t.diagnostic('compared ' + n + ' values, ' + places + ' places, ' + bad.length + ' different');
    assert.ok(places >= 40, 'places: ' + places);
    assert.deepStrictEqual(bad, []);
  });
});

// ── the 輔色 alone changed by someone whose board still keeps a look from before 0.58.0 (skin c, the dark one): that look
// is written over then too, with what it was carried over to - not carried over again and again ──
test('a look from before 0.58.0 still on the board (skin c), the 輔色 alone changed: the board then keeps skin \'\' and 深色, and opens 深色 again', async (t) => {
  const kept = { skin: 'c' }; let posts = 0;
  const api = {
    '/api/config': (method, body) => {
      if (method === 'GET') return { config: { autoContinue: false, autoRestore: false, pickerStartDir: '' }, file: '', keepAlive: false, keepAliveEvery: 5, autoStart: false, autoStartFile: '', notify: {}, notifyOwnChain: false, prefs: boardPrefs(kept), remote: {}, showFork: false, httpsUrl: '', autoHideDays: 0 };
      posts++; Object.assign(kept, body); return { prefs: boardPrefs(kept) };
    },
  };
  await browse(t, async (browser) => {
    const s = await open(browser, { system: 'light', api, extra: [async (prefsNow) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      features.prefs = prefsNow; syncLook(prefsNow);   // (what the board sends on each round, as it comes in)
      const was = LOOK.mode;
      drawSettings().catch(() => {});
      let b = null;
      for (let i = 0; i < 50 && !b; i++) { await wait(100); b = document.querySelector('.accents button[data-c="#2563EB"]'); }
      if (!b) return { none: true };
      b.click(); await wait(800);
      return { was, mode: LOOK.mode, accent: localStorage.getItem('sb.accent') };
    }, boardPrefs(kept)] });
    assert.ok(!s.extra.none, 'the 輔色 buttons are in the settings');
    assert.deepStrictEqual(s.errors, []);
    assert.strictEqual(s.extra.was, 'dark', 'skin c carried over to 深色');
    assert.strictEqual(s.extra.accent, '#2563EB', 'the 輔色 kept in this browser');
    assert.strictEqual(kept.skin, '', 'the old look cleared on the board (sent ' + posts + ' times: ' + JSON.stringify(kept) + ')');
    assert.strictEqual(kept.mode, 'dark', 'and 深色 kept by the board with it');
    assert.strictEqual(kept.glass, false);
    // opened again, in a browser with nothing kept: 深色, from what the board keeps now
    const again = await open(browser, { system: 'light', extra: [async (prefsNow) => { features.prefs = prefsNow; syncLook(prefsNow); return { mode: LOOK.mode, scheme: document.documentElement.getAttribute('data-scheme') }; }, boardPrefs(kept)] });
    assert.deepStrictEqual(again.extra, { mode: 'dark', scheme: 'dark' });
  });
});

// ── everything with words on it that is the 輔色, or mixed from it (buttons and their hover, selected chips and rows,
// washes, the war room's first figure), with the most extreme 輔色 the wheel gives ──
const ON_ACCENT = '<button class="btn" data-t="btn" data-h="1">按鈕</button><button class="btn primary" data-t="btn.primary" data-h="1">主要</button>'
  + '<div class="pick-date"><button class="pd-nav" data-t="pd-nav" data-h="1">‹</button><button class="pd-d on" data-t="pd-d.on">5</button></div>'
  + '<button class="src-chip on" data-t="src-chip.on">字</button><button class="of-chip" data-t="of-chip" data-h="1">字</button><button class="of-chip on" data-t="of-chip.on">字</button>'
  + '<div class="room-head"><button data-t="room-head button" data-h="1">字</button><button class="fit" data-t="room-head .fit" data-h="1">字</button></div>'
  + '<div class="seg"><button class="on" data-t="seg .on">字</button></div><button class="when-custom on" data-t="when-custom.on">字</button>'
  + '<div class="wd"><button class="on" data-t="wd .on">一</button></div><div class="md"><button class="on" data-t="md .on">1</button></div>'
  + '<div class="tb-row"><a class="lnk" data-t="tb-row .lnk" data-h="1">字</a></div><div class="msg"><div class="tw"><button class="tcopy" data-t="tcopy" data-h="1">複製</button></div></div>'
  + '<button class="modelbtn" data-t="modelbtn">字</button><div class="voice-marks"><span class="vm-chip meant" data-t="vm-chip.meant">字</span></div>'
  + '<div class="reply" data-t="reply">字</div><div class="quoted" data-t="quoted">字</div><button class="upd-fab" data-t="upd-fab" data-h="1">有新版本</button>'
  + '<button class="more-btn" data-t="more-btn" data-h="1">⋯</button><button class="more-btn more-face" data-t="more-face" data-h="1">字</button>'
  + '<div class="ofc"><button class="of-chip on" data-t="#ofChips .of-chip.on">字</button></div><div class="tabs"><button class="btn on" data-t="tabs .btn.on">字</button></div>'
  + '<div class="war"><div><div class="kpi" data-t="kpi:first-child">12<span class="kdelta" data-t="kpi:first-child .kdelta">+3%</span></div><div class="kpi"><span class="kdelta" data-t="war .kdelta">+3%</span></div></div><div class="mtab" aria-selected="true" data-t="war .mtab">字</div></div>'
  + '<ol class="cw-steps"><li class="cw-step"><span class="n" data-t="cw-step .n">1</span></li><li class="cw-step on"><span class="n" data-t="cw-step.on .n">2</span></li></ol>'
  + '<div class="cw-none" data-t="cw-none">字</div><div class="cw-sum" data-t="cw-sum">字</div>'
  + '<div class="pl-page"><div class="pl-h"><button class="btn" data-t="pl-h .btn" data-h="1">字</button></div><div class="pl-acts"><button class="btn" data-t="pl-acts .btn" data-h="1">字</button></div></div>'
  + '<div class="loads"><div class="lm-form"><button class="btn" data-t="lm-form .btn" data-h="1">字</button></div></div><div class="sc-acts"><button class="btn" data-t="sc-acts .btn" data-h="1">字</button></div>'
  + '<div class="home-cap"><button data-t="home-cap button" data-h="1">字</button></div><button class="cmd sel" data-t="cmd.sel">字</button><button class="item active" data-t="item.active">字</button>'
  + '<div class="tmsg pick on" data-t="tmsg.pick.on">字</div><div class="thr"><span class="tag" data-t="thr .tag">字</span></div><span class="fchip" data-t="fchip">字</span>'
  + '<div class="rail-p on" data-t="rail-p.on">字</div><button class="turn active" data-t="turn.active">字</button><button class="mc-p go" data-t="mc-p.go" data-h="1">字</button>'
  + '<div class="prop empty" data-t="prop.empty">字</div><div class="cmp"><span class="cmp-kind has" data-t="cmp-kind.has">字</span></div>'
  // (not the phone's tab bar: its rules are for a phone's width only - at this one its button is the browser's own; the same
  // words-on-a-selected-row pair is measured in item.active and tmsg.pick.on)
  + '<div class="peek-body"><pre class="code"><span class="cl hit" data-t="cl.hit">字</span><span class="cl picked" data-t="cl.picked">字</span></pre></div><pre class="diff"><span class="dl picked" data-t="dl.picked">字</span></pre>'
  + '<div class="cm-blk cm-picked" data-t="cm-picked">字</div>';
// (in the page: the two places it is laid - the page and the side - over all else, so the mouse reaches it; and
// __measure(el): its words against each colour under it, a gradient's every stop counted)
function setUpAccent(html) {
  const box = document.createElement('div'); box.id = 'accentBox';
  box.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; overflow: auto; background: var(--bg)';
  box.innerHTML = '<div data-w="the page" style="background: var(--bg); padding: 8px">' + html + '</div><div data-w="the side" class="side-like" style="background: var(--side); padding: 8px">' + html.replace(/ data-h="1"/g, '') + '</div>';
  for (const o of box.querySelectorAll('.ofc')) o.id = 'ofChips';
  // (no easing between colours: a hover read straight after the mouse is on it is its own colour, not the one it eases from)
  const still = document.createElement('style'); still.textContent = '#accentBox, #accentBox * { transition: none !important; animation: none !important; }'; document.head.append(still);
  document.body.append(box);
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const px = (layers) => { cx.globalCompositeOperation = 'copy'; cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, 1, 1); cx.globalCompositeOperation = 'source-over'; for (const c of layers) { cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } return Array.from(cx.getImageData(0, 0, 1, 1).data).slice(0, 3); };
  const clear = (b) => !b || b === 'transparent' || /^rgba\(.*,\s*0\)$/.test(b);
  const STOP = /(rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|#[0-9a-f]{3,8}\b)/gi;
  window.__measure = (el) => {
    // the layers from the page down to the element: each a colour, or a gradient's stops (one of them at a time)
    const levels = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e), lv = [];
      if (!clear(cs.backgroundColor)) lv.push([cs.backgroundColor]);
      if (/gradient/.test(cs.backgroundImage) && e !== document.body && e !== document.documentElement) lv.push((cs.backgroundImage.match(STOP) || []).filter((c) => !clear(c)));
      levels.unshift(...lv);
    }
    let stacks = [[]];
    for (const lv of levels) stacks = stacks.flatMap((st) => lv.map((c) => st.concat(c)));
    const ink = getComputedStyle(el).color;
    return stacks.slice(0, 16).map((st) => ({ fg: px(st.concat(ink)), bg: px(st) }));
  };
  return Array.from(box.querySelectorAll('[data-t]')).map((el) => ({ what: el.dataset.t + ' on ' + el.closest('[data-w]').dataset.w, m: window.__measure(el) }));
}
const PICKS = ['#FFFF00', '#FFFFFF', '#00FFFF', '#000000', '#FF0000', '#0000FF'];
test('the 輔色 at its extremes (wheel): words on it and on what is mixed from it 7:1 - buttons, their hover, chips, washes - light and dark, with and without glass', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], lows = {}; let n = 0;
    const low = (k, r, nm) => { if (!lows[k] || r < lows[k][0]) lows[k] = [r, nm]; };
    for (const acc of PICKS) for (const mode of ['light', 'dark']) for (const glass of [false, true]) {
      const name = acc + ' ' + (mode === 'dark' ? '深色' : '淺色') + (glass ? ' 毛玻璃' : '');
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass }), 'sb.accent': acc }, system: mode, extra: [setUpAccent, ON_ACCENT], drive: async (p) => {
        // the hover: the mouse on each, its colours read while it is there
        const out = [], hs = p.locator('#accentBox [data-h]');
        for (let i = 0, k = await hs.count(); i < k; i++) {
          const h = hs.nth(i);
          if (!(await h.isVisible())) continue;
          await h.hover({ force: true, timeout: 3000 });
          out.push(await h.evaluate((el) => ({ what: el.dataset.t + ' (hover)', m: window.__measure(el) })));
        }
        await p.mouse.move(0, 0);
        return out;
      } });
      for (const x of s.extra.concat(s.driven)) for (const m of x.m) { n++; const r = ratio(m.fg, m.bg); low(x.what.replace(/ on the (page|side)$/, ''), r, name); if (r < 7) bad.push(name + ': ' + x.what + ' ' + r.toFixed(2)); }
      if (s.driven.length < 15) bad.push(name + ': only ' + s.driven.length + ' hovered');
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    const sorted = Object.entries(lows).sort((a, b) => a[1][0] - b[1][0]);
    for (const [k, [r, nm]] of sorted.slice(0, 12)) t.diagnostic('lowest ' + k + ': ' + r.toFixed(2) + ' (' + nm + ')');
    assert.ok(n >= 2500, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});

test('the wheel turned and left without a change, then a 主題色 kept: the next wheel change, not kept, goes back to that one', async (t) => {
  // the board: the first change kept (its settings answered), every later one not (no answer)
  let posts = 0;
  const kept = { mode: 'light', ground: '#F7F1E4', glass: false, skin: '' };
  const api = {
    '/api/config': (method, body) => {
      if (method === 'GET') return { config: { autoContinue: false, autoRestore: false, pickerStartDir: '' }, file: '', keepAlive: false, keepAliveEvery: 5, autoStart: false, autoStartFile: '', notify: {}, notifyOwnChain: false, prefs: boardPrefs({}), remote: {}, showFork: false, httpsUrl: '', autoHideDays: 0 };
      if (++posts > 1) return null;
      Object.assign(kept, body); return { prefs: boardPrefs(kept) };
    },
  };
  await browse(t, async (browser) => {
    const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode: 'light', ground: '#F7F1E4', glass: false }) }, system: 'light', api, extra: [async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      drawSettings().catch(() => {});
      let pick = null;
      for (let i = 0; i < 50 && !pick; i++) { await wait(100); pick = document.querySelector('.skins label.own input'); }
      if (!pick) return { none: true };
      const turn = (v) => { pick.value = v; pick.dispatchEvent(new Event('input', { bubbles: true })); };
      turn('#3355ff');                                                   // turned, and the wheel closed without a change
      document.querySelector('.skins button[data-g="#EEF4E2"]').click();  // 奶綠, kept by the board
      await wait(600);
      const keptNow = LOOK.ground;
      turn('#ff0000'); pick.dispatchEvent(new Event('change', { bubbles: true }));   // a new change, not kept
      await wait(600);
      return { keptNow, after: LOOK.ground };
    }] });
    assert.ok(!s.extra.none, 'the wheel is in the settings');
    assert.strictEqual(s.extra.keptNow, '#EEF4E2', '奶綠 kept');
    assert.strictEqual(posts, 2, 'two changes sent');
    assert.strictEqual(s.extra.after, '#EEF4E2', 'not kept: back to the 主題色 kept just before (奶綠), not the one from before the first turn');
  });
});

// ── marks drawn on the 輔色 or in it - a check box's tick and line, a round choice's dot, a switch on and off: 3 to 1
// (WCAG 1.4.11) against what they are drawn on, with the most extreme 輔色 the wheel gives ──
function marksIn() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const px = (layers) => { cx.globalCompositeOperation = 'copy'; cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, 1, 1); cx.globalCompositeOperation = 'source-over'; for (const c of layers) { cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } return Array.from(cx.getImageData(0, 0, 1, 1).data).slice(0, 3); };
  const clear = (b) => !b || b === 'transparent' || /^rgba\(.*,\s*0\)$/.test(b);
  const under = (el) => { const ls = []; for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (!clear(b)) ls.unshift(b); } return ls; };
  // the colour a picture's lines are drawn in (the svg as the browser has it)
  const stroke = (img) => { const m = /url\("data:image\/svg\+xml,([^"]*)"\)/.exec(img); if (!m) return null; const svg = decodeURIComponent(m[1]); const s = /stroke='([^']+)'/.exec(svg); return s ? s[1] : null; };
  const out = [];
  for (const [wn, wbg] of [['the page', 'var(--bg)'], ['the side', 'var(--side)']]) {
    const w = document.createElement('div'); w.style.background = wbg;
    w.innerHTML = '<input type="checkbox" checked data-t="check box, ticked"><input type="checkbox" data-ind="1" data-t="check box, part"><input type="radio" checked data-t="round choice"><button class="sw" data-t="switch off"></button><button class="sw on" data-t="switch on"></button><label class="switch"><input type="checkbox" checked data-t="setting switch, ticked"><span>字</span></label>';
    document.body.append(w);
    for (const el of w.querySelectorAll('[data-ind]')) el.indeterminate = true;
    for (const el of w.querySelectorAll('[data-t]')) {
      const cs = getComputedStyle(el), round = under(el.parentElement), box = round.concat(cs.backgroundColor);
      const what = el.dataset.t + ' on ' + wn;
      if (el.type === 'checkbox') {
        out.push({ what: what + ': its mark', a: px(box.concat(stroke(cs.backgroundImage) || 'transparent')), b: px(box), mark: stroke(cs.backgroundImage) });
        out.push({ what: what + ': the box against what is round it', a: px(box), b: px(round) });
      } else if (el.type === 'radio') {
        const dot = (cs.backgroundImage.match(/(rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\))/) || [])[0];
        out.push({ what: what + ': its dot', a: px(box.concat(dot || 'transparent')), b: px(box) });
      } else {
        const knob = getComputedStyle(el, '::after').backgroundColor;
        out.push({ what: what + ': its knob', a: px(box.concat(knob)), b: px(box) });
        out.push({ what: what + ': the track against what is round it', a: px(box), b: px(round) });
      }
    }
    w.remove();
  }
  return out;
}
test('the 輔色 at its extremes: marks on it 3:1 - a check box ticked and part-ticked, a round choice, a switch on and off - light and dark, with and without glass', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], lows = {}; let n = 0;
    for (const acc of PICKS) for (const mode of ['light', 'dark']) for (const glass of [false, true]) {
      const name = acc + ' ' + (mode === 'dark' ? '深色' : '淺色') + (glass ? ' 毛玻璃' : '');
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass }), 'sb.accent': acc }, system: mode, extra: [marksIn] });
      for (const x of s.extra) {
        n++; const r = ratio(x.a, x.b), k = x.what.replace(/ on the (page|side)/, '');
        if (!lows[k] || r < lows[k][0]) lows[k] = [r, name];
        if (r < 3) bad.push(name + ': ' + x.what + ' ' + r.toFixed(2) + (x.mark ? ' (' + x.mark + ')' : ''));
      }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    for (const k in lows) t.diagnostic('lowest ' + k + ': ' + lows[k][0].toFixed(2) + ' (' + lows[k][1] + ')');
    assert.ok(n >= 24 * 18, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});

// ── a filled control told from what it is on (DESIGN.md: 按鈕一定要有底色，不可跟背景同色): its fill at least 1.15 to 1
// against the page and the side it sits on, its hover 1.15 too and 1.1 from the button itself - with a 輔色 that is the
// ground's own colour or near it, and the far ones ──
const CTRLS = '<button class="btn" data-t="btn" data-h="1">按鈕</button><button class="btn primary" data-t="btn.primary">主要</button>'
  + '<button class="of-chip" data-t="of-chip" data-h="1">字</button><button class="more-btn more-face" data-t="more-face" data-h="1">字</button>'
  + '<button class="more-btn" data-t="more-btn (grey)" data-h="1">⋯</button><button class="pt-back" data-t="pt-back (grey)">← 返回</button>'
  + '<button class="item active" data-t="item.active (selected row)">字</button><div class="tmsg pick on" data-t="tmsg.pick.on (selected)">字</div><div class="thr"><span class="tag" data-t="thr .tag (chip)">字</span></div>'
  + '<div class="msg user"><div data-t="your message">字</div></div><div class="fit-thread"><div class="msg user" data-t="your question">字</div></div>'
  + '<input type="checkbox" checked data-t="check box, ticked"><button class="sw on" data-t="switch on"></button><button class="sw" data-t="switch off"></button>';
function ctrlIn(html) {
  const box = document.createElement('div'); box.id = 'ctrlBox';
  box.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; overflow: auto; background: var(--bg)';
  box.innerHTML = '<div data-w="the page" style="background: var(--bg); padding: 8px">' + html + '</div><div data-w="the side" style="background: var(--side); padding: 8px">' + html.replace(/ data-h="1"/g, '') + '</div>';
  const still = document.createElement('style'); still.textContent = '#ctrlBox, #ctrlBox * { transition: none !important; animation: none !important; }'; document.head.append(still);
  document.body.append(box);
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const px = (layers) => { cx.globalCompositeOperation = 'copy'; cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, 1, 1); cx.globalCompositeOperation = 'source-over'; for (const c of layers) { cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } return Array.from(cx.getImageData(0, 0, 1, 1).data).slice(0, 3); };
  const clear = (b) => !b || b === 'transparent' || /^rgba\(.*,\s*0\)$/.test(b);
  const stack = (el) => { const ls = []; for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (!clear(b)) ls.unshift(b); } return ls; };
  // its fill, and what is round it (the nearest box with a fill of its own, the page or the side)
  window.__fillOf = (el) => ({ fill: px(stack(el)), round: px(stack(el.closest('[data-w]'))) });
  return Array.from(box.querySelectorAll('[data-t]')).map((el) => Object.assign({ what: el.dataset.t + ' on ' + el.closest('[data-w]').dataset.w }, window.__fillOf(el)));
}
test('a filled control is never the colour of what it is on: 1.15 to 1 (a hover 1.15, and 1.1 from the button), with a 輔色 at or near the ground', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], lows = {}; let n = 0;
    const low = (k, r, nm) => { if (!lows[k] || r < lows[k][0]) lows[k] = [r, nm]; };
    for (const [gn, g] of [['純白', '#F7F7F5'], ['奶白', '#F7F1E4'], ['灰', '#EEF1F5']]) for (const acc of ['#FFFFFF', '#F8F8F8', '#FFFF00', '#000000']) for (const mode of ['light', 'dark']) for (const glass of [false, true]) {
      const name = gn + ' ' + acc + ' ' + (mode === 'dark' ? '深色' : '淺色') + (glass ? ' 毛玻璃' : '');
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: g, glass }), 'sb.accent': acc }, system: mode, extra: [ctrlIn, CTRLS], drive: async (p) => {
        const out = [], hs = p.locator('#ctrlBox [data-h]');
        for (let i = 0, k = await hs.count(); i < k; i++) {
          const h = hs.nth(i);
          const before = await h.evaluate((el) => window.__fillOf(el));
          await h.hover({ force: true, timeout: 3000 });
          out.push(Object.assign({ what: (await h.getAttribute('data-t')) + ' (hover)', normal: before.fill }, await h.evaluate((el) => window.__fillOf(el))));
        }
        await p.mouse.move(0, 0);
        return out;
      } });
      for (const x of s.extra.concat(s.driven)) {
        n++; const r = ratio(x.fill, x.round), k = x.what.replace(/ on the (page|side)$/, '');
        low(k, r, name); if (r < 1.15) bad.push(name + ': ' + x.what + ' ' + r.toFixed(3) + ' against what is round it');
        if (x.normal) { const rh = ratio(x.fill, x.normal); low(k + ' vs the button', rh, name); if (rh < 1.1) bad.push(name + ': ' + x.what + ' ' + rh.toFixed(3) + ' from the button itself'); }
      }
      if (s.driven.length < 4) bad.push(name + ': only ' + s.driven.length + ' hovered');
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    for (const [k, [r, nm]] of Object.entries(lows).sort((a, b) => a[1][0] - b[1][0])) t.diagnostic('lowest ' + k + ': ' + r.toFixed(3) + ' (' + nm + ')');
    assert.ok(n >= 48 * 30, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});

// ── the look's saves in one queue: one request in flight at a time, a newer change taking the place of one not yet sent,
// a failure going back only when it was the newest, to what the board last kept ──
// a board that answers the look's changes as told - plan[i]: [ms, kept or not] for the i-th one sent - and keeps a change
// when its answer goes out (as a board does: the request that finishes last is what it keeps)
function lookBoard(plan) {
  const b = { kept: { mode: 'light', ground: '#F7F1E4', glass: false, skin: '' }, sent: [], flying: 0, most: 0 };
  b.api = {
    '/api/config': async (method, body) => {
      if (method === 'GET') return { config: { autoContinue: false, autoRestore: false, pickerStartDir: '' }, file: '', keepAlive: false, keepAliveEvery: 5, autoStart: false, autoStartFile: '', notify: {}, notifyOwnChain: false, prefs: boardPrefs(b.kept), remote: {}, showFork: false, httpsUrl: '', autoHideDays: 0 };
      const [ms, ok] = plan[b.sent.length] || [50, true];
      b.sent.push(body); b.flying++; b.most = Math.max(b.most, b.flying);
      await (ms === Infinity ? new Promise(() => {}) : new Promise((r) => setTimeout(r, ms)));   // (Infinity: never answered)
      b.flying--;
      if (!ok) return null;
      Object.assign(b.kept, body); return { prefs: boardPrefs(b.kept) };
    },
  };
  return b;
}
const LIGHT = { mode: 'light', ground: '#F7F1E4', glass: false };
async function lookRun(browser, plan, steps, arg) {
  const b = lookBoard(plan);
  const s = await open(browser, { store: { 'sb.look': JSON.stringify(LIGHT) }, system: 'light', api: b.api, extra: [steps, arg] });
  return [b, s];
}
const asSent = (look) => ({ mode: look.mode, ground: look.ground, glass: look.glass, skin: '' });
test('the look saved: an earlier change failing late does not take back a later one kept - the page and the board end with the later', async (t) => {
  await browse(t, async (browser) => {
    const [b, s] = await lookRun(browser, [[600, false], [50, true]], async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      const a = saveLook({ mode: 'dark' }); await wait(20);
      const c = saveLook({ ground: '#EEF4E2' });
      const r = await Promise.all([a, c]); await wait(100);
      return { r, look: LOOK, stored: JSON.parse(localStorage.getItem('sb.look')), scheme: document.documentElement.getAttribute('data-scheme') };
    });
    const want = { mode: 'dark', ground: '#EEF4E2', glass: false };
    assert.deepStrictEqual(s.errors, []);
    assert.deepStrictEqual(b.kept, asSent(want), 'the board');
    assert.deepStrictEqual(s.extra.look, want, 'the page');
    assert.deepStrictEqual(s.extra.stored, want, 'this browser\'s copy');
    assert.strictEqual(s.extra.scheme, 'dark');
  });
});
test('the look saved: two changes - the second sent only once the first is answered, the board keeping the newest', async (t) => {
  await browse(t, async (browser) => {
    // (the first takes long, the second would be quick: sent together, the first would finish last and be kept)
    const [b, s] = await lookRun(browser, [[600, true], [100, true]], async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      const a = saveLook({ mode: 'dark' }); await wait(20);
      const c = saveLook({ ground: '#EEF4E2' });
      await Promise.all([a, c]); await wait(100);
      return { look: LOOK };
    });
    const want = { mode: 'dark', ground: '#EEF4E2', glass: false };
    assert.deepStrictEqual(s.errors, []);
    assert.strictEqual(b.most, 1, 'one request in flight at a time');
    assert.deepStrictEqual(b.sent, [{ mode: 'dark', skin: '' }, { ground: '#EEF4E2', skin: '' }], 'sent in the order made, each with what it changed');
    assert.deepStrictEqual(b.kept, asSent(want), 'the board keeps the newest');
    assert.deepStrictEqual(s.extra.look, want);
  });
});
test('the look saved: the one change failing goes back to what the board last kept - not to the look just before it, never kept', async (t) => {
  await browse(t, async (browser) => {
    const [b, s] = await lookRun(browser, [[50, true], [50, false]], async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      await saveLook({ ground: '#EEF4E2' });   // 奶綠, kept
      // the wheel turned (as its input does: shown, not sent), then 深色 picked - and not kept
      holdLook(); LOOK = lookOf(Object.assign({}, LOOK, { ground: '#3355FF' })); applyTheme();
      const r = await saveLook({ mode: 'dark' }); await wait(50);
      return { r, look: LOOK, stored: JSON.parse(localStorage.getItem('sb.look')), scheme: document.documentElement.getAttribute('data-scheme') };
    });
    const want = { mode: 'light', ground: '#EEF4E2', glass: false };
    assert.strictEqual(b.sent.length, 2);
    assert.strictEqual(s.extra.r, false, 'said not kept');
    assert.deepStrictEqual(b.kept, asSent(want), 'the board');
    assert.deepStrictEqual(s.extra.look, want, 'the page back to what the board keeps');
    assert.deepStrictEqual(s.extra.stored, want, 'and this browser\'s copy');
    assert.strictEqual(s.extra.scheme, 'light');
  });
});
test('the look saved: five changes at once - two requests at most, the fifth kept, by the board and the page', async (t) => {
  await browse(t, async (browser) => {
    const G = ['#FBF3D3', '#EEF4E2', '#F7F7F5', '#3355FF', '#EEF1F5'];
    const [b, s] = await lookRun(browser, G.map(() => [300, true]), async (G2) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      const all = G2.map((g) => saveLook({ ground: g }));
      const r = await Promise.all(all); await wait(100);
      return { r, look: LOOK };
    }, G);
    assert.ok(b.sent.length <= 2, b.sent.length + ' sent');
    assert.strictEqual(b.sent[b.sent.length - 1].ground, G[4], 'the last sent is the fifth');
    assert.strictEqual(b.kept.ground, G[4]);
    assert.strictEqual(s.extra.look.ground, G[4]);
    assert.deepStrictEqual(s.extra.r, [true, true, true, true, true], 'each answered as kept');
  });
});

// ── the look changed before the board has first answered (its settings come with the first round, /api/sessions): shown
// at once, sent only once the board has said what it keeps - a look from before 0.58.0 there (skin c: dark) carried over
// first, the change laid on it ──
const TOK = 'ab'.repeat(24);
function slowBoard(plan, prefs0, ms) {
  const b = lookBoard(plan); b.kept = Object.assign({}, prefs0); b.said = 0;
  b.api['/api/sessions'] = async () => { await new Promise((r) => setTimeout(r, ms)); if (!b.said) b.said = Date.now(); return { sessions: [], features: { prefs: boardPrefs(b.kept) }, noticeOpen: 0, schedNotices: 0 }; };
  return b;
}
async function pickEarly() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  drawSettings().catch(() => {});
  let g = null;
  for (let i = 0; i < 20 && !g; i++) { await wait(50); g = document.querySelector('.skins button[data-g="#EEF4E2"]'); }
  if (!g) return { none: true };
  g.click();   // 奶綠, before the board has answered
  const early = { look: LOOK, scheme: document.documentElement.getAttribute('data-scheme'), at: Date.now() };
  await wait(2600);
  return { early, look: LOOK, stored: JSON.parse(localStorage.getItem('sb.look')), scheme: document.documentElement.getAttribute('data-scheme') };
}
test('the look changed before the board first answers (skin c kept there): shown at once, then sent as the board\'s look carried over (深色) with the change on it - not 跟系統', async (t) => {
  await browse(t, async (browser) => {
    const b = slowBoard([[50, true]], { skin: 'c' }, 1500);
    const s = await open(browser, { store: { 'sb.token': TOK }, system: 'light', api: b.api, extra: [pickEarly] });
    assert.ok(!s.extra.none, 'the 主題色 buttons are in the settings');
    assert.strictEqual(s.extra.early.look.ground, '#EEF4E2', 'shown at once');
    assert.ok(b.said > 0, 'the board answered its first round');
    assert.strictEqual(b.sent.length, 1, 'sent once: ' + JSON.stringify(b.sent));
    assert.deepStrictEqual(b.sent[0], { mode: 'dark', ground: '#EEF4E2', glass: false, skin: '' }, 'the board\'s look carried over, the change on it');
    assert.deepStrictEqual(b.kept, { mode: 'dark', ground: '#EEF4E2', glass: false, skin: '' });
    const want = { mode: 'dark', ground: '#EEF4E2', glass: false };
    assert.deepStrictEqual(s.extra.look, want, 'the page');
    assert.deepStrictEqual(s.extra.stored, want, 'this browser\'s copy');
    assert.strictEqual(s.extra.scheme, 'dark');
    assert.deepStrictEqual(s.errors, []);
  });
});
test('the look changed before the board first answers, then not kept: back to the board\'s look carried over (深色, its 主題色) - not this browser\'s default', async (t) => {
  await browse(t, async (browser) => {
    const b = slowBoard([[50, false]], { skin: 'c' }, 1500);
    const s = await open(browser, { store: { 'sb.token': TOK }, system: 'light', api: b.api, extra: [pickEarly] });
    assert.ok(!s.extra.none, 'the 主題色 buttons are in the settings');
    assert.ok(b.sent.length >= 1 && b.sent.every((x) => x.mode === 'dark'), 'what was sent: ' + JSON.stringify(b.sent));
    assert.deepStrictEqual(b.kept, { skin: 'c' }, 'nothing kept by the board');
    const want = { mode: 'dark', ground: '#F7F1E4', glass: false };
    assert.deepStrictEqual(s.extra.look, want, 'the page');
    assert.deepStrictEqual(s.extra.stored, want, 'this browser\'s copy');
    assert.strictEqual(s.extra.scheme, 'dark');
  });
});
// (round 9 of 0.58.0) only the 輔色 changed before the board first answers - through its button in the settings, which is
// there and can be pressed then (checked: shown, not disabled, on top) - and the board keeps skin c: once it answers, the
// old look is cleared, its look carried over (深色) sent once with it
test('only the 輔色 changed before the board first answers (skin c kept there): then sent once as 深色 with skin \'\' - the old look cleared', async (t) => {
  await browse(t, async (browser) => {
    const b = slowBoard([[50, true]], { skin: 'c' }, 1500);
    const s = await open(browser, { store: { 'sb.token': TOK }, system: 'light', api: b.api, extra: [async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      drawSettings().catch(() => {});
      let a = null;
      for (let i = 0; i < 20 && !a; i++) { await wait(50); a = document.querySelector('.accents button[data-c="#2563EB"]'); }
      if (!a) return { none: true };
      a.scrollIntoView({ block: 'center' });
      const r = a.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const usable = { shown: r.width > 0 && r.height > 0, disabled: a.disabled, onTop: !!hit && (hit === a || a.contains(hit)), boardSaid: lookBoardSaid };
      a.click();
      const early = { mode: LOOK.mode, accent: localStorage.getItem('sb.accent'), at: Date.now() };
      await wait(2600);
      return { usable, early, look: LOOK, scheme: document.documentElement.getAttribute('data-scheme') };
    }] });
    assert.ok(!s.extra.none, 'the 輔色 buttons are in the settings');
    assert.deepStrictEqual(s.extra.usable, { shown: true, disabled: false, onTop: true, boardSaid: false }, 'the 輔色 button can be pressed before the board has answered');
    assert.strictEqual(s.extra.early.accent, '#2563EB', 'the 輔色 kept in this browser at once');
    assert.ok(b.said > 0 && b.said >= s.extra.early.at - 50, 'the board answered its first round after the 輔色 was changed');
    assert.deepStrictEqual(b.sent, [{ mode: 'dark', ground: '#F7F1E4', glass: false, skin: '' }], 'sent once, after the board answered: its look carried over, the old one cleared');
    assert.deepStrictEqual(b.kept, { mode: 'dark', ground: '#F7F1E4', glass: false, skin: '' });
    assert.strictEqual(s.extra.look.mode, 'dark');
    assert.strictEqual(s.extra.scheme, 'dark');
    assert.deepStrictEqual(s.errors, []);
  });
});
// (round 10 of 0.58.0) the board keeps the new fields, then a tab of 0.57.0 still open writes skin e (and skinPhone c) back:
// the old skin is not read where any new field is - no 毛玻璃, not 深色, on a computer and on a phone, at the board's
// round and opened again - and the 輔色 changed then sends nothing (nothing to clear)
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
test('the new fields kept, then skin e / skinPhone c written back by an old tab: still no 毛玻璃, not 深色 (computer and phone, at the round and opened again); the 輔色 then sends nothing', async (t) => {
  await browse(t, async (browser) => {
    for (const [who, ua] of [['電腦', undefined], ['手機', PHONE_UA]]) {
      const b = lookBoard([]);
      b.kept = { mode: 'system', glass: false, skin: '', modePhone: 'system', glassPhone: false, skinPhone: '' };
      Object.assign(b.kept, { skin: 'e', skinPhone: 'c' });   // (what the old tab's POST leaves: the board merges field by field)
      const s = await open(browser, { system: 'light', ua, api: b.api, extra: [async (prefsNow) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        features.prefs = prefsNow; syncLook(prefsNow); syncLook(prefsNow);   // (the board's rounds, as they come in)
        const seen = { look: LOOK, glassOn: document.documentElement.hasAttribute('data-glass'), scheme: document.documentElement.getAttribute('data-scheme') };
        drawSettings().catch(() => {});
        let a = null;
        for (let i = 0; i < 30 && !a; i++) { await wait(100); a = document.querySelector('.accents button[data-c="#2563EB"]'); }
        if (!a) return { none: true };
        a.click(); await wait(800);
        return Object.assign(seen, { copy: JSON.parse(localStorage.getItem(isPhone() ? 'sb.lookPhone' : 'sb.look') || 'null') });
      }, boardPrefs(b.kept)] });
      assert.ok(!s.extra.none, who + ': the 輔色 buttons are in the settings');
      assert.deepStrictEqual(s.errors, [], who);
      assert.deepStrictEqual(s.extra.look, { mode: 'system', ground: '#F7F1E4', glass: false }, who + ': the board\'s new fields, the old skin not read');
      assert.strictEqual(s.extra.glassOn, false, who + ': no 毛玻璃');
      assert.strictEqual(s.extra.scheme, 'light', who + ': not 深色');
      assert.deepStrictEqual(b.sent, [], who + ': the 輔色 changed sends nothing');
      // opened again (an old skin of this browser's still there too, and the copy the page left, if any), the board's round come
      const store = { 'sb.skin': 'e', 'sb.skinPhone': 'c' }; if (s.extra.copy) { store['sb.look'] = JSON.stringify(s.extra.copy); store['sb.lookPhone'] = store['sb.look']; }
      const again = await open(browser, { system: 'light', ua, store, api: b.api, extra: [(prefsNow) => { features.prefs = prefsNow; syncLook(prefsNow); return { look: LOOK, glassOn: document.documentElement.hasAttribute('data-glass'), scheme: document.documentElement.getAttribute('data-scheme') }; }, boardPrefs(b.kept)] });
      assert.deepStrictEqual(b.sent, [], who + ': nothing sent when opened again');
      assert.deepStrictEqual(again.extra, { look: { mode: 'system', ground: '#F7F1E4', glass: false }, glassOn: false, scheme: 'light' }, who + ': opened again');
    }
  });
});
// (round 11 of 0.58.0) a board that keeps only a look from before 0.58.0 - as the board answers it, every setting with its
// default beside it (mode '', ground '', glass false: boardPrefs, read from server.js) - is carried over: skin c 深色, skin e
// 毛玻璃, a phone's skinPhone c 深色; a change then sends all three with a 明暗 of its own (never ''), skin cleared, and the
// page opened again is the same. A board that keeps no look at all: its first save sends a 明暗 too.
test('a look from before 0.58.0 as the board answers it (defaults beside it): skin c 深色, e 毛玻璃, skinPhone c 深色 on a phone - then sent with a 明暗 of its own, and opened again the same', async (t) => {
  await browse(t, async (browser) => {
    const CASES = [
      ['電腦 skin c', undefined, { skin: 'c' }, { mode: 'dark', ground: '#F7F1E4', glass: false }],
      ['電腦 skin e', undefined, { skin: 'e' }, { mode: 'system', ground: '#F7F1E4', glass: true }],
      ['手機 skinPhone c', PHONE_UA, { skinPhone: 'c' }, { mode: 'dark', ground: '#F7F1E4', glass: false }],
      ['電腦 什麼都沒存', undefined, {}, { mode: 'system', ground: '#F7F1E4', glass: false }],
    ];
    for (const [who, ua, kept0, want] of CASES) {
      const b = lookBoard([]); b.kept = Object.assign({}, kept0);
      const phone = !!ua, K = phone ? { mode: 'modePhone', ground: 'groundPhone', glass: 'glassPhone', skin: 'skinPhone' } : { mode: 'mode', ground: 'ground', glass: 'glass', skin: 'skin' };
      const s = await open(browser, { system: 'light', ua, api: b.api, extra: [async (prefsNow) => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        features.prefs = prefsNow; syncLook(prefsNow); syncLook(prefsNow);   // (the board's rounds, as it answers them)
        const seen = { look: LOOK, glassOn: document.documentElement.hasAttribute('data-glass'), scheme: document.documentElement.getAttribute('data-scheme') };
        drawSettings().catch(() => {});
        let a = null;
        for (let i = 0; i < 30 && !a; i++) { await wait(100); a = document.querySelector('.accents button[data-c="#2563EB"]'); }
        if (!a) return { none: true };
        a.click(); await wait(800);
        return seen;
      }, boardPrefs(b.kept)] });
      assert.ok(!s.extra.none, who + ': the 輔色 buttons are in the settings');
      assert.deepStrictEqual(s.errors, [], who);
      if (Object.keys(kept0).length) {
        assert.deepStrictEqual(s.extra.look, want, who + ': carried over');
        assert.strictEqual(s.extra.glassOn, want.glass, who + ': 毛玻璃');
        assert.strictEqual(s.extra.scheme, want.mode === 'dark' ? 'dark' : 'light', who + ': 明暗');
        assert.strictEqual(b.sent.length, 1, who + ': the 輔色 changed clears the old look, once: ' + JSON.stringify(b.sent));
        assert.deepStrictEqual(b.sent[0], { [K.mode]: want.mode, [K.ground]: want.ground, [K.glass]: want.glass, [K.skin]: '' }, who + ': all three, a 明暗 of its own');
      } else {
        assert.deepStrictEqual(b.sent, [], who + ': no old look, the 輔色 alone sends nothing');
        // a 主題色 picked: the board's first look saved, with a 明暗 of its own
        const s2 = await open(browser, { system: 'light', ua, api: b.api, extra: [async (prefsNow) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          features.prefs = prefsNow; syncLook(prefsNow);
          drawSettings().catch(() => {});
          let g = null;
          for (let i = 0; i < 30 && !g; i++) { await wait(100); g = document.querySelector('.skins button[data-g="#FBF3D3"]'); }
          if (!g) return { none: true };
          g.click(); await wait(800);
          return {};
        }, boardPrefs(b.kept)] });
        assert.ok(!s2.extra.none, who + ': the 主題色 buttons are in the settings');
        assert.deepStrictEqual(b.sent, [{ mode: 'system', ground: '#FBF3D3', glass: false, skin: '' }], who + ': the first save sends a 明暗 too');
      }
      assert.ok(b.sent.every((x) => typeof x[K.mode] === 'string' && x[K.mode] !== ''), who + ': never a 明暗 of \'\'');
      // opened again, this browser's copy gone: from the board as it answers now
      const again = await open(browser, { system: 'light', ua, api: b.api, extra: [(prefsNow) => { features.prefs = prefsNow; syncLook(prefsNow); return { look: LOOK, glassOn: document.documentElement.hasAttribute('data-glass') }; }, boardPrefs(b.kept)] });
      const want2 = Object.keys(kept0).length ? want : Object.assign({}, want, { ground: '#FBF3D3' });
      assert.deepStrictEqual(again.extra, { look: want2, glassOn: want2.glass }, who + ': opened again');
    }
  });
});
// (round 10 of 0.58.0) the wheel turned before the board's first round and let go after it (skin c kept there): what is
// sent is the board's look carried over (深色) with the turned 主題色 - not 跟系統
test('the wheel turned before the board first answers, let go after (skin c kept there): sent once as 深色 with the new 主題色 and skin \'\'', async (t) => {
  await browse(t, async (browser) => {
    const b = slowBoard([[50, true]], { skin: 'c' }, 1500);
    const s = await open(browser, { store: { 'sb.token': TOK }, system: 'light', api: b.api, extra: [async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      drawSettings().catch(() => {});
      let pick = null;
      for (let i = 0; i < 20 && !pick; i++) { await wait(50); pick = document.querySelector('.skins label.own input'); }
      if (!pick) return { none: true };
      const before = lookBoardSaid;
      pick.value = '#3355ff'; pick.dispatchEvent(new Event('input', { bubbles: true }));   // turned, not let go
      for (let i = 0; i < 60 && !lookBoardSaid; i++) await wait(50);
      const said = lookBoardSaid; await wait(200);
      const during = { mode: LOOK.mode, ground: LOOK.ground };
      pick.dispatchEvent(new Event('change', { bubbles: true }));   // let go
      await wait(800);
      return { before, said, during, look: LOOK, scheme: document.documentElement.getAttribute('data-scheme') };
    }] });
    assert.ok(!s.extra.none, 'the wheel is in the settings');
    assert.strictEqual(s.extra.before, false, 'turned before the board answered');
    assert.strictEqual(s.extra.said, true, 'the board answered while it was held');
    assert.deepStrictEqual(s.extra.during, { mode: 'dark', ground: '#3355FF' }, 'held: the board\'s look carried over under it, the turned 主題色 on it');
    assert.deepStrictEqual(b.sent, [{ mode: 'dark', ground: '#3355FF', glass: false, skin: '' }], 'sent once when let go');
    assert.deepStrictEqual(b.kept, { mode: 'dark', ground: '#3355FF', glass: false, skin: '' });
    assert.deepStrictEqual(s.extra.look, { mode: 'dark', ground: '#3355FF', glass: false });
    assert.strictEqual(s.extra.scheme, 'dark');
    assert.deepStrictEqual(s.errors, []);
  });
});
// (round 9 of 0.58.0) a change that fails while a newer one waits is sent again with it: its answer is how that one ends,
// and nothing is said meanwhile - a change failing with nothing after it still says so
test('the look saved: one failing while a newer one waits - answered as kept once the newer one (carrying it) is kept, 存不進去 never said; alone, it is said', async (t) => {
  await browse(t, async (browser) => {
    const [b, s] = await lookRun(browser, [[600, false], [50, true], [50, false]], async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round: what it keeps)
      const said = []; say = (m, bad) => { said.push([String(m), !!bad]); };
      const a = saveLook({ mode: 'dark' }); await wait(20);
      const c = saveLook({ ground: '#EEF4E2' });
      const r = await Promise.all([a, c]); await wait(100);
      const saidThen = said.slice();
      const alone = await saveLook({ glass: true }); await wait(100);
      return { r, saidThen, alone, saidAlone: said.slice(saidThen.length), look: LOOK };
    });
    assert.deepStrictEqual(s.errors, []);
    assert.strictEqual(b.sent.length, 3, JSON.stringify(b.sent));
    assert.deepStrictEqual(b.sent[1], { mode: 'dark', ground: '#EEF4E2', skin: '' }, 'the failed change sent again with the newer one');
    assert.deepStrictEqual(s.extra.r, [true, true], 'the failed change answered as kept, by the request that carried it');
    assert.deepStrictEqual(s.extra.saidThen, [], 'nothing said while it was carried on');
    assert.strictEqual(s.extra.alone, false, 'a change failing alone: not kept');
    assert.strictEqual(s.extra.saidAlone.length, 1, 'and said: ' + JSON.stringify(s.extra.saidAlone));
    assert.ok(s.extra.saidAlone[0][1], 'said as a failure');
    assert.deepStrictEqual(s.extra.look, { mode: 'dark', ground: '#EEF4E2', glass: false });
  });
});

// ── marks with no words in them (dots, bars, a handle): in the colours made for them (--dot-*, --fill-*, a track's
// --fill), never a text colour - read as drawn, light and dark ──
const MARKS = '<div class="desks">' + ['', 'run', 'done', 'wait', 'stuck', 'sched'].map((k) => '<div class="desk ' + k + '"><span class="face">AB<i data-t="desk' + (k ? '.' + k : '') + ' face i"></i></span></div>').join('') + '</div>'
  + ['', 'run', 'done', 'wait', 'sched'].map((k) => '<div class="rail-t ' + k + '"><span class="face">AB<i data-t="rail-t' + (k ? '.' + k : '') + ' face i"></i></span></div>').join('')
  + '<div class="bell-pop"><span class="bn-dot" data-t="bn-dot"></span></div><button class="src-chip off"><span class="dot" data-t="src-chip.off .dot"></span>字</button>'
  + '<div class="war"><div class="bars"><div class="b zero" data-t="bars .b.zero"></div><div class="b today" data-t="bars .b.today"></div><div class="b" data-t="bars .b"></div></div></div>'
  + '<div class="lrow done"><span class="ldot" data-t="lrow.done .ldot"></span></div><div class="home-to"><span class="ldot" data-k="done" data-t="home-to .ldot done"></span></div>'
  + '<div class="nav-edge on" data-t="nav-edge.on" data-p="::after"></div><div class="mbar"><div class="mfill" data-t="mfill"></div></div>';
function marksDrawn(html) {
  const w = document.createElement('div'); w.innerHTML = html; document.body.append(w);
  const probe = document.createElement('i'); document.body.append(probe);
  const tok = (n) => { probe.style.backgroundColor = 'var(' + n + ')'; return getComputedStyle(probe).backgroundColor; };
  const TEXT = ['--ink', '--dim', '--faint', '--green', '--amber', '--red', '--blue'], MADE = ['--dot-run', '--dot-wait', '--dot-stuck', '--dot-idle', '--dot-done', '--fill-ok', '--fill-warn', '--fill-bad', '--fill-accent', '--fill'];
  const text = {}, made = {}; for (const n of TEXT) text[n] = tok(n); for (const n of MADE) made[n] = tok(n);
  const out = [];
  for (const el of w.querySelectorAll('[data-t]')) {
    const c = getComputedStyle(el, el.dataset.p || null), bg = c.backgroundColor;
    out.push({ what: el.dataset.t, bg, words: (el.textContent || '').trim(), text: Object.keys(text).filter((n) => text[n] === bg), made: Object.keys(made).filter((n) => made[n] === bg) });
  }
  w.remove(); probe.remove();
  return out;
}
test('marks with no words in them (the dots on a face, a notice\'s dot, a bar of none, a handle): never a text colour, a colour made for marks - light and dark', async (t) => {
  await browse(t, async (browser) => {
    const bad = []; let n = 0;
    for (const mode of ['light', 'dark']) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: '#F7F1E4', glass: false }) }, system: mode, extra: [marksDrawn, MARKS] });
      for (const m of s.extra) {
        n++;
        if (m.words) bad.push(mode + ': ' + m.what + ' has words: ' + m.words);
        if (m.text.length) bad.push(mode + ': ' + m.what + ' is ' + m.text.join('/') + ' (' + m.bg + ')');
        else if (!m.made.length && !/sched/.test(m.what)) bad.push(mode + ': ' + m.what + ' ' + m.bg + ' is no colour made for marks');
      }
    }
    assert.ok(n >= 34, 'measured ' + n);
    assert.deepStrictEqual(bad, []);
  });
});
// (round 9 of 0.58.0) a 輔色 with no colour of its own (black, greys): the chosen item's bar (--fill-accent) told apart from
// the idle dot (--dot-idle) - OKLab distance 0.045 and more (DESIGN) - and still 3:1 against what is round it
const okLab = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720453 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
};
const labApart = (a, b) => { const x = okLab(a), y = okLab(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
test('a 輔色 with no colour of its own (#000000, #808080, #7F7F7F): the chosen item\'s bar apart from the idle dot (OKLab 0.045+), still 3:1 - every 主題色, light and dark', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], low = [];
    for (const acc of ['#000000', '#808080', '#7F7F7F']) for (const [nm, g] of Object.entries(GROUNDS)) for (const mode of ['light', 'dark']) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: g, glass: false }), 'sb.accent': acc }, system: mode });
      const name = acc + ' ' + nm + ' ' + (mode === 'dark' ? '深色' : '淺色'), c = (n) => parse(s.t[n]);
      const d = labApart(c('--fill-accent'), c('--dot-idle')); low.push(d);
      if (d < 0.045) bad.push(name + ': --fill-accent ' + s.t['--fill-accent'] + ' and --dot-idle ' + s.t['--dot-idle'] + ' only ' + d.toFixed(3) + ' apart');
      for (const un of ['--bg', '--side', '--fill', '--line', '--active']) { const u = c(un)[3] < 1 ? over(c(un), c('--bg')) : c(un), r = ratio(c('--fill-accent'), u); if (r < 3) bad.push(name + ': --fill-accent against ' + un + ' ' + r.toFixed(2)); }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    if (process.env.SB_THEME_LOW) console.log('lowest bar/idle apart ' + Math.min(...low).toFixed(3));
    assert.strictEqual(low.length, 30);
    assert.deepStrictEqual(bad, []);
  });
});
// (round 8 of 0.58.0) every --fill-* and --dot-* the page names is in FILLS, so measured 3:1 with the rest
test('every --fill-* and --dot-* of the page is among the measured fills', () => {
  const names = [...new Set(PAGE.match(/--(?:dot|fill)-[a-z-]+/g) || [])].sort();
  assert.ok(names.length >= 9, 'found ' + names.join(' '));
  assert.deepStrictEqual(names.filter((n) => !FILLS.includes(n)), []);
});
// (round 8 of 0.58.0) the line to drag the side's upper part by, pointed at or held: as drawn, 3:1 against the side it is on
// (the side laid on the page, and with glass on each light) - every 主題色, light and dark, with and without glass
test('the side\'s drag line, pointed at or held: 3:1 against the side under it, every 主題色, light and dark, with and without glass', async (t) => {
  await browse(t, async (browser) => {
    const bad = [], low = [];
    for (const [nm, g] of Object.entries(GROUNDS)) for (const mode of ['light', 'dark']) for (const glass of [false, true]) {
      const s = await open(browser, { store: { 'sb.look': JSON.stringify({ mode, ground: g, glass }) }, system: mode, extra: [() => {
        const w = document.createElement('div'); w.className = 'side'; w.innerHTML = '<div class="nav-edge on"></div>'; document.body.append(w);
        return getComputedStyle(w.firstChild, '::after').backgroundColor;
      }] });
      const name = nm + ' ' + (mode === 'dark' ? '深色' : '淺色') + (glass ? ' 毛玻璃' : ''), c = (n) => parse(s.t[n]), line = parse(s.extra);
      if (!line || line[3] < 1) { bad.push(name + ': 線 ' + s.extra); continue; }
      const under = [['--side', over(c('--side'), c('--bg'))]];
      if (s.glass) for (const b of ['--blob1', '--blob2', '--blob3']) under.push(['--side over ' + b, over(c('--side'), c(b))]);
      for (const [un, u] of under) { const r = ratio(line, u); low.push(r); if (r < 3) bad.push(name + ': 線 ' + s.extra + ' against ' + un + ' ' + r.toFixed(2)); }
      if (s.errors.length) bad.push(name + ': 頁面錯誤 ' + s.errors.join(' | '));
    }
    if (process.env.SB_THEME_LOW) console.log('lowest drag line ' + Math.min(...low).toFixed(2));
    assert.ok(low.length >= 20, 'measured ' + low.length);
    assert.deepStrictEqual(bad, []);
  });
});
// the sheet: a background in a text colour only where there are words on it (or an icon drawn with the text it stands for,
// or a wash under words) - a new mark in a text colour fails here until it is told apart
const ON_WORDS = new Set(['.bell .badge', '.setup-row .st.ok', '.setup-ready', '.desk .face, .rail-t .face', '.desk.wait .face, .rail-t.wait .face', '.desk.stuck .face, .rail-t.stuck .face',
  '.rail-t.stuck .face i' /* its "!" */, '.desk.run .face, .rail-t.run .face', '.desk.done .face, .rail-t.done .face', '.lg .ls.ok', '.lg .ls.bad', '.nrow .nk.done',   /* .btn.sq-ask/.sq-swap left this list 2026-12-11: their background is --fill/--btn-h now, no text colour in it */
  '.opt .micbtn.on', '.composer .micbtn.on', '.btn.fmic.on' /* the microphone drawn on it */, '.pf-badge' /* 已裝在這個專案 */, '.fit-next' /* 下一步 */, '#machineBar.full', '.chip.bad', '#said', '#downBar', '#said.bad',
  ':root[data-skin] .side-nav .item::before', ':root[data-skin] .side-nav .item:hover::before, :root[data-skin] .side-nav .item.active::before', ':root[data-skin] .rail-p::before' /* icons, drawn as their names are */,
  ':root[data-skin] .lg .ls.ok', ':root[data-skin] .lg .ls.bad', ':root[data-skin] .feed-tag.ok', ':root[data-skin] .feed-tag.bad', ':root[data-glass] .lrow:hover',
  '.sq .mtime' /* the time mark across the quota bar: it has to stand apart from every fill colour it crosses */]);
test('the sheet: a background in a text colour only where words are on it - each one known', () => {
  const css = styleOf(PAGE).replace(/\/\*[\s\S]*?\*\//g, '');
  const found = new Set();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const d of m[2].split(';')) if (/^\s*background(-color|-image)?\s*:/.test(d) && /var\(--(ink|dim|faint|green|amber|red|blue)\)/.test(d)) found.add(m[1].trim().replace(/\s+/g, ' '));
  }
  assert.deepStrictEqual([...found].filter((x) => !ON_WORDS.has(x)), [], 'a text colour as the background of something with no words on it');
});

// ── a save the board never answers: given up after LOOK_SAVE_MS (made short here), taken as failed - the newest change sent
// after it, the board's rounds taken again, the 毛玻璃 switch given back ──
test('the look saved: a request never answered is given up - the newest change goes out after it, the switch comes back, the board\'s rounds are taken again', async (t) => {
  await browse(t, async (browser) => {
    const b = lookBoard([[Infinity, true], [50, true]]);   // (the first: no answer, ever)
    const s = await open(browser, { store: { 'sb.look': JSON.stringify(LIGHT) }, system: 'light', api: b.api, extra: [async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      if (typeof LOOK_SAVE_MS === 'number') LOOK_SAVE_MS = 600;   // (the page's own wait, made short)
      syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' });   // (the board's first round)
      drawSettings().catch(() => {});
      let sw = null;
      for (let i = 0; i < 40 && !sw; i++) { await wait(50); const l = [...document.querySelectorAll('label.switch')].find((x) => x.textContent.includes('毛玻璃效果')); sw = l && l.querySelector('input'); }
      if (!sw) return { none: 'switch' };
      sw.click();   // 毛玻璃 on: sent, and never answered
      await wait(100);
      const during = sw.disabled;
      saveLook({ mode: 'dark' });   // meanwhile 深色
      await wait(2000);
      const after = { disabled: sw.disabled, queued: lookQueued(), look: LOOK };
      await wait(5200);   // (the few seconds kept for an answer already on its way)
      syncLook({ mode: 'dark', ground: '#FBF3D3', glass: true, skin: '' });   // a round of the board's: taken again
      return { during, after, taken: LOOK.ground };
    }] });
    assert.ok(!s.extra.none, 'missing: ' + s.extra.none);
    assert.strictEqual(s.extra.during, true, 'the switch waits while it is sent');
    assert.strictEqual(s.extra.after.disabled, false, 'and comes back once given up');
    assert.strictEqual(s.extra.after.queued, false, 'nothing left in the queue');
    assert.strictEqual(b.sent.length, 2, 'sent: ' + JSON.stringify(b.sent));
    assert.deepStrictEqual(b.sent[1], { glass: true, mode: 'dark', skin: '' }, 'the newest sent after it, the one given up with it');
    assert.deepStrictEqual(b.kept, { mode: 'dark', ground: '#F7F1E4', glass: true, skin: '' });
    assert.deepStrictEqual(s.extra.after.look, { mode: 'dark', ground: '#F7F1E4', glass: true });
    assert.strictEqual(s.extra.taken, '#FBF3D3', 'the board\'s rounds taken again');
  });
});

// ── two tabs of one browser, each a change a moment apart: both kept by the board, both tabs showing both ──
test('two tabs, 深色 in one and 奶黃 in the other a moment apart: the board keeps both, and both tabs show both', async (t) => {
  await browse(t, async (browser) => {
    const b = lookBoard([[300, true], [300, true]]);
    const ctx = await browser.newContext({ colorScheme: 'light' });
    try {
      await ctx.route('**/*', async (r) => {
        const at = new URL(r.request().url()).pathname, req = r.request();
        if (at === '/') return r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE });
        const a = b.api[at];
        const v = a ? await a(req.method(), req.method() === 'POST' ? req.postDataJSON() : null) : null;
        return v ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v) }) : r.abort();
      });
      const errors = [], tabs = [];
      for (let i = 0; i < 2; i++) {
        const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e.message || e)));
        await p.goto('http://board.test/').catch(() => {});
        await p.evaluate((d) => { if (typeof syncLook !== 'function') return; const own = syncLook; syncLook = (q) => own(q && Object.assign({}, d, q)); }, PREF_DEFAULTS).catch(() => {});
        await p.evaluate(() => syncLook({ mode: 'light', ground: '#F7F1E4', glass: false, skin: '' }));   // (the board's first round)
        tabs.push(p);
      }
      await tabs[0].evaluate(() => { saveLook({ mode: 'dark' }); });
      await tabs[0].waitForTimeout(150);
      await tabs[1].evaluate(() => { saveLook({ ground: '#FBF3D3' }); });
      await tabs[0].waitForTimeout(1500);
      const seen = [];
      for (const p of tabs) seen.push(await p.evaluate(() => ({ look: LOOK, scheme: document.documentElement.getAttribute('data-scheme'), side: getComputedStyle(document.documentElement).getPropertyValue('--side').trim() })));
      const want = { mode: 'dark', ground: '#FBF3D3', glass: false };
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(b.kept, Object.assign({ skin: '' }, want), 'the board keeps both: ' + JSON.stringify(b.sent));
      assert.deepStrictEqual(seen[0].look, want, 'the first tab');
      assert.deepStrictEqual(seen[1].look, want, 'the second tab');
      assert.strictEqual(seen[0].scheme, 'dark'); assert.strictEqual(seen[1].scheme, 'dark');
      assert.strictEqual(seen[0].side, seen[1].side, 'drawn the same');
    } finally { await ctx.close(); }
  });
});
