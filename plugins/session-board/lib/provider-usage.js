'use strict';
// Per-provider usage by month for the war room (2026-12-11): Claude / Codex / Copilot / Gemini / Antigravity in
// separate rows, never added together. The boundary is docs/data-boundary.md in cc-statusline
// ("non-Claude provider usage"): the board only ever counts runs it started itself, from the
// figures those runs reported - no rollout files, no new raw collection, no pricing.
//
// Why month buckets at all: channels.json keeps only each conversation's cumulative usage
// (codexUsage / copilotUsage in lib/chat.js), which cannot be split by month after the fact.
// So from now on each turn also leaves its share in usage.months['YYYY-MM'] (local month, the
// war room's month boundary), filled from that same run's report:
//   Codex   - the positive difference between the replaced cumulative total and what it was
//             before (the replace-not-add conclusion in lib/chat.js: a resumed run may
//             re-report earlier turns, and a difference never counts them twice; if the
//             report was really this turn only, the difference undercounts - never over).
//   Copilot - that run's credits / premiumRequests added as reported (null stays unknown),
//             and per-call tokens added only when a call actually reported them.
//   Gemini  - like Codex (2026-12-18): a resumed run's stats may be the session's running
//             total (unverified), so replace and leave the positive difference; never over.
//   Antigravity - Gemini's shape (2026-12-27, the fifth provider), but each turn's report is that turn's own, so it
//             is added (noteAntigravity). Its row in aggregate() since 2026-12-28 (asked: the war room is to have
//             Antigravity as it has the others).
// With a cc-statusline that collects them, all four are every run on this computer instead (toolMonth): the buckets are what is shown without.
// Cumulative usage from before there were buckets cannot be told apart by month: aggregate()
// calls it unknown for a month it could belong to, instead of dumping it into this month or
// pretending it is 0. Claude's row is not computed here from anything new: the caller passes
// the month total the board already adds up from cc-statusline's records (lib/monthly.js).

const fs = require('fs'), os = require('os'), path = require('path');
const num = (x) => (Number.isFinite(x) ? Math.max(0, x) : 0);
// A figure that may simply not have been recorded (an old month's total with no
// call count, 2026-12-12): null for unknown, never num()'s 0 dressed up as one.
const knownNum = (x) => (Number.isFinite(x) ? Math.max(0, x) : null);
// The month key is lib/monthly.js's, shared (2026-12-12): two copies of the same
// local-month rule are two chances for the war room's rows and its month total
// to disagree about which month a turn belongs to. monthly's takes a Date.
const Monthly = require('./monthly');
const ymOf = (at) => Monthly.ymOf(new Date(at));
const validYm = Monthly.valid;

// The one place each provider's usage shape is spelled (2026-12-12): chat.js
// used to restate these literals at every turn end, and the month bucket called
// Copilot's premium requests `premium` while the cumulative called them
// `premiumRequests`. One name everywhere now: premiumRequests. Buckets written
// before the rename are read under either name (premiumOf) and migrated by the
// next note* call, so no stored month is lost to a rename.
const emptyCodex = () => ({ input: 0, cached: 0, output: 0, reasoning: 0, turns: 0 });
const emptyCopilot = () => ({ turns: 0, credits: null, premiumRequests: null, input: 0, output: 0 });
const emptyGemini = () => ({ input: 0, cached: 0, output: 0, thoughts: 0, total: 0, turns: 0 });
const emptyAntigravity = () => ({ input: 0, cached: 0, output: 0, thoughts: 0, total: 0, turns: 0 });   // Gemini's shape, as lib/antigravity.js usageOf fills it
const emptyCopilotBucket = () => Object.assign(emptyCopilot(), { tokReported: false });
const premiumOf = (b) => (b && typeof b.premiumRequests === 'number' ? b.premiumRequests
  : b && typeof b.premium === 'number' ? b.premium : null);
