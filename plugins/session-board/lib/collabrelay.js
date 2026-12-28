'use strict';
// The board's own collaboration messaging tool (phase 1, 2026-12-22): members
// of a collaboration talk through the board instead of Claude Code's native
// SendMessage, which only reaches Claude sessions registered by name - a
// Codex member was unreachable and the brief telling it to use SendMessage
// was a lie. Now the board hands Claude and Codex members an MCP server
// (this very file, run by the provider CLI as its child, the mcpproxy
// pattern) with board_send_message / board_list_members; the server posts
// the call back to the board on 127.0.0.1 with a per-member token, and the
// board delivers into the recipient's conversation - at once when it is
// idle, queued (on disk, so a board restart still delivers) while it works,
// waking it when its process is gone. The recipient gets the same
// <cross-session-message from-name="..."> wrapping Claude's own messaging
// uses, so all four providers read it the same way.
//
// No external dependency, by the user's explicit condition: Node built-ins
// only, no package to install, no network beyond this computer, nothing for
// the user to start or maintain - the provider CLI starts this script when
// the member's process starts and it ends with that process (stdin EOF).
// The token lives in a spec file (0600) in the board's data folder, never
// on a command line; it is bound to one member (its session and the
// collaborations it belongs to), expires, and is revoked when the member's
// process is replaced. Same-machine programs running as the user can read
// the spec file - the same boundary as the board's own token file.
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const SERVER_NAME = 'session_board_collab';
const TOOLS = [
  {
    name: 'board_send_message',
    description: '傳訊息給同一個合作的其他成員（看板轉接，Claude/Codex/Copilot/Gemini 都收得到）。to 填對方的代號；對方忙碌時訊息會排隊、做完手邊的回合就送達，不用等回覆、不要重送。回傳會說已送達還是排隊中。',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: '收件成員的代號（簡報裡的代號，或 board_list_members 查到的）' },
        message: { type: 'string', description: '訊息內容' },
        collab: { type: 'integer', description: '合作編號；同時在多個合作、代號分不清是哪一個時才需要填' },
      },
      required: ['to', 'message'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'board_list_members',
    description: '列出你所在的合作與成員代號、角色、是哪一家（Claude/Codex/Copilot/Gemini/終端機），確認要傳給誰。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const MAX_TEXT = 8000;
const MAX_CHAIN = 24;         // the same over any members (A->B->C->A...): looser, as one member talks with several
const CHAIN_WINDOW_MS = 2 * 60 * 1000;   // ...and only for quick replies: a runaway loop answers at once; a member working between messages restarts the count (review 2026-12-22)
const MAX_HOP = 8;            // A->B->A->B... chains longer than this are stopped, not delivered
const COPY_EARLY_MS = 60 * 1000;   // a transcript copy may carry a timestamp a little before the board record of its sending
const HOP_WINDOW_MS = 10 * 60 * 1000;   // a reply within this of receiving counts as the next hop
const DEDUPE_MS = 60 * 1000;
const RATE_MAX = 20, RATE_WINDOW_MS = 60 * 1000;   // per sender
const RECORDS_MAX = 1000;
const QUEUE_MAX_PER_MEMBER = 50, QUEUE_MAX = 300;   // queued messages are never dropped, so the queue itself is bounded at the door (review 2026-12-22)
const TOKEN_TTL_MS = 48 * 3600 * 1000;   // a kept-alive member process lives 24h; the token outlives it a little, never for ever

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const cleanText = (v) => String(v || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_TEXT);

// The message as the recipient reads it: Claude's own wrapping. The body
// cannot close the wrapper or open one of its own (a member quoting a
// message must not be able to forge one from somebody else).
// relayId: the board record it delivers, carried on the tag so the timeline
// knows its own copy by id, never by guessing from words and time (review 2026-12-22)
function wrap(fromName, text, relayId) {
  const name = String(fromName || '').replace(/["<>\r\n]/g, '');
  const id = String(relayId || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  const body = cleanText(text).replace(/<(\/?)cross-session-message\b[^>]*>/gi, '<\\$1cross-session-message>');
  return '<cross-session-message from-name="' + name + '"' + (id ? ' relay-id="' + id + '"' : '') + '>\n' + body + '\n</cross-session-message>';
}

// The queue + the timeline records, on disk; tokens in memory only.
class Relay {
  constructor(o = {}) {
    this.file = o.file || '';
    this.now = o.now || (() => Date.now());
    this.tokenTtlMs = o.tokenTtlMs || TOKEN_TTL_MS;
    this.tokens = new Map();   // sha256(token) -> {sessionId, memberships:[{collabId,name}], exp}
    this.state = { queue: [], records: [] };
    if (this.file) {
      try {
        const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (j && Array.isArray(j.queue) && Array.isArray(j.records)) this.state = { queue: j.queue, records: j.records };
        else throw new Error('shape');
      } catch (e) {
        // a damaged queue file is kept aside, never silently emptied
        try { if (fs.existsSync(this.file)) fs.renameSync(this.file, this.file + '.bad-' + Date.now()); this.loadError = '合作傳訊佇列檔損壞，已改名保留，排隊中的訊息可能遺失'; } catch (x) {}
      }
    }
  }
  // The queue as another board on the same data left it (lib/lead.js): read when this one takes over
  reload() { try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (j && Array.isArray(j.queue) && Array.isArray(j.records)) this.state = { queue: j.queue, records: j.records }; } catch (e) {} }
  _save() {
    if (!this.file) return true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      try { fs.chmodSync(this.file, 0o600); } catch (e) {}
      this.saveError = '';
      return true;
    } catch (e) { this.saveError = String((e && e.message) || e); return false; }
  }
  issueToken(identity) {
    const token = crypto.randomBytes(32).toString('hex');
    this.tokens.set(sha(token), {
      sessionId: String(identity.sessionId || ''),
      memberships: (identity.memberships || []).map((m) => ({ collabId: m.collabId, name: String(m.name || '') })),
      exp: this.now() + this.tokenTtlMs,
    });
    this.lastHash = sha(token);
    return token;
  }
  auth(token) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const got = Buffer.from(sha(token));
    for (const [hash, id] of this.tokens) {
      if (crypto.timingSafeEqual(got, Buffer.from(hash))) {
        if (id.exp <= this.now()) { this.tokens.delete(hash); return null; }
        return id;
      }
    }
    return null;
  }
  revokeSession(sessionId) {
    for (const [hash, id] of this.tokens) if (id.sessionId === sessionId) this.tokens.delete(hash);
  }
  // A conversation going on under another id (/clear): its token follows,
  // so the tool in the still-running process keeps working.
  rebind(from, to) {
    for (const id of this.tokens.values()) if (id.sessionId === from) id.sessionId = to;
    let changed = false;
    for (const r of this.state.records) if (r.state === 'queued' && r.toSessionId === from) { r.toSessionId = to; changed = true; }
    if (changed) this._save();
  }
  revokeSessionExcept(sessionId, keepHash) {
    for (const [hash, id] of this.tokens) if (id.sessionId === sessionId && hash !== keepHash) this.tokens.delete(hash);
  }
  // How deep in a reply chain a message from this member to toName is: it
  // received a relayed message from toName recently, so this is the next hop.
  // Counted per pair of members, across every collaboration (a member's code is
  // its own in all of them, lib/codes.js): the same pair cannot dodge the guard
  // by alternating collaborations, and a member talking with several others is
  // not stopped for their exchanges added together (review 2026-12-22).
  // collabId is no longer read (kept for the callers). Without toName: any
  // member it heard from in the last CHAIN_WINDOW_MS - the chain of quick
  // replies over several members, held to MAX_CHAIN.
  hopFor(collabId, fromName, at, toName) {
    const t = at || this.now();
    let hop = 1;
    for (const r of this.state.records) {
      if (r.toName === fromName && (toName === undefined || r.fromName === toName) && r.state === 'delivered' && t - (r.deliveredAt || r.at) <= (toName === undefined ? CHAIN_WINDOW_MS : HOP_WINDOW_MS)) hop = Math.max(hop, ((toName === undefined ? r.chain || r.hop : r.hop) || 1) + 1);
    }
    return hop;
  }
  // '' when the message may go, else the reason told to the sender.
  guard(o) {
    const at = o.at || this.now();
    if (!cleanText(o.text)) return '訊息是空的，沒有送出';
    const len = String(o.text).replace(/\r\n/g, '\n').trim().length;   // counted as cleanText keeps it: a CRLF is one line break
    if (len > MAX_TEXT) return '訊息太長（最多 ' + MAX_TEXT + ' 字，這則 ' + len + ' 字），沒有送出；請縮短或把長內容寫進帳本、訊息裡講位置。';
    if ((o.chain || 1) > MAX_CHAIN) return '這一串訊息已經在成員之間轉了 ' + MAX_CHAIN + ' 手以上，看板先擋下這一則，避免幾個成員輪流互傳燒額度。有新的事要講，過一陣子再傳，或寫進帳本。';
    if ((o.hop || 1) > MAX_HOP) return '你們已經來回傳了 ' + MAX_HOP + ' 次以上，看板先擋下這一則，避免兩邊一直互相回覆燒額度。有新的事要講，過一陣子再傳，或寫進帳本。';
    // rate and repeat: per sender across every collaboration, as the hop above
    const recent = this.state.records.filter((r) => r.fromName === o.fromName && r.state !== 'failed' && at - r.at <= RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX) return '傳得太快了（一分鐘 ' + RATE_MAX + ' 則上限），稍等一下再傳；對方忙碌時訊息本來就會排隊，不用重送。';
    const dup = this.state.records.some((r) => r.fromName === o.fromName && r.toName === o.toName
      && cleanText(r.text) === cleanText(o.text) && at - r.at <= DEDUPE_MS && r.state !== 'failed');
    if (dup) return '一分鐘內已經傳過一模一樣的一則給 ' + o.toName + '，這一則重複，沒有再送（對方忙碌時會排隊送達，不用重送）。';
    const waiting = this.queued();
    if (o.toSessionId && waiting.filter((r) => r.toSessionId === o.toSessionId).length >= QUEUE_MAX_PER_MEMBER) return o.toName + ' 還有 ' + QUEUE_MAX_PER_MEMBER + ' 則訊息沒收到（它一直在忙），這一則先不排隊；等它收完再傳，或寫進帳本。';
    if (waiting.length >= QUEUE_MAX) return '看板的傳訊佇列已經排了 ' + QUEUE_MAX + ' 則沒送出，這一則先不排隊；請等成員收完再傳，或寫進帳本。';
    return '';
  }
  record(o) {
    const rec = {
      id: crypto.randomUUID(), collabId: o.collabId, at: o.at || this.now(),
      fromName: String(o.fromName || ''), fromRole: String(o.fromRole || ''),
      toName: String(o.toName || ''), toRole: String(o.toRole || ''), toSessionId: String(o.toSessionId || ''),
      text: cleanText(o.text), state: o.state || 'queued', hop: o.hop || 1, chain: o.chain || o.hop || 1,
      note: o.note ? String(o.note).slice(0, 200) : undefined,
      tagged: true,   // delivered with its id on the tag (wrap): the timeline matches its copy by id only
    };
    this.state.records.push(rec);
    while (this.state.records.length > RECORDS_MAX) {
      const i = this.state.records.findIndex((r) => r.state !== 'queued');
      if (i < 0) break;
      this.state.records.splice(i, 1);
    }
    // and bounded in bytes: long messages must not grow the file for ever
    // (a queued record is never the one dropped - that would lose a message)
    while (this.state.records.length > 50 && JSON.stringify(this.state.records).length > 2 * 1024 * 1024) {
      const i = this.state.records.findIndex((r) => r.state !== 'queued');
      if (i < 0) break;
      this.state.records.splice(i, 1);
    }
    if (rec.state === 'queued') this.state.queue.push(rec.id);
    this._save();
    return rec;
  }
  queued() {
    const byId = new Map(this.state.records.map((r) => [r.id, r]));
    return this.state.queue.map((id) => byId.get(id)).filter((r) => r && r.state === 'queued');
  }
  setState(id, state, note) {
    const rec = this.state.records.find((r) => r.id === id);
    if (!rec) return null;
    rec.state = state;
    if (state === 'delivered') rec.deliveredAt = this.now();
    if (note !== undefined) rec.note = note ? String(note).slice(0, 200) : undefined;
    if (state !== 'queued') this.state.queue = this.state.queue.filter((x) => x !== id);
    this._save();
    return rec;
  }
  // One more failed delivery attempt, kept on disk with its reason.
  bump(id, note) {
    const rec = this.state.records.find((r) => r.id === id);
    if (!rec) return null;
    rec.attempts = (rec.attempts || 0) + 1;
    if (note) rec.note = String(note).slice(0, 200);
    this._save();
    return rec;
  }
  recordsFor(collabId) { return this.state.records.filter((r) => r.collabId === collabId); }
}

// Board records + the old transcript timeline, one list: a relayed message
// also lands in a Claude recipient's transcript as an 'in' - that copy is
// the same message, shown once (the board's record, which knows whether it
// was queued or delivered). Native SendMessage history stays as it was.
function mergeTimeline(records, fromTranscripts, members) {
  const key = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const wordOf = (name, role) => {
    const list = members || [];
    let m = list.find((x) => name && x.name === name);
    if (!m && role) { const byRole = list.filter((x) => x.role === role); if (byRole.length === 1) m = byRole[0]; }
    if (!m) return undefined;
    return require('./collab').providerWord(m);   // one list of names (2026-12-27: this copy had no Antigravity, and said Claude)
  };
  const board = (records || []).map((r) => ({
    at: r.at, member: r.fromRole, dir: 'out', peer: r.toName, text: String(r.text || '').slice(0, 1200),
    delivered: r.state === 'delivered' ? true : r.state === 'failed' ? false : null,
    queued: r.state === 'queued' || undefined, relay: true,
    fromProvider: wordOf(r.fromName, r.fromRole), toProvider: wordOf(r.toName, r.toRole),
  }));
  // the relayed copy a recipient's transcript shows is the board record's. It carries the record's id
  // (relay-id on the tag, wrap): hidden by id, exactly - a native message of the same words, whenever it was
  // sent, has no id and stays. Only records from before ids were carried (no tagged flag) fall back to
  // matching words near their time: each hides one copy, the nearest inside its window, delivered ones
  // first; a queued or failed one from just before its sending to HOP_WINDOW_MS after (review 2026-12-22)
  const list = fromTranscripts || [], hidden = new Set();
  // (the id alone is not enough: the copy must also be that record's - to its recipient, from its sender, its
  // words - so an id typed into some other message hides nothing but a true copy)
  const byId = new Map((records || []).filter((r) => r.id).map((r) => [r.id, r])), seen = new Set();
  list.forEach((x, i) => {
    const r = x.dir === 'in' && x.relayId ? byId.get(x.relayId) : null;
    if (r && r.toRole === x.member && r.fromName === x.peer && key(r.text) === key(x.text)) { hidden.add(i); seen.add(r.id); }
  });
  // a record queued before ids were carried and delivered after has its copy found by id above: not guessed again
  const recs = (records || []).filter((r) => !r.tagged && !seen.has(r.id))
    .sort((p, q) => (p.state === 'delivered' ? 0 : 1) - (q.state === 'delivered' ? 0 : 1));
  for (const r of recs) {
    const t = r.state === 'delivered' ? (r.deliveredAt || r.at || 0) : (r.at || 0);
    let best = -1, gap = Infinity;
    list.forEach((x, i) => {
      if (hidden.has(i) || x.relayId || x.dir !== 'in' || r.toRole !== x.member || r.fromName !== x.peer || key(r.text) !== key(x.text)) return;
      const d = (x.at || 0) - t;
      const inside = r.state === 'delivered' ? Math.abs(d) <= HOP_WINDOW_MS : d >= -COPY_EARLY_MS && d <= HOP_WINDOW_MS;
      if (inside && Math.abs(d) < gap) { best = i; gap = Math.abs(d); }
    });
    if (best >= 0) hidden.add(best);
  }
  const rest = list.filter((x, i) => !hidden.has(i)).map((x) => Object.assign({}, x, {
    fromProvider: x.dir === 'out' ? wordOf('', x.member) : wordOf(x.peer, ''),
    toProvider: x.dir === 'out' ? wordOf(x.peer, '') : wordOf('', x.member),
  }));
  return rest.concat(board).sort((a, b) => a.at - b.at).slice(-200);
}

// ---- how a member process is handed the tool ----
// The entry both providers run: this script under the board's own Node, the
// spec file (board address + token) as its only argument.
function entryFor(o = {}) {
  return {
    command: o.nodePath || process.execPath,
    args: [o.scriptPath || __filename, String(o.specFile || '')],
  };
}
function writeSpec(dir, sessionId, spec) {
  const safe = String(sessionId || 'member').replace(/[^A-Za-z0-9-]/g, '').slice(0, 60) || 'member';
  const file = path.join(dir, 'collab-mcp-' + safe + '-' + crypto.randomBytes(6).toString('hex') + '.json');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ url: String(spec.url || ''), token: String(spec.token || '') }), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (e) {}
  // earlier specs of this member (a fresh one per process/turn) are dead
  // tokens on disk: removed, not left to accumulate
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith('collab-mcp-' + safe + '-') && path.join(dir, f) !== file) fs.unlinkSync(path.join(dir, f));
    }
  } catch (e) {}
  return file;
}
// Claude: --mcp-config carries the server; the allow rules (merged into
// --settings by lib/chat.js) keep every message from raising a card.
const claudeAllowRules = () => TOOLS.map((t) => 'mcp__' + SERVER_NAME + '__' + t.name);
function claudeArgs(entry) {
  return ['--mcp-config', JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } })];
}
// Codex: per-field -c overrides (the whole table in one -c is refused as
// "invalid transport", measured by others on codex-cli 0.169/0.174), with
// the tools pre-approved in Codex's own approval vocabulary - approval_mode
// "approve" per tool plus the server default, so sending a message never
// raises a card whatever the user's approval policy is. Session-only:
// nothing is written into ~/.codex/config.toml.
const tomlStr = (v) => JSON.stringify(String(v));
function codexOverrides(entry) {
  const base = 'mcp_servers.' + SERVER_NAME;
  const out = [
    base + '.command=' + tomlStr(entry.command),
    base + '.args=[' + entry.args.map(tomlStr).join(',') + ']',
    base + '.default_tools_approval_mode="approve"',
  ];
  for (const t of TOOLS) out.push(base + '.tools.' + t.name + '.approval_mode="approve"');
  return out.flatMap((x) => ['-c', x]);
}

