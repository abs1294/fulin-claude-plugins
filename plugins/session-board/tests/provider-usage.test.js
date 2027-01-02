'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/provider-usage.test.js
// The war room's per-provider month rows (2026-12-11, lib/provider-usage.js): four providers
// in separate rows, the month filter, and unknown never dressed up as 0. The boundary these
// figures live inside is cc-statusline's docs/data-boundary.md (non-Claude provider usage).
const test = require('node:test');
const assert = require('node:assert');
const P = require('../lib/provider-usage');

const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();   // local noon: the month is the local month

test('noteCodex: replaced, not added; the difference is the month share', () => {
  const u = { input: 0, cached: 0, output: 0, reasoning: 0, turns: 0 };
  P.noteCodex(u, { input: 100, cached: 40, output: 20, reasoning: 5 }, at(2026, 11, 30));
  // a resumed run re-reports the thread total: 100 -> 150 is 50 new, not 250
  P.noteCodex(u, { input: 150, cached: 60, output: 35, reasoning: 5 }, at(2026, 12, 1));
  assert.deepStrictEqual([u.input, u.output, u.turns], [150, 35, 2]);
  assert.deepStrictEqual(u.months['2026-11'], { input: 100, cached: 40, output: 20, reasoning: 5, turns: 1 });
  assert.deepStrictEqual(u.months['2026-12'], { input: 50, cached: 20, output: 15, reasoning: 0, turns: 1 },
    'only the difference lands in December');
  // a total that goes backwards does not rewind the cumulative or the month
  P.noteCodex(u, { input: 10, output: 1 }, at(2026, 12, 2));
  assert.deepStrictEqual([u.input, u.months['2026-12'].input, u.months['2026-12'].turns], [150, 50, 2]);
});

test('noteCopilot: unreported stays unknown; reported credits/tokens land in their month', () => {
  const u = { turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 };
  P.noteCopilotResult(u, {}, at(2026, 12, 3));   // a run that reported nothing
  assert.deepStrictEqual([u.turns, u.credits, u.premiumRequests], [1, null, null]);
  assert.deepStrictEqual(u.months['2026-12'], { turns: 1, credits: null, premiumRequests: null, input: 0, output: 0, tokReported: false });
  P.noteCopilotCall(u, { input: 30, output: 7 }, at(2026, 12, 4));
  P.noteCopilotResult(u, { credits: 2.5, premiumRequests: 1 }, at(2026, 12, 4));
  assert.deepStrictEqual([u.credits, u.premiumRequests, u.input, u.output], [2.5, 1, 30, 7]);
  assert.deepStrictEqual(u.months['2026-12'], { turns: 2, credits: 2.5, premiumRequests: 1, input: 30, output: 7, tokReported: true });
});

