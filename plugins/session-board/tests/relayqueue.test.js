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
    copilotSignedIn: o.copilotSignedIn || (() => null),
    codexSignedIn: o.codexSignedIn || (() => null),
    geminiInstalled: () => !!o.gemini,
    geminiSignedIn: o.geminiSignedIn || (() => null),
    agyInstalled: () => !!o.antigravity,
    antigravitySignedIn: o.antigravitySignedIn || (() => null),
    providerQuotaOf: o.providerQuotaOf || (() => null),
    now: o.now,
  });
  return { home, data, acc, quotas };
}
const signIn = (acc, id) => fs.writeFileSync(path.join(acc.profileDir(id), '.credentials.json'), '{}');
const item = (provider, accountId, enabled = true) => ({ provider, accountId, enabled });
// A queue holding a CLI that is not installed now: it was when added and has gone since - the only way one gets there
// (setQueue adds none that is not installed, 2026-12-23)
const queueThenGone = (acc, list) => {
  const was = [acc.codexInstalled, acc.copilotInstalled, acc.geminiInstalled];
  acc.codexInstalled = acc.copilotInstalled = acc.geminiInstalled = () => true;
  try { return acc.setQueue(list); } finally { [acc.codexInstalled, acc.copilotInstalled, acc.geminiInstalled] = was; }
};

test('only an installed CLI can be added; one already in the queue stays editable after it has gone (asked 2026-12-23)', () => {
  for (const [provider, plan, name] of [['codex', 'plus', 'Codex'], ['copilot', 'free', 'Copilot'], ['gemini', 'api-key', 'Gemini'], ['antigravity', 'google', 'Antigravity']]) {
    const { acc } = setup({}, {});
    const r = acc.setQueue([item('claude', 'default'), item(provider, plan)]);
    assert.strictEqual(r.ok, false); assert.match(r.error, new RegExp('還沒裝 ' + name + ' CLI'));
    assert.deepStrictEqual(acc.items().map((i) => i.id), ['claude:default'], 'a refused list changes nothing');
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item(provider, plan, false)]).ok, false, 'nor added disabled');
    const { acc: has } = setup({}, { [provider]: true });
    assert.strictEqual(has.setQueue([item('claude', 'default'), item(provider, plan)]).ok, true, name + ' installed: added');
  }
  const { acc } = setup({}, {});
  queueThenGone(acc, [item('claude', 'default'), item('codex', 'plus'), item('copilot', 'free')]);
  assert.strictEqual(acc.setQueue([item('copilot', 'free'), item('claude', 'default'), item('codex', 'plus', false)]).ok, true, 'reorder and disable still work');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'plus')]).ok, true, 'and taking one out');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('codex', 'api-key')]).ok, false, 'another plan of a gone CLI is a new one');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('copilot', 'free')]).ok, false, 'once out, not back in');
});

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
    ['claude:default', 'claude:work', 'claude:side', 'codex:plus', 'codex:api-key', 'copilot:free', 'copilot:pro', 'gemini:code-assist', 'gemini:api-key', 'antigravity:google']);
});

test('Antigravity, the fifth provider: one item named as itself, its own install and sign-in, quota unknown (2026-12-27)', () => {
  assert.deepStrictEqual(RQ.PROVIDERS, ['claude', 'codex', 'copilot', 'gemini', 'antigravity']);
  const one = RQ.sources([{ id: 'default', name: '預設帳號' }]).filter((i) => i.provider === 'antigravity');
  assert.deepStrictEqual(one, [{ id: 'antigravity:google', provider: 'antigravity', accountId: 'google', label: 'Antigravity', enabled: true, credentialSwitch: false, planLabelOnly: false }],
    'one plan, labelled with no plan word, and not a label the user picked');
  assert.strictEqual(RQ.displayOf(one[0]), 'Antigravity');
  // its one item or nothing: no other plan, and none with no plan
  for (const accountId of ['', 'api-key', 'free', 'pro', 'GOOGLE2']) assert.strictEqual(RQ.normalizeItem({ provider: 'antigravity', accountId }, []), null, JSON.stringify(accountId));
  assert.strictEqual(RQ.normalizeItem({ provider: 'antigravity', accountId: ' Google ' }, []).id, 'antigravity:google', 'trimmed and lower-cased as every plan is');
  // a provider the model does not know is no item at all - and is never called by another provider's name
  assert.strictEqual(RQ.normalizeItem({ provider: 'newcomer', accountId: 'pro' }, []), null);
  assert.strictEqual(RQ.defaultLabel('newcomer', 'pro'), 'newcomer · Pro');
  assert.strictEqual(RQ.defaultLabel('newcomer', ''), 'newcomer');
  assert.ok(!/Copilot|Codex|Gemini|Claude/.test(RQ.defaultLabel('newcomer', '') + RQ.defaultLabel('', '') + RQ.defaultLabel(undefined, 'free')), 'no borrowed name');
  assert.deepStrictEqual(['codex', 'copilot', 'gemini', 'antigravity'].map((p) => RQ.defaultLabel(p, '')), ['Codex', 'Copilot', 'Gemini', 'Antigravity']);
  assert.strictEqual(RQ.defaultLabel('antigravity', 'google'), 'Antigravity');

  // availability is its own: Antigravity's install and sign-in, never another CLI's
  const ag = (acc) => acc.availability(RQ.normalizeItem({ provider: 'antigravity', accountId: 'google' }, acc.queue()));
  let { acc } = setup({}, { codex: true, copilot: true, gemini: true });
  assert.deepStrictEqual([ag(acc).usable, ag(acc).status, ag(acc).installed], [false, '未安裝', false], 'the other three installed says nothing about agy');
  ({ acc } = setup({}, { antigravity: true, codexSignedIn: () => false, geminiSignedIn: () => false, copilotSignedIn: () => false }));
  assert.deepStrictEqual([ag(acc).usable, ag(acc).status, ag(acc).quotaKnown, ag(acc).signedIn, ag(acc).planLabelOnly, ag(acc).credentialSwitch], [true, '已安裝，額度未知', false, null, false, false],
    'installed, not known to be signed out: usable - and the others being signed out is not its answer');
  let said = false;
  ({ acc } = setup({}, { antigravity: true, antigravitySignedIn: () => said }));
  assert.deepStrictEqual([ag(acc).usable, ag(acc).status, ag(acc).signedIn], [false, '未登入', false]);
  // signed out: not added by hand (adding is signing in), not switched to; signed in: both
  let r = acc.setQueue([item('claude', 'default'), item('antigravity', 'google')]);
  assert.deepStrictEqual([r.ok, r.error], [false, 'Antigravity 還沒登入：在 設定 →「帳號」按「＋ 加入帳號」選 Antigravity，再按「登入並加入」，登入完會自動加入佇列']);
  said = true;
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('antigravity', 'google')]).ok, true);
  assert.deepStrictEqual(acc.queueView().map((i) => [i.id, i.display, i.status]), [['claude:default', 'Claude · 預設帳號', '已登入，額度未知'], ['antigravity:google', 'Antigravity', '已安裝，額度未知']]);
  assert.strictEqual(acc.nextItem().id, 'antigravity:google', 'a relay target like any other');
  said = false;
  r = acc.switchItem('antigravity:google');
  assert.deepStrictEqual([r.ok, r.error], [false, 'Antigravity 還沒登入：先到 設定 →「帳號」在 Antigravity 那一列按「登入」']);
  assert.strictEqual(acc.defaultProvider(), 'claude');
  said = true;
  r = acc.switchItem('antigravity:google');
  assert.deepStrictEqual([r.ok, r.provider, acc.defaultProvider()], [true, 'antigravity', 'antigravity'], 'a new conversation opens on Antigravity, not on another provider');
  assert.strictEqual(acc.relayDue(), null, 'no figures: no reminder made up');
  // its CLI gone since: said, and not switched back to
  acc.switchItem('claude:default');
  acc.agyInstalled = () => false;
  r = acc.switchItem('antigravity:google');
  assert.deepStrictEqual([r.ok, r.error], [false, '這台電腦還沒裝 Antigravity CLI，裝好登入後再切']);

  // a raw item of a provider this build does not know: not usable, and nobody's CLI is asked for it
  const asked = [];
  ({ acc } = setup({}, { codex: true, copilot: true, gemini: true, antigravity: true,
    codexSignedIn: () => { asked.push('codex'); return true; }, copilotSignedIn: () => { asked.push('copilot'); return true; },
    geminiSignedIn: () => { asked.push('gemini'); return true; }, antigravitySignedIn: () => { asked.push('antigravity'); return true; } }));
  const av = acc.availability({ id: 'newcomer:pro', provider: 'newcomer', accountId: 'pro', label: 'x', enabled: true });
  assert.deepStrictEqual([av.usable, av.status, av.installed, av.signedIn, asked], [false, '這一版看板不認得這一家', false, null, []]);
  acc.state.currentItem = 'newcomer:pro'; acc.state.queue.push({ id: 'newcomer:pro', provider: 'newcomer', accountId: 'pro', label: 'x', enabled: true });
  assert.strictEqual(acc.defaultProvider(), 'newcomer', 'a queue sitting on a provider not known says so as it is - not Claude, not Copilot, not Gemini: who opens then is said by the server (relay-server.test.js)');
});

