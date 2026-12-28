'use strict';
// Which files a conversation handed over: said by the conversation itself, not guessed from the file's name.
//
// Asked 2026-12-26: an HTML report was listed among the code, and after that was put right a design written in .md would
// still have been. Measured on 12 real conversations: of 139 files a last reply named and the conversation had made, 72
// were code or tests - no rule on names or contents tells what was meant for the reader. So every conversation the board
// runs is told (NOTE) to end its reply with one line per file it hands over, 「交付檔：`path`」, of this turn only; the
// board gathers them over the turns. One it forgot is asked for once (missed, ASK); what you press on a file stands
// above both (marks). A conversation never told - from before this, or in a terminal - is still guessed (looksGiven).
const fs = require('fs');
const path = require('path');
const { NOT_SAID_MID } = require('./history');

const NOTE = '交付檔：這一輪你新做或改過、而且是要交給使用者看或拿去用的檔案（任何格式都算，程式碼也算），在回覆的最後各寫一行「交付檔：`完整路徑`」，一個檔一行；'
  + '改的是之前交付過的檔，寫「交付檔：`完整路徑`（更新）」。只寫這一輪的，之前交付過、這一輪沒動的不要再寫，看板會自己累積。'
  + '這一輪沒有要交付的檔，就整行不寫，也不要寫「交付檔：無」。做事中途用到的檔、順手改的程式碼不算。'
  + '使用者問之前交付過哪些檔時，用一般的清單回答，不用這個格式。';

const BY_BOARD = /^\s*（看板自動送出）/;
const ASK_HEAD = '（看板自動送出）剛才的回覆提到了這一輪做的檔';
const ASK = (files) => ASK_HEAD + '，但沒有寫「交付檔：」那一行：\n' + files.map((f) => '- `' + f + '`').join('\n')
  + '\n是要交給使用者的，只回「交付檔：`完整路徑`」，一個檔一行；都不是的話，只回「這些不是交付檔」。不用重做，也不用重講前面的內容。';
const isAsk = (text) => String(text || '').trimStart().startsWith(ASK_HEAD);
// The question and its answer are between the board and the conversation: not shown (asked 2026-12-27: 「在背景執行就好了」).
// Of a provider's log: the items not to show - the question, and what it said to it up to the next thing said to it. A
// step it did or an error is shown. (Claude's transcript: lib/history.js readHistory, the same rule; live: lib/chat.js _emit)
function unshown(log) {
  const out = new Set(); let on = false;
  for (const x of log || []) { if (!x) continue; if (x.role === 'user') on = isAsk(x.text); if (on && (x.role === 'user' || x.role === 'assistant')) out.add(x); }
  return out;
}

