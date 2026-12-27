'use strict';
// Signing Copilot in from the board (asked 2026-12-27: "Copilot 要補" - adding an account is signing it in, for
// every kind; Codex and Gemini got it in 0.106.15). The sign-in itself is Codex's (lib/codexlogin.js DeviceLogin): this
// file is what differs.
//
// Copilot's device-code sign-in (`copilot login --device-code`), not the browser one: measured 2026-12-27, GitHub
// Copilot CLI 1.0.129, with no terminal it prints one line - "To authenticate, visit https://github.com/login/device
// and enter code XXXX-XXXX" - then "Waiting for authorization...", and waits; the code is typed on that page on any
// device, the phone too, and the sign-in ends by itself. The browser sign-in (`copilot login`) waits on a loopback
// address of this computer, which a phone cannot reach. With another GitHub host set (COPILOT_GH_HOST / GH_HOST,
// read by the CLI itself from the board's own environment) the page is that host's /login/device.
//
// The device-code sign-in also opens that page in the browser of this computer, and copies the code to this
// computer's clipboard, by itself. GitHub's page on signing the CLI in says as much (in its words, not quoted: a
// one-time code is shown and, where the environment allows, copied to the clipboard and a browser opened), and
// measured 2026-12-27, 1.0.129 on Windows, started as it is here: 0.5 s in it starts rundll32.exe and a tab opens (a
// program of that name put first on PATH and in the working directory was not the one started); the clipboard holds
// the code. With CI, SSH_CONNECTION, SSH_CLIENT, SSH_TTY, CODESPACES and REMOTE_CONTAINERS set (one run, all six) it
// did the same, and `copilot login --help` lists no flag that turns it off. So the board cannot stop it and says it
// instead: the page that opens asks for "the code displayed in the app" and shows none, and the person there has to
// be told that the code is on the board and that Copilot copies it (public/index.html, data-cpopens). Codex's does
// neither (measured the same day, codex-cli 0.153.4: nothing started, the clipboard as it was); Gemini's is told
// not to (NO_BROWSER).
//
// Where the sign-in is kept is Copilot's own business: the system credential store. Where there is none it asks, in
// a terminal, before writing the token to a file - the board gives it no terminal, so there the sign-in ends with
// status 1 and what Copilot printed is what the page says (copilot login --help, 1.0.129).
//
// It is given no input to wait on (stdin 'ignore'): a question it would ask in a terminal gets no answer here, so it
// ends rather than wait out the code's 15 minutes (review 2026-12-27; measured 1.0.129: the link and the code are
// printed the same with no input).
//
// The board never sees a password or token. Stopping it: the whole tree, as Codex's (lib/codexlogin.js killTree) -
// on Windows copilot is a .cmd under cmd.exe; off Windows it is started in a group of its own.
const { DeviceLogin, LOGIN_MS } = require('./codexlogin');

const COPILOT = {
  provider: 'copilot', name: 'Copilot', cmd: 'copilot', args: ['login', '--device-code'],
  // "To authenticate, visit https://github.com/login/device and enter code XXXX-XXXX"
  url: /https:\/\/[^\s/]+\/login\/device\S*(?=\s)/,
  code: /enter (?:the )?code:?\s+([A-Z0-9]{4}-[A-Z0-9]{4})(?=[\s.]|$)/i,
  // Copilot's own words for what went wrong: the line that says so, not the ones that gave the code
  skip: /^To authenticate, visit|^Waiting for authorization/i,
  bad: /error|fail|denied|expired|not saved|cannot|could not|unauthori[sz]ed|forbidden|credential/i, last: true,
  group: true, stdin: 'ignore', env: { NO_COLOR: '1' },
};
class CopilotLogin extends DeviceLogin {
  // o: {copilotBin() -> path|null, env() -> the environment to start it in (another GitHub host set there is the one
  //     signed in to), and what DeviceLogin takes}
  constructor(o) { super(COPILOT, Object.assign({}, o, { bin: o.copilotBin })); }
}

module.exports = { CopilotLogin, LOGIN_MS };
