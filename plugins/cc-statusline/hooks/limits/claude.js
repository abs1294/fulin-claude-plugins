'use strict';
// Claude quota provider: gathered by hooks/account-limits.js (it asks Claude
// Code itself), kept in state/account-limits.json. This module only presents
// those figures in the common provider shape; gathering stays where it was.
const accountLimits = require('../account-limits');
module.exports = {
  id: 'claude', label: 'Claude',
  collect: () => {
    const a = accountLimits.current();
    if (!a) return null;
    const windows = [a.five_hour && Object.assign({ window_minutes: 300 }, a.five_hour),
      a.seven_day && Object.assign({ window_minutes: 10080 }, a.seven_day)].filter(Boolean);
    return windows.length ? { at: a.at, plan: '', windows, reached: null, credits: null } : null;
  },
  unknownReason: '還沒有查到 Claude 帳號額度',
};
