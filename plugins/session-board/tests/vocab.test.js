'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
// node --test plugins/session-board/tests/vocab.test.js - the mic's own words (lib/vocab.js)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const V = require('../lib/vocab');

const tmpFile = () => path.join(tmpDir('vocab-'), 'vocab.json');

test('what you changed in the words the mic gave: each short replaced piece; a rewrite or added words teach nothing', () => {
  assert.deepStrictEqual(V.edits('你幫我哥特 commit 一下然後普許上去', '你幫我 git commit 一下然後 push 上去'), [{ heard: '哥特', meant: 'git' }, { heard: '普許', meant: 'push' }]);
  assert.deepStrictEqual(V.edits('那個 session 波的的賴小秘書', '那個 session-board 的 LINE 小秘書'), [{ heard: 'session波的', meant: 'session-board' }, { heard: '賴', meant: 'LINE' }]);
  assert.deepStrictEqual(V.edits('今天天氣很好', '今天天氣很好。'), [], 'punctuation is not a change');
  assert.deepStrictEqual(V.edits('我想要改這一整段話的寫法讓它變得更好', '完全不同的另一句話，跟原本沒關係'), [], 'rewritten, not corrected');
  assert.deepStrictEqual(V.edits('幫我看一下', '幫我看一下，順便把測試跑完'), [], 'words added after: nothing replaced');
  assert.deepStrictEqual(V.edits('', 'x'), []);
});

test('your words: added, taken out; one of the board\'s own taken out is hidden (it would come back); learned ones count up', () => {
  const f = tmpFile(), src = ['fulin-claude-plugins', 'session-board 發版', 'session-board 修正', 'Supplier_Code'];
  assert.deepStrictEqual(V.list(src, f).auto, ['session-board', 'fulin-claude-plugins', 'Supplier_Code'], 'the board\'s names, most frequent first');
  assert.deepStrictEqual(V.add('  dapfe\n', f), { ok: true });
  assert.deepStrictEqual(V.add('DAPFE', f), { ok: true }, 'already there (case aside)');
  assert.deepStrictEqual(V.load(f).words.map((w) => w.term), ['dapfe']);
  assert.strictEqual(V.add('', f).ok, false);
  V.remove('Supplier_Code', f);
  assert.ok(!V.list(src, f).auto.includes('Supplier_Code'), 'hidden from the board\'s');
  V.add('Supplier_Code', f);
  assert.ok(V.list(src, f).words.some((w) => w.term === 'Supplier_Code') && !V.load(f).hidden.length, 'added back by you: not hidden any more');
  // learned twice: counted; what was meant (with letters) becomes a word too
  V.learn('幫我哥特 commit', '幫我 git commit', f); V.learn('哥特 push', 'git push', f);
  const v = V.load(f);
  assert.deepStrictEqual(v.fixes.map((x) => [x.heard, x.meant, x.n]), [['哥特', 'git', 2]]);
  assert.ok(v.words.some((w) => w.term === 'git' && w.learned));
  assert.deepStrictEqual(V.fixes(10, f), [{ heard: '哥特', meant: 'git' }]);
  V.unlearn('哥特', 'git', f); assert.deepStrictEqual(V.load(f).fixes, []);
  // the hints: yours first, then what was learned, then the board's; no repeats
  assert.deepStrictEqual(V.terms(src, 10, f).slice(0, 3), ['dapfe', 'Supplier_Code', 'git']);
  // one line, no < > (the OpenAI transcription refuses a request with them)
  assert.strictEqual(V.clean('a<b>\nc'), 'a b c');
});