test('aggregate: four rows apart, month filtered, Claude calls are not turns', () => {
  const codex = { input: 0, cached: 0, output: 0, reasoning: 0, turns: 0 };
  P.noteCodex(codex, { input: 100, output: 20 }, at(2026, 11, 15));
  P.noteCodex(codex, { input: 160, output: 50 }, at(2026, 12, 15));
  const copilot = { turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 };
  P.noteCopilotCall(copilot, { input: 10, output: 2 }, at(2026, 12, 10));
  P.noteCopilotResult(copilot, { credits: 3 }, at(2026, 12, 10));
  const gemini = P.emptyGemini();
  P.noteGemini(gemini, { input: 100, cached: 10, output: 20, thoughts: 5, total: 125 }, at(2026, 11, 20));
  P.noteGemini(gemini, { input: 160, cached: 40, output: 30, thoughts: 5, total: 195 }, at(2026, 12, 20));
  const convs = [
    { sessionId: 'x1', title: 'one', provider: 'codex', codexUsage: codex, createdAt: at(2026, 11, 1), lastResultAt: at(2026, 12, 15), log: [] },
    { sessionId: 'p1', provider: 'copilot', copilotUsage: copilot, createdAt: at(2026, 12, 1), lastResultAt: at(2026, 12, 10), log: [] },
    { sessionId: 'g1', title: 'gem', provider: 'gemini', geminiUsage: gemini, createdAt: at(2026, 11, 1), lastResultAt: at(2026, 12, 20), log: [] },
    { provider: undefined, createdAt: at(2026, 12, 1) },   // a Claude conversation: not counted here, its row is the month total
  ];
  const dec = P.aggregate(convs, '2026-12', { tok: 9999, n: 42 });
  assert.deepStrictEqual(dec.rows.map((r) => r.provider), ['claude', 'codex', 'copilot', 'gemini', 'antigravity']);
  const [cl, cx, cp, gm] = dec.rows;
  assert.deepStrictEqual([cl.tokens, cl.calls, cl.turns, cl.credits], [9999, 42, null, null]);
  assert.deepStrictEqual([cx.tokens, cx.turns, cx.tokensPartial, cx.conversations], [90, 1, false, 1], 'December only: (160-100)+(50-20)');
  assert.deepStrictEqual([cp.tokens, cp.turns, cp.credits, cp.premiumRequests], [12, 1, 3, null],
    'premium never reported: unknown, while credits were');
  assert.deepStrictEqual([gm.tokens, gm.turns, gm.conversations], [70, 1, 1], 'Gemini December: the total difference 195-125, replaced not added (2026-12-18)');
  assert.deepStrictEqual([cx.list, cp.list, gm.list].map((l) => l.map((c) => [c.sessionId, c.title, c.tokens, c.credits, c.turns])), [[['x1', 'one', 90, null, 1]], [['p1', '', 12, 3, 1]], [['g1', 'gem', 70, null, 1]]], 'the conversations one by one (2026-12-17)');
  const more = [100, 300, 200].map((n, i) => ({ sessionId: 's' + i, provider: 'codex', codexUsage: P.noteCodex(undefined, { input: n, output: 0 }, at(2026, 12, 2)), createdAt: at(2026, 12, 1), log: [] }));
  assert.deepStrictEqual(P.aggregate(more, '2026-12', null).rows[1].list.map((c) => c.tokens), [300, 200, 100], 'most tokens first');
  const cut = P.aggregate([{ sessionId: 'cut', provider: 'copilot', title: 'x', createdAt: at(2026, 12, 1), log: [], copilotUsage: { input: 500, output: 20, turns: 0, months: { '2026-12': { input: 500, output: 20, turns: 0, credits: null, premiumRequests: null, tokReported: true } } } }], '2026-12', null).rows[2];
  assert.deepStrictEqual([cut.tokens, cut.conversations, cut.list.map((c) => [c.tokens, c.credits, c.turns])], [520, 1, [[520, null, 0]]], 'stopped before its result: listed, as its tokens are counted');
  const nov = P.aggregate(convs, '2026-11', { tok: 500, n: 5 });
  assert.deepStrictEqual([nov.rows[1].tokens, nov.rows[1].turns], [120, 1], 'November keeps its own share');
  assert.deepStrictEqual([nov.rows[2].tokens, nov.rows[2].turns, nov.rows[2].credits], [0, 0, 0],
    'no Copilot conversation existed in November: a real 0, not unknown');
});

test('aggregate: unreported Copilot usage is unknown, never 0; partly reported is partial', () => {
  const silent = { turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 };
  P.noteCopilotResult(silent, {}, at(2026, 12, 5));
  const convs = [{ provider: 'copilot', copilotUsage: silent, createdAt: at(2026, 12, 1), log: [] }];
  const cp = P.aggregate(convs, '2026-12', null).rows[2];
  assert.deepStrictEqual([cp.turns, cp.tokens, cp.credits, cp.premiumRequests], [1, null, null, null]);

  const loud = { turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 };
  P.noteCopilotCall(loud, { input: 8, output: 2 }, at(2026, 12, 6));
  P.noteCopilotResult(loud, { credits: 1 }, at(2026, 12, 6));
  convs.push({ provider: 'copilot', copilotUsage: loud, createdAt: at(2026, 12, 1), log: [] });
  const both = P.aggregate(convs, '2026-12', null).rows[2];
  assert.deepStrictEqual([both.tokens, both.tokensPartial, both.credits, both.creditsPartial], [10, true, 1, true],
    'the reported part, marked as only part of it');
});

test('aggregate: pre-bucket cumulative usage is unknown for its possible month, not dumped into it', () => {
  const legacy = { provider: 'codex', codexUsage: { input: 500, cached: 0, output: 100, reasoning: 0, turns: 4 },
    createdAt: at(2026, 11, 20), lastResultAt: at(2026, 12, 8), log: [{ role: 'user', ts: at(2026, 12, 8) }] };
  const dec = P.aggregate([legacy], '2026-12', null).rows[1];
  assert.deepStrictEqual([dec.tokens, dec.turns, dec.legacy], [null, null, 1],
    'it could be December, so December is unknown - not 600, not 0');
  // the same conversation, once a new turn lands, contributes only the new difference
  P.noteCodex(legacy.codexUsage, { input: 560, output: 130 }, at(2026, 12, 9));
  const after = P.aggregate([legacy], '2026-12', null).rows[1];
  assert.deepStrictEqual([after.tokens, after.turns, after.tokensPartial, after.turnsPartial], [90, 1, true, true],
    'at least the new turn; the old 600 stays unattributed');
  // a legacy conversation last active before the month does not cloud it
  const old = { provider: 'codex', codexUsage: { input: 500, output: 100, turns: 4 },
    createdAt: at(2026, 10, 1), lastResultAt: at(2026, 10, 20), log: [] };
  const clean = P.aggregate([old], '2026-12', null).rows[1];
  assert.deepStrictEqual([clean.tokens, clean.turns, clean.legacy], [0, 0, 0]);
  // nor one created after the month
  const later = { provider: 'copilot', copilotUsage: { turns: 2, credits: 5, premiumRequests: null, input: 0, output: 0 },
    createdAt: at(2027, 1, 5), lastResultAt: at(2027, 1, 6), log: [] };
  const decCp = P.aggregate([later], '2026-12', null).rows[2];
  assert.deepStrictEqual([decCp.turns, decCp.credits, decCp.legacy], [0, 0, 0]);
});

