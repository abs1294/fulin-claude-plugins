'use strict';
/**
 * file-lock — 跨程序共用狀態檔的讀改寫鎖（不是 hook，不登錄 hooks.json）。
 *
 * 為什麼：登記簿、限速計數這類檔案由好幾個 session 的 hook 同時讀改寫；只靠 tmp＋rename 只保證檔案不會寫出半截，
 * 保證不了「後寫的人沒讀到先寫的那一筆」——兩邊各自讀到舊內容，後寫的整檔蓋掉前一個人的改動。
 *
 * 做法：<目標檔>.lock 用 'wx'（不存在才建）獨占建立當鎖；建不起來就每 25ms 重試，直到 timeoutMs。
 * 鎖檔超過 staleMs 沒動視為持有者已死（hook 被殺、程序崩潰），刪掉接手。拿不到鎖丟錯，由呼叫端決定 fail-open。
 */
const fs = require('fs');
const path = require('path');

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(target, fn, opt) {
  const o = opt || {};
  const lock = target + '.lock';
  const timeoutMs = o.timeoutMs || 3000;
  const staleMs = o.staleMs || 10000;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const token = process.pid + ':' + Date.now() + ':' + Math.random().toString(36).slice(2);
  let fd = null;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx');
      fs.writeSync(fd, token);
      break;
    } catch (e) {
      // Windows：鎖檔剛被別人刪、還在「刪除待決」時，建檔丟的是 EPERM／EACCES／EBUSY 而不是 EEXIST——同樣是有人在用，等一下再試
      if (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY') {
        if (Date.now() > deadline) throw new Error('等不到檔案鎖（' + timeoutMs + 'ms）：' + lock);
        sleepMs(25);
        continue;
      }
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) {
          fs.unlinkSync(lock);
          continue;
        }
      } catch (_) {
        continue; // 鎖剛好被放掉：立刻重試
      }
      if (Date.now() > deadline) throw new Error('等不到檔案鎖（' + timeoutMs + 'ms）：' + lock);
      sleepMs(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch (_) {
      /* 已關 */
    }
    try {
      // 只刪自己的鎖：持有太久被別人當成過期鎖接手時，現在的鎖檔是對方的，不能刪
      if (fs.readFileSync(lock, 'utf8') === token) fs.unlinkSync(lock);
    } catch (_) {
      /* 已被當成過期鎖清掉 */
    }
  }
}

module.exports = { withLock, sleepMs };
