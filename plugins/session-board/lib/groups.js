'use strict';
// The groups of the left column's list (asked 2026-12-28): made and named by you, each with the folders whose
// conversations go into it by themselves. Kept by the board (config sideGroups), so a phone shows the same ones.
//   { groups: [{ id, name, folders: [path] }], of: { <session id>: <group id>, or '' = you took it out of every group } }
// Where a conversation is: where you put it; else where the one it carries on from is (handed to another provider);
// else the group its folder was given to; else none. Your own choice is always first, so a folder never takes one back.
const crypto = require('crypto');
const path = require('path');

const MAX_GROUPS = 30, MAX_NAME = 30, MAX_FOLDERS = 100, MAX_OF = 3000;
const SID = /^[0-9a-f-]{8,64}$/i;

// A folder as it is compared: a worktree Claude Code made of a project counts as that project; case, the kind of slash
// and one at the end do not matter
const folderKey = (p) => String(p || '').replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/i, '').replace(/[\\/]+/g, '/').replace(/(.)\/$/, '$1').toLowerCase();
const cleanName = (n) => String(n === undefined || n === null ? '' : n).replace(/\s+/g, ' ').trim();
const bad = (error, status = 400) => ({ ok: false, status, error });

// what is stored, whatever is there -> the shape above
function read(v) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {}, seen = new Set(), groups = [];
  for (const g of Array.isArray(o.groups) ? o.groups : []) {
    if (!g || typeof g.id !== 'string' || !g.id || typeof g.name !== 'string' || seen.has(g.id)) continue;
    seen.add(g.id); groups.push({ id: g.id, name: g.name, folders: (Array.isArray(g.folders) ? g.folders : []).filter((f) => typeof f === 'string' && f) });
  }
  const of = {};
  if (o.of && typeof o.of === 'object' && !Array.isArray(o.of)) for (const [sid, id] of Object.entries(o.of)) if (SID.test(sid) && (id === '' || seen.has(id))) of[sid] = id;
  return { groups, of };
}

// written down as the newest; past MAX_OF the oldest go
function place(of, sids, to) {
  for (const x of sids) { delete of[x]; of[x] = to; }
  const ks = Object.keys(of); for (const k of ks.slice(0, Math.max(0, ks.length - MAX_OF))) delete of[k];
}

// where you put it, or the one it carries on from; null: neither was put anywhere
function putAt(state, sid, parentOf) {
  let at = sid;
  for (let i = 0; at && i < 20; i++) { if (Object.prototype.hasOwnProperty.call(state.of, at)) return state.of[at]; at = parentOf ? parentOf(at) : ''; }
  return null;
}

// -> a function: (session id, its folder, parentOf) -> [group id or '', put there by you?]
function placer(state) {
  const byFolder = new Map();
  for (const g of state.groups) for (const f of g.folders) byFolder.set(folderKey(f), g.id);
  return (sid, cwd, parentOf) => {
    const put = putAt(state, sid, parentOf); if (put !== null) return [put, true];
    return [cwd ? byFolder.get(folderKey(cwd)) || '' : '', false];
  };
}

function checkName(state, name, but) {
  if (typeof name !== 'string') return '群組要有名字';
  const n = cleanName(name);
  if (!n) return '群組要有名字';
  if ([...n].length > MAX_NAME) return '群組名字最多 ' + MAX_NAME + ' 個字';
  if (state.groups.some((g) => g.id !== but && g.name.toLowerCase() === n.toLowerCase())) return '已經有叫「' + n + '」的群組';
  return '';
}
// a folder's name made a group's: cut to the length, and a number after it when there is one of that name
function fitName(state, name) {
  const n = cleanName(name) || '群組';
  for (let i = 1; ; i++) { const tail = i > 1 ? ' ' + i : '', v = cleanName([...n].slice(0, MAX_NAME - tail.length).join('')) + tail; if (!checkName(state, v)) return v; }
}
function checkFolders(state, folders, but) {
  if (!Array.isArray(folders) || folders.length > MAX_FOLDERS || !folders.every((f) => typeof f === 'string' && f.length <= 400 && (path.win32.isAbsolute(f) || path.posix.isAbsolute(f)))) return '資料夾要是完整路徑的清單';
  for (const f of folders) { const g = state.groups.find((x) => x.id !== but && x.folders.some((y) => folderKey(y) === folderKey(f))); if (g) return '這個資料夾已經屬於「' + g.name + '」：' + f; }
  return '';
}
const uniq = (folders) => { const seen = new Set(); return folders.filter((f) => { const k = folderKey(f); if (seen.has(k)) return false; seen.add(k); return true; }); };

