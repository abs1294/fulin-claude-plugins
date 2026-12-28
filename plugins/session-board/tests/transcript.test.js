'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/transcript.test.js
// Transcript translation, phase 3 (2026-12-19): the board log and the three
// providers' transcript files become Claude-shaped JSONL a hook parsing
// Claude lines can read; copies are 0600, bounded, and cleaned up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const T = require('../lib/transcript');

const made = [];
const tmp = () => { const d = tmpDir('session-board-transcript-'); made.push(d); return d; };
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} } });
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const lines = (text) => text.trim().split('\n').map((l) => JSON.parse(l));

test('board log -> Claude JSONL shape (user/assistant/tool_use/tool_result)', () => {
  const log = [
    { id: '11111111-1111-4111-a111-111111111111', ts: 1766000000000, role: 'user', text: '幫我看這個檔' },
    { id: '22222222-2222-4222-a222-222222222222', ts: 1766000001000, role: 'tool', tool: 'Bash', text: 'cat x', detail: '內容', useId: 'call_1', toolInput: { command: 'cat x' } },
    { id: '33333333-3333-4333-a333-333333333333', ts: 1766000002000, role: 'assistant', text: '看完了' },
    { id: '44444444-4444-4444-a444-444444444444', ts: 1766000003000, role: 'error', text: '額度用完' },
  ];
  const out = lines(T.entriesToClaude(T.logToEntries(log), { sessionId: 'sess-1', cwd: '/proj', provider: 'codex' }));
  assert.strictEqual(out.length, 5);
  assert.deepStrictEqual(out.map((x) => x.type), ['user', 'assistant', 'user', 'assistant', 'system']);
  for (const x of out) {
    assert.strictEqual(x.sessionId, 'sess-1');
    assert.strictEqual(x.cwd, '/proj');
    assert.ok(x.uuid && x.timestamp.endsWith('Z'), 'uuid/timestamp present');
    assert.strictEqual(x.isSidechain, false);
  }
  assert.strictEqual(out[0].message.content, '幫我看這個檔');
  assert.strictEqual(out[1].parentUuid, out[0].uuid, 'parent chain');
  const use = out[1].message.content.find((b) => b.type === 'tool_use');
  assert.deepStrictEqual([use.id, use.name, use.input.command], ['call_1', 'Bash', 'cat x']);
  const res = out[2].message.content[0];
  assert.deepStrictEqual([res.type, res.tool_use_id, res.content], ['tool_result', 'call_1', '內容']);
  assert.strictEqual(out[3].message.content[0].text, '看完了');
  // deterministic: same log, same file (the write fingerprint relies on it)
  assert.strictEqual(
    T.entriesToClaude(T.logToEntries(log), { sessionId: 'sess-1', cwd: '/proj' }),
    T.entriesToClaude(T.logToEntries(log), { sessionId: 'sess-1', cwd: '/proj' }));
});