test('assembly: add, reorder, disable, remove - persisted; the current item and duplicates are protected', () => {
  const { acc, data } = setup({}, { codex: true, copilot: true });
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
  queueThenGone(acc, [item('claude', 'default'), item('copilot', 'free'), item('claude', b.id), item('codex', 'plus', false)]);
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
  queueThenGone(acc, [item('claude', 'default'), item('codex', 'plus'), item('copilot', 'free'), item('claude', b.id, false)]);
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
  queueThenGone(noCodex, [item('claude', 'default'), item('codex', 'plus')]);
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


test('Codex figures: threshold relay, plan label not collateral, used-up hand switch, age and stale (2026-12-19 review)', () => {
  const now = Date.now();
  let pq = { provider: 'codex', plan: 'plus', seenAt: now - 12 * 60000, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 3600000 }] };
  const { acc } = setup({}, { codex: true, copilot: true, providerQuotaOf: (id) => id === 'codex' ? pq : null, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('codex', 'api-key'), item('claude', 'default')]);
  assert.strictEqual(acc.switchItem('codex:plus', 'manual').ok, true);
  // at the threshold, the relay reminder fires from the figures alone. The
  // API-key label item is not the target (second review): relaying there
  // moves the queue position only, the sign-in stays the used-up Plus, so
  // the reminder goes to the next item that can actually take over.
  let due = acc.relayDue();
  assert.ok(due, 'Codex at 99% offers relay without waiting for an error event');
  assert.deepStrictEqual([due.from.provider, due.from.pct, due.from.label, due.to.itemId], ['codex', 99, '5 小時', 'claude:default']);
  const apiAv = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'api-key' }, acc.queue()));
  assert.deepStrictEqual([apiAv.usable, apiAv.planMismatch], [true, true]);
  assert.match(apiAv.status, /目前登入的是 Plus，這一項的額度未知/);
  const plusAv = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue()));
  assert.match(plusAv.status, /額度已用 99%（12 分鐘前的數字）/, 'availability carries the age');
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed for this window');
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 7200000 }] });
  assert.ok(acc.relayDue(), 'a new window asks again');
  // truly used up: the Plus item and its mismatch label sibling are both
  // skipped by nextItem (the label is not blocked as collateral -- it stays
  // usable by hand -- but it is not a relay target), and a hand switch to
  // the used-up item still works, as Claude always could
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 3600000 }] });
  assert.strictEqual(acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue())).usable, false);
  assert.strictEqual(acc.switchItem('claude:default', 'manual').ok, true);
  acc.setQueue([item('claude', 'default'), item('codex', 'plus'), item('codex', 'api-key')]);
  assert.strictEqual(acc.nextItem(), null, 'nextItem skips the used-up plan and its mismatch label sibling');
  assert.strictEqual(acc.switchItem('codex:api-key', 'manual').ok, true, 'mismatch label: hand switch still allowed');
  assert.strictEqual(acc.switchItem('claude:default', 'manual').ok, true);
  assert.strictEqual(acc.switchItem('codex:plus', 'manual').ok, true, 'used up: hand switch allowed');
  // stale figures: unknown, said with their age; a stale 100% still blocks
  pq = Object.assign({}, pq, { seenAt: now - 2 * 86400000, windows: [{ minutes: 300, pct: 40, rawPct: 40, resetsAt: now + 3600000 }] });
  const staleAv = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue()));
  assert.deepStrictEqual([staleAv.usable, staleAv.quotaKnown], [true, false]);
  assert.match(staleAv.status, /額度未知（數字是2 天前的，太舊）/);
  pq = Object.assign({}, pq, { windows: [{ minutes: 10080, pct: 100, rawPct: 100, resetsAt: now + 3 * 86400000 }] });
  const staleFullAv = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue()));
  assert.strictEqual(staleFullAv.usable, false,
    'a stale 100% inside a running window is a floor, still used up');
  assert.match(staleFullAv.status, /額度用完（數字是2 天前的，太舊）/,
    'and the queue says the numbers are old, not current (review 2026-12-20)');
  assert.deepStrictEqual([staleFullAv.usedUp, staleFullAv.quotaKnown, staleFullAv.stale], [true, false, true]);
  // but stale figures raise no relay reminder and no bell entry (review
  // 2026-12-20), at 99% and at 100% alike -- with a usable item after the
  // current one, so the null is the staleness judgment and not merely
  // "nothing to relay to" (the earlier form of this scenario had only a
  // plan-mismatch label after it and guarded nothing).
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);   // a usable next item after the current one
  assert.strictEqual(acc.switchItem('codex:plus', 'manual').ok, true);
  assert.strictEqual(acc.nextItem().id, 'claude:default', 'there is somewhere to relay to');
  assert.strictEqual(acc.relayDue(), null, 'stale 100%: no reminder off old numbers');
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 3600000 }] });
  assert.strictEqual(acc.relayDue(), null, 'stale 99%: no reminder off old numbers');
  assert.deepStrictEqual(acc.relayNotice(acc.relayDue() ? acc.relayDue().id : ''), { close: false, open: false }, 'and nothing enters the bell');
  pq = Object.assign({}, pq, { seenAt: now - 60000, windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 10800000 }] });
  assert.ok(acc.relayDue(), 'the same figures fresh ask again');
});

