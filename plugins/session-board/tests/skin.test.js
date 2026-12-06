'use strict';
const { inTmpDir } = require('./_tmp');   // the browser's own temporary folders, taken away when this file's tests end
// The looks (外觀): A and D taken into B (asked 2026-12-06: 「A B D 長得太像…要不要合併」 - 留 b). A board or a browser
// that has a or d saved shows B; three to choose from; no colours of A or D left in the sheet. The page itself, loaded
// in a real browser (headless) with no board behind it: only its first script, which puts the look on, is looked at.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function playwright() {
  try { return require('playwright'); } catch (e) {}
  try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; }
}
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('no colours of looks A or D left in the sheet', () => {
  assert.deepStrictEqual(PAGE.match(/:root\[data-skin="[ad]"\]/g), null);
});

test('saved a or d: shown as B, on a computer and on a phone; three looks to choose from, B the default', async (t) => {
  const pw = playwright();
  if (!pw) { t.skip('這台電腦沒有 Playwright，外觀的瀏覽器測試沒跑'); return; }
  let browser, why = '';
  for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try { browser = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true }, o))); break; } catch (e) { why = String(e.message || e).split('\n')[0]; }
  }
  if (!browser) { t.skip('開不起瀏覽器（Playwright 的 Chromium、Chrome、Edge 都試過）：' + why); return; }
  try {
    const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const seen = {};
    for (const [kind, ua, key] of [['computer', undefined, 'sb.skin'], ['phone', PHONE, 'sb.skinPhone']]) {
      for (const saved of ['a', 'b', 'c', 'd', 'e', '', 'z']) {
        const ctx = await browser.newContext(ua ? { userAgent: ua } : {});
        const p = await ctx.newPage();
        // the page from a made-up address (no board there: everything else it asks for fails, the look is put on first)
        await p.route('**/*', (r) => (new URL(r.request().url()).pathname === '/' ? r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE }) : r.abort()));
        await p.addInitScript(([k, v]) => { try { if (v) localStorage.setItem(k, v); } catch (e) {} }, [key, saved]);
        await p.goto('http://board.test/').catch(() => {});
        seen[kind + ':' + (saved || '(none)')] = await p.evaluate(() => [document.documentElement.getAttribute('data-skin'), typeof skinOf === 'function' ? [skinOf('a'), skinOf('d'), skinOf('c'), skinOf('')] : null, typeof SKINS !== 'undefined' ? SKINS.map((s) => s[0] + ' ' + s[1]) : null]);
        await ctx.close();
      }
    }
    for (const [k, [skin, of, list]] of Object.entries(seen)) {
      const saved = k.split(':')[1];
      assert.strictEqual(skin, { a: 'b', d: 'b', c: 'c', e: 'e' }[saved] || 'b', k);
      assert.deepStrictEqual(of, ['b', 'b', 'c', 'b'], k);
      assert.deepStrictEqual(list, ['b 溫暖柔和', 'c 深色控制台', 'e 玻璃'], k);
    }
  } finally { await browser.close(); }
});