// Copilot: the SDK session.create/resume mcpServers map (GitHub docs,
// 2026-12-22): a local stdio server, tools allowlisted to the board's two.
// Session-only, like Codex's overrides: nothing written to Copilot's own
// mcp-config.json, so asset sync never sees or overwrites it.
function copilotServers(entry) {
  return { [SERVER_NAME]: { type: 'local', command: entry.command, args: entry.args, tools: TOOLS.map((t) => t.name) } };
}
// Gemini: ACP session/new|load mcpServers, the stdio shape the ACP schema
// requires (name/command/args/env as name-value pairs, all present).
// Session-only: nothing written into Gemini's settings.json.
function geminiServers(entry) {
  return [{ name: SERVER_NAME, command: entry.command, args: entry.args, env: [] }];
}
// Is this tool call the board's own messaging tool? Copilot/Gemini have no
// per-tool pre-approval the board can set session-only without writing the
// user's own config, so the board answers their permission request itself -
// approve once, never a saved scope - but only for exactly this server's
// two tools. A lookalike name, another server's tool of the same name, or a
// shell command mentioning it must still raise the card.
function isBoardToolName(name) {
  const n = String(name || '').trim();
  for (const t of TOOLS) {
    if (n === SERVER_NAME + '/' + t.name || n === SERVER_NAME + '-' + t.name) return true;
    if (n === 'mcp_' + SERVER_NAME + '_' + t.name || n === 'mcp__' + SERVER_NAME + '__' + t.name) return true;
  }
  return false;
}
const isBareBoardTool = (name) => TOOLS.some((t) => String(name || '').trim() === t.name);
// Copilot's permissionRequest carries the structured serverName (GitHub
// SDK docs): that is the identity, the tool name alone is not - any MCP
// server can name a tool after ours. No serverName (an older runtime): the
// card, as for any tool; managed policy requiring a human is never
// auto-approved (review 2026-12-22).
function copilotBoardTool(req) {
  const r = req && typeof req === 'object' ? req : {};
  if (r.kind !== 'mcp' || r.managedApprovalRequired) return false;
  return r.serverName === SERVER_NAME && (isBareBoardTool(r.toolName) || isBoardToolName(r.toolName));
}
// Gemini's ACP toolCall carries _meta['gemini-cli'].mcp.{server_name,
// tool_name} (official ACP docs: compare the server name instead of
// parsing the title). The title is display text any server can shape: no
// _meta, no auto-approval - the card, as for any tool (review 2026-12-22).
function geminiBoardTool(params) {
  const tc = params && typeof params === 'object' && params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {};
  const meta = tc._meta && typeof tc._meta === 'object' && tc._meta['gemini-cli'] && typeof tc._meta['gemini-cli'] === 'object'
    ? tc._meta['gemini-cli'].mcp : null;
  if (!meta || typeof meta !== 'object') return false;
  if (['execute', 'edit', 'delete', 'move'].includes(tc.kind)) return false;
  return meta.server_name === SERVER_NAME && isBareBoardTool(meta.tool_name);
}

