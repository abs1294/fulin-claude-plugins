'use strict';
// Is the inbox a session registered (messagingSocketPath in ~/.claude/sessions/<pid>.json) still there? Its pid being alive
// does not say so: a process that is killed leaves its entry behind, and the system gives its number to another program in
// time. Taken for open, one that is closed was not woken, and the message went to nobody (2026-12-23 and 12-24: the name was
// right, "No agent named … is reachable"). Knocked at and left at once; nothing is sent.
const net = require('net');
const GONE = new Set(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK']);
// -> true only when nobody is there for certain (no path registered, no answer in time, anything else: not known, false)
function inboxGone(p, ms = 600) {
  if (typeof p !== 'string' || !p) return Promise.resolve(false);
  return new Promise((done) => {
    let s = null; const end = (v) => { clearTimeout(t); if (s) s.destroy(); done(v); }, t = setTimeout(() => end(false), ms);
    try { s = net.connect(p); } catch (e) { return end(false); }
    s.on('connect', () => end(false)); s.on('error', (e) => end(GONE.has(e.code)));
  });
}
// Of these entries, the ids of the sessions that are there (an id with two entries, one of them left behind: there). One
// begun a moment ago may not listen yet: there, all the same (starting: true) - or not until it listens (false: the hook,
// which waits for it)
const YOUNG_MS = 15000;
async function present(entries, starting = true, now = Date.now()) {
  const gone = await Promise.all(entries.map((r) => (starting && now - r.startedAt < YOUNG_MS ? false : inboxGone(r.messagingSocketPath))));
  return new Set(entries.filter((r, i) => !gone[i]).map((r) => r.sessionId));
}
module.exports = { inboxGone, present };
