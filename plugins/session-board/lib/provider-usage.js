'use strict';
// Per-provider usage by month for the war room (2026-12-11): Claude / Codex / Copilot in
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
// Cumulative usage from before there were buckets cannot be told apart by month: aggregate()
// calls it unknown for a month it could belong to, instead of dumping it into this month or
// pretending it is 0. Claude's row is not computed here from anything new: the caller passes
// the month total the board already adds up from cc-statusline's records (lib/monthly.js).

const num = (x) => (Number.isFinite(x) ? Math.max(0, x) : 0);
const ymOf = (at) => { const d = new Date(at); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const validYm = (ym) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(ym || ''));

function bucket(u, at, make) {
  if (!u.months || typeof u.months !== 'object' || Array.isArray(u.months)) u.months = {};
  const ym = ymOf(at);
  if (!u.months[ym] || typeof u.months[ym] !== 'object') u.months[ym] = make();
  return u.months[ym];
}

// One Codex turn ended and reported usage: replace the cumulative total (never add - see
// above), and leave this turn's share - the difference - in the month it ended in.
function noteCodex(u, usage, at = Date.now()) {
  const b = bucket(u, at, () => ({ input: 0, cached: 0, output: 0, reasoning: 0, turns: 0 }));
  for (const k of ['input', 'cached', 'output', 'reasoning']) {
    const next = Math.max(num(u[k]), num(usage && usage[k]));
    b[k] = num(b[k]) + (next - num(u[k]));
    u[k] = next;
  }
  u.turns = num(u.turns) + 1;
  b.turns = num(b.turns) + 1;
  return u;
}

// One Copilot model call reported its tokens (assistant.usage, when the CLI lets it through).
// Counted as reported and marked reported: a month with turns but no such report has unknown
// tokens, which is a different thing from 0.
function noteCopilotCall(u, ev, at = Date.now()) {
  const b = bucket(u, at, () => ({ turns: 0, credits: null, premium: null, input: 0, output: 0, tokReported: false }));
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
  const b = bucket(u, at, () => ({ turns: 0, credits: null, premium: null, input: 0, output: 0, tokReported: false }));
  u.turns = num(u.turns) + 1;
  b.turns = num(b.turns) + 1;
  if (ev && typeof ev.credits === 'number' && Number.isFinite(ev.credits)) {
    u.credits = (typeof u.credits === 'number' ? u.credits : 0) + ev.credits;
    b.credits = (typeof b.credits === 'number' ? b.credits : 0) + ev.credits;
  }
  if (ev && typeof ev.premiumRequests === 'number' && Number.isFinite(ev.premiumRequests)) {
    u.premiumRequests = (typeof u.premiumRequests === 'number' ? u.premiumRequests : 0) + ev.premiumRequests;
    b.premium = (typeof b.premium === 'number' ? b.premium : 0) + ev.premiumRequests;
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
// -> {month, rows: [claude, codex, copilot]}; each row's figures are numbers, or null for
// unknown, with *Partial saying the number is only the part that was reported / attributable.
function aggregate(convs, ym, claudeTotal) {
  const list = Array.isArray(convs) ? convs : [];
  const [y, m] = String(ym || '').split('-').map(Number);
  const from = new Date(y, m - 1, 1).getTime(), to = new Date(y, m, 1).getTime();

  const claude = {
    provider: 'claude',
    tokens: claudeTotal ? num(claudeTotal.tok) : null, tokensPartial: false,
    credits: null, creditsPartial: false, premium: null, premiumPartial: false,
    turns: null, turnsPartial: false,   // cc-statusline counts model calls, not turns: said as calls, not dressed up as turns
    calls: claudeTotal ? num(claudeTotal.n) : null,
    conversations: 0, legacy: 0,
  };

  // Codex: bucket tokens are input + output (cached is part of input, reasoning part of
  // output - the same reading the conversation header already shows).
  const codex = { provider: 'codex', conversations: 0, legacy: 0 };
  {
    let tok = 0, turns = 0, unknownTok = false, unknownTurns = false;
    for (const c of list) {
      if (!c || c.provider !== 'codex' || !c.codexUsage) continue;
      const u = c.codexUsage, b = bucketOf(u, ym);
      if (b) { tok += num(b.input) + num(b.output); turns += num(b.turns); if (num(b.turns) > 0) codex.conversations++; }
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
      credits: null, creditsPartial: false, premium: null, premiumPartial: false, calls: null,
    });
  }

  // Copilot: credits / premium / tokens are each unknown until a run or call reports them, so
  // a month with turns and no report is unknown in that column, not 0.
  const copilot = { provider: 'copilot', conversations: 0, legacy: 0 };
  {
    let tok = 0, turns = 0, credits = 0, premium = 0;
    let unknownTok = false, unknownTurns = false, unknownCredits = false, unknownPremium = false;
    for (const c of list) {
      if (!c || c.provider !== 'copilot' || !c.copilotUsage) continue;
      const u = c.copilotUsage, b = bucketOf(u, ym);
      if (b) {
        turns += num(b.turns);
        if (num(b.turns) > 0) {
          copilot.conversations++;
          if (typeof b.credits === 'number') credits += b.credits; else unknownCredits = true;
          if (typeof b.premium === 'number') premium += b.premium; else unknownPremium = true;
          if (!b.tokReported) unknownTok = true;
        }
        if (b.tokReported) tok += num(b.input) + num(b.output);
      }
      const legacyTurns = num(u.turns) - sumBuckets(u, (x) => num(x.turns));
      const legacyTok = num(u.input) + num(u.output) - sumBuckets(u, (x) => num(x.input) + num(x.output));
      const legacyCredits = typeof u.credits === 'number'
        ? u.credits - sumBuckets(u, (x) => (typeof x.credits === 'number' ? x.credits : 0)) : 0;
      const legacyPremium = typeof u.premiumRequests === 'number'
        ? u.premiumRequests - sumBuckets(u, (x) => (typeof x.premium === 'number' ? x.premium : 0)) : 0;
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
      credits: cr.value, creditsPartial: cr.partial, premium: pr.value, premiumPartial: pr.partial,
      calls: null,
    });
  }

  return { month: validYm(ym) ? ym : '', rows: [claude, codex, copilot] };
}

module.exports = { ymOf, noteCodex, noteCopilotCall, noteCopilotResult, aggregate };
