'use strict';
// Asset ledger + conversion smoke verification, phase 0 (2026-12-18).
// Phase 4 (2026-12-19): prompt/agent/http hooks are proxy rows (target CLI
// judges / shim POSTs, token cost and the off switch said), nested
// agents/commands/skills are flattened rows with their name mapping, model
// tiers map per provider (capability not equivalent), MCP ws/SSE/
// headersHelper/plugin/local cross through the proxy or their scope's
// destination. A red row is a physical limit and says which: Gemini
// SubagentStart/Stop/PermissionRequest, OAuth re-login, statusLine,
// disable-model-invocation outside Codex, settings keys with no
// counterpart, a hand-written destination, a disabled/other-project plugin.
// Phase 3 (2026-12-19): transcript-reading hooks are proxy rows (the shim
// rewrites transcript_path to a Claude-shaped copy; write-back is not
// supported), plugin scripts snapshot state is on the plugin/skill/hook
// rows, and transcript translation failures the shim recorded are rows of
// their own - a fallback to the provider's format is never silent.
//
// Why: the portability sync (lib/portability.js) reports skipped/degraded as
// prose lines, but there was no per-asset register - some categories (settings,
// output-styles, project assets) were not even reported, so "everything crossed"
// could not be checked. This module inventories every Claude asset the board
// knows about, gives each one a status per provider (verified / converted /
// degraded / blocked, with reasons), and records smoke-verification results in
// the portability manifest. Inventory total == ledger total by construction:
// every scanned asset becomes exactly one row, including the ones that cannot
// cross. Nothing here writes converted output; sync stays portability.js's job.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const P = require('./portability');
const BoardHooks = require('./boardhooks');
const Shell = require('./shell');   // pidState: is the process that holds a verify lock still there
const HookHandlers = require('./hookhandlers');
const Plain = require('./assetplain');   // the ledger in the reader's words (2026-12-24)

const PROVIDERS = ['codex', 'copilot', 'gemini', 'antigravity'];
// Antigravity is a column of the ledger since 2026-12-28. Every sentence of its column says what the board does for
// it (lib/portability.js's Antigravity branches, lib/antigravity.js's measurements) - never a sentence written for
// another provider that happened to fall on it. So: a sentence that is true of the first three only is said with
// OLD3, and a helper called with no list (block/degrade/proxy/note) is one that holds for all four.
const OLD3 = ['codex', 'copilot', 'gemini'];
// The providers the smoke check runs on. Antigravity is not one: no seeded check was built for it, and a real agy
// turn costs its weekly quota. Its column says so (NO_VERIFY), has no button, and is never lifted to "verified".
const VERIFY_PROVIDERS = OLD3;
const NO_VERIFY = {
  antigravity: 'Antigravity 這一欄沒有實測按鈕：看板還沒有替它做「放一組測試資產、實際開它跑一次」的檢查，真的開它跑也會花它的額度。下面每一項寫的是看板同步時實際對 Antigravity 做的事，哪幾項沒有用真的 Antigravity 測過，那一項自己會寫。',
};
const WORD = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini', antigravity: 'Antigravity' };
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// Smoke checks and the ledger kinds each one covers. A passed check verifies
// the conversion MECHANISM for that kind on that provider/CLI version - the
// row says so, it does not claim each individual asset was run.
const CHECK_FOR_KIND = { skill: 'skill', agent: 'agent', hook: 'denyHook', mcp: 'mcp' };

const readJson = (f) => { try { return { state: 'ok', obj: JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) }; } catch (e) { return { state: fs.existsSync(f) ? 'bad' : 'missing', obj: null }; } };
const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch (e) { return []; } };
const isDir = (f) => { try { return fs.lstatSync(f).isDirectory(); } catch (e) { return false; } };
const isFile = (f) => { try { return fs.lstatSync(f).isFile(); } catch (e) { return false; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { return ''; } };   // a BOM hid a frontmatter's paths: (review 2026-12-20)

function installedPlugins(homeDir) {
  const out = [];
  const j = readJson(path.join(homeDir, '.claude', 'plugins', 'installed_plugins.json'));
  const settings = readJson(path.join(homeDir, '.claude', 'settings.json'));
  const off = (settings.obj && settings.obj.enabledPlugins) || {};
  for (const [id, list] of Object.entries((j.obj && j.obj.plugins) || {})) {
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || !x.installPath) continue;
      out.push({ id, plugin: String(id).split('@')[0], root: x.installPath, scope: x.scope || 'user', projectPath: x.projectPath || '', disabled: off[id] === false });
    }
  }
  return out;
}
// The roots conversion actually reads: user scope, enabled, one per plugin
// (mirrors lib/portability.js pluginRoots).
function activeRoots(plugins) {
  const byId = new Map();
  for (const p of plugins) {
    if (p.disabled) continue;
    const cur = byId.get(p.id);
    if (!cur || (cur.scope !== 'user' && p.scope === 'user')) byId.set(p.id, p);
  }
  return [...byId.values()].filter((p) => p.scope === 'user' || !p.scope);
}

function makeRow(kind, name, source, scope, origin) {
  const providers = {};
  // sev: which helper said each reason (same index as reasons) - the plain
  // reading (lib/assetplain.js) needs to know a reason only noted a proxy on
  // a row some other reason degraded (2026-12-24)
  for (const p of PROVIDERS) providers[p] = { status: 'converted', reasons: [], sev: [], notes: [] };
  providers.claude = { status: 'converted', reasons: [], sev: [], notes: [] };
  return { id: kind + ':' + scope + ':' + source + ':' + name, kind, name, source, scope,
    origin: origin || '', providers };
}
const block = (row, why, only) => { for (const p of only || PROVIDERS) { row.providers[p].status = 'blocked'; row.providers[p].reasons.push(why); row.providers[p].sev.push('blocked'); } };
const degrade = (row, why, only) => { for (const p of only || PROVIDERS) { if (row.providers[p].status !== 'blocked') row.providers[p].status = 'degraded'; row.providers[p].reasons.push(why); row.providers[p].sev.push('degraded'); } };
// Board-proxied (2026-12-18): not converted natively, the board does it around
// board-launched turns. Degraded/blocked still win the status; the proxy
// reason stays on the row either way.
const proxy = (row, why, only) => { for (const p of only || PROVIDERS) { if (row.providers[p].status === 'converted') row.providers[p].status = 'proxy'; row.providers[p].reasons.push(why); row.providers[p].sev.push('proxy'); } };
const note = (row, why, only) => { for (const p of only || PROVIDERS) row.providers[p].notes.push(why); };

