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
    p.stdin.write = (s, cb) => { input += s; if (cb) setImmediate(cb); return true; };   // a real stream calls the write callback once flushed (lib/chat.js answer waits for it)
    p.stdin.end = (s) => { if (s) input += s; const call = { bin, args, cwd: opts.cwd, input }; calls.push(call); setImmediate(() => script(p, calls.length, call)); };
    return p;
  };
  return { spawn, calls };
}
// A fake Codex app-server (2026-12-21): stdin stays open, each JSON-RPC line
// the board writes is recorded and handed to script(p, msg, call) - call is
// {bin, args, cwd, sent:[msgs], input} with input the turn/start text once
// seen; script answers by lines() as the real server would. stdin.end (the
// turn is over) ends the process, as the real one exits on EOF.
function fakeCodexRpc(script, pidBase = 4242) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(pidBase + calls.length);
    const call = { bin, args, cwd: opts.cwd, sent: [], input: '' };
    calls.push(call);
    let buf = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s, cb) => {
      buf += s; let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        call.sent.push(msg);
        if (msg.method === 'turn/start') call.input = ((msg.params.input || []).find((x) => x.type === 'text') || {}).text || '';
        // An answer to one of its requests: real codex-cli (0.153.4, measured
        // 2026-12-21) says it has it with serverRequest/resolved, 0-4 ms later.
        if (!msg.method && msg.id !== undefined && ('result' in msg || 'error' in msg)) {
          setImmediate(() => lines(p, [{ method: 'serverRequest/resolved', params: { threadId: 'fake', requestId: msg.id } }]));
        }
        setImmediate(() => script(p, msg, call, calls.length));
      }
      if (cb) setImmediate(cb);   // flushed, as a real pipe's write callback
      return true;
    };
    p.stdin.end = () => { setImmediate(() => p.emit('exit', 0)); };
    return p;
  };
  return { spawn, calls };
}
// The handshake every fake app-server answers the same way: initialize and
// thread/start|resume succeed (thread id from o.threadId or 'th-<n>'),
// turn/start succeeds; what the turn then does is the test's script.
// Returns true when the message was handshake, handled here.
function codexHandshake(p, msg, call, n, o = {}) {
  if (msg.method === 'initialize') { lines(p, [{ id: msg.id, result: { userAgent: 'fake', codexHome: '/fake', platformFamily: 'unix', platformOs: 'linux' } }]); return true; }
  if (msg.method === 'initialized') return true;
  if (msg.method === 'hooks/list') { lines(p, [{ id: msg.id, result: { data: o.hooksData || [] } }]); return true; }
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    const tid = (msg.params && msg.params.threadId) || o.threadId || ('th-' + n);
    lines(p, [{ id: msg.id, result: { thread: { id: tid, turns: [] }, model: 'gpt-fake', cwd: call.cwd, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } } }]);
    return true;
  }
  if (msg.method === 'turn/start') { lines(p, [{ id: msg.id, result: { turn: { id: 'turn-' + n, status: 'inProgress', items: [] } } }]); return true; }
  return false;
}
// A fake Claude (stream-json in, assistant+result out) and a fake Codex (JSONL out) behind one spawn,
// told apart by the binary name - the shape Channels really drives (the handoff tests).
// o.failSummaryFor(sid): that conversation's summary turn fails, so the fallback summary is used.
function fakeProviders(o = {}) {
  const calls = { claude: [], codex: [] };
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(5000 + calls.claude.length + calls.codex.length);
    if (String(bin).includes('codex')) {
      const call = { bin, args, cwd: opts.cwd, sent: [], input: '' };
      calls.codex.push(call);
      let buf = '';
      p.stdin = new EventEmitter();
      p.stdin.write = (s, cb) => {
        buf += s; let k;
        while ((k = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, k); buf = buf.slice(k + 1);
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          call.sent.push(msg);
          if (msg.method === 'turn/start') call.input = ((msg.params.input || []).find((x) => x.type === 'text') || {}).text || '';
          setImmediate(() => {
            if (codexHandshake(p, msg, call, calls.codex.length)) {
              if (msg.method === 'turn/start') lines(p, [
                { method: 'item/completed', params: { item: { id: 'i1', type: 'agentMessage', text: '接到了，我先確認進度。' } } },
                { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0 } } } },
                { method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed', error: null } } },
              ]);
            }
          });
        }
        if (cb) setImmediate(cb);   // flushed, as a real pipe's write callback
        return true;
      };
      p.stdin.end = () => { setImmediate(() => p.emit('exit', 0)); };
      return p;
    }
    const sidAt = Math.max(args.indexOf('--session-id'), args.indexOf('--resume'));
    const sid = sidAt >= 0 ? args[sidAt + 1] : '';
    p.stdin = Object.assign(new EventEmitter(), {
      written: [],
      write(s, cb) {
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
        if (cb) setImmediate(cb);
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

module.exports = { fakeProcess, fakeCli, fakeCodexRpc, codexHandshake, fakeProviders, lines, noSync };
