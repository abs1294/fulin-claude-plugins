'use strict';
// node --test plugins/session-board/tests/codex.test.js
// Codex conversations (2026-12-11): the adapter's event normalization and
// sandbox mapping, and a whole turn through Channels with a fake codex
// process emitting recorded JSONL (thread.started / item.* / turn.completed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const { fakeCli, lines, noSync } = require('./_fake');   // the fake process, shared (2026-12-11)
const Codex = require('../lib/codex');
const { Channels } = require('../lib/chat');

const made = [];
const tmp = () => { const d = tmpDir('session-board-codex-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });

test('sandbox mapping: plan/dontAsk read-only, bypass danger-full-access, general workspace-write (2026-12-18/19)', () => {
  for (const m of ['plan', 'dontAsk', '', 'weird']) assert.strictEqual(Codex.sandboxFor(m), 'read-only', m + ': never widened by default');
  for (const m of ['default', 'acceptEdits', 'auto']) assert.strictEqual(Codex.sandboxFor(m), 'workspace-write', m);
  assert.strictEqual(Codex.sandboxFor('bypassPermissions'), 'danger-full-access', '全部不問 = whole machine, same as Claude bypass, no quiet downgrade');
  // exec does not honour an approval policy (0.153.4 on Windows ran as never, 2026-12-11):
  // none is offered, so nothing claims a narrowing that is not there
  assert.strictEqual(Codex.approvalFor, undefined);
  for (const m of ['plan', 'default', 'bypassPermissions']) assert.ok(!Codex.argsFor({ mode: m }).some((a) => a.includes('approval')), m + ': no approval flag sent');
  assert.ok(!Codex.INSTALL_HINT.endsWith('。'), 'the hint takes the next sentence joined onto it: no 。。');
});

test('args: exec flags before resume, prompt on stdin', () => {
  // --ask-for-approval is not an exec flag and -c approval_policy is not honoured by exec
  // (real CLI, 2026-12-11): neither is sent, the sandbox is the boundary
  assert.deepStrictEqual(Codex.argsFor({ mode: 'plan' }),
    ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '-']);
  assert.ok(!Codex.argsFor({ mode: 'bypassPermissions' }).includes('--ask-for-approval'));
  assert.ok(!Codex.argsFor({ mode: 'bypassPermissions' }).includes('--approve-for-me'), 'unconfirmed on the user\'s CLI: an unknown flag fails the whole turn');
  assert.ok(!Codex.argsFor({ threadId: '--yolo' }).includes('resume'), 'a thread id is never an option');
  assert.ok(!Codex.argsFor({ threadId: 'th 1; rm' }).some((a) => a.includes('rm')), 'nor a second word');
  assert.deepStrictEqual(Codex.normalize({ type: 'thread.started', thread_id: 'bad id!' }), [], 'a reported id with other characters is not kept');
  const r = Codex.argsFor({ threadId: 'th-1', model: 'gpt-x', effort: 'high' });
  assert.ok(r.indexOf('-s') < r.indexOf('resume'), 'sandbox flag must precede the resume subcommand');
  assert.deepStrictEqual(r.slice(-3), ['resume', 'th-1', '-']);
  const ri = Codex.argsFor({ threadId: 'th-1', images: ['/tmp/a.png', '/tmp/b,c.png'] });
  assert.deepStrictEqual(ri.slice(-3), ['th-1', '--image=/tmp/a.png', '-'], 'image after the resume id, where resume takes it; a comma path never reaches --image (Codex splits on commas)');
  assert.ok(Codex.argsFor({ mode: 'plan', sandbox: 'danger-full-access; rm' }).includes('read-only'), 'a sandbox value that is not one of the three widens nothing');
});

test('normalize: thread, message, tools, usage, failure, unknown kinds', () => {
  assert.deepStrictEqual(Codex.normalize({ type: 'thread.started', thread_id: 'th-9' }), [{ type: 'thread', threadId: 'th-9' }]);
  assert.deepStrictEqual(Codex.normalize({ type: 'item.completed', item: { type: 'agent_message', text: '好了' } }), [{ type: 'assistant', text: '好了' }]);
  assert.deepStrictEqual(Codex.normalize({ type: 'item.started', item: { type: 'agent_message', text: '好' } }), []);
  const cmd = Codex.normalize({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', aggregated_output: 'a.txt', exit_code: 0 } });
  assert.strictEqual(cmd[0].tool, 'Bash'); assert.strictEqual(cmd[0].text, 'ls'); assert.match(cmd[0].detail, /a\.txt/);
  const fc = Codex.normalize({ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'x.js', kind: 'update' }] } });
  assert.strictEqual(fc[0].text, 'x.js');
  const done = Codex.normalize({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 25, reasoning_output_tokens: 5 } });
  assert.deepStrictEqual(done[0].usage, { input: 100, cached: 40, output: 25, reasoning: 5 });
  assert.strictEqual(Codex.normalize({ type: 'turn.failed', error: { message: '額度沒了' } })[0].isError, true);
  assert.deepStrictEqual(Codex.normalize({ type: 'something.new' }), []);
  assert.strictEqual(Codex.normalize({ type: 'item.completed', item: { id: 'i3', type: 'todo_list' } })[0].tool, 'todo_list');
});

