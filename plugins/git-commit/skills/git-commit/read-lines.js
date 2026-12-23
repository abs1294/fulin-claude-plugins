#!/usr/bin/env node
// read-lines.js — 給 Codex 審查用的 UTF-8 讀檔工具（帶行號、分段讀）
//
// 用法：node read-lines.js <檔案> [起始行] [結束行]
//   起始行預設 1、結束行預設 起始行+299（一段預設 300 行，沒有上限）；結束行超過總行數就讀到最後一行。
//   第一行印「== <檔案>：第 S–E 行，共 N 行 ==」，讀到最後一行時最後印「== 已讀到最後一行（第 N 行）==」。
//   空檔只印表頭與「已讀到最後一行（第 0 行）」；結束行小於起始行、起始行超過總行數 → exit 2 並在 stderr 說明。
//
// 為什麼要這支：Windows 上 Codex 的沙箱把 PowerShell 鎖在受限語言模式，
//   Get-Content 交回的中文是系統預設編碼（Big5），而設定 [Console]::OutputEncoding 會被擋
//   （PropertySetterNotSupportedInConstrainedLanguage）。Codex 自己改寫 node -e 又常卡在跳脫字元。
//   這支直接以 UTF-8 讀、以 UTF-8 寫到 stdout，參數只有路徑和數字，不用跳脫。
'use strict';
const fs = require('fs');

const [file, s, e] = process.argv.slice(2);
if (!file) {
  process.stderr.write('用法：node read-lines.js <檔案> [起始行] [結束行]\n');
  process.exit(2);
}
let text;
try {
  text = fs.readFileSync(file, 'utf8');
} catch (err) {
  process.stderr.write(`讀不到檔案：${file}（${err.code || err.message}）\n`);
  process.exit(1);
}
if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
const lines = text.split(/\r?\n/);
if (lines.length && lines[lines.length - 1] === '') lines.pop();
const total = lines.length;

const toInt = (v, d) => {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) {
    process.stderr.write(`行號要是 1 以上的整數：${v}\n`);
    process.exit(2);
  }
  return n;
};
const start = toInt(s, 1);
const endArg = toInt(e, start + 299);
if (endArg < start) {
  process.stderr.write(`結束行 ${endArg} 小於起始行 ${start}\n`);
  process.exit(2);
}
if (total > 0 && start > total) {
  process.stderr.write(`起始行 ${start} 超過總行數（共 ${total} 行）\n`);
  process.exit(2);
}
const end = Math.min(endArg, total);

const out = [];
if (total === 0) {
  out.push(`== ${file}：空檔案，共 0 行 ==`);
  out.push("== 已讀到最後一行（第 0 行）==");
} else {
  out.push(`== ${file}：第 ${start}–${end} 行，共 ${total} 行 ==`);
  for (let i = start; i <= end; i++) out.push(`${i}: ${lines[i - 1]}`);
  if (end === total) out.push(`== 已讀到最後一行（第 ${total} 行）==`);
}
process.stdout.write(out.join('\n') + '\n', 'utf8');