test('one per project, in this person\'s own board folder; no folder, nothing kept (asked 2026-11-22)', () => {
  const a = V.fileFor('C:\\work\\proj-a'), b = V.fileFor('C:\\work\\proj-b');
  assert.ok(a.startsWith(path.join(os.homedir(), '.claude', 'session-board', 'vocab')) && a !== b);
  assert.strictEqual(V.fileFor('C:\\WORK\\Proj-A\\'), a, 'the same folder however written');
  assert.strictEqual(V.fileFor(''), '');
  // one project's words are not another's
  const dir = tmpDir('v-'), fa = path.join(dir, 'a.json'), fb = path.join(dir, 'b.json');
  V.add('alpha', fa); V.learn('哥特 push', 'git push', fa);
  assert.deepStrictEqual([V.terms([], 10, fa), V.terms([], 10, fb), V.fixes(10, fb)], [['alpha', 'git'], [], []]);
  assert.throws(() => V.add('x', ''), /專案/);
  // the old one for every folder: copied into a project only when asked, never deleted
  const old = path.join(dir, 'old.json'); V.save({ words: [{ term: 'legacy', at: 1 }], fixes: [{ heard: '哈', meant: 'ha', n: 1, at: 1 }], hidden: ['Noise'] }, old);
  assert.strictEqual(V.legacyCount(fb, old), 3, 'hidden words count too');
  assert.deepStrictEqual(V.importLegacy(fb, old), { ok: true, words: 1, fixes: 1, hidden: 1 });
  assert.deepStrictEqual([V.terms([], 10, fb).includes('legacy'), V.load(fb).hidden, fs.existsSync(old)], [true, ['Noise'], true]);
  assert.strictEqual(V.legacyCount(fb, old), 0, 'copied: nothing more to offer, the button goes');
  assert.deepStrictEqual(V.importLegacy(fb, old), { ok: true, words: 0, fixes: 0, hidden: 0 }, 'twice: nothing twice');
  // only hidden words left in the old one: still offered (review 2026-11-22)
  const onlyHidden = path.join(dir, 'old2.json'); V.save({ words: [], fixes: [], hidden: ['Other'] }, onlyHidden);
  assert.strictEqual(V.legacyCount(fa, onlyHidden), 1);
  // a project whose lists are full: nothing of its own is pushed out, and nothing is offered that would not fit
  const full = path.join(dir, 'full.json'), many = path.join(dir, 'many.json');
  V.save({ words: Array.from({ length: V.MAX_WORDS }, (_, i) => ({ term: 'w' + i, at: 1 })), fixes: Array.from({ length: 300 }, (_, i) => ({ heard: 'h' + i, meant: 'm' + i, n: 1, at: 1 })), hidden: [] }, full);
  V.save({ words: [{ term: 'new', at: 1 }], fixes: [{ heard: 'x', meant: 'y', n: 1, at: 1 }], hidden: [] }, many);
  assert.strictEqual(V.legacyCount(full, many), 0, 'no room: not offered');
  assert.deepStrictEqual(V.importLegacy(full, many), { ok: true, words: 0, fixes: 0, hidden: 0 });
  const after = V.load(full);
  assert.deepStrictEqual([after.words.length, after.fixes.length, after.fixes[0].heard], [V.MAX_WORDS, 300, 'h0'], 'its own corrections, the oldest too, still there');
  // the old file's own repeats once; the newest corrections first when only some fit; hidden vs yours: yours wins
  const messy = path.join(dir, 'messy.json'), p2 = path.join(dir, 'p2.json');
  V.save({ words: [{ term: 'Git', at: 1 }, { term: 'git', at: 2 }], fixes: [{ heard: 'a', meant: 'A', n: 1, at: 1 }, { heard: 'b', meant: 'B', n: 1, at: 9 }], hidden: ['Mine', 'mine', 'Git'] }, messy);
  V.save({ words: [{ term: 'Mine', at: 1 }], fixes: Array.from({ length: 299 }, (_, i) => ({ heard: 'k' + i, meant: 'v' + i, n: 1, at: 1 })), hidden: ['git'] }, p2);
  assert.deepStrictEqual(V.importLegacy(p2, messy), { ok: true, words: 1, fixes: 1, hidden: 0 });
  const got = V.load(p2);
  assert.deepStrictEqual([got.words.map((w) => w.term), got.fixes.slice(-1)[0].heard, got.hidden], [['Mine', 'Git'], 'b', []], 'one Git; the newer correction; Git now yours is no longer hidden, Mine stays yours');
});