function shape(u, empty) {
  const out = u && typeof u === 'object' ? u : empty();
  for (const [k, v] of Object.entries(empty())) if (out[k] === undefined) out[k] = v;
  if (out.months && typeof out.months === 'object') {
    for (const b of Object.values(out.months)) {
      if (b && typeof b === 'object' && 'premium' in b) {
        if (b.premiumRequests === undefined) b.premiumRequests = b.premium;
        delete b.premium;
      }
    }
  }
  return out;
}

function bucket(u, at, make) {
  if (!u.months || typeof u.months !== 'object' || Array.isArray(u.months)) u.months = {};
  const ym = ymOf(at);
  if (!u.months[ym] || typeof u.months[ym] !== 'object') u.months[ym] = make();
  return u.months[ym];
}

// One Codex turn ended and reported usage: replace the cumulative total (never add - see
// above), and leave this turn's share - the difference - in the month it ended in. Gemini's
// stats get the same treatment (noteGemini): one replace rule, two field lists.
function noteReplaced(u, usage, at, empty, fields, countTurn = true) {
  u = shape(u, empty);
  const b = bucket(u, at, empty);
  for (const k of fields) {
    const next = Math.max(num(u[k]), num(usage && usage[k]));
    b[k] = num(b[k]) + (next - num(u[k]));
    u[k] = next;
  }
  // countTurn false: a total that lands after the result already counted
  // this turn (review 2026-12-21) - the tokens still land, the turn is not
  // counted a second time.
  if (countTurn) { u.turns = num(u.turns) + 1; b.turns = num(b.turns) + 1; }
  return u;
}
const noteCodex = (u, usage, at = Date.now(), countTurn = true) => noteReplaced(u, usage, at, emptyCodex, ['input', 'cached', 'output', 'reasoning'], countTurn);
const noteGemini = (u, usage, at = Date.now()) => noteReplaced(u, usage, at, emptyGemini, ['input', 'cached', 'output', 'thoughts', 'total']);
// One Antigravity turn ended and reported usage: that turn's own figures, so they are added - not Codex's and Gemini's
// replace. Measured 2026-12-27 on agy 1.6.4, three turns of one session, each in a process of its own (session/load):
// the first said total 24,535 (input 24,474, nothing cached); the third said total 25,144 (input 2,288, cached read
// 22,835, output 21) - a running total would have been past 70,000 - and it was, to the token, the turnUsage agy
// puts in that turn's last usage_update. One report a turn (session/prompt's answer), so no turn is counted twice.
function noteAntigravity(u, usage, at = Date.now()) {
  u = shape(u, emptyAntigravity);
  const b = bucket(u, at, emptyAntigravity);
  for (const k of ['input', 'cached', 'output', 'thoughts', 'total']) { const v = num(usage && usage[k]); u[k] = num(u[k]) + v; b[k] = num(b[k]) + v; }
  u.turns = num(u.turns) + 1; b.turns = num(b.turns) + 1;
  return u;
}

// One Copilot model call reported its tokens (assistant.usage, when the CLI lets it through).
// Counted as reported and marked reported: a month with turns but no such report has unknown
// tokens, which is a different thing from 0.
function noteCopilotCall(u, ev, at = Date.now()) {
  u = shape(u, emptyCopilot);
  const b = bucket(u, at, emptyCopilotBucket);
  u.input = num(u.input) + num(ev && ev.input);
  u.output = num(u.output) + num(ev && ev.output);
  b.input = num(b.input) + num(ev && ev.input);
  b.output = num(b.output) + num(ev && ev.output);
  // Only a call that actually carried numbers marks the month reported: an
  // empty usage event is not a report of 0 (self-review 2026-12-11).
  if (ev && (Number.isFinite(ev.input) || Number.isFinite(ev.output))) b.tokReported = true;
  return u;
}

