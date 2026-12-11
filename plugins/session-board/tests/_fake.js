'use strict';
// The fake provider processes the conversation tests drive Channels with, in one place (2026-12-11:
// codex/copilot/relayqueue each carried their own copy of the same EventEmitter process, and a fix to
// the shape - a kill that emits exit, stdin that records - had to be made three times). A fake is a
// spawn(bin, args, opts) that records its calls and plays scripted JSONL back; nothing here runs a
// real CLI.
const { EventEmitter } = require('events');

// One fake process: stdout/stderr to emit on, kill() that ends it as a stopped turn ends.
function fakeProcess(pid) {
  const p = new EventEmitter();
  p.pid = pid;
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  p.kill = () => { p.killed = true; setImmediate(() => p.emit('exit', null)); };
  p.unref = () => {};
  return p;
}
// Play JSONL events on a fake process's stdout, one line each.
const lines = (p, evs) => { for (const e of evs) p.stdout.emit('data', JSON.stringify(e) + '\n'); };
// A fake one-turn CLI (Codex, Copilot): records argv + stdin, then script(p, n, call) plays the turn
// (n is the 1-based call number, call is {bin, args, cwd, input}) and ends it.
function fakeCli(script, pidBase = 4242) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(pidBase + calls.length);
    let input = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s) => { input += s; };
    p.stdin.end = (s) => { if (s) input += s; const call = { bin, args, cwd: opts.cwd, input }; calls.push(call); setImmediate(() => script(p, calls.length, call)); };
    return p;
  };
  return { spawn, calls };
}
// A fake Claude (stream-json in, assistant+result out) and a fake Codex (JSONL out) behind one spawn,
// told apart by the binary name - the shape Channels really drives (the handoff tests).
// o.failSummaryFor(sid): that conversation's summary turn fails, so the fallback summary is used.
function fakeProviders(o = {}) {
  const calls = { claude: [], codex: [] };
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(5000 + calls.claude.length + calls.codex.length);
    if (String(bin).includes('codex')) {
      let input = '';
      p.stdin = new EventEmitter();
      p.stdin.write = (s) => { input += s; };
      p.stdin.end = (s) => {
        if (s) input += s;
        calls.codex.push({ bin, args, cwd: opts.cwd, input });
        setImmediate(() => {
          lines(p, [
            { type: 'thread.started', thread_id: 'th-' + calls.codex.length },
            { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '接到了，我先確認進度。' } },
            { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } },
          ]);
          p.emit('exit', 0);
        });
      };
      return p;
    }
    const sidAt = Math.max(args.indexOf('--session-id'), args.indexOf('--resume'));
    const sid = sidAt >= 0 ? args[sidAt + 1] : '';
    p.stdin = Object.assign(new EventEmitter(), {
      written: [],
      write(s) {
        const m = JSON.parse(s); this.written.push(m);
        const text = m.message && m.message.content && m.message.content[0] && m.message.content[0].text || '';
        calls.claude.push({ sid, text });
        setImmediate(() => {
          if (o.failSummaryFor && text.includes('交接摘要') && o.failSummaryFor(sid)) {
            p.stdout.emit('data', JSON.stringify({ type: 'result', is_error: true, result: '額度用完了', session_id: sid }) + '\n');
          } else {
            const reply = text.includes('交接摘要') ? '交接摘要：目標是做完佇列，決定用統一佇列，下一步寫測試，改了 lib/accounts.js。' : '好。';
            p.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] }, session_id: sid }) + '\n');
            p.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', result: reply, session_id: sid }) + '\n');
          }
        });
        return true;
      },
      end() { setImmediate(() => p.emit('exit', 0)); },
    });
    return p;
  };
  return { spawn, calls };
}
// skills sync that does nothing, for tests that are not about skills
const noSync = () => ({ synced: [], skipped: [], errors: [] });

module.exports = { fakeProcess, fakeCli, fakeProviders, lines, noSync };