test('learning at the moment: a name put right in a sentence said again is a word to listen for; a pasted address is not', () => {
  // (asked 2026-11-21: the tidying is to be right when it is done - no correcting later, no weekly tidy)
  const V = require('../lib/vocab');
  const file = path.join(tmpDir('v-'), 'v.json');
  assert.deepStrictEqual(V.learn('我想要哥特那個分支先合併然後再推上去給大家看', '請把 git 分支合併後推上去，讓大家都能看到這次的改動', file), [{ heard: '', meant: 'git' }]);
  assert.deepStrictEqual(V.learn('打開網頁', '打開 https://example.com/a 看看', file), []);
  assert.deepStrictEqual(V.learn('哥特 push 一下', 'git push 一下', file), [{ heard: '哥特', meant: 'git' }]);
  assert.deepStrictEqual(V.learn('今天天氣很好我們出去走走吧', '明天下雨我們待在家裡看書好了', file), []);
  assert.deepStrictEqual([V.load(file).words.map((w) => w.term), V.load(file).fixes.map((x) => x.heard + '->' + x.meant)], [['git'], ['哥特->git']]);
});

test('words typed on after what the mic gave are not learned; nor the pieces of a path (review 2026-11-21)', () => {
  const V = require('../lib/vocab');
  const f = () => path.join(tmpDir('v-'), 'v.json');
  assert.deepStrictEqual(V.learn('請把它改好', '請把它改好，順便跑 npm test', f()), []);
  assert.deepStrictEqual(V.learn('我想要看那個檔案然後再推上去給大家看看吧', String.raw`請打開 C:\work\notes.md 和 src/app.js 再推上去給大家看看吧`, f()), []);
  assert.deepStrictEqual(V.learn('我想要看那個檔案然後再推上去給大家看看吧', String.raw`請打開 C:\work\notes.md 再跟 vitest 一起推上去給大家看看吧`, f()), [{ heard: '', meant: 'vitest' }]);
});

