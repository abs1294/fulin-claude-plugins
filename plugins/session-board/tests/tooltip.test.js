'use strict';
const { inTmpDir } = require('./_tmp');   // the browser's own temporary folders, taken away when this file's tests end
// The board's tooltip (public/index.html, the part marked <tip>) over something drawn again every few seconds, as the quota
// row and the list are: with the pointer resting on it, it stays on and follows the new words - it went off and came back
// every time (asked 2026-12-04: "the eyes hurt"). Left resting, it goes once and a redraw does not bring it back; a move
// does. Run in a real browser - headless Chromium (or this computer's Chrome or Edge), no window opened.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function playwright() {
  try { return require('playwright'); } catch (e) {}
  try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; }
}
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const part = /\/\/ <tip>[^\n]*\n([\s\S]*?)\/\/ <\/tip>/.exec(page);

const HTML = `<!doctype html><meta charset="utf-8"><style>.tipbox{position:fixed}.box{position:fixed;width:160px;height:40px;background:#ddd}</style>
<body style="margin:0"><div id="scr" style="position:fixed;left:700px;top:0;width:100px;height:100px;overflow:auto"><div style="height:3000px"></div></div><div id="grip" title="拖曳調整寬度" style="position:fixed;left:200px;top:500px;width:20px;height:120px;background:#999"></div>
<script>
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
// a box drawn again every 600 ms, as the board's poll does: a new element in the same place, its words changed
window.redraw = (id, top, attr) => { let n = 0; const mk = () => { const d = el('div', 'box', id); d.id = id; d.style.top = top + 'px'; d.style.left = '200px'; d.setAttribute(attr, id + ' 第 ' + (++n) + ' 版'); return d; }; document.body.append(mk()); return setInterval(() => document.getElementById(id).replaceWith(mk()), 600); };
// a box drawn again as a copy of itself (cloneNode), its words changed: made while its title is held, the copy has the held
// words (data-tip-text) and no title - the board's own markup never has data-tip-text
window.recopy = (id, top) => { let n = 1; const d = el('div', 'box', id); d.id = id; d.style.top = top + 'px'; d.style.left = '200px'; d.title = id + ' 第 1 版'; document.body.append(d);
  return setInterval(() => { const o = document.getElementById(id), c = o.cloneNode(true); n++; if (c.hasAttribute('title')) c.title = id + ' 第 ' + n + ' 版'; else c.dataset.tipText = id + ' 第 ' + n + ' 版'; o.replaceWith(c); }, 600); };
</script></body>`;

// how the tooltip went over ms: shown at the start, times it came on, times it went off, shown at the end, the words it had
const watch = (p, ms) => p.evaluate((ms) => new Promise((res) => {
  let start = null, last = null, ons = 0, offs = 0; const words = new Set(), t0 = Date.now();
  const iv = setInterval(() => {
    const b = document.querySelector('.tipbox'), on = !!(b && b.classList.contains('on'));
    if (start === null) start = on; else { if (on && !last) ons++; if (!on && last) offs++; }
    last = on; if (on) words.add(b.textContent);
    if (Date.now() - t0 > ms) { clearInterval(iv); res({ start, ons, offs, end: on, words: words.size }); }
  }, 30);
}), ms);

