'use strict';
// Notifications on your phone (asked 2026-11-28: "do it - but not while I am at the computer"). A conversation that
// comes to wait for you is told to the phones you switched this on for - only when nobody has touched this computer's
// keyboard or mouse for a while (AWAY_MS): at the computer, the board and its Windows notification are in front of you.
//
// Web Push, written with Node's own crypto (the board has no packages): the phone's browser gives an address at its
// push service (Google's, Apple's, Mozilla's) and two keys; what is sent there is encrypted for that phone alone
// (RFC 8291, aes128gcm) - the push service passes on bytes it cannot read - and signed with this board's own key pair
// (VAPID, RFC 8292), made once and kept in ~/.claude/session-board/push.json with the phones' subscriptions.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FILE = path.join(os.homedir(), '.claude', 'session-board', 'push.json');
const AWAY_MS = 2 * 60000;
// Only the push services of the browsers that have them: an address given to the board is fetched by it, so it is
// never just any address (a page with the key could otherwise make the board call anywhere)
const HOSTS = /(^|\.)(googleapis\.com|push\.apple\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/i;

const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function load(file = FILE) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (e) { return {}; } }
function save(j, file = FILE) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(j, null, 1)); fs.renameSync(tmp, file); }

// The board's own key pair, made the first time: {publicKey: base64url of the 65-byte point, jwk}
function vapid(file = FILE) {
  const j = load(file);
  if (j.vapid && j.vapid.publicKey && j.vapid.jwk && j.vapid.jwk.d) return j.vapid;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' }), pub = publicKey.export({ format: 'jwk' });
  j.vapid = { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), jwk };
  save(j, file); return j.vapid;
}

// A subscription the page gives: {endpoint, keys: {p256dh, auth}} -> the cleaned one, or {error}
function clean(sub) {
  let u; try { u = new URL(String(sub && sub.endpoint)); } catch (e) { return { error: '收不到這支手機的通知位址' }; }
  if (u.protocol !== 'https:' || !HOSTS.test(u.hostname)) return { error: '這個通知位址不是瀏覽器的推播服務' };
  const k = (sub && sub.keys) || {}, p = unb64u(k.p256dh), a = unb64u(k.auth);
  if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return { error: '這支手機給的金鑰不對' };
  try { const e = crypto.createECDH('prime256v1'); e.generateKeys(); e.computeSecret(p); } catch (x) { return { error: '這支手機給的金鑰不對' }; }   // (a point not on the curve: refused here, not when sending)
  return { endpoint: u.href, keys: { p256dh: b64u(p), auth: b64u(a) } };
}

// RFC 8291: the message encrypted for one subscription -> the body to send
function encrypt(payload, sub, o = {}) {
  const ua = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1'); if (o.asPrivate) ecdh.setPrivateKey(o.asPrivate); else ecdh.generateKeys();
  const as = ecdh.getPublicKey(), secret = ecdh.computeSecret(ua);
  const ikm = hmac(hmac(auth, secret), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as, Buffer.from([1])]));
  const salt = o.salt || crypto.randomBytes(16), prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = as.length;
  return Buffer.concat([head, as, body]);
}