test('a path written right next to Chinese words takes only itself away, not the words beside it (review 2026-11-21)', () => {
  const V = require('../lib/vocab');
  assert.deepStrictEqual(V.newNames('', String.raw`打開C:\work\notes.md用vitest跑`), ['vitest']);
  assert.deepStrictEqual(V.newNames('', 'and/or 都可以，src/app.js 交給 Prettier'), ['Prettier']);
  // whatever characters the names in a path use (review 2026-11-21)
  assert.deepStrictEqual(V.newNames('', 'src/foo+bar.js 跟 packages/@scope/tool 交給 Biome'), ['Biome']);
  assert.deepStrictEqual(V.newNames('', String.raw`D:\專案\My-App\v2.0\x.md用Deno`), ['Deno']);
  // a path written against a comma, quotes or brackets, or Japanese: the word beside it stays
  assert.deepStrictEqual(V.newNames('', '用vitest,src/a.js跑'), ['vitest']);
  assert.deepStrictEqual(V.newNames('', '(src/a.js)和"lib/b.js"交給Biome'), ['Biome']);
  assert.deepStrictEqual(V.newNames('', 'これはJest/src/a.jsです'), []);
  assert.deepStrictEqual(V.newNames('', 'これはsrc/a.jsとJestです'), ['Jest']);
  // a colon, ? ! or | right against a path ends it; a drive letter only where it starts a word
  for (const t of ['用vitest:src/a.js跑', 'vitest|src/a.js', 'vitest!src/a.js', 'ㅋㅋsrc/a.js 跟 vitest']) assert.deepStrictEqual(V.newNames('', t), ['vitest'], t);
  assert.deepStrictEqual(V.newNames('', String.raw`Biome:C:\x\y.md`), ['Biome']);
  // a file or folder named in Chinese: its extension is not a word; the words after a path still are
  for (const t of ['看 .claude/harness/A-漏水診斷書.md 這份', String.raw`D:\專案\報告.docx 給`, '改 docs/規格書-v2.pdf', 'scripts/建置.ps1 跑']) assert.deepStrictEqual(V.newNames('', t), [], t);
  assert.deepStrictEqual(V.newNames('', String.raw`打開C:\work\notes.md用vitest跑`), ['vitest']);
  // a correction stays when its word is also in a pasted address
  assert.deepStrictEqual(V.edits('吉特 推到 那裡', 'git 推到 git@github.com:acme/tool'), [{ heard: '吉特', meant: 'git' }]);
  // a web address after a list number or a mark, a drive after a mark (review 2026-11-21)
  for (const t of ['1.https://example.com/vitest-runner 跑', '-https://example.com/a 跑', '第3步 1.https://abc.example.com/vitest']) assert.deepStrictEqual(V.newNames('', t), [], t);
  assert.deepStrictEqual(V.edits('網頁 在 這', '網頁 在 1.https://example.com/a'), []);
  assert.deepStrictEqual(V.newNames('', String.raw`out-C:\work\a.md`), ['out']);
  // a small letter and a colon after a mark ends a name, it is not a drive
  assert.deepStrictEqual(V.newNames('', 'see util.c:src/util.c'), ['see', 'util.c']);
  assert.deepStrictEqual(V.newNames('', 'file.h:/usr/include/x.h'), ['file.h']);
  assert.deepStrictEqual(V.newNames('', 'my-app-v:1/2 test'), ['my-app-v', 'test']);
  assert.deepStrictEqual(V.newNames('', 'e.g.C:/x/y 跟 Bun'), ['e.g', 'Bun']);
  // a long run of letters, dots or slashes takes linear time too
  for (const unit of ['a', 'a.', 'a/', 'a-b.', '1', '1a', '-a', 'a@', 'a=', 'é']) {
    let t1 = Date.now(); V.newNames('', unit.repeat(2000)); const s1 = Date.now() - t1;
    t1 = Date.now(); V.newNames('', unit.repeat(8000)); const s2 = Date.now() - t1;
    assert.ok(s2 < 8 * s1 + 40, JSON.stringify(unit) + ': four times as long took ' + s2 + 'ms against ' + s1 + 'ms');
  }
  // a long sentence of Chinese takes linear time (it took n²)
  const long = '這是一段很長的中文句子'.repeat(400); let t0 = Date.now(); V.newNames('', long); const a = Date.now() - t0;
  t0 = Date.now(); V.newNames('', long + long + long + long); const b = Date.now() - t0;
  assert.ok(b < 8 * a + 40, 'four times as long took ' + b + 'ms against ' + a + 'ms');
  // web addresses of any kind, and git's user@host: form
  for (const t of ['git@github.com:acme/tool', 'git@github.com:tool', 'user@myserver:repo.git', 'user@server:repo!tools,x', 'ssh://git@github.com/acme/tool', 'HTTPS://github.com/acme/tool', 'file:///C:/x/y.md']) assert.deepStrictEqual(V.newNames('', t + ' 給 Biome'), ['Biome'], t);
});

test('learning asks first: a preview keeps nothing; only what you said yes to is kept (asked 2026-11-27)', () => {
  const f = tmpFile();
  const got = V.learn('你幫我哥特 commit 一下', '你幫我 git commit 一下', f, { dry: true });
  assert.deepStrictEqual(got, [{ heard: '哥特', meant: 'git' }]);
  assert.deepStrictEqual([V.load(f).fixes, V.load(f).words], [[], []], 'a preview: nothing kept');
  assert.deepStrictEqual(V.remember(got, f), [{ heard: '哥特', meant: 'git' }]);
  assert.deepStrictEqual(V.load(f).fixes.map((x) => [x.heard, x.meant, x.n]), [['哥特', 'git', 1]]);
  assert.ok(V.load(f).words.some((w) => w.term === 'git' && w.learned), 'a word with letters is listened for too');
  V.remember(got, f); assert.strictEqual(V.load(f).fixes[0].n, 2, 'said yes again: counted');
  V.remember([{ heard: '', meant: 'DAPFE' }, { heard: 'x', meant: 'x' }, { heard: 'a' }, null], f);
  assert.ok(V.load(f).words.some((w) => w.term === 'DAPFE'), 'a word to listen for');
  assert.strictEqual(V.load(f).fixes.length, 1, 'nothing kept for a pair that changes nothing or has no meaning');
});
test('a full list is not offered a word it would not keep, and 記住 says what was kept (review 2026-11-27)', () => {
  const f = tmpFile();
  V.save({ words: Array.from({ length: V.MAX_WORDS }, (_, i) => ({ term: 'w' + i, at: 1, learned: false })), fixes: [], hidden: [] }, f);
  const given = '我想要哥特那個分支先合併然後再推上去給大家看', sent = '請把 git 分支合併後推上去，讓大家都能看到這次的改動';
  assert.deepStrictEqual(V.learn(given, sent, f, { dry: true }), [], 'no room: no word offered');
  assert.deepStrictEqual(V.remember([{ heard: '', meant: 'vitest' }], f), [], 'no room: nothing said to be kept');
  assert.strictEqual(V.load(f).words.length, V.MAX_WORDS);
  assert.deepStrictEqual(V.remember([{ heard: '', meant: 'w3' }], f), [{ heard: '', meant: 'w3' }], 'one already there: kept');
  // a correction still goes in (the newest is kept), its word only when there is room
  assert.deepStrictEqual(V.remember([{ heard: '哥特', meant: 'git' }], f), [{ heard: '哥特', meant: 'git' }]);
  assert.deepStrictEqual(V.load(f).fixes.map((x) => x.meant), ['git']);
  const g = tmpFile();
  assert.deepStrictEqual(V.learn(given, sent, g, { dry: true }), [{ heard: '', meant: 'git' }], 'room: offered');
});

