'use strict';
const { tmpDir } = require('./_tmp');
// node --test plugins/session-board/tests/relay-server.test.js
// The unified relay queue over HTTP (2026-12-11): queue assembly, a confirmed cross-provider relay
// (Claude -> Codex handoff), and new conversations defaulting to the queue's current provider.
// Home is made up before anything loads, Claude and Codex are stand-ins.
const fs = require('fs');
const path = require('path');
const HOME = tmpDir('session-board-relay-server-');
process.env.USERPROFILE = HOME; process.env.HOME = HOME;
const WORK = path.join(HOME, 'work');
fs.mkdirSync(path.join(HOME, '.claude', 'session-board'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'sessions'), { recursive: true });
fs.mkdirSync(path.join(HOME, '.claude', 'projects'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
const FAKE_CODEX = path.join(HOME, 'codex');
fs.writeFileSync(FAKE_CODEX, '#!/bin/sh\n'); fs.chmodSync(FAKE_CODEX, 0o755);
process.env.SESSION_BOARD_CODEX = FAKE_CODEX;
const FAKE_COPILOT = path.join(HOME, 'copilot');
fs.writeFileSync(FAKE_COPILOT, '#!/bin/sh\n'); fs.chmodSync(FAKE_COPILOT, 0o755);
process.env.SESSION_BOARD_COPILOT = FAKE_COPILOT;

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { EventEmitter } = require('events');
const { createServer } = require('../server');
const { Accounts } = require('../lib/accounts');
const { Channels } = require('../lib/chat');
const { Notices } = require('../lib/notices');
const { fakeCopilotRpc, lines } = require('./_fake');

const TOKEN = 'cd'.repeat(24);
const quota99 = { fiveHour: { pct: 99, resetsAt: Date.now() + 3600000 }, sevenDay: null, seenAt: 1, from: 'asked' };

// One spawn for both providers, told apart by the binary (as in relayqueue.test.js).
const codexInputs = [], copilotInputs = [];
// Copilot speaks the SDK headless RPC since 0.87.0: the shared fake server
// (tests/_fake.js) plays this turn script on that wire; call.input is the
// prompt session.send carried.
const copilotFake = fakeCopilotRpc((p, n, call) => {
  const input = call.input;
  copilotInputs.push(input);
  const evs = input.includes('額度測試')
    ? [{ type: 'session.error', data: { message: 'You have exhausted your AI Credits' } },
       { type: 'result', sessionId: 'cp-1', exitCode: 1, data: { message: 'You have exhausted your AI Credits' } }]
    : [{ type: 'session.start', data: { sessionId: 'cp-1', selectedModel: 'auto' } },
       { type: 'assistant.message', data: { content: input.includes('請只回覆') ? '交接摘要：Copilot 進度到一半' : '接到了。' } },
       { type: 'result', sessionId: 'cp-1', exitCode: 0, usage: {} }];
  lines(p, evs);
  p.emit('exit', 0);   // the turn ends on the result event; running out is read from its text, not an exit code
}, 7000);
const fakeSpawn = (bin, args, opts) => {
  if (String(bin).includes('copilot')) return copilotFake.spawn(bin, args, opts);
  const p = new EventEmitter(); p.pid = 6000 + codexInputs.length;
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.unref = () => {};
  p.kill = () => setImmediate(() => p.emit('exit', null));
  if (String(bin).includes('codex')) {
    // app-server JSON-RPC, as the board drives it since #40 (the exec-era
    // fake left the Copilot->Codex handoff summary assertion failing)
    let buf = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (chunk) => {
      buf += chunk; let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        setImmediate(() => {
          const out = (evs) => { for (const e of evs) p.stdout.emit('data', JSON.stringify(e) + '\n'); };
          if (msg.method === 'initialize') out([{ id: msg.id, result: { userAgent: 'fake', codexHome: HOME + '/.codex' } }]);
          else if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
            out([{ id: msg.id, result: { thread: { id: (msg.params && msg.params.threadId) || 'th-1' }, model: 'gpt-fake', approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } } }]);
          } else if (msg.method === 'turn/start') {
            const text = ((msg.params.input || []).find((x) => x.type === 'text') || {}).text || '';
            codexInputs.push(text);   // the handoff summary must really arrive in turn/start
            out([{ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } },
              { method: 'item/completed', params: { threadId: 'th-1', item: { id: 'i1', type: 'agentMessage', text: '接到了。' } } },
              { method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', tokenUsage: { total: { inputTokens: 5, outputTokens: 2 } } } },
              { method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'turn-1', status: 'completed', error: null } } }]);
          }
        });
      }
      return true;
    };
    p.stdin.end = () => setImmediate(() => p.emit('exit', 0));
    return p;
  }
  const sidAt = Math.max(args.indexOf('--session-id'), args.indexOf('--resume'));
  const sid = sidAt >= 0 ? args[sidAt + 1] : '';
  p.stdin = Object.assign(new EventEmitter(), {
    write(s) {
      const m = JSON.parse(s);
      const text = m.message.content[0].text || '';
      setImmediate(() => {
        const reply = text.includes('交接摘要') ? '交接摘要：進度到一半，下一步寫測試。' : '好。';
        p.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] }, session_id: sid }) + '\n');
        p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: reply, session_id: sid }) + '\n');
      });
      return true;
    },
    end() { setImmediate(() => p.emit('exit', 0)); },
  });
  return p;
};

