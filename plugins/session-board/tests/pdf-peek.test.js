'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/pdf-peek.test.js
// A PDF in the side panel at every text size (2026-12-31: a 61-page report "could not be scrolled past 40-something").
// Chrome's PDF viewer took the page's zoom for its scrolling and not for the pages it drew: the picture reached the last
// page early and the rest of the scrolling moved nothing. It shows only in the real viewer, so this opens a real Chrome
// (headless, no window) and is skipped without one. The viewer draws its pages outside the DOM, so each page is filled with
// a colour of its own and the page that is really drawn is read from one pixel, against the page the viewer places at that point.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-pdfpeek-'), PROJ = tmpDir('session-board-pdfpeek-proj-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
fs.mkdirSync(path.join(HOME, '.claude', 'session-board'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'sessions'), { recursive: true });
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const TOKEN = 'ab'.repeat(24), PAGES = 60, PDF = path.join(PROJ, 'long.pdf');

// a PDF of PAGES pages, page n filled with red = 4n (of 255)
(() => {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count ' + PAGES + ' /Kids [' + Array.from({ length: PAGES }, (_, i) => (4 + i * 2) + ' 0 R').join(' ') + '] >>', '<< >>'];
  for (let i = 0; i < PAGES; i++) {
    const s = ((i + 1) * 4 / 255).toFixed(4) + ' 0.5 0.5 rg 0 0 612 792 re f';
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources 3 0 R /Contents ' + (5 + i * 2) + ' 0 R >>', '<< /Length ' + s.length + ' >>\nstream\n' + s + '\nendstream');
  }
  let out = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const x = out.length;
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + x + '\n%%EOF\n';
  fs.writeFileSync(PDF, out, 'latin1');
})();

const no = () => ({ ok: false });
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({}), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: no, refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' }, Keepalive: { isOn: () => false, set: no, refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: no, unregister: no, isRegistered: () => false, ownChainPresent: () => false }, shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};

// the page drawn at a point of the window: a 1x1 PNG, whose one pixel is the bytes after the filter byte
async function pageAt(p, x, y) {
  const png = await p.screenshot({ clip: { x, y, width: 1, height: 1 } }), data = [];
  for (let i = 8; i < png.length;) { const n = png.readUInt32BE(i); if (png.toString('latin1', i + 4, i + 8) === 'IDAT') data.push(png.subarray(i + 8, i + 8 + n)); i += n + 12; }
  const [, r, g, b] = zlib.inflateSync(Buffer.concat(data));
  return Math.abs(g - 128) <= 3 && Math.abs(b - 128) <= 3 ? Math.round(r / 4) : 0;   // (0: no page there)
}
// one browser and one board; fn once for each text size, on a page with the PDF open
async function each(kind, how, fn) {
  let b = null;
  for (const o of how) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return false;
  const port = await freePort();
  const server = createServer(TOKEN, port, { noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const ctx = await b.newContext({ viewport: { width: 1500, height: 900 }, serviceWorkers: 'block' });
    await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => typeof openPeek === 'function' && typeof applyTextSize === 'function');
    for (const z of [1, 1.15, 1.3]) {
      // saved on the board first: the page takes the board's text size on every round, and would put another one back
      assert.ok(await p.evaluate(async (v) => (await api('/api/config', { textSize: v })).ok, z));
      await p.waitForFunction((v) => features.textSize === v && Number(document.documentElement.style.getPropertyValue('--z')) === v, z);   // (the page took it from the board itself)
      await p.evaluate((abs) => openPeek({ kind: 'pdf', name: 'long.pdf', abs, size: 1, canOpen: true }), PDF);
      await p.waitForSelector('#peekBody iframe');
      await fn(p, z);
      assert.strictEqual(await p.evaluate(() => Number(document.documentElement.style.getPropertyValue('--z'))), z, 'still at the text size asked for');
      await p.evaluate(() => closePeek());
    }
  } finally { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); }
  return true;
}
const boxes = (p) => p.evaluate(() => { const r = (e) => { const x = e.getBoundingClientRect(); return [x.left, x.top, x.width, x.height].map(Math.round); }; return { frame: r(document.querySelector('#peekBody iframe')), body: r(document.querySelector('#peekBody')) }; });

