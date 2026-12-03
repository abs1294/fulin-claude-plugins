"""pytest 掛點：衛生閘、批次後綴、執行紀錄 schema、smoke 標記註冊、環境閘擴充、skip 分類開關。"""
import http.server
import json
import sqlite3
import threading
import types

import pytest

from conftest import SKILL

OK_TEST = "def test_ok():\n    assert 1 + 1 == 2\n"
BAD_TEST = 'def test_bad(db):\n    db.execute("INSERT INTO orders (title) VALUES (\'x\')")\n'


def _import(name):
    import importlib
    import sys
    p = str(SKILL / "tools")
    if p not in sys.path:
        sys.path.insert(0, p)
    return importlib.import_module(name)


# ---------------- 衛生閘 ----------------

def test_w2_hygiene_gate_blocks_new_violation(installed):
    installed.write("orders/test_o.py", OK_TEST)
    installed.write("orders/test_bad.py", BAD_TEST)
    r = installed.pytest("orders")
    assert r.returncode == 4, r.stdout + r.stderr
    out = r.stdout + r.stderr
    assert "[hygiene-gate] 測試資產衛生檢查未通過，整輪中止" in out and "test_bad.py" in out, out
    assert installed.sqlite_rows() == []          # 開跑前就中止：沒有任何測試執行


def test_w2_hygiene_gate_pass_and_skip_env(installed):
    installed.write("orders/test_o.py", OK_TEST)
    r = installed.pytest("orders")
    assert r.returncode == 0 and "[hygiene-gate] 測試資產衛生檢查通過" in r.stdout, r.stdout + r.stderr
    installed.write("orders/test_bad.py", BAD_TEST)
    r = installed.pytest("orders/test_o.py", env={"QA_SKIP_HYGIENE_GATE": "1"})
    assert r.returncode == 0 and "已跳過測試資產衛生檢查（QA_SKIP_HYGIENE_GATE=1）" in r.stdout, r.stdout
    r = installed.pytest("orders/test_o.py", env={"E2E_SKIP_HYGIENE_GATE": "1"})
    assert r.returncode == 0 and "E2E_SKIP_HYGIENE_GATE=1" in r.stdout, r.stdout


def test_w2_hygiene_gate_fail_closed_on_checker_error(installed):
    installed.write("orders/test_o.py", OK_TEST)
    installed.config(hygiene_gate={"enabled": True, "command": ["tools/no_such_checker.py"]})
    r = installed.pytest("orders")
    assert r.returncode == 4 and "檢查器異常結束" in (r.stdout + r.stderr), r.stdout + r.stderr



def test_w2_hygiene_gate_output_masked(installed):
    """檢查器的輸出（寫死值檢查會原樣列出命中的那一行）印進 pytest 輸出前先遮罩。"""
    installed.write("orders/test_o.py", OK_TEST)
    installed.write("tools/leaky_check.py", "\n".join(["print('orders/test_x.py:3 password=hunter2xyz')",
                                                       "raise SystemExit(1)", ""]))
    installed.config(hygiene_gate={"enabled": True, "command": ["tools/leaky_check.py"]})
    r = installed.pytest("orders")
    out = r.stdout + r.stderr
    assert r.returncode == 4 and "orders/test_x.py:3" in out and "hunter2xyz" not in out, out

def test_w2_hygiene_gate_off_when_disabled(installed):
    installed.write("orders/test_o.py", OK_TEST)
    installed.write("orders/test_bad.py", BAD_TEST.replace("(db)", "()").replace("db.execute", "print"))
    installed.config(hygiene_gate={"enabled": False})
    r = installed.pytest("orders")
    assert "[hygiene-gate]" not in r.stdout, r.stdout


def test_w2_hygiene_gate_default_off_without_config(project):
    """參數檔沒設 hygiene_gate（或舊參數檔）＝不啟動：DEFAULTS 關，scaffold 產的參數檔開。"""
    qc = _import("qa_config")
    assert qc.DEFAULTS["hygiene_gate"]["enabled"] is False
    example = json.loads((SKILL / "templates" / "qa-webwright.example.json").read_text(encoding="utf-8"))
    assert example["hygiene_gate"]["enabled"] is True
    assert example["hygiene_gate"]["command"] == ["tools/hardcode_check.py", "all", "--baseline"]


# ---------------- 執行紀錄 ----------------

