'use strict';
// A stand-in `agy acp` that keeps its conversations the way agy 1.6.4 was measured to (2026-12-28, the header of
// lib/antigravity.js) - for the tests of 編輯重送 and of the role in the system prompt. No real CLI runs.
//   steps         every turn takes the next numbers of its session: the user's message one, each thing agy then does
//                 one more. A reply's chunks carry messageId 'step-N'; the user's replayed words carry none.
//   session/fork  {sessionId, cwd, mcpServers, _meta: {jetbrains: {air: {fork: {messageId}}}}} -> a new session holding
//                 the original up to and including the turn that step is in (any step of the turn), answered in the
//                 shape of session/new; no messageId: the whole of it; a step it has not: -32602 'fork point message
//                 "x" is not a message of this agent'. The original is not changed. The same process then takes
//                 session/prompt for the new id.
//   system prompt _meta.antigravity.systemPrompt.append in session/new's params stays with the session; a branch
//                 inherits it, and one given at the fork is ADDED. (_meta.systemPrompt.append is ignored.)
// What was not measured and is made up: an append at session/load is only written down (sessions' loadAppends), a turn
// stopped midway keeps what it had said.
// world(o) -> {spawn, calls, sessions}: spawn(bin, args, opts) is Channels' spawn; calls[i] = {bin, args, cwd, env,
// sent: [every message the board wrote], input: the prompt's text}; sessions: Map id -> {id, sys: [...], turns: [{user,
// steps: [n...], reply}], next, model, mode, from (the session it was branched from), loadAppends}.
// o.reply(session, text, n) -> the words of a turn's reply ('' : a turn that says nothing, so has no step id);
// o.turn(ctx) plays a turn itself (ctx: {io, msg, call, n, session, text, say(text) -> its step id, end(more)});
// o.append: false - this agy does not say it takes a system prompt append; o.caps: added to agentCapabilities;
// o.models: the model ids it has; o.forkFail: {code, message} every fork is refused with; o.forkSilent: a fork is never
// answered; o.noFork: session/fork is a method it does not know; o.forget(id): a session it no longer has;
// o.signedOut(): "Authentication required" to session/new|load.
// o.initLate / o.forkLate / o.openLate / o.modelLate / o.modeLate: initialize / a fork / a session/new|load / a set_model /
// a set_mode is answered only when the test calls
// o.late(); o.lingers: the process does not end when its stdin is closed, only when it is killed.
const { EventEmitter } = require('events');
const { fakeProcess } = require('./_fake');

const MODEL = 'gemini-helium-high';
const USAGE = { inputTokens: 100, outputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 110 };
const answerOf = (s) => ({
  sessionId: s.id,
  models: { availableModels: [{ modelId: MODEL, name: 'Gemini Helium (High)' }], currentModelId: s.model },
  modes: { currentModeId: s.mode, availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'auto' }, { id: 'plan' }] },
  configOptions: [],
  _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier' } } },
});
const appendOf = (params) => { const a = params && params._meta && params._meta.antigravity && params._meta.antigravity.systemPrompt && params._meta.antigravity.systemPrompt.append; return typeof a === 'string' && a ? a : ''; };