test('snooze binds to the latest over-threshold window: the 5-hour reset does not re-ask while the snoozed 7-day is still over (review 2026-12-20)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  // Codex: 5-hour fullest (99%, resets first), 7-day also over (98.5%).
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h },
      { minutes: 10080, pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.ok(acc.relayDue(), 'both windows over: reminder fires');
  acc.snooze();
  assert.strictEqual(acc.state.snoozed['codex:plus'], now + 3 * d, 'snoozed until the 7-day reset, not the earlier 5-hour one');
  assert.strictEqual(acc.relayDue(), null, 'snoozed');
  // the 5-hour window resets; the 7-day one the user snoozed is still over
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 4, rawPct: 4, resetsAt: now + 6 * h },
    { minutes: 10080, pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }] });
  assert.strictEqual(acc.relayDue(), null, '5-hour reset alone does not ask again');
  // a window crossing only after the snooze does not break the snooze
  // early; once the snoozed windows have ended and it is still over, it asks
  pq = Object.assign({}, pq, { windows: [{ minutes: 43200, pct: 99, rawPct: 99, resetsAt: now + 20 * d },
    { minutes: 10080, pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }] });
  assert.strictEqual(acc.relayDue(), null, 'still inside the snoozed horizon');
  pq = Object.assign({}, pq, { windows: [{ minutes: 43200, pct: 99, rawPct: 99, resetsAt: now + 20 * d },
    { minutes: 10080, pct: 4, rawPct: 4, resetsAt: now + 10 * d }] });
  assert.ok(acc.relayDue(), 'snoozed windows ended, the monthly one still over: asks again');
  // a snooze stored by an older build names the fullest (5-hour) reset:
  // honored while that window is still over, so the upgrade asks no extra time
  pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h },
      { minutes: 10080, pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }] };
  acc.state.snoozed['codex:plus'] = now + h;
  assert.strictEqual(acc.relayDue(), null, 'legacy earliest-window snooze still honored');
  // Claude: the same binding on the account's two windows
  const quotas = { default: { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h },
    sevenDay: { pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' } };
  const { acc: acc2 } = setup(quotas, { codex: true, now: () => now });
  acc2.setQueue([item('claude', 'default'), item('codex', 'plus')]);
  assert.ok(acc2.relayDue(), 'Claude both windows over: reminder fires');
  acc2.snooze();
  assert.strictEqual(acc2.state.snoozed.default, now + 3 * d, 'Claude snooze also binds to the 7-day reset');
  quotas.default = { fiveHour: { pct: 4, rawPct: 4, resetsAt: now + 6 * h },
    sevenDay: { pct: 99, rawPct: 98.5, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' };
  assert.strictEqual(acc2.relayDue(), null, 'Claude 5-hour reset alone does not ask again');
  quotas.default = { fiveHour: { pct: 4, rawPct: 4, resetsAt: now + 6 * h },
    sevenDay: { pct: 99, rawPct: 98.5, resetsAt: now + 10 * d }, seenAt: now, from: 'asked' };
  assert.ok(acc2.relayDue(), 'a new 7-day window asks again');
});

test('a snooze given while only over the threshold does not cover running out later in its horizon (review 2026-12-20, third round)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h }, { minutes: 10080, pct: 96, rawPct: 96, resetsAt: now + 3 * d }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setThreshold(95);
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.ok(acc.relayDue(), 'over the threshold: asks');
  acc.snooze();
  assert.strictEqual(acc.state.snoozedUsedUp['codex:plus'], false, 'snoozed while not used up');
  assert.strictEqual(acc.relayDue(), null, 'snoozed');
  // the 5-hour window resets, then a new one runs out inside the 7-day horizon
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 6 * h }, { minutes: 10080, pct: 97, rawPct: 97, resetsAt: now + 3 * d }] });
  assert.ok(acc.relayDue(), 'used up now: asks again, the earlier snooze does not cover it');
  acc.snooze();
  assert.strictEqual(acc.state.snoozedUsedUp['codex:plus'], true);
  assert.strictEqual(acc.relayDue(), null, 'snoozed while used up: not asked again in that horizon');
  // Claude: the same
  const quotas = { default: { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h }, sevenDay: { pct: 96, rawPct: 96, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' } };
  const { acc: acc2 } = setup(quotas, { codex: true, now: () => now });
  acc2.setThreshold(95);
  acc2.setQueue([item('claude', 'default'), item('codex', 'plus')]);
  assert.ok(acc2.relayDue());
  acc2.snooze();
  assert.strictEqual(acc2.relayDue(), null);
  quotas.default = { fiveHour: { pct: 100, rawPct: 100, resetsAt: now + 6 * h }, sevenDay: { pct: 97, rawPct: 97, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' };
  assert.ok(acc2.relayDue(), 'Claude: used up after a threshold snooze asks again');
});

test('after a threshold snooze, the CLI saying used up asks again even while the figures read 99% (review 2026-12-20, third round)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  const pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h }, { minutes: 10080, pct: 96, rawPct: 96, resetsAt: now + 3 * d }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setThreshold(95);
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  const first = acc.relayDue();
  assert.ok(first);
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null);
  assert.strictEqual(acc.noteExhausted('codex', 'usage limit reached'), true);
  const again = acc.relayDue();
  assert.ok(again && again.from.exhausted, 'the CLI report asks');
  assert.notStrictEqual(again.id, first.id, 'another relay id, so the bell puts it in again');
  acc.snooze();
  assert.strictEqual(acc.state.snoozedUsedUp['codex:plus'], true, 'the CLI report counts as used up');
  assert.strictEqual(acc.relayDue(), null, 'snoozed after the report');
  pq.windows = [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + h }, pq.windows[1]];
  assert.strictEqual(acc.relayDue(), null, 'the figures reaching 100% later in the same horizon do not ask again');
});

test('an old CLI report already snoozed does not count as used up for a later threshold snooze (review 2026-12-20, third round)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  const pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 10, rawPct: 10, resetsAt: now + h }, { minutes: 10080, pct: 10, rawPct: 10, resetsAt: now + 3 * d }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setThreshold(95);
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  acc.noteExhausted('codex', 'usage limit reached');
  assert.ok(acc.relayDue());
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null);
  // a new 7-day window later: over the threshold, snoozed while not used up
  pq.windows = [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 8 * d }, { minutes: 10080, pct: 96, rawPct: 96, resetsAt: now + 10 * d }];
  assert.ok(acc.relayDue());
  acc.snooze();
  assert.strictEqual(acc.state.snoozedUsedUp['codex:plus'], false, 'the old, snoozed report does not count');
  pq.windows = [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 9 * d }, { minutes: 10080, pct: 97, rawPct: 97, resetsAt: now + 10 * d }];
  assert.ok(acc.relayDue(), 'used up after that threshold snooze asks');
});

