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
// A fake one-turn CLI: records argv + stdin, then script(p, n, call) plays the turn
// (n is the 1-based call number, call is {bin, args, cwd, input}) and ends it.
// A copilot/gemini binary is not one-shot any more (2026-12-21, below): the
// same script shape is translated onto its RPC wire instead, so a caller
// that still reaches for fakeCli with one of those bins gets a process that
// answers the handshake rather than one that hangs waiting for stdin EOF.
const isAgy = (bin) => /(^|[\\/])agy(\.exe|\.cmd)?$/i.test(String(bin || '').trim());
function fakeCli(script, pidBase = 4242) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const who = String(bin) + ' ' + (args || []).join(' ');
    if (/copilot/i.test(who)) return rpcSpawn('copilot', script, calls, pidBase)(bin, args, opts);
    if (/gemini/i.test(who)) return rpcSpawn('gemini', script, calls, pidBase)(bin, args, opts);
    // Antigravity's CLI is agy, and `agy acp` speaks the protocol Gemini's does (lib/antigravity.js): the same fake
    // answers it. Told by the program's own name (agy, agy.exe, agy.cmd, with or without a folder before it), so a
    // folder or an argument that merely holds those letters is not taken for it (an agy.cmd run through cmd.exe is
    // found in the line handed to it).
    if (isAgy(bin) || /(^|[\\/"\s])agy\.(cmd|bat)(["\s]|$)/i.test((args || []).join(' '))) return rpcSpawn('gemini', script, calls, pidBase)(bin, args, opts);
    const p = fakeProcess(pidBase + calls.length);
    let input = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s, cb) => { input += s; if (cb) setImmediate(cb); return true; };   // a real stream calls the write callback once flushed (lib/chat.js answer waits for it)
    p.stdin.end = (s) => { if (s) input += s; const call = { bin, args, cwd: opts.cwd, input }; calls.push(call); setImmediate(() => script(p, calls.length, call)); };
    return p;
  };
  return { spawn, calls };
}
// A fake Copilot SDK headless server / Gemini ACP agent (2026-12-21), driven
// by the same script shape the one-shot fakes took: script(p, n, call) plays
// the turn with lines(p, [...old JSONL events...]) and p.emit('exit', code),
// possibly gated (the script keeps a release closure and emits later). The
// script's stdout/exit are intercepted into a queue and translated onto the
// wire lib/chat.js now speaks, so the old events keep their board-visible
// meaning without the test rewriting every turn by hand:
//   Copilot: ping -> session.create|resume -> session.send (the script runs
//     then, call.input is the prompt; a create answers a provisional
//     cp-fake-<n> id, and the script's session.start/result event is what
//     renames the stored session, as the real event stream does); each
//     event goes out Content-Length framed as a session.event
//     notification, a result event is
//     followed by session.idle (the SDK's end of turn), and a
//     permission.requested event pauses the queue until the board's
//     session.permissions.handlePendingPermissionRequest arrives - what
//     follows it in the script is what Copilot does after the decision.
//   Gemini: initialize -> session/new|load (the script is pre-run here, so
//     its init event's session_id can be the session/new result the board
//     stores; call.input is not known yet at that point) -> [session/set_mode]
//     -> session/prompt (call.input is the prompt text, delivery starts);
//     stream-json events become session/update notifications (message ->
//     agent_message_chunk, tool_use/result -> tool_call/tool_call_update),
//     a result event answers the prompt (stats ride as usage, an error
//     result or error event as the prompt's JSON-RPC error), and a script
//     {type:'request_permission', options, toolCall} event sends the ACP
//     session/request_permission request and pauses the queue until the
//     board's selected/cancelled response arrives.
// An exit with no result before it is a real process death, as it was.
// call is {bin, args, cwd, sent:[every RPC message the board wrote], input}.
// Replies are synchronous, as the old fake's one-immediate turn was: a gated
// script is what makes a turn stay busy, not handshake round trips.
const GEMINI_TOOL_KIND = { run_shell_command: 'execute', read_file: 'read', read_many_files: 'read', list_directory: 'read', grep_search: 'search', glob: 'search', write_file: 'edit', replace: 'edit', web_fetch: 'fetch', google_web_search: 'fetch' };
function rpcSpawn(provider, script, calls, pidBase) {
  return (bin, args, opts) => {
    const n = calls.length + 1;
    const p = fakeProcess(pidBase + calls.length);
    const call = { bin, args, cwd: opts.cwd, sent: [], input: '' };
    calls.push(call);
    const realOut = p.stdout.emit.bind(p.stdout), realEmit = p.emit.bind(p);
    let exited = false;
    const realExit = (code) => { if (!exited) { exited = true; realEmit('exit', code); } };
    p.kill = () => { p.killed = true; setImmediate(() => realExit(null)); };   // a kill is a death, not a scripted exit
    const toBoard = (msg) => {
      if (provider === 'copilot') {
        const body = Buffer.from(JSON.stringify(msg), 'utf8');
        realOut('data', Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n', 'ascii'), body]));
      } else realOut('data', JSON.stringify(msg) + '\n');
    };
    const respond = (id, result) => toBoard({ jsonrpc: '2.0', id, result });
    const respondError = (id, message) => toBoard({ jsonrpc: '2.0', id, error: { code: -32000, message } });

    // The script's old JSONL, queued in order; delivery starts at
    // session.send / session/prompt and pauses at a permission ask.
    const queue = [];
    let delivering = false, waiting = false, done = false, pumping = false, scriptRan = false;
    let sessionId = '', promptId = null, permId = null, permSeq = 0, deltaText = '';
    const runScript = () => { if (!scriptRan) { scriptRan = true; script(p, n, call); } };
    let scriptBuf = '';
    const enqueue = (ev) => { queue.push(ev); pump(); };
    p.stdout.emit = (name, ...a) => {
      if (name !== 'data') return realOut(name, ...a);
      scriptBuf += String(a[0]);
      let k;
      while ((k = scriptBuf.indexOf('\n')) >= 0) {
        const line = scriptBuf.slice(0, k); scriptBuf = scriptBuf.slice(k + 1);
        if (line.trim()) enqueue(JSON.parse(line));
      }
      return true;
    };
    p.emit = (name, ...a) => {
      if (name !== 'exit') return realEmit(name, ...a);
      if (scriptBuf.trim()) { const line = scriptBuf; scriptBuf = ''; enqueue(JSON.parse(line)); }   // a last line needs no newline
      enqueue({ __exit: a[0] });
      return true;
    };

    const copilotEvent = (event) => toBoard({ jsonrpc: '2.0', method: 'session.event', params: { sessionId, event } });
    const geminiUpdate = (update) => toBoard({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
    function deliver(ev) {
      if (provider === 'copilot') {
        if (ev.type === 'permission.requested') { waiting = !(ev.data && ev.data.resolvedByHook); copilotEvent(ev); return; }   // a hook-resolved ask is told, not waited on
        copilotEvent(ev);
        if (ev.type === 'result') { copilotEvent({ type: 'session.idle', data: { sessionId: ev.sessionId || sessionId } }); done = true; }
        else if (ev.type === 'session.idle') done = true;
        return;
      }
      switch (ev.type) {
        case 'init':   // its session_id/model already rode the session/new result (or arrived gated, too late to rename the session)
          geminiUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } });
          return;
        case 'message': {
          const content = String(ev.content || '');
          if (ev.role !== 'assistant' && ev.role !== 'model') {
            geminiUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content } });
            return;
          }
          let text = content;
          if (ev.delta) deltaText += content;
          else {   // a whole message repeating its deltas is said once, as the old reader had it
            if (deltaText && content.startsWith(deltaText)) text = content.slice(deltaText.length);
            deltaText = '';
          }
          if (text) geminiUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
          return;
        }
        case 'tool_use':
          deltaText = '';
          geminiUpdate({ sessionUpdate: 'tool_call', toolCallId: ev.tool_id, title: ev.tool_name, kind: GEMINI_TOOL_KIND[ev.tool_name] || 'other', status: 'pending', rawInput: ev.parameters || {} });
          return;
        case 'tool_result': {
          deltaText = '';
          const out = typeof ev.output === 'string' ? ev.output
            : ev.output && typeof ev.output === 'object' ? String(ev.output.content || ev.output.output || ev.output.error || '') : '';
          geminiUpdate({ sessionUpdate: 'tool_call_update', toolCallId: ev.tool_id, status: ev.status && ev.status !== 'success' ? 'failed' : 'completed',
            content: out ? [{ type: 'content', content: { type: 'text', text: out } }] : [] });
          return;
        }
        case 'error': {
          deltaText = '';
          const message = String(ev.message || (ev.error && ev.error.message) || ev.error || 'Gemini 出錯了');
          if (ev.severity === 'warning') { geminiUpdate({ sessionUpdate: 'Gemini 警告', title: message }); return; }
          respondError(promptId, message); done = true;   // the prompt itself failed: ACP's shape for a turn-ending error
          return;
        }
        case 'result': {
          deltaText = '';
          if (ev.status === undefined || ev.status === 'success') {
            respond(promptId, Object.assign({ stopReason: 'end_turn' }, ev.stats ? { usage: ev.stats } : {}));
          } else respondError(promptId, String((ev.error && ev.error.message) || ev.message || 'Gemini 這一輪失敗了'));
          done = true;
          return;
        }
        case 'request_permission':
          waiting = true; permId = 'fake-perm-' + (++permSeq);
          toBoard({ jsonrpc: '2.0', id: permId, method: 'session/request_permission',
            params: { sessionId, options: ev.options || [], toolCall: ev.toolCall || {} } });
          return;
        default:
          deltaText = '';
          geminiUpdate({ sessionUpdate: String(ev.type), title: String(ev.message || ev.name || '') });
      }
    }
    function pump() {
      if (!delivering || waiting || done || pumping) return;
      pumping = true;
      try {
        while (queue.length && !waiting && !done) {
          const ev = queue.shift();
          if (ev.__exit !== undefined) { done = true; realExit(ev.__exit == null ? 0 : ev.__exit); break; }
          deliver(ev);
        }
      } finally { pumping = false; }
    }

    const onCopilot = (msg) => {
      call.sent.push(msg);
      const params = msg.params || {};
      if (msg.method === 'ping') respond(msg.id, { message: 'pong' });
      else if (msg.method === 'session.create' || msg.method === 'session.resume') {
        if (msg.method === 'session.resume' && script.sessionError) { respondError(msg.id, script.sessionError); return; }
        sessionId = String(params.sessionId || ('cp-fake-' + n));
        respond(msg.id, { sessionId });
      } else if (msg.method === 'session.send') {
        call.input = String(params.prompt || '');
        respond(msg.id, { messageId: 'msg-' + n });
        delivering = true; runScript(); pump();
      } else if (msg.method === 'session.permissions.handlePendingPermissionRequest') {
        if (call.decisionError) { respondError(msg.id, call.decisionError); return; }   // the server rejects the decision: the permission stays pending (red-blue 2026-12-22)
        respond(msg.id, {});
        // the decision landed: the script's next events are Copilot carrying
        // on, a tick later - the answer's write flush is confirmed first, as
        // a real pipe confirms it before the server acts on the decision
        if (waiting) { waiting = false; setImmediate(pump); }
      } else if (msg.method) respondError(msg.id, 'fake copilot does not know ' + msg.method);
    };
    const onGemini = (msg) => {
      call.sent.push(msg);
      const params = msg.params || {};
      if (msg.method === 'initialize') {
        respond(msg.id, { protocolVersion: 1, agentCapabilities: script.caps || { loadSession: true, promptCapabilities: { image: true } }, agentInfo: { name: 'fake-gemini', version: '0' } });
      } else if (msg.method === 'session/new' || msg.method === 'session/load') {
        if (msg.method === 'session/load' && script.sessionError) { respondError(msg.id, script.sessionError); return; }
        runScript();   // pre-run: the init event names the session the board will store and load next turn
        const init = queue.find((e) => e.type === 'init') || {};
        sessionId = String(init.session_id || params.sessionId || ('gm-fake-' + n));
        const model = String(init.model || 'gemini-fake');
        respond(msg.id, { sessionId, modes: { availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }, { id: 'yolo', name: 'YOLO' }], currentModeId: 'default' },
          models: { availableModels: [{ modelId: model, name: model }], currentModelId: model } });
      } else if (msg.method === 'session/set_mode') { if (call.modeError) respondError(msg.id, call.modeError); else respond(msg.id, {}); }
      else if (msg.method === 'session/prompt') {
        promptId = msg.id;
        call.input = ((params.prompt || []).find((x) => x.type === 'text') || {}).text || '';
        delivering = true; pump();
      } else if (msg.method === 'session/cancel') {
        if (promptId !== null && !done) { respond(promptId, { stopReason: 'cancelled' }); done = true; }
      } else if (!msg.method && waiting && msg.id === permId) {
        waiting = false; permId = null; setImmediate(pump);   // the board's answer landed (flush confirmed first, as above): Gemini carrying on
      } else if (msg.method) respondError(msg.id, 'fake gemini does not know ' + msg.method);
    };

    let inBuf = Buffer.alloc(0), inText = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s, cb) => {
      if (cb) setImmediate(cb);   // flushed, as a real pipe's write callback (lib/chat.js answer waits for it)
      if (provider === 'copilot') {
        inBuf = Buffer.concat([inBuf, Buffer.isBuffer(s) ? s : Buffer.from(String(s))]);
        for (;;) {
          const headEnd = inBuf.indexOf('\r\n\r\n');
          if (headEnd < 0) break;
          const m = /content-length\s*:\s*(\d+)/i.exec(inBuf.slice(0, headEnd).toString('ascii'));
          const len = m ? Number(m[1]) : 0;
          if (inBuf.length < headEnd + 4 + len) break;
          const body = inBuf.slice(headEnd + 4, headEnd + 4 + len);
          inBuf = inBuf.slice(headEnd + 4 + len);
          onCopilot(JSON.parse(body.toString('utf8')));
        }
      } else {
        inText += String(s);
        let k;
        while ((k = inText.indexOf('\n')) >= 0) {
          const line = inText.slice(0, k); inText = inText.slice(k + 1);
          if (line.trim()) onGemini(JSON.parse(line));
        }
      }
      return true;
    };
    let ended = false;
    p.stdin.end = () => {   // the turn is over and the board closed stdin: the server exits, as the real one does on EOF (synchronously, as the replies above)
      if (ended) return;
      ended = true; p.stdin.writableEnded = true;
      realExit(0);
    };
    return p;
  };
}
function fakeCopilotRpc(script, pidBase = 4242) {
  const calls = [];
  return { spawn: rpcSpawn('copilot', script, calls, pidBase), calls };
}
function fakeGeminiRpc(script, pidBase = 4242) {
  const calls = [];
  return { spawn: rpcSpawn('gemini', script, calls, pidBase), calls };
}
// A fake Antigravity (`agy acp`): the same ACP agent as the fake Gemini - what agy answers differently on the real
// wire (its modes have no 'yolo', lib/antigravity.js) is not played here.
const fakeAgyRpc = fakeGeminiRpc;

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

// What was said to a provider, without the board's own note a session's first message carries (lib/delivered.js NOTE)
const NOTE_AT = /^<session-board-note>\n[\s\S]*?\n<\/session-board-note>\n\n/;
const said = (text) => String(text).replace(NOTE_AT, '');
module.exports = { said, NOTE_AT, fakeProcess, fakeCli, fakeCopilotRpc, fakeGeminiRpc, fakeAgyRpc, isAgy, fakeCodexRpc, codexHandshake, fakeProviders, lines, noSync };
