'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/copilot-autoapprove.test.js
// An ordinary Copilot conversation's board auto-approval (option C,
// 2026-12-22, lib/copilot.js autoApproves / insideFolder): reads, shell
// requests whose every command Copilot marked readOnly, and writes inside
// the conversation's folder are approved once by the board; everything else
// is the card as before. read-only and full keep their own policy. The
// approved steps say so on their line - live and after a reload (rendered
// DOM read back in a real Chromium, no screenshots).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { tmpDir, inTmpDir } = require('./_tmp');
const Copilot = require('../lib/copilot');

const made = [];
const tmp = (p = 'session-board-autoapprove-') => { const d = tmpDir(p); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const ONCE = { kind: 'approve-once', board: true };
// A POSIX platform that is not this machine's: pathPlace judges the text alone and never touches the disk, so
// made-up folders such as /Users/me/proj can be used (on a real Mac, darwin would look them up and find nothing).
const POSIX = process.platform === 'darwin' ? 'linux' : 'darwin';
const dec = (req, cwd, platform) => Copilot.accessDecision('', req, { cwd, platform });
// requests in the shape the real Copilot CLI 1.0.129 sends (recorded 2026-12-23, every probe rejected)
const shellReq = (cwd, o = {}) => Object.assign({ kind: 'shell', toolCallId: 't', intention: 'x', fullCommandText: 'echo hi', shellType: 'powershell',
  commands: [{ identifier: 'echo', readOnly: true, allowMatchIdentifier: null }], hasParseErrors: false,
  commandSegments: [{ identifier: 'echo', fullCommandText: 'echo hi', allowMatchIdentifier: null, staticTokens: ['echo', 'hi'], hasUnboundExecutableContent: false, workingDirectory: cwd }],
  possiblePaths: [], readOnly: true, canOfferSessionApproval: false, possibleUrls: [], hasWriteFileRedirection: false }, o);
const writeReq = (fileName, o = {}) => Object.assign({ kind: 'write', toolCallId: 't', intention: 'Create file', fileName, diff: '+hi', newFileContents: 'hi',
  fileEdits: [{ before: null, after: { path: fileName, content: 'hi' } }], canOfferSessionApproval: true }, o);

test('read: inside the folder approved; outside, dot names - the card', () => {
  const d = tmp();
  assert.deepStrictEqual(dec({ kind: 'read', path: path.join(d, 'a.txt') }, d), ONCE);
  assert.deepStrictEqual(dec({ kind: 'read', path: 'sub/b.txt' }, d), ONCE, 'relative, inside');
  assert.deepStrictEqual(dec({ kind: 'read', path: d }, d), ONCE, 'the folder itself (a listing)');
  assert.strictEqual(dec({ kind: 'read', path: path.join(path.dirname(d), 'elsewhere', 'x.txt') }, d), null, 'a read outside the folder: the card');
  assert.strictEqual(dec({ kind: 'read', path: '../x.txt' }, d), null, '.. out');
  assert.strictEqual(dec({ kind: 'read', path: path.join(os.homedir(), '.ssh', 'id_rsa') }, d), null, '~/.ssh');
  assert.strictEqual(dec({ kind: 'read', path: path.join(os.homedir(), '.claude', '.credentials.json') }, d), null, '~/.claude/.credentials.json');
  assert.strictEqual(dec({ kind: 'read', path: path.join(d, '.env') }, d), null, 'a dot name inside: the card');
  assert.strictEqual(dec({ kind: 'read' }, d), null, 'no path: the card');
  assert.strictEqual(dec({ kind: 'read', path: 'a.txt' }, ''), null, 'no folder known: the card');
  assert.strictEqual(dec({ kind: 'read', path: '/Users/me/.ssh/id_rsa' }, '/Users/me/proj', POSIX), null, 'Mac: outside');
  assert.deepStrictEqual(dec({ kind: 'read', path: '/Users/me/proj/a.txt' }, '/Users/me/proj', POSIX), ONCE, 'Mac: inside');
});

test('shell: every command readOnly and parsed - approved; anything else - the card', () => {
  const d = tmp();
  const sh = (o) => dec(shellReq(d, o), d);
  assert.deepStrictEqual(sh({}), ONCE, 'one read-only command');
  assert.strictEqual(sh({ commands: [{ identifier: 'git', readOnly: true }, { identifier: 'grep', readOnly: true }], hasParseErrors: false }), null, 'two commands, both read-only: a chain is the card (it can move where a relative path points)');
  assert.strictEqual(sh({ commands: [{ identifier: 'cat', readOnly: true }, { identifier: 'rm', readOnly: false }] }), null, 'one part not read-only: the card');
  assert.strictEqual(sh({ commands: [{ identifier: 'echo', readOnly: true }, { identifier: 'tee' }] }), null, 'readOnly missing is not read-only');
  assert.strictEqual(sh({ commands: [{ identifier: 'echo', readOnly: 'true' }] }), null, 'only the boolean true counts');
  assert.strictEqual(sh({ commands: [{ identifier: 'echo', readOnly: true }], hasParseErrors: true }), null, 'a parse error: the card');
  assert.strictEqual(sh({ commands: [] }), null, 'no commands: the card');
  assert.strictEqual(sh({ commands: undefined }), null, 'commands missing: the card');
  assert.strictEqual(sh({ commands: [null] }), null);
  assert.strictEqual(sh({ commands: [{ identifier: 'echo', readOnly: true }], readOnly: undefined }), null, "the request's own readOnly missing: the card");
  assert.strictEqual(sh({ commands: [{ identifier: 'echo', readOnly: true }], hasParseErrors: 'no' }), null, 'hasParseErrors not a boolean false: the card');
});

// Shell requests as the real Copilot CLI 1.0.129 sent them (recorded 2026-12-23, every probe rejected)
test('shell: real Copilot requests - only a read-only command whose paths stay inside is approved', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'sub'));
  const seg = (id, text, tokens, extra) => Object.assign({ identifier: id, fullCommandText: text, allowMatchIdentifier: null, staticTokens: tokens, hasUnboundExecutableContent: false, workingDirectory: d }, extra);
  const real = (text, cmds, segs, paths, extra) => Object.assign({ kind: 'shell', fullCommandText: text, shellType: 'powershell', intention: 'x',
    commands: cmds.map((id) => ({ identifier: id, readOnly: true, allowMatchIdentifier: null })), hasParseErrors: false, commandSegments: segs,
    possiblePaths: paths, readOnly: true, canOfferSessionApproval: false, possibleUrls: [], hasWriteFileRedirection: false }, extra);
  const D = (r) => dec(r, d);
  // approved
  assert.deepStrictEqual(D(real('Get-Content a.txt', ['Get-Content'], [seg('Get-Content', 'Get-Content a.txt', ['Get-Content', 'a.txt'])], ['a.txt'])), ONCE, 'read-only, path inside');
  assert.deepStrictEqual(D(real('git log -1', ['git log'], [seg('git log', 'git log -1', ['git', 'log', '-1'])], ['log'])), ONCE, 'git log');
  assert.deepStrictEqual(D(real('Get-ChildItem sub', ['Get-ChildItem'], [seg('Get-ChildItem', 'Get-ChildItem sub', ['Get-ChildItem', 'sub'])], ['sub'])), ONCE, 'a folder inside');
  assert.deepStrictEqual(D(real('Get-ChildItem .', ['Get-ChildItem'], [seg('Get-ChildItem', 'Get-ChildItem .', ['Get-ChildItem', '.'])], ['.'])), ONCE, 'the folder itself');
  assert.strictEqual(D(real('Get-Content sub/../a.txt', ['Get-Content'], [seg('Get-Content', 'x', ['Get-Content', 'sub/../a.txt'])], ['sub/../a.txt'])), null, '.. is never resolved, even when the text stays inside (a link plus .. goes elsewhere on Mac): the card');
  // the redirection hole (review 2026-12-23): Copilot marks echo readOnly, the request says hasWriteFileRedirection
  const redirOut = real('echo hi > ..\\out1.txt', ['echo'], [seg('echo', 'echo hi > ..\\out1.txt', null)], ['..\\out1.txt'], { hasWriteFileRedirection: true, readOnly: undefined, canOfferSessionApproval: true });
  assert.strictEqual(D(redirOut), null, 'redirect out of the folder: the card');
  assert.strictEqual(D(Object.assign({}, redirOut, { readOnly: true, commandSegments: [seg('echo', 'x', ['echo', 'hi'])], possiblePaths: [] })), null, 'hasWriteFileRedirection alone: the card');
  assert.strictEqual(D(Object.assign({}, redirOut, { readOnly: true, commandSegments: [seg('echo', 'x', ['echo', 'hi'])], possiblePaths: ['b.txt'] })), null, 'redirect inside: the card too (a write by a command is not judged like a write request)');
  assert.strictEqual(D(Object.assign({}, redirOut, { hasWriteFileRedirection: 'yes', readOnly: true, commandSegments: [seg('echo', 'x', ['echo', 'hi'])], possiblePaths: [] })), null, 'hasWriteFileRedirection not false: the card');
  const ok = () => real('Get-Content a.txt', ['Get-Content'], [seg('Get-Content', 'Get-Content a.txt', ['Get-Content', 'a.txt'])], ['a.txt']);
  assert.strictEqual(D(Object.assign(ok(), { possibleUrls: ['https://example.com'] })), null, 'possibleUrls not empty: the card');
  assert.strictEqual(D(Object.assign(ok(), { possibleUrls: 'https://example.com' })), null, 'possibleUrls not an array: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [seg('x', 'x', ['x'], { hasUnboundExecutableContent: true })] })), null, 'hasUnboundExecutableContent: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [seg('echo', 'echo $(Get-Date)', null)] })), null, 'staticTokens null (Copilot could not read the words): the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [seg('x', 'x', ['x'], { workingDirectory: path.dirname(d) })] })), null, 'a segment working outside the folder: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: 'x' })), null, 'commandSegments not an array: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['..\\x'] })), null, 'cat ..\\x: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['..', 'x.txt'] })), null, 'cd ..; Get-Content x.txt: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: [path.join(os.homedir(), 'Documents', 'notes.txt'), '$env:USERPROFILE\\Documents\\notes.txt'] })), null, 'a variable path: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['$env:USERPROFILE\\Documents\\notes.txt'] })), null, 'a variable path alone (it would resolve inside as a name): the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['%USERPROFILE%\\x'] })), null, '%VAR%: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['./~\\notes.txt'] })), null, '~: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['~/notes.txt'] })), null, '~/: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: [path.join(path.parse(d).root, 'Windows', 'win.ini')] })), null, 'an absolute path outside: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: ['.git\\config'] })), null, 'a dot name inside: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: [42] })), null, 'a path that is not a string: the card');
  assert.strictEqual(D(Object.assign(ok(), { possiblePaths: 'a.txt' })), null, 'possiblePaths not an array: the card');
  const bare = { kind: 'shell', readOnly: true, hasParseErrors: false, commands: [{ identifier: 'echo', readOnly: true }] };
  assert.strictEqual(D(bare), null, 'the risk fields absent (no paths, segments, urls, redirection said): the card');
  for (const k of ['possiblePaths', 'commandSegments', 'possibleUrls', 'hasWriteFileRedirection', 'readOnly', 'hasParseErrors', 'commands']) {
    const r = ok(); delete r[k];
    assert.strictEqual(D(r), null, k + ' missing: the card');
  }
  assert.strictEqual(D(Object.assign(ok(), { somethingNew: false })), null, 'a field the board does not know: the card');
  assert.strictEqual(D(Object.assign(ok(), { commands: [{ identifier: 'x', readOnly: true, risky: true }] })), null, 'an unknown field in a command: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [Object.assign(seg('x', 'x', ['x']), { risky: 1 })] })), null, 'an unknown field in a segment: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [Object.assign(seg('x', 'x', ['x']), { hasUnboundExecutableContent: undefined })] })), null, 'hasUnboundExecutableContent missing: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [Object.assign(seg('x', 'x', ['x']), { workingDirectory: undefined })] })), null, 'workingDirectory missing: the card');
  assert.strictEqual(D(Object.assign(ok(), { commandSegments: [] })), null, 'no segments: the card');
  for (const p of ['CON', 'CON .txt', 'nul.txt', 'a.txt:s', '\\\\10.255.255.1\\share\\x', 'l/../away.txt', 'a*'])
    assert.strictEqual(D(Object.assign(ok(), { possiblePaths: [p] })), null, 'a path that is not plain: the card - ' + p);
  // the command itself, not only readOnly/possiblePaths (review 2026-12-24)
  assert.strictEqual(D(real('rg --pre=./evil.sh x', ['rg'], [seg('rg', 'rg --pre=./evil.sh x', ['rg', '--pre=./evil.sh', 'x'])], [])), null, 'rg --pre runs a program: the card');
  assert.strictEqual(D(real('git -C /tmp log', ['git'], [seg('git', 'git -C /tmp log', ['git', '-C', '/tmp', 'log'])], [])), null, 'git -C elsewhere: the card');
  assert.strictEqual(D(real('cat $HOME/.ssh/id_rsa', ['cat'], [seg('cat', 'cat $HOME/.ssh/id_rsa', ['cat', '$HOME/.ssh/id_rsa'])], [])), null, 'a variable path possiblePaths missed: the card');
  assert.strictEqual(D(real('cat .ssh/id_rsa', ['cat'], [seg('cat', 'cat .ssh/id_rsa', ['cat', '.ssh/id_rsa'])], [])), null, 'a sensitive name in the command: the card');
  assert.strictEqual(D(real('whatever --read-only', ['whatever'], [seg('whatever', 'whatever --read-only', ['whatever', '--read-only'])], [])), null, 'a command the board does not know reads: the card');
  assert.strictEqual(D(real('./cat a.txt', ['cat'], [seg('cat', './cat a.txt', ['./cat', 'a.txt'])], ['a.txt'])), null, 'a program in the folder named cat: the card');
});