test('a Claude account used up after a threshold snooze gets a new relay id (the bell asks again)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  const quotas = { default: { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h }, sevenDay: { pct: 96, rawPct: 96, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' } };
  const { acc } = setup(quotas, { codex: true, now: () => now });
  acc.setThreshold(95);
  acc.setQueue([item('claude', 'default'), item('codex', 'plus')]);
  const first = acc.relayDue();
  acc.snooze();
  quotas.default = { fiveHour: { pct: 100, rawPct: 100, resetsAt: now + 6 * h }, sevenDay: { pct: 97, rawPct: 97, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' };
  const again = acc.relayDue();
  assert.ok(again);
  assert.notStrictEqual(again.id, first.id);
});

test('usedUp/fullest judge every window by rawPct, reached and credits (2026-12-19 review)', () => {
  const now = Date.now();
  const { acc } = setup({}, { codex: true, copilot: true, now: () => now });
  const monthly = { seenAt: now, windows: [{ minutes: 43200, pct: 100, rawPct: 100, resetsAt: now + 86400000 }] };
  assert.strictEqual(acc._usedUp(monthly), true, 'a non-300/10080 window counts');
  assert.strictEqual(acc._fullest(monthly).label, '30 天');
  assert.strictEqual(acc._usedUp({ seenAt: now, windows: [{ minutes: 300, pct: 100, rawPct: 99.6, resetsAt: now + 3600000 }] }), false,
    '99.6 shown as 100 is not used up');
  assert.strictEqual(acc._usedUp({ seenAt: now, reached: 'primary', windows: [{ minutes: 300, pct: 10, rawPct: 10, resetsAt: now + 3600000 }] }), true,
    'reached while a window runs');
  // third review: a fresh reached with no window is used up (the history
  // case -- windows reported, all reset -- is dropped in readProviderQuota,
  // tested in quota-refresh.test.js, so it never reaches here)
  assert.strictEqual(acc._usedUp({ seenAt: now, reached: 'primary', windows: [] }), true,
    'fresh reached, no window reported: used up');
  assert.strictEqual(acc._usedUp({ seenAt: now, windows: [], credits: { has_credits: false, unlimited: false, balance: '0' } }), true,
    'credits-only, none left, fresh figures');
  assert.strictEqual(acc._usedUp({ seenAt: now - 2 * 86400000, windows: [], credits: { has_credits: false, unlimited: false, balance: 0 } }), false,
    'stale credits prove nothing');
  assert.strictEqual(acc._usedUp({ seenAt: now, windows: [{ minutes: 300, pct: 10, rawPct: 10, resetsAt: now + 3600000 }],
    credits: { has_credits: false, unlimited: false, balance: 0 } }), false,
    'no extra credits while plan windows remain is not used up');
  // balance "0" beside a reported window that reset / went idle is the
  // never-bought shell in string form, not exhaustion (the reader drops
  // it too; the judgment itself must agree on any shape)
  assert.strictEqual(acc._usedUp({ seenAt: now, windows: [], fiveHourState: 'idle', sevenDayState: 'over',
    credits: { has_credits: false, unlimited: false, balance: '0' } }), false,
    'idle/over windows + balance "0" is not used up');
  assert.strictEqual(acc._usedUp({ seenAt: now,
    windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now - 10000 }],
    credits: { has_credits: false, unlimited: false, balance: '0' } }), false,
    'a reset window + balance "0" is not used up');
  // duplicate lengths in one shape keep the highest for the fullest
  const dup = acc._fullest({ windows: [
    { minutes: 300, pct: 30, rawPct: 30, resetsAt: now + 3600000 },
    { minutes: 300, pct: 80, rawPct: 80, resetsAt: now + 3600000 }] });
  assert.strictEqual(dup.pct, 80);
});

test('switch refusals say the true reason; Copilot used-up hand switch works (2026-12-19 review)', () => {
  const now = Date.now();
  const cpPq = { provider: 'copilot', plan: 'free', seenAt: now, windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 3600000 }] };
  const { acc } = setup({}, { codex: true, copilot: true, providerQuotaOf: (id) => id === 'copilot' ? cpPq : null, now: () => now });
  acc.setQueue([item('claude', 'default'), item('copilot', 'free')]);
  assert.strictEqual(acc.switchItem('copilot:free', 'manual').ok, true, 'used up Copilot: hand switch allowed, not "not installed"');
  const { acc: noCp } = setup({}, { copilot: false });
  queueThenGone(noCp, [item('claude', 'default'), item('copilot', 'free')]);
  assert.match(noCp.switchItem('copilot:free', 'manual').error, /還沒裝 Copilot/);
  let cxIn = true;   // (signed in when added - the only way it is added, 2026-12-26 - and signed out since)
  const { acc: signedOut } = setup({}, { codex: true, codexSignedIn: () => cxIn });
  assert.strictEqual(signedOut.setQueue([item('claude', 'default'), item('codex', 'plus'), item('codex', 'api-key')]).ok, true);
  cxIn = false;
  assert.match(signedOut.switchItem('codex:plus', 'manual').error, /^Codex 還沒登入：先到 設定 →「帳號」在 Codex 那一列按「登入」$/);
  // (an API key plan has no 登入 on its line: where the key goes is what is said - review 2026-12-27)
  assert.match(signedOut.switchItem('codex:api-key', 'manual').error, /^Codex 還沒登入：這個方案用 API key，先到 設定 →「帳號」照 Codex 那一列寫的把金鑰交給它$/);
});

test('a Codex turn ending tells the server once (quota gathering trigger, 2026-12-19 review)', async () => {
  const d = tmp(), fake = fakeProviders();
  const ended = [];
  const ch = new Channels(path.join(d, 'channels.json'), {
    spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d,
    onTurnEnd: (conv) => ended.push(conv.provider),
  });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '做事');
  for (let i = 0; i < 10; i++) await settle();   // app-server handshake round trips, then the turn
  assert.deepStrictEqual(ended, ['codex'], 'one turn end, one telling');
  ch.shutdown();
});