def test_w2_runs_schema_matches_project(installed):
    installed.write("orders/test_o.py", OK_TEST)
    assert installed.pytest("orders").returncode == 0
    con = sqlite3.connect(str(installed.e2e / ".runs" / "results.sqlite"))
    try:
        cols = [r[1] for r in con.execute("PRAGMA table_info(runs)")]
        idx = sorted(r[1] for r in con.execute("PRAGMA index_list(runs)"))
    finally:
        con.close()
    assert cols == ["id", "run_id", "started_at", "batch", "nodeid", "folder", "outcome", "duration_s"], cols
    assert idx == ["ix_runs_folder", "ix_runs_run_id"], idx


def test_w2_batch_suffix_from_target_env(installed):
    installed.write("orders/test_o.py", OK_TEST)
    installed.config(runs={"batch_suffix_env": "E2E_TARGET"})
    installed.pytest("orders", env={"E2E_BATCH": "nightly", "E2E_TARGET": "devsite"})
    installed.pytest("orders", env={"E2E_BATCH": "local", "E2E_TARGET": "localhost"})
    installed.pytest("orders", env={"QA_BATCH": "plain"})
    assert [b for b, _n, _f, _o in installed.sqlite_rows()] == ["nightly@devsite", "local", "plain"]


def test_w2_batch_name_unit():
    rdb = _import("runs_db")
    cfg = {"runs": {"batch_suffix_env": "T", "batch_suffix_skip_values": ["", "localhost"]}}
    assert rdb.batch_name(cfg, {"QA_BATCH": "a", "T": "site1"}) == "a@site1"
    assert rdb.batch_name(cfg, {"E2E_BATCH": "a", "T": "localhost"}) == "a"
    assert rdb.batch_name(cfg, {}) == "adhoc"
    assert rdb.batch_name({}, {"QA_BATCH": "a", "T": "x"}) == "a"


def test_w2_last_run_exclude_patterns(tmp_path):
    rdb = _import("runs_db")
    db = str(tmp_path / ".runs" / "results.sqlite")
    rdb.record_run("r1", "2026-11-01T00:00:00.000001+00:00", "local", [("orders/test_o.py::test_a", "passed", 0)], db)
    rdb.record_run("r2", "2026-11-02T00:00:00.000001+00:00", "x@site", [("orders/test_o.py::test_a", "failed", 0)], db)
    assert rdb.last_run_by_folder(db, ["%@%"])["orders"]["batch"] == "local"
    assert rdb.last_run_by_folder(db, [])["orders"]["batch"] == "x@site"


# ---------------- smoke 標記、python_files 提醒 ----------------

def test_w2_smoke_level_markers_registered(installed):
    sm = installed.root / "tests" / "Project_Detail" / "SMOKE.json"
    sm.parent.mkdir(parents=True, exist_ok=True)
    sm.write_text(json.dumps({"levels": {"P0": "P0", "P0+P1": "P0 or P1", "all": ""}}), encoding="utf-8")
    installed.write("orders/test_o.py", "import pytest\n\n\n@pytest.mark.P0\ndef test_ok():\n    pass\n\n\n"
                                        "@pytest.mark.P1\ndef test_ok2():\n    pass\n")
    r = installed.pytest("orders", "--strict-markers", "-m", "P0")
    assert r.returncode == 0 and "1 passed" in r.stdout, r.stdout + r.stderr


def test_w2_python_files_note(installed):
    installed.write("orders/test_o.py", OK_TEST)
    r = installed.pytest("orders")
    assert "python_files 另收 *_test.py" in r.stdout, r.stdout
    installed.write("pytest.ini", "[pytest]\npython_files = test_*.py\n")
    r = installed.pytest("orders")
    assert "python_files 另收" not in r.stdout, r.stdout


# ---------------- 環境閘擴充 ----------------

def _item(nodeid, fixtures=()):
    return types.SimpleNamespace(nodeid=nodeid, fixturenames=list(fixtures))


def _cfg(reqs):
    qc = _import("qa_config")
    return qc.Config(qc._merge(qc.DEFAULTS, {"env_requirements": reqs}))


