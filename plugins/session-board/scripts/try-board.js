'use strict';
// node try-board.js <folder>: can the board in that folder be started? Run by server.js restartCheck before the running
// board ends, in a process of its own with an empty home folder. It is really started and has to answer: on a port of its
// own, its timers and schedules off (nothing is asked of a CLI, nothing scheduled is run). start.js is only compiled: run,
// it would start a board. Exit 0: it answered. Exit 1: what went wrong on stderr.
const fs = require('fs'), path = require('path'), net = require('net'), http = require('http');
const HOST = '127.0.0.1';
const bad = (e) => { console.error(String((e && e.stack) || e)); process.exit(1); };
if (require.main === module) {
  process.on('uncaughtException', bad); process.on('unhandledRejection', bad);   // (whatever is thrown, said - not only an Error)
  const root = process.argv[2], js = path.join(root, 'scripts', 'start.js');
  new (require('vm').Script)('(function (exports, require, module, __filename, __dirname) {' + fs.readFileSync(js, 'utf8').replace(/^#!.*/, '') + '\n})', { filename: js });
  const { createServer } = require(path.join(root, 'server.js'));
  const free = net.createServer().on('error', bad).listen(0, HOST, () => {
    const port = free.address().port;
    free.close(() => {
      const s = createServer('0'.repeat(48), port, { noTimers: true, noSchedules: true });
      s.on('error', bad);
      s.listen(port, HOST, () => http.get({ host: HOST, port, path: '/api/ping' }, (r) => {
        let d = ''; r.on('data', (c) => { d += c; });
        r.on('end', () => (/"app":"session-board"/.test(d) ? process.exit(0) : bad(new Error('it answered ' + r.statusCode + ' ' + d.slice(0, 100)))));
      }).on('error', bad));
    });
  });
}
