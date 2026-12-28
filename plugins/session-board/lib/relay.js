'use strict';
// Preparing a relay to the next account (asked 2026-12-10): after you confirm, while the old account still
// has quota, every live board conversation is compacted - largest context first, one at a time, at a turn
// boundary (a busy one is waited for, never interrupted) - so the prompt cache it rebuilds under the new
// account is small. A small context is skipped: compacting it costs more than it saves, and loses detail.
// Terminal sessions cannot be typed into from the board; they are listed as not compacted, never silently
// passed over. A failure does not block the relay.
const MIN_TOKENS = 30000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// deps: {channels, contextOf(sid) -> tokens|null, terminalLive() -> [{sessionId,title}], onProgress(done,total,title)}
async function compactLive(deps, o = {}) {
  const channels = deps.channels;
  const min = o.minTokens === undefined ? MIN_TOKENS : o.minTokens;
  const waitMs = o.waitMs === undefined ? 10 * 60000 : o.waitMs;
  const pollMs = o.pollMs || 1000;
  const live = channels.list().filter((c) => c.proc);
  const rows = live.map((c) => {
    let tokens = null;
    try { tokens = deps.contextOf(c.sessionId); } catch (e) {}
    return { sid: c.sessionId, title: c.title || '新對話', tokens: Number.isFinite(tokens) ? tokens : null };
  }).sort((a, b) => (b.tokens || 0) - (a.tokens || 0));
  const out = { compacted: [], skippedSmall: [], failed: [], terminal: [] };
  try { out.terminal = (deps.terminalLive() || []).map((s) => ({ sessionId: s.sessionId, title: s.title || '' })); } catch (e) {}
  let done = 0;
  for (const r of rows) {
    done++;   // (counted for every one gone through: skipped and failed ones too - review 2026-12-10)
    if (r.tokens !== null && r.tokens < min) { out.skippedSmall.push(r); continue; }
    if (deps.onProgress) deps.onProgress(done - 1, rows.length, r.title);
    const c = channels.get(r.sid);
    if (!c || !c.proc) { out.failed.push(Object.assign({}, r, { why: '程序已結束' })); continue; }
    // a turn boundary: wait for the turn in hand, up to the wait; still busy then is left as it is
    const until = Date.now() + waitMs;
    while (c.proc && (channels.status(c) === 'busy' || c.pending.size) && Date.now() < until) await sleep(pollMs);
    if (!c.proc || channels.status(c) === 'busy' || c.pending.size) {
      out.failed.push(Object.assign({}, r, { why: c.proc ? '這一輪還沒結束' : '程序已結束' }));
      continue;
    }
    const sent = channels.send(r.sid, '/compact', undefined, '', '', { hand: true });   // (you confirmed the relay)
    if (!sent.ok) { out.failed.push(Object.assign({}, r, { why: sent.error || '送不出去' })); continue; }
    const until2 = Date.now() + waitMs;
    await sleep(pollMs);
    while (c.proc && (channels.status(c) === 'busy' || c.pending.size) && Date.now() < until2) await sleep(pollMs);
    if (c.proc && channels.status(c) !== 'busy' && !c.pending.size) out.compacted.push(r);
    else out.failed.push(Object.assign({}, r, { why: '壓縮還沒完成' }));
  }
  if (deps.onProgress && rows.length) deps.onProgress(done, rows.length, '');   // (the end, also after a failed last one)
  return out;
}

module.exports = { compactLive, MIN_TOKENS };