// ---- the MCP server itself (stdio JSON-RPC, one object per line) ----
// callBoard(method, params) -> {ok, text} | {ok:false, error}; injected so
// tests drive it without a board, and runStdio wires it to the local HTTP.
async function handleRpc(msg, callBoard) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
  const reply = (result) => (msg.id === undefined || msg.id === null ? null : { jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize': {
      const want = msg.params && typeof msg.params.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      return reply({
        protocolVersion: want || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, title: 'Session Board 合作傳訊', version: '1' },
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      if (!TOOLS.some((t) => t.name === name)) {
        return reply({ content: [{ type: 'text', text: '沒有這個工具：' + String(name || '') }], isError: true });
      }
      let r;
      try { r = await callBoard(name, args); } catch (e) { r = { ok: false, error: '看板沒有回應（' + String((e && e.message) || e).slice(0, 120) + '），訊息沒有送出' }; }
      if (!r || r.ok === false) return reply({ content: [{ type: 'text', text: String((r && r.error) || '傳送失敗') }], isError: true });
      return reply({ content: [{ type: 'text', text: String(r.text || '好') }] });
    }
    default:
      if (msg.id === undefined || msg.id === null) return null;   // a notification: nothing owed
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } };
  }
}

function postToBoard(spec, method, params) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(spec.url); } catch (e) { reject(new Error('看板位址不合法')); return; }
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(u.hostname)) {
      reject(new Error('看板位址不是本機，拒絕傳送')); return;   // the token never leaves this computer
    }
    const body = Buffer.from(JSON.stringify({ method, params }), 'utf8');
    const req = http.request({
      hostname: u.hostname, port: u.port || 80, path: u.pathname, method: 'POST', timeout: 15000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'x-collab-token': String(spec.token || '') },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { data = (data + d).slice(-256 * 1024); });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('看板回了看不懂的東西（' + res.statusCode + '）')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('看板太久沒有回應')));
    req.on('error', reject);
    req.end(body);
  });
}