def test_w2_env_nodeid_glob_trigger():
    eg = _import("env_gates")
    cfg = _cfg([{"nodeid_globs": ["shipping_*/*"], "env": ["QA_INT_URL"], "desc": "內部畫面"}])
    probs = eg.fixture_env_problems([_item("orders/test_o.py::test_a")], cfg, env={})
    assert probs == []
    probs = eg.fixture_env_problems([_item("shipping_x/test_c.py::test_c")], cfg, env={})
    assert len(probs) == 1 and probs[0][1] == ["QA_INT_URL"] and "nodeid 符合 shipping_*/*" in probs[0][3][0]
    assert eg.fixture_env_problems([_item("shipping_x/test_c.py::test_c")], cfg, env={"QA_INT_URL": "x"}) == []


def test_w2_env_require_equal_option_vs_env():
    eg = _import("env_gates")
    cfg = _cfg([{"fixtures": ["ext_page"], "require_equal": ["option:base_url", "QA_EXT_URL"], "desc": "外部畫面"}])
    items = [_item("a/test_a.py::test_a", ["ext_page"])]
    opt = {"base_url": "https://localhost:5182/"}.get
    assert eg.fixture_env_problems(items, cfg, env={"QA_EXT_URL": "https://localhost:5182"}, option=opt) == []
    probs = eg.fixture_env_problems(items, cfg, env={"QA_EXT_URL": "https://localhost:5222"}, option=opt)
    assert len(probs) == 1 and "以下值必須相同" in probs[0][1][0] and "5222" in probs[0][1][0]
    # 不是網址的值（token、密碼）不印原值，只印長度；網址裡的帳密與 token 參數也遮掉
    cfg2 = _cfg([{"fixtures": ["ext_page"], "require_equal": ["QA_TOKEN_A", "QA_TOKEN_B"], "desc": "權杖"}])
    probs = eg.fixture_env_problems(items, cfg2, env={"QA_TOKEN_A": "s3cr3t-aaa", "QA_TOKEN_B": "s3cr3t-bbbb"})
    msg = probs[0][1][0]
    assert "s3cr3t" not in msg and "長度 10" in msg and "長度 11" in msg, msg
    # 尾斜線只對網址忽略：非網址的值差一個 / 就是不同的值
    assert len(eg.fixture_env_problems(items, cfg2, env={"QA_TOKEN_A": "abc", "QA_TOKEN_B": "abc/"})) == 1
    cfg4 = _cfg([{"fixtures": ["ext_page"], "require_equal": ["QA_U1", "QA_U2"], "desc": "網址"}])
    assert eg.fixture_env_problems(items, cfg4, env={"QA_U1": "https://h.example.test/", "QA_U2": "https://h.example.test"}) == []
    cfg3 = _cfg([{"fixtures": ["ext_page"], "require_equal": ["QA_U1", "QA_U2"], "desc": "網址"}])
    probs = eg.fixture_env_problems(items, cfg3, env={"QA_U1": "https://bob:pw123@h.example.test/x?token=abc",
                                                      "QA_U2": "https://h.example.test/y"})
    msg = probs[0][1][0]
    assert "pw123" not in msg and "token=abc" not in msg and "h.example.test/y" in msg, msg


