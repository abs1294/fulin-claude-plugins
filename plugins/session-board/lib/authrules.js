'use strict';
// Authorizations remembered (asked 2026-12-08: 改模式不是個好做法，應該是你要記得我的授權啊). A step the auto mode
// classifier stopped is authorized in words (the card's 「本次授權」; 「永久授權」 keeps it and authorizes this once too); remembered, it is given to the classifier of the
// board's own conversations from then on, as a rule of Claude Code's settings: autoMode.allow, with "$defaults" kept
// first so its own rules stay. Given with --settings - the only place besides the user's own settings file and the
// managed one where Claude Code reads it: a project's .claude/settings*.json is ignored for this (read in claude.exe,
// 2026-12-02). Measured 2026-12-08 on 2.1.337: a force push read from a TODO file was stopped without the rule, and let
// through with it (one run each).
// A terminal's conversation reads only the user's settings file: not written from here.
// Kept in the board's settings (lib/config.js value/setValue), key authRules: [{id, text, cwd, at}]; cwd '' = every folder.
const crypto = require('crypto');

// MAX_ALL: what the rules of one folder may come to together, the --settings value being one argument of the command
// line - Windows takes 32767 characters for all of it, and a spawn past that fails at once (ENAMETOOLONG, review
// 2026-12-08: 100 rules of 600 characters would have stopped every board conversation in their reach from starting)
const KEY = 'authRules', MAX = 100, MAX_TEXT = 600, MAX_ALL = 12000;
// The folder compared as written however (/ or \, a slash at its end), the root kept as it is ('/' is no ''); its case
// told apart except on Windows, whose folders are one whatever the case (a Mac's volume may tell them apart - review 2026-12-08)
// A drive's root keeps its slash too: C: alone is where that drive's current folder is, not its root (review 2026-12-08).
const norm = (p) => {
  let s = String(p || '').replace(/\\/g, '/');
  const t = s.replace(/\/+$/, ''); s = !t && s ? '/' : /^[A-Za-z]:$/.test(t) && t !== s ? t + '/' : t;
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
// what one rule takes on the command line: written as JSON (a " or \ is two characters), then quoted for Windows (each "
// and \ of that once more) - a sentence full of quotes takes far more than its length (review 2026-12-08)
const wide = (t) => { const j = JSON.stringify(String(t)); return j.length + (j.match(/["\\]/g) || []).length + 1; };
const sizeOf = (r) => wide(r.cwd ? r.text + '（只限資料夾 ' + r.cwd + '）' : r.text);   // as forCwd writes it
const okRule = (r) => r && typeof r === 'object' && typeof r.id === 'string' && typeof r.text === 'string' && r.text.trim() && typeof (r.cwd || '') === 'string';

function list(value) {
  let v = []; try { v = value(KEY, []); } catch (e) {}
  return Array.isArray(v) ? v.filter(okRule).map((r) => ({ id: r.id, text: r.text, cwd: r.cwd || '', at: Number(r.at) || 0 })) : [];
}
// what the classifier of a conversation in this folder is given: the text, and the folder when it is one folder's
function forCwd(value, cwd) {
  const here = norm(cwd);
  return list(value).filter((r) => !r.cwd || (here && norm(r.cwd) === here)).map((r) => (r.cwd ? r.text + '（只限資料夾 ' + r.cwd + '）' : r.text));
}
// -> the --settings value, or '' (nothing remembered for it)
// Past MAX_ALL (rules kept from before the limit, or written into the settings by hand): the newest that fit, so the
// conversation still starts - how many were left out told (chat.js _start says so in the conversation).
// -> { kept: [text], dropped: n }
function fitRules(rules) {
  const kept = []; let n = 0, i = (rules || []).length - 1;
  for (; i >= 0; i--) { const t = String(rules[i]); n += wide(t); if (n > MAX_ALL) break; kept.unshift(t); }
  return { kept, dropped: i + 1 };
}
// Where that happens, for 設定 →「記住的授權」 to say so where it stays in sight (review 2026-12-08: said only in the
// conversation, it was gone at the next redraw): -> [{cwd ('' = a folder with no rules of its own), dropped, total}]
function overLimit(value) {
  const all = list(value), seen = new Set(), out = [];
  for (const cwd of [''].concat(all.filter((r) => r.cwd).map((r) => r.cwd))) {
    const k = norm(cwd); if (seen.has(k)) continue; seen.add(k);
    const rules = forCwd(value, cwd), f = fitRules(rules);
    if (f.dropped) out.push({ cwd, dropped: f.dropped, total: rules.length });
    // those of every folder too long by themselves: that one said, not again for each folder (review 2026-12-08)
    if (!cwd && f.dropped) return out;
  }
  return out;
}
function settingsArg(rules) {
  const { kept } = fitRules(rules);
  return kept.length ? JSON.stringify({ autoMode: { allow: ['$defaults'].concat(kept) } }) : '';
}
function add(value, setValue, o = {}) {
  const text = String(o.text || '').replace(/\s+/g, ' ').trim(), cwd = String(o.cwd || '').trim();
  if (text.length < 4) return { ok: false, error: '授權的內容太短：寫出是什麼動作、對象是誰' };
  if (text.length > MAX_TEXT) return { ok: false, error: '授權的內容太長（最多 ' + MAX_TEXT + ' 字）' };
  if (/^\$/.test(text)) return { ok: false, error: '授權的內容不能用 $ 開頭' };
  const all = list(value);
  const same = all.find((r) => r.text === text && norm(r.cwd) === norm(cwd));
  if (same) return { ok: true, rule: same, rules: all, again: true };
  if (all.length >= MAX) return { ok: false, error: '記住的授權已經有 ' + MAX + ' 條，先到設定刪掉用不到的' };
  const rule = { id: crypto.randomBytes(6).toString('hex'), text, cwd, at: Date.now() };
  // (what a conversation would be given at most with it: every folder's, and those of this folder - or, for one of every
  // folder, of the folder that has the most)
  const by = new Map(); let reach = sizeOf(rule);
  for (const r of all) { if (!r.cwd) reach += sizeOf(r); else { const k = norm(r.cwd); by.set(k, (by.get(k) || 0) + sizeOf(r)); } }
  reach += cwd ? by.get(norm(cwd)) || 0 : Math.max(0, ...by.values());
  if (reach > MAX_ALL) return { ok: false, error: '記住的授權加起來太長了（一個資料夾最多約 ' + MAX_ALL + ' 字），先到設定刪掉用不到的' };
  const next = all.concat([rule]);
  if (!setValue(KEY, next)) return { ok: false, error: '存不進看板的設定' };
  return { ok: true, rule, rules: next };
}
function remove(value, setValue, id) {
  const all = list(value), next = all.filter((r) => r.id !== id);
  if (next.length === all.length) return { ok: false, error: '找不到這條授權（可能已經刪掉了）' };
  if (!setValue(KEY, next)) return { ok: false, error: '存不進看板的設定' };
  return { ok: true, rules: next };
}

module.exports = { KEY, MAX, MAX_ALL, list, forCwd, fitRules, overLimit, settingsArg, wide, add, remove, norm };
