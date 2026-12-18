'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/relayqueue.test.js
// The unified relay queue + cross-provider handoff (2026-12-11, stage 2): the user-assembled queue in
// lib/accounts.js + lib/relayqueue.js, migration of a 0.61 accounts.json, availability and the relay
// preview, and lib/handoff.js with a fake Claude and a fake Codex process.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeProviders, noSync } = require('./_fake');   // the fake Claude/Codex, shared (2026-12-11)
const { Accounts } = require('../lib/accounts');
const RQ = require('../lib/relayqueue');
const Handoff = require('../lib/handoff');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-relayqueue-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

const quota = (pct, resetsAt = 2000000000000) => pct === null
  ? { fiveHour: null, sevenDay: null, seenAt: 0, from: '' }
  : { fiveHour: { pct, resetsAt }, sevenDay: null, seenAt: 1, from: 'asked' };

function setup(quotas = {}, o = {}) {
  const home = tmp(), data = path.join(home, '.claude', 'session-board');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  const acc = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: home, dataDir: data,
    quotaOf: (a) => quotas[a.id] || quota(null),
    codexInstalled: () => !!o.codex,
    copilotInstalled: () => !!o.copilot,
    geminiInstalled: () => !!o.gemini,
  });
  return { home, data, acc, quotas };
}
const signIn = (acc, id) => fs.writeFileSync(path.join(acc.profileDir(id), '.credentials.json'), '{}');
const item = (provider, accountId, enabled = true) => ({ provider, accountId, enabled });

test('migration: a 0.61 accounts.json becomes the queue, same order and current; nothing is added by itself', () => {
  const home = tmp(), data = path.join(home, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify({
    accounts: [{ id: 'work', name: '公司', plan: 'Max' }, { id: 'side', name: '副帳號', plan: '' }],
    current: 'work', threshold: 95, snoozed: {}, switches: [], relayLog: [],
  }));
  const acc = new Accounts(path.join(data, 'accounts.json'), { homeDir: home, dataDir: data, quotaOf: () => quota(null), codexInstalled: () => true });
  assert.deepStrictEqual(acc.items().map((i) => i.id), ['claude:default', 'claude:work', 'claude:side']);
  assert.strictEqual(acc.state.currentItem, 'claude:work');
  assert.strictEqual(acc.state.current, 'work');
  assert.strictEqual(acc.state.threshold, 95);
  assert.strictEqual(acc.defaultProvider(), 'claude');
  assert.ok(!acc.items().some((i) => i.provider !== 'claude'), 'Codex/Copilot are added by the user, not by migration');
  // sources offer them, with plan labels
  assert.deepStrictEqual(acc.sourcesView().map((i) => i.id),
    ['claude:default', 'claude:work', 'claude:side', 'codex:plus', 'codex:api-key', 'copilot:free', 'copilot:pro', 'gemini:code-assist', 'gemini:api-key']);
});

test('assembly: add, reorder, disable, remove - persisted; the current item and duplicates are protected', () => {
  const { acc, data } = setup({}, { codex: true });
  const b = acc.add('公司', 'Max').account;
  assert.deepStrictEqual(acc.items().map((i) => i.id), ['claude:default', 'claude:' + b.id], 'a new account joins the queue at the end, as in 0.61');
  let r = acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('copilot', 'free'), item('claude', b.id)]);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(acc.items().map((i) => i.display || RQ.displayOf(i)), ['Claude · 預設帳號', 'Codex · Plus', 'Copilot · Free', 'Claude · 公司']);
  // reorder + disable
  r = acc.setQueue([item('claude', 'default'), item('claude', b.id), item('codex', 'plus', false), item('copilot', 'free')]);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(acc.items()[2].enabled, false);
  // remove
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'plus')]).ok, true);
  // protections
  assert.strictEqual(acc.setQueue([item('codex', 'plus')]).ok, false, 'the current item cannot be removed');
  assert.strictEqual(acc.setQueue([item('claude', 'default', false), item('codex', 'plus')]).ok, false, 'nor disabled');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('codex', 'plus')]).ok, false, 'no duplicates');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('claude', 'gone')]).ok, false, 'no account that is not in the registry');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'bad label!')]).ok, false, 'plan labels are labels');
  // persisted across a reload
  const again = new Accounts(path.join(data, 'accounts.json'), { homeDir: tmp(), dataDir: data, quotaOf: () => quota(null), codexInstalled: () => true });
  assert.deepStrictEqual(again.items().map((i) => i.id), ['claude:default', 'codex:plus']);
  assert.strictEqual(again.state.currentItem, 'claude:default');
  // removing the Claude account takes its queue item with it
  acc.setQueue([item('claude', 'default'), item('claude', b.id), item('codex', 'plus')]);
  assert.strictEqual(acc.remove(b.id).ok, true);
  assert.deepStrictEqual(acc.items().map((i) => i.id), ['claude:default', 'codex:plus']);
});