// One change -> { ok, state, ids } (the whole new state; nothing is changed in the one given), or { ok: false, status, error }
//   add   groups: [{ name, folders }] all or none, sids: put into the first one; fit: true = names taken from folders, made to fit
//   set   id, name and / or folders
//   del   id: the group goes, its conversations go back to where they are without it - none is closed or deleted
//   order ids: every group once
//   put   sids, to: a group's id, or '' for none
function change(was, body) {
  const s = read(was), b = body && typeof body === 'object' ? body : {}, state = { groups: s.groups.map((g) => Object.assign({}, g)), of: Object.assign({}, s.of) };
  const sids = b.sids === undefined ? [] : b.sids;
  if (!Array.isArray(sids) || sids.length > 500 || !sids.every((x) => typeof x === 'string' && SID.test(x))) return bad('對話的清單不對');
  const put = (to) => place(state.of, sids, to);
  const at = () => state.groups.find((g) => g.id === b.id);
  const gone = () => bad('這個群組已經不在了', 404);
  if (b.op === 'add') {
    if (!Array.isArray(b.groups) || !b.groups.length) return bad('沒有要新增的群組');
    if (state.groups.length + b.groups.length > MAX_GROUPS) return bad('最多 ' + MAX_GROUPS + ' 個群組');
    const ids = [];
    for (const g of b.groups) {
      const folders = (g && g.folders) || [], given = g && g.name, name = b.fit === true && typeof given === 'string' ? fitName(state, given) : given, why = checkName(state, name) || checkFolders(state, folders);
      if (why) return bad(why);
      const id = 'g' + crypto.randomBytes(5).toString('hex'); ids.push(id);
      state.groups.push({ id, name: cleanName(name), folders: uniq(folders) });
    }
    if (sids.length) put(ids[0]);
    return { ok: true, state, ids };
  }
  if (b.op === 'set') {
    const g = at(); if (!g) return gone();
    const why = (b.name !== undefined && checkName(state, b.name, g.id)) || (b.folders !== undefined && checkFolders(state, b.folders, g.id)) || '';
    if (why) return bad(why);
    if (b.name !== undefined) g.name = cleanName(b.name);
    if (b.folders !== undefined) g.folders = uniq(b.folders);
    return { ok: true, state, ids: [g.id] };
  }
  if (b.op === 'del') {
    if (!at()) return gone();
    state.groups = state.groups.filter((g) => g.id !== b.id);
    for (const k of Object.keys(state.of)) if (state.of[k] === b.id) delete state.of[k];
    return { ok: true, state, ids: [] };
  }
  if (b.op === 'order') {
    const ids = b.ids;
    if (!Array.isArray(ids) || ids.length !== state.groups.length || new Set(ids).size !== ids.length || !ids.every((x) => state.groups.some((g) => g.id === x))) return bad('群組剛才在別的地方改過，請再排一次', 409);
    state.groups = ids.map((x) => state.groups.find((g) => g.id === x));
    return { ok: true, state, ids };
  }
  if (b.op === 'put') {
    if (!sids.length) return bad('沒有指定對話');
    if (typeof b.to !== 'string') return bad('要說移到哪個群組');
    if (b.to && !state.groups.some((g) => g.id === b.to)) return gone();
    put(b.to);
    return { ok: true, state, ids: b.to ? [b.to] : [] };
  }
  return bad('不認得的動作');
}

// a conversation goes on under another id (/clear, its first message edited): it stays where you had put it,
// or had put the one it was handed on from (the new id does not know that one)
function move(was, from, to, parentOf) {
  const s = read(was), put = putAt(s, from, parentOf);
  if (put === null) return null;
  place(s.of, [to], put); return s;
}

module.exports = { read, placer, change, move, folderKey, MAX_GROUPS, MAX_NAME };