test('shell: a relative path is judged from where the command runs (review 2026-12-23)', (t) => {
  const d = tmp(), out = tmp('session-board-autoapprove-out-');
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(out, 'away.txt'), 'x');
  let made = false;
  try { fs.symlinkSync(out, path.join(d, 'sub', 'link'), 'junction'); made = true; } catch (e) {}
  if (!made) return t.skip('this machine cannot make a directory link');
  const seg = (wd, toks) => ({ identifier: 'Get-Content', fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: wd });
  // no platform passed, as the board calls it
  const D = (r) => Copilot.accessDecision('', r, { cwd: d });
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg(path.join(d, 'sub'), ['Get-Content', 'link\\away.txt'])], possiblePaths: ['link\\away.txt'] })), null,
    'run in sub, link\\away.txt goes through sub\\link out of the folder: the card');
  assert.strictEqual(D(shellReq(d, { commands: [{ identifier: 'Set-Location', readOnly: true }, { identifier: 'Get-Content', readOnly: true }],
    commandSegments: [seg(d, ['Set-Location', 'sub']), seg(d, ['Get-Content', 'link\\away.txt'])], possiblePaths: ['sub', 'link\\away.txt'] })), null,
    'Set-Location sub; Get-Content link\\away.txt: the card');
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg(d, ['Get-Content', 'sub\\link\\away.txt'])], possiblePaths: ['sub\\link\\away.txt'] })), null, 'named from the folder: the card');
  fs.writeFileSync(path.join(d, 'sub', 'in.txt'), 'x');
  assert.deepStrictEqual(D(shellReq(d, { fullCommandText: 'Get-Content in.txt', commands: [{ identifier: 'Get-Content', readOnly: true, allowMatchIdentifier: null }], commandSegments: [seg(path.join(d, 'sub'), ['Get-Content', 'in.txt'])], possiblePaths: ['in.txt'] })), ONCE, 'run in sub, a file in sub: approved');
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg(path.join(d, 'sub', 'link'), ['Get-Content', 'away.txt'])], possiblePaths: ['away.txt'] })), null, 'running inside the link: the card');
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg(path.join(d, 'sub'), ['x']), seg(path.join(d, 'sub'), ['y'])] })), null, 'two segments: the card');
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg('sub', ['Get-Content', 'link\\away.txt'])], possiblePaths: ['link\\away.txt'] })), null, 'a relative working directory: the card (not judged from the folder in its stead)');
  assert.strictEqual(D(shellReq(d, { commandSegments: [seg('sub', ['Get-Content', 'in.txt'])], possiblePaths: ['in.txt'] })), null, 'a relative working directory, even for a file inside: the card');
});

