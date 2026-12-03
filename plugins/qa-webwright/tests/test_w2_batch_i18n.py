"""批次 runner、run_by_folder 逾時、殘留清掃多態子表、i18n key 檢查／改寫、i18n 定位器指紋。"""
import json
import os
import sqlite3

import pytest

OK ="def test_ok():\n    pass\n"


def _status(p, out):
    return json.loads((p.e2e / out / "STATUS.json").read_text(encoding="utf-8"))


def _summary(p, out, name="summary.jsonl"):
    path = p.e2e / out / name
    return [json.loads(ln) for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip()]


@pytest.fixture(autouse=True)
def _fake_home(tmp_path, monkeypatch):
    """run_batch 的續跑簽章金鑰寫在家目錄：測試一律指到暫存家目錄，不碰真的 ~/.qa-webwright。"""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    return home


# ---------------- run_batch ----------------

def test_w2_run_batch_resume_and_counts(installed, _fake_home):
    installed.config(batch={"par_xdist": 0})
    installed.write("orders/test_o.py", OK + "\n\nimport pytest\n\n\n@pytest.mark.xfail(reason='known', strict=True)\n"
                                             "def test_x():\n    assert False\n")
    installed.write("billing/test_b.py", "def test_fail():\n    assert False\n")
    installed.write("plan.txt", "# 註解\norders seq\nbilling par QA_FLAG=1\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out1")
    assert r.returncode == 0, r.stdout + r.stderr
    st = _status(installed, "out1")
    assert st["state"] == "DONE" and st["done"] == 2, st
    rows = {x["folder"]: x for x in _summary(installed, "out1")}
    assert rows["orders"]["passed"] == 1 and rows["orders"]["xfail"] == 1 and rows["orders"]["junit_ok"]
    assert rows["billing"]["failed"] == 1 and rows["billing"]["extra"] == {"QA_FLAG": "1"}
    cases = json.loads((installed.e2e / "out1" / "billing.cases.json").read_text(encoding="utf-8"))
    assert cases[0]["status"] == "failed" and cases[0]["name"] == "test_fail"
    # 續跑：已完成的不重跑，只跑新加的
    installed.write("misc/test_m.py", OK)
    installed.write("plan.txt", "orders seq\nbilling par QA_FLAG=1\nmisc seq\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out1")
    assert r.returncode == 0
    assert [x["folder"] for x in _summary(installed, "out1")] == ["orders", "billing", "misc"]
    # 同一輸出目錄、同名但環境不同（另一份清單以別的環境跑同一資料夾）：不能當成已跑過，要求換輸出目錄
    installed.write("plan2.txt", "billing par QA_FLAG=2\n")
    r = installed.tool("run_batch.py", "plan2.txt", "--out-dir", "out1")
    assert r.returncode == 2 and "--out-dir" in r.stdout and "billing" in r.stdout, r.stdout
    assert [x["folder"] for x in _summary(installed, "out1")] == ["orders", "billing", "misc"]
    # 同名同目標同環境、只差執行模式（par 跑過、這次要 seq）：也不能當成已跑過
    installed.write("plan2b.txt", "billing seq QA_FLAG=1\n")
    r = installed.tool("run_batch.py", "plan2b.txt", "--out-dir", "out1")
    assert r.returncode == 2 and "--out-dir" in r.stdout and "billing" in r.stdout, r.stdout
    assert [x["folder"] for x in _summary(installed, "out1")] == ["orders", "billing", "misc"]
    # 換了 token：遮罩後兩邊都是 ***，靠原值簽章分辨；summary 不寫明文
    installed.write("plan3.txt", "orders seq API_TOKEN=tokA1\n")
    assert installed.tool("run_batch.py", "plan3.txt", "--out-dir", "out3").returncode == 0
    assert "tokA1" not in (installed.e2e / "out3" / "summary.jsonl").read_text(encoding="utf-8")
    assert installed.tool("run_batch.py", "plan3.txt", "--out-dir", "out3").returncode == 0   # 同一份清單續跑
    installed.write("plan4.txt", "orders seq API_TOKEN=tokB2\n")
    r = installed.tool("run_batch.py", "plan4.txt", "--out-dir", "out3")
    assert r.returncode == 2 and "orders" in r.stdout, r.stdout
    # 名稱只差結尾斜線（orders/ 與 orders 是同一個結果檔）：不能漏掉衝突檢查、直接覆寫
    installed.write("plan5b.txt", "orders/ seq API_TOKEN=tokB2\n")
    r = installed.tool("run_batch.py", "plan5b.txt", "--out-dir", "out3")
    assert r.returncode == 2 and "orders/" in r.stdout, r.stdout
    # 名稱只差大小寫（另一份清單）：大小寫不分的檔案系統上是同一個結果檔
    installed.write("plan5.txt", "Orders seq API_TOKEN=tokA1\n")
    r = installed.tool("run_batch.py", "plan5.txt", "--out-dir", "out3")
    assert r.returncode == 2 and "Orders" in r.stdout, r.stdout
    # 簽章金鑰在家目錄、不在輸出目錄（報告分享出去也無法離線比對常見密碼）
    assert (_fake_home / ".qa-webwright" / "resume.key").is_file()
    assert not [p.name for p in (installed.e2e / "out3").iterdir() if "salt" in p.name or p.suffix == ".key"]
    # 金鑰寫不了（家目錄裡同名路徑被檔案佔用）：不中斷，這一筆不記簽章、照常跑完與續跑
    home2 = installed.e2e.parent.parent / "home2"
    home2.mkdir()
    (home2 / ".qa-webwright").write_text("x", encoding="utf-8")
    env2 = {"HOME": str(home2), "USERPROFILE": str(home2)}
    r = installed.tool("run_batch.py", "plan3.txt", "--out-dir", "out4", env=env2)
    assert r.returncode == 0, r.stdout + r.stderr
    assert installed.tool("run_batch.py", "plan3.txt", "--out-dir", "out4", env=env2).returncode == 0


