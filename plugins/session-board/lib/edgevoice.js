'use strict';
// The secretary's voice with no key, in any browser (asked 2026-12-31: 「我就是要聽到曉臻啊，你不要管我用哪一種瀏覽器」).
// Edge has Microsoft's natural voices for free and Chrome has not. So the Edge that is on this computer reads it: the real
// one, in the background with no window, with a page of this file open in it. The sound comes out of this computer, so it
// is for a page opened on this computer; another device needs the key (lib/azurevoice.js) or its own voice.
// Measured 2026-12-31, Windows, Edge 159: some 2 seconds from nothing to the first word; closed when not used for a while.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const VOICES = { 'zh-TW-HsiaoChenNeural': 'HsiaoChen|曉臻', 'zh-TW-HsiaoYuNeural': 'HsiaoYu|曉雨', 'zh-TW-YunJheNeural': 'YunJhe|雲哲' };
const MAX = 1000;
const WHERE = () => (process.platform === 'win32' ? [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  : process.platform === 'darwin' ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : []);

// Runs in that Edge: asks for what to do, one answer at a time. The board gone: it is silent
function box() {
  const post = (o) => fetch('did', { method: 'POST', body: JSON.stringify(o) }), all = () => speechSynthesis.getVoices(); let now = 0;
  const read = async (m) => {
    now = m.id; const is = (v) => new RegExp(m.voice).test(v.name + ' ' + v.voiceURI) && /natural/i.test(v.name + v.voiceURI);
    for (let i = 0; i < 50 && !all().some(is); i++) await new Promise((r) => setTimeout(r, 100));
    const voice = all().find(is); if (!voice) return post({ id: m.id, error: '這台電腦的 Edge 沒有這個聲音' });
    for (const t of m.lines) {   // (a line at a time: a long one over the network stops half way)
      if (now !== m.id) return;
      const why = await new Promise((r) => { const u = window.u = new SpeechSynthesisUtterance(t); u.voice = voice; u.lang = voice.lang; u.rate = m.rate; u.onend = () => r(''); u.onerror = (e) => r(e.error || 'error'); speechSynthesis.speak(u); });
      if (now !== m.id) return; if (why) return post({ id: m.id, error: '這台電腦的 Edge 唸不出來（' + why + '）' });
    }
    post({ id: m.id });
  };
  (async () => { for (;;) { let m; try { m = await (await fetch('next')).json(); } catch (e) { m = { bye: 1 }; } if (m.hush || m.bye) { now = 0; speechSynthesis.cancel(); } if (m.bye) return window.close(); if (m.id) read(m); } })();
}

class EdgeVoice {
  constructor(dir, o = {}) {
    this.dir = dir; this.spawn = o.spawn || require('child_process').spawn; this.where = o.where || WHERE; this.idle = o.idle || 120000; this.wait = o.wait || 15000;
    this.child = this.server = this.next = this.now = null; this.todo = []; this.n = 0; this.last = this.left = Promise.resolve(); this.closed = false; this.quit = () => this.stop();
  }
  exe() { return this.where().find((f) => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } }) || ''; }
  can() { return !this.closed && !!this.exe(); }

  tell(m) { this.todo.push(m); this.give(); }
  give() { if (!this.next || !this.todo.length) return; const res = this.next, m = this.todo.shift(); this.next = null; res.end(JSON.stringify(m)); if (this.now && m.id === this.now.id) this.now.taken(); }
  rest() { clearTimeout(this.timer); this.timer = setTimeout(() => { if (this.now) this.rest(); else this.stop(); }, this.idle); if (this.timer.unref) this.timer.unref(); }

  // Started, so that the answer does not wait for it. Nothing when it runs already
  warm() {
    if (!this.can()) return Promise.resolve(false); this.rest(); if (this.up) return this.up;
    const key = '/' + crypto.randomBytes(16).toString('hex') + '/';
    const server = this.server = http.createServer((req, res) => {
      if (!req.url.startsWith(key) || req.headers.host !== '127.0.0.1:' + server.address().port) { res.statusCode = 404; return res.end(); }
      const what = req.url.slice(key.length); res.setHeader('cache-control', 'no-store');
      if (what === 'next') { this.next = res; res.on('close', () => { if (this.next === res) this.next = null; }); return this.give(); }
      if (what === 'did' && req.method === 'POST') { let b = ''; req.on('data', (d) => { b = (b + d).slice(0, 2000); }); return req.on('end', () => { res.end(); let m; try { m = JSON.parse(b); } catch (e) { return; } if (m && this.now && m.id === this.now.id) this.now.end(m.error ? String(m.error).slice(0, 200) : ''); }); }
      res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<!doctype html><title>小秘書的聲音</title><script>(' + box + ')()</script>');
    });
    return (this.up = this.left.then(() => new Promise((done) => {   // (the one before has ended: two are not to share the folder)
      if (this.server !== server) return done(false); this.never = done;
      server.on('error', () => { this.gone(server); done(false); });
      server.listen(0, '127.0.0.1', () => {
        if (this.server !== server) return done(false);
        try {
          fs.mkdirSync(this.dir, { recursive: true });
          const c = this.child = this.spawn(this.exe(), ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + this.dir, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', 'http://127.0.0.1:' + server.address().port + key], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });   // (the pipe, not used: Edge closes itself when it breaks, so none is left when the board is ended hard)
          for (const x of (c.stdio || []).slice(3)) if (x) { x.on('error', () => {}); x.resume(); }
          c.on('error', () => this.gone(server)); c.on('exit', () => this.gone(server)); process.once('exit', this.quit); done(true);
        } catch (e) { this.gone(server); done(false); }
      });
    })));
  }

  // Said to its end: { ok: true }. gone: an AbortSignal - the one who asked does not want it any more. One after the other
  say(text, voice, rate, gone) {
    if (!Object.hasOwn(VOICES, voice)) return Promise.resolve({ ok: false, status: 400, error: '沒有這個聲音' });
    text = String(text || '').trim(); if (!text || text.length > MAX) return Promise.resolve({ ok: false, status: 400, error: '沒有內容，或太長' });
    rate = Math.min(2, Math.max(0.5, Number(rate) || 1));
    const p = this.last.then(() => this.one(text, voice, rate, gone)); this.last = p.catch(() => {}); return p;
  }
  async one(text, voice, rate, gone) {
    const no = (error) => ({ ok: false, status: 502, error }); if (gone && gone.aborted) return no('不用唸了');
    if (!(await this.warm())) return no('這台電腦的 Edge 打不開'); if (gone && gone.aborted) return no('不用唸了');
    const lines = (text.match(/[^。！？!?；\n]+[。！？!?；]*/g) || [text]).flatMap((x) => x.trim().match(/[\s\S]{1,100}/g) || []);
    return new Promise((done) => {
      const id = ++this.n; let t = 0; const off = () => { const i = this.todo.findIndex((m) => m.id === id); if (i < 0) this.tell({ hush: id }); else this.todo.splice(i, 1); end('不用唸了'); };   // (not fetched yet: never begun)
      const end = (why) => { if (!this.now || this.now.id !== id) return; this.now = null; clearTimeout(t); if (gone) gone.removeEventListener('abort', off); this.rest(); done(why ? no(why) : { ok: true }); };
      const late = (ms) => { clearTimeout(t); t = setTimeout(() => { end('這台電腦的 Edge 太久沒唸完'); this.stop(); }, ms); };   // (stuck: another one is started next time)
      this.now = { id, end, taken: () => late(this.wait + text.length * 450 / rate) }; if (gone) gone.addEventListener('abort', off);
      late(this.wait);   // (its page never asks)
      this.tell({ id, lines, voice: VOICES[voice], rate });
    });
  }

  gone(server) {
    if (this.server !== server) return; const c = this.child; this.server = this.child = this.up = null; this.todo = []; clearTimeout(this.timer); process.removeListener('exit', this.quit);
    if (this.next) { this.next.end('{"bye":1}'); this.next = null; } if (this.never) this.never(false); this.never = null;
    if (c && c.exitCode == null && c.signalCode == null) { this.left = new Promise((r) => { c.once('exit', r); c.once('error', r); setTimeout(r, 3000).unref(); }); try { c.kill(); } catch (e) {} }
    server.close(); if (server.closeIdleConnections) server.closeIdleConnections();
    if (this.now) this.now.end('這台電腦的 Edge 關掉了');
  }
  stop() { if (this.server) this.gone(this.server); }
  close() { this.closed = true; this.stop(); }
}

module.exports = { EdgeVoice, VOICES };