let server, port, accounts, channels;
const codexQuotaKicks = [];   // board Codex turn ends asking cc-statusline to gather (2026-12-19 review)
const binState = { codex: true, copilot: true };   // flipped by the uninstalled-CLI test (2026-12-11)
const ask = (p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const req = http.request({ host: '127.0.0.1', port, path: p, method: data ? 'POST' : 'GET',
    headers: Object.assign({ 'x-board-token': TOKEN }, data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }, (res) => {
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) {} resolve({ status: res.statusCode, json: j }); });
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const settle = () => new Promise((r) => setImmediate(r));

test.before(async () => {
  const data = path.join(HOME, '.claude', 'session-board');
  accounts = new Accounts(path.join(data, 'accounts.json'), {
    homeDir: HOME, dataDir: data,
    quotaOf: () => quota99,
    codexInstalled: () => true,
    copilotInstalled: () => true,
  });
  channels = new Channels(path.join(data, 'channels.json'), {
    spawn: fakeSpawn, codexBin: () => FAKE_CODEX, copilotBin: () => FAKE_COPILOT,
    codexSync: require('./_fake').noSync,
    copilotSync: require('./_fake').noSync,
    homeDir: HOME, transcriptOf: () => 'x', accountEnv: () => accounts.envFor(),
  });
  port = await require('./_tmp').freePort();
  server = createServer(TOKEN, port, {
    accounts, channels, notices: new Notices(path.join(data, 'notices.db')),
    noTimers: true, noSchedules: true, out: { spawn: fakeSpawn },
    codexBin: () => (binState.codex ? FAKE_CODEX : ''), copilotBin: () => (binState.copilot ? FAKE_COPILOT : ''),
    refreshProviderQuota: (id) => { codexQuotaKicks.push(id); return Promise.resolve({ ok: true, asked: true }); },
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
});
test.after(() => {
  try { channels.shutdown(); } catch (e) {}
  try { server.close(); if (server.closeAllConnections) server.closeAllConnections(); } catch (e) {}
  try { require('../lib/db').close(path.join(HOME, '.claude', 'session-board', 'notices.db')); } catch (e) {}
  setTimeout(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (e) {} }, 200).unref();
});

test('queue assembly and the relay preview over /api/accounts', async () => {
  let r = await ask('/api/accounts');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.queue.map((i) => i.id), ['claude:default'], 'migrated queue: just the default account');
  assert.strictEqual(r.json.relay, null, '99% but no next item: no reminder');
  r = await ask('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'copilot', accountId: 'free', enabled: true }, { provider: 'codex', accountId: 'plus', enabled: true }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.queue.find((i) => i.next).id, 'copilot:free', 'installed Copilot Free is the preview');
  assert.strictEqual(r.json.relay.to.name, 'Copilot · Free');
  assert.strictEqual(r.json.sources.find((i) => i.id === 'copilot:pro').status, '已安裝，額度未知');
  r = await ask('/api/accounts', { queue: [{ provider: 'codex', accountId: 'plus', enabled: true }] });
  assert.strictEqual(r.status, 400, 'the current item cannot be removed');
});

test('confirming a cross-provider relay hands the conversation over and moves the queue', async () => {
  const conv = channels.create(WORK); conv.title = '正在做的事';
  channels.send(conv.sessionId, '開始', undefined, '', '', { yours: true });
  await settle(); await settle();
  let r = await ask('/api/accounts', { relay: 'confirm' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.relayJob.phase, 'handing');
  for (let i = 0; i < 50 && r.json.relayJob.phase === 'handing'; i++) { await new Promise((x) => setTimeout(x, 20)); r = await ask('/api/accounts'); }
  assert.strictEqual(r.json.relayJob.phase, 'done', JSON.stringify(r.json.relayJob));
  assert.strictEqual(r.json.relayJob.kind, 'handoff');
  assert.strictEqual(r.json.relayJob.result.handed.length, 1);
  assert.strictEqual(r.json.relayJob.result.failed.length, 0);
  assert.strictEqual(r.json.currentItem, 'copilot:free');
  assert.strictEqual(r.json.defaultProvider, 'copilot');
  assert.ok(conv.handedOff && conv.handedOff.toProvider === 'copilot', 'the original is marked');
  assert.match(copilotInputs.join('\n'), /交接摘要：進度到一半/, 'the continuation got the summary as its first message');
  const cont = channels.get(conv.handedOff.toSessionId);
  assert.strictEqual(cont.provider, 'copilot');
  assert.strictEqual(cont.title, '正在做的事');
});

test('a new conversation defaults to the queue position; naming a provider by hand still wins', async () => {
  let r = await ask('/api/new', { cwd: WORK });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(channels.get(r.json.sessionId).provider, 'copilot', 'queue sits on Copilot: the new conversation is Copilot');
  r = await ask('/api/new', { cwd: WORK, provider: 'claude' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(channels.get(r.json.sessionId).provider, undefined, 'hand-picked Claude stays Claude');
  const s = await ask('/api/sessions');
  assert.strictEqual(s.json.features.defaultProvider, 'copilot');
  assert.strictEqual(s.json.features.copilot.installed, true);
  // the install hints ride in features (2026-12-11): lib/codex.js / lib/copilot.js hold the one wording
  assert.match(s.json.features.codex.installHint, /npm install -g @openai\/codex/);
  assert.match(s.json.features.copilot.installHint, /npm install -g @github\/copilot/);
  const handed = s.json.sessions.find((x) => x.handedOff);
  assert.ok(handed, 'the handed-off mark reaches the session list');
});

test('a Copilot quota error offers relay to the next item; confirming hands back across providers', async () => {
  const cont = channels.list().find((c) => c.provider === 'copilot' && !c.handedOff);
  assert.ok(cont, 'the Copilot continuation is on the board');
  channels.send(cont.sessionId, '額度測試');
  await settle(); await settle();
  let r = await ask('/api/accounts');
  assert.ok(r.json.relay, 'the used-up error raised the relay reminder');
  assert.deepStrictEqual([r.json.relay.from.provider, r.json.relay.from.exhausted, r.json.relay.to.name],
    ['copilot', true, 'Codex · Plus'], 'the toast data names the relay target');
  r = await ask('/api/accounts', { relay: 'confirm' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  for (let i = 0; i < 50 && r.json.relayJob.phase === 'handing'; i++) { await new Promise((x) => setTimeout(x, 20)); r = await ask('/api/accounts'); }
  assert.strictEqual(r.json.relayJob.phase, 'done', JSON.stringify(r.json.relayJob));
  assert.strictEqual(r.json.currentItem, 'codex:plus');
  assert.ok(cont.handedOff && cont.handedOff.toProvider === 'codex', 'the Copilot original is marked');
  assert.match(codexInputs.join('\n'), /交接摘要：Copilot 進度到一半/, 'the Codex continuation got the Copilot summary');
  assert.strictEqual(r.json.relay, null, 'moved on: no reminder left');
  // the Codex continuation's turn ending asked cc-statusline to gather fresh
  // figures (throttled server-side; the stub counts the askings that got through)
  await settle();
  assert.ok(codexQuotaKicks.length >= 1 && codexQuotaKicks.every((id) => id === 'codex'),
    'a board Codex turn end triggers quota gathering: ' + JSON.stringify(codexQuotaKicks));
});

test('LINE stays Claude, an uninstalled queue position falls back with a notice, /api/model and messages (2026-12-11)', async () => {
  // queue sits on Codex (previous test); a LINE conversation must not follow it
  let r = await ask('/api/new', { cwd: WORK, by: 'line' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(channels.get(r.json.sessionId).provider, undefined, 'LINE is fixed to Claude');
  assert.strictEqual(r.json.provider, 'claude');

  // the CLI vanishes (uninstalled): unnamed falls back to Claude and says so; hand-picked is refused with a code
  accounts.codexInstalled = () => false; binState.codex = false;
  r = await ask('/api/new', { cwd: WORK });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.fallbackFrom, 'codex');
  assert.match(r.json.notice, /先用 Claude/);
  assert.strictEqual(channels.get(r.json.sessionId).provider, undefined);
  r = await ask('/api/new', { cwd: WORK, provider: 'codex' });
  assert.strictEqual(r.status, 400);
  assert.deepStrictEqual([r.json.code, r.json.fallback], ['provider-not-installed', 'claude']);
  accounts.codexInstalled = () => true; binState.codex = true;
  // the queue sitting on a provider this build does not know (2026-12-27): Claude opens, and it is said by the name it has
  const wasItem = accounts.state.currentItem;
  accounts.state.queue.push({ id: 'newcomer:pro', provider: 'newcomer', accountId: 'pro', label: 'x', enabled: true }); accounts.state.currentItem = 'newcomer:pro';
  r = await ask('/api/new', { cwd: WORK });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual([r.json.provider, r.json.fallbackFrom, channels.get(r.json.sessionId).provider], ['claude', 'newcomer', undefined]);
  assert.strictEqual(r.json.notice, '接力佇列目前停在這一版看板不認得的一家（newcomer），這次先用 Claude 開新對話；更新看板，或在設定 →「接力佇列」切到別的項目。');
  accounts.state.queue.pop(); accounts.state.currentItem = wasItem;

  // /api/model refuses a Codex conversation instead of storing a Claude model name on it
  const cx = channels.list().find((c) => c.provider === 'codex' && !c.handedOff) || channels.create(WORK, undefined, { provider: 'codex' });
  r = await ask('/api/model', { sessionId: cx.sessionId, model: 'opus' });
  assert.strictEqual(r.status, 409);
  assert.match(r.json.error, /Codex/);

  // messages: error keeps its role, before/after page the log
  cx.log = Array.from({ length: 150 }, (_, i) => ({ id: 'm' + i, role: i === 149 ? 'error' : 'user', text: 't' + i, ts: i }));
  r = await ask('/api/messages?sid=' + cx.sessionId);
  assert.strictEqual(r.json.items.length, 120);
  assert.strictEqual(r.json.from, 30);
  assert.strictEqual(r.json.more, true);
  assert.strictEqual(r.json.items[119].role, 'error', 'an error is not relabelled assistant');
  r = await ask('/api/messages?sid=' + cx.sessionId + '&before=30');
  assert.deepStrictEqual([r.json.items.length, r.json.from, r.json.more], [30, 0, false]);
  r = await ask('/api/messages?sid=' + cx.sessionId + '&after=140');
  assert.deepStrictEqual([r.json.items.length, r.json.items[0].text], [10, 't140']);
});

test('a relay confirm for a stale reminder answers 409 with the current accounts view (2026-12-11)', async () => {
  let r = await ask('/api/accounts', { queue: [{ provider: 'codex', accountId: 'plus', enabled: true }, { provider: 'claude', accountId: 'default', enabled: true }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(accounts.noteExhausted('codex', 'usage limit reached'), true, 'Codex exhaustion is noted like Copilot');
  r = await ask('/api/accounts');
  assert.ok(r.json.relay && r.json.relay.from.provider === 'codex', 'the reminder offers the next item');
  r = await ask('/api/accounts', { relay: 'confirm', expect: 'stale-id' });
  assert.strictEqual(r.status, 409);
  assert.ok(Array.isArray(r.json.queue) && r.json.relay, 'the 409 carries accountsView, as snooze already did');
  r = await ask('/api/accounts', { relay: 'snooze' });
  assert.strictEqual(r.status, 200);
});

test('sitting on Codex, /api/quota names whose figures they are: the Claude account, not Codex (2026-12-19)', async () => {
  let r = await ask('/api/accounts', { queue: [{ provider: 'codex', accountId: 'plus', enabled: true }, { provider: 'claude', accountId: 'default', enabled: true }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  r = await ask('/api/accounts', { switchItem: 'codex:plus' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  r = await ask('/api/quota');
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.currentItem, 'codex:plus', 'the queue sits on Codex');
  assert.deepStrictEqual(r.json.quotaFor, { provider: 'claude', accountId: 'default' }, 'the figures are the Claude account\'s, said so');
  assert.strictEqual(r.json.providerQuota.provider, 'codex', 'Codex figures ride along as providerQuota');
  assert.strictEqual(r.json.queue.find((i) => i.current).quotaKnown, r.json.providerQuota.windows.length > 0, 'known exactly when gathered figures exist, never estimated');
});

test('second review C: onTurnEnd trailing retry, failure retry, boardInternal does not eat the slot', async () => {
  const data = path.join(HOME, '.claude', 'session-board');
  const acc2 = new Accounts(path.join(data, 'accounts2.json'), {
    homeDir: HOME, dataDir: data, quotaOf: () => quota99,
    codexInstalled: () => true, copilotInstalled: () => true,
  });
  const ch2 = new Channels(path.join(data, 'channels2.json'), {
    spawn: fakeSpawn, codexBin: () => FAKE_CODEX, copilotBin: () => FAKE_COPILOT,
    codexSync: require('./_fake').noSync, copilotSync: require('./_fake').noSync,
    homeDir: HOME, transcriptOf: () => 'x', accountEnv: () => acc2.envFor(),
  });
  let calls = 0;
  const srv2 = createServer(TOKEN, 0, {
    accounts: acc2, channels: ch2, notices: new Notices(path.join(data, 'notices2.db')),
    noTimers: true, noSchedules: true, out: { spawn: fakeSpawn },
    codexBin: () => FAKE_CODEX, copilotBin: () => FAKE_COPILOT,
    codexQuotaKickMs: 80, codexQuotaRetryMs: 80,
    refreshProviderQuota: () => { calls++; return Promise.resolve(calls === 1 ? { ok: false, asked: true, error: 'x' } : { ok: true, asked: true }); },
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    // the board's own integration conversation does not eat the slot
    ch2.onTurnEnd({ provider: 'codex', boardInternal: true });
    await sleep(20);
    assert.strictEqual(calls, 0, 'boardInternal turn end: no kick, slot untouched');
    // a real turn kicks at once; it fails, so it retries by itself
    ch2.onTurnEnd({ provider: 'codex' });
    await sleep(20);
    assert.strictEqual(calls, 1, 'real turn end kicks immediately after boardInternal');
    // another turn inside the throttle: one trailing asking, not dropped
    ch2.onTurnEnd({ provider: 'codex' });
    ch2.onTurnEnd({ provider: 'codex' });
    await sleep(300);
    assert.ok(calls >= 2, 'failure retried / trailing asking ran: calls=' + calls);
    const settledCalls = calls;
    await sleep(250);
    assert.strictEqual(calls, settledCalls, 'no endless retrying once it succeeds');
  } finally {
    try { ch2.shutdown(); } catch (e) {}
    try { srv2.close(); } catch (e) {}
  }
});

// Antigravity's figures come on asking only (cc-statusline's module runs `agy usage`, 2026-12-27): its turn ending asks
// for them, by its own id and on its own throttle - a Codex turn just before does not hold it back - and the other
// providers' turns (nothing answers on asking for them) ask for nothing.
test('a board Antigravity turn ending asks for Antigravity\'s figures, apart from Codex\'s slot; Gemini\'s and Copilot\'s ask for nothing', async () => {
  const data = path.join(HOME, '.claude', 'session-board');
  const acc3 = new Accounts(path.join(data, 'accounts3.json'), { homeDir: HOME, dataDir: data, quotaOf: () => quota99, codexInstalled: () => true, copilotInstalled: () => true });
  const ch3 = new Channels(path.join(data, 'channels3.json'), {
    spawn: fakeSpawn, codexBin: () => FAKE_CODEX, copilotBin: () => FAKE_COPILOT,
    codexSync: require('./_fake').noSync, copilotSync: require('./_fake').noSync,
    homeDir: HOME, transcriptOf: () => 'x', accountEnv: () => acc3.envFor(),
  });
  const asked = [];
  const srv3 = createServer(TOKEN, 0, {
    accounts: acc3, channels: ch3, notices: new Notices(path.join(data, 'notices3.db')),
    noTimers: true, noSchedules: true, out: { spawn: fakeSpawn },
    codexBin: () => FAKE_CODEX, copilotBin: () => FAKE_COPILOT,
    codexQuotaKickMs: 5000, codexQuotaRetryMs: 5000,
    refreshProviderQuota: (id) => { asked.push(id); return Promise.resolve({ ok: true, asked: true }); },
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    ch3.onTurnEnd({ provider: 'gemini' }); ch3.onTurnEnd({ provider: 'copilot' }); ch3.onTurnEnd({ provider: 'claude' }); ch3.onTurnEnd({ provider: 'newcomer' }); ch3.onTurnEnd({ provider: 'constructor' });
    ch3.onTurnEnd({ provider: 'antigravity', boardInternal: true });
    await sleep(20);
    assert.deepStrictEqual(asked, [], 'none of these asks');
    ch3.onTurnEnd({ provider: 'codex' });
    ch3.onTurnEnd({ provider: 'antigravity' });
    await sleep(20);
    assert.deepStrictEqual(asked, ['codex', 'antigravity'], 'each asked at once, by its own id');
    ch3.onTurnEnd({ provider: 'antigravity' });
    await sleep(20);
    assert.deepStrictEqual(asked, ['codex', 'antigravity'], 'inside its own throttle: the trailing asking is owed, not run now');
  } finally {
    try { ch3.shutdown(); } catch (e) {}
    try { srv3.close(); } catch (e) {}
  }
});

test('a same-provider account switch runs no asset conversion; crossing providers does (2026-12-20)', async () => {
  const calls = [];
  const real = channels.integratePortability.bind(channels);
  channels.integratePortability = (provider, cwd) => { calls.push(provider); return Promise.resolve({ merged: [], failed: [], conflicts: 0 }); };
  try {
    let r = await ask('/api/accounts', { queue: [{ provider: 'codex', accountId: 'plus', enabled: true }, { provider: 'codex', accountId: 'api-key', enabled: true }, { provider: 'claude', accountId: 'default', enabled: true }] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    r = await ask('/api/accounts', { switchItem: 'codex:plus' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    calls.length = 0;
    r = await ask('/api/accounts', { switchItem: 'codex:api-key' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.deepStrictEqual(calls, [], 'Codex Plus -> Codex API key: same AI, no conversion');
    r = await ask('/api/accounts', { switchItem: 'claude:default' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.deepStrictEqual(calls, ['claude'], 'crossing providers still integrates');
  } finally { channels.integratePortability = real; }
});

test('switching to Copilot answers with its quota reason at once, not after /api/quota (review 2026-12-21)', async () => {
  let r = await ask('/api/accounts', { queue: [{ provider: 'claude', accountId: 'default', enabled: true }, { provider: 'copilot', accountId: 'free', enabled: true }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  r = await ask('/api/accounts', { switchItem: 'copilot:free' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.currentItem, 'copilot:free');
  // the card is redrawn from this answer merged over the old data: without
  // providerQuota here it said bare 「額度未知」 while the mode line promised
  // the card would write the reason, until the next /api/quota poll
  assert.ok(r.json.providerQuota, 'switch answer carries providerQuota');
  assert.strictEqual(r.json.providerQuota.provider, 'copilot');
  assert.match(r.json.providerQuota.unknown || '', /查不到|沒有公開/, 'the reason is there at the instant of the switch');
  r = await ask('/api/accounts', { switchItem: 'claude:default' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.providerQuota, null, 'switching back to Claude clears the other provider figures at once');
});
