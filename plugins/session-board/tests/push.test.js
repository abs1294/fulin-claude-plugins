'use strict';
const { tmpDir } = require('./_tmp');   // temporary folders, taken away when this file's tests end
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../lib/push');

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
// the phone's side of RFC 8291, written from the RFC: what the push service hands it, read back
function decrypt(body, uaEcdh, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], as = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const secret = uaEcdh.computeSecret(as), ua = uaEcdh.getPublicKey();
  const ikm = hmac(hmac(auth, secret), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.strictEqual(plain[plain.length - 1], 2, 'the last record ends with 0x02');
  return plain.subarray(0, plain.length - 1).toString();
}
const phone = () => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); const auth = crypto.randomBytes(16); return { e, auth, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: P.b64u(e.getPublicKey()), auth: P.b64u(auth) } } }; };
const tmp = () => path.join(tmpDir('sbpush-'), 'push.json');

test('what is sent is read back by the phone, in Chinese too; nobody else can', () => {
  const a = phone(), msg = JSON.stringify({ title: '報價系統', body: '在等你回應', sid: 'x' });
  const body = P.encrypt(msg, a.sub);
  assert.strictEqual(body.readUInt32BE(16), 4096);
  assert.strictEqual(decrypt(body, a.e, a.auth), msg);
  const b = phone();
  assert.throws(() => decrypt(body, b.e, b.auth));
});

test('the sender is signed with the board key: the signature checks with the public key it names', () => {
  const file = tmp(), v = P.vapid(file);
  assert.deepStrictEqual(P.vapid(file), v, 'made once, then kept');
  const h = P.authHeader('https://fcm.googleapis.com/fcm/send/abc', v, 1700000000000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h); assert.ok(m, h);
  const claims = JSON.parse(P.unb64u(m[2]).toString());
  assert.strictEqual(claims.aud, 'https://fcm.googleapis.com'); assert.strictEqual(claims.exp, 1700000000 + 12 * 3600); assert.match(claims.sub, /^mailto:/);
  const pub = P.unb64u(m[4]); assert.strictEqual(pub.length, 65);
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: P.b64u(pub.subarray(1, 33)), y: P.b64u(pub.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, P.unb64u(m[3])));
});

test('only a browser push service address is taken, with keys of the right size', () => {
  const ok = phone().sub;
  assert.ok(!P.clean(ok).error);
  assert.ok(!P.clean(Object.assign({}, ok, { endpoint: 'https://web.push.apple.com/QK' })).error);
  for (const e of ['http://fcm.googleapis.com/x', 'https://evil.example.com/fcm.googleapis.com', 'https://127.0.0.1/x', 'https://googleapis.com.evil.io/x', 'nonsense']) assert.ok(P.clean(Object.assign({}, ok, { endpoint: e })).error, e);
  assert.ok(P.clean({ endpoint: ok.endpoint, keys: { p256dh: 'AAAA', auth: ok.keys.auth } }).error);
});