test('write: inside the folder approved; .., outside, another drive, .git, odd names - the card', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'sub'));
  const w = (fileName, extra) => dec(writeReq(fileName, extra), d);
  assert.deepStrictEqual(w(path.join(d, 'new.txt')), ONCE, 'absolute, inside');
  assert.deepStrictEqual(w(path.join(d, 'sub', 'deep', 'more', 'n.txt')), ONCE, 'folders not made yet, inside');
  assert.deepStrictEqual(w('rel.txt'), ONCE, 'relative: taken from the folder');
  assert.strictEqual(w('sub/../ok.txt'), null, '.. is never resolved: the card');
  assert.strictEqual(w('../outside.txt'), null, '.. out of the folder');
  assert.strictEqual(w(path.join(d, '..', 'outside.txt')), null, 'absolute with .. out of the folder');
  assert.strictEqual(w(path.join(path.dirname(d), path.basename(d) + '-twin', 'x.txt')), null, 'a sibling whose name starts the same is not inside');
  assert.strictEqual(w(path.join(path.parse(d).root, 'outside.txt')), null, 'the drive root');
  assert.strictEqual(w(d), null, 'the folder itself is not a file');
  assert.strictEqual(w(path.join(d, '.git', 'hooks', 'pre-commit')), null, '.git: a hook written there runs later');
  for (const p of ['.claude/settings.json', '.vscode/tasks.json', '.github/workflows/x.yml', '.husky/pre-commit', '.env', '.npmrc', 'sub/.git/hooks/x', '.GIT/hooks/x', 'sub/../.claude/x', '.a/b.txt']) {
    assert.strictEqual(w(p), null, 'a dot name: the card - ' + p);
  }
  assert.deepStrictEqual(w('sub/./ok.txt'), ONCE, "'.' is not a name");
  assert.deepStrictEqual(w('sub/a.b.txt'), ONCE, 'a dot later in a name is fine');
  assert.strictEqual(w(undefined), null, 'no target: the card');
  assert.strictEqual(w(''), null);
  assert.strictEqual(w('a\0b'), null);
  assert.strictEqual(dec({ kind: 'write', path: path.join(d, 'p.txt') }, d), null, 'path instead of fileName (not what Copilot sends): the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { path: path.join(d, 'in.txt') }), null, 'a field a write does not carry: the card');
  // a patch: every file it names (the real CLI sends fileEdits with before/after paths)
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{ before: null, after: { path: path.join(d, 'in.txt'), content: 'x' } }, { before: null, after: { path: path.join(d, '..', 'out.txt'), content: 'x' } }] }), null, 'a second file outside: the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{ before: { path: path.join(d, '..', 'out.txt'), content: 'x' }, after: { path: path.join(d, 'in.txt'), content: 'x' } }] }), null, 'moved in from outside: the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{ before: { path: path.join(d, 'in.txt'), content: 'x' }, after: { path: path.join(d, '.git', 'hooks', 'x'), content: 'x' } }] }), null, 'moved into .git: the card');
  assert.deepStrictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{ before: { path: path.join(d, 'in.txt'), content: 'a' }, after: { path: path.join(d, 'in.txt'), content: 'b' } }, { before: null, after: { path: path.join(d, 'sub', 'two.txt'), content: 'c' } }] }), ONCE, 'two files, both inside');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: undefined }), null, 'fileEdits missing: the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [] }), null, 'fileEdits empty: the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{}] }), null, 'an edit naming no file: the card');
  assert.strictEqual(w(path.join(d, 'in.txt'), { fileEdits: [{ after: { path: path.join(d, 'in.txt'), mode: 'x' } }] }), null, 'an unknown field in an edit: the card');
  for (const p of ['CON', 'sub/nul.txt', 'COM1.log', 'lpt9', 'a.txt:stream', 'a.txt::$DATA', 'CONIN$', 'x*.txt', 'a"b'])
    assert.strictEqual(w(p), null, 'a Windows device, stream or special character: the card - ' + p);
  assert.strictEqual(dec({ kind: 'write', fileName: path.join(d, 'x.txt') }, ''), null, 'no folder known: the card');
  assert.strictEqual(dec({ kind: 'write', fileName: 'x.txt' }, 'relative/folder'), null, 'a folder that is not absolute: the card');
  if (process.platform === 'win32') {
    assert.deepStrictEqual(w(path.join(d.toUpperCase(), 'CASE.txt')), ONCE, 'Windows: case does not matter');
    assert.deepStrictEqual(w(d.replace(/\\/g, '/') + '/slash.txt'), ONCE, 'Windows: forward slashes');
    assert.strictEqual(w((d[0] === 'Z' ? 'Y' : 'Z') + ':\\x.txt'), null, 'another drive');
    assert.strictEqual(w('\\\\?\\' + path.join(d, 'dev.txt')), null, 'a \\\\?\\ path: the card');
    assert.strictEqual(w('\\\\.\\' + path.join(d, 'dev.txt')), null, 'a \\\\.\\ path: the card');
    assert.strictEqual(w('sub\\.. \\..\\x.txt'), null, "a name Windows trims ('.. ' is '..'): the card");
    assert.strictEqual(w('\\\\server\\share\\x.txt'), null, 'a UNC path is outside');
  }
});

