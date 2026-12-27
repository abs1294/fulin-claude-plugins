#!/usr/bin/env node
// Antigravity limits (2026-12-27): `agy usage` -> antigravity-limits.json.
// The CLI is never started here: a fake spawnSync answers with the lines
// measured on agy 1.6.4. Run: node hooks/tests/antigravity-limits.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AG = require('../limits/antigravity');
const PL = require('../provider-limits');

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const reset = now + 6 * 86400000;
const MEASURED = 'Gemini Models\tWeekly Limit Remaining\t97%\t' + iso(reset) + '\n';
const fake = (out, status = 0, seen = []) => (bin, args, opts) => { seen.push({ bin, args, opts }); return { status, stdout: out, stderr: '' }; };

test('the measured line: weekly window, remaining turned into used, reset as seconds', () => {
  const f = AG.parseUsage(MEASURED, now);
  assert.deepStrictEqual(f.windows, [{ window_minutes: 10080, used_percentage: 3, resets_at: Math.round(Date.parse(iso(reset)) / 1000) }]);
  assert.strictEqual(f.at, now);
  assert.strictEqual(f.plan, '');
});

test('limit names: hours, daily, monthly, "used" kept as it is; unreadable lines skipped', () => {
  const f = AG.parseUsage([
    'Gemini Models\t5-Hour Limit Remaining\t40%\t' + iso(now + 3600000),
    'Gemini Models\tDaily Limit Used\t12.5%\t' + iso(now + 7200000),
    'Other Models\tMonthly Limit Remaining\t100%\t',
    'Gemini Models\tWeekly Limit\t50%\t' + iso(reset),          // neither remaining nor used
    'Gemini Models\tSome Limit Remaining\t50%\t' + iso(reset),  // no window length in the name
    'Gemini Models\tWeekly Limit Remaining\t150%\t' + iso(reset),
    'Gemini Models\tWeekly Limit Remaining\tn/a\t' + iso(reset),
    'Fetching usage...',
    '',
  ].join('\r\n'), now);
  assert.deepStrictEqual(f.windows.map((w) => [w.window_minutes, w.used_percentage, w.resets_at === null]),
    [[300, 60, false], [1440, 12.5, false], [43200, 0, true]]);
  assert.strictEqual(AG.parseUsage('Error: not signed in\n', now), null);
  assert.strictEqual(AG.parseUsage('', now), null);
});

test('collect: asks `agy usage` once, nothing on a failing exit, a throw, or no CLI', () => {
  const seen = [];
  const f = AG.collect({ bin: 'X:/agy', spawnSync: fake(MEASURED, 0, seen), now: () => now });
  assert.strictEqual(f.windows[0].used_percentage, 3);
  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual(seen[0].args, ['usage']);
  assert.strictEqual(seen[0].opts.stdio[0], 'ignore', 'the CLI gets no input to wait on');
  assert.ok(seen[0].opts.timeout > 0 && seen[0].opts.windowsHide === true);
  // a .cmd wrapper is started through cmd.exe, as one quoted line (spawned directly it never starts)
  const viaCmd = [];
  assert.ok(AG.collect({ bin: 'X:/my tools/agy.cmd', platform: 'win32', env: { ComSpec: 'C:/w/cmd.exe' }, spawnSync: fake(MEASURED, 0, viaCmd), now: () => now }));
  assert.deepStrictEqual([viaCmd[0].bin, viaCmd[0].args.slice(0, 3), viaCmd[0].args[3], viaCmd[0].opts.windowsVerbatimArguments], ['C:/w/cmd.exe', ['/d', '/s', '/c'], '""X:/my tools/agy.cmd" usage"', true]);
  assert.strictEqual(AG.collect({ bin: 'X:/agy', spawnSync: fake(MEASURED, 1) }), null);
  assert.strictEqual(AG.collect({ bin: 'X:/agy', spawnSync: () => { throw new Error('spawn'); } }), null);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-none-'));
  let started = 0;
  assert.strictEqual(AG.collect({ env: { PATH: empty }, homeDir: empty, spawnSync: () => { started++; return { status: 0, stdout: MEASURED }; } }), null);
  assert.strictEqual(started, 0, 'no CLI found: nothing is started');
});

test('findAgy: named by env, PATH, then the installer place of each platform', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-'));
  const put = (...parts) => { const p = path.join(home, ...parts); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); try { fs.chmodSync(p, 0o755); } catch (e) {} return p; };
  const win = put('AppData', 'Local', 'agy', 'bin', 'agy.exe');
  assert.strictEqual(AG.findAgy({ env: { PATH: '', LOCALAPPDATA: path.join(home, 'AppData', 'Local') }, platform: 'win32', homeDir: home }), win);
  assert.strictEqual(AG.findAgy({ env: { PATH: '' }, platform: 'win32', homeDir: home }), win, 'LOCALAPPDATA unset: under the home folder');
  const nix = put('.local', 'bin', 'agy');
  assert.strictEqual(AG.findAgy({ env: { PATH: '' }, platform: 'linux', homeDir: home }), nix);
  const named = put('else', 'agy-test');
  assert.strictEqual(AG.findAgy({ env: { PATH: '', AGY_BIN: named }, platform: 'linux', homeDir: home }), named);
  assert.strictEqual(AG.findAgy({ env: { PATH: '', AGY_BIN: path.join(home, 'gone'), SESSION_BOARD_AGY: named }, platform: 'linux', homeDir: home }), named, 'a stale name falls through to the next');
  assert.strictEqual(AG.findAgy({ bin: 'Q:/as-given' }), 'Q:/as-given');
});

test('through the runner: figures written to antigravity-limits.json; no answer writes the reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-limits-'));
  const r = await PL.refreshProvider('antigravity', { dir, bin: 'X:/agy', spawnSync: fake(MEASURED), now: () => now });
  assert.strictEqual(r.ok, true);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity-limits.json'), 'utf8'));
  assert.strictEqual(j.seven_day.used_percentage, 3);
  assert.strictEqual(j.seven_day.resets_at, Math.round(Date.parse(iso(reset)) / 1000));
  assert.strictEqual(j.five_hour, null);
  assert.strictEqual(j.unknown, undefined);
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-limits-'));
  const r2 = await PL.refreshProvider('antigravity', { dir: dir2, bin: 'X:/agy', spawnSync: fake('Error: not signed in\n', 1), now: () => now });
  assert.strictEqual(r2.ok, false);
  const j2 = JSON.parse(fs.readFileSync(path.join(dir2, 'antigravity-limits.json'), 'utf8'));
  assert.match(j2.unknown, /Antigravity 沒有回報額度/);
  assert.strictEqual(j2.at, undefined);
});
