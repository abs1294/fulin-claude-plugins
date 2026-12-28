'use strict';
require('./_nocli');
// node --test plugins/session-board/tests/assets-antigravity.test.js
// Antigravity's column of the asset ledger (2026-12-28). Every cell is held to what the board does for Antigravity
// when it syncs (lib/portability.js) - the same converter, the same trust rule, the same sentences - and no sentence
// written about Codex, Copilot or Gemini may fall into the column. Homes and projects are made up
// (tests/_agyledger.js); no CLI is started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpDir } = require('./_tmp');
const A = require('../lib/assets');
const P = require('../lib/portability');
const Plain = require('../lib/assetplain');
const F = require('./_agyledger');

const fixture = (o) => F.build(tmpDir('session-board-agyledger-'), tmpDir('session-board-agyledger-proj-'), o);
const rowOf = (inv, kind, name, scope) => inv.rows.find((r) => r.kind === kind && r.name === name && (!scope || r.scope === scope));
const agy = (inv, kind, name, scope) => { const r = rowOf(inv, kind, name, scope); assert.ok(r, 'no row: ' + kind + ' ' + name + ' ' + (scope || '')); return r.providers.antigravity; };
const says = (st, re) => st.reasons.concat(st.notes).some((x) => re.test(x));
const all = (inv) => inv.rows.flatMap((r) => r.providers.antigravity.reasons.concat(r.providers.antigravity.notes).map((x) => [r, x]));
// Sentences the ledger writes about the other three. None of them is true of Antigravity as it stands, so none may
// be read in its column (each was, or would have been, what a helper called with no provider list put there).
const NOT_ITS_OWN = ['這家有自己的 plugin 機制', 'guard hook 代行攔截（payload 要有 agent 名稱', 'Copilot 有自己的 model 設定', 'Copilot 的設定檔有 env 欄位',
  '同步到專案 .gemini/skills', '同步到專案 .github/skills', 'Codex 第一次要在 /hooks 信任', '三家都沒有轉過去', '三家有沒有類似的', 'Gemini 的 command 沒有 model',
  'Codex 的 skill 沒有 model 欄位', '這家沒有 LSP client', 'Gemini extension theme', '寫進 config.toml', '.gemini/.env', 'Codex、Gemini 沒有這個事件',
  '由 shim 請目標 CLI headless 判斷', '用該家的預設權限', 'Codex、Gemini 只有內建欄位開關', '只有內建 theme 名稱', 'Copilot 自己讀', '要在 Antigravity 重新登入授權',
  '第一次用要重新登入授權', '併進這家的個人鏡像', 'Codex、Copilot 對話測過會去讀', 'defaultApprovalMode'];
const MACHINE = /降級|未驗|驗證通過|看板代行|\b(?:degraded|unverified|verified|converted|blocked|proxy)\b/i;

test('the ledger has a column for Antigravity: every asset has a cell, the cells add up, and the smoke check is not one of its things', () => {
  const { home, proj } = fixture({ trusted: true });
  const inv = A.inventory(home, proj);
  assert.deepStrictEqual(A.PROVIDERS, ['codex', 'copilot', 'gemini', 'antigravity']);
  assert.deepStrictEqual(Plain.PROVIDERS, A.PROVIDERS, 'the reader\'s ledger draws the same columns');
  assert.strictEqual(A.WORD.antigravity, 'Antigravity');
  for (const r of inv.rows) assert.ok(r.providers.antigravity && Array.isArray(r.providers.antigravity.reasons), r.kind + ' ' + r.name + ': a cell for Antigravity');
  const s = inv.summary.antigravity;
  assert.strictEqual(s.verified + s.converted + s.proxy + s.degraded + s.blocked, inv.total, 'the converter\'s statuses are every asset');
  const q = inv.plain.summary.antigravity;
  assert.strictEqual(q.ok + q.differs + q.lost + q.na, inv.total, 'the reader\'s four answers are every asset');
  for (const [r, x] of all(inv)) for (const wrong of NOT_ITS_OWN) assert.ok(!x.includes(wrong), r.kind + ' ' + r.name + ': a sentence about another provider in Antigravity\'s column: ' + x);
  // whatever is not carried says why
  for (const r of inv.rows) { const st = r.providers.antigravity; if (st.status === 'blocked' || st.status === 'degraded') assert.ok(st.reasons.length, r.kind + ' ' + r.name + ': ' + st.status + ' with no reason'); }
  // the model mapping the page edits has its column, from the converter's own table
  assert.deepStrictEqual(inv.modelMap.effective.antigravity, P.MODEL_MAP.antigravity);
  assert.strictEqual(inv.direction, undefined);
  assert.match(rowOf(inv, 'skill', 'plain').direction, /^來源：Claude → Codex／Copilot／Gemini／Antigravity；/);
});

test('skills, agents and commands: where each goes for Antigravity, and what its formats have no place for', () => {
  const { home, proj } = fixture({ trusted: true });
  const inv = A.inventory(home, proj);
  // skills: the folder Codex's copy goes into, which Antigravity reads itself (lib/antigravity.js)
  assert.strictEqual(agy(inv, 'skill', 'plain').status, 'converted');
  assert.ok(says(agy(inv, 'skill', 'plain'), /^同步到個人的 \.agents\/skills（跟 Codex 讀的是同一份，Antigravity 也讀這個位置）$/));
  assert.ok(says(agy(inv, 'skill', 'ps'), /^同步到專案 \.agents\/skills（跟 Codex 讀的是同一份/));
  // "only when called": Codex's switch is Codex's own file - the sync's own sentence for Antigravity
  for (const [name] of [['manual'], ['ps']]) {
    assert.strictEqual(agy(inv, 'skill', name).status, 'degraded');
    assert.ok(agy(inv, 'skill', name).reasons.includes('disable-model-invocation 在 Antigravity 沒有對應（看板沒有在它的 skill 格式裡找到這個開關），可能自動觸發'));
  }
  assert.strictEqual(rowOf(inv, 'skill', 'manual').providers.codex.status === 'blocked' ? 'blocked' : rowOf(inv, 'skill', 'manual').providers.codex.reasons.some((x) => /allow_implicit_invocation/.test(x)), true, 'Codex keeps its own sentence');
  // a hand-written skill of that name where the copy goes: not overwritten - for Antigravity as for Codex, one folder
  F.mk(path.join(proj, '.agents', 'skills', 'ps', 'SKILL.md'), 'hand-written');
  const inv2 = A.inventory(home, proj);
  assert.strictEqual(agy(inv2, 'skill', 'ps').status, 'blocked');
  assert.ok(agy(inv2, 'skill', 'ps').reasons.includes('目的地已有手寫的同名 skill，不覆寫'));
  assert.strictEqual(rowOf(inv2, 'skill', 'ps').providers.gemini.status !== 'blocked', true, 'Gemini\'s folder is another one');
  // agents: what the converter itself says (P.toAntigravityAgent), with the "agent X -> Antigravity:" label taken off
  const rev = agy(inv, 'agent', 'reviewer');
  assert.strictEqual(rev.status, 'degraded');
  const rep = { skipped: [], degraded: [], mappings: [] };
  const src = P.mdSources(home, 'agents', null).find((x) => x.name === 'reviewer');
  P.toAntigravityAgent(Object.assign({ outName: 'reviewer' }, src), fs.readFileSync(src.file, 'utf8'), rep, {});
  assert.ok(rep.degraded.length >= 5, 'the converter has things to say of it: ' + rep.degraded.length);
  for (const d of rep.degraded) assert.ok(rev.reasons.includes(d.replace(/^agent [^：]*? → Antigravity：/, '')), 'the converter\'s line is on the row: ' + d);
  assert.ok(rev.reasons.includes('model「opus」不帶過去（Antigravity 的 agent 檔沒有 model 欄位，用對話當時的型號）'));
  assert.ok(rev.reasons.some((x) => /^tools 裡帶範圍的 Bash\(git:\*\) 沒有帶過去/.test(x)) && rev.reasons.some((x) => /^tools 裡的 Task 在 Antigravity 的 agent 工具清單裡沒有對應/.test(x)));
  assert.ok(rev.reasons.some((x) => /^disallowedTools 的 WebFetch 沒有帶過去/.test(x)) && rev.reasons.includes('permissionMode「plan」不帶過去（用 Antigravity 自己的授權設定）'));
  assert.ok(!rev.reasons.some((x) => /對映成 Antigravity 的/.test(x)), 'no mapped model is claimed for a file that has no model field');
  assert.ok(says(rev, /直接寫成 Antigravity agent 檔自己的可用工具清單（不靠看板的守門 hook）/));
  assert.ok(says(rev, new RegExp('轉成看板在 Antigravity 的 plugin 資料夾裡的 agent 檔（' + path.join(P.agyPluginDir(home, proj, 'personal'), 'agents').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + '）')));
  assert.ok(says(agy(inv, 'agent', 'pa'), new RegExp(path.join(P.agyPluginDir(home, proj, 'project'), 'agents').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))), 'a project agent goes into the project\'s plugin folder');
  // (the other three keep theirs: the guard hook, the mapped model)
  assert.ok(rowOf(inv, 'agent', 'reviewer').providers.codex.reasons.some((x) => /tools 限制由看板 guard hook 代行攔截/.test(x)));
  assert.ok(rowOf(inv, 'agent', 'reviewer').providers.gemini.reasons.some((x) => /^model「opus」對映成 Gemini 的 /.test(x)));
  // an agent named as one of Antigravity's built-in ones is renamed, and the row says to what
  assert.ok(agy(inv, 'agent', 'browser').reasons.includes('「browser」是 Antigravity 內建 agent 的名字，改名叫「' + P.antigravityAgentName('browser') + '」'));
  assert.strictEqual(agy(inv, 'agent', 'quiet').status, 'converted');
  // commands: the skill in .agents/skills - no model field, no "only when called" switch
  const ship = agy(inv, 'command', 'ship');
  assert.strictEqual(ship.status, 'degraded');
  assert.ok(ship.reasons.some((x) => /^model「sonnet」不帶過去：指令轉成 \.agents\/skills 裡的 skill/.test(x)) && !ship.reasons.some((x) => /對映成 Antigravity 的/.test(x)));
  assert.ok(ship.reasons.some((x) => /^disable-model-invocation 在 Antigravity 沒有對應/.test(x)) && ship.reasons.some((x) => /^context「fork」看板沒有轉成那家的寫法/.test(x)));
  assert.ok(says(ship, /^轉成 \.agents\/skills 裡的一份 skill（跟 Codex 讀的是同一份，Antigravity 也讀這個位置），不是它自己的指令格式$/));
  assert.strictEqual(agy(inv, 'command', 'hello').status, 'converted');
});

