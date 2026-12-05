'use strict';
// How Claude talks, beside what it is told (the 「Claude 怎麼做事」 panel, asked 2026-12-03): the output style new
// conversations start with, and the reminder Claude Code slips in when a turn has run long without a word to you.
//
// Output style: Claude Code reads "outputStyle" from its settings - yours (~/.claude/settings.json), then the folder's
// .claude/settings.json, then its .claude/settings.local.json, the later winning. The built-in ones are keyed by name
// (read from the installed program, 2.1.334: default, Proactive, Concise, Explanatory, Learning); your own are .md files
// in ~/.claude/output-styles/ or the folder's .claude/output-styles/, named by their front matter's name (else the file
// name). The board changes only yours: the one in ~/.claude/settings.json.
//
// The reminder: env in ~/.claude/settings.json. CLAUDE_CODE_SILENT_TURN_REMINDER "0" turns it off (read by Claude Code
// as a three-way switch: unset = its own default); CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT is the words used instead of
// its own (English) ones. Unset when the board turns it back on or the words are emptied.
//
// The language (asked 2026-12-05): "language" in the same settings, yours then the folder's, the later winning (as
// outputStyle). Read from the installed program, 2.1.334: set, it becomes the instruction "# Language / Always respond in
// <it>. ..." with no 'unless the user writes in another' - and the titles Claude Code makes are written in it ("Write the
// title in <it>"). It is also the language of Claude Code's own dictation (/voice), which knows en es fr ja de pt it ko
// hi id ru pl tr nl uk el cs da sv no only: any other falls back to English there. Unset = the user's own language.
//
// Written the way lib/modeldefault.js writes that file: a copy first, only the keys changed, a link kept a link.
const fs = require('fs');
const os = require('os');
const path = require('path');
const MD = require('./modeldefault');

const BUILTIN = [
  { value: 'default', label: '預設', description: 'Claude Code 原本的說話方式' },
  { value: 'Concise', label: '精簡', description: '結果先講，不鋪陳、不轉播過程' },
  { value: 'Proactive', label: '主動', description: '直接動手、少打斷你、少做計畫' },
  { value: 'Explanatory', label: '解說', description: '邊做邊說明為什麼這樣做、這個專案的慣例' },
  { value: 'Learning', label: '教學', description: '停下來請你自己寫一小段程式練習' },
];
const ON = 'CLAUDE_CODE_SILENT_TURN_REMINDER', TEXT = 'CLAUDE_CODE_SILENT_TURN_REMINDER_TEXT';
// Claude Code's own words (2.1.334), shown for what is used when you set none
const DEFAULT_TEXT = "The user hasn't heard from you in a while. As you continue, keep them updated when there's something to tell — a finding, a change of plan.";
const PRESET = '使用者一段時間沒收到你的訊息了。用繁體中文簡短說明你正在做什麼，然後繼續。';
const TEXT_MAX = 600;
// the languages offered (any other one already set is shown too); '' = not set
const LANGS = [
  { value: '', label: '不指定', description: '跟著你說的語言回答' },
  { value: '繁體中文', label: '繁體中文', description: '' },
  { value: '简体中文', label: '简体中文', description: '' },
  { value: 'English', label: 'English', description: '' },
  { value: '日本語', label: '日本語', description: '' },
];
const LANG_MAX = 40;
const STYLE_MAX = 64 * 1024;   // a style file read for its name is read this far

const HOME = () => os.homedir();
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch (e) { return null; } };