test('aggregate: legacy usage does not cloud a future month; an empty Copilot call is not a report', () => {
  const noTimes = { provider: 'codex', codexUsage: { input: 500, output: 100, turns: 4 }, log: [] };
  const future = new Date(); future.setMonth(future.getMonth() + 2);
  const ym = future.getFullYear() + '-' + String(future.getMonth() + 1).padStart(2, '0');
  const row = P.aggregate([noTimes], ym, null).rows[1];
  assert.deepStrictEqual([row.tokens, row.turns, row.legacy], [0, 0, 0], 'usage that already exists cannot belong to a month not started');
  const u = { turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 };
  P.noteCopilotCall(u, {}, at(2026, 12, 5));
  assert.strictEqual(u.months['2026-12'].tokReported, false, 'no numbers carried: still unknown, not a reported 0');
});

// Review 2026-12-12: a month kept before call counts existed has a total with
// no `n`; its calls are unknown, not 0. The bucket field is premiumRequests
// everywhere now, and a bucket written under the old `premium` name still
// counts (and is migrated by the next note).
test('aggregate: old month calls unknown; old premium bucket name still counts', () => {
  const old = P.aggregate([], '2025-01', { tok: 1234 }).rows[0];
  assert.deepStrictEqual([old.tokens, old.calls], [1234, null], 'no n recorded: unknown, never 0');
  assert.strictEqual(P.aggregate([], '2025-01', { tok: 1, n: 0 }).rows[0].calls, 0, 'a recorded 0 is a real 0');
  const u = { turns: 1, credits: 2, premiumRequests: 3, input: 0, output: 0,
    months: { '2026-12': { turns: 1, credits: 2, premium: 3, input: 0, output: 0, tokReported: false } } };
  const convs = [{ provider: 'copilot', copilotUsage: u, createdAt: at(2026, 12, 1), log: [] }];
  const cp = P.aggregate(convs, '2026-12', null).rows[2];
  assert.deepStrictEqual([cp.premiumRequests, cp.premiumRequests], [3, 3], 'old bucket name read; alias agrees');
  P.noteCopilotResult(u, { premiumRequests: 1 }, at(2026, 12, 20));
  assert.deepStrictEqual([u.months['2026-12'].premiumRequests, 'premium' in u.months['2026-12']], [4, false],
    'next note migrates the bucket to the unified name');
  // the month key is monthly.js's own (2026-12-12), not a second copy
  const Monthly = require('../lib/monthly');
  assert.strictEqual(P.ymOf(at(2026, 12, 31)), Monthly.ymOf(new Date(at(2026, 12, 31))));
  assert.deepStrictEqual(Object.keys(P.emptyCopilot()).sort(), ['credits', 'input', 'output', 'premiumRequests', 'turns']);
});

test('Codex: every run on this computer when cc-statusline has them, the board\'s own when not (2026-12-24)', () => {
  const u = P.noteCodex(null, { input: 100, cached: 0, output: 10, reasoning: 0 }, new Date(2026, 11, 5).getTime());
  const convs = [{ sessionId: 'x1', title: '測試', provider: 'codex', threadId: 'th', codexUsage: u, createdAt: new Date(2026, 11, 1).getTime(), log: [] }];
  const all = { v: 1, at: 1, month: '2026-12', turns: 6, tokens: 1000, runs: 2, sessions: [['r1', 'proj', 'claude', 890, 5, 9], ['th', 'work', 'board', 110, 1, 8]] };
  const cx = P.aggregate(convs, '2026-12', null, all).rows[1];
  assert.deepStrictEqual([cx.all, cx.tokens, cx.turns, cx.conversations], [true, 1000, 6, 2]);
  assert.deepStrictEqual(cx.sources.map((x) => [x.name, x.tokens, x.turns]), [['claude', 890, 5], ['board', 110, 1]]);
  assert.deepStrictEqual(cx.list.map((x) => [x.sessionId, x.title, x.project]), [['', '', 'proj'], ['x1', '測試', 'work']], 'a board conversation is known by its thread');
  for (const none of [null, undefined, Object.assign({}, all, { runs: 0, turns: 0, sessions: [] })]) { const own = P.aggregate(convs, '2026-12', null, none).rows[1]; assert.deepStrictEqual([own.all, own.tokens, own.turns], [undefined, 110, 1]); }
});