test('hooks: the four events Antigravity runs itself, the three the board fires for it, the ones it has no place for', () => {
  const { home, proj } = fixture({ trusted: true });
  const inv = A.inventory(home, proj);
  const hook = (name, scope) => agy(inv, 'hook', name, scope);
  // by the converter's own table: which of these events Antigravity has, which the board fires in its place
  for (const ev of ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop']) assert.ok(P.HOOK_EVENTS[ev].antigravity, ev + ' is one of Antigravity\'s');
  for (const ev of ['UserPromptSubmit', 'Notification', 'PostToolUseFailure']) assert.ok(P.boardFires(ev, 'antigravity'), ev + ' is fired by the board');
  for (const ev of ['SessionEnd', 'SubagentStop']) assert.ok(!P.HOOK_EVENTS[ev].antigravity && !P.boardFires(ev, 'antigravity'));
  const file = path.join(P.agyPluginDir(home, proj, 'personal'), 'hooks.json');
  assert.strictEqual(hook('個人 SessionStart').status, 'converted');
  assert.ok(says(hook('個人 SessionStart'), /只在對話第一則訊息、第一次呼叫模型前跑一次/) && hook('個人 SessionStart').notes.some((x) => x.includes(file) && /由 Antigravity 自己執行$/.test(x)));
  assert.strictEqual(hook('個人 UserPromptSubmit').status, 'proxy');
  assert.ok(says(hook('個人 UserPromptSubmit'), /^Antigravity 沒有「送出訊息時」的事件（它的 PreInvocation 是每次呼叫模型前都跑.*你自己在終端機開的 agy 不會跑這條$/));
  assert.ok(!says(hook('個人 UserPromptSubmit'), /hooks\.json/), 'a hook the board fires is in no file of Antigravity\'s');
  assert.strictEqual(hook('個人 Notification').status, 'proxy');
  assert.ok(says(hook('個人 Notification'), /^Antigravity 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發/));
  assert.strictEqual(hook('個人 PostToolUseFailure').status, 'proxy');
  assert.ok(says(hook('個人 PostToolUseFailure'), /^Antigravity 沒有這個事件：看板從事件流看到工具失敗時在看板端代行觸發/));
  // PostToolUse: what its one field can and cannot do; the status line a hook shows is not carried
  const post = hook('個人 PostToolUse（Edit）');
  assert.strictEqual(post.status, 'degraded');
  assert.ok(says(post, /^hook 加的補充說明會接在工具結果後面交給 Antigravity.*不會停$/) && says(post, /^statusMessage（執行中顯示的字）看板轉過去時沒有帶，不顯示（Antigravity 的 hook 有沒有這個欄位，看板沒有查）$/));
  // a hook an AI judges: a one-off run of Antigravity's with every tool refused, listed among its conversations
  const judge = hook('個人 PreToolUse（Bash）');
  assert.strictEqual(judge.status, 'degraded');
  assert.ok(says(judge, /^agent 型 hook 由看板另外開一次 Antigravity 的一次性執行來判斷（不使用工具）.*每次都會在 Antigravity 自己的對話清單裡多一筆/));
  assert.ok(says(judge, /^agent 型 hook 在 Antigravity 上不能自己讀檔查證/) && says(judge, /^model「haiku」對映成 Antigravity 的 /));
  assert.ok(says(judge, /這樣疊起來的情形看板沒有用真的 Antigravity 整段跑過/), 'what was not tried is said as not tried');
  // a script that reads the transcript: the board's copy in a board conversation, Antigravity's own format outside it
  const stops = inv.rows.filter((r) => r.kind === 'hook' && r.name === '個人 Stop').map((r) => r.providers.antigravity);
  assert.strictEqual(stops.length, 2);
  assert.ok(stops.some((st) => says(st, /^prompt 型 hook 由看板另外開一次 Antigravity 的一次性執行來判斷/)));
  assert.ok(stops.some((st) => says(st, /^腳本讀 transcript：看板開的 Antigravity 對話.*你自己在終端機開的 agy，看板沒有它那種對話紀錄的翻譯器/)));
  // no such event: said as its own limit, with its own list of events
  for (const ev of ['SessionEnd', 'SubagentStop']) {
    assert.strictEqual(hook('個人 ' + ev).status, 'blocked');
    assert.deepStrictEqual(hook('個人 ' + ev).reasons, ['Antigravity 沒有 ' + ev + ' 對應事件（物理限制：它的 hook 事件只有 SessionStart、PreToolUse、PostToolUse、PreInvocation、PostInvocation、Stop）']);
  }
  assert.deepStrictEqual(hook('個人 PostCompact').reasons, ['事件 PostCompact 不在看板的對映表裡，沒有轉給 Antigravity']);
  assert.ok(rowOf(inv, 'hook', '個人 PostCompact').providers.codex.reasons[0].includes('三家都沒有轉過去'), 'the other three keep their sentence');
  // the project's, in a folder Claude trusts: into the project's plugin folder
  assert.strictEqual(hook('專案 Stop', '專案').status, 'converted');
  assert.ok(hook('專案 Stop', '專案').notes.some((x) => x.includes(path.join(P.agyPluginDir(home, proj, 'project'), 'hooks.json'))));
  // with the switch for hooks an AI judges off: not carried, for Antigravity as for the others
  const off = A.inventory(home, proj, { promptHooks: false });
  assert.ok(agy(off, 'hook', '個人 PreToolUse（Bash）').reasons.some((x) => /目前是關的，這條不轉/.test(x)) && !says(agy(off, 'hook', '個人 PreToolUse（Bash）'), /一次性執行來判斷/));
});

