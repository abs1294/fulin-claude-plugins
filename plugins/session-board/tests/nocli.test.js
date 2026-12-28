'use strict';
// The tests use up nobody's quota (tests/_nocli.js): asked 2026-12-28, for whoever comes to work on the board.
const { tmpDir } = require('./_tmp');
const { realCli } = require('./_nocli');
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');

test('every test file loads it before anything else', () => {
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.test.js'))) {
    const m = /require\(([^)]*)\)/.exec(fs.readFileSync(path.join(__dirname, f), 'utf8'));
    assert.ok(m && /_tmp|_nocli/.test(m[1]), f + ": its first require is to be './_nocli' or './_tmp'");
  }
});

test('a real AI program is refused however it is started, and the file fails also where that was caught; a stand-in, a missing one and --version are not', () => {
  // one that is "installed": a file outside the temporary folder (never run)
  const inst = fs.mkdtempSync(path.join(__dirname, 'nocli-')), win = process.platform === 'win32', exe = path.join(inst, win ? 'claude.cmd' : 'claude');
  try {
    fs.writeFileSync(exe, win ? '@echo STARTED' : '#!/bin/sh\necho STARTED\n', { mode: 0o755 });
    const env = { PATH: inst }, o = { env };
    for (const [c, a, x] of [['claude', ['-p', 'x'], o], [exe, ['-p'], {}], ['cmd.exe', ['/d', '/s', '/c', '"' + exe + '" -p x'], {}], ['sh', ['-c', 'cd / && claude -p x'], o], ['sh', ['-c', 'claude -p x; claude() { :; }'], o], ['claude -p x', [], { env, shell: true }]]) assert.ok(realCli(c, a, x), c + ' ' + a.join(' '));
    const fake = tmpDir('sb-nocli-'); fs.writeFileSync(path.join(fake, path.basename(exe)), '', { mode: 0o755 });
    for (const [c, a, x] of [['claude', ['--version'], o], ['claude', ['-p'], { env: { PATH: fake } }], ['claude', ['-p'], { env: { PATH: tmpDir('sb-nocli-') } }], ['git', ['log', '--', 'claude'], o], ['powershell.exe', ['-Command', 'function claude { 1 }; claude -p x'], o], ['sh', ['-c', 'claude() { :; }; claude -p x'], o], ['node', ['x.js', '--bin', 'claude'], o]]) assert.strictEqual(realCli(c, a, x), '', c + ' ' + a.join(' '));
    // in a process a test starts, and swallowed there
    const js = "const {spawn,execFile}=require('child_process');for(const f of [()=>spawn('claude',['-p','x']),()=>execFile('claude',['-p'],()=>{})]){try{f();console.log('RAN')}catch(e){console.log('held')}}";
    const r = spawnSync(process.execPath, ['-e', js], { encoding: 'utf8', env: Object.assign({}, process.env, { PATH: inst, Path: inst }), windowsHide: true });
    assert.deepStrictEqual([r.stdout.replace(/\r/g, ''), r.status], ['held\nheld\n', 1], r.stderr);
  } finally { fs.rmSync(inst, { recursive: true, force: true }); }
});
