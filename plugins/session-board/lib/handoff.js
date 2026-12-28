'use strict';
// Cross-provider handoff (2026-12-11, stage 2): when a confirmed relay crosses providers (Claude -> Codex is
// the direction that can run today), a conversation cannot simply resume - the other provider has no thread
// for it. So each active board conversation is handed over in words: the old provider writes a handoff
// summary in one turn while it still has quota, a continuation conversation opens under the new provider
// with that summary as its first message, and the original stays on the board marked handed off. Nothing is
// forced and nothing is deleted; a conversation that fails to hand over is reported and does not block the
// others or the queue switch itself.
//
// Why a summary turn instead of replaying the transcript: the transcript is the old provider's format and
// can be hundreds of megabytes; a summary is what a person handing work to a colleague would write, and it
// costs one turn on the account that is about to run out anyway. When that turn cannot be had (busy too
// long, error, timeout), the fallback below still hands over the title, folder and the last messages, so
// the continuation is never opened empty-handed.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SUMMARY_PROMPT = '（看板交接）這個對話要交給另一個 AI 接手。請只回覆一份交接摘要，不要執行任何工具、不要改檔案，內容包含：'
  + '1) 目標與目前進度；2) 已做的決定與理由；3) 改過或相關的檔案路徑；4) 還沒做完的下一步；5) 要注意的坑。'
  + '寫得讓接手的人不用看原對話就能繼續。';

// The fallback summary: no model involved, just what the board itself knows.
function fallbackSummary(conv, recent) {
  const lines = [
    '（自動交接摘要：原對話沒能產生摘要，以下是看板記下的資訊）',
    '對話標題：' + (conv.title || '新對話'),
    '資料夾：' + (conv.cwd || ''),
  ];
  const msgs = (Array.isArray(recent) ? recent : []).filter((m) => m && String(m.text || '').trim()).slice(-6);
  if (msgs.length) {
    lines.push('最後幾則訊息摘錄：');
    for (const m of msgs) lines.push('- ' + (m.role === 'user' ? '使用者' : 'AI') + '：' + String(m.text).replace(/\s+/g, ' ').trim().slice(0, 300));
  } else lines.push('（看板沒有這個對話的訊息摘錄，請先看資料夾現況再問使用者要接著做什麼）');
  return lines.join('\n');
}

function firstMessage(conv, summary, fromWord, toWord) {
  return '這是從 ' + fromWord + ' 交接過來的對話（原對話標題：「' + (conv.title || '新對話') + '」，資料夾：' + (conv.cwd || '') + '）。'
    + '以下是交接摘要，請你（' + toWord + '）接手：先用一兩句確認你接到的進度與下一步，不要重做已完成的事，也不要改檔案，等使用者下一個指示。\n\n' + summary;
}

// Which board conversations get handed over: ones actually being worked in - a live process, or a reply
// within the last day (its process may have been reaped while idle) - not yet handed off, and started.
// Older board conversations stay as they are; opening one again is a deliberate act, and it can be handed
// over by hand later rather than spawning continuations for the whole board at once.
function activeConversations(channels, o = {}) {
  const now = o.now || Date.now(), within = o.activeWithinMs === undefined ? 24 * 3600 * 1000 : o.activeWithinMs;
  return channels.list().filter((c) => {
    if (!c || c.handedOff) return false;
    if ((c.provider || 'claude') !== (o.fromProvider || 'claude')) return false;
    if (channels.isEmpty && channels.isEmpty(c)) return false;
    return !!c.proc || (c.lastResultAt && now - c.lastResultAt <= within);
  });
}

// deps: {channels, summarize(conv) -> Promise<string> (throws = fallback), recentOf(conv) -> [{role,text}],
//        onProgress(done,total,title)}
// o: {toProvider, fromWord, toWord, waitMs, pollMs, now, activeWithinMs}
// -> {handed: [{sid,title,toSessionId,summaryKind}], failed: [{sid,title,why}]}
async function handoffLive(deps, o = {}) {
  const channels = deps.channels;
  const toProvider = o.toProvider || 'codex';
  const waitMs = o.waitMs === undefined ? 5 * 60000 : o.waitMs;
  const pollMs = o.pollMs || 1000;
  const rows = activeConversations(channels, o);
  const out = { handed: [], failed: [] };
  let done = 0;
  for (const conv of rows) {
    const title = conv.title || '新對話';
    if (deps.onProgress) deps.onProgress(done, rows.length, title);
    try {
      // a turn boundary, as the compaction relay waits for one: never interrupt work in hand for a summary;
      // still busy after the wait, the fallback summary carries what the board knows
      const until = Date.now() + waitMs;
      while (conv.proc && (channels.status(conv) === 'busy' || (conv.pending && conv.pending.size)) && Date.now() < until) await sleep(pollMs);
      let summary = '', kind = 'model';
      if (conv.proc && (channels.status(conv) === 'busy' || (conv.pending && conv.pending.size))) {
        kind = 'fallback';
      } else {
        try { summary = String(await deps.summarize(conv) || '').trim(); } catch (e) { summary = ''; }
        if (!summary) kind = 'fallback';
      }
      if (kind === 'fallback') {
        let recent = [];
        try { recent = deps.recentOf ? deps.recentOf(conv) : []; } catch (e) {}
        summary = fallbackSummary(conv, recent);
      }
      const cont = channels.create(conv.cwd, undefined, {
        provider: toProvider, title,
        handedFrom: { sessionId: conv.sessionId, title, at: Date.now() },
      });
      const sent = channels.send(cont.sessionId, firstMessage(conv, summary, o.fromWord || 'Claude', o.toWord || 'Codex'), undefined, '', '', { hand: true });
      if (!sent || !sent.ok) {
        // the continuation could not even take its first message: take it back off the board rather than
        // leave an empty shell that looks handed over, and say this one failed
        try { channels.remove(cont.sessionId); } catch (e) {}
        throw new Error((sent && sent.error) || '接續對話開不起來');
      }
      if (channels.markHandedOff) channels.markHandedOff(conv.sessionId, { toProvider, toSessionId: cont.sessionId, at: Date.now(), summaryKind: kind });
      else conv.handedOff = { toProvider, toSessionId: cont.sessionId, at: Date.now(), summaryKind: kind };
      out.handed.push({ sid: conv.sessionId, title, toSessionId: cont.sessionId, summaryKind: kind });
    } catch (e) {
      out.failed.push({ sid: conv.sessionId, title, why: String((e && e.message) || e).slice(0, 200) });
    }
    done++;
    if (deps.onProgress) deps.onProgress(done, rows.length, title);
  }
  return out;
}

module.exports = { SUMMARY_PROMPT, fallbackSummary, firstMessage, activeConversations, handoffLive };