test('codexMonth: no collector is null; one that fails leaves the figures there were; a file that cannot be read is null; asked once a minute', () => {
  const fs = require('fs'), os = require('os'), path = require('path'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cxm-'));
  try {
    const D = path.join(H, '.claude', 'usage-data', 'codex'), tool = path.join(H, 'tool.js'), ran = path.join(H, 'ran');
    fs.mkdirSync(D, { recursive: true });
    fs.writeFileSync(tool, 'require("fs").appendFileSync(' + JSON.stringify(ran) + ', "x"); process.exit(1);');
    fs.writeFileSync(path.join(D, '2026-12.json'), JSON.stringify({ v: 1, at: 5, month: '2026-12', turns: 1, tokens: 2, runs: 1, sessions: [] }));
    fs.writeFileSync(path.join(D, '2026-11.json'), '{half');
    const code = 'const { codexMonth } = require(' + JSON.stringify(path.resolve(__dirname, '..', 'lib', 'provider-usage.js')) + '), tool = ' + JSON.stringify(tool) + ';'
      + '(async () => console.log(JSON.stringify([await codexMonth("2026-12", false, { tool: null }), await codexMonth("2026-12", false, { tool }), await codexMonth("2026-11", false, { tool }), await codexMonth("bad", true, { tool })])))()';
    const r = require('child_process').spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: Object.assign({}, process.env, { USERPROFILE: H, HOME: H }) });
    const [none, failed, broken, bad] = JSON.parse(r.stdout);
    assert.strictEqual(none, null); assert.strictEqual(failed.at, 5); assert.strictEqual(broken, null); assert.strictEqual(bad, null);
    assert.strictEqual(fs.readFileSync(ran, 'utf8'), 'x');
  } finally { fs.rmSync(H, { recursive: true, force: true }); }
});

test('aggregate: every Copilot conversation on this computer when there is such a file, and the turns a tool wrote no tokens for', () => {
  const P = require('../lib/provider-usage'), at = new Date(2026, 11, 1).getTime();
  const convs = [{ sessionId: 'b1', title: '看板的', provider: 'copilot', copilotSessionId: 'cp', copilotUsage: P.emptyCopilot(), createdAt: at, log: [] }];
  const all = { v: 1, at: 7, month: '2026-12', turns: 5, noTokens: 2, tokens: 900, credits: 1.5, noCredits: 0, premiumRequests: 4, runs: 2, sessions: [['zz', 'proj', '', 600, 3, 9, 2, 1, 3], ['cp', 'work', '', 300, 2, 8, 0, 0.5, 1]] };
  const kept = JSON.stringify(all), row = P.aggregate(convs, '2026-12', null, null, all).rows[2];
  assert.deepStrictEqual([row.all, row.at, row.tokens, row.turns, row.noTokens, row.credits, row.creditsPartial, row.premiumRequests, row.conversations], [true, 7, 900, 5, 2, 1.5, false, 4, 2]);
  assert.deepStrictEqual(row.sources.map((x) => [x.name, x.tokens]), [['other', 600], ['board', 300]]);
  assert.deepStrictEqual(row.list.map((x) => [x.sessionId, x.title, x.project, x.credits, x.premiumRequests]), [['', '', 'proj', 1, 3], ['b1', '看板的', 'work', 0.5, 1]]);
  assert.strictEqual(JSON.stringify(all), kept, 'the file\'s own rows are not changed');
  assert.strictEqual(P.aggregate(convs, '2026-12', null, null, Object.assign({}, all, { noCredits: 1 })).rows[2].creditsPartial, true);
  for (const none of [null, Object.assign({}, all, { runs: 0, turns: 0, sessions: [] })]) assert.strictEqual(P.aggregate(convs, '2026-12', null, null, none).rows[2].all, undefined);
  // Gemini the same way, with how the month compared
  const gem = [{ sessionId: 'g1', title: '看板的', provider: 'gemini', geminiSessionId: 'cp', geminiUsage: P.emptyGemini(), createdAt: at, log: [] }];
  const g = P.aggregate(gem, '2026-12', null, null, null, Object.assign({}, all, { credits: undefined, premiumRequests: undefined, check: { runs: 2, off: 0 } })).rows[3];
  assert.deepStrictEqual([g.all, g.tokens, g.turns, g.noTokens, g.credits, g.premiumRequests, g.conversations, g.check.runs], [true, 900, 5, 2, null, null, 2, 2]);
  assert.deepStrictEqual(g.list.map((x) => [x.sessionId, x.source]), [['', 'other'], ['g1', 'board']]); assert.strictEqual(row.check, null);
  // Codex's: how many are left out; a file from before they were counted does not say 0
  const cx = { v: 1, at: 1, month: '2026-12', turns: 3, tokens: 10, runs: 1, sessions: [['r', 'p', 'exec', 10, 3, 9]] };
  assert.strictEqual(P.aggregate([], '2026-12', null, cx).rows[1].noTokens, null);
  assert.strictEqual(P.aggregate([], '2026-12', null, Object.assign({ noTokens: 1 }, cx)).rows[1].noTokens, 1);
});

