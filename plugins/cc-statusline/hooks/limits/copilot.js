'use strict';
// Copilot quota provider: no figures can be gathered today. The only known
// source of remaining AI Credits is GitHub's undocumented internal endpoint,
// which needs the user's OAuth token read out of Copilot's own sign-in files;
// cc-statusline does not read another tool's credentials (docs/data-boundary.md,
// 2026-12-19). collect() therefore returns null and unknownReason says why, so
// the board can state it instead of guessing. If GitHub ships a supported
// local source, implement collect() here and nothing else changes.
module.exports = {
  id: 'copilot', label: 'Copilot',
  collect: () => null,
  unknownReason: 'GitHub 沒有公開的本機額度來源，剩餘 AI Credits 查不到',
};
