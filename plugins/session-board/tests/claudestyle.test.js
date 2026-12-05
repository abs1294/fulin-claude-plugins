'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../lib/claudestyle');

test('a style file is named by its front matter, else by its file name', () => {
  assert.deepStrictEqual(S.front('﻿---\r\nname: "Fulin"\r\ndescription: 結論前置\r\n---\r\n內容'), { name: 'Fulin', description: '結論前置' });
  assert.deepStrictEqual(S.front('沒有 front matter'), {});
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-'));
  try {
    const d = path.join(home, '.claude', 'output-styles'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'plain.md'), '只有內容');
    fs.writeFileSync(path.join(d, 'a.md'), '---\nname: Same\n---\n');
    assert.deepStrictEqual(S.customs('', { home }).map((x) => [x.value, x.where]), [['Same', 'user'], ['plain', 'user']]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the style a conversation gets: yours, then the folder\'s settings, then its local ones; the folder\'s own file first', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-')), cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-w-'));
  try {
    fs.mkdirSync(path.join(home, '.claude', 'output-styles'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.claude', 'output-styles'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'output-styles', 'x.md'), '---\nname: Team\n---\n');
    fs.writeFileSync(path.join(cwd, '.claude', 'output-styles', 'x.md'), '---\nname: Team\n---\n');
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'concise' }));
    let e = S.effective('', { home });
    assert.deepStrictEqual([e.value, e.builtin, e.label, e.from], ['concise', true, '精簡', 'user'], 'a built-in one, whatever its case');
    assert.deepStrictEqual([S.view('', { home }).style.yours, S.view('', { home }).style.value], ['Concise', 'Concise'], 'the select is given the option\'s own spelling (review 2026-12-04, Codex)');
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'CONCISE' }));
    assert.deepStrictEqual([S.view(cwd, { home }).style.value, S.view(cwd, { home }).style.yours, S.view(cwd, { home }).style.from], ['Concise', 'Concise', 'project'], 'the folder\'s, in other capitals: the same one as yours');
    fs.rmSync(path.join(cwd, '.claude', 'settings.json'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'team' }));
    const v = S.view('', { home }).style;
    assert.deepStrictEqual([v.yours, v.options.filter((x) => x.value.toLowerCase() === 'team').length], ['Team', 1], 'one of your own, in other capitals: that one, not a second "missing" option');
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'concise' }));
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ outputStyle: 'Team' }));
    e = S.effective(cwd, { home });
    assert.deepStrictEqual([e.from, e.abs, e.where], ['project', path.join(cwd, '.claude', 'output-styles', 'x.md'), 'project']);
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ outputStyle: 'Gone' }));
    e = S.effective(cwd, { home });
    assert.deepStrictEqual([e.value, e.from, e.missing, e.abs], ['Gone', 'local', true, '']);
    // a settings file that does not read: passed over
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), '{');
    assert.strictEqual(S.effective(cwd, { home }).value, 'Team');
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the reminder as the settings have it; the switch read as Claude Code reads it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-'));
  try {
    assert.deepStrictEqual([S.reminder({ home }).on, S.reminder({ home }).text], [true, ''], 'no settings file: on, its own words');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    for (const [v, on] of [['0', false], ['false', false], ['1', true], ['', true]]) {
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_SILENT_TURN_REMINDER: v } }));
      assert.strictEqual(S.reminder({ home }).on, on, JSON.stringify(v));
    }
    // a settings file that does not exist yet: made, with no copy to keep
    fs.rmSync(path.join(home, '.claude', 'settings.json'));
    const r = S.setReminder({ on: false }, { home });
    assert.deepStrictEqual([r.ok, r.backup, JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))], [true, '', { env: { CLAUDE_CODE_SILENT_TURN_REMINDER: '0' } }]);
    assert.strictEqual(S.setReminder({ on: false }, { home }).same, true, 'nothing changed: not written again');
    // env there but not a set of names: left as it is, nothing written (review 2026-12-04, Codex)
    for (const bad of [['KEEP'], 'x', 3, null]) {
      const t = JSON.stringify({ env: bad, model: 'opus' });
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), t);
      const w = S.setReminder({ on: false }, { home });
      assert.deepStrictEqual([w.ok, fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')], [false, t], JSON.stringify(bad));
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the language (asked 2026-12-05): yours, then the folder\'s; one set that is not offered is shown too; written alone', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-')), cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-style-w-'));
  try {
    assert.deepStrictEqual([S.language('', { home }).value, S.language('', { home }).from], ['', ''], 'no settings: none');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ language: 'Deutsch', model: 'opus' }));
    let l = S.language('', { home });
    assert.deepStrictEqual([l.value, l.from, l.yours, l.options.map((x) => x.value)], ['Deutsch', 'user', 'Deutsch', ['', '繁體中文', '简体中文', 'English', '日本語', 'Deutsch']]);
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ language: '  ' }));
    assert.deepStrictEqual([S.language(cwd, { home }).value, S.language(cwd, { home }).from], ['  ', 'project'], 'spaces only: still a setting (Claude Code does not trim it)');
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ language: 'English' }));
    l = S.view(cwd, { home }).language;
    assert.deepStrictEqual([l.value, l.from, l.yours], ['English', 'local', 'Deutsch']);
    const r = S.setLanguage('繁體中文', { home });
    assert.deepStrictEqual([r.ok, JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))], [true, { language: '繁體中文', model: 'opus' }]);
    assert.strictEqual(S.setLanguage('繁體中文', { home }).same, true, 'nothing changed: not written again');
    for (const bad of [null, 3, 'x'.repeat(S.LANG_MAX + 1), '<x>', 'a\nb', 'a\u007fb', 'a\u0085b', 'a\u202eb', 'a\u200bb', '\nEnglish', 'English\t', '\n', '\t', '\u2028', '\u2028English', 'Eng\u2029lish', '   ']) assert.strictEqual(S.setLanguage(bad, { home }).ok, false, JSON.stringify(bad));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).language, '繁體中文', 'a refused one, a line break alone too, changes nothing (review 2026-12-05, Codex)');
    // one there already that the board would not write: choosing it again is no change, not refused (review 2026-12-05, Codex);
    // and it is not offered
    const long = 'y'.repeat(S.LANG_MAX + 5);
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ language: long, model: 'opus' }));
    assert.deepStrictEqual([S.setLanguage(long, { home }).ok, S.setLanguage(long, { home }).same], [true, true]);
    assert.ok(!S.language('', { home }).options.some((x) => x.value === long));
    // spaces only in the folder's: a setting, as Claude Code reads it (review 2026-12-05)
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ language: '  ' }));
    assert.deepStrictEqual([S.language(cwd, { home }).value, S.language(cwd, { home }).from], ['  ', 'local']);
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ language: '繁體中文', model: 'opus' }));
    assert.strictEqual(S.setLanguage('', { home }).ok, true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')), { model: 'opus' });
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); }
});
