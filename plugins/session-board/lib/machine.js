'use strict';
// How hard this computer is working - its processor and its memory as a whole - and a notice when either stays over the
// point you set (asked 2026-11-25; the Task Manager, left open for this, costs more than it tells).
//
//   looking      every five seconds, with what Node itself has (os.cpus, os.freemem): about 0.2 ms each time. On a Mac free
//                memory is not what is left over (the system keeps files in it), so there it is what vm_stat counts, every 15 s.
//   telling      over the point for a while (memory a minute, processor two): a notice in the bell and a notification, with
//                who uses most of it. Who it is is only asked then (about two seconds, once), or when you press for it.
//   nearly full  memory at 95 or more for a quarter of a minute: told again, as urgent, also when it was told before (asked
//                2026-11-25: 快爆了要跟我說 - once told at 85, it went on to 98 in silence). At most every ten minutes.
//   not again    「這次不再提示」(asked 2026-11-25): nothing more is said of it - nearly full neither - until it has eased; kept
//                over a restart of the board. Taken back on the settings page, or by turning the telling off and on.
//   kept true    while a notice is open its words are written again every minute, who uses most every two (asked 2026-12-25:
//                half an hour later it still said 「已經 2 分鐘」 and named a program long done). The same notice: not told anew.
//   over         back under the point for a quarter of a minute (a Mac's memory, read every 15 s: two readings): the notice is closed, and
//                nothing is said of it (asked 2026-12-26). Not told again within half an hour of the
//                last time - or of when a 「這次不再提示」 ended by itself - and not while the same one has not eased.
//
// Nothing is written but the notices (lib/notices.js) and when each was last told, and for how long it was over (the setting machineState).
const os = require('os');
const { ownTitle } = require('./sessions');

const EVERY = 5000, HOLD = { ram: 60000, cpu: 120000 }, EASE = 60000, EASE_BY = 5, AGAIN = 30 * 60000, RAM_EVERY_MAC = 15000, FULL = 95, FULL_HOLD = 15000, FULL_AGAIN = 10 * 60000, SLEPT = 5 * 60000, REWRITE = 60000, WHO_EVERY = 2 * 60000, WHO_OLD = 10 * 60000, BACK = 15000;
const DEFAULTS = { on: true, ram: 85, cpu: 85 };
const okPct = (v) => Number.isInteger(v) && v >= 50 && v <= 99;

// Processor time of all cores together since the last look. -> percent, or null the first time
function cpuPct(was, now) {
  if (!was) return null;
  let idle = 0, all = 0;
  for (const k of ['user', 'nice', 'sys', 'idle', 'irq']) { const d = now[k] - was[k]; all += d; if (k === 'idle') idle = d; }
  return all > 0 ? Math.max(0, Math.min(100, (1 - idle / all) * 100)) : null;
}
const sumCpu = (cpus) => cpus.reduce((a, c) => { for (const k in c.times) a[k] = (a[k] || 0) + c.times[k]; return a; }, { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 });