test('the tooltip over something drawn again under a resting pointer: kept on, not off and on', async (t) => {
  assert.ok(part, 'the page marks the part this test runs');
  const pw = playwright();
  if (!pw) { t.skip('這台電腦沒有 Playwright，提示的瀏覽器測試沒跑'); return; }
  let browser, why = '';
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try { browser = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true }, o))); break; } catch (e) { why = String(e.message || e).split('\n')[0]; }
  }
  if (!browser) { t.skip('開不起瀏覽器（Playwright 的 Chromium、Chrome、Edge 都試過）：' + why); return; }
  try {
    const p = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
    const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
    await p.setContent(HTML);
    await p.addScriptTag({ content: part[1] });
    await p.evaluate(() => { window.a = redraw('a', 100, 'title'); window.b = recopy('b', 300); });

    // a title: the pointer on it, moved a pixel once it shows (reading) - on once, never off, with the new words; the watch starts
    // just after that move, so its 2.4 s are well inside the 4 s of rest that put it away
    await p.mouse.move(280, 40); await p.mouse.move(280, 120, { steps: 4 });
    await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 });   // (shown once its 350 ms are up - waited for, not timed: a busy machine is slower)
    await p.mouse.move(281, 120);
    let w = await watch(p, 2400);
    assert.deepStrictEqual([w.start, w.offs, w.end], [true, 0, true], 'kept on over the redraws: ' + JSON.stringify(w));
    assert.ok(w.words >= 3, 'its words follow the redrawn ones: ' + JSON.stringify(w));
    assert.strictEqual(await p.evaluate(() => document.getElementById('a').hasAttribute('title')), false, 'the title is held while it shows (else the browser shows its own too)');

    // left resting: goes once (4 s with no move), and the redraws under it do not bring it back
    w = await watch(p, 7000);
    assert.deepStrictEqual([w.start, w.ons, w.offs, w.end], [true, 0, 1, false], 'goes once, not back: ' + JSON.stringify(w));
    // (held when the browser's pointerover for the new copy comes - a frame after the redraw, later on a busy machine)
    await p.waitForFunction(() => !document.getElementById('a').hasAttribute('title'), null, { timeout: 1000 }).catch(() => {});
    assert.deepStrictEqual(await p.evaluate(() => { const a = document.getElementById('a'); return [a.hasAttribute('title'), /^a 第 \d+ 版$/.test(a.dataset.tipText || '')]; }), [false, true], 'gone for resting: the box drawn again meanwhile has its title held (the browser has none to show)');
    assert.ok(await p.evaluate(() => tipHeld.length <= 3), 'gone for resting over redraws: the held list does not grow with the copies drawn away');
    // put away, then keys pressed (typing elsewhere) with the pointer still: the redraws under it do not bring it back
    const keys = (async () => { for (let i = 0; i < 4; i++) { await p.keyboard.press('Shift'); await p.waitForTimeout(700); } })();
    w = await watch(p, 3000); await keys;
    assert.deepStrictEqual([w.ons, w.end], [0, false], 'keys pressed, pointer still: not back over the redraws: ' + JSON.stringify(w));
    // moved: shown again
    await p.mouse.move(283, 121); await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 }).catch(() => {});
    assert.strictEqual(await p.evaluate(() => document.querySelector('.tipbox').classList.contains('on')), true, 'a move shows it again');

    // the wheel turned over it (scrolled by you): it goes, and the redraws under the still pointer do not bring it back
    await p.mouse.move(284, 122); await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 });
    await p.mouse.wheel(0, 120); w = await watch(p, 2000);
    assert.deepStrictEqual([w.ons, w.end], [0, false], 'the wheel: put away, not back over the redraws: ' + JSON.stringify(w));
    // a copy made while its title is held (data-tip-text, no title): the same
    await p.mouse.move(280, 200, { steps: 3 }); await p.mouse.move(280, 320, { steps: 4 }); await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 });
    await p.mouse.move(281, 320);
    w = await watch(p, 2500);
    assert.deepStrictEqual([w.start, w.offs, w.end], [true, 0, true], 'a copy made while held: kept on too: ' + JSON.stringify(w));
    assert.ok(w.words >= 3, 'its words follow the copies: ' + JSON.stringify(w));

    // shown, and another box scrolled to its foot again and again (a reply coming in): kept on, not off and on
    await p.mouse.move(282, 321); await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 });
    await p.evaluate(() => { let y = 0; window.sc = setInterval(() => { const s = document.getElementById('scr'); s.scrollTop = (y += 40); }, 400); });
    w = await watch(p, 2400); await p.evaluate(() => clearInterval(window.sc));
    assert.deepStrictEqual([w.start, w.offs, w.end], [true, 0, true], 'another box scrolling: kept on: ' + JSON.stringify(w));
    // left resting over the second box, then moved where there is nothing to show: its title back at once
    await p.waitForTimeout(4600); await p.mouse.move(700, 650, { steps: 2 }); await p.waitForTimeout(200);
    assert.deepStrictEqual(await p.evaluate(() => { const b = document.getElementById('b'); return [!!b.getAttribute('title'), b.hasAttribute('data-tip-text'), tipHeld.length]; }), [true, false, 0], 'resting, then moved to nothing: the titles back');
    // a drag on an edge with a title, which holds the pointer: not shown on the way; once let go, a move shows it
    await p.evaluate(() => { const g = document.getElementById('grip'); g.addEventListener('pointerdown', (e) => g.setPointerCapture(e.pointerId)); });
    await p.mouse.move(210, 520, { steps: 3 }); await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 });
    await p.mouse.down(); const drag = (async () => { for (let i = 1; i <= 12; i++) { await p.mouse.move(210, 520 + i * 6); await p.waitForTimeout(100); } })();
    w = await watch(p, 1300); await drag;
    assert.deepStrictEqual([w.ons, w.end], [0, false], 'dragging: not shown on the way: ' + JSON.stringify(w));
    await p.mouse.up(); await p.mouse.move(210, 600, { steps: 2 }); await p.mouse.move(212, 560, { steps: 3 });
    await p.waitForFunction(() => { const b = document.querySelector('.tipbox'); return b && b.classList.contains('on'); }, null, { timeout: 5000 }).catch(() => {});
    assert.strictEqual(await p.evaluate(() => document.querySelector('.tipbox').classList.contains('on')), true, 'let go and moved: shown again');
    // the pointer away: it goes, and every title is back
    await p.mouse.move(600, 600, { steps: 4 }); await p.waitForTimeout(400);
    assert.strictEqual(await p.evaluate(() => document.querySelector('.tipbox').classList.contains('on')), false, 'pointer away: it goes');
    await p.evaluate(() => { clearInterval(window.a); clearInterval(window.b); });
    assert.strictEqual(await p.evaluate(() => document.getElementById('a').hasAttribute('title')), true, 'the title back on');
    assert.strictEqual(await p.evaluate(() => document.getElementById('b').hasAttribute('data-tip-text')), false, 'the copy: nothing held left');
    assert.match(await p.evaluate(() => document.getElementById('b').getAttribute('title') || ''), /^b 第 \d+ 版$/, 'the copy\'s title is its latest words');
    assert.deepStrictEqual(errors, []);
  } finally { await browser.close(); }
});
