// Whether a step auto mode refused was done another way after it, so it no longer waits for you to authorize it - one
// rule for the board's list (lib/history.js deniedOpen) and for the page (public/index.html, which the server hands this
// very file inside it: server.js sendPage), not one copy each (asked 2026-12-11: 清單也改用同一套嚴格判斷應該要直接做成
// 共用的函式). Plain JavaScript with no require, so it runs in both.
(function (root, make) {
  const m = make();
  if (typeof module === 'object' && module.exports) module.exports = m; else root.Bypass = m;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  // A step's own words, to tell a refused step done another way after it (asked 2026-12-11: Claude 會自己想辦法越過這一步，
  // 越過之後我就不需要再給他授權了): what it was given - not the description it wrote for you - cut into the words that say what
  // it does (names of files, scripts, commands, parts of paths: 6 characters or more; Chinese: 3 or more), less those every
  // step has. Worked out by the board itself, no Claude asked (no tokens). At most SIG_MAX, each once.
  const SIG_MAX = 80;
  const SIG_COMMON = /^(command|description|Users|Claude|export|PYTHONIOENCODING|PYTHONWARNINGS|utf-8|AppData|scratchpad|python|python3|ignore|content|file_path|old_string|new_string|output_mode|head_limit|timeout|run_in_background|Program|Files|Library|private|Applications|Volumes|Documents|Desktop|Downloads)$/i;
  function sigOf(input) {
    const out = new Set();
    const walk = (v, depth) => {
      if (out.size >= SIG_MAX || depth > 4) return;
      if (typeof v === 'string') {
        for (const t of v.slice(0, 20000).match(/[A-Za-z_][A-Za-z0-9_.-]{5,}|[一-鿿]{3,}/g) || []) { if (!SIG_COMMON.test(t)) out.add(t); if (out.size >= SIG_MAX) return; }
      } else if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); }
      else if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) if (k !== 'description') walk(x, depth + 1); }
    };
    walk(input, 0);
    return [...out];
  }
  // How much of a refused step's words a later step has (0..1); a refused step with fewer than 3 words is not told (0)
  const sigScore = (a, b) => { if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3) return 0; const B = new Set(b); return a.filter((t) => B.has(t)).length / a.length; };
  // The file a step wrote (Write, Edit, MultiEdit, NotebookEdit): its name, for telling a refused step done another way -
  // written into a file, then that file run (asked 2026-12-11: 門檻設高一點，確定繞過直接不顯示給我). Not told from what a
  // command looks like: whether one only looks or does something cannot be read off it (review 2026-12-11: ls and GET of
  // a refused rm or DELETE's target taken as doing it; then -sX DELETE, -Method:Post, kubectl get, terraform plan each told
  // wrongly by a list) - a refused step written into a file that is then run is the one sure way seen (402a55bd, twice).
  const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
  // A path as one form, to tell the file written from the file run: C:\x\a.sh, /c/x/a.sh and c:/x/a.sh are one
  const pathForm = (p) => String(p || '').replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\/([A-Za-z])\//, '$1:/').replace(/^([A-Za-z]):/, (m, d) => d.toLowerCase() + ':');   // (only the drive letter made alike: elsewhere A.sh and a.sh are two files)
  function wroteOf(name, input) {
    if (!WRITE_TOOLS.has(String(name || '')) || !input) return '';
    const p = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : '';
    const base = p.replace(/^.*[\\/]/, '');
    const f = pathForm(p);
    return /^[A-Za-z_][A-Za-z0-9_.-]{5,}$/.test(base) && /^(?:[a-z]:)?\//.test(f) ? joinPath('', f).replace(/^\/(?=[a-z]:)/, '') : '';   // (a whole path: how the run of it is told)
  }
  // The words a step put into the file - what it wrote, not what an Edit took out (old_string: review 2026-12-11, the refused
  // curl taken out of a script by an Edit, the script then run, was told as the curl done)
  function wroteSig(name, input) {
    if (!WRITE_TOOLS.has(String(name || '')) || !input) return [];
    const n = String(name);
    if (n === 'Write') return sigOf({ c: input.content });
    if (n === 'Edit') return sigOf({ c: input.new_string });
    if (n === 'MultiEdit') return sigOf({ c: Array.isArray(input.edits) ? input.edits.map((e) => e && e.new_string) : [] });
    return sigOf({ c: input.new_source });
  }
  // The script files a command surely runs, as whole paths (pathForm). Told by the few ways that surely run one, not by a
  // list of those that do not (review 2026-12-11, rounds 4 and 5: bash -n, perl -wc, php -l, --dry-run, || true, true ||,
  // exit 0;, a # comment, popd - each list of what does not run left one out). Anything else is not told: the refusal
  // then waits for you, the safe side.
  // - the whole command one chain of && (no ;, ||, |, & or a second line - each lets the step go through whatever the
  //   script did, or without running it)
  // - before the run only cd and set -e/-u/-x/-o pipefail (nothing that may end the chain early or change what runs: exit,
  //   test, set -n, export BASH_ENV=, A=1 before the command)
  // - the run: an interpreter with only flags known to run the file (bash -x, python -u, pwsh -File) and then the file, or
  //   the file itself by its path; after the file only plain words (no -flag: --help, --dry-run, -WhatIf)
  // - read as a shell reads: quoted words are words, a here-document's lines and a # comment are text
  // - only plain letters in its path, nothing run inside the words ($(...), `...`), the interpreter by its bare name
  // - its place known: a whole path, or one under the cd before it; one through a variable ($S/x.sh) is not told
  const RUN_BY = /^(?:bash|sh|zsh|ksh|dash|python[0-9.]*|py|node|nodejs|deno|bun|ruby|perl|php|pwsh|powershell|source|\.)(?:\.exe)?$/i;
  const RUN_FLAG = { sh: /^-[xeuv]+$/, py: /^-[uB]+$/, ps: /^-(?:NoProfile|NonInteractive|NoLogo|File)$/i };
  const flagsOf = (prog) => /^(?:bash|sh|zsh|ksh|dash)$/i.test(prog) ? RUN_FLAG.sh : /^(?:python[0-9.]*|py)$/i.test(prog) ? RUN_FLAG.py : /^(?:pwsh|powershell)$/i.test(prog) ? RUN_FLAG.ps : null;
  function shellParts(cmd, ps) {   // (ps: PowerShell's, where \ is a plain letter)
    // here-documents out: their lines are text (cat <<'EOF' ... bash x.sh ... EOF)
    const s = cmd.replace(/(<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*)\n[\s\S]*?(?:\n[ \t]*\3[ \t]*(?=\n|$)|$)/g, '$1');
    const parts = []; let words = [], word = '', has = false, q = '';
    const endWord = () => { if (has) words.push(word); word = ''; has = false; };
    const endPart = (sep) => { endWord(); parts.push({ words, sep }); words = []; };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) { if (ch === q) q = ''; else if (!ps && ch === '\\' && q === '"' && /[$`"\\\n]/.test(s[i + 1] || '')) { word += s[++i]; } else word += ch; continue; }
      if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
      if (ch === '#' && !has) { while (i + 1 < s.length && s[i + 1] !== '\n') i++; continue; }   // (a comment: text to the line's end)
      if (!ps && ch === '\\' && i + 1 < s.length && s[i + 1] !== '\n') { word += s[++i]; has = true; continue; }
      const two = s.slice(i, i + 2);
      if (two === '&&' || two === '||') { endPart(two); i++; continue; }
      if (ch === ';' || ch === '|' || ch === '\n') { endPart(ch); continue; }
      if (ch === '&' && !has && !words.length) continue;   // (& 'x.ps1': PowerShell's call)
      if (ch === '&' && s[i + 1] !== '>' && s[i - 1] !== '>') { endPart('&'); continue; }   // (2>&1, &>: where output goes, not a command sent off)
      if (/\s/.test(ch)) { endWord(); continue; }
      word += ch; has = true;
    }
    endPart('');
    return parts;
  }
  const isWhole = (p) => /^(?:[a-z]:)?\//.test(p);
  function joinPath(dir, rel) {
    const out = [];
    for (const seg of (dir + '/' + rel).split('/')) { if (seg === '.' || (seg === '' && out.length)) continue; if (seg === '..') { if (out.length > 1) out.pop(); continue; } out.push(seg); }
    return out.join('/');
  }
  function ranOf(name, input) {
    const n = String(name || '');
    if ((n !== 'Bash' && n !== 'PowerShell') || !input || typeof input.command !== 'string') return [];
    if (/\$\(|`/.test(input.command)) return [];   // (a command run inside the words: what it does first is not told - review 2026-12-11)
    const parts = shellParts(input.command, n === 'PowerShell').filter((p) => p.words.length);
    if (!parts.length || parts.slice(0, -1).some((p) => p.sep !== '&&') || !/^(?:|\n)$/.test(parts[parts.length - 1].sep)) return [];
    const out = new Set();
    let cwd = null;
    for (const p of parts) {
      const w = p.words;
      if (/^cd$/i.test(w[0]) || /^Set-Location$/i.test(w[0])) {
        const t = w.length === 2 ? pathForm(w[1]) : '';
        cwd = !t || !/^[A-Za-z0-9_.:\/ -]+$/.test(t) ? null : isWhole(t) ? joinPath('', t).replace(/^\/(?=[a-z]:)/, '') : /^\.\.?\//.test(t) ? cwd && joinPath(cwd, t) : null;   // (cd sub: CDPATH may take it elsewhere; ./sub and ../sub it does not)
        continue;
      }
      // (set only to stop on an error or show the steps: set -n, set -o noexec run nothing after them - review 2026-12-11; no
      // variables set: BASH_ENV, ENV, PATH and the like change what runs)
      if (w[0] === 'set' && w.length > 1 && w.slice(1).every((x, j, a) => /^-[eux]+$/.test(x) || (x === '-o' && /^(?:pipefail|errexit|nounset|xtrace)$/.test(a[j + 1] || '')) || (a[j - 1] === '-o' && /^(?:pipefail|errexit|nounset|xtrace)$/.test(x)))) continue;
      const prog = w[0].replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
      let at = 0;
      if (RUN_BY.test(w[0])) {   // (by its bare name: one given by a path - /work/bash - may be anything so named)
        const ok = flagsOf(prog); at = 1;
        while (at < w.length && /^-/.test(w[at])) { if (!ok || !ok.test(w[at])) return []; at++; }
        // (pwsh / powershell load a profile first unless told not to, and it may end before the file - review 2026-12-11)
        if (ok === RUN_FLAG.ps && !w.slice(1, at).some((x) => /^-NoProfile$/i.test(x))) return [];
      }
      const f = w[at] ? pathForm(w[at]) : '', base = f.replace(/^.*\//, '');
      // (after the file only plain words, and output sent only to 2>&1 or the null device: > x.sh, <(...) change what runs)
      if (!f || w.slice(at + 1).some((x) => !/^(?:[A-Za-z0-9_.:\/=,@+ ][A-Za-z0-9_.:\/=,@+ -]*|2>&1|[12&]?>\/dev\/null)$/.test(x)) || !/^[A-Za-z_][A-Za-z0-9_.-]{5,}$/.test(base) || !/\.[A-Za-z0-9]{1,5}$/.test(base) || !/^[A-Za-z0-9_.:\/ -]+$/.test(f) || (!/\//.test(f) && (at === 0 || /^(?:source|\.)$/.test(w[0])))) return [];   // (only plain letters in the path: [ab], {a,b}, *, ~, $, = are expanded or read another way; source x.sh looks in PATH first; anything else before or as the run: not told)
      const whole = isWhole(f) ? joinPath('', f).replace(/^\/(?=[a-z]:)/, '') : cwd && joinPath(cwd, f);
      if (!whole) return [];
      out.add(whole);
      break;   // (what comes after it with && runs only when it went through: it does not change that it ran)
    }
    return [...out];
  }

  // How much of a refused step's words a written file holds before it counts (asked 2026-12-11: 門檻設高一點)
  const BYPASS_AT = 0.7;
  // The step that did a refused one another way, among the steps after it: the refused step written into a file (its
  // words in what was put there), then that file surely run (ranOf) - both gone through, before your next message.
  // steps: what came after the refused step, in order - {kind: 'tool', useId, wrote, wsig, ran, ok} or {kind: 'yours'};
  // ok: its result came and was not an error or a refusal (a step with no result yet is not ok). refusedSig: the refused
  // step's sigOf. -> the index in steps of the run that did it, or -1 (also when you answered first).
  function bypassAt(refusedSig, steps) {
    if (!Array.isArray(refusedSig) || refusedSig.length < 3 || !Array.isArray(steps)) return -1;
    for (let k = 0; k < steps.length; k++) {
      const x = steps[k]; if (!x) continue;
      if (x.kind === 'yours') return -1;
      if (x.kind !== 'tool' || !x.ok || !x.wrote || sigScore(refusedSig, x.wsig) < BYPASS_AT) continue;
      for (let m = k + 1; m < steps.length; m++) {
        const y = steps[m]; if (!y) continue;
        if (y.kind === 'yours') return -1;
        if (y.kind === 'tool' && y.ok && Array.isArray(y.ran) && y.ran.includes(x.wrote)) return m;
      }
    }
    return -1;
  }
  // What a step carries for bypassAt, from its tool name and input (the transcript's tool_use)
  const stepOf = (name, input) => { const wrote = wroteOf(name, input); const ran = ranOf(name, input); return { sig: sigOf(input), wrote: wrote || undefined, wsig: wrote ? wroteSig(name, input) : undefined, ran: ran.length ? ran : undefined }; };

  return { SIG_MAX, BYPASS_AT, sigOf, sigScore, wroteOf, wroteSig, ranOf, stepOf, bypassAt };
});