function runStdio(spec, io = {}) {
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const callBoard = io.callBoard || ((method, params) => postToBoard(spec, method, params));
  let buf = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
      handleRpc(msg, callBoard).then((out) => { if (out) { try { stdout.write(JSON.stringify(out) + '\n'); } catch (e) {} } }).catch(() => {});
    }
  });
  const done = () => { if (io.onExit) io.onExit(0); else process.exit(0); };
  stdin.on('end', done);
  stdin.on('error', done);
  if (!io.stdin) { process.on('SIGTERM', done); process.on('SIGINT', done); }
}

if (require.main === module) {
  let spec = null;
  try { spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); } catch (e) {}
  if (!spec || !spec.url || !spec.token) {
    try { process.stderr.write('session-board collab mcp: spec 讀不懂，不啟動\n'); } catch (e) {}
    process.exit(1);
  }
  runStdio(spec);
}

module.exports = {
  SERVER_NAME, TOOLS, MAX_TEXT, MAX_HOP, Relay, wrap, cleanText, mergeTimeline,
  entryFor, writeSpec, claudeArgs, claudeAllowRules, codexOverrides, copilotServers, geminiServers, isBoardToolName, copilotBoardTool, geminiBoardTool,
  handleRpc, postToBoard, runStdio,
};
