'use strict';
// A port picked by the system (listen 0) for a server a browser or fetch will open. Windows' dynamic port range can be
// moved low (this machine: from 1024, 13977 ports), and then a pick can land on one of the Fetch standard's "bad
// ports" (6665-6669 among them), which Chromium, WebKit and Node's fetch all refuse (net::ERR_UNSAFE_PORT). Such a
// pick is let go and another taken (2026-12-22).
const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526,
  530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190,
  5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
async function freePort(host = '127.0.0.1') {
  for (let i = 0; i < 20; i++) {
    const p = await new Promise((r, j) => { const s = require('net').createServer(); s.on('error', j); s.listen(0, host, () => { const n = s.address().port; s.close(() => r(n)); }); });
    if (!BAD_PORTS.has(p)) return p;
  }
  throw new Error('no usable free port in 20 tries');
}
// server.listen(0) for a server whose port a browser or fetch will use: a bad port is closed and listened again
async function listenUsable(server, host = '127.0.0.1') {
  for (let i = 0; i < 20; i++) {
    await new Promise((r, j) => { server.once('error', j); server.listen(0, host, () => { server.removeListener('error', j); r(); }); });
    if (!BAD_PORTS.has(server.address().port)) return server.address().port;
    await new Promise((r) => server.close(() => r()));
  }
  throw new Error('no usable free port in 20 tries');
}

module.exports = { BAD_PORTS, freePort, listenUsable };
