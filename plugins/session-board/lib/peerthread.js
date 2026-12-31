'use strict';
// Everything two conversations said to each other, in one place (asked 2026-12-31: 往來集中看). What one of them wrote or
// was given is in its own transcript, both ways, so one transcript is enough for Claude Code's own messages
// (lib/history.js peerIn, peerOut); the board's (lib/collabrelay.js) are in its records, for any provider, with what
// became of each. The records keep the latest thousand: an older one is read from the transcript.
const H = require('./history');
const Relay = require('./collabrelay');

const CAP = 64 * 1024 * 1024;   // read back from the end at most: it is read on the server's one thread
const MAX = 300;
const MARKS = ['SendMessage', 'board_send_message', '"peer"', 'cross-session-message'].map((x) => Buffer.from(x));
const same = (a, b) => Relay.cleanText(a).replace(/\s+/g, ' ') === Relay.cleanText(b).replace(/\s+/g, ' ');

// What the answer to a send says became of it: refused - by whoever refused it, a hook of yours among them - is not sent, and
// one that was only put in the queue is not known to have arrived (its record would say; it has none, or is asked first)
function outcome(b) {
  let t = (typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('') : '').trim(), rid = Relay.tagIn(t);
  t = Relay.untag(t);
  let no = b.is_error === true ? t : '';
  if (!no && /^\{/.test(t) && /"success"\s*:\s*false/.test(t)) { try { const j = JSON.parse(t); if (j && j.success === false) no = String(j.message || '沒有說原因'); } catch (e) {} }
  if (b.is_error === true || no) return { rid, state: 'failed', note: (no.startsWith(Relay.NOT_SENT) ? no.slice(Relay.NOT_SENT.length) : no).slice(0, 300) };
  return /訊息已排隊|已交給看板轉交|^已交給 /.test(t) ? { rid, state: 'unknown', note: '當時還在排隊，之後的紀錄已經不在' } : { rid, state: 'sent', note: '' };
}

// file: the transcript of the conversation asked from ('' none: another provider's); hide: the parts it went back from;
// log: what the board wrote down of another provider's; full: the records dropped their oldest;
// id: its id; other: {id ('' not known), names: the names it goes or went by}; records: Relay.between
// others: this conversation's records with anybody else (Relay.notWith) - another may have gone by the same name
// -> {items: [{at, dir: out | in, text, state: sent | queued | failed | unknown (nothing says whether it arrived), note}], cut: older ones were not read}
function thread(o) {
  const names = new Set((o.other.names || []).filter(Boolean)), id8 = String(o.other.id || '').slice(0, 8).toLowerCase();
  const isOther = (n0) => { const n = Relay.nameIn(n0), l = n.toLowerCase(); return !!n && (names.has(n) || names.has(n0) || (!!id8 && (l.endsWith('-' + id8) || l === id8 || (l.length === 36 && l.startsWith(id8))))); };
  const records = o.records || [], byId = new Set(records.map((r) => r.id));
  const items = records.map((r) => ({ at: r.at, dir: r.fromSessionId === o.id ? 'out' : 'in', text: r.text, state: r.state === 'delivered' ? 'sent' : r.state, note: r.note || '' }));
  // what is known to have been with somebody else is not of these two, whatever name is on it
  const others = o.others || [], notThem = new Set(others.map((r) => r.id));
  const near = (r, ts, text) => r.fromSessionId === o.id && Math.abs(r.at - ts) < 120000 && same(r.text, text);
  // Is this send in the records already, as what became of it there? Its answer names its record; one refused at the door has
  // none. (answers from before 2027-01-01 name none: by the words and the time, of those refused only what could not be
  // delivered had a record)
  const kept = (was, ts, text) => (was.rid ? byId.has(was.rid) || notThem.has(was.rid)
    : was.state === 'failed' ? was.note.startsWith('送不到 ') && records.some((r) => r.state === 'failed' && near(r, ts, text)) : records.some((r) => near(r, ts, text)) || others.some((r) => near(r, ts, text)));
  const out = (was, ts, text) => items.push({ at: ts, dir: 'out', text, state: was.state, note: was.note });
  let cut = false;
  if (o.file) {
    const subs = new Set(), answers = new Map(), hide = o.hide || [];
    const why = H.eachLineBackward(o.file, o.cap || CAP, (line, at) => {
      if (hide.some((r) => at >= r[0] && at < r[1])) return true;
      // (an answer that a message failed, or went to a subagent, names neither tool: every short answer is read)
      const answer = line.length < 32768 && line.indexOf('tool_result') >= 0;
      if (!answer && !MARKS.some((m) => line.indexOf(m) >= 0)) return true;
      let e; try { e = JSON.parse(line.toString('utf8')); } catch (x) { return true; }
      if (H.subLine(e)) return true;
      const ts = Date.parse(e.timestamp) || 0, content = e.message && e.message.content;
      const blocks = Array.isArray(content) ? content : typeof content === 'string' ? [{ type: 'text', text: content }] : [];
      H.noteSubs(e, subs);
      const pin = H.peerIn(e);
      if (pin) { if (!pin.sub && !byId.has(pin.relayId) && !notThem.has(pin.relayId) && isOther(pin.name)) items.push({ at: ts, dir: 'in', text: pin.text, state: 'sent', note: '' }); return true; }
      if (e.type === 'user') for (const b of blocks) {
        if (b && b.type === 'tool_result') answers.set(String(b.tool_use_id || ''), outcome(b));
        const got = b && b.type === 'text' ? Relay.unwrap(b.text) : null;
        if (got && !byId.has(got.relayId) && !notThem.has(got.relayId) && isOther(got.name)) items.push({ at: ts, dir: 'in', text: got.text, state: 'sent', note: '' });
      }
      if (e.type === 'assistant') for (const b of blocks) {
        const own = b && b.type === 'tool_use' && !!Relay.sentBy(b.name, b.input), it = H.peerOut(b, subs); if (!it || it.sub) continue;
        H.peerNamed(it, o.file); if (!isOther(it.to)) continue;
        const was = answers.get(String(b.id || '')) || { state: 'unknown', note: '傳的那一步沒有結果' };
        if (!(own && kept(was, ts, it.text))) out(was, ts, it.text);
      }
      return items.length < (o.max || MAX) * 2;
    });
    cut = why === 'cap' || why === 'stopped';
  }
  // Another provider's: what the board wrote down of it itself (its latest messages), for those the records dropped
  for (const x of o.log || []) {
    const got = x.role === 'user' ? Relay.unwrap(x.text) : null;
    if (got && !byId.has(got.relayId) && !notThem.has(got.relayId) && isOther(got.name)) items.push({ at: x.ts || 0, dir: 'in', text: got.text, state: 'sent', note: '' });
    if (x.role !== 'tool' || !x.peer || !isOther(x.peer.to)) continue;
    const was = outcome({ is_error: !!x.toolFailed, content: String(x.detail || '') }), ts = x.ts || 0;
    if (x.peer.open) Object.assign(was, { state: 'unknown', note: '傳的那一步沒有結果' });   // (its turn ended before the step did)
    if (!kept(was, ts, x.peer.text)) out(was, ts, x.peer.text);
  }
  if (o.log && o.full) cut = true;
  items.sort((a, b) => a.at - b.at);
  const max = o.max || MAX;
  return { items: items.slice(-max), cut: cut || items.length > max };
}

module.exports = { thread };
