// What the models of Codex, Copilot, Gemini and Antigravity cost by the API, so that their use can be told in money the way Claude's
// is (asked 2027-01-02: the war room is to show of the others what it shows of Claude). Claude's are in lib-price.js.
// US dollars a million tokens. in: input not from the cache, cr: read from the cache, cw: written to it (none given: as input),
// out: output, thinking in it. long: a call with more input than `over` costs so many times as much, all of it.
// until: [day, prices] - what it cost before that day.
// Sources, read 2027-01-02:
//   https://developers.openai.com/api/docs/pricing  (the -codex ones no longer listed there: their own pages under /api/docs/models/)
//   https://aistudio.google.com/docs/pricing        (where ai.google.dev/gemini-api/docs/pricing leads)
//   https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing   (MAI; 1 AI credit = $0.01)
// A model that is not here takes the price of the nearest version of the same kind (gpt-6.4-sol: gpt-6.2-sol) and says so (exact
// false); one with no such kin has none, and is never counted as free.
'use strict';
const CREDIT = 0.01;   // one of Copilot's AI credits
const L = { over: 272000, in: 2, out: 1.5 }, G = { over: 200000, in: 2, out: 1.5 };
const p = (i, cr, out, cw, long) => Object.assign({ in: i, cr, out, cw: cw === undefined || cw === null ? i : cw }, long ? { long } : {});
const PRICES = {
  'gpt-6.3-astra': p(8, 0.4, 40, 10, L), 'gpt-6.2-astra': p(8, 0.4, 40, 10, L), 'gpt-6-astra': p(10, 1, 50, 12.5, L),
  'gpt-6.2-sol': p(2, 0.1, 10, 2.5, L), 'gpt-6.1-sol': p(2, 0.1, 10, 2.5, L), 'gpt-6-sol': p(2, 0.2, 10, 2.5, L), 'gpt-5.6-sol': p(5, 0.5, 30, 6.25, L),
  'gpt-6.1-terra': p(1, 0.05, 5, 1.25, L), 'gpt-5.6-terra': p(2, 0.2, 12, 2.5, L),
  'gpt-6-luna': p(0.1, 0.01, 0.5, 0.125, L), 'gpt-5.6-luna': p(0.2, 0.02, 1.2, 0.25, L),
  'gpt-5.5': p(5, 0.5, 30, null, L), 'gpt-5.4': p(2.5, 0.25, 15, null, L), 'gpt-5.2': p(1.75, 0.175, 14), 'gpt-5.1': p(1.25, 0.125, 10), 'gpt-4.1': p(2, 0.5, 8),
  'gpt-5.4-mini': p(0.75, 0.075, 4.5), 'gpt-4.1-mini': p(0.4, 0.1, 1.6), 'gpt-5.4-nano': p(0.2, 0.02, 1.25),
  'gpt-5.3-codex': p(1.75, 0.175, 14), 'gpt-5.2-codex': p(1.75, 0.175, 14), 'gpt-5.1-codex': p(1.25, 0.125, 10), 'gpt-5-codex': p(1.25, 0.125, 10),
  'gemini-4-carbon': p(4, 0.2, 20), 'gemini-4-neon': p(3, 0.15, 15), 'gemini-4-hydrogen': p(1.5, 0.075, 7.5), 'gemini-helium': p(1.5, 0.075, 7.5),
  'gemini-4-helium': p(1.5, 0.075, 7.5),   // what Antigravity writes down for it: every call of gemini-helium-high and -low here ran as this (2027-01-02, 14 calls)
  'gemini-3.8-flash': Object.assign(p(1.5, 0.15, 7.5), { until: ['2027-01-01', p(0.75, 0.075, 3.75)] }), 'gemini-3-flash': p(0.5, 0.05, 3),
  'gemini-3.5-flash-lite': p(0.3, 0.03, 2.5), 'gemini-3.1-flash-lite': p(0.25, 0.025, 1.5), 'gemini-2.5-flash-lite': p(0.1, 0.01, 0.4), 'gemini-3.1-pro': p(2, 0.2, 12, null, G),
  'mai-code-2': p(0.5, 0.025, 2.5), 'mai-code-2-flash': p(0.05, 0.005, 0.25),
};
const own = (k) => Object.prototype.hasOwnProperty.call(PRICES, k);
// 'gemini-helium-high' -> 'gemini-helium' (how hard it thinks is not another model), 'gpt-5.4-2026-03-05' -> 'gpt-5.4', 'gemini-3.1-pro-preview' -> 'gemini-3.1-pro'
const keyOf = (model) => String(model || '').toLowerCase().trim().replace(/^.*\//, '').replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/^(gemini-.+?)-(?:minimal|low|medium|high)$/, '$1').replace(/^(gemini-.+?)-preview(?:-.*)?$/, '$1');
// 'gpt-6.2-sol' -> ['gpt|sol', 6002]; no version in it: null there
const kinOf = (k) => { const m = /^([a-z]+(?:-code)?)-(?:(\d+)(?:\.(\d+))?(?:-|$))?(.*)$/.exec(k); return m ? [m[1] + '|' + m[4], m[2] === undefined ? null : Number(m[2]) * 1000 + Number(m[3] || 0)] : null; };
function near(k) {
  const me = kinOf(k); let best = null, far = Infinity, ver = -1; if (!me) return null;
  for (const c of Object.keys(PRICES)) {
    const it = kinOf(c); if (!it || it[0] !== me[0]) continue;
    const d = me[1] === null || it[1] === null ? 1e9 : Math.abs(it[1] - me[1]), v = it[1] === null ? 0 : it[1];
    if (d < far || (d === far && v > ver)) { best = c; far = d; ver = v; }
  }
  return best;
}
const memo = new Map();
// -> {price, exact}; price null: none to be had
function priceOf(model) {
  const k = keyOf(model); if (memo.has(k)) return memo.get(k);
  const hit = k && own(k) ? k : null, kin = hit || !k ? null : near(k), r = { price: hit || kin ? PRICES[hit || kin] : null, exact: !!hit };
  memo.set(k, r); return r;
}
// The sizes of a call's input that change what it costs, as far as any model here has one: which step one call stands on is kept with
// what it used (lib-tool-usage.js), the price is put on afterwards - so a price put right puts right what was counted before.
const STEPS = [G.over, L.over];
const stepOf = (input) => STEPS.filter((s) => input > s).length;
// c: {in, cr, cw, out}; day: 'yyyy-mm-dd'; step: stepOf() of its calls -> dollars
function costOf(price, c, day, step) {
  const a = price.until && day < price.until[0] ? price.until[1] : price, long = a.long && step && STEPS[step - 1] >= a.long.over ? a.long : { in: 1, out: 1 };
  return ((c.in * a.in + c.cr * a.cr + c.cw * a.cw) * long.in + c.out * a.out * long.out) / 1e6;
}
module.exports = { PRICES, CREDIT, priceOf, costOf, stepOf };
