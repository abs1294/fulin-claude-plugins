'use strict';
const { tmpDir, inTmpDir, freePort } = require('./_tmp');
// node --test plugins/session-board/tests/assets-page.test.js
// The asset ledger as the reader sees it on the settings page (2026-12-25; asked 2026-12-24: "what is this saying, so what
// do I do" - the page showed the converter's own statuses). The page is opened in a real browser - headless, no window -
// over a made-up home and project, and what is read is the text it drew: the four answers and their counts are the ones
// the board's own answer gives, every cause says what to do, the converter's words are not on the page, each provider
// draws its own ledger, nothing runs out of the window, the button has a colour of its own.
const fs = require('fs'), path = require('path');
const SB = path.join(__dirname, '..');
const HOME = tmpDir('session-board-assetspage-'), PROJ = tmpDir('session-board-assetspage-proj-');
const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const CLAUDE = path.join(HOME, '.claude');
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
for (const d of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, d), { recursive: true });
// one of each kind the ledger has a different thing to say about
mk(path.join(CLAUDE, 'skills', 'ledger-skill', 'SKILL.md'), '---\nname: ledger-skill\ndescription: a skill\nallowed-tools: Read\n---\nx\n');
mk(path.join(CLAUDE, 'agents', 'ledger-agent.md'), '---\nname: ledger-agent\ndescription: an agent\nmodel: opus\ntools: Read\n---\nx\n');
mk(path.join(CLAUDE, 'commands', 'ledger-command.md'), '---\ndescription: c\n---\n$ARGUMENTS\n');
mk(path.join(CLAUDE, 'CLAUDE.md'), 'rule\n');
mk(path.join(CLAUDE, 'settings.json'), JSON.stringify({
  theme: 'dark', model: 'opus', env: { A: '1' },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo g' }] }],
    Notification: [{ hooks: [{ type: 'command', command: 'echo hi' }] }],
    Stop: [{ hooks: [{ type: 'prompt', prompt: 'check' }] }],
  },
}));
mk(path.join(HOME, '.claude.json'), JSON.stringify({ mcpServers: { 'ledger-mcp': { command: 'npx', args: ['x'] }, 'ledger-ws': { type: 'ws', url: 'ws://x' } } }));
// one written by hand in another provider's home (it goes to Claude as well - the page says so on its row)
mk(path.join(HOME, '.codex', 'skills', 'ledger-native', 'SKILL.md'), '---\nname: ledger-native\ndescription: written by hand for Codex\n---\nx\n');
mk(path.join(PROJ, 'CLAUDE.md'), '# proj\n');
mk(path.join(PROJ, '.mcp.json'), JSON.stringify({ mcpServers: { 'ledger-proj': { command: 'node', args: ['s.js'] } } }));
// (0.106.11) a hook of the project's own, in a folder Copilot trusts by its own list: Copilot runs it by itself too, so it runs twice there
mk(path.join(PROJ, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo proj-start' }] }] } }));
mk(path.join(HOME, '.copilot', 'config.json'), '// managed automatically\n' + JSON.stringify({ trustedFolders: [PROJ] }) + '\n');
mk(path.join(PROJ, '.claude', 'skills', 'ledger-proj-skill', 'SKILL.md'), '---\nname: ledger-proj-skill\ndescription: p\n---\nx\n');
const SID = '11111111-2222-3333-4444-666666666666';
fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: SID, cwd: PROJ, title: 'open one', createdAt: Date.now() - 60000 }]));
fs.writeFileSync(path.join(CLAUDE, 'projects', 'work', SID + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SID, timestamp: new Date(Date.now() - 50000).toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
const { createServer } = require(SB + '/server');
const S = require(SB + '/lib/sessions');
const { Channels } = require(SB + '/lib/chat');
const TOKEN = 'ab'.repeat(24);
const out = {
  spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTree: async () => ({}),
  openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
  autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
  Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
  shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
};
const WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' };
// The converter's own words for a status (lib/assets.js) and the labels the page had for them before: none of them is to be
// read on the page, but in a line marked as the converter's record of one asset (its own sentence, kept whole for looking up).
const MACHINE = /降級|未驗|驗證通過|看板代行|\b(?:degraded|unverified|verified|converted|blocked|proxy)\b/i, RECORD = '轉換紀錄：';

async function open(kind, view) {
  let b;
  for (const o of kind === 'webkit' ? [{}] : [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw[kind].launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
  if (!b) return null;
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { homeDir: HOME, spawn: out.spawn, transcriptOf: (sid, cwd) => S.findTranscript(sid, cwd, S.DEFAULTS.projectsDir) });
  const port = await freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const ctx = await b.newContext({ viewport: { width: view.w, height: 844 }, hasTouch: !!view.touch, isMobile: !!view.touch, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', (e) => { if (!/ResizeObserver loop/.test(String(e))) errs.push(String(e)); });
  const close = async () => { await b.close(); await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); }); };
  return { p, errs, port, close };
}
const goto = async (o) => {
  await o.p.goto('http://127.0.0.1:' + o.port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
  await o.p.waitForFunction(() => typeof drawSettings === 'function' && typeof sessions !== 'undefined', null, { timeout: 20000 });
  await o.p.evaluate(() => { drawSettings().catch(() => {}); });
  await o.p.waitForSelector('#setAssets', { timeout: 20000 });
};

for (const kind of ['chromium', 'webkit']) for (const view of [{ w: 1300, name: 'a computer' }, { w: 390, touch: true, name: 'a phone' }]) test('the asset ledger on the settings page: ' + view.name + ', ' + kind, async (t) => {
  if (!pw) return t.skip('no playwright');
  const o = await open(kind, view);
  if (!o) return t.skip('no ' + kind + ' here');
  const { p, errs } = o;
  try {
    await goto(o);
    await p.waitForSelector('#setAssets ~ div .seg button', { timeout: 60000 });
    // what the board itself answers: the page is held to these figures, one by one
    const d = await p.evaluate(() => api('/api/assets').then((x) => x.data));
    assert.ok(d.plain, 'the answer carries the reader\'s ledger');
    // (0.106.11) the hooks switch of the settings reaches the ledger: off, the board's own copy of a hook is not there, so the
    // project hook Copilot runs by itself is not said to run twice
    const off = await p.evaluate(async () => { await api('/api/config', { portabilityHooks: false }); try { return (await api('/api/assets')).data.plain.groups.copilot.map((g) => g.id); } finally { await api('/api/config', { portabilityHooks: true }); } });
    assert.ok(off.includes('copilot-hook-unwritten') && !off.includes('copilot-hook-twice'), 'switch off: ' + off.join(' '));
    assert.ok(d.plain.groups.copilot.some((g) => g.id === 'copilot-hook-twice'), 'switch on, as it is unless turned off: twice');
    assert.strictEqual(path.resolve(d.cwd), path.resolve(PROJ), 'the project read is the made-up one');
    assert.ok(d.total >= 10, 'the made-up assets are in the ledger: ' + d.total);
    assert.strictEqual(await p.evaluate(() => document.querySelector('#setAssets').textContent), '資產轉換清冊');
    assert.deepStrictEqual(await p.evaluate(() => [...document.querySelectorAll('#setAssets ~ div .seg button')].map((b) => b.textContent + ':' + b.getAttribute('aria-pressed'))), ['Codex:true', 'Copilot:false', 'Gemini:false']);
    const texts = {};
    for (const who of ['codex', 'copilot', 'gemini']) {
      const W = WORD[who];
      await p.click('#setAssets ~ div .seg button:has-text("' + W + '")');
      // everything folded is opened, as a reader looking for one asset would: the folded parts are drawn when opened
      for (let n = 0; n < 4; n++) await p.evaluate(() => { for (const x of document.querySelectorAll('#setAssets ~ div details:not([open])')) x.open = true; return new Promise((r) => setTimeout(r, 60)); });
      const m = await p.evaluate(() => {
        const box = document.querySelector('#setAssets').parentElement, body = box.querySelector('.seg').nextElementSibling, w = document.documentElement.clientWidth;
        const heads = [...body.querySelectorAll('h3')].map((h) => h.textContent);
        const cards = [...body.querySelectorAll('.auth-row')].filter((r) => [...r.querySelectorAll(':scope > .ar-t > .hint > b')].some((x) => x.textContent === '你要做的：'));
        const btn = [...body.querySelectorAll('button.btn')].find((x) => /^實測 /.test(x.textContent)), over = [...box.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > w + 1);
        let bg = getComputedStyle(document.body).backgroundColor; for (let e = btn.parentElement; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') { bg = c; break; } }
        return { text: body.innerText, pressed: [...box.querySelectorAll('.seg button[aria-pressed="true"]')].map((x) => x.textContent), heads,
          lines: [...body.querySelector('.auth-row').querySelectorAll('.ar-x, .hint')].map((x) => x.textContent),
          cards: cards.map((r) => ({ under: (() => { let e = r; while (e.parentElement && e.parentElement !== body) e = e.parentElement; let h = e.previousElementSibling; while (h && h.tagName !== 'H3') h = h.previousElementSibling; return h ? h.textContent : ''; })(), title: r.querySelector('.ar-x').textContent, act: [...r.querySelectorAll(':scope > .ar-t > .hint')].find((x) => x.querySelector('b')).textContent, rows: r.querySelectorAll('details .auth-row').length, names: [...r.querySelectorAll('details .auth-row .ar-x')].map((x) => x.textContent) })),
          records: [...body.querySelectorAll(':scope > details')].filter((x) => /（\d+ 項/.test(x.querySelector('summary').textContent)).flatMap((x) => [...x.querySelectorAll('.auth-row .hint')].map((h) => h.textContent)).filter((x) => x.startsWith('轉換紀錄：')),
          native: [...body.querySelectorAll(':scope > details .auth-row')].filter((r) => r.querySelector('.ar-x').textContent.startsWith('ledger-native（')).map((r) => [...r.querySelectorAll('.hint')].map((h) => h.textContent)),
          over: over.slice(0, 5).map((x) => x.tagName + '.' + x.className + ' ' + x.textContent.slice(0, 30)), btn: getComputedStyle(btn).backgroundColor, bg, kinds: [...body.querySelectorAll(':scope > details > summary')].map((x) => x.textContent) };
      });
      texts[who] = m.text;
      assert.deepStrictEqual(m.pressed, [W], 'the one picked is the one marked');
      // the four answers, with the board's own figures
      const s = d.plain.summary[who], gs = d.plain.groups[who];
      assert.strictEqual(s.ok + s.differs + s.lost + s.na, d.total, W + ': the four answers are every asset');
      assert.ok(m.lines[0].startsWith('換到 ' + W + '：共 ' + d.total + ' 項'), m.lines[0]);
      assert.ok(m.lines[1].startsWith('● 會帶過去 ' + s.ok + ' 項'), m.lines[1]);
      assert.strictEqual(m.lines[2], '● 帶過去但不一樣 ' + s.differs + ' 項');
      assert.strictEqual(m.lines[3], '● 帶不過去 ' + s.lost + ' 項');
      assert.ok(m.lines[4].startsWith('● 不用帶 ' + s.na + ' 項'), m.lines[4]);
      assert.ok(s.todo ? m.lines[5].startsWith('一定要你動手的有 ' + s.todo + ' 件') : m.lines[5].startsWith('沒有一定要你動手的事'), m.lines[5]);
      // the parts, in the order the reader needs them, each counted in causes
      const want = [['要你動手的', (g) => g.todo, '件'], ['帶不過去的', (g) => !g.todo && g.level === 'lost', '種原因'], ['帶過去但不一樣的', (g) => !g.todo && g.level === 'differs', '種原因'],
        ['看板替你做的（只在看板開的對話有效）', (g) => !g.todo && g.level === 'board', '種原因'], ['不用帶的', (g) => !g.todo && g.level === 'na', '種原因'], ['帶過去了，只是做法不同', (g) => !g.todo && g.level === 'same', '種原因']]
        .map(([title, f, unit]) => [title, gs.filter(f).length, unit]).filter((x) => x[1]).map(([title, n, unit]) => title + '（' + n + ' ' + unit + '）');
      assert.deepStrictEqual(m.heads, [...want, '全部 ' + d.total + ' 項（按類別查）'], W + ': the parts');
      assert.ok(want.length >= 2, W + ': the made-up assets fall in more than one part: ' + want.join(' / '));
      // every cause: its title and count, what to do (never empty), and the assets behind it once opened
      assert.strictEqual(m.cards.length, gs.length, W + ': one card for each cause');
      for (const g of gs) {
        const c = m.cards.find((x) => x.title === g.title + '（' + g.count + ' 項）');
        assert.ok(c, W + ': no card for ' + g.title);
        assert.strictEqual(c.act, '你要做的：' + g.action); assert.ok(g.action.trim().length > 3, g.title + ': says what to do');
        assert.strictEqual(c.rows, new Set(g.items.map((i) => i[0])).size, W + ' / ' + g.title + ': the assets behind it');
        for (const i of new Set(g.items.map((x) => x[0]))) assert.ok(c.names.some((n) => n.startsWith(d.rows[i].name + '（')), W + ' / ' + g.title + ': ' + d.rows[i].name);
      }
      // (0.106.11) the project hook that runs twice on Copilot: its own card under Copilot, with the two ways to get one run and the hook
      // behind it; the folder is trusted, so its MCP is no longer a thing to do; and the other two providers say nothing of either
      const TWICE = '這條 hook 在 Copilot 每次會跑兩次', TRUSTED = '專案的 MCP：Copilot 自己會讀', ASK = 'Copilot 要先信任這個資料夾，才會讀專案的 MCP';
      if (who === 'copilot') {
        const c = m.cards.find((x) => x.title === TWICE + '（1 項）');
        assert.ok(c, 'the card is drawn: ' + m.cards.map((x) => x.title).join(' / '));
        assert.ok(/~\/\.claude\/settings\.json/.test(c.act) && /trustedFolders 拿掉/.test(c.act), c.act);
        assert.deepStrictEqual(c.names.map((n) => n.replace(/（.*$/, '')), ['專案 SessionStart']);
        assert.ok(c.under.startsWith('帶過去但不一樣的（'), 'under the part for what differs: ' + c.under);
        assert.ok(m.cards.every((x) => x.under), 'every card sits under a heading');
        assert.ok(m.cards.some((x) => x.title.startsWith(TRUSTED + '（')) && !m.text.includes(ASK), 'the trusted folder is not asked for again');
      } else assert.ok(!m.text.includes(TWICE) && !m.text.includes(TRUSTED) && !m.text.includes(ASK), W + ': nothing of Copilot\'s folder here');
      // every asset can be looked up by kind, and the made-up ones are named on the page
      assert.strictEqual(m.kinds.filter((k) => /（\d+ 項/.test(k)).reduce((n, k) => n + Number(k.match(/（(\d+) 項/)[1]), 0), d.total, W + ': the kinds add up to every asset');
      for (const name of ['ledger-skill', 'ledger-agent', 'ledger-command', 'ledger-mcp', 'ledger-proj', 'ledger-proj-skill']) assert.ok(m.text.includes(name), W + ': ' + name + ' is on the page');
      // what the converter recorded of each asset is all there, each line marked as its record; outside those lines its words are not read
      const toClaude = (r) => (r.origin && r.origin !== 'claude' && r.providers.claude ? [...r.providers.claude.reasons, ...r.providers.claude.notes] : []);
      const said = d.rows.flatMap((r) => [...r.providers[who].reasons, ...r.providers[who].notes, ...toClaude(r)]).map((x) => RECORD + x);
      // (0.105.0, review: the row of an asset written by hand for another provider had lost its line about Claude)
      assert.strictEqual(m.native.length, 1, W + ': the hand-written Codex skill has one row: ' + JSON.stringify(m.native));
      assert.ok(m.native[0].includes('● Claude 會帶過去'), W + ': its row says it goes to Claude: ' + JSON.stringify(m.native[0]));
      assert.ok(m.native[0].includes(RECORD + '手寫 skill，來源 Codex；轉換產物帶標記，不回寫來源'), W + ': with the record of it: ' + JSON.stringify(m.native[0]));
      assert.ok(said.length > 5, W + ': the made-up assets have things said of them: ' + said.length);
      assert.deepStrictEqual(m.records.slice().sort(), said.slice().sort(), W + ': the record of every asset, marked');
      assert.ok(m.text.includes('是看板記下它怎麼轉的技術細節，給要查原因的人看，不用讀懂。'), W + ': says what a record line is');
      const plain = m.text.split('\n').filter((l) => !l.trim().startsWith(RECORD)), hit = plain.find((l) => MACHINE.test(l));
      assert.ok(!hit, W + ': a converter\'s word on the page: ' + hit);
      for (const g of gs) for (const x of [g.title, g.effect, g.action]) assert.ok(!MACHINE.test(x), W + ' / ' + g.title + ': a converter\'s word in a cause: ' + x);
      assert.ok(m.text.includes('還沒實測過：'), W + ': says the figures were not tried on the provider');
      assert.deepStrictEqual(m.over, [], W + ': nothing out of the window');
      assert.notStrictEqual(m.btn, m.bg, W + ': the button has a colour of its own'); assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(m.btn), m.btn);
    }
    // what is said before a switch to that provider (and on its line in the queue): the same reader's counts, from the board's own answer
    const acc = await p.evaluate(() => api('/api/accounts').then((x) => x.data.assetSummary));
    for (const who of ['codex', 'copilot', 'gemini']) {
      const q = acc[who].plain; assert.ok(q && [q.todo, q.lost, q.differs].every((n) => Number.isInteger(n)), who + ': the summary carries the reader\'s counts');
      const parts = [q.todo ? q.todo + ' 件要你動手' : '', q.lost ? q.lost + ' 項帶不過去' : '', q.differs ? q.differs + ' 項帶過去但不一樣' : ''].filter(Boolean);
      const said = await p.evaluate((w) => { const keep = sideQuotaData; sideQuotaData = Object.assign({}, keep, { assetSummary: w[1] }); try { return assetWarn(w[0]); } finally { sideQuotaData = keep; } }, [who, acc]);
      assert.strictEqual(said, parts.length ? '資產清冊：' + parts.join('、') + '（設定 →「帳號」的資產轉換清冊）。' : '', who + ': the warning before a switch');
      assert.ok(!MACHINE.test(said) && !/轉不過去/.test(said), said);
    }
    assert.ok(['codex', 'copilot', 'gemini'].some((who) => acc[who].plain.todo + acc[who].plain.lost + acc[who].plain.differs > 0), 'the made-up assets give a warning to read');
    // three providers, three ledgers: the same text twice would be one drawing read twice
    assert.strictEqual(new Set(Object.values(texts)).size, 3, 'each provider draws its own');
    assert.deepStrictEqual(errs, []);
  } finally { await o.close(); }
});

test('the asset ledger from a board still running the program before: said so, the model mapping still drawn', async (t) => {
  if (!pw) return t.skip('no playwright');
  const o = await open('chromium', { w: 1300 });
  if (!o) return t.skip('no chromium here');
  const { p, errs } = o;
  try {
    await p.route('**/api/assets', async (r) => {
      if (r.request().method() !== 'GET') return r.continue();
      const res = await r.fetch(), j = await res.json(); delete j.plain;
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
    });
    await goto(o);
    await p.waitForFunction(() => /看板程式還是舊版/.test(document.querySelector('#setAssets').parentElement.textContent), null, { timeout: 60000 });
    const m = await p.evaluate(() => { const box = document.querySelector('#setAssets').parentElement; return { text: box.innerText, seg: box.querySelectorAll('.seg').length, heads: [...box.querySelectorAll('h3')].map((h) => h.textContent) }; });
    assert.ok(m.text.includes('看板程式還是舊版，重開看板之後這裡才會換成新的清冊。'));
    assert.strictEqual(m.seg, 0); assert.deepStrictEqual(m.heads, ['資產轉換清冊', '模型對映']);
    // and its counts for the warning before a switch are the converter's own: not said in its words (they count what is off as lost)
    const warn = await p.evaluate(() => { const keep = sideQuotaData; sideQuotaData = { assetSummary: { codex: { blocked: 3, degraded: 2 }, copilot: { blocked: 0, degraded: 0 }, gemini: { blocked: 0, degraded: 4 } } }; try { return ['codex', 'copilot', 'gemini', 'claude'].map(assetWarn); } finally { sideQuotaData = keep; } });
    assert.deepStrictEqual(warn, ['資產清冊：重開看板後才算得出要處理幾項。', '', '資產清冊：重開看板後才算得出要處理幾項。', '']);
    assert.deepStrictEqual(errs, []);
  } finally { await o.close(); }
});
