'use strict';
require('./_nocli');
// tests/_tmp.js: the temporary folders the tests make go when the test process ends (asked 2026-12-06), and inTmpDir
// points the temporary folder at one of them for one piece of work at a time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { inTmpDir } = require('./_tmp');

const env = () => JSON.stringify(['TEMP', 'TMP', 'TMPDIR'].map((k) => process.env[k]));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('tmpDir: made, then taken away when the process ends', () => {
  const out = execFileSync(process.execPath, ['-e', "const d=require(process.argv[1]).tmpDir('sb-tmptest-');require('fs').writeFileSync(require('path').join(d,'x.txt'),'x');console.log(d)", path.join(__dirname, '_tmp.js')], { encoding: 'utf8', windowsHide: true }).trim();
  assert.ok(path.basename(out).startsWith('sb-tmptest-'), out);
  assert.strictEqual(fs.existsSync(out), false, 'gone once that process ended');
});

test('inTmpDir: one at a time - each sees only its own folder for all of its run, the one asked second waiting (review 2026-12-06)', async () => {
  const was = env(), seenA = [], seenB = [];
  const a = inTmpDir('sb-tmptest-a-', async () => { for (let i = 0; i < 5; i++) { seenA.push(os.tmpdir()); await wait(30); } });
  await wait(10);
  const b = inTmpDir('sb-tmptest-b-', async () => { seenB.push(os.tmpdir()); await wait(10); seenB.push(os.tmpdir()); });
  await Promise.all([a, b]);
  assert.ok(seenA.every((d) => d === seenA[0]) && path.basename(seenA[0]).startsWith('sb-tmptest-a-'), JSON.stringify(seenA));
  assert.ok(seenB.every((d) => d === seenB[0]) && path.basename(seenB[0]).startsWith('sb-tmptest-b-'), JSON.stringify(seenB));
  assert.strictEqual(env(), was, 'put back as it was');
});

test('inTmpDir: one inside another refused (it would wait for itself); one that throws puts it back and the next runs', async () => {
  const was = env();
  await assert.rejects(inTmpDir('sb-tmptest-n-', () => inTmpDir('sb-tmptest-m-', async () => 1)), /not supported/);
  assert.strictEqual(env(), was);
  await assert.rejects(inTmpDir('sb-tmptest-t-', async () => { throw new Error('x'); }), /x/);
  assert.strictEqual(env(), was);
  assert.strictEqual(await inTmpDir('sb-tmptest-u-', async () => path.basename(os.tmpdir()).startsWith('sb-tmptest-u-')), true);
  assert.strictEqual(env(), was);
});

test('a run stopped half way: what it made, renamed or not, goes at the start of the next one; one still running keeps its own, and nothing else is touched (2027-01-02)', async () => {
  const { spawn } = require('child_process'), { tmpDir } = require('./_tmp');
  const T = tmpDir('sb-tmptest-k-'), out = tmpDir('sb-tmptest-o-'), lib = path.join(__dirname, '_tmp.js');
  const env = Object.assign({}, process.env, { TEMP: T, TMP: T, TMPDIR: T });
  const on = [], start = () => new Promise((res, rej) => {
    const p = spawn(process.execPath, ['-e', "const t=require(process.argv[1]),fs=require('fs');const d=t.tmpDir('k-');fs.renameSync(d,d+'-moved');console.log(d+'-moved');setInterval(()=>{},1000)", lib], { env, windowsHide: true });
    on.push(p); p.once('error', rej); p.once('exit', (c) => rej(new Error('ended before it said its folder: ' + c))); p.stdout.once('data', (b) => res({ p, d: String(b).trim() }));
  });
  const stop = (p) => new Promise((res) => { if (p.pid === undefined || p.exitCode !== null || p.signalCode) return res(); p.once('exit', res); p.kill('SIGKILL'); });
  const next = () => execFileSync(process.execPath, ['-e', 'require(process.argv[1])', lib], { env, windowsHide: true });
  const wentAway = async (d) => { const end = Date.now() + 10000; while (fs.existsSync(d) && Date.now() < end) await wait(50); return !fs.existsSync(d); };
  try {
    const a = await start(), b = await start();
    assert.strictEqual(path.dirname(path.dirname(a.d)), T); assert.ok(path.basename(path.dirname(a.d)).startsWith('sb-t-' + a.p.pid + '-'), 'in the folder of its process');
    await stop(a.p);
    assert.ok(fs.existsSync(a.d), 'stopped: its own end never ran');
    // not a test process's: by another name, by a name like it (no mark; another's mark) and what a link in the stopped one's folder points to
    const kept = [path.join(T, 'others'), path.join(T, 'sb-t-others'), path.join(T, 'sb-t-' + a.p.pid + '-a'), path.join(T, 'sb-t-' + a.p.pid + '-b'), path.join(out, 'in')]; for (const d of kept) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(kept[2], 'theirs'), 'x'); fs.writeFileSync(path.join(kept[3], '.session-board-test'), 'sb-t-1-a');
    fs.symlinkSync(out, path.join(a.d, 'via'), 'junction');
    next();
    assert.ok(await wentAway(path.dirname(a.d)), 'the stopped one: gone');
    assert.ok(fs.existsSync(b.d), 'the one still running keeps its own');
    assert.deepStrictEqual(kept.filter((d) => !fs.existsSync(d)), [], 'left alone');
    await stop(b.p); next();
    assert.ok(await wentAway(path.dirname(b.d)), 'stopped too: gone at the next');
  } finally { for (const p of on) await stop(p); }
});