test('normalize: Codex warnings are notices, not errors (2026-12-18 real run)', () => {
  const clamp = Codex.normalize({ type: 'item.completed', item: { id: 'w1', type: 'error', message: 'clamping SessionEnd hook timeout to 3s in C:\\Users\\User\\.codex\\hooks.json' } });
  assert.strictEqual(clamp[0].type, 'notice'); assert.match(clamp[0].text, /上限是 3 秒/);
  const skills = Codex.normalize({ type: 'error', message: 'Skill descriptions were shortened to fit the skills context budget. Codex can still see every skill' });
  assert.strictEqual(skills[0].type, 'notice'); assert.match(skills[0].text, /skill 太多/);
  const real = Codex.normalize({ type: 'error', message: 'stream disconnected' });
  assert.strictEqual(real[0].type, 'error', 'a real failure stays an error');
  const qw = Codex.normalize({ type: 'error', message: 'Warning: usage limit reached' });
  assert.deepStrictEqual([qw[0].type, qw[0].quotaExhausted], ['error', true], 'quota wording wins over warning shape, relay still fires');
  for (const t of ['Warning: authentication failed, continuing without hooks', 'Warning: rate limit exceeded', 'clamping sandbox to read-only: workspace is not trusted']) {
    assert.strictEqual(Codex.normalize({ type: 'error', message: t })[0].type, 'error', 'only the two known degradations are notices: ' + t);
  }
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
  assert.ok(Codex.argsFor({ images: out.files }).filter((a) => a.startsWith('--image=')).length === 2, 'codex --image= per picture');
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

// A fake codex: tests/_fake.js fakeCli, playing the given JSONL lines and exiting.
const fakeCodex = (script) => fakeCli(script, 4242);

test('a codex conversation: first turn makes the thread, second resumes it, usage and log kept', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p, n) => {
    if (n === 1) lines(p, [
      { type: 'thread.started', thread_id: 'th-1' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls', aggregated_output: 'a', exit_code: 0 } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '第一答' } },
      { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3, reasoning_output_tokens: 1 } },
    ]);
    else lines(p, [
      { type: 'thread.started', thread_id: 'th-1' },
      { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '第二答' } },
      { type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 4 } },
    ]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const seen = [];
  const res = { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} };
  ch.subscribe(c.sessionId, res);
  assert.strictEqual(ch.isEmpty(c), true);
  assert.deepStrictEqual(ch.send(c.sessionId, '第一問', undefined, '', undefined, { yours: true }), { ok: true, queued: false, mid: false });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls[0].input, '第一問');
  assert.ok(!fake.calls[0].args.includes('resume'));
  assert.strictEqual(c.threadId, 'th-1');
  assert.strictEqual(ch.status(c), 'idle');
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['tool', 'ls'], ['assistant', '第一答']]);
  const ym = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
  assert.deepStrictEqual(c.codexUsage, { input: 10, cached: 2, output: 3, reasoning: 1, turns: 1,
    months: { [ym]: { input: 10, cached: 2, output: 3, reasoning: 1, turns: 1 } } }, 'cumulative, plus this month share for the war room (2026-12-11)');
  assert.ok(seen.some((e) => e.type === 'assistant' && e.text === '第一答'));
  assert.ok(seen.some((e) => e.type === 'result' && e.codexUsage && e.codexUsage.turns === 1));

  assert.strictEqual(ch.send(c.sessionId, '第二問').ok, true);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(fake.calls[1].args.slice(-3), ['resume', 'th-1', '-']);
  assert.strictEqual(c.codexUsage.turns, 2);
  assert.strictEqual(c.codexUsage.input, 20, 'turn.completed usage is the thread total: replaced, not added (10 then 20 is 20, not 30)');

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