test('availability: Claude by sign-in and quota (unknown is usable), Codex/Copilot by install', () => {
  const { acc, quotas } = setup({ default: quota(50) }, { codex: false });
  const b = acc.add('公司', '').account;
  const av = (provider, accountId) => acc.availability(RQ.normalizeItem({ provider, accountId }, acc.queue()));
  assert.deepStrictEqual([av('claude', 'default').usable, av('claude', 'default').status], [true, '額度已用 50%']);
  assert.deepStrictEqual([av('claude', b.id).usable, av('claude', b.id).status], [false, '未登入']);
  signIn(acc, b.id);
  assert.deepStrictEqual([av('claude', b.id).usable, av('claude', b.id).status, av('claude', b.id).quotaKnown], [true, '已登入，額度未知', false], 'quota unknown: usable, said as unknown');
  quotas[b.id] = quota(100);
  assert.deepStrictEqual([av('claude', b.id).usable, av('claude', b.id).status], [false, '額度用完']);
  assert.deepStrictEqual([av('codex', 'plus').usable, av('codex', 'plus').status], [false, '未安裝']);
  assert.deepStrictEqual([av('copilot', 'free').usable, av('copilot', 'free').status], [false, '未安裝']);
  const { acc: acc2 } = setup({}, { codex: true, copilot: true });
  const av2 = acc2.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc2.queue()));
  assert.deepStrictEqual([av2.usable, av2.status, av2.quotaKnown], [true, '已安裝，額度未知', false]);
  const av3 = acc2.availability(RQ.normalizeItem({ provider: 'copilot', accountId: 'free' }, acc2.queue()));
  assert.deepStrictEqual([av3.usable, av3.status, av3.quotaKnown], [true, '已安裝，額度未知', false], 'Copilot Free installed: usable, quota unknown');
  // planLabelOnly only with a plan picked (2026-12-11): normalize and availability agree, and a
  // queue item with no accountId shows no "just a label" line
  assert.strictEqual(RQ.normalizeItem({ provider: 'codex', accountId: '' }, acc.queue()).planLabelOnly, false);
  assert.strictEqual(RQ.normalizeItem({ provider: 'copilot' }, acc.queue()).planLabelOnly, false);
  assert.strictEqual(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue()).planLabelOnly, true);
  assert.strictEqual(av('codex', '').planLabelOnly, false);
  acc2.setQueue([item('claude', 'default'), item('codex', '')]);
  assert.strictEqual(acc2.queueView().find((i) => i.provider === 'codex').planLabelOnly, false, 'the view does not resurrect it');
});

test('preview and reminder: first enabled usable after current, no wrap, no next = no reminder', () => {
  const { acc, quotas } = setup({ default: quota(99) }, { codex: true });
  const b = acc.add('公司', '').account; signIn(acc, b.id); quotas[b.id] = quota(100);   // used up
  acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item('claude', b.id), item('codex', 'plus', false)]);
  assert.strictEqual(acc.nextItem(), null, 'uninstalled copilot, used-up account and disabled codex are all skipped');
  assert.strictEqual(acc.relayDue(), null, 'no next usable item: no reminder at all');
  acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item('codex', 'plus'), item('claude', b.id)]);
  assert.strictEqual(acc.nextItem().id, 'codex:plus');
  const due = acc.relayDue();
  assert.strictEqual(due.to.provider, 'codex');
  assert.strictEqual(due.to.name, 'Codex · Plus');
  assert.strictEqual(due.to.itemId, 'codex:plus');
  assert.strictEqual(due.from.itemId, 'claude:default');
  assert.strictEqual(acc.queueView().find((i) => i.next).id, 'codex:plus', 'the editor preview marks the same item');
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snooze still silences this window');
  quotas.default = quota(99, 2000003600000);
  assert.ok(acc.relayDue(), 'a new window asks again');
  // no wrap-around: sitting on the last item, earlier usable items are not a preview
  assert.strictEqual(acc.switchItem('codex:plus', 'relay').ok, true);
  assert.strictEqual(acc.nextItem(), null, 'the used-up account after Codex is not usable, and nothing wraps back');
  assert.strictEqual(acc.relayDue(), null, 'sitting on Codex, no quota is known, so no reminder is invented');
});

