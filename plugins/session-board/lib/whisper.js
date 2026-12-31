'use strict';
// Speech written out on this computer (the setting 「誰來聽」: 這台電腦的 Whisper; asked 2026-12-03): faster-whisper in one
// Python process (scripts/whisper_worker.py) kept only while in use - started when the mic is pressed (the model loads
// while you speak: ~7.5 s for large-v3 int8 here), one recording at a time, and stopped after the idle time set in
// 設定 → 語音輸入 (its memory on the graphics card given back with it: measured +1.9 GB for int8, +3.9 GB for float16,
// ~0 once stopped). Changing the model or the precision stops it too; the next press loads the new one.
const fs = require('fs'), os = require('os'), path = require('path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'whisper_worker.py');
const MODELS = ['large-v3', 'large-v3-turbo', 'medium', 'small'];
const PRECISIONS = ['int8', 'float16', 'cpu'];
const IDLE_MINUTES = [1, 5, 15, 30, 60, 0];   // 0: kept until the board stops
const LOAD_MS = 10 * 60000;    // (a model downloaded the first time it is chosen: up to ~3 GB)
const RUN_MS = 3 * 60000;      // one recording (25 MB at most)
const PROBE_MS = 60000;        // what is installed, asked again after this

// The Python that has faster-whisper: the usual names, in order (python3 first on a Mac or Linux)
const pythons = (platform = process.platform) => platform === 'win32' ? [['python', []], ['py', ['-3']], ['python3', []]] : [['python3', []], ['python', []]];

// The words before what is said: 「以下是繁體中文的句子。」 (without it the characters come out simplified - measured
// 2026-12-03) and this person's words, comma-separated (so English terms come out spelled as they are); bounded, as
// Whisper reads only the last ~220 tokens of it
function promptFor(words) {
  const ws = (Array.isArray(words) ? words : []).map((w) => String(w || '').replace(/[\r\n,]+/g, ' ').trim()).filter(Boolean);
  let out = '以下是繁體中文的句子。';
  const kept = [];
  for (const w of ws) { if ((out + kept.concat(w).join(', ')).length > 400) break; kept.push(w); }
  return kept.length ? out + kept.join(', ') : out;
}

class LocalWhisper {
  constructor(o = {}) {
    this.spawn = o.spawn || require('child_process').spawn;
    this.settings = o.settings || (() => ({ model: 'large-v3', precision: 'int8', idleMin: 5 }));
    this.platform = o.platform || process.platform;
    this.tmp = o.tmp || os.tmpdir();
    this.loadMs = o.loadMs || LOAD_MS; this.runMs = o.runMs || RUN_MS; this.probeMs = o.probeMs || PROBE_MS;
    this.p = null; this.state = 'off'; this.info = null; this.error = ''; this.waiting = new Map(); this.n = 0;
    this.probed = null; this.probedAt = 0; this.probing = null;
  }
  // Runs a Python with the worker; the first answer line, or an error
  runOnce(bin, args, ms = 30000) {
    return new Promise((done) => {
      let p, out = '', err = '', over = false;
      try { p = this.spawn(bin, args.concat([SCRIPT, 'probe']), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }) }); } catch (e) { return done({ ok: false, error: String(e.message || e) }); }
      const t = setTimeout(() => { over = true; try { p.kill(); } catch (e) {} done({ ok: false, error: '查詢超過 ' + Math.round(ms / 1000) + ' 秒沒有回應' }); }, ms);
      if (t.unref) t.unref();
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; if (err.length > 8000) err = err.slice(-4000); });
      p.on('error', (e) => { clearTimeout(t); if (!over) done({ ok: false, error: e.code === 'ENOENT' ? '找不到 ' + bin : String(e.message || e) }); });
      p.on('exit', () => { clearTimeout(t); if (over) return; const line = out.split('\n').find((l) => l.trim().startsWith('{')); try { done(JSON.parse(line)); } catch (e) { done({ ok: false, error: (err.trim().split('\n').pop() || '沒有回應').slice(0, 300) }); } });
    });
  }
  // What this computer has: a Python with faster-whisper (which), a graphics card it can use, the models downloaded
  async probe(force) {
    if (!force && this.probed && Date.now() - this.probedAt < this.probeMs) return this.probed;
    if (this.probing) return this.probing;
    this.probing = (async () => {
      let last = { ok: false, error: '這台電腦找不到 Python' };
      for (const [bin, args] of pythons(this.platform)) {
        const r = await this.runOnce(bin, args);
        if (r && r.ok) { last = Object.assign({}, r, { bin, args }); break; }
        if (r && r.error && !/^找不到 /.test(r.error)) last = Object.assign({ ok: false }, r, { bin });
      }
      this.probed = last; this.probedAt = Date.now(); this.probing = null;
      return last;
    })();
    return this.probing;
  }
  key(s = this.settings()) { return (MODELS.includes(s.model) ? s.model : 'large-v3') + '|' + (PRECISIONS.includes(s.precision) ? s.precision : 'int8'); }
  // Started (the model loading) if it is not already, for these settings; resolves once it can take a recording
  async warm() {
    this.sweepOld().catch(() => {});
    const key = this.key();
    if (this.p && this.p.key === key) { this.touch(); return this.ready; }
    if (this.p) this.stop();
    const pr = await this.probe();
    if (!pr.ok) { this.state = 'off'; this.error = pr.error || 'faster-whisper 不能用'; throw new Error(this.error); }
    if (this.p && this.p.key === key) return this.ready;   // (started by another press meanwhile)
    const s = this.settings(), [model, precision] = key.split('|');
    let p;
    try { p = this.spawn(pr.bin, (pr.args || []).concat([SCRIPT, 'serve', JSON.stringify({ model, precision })]), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }) }); }
    catch (e) { this.state = 'off'; this.error = String(e.message || e); throw e; }
    p.key = key; this.p = p; this.state = 'loading'; this.error = ''; this.info = { model, precision, since: Date.now() };
    let buf = '', err = '', ok, fail;
    this.ready = new Promise((a, b) => { ok = a; fail = b; });
    this.ready.catch(() => {});
    const t = setTimeout(() => { if (this.p === p && this.state === 'loading') { this.error = '載入模型超過 ' + Math.round(this.loadMs / 60000) + ' 分鐘'; fail(new Error(this.error)); this.stop(); } }, this.loadMs);
    if (t.unref) t.unref();
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let o; try { o = JSON.parse(line); } catch (e) { continue; }
        if (o.ready === true) { clearTimeout(t); if (this.p === p) { this.state = 'ready'; Object.assign(this.info, { device: o.device, compute: o.compute, loadMs: o.ms }); this.touch(); } ok(); }
        else if (o.ready === false) { clearTimeout(t); if (this.p === p) { this.error = '載入不了模型：' + String(o.error || '').slice(0, 200); this.stop(); } fail(new Error('載入不了模型：' + String(o.error || '').slice(0, 200))); }
        else if (o.id != null && this.waiting.has(o.id)) { const w = this.waiting.get(o.id); this.waiting.delete(o.id); w(o); }
        if (o.id != null) this.sweep();   // (an answer, a late one too: the file it held is let go)
      }
    });
    p.stderr.on('data', (d) => { err += d; if (err.length > 8000) err = err.slice(-4000); });
    const gone = (why) => {
      clearTimeout(t); setImmediate(() => this.sweep());   // (the process gone: nothing holds a recording any more)
      if (this.p === p) { this.p = null; this.state = 'off'; this.info = null; clearTimeout(this.idle); }
      const msg = why || ('Whisper 程序結束了' + (err.trim() ? '：' + err.trim().split('\n').pop().slice(0, 200) : ''));
      fail(new Error(msg));
      for (const [id, w] of this.waiting) if (w.p === p) { this.waiting.delete(id); w({ ok: false, error: msg }); }
    };
    p.on('error', (e) => gone(String(e.message || e)));
    p.on('exit', () => gone(''));
    return this.ready;
  }
  // a recording written out: its bytes and kind ('webm', 'mp4', ...) and the person's words -> {ok, text, ms} | {ok:false, error}
  // o.speech: what is not surely someone speaking (music) is left out of it
  async transcribe(audio, ext, words, o = {}) {
    try { await this.warm(); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    const p = this.p; if (!p) return { ok: false, error: 'Whisper 程序沒有在跑' };
    // (a name nobody can guess, made new - 'wx' fails on anything already there, a link too - readable by you only: a
    // link planted in the temp folder under a name that could be worked out would have been written through - review 2026-12-03)
    ++this.n;
    const file = path.join(this.tmp, 'session-board-voice-' + require('crypto').randomBytes(12).toString('hex') + '.' + String(ext || 'webm').replace(/[^a-z0-9]/gi, ''));
    try { fs.writeFileSync(file, audio, { flag: 'wx', mode: 0o600 }); } catch (e) { return { ok: false, error: '暫存錄音存不了：' + String(e.message || e).slice(0, 200) }; }
    const id = this.n;
    clearTimeout(this.idle);
    const r = await new Promise((done) => {
      const t = setTimeout(() => { this.waiting.delete(id); done({ ok: false, error: '轉文字超過 ' + Math.round(this.runMs / 1000) + ' 秒沒有完成' }); }, this.runMs);
      if (t.unref) t.unref();
      const w = (o) => { clearTimeout(t); done(o); }; w.p = p;
      this.waiting.set(id, w);
      try { p.stdin.write(JSON.stringify({ id, path: file, prompt: promptFor(words), speech: !!o.speech }) + '\n'); } catch (e) { this.waiting.delete(id); clearTimeout(t); done({ ok: false, error: '送不進 Whisper 程序' }); }
    });
    this.drop(file);
    if (this.p === p) this.touch();
    return r.ok ? { ok: true, text: String(r.text || ''), ms: r.ms } : { ok: false, error: '轉文字失敗：' + String(r.error || '').slice(0, 200) };
  }
  // A recording written out is deleted when it is done with. One that cannot be (on Windows a file the Whisper process
  // still has open: a recording that ran past its time - review 2026-12-04, Codex) is kept to be tried again when the
  // process answers or ends, and once a minute, ten minutes at most - not left in the temp folder for good. (Only the
  // once-a-minute try counts toward the ten: answers come often and would use them up in seconds - review 2026-12-04.)
  drop(file) {
    try { fs.rmSync(file, { force: true }); return; } catch (e) {}
    this.left = this.left || new Map(); this.left.set(file, 0); this.retry();
  }
  sweep(counted) {
    if (!this.left || !this.left.size) return;
    for (const [file, n] of this.left) { try { fs.rmSync(file, { force: true }); this.left.delete(file); } catch (e) { if (!counted) continue; if (n + 1 >= 10) this.left.delete(file); else this.left.set(file, n + 1); } }
    if (this.left.size) this.retry();
  }
  retry() { if (this.sweepT) return; this.sweepT = setTimeout(() => { this.sweepT = null; this.sweep(true); }, 60000); if (this.sweepT.unref) this.sweepT.unref(); }
  // the ones a board that ended mid-way left (once, when Whisper is first started): ours by name, older than a run could be.
  // Read without holding the board up: a temp folder can hold a great many files (review 2026-12-04). -> Promise
  async sweepOld(now = Date.now()) {
    if (this.sweptOld) return; this.sweptOld = true;
    let names = []; try { names = (await fs.promises.readdir(this.tmp)).filter((n) => /^session-board-voice-[0-9a-f]{24}\.[a-z0-9]+$/i.test(n)); } catch (e) { return; }
    for (const n of names) { const p = path.join(this.tmp, n); try { if (now - (await fs.promises.stat(p)).mtimeMs > Math.max(this.runMs * 2, 3600000)) await fs.promises.rm(p, { force: true }); } catch (e) {} }
  }
  // the idle time from the last use (0: kept)
  touch() {
    clearTimeout(this.idle);
    let m = Number(this.settings().idleMin);
    if (!IDLE_MINUTES.includes(m)) m = 5;
    if (m === 0) return;
    this.idle = setTimeout(() => { if ([...this.waiting.values()].some((w) => w.p === this.p)) this.touch(); else this.stop(); }, m * 60000);   // (one being turned into text: not now)
    if (this.idle.unref) this.idle.unref();
  }
  stop() {
    clearTimeout(this.idle);
    const p = this.p; this.p = null; this.state = 'off'; this.info = null;
    // (its input closed: it ends once what it was given is done - a recording being turned into text is given its time)
    if (p) { try { p.stdin.end(); } catch (e) {} const busy = [...this.waiting.values()].some((w) => w.p === p); const t = setTimeout(() => { try { p.kill(); } catch (e) {} }, busy ? this.runMs : 2000); if (t.unref) t.unref(); }
  }
  status() { return { state: this.state, error: this.error, info: this.info }; }
}

module.exports = { LocalWhisper, promptFor, pythons, MODELS, PRECISIONS, IDLE_MINUTES, SCRIPT };
