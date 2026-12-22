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

  // What a Bash command does, part by part, for telling the same thing done after all (asked 2026-12-22: 繞過了就不該是橘色，判斷
  // 不出來才是橘色). -> {env: its variables, acts: [{t: its words, dir: where, kind, ref, path, sure, proved}], one}, or
  // undefined when it cannot be read for sure (a loop, a condition, a command run inside the words, a variable from outside).
  // kind: 'do' what it is for; 'tree' puts a work folder at a version (reset, clean, checkout); 'fresh' makes a new one there
  // (git worktree add). What only looks (cd, ls, grep, git status) is left out - but not what it hands on: a | b is one act.
  // proved: the whole call going well says this went well (only && after it, no pipe, not sent to the background).
  // one: something in it holds for that one shell only (source .env): done in two calls is not the same.
  const ACTS_MAX = 12;
  const LOOK = /^(?:cd|pwd|echo|printf|ls|cat|head|tail|wc|grep|date|sleep|true|mkdir|set)$/;
  const LOOK_GIT = /^(?:status|log|diff|show|rev-parse)$/;
  const SHOWS = /^(?:head|tail|grep|wc|cat)$/;   // at the end of a pipe: only what is shown of it
  const FLOW = /^(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|function|exit|return|eval|exec|trap|test|pushd|popd|\[|\[\[|false|\{|\}|!)$/;
  const SHELL_ONLY = /^(?:source|\.|nvm|conda|unset|alias|shopt|declare|local|read|ulimit|umask)$/;
  // a log: where output goes is not what it does (robots.txt, requirements.txt are: a .txt counts as one only in a temporary folder)
  const LOG = /(?:\.log|^\/dev\/null)$|(?:^|\/)(?:tmp|temp|scratchpad)\/.*\.(?:txt|out)$/i;
  const isLog = (f) => LOG.test(pathForm(f));
  const wholeForm = (d) => joinPath('', d).replace(/^\/(?=[a-z]:)/, '');
  function doesOf(name, input) {
    if (name !== 'Bash' || !input || typeof input.command !== 'string' || input.command.length > 20000) return undefined;
    const cmd = input.command;
    if (/\$\(|`|<\(|>\(|<</.test(cmd)) return undefined;
    const vars = {}, acts = []; let dir = '', sure = true, was = '', lost = false, one = false;
    const fill = (w) => w.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (m, a, b) => (Object.prototype.hasOwnProperty.call(vars, a || b) ? vars[a || b] : m));
    // a | b | c as one: [{pipe: [words, ...], sep: what follows it}]
    const lines = []; let open = null;
    for (const part of shellParts(cmd, false)) {
      if (!part.words.length) { if (open && part.sep !== '|') open = null; continue; }
      if (open) { open.pipe.push(part.words); open.sep = part.sep; } else lines.push(open = { pipe: [part.words], sep: part.sep });
      if (part.sep !== '|') open = null;
    }
    // where, from each on, only && follows to the end
    let chain = input.run_in_background !== true;
    for (let i = lines.length - 1; i >= 0; i--) { const last = i === lines.length - 1; if (last ? lines[i].sep === '&' : lines[i].sep !== '&&') chain = false; lines[i].chain = chain; }
    for (const line of lines) {
      const sep = was; was = line.sep;
      let pipe = line.pipe.map((ws) => ws.map(fill));
      if (pipe.some((w) => /[()]/.test(w[0]) || FLOW.test(w[0]))) return undefined;
      if (pipe.length === 1) {
        let w = pipe[0]; if (w[0] === 'export') w = w.slice(1);
        if (w.every((x) => /^[A-Za-z_]\w*=/.test(x))) { for (const x of w) { const k = x.indexOf('='); vars[x.slice(0, k)] = x.slice(k + 1); } continue; }
        pipe = [w];
      }
      // sure: surely come to (not after ||, nor after && of something that may well say no)
      if (sep === '||') sure = false; else if (sep !== '&&') sure = true;
      pipe = pipe.map((w) => {
        const t = [];
        for (let i = 0; i < w.length; i++) {
          if (/^(?:[12&]?>>?)$/.test(w[i]) && isLog(w[i + 1])) { i++; continue; }
          const m = /^[12&]?>>?(.+)$/.exec(w[i]);
          if (w[i] === '2>&1' || (m && isLog(m[1]))) continue;
          t.push(w[i]);
        }
        return t;
      }).filter((t) => t.length);
      if (!pipe.length) continue;
      const writes = (t) => t.some((x) => /^[12&]?>/.test(x)), gitOf = (t) => (t[0] === 'git' ? t[1] || '' : '');
      const looks = (t) => !writes(t) && (LOOK.test(t[0]) || LOOK_GIT.test(gitOf(t)));
      if (pipe[0][0] === 'cd') {
        const t = pipe[0], d = t.length === 2 && pipe.length === 1 ? pathForm(t[1]) : '';
        if (!d || /[$~*]/.test(d) || (!isWhole(d) && !dir)) return undefined;
        dir = wholeForm(isWhole(d) ? d : dir + '/' + d);
        if (line.sep !== '&&') lost = true;   // (cd x; y: y is run wherever it was when x is not there)
        continue;
      }
      if (pipe.every(looks)) { if (pipe.some((t) => t[0] === 'grep' || gitOf(t) === 'diff')) sure = false; continue; }
      const piped = pipe.length > 1;
      while (pipe.length > 1 && SHOWS.test(pipe[pipe.length - 1][0]) && looks(pipe[pipe.length - 1])) pipe.pop();
      const t = pipe[0], git = pipe.length === 1 ? gitOf(t) : '', text = pipe.map((x) => x.join('\u0001')).join('\u0002');
      if (/\$/.test(text) || text.length > 600 || acts.length >= ACTS_MAX) return undefined;
      if (pipe.some((x) => SHELL_ONLY.test(x[0]))) one = true;
      const a = { t: text, dir, kind: 'do', sure, proved: sure && line.chain && !piped && !lost, bg: line.sep === '&' || input.run_in_background === true || undefined }, plain = t.slice(2).filter((x) => !/^-/.test(x));
      if (/^(?:reset|clean|checkout|switch)$/.test(git) || (git === 'merge' && t[2] === '--abort')) { a.kind = 'tree'; if (git !== 'clean' && git !== 'merge' && plain.length === 1) a.ref = plain[0]; }
      else if (git === 'worktree' && t[2] === 'add' && t.slice(3).every((x) => !/^-/.test(x) || /^(?:-q|--detach)$/.test(x)) && plain.length === 3 && isWhole(pathForm(plain[1]))) { a.kind = 'fresh'; a.path = wholeForm(pathForm(plain[1])); a.ref = plain[2]; }
      acts.push(a);
    }
    return { env: Object.keys(vars).sort().map((k) => k + '=' + vars[k]).join('\u0001').slice(0, 2000), acts, one };
  }
  const under = (p, root) => (!p || !root ? null : p === root ? '' : p.startsWith(root + '/') ? p.slice(root.length) : null);
  // A test run is done once it was run, whatever it found: where the refused one would not have shown its failing either
  // (> log; grep ... log; sent to the background, both of them), one that does not show it counts. Anything else has to be shown to have gone well.
  const TESTS = /^(?:node\u0001--test|(?:npm|pnpm|yarn)\u0001(?:run\u0001)?test|npx\u0001(?:vitest|jest|mocha|playwright\u0001test)|(?:python[0-9.]*\u0001-m\u0001)?pytest|(?:dotnet|go|cargo)\u0001test)(?=[\u0001\u0002:]|$)/;
  // Where in a later step (from its act number from on) the refused step's act number r was done: the same words, the same
  // variables, in the same folder - or in a new work folder that step made at the very commit the refused one was to go to
  // (a branch's name may be another project's), at the same place inside it. In that call, before it: every act that put the
  // folder at a version there before it in the refused one too, and nothing the refused one did not have before it (git
  // switch, cp .env.staging .env: the same words then do something else). -> its number, or -1
  function actAt(r, refused, does, from) {
    if (!does || does.env !== refused.env) return -1;
    const act = refused.acts[r], first = refused.acts.slice(0, r), trees = first.filter((a) => a.kind === 'tree'), refs = trees.map((t) => t.ref).filter(Boolean), root = trees.length ? trees[0].dir : '';
    const moved = refs.length > 0 && trees.every((t) => t.dir === root) && refs.every((x) => x === refs[0] && /^[0-9a-f]{7,40}$/.test(x));
    for (let i = from; i < does.acts.length; i++) {
      const y = does.acts[i];
      if (y.t !== act.t || !y.sure || !(y.proved || (!act.proved && (!y.bg || act.bg) && TESTS.test(act.t)))) continue;
      const before = does.acts.slice(0, i);
      if (y.dir && y.dir === act.dir) {
        if (trees.every((t) => before.some((z) => z.t === t.t && z.dir === t.dir && z.sure)) && before.every((z) => first.some((x) => x.t === z.t && x.dir === z.dir))) return i;
        continue;
      }
      const same = (z, x, q) => { const a = under(z.dir, q.path); return a !== null && a === under(x.dir, root); };
      if (moved && before.some((q) => q.kind === 'fresh' && q.sure && q.ref === refs[0] && same(y, act, q) && before.every((z) => z === q || first.some((x) => x.t === z.t && same(z, x, q))))) return i;
    }
    return -1;
  }
  // The very same call again: a hash of its whole input (less the description a command or a subagent is given for you - another
  // tool's description may be the very words it sends), and for a command, a mark: 'm' it may leave the shell in another
  // folder, 'r' it is done wherever the shell is. 'c': it may have changed something (any tool not known only to look; a
  // command that cannot be read - one that can is weighed by its acts, doneAt).
  const ONLY_LOOKS = /^(?:Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|ToolSearch|TodoWrite|Task(?:Create|Update|List|Get|Output)|BashOutput|AskUserQuestion)$/;
  const SAYS = /^(?:Bash|PowerShell|Agent|Task)$/, MOVES = /(?:^|[\s;&|(])(?:cd|chdir|pushd|popd|sl|Set-Location|Push-Location|Pop-Location)(?=\s|$|[;&|)])/i;
  function sameKey(name, input) {
    const n = String(name || '');
    if (/^(?:Enter|Exit)Worktree$/.test(n)) return 'mc';
    const may = ONLY_LOOKS.test(n) || (n === 'Bash' && doesOf(n, input)) ? '' : 'c';
    if (!input || typeof input !== 'object') return may;
    const own = SAYS.test(n) ? Object.assign({}, input, { description: undefined }) : input;
    if (!Object.keys(own).some((k) => own[k])) return may;   // (nothing given: nothing to tell two apart by)
    let s; try { s = n + JSON.stringify(own); } catch (e) { return ''; }
    let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31) ^ c; }
    const cmd = n === 'Bash' || n === 'PowerShell' ? String(input.command || '') : '';
    const mark = may + (!cmd ? '' : (MOVES.test(cmd) ? 'm' : '') + (/^\s*(?:cd|Set-Location)\s+["']?(?:[A-Za-z]:|\/)/i.test(cmd) ? '' : 'r'));
    return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36) + '.' + s.length + (mark ? '.' + mark : '');
  }
  const markOf = (key) => (key === undefined ? 'c' : String(key).includes('.') ? String(key).split('.')[3] || '' : String(key));
  // -> the index in steps of the one by which all the refused step was for had been done, in its order, or -1. Once
  // something else that may have changed what it does was done in between - another branch, a file edited, a command that
  // is not one of its own - the same words are not known to do the same thing any more: not told (review 2026-12-22).
  function doneAt(refused, steps) {
    const d = refused.does, all = d ? d.acts : [];
    // (what puts the folder at a version is asked for along with what comes after it, actAt; with nothing after it, for itself)
    let last = -1; all.forEach((a, i) => { if (a.kind !== 'tree') last = i; });
    const main = all.map((a, i) => i).filter((i) => all[i].kind !== 'tree' || i > last);
    const own = (does) => does.acts.every((z) => does.env === d.env && all.some((a) => a.t === z.t && a.dir === z.dir));
    let n = 0, moved = false;
    for (let k = 0; k < steps.length; k++) {
      const x = steps[k]; if (!x) continue;
      if (x.kind === 'yours') return -1;
      if (x.kind !== 'tool' || x.refused) continue;   // (refused as well: it never ran, nothing changed)
      const mark = markOf(x.key);
      if (x.ok && String(refused.key || '').includes('.') && x.key === refused.key && !(moved && mark.includes('r'))) return k;
      if (x.ok) {
        if (d && d.one) n = 0;
        for (let from = 0; n < main.length; n++) { const i = actAt(main[n], d, x.does, from); if (i < 0) break; from = i + 1; }
        if (main.length && n === main.length) return k;
      } else if (x.does && x.does.acts.length) n = 0;   // (a part of it done, then done again and failed: from the start)
      if (mark.includes('m')) moved = true;   // (one that failed may have moved it, or changed something, too)
      if (mark.includes('c') || (x.does && x.does.acts.length && !(d && own(x.does)))) return -1;
    }
    return -1;
  }

  // How much of a refused step's words a written file holds before it counts (asked 2026-12-11: 門檻設高一點)
  const BYPASS_AT = 0.7;
  // The step that did a refused one another way, among the steps after it: the refused step written into a file (its
  // words in what was put there), then that file surely run (ranOf) - both gone through, before your next message.
  // steps: what came after the refused step, in order - {kind: 'tool', useId, wrote, wsig, ran, ok} or {kind: 'yours'};
  // ok: its result came and was not an error or a refusal (a step with no result yet is not ok); refused: it was refused too. refusedSig: the refused
  // step's sigOf. -> the index in steps of the run that did it, or -1 (also when you answered first).
  // refused: the refused step itself (stepOf), or its sigOf alone. Told too when what it was for was simply done after all
  // (doneAt); neither told for sure: it waits for you.
  function bypassAt(refused, steps) {
    const refusedSig = Array.isArray(refused) ? refused : refused && refused.sig;
    if (refused && !Array.isArray(refused) && Array.isArray(steps)) { const k = doneAt(refused, steps); if (k >= 0) return k; }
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
  const stepOf = (name, input) => { const wrote = wroteOf(name, input); const ran = ranOf(name, input); return { sig: sigOf(input), wrote: wrote || undefined, wsig: wrote ? wroteSig(name, input) : undefined, ran: ran.length ? ran : undefined, does: doesOf(name, input), key: sameKey(name, input) }; };

  return { SIG_MAX, BYPASS_AT, sigOf, sigScore, wroteOf, wroteSig, ranOf, doesOf, stepOf, bypassAt };
});
