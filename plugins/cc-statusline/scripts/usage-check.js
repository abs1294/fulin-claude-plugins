#!/usr/bin/env node
// The usage records against the transcripts they were made from, month by month and figure by figure (asked 2026-12-24: the
// records had been short of $1 960 for six months and nobody was told). A second reading, on purpose not the collector's own
// (lib-records.js): every line with a usage in it is taken, the greatest of each figure of a message kept, and then compared.
// What is short is put right at once (the collector reads everything again; an older version of it, still running in a conversation
// that was not reopened after an update, leaves records short), and only what is still off after that is told. Public: ~/.claude/usage-data/check.json
//   {v: 1, at, months: {"2026-12": {records, compared, gone, low, missing, twice, out, tok, cost}}, unread}
//   month: local time. records: how many there are; compared: whose transcript is still there; gone: whose is not (Claude Code
//   clears old ones away: nothing to compare with). low: with a figure less than the transcript says; missing: messages with
//   no record; twice: records there twice. in, out, cw, rd, think: tokens short of, low and missing together; tok: in + out + cw + rd;
//   cost: what those come to in USD (twice is not in it). at: when it was last compared.  unread: transcripts that could not be read.
// A transcript is read again when it changed; all of them when a month's records add up to less than the last time.
//   node usage-check.js            at most once a day (all-usage-refresh.js starts it)
//   node usage-check.js --now      now; --full: every transcript. Prints one line {ok, at, read, fixed, bad, error?, tools}
// Codex, Copilot, Gemini and Antigravity after it, each to its own file: tool-check.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const priceLib = require('./lib-price');
const num = priceLib.num, K = ['in', 'out', 'cw', 'cw1', 'rd', 'think'];
const EVERY_MS = 24 * 3600000, RETRY_MS = 3600000, LOCK_STALE_MS = 60 * 60000, WORKERS = 3, SHARE = 256 * 1048576;

// The greatest figures of every message in these files, each read up to the size it had: [[id, ts, model, in, out, cw, cw1, rd, think], ...]
function readAll(files) {
  const ids = new Map(), unread = [], U = Buffer.from('"usage"'), B = Buffer.alloc(1 << 22);
  const take = (b, a, z) => {
    let j; try { j = JSON.parse(b.toString('utf8', a, z)); } catch (e) { return; }
    const m = j && j.message, u = m && typeof m === 'object' ? m.usage : null, ts = j && Date.parse(j.timestamp);
    if (!u || typeof u !== 'object' || typeof m.id !== 'string' || !m.id || m.model === '<synthetic>' || !(ts >= 1e12 && ts < 4102444800000)) return;
    keep(m.id, ts, String(m.model || ''), figures(u));
    // each attempt: the last is the one that answered; one before it that wrote something is a call of its own, by its own model
    const its = Array.isArray(u.iterations) ? u.iterations.filter((x) => x && typeof x === 'object') : [];
    its.forEach((x, n) => { if (n === its.length - 1) keep(m.id, ts, String(m.model || ''), figures(x)); else if (its[its.length - 1].type === 'fallback_message' && x.output_tokens > 0) keep(m.id + '#' + (n + 1), ts, String(x.model || m.model || ''), figures(x)); });
  };
  // (a 1-hour part said to be more than the whole write is the declined attempt's)
  const figures = (u) => { const cw = num(u.cache_creation_input_tokens); return [num(u.input_tokens), num(u.output_tokens), cw, Math.min(cw, num(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens)), num(u.cache_read_input_tokens), num(u.output_tokens_details && u.output_tokens_details.thinking_tokens)]; };
  const keep = (id, ts, model, v) => {
    const o = ids.get(id);
    if (!o) ids.set(id, [id, ts, model, ...v]); else { o[1] = Math.min(o[1], ts); for (let k = 0; k < 6; k++) if (v[k] > o[3 + k]) o[3 + k] = v[k]; }
  };
  for (const { k, p, size } of files) {
    let fd; try { fd = fs.openSync(p, 'r'); } catch (e) { unread.push(k); continue; }
    try {
      let rest = [], pos = 0;
      const line = () => { const l = Buffer.concat(rest); rest = []; if (l.includes(U)) take(l, 0, l.length); };
      while (pos < size) {
        const n = fs.readSync(fd, B, 0, Math.min(B.length, size - pos), pos); if (n <= 0) break;
        pos += n; let a = 0, hit = -1; const b = B.subarray(0, n), next = () => { if (hit < a) { hit = b.indexOf(U, a); if (hit < 0) hit = n; } return hit; };   // (looked for once, not again for every line)
        for (let i = B.indexOf(10); i >= 0 && i < n; i = B.indexOf(10, a)) {
          if (rest.length) { rest.push(B.subarray(0, i)); line(); } else if (next() < i) take(B, a, i);
          a = i + 1; if (a >= n) break;
        }
        if (a < n) rest.push(Buffer.from(B.subarray(a, n)));
      }
    } catch (e) { unread.push(k); } finally { try { fs.closeSync(fd); } catch (e) {} }
  }
  return { ids: [...ids.values()], unread };
}
if (!isMainThread) { parentPort.postMessage(readAll(workerData)); return; }