test('when a phone is told: away, once per wait, not what you saw at the computer, not what waited before the start', async () => {
  const file = tmp(); let idle = 0; const got = [];
  const p = new P.Pusher({ file, startAt: 10, canTell: true, idle: async () => idle, send: async (sub, m) => { got.push(m.sid || m.body); return { ok: true, status: 201 }; } });
  p.add(phone().sub, 'iPhone');
  const s = (id, since, extra) => Object.assign({ sessionId: id, group: 'yours', since, title: id, folder: 'f', status: 'idle' }, extra);
  const away = P.AWAY_MS + 1000, stepped = P.ACTIVE_MS + 1000;
  // waiting from before the board started: never; come to wait in the first moments after it: told (review: the first look took those as old)
  idle = away; await p.tick([s('old', 1), s('early', 12)]);
  assert.deepStrictEqual(got, ['early']);
  // seen at the computer: not told, not even once you leave
  idle = 5000; await p.tick([s('seen', 20)]); idle = away; await p.tick([s('seen', 20)]);
  assert.deepStrictEqual(got, ['early']);
  // just stepped away: kept for the next look, told once away
  idle = stepped; await p.tick([s('b', 30)]); assert.deepStrictEqual(got, ['early']);
  idle = away; await p.tick([s('b', 30)]); assert.deepStrictEqual(got, ['early', 'b']);
  // still waiting, its time moved on (a turn done, then its process put away: review) - not told again
  await p.tick([s('b', 99)]); await p.tick([s('b', 120, { status: 'waiting' })]); assert.deepStrictEqual(got, ['early', 'b']);
  // stopped waiting, then waiting again later: told again
  await p.tick([Object.assign(s('b', 130), { group: 'running' })]); await p.tick([s('b', 140)]); assert.deepStrictEqual(got, ['early', 'b', 'b']);
  // hidden and headless: never
  await p.tick([s('h', 150, { hidden: true }), s('hl', 150, { headless: true })]); assert.deepStrictEqual(got.length, 3);
  // more than three at once: one saying how many
  got.length = 0; await p.tick([1, 2, 3, 4].map((i) => s('m' + i, 200))); assert.deepStrictEqual(got, ['4 個對話在等你']);
});

test('not knowing whether you are at the computer: not told where it should be known; told where it cannot be', async () => {
  for (const [canTell, want] of [[true, 0], [false, 1]]) {
    const file = tmp(), got = [];
    const p = new P.Pusher({ file, startAt: 1, canTell, idle: async () => null, send: async (sub, m) => { got.push(m); return { ok: true, status: 201 }; } });
    p.add(phone().sub, 'x'); await p.tick([{ sessionId: 'a', group: 'yours', since: 5, title: 'a' }]);
    assert.strictEqual(got.length, want, 'canTell ' + canTell);
  }
});

test('no phone yet: nothing piles up to be sent when the first one comes', async () => {
  const file = tmp(), got = [];
  const p = new P.Pusher({ file, startAt: 1, idle: async () => P.AWAY_MS + 1, send: async (sub, m) => { got.push(m); return { ok: true, status: 201 }; } });
  await p.tick([{ sessionId: 'a', group: 'yours', since: 5 }]);
  p.add(phone().sub, 'x'); await p.tick([{ sessionId: 'a', group: 'yours', since: 5 }]);
  assert.strictEqual(got.length, 0);
});

test('a key that is no point on the curve is refused when given; one phone failing does not stop the others', async () => {
  const bad = phone().sub; const k = P.unb64u(bad.keys.p256dh); k.fill(7, 1); bad.keys.p256dh = P.b64u(k);
  assert.ok(P.clean(bad).error);
  const file = tmp(); const tried = [];
  const p = new P.Pusher({ file, send: async (sub) => { tried.push(sub.endpoint); if (tried.length === 1) throw new Error('boom'); return { ok: true, status: 201 }; } });
  const a = phone().sub, b = phone().sub; b.endpoint = 'https://web.push.apple.com/b'; p.add(a, 'a'); p.add(b, 'b');
  const r = await p.sendAll({ title: 't' });
  assert.deepStrictEqual(r.map((x) => x.ok), [false, true]); assert.strictEqual(tried.length, 2);
  assert.strictEqual(p.publicKey(), P.vapid(file).publicKey, 'the key the page subscribes with is the one that signs');
});

test('a phone the push service says is gone is taken off the list', async () => {
  const file = tmp(); const p = new P.Pusher({ file, send: async () => ({ ok: false, status: 410, gone: true }) });
  p.add(phone().sub, 'old phone'); assert.strictEqual(p.subs().length, 1);
  await p.sendAll({ title: 't', body: 'b' }); assert.strictEqual(p.subs().length, 0);
});

