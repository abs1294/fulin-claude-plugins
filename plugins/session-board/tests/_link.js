'use strict';
// A symbolic link for a test, or a skip that says why (2026-12-20). Windows makes one only with Developer Mode on or
// as administrator; without that right symlinkSync throws EPERM (EACCES on some filesystems). A test that needs the
// link then has nothing to check on this machine: it is skipped and says so - never failed, never passed silently.
// A directory link on Windows is made as a junction, which needs no right and is followed the same way.
const fs = require('fs');

const WHY = (code) => 'symlink 建不起來（' + code + '：這台 Windows 沒有建 symbolic link 的權限，要開發人員模式或系統管理員），這項沒得驗';

// -> true when the link was made. t: the test context; o.partial: only a part of the test needs it - that part is
// left out and said (t.diagnostic), the rest of the test still runs and counts.
function linkOrSkip(t, target, link, type, o = {}) {
  const kind = process.platform === 'win32' && type === 'dir' ? 'junction' : type;
  try { fs.symlinkSync(target, link, kind); return true; } catch (e) {
    if (!e || (e.code !== 'EPERM' && e.code !== 'EACCES')) throw e;
    if (o.partial) t.diagnostic(WHY(e.code) + '：' + (o.partial === true ? '這一段' : o.partial) + '略過');
    else t.skip(WHY(e.code));
    return false;
  }
}

module.exports = { linkOrSkip };