def test_w2_resume_key_created_once_and_private(_fake_home):
    import importlib
    import stat
    import sys
    from conftest import SKILL
    tools = str(SKILL / "tools")
    if tools not in sys.path:
        sys.path.insert(0, tools)
    rb = importlib.import_module("run_batch")
    path = _fake_home / ".qa-webwright" / "resume.key"
    k1 = rb._resume_key()
    assert len(k1) == 32 and path.read_bytes() == k1
    assert rb._resume_key() == k1          # 已有金鑰就沿用，不重新產生（否則先前的簽章全對不上）
    if os.name != "nt":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    path.write_bytes(b"")                  # 上次寫到一半留下空檔：刪掉重建
    k2 = rb._resume_key()
    assert len(k2) == 32 and path.read_bytes() == k2
    # 兩支同時第一次執行：本支讀不到金鑰、建檔前另一支剛建好 → 沿用對方那把，不得蓋掉
    path.unlink()
    real_makedirs = rb.os.makedirs

    def other_process_wins(p, exist_ok=False):
        real_makedirs(p, exist_ok=exist_ok)
        path.write_bytes(b"O" * 32)
    rb.os.makedirs = other_process_wins
    try:
        assert rb._resume_key() == b"O" * 32
    finally:
        rb.os.makedirs = real_makedirs
    assert path.read_bytes() == b"O" * 32


