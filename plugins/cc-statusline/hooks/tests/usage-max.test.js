#!/usr/bin/env node
// A message stands in a transcript several times and its copies differ: the first can be written while the reply is still
// coming, the last can be all zeros. Both readers (scripts/lib-records.js, scripts/lib-session-usage.js) keep the greatest
// of each figure, also when the copies are read at different times, and records kept before that are put right once.
// Run: node hooks/tests/usage-max.test.js -> one line a failed check, exit 1 when there is one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..'), J = JSON.stringify, L = (n) => J(path.join(ROOT, 'scripts', n));
let pass = 0, fail = 0;
const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + J(got)); } };
const H = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-max-')), env = Object.assign({}, process.env, { USERPROFILE: H, HOME: H });
delete env.CLAUDE_CONFIG_DIR;
const S = 'aaaaaaaa-1111-4111-8111-111111111111', P = 'C--w-proj', D = path.join(H, '.claude', 'projects', P), sub = path.join(D, S, 'subagents'), main = path.join(D, S + '.jsonl'), ag = path.join(sub, 'agent-x.jsonl');
const R = path.join(H, '.claude', 'usage-data', 'records'), F = path.join(R, '2026-11', P + '.jsonl'), RAISED = path.join(R, '.own', 'raised.json');
fs.mkdirSync(sub, { recursive: true });
const line = (id, out, x, ts) => J({ type: 'assistant', timestamp: ts || '2026-11-05T00:00:00Z', message: { id, model: 'claude-haiku-4-5', usage: Object.assign({ input_tokens: 10, output_tokens: out, cache_read_input_tokens: 100 }, x) } }) + '\n';
const ZERO = { input_tokens: 0, cache_read_input_tokens: 0 };
const node = (code) => { const r = spawnSync(process.execPath, ['-e', code], { env, encoding: 'utf8' }); try { return JSON.parse(r.stdout); } catch (e) { return r.stderr + r.stdout; } };
const collect = (o) => node('console.log(JSON.stringify(require(' + L('lib-records.js') + ').collect(' + J(o || {}) + ')))');
const session = () => node('const p=require(' + L('lib-price.js') + '),t=p.loadTable(),fs=require("fs");console.log(JSON.stringify(require(' + L('lib-session-usage.js') + ').update({transcript:' + J(main) + ',file:' + J(path.join(H, 'su.json')) + ',resolvePrice:p.makeResolver(t.table),priceSig:t.sig,write:(f,x)=>fs.writeFileSync(f,x)}).total))');
const rows = (f) => fs.readFileSync(f || F, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), of = (id, f) => rows(f).filter((r) => r.id === id);
// haiku 4.5: 1 in, 5 out, 0.1 read, 1.25 / 2 written, per million
const cost = (i, o, r, w5 = 0, w1 = 0) => Math.round((i + 5 * o + 0.1 * r + 1.25 * w5 + 2 * w1) * 1000) / 1e9;
try {
  fs.writeFileSync(main, line('m', 50));
  fs.writeFileSync(ag, line('grow', 3) + line('grow', 3) + line('grow', 120) + line('zero', 80) + line('zero', 0, ZERO)
    + line('cw', 5, { cache_creation_input_tokens: 3000 }) + line('cw', 5, { cache_creation_input_tokens: 3000, cache_creation: { ephemeral_1h_input_tokens: 1000 }, output_tokens_details: { thinking_tokens: 4 } }));
  let r = collect(), g = of('grow');
  check(r.added === 4 && g.length === 1 && g[0].out === 120 && g[0].in === 10 && g[0].cost === cost(10, 120, 100), 'written while the reply was coming: the greatest, once, priced so', [r, g]);
  check(of('zero')[0].out === 80 && of('zero')[0].rd === 100, 'a last copy of zeros takes nothing away', of('zero'));
  check(J([of('cw')[0].cw5, of('cw')[0].cw1, of('cw')[0].think]) === '[2000,1000,4]' && of('cw')[0].cost === cost(10, 5, 100, 2000, 1000), 'the 1-hour part is part of the cache write, not on top', of('cw'));
  let t = session(); const sum = () => rows().reduce((n, x) => n + x.cost, 0), near = (a, b) => Math.abs(a - b) < 1e-7;
  check(t.tok === rows().reduce((n, x) => n + x.in + x.out + (x.cw5 || 0) + (x.cw1 || 0) + x.rd, 0) && near(t.cost, sum()), 'the conversation\'s own figure is the records\'', [t, sum()]);

  // the copies read at different times, the conversation named by a hook in between
  fs.appendFileSync(ag, line('late', 2)); collect({ transcript: main }); session(); check(of('late')[0].out === 2, 'so far', of('late'));
  const before = fs.readFileSync(F, 'utf8').split('\n');
  fs.appendFileSync(ag, line('late', 2)); r = collect({ transcript: main }); check(r.raised === 0, 'the same once more: nothing to do', r);
  fs.appendFileSync(ag, line('late', 900) + line('late', 900)); r = collect({ transcript: main }); t = session();
  const after = fs.readFileSync(F, 'utf8').split('\n');
  check(r.added === 0 && r.raised === 1 && of('late').length === 1 && of('late')[0].out === 900 && of('late')[0].cost === cost(10, 900, 100), 'the greater one read later', [r, of('late')]);
  check(after.length === before.length && after.filter((l, i) => l !== before[i]).length === 1, 'and no other line touched', after.length);
  check(near(t.cost, sum()) && t.agentCost > t.mainCost, 'the conversation\'s own figure too', [t, sum()]);
  // echoed into the parent, lower, and with a figure of its own that is greater
  fs.appendFileSync(main, line('late', 1) + line('grow', 130)); r = collect({ transcript: main }); t = session();
  check(of('late')[0].out === 900 && of('grow')[0].out === 130 && of('grow')[0].agent === 'agent-x', 'another transcript\'s copy: greater goes in, and whose it is stays', [r, of('late'), of('grow')]);
  // over the end of a month
  fs.appendFileSync(ag, line('edge', 1, null, '2026-11-30T23:59:59Z')); collect({ transcript: main });
  fs.appendFileSync(ag, line('edge', 70, null, '2026-12-01T00:00:03Z')); r = collect({ transcript: main });
  check(of('edge').length === 1 && of('edge')[0].out === 70 && !fs.existsSync(path.join(R, '2026-12')), 'finished in the next month', [r, of('edge')]);

  // usage.iterations: a model that declined part way is a call of its own at its own price (before any output: not); all zeros beside it: its figures
  const it = (type, model, out, rd) => ({ type, model, input_tokens: 2, output_tokens: out, cache_read_input_tokens: rd, cache_creation_input_tokens: 0 });
  fs.appendFileSync(main, line('fb', 40, { iterations: [it('message', 'claude-opus-4-8', 30, 5000), it('fallback_message', 'claude-haiku-4-5', 40, 100)] }).repeat(2)
    + line('nb', 40, { iterations: [it('message', 'claude-opus-4-8', 0, 5000), it('fallback_message', 'claude-haiku-4-5', 40, 100)] })
    + line('z0', 0, Object.assign({ iterations: [it('message', undefined, 60, 700)] }, ZERO)));
  r = collect({ transcript: main }); t = session();
  check(r.added === 4 && of('fb').length === 1 && of('fb')[0].out === 40 && J([of('fb#1')[0].model, of('fb#1')[0].out, of('fb#1')[0].rd, of('fb#1')[0].cost]) === J(['claude-opus-4-8', 30, 5000, (2 * 5 + 30 * 25 + 5000 * 0.5) / 1e6]) && !of('nb#1').length, 'an attempt that was declined part way', [r, of('fb#1')]);
  check(of('z0')[0].out === 60 && of('z0')[0].rd === 700 && near(t.cost, sum()), 'zeros beside it', [of('z0'), t, sum()]);
  const chk = () => { const c = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'usage-check.js'), '--now'], { env, encoding: 'utf8' }); try { return [JSON.parse(c.stdout), JSON.parse(fs.readFileSync(path.join(H, '.claude', 'usage-data', 'check.json'), 'utf8')).months['2026-11']]; } catch (e) { return [c.stderr + c.stdout, {}]; } };
  // a greater copy of a message that is not the one its file's reading stopped at, in the same file and in another: counted too, and once
  fs.appendFileSync(ag, line('p1', 2) + line('p2', 2)); collect({ transcript: main }); session();
  fs.appendFileSync(ag, line('p1', 300)); fs.appendFileSync(main, line('p2', 400)); collect({ transcript: main }); t = session();
  check(of('p1')[0].out === 300 && of('p2')[0].out === 400 && near(t.cost, sum()), 'a greater copy of an earlier message', [t, sum()]);
  { const once = session(); check(J(once) === J(t), 'nothing new: the same', once); }
  let c = chk(); check(c[0].ok && c[0].bad === 0 && c[1].records >= rows().length - 1 && c[1].compared === c[1].records   // (edge: December, local time)
    , 'compared with the transcripts: all of it', c);

  // records kept at the first figure (before 1.19.0): put right once, by itself; one whose transcript is gone stays as it was
  const old = rows().map((x) => (x.id === 'grow' ? Object.assign({}, x, { out: 3, cost: cost(10, 3, 100) }) : x)), gone = Object.assign({}, old[0], { id: 'gone', sid: 'gone', file: 'gone.jsonl', out: 7, acct: 'keepme' });
  fs.writeFileSync(F, old.concat([gone]).map((x) => J(x) + '\n').join('')); fs.unlinkSync(RAISED);
  const was = fs.readFileSync(F, 'utf8').split('\n');
  r = collect({ transcript: main }); const now = fs.readFileSync(F, 'utf8').split('\n');
  check(r.everything && r.added === 0 && r.raised === 1 && of('grow')[0].out === 130 && of('grow')[0].cost === cost(10, 130, 100), 'kept before: put right', [r, of('grow')]);
  check(now.length === was.length && now.filter((l, i) => l !== was[i]).length === 1 && of('gone')[0].out === 7 && of('gone')[0].acct === 'keepme', 'and only that one', now.length);
  check(fs.existsSync(RAISED) && collect({}).raised === 0, 'once', fs.existsSync(RAISED));
  // Short or missing (an older version still running in a conversation that was not reopened writes the first figure): put right by the
  // comparison itself. What it cannot put right - there twice, or in a file of another month - is told, also when no transcript changed
  { const good = fs.readFileSync(F, 'utf8'), rs = rows(), low = (x) => (x.id === 'late' ? Object.assign({}, x, { out: 400, cost: cost(10, 400, 100) }) : x), put = (l) => fs.writeFileSync(F, l.map((x) => J(x) + '\n').join(''));
    put(rs.filter((x) => x.id !== 'zero').map(low)); c = chk();
    check(c[0].fixed === 2 && c[0].bad === 0 && c[1].low + c[1].missing === 0 && rows().length === rs.length && of('late')[0].out === 900 && of('late')[0].cost === cost(10, 900, 100) && of('zero')[0].out === 80 && of('gone')[0].out === 7, 'found short: put right', [c, of('late'), of('zero')]);
    const F9 = path.join(R, '2026-09', P + '.jsonl'); fs.mkdirSync(path.dirname(F9));
    put(rs.filter((x) => x.id !== 'late').concat([rs.find((x) => x.id === 'cw')])); fs.writeFileSync(F9, J(low(rs.find((x) => x.id === 'late'))) + '\n');
    const raisedAt = () => JSON.parse(fs.readFileSync(RAISED, 'utf8')).at; let was9 = raisedAt();
    for (const again of [1, 2]) { c = chk(); check(c[0].bad === 2 && c[1].low === 1 && c[1].missing === 0 && c[1].twice === 1 && c[1].out === 500 && c[1].tok === 500 && near(c[1].cost, 500 * 5 / 1e6) && c[1].gone === 1, 'what is wrong is told ' + again, c); check((raisedAt() !== was9) === (again === 1), 'everything read again for it once, not every time ' + again, [raisedAt(), was9]); was9 = raisedAt(); }
    fs.unlinkSync(F9);
    fs.writeFileSync(F, good); c = chk(); check(c[0].bad === 0, 'put right: said no more', c);
    c = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'usage-check.js')], { env, encoding: 'utf8' }); check(/"fresh":true/.test(c.stdout), 'once a day', c.stdout); }
  // ended half way (the records cannot be replaced): not taken for done
  fs.writeFileSync(F, was.join('\n')); fs.unlinkSync(RAISED);
  const cut = node('const fs=require("fs"),o=fs.renameSync;fs.renameSync=function(a,b){if(/2026-11/.test(String(b)))throw Object.assign(new Error("x"),{code:"EIO"});return o.call(fs,a,b);};try{console.log(JSON.stringify(require(' + L('lib-records.js') + ').collect()))}catch(e){console.log(JSON.stringify(e.code))}');
  check(cut === 'EIO' && !fs.existsSync(RAISED) && of('grow')[0].out === 3, 'could not be written', [cut, of('grow')]);
  r = collect({}); check(r.raised === 1 && of('grow')[0].out === 130 && rows().length === was.length - 1, 'done the next time', r);
} finally { try { fs.rmSync(H, { recursive: true, force: true }); } catch (e) {} }
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