test('claudeCheck: the month as it was compared; none yet, another shape or another month is null', () => {
  const fs = require('fs'), os = require('os'), path = require('path'), H = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-chk-'));
  try {
    const D = path.join(H, '.claude', 'usage-data'), f = path.join(D, 'check.json'); fs.mkdirSync(D, { recursive: true });
    const ask = (ym) => JSON.parse(require('child_process').spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(' + JSON.stringify(path.resolve(__dirname, '..', 'lib', 'provider-usage.js')) + ').claudeCheck(' + JSON.stringify(ym) + ')))'], { encoding: 'utf8', env: Object.assign({}, process.env, { USERPROFILE: H, HOME: H }) }).stdout);
    assert.strictEqual(ask('2026-12'), null);
    fs.writeFileSync(f, JSON.stringify({ v: 1, at: 5, unread: 2, months: { '2026-12': { records: 9, compared: 9, low: 1 } } }));
    assert.deepStrictEqual(ask('2026-12'), { records: 9, compared: 9, low: 1, at: 5, unread: 2 }); assert.strictEqual(ask('2026-11'), null);
    // a tool's month brings its own along
    fs.mkdirSync(path.join(D, 'gemini')); const T = path.join(H, 't.js'); fs.writeFileSync(T, '');
    fs.writeFileSync(path.join(D, 'gemini', '2026-12.json'), JSON.stringify({ v: 1, at: 1, month: '2026-12', sessions: [] }));
    const month = () => JSON.parse(require('child_process').spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(path.resolve(__dirname, '..', 'lib', 'provider-usage.js')) + ').geminiMonth("2026-12", true, { tool: ' + JSON.stringify(T) + ' }).then((x) => console.log(JSON.stringify(x)))'], { encoding: 'utf8', env: Object.assign({}, process.env, { USERPROFILE: H, HOME: H }) }).stdout);
    assert.strictEqual(month().check, null);
    fs.writeFileSync(path.join(D, 'gemini', 'check.json'), JSON.stringify({ v: 1, at: 6, unread: 0, months: { '2026-12': { runs: 3, compared: 3, gone: 0, off: 0, tok: 0 } } }));
    assert.deepStrictEqual(month().check, { runs: 3, compared: 3, gone: 0, off: 0, tok: 0, at: 6, unread: 0 });
    fs.writeFileSync(f, '{half'); assert.strictEqual(ask('2026-12'), null);
  } finally { fs.rmSync(H, { recursive: true, force: true }); }
});

