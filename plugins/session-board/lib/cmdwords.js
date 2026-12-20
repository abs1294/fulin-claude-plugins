'use strict';
// A shell command line -> the commands it runs, one string each, its first word the program (2026-12-20).
//
// What it is for: the deny/ask rules and agent tool limits carried to Codex/Copilot/Gemini (Bash(rm:*),
// Bash(git push:*)) are judged on these. It is a guard against slips, not a sandbox: a command written to get past
// it on purpose can (a variable holding the program name, an alias, a script file). What it does is take the line
// apart the way a shell does, then look at the first word of every command - so spelling a command differently
// (\rm, "rm", r\m, a tab, { rm; }, if ...; then rm; fi, time -p rm, sudo -u x rm, git -C dir push) is the same
// command, rather than one more way around a list of known spellings (review 2026-12-20: each of those got past the
// pattern list this replaces).
//
// The rule, in order:
//   1. split into words: quotes and backslash escapes removed, spaces and tabs separate words; a backslash before a
//      letter or digit is kept (a Windows path, C:\tools\rm.exe), every other backslash escapes the next character;
//   2. split into commands at ; & && | || |& newlines ( ) and at { } standing alone; $( ), `...`, <( ) and >( ) are
//      commands of their own, taken out and judged too; redirections (> f, 2>&1, &> f, < f, <<< w) are dropped;
//   3. in each command drop what only leads up to the program: shell keywords (if then else elif fi do done while
//      until ! { } time), VAR=value, and wrappers that run the rest (sudo doas env nice nohup setsid stdbuf timeout
//      ionice command builtin exec busybox xargs, each with its own options); eval, sh/bash -c '...', powershell
//      -Command ..., cmd /c ... and env -S '...' have their text taken apart again; find -exec ... ; is one more command;
//   4. the program is the file name without its folder or .exe (/bin/rm, C:\x\rm.exe -> rm), PowerShell's
//      Remove-Item/ri/del/erase are rm; for git the global options (-C dir, -c k=v, --git-dir=..., --no-pager ...)
//      are dropped so the subcommand follows git.
//
// Self-contained (nothing from outside this function): the hook shim carries a copy of it (lib/portability.js).
function commandSegments(line, depth) {
  depth = depth || 0;
  const out = [];
  if (depth > 8) return out;
  const s = String(line == null ? '' : line);
  const closeOf = (str, open) => {   // the index of the ) closing the ( at open, quotes respected
    let d = 0, q = '';
    for (let j = open; j < str.length; j++) {
      const c = str[j];
      if (q) { if (c === q) q = ''; else if (c === '\\' && q === '"') j++; continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (c === '\\') { j++; continue; }
      if (c === '(') d++;
      else if (c === ')') { d--; if (d === 0) return j; }
    }
    return str.length;
  };
  const inner = (text) => { for (const x of commandSegments(text, depth + 1)) out.push(x); };
  // 1 + 2: words, commands
  const cmds = [[]];
  let word = null, drop = false;
  const endWord = () => {
    if (word === null) return;
    if (drop) drop = false; else cmds[cmds.length - 1].push(word);
    word = null;
  };
  const cut = () => { endWord(); drop = false; if (cmds[cmds.length - 1].length) cmds.push([]); };
  const add = (t) => { word = (word === null ? '' : word) + t; };
  const BT = String.fromCharCode(96);
  const heredocs = [];   // opened on the current line, bodies read at its end
  for (let i = 0; i < s.length; i++) {
    const ch = s[i], nx = s[i + 1];
    if (ch === '\\') {
      if (nx === '\n') { i++; continue; }                       // line continuation
      if (nx === undefined) { add(ch); continue; }
      if (/[A-Za-z0-9]/.test(nx)) { add(ch); continue; }         // C:\tools\rm.exe; \rm is sorted out in step 4
      add(nx); i++; continue;
    }
    if (ch === "'") {
      const e = s.indexOf("'", i + 1), end = e < 0 ? s.length : e;
      add(s.slice(i + 1, end)); i = end; continue;
    }
    if (ch === '"') {
      let j = i + 1, buf = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        const c = s[j];
        if (c === '\\' && j + 1 < s.length && '"\\$\n'.includes(s[j + 1])) { buf += s[++j]; continue; }
        if (c === '\\' && s[j + 1] === BT) { buf += BT; j++; continue; }
        if (c === '$' && s[j + 1] === '(') { const e = closeOf(s, j + 1); inner(s.slice(j + 2, e)); buf += '_'; j = e; continue; }
        if (c === BT) { const e = s.indexOf(BT, j + 1), end = e < 0 ? s.length : e; inner(s.slice(j + 1, end)); buf += '_'; j = end; continue; }
        buf += c;
      }
      add(buf); i = j; continue;
    }
    if (ch === '$' && nx === '(') {
      const e = closeOf(s, i + 1);
      if (s[i + 2] !== '(') inner(s.slice(i + 2, e));             // $(( )) is arithmetic, $( ) a command
      add('_'); i = e; continue;
    }
    if (ch === BT) { const e = s.indexOf(BT, i + 1), end = e < 0 ? s.length : e; inner(s.slice(i + 1, end)); add('_'); i = end; continue; }
    if ((ch === '<' || ch === '>') && nx === '(') { endWord(); const e = closeOf(s, i + 1); inner(s.slice(i + 2, e)); i = e; continue; }
    if (ch === '<' && nx === '<' && s[i + 2] !== '<') {
      // A here-document (<<EOF, <<-EOF, <<'EOF'): its lines are taken apart as commands too. Most are text on stdin,
      // but too many ways run them (cat <<EOF | bash, source /dev/stdin <<EOF, eval "$(cat <<EOF)", an unquoted
      // $(...) in the body) to tell which: this is a guard against slips, so it errs to blocking (review 2026-12-20).
      if (word !== null && /^\d+$/.test(word)) word = null; else endWord();
      let j = i + 2;
      const dash = s[j] === '-';
      if (dash) j++;
      while (s[j] === ' ' || s[j] === '\t') j++;
      let delim = '';
      for (; j < s.length && !/[\s;&|<>()]/.test(s[j]); j++) {
        const c = s[j];
        if (c === "'" || c === '"') { const e = s.indexOf(c, j + 1), end = e < 0 ? s.length : e; delim += s.slice(j + 1, end); j = end; continue; }
        if (c === '\\' && j + 1 < s.length) { delim += s[++j]; continue; }
        delim += c;
      }
      heredocs.push({ delim, dash, cmd: cmds[cmds.length - 1] });
      i = j - 1; continue;
    }
    if (ch === '\n' && heredocs.length) {
      // The here-documents opened on this line: their bodies follow it, each up to its delimiter line.
      let j = i + 1;
      for (const h of heredocs) {
        const body = [];
        while (j < s.length) {
          let e = s.indexOf('\n', j); if (e < 0) e = s.length;
          let ln = s.slice(j, e); j = e + 1;
          if (ln.endsWith('\r')) ln = ln.slice(0, -1);
          if ((h.dash ? ln.replace(/^\t+/, '') : ln) === h.delim) break;
          body.push(ln);
        }
        inner(body.join('\n'));
      }
      heredocs.length = 0;
      cut();
      i = j - 1; continue;
    }
    if (ch === '<' || ch === '>' || (ch === '&' && nx === '>')) {
      if (word !== null && /^\d+$/.test(word)) word = null; else endWord();   // 2>&1: the 2 is the redirection's
      let j = i + 1;
      while (j < s.length && '<>&|-'.includes(s[j])) j++;          // >> >& >| &> &>> << <<- <<< <&
      i = j - 1;
      if (/^\d$/.test(s[j] || '') && !/[^\s;&|)]/.test(s[j + 1] || ' ')) { i = j; continue; }   // >&2: the fd
      drop = true; continue;                                       // the next word is where it goes
    }
    if (ch === '{' && word === null && /\s/.test(nx || ' ')) { cut(); continue; }   // { cmd; } - not {a,b} or ${x}
    if (ch === '}' && word === null) { cut(); continue; }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '(' || ch === ')') {
      cut();
      if ((ch === '&' || ch === '|' || ch === ';') && nx === ch) i++;
      else if (ch === '|' && nx === '&') i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') { endWord(); continue; }
    add(ch);
  }
  cut();
  // 3 + 4: what runs
  const KEYWORDS = ['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'esac'];
  const takes = (opts, w) => opts.includes(w);
  const skipOpts = (w, withArg, o = {}) => {   // drop leading options; withArg: those that take the next word
    while (w.length && /^-/.test(w[0]) && w[0] !== '-') {
      const x = w.shift();
      if (x === '--') break;
      if (o.digits && /^-\d+$/.test(x)) continue;
      if (!x.includes('=') && takes(withArg, x)) w.shift();
    }
  };
  const prog = (w0) => {
    let p = String(w0);
    const winPath = /^[A-Za-z]:[\\/]|^\\\\|^\.{1,2}\\/.test(p);
    p = winPath ? p.split(/[\\/]/).pop() : p.replace(/\\/g, '').split('/').pop();
    p = p.replace(/\.exe$/i, '');
    if (/^(?:Remove-Item|ri|del|erase)$/i.test(p)) p = 'rm';
    return p;
  };
  const one = (w0) => {
    const w = w0.slice();
    for (let guard = 0; guard < 40 && w.length; guard++) {
      const p = prog(w[0]);
      if (KEYWORDS.includes(w[0])) { w.shift(); continue; }
      if (/^(?:for|select|case|function)$/.test(w[0])) return;        // a loop/case head names no program
      if (/^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/.test(w[0])) { w.shift(); continue; }   // VAR=value
      if (p === 'time') { w.shift(); skipOpts(w, []); continue; }
      if (p === 'sudo' || p === 'doas') { w.shift(); skipOpts(w, ['-u', '-g', '-h', '-p', '-C', '-D', '-T', '-r', '-t', '-U', '--user', '--group', '--host', '--prompt', '--close-from', '--chdir', '--command-timeout', '--role', '--type', '--other-user']); continue; }
      if (p === 'env') {
        w.shift();
        while (w.length && /^-/.test(w[0])) {
          const x = w.shift();
          if (x === '--') break;
          if (x === '-S' || x === '--split-string') { inner(w.splice(0).join(' ')); return; }
          if (/^--split-string=/.test(x)) { inner(x.slice(15) + ' ' + w.splice(0).join(' ')); return; }
          if (/^-S./.test(x)) { inner(x.slice(2) + ' ' + w.splice(0).join(' ')); return; }
          if (['-u', '--unset', '-C', '--chdir'].includes(x)) w.shift();
        }
        continue;
      }
      if (p === 'nice') { w.shift(); skipOpts(w, ['-n', '--adjustment'], { digits: true }); continue; }
      if (p === 'ionice') { w.shift(); skipOpts(w, ['-c', '-n', '-p', '-P', '-u', '--class', '--classdata']); continue; }
      if (p === 'stdbuf') { w.shift(); skipOpts(w, ['-i', '-o', '-e', '--input', '--output', '--error']); continue; }
      if (p === 'timeout') {
        w.shift(); skipOpts(w, ['-s', '-k', '--signal', '--kill-after']);
        if (w.length && /^[0-9.]+[smhd]?$/.test(w[0])) w.shift();
        continue;
      }
      // command -v / -V rm asks where rm is, it does not run it (type, which, hash are programs of their own)
      if (p === 'command') {
        let k = 1;
        for (; k < w.length && /^-./.test(w[k]) && w[k] !== '--'; k++) if (/[vV]/.test(w[k])) { out.push(w.join(' ')); return; }
      }
      if (p === 'nohup' || p === 'setsid' || p === 'builtin' || p === 'command' || p === 'unbuffer') { w.shift(); skipOpts(w, []); continue; }
      if (p === 'exec') { w.shift(); skipOpts(w, ['-a']); continue; }
      if (p === 'busybox') { w.shift(); continue; }
      if (p === 'eval') { w.shift(); inner(w.join(' ')); return; }
      if (p === 'xargs') { w.shift(); skipOpts(w, ['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a', '--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-lines', '--max-chars', '--eof', '--replace']); continue; }
      if (/^(?:bash|sh|zsh|dash|ksh|mksh|fish|ash)$/.test(p)) {
        const r = w.slice(1);
        let text = null;
        while (r.length && /^[-+]/.test(r[0])) {
          const x = r.shift();
          if (x === '--' || x === '-') break;
          if (/^[-+]o$/.test(x) || x === '--rcfile' || x === '--init-file') { r.shift(); continue; }
          if (/^-[A-Za-z]*c[A-Za-z]*$/.test(x)) { text = r.length ? r.shift() : ''; break; }
        }
        if (text !== null) { inner(text); return; }
        break;
      }
      if (/^(?:powershell|pwsh)$/i.test(p)) {
        const r = w.slice(1);
        while (r.length && /^[-/]/.test(r[0])) {
          const x = r.shift();
          if (/^[-/](?:c|co|com|comm|comma|comman|command)$/i.test(x)) { inner(r.join(' ')); return; }
          if (/^[-/](?:e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i.test(x)) {
            let t = ''; try { t = Buffer.from(String(r[0] || ''), 'base64').toString('utf16le'); } catch (e) {}
            inner(t); return;
          }
          if (/^[-/](?:f|file|ex|executionpolicy|wd|workingdirectory|o|outputformat|i|inputformat|v|version|config|configurationname|w|windowstyle|psc|psconsolefile)$/i.test(x)) r.shift();
        }
        if (r.length) { inner(r.join(' ')); return; }   // powershell rm x: the rest is a command
        break;
      }
      if (/^cmd$/i.test(p)) {
        const r = w.slice(1);
        while (r.length && /^\/[A-Za-z](?::\S*)?$/.test(r[0])) {
          const x = r.shift();
          if (/^\/[ck]$/i.test(x)) { inner(r.join(' ')); return; }
        }
        break;
      }
      break;
    }
    if (!w.length) return;
    const p = prog(w[0]);
    // find ... -exec cmd ... ; : the command it runs is one more
    if (p === 'find') {
      for (let k = 1; k < w.length; k++) {
        if (/^-(?:exec|execdir|ok|okdir)$/.test(w[k])) {
          let e = k + 1;
          while (e < w.length && w[e] !== ';' && w[e] !== '+') e++;
          one(w.slice(k + 1, e));
          k = e;
        }
      }
    }
    if (p === 'git') {
      const r = w.slice(1);
      while (r.length && /^-/.test(r[0])) {
        const x = r.shift();
        if (x === '--') break;
        if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path', '--list-cmds'].includes(x) && x !== '--exec-path') r.shift();
      }
      out.push(['git'].concat(r).join(' '));
      return;
    }
    out.push([p].concat(w.slice(1)).join(' '));
  };
  for (const c of cmds) if (c.length) one(c);
  return out;
}

module.exports = { commandSegments };
