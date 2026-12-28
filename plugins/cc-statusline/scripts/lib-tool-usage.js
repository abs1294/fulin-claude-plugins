// What another command line tool (Codex, Copilot, Gemini, Antigravity) used on this computer, out of its own run logs, a public file a month:
// ~/.claude/usage-data/<tool>/<yyyy-mm>.json. codex-usage.js, copilot-usage.js, gemini-usage.js and antigravity-usage.js know how a log is read; this keeps how far they
// were, adds the months up and writes them. A run whose log was deleted keeps what was counted of it (.own.json, ours, may change).
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const priceLib = require('./lib-price');
const LOCK_STALE_MS = 3 * 60000;
const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
const dirOf = (name) => path.join(os.homedir(), '.claude', 'usage-data', name);
const ymOf = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const writeWhole = (f, text) => { const tmp = f + '.' + process.pid + '.tmp'; try { fs.writeFileSync(tmp, text); for (let n = 0; ; n++) { try { fs.renameSync(tmp, f); return; } catch (e) { if (n >= 20) throw e; wait(50); } } } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; } };
// every file under d whose name is like re
function walk(d, re, out = []) {
  let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, re, out); else if (re.test(e.name)) out.push(p); }
  return out;
}

// o: {name, v (how a log is read: goes up when that changes, and every log there is is read again), fields (added up as they are),
//     files() -> [[key, path], ...], read(path, size: as far as that) -> {id, dir, src, last, months: {ym: {turns, noTokens, last, ...fields}}} or null (no beginning yet),
//     row(sum) more at the end of a run's row, more(month) more in the month's file,
//     stat(path) -> {size, mtimeMs} where a log is more than its one file (Antigravity: a database and its -wal),
//     recount(lines(word) -> the lines with it, whole() -> all of it) the same figures another way (tool-check.js),
//     or recountFile(path) where a log is no text}
// again: keys of logs to read once more, changed or not
function collect(o, { again } = {}) {
  const DIR = dirOf(o.name), OWN = path.join(DIR, '.own.json'), LOCK = path.join(DIR, '.lock');
  fs.mkdirSync(DIR, { recursive: true });
  for (let n = 0; !priceLib.acquireRunLock(LOCK, LOCK_STALE_MS); n++) { if (n >= 100) return { ok: false, error: '另一次蒐集還沒做完' }; wait(300); }
  try {
    let own = null; try { own = JSON.parse(fs.readFileSync(OWN, 'utf8')); } catch (e) {}
    const seen = own && own.files && typeof own.files === 'object' ? own.files : {}, list = o.files(), old = !own || own.read !== o.v;
    let read = 0, failed = 0;
    for (const [k, p] of list) {
      let st; try { st = o.stat ? o.stat(p) : fs.statSync(p); } catch (e) { continue; }
      if (!old && !(again && again.has(k)) && seen[k] && seen[k].size === st.size && seen[k].mtime === st.mtimeMs) continue;
      try { const r = o.read(p, st.size); if (r) { seen[k] = Object.assign({ size: st.size, mtime: st.mtimeMs }, r); read++; } } catch (e) { failed++; if (seen[k]) seen[k].size = -1; }   // (could not be read now: next time)
    }
    const at = Date.now(), months = new Map(), sums = ['turns', 'noTokens', ...o.fields];
    const zero = () => Object.fromEntries(sums.map((k) => [k, 0]));
    const make = (ym) => { if (!months.has(ym)) months.set(ym, Object.assign(zero(), { by: new Map() })); return months.get(ym); };
    for (const r of Object.values(seen)) for (const [ym, m] of Object.entries(r.months)) {
      const t = make(ym), s = t.by.get(r.id) || Object.assign(zero(), { id: r.id, dir: r.dir, src: r.src, last: 0 });
      for (const k of sums) { t[k] += num(m[k]); s[k] += num(m[k]); }
      s.last = Math.max(s.last, m.last || r.last); t.by.set(r.id, s);
    }
    // (v stays 1: 1.18.0, still running in a conversation not reopened since, takes another for empty and drops the runs whose logs are gone.
    // It writes the file without read, so what it read its own way is read again here)
    if (read || old) writeWhole(OWN, JSON.stringify({ v: 1, read: o.v, files: seen }));
    make(ymOf(at));   // (none this month is a figure: 0)
    for (const [ym, t] of months) {
      const { by, ...rest } = t;
      const sessions = [...by.values()].sort((a, b) => b.in + b.out - a.in - a.out).map((s) => [s.id, s.dir, s.src, s.in + s.out, s.turns, s.last, s.noTokens, ...(o.row ? o.row(s) : [])]);
      writeWhole(path.join(DIR, ym + '.json'), JSON.stringify(Object.assign({ v: 1, at, month: ym }, rest, { tokens: t.in + t.out, runs: by.size }, o.more ? o.more(t) : {}, { sessions })));
    }
    return Object.assign({ ok: true, at, files: list.length, read }, failed ? { failed } : {});
  } finally { priceLib.releaseRunLock(LOCK); }
}

function main(name, refresh, word) {
  if (process.argv[2] !== word) { console.log('node ' + name + ' ' + word); process.exit(2); }
  let r; try { r = refresh(); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}
module.exports = { num, ymOf, walk, collect, main, dirOf };