test('second review A/F: exhausted snooze does not re-ask as threshold; reached/credits relayDue matches usedUp', () => {
  const now = Date.now();
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 3600000 }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.strictEqual(acc.noteExhausted('codex', 'usage limit reached'), true);
  assert.ok(acc.relayDue().from.exhausted, 'exhausted question first');
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed once: the threshold question does not ask again at once');
  // a fresh exhausted report in the same snoozed window does not re-ask
  acc.noteExhausted('codex', 'usage limit reached again');
  assert.strictEqual(acc.relayDue(), null, 'same window, still snoozed');
  // a new window asks again
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 100, rawPct: 100, resetsAt: now + 7200000 }] });
  assert.ok(acc.relayDue(), 'new window: asked again');
  // threshold snoozed first, then exhausted in that window: still one question
  const { acc: acc2 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc2.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc2.switchItem('codex:plus', 'manual');
  assert.ok(acc2.relayDue());
  acc2.snooze();
  acc2.noteExhausted('codex', 'usage limit reached');
  assert.strictEqual(acc2.relayDue(), null, 'window snoozed: exhausted does not ask a second time');
  // reached below the threshold: usedUp and relayDue agree
  pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: 'primary', credits: null,
    windows: [{ minutes: 300, pct: 80, rawPct: 80, resetsAt: now + 3600000 }] };
  const { acc: acc3 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc3.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc3.switchItem('codex:plus', 'manual');
  assert.strictEqual(acc3._usedUp(pq), true);
  assert.ok(acc3.relayDue() && acc3.relayDue().from.exhausted, 'reached at 80% offers relay like usedUp blocks');
  acc3.snooze();
  assert.strictEqual(acc3.relayDue(), null, 'reached reminder snoozes');
  // credits-only, no window: relayDue fires and snoozes (stable key, third review below)
  pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, windows: [],
    credits: { has_credits: false, unlimited: false, balance: 0 } };
  const { acc: acc4 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc4.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc4.switchItem('codex:plus', 'manual');
  assert.ok(acc4.relayDue() && acc4.relayDue().from.exhausted, 'credits gone offers relay');
  acc4.snooze();
  assert.strictEqual(acc4.relayDue(), null, 'credits reminder snoozes');
  // balance null/empty is not 0
  for (const balance of [null, '', undefined, 'abc']) {
    assert.strictEqual(acc4._usedUp({ seenAt: now, windows: [], credits: { has_credits: false, unlimited: false, balance } }), false,
      'balance ' + JSON.stringify(balance) + ' is not judged 0');
  }
});

test('third review: credits-only snooze survives new gatherings; credits back clears it; reached with no window', () => {
  const now = Date.now();
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, windows: [],
    credits: { has_credits: false, unlimited: false, balance: 0 } };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.ok(acc.relayDue(), 'credits gone: asked');
  assert.strictEqual(acc.relayNotice(acc.relayDue().id).open, true, 'the bell takes this episode once');
  acc.snooze();
  // a new gathering of the same episode (newer seenAt, still no credits)
  // must not ask again -- the snooze key is the episode, not the sighting
  pq = Object.assign({}, pq, { seenAt: now + 60000 });
  assert.strictEqual(acc.relayDue(), null, 'collect updated, still snoozed: not asked again');
  pq = Object.assign({}, pq, { seenAt: now + 3600000, credits: { has_credits: false, unlimited: false, balance: '0' } });
  assert.strictEqual(acc.relayDue(), null, 'still gone an hour of gatherings later: still snoozed');
  // unknown figures in between are not recovery: the snooze stands
  const gone = pq;
  pq = { provider: 'codex', plan: 'plus', seenAt: 0, reached: null, windows: [], credits: null, unknown: '查不到' };
  assert.strictEqual(acc.relayDue(), null, 'no figures: no question, and no clearing either');
  pq = gone;
  assert.strictEqual(acc.relayDue(), null, 'figures back still gone: the snooze was not cleared by the gap');
  // credits come back: the episode ends on the write path (a read alone
  // clears nothing - 2026-12-21 review, /api/sessions GET rewrote the file)
  pq = Object.assign({}, pq, { seenAt: now + 7200000, credits: { has_credits: true, unlimited: false, balance: '12.5' } });
  assert.strictEqual(acc.relayDue(), null, 'credits back: nothing to ask');
  acc.clearRecoveredSnoozes();
  assert.strictEqual(acc.availability(acc.currentItem()).usable, true, 'credits back: usable again');
  // and running out again is a new episode: asked again
  pq = Object.assign({}, pq, { seenAt: now + 10800000, credits: { has_credits: false, unlimited: false, balance: 0 } });
  assert.ok(acc.relayDue() && acc.relayDue().from.exhausted, 'gone again after recovery: asked again');
  assert.strictEqual(acc.relayNotice(acc.relayDue().id).open, true, 'and the bell takes the new episode too, same stable id notwithstanding');
  // a legacy seen:<ms> snooze from 0.75.6 is the same episode, not a re-ask
  acc.state.snoozed['codex:plus'] = 'seen:' + now;
  assert.strictEqual(acc.relayDue(), null, 'legacy snooze honored');
  assert.strictEqual(acc.state.snoozed['codex:plus'], 'seen:' + now, 'a read does not rewrite it');
  acc.clearRecoveredSnoozes();
  assert.strictEqual(acc.state.snoozed['codex:plus'], 'used-up', 'the write path rewrites it to the stable key');
  // reached with no window, fresh: used up everywhere -- availability says
  // so and relayDue offers, and it snoozes stably across gatherings
  pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: 'primary', windows: [], credits: null };
  const { acc: acc2 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc2.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc2.switchItem('codex:plus', 'manual');
  assert.strictEqual(acc2._usedUp(pq), true, 'fresh reached, no window: used up');
  const av = acc2.availability(acc2.currentItem());
  assert.deepStrictEqual([av.usable, av.usedUp], [false, true], 'availability agrees: not usable');
  assert.match(av.status, /額度用完/, 'and says used up, not unknown');
  assert.ok(acc2.relayDue() && acc2.relayDue().from.exhausted, 'relay offered');
  acc2.snooze();
  pq = Object.assign({}, pq, { seenAt: now + 60000 });
  assert.strictEqual(acc2.relayDue(), null, 'reached snooze survives a new gathering');
  // reached gone in newer figures (windows back below the threshold): the
  // episode ends, a later reached asks again
  pq = { provider: 'codex', plan: 'plus', seenAt: now + 120000, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 40, rawPct: 40, resetsAt: now + 3600000 }] };
  assert.strictEqual(acc2.relayDue(), null, 'recovered: nothing to ask');
  acc2.clearRecoveredSnoozes();   // the write path ends the episode, not the read above
  pq = { provider: 'codex', plan: 'plus', seenAt: now + 180000, reached: 'primary', windows: [], credits: null };
  assert.ok(acc2.relayDue(), 'reached again after recovery: asked again');
  // a stale reached with no window is too old to believe, like stale credits
  assert.strictEqual(acc2._usedUp({ seenAt: now - 2 * 86400000, reached: 'primary', windows: [] }), false, 'stale reached: not a block');
  assert.strictEqual(acc2._usedUp({ seenAt: now, reached: '   ', windows: [] }), false, 'whitespace reached names no limit');
});

