#!/usr/bin/env node
// What GitHub Copilot's CLI used on this computer, every conversation of it (the war room counted the board's own only,
// 2026-12-24): out of its own logs ($COPILOT_HOME or ~/.copilot, session-state/<id>/events.jsonl), a public file a month:
//   ~/.claude/usage-data/copilot/<yyyy-mm>.json   {v:1, at, month, turns, noTokens, tokens, in, cached, written, out, reason, credits,
//                                                  premiumRequests, noCredits, runs,
//                                                  sessions: [[id, project folder, '', tokens, turns, last(ms), noTokens, credits, premiumRequests], ...]}
//   month: local time, by when each call was made. tokens: in + out (cached and written are part of in, reason part of out).
//   turns: messages sent; noTokens: those no model call was written down for (stopped before, or a Copilot before it kept them).
//   credits: AI credits, as Copilot counts them; noCredits: calls it gave none for. premiumRequests: the calls a message of yours
//   began - the ones the tool set off after it are not charged as one (as its own closing account has it).
// No conversation text, no price in money.
//   node copilot-usage.js --refresh   brings it up to date and prints one line {ok, at, files, read, error?}
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { num, ymOf, collect, main, dirOf, addCall, split } = require('./lib-tool-usage');
const FIELDS = ['in', 'cached', 'written', 'out', 'reason', 'nano', 'premium', 'noCredits'];
const homeOf = () => { const v = (process.env.COPILOT_HOME || '').trim(); return v ? path.resolve(os.homedir(), v.replace(/^~(?=[\\/]|$)/, os.homedir())) : path.join(os.homedir(), '.copilot'); };

const WANTED = /"type":"(?:session\.start|user\.message|session\.usage_record|session\.compaction_complete)"/;
function readRun(file, size) {
  const buf = fs.readFileSync(file).subarray(0, size), months = {}, calls = new Set();
  const stat = { compacts: 0, context: 0, window: 0 };
  let id = '', dir = '', last = 0, open = 0;
  const month = (ts) => { const k = ymOf(ts), m = months[k] || (months[k] = Object.assign({ turns: 0, noTokens: 0, last: 0 }, Object.fromEntries(FIELDS.map((f) => [f, 0])))); m.last = Math.max(m.last, ts); last = Math.max(last, ts); return m; };
  for (let at = 0; at < buf.length;) {
    let end = buf.indexOf(10, at); if (end < 0) end = buf.length;
    const head = buf.toString('latin1', at, Math.min(end, at + 220)), from = at; at = end + 1;
    if (!WANTED.test(head)) continue;
    let j; try { j = JSON.parse(buf.toString('utf8', from, end)); } catch (e) { continue; }
    const d = j.data || {}, ts = Date.parse(j.timestamp);
    if (j.type === 'session.start') { if (!id) { id = String(d.sessionId || ''); dir = path.win32.basename(String((d.context && d.context.cwd) || '')).slice(0, 120); } continue; }
    if (!(ts > 0)) continue;
    if (j.type === 'session.compaction_complete') { if (d.success !== false) stat.compacts++; continue; }
    if (j.type === 'user.message') { if (open) month(open).noTokens++; open = ts; month(ts).turns++; continue; }
    const u = d.usage; if (j.type !== 'session.usage_record' || !u || typeof u !== 'object') continue;
    const call = u.accounting && u.accounting.usageId; if (call) { if (calls.has(call)) continue; calls.add(call); }
    const m = month(ts), nano = u.copilotUsage && u.copilotUsage.totalNanoAiu; open = 0;
    m.in += num(u.inputTokens); m.out += num(u.outputTokens); m.cached += num(u.cacheReadTokens); m.written += num(u.cacheWriteTokens); m.reason += num(u.reasoningTokens);
    if (Number.isFinite(nano)) m.nano += num(nano); else m.noCredits++;
    addCall(m, ts, String(u.model || '').slice(0, 80), '', Object.assign({ out: num(u.outputTokens) }, split(u.inputTokens, u.cacheReadTokens, u.cacheWriteTokens), Number.isFinite(nano) ? { nano: num(nano) } : {}));
    if (num(u.inputTokens)) { stat.context = num(u.inputTokens); stat.window = num(u.maxPromptTokens); }
    if (u.initiator === 'user') m.premium += num(u.cost);
  }
  if (open) month(open).noTokens++;
  return id ? { id, dir, src: '', last, months, stat } : null;
}

const credits = (x) => Math.round(x.nano / 1e3) / 1e6;
const TOOL = { name: 'copilot', v: 2, fields: FIELDS, read: readRun, home: homeOf,
  files: (home = homeOf()) => { const at = path.join(home, 'session-state'); let es = []; try { es = fs.readdirSync(at, { withFileTypes: true }); } catch (e) {} return es.filter((e) => e.isDirectory()).map((e) => [e.name, path.join(at, e.name, 'events.jsonl')]).filter(([, p]) => fs.existsSync(p)); },
  // The other way to the same figure (tool-check.js): its own closing account, which goes on when a conversation is resumed, and
  // the calls after the last one
  recount: (lines) => {
    let sum = { in: 0, out: 0, nano: 0, premium: 0 }, last = 0, ids = new Set();
    const add = (u, nano, cost) => { sum.in += num(u.inputTokens); sum.out += num(u.outputTokens); sum.nano += num(nano); sum.premium += num(cost); };
    for (const l of lines('"type":"session.')) {
      let j; try { j = JSON.parse(l); } catch (e) { continue; }
      const d = j.data || {}, u = d.usage, ts = Date.parse(j.timestamp);
      if (j.type === 'session.shutdown' && d.modelMetrics && Object.keys(d.modelMetrics).length) { sum = { in: 0, out: 0, nano: 0, premium: 0 }; for (const m of Object.values(d.modelMetrics)) add(m.usage || {}, m.totalNanoAiu, m.requests && m.requests.cost); }
      else if (j.type === 'session.usage_record' && u && ts > 0) { const id = u.accounting && u.accounting.usageId; if (id && ids.has(id)) continue; ids.add(id); last = ts; add(u, u.copilotUsage && u.copilotUsage.totalNanoAiu, u.initiator === 'user' ? u.cost : 0); }
    }
    return { last, sum };
  },
  row: (s) => [credits(s), s.premium], more: (t) => ({ credits: credits(t), premiumRequests: t.premium, nano: undefined, premium: undefined }) };
const refresh = (o) => collect(TOOL, o);

if (require.main === module) main('copilot-usage.js', refresh, '--refresh');   // (the word has to be in this file: session-board 0.96.0 to 0.97.1 knows by it that this can be asked)
module.exports = { refresh, readRun, TOOL, DIR: dirOf('copilot') };