test('write: case on another platform (Mac and Linux compare with case), and Windows paths judged on any machine', () => {
  assert.deepStrictEqual(dec(writeReq('/Users/me/proj/a.txt'), '/Users/me/proj', POSIX), ONCE);
  assert.strictEqual(dec(writeReq('/Users/me/PROJ/a.txt'), '/Users/me/proj', POSIX), null, 'Mac: another case is not taken as the same folder (stricter: a card)');
  assert.strictEqual(dec(writeReq('../x'), '/Users/me/proj', POSIX), null);
  assert.strictEqual(dec(writeReq('/Users/me/proj/.git/config'), '/Users/me/proj', POSIX), null);
  for (const p of ['.GIT/hooks/x', '.Git/config', '.claude/settings.json', '.VSCODE/tasks.json', 'sub/.Github/x']) {
    assert.strictEqual(dec(writeReq(p), '/Users/me/proj', POSIX), null, 'Mac (a volume without case): ' + p);
    assert.strictEqual(dec(writeReq(p), 'C:\\proj', 'win32'), null, 'Windows rule: ' + p);
  }
  assert.deepStrictEqual(dec(writeReq('/Users/me/.hidden/proj/a.txt'), '/Users/me/.hidden/proj', POSIX), ONCE, 'a dot above the folder is not judged: only the names below it');
  // a link followed by .. (review 2026-12-23): Mac and Linux follow the link first, then .. - the text is never resolved
  assert.strictEqual(dec({ kind: 'read', path: 'l/../away.txt' }, '/home/u/proj', POSIX), null, 'Mac: link/.. is the card');
  assert.strictEqual(dec(shellReq('/home/u/proj', { possiblePaths: ['l/../away.txt'] }), '/home/u/proj', POSIX), null, 'Linux: cat l/../away.txt is the card');
  assert.strictEqual(dec({ kind: 'read', path: '/home/u/projx/a' }, '/home/u/proj', POSIX), null, 'a sibling folder with a longer name');
  for (const p of ['link\\away.txt', 'sub\\b.txt', '\\\\host\\share\\x', '/home/u/proj/a\\b'])
    assert.strictEqual(dec({ kind: 'read', path: p }, '/home/u/proj', POSIX), null, 'Mac and Linux: a backslash (PowerShell there takes it as a separator) is the card - ' + p);
  assert.strictEqual(dec({ kind: 'read', path: '\\\\host\\share\\x' }, 'C:\\proj', 'win32'), null, 'Windows rule: UNC');
  if (process.platform !== 'win32') {
    assert.deepStrictEqual(dec(writeReq('C:\\Proj\\A.txt'), 'c:\\proj', 'win32'), ONCE, 'Windows rule, judged elsewhere');
  }
});

test('write: a link inside the folder that points out of it is out', (t) => {
  // the folder by its real path: on a Mac the temp folder is under /var, itself a link to /private/var
  const d = fs.realpathSync.native(tmp()), out = tmp('session-board-autoapprove-out-');
  let made = false;
  try { fs.symlinkSync(out, path.join(d, 'link'), 'junction'); made = true; } catch (e) {}
  if (!made) return t.skip('this machine cannot make a directory link');
  assert.strictEqual(dec(writeReq(path.join(d, 'link', 'x.txt')), d), null, 'through the link: outside');
  assert.strictEqual(dec(writeReq('link/new/x.txt'), d), null, 'relative, through the link, folders not made yet');
  // the folder itself reached through a link: what it really is, is compared
  const via = tmp('session-board-autoapprove-via-');
  fs.rmSync(via, { recursive: true, force: true });
  fs.symlinkSync(d, via, 'junction');
  assert.deepStrictEqual(dec(writeReq(path.join(d, 'y.txt')), via), ONCE, 'a folder opened by its link, a file named by its real path');
  // a link whose target is gone (made, then its target removed): pointing out, nothing to follow - the card
  const gone = tmp('session-board-autoapprove-gone-');
  fs.symlinkSync(gone, path.join(d, 'gonelink'), 'junction'); fs.rmSync(gone, { recursive: true, force: true });
  assert.strictEqual(dec(writeReq(path.join(d, 'gonelink', 'x.txt')), d), null, 'a dangling directory link: the card');
  let file = false;
  try { fs.symlinkSync(path.join(out, 'gone.txt'), path.join(d, 'dangling.txt'), 'file'); file = true; } catch (e) {}
  if (file) assert.strictEqual(dec(writeReq(path.join(d, 'dangling.txt')), d), null, 'a dangling link pointing out: the card');
  else t.diagnostic('file symlink not permitted here: dangling-link case not run');
});

test('other kinds: the card; read-only and full unchanged', () => {
  const d = tmp();
  for (const kind of ['url', 'mcp', 'memory', 'custom-tool', 'hook', 'something-new', undefined]) {
    assert.strictEqual(dec({ kind, url: 'https://example.com', path: path.join(d, 'a') }, d), null, kind + ': the card');
  }
  assert.strictEqual(Copilot.accessDecision('', null, { cwd: d }), null);
  assert.strictEqual(Copilot.accessDecision('', { kind: 'read', path: 'a.txt' }), null, 'no options at all: no folder to judge a read by - the card');
  assert.strictEqual(Copilot.accessDecision('', { kind: 'write', fileName: 'x' }), null, 'no folder given: the card');
  // read-only: reads only, everything else rejected - the board's guarantee, not loosened by option C
  assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind: 'read' }, { cwd: d }), { kind: 'approve-once' });
  assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind: 'shell', commands: [{ readOnly: true }] }, { cwd: d }), { kind: 'reject' }, 'read-only rejects even a read-only shell');
  assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind: 'write', fileName: path.join(d, 'a') }, { cwd: d }), { kind: 'reject' }, 'and a write inside');
  assert.deepStrictEqual(Copilot.accessDecision('read-only', { kind: 'url' }, { cwd: d }), { kind: 'reject' });
  for (const kind of ['url', 'write', 'shell', 'mcp']) assert.deepStrictEqual(Copilot.accessDecision('full', { kind, fileName: 'C:\\x' }, { cwd: d }), { kind: 'approve-once' }, 'full approves ' + kind);
});