for (const kind of ['chromium', 'webkit']) test('the PDF\'s frame fills the side panel at every text size: ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const ran = await each(kind, kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }], async (p, z) => {
    const box = await boxes(p);
    box.frame.forEach((n, i) => assert.ok(Math.abs(n - box.body[i]) <= 2, 'at ' + z + ' the frame ' + box.frame + ' fills ' + box.body));
  });
  if (!ran) t.skip('no ' + kind + ' here');
});

test('a PDF in the side panel is drawn where its viewer scrolls it, to the last page, at every text size: Chrome', async (t) => {
  if (!pw) return t.skip('no playwright');
  const ran = await each('chromium', [{ channel: 'chrome', args: ['--headless=new'] }], async (p, z) => {
    let f = null;
    for (let i = 0; i < 100 && !f; i++) { const x = p.frames().find((y) => y.url().startsWith('chrome-extension:')); if (x && await x.evaluate((n) => { const w = document.querySelector('pdf-viewer'); return !!(w && w.viewport && w.viewport.documentDimensions_ && w.viewport.documentDimensions_.pageDimensions.length === n); }, PAGES).catch(() => false)) f = x; else await p.waitForTimeout(100); }
    assert.ok(f, 'Chrome\'s PDF viewer opened the file');
    const { frame: [L, T, W, H] } = await boxes(p), x = L + Math.round(W * 0.75);   // (right of the viewer's list of pages)
    // the page the viewer places at a height of the window, from its own scroll position and page sizes (0: between two,
    // or within a few px of an edge), and its counter
    const viewer = (y) => f.evaluate(([dy, w]) => {
      const el = document.querySelector('pdf-viewer'), v = el.viewport, k = innerWidth / w, bar = el.shadowRoot.querySelector('#toolbar').getBoundingClientRect().height;
      const at = (d) => v.documentDimensions_.pageDimensions.findIndex((g) => { const t = (v.position.y + (dy + d) * k - bar) / v.getZoom(); return t >= g.y && t < g.y + g.height; }) + 1;
      return { page: at(-8) === at(8) ? at(0) : 0, counter: v.getMostVisiblePage() + 1 };
    }, [y - T, W]);
    // at a scroll position, high and low in the window: what is drawn is what the viewer places there. -> the page drawn at the low one
    const same = async (what, want) => {
      let seen = 0, counter = 0;
      for (const from of [T + 130, T + H - 30]) {
        let y = from, v = await viewer(y);
        while (!v.page && y < from + 20) { y += 5; v = await viewer(y); }
        if (!v.page) { y = from - 30; v = await viewer(y); }
        assert.ok(v.page, 'a page at ' + y + ', ' + what); counter = v.counter;
        // read once it has settled (five reads the same): waiting for the page wanted would take one that only passes by
        let n = 0, still = 0; for (let i = 0; i < 80 && still < 5; i++) { await p.waitForTimeout(80); const m = await pageAt(p, x, y); still = m && m === n ? still + 1 : 0; n = m; }
        assert.ok(still >= 5, 'at text size ' + z + ', ' + what + ': the picture settled');
        assert.strictEqual(n, v.page, 'at text size ' + z + ', ' + what + ': the page drawn, and the one the viewer places there'); seen = n;
      }
      assert.ok(Math.abs(counter - want) <= 1, 'at text size ' + z + ', ' + what + ': the counter says ' + counter);   // (two pages may show at once)
      return seen;
    };
    for (const n of [1, 20, 45]) { await f.evaluate((i) => document.querySelector('pdf-viewer').viewport.goToPage(i), n - 1); await same('page ' + n + ' asked for', n); }
    const back = (pages) => f.evaluate((k) => { const v = document.querySelector('pdf-viewer').viewport; v.setPosition({ x: 0, y: 1e7 }); if (k) v.setPosition({ x: 0, y: v.position.y - k * v.documentDimensions_.pageDimensions[0].height * v.getZoom() }); }, pages);
    await back(0); assert.strictEqual(await same('scrolled to the end', PAGES), PAGES);
    await back(5); await same('five pages back from the end', PAGES - 5);
  });
  if (!ran) t.skip('no Chrome here: its PDF viewer is what this is about');
});
