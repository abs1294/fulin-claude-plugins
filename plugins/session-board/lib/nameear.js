'use strict';
// The ear that waits for its name (lib/voicesec.js; asked 2026-12-30: 「你再燒我 cpu???」): a small keyword spotter in one
// Python process (scripts/name_worker.py), there only while a page listens. Its parts are kept in a folder of the
// board's own (a Python environment and the model, ~130 MB; downloaded once, when you press 安裝) - nothing is added to
// the computer's Python.
const fs = require('fs'), os = require('os'), path = require('path');
const { pythons } = require('./whisper');
const SCRIPT = path.join(__dirname, '..', 'scripts', 'name_worker.py');
const DIR = path.join(os.homedir(), '.claude', 'session-board', 'name-ear');
const IDLE_MS = 60000, RUN_MS = 10000, LOAD_MS = 60000;

class NameEar {
  constructor(o = {}) {
    this.spawn = o.spawn || require('child_process').spawn; this.dir = o.dir || DIR; this.platform = o.platform || process.platform; this.idleMs = o.idleMs || IDLE_MS;
    this.p = null; this.waiting = new Map(); this.n = 0; this.error = ''; this.installing = null;
  }
  get bin() { return this.platform === 'win32' ? path.join(this.dir, 'env', 'Scripts', 'python.exe') : path.join(this.dir, 'env', 'bin', 'python'); }
  get model() { return path.join(this.dir, 'model'); }
  // 'none': not installed; 'installing'; 'off' (it starts when asked); 'loading'; 'ready'
  status() { return { state: this.installing ? 'installing' : !fs.existsSync(path.join(this.dir, 'ok')) ? 'none' : !this.p ? 'off' : this.p.ready ? 'ready' : 'loading', error: this.error }; }
  env() { return Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }); }
  run(bin, args, ms) {
    if (this.closed) return Promise.resolve({ ok: false, error: '看板關了' });
    return new Promise((done) => {
      let p, err = '', out = ''; try { p = this.spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: this.env() }); } catch (e) { return done({ ok: false, error: String(e.message || e) }); }
      this.child = p; p.on('exit', () => { if (this.child === p) this.child = null; });
      const t = setTimeout(() => { try { p.kill(); } catch (e) {} done({ ok: false, error: '超過 ' + Math.round(ms / 60000) + ' 分鐘沒有完成' }); }, ms); if (t.unref) t.unref();
      p.stdout.on('data', (d) => { out = (out + d).slice(-4000); }); p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      p.on('error', (e) => { clearTimeout(t); done({ ok: false, missing: e.code === 'ENOENT', error: String(e.message || e) }); });
      p.on('exit', (code) => { clearTimeout(t); done({ ok: code === 0, out, error: (err.trim().split('\n').pop() || '結束碼 ' + code).slice(0, 200) }); });
    });
  }
  // The parts put in place; asked again while it goes on: the same one
  install() {
    if (this.installing) return this.installing;
    this.error = '';
    this.installing = (async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      let r = { error: '這台電腦找不到 Python' };
      for (const [bin, args] of pythons(this.platform)) { const x = await this.run(bin, args.concat(['-m', 'venv', path.join(this.dir, 'env')]), 5 * 60000); if (x.ok) { r = x; break; } if (!x.missing) r = x; }
      if (r.ok) r = await this.run(this.bin, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '--only-binary', ':all:', 'sherpa-onnx==2.0.4', 'numpy'], 10 * 60000);
      if (r.ok) { r = await this.run(this.bin, [SCRIPT, 'setup', this.model], 10 * 60000); if (r.ok && !/"ok": true/.test(r.out)) r = { ok: false, error: (/"error": "([^"]*)"/.exec(r.out) || [])[1] || '下載沒有完成' }; }
      if (r.ok) fs.writeFileSync(path.join(this.dir, 'ok'), '1');
      return r;
    })().catch((e) => ({ ok: false, error: String(e.message || e) })).then((r) => { this.installing = null; if (!r.ok) this.error = r.error; return { ok: !!r.ok, error: r.ok ? '' : r.error }; });
    return this.installing;
  }
  // again: you turned it on just now - tried though it failed a moment ago (else not for five minutes: asked every few
  // seconds, one that cannot start would be started for ever - review 2026-12-30)
  start(again) {
    if (this.p || (!again && this.failedAt && Date.now() - this.failedAt < 5 * 60000)) return; this.failedAt = 0;
    let p; try { p = this.spawn(this.bin, [SCRIPT, 'serve', this.model], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false, env: this.env() }); } catch (e) { this.failedAt = Date.now(); this.error = String(e.message || e); return; }
    this.p = p; p.ready = false; this.error = ''; let buf = '';
    const gone = (why) => { clearTimeout(p.load); if (this.p === p) { this.p = null; this.failedAt = Date.now(); this.error = why || '聽名字的程式結束了'; } for (const [id, w] of this.waiting) if (w.p === p) { this.waiting.delete(id); w({ ok: false, error: why || '聽名字的程式結束了' }); } };
    p.load = setTimeout(() => { if (!p.ready) { try { p.kill(); } catch (e) {} gone('聽名字的程式沒有啟動'); } }, LOAD_MS); if (p.load.unref) p.load.unref();
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        let o = null; try { o = JSON.parse(buf.slice(0, i)); } catch (e) {} buf = buf.slice(i + 1); if (!o) continue;
        if (o.ready === true) { p.ready = true; clearTimeout(p.load); } else if (o.ready === false) gone(o.error);
        else if (this.waiting.has(o.id)) { const w = this.waiting.get(o.id); this.waiting.delete(o.id); w(o); }
      }
    });
    p.stdin.on('error', () => {}); p.on('error', (e) => gone(String(e.message || e))); p.on('exit', () => gone(''));
  }
  // a page listens: it is there, and goes a minute after the last one
  touch(again) { this.start(again); clearTimeout(this.idle); this.idle = setTimeout(() => this.stop(), this.idleMs); if (this.idle.unref) this.idle.unref(); }
  stop() { clearTimeout(this.idle); const p = this.p; this.p = null; if (p) { try { p.stdin.end(); } catch (e) {} const t = setTimeout(() => { try { p.kill(); } catch (e) {} }, 2000); if (t.unref) t.unref(); } }
  // the board ends: an installation under way too (begun again the next time it is asked for)
  close() { this.closed = true; this.stop(); if (this.child) try { this.child.kill(); } catch (e) {} }
  // -> {ok, at}: where in it (seconds) the name was said, null: it was not
  check(wav) {
    this.touch(); const p = this.p; if (!p) return Promise.resolve({ ok: false, error: this.error || '聽名字的程式沒有啟動' });
    return new Promise((done) => {
      const id = ++this.n, t = setTimeout(() => { this.waiting.delete(id); done({ ok: false, error: '聽名字的程式沒有回應' }); }, p.ready ? RUN_MS : LOAD_MS); if (t.unref) t.unref();
      const w = (o) => { clearTimeout(t); done(o); }; w.p = p; this.waiting.set(id, w);
      try { p.stdin.write(JSON.stringify({ id, wav: wav.toString('base64') }) + '\n'); } catch (e) { this.waiting.delete(id); w({ ok: false, error: '聽名字的程式結束了' }); }
    });
  }
}
// how long (ms) something is said in a recording from `at` on (16-bit mono): after its name, whether there is more to write
// out - by the sound, not by the length, or a short 「好」 right after it was lost (review 2026-12-30)
function voicedAfter(wav, at) {
  const rate = wav.readUInt32LE(24), n = Math.max(1, Math.round(rate * 0.03)), all = [];
  for (let i = 44; i + n * 2 <= wav.length; i += n * 2) { let s = 0; for (let k = 0; k < n; k++) { const v = wav.readInt16LE(i + k * 2) / 32768; s += v * v; } all.push(Math.sqrt(s / n)); }
  const low = all.slice().sort((a, b) => a - b)[Math.floor(all.length / 10)] || 0, bar = Math.max(0.008, Math.min(low * 3, 0.05));
  return all.slice(Math.floor(at / 0.03)).filter((v) => v >= bar).length * 30;
}
// the same recording from a moment before `at` on
function fromAt(wav, at) {
  const rate = wav.readUInt32LE(24), k = 44 + Math.max(0, Math.round((at - 0.2) * rate)) * 2, body = wav.subarray(Math.min(k, wav.length)), head = Buffer.from(wav.subarray(0, 44));
  head.writeUInt32LE(36 + body.length, 4); head.writeUInt32LE(body.length, 40); return Buffer.concat([head, body]);
}
module.exports = { NameEar, voicedAfter, fromAt, DIR, SCRIPT };