test('a correction written or changed by you (setFix): added, changed in place with its count kept, merged into one the same, refused when empty or unchanged', () => {
  const f = tmpFile();
  assert.deepStrictEqual(V.setFix('哥特', 'git', f), { ok: true });
  let v = V.load(f); assert.deepStrictEqual(v.fixes.map((x) => [x.heard, x.meant, x.n]), [['哥特', 'git', 1]]);
  assert.ok(v.words.some((w) => w.term === 'git' && w.learned), 'what it means, written with letters, is a word to listen for');
  V.learn('你幫我哥特 commit', '你幫我 git commit', f);   // learned again: count 2
  assert.strictEqual(V.load(f).fixes[0].n, 2);
  // changed in place: the count stays
  assert.deepStrictEqual(V.setFix('哥特', 'GitHub', f, { heard: '哥特', meant: 'git' }), { ok: true });
  v = V.load(f); assert.deepStrictEqual(v.fixes.map((x) => [x.heard, x.meant, x.n]), [['哥特', 'GitHub', 2]]);
  // changed into one already there: the two are one
  V.setFix('普許', 'push', f);
  V.setFix('普許', 'GitHub', f, { heard: '普許', meant: 'push' });
  assert.strictEqual(V.load(f).fixes.length, 2);
  V.setFix('哥特', 'GitHub', f, { heard: '普許', meant: 'GitHub' });
  assert.deepStrictEqual(V.load(f).fixes.map((x) => [x.heard, x.meant, x.n]), [['哥特', 'GitHub', 3]], 'the two counts added (2 + 1)');
  // only words taken in
  assert.strictEqual(V.setFix({}, 'git', f).ok, false);
  assert.strictEqual(V.setFix('a', 'b', f, { heard: 1, meant: 'x' }).ok, false);
  assert.deepStrictEqual(V.remember([{ heard: {}, meant: 'zz' }, { heard: 'a', meant: 3 }], f), [], 'not words: left out - not "[object Object]", nor a word to listen for');
  assert.ok(!V.load(f).words.some((w) => w.term === 'zz'));
  assert.ok(!V.load(f).fixes.some((x) => /object/.test(x.heard)));
  assert.strictEqual(V.setFix('', 'x', f).ok, false);
  assert.strictEqual(V.setFix('a', 'a', f).ok, false);
  assert.strictEqual(V.setFix('a', 'b', f, { heard: 'nope', meant: 'none' }).ok, false, 'the one to change is not there');
});

