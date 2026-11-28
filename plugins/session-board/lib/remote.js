'use strict';
// Reaching the board from another computer of yours, through Tailscale.
//
// The board is a page that can do anything on this computer as you (start Claude conversations, run "!" commands,
// read your mail), so it is never put on an ordinary network. When this is switched on (the setting remoteTailscale),
// it listens on ONE more address: this computer's Tailscale address (100.x). Nothing on the office or home network
// reaches that address; only devices in your Tailscale network do, and Tailscale encrypts the connection end to end.
//
// On top of that every request that comes in that way is checked against who sent it: Tailscale is asked which device
// the address belongs to (`tailscale status --json`), and only devices signed in to the SAME account as this computer
// are let through. That is the device check asked for - by the device's key, which cannot be copied the way a network
// card's MAC address can (a MAC is sent in the clear to everyone on the network, and is gone after the first router).
// The board's key is still needed as well.
const { execFile } = require('child_process');
const fs = require('fs');

const EXE_CANDIDATES = ['C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe', '/usr/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
function exe() { for (const p of EXE_CANDIDATES) { try { if (fs.statSync(p).isFile()) return p; } catch (e) {} } return 'tailscale'; }

function statusJson(run) {
  return new Promise((resolve) => {
    (run || execFile)(exe(), ['status', '--json'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout || ''))); } catch (e) { resolve(null); }
    });
  });
}

// -> {ok, ip, name, user, devices: [{name, ip, online, mine}]} or {ok: false, why}
async function info(run) {
  const j = await statusJson(run);
  if (!j || !j.Self) return { ok: false, why: '這台電腦找不到 Tailscale，或它沒有在執行' };
  if (j.BackendState && j.BackendState !== 'Running') return { ok: false, why: j.BackendState === 'NeedsLogin' ? 'Tailscale 還沒登入' : 'Tailscale 的狀態是 ' + j.BackendState };
  const v4 = (ips) => (ips || []).find((x) => /^100\./.test(x)) || '';
  const me = j.Self.UserID;
  const login = (id) => { const u = j.User && (j.User[id] || j.User[String(id)]); return u ? u.LoginName : ''; };
  return {
    ok: true, ip: v4(j.Self.TailscaleIPs), name: String(j.Self.DNSName || j.Self.HostName || '').replace(/\.$/, ''), user: login(me),
    devices: Object.values(j.Peer || {}).map((p) => ({ name: p.HostName, ip: v4(p.TailscaleIPs), online: !!p.Online, mine: p.UserID === me, os: p.OS || '' })),
  };
}

// Is a request from this address let in? Loopback always (this computer). Anything else: only an address Tailscale
// says belongs to a device of the same account. Asked of Tailscale at most every 20 seconds.
class Gate {
  constructor(o = {}) { this.run = o.run; this.at = 0; this.ok = new Set(); this.busy = null; }
  async refresh() {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const i = await info(this.run);
      const ok = new Set();
      if (i.ok) { if (i.ip) ok.add(i.ip); for (const d of i.devices) if (d.mine && d.ip) ok.add(d.ip); }
      this.ok = ok; this.at = Date.now(); this.info = i; this.busy = null;
    })();
    return this.busy;
  }
  async allows(addr) {
    const a = String(addr || '').replace(/^::ffff:/, '');
    if (a === '127.0.0.1' || a === '::1') return true;
    if (!/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(a)) return false;   // not a Tailscale address (100.64.0.0/10)
    if (Date.now() - this.at > 20000 || (!this.ok.has(a) && Date.now() - this.at > 3000)) await this.refresh();
    return this.ok.has(a);
  }
}

// The https address `tailscale serve` gives the board (a phone's browser lets only an https page use the microphone),
// or '' when none is set up. Read from `tailscale serve status --json` (shape measured 2026-11-19:
// {TCP: {"443": {HTTPS: true}}, Web: {"name.ts.net:443": {Handlers: {"/": {Proxy: "http://127.0.0.1:4317"}}}}}).
function servedUrl(port, run) {
  return new Promise((resolve) => {
    (run || execFile)(exe(), ['serve', 'status', '--json'], { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, stdout) => {
      let j; try { j = JSON.parse(String(stdout || '') || '{}'); } catch (e) { return resolve(''); }
      for (const [hp, w] of Object.entries((j && j.Web) || {})) {
        const h = w && w.Handlers && w.Handlers['/'];
        const m = h && /^https?:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/.exec(String(h.Proxy || ''));
        if (!m || Number(m[2]) !== Number(port)) continue;
        const [name, p] = hp.split(':');
        if (j.TCP && j.TCP[p] && j.TCP[p].HTTPS) return resolve('https://' + name + (p === '443' ? '' : ':' + p) + '/');
      }
      resolve('');
    });
  });
}

// The https address for the board, set up by the board itself (asked 2026-11-28: the phone's app had been added from
// the http address the settings handed out - no offline page, no notifications on an iPhone without https - "that is
// your problem"): `tailscale serve --bg --https=443 http://127.0.0.1:<port>` - inside your tailnet only, never Funnel.
// Not when port 443 already passes something else on (yours, left as it is). -> {ok, url} or {ok: false, error}
function serveHttps(port, run) {
  const go = (args) => new Promise((resolve) => (run || execFile)(exe(), args, { windowsHide: true, timeout: 20000, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ err, out: String(stdout || ''), errText: String(stderr || '') })));
  return (async () => {
    // one there already, on any https port: that one (not a second, on 443, nobody asked for)
    const have = await servedUrl(port, run);
    if (have) return { ok: true, url: have };
    // what is set up now, known for certain before anything is changed (review 2026-11-28: a status that failed or did
    // not read was taken for "nothing set up", and 443 set over whatever it had)
    const st = await go(['serve', 'status', '--json']);
    if (st.err) return { ok: false, error: '讀不到這台電腦的 Tailscale 設定（' + (st.errText.trim().split(/\r?\n/).pop() || '找不到 Tailscale，或它沒有在執行').slice(0, 160) + '），看板不動它' };
    let j; try { j = st.out.trim() ? JSON.parse(st.out) : {}; } catch (e) { j = null; }
    if (!j || typeof j !== 'object') return { ok: false, error: '看不懂這台電腦的 Tailscale 設定，看板不動它' };
    const tcp = (j.TCP || {})['443'];
    for (const [hp, w] of Object.entries(j.Web || {})) {
      if (!/:443$/.test(hp)) continue;
      const h = w && w.Handlers && w.Handlers['/'];
      const m = h && /^https?:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/.exec(String(h.Proxy || ''));
      if (!(m && Number(m[2]) === Number(port))) return { ok: false, error: '這台電腦的 Tailscale 443 已經轉給別的東西（' + String((h && h.Proxy) || '其他設定') + '），看板不動它' };
    }
    if (tcp && !tcp.HTTPS) return { ok: false, error: '這台電腦的 Tailscale 443 已經用在別的轉送上，看板不動它' };
    const r = await go(['serve', '--bg', '--https=443', 'http://127.0.0.1:' + port]);
    if (r.err) return { ok: false, error: 'Tailscale 沒有設好：' + (r.errText + r.out).trim().split(/\r?\n/).pop().slice(0, 160) };
    const url = await servedUrl(port, run);
    return url ? { ok: true, url } : { ok: false, error: 'Tailscale 說設好了，但查不到 https 網址（這個帳號可能還沒開 HTTPS 憑證：Tailscale 管理頁 DNS → HTTPS Certificates）' };
  })();
}

module.exports = { info, Gate, exe, servedUrl, serveHttps };
