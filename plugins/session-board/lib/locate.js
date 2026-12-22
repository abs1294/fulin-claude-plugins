'use strict';
// A file too big to upload (over 30 MB) that was picked on this computer: the browser does not say where it is, only its
// name, size and last-modified time. It is looked for in the folders people keep their files in - Desktop, Documents,
// Downloads, Videos, Pictures, OneDrive (also where Windows has them moved, another drive) - and what has all three the
// same is taken as that file. Its path then goes into the message, the way an upload's does: Claude reads it from there.
//
// Bounded on purpose: so many levels deep, so many folder entries, so many seconds - and never the whole disk.
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEPTH = 6;
const MAX_ENTRIES = 300000;
const MAX_MS = 4000;
const MTIME_SLACK = 2000;   // FAT/exFAT drives keep times to 2 seconds
// folders a person's own file is never in (and that are big to walk)
const SKIP = /^(node_modules|\.git|\.svn|\.hg|\$recycle\.bin|system volume information|appdata|library|\.cache|\.npm|\.nuget|\.gradle|\.m2|__pycache__|\.venv|venv)$/i;

// the folders to look in, most likely first; extra = where this computer has them (known-folders.ps1 on Windows)
// (Windows names are one whatever their case; a Mac or Linux disk may keep two that differ only in it)
function roots(extra = [], home = os.homedir(), win = process.platform === 'win32') {
  const out = [], seen = new Set();
  const add = (p) => {
    if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p)) return;
    // (by where the folder really is: a shortcut to one already listed is that one, not walked twice)
    // (and by what it is: a Mac's disk does not tell case apart either, so /Users/me/X and /USERS/ME/X are one folder)
    let key;
    try {
      const real = fs.realpathSync(p), st = fs.statSync(real, { bigint: true });
      if (!st.isDirectory()) return;
      // (on Windows the path, its case aside: there every drive's dev is 0 and each drive's root has the same file ID, so
      // C:\ and D:\ would be one)
      key = win ? real.toLowerCase() : st.ino ? 'i' + st.dev + ':' + st.ino : real;
    } catch (e) { return; }
    if (seen.has(key)) return;
    seen.add(key); out.push(path.resolve(p));
  };
  for (const p of extra) add(p);
  for (const n of ['Desktop', 'Downloads', 'Documents', 'Videos', 'Movies', 'Pictures']) add(path.join(home, n));
  for (const v of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) add(process.env[v]);
  try { for (const n of fs.readdirSync(home)) if (/^OneDrive\b/i.test(n)) add(path.join(home, n)); } catch (e) {}
  // a Mac keeps the cloud folders under Library (which is not walked): OneDrive, Google Drive, Dropbox… in CloudStorage,
  // iCloud Drive in Mobile Documents - each taken as a place to look in itself
  const cloud = path.join(home, 'Library', 'CloudStorage');
  try { for (const n of fs.readdirSync(cloud)) add(path.join(cloud, n)); } catch (e) {}
  add(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  return out;
}

// { name, size, mtime? (ms) } -> { path } of the one file that has them, or { path: null, why }
// A folder that takes long to read at all (a cloud folder offline, a network drive) is not waited for past the time either:
// the answer is given then, and the walk left behind stops at its next entry.
async function find(want, dirs, opts = {}) {
  const name = String((want && want.name) || ''), size = Number(want && want.size), mtime = Number(want && want.mtime);
  if (!name || /[\\/]/.test(name) || !(size > 0)) return { path: null, why: 'bad' };
  const ms = opts.maxMs || MAX_MS, state = { stop: false };
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => { state.stop = true; res({ path: null, why: 'cut' }); }, ms + 250); });
  try { return await Promise.race([walk(name, size, mtime, dirs, opts, state), late]); } finally { clearTimeout(timer); }
}

async function walk(name, size, mtime, dirs, opts, state) {
  const depthMax = opts.depth || DEPTH, maxEntries = opts.maxEntries || MAX_ENTRIES, until = Date.now() + (opts.maxMs || MAX_MS);
  // (a Mac folder may give é as e + its accent, the browser as one letter: both made the same before they are compared)
  const same = (n) => n.normalize('NFC').toLowerCase(), lower = same(name), hits = [];
  let entries = 0, cut = false;
  // level by level, every root's first level before any deeper one: the file is usually near the top
  let level = dirs.map((d) => d);
  // found on one level: the deeper ones are not walked (the nearest is the one)
  for (let depth = 0; depth <= depthMax && level.length && !cut && !hits.length; depth++) {
    const next = [];
    for (const dir of level) {
      if (cut) break;
      // read entry by entry, the limits looked at for each: one folder of a million files stops it as well
      let d;
      try { d = await fs.promises.opendir(dir); } catch (e) { continue; }
      try {
        for await (const e of d) {
          if (++entries > maxEntries || Date.now() > until || state.stop) { cut = true; break; }
          if (e.isDirectory()) { if (!SKIP.test(e.name) && !e.name.startsWith('.')) next.push(path.join(dir, e.name)); continue; }
          if (!e.isFile() || same(e.name) !== lower) continue;
          const p = path.join(dir, e.name);
          try {
            const st = await fs.promises.stat(p);
            if (st.size !== size) continue;
            if (mtime > 0 && Math.abs(st.mtimeMs - mtime) > MTIME_SLACK) continue;
            hits.push({ p, off: mtime > 0 ? Math.abs(st.mtimeMs - mtime) : 0 });
          } catch (err) {}
        }
      } catch (e) {}   // (a folder that cannot be read on: what was read of it counts)
      // (for await closes the folder when left by break; one that threw is closed here)
      try { await d.close(); } catch (e) {}
    }
    level = next;
  }
  // (one found before the limit is still that file)
  if (!hits.length) return { path: null, why: cut ? 'cut' : 'none' };
  hits.sort((a, b) => a.off - b.off);
  return { path: hits[0].p, more: hits.length - 1 };
}

module.exports = { roots, find, walk, SKIP };