// One Copilot run ended: its credits / premiumRequests are that run's own report, added as
// reported; a run that reported neither leaves them null (unknown), never estimated.
function noteCopilotResult(u, ev, at = Date.now()) {
  u = shape(u, emptyCopilot);
  const b = bucket(u, at, emptyCopilotBucket);
  u.turns = num(u.turns) + 1;
  b.turns = num(b.turns) + 1;
  if (ev && typeof ev.credits === 'number' && Number.isFinite(ev.credits)) {
    u.credits = (typeof u.credits === 'number' ? u.credits : 0) + ev.credits;
    b.credits = (typeof b.credits === 'number' ? b.credits : 0) + ev.credits;
  }
  if (ev && typeof ev.premiumRequests === 'number' && Number.isFinite(ev.premiumRequests)) {
    u.premiumRequests = (typeof u.premiumRequests === 'number' ? u.premiumRequests : 0) + ev.premiumRequests;
    b.premiumRequests = (typeof b.premiumRequests === 'number' ? b.premiumRequests : 0) + ev.premiumRequests;
  }
  return u;
}

// A known part plus an unknown part: shown as "at least the known part" when there is one,
// and as plain unknown when there is not - "at least 0" would still be pretending.
const figure = (known, unknown) => (unknown && !(known > 0)
  ? { value: null, partial: false }
  : { value: known, partial: !!unknown });

// Could this conversation's pre-bucket usage belong to the month [from, to)? Only its own
// times can say: last activity before the month, or created after it, rules it out; anything
// else (including no times at all) leaves it possible, hence unknown for that month.
function legacyMayBelong(c, from, to) {
  // The legacy total already exists now, so it cannot belong to a month that
  // has not started - without this, a conversation with no times clouded every
  // future month as unknown too (self-review 2026-12-11, measured).
  if (from > Date.now()) return false;
  const log = Array.isArray(c.log) ? c.log : [];
  const last = Math.max(num(c.lastResultAt), ...log.map((x) => num(x && x.ts)));
  if (last && last < from) return false;
  if (num(c.createdAt) && num(c.createdAt) >= to) return false;
  return true;
}

const monthsOf = (u) => (u && u.months && typeof u.months === 'object' && !Array.isArray(u.months) ? u.months : {});
const bucketOf = (u, ym) => { const b = monthsOf(u)[ym]; return b && typeof b === 'object' ? b : null; };
const sumBuckets = (u, f) => Object.values(monthsOf(u)).reduce((n, b) => n + (b && typeof b === 'object' ? f(b) : 0), 0);