const NAMES = new Map(Object.entries({ chrome: 'Chrome', msedge: 'Edge', msedgewebview2: 'Edge WebView', firefox: 'Firefox', code: 'VS Code', 'ms-teams': 'Teams', explorer: '檔案總管', 'memory compression': '記憶體壓縮（系統）',
  vmmem: 'WSL／虛擬機', vmmemwsl: 'WSL', dwm: '桌面視窗（系統）', msmpeng: 'Windows 防毒', devenv: 'Visual Studio', winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', outlook: 'Outlook', taskmgr: '工作管理員', system: 'System' }));
const nice = (n) => { const b = String(n || '').replace(/\.exe$/i, ''); return NAMES.get(b.toLowerCase()) || b; };

// The processes put together: those of one conversation (the claude process and all it started), the board's own, and the
// rest by program. procs: [{pid, ppid, name, mem, cpu (percent of the whole computer), at}]; sessions: [{sessionId, title, pid}]
// -> [{key, name, sessionId, mem, cpu, n}]
function group(procs, sessions, own, slack = 0) {
  const by = new Map(procs.map((p) => [p.pid, p])), root = new Map((sessions || []).filter((s) => s.pid > 0).map((s) => [s.pid, s]));
  const out = new Map();
  for (const p of procs) {
    let g = null, x = p;
    for (let i = 0; x && i < 40; i++) {
      const s = root.get(x.pid);
      if (s) { g = { key: 's:' + s.sessionId, name: '對話「' + String(ownTitle(s) || s.sessionId.slice(0, 8)).slice(0, 30) + '」', sessionId: s.sessionId }; break; }
      if (x.pid === own) { g = { key: 'board', name: '看板', sessionId: '' }; break; }
      const up = by.get(x.ppid);
      // (a parent that started after its child is another process, given the number of the one that ended)
      x = up && up !== x && !(up.at && x.at && up.at > x.at + slack) ? up : null;
    }
    if (!g) g = { key: 'p:' + String(p.name).toLowerCase(), name: nice(p.name), sessionId: '' };
    const o = out.get(g.key) || Object.assign({ mem: 0, cpu: 0, n: 0 }, g);
    o.mem += p.mem || 0; o.cpu += p.cpu || 0; o.n++; out.set(g.key, o);
  }
  return [...out.values()];
}

// scripts/top-procs.ps1 -> procs
function fromWindows(line, cores) {
  const j = JSON.parse(Buffer.from(String(line), 'base64').toString('utf8'));
  const whole = j.ms * 10000 * cores;   // 100 ns of processor there was meanwhile
  return j.a.filter((r) => r[0] !== 0).map((r) => { const end = j.b[String(r[0])]; return { pid: r[0], ppid: r[1], name: r[2], mem: r[3], cpu: end >= r[4] && whole > 0 ? ((end - r[4]) / whole) * 100 : 0, at: r[5] || 0 }; });
}
// ps -axo pid=,ppid=,rss=,%cpu=,etime=,comm= (a Mac): memory in KB, %cpu of one core, how long it has run ([[days-]hours:]min:sec)
function fromPs(text, cores, now = Date.now()) {
  const ran = (e) => { const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(e); return m ? now - (((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600 + +m[3] * 60 + +m[4]) * 1000 : 0; };
  return String(text).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+([\d:-]+)\s+(.+?)\s*$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: +m[1], ppid: +m[2], name: m[6].replace(/^.*\//, ''), mem: +m[3] * 1024, cpu: parseFloat(m[4].replace(',', '.')) / cores, at: ran(m[5]) }));
}
// vm_stat (a Mac): what Activity Monitor calls memory used - the apps' own, wired, compressed. -> bytes, or 0
function vmUsed(text) {
  const page = Number((/page size of (\d+) bytes/.exec(text) || [])[1]) || 0, n = (k) => Number((new RegExp(k + ':\\s+(\\d+)').exec(text) || [])[1]) || 0;
  const apps = n('Anonymous pages') - n('Pages purgeable');
  return page && apps > 0 ? (apps + n('Pages wired down') + n('Pages occupied by compressor')) * page : 0;
}

const gb = (b) => (b / 1073741824 >= 10 ? Math.round(b / 1073741824) : Math.round(b / 107374182.4) / 10) + ' GB';
const FULL_WORD = '記憶體快滿了';
const isFull = (n) => n.kind === 'machine' && n.title.startsWith(FULL_WORD);
const WORD = { ram: '記憶體', cpu: 'CPU ' };

// ops: settings() -> {on, ram, cpu}; os (a stand-in), vm() -> vm_stat's text (a Mac; a promise), procs() -> procs (a promise),
// sessions(), own (the board's pid), notices {open, update, close, isOpen, list}, tell(title, text), recall(), remember(state)
class Machine {
  constructor(ops) {
    this.ops = ops; this.os = ops.os || os; this.was = null; this.ram = null; this.cpu = null; this.ramAt = 0; this.vmBusy = false; this.top = null; this.asking = null;
    const st = (ops.recall && ops.recall()) || {};
    // a notice still open from before the board was restarted: it is closed when it eases, as if it had been told now
    this.st = Object.fromEntries(['ram', 'cpu'].map((k) => [k, { mute: !!(st.mute && st.mute[k]), again: false, since: 0, under: 0, fullSince: 0, fullUnder: 0, full: k === 'ram' && !!(ops.notices && ops.notices.list && ops.notices.list().some(isFull)), fullTold: k === 'ram' ? Number(st.full) || 0 : 0, told: Number(st[k]) || 0, from: 0, over: Number(st.over && st.over[k]) || 0, wrote: 0, writing: false, whoAt: 0, who: null, on: !!(ops.notices && ops.notices.isOpen && ops.notices.isOpen('machine:' + k)), busy: false }]));
  }
  settings() { const v = (this.ops.settings && this.ops.settings()) || {}; return { on: v.on !== false, ram: okPct(v.ram) ? v.ram : DEFAULTS.ram, cpu: okPct(v.cpu) ? v.cpu : DEFAULTS.cpu }; }
  // what the page shows: the last look
  now() { const t = this.os.totalmem(), s = this.settings(); return { ram: this.ram == null ? null : Math.round(this.ram), cpu: this.cpu == null ? null : Math.round(this.cpu), total: t, left: this.ram == null ? null : Math.round(t * (1 - this.ram / 100)), cores: this.cores(), alert: s, over: ['ram', 'cpu'].filter((k) => this.st[k].on), muted: ['ram', 'cpu'].filter((k) => this.st[k].mute),
    told: this.ops.notices.list ? this.ops.notices.list().filter((n) => n.kind === 'machine').map((n) => ({ id: n.id, k: n.key.split(':')[1], title: n.title, text: n.text, full: isFull(n) })) : [] }; }
  cores() { return this.n || (this.n = Math.max(1, this.os.cpus().length)); }

  look(now = Date.now()) {
    const c = sumCpu(this.os.cpus()), p = cpuPct(this.was, c); this.was = c; if (p != null) this.cpu = p;
    if (!this.ops.vm) { const t = this.os.totalmem(); if (t > 0) this.ram = (1 - this.os.freemem() / t) * 100; return; }
    if (this.vmBusy || now - this.ramAt < RAM_EVERY_MAC) return;
    this.vmBusy = true; this.ramAt = now;
    Promise.resolve().then(() => this.ops.vm()).then((x) => { const u = vmUsed(x); if (u) this.ram = Math.min(100, (u / this.os.totalmem()) * 100); }).catch(() => {}).then(() => { this.vmBusy = false; });
  }

  tick(now = Date.now()) {
    // the computer slept (or the board was held up): what was counted before is not what was seen
    if (this.last && (now - this.last > 6 * EVERY || now < this.last)) for (const k of ['ram', 'cpu']) {
      Object.assign(this.st[k], { since: 0, under: 0, fullSince: 0, fullUnder: 0, again: this.st[k].again || (this.st[k].full && now - this.last > SLEPT) });   // (still full when it wakes: said again)
      const x = this.st[k]; if (x.from) x.from += now - this.last;   // (nor is it time it was over)
      if (now < this.last) x.wrote = x.whoAt = 0;   // (the clock was put back: written again at once, not when it has caught up)
    }
    this.last = now;
    this.look(now);
    const s = this.settings(), jobs = [];
    for (const k of ['ram', 'cpu']) {
      const x = this.st[k], v = this[k];
      if (!s.on) { if (x.on) { this.ops.notices.close('machine:' + k, 'machine off'); x.on = false; } Object.assign(x, { since: 0, under: 0, fullSince: 0, fullUnder: 0, full: false, again: false, told: 0, fullTold: 0 }); if (x.mute) this.mute(k, false); continue; }   // turned on again, it is told anew
      if (v == null) continue;
      if (x.mute) {   // said to be quiet about it, until it has eased
        if (v >= s[k] - EASE_BY) x.under = 0; else if (!x.under) x.under = now; else if (now - x.under >= EASE) { this.mute(k, false); x.told = now; this.keep(); }   // (its next wave is not told within half an hour either; nearly full is)
        continue;
      }
      if (v >= s[k]) { x.under = 0; if (!x.since) x.since = now; } else x.since = 0;
      if (k === 'ram') {
        const at = Math.max(FULL, s.ram);   // (a point of 95 or more: past it is nearly full)
        if (v < at) x.fullSince = 0; else if (!x.fullSince) x.fullSince = now;
        // no longer nearly full, for a minute: that notice is over (still over your point, it is told as that, in its turn)
        if (!x.full || v >= at - 3) x.fullUnder = 0;
        else if (!x.fullUnder) x.fullUnder = now;
        else if (now - x.fullUnder >= EASE) { if (x.on) this.ops.notices.close('machine:ram', 'eased'); x.on = x.full = x.again = false; x.fullUnder = x.under = 0; }
        if ((!x.full || x.again) && x.fullSince && now - x.fullSince >= FULL_HOLD && !x.busy && now - x.fullTold >= FULL_AGAIN) {
          x.busy = true; jobs.push(this.alert(k, v, s[k], now, true).catch(() => {}).then(() => { x.busy = false; })); continue;
        }
      }
      if (x.on) {
        if (v >= s[k]) x.under = 0;
        else if (!x.under) x.under = now;
        else if (now - x.under >= (k === 'ram' && this.ops.vm ? 2 * RAM_EVERY_MAC : BACK)) { this.ops.notices.close('machine:' + k, 'eased'); x.on = x.full = false; x.under = 0; }
        if (!x.from) x.from = now - (x.over || (x.told ? Math.max(0, now - x.told) : 0) + HOLD[k]);   // (told before the board was restarted: as long as it had been then - or, told by a board before 0.106.1 that did not keep that, since it was told)
        if (x.on && !x.under && !x.fullUnder && !x.writing && now - x.wrote >= REWRITE) { x.writing = true; jobs.push(this.rewrite(k, now).catch(() => {}).then(() => { x.writing = false; })); }
      } else if (x.since && now - x.since >= HOLD[k] && !x.busy && now - x.told >= AGAIN) {
        x.busy = true;
        jobs.push(this.alert(k, v, s[k], now).catch(() => {}).then(() => { x.busy = false; }));
      }
    }
    return Promise.all(jobs);
  }
  keep() { if (this.ops.remember) this.ops.remember({ ram: this.st.ram.told, cpu: this.st.cpu.told, full: this.st.ram.fullTold, over: { ram: this.st.ram.over, cpu: this.st.cpu.over }, mute: { ram: this.st.ram.mute, cpu: this.st.cpu.mute } }); }
  // Quiet about one of them until it has eased (on), or not any more.
  mute(k, on) {
    const x = this.st[k]; if (!x) return false;
    if (!on && !x.mute) return true;   // (it has eased meanwhile: nothing to take back)
    if (on) this.ops.notices.close('machine:' + k, 'muted');
    Object.assign(x, { mute: !!on, since: 0, under: 0, fullSince: 0, fullUnder: 0, on: false, full: false, again: false });
    if (!on) x.told = x.fullTold = 0;   // from here on as if nothing had been said
    this.keep(); return true;
  }
  async alert(k, v, at, now, full) {
    const who = await this.most(k), x = this.st[k]; if (!this.settings().on || x.mute || !(full ? x.fullSince : x.since)) return;   // turned off meanwhile, or no longer over
    const at2 = this.last, over = Math.max(HOLD[k], at2 - x.since);   // (at2: as it is after the asking, which takes seconds and may be slept through; it dipped and came back meanwhile: not less than it takes)
    const { title, text } = this.words(k, v, at, over, full, who);
    if (full) this.ops.notices.close('machine:' + k, 'worse');
    this.ops.notices.open({ key: 'machine:' + k, kind: 'machine', title, text });
    x.on = true; x.told = x.wrote = now; x.whoAt = who.length ? now : 0; x.who = who; x.from = at2 - over; x.over = over; x.under = 0; if (full) { x.full = true; x.again = false; x.fullTold = now; x.fullUnder = 0; }
    this.keep();
    if (this.ops.tell) this.ops.tell(title, text);
  }
  // the three that use most of it; [] when it cannot be asked
  async most(k) { try { return (await this.ask()).slice().sort((a, b) => (k === 'ram' ? b.mem - a.mem : b.cpu - a.cpu)).slice(0, 3); } catch (e) { return []; } }
  // over: for how long (ms)
  words(k, v, at, over, full, who) {
    const size = (g) => (k === 'ram' ? gb(g.mem) : Math.round(g.cpu) + '%'), left = gb(this.os.totalmem() * (1 - v / 100)), m = Math.round(over / 60000);
    const long = m < 60 ? m + ' 分鐘' : Math.floor(m / 60) + ' 小時' + (m % 60 ? ' ' + (m % 60) + ' 分鐘' : '');
    return { title: full ? FULL_WORD + '：' + Math.round(v) + '%' : WORD[k] + '用了 ' + Math.round(v) + '%',
      text: (full ? '只剩 ' + left + '，再用下去程式會變很慢或被關掉。' : '超過你設的 ' + at + '% 已經 ' + long + (k === 'ram' ? '，剩 ' + left : '') + '。') + (who.length ? '用最多的：' + who.map((g) => g.name + ' ' + size(g)).join('、') : '查不到是誰用最多') };
  }
  // The open notice, as it is now. (put away by you: nothing to write, and nobody is asked who it is)
  async rewrite(k, now) {
    const x = this.st[k]; x.wrote = now;
    if (!this.ops.notices.update || !this.ops.notices.isOpen('machine:' + k)) return;
    if (now - x.whoAt >= WHO_EVERY) { const who = await this.most(k); if (who.length) { x.who = who; x.whoAt = now; } else { if (!x.whoAt) x.whoAt = now - WHO_EVERY; if (now - x.whoAt >= WHO_OLD) x.who = []; } }   // (could not be asked: the last answer for a while, asked again in a minute)
    if (!x.who) return;   // (told before the board was restarted, and not known yet: who it named then is left standing)
    if (!x.on || x.mute || x.fullUnder || !this.settings().on || this[k] < this.settings()[k]) return;   // over, or turned off, while it was being asked
    x.over = Math.max(HOLD[k], this.last - x.from);   // (not `now`: that is from before the asking, and `from` moves on by the time slept)
    const { title, text } = this.words(k, this[k], this.settings()[k], x.over, x.full, x.who);
    this.ops.notices.update('machine:' + k, title, text); this.keep();
  }
  // Who uses what, put together. Asked once at a time, and kept ten seconds (pressed again, it is the same answer).
  // (a Mac tells when a process started to the second: slack)
  ask(now = Date.now()) {
    if (this.top && now - this.top.at < 10000) return Promise.resolve(this.top.list);
    if (!this.asking) this.asking = Promise.resolve().then(() => this.ops.procs()).then((p) => { const list = group(p, this.ops.sessions ? this.ops.sessions() : [], this.ops.own, this.ops.vm ? 2000 : 0); this.top = { at: Date.now(), list }; return list; }).finally(() => { this.asking = null; });
    return this.asking;
  }
}

module.exports = { Machine, DEFAULTS, EVERY, okPct, cpuPct, sumCpu, group, fromWindows, fromPs, vmUsed, gb };