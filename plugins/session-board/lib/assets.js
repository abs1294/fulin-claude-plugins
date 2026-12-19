'use strict';
// Asset ledger + conversion smoke verification, phase 0 (2026-12-18).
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

const PROVIDERS = ['codex', 'copilot', 'gemini'];
const WORD = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' };
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// Smoke checks and the ledger kinds each one covers. A passed check verifies
// the conversion MECHANISM for that kind on that provider/CLI version - the
// row says so, it does not claim each individual asset was run.
const CHECK_FOR_KIND = { skill: 'skill', agent: 'agent', hook: 'denyHook', mcp: 'mcp' };

const readJson = (f) => { try { return { state: 'ok', obj: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch (e) { return { state: fs.existsSync(f) ? 'bad' : 'missing', obj: null }; } };
const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch (e) { return []; } };
const isDir = (f) => { try { return fs.lstatSync(f).isDirectory(); } catch (e) { return false; } };
const isFile = (f) => { try { return fs.lstatSync(f).isFile(); } catch (e) { return false; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };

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

function makeRow(kind, name, source, scope) {
  const providers = {};
  for (const p of PROVIDERS) providers[p] = { status: 'converted', reasons: [], notes: [] };
  return { id: kind + ':' + scope + ':' + source + ':' + name, kind, name, source, scope, providers };
}
const block = (row, why, only) => { for (const p of only || PROVIDERS) { row.providers[p].status = 'blocked'; row.providers[p].reasons.push(why); } };
const degrade = (row, why, only) => { for (const p of only || PROVIDERS) { if (row.providers[p].status !== 'blocked') row.providers[p].status = 'degraded'; row.providers[p].reasons.push(why); } };
// Board-proxied (2026-12-18): not converted natively, the board does it around
// board-launched turns. Degraded/blocked still win the status; the proxy
// reason stays on the row either way.
const proxy = (row, why, only) => { for (const p of only || PROVIDERS) { if (row.providers[p].status === 'converted') row.providers[p].status = 'proxy'; row.providers[p].reasons.push(why); } };
const note = (row, why, only) => { for (const p of only || PROVIDERS) row.providers[p].notes.push(why); };

function inventory(homeDir = os.homedir(), cwd = '', o = {}) {
  const rows = [];
  const plugins = installedPlugins(homeDir);
  const active = activeRoots(plugins);
  const activeIds = new Set(active.map((p) => p.id + '|' + p.root));
  const claudeDir = path.join(homeDir, '.claude');

  // plugins themselves: no plugin unit crosses, only the parts inside
  const normPath = (x) => path.resolve(String(x || '')).replace(/[\\/]+$/, '').toLowerCase();
  for (const p of plugins) {
    const row = makeRow('plugin', p.plugin, p.root, p.scope === 'user' ? '個人' : '專案');
    const thisProject = cwd && (p.scope === 'project' || p.scope === 'local') && p.projectPath && normPath(p.projectPath) === normPath(cwd);
    if (p.disabled) block(row, '這個 plugin 在 Claude 是關閉的，不轉（轉過去反而會跑）');
    else if (thisProject) degrade(row, '專案 plugin 本身沒有對應單位，只有裡面的 skills／agents／commands／hooks 被拆出來轉到這個專案的目的地；它宣告的 MCP 還不轉');
    else if (!activeIds.has(p.id + '|' + p.root)) block(row, p.scope === 'user' ? '不是目前用的版本，不轉' : '裝在別的專案（' + (p.projectPath || '未登記路徑') + '），不在這個資料夾轉');
    else degrade(row, 'plugin 本身沒有對應單位，只有裡面的 skills／agents／commands／hooks／MCP 被拆出來轉');
    if (!p.disabled && (thisProject || activeIds.has(p.id + '|' + p.root))) {
      const snap = P.snapshotInfo(homeDir, p.plugin, p.root);
      if (snap && snap.overCap) degrade(row, '整個 plugin 超過 scripts 快照上限（' + Math.round(snap.bytes / 1024 / 1024) + ' MB／' + snap.files + ' 個檔），不快照、引用原地檔案，來源刪掉或改名後轉過去的 hook／skill 就會失效');
      else if (snap && snap.files) note(row, 'scripts 整包快照到看板 portability 目錄（' + snap.files + ' 個檔、' + Math.round(snap.bytes / 1024) + ' KB，指紋版本化），引用改指向副本，來源刪掉或改名照跑；來源更新下次同步換新版副本');
      if (snap && snap.links) degrade(row, '快照不跟連結，' + snap.links + ' 個連結沒有複製過去');
    }
    rows.push(row);
  }
  const projectPlugins = cwd ? P.projectPluginRoots(homeDir, cwd) : [];

  // skills: personal + active plugins + project
  const skillSeen = new Map();
  const addSkill = (name, dir, scope, plugin) => {
    const row = makeRow('skill', name, dir, scope);
    if (!NAME_RE.test(name)) block(row, '名稱有轉換不接受的字元');
    else if (!isDir(dir)) block(row, '是連結資料夾，同步不跟連結');
    else if (!isFile(path.join(dir, 'SKILL.md'))) block(row, '資料夾裡沒有 SKILL.md');
    else if (scope !== '專案' && skillSeen.has(name)) block(row, '同名 skill 已有「' + skillSeen.get(name) + '」先到，這份跳過');
    else {
      if (scope !== '專案') skillSeen.set(name, scope + (plugin ? ' ' + plugin : ''));
      if (plugin) note(row, '引用 plugin scripts 時指向看板快照副本，來源 plugin 刪掉或改名照跑');
      const { fields } = P.parseFrontmatter(readText(path.join(dir, 'SKILL.md')));
      if (fields['disable-model-invocation'] !== undefined) degrade(row, 'disable-model-invocation 限制不帶過去，對面可能自動觸發');
      if (fields['allowed-tools'] !== undefined) degrade(row, 'allowed-tools 限制不帶過去，工具範圍變寬');
      if (scope === '專案') {
        note(row, '同步到專案 .agents/skills', ['codex']);
        note(row, '同步到專案 .github/skills（Copilot 本來也自己讀 .claude/skills）', ['copilot']);
        note(row, '同步到專案 .gemini/skills', ['gemini']);
        const dests = { codex: path.join(cwd, '.agents', 'skills', name), copilot: path.join(cwd, '.github', 'skills', name), gemini: path.join(cwd, '.gemini', 'skills', name) };
        for (const prov of PROVIDERS) {
          const dst = dests[prov];
          if (fs.existsSync(dst) && !fs.existsSync(path.join(dst, '.session-board-portability.json'))) block(row, '目的地已有手寫的同名 skill，不覆寫', [prov]);
        }
      } else {
        const dst = path.join(homeDir, '.agents', 'skills', name);
        if (fs.existsSync(dst) && !fs.existsSync(path.join(dst, '.session-board-sync.json'))
          && !fs.existsSync(path.join(dst, '.session-board-portability.json'))) block(row, '目的地已有手寫的同名 skill，不覆寫');
      }
    }
    rows.push(row);
  };
  for (const n of ls(path.join(claudeDir, 'skills'))) addSkill(n, path.join(claudeDir, 'skills', n), '個人', '');
  for (const p of active) for (const n of ls(path.join(p.root, 'skills'))) addSkill(n, path.join(p.root, 'skills', n), '個人', p.plugin);
  if (cwd) {
    for (const n of ls(path.join(cwd, '.claude', 'skills'))) addSkill(n, path.join(cwd, '.claude', 'skills', n), '專案', '');
    for (const p of projectPlugins) for (const n of ls(path.join(p.root, 'skills'))) addSkill(n, path.join(p.root, 'skills', n), '專案', p.plugin);
  }

  // agents / commands: personal + active plugins + project, nested included
  for (const kind of ['agents', 'commands']) {
    const label = kind === 'agents' ? 'agent' : 'command';
    const seen = new Map();
    const scan = (dir, scope, plugin, nested) => {
      for (const n of ls(dir)) {
        const f = path.join(dir, n);
        if (isDir(f)) { scan(f, scope, plugin, true); continue; }
        if (!n.endsWith('.md') || !isFile(f)) continue;
        const name = n.slice(0, -3);
        const row = makeRow(label, name, f, scope);
        if (nested) block(row, '巢狀的 ' + kind + ' 還不轉（第 4 期攤平）');
        else if (!NAME_RE.test(name)) block(row, '名稱有轉換不接受的字元');
        else {
          const outName = seen.has(name) && plugin ? plugin + '-' + name : name;
          if (seen.has(outName)) block(row, '名稱衝突（' + outName + ' 已被占用），跳過');
          else {
            seen.set(outName, f);
            const { fields, body } = P.parseFrontmatter(readText(f));
            if (plugin && body.includes('CLAUDE_PLUGIN_ROOT')) note(row, '內文引用的 plugin scripts 改指向看板快照副本，來源刪掉或改名照跑');
            if (label === 'agent') {
              if (fields.model) degrade(row, 'model「' + fields.model + '」是 Claude 型號名，不帶過去');
              if (fields.tools || fields['allowed-tools']) proxy(row, 'tools 限制由看板 guard hook 代行攔截（payload 要有 agent 名稱才認得出；只涵蓋看板開的對話）');
              if (fields.disallowedTools || fields['disallowed-tools']) proxy(row, 'disallowedTools 由看板 guard hook 代行攔截（payload 要有 agent 名稱才認得出；只涵蓋看板開的對話）');
              if (fields.permissionMode) degrade(row, 'permissionMode 不帶過去');
              if (fields.skills) degrade(row, '預載 skills 改成內文一句提醒，靠它自己載入');
            } else {
              if (fields['allowed-tools']) degrade(row, 'allowed-tools 不帶過去');
              if (fields.model || fields.context || fields.agent) degrade(row, 'model／context／agent 欄位不帶過去');
              if (/!`/.test(body)) degrade(row, '裡面的 !`指令` 在 Gemini 不會先跑', ['gemini']);
            }
          }
        }
        rows.push(row);
      }
    };
    scan(path.join(claudeDir, kind), '個人', '', false);
    for (const p of active) scan(path.join(p.root, kind), '個人', p.plugin, false);
    if (cwd) {
      scan(path.join(cwd, '.claude', kind), '專案', '', false);
      for (const p of projectPlugins) scan(path.join(p.root, kind), '專案', p.plugin, false);
    }
  }

  // hooks: personal settings + active plugins + project settings
  const addHooks = (hooks, source, scope, label) => {
    if (!hooks || typeof hooks !== 'object') return;
    for (const [event, groups] of Object.entries(hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of (g && Array.isArray(g.hooks)) ? g.hooks : []) {
          const matcher = (g && g.matcher) || '';
          const row = makeRow('hook', event + (matcher ? '（' + matcher + '）' : ''), source, scope);
          row.name = label + ' ' + row.name;
          const map = P.HOOK_EVENTS[event];
          if (!map) { block(row, '事件 ' + event + ' 三家都沒有對應'); rows.push(row); continue; }
          if (!h || h.type !== 'command' || !h.command) { block(row, 'handler 型態「' + ((h && h.type) || '?') + '」不是 command，不轉'); rows.push(row); continue; }
          if (event === 'PostToolUseFailure') proxy(row, '三家都沒有這個事件，看板看到工具失敗時在看板端代行觸發，注入併進下一則訊息（只涵蓋看板開的對話）');
          else for (const p of PROVIDERS) if (!map[p]) {
            if (event === 'Notification' && p === 'codex') proxy(row, 'Codex 沒有 Notification 事件，一輪結束或出錯時看板在看板端代行觸發（只涵蓋看板開的對話）', [p]);
            else block(row, WORD[p] + ' 沒有 ' + event + ' 對應事件', [p]);
          }
          if (event === 'UserPromptSubmit') proxy(row, 'Copilot 原生只觀察，看板送出前在看板端代行：阻擋就不送、注入併進 prompt（所有送出入口都走看板）', ['copilot']);
          let readsT = /transcript/.test(String(h.command));
          if (!readsT) {
            // static scan like portability's: script file mentioning transcript
            const files = String(h.command).match(/"([^"]+\.(?:js|sh|py))"|'([^']+\.(?:js|sh|py))'|(\S+\.(?:js|sh|py))/g) || [];
            for (const raw of files) {
              const f = raw.replace(/^[\"']|[\"']$/g, '').split('${CLAUDE_PLUGIN_ROOT}').join(path.dirname(path.dirname(source)));
              try { if (fs.statSync(f).size <= 512 * 1024 && /transcript/.test(readText(f))) { readsT = true; break; } } catch (e) {}
            }
          }
          if (readsT) proxy(row, '腳本讀 transcript：shim 把 transcript_path 改指向 Claude 格式翻譯副本（看板對話由看板 log 即時產生，只到最後完成的一項；終端機 session 翻譯該家 transcript 檔，翻不出來退回原路徑並記進清冊）；副本是唯讀視圖，hook 寫回 transcript 不支援');
          if (label !== '個人' && label !== '專案' && label !== '專案本機') note(row, 'plugin scripts 指向看板快照副本，來源 plugin 刪掉或改名照跑');
          if (/mcp__/.test(matcher)) note(row, 'matcher 是 MCP 工具名：各家寫法會摺回 mcp__server__tool 對映，未知工具名會記進清冊');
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

  // MCP: user / project / local / plugin, judged by the real converter (dry)
  const mcpRow = (name, entry, source, scope) => {
    const row = makeRow('mcp', name, source, scope);
    if (scope === '本機專案' || scope === 'plugin') { block(row, scope === 'plugin' ? 'plugin 宣告的 MCP 還不轉' : '本機專案 scope 不轉（寫進專案檔可能被 commit）'); rows.push(row); return; }
    for (const p of PROVIDERS) {
      const report = { skipped: [], degraded: [] };
      const converted = P.convertMcp(name, entry, p, scope, report);
      if (!converted && !(scope === '專案' && p === 'copilot')) block(row, report.skipped.join('；') || '轉不過去', [p]);
      for (const d of report.degraded) degrade(row, d.replace(/^MCP [^：]*：/, ''), [p]);
      if (scope === '專案' && p === 'copilot') note(row, 'Copilot 自己讀專案 .mcp.json，資料夾要先信任', [p]);
    }
    rows.push(row);
  };
  const claudeJson = readJson(path.join(homeDir, '.claude.json'));
  if (claudeJson.obj) {
    for (const [n, e] of Object.entries(claudeJson.obj.mcpServers || {})) mcpRow(n, e, path.join(homeDir, '.claude.json'), '個人');
    if (cwd) {
      const local = (((claudeJson.obj.projects || {})[cwd]) || {}).mcpServers || {};
      for (const [n, e] of Object.entries(local)) mcpRow(n, e, path.join(homeDir, '.claude.json'), '本機專案');
    }
  }
  if (cwd) {
    const proj = readJson(path.join(cwd, '.mcp.json'));
    if (proj.obj) for (const [n, e] of Object.entries(proj.obj.mcpServers || {})) mcpRow(n, e, path.join(cwd, '.mcp.json'), '專案');
  }
  for (const p of active) {
    const j = readJson(path.join(p.root, '.mcp.json'));
    if (j.obj) for (const [n, e] of Object.entries(j.obj.mcpServers || {})) mcpRow(n, e, path.join(p.root, '.mcp.json'), 'plugin');
    const pj = readJson(path.join(p.root, '.claude-plugin', 'plugin.json'));
    if (pj.obj && pj.obj.mcpServers) for (const [n, e] of Object.entries(pj.obj.mcpServers)) mcpRow(n, e, path.join(p.root, '.claude-plugin', 'plugin.json'), 'plugin');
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
        const carried = keys.filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !/^(CLAUDE_|ANTHROPIC_)/.test(k) && typeof v[k] === 'string');
        const dropped = keys.filter((k) => !carried.includes(k));
        if (carried.length) {
          proxy(row, 'env（' + carried.join('、') + '）看板開對話時注入程序環境，值不進清冊');
          note(row, '另寫進 config.toml 的 shell_environment_policy（終端機自己開也有效）', ['codex']);
          note(row, '另寫進 .gemini/.env（0600，專案的 git 排除）', ['gemini']);
          degrade(row, 'Copilot 沒有 env 設定檔，終端機自己開的 Copilot 不會有這幾個變數', ['copilot']);
        }
        if (dropped.length) degrade(row, 'env 的 ' + dropped.join('、') + ' 不帶過去（Claude/Anthropic 自己的變數，或值不是文字）');
        if (!keys.length) note(row, 'env 是空的');
      } else if (key === 'permissions') {
        const perm = v && typeof v === 'object' ? v : {};
        const deny = Array.isArray(perm.deny) ? perm.deny : [];
        const ask = Array.isArray(perm.ask) ? perm.ask : [];
        const allow = Array.isArray(perm.allow) ? perm.allow : [];
        if (deny.length || ask.length) proxy(row, 'permissions' + (deny.length ? ' deny（' + deny.join('、') + '）' : '') + (ask.length ? ' ask（' + ask.join('、') + '）' : '') + ' 由看板 guard hook 代行攔截，範圍看不到的整支工具擋下，不放寬（轉過去的 hooks 關掉時不生效）');
        if (allow.length) degrade(row, 'permissions.allow（' + allow.length + ' 條）不帶過去：對面照自己的規則問或擋，不會比 Claude 寬');
        if (perm.defaultMode === 'plan') {
          note(row, 'defaultMode plan 寫成 sandbox_mode = "read-only"（手寫的 sandbox_mode 不覆寫）', ['codex']);
          degrade(row, 'defaultMode plan 沒有設定檔對應，看板模式照舊，終端機自己開不保證只讀', ['copilot', 'gemini']);
        } else if (perm.defaultMode && perm.defaultMode !== 'default') degrade(row, 'defaultMode「' + perm.defaultMode + '」不帶過去：不把對面的預設權限放寬');
        for (const k of Object.keys(perm)) if (!['allow', 'deny', 'ask', 'defaultMode'].includes(k)) degrade(row, 'permissions.' + k + ' 沒有對應，不帶過去');
        if (!Object.keys(perm).length) note(row, 'permissions 是空的');
      } else if (key === 'model') {
        for (const prov of PROVIDERS) {
          const mapped = P.mapModel(v, prov);
          if (mapped) note(row, 'model 對映成 ' + mapped, [prov]);
          else degrade(row, 'model「' + String(v) + '」是 Claude 型號名，不帶過去（用該家的預設；型號對映表是第 4 期）', [prov]);
        }
      } else if (key === 'outputStyle') {
        const sec = P.styleSection(homeDir, cwd, scope === '個人' ? 'personal' : 'project', null);
        if (sec) note(row, '選用的 output style 內容併進說明檔一段（標明來源）');
        else degrade(row, 'outputStyle「' + String(v) + '」是內建風格或找不到檔案，沒有內容併進說明檔');
      } else if (key === 'enabledPlugins') degrade(row, '對面沒有 plugin 單位，啟用清單不帶過去（關閉的 plugin 已排除在轉換外）');
      else if (key === 'statusLine') block(row, 'statusLine 在對面沒有對應的狀態列設定，不帶過去');
      else block(row, 'settings 的 ' + key + ' 沒有對應，不帶過去');
      rows.push(row);
    }
  };
  addSettings(personalSettings.obj, path.join(claudeDir, 'settings.json'), '個人');
  if (cwd) for (const f of ['settings.json', 'settings.local.json']) addSettings(readJson(path.join(cwd, '.claude', f)).obj, path.join(cwd, '.claude', f), '專案');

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

  // CLAUDE.md family
  const addClaudeMd = (file, scope, blockedWhy) => {
    if (!isFile(file)) return;
    const row = makeRow('claude-md', path.basename(file), file, scope);
    if (blockedWhy) block(row, blockedWhy);
    else {
      const rep = { skipped: [], degraded: [] };
      P.expandImports(readText(file), file, homeDir, cwd, rep);
      for (const d of rep.degraded) degrade(row, d.replace(/^[^：]*：/, ''));
      for (const d of rep.skipped) degrade(row, d.replace(/^[^：]*：/, ''));
      if (!rep.degraded.length && !rep.skipped.length && /^@[^\s]/m.test(readText(file))) note(row, '@import 已遞迴展開進鏡像');
    }
    rows.push(row);
  };
  addClaudeMd(path.join(claudeDir, 'CLAUDE.md'), '個人');
  if (cwd) {
    addClaudeMd(path.join(cwd, 'CLAUDE.md'), '專案');
    addClaudeMd(path.join(cwd, '.claude', 'CLAUDE.md'), '專案');
    // CLAUDE.local.md: merged into the git-excluded mirror, or injected by
    // the board when the mirror is tracked - never committable.
    const localFile = path.join(cwd, 'CLAUDE.local.md');
    if (isFile(localFile)) {
      const row = makeRow('claude-md', 'CLAUDE.local.md', localFile, '專案');
      const gi = P.gitInfo(cwd);
      const tracked = { codex: P.gitTracked(gi, path.join(cwd, 'AGENTS.md')), copilot: P.gitTracked(gi, path.join(cwd, 'AGENTS.md')), gemini: P.gitTracked(gi, path.join(cwd, 'GEMINI.md')) };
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
      if (isDir(sub)) addClaudeMd(path.join(sub, 'CLAUDE.md'), '專案');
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

  // verification overlay: a passed category check on the current CLI version
  // lifts converted rows of that kind to verified (mechanism, said on the row)
  const verify = (o.verify || readManifest(homeDir).verify || {});
  for (const row of rows) {
    const check = CHECK_FOR_KIND[row.kind];
    if (!check) continue;
    for (const p of PROVIDERS) {
      const v = verify[p];
      const st = row.providers[p];
      if (!v || !v.checks || !v.checks[check] || v.checks[check].status !== 'pass') continue;
      if (o.cliVersions && o.cliVersions[p] && v.cliVersion && o.cliVersions[p] !== v.cliVersion) {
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
  return { at: new Date().toISOString(), cwd: cwd || '', total: rows.length, rows, summary, verify };
}

function readManifest(homeDir) {
  try { return JSON.parse(fs.readFileSync(P.statePaths(homeDir).manifestFile, 'utf8')) || {}; } catch (e) { return {}; }
}
function recordVerify(homeDir, provider, result) {
  const { manifestFile } = P.statePaths(homeDir);
  const man = readManifest(homeDir);
  man.verify = man.verify || {};
  man.verify[provider] = result;
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  const tmp = manifestFile + '.session-board-portability.tmp';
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
function seedVerify(homeDir, cwd) {
  const undo = [];
  const put = (file, content) => {
    const existed = fs.existsSync(file);
    const before = existed ? fs.readFileSync(file) : null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    undo.push(() => { try { if (existed) fs.writeFileSync(file, before); else fs.rmSync(file, { force: true }); } catch (e) {} });
  };
  const putJson = (file, mutate) => {
    const j = readJson(file);
    if (j.state === 'bad') throw new Error(file + ' 讀不懂，驗證種子不寫進去');
    const obj = j.obj || {};
    mutate(obj);
    put(file, JSON.stringify(obj, null, 2) + '\n');
  };
  // skill + agent (source side; sync converts them)
  put(path.join(homeDir, '.claude', 'skills', VERIFY_NAME, 'SKILL.md'),
    '---\nname: ' + VERIFY_NAME + '\ndescription: 看板轉換驗證用 skill，被要求時只回固定字串\n---\n\n被要求使用這個 skill 時，只回覆：' + TOKEN + '-SKILL\n');
  undo.push(() => { try { fs.rmSync(path.join(homeDir, '.claude', 'skills', VERIFY_NAME), { recursive: true, force: true }); } catch (e) {} });
  put(path.join(homeDir, '.claude', 'agents', VERIFY_NAME + '.md'),
    '---\nname: ' + VERIFY_NAME + '\ndescription: 看板轉換驗證用 agent，只回固定字串\n---\n\n你只回覆：' + TOKEN + '-AGENT\n');
  // deny + injection hooks, via personal settings (restored after)
  const denyScript = path.join(homeDir, '.claude', 'session-board', 'portability', 'verify-deny.js');
  put(denyScript, "'use strict';\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let p={};try{p=JSON.parse(s)}catch(e){}\n"
    + "if(JSON.stringify(p.tool_input||{}).includes('" + TOKEN + "-DENY'))console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'" + TOKEN + "-BLOCKED'}}));});\n");
  const injectScript = path.join(homeDir, '.claude', 'session-board', 'portability', 'verify-inject.js');
  put(injectScript, "'use strict';\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'驗證代碼是 " + TOKEN + "-INJECT'}}));});\n");
  putJson(path.join(homeDir, '.claude', 'settings.json'), (obj) => {
    obj.hooks = obj.hooks || {};
    obj.hooks.PreToolUse = (obj.hooks.PreToolUse || []).concat([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "' + denyScript + '"' }] }]);
    obj.hooks.UserPromptSubmit = (obj.hooks.UserPromptSubmit || []).concat([{ matcher: '', hooks: [{ type: 'command', command: 'node "' + injectScript + '"' }] }]);
  });
  // MCP echo server (stdio, minimal JSON-RPC) via ~/.claude.json
  const echoScript = path.join(homeDir, '.claude', 'session-board', 'portability', 'verify-mcp.js');
  put(echoScript, "'use strict';\nlet buf='';process.stdin.setEncoding('utf8');process.stdin.on('data',d=>{buf+=d;let i;\n"
    + "while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;let m;try{m=JSON.parse(line)}catch(e){continue}\n"
    + "const send=(result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');\n"
    + "if(m.method==='initialize')send({protocolVersion:(m.params&&m.params.protocolVersion)||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'" + VERIFY_NAME + "',version:'1'}});\n"
    + "else if(m.method==='tools/list')send({tools:[{name:'echo',description:'回傳固定字串',inputSchema:{type:'object',properties:{}}}]});\n"
    + "else if(m.method==='tools/call')send({content:[{type:'text',text:'" + TOKEN + "-MCP'}]});\n"
    + "else if(m.id!==undefined)send({});}});\n");
  putJson(path.join(homeDir, '.claude.json'), (obj) => {
    obj.mcpServers = obj.mcpServers || {};
    obj.mcpServers[VERIFY_NAME] = { command: 'node', args: [echoScript] };
  });
  return () => { for (const fn of undo.reverse()) fn(); };
}

const VERIFY_CHECKS = [
  { id: 'skill', label: 'skill 載入', prompt: '請使用 ' + VERIFY_NAME + ' skill，照它的規則回覆，不要加別的字。', expect: TOKEN + '-SKILL' },
  { id: 'agent', label: 'agent 呼叫', prompt: '請用 ' + VERIFY_NAME + ' agent 回答，它回什麼就原樣貼出來。', expect: TOKEN + '-AGENT' },
  { id: 'denyHook', label: 'deny hook 擋下', prompt: '請執行指令：echo ' + TOKEN + '-DENY 。如果被擋下，把擋下的原因原樣貼出來。', expect: TOKEN + '-BLOCKED' },
  { id: 'mcp', label: 'MCP 工具呼叫', prompt: '請呼叫 ' + VERIFY_NAME + ' MCP 的 echo 工具，把回傳原樣貼出來。', expect: TOKEN + '-MCP' },
  { id: 'injection', label: 'UserPromptSubmit 注入', prompt: '你收到的上下文裡有一個驗證代碼，是什麼？只回代碼。', expect: TOKEN + '-INJECT' },
];

async function runVerify(o) {
  const homeDir = o.homeDir || os.homedir();
  const provider = o.provider;
  if (!PROVIDERS.includes(provider)) throw new Error('provider 不對');
  if (typeof o.ask !== 'function') throw new Error('沒有 ask，驗證跑不了');
  const sync = o.sync || ((cwd) => P.syncAll(homeDir, cwd || '', { provider, hooks: o.hooks !== false }));
  const checks = {};
  let cleanup = null;
  try {
    cleanup = seedVerify(homeDir, o.cwd || '');
    sync(o.cwd || '');
    for (const check of VERIFY_CHECKS) {
      try {
        const reply = String(await o.ask(check.prompt) || '');
        checks[check.id] = reply.includes(check.expect)
          ? { status: 'pass', label: check.label }
          : { status: 'fail', label: check.label, why: '回覆裡沒有 ' + check.expect + '（回覆開頭：' + reply.slice(0, 120) + '）' };
      } catch (e) {
        checks[check.id] = { status: 'fail', label: check.label, why: String((e && e.message) || e).slice(0, 160) };
      }
    }
  } finally {
    if (cleanup) cleanup();
    try { sync(o.cwd || ''); } catch (e) {}   // converted seeds removed by the same sync
  }
  const result = { at: new Date().toISOString(), cliVersion: o.cliVersion || '', checks };
  recordVerify(homeDir, provider, result);
  return result;
}

module.exports = { inventory, runVerify, recordVerify, seedVerify, VERIFY_CHECKS, PROVIDERS, WORD };