// convs: the board's conversations (channels.list()); claudeTotal: the month's {tok, n} from
// cc-statusline's records as lib/monthly.js already added them up, or null when there is none.
// -> {month, rows: [claude, codex, copilot, gemini, antigravity]}; each row's figures are numbers, or null for
// unknown, with *Partial saying the number is only the part that was reported / attributable.
// codexAll, copilotAll, geminiAll, antigravityAll: every run of the month on this computer, cc-statusline's file (toolMonth below); none: the board's own only.
// noTokens: turns the tool itself wrote no token count for (null: not told) - used something, and are in no figure.
function aggregate(convs, ym, claudeTotal, codexAll, copilotAll, geminiAll, antigravityAll) {
  const list = Array.isArray(convs) ? convs : [];
  const [y, m] = String(ym || '').split('-').map(Number);
  const from = new Date(y, m - 1, 1).getTime(), to = new Date(y, m, 1).getTime();

  // Every row carries the same fields (2026-12-12), null where a provider has
  // no such figure or it is unknown, so the page never guesses which exist.
  const row = (provider) => ({
    provider, tokens: null, tokensPartial: false,
    credits: null, creditsPartial: false,
    premiumRequests: null, premiumRequestsPartial: false,
    turns: null, turnsPartial: false, calls: null, callsPartial: false,
    conversations: 0, legacy: 0, noTokens: null, list: [],
  });
  const claude = Object.assign(row('claude'), {
    tokens: claudeTotal ? knownNum(claudeTotal.tok) : null,
    // cc-statusline counts model calls, not turns: said as calls, not dressed
    // up as turns. A month kept before call counts were recorded has no `n`:
    // unknown (null), not 0 (2026-12-12).
    calls: claudeTotal ? knownNum(claudeTotal.n) : null,
  });

  // row.list (2026-12-17): the month's conversations one by one, most tokens first, unknown ones last
  const conv = (c, tokens, b, credits = null, premiumRequests = null) => ({ sessionId: c.sessionId, title: typeof c.title === 'string' ? c.title : '', tokens, credits, premiumRequests, turns: num(b.turns) });
  const byTokens = (x, y) => (x.tokens === null) - (y.tokens === null) || y.tokens - x.tokens || y.turns - x.turns;

  // Codex: bucket tokens are input + output (cached is part of input, reasoning part of
  // output - the same reading the conversation header already shows).
  const codex = row('codex');
  {
    let tok = 0, turns = 0, unknownTok = false, unknownTurns = false;
    for (const c of list) {
      if (!c || c.provider !== 'codex' || !c.codexUsage) continue;
      const u = c.codexUsage, b = bucketOf(u, ym);
      if (b) {
        tok += num(b.input) + num(b.output); turns += num(b.turns);
        if (num(b.turns) > 0 || num(b.input) + num(b.output) > 0) { codex.conversations++; codex.list.push(conv(c, num(b.input) + num(b.output), b)); }
      }
      const legacyTok = num(u.input) + num(u.output) - sumBuckets(u, (x) => num(x.input) + num(x.output));
      const legacyTurns = num(u.turns) - sumBuckets(u, (x) => num(x.turns));
      if ((legacyTok > 0 || legacyTurns > 0) && legacyMayBelong(c, from, to)) {
        codex.legacy++;
        if (legacyTok > 0) unknownTok = true;
        if (legacyTurns > 0) unknownTurns = true;
      }
    }
    const t = figure(tok, unknownTok), n = figure(turns, unknownTurns);
    Object.assign(codex, {
      tokens: t.value, tokensPartial: t.partial, turns: n.value, turnsPartial: n.partial,
    });
  }

  // Every run there was, not the board's own alone (2026-12-24: 5 turns shown in a month with 1 485 - the reviews called from
  // Claude Code and `codex exec` were left out, as were conversations deleted from the board). Taken when it has any and no
  // fewer turns than the board itself counted (another CODEX_HOME, or not brought up to date: the board's own stays).
  const takeAll = (row, all, idOf, o) => {
    if (all && !(all.runs > 0) && row.turns === 0 && row.tokens === 0) row.month = pageOf(all, ym, () => null);   // (none yet this month: the same page, at 0)
    if (!all || !(all.runs > 0) || !(all.turns >= num(row.turns))) return;
    const mine = new Map(list.filter((c) => c && c.provider === row.provider && idOf(c)).map((c) => [idOf(c), c]));
    const by = (i) => { const m = new Map(); for (const s of all.sessions) { const x = m.get(s[i]) || { name: s[i], tokens: 0, turns: 0, runs: 0 }; x.tokens += s[3]; x.turns += s[4]; x.runs++; m.set(s[i], x); } return [...m.values()].sort((a, b) => b.tokens - a.tokens); };
    // (Copilot and Gemini do not say who started one: the board knows its own)
    if (o.board) all = Object.assign({}, all, { sessions: all.sessions.map((s) => Object.assign(s.slice(), { 2: mine.has(s[0]) ? 'board' : 'other' })) });
    Object.assign(row, {
      all: true, at: all.at, check: all.check || null, tokens: num(all.tokens), tokensPartial: false, turns: num(all.turns), turnsPartial: false, noTokens: knownNum(all.noTokens),
      conversations: all.runs, legacy: 0, sources: by(2), projects: by(1).slice(0, 15), projectsTotal: by(1).length,
      list: all.sessions.slice(0, 30).map((s) => { const c = mine.get(s[0]); return { sessionId: c ? c.sessionId : '', title: c && typeof c.title === 'string' ? c.title : '', project: s[1], source: s[2], at: s[5], tokens: s[3], turns: s[4], credits: o.board ? knownNum(s[7]) : null, premiumRequests: o.board ? knownNum(s[8]) : null }; }),
    });
    row.month = pageOf(all, ym, (id) => mine.get(id));
    if (o.board) Object.assign(row, { credits: knownNum(all.credits), creditsPartial: num(all.noCredits) > 0, premiumRequests: knownNum(all.premiumRequests), premiumRequestsPartial: false });
  };
  // (.month: the page Claude's month has, of this provider - see pageOf)
  takeAll(codex, codexAll, (c) => c.threadId, {});

  // Copilot: credits / premiumRequests / tokens are each unknown until a run or call reports them, so
  // a month with turns and no report is unknown in that column, not 0.
  const copilot = row('copilot');
  {
    let tok = 0, turns = 0, credits = 0, premium = 0;
    let unknownTok = false, unknownTurns = false, unknownCredits = false, unknownPremium = false;
    for (const c of list) {
      if (!c || c.provider !== 'copilot' || !c.copilotUsage) continue;
      const u = c.copilotUsage, b = bucketOf(u, ym);
      if (b) {
        turns += num(b.turns);
        // (a run stopped before its result: its tokens came, its turn was never counted - still one that was used)
        if (num(b.turns) > 0 || num(b.input) + num(b.output) > 0) {
          copilot.conversations++;
          copilot.list.push(conv(c, b.tokReported ? num(b.input) + num(b.output) : null, b, knownNum(b.credits), premiumOf(b)));
          if (typeof b.credits === 'number') credits += b.credits; else unknownCredits = true;
          if (premiumOf(b) !== null) premium += premiumOf(b); else unknownPremium = true;
          if (!b.tokReported) unknownTok = true;
        }
        if (b.tokReported) tok += num(b.input) + num(b.output);
      }
      const legacyTurns = num(u.turns) - sumBuckets(u, (x) => num(x.turns));
      const legacyTok = num(u.input) + num(u.output) - sumBuckets(u, (x) => num(x.input) + num(x.output));
      const legacyCredits = typeof u.credits === 'number'
        ? u.credits - sumBuckets(u, (x) => (typeof x.credits === 'number' ? x.credits : 0)) : 0;
      const legacyPremium = typeof u.premiumRequests === 'number'
        ? u.premiumRequests - sumBuckets(u, (x) => premiumOf(x) || 0) : 0;
      if ((legacyTurns > 0 || legacyTok > 0 || legacyCredits > 0 || legacyPremium > 0) && legacyMayBelong(c, from, to)) {
        copilot.legacy++;
        if (legacyTurns > 0) { unknownTurns = true; unknownTok = true; unknownCredits = true; unknownPremium = true; }
        if (legacyTok > 0) unknownTok = true;
        if (legacyCredits > 0) unknownCredits = true;
        if (legacyPremium > 0) unknownPremium = true;
      }
    }
    const t = figure(tok, unknownTok), n = figure(turns, unknownTurns);
    const cr = figure(credits, unknownCredits), pr = figure(premium, unknownPremium);
    Object.assign(copilot, {
      tokens: t.value, tokensPartial: t.partial, turns: n.value, turnsPartial: n.partial,
      credits: cr.value, creditsPartial: cr.partial,
      premiumRequests: pr.value, premiumRequestsPartial: pr.partial,
    });
  }

  takeAll(copilot, copilotAll, (c) => c.copilotSessionId, { board: true });

  // Gemini: the codex shape (replace, difference in the month). Its token figure is the
  // reported total when there is one (prompt + candidates + thoughts, as Gemini counts
  // it), else input + output + thoughts - cached is part of input either way.
  // (one reading of that shape for the two that have it: Gemini, and Antigravity below)
  const geminiTok = (x) => (num(x && x.total) > 0 ? num(x.total) : num(x && x.input) + num(x && x.output) + num(x && x.thoughts));
  const geminiShaped = (provider, usageOf, tokOf = geminiTok) => {
    const r = row(provider);
    let tok = 0, turns = 0, unknownTok = false, unknownTurns = false;
    for (const c of list) {
      if (!c || c.provider !== provider || !usageOf(c)) continue;
      const u = usageOf(c), b = bucketOf(u, ym);
      if (b) {
        tok += tokOf(b); turns += num(b.turns);
        if (num(b.turns) > 0) { r.conversations++; r.list.push(conv(c, tokOf(b), b)); }
      }
      const legacyTok = tokOf(u) - sumBuckets(u, tokOf);
      const legacyTurns = num(u.turns) - sumBuckets(u, (x) => num(x.turns));
      if ((legacyTok > 0 || legacyTurns > 0) && legacyMayBelong(c, from, to)) {
        r.legacy++;
        if (legacyTok > 0) unknownTok = true;
        if (legacyTurns > 0) unknownTurns = true;
      }
    }
    const t = figure(tok, unknownTok), n = figure(turns, unknownTurns);
    return Object.assign(r, {
      tokens: t.value, tokensPartial: t.partial, turns: n.value, turnsPartial: n.partial,
    });
  };
  const gemini = geminiShaped('gemini', (c) => c.geminiUsage);

  takeAll(gemini, geminiAll, (c) => c.geminiSessionId, { board: true });

  // Antigravity (2026-12-28): the same shape (lib/antigravity.js usageOf fills it, cached inside input), its tokens read
  // its own way: each turn's figures are added (noteAntigravity), agy's total is input + output (thoughts are part of
  // the output - measured, lib/antigravity.js usageOf), and a turn that reported figures without a total adds none to
  // the total - so the larger of the two is taken: equal when every turn said its total, and not short of the turns
  // that did not. Its month buckets are as old as its figures (from the first version that ran it), so nothing of it is
  // from before there were buckets. Like Copilot and Gemini it does not say who started a run: the board knows its own
  // by the session id (after 編輯重送 that is the branch's - the part gone back from stays a session of agy's the board
  // no longer has, and reads as one of the others).
  const antigravity = geminiShaped('antigravity', (c) => c.agyUsage, (x) => Math.max(num(x && x.total), num(x && x.input) + num(x && x.output)));
  takeAll(antigravity, antigravityAll, (c) => c.agySessionId, { board: true });

  codex.list.sort(byTokens); copilot.list.sort(byTokens); gemini.list.sort(byTokens); antigravity.list.sort(byTokens);
  return { month: validYm(ym) ? ym : '', rows: [claude, codex, copilot, gemini, antigravity] };
}