test('MCP: handed over as a conversation opens, written into no file - and what the converter leaves out is left out here', () => {
  const { home, proj } = fixture({ trusted: true });
  delete process.env.AGY_LEDGER_TEST_UNSET_VAR;
  const inv = A.inventory(home, proj);
  const HANDED = '看板開對話時直接把這個 MCP 交給 Antigravity，不寫進它的設定檔（它的 plugin 設定檔不會代入環境變數，金鑰得原文寫進去）；只有從看板開的 Antigravity 對話有，你自己在終端機開的 agy 沒有';
  // the ledger's cell and the set the board really hands a conversation agree, name by name
  const handed = Object.keys(P.antigravityMcp(home, proj)).sort();
  const cells = inv.rows.filter((r) => r.kind === 'mcp' && !r.boardProvided);
  const inLedger = [...new Set(cells.filter((r) => r.providers.antigravity.reasons.includes(HANDED)).map((r) => r.name))].sort();
  // (the LSP bridges are servers of the board's own in that set, with rows of their own kind: taken out by name)
  const bridges = handed.filter((n) => !cells.some((r) => r.name === n));
  assert.deepStrictEqual(inLedger, handed.filter((n) => !bridges.includes(n)), 'handed: ' + handed.join(' ') + ' / ledger: ' + inLedger.join(' '));
  assert.ok(inLedger.includes('pw') && inLedger.includes('proj1') && inLedger.includes('local1') && inLedger.includes('projkit-mcp') && inLedger.includes('kit-mcp'), inLedger.join(' '));
  // the MCP server of a channel the board runs is handed to nobody (the board runs the one copy): the row says so for
  // all four, where it used to read as carried - and a sync for Codex writes the plugin's other server, not this one
  assert.ok(!handed.includes('chat-mcp'));
  for (const p of A.PROVIDERS) {
    const st = rowOf(inv, 'mcp', 'chat-mcp').providers[p];
    assert.strictEqual(st.status, 'blocked', p);
    assert.deepStrictEqual(st.reasons, ['這個 MCP 是 channel「kit:chat」的 server：看板自己跑一份來收推播，' + (p === 'antigravity' ? '沒有再交給 Antigravity' : '沒有再登記給 ' + A.WORD[p])
      + '（兩邊都跑會搶 port、重複動作），它的工具在 ' + A.WORD[p] + ' 的對話裡用不到；推播怎麼進來看 channel 那一列']);
  }
  const cx = fixture({ trusted: true });
  P.syncAll(cx.home, cx.proj, { provider: 'codex', skills: () => ({}) });
  const toml = fs.readFileSync(path.join(cx.home, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.includes('kit-mcp') && !toml.includes('chat-mcp'), 'Codex is registered the plugin\'s other server and not the channel\'s');
  // with channels not switched on in Claude the board runs none, and the server is handed over like any other
  const st0 = JSON.parse(fs.readFileSync(path.join(cx.home, '.claude', 'settings.json'), 'utf8')); delete st0.channelsEnabled;
  fs.writeFileSync(path.join(cx.home, '.claude', 'settings.json'), JSON.stringify(st0));
  assert.ok(Object.keys(P.antigravityMcp(cx.home, cx.proj)).includes('chat-mcp'));
  assert.ok(agy(A.inventory(cx.home, cx.proj), 'mcp', 'chat-mcp').reasons.includes(HANDED));
  assert.strictEqual(agy(inv, 'mcp', 'proj1').status, 'proxy');
  // the handing-over format has no cwd and no timeout
  const pw = agy(inv, 'mcp', 'pw');
  assert.strictEqual(pw.status, 'degraded');
  assert.ok(says(pw, /^cwd 不帶過去（看板是在開對話時把 MCP 交給 Antigravity，那個交接格式沒有 cwd 欄位）/) && says(pw, /^timeout 不帶過去（交接格式沒有這個欄位）$/));
  // the old SSE kind goes through the board's bridge
  assert.ok(says(agy(inv, 'mcp', 'old'), /^Antigravity 不接舊式的 SSE 連線/));
  // a variable nobody set: the converter leaves the server out, in its own words
  assert.strictEqual(agy(inv, 'mcp', 'keyed').status, 'blocked');
  assert.deepStrictEqual(agy(inv, 'mcp', 'keyed').reasons, ['環境變數 AGY_LEDGER_TEST_UNSET_VAR 沒有設（也沒有寫預設值），這個 server 不交給 Antigravity；Claude 遇到這種設定也讀不了']);
  assert.ok(!handed.includes('keyed'));
  // a key written out in the settings is not a reason to hold the server back (nothing is written to a file), and is on no row
  assert.strictEqual(agy(inv, 'mcp', 'literal').status, 'proxy');
  assert.ok(!JSON.stringify(inv).includes('FAKESECRET-not-a-real-key'), 'no value of an env is in the ledger');
  // a sign-in: what is known (the server is handed over, no credential crosses) and what was not tried (how one signs in over there)
  const login = agy(inv, 'mcp', 'login');
  assert.strictEqual(login.status, 'blocked');
  assert.ok(handed.includes('login') && login.reasons.includes(HANDED));
  assert.ok(says(login, /^OAuth 登入是物理限制：看板不讀也不轉交 Claude 的憑證。.*看板沒有用真的 Antigravity 測過$/));
  assert.ok(rowOf(inv, 'mcp', 'login').providers.codex.reasons.some((x) => /要在 Codex 重新登入授權/.test(x)), 'the others keep theirs');
  // a name both layers have is the project's in this folder - said on both rows, lost on neither
  assert.ok(says(agy(inv, 'mcp', 'shared', '專案'), /^個人層有同名的 MCP：這個資料夾的 Antigravity 對話用專案這一份/) && says(agy(inv, 'mcp', 'shared', '個人'), /^這個資料夾有同名的專案 MCP/));
  assert.deepStrictEqual(P.antigravityMcp(home, proj).shared.args, ['project.js'], 'and it is the project\'s the board hands over');
  // one rejected in Claude is not brought back to life
  assert.strictEqual(agy(inv, 'mcp', 'nope').status, 'blocked');
  assert.deepStrictEqual(agy(inv, 'mcp', 'nope').reasons, ['在 Claude 的 disabledMcpjsonServers 裡（你拒絕過），不轉過去復活']);
  assert.ok(!handed.includes('nope'));
  // the board's own messaging tool stays the board's, in this column too
  assert.strictEqual(agy(inv, 'mcp', '合作傳訊工具（看板提供）').status, 'proxy');
});

test('settings, CLAUDE.md, memory and a plugin\'s parts: what the board does for Antigravity with each', () => {
  const { home, proj } = fixture({ trusted: true });
  const inv = A.inventory(home, proj);
  // the model: mapped, and switched to on each conversation the board opens (nothing written) - never Copilot's sentence
  const model = agy(inv, 'settings', 'model', '個人');
  assert.deepStrictEqual(model.reasons, ['model「opus」對映成 Antigravity 的 ' + P.MODEL_MAP.antigravity.opus + '（能力與費用不等價，可在設定改對映）',
    '看板開對話時替這個對話切到對映的型號（不寫進 Antigravity 的設定檔；你自己在終端機開的 agy 用它自己的預設）']);
  assert.strictEqual(P.antigravityModel(home, '', {}), P.MODEL_MAP.antigravity.opus, 'and that is the model the board switches a conversation to');
  // a mapping of the user's own reaches the row
  assert.ok(agy(A.inventory(home, proj, { modelMap: { antigravity: { opus: 'made-up-model-9' } } }), 'settings', 'model', '個人').reasons[0].includes('對映成 Antigravity 的 made-up-model-9'));
  // env: on the process of a board conversation, in no file of Antigravity's
  const env = agy(inv, 'settings', 'env', '個人');
  assert.ok(env.reasons.includes('env（BOARD_VAR）看板開對話時注入程序環境，值不進清冊') && env.reasons.includes('看板沒有寫進 Antigravity 的設定檔：看板開的對話有帶，你在終端機自己開的 agy 不會有這幾個變數'));
  assert.strictEqual(P.envFor(home, '', 'antigravity').BOARD_VAR, '1', 'and it is among what the board puts on the process');
  // permissions: the guard, run by Antigravity itself, which can ask
  const perm = agy(inv, 'settings', 'permissions', '個人');
  assert.ok(perm.reasons.some((x) => /^permissions deny（Bash\(rm:\*\)） ask（Bash\(git push:\*\)） 由看板的守門 hook 代行，交給 Antigravity 自己執行：deny 的擋下、ask 的會先問你/.test(x)), perm.reasons.join(' | '));
  assert.ok(perm.reasons.some((x) => /^defaultMode「acceptEdits」不轉：授權沿用 Antigravity 自己的設定/.test(x)));
  assert.deepStrictEqual(agy(inv, 'settings', 'statusLine').reasons, ['statusLine：Antigravity 有自己的 statusLine 設定（自訂指令），它傳給腳本的資料跟 Claude 的不同，看板沒有帶過去']);
  assert.deepStrictEqual(agy(inv, 'statusline-script', 'statusline.js').reasons, ['statusLine 腳本本身：Antigravity 有自己的 statusLine 設定（自訂指令），它傳給腳本的資料跟 Claude 的不同，看板沒有帶過去']);
  assert.deepStrictEqual(agy(inv, 'keybindings', 'keybindings.json').reasons, ['Antigravity 的快捷鍵怎麼設定，看板沒有查，也沒有做轉換，沒有帶過去；看板自己的快捷鍵不受它影響']);
  // CLAUDE.md: where its mirror is for Antigravity, and the 24,000 bytes of a rule file it reads
  const mine = agy(inv, 'claude-md', 'CLAUDE.md', '個人');
  assert.ok(says(mine, /^鏡像到個人的 \.gemini\/GEMINI\.md（Gemini 讀的同一個檔，Antigravity 也讀它）$/));
  assert.strictEqual(mine.status, 'degraded');
  assert.ok(mine.reasons.some((x) => new RegExp('^這份 CLAUDE\\.md 有 ' + fs.statSync(path.join(home, '.claude', 'CLAUDE.md')).size + ' bytes，超過 Antigravity 每個規則檔 ' + P.AGY_RULE_BYTES + ' bytes 的上限（鏡像還沒寫出來').test(x)), mine.reasons.join(' | '));
  assert.strictEqual(P.AGY_RULE_BYTES, 24000);
  assert.ok(says(agy(inv, 'claude-md', 'CLAUDE.md', '專案'), /^鏡像到 AGENTS\.md（Codex、Copilot 讀的同一個檔，Antigravity 也讀它）$/));
  assert.strictEqual(agy(inv, 'claude-md', 'CLAUDE.md', '專案').status, 'converted');
  // the mirror that is on disk is what is measured once there is one; and the board's own GEMINI.md beside it is read too
  F.mk(path.join(proj, 'AGENTS.md'), '<!-- ' + P.MARK + ' -->\n' + 'x'.repeat(25000));
  F.mk(path.join(proj, 'GEMINI.md'), '<!-- ' + P.MARK + ' -->\nsame\n');
  const big = agy(A.inventory(home, proj), 'claude-md', 'CLAUDE.md', '專案');
  assert.ok(big.reasons.some((x) => x.startsWith(path.join(proj, 'AGENTS.md') + ' 有 ' + fs.statSync(path.join(proj, 'AGENTS.md')).size + ' bytes，超過 Antigravity 每個規則檔 24000 bytes 的上限')), big.reasons.join(' | '));
  assert.ok(big.reasons.some((x) => x.startsWith(path.join(proj, 'GEMINI.md') + ' 是看板替 Gemini 鏡像的同一份內容，Antigravity 會連同 AGENTS.md 兩份都讀')), big.reasons.join(' | '));
  fs.rmSync(path.join(proj, 'AGENTS.md')); fs.rmSync(path.join(proj, 'GEMINI.md'));
  // memory: the same folder and index as Codex and Copilot get - what is not known is whether Antigravity opens a note by itself
  assert.ok(says(agy(inv, 'memory', 'MEMORY.md'), /^索引寫進專案的 AGENTS\.md 鏡像/));
  for (const n of ['one.md', 'two.md']) {
    assert.strictEqual(agy(inv, 'memory', n).status, 'degraded');
    assert.ok(says(agy(inv, 'memory', n), /Antigravity 會不會像 Claude 那樣做到相關的事就自己去打開這一份，看板沒有用真的 Antigravity 測過$/));
    assert.ok(rowOf(inv, 'memory', n).providers.codex.notes.some((x) => /用真的 Codex、Copilot 對話測過會去讀/.test(x)), 'what was tried stays said of the two it was tried with');
  }
  assert.ok(says(agy(inv, 'memory', 'style.md'), /^併進個人的 \.gemini\/GEMINI\.md 一段/) && says(agy(inv, 'memory', 'here.md'), /^併進專案的 AGENTS\.md 鏡像一段（Antigravity 把它當規則檔讀/));
  assert.ok(says(agy(inv, 'memory', 'Codex memories（~/.codex/memories）'), /^併進個人的 \.gemini\/GEMINI\.md（標明來源 Codex）.*Antigravity 同步不會去收$/));
  assert.ok(says(agy(inv, 'memory', 'Gemini Added Memories'), /^Antigravity 讀的就是同一個 \.gemini\/GEMINI\.md.*不是看板另外帶過去的$/));
  assert.strictEqual(agy(inv, 'memory', 'Copilot Memory（雲端）').status, 'blocked');
  // a plugin: taken apart, and the board's own plugin folder over there said for what it is
  assert.ok(says(agy(inv, 'plugin', 'kit'), /^plugin 是拆開來帶的：.*（Antigravity 有自己的 plugin 資料夾，看板只放一個自己的來裝轉過去的 agents 與 hooks，沒有把這個 plugin 整包裝成它的 plugin）$/));
  // its parts: bridged, run by the board, on the PATH - as the sync does for Antigravity; its theme is not converted
  assert.strictEqual(agy(inv, 'lsp', 'kit:ts').status, 'proxy');
  assert.ok(says(agy(inv, 'lsp', 'kit:ts'), /^看板用 MCP 橋接代行（Antigravity 自己有沒有 LSP client，看板沒有查）/));
  assert.ok(says(agy(inv, 'monitor', 'kit:watch'), /^monitor 看板沒有轉成 Antigravity 原生的功能（它有沒有類似的，看板沒有查）/));
  assert.ok(says(agy(inv, 'channel', 'kit:chat'), /^channel 看板沒有轉成 Antigravity 原生的功能/));
  assert.deepStrictEqual(agy(inv, 'theme', 'kit:pager').reasons, ['Antigravity 有自己的 theme 格式，看板沒有把 Claude 的顏色欄位對過去，不帶過去']);
  assert.ok(agy(inv, 'bin', process.platform === 'win32' ? 'kit:kit-tool.cmd' : 'kit:kit-tool').reasons.some((x) => /^看板開對話時把 plugin 快照的 bin\/ 加進整個 provider 程序的 PATH/.test(x)));
});

test('a folder Claude was not told to trust: what the project brings that runs is not handed to Antigravity - by the sync\'s own rule, in its own words - and trusting it is what changes that', () => {
  const { home, proj } = fixture({ trusted: false });
  assert.strictEqual(P.claudeTrustsFolder(home, proj), false);
  const inv = A.inventory(home, proj);
  const held = (st) => st.status === 'blocked' && st.reasons.some((x) => x.includes(P.AGY_UNTRUSTED));
  // the project's own hooks (the ones Antigravity would run and the ones the board would fire), its MCP servers - the
  // project's file, this folder's own in ~/.claude.json, a project plugin's - its settings env and model
  const HELD = [['hook', '專案 Stop', '專案'], ['hook', '專案 UserPromptSubmit', '專案'], ['hook', '專案本機 PreToolUse（Bash）', '專案'], ['hook', 'projkit Stop', '專案'],
    ['mcp', 'proj1', '專案'], ['mcp', 'shared', '專案'], ['mcp', 'local1', '本機專案'], ['mcp', 'projkit-mcp', '專案 plugin'],
    ['settings', 'env', '專案'], ['settings', 'env', '專案本機'], ['settings', 'model', '專案'],
    ['lsp', 'projkit:py', '專案'], ['monitor', 'projkit:pwatch', '專案'], ['bin', process.platform === 'win32' ? 'projkit:ptool.cmd' : 'projkit:ptool', '專案']];
  for (const [kind, name, scope] of HELD) assert.ok(held(agy(inv, kind, name, scope)), kind + ' ' + name + ' (' + scope + '): ' + JSON.stringify(agy(inv, kind, name, scope)));
  // and the board really hands none of it over: asked of the board's own functions
  const handed = Object.keys(P.antigravityMcp(home, proj));
  for (const n of ['proj1', 'local1', 'projkit-mcp']) assert.ok(!handed.includes(n), n + ' is not handed over');
  assert.deepStrictEqual(P.antigravityMcp(home, proj).shared.args, ['personal.js'], 'the personal one of a shared name still is');
  assert.strictEqual(P.actingCwd(home, proj, 'antigravity'), '');
  assert.ok(!('PROJ_VAR' in P.envFor(home, P.actingCwd(home, proj, 'antigravity'), 'antigravity')) && P.envFor(home, P.actingCwd(home, proj, 'antigravity'), 'antigravity').BOARD_VAR === '1');
  const rep = P.syncAll(home, proj, { provider: 'antigravity', skills: () => ({}) });
  assert.ok(rep.skipped.some((x) => x.startsWith('hooks 專案 → Antigravity：' + P.AGY_UNTRUSTED)) && rep.skipped.some((x) => /^MCP 專案（.*）→ Antigravity：/.test(x) && x.includes(P.AGY_UNTRUSTED)), 'the sync says the same: ' + rep.skipped.join(' | '));
  // the held rows say that and nothing that is no longer true of them (no "written into hooks.json", no "handed over")
  assert.ok(!says(agy(inv, 'hook', '專案 Stop', '專案'), /由 Antigravity 自己執行$/) && !says(agy(inv, 'mcp', 'proj1'), /^看板開對話時直接把這個 MCP 交給 Antigravity/));
  assert.ok(!says(agy(inv, 'settings', 'env', '專案'), /看板開對話時注入程序環境/) && !says(agy(inv, 'settings', 'model', '專案'), /對映成 Antigravity 的/));
  // an event Antigravity has no place for is its own limit, trusted or not - trusting the folder would not bring it
  assert.deepStrictEqual(agy(inv, 'hook', '專案 SessionEnd', '專案').reasons, ['Antigravity 沒有 SessionEnd 對應事件（物理限制：它的 hook 事件只有 SessionStart、PreToolUse、PostToolUse、PreInvocation、PostInvocation、Stop）']);
  // what stays: everything personal, the text the project brings, and the guard of the project's deny rules
  for (const [kind, name, scope] of [['hook', '個人 SessionStart', '個人'], ['mcp', 'pw', '個人'], ['mcp', 'kit-mcp', 'plugin'], ['settings', 'env', '個人'], ['settings', 'model', '個人'],
    ['skill', 'ps', '專案'], ['agent', 'pa', '專案'], ['command', 'pc', '專案'], ['claude-md', 'CLAUDE.md', '專案'], ['lsp', 'kit:ts', '個人'], ['monitor', 'kit:watch', '個人']])
    assert.ok(!held(agy(inv, kind, name, scope)) && !says(agy(inv, kind, name, scope), /還沒按過「信任這個資料夾」/), kind + ' ' + name + ' is not held');
  const guard = agy(inv, 'settings', 'permissions', '專案');
  assert.strictEqual(guard.status, 'proxy');
  assert.ok(guard.reasons[0].endsWith('。這個資料夾在 Claude 還沒按過信任，專案的 hooks 沒有交給 Antigravity，但這份守門照樣交給它'), guard.reasons[0]);
  // the plugin the project brings says which of its things are held, and its settings.local.json file row too
  assert.ok(agy(inv, 'plugin', 'projkit').reasons.some((x) => /^這個 plugin 帶來要執行的東西（hooks、bin\/、monitors、channels，以及它的 MCP 與 LSP 橋接）沒有交給 Antigravity：/.test(x)));
  assert.ok(!agy(inv, 'plugin', 'kit').reasons.some((x) => x.includes(P.AGY_UNTRUSTED)), 'a personal plugin is not this folder\'s');
  assert.ok(agy(inv, 'settings', 'settings.local.json（檔案本身）').reasons.some((x) => x.includes(P.AGY_UNTRUSTED)));
  // the other three are asked nothing of the kind: each keeps its own trust
  for (const p of ['codex', 'copilot', 'gemini']) for (const r of inv.rows) assert.ok(!r.providers[p].reasons.concat(r.providers[p].notes).some((x) => x.includes('還沒按過「信任這個資料夾」')), p + ': ' + r.name);
  // the reader's ledger: one thing to do, with all of them behind it, saying what to do about it
  const g = inv.plain.groups.antigravity.find((x) => x.id === 'agy-untrusted');
  assert.ok(g && g.todo && g.level === 'lost', JSON.stringify(g && [g.todo, g.level]));
  assert.ok(g.count >= HELD.length, g.count + ' behind it');
  assert.match(g.action, /^在 Claude 開一次這個資料夾，它問要不要信任時按信任/);
  // ── Claude is told: nothing is held any more, and the same rows say how they are carried ──
  F.trust(home, proj);
  const now = A.inventory(home, proj);
  for (const [kind, name, scope] of HELD) assert.ok(!held(agy(now, kind, name, scope)), 'trusted: ' + kind + ' ' + name);
  assert.ok(!now.plain.groups.antigravity.some((x) => x.id === 'agy-untrusted'));
  assert.strictEqual(agy(now, 'mcp', 'proj1').status, 'proxy');
  assert.strictEqual(agy(now, 'hook', '專案 Stop', '專案').status, 'converted');
  assert.ok(Object.keys(P.antigravityMcp(home, proj)).includes('proj1'));
  assert.ok(now.plain.summary.antigravity.lost < inv.plain.summary.antigravity.lost, 'fewer things are lost once the folder is trusted');
});

test('what was written by hand for another provider: Antigravity is not one the board converts it for, and what it wrote for Antigravity is not a source', () => {
  const { home, proj } = fixture({ trusted: true });
  F.mk(path.join(home, '.codex', 'skills', 'codexonly', 'SKILL.md'), '---\nname: codexonly\n---\nx\n');
  F.mk(path.join(home, '.gemini', 'commands', 'gemcmd.toml'), 'description = "g"\nprompt = "x"\n');
  F.mk(path.join(home, '.codex', 'agents', 'codexagent.toml'), 'name = "codexagent"\ndescription = "a"\ndeveloper_instructions = "x"\n');
  // (hand-written in Antigravity's own places: its skills folder, an agent in a plugin folder of the user's)
  F.mk(path.join(home, '.gemini', 'config', 'skills', 'agyhand', 'SKILL.md'), '---\nname: agyhand\n---\nx\n');
  F.mk(path.join(home, '.gemini', 'config', 'plugins', 'mine', 'agents', 'agyagent.md'), '---\nname: agyagent\n---\nx\n');
  const inv = A.inventory(home, proj);
  assert.ok(!inv.rows.some((r) => r.origin === 'antigravity'), 'no row has Antigravity as where it was written');
  assert.ok(!inv.rows.some((r) => r.name === 'agyhand' || r.name === 'agyagent'), 'the board does not look in Antigravity\'s own folders for sources');
  // a Codex skill in .agents/skills is one Antigravity reads by itself; one in .codex/skills it does not
  assert.strictEqual(rowOf(inv, 'skill', 'codexhand').origin, 'codex');
  assert.strictEqual(agy(inv, 'skill', 'codexhand').status, 'converted');
  assert.deepStrictEqual(agy(inv, 'skill', 'codexhand').notes, ['Antigravity 自己會讀 .agents/skills，這份 skill 它本來就讀得到，不是看板帶過去的']);
  assert.strictEqual(agy(inv, 'skill', 'codexonly').status, 'blocked');
  assert.ok(says(agy(inv, 'skill', 'codexonly'), /^看板替 Antigravity 同步時不轉另外三家手寫的 skill（只轉給 Claude、Codex、Copilot、Gemini），這份放在 \.codex\/skills/));
  // another provider's: only through the copy a sync for Codex makes - said as worked out, not as tried
  assert.strictEqual(agy(inv, 'skill', 'cophand').status, 'degraded');
  assert.ok(says(agy(inv, 'skill', 'cophand'), /跑過 Codex 的同步它才讀得到那一份（照兩邊各自的做法推的，沒有用真的 Antigravity 測過）$/));
  // and the sync for Antigravity really writes none of it: nothing of cophand in the folder Antigravity reads
  P.syncAll(home, proj, { provider: 'antigravity', skills: () => ({}) });
  assert.ok(!fs.existsSync(path.join(home, '.agents', 'skills', 'cophand')), 'a sync for Antigravity does not convert Copilot\'s hand-written skill');
  for (const r of inv.rows.filter((x) => (x.kind === 'agent' || x.kind === 'command') && x.origin && x.origin !== 'claude')) {
    assert.strictEqual(r.providers.antigravity.status, 'blocked', r.kind + ' ' + r.name);
    assert.ok(r.providers.antigravity.reasons.some((x) => /^看板替 Antigravity 同步時不轉另外三家手寫的 (?:agent|command)（只轉給 Claude、Codex、Copilot、Gemini），沒有帶過去$/.test(x)));
  }
  assert.ok(inv.rows.some((x) => x.kind === 'command' && x.name === 'gemcmd'), 'the made-up Gemini command is listed');
  // and the reader's two headings say whose hand it was: the catalogue's 別家 is replaced by the provider picked, which
  // made these two read 「Antigravity 手寫的 skill」 - the opposite of what they are about (review 2026-12-28)
  const none = inv.plain.groups.antigravity.find((g) => g.id === 'agy-native-none'), via = inv.plain.groups.antigravity.find((g) => g.id === 'agy-native-via-codex');
  assert.ok(none && via, 'both causes are among the reader\'s');
  assert.match(none.title, /^Codex、Copilot、Gemini 手寫的 skill／agent／指令：看板沒有替 Antigravity 轉$/);
  assert.match(via.title, /^Copilot、Gemini 手寫的 skill：看板不替 Antigravity 轉/);
  for (const g of [none, via]) assert.doesNotMatch(g.title + g.effect + g.action, /Antigravity 手寫|寫在 Antigravity|不轉 Antigravity/, g.id + ': Antigravity is not whose hand it was');
  // (the class of it: a cause that is only ever Antigravity's names every provider itself - none of the words that
  // are swapped for the provider picked, which there is always Antigravity)
  for (const c of Plain.CATALOGUE.filter((x) => /^agy-/.test(x.id))) assert.doesNotMatch([c.title, c.effect, c.action, c.by].filter((x) => typeof x === 'string').join(' '), /那家|別家|這一家|這家/, c.id + ': says 別家 where a name is meant');
});

test('no smoke check for Antigravity: nothing of its column is called verified, asking to run one starts nothing and says why', async () => {
  const { home, proj } = fixture({ trusted: true });
  assert.deepStrictEqual(A.VERIFY_PROVIDERS, ['codex', 'copilot', 'gemini']);
  // a passed result recorded under its name (as a stray manifest could hold) lifts nothing; the same under Codex's does
  const passed = { at: new Date().toISOString(), cliVersion: '1.0', checks: { skill: { status: 'pass' }, agent: { status: 'pass' }, denyHook: { status: 'pass' }, mcp: { status: 'pass' } } };
  const inv = A.inventory(home, proj, { verify: { antigravity: passed, codex: passed } });
  assert.ok(inv.rows.every((r) => r.providers.antigravity.status !== 'verified' && !r.providers.antigravity.verifiedAt), 'Antigravity: nothing verified');
  assert.strictEqual(inv.summary.antigravity.verified, 0); assert.strictEqual(inv.plain.summary.antigravity.tested, 0);
  assert.ok(inv.summary.codex.verified > 0, 'the control: Codex\'s rows are lifted by the same result');
  // the page is told there is no check and why, in words a reader can be shown
  assert.deepStrictEqual(inv.verifyProviders, ['codex', 'copilot', 'gemini']);
  assert.deepStrictEqual(inv.noVerify, { antigravity: A.NO_VERIFY.antigravity });
  assert.match(A.NO_VERIFY.antigravity, /^Antigravity 這一欄沒有實測按鈕：看板還沒有替它做.*沒有用真的 Antigravity 測過，那一項自己會寫。$/);
  assert.ok(!MACHINE.test(A.NO_VERIFY.antigravity));
  // asked all the same: refused before anything is seeded or asked
  let asked = 0;
  const before = JSON.stringify(A.verifySeeds(home));
  await assert.rejects(A.runVerify({ homeDir: home, cwd: proj, provider: 'antigravity', ask: async () => { asked++; return ''; } }), (e) => e.message === A.NO_VERIFY.antigravity);
  assert.strictEqual(asked, 0, 'no conversation was asked');
  assert.strictEqual(JSON.stringify(A.verifySeeds(home)), before, 'nothing was seeded');
  assert.throws(() => A.recordVerify(home, 'antigravity', passed), /Antigravity 沒有實測這個檢查/);
  await assert.rejects(A.runVerify({ homeDir: home, cwd: proj, provider: 'newcomer', ask: async () => '' }), /provider 不對/);
});

test('the reader\'s ledger for Antigravity: every cause in its own words, none borrowed from the other three, each saying what to do', () => {
  for (const trusted of [true, false]) {
    const { home, proj } = fixture({ trusted });
    const inv = A.inventory(home, proj);
    const gs = inv.plain.groups.antigravity;
    assert.ok(gs.length > 20, 'the made-up assets fall under many causes: ' + gs.length);
    for (const g of gs) {
      for (const x of [g.title, g.effect, g.action]) {
        assert.ok(x && x.trim().length > 3, g.id + ': says something');
        assert.ok(!/那家|別家|這一家|這家/.test(x), g.id + ': the provider is named: ' + x);
        assert.ok(!MACHINE.test(x), g.id + ': a converter\'s word in a cause: ' + x);
        // a heading about Antigravity gives no example from another provider's limits as if it were its own
        assert.ok(!/Gemini 沒有「子代理|Codex 與 Copilot 還能直接安裝|Codex 的 hook 其實有同樣的欄位|Copilot 的 skill 與指令有同名欄位|Copilot 的 skill 欄位表|Codex、Gemini 的 agent 沒有預載|三家各有自己的設定|思考深度在 Codex|三家都沒有轉過去|Codex CLI、Gemini CLI 的程式碼|Codex、Gemini 都是這樣|逾時在 Codex 分成|在終端機開的 Antigravity 不會擋/.test(x), g.id + ': ' + x);
      }
    }
    // every reason of the column has a heading written for the reader: none falls back to the converter's own sentence
    // as its heading (the one fallback is the board-does-it part, which has a heading of its own)
    assert.deepStrictEqual(gs.filter((g) => g.id.startsWith('other:')).map((g) => g.id), ['other:proxy:'], 'uncatalogued: ' + gs.filter((g) => g.id.startsWith('other:')).map((g) => g.id).join(' / '));
    const board = gs.find((g) => g.id === 'other:proxy:');
    assert.strictEqual(board.title, 'Antigravity 本身沒有、或看板開對話時才交給它的，由看板替你做');
    // (the other three keep the wording they had)
    assert.strictEqual(inv.plain.groups.codex.find((g) => g.id === 'other:proxy:').title, 'Codex 本身沒有的功能，由看板替你做');
    assert.match(inv.plain.groups.gemini.find((g) => g.id === 'no-event').effect, /例如 Gemini 沒有「子代理開始／結束」/);
    const byId = (id) => gs.find((g) => g.id === id);
    assert.match(byId('no-event').effect, /Antigravity 的 hook 只有六個時機點（SessionStart、PreToolUse、PostToolUse、PreInvocation、PostInvocation、Stop）/);
    assert.match(byId('plugin-split').effect, /沒有把你的 Claude plugin 整包裝成 Antigravity 的 plugin/);
    assert.ok(byId('agy-oauth').todo && byId('agy-env-missing').todo && byId('agy-rule-cap').todo, 'the things only the reader can settle are things to do');
    assert.strictEqual(inv.plain.summary.antigravity.todo, gs.filter((g) => g.todo).length);
    assert.strictEqual(!!byId('agy-untrusted'), !trusted);
    // a row's level follows its reasons: held back is lost, handed over by the board is carried (and counted as the board's doing)
    assert.strictEqual(agy(inv, 'mcp', 'proj1').level, trusted ? 'ok' : 'lost');
    assert.strictEqual(agy(inv, 'hook', '個人 SessionEnd').level, 'lost');
    assert.strictEqual(agy(inv, 'agent', 'reviewer').level, 'differs');
    assert.strictEqual(agy(inv, 'mcp', 'nope').level, 'na');
    assert.ok(inv.plain.summary.antigravity.board > 0);
  }
});

test('the sync\'s own report says of Antigravity no more than the ledger does: an OAuth server and a plugin\'s LSP, neither with a sentence nobody looked up', () => {
  const x = fixture(); F.trust(x.home, x.proj);
  const r = P.syncPortability(x.home, x.proj, { provider: 'antigravity' });
  const lines = ['synced', 'skipped', 'degraded', 'proxy', 'errors'].flatMap((k) => r[k] || []);
  const oauth = lines.filter((s) => /OAuth 登入/.test(s)), lsp = lines.filter((s) => /^LSP plugin/.test(s));
  assert.ok(oauth.length && lsp.length, 'both are in the made-up home: ' + JSON.stringify({ oauth: oauth.length, lsp: lsp.length }));
  for (const s of oauth) assert.match(s, /交過去之後要在哪裡登入授權，看板沒有用真的 Antigravity 測過$/, s);
  for (const s of lsp) assert.match(s, /：看板用 MCP 橋接代行（Antigravity 自己有沒有 LSP client，看板沒有查；/, s);
  assert.deepStrictEqual(lines.filter((s) => /這家沒有 LSP client|第一次用要重新登入授權/.test(s)), [], 'not said as known');
  // the other three keep theirs (Codex here: same home, its own words)
  const c = P.syncPortability(x.home, x.proj, { provider: 'codex' });
  const cl = ['skipped', 'degraded', 'proxy'].flatMap((k) => c[k] || []);
  assert.ok(cl.some((s) => /到 Codex 第一次用要重新登入授權/.test(s)) && cl.some((s) => /^LSP plugin.*這家沒有 LSP client/.test(s)), 'Codex: ' + JSON.stringify(cl.filter((s) => /OAuth|LSP/.test(s))));
});

// ---- review 2026-12-28 --------------------------------------------------------------------------------------------------
const patch = (file, fn) => { let j = {}; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {} fn(j); F.mk(file, JSON.stringify(j)); };
test('a personal plugin switched off personally and on again by this folder\'s settings: all it brings is this folder\'s - the sync carries it so, and the ledger says what the sync does', () => {
  for (const trusted of [true, false]) {
    const { home, proj } = fixture({ trusted });
    const root = path.join(home, '.claude', 'plugins', 'cache', 'm', 'onhere', '1.0.0');
    F.mk(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'onhere', version: '1.0.0' }));
    F.mk(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { onheresrv: { command: 'node', args: ['x.js'] } } }));
    F.mk(path.join(root, 'skills', 'onhereskill', 'SKILL.md'), '---\nname: onhereskill\n---\nx\n');
    F.mk(path.join(root, 'agents', 'onhereagent.md'), '---\nname: onhereagent\n---\nx\n');
    F.mk(path.join(root, 'commands', 'onherecmd.md'), '---\ndescription: c\n---\nx\n');
    F.mk(path.join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo onherehook' }] }] } }));
    patch(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), (j) => { j.version = j.version || 2; j.plugins = j.plugins || {}; j.plugins['onhere@m'] = [{ scope: 'user', installPath: root, version: '1.0.0' }]; });
    patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'onhere@m': false }); });
    patch(path.join(proj, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'onhere@m': true }); });
    assert.strictEqual(P.claudeTrustsFolder(home, proj), trusted);
    // what the sync does: one list of such plugins, and everything of theirs goes by it as this folder's
    assert.deepStrictEqual(P.partsRoots(home, proj).project.filter((x) => x.plugin === 'onhere').map((x) => x.projectEnabled), [true], 'once, among this folder\'s');
    assert.deepStrictEqual(P.projectPluginRoots(home, proj).filter((x) => x.plugin === 'onhere').map((x) => [x.root, x.projectEnabled]), [[root, true]]);
    assert.ok(!P.partsRoots(home, proj).personalAll.some((x) => x.plugin === 'onhere'), 'and not among the personal ones');
    assert.ok(!P.partsRoots(home, '').personalAll.some((x) => x.plugin === 'onhere'), 'and not a personal one (asked with no folder): it runs in no other folder');
    assert.strictEqual(Object.keys(P.antigravityMcp(home, proj)).includes('onheresrv'), trusted, 'its MCP: handed to Antigravity only in a folder Claude trusts');
    const inv = A.inventory(home, proj);
    const row = rowOf(inv, 'plugin', 'onhere');
    for (const p of A.PROVIDERS) {
      assert.strictEqual(row.providers[p].status, 'degraded', p + ': not called switched off');
      assert.ok(row.providers[p].reasons.some((x) => /^這個 plugin 在個人設定是關的、這個專案的設定又把它打開：看板把它當成這個專案的 plugin，裡面的 skills／agents／commands／hooks／MCP 各自轉到這個專案的目的地/.test(x)), p);
      assert.ok(!row.providers[p].reasons.some((x) => /在 Claude 是關閉的|沒有帶$/.test(x)), p);
      assert.ok(inv.plain.groups[p].some((g) => g.id === 'plugin-on-here'), p + ': the reader is told in its own heading');
      assert.ok(!inv.plain.groups[p].some((g) => g.id === 'plugin-off' && JSON.stringify(g).includes('onhere')), p + ': and not under the heading of a plugin that is off');
    }
    // an untrusted folder: what it brings that runs is held back from Antigravity - the same sentence a plugin installed for this folder gets
    assert.strictEqual(row.providers.antigravity.reasons.some((x) => /^這個 plugin 帶來要執行的東西（hooks、bin\/、monitors、channels，以及它的 MCP 與 LSP 橋接）沒有交給 Antigravity：/.test(x) && x.includes(P.AGY_UNTRUSTED)), !trusted);
    assert.strictEqual(inv.rows.filter((r) => r.kind === 'mcp' && r.name === 'onheresrv').length, 1, 'its MCP server has one row');
    const mcp = rowOf(inv, 'mcp', 'onheresrv', '專案 plugin');
    assert.ok(mcp, 'as this folder\'s');
    assert.notStrictEqual(mcp.providers.codex.status, 'blocked');
    assert.strictEqual(mcp.providers.antigravity.status === 'blocked', !trusted);
    if (!trusted) assert.ok(says(mcp.providers.antigravity, new RegExp('^這個 MCP 沒有交給 Antigravity：')));
    // its skill, agent, command and hook: a row each, this folder's - by the sync's own lists
    assert.ok(P.hookSources(home, proj, 'project').some((h) => h.label === 'onhere' && h.event === 'Stop' && h.scope === 'project'), 'the sync has its hook as this folder\'s');
    assert.ok(!P.hookSources(home, proj, 'personal').some((h) => h.label === 'onhere'), 'and not as a personal one');
    for (const [kind, name] of [['skill', 'onhere:onhereskill'], ['agent', 'onhere:onhereagent'], ['command', 'onhere:onherecmd'], ['hook', 'onhere Stop']]) {
      const all = inv.rows.filter((r) => r.kind === kind && r.name === name);
      assert.deepStrictEqual(all.map((r) => r.scope), ['專案'], kind + ' ' + name + ': one row, this folder\'s');
      assert.strictEqual(all[0].providers.codex.status, 'converted', kind);
      assert.strictEqual(all[0].providers.antigravity.status, kind === 'hook' && !trusted ? 'blocked' : 'converted', kind + ': held back from Antigravity only where it runs and the folder is not trusted');
    }
    // and a sync writes them where this folder's things go - nothing of it among the personal destinations
    const walk = (d, out = []) => { let n = []; try { n = fs.readdirSync(d); } catch (e) { return out; } for (const x of n) { const f = path.join(d, x); let st; try { st = fs.lstatSync(f); } catch (e) { continue; } if (st.isDirectory()) walk(f, out); else out.push(f); } return out; };
    for (const prov of A.PROVIDERS) P.syncAll(home, proj, { provider: prov, skills: () => ({}) });
    const wrote = (rel) => fs.existsSync(path.join(proj, rel));
    for (const rel of ['.agents/skills/onhereskill/SKILL.md', '.agents/skills/onherecmd/SKILL.md', '.codex/agents/onhereagent.toml', '.github/skills/onhereskill/SKILL.md', '.github/agents/onhereagent.agent.md', '.github/prompts/onherecmd.prompt.md',
      '.gemini/skills/onhereskill/SKILL.md', '.gemini/agents/onhereagent.md', '.gemini/commands/onherecmd.toml', '.agents/plugins/session-board-portability/agents/onhereagent.md']) assert.ok(wrote(rel), 'written for this folder: ' + rel);
    for (const d of ['.agents', '.codex', '.copilot', '.gemini', '.github']) assert.deepStrictEqual(walk(path.join(home, d)).filter((x) => /onhere/.test(x)), [], 'nothing of it among the personal destinations: ' + d);
    // its hook is merged into files whose names say nothing of it, and its command travels base64: read what is inside
    const inside = (f) => { let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } return t + ' ' + (t.match(/[A-Za-z0-9+/=]{12,}/g) || []).map((x) => Buffer.from(x, 'base64').toString('utf8')).join(' '); };
    for (const [rel, has] of [['.codex/hooks.json', true], ['.github/hooks/session-board-portability.json', true], ['.gemini/settings.json', true], ['.agents/plugins/session-board-portability/hooks.json', trusted]]) {
      assert.ok(wrote(rel), 'there is a hooks file for this folder: ' + rel);
      assert.strictEqual(inside(path.join(proj, rel)).includes('echo onherehook'), has, 'its hook in ' + rel + (trusted ? '' : ' (untrusted: not for Antigravity)'));
    }
    const mineFiles = ['.agents', '.codex', '.copilot', '.gemini', '.github'].flatMap((d) => walk(path.join(home, d)));
    assert.ok(mineFiles.some((f) => path.basename(f) === 'hooks.json'), 'the personal hooks files are there to be read');
    assert.deepStrictEqual(mineFiles.filter((f) => /onhere(?:hook|srv|skill|agent|cmd)/.test(inside(f))), [], 'nor inside any personal file');
    // and what the heading tells the reader to do works: switched on personally, the skill is carried
    patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins['onhere@m'] = true; });
    const inv2 = A.inventory(home, proj);
    assert.ok(inv2.rows.some((r) => r.kind === 'skill' && /onhereskill/.test(r.name)), 'switched on personally, its skill has a row');
    assert.ok(!rowOf(inv2, 'plugin', 'onhere').providers.codex.reasons.some((x) => /個人設定是關的/.test(x)));
    // the heading's other way: installed in this project (personally still off, this folder's settings on) - this
    // folder's plugin then, as the sync has it, and not called switched off
    patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins['onhere@m'] = false; });
    patch(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), (j) => { j.plugins['onhere@m'].push({ scope: 'project', projectPath: proj, installPath: root, version: '1.0.0' }); });
    assert.deepStrictEqual(P.projectPluginRoots(home, proj).filter((x) => x.plugin === 'onhere').length, 1, 'the sync takes it as this folder\'s');
    const inv3 = A.inventory(home, proj), mine = inv3.rows.find((r) => r.kind === 'plugin' && r.name === 'onhere' && r.scope === '專案');
    assert.ok(mine && mine.providers.codex.reasons.some((x) => /^專案 plugin 是拆開來帶的/.test(x)) && !mine.providers.codex.reasons.some((x) => /關閉/.test(x)), JSON.stringify(mine && mine.providers.codex));
    assert.ok(inv3.rows.some((r) => r.kind === 'skill' && /onhereskill/.test(r.name)), 'and its skill has a row');
    // and one this folder's settings switch off is not called carried
    patch(path.join(proj, '.claude', 'settings.json'), (j) => { j.enabledPlugins['onhere@m'] = false; });
    patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins['onhere@m'] = true; });
    assert.strictEqual(P.projectPluginRoots(home, proj).filter((x) => x.plugin === 'onhere').length, 0);
    const off = A.inventory(home, proj).rows.find((r) => r.kind === 'plugin' && r.name === 'onhere' && r.scope === '專案');
    assert.ok(off.providers.codex.status === 'blocked' && off.providers.codex.reasons.some((x) => /在 Claude 是關閉的/.test(x)), JSON.stringify(off.providers.codex));
  }
});