test('second review B/E: plan normalization, unknown plan, stale mismatch, signedIn not hard-written', () => {
  const now = Date.now();
  let pq = { provider: 'codex', plan: ' Plus ', seenAt: now, windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 3600000 }] };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'api-key'), item('claude', 'default')]);
  acc.switchItem('codex:api-key', 'manual');
  assert.strictEqual(acc.relayDue(), null, 'another plan\'s 99% is not this item\'s number: no relayDue');
  const av = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'api-key' }, acc.queue()));
  assert.deepStrictEqual([av.planMismatch, av.plan, av.signedIn], [true, 'plus', null],
    'plan normalized; signedIn is unknown, not hard-written true');
  assert.match(av.status, /目前登入的是 Plus/);
  // stale mismatch figures do not claim who is signed in now
  pq = Object.assign({}, pq, { seenAt: now - 2 * 86400000 });
  const staleAv = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'api-key' }, acc.queue()));
  assert.doesNotMatch(staleAv.status, /目前登入的是/);
  assert.match(staleAv.status, /上次數字是 Plus 方案.*太舊/);
  // an unrecognized plan (Codex Pro: not a queue label) is not a mismatch:
  // its figures apply, the item stays a relay target and threshold counts
  pq = { provider: 'codex', plan: 'pro', seenAt: now, windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + 3600000 }] };
  const { acc: acc2 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc2.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc2.switchItem('codex:plus', 'manual');
  assert.strictEqual(acc2.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc2.queue())).planMismatch, undefined);
  assert.ok(acc2.relayDue(), 'unknown plan figures still count for the item');
  // api_key spelling is the api-key label
  pq = Object.assign({}, pq, { plan: 'API_KEY' });
  const { acc: acc3 } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  assert.strictEqual(acc3.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'api-key' }, acc3.queue())).planMismatch, undefined);
  // duplicate windows: running first, over does not shadow; pct out of range dropped
  const dup = acc._windowsOf({ windows: [
    { minutes: 300, pct: 100, rawPct: 100, resetsAt: now - 1000 },
    { minutes: 300, pct: 40, rawPct: 40, resetsAt: now + 3600000 },
    { minutes: 60, pct: 9999, rawPct: 9999, resetsAt: now + 3600000 }] });
  assert.deepStrictEqual(dup.map((w) => [w.minutes, w.pct]), [[300, 40]], 'running duplicate wins, absurd pct dropped');
});

test('gemini in the queue: labels say what can sign in, availability by install, exhausted offers the next', () => {
  // no free label: the free personal account left Gemini CLI (2026-12-18)
  assert.deepStrictEqual(RQ.sources([{ id: 'default', name: '預設帳號' }]).filter((i) => i.provider === 'gemini').map((i) => i.label),
    ['Gemini · Code Assist', 'Gemini · API key']);
  const { acc } = setup({ default: quota(99) }, { gemini: false });
  const av = (a) => acc.availability(RQ.normalizeItem({ provider: 'gemini', accountId: a }, acc.queue()));
  assert.deepStrictEqual([av('code-assist').usable, av('code-assist').status], [false, '未安裝']);
  queueThenGone(acc, [item('claude', 'default'), item('gemini', 'code-assist'), item('claude', 'default')].slice(0, 2));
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

test('reading the queue writes nothing: recovered-snooze clearing is a write path, not a GET (review 2026-12-21)', () => {
  const now = Date.now();
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, windows: [],
    credits: { has_credits: false, unlimited: false, balance: 0 } };
  const { acc, data } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.ok(acc.relayDue(), 'credits gone: asked');
  acc.snooze();
  const file = path.join(data, 'accounts.json');
  // credits come back; merely looking (queueView for /api/sessions, relayDue,
  // availability) must not rewrite accounts.json or clear the snooze
  pq = Object.assign({}, pq, { seenAt: now + 3600000, credits: { has_credits: true, unlimited: false, balance: '12.5' } });
  const before = fs.readFileSync(file, 'utf8');
  acc.queueView(); acc.availability(acc.currentItem()); acc.relayDue();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'reads do not write accounts.json');
  assert.strictEqual(acc.state.snoozed['codex:plus'], 'used-up', 'reads do not clear the snooze');
  // the write path clears it, so running out again asks again
  assert.strictEqual(typeof acc.clearRecoveredSnoozes, 'function', 'a named write path exists');
  acc.clearRecoveredSnoozes();
  assert.strictEqual(acc.state.snoozed['codex:plus'], undefined, 'write path ends the recovered episode');
  assert.notStrictEqual(fs.readFileSync(file, 'utf8'), before, 'and persists it');
  pq = Object.assign({}, pq, { seenAt: now + 7200000, credits: { has_credits: false, unlimited: false, balance: 0 } });
  assert.ok(acc.relayDue(), 'gone again after the write-path clearing: asked again');
  // queueView marks which Claude account actually runs (state.current), so
  // the home menu can name it while the queue sits on another provider
  const view = acc.queueView();
  assert.strictEqual(view.find((i) => i.provider === 'claude').runs, true, 'the running Claude account is marked');
  assert.strictEqual(view.find((i) => i.provider === 'codex').runs, undefined, 'only Claude carries the mark');
});

test('review 2026-12-21: no add-on credits is not used up; idle window clears the snooze; 7-day state reaches the view', () => {
  const now = Date.now();
  // the ordinary Plus account: windows idle/over, has_credits:false with
  // balance "0" (never bought add-on credits; the null form reads the
  // same) -- usable, no relay question, and the queue status agrees with
  // the card's 未計時 row
  let pq = { provider: 'codex', plan: 'plus', seenAt: now, reached: null, windows: [],
    fiveHourState: 'idle', sevenDayState: 'idle',
    credits: { has_credits: false, unlimited: false, balance: '0' } };
  const { acc } = setup({}, { codex: true, providerQuotaOf: () => pq, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  acc.switchItem('codex:plus', 'manual');
  assert.strictEqual(acc._usedUp(pq), false, 'no add-on credits bought is not exhaustion');
  assert.strictEqual(acc.relayDue(), null, 'no relay question beside the 未計時 row');
  const av = acc.availability(acc.currentItem());
  assert.deepStrictEqual([av.usable, av.usedUp, av.quotaKnown], [true, false, true]);
  assert.match(av.status, /5 小時額度未計時/, 'status and card say the same thing');
  // a snooze left by the buggy judgment (or a real credits-gone episode)
  // clears when figures show a reported window idle/over and no numeric
  // credits-gone: the next real exhaustion asks again
  acc.state.snoozed['codex:plus'] = 'used-up';
  acc.state.relayNoticed = ['codex:plus:used-up>claude:default'];
  assert.strictEqual(acc.relayDue(), null, 'recovered figures: nothing to ask');
  // reads write nothing (#45): the clearing itself is the write path's job
  acc.clearRecoveredSnoozes();
  assert.strictEqual(acc.state.snoozed['codex:plus'], undefined, 'the used-up snooze cleared by the write path');
  pq = Object.assign({}, pq, { fiveHourState: 'none', sevenDayState: 'none',
    credits: { has_credits: false, unlimited: false, balance: '0' } });
  assert.ok(acc.relayDue() && acc.relayDue().from.exhausted, 'credits-only balance "0" after recovery: asked again');
  // the war-room account view carries the 7-day state beside the 5-hour
  // one, or its 7-day column is a bare dash forever
  const { acc: acc2 } = setup({ default: { fiveHour: null, sevenDay: null, fiveHourState: 'idle', sevenDayState: 'over', seenAt: now, from: 'asked' } }, { now: () => now });
  assert.deepStrictEqual([acc2.view()[0].quota.fiveHourState, acc2.view()[0].quota.sevenDayState], ['idle', 'over']);
});

test('queueView works availability out once per item: it rides the 3-second poll (review 2026-12-21)', () => {
  let claudeReads = 0, codexReads = 0;
  const home = tmp(), data = path.join(home, '.claude', 'session-board');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  const acc = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: home, dataDir: data,
    quotaOf: () => { claudeReads++; return quota(50); },
    codexInstalled: () => true, copilotInstalled: () => true,
    providerQuotaOf: () => { codexReads++; return null; },
  });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default'), item('copilot', 'free')]);
  acc.switchItem('codex:plus', 'manual');   // Claude and Copilot sit after the current item, where the preview looks
  claudeReads = 0; codexReads = 0;
  const view = acc.queueView();
  assert.strictEqual(view.find((i) => i.next).id, 'claude:default', 'the next preview still marks the same item');
  assert.strictEqual(claudeReads, 1, 'the Claude quota file is read once a view, not once for the preview and once for the row');
  assert.strictEqual(codexReads, 2, 'provider figures once per non-Claude item (Codex and Copilot), not again for the preview');
});