// A provider's month in the shape Claude's has (scripts/usage-scan.js: total days, and each day's part as `slice`), so the war room
// draws it with the same code and shows the same things (asked 2027-01-02: what Claude's page shows, the others' are to show too).
// Out of cc-statusline's file alone, prices on it already (its models, roles, cells, stats - 1.23.0 on).
// null: a file from before those; the page shows the plain figures then.
// roles: 'src:<who started it>' for a conversation itself, 'sub:<name>' for a subagent's. stats: by conversation, [compacted, in the
// last call, the model's window, messages], null where the tool does not say. boardOf(run id) -> the board's conversation, or undefined.
function pageOf(all, ym, boardOf) {
  if (![all.models, all.roles, all.cells, all.stats].every(Array.isArray)) return null;
  const [y, m] = ym.split('-').map(Number), daysInMonth = new Date(y, m, 0).getDate(), titles = titlesOf(all.tool, all.home);
  const slice = { models: all.models, projects: [], roles: [], runs: [], sessions: [], cells: [] }, ix = new Map(), stats = {}, premium = {}, nameOf = new Map();
  const titled = (id) => { if (!nameOf.has(id)) nameOf.set(id, titles(id)); return nameOf.get(id); };   // (looked up once a conversation, not once a cell)
  const at = (table, key, row) => { if (!ix.has(key)) { ix.set(key, table.length); table.push(row); } return ix.get(key); };
  const days = Array.from({ length: daysInMonth }, (_, i) => ({ day: i + 1, in: 0, out: 0, cw: 0, cr: 0, tok: 0, cost: 0, n: 0 }));
  for (const [day, si, mi, ri, i, o, cw, cr, cost, n] of all.cells) {
    const s = all.sessions[si], d = days[day - 1]; if (!s || !d) continue;
    const c = boardOf(s[0]), sid = c ? c.sessionId : s[0], sub = all.roles[ri], role = sub ? 'sub:' + sub : 'src:' + s[2];
    const pi = at(slice.projects, 'p' + s[1], [s[1], s[1], s[1]]), r = at(slice.roles, 'r' + role, role), run = at(slice.runs, 'n' + si + '|' + ri, [pi, r, 0, sub ? 1 : 0]);
    const x = at(slice.sessions, 's' + sid, [sid, pi, (c && typeof c.title === 'string' && c.title) || titled(s[0])]);
    slice.cells.push([day, run, mi, x, i, o, cw, cr, cost, n]);
    d.in += i; d.out += o; d.cw += cw; d.cr += cr; d.tok += i + o + cw + cr; d.cost += cost; d.n += n;
    if (Array.isArray(all.stats[si])) stats[sid] = all.stats[si];
  }
  // (Copilot alone tells these: how many premium requests a conversation took in the month)
  if (all.tool === 'copilot') for (const s of all.sessions) { const n = knownNum(s[8]), c = boardOf(s[0]); if (n !== null) premium[c ? c.sessionId : s[0]] = n; }
  return { ok: true, month: ym, from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), daysInMonth, computedAt: all.at, dataAt: all.at,
    priced: !all.cells.length || all.models.some((x) => x[2]), noWritten: ['gemini', 'antigravity'].includes(all.tool), days, slice, stats, premium };
}
// What a month of a provider comes to in money so far (the budget's check), null: not known
const costOfMonth = (all) => (all && Array.isArray(all.cells) ? all.cells.reduce((n, c) => n + num(c[8]), 0) : null);