// A whole turn through Channels with the fake Copilot server: what the board
// sent back, which steps became cards, what the log and the page events say.
const { fakeCopilotRpc, lines, noSync } = require('./_fake');
const { Channels } = require('../lib/chat');
const turnScript = (cwd) => (p) => {
  lines(p, [
    { type: 'session.start', data: { sessionId: 'cp-auto', selectedModel: 'auto-model' } },
    { type: 'tool.execution_start', data: { toolCallId: 'r1', toolName: 'view', arguments: { path: path.join(cwd, 'a.txt') } } },
    { type: 'permission.requested', data: { requestId: 'p-read', permissionRequest: { kind: 'read', toolCallId: 'r1', path: path.join(cwd, 'a.txt') } } },
    { type: 'tool.execution_complete', data: { toolCallId: 'r1', success: true, result: { content: 'hello' } } },
    { type: 'tool.execution_start', data: { toolCallId: 's1', toolName: 'powershell', arguments: { command: 'echo hello' } } },
    { type: 'permission.requested', data: { requestId: 'p-echo', permissionRequest: shellReq(cwd, { toolCallId: 's1', fullCommandText: 'echo hello' }) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's1', success: true, result: { content: 'hello' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'w1', toolName: 'create', arguments: { path: path.join(cwd, 'new.txt') } } },
    { type: 'permission.requested', data: { requestId: 'p-in', permissionRequest: writeReq(path.join(cwd, 'new.txt'), { toolCallId: 'w1' }) } },
    { type: 'tool.execution_complete', data: { toolCallId: 'w1', success: true, result: { content: 'created' } } },
    { type: 'tool.execution_start', data: { toolCallId: 'w2', toolName: 'create', arguments: { path: path.join(cwd, '..', 'outside.txt') } } },
    { type: 'permission.requested', data: { requestId: 'p-out', permissionRequest: writeReq(path.join(cwd, '..', 'outside.txt'), { toolCallId: 'w2', diff: '+no' }) } },
    { type: 'tool.execution_complete', data: { toolCallId: 'w2', success: false, error: { message: 'denied', code: 'denied' } } },
    { type: 'assistant.message', data: { content: '做完了' } },
    { type: 'result', sessionId: 'cp-auto', exitCode: 0, usage: {} },
  ]);
  p.emit('exit', 0);
};

test('a turn: read, read-only command, write inside approved by the board; a write outside is the card', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const work = path.join(d, 'work'); fs.mkdirSync(work);
  const fake = fakeCopilotRpc(turnScript(work));
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  try {
    const c = ch.create(work, undefined, { provider: 'copilot' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
    ch.send(c.sessionId, '讀檔、echo、寫檔');
    for (let i = 0; i < 100 && !seen.some((e) => e.type === 'permission'); i++) await new Promise((r) => setTimeout(r, 10));
    const decided = () => fake.calls[0].sent.filter((m) => m.method === 'session.permissions.handlePendingPermissionRequest');
    assert.deepStrictEqual(decided().map((m) => [m.params.requestId, m.params.result]),
      [['p-read', { kind: 'approve-once' }], ['p-echo', { kind: 'approve-once' }], ['p-in', { kind: 'approve-once' }]],
      'the three safe ones went back approved once - the wire carries only Copilot\'s own kind');
    const cards = seen.filter((e) => e.type === 'permission');
    assert.strictEqual(cards.length, 1, 'one card: the write outside');
    assert.match(cards[0].where + ' ' + cards[0].text, /outside\.txt|\+no/);
    assert.strictEqual(ch.status(c), 'waiting');
    assert.deepStrictEqual(seen.filter((e) => e.type === 'toolok').map((e) => e.useId), ['r1', 's1', 'w1'], 'each approved step told to the page');
    // the fake's own pump ticks queued by the earlier decisions drain first (tests/_fake.js: a decision schedules a
    // pump); answered inside them, the fake ran the turn to its end before the write's flush - a fake-only race
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(await ch.answer(c.sessionId, cards[0].requestId, false), { ok: true });
    for (let i = 0; i < 100 && ch.status(c) !== 'idle'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(decided().map((m) => m.params.result.kind), ['approve-once', 'approve-once', 'approve-once', 'reject']);
    const steps = c.log.filter((x) => x.role === 'tool').map((x) => [x.useId, !!x.boardOk]);
    assert.deepStrictEqual(steps, [['r1', true], ['s1', true], ['w1', true], ['w2', false]], 'the log says which the board approved');
  } finally { ch.shutdown(); }
});

test('the integration conversation (read-only) is not loosened: a read-only command is rejected, no toolok', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const work = path.join(d, 'work'); fs.mkdirSync(work);
  const fake = fakeCopilotRpc((p) => { lines(p, [
    { type: 'session.start', data: { sessionId: 'cp-ro' } },
    { type: 'permission.requested', data: { requestId: 'p-echo', permissionRequest: { kind: 'shell', toolCallId: 's1', commands: [{ identifier: 'echo', readOnly: true }], hasParseErrors: false, readOnly: true } } },
    { type: 'permission.requested', data: { requestId: 'p-in', permissionRequest: { kind: 'write', toolCallId: 'w1', fileName: path.join(work, 'n.txt') } } },
    { type: 'assistant.message', data: { content: 'ok' } }, { type: 'result', sessionId: 'cp-ro', exitCode: 0, usage: {} }]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  try {
    const c = ch.create(work, undefined, { provider: 'copilot' }); c.boardInternal = true;
    const seen = []; ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
    assert.strictEqual(ch.accessFor(c), 'read-only');
    ch.send(c.sessionId, 'x', undefined, '', '', { internal: true });   // internal: as the board's ask() sends it
    for (let i = 0; i < 200 && !(c.log || []).some((x) => x.text === 'ok'); i++) await new Promise((r) => setTimeout(r, 10));
    const decided = fake.calls[0].sent.filter((m) => m.method === 'session.permissions.handlePendingPermissionRequest').map((m) => m.params.result.kind);
    assert.deepStrictEqual(decided, ['reject', 'reject']);
    assert.ok(!seen.some((e) => e.type === 'toolok' || e.type === 'permission'));
  } finally { ch.shutdown(); }
});

// The page: the approved steps say 看板自動核可 on their line, live and after a
// reload; the header says what the board approves. Real board, fake Copilot.
const pw = (() => { try { return require('playwright'); } catch (e) {} try { const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); return require(path.join(root, 'playwright')); } catch (e) { return null; } })();
test('the page: 看板自動核可 on the approved steps (live and reloaded), the header says the rule', async (t) => {
  const SB = path.join(__dirname, '..');
  const HOME = tmp('session-board-autoapprove-home-');
  const REAL = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  const CLAUDE = path.join(HOME, '.claude');
  for (const x of ['session-board', 'sessions', 'projects/work']) fs.mkdirSync(path.join(CLAUDE, x), { recursive: true });
  const work = path.join(HOME, 'work'); fs.mkdirSync(work);
  const CP = '31313131-3434-5656-7878-909090909090';
  fs.writeFileSync(path.join(CLAUDE, 'session-board', 'channels.json'), JSON.stringify([{ sessionId: CP, cwd: work, title: 'copilot auto', provider: 'copilot', copilotSessionId: 'cp-auto', compactCount: 0, msgCount: 0, createdAt: Date.now() - 60000, log: [{ id: 'u0', role: 'user', text: '先前', ts: Date.now() - 50000 }] }]));
  process.env.USERPROFILE = HOME; process.env.HOME = HOME;
  const { createServer } = require(SB + '/server');
  const fake = fakeCopilotRpc(turnScript(work), 7171);
  const channels = new Channels(path.join(CLAUDE, 'session-board', 'channels.json'), { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: HOME });
  const TOKEN = 'ab'.repeat(24);
  const out = {
    spawn: () => { throw new Error('no claude in this test'); }, focusWindow: async () => ({ state: 'hit' }), closeWindow: async () => ({}), pickFolder: async () => HOME, openTerminal: () => {}, powershell: async () => ({ line: '{}' }), procTable: async () => [],
    openUrl: () => {}, kill: () => {}, exit: () => {}, gitRun: (c, a, o, cb) => cb(new Error('no'), '', ''),
    autostart: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, startupDir: () => HOME, NAME: 'x.vbs' },
    Keepalive: { isOn: () => false, set: () => ({ ok: true }), refresh: () => {}, EVERY_MIN: 5 },
    Notify: { register: () => ({ ok: true }), unregister: () => ({ ok: true }), isRegistered: () => false, ownChainPresent: () => false },
    shell: async () => ({ ok: true, code: 0, stdout: '', stderr: '', shell: 'bash', ms: 1 }),
  };
  const port = await require('./_tmp').freePort();
  const server = createServer(TOKEN, port, { channels, noTimers: true, noSchedules: true, out, remoteInfo: async () => ({ ok: false, why: 'test' }), goal2: new (require(SB + '/lib/goal2').Goal2)({ root: null }), pluginsInstalled: () => ({}) });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = async (p, body) => { const r = await fetch('http://127.0.0.1:' + port + p + (p.includes('?') ? '&' : '?') + 't=' + TOKEN, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-board-token': TOKEN }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; };
  try {
    let b;
    if (pw) for (const o of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) { try { b = await inTmpDir('sb-pw-', () => pw.chromium.launch(Object.assign({ headless: true, env: Object.assign({}, process.env, REAL) }, o))); break; } catch (e) {} }
    if (!b) return t.skip('no playwright / Chromium here');
    try {
      const ctx = await b.newContext({ viewport: { width: 1300, height: 900 }, serviceWorkers: 'block' });
      await ctx.addInitScript(() => { try { localStorage.setItem('sb.tour', '1'); } catch (e) {} });
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
      const open = async () => {
        await p.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#homeAsk', { timeout: 20000 });
        await p.evaluate((s) => openChat(s), CP);
        await p.waitForFunction(() => document.querySelectorAll('.msg.user').length >= 1, null, { timeout: 10000 });
        await p.waitForTimeout(600);
      };
      const rows = () => p.evaluate(() => [...document.querySelectorAll('#col .tl')].map((l) => ({ text: (l.querySelector(':scope > summary') || l).textContent.trim(),
        ok: (l.querySelector('.ta') || {}).textContent || '', color: l.querySelector('.ta') ? getComputedStyle(l.querySelector('.ta')).color : '' })));
      await open();
      const header = await p.evaluate(() => document.body.innerText.split('\n').filter((x) => /看板自動核可/.test(x)));
      const [ss] = await call('/api/send', { sessionId: CP, text: '讀檔、echo、寫檔' });
      assert.strictEqual(ss, 200);
      await p.waitForSelector('.card.perm', { timeout: 10000 });
      const cardText = await p.evaluate(() => document.querySelector('.card.perm').innerText);
      const midway = await rows();
      const c = channels.get(CP); const req = [...c.pending.keys()][0];
      await channels.answer(CP, req, false);
      for (let i = 0; i < 200 && !(c.log || []).some((x) => x.text === '做完了'); i++) await new Promise((r) => setTimeout(r, 20));
      await p.waitForTimeout(300);
      const live = await rows();
      const pick = (rs) => rs.map((r) => [/a\.txt/.test(r.text) ? 'read' : /echo/.test(r.text) ? 'echo' : /new\.txt/.test(r.text) ? 'in' : /outside/.test(r.text) ? 'out' : r.text, r.ok]);
      const want = [['read', '看板自動核可'], ['echo', '看板自動核可'], ['in', '看板自動核可'], ['out', '']];
      assert.deepStrictEqual(pick(live), want, 'live: ' + JSON.stringify(live));
      const dim = await p.evaluate(() => { const x = document.createElement('span'); x.style.color = 'var(--dim)'; document.body.append(x); const v = getComputedStyle(x).color; x.remove(); return v; });
      assert.strictEqual(live[0].color, dim, 'the word in the line\'s grey (--dim), no new color');
      const [, ms] = await call('/api/messages?sid=' + CP);
      assert.deepStrictEqual(ms.items.filter((x) => x.role === 'tool').map((x) => !!x.boardOk), [true, true, true, false], 'the route carries boardOk');
      await open();
      const again = await rows();
      assert.deepStrictEqual(pick(again), want, 'reloaded: ' + JSON.stringify(again));
      const header2 = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(e.tagName) && /由看板自動核可/.test(e.textContent)).map((e) => e.textContent.trim() + ' | title=' + (e.title || (e.parentElement && e.parentElement.title) || '')));
      assert.ok(header2.some((x) => /Copilot 在專案資料夾內讀檔、跑唯讀指令、寫檔由看板自動核可，其他動作會在這裡跳授權卡/.test(x)), 'the header line: ' + JSON.stringify(header2));
      t.diagnostic('header (rendered): ' + JSON.stringify(header2));
      t.diagnostic('card (rendered): ' + JSON.stringify(cardText.slice(0, 200)));
      t.diagnostic('rows midway: ' + JSON.stringify(midway));
      t.diagnostic('rows live: ' + JSON.stringify(live) + ' | reloaded: ' + JSON.stringify(again) + ' | first-open header lines: ' + JSON.stringify(header));
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    } finally { await b.close(); }
  } finally {
    process.env.USERPROFILE = REAL.USERPROFILE; process.env.HOME = REAL.HOME;
    channels.shutdown();
    await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); });
  }
});

