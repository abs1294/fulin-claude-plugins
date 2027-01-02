// What another command line tool (Codex, Copilot, Gemini, Antigravity) used on this computer, out of its own run logs, a public file a month:
// ~/.claude/usage-data/<tool>/<yyyy-mm>.json. codex-usage.js, copilot-usage.js, gemini-usage.js and antigravity-usage.js know how a log is read; this keeps how far they
// were, adds the months up and writes them. A run whose log was deleted keeps what was counted of it (.own.json, ours, may change).
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const priceLib = require('./lib-price'), toolPrice = require('./lib-tool-price');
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

// What one model call used, put with the others of its day, model, role and size (m: a month of a run's `months`): {in: input not from
// the cache, cr: read from it, cw: written to it, out, nano: what the tool itself charged for it, in billionths of a credit}.
// role: '' the conversation itself, else the subagent that made it.
function addCall(m, ts, model, role, c) {
  const k = JSON.stringify([new Date(ts).getDate(), model || '', role || '', toolPrice.stepOf(c.in + c.cr + c.cw), c.nano === undefined ? 0 : 1]), cells = m.cells || (m.cells = {});
  const x = cells[k] || (cells[k] = [0, 0, 0, 0, 0, 0]);
  x[0] += c.in; x[1] += c.out; x[2] += c.cw; x[3] += c.cr; x[4] += c.nano || 0; x[5] += c.calls === undefined ? 1 : c.calls;
}
// (input with the cache's part in it, as the tools tell it -> the three apart; the parts never come to more than the whole)
const split = (input, cached, written) => { const cr = Math.min(num(cached), num(input)), cw = Math.min(num(written), num(input) - cr); return { in: num(input) - cr - cw, cr, cw }; };

// The public file's part by day (`models`, `roles`, `cells`, `stats`): what the month's page is made of. by: the month's runs in the
// order of `sessions`, each with its cells ([key of addCall, figures, which log it is out of]). A subagent has a log of its own: one
// log is one of it, so two of the same name are two in `roles`.
function byDay(ym, runs, statOf) {
  const models = [], roles = [], at = new Map(), out = new Map(), idx = (l, k, v) => { const key = (l === roles ? 'r' : 'm') + k; if (!at.has(key)) { at.set(key, l.length); l.push(v); } return at.get(key); };
  runs.forEach((s, si) => {
    for (const [k, x, log] of s.cells) {
      const [day, model, role, step, told] = JSON.parse(k), p = toolPrice.priceOf(model), c = { in: x[0], out: x[1], cw: x[2], cr: x[3] };
      // (what the tool charged itself comes before any price list)
      const cost = told ? x[4] / 1e9 * toolPrice.CREDIT : p.price ? toolPrice.costOf(p.price, c, ym + '-' + String(day).padStart(2, '0'), step) : 0;
      const sure = told || p.exact ? 1 : 0, priced = told || p.price ? 1 : 0;
      const mi = idx(models, JSON.stringify([model, sure, priced]), [model, sure, priced]), ri = idx(roles, role && role + '\n' + log, role), key = [day, si, mi, ri].join();
      const o = out.get(key) || out.set(key, [day, si, mi, ri, 0, 0, 0, 0, 0, 0]).get(key);
      o[4] += c.in; o[5] += c.out; o[6] += c.cw; o[7] += c.cr; o[8] += cost; o[9] += x[5];
    }
  });
  return { models, roles, cells: [...out.values()].map((c) => { c[8] = Math.round(c[8] * 1e8) / 1e8; return c; }), stats: runs.map((s) => statOf(s.id)) };
}

// o: {name, v (how a log is read: goes up when that changes, and every log there is is read again), fields (added up as they are),
//     files() -> [[key, path], ...], read(path, size: as far as that) -> {id, dir, src, last, months: {ym: {turns, noTokens, last, ...fields}}} or null (no beginning yet),
//       (a month's `cells`: addCall; a log's `stat`: {compacts, context, window}, each only where the log tells it)
//     isSub(key, what read gave) whether a log is a subagent's (asked of one from before its calls were told apart),
//     home() the tool's own folder, written down for who looks up more in it,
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
    // each conversation over all its months: how often compacted, what its last call sent, the size of the model's window, messages sent
    const stats = new Map();
    for (const r of Object.values(seen)) {
      const x = stats.get(r.id) || stats.set(r.id, { last: 0, compacts: null, context: null, window: null, turns: 0 }).get(r.id), t = r.stat || {};
      for (const m of Object.values(r.months)) x.turns += num(m.turns);
      if (Number.isFinite(t.compacts)) x.compacts = num(x.compacts) + t.compacts;
      if (num(t.context) && r.last >= x.last) { x.last = r.last; x.context = t.context; x.window = num(t.window) || null; }
    }
    const statOf = (id) => { const x = stats.get(id); return [x.compacts, x.context, x.window, x.turns]; };
    const zero = () => Object.fromEntries(sums.map((k) => [k, 0]));
    const make = (ym) => { if (!months.has(ym)) months.set(ym, Object.assign(zero(), { by: new Map() })); return months.get(ym); };
    for (const [log, r] of Object.entries(seen)) for (const [ym, m] of Object.entries(r.months)) {
      const t = make(ym), s = t.by.get(r.id) || Object.assign(zero(), { id: r.id, dir: r.dir, src: r.src, last: 0, cells: [] });
      if (m.cells) for (const [k, x] of Object.entries(m.cells)) s.cells.push([k, x, log]);
      // a log that went before its calls were told apart: what it used stands on its last day, with no model
      else if (num(m.in) + num(m.out) > 0) { const c = split(m.in, m.cached, m.written); s.cells.push([JSON.stringify([new Date(m.last || r.last).getDate(), '', o.isSub && o.isSub(log, r) ? '?' : '', 0, 0]), [c.in, num(m.out), c.cw, c.cr, 0, 0], log]); }
      for (const k of sums) { t[k] += num(m[k]); s[k] += num(m[k]); }
      s.last = Math.max(s.last, m.last || r.last); t.by.set(r.id, s);
    }
    // (v stays 1: 1.18.0, still running in a conversation not reopened since, takes another for empty and drops the runs whose logs are gone.
    // It writes the file without read, so what it read its own way is read again here)
    if (read || old) writeWhole(OWN, JSON.stringify({ v: 1, read: o.v, files: seen }));
    make(ymOf(at));   // (none this month is a figure: 0)
    for (const [ym, t] of months) {
      const { by, ...rest } = t;
      const runs = [...by.values()].sort((a, b) => b.in + b.out - a.in - a.out), sessions = runs.map((s) => [s.id, s.dir, s.src, s.in + s.out, s.turns, s.last, s.noTokens, ...(o.row ? o.row(s) : [])]);
      writeWhole(path.join(DIR, ym + '.json'), JSON.stringify(Object.assign({ v: 1, at, month: ym }, o.home ? { home: o.home() } : {}, rest, { tokens: t.in + t.out, runs: by.size }, o.more ? o.more(t) : {}, { sessions }, byDay(ym, runs, statOf))));
    }
    return Object.assign({ ok: true, at, files: list.length, read }, failed ? { failed } : {});
  } finally { priceLib.releaseRunLock(LOCK); }
}

function main(name, refresh, word) {
  if (process.argv[2] !== word) { console.log('node ' + name + ' ' + word); process.exit(2); }
  let r; try { r = refresh(); } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}
module.exports = { addCall, split, num, ymOf, walk, collect, main, dirOf };
