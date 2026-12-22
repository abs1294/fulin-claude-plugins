'use strict';
// What one month's figure is made from (scripts/usage-scan.js), told in a line: every record file it reads (name, size,
// time written), the folder each of those projects is, and the price table. A finished month whose line is the same as
// when it was added up has nothing new to add up (asked 2026-12-22: 「沒變就直接拉當時算的結果」), so lib/monthly.js
// takes it as it was kept instead of reading tens of megabytes again. Only cc-statusline's own records are looked at
// (the usage data is its to collect); a title read from a conversation is not part of it (a renamed conversation keeps its old
// title in a month already added up). null: the records cannot be looked at just now.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DIR = () => path.join(os.homedir(), '.claude', 'usage-data', 'records');
// The record folders a month is read from: months in UTC, so a local month is in one or two of them (usage-scan.js).
function folders(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!m) return [];
  const from = new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime(), to = new Date(Number(m[1]), Number(m[2]), 1).getTime();
  const of = (ts) => new Date(ts).toISOString().slice(0, 7);
  return [...new Set([of(from), of(to - 1)])];
}
// Bumped when usage-scan.js adds up differently: a month kept by an older one is added up again.
const SCAN_VER = 1;

// A record folder whose UTC month runs past the end of the local month (west of UTC: the next month's folder; east of
// it: the last hours) and is still being written to - within a day of its own end - gets records after the month too,
// and its files change every minute. For such a folder only the records inside the month are told (read, not looked
// at - every file read through, a hundred milliseconds or two on the board's own thread, west of UTC all next month);
// the rest are told by size and time written, which no longer change (so the day after, told the other way, the month
// is added up once more).
const DAY = 24 * 3600 * 1000;
function inMonth(file, from, to) {
  const h = crypto.createHash('sha256');
  let n = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /"ts"\s*:\s*(\d+)/.exec(line);
    if (!m) continue;
    const ts = Number(m[1]);
    if (ts >= from && ts < to) { h.update(line).update('\n'); n++; }
  }
  return n + ' ' + h.digest('hex');
}

function fingerprint(ym, dir = DIR(), now = Date.now()) {
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (e) { return null; }
  if (!meta || !(meta.v >= 1) || !(meta.at > 0)) return null;
  const projects = meta.projects && typeof meta.projects === 'object' ? meta.projects : {};
  const parts = ['v' + SCAN_VER, 'prices ' + JSON.stringify(meta.prices || {})];
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!m) return null;
  const from = new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime(), to = new Date(Number(m[1]), Number(m[2]), 1).getTime();
  parts.push('month ' + from + '-' + to);   // (the same folders read for another month when the time zone is changed)
  for (const mo of folders(ym)) {
    const end = Date.UTC(Number(mo.slice(0, 4)), Number(mo.slice(5, 7)), 1);
    const busy = end > to && now < end + DAY;
    let names;
    try { names = fs.readdirSync(path.join(dir, mo), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name).sort(); }
    catch (e) { if (e.code === 'ENOENT') { parts.push(mo + ' none'); continue; } return null; }
    for (const n of names) {
      const proj = n.slice(0, -6), where = projects[proj] && typeof projects[proj].path === 'string' ? projects[proj].path : '';
      let told;
      try {
        if (busy) { told = inMonth(path.join(dir, mo, n), from, to); if (told.startsWith('0 ')) continue; }   // a project first used after the month: not part of it
        else { const st = fs.statSync(path.join(dir, mo, n), { bigint: true }); told = st.size + ' ' + st.mtimeNs; }
      } catch (e) { return null; }
      parts.push(mo + '/' + n + ' ' + told + ' ' + where);
    }
  }
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
}

module.exports = { fingerprint, folders, SCAN_VER };