// The turn's shell moved (review 2026-12-23, the real CLI recorded): Copilot keeps one shell per turn, and after a
// card-approved Set-Location sub the next request still names the folder as its workingDirectory. From the
// first shell step the board did not approve itself, relative paths are the card for the rest of the turn.
test('a turn: after a shell step the board did not approve, a relative path is the card', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const work = path.join(d, 'work'); fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  const seg = (toks) => ({ identifier: toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: work });
  const sh = (id, toks, paths, o) => shellReq(work, Object.assign({ toolCallId: id, fullCommandText: toks.join(' '), commands: [{ identifier: toks[0], readOnly: true, allowMatchIdentifier: null }], commandSegments: [seg(toks)], possiblePaths: paths }, o));
  const fake = fakeCopilotRpc((p) => { lines(p, [
    { type: 'session.start', data: { sessionId: 'cp-moved' } },
    { type: 'tool.execution_start', data: { toolCallId: 's0', toolName: 'powershell', arguments: { command: 'Get-Content a.txt' } } },
    { type: 'permission.requested', data: { requestId: 'p0', permissionRequest: sh('s0', ['Get-Content', 'a.txt'], ['a.txt']) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's0', success: true, result: { content: 'a' } } },
    // no execution_start for s1: with parallel calls a step can be asked (and wait on its card) before it starts
    { type: 'permission.requested', data: { requestId: 'p1', permissionRequest: sh('s1', ['Set-Location', 'sub'], ['sub'], { readOnly: undefined, commands: [{ identifier: 'Set-Location', readOnly: false, allowMatchIdentifier: null }] }) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's1', success: true, result: { content: '' } } },
    { type: 'tool.execution_start', data: { toolCallId: 's2', toolName: 'powershell', arguments: { command: 'Get-Content link\\away.txt' } } },
    { type: 'permission.requested', data: { requestId: 'p2', permissionRequest: sh('s2', ['Get-Content', 'link\\away.txt'], ['link\\away.txt']) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's2', success: false, error: { message: 'denied', code: 'denied' } } },
    { type: 'tool.execution_start', data: { toolCallId: 's3', toolName: 'powershell', arguments: { command: 'Get-Date' } } },
    { type: 'permission.requested', data: { requestId: 'p3', permissionRequest: sh('s3', ['Get-Date'], []) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's3', success: true, result: { content: 'now' } } },
    { type: 'assistant.message', data: { content: '好' } },
    { type: 'result', sessionId: 'cp-moved', exitCode: 0, usage: {} },
  ]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  try {
    const c = ch.create(work, undefined, { provider: 'copilot' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
    ch.send(c.sessionId, '讀、換資料夾、再讀');
    const cards = () => seen.filter((e) => e.type === 'permission');
    const waitCards = async (n) => { for (let i = 0; i < 200 && cards().length < n; i++) await new Promise((r) => setTimeout(r, 10)); };
    await waitCards(1);
    assert.strictEqual(cards().length, 1, 'Set-Location is the card');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(await ch.answer(c.sessionId, cards()[0].requestId, true), { ok: true }, 'the user approves Set-Location');
    await waitCards(2);
    assert.strictEqual(cards().length, 2, 'after the shell moved, Get-Content link\\away.txt (a relative path) is the card, not approved by the board');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(await ch.answer(c.sessionId, cards()[1].requestId, false), { ok: true });
    for (let i = 0; i < 200 && ch.status(c) !== 'idle'; i++) await new Promise((r) => setTimeout(r, 10));
    const decided = fake.calls[0].sent.filter((m) => m.method === 'session.permissions.handlePendingPermissionRequest').map((m) => [m.params.requestId, m.params.result.kind]);
    assert.deepStrictEqual(decided.map((x) => x[0]), ['p0', 'p1', 'p2', 'p3']);
    assert.deepStrictEqual(seen.filter((e) => e.type === 'toolok').map((e) => e.useId), ['s0', 's3'], 'the board approved the first read and the command with no path; not the read after the move');
  } finally { ch.shutdown(); }
});

// Review 2026-12-23 round 4: Copilot's readOnly means "changes no file", not "the shell stays put". A step
// the board approved counts as leaving the shell where it was only when its command is known not to move it.
test('keepsShellPlace: only commands known not to move the shell', () => {
  const req = (id) => ({ kind: 'shell', commands: [{ identifier: id, readOnly: true }], commandSegments: [{ identifier: id }] });
  for (const id of ['Get-Content', 'git', 'Get-ChildItem', 'rg.exe', 'cat']) assert.strictEqual(Copilot.keepsShellPlace(req(id)), true, id);
  for (const id of ['Set-Location', 'cd', 'sl', 'Push-Location', 'pushd', 'Pop-Location', 'chdir', 'myfunc', '', undefined]) assert.strictEqual(Copilot.keepsShellPlace(req(id)), false, String(id));
  assert.strictEqual(Copilot.keepsShellPlace({ kind: 'shell', commands: [{ identifier: 'cat' }], commandSegments: [{ identifier: 'cd' }] }), false, 'the two names disagree');
  assert.strictEqual(Copilot.keepsShellPlace({ kind: 'read', path: 'a' }), false);
  assert.strictEqual(Copilot.keepsShellPlace(null), false);
});

test('a turn: a shell step that may move the shell is the card, and later relative paths are the card too', async () => {
  const d = tmp(), file = path.join(d, 'channels.json');
  const work = path.join(d, 'work'); fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  const seg = (toks) => ({ identifier: toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: work });
  const sh = (id, toks, paths) => shellReq(work, { toolCallId: id, fullCommandText: toks.join(' '), commands: [{ identifier: toks[0], readOnly: true, allowMatchIdentifier: null }], commandSegments: [seg(toks)], possiblePaths: paths });
  const fake = fakeCopilotRpc((p) => { lines(p, [
    { type: 'session.start', data: { sessionId: 'cp-ro-cd' } },
    { type: 'tool.execution_start', data: { toolCallId: 's1', toolName: 'powershell', arguments: { command: 'Set-Location sub' } } },
    { type: 'permission.requested', data: { requestId: 'p1', permissionRequest: sh('s1', ['Set-Location', 'sub'], ['sub']) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's1', success: true, result: { content: '' } } },
    { type: 'tool.execution_start', data: { toolCallId: 's2', toolName: 'powershell', arguments: { command: 'Get-Content link\\away.txt' } } },
    { type: 'permission.requested', data: { requestId: 'p2', permissionRequest: sh('s2', ['Get-Content', 'link\\away.txt'], ['link\\away.txt']) } },
    { type: 'tool.execution_complete', data: { toolCallId: 's2', success: false, error: { message: 'denied', code: 'denied' } } },
    { type: 'assistant.message', data: { content: '好' } },
    { type: 'result', sessionId: 'cp-ro-cd', exitCode: 0, usage: {} },
  ]); p.emit('exit', 0); });
  const ch = new Channels(file, { spawn: fake.spawn, copilotBin: () => '/fake/copilot', copilotSync: noSync, homeDir: d });
  try {
    const c = ch.create(work, undefined, { provider: 'copilot' });
    const seen = [];
    ch.subscribe(c.sessionId, { write: (s) => seen.push(JSON.parse(s.slice(6))), on: () => {} });
    ch.send(c.sessionId, '換資料夾再讀');
    const cards = () => seen.filter((e) => e.type === 'permission');
    for (let i = 0; i < 200 && cards().length < 1; i++) await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(cards().length, 1, 'Set-Location is not board-approved even if Copilot calls it read-only');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(await ch.answer(c.sessionId, cards()[0].requestId, true, undefined, 'once'), { ok: true });
    for (let i = 0; i < 200 && cards().length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(cards().length, 2, 'the relative read after the shell moved is the card too');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(await ch.answer(c.sessionId, cards()[1].requestId, false), { ok: true });
    for (let i = 0; i < 200 && ch.status(c) !== 'idle'; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(seen.filter((e) => e.type === 'toolok').map((e) => e.useId), [], 'nothing board-approved in that turn');
  } finally { ch.shutdown(); }
});

test('red-blue 2026-12-24: bare names, recursive/hidden, glob, subexpression, executable flags - the card', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'sub'));
  const out = tmp('session-board-autoapprove-out2-'); fs.writeFileSync(path.join(out, 'secret.txt'), 'x');
  let linked = false; try { fs.symlinkSync(path.join(out, 'secret.txt'), path.join(d, 'link'), 'file'); linked = true; } catch (e) {}
  const seg = (toks, wd) => ({ identifier: toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: wd || d });
  const sh = (toks, o) => shellReq(d, Object.assign({ fullCommandText: toks.join(' '), commands: [{ identifier: toks[0], readOnly: true, allowMatchIdentifier: null }], commandSegments: [seg(toks)], possiblePaths: [] }, o));
  const D = (r, o) => Copilot.accessDecision('', r, Object.assign({ cwd: d }, o));
  if (linked) assert.strictEqual(D(sh(['cat', 'link'])), null, 'a bare symlink out of the folder, possiblePaths empty');
  for (const toks of [['cat', '.env.local'], ['cat', 'prod.env'], ['cat', '*.txt'], ['echo', '(Get-Content', '.env)'],
    ['rg', '--hidden', '--no-ignore', 'SECRET'], ['grep', '-r', 'SECRET', '.'], ['find', '-L', '.', '-type', 'f'],
    ['ls', '-a'], ['git', 'log', '--ext-diff'], ['git', 'log', '--textconv'], ['rg', '-z', 'SECRET'],
    ['find', '.', '-fprint0', 'out.txt'], ['hostname', 'newname'], ['file', '-C', '-m', 'x'],
    ['cat', 'a.txt:secret'], ['grep', '-f/etc/passwd', 'x'], ['echo', 'hi&calc']])
    assert.strictEqual(D(sh(toks)), null, toks.join(' '));
  // working directory is where a relative word is judged from
  let linked2 = false; try { fs.symlinkSync(out, path.join(d, 'sub', 'link'), 'junction'); linked2 = true; } catch (e) {}
  if (linked2) assert.strictEqual(D(shellReq(d, { fullCommandText: 'cat link/secret.txt', commands: [{ identifier: 'cat', readOnly: true, allowMatchIdentifier: null }], commandSegments: [seg(['cat', 'link/secret.txt'], path.join(d, 'sub'))], possiblePaths: [] })), null, 'judged from the subfolder it runs in');
  assert.strictEqual(D(sh(['cat', 'a.txt']), { shellMoved: true }), null, 'the shell moved: a relative word is the card even when possiblePaths is empty');
  assert.deepStrictEqual(D(sh(['cat', 'a.txt'])), ONCE, 'a plain read inside still approved');
});

test('PR #60 review: flags written together, absolute paths from a subfolder, a moved shell, git log by its full name', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'sub')); fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const sh = (toks, wd, id) => shellReq(d, { fullCommandText: toks.join(' '), commands: [{ identifier: id || toks[0], readOnly: true, allowMatchIdentifier: null }],
    commandSegments: [{ identifier: id || toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: wd || d }], possiblePaths: [] });
  const D = (r, o) => Copilot.accessDecision('', r, Object.assign({ cwd: d }, o));
  for (const toks of [['grep', '-rn', 'needle', '.'], ['grep', '-inR', 'needle', '.'], ['grep', '--dereference-recursive', 'needle', '.'],
    ['rg', '-uu', 'needle'], ['rg', '-nu', 'needle'], ['rg', '--unrestricted', 'needle'], ['rg', '-.', 'needle'],
    ['rg', '--no-ignore-vcs', 'needle'], ['grep', '-d', 'recurse', 'needle', '.'], ['ls', '-la'], ['ls', '-lR']])
    assert.strictEqual(D(sh(toks)), null, toks.join(' '));
  for (const toks of [['grep', '-n', 'x', 'a.txt'], ['rg', '-n', 'x'], ['rg', '-tlua', 'x'], ['grep', '-eerror', 'a.txt'], ['ls', '-l'], ['cat', 'a.txt']]) assert.deepStrictEqual(D(sh(toks)), ONCE, toks.join(' '));
  const abs = path.join(d, 'a.txt');
  assert.deepStrictEqual(D(sh(['cat', abs], path.join(d, 'sub'))), ONCE, 'an absolute path inside the folder, run in a subfolder');
  assert.deepStrictEqual(D(sh(['cat', abs]), { shellMoved: true }), ONCE, 'an absolute path does not depend on where the shell is');
  assert.strictEqual(D(sh(['wc', '--files0-from=a.txt']), { shellMoved: true }), null, 'a relative path in a flag, the shell moved: the card');
  const log = sh(['git', 'log'], d, 'git log');
  assert.deepStrictEqual(D(log), ONCE);
  assert.strictEqual(Copilot.keepsShellPlace(log), true, 'approved, and does not count as having moved the shell');
});