// RFC 8292: who is sending, signed with the board's key, for the push service at this address
function authHeader(endpoint, v, now = Date.now()) {
  const enc = (o) => b64u(JSON.stringify(o));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:session-board@example.com' };
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc(claims);
  const key = crypto.createPrivateKey({ key: v.jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + unsigned + '.' + b64u(sig) + ', k=' + v.publicKey;
}

// One message to one phone -> {ok, status, gone} (gone: the push service says the subscription is no more)
async function send(sub, message, o = {}) {
  const v = o.vapid || vapid(o.file);
  const body = encrypt(JSON.stringify(message), sub);
  let r; try {
    r = await (o.fetch || fetch)(sub.endpoint, { method: 'POST', redirect: 'error', headers: { TTL: '3600', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: authHeader(sub.endpoint, v) }, body, signal: AbortSignal.timeout(15000) });
  } catch (e) { return { ok: false, status: 0, why: String((e && e.message) || e).slice(0, 120) }; }
  return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 };
}

// How long nobody has touched this computer, in ms; null when it cannot be told (a read Windows says failed: -1, so
// null - review 2026-11-28: its zero was taken for the time since the computer started, and you as away)
const IDLE_PS = 'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public static class SbIdle{[StructLayout(LayoutKind.Sequential)]struct L{public uint s;public uint t;}[DllImport("user32.dll")]static extern bool GetLastInputInfo(ref L l);public static long Ms(){L l=new L();l.s=8;if(!GetLastInputInfo(ref l))return -1;return (long)(uint)((uint)Environment.TickCount-l.t);}}\';[SbIdle]::Ms()';
function idleMs(run = execFile, platform = process.platform) {
  return new Promise((resolve) => {
    const done = (fn) => (err, out) => { if (err) return resolve(null); const v = fn(String(out || '')); resolve(Number.isFinite(v) && v >= 0 ? v : null); };
    if (platform === 'win32') run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', IDLE_PS], { windowsHide: true, timeout: 15000 }, done((s) => Number(s.trim())));
    else if (platform === 'darwin') run('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, done((s) => { const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(s); return m ? Number(m[1]) / 1e6 : NaN; }));
    else resolve(null);
  });
}

// Which conversations to tell of, and when (review 2026-11-28, twice over: keyed by the session and the time of its
// state, one told of was told again when that time moved on while it still waited - a turn done, then its process put
// away a quarter of an hour later; and those come to wait in the board's first twenty seconds were taken as waiting
// from before it started). Now by the session alone, from the time it comes to wait until it stops waiting:
//   - waiting from before the board started (its state older than the board): never told of
//   - you at the computer at a look (keyboard or mouse in the last ACTIVE_MS): come while you were there - not told of,
//     even after you leave (the board and the Windows notification were in front of you)
//   - away AWAY_MS or more: told, once; in between (just stepped away): left for the next look
//   - no phone switched on: nothing kept to tell later (the first phone would get a heap of old ones)
//   - how long nobody has touched the computer not to be had on Windows or a Mac (it should be): not told - "not while I
//     am at the computer" comes first; on a system that has no way to tell at all: told
//   - stopped on a step to authorize while it goes on working: told HOLD_MS after, or as soon as it ends - it may well do the
//     step another way meanwhile, and then nothing waits for you (2026-12-22)
const ACTIVE_MS = 30000, HOLD_MS = 120000;
const shown = (s) => !s.hidden && !s.programHidden && !s.headless;
class Pusher {
  constructor(o = {}) {
    this.file = o.file || FILE; this.idle = o.idle || (() => idleMs()); this.sendOne = o.send || ((sub, m) => send(sub, m, { vapid: vapid(this.file) }));
    this.canTell = o.canTell !== undefined ? o.canTell : ['win32', 'darwin'].includes(process.platform);
    this.startAt = o.startAt || Date.now(); this.seen = new Set(); this.due = new Map(); this.from = new Map(); this.busy = false; this.log = []; this.lastIdle = null;
  }
  publicKey() { return vapid(this.file).publicKey; }
  subs() { return (load(this.file).subs || []).filter((s) => s && s.endpoint); }
  add(sub, name, now = Date.now()) {
    const c = clean(sub); if (c.error) return c;
    const j = load(this.file); j.subs = (j.subs || []).filter((s) => s.endpoint !== c.endpoint);
    const s = Object.assign({ id: crypto.randomBytes(6).toString('hex'), name: String(name || '').slice(0, 60) || '手機', at: now }, c); j.subs.push(s); save(j, this.file);
    return { ok: true, id: s.id };
  }
  remove(id) { const j = load(this.file); const before = (j.subs || []).length; j.subs = (j.subs || []).filter((s) => s.id !== id); save(j, this.file); return { ok: j.subs.length < before }; }
  async sendAll(message, only) {
    const out = [];
    for (const s of this.subs()) {
      if (only && s.id !== only) continue;
      let r; try { r = await this.sendOne(s, message); } catch (e) { r = { ok: false, status: 0, why: String((e && e.message) || e).slice(0, 120) }; }   // (one phone's trouble is not the others')
      out.push(Object.assign({ id: s.id, name: s.name }, r));
      if (r.gone) this.remove(s.id);
    }
    return out;
  }
  async tick(list, now = Date.now()) {
    // (all that wait are followed - one hidden and shown again is not new; told only of what the list shows: not hidden by
    // you, not left off by the settings - the secretary's, a folder not listed - review 2026-11-28 - not in the background)
    const waiting = new Map(list.filter((s) => s.group === 'yours').map((s) => [s.sessionId, s]));
    const phones = this.subs().length;
    for (const [id, s] of waiting) if (!this.seen.has(id)) { this.seen.add(id); this.from.set(id, now); if ((s.since || 0) >= this.startAt && phones && shown(s)) this.due.set(id, s); }
    for (const [id, s] of waiting) if (this.due.has(id) && !shown(s)) this.due.delete(id);
    for (const id of [...this.seen]) if (!waiting.has(id)) { this.seen.delete(id); this.due.delete(id); this.from.delete(id); }
    for (const [id, s] of this.due) this.due.set(id, waiting.get(id) || s);   // (told as it is now: its name may have changed)
    if (!phones) this.due.clear();
    if (!this.due.size || this.busy) return { sent: 0, why: !this.due.size ? (phones ? 'nothing new' : 'no phone') : 'busy' };
    const held = (k) => { const s = this.due.get(k); return !!s.blocked && s.status !== 'idle' && now - (this.from.get(k) || 0) < HOLD_MS; };
    if ([...this.due.keys()].every(held)) return { sent: 0, why: 'still at work' };
    this.busy = true;
    try {
      const weighed = [...this.due.keys()].filter((k) => !held(k));   // (what comes in while the computer is asked is the next look's)
      const idle = await this.idle(); this.lastIdle = { at: now, ms: idle };
      if (idle === null && this.canTell) return { sent: 0, why: 'cannot tell if you are at the computer' };
      if (idle !== null && idle < ACTIVE_MS) { for (const k of weighed) this.due.delete(k); return { sent: 0, why: 'at the computer when it came', idle }; }
      if (idle !== null && idle < AWAY_MS) return { sent: 0, why: 'just stepped away', idle };
      const all = weighed.filter((k) => this.due.has(k)).map((k) => this.due.get(k)); for (const k of weighed) this.due.delete(k);
      // (a few at once: one each; more: one saying how many, to the board's list)
      const msgs = all.length <= 3 ? all.map((s) => ({ title: require('./sessions').ownTitle(s) || s.folder || 'Session 看板', body: (s.status === 'waiting' ? '在等你回應' : s.blocked ? '有一步被擋下，等你授權' : '做完了，等你看') + (s.folder ? ' · ' + s.folder : ''), sid: s.sessionId }))
        : [{ title: 'Session 看板', body: all.length + ' 個對話在等你', sid: '' }];
      let sent = 0; for (const m of msgs) { const r = await this.sendAll(m); sent += r.filter((x) => x.ok).length; this.log.unshift({ at: now, title: m.title, results: r.map((x) => ({ name: x.name, ok: x.ok, status: x.status })) }); }
      this.log.length = Math.min(this.log.length, 20);
      return { sent, idle };
    } finally { this.busy = false; }
  }
}

module.exports = { Pusher, vapid, clean, encrypt, authHeader, send, idleMs, AWAY_MS, ACTIVE_MS, HOLD_MS, FILE, b64u, unb64u };