test('snooze binds to the window, not the exact reset millisecond: a drifted reset does not re-ask (review 2026-12-21)', () => {
  const now = Date.now(), h = 3600000, d = 86400000;
  let q = { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h }, sevenDay: { pct: 99, rawPct: 99, resetsAt: now + 3 * d }, seenAt: now, from: 'asked' };
  const { acc } = setup({}, { codex: true, now: () => now });
  acc.quotaOf = () => q;
  acc.setQueue([item('claude', 'default'), item('codex', 'plus')]);
  assert.ok(acc.relayDue(), 'due before the snooze');
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed');
  // the next gathering reports the same windows' resets a minute later
  // (a source rounding differently): same windows, no second question
  q = { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h + 60000 }, sevenDay: { pct: 99, rawPct: 99, resetsAt: now + 3 * d + 60000 }, seenAt: now, from: 'asked' };
  assert.strictEqual(acc.relayDue(), null, 'drifted reset: still the snoozed window');
  // a genuinely new 7-day window (reset a week later) is a new question
  q = { fiveHour: { pct: 99, rawPct: 99, resetsAt: now + h }, sevenDay: { pct: 99, rawPct: 99, resetsAt: now + 10 * d }, seenAt: now, from: 'asked' };
  assert.ok(acc.relayDue(), 'new window: asks again');
});

test('age follows the binding window; snooze drift is the named ten minutes (review 2026-12-21)', () => {
  const { SNOOZE_RESET_DRIFT_MS } = require('../lib/accounts');
  assert.strictEqual(SNOOZE_RESET_DRIFT_MS, 10 * 60000, '±10 minutes, named');
  const now = Date.now(), h = 3600000, d = 86400000;
  // a fresh 5-hour figure beside a kept 6-hour-old weekly window: the
  // status about the fullest (fresh) window does not read "6 hours old"
  let pq = { provider: 'codex', plan: 'plus', seenAt: now - 6 * h, reached: null, credits: null,
    windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h, seenAt: now },
      { minutes: 10080, pct: 18, rawPct: 18, resetsAt: now + 3 * d, seenAt: now - 6 * h }] };
  const { acc } = setup({}, { codex: true, copilot: true, providerQuotaOf: (id) => id === 'codex' ? pq : null, now: () => now });
  acc.setQueue([item('codex', 'plus'), item('claude', 'default')]);
  assert.strictEqual(acc.switchItem('codex:plus', 'manual').ok, true);
  const av = acc.availability(RQ.normalizeItem({ provider: 'codex', accountId: 'plus' }, acc.queue()));
  assert.match(av.status, /額度已用 99%（剛剛的數字）/, 'the fresh window ages by its own time');
  assert.ok(acc.relayDue(), 'the fresh binding window asks');
  acc.snooze();
  assert.strictEqual(acc.relayDue(), null, 'snoozed');
  // the same window, its reset drifted exactly the named ten minutes:
  // still the snoozed window; a millisecond past it is a new question
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h + SNOOZE_RESET_DRIFT_MS, seenAt: now }] });
  assert.strictEqual(acc.relayDue(), null, 'drifted by exactly ±10 minutes: same window');
  pq = Object.assign({}, pq, { windows: [{ minutes: 300, pct: 99, rawPct: 99, resetsAt: now + h + SNOOZE_RESET_DRIFT_MS + 1, seenAt: now }] });
  assert.ok(acc.relayDue(), 'past the drift: a new window asks again');
});

