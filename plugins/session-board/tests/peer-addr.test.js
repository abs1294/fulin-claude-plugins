'use strict';
// A message sent to an address, not a name (asked 2026-12-21, a picture of it: 其他 session 傳過來會變問號 - drawn with a
// "?" face and 另一個對話). Answering a conversation that wrote to it, Claude Code sends to the address it came from
// (uds:\\.\pipe\LOCAL\cc-msg-…); the message that came from there is in the same transcript, with its name. The name is
// what the message is drawn as sent to - in the transcript read (readHistory) and as it is sent (peerNamed); an address
// no message came from stays nameless, and the address itself is never handed to the page.
const { tmpDir } = require('./_tmp');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const H = require('../lib/history');
const DIR = tmpDir('session-board-peeraddr-');
const SID = '11111111-2222-3333-4444-777777777777';
const A = 'uds:\\\\.\\pipe\\LOCAL\\cc-msg-70c3d2875f61767139997175048d8a40', B = 'uds:\\\\.\\pipe\\LOCAL\\cc-msg-5db3d780df3ed2914aa2aaca7fa6c470';
const t0 = Date.parse('2026-12-21T12:00:00Z'), ts = (n) => new Date(t0 + n * 1000).toISOString();
let u = 0; const id = () => 'u' + (++u);
const peer = (n, from, name, body) => ({ type: 'user', isMeta: true, uuid: id(), sessionId: SID, timestamp: ts(n), origin: { kind: 'peer', from, name, body }, message: { role: 'user', content: 'Another Claude session sent a message:\n<cross-session-message from="' + from + '" from-name="' + name + '">\n' + body + '\n</cross-session-message>' } });
const send = (n, to, text) => ({ type: 'assistant', uuid: id(), sessionId: SID, timestamp: ts(n), message: { id: 'm' + n, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_' + n, name: 'SendMessage', input: { to, message: text, recipient_kind: 'session' } }] } });
const write = (file, lines) => fs.writeFileSync(file, lines.map((x) => JSON.stringify(x)).join('\n') + '\n');
const outs = (file) => (H.readHistory(file, { max: 100 }).items || []).filter((x) => x.role === 'peer' && x.dir === 'out');

test('sent to the address of one that wrote here: drawn as sent to its name', () => {
  const file = path.join(DIR, 'a.jsonl');
  write(file, [
    { type: 'user', uuid: id(), sessionId: SID, timestamp: ts(0), message: { role: 'user', content: '開始' } },
    peer(1, A, 'HJ-46e75691', '想請教日期選單怎麼改'),
    send(2, A, 'Reply about the date picker'),
    send(3, B, 'to an address nothing came from'),
    send(4, 'Supplier_Code-6fb9c6eb', 'to a name'),
  ]);
  const o = outs(file);
  assert.deepStrictEqual(o.map((x) => x.to), ['HJ-46e75691', '', 'Supplier_Code-6fb9c6eb']);
  assert.ok(o.every((x) => !('addr' in x)), 'the address is not handed to the page');
  assert.ok(!JSON.stringify(o).includes('cc-msg'), 'no address anywhere in what is drawn');
});

test('an address not known yet: found once a message from it is written', () => {
  const file = path.join(DIR, 'b.jsonl');
  const lines = [send(1, B, 'first, before anything came from it')];
  write(file, lines);
  assert.deepStrictEqual(outs(file).map((x) => x.to), ['']);
  lines.push(peer(2, B, 'Supplier_Code-c138b920', 'came from it now'));
  write(file, lines);
  assert.deepStrictEqual(outs(file).map((x) => x.to), ['Supplier_Code-c138b920']);
});

test('the line naming it half written when first looked: read whole the next time', () => {
  const file = path.join(DIR, 'd.jsonl');
  const head = JSON.stringify(send(1, A, 'sent before')) + '\n', whole = JSON.stringify(peer(2, A, 'HJ-46e75691', 'x'.repeat(5000))) + '\n';
  fs.writeFileSync(file, head + whole.slice(0, 3000));   // (being written: cut in the middle)
  assert.strictEqual(H.addrName(file, A), '');
  fs.writeFileSync(file, head + whole + JSON.stringify(send(3, A, 'after')) + '\n');
  assert.strictEqual(H.addrName(file, A), 'HJ-46e75691');
});

test('as it is sent (lib/chat.js): the same name', () => {
  const file = path.join(DIR, 'c.jsonl');
  write(file, [peer(1, A, 'HJ-46e75691', 'hello')]);
  const it = H.peerNamed(H.peerOut({ type: 'tool_use', id: 'x', name: 'SendMessage', input: { to: A, message: 'answer' } }), file);
  assert.strictEqual(it.to, 'HJ-46e75691'); assert.ok(!('addr' in it));
  const none = H.peerNamed(H.peerOut({ type: 'tool_use', id: 'y', name: 'SendMessage', input: { to: A, message: 'answer' } }), null);
  assert.strictEqual(none.to, ''); assert.ok(!('addr' in none));   // (no transcript known: nameless, as before)
  const named = H.peerNamed(H.peerOut({ type: 'tool_use', id: 'z', name: 'SendMessage', input: { to: 'odsap-be', message: 'x' } }), file);
  assert.strictEqual(named.to, 'odsap-be');
});