test('the collectors are found, asked and read without being told where they are (2026-12-24: 1.19.0\'s were not)', (t) => {
  const fs = require('fs'), path = require('path'), beside = path.resolve(__dirname, '..', '..', 'cc-statusline'); if (!fs.existsSync(path.join(beside, 'scripts', 'gemini-usage.js'))) return t.skip('no cc-statusline beside');
  const H = require('./_tmp').tmpDir('sb-find-');
  // one installed, whose file has not the word in it
  const inst = path.join(H, 'cc'), list = path.join(H, 'i.json'); fs.mkdirSync(path.join(inst, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(inst, 'scripts', 'codex-usage.js'), 'main(1);');
  fs.writeFileSync(list, JSON.stringify({ plugins: { 'cc-statusline@fulin-plugins': [{ version: '1.19.0', installPath: inst }] } }));
  assert.strictEqual(P.findUsage('codex', { here: path.join(H, 'x', 'y'), installed: list }), path.join(inst, 'scripts', 'codex-usage.js'));
  assert.strictEqual(P.findUsage('gemini', { here: path.join(H, 'x', 'y'), installed: list }), null, 'a version without it');
  for (const n of ['codex', 'copilot', 'gemini', 'antigravity']) {
    // boards already out look for the word
    assert.ok(require('../lib/quota').findTool(path.join('scripts', n + '-usage.js')), n + ': found by an older board');
    const r = require('child_process').spawnSync(process.execPath, ['-e', 'const d = new Date(), P = require(' + JSON.stringify(path.resolve(__dirname, '..', 'lib', 'provider-usage.js')) + '); P.' + n + 'Month(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), true).then((x) => console.log(JSON.stringify(x)))'], { encoding: 'utf8', env: Object.assign({}, process.env, { USERPROFILE: H, HOME: H, CODEX_HOME: '', COPILOT_HOME: '', GEMINI_CLI_HOME: '', ANTIGRAVITY_CLI_HOME: '' }) });
    const x = JSON.parse(r.stdout); assert.ok(x, n + ' ' + r.stderr); assert.deepStrictEqual([x.v, x.tokens, x.sessions, x.check], [1, 0, [], null], n);
  }
});

// ---- Antigravity's row (2026-12-28) -----------------------------------------------------------------------------------
test('Antigravity\'s row: the board\'s own turns by month, added - and cc-statusline\'s month of every run in their place when it has one, the board\'s own told by the session id', () => {
  const u = P.emptyAntigravity();
  // (the board's shape, as lib/antigravity.js usageOf fills it: cached inside input, thoughts inside output, total = input + output)
  P.noteAntigravity(u, { input: 1000, cached: 0, output: 60, thoughts: 10, total: 1060 }, at(2026, 11, 30));
  P.noteAntigravity(u, { input: 1200, cached: 900, output: 40, thoughts: 0, total: 1240 }, at(2026, 12, 2));
  P.noteAntigravity(u, { input: 1300, cached: 1100, output: 30, thoughts: 5 }, at(2026, 12, 3));   // (a turn that said no total: its input + output count all the same - 1,330)
  const convs = [{ sessionId: 'a1', title: 'agy 的', provider: 'antigravity', agySessionId: 'S-board', agyUsage: u, createdAt: at(2026, 11, 1), lastResultAt: at(2026, 12, 3), log: [] },
    { sessionId: 'a2', title: '沒跑過', provider: 'antigravity', createdAt: at(2026, 12, 1), log: [] },
    { sessionId: 'g1', title: 'gem', provider: 'gemini', geminiUsage: P.noteGemini(P.emptyGemini(), { input: 5, output: 5, total: 10 }, at(2026, 12, 1)), createdAt: at(2026, 12, 1), log: [] }];
  const dec = P.aggregate(convs, '2026-12', null), row = dec.rows[4];
  assert.strictEqual(row.provider, 'antigravity');
  assert.deepStrictEqual([row.tokens, row.tokensPartial, row.turns, row.turnsPartial, row.conversations, row.legacy, row.credits, row.premiumRequests, row.all], [1240 + 1330, false, 2, false, 1, 0, null, null, undefined], 'December\'s two turns, each its own figures, added');
  assert.deepStrictEqual(row.list, [{ sessionId: 'a1', title: 'agy 的', tokens: 2570, credits: null, premiumRequests: null, turns: 2 }]);
  assert.deepStrictEqual([dec.rows[3].tokens, dec.rows[3].conversations], [10, 1], 'Gemini\'s row has Gemini\'s only');
  const nov = P.aggregate(convs, '2026-11', null).rows[4];
  assert.deepStrictEqual([nov.tokens, nov.turns, nov.conversations], [1060, 1, 1]);
  const oct = P.aggregate(convs, '2026-10', null).rows[4];
  assert.deepStrictEqual([oct.tokens, oct.turns, oct.conversations, oct.legacy], [0, 0, 0, 0], 'a month with none of it is 0, not unknown: its buckets are as old as its figures');
  // every run on this computer (cc-statusline's file, Gemini's shape): taken when it has any and no fewer turns than the board counted
  const all = { v: 1, at: 7, month: '2026-12', turns: 9, noTokens: 1, tokens: 5200, in: 4000, cached: 900, out: 1200, reason: 0, runs: 2, sessions: [['S-term', 'side', '', 2630, 7, 9, 1], ['S-board', 'work', '', 2570, 2, 8, 0]], check: { runs: 2, off: 0 } };
  const kept = JSON.stringify(all), r = P.aggregate(convs, '2026-12', null, null, null, null, all).rows[4];
  assert.deepStrictEqual([r.all, r.at, r.tokens, r.tokensPartial, r.turns, r.noTokens, r.conversations, r.legacy, r.credits, r.premiumRequests, r.check.runs], [true, 7, 5200, false, 9, 1, 2, 0, null, null, 2]);
  assert.deepStrictEqual(r.sources.map((x) => [x.name, x.tokens, x.turns, x.runs]), [['other', 2630, 7, 1], ['board', 2570, 2, 1]]);
  assert.deepStrictEqual(r.projects.map((x) => [x.name, x.tokens]), [['side', 2630], ['work', 2570]]);
  assert.deepStrictEqual(r.list.map((x) => [x.sessionId, x.title, x.project, x.source, x.tokens, x.turns]), [['', '', 'side', 'other', 2630, 7], ['a1', 'agy 的', 'work', 'board', 2570, 2]]);
  assert.strictEqual(JSON.stringify(all), kept, 'the file\'s own rows are not changed');
  // ... and in nobody else's row; another provider's file does not land in its row
  const others = P.aggregate(convs, '2026-12', null, null, null, null, all).rows;
  assert.deepStrictEqual(others.slice(0, 4).map((x) => x.all), [undefined, undefined, undefined, undefined]);
  assert.strictEqual(P.aggregate(convs, '2026-12', null, null, null, all).rows[4].all, undefined, 'Gemini\'s file is Gemini\'s');
  // none, an empty one, or one with fewer turns than the board itself counted (not brought up to date): the board's own stays
  for (const none of [null, undefined, Object.assign({}, all, { runs: 0, turns: 0, sessions: [] }), Object.assign({}, all, { turns: 1 })]) {
    const own = P.aggregate(convs, '2026-12', null, null, null, null, none).rows[4];
    assert.deepStrictEqual([own.all, own.tokens, own.turns], [undefined, 2570, 2]);
  }
});

test('antigravityMonth: cc-statusline\'s file of the month with how it compared; no collector, no file, another month\'s or another shape is null - and the collector is asked first', () => {
  const fs = require('fs'), path = require('path'), H = require('./_tmp').tmpDir('sb-agymonth-');
  const D = path.join(H, '.claude', 'usage-data', 'antigravity'), ran = path.join(H, 'ran.log'), T = path.join(H, 't.js');
  fs.mkdirSync(D, { recursive: true });
  fs.writeFileSync(T, "require('fs').appendFileSync(" + JSON.stringify(ran) + ", process.argv.slice(2).join(' ') + ';');");
  const ask = (ym, tool) => JSON.parse(require('child_process').spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(path.resolve(__dirname, '..', 'lib', 'provider-usage.js')) + ').antigravityMonth(' + JSON.stringify(ym) + ', true, { tool: ' + JSON.stringify(tool) + ' }).then((x) => console.log(JSON.stringify(x)))'], { encoding: 'utf8', env: Object.assign({}, process.env, { USERPROFILE: H, HOME: H }) }).stdout);
  const file = { v: 1, at: 3, month: '2026-12', turns: 2, noTokens: 0, tokens: 1500, in: 1200, cached: 200, out: 300, reason: 0, runs: 1, sessions: [['S', 'work', '', 1500, 2, 9, 0]] };
  assert.strictEqual(ask('2026-12', T), null, 'no file yet');
  assert.strictEqual(fs.readFileSync(ran, 'utf8'), '--refresh;', 'asked to bring it up to date all the same');
  fs.writeFileSync(path.join(D, '2026-12.json'), JSON.stringify(file));
  assert.deepStrictEqual(ask('2026-12', T), Object.assign({}, file, { tool: 'antigravity', check: null }), 'the month, not compared yet');
  fs.writeFileSync(path.join(D, 'check.json'), JSON.stringify({ v: 1, at: 6, unread: 1, months: { '2026-12': { runs: 1, compared: 1, gone: 0, off: 0, tok: 0 } } }));
  assert.deepStrictEqual(ask('2026-12', T).check, { runs: 1, compared: 1, gone: 0, off: 0, tok: 0, at: 6, unread: 1 });
  assert.strictEqual(ask('2026-12', null), null, 'a cc-statusline from before the collector: the file is not read, the board shows its own');
  assert.strictEqual(ask('2026-11', T), null, 'another month');
  fs.writeFileSync(path.join(D, '2026-11.json'), JSON.stringify(file));
  assert.strictEqual(ask('2026-11', T), null, 'a file that says it is another month\'s');
  fs.writeFileSync(path.join(D, '2026-12.json'), JSON.stringify(Object.assign({}, file, { v: 2 })));
  assert.strictEqual(ask('2026-12', T), null, 'a shape this board does not know');
  fs.writeFileSync(path.join(D, '2026-12.json'), '{half');
  assert.strictEqual(ask('2026-12', T), null);
  // Gemini's file beside it is not read as Antigravity's
  fs.mkdirSync(path.join(H, '.claude', 'usage-data', 'gemini'), { recursive: true });
  fs.writeFileSync(path.join(H, '.claude', 'usage-data', 'gemini', '2026-12.json'), JSON.stringify(file));
  assert.strictEqual(ask('2026-12', T), null);
});