class _H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/deny":
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b'{"code":"need-login"}')
            return
        body = b"routes: /shipment-form-filling" if self.path == "/router.js" else b"nope"
        self.send_response(200 if self.path == "/router.js" else 404)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def test_w2_env_http_probe():
    eg = _import("env_gates")
    srv = http.server.HTTPServer(("127.0.0.1", 0), _H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        base = "http://127.0.0.1:%d" % srv.server_address[1]
        good = _cfg([{"fixtures": ["fe"], "desc": "前端路由", "probe": {"url_env": "FE", "path": "/router.js",
                                                                          "expect_regex": "shipment-form"}}])
        items = [_item("a/test_a.py::test_a", ["fe"])]
        eg._PROBE_CACHE.clear()
        assert eg.fixture_env_problems(items, good, env={"FE": base}) == []
        bad = _cfg([{"fixtures": ["fe"], "desc": "前端路由", "probe": {"url_env": "FE", "path": "/missing"}}])
        probs = eg.fixture_env_problems(items, bad, env={"FE": base})
        assert len(probs) == 1 and "回 404" in probs[0][1][0], probs
        # 失敗訊息裡的網址：token 類參數遮掉
        secret = _cfg([{"fixtures": ["fe"], "probe": {"url_env": "FE", "path": "/missing?token=s3cr3t"}}])
        msg = eg.fixture_env_problems(items, secret, env={"FE": base})[0][1][0]
        assert "回 404" in msg and "s3cr3t" not in msg, msg
        rx = _cfg([{"fixtures": ["fe"], "probe": {"url_env": "FE", "path": "/router.js", "expect_regex": "zzz"}}])
        probs = eg.fixture_env_problems(items, rx, env={"FE": base})
        assert "不含預期內容" in probs[0][1][0]
        # 預期就是 4xx 時，回應本文照樣比 expect_regex
        deny = _cfg([{"fixtures": ["fe"], "probe": {"url_env": "FE", "path": "/deny", "expect_status": 401,
                                                    "expect_regex": "need-login"}}])
        assert eg.fixture_env_problems(items, deny, env={"FE": base}) == []
        deny_bad = _cfg([{"fixtures": ["fe"], "probe": {"url_env": "FE", "path": "/deny", "expect_status": 401,
                                                        "expect_regex": "other"}}])
        assert "不含預期內容" in eg.fixture_env_problems(items, deny_bad, env={"FE": base})[0][1][0]
    finally:
        srv.shutdown()


def test_w2_env_nodeid_glob_in_real_pytest(installed):
    installed.write("orders/test_o.py", OK_TEST)
    installed.write("shipping_x/test_c.py", OK_TEST)
    installed.config(env_requirements=[{"nodeid_globs": ["shipping_*"], "env": ["QA_SHIP_URL"], "desc": "第二組服務"}])
    assert installed.pytest("orders").returncode == 0
    r = installed.pytest("shipping_x")
    assert r.returncode == 4 and "QA_SHIP_URL" in (r.stdout + r.stderr), r.stdout + r.stderr


# ---------------- skip 分類開關與 baseline 指紋 ----------------

def test_w2_skip_switches():
    sa = _import("skip_audit")
    qc = _import("qa_config")
    dflt = qc.Config(qc._merge(qc.DEFAULTS, {}))
    legacy = qc.Config(qc._merge(qc.DEFAULTS, {"skip_audit": {"legacy_structural": True}}))
    assert sa.classify("Windows 10 only", dflt) == "?"
    assert sa.classify("Windows 10 only", legacy) == "A"
    assert sa.classify("資料已存在（前次殘留）", dflt) == "?"
    assert sa.fingerprint("A", "orders/test_o.py", "查無  訂單") == "orders/test_o.py|查無 訂單"


def test_w2_skip_reads_project_style_baseline(installed):
    installed.write("orders/test_o.py", 'import pytest\n\n\ndef test_a():\n    pytest.skip("查無訂單可測")\n')
    installed.write("_reports/skip-baseline.json", json.dumps({
        "generated_at": "2026-10-20 00:20:43", "count": 1, "fingerprints": ["orders/test_o.py|查無訂單可測"]},
        ensure_ascii=False))
    r = installed.tool("skip_audit.py", "all", "--baseline")
    assert r.returncode == 0 and "存量豁免 1 筆" in r.stdout, r.stdout


def test_w2_skip_reads_plugin_010_baseline(installed):
    """0.10 寫出的 baseline 指紋帶類別（類別|檔案|理由），升版後存量照認、重產不算新增；真新增照擋。"""
    installed.write("orders/test_o.py", 'import pytest\n\n\ndef test_a():\n    pytest.skip("查無訂單可測")\n')
    installed.write("_reports/skip-baseline.json", json.dumps({
        "count": 1, "fingerprints": ["A|orders/test_o.py|查無訂單可測"]}, ensure_ascii=False))
    r = installed.tool("skip_audit.py", "all", "--baseline")
    assert r.returncode == 0 and "存量豁免 1 筆" in r.stdout, r.stdout
    w = installed.tool("skip_audit.py", "all", "--write-baseline", "--why", "升版")
    assert w.returncode == 0 and "[轉換]" in w.stdout, w.stdout
    assert json.loads(installed.read("_reports/skip-baseline.json"))["fingerprints"] == ["orders/test_o.py|查無訂單可測"]
    installed.write("_reports/skip-baseline.json", json.dumps({
        "count": 1, "fingerprints": ["A|orders/test_o.py|查無訂單可測"]}, ensure_ascii=False))
    installed.write("orders/test_p.py", 'import pytest\n\n\ndef test_b():\n    pytest.skip("查無客戶可測")\n')
    r = installed.tool("skip_audit.py", "all", "--baseline")
    assert r.returncode == 1 and "查無客戶可測" in r.stdout and "查無訂單可測" not in r.stdout.split("新增")[-1], r.stdout
