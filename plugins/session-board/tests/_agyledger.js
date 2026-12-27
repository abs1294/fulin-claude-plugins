'use strict';
// A fake home and a fake project holding one of every kind of Claude asset the ledger has a row for, written for the
// Antigravity column (2026-12-28): tests/assets-antigravity.test.js reads the rows, tests/assets-page.test.js opens the
// page on them. Nothing here is anybody's real setup; the one "key" is FAKESECRET-not-a-real-key.
const fs = require('fs');
const path = require('path');

const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
const encodeProject = (p) => String(p).replace(/[^A-Za-z0-9]/g, '-');   // (lib/memory.js: how Claude names a project's folder)

// trusted: has Claude been told the project folder is trusted (~/.claude.json projects[...].hasTrustDialogAccepted) -
// the one thing the board goes by before it hands Antigravity what a project brings that runs.
function build(home, proj, o = {}) {
  const trusted = o.trusted !== false;
  // ---- personal
  mk(path.join(home, '.claude', 'skills', 'manual', 'SKILL.md'), '---\nname: manual\ndisable-model-invocation: true\nallowed-tools: Bash\n---\nx\n');
  mk(path.join(home, '.claude', 'skills', 'plain', 'SKILL.md'), '---\nname: plain\n---\nx\n');
  mk(path.join(home, '.claude', 'agents', 'reviewer.md'),
    '---\nname: reviewer\nmodel: opus\ntools: Read, Bash(git:*), Task\ndisallowedTools: WebFetch\npermissionMode: plan\nskills: plain\n---\nreview\n');
  mk(path.join(home, '.claude', 'agents', 'browser.md'), '---\nname: browser\n---\nx\n');   // (a built-in agent's name over there)
  mk(path.join(home, '.claude', 'agents', 'quiet.md'), '---\nname: quiet\n---\nx\n');
  mk(path.join(home, '.claude', 'commands', 'ship.md'), '---\ndescription: ship it\nmodel: sonnet\ndisable-model-invocation: true\ncontext: fork\n---\n$ARGUMENTS\n');
  mk(path.join(home, '.claude', 'commands', 'hello.md'), '---\ndescription: hello\n---\nhi\n');
  mk(path.join(home, '.claude', 'keybindings.json'), '{"bindings":[]}');
  mk(path.join(home, '.claude', 'statusline.js'), '// status\n');
  mk(path.join(home, '.claude', 'CLAUDE.md'), '# mine\n' + 'rule line that is long enough to count\n'.repeat(700));   // > 24,000 bytes
  mk(path.join(home, '.claude', 'rules', 'style.md'), 'write short\n');
  mk(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    model: 'opus', env: { BOARD_VAR: '1', CLAUDE_CODE_X: '1' }, channelsEnabled: true,
    statusLine: { type: 'command', command: 'node ~/.claude/statusline.js' },
    permissions: { deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'], allow: ['Read'], defaultMode: 'acceptEdits' },
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo ups' }] }],
      Notification: [{ hooks: [{ type: 'command', command: 'echo note' }] }],
      PostToolUseFailure: [{ hooks: [{ type: 'command', command: 'echo fail' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'agent', prompt: 'is this safe', model: 'haiku' }] }],
      PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo post', statusMessage: 'checking' }] }],
      Stop: [{ hooks: [{ type: 'prompt', prompt: 'done?' }] }, { hooks: [{ type: 'command', command: 'node read-transcript.js' }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'echo end' }] }],
      SubagentStop: [{ hooks: [{ type: 'command', command: 'echo sub' }] }],
      PostCompact: [{ hooks: [{ type: 'command', command: 'echo compact' }] }],
    },
  }));
  // a personal plugin with one of each part
  const root = path.join(home, '.claude', 'plugins', 'cache', 'mkt', 'kit', '1.0');
  mk(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit', channels: [{ name: 'chat', server: 'chat-mcp' }] }));
  mk(path.join(root, 'skills', 'kitskill', 'SKILL.md'), '---\nname: kitskill\n---\nx\n');
  mk(path.join(root, '.lsp.json'), JSON.stringify({ ts: { command: 'typescript-language-server', args: ['--stdio'], extensionToLanguage: { '.ts': 'typescript' } } }));
  mk(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'chat-mcp': { command: 'node', args: ['chat.js'] }, 'kit-mcp': { command: 'node', args: ['srv.js'] } } }));
  mk(path.join(root, 'monitors', 'monitors.json'), JSON.stringify([{ name: 'watch', command: 'tail -f app.log' }]));
  mk(path.join(root, 'bin', 'kit-tool.cmd'), '@echo kit\r\n'); mk(path.join(root, 'bin', 'kit-tool'), '#!/bin/sh\necho kit\n');
  try { fs.chmodSync(path.join(root, 'bin', 'kit-tool'), 0o755); } catch (e) {}
  mk(path.join(root, 'themes', 'pager.json'), JSON.stringify({ name: 'pager', base: 'dark', colors: { text: '#fff', background: '#000' } }));
  // a plugin of the project's, with the parts that run
  const root2 = path.join(home, '.claude', 'plugins', 'cache', 'mkt', 'projkit', '1.0');
  mk(path.join(root2, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'projkit' }));
  mk(path.join(root2, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo projkit' }] }] } }));
  mk(path.join(root2, '.mcp.json'), JSON.stringify({ mcpServers: { 'projkit-mcp': { command: 'node', args: ['p.js'] } } }));
  mk(path.join(root2, '.lsp.json'), JSON.stringify({ py: { command: 'pylsp', extensionToLanguage: { '.py': 'python' } } }));
  mk(path.join(root2, 'monitors', 'monitors.json'), JSON.stringify([{ name: 'pwatch', command: 'tail -f p.log' }]));
  mk(path.join(root2, 'bin', 'ptool.cmd'), '@echo p\r\n'); mk(path.join(root2, 'bin', 'ptool'), '#!/bin/sh\necho p\n');
  try { fs.chmodSync(path.join(root2, 'bin', 'ptool'), 0o755); } catch (e) {}
  mk(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: {
    'kit@mkt': [{ installPath: root, scope: 'user' }],
    'projkit@mkt': [{ installPath: root2, scope: 'project', projectPath: proj }],
  } }));
  mk(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      pw: { command: 'npx', args: ['x'], cwd: '/somewhere', timeout: 5000 },
      shared: { command: 'node', args: ['personal.js'] },
      old: { type: 'sse', url: 'https://example.invalid/sse' },
      login: { type: 'http', url: 'https://example.invalid/mcp', oauth: { clientId: 'x' } },
      keyed: { type: 'http', url: 'https://example.invalid/k', headers: { Authorization: 'Bearer ${AGY_LEDGER_TEST_UNSET_VAR}' } },
      literal: { command: 'node', args: ['s.js'], env: { API_KEY: 'FAKESECRET-not-a-real-key' } },
    },
    projects: { [proj]: { ...(trusted ? { hasTrustDialogAccepted: true } : {}), mcpServers: { local1: { command: 'node' } } } },
  }));
  // what other providers' users wrote by hand
  mk(path.join(home, '.agents', 'skills', 'codexhand', 'SKILL.md'), '---\nname: codexhand\n---\nx\n');
  mk(path.join(home, '.copilot', 'skills', 'cophand', 'SKILL.md'), '---\nname: cophand\n---\nx\n');
  // ---- the project
  mk(path.join(proj, 'CLAUDE.md'), '# proj\n');
  mk(path.join(proj, 'CLAUDE.local.md'), '# local\n');
  mk(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { proj1: { command: 'node', args: ['s.js'] }, shared: { command: 'node', args: ['project.js'] }, nope: { command: 'node' } } }));
  mk(path.join(proj, '.claude', 'settings.json'), JSON.stringify({
    model: 'sonnet', env: { PROJ_VAR: '1' }, disabledMcpjsonServers: ['nope'],
    permissions: { deny: ['Bash(curl:*)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo p' }] }], UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo pu' }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'echo pe' }] }] },
  }));
  mk(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ env: { LOCAL_VAR: '1' }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo l' }] }] } }));
  mk(path.join(proj, '.claude', 'skills', 'ps', 'SKILL.md'), '---\nname: ps\ndisable-model-invocation: true\n---\nx\n');
  mk(path.join(proj, '.claude', 'agents', 'pa.md'), '---\nname: pa\n---\nx\n');
  mk(path.join(proj, '.claude', 'commands', 'pc.md'), '---\ndescription: pc\n---\nx\n');
  mk(path.join(proj, '.claude', 'rules', 'here.md'), 'project rule\n');
  // auto memory of this project: an index and two notes
  const memDir = path.join(home, '.claude', 'projects', encodeProject(path.resolve(proj)), 'memory');
  mk(path.join(memDir, 'MEMORY.md'), '# Memory Index\n\n- [one](one.md) - first\n- [two](two.md) - second\n');
  mk(path.join(memDir, 'one.md'), 'note one\n');
  mk(path.join(memDir, 'two.md'), 'note two\n');
  return { home, proj, root, root2 };
}
// Claude is told the folder is trusted (what pressing "trust this folder" in Claude writes)
function trust(home, proj) {
  const f = path.join(home, '.claude.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.projects = j.projects || {};
  j.projects[proj] = Object.assign({}, j.projects[proj], { hasTrustDialogAccepted: true });
  fs.writeFileSync(f, JSON.stringify(j));
}

module.exports = { build, trust, mk };