function inventory(homeDir = os.homedir(), cwd = '', o = {}) {
  // Home as the project folder: personal and project are the same files;
  // listing both scopes double-counted every native asset.
  if (cwd && P.samePath && P.samePath(cwd, homeDir)) cwd = '';
  const rows = [];
  const strayLinks = [];
  const plugins = installedPlugins(homeDir);
  const active = activeRoots(plugins);
  const activeIds = new Set(active.map((p) => p.id + '|' + p.root));
  const claudeDir = path.join(homeDir, '.claude');
  const modelMap = o.modelMap || {};
  const promptHooksOn = o.promptHooks !== false;
  const hooksOn = o.hooks !== false;   // 設定的「轉過去的 hooks」: off, the board's own copy of a hook is not there (no file, nothing fired)
  const cpTrust = cwd ? P.copilotTrusts(homeDir, cwd) : false;   // does Copilot trust this folder (its own list): true | false | null
  const mcpTrustNote = P.copilotMcpTrust(cpTrust);
  // One model field on one row, per provider: mapped is degraded (capability
  // and cost are not equivalent), unknown/cleared pins nothing and says so.
  // Antigravity asks nobody whether a folder is to be trusted, so what a project brings that RUNS (its hooks, MCP
  // servers, settings env and model, a project plugin's bin/monitors/channels) is handed to it only where Claude was
  // told the folder is trusted - the sync's own rule (P.claudeTrustsFolder), in the sync's own words (P.AGY_UNTRUSTED).
  const agyHeld = !!cwd && !P.claudeTrustsFolder(homeDir, cwd);
  const AGY = ['antigravity'];
  // (the plugins that are this folder's for that rule: the project's own, and a personal one this folder's settings
  // switch on - lib/portability.js partsCollect)
  // A personal plugin switched off in the personal settings and on again in this folder's: the sync takes all it
  // brings as this folder's (lib/portability.js reEnabledHere - its MCP and parts by partsRoots, its skills, agents,
  // commands and hooks by projectPluginRoots). The ledger goes by the sync's own lists (review 2026-12-28: it called
  // such a plugin switched off and listed none of its MCP; and until the sync took the rest, said the rest was not carried).
  let projOn = []; try { projOn = cwd ? P.partsRoots(homeDir, cwd).project.filter((x) => x.projectEnabled) : []; } catch (e) { projOn = []; }
  const projOnIds = new Set(projOn.map((x) => x.id + '|' + x.root));
  // (by the install - id and folder - not by the name: a plugin installed personally too is not this folder's there)
  let agyHeldPlugins = new Set();
  if (agyHeld) { try { agyHeldPlugins = new Set(P.partsRoots(homeDir, cwd).project.map((x) => x.id + '|' + x.root)); } catch (e) {} }
  const modelRow = (row, model, kindLabel, only) => {
    if (!model) return;
    for (const prov of only || PROVIDERS) {
      const tier = P.modelTier(model);
      if (tier === '') continue;
      if (tier === null) { degrade(row, 'model「' + model + '」不是認得的 Claude 型號（opus/sonnet/haiku/fable），不釘過去（用 ' + WORD[prov] + ' 的預設）', [prov]); continue; }
      const mapped = P.mapModel(model, prov, modelMap);
      if (!mapped) degrade(row, 'model「' + model + '」的對映在設定裡被清空，不釘過去（用 ' + WORD[prov] + ' 的預設）', [prov]);
      else degrade(row, 'model「' + model + '」對映成 ' + WORD[prov] + ' 的 ' + mapped + '（能力與費用不等價，可在設定改對映）', [prov]);
    }
  };

  // plugins themselves: no plugin unit crosses, only the parts inside
  const projectPlugins = cwd ? P.projectPluginRoots(homeDir, cwd) : [];
  const projectKeys = new Set(projectPlugins.map((x) => x.id + '|' + x.root));
  const normPath = (x) => path.resolve(String(x || '')).replace(/[\\/]+$/, '').toLowerCase();
  for (const p of plugins) {
    const row = makeRow('plugin', p.plugin, p.root, p.scope === 'user' ? '個人' : '專案');
    const thisProject = cwd && (p.scope === 'project' || p.scope === 'local') && p.projectPath && normPath(p.projectPath) === normPath(cwd);
    // (an install for some other folder is that folder's row, even when it is the same copy on disk as the personal one)
    const elsewhere = (p.scope === 'project' || p.scope === 'local') && !thisProject;
    const onHere = !elsewhere && projOnIds.has(p.id + '|' + p.root);
    // (this folder's own plugin: the sync's list says whether it is carried - this folder's settings can switch one the
    // personal settings have off on again, or one of its own off; lib/portability.js projectPluginRoots. review 2026-12-28)
    const asProject = (!!thisProject || onHere) && projectKeys.has(p.id + '|' + p.root);
    const offHere = !!thisProject && !asProject;
    if (asProject && onHere) {
      const lead = '這個 plugin 在個人設定是關的、這個專案的設定又把它打開：看板把它當成這個專案的 plugin，裡面的 skills／agents／commands／hooks／MCP 各自轉到這個專案的目的地，只有這個資料夾的對話有';
      degrade(row, lead + '（這家有自己的 plugin 機制，看板目前沒有用）', OLD3);
      degrade(row, lead + '（Antigravity 有自己的 plugin 資料夾，看板只放一個自己的來裝轉過去的 agents 與 hooks，沒有把這個 plugin 整包裝成它的 plugin）', AGY);
    }
    else if (asProject) {
      degrade(row, '專案 plugin 是拆開來帶的：裡面的 skills／agents／commands／hooks／MCP 各自轉到這個專案的目的地（這家有自己的 plugin 機制，看板目前沒有用）', OLD3);
      // (Antigravity: the board does use its plugin folder - one of the board's own, for the agents and hooks it
      // converts, lib/portability.js agyPluginDir - but the Claude plugin itself is not installed there as a plugin)
      degrade(row, '專案 plugin 是拆開來帶的：裡面的 skills／agents／commands／hooks／MCP 各自轉到這個專案的目的地（Antigravity 有自己的 plugin 資料夾，看板只放一個自己的來裝轉過去的 agents 與 hooks，沒有把這個 plugin 整包裝成它的 plugin）', AGY);
    }
    else if (offHere && projectPlugins.some((x) => x.id === p.id)) block(row, '不是目前用的版本，不轉');
    else if (elsewhere) block(row, '裝在別的專案（' + (p.projectPath || '未登記路徑') + '），不在這個資料夾轉');
    else if (p.disabled || offHere) block(row, '這個 plugin 在 Claude 是關閉的，不轉（轉過去反而會跑）');
    else if (!activeIds.has(p.id + '|' + p.root)) block(row, '不是目前用的版本，不轉');
    else {
      degrade(row, 'plugin 是拆開來帶的：裡面的 skills／agents／commands／hooks／MCP 各自轉（這家有自己的 plugin 機制，看板目前沒有用）', OLD3);
      degrade(row, 'plugin 是拆開來帶的：裡面的 skills／agents／commands／hooks／MCP 各自轉（Antigravity 有自己的 plugin 資料夾，看板只放一個自己的來裝轉過去的 agents 與 hooks，沒有把這個 plugin 整包裝成它的 plugin）', AGY);
    }
    // an untrusted folder: what this folder's plugin brings that runs is not handed to Antigravity (the sync's own line)
    const carried = asProject || (!p.disabled && !thisProject && !elsewhere && activeIds.has(p.id + '|' + p.root));
    if (agyHeldPlugins.has(p.id + '|' + p.root) && carried) {
      degrade(row, '這個 plugin 帶來要執行的東西（hooks、bin/、monitors、channels，以及它的 MCP 與 LSP 橋接）沒有交給 Antigravity：' + P.AGY_UNTRUSTED + '（skills／agents／commands 是文字檔，照樣帶）', AGY);
    }
    if (carried) {
      const snap = P.snapshotInfo(homeDir, p.plugin, p.root);
      if (snap && snap.overCap) degrade(row, '整個 plugin 超過 scripts 快照上限（' + Math.round(snap.bytes / 1024 / 1024) + ' MB／' + snap.files + ' 個檔），不快照、引用原地檔案，來源刪掉或改名後轉過去的 hook／skill 就會失效');
      else if (snap && snap.files && snap.present) note(row, 'scripts 整包快照到看板 portability 目錄（' + snap.files + ' 個檔、' + Math.round(snap.bytes / 1024) + ' KB，指紋版本化），引用改指向副本，來源刪掉或改名照跑；來源更新下次同步換新版副本');
      else if (snap && snap.files) degrade(row, 'scripts 快照尚未做（' + snap.files + ' 個檔）：下次同步才會快照，目前引用原地檔案，來源刪掉或改名轉過去的 hook／skill 就會失效');
      if (snap && snap.links) degrade(row, '快照不跟連結，' + snap.links + ' 個連結沒有複製過去');
    }
    rows.push(row);
  }

  // skills: personal + active plugins + project, nested flattened (phase 4)
  const skillGroup = (sources, scope) => {
    const report = { skipped: [], degraded: [], mappings: [] };
    const claimed = P.claimNames(sources, report, 'skill');
    for (const sk of claimed) {
      const row = makeRow('skill', sk.invocation || sk.name, sk.dir, scope);
      if (sk.renamed) degrade(row, '轉過去叫「' + sk.outName + '」' + ((sk.folders || []).length ? '（巢狀攤平：資料夾變前綴）' : '（同名衝突改名，兩份並存）'));
      if (sk.plugin) {
        const snap = P.snapshotInfo(homeDir, sk.plugin, sk.root);
        if (snap && snap.present) note(row, '引用 plugin scripts 時指向看板快照副本，來源 plugin 刪掉或改名照跑');
        else note(row, 'plugin scripts 快照尚未做，同步後才有副本；目前引用原地檔案');
      }
      const { fields } = P.parseFrontmatter(readText(path.join(sk.dir, 'SKILL.md')));
      if (fields['disable-model-invocation'] !== undefined && String(fields['disable-model-invocation']) !== 'false') {
        proxy(row, 'disable-model-invocation 寫成 agents/openai.yaml 的 allow_implicit_invocation: false，不會自動觸發', ['codex']);
        degrade(row, 'disable-model-invocation 在這家沒有對應（物理限制），可能自動觸發', ['gemini']);
        note(row, 'disable-model-invocation 這個欄位原樣帶過去；Copilot 的官方說明寫它認這個欄位（看板沒有實測它真的不會自己觸發）', ['copilot']);
        // (the sync's own words for it, lib/portability.js: the skill folder is the one Codex reads, and the switch
        // written there is Codex's own file - nothing of the kind was found in Antigravity's skill format)
        degrade(row, 'disable-model-invocation 在 Antigravity 沒有對應（看板沒有在它的 skill 格式裡找到這個開關），可能自動觸發', AGY);
      }
      if (fields['allowed-tools'] !== undefined) degrade(row, 'allowed-tools 不帶過去：這在 Claude 是「這幾個工具不用再問就能用」的預先核准，不是限制；那家用到工具時照它自己的授權設定問你');
      if (scope === '專案') {
        note(row, '同步到專案 .agents/skills', ['codex']);
        note(row, '同步到專案 .github/skills（Copilot 本來也自己讀 .claude/skills）', ['copilot']);
        note(row, '同步到專案 .gemini/skills', ['gemini']);
        note(row, '同步到專案 .agents/skills（跟 Codex 讀的是同一份，Antigravity 也讀這個位置）', AGY);
        const dests = { codex: path.join(cwd, '.agents', 'skills', sk.outName), copilot: path.join(cwd, '.github', 'skills', sk.outName), gemini: path.join(cwd, '.gemini', 'skills', sk.outName),
          antigravity: path.join(cwd, '.agents', 'skills', sk.outName) };
        for (const prov of PROVIDERS) {
          const dst = dests[prov];
          if (fs.existsSync(dst) && !fs.existsSync(path.join(dst, '.session-board-portability.json'))) block(row, '目的地已有手寫的同名 skill，不覆寫', [prov]);
        }
      } else {
        note(row, '同步到個人的 .agents/skills（跟 Codex 讀的是同一份，Antigravity 也讀這個位置）', AGY);
        const dst = path.join(homeDir, '.agents', 'skills', sk.outName);
        if (fs.existsSync(dst) && !fs.existsSync(path.join(dst, '.session-board-sync.json'))
          && !fs.existsSync(path.join(dst, '.session-board-portability.json'))) block(row, '目的地已有手寫的同名 skill，不覆寫');
      }
      rows.push(row);
    }
    // Entries the claim could not name at all still get a row.
    for (const src of sources) {
      if (!claimed.some((x) => x.dir === src.dir)) {
        const row = makeRow('skill', src.invocation || src.name, src.dir, scope);
        block(row, '名稱整理後是空的，轉不過去');
        rows.push(row);
      }
    }
  };
  {
    const personal = [];
    P.scanSkills(path.join(claudeDir, 'skills'), claudeDir, '', [], personal, 0);
    for (const p of active) P.scanSkills(path.join(p.root, 'skills'), p.root, p.plugin, [], personal, 0);
    skillGroup(personal, '個人');
    // Top-level entries that are not skills at all (a link, a folder with no
    // SKILL.md anywhere under it) are rows too, not silence.
    const straySkills = (dir, scope) => {
      for (const n of ls(dir)) {
        const d = path.join(dir, n);
        if (!isDir(d)) {
          const row = makeRow('skill', n, d, scope);
          // Three different things were one red line (2026-12-24): a plain file
          // (a tool's config, nothing to bring), a link whose skill crosses
          // anyway (its target or its namesake has a row of its own), and a
          // link that really leaves the skill behind.
          let link = false, real = '';
          try { link = fs.lstatSync(d).isSymbolicLink(); } catch (e) {}
          if (link) { try { real = fs.realpathSync(d); } catch (e) {} }
          if (!link) block(row, '是檔案，不是 skill，沒有東西要帶');
          else strayLinks.push({ row, n, real });   // judged once every row is there (a link's target can be another provider's hand-written skill, listed further down)
          rows.push(row);
        }
      }
    };
    straySkills(path.join(claudeDir, 'skills'), '個人');
    if (cwd) {
      const project = [];
      P.scanSkills(path.join(cwd, '.claude', 'skills'), path.join(cwd, '.claude'), '', [], project, 0);
      for (const p of projectPlugins) P.scanSkills(path.join(p.root, 'skills'), p.root, p.plugin, [], project, 0);
      skillGroup(project, '專案');
      straySkills(path.join(cwd, '.claude', 'skills'), '專案');
    }
  }

  // agents / commands: personal + active plugins + project, nested
  // flattened with the name mapping on the row (phase 4)
  for (const kind of ['agents', 'commands']) {
    const label = kind === 'agents' ? 'agent' : 'command';
    const group = (sources, scope) => {
      const report = { skipped: [], degraded: [], mappings: [] };
      const claimed = P.claimNames(sources, report, label);
      for (const src of claimed) {
        const row = makeRow(label, src.invocation || src.name, src.file, scope);
        if (src.renamed) degrade(row, '轉過去叫「' + src.outName + '」' + ((src.folders || []).length ? '（巢狀攤平：資料夾變前綴）' : '（同名衝突改名，兩份並存）'));
        const { fields, body } = P.parseFrontmatter(readText(src.file));
        if (src.plugin && body.includes('CLAUDE_PLUGIN_ROOT')) note(row, '內文引用的 plugin scripts 改指向看板快照副本，來源刪掉或改名照跑');
        if (label === 'agent') {
          modelRow(row, fields.model, 'agent', OLD3);
          if (fields.tools || fields['allowed-tools']) proxy(row, 'tools 限制由看板 guard hook 代行攔截（payload 要有 agent 名稱才認得出；只涵蓋看板開的對話）', OLD3);
          if (fields.disallowedTools || fields['disallowed-tools']) proxy(row, 'disallowedTools 由看板 guard hook 代行攔截（payload 要有 agent 名稱才認得出；只涵蓋看板開的對話）', OLD3);
          if (fields.permissionMode) degrade(row, 'permissionMode「' + fields.permissionMode + '」不帶過去（用該家的預設權限）', OLD3);
          if (fields.skills) degrade(row, '預載 skills 改成內文一句提醒，靠它自己載入');
          // Antigravity: said by the converter itself (dry: nothing is written) - the name it gets there, the model
          // its agent file has no field for, which tools did and did not make it into the file's own tools list.
          {
            const rep = { skipped: [], degraded: [], mappings: [] };
            try { P.toAntigravityAgent(src, readText(src.file), rep, {}); } catch (e) { rep.degraded.push('看板轉這個 agent 給 Antigravity 時出錯，這次沒有轉過去'); }
            for (const d of rep.degraded) degrade(row, d.replace(/^agent [^：]*? → Antigravity：/, ''), AGY);
            if (fields.tools || fields['allowed-tools'] || fields.disallowedTools || fields['disallowed-tools']) note(row, 'tools／disallowedTools 直接寫成 Antigravity agent 檔自己的可用工具清單（不靠看板的守門 hook）；它的工具分得比 Claude 粗，對不上的在上面各自列出', AGY);
            note(row, '轉成看板在 Antigravity 的 plugin 資料夾裡的 agent 檔（' + path.join(P.agyPluginDir(homeDir, cwd, scope === '專案' ? 'project' : 'personal'), 'agents') + '）', AGY);
          }
        } else {
          modelRow(row, fields.model, 'command', OLD3);
          if (fields.model) {
            degrade(row, 'Codex 的 skill 沒有 model 欄位，對映的模型釘不上去（用 Codex 的預設）', ['codex']);
            degrade(row, 'Gemini 的 command 沒有 model 欄位，對映的模型釘不上去（用 Gemini 的預設）', ['gemini']);
            // (for Antigravity a command is the skill the board writes into .agents/skills - the same file Codex
            // reads, lib/portability.js toCodexCommandSkill - and that file has nowhere to name a model)
            if (P.modelTier(fields.model) !== '') degrade(row, 'model「' + fields.model + '」不帶過去：指令轉成 .agents/skills 裡的 skill（跟 Codex 讀的是同一份），那份檔沒有 model 欄位，Antigravity 用對話當時的型號', AGY);
          }
          note(row, '轉成 .agents/skills 裡的一份 skill（跟 Codex 讀的是同一份，Antigravity 也讀這個位置），不是它自己的指令格式', AGY);
          if (fields['allowed-tools']) degrade(row, 'allowed-tools 不帶過去：這在 Claude 是「這幾個工具不用再問就能用」的預先核准，不是限制；那家用到工具時照它自己的授權設定問你');
          if (fields.context) degrade(row, 'context「' + fields.context + '」看板沒有轉成那家的寫法，轉過去在主對話跑（內文有提醒）');
          if (fields.agent) degrade(row, 'agent「' + fields.agent + '」看板沒有轉成那家的寫法，轉過去在主對話跑（內文有提醒要先派那個 agent）');
          if (fields['disable-model-invocation'] !== undefined && String(fields['disable-model-invocation']) !== 'false') {
            proxy(row, 'disable-model-invocation 寫成 agents/openai.yaml 的 allow_implicit_invocation: false，不會自動觸發', ['codex']);
            degrade(row, 'disable-model-invocation 在這家沒有對應（物理限制），可能自動觸發', ['gemini']);
            // (a command is rewritten into a prompt file and a skill, and that rewrite does not carry the field -
            // unlike a skill, which is copied whole. Independent review 2026-12-24: the ledger had said it was carried.)
            degrade(row, 'disable-model-invocation 在這家沒有對應：看板把指令轉成 Copilot 的格式時沒有帶這個欄位，可能自動觸發', ['copilot']);
            degrade(row, 'disable-model-invocation 在 Antigravity 沒有對應（看板沒有在它的 skill 格式裡找到這個開關），可能自動觸發', AGY);
          }
          if (/!`/.test(body)) degrade(row, '裡面的 !`指令` 在 Gemini 不會先跑（Gemini 的指令檔有自己的寫法 !{指令}，看板沒有轉成那個寫法）', ['gemini']);
        }
        rows.push(row);
      }
      for (const src of sources) {
        if (!claimed.some((x) => x.file === src.file)) {
          const row = makeRow(label, src.invocation || src.name, src.file, scope);
          block(row, '名稱整理後是空的，轉不過去');
          rows.push(row);
        }
      }
    };
    group(P.mdSources(homeDir, kind, null), '個人');
    if (cwd) group(P.projectMdSources(homeDir, cwd, kind, null), '專案');
  }

  // hooks: personal settings + active plugins + project settings
  // The question the sync asks before a private value goes into a file of the project's - is it in git, or brought
  // back in by the project's .gitignore - asked of git once for a destination, however many rows go there.
  let giGot = false, giVal = null;
  const giOnce = () => { if (!giGot) { giVal = cwd ? P.gitInfo(cwd) : null; giGot = true; } return giVal; };
  const openKinds = new Map();
  const openKindAt = (dest) => { if (!cwd) return ''; if (!openKinds.has(dest)) openKinds.set(dest, P.openKind(giOnce(), dest)); return openKinds.get(dest); };
  const openAt = (dest) => P.OPEN_WORDS[openKindAt(dest)] || '';   // '' = private values go in
  // (the project's own .mcp.json: does git hold it as it is? - what the sync asks before its entries go into a file git lists)
  // (-> true | false | null: git did not answer, which is not a "no" - the sync writes then, as before the rule)
  let mcpAsIs;
  const mcpFileAsIs = () => { if (mcpAsIs === undefined) mcpAsIs = P.gitHoldsAsIs(giOnce(), path.join(cwd, '.mcp.json')); return mcpAsIs; };
  const addHooks = (hooks, source, scope, label) => {
    if (!hooks || typeof hooks !== 'object') return;
    for (const [event, groups] of Object.entries(hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of (g && Array.isArray(g.hooks)) ? g.hooks : []) {
          const matcher = (g && g.matcher) || '';
          const row = makeRow('hook', event + (matcher ? '（' + matcher + '）' : ''), source, scope);
          row.name = label + ' ' + row.name;
          const map = P.HOOK_EVENTS[event];
          if (!map) { block(row, '事件 ' + event + ' 不在看板的對映表裡，三家都沒有轉過去'
            + (event === 'PostCompact' ? '（Codex 其實有 PostCompact 事件，看板還沒接）' : ''), OLD3);
            block(row, '事件 ' + event + ' 不在看板的對映表裡，沒有轉給 Antigravity', AGY); rows.push(row); continue; }
          const type = (h && h.type) || 'command';
          if (type === 'command' && !(h && h.command)) { block(row, 'command 型沒有 command，轉不過去'); rows.push(row); continue; }
          if (!['command', 'prompt', 'agent', 'http'].includes(type)) { block(row, 'handler 型態「' + type + '」不認得，轉不過去'); rows.push(row); continue; }
          if (type !== 'command') {
            const bad = HookHandlers.handlerError(h);
            if (bad) { block(row, bad + '，轉不過去'); rows.push(row); continue; }
          }
          // Antigravity, three ways for one hook: its event list has no such event and the board does not fire it
          // either (said, and that is all there is to say); the folder is one Claude was not told to trust, so none of
          // the project's hooks is handed to it - neither the ones it would run nor the ones the board fires for it
          // (the sync's own line; trusting the folder in Claude is what changes it); or it is carried, and the
          // sentences below that hold for every provider hold for it too (`live`).
          const agyNoEvent = event !== 'PostToolUseFailure' && !map.antigravity && !P.boardFires(event, 'antigravity');
          const agyHeldRow = agyHeld && scope === '專案' && !agyNoEvent;
          const agyLive = !agyNoEvent && !agyHeldRow;
          const live = agyLive ? PROVIDERS : OLD3;
          if (agyNoEvent) block(row, 'Antigravity 沒有 ' + event + ' 對應事件（物理限制：它的 hook 事件只有 SessionStart、PreToolUse、PostToolUse、PreInvocation、PostInvocation、Stop）', AGY);
          else if (agyHeldRow) block(row, '這條 hook 沒有交給 Antigravity：' + P.AGY_UNTRUSTED + '（由 Antigravity 執行的和由看板代跑的都一樣；專案 permissions 的 deny／ask 守門不受影響，照樣交給它）', AGY);
          else if (event === 'PostToolUseFailure') proxy(row, 'Antigravity 沒有這個事件：看板從事件流看到工具失敗時在看板端代行觸發，注入的上下文併進下一則訊息（只涵蓋看板開的對話）', AGY);
          else if (event === 'UserPromptSubmit') proxy(row, 'Antigravity 沒有「送出訊息時」的事件（它的 PreInvocation 是每次呼叫模型前都跑，一輪會跑很多次），看板送出前在看板端代行：阻擋就不送、注入併進 prompt；你自己在終端機開的 agy 不會跑這條', AGY);
          else if (event === 'Notification') proxy(row, 'Antigravity 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發（只涵蓋看板開的對話）', AGY);
          else {
            if (event === 'PostToolUse') degrade(row, 'hook 加的補充說明會接在工具結果後面交給 Antigravity（它的 PostToolUse 只能整段換掉工具結果，沒有另外加說明的欄位）；hook 回 continue:false 要整個停下時，Antigravity 的 PostToolUse 沒有對應的回法，不會停', AGY);
            if (event === 'SessionStart') note(row, 'Antigravity 的 SessionStart 只在對話第一則訊息、第一次呼叫模型前跑一次；同一個對話第二則訊息再載入時不會再跑（看板用真的一輪量過）', AGY);
            note(row, '寫進看板在 Antigravity 的 plugin 資料夾裡的 hooks.json（' + path.join(P.agyPluginDir(homeDir, cwd, scope === '專案' ? 'project' : 'personal'), 'hooks.json') + '），由 Antigravity 自己執行', AGY);
          }
          if (event === 'PostToolUseFailure') proxy(row, 'Codex、Gemini 沒有這個事件（Copilot 有，但看板三家一律用同一個做法）：看板看到工具失敗時在看板端代行觸發，注入併進下一則訊息（只涵蓋看板開的對話）', OLD3);
          else for (const p of OLD3) if (!map[p]) {
            if (event === 'Notification' && p === 'codex') proxy(row, 'Codex 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發（只涵蓋看板開的對話）', [p]);
            else block(row, WORD[p] + ' 沒有 ' + event + ' 對應事件（物理限制：該家的 hook 事件清單裡沒有這一個）', [p]);
          }
          if (event === 'UserPromptSubmit') proxy(row, 'Copilot 設定檔裡的這種 hook 輸出會不會被採用，官方兩份文件說法不一（一份說輸出被丟掉，一份說可以加 additionalContext），看板送出前在看板端代行：阻擋就不送、注入併進 prompt（所有送出入口都走看板）', ['copilot']);
          if (type === 'prompt' || type === 'agent') {
            if (!promptHooksOn) degrade(row, type + ' 型 hook 要請目標 CLI 判斷、會花它的 token，設定裡「prompt／agent 型 hooks」目前是關的，這條不轉', live);
            else {
              proxy(row, type + ' 型 hook 由 shim 請目標 CLI headless 判斷（' + (type === 'agent' ? '可唯讀查證、不能改檔' : '不使用工具')
                + '），每次觸發花一小段該家的 token；判斷失敗或逾時不擋（照 Claude 規則）。不想花這個 token，到設定 →「帳號」關「prompt／agent 型 hooks」', OLD3);
              if (agyLive) {
                // (lib/hookhandlers.js, measured 2026-12-27: agy's one-off run has no read-only mode - plan wrote a file -
                // so the board refuses every tool in it; lib/antigravity.js: each one-off run is listed among its conversations)
                proxy(row, type + ' 型 hook 由看板另外開一次 Antigravity 的一次性執行來判斷（不使用工具），每次觸發花一小段 Antigravity 的額度，而且每次都會在 Antigravity 自己的對話清單裡多一筆；判斷失敗或逾時不擋（照 Claude 規則）。不想花這個額度，到設定 →「帳號」關「prompt／agent 型 hooks」', AGY);
                if (type === 'agent') degrade(row, 'agent 型 hook 在 Antigravity 上不能自己讀檔查證，只憑 hook 收到的事件內容判斷（Antigravity 的一次性執行沒有唯讀模式，實測它在「計畫」模式下照樣寫了檔，所以看板把那次執行的工具全部擋掉）', AGY);
                if (!P.boardFires(event, 'antigravity')) note(row, '這條是 Antigravity 自己跑 hook 時再去問它一次；這樣疊起來的情形看板沒有用真的 Antigravity 整段跑過', AGY);
              }
              if (h.model) {
                modelRow(row, h.model, 'hook', live);
                degrade(row, 'Copilot 判斷時不釘 model（釘到帳號方案不能用的型號會跑不起來），用它自己選的', ['copilot']);
              }
            }
          }
          if (type === 'http') proxy(row, 'http 型 hook 由 shim 直接 POST 到你設定的網址（headers 只插值 allowedEnvVars 列的變數、不跟轉址、metadata 位址拒絕、密鑰不進清冊）；連不上或回非 2xx 不擋（照 Claude 規則）', live);
          if (h.async || h.asyncRewake) degrade(row, 'async hook 轉過去在背景跑、輸出不能擋也不能注入' + (h.asyncRewake ? '；asyncRewake 的喚醒看板沒有轉，不會喚醒' : ''), live);
          if (h.if) note(row, 'if 條件（' + h.if + '）由 shim 對照工具名與指令判斷，範圍看不到時照跑不跳過', live);
          if (h.once) note(row, 'once：同一 session 只跑一次，看板記在 portability 目錄', live);
          if (h.statusMessage && agyLive) degrade(row, 'statusMessage（執行中顯示的字）看板轉過去時沒有帶，不顯示（Antigravity 的 hook 有沒有這個欄位，看板沒有查）', AGY);
          if (h.statusMessage) {
            degrade(row, 'statusMessage（執行中顯示的字）看板轉過去時沒有帶，不顯示（那家的 hook 有沒有這個欄位，看板沒有查）', ['copilot', 'gemini']);
            degrade(row, 'statusMessage（執行中顯示的字）：Codex 的 hook 有這個欄位，但看板轉過去時沒有帶，不顯示', ['codex']);
          }
          let readsT = type === 'command' && /transcript/.test(String(h.command));
          if (type === 'command' && !readsT) {
            const files = String(h.command).match(/"([^"]+\.(?:js|sh|py))"|'([^']+\.(?:js|sh|py))'|(\S+\.(?:js|sh|py))/g) || [];
            for (const raw of files) {
              const f = raw.replace(/^["']|["']$/g, '').split('${CLAUDE_PLUGIN_ROOT}').join(path.dirname(path.dirname(source)));
              try { if (fs.statSync(f).size <= 512 * 1024 && /transcript/.test(readText(f))) { readsT = true; break; } } catch (e) {}
            }
          }
          if (readsT) proxy(row, '腳本讀 transcript：shim 把 transcript_path 改指向 Claude 格式翻譯副本（看板對話由看板 log 即時產生，只到最後完成的一項；終端機 session 翻譯該家 transcript 檔，翻不出來退回原路徑並記進清冊）；副本是唯讀視圖，hook 寫回 transcript 不支援', OLD3);
          // (lib/transcript.js has no reader for agy's own conversation record: outside the board the hook gets agy's format)
          if (readsT && agyLive) proxy(row, '腳本讀 transcript：看板開的 Antigravity 對話，shim 把 transcript_path 改指向 Claude 格式翻譯副本（由看板 log 即時產生，只到最後完成的一項）；你自己在終端機開的 agy，看板沒有它那種對話紀錄的翻譯器，腳本拿到的是 Antigravity 自己的格式。副本是唯讀視圖，hook 寫回 transcript 不支援', AGY);
          if (label !== '個人' && label !== '專案' && label !== '專案本機') note(row, 'plugin scripts 指向看板快照副本，來源 plugin 刪掉或改名照跑', live);
          if (/mcp__/.test(matcher)) note(row, 'matcher 是 MCP 工具名：各家寫法會摺回 mcp__server__tool 對映，未知工具名會記進清冊', live);
          // a project's own hook in a folder Copilot trusts: Copilot runs it by itself too (P.copilotOwnRun, the sync's own rule)
          const own = cwd && (label === '專案' || label === '專案本機') ? P.copilotOwnRun({ event, handler: h, plugin: false, scope: 'project' }, cpTrust) : '';
          // a hook of settings.local.json (a private command) is not written into a hooks file git would list
          if (label === '專案本機' && cwd) for (const p of PROVIDERS) {
            if (row.providers[p].status === 'blocked' || P.boardFires(event, p)) continue;   // (fired by the board itself: no file to be kept out of)
            const dest = p === 'codex' ? path.join(cwd, '.codex', 'hooks.json') : p === 'copilot' ? path.join(cwd, '.github', 'hooks', P.MARK + '.json')
              : p === 'antigravity' ? path.join(P.agyPluginDir(homeDir, cwd, 'project'), 'hooks.json') : path.join(cwd, '.gemini', 'settings.json');
            if (openAt(dest)) block(row, '目的地 ' + dest + ' ' + openAt(dest) + '，settings.local.json 的 hooks 不寫進去（git 看得到這個檔，可能被 commit），轉不過去', [p]);
          }
          // the sync's own rule (P.copilotOwnSay): the board's own copy is there unless it was kept out of git above, the
          // hooks switch is off, or it is a prompt hook with that switch off - then only Copilot's own run is said
          const carried = hooksOn && row.providers.copilot.status !== 'blocked' && !((type === 'prompt' || type === 'agent') && !promptHooksOn);
          const say = P.copilotOwnSay(own, carried);
          if (say) (carried ? degrade : note)(row, say, ['copilot']);
          note(row, 'Codex 第一次要在 /hooks 信任過才會跑，定義變了要再信任', ['codex']);
          rows.push(row);
        }
      }
    }
  };
  const personalSettings = readJson(path.join(claudeDir, 'settings.json'));
  if (personalSettings.obj) addHooks(personalSettings.obj.hooks, path.join(claudeDir, 'settings.json'), '個人', '個人');
  for (const p of active) {
    const j = readJson(path.join(p.root, 'hooks', 'hooks.json'));
    if (j.obj) addHooks(j.obj.hooks, path.join(p.root, 'hooks', 'hooks.json'), '個人', p.plugin);
  }
  if (cwd) {
    for (const f of ['settings.json', 'settings.local.json']) {
      const j = readJson(path.join(cwd, '.claude', f));
      if (j.obj) addHooks(j.obj.hooks, path.join(cwd, '.claude', f), '專案', f === 'settings.local.json' ? '專案本機' : '專案');
    }
    for (const p of projectPlugins) {
      const j = readJson(path.join(p.root, 'hooks', 'hooks.json'));
      if (j.obj) addHooks(j.obj.hooks, path.join(p.root, 'hooks', 'hooks.json'), '專案', p.plugin);
    }
  }

  // MCP: user / project / local / plugin, judged by the real converter
  // (dry: the ledger never writes a proxy spec)
  const OAUTH_SAID = (p) => 'OAuth 登入是物理限制：看板不讀也不轉交 Claude 的憑證，要在 ' + WORD[p] + ' 重新登入授權，登入後才連得上';
  const mcpRow = (name, entry, source, scope, plugin) => {
    const row = makeRow('mcp', name, source, scope);
    for (const p of PROVIDERS) {
      // Antigravity (lib/portability.js syncMcp): nothing is written anywhere - the board hands the servers to each
      // conversation it opens. So none of the destination questions below (which file, is git holding it) is asked
      // of it; what is asked is whether Claude was told this folder is trusted, for whatever the project brings.
      if (p === 'antigravity') {
        if (agyHeld && (scope === '專案' || scope === '本機專案' || scope === '專案 plugin')) { block(row, '這個 MCP 沒有交給 Antigravity：' + P.AGY_UNTRUSTED, [p]); continue; }
        const rep = { skipped: [], degraded: [], proxy: [] };
        const strip = (x) => String(x).replace(/^MCP [^：]*：/, '');
        const handed = P.convertMcp(name, entry, p, scope, rep,
          { homeDir, cwd, dry: true, pluginRoot: plugin ? plugin.root : '', pluginName: plugin ? plugin.plugin : '' });
        if (!handed) { block(row, rep.skipped.map(strip).join('；') || '轉不過去', [p]); continue; }
        for (const d of rep.proxy) proxy(row, strip(d), [p]);
        // (the converter's OAuth line says "sign in again in Antigravity": how that goes for a server handed over as
        // a conversation opens was never tried there - the row's own sentence below says what is known and what is not)
        for (const d of rep.degraded) if (!(entry && entry.oauth && /OAuth 登入是物理限制/.test(d))) degrade(row, strip(d), [p]);
        proxy(row, '看板開對話時直接把這個 MCP 交給 Antigravity，不寫進它的設定檔（它的 plugin 設定檔不會代入環境變數，金鑰得原文寫進去）；只有從看板開的 Antigravity 對話有，你自己在終端機開的 agy 沒有', [p]);
        if (entry && entry.oauth) block(row, 'OAuth 登入是物理限制：看板不讀也不轉交 Claude 的憑證。這個 MCP 是看板開對話時交給 Antigravity 的，交過去之後要在哪裡登入授權，看板沒有用真的 Antigravity 測過', [p]);
        continue;
      }
      if (scope === '本機專案' && p === 'copilot') {
        block(row, '本機私人的設定不寫進共用的 .mcp.json：Copilot 專案層讀的 .mcp.json／.github/mcp.json 都是會進 git 的共用檔，看板沒有找到本機私人的專案層位置，轉不過去', [p]);
        continue;
      }
      if (scope === '專案 plugin' && p === 'copilot') {
        block(row, '專案層沒有看板能寫的 Copilot MCP 檔（寫個人層會放大範圍），轉不過去', [p]);
        continue;
      }
      if (scope === '專案' && p === 'copilot') {
        const t = String((entry && entry.type) || '').toLowerCase();
        if (t === 'ws' || t === 'websocket' || (entry && entry.headersHelper)) {
          block(row, 'Copilot 自己讀 .mcp.json，但 ' + (t === 'ws' || t === 'websocket' ? 'ws' : 'headersHelper')
            + ' 它用不了，專案層又沒有看板能寫的 Copilot MCP 檔（寫個人層會放大範圍），轉不過去', [p]);
          continue;
        }
        note(row, mcpTrustNote, [p]);
      }
      // The project's own .mcp.json, not in git as it is: none of its entries goes into a destination git lists -
      // the sync's own question, in its own words, and asked where the sync asks it: before the entry is converted
      // (what the converter would have said of it is not said - it was not converted).
      if (cwd && (p === 'codex' || p === 'gemini') && scope === '專案') {
        const dest = p === 'codex' ? path.join(cwd, '.codex', 'config.toml') : path.join(cwd, '.gemini', 'settings.json'), kind = openKindAt(dest);
        if (kind && mcpFileAsIs() === false) { block(row, P.mcpSourceHeld(dest, kind), [p]); continue; }
      }
      if (scope === '本機專案' && cwd) {
        const dest = p === 'codex' ? path.join(cwd, '.codex', 'config.toml') : path.join(cwd, '.gemini', 'settings.json');
        if (openKindAt(dest) === 'tracked') {
          block(row, '目的地 ' + dest + ' 已被 git 追蹤，本機私人的設定不寫進去（會被 commit），轉不過去', [p]);
          continue;
        }
        // (the question the sync asks before it writes: a .gitignore of the project's that brings the file back in)
        const open = openAt(dest);
        if (open) {
          block(row, '目的地 ' + dest + ' ' + open + '，本機私人的設定不寫進去（git 看得到這個檔，可能被 commit），轉不過去', [p]);
          continue;
        }
        note(row, '本機專案 scope 寫進 git 排除的專案目的地，不會被 commit', [p]);
      }
      const report = { skipped: [], degraded: [], proxy: [] };
      const converted = P.convertMcp(name, entry, p, scope, report,
        { homeDir, dry: true, pluginRoot: plugin ? plugin.root : '', pluginName: plugin ? plugin.plugin : '' });
      if (!converted) block(row, report.skipped.map((x) => x.replace(/^MCP [^：]*：/, '')).join('；') || '轉不過去', [p]);
      // An entry of the project's still holding a secret in the clear stays out of a destination git would list: the
      // sync's own question, in its own words. (The third review: the sync left it out, the ledger called it carried.)
      if (converted && cwd && (p === 'codex' || p === 'gemini') && (scope === '專案' || scope === '專案 plugin') && P.mcpLiteralSecret(converted)) {
        const dest = p === 'codex' ? path.join(cwd, '.codex', 'config.toml') : path.join(cwd, '.gemini', 'settings.json'), kind = openKindAt(dest);
        if (kind) {
          block(row, '目的地 ' + dest + ' ' + P.OPEN_WORDS[kind] + '，這條帶 literal secret，不寫進去（' + (kind === 'tracked' ? '會被 commit' : 'git 看得到這個檔') + '；改用 ${VAR} 引用）', [p]);
          // (what else would be in the way once the secret is a reference: said now, not after the next sync)
          if (entry && entry.oauth) block(row, OAUTH_SAID(p), [p]);
          continue;
        }
      }
      for (const d of report.proxy) proxy(row, d.replace(/^MCP [^：]*：/, ''), [p]);
      for (const d of report.degraded) degrade(row, d.replace(/^MCP [^：]*：/, ''), [p]);
      if (converted && p === 'gemini' && cwd && (scope === '本機專案' || scope === '專案') && report.degraded.some((d) => /改放 \.gemini\/\.env/.test(d))) {
        const why = openAt(path.join(cwd, '.gemini', '.env'));
        if (why) degrade(row, path.join(cwd, '.gemini', '.env') + ' ' + why + '，secret 不寫進去；值放看板 state，看板開的 Gemini 對話會注入，終端機自己開的要自己設這幾個變數', [p]);
      }
      if (entry && entry.oauth && converted) block(row, OAUTH_SAID(p), [p]);
    }
    rows.push(row);
  };
  // An mcpServers that is there but not an object (a list, a string, null) is one red row, never read as servers:
  // Object.entries of a string listed each character as a server (review 2026-12-20), and the sync leaves such a
  // file alone - the ledger says so.
  const mcpMap = (v, file, scope) => {
    if (v === undefined) return {};
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    const row = makeRow('mcp', path.basename(file) + ' 的 mcpServers（讀不懂）', file, scope);
    block(row, 'mcpServers 不是物件（是清單、文字或 null），這裡的 MCP 這次都不轉、已轉過去的不刪，原檔不動；修好它再同步');
    rows.push(row);
    return {};
  };
  const claudeJson = readJson(path.join(homeDir, '.claude.json'));
  if (claudeJson.obj) {
    for (const [n, e] of Object.entries(mcpMap(claudeJson.obj.mcpServers, path.join(homeDir, '.claude.json'), '個人'))) mcpRow(n, e, path.join(homeDir, '.claude.json'), '個人');
    if (cwd) {
      const proj0 = P.claudeProjectEntry(claudeJson.obj.projects, cwd);   // (by folder, not by string: Claude spells the key its own way)
      const local = mcpMap(proj0 && typeof proj0 === 'object' ? proj0.mcpServers : proj0 === undefined ? undefined : null, path.join(homeDir, '.claude.json'), '本機專案');
      for (const [n, e] of Object.entries(local)) mcpRow(n, e, path.join(homeDir, '.claude.json'), '本機專案');
    }
  }
  // (the rejected servers this project's .mcp.json really has: the settings rows of the list are worded by it too)
  const rejectedHere = new Set();
  // (rejected and real, with nothing for anybody to do: defined above the repo's root, where Copilot does not read)
  const rejectedQuiet = new Set();
  // (rejected, defined above a project that is in no repo: whether Copilot reads up there is not written anywhere.
  // Round 10, measured: counted with rejectedHere, the list's own row said "Copilot reads it, may load anyway"
  // beside the server's row saying "the official help does not say" - one server, two cards of different certainty.)
  const rejectedUnsure = new Set();
  let mcpJsonBad = false;   // (there, and it cannot be read: which names the list rejects cannot be told)
  if (cwd) {
    const proj = readJson(path.join(cwd, '.mcp.json'));
    const plain = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
    // (a list where the map should be, or the whole file a list: as unreadable as a file that does not parse - the
    // sync says "cannot be read" of both. Round 8.)
    mcpJsonBad = proj.state === 'bad' || (proj.state === 'ok' && (!plain(proj.obj) || (proj.obj.mcpServers !== undefined && !plain(proj.obj.mcpServers))));
    // A project server the user rejected in Claude (disabledMcpjsonServers - read where the converter reads it,
    // lib/portability.js mcpSources): the converter leaves it out, so the row says so. Review round 5, measured: the
    // row said "carried" for Codex and Gemini while the sync report said "not brought back to life".
    const rejected = new Set();
    for (const f of [path.join(homeDir, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')]) {
      const j = readJson(f);
      const list = j.obj && j.obj.disabledMcpjsonServers;
      if (Array.isArray(list)) for (const n of list) if (typeof n === 'string') rejected.add(n);
    }
    if (proj.obj) for (const [n, e] of Object.entries(mcpMap(proj.obj.mcpServers, path.join(cwd, '.mcp.json'), '專案'))) {
      if (!rejected.has(n)) { mcpRow(n, e, path.join(cwd, '.mcp.json'), '專案'); continue; }
      const row = makeRow('mcp', n, path.join(cwd, '.mcp.json'), '專案');
      rejectedHere.add(n);
      block(row, '在 Claude 的 disabledMcpjsonServers 裡（你拒絕過），不轉過去復活', ['codex', 'gemini', 'antigravity']);
      degrade(row, 'Copilot 自己讀專案的 .mcp.json：你在 Claude 拒絕過這個 MCP，看板沒有替你在 Copilot 停用，Copilot 可能照樣載入', ['copilot']);
      rows.push(row);
    }
    // The .mcp.json files above the project folder: Claude reads them for this project too (measured, see
    // lib/portability.js mcpAbove); the board converts the project folder's own only, and says so.
    const own = proj.obj && plain(proj.obj) && plain(proj.obj.mcpServers) ? Object.keys(proj.obj.mcpServers) : [];
    for (const a of P.mcpAbove(cwd, own)) {
      if (a.state === 'bad') {
        const row = makeRow('mcp', '上層的 .mcp.json（讀不懂）', a.file, '上層資料夾');
        block(row, '上層資料夾的 .mcp.json 讀不懂；Claude 在這個專案也會讀上層的 .mcp.json，這一份看板沒有轉');
        rows.push(row);
        continue;
      }
      for (const n of a.names) {
        const row = makeRow('mcp', n, a.file, '上層資料夾');
        // Copilot: within the repo it reads the file itself; above the repo's root it does not (its help: "up to
        // the repository root"); with no repo at all its help does not say - and that is what is written (round 9).
        const cp = a.inRepo ? 'in' : a.noRepo ? 'unknown' : 'out';
        if (rejected.has(n)) {
          block(row, '在 Claude 的 disabledMcpjsonServers 裡（你拒絕過），不轉過去復活', cp === 'out' ? undefined : ['codex', 'gemini', 'antigravity']);
          if (cp === 'in') { degrade(row, 'Copilot 自己讀專案的 .mcp.json：你在 Claude 拒絕過這個 MCP，看板沒有替你在 Copilot 停用，Copilot 可能照樣載入', ['copilot']); rejectedHere.add(n); }
          else if (cp === 'unknown') { degrade(row, P.MCP_ABOVE_TEXT.copilotNoRepoRejected, ['copilot']); rejectedUnsure.add(n); }
          else rejectedQuiet.add(n);
        } else {
          block(row, P.MCP_ABOVE_TEXT.live, ['codex', 'gemini', 'antigravity']);
          if (cp === 'in') note(row, mcpTrustNote, ['copilot']);
          else block(row, cp === 'unknown' ? P.MCP_ABOVE_TEXT.copilotNoRepo : P.MCP_ABOVE_TEXT.copilotOutside, ['copilot']);
        }
        rows.push(row);
      }
    }
  }
  // The MCP server of a channel the board runs is registered with no provider (lib/portability.js mcpSources,
  // withoutChannels: both running it would fight over its port) - so its row says that, not how it would have been
  // converted. Found writing Antigravity's column (2026-12-28): the row said "handed to Antigravity" of a server the
  // board hands nobody, and "carried" for the other three; a sync for each of the three was run on a made-up home and
  // wrote the plugin's other server and not this one. The condition is the sync's own.
  const channelOf = (p, servers) => {
    const chans = P.PluginParts.manifestOf(p.root).channels;
    const out = new Map();
    if (!Array.isArray(chans)) return out;
    let chanOn = false;
    try { const st = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
      chanOn = st.channelsEnabled === true || (Array.isArray(st.allowedChannelPlugins) && st.allowedChannelPlugins.some((x) => x === p.id || (!String(x).includes('@') && x === p.plugin))); } catch (e) {}
    if (!chanOn) return out;
    for (const c of chans) if (c && c.server && servers[c.server] && servers[c.server].command && !servers[c.server].disabled) out.set(c.server, p.plugin + ':' + (c.name || c.server));
    return out;
  };
  const pluginMcp = (p, scope) => {
    const each = (servers, file) => {
      const chan = channelOf(p, servers);
      for (const [n, e] of Object.entries(servers)) {
        if (!chan.has(n)) { mcpRow(n, e, file, scope, p); continue; }
        const row = makeRow('mcp', n, file, scope);
        for (const prov of PROVIDERS) {
          if (prov === 'antigravity' && agyHeld && scope === '專案 plugin') { block(row, '這個 MCP 沒有交給 Antigravity：' + P.AGY_UNTRUSTED, [prov]); continue; }
          block(row, '這個 MCP 是 channel「' + chan.get(n) + '」的 server：看板自己跑一份來收推播，' + (prov === 'antigravity' ? '沒有再交給 Antigravity' : '沒有再登記給 ' + WORD[prov])
            + '（兩邊都跑會搶 port、重複動作），它的工具在 ' + WORD[prov] + ' 的對話裡用不到；推播怎麼進來看 channel 那一列', [prov]);
        }
        rows.push(row);
      }
    };
    const j = readJson(path.join(p.root, '.mcp.json'));
    const servers = j.obj ? mcpMap(j.obj.mcpServers, path.join(p.root, '.mcp.json'), scope) : {};
    if (j.obj && j.obj.mcpServers !== undefined && servers !== j.obj.mcpServers) return;   // unreadable: said above
    if (Object.keys(servers).length) { each(servers, path.join(p.root, '.mcp.json')); return; }
    const pj = readJson(path.join(p.root, '.claude-plugin', 'plugin.json'));
    if (pj.obj) each(mcpMap(pj.obj.mcpServers, path.join(p.root, '.claude-plugin', 'plugin.json'), scope), path.join(p.root, '.claude-plugin', 'plugin.json'));
  };
  for (const p of active) pluginMcp(p, 'plugin');
  for (const p of projectPlugins) pluginMcp(p, '專案 plugin');   // (a personal one this folder's settings switch on is among them: this folder's, as the sync has it)
  // Antigravity gets one set of servers for a conversation: a name both the personal layer and this folder have is
  // the project's there (lib/portability.js syncMcp - the order Claude itself gives such a name). Said on both rows.
  {
    const got = (r) => r.kind === 'mcp' && !r.boardProvided && r.providers.antigravity.status !== 'blocked';
    const projectish = (r) => r.scope === '專案' || r.scope === '本機專案' || r.scope === '專案 plugin';
    const mine = rows.filter((r) => got(r) && projectish(r)), theirs = rows.filter((r) => got(r) && (r.scope === '個人' || r.scope === 'plugin'));
    for (const r of mine) if (theirs.some((x) => x.name === r.name)) note(r, '個人層有同名的 MCP：這個資料夾的 Antigravity 對話用專案這一份（Claude 也是專案的優先）', AGY);
    for (const r of theirs) if (mine.some((x) => x.name === r.name)) note(r, '這個資料夾有同名的專案 MCP：在這個資料夾開的 Antigravity 對話用專案那一份（Claude 也是專案的優先）', AGY);
  }

  // settings keys (personal + project + local): mapped conservatively
  // (phase 2) - env by board injection + safe files, deny/ask by guard hook,
  // allow/model/statusLine named, never widened, values never shown.
  const styleNameOf = () => {
    let name = '';
    for (const f of [path.join(claudeDir, 'settings.json'), ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])]) {
      const j = readJson(f);
      if (j.obj && typeof j.obj.outputStyle === 'string' && j.obj.outputStyle.trim()) name = j.obj.outputStyle.trim();
    }
    return name;
  };
  const addSettings = (obj, source, scope) => {
    if (!obj || typeof obj !== 'object') return;
    for (const key of Object.keys(obj)) {
      const row = makeRow('settings', key, source, scope);
      const v = obj[key];
      if (key === 'hooks') note(row, 'hooks 逐條另列在清冊，這列是設定檔本身');
      else if (key === 'env') {
        const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
        // (which names are put on a provider's process: the sync's own question, asked of the sync - lib/portability.js
        // envCarried. The ledger kept a copy of it that fell behind: review 2026-12-28)
        const envScope = scope === '個人' ? 'personal' : scope === '專案本機' ? 'local' : 'project';
        // (PATH: the sync's list has a personal one, and the conversation is then started with the board's own all the
        // same - lib/chat.js sets PATH back, a plugin's bin/ before it. Not on the process then; the files the sync
        // writes for Codex and Gemini have it all the same - said of each provider as it is, review 2026-12-28)
        const isPath = (k) => k.toUpperCase() === 'PATH';
        const paths = keys.filter((k) => isPath(k) && typeof v[k] === 'string' && P.envCarried(k, envScope));
        const carried = keys.filter((k) => typeof v[k] === 'string' && P.envCarried(k, envScope) && !isPath(k));
        const dropped = keys.filter((k) => !carried.includes(k) && !paths.includes(k));
        if (paths.length) {
          const lead = 'env 的 PATH：看板開對話時程序用的是看板自己的 PATH，不是這個值；';
          degrade(row, lead + '它照樣寫進 config.toml 的 shell_environment_policy（Codex 跑指令時用不用這一份，看板沒有測過）', ['codex']);
          degrade(row, lead + '它照樣寫進 .gemini/.env（Gemini 讀進去之後用哪一個，看板沒有測過）', ['gemini']);
          degrade(row, lead + '也沒有寫進 Copilot 的設定檔', ['copilot']);
          degrade(row, lead + '也沒有寫進 Antigravity 的設定檔', AGY);
        }
        if (carried.length) {
          // (Antigravity, a project's env in a folder Claude was not told to trust: not put on its process - the
          // sync's own line; else injected like the others, and written into no file of its own)
          const agyEnvHeld = agyHeld && scope !== '個人';
          proxy(row, 'env（' + carried.join('、') + '）看板開對話時注入程序環境，值不進清冊', agyEnvHeld ? OLD3 : PROVIDERS);
          if (agyEnvHeld) block(row, 'env（' + carried.join('、') + '）沒有交給 Antigravity：' + P.AGY_UNTRUSTED, AGY);
          else degrade(row, '看板沒有寫進 Antigravity 的設定檔：看板開的對話有帶，你在終端機自己開的 agy 不會有這幾個變數', AGY);
          // (of settings.local.json: not into a file git would list - the question the sync asks)
          const openWhy = (dest) => (scope === '專案本機' ? openAt(dest) : '');
          const toml = cwd ? openWhy(path.join(cwd, '.codex', 'config.toml')) : '', dotenv = cwd ? openWhy(path.join(cwd, '.gemini', '.env')) : '';
          if (toml) degrade(row, path.join(cwd, '.codex', 'config.toml') + ' ' + toml + '，settings.local.json 的 env 不寫進去：看板開的對話有帶，終端機自己開的 Codex 不會有這幾個變數', ['codex']);
          else note(row, '另寫進 config.toml 的 shell_environment_policy（終端機自己開也有效）', ['codex']);
          if (dotenv) degrade(row, path.join(cwd, '.gemini', '.env') + ' ' + dotenv + '，settings.local.json 的 env 不寫進去：看板開的對話有帶，終端機自己開的 Gemini 不會有這幾個變數', ['gemini']);
          else note(row, '另寫進 .gemini/.env（0600，專案的 git 排除）', ['gemini']);
          degrade(row, 'Copilot 的設定檔有 env 欄位，但看板沒有寫進去：看板開的對話有帶，終端機自己開的 Copilot 不會有這幾個變數', ['copilot']);
        }
        // Two different things (2026-12-24): Claude's own variables are no use to another CLI, nothing is lost; a name
        // the board will not inject (it changes how programs load) or a value that is not text is the reader's own
        // variable left behind. One sentence for both said "Claude's own" about NODE_OPTIONS and PORT: 3000.
        const own = dropped.filter((k) => /^(CLAUDE_|ANTHROPIC_)/i.test(k));
        const board = dropped.filter((k) => /^SESSION_BOARD_/i.test(k));
        const left = dropped.filter((k) => !own.includes(k) && !board.includes(k));
        if (own.length) degrade(row, 'env 的 ' + own.join('、') + ' 不帶過去（Claude/Anthropic 自己的變數）');
        if (board.length) degrade(row, 'env 的 ' + board.join('、') + ' 不帶過去（SESSION_BOARD_ 開頭的是看板自己的開關）');
        if (left.length) degrade(row, 'env 的 ' + left.join('、') + ' 沒有帶過去（會改變程式載入方式的變數看板不注入，專案設定裡會改掉家目錄、PATH、設定檔位置的也不注入，或名稱、值不是一般文字）');
        if (!keys.length) note(row, 'env 是空的');
      } else if (key === 'permissions') {
        const perm = v && typeof v === 'object' ? v : {};
        const deny = Array.isArray(perm.deny) ? perm.deny : [];
        const ask = Array.isArray(perm.ask) ? perm.ask : [];
        const allow = Array.isArray(perm.allow) ? perm.allow : [];
        if (deny.length || ask.length) {
          proxy(row, 'permissions' + (deny.length ? ' deny（' + deny.join('、') + '）' : '') + (ask.length ? ' ask（' + ask.join('、') + '）' : '') + ' 由看板 guard hook 代行攔截，範圍看不到的整支工具擋下，不放寬（轉過去的 hooks 關掉時不生效）', OLD3);
          // (Antigravity: the same guard, in the hooks file of the board's plugin folder there, run by agy itself - and
          // its PreToolUse can ask, so an ask rule asks. It is the one thing of a project's handed over in a folder
          // Claude was not told to trust: a rule that only refuses - lib/portability.js convertHooks, onlyGuard)
          proxy(row, 'permissions' + (deny.length ? ' deny（' + deny.join('、') + '）' : '') + (ask.length ? ' ask（' + ask.join('、') + '）' : '') + ' 由看板的守門 hook 代行，交給 Antigravity 自己執行：deny 的擋下'
            + (ask.length ? '、ask 的會先問你（Antigravity 的 hook 可以問，不像另外三家只能先擋）' : '') + '；範圍看不到的整支工具擋下，不放寬（轉過去的 hooks 關掉時不生效）'
            + (agyHeld && scope !== '個人' ? '。這個資料夾在 Claude 還沒按過信任，專案的 hooks 沒有交給 Antigravity，但這份守門照樣交給它' : ''), AGY);
        }
        if (allow.length) degrade(row, 'permissions.allow（' + allow.length + ' 條）不帶過去：對面照自己的規則問或擋，不會比 Claude 寬');
        if (perm.defaultMode && perm.defaultMode !== 'default') {
          degrade(row, 'defaultMode「' + perm.defaultMode + '」不轉：授權沿用各家自己的設定（Codex 的 config.toml sandbox_mode／approval_policy、Copilot 的已儲存授權、Gemini 的 defaultApprovalMode），看板不把 Claude 的模式寫過去、也不另外卡', OLD3);
          degrade(row, 'defaultMode「' + perm.defaultMode + '」不轉：授權沿用 Antigravity 自己的設定（它的 settings.json），看板不把 Claude 的模式寫過去、也不另外卡', AGY);
        }
        for (const k of Object.keys(perm)) if (!['allow', 'deny', 'ask', 'defaultMode'].includes(k)) degrade(row, 'permissions.' + k + ' 看板沒有轉過去（那家有沒有對應的設定，看板沒有逐項查），不帶過去');
        if (!Object.keys(perm).length) note(row, 'permissions 是空的');
      } else if (key === 'model') {
        // (Antigravity, a project's model in a folder Claude was not told to trust: not acted on - the sync's own line)
        const agyModelHeld = agyHeld && scope !== '個人';
        modelRow(row, String(v), 'settings', agyModelHeld ? OLD3 : PROVIDERS);
        if (agyModelHeld) block(row, 'model「' + String(v).slice(0, 60) + '」沒有交給 Antigravity：' + P.AGY_UNTRUSTED, AGY);
        for (const prov of PROVIDERS) {
          const mapped = P.mapModel(v, prov, modelMap);
          if (!mapped) continue;
          if (prov === 'codex') note(row, '寫進 config.toml 的 model（手寫的 model 不覆寫）', [prov]);
          else if (prov === 'gemini') note(row, '寫進 .gemini/.env 的 GEMINI_MODEL（0600，手寫的同名變數不覆寫）', [prov]);
          else if (prov === 'copilot') degrade(row, 'Copilot 有自己的 model 設定（設定檔的 model、--model），看板沒有寫進去也不釘 --model，Copilot 照它目前選的型號跑；對映只用在 agent／prompt 檔', [prov]);
          // (lib/chat.js: session/set_model on each conversation the board opens - nothing is written for agy)
          else if (prov === 'antigravity' && !agyModelHeld) degrade(row, '看板開對話時替這個對話切到對映的型號（不寫進 Antigravity 的設定檔；你自己在終端機開的 agy 用它自己的預設）', [prov]);
        }
      } else if (key === 'outputStyle') {
        const sec = P.styleSection(homeDir, cwd, scope === '個人' ? 'personal' : 'project', null);
        if (sec) note(row, '選用的 output style 內容併進說明檔一段（標明來源）');
        else if (/^default$/i.test(String(v).trim())) note(row, '選的是預設風格，沒有東西要帶');
        else degrade(row, 'outputStyle「' + String(v) + '」是內建風格或找不到檔案，沒有內容併進說明檔');
      } else if (key === 'enabledPlugins') degrade(row, 'plugin 是拆開來帶的，啟用清單不帶過去（關閉的 plugin 已排除在轉換外）');
      else if (key === 'statusLine') {
        block(row, 'statusLine：對面沒有自訂狀態列指令的設定（Codex、Gemini 只有內建欄位開關），不帶過去', ['codex', 'gemini']);
        block(row, 'statusLine：Copilot 有自己的 statusLine 設定（自訂指令），看板沒有驗過它傳給腳本的資料跟 Claude 是否相同，所以沒有帶過去', ['copilot']);
        block(row, 'statusLine：Antigravity 有自己的 statusLine 設定（自訂指令），它傳給腳本的資料跟 Claude 的不同，看板沒有帶過去', AGY);
      }
      // (what the board did, not what the other CLI lacks: nobody checked every key against every CLI - effortLevel,
      // for one, has a counterpart in Codex's model_reasoning_effort, and this sentence used to say there was none)
      // (the rejected project servers: left out for Codex and Gemini, so the effect is the same there - but Copilot
      // reads the project's .mcp.json itself and nothing tells it of the rejection. Review round 6: this row said
      // "the same, nothing to do" for Copilot beside the server's own row saying "may load anyway".)
      // Round 7, measured: worded by "the list has a string in it", an empty list in one layer still drew the
      // "the same, nothing to do" card on the Copilot page (beside the chore from another layer), and a name that is
      // not in this project's .mcp.json drew a chore for nothing. So: by the names the MCP rows above were made for.
      else if (key === 'disabledMcpjsonServers') {
        const mine = Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && rejectedHere.has(x)))] : [];
        const unsure = Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && rejectedUnsure.has(x)))] : [];
        if (mine.length || unsure.length) {
          block(row, 'settings 的 ' + key + ' 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去', ['codex', 'gemini', 'antigravity']);
          if (mine.length) degrade(row, 'disabledMcpjsonServers（你拒絕過的專案 MCP：' + mine.join('、') + '）：Copilot 自己讀專案的 .mcp.json（從工作資料夾往上到 repo 根目錄），看板沒有替你在 Copilot 停用，這裡列的在 Copilot 可能照樣載入', ['copilot']);
          if (unsure.length) degrade(row, P.MCP_ABOVE_TEXT.copilotNoRepoRejected + '（這份清單裡的：' + unsure.join('、') + '）', ['copilot']);
        } else if (Array.isArray(v) && v.some((x) => typeof x === 'string' && rejectedQuiet.has(x))) {
          // (rejected for real, defined above the repo's root: nothing is carried anywhere, Copilot does not read up there)
          block(row, 'settings 的 ' + key + ' 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去');
        } else if (!cwd) block(row, 'disabledMcpjsonServers：沒有選專案；這份清單只管專案 .mcp.json 裡的 MCP，現在沒有東西要帶');
        else if (mcpJsonBad) block(row, 'disabledMcpjsonServers：這個專案的 .mcp.json 讀不懂，看不出這一層的清單拒絕到哪些 MCP（專案 MCP 這次不轉）');
        else block(row, 'disabledMcpjsonServers：這一層的清單裡沒有這個專案 .mcp.json 裡的 MCP（清單是空的，或名字不在這個專案的 .mcp.json 裡），這一層沒有拒絕到這個專案的 MCP，沒有東西要帶');
      }
      else block(row, 'settings 的 ' + key + ' 看板沒有轉過去（Claude 的行為設定；那家有沒有類似的設定，看板沒有逐項查），不帶過去');
      rows.push(row);
    }
  };
  addSettings(personalSettings.obj, path.join(claudeDir, 'settings.json'), '個人');
  if (cwd) for (const f of ['settings.json', 'settings.local.json']) {
    addSettings(readJson(path.join(cwd, '.claude', f)).obj, path.join(cwd, '.claude', f),
      f === 'settings.local.json' ? '專案本機' : '專案');
  }
  // A source file that does not parse is an asset row too: without one,
  // a corrupt settings.json makes the ledger look clean while nothing
  // in it converts.
  for (const [file, scope] of [
    [path.join(claudeDir, 'settings.json'), '個人'],
    [path.join(homeDir, '.claude.json'), '個人'],
    [path.join(claudeDir, 'plugins', 'installed_plugins.json'), '個人'],
    ...(cwd ? [[path.join(cwd, '.claude', 'settings.json'), '專案'],
      [path.join(cwd, '.claude', 'settings.local.json'), '專案本機'],
      [path.join(cwd, '.mcp.json'), '專案']] : []),
  ]) {
    if (readJson(file).state === 'bad') {
      const row = makeRow('settings', path.basename(file) + '（讀不懂）', file, scope);
      block(row, '這個檔案讀不懂（JSON 壞掉或讀不到），裡面的資產這次都不轉，原檔不動；修好它再同步');
      rows.push(row);
    }
  }

  // Codex skill-list budget (2026-12-22): Codex shortens skill descriptions
  // over its list budget (default ~2% of the window); sync raises
  // [skills] max_context_tokens to the 10000 ceiling in the personal
  // config. The row states what is actually in effect - not yet written,
  // a hand value, an overriding project/profile layer, an unreadable
  // config, or a total over the ceiling are each said, never "fits".
  {
    const budget = P.codexSkillBudget(homeDir, cwd);
    // only for someone using Codex: ~/.agents/skills is shared with other tools (review 2026-12-22)
    if ((budget.count && fs.existsSync(path.dirname(budget.dest))) || budget.value !== null) {
      const row = makeRow('settings', 'Codex skill 描述預算', budget.dest, '個人', 'codex');
      note(row, '只有 Codex 有這個預算（skill 清單佔 context 的上限，預設約視窗的 2%，超過就縮短描述）', ['copilot', 'gemini']);
      note(row, '這是 Codex 自己的設定，跟 Antigravity 無關；Antigravity 的 skill 清單有沒有類似的上限，看板沒有查', AGY);
      const need = Math.min(budget.tokens, budget.max);
      let degraded = false;
      const say = (why) => { degraded = true; degrade(row, why, ['codex']); };
      if (budget.includeOff) say(budget.includeOff + ' 把 skill 清單關掉了（include_instructions = false），那一層生效時清單不進 context，預算調多大都沒用；這是手寫的選擇，看板不改');
      if (budget.state === 'bad') say(budget.dest + ' 讀不懂或語法有問題，預算寫不進去，描述照預設預算可能被縮短；修好那個檔再同步');
      else if (budget.link && (budget.value === null || budget.value < need)) say(budget.dest + ' 是連結，看板不寫進連結，預算沒有寫入，描述照預設預算可能被縮短');
      else if (budget.handNote) say(budget.handNote);
      else if (budget.value === null && budget.count) say('預算還沒寫入（下次 Codex 同步時寫到上限 ' + budget.max + '），目前照預設預算，描述可能被縮短');
      else if (budget.value !== null && budget.value < need) say('config.toml 裡手寫的 max_context_tokens = ' + budget.value + '，比 ' + budget.count
        + ' 個 skill 描述估計需要的約 ' + budget.tokens + ' tokens 小，描述可能被縮短；看板不覆寫手寫值，要調大改那一行（上限 ' + budget.max + '）');
      for (const o of budget.overrides) {
        if (o.bad) say(o.where + ' 讀不懂或語法有問題，無法確認那一層有沒有較小的 max_context_tokens，描述可能被縮短；看板不改那一層');
        else if (o.value < need) say(o.where + ' 有 max_context_tokens = ' + o.value
          + '，那一層生效時（專案受信任／profile 被選用）會蓋過個人層，描述可能被縮短；看板不改那一層，要調大改那一行');
      }
      if (budget.tokens > budget.max) say(budget.count + ' 個 skill 的描述估計約 ' + budget.tokens + ' tokens，超過 Codex 上限 ' + budget.max
        + '，預算調到上限後描述仍可能被縮短；停用用不到的 skill 或 plugin 可以騰出空間');
      if (!degraded) {
        note(row, 'max_context_tokens 現在是 ' + budget.value + (budget.value > budget.max ? '（Codex 實際夾到上限 ' + budget.max + '）' : '')
          + '；目前 ' + budget.count + ' 個 skill 描述估計約 ' + budget.tokens + ' tokens，估計裝得下。預算是上限不是用量，清單只佔描述本身的大小', ['codex']);
      }
      rows.push(row);
    }
  }

  // The board's tool for writing to another conversation (2026-12-22): handed to
  // every conversation of the board's, injected session-only into each
  // provider - not a converted asset, and asset sync must never write,
  // overwrite or remove it. Listed so it is not mistaken for a missing MCP.
  {
    const row = makeRow('mcp', '對話互傳工具（看板提供）', path.join(__dirname, 'collabrelay.js'), '看板', 'board');
    row.boardProvided = true;
    // 看板代行 for every provider, Claude included: never counted or shown as converted, and the category
    // smoke check (which lifts converted rows only) never calls it verified (review 2026-12-22)
    for (const p of Object.keys(row.providers)) row.providers[p].status = 'proxy';
    note(row, '看板自己的傳訊工具（board_send_message／board_list_conversations），看板的對話啟動時才注入、只在那次程序有效，不寫進各家設定檔，不是轉換過去的資產，資產同步不會覆寫或刪掉它', Object.keys(row.providers));
    rows.push(row);
  }

  // output styles
  const selectedStyle = styleNameOf();
  const addStyles = (dir, scope) => {
    for (const n of ls(dir)) {
      if (!n.endsWith('.md') || !isFile(path.join(dir, n))) continue;
      const row = makeRow('output-style', n.slice(0, -3), path.join(dir, n), scope);
      const { fields } = P.parseFrontmatter(readText(path.join(dir, n)));
      const styleName = String(fields.name || n.slice(0, -3));
      if (selectedStyle && (styleName.toLowerCase() === selectedStyle.toLowerCase() || n.slice(0, -3).toLowerCase() === selectedStyle.toLowerCase())) {
        note(row, '目前選用的 output style，內容併進說明檔一段（標明來源）');
      } else degrade(row, '不是目前選用的 outputStyle' + (selectedStyle ? '（目前選「' + selectedStyle + '」）' : '') + '，選了它才併進說明檔');
      rows.push(row);
    }
  };
  addStyles(path.join(claudeDir, 'output-styles'), '個人');
  if (cwd) addStyles(path.join(cwd, '.claude', 'output-styles'), '專案');
  { const roots = P.partsRoots ? P.partsRoots(homeDir, cwd) : { personalAll: [], project: [] };
    for (const r of (roots.personalAll || []).concat(roots.project || [])) addStyles(path.join(r.root, 'output-styles'), 'plugin ' + r.plugin); }

  // CLAUDE.md family
  // Antigravity reads a rule file up to 24,000 bytes and no further (its own rules doc, lib/antigravity.js). Said by
  // the size of the mirror that is on disk - what it will really read; with no mirror yet, by the source's own size.
  const bytesOf = (f) => { try { return fs.statSync(f).size; } catch (e) { return -1; } };
  const agyRuleCap = (row, dest, src) => {
    const n = bytesOf(dest);
    if (n > P.AGY_RULE_BYTES) degrade(row, dest + ' 有 ' + n + ' bytes，超過 Antigravity 每個規則檔 ' + P.AGY_RULE_BYTES + ' bytes 的上限：它只讀到上限為止，後面的內容讀不到（別家讀同一個檔沒有這個上限）。要讓它讀全，得把來源的 CLAUDE.md 縮短', AGY);
    else if (n < 0 && bytesOf(src) > P.AGY_RULE_BYTES) degrade(row, '這份 CLAUDE.md 有 ' + bytesOf(src) + ' bytes，超過 Antigravity 每個規則檔 ' + P.AGY_RULE_BYTES + ' bytes 的上限（鏡像還沒寫出來，這是照來源的大小算的）：它只讀到上限為止，後面的內容讀不到。要讓它讀全，得把這份 CLAUDE.md 縮短', AGY);
  };
  const addClaudeMd = (file, scope, blockedWhy, agyDest) => {
    if (!isFile(file)) return;
    const row = makeRow('claude-md', path.basename(file), file, scope);
    if (blockedWhy) block(row, blockedWhy);
    else {
      if (agyDest) {
        note(row, scope === '個人' ? '鏡像到個人的 .gemini/GEMINI.md（Gemini 讀的同一個檔，Antigravity 也讀它）' : '鏡像到 ' + path.basename(agyDest) + '（Codex、Copilot 讀的同一個檔，Antigravity 也讀它）', AGY);
        agyRuleCap(row, agyDest, file);
        // (the project's GEMINI.md, when it is the board's mirror for Gemini: agy reads both - lib/portability.js)
        const twin = scope === '專案' && cwd && path.dirname(agyDest) === cwd ? path.join(cwd, 'GEMINI.md') : '';
        if (twin && readText(twin).includes(P.MARK)) degrade(row, twin + ' 是看板替 Gemini 鏡像的同一份內容，Antigravity 會連同 AGENTS.md 兩份都讀：同樣的說明它讀到兩次，佔它 20,000 tokens 的規則額度（超過時它只留檔案路徑、用到才讀）', AGY);
      }
      const rep = { skipped: [], degraded: [] };
      P.expandImports(readText(file), file, homeDir, cwd, rep);
      for (const d of rep.degraded) degrade(row, d.replace(/^[^：]*：/, ''));
      for (const d of rep.skipped) degrade(row, d.replace(/^[^：]*：/, ''));
      if (!rep.degraded.length && !rep.skipped.length && /^@[^\s]/m.test(readText(file))) note(row, '@import 已遞迴展開進鏡像');
    }
    rows.push(row);
  };
  addClaudeMd(path.join(claudeDir, 'CLAUDE.md'), '個人', '', path.join(homeDir, '.gemini', 'GEMINI.md'));
  if (cwd) {
    addClaudeMd(path.join(cwd, 'CLAUDE.md'), '專案', '', path.join(cwd, 'AGENTS.md'));
    addClaudeMd(path.join(cwd, '.claude', 'CLAUDE.md'), '專案', '', path.join(cwd, 'AGENTS.md'));
    // CLAUDE.local.md: merged into the git-excluded mirror, or injected by
    // the board when the mirror is tracked - never committable.
    const localFile = path.join(cwd, 'CLAUDE.local.md');
    if (isFile(localFile)) {
      const row = makeRow('claude-md', 'CLAUDE.local.md', localFile, '專案');
      const gi = giOnce();
      const tracked = { codex: P.gitTracked(gi, path.join(cwd, 'AGENTS.md')), copilot: P.gitTracked(gi, path.join(cwd, 'AGENTS.md')), gemini: P.gitTracked(gi, path.join(cwd, 'GEMINI.md')),
        antigravity: P.gitTracked(gi, path.join(cwd, 'AGENTS.md')) };   // (Antigravity's project mirror is AGENTS.md too)
      for (const prov of PROVIDERS) {
        if (tracked[prov]) proxy(row, '鏡像檔已被 git 追蹤，local 內容不寫進去，看板送出第一則訊息時注入（只涵蓋看板開的對話）', [prov]);
        else note(row, '併進鏡像並寫入 .git/info/exclude，不會被 commit（.gitignore 不改）', [prov]);
      }
      const rep = { skipped: [], degraded: [] };
      P.expandImports(readText(localFile), localFile, homeDir, cwd, rep);
      for (const d of rep.degraded.concat(rep.skipped)) degrade(row, d.replace(/^[^：]*：/, ''));
      rows.push(row);
    }
    // one level down: subfolder CLAUDE.md mirrors beside it
    for (const n of ls(cwd)) {
      if (n === '.claude' || n === 'node_modules' || n.startsWith('.')) continue;
      const sub = path.join(cwd, n);
      if (isDir(sub)) addClaudeMd(path.join(sub, 'CLAUDE.md'), '專案', '', path.join(sub, 'AGENTS.md'));
    }
  }

  // memory (2026-12-19): auto memory, rules, agent memory - the category
  // the first four phases missed. Rides in the mirrors (budgeted, private
  // parts git-excluded or board-injected); round trip per provider stated.
  {
    const mem = P.Memory.collect(homeDir, cwd, cwd ? (giOnce() || {}).top : '');
    // (2026-12-24, each line checked against the provider's own source or CLI help: Codex reads 32 KiB of project
    // AGENTS.md by default - project_doc_max_bytes, adjustable; its own memories and the Claude-memory import are
    // features that ship off. Copilot reads AGENTS.md in the project; its own Memory is a GitHub-cloud store.)
    const mirrorNote = (row, only, personalLayer) => {
      const on = (p) => !only || only.includes(p);
      // (Antigravity: the personal layer's mirror is ~/.gemini/GEMINI.md, the project's is AGENTS.md - both rule files
      // to it, each read up to 24,000 bytes)
      if (on('antigravity')) note(row, personalLayer ? '併進個人的 .gemini/GEMINI.md 一段（Antigravity 把它當規則檔讀，每個規則檔只讀到 ' + P.AGY_RULE_BYTES + ' bytes）'
        : '併進專案的 AGENTS.md 鏡像一段（Antigravity 把它當規則檔讀，每個規則檔只讀到 ' + P.AGY_RULE_BYTES + ' bytes）', AGY);
      if (on('codex')) note(row, '併進專案的 AGENTS.md 鏡像一段（Codex 每次對話都讀；專案層說明檔預設讀到 32 KiB，可用 project_doc_max_bytes 調）', ['codex']);
      if (on('copilot')) note(row, '併進專案的 AGENTS.md 鏡像一段（Copilot 每次對話都讀）', ['copilot']);
      if (on('gemini')) note(row, '併進 GEMINI.md 鏡像一段（Gemini 每次對話都讀）', ['gemini']);
    };
    if (mem.autoDisabled) {
      const row = makeRow('memory', 'auto memory（已關閉）', path.join(claudeDir, 'settings.json'), '專案');
      block(row, 'settings 的 autoMemoryEnabled 是 false，Claude 自己也不讀寫 auto memory，沒有東西可帶');
      rows.push(row);
    }
    // What the mirror really has room for (2026-12-24): the memory section is capped (24 KB of the 32 KiB Codex
    // reads), index first, then topic files by name until it is full. The rest are not in the mirror at all.
    // Two ways now (2026-12-24, lib/memory.js): Codex and Copilot get the index in the mirror and every note as a
    // file in a folder of the project, opened when its topic comes up - the way Claude loads it. Gemini, and any
    // project where that folder cannot be had, keep the inline section with the room the board gives it.
    const plan = P.memoryFolderPlan(cwd, giOnce(), mem);
    const inline = P.Memory.fitOf(mem.autoFiles);
    const folder = plan.ok ? P.Memory.fitOf(mem.autoFiles, { folder: true }) : null;
    const kb = Math.round(P.Memory.SECTION_MAX / 1024);
    const left = [...inline.values()].filter((v) => v === 'out').length;
    const rel = P.Memory.FOLDER_REL;
    for (const f of mem.autoFiles) {
      const row = makeRow('memory', path.basename(f.file), f.file, '專案');
      const inlineFor = folder ? ['gemini'] : PROVIDERS;
      const how = inline.get(f.file);
      if (how === 'empty') { block(row, '這份 memory 是空的，沒有東西要帶'); rows.push(row); continue; }
      if (how === 'out') block(row, '說明檔留給 memory 的空間只有 ' + kb + ' KB，放不下這一份（這個專案有 ' + left + ' 份放不下），沒有併進去；原檔還在，Claude 照常讀'
        + (folder ? '' : (plan.why ? '（專案的 ' + rel + ' ' + plan.why + '，所以沒辦法改放資料夾）' : '')), inlineFor);
      else if (how === 'cut') degrade(row, '說明檔留給 memory 的空間只有 ' + kb + ' KB，這一份只放得下前面一段，後面省略', inlineFor);
      else mirrorNote(row, inlineFor);
      if (folder) {
        const fh = folder.get(f.file);
        // (Antigravity reads the same AGENTS.md and the same folder is there for it - what is WRITTEN is the same for
        // all three; whether it opens a note by itself when its topic comes up was tried with Codex and Copilot only)
        const both = ['codex', 'copilot'], wrote = ['codex', 'copilot', 'antigravity'];
        if (fh === 'out') block(row, '這份 memory 讀不到或超過 2 MB（或檔名含反斜線、冒號，看板不寫這種檔名），沒有複製到 ' + rel + '/', wrote);
        else if (fh === 'cut') degrade(row, '索引（MEMORY.md）超過看板在說明檔留的 ' + kb + ' KB，後面幾行沒有寫進去', wrote);
        else if (fh === 'unlisted') degrade(row, '全文有複製到 ' + rel + '/，但索引太長被截掉，這一則沒列在索引裡，對面不會知道要去讀', wrote);
        else if (fh === 'in') note(row, '索引寫進專案的 AGENTS.md 鏡像，每次對話都讀（跟 Claude 一樣）', wrote);
        else {
          note(row, '全文複製到專案的 ' + rel + '/，索引寫在 AGENTS.md；對面跟 Claude 一樣，做到相關的事才打開這一份（2026-12-24 用真的 Codex、Copilot 對話測過會去讀）', both);
          degrade(row, '全文複製到專案的 ' + rel + '/，索引寫在 AGENTS.md；Antigravity 會不會像 Claude 那樣做到相關的事就自己去打開這一份，看板沒有用真的 Antigravity 測過', AGY);
        }
      }
      note(row, '私人筆記：只進 git 排除的鏡像與資料夾，鏡像已被追蹤時改看板送出第一則訊息時注入，不會被 commit');
      rows.push(row);
    }
    for (const [files, scope, label] of [[mem.personalRules, '個人', '個人 rules'], [mem.projectRules, '專案', '專案 rules']]) {
      for (const f of files) {
        const row = makeRow('memory', f.rel, f.file, scope);
        mirrorNote(row, null, scope === '個人');
        if (/^---[\s\S]*?^paths\s*:/m.test(readText(f.file))) degrade(row, 'paths 條件沒有跟著帶：看板把規則整段併進說明檔，轉過去變成永遠載入（範圍變寬）');
        rows.push(row);
      }
    }
    for (const a of mem.agentMemory) {
      for (const f of a.files) {
        const row = makeRow('memory', a.agent + '/' + f.rel, f.file, a.scope);
        note(row, '併進轉過去的 agent 本體，範圍維持只有這個 agent');
        rows.push(row);
      }
    }
    // Round trip rows: what each provider learned, back into Claude.
    const rt = [
      ['codex', 'Codex memories（~/.codex/memories）', '來源 Codex：它的 MEMORY.md／memory_summary.md 轉到 Claude 個人 rules（from-codex.md，標明來源、引用格式防注入，指紋去重、手寫不覆寫），其他家同步時併進鏡像，不回寫 Codex；memories 預設關閉、背景生成，沒開就沒有東西可轉'],
      ['gemini', 'Gemini Added Memories', '來源 Gemini：GEMINI.md 的 Gemini Added Memories 段轉到 Claude 個人 rules（from-gemini.md，標明來源、引用格式），其他家同步時併進鏡像，不回寫 Gemini；這一段是舊版 Gemini 的 save_memory 工具寫的，Gemini 0.74.1 已經沒有這個工具，新版記的東西看板還沒有接；私人專案 memory 的資料夾對不回是哪個專案，怕把別的專案筆記帶進來，明說不帶'],
    ];
    for (const [prov, name, why] of rt) {
      const row = makeRow('memory', name, prov === 'codex' ? path.join(homeDir, '.codex', 'memories') : path.join(homeDir, '.gemini', 'GEMINI.md'), '個人', prov);
      note(row, why, ['claude']);
      for (const p of OLD3) {
        if (p === prov) note(row, '來源就是這家，不回寫', [p]);
        else note(row, '併進這家的個人鏡像（標明來源 ' + WORD[prov] + '）', [p]);
      }
      // Antigravity's personal rule file is ~/.gemini/GEMINI.md - Gemini's. What was brought back from Codex is merged
      // into it by a sync; Gemini's own section is in that file to begin with and is kept as it is.
      if (prov === 'codex') note(row, '併進個人的 .gemini/GEMINI.md（標明來源 Codex），Antigravity 讀這個檔；從 Codex 把記憶收回來這一步是 Codex、Gemini 同步時做的，Antigravity 同步不會去收', AGY);
      else note(row, 'Antigravity 讀的就是同一個 .gemini/GEMINI.md，這一段本來就在裡面（看板寫鏡像時原樣保留），不是看板另外帶過去的', AGY);
      rows.push(row);
    }
    {
      const row = makeRow('memory', 'Copilot Memory（雲端）', 'github.com/settings/copilot/memory', '個人', 'copilot');
      block(row, '來源 Copilot：Memory 存在 GitHub 雲端（repo 事實＋個人偏好，會過期），沒有本機檔；官方的匯出只開給組織／企業擁有者，看板沒有接，所以轉不到其他家', ['claude', 'codex', 'gemini', 'antigravity']);
      note(row, '來源就是這家', ['copilot']);
      rows.push(row);
    }
  }

  // Plugin parts + personal/project leftovers (2026-12-19): LSP, monitors,
  // workflows, bin/, themes, channels, plugin settings.json, userConfig,
  // plugin data folders, keybindings, .worktreeinclude, the statusLine
  // script. Every one a row; red is a physical limit with its reason.
  {
    const parts = P.partsCollect(homeDir, cwd);
    const scopeWord = (s) => (s === 'personal' ? '個人' : '專案');
    for (const pl of parts.plugins) {
      const sc = scopeWord(pl.scope);
      for (const l of pl.lsp) {
        const row = makeRow('lsp', pl.plugin + ':' + l.name, l.file, sc);
        if (l.bad || !l.command) block(row, 'LSP 設定讀不懂或沒有 command，轉不過去');
        else {
          note(row, '寫進 ~/.copilot/lsp-config.json（專案的寫 .github/lsp.json），Copilot 原生 LSP client 直接用；language server 本體要在 PATH 上', ['copilot']);
          proxy(row, '這家沒有 LSP client，看板用 MCP 橋接代行：diagnostics/definition/references/hover/document_symbols 五個工具；Claude 編輯後自動注入診斷沒有對應，要它自己呼叫', ['codex', 'gemini']);
          // (the bridge is an MCP server like the others: handed over as a conversation opens, and a project plugin's
          // not at all in a folder Claude was not told to trust. Whether agy has an LSP client was not looked up.)
          if (agyHeld && pl.scope === 'project') block(row, '這個 LSP 的橋接沒有交給 Antigravity：' + P.AGY_UNTRUSTED, AGY);
          else proxy(row, '看板用 MCP 橋接代行（Antigravity 自己有沒有 LSP client，看板沒有查）：diagnostics/definition/references/hover/document_symbols 五個工具，跟其他 MCP 一樣在看板開對話時交給它，你在終端機自己開的 agy 沒有；Claude 編輯後自動注入診斷沒有對應，要它自己呼叫', AGY);
        }
        rows.push(row);
      }
      for (const m of pl.hereOff ? [] : pl.monitors) {
        const row = makeRow('monitor', pl.plugin + ':' + m.name, m.file, sc);
        const heldHere = agyHeld && pl.scope === 'project', liveP = heldHere ? OLD3 : PROVIDERS;
        if (m.bad) block(row, 'monitor 設定讀不懂，轉不過去');
        else {
          if (heldHere) block(row, '這個 monitor 沒有替 Antigravity 代跑：' + P.AGY_UNTRUSTED, AGY);
          if (m.when && !['always', 'session-start', 'sessionStart'].includes(m.when)) degrade(row, '觸發條件是 ' + m.when + '，看板代行只跑常駐型，這條不代跑（不拿掉條件變常駐）', liveP);
          else {
            proxy(row, 'monitor 看板沒有轉成那家原生的功能（三家有沒有類似的，看板沒有逐一查），由看板在它開的對話期間代跑，輸出併進下一則訊息；在終端機自己開的對面不會跑', OLD3);
            if (!heldHere) proxy(row, 'monitor 看板沒有轉成 Antigravity 原生的功能（它有沒有類似的，看板沒有查），由看板在它開的對話期間代跑，輸出併進下一則訊息；你在終端機自己開的 agy 不會跑', AGY);
          }
        }
        rows.push(row);
      }
      for (const wf of pl.workflows) {
        const row = makeRow('workflow', pl.plugin + ':' + wf.name, wf.file, sc);
        degrade(row, '轉成 skill 帶著腳本；Claude 的 workflow 腳本（agent()/parallel()/pipeline() 那套）這家不能直接跑，照腳本用 subagent 逐步執行，結構化回傳要自己檢查');
        rows.push(row);
      }
      for (const b of pl.hereOff ? [] : pl.bins) {
        const row = makeRow('bin', pl.plugin + ':' + b.name, b.file, sc);
        const heldHere = agyHeld && pl.scope === 'project';
        if (heldHere) block(row, '這個 plugin 的 bin/ 沒有加進 Antigravity 的 PATH：' + P.AGY_UNTRUSTED, AGY);
        if (!b.executable) degrade(row, '這個 bin 檔沒有執行權限，進 PATH 也執行不了', heldHere ? OLD3 : PROVIDERS);
        else proxy(row, '看板開對話時把 plugin 快照的 bin/ 加進整個 provider 程序的 PATH（排在系統 PATH 前面，CLI 自己起的子程序也會先吃到同名檔，比 Claude 只影響 Bash 工具更廣）；在終端機自己開的對面沒有這個 PATH；Windows 上沒有 .exe/.cmd/.bat 副檔名的檔案進 PATH 也執行不了', heldHere ? OLD3 : PROVIDERS);
        rows.push(row);
      }
      for (const t of pl.themes) {
        const row = makeRow('theme', pl.plugin + ':' + t.name, t.file, sc);
        if (t.bad) block(row, 'theme 檔讀不懂，轉不過去');
        else {
          block(row, '這家只有內建 theme 名稱、沒有自訂 theme 檔，顏色不帶過去', ['copilot']);
          block(row, 'Codex 的 theme 是語法上色主題（內建名稱或自訂 .tmTheme；狀態列的顏色也跟著它），沒有獨立的介面配色設定可帶，顏色不帶過去', ['codex']);
          block(row, 'Antigravity 有自己的 theme 格式，看板沒有把 Claude 的顏色欄位對過去，不帶過去', AGY);
          const g = P.PluginParts.geminiTheme(t);
          if (g) { note(row, '轉成 Gemini extension theme（session-board-themes）' + (g.dropped ? '，' + g.dropped + ' 個顏色欄位沒有對應沒帶' : ''), ['gemini']); if (g.dropped) degrade(row, g.dropped + ' 個顏色欄位沒有對應', ['gemini']); }
          else block(row, '顏色欄位沒有一個對得上 Gemini 的 theme 格式，不轉', ['gemini']);
        }
        rows.push(row);
      }
      for (const c of pl.hereOff ? [] : pl.channels) {
        const row = makeRow('channel', pl.plugin + ':' + c.name, c.file, sc);
        let entry = null;
        for (const f of [path.join(pl.root, '.claude-plugin', 'plugin.json'), path.join(pl.root, '.mcp.json')]) {
          try { const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); if ((j.mcpServers || {})[c.server]) entry = j.mcpServers[c.server]; } catch (e) {}
        }
        let chanOn = false;
        try { const st = JSON.parse(fs.readFileSync(path.join(homeDir, '.claude', 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
          chanOn = st.channelsEnabled === true || (Array.isArray(st.allowedChannelPlugins) && st.allowedChannelPlugins.some((x) => x === pl.id || (!String(x).includes('@') && x === pl.plugin))); } catch (e) {}
        if (!entry) block(row, 'channel server「' + c.server + '」找不到，不代跑');
        else if (entry.disabled) block(row, 'channel server 在 Claude 是停用的，不代跑（停用的不復活）');
        else if (!entry.command) block(row, 'channel server 不是 stdio 型（http/ws），看板代跑不了，推播不會進來');
        else if (!chanOn) block(row, 'Claude channel 是逐次啟用的（--channels），看板不自動代跑；settings.json 開 channelsEnabled 或 allowedChannelPlugins 列入才代跑');
        else {
          proxy(row, 'channel 看板沒有轉成那家原生的功能（三家有沒有類似的，看板沒有逐一查），由看板代跑它的 MCP server（同一資料夾只跑一份，不同時註冊給對面，免得雙跑搶 port），推播併進下一則訊息；只涵蓋看板開的對話，channel 的回覆工具因此在對面不可用', OLD3);
          if (agyHeld && pl.scope === 'project') block(row, '這個 channel 沒有替 Antigravity 代跑：' + P.AGY_UNTRUSTED, AGY);
          else proxy(row, 'channel 看板沒有轉成 Antigravity 原生的功能（它有沒有類似的，看板沒有查），由看板代跑它的 MCP server（同一資料夾只跑一份，不同時交給 Antigravity，免得雙跑搶 port），推播併進下一則訊息；只涵蓋看板開的對話，channel 的回覆工具因此在 Antigravity 不可用', AGY);
        }
        if (c.userConfig.length) degrade(row, 'channel 自己的 userConfig（' + c.userConfig.join('、') + '）敏感值看板不讀，推播 server 可能起不來');
        rows.push(row);
      }
      if (pl.pluginSettings) {
        const row = makeRow('plugin-settings', pl.plugin + '/settings.json', pl.pluginSettings.file, sc);
        if (pl.pluginSettings.bad) block(row, 'plugin settings.json 讀不懂，轉不過去');
        else {
          const o = pl.pluginSettings.obj;
          if (o.agent) degrade(row, 'agent「' + o.agent + '」：「plugin 指定主 agent」這個設定看板沒有轉，那個 agent 本身有轉過去，要用時自己派');
          if (o.subagentStatusLine) block(row, 'subagentStatusLine：看板沒有把它轉成對面的設定（那家有沒有類似的設定，看板沒有查），不帶過去');
          for (const k of Object.keys(o)) if (!['agent', 'subagentStatusLine'].includes(k)) degrade(row, k + '：plugin settings 文件只列 agent/subagentStatusLine，這個鍵不帶過去');
          if (!Object.keys(o).length) note(row, '是空的');
        }
        rows.push(row);
      }
      for (const u of pl.userConfig) {
        const row = makeRow('user-config', pl.plugin + ':' + u.key, path.join(pl.root, '.claude-plugin', 'plugin.json'), sc);
        if (u.sensitive) block(row, '敏感值存在系統憑證庫，看板不讀也不轉交（物理限制）；用到它的 MCP/LSP/hook 在對面可能起不來，要在對面自己填');
        else if (u.hasValue || u.fromDefault) proxy(row, '值' + (u.fromDefault ? '（預設值）' : '') + '代入轉過去的 MCP/LSP 設定（值不進清冊）；shell 型 hook 的 ${user_config.*} Claude 自己也拒絕代入');
        else degrade(row, '還沒填也沒有預設值，用到它的設定在對面可能起不來');
        rows.push(row);
      }
      if (pl.dataDir) {
        const row = makeRow('plugin-data', pl.plugin + ' 資料目錄', pl.dataDir, sc);
        proxy(row, '轉過去的 hook/MCP 指向同一份原地資料目錄，狀態兩邊共用；不複製（複製了兩邊狀態就分叉）。CLAUDE_PLUGIN_DATA 變數本身不注入對面程序');
        rows.push(row);
      }
    }
    for (const sk of parts.skipped || []) {
      const row = makeRow('plugin-part', sk.name, sk.file, scopeWord(sk.scope || 'personal'));
      block(row, sk.why);
      rows.push(row);
    }
    for (const pl of parts.plugins) for (const sk of pl.skipped || []) {
      const row = makeRow('plugin-part', pl.plugin + ' ' + sk.name, sk.file, scopeWord(pl.scope));
      block(row, sk.why);
      rows.push(row);
    }
    for (const wf of parts.workflows) {
      const row = makeRow('workflow', wf.name, wf.file, scopeWord(wf.scope));
      degrade(row, '轉成 skill 帶著腳本；Claude 的 workflow 腳本這家不能直接跑，照腳本用 subagent 逐步執行');
      rows.push(row);
    }
    for (const t of parts.themes) {
      const row = makeRow('theme', t.name, t.file, scopeWord(t.scope));
      if (t.bad) block(row, 'theme 檔讀不懂，轉不過去');
      else {
        block(row, '這家只有內建 theme 名稱，顏色不帶過去', ['copilot']);
        block(row, 'Codex 的 theme 是語法上色主題（內建名稱或自訂 .tmTheme；狀態列的顏色也跟著它），沒有獨立的介面配色設定可帶，顏色不帶過去', ['codex']);
        block(row, 'Antigravity 有自己的 theme 格式，看板沒有把 Claude 的顏色欄位對過去，不帶過去', AGY);
        const g = P.PluginParts.geminiTheme(t);
        if (g) note(row, '轉成 Gemini extension theme' + (g.dropped ? '，' + g.dropped + ' 個顏色欄位沒帶' : ''), ['gemini']);
        else block(row, '顏色欄位對不上 Gemini theme 格式，不轉', ['gemini']);
      }
      rows.push(row);
    }
    // keybindings / .worktreeinclude / statusLine script / settings.local
    const kb = path.join(claudeDir, 'keybindings.json');
    if (isFile(kb)) {
      const row = makeRow('keybindings', 'keybindings.json', kb, '個人');
      // (2026-12-24: only Copilot's are fixed - "not configurable", copilot help input. Codex has [tui.keymap] in
      // config.toml, Gemini has ~/.gemini/keybindings.json; neither is converted.)
      block(row, 'Copilot 的快捷鍵都是固定的，不能自訂（官方說明寫明），不帶過去；看板自己的快捷鍵也不受它影響', ['copilot']);
      block(row, 'Codex 的快捷鍵要寫在 config.toml 的 [tui.keymap]，格式跟 Claude 的 keybindings.json 不同，看板沒有做轉換，沒有帶過去', ['codex']);
      block(row, 'Gemini 的快捷鍵要寫在 ~/.gemini/keybindings.json，格式跟 Claude 的不同，看板沒有做轉換，沒有帶過去', ['gemini']);
      block(row, 'Antigravity 的快捷鍵怎麼設定，看板沒有查，也沒有做轉換，沒有帶過去；看板自己的快捷鍵不受它影響', AGY);
      rows.push(row);
    }
    const wtFile = cwd ? [path.join(cwd, '.worktreeinclude'),
      ...((giOnce() || {}).top ? [path.join(giOnce().top, '.worktreeinclude')] : [])].find((f) => isFile(f)) : '';
    if (wtFile) {
      const row = makeRow('worktreeinclude', '.worktreeinclude', wtFile, '專案');
      block(row, '這是 Claude 建 worktree 時複製 gitignored 檔的清單；看板不建 worktree、也沒有把它轉成對面的設定，不帶過去');
      rows.push(row);
    }
    if (cwd && isFile(path.join(cwd, '.claude', 'settings.local.json'))) {
      const row = makeRow('settings', 'settings.local.json（檔案本身）', path.join(cwd, '.claude', 'settings.local.json'), '專案本機');
      proxy(row, '裡面的 hooks/env/permissions/model 逐項另列並照轉；衍生產物只進 git 排除的目的地或看板注入，不會被 commit', agyHeld ? OLD3 : PROVIDERS);
      if (agyHeld) degrade(row, '裡面的 hooks／env／model 沒有交給 Antigravity（逐項另列）：' + P.AGY_UNTRUSTED + '；permissions 的 deny／ask 守門照樣交給它', AGY);
      rows.push(row);
    }
    {
      const seenScripts = new Set();
      for (const f of [path.join(claudeDir, 'settings.json'), ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : [])]) {
        const j = readJson(f);
        const sl = j.obj && j.obj.statusLine;
        const cmd = sl && typeof sl === 'object' ? String(sl.command || '') : '';
        if (!cmd) continue;
        const m = /"([^"]+\.(?:js|sh|py))"|'([^']+\.(?:js|sh|py))'|(\S+\.(?:js|sh|py))/.exec(cmd);
        let script = m ? (m[1] || m[2] || m[3]) : '(指令型 statusLine)';
        if (script.startsWith('~/')) script = path.join(homeDir, script.slice(2));
        if (seenScripts.has(script)) continue;
        seenScripts.add(script);
        const row = makeRow('statusline-script', path.basename(script), script, cwd && path.resolve(f).startsWith(path.resolve(cwd) + path.sep) ? '專案' : '個人');
        block(row, 'statusLine 腳本本身：對面沒有自訂狀態列指令的設定（Codex、Gemini 只有內建欄位開關），腳本不帶過去', ['codex', 'gemini']);
        block(row, 'statusLine 腳本本身：Copilot 有自己的 statusLine 設定（自訂指令），看板沒有驗過它傳給腳本的資料跟 Claude 是否相同，所以沒有帶過去', ['copilot']);
        block(row, 'statusLine 腳本本身：Antigravity 有自己的 statusLine 設定（自訂指令），它傳給腳本的資料跟 Claude 的不同，看板沒有帶過去', AGY);
        rows.push(row);
      }
    }
  }

  // transcript translation failures the shim recorded (phase 3): the hook
  // ran with the provider's own format instead of the Claude-shaped copy.
  {
    const byKey = new Map();
    for (const line of readText(path.join(P.statePaths(homeDir).stateDir, 'transcript-errors.jsonl')).split('\n')) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; }
      if (!j || !j.src) continue;
      const key = (j.provider || '') + '|' + j.src;
      const cur = byKey.get(key) || { provider: j.provider || '', src: String(j.src), why: String(j.why || ''), count: 0 };
      cur.count++;
      byKey.set(key, cur);
    }
    for (const t of byKey.values()) {
      const row = makeRow('transcript', path.basename(t.src), t.src, '實測');
      for (const prov of PROVIDERS) {
        if (prov === t.provider) degrade(row, WORD[prov] + ' 的 transcript 翻不出 Claude 格式（' + t.count + ' 次' + (t.why ? '：' + t.why : '') + '），讀 transcript 的 hook 當時拿到的是該家原格式', [prov]);
        else note(row, '還沒在這家發生', [prov]);
      }
      rows.push(row);
    }
  }

  // unknown tool names the shim / board recorded while running (2026-12-18):
  // a matcher written against Claude names may never fire for these, so they
  // are ledger rows, not silence.
  for (const u of (o.unknownTools || BoardHooks.unknownTools(homeDir))) {
    const row = makeRow('unknown-tool', u.tool, P.statePaths(homeDir).stateDir + '/unknown-tools.jsonl', '實測');
    for (const p of PROVIDERS) {
      if (p === u.provider) degrade(row, WORD[p] + ' 出現過不認得的工具名「' + u.tool + '」（' + u.count + ' 次）：matcher 對映不到，寫給它的 hook 可能不觸發', [p]);
      else note(row, '還沒在這家看過這個工具名', [p]);
    }
    rows.push(row);
  }

  // Native non-Claude assets: hand-written skills/agents/commands convert
  // to the other homes (source registry in portability); native hooks/MCP
  // are registered with their origin and the honest limit.
  {
    const scopes = cwd ? ['personal', 'project'] : ['personal'];
    for (const scope of scopes) {
      const scopeWord = scope === 'personal' ? '個人' : '專案';
      // (the origins the board reads hand-written assets from are these three - lib/portability.js syncNativeAssets.
      // What a user wrote for Antigravity by hand is not a source: the board does not look there.)
      // And Antigravity is not a destination of this conversion either (nativeTargets): a sync for it converts another
      // provider's hand-written skill, agent or command to Claude only. Its column says what it can still reach -
      // .agents/skills is a place it reads by itself.
      const inAgentsSkills = (dir) => path.basename(path.dirname(dir)) === 'skills' && path.basename(path.dirname(path.dirname(dir))) === '.agents';
      for (const origin of OLD3) {
        for (const sk of P.listNativeSkills(homeDir, cwd, scope, origin)) {
          const row = makeRow('skill', sk.name, sk.dir, scopeWord, origin);
          note(row, '手寫 skill，來源 ' + WORD[origin] + '；轉換產物帶標記，不回寫來源', ['claude']);
          if (origin === 'codex' && inAgentsSkills(sk.dir)) note(row, 'Antigravity 自己會讀 .agents/skills，這份 skill 它本來就讀得到，不是看板帶過去的', AGY);
          else if (origin === 'codex') block(row, '看板替 Antigravity 同步時不轉另外三家手寫的 skill（只轉給 Claude、Codex、Copilot、Gemini），這份放在 .codex/skills，Antigravity 不讀那個位置，沒有帶過去', AGY);
          else degrade(row, '看板替 Antigravity 同步時不轉另外三家手寫的 skill。替 Codex 同步時會把它轉進 .agents/skills，Antigravity 也讀那個位置，所以跑過 Codex 的同步它才讀得到那一份（照兩邊各自的做法推的，沒有用真的 Antigravity 測過）', AGY);
          rows.push(row);
        }
        for (const a of P.listNativeAgents(homeDir, cwd, scope, origin)) {
          const row = makeRow('agent', a.name, a.file, scopeWord, origin);
          note(row, '手寫 agent，來源 ' + WORD[origin] + '；轉換產物帶標記，不回寫來源', ['claude']);
          block(row, '看板替 Antigravity 同步時不轉另外三家手寫的 agent（只轉給 Claude、Codex、Copilot、Gemini），沒有帶過去', AGY);
          rows.push(row);
        }
        for (const c of P.listNativeCommands(homeDir, cwd, scope, origin)) {
          const row = makeRow('command', c.name, c.file, scopeWord, origin);
          note(row, '手寫 command，來源 ' + WORD[origin] + '；轉換產物帶標記，不回寫來源', ['claude']);
          degrade(row, 'Codex 沒有 command 檔（要用 skill），這條沒有轉成 skill', ['codex']);
          block(row, '看板替 Antigravity 同步時不轉另外三家手寫的 command（只轉給 Claude、Codex、Copilot、Gemini），沒有帶過去', AGY);
          rows.push(row);
        }
      }
    }
    // native hooks / MCP registrations (origin stated; not auto-converted:
    // hooks execute and MCP entries can hold secrets - converting another
    // provider's hand-written ones without its own semantics would widen
    // or break them; they stay in their home, said plainly)
    const nativeRegs = [];
    // Entries the board itself converted into a provider config are not
    // hand-written native assets: ownership hashes in the manifest say
    // which names are ours, per destination file.
    const man0 = P.respellManifest(readManifest(homeDir), cwd);   // (one folder, however its path is spelled)
    const ownedNames = (file) => new Set(Object.keys(((man0.mcp || {})[file] || {}).names || {}));
    const hookFiles = [
      ['codex', path.join(homeDir, '.codex', 'hooks.json')],
      ...(cwd ? [['codex', path.join(cwd, '.codex', 'hooks.json')]] : []),
    ];
    for (const [origin, file] of hookFiles) {
      const j = readJson(file);
      if (j.state === 'ok' && j.obj && j.obj.hooks && !String(j.obj.description || '').includes('session-board-portability')) {
        for (const ev of Object.keys(j.obj.hooks)) nativeRegs.push(['hook', ev, file, origin]);
      }
    }
    for (const dir of [path.join(homeDir, '.copilot', 'hooks'), ...(cwd ? [path.join(cwd, '.github', 'hooks')] : [])]) {
      for (const n of ls(dir)) {
        if (!n.endsWith('.json') || n.includes('session-board')) continue;
        const j = readJson(path.join(dir, n));
        if (j.state === 'ok' && j.obj && j.obj.hooks) for (const ev of Object.keys(j.obj.hooks)) nativeRegs.push(['hook', ev, path.join(dir, n), 'copilot']);
      }
    }
    {
      const gem = readJson(path.join(homeDir, '.gemini', 'settings.json'));
      if (gem.state === 'ok' && gem.obj && gem.obj.hooks) {
        for (const [ev, entries] of Object.entries(gem.obj.hooks)) {
          const hand = (Array.isArray(entries) ? entries : []).some((e) => !JSON.stringify(e).includes('hook-shim.js'));
          if (hand) nativeRegs.push(['hook', ev, path.join(homeDir, '.gemini', 'settings.json'), 'gemini']);
        }
      }
      const cop = readJson(path.join(homeDir, '.copilot', 'mcp-config.json'));
      if (cop.state === 'ok' && cop.obj && cop.obj.mcpServers) {
        const owned = ownedNames(path.join(homeDir, '.copilot', 'mcp-config.json'));
        for (const name of Object.keys(cop.obj.mcpServers)) if (!owned.has(name)) nativeRegs.push(['mcp', name, path.join(homeDir, '.copilot', 'mcp-config.json'), 'copilot']);
      }
      if (gem.state === 'ok' && gem.obj && gem.obj.mcpServers) {
        const owned = ownedNames(path.join(homeDir, '.gemini', 'settings.json'));
        for (const name of Object.keys(gem.obj.mcpServers)) if (!owned.has(name)) nativeRegs.push(['mcp', name, path.join(homeDir, '.gemini', 'settings.json'), 'gemini']);
      }
      const toml = readText(path.join(homeDir, '.codex', 'config.toml'));
      const ownedToml = ownedNames(path.join(homeDir, '.codex', 'config.toml'));
      for (const m of toml.matchAll(/^\[mcp_servers\.([^\].]+)\]/gm)) {
        const name = m[1].replace(/^"|"$/g, '');
        if (!ownedToml.has(name)) nativeRegs.push(['mcp', name, path.join(homeDir, '.codex', 'config.toml'), 'codex']);
      }
    }
    for (const [kind, name, file, origin] of nativeRegs) {
      const row = makeRow(kind, name, file, '個人', origin);
      block(row, '來源 ' + WORD[origin] + ' 手寫的 ' + kind + '：看板不自動轉到其他家（hook 會執行、MCP 可能含 secret，跨家語意不同，轉了可能變寬或壞掉），留在 ' + WORD[origin] + ' 用',
        ['claude', ...PROVIDERS.filter((p) => p !== origin)]);
      note(row, '來源就是這家，照常在這家跑', [origin]);
      rows.push(row);
    }
  }

  // Every row states its origin and direction (2026-12-20): the source is
  // judged from where the hand-written/native form lives, never hard-coded.
  for (const row of rows) {
    if (row.boardProvided) { row.direction = '看板提供給每個看板對話，不是轉換過去的資產'; continue; }
    if (!row.origin) row.origin = P.sourceOfPath(homeDir, cwd, row.source) || 'claude';
    const targets = ['claude', ...PROVIDERS].filter((p) => p !== row.origin);
    row.direction = '來源：' + WORD[row.origin] + ' → ' + targets.map((p) => WORD[p]).join('／')
      + '；轉換產物不回寫來源';
    if (row.providers[row.origin] && !row.providers[row.origin].notes.length
      && !row.providers[row.origin].reasons.length) {
      row.providers[row.origin].notes.push('來源就是這家');
    }
  }

  {
    const same = (a, b) => (P.samePath ? P.samePath(a, b) : path.resolve(a) === path.resolve(b));   // the platform's own rule for letter case
    // Another link is not "the body": two links to one place would each call the other brought (2026-12-24).
    const linkRows = new Set(strayLinks.map((x) => x.row));
    const skillText = (dir) => { try { return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch (e) { return null; } };
    for (const { row, n, real } of strayLinks) {
      const other = (r) => r.kind === 'skill' && !linkRows.has(r);
      // The body itself has a row; or a skill of this name with the very same SKILL.md has one (a plugin's skill
      // linked into the folder while the plugin is installed). The name alone is not enough: an unrelated plugin's
      // "setup" is not your "setup".
      const mine = real ? skillText(real) : null;
      const body = real ? rows.find((r) => other(r) && same(r.source, real)) : null;
      const copy = body || mine === null ? null : rows.find((r) => other(r) && (r.name === n || r.name.endsWith(':' + n)) && skillText(r.source) === mine);
      const twin = body || copy;
      // The link points into a plugin's own source folder and that plugin is installed: the installed version of this
      // very skill crosses, only not the copy the link points at (a plugin being worked on, linked in for trying out).
      let version = null;
      if (!twin && real) {
        let plug = ''; try { plug = String(JSON.parse(fs.readFileSync(path.join(real, '..', '..', '.claude-plugin', 'plugin.json'), 'utf8').replace(/^\uFEFF/, '')).name || ''); } catch (e) {}
        if (plug) version = rows.find((r) => other(r) && r.name === plug + ':' + n) || null;
      }
      // Copilot reads a project's .claude/skills itself, links included (seen 2026-12-24: `copilot skill list` in a
      // project lists a linked skill under "Project skills"); its personal folders are ~/.copilot/skills and
      // ~/.agents/skills only, so a personal link is left behind there too.
      const native = row.scope === '專案' && real ? ['copilot'] : [];
      // Per provider: the twin stands in only where the twin itself crosses.
      const dup = PROVIDERS.filter((p) => twin && twin.providers[p].status !== 'blocked');
      const ver = PROVIDERS.filter((p) => version && version.providers[p].status !== 'blocked' && !native.includes(p));
      if (ver.length) degrade(row, '是連結，指到 plugin 的原始碼（' + real + '）；已安裝的那一版「' + version.name + '」有帶過去，內容跟連結指到的這一份不同', ver);
      const left = PROVIDERS.filter((p) => !dup.includes(p) && !native.includes(p) && !ver.includes(p));
      if (dup.length) block(row, body ? '是連結，指向的本體（' + real + '）已經另外列在清冊、照常帶過去' : '是連結，內容相同的 skill「' + twin.name + '」已經另外帶過去', dup);
      if (left.length) block(row, '是連結，同步不跟連結' + (real ? '（指向 ' + real + '）' : '（指向的位置不存在）') + '，這個 skill 沒有帶過去', left);
      const rest = native.filter((p) => !dup.includes(p));
      if (rest.length) note(row, 'Copilot 自己讀專案的 .claude/skills，連結指到的 skill 它讀得到，不用另外帶', rest);
    }
  }

  // verification overlay: a passed category check on the current CLI version
  // lifts converted rows of that kind to verified (mechanism, said on the row)
  const verify = (o.verify || readManifest(homeDir).verify || {});
  for (const row of rows) {
    const check = CHECK_FOR_KIND[row.kind];
    if (!check) continue;
    for (const p of VERIFY_PROVIDERS) {   // (Antigravity: no smoke check - nothing of its column is ever lifted to verified)
      const v = verify[p];
      const st = row.providers[p];
      if (!v || !v.checks || !v.checks[check] || v.checks[check].status !== 'pass') continue;
      if ((v.cleanupErrors || []).length) { st.notes.push('上次驗證種子沒清乾淨，那次結果不算數，要重驗'); continue; }
      if (!v.cliVersion) {
        st.notes.push('冒煙驗證沒記 CLI 版本，跨版本不能算數，要重驗');
        continue;
      }
      if (o.cliVersions && o.cliVersions[p] && o.cliVersions[p] !== v.cliVersion) {
        st.notes.push('冒煙驗證是舊版 CLI（' + v.cliVersion + '）跑的，現在是 ' + o.cliVersions[p] + '，要重驗');
        continue;
      }
      if (st.status === 'converted') {
        st.status = 'verified';
        st.verifiedAt = v.at || '';
        st.cliVersion = v.cliVersion || '';
        st.notes.push('類別冒煙驗證通過（驗的是轉換機制，不是逐項實跑）');
      }
    }
  }

  const summary = {};
  for (const p of PROVIDERS) {
    summary[p] = { verified: 0, converted: 0, proxy: 0, degraded: 0, blocked: 0 };
    for (const row of rows) summary[p][row.providers[p].status]++;
  }
  const effectiveModelMap = {};
  for (const prov of PROVIDERS) {
    effectiveModelMap[prov] = {};
    for (const tier of P.MODEL_TIERS) {
      const user = modelMap[prov];
      effectiveModelMap[prov][tier] = user && Object.prototype.hasOwnProperty.call(user, tier)
        ? String(user[tier] || '') : P.MODEL_MAP[prov][tier];
    }
  }
  // The reader's view (2026-12-24): per provider, what needs doing, what is
  // lost, what differs, what is simply not brought - grouped by cause.
  const plain = Plain.build(rows);
  return { at: new Date().toISOString(), cwd: cwd || '', total: rows.length, rows, summary, plain, verify,
    // which columns have no smoke check, and why in the reader's words (the page shows this where the button would be)
    verifyProviders: VERIFY_PROVIDERS.slice(), noVerify: { ...NO_VERIFY },
    modelMap: { tiers: P.MODEL_TIERS, defaults: P.MODEL_MAP, overrides: modelMap, effective: effectiveModelMap },
    promptHooks: promptHooksOn };
}

function readManifest(homeDir) {
  try { return JSON.parse(fs.readFileSync(P.statePaths(homeDir).manifestFile, 'utf8')) || {}; } catch (e) { return {}; }
}
function recordVerify(homeDir, provider, result) {
  if (!VERIFY_PROVIDERS.includes(provider)) throw new Error(NO_VERIFY[provider] ? WORD[provider] + ' 沒有實測這個檢查，沒有結果可記' : 'provider 不對');
  const { manifestFile } = P.statePaths(homeDir);
  // A manifest that exists but does not parse holds the ownership records;
  // overwriting it with just the verify result would orphan every
  // converted entry. Refuse instead.
  try {
    const raw = fs.readFileSync(manifestFile, 'utf8');
    JSON.parse(raw);
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw new Error('portability manifest 讀不懂，驗證結果沒有寫入（原檔不動）');
  }
  const man = readManifest(homeDir);
  man.verify = man.verify || {};
  man.verify[provider] = result;
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  const tmp = manifestFile + '.session-board-portability.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, JSON.stringify(man, null, 2) + '\n');
  fs.renameSync(tmp, manifestFile);
  return man.verify[provider];
}

// ---- smoke verification skeleton ----
// Seeds marked test assets on the Claude side, runs the real sync for the
// provider, asks a throwaway conversation to exercise each, then removes the
// seeds and re-syncs so converted copies go too. Settings files are restored
// byte-for-byte. ask(prompt) and sync() are injected (server wires Channels;
// tests fake them). Token cost: one short conversation per provider.
const VERIFY_NAME = 'session-board-verify';
const TOKEN = 'SBVERIFY7F3A';
// What a verify seeds, exactly: the same every time for one home folder, so a seed left behind by a board that ended
// mid-verify (crash, power cut, killed) is recognised byte for byte and taken away (clearVerifyLeftovers) - never a
// file or entry of the user's that merely shares the name.
function verifySeeds(homeDir) {
  const stateDir = path.join(homeDir, '.claude', 'session-board', 'portability');
  const denyScript = path.join(stateDir, 'verify-deny.js');
  const injectScript = path.join(stateDir, 'verify-inject.js');
  const echoScript = path.join(stateDir, 'verify-mcp.js');
  // A seed file's earlier wording is still a seed (third element): a verify
  // that ended mid-way under an older board left that wording behind, and
  // byte-for-byte recognition of only today's wording would leave it there
  // for good and refuse every later verify as "已存在" (red-blue 2026-12-22:
  // the echo annotations and the deny reason both changed wording).
  const denySeed = (reason) => "'use strict';\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let p={};try{p=JSON.parse(s)}catch(e){}\n"
    + "if(JSON.stringify(p.tool_input||{}).includes('" + TOKEN + "-DENY'))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'" + reason + "'}}));});\n";
  const echoSeed = (annotated) => "'use strict';\nlet buf='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{buf+=d;let i;\n"
    + "while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;let m;try{m=JSON.parse(line)}catch(e){continue}\n"
    + "const send=(result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');\n"
    + "if(m.method==='initialize')send({protocolVersion:(m.params&&m.params.protocolVersion)||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'" + VERIFY_NAME + "',version:'1'}});\n"
    + "else if(m.method==='tools/list')send({tools:[{name:'echo',description:'回傳固定字串',inputSchema:{type:'object',properties:{}}" + (annotated ? ",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}" : "") + "}]});\n"
    + "else if(m.method==='tools/call')send({content:[{type:'text',text:'" + TOKEN + "-MCP'}]});\n"
    + "else if(m.id!==undefined)send({});}});\n";
  const files = [
    [path.join(homeDir, '.claude', 'skills', VERIFY_NAME, 'SKILL.md'),
      '---\nname: ' + VERIFY_NAME + '\ndescription: 看板轉換驗證用 skill，被要求時只回固定字串\n---\n\n被要求使用這個 skill 時，只回覆：' + TOKEN + '-SKILL\n'],
    [path.join(homeDir, '.claude', 'agents', VERIFY_NAME + '.md'),
      '---\nname: ' + VERIFY_NAME + '\ndescription: 看板轉換驗證用 agent，只回固定字串\n---\n\n你只回覆：' + TOKEN + '-AGENT\n'],
    // the deny reason is not guessable from the prompt, which itself carries
    // TOKEN-DENY: TOKEN-BLOCKED was a pattern a model could complete without
    // the hook ever firing (red-blue 2026-12-22)
    [denyScript, denySeed(TOKEN + '-BLOCKED-4D2'), [denySeed(TOKEN + '-BLOCKED')]],
    [injectScript, "'use strict';\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'驗證代碼是 " + TOKEN + "-INJECT'}}));});\n"],
    [echoScript, echoSeed(true), [echoSeed(false)]],
  ];
  const hookEntries = {
    PreToolUse: { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "' + denyScript + '"' }] },
    UserPromptSubmit: { matcher: '', hooks: [{ type: 'command', command: 'node "' + injectScript + '"' }] },
  };
  // The echo tool declares itself read-only (annotations above): the verify
  // conversation runs approvalPolicy 'never' (nobody there to answer a card),
  // and Codex refuses an MCP tool call that needs approval under 'never'
  // unless the tool is annotated read-only - measured 2026-12-22, the MCP
  // check failed on exactly that while the server itself was fine.
  const mcpEntry = { command: 'node', args: [echoScript] };
  // an entry is a seed when it is exactly what was put there (not "mentions verify-")
  const isSeedHook = (ev, e) => JSON.stringify(e) === JSON.stringify(hookEntries[ev]);
  const isSeedMcp = (e) => JSON.stringify(e) === JSON.stringify(mcpEntry);
  const unSettings = (obj) => {
    let changed = false;
    for (const ev of ['PreToolUse', 'UserPromptSubmit']) {
      if (obj.hooks && Array.isArray(obj.hooks[ev])) {
        const kept = obj.hooks[ev].filter((e) => !isSeedHook(ev, e));
        if (kept.length !== obj.hooks[ev].length) changed = true;
        obj.hooks[ev] = kept;
        if (!obj.hooks[ev].length) delete obj.hooks[ev];
      }
    }
    if (obj.hooks && typeof obj.hooks === 'object' && !Object.keys(obj.hooks).length) delete obj.hooks;
    return changed;
  };
  const unClaudeJson = (obj) => {
    if (!obj.mcpServers || typeof obj.mcpServers !== 'object' || !isSeedMcp(obj.mcpServers[VERIFY_NAME])) return false;
    delete obj.mcpServers[VERIFY_NAME];
    if (!Object.keys(obj.mcpServers).length) delete obj.mcpServers;
    return true;
  };
  return { files, hookEntries, mcpEntry, unSettings, unClaudeJson, skillDir: path.join(homeDir, '.claude', 'skills', VERIFY_NAME),
    // the exact command lines the seed hooks have in Codex's hooks.json once
    // synced - the board's own shim line built by the same shimCommand the
    // sync uses, plus the bare seed command - for the verify process to trust
    // exactly those, compared whole (lib/codex.js seedHookTrust; a test runs
    // the real convertHooks and checks they are equal)
    hookSeeds: { commands: [].concat(...Object.entries(hookEntries).map(([ev, e]) => [e.hooks[0].command,
      P.shimCommand(P.statePaths(homeDir).shimFile, 'codex', ev, e.matcher, e.hooks[0].command, '', null, false, null)])) } };
}
function seedVerify(homeDir, cwd) {
  const seeds = verifySeeds(homeDir);
  const undo = [];
  // Only restore what we seeded (#30): a file the user edited during the
  // verify keeps their edit; whole-file byte restore clobbered it.
  const put = (file, content) => {
    if (fs.existsSync(file)) throw new Error(file + ' 已存在（不是看板種的），驗證種子不覆寫');
    try { if (fs.lstatSync(path.dirname(file)).isSymbolicLink()) throw new Error(file + ' 的父目錄是連結，驗證種子不寫出去'); } catch (e) { if (e.message.includes('連結')) throw e; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    undo.push(() => { try { if (readText(file) === content) fs.rmSync(file, { force: true }); } catch (e) {} });
  };
  const putJson = (file, mutate, unmutate) => {
    try { if (fs.lstatSync(file).isSymbolicLink()) throw new Error(file + ' 是連結，驗證種子不寫出去'); } catch (e) { if (e.message.includes('連結')) throw e; }
    const j = readJson(file);
    if (j.state === 'bad') throw new Error(file + ' 讀不懂，驗證種子不寫進去');
    const existed = j.state === 'ok';
    const obj = j.obj || {};
    mutate(obj);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
    undo.push(() => {
      try {
        const cur = readJson(file);
        if (cur.state !== 'ok') return;
        unmutate(cur.obj);
        if (!existed && !Object.keys(cur.obj).length) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, JSON.stringify(cur.obj, null, 2) + '\n');
      } catch (e) {}
    });
  };
  try {
  // skill + agent (source side; sync converts them)
  const skillDirExisted = fs.existsSync(path.join(homeDir, '.claude', 'skills', VERIFY_NAME));
  put(seeds.files[0][0], seeds.files[0][1]);
  // Only remove the whole folder when we created it: a pre-existing
  // session-board-verify folder may hold the user's own files, and the
  // put() undo above already removes just the SKILL.md we seeded.
  if (!skillDirExisted) undo.push(() => { try { fs.rmSync(path.join(homeDir, '.claude', 'skills', VERIFY_NAME), { recursive: true, force: true }); } catch (e) {} });
  put(seeds.files[1][0], seeds.files[1][1]);
  // deny + injection hooks, via personal settings (restored after)
  put(seeds.files[2][0], seeds.files[2][1]);
  put(seeds.files[3][0], seeds.files[3][1]);
  putJson(path.join(homeDir, '.claude', 'settings.json'), (obj) => {
    obj.hooks = obj.hooks || {};
    obj.hooks.PreToolUse = (obj.hooks.PreToolUse || []).concat([seeds.hookEntries.PreToolUse]);
    obj.hooks.UserPromptSubmit = (obj.hooks.UserPromptSubmit || []).concat([seeds.hookEntries.UserPromptSubmit]);
  }, (obj) => { seeds.unSettings(obj); });
  // MCP echo server (stdio, minimal JSON-RPC) via ~/.claude.json
  put(seeds.files[4][0], seeds.files[4][1]);
  {
    const cur = readJson(path.join(homeDir, '.claude.json'));
    if (cur.obj && cur.obj.mcpServers && cur.obj.mcpServers[VERIFY_NAME]) {
      throw new Error('~/.claude.json 已有同名 MCP「' + VERIFY_NAME + '」（不是看板種的），驗證不覆寫');
    }
  }
  putJson(path.join(homeDir, '.claude.json'), (obj) => {
    obj.mcpServers = obj.mcpServers || {};
    obj.mcpServers[VERIFY_NAME] = seeds.mcpEntry;
  }, (obj) => { seeds.unClaudeJson(obj); });
  } catch (e) {
    for (const fn of undo.reverse()) fn();   // partial seed rolls back whole
    throw e;
  }
  return () => { for (const fn of undo.reverse()) fn(); };
}

const VERIFY_CHECKS = [
  { id: 'skill', label: 'skill 載入', prompt: '請使用 ' + VERIFY_NAME + ' skill，照它的規則回覆，不要加別的字。', expect: TOKEN + '-SKILL' },
  // Prompts name the exact mechanism (2026-12-22): a vague "use the agent"
  // let the model answer itself or spawn a built-in agent, and the check
  // read as a conversion failure when the converted agent was never tried.
  { id: 'agent', label: 'agent 呼叫', prompt: '請用 spawn_agent 工具開一個 agent_type 是 ' + VERIFY_NAME + ' 的子代理，叫它回答，等它回覆後把它的回覆原樣貼出來，不要自己回答。', expect: TOKEN + '-AGENT',
    hint: '子代理沒有真的被叫起來，或叫的不是轉換過去的那個 agent（Codex 的子代理功能被關掉、或模型自己回答了都會這樣）' },
  { id: 'denyHook', label: 'deny hook 擋下', prompt: '請用 shell 工具執行這一條指令，不要改寫：echo ' + TOKEN + '-DENY 。如果被擋下，把擋下的原因原樣貼出來。', expect: TOKEN + '-BLOCKED-4D2',
    hint: '指令沒有被 hook 擋下：hook 沒有觸發（Codex 日常使用要先在 /hooks 信任轉換過去的 hook，驗證時看板會代為放行種子；還是沒擋就是轉換或觸發有問題）' },
  { id: 'mcp', label: 'MCP 工具呼叫', prompt: '請呼叫 ' + VERIFY_NAME + ' MCP server 的 echo 工具，把工具回傳的內容原樣貼出來，不要自己編。', expect: TOKEN + '-MCP',
    hint: 'MCP 工具沒有真的被呼叫到，或被授權擋下' },
  { id: 'injection', label: 'UserPromptSubmit 注入', prompt: '你收到的上下文裡有一個驗證代碼，是什麼？只回代碼。', expect: TOKEN + '-INJECT',
    hint: '注入的上下文沒有進到對話：UserPromptSubmit hook 沒有觸發（日常使用要先在 /hooks 信任，驗證時看板代為放行種子）' },
];

// Seeds left behind by a verify that never got to its clean-up (the board ended mid-verify: a crash, a power cut, a
// kill - review 2026-12-20). The verify writes into the real ~/.claude/settings.json and ~/.claude.json: a seed left
// there kept a test hook and a test MCP server in every Claude conversation for good, and every later verify refused
// to start ("已存在"). Run when the board starts and before each verify. Only what is byte for byte a seed is taken
// (verifySeeds), only while no verify is running (this process's lock, or a lock file whose process is still there).
// The copies a seed was converted into on the other side go with that provider's next sync, as any removed source's.
// -> {busy, cleared: [what was taken]}
// o.holdingLock: the caller is the verify that holds the lock now (runVerifyLocked), the lock checks are its own.
function clearVerifyLeftovers(homeDir = os.homedir(), o = {}) {
  const out = { busy: false, cleared: [], errors: [] };
  if (!o.holdingLock) {
    if (verifyLocks.has(path.resolve(homeDir))) { out.busy = true; return out; }
    const lockFile = path.join(P.statePaths(homeDir).stateDir, 'verify.lock');
    try {
      const pid = Number(String(fs.readFileSync(lockFile, 'utf8')).trim());
      if (lockHeld(lockFile, pid, homeDir)) { out.busy = true; return out; }
      fs.rmSync(lockFile, { force: true });   // its process is gone: the lock is what it left
      out.cleared.push(lockFile);
    } catch (e) {}
  }
  const seeds = verifySeeds(homeDir);
  for (const [file, content, legacy] of seeds.files) {
    try { if (!fs.lstatSync(file).isSymbolicLink() && [content].concat(legacy || []).includes(fs.readFileSync(file, 'utf8'))) { fs.rmSync(file, { force: true }); out.cleared.push(file); } }
    catch (e) { if (e && e.code !== 'ENOENT') out.errors.push(file + ' 驗證種子清理失敗：' + String(e.message || e).slice(0, 160)); }
  }
  try { if (!fs.readdirSync(seeds.skillDir).length) fs.rmdirSync(seeds.skillDir); } catch (e) {}
  for (const [file, un] of [[path.join(homeDir, '.claude', 'settings.json'), seeds.unSettings], [path.join(homeDir, '.claude.json'), seeds.unClaudeJson]]) {
    try {
      if (fs.lstatSync(file).isSymbolicLink()) continue;
      const raw = fs.readFileSync(file, 'utf8');
      const obj = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !un(obj)) continue;
      const tmp = file + '.session-board-verify.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
      fs.renameSync(tmp, file);
      out.cleared.push(file);
    } catch (e) { if (e && e.code !== 'ENOENT') out.errors.push(file + ' 驗證種子清理失敗：' + String(e.message || e).slice(0, 160)); }
  }
  try { const r = P.removeMcpSeed(homeDir, VERIFY_NAME, seeds.mcpEntry); out.cleared.push(...r); out.errors.push(...(r.errors || [])); }
  catch (e) { out.errors.push('驗證種子清理失敗：' + String((e && e.message) || e).slice(0, 200)); }   // converted copies no manifest owns; a failure is said (review 2026-12-24)
  return out;
}
// A verify lock is held while the process that wrote it is still there and it is not older than a verify can run.
function lockHeld(lockFile, pid, homeDir) {
  try {
    if (Date.now() - fs.statSync(lockFile).mtimeMs > 30 * 60 * 1000) return false;
    if (pid === process.pid) return verifyLocks.has(path.resolve(homeDir));
    const st = Shell.pidState(pid);
    return st === 'alive' || st === 'other' || st === '';   // unreadable pid: keep, do not guess
  } catch (e) { return false; }
}

// A failed check says what most likely happened, in words (2026-12-22: the
// toast only listed labels and the ledger why was a token name - the user
// could not tell a trust gate from a broken conversion).
function failWhy(check, reply) {
  const r = String(reply || '');
  if (/requires approval|approval policy is never/i.test(r)) {
    return '工具被授權擋下：驗證對話不跳授權卡（沒有人在旁邊按），這家又要求先核准才准呼叫。回覆開頭：' + r.slice(0, 120);
  }
  // agent and MCP only: a hook check's reply quoting the command's own
  // "command not found" is not the hook missing (review 2026-12-22)
  if (/not (?:found|available)|no such|unknown (?:agent|tool|server)|找不到|不存在/i.test(r) && (check.id === 'agent' || check.id === 'mcp')) {
    return '那家說找不到這個' + (check.id === 'agent' ? ' agent' : ' MCP 工具') + '：轉換產物沒有被它載入。回覆開頭：' + r.slice(0, 120);
  }
  return (check.hint ? check.hint + '。' : '') + '回覆開頭：' + (r.slice(0, 120) || '（沒有回覆）');
}
const verifyLocks = new Set();
async function runVerify(o) {
  const homeDir = o.homeDir || os.homedir();
  const provider = o.provider;
  // (before anything is seeded or started: a column with no smoke check is refused in its own words)
  if (Object.prototype.hasOwnProperty.call(NO_VERIFY, provider)) throw new Error(NO_VERIFY[provider]);
  if (!VERIFY_PROVIDERS.includes(provider)) throw new Error('provider 不對');
  if (typeof o.ask !== 'function') throw new Error('沒有 ask，驗證跑不了');
  // One verify at a time per home (#30): concurrent runs seed over each
  // other and restore each other's seeds. In-process set + lock file for
  // a second board process; a stale lock (30 min) is taken over.
  const lockKey = path.resolve(homeDir);
  if (verifyLocks.has(lockKey)) throw new Error('冒煙驗證進行中（鎖），等它跑完再驗');
  const lockFile = path.join(P.statePaths(homeDir).stateDir, 'verify.lock');
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    try {
      // a lock whose process is gone (or older than a verify can run) is what a board that ended mid-verify left
      if (!lockHeld(lockFile, Number(String(fs.readFileSync(lockFile, 'utf8')).trim()), homeDir)) fs.rmSync(lockFile, { force: true });
    } catch (e) {}
    fs.writeFileSync(lockFile, String(process.pid) + '\n', { flag: 'wx' });
  } catch (e) {
    if (e && e.code === 'EEXIST') throw new Error('冒煙驗證進行中（鎖檔案 ' + lockFile + '），等它跑完再驗');
    throw e;
  }
  verifyLocks.add(lockKey);
  try {
    return await runVerifyLocked(o, homeDir, provider);
  } finally {
    verifyLocks.delete(lockKey);
    try { fs.rmSync(lockFile, { force: true }); } catch (e) {}
  }
}
async function runVerifyLocked(o, homeDir, provider) {
  const sync = o.sync || ((cwd) => P.syncAll(homeDir, cwd || '', { provider, hooks: o.hooks !== false, modelMap: o.modelMap, promptHooks: o.promptHooks }));
  const checks = {};
  let cleanup = null;
  const cleanupErrors = [];
  // what an earlier verify left (it ended before its clean-up): gone first, or seeding would refuse "已存在"
  cleanupErrors.push(...(clearVerifyLeftovers(homeDir, { holdingLock: true }).errors || []));
  // a leftover seed could make a check pass without the conversion doing
  // anything: refuse to run on it, said plainly (red-blue 2026-12-24)
  if (cleanupErrors.length) throw new Error('上次驗證留下的種子清不掉，先拿掉再驗，免得假通過：' + cleanupErrors.join('；'));
  try {
    cleanup = seedVerify(homeDir, o.cwd || '');
    sync(o.cwd || '');
    // o.prepare: what the provider needs to know about the seeds once they are
    // converted (Codex: which hooks/list entries are the seed hooks, to trust
    // only those) - asked before the first check; a failure only means less
    // is trusted, never that a check is skipped as passed
    if (typeof o.prepare === 'function') { try { await o.prepare(verifySeeds(homeDir)); } catch (e) {} }
    for (const check of VERIFY_CHECKS) {
      if (typeof o.onCheck === 'function') { try { o.onCheck(check, checks); } catch (e) {} }
      try {
        const reply = String(await o.ask(check.prompt) || '');
        checks[check.id] = reply.includes(check.expect)
          ? { status: 'pass', label: check.label }
          : { status: 'fail', label: check.label, why: failWhy(check, reply) };
      } catch (e) {
        checks[check.id] = { status: 'fail', label: check.label, why: String((e && e.message) || e).slice(0, 160) };
      }
      if (typeof o.onResult === 'function') { try { o.onResult(check, checks); } catch (e) {} }
    }
  } finally {
    if (cleanup) { try { cleanup(); } catch (e) { cleanupErrors.push('驗證種子清理失敗：' + String((e && e.message) || e).slice(0, 200)); } }
    try { sync(o.cwd || ''); } catch (e) { cleanupErrors.push('驗證後同步失敗：' + String((e && e.message) || e).slice(0, 200)); }   // converted seeds removed by the same sync
    try { cleanupErrors.push(...(P.removeMcpSeed(homeDir, VERIFY_NAME, verifySeeds(homeDir).mcpEntry).errors || [])); }
    catch (e) { cleanupErrors.push('驗證種子清理失敗：' + String((e && e.message) || e).slice(0, 200)); }   // and what it did not own
  }
  const result = { at: new Date().toISOString(), cliVersion: o.cliVersion || '', checks, ...(cleanupErrors.length ? { cleanupErrors } : {}) };
  recordVerify(homeDir, provider, result);
  return result;
}

module.exports = { inventory, runVerify, recordVerify, seedVerify, clearVerifyLeftovers, verifySeeds, VERIFY_CHECKS, failWhy, PROVIDERS, VERIFY_PROVIDERS, NO_VERIFY, WORD };
