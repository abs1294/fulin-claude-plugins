'use strict';
// Fixed names of sessions: what another conversation reaches a session by (SendMessage, board_send_message), the same
// whatever its title becomes and however often its process is started again. Kept in the board's
// settings as 'sessionCodes': {n: the last number given, codes: {sessionId: name}, old: [names
// that were given before and are one no more]}. Those given before 0.22.0 are in the
// collaborations there were until 2026-12-31 (setting 'collabs', still read for them): of several, the one of a collaboration under way, then the latest.
// Also read by scripts/usage-scan.js and scripts/notify-hook.js, which run on their own: Claude Code writes a session's
// name down as its title, and a fixed name says nothing of what the conversation is about.
// Only what needs no quoting anywhere, and never read as an option (it goes on command lines: --name).
function safeName(v) {
  return String(v || '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Extended_Pictographic}]/gu, '').replace(/[\s"'`$&|<>^%!;:(){}\[\]*?~#\\\/,=@]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

const collabsOf = (value) => { const v = value('collabs', []); return Array.isArray(v) ? v.filter((c) => c && Array.isArray(c.members)).map((c) => Object.assign({}, c, { members: c.members.filter((m) => m && typeof m === 'object') })) : []; };
const once = (value) => { const m = new Map(); return (k, d) => { if (!m.has(k)) m.set(k, value(k, d)); return m.get(k); }; };   // each setting read once
// value: (key, default) -> the setting. -> {n, codes}
function book(value) {
  const v = value('sessionCodes', {}), codes = {}, own = v && v.codes && typeof v.codes === 'object' ? v.codes : {};
  // (read out of the collaborations only while nothing is written down: freeze)
  if (!(v && v.codes)) for (const c of collabsOf(value).sort((a, b) => (a.state === 'active') - (b.state === 'active') || (a.id || 0) - (b.id || 0))) for (const m of c.members) { const n = safeName(m.name); if (n && m.sessionId) codes[m.sessionId] = n; }
  Object.assign(codes, own);
  const seen = new Set();
  for (const sid of Object.keys(codes)) { if (seen.has(codes[sid])) codes[sid] = codes[sid].slice(0, 60) + '-' + sid.slice(0, 8); seen.add(codes[sid]); }
  return { n: v && Number.isInteger(v.n) ? v.n : 0, codes, old: v && Array.isArray(v.old) ? v.old : [] };
}
// Every name that is (or was given as) a fixed name.
function known(value0) { const value = once(value0), b = book(value); return new Set(Object.values(b.codes).concat(b.old, ...collabsOf(value).map((c) => c.members.map((m) => m.name))).filter((x) => typeof x === 'string' && x)); }
// Those of before 0.22.0, written down once: worked out anew each time, they would change when a collaboration ends.
function freeze(value, put) {
  const v = value('sessionCodes', null); if (v && v.codes) return false;
  const b = book(value); if (!Object.keys(b.codes).length) return false;
  put('sessionCodes', Object.assign(b, { old: [...known(value)] }));
  return true;
}
// The fixed name of a conversation: its folder's name and the first 8 of its id (asked 2026-12-01). Worked out, not kept:
// the same every time, unique by the id, and whoever has the name can also find its transcript by those 8.
// '' when its folder is not known.
function fixed(sid, cwd) {
  const id = String(sid || ''), dir = String(cwd || '').replace(/[\\/]+$/, '');
  if (!/^[0-9a-f]{8}/i.test(id) || !String(cwd || '').trim()) return '';
  const base = dir.split(/[\\/]/).pop() || '';
  return (safeName(base).slice(0, 40).replace(/-+$/, '') || 'x') + '-' + id.slice(0, 8).toLowerCase();
}
// A name of this form (what fixed gives, or one left behind: "-old"): those written down are used; older forms are not
// (only of what the board itself wrote down; every form own() below makes: "-<8 hex>", then more of its id, "-old-<8 hex>",
// or a number)
const isFixed = (name) => typeof name === 'string' && /-[0-9a-f]{8}(?:-(?:[0-9a-f]{8}|[0-9a-f]{16}|[0-9a-f]{24}|old-[0-9a-f]{8}|n\d+))*$/.test(name);
// The name for sid, its own: as it is when no other session has it; else with more of its id (8 more each try, up to all
// of it), then with a number - always ending on one that is free (review 2026-12-01: the tries could run out on one taken)
function own(b, sid, name) {
  const taken = new Set(Object.entries(b.codes).filter(([k]) => k !== sid).map(([, v]) => v));
  if (!taken.has(name)) return name;
  const rest = String(sid).replace(/-/g, '').slice(8).toLowerCase();
  // (24 at most - the rest of a usual id; an id of another form, longer, goes on to numbers: every name made stays of the
  // form isFixed knows - review 2026-12-01)
  for (let k = 8; k <= Math.min(rest.length, 24); k += 8) { const n = name + '-' + rest.slice(0, k); if (!/^[0-9a-f]+$/.test(rest.slice(0, k))) break; if (!taken.has(n)) return n; }
  for (let i = 2; ; i++) { const n = name + '-n' + i; if (!taken.has(n)) return n; }
}
// The name written down for a session, when it is of this form ('' none): one that went along with a conversation
// (read through cached: asked for every conversation at every refresh, and every conversation of the board has a name
// written down now - book() itself, read anew each time, took most of a second with some thousands - review 2026-12-01)
// put: given, a store from before 0.22.0 is written down first whoever asks first (as cached itself does - review 2026-12-01)
function kept(value, sid, put) { const n = cached(value, put).codes[sid]; return isFixed(n) ? n : ''; }
// A conversation goes on under another id: its name goes along; the one left behind gets "<name>-old-<its own 8>" (it can
// be opened again, and two of one name would reach either; its own 8 keep one left behind each time apart - review
// 2026-12-01: A to B, then B to C, left A and B both "-old")
function carry(value, put, from, to, name) {
  if (!name || from === to) return '';
  const b = book(value);
  if (b.codes[to] && b.codes[to] !== name) b.old = [...new Set([...b.old, b.codes[to]])];   // (one the new id had: still known - review 2026-12-01)
  b.codes[to] = name; b.codes[from] = own(b, from, name + '-old-' + String(from).slice(0, 8).toLowerCase()); put('sessionCodes', b);
  return name;
}
// A name the board is about to use for a session, written down first: what tells a name of the board's from one of yours
// is only what is written here (titles, command lines) - never how it looks. One written down before in another form
// is kept among the old ones (still known as the board's).
function remember(value, put, sid, name) {
  const b = book(value); if (!name || b.codes[sid] === name) return name;
  // another session has it already (the same folder and the same first 8 of an id): made its own now (own) - never changed
  // afterwards (book's own clash rule would rename one of them later, and whoever had the name would lose it)
  const n = own(b, sid, name); if (b.codes[sid] === n) return n;
  if (b.codes[sid]) b.old = [...new Set([...b.old, b.codes[sid]])];
  b.codes[sid] = n; put('sessionCodes', b);
  return n;
}
// The same, for what asks at every refresh and every process start: read at most once a second, and again at once after
// any change made here. One per settings store (value).
let seen = { at: 0, value: null, codes: {}, known: new Set() };
function cached(value, put) {
  if (seen.value !== value || Date.now() - seen.at > 1000) {
    if (put && seen.value !== value) { try { freeze(value, put); } catch (e) {} }
    seen = { at: Date.now(), value, codes: book(value).codes, known: known(value) };
  }
  return seen;
}
const changed = (f) => (...a) => { try { return f(...a); } finally { seen.at = 0; } };
// What else a session was called by: its names in the collaborations there were (others may still write to it by them)
// (all a member could be reached by then: the name it was given, the ones it was seen under)
const namesOf = (m) => [m.name, safeName(m.name), m.seenName, m.addr, m.actualName].concat(Array.isArray(m.names) ? m.names : []).filter((x) => typeof x === 'string' && x);
const also = (value, sid) => [...new Set(collabsOf(value).flatMap((c) => c.members.filter((m) => m.sessionId === sid).flatMap(namesOf)))];
// The other way: whose a name written down is ('' nobody's, or more than one's)
function whose(value, name) {
  const b = book(value), ids = new Set(Object.keys(b.codes).filter((sid) => b.codes[sid] === name));
  if (!ids.size) for (const c of collabsOf(value)) for (const m of c.members) if (m.sessionId && namesOf(m).includes(name)) ids.add(m.sessionId);
  return ids.size === 1 ? [...ids][0] : '';
}
module.exports = { also, whose, safeName, fixed, isFixed, kept, carry: changed(carry), remember: changed(remember), book, known, cached, freeze: changed(freeze) };