test('a Gemini its CLI says is signed out cannot take over, and a hand switch says where to sign in; not known yet is as before (2026-12-26)', () => {
  let said = true;   // (signed in when added, signed out since: adding one that is signed out is refused, below)
  const { acc } = setup({}, { gemini: true, geminiSignedIn: () => said });
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist')]).ok, true);
  said = false;
  const row = () => acc.queueView().find((x) => x.provider === 'gemini');
  assert.deepStrictEqual([row().usable, row().status, row().signedIn, row().installed], [false, '未登入', false, true]);
  const sw = acc.switchItem('gemini:code-assist', 'manual');
  assert.strictEqual(sw.ok, false);
  assert.match(sw.error, /Gemini 還沒登入：先到 設定 →「帳號」在 Gemini 那一列按「登入」/);
  assert.strictEqual(acc.state.currentItem, 'claude:default', 'nothing switched');
  // an API key plan has no 登入 on its line: where the key goes is what is said (review 2026-12-27)
  said = true; assert.strictEqual(acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist'), item('gemini', 'api-key')]).ok, true); said = false;
  const swk = acc.switchItem('gemini:api-key', 'manual');
  assert.strictEqual(swk.ok, false);
  assert.match(swk.error, /^Gemini 還沒登入：這個方案用 API key，先到 設定 →「帳號」照 Gemini 那一列寫的把金鑰交給它$/);
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist')]).ok, true);
  const backk = acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist'), item('gemini', 'api-key')]);
  assert.strictEqual(backk.ok, false, 'signed out: not added');
  assert.match(backk.error, /^Gemini 還沒登入：這個方案用 API key。在 設定 →「帳號」按「＋ 加入帳號」選 Gemini，照那一列寫的把金鑰交給 Gemini，再按「重新檢查」$/);
  assert.doesNotMatch(backk.error, /登入並加入/);
  // signed in: usable, and the switch goes through
  said = true;
  assert.deepStrictEqual([row().usable, row().status], [true, '已安裝，額度未知']);
  assert.strictEqual(acc.switchItem('gemini:code-assist', 'manual').ok, true);
  // not asked yet (the CLI takes a few seconds), or the answer was not understood: usable, as it was before the board asked at all
  for (const unknown of [null, undefined, 'yes', 0]) {
    const { acc: b } = setup({}, { gemini: true, geminiSignedIn: () => unknown });
    b.setQueue([item('claude', 'default'), item('gemini', 'code-assist')]);
    const r = b.queueView().find((x) => x.provider === 'gemini');
    assert.deepStrictEqual([r.usable, r.status], [true, '已安裝，額度未知'], 'answer ' + String(unknown));
    assert.strictEqual(b.switchItem('gemini:code-assist', 'manual').ok, true, 'answer ' + String(unknown));
  }
  // the asking itself failing is "not known", never "signed out"
  const { acc: c } = setup({}, { gemini: true, geminiSignedIn: () => { throw new Error('no'); } });
  c.setQueue([item('claude', 'default'), item('gemini', 'code-assist')]);
  assert.strictEqual(c.queueView().find((x) => x.provider === 'gemini').usable, true);
  // not installed is said as that, whatever was last heard about the sign-in
  let goneIn = null;   // (added while it was there and not known to be signed out; gone, and signed out, since)
  const { acc: gone } = setup({}, { gemini: false, geminiSignedIn: () => goneIn });
  assert.strictEqual(queueThenGone(gone, [item('claude', 'default'), item('gemini', 'code-assist')]).ok, true);
  goneIn = false;
  assert.strictEqual(gone.queueView().find((x) => x.provider === 'gemini').status, '未安裝');
  assert.match(gone.switchItem('gemini:code-assist', 'manual').error, /還沒裝 Gemini CLI/);
  // and Codex's line is its own: a Gemini that is signed out does not mark Codex
  let gmIn = true;
  const { acc: both } = setup({}, { gemini: true, codex: true, geminiSignedIn: () => gmIn });
  assert.strictEqual(both.setQueue([item('claude', 'default'), item('codex', 'plus'), item('gemini', 'code-assist')]).ok, true);
  gmIn = false;
  assert.strictEqual(both.queueView().find((x) => x.provider === 'gemini').usable, false);
  assert.strictEqual(both.queueView().find((x) => x.provider === 'codex').usable, true);
});

test('adding a Codex / Gemini plan is signing it in: one its CLI says is signed out is not added by hand; one in the queue already stays editable (asked 2026-12-13, said again 2026-12-26)', () => {
  for (const [provider, plan, name, key] of [['codex', 'plus', 'Codex', 'codexSignedIn'], ['gemini', 'code-assist', 'Gemini', 'geminiSignedIn']]) {
    let said = false;
    const { acc } = setup({}, { codex: true, gemini: true, copilot: true, [key]: () => said });
    const id = provider + ':' + plan, has = () => acc.state.queue.some((x) => x.id === id);
    const no = acc.setQueue([item('claude', 'default'), item(provider, plan)]);
    assert.strictEqual(no.ok, false, name);
    assert.match(no.error, new RegExp('^' + name + ' 還沒登入：在 設定 →「帳號」按「＋ 加入帳號」選 ' + name + '，再按「登入並加入」，登入完會自動加入佇列$'), 'where to do it is said');
    assert.strictEqual(has(), false, name + ': nothing added');
    // the other kinds in the same list are not what is refused: without it the list is taken
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'free')]).ok, true, 'Copilot (not known to be signed out here): added');
    // not known (its CLI has not said, or cannot): let through, as before the board asked at all
    said = null;
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item(provider, plan)]).ok, true, name + ': not known');
    assert.strictEqual(has(), true);
    // signed out since: still there, and the list can still be edited around it (reordered, stopped, taken out)
    said = false;
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item(provider, plan), item('copilot', 'free')]).ok, true, name + ': reordered though signed out');
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item(provider, plan, false), item('copilot', 'free')]).ok, true, name + ': stopped');
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'free')]).ok, true, name + ': taken out');
    // ...and put back only by signing in
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item(provider, plan)]).ok, false, name + ': not back in while signed out');
    said = true;
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'free'), item(provider, plan)]).ok, true, name + ': signed in');
  }
  // the other one being signed out refuses nothing of this one
  const { acc } = setup({}, { codex: true, gemini: true, codexSignedIn: () => false, geminiSignedIn: () => true });
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('gemini', 'code-assist')]).ok, true);
  // not installed is said as that, not as signed out
  const { acc: none } = setup({}, { codex: false, codexSignedIn: () => false });
  assert.match(none.setQueue([item('claude', 'default'), item('codex', 'plus')]).error, /還沒裝 Codex CLI/);
});

test('Copilot is the same (2026-12-27): its CLI saying it is signed out keeps it from being added by hand, relayed to and switched to; not known stays usable', () => {
  let said = false;
  const { acc } = setup({}, { copilot: true, copilotSignedIn: () => said });
  const at = () => acc.state.queue.find((x) => x.id === 'copilot:pro');
  const no = acc.setQueue([item('claude', 'default'), item('copilot', 'pro')]);
  assert.strictEqual(no.ok, false);
  assert.match(no.error, /^Copilot 還沒登入：在 設定 →「帳號」按「＋ 加入帳號」選 Copilot，再按「登入並加入」，登入完會自動加入佇列$/, 'where to do it is said');
  assert.strictEqual(at(), undefined, 'nothing added');
  // not known (its CLI has not said, cannot, or said something that is neither): let through and usable, as before the board asked at all
  for (const unknown of [null, undefined, 'yes', 1]) {
    said = unknown;
    assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'pro')]).ok, true, 'not known: ' + String(unknown));
    const av = acc.availability(at());
    assert.deepStrictEqual([av.usable, av.signedIn, av.installed, av.status], [true, null, true, '已安裝，額度未知'], String(unknown));
    assert.strictEqual(acc.setQueue([item('claude', 'default')]).ok, true);
  }
  said = null;
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'pro')]).ok, true);
  assert.strictEqual(acc.nextItem().id, 'copilot:pro', 'the next to relay to');
  // signed out since: said on its line, not the next to relay to, not switched to by hand - and still editable
  said = false;
  const out = acc.availability(at());
  assert.deepStrictEqual([out.usable, out.signedIn, out.installed, out.status], [false, false, true, '未登入']);
  assert.strictEqual(acc.nextItem(), null, 'not relayed to');
  const sw = acc.switchItem('copilot:pro', 'manual');
  assert.strictEqual(sw.ok, false);
  assert.match(sw.error, /^Copilot 還沒登入：先到 設定 →「帳號」在 Copilot 那一列按「登入」$/);
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'pro', false)]).ok, true, 'stopped though signed out');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'pro')]).ok, true, 'and started again: it was in the queue already');
  assert.strictEqual(acc.setQueue([item('claude', 'default'), item('copilot', 'pro'), item('copilot', 'free')]).ok, false, 'its other plan is not added while signed out');
  // signed in: usable, the next one, switched to
  said = true;
  const inn = acc.availability(at());
  assert.deepStrictEqual([inn.usable, inn.signedIn], [true, true]);
  assert.strictEqual(acc.nextItem().id, 'copilot:pro');
  assert.strictEqual(acc.switchItem('copilot:pro', 'manual').ok, true);
  // asking that throws is not known, not a refusal
  const { acc: thrown } = setup({}, { copilot: true, copilotSignedIn: () => { throw new Error('no'); } });
  assert.strictEqual(thrown.setQueue([item('claude', 'default'), item('copilot', 'free')]).ok, true);
  // not installed: said as that, and its CLI is not asked at all
  const { acc: none } = setup({}, { copilot: false, copilotSignedIn: () => { throw new Error('asked'); } });
  assert.match(none.setQueue([item('claude', 'default'), item('copilot', 'free')]).error, /還沒裝 Copilot CLI/);
  // Codex / Gemini signed out refuse nothing of Copilot
  const { acc: other } = setup({}, { copilot: true, codex: true, gemini: true, codexSignedIn: () => false, geminiSignedIn: () => false, copilotSignedIn: () => true });
  assert.strictEqual(other.setQueue([item('claude', 'default'), item('copilot', 'free')]).ok, true);
});