test('a plugin switched on by this folder\'s settings is this folder\'s also when it is installed for some other project', () => {
  for (const scope of ['project', 'local']) for (const sameCopy of [true, false]) {
    const { home, proj } = fixture({ trusted: true }), other = tmpDir('session-board-agyledger-other-');
    const at = (v) => path.join(home, '.claude', 'plugins', 'cache', 'm', 'onhere', v), root = at('1.0.0');
    for (const r of [root, at('0.9.0')]) {
      F.mk(path.join(r, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'onhere', version: '1.0.0' }));
      F.mk(path.join(r, '.mcp.json'), JSON.stringify({ mcpServers: { onheresrv: { command: 'node', args: ['x.js'] } } }));
      F.mk(path.join(r, 'skills', 'onhereskill', 'SKILL.md'), '---\nname: onhereskill\n---\nx\n');
    }
    patch(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), (j) => { j.version = j.version || 2; j.plugins = j.plugins || {};
      j.plugins['onhere@m'] = [{ scope, projectPath: other, installPath: sameCopy ? root : at('0.9.0'), version: '1.0.0' }, { scope: 'user', installPath: root, version: '1.0.0' }]; });
    patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'onhere@m': false }); });
    patch(path.join(proj, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'onhere@m': true }); });
    const said = scope + (sameCopy ? ', the same copy' : ', another copy');
    assert.deepStrictEqual(P.projectPluginRoots(home, proj).filter((x) => x.plugin === 'onhere').map((x) => [x.root, x.projectEnabled]), [[root, true]], said);
    assert.ok(Object.keys(P.antigravityMcp(home, proj)).includes('onheresrv'), said + ': its MCP');
    P.syncAll(home, proj, { provider: 'codex', skills: () => ({}) });
    assert.ok(fs.existsSync(path.join(proj, '.agents', 'skills', 'onhereskill', 'SKILL.md')), said + ': its skill is written for this folder');
    const rows = A.inventory(home, proj).rows.filter((r) => r.kind === 'plugin' && r.name === 'onhere');
    const why = (s) => rows.filter((r) => r.scope === s).map((r) => r.providers.codex.reasons.join('\n'));
    assert.strictEqual(why('個人').length, 1); assert.match(why('個人')[0], /^這個 plugin 在個人設定是關的、這個專案的設定又把它打開/, said);
    assert.strictEqual(why('專案').length, 1); assert.match(why('專案')[0], /^裝在別的專案（/, said + ': the other folder\'s install is called that, not switched on here nor off');
    // the other folder has its settings to go by, and they do not switch it on
    assert.ok(!P.projectPluginRoots(home, other).some((x) => x.plugin === 'onhere'), said + ': off in the other folder');
  }
});