test('switching: to Codex and back, refusals, legacy switchTo keeps the queue in step', () => {
  const { acc } = setup({}, { codex: true });
  const b = acc.add('公司', '').account; signIn(acc, b.id);
  acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('copilot', 'free'), item('claude', b.id, false)]);
  assert.strictEqual(acc.switchItem('copilot:free').ok, false, 'uninstalled copilot cannot be switched to');
  assert.strictEqual(acc.switchItem('claude:' + b.id).ok, false, 'a disabled item is skipped by design');
  const r = acc.switchItem('codex:plus', 'manual');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(acc.defaultProvider(), 'codex', 'new conversations default to the queue position');
  assert.strictEqual(acc.state.current, 'default', 'the last Claude account is remembered for Claude conversations');
  assert.strictEqual(acc.envFor().id, 'default');
  assert.strictEqual(acc.switchTo(b.id, 'manual').ok, false, 'disabled in the queue: legacy switch does not bypass the editor');
  acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('claude', b.id)]);
  assert.strictEqual(acc.switchTo(b.id, 'manual').ok, true);
  assert.strictEqual(acc.state.currentItem, 'claude:' + b.id);
  assert.strictEqual(acc.state.current, b.id);
  assert.strictEqual(acc.defaultProvider(), 'claude');
  const { acc: noCodex } = setup({}, { codex: false });
  noCodex.setQueue([item('claude', 'default'), item('codex', 'plus')]);
  assert.strictEqual(noCodex.switchItem('codex:plus').ok, false, 'uninstalled Codex cannot be switched to');
});

const settle = () => new Promise((r) => setImmediate(r));

test('handoff integration: summary turn, Codex continuation, original marked, fallback when the summary fails', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  let failSid = '';
  const fake = fakeProviders({ failSummaryFor: (sid) => sid === failSid });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d, transcriptOf: () => 'x' });
  const a = ch.create(d); a.title = '做佇列';
  const b = ch.create(d); b.title = '修 bug'; failSid = b.sessionId;
  ch.send(a.sessionId, '開始做佇列', undefined, '', '', { yours: true });
  ch.send(b.sessionId, '開始修 bug', undefined, '', '', { yours: true });
  await settle(); await settle();
  assert.strictEqual(ch.status(a), 'idle');

  const r = await Handoff.handoffLive({
    channels: ch,
    summarize: (conv) => ch.ask(conv.sessionId, Handoff.SUMMARY_PROMPT),
    recentOf: () => [{ role: 'user', text: '最後一句：先修登入' }, { role: 'assistant', text: '登入修好了，還差測試' }],
  }, { toProvider: 'codex', pollMs: 1, waitMs: 1000 });
  await settle(); await settle();

  assert.strictEqual(r.failed.length, 0, JSON.stringify(r.failed));
  assert.strictEqual(r.handed.length, 2);
  assert.strictEqual(r.handed.find((x) => x.sid === a.sessionId).summaryKind, 'model');
  assert.strictEqual(r.handed.find((x) => x.sid === b.sessionId).summaryKind, 'fallback', 'the summary turn failed: the fallback summary carries it');
  assert.strictEqual(fake.calls.codex.length, 2, 'one continuation conversation per original');
  assert.match(fake.calls.codex[0].input, /交接摘要：目標是做完佇列/, 'the model summary is the first message');
  assert.match(fake.calls.codex[1].input, /自動交接摘要/);
  assert.match(fake.calls.codex[1].input, /修 bug/, 'the fallback names the conversation');
  assert.match(fake.calls.codex[1].input, /先修登入/, 'and carries the last messages');
  for (const orig of [a, b]) {
    assert.ok(orig.handedOff && orig.handedOff.toProvider === 'codex', 'the original is marked handed off');
    const cont = ch.get(orig.handedOff.toSessionId);
    assert.strictEqual(cont.provider, 'codex');
    assert.strictEqual(cont.title, orig.title);
    assert.strictEqual(cont.handedFrom.sessionId, orig.sessionId);
    assert.ok(cont.log.some((x) => x.role === 'user' && x.text.includes('交接')), 'the summary is in the continuation log');
  }
  // a second handoff does not hand the same conversations over again
  const again = await Handoff.handoffLive({ channels: ch, summarize: async () => 'x' }, { toProvider: 'codex', pollMs: 1 });
  assert.deepStrictEqual([again.handed.length, again.failed.length], [0, 0]);
  // the marks survive a board restart
  const ch2 = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', homeDir: d });
  assert.ok(ch2.get(a.sessionId).handedOff, 'handedOff persisted');
  assert.strictEqual(ch2.get(a.handedOff.toSessionId).handedFrom.sessionId, a.sessionId, 'handedFrom persisted');
  ch.shutdown(); ch2.shutdown();
});