test('a plan defaultMode runs read-only: the mode shown is the mode that runs (2026-12-11)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p) => { lines(p, [{ type: 'turn.completed', usage: {} }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d, defaultMode: () => 'plan' });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.strictEqual(ch.effectiveMode(c), 'plan');
  ch.send(c.sessionId, '看一下');
  await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[0].args.includes('read-only'), 'not workspace-write under a read-only label: ' + fake.calls[0].args.join(' '));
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
  const fake = fakeCodex((p, n) => {
    if (n === 1) { release = () => { lines(p, [{ type: 'thread.started', thread_id: 'th-2' }, { type: 'turn.completed', usage: {} }]); p.emit('exit', 0); }; return; }
    if (n === 2) { lines(p, [{ type: 'turn.failed', error: { message: '額度沒了' } }]); p.emit('exit', 1); return; }
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  assert.strictEqual(ch.send(c.sessionId, '看圖', [{ mime: 'image/png', data: 'iVBORw==' }]).ok, true, 'pictures are staged into the workspace, not refused (2026-12-18)');
  await new Promise((r) => setImmediate(r));
  assert.ok(fake.calls[0].args.some((a) => a.startsWith('--image=') && /attachments/.test(a)), 'native image input: --image= staged file'); assert.ok(!/attachments/.test(fake.calls[0].input), 'prompt does not point at a path');
  const q = ch.send(c.sessionId, '一');   // while busy: queued by the board, sent as the next turn
  assert.strictEqual(q.queued, true);
  release();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls.length, 2);
  assert.strictEqual(fake.calls[1].input, '一');
  ch.send(c.sessionId, '二');
  await new Promise((r) => setImmediate(r));
  assert.ok(c.log.some((x) => x.role === 'error' && /額度沒了/.test(x.text)), 'failed turn is in the log');
  assert.strictEqual(ch.status(c), 'idle');

  // stop kills the turn and drops what was queued
  const fake2 = fakeCodex(() => {});
  const ch3 = new Channels(path.join(d, 'c3.json'), { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c3 = ch3.create(d, undefined, { provider: 'codex' });
  ch3.send(c3.sessionId, '跑很久');
  await new Promise((r) => setImmediate(r));
  ch3.send(c3.sessionId, '排隊的');
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake2.calls.length, 1, 'queued message did not go after stop');
  assert.deepStrictEqual((c3.unsent || []).map((x) => x.text), ['排隊的'], 'and it is told as unsent, not dropped (2026-12-11)');
  assert.ok(!(c3.log || []).some((x) => x.text === '排隊的'), 'it was never logged as if sent');
  // an image-only message queued while busy, then stopped: told as unsent WITH
  // its picture, and resending carries the picture (red-team 2026-12-19)
  ch3.send(c3.sessionId, '再跑'); await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch3.send(c3.sessionId, '', [{ mime: 'image/png', data: 'iVBORw==' }]).queued, true);
  assert.strictEqual(ch3.stop(c3.sessionId), true);
  await new Promise((r) => setImmediate(r));
  const un = (c3.unsent || []).find((x) => x.files && x.files.length);
  assert.ok(un, 'the image-only queued message is unsent, not vanished: ' + JSON.stringify(c3.unsent));
  assert.strictEqual(ch3._unsentList(c3).find((x) => x.id === un.id).images, 1);
  assert.strictEqual(ch3.unsent(c3.sessionId, un.id, 'resend').ok, true);
  await new Promise((r) => setImmediate(r));
  assert.ok(fake2.calls[fake2.calls.length - 1].args.some((a) => a.startsWith('--image=')), 'resent with its picture attached');
  // an attached picture that cannot go refuses the message, picture and all
  const bad = ch3.send(c3.sessionId, '看圖', [{ mime: 'image/heic', data: 'iVBORw==' }]);
  assert.strictEqual(bad.ok, false); assert.match(bad.error, /附不上去/);
  ch.shutdown(); ch3.shutdown();
});

test('resend: the same picture carried back and named in the text attaches once (review 2026-12-20)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const fake = fakeCodex((p) => { lines(p, [{ type: 'thread.started', thread_id: 'th-dup' }, { type: 'turn.completed', usage: {} }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  const shot = path.join(d, 'shot.png');
  fs.writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
  // first send names the workspace picture: it attaches as itself
  assert.strictEqual(ch.send(c.sessionId, '看 ' + shot, null, '', '', { yours: true }).ok, true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(fake.calls[0].args.filter((a) => a.startsWith('--image=')).length, 1);
  // the unsent resend of that message: carried file + the path still in the
  // text must not hand the CLI the same picture twice
  c.unsent = [{ id: 'u1', text: '看 ' + shot, files: [shot], n: 1, at: Date.now() }];
  assert.strictEqual(ch.unsent(c.sessionId, 'u1', 'resend').ok, true);
  await new Promise((r) => setImmediate(r));
  const last = fake.calls[fake.calls.length - 1];
  assert.strictEqual(last.args.filter((a) => a.startsWith('--image=')).length, 1, 'one picture, once: ' + last.args.join(' '));
  ch.shutdown();
});

