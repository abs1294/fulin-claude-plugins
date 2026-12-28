// What was counted of Codex, Copilot, Gemini and Antigravity against their own logs, counted a second way (asked 2026-12-24: only Claude's was
// compared every day). Each tool's collector says how (TOOL.recount): Codex - what each call gave for itself, against the growth of
// the running total; Copilot - its closing account; Gemini - its own total of each reply; Antigravity - what it wrote down of each
// model call (gen_metadata), against what its steps say. A log that comes out otherwise is read again
// at once, and only what is still off after that is told. Started by usage-check.js. Public: ~/.claude/usage-data/<tool>/check.json
//   {v: 1, at, months: {"2026-12": {runs, compared, gone, off, tok}}, unread}
//   runs: logs with use that month (a conversation can have more than one); compared: whose log is there and was read; gone: whose is not (nothing to compare with);
//   off: whose figures do not agree with their log; tok: by how many tokens, more or less;
//   a log over more than one month is off in each of them, by the same. unread: logs that could not be read.
'use strict';
const fs = require('fs'), path = require('path');
const { ymOf, dirOf } = require('./lib-tool-usage');
const V = 1, EVERY_MS = 24 * 3600000, RETRY_MS = 3600000, NAMES = ['codex', 'copilot', 'gemini', 'antigravity'];
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch (e) { return null; } };
const write = (f, j) => { const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(j)); try { fs.renameSync(tmp, f); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; } };

function checkTool(name, o = {}) {
  const { TOOL, refresh } = require('./' + name + '-usage.js'), DIR = dirOf(name), FILE = path.join(DIR, 'check.json'), KEPT = path.join(DIR, '.check.json');
  const now = Date.now(), pub = readJson(FILE), recent = (t, ms) => t <= now && now - t < ms;
  let kept = readJson(KEPT); if (!kept || kept.v !== V || kept.read !== TOOL.v || !kept.files) kept = { files: {}, off: {} };
  if (!o.now && ((pub && pub.v === 1 && recent(pub.at, EVERY_MS)) || recent(kept.tried, RETRY_MS))) return { ok: true, fresh: true };
  if (!fs.existsSync(DIR) && !TOOL.files().length) return { ok: true, none: true };   // not used here
  fs.mkdirSync(DIR, { recursive: true });
  const keep = (x) => write(KEPT, Object.assign({ v: V, read: TOOL.v, tried: now }, x)); keep({ files: kept.files, off: kept.off });
  let r = refresh(); if (!r.ok) return r;
  let read = 0, files, off, unread, own, there;
  const compare = () => {
    own = (readJson(path.join(DIR, '.own.json')) || {}).files || {}; files = {}; off = {}; unread = 0; there = new Set();
    for (const [k, p] of TOOL.files()) {
      there.add(k); const e = own[k], was = kept.files[k];
      let size, mtime; try { const st = TOOL.stat ? TOOL.stat(p) : fs.statSync(p); size = st.size; mtime = st.mtimeMs; } catch (x) { continue; }
      if (e && e.size >= 0) { size = e.size; mtime = e.mtime; }   // as far as it was counted: it may have gone on since
      let c = was && was[0] === size && was[1] === mtime ? was[2] : null;
      if (!c && TOOL.recountFile) { try { c = TOOL.recountFile(p); } catch (x) { unread++; continue; } read++; }   // (no text: as it is now, not as far as it was counted)
      if (!c) {
        let b; try { b = fs.readFileSync(p).subarray(0, size); } catch (x) { unread++; continue; }
        c = TOOL.recount(function* (word) { for (let i = b.indexOf(word); i >= 0;) { const a = b.lastIndexOf(10, i) + 1; let z = b.indexOf(10, i); if (z < 0) z = b.length; yield b.toString('utf8', a, z); i = b.indexOf(word, z); } }, () => b.toString('utf8'));
        read++;
      }
      files[k] = [size, mtime, c];
      const mine = {}; for (const m of Object.values((e && e.months) || {})) { for (const f of TOOL.fields) mine[f] = (mine[f] || 0) + (m[f] || 0); } mine.tokens = (mine.in || 0) + (mine.out || 0);
      const bad = Object.keys(c.sum).filter((f) => Math.abs((mine[f] || 0) - c.sum[f]) > 1e-6);
      if (bad.length) off[k] = [c.last || (e && e.last) || mtime, Math.abs(mine.tokens - (c.sum.tokens !== undefined ? c.sum.tokens : (c.sum.in || 0) + (c.sum.out || 0))), bad.map((f) => [f, mine[f] || 0, c.sum[f]])];
    }
    kept.files = files;
  };
  compare();
  // (what reading again did not put right before, the same figures, is not read again every day)
  const news = Object.keys(off).filter((k) => JSON.stringify(off[k]) !== JSON.stringify((kept.off || {})[k])); let fixed = 0;
  if (news.length) { const n = Object.keys(off).length; r = refresh({ again: new Set(news) }); if (r.ok) { compare(); fixed = n - Object.keys(off).length; } }
  const months = {}, m = (ym) => months[ym] || (months[ym] = { runs: 0, compared: 0, gone: 0, off: 0, tok: 0 });
  for (const [k, e] of Object.entries(own)) for (const ym of Object.keys(e.months)) { m(ym).runs++; if (files[k]) m(ym).compared++; else if (!there.has(k)) m(ym).gone++; }
  // (which of its months is off cannot be told from a log's sum: each of them is, and the one it ends in)
  for (const [k, x] of Object.entries(off)) for (const ym of new Set([...Object.keys((own[k] || {}).months || {}), ymOf(x[0])])) { m(ym).off++; m(ym).tok += x[1]; }
  keep({ files, off });
  write(FILE, { v: 1, at: Date.now(), months: Object.fromEntries(Object.entries(months).sort()), unread });
  return { ok: true, read, fixed, bad: Object.keys(off).length };
}
const checkTools = (o) => Object.fromEntries(NAMES.map((n) => { try { return [n, checkTool(n, o)]; } catch (e) { return [n, { ok: false, error: String((e && e.message) || e).slice(0, 200) }]; } }));
module.exports = { checkTool, checkTools };