def test_w2_run_batch_stops_on_gate_marker(installed):
    installed.config(env_requirements=[{"nodeid_globs": ["billing/*"], "env": ["QA_NEVER_SET"], "desc": "x"}])
    installed.write("billing/test_b.py", OK)
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "billing seq\norders seq\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out2")
    assert r.returncode == 4, r.stdout + r.stderr
    assert _status(installed, "out2")["state"] == "STOPPED_GATE"
    assert _summary(installed, "out2")[0]["aborted_by_gate"] is True
    assert (installed.e2e / "out2" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["orders"]


def test_w2_run_batch_parallel_gate_hit_stops_next_start(installed):
    # 平行跑時，前一項在等下一項探針的期間就命中環境閘結束：開下一項之前要先發現，不能照樣開
    installed.config(env_requirements=[{"nodeid_globs": ["billing/*"], "env": ["QA_NEVER_SET"], "desc": "x"}],
                     batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "par_xdist": 0})
    installed.write("probe.py", "import os, sys, time\n"
                                "f = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'probe.count')\n"
                                "n = int(open(f).read()) if os.path.exists(f) else 0\n"
                                "open(f, 'w').write(str(n + 1))\n"
                                "if n >= 1:\n    time.sleep(8)\n")
    installed.write("billing/test_b.py", OK)
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "billing par\norders par\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out2p", "--max-parallel", "2")
    assert r.returncode == 4, r.stdout + r.stderr
    assert [x["folder"] for x in _summary(installed, "out2p")] == ["billing"]
    assert (installed.e2e / "out2p" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["orders"]


_PROBE_FIRST_OK = ("import os, sys\n"
                   "f = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'probe.count')\n"
                   "n = int(open(f).read()) if os.path.exists(f) else 0\n"
                   "open(f, 'w').write(str(n + 1))\n"
                   "sys.exit(0 if n == 0 else 1)\n")


def test_w2_run_batch_gate_hit_while_probe_keeps_failing(installed):
    # 等探針期間手上的項目命中環境閘：要當場停（rc 4），不是等到探針逾時才以「探針中止」收場
    installed.config(env_requirements=[{"nodeid_globs": ["billing/*"], "env": ["QA_NEVER_SET"], "desc": "x"}],
                     batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 60, "par_xdist": 0})
    installed.write("probe.py", _PROBE_FIRST_OK)
    installed.write("billing/test_b.py", OK)
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "billing par\norders par\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out2q", "--max-parallel", "2")
    assert r.returncode == 4, r.stdout + r.stderr
    assert _status(installed, "out2q")["state"] == "STOPPED_GATE"
    assert (installed.e2e / "out2q" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["orders"]


def test_w2_run_batch_deadline_while_waiting_probe(installed):
    # 等探針期間過了截止時間：停（rc 5），之後探針恢復也不開下一項
    import time as _t
    installed.config(batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 60, "par_xdist": 0})
    installed.write("probe.py", _PROBE_FIRST_OK)
    installed.write("billing/test_b.py", OK)
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "orders par\nbilling par\n")
    dl = _t.strftime("%Y-%m-%d %H:%M:%S", _t.localtime(_t.time() + 10))   # 餘裕要蓋過工具啟動＋第一次探針，機器忙時 4 秒不夠
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out5w", "--max-parallel", "2", "--deadline", dl)
    assert r.returncode == 5, r.stdout + r.stderr
    assert [x["folder"] for x in _summary(installed, "out5w")] == ["orders"]
    assert (installed.e2e / "out5w" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["billing"]


def test_w2_run_batch_deadline_passed_during_slow_failing_probe(installed):
    # 慢探針（8 秒）失敗、本身就超過等待上限：期間已過截止時間 → 以截止時間收場（rc 5），不記成探針逾時（rc 3）
    import time as _t
    installed.write("probe.py", "import os, sys, time\n"
                    "f = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'probe.count')\n"
                    "n = int(open(f).read()) if os.path.exists(f) else 0\n"
                    "open(f, 'w').write(str(n + 1))\n"
                    "if n:\n    time.sleep(8)\nsys.exit(0 if n == 0 else 1)\n")
    installed.config(batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 1, "par_xdist": 0})
    installed.write("billing/test_b.py", OK)
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "orders par\nbilling par\n")
    dl = _t.strftime("%Y-%m-%d %H:%M:%S", _t.localtime(_t.time() + 6))
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out5s", "--max-parallel", "2", "--deadline", dl)
    assert r.returncode == 5, r.stdout + r.stderr
    assert (installed.e2e / "out5s" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["billing"]


def test_w2_run_batch_probe_waits_then_aborts(installed):
    installed.write("probe.py", "import os, sys\nsys.exit(0 if os.environ.get('QA_PROBE_OK') == '1' else 1)\n")
    installed.config(batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 0.5})
    installed.write("orders/test_o.py", OK)
    installed.write("plan.txt", "orders seq\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out3")
    assert r.returncode == 3, r.stdout
    st = _status(installed, "out3")
    assert st["state"] == "ABORTED_PROBE" and any("探針失敗" in x for x in st["log"]), st
    # 慢探針（每次 1 秒）：上限量實際經過的時間，探測本身的耗時也算；只加總 sleep 的話會探到第 4 次才停
    installed.write("slow_probe.py", "import time\nopen('probe_calls.txt', 'a').write('x')\ntime.sleep(1)\n"
                                     "raise SystemExit(1)\n")
    installed.config(batch={"probe_command": ["slow_probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 0.5})
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out3s")
    assert r.returncode == 3, r.stdout
    # 第一次失敗那次探測（1 秒）本身就超過上限 0.5 秒：不得再探第二次
    assert len(installed.read("probe_calls.txt")) == 1, installed.read("probe_calls.txt")
    # 間隔設成負數：讀設定時就擋（exit 2 明講），不會進無限重探
    installed.config(batch={"probe_command": ["probe.py"], "probe_wait_s": -1, "probe_max_wait_s": 0.5})
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out3n")
    assert r.returncode == 2 and "不得為負" in (r.stdout + r.stderr), r.stdout + r.stderr
    installed.config(batch={"probe_command": ["probe.py"], "probe_wait_s": 0.2, "probe_max_wait_s": 0.5})
    # 環境檔帶上探針需要的變數 → 通過
    installed.write("env.sh", "# 環境檔\nexport QA_PROBE_OK=\"1\"\nexport OTHER=a b\nunset NOPE\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out3b", "--env-file", "env.sh")
    assert r.returncode == 0, r.stdout
    assert _status(installed, "out3b")["state"] == "DONE"
    # 該行的 KEY=VALUE 也要套到探針：各行指到不同目標時，探的是那一項實際會跑的環境
    installed.write("plan.txt", "orders seq QA_PROBE_OK=1\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out3c")
    assert r.returncode == 0, r.stdout + r.stderr
    assert _status(installed, "out3c")["state"] == "DONE"


def test_w2_run_batch_rerun_mode_and_deadline(installed):
    installed.write("orders/test_o.py", OK + "\n\ndef test_two():\n    pass\n")
    installed.write("rerun.txt", "one|orders/test_o.py::test_ok\nboth|orders\n")
    r = installed.tool("run_batch.py", "rerun.txt", "--rerun", "--out-dir", "out4")
    assert r.returncode == 0, r.stdout + r.stderr
    rows = _summary(installed, "out4", "rerun_summary.jsonl")
    assert [(x["label"], x["passed"]) for x in rows] == [("one", 1), ("both", 2)]
    r = installed.tool("run_batch.py", "rerun.txt", "--rerun", "--out-dir", "out5", "--deadline", "2000-01-01 00:00:00")
    assert r.returncode == 5
    assert (installed.e2e / "out5" / "NOT_RUN.txt").read_text(encoding="utf-8").split() == ["one", "both"]


def test_w2_run_batch_pytest_args_env_expansion(installed):
    installed.write("orders/test_o.py", "import os\n\n\ndef test_env():\n    assert os.environ.get('QA_X') == 'test_env'\n"
                                        "\n\ndef test_other():\n    assert False\n")
    installed.config(batch={"pytest_args": ["-k", "${QA_X}"]})
    installed.write("plan.txt", "orders seq QA_X=test_env\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out6")
    row = _summary(installed, "out6")[0]
    assert r.returncode == 0 and (row["passed"], row["failed"]) == (1, 0), (r.stdout, row)
    assert row["extra"] == {"QA_X": "test_env"}, row
    # 清單裡的額外變數寫進 summary.jsonl 時，名稱像 token／密碼的值遮掉（子程序照樣拿到原值）
    installed.write("plan.txt", "orders seq QA_X=test_env QA_API_TOKEN=s3cr3t\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out6b")
    row = _summary(installed, "out6b")[0]
    assert r.returncode == 0 and row["extra"]["QA_X"] == "test_env" and "s3cr3t" not in json.dumps(row), row
    installed.write("plan.txt", "orders seq\n")
    r = installed.tool("run_batch.py", "plan.txt", "--out-dir", "out7")
    assert r.returncode != 0 and "QA_X" in (r.stdout + r.stderr)


def test_w2_run_batch_bad_plan(installed):
    installed.write("plan.txt", "orders fast\n")
    r = installed.tool("run_batch.py", "plan.txt")
    assert r.returncode == 2 and "par|seq" in r.stdout


def test_w2_run_batch_duplicate_name_rejected(installed):
    """同一資料夾兩行（不同環境）：結果檔與續跑以名稱為鍵會互蓋，讀清單時就擋下。"""
    installed.write("plan.txt", "orders seq LOCALE=a\norders/ seq LOCALE=b\n")
    r = installed.tool("run_batch.py", "plan.txt")
    assert r.returncode == 2 and "出現兩次" in r.stdout, r.stdout
    # 只差大小寫：大小寫不分的檔案系統上是同一個結果檔
    installed.write("rerun.txt", "Orders|orders\norders|orders/test_o.py\n")
    r = installed.tool("run_batch.py", "rerun.txt", "--rerun")
    assert r.returncode == 2 and "出現兩次" in r.stdout, r.stdout


# ---------------- run_by_folder ----------------

def test_w2_run_by_folder_timeout_and_no_xdist(installed):
    installed.write("slow/test_s.py", "import time\n\n\ndef test_slow():\n    time.sleep(20)\n")
    installed.write("orders/test_o.py", OK)
    r = installed.tool("run_by_folder.py", "orders", "slow", "--out-dir", "rbf", "--timeout", "8")
    recs = [json.loads(ln) for ln in r.stdout.splitlines() if ln.startswith("{")]
    assert recs[0]["rc"] == 0 and recs[0]["passed"] == 1, r.stdout
    assert recs[1]["rc"] == -9 and r.returncode == 1, r.stdout


# ---------------- sweep_residue 多態子表 ----------------

def test_w2_sweep_children_where_equals(installed):
    db = installed.e2e / "demo.sqlite"
    con = sqlite3.connect(str(db))
    con.executescript("""
        CREATE TABLE blocks (id INTEGER PRIMARY KEY, comment TEXT);
        CREATE TABLE headers (id INTEGER PRIMARY KEY, form_id INTEGER, doc_kind TEXT);
        INSERT INTO blocks VALUES (1, 'E2E-blk'), (2, '真實');
        INSERT INTO headers VALUES (10, 1, 'block'), (11, 1, 'other'), (12, 2, 'block');
    """)
    con.commit()
    con.close()
    installed.config(db={"connector": "sqlite:demo.sqlite"}, residue={"targets": [
        {"table": "blocks", "marker_column": "comment", "pk_column": "id",
         "children": [{"table": "headers", "fk_column": "form_id", "where_equals": {"doc_kind": "block"}}]}]})
    r = installed.tool("sweep_residue.py", "--apply")
    assert r.returncode == 0, r.stdout + r.stderr
    con = sqlite3.connect(str(db))
    try:
        assert sorted(x[0] for x in con.execute("SELECT id FROM headers")) == [11, 12]   # 別種主表的列不動
        assert sorted(x[0] for x in con.execute("SELECT id FROM blocks")) == [2]
    finally:
        con.close()
    installed.config(residue={"targets": [{"table": "blocks", "marker_column": "comment", "pk_column": "id",
                                           "children": [{"table": "headers", "fk_column": "form_id",
                                                         "where_equals": {"doc kind": "block"}}]}]})
    r = installed.tool("sweep_residue.py")
    assert r.returncode != 0 and "doc kind" in (r.stdout + r.stderr)


# ---------------- i18n_key_check ----------------

def _lang(p, rel, data):
    p.write(rel + "/zh-TW.json", json.dumps(data, ensure_ascii=False))


def test_w2_i18n_key_check(installed):
    _lang(installed, "fe_a", {"action": {"Save": "儲存"}})
    _lang(installed, "fe_b", {"shipping": {"title": "標題"}})
    installed.write("orders/test_o.py", 'from helpers.i18n import t as i18n_t\n\n\ndef test_a(page):\n'
                                        '    """示例 i18n_t("doc.only") 不算"""\n'
                                        '    page.get_by_text(i18n_t("action.Save"))\n'
                                        '    page.get_by_text(i18n_t("shipping." "title"))\n'
                                        '    page.get_by_text(i18n_t("action." + x))\n'
                                        '    page.get_by_text(i18n_t("nope.key"))  # i18n_t("comment.only")\n')
    installed.write("helpers/i18n.py", 'def i18n_t(key):\n    return key\n\n\nX = i18n_t("helper.self")\n')
    installed.config(i18n={"key_dirs": [{"path_regex": "^helpers/", "dirs": []},
                                        {"path_regex": "^orders/", "dirs": ["fe_a", "fe_b"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 1, r.stdout
    assert "檢查 3 個字面 key，動態組 key 1 處" in r.stdout, r.stdout
    assert "orders/test_o.py:9" in r.stdout and "key=nope.key" in r.stdout
    assert "doc.only" not in r.stdout and "comment.only" not in r.stdout
    installed.config(i18n={"key_dirs": [{"path_regex": "^helpers/", "dirs": []}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 2 and "沒有任何 i18n.key_dirs 條目對到" in r.stdout, r.stdout
    # key_dirs 寫錯：缺鍵、型別不對、regex 壞，都是 exit 2 指出第幾條，不丟 traceback
    # 參數檔共用載入器可能先擋下（訊息在 stderr），所以 stdout／stderr 合併看
    for bad, hint in (([{"dirs": ["fe_a"]}], "key_dirs[0]"), ([{"path_regex": "^o", "dirs": "fe_a"}], "key_dirs[0]"),
                      ([{"path_regex": "^o", "dirs": ["fe_a"]}, {"path_regex": "(", "dirs": []}], "key_dirs[1]")):
        installed.config(i18n={"key_dirs": bad})
        r = installed.tool("i18n_key_check.py")
        out = r.stdout + r.stderr
        assert r.returncode == 2 and hint in out and "Traceback" not in out, (bad, out)


def test_w2_i18n_key_check_dynamic_only_file_must_be_routed(installed):
    # 只有動態組 key 的檔沒對到任何 key_dirs：設定漏了這個檔，不得當成乾淨
    _lang(installed, "fe_a", {"action": {"Save": "儲存"}})
    installed.write("billing/test_b.py", 'from helpers.i18n import t as i18n_t\n\n\ndef test_b(page, k):\n'
                                         '    page.get_by_text(i18n_t("action." + k))\n')
    installed.config(i18n={"key_dirs": [{"path_regex": "^orders/", "dirs": ["fe_a"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 2 and "billing/test_b.py" in r.stdout, r.stdout
    installed.config(i18n={"key_dirs": [{"path_regex": "^(?:orders|billing)/", "dirs": ["fe_a"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 0 and "動態組 key 1 處" in r.stdout, r.stdout
    # 對到的譯文目錄不存在：只有動態 key 也要報錯（不得回報成功）
    installed.config(i18n={"key_dirs": [{"path_regex": "^(?:orders|billing)/", "dirs": ["fe_missing"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 2 and "譯文檔讀不到" in r.stdout, r.stdout


def test_w2_i18n_key_check_spaced_call_not_skipped(installed):
    # 函式名與括號之間有多個空白或 tab 的呼叫，整檔不能被預篩略過
    _lang(installed, "fe_a", {"action": {"Save": "儲存"}})
    installed.write("orders/test_o.py", 'from helpers.i18n import t as i18n_t\n\n\ndef test_a(page):\n'
                                        '    page.get_by_text(i18n_t\t("missing.tab"))\n'
                                        '    page.get_by_text(i18n_t  ("missing.two"))\n')
    installed.config(i18n={"key_dirs": [{"path_regex": "^orders/", "dirs": ["fe_a"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 1 and "key=missing.tab" in r.stdout and "key=missing.two" in r.stdout, r.stdout


def test_w2_i18n_key_check_bytes_literal_is_dynamic(installed):
    # b"..." 不是文字 key：單一或相鄰相接都當動態，不能讓工具丟 TypeError
    _lang(installed, "fe_a", {"action": {"Save": "儲存"}})
    installed.write("orders/test_o.py", 'from helpers.i18n import t as i18n_t\n\n\ndef test_a(page):\n'
                                        '    page.get_by_text(i18n_t(b"missing.one"))\n'
                                        '    page.get_by_text(i18n_t(b"missing." b"two"))\n')
    installed.config(i18n={"key_dirs": [{"path_regex": "^orders/", "dirs": ["fe_a"]}]})
    r = installed.tool("i18n_key_check.py")
    assert r.returncode == 0 and "Traceback" not in r.stderr, (r.stdout, r.stderr)


# ---------------- i18n_migrate ----------------

def test_w2_i18n_migrate_keeps_multiline_assertions(installed):
    # 跨行寫的 expect(...)／assert：除了第一行，後面幾行也不能被改寫
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    src = ('def test_a(page):\n'
           '    expect(\n        page.get_by_text("儲存")\n    ).to_be_visible()\n'
           '    assert (\n        page.get_by_role("button", name="儲存").is_visible()\n    )\n'
           '    page.get_by_text("儲存").click()\n')
    installed.write("orders/test_o.py", src)
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."]})
    r = installed.tool("i18n_migrate.py", "--apply")
    out = installed.read("orders/test_o.py")
    assert r.returncode == 0, r.stdout + r.stderr
    assert out.split("\n")[:7] == src.split("\n")[:7], out
    assert 'page.get_by_text(i18n_t("action.Save")).click()' in out, out


def test_w2_i18n_migrate_apply_write_failure_keeps_original(installed):
    # 寫入中途失敗（以 os.replace 丟磁碟滿模擬）：原檔一字不動、不留暫存檔
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    src = 'def test_a(page):\n    page.get_by_text("儲存").click()\n'
    installed.write("orders/test_o.py", src)
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."]})
    installed.write("tools/_boom_migrate.py",
                    "import os, runpy, sys\n\n\ndef _boom(*a, **k):\n    raise OSError(28, 'No space left on device')\n\n\n"
                    "os.replace = _boom\nsys.argv = ['i18n_migrate.py', '--apply']\n"
                    "runpy.run_path(os.path.join(os.path.dirname(__file__), 'i18n_migrate.py'), run_name='__main__')\n")
    r = installed.tool("_boom_migrate.py")
    assert r.returncode != 0, r.stdout + r.stderr
    assert installed.read("orders/test_o.py") == src
    assert not [p.name for p in (installed.e2e / "orders").iterdir() if ".tmp-" in p.name]


@pytest.mark.parametrize("osname,want", [("posix", True), ("nt", False)])
def test_w2_i18n_migrate_apply_keeps_original_mode(installed, osname, want):
    # 改寫既有測試檔時沿用原檔權限（POSIX；暫存檔依 umask 新建）；Windows 只有唯讀旗標、帶了反而刪不掉失敗的暫存檔，不做
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    installed.write("orders/test_o.py", 'def test_a(page):\n    page.get_by_text("儲存").click()\n')
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."]})
    installed.write("tools/_mode_migrate.py",
                    "import os, runpy, shutil, sys\n\n\ndef _spy(src, dst):\n"
                    "    print('COPYMODE', os.path.basename(src), os.path.exists(dst))\n\n\n"
                    "shutil.copymode = _spy\nos.name = %r\nsys.argv = ['i18n_migrate.py', '--apply']\n"
                    "runpy.run_path(os.path.join(os.path.dirname(__file__), 'i18n_migrate.py'), run_name='__main__')\n" % osname)
    r = installed.tool("_mode_migrate.py")
    assert r.returncode == 0, r.stdout + r.stderr
    assert ('COPYMODE test_o.py True' in r.stdout) is want, r.stdout
    assert 'i18n_t("action.Save")' in installed.read("orders/test_o.py")


def test_w2_i18n_migrate_skips_comments_docstrings_and_string_contents(installed):
    # 註解、docstring、字串內文裡寫的定位器是說明文字，不能被改寫；字串本身就是定位器參數的照改
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    src = ('"""說明：舊寫法 page.get_by_text("儲存") 與 "text=儲存"。"""\n\n\n'
           'def test_a(page):\n'
           '    # 例：page.get_by_text("儲存").click()\n'
           '    doc = \'page.get_by_text("儲存")\'\n'
           '    multi = """第一行\n    page.get_by_text("儲存")"""\n'
           '    "text=儲存"\n'
           '    page.get_by_text("儲存").click()  # 按 get_by_text("儲存")\n'
           '    page.locator("text=儲存").click()\n')
    installed.write("orders/test_o.py", src)
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."]})
    r = installed.tool("i18n_migrate.py", "--apply")
    out = installed.read("orders/test_o.py")
    assert r.returncode == 0, r.stdout + r.stderr
    want = (src.replace('    page.get_by_text("儲存").click()  #', '    page.get_by_text(i18n_t("action.Save")).click()  #')
            .replace('page.locator("text=儲存")', 'page.locator(f"text={i18n_t(\'action.Save\')}")'))
    assert out == want, out


def test_w2_i18n_migrate_fstring_interpolation_and_nul_byte(installed):
    # f-string 插值 {…} 裡是程式碼，定位器照改；文字部分寫著定位器的整串不改。含 NUL 字元的檔跳過、不讓整次中斷
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    src = ('import os\n\n\ndef test_a(page):\n'
           '    d = f"{page.get_by_text(\'儲存\')}"\n'
           '    e = f\'page.get_by_text("儲存") {os.sep}\'\n')
    installed.write("orders/test_o.py", src)
    installed.write("orders/test_nul.py", 'def test_b(page):\n    page.get_by_text("儲存").click()\n    \x00\n')
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."]})
    r = installed.tool("i18n_migrate.py", "--apply")
    assert r.returncode == 0 and "Traceback" not in r.stderr, r.stdout + r.stderr
    out = installed.read("orders/test_o.py")
    assert out == src.replace("f\"{page.get_by_text('儲存')}\"", "f\"{page.get_by_text(i18n_t('action.Save'))}\""), out
    # 改寫結果要能在 3.12 以前的語法下解析：f-string 裡不出現與外層相同的引號
    import ast as _ast
    _ast.parse(out, feature_version=(3, 8))


def test_w2_i18n_migrate_plan_and_apply(installed):
    _lang(installed, "fe/lang", {"action": {"Save": "儲存", "Cancel": "取消"}, "orders": {"cancel": "取消"},
                                 "billing": {"cancel": "取消"}, "msg": {"total": "共 {n} 筆"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }} {{ t('orders.cancel') }} "
                                       "{{ t('billing.cancel') }}</template>")
    src = ('"""訂單測試。"""\n\n\ndef test_a(page):\n'
           '    page.get_by_role("button", name="儲存").click()\n'
           '    page.locator("button", has_text="取消").click()\n'
           '    page.locator("text=儲存").click()\n'
           '    assert page.get_by_text("儲存").is_visible()\n'
           '    page.get_by_text("共").click()\n')
    installed.write("orders/test_o.py", src)
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "module_hints": {"orders": ["orders"]}, "generic_prefixes": ["action."],
                           "helper_import": "from helpers.i18n import t as i18n_t"})
    r = installed.tool("i18n_migrate.py", "--plan")
    assert r.returncode == 0 and "orders/test_o.py" in r.stdout and "3 處" in r.stdout, r.stdout
    assert installed.read("orders/test_o.py") == src   # --plan 不動檔
    r = installed.tool("i18n_migrate.py", "--apply")
    out = installed.read("orders/test_o.py")
    assert 'get_by_role("button", name=i18n_t("action.Save"))' in out
    assert 'has_text=i18n_t("orders.cancel")' in out      # 同模組 key 優先
    assert "f\"text={i18n_t('action.Save')}\"" in out
    assert 'assert page.get_by_text("儲存")' in out        # 斷言行不改
    assert 'get_by_text("共")' in out                      # 值不完全相等：不猜
    assert out.splitlines()[1] == "from helpers.i18n import t as i18n_t"   # 插在 docstring 之後
    r = installed.tool("i18n_migrate.py", "--find", "共", "--site", "main")
    assert "msg.total" in r.stdout and "片段「共」" in r.stdout, r.stdout


def test_w2_i18n_migrate_skips_symlinked_files(installed, tmp_path):
    # --apply 原地改寫會跟著 symlink 寫到連結目標：連結檔一律略過並列出，連結目標不得被改
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "helper_import": "from helpers.i18n import t as i18n_t"})
    src = 'def test_a(page):\n    page.get_by_role("button", name="儲存").click()\n'
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    outside = outside_dir / "test_link.py"
    outside.write_text(src, encoding="utf-8")
    (installed.e2e / "orders").mkdir(parents=True, exist_ok=True)
    try:
        os.symlink(str(outside), str(installed.e2e / "orders" / "test_link.py"))
        rel = "orders/test_link.py"
    except (OSError, NotImplementedError):
        # Windows 沒有 symlink 權限時改用目錄 junction（一般使用者可建；os.walk 會走進去）
        if os.name != "nt":
            pytest.skip("這台機器不能建立 symlink")
        import subprocess
        link_dir = installed.e2e / "orders" / "ext"
        r = subprocess.run(["cmd", "/c", "mklink", "/J", str(link_dir), str(outside_dir)], capture_output=True)
        if r.returncode != 0:
            pytest.skip("這台機器不能建立 symlink 或 junction")
        rel = "orders/ext/test_link.py"
    r = installed.tool("i18n_migrate.py", "--apply")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "略過 1 個連結檔" in r.stdout and rel in r.stdout, r.stdout
    assert outside.read_text(encoding="utf-8") == src


def test_w2_i18n_migrate_non_utf8_file_left_untouched(installed):
    # 宣告了 coding 的非 UTF-8 測試檔（合法 Python）：不得以替換字元讀進來再寫回 UTF-8（註解與字串會毀損）
    _lang(installed, "fe/lang", {"action": {"Save": "Save"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."], "helper_import": "from helpers.i18n import t as i18n_t",
                           "script_class": "A-Za-z"})
    raw = ('# -*- coding: cp950 -*-\n# 訂單儲存\n\n\ndef test_a(page):\n'
           '    page.get_by_role("button", name="Save").click()\n').encode("cp950")
    path = installed.e2e / "orders" / "test_big5.py"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    installed.write("orders/test_u8.py", raw.decode("cp950").replace("cp950", "utf-8"))   # 對照：UTF-8 版會被改寫
    r = installed.tool("i18n_migrate.py", "--apply")
    assert r.returncode == 0, r.stdout + r.stderr
    assert 'name=i18n_t("action.Save")' in installed.read("orders/test_u8.py"), r.stdout
    assert path.read_bytes() == raw
    assert "orders/test_big5.py" in r.stdout, r.stdout


def test_w2_i18n_migrate_import_after_future(installed):
    # from __future__ 必須在最前面：helper import 要插在它之後（有沒有 docstring 都一樣），否則改寫後的檔編譯失敗
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."], "helper_import": "from helpers.i18n import t as i18n_t"})
    for i, head in enumerate(["from __future__ import annotations\n", '"""說明。"""\nfrom __future__ import annotations\n']):
        name = "orders/test_f%d.py" % i
        installed.write(name, head + '\n\ndef test_a(page):\n    page.get_by_role("button", name="儲存").click()\n')
        installed.tool("i18n_migrate.py", "--apply")
        out = installed.read(name)
        assert 'name=i18n_t("action.Save")' in out, out
        compile(out, name, "exec")
        lines = out.splitlines()
        assert lines.index("from helpers.i18n import t as i18n_t") > lines.index("from __future__ import annotations"), out


def test_w2_i18n_migrate_import_in_comment_still_inserted(installed):
    # 註解或 docstring 裡提到 import 那句，不等於檔案已經 import：改寫後照樣要插入真的 import，否則執行時 NameError
    _lang(installed, "fe/lang", {"action": {"Save": "儲存"}})
    installed.write("fe/src/Page.vue", "<template>{{ $t('action.Save') }}</template>")
    src = ('"""改用 from helpers.i18n import t as i18n_t 之後要重跑。"""\n\n\n'
           '# from helpers.i18n import t as i18n_t\n'
           'def test_a(page):\n'
           '    page.get_by_role("button", name="儲存").click()\n')
    installed.write("orders/test_o.py", src)
    installed.config(i18n={"sites": {"main": {"lang_dir": "fe/lang", "src_dir": "fe/src"}}, "default_site": "main",
                           "generic_prefixes": ["action."], "helper_import": "from helpers.i18n import t as i18n_t"})
    r = installed.tool("i18n_migrate.py", "--apply")
    out = installed.read("orders/test_o.py")
    assert 'name=i18n_t("action.Save")' in out, r.stdout
    assert "from helpers.i18n import t as i18n_t" in [ln.strip() for ln in out.splitlines()
                                                     if not ln.lstrip().startswith(("#", '"""'))], out
    compile(out, "test_o.py", "exec")


def test_w2_i18n_migrate_requires_sites(installed):
    installed.write("orders/test_o.py", OK)
    r = installed.tool("i18n_migrate.py", "--plan")
    assert r.returncode == 2 and "i18n.sites" in r.stdout


# ---------------- i18n_locator_check ----------------

def test_w2_i18n_locator_line_fingerprint_and_bilingual(installed):
    installed.write("orders/test_o.py", 'import re\n\n\ndef test_a(page):\n'
                                        '    page.get_by_role("button", name="送出").click()\n'
                                        '    page.locator("h3", has_text=re.compile("運輸資訊|Shipment information"))\n')
    r = installed.tool("i18n_locator_check.py", "all")
    assert "共 1 處" in r.stdout and "定位器寫法分佈" in r.stdout and "定位器最集中的檔" in r.stdout, r.stdout
    assert installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "初始").returncode == 0
    data = json.loads(installed.read("_reports/i18n-locator-baseline.json"))
    assert data["fingerprints"] == ['orders/test_o.py|get_by_role(name=)|page.get_by_role("button", name="送出").click()']
    assert installed.tool("i18n_locator_check.py", "all", "--baseline").returncode == 0


def test_w2_i18n_locator_each_row_keeps_its_own_kind(installed):
    # 同一檔混用多種寫法：每一列的寫法各自歸類（指紋含寫法），不會全被標成檔內最後一種
    installed.write("orders/test_o.py", 'def test_a(page):\n'
                                        '    page.get_by_role("button", name="送出").click()\n'
                                        '    page.get_by_text("取消").click()\n'
                                        '    page.get_by_label("名稱").fill("x")\n')
    assert installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "初始").returncode == 0
    fps = json.loads(installed.read("_reports/i18n-locator-baseline.json"))["fingerprints"]
    kinds = sorted((fp.split("|")[1], fp.split("|")[2]) for fp in fps)
    assert kinds == sorted([("get_by_role(name=)", 'page.get_by_role("button", name="送出").click()'),
                            ("get_by_text()", 'page.get_by_text("取消").click()'),
                            ("get_by_label()", 'page.get_by_label("名稱").fill("***")')]), fps


def test_w2_i18n_locator_baseline_has_no_secret_from_line(installed):
    # baseline 要提交：line 指紋用遮罩過的該行文字，同一行的密碼、token、填入值不能寫進去
    installed.write("orders/test_o.py", 'def test_a(page):\n'
                                        '    page.get_by_label("密碼").fill("Sup3rSecretV1")\n'
                                        '    page.get_by_text("登入").click(); token = "Tk9SecretV2"\n')
    assert installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "初始").returncode == 0
    raw = installed.read("_reports/i18n-locator-baseline.json")
    assert "Sup3rSecretV1" not in raw and "Tk9SecretV2" not in raw, raw
    assert len(json.loads(raw)["fingerprints"]) == 2, raw
    assert installed.tool("i18n_locator_check.py", "all", "--baseline").returncode == 0


def test_w2_i18n_locator_escaped_pipe_is_not_alternative(installed):
    # 跳脫的 \| 是字面的直線，不是「或」：只有中文的定位器不能因此被當成雙語寫法放行
    installed.write("orders/test_o.py", 'import re\n\n\ndef test_a(page):\n'
                                        '    page.locator("h3", has_text=re.compile(r"運輸資訊\\|Shipment"))\n'
                                        '    page.locator("h3", has_text=re.compile("運輸資訊|Shipment information"))\n')
    r = installed.tool("i18n_locator_check.py", "all")
    assert "共 1 處" in r.stdout, r.stdout
    assert installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "初始").returncode == 0
    fps = json.loads(installed.read("_reports/i18n-locator-baseline.json"))["fingerprints"]
    assert len(fps) == 1 and 'r"運輸資訊' in fps[0], fps


def test_w2_i18n_locator_regex_escape_is_not_english_alternative(installed):
    # 中文|\d+、中文|[a-z]+ 的替代項不是英文字：仍會隨語系失效，不能當成雙語寫法豁免
    installed.write("orders/test_o.py", 'import re\n\n\ndef test_a(page):\n'
                                        '    page.locator("h3", has_text=re.compile("運輸資訊|\\\\d+"))\n'
                                        '    page.locator("h4", has_text=re.compile("運輸資訊|[a-z]+"))\n'
                                        '    page.locator("h5", has_text=re.compile("運輸資訊|Shipment"))\n')
    r = installed.tool("i18n_locator_check.py", "all")
    assert "共 2 處" in r.stdout, r.stdout


def test_w2_i18n_locator_bilingual_exempts_only_the_regex(installed):
    # 同一個呼叫另有寫死的中文定位器：雙語 re.compile 不能把整個呼叫一起放行
    installed.write("orders/test_o.py", 'import re\n\n\ndef test_a(page):\n'
                                        '    page.locator("text=中文", has_text=re.compile("中文|English"))\n'
                                        '    page.locator("h3", has_text=re.compile("運輸資訊|Shipment information"))\n')
    r = installed.tool("i18n_locator_check.py", "all")
    assert "共 1 處" in r.stdout, r.stdout
    installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "初始")
    fps = json.loads(installed.read("_reports/i18n-locator-baseline.json"))["fingerprints"]
    assert len(fps) == 1 and "text=中文" in fps[0], fps


def test_w2_i18n_locator_reads_plugin_010_baseline(installed):
    """0.10 的指紋是整個呼叫（現在的 call 寫法）；預設 line 寫法下存量照認、重產換成本版格式。"""
    installed.write("orders/test_o.py", 'def test_a(page):\n    page.get_by_text(\n        "送出"\n    ).click()\n')
    i18n = dict(json.loads(installed.read("qa-webwright.json")).get("i18n") or {})
    installed.config(i18n=dict(i18n, fingerprint="call"))      # call 寫法＝0.10 的指紋
    assert installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "0.10").returncode == 0
    old_fps = json.loads(installed.read("_reports/i18n-locator-baseline.json"))["fingerprints"]
    installed.config(i18n=i18n)
    r = installed.tool("i18n_locator_check.py", "all", "--baseline")
    assert "存量豁免 1 處" in r.stdout and "共 0 處" in r.stdout, r.stdout
    w = installed.tool("i18n_locator_check.py", "all", "--write-baseline", "--why", "升版")
    assert w.returncode == 0 and "[轉換]" in w.stdout, w.stdout
    fps = json.loads(installed.read("_reports/i18n-locator-baseline.json"))["fingerprints"]
    assert len(fps) == 1 and fps != old_fps and fps[0].endswith("|page.get_by_text("), (fps, old_fps)


def test_w2_i18n_locator_default_hint_includes_zh_locale_word(installed):
    installed.write("orders/test_o.py", '# 切換語系後再驗\n\n\ndef test_a(page):\n    page.get_by_text("送出").click()\n')
    r = installed.tool("i18n_locator_check.py", "all", "--strict")
    assert r.returncode == 1 and "[會切語系]" in r.stdout, r.stdout


def test_w2_new_tools_installed(installed):
    names = set(os.listdir(str(installed.e2e / "tools")))
    assert {"run_batch.py", "i18n_key_check.py", "i18n_migrate.py"} <= names, names