test('queued messages keep their order in the log, survive a restart as unsent, and quota is detected (2026-12-11)', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  let release;
  const fake = fakeCodex((p, n) => {
    if (n === 1) { release = () => { lines(p, [{ type: 'thread.started', thread_id: 'th-q' }, { type: 'item.completed', item: { id: 'a', type: 'agent_message', text: '第一答' } }, { type: 'turn.completed', usage: { input_tokens: 5 } }]); p.emit('exit', 0); }; return; }
    lines(p, [{ type: 'item.completed', item: { id: 'b', type: 'agent_message', text: '第二答' } }, { type: 'turn.completed', usage: { input_tokens: 9 } }]);
    p.emit('exit', 0);
  });
  const ch = new Channels(file, { spawn: fake.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c = ch.create(d, undefined, { provider: 'codex' });
  ch.send(c.sessionId, '第一問');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ch.send(c.sessionId, '第二問').queued, true);
  assert.deepStrictEqual(c.log.map((x) => x.text), ['第一問'], 'the queued message is not logged before the running reply');
  release();
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(c.log.map((x) => [x.role, x.text]), [['user', '第一問'], ['assistant', '第一答'], ['user', '第二問'], ['assistant', '第二答']], 'log order is conversation order');
  assert.strictEqual(c.codexUsage.input, 9);
  ch.shutdown();

  // queued when the board ends: read back as unsent, in order, not run and not lost
  const fake2 = fakeCodex(() => {});
  const ch2 = new Channels(file, { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  const c2 = ch2.get(c.sessionId);
  ch2.send(c2.sessionId, '跑很久');
  await new Promise((r) => setImmediate(r));
  ch2.send(c2.sessionId, '排隊一'); ch2.send(c2.sessionId, '排隊二');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).find((x) => x.sessionId === c.sessionId);
  assert.deepStrictEqual(saved.turnQueue.map((x) => x.text), ['排隊一', '排隊二'], 'the queue is saved with the conversation');
  const ch3 = new Channels(file, { spawn: fake2.spawn, codexBin: () => '/fake/codex', codexSync: noSync, homeDir: d });
  assert.deepStrictEqual((ch3.get(c.sessionId).unsent || []).map((x) => x.text), ['排隊一', '排隊二'], 'a restart tells them as unsent');
  ch2.shutdown(); ch3.shutdown();

  // quota wording: exhaustion yes, a transient rate limit no
  for (const t of ["You've hit your usage limit for this month", 'insufficient_quota', 'quota exceeded', '額度用完了']) assert.strictEqual(Codex.isQuotaError(t), true, t);
  for (const t of ['rate limit exceeded, retry later', '429', 'context length exceeded', '']) assert.strictEqual(Codex.isQuotaError(t), false, t);
  assert.strictEqual(Codex.normalize({ type: 'turn.failed', error: { message: 'usage limit reached' } })[0].quotaExhausted, true);
});

test('the kept log is bounded by count, item size and total, and says what was cut (2026-12-11)', () => {
  const { trimLog, LOG_MAX_ITEMS, LOG_MAX_ITEM_CHARS } = require('../lib/chat');
  const big = trimLog([{ role: 'assistant', text: 'x'.repeat(LOG_MAX_ITEM_CHARS + 5000) }]);
  assert.strictEqual(big[0].truncated, true);
  assert.match(big[0].text, /太長，後面省略/);
  assert.ok(big[0].text.length <= LOG_MAX_ITEM_CHARS + 20);
  const many = trimLog(Array.from({ length: 500 }, (_, i) => ({ role: 'user', text: 'm' + i })));
  assert.strictEqual(many.length, LOG_MAX_ITEMS);
  assert.strictEqual(many[many.length - 1].text, 'm499', 'the newest are kept');
  const heavy = trimLog(Array.from({ length: 100 }, () => ({ role: 'assistant', text: 'y'.repeat(20000) })));
  assert.ok(heavy.reduce((n, x) => n + x.text.length, 0) <= 400000 + 20000, 'total size bounded');
});