const HOME = path.join(os.homedir(), '.claude'), ROOT = path.join(HOME, 'projects'), USAGE = path.join(HOME, 'usage-data');
const FILE = path.join(USAGE, 'check.json'), OWN = path.join(USAGE, 'records', '.own', 'check.json'), LOCK = path.join(USAGE, 'records', '.own', 'check.lock');
const ymOf = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch (e) { return null; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const writeWhole = (f, text) => { const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, text); for (let n = 0; ; n++) { try { fs.renameSync(tmp, f); return; } catch (e) { if (n >= 20) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; } sleep(50); } } };
function transcripts() {
  const out = []; let unread = 0;
  (function walk(d, rel) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') unread++; return; }
    for (const e of es) {
      const p = path.join(d, e.name), k = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, k); else if (e.name.endsWith('.jsonl')) try { const st = fs.statSync(p); out.push({ k, p, size: st.size, mtime: st.mtimeMs }); } catch (x) {}
    }
  })(ROOT, '');
  return { list: out, unread };
}

async function check(o = {}) {
  const records = require('./lib-records');
  fs.mkdirSync(path.dirname(OWN), { recursive: true });
  if (!priceLib.acquireRunLock(LOCK, LOCK_STALE_MS)) return { ok: false, error: '另一次比對還沒做完' };
  try {
    let own = readJson(OWN); if (!own || own.v !== 1 || !own.files || !own.open || !own.sums) own = { v: 1, files: {}, open: {}, sums: {} };
    const now = Date.now(), pub = readJson(FILE);
    if (!o.now && !o.full && ((pub && pub.v === 1 && pub.at <= now && now - pub.at < EVERY_MS) || (own.tried <= now && now - own.tried < RETRY_MS))) return { ok: true, at: pub ? pub.at : 0, read: 0, fresh: true };
    own.tried = now; writeWhole(OWN, JSON.stringify(own));
    // What there is now, then the records brought up to it: what is written after is not looked for
    const { list, unread } = transcripts();
    let r = null; for (let n = 0; n < 300 && r === null; n++) { r = records.collect(); if (r === null) sleep(1000); }
    if (!r) return { ok: false, error: '用量紀錄正在更新，等不到' };

    let sums, compared, months;   // compared: id -> the record's figures
    const m = (ym) => months[ym] || (months[ym] = { records: 0, compared: 0, gone: 0, low: 0, missing: 0, twice: 0, in: 0, out: 0, cw: 0, rd: 0, think: 0, tok: 0, cost: 0 });
    const there = new Set(list.map((x) => { const i = x.k.indexOf('/'); return i < 0 ? x.k : records.safeName(x.k.slice(0, i)) + x.k.slice(i); }));
    const readRecords = () => { sums = {}; compared = new Map(); months = {}; for (const f of records.recordFiles()) records.eachRecord(f.p, (x) => {
      const ym = ymOf(x.ts), t = m(ym), s = sums[ym] || (sums[ym] = [0, 0, 0, 0, 0, 0, 0]), v = [num(x.in), num(x.out), num(x.cw5) + num(x.cw1), num(x.cw1), num(x.rd), num(x.think)];
      t.records++; s[6]++; for (let k = 0; k < 6; k++) s[k] += v[k];
      const file = x.file || x.sid + '.jsonl'; if (there.has(f.project + '/' + file) || there.has(file)) t.compared++; else t.gone++;
      if (!x.id) return;
      if (compared.has(x.id)) t.twice++; else compared.set(x.id, v);
    }); };
    readRecords();
    const less = Object.keys(own.sums).some((ym) => !sums[ym] || own.sums[ym].some((n, k) => sums[ym][k] < n));
    const full = o.full || less, todo = list.filter((x) => full || !own.files[x.k] || own.files[x.k][0] !== x.size || own.files[x.k][1] !== x.mtime);

    // Read side by side when there is much to read (the first time: everything), and out of the way of everything else
    const total = todo.reduce((n, x) => n + x.size, 0), W = Math.min(WORKERS, Math.max(1, Math.floor(os.cpus().length / 2)), Math.ceil(total / SHARE) || 1);
    let parts;
    if (W < 2) parts = [readAll(todo)];
    else {
      const bins = Array.from({ length: W }, () => ({ n: 0, files: [] }));
      for (const x of [...todo].sort((a, b) => b.size - a.size)) { const b = bins.reduce((a, c) => (c.n < a.n ? c : a)); b.n += x.size; b.files.push(x); }
      parts = await Promise.all(bins.map((b) => new Promise((done, no) => { const w = new Worker(__filename, { workerData: b.files }); w.on('message', done); w.on('error', no); w.on('exit', (c) => { if (c) no(new Error('worker ' + c)); }); })));
    }
    // What was found short before is looked at again, whether its transcript changed or not
    const said = new Map(full ? [] : Object.values(own.open).map((x) => [x[0], x.slice()])), failed = new Set();
    for (const p of parts) { p.unread.forEach((k) => failed.add(k)); for (const x of p.ids) { const y = said.get(x[0]); if (!y) said.set(x[0], x); else { y[1] = Math.min(y[1], x[1]); for (let k = 3; k < 9; k++) y[k] = Math.max(y[k], x[k]); } } }
    const resolve = priceLib.makeResolver(priceLib.loadTable().table); let open;
    const judge = () => { open = {}; for (const x of said.values()) {
      const have = compared.get(x[0]), short = K.map((_, k) => Math.max(0, x[3 + k] - (have ? have[k] : 0)));
      if (have && !short.some((n) => n > 0)) continue;
      open[x[0]] = x;
      const t = m(ymOf(x[1])), [i, out, cw, cw1, rd, think] = short, pr = resolve(x[2]).pr;
      t[have ? 'low' : 'missing']++; t.in += i; t.out += out; t.cw += cw; t.rd += rd; t.think += think; t.tok += i + out + cw + rd;
      if (pr) t.cost += priceLib.usageCost({ input_tokens: i, output_tokens: out, cache_creation_input_tokens: cw, cache_creation: { ephemeral_1h_input_tokens: cw1 }, cache_read_input_tokens: rd }, pr);
    } };
    judge();
    // Short: put right, and compared once more. What that could not put right before (own.open, the same figures) is not tried again every day
    const news = Object.values(open).filter((x) => JSON.stringify(own.open[x[0]]) !== JSON.stringify(x)).length;
    let fixed = 0;
    if (news) {
      const n = Object.keys(open).length; let c = null; for (let k = 0; k < 300 && c === null; k++) { c = records.collect({ again: true }); if (c === null) sleep(1000); }
      if (c) { readRecords(); judge(); fixed = n - Object.keys(open).length; }
    }
    const files = {}; for (const x of list) { const was = own.files[x.k]; if (!failed.has(x.k)) files[x.k] = [x.size, x.mtime]; else if (was) files[x.k] = [-1, 0]; }
    const at = Date.now();
    writeWhole(OWN, JSON.stringify({ v: 1, tried: now, files, open, sums }));
    writeWhole(FILE, JSON.stringify({ v: 1, at, months: Object.fromEntries(Object.entries(months).sort()), unread: unread + failed.size }));
    return { ok: true, at, read: todo.length, fixed, bad: Object.values(months).reduce((n, t) => n + t.low + t.missing + t.twice, 0) };
  } finally { priceLib.releaseRunLock(LOCK); }
}

if (require.main === module) {
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch (e) {}
  const a = process.argv.slice(2);
  check({ now: a.includes('--now'), full: a.includes('--full') }).catch((e) => ({ ok: false, error: String((e && e.message) || e).slice(0, 200) })).then((r) => { r.tools = require('./tool-check').checkTools({ now: a.includes('--now') || a.includes('--full') }); console.log(JSON.stringify(r)); process.exitCode = r.ok ? 0 : 1; });
}
module.exports = { check };
