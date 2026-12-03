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