// Whether what was said to a conversation begins a turn: your words, or a schedule's. Not what the board sends in your
// place, nor what Claude Code writes as if said (its own tags, a turn stopped) - a page of HTML you paste is yours.
// (a command run with "!" and nothing said after it begins none either)
const SHELL = /^(?:\s*<bash-(input|stdout|stderr)>[\s\S]*?<\/bash-\1>)+/;
const startsTurn = (text) => { const t = String(text || '').replace(SHELL, '').trim(); return !!t && !BY_BOARD.test(t) && !NOT_SAID_MID.test(t) && !/^\[Request interrupted/.test(t); };

// ── the line itself ──
const LINE = /^\s*(?:>\s*)?(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?交付檔(?:\*\*|__)?\s*[：:]\s*(?:\*\*|__)?\s*(.*)$/;
const pathsOf = (rest) => {
  const s = String(rest).trim(); if (!s) return [];
  const code = [...s.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const link = code.length ? [] : [...s.matchAll(/\[[^\]\n]*\]\(<?([^)>\n]+)>?\)/g)].map((m) => m[1]);
  const bare = code.length || link.length ? [] : s.replace(/（[^（）]*）\s*$/, '').split('、');
  return code.concat(link, bare).map((x) => x.trim().replace(/^["']|["']$/g, '')).filter((x) => x && x.length <= 400 && !/[\n<>|*?]/.test(x) && !/^(無|沒有|none|n\/a)$/i.test(x) && !/^https?:/i.test(x));
};
// Lines in a code block are an example, not a handing over. 「交付檔：」 alone, the files in a list under it, is read too.
// -> [{paths, from, to}] line numbers, to not included
function linesOf(text) {
  const lines = String(text || '').split('\n'), out = []; let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const m = LINE.exec(lines[i]); if (!m) continue;
    if (m[1].trim()) { const paths = pathsOf(m[1]); if (paths.length) out.push({ paths, from: i, to: i + 1 }); continue; }
    let j = i + 1; const paths = [];
    for (; j < lines.length; j++) { const b = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(lines[j]); if (!b) { if (!lines[j].trim() && !paths.length) continue; break; } paths.push(...pathsOf(b[1])); }
    if (paths.length) { out.push({ paths, from: i, to: j }); i = j - 1; }
  }
  return out;
}
const declaredIn = (text) => (String(text || '').includes('交付檔') ? linesOf(text).flatMap((l) => l.paths) : []);
// The reply without the lines that only say again what was handed over before. again: Set of paths as written. A reply
// that would have nothing left is shown whole.
function without(text, again) {
  const drop = linesOf(text).filter((l) => l.paths.every((p) => again.has(p))); if (!drop.length) return text;
  const gone = new Set(); for (const l of drop) for (let i = l.from; i < l.to; i++) gone.add(i);
  const left = String(text).split('\n').filter((x, i) => !gone.has(i)).join('\n').replace(/\s+$/, '');
  return left.trim() ? left : text;
}

// ── a guess, for a conversation that was never told ──
const DOC = /\.(docx?|docm|rtf|xlsx?|xlsm|pptx?|pptm|pdf|csv|tsv|odt|ods|odp|epub|mpp|vsdx|eml|msg)$/i;
const MEDIA = /\.(png|jpe?g|gif|webp|svg|bmp|mp4|m4v|mov|mkv|avi|webm|mp3|wav|m4a|aac|flac|ogg|zip|7z|rar|gz|tgz)$/i;
// Claude's own places and temporary folders - seen from the conversation's folder: one that works in a temporary folder
// has its documents there
const OWN = /[\\/]\.claude[\\/]|[\\/](Temp|tmp)[\\/]|[\\/]\.playwright-mcp[\\/]|^\/tmp\/|^\/private\/(var|tmp)\/|^\/var\/folders\//i;
const keyOf = (p) => { const s = path.normalize(String(p)).replace(/(?<=[^:\\/])[\\/]+$/, ''); return process.platform === 'linux' ? s : s.toLowerCase(); };
const ownPlace = (abs, cwd) => { const c = cwd ? keyOf(cwd) + path.sep : ''; return OWN.test(c && keyOf(abs).startsWith(c) ? path.sep + abs.slice(c.length) : abs); };
const looksGiven = (g, cwd) => g.kind !== 'dir' && (DOC.test(g.abs) || MEDIA.test(g.abs) || !!g.page) && !ownPlace(g.abs, cwd);

// ── over the turns ──
// decl: [{raw, abs, at, id, turn, mtime}], each file already found, any order. turn: when the turn it was said in began.
// A file said again counts as handed over again only when it was written since that turn began; otherwise it stays where
// it was first said, and the later line is one said twice.
// -> {files: Map key -> the one that counts, again: [{ref, raw}]}
const SLACK = 2000;   // (a disk's clock and the transcript's)
function gather(decl) {
  const files = new Map(), again = [];
  for (const d of decl.slice().sort((a, b) => a.at - b.at)) {
    const k = keyOf(d.abs), was = files.get(k);
    if (!was || was.turn === d.turn || d.mtime >= d.turn - SLACK) files.set(k, d); else again.push({ ref: d.id, raw: d.raw });
  }
  return { files, again };
}

// ── what it forgot to say ──
// Documents only, written in this turn, named in its replies and not said to be handed over. A .md or .txt only when it
// was made in this turn: a CHANGELOG touched on the way is not worth a question, nor is a picture (mostly a screenshot
// taken to check something).
// hits: [{abs, kind, page, mtime, born}]   skip: Set of keys - said, asked already, or marked by you
function missed(hits, turnAt, cwd, skip) {
  if (!turnAt) return [];
  const since = turnAt - SLACK, seen = new Set();
  return hits.filter((h) => {
    const k = keyOf(h.abs); if (h.kind === 'dir' || seen.has(k) || skip.has(k) || h.mtime < since || ownPlace(h.abs, cwd)) return false; seen.add(k);
    return DOC.test(h.abs) || !!h.page || (/\.(md|markdown|txt)$/i.test(h.abs) && h.born >= since);
  }).map((h) => h.abs).slice(0, 10);
}

// ── what the board keeps of each conversation: when it was told, what was asked for, what you pressed ──
const KEEP = 2000, ASKED = 200, MARKS = 300;
class Kept {
  constructor(get, set) { this.get = get; this.set = set; this.now = new Map(); }   // now: asked in this run of the board, written down or not
  all() { const v = this.get(); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  of(sid) { const a = this.all(), x = Object.prototype.hasOwnProperty.call(a, sid) ? a[sid] : null, o = x && typeof x === 'object' ? x : {};
    return { told: Number(o.told) || 0, asked: [...new Set((Array.isArray(o.asked) ? o.asked : []).concat(this.now.get(sid) || []))], marks: o.marks && typeof o.marks === 'object' && !Array.isArray(o.marks) ? o.marks : {} }; }
  _put(sid, x) { const a = Object.assign({}, this.all()); delete a[sid]; a[sid] = x; const ks = Object.keys(a); for (const k of ks.slice(0, Math.max(0, ks.length - KEEP))) delete a[k]; this.set(a); }
  told(sid, now = Date.now()) { const x = this.of(sid); if (!x.told) this._put(sid, Object.assign(x, { told: now })); }
  // -> what was asked before, for unasked: it did not go after all
  asked(sid, files) { const x = this.of(sid), was = x.asked, now = was.concat(files.map(keyOf)).slice(-ASKED); this.now.set(sid, now); this._put(sid, Object.assign(x, { asked: now })); return was; }
  unasked(sid, was) { this.now.set(sid, was); const a = this.all(), x = a[sid]; if (x) this._put(sid, Object.assign({}, x, { asked: was })); }
  // on: true 算交付檔, false 不是交付檔
  mark(sid, abs, on, now = Date.now()) { const x = this.of(sid), m = Object.assign({}, x.marks), k = keyOf(abs); delete m[k]; m[k] = { on: !!on, abs, at: now }; const ks = Object.keys(m); for (const o of ks.slice(0, Math.max(0, ks.length - MARKS))) delete m[o]; this._put(sid, Object.assign(x, { marks: m })); }
}

const stat = (abs) => { try { const s = fs.statSync(abs); return { mtime: s.mtimeMs, born: s.birthtimeMs || 0 }; } catch (e) { return null; } };

module.exports = { NOTE, ASK, ASK_HEAD, isAsk, unshown, startsTurn, linesOf, declaredIn, without, looksGiven, ownPlace, gather, missed, keyOf, stat, Kept };