test('handoff: one conversation failing does not block the others; a busy one falls back instead of interrupting', async () => {
  const convs = [
    { sessionId: 'busy', title: '忙的', cwd: '/x', proc: {}, pending: new Map(), lastResultAt: Date.now() },
    { sessionId: 'bad', title: '壞的', cwd: '/x', proc: {}, pending: new Map(), lastResultAt: Date.now() },
    { sessionId: 'ok', title: '好的', cwd: '/x', proc: {}, pending: new Map(), lastResultAt: Date.now() },
    { sessionId: 'old', title: '很久沒動的', cwd: '/x', proc: null, pending: new Map(), lastResultAt: Date.now() - 3 * 86400000 },
    { sessionId: 'cx', title: '已是 Codex', cwd: '/x', provider: 'codex', proc: {}, pending: new Map(), lastResultAt: Date.now() },
  ];
  const created = [], sent = [];
  const channels = {
    list: () => convs,
    isEmpty: () => false,
    status: (c) => c.sessionId === 'busy' ? 'busy' : 'idle',
    create: (cwd, _id, opts) => {
      if (opts.title === '壞的') throw new Error('開不起來');
      const c = { sessionId: 'cont-' + opts.title, cwd, title: opts.title, provider: opts.provider, handedFrom: opts.handedFrom };
      created.push(c); return c;
    },
    send: (sid, text) => { sent.push([sid, text]); return { ok: true }; },
    remove: () => true,
    markHandedOff: (sid, info) => { convs.find((c) => c.sessionId === sid).handedOff = info; return true; },
  };
  const r = await Handoff.handoffLive({
    channels,
    summarize: async (conv) => '摘要：' + conv.title,
    recentOf: () => [{ role: 'user', text: '忙到一半' }],
  }, { toProvider: 'codex', pollMs: 1, waitMs: 5 });
  assert.deepStrictEqual(r.handed.map((x) => x.sid), ['busy', 'ok'], 'the failure in the middle blocked neither neighbour');
  assert.deepStrictEqual(r.failed.map((x) => x.sid), ['bad']);
  assert.strictEqual(r.handed[0].summaryKind, 'fallback', 'busy past the wait: fallback, never interrupted');
  assert.match(sent[0][1], /忙到一半/);
  assert.match(sent[1][1], /摘要：好的/);
  assert.ok(!created.some((c) => c.title === '很久沒動的' || c.title === '已是 Codex'), 'stale and already-Codex conversations are left alone');
  assert.ok(convs[0].handedOff && convs[2].handedOff && !convs[1].handedOff, 'only the handed ones are marked');
});

test('ask: a busy conversation refuses, so a summary is never another turn\'s reply', async () => {
  const d = tmp();
  const fake = fakeProviders();
  // a Claude that never answers: the turn stays busy
  const spawn = (bin, args, opts) => {
    const p = fake.spawn(bin, args, opts);
    if (!String(bin).includes('codex')) p.stdin.write = () => true;
    return p;
  };
  const ch = new Channels(path.join(d, 'channels.json'), { spawn, homeDir: d, transcriptOf: () => 'x' });
  const c = ch.create(d);
  ch.send(c.sessionId, '跑很久的事', undefined, '', '', { yours: true });
  await assert.rejects(ch.ask(c.sessionId, '摘要'), /還沒結束/);
  ch.shutdown();
});

