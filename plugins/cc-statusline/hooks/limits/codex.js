'use strict';
// Codex quota provider: figures gathered from Codex's own session logs
// (hooks/codex-limits.js, which also owns state/codex-limits.json).
const codex = require('../codex-limits');
module.exports = {
  id: 'codex', label: 'Codex',
  collect: (o) => codex.gather(o),
  unknownReason: '這台電腦的 Codex 還沒有回覆過，沒有額度紀錄',
};
