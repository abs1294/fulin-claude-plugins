'use strict';
// The unified relay queue's item model (2026-12-11, stage 2 of the cross-provider plan): one queue the user
// assembles themselves, holding Claude accounts, Codex, Copilot and Gemini (2026-12-18), used in
// order - one item until it runs out, then relay to the next, never wrapping back. This file is the pure
// model (shapes, migration, sources); lib/accounts.js owns persistence and availability, because the Claude
// account registry, quota and the 98% reminder already live there and must not drift from the queue.
//
// An item: {id, provider: 'claude'|'codex'|'copilot'|'gemini', accountId, label, enabled}
//   claude:  accountId is the accounts-registry id ('default' or an added profile)
//   codex / copilot / gemini: accountId is a plan label ('plus', 'api-key', 'free', 'pro',
//   'code-assist', or ''), because those CLIs
//   hold one sign-in each - the label says which plan the user means, it does not switch credentials.
//   Every item says so in data (credentialSwitch / planLabelOnly, 2026-12-11), so no screen has to
//   guess: relaying Codex Plus -> API key moves the queue position only, the CLI's sign-in is the
//   same until the user changes it in a terminal. A Claude item does switch (its profile).
const PROVIDERS = ['claude', 'codex', 'copilot', 'gemini'];
const PLAN_OK = /^[a-z0-9][a-z0-9-]{0,19}$/;

const itemId = (provider, accountId) => provider + ':' + (accountId || 'default');

const PLAN_WORD = { plus: 'Plus', 'api-key': 'API key', free: 'Free', pro: 'Pro', 'code-assist': 'Code Assist' };
function defaultLabel(provider, accountId, accountName) {
  if (provider === 'claude') return String(accountName || accountId || '預設帳號').slice(0, 40);
  const base = { codex: 'Codex', copilot: 'Copilot', gemini: 'Gemini' }[provider] || 'Copilot';
  return PLAN_WORD[accountId] ? base + ' · ' + PLAN_WORD[accountId] : base;
}
// What the quota card's one line and the toast call an item: 'Claude · 帳號A', 'Codex', 'Copilot · Free'.
function displayOf(item) {
  if (!item) return '';
  return item.provider === 'claude' ? 'Claude · ' + item.label : item.label;
}

// One raw item from disk or from the page -> a clean item, or null when it cannot be one (unknown provider,
// a Claude account that is not in the registry, a plan label that is not a label). claudeAccounts: [{id,name}].
function normalizeItem(raw, claudeAccounts) {
  if (!raw || typeof raw !== 'object' || !PROVIDERS.includes(raw.provider)) return null;
  let accountId = typeof raw.accountId === 'string' ? raw.accountId.trim().toLowerCase() : '';
  let accountName = '';
  if (raw.provider === 'claude') {
    const a = (claudeAccounts || []).find((x) => x.id === accountId);
    if (!a) return null;
    accountName = a.name;
  } else if (accountId && !PLAN_OK.test(accountId)) return null;
  const label = String(raw.label || '').trim().slice(0, 40) || defaultLabel(raw.provider, accountId, accountName);
  // planLabelOnly only when a plan was actually picked (2026-12-11): a non-Claude item with no
  // accountId has no label to explain, and the "just a label" line under it said nothing.
  return { id: itemId(raw.provider, accountId), provider: raw.provider, accountId, label, enabled: raw.enabled !== false, credentialSwitch: raw.provider === 'claude', planLabelOnly: raw.provider !== 'claude' && !!accountId };
}

// A whole list -> clean items, duplicates (same provider + account/plan) dropped after the first.
function normalizeQueue(list, claudeAccounts) {
  const out = [], seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const it = normalizeItem(raw, claudeAccounts);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id); out.push(it);
  }
  return out;
}

// Migration (2026-12-11): an accounts.json from 0.61-0.63 has no queue - the Claude account queue it does
// have becomes the unified queue, in the same order, current account still current. Codex/Copilot are NOT
// added by migration: a new relay target appearing by itself would change when the reminder fires; the user
// adds them in the settings editor.
function migrateQueue(claudeAccounts) {
  return (claudeAccounts || []).map((a) => normalizeItem({ provider: 'claude', accountId: a.id, label: a.name, enabled: true }, claudeAccounts));
}

// Everything that can be put in the queue, for the settings editor's source list. Codex, Copilot
// and Gemini each offer their plan labels; whether one is usable right now is accounts.js's call,
// not the model's. Gemini's labels say what can actually sign in (2026-12-18): Code Assist
// Standard/Enterprise or a paid API key - no free label, the free personal account left
// Gemini CLI for Antigravity on 2026-06-18.
function sources(claudeAccounts) {
  const claude = (claudeAccounts || []).map((a) => normalizeItem({ provider: 'claude', accountId: a.id, label: a.name }, claudeAccounts));
  const rest = [
    { provider: 'codex', accountId: 'plus' }, { provider: 'codex', accountId: 'api-key' },
    { provider: 'copilot', accountId: 'free' }, { provider: 'copilot', accountId: 'pro' },
    { provider: 'gemini', accountId: 'code-assist' }, { provider: 'gemini', accountId: 'api-key' },
  ].map((x) => normalizeItem(x, claudeAccounts));
  return claude.concat(rest);
}

module.exports = { PROVIDERS, itemId, defaultLabel, displayOf, normalizeItem, normalizeQueue, migrateQueue, sources };
