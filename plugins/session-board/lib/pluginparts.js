'use strict';
// Plugin parts the first phases missed (2026-12-19): LSP servers, monitors,
// workflows, bin/, themes, channels, plugin settings.json, userConfig - plus
// personal/project leftovers (keybindings, .worktreeinclude, the statusLine
// script, plugin data folders). Checked against the providers 2026-12-19:
// Copilot CLI has native LSP (~/.copilot/lsp-config.json, .github/lsp.json)
// and a theme setting (built-in names only); Gemini extensions carry themes
// and user settings in gemini-extension.json; Codex has no LSP client (the
// community route is an MCP bridge) and a tui theme name. So: Copilot LSP
// converts natively, Codex/Gemini LSP crosses through the board's LSP->MCP
// bridge below, monitors/channels are run by the board around board
// conversations, workflows become skills carrying the script, bin/ rides
// PATH injection at spawn, themes convert where a format exists and are
// named where only a built-in name does. Nothing here writes provider
// config itself except through the helpers portability.js calls.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ls = (d) => { try { return fs.readdirSync(d).sort(); } catch (e) { return []; } };
const isDir = (f) => { try { return fs.lstatSync(f).isDirectory(); } catch (e) { return false; } };
const isFile = (f) => { try { return fs.lstatSync(f).isFile(); } catch (e) { return false; } };
const readJson = (f) => { try { return { state: 'ok', obj: JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) }; } catch (e) { return { state: fs.existsSync(f) ? 'bad' : 'missing', obj: null }; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');

// Manifest-declared component paths replace the default folder scan
// (workflows/themes/monitors/outputStyles); lspServers may be a path, a list
// of paths, or the config inline. Paths must stay inside the plugin.
function inside(root, p) {
  const r = path.resolve(root), f = path.resolve(root, String(p || ''));
  if (!(f === r || f.startsWith(r + path.sep))) return '';
  try {   // a symlinked middle component must not escape the plugin
    const rr = fs.realpathSync(r), rf = fs.realpathSync(f);
    if (!(rf === rr || rf.startsWith(rr + path.sep))) return '';
  } catch (e) {}
  return f;
}
function manifestOf(root) {
  const j = readJson(path.join(root, '.claude-plugin', 'plugin.json'));
  return j.obj && typeof j.obj === 'object' ? j.obj : {};
}
function componentFiles(root, declared, defDir, ext, skipped, label) {
  const out = [];
  const addDir = (dir) => {
    try { const rr = fs.realpathSync(root), rd = fs.realpathSync(dir);
      if (!(rd === rr || rd.startsWith(rr + path.sep))) { if (skipped) skipped.push({ name: label + ' 目錄', file: dir, why: '目錄是連結到 plugin 外，不跟出去讀，跳過' }); return; }
    } catch (e) { return; }
    for (const n of ls(dir)) {
    const f = path.join(dir, n);
    if (n.endsWith(ext) && isFile(f)) out.push(f);
    else if (n.endsWith(ext) && skipped) skipped.push({ name: label + ' ' + n, file: f, why: '是連結或不是一般檔案，同步不跟連結，跳過' });
  } };
  if (declared === undefined) { addDir(path.join(root, defDir)); return out; }
  for (const d of Array.isArray(declared) ? declared : [declared]) {
    if (typeof d !== 'string') { if (skipped) skipped.push({ name: label, file: root, why: 'manifest 宣告的路徑不是文字，跳過' }); continue; }
    const f = inside(root, d);
    if (!f) { if (skipped) skipped.push({ name: label + ' ' + d, file: path.join(root, '.claude-plugin', 'plugin.json'), why: 'manifest 宣告的路徑在 plugin 資料夾外（' + d + '），看板不跟出去讀，跳過' }); continue; }
    if (isDir(f)) addDir(f);
    else if (isFile(f)) out.push(f);
    else if (skipped) skipped.push({ name: label + ' ' + d, file: f, why: 'manifest 宣告的路徑不存在或是連結，跳過' });
  }
  return out;
}

// userConfig: declared in plugin.json, values the user entered live in
// settings pluginConfigs (shape varies by Claude version - read
// defensively), sensitive values go to the platform credential store and
// are NOT in any file the board may read: those stay unsubstituted and are
// named, never guessed. Values never appear in reports/ledger.
function userConfigOf(homeDir, plugin, manifest, cwd) {
  const declared = manifest.userConfig && typeof manifest.userConfig === 'object' ? manifest.userConfig : {};
  const values = {};
  for (const f of [path.join(homeDir, '.claude', 'settings.json'), cwd && path.join(cwd, '.claude', 'settings.json'), cwd && path.join(cwd, '.claude', 'settings.local.json')].filter(Boolean)) {
    const j = readJson(f);
    const pc = j.obj && j.obj.pluginConfigs;
    if (!pc || typeof pc !== 'object') continue;
    for (const [id, rec] of Object.entries(pc)) {
      if (!(id === plugin || (plugin && !plugin.includes('@') && String(id).split('@')[0] === plugin && !values._exact)) || !rec || typeof rec !== 'object') continue;
      const opts = rec.options && typeof rec.options === 'object' ? rec.options : rec;
      for (const [k, v] of Object.entries(opts)) if (['string', 'number', 'boolean'].includes(typeof v)) values[k] = String(v);
    }
  }
  const out = [];
  for (const [key, spec] of Object.entries(declared)) {
    const s = spec && typeof spec === 'object' ? spec : {};
    const sensitive = !!s.sensitive;
    out.push({ key, sensitive, hasValue: !sensitive && key in values,
      value: sensitive ? '' : (key in values ? values[key] : (s.default !== undefined ? String(s.default) : '')),
      fromDefault: !(key in values) && s.default !== undefined });
  }
  return out;
}
// ${user_config.KEY} substitution for converted configs (MCP/LSP). Returns
// {text, missing:[keys]} - a sensitive or unset key stays literal and is
// named by the caller, so the failure is visible, not a silent empty.
function substituteUserConfig(text, configs) {
  const missing = [];
  const byKey = new Map((configs || []).map((c) => [c.key, c]));
  const out = String(text || '').replace(/\$\{user_config\.([A-Za-z0-9_]+)\}/g, (m, key) => {
    const c = byKey.get(key);
    if (c && !c.sensitive && c.value !== '') return c.value;
    missing.push(key);
    return m;
  });
  return { text: out, missing: [...new Set(missing)] };
}

// One plugin's missed parts. scope: 'personal' | 'project'.
// Executable judgment is platform-shaped (#36): Windows decides by
// extension (PATHEXT), not Unix mode bits - a .cmd with mode 644 runs, an
// extensionless script with mode 755 does not.
function isExecutable(file, platform) {
  if ((platform || process.platform) === 'win32') {
    return /\.(exe|cmd|bat|com)$/i.test(file);
  }
  try { return (fs.lstatSync(file).mode & 0o111) !== 0; } catch (e) { return false; }
}
function partsOf(homeDir, p, scope, cwd, o) {
  const root = p.root, manifest = manifestOf(root);
  const exp = manifest.experimental && typeof manifest.experimental === 'object' ? manifest.experimental : {};
  const out = { plugin: p.plugin, id: p.id || '', root, scope, manifest,
    lsp: [], monitors: [], workflows: [], bins: [], themes: [], channels: [],
    pluginSettings: null, userConfig: userConfigOf(homeDir, p.id || p.plugin, manifest, scope === 'project' ? cwd : ''), dataDir: '', skipped: [] };
  // LSP: .lsp.json / manifest lspServers (path, list, or inline object)
  const lspDecl = manifest.lspServers;
  const lspMaps = [];
  if (lspDecl && typeof lspDecl === 'object' && !Array.isArray(lspDecl)) lspMaps.push({ file: path.join(root, '.claude-plugin', 'plugin.json'), map: lspDecl });
  else {
    const files = lspDecl === undefined ? [path.join(root, '.lsp.json')]
      : (Array.isArray(lspDecl) ? lspDecl : [lspDecl]).filter((x) => typeof x === 'string').map((x) => {
        const f = inside(root, x);
        if (!f) out.skipped.push({ name: 'LSP ' + x, file: path.join(root, '.claude-plugin', 'plugin.json'), why: 'manifest 宣告的路徑在 plugin 資料夾外，看板不跟出去讀，跳過' });
        return f;
      }).filter(Boolean);
    for (const f of files) {
      const j = readJson(f);
      // lspBad: there but unreadable (not JSON, or not a map of servers) - never "no LSP", which would remove what was
      // converted from it last sync; the converters leave that scope's LSP exactly as it is (2026-12-20 review)
      if (j.obj && typeof j.obj === 'object' && !Array.isArray(j.obj)) lspMaps.push({ file: f, map: j.obj });
      else if (j.state === 'ok') { out.lspBad = true; out.skipped.push({ name: 'LSP ' + path.basename(f), file: f, why: 'LSP 設定檔的形狀讀不懂（不是物件），這次不轉、已轉的不刪' }); }
      else if (lspDecl !== undefined || j.state === 'bad') {
        if (j.state === 'bad') out.lspBad = true;
        out.skipped.push({ name: 'LSP ' + path.basename(f), file: f, why: j.state === 'bad' ? 'LSP 設定檔讀不懂，這次不轉、已轉的不刪' : '宣告的 LSP 設定檔不存在，跳過' });
      }
    }
    if (lspDecl !== undefined && typeof lspDecl !== 'string' && !Array.isArray(lspDecl)) out.lspBad = true;   // null, a number, true: unreadable
    if (Array.isArray(lspDecl)) for (const x of lspDecl) if (typeof x !== 'string') out.skipped.push({ name: 'LSP 宣告', file: path.join(root, '.claude-plugin', 'plugin.json'), why: 'lspServers 裡有不是路徑的項目，跳過' });
  }
  for (const { file, map } of lspMaps) {
    for (const [name, cfg] of Object.entries(map || {})) {
      if (!cfg || typeof cfg !== 'object') { out.skipped.push({ name: 'LSP ' + name, file, why: 'LSP 條目不是物件，跳過' }); continue; }
      if (cfg.args !== undefined && !Array.isArray(cfg.args)) out.skipped.push({ name: 'LSP ' + name, file, why: 'LSP args 不是清單，args 不帶過去' });
      out.lsp.push({ name, file, command: String(cfg.command || ''), args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        env: cfg.env && typeof cfg.env === 'object' ? cfg.env : {},
        extensionToLanguage: cfg.extensionToLanguage && typeof cfg.extensionToLanguage === 'object' ? cfg.extensionToLanguage : {},
        initializationOptions: cfg.initializationOptions, settings: cfg.settings });
    }
  }
  // monitors: monitors/monitors.json, experimental.monitors, or top-level
  // monitors - each a path or an inline array (Claude documents both).
  const monDecl = exp.monitors !== undefined ? exp.monitors : manifest.monitors;
  const monInline = Array.isArray(monDecl) ? monDecl : null;
  if (monInline) for (const m of monInline) {
    if (!m || typeof m !== 'object' || !m.command) { out.skipped.push({ name: 'monitor 條目', file: path.join(root, '.claude-plugin', 'plugin.json'), why: 'monitor 條目沒有 command，跳過' }); continue; }
    out.monitors.push({ name: String(m.name || m.command).slice(0, 60), file: path.join(root, '.claude-plugin', 'plugin.json'),
      command: String(m.command), description: String(m.description || ''), when: String(m.when || '') });
  }
  for (const f of monInline ? [] : componentFiles(root, monDecl, 'monitors', '.json', out.skipped, 'monitor')) {
    const j = readJson(f);
    const list = Array.isArray(j.obj) ? j.obj : (j.obj && Array.isArray(j.obj.monitors) ? j.obj.monitors : null);
    if (!list) { if (j.state === 'bad') out.monitors.push({ name: path.basename(f), file: f, bad: true }); continue; }
    for (const m of list) {
      if (!m || typeof m !== 'object' || !m.command) { out.skipped.push({ name: 'monitor 條目', file: f, why: 'monitor 條目沒有 command，跳過' }); continue; }
      out.monitors.push({ name: String(m.name || m.command).slice(0, 60), file: f, command: String(m.command),
        description: String(m.description || ''), when: String(m.when || '') });
    }
  }
  for (const f of componentFiles(root, manifest.workflows, 'workflows', '.js', out.skipped, 'workflow')) {
    out.workflows.push({ name: path.basename(f, '.js'), file: f });
  }
  // personal/project workflows live beside skills (not plugin-only)
  if (fs.existsSync(path.join(root, 'bin')) && fs.lstatSync(path.join(root, 'bin')).isSymbolicLink()) {
    out.skipped.push({ name: 'bin/ 目錄', file: path.join(root, 'bin'), why: 'bin 目錄是連結，不跟出去、不進 PATH' });
  } else for (const n of ls(path.join(root, 'bin'))) {
    const f = path.join(root, 'bin', n);
    if (isFile(f)) out.bins.push({ name: n, file: f, executable: isExecutable(f, o && o.platform) });
    else out.skipped.push({ name: 'bin/' + n, file: f, why: '是連結或不是一般檔案，同步不跟連結，不進 PATH' });
  }
  for (const f of componentFiles(root, exp.themes, 'themes', '.json', out.skipped, 'theme')) {
    const j = readJson(f);
    out.themes.push({ name: (j.obj && j.obj.name) || path.basename(f, '.json'), file: f, obj: j.obj, bad: j.state === 'bad' });
  }
  if (Array.isArray(manifest.channels)) {
    for (const c of manifest.channels) {
      if (!c || typeof c !== 'object') continue;
      if (!c.server) { out.skipped.push({ name: 'channel ' + String(c.name || ''), file: path.join(root, '.claude-plugin', 'plugin.json'), why: 'channel 宣告沒有 server，跳過' }); continue; }
      out.channels.push({ name: String(c.name || c.server || 'channel'), server: String(c.server || ''),
        file: path.join(root, '.claude-plugin', 'plugin.json'),
        userConfig: c.userConfig && typeof c.userConfig === 'object' ? Object.keys(c.userConfig) : [] });
    }
  }
  const ps = readJson(path.join(root, 'settings.json'));
  if (ps.obj) out.pluginSettings = { file: path.join(root, 'settings.json'), obj: ps.obj };
  else if (ps.state === 'bad') out.pluginSettings = { file: path.join(root, 'settings.json'), bad: true };
  // plugin data folder: ~/.claude/plugins/data/<plugin>[-<marketplace>]/
  const dataBase = path.join(homeDir, '.claude', 'plugins', 'data');
  const dataCands = ls(dataBase).filter((n) => (n === p.plugin || n.startsWith(p.plugin + '-')) && isDir(path.join(dataBase, n)));
  // Exact name wins; a single <plugin>-<marketplace> is unambiguous; several
  // prefixed folders could be another plugin's (kit vs kit-extra) - guessing
  // would share the wrong state, so none is claimed and the ledger says so.
  const mkt = p.id && String(p.id).includes('@') ? String(p.id).split('@')[1] : '';
  const exactMkt = mkt ? p.plugin + '-' + mkt : '';
  if (dataCands.includes(p.plugin)) out.dataDir = path.join(dataBase, p.plugin);
  else if (exactMkt && dataCands.includes(exactMkt)) out.dataDir = path.join(dataBase, exactMkt);
  else if (dataCands.length) out.skipped.push({ name: 'plugin 資料目錄', file: dataBase,
    why: '只有 ' + dataCands.join('、') + ' 這種 ' + p.plugin + '- 開頭的資料目錄，可能是別的 plugin（例如 ' + p.plugin + '-extra）的，分不出就不猜、不共用' });
  return out;
}

// Everything, both scopes. pluginRoots/projectRoots come from portability
// (the same active set conversion reads - a disabled plugin's parts do not
// cross either).
function collect(homeDir, cwd, personalRoots, projectRoots) {
  const plugins = (personalRoots || []).map((p) => partsOf(homeDir, p, 'personal', cwd))
    .concat((projectRoots || []).map((p) => partsOf(homeDir, p, 'project', cwd)));
  const workflows = [];
  const skipped = [];
  const dirOk = (dir, scope, label) => {
    try {
      const base = scope === 'project' ? fs.realpathSync(cwd) : fs.realpathSync(homeDir);
      const rd = fs.realpathSync(dir);
      if (!(rd === base || rd.startsWith(base + path.sep))) {
        skipped.push({ name: label + ' 目錄', file: dir, why: '目錄是連結到範圍外，不跟出去讀，跳過', scope });
        return false;
      }
    } catch (e) { return false; }
    return true;
  };
  const wfDir = (dir, scope) => { if (!dirOk(dir, scope, 'workflow')) return; for (const n of ls(dir)) {
    if (!n.endsWith('.js')) continue;
    if (isFile(path.join(dir, n))) workflows.push({ name: n.slice(0, -3), file: path.join(dir, n), scope, plugin: '' });
    else skipped.push({ name: 'workflow ' + n, file: path.join(dir, n), why: '是連結或不是一般檔案，同步不跟連結，跳過', scope });
  } };
  wfDir(path.join(homeDir, '.claude', 'workflows'), 'personal');
  if (cwd) wfDir(path.join(cwd, '.claude', 'workflows'), 'project');
  const themes = [];
  const thDir = (dir, scope) => {
    if (!dirOk(dir, scope, 'theme')) return;
    for (const n of ls(dir)) {
      if (n.endsWith('.json') && !isFile(path.join(dir, n))) { skipped.push({ name: 'theme ' + n, file: path.join(dir, n), why: '是連結或不是一般檔案，同步不跟連結，跳過', scope }); continue; }
      if (n.endsWith('.json') && isFile(path.join(dir, n))) {
      const f = path.join(dir, n), j = readJson(f);
      themes.push({ name: (j.obj && j.obj.name) || n.slice(0, -5), file: f, obj: j.obj, bad: j.state === 'bad', scope, plugin: '' });
      }
    }
  };
  thDir(path.join(homeDir, '.claude', 'themes'), 'personal');
  if (cwd) thDir(path.join(cwd, '.claude', 'themes'), 'project');
  return { plugins, workflows, themes, skipped };
}

// bin/ folders that should ride PATH for a board-launched turn in cwd.
function binDirs(homeDir, cwd, personalRoots, projectRoots) {
  const dirs = [];
  for (const p of (personalRoots || []).concat(projectRoots || [])) {
    const d = path.join(p.root, 'bin');
    if (isDir(d) && ls(d).some((n) => isFile(path.join(d, n)) && isExecutable(path.join(d, n)))) dirs.push({ dir: d, plugin: p.plugin, root: p.root });
  }
  return dirs;
}

// A workflow script as a skill: the script travels whole, the provider is
// told to orchestrate the same steps with its own subagents. Claude's
// workflow runtime (agent()/parallel()/pipeline() with structured returns)
// has no counterpart on any of the three - that is said in the skill and
// the ledger, not papered over.
function workflowSkill(name, script, plugin, mark) {
  const meta = /name\s*:\s*['"]([^'"]+)['"]/.exec(script);
  const desc = /description\s*:\s*['"]([^'"]+)['"]/.exec(script);
  return '---\nname: ' + name + '\ndescription: ' + JSON.stringify((desc ? desc[1] : 'Claude workflow ' + (meta ? meta[1] : name)) + '（由 Claude workflow 轉換）') + '\n---\n\n'
    + '<!-- ' + mark + ': converted from a Claude workflow script - edit the Claude original, not this file -->\n\n'
    + '這是 Claude Code 的 workflow 腳本' + (plugin ? '（plugin「' + plugin + '」）' : '') + '轉過來的。'
    + '這份腳本是 Claude 的格式（agent()/parallel()/pipeline() 那套），在這裡不能直接跑，請照腳本的步驟用你自己的 subagent／工具逐步執行：'
    + 'agent(prompt) 就是派一個 subagent 做那件事並拿回結果，parallel 是同時派、pipeline 是逐項接力，log/phase 只是進度說明。'
    + '結構化回傳（schema）改成要求 subagent 回 JSON 並自己檢查。\n\n```js\n' + script.replace(/```/g, '` ``') + '\n```\n';
}

// Claude theme -> Gemini extension theme (name + colors). Claude themes are
// {name, base, colors:{...}} with Claude's token names; Gemini wants its
// own keys. Only the overlapping semantic colors map; the rest is named as
// dropped by the caller. Returns null when nothing mappable.
const THEME_MAP = { text: 'Foreground', background: 'Background', accent: 'AccentBlue', error: 'AccentRed',
  success: 'AccentGreen', warning: 'AccentYellow', muted: 'Comment', border: 'DarkGray' };
function geminiTheme(theme) {
  const colors = theme && theme.obj && theme.obj.colors && typeof theme.obj.colors === 'object' ? theme.obj.colors : {};
  const out = { name: String(theme.name || 'claude-theme'), type: theme.obj && theme.obj.base === 'light' ? 'light' : 'dark', colors: {} };
  let dropped = 0;
  for (const [k, v] of Object.entries(colors)) {
    if (THEME_MAP[k] && typeof v === 'string') out.colors[THEME_MAP[k]] = v;
    else dropped++;
  }
  return Object.keys(out.colors).length ? { theme: out, dropped } : null;
}

// The LSP->MCP bridge, emitted beside the shim and registered as an MCP
// server for Codex/Gemini (no native LSP client on either). One bridge per
// language server; the spec (command/args/env/extensions) is a 0600 file
// in the state folder, like the MCP proxy specs. Tools: diagnostics,
// definition, references, hover, document_symbols. The LSP server is
// spawned lazily on first tool call and dies with the bridge (stdin EOF).
const LSP_BRIDGE_SOURCE = `'use strict';
// session-board-portability: LSP -> MCP bridge (generated - do not edit).
// Codex/Gemini have no LSP client; this exposes one Claude-declared language
// server as MCP tools. Spec file path is argv[2] (0600, board-written).
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
let spec = {};
try { spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); } catch (e) {}
let lsp = null, lspReady = null, buf = Buffer.alloc(0), nextId = 1;
const openedAt = new Map();
const pending = new Map(), diags = new Map(), opened = new Set();
function sendLsp(msg) {
  const body = JSON.stringify(msg);
  lsp.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    sendLsp({ jsonrpc: '2.0', id, method, params });
    setTimeout(() => { if (pending.delete(id)) reject(new Error(method + ' 逾時')); }, 30000).unref();
  });
}
function notify(method, params) { sendLsp({ jsonrpc: '2.0', method, params }); }
async function ensureLsp() {
  if (lspReady) return lspReady;
  lspReady = startLsp();
  try { await lspReady; } catch (e) { const dead = lsp; lspReady = null; lsp = null; try { if (dead) dead.kill('SIGKILL'); } catch (x) {} throw e; }
}
async function startLsp() {
  lsp = spawn(spec.command, spec.args || [], { cwd: spec.cwd || process.cwd(),
    env: Object.assign({}, process.env, spec.env || {}), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const spawnError = new Promise((_, reject) => lsp.once('error', reject));
  lsp.stderr.on('data', () => {});   // drain: a chatty server must not fill the pipe
  lsp.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const head = buf.indexOf('\\r\\n\\r\\n');
      if (head < 0) return;
      const m = /Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, head).toString());
      if (!m) { buf = buf.slice(head + 4); continue; }
      const len = Number(m[1]);
      if (buf.length < head + 4 + len) return;
      const body = buf.slice(head + 4, head + 4 + len).toString();
      buf = buf.slice(head + 4 + len);
      let msg; try { msg = JSON.parse(body); } catch (e) { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'LSP error')); else p.resolve(msg.result);
      } else if (msg.method === 'textDocument/publishDiagnostics' && msg.params) {
        diags.set(msg.params.uri, msg.params.diagnostics || []);
      } else if (msg.id !== undefined && msg.method) {
        sendLsp({ jsonrpc: '2.0', id: msg.id, result: null });   // server->client requests: answer null, never hang it
      }
    }
  });
  lsp.on('exit', () => { lsp = null; lspReady = null; opened.clear(); openedAt.clear();
    for (const p of pending.values()) p.reject(new Error('language server 結束了'));
    pending.clear(); });
  await Promise.race([spawnError, request('initialize', { processId: process.pid,
    rootUri: require('url').pathToFileURL(spec.cwd || process.cwd()).href,
    capabilities: { textDocument: { publishDiagnostics: {}, definition: {}, references: {}, hover: {}, documentSymbol: {} } },
    initializationOptions: spec.initializationOptions || undefined })]);
  notify('initialized', {});
  if (spec.settings) notify('workspace/didChangeConfiguration', { settings: spec.settings });
}
const uriOf = (f) => require('url').pathToFileURL(path.resolve(f)).href;
function langOf(f) {
  const ext = path.extname(f);
  return (spec.extensionToLanguage || {})[ext] || ext.slice(1) || 'plaintext';
}
async function openFile(f) {
  // Only files under the workspace: the bridge is a tool the model calls,
  // and an unrestricted path is an arbitrary-file read channel in plan mode.
  const root = fs.realpathSync(spec.cwd || process.cwd());
  const abs = fs.realpathSync(f);   // symlink out of the workspace is out
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('檔案不在工作區裡，LSP 橋不讀：' + abs);
  await ensureLsp();
  const uri = uriOf(abs);
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error('不是一般檔案，LSP 橋不讀：' + abs);
  if (st.size > 4 * 1024 * 1024) throw new Error('檔案太大（' + st.size + ' bytes），LSP 橋不讀');
  if (!opened.has(uri)) {
    opened.add(uri); openedAt.set(uri, st.mtimeMs);
    notify('textDocument/didOpen', { textDocument: { uri, languageId: langOf(abs), version: 1,
      text: fs.readFileSync(abs, 'utf8') } });
  } else if (openedAt.get(uri) !== st.mtimeMs) {
    openedAt.set(uri, st.mtimeMs);
    notify('textDocument/didChange', { textDocument: { uri, version: Date.now() },
      contentChanges: [{ text: fs.readFileSync(abs, 'utf8') }] });
    diags.delete(uri);
  }
  return uri;
}
const pos = (a) => ({ line: Math.max(0, (a.line || 1) - 1), character: Math.max(0, (a.character || 1) - 1) });
const TOOLS = [
  { name: 'diagnostics', description: 'LSP diagnostics for a file', inputSchema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] } },
  { name: 'definition', description: 'Go to definition (1-based line/character)', inputSchema: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'number' }, character: { type: 'number' } }, required: ['file', 'line', 'character'] } },
  { name: 'references', description: 'Find references (1-based line/character)', inputSchema: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'number' }, character: { type: 'number' } }, required: ['file', 'line', 'character'] } },
  { name: 'hover', description: 'Hover info (1-based line/character)', inputSchema: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'number' }, character: { type: 'number' } }, required: ['file', 'line', 'character'] } },
  { name: 'document_symbols', description: 'Symbols in a file', inputSchema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] } },
];
async function callTool(name, a) {
  const uri = await openFile(a.file);
  if (name === 'diagnostics') {
    for (let n = 0; n < 40 && !diags.has(uri); n++) await new Promise((r) => setTimeout(r, 100));
    if (!diags.has(uri)) return { diagnostics: [], note: 'language server 還沒回診斷（等了 4 秒），不代表沒問題' };
    return diags.get(uri);
  }
  if (name === 'document_symbols') return request('textDocument/documentSymbol', { textDocument: { uri } });
  const method = { definition: 'textDocument/definition', references: 'textDocument/references', hover: 'textDocument/hover' }[name];
  const params = { textDocument: { uri }, position: pos(a) };
  if (name === 'references') params.context = { includeDeclaration: true };
  return request(method, params);
}
let inBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  inBuf += d;
  let i;
  while ((i = inBuf.indexOf('\\n')) >= 0) {
    const line = inBuf.slice(0, i); inBuf = inBuf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch (e) { continue; }
    const send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'initialize') send({ protocolVersion: (m.params && m.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name: 'session-board-lsp-' + (spec.name || 'lsp'), version: '1' } });
    else if (m.method === 'tools/list') send({ tools: TOOLS });
    else if (m.method === 'tools/call') {
      callTool(m.params.name, m.params.arguments || {}).then(
        (r) => send({ content: [{ type: 'text', text: JSON.stringify(r, null, 2).slice(0, 20000) }] }),
        (e) => send({ content: [{ type: 'text', text: 'LSP 失敗：' + String(e.message || e) }], isError: true }));
    } else if (m.id !== undefined) send({});
  }
});
process.stdin.on('end', () => { try { if (lsp) lsp.kill(); } catch (e) {} process.exit(0); });
`;

module.exports = { isExecutable, collect, partsOf, binDirs, workflowSkill, geminiTheme, substituteUserConfig,
  userConfigOf, manifestOf, LSP_BRIDGE_SOURCE, sha1 };