test('bin/ on PATH: a plugin this folder\'s settings switch on comes before the personal ones, as one installed here does - and is on no PATH of another folder', () => {
  const { home, proj } = fixture({ trusted: true });
  const root = (n) => path.join(home, '.claude', 'plugins', 'cache', 'm', n, '1.0.0');
  for (const n of ['mine', 'onhere']) {
    F.mk(path.join(root(n), '.claude-plugin', 'plugin.json'), JSON.stringify({ name: n, version: '1.0.0' }));
    F.mk(path.join(root(n), 'bin', 'sametool.cmd'), '#!/bin/sh\necho ' + n + '\n'); fs.chmodSync(path.join(root(n), 'bin', 'sametool.cmd'), 0o755);
  }
  patch(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), (j) => { j.version = j.version || 2; j.plugins = j.plugins || {};
    for (const n of ['mine', 'onhere']) j.plugins[n + '@m'] = [{ scope: 'user', installPath: root(n), version: '1.0.0' }]; });
  patch(path.join(home, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'mine@m': true, 'onhere@m': false }); });
  patch(path.join(proj, '.claude', 'settings.json'), (j) => { j.enabledPlugins = Object.assign({}, j.enabledPlugins, { 'onhere@m': true }); });
  const says = (cwd) => P.binPathFor(home, cwd).map((d) => path.join(d, 'sametool.cmd')).filter((f) => fs.existsSync(f)).map((f) => /echo (\w+)/.exec(fs.readFileSync(f, 'utf8'))[1]);
  assert.deepStrictEqual(says(proj), ['onhere', 'mine'], 'the first of a name is the one that runs');
  assert.deepStrictEqual(says(''), ['mine'], 'asked with no folder (an untrusted one, for Antigravity): the personal ones alone');
});