test('the folder of a process as it ends: one put in its place is left alone; one still held keeps its mark and goes at a later run (2027-01-03)', async () => {
  const { tmpDir } = require('./_tmp'), T = tmpDir('sb-tmptest-h-'), lib = path.join(__dirname, '_tmp.js'), env = Object.assign({}, process.env, { TEMP: T, TMP: T, TMPDIR: T });
  const run = (code) => execFileSync(process.execPath, ['-e', "const t=require(process.argv[1]),fs=require('fs'),path=require('path');" + code, lib], { env, windowsHide: true }).toString().trim();
  const put = run("const h=path.dirname(t.tmpDir('p-'));fs.renameSync(h,h+'.was');fs.mkdirSync(h);fs.writeFileSync(path.join(h,'theirs'),'x');console.log(h)");
  assert.ok(fs.existsSync(path.join(put, 'theirs')), 'put in its place: no mark, not ours');
  for (const where of ['d', 'path.dirname(d)']) {   // one in it, or itself
    const held = path.dirname(run("const d=t.tmpDir('h-'),at=" + where + ",up=path.join(at,'up');require('child_process').spawn(process.execPath,['-e','require(\\'fs\\').writeFileSync(\\'up\\',\\'1\\');setTimeout(()=>{},4000)'],{cwd:at,detached:true,stdio:'ignore',windowsHide:true}).unref();const end=Date.now()+20000;while(!fs.existsSync(up)&&Date.now()<end)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);console.log(d)"));
    if (process.platform === 'win32') assert.deepStrictEqual(fs.readdirSync(held).includes('.session-board-test'), where === 'd', 'still held: with its mark while something is in it, else empty');
    const end = Date.now() + 20000; while (fs.existsSync(held) && Date.now() < end) { await wait(1000); run(''); }
    assert.ok(!fs.existsSync(held), 'let go: gone (' + where + ')');
  }
  assert.ok(fs.existsSync(path.join(put, 'theirs')), 'nor taken away by a later run');
});

test('away: a folder, or its mark, put in the place of the one looked at is not gone into, nor believed', () => {
  const { tmpDir, away } = require('./_tmp'), T = tmpDir('sb-tmptest-w-'), M = '.session-board-test', was = process.cwd();
  const make = (n, mark) => { const d = path.join(T, n); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'x'), 'x'); fs.writeFileSync(path.join(d, M), mark); return d; };
  const during = (o, name, when, swap, run) => { const real = o[name]; let done = false; o[name] = function (p, ...r) { if (!done && p === when) { done = true; swap(); } return real.call(this, p, ...r); }; try { run(); } finally { o[name] = real; } assert.ok(done, 'swapped'); };
  const plain = make('a', 'a'); assert.strictEqual(away(plain, M, 0), true); assert.ok(!fs.existsSync(plain), 'not swapped: taken away');
  const a = make('b', 'b'), other = make('other', 'b');   // a link to one whose mark fits
  during(process, 'chdir', a, () => { fs.renameSync(a, a + '.was'); fs.symlinkSync(other, a, 'junction'); }, () => away(a, M, 0));
  assert.ok(fs.existsSync(path.join(other, 'x')), 'what the link points to is kept');
  const c = make('c', 'no');   // its mark does not fit; one that does is put there
  during(fs, 'openSync', M, () => { fs.renameSync(M, 'was'); fs.writeFileSync(M, 'c'); }, () => away(c, M, 0));
  assert.ok(fs.existsSync(path.join(c, 'x')), 'kept');
  assert.strictEqual(process.cwd(), was, 'back where it was');
});

// (against a slip, by how it is usually written; not every way there is)
test('no test file makes its folder in the temporary folder by itself: tmpDir does, or it is left there', () => {
  const slip = (t) => (/mkdtempSync/.test(t) && /tmpdir\(\)/.test(t)) || /mkdirSync\([^;]*tmpdir\(\)/.test(t);
  const own = fs.readdirSync(__dirname).filter((n) => n.endsWith('.js') && n !== '_tmp.js' && n !== 'tmp.test.js' && slip(fs.readFileSync(path.join(__dirname, n), 'utf8')));
  assert.deepStrictEqual(own, []);
  for (const t of ["fs.mkdtempSync(path.join(os.tmpdir(), 'x-'))", "const T = os.tmpdir(); fs.mkdtempSync(path.join(T, 'x-'))", "fs.mkdirSync(path.join(os.tmpdir(), 'x'))"]) assert.ok(slip(t), t);
  assert.ok(!slip("const T = tmpDir('x-'); fs.mkdirSync(path.join(T, 'a'))"));
});