test('PR #60 review: a shortened flag the tool takes is the card, as the full one is', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'sub')); fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const D = (toks, platform) => Copilot.accessDecision('', shellReq(d, { fullCommandText: toks.join(' '), commands: [{ identifier: toks[0], readOnly: true, allowMatchIdentifier: null }],
    commandSegments: [{ identifier: toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: d }], possiblePaths: [] }), { cwd: d, platform });
  for (const toks of [['Get-ChildItem', '-r'], ['gci', '-Rec', '-Fo'], ['dir', '-s'], ['gci', '-Depth', '3'], ['gci', '-Hidden'], ['gci', '-Recurse:x'],
    ['grep', '--recurs', 'needle', '.'], ['grep', '--directories=recurse', 'needle', '.'], ['ls', '--all'], ['ls', '--recurs'], ['file', '--comp', '-m', 'x']])
    assert.strictEqual(D(toks), null, toks.join(' '));
  for (const toks of [['Get-ChildItem', '-Name'], ['gci', '-File', 'sub'], ['gci', '-Path', 'sub', '-Directory'], ['ls', '-l'], ['grep', '--regexp=x', 'a.txt'], ['grep', '--count', 'x', 'a.txt']])
    assert.deepStrictEqual(D(toks), ONCE, toks.join(' '));
  if (process.platform === 'win32') for (const toks of [['ls', '-rec'], ['ls', '-fo'], ['ls', '-h']]) assert.strictEqual(D(toks), null, 'ls is Get-ChildItem on Windows: ' + toks.join(' '));
});