test('copilot in the queue: preview, switch, exhausted error offers the next item, snooze, no next = no reminder', () => {
  const { acc } = setup({ default: quota(99) }, { codex: true, copilot: true });
  acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item('codex', 'plus')]);
  assert.strictEqual(acc.nextItem().id, 'copilot:free', 'installed Copilot Free is the relay preview');
  const due = acc.relayDue();
  assert.deepStrictEqual([due.to.provider, due.to.name], ['copilot', 'Copilot · Free'], 'the 98% reminder names Copilot');
  assert.strictEqual(acc.queueView().find((i) => i.next).id, 'copilot:free');
  assert.strictEqual(acc.switchItem('copilot:free', 'relay').ok, true);
  assert.strictEqual(acc.defaultProvider(), 'copilot', 'new conversations default to Copilot');
  assert.strictEqual(acc.relayDue(), null, 'no figures and no error yet: no reminder invented');
  // a quota error on some other provider does not move this queue position's reminder
  assert.strictEqual(acc.noteExhausted('codex', 'quota exceeded'), false);
  assert.strictEqual(acc.relayDue(), null);
  assert.strictEqual(acc.noteExhausted('copilot', 'AI Credits exhausted'), true);
  const due2 = acc.relayDue();
  assert.deepStrictEqual([due2.from.provider, due2.from.exhausted, due2.from.pct, due2.to.name], ['copilot', true, null, 'Codex · Plus']);
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed: this used-up report does not ask again');
  acc.noteExhausted('copilot', 'AI Credits exhausted again');
  assert.ok(acc.relayDue(), 'a fresh used-up report asks again');
  assert.strictEqual(acc.switchItem('codex:plus', 'relay').ok, true);
  assert.strictEqual(acc.relayDue(), null, 'switching spends the report');
  // no next usable item: the error alone never reminds
  const { acc: solo } = setup({}, { copilot: true });
  solo.setQueue([item('claude', 'default'), item('copilot', 'free')]);
  solo.switchItem('copilot:free');
  solo.noteExhausted('copilot', 'AI Credits exhausted');
  assert.strictEqual(solo.relayDue(), null, 'nothing after Copilot: no reminder');
});

test('gemini in the queue: labels say what can sign in, availability by install, exhausted offers the next', () => {
  // no free label: the free personal account left Gemini CLI (2026-12-18)
  assert.deepStrictEqual(RQ.sources([{ id: 'default', name: '預設帳號' }]).filter((i) => i.provider === 'gemini').map((i) => i.label),
    ['Gemini · Code Assist', 'Gemini · API key']);
  const { acc } = setup({ default: quota(99) }, { gemini: false });
  const av = (a) => acc.availability(RQ.normalizeItem({ provider: 'gemini', accountId: a }, acc.queue()));
  assert.deepStrictEqual([av('code-assist').usable, av('code-assist').status], [false, '未安裝']);
  acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist'), item('claude', 'default')].slice(0, 2));
  assert.strictEqual(acc.switchItem('gemini:code-assist').ok, false, 'uninstalled Gemini cannot be switched to');
  assert.match(acc.switchItem('gemini:code-assist').error, /還沒裝 Gemini CLI/);
  const { acc: acc2 } = setup({ default: quota(99) }, { gemini: true, codex: true });
  acc2.setQueue([item('claude', 'default'), item('gemini', 'api-key'), item('codex', 'plus')]);
  assert.strictEqual(acc2.nextItem().id, 'gemini:api-key', 'installed Gemini is the relay preview');
  assert.deepStrictEqual([acc2.relayDue().to.provider, acc2.relayDue().to.name], ['gemini', 'Gemini · API key']);
  assert.strictEqual(acc2.switchItem('gemini:api-key', 'relay').ok, true);
  assert.strictEqual(acc2.defaultProvider(), 'gemini', 'new conversations default to Gemini');
  assert.strictEqual(acc2.relayDue(), null, 'no figures and no error yet: no reminder invented');
  assert.strictEqual(acc2.noteExhausted('gemini', '429 RESOURCE_EXHAUSTED'), true);
  assert.deepStrictEqual([acc2.relayDue().from.provider, acc2.relayDue().to.name], ['gemini', 'Codex · Plus']);
});