test('a correction remembers the recognizer it was learned with; the tidying is given the current one\'s and yours (asked 2026-12-03)', () => {
  const f = tmpFile();
  // one kept before this was known: the browser's
  fs.writeFileSync(f, JSON.stringify({ words: [], fixes: [{ heard: '哥特', meant: 'git', n: 3, at: 1 }], hidden: [] }));
  assert.deepStrictEqual(V.load(f).fixes.map((x) => [x.heard, x.by, x.mine]), [['哥特', ['browser'], false]]);
  // learned with Whisper (said yes to, and on its sending)
  V.remember([{ heard: 'Crown', meant: 'cron' }], f, 'local');
  V.learn('幫我跑庫伯', '幫我跑 kube', f, { by: 'local' });
  // the same learned with another too: both
  V.remember([{ heard: '哥特', meant: 'git' }], f, 'local');
  // written by you: yours, for every one
  assert.strictEqual(V.setFix('賴', 'LINE', f).ok, true);
  const by = Object.fromEntries(V.load(f).fixes.map((x) => [x.heard, [x.by.join('+'), x.mine]]));
  assert.deepStrictEqual(by, { '哥特': ['browser+local', false], Crown: ['local', false], '庫伯': ['local', false], '賴': ['', true] });
  const pairs = (e) => V.fixes(40, f, e).map((x) => x.heard).sort();
  assert.deepStrictEqual(pairs('browser'), ['哥特', '賴'].sort(), 'the browser: its own and yours - not Whisper\'s');
  assert.deepStrictEqual(pairs('local'), ['Crown', '哥特', '庫伯', '賴'].sort());
  assert.deepStrictEqual(pairs('openai'), ['賴'], 'nothing learned with it yet: yours only');
  assert.strictEqual(pairs(undefined).length, 4, 'none named: all');
  // nothing deleted, and what each was put right to is a word to listen for whichever recognizer
  assert.deepStrictEqual(V.terms([], 100, f).filter((t) => ['git', 'cron', 'kube', 'LINE'].includes(t)).sort(), ['LINE', 'cron', 'git', 'kube']);
  // a learned one changed by you becomes yours (what it was learned with kept)
  assert.strictEqual(V.setFix('Crown', 'crontab', f, { heard: 'Crown', meant: 'cron' }).ok, true);
  const c = V.load(f).fixes.find((x) => x.heard === 'Crown');
  assert.deepStrictEqual([c.meant, c.by, c.mine], ['crontab', ['local'], true]);
  assert.ok(V.fixes(40, f, 'browser').some((x) => x.heard === 'Crown'), 'yours now: given to every recognizer');
});