test('PR #60 review: a command that lists everything below, hidden files too, is the card', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const D = (toks) => Copilot.accessDecision('', shellReq(d, { fullCommandText: toks.join(' '), commands: [{ identifier: toks[0], readOnly: true, allowMatchIdentifier: null }],
    commandSegments: [{ identifier: toks[0], fullCommandText: toks.join(' '), allowMatchIdentifier: null, staticTokens: toks, hasUnboundExecutableContent: false, workingDirectory: d }], possiblePaths: [] }), { cwd: d });
  for (const toks of [['du', '-a', '.'], ['du', '-ah', '.'], ['du', '-sa', '.'], ['du', '--all', '.'], ['du', '.'], ['du'], ['du', '-s', '--files0-from=a.txt'], ['find', '.'], ['find', '.', '-name', 'a.txt'],
    ['git', 'ls-files', '-o'], ['git', 'ls-files', '--others'], ['git', 'ls-files', '--oth'], ['git', 'ls-files', '-i'], ['git', 'status', '--ignored']])
    assert.strictEqual(D(toks), null, toks.join(' '));
  for (const toks of [['du', '-s', '.'], ['du', '-sh', '.'], ['du', '-hs', '.'], ['du', '-s', '-h', '.'], ['git', 'ls-files'], ['git', 'status'], ['git', 'log', '--oneline'], ['git', 'diff', '--ignore-all-space']])
    assert.deepStrictEqual(D(toks), ONCE, toks.join(' '));
});

test('PR #60 review: a bookkeeping event that warns or errored is still a line', () => {
  for (const [type, data] of [['session.mcp_server_status_changed', { status: 'errored' }], ['hook.warning', { message: 'm' }], ['sandbox.changed', { status: 'warning' }]])
    assert.strictEqual(Copilot.normalize({ type, data }).length, 1, type);
  assert.strictEqual(Copilot.normalize({ type: 'session.mcp_server_status_changed', data: { status: 'connected' } }).length, 0);
});
