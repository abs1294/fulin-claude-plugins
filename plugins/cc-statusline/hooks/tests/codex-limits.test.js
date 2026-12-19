#!/usr/bin/env node
// Codex limits gathering (2026-12-19): rollout rate_limits -> codex-limits.json,
// and the pluggable provider modules around it. Run: node hooks/tests/codex-limits.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CL = require('../codex-limits');
const PL = require('../provider-limits');

const now = Date.now();
const line = (rl, atMs = now - 60000) => JSON.stringify({ timestamp: new Date(atMs).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: {}, rate_limits: rl } });
const rl = (five, seven, more = {}) => Object.assign({ limit_id: 'codex', plan_type: 'plus',
  primary: five === null ? null : { used_percent: five, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 },
  secondary: seven === null ? null : { used_percent: seven, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 345600 },
  credits: { has_credits: true, unlimited: false, balance: '12.5' }, rate_limit_reached_type: null }, more);

test('figures: 5h/7d picked by window length, plan and credits kept', () => {
  const f = CL.figures(rl(42, 18), now);
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(f.seven_day.used_percentage, 18);
  assert.strictEqual(f.plan, 'plus');
  assert.strictEqual(f.credits.balance, '12.5');
  assert.deepStrictEqual(f.windows.map((w) => w.window_minutes), [300, 10080]);
});

test('figures: weekly-only plan (primary is the week), old resets_in_seconds', () => {
  const f = CL.figures({ limit_id: 'codex', primary: { used_percent: 10, window_minutes: 10080, resets_in_seconds: 7200 }, secondary: null }, now);
  assert.strictEqual(f.five_hour, null);
  assert.strictEqual(f.seven_day.used_percentage, 10);
  assert.strictEqual(f.seven_day.resets_at, Math.round(now / 1000) + 7200);
});

test('figures: another model bucket and garbage yield nothing', () => {
  assert.strictEqual(CL.figures(rl(0, 0, { limit_id: 'codex_spark' }), now), null);
  assert.strictEqual(CL.figures(null, now), null);
  assert.strictEqual(CL.figures({ primary: { used_percent: 'x', window_minutes: 300 } }, now), null);
});

test('fromText: newest token_count snapshot wins, other lines ignored', () => {
  const text = [line(rl(10, 5), now - 3600000), '{"type":"response_item","payload":{"type":"message","content":"rate_limits token_count"}}',
    'not json "rate_limits" "token_count"', line(rl(42, 18), now - 60000)].join('\n');
  const f = CL.fromText(text);
  assert.strictEqual(f.five_hour.used_percentage, 42);
  assert.strictEqual(f.at, now - 60000);
});

test('gather + refresh: newest log snapshot written to the interface file', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const dir = path.join(home, 'sessions', '2026', '12', '19');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-old.jsonl'), line(rl(10, 5), now - 3600000) + '\n');
  fs.writeFileSync(path.join(dir, 'rollout-new.jsonl'), '{"timestamp":"x"}\n' + line(rl(42, 18)) + '\n');
  const file = path.join(home, 'codex-limits.json');
  const r = await CL.refresh({ home, file });
  assert.strictEqual(r.ok, true);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.v, 1);
  assert.strictEqual(j.five_hour.used_percentage, 42);
  assert.strictEqual(j.seven_day.used_percentage, 18);
  const again = await CL.refresh({ home, file });
  assert.strictEqual(again.asked, false, 'within 30s: not gathered again');
});

test('refresh with no Codex logs: said, no figures invented', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-none-'));
  const r = await CL.refresh({ home, file: path.join(home, 'x.json') });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /找不到 Codex 的額度紀錄/);
});

test('provider modules: registry shape, copilot/gemini unknown with reason', async () => {
  assert.deepStrictEqual(PL.providers.map((p) => p.id), ['claude', 'codex', 'copilot', 'gemini']);
  for (const p of PL.providers) { assert.strictEqual(typeof p.collect, 'function'); assert.ok(p.unknownReason); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-limits-'));
  for (const id of ['copilot', 'gemini']) {
    const r = await PL.refreshProvider(id, { dir });
    assert.strictEqual(r.ok, false);
    const j = JSON.parse(fs.readFileSync(path.join(dir, id + '-limits.json'), 'utf8'));
    assert.ok(j.unknown.length > 5, id + ' unknown reason written');
    assert.strictEqual(j.at, undefined);
  }
  assert.strictEqual((await PL.refreshProvider('nope', { dir })).ok, false);
});
