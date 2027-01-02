#!/usr/bin/env node
// What Gemini's CLI used on this computer, every conversation of it (the war room counted the board's own only, 2026-12-24):
// out of its own logs ($GEMINI_CLI_HOME or the home folder, .gemini/tmp/<project>/chats/session-*.jsonl; a subagent's under
// chats/<conversation>/), a public file a month:
//   ~/.claude/usage-data/gemini/<yyyy-mm>.json   {v:1, at, month, turns, noTokens, tokens, in, cached, out, reason, runs,
//                                                 sessions: [[id, project folder, '', tokens, turns, last(ms), noTokens], ...]}
//   month: local time, by when each reply was made. tokens: in + out (cached is part of in, reason - its thinking - part of out;
//   what its tools' results put in is in too). turns: messages sent, not commands (/word; a message that begins with a path is one sent) nor what the program itself says;
//   noTokens: those no reply with a count came for (stopped before, or failed). A subagent's tokens are its conversation's.
// Gemini clears its conversations away itself (30 days, unless told otherwise): what was counted of them stays.
// No conversation text, no price in money.
//   node gemini-usage.js --refresh   brings it up to date and prints one line {ok, at, files, read, error?}
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { num, ymOf, walk, collect, main, dirOf, addCall, split } = require('./lib-tool-usage');
const FIELDS = ['in', 'cached', 'out', 'reason'];
const homeOf = () => path.join(path.resolve(os.homedir(), process.env.GEMINI_CLI_HOME || ''), '.gemini');
const chatOf = (p) => p.replace(/\\/g, '/').split('/chats/').pop().split('/');   // [file], or [conversation, file]: a subagent's

// Every message there is, as it was last written down: a reply is written again with its tokens, and again with each tool it
// called. One taken back (a rewind) was still used. The kept list of an older version, or put in whole, reads the same.
function messagesOf(text, on) {
  const one = (j) => {
    if (!j || typeof j !== 'object') return;
    for (const l of [j.messages, j.$set && j.$set.messages]) if (Array.isArray(l)) l.forEach(one);
    if (typeof j.id === 'string' && typeof j.type === 'string') on(j); else if (j.sessionId) on(j);
  };
  let whole = null; if (/^\s*\{\s*\n/.test(text)) try { whole = JSON.parse(text); } catch (e) {}
  if (whole) one(whole); else for (const l of text.split('\n')) if (l.trim()) { let j; try { j = JSON.parse(l); } catch (e) { continue; } one(j); }
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x === 'string' ? x : (x && x.text) || '')).join('') : (c && c.text) || '').trim();
// (a picture alone is a message too)
const isAsked = (m) => { const t = textOf(m.content); return t ? !/^(?:\/[\w:.-]+(?:\s|$)|\?\s*$|<session_context>|<hook_context>)/.test(t) : Array.isArray(m.content) && m.content.some((x) => x && (x.inlineData || x.fileData)); };

function readRun(file, size) {
  const at = chatOf(file), sub = at.length > 1, months = {}, all = new Map(); let id = sub ? at[0] : '', dir = '', last = 0;
  messagesOf(fs.readFileSync(file).subarray(0, size).toString('utf8'), (m) => {
    if (m.sessionId && !m.type) { if (!id) id = String(m.sessionId); return; }
    const was = all.get(m.id), ts = Date.parse(m.timestamp); if (!(ts > 0)) return;
    all.set(m.id, { ts: was ? was.ts : ts, type: m.type, asked: !sub && m.type === 'user' && isAsked(m), t: m.tokens || (was && was.t) || null, model: m.model || (was && was.model) || '' });
  });
  if (!id) return null;
  try { dir = path.win32.basename(fs.readFileSync(path.join(file.slice(0, file.replace(/\\/g, '/').lastIndexOf('/chats/')), '.project_root'), 'utf8').trim()).slice(0, 120); } catch (e) {}
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = { turns: 0, noTokens: 0, in: 0, cached: 0, out: 0, reason: 0, last: 0 }); m.last = Math.max(m.last, ts); last = Math.max(last, ts); return m; };
  let open = 0; const stat = {};
  for (const x of all.values()) {
    if (x.asked) { if (open) month(open).noTokens++; open = x.ts; month(x.ts).turns++; continue; }
    if (x.type !== 'gemini' || !x.t) continue;
    const m = month(x.ts), t = x.t, out = num(t.output) + num(t.thoughts); open = 0;
    m.out += out; m.reason += num(t.thoughts); m.cached += num(t.cached); const input = Math.max(num(t.input) + num(t.tool), num(t.total) - out); m.in += input;
    addCall(m, x.ts, String(x.model).slice(0, 80), sub ? '?' : '', Object.assign({ out }, split(input, t.cached, 0))); if (!sub && input) stat.context = input;
  }
  if (open) month(open).noTokens++;
  return { id, dir, src: '', last, months, stat };
}

const TOOL = { name: 'gemini', v: 2, fields: FIELDS, read: readRun, isSub: (key) => key.includes('/'),
  // (by the name of the file, not the project's folder: Gemini renames that. An old .json continued becomes a .jsonl, both stay: the one that goes on is read)
  files: (home = homeOf()) => {
    const by = new Map(); let ps = []; try { ps = fs.readdirSync(path.join(home, 'tmp')); } catch (e) {}
    for (const p of ps) for (const f of walk(path.join(home, 'tmp', p, 'chats'), /\.jsonl?$/)) { const k = chatOf(f).join('/').replace(/\.jsonl?$/, ''); if (!by.has(k) || f.endsWith('l')) by.set(k, f); }
    return [...by];
  },
  // The other way to the same figure (tool-check.js): the total Gemini itself gives with each reply
  recount: (lines, whole) => {
    const by = new Map(); let last = 0;
    const one = (j) => { for (const l of [j.messages, j.$set && j.$set.messages]) if (Array.isArray(l)) l.forEach((m) => m && one(m)); if (j.id && j.tokens) { by.set(j.id, j.tokens); last = Math.max(last, Date.parse(j.timestamp) || 0); } };
    let bad = false; for (const l of lines('"tokens"')) try { one(JSON.parse(l)); } catch (e) { bad = true; }
    if (bad && !by.size) try { one(JSON.parse(whole())); } catch (e) {}   // an older version's: one file, over many lines
    return { last, sum: { tokens: [...by.values()].reduce((n, t) => n + (t.total > 0 ? t.total : num(t.input) + num(t.tool) + num(t.output) + num(t.thoughts)), 0) } };
  } };
const refresh = (o) => collect(TOOL, o);

if (require.main === module) main('gemini-usage.js', refresh, '--refresh');   // (the word has to be in this file: session-board 0.96.0 to 0.97.1 knows by it that this can be asked)
module.exports = { refresh, readRun, TOOL, DIR: dirOf('gemini') };
