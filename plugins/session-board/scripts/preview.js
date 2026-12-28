#!/usr/bin/env node
'use strict';
// node scripts/preview.js [--port 4323] [--home <folder>]: this folder's board, to look at while changing it.
// It has a home folder of its own (~/.claude/session-board-preview unless given), set before anything of the board is
// loaded: its own board.db, conversations and sessions. It never sees the real board's data or any real session, so it
// cannot write to them or send to them (2026-12-28: a preview on the real data kept waking real conversations). No
// schedules, and nothing is set up on this computer (start at login, keep-alive, notification clicks).
const fs = require('fs'), os = require('os'), path = require('path');
const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : ''; };
const real = os.homedir(), home = path.resolve(arg('--home') || path.join(real, '.claude', 'session-board-preview'));
const same = (a, b) => { const f = (p) => { try { p = fs.realpathSync(p); } catch (e) {} return process.platform === 'linux' ? p : p.toLowerCase(); }; return f(a) === f(b); };
const port = Number(arg('--port') || 4323);
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 4317) { console.error('--port: 1 to 65535, and not 4317 (the real board\'s)'); process.exit(1); }
for (const h of [real, os.userInfo().homedir]) if (same(home, h)) { console.error('--home: not your real home folder - a preview does not run on the real data'); process.exit(1); }
for (const d of ['session-board', 'sessions', 'projects']) fs.mkdirSync(path.join(home, '.claude', d), { recursive: true });
process.env.HOME = home; process.env.USERPROFILE = home;
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'GEMINI_CLI_HOME', 'SESSION_BOARD_OLD_ENV']) delete process.env[k];   // (each points past the home folder)

const { createServer, getToken, HOST, DATA_DIR } = require('../server');
if (!same(path.dirname(path.dirname(DATA_DIR)), home)) { console.error('the preview\'s own home folder was not taken: ' + DATA_DIR); process.exit(1); }
const no = () => ({ ok: false, error: '預覽版不改這台電腦的設定' });
const token = getToken();
const server = createServer(token, port, { noSchedules: true, out: {
  autostart: { isOn: () => false, set: no, refresh: () => {}, startupDir: () => home, NAME: 'preview' },
  Keepalive: { isOn: () => false, set: no, refresh: () => {}, EVERY_MIN: 5 },
  Notify: { register: no, unregister: no, isRegistered: () => false, ownChainPresent: () => false },
} });
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? 'port ' + port + ' is already in use' : String(e)); process.exit(1); });
server.listen(port, HOST, () => console.log('preview (its own data: ' + home + ') on http://' + HOST + ':' + port + '/?t=' + token));
