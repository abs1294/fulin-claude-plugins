'use strict';
// The quota providers cc-statusline gathers for, one module each. To add a
// provider: write hooks/limits/<id>.js exporting {id, label, collect(o),
// unknownReason} -- collect is synchronous and returns {at, plan, windows:
// [{window_minutes, used_percentage, resets_at}], reached, credits} or null
// when no figures can be gathered (unknownReason then says why, in words a
// user can act on). The runner enforces the shape (provider-limits.js
// validateCollect): at must be a real past time, windows an array of sane
// entries (pct 0..1000, reset no further than the window plus a day), plan
// is normalized (trim/lower); anything else counts as finding nothing --
// register it below, and document its source and file in docs/data-boundary.md
// before writing the gathering code. Nothing else changes: the runner
// (hooks/provider-limits.js) writes state/<id>-limits.json for each, and
// session-board reads whichever provider the queue sits on.
module.exports = [
  require('./claude'),
  require('./codex'),
  require('./copilot'),
  require('./gemini'),
  require('./antigravity'),
];