// The names the tools themselves keep for their conversations: a title, as Claude's conversations have theirs (content, not use - read
// here as the others' titles are). Codex: session_index.jsonl, the last line of each; Copilot: workspace.yaml of each. The others
// keep none that can be read without opening their databases. -> (run id) -> the title or ''
const named = new Map();   // file -> {sig, titles | title}
const sigOf = (f) => { try { const s = fs.statSync(f); return s.size + ':' + s.mtimeMs; } catch (e) { return ''; } };
const tidyTitle = (t) => String(t || '').replace(/\s+/g, ' ').replace(/^Codex Companion Task: /, '').trim().slice(0, 200);
// home: the tool's folder as the collector found it (its own file tells; none: where it is by default)
function titlesOf(tool, home) {
  if (tool === 'codex') {
    const f = path.join(home || path.join(os.homedir(), '.codex'), 'session_index.jsonl'), sig = sigOf(f); let k = named.get(f);
    if (!k || k.sig !== sig) {
      k = { sig, titles: new Map() };
      if (sig) try { for (const l of fs.readFileSync(f, 'utf8').split('\n')) { let j; try { j = JSON.parse(l); } catch (e) { continue; } if (j && j.id) k.titles.set(j.id, tidyTitle(j.thread_name)); } } catch (e) {}
      named.set(f, k);
    }
    return (id) => k.titles.get(id) || '';
  }
  if (tool === 'copilot') return (id) => {
    if (!/^[\w-]+$/.test(id)) return '';
    const f = path.join(home || path.join(os.homedir(), '.copilot'), 'session-state', id, 'workspace.yaml'), sig = sigOf(f), was = named.get(f);
    if (was && was.sig === sig) return was.title;
    let title = ''; if (sig) try { const m = /^name: (.+)$/m.exec(fs.readFileSync(f, 'utf8')); title = m ? m[1].trim() : ''; if (/^"/.test(title)) title = JSON.parse(title); else title = title.replace(/^'(.*)'$/, (_, x) => x.replace(/''/g, "'")); } catch (e) {}
    title = /^[|>][+-]?$/.test(title) ? '' : tidyTitle(title); named.set(f, { sig, title }); return title;
  };
  return () => '';
}

// cc-statusline's month of every Codex / Copilot / Gemini / Antigravity run (its public files), brought up to date first: by its own collector,
// at most once a minute unless forced. No such collector (an older cc-statusline) or no file: null, and the board's own is shown.
// (Antigravity's, 2026-12-28: scripts/antigravity-usage.js --refresh and <usage-data>/antigravity/<yyyy-mm>.json + check.json,
// in Gemini's shape - cc-statusline's docs/data-boundary.md. A cc-statusline from before it has no such script: null.)
// check: how that month compared with the tool's own logs (cc-statusline scripts/tool-check.js, once a day); null: not compared yet.
const USAGE = () => path.join(os.homedir(), '.claude', 'usage-data');
const jobs = new Map();   // tool -> {at, job}
// (these are there or not: no version of one could not be asked. Looked for by a word in it, 1.19.0's were not found - 2026-12-24)
const findUsage = (name, o) => require('./quota').findTool(path.join('scripts', name + '-usage.js'), Object.assign({ has: (f) => fs.existsSync(f) }, o));
async function toolMonth(name, ym, force, o = {}) {
  if (!validYm(ym)) return null;
  const s = jobs.get(name) || { at: 0, job: null }; jobs.set(name, s);
  if (!s.job && (force || Date.now() - s.at > 60000)) {
    const tool = o.tool !== undefined ? o.tool : findUsage(name);
    if (!tool) return null;
    s.job = new Promise((done) => { try { require('child_process').execFile(process.execPath, [tool, '--refresh'], { windowsHide: true, timeout: 60000 }, () => done()); } catch (e) { done(); } }).then(() => { s.at = Date.now(); s.job = null; });
  }
  if (s.job) await s.job;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(USAGE(), name, ym + '.json'), 'utf8'));
    return j && j.v === 1 && j.month === ym && Array.isArray(j.sessions) ? Object.assign(j, { tool: name, check: monthCheck(path.join(name, 'check.json'), ym) }) : null;
  } catch (e) { return null; }
}
const codexMonth = (ym, force, o) => toolMonth('codex', ym, force, o), copilotMonth = (ym, force, o) => toolMonth('copilot', ym, force, o), geminiMonth = (ym, force, o) => toolMonth('gemini', ym, force, o), antigravityMonth = (ym, force, o) => toolMonth('antigravity', ym, force, o);

// How the month's Claude records compared with the conversations they were made from (cc-statusline compares them once a day,
// scripts/usage-check.js): {at, records, compared, gone, low, missing, twice, tok, cost, ...}, or null: not compared yet.
const claudeCheck = (ym) => monthCheck('check.json', ym);
function monthCheck(file, ym) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(USAGE(), file), 'utf8')), m = j && j.v === 1 && j.at > 0 && j.months && j.months[ym];
    return m && typeof m === 'object' ? Object.assign({}, m, { at: j.at, unread: num(j.unread) }) : null;
  } catch (e) { return null; }
}

module.exports = { toolMonth, costOfMonth, findUsage, codexMonth, copilotMonth, geminiMonth, antigravityMonth, claudeCheck, ymOf, emptyCodex, emptyCopilot, emptyGemini, emptyAntigravity, noteCodex, noteCopilotCall, noteCopilotResult, noteGemini, noteAntigravity, aggregate };
