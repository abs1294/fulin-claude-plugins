'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { roots, find } = require('../lib/locate');

const T = tmpDir('sb-locate-');
test.after(() => fs.rmSync(T, { recursive: true, force: true }));
const put = (rel, n, ms) => { const f = path.join(T, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(n)); if (ms) fs.utimesSync(f, ms / 1000, ms / 1000); return f; };

test('where to look: the folders moved elsewhere first, then the usual ones, each once, only those that are there', () => {
  const home = path.join(T, 'home'); for (const n of ['Desktop', 'Downloads', 'Movies']) fs.mkdirSync(path.join(home, n), { recursive: true });
  fs.mkdirSync(path.join(home, 'OneDrive - 公司'), { recursive: true });
  for (const n of ['Library/CloudStorage/OneDrive-個人', 'Library/CloudStorage/GoogleDrive-me', 'Library/Mobile Documents/com~apple~CloudDocs']) fs.mkdirSync(path.join(home, n), { recursive: true });
  const moved = path.join(T, 'D', '新增資料夾 (5)'); fs.mkdirSync(moved, { recursive: true });
  const r = roots([moved, moved.toUpperCase(), path.join(home, 'Desktop'), 'relative\\x', '', null, path.join(T, 'not-there')], home);
  assert.deepStrictEqual(r.slice(0, 2), [moved, path.join(home, 'Desktop')]);
  assert.ok(r.includes(path.join(home, 'Movies')) && r.includes(path.join(home, 'Downloads')) && r.includes(path.join(home, 'OneDrive - 公司')));
  assert.ok(!r.some((p) => /not-there|relative/.test(p)));
  for (const n of ['Library/CloudStorage/OneDrive-個人', 'Library/CloudStorage/GoogleDrive-me', 'Library/Mobile Documents/com~apple~CloudDocs']) assert.ok(r.includes(path.join(home, n)), 'a Mac cloud folder: ' + n);
  assert.ok(!r.includes(path.join(home, 'Library')), 'Library itself is not');
  assert.strictEqual(new Set(r.map((p) => p.toLowerCase())).size, r.length, 'each once');
});

test('the file found: its name (any case), its size and its time all the same; the nearest one; never in the skipped folders', async () => {
  const at = Date.UTC(2026, 11, 2, 5, 35, 7);
  const near = put('a/影片/錄製 1.MP4', 5000, at);
  put('a/x/y/z/錄製 1.mp4', 5000, at + 1000);                 // the same, deeper: not walked once one is found
  put('b/node_modules/錄製 2.mp4', 5000, at);                 // under node_modules: not looked in
  put('b/.hidden/錄製 2.mp4', 5000, at);
  put('b/c/錄製 3.mp4', 5001, at);                             // another size
  const dirs = [path.join(T, 'a'), path.join(T, 'b')];
  assert.deepStrictEqual(await find({ name: '錄製 1.mp4', size: 5000, mtime: at }, dirs), { path: near, more: 0 });
  assert.strictEqual((await find({ name: '錄製 1.mp4', size: 5000, mtime: at + 1500 }, dirs)).path, near, 'a FAT drive keeps times to 2 s');
  assert.strictEqual((await find({ name: '錄製 1.mp4', size: 5000, mtime: at + 5000 }, dirs)).path, null, 'another time');
  assert.strictEqual((await find({ name: '錄製 1.mp4', size: 5000 }, dirs)).path, near, 'no time given: the name and size');
  assert.strictEqual((await find({ name: '錄製 2.mp4', size: 5000, mtime: at }, dirs)).path, null, 'node_modules and dot folders skipped');
  assert.strictEqual((await find({ name: '錄製 3.mp4', size: 5000 }, dirs)).path, null, 'another size');
  for (const bad of [{ name: '', size: 1 }, { name: 'a/錄製 1.mp4', size: 5000 }, { name: '..\\x', size: 1 }, { name: 'x', size: 0 }, null]) assert.strictEqual((await find(bad, dirs)).why, 'bad');
});

test('bounded: so many levels and so many seconds, then it stops and says it did', async () => {
  put('deep/1/2/3/4/5/6/7/far.bin', 10);
  assert.strictEqual((await find({ name: 'far.bin', size: 10 }, [path.join(T, 'deep')])).path, null, 'past the levels');
  assert.ok((await find({ name: 'far.bin', size: 10 }, [path.join(T, 'deep')], { depth: 9 })).path);
  for (let i = 0; i < 30; i++) put('many/d' + i + '/f.txt', 1);
  assert.strictEqual((await find({ name: 'none.txt', size: 1 }, [path.join(T, 'many')], { maxEntries: 5 })).why, 'cut');
  // one folder with more than the limit in it: stopped inside it, not after reading it all
  for (let i = 0; i < 40; i++) put('flat/f' + String(i).padStart(2, '0') + '.txt', 1);
  put('flat/zz-last.txt', 1);
  assert.deepStrictEqual(await find({ name: 'zz-last.txt', size: 1 }, [path.join(T, 'flat')], { maxEntries: 10 }), { path: null, why: 'cut' });
  assert.ok((await find({ name: 'zz-last.txt', size: 1 }, [path.join(T, 'flat')])).path, 'within the limit: found');
});

test('a folder that will not answer (a cloud folder offline): the answer comes at the time limit all the same', async () => {
  const was = fs.promises.opendir;
  fs.promises.opendir = () => new Promise(() => {});   // never answers
  try {
    const t = Date.now(), r = await find({ name: 'x.mp4', size: 1 }, [T], { maxMs: 300 });
    assert.deepStrictEqual(r, { path: null, why: 'cut' });
    assert.ok(Date.now() - t < 1500, 'took ' + (Date.now() - t) + ' ms');
  } finally { fs.promises.opendir = was; }
});

test('a shortcut to a folder already listed is that folder, walked once', () => {
  const real = path.join(T, 'sc', 'OneDrive-個人'), link = path.join(T, 'sc', 'OneDrive');
  fs.mkdirSync(real, { recursive: true });
  try { fs.symlinkSync(real, link, 'junction'); } catch (e) { return; }   // (cannot make one here: nothing to check)
  // (only the test's own: the OneDrive this computer itself has, named in its environment, is listed too)
  assert.deepStrictEqual(roots([real, link], path.join(T, 'nohome')).filter((p) => p.startsWith(T)), [real]);
});

test('a Mac: two folders differing only in case are two; an accented name written either way is the same name', async () => {
  const a = path.join(T, 'cs', 'Clips'), b = path.join(T, 'cs', 'clips2');
  fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
  const kept = (win) => roots([a, a.toLowerCase(), b], path.join(T, 'nohome'), win);
  assert.strictEqual(kept(true).filter((p) => p.toLowerCase() === a.toLowerCase()).length, 1, 'Windows: one');
  // (on this Windows disk both spellings are the same folder - what is checked is that the key keeps the case)
  // (a disk that keeps case apart needs the second one made; on one that does not, it is the same folder already)
  // (a Mac's disk, like Windows', does not tell case apart by default: there the second spelling is the same folder, listed once)
  if (process.platform !== 'win32') {
    fs.mkdirSync(a.toLowerCase(), { recursive: true });
    const two = fs.statSync(a).ino !== fs.statSync(a.toLowerCase()).ino;
    assert.strictEqual(kept(false).length, two ? 3 : 2);
  }
  const nfd = 'Café 會議.mp4', f = put('acc/' + nfd, 7);
  assert.strictEqual((await find({ name: 'Café 會議.mp4', size: 7 }, [path.join(T, 'acc')])).path, f);
});