test('codex rollout parser: messages, function calls, context block skipped', () => {
  const text = [
    { timestamp: '2026-12-19T00:00:00Z', type: 'session_meta', payload: { id: 'th-1', cwd: '/proj' } },
    { timestamp: '2026-12-19T00:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>...</environment_context>' }] } },
    { timestamp: '2026-12-19T00:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '跑測試' }] } },
    { timestamp: '2026-12-19T00:00:03Z', type: 'event_msg', payload: { type: 'user_message', message: '跑測試' } },
    { timestamp: '2026-12-19T00:00:04Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: '{"command":"npm test"}' } },
    { timestamp: '2026-12-19T00:00:05Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'ok' } },
    { timestamp: '2026-12-19T00:00:06Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '全過' }] } },
    { timestamp: '2026-12-19T00:00:07Z', type: 'response_item', payload: { type: 'something_new', payload: {} } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n{"torn"';
  const r = T.parseProviderTranscript(text, 'codex');
  assert.strictEqual(r.sessionId, 'th-1');
  assert.strictEqual(r.cwd, '/proj');
  const out = lines(T.entriesToClaude(r.entries, { sessionId: r.sessionId, cwd: r.cwd }));
  assert.deepStrictEqual(out.map((x) => x.type), ['user', 'assistant', 'user', 'assistant']);
  assert.strictEqual(out[0].message.content, '跑測試', 'no context block, no event_msg duplicate');
  assert.strictEqual(out[1].message.content[0].name, 'Bash', 'shell normalized');
  assert.strictEqual(out[2].message.content[0].content, 'ok');
});

test('copilot events parser: messages and tool execution pairs', () => {
  const text = [
    { type: 'session.start', timestamp: '2026-12-19T00:00:00Z', data: { sessionId: 'cp-1', context: { cwd: '/proj' } } },
    { type: 'user.message', timestamp: '2026-12-19T00:00:01Z', data: { content: '改這行' } },
    { type: 'tool.execution_start', timestamp: '2026-12-19T00:00:02Z', data: { toolCallId: 't1', toolName: 'edit', arguments: { path: 'a.js' } } },
    { type: 'tool.execution_complete', timestamp: '2026-12-19T00:00:03Z', data: { toolCallId: 't1', success: false, result: { content: '找不到' } } },
    { type: 'assistant.message', timestamp: '2026-12-19T00:00:04Z', data: { content: '改不了' } },
  ].map((x) => JSON.stringify(x)).join('\n');
  const r = T.parseProviderTranscript(text, 'copilot');
  assert.strictEqual(r.sessionId, 'cp-1');
  const out = lines(T.entriesToClaude(r.entries, { sessionId: r.sessionId, cwd: r.cwd }));
  assert.deepStrictEqual(out.map((x) => x.type), ['user', 'assistant', 'user', 'assistant']);
  assert.strictEqual(out[1].message.content[0].name, 'Edit');
  assert.strictEqual(out[2].message.content[0].is_error, true);
  assert.strictEqual(out[2].message.content[0].content, '找不到');
});

test('gemini chat parser: JSON object with toolCalls', () => {
  const text = JSON.stringify({
    sessionId: 'gm-1',
    messages: [
      { id: 'm1', timestamp: '2026-12-19T00:00:00Z', type: 'user', content: '查一下' },
      { id: 'm2', timestamp: '2026-12-19T00:00:01Z', type: 'gemini', content: '查到了', model: 'gemini-x',
        toolCalls: [{ id: 'g1', name: 'google_web_search', args: { query: 'x' }, status: 'success', resultDisplay: '結果' }] },
      { id: 'm3', timestamp: '2026-12-19T00:00:02Z', type: 'info', content: '提示' },
    ],
  });
  const r = T.parseProviderTranscript(text, 'gemini');
  assert.strictEqual(r.sessionId, 'gm-1');
  const out = lines(T.entriesToClaude(r.entries, { sessionId: r.sessionId, cwd: '/proj' }));
  assert.deepStrictEqual(out.map((x) => x.type), ['user', 'assistant', 'assistant', 'user', 'system']);
  assert.strictEqual(out[2].message.content[0].name, 'WebSearch');
  assert.strictEqual(out[3].message.content[0].content, '結果');
});

test('unrecognised transcript yields nothing (caller falls back)', () => {
  assert.deepStrictEqual(T.parseProviderTranscript('not json\n{"x":1}\n', 'codex').entries, []);
  assert.strictEqual(T.translateFile({ provider: 'codex', srcPath: '/no/such/file.jsonl', stateDir: tmp() }), null);
});

test('translateFile: copy is 0600, cached by source fingerprint, regenerated on growth', () => {
  const dir = tmp(), state = path.join(dir, 'state');
  const src = path.join(dir, 'rollout.jsonl');
  const line = (text) => JSON.stringify({ timestamp: '2026-12-19T00:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n';
  mk(src, line('第一句'));
  const a = T.translateFile({ provider: 'codex', srcPath: src, stateDir: state, sessionId: 's', cwd: dir });
  assert.ok(a && a.path && !a.cached);
  assert.match(fs.readFileSync(a.path, 'utf8'), /第一句/);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(a.path).mode & 0o777, 0o600);
  const b = T.translateFile({ provider: 'codex', srcPath: src, stateDir: state, sessionId: 's', cwd: dir });
  assert.strictEqual(b.cached, true, 'unchanged source not re-parsed');
  fs.appendFileSync(src, line('第二句'));
  const c = T.translateFile({ provider: 'codex', srcPath: src, stateDir: state, sessionId: 's', cwd: dir });
  assert.strictEqual(c.cached, false);
  assert.match(fs.readFileSync(c.path, 'utf8'), /第二句/);
});

test('cleanup: count, age and total-size caps, keepFile survives', () => {
  const dir = tmp(), state = path.join(dir, 'state');
  const tdir = T.transcriptsDir(state);
  fs.mkdirSync(tdir, { recursive: true });
  const now = Date.now();
  const put = (name, size, ageMs) => {
    const f = path.join(tdir, name);
    fs.writeFileSync(f, 'x'.repeat(size));
    fs.writeFileSync(f + '.meta.json', '{}');
    const t = new Date(now - ageMs);
    fs.utimesSync(f, t, t);
    return f;
  };
  const keep = put('keep.jsonl', 10, 40 * 24 * 3600 * 1000);   // old but kept
  put('old.jsonl', 10, 40 * 24 * 3600 * 1000);
  put('a.jsonl', 100, 3000);
  put('b.jsonl', 100, 2000);
  put('c.jsonl', 100, 1000);
  const r = T.cleanupTranscripts(state, keep, { maxFiles: 3, maxBytes: 250, now });
  assert.ok(fs.existsSync(keep), 'the copy just written is never removed');
  assert.ok(!fs.existsSync(path.join(tdir, 'old.jsonl')), 'past the age cap');
  assert.ok(!fs.existsSync(path.join(tdir, 'old.jsonl.meta.json')), 'meta goes with it');
  const left = fs.readdirSync(tdir).filter((n) => n.endsWith('.jsonl'));
  assert.ok(left.length <= 3, 'count cap: ' + left);
  assert.ok(r.removed.length >= 2);
});

test('board transcript: written from log, unchanged log not rewritten', () => {
  const dir = tmp(), state = path.join(dir, 'state');
  const log = [{ id: 'x', ts: Date.now(), role: 'user', text: '你好' }];
  const p = T.writeBoardTranscript({ stateDir: state, provider: 'copilot', sessionId: 'board-1', entrySessionId: 'cp-9', cwd: dir, log });
  assert.ok(p && fs.existsSync(p));
  const out = lines(fs.readFileSync(p, 'utf8'));
  assert.strictEqual(out[0].sessionId, 'cp-9', 'entries carry the provider session id');
  const mtime = fs.statSync(p).mtimeMs;
  assert.strictEqual(T.writeBoardTranscript({ stateDir: state, provider: 'copilot', sessionId: 'board-1', entrySessionId: 'cp-9', cwd: dir, log }), p);
  assert.strictEqual(fs.statSync(p).mtimeMs, mtime, 'same content, no rewrite');
});