// the front matter of a style file -> {name, description}
function front(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''));
  const out = {};
  if (m) for (const l of m[1].split(/\r?\n/)) { const k = /^(name|description)\s*:\s*(.*)$/.exec(l); if (k) out[k[1]] = k[2].trim().replace(/^(["'])(.*)\1$/, '$2'); }
  return out;
}

// your own styles: [{value, label, description, abs, where:'user'|'project'}] - the folder's first (the same name there
// is the one a conversation there gets: HYPOTHESIS, as for the other things a folder has of its own)
function customs(cwd, o = {}) {
  const home = o.home || HOME(), out = [], seen = new Set();
  const dirs = (cwd ? [[path.join(cwd, '.claude', 'output-styles'), 'project']] : []).concat([[path.join(home, '.claude', 'output-styles'), 'user']]);
  for (const [dir, where] of dirs) {
    let names = []; try { names = fs.readdirSync(dir).filter((n) => /\.md$/i.test(n)).sort(); } catch (e) { continue; }
    for (const n of names) {
      const abs = path.join(dir, n);
      let text = ''; try { const fd = fs.openSync(abs, 'r'); try { const b = Buffer.alloc(STYLE_MAX); text = b.subarray(0, fs.readSync(fd, b, 0, STYLE_MAX, 0)).toString('utf8'); } finally { fs.closeSync(fd); } } catch (e) { continue; }
      const f = front(text), value = f.name || n.replace(/\.md$/i, '');
      if (!value || seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      out.push({ value, label: value, description: f.description || '', abs, where });
    }
  }
  return out;
}

// the outputStyle a conversation in cwd ('' = anywhere: yours) starts with -> {value, from:'user'|'project'|'local'|''}
function chosen(cwd, o = {}) {
  const home = o.home || HOME();
  const chain = [[path.join(home, '.claude', 'settings.json'), 'user']].concat(cwd ? [[path.join(cwd, '.claude', 'settings.json'), 'project'], [path.join(cwd, '.claude', 'settings.local.json'), 'local']] : []);
  let value = 'default', from = '';
  for (const [f, where] of chain) { const j = readJson(f); if (j && typeof j.outputStyle === 'string' && j.outputStyle.trim()) { value = j.outputStyle.trim(); from = where; } }
  return { value, from };
}

// what is used, and what it is -> {value, from, builtin, label, description, abs (your own one's file) , missing}
function effective(cwd, o = {}) {
  const c = chosen(cwd, o), low = c.value.toLowerCase();
  const b = BUILTIN.find((x) => x.value.toLowerCase() === low);
  if (b) return Object.assign({}, c, { builtin: true, label: b.label, description: b.description, abs: '' });
  const all = customs(cwd, o), mine = all.find((x) => x.value === c.value) || all.find((x) => x.value.toLowerCase() === low);
  if (mine) return Object.assign({}, c, { builtin: false, label: mine.label, description: mine.description, abs: mine.abs, where: mine.where });
  // set to a name nothing here has (a plugin's style, or one removed): said as it is
  return Object.assign({}, c, { builtin: false, label: c.value, description: '', abs: '', missing: true });
}

// the reminder, as your settings have it -> {on, text, preset, defaultText}
function reminder(o = {}) {
  const r = MD.read(o.home), env = r.ok && r.json.env && typeof r.json.env === 'object' ? r.json.env : {};
  const v = env[ON] == null ? '' : String(env[ON]).trim().toLowerCase();
  return { on: !['0', 'false', 'no', 'off'].includes(v), text: typeof env[TEXT] === 'string' ? env[TEXT] : '', preset: PRESET, defaultText: DEFAULT_TEXT, readable: r.ok, error: r.ok ? '' : r.error };
}

// a name the board writes: not too long, nor < >, and nothing that is no plain space yet is taken away by trimming or
// unseen - control characters (C0, DEL, C1), format ones (direction marks, zero-width) and the line and paragraph
// separators (review 2026-12-05, Codex: each kind let a refused name through as trimmed). Only spaces are trimmed.
const LANG_BAD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u;
const langOk = (v) => typeof v === 'string' && v === v.trim() && v.length <= LANG_MAX && !LANG_BAD.test(v);
// the language a conversation in cwd ('' = anywhere: yours) is told to answer in -> {value ('' = none), from}
function langChosen(cwd, o = {}) {
  const home = o.home || HOME();
  const chain = [[path.join(home, '.claude', 'settings.json'), 'user']].concat(cwd ? [[path.join(cwd, '.claude', 'settings.json'), 'project'], [path.join(cwd, '.claude', 'settings.local.json'), 'local']] : []);
  let value = '', from = '';
  // any string there is a setting, as Claude Code reads it (`language || null`, not trimmed - review 2026-12-05): spaces
  // only are a setting of no name, said as such. (A later '' over an earlier one: taken as clearing it - HYPOTHESIS, from
  // the settings being merged later-wins.)
  for (const [f, where] of chain) { const j = readJson(f); if (j && typeof j.language === 'string') { value = j.language; from = where; } }
  return { value, from };
}
function language(cwd, o = {}) {
  const c = langChosen(cwd, o), yours = langChosen('', o).value;
  const options = LANGS.map((x) => Object.assign({}, x));
  // one already set and not offered: shown, if it is one the board would write (else choosing it again would be refused -
  // review 2026-12-05, Codex)
  for (const v of [yours, c.value]) if (v && langOk(v) && !options.some((x) => x.value === v)) options.push({ value: v, label: v, description: '' });
  return Object.assign({ yours, options }, c);
}

// everything the panel shows for a folder ('' = the global view)
function view(cwd, o = {}) {
  const eff = effective(cwd, o);
  const options = BUILTIN.map((x) => Object.assign({}, x, { custom: false })).concat(customs('', o).map((x) => ({ value: x.value, label: x.label, description: x.description, custom: true })));
  // a name written in other capitals is the same one (Claude Code matches them either way: effective) - the select is
  // given the option's own spelling, or it would show 預設 for "concise" (review 2026-12-04, Codex)
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const canon = (v) => ((options.find((x) => x.value === v) || options.find((x) => same(x.value, v)) || {}).value) || v;
  if (!options.some((x) => same(x.value, eff.value)) && eff.from === 'user') options.push({ value: eff.value, label: eff.value, description: '（找不到這個口吻的檔）', custom: true, missing: true });
  // yours: what ~/.claude/settings.json says, which is what the select changes
  const yours = canon(chosen('', o).value);
  // value and yours both in the options' own spelling, so the page compares them as they are
  return { style: Object.assign({ yours, options }, eff, { value: canon(eff.value) }), reminder: reminder(o), language: language(cwd, o) };
}

// change yours. value: a built-in one, or one of your own (in ~/.claude/output-styles) -> {ok, backup} | {ok:false, error}
function setStyle(value, o = {}) {
  const v = typeof value === 'string' ? value.trim() : '';
  const ok = BUILTIN.some((x) => x.value === v) || customs('', o).some((x) => x.value === v);
  if (!ok) return { ok: false, error: '沒有這個口吻：' + v };
  const r = MD.read(o.home); if (!r.ok) return { ok: false, error: r.error };
  const j = r.json;
  if (v === 'default') { if (!('outputStyle' in j)) return { ok: true, backup: '', same: true }; delete j.outputStyle; }
  else { if (j.outputStyle === v) return { ok: true, backup: '', same: true }; j.outputStyle = v; }
  return MD.save(r, j, o.now);
}

// change yours: a language's name ('' = not set: the key taken out) -> {ok, backup} | {ok:false, error}
function setLanguage(value, o = {}) {
  if (typeof value !== 'string') return { ok: false, error: 'value 要是文字' };
  const r = MD.read(o.home); if (!r.ok) return { ok: false, error: r.error };
  const j = r.json;
  // the one there already, as it is: nothing to write, whatever it is (review 2026-12-05, Codex)
  if (value !== '' && j.language === value) return { ok: true, backup: '', same: true };
  // checked before the spaces are trimmed: a line break or tab at an end is refused, not trimmed away - nor, alone, taken for
  // 不指定 (review 2026-12-05, Codex)
  const bad = { ok: false, error: '語言要是一個名稱（例如 繁體中文、English），' + LANG_MAX + ' 字以內' };
  if (LANG_BAD.test(value)) return bad;
  const v = value.trim();
  // 不指定 is '' only: spaces alone are refused, as a line break alone is (review 2026-12-05)
  if (!v && value !== '') return bad;
  if (!v) { if (!('language' in j)) return { ok: true, backup: '', same: true }; delete j.language; }
  else { if (j.language === v) return { ok: true, backup: '', same: true }; if (!langOk(v)) return bad; j.language = v; }
  return MD.save(r, j, o.now);
}

// {on?, text?} -> {ok, backup} | {ok:false, error}. text '' = Claude Code's own words
function setReminder(x = {}, o = {}) {
  if (x.on !== undefined && typeof x.on !== 'boolean') return { ok: false, error: 'on 要是 true 或 false' };
  if (x.text !== undefined && typeof x.text !== 'string') return { ok: false, error: 'text 要是文字' };
  const text = x.text === undefined ? undefined : x.text.replace(/\r\n/g, '\n').trim();
  if (text !== undefined && text.length > TEXT_MAX) return { ok: false, error: '提醒的字太長（上限 ' + TEXT_MAX + ' 字）' };
  if (x.on === undefined && text === undefined) return { ok: false, error: '沒有要改的' };
  const r = MD.read(o.home); if (!r.ok) return { ok: false, error: r.error };
  const j = r.json, had = j.env && typeof j.env === 'object' && !Array.isArray(j.env);
  // env there but not a set of names (a list, a word): not replaced - only the reminder's two names are the board's
  // to change (review 2026-12-04, Codex)
  if (Object.prototype.hasOwnProperty.call(j, 'env') && !had) return { ok: false, error: '~/.claude/settings.json 的 env 不是「名稱: 值」的格式，看板不改它；請先手動修正' };
  const env = had ? Object.assign({}, j.env) : {};
  const before = JSON.stringify(env);
  if (x.on === false) env[ON] = '0'; else if (x.on === true) delete env[ON];
  if (text !== undefined) { if (text) env[TEXT] = text; else delete env[TEXT]; }
  if (JSON.stringify(env) === before) return { ok: true, backup: '', same: true };
  if (Object.keys(env).length) j.env = env; else if (had) delete j.env;
  return MD.save(r, j, o.now);
}

module.exports = { BUILTIN, ON, TEXT, DEFAULT_TEXT, PRESET, TEXT_MAX, LANGS, LANG_MAX, langOk, front, customs, chosen, effective, reminder, langChosen, language, view, setStyle, setReminder, setLanguage };