function world(o = {}, pidBase = 7600) {
  const sessions = new Map(), calls = [];
  let seq = 0;
  const open = (from) => {
    const s = { id: '5f0c1d2e-0000-4000-8000-' + String(++seq).padStart(12, '0'), sys: from ? from.sys.slice() : [], turns: [], next: 0, model: MODEL, mode: 'default', from: from ? from.id : '', loadAppends: [] };
    sessions.set(s.id, s);
    return s;
  };
  const has = (id) => (sessions.has(id) && !(o.forget && o.forget(id)) ? sessions.get(id) : null);
  const script = (msg, io, call, n) => {
    const params = msg.params || {};
    if (msg.method === 'initialize') {
      if (o.initLate && !msg._late) { o.late = () => { msg._late = true; script(msg, io, call, n); }; return; }   // answered when the test says
      io.respond(msg.id, { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' }, authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
        agentCapabilities: Object.assign({ loadSession: true, sessionCapabilities: { fork: {} } }, o.append === false ? {} : { _meta: { antigravity: { systemPrompt: { append: true } } } }, o.caps) });
    } else if (msg.method === 'session/new' || msg.method === 'session/load') {
      if (o.signedOut && o.signedOut()) { io.fail(msg.id, -32000, 'Authentication required'); return; }
      if (o.openLate && !msg._late) { o.late = () => { msg._late = true; script(msg, io, call, n); }; return; }   // answered when the test says
      let s;
      if (msg.method === 'session/load') {
        s = has(params.sessionId);
        if (!s) { io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId); return; }
        if (appendOf(params)) s.loadAppends.push(appendOf(params));
        io.sessionId = s.id;
        // the history, replayed before the answer: the user's words with no id, each reply with its step's
        for (const t of s.turns) {
          io.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: t.user } });
          if (t.reply) io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t.reply }, messageId: 'step-' + t.steps[t.steps.length - 1] });
        }
      } else {
        s = open(null);
        if (appendOf(params)) s.sys.push(appendOf(params));
        io.sessionId = s.id;
      }
      io.respond(msg.id, answerOf(s));
      io.update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
    } else if (msg.method === 'session/fork') {
      if (o.noFork) { io.fail(msg.id, -32601, 'Method not found: session/fork'); return; }
      if (o.forkSilent) return;
      if (o.forkLate && !msg._late) { o.late = () => { msg._late = true; script(msg, io, call, n); }; return; }   // answered when the test says
      if (o.forkFail) { io.fail(msg.id, o.forkFail.code, o.forkFail.message); return; }
      const from = has(params.sessionId);
      if (!from) { io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId); return; }
      const at = params._meta && params._meta.jetbrains && params._meta.jetbrains.air && params._meta.jetbrains.air.fork && params._meta.jetbrains.air.fork.messageId;
      let keep = from.turns.length;
      if (at !== undefined) {
        const k = from.turns.findIndex((t) => t.steps.some((x) => 'step-' + x === at));
        if (k < 0) { io.fail(msg.id, -32602, 'fork point message "' + at + '" is not a message of this agent'); return; }
        keep = k + 1;
      }
      const s = open(from);
      s.turns = from.turns.slice(0, keep).map((t) => Object.assign({}, t, { steps: t.steps.slice() }));
      s.next = s.turns.length ? s.turns[s.turns.length - 1].steps.slice(-1)[0] + 1 : 0;
      // (the model and the mode a branch starts in were not measured: here agy's own defaults, unless o.forkKeeps - so
      // that the board setting them again on the branch is seen)
      if (o.forkKeeps) { s.model = from.model; s.mode = from.mode; }
      if (appendOf(params)) s.sys.push(appendOf(params));
      io.sessionId = s.id;
      io.respond(msg.id, answerOf(s));
    } else if (msg.method === 'session/set_mode') {
      if (o.modeLate && !msg._late) { o.late = () => { msg._late = true; script(msg, io, call, n); }; return; }   // answered when the test says
      const s = has(params.sessionId);
      if (!s) io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId);
      else if (['default', 'accept-edits', 'auto', 'plan'].includes(params.modeId)) { s.mode = params.modeId; io.respond(msg.id, {}); }
      else io.fail(msg.id, -32602, 'Unknown mode: ' + params.modeId);
    } else if (msg.method === 'session/set_model') {
      if (o.modelLate && !msg._late) { o.late = () => { msg._late = true; script(msg, io, call, n); }; return; }   // answered when the test says
      const s = has(params.sessionId);
      if (!s) io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId);
      else if ((o.models || [MODEL]).includes(params.modelId)) { s.model = params.modelId; io.respond(msg.id, {}); }
      else io.fail(msg.id, -32602, 'Unknown model ID: ' + params.modelId);
    } else if (msg.method === 'session/prompt') {
      const s = has(params.sessionId);
      if (!s) { io.fail(msg.id, -32002, 'Session not found: ' + params.sessionId); return; }
      const text = ((params.prompt || []).find((x) => x.type === 'text') || {}).text || '';
      call.input = text; call.session = s.id;
      const t = { user: text, steps: [s.next++], reply: '' };
      s.turns.push(t);
      io.sessionId = s.id;
      const say = (words) => { const st = s.next++; t.steps.push(st); t.reply += words; io.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words }, messageId: 'step-' + st }); return 'step-' + st; };
      const end = (more) => io.respond(msg.id, Object.assign({ stopReason: 'end_turn', usage: USAGE }, more));
      if (o.turn) { o.turn({ io, msg, call, n, session: s, text, say, end }); return; }
      const words = o.reply ? o.reply(s, text, n) : '答' + s.turns.length;
      if (words) say(words);
      end();
    } else if (msg.method && msg.id !== undefined) io.fail(msg.id, -32601, 'Method not found: ' + msg.method);
  };
  const spawn = (bin, args, opts) => {
    const p = fakeProcess(pidBase + calls.length);
    const call = { bin, args, cwd: opts.cwd, env: opts.env, sent: [], input: '', session: '' };
    calls.push(call);
    const n = calls.length;
    let gone = false;
    const exit = (code) => { if (!gone) { gone = true; p.emit('exit', code); } };
    p.kill = () => { p.killed = true; setImmediate(() => exit(null)); };
    const out = (msg) => { if (!gone) p.stdout.emit('data', JSON.stringify(msg) + '\n'); };
    const io = {
      sessionId: '',
      respond: (id, result) => out({ jsonrpc: '2.0', id, result }),
      fail: (id, code, message) => out({ jsonrpc: '2.0', id, error: { code, message } }),
      update: (update) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: io.sessionId, update } }),
      exit,
    };
    let buf = '';
    p.stdin = new EventEmitter();
    p.stdin.write = (s, cb) => {
      if (cb) setImmediate(cb);
      buf += String(s);
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        call.sent.push(msg);
        queueMicrotask(() => { if (!gone) script(msg, io, call, n); });
      }
      return true;
    };
    // the turn is over and the board closed stdin: agy ends (o.lingers: not at once - it is still there, and can still answer, until it is killed)
    p.stdin.end = () => { p.stdin.writableEnded = true; if (!o.lingers) exit(0); };
    return p;
  };
  return { spawn, calls, sessions };
}

module.exports = { world, MODEL, USAGE };