test('a provider\'s month in the shape of Claude\'s: days, models, who did it, conversations by name; nothing of it from an older file (2027-01-02)', () => {
  const fs = require('fs'), path = require('path'), H = require('./_tmp').tmpDir('sb-page-');   // (the folder each was read from is in its file)
  try {
    fs.writeFileSync(path.join(H, 'session_index.jsonl'), ['{"id":"o","thread_name":"old name"}', '{broken', '{"id":"o","thread_name":"Codex Companion Task: 查一下"}', ''].join('\n'));
    const all = { v: 1, tool: 'codex', home: H, at: 7, month: '2026-12', turns: 3, noTokens: 0, tokens: 3600, runs: 2, sessions: [['o', 'work', 'exec', 3300, 2, 9, 0], ['th', 'work', 'board', 300, 1, 8, 0]],
      models: [['gpt-5.6-terra', 1, 1], ['odd', 0, 0]], roles: ['', 'looker'], cells: [[1, 0, 0, 0, 1000, 100, 50, 850, 0.5, 2], [3, 0, 1, 1, 1000, 300, 0, 0, 0, 1], [3, 1, 0, 0, 200, 50, 0, 50, 0.25, 1]], stats: [[2, 100, 400, 2], [0, 50, null, 1]] };
    const convs = [{ sessionId: 'b1', title: '看板的', provider: 'codex', threadId: 'th', createdAt: new Date(2026, 11, 1).getTime(), log: [] }];
    const m = P.aggregate(convs, '2026-12', null, all).rows[1].month;
    assert.deepStrictEqual([m.ok, m.daysInMonth, m.days.length, m.priced, m.noWritten, m.computedAt], [true, 31, 31, true, false, 7]);
    assert.deepStrictEqual([1, 2, 3].map((d) => [m.days[d - 1].tok, m.days[d - 1].cost, m.days[d - 1].n]), [[2000, 0.5, 2], [0, 0, 0], [1600, 0.25, 2]]);
    assert.strictEqual(m.days.reduce((n, d) => n + d.tok, 0), all.tokens, 'the days come to the month');
    assert.deepStrictEqual(m.slice.sessions.map((s) => [s[0], s[2]]), [['o', '查一下'], ['b1', '看板的']], 'by the name it has here, or by the last the tool gave it');
    assert.deepStrictEqual(m.slice.roles, ['src:exec', 'sub:looker', 'src:board']);
    assert.deepStrictEqual(m.stats, { o: [2, 100, 400, 2], b1: [0, 50, null, 1] });
    assert.strictEqual(P.costOfMonth(all), 0.75);
    // two subagents of one name are two runs of one role
    const two = P.aggregate(convs, '2026-12', null, Object.assign({}, all, { roles: ['', '?', '?'], cells: [[1, 0, 0, 0, 9, 1, 0, 0, 0.1, 1], [1, 0, 0, 1, 9, 1, 0, 0, 0.1, 1], [1, 0, 0, 2, 9, 1, 0, 0, 0.1, 1], [2, 0, 0, 2, 9, 1, 0, 0, 0.1, 1]] })).rows[1].month.slice;
    assert.deepStrictEqual([two.roles, two.runs.length, new Set(two.runs.filter((r) => r[3]).map((r) => r[1])).size], [['src:exec', 'sub:?'], 3, 1]);
    for (const k of ['models', 'roles', 'cells', 'stats']) { const old = Object.assign({}, all); delete old[k]; assert.strictEqual(P.aggregate(convs, '2026-12', null, old).rows[1].month, null, 'without ' + k); }
    assert.strictEqual(P.costOfMonth({ sessions: [] }), null); assert.strictEqual(P.costOfMonth(null), null);
    assert.strictEqual(P.aggregate(convs, '2026-12', null, Object.assign({}, all, { models: [['odd', 0, 0]], cells: [[1, 0, 0, 0, 1, 1, 0, 0, 0, 1]] })).rows[1].month.priced, false, 'no price for any model of it');
    // Copilot's own names: as its yaml writes them; an id is never a way out of the folder
    const put = (id, text) => { fs.mkdirSync(path.join(H, 'session-state', id), { recursive: true }); fs.writeFileSync(path.join(H, 'session-state', id, 'workspace.yaml'), text); };
    put('c1', 'id: c1\nname: 修好登入\n'); put('c2', "name: 'it''s one'\r\n"); put('c3', 'name: "a \\"b\\""\n'); put('c4', 'name: |-\n  x\n'); fs.writeFileSync(path.join(H, 'workspace.yaml'), 'name: out\n');
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', '..'], cp = Object.assign({}, all, { tool: 'copilot', sessions: ids.map((id) => [id, 'p', '', 1, 1, 9, 0, 1, 1]), roles: [''], cells: ids.map((_, i) => [1, i, 0, 0, 1, 0, 0, 0, 0.01, 1]), stats: ids.map(() => [null, null, null, 1]) });
    assert.deepStrictEqual(P.aggregate([], '2026-12', null, null, cp).rows[2].month.slice.sessions.map((s) => s[2]), ['修好登入', "it's one", 'a "b"', '', '', '']);
  } finally { fs.rmSync(H, { recursive: true, force: true }); }
});