test('the corrections taught that the tidying did not keep to are found, not put in for it (asked 2026-12-08: 誰選 → session; then 「還是要根據語意來做分析套用」)', () => {
  const fx = [{ heard: '誰選', meant: 'session' }, { heard: '哥特', meant: 'git' }];
  const K = (t, f = fx) => V.notKept(t, f).map((x) => [x.heard, x.meant, x.got, x.kind]);
  // changed to something else (as it did), doubted with another guess or none, left as heard
  assert.deepStrictEqual(K('你看一下應收保證票的⟦誰選→篩選⟧'), [['誰選', 'session', '篩選', 'changed']]);
  assert.deepStrictEqual(K('這個⟦誰選｜篩選⟧'), [['誰選', 'session', '篩選', 'doubt']]);
  assert.deepStrictEqual(K('這個⟦誰選｜?⟧怪怪的'), [['誰選', 'session', '', 'doubt']]);
  assert.deepStrictEqual(K('這個誰選怪怪的，哥特 push，哥特 pull'), [['誰選', 'session', '誰選', 'left'], ['哥特', 'git', '哥特', 'left']]);
  // kept to (changed, or a doubt whose guess is what was taught), other marks, words not taught: nothing
  assert.deepStrictEqual(K('這個⟦誰選→session⟧和⟦單原→單元⟧，⟦哥特｜git⟧'), []);
  assert.deepStrictEqual(K('沒有要改的'), []);
  // longest first; one character heard is not looked for
  assert.deepStrictEqual(K('誰選擇', [{ heard: '誰選', meant: 'session' }, { heard: '誰選擇', meant: '篩選' }]), [['誰選擇', '篩選', '誰選擇', 'left']]);
  assert.deepStrictEqual(K('不要動', [{ heard: '不', meant: '補' }]), []);
  // nothing taught or given; a text holding the stand-ins' characters is not looked into outside its marks
  assert.deepStrictEqual([K('誰選', []), V.notKept('誰選'), K('誰選' + String.fromCharCode(0xE001)), K('⟦誰選→篩選⟧' + String.fromCharCode(0xE001))], [[], [], [], [['誰選', 'session', '篩選', 'changed']]]);
  // a word written with letters: whole words only (review 2026-12-08: get → git found "getting"); the case as taught
  const en = [{ heard: 'get', meant: 'git' }, { heard: 'Crown', meant: 'cron' }];
  assert.deepStrictEqual(K('getting together, Crowned, crown', en), []);
  assert.deepStrictEqual(K('跑get指令、Crown 一下、get2', en), [['get', 'git', 'get', 'left'], ['Crown', 'cron', 'Crown', 'left']]);
  // a meant already there that holds a word heard is not that word left (cron → crontab: "crontab" is not cron left)
  assert.deepStrictEqual(K('crontab 跑一下', [{ heard: 'cron', meant: 'crontab' }]), []);
  assert.deepStrictEqual(K('設定檔開一下', [{ heard: '設定', meant: '設定檔' }]), []);
  assert.deepStrictEqual(K('設定檔開一下，設定也是', [{ heard: '設定', meant: '設定檔' }]), [['設定', '設定檔', '設定', 'left']]);
  assert.deepStrictEqual(K('session-board 的誰選'), [['誰選', 'session', '誰選', 'left']]);
  // longest first holds for one kept aside as well (review 2026-12-08: a meant kept first hid a longer word heard)
  assert.deepStrictEqual(K('crontab job 跑', [{ heard: 'cron', meant: 'crontab' }, { heard: 'crontab job', meant: 'cronjob' }]), [['crontab job', 'cronjob', 'crontab job', 'left']]);
  assert.deepStrictEqual(K('設定檔', [{ heard: '設定', meant: '設定檔' }, { heard: '設定檔', meant: '組態檔' }]), [['設定檔', '組態檔', '設定檔', 'left']]);
  // each word and what it became once
  assert.deepStrictEqual(K('⟦誰選→篩選⟧和⟦誰選→篩選⟧，⟦誰選→選擇⟧'), [['誰選', 'session', '篩選', 'changed'], ['誰選', 'session', '選擇', 'changed']]);
  // the case the only difference: kept to, as the page reads it (review 2026-12-08); a mark with nothing after the arrow: left
  assert.deepStrictEqual(K('⟦誰選→Session⟧、⟦哥特｜GIT⟧'), []);
  assert.deepStrictEqual(K('這個⟦誰選→⟧'), [['誰選', 'session', '誰選', 'left']]);
  // more than 128 taught: the first 128 as given (the newest), not the longest 128
  const many = Array.from({ length: 128 }, (_, i) => ({ heard: '詞' + String(i).padStart(3, '0'), meant: 'w' + i }));
  many.push({ heard: '很長很長的一個詞', meant: 'long' });
  assert.deepStrictEqual(K('詞000 和很長很長的一個詞', many), [['詞000', 'w0', '詞000', 'left']]);
});


test('a text holding a stand-in anywhere is not looked into outside the marks, not only the part holding it (review 2026-12-08)', () => {
  assert.deepStrictEqual(V.notKept('誰選⟦別詞→x⟧\uE001', [{ heard: '誰選', meant: 'session' }]), []);
});

test('a correction of one character on both sides is not offered (asked 2026-12-08, narrowed 2026-12-10)', () => {
  assert.deepStrictEqual(V.edits('我的書', '我得書'), [], 'one for one: not offered');
  assert.deepStrictEqual(V.edits('a b', 'x b'), []);
  assert.deepStrictEqual(V.edits('幫我開版', '幫我開看板頁'), [{ heard: '版', meant: '看板頁' }], 'one heard, more meant: offered');
  assert.deepStrictEqual(V.edits('幫我開刊版', '幫我開板'), [{ heard: '刊版', meant: '板' }], 'more heard, one meant: offered');
  assert.deepStrictEqual(V.edits('打給賴好嗎', '打給LINE好嗎'), [{ heard: '賴', meant: 'LINE' }], 'one heard for a name in letters: still offered');
  assert.deepStrictEqual(V.edits('哥特 push', 'git push'), [{ heard: '哥特', meant: 'git' }]);
});
