#!/usr/bin/env node
// Rebuilds ansic-bash.json from what bash itself prints: runs ansic-bash-gen.sh (printf only - nothing is run) and
// pairs each line's bytes with the $'...' literal written on the matching emit line. Run: node ansic-bash-build.js
// [path-to-bash]. Needs bash 4.2 or later; on macOS install a newer bash and pass its path.
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const dir = __dirname;
const gen = path.join(dir, 'ansic-bash-gen.sh');
const bash = process.argv[2] || 'bash';
const run = cp.spawnSync(bash, [gen], { encoding: 'utf8', input: '', windowsHide: true });
if (run.status !== 0) { process.stderr.write(String(run.stderr || run.error || 'bash failed') + '\n'); process.exit(1); }
// The literal is what sits between $' and its closing quote, read the way bash's lexer reads it (a backslash takes
// the next character), so a literal holding \' is kept whole.
const literalOf = (line) => {
  const i = line.indexOf(" $'");
  let e = i + 3;
  while (e < line.length && line[e] !== "'") e += line[e] === '\\' ? 2 : 1;
  return line.slice(i + 3, e);
};
const lits = fs.readFileSync(gen, 'utf8').split('\n').filter((l) => /^emit /.test(l)).map(literalOf);
const hex = run.stdout.split('\n').filter(Boolean).map((l) => l.split('\t')[1] || '');
if (lits.length !== hex.length) { process.stderr.write('emit lines ' + lits.length + ', output lines ' + hex.length + '\n'); process.exit(1); }
const rows = lits.map((lit, i) => ({ lit, bash: Buffer.from(hex[i], 'hex').toString('latin1') }));
fs.writeFileSync(path.join(dir, 'ansic-bash.json'), JSON.stringify(rows, null, 1) + '\n');
console.log('ansic-bash.json: ' + rows.length + ' rows');