test('the env row of a settings file lists what the sync puts on a process - the same names, by the sync\'s own rule', () => {
  const { home, proj } = fixture({ trusted: true });
  patch(path.join(home, '.claude', 'settings.json'), (j) => { j.env = { BOARD_VAR: '1', SESSION_BOARD_HOOK_JUDGE: '1', claude_code_lower: '1', CLAUDE_CODE_X: '1', NODE_OPTIONS: '--x', PATH: '/mine' }; });
  patch(path.join(proj, '.claude', 'settings.json'), (j) => { j.env = { PROJ_VAR: '1', PATH: '/x', XDG_CONFIG_HOME: '/y' }; });
  const inv = A.inventory(home, proj);
  const env = P.envFor(home, proj, 'codex');
  const listed = (scope) => { const r = inv.rows.find((x) => x.kind === 'settings' && x.name === 'env' && x.scope === scope); assert.ok(r, 'no env row: ' + scope);
    const m = r.providers.codex.reasons.concat(r.providers.codex.notes).map((x) => /^env（(.+?)）看板開對話時注入程序環境/.exec(x)).find(Boolean); return { r, names: m ? m[1].split('、') : [] }; };
  const mine = listed('個人'), its = listed('專案');
  assert.deepStrictEqual(mine.names, ['BOARD_VAR']);
  assert.deepStrictEqual(its.names, ['PROJ_VAR']);
  for (const n of mine.names.concat(its.names)) assert.ok(n in env, n + ' is on the process');
  // (and the other way: every name the sync has for the process is listed - but PATH, which a conversation is not started with)
  const every = inv.rows.filter((x) => x.kind === 'settings' && x.name === 'env').reduce((all, x) => all.concat(listed(x.scope).names), []);   // (the fixture's own local settings file has one too)
  assert.deepStrictEqual(Object.keys(env).filter((n) => n !== 'PATH').sort(), every.sort());
  for (const n of ['SESSION_BOARD_HOOK_JUDGE', 'claude_code_lower', 'CLAUDE_CODE_X', 'NODE_OPTIONS', 'XDG_CONFIG_HOME']) assert.ok(!(n in env), n + ' is not on the process');
  assert.notStrictEqual(env.PATH, '/x', 'a project\'s PATH is not put on the process');
  // each kind of name left behind said as what it is
  const why = (o) => o.r.providers.codex.reasons.join('\n');
  assert.match(why(mine), /env 的 SESSION_BOARD_HOOK_JUDGE 不帶過去（SESSION_BOARD_ 開頭的是看板自己的開關）/);
  assert.match(why(mine), /env 的 claude_code_lower、CLAUDE_CODE_X 不帶過去（Claude\/Anthropic 自己的變數）/);
  assert.match(why(mine), /env 的 NODE_OPTIONS 沒有帶過去（會改變程式載入方式的變數看板不注入/);
  // a personal PATH: not on the process of a conversation (lib/chat.js keeps the board's own), and in the files the sync
  // writes for Codex and Gemini all the same - each column says which, and the sync's report no longer calls it injected
  const rep = P.syncAll(home, proj, { provider: 'codex', skills: () => ({}) }), repG = P.syncAll(home, proj, { provider: 'gemini', skills: () => ({}) });
  const said = (r) => JSON.stringify([r.synced, r.skipped, r.degraded, r.proxy, r.portability]);
  assert.match(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), /PATH\s*=\s*"\/mine"/, 'Codex\'s own file has it');
  assert.match(fs.readFileSync(path.join(home, '.gemini', '.env'), 'utf8'), /^PATH=/m, 'Gemini\'s own file has it');
  for (const r of [rep, repG]) { assert.doesNotMatch(said(r), /env（[^）]*PATH[^）]*）看板開 \S+ 對話時注入程序環境/); assert.match(said(r), /env 的 PATH：看板開 \S+ 對話時程序用的是看板自己的 PATH，不是這個值；寫進設定檔的那一份/); }
  const pathSaid = (p) => mine.r.providers[p].reasons.find((x) => /^env 的 PATH：看板開對話時程序用的是看板自己的 PATH，不是這個值；/.test(x)) || '';
  assert.match(pathSaid('codex'), /它照樣寫進 config\.toml 的 shell_environment_policy/);
  assert.match(pathSaid('gemini'), /它照樣寫進 \.gemini\/\.env/);
  assert.match(pathSaid('copilot'), /也沒有寫進 Copilot 的設定檔$/);
  assert.match(pathSaid('antigravity'), /也沒有寫進 Antigravity 的設定檔$/);
  for (const p of A.PROVIDERS) assert.ok(inv.plain.groups[p].some((g) => g.id === 'env-path'), p + ': PATH has its own heading');
  assert.match(why(its), /env 的 PATH、XDG_CONFIG_HOME 沒有帶過去（會改變程式載入方式的變數看板不注入，專案設定裡會改掉家目錄、PATH、設定檔位置的也不注入/);
  for (const p of A.PROVIDERS) assert.ok(inv.plain.groups[p].some((g) => g.id === 'env-board'), p + ': the board\'s own switch has its own heading');
});