test('how long nobody has touched this computer can be read here (or is said not to be known)', async () => {
  const v = await P.idleMs();
  assert.ok(v === null || (Number.isFinite(v) && v >= 0), String(v));
  if (process.platform === 'win32' || process.platform === 'darwin') assert.notStrictEqual(v, null, 'Windows and macOS can tell');
});

test('what you have typed and not sent is not in a phone\'s notice', async () => {
  const got = [], p = new P.Pusher({ file: tmp(), startAt: 1, idle: async () => P.AWAY_MS + 1, send: async (sub, m) => { got.push(m.title); return { ok: true, status: 201 }; } });
  p.add(phone().sub, 'x'); await p.tick([{ sessionId: 'a', group: 'yours', since: 5, title: '草稿：秘密', ownTitle: '', folder: 'work' }]); assert.deepStrictEqual(got, ['work']);
});
test('only what the list shows: not one the settings leave off (the secretary, a folder not listed); hidden and shown again is not new', async () => {
  const file = tmp(), got = [];
  const p = new P.Pusher({ file, startAt: 1, idle: async () => P.AWAY_MS + 1, send: async (sub, m) => { got.push(m.sid); return { ok: true, status: 201 }; } });
  p.add(phone().sub, 'x');
  await p.tick([{ sessionId: 'sec', group: 'yours', since: 5, programHidden: true }, { sessionId: 'h', group: 'yours', since: 5, hidden: true }]);
  assert.deepStrictEqual(got, []);
  await p.tick([{ sessionId: 'h', group: 'yours', since: 5 }]);
  assert.deepStrictEqual(got, [], 'shown again while still waiting: not a new wait');
});

test('a look that asks the computer while another comes in: what came in is left for the next look', async () => {
  const file = tmp(), got = []; let release; const asked = new Promise((r) => { release = r; });
  const p = new P.Pusher({ file, startAt: 1, idle: async () => { await asked; return 1000; }, send: async (sub, m) => { got.push(m.sid); return { ok: true, status: 201 }; } });
  p.add(phone().sub, 'x');
  const first = p.tick([{ sessionId: 'a', group: 'yours', since: 5 }]);
  await p.tick([{ sessionId: 'a', group: 'yours', since: 5 }, { sessionId: 'y', group: 'yours', since: 6 }]);
  release(); await first;
  assert.ok(!p.due.has('a') && p.due.has('y'), 'a came while you were there; y is the next look\'s');
});

test('Windows saying it could not read the last input is "not known", not "away since the computer started"', async () => {
  const run = (exe, args, o, cb) => cb(null, '-1\r\n');
  assert.strictEqual(await P.idleMs(run, 'win32'), null);
  assert.strictEqual(await P.idleMs((e, a, o, cb) => cb(null, '125000\r\n'), 'win32'), 125000);
  assert.strictEqual(await P.idleMs((e, a, o, cb) => cb(new Error('blocked')), 'win32'), null);
});

test('stopped on a step to authorize while still at work: told after a while or when it ends, not when it got round it', async () => {
  const file = tmp(), got = [];
  const p = new P.Pusher({ file, startAt: 1, idle: async () => P.AWAY_MS + 1, send: async (sub, m) => { got.push(m.sid); return { ok: true, status: 201 }; } });
  p.add(phone().sub, 'x');
  const s = (id, status, group = 'yours') => ({ sessionId: id, group, since: 5, status, blocked: group === 'yours' });
  await p.tick([s('a', 'busy'), s('b', 'busy'), s('c', 'busy'), s('d', 'idle')], 1000); assert.deepStrictEqual(got, ['d'], 'one that has ended: at once');
  await p.tick([s('a', 'busy', 'running'), s('b', 'idle'), s('c', 'busy')], 31000); assert.deepStrictEqual(got, ['d', 'b'], 'a got round it; b ended');
  await p.tick([s('c', 'busy')], 1000 + P.HOLD_MS); assert.deepStrictEqual(got, ['d', 'b', 'c']);
});
