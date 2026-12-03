"""hooks/lib/file-lock.js：多程序同時在鎖內讀改寫同一個計數檔，一筆都不能丟。"""
import shutil
import subprocess

import pytest

from conftest import PLUGIN

LOCK_JS = (PLUGIN / "hooks" / "lib" / "file-lock.js").as_posix()

CHILD = r"""
const fs = require('fs');
const { withLock } = require(process.argv[2]);
const f = process.argv[3];
const m = Number(process.argv[4]);
for (let i = 0; i < m; i++) {
  withLock(f, () => {
    const n = Number(fs.readFileSync(f, 'utf8') || 0);
    const tmp = f + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, String(n + 1));
    fs.renameSync(tmp, f);
  }, { timeoutMs: 30000 });
}
"""


@pytest.mark.skipif(shutil.which("node") is None, reason="沒有 node")
def test_file_lock_no_lost_update_under_contention(tmp_path):
    # Windows 上鎖檔「刪除待決」時建檔丟 EPERM 而不是 EEXIST；沒當成「有人在用」重試的話，這裡會有程序失敗、計數少幾筆
    child = tmp_path / "child.js"
    child.write_text(CHILD, encoding="utf-8")
    counter = tmp_path / "count.txt"
    counter.write_text("0", encoding="utf-8")
    n, m = 6, 50
    procs = [subprocess.Popen(["node", str(child), LOCK_JS, str(counter), str(m)],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(n)]
    errs = []
    for p in procs:
        out, err = p.communicate(timeout=120)
        if p.returncode:
            errs.append(err.decode("utf-8", "replace")[:300])
    assert errs == [], errs
    assert int(counter.read_text(encoding="utf-8")) == n * m
    assert not (tmp_path / "count.txt.lock").exists()


@pytest.mark.skipif(shutil.which("node") is None, reason="沒有 node")
def test_file_lock_holder_does_not_delete_lock_taken_over_by_others(tmp_path):
    # 持有太久被別人當過期鎖接手後，原持有者收尾時不得刪掉對方的鎖
    script = tmp_path / "takeover.js"
    script.write_text(r"""
const fs = require('fs');
const { withLock } = require(process.argv[2]);
const f = process.argv[3];
withLock(f, () => { fs.writeFileSync(f + '.lock', 'someone-else'); });
console.log(fs.existsSync(f + '.lock') ? 'kept' : 'deleted');
""", encoding="utf-8")
    r = subprocess.run(["node", str(script), LOCK_JS, str(tmp_path / "s.json")], capture_output=True, text=True,
                       encoding="utf-8", timeout=60)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == "kept"